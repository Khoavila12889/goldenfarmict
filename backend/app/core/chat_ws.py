"""
WebSocket Connection Manager — Chat Nội bộ (Performance-optimised).

Thiết kế cho >100 user online + hàng chục group chat hoạt động liên tục:

1. Broadcast song song (asyncio.gather) — không await tuần tự từng socket
   → user thứ 101 không bị block bởi 100 lần send trước đó.
2. Semaphore giới hạn concurrent send — tránh bão I/O làm no-op event loop.
3. Disconnect theo *từng* WebSocket (multi-tab an toàn) — không xoá cả user.
4. Heartbeat + last_pong — dọn dead connection khi user rớt mạng đột ngột.
5. Cấu trúc bộ nhớ gọn: Dict[str, Set[ConnectionMeta]] + reverse map ws→code.
6. Hook Redis Pub/Sub (tuỳ chọn) cho multi-worker scale-out.

Hoạt động ĐỘC LẬP với hệ thống SSE (`core/events.py`).
"""
from __future__ import annotations

import asyncio
import logging
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import (
    Awaitable,
    Callable,
    Dict,
    Iterable,
    List,
    Optional,
    Set,
    Tuple,
)

from fastapi import WebSocket
from starlette.websockets import WebSocketState

logger = logging.getLogger("chat.ws")

# ── Tunables ──────────────────────────────────────────────────────────────
# Số send song song tối đa mỗi lần broadcast (tránh mở 500 socket write cùng lúc).
BROADCAST_CONCURRENCY = 50
# Chu kỳ heartbeat server → client (giây).
HEARTBEAT_INTERVAL_SEC = 25.0
# Nếu không nhận pong / bất kỳ frame nào trong khoảng này → coi là dead.
HEARTBEAT_TIMEOUT_SEC = 60.0
# Chu kỳ quét dead connection (giây).
SWEEP_INTERVAL_SEC = 15.0
# Khóa máy / app xuống nền làm WebView ngừng heartbeat hoặc bị OS đóng socket.
# Giữ trạng thái "Vừa mới hoạt động" trong khoảng này thay vì nhảy offline ngay.
PRESENCE_GRACE_SEC = 300.0
# Chỉ giữ last_seen đủ lâu để hiển thị "Hoạt động X ngày trước"; tránh phình bộ nhớ.
PRESENCE_RETENTION_SEC = 30 * 24 * 60 * 60.0


@dataclass(slots=True, eq=False)
class ConnectionMeta:
    """Metadata gắn với 1 WebSocket — tối ưu bộ nhớ (slots)."""

    ws: WebSocket
    employee_code: str
    client_id: str = ""
    connected_at: float = field(default_factory=time.monotonic)
    last_seen: float = field(default_factory=time.monotonic)
    last_seen_wall: float = field(default_factory=time.time)
    # id() của ws — dùng làm key reverse map, tránh giữ strong ref vòng.
    ws_id: int = 0
    send_lock: asyncio.Lock = field(default_factory=asyncio.Lock)

    def __post_init__(self) -> None:
        self.ws_id = id(self.ws)
        if not self.client_id:
            self.client_id = f"ws-{self.ws_id:x}"

    def touch(self) -> None:
        self.last_seen = time.monotonic()
        self.last_seen_wall = time.time()


# Callback khi cần publish ra cluster (Redis). Signature: (payload, codes) -> None|Awaitable
BroadcastHook = Callable[[dict, List[str]], Awaitable[None] | None]
# Callback khi presence tự chuyển trạng thái do hết grace / socket chết.
PresenceHook = Callable[[List[str]], Awaitable[None] | None]


