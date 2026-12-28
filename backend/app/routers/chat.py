"""
Router Chat Nội bộ — WebSocket + REST API.

Hoạt động ĐỘC LẬP với hệ thống SSE (`core/events.py`).
- Realtime:   WS `/api/chat/ws` (token qua Sec-WebSocket-Protocol, dual-accept query cũ)...&employee_code=...`
- REST:       `GET /api/chat/rooms`, `GET /api/chat/messages/{room_id}`,
              `POST /api/chat/rooms`

Message path: validate → bounded batch commit → acknowledgement/fan-out.
"""
import asyncio
import json
import logging
from logging.handlers import RotatingFileHandler
import os
import re
import secrets
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, List, Optional, Tuple

from fastapi import APIRouter, HTTPException, Header, Query, UploadFile, File, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse
from pydantic import BaseModel
from sqlalchemy import and_, or_, func, text

from app.core.auth import verify_session, verify_token
from app.core.chat_persist import (
    PendingMessage,
    build_optimistic_payload,
    new_message_id,
    persist_queue,
)
from app.core.chat_files import signed_file_url, validate_attachment, verify_file_signature
from app.core.chat_redis import ChatRedisBridge
from app.core.chat_ws import ConnectionManager
from app.core.logging_config import SensitiveDataFilter, set_request_id, get_request_id
from app.core.rate_limit import allow as rate_allow
from app.core.session import SessionLocal
from app.models import ChatRoom, ChatRoomMember, ChatRoomUserState, ChatMessage, Employee, User
from app.services.upload_service import save_chat_upload, chat_image_thumbnail, CHAT_UPLOAD_BASE

# Dedicated structured logger for Voice/Video Call diagnostics -> backend/logs/chat_call.log
_CALL_LOG_PATH = Path(__file__).resolve().parents[2] / "logs" / "chat_call.log"
call_logger = logging.getLogger("chat.call")
call_logger.setLevel(logging.INFO)
if not any(isinstance(h, RotatingFileHandler) for h in call_logger.handlers):
    try:
        _CALL_LOG_PATH.parent.mkdir(parents=True, exist_ok=True)
        _fh = RotatingFileHandler(str(_CALL_LOG_PATH), maxBytes=5 * 1024 * 1024, backupCount=3, encoding="utf-8")
        _fh.setFormatter(logging.Formatter("%(asctime)s | %(levelname)s | rid=%(request_id)s | %(message)s"))
        _fh.addFilter(SensitiveDataFilter())
        call_logger.addHandler(_fh)
    except Exception:
        pass


def _ice_candidate_summary(cand) -> str:
    if not isinstance(cand, dict):
        return "raw"
    raw = str(cand.get("candidate") or "")
    m_typ = re.search(r"\btyp\s+(\w+)", raw)
    m_proto = re.search(r"candidate:\S+\s+\d+\s+(\w+)", raw)
    return f"{m_proto.group(1).lower() if m_proto else '?'}/{m_typ.group(1) if m_typ else '?'}"
from app.services.chat_archive_service import (
    CHAT_ARCHIVE_BASE,
    archive_messages,
    delete_archive,
    list_archives,
    preview_message_archive,
    restore_archive,
    upload_archive,
)


class RoomCreate(BaseModel):
    type: str = "direct"
    name: Optional[str] = None
    department: Optional[str] = None
    member_codes: List[str] = []


class RoomRename(BaseModel):
    name: str


class MemberUpdate(BaseModel):
    employee_codes: List[str] = []


class ChatArchiveRequest(BaseModel):
    start_date: str
    end_date: str
    room_types: List[str] = ["department", "group", "direct"]
    room_ids: List[str] = []


class ChatRestoreRequest(BaseModel):
    filename: str


class ReactionRequest(BaseModel):
    emoji: str


class ForwardRequest(BaseModel):
    message_ids: List[str]
    room_id: str


class CallAckRequest(BaseModel):
    call_id: str = ""
    ack_token: str = ""
    stage: str = "shown"
    platform: str = ""
    detail: str = ""


class PresenceOfflineRequest(BaseModel):
    client_id: str = ""


router = APIRouter(prefix="/api/chat", tags=["chat"])
manager = ConnectionManager()
redis_bridge = ChatRedisBridge(manager)

_CLOSE_CODE_UNAUTHORIZED = 1008

# Room-member cache: room_id → (expires_monotonic, codes)
# Tránh query DB mỗi tin nhắn khi group spam.
_ROOM_MEMBER_TTL_SEC = 30.0
_room_member_cache: Dict[str, Tuple[float, List[str]]] = {}
# Membership check cache: (room_id, employee_code) → (expires, ok)
_MEMBER_CHECK_TTL_SEC = 60.0
_member_check_cache: Dict[Tuple[str, str], Tuple[float, bool]] = {}

# Cuộc gọi đang chờ máy nhận mở app (máy tắt/màn hình khoá): giữ offer + ICE
# trong TTL đổ chuông, đồng thời bắn push đánh thức. Máy nhận mở app (WS
# connect) trong TTL sẽ nhận lại offer và hiện Nghe/Từ chối. Hết TTL hoặc
# người gọi huỷ (call_end) thì xoá — không kết luận "không trực tuyến" ngay
# khi người nhận còn thiết bị đã đăng ký push.
_CALL_RING_TTL_SEC = 45.0
_pending_calls: Dict[str, dict] = {}
# Tín hiệu cuộc gọi đang diễn ra khi phía kia rớt WebSocket (restart offer/
# answer/ICE/end...): đệm 60 giây theo người nhận, WS reconnect giao lại.
# Media WebRTC chạy P2P độc lập; mất WS không được làm out cuộc gọi oan.
_CALL_SIGNAL_TTL_SEC = 60.0
_call_signal_buffer: Dict[str, list] = {}


def _prune_pending_calls() -> None:
    now = time.monotonic()
    for cid in [c for c, v in _pending_calls.items() if v["expires"] <= now]:
        _pending_calls.pop(cid, None)


def _push_incoming_call(targets: List[str], caller_name: str, call_type: str,
                        room_id: str, call_id: str, ack_token: str = "",
                        attempt: int = 1, ttl: int = None) -> None:
    """Push đánh thức máy nhận; bấm thông báo mở đúng phòng/call, WS connect
    nhận lại offer đang chờ. Nhắc lại nhiều lượt trong 45s: iOS renotify,
    Android native chuông/rung lặp; hết chuông push hết TTL."""
    try:
        from app.core.push import notify_user
        label = "Cuộc gọi video" if call_type == "video" else "Cuộc gọi thoại"
        url = f"/chat?incoming_call=1&call_id={call_id}&room_id={room_id}"
        for code in targets:
            notify_user(
                code,
                f"{label} đến",
                f"{caller_name or 'GoldenFarm'} đang gọi — bấm để nghe máy",
                url,
                data={"type": "incoming_call", "call_id": call_id, "room_id": room_id,
                      "call_type": call_type, "caller_name": caller_name or "",
                      "ack_token": ack_token, "attempt": str(attempt)},
                ttl=max(5, int(ttl if ttl is not None else _CALL_RING_TTL_SEC)),
            )
    except Exception as exc:  # push hỏng không được làm hỏng luồng gọi
        call_logger.warning("CALL_PUSH_ERROR call_id=%s err=%s", call_id, type(exc).__name__)


def _push_call_cancel(targets: List[str], call_id: str) -> None:
    """Tắt chuông native/thông báo iOS khi đã nghe/từ chối/kết thúc ở máy khác."""
    try:
        from app.core.push import notify_user
        for code in targets:
            notify_user(code, "", "", "/chat",
                        data={"type": "call_cancel", "call_id": call_id}, ttl=60)
    except Exception:
        pass


def _buffer_call_signal(target: str, relay: dict) -> None:
    now = time.monotonic()
    buf = [item for item in _call_signal_buffer.get(target, []) if item["expires"] > now]
    buf.append({"relay": relay, "expires": now + _CALL_SIGNAL_TTL_SEC})
    _call_signal_buffer[target] = buf[-100:]


async def _deliver_buffered_call_signals(code: str) -> None:
    now = time.monotonic()
    buf = [item for item in _call_signal_buffer.pop(code, []) if item["expires"] > now]
    for item in buf:
        await manager.send_personal_message(item["relay"], code)
    for relay in await redis_bridge.pop_signals(code):
        await manager.send_personal_message(relay, code)


async def _deliver_pending_calls(code: str) -> None:
    """Máy vừa kết nối WS: giao lại offer đang chờ cho user này (nếu còn hạn
    và người gọi còn online). Giao lại tối đa mỗi 8 giây/user để app bị giết
    rồi mở lại vẫn nhận được, frontend tự bỏ qua offer trùng call_id."""
    _prune_pending_calls()
    now = time.monotonic()
    remote_pending = await redis_bridge.load_pending_for(code)
    for pending in remote_pending:
        await manager.send_personal_message(pending["relay"], code)
        for ice in pending.get("ice", []):
            await manager.send_personal_message(ice, code)
    for pending in list(_pending_calls.values()):
        if code not in pending["targets"]:
            continue
        # Người gọi rớt WS tạm thời vẫn giữ pending tới hết TTL đổ chuông;
        # xoá ngay ở đây làm máy nhận mở app không thấy cuộc gọi.
        last = pending["delivered"].get(code, 0.0)
        if now - last < 1.0:
            continue
        pending["delivered"][code] = now
        await manager.send_personal_message(pending["relay"], code)
        for ice in pending["ice"]:
            await manager.send_personal_message(ice, code)


async def start_chat_runtime() -> None:
    """Gọi từ main startup — heartbeat, persist worker, Redis bridge."""
    await manager.start()
    await persist_queue.start()
    await redis_bridge.start()


async def stop_chat_runtime() -> None:
    """Gọi từ main shutdown — flush queue + huỷ background tasks."""
    await persist_queue.stop()
    await redis_bridge.stop()
    await manager.stop()


def invalidate_room_member_cache(room_id: Optional[str] = None) -> None:
    """Gọi khi thêm/bớt thành viên / đổi phòng ban."""
    if room_id is None:
        _room_member_cache.clear()
        _member_check_cache.clear()
        return
    _room_member_cache.pop(room_id, None)
    dead_keys = [k for k in _member_check_cache if k[0] == room_id]
    for k in dead_keys:
        _member_check_cache.pop(k, None)


def _normalize_user(u: dict) -> dict:
    """Chuẩn hoá dict user từ verify_session (REST) và _resolve_ws_user (WS)."""
    return {
        "employee_code": u.get("user_code") or u.get("employee_code") or "",
        "role": u.get("user_role") or u.get("role") or "user",
        "department": u.get("department") or "",
        "full_name": u.get("full_name") or "",
    }


def _require_admin(
    x_user_code: Optional[str],
    x_user_role: Optional[str],
    x_user_dept: Optional[str],
    x_user_token: Optional[str],
) -> dict:
    user = _normalize_user(verify_session(x_user_code, x_user_role, x_user_dept, x_user_token))
    if user["role"] != "admin":
        raise HTTPException(status_code=403, detail="Chỉ quản trị viên được quản lý backup chat")
    return user


def _same_dept(a: Optional[str], b: Optional[str]) -> bool:
    return bool(a) and bool(b) and (a.strip().lower() == b.strip().lower())


def _department_member_codes(db, department: str) -> List[str]:
    """Danh sách nhân viên CÓ tài khoản thuộc phòng ban (dùng cho phòng department)."""
    if not department:
        return []
    rows = (
        db.query(User.employee_code)
        .join(Employee, Employee.employee_code == User.employee_code)
        .filter(Employee.department == department)
        .all()
    )
    codes = [r[0] for r in rows]
    # Admin can view every department room but may have no Employee row
    # in that department; include admins so their own messages get ack.
    admin_rows = db.query(User.employee_code).filter(User.role == "admin").all()
    for r in admin_rows:
        if r[0] not in codes:
            codes.append(r[0])
    return codes


