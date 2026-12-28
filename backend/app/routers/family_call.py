# -*- coding: utf-8 -*-
"""
GF Call — nghe gọi gia đình, TÁCH HẲN khỏi nội bộ GoldenFarmICT.

Logic (anh chốt 27/12/2026): chỉ 1 chức năng nghe gọi cho gia đình,
không liên quan nội bộ/group/chat nhân viên.

- Danh tính riêng: thành viên gia đình mã FAM-xxxxxx trong
  gf_family_members — KHÔNG phải users/employees, không vào được
  bất kỳ API nội bộ nào (verify_session nội bộ đòi users row).
- Vào app chỉ bằng link trust một lần gfcall://trust/<token> do chủ
  gia đình (is_owner) tạo trong app, hoặc admin nội bộ tạo thành viên
  đầu tiên. Redeem cấp token thiết bị ngẫu nhiên (chỉ lưu hash),
  thu hồi được từng thiết bị / khóa thành viên là mất quyền ngay.
- Danh bạ = đúng các thành viên gia đình đang active. Gọi 1-1
  thoại/video WebRTC, tái dùng hạ tầng sẵn: TURN coturn (env như
  chat), push FCM/Web (push_subscriptions khóa theo mã FAM-),
  native màn gọi đến của APK. Signaling WS riêng
  /api/family-call/ws + Redis channel riêng family:broadcast
  (2 uvicorn worker), không đụng chat nội bộ.
"""
import asyncio
import hashlib
import json
import logging
import os
import secrets
import threading
import time
from datetime import datetime, timedelta, timezone
from typing import Dict, List, Optional

from fastapi import APIRouter, Header, HTTPException, Query, WebSocket, WebSocketDisconnect
from pydantic import BaseModel

from app.core.auth import verify_token
from app.core.chat_ws import ConnectionManager
from app.core.db import execute, fetchall, fetchone, fetchone_commit
from app.core.rate_limit import allow as rate_allow

logger = logging.getLogger("family.call")

router = APIRouter(prefix="/api/family-call", tags=["family-call"])
manager = ConnectionManager()

_RING_TTL_SEC = 45.0
_SIGNAL_TTL_SEC = 60.0
_pending_calls: Dict[str, dict] = {}
_signal_buffer: Dict[str, list] = {}