class ConnectionManager:
    """
    Quản lý WebSocket theo employee_code, multi-tab an toàn.

    Cấu trúc:
        _by_code:  employee_code → set[ConnectionMeta]
        _by_ws:    id(ws) → ConnectionMeta   (O(1) lookup khi disconnect/send fail)

    Không dùng weakref cho set vì WebSocket lifecycle do FastAPI quản lý;
    cleanup tường minh qua disconnect() + heartbeat sweeper.
    """

    def __init__(
        self,
        *,
        broadcast_concurrency: int = BROADCAST_CONCURRENCY,
        heartbeat_interval: float = HEARTBEAT_INTERVAL_SEC,
        heartbeat_timeout: float = HEARTBEAT_TIMEOUT_SEC,
        sweep_interval: float = SWEEP_INTERVAL_SEC,
        presence_grace: float = PRESENCE_GRACE_SEC,
        presence_retention: float = PRESENCE_RETENTION_SEC,
    ) -> None:
        self._by_code: Dict[str, Set[ConnectionMeta]] = {}
        self._by_ws: Dict[int, ConnectionMeta] = {}
        # Server là nguồn sự thật presence: last_seen theo từng client/thiết bị.
        # Nhiều thiết bị cùng user chỉ offline khi mọi client đều hết grace.
        self._last_seen_by_client: Dict[Tuple[str, str], float] = {}
        self._announced_presence: Dict[str, str] = {}
        self._presence_hook: Optional[PresenceHook] = None
        self._lock = asyncio.Lock()
        self._sem = asyncio.Semaphore(max(1, broadcast_concurrency))
        self._heartbeat_interval = heartbeat_interval
        self._heartbeat_timeout = heartbeat_timeout
        self._sweep_interval = sweep_interval
        self._presence_grace = max(0.0, presence_grace)
        self._presence_retention = max(self._presence_grace, presence_retention)
        self._bg_tasks: List[asyncio.Task] = []
        self._started = False
        # Hook cluster (Redis): nếu set, local broadcast chỉ gửi local sockets;
        # publish ra Redis do caller/hook xử lý.
        self._cluster_publish: Optional[BroadcastHook] = None
        self._remote_presence: Dict[str, dict] = {}
        # Worker id — dùng khi multi-worker để tránh echo (nếu cần).
        self.worker_id: str = f"w-{id(self):x}"

    # ── Lifecycle ──────────────────────────────────────────────────────────

    def set_cluster_publish(self, hook: Optional[BroadcastHook]) -> None:
        """Gắn hook publish Redis (hoặc None để tắt)."""
        self._cluster_publish = hook

    def set_remote_presence(self, data: Dict[str, dict]) -> None:
        self._remote_presence = dict(data or {})

    def set_presence_hook(self, hook: Optional[PresenceHook]) -> None:
        """Gắn callback broadcast khi presence tự hết grace / socket chết."""
        self._presence_hook = hook

    async def start(self) -> None:
        """Khởi động background tasks (heartbeat + dead-conn sweeper)."""
        if self._started:
            return
        self._started = True
        loop = asyncio.get_running_loop()
        self._bg_tasks = [
            loop.create_task(self._heartbeat_loop(), name="chat-ws-heartbeat"),
            loop.create_task(self._sweep_loop(), name="chat-ws-sweep"),
            loop.create_task(self._presence_sweep_loop(), name="chat-presence-sweep"),
        ]
        logger.info(
            "ConnectionManager started (concurrency=%s, heartbeat=%.0fs, timeout=%.0fs, presence_grace=%.0fs)",
            self._sem._value,  # type: ignore[attr-defined]
            self._heartbeat_interval,
            self._heartbeat_timeout,
            self._presence_grace,
        )

    async def stop(self) -> None:
        """Huỷ background tasks khi shutdown."""
        self._started = False
        for t in self._bg_tasks:
            t.cancel()
        if self._bg_tasks:
            await asyncio.gather(*self._bg_tasks, return_exceptions=True)
        self._bg_tasks.clear()

    # ── Connect / Disconnect ───────────────────────────────────────────────

    def _record_seen(self, employee_code: str, client_id: str, seen_at: Optional[float] = None) -> None:
        if not employee_code:
            return
        key = (employee_code, client_id or "unknown")
        value = seen_at if seen_at is not None else time.time()
        if value > self._last_seen_by_client.get(key, 0.0):
            self._last_seen_by_client[key] = value

    async def connect(
        self,
        websocket: WebSocket,
        employee_code: str,
        client_id: str = "",
        subprotocol: str = None,
    ) -> ConnectionMeta:
        """Accept connection và đăng ký theo employee_code (multi-tab OK)."""
        await websocket.accept(subprotocol=subprotocol)
        meta = ConnectionMeta(
            ws=websocket,
            employee_code=employee_code,
            client_id=(client_id or "")[:80],
        )
        async with self._lock:
            self._by_code.setdefault(employee_code, set()).add(meta)
            self._by_ws[meta.ws_id] = meta
            self._record_seen(employee_code, meta.client_id, meta.last_seen_wall)
        logger.debug("WS connect %s (tabs=%d)", employee_code, len(self._by_code.get(employee_code, ())))
        return meta

    async def disconnect(self, websocket: WebSocket, employee_code: Optional[str] = None) -> bool:
        """
        Ngắt *một* WebSocket cụ thể.

        Trả về True nếu employee_code không còn socket nào. Đây chưa phải
        offline ngay: presence chuyển sang "recent" trong grace period,
        vì khóa máy/app xuống nền cũng làm socket bị đóng.
        """
        ws_id = id(websocket)
        async with self._lock:
            meta = self._by_ws.pop(ws_id, None)
            if meta is None:
                # Không biết ws cụ thể → không xoá cả user (an toàn multi-tab).
                return not bool(self._by_code.get(employee_code or "", None))

            code = meta.employee_code
            self._record_seen(code, meta.client_id, meta.last_seen_wall)
            bucket = self._by_code.get(code)
            if bucket is not None:
                bucket.discard(meta)
                if not bucket:
                    self._by_code.pop(code, None)
                    return True
            return False

    async def disconnect_employee(self, employee_code: str) -> None:
        """Force-close mọi tab của một employee (admin / kick) và offline ngay."""
        async with self._lock:
            bucket = self._by_code.pop(employee_code, None)
            metas = list(bucket or ())
            for m in metas:
                self._by_ws.pop(m.ws_id, None)
            self._last_seen_by_client = {
                key: value
                for key, value in self._last_seen_by_client.items()
                if key[0] != employee_code
            }
            self._announced_presence[employee_code] = "offline"
        for m in metas:
            try:
                if m.ws.client_state == WebSocketState.CONNECTED:
                    await m.ws.close(code=1000)
            except Exception:
                pass

    async def mark_client_offline(self, employee_code: str, client_id: str) -> bool:
        """
        Logout tường minh từ một client: bỏ last_seen của đúng client đó.

        Nếu user còn socket/client khác đang online hoặc trong grace thì vẫn
        giữ presence; chỉ offline ngay khi không còn client nào.
        """
        client_id = (client_id or "")[:80]
        if not employee_code or not client_id:
            return False
        async with self._lock:
            removed = self._last_seen_by_client.pop((employee_code, client_id), None) is not None
            bucket = self._by_code.get(employee_code) or set()
            metas = [m for m in bucket if m.client_id == client_id]
            for meta in metas:
                bucket.discard(meta)
                self._by_ws.pop(meta.ws_id, None)
            if bucket:
                self._by_code[employee_code] = bucket
            else:
                self._by_code.pop(employee_code, None)
        for meta in metas:
            try:
                if meta.ws.client_state == WebSocketState.CONNECTED:
                    await meta.ws.close(code=1000)
            except Exception:
                pass
        return removed or bool(metas)

    def touch(self, websocket: WebSocket) -> None:
        """Cập nhật last_seen khi nhận frame từ client (pong / message)."""
        meta = self._by_ws.get(id(websocket))
        if meta:
            meta.touch()
            self._record_seen(meta.employee_code, meta.client_id, meta.last_seen_wall)

    # ── Send primitives ────────────────────────────────────────────────────

    async def _safe_send(self, meta: ConnectionMeta, message: dict) -> Optional[ConnectionMeta]:
        """
        Gửi 1 message tới 1 socket. Trả về meta nếu dead (cần cleanup), else None.

        Dùng semaphore để giới hạn concurrent writes.
        """
        async with self._sem:
            try:
                if meta.ws.client_state != WebSocketState.CONNECTED:
                    return meta
                async with asyncio.timeout(5):
                    async with meta.send_lock:
                        await meta.ws.send_json(message)
                return None
            except Exception as exc:
                logger.debug("WS send fail %s: %s", meta.employee_code, exc)
                return meta

    async def _drop_dead(self, dead: Iterable[ConnectionMeta]) -> List[str]:
        """
        Gỡ dead connections. Trả về employee_code vừa mất socket cuối cùng;
        presence của họ là "recent" trong grace, chưa offline ngay.
        """
        fully_disconnected: List[str] = []
        dead_list = list(dead)
        if not dead_list:
            return fully_disconnected
        async with self._lock:
            for meta in dead_list:
                self._record_seen(meta.employee_code, meta.client_id, meta.last_seen_wall)
                self._by_ws.pop(meta.ws_id, None)
                bucket = self._by_code.get(meta.employee_code)
                if bucket is not None:
                    bucket.discard(meta)
                    if not bucket:
                        self._by_code.pop(meta.employee_code, None)
                        if meta.employee_code not in fully_disconnected:
                            fully_disconnected.append(meta.employee_code)
        for meta in dead_list:
            try:
                await asyncio.wait_for(meta.ws.close(code=1011), timeout=2)
            except Exception:
                pass
        return fully_disconnected

    async def send_personal_message(self, message: dict, employee_code: str) -> None:
        """Gửi song song tới mọi tab của một employee_code."""
        # Snapshot ngoài lock — tránh giữ lock khi I/O.
        sockets = list(self._by_code.get(employee_code) or ())
        if not sockets:
            return
        results = await asyncio.gather(
            *(self._safe_send(m, message) for m in sockets),
            return_exceptions=True,
        )
        dead: List[ConnectionMeta] = []
        for r in results:
            if isinstance(r, ConnectionMeta):
                dead.append(r)
            elif isinstance(r, Exception):
                logger.debug("send_personal unexpected: %s", r)
        if dead:
            await self._drop_dead(dead)
        if self._cluster_publish is not None:
            try:
                maybe = self._cluster_publish(message, [employee_code])
                if asyncio.iscoroutine(maybe) or asyncio.isfuture(maybe):
                    await maybe
            except Exception as exc:
                logger.warning("cluster personal publish failed: %s", exc)

    async def broadcast_to_codes(
        self,
        message: dict,
        employee_codes: Iterable[str],
        *,
        local_only: bool = False,
    ) -> None:
        """
        Fan-out song song tới mọi socket local của các employee_codes.

        Không await tuần tự → latency fan-out ~ O(1 batch) thay vì O(N).

        local_only=True: chỉ gửi local (dùng khi message đã đến từ Redis
        để tránh publish lại vòng lặp).
        """
        codes = list(employee_codes)
        if not codes:
            return
        publish_codes = codes
        if codes == ["*"]:
            codes = list(self._by_code.keys())

        # Thu thập toàn bộ meta cần gửi (snapshot).
        targets: List[ConnectionMeta] = []
        for code in codes:
            bucket = self._by_code.get(code)
            if bucket:
                targets.extend(bucket)

        if targets:
            # Chunk theo concurrency để không tạo 10k task cùng lúc.
            # asyncio.gather + semaphore đã giới hạn, nhưng chunk giảm peak memory.
            results = await asyncio.gather(
                *(self._safe_send(m, message) for m in targets),
                return_exceptions=True,
            )
            dead: List[ConnectionMeta] = []
            for r in results:
                if isinstance(r, ConnectionMeta):
                    dead.append(r)
            if dead:
                await self._drop_dead(dead)

        # Publish cluster (nếu có hook và không phải local-only echo).
        if not local_only and self._cluster_publish is not None:
            try:
                maybe = self._cluster_publish(message, publish_codes)
                if asyncio.iscoroutine(maybe) or asyncio.isfuture(maybe):
                    await maybe  # type: ignore[misc]
            except Exception as exc:
                logger.warning("cluster publish failed: %s", exc)

    async def broadcast_to_room(
        self,
        message: dict,
        list_employee_codes: List[str],
        *,
        local_only: bool = False,
    ) -> None:
        """Alias tương thích API cũ — fan-out song song."""
        await self.broadcast_to_codes(
            message, list_employee_codes, local_only=local_only
        )

    async def broadcast_all_online(self, message: dict, *, local_only: bool = False) -> None:
        """Gửi tới mọi user đang online trên worker này (+ cluster nếu có)."""
        await self.broadcast_to_codes(message, ["*"], local_only=local_only)

    # ── Introspection ──────────────────────────────────────────────────────

    def active_connections(self) -> List[str]:
        """Danh sách employee_code đang có ≥1 WebSocket thật (debug/monitor)."""
        return sorted(set(self._by_code) | {c for c,v in self._remote_presence.items() if v.get('connected')})

    def is_online(self, employee_code: str) -> bool:
        return bool(self._by_code.get(employee_code)) or bool((self._remote_presence.get(employee_code) or {}).get('connected'))

    def presence_snapshot(
        self,
        codes: Optional[Iterable[str]] = None,
        *,
        now: Optional[float] = None,
    ) -> Dict[str, dict]:
        """
        Snapshot presence từ server.

        - online: còn ít nhất một socket/heartbeat đang sống.
        - recent: mất socket (khóa máy, xuống nền, rớt mạng) nhưng last_seen
          còn trong grace period.
        - offline: mọi client đã hết grace; last_seen giữ để hiện tuổi hoạt động.
        """
        current = time.time() if now is None else now
        requested = set(codes) if codes is not None else None
        known = set(self._by_code.keys())
        known.update(code for code, _client in self._last_seen_by_client.keys())
        # Hoat dong API/SSE gan day cung la online that: user dang dung app o
        # module khac, hoac WS vua rot/xuong nen nhung van nhan tin qua API
        # (vd NV 10474 nhan 14:33 ma header hien cam "vua moi hoat dong").
        # <=180s: online (xanh); <= grace: recent (cam).
        api_activity = {}
        try:
            from .auth import get_recent_api_activity
            api_activity = get_recent_api_activity(
                online_window_sec=180.0,
                recent_window_sec=max(600.0, self._presence_grace),
            )
        except Exception:
            api_activity = {}
        known.update(api_activity.keys())
        known.update(self._remote_presence.keys())
        if requested is not None:
            known = requested

        result: Dict[str, dict] = {}
        for code in sorted(known):
            metas = list(self._by_code.get(code) or ())
            seen_values = [
                value
                for (seen_code, _client), value in self._last_seen_by_client.items()
                if seen_code == code
            ]
            seen_values.extend(meta.last_seen_wall for meta in metas)
            remote = self._remote_presence.get(code) or {}
            if remote.get("last_seen_at_ts"):
                seen_values.append(float(remote["last_seen_at_ts"]))
            remote_api_ts = remote.get("api_last_seen_at_ts")
            if remote_api_ts:
                seen_values.append(float(remote_api_ts))
            api_info = api_activity.get(code) or {}
            api_last_seen = api_info.get("last_seen")
            if api_last_seen:
                seen_values.append(float(api_last_seen))
            last_seen = max(seen_values) if seen_values else None
            connected = bool(metas) or bool(remote.get('connected'))
            remote_api_online = bool(remote_api_ts) and current - float(remote_api_ts) <= 180.0
            if connected or api_info.get("status") == "online" or remote_api_online:
                status = "online"
            elif last_seen is not None and current - last_seen <= self._presence_grace:
                status = "recent"
            else:
                status = "offline"
            result[code] = {
                "employee_code": code,
                "status": status,
                "online": status in ("online", "recent"),
                "connected": connected,
                "last_seen_at": (
                    datetime.fromtimestamp(last_seen, tz=timezone.utc).isoformat().replace("+00:00", "Z")
                    if last_seen is not None else None
                ),
                "grace_seconds": int(self._presence_grace),
            }
        return result

    def visible_presence_codes(self, *, now: Optional[float] = None) -> List[str]:
        """User đang online hoặc vừa mới hoạt động trong grace."""
        return [
            code
            for code, item in self.presence_snapshot(now=now).items()
            if item["status"] in ("online", "recent")
        ]

    def mark_presence_announced(self, snapshot: Optional[Dict[str, dict]] = None) -> None:
        current = snapshot or self.presence_snapshot()
        self._announced_presence.update(
            {code: item["status"] for code, item in current.items()}
        )

    async def _notify_presence_transitions(self) -> List[str]:
        snapshot = self.presence_snapshot()
        changed = [
            code
            for code, item in snapshot.items()
            if self._announced_presence.get(code) != item["status"]
            and (
                code in self._announced_presence
                or item["status"] in ("online", "recent")
            )
        ]
        if not changed:
            return []
        if self._presence_hook is not None:
            try:
                maybe = self._presence_hook(changed)
                if asyncio.iscoroutine(maybe) or asyncio.isfuture(maybe):
                    await maybe  # type: ignore[misc]
            except Exception as exc:
                logger.warning("presence hook failed: %s", exc)
                return changed
        self.mark_presence_announced(snapshot)
        return changed

    def connection_count(self) -> int:
        """Tổng số WebSocket (mỗi tab = 1)."""
        return len(self._by_ws)

    def stats(self) -> dict:
        snapshot = self.presence_snapshot()
        return {
            "workers": self.worker_id,
            "online_users": len(self._by_code),
            "recent_users": sum(1 for item in snapshot.values() if item["status"] == "recent"),
            "presence_grace_seconds": int(self._presence_grace),
            "total_sockets": len(self._by_ws),
            "cluster_enabled": self._cluster_publish is not None,
        }

    # ── Heartbeat & dead-connection sweeper ────────────────────────────────

    async def _heartbeat_loop(self) -> None:
        """Gửi ping application-level định kỳ; client nên trả pong hoặc bất kỳ frame."""
        ping_msg = {"event": "ping", "ts": 0}
        while True:
            try:
                await asyncio.sleep(self._heartbeat_interval)
                ping_msg = {"event": "ping", "ts": int(time.time())}
                # Snapshot toàn bộ meta
                metas = list(self._by_ws.values())
                if not metas:
                    continue
                results = await asyncio.gather(
                    *(self._safe_send(m, ping_msg) for m in metas),
                    return_exceptions=True,
                )
                dead = [r for r in results if isinstance(r, ConnectionMeta)]
                if dead:
                    disconnected = await self._drop_dead(dead)
                    if disconnected:
                        logger.info(
                            "Heartbeat dropped dead sockets; recent=%s",
                            disconnected,
                        )
                        await self._notify_presence_transitions()
            except asyncio.CancelledError:
                break
            except Exception as exc:
                logger.warning("heartbeat loop error: %s", exc)

    async def _sweep_loop(self) -> None:
        """Quét last_seen — user rớt mạng không gửi close frame vẫn bị dọn."""
        while True:
            try:
                await asyncio.sleep(self._sweep_interval)
                now = time.monotonic()
                stale: List[ConnectionMeta] = []
                for meta in list(self._by_ws.values()):
                    if (now - meta.last_seen) > self._heartbeat_timeout:
                        stale.append(meta)
                    elif meta.ws.client_state != WebSocketState.CONNECTED:
                        stale.append(meta)
                if stale:
                    disconnected = await self._drop_dead(stale)
                    logger.info(
                        "Sweep removed %d dead conn; recent=%s",
                        len(stale),
                        disconnected,
                    )
                    if disconnected:
                        await self._notify_presence_transitions()
            except asyncio.CancelledError:
                break
            except Exception as exc:
                logger.warning("sweep loop error: %s", exc)

    async def _presence_sweep_loop(self) -> None:
        """Broadcast khi recent hết grace; dọn last_seen quá retention."""
        while True:
            try:
                await asyncio.sleep(self._sweep_interval)
                now = time.time()
                expired_keys = [
                    key
                    for key, seen_at in self._last_seen_by_client.items()
                    if now - seen_at > self._presence_retention
                    and not self._by_code.get(key[0])
                ]
                for key in expired_keys:
                    self._last_seen_by_client.pop(key, None)
                await self._notify_presence_transitions()
            except asyncio.CancelledError:
                break
            except Exception as exc:
                logger.warning("presence sweep loop error: %s", exc)