def _is_room_member(db, room: Optional[ChatRoom], employee_code: str) -> bool:
    """Thành viên phòng: bảng member cho direct/group, phòng ban là theo employees.department.

    Admin được xem/quản lý mọi phòng phòng ban (để quản trị toàn hệ thống).
    """
    if not room:
        return False
    if room.type == "department":
        role = db.query(User.role).filter(User.employee_code == employee_code).first()
        if role and role[0] == "admin":
            return True
        dept = db.query(Employee.department).filter(Employee.employee_code == employee_code).first()
        return dept is not None and _same_dept(dept[0], room.department)
    return (
        db.query(ChatRoomMember)
        .filter(ChatRoomMember.room_id == room.id, ChatRoomMember.employee_code == employee_code)
        .count()
        > 0
    )


def _ensure_chat_user_state_table(db) -> None:
    db.execute(text("""
        CREATE TABLE IF NOT EXISTS chat_room_user_states (
            id SERIAL PRIMARY KEY,
            room_id VARCHAR(36) NOT NULL REFERENCES chat_rooms(id) ON DELETE CASCADE,
            employee_code VARCHAR NOT NULL REFERENCES users(employee_code) ON DELETE CASCADE,
            hidden_at TIMESTAMP NULL,
            deleted_at TIMESTAMP NULL,
            updated_at TIMESTAMP NULL,
            CONSTRAINT uq_chat_room_user_state UNIQUE (room_id, employee_code)
        )
    """))
    db.execute(text("CREATE INDEX IF NOT EXISTS idx_chat_room_user_states_user ON chat_room_user_states (employee_code)"))
    db.commit()


def _room_user_state(db, room_id: str, employee_code: str):
    _ensure_chat_user_state_table(db)
    return (db.query(ChatRoomUserState)
            .filter(ChatRoomUserState.room_id == room_id,
                    ChatRoomUserState.employee_code == employee_code).first())


def _set_room_user_state(db, room_id: str, employee_code: str, *, hide=False, delete=False, unhide=False):
    state = _room_user_state(db, room_id, employee_code)
    if not state:
        state = ChatRoomUserState(room_id=room_id, employee_code=employee_code)
        db.add(state)
    now = datetime.utcnow()
    if hide:
        state.hidden_at = now
    if delete:
        state.deleted_at = now
        state.hidden_at = now
    if unhide:
        state.hidden_at = None
    state.updated_at = now
    db.commit()
    return state


def _ensure_department_room(db, department: str) -> Optional[ChatRoom]:
    """Tự tạo phòng phòng ban nếu chưa tồn tại (chạy khi user mở Chat)."""
    if not department:
        return None
    room = (
        db.query(ChatRoom)
        .filter(ChatRoom.type == "department", ChatRoom.department == department)
        .first()
    )
    if room:
        return room
    room = ChatRoom(type="department", name=department, department=department, owner_code=None)
    db.add(room)
    db.commit()
    db.refresh(room)
    return room


def _can_manage_room(user: dict, room: Optional[ChatRoom]) -> bool:
    """Quyền quản lý phòng (đổi tên / thêm bớt thành viên / xoá).

    - admin: mọi phòng.
    - trưởng phòng (head): phòng phòng ban đúng phòng ban của mình.
    - chủ nhóm (owner): nhóm do mình tạo.
    """
    if not room:
        return False
    if user["role"] == "admin":
        return True
    if room.type == "department":
        return user["role"] == "head" and _same_dept(user["department"], room.department)
    if room.type == "group":
        return room.owner_code == user["employee_code"]
    return False


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------
def _json_field(value, fallback):
    try:
        parsed = json.loads(value) if value else fallback
        return parsed if isinstance(parsed, type(fallback)) else fallback
    except Exception:
        return fallback


def _serialize_message(msg: ChatMessage, sender_name: str = "") -> dict:
    recalled = bool(getattr(msg, "recalled_at", None))
    return {
        "id": msg.id,
        "room_id": msg.room_id,
        "sender_id": msg.sender_id,
        "sender_name": sender_name,
        "content": "" if recalled else msg.content,
        "attachment_url": None if recalled else signed_file_url(msg.attachment_url),
        "attachment_name": msg.attachment_name,
        "attachment_type": msg.attachment_type,
        "attachment_size": msg.attachment_size,
        "is_pinned": bool(msg.is_pinned),
        "pinned_by": msg.pinned_by,
        "pinned_at": msg.pinned_at.isoformat() if msg.pinned_at else None,
        "reply_to_id": getattr(msg, "reply_to_id", None),
        "reply_preview": _json_field(getattr(msg, "reply_preview", None), {}),
        "recalled_at": msg.recalled_at.isoformat() if getattr(msg, "recalled_at", None) else None,
        "forwarded_from": getattr(msg, "forwarded_from", None),
        "reactions": _json_field(getattr(msg, "reactions", None), {}),
        "read_by": _json_field(getattr(msg, "read_by", None), []),
        "created_at": msg.created_at.isoformat() if msg.created_at else None,
    }


def _pinned_messages(db, room_id: str, deleted_after=None) -> List[dict]:
    """Tin nhắn đang ghim của phòng (mới ghim trước)."""
    query = (db.query(ChatMessage)
        .filter(ChatMessage.room_id == room_id, ChatMessage.is_pinned == 1))
    if deleted_after:
        query = query.filter(ChatMessage.created_at > deleted_after)
    rows = (query
        .order_by(ChatMessage.pinned_at.desc())
        .limit(50)
        .all()
    )
    return [_serialize_message(m, _sender_name(db, m.sender_id)) for m in rows]


def _sender_name(db, employee_code: Optional[str]) -> str:
    if not employee_code:
        return ""
    row = db.query(Employee.full_name).filter(Employee.employee_code == employee_code).first()
    return row[0] if row else employee_code


def _room_member_codes(room_id: str, *, use_cache: bool = True) -> List[str]:
    """Danh sách thành viên phòng — có TTL cache để giảm DB hit khi spam."""
    if use_cache:
        cached = _room_member_cache.get(room_id)
        if cached and cached[0] > time.monotonic():
            return cached[1]

    db = SessionLocal()
    try:
        room = db.get(ChatRoom, room_id)
        if not room:
            codes: List[str] = []
        elif room.type == "department":
            codes = _department_member_codes(db, room.department or "")
        else:
            rows = (
                db.query(ChatRoomMember.employee_code)
                .filter(ChatRoomMember.room_id == room_id)
                .all()
            )
            codes = [r[0] for r in rows]
    finally:
        db.close()

    _room_member_cache[room_id] = (time.monotonic() + _ROOM_MEMBER_TTL_SEC, codes)
    return codes


def _cached_is_member(room_id: str, employee_code: str) -> bool:
    """Membership check với cache ngắn — tránh DB sync mỗi tin nhắn."""
    key = (room_id, employee_code)
    cached = _member_check_cache.get(key)
    if cached and cached[0] > time.monotonic():
        return cached[1]

    db = SessionLocal()
    try:
        room = db.get(ChatRoom, room_id)
        ok = _is_room_member(db, room, employee_code)
    finally:
        db.close()
    _member_check_cache[key] = (time.monotonic() + _MEMBER_CHECK_TTL_SEC, ok)
    return ok


def _online_codes() -> set:
    """
    Employee_code đang online hoặc vừa mới hoạt động trong grace.

    Giữ tên hàm cũ cho contacts/rooms/members; trạng thái chi tiết nằm trong
    presence_snapshot để client phân biệt online/recent/offline.
    """
    return set(manager.visible_presence_codes())


def _presence_payload(changed_code: Optional[str] = None) -> dict:
    snapshot = manager.presence_snapshot()
    visible = [
        code for code, item in snapshot.items()
        if item["status"] in ("online", "recent")
    ]
    changed = snapshot.get(changed_code or "", {})
    return {
        "event": "presence",
        # online giữ tương thích client cũ: gồm online thật + recent trong grace.
        "online": visible,
        "connected": manager.active_connections(),
        "presence": snapshot,
        "changed": changed_code,
        "status": changed.get("status"),
        "last_seen_at": changed.get("last_seen_at"),
        "grace_seconds": changed.get("grace_seconds"),
    }



def _chat_push_body(message: dict) -> str:
    """Nội dung hiển thị trên thông báo đẩy cho 1 tin nhắn chat."""
    content = (message.get("content") or "").strip()
    if content:
        return content[:140]
    name = (message.get("attachment_name") or "").strip()
    kind = (message.get("attachment_type") or "").lower()
    if kind.startswith("image"):
        return "[Hình ảnh]"
    if kind.startswith("audio"):
        return "[Tin nhắn thoại]"
    if kind.startswith("video"):
        return "[Video]"
    return f"[Tệp đính kèm] {name}".strip()


def _push_chat_message(message: dict, members: List[str], sender_code: str,
                       body: Optional[str] = None) -> None:
    """Đẩy thông báo cho MỌI thành viên phòng trừ người gửi — luôn luôn,
    kể cả khi đang online/mở app (giống Zalo). notify_user tự chạy thread
    nền cho từng user (FCM APK + Web Push PWA), lỗi push không chặn chat.
    Chỉ user đã đăng ký nhận đẩy (push_subscriptions) mới nhận được."""
    try:
        from app.core.push import notify_user
        title = (message.get("sender_name") or "").strip() or "GoldenFarm"
        text = body or _chat_push_body(message)
        seen = set()
        for code in members or []:
            if not code or code == sender_code or code in seen:
                continue
            seen.add(code)
            notify_user(code, title, text, "/chat")
    except Exception as exc:  # push hỏng không được làm hỏng luồng chat
        print(f"Chat push error: {exc}")

async def _broadcast_presence(changed_code: Optional[str] = None) -> None:
    """Broadcast snapshot presence tới mọi socket đang kết nối."""
    payload = _presence_payload(changed_code)
    connected = manager.active_connections()
    if connected:
        await manager.broadcast_to_room(payload, connected)
    manager.mark_presence_announced(payload["presence"])


async def _presence_transition_hook(changed_codes: List[str]) -> None:
    await _broadcast_presence(changed_codes[0] if changed_codes else None)


manager.set_presence_hook(_presence_transition_hook)


def _resolve_ws_user(employee_code: str, token: str) -> Optional[dict]:
    """Xác thực token cho WebSocket (WS không gửi Header Authorization)."""
    db = SessionLocal()
    try:
        user = db.query(User).filter(User.employee_code == employee_code).first()
        if not user or not token:
            return None
        if not verify_token(employee_code, token, user.role):
            return None
        emp = db.query(Employee).filter(Employee.employee_code == employee_code).first()
        return {
            "employee_code": employee_code,
            "role": user.role,
            "full_name": emp.full_name if emp else employee_code,
        }
    finally:
        db.close()