# ─── Redis bridge riêng (channel/key family:*) ──────────────────────
class _FamilyBridge:
    def __init__(self, mgr: ConnectionManager) -> None:
        self.manager = mgr
        self._redis = None
        self._pubsub = None
        self._listener = None
        self._presence = None
        self._enabled = False
        self._sync = None

    @property
    def enabled(self) -> bool:
        return self._enabled

    async def start(self) -> bool:
        url = (os.environ.get("CHAT_REDIS_URL") or os.environ.get("REDIS_URL") or "").strip()
        if not url:
            if os.environ.get("CHAT_REDIS_ENABLED", "").lower() in ("1", "true", "yes"):
                url = "redis://localhost:6379/0"
            else:
                logger.info("FamilyBridge OFF (no redis url)")
                return False
        try:
            import redis.asyncio as aioredis
            self._redis = aioredis.from_url(url, decode_responses=True,
                                             socket_connect_timeout=2.0,
                                             health_check_interval=30)
            await asyncio.wait_for(self._redis.ping(), timeout=2.0)
            self._pubsub = self._redis.pubsub()
            await self._pubsub.subscribe("family:broadcast")
            self._listener = asyncio.create_task(self._listen())
            self._enabled = True
            self._presence = asyncio.create_task(self._presence_loop())
            self.manager.set_cluster_publish(self.publish)
            logger.info("FamilyBridge ON worker=%s", self.manager.worker_id)
            return True
        except Exception as exc:
            logger.warning("FamilyBridge failed: %s", exc)
            return False

    async def stop(self) -> None:
        self._enabled = False
        self.manager.set_cluster_publish(None)
        for task in (self._presence, self._listener):
            if task:
                task.cancel()
                try:
                    await task
                except Exception:
                    pass
        try:
            if self._pubsub is not None:
                await self._pubsub.unsubscribe("family:broadcast")
                await self._pubsub.close()
            if self._redis is not None:
                await self._redis.close()
        except Exception:
            pass

    async def publish(self, message: dict, codes: List[str]) -> None:
        if not self._enabled or self._redis is None:
            return
        try:
            await self._redis.publish("family:broadcast", json.dumps(
                {"origin": self.manager.worker_id, "codes": codes, "payload": message},
                default=str))
        except Exception as exc:
            logger.warning("family publish error: %s", exc)

    async def _listen(self) -> None:
        try:
            async for raw in self._pubsub.listen():
                if not self._enabled:
                    break
                if not raw or raw.get("type") != "message":
                    continue
                try:
                    env = json.loads(raw.get("data") or "")
                except Exception:
                    continue
                if env.get("origin") == self.manager.worker_id:
                    continue
                payload, codes = env.get("payload"), env.get("codes") or []
                if payload and codes:
                    await self.manager.broadcast_to_codes(payload, codes, local_only=True)
        except asyncio.CancelledError:
            pass
        except Exception as exc:
            logger.warning("family listener died: %s", exc)

    async def _presence_loop(self) -> None:
        while self._enabled and self._redis is not None:
            try:
                local = {}
                for code, metas in list(getattr(self.manager, "_by_code", {}).items()):
                    if metas:
                        local[code] = {"connected": True,
                                       "last_seen_at_ts": max(m.last_seen_wall for m in metas)}
                for (code, _c), ts in list(getattr(self.manager, "_last_seen_by_client", {}).items()):
                    item = local.setdefault(code, {"connected": False, "last_seen_at_ts": ts})
                    item["last_seen_at_ts"] = max(item.get("last_seen_at_ts") or 0, ts)
                await self._redis.set(f"family:presence:{self.manager.worker_id}",
                                      json.dumps(local), ex=15)
                merged = {}
                async for key in self._redis.scan_iter(match="family:presence:*"):
                    if key.endswith(self.manager.worker_id):
                        continue
                    raw = await self._redis.get(key)
                    if not raw:
                        continue
                    for code, item in json.loads(raw).items():
                        old = merged.get(code) or {}
                        merged[code] = {
                            "connected": bool(old.get("connected") or item.get("connected")),
                            "last_seen_at_ts": max(old.get("last_seen_at_ts") or 0,
                                                   item.get("last_seen_at_ts") or 0) or None,
                        }
                self.manager.set_remote_presence(merged)
            except asyncio.CancelledError:
                break
            except Exception as exc:
                logger.warning("family presence loop: %s", exc)
            await asyncio.sleep(5)

    async def save_pending(self, call_id, pending):
        if self._enabled and self._redis:
            data = dict(pending)
            data["expires_wall"] = time.time() + _RING_TTL_SEC
            data.pop("expires", None)
            await self._redis.hset("family:pending_calls", call_id, json.dumps(data, default=str))

    async def add_pending_ice(self, call_id, relay):
        if self._enabled and self._redis:
            raw = await self._redis.hget("family:pending_calls", call_id)
            if raw:
                data = json.loads(raw)
                data.setdefault("ice", []).append(relay)
                data["ice"] = data["ice"][-50:]
                await self._redis.hset("family:pending_calls", call_id, json.dumps(data, default=str))

    async def get_pending(self, call_id):
        if not (self._enabled and self._redis):
            return None
        raw = await self._redis.hget("family:pending_calls", call_id)
        if not raw:
            return None
        try:
            data = json.loads(raw)
        except Exception:
            return None
        if data.get("expires_wall", 0) <= time.time():
            await self._redis.hdel("family:pending_calls", call_id)
            return None
        return data

    async def delete_pending(self, call_id):
        if self._enabled and self._redis:
            await self._redis.hdel("family:pending_calls", call_id)

    async def load_pending_for(self, code):
        if not (self._enabled and self._redis):
            return []
        out, now = [], time.time()
        for cid, raw in (await self._redis.hgetall("family:pending_calls")).items():
            try:
                data = json.loads(raw)
            except Exception:
                continue
            if data.get("expires_wall", 0) <= now:
                await self._redis.hdel("family:pending_calls", cid)
                continue
            if code in data.get("targets", []):
                out.append(data)
        return out

    def pending_exists_sync(self, call_id):
        if not self._enabled:
            return False
        try:
            if self._sync is None:
                import redis as sync_redis
                url = (os.environ.get("CHAT_REDIS_URL") or os.environ.get("REDIS_URL")
                       or "redis://localhost:6379/0")
                self._sync = sync_redis.from_url(url, decode_responses=True, socket_timeout=2)
            return bool(self._sync.hexists("family:pending_calls", call_id))
        except Exception:
            return False

    async def buffer_signal(self, target, relay):
        if self._enabled and self._redis:
            key = f"family:call_signals:{target}"
            await self._redis.rpush(key, json.dumps(relay, default=str))
            await self._redis.ltrim(key, -100, -1)
            await self._redis.expire(key, 60)

    async def pop_signals(self, code):
        if not (self._enabled and self._redis):
            return []
        key = f"family:call_signals:{code}"
        vals = await self._redis.lrange(key, 0, -1)
        await self._redis.delete(key)
        return [json.loads(v) for v in vals]