async def _handle_incoming_message(user: dict, data: dict) -> Optional[dict]:
    """Validate and commit before broadcasting; database I/O runs off-loop."""
    if not isinstance(data, dict):
        raise ValueError("Dữ liệu tin nhắn không hợp lệ")

    # Application-level heartbeat từ client
    event = data.get("event")
    if event in ("pong", "ping"):
        return None

    for field, maximum in {"room_id": 36, "content": 10000, "attachment_url": 512,
                           "attachment_name": 255, "attachment_type": 50,
                           "client_temp_id": 100, "reply_to_id": 36,
                           "forwarded_from": 255}.items():
        value = data.get(field)
        if value is not None and (not isinstance(value, str) or len(value) > maximum):
            raise ValueError(f"Trường {field} không hợp lệ hoặc quá dài")
    size = data.get("attachment_size")
    if size is not None and (type(size) is not int or not 0 <= size <= 10 * 1024 * 1024):
        raise ValueError("Kích thước tệp không hợp lệ")

    room_id = (data.get("room_id") or "").strip()
    content = (data.get("content") or "").strip()
    attachment_url = (data.get("attachment_url") or "").strip() or None
    attachment_name = (data.get("attachment_name") or "").strip() or None
    attachment_type = (data.get("attachment_type") or "").strip() or None
    attachment_size = data.get("attachment_size")
    client_temp_id = (data.get("client_temp_id") or "").strip() or None
    reply_to_id = (data.get("reply_to_id") or "").strip() or None
    forwarded_from = (data.get("forwarded_from") or "").strip() or None
    reply_preview = None
    if reply_to_id:
        def _load_reply():
            db = SessionLocal()
            try:
                orig = db.get(ChatMessage, reply_to_id)
                if not orig or orig.room_id != room_id or getattr(orig, "recalled_at", None):
                    return None
                return json.dumps({
                    "sender_name": _sender_name(db, orig.sender_id),
                    "content": (orig.content or "")[:300],
                    "attachment_name": orig.attachment_name,
                }, ensure_ascii=False)
            finally:
                db.close()
        reply_preview = await asyncio.get_running_loop().run_in_executor(None, _load_reply)
        if not reply_preview:
            raise ValueError("Tin nhắn trả lời không còn tồn tại")

    if not room_id or (not content and not attachment_url):
        raise ValueError("Tin nhắn hoặc phòng chat trống")

    # Membership check — cache hit = 0 DB round-trip
    loop = asyncio.get_running_loop()
    is_member = await loop.run_in_executor(
        None, _cached_is_member, room_id, user["employee_code"]
    )
    if not is_member:
        raise ValueError("Bạn không còn là thành viên phòng chat")

    if attachment_url:
        attachment_url = validate_attachment(attachment_url)

    msg_id = new_message_id()
    created_at = datetime.utcnow()

    pending = PendingMessage(
        id=msg_id,
        room_id=room_id,
        sender_id=user["employee_code"],
        content=content,
        attachment_url=attachment_url,
        attachment_name=attachment_name,
        attachment_type=attachment_type,
        attachment_size=attachment_size,
        reply_to_id=reply_to_id,
        reply_preview=reply_preview,
        forwarded_from=forwarded_from,
        created_at=created_at,
    )

    await persist_queue.persist(pending)

    return build_optimistic_payload(
        msg_id=msg_id,
        room_id=room_id,
        sender_id=user["employee_code"],
        sender_name=user.get("full_name") or user["employee_code"],
        content=content,
        attachment_url=signed_file_url(attachment_url),
        attachment_name=attachment_name,
        attachment_type=attachment_type,
        attachment_size=attachment_size,
        created_at=created_at,
        client_temp_id=client_temp_id,
        reply_to_id=reply_to_id,
        reply_preview=_json_field(reply_preview, {}),
        forwarded_from=forwarded_from,
    )


# ---------------------------------------------------------------------------
# WebSocket — realtime chat
# ---------------------------------------------------------------------------
@router.websocket("/ws")
async def chat_ws(
    websocket: WebSocket,
    token: str = Query(default=""),
    employee_code: str = Query(default=""),
    client_id: str = Query(default="", max_length=80),
):
    # Auth: ưu tiên token qua Sec-WebSocket-Protocol (không nằm trong URL/log
    # proxy). Dual-accept query token cho client cũ, có log warning để biết
    # khi nào tắt fallback. Mốc tắt: sau khi OTA mới phủ hết máy đang dùng.
    set_request_id()
    _protocols = [x.strip() for x in (websocket.headers.get("sec-websocket-protocol") or "").split(",") if x.strip()]
    _auth_token = ""
    _auth_mode = "none"
    if "gf-auth.v1" in _protocols:
        _idx = _protocols.index("gf-auth.v1")
        if _idx + 1 < len(_protocols):
            _auth_token = _protocols[_idx + 1]
            _auth_mode = "subprotocol"
    if not _auth_token and token.strip():
        _auth_token = token.strip()
        _auth_mode = "legacy-query"
        call_logger.warning("WS_AUTH_LEGACY_QUERY user=%s (client cu, can OTA moi)", employee_code.strip())
    loop = asyncio.get_running_loop()
    user = await loop.run_in_executor(
        None, _resolve_ws_user, employee_code.strip(), _auth_token
    )
    if user is None:
        # accept rồi close, hoặc close trước accept tuỳ Starlette version.
        try:
            await websocket.close(code=_CLOSE_CODE_UNAUTHORIZED)
        except Exception:
            pass
        return

    code = user["employee_code"]
    await manager.connect(websocket, code, client_id=client_id.strip(),
                          subprotocol="gf-auth.v1" if _auth_mode == "subprotocol" else None)
    call_logger.info("WS_CONNECT user=%s auth=%s", code, _auth_mode)
    try:
        await _broadcast_presence(code)
        await _deliver_pending_calls(code)
        await _deliver_buffered_call_signals(code)
        while True:
            try:
                data = await websocket.receive_json()
            except ValueError:
                await manager.send_personal_message({"event": "message_error", "detail": "JSON không hợp lệ"}, code)
                continue
            manager.touch(websocket)

            # Client pong / ignore control frames
            if isinstance(data, dict) and data.get("event") in ("pong", "ping"):
                if data.get("event") == "ping":
                    try:
                        await manager.send_personal_message({"event": "pong", "ts": data.get("ts")}, code)
                    except Exception:
                        break
                continue

            if isinstance(data, dict) and data.get("event") == "presence_offline":
                # Logout tường minh: chỉ bỏ client này, thiết bị khác vẫn giữ presence.
                await manager.mark_client_offline(code, client_id.strip())
                await _broadcast_presence(code)
                break

            if isinstance(data, dict) and data.get("event") == "typing":
                room_id = str(data.get("room_id") or "")[:36]
                if room_id and await loop.run_in_executor(None, _cached_is_member, room_id, code):
                    members = await loop.run_in_executor(None, _room_member_codes, room_id)
                    await manager.broadcast_to_room(
                        {"event": "typing", "room_id": room_id, "employee_code": code,
                         "full_name": user.get("full_name") or code},
                        [m for m in members if m != code],
                    )
                continue

            # WebRTC Voice/Video Call signaling relay (1-1 / room call)
            if isinstance(data, dict) and data.get("event") in (
                "call_offer", "call_answer", "call_ice", "call_reject", "call_end", "call_busy"
            ):
                ev = data.get("event")
                room_id = str(data.get("room_id") or "")[:36]
                if room_id and await loop.run_in_executor(None, _cached_is_member, room_id, code):
                    members = await loop.run_in_executor(None, _room_member_codes, room_id)
                    target_code = str(data.get("target_code") or "").strip()
                    if target_code and target_code in members and target_code != code:
                        targets = [target_code]
                    else:
                        targets = [m for m in members if m != code]
                    call_id = str(data.get("call_id") or "")[:64]
                    if ev == "call_offer" and not data.get("restart") and not rate_allow(f"chat:call:{code}", 10, 60):
                        call_logger.warning("RATE_LIMIT call_offer user=%s", code)
                        await manager.send_personal_message({
                            "event": "call_unavailable", "room_id": room_id,
                            "call_id": call_id,
                            "reason": "Gọi quá nhanh, vui lòng chờ một phút rồi thử lại",
                        }, code)
                        continue
                    relay = {
                        "event": ev,
                        "room_id": room_id,
                        "call_id": str(data.get("call_id") or "")[:64],
                        "call_type": "video" if data.get("call_type") == "video" else "audio",
                        "from_code": code,
                        "from_name": user.get("full_name") or code,
                    }
                    if "sdp" in data:
                        relay["sdp"] = data["sdp"]
                    if "candidate" in data:
                        relay["candidate"] = data["candidate"]
                    if "reason" in data:
                        relay["reason"] = str(data.get("reason") or "")[:160]
                    if data.get("restart"):
                        relay["restart"] = True
                    _ice_info = f" ice={_ice_candidate_summary(data.get('candidate'))}" if ev == "call_ice" else ""
                    call_logger.info(
                        "WS_SIGNAL ev=%s call_id=%s room=%s from=%s to=%s type=%s%s%s",
                        ev, call_id, room_id, code, ",".join(targets), relay["call_type"],
                        _ice_info, f" reason={relay.get('reason')}" if relay.get("reason") else "",
                    )
                    _prune_pending_calls()
                    if ev == "call_offer" and not data.get("restart"):
                        online_any = any(manager.is_online(m) for m in targets)
                        from app.core.push import has_push_subscription
                        push_targets = []
                        for m in targets:
                            if await loop.run_in_executor(None, has_push_subscription, m):
                                push_targets.append(m)
                        if not online_any and not push_targets:
                            call_logger.info("CALL_UNAVAILABLE call_id=%s targets=%s (offline & no push)", call_id, ",".join(targets))
                            await manager.send_personal_message({
                                "event": "call_unavailable",
                                "room_id": room_id,
                                "call_id": call_id,
                                "reason": "Không liên lạc được — người nhận chưa đăng ký nhận thông báo trên thiết bị nào",
                            }, code)
                            continue
                        # Luôn giữ pending call trong 45s VÀ luôn bắn push đánh thức
                        # (kể cả khi manager.is_online=True do socket treo khi khóa màn hình
                        # hoặc người nhận còn mở tab PC nhưng điện thoại đang tắt màn hình).
                        ack_token = secrets.token_urlsafe(24)
                        _pending_calls[call_id] = {
                            "relay": relay,
                            "targets": targets,
                            "caller": code,
                            "ack_token": ack_token,
                            "ice": [],
                            "delivered": {},
                            "expires": time.monotonic() + _CALL_RING_TTL_SEC,
                        }
                        await redis_bridge.save_pending(call_id, _pending_calls[call_id])
                        if push_targets:
                            call_logger.info("CALL_PUSH call_id=%s targets=%s online=%s", call_id, ",".join(push_targets), online_any)
                            _push_incoming_call(
                                push_targets, relay["from_name"], relay["call_type"],
                                room_id, call_id, ack_token=ack_token, attempt=1,
                            )
                            # Nhắc lại push lúc +12s/+25s nếu vẫn đang đổ chuông:
                            # máy Xiaomi ngủ sâu/Doze có thể nuốt lượt đầu.
                            def _repeat_call_push():
                                # Nhắc 8/16/25/35s. Redis là nguồn sự thật khi
                                # 2 worker: answer ở worker khác xoá pending
                                # Redis, thread này phải dừng (bug cũ: local
                                # còn pending nên nhắc cả sau khi đã nghe).
                                elapsed = 0
                                for attempt, at_sec in enumerate((8, 16, 25, 35), start=2):
                                    time.sleep(at_sec - elapsed); elapsed = at_sec
                                    if redis_bridge.enabled:
                                        still = redis_bridge.pending_exists_sync(call_id)
                                    else:
                                        _prune_pending_calls(); still = call_id in _pending_calls
                                    if not still:
                                        call_logger.info("CALL_PUSH_REPEAT_STOP call_id=%s attempt=%s", call_id, attempt)
                                        return
                                    call_logger.info("CALL_PUSH_REPEAT call_id=%s targets=%s attempt=%s", call_id, ",".join(push_targets), attempt)
                                    _push_incoming_call(
                                        push_targets, relay["from_name"], relay["call_type"],
                                        room_id, call_id, ack_token=ack_token,
                                        attempt=attempt, ttl=int(_CALL_RING_TTL_SEC - at_sec),
                                    )
                            threading.Thread(target=_repeat_call_push, daemon=True).start()
                        else:
                            call_logger.info("CALL_NO_PUSH_SUB call_id=%s targets=%s online=%s", call_id, ",".join(targets), online_any)
                        if not online_any:
                            await manager.send_personal_message({
                                "event": "call_ringing",
                                "room_id": room_id,
                                "call_id": call_id,
                                "reason": "Đang đổ chuông…",
                            }, code)
                            continue
                    if ev == "call_ice" and call_id in _pending_calls \
                            and _pending_calls[call_id]["caller"] == code:
                        # ICE của người gọi trong lúc máy nhận chưa mở app:
                        # đệm lại để giao cùng offer, không mất candidate.
                        ice_buf = _pending_calls[call_id]["ice"]
                        if len(ice_buf) < 50:
                            ice_buf.append(relay)
                            await redis_bridge.add_pending_ice(call_id, relay)
                        if not any(manager.is_online(m) for m in targets):
                            continue
                    if ev == "call_ice" and call_id not in _pending_calls:
                        await redis_bridge.add_pending_ice(call_id, relay)
                    if ev in ("call_end", "call_reject", "call_answer", "call_busy"):
                        _pending_calls.pop(call_id, None)
                        await redis_bridge.delete_pending(call_id)
                        _push_call_cancel(list({*targets, code}), call_id)
                    # Phía kia đang rớt WS: đệm tín hiệu để giao lại khi
                    # reconnect (trừ offer đầu đã có pending-call riêng).
                    if ev != "call_offer" or data.get("restart"):
                        for target in targets:
                            if not manager.is_online(target):
                                _buffer_call_signal(target, relay)
                                await redis_bridge.buffer_signal(target, relay)
                    await manager.broadcast_to_room(relay, targets)
                    # Đồng bộ đa thiết bị (PC Web + App điện thoại của cùng 1 user):
                    # khi bấm Nghe / Từ chối / Kết thúc ở 1 thiết bị, lập tức tắt giao diện
                    # đổ chuông ở các thiết bị còn lại của cùng tài khoản đó.
                    if ev in ("call_answer", "call_reject", "call_end") and not data.get("restart"):
                        other_metas = [
                            m for m in list(getattr(manager, "_by_code", {}).get(code) or ())
                            if m.ws is not websocket
                        ]
                        if other_metas:
                            sync_payload = {
                                "event": "call_handled_elsewhere",
                                "room_id": room_id,
                                "call_id": call_id,
                                "action": ev,
                            }
                            for other in other_metas:
                                try:
                                    async with other.send_lock:
                                        await other.ws.send_json(sync_payload)
                                except Exception:
                                    pass
                            call_logger.info(
                                "CALL_SYNC_OTHER_DEVICES user=%s call_id=%s action=%s others=%d",
                                code, call_id, ev, len(other_metas),
                            )
                continue
            if not rate_allow(f"chat:send:{code}", 120, 60):
                call_logger.warning("RATE_LIMIT chat_send user=%s", code)
                await manager.send_personal_message({
                    "event": "message_error",
                    "detail": "Gửi tin quá nhanh, vui lòng chờ một phút",
                    "client_temp_id": data.get("client_temp_id") if isinstance(data, dict) else None,
                }, code)
                continue
            try:
                message = await _handle_incoming_message(user, data)
            except (ValueError, RuntimeError) as exc:
                await manager.send_personal_message({
                    "event": "message_error", "detail": str(exc),
                    "client_temp_id": data.get("client_temp_id") if isinstance(data, dict) else None,
                }, code)
                continue
            if message:
                # Lấy member codes (cache) trong executor nếu cache miss có DB.
                members = await loop.run_in_executor(
                    None, _room_member_codes, message["room_id"]
                )
                # Fan-out song song — không block event loop theo từng user.
                if code not in members:
                    members = [*members, code]
                await manager.broadcast_to_room(message, members)
                _push_chat_message(message, members, code)
    except WebSocketDisconnect:
        pass
    except Exception as e:
        print(f"Chat WS error ({code}): {e}")
    finally:
        # Chỉ disconnect *socket này* — multi-tab/thiết bị an toàn. Mất socket
        # cuối cùng chỉ chuyển sang recent trong grace, không offline ngay.
        fully_disconnected = await manager.disconnect(websocket, code)
        if fully_disconnected:
            await _broadcast_presence(code)