bridge = _FamilyBridge(manager)


async def start_family_runtime() -> None:
    await manager.start()
    await bridge.start()


async def stop_family_runtime() -> None:
    await bridge.stop()
    await manager.stop()


# ─── Bảng + danh tính ───────────────────────────────────────────────
def _ensure_tables() -> None:
    execute("""
        CREATE TABLE IF NOT EXISTS gf_family_members (
            code TEXT PRIMARY KEY,
            display_name TEXT NOT NULL,
            is_owner BOOLEAN NOT NULL DEFAULT FALSE,
            active BOOLEAN NOT NULL DEFAULT TRUE,
            created_by TEXT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )""")
    execute("""
        CREATE TABLE IF NOT EXISTS gf_family_links (
            token_hash TEXT PRIMARY KEY,
            member_code TEXT NOT NULL,
            created_by TEXT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            expires_at TIMESTAMPTZ NOT NULL,
            used_at TIMESTAMPTZ,
            device_label TEXT
        )""")
    execute("""
        CREATE TABLE IF NOT EXISTS gf_family_devices (
            token_hash TEXT PRIMARY KEY,
            member_code TEXT NOT NULL,
            device_label TEXT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            last_seen_at TIMESTAMPTZ,
            revoked_at TIMESTAMPTZ
        )""")


def _hash(raw: str) -> str:
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _member(code: str) -> Optional[dict]:
    _ensure_tables()
    return fetchone(
        "SELECT code, display_name, is_owner, active FROM gf_family_members WHERE code = :c",
        {"c": (code or "").strip()})


def _require_device(code: Optional[str], token: Optional[str]) -> dict:
    code = (code or "").strip()
    if not code or not token:
        raise HTTPException(401, "Chưa trust thiết bị")
    _ensure_tables()
    row = fetchone(
        "SELECT m.code, m.display_name, m.is_owner, m.active "
        "FROM gf_family_devices d JOIN gf_family_members m ON m.code = d.member_code "
        "WHERE d.token_hash = :h AND d.member_code = :c AND d.revoked_at IS NULL",
        {"h": _hash(token.strip()), "c": code})
    if not row or not row.get("active"):
        raise HTTPException(401, "Thiết bị chưa được trust hoặc đã bị khóa")
    execute("UPDATE gf_family_devices SET last_seen_at = now() WHERE token_hash = :h",
            {"h": _hash(token.strip())})
    return row


def _require_owner(code: Optional[str], token: Optional[str]) -> dict:
    me = _require_device(code, token)
    if not me.get("is_owner"):
        raise HTTPException(403, "Chỉ chủ gia đình mới tạo được link trust")
    return me


def _make_link(member_code: str, created_by: str, hours: int) -> dict:
    hours = max(1, min(int(hours or 72), 720))
    raw = secrets.token_urlsafe(32)
    expires = datetime.now(timezone.utc) + timedelta(hours=hours)
    execute(
        "INSERT INTO gf_family_links (token_hash, member_code, created_by, expires_at) "
        "VALUES (:h, :c, :by, :exp)",
        {"h": _hash(raw), "c": member_code, "by": created_by, "exp": expires})
    return {"link": f"gfcall://trust/{raw}", "expires_at": expires.isoformat()}


def _create_member(display_name: str, is_owner: bool, created_by: str, hours: int) -> dict:
    name = (display_name or "").strip()[:80]
    if not name:
        raise HTTPException(400, "Thiếu tên người nhà")
    _ensure_tables()
    for _ in range(10):
        code = "FAM-" + secrets.token_hex(3).upper()
        if not _member(code):
            break
    execute(
        "INSERT INTO gf_family_members (code, display_name, is_owner, created_by) "
        "VALUES (:c, :n, :o, :by)",
        {"c": code, "n": name, "o": bool(is_owner), "by": created_by})
    out = {"success": True, "member_code": code, "display_name": name,
           "is_owner": bool(is_owner)}
    out.update(_make_link(code, created_by, hours))
    out["message"] = "Link dùng một lần cho đúng thiết bị đó; ai có link cũng trust được, đừng chuyển tiếp."
    return out


class AdminCreateRequest(BaseModel):
    admin_code: str
    admin_token: str
    display_name: str
    is_owner: bool = False
    hours: int = 72


class OwnerCreateRequest(BaseModel):
    display_name: str
    hours: int = 72


class RedeemRequest(BaseModel):
    token: str
    device_label: Optional[str] = None


class PushSubscribeRequest(BaseModel):
    kind: str
    token: Optional[str] = None
    subscription: Optional[dict] = None


class CallAckRequest(BaseModel):
    call_id: str = ""
    ack_token: str = ""
    stage: str = "shown"
    platform: str = ""
    detail: str = ""


@router.post("/admin/members")
def admin_create_member(req: AdminCreateRequest):
    """Admin nội bộ tạo thành viên đầu tiên (chủ gia đình). Sau đó chủ
    tự tạo link cho người nhà ngay trong GF Call, không cần nội bộ."""
    admin_code = (req.admin_code or "").strip()
    row = fetchone("SELECT role FROM users WHERE employee_code = :c", {"c": admin_code})
    if not row or row.get("role") != "admin" or not verify_token(admin_code, req.admin_token, "admin"):
        raise HTTPException(403, "Chỉ admin mới tạo được thành viên gia đình đầu tiên")
    return _create_member(req.display_name, req.is_owner, f"admin:{admin_code}", req.hours)


@router.post("/redeem")
def redeem_link(req: RedeemRequest):
    raw = (req.token or "").strip()
    if len(raw) < 20 or len(raw) > 200:
        raise HTTPException(401, "Link trust không hợp lệ")
    _ensure_tables()
    claimed = fetchone_commit(
        "UPDATE gf_family_links SET used_at = now(), device_label = :label "
        "WHERE token_hash = :h AND used_at IS NULL AND expires_at > now() "
        "RETURNING member_code",
        {"h": _hash(raw), "label": (req.device_label or "")[:120]})
    if not claimed:
        raise HTTPException(401, "Link đã dùng hoặc hết hạn. Xin link mới.")
    member = _member(claimed["member_code"])
    if not member or not member.get("active"):
        raise HTTPException(403, "Thành viên đã bị khóa")
    device_token = secrets.token_urlsafe(32)
    execute(
        "INSERT INTO gf_family_devices (token_hash, member_code, device_label, last_seen_at) "
        "VALUES (:h, :c, :label, now())",
        {"h": _hash(device_token), "c": member["code"],
         "label": (req.device_label or "")[:120]})
    return {"success": True, "member_code": member["code"],
            "display_name": member["display_name"], "is_owner": bool(member["is_owner"]),
            "device_token": device_token, "message": "Trust thiết bị thành công"}


@router.get("/me")
def me(x_family_code: Optional[str] = Header(None, alias="X-Family-Code"),
       x_family_token: Optional[str] = Header(None, alias="X-Family-Token")):
    row = _require_device(x_family_code, x_family_token)
    return {"success": True, "member_code": row["code"],
            "display_name": row["display_name"], "is_owner": bool(row["is_owner"])}


@router.get("/members")
def members(x_family_code: Optional[str] = Header(None, alias="X-Family-Code"),
            x_family_token: Optional[str] = Header(None, alias="X-Family-Token")):
    me_row = _require_device(x_family_code, x_family_token)
    rows = fetchall(
        "SELECT code, display_name, is_owner FROM gf_family_members "
        "WHERE active = TRUE ORDER BY is_owner DESC, display_name")
    from app.core.push import has_push_subscription
    snap = manager.presence_snapshot([r["code"] for r in rows])
    out = []
    for r in rows:
        st = snap.get(r["code"], {})
        out.append({
            "member_code": r["code"], "display_name": r["display_name"],
            "is_owner": bool(r["is_owner"]), "is_me": r["code"] == me_row["code"],
            "online": bool(st.get("online")), "connected": bool(st.get("connected")),
            "status": st.get("status") or "offline",
            "push_ready": has_push_subscription(r["code"]),
        })
    return {"success": True, "me": me_row["code"], "members": out}