@router.get("/ice-servers")
def get_chat_ice_servers(
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    """Trả về danh sách STUN + TURN server (coturn) cho WebRTC Voice/Video Call."""
    verify_session(x_user_code, x_user_role, x_user_dept, x_user_token)
    servers = [
        {"urls": "stun:stun.l.google.com:19302"},
        {"urls": "stun:stun1.l.google.com:19302"},
    ]
    turn_host = (os.getenv("TURN_PUBLIC_HOST") or os.getenv("VPS_IP") or "").strip()
    turn_port = (os.getenv("TURN_PORT") or "3478").strip()
    turn_user = (os.getenv("TURN_USER") or "").strip()
    turn_pass = (os.getenv("TURN_PASS") or "").strip()
    if turn_host and turn_host not in ("127.0.0.1", "localhost") and turn_user and turn_pass:
        servers.append({
            "urls": [
                f"stun:{turn_host}:{turn_port}",
                f"turn:{turn_host}:{turn_port}?transport=udp",
                f"turn:{turn_host}:{turn_port}?transport=tcp",
            ],
            "username": turn_user,
            "credential": turn_pass,
        })
        call_logger.info("ICE_SERVERS user=%s turn=%s:%s", x_user_code, turn_host, turn_port)
    else:
        call_logger.info("ICE_SERVERS user=%s turn=NONE (TURN_PUBLIC_HOST/VPS_IP=%s)", x_user_code, turn_host or "empty")
    return {"success": True, "iceServers": servers}


@router.post("/call-ack")
async def call_ack(body: CallAckRequest):
    """ACK máy nhận đã hiện chuông/thông báo (SW iOS / native Android).
    Xác thực bằng ack_token bí mật chỉ gửi trong push của chính call đó."""
    cid = (body.call_id or "")[:64]
    pending = _pending_calls.get(cid) or await redis_bridge.get_pending(cid)
    expected = (pending or {}).get("ack_token") or ""
    if not pending or not expected or not secrets.compare_digest(expected, body.ack_token or ""):
        call_logger.info("CALL_ACK_REJECT call_id=%s stage=%s", cid, (body.stage or "")[:24])
        return {"success": False}
    stage = (body.stage or "shown")[:24]
    call_logger.info("CALL_ACK call_id=%s targets=%s stage=%s platform=%s detail=%s",
                     cid, ",".join(pending.get("targets") or []),
                     stage, (body.platform or "")[:24], (body.detail or "")[:80])
    relay0 = pending.get("relay") or {}
    targets0 = pending.get("targets") or []
    if stage == "shown" and (body.platform or "") == "android-apk":
        # Mot call_id mot man: native da hien man goi (khoa/tat man/nen)
        # thi web an modal thu hai cung call_id (22/12 13:44 locked=1 ma
        # WS online nen modal dung sau man native).
        await manager.broadcast_to_room({
            "event": "call_native_claimed",
            "room_id": relay0.get("room_id") or "",
            "call_id": cid,
        }, targets0)
    if stage == "native_released":
        # Man native dong chua nghe (Back/het 45s): nha claim cho web.
        await manager.broadcast_to_room({
            "event": "call_native_released",
            "room_id": relay0.get("room_id") or "",
            "call_id": cid,
        }, targets0)
    if stage in ("rejected", "declined"):
        # Bấm Từ chối ở màn hình gọi native trên khoá máy: báo người gọi
        # ngay, xoá pending để dừng nhắc push, tắt chuông các máy còn lại.
        relay = pending.get("relay") or {}
        caller = pending.get("caller") or relay.get("from_code") or ""
        targets = pending.get("targets") or []
        _pending_calls.pop(cid, None)
        await redis_bridge.delete_pending(cid)
        if caller:
            await manager.broadcast_to_room({
                "event": "call_reject",
                "room_id": relay.get("room_id") or "",
                "call_id": cid,
                "call_type": relay.get("call_type") or "audio",
                "from_code": targets[0] if targets else "",
                "from_name": targets[0] if targets else "",
                "reason": "Đã từ chối",
            }, [caller])
        # Dong modal web phia nguoi nhan (native da tu choi): khong de
        # man Nghe/Tu choi web treo lai thanh man thu hai.
        await manager.broadcast_to_room({
            "event": "call_end",
            "room_id": relay.get("room_id") or "",
            "call_id": cid,
            "silent": True,
            "reason": "native_rejected",
        }, targets)
        _push_call_cancel(list({*targets, caller}), cid)
    return {"success": True}


@router.get("/pending-call")
async def get_pending_incoming_call(
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    """Kiểm tra có cuộc gọi đến đang đổ chuông cho user không (dùng khi mở app từ thông báo/màn hình chính)."""
    identity = verify_session(x_user_code, x_user_role, x_user_dept, x_user_token)
    code = identity.get("user_code") or x_user_code or ""
    _prune_pending_calls()
    candidates = list(_pending_calls.items())
    for pending in await redis_bridge.load_pending_for(code):
        cid = (pending.get("relay") or {}).get("call_id") or ""
        if cid and cid not in _pending_calls:
            candidates.append((cid, pending))
    for cid, pending in candidates:
        if code in pending.get("targets", []):
            relay = pending.get("relay") or {}
            return {
                "has_call": True,
                "call_id": cid,
                "room_id": relay.get("room_id") or "",
                "call_type": relay.get("call_type") or "audio",
                "from_code": relay.get("from_code") or pending.get("caller") or "",
                "from_name": relay.get("from_name") or pending.get("caller") or "",
            }
    return {"has_call": False}


from collections import deque
from threading import Lock

_RECENT_CALL_TELEMETRY = deque(maxlen=80)
_CALL_TELEMETRY_LOCK = Lock()


def get_call_monitor_snapshot(log_lines: int = 60) -> dict:
    """Trả thông số tần số âm thanh/video cuộc gọi gần nhất + log file cho trang Giám sát."""
    now_ts = time.time()
    with _CALL_TELEMETRY_LOCK:
        items = list(_RECENT_CALL_TELEMETRY)
    items.reverse()  # mới nhất lên đầu

    active_call_ids = {
        it["call_id"] for it in items
        if it.get("call_id") and (now_ts - float(it.get("ts") or 0)) <= 20
    }
    latest = items[0] if items else None
    latest_m = (latest or {}).get("metrics") or {}
    summary = {
        "active_calls": len(active_call_ids),
        "total_samples": len(items),
        "last_seen": latest.get("time") if latest else None,
        "audio_sample_rate_hz": latest_m.get("audio_sample_rate_hz"),
        "audio_codec": latest_m.get("audio_codec") or None,
        "audio_tx_kbps": latest_m.get("audio_tx_kbps"),
        "audio_rx_kbps": latest_m.get("audio_rx_kbps"),
        "audio_jitter_ms": latest_m.get("audio_jitter_ms"),
        "audio_packets_lost": latest_m.get("audio_packets_lost"),
        "video_clock_rate_hz": latest_m.get("video_clock_rate_hz"),
        "video_codec": latest_m.get("video_codec") or None,
        "video_width": latest_m.get("video_width"),
        "video_height": latest_m.get("video_height"),
        "video_fps": latest_m.get("video_fps"),
        "video_tx_kbps": latest_m.get("video_tx_kbps"),
        "video_rx_kbps": latest_m.get("video_rx_kbps"),
        "rtt_ms": latest_m.get("rtt_ms"),
    }

    recent_logs: list[str] = []
    try:
        if _CALL_LOG_PATH.exists():
            lines = _CALL_LOG_PATH.read_text(encoding="utf-8", errors="replace").splitlines()
            recent_logs = list(reversed(lines[-max(10, min(log_lines, 200)):]))
    except Exception:
        recent_logs = []

    return {
        "summary": summary,
        "telemetry": items[:40],
        "call_logs": recent_logs,
    }


class CallClientLogIn(BaseModel):
    call_id: str = ""
    room_id: str = ""
    stage: str = ""
    detail: str = ""
    platform: str = ""
    metrics: Optional[dict] = None


@router.post("/call-log")
def record_chat_call_log(
    body: CallClientLogIn,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    """Nhận log chẩn đoán cuộc gọi từ điện thoại / trình duyệt (mic, ICE, audio/video Hz, fps, bitrate, jitter)."""
    identity = verify_session(x_user_code, x_user_role, x_user_dept, x_user_token)
    user_code = identity.get("user_code") or x_user_code or ""
    call_logger.info(
        "CLIENT user=%s call_id=%s room=%s stage=%s platform=%s detail=%s",
        user_code,
        (body.call_id or "")[:64],
        (body.room_id or "")[:36],
        (body.stage or "")[:40],
        (body.platform or "")[:32],
        (body.detail or "")[:400],
    )
    if body.metrics and isinstance(body.metrics, dict):
        now_ts = time.time()
        entry = {
            "ts": now_ts,
            "time": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "user_code": str(user_code)[:40],
            "call_id": (body.call_id or "")[:64],
            "room_id": (body.room_id or "")[:36],
            "platform": (body.platform or "")[:32],
            "stage": (body.stage or "media_stats")[:40],
            "detail": (body.detail or "")[:400],
            "metrics": {
                "call_type": str(body.metrics.get("call_type") or "audio")[:16],
                "ice": str(body.metrics.get("ice") or "")[:24],
                "audio_codec": str(body.metrics.get("audio_codec") or "")[:24],
                "audio_sample_rate_hz": int(body.metrics.get("audio_sample_rate_hz") or 0),
                "audio_channels": int(body.metrics.get("audio_channels") or 1),
                "audio_tx_kbps": int(body.metrics.get("audio_tx_kbps") or 0),
                "audio_rx_kbps": int(body.metrics.get("audio_rx_kbps") or 0),
                "audio_jitter_ms": int(body.metrics.get("audio_jitter_ms") or 0),
                "audio_packets_lost": int(body.metrics.get("audio_packets_lost") or 0),
                "audio_level_pct": int(body.metrics.get("audio_level_pct") or 0),
                "video_codec": str(body.metrics.get("video_codec") or "")[:24],
                "video_clock_rate_hz": int(body.metrics.get("video_clock_rate_hz") or 0),
                "video_width": int(body.metrics.get("video_width") or 0),
                "video_height": int(body.metrics.get("video_height") or 0),
                "video_fps": int(body.metrics.get("video_fps") or 0),
                "video_tx_kbps": int(body.metrics.get("video_tx_kbps") or 0),
                "video_rx_kbps": int(body.metrics.get("video_rx_kbps") or 0),
                "video_packets_lost": int(body.metrics.get("video_packets_lost") or 0),
                "rtt_ms": int(body.metrics.get("rtt_ms") or 0),
            },
        }
        with _CALL_TELEMETRY_LOCK:
            _RECENT_CALL_TELEMETRY.append(entry)
    return {"success": True}


@router.get("/call-logs")
def read_chat_call_logs(
    lines: int = Query(100, ge=10, le=500),
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    """Admin xem nhanh log cuộc gọi mới nhất."""
    _require_admin(x_user_code, x_user_role, x_user_dept, x_user_token)
    if not _CALL_LOG_PATH.exists():
        return {"success": True, "lines": [], "path": str(_CALL_LOG_PATH)}
    content = _CALL_LOG_PATH.read_text(encoding="utf-8", errors="replace").splitlines()
    return {"success": True, "lines": content[-lines:], "path": str(_CALL_LOG_PATH)}


@router.get("/perf-stats")
def chat_perf_stats(
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    """Metrics ConnectionManager / persist queue / Redis (admin)."""
    user = verify_session(x_user_code, x_user_role, x_user_dept, x_user_token)
    if (user.get("user_role") or user.get("role")) != "admin":
        raise HTTPException(status_code=403, detail="Admin only")
    return {
        "status": "success",
        "data": {
            "connections": manager.stats(),
            "persist": persist_queue.stats(),
            "redis": redis_bridge.stats(),
            "room_cache_entries": len(_room_member_cache),
        },
    }


@router.post("/presence/offline")
async def mark_presence_offline(
    data: PresenceOfflineRequest,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    """Logout tường minh: offline nhanh cho đúng client, không kéo thiết bị khác."""
    user = _normalize_user(verify_session(x_user_code, x_user_role, x_user_dept, x_user_token))
    changed = await manager.mark_client_offline(
        user["employee_code"],
        (data.client_id or "").strip(),
    )
    if changed:
        await _broadcast_presence(user["employee_code"])
    snapshot = manager.presence_snapshot([user["employee_code"]])
    return {"status": "success", "data": snapshot.get(user["employee_code"], {})}


# ---------------------------------------------------------------------------
# REST — backup / dọn dữ liệu chat cũ (admin)
# ---------------------------------------------------------------------------
@router.post("/archives/preview")
def preview_chat_archive(
    data: ChatArchiveRequest,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    """Xem số tin phòng ban/nhóm/1-1 trong khoảng ngày mà chưa thay đổi dữ liệu."""
    _require_admin(x_user_code, x_user_role, x_user_dept, x_user_token)
    try:
        result = preview_message_archive(data.start_date, data.end_date, data.room_types, data.room_ids)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"status": "success", "data": result}


@router.post("/archives", status_code=201)
def create_chat_archive(
    data: ChatArchiveRequest,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    """Tạo ZIP đã kiểm tra thành công, sau đó mới xóa tin trong khoảng ngày."""
    _require_admin(x_user_code, x_user_role, x_user_dept, x_user_token)
    try:
        result = archive_messages(data.start_date, data.end_date, data.room_types, data.room_ids)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Không thể tạo backup chat: {exc}") from exc
    message = "Không có tin nhắn trong khoảng đã chọn" if not result.get("filename") else "Đã nén, backup và dọn tin nhắn trong khoảng đã chọn"
    return {"status": "success", "data": result, "message": message}


@router.get("/archives")
def get_chat_archives(
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    _require_admin(x_user_code, x_user_role, x_user_dept, x_user_token)
    return {"status": "success", "data": list_archives()}


@router.post("/archives/upload", status_code=201)
def upload_chat_archive(
    file: UploadFile = File(...),
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    """Nhập lại ZIP đã tải về PC để có thể khôi phục lịch sử chat."""
    _require_admin(x_user_code, x_user_role, x_user_dept, x_user_token)
    if not file.filename or not file.filename.lower().endswith(".zip"):
        raise HTTPException(status_code=400, detail="Chỉ chấp nhận file backup ZIP")
    try:
        result = upload_archive(file.file)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Không thể tải backup lên: {exc}") from exc
    finally:
        file.file.close()
    return {"status": "success", "data": result, "message": "Đã tải và kiểm tra file backup"}


@router.get("/archives/{filename}/download")
def download_chat_archive(
    filename: str,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    _require_admin(x_user_code, x_user_role, x_user_dept, x_user_token)
    path = CHAT_ARCHIVE_BASE / filename
    if path.name != filename or not path.is_file():
        raise HTTPException(status_code=404, detail="Không tìm thấy bản backup")
    return FileResponse(path, filename=filename, media_type="application/zip")


@router.delete("/archives/{filename}")
def delete_chat_archive(
    filename: str,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    _require_admin(x_user_code, x_user_role, x_user_dept, x_user_token)
    try:
        delete_archive(filename)
    except (ValueError, FileNotFoundError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return {"status": "success", "message": "Đã xóa file backup khỏi server"}


@router.post("/archives/restore")
def restore_chat_archive_endpoint(
    data: ChatRestoreRequest,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    _require_admin(x_user_code, x_user_role, x_user_dept, x_user_token)
    try:
        result = restore_archive(data.filename)
    except (ValueError, FileNotFoundError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Không thể khôi phục backup chat: {exc}") from exc
    invalidate_room_member_cache()
    return {"status": "success", "data": result, "message": "Đã khôi phục dữ liệu chat"}


# ---------------------------------------------------------------------------
# REST — danh sách phòng & lịch sử tin nhắn
# ---------------------------------------------------------------------------
def _push_ready_codes(db, codes=None) -> set:
    """User đã đăng ký push (FCM APK / Web Push PWA): nhắn/gọi đánh thức được
    kể cả khi app nền/offline. Phân biệt với online thật và ngoại tuyến hẳn."""
    try:
        q = "SELECT DISTINCT user_code FROM push_subscriptions WHERE endpoint IS NOT NULL AND endpoint <> ''"
        params = {}
        if codes:
            q += " AND user_code = ANY(:codes)"
            params["codes"] = list(codes)
        rows = db.execute(text(q), params).fetchall()
        return {r[0] for r in rows}
    except Exception:
        return set()


@router.get("/contacts")
def chat_contacts(
    q: str = Query(""),
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    """Danh sách nhân viên CÓ tài khoản (users) để tạo phòng chat.

    Chỉ trả về những người thực sự có thể tham gia phòng — tránh lỗi
    'Mã nhân viên không tồn tại' khi tạo phòng.
    """
    user = verify_session(x_user_code, x_user_role, x_user_dept, x_user_token)
    if q.strip() and not rate_allow(f"chat:search:{user['user_code']}", 120, 60):
        raise HTTPException(status_code=429, detail="Tìm kiếm quá nhanh, vui lòng chờ một phút")

    db = SessionLocal()
    try:
        query = (
            db.query(Employee)
            .join(User, User.employee_code == Employee.employee_code)
            .filter(Employee.employee_code != user["user_code"])
        )
        kw = q.strip()
        if kw:
            like = f"%{kw}%"
            query = query.filter(
                (Employee.full_name.ilike(like))
                | (Employee.employee_code.ilike(like))
                | (Employee.department.ilike(like))
            )
        rows = query.order_by(Employee.full_name).limit(500).all()
        presence = manager.presence_snapshot([r.employee_code for r in rows])
        push_ready = _push_ready_codes(db, [r.employee_code for r in rows])
        return {
            "status": "success",
            "data": [
                {
                    "employee_code": r.employee_code,
                    "full_name": r.full_name,
                    "department": r.department,
                    "position": r.position,
                    "status": r.status or "active",
                    "online": presence.get(r.employee_code, {}).get("online", False),
                    "presence_status": presence.get(r.employee_code, {}).get("status", "offline"),
                    "last_seen_at": presence.get(r.employee_code, {}).get("last_seen_at"),
                    "push_ready": r.employee_code in push_ready,
                }
                for r in rows
            ],
        }
    finally:
        db.close()


@router.get("/online")
def get_online_users(
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    """Snapshot presence: online, recent trong grace và offline còn last_seen."""
    user = verify_session(x_user_code, x_user_role, x_user_dept, x_user_token)
    user = _normalize_user(user)

    snapshot = manager.presence_snapshot()
    db = SessionLocal()
    try:
        push_ready = _push_ready_codes(db)
        codes = sorted(set(snapshot.keys()) | push_ready)
        if not codes:
            return {"status": "success", "data": []}
        rows = (
            db.query(Employee.employee_code, Employee.full_name, Employee.department, Employee.position)
            .filter(Employee.employee_code.in_(codes))
            .all()
        )
        info = {r.employee_code: r for r in rows}
        data = []
        for code in codes:
            r = info.get(code)
            presence = snapshot.get(code) or {"online": False, "connected": False, "status": "offline", "last_seen_at": None, "grace_seconds": 300}
            data.append({
                "employee_code": code,
                "full_name": r.full_name if r else code,
                "department": r.department if r else "",
                "position": r.position if r else "",
                "online": presence["online"],
                "connected": presence["connected"],
                "presence_status": presence["status"],
                "last_seen_at": presence["last_seen_at"],
                "grace_seconds": presence["grace_seconds"],
                "push_ready": code in push_ready,
            })
        return {"status": "success", "data": data}
    finally:
        db.close()


@router.get("/rooms")
def get_rooms(
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    user = verify_session(x_user_code, x_user_role, x_user_dept, x_user_token)
    user = _normalize_user(user)

    db = SessionLocal()
    try:
        _ensure_department_room(db, user["department"])

        membership = db.query(ChatRoomMember.room_id).filter(ChatRoomMember.employee_code == user["employee_code"])
        department_filter = ChatRoom.type == "department"
        if user["role"] != "admin":
            department_filter = and_(department_filter,
                func.lower(func.trim(ChatRoom.department)) == (user["department"] or "").strip().lower())
        latest_id = (db.query(ChatMessage.id).filter(ChatMessage.room_id == ChatRoom.id)
                     .order_by(ChatMessage.created_at.desc(), ChatMessage.id.desc())
                     .limit(1).correlate(ChatRoom).scalar_subquery())
        rows = (db.query(ChatRoom, ChatMessage).outerjoin(ChatMessage, ChatMessage.id == latest_id)
                .filter(or_(ChatRoom.id.in_(membership), department_filter)).all())
        _ensure_chat_user_state_table(db)
        states = {st.room_id: st for st in db.query(ChatRoomUserState).filter(
            ChatRoomUserState.employee_code == user["employee_code"]).all()}
        visible_rows = []
        room_cutoffs = {}
        for room, last_msg in rows:
            st = states.get(room.id)
            cutoff = None
            if st:
                cutoff = max([t for t in (st.hidden_at, st.deleted_at) if t], default=None)
            if cutoff and (not last_msg or not last_msg.created_at or last_msg.created_at <= cutoff):
                continue
            if cutoff:
                room_cutoffs[room.id] = cutoff
            visible_rows.append((room, last_msg))
        rows = visible_rows
        room_ids = [room.id for room, _ in rows]
        members = {}
        for room_id, code in db.query(ChatRoomMember.room_id, ChatRoomMember.employee_code).filter(ChatRoomMember.room_id.in_(room_ids)).all():
            members.setdefault(room_id, []).append(code)
        employees = db.query(Employee.employee_code, Employee.full_name, Employee.department).join(User, User.employee_code == Employee.employee_code).all()
        names = {code: name for code, name, _ in employees}
        departments = {}
        for code, _, dept in employees:
            departments.setdefault((dept or "").strip().lower(), []).append(code)

        # Unread thật theo read_by, tôn trọng mốc ẩn/xóa phía từng user.
        unread_counts = {room_id: 0 for room_id in room_ids}
        if room_ids:
            escaped_code = (
                user["employee_code"]
                .replace("\\", "\\\\")
                .replace("%", "\\%")
                .replace("_", "\\_")
            )
            unread_filter = [
                ChatMessage.room_id.in_(room_ids),
                ChatMessage.sender_id != user["employee_code"],
                ChatMessage.recalled_at.is_(None),
                or_(
                    ChatMessage.read_by.is_(None),
                    ~ChatMessage.read_by.like(f'%"{escaped_code}"%', escape="\\"),
                ),
            ]
            if room_cutoffs:
                cutoff_conditions = [
                    and_(
                        ChatMessage.room_id == room_id,
                        ChatMessage.created_at > cutoff,
                    )
                    for room_id, cutoff in room_cutoffs.items()
                ]
                plain_room_ids = [room_id for room_id in room_ids if room_id not in room_cutoffs]
                if plain_room_ids:
                    cutoff_conditions.append(ChatMessage.room_id.in_(plain_room_ids))
                unread_filter.append(or_(*cutoff_conditions))
            for room_id, count in (
                db.query(ChatMessage.room_id, func.count(ChatMessage.id))
                .filter(*unread_filter)
                .group_by(ChatMessage.room_id)
                .all()
            ):
                unread_counts[room_id] = int(count or 0)

        rooms = []
        presence = manager.presence_snapshot()
        push_ready = _push_ready_codes(db)
        for _code, _item in presence.items():
            _item["push_ready"] = _code in push_ready
        for _code in push_ready:
            presence.setdefault(_code, {"employee_code": _code, "status": "offline", "online": False, "connected": False, "last_seen_at": None, "grace_seconds": 300, "push_ready": True})
        online = {
            code for code, item in presence.items()
            if item["status"] in ("online", "recent")
        }
        connected = set(manager.active_connections())
        for room, last_msg in rows:
            member_codes = (departments.get((room.department or "").strip().lower(), [])
                            if room.type == "department" else members.get(room.id, []))
            online_codes = [c for c in member_codes if c in online]
            connected_codes = [c for c in member_codes if c in connected]
            member_presence = (
                {c: presence[c] for c in member_codes if c in presence}
                if room.type in ("direct", "group") else {}
            )
            rooms.append({
                "id": room.id,
                "type": room.type,
                "name": room.name,
                "department": room.department,
                "owner_code": room.owner_code,
                "member_codes": member_codes,
                "member_count": len(member_codes),
                "online_codes": online_codes,
                "online_count": len(connected_codes),
                "recent_count": len(online_codes) - len(connected_codes),
                "member_presence": member_presence,
                "unread_count": unread_counts.get(room.id, 0),
                "can_manage": _can_manage_room(user, room),
                "last_message": (
                    _serialize_message(last_msg, names.get(last_msg.sender_id, last_msg.sender_id))
                    if last_msg else None
                ),
                "created_at": room.created_at.isoformat() if room.created_at else None,
            })
        # Một danh sách hợp nhất: hoạt động mới nhất trước, phòng chưa có tin cuối.
        rooms.sort(
            key=lambda r: (
                0 if r["last_message"] else 1,
                -datetime.fromisoformat(r["last_message"]["created_at"]).timestamp()
                if r["last_message"] and r["last_message"].get("created_at") else 0,
                (r["name"] or "").lower(),
                r["id"],
            )
        )
        return {"status": "success", "data": rooms}
    finally:
        db.close()


@router.get("/messages/{room_id}")
def get_messages(
    room_id: str,
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    before: Optional[str] = Query(None, max_length=100),
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    user = verify_session(x_user_code, x_user_role, x_user_dept, x_user_token)
    user = _normalize_user(user)

    db = SessionLocal()
    try:
        room = db.get(ChatRoom, room_id)
        if not room:
            raise HTTPException(status_code=404, detail="Không tìm thấy phòng chat")

        if not _is_room_member(db, room, user["employee_code"]):
            raise HTTPException(status_code=403, detail="Bạn không phải thành viên của phòng chat này")

        query = db.query(ChatMessage).filter(ChatMessage.room_id == room_id)
        state = _room_user_state(db, room_id, user["employee_code"])
        if state and state.deleted_at:
            query = query.filter(ChatMessage.created_at > state.deleted_at)
        if before:
            try:
                timestamp, message_id = before.rsplit("|", 1)
                cursor_time = datetime.fromisoformat(timestamp)
                if cursor_time.tzinfo is not None or not message_id:
                    raise ValueError()
            except ValueError:
                raise HTTPException(status_code=400, detail="Cursor không hợp lệ")
            query = query.filter(or_(ChatMessage.created_at < cursor_time,
                and_(ChatMessage.created_at == cursor_time, ChatMessage.id < message_id)))
        rows = query.order_by(ChatMessage.created_at.desc(), ChatMessage.id.desc()).offset(offset).limit(limit + 1).all()
        has_more = len(rows) > limit
        rows = rows[:limit]
        next_cursor = f"{rows[-1].created_at.isoformat()}|{rows[-1].id}" if rows else None
        names = dict(db.query(Employee.employee_code, Employee.full_name).filter(
            Employee.employee_code.in_({m.sender_id for m in rows})).all()) if rows else {}
        messages = [_serialize_message(m, names.get(m.sender_id, m.sender_id)) for m in reversed(rows)]
        return {"status": "success", "data": messages, "has_more": has_more, "next_cursor": next_cursor}
    finally:
        db.close()


@router.post("/rooms", status_code=201)
def create_room(
    data: RoomCreate,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    user = verify_session(x_user_code, x_user_role, x_user_dept, x_user_token)
    user = _normalize_user(user)

    room_type = (data.type or "direct").strip().lower()
    if room_type not in ("direct", "group", "department"):
        raise HTTPException(status_code=400, detail="Loại phòng không hợp lệ (chỉ chấp nhận direct/group/department)")

    codes = list(dict.fromkeys(c.strip() for c in data.member_codes if c and c.strip()))
    if user["employee_code"] not in codes:
        codes.insert(0, user["employee_code"])
    if not codes:
        raise HTTPException(status_code=400, detail="Phòng chat phải có ít nhất một thành viên")

    db = SessionLocal()
    try:
        # ── Phòng phòng ban ──────────────────────────────────────
        if room_type == "department":
            dept_name = (data.department or "").strip() or user["department"]
            if not dept_name:
                raise HTTPException(status_code=400, detail="Chưa xác định được phòng ban")

            if user["role"] == "user":
                raise HTTPException(status_code=403, detail="Chỉ admin hoặc trưởng phòng mới tạo được phòng phòng ban")
            if user["role"] == "head" and not _same_dept(dept_name, user["department"]):
                raise HTTPException(status_code=403, detail="Trưởng phòng chỉ có thể tạo phòng cho phòng ban của mình")

            existing = (
                db.query(ChatRoom)
                .filter(ChatRoom.type == "department", ChatRoom.department == dept_name)
                .first()
            )
            if existing:
                _set_room_user_state(db, existing.id, user["employee_code"], unhide=True)
                return {
                    "status": "success",
                    "data": {
                        "id": existing.id,
                        "type": existing.type,
                        "name": existing.name,
                        "department": existing.department,
                        "member_codes": _department_member_codes(db, dept_name),
                        "created_at": existing.created_at.isoformat() if existing.created_at else None,
                    },
                    "message": "Phòng phòng ban đã tồn tại",
                }

            room = ChatRoom(type="department", name=dept_name, department=dept_name, owner_code=user["employee_code"])
            db.add(room)
            db.commit()
            db.refresh(room)
            return {
                "status": "success",
                "data": {
                    "id": room.id,
                    "type": room.type,
                    "name": room.name,
                    "department": room.department,
                    "member_codes": _department_member_codes(db, dept_name),
                    "created_at": room.created_at.isoformat() if room.created_at else None,
                },
                "message": "Đã tạo phòng phòng ban",
            }

        # ── Direct / Group ───────────────────────────────────────
        valid = {
            r[0]
            for r in db.query(User.employee_code).filter(User.employee_code.in_(codes)).all()
        }
        missing = [c for c in codes if c not in valid]
        if missing:
            raise HTTPException(
                status_code=400,
                detail=f"Mã nhân viên không tồn tại: {', '.join(missing)}",
            )

        if room_type == "direct":
            if len(codes) != 2:
                raise HTTPException(status_code=400, detail="Chat cá nhân cần đúng hai người")
            pair_key = "chat-direct:" + ":".join(sorted(codes))
            db.execute(text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"), {"key": pair_key})
            candidates = (db.query(ChatRoomMember.room_id)
                .group_by(ChatRoomMember.room_id)
                .having(func.count() == 2)
                .having(func.count().filter(ChatRoomMember.employee_code.in_(codes)) == 2))
            existing = db.query(ChatRoom).filter(ChatRoom.type == "direct", ChatRoom.id.in_(candidates)).first()
            if existing:
                _set_room_user_state(db, existing.id, user["employee_code"], unhide=True)
                return {"status": "success", "data": {
                    "id": existing.id, "type": existing.type, "name": existing.name,
                    "member_codes": codes, "owner_code": existing.owner_code,
                    "created_at": existing.created_at.isoformat() if existing.created_at else None,
                }}
        if len(codes) > 500:
            raise HTTPException(status_code=400, detail="Nhóm hỗ trợ tối đa 500 thành viên")

        room = ChatRoom(
            type=room_type,
            name=(data.name or None) if room_type == "group" else None,
            owner_code=user["employee_code"],
        )
        db.add(room)
        db.flush()
        for code in codes:
            db.add(ChatRoomMember(room_id=room.id, employee_code=code))
        db.commit()
        db.refresh(room)

        return {
            "status": "success",
            "data": {
                "id": room.id,
                "type": room.type,
                "name": room.name,
                "department": room.department,
                "owner_code": room.owner_code,
                "member_codes": codes,
                "created_at": room.created_at.isoformat() if room.created_at else None,
            },
            "message": "Đã tạo phòng chat",
        }
    finally:
        db.close()


# ---------------------------------------------------------------------------
# Quản lý phòng — đổi tên / xoá / thêm bớt thành viên
# ---------------------------------------------------------------------------
@router.get("/rooms/{room_id}/members")
def room_members(
    room_id: str,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    user = verify_session(x_user_code, x_user_role, x_user_dept, x_user_token)
    user = _normalize_user(user)

    db = SessionLocal()
    try:
        room = db.get(ChatRoom, room_id)
        if not room:
            raise HTTPException(status_code=404, detail="Không tìm thấy phòng chat")
        if not _is_room_member(db, room, user["employee_code"]):
            raise HTTPException(status_code=403, detail="Bạn không phải thành viên của phòng chat này")

        codes = _room_member_codes(room_id)
        members = []
        if codes:
            presence = manager.presence_snapshot(codes)
            push_ready = _push_ready_codes(db, codes)
            rows = (
                db.query(Employee.employee_code, Employee.full_name, Employee.department, Employee.position)
                .filter(Employee.employee_code.in_(codes))
                .all()
            )
            info = {r.employee_code: r for r in rows}
            for code in codes:
                r = info.get(code)
                item = presence.get(code, {})
                members.append({
                    "employee_code": code,
                    "full_name": r.full_name if r else code,
                    "department": r.department if r else "",
                    "position": r.position if r else "",
                    "is_owner": room.owner_code == code,
                    "online": item.get("online", False),
                    "presence_status": item.get("status", "offline"),
                    "last_seen_at": item.get("last_seen_at"),
                    "push_ready": code in push_ready,
                })
        return {"status": "success", "data": members}
    finally:
        db.close()


@router.put("/rooms/{room_id}")
def rename_room(
    room_id: str,
    data: RoomRename,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    user = verify_session(x_user_code, x_user_role, x_user_dept, x_user_token)
    user = _normalize_user(user)

    name = (data.name or "").strip()
    if not name:
        raise HTTPException(status_code=400, detail="Tên phòng không được để trống")

    db = SessionLocal()
    try:
        room = db.get(ChatRoom, room_id)
        if not room:
            raise HTTPException(status_code=404, detail="Không tìm thấy phòng chat")
        if room.type == "direct":
            raise HTTPException(status_code=400, detail="Phòng 1-1 không thể đổi tên")
        if not _can_manage_room(user, room):
            raise HTTPException(status_code=403, detail="Bạn không có quyền đổi tên phòng này")

        room.name = name
        if room.type == "department":
            room.department = name
        db.commit()
        return {"status": "success", "message": "Đã đổi tên phòng", "name": name}
    finally:
        db.close()


@router.post("/rooms/{room_id}/hide")
def hide_room_for_me(
    room_id: str,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    """Ẩn cuộc trò chuyện khỏi danh sách của riêng người gọi.

    Phòng tự hiện lại khi có tin nhắn mới hơn thời điểm ẩn.
    """
    user = _normalize_user(verify_session(x_user_code, x_user_role, x_user_dept, x_user_token))
    db = SessionLocal()
    try:
        room = db.get(ChatRoom, room_id)
        if not room:
            raise HTTPException(status_code=404, detail="Không tìm thấy phòng chat")
        if not _is_room_member(db, room, user["employee_code"]):
            raise HTTPException(status_code=403, detail="Bạn không phải thành viên của phòng chat này")
        _set_room_user_state(db, room_id, user["employee_code"], hide=True)
        return {"status": "success", "message": "Đã ẩn cuộc trò chuyện"}
    finally:
        db.close()


@router.delete("/rooms/{room_id}/conversation")
def delete_conversation_for_me(
    room_id: str,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    """Xóa lịch sử phía người gọi; không xóa phòng/tin của người khác."""
    user = _normalize_user(verify_session(x_user_code, x_user_role, x_user_dept, x_user_token))
    db = SessionLocal()
    try:
        room = db.get(ChatRoom, room_id)
        if not room:
            raise HTTPException(status_code=404, detail="Không tìm thấy phòng chat")
        if room.type == "department":
            raise HTTPException(status_code=400, detail="Phòng phòng ban chỉ có thể ẩn, không xóa cuộc trò chuyện")
        if not _is_room_member(db, room, user["employee_code"]):
            raise HTTPException(status_code=403, detail="Bạn không phải thành viên của phòng chat này")
        _set_room_user_state(db, room_id, user["employee_code"], delete=True)
        return {"status": "success", "message": "Đã xóa cuộc trò chuyện phía bạn"}
    finally:
        db.close()


@router.delete("/rooms/{room_id}")
def delete_room(
    room_id: str,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    user = verify_session(x_user_code, x_user_role, x_user_dept, x_user_token)
    user = _normalize_user(user)

    db = SessionLocal()
    try:
        room = db.get(ChatRoom, room_id)
        if not room:
            raise HTTPException(status_code=404, detail="Không tìm thấy phòng chat")
        if not _can_manage_room(user, room):
            raise HTTPException(status_code=403, detail="Bạn không có quyền xoá phòng này")

        db.delete(room)
        db.commit()
        invalidate_room_member_cache(room_id)
        return {"status": "success", "message": "Đã xoá phòng chat"}
    finally:
        db.close()


@router.post("/rooms/{room_id}/members")
def add_room_members(
    room_id: str,
    data: MemberUpdate,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    user = verify_session(x_user_code, x_user_role, x_user_dept, x_user_token)
    user = _normalize_user(user)

    codes = list(dict.fromkeys(c.strip() for c in data.employee_codes if c and c.strip()))
    if not codes:
        raise HTTPException(status_code=400, detail="Chưa chọn thành viên để thêm")

    db = SessionLocal()
    try:
        room = db.get(ChatRoom, room_id)
        if not room:
            raise HTTPException(status_code=404, detail="Không tìm thấy phòng chat")
        if room.type in ("direct", "department"):
            raise HTTPException(status_code=400, detail="Chỉ phòng nhóm mới thêm/bớt thành viên thủ công")
        if not _can_manage_room(user, room):
            raise HTTPException(status_code=403, detail="Bạn không có quyền thêm thành viên")

        db.query(ChatRoom).filter(ChatRoom.id == room_id).with_for_update().one()
        current_codes = {r[0] for r in db.query(ChatRoomMember.employee_code).filter(ChatRoomMember.room_id == room_id).all()}
        if len(current_codes.union(codes)) > 500:
            raise HTTPException(status_code=400, detail="Nhóm hỗ trợ tối đa 500 thành viên")

        valid = {r[0] for r in db.query(User.employee_code).filter(User.employee_code.in_(codes)).all()}
        missing = [c for c in codes if c not in valid]
        if missing:
            raise HTTPException(
                status_code=400,
                detail=f"Mã nhân viên không tồn tại: {', '.join(missing)}",
            )

        existing = {
            r[0]
            for r in db.query(ChatRoomMember.employee_code)
            .filter(ChatRoomMember.room_id == room_id, ChatRoomMember.employee_code.in_(codes))
            .all()
        }
        added = 0
        for code in codes:
            if code in existing:
                continue
            db.add(ChatRoomMember(room_id=room.id, employee_code=code))
            added += 1
        db.commit()
        invalidate_room_member_cache(room_id)
        return {
            "status": "success",
            "message": f"Đã thêm {added} thành viên",
            "member_codes": _room_member_codes(room.id, use_cache=False),
        }
    finally:
        db.close()


@router.delete("/rooms/{room_id}/members/{employee_code}")
def remove_room_member(
    room_id: str,
    employee_code: str,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    user = verify_session(x_user_code, x_user_role, x_user_dept, x_user_token)
    user = _normalize_user(user)

    db = SessionLocal()
    try:
        room = db.get(ChatRoom, room_id)
        if not room:
            raise HTTPException(status_code=404, detail="Không tìm thấy phòng chat")
        if room.type in ("direct", "department"):
            raise HTTPException(status_code=400, detail="Chỉ phòng nhóm mới thêm/bớt thành viên thủ công")
        if not _can_manage_room(user, room):
            raise HTTPException(status_code=403, detail="Bạn không có quyền xoá thành viên")
        if room.owner_code == employee_code:
            raise HTTPException(status_code=400, detail="Không thể xoá chủ nhóm khỏi nhóm")

        db.query(ChatRoomMember).filter(
            ChatRoomMember.room_id == room_id,
            ChatRoomMember.employee_code == employee_code,
        ).delete()
        db.commit()
        invalidate_room_member_cache(room_id)
        return {
            "status": "success",
            "message": "Đã xoá thành viên",
            "member_codes": _room_member_codes(room.id, use_cache=False),
        }
    finally:
        db.close()


# ---------------------------------------------------------------------------
# Ghim tin nhắn quan trọng lên header box chat
# ---------------------------------------------------------------------------
@router.get("/rooms/{room_id}/pinned")
def get_pinned_messages(
    room_id: str,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    user = verify_session(x_user_code, x_user_role, x_user_dept, x_user_token)
    user = _normalize_user(user)

    db = SessionLocal()
    try:
        room = db.get(ChatRoom, room_id)
        if not room:
            raise HTTPException(status_code=404, detail="Không tìm thấy phòng chat")
        if not _is_room_member(db, room, user["employee_code"]):
            raise HTTPException(status_code=403, detail="Bạn không phải thành viên của phòng chat này")
        state = _room_user_state(db, room_id, user["employee_code"])
        return {"status": "success", "data": _pinned_messages(db, room_id, state.deleted_at if state else None)}
    finally:
        db.close()


@router.put("/messages/{message_id}/pin")
async def pin_message(
    message_id: str,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    user = verify_session(x_user_code, x_user_role, x_user_dept, x_user_token)
    user = _normalize_user(user)

    db = SessionLocal()
    try:
        msg = db.get(ChatMessage, message_id)
        if not msg:
            raise HTTPException(status_code=404, detail="Không tìm thấy tin nhắn")
        room = db.get(ChatRoom, msg.room_id)
        if not _is_room_member(db, room, user["employee_code"]):
            raise HTTPException(status_code=403, detail="Bạn không phải thành viên của phòng chat này")

        msg.is_pinned = 1
        msg.pinned_by = user["employee_code"]
        msg.pinned_at = datetime.utcnow()
        db.commit()

        payload = {"event": "pin_updated", "room_id": msg.room_id, "pinned": _pinned_messages(db, msg.room_id)}
        await manager.broadcast_to_room(payload, _room_member_codes(msg.room_id))
        return {"status": "success", "data": payload["pinned"], "message": "Đã ghim tin nhắn"}
    finally:
        db.close()


@router.delete("/messages/{message_id}/pin")
async def unpin_message(
    message_id: str,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    user = verify_session(x_user_code, x_user_role, x_user_dept, x_user_token)
    user = _normalize_user(user)

    db = SessionLocal()
    try:
        msg = db.get(ChatMessage, message_id)
        if not msg:
            raise HTTPException(status_code=404, detail="Không tìm thấy tin nhắn")
        room = db.get(ChatRoom, msg.room_id)
        if not _is_room_member(db, room, user["employee_code"]):
            raise HTTPException(status_code=403, detail="Bạn không phải thành viên của phòng chat này")
        if msg.pinned_by != user["employee_code"] and not _can_manage_room(user, room):
            raise HTTPException(status_code=403, detail="Chỉ người ghim hoặc người quản lý phòng mới bỏ ghim được")

        msg.is_pinned = 0
        msg.pinned_by = None
        msg.pinned_at = None
        db.commit()

        payload = {"event": "pin_updated", "room_id": msg.room_id, "pinned": _pinned_messages(db, msg.room_id)}
        await manager.broadcast_to_room(payload, _room_member_codes(msg.room_id))
        return {"status": "success", "data": payload["pinned"], "message": "Đã bỏ ghim tin nhắn"}
    finally:
        db.close()



# ---------------------------------------------------------------------------
# Zalo-like: recall / reaction / forward / search / read receipts
# ---------------------------------------------------------------------------
def _auth_user(headers):
    return _normalize_user(verify_session(*headers))


async def _broadcast_message_update(msg, db):
    payload = {"event": "message_updated", "room_id": msg.room_id,
               "message": _serialize_message(msg, _sender_name(db, msg.sender_id))}
    members = _room_member_codes(msg.room_id)
    if msg.sender_id and msg.sender_id not in members:
        members = [*members, msg.sender_id]
    await manager.broadcast_to_room(payload, members)
    return payload["message"]


@router.post("/messages/{message_id}/recall")
async def recall_message(message_id: str,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token")):
    user = _auth_user((x_user_code, x_user_role, x_user_dept, x_user_token))
    db = SessionLocal()
    try:
        msg = db.get(ChatMessage, message_id)
        if not msg:
            raise HTTPException(status_code=404, detail="Không tìm thấy tin nhắn")
        room = db.get(ChatRoom, msg.room_id)
        if not _is_room_member(db, room, user["employee_code"]):
            raise HTTPException(status_code=403, detail="Bạn không phải thành viên phòng chat")
        if msg.sender_id != user["employee_code"] and user["role"] != "admin":
            raise HTTPException(status_code=403, detail="Chỉ thu hồi được tin nhắn của mình")
        msg.recalled_at = datetime.utcnow()
        msg.content = ""
        msg.attachment_url = None
        msg.attachment_name = None
        msg.attachment_type = None
        msg.attachment_size = None
        msg.is_pinned = 0
        msg.pinned_by = None
        msg.pinned_at = None
        db.commit()
        data = await _broadcast_message_update(msg, db)
        return {"status": "success", "data": data, "message": "Đã thu hồi tin nhắn"}
    finally:
        db.close()


@router.put("/messages/{message_id}/reaction")
async def react_message(message_id: str, body: ReactionRequest,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token")):
    user = _auth_user((x_user_code, x_user_role, x_user_dept, x_user_token))
    emoji = (body.emoji or "").strip()
    if emoji not in {"❤️", "👍", "😆", "😮", "😢", "😡"}:
        raise HTTPException(status_code=400, detail="Cảm xúc không hợp lệ")
    db = SessionLocal()
    try:
        msg = db.get(ChatMessage, message_id)
        if not msg or getattr(msg, "recalled_at", None):
            raise HTTPException(status_code=404, detail="Không tìm thấy tin nhắn")
        room = db.get(ChatRoom, msg.room_id)
        if not _is_room_member(db, room, user["employee_code"]):
            raise HTTPException(status_code=403, detail="Bạn không phải thành viên phòng chat")
        reactions = _json_field(msg.reactions, {})
        if reactions.get(user["employee_code"]) == emoji:
            reactions.pop(user["employee_code"], None)
        else:
            reactions[user["employee_code"]] = emoji
        msg.reactions = json.dumps(reactions, ensure_ascii=False)
        db.commit()
        data = await _broadcast_message_update(msg, db)
        return {"status": "success", "data": data}
    finally:
        db.close()


@router.post("/messages/forward")
async def forward_messages(body: ForwardRequest,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token")):
    user = _auth_user((x_user_code, x_user_role, x_user_dept, x_user_token))
    ids = list(dict.fromkeys(body.message_ids or []))[:20]
    if not ids:
        raise HTTPException(status_code=400, detail="Chưa chọn tin nhắn")
    db = SessionLocal()
    try:
        target = db.get(ChatRoom, body.room_id)
        if not target or not _is_room_member(db, target, user["employee_code"]):
            raise HTTPException(status_code=403, detail="Không có quyền gửi vào phòng đích")
        created = []
        for mid in ids:
            orig = db.get(ChatMessage, mid)
            if not orig or getattr(orig, "recalled_at", None):
                continue
            source_room = db.get(ChatRoom, orig.room_id)
            if not _is_room_member(db, source_room, user["employee_code"]):
                continue
            msg = ChatMessage(
                room_id=body.room_id, sender_id=user["employee_code"],
                content=orig.content or "", attachment_url=orig.attachment_url,
                attachment_name=orig.attachment_name, attachment_type=orig.attachment_type,
                attachment_size=orig.attachment_size,
                forwarded_from=_sender_name(db, orig.sender_id),
            )
            db.add(msg)
            db.flush()
            created.append(msg)
        if not created:
            raise HTTPException(status_code=400, detail="Không có tin nhắn hợp lệ để chuyển tiếp")
        db.commit()
        payloads = [_serialize_message(m, user.get("full_name") or user["employee_code"]) for m in created]
        members = _room_member_codes(body.room_id)
        if user["employee_code"] not in members:
            members = [*members, user["employee_code"]]
        for payload in payloads:
            await manager.broadcast_to_room(payload, members)
        _fwd_body = _chat_push_body(payloads[0])
        if len(payloads) > 1:
            _fwd_body = f"Đã chuyển tiếp {len(payloads)} tin nhắn"
        _push_chat_message(payloads[0], members, user["employee_code"], body=_fwd_body)
        return {"status": "success", "data": payloads, "message": f"Đã chuyển tiếp {len(payloads)} tin nhắn"}
    finally:
        db.close()


@router.get("/rooms/{room_id}/search")
def search_messages(room_id: str, q: str = Query("", max_length=200),
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token")):
    user = _auth_user((x_user_code, x_user_role, x_user_dept, x_user_token))
    db = SessionLocal()
    try:
        room = db.get(ChatRoom, room_id)
        if not room or not _is_room_member(db, room, user["employee_code"]):
            raise HTTPException(status_code=403, detail="Bạn không phải thành viên phòng chat")
        needle = q.strip()
        if not needle:
            return {"status": "success", "data": []}
        if not rate_allow(f"chat:search:{user['employee_code']}", 120, 60):
            raise HTTPException(status_code=429, detail="Tìm kiếm quá nhanh, vui lòng chờ một phút")
        state = _room_user_state(db, room_id, user["employee_code"])
        query = (db.query(ChatMessage)
                .filter(ChatMessage.room_id == room_id, ChatMessage.recalled_at.is_(None),
                        ChatMessage.content.ilike(f"%{needle}%")))
        if state and state.deleted_at:
            query = query.filter(ChatMessage.created_at > state.deleted_at)
        rows = (query
                .order_by(ChatMessage.created_at.desc()).limit(50).all())
        names = dict(db.query(Employee.employee_code, Employee.full_name).filter(
            Employee.employee_code.in_({m.sender_id for m in rows})).all()) if rows else {}
        return {"status": "success", "data": [_serialize_message(m, names.get(m.sender_id, m.sender_id)) for m in rows]}
    finally:
        db.close()


@router.post("/rooms/{room_id}/read")
async def mark_room_read(room_id: str,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token")):
    user = _auth_user((x_user_code, x_user_role, x_user_dept, x_user_token))
    db = SessionLocal()
    try:
        room = db.get(ChatRoom, room_id)
        if not room or not _is_room_member(db, room, user["employee_code"]):
            raise HTTPException(status_code=403, detail="Bạn không phải thành viên phòng chat")
        rows = (db.query(ChatMessage)
                .filter(ChatMessage.room_id == room_id,
                        ChatMessage.sender_id != user["employee_code"])
                .order_by(ChatMessage.created_at.desc()).limit(200).all())
        changed = []
        for msg in rows:
            read_by = _json_field(msg.read_by, [])
            if user["employee_code"] not in read_by:
                read_by.append(user["employee_code"])
                msg.read_by = json.dumps(read_by)
                changed.append(msg.id)
        db.commit()
        if changed:
            await manager.broadcast_to_room(
                {"event": "read_updated", "room_id": room_id,
                 "reader": user["employee_code"], "message_ids": changed},
                _room_member_codes(room_id))
        return {"status": "success", "data": {"read": len(changed)}}
    finally:
        db.close()


# ---------------------------------------------------------------------------
# Upload & serve file đính kèm (ảnh / pdf / xlsx)
# ---------------------------------------------------------------------------
@router.post("/upload", status_code=201)
async def upload_chat_file(
    file: UploadFile = File(...),
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    user = verify_session(x_user_code, x_user_role, x_user_dept, x_user_token)

    result = await save_chat_upload(file)
    result["file_url"] = signed_file_url(result["file_url"])
    return {
        "status": "success",
        "data": result,
        "message": "File đã được tải lên",
    }


@router.get("/uploads/{filename}")
def serve_chat_file(filename: str, expires: int = Query(0), signature: str = Query("", max_length=64), thumb: int = Query(0)):
    if not verify_file_signature(filename, expires, signature):
        raise HTTPException(status_code=403, detail="Liên kết hết hạn hoặc không hợp lệ; mở lại phòng chat")
    file_path = os.path.join(CHAT_UPLOAD_BASE, filename)

    # Security: prevent path traversal
    real_path = os.path.realpath(file_path)
    real_base = os.path.realpath(CHAT_UPLOAD_BASE)
    if os.path.commonpath([real_path, real_base]) != real_base:
        raise HTTPException(status_code=400, detail="Đường dẫn file không hợp lệ")

    if not os.path.exists(file_path):
        raise HTTPException(status_code=404, detail="File không tồn tại")

    # Thumbnail nhẹ cho bong bóng chat (ảnh cũ nặng chỉ tải vài chục KB);
    # không có thumb = bản đủ nét khi bấm Xem ảnh.
    if thumb:
        thumb_path = chat_image_thumbnail(file_path, thumb)
        if thumb_path:
            return FileResponse(thumb_path, media_type="image/webp" if thumb_path.endswith(".webp") else None,
                                headers={"Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff"})

    media_types = {".webm": "audio/webm", ".ogg": "audio/ogg", ".m4a": "audio/mp4", ".mp3": "audio/mpeg"}
    media_type = media_types.get(os.path.splitext(filename)[1].lower())
    return FileResponse(file_path, filename=filename, media_type=media_type, headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"})