@router.post("/members")
def owner_create_member(req: OwnerCreateRequest,
                        x_family_code: Optional[str] = Header(None, alias="X-Family-Code"),
                        x_family_token: Optional[str] = Header(None, alias="X-Family-Token")):
    me_row = _require_owner(x_family_code, x_family_token)
    return _create_member(req.display_name, False, me_row["code"], req.hours)


@router.post("/members/{member_code}/link")
def owner_reissue_link(member_code: str,
                       x_family_code: Optional[str] = Header(None, alias="X-Family-Code"),
                       x_family_token: Optional[str] = Header(None, alias="X-Family-Token")):
    me_row = _require_owner(x_family_code, x_family_token)
    target = _member(member_code)
    if not target or not target.get("active"):
        raise HTTPException(404, "Không có thành viên này")
    out = {"success": True, "member_code": target["code"],
           "display_name": target["display_name"]}
    out.update(_make_link(target["code"], me_row["code"], 72))
    return out


@router.post("/members/{member_code}/deactivate")
def owner_deactivate(member_code: str,
                     x_family_code: Optional[str] = Header(None, alias="X-Family-Code"),
                     x_family_token: Optional[str] = Header(None, alias="X-Family-Token")):
    me_row = _require_owner(x_family_code, x_family_token)
    if member_code == me_row["code"]:
        raise HTTPException(400, "Không tự khóa chính mình")
    target = _member(member_code)
    if not target:
        raise HTTPException(404, "Không có thành viên này")
    execute("UPDATE gf_family_members SET active = FALSE WHERE code = :c",
            {"c": member_code})
    execute("UPDATE gf_family_devices SET revoked_at = now() "
            "WHERE member_code = :c AND revoked_at IS NULL", {"c": member_code})
    return {"success": True, "member_code": member_code}


@router.post("/push/subscribe")
def push_subscribe(req: PushSubscribeRequest,
                   x_family_code: Optional[str] = Header(None, alias="X-Family-Code"),
                   x_family_token: Optional[str] = Header(None, alias="X-Family-Token"),
                   user_agent: Optional[str] = Header(None, alias="User-Agent")):
    me_row = _require_device(x_family_code, x_family_token)
    from app.core import push as push_core
    if req.kind == "fcm":
        token = (req.token or "").strip()
        if not token:
            raise HTTPException(400, "Thiếu FCM token")
        push_core.save_subscription(me_row["code"], "fcm", token, None, None, user_agent)
    elif req.kind == "web":
        sub = req.subscription or {}
        endpoint = (sub.get("endpoint") or "").strip()
        keys = sub.get("keys") or {}
        if not endpoint or not keys.get("p256dh") or not keys.get("auth"):
            raise HTTPException(400, "Thiếu thông tin subscription")
        push_core.save_subscription(me_row["code"], "web", endpoint,
                                    keys["p256dh"], keys["auth"], user_agent)
    else:
        raise HTTPException(400, "kind phải là 'web' hoặc 'fcm'")
    return {"success": True}


@router.get("/ice-servers")
def ice_servers(x_family_code: Optional[str] = Header(None, alias="X-Family-Code"),
                x_family_token: Optional[str] = Header(None, alias="X-Family-Token")):
    _require_device(x_family_code, x_family_token)
    servers = [{"urls": "stun:stun.l.google.com:19302"},
               {"urls": "stun:stun1.l.google.com:19302"}]
    turn_host = (os.getenv("TURN_PUBLIC_HOST") or os.getenv("VPS_IP") or "").strip()
    turn_port = (os.getenv("TURN_PORT") or "3478").strip()
    turn_user = (os.getenv("TURN_USER") or "").strip()
    turn_pass = (os.getenv("TURN_PASS") or "").strip()
    if turn_host and turn_host not in ("127.0.0.1", "localhost") and turn_user and turn_pass:
        servers.append({
            "urls": [f"stun:{turn_host}:{turn_port}",
                     f"turn:{turn_host}:{turn_port}?transport=udp",
                     f"turn:{turn_host}:{turn_port}?transport=tcp"],
            "username": turn_user, "credential": turn_pass})
    return {"success": True, "iceServers": servers}


# ─── Push cuộc gọi đến (tái dùng FCM/Web sẵn, khóa theo mã FAM-) ────
def _push_incoming(target: str, caller_name: str, call_type: str,
                   call_id: str, ack_token: str, attempt: int = 1, ttl: int = None) -> None:
    try:
        from app.core.push import notify_user
        label = "Cuộc gọi video" if call_type == "video" else "Cuộc gọi thoại"
        url = f"/?incoming_call=1&call_id={call_id}"
        notify_user(target, f"{label} đến",
                    f"{caller_name or 'Người nhà'} đang gọi — bấm để nghe máy", url,
                    data={"type": "incoming_call", "call_id": call_id, "room_id": "",
                          "call_type": call_type, "caller_name": caller_name or "",
                          "ack_token": ack_token, "attempt": str(attempt),
                          "family": "1"},
                    ttl=max(5, int(ttl if ttl is not None else _RING_TTL_SEC)))
    except Exception as exc:
        logger.warning("family push error call=%s err=%s", call_id, type(exc).__name__)


def _push_cancel(targets: List[str], call_id: str) -> None:
    try:
        from app.core.push import notify_user
        for code in targets:
            notify_user(code, "", "", "/",
                        data={"type": "call_cancel", "call_id": call_id, "family": "1"},
                        ttl=60)
    except Exception:
        pass


def _prune_pending() -> None:
    now = time.monotonic()
    for cid in [c for c, v in _pending_calls.items() if v["expires"] <= now]:
        _pending_calls.pop(cid, None)


async def _deliver_pending(code: str) -> None:
    _prune_pending()
    now = time.monotonic()
    for pending in await bridge.load_pending_for(code):
        await manager.send_personal_message(pending["relay"], code)
        for ice in pending.get("ice", []):
            await manager.send_personal_message(ice, code)
    for pending in list(_pending_calls.values()):
        if code not in pending["targets"]:
            continue
        if now - pending["delivered"].get(code, 0.0) < 1.0:
            continue
        pending["delivered"][code] = now
        await manager.send_personal_message(pending["relay"], code)
        for ice in pending["ice"]:
            await manager.send_personal_message(ice, code)


async def _broadcast_presence() -> None:
    _ensure_tables()
    rows = fetchall("SELECT code FROM gf_family_members WHERE active = TRUE")
    codes = [r["code"] for r in rows]
    snap = manager.presence_snapshot(codes)
    payload = {"event": "family_presence",
               "online": [c for c in codes if snap.get(c, {}).get("online")],
               "connected": [c for c in codes if snap.get(c, {}).get("connected")]}
    await manager.broadcast_to_codes(payload, codes)


@router.post("/call-ack")
async def call_ack(body: CallAckRequest):
    cid = (body.call_id or "")[:64]
    pending = _pending_calls.get(cid) or await bridge.get_pending(cid)
    expected = (pending or {}).get("ack_token") or ""
    if not pending or not expected or not secrets.compare_digest(expected, body.ack_token or ""):
        return {"success": False}
    stage = (body.stage or "shown")[:24]
    logger.info("FAMILY_CALL_ACK call=%s stage=%s platform=%s", cid, stage,
                (body.platform or "")[:24])
    relay0 = pending.get("relay") or {}
    targets0 = pending.get("targets") or []
    if stage == "shown" and (body.platform or "") == "android-apk":
        await manager.broadcast_to_codes(
            {"event": "call_native_claimed", "call_id": cid}, targets0)
    if stage == "native_released":
        await manager.broadcast_to_codes(
            {"event": "call_native_released", "call_id": cid}, targets0)
    if stage in ("rejected", "declined"):
        caller = pending.get("caller") or relay0.get("from_code") or ""
        _pending_calls.pop(cid, None)
        await bridge.delete_pending(cid)
        if caller:
            await manager.broadcast_to_codes({
                "event": "call_reject", "call_id": cid,
                "call_type": relay0.get("call_type") or "audio",
                "from_code": targets0[0] if targets0 else "",
                "from_name": targets0[0] if targets0 else "",
                "reason": "Đã từ chối"}, [caller])
        await manager.broadcast_to_codes(
            {"event": "call_end", "call_id": cid, "silent": True,
             "reason": "native_rejected"}, targets0)
        _push_cancel(list({*targets0, caller}), cid)
    return {"success": True}


@router.get("/pending-call")
async def pending_call(x_family_code: Optional[str] = Header(None, alias="X-Family-Code"),
                       x_family_token: Optional[str] = Header(None, alias="X-Family-Token")):
    me_row = _require_device(x_family_code, x_family_token)
    code = me_row["code"]
    _prune_pending()
    candidates = list(_pending_calls.items())
    for pending in await bridge.load_pending_for(code):
        cid = (pending.get("relay") or {}).get("call_id") or ""
        if cid and cid not in _pending_calls:
            candidates.append((cid, pending))
    for cid, pending in candidates:
        if code in pending.get("targets", []):
            relay = pending.get("relay") or {}
            return {"has_call": True, "call_id": cid,
                    "call_type": relay.get("call_type") or "audio",
                    "from_code": relay.get("from_code") or pending.get("caller") or "",
                    "from_name": relay.get("from_name") or pending.get("caller") or ""}
    return {"has_call": False}


# ─── WebSocket signaling 1-1 ────────────────────────────────────────
@router.websocket("/ws")
async def family_ws(websocket: WebSocket,
                    member_code: str = Query(default=""),
                    client_id: str = Query(default="", max_length=80)):
    protocols = [x.strip() for x in
                 (websocket.headers.get("sec-websocket-protocol") or "").split(",") if x.strip()]
    token = ""
    if "gf-auth.v1" in protocols:
        idx = protocols.index("gf-auth.v1")
        if idx + 1 < len(protocols):
            token = protocols[idx + 1]
    loop = asyncio.get_running_loop()
    try:
        me_row = await loop.run_in_executor(
            None, lambda: _require_device(member_code.strip(), token))
    except Exception:
        try:
            await websocket.close(code=1008)
        except Exception:
            pass
        return
    code = me_row["code"]
    await manager.connect(websocket, code, client_id=client_id.strip(),
                          subprotocol="gf-auth.v1" if token else None)
    logger.info("FAMILY_WS_CONNECT user=%s", code)
    try:
        await _broadcast_presence()
        await _deliver_pending(code)
        now = time.monotonic()
        buffered = [i for i in _signal_buffer.pop(code, []) if i["expires"] > now]
        for item in buffered:
            await manager.send_personal_message(item["relay"], code)
        for relay in await bridge.pop_signals(code):
            await manager.send_personal_message(relay, code)
        while True:
            try:
                data = await websocket.receive_json()
            except ValueError:
                continue
            manager.touch(websocket)
            if not isinstance(data, dict):
                continue
            ev = data.get("event")
            if ev == "ping":
                try:
                    await manager.send_personal_message({"event": "pong", "ts": data.get("ts")}, code)
                except Exception:
                    break
                continue
            if ev not in ("call_offer", "call_answer", "call_ice",
                          "call_reject", "call_end", "call_busy"):
                continue  # chỉ nghe gọi: không chat/typing/group
            target = str(data.get("target_code") or "").strip()
            call_id = str(data.get("call_id") or "")[:64]
            if not target or target == code or not call_id:
                continue
            target_row = await loop.run_in_executor(None, _member, target)
            if not target_row or not target_row.get("active"):
                await manager.send_personal_message(
                    {"event": "call_unavailable", "call_id": call_id,
                     "reason": "Người nhà này không còn trong danh bạ"}, code)
                continue
            if ev == "call_offer" and not data.get("restart") \
                    and not rate_allow(f"family:call:{code}", 10, 60):
                await manager.send_personal_message(
                    {"event": "call_unavailable", "call_id": call_id,
                     "reason": "Gọi quá nhanh, vui lòng chờ một phút rồi thử lại"}, code)
                continue
            relay = {"event": ev, "call_id": call_id,
                     "call_type": "video" if data.get("call_type") == "video" else "audio",
                     "from_code": code, "from_name": me_row["display_name"]}
            if "sdp" in data:
                relay["sdp"] = data["sdp"]
            if "candidate" in data:
                relay["candidate"] = data["candidate"]
            if "reason" in data:
                relay["reason"] = str(data.get("reason") or "")[:160]
            if data.get("restart"):
                relay["restart"] = True
            logger.info("FAMILY_SIGNAL ev=%s call=%s from=%s to=%s type=%s",
                        ev, call_id, code, target, relay["call_type"])
            _prune_pending()
            if ev == "call_offer" and not data.get("restart"):
                from app.core.push import has_push_subscription
                online = manager.is_online(target)
                has_push = await loop.run_in_executor(None, has_push_subscription, target)
                def _has_device():
                    row = fetchone(
                        "SELECT COUNT(*) AS n FROM gf_family_devices "
                        "WHERE member_code = :c AND revoked_at IS NULL", {"c": target})
                    return bool(row and int(row.get("n") or 0) > 0)
                has_device = await loop.run_in_executor(None, _has_device)
                if not online and not has_push and not has_device:
                    await manager.send_personal_message(
                        {"event": "call_unavailable", "call_id": call_id,
                         "reason": "Người nhà chưa trust thiết bị nào — gửi link trust trước"},
                        code)
                    continue
                ack_token = secrets.token_urlsafe(24)
                _pending_calls[call_id] = {
                    "relay": relay, "targets": [target], "caller": code,
                    "ack_token": ack_token, "ice": [], "delivered": {},
                    "expires": time.monotonic() + _RING_TTL_SEC}
                await bridge.save_pending(call_id, _pending_calls[call_id])
                if has_push:
                    _push_incoming(target, relay["from_name"], relay["call_type"],
                                   call_id, ack_token)
                    def _repeat():
                        elapsed = 0
                        for attempt, at_sec in enumerate((8, 16, 25, 35), start=2):
                            time.sleep(at_sec - elapsed)
                            elapsed = at_sec
                            if bridge.enabled:
                                still = bridge.pending_exists_sync(call_id)
                            else:
                                _prune_pending()
                                still = call_id in _pending_calls
                            if not still:
                                return
                            _push_incoming(target, relay["from_name"], relay["call_type"],
                                           call_id, ack_token, attempt=attempt,
                                           ttl=int(_RING_TTL_SEC - at_sec))
                    threading.Thread(target=_repeat, daemon=True).start()
                if not online:
                    await manager.send_personal_message(
                        {"event": "call_ringing", "call_id": call_id,
                         "reason": "Đang đổ chuông…"}, code)
                    # KHÔNG continue: presence worker kia có thể chưa đồng bộ
                    # (5s/lượt) — vẫn broadcast qua Redis, máy nhận đang mở
                    # app ở worker khác nhận offer ngay; máy ngủ nhận qua
                    # pending khi mở app + push đánh thức.
            if ev == "call_ice" and call_id in _pending_calls \
                    and _pending_calls[call_id]["caller"] == code:
                buf = _pending_calls[call_id]["ice"]
                if len(buf) < 50:
                    buf.append(relay)
                    await bridge.add_pending_ice(call_id, relay)
                # vẫn broadcast ICE bên dưới (presence cross-worker có thể trễ)
            if ev == "call_ice" and call_id not in _pending_calls:
                await bridge.add_pending_ice(call_id, relay)
            if ev in ("call_end", "call_reject", "call_answer", "call_busy"):
                _pending_calls.pop(call_id, None)
                await bridge.delete_pending(call_id)
                _push_cancel(list({target, code}), call_id)
            if ev != "call_offer" or data.get("restart"):
                if not manager.is_online(target):
                    buf = [i for i in _signal_buffer.get(target, [])
                           if i["expires"] > time.monotonic()]
                    buf.append({"relay": relay,
                                "expires": time.monotonic() + _SIGNAL_TTL_SEC})
                    _signal_buffer[target] = buf[-100:]
                    await bridge.buffer_signal(target, relay)
            await manager.broadcast_to_codes(relay, [target])
            if ev in ("call_answer", "call_reject", "call_end") and not data.get("restart"):
                others = [m for m in list(getattr(manager, "_by_code", {}).get(code) or ())
                          if m.ws is not websocket]
                for other in others:
                    try:
                        async with other.send_lock:
                            await other.ws.send_json(
                                {"event": "call_handled_elsewhere",
                                 "call_id": call_id, "action": ev})
                    except Exception:
                        pass
    except WebSocketDisconnect:
        pass
    except Exception as exc:
        logger.warning("family ws error user=%s err=%s", code, type(exc).__name__)
    finally:
        fully = await manager.disconnect(websocket, code)
        if fully:
            try:
                await _broadcast_presence()
            except Exception:
                pass
