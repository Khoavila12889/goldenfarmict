# -*- coding: utf-8 -*-
"""
Cài đặt hệ thống cho admin — nền màn hình đăng nhập + Trợ lý AI (LLM).

Cơ chế (theo pattern module Backup dữ liệu: admin-only + upload + storage):
- Admin tải ảnh riêng cho desktop (ngang) và mobile (dọc) ở trang Cài đặt.
- Ảnh lưu ở storage/login-background/{desktop,mobile}.webp (bind-mount,
  bền qua restart/rebuild container), meta ở meta.json cùng thư mục.
- Trước mỗi lần thay/đặt lại, ảnh cũ được sao lưu vào
  storage/login-background/backups/ (giữ 5 bản gần nhất mỗi loại).
- Trang login chưa đăng nhập nên GET metadata + GET ảnh là public;
  chỉ POST/DELETE mới cần phiên admin (verify_session như module_backups).
- Chưa có ảnh admin tải thì metadata custom=false, frontend dùng ảnh
  mặc định đóng gói sẵn (desktop 2026 / mobile 2027 Đinh Mùi).
"""

from __future__ import annotations

import io
import json
import os
import shutil
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, File, Header, HTTPException, UploadFile
from fastapi.responses import FileResponse
from PIL import Image, ImageOps

from app.core import ai_llm
from app.core.auth import verify_session
from app.core.db import fetchall

router = APIRouter(prefix="/api", tags=["app-settings"])

BASE = Path(os.environ.get(
    "LOGIN_BACKGROUND_DIR",
    str(Path(__file__).resolve().parents[2] / "storage" / "login-background"),
))
VARIANTS = {
    # variant: (kích thước tối đa sau nén, nhãn)
    "desktop": ((2560, 1440), "Desktop (ngang)"),
    "mobile": ((1440, 2560), "Mobile (dọc)"),
}
MAX_UPLOAD_SIZE = 12 * 1024 * 1024
ALLOWED_FORMATS = {"JPEG", "PNG", "WEBP"}
KEEP_BACKUPS = 5


def _admin(code, role, dept, token):
    user = verify_session(code, role, dept, token)
    if user.get("user_role") != "admin":
        raise HTTPException(403, "Chỉ admin được thay đổi cài đặt hệ thống")
    return user


def _variant_or_404(variant: str) -> str:
    if variant not in VARIANTS:
        raise HTTPException(404, "Loại nền không hợp lệ (desktop/mobile)")
    return variant


def _meta() -> dict:
    try:
        return json.loads((BASE / "meta.json").read_text(encoding="utf-8"))
    except Exception:
        return {}


def _save_meta(meta: dict) -> None:
    BASE.mkdir(parents=True, exist_ok=True)
    tmp = BASE / "meta.json.tmp"
    tmp.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(BASE / "meta.json")


def _backup_current(variant: str) -> None:
    """Sao lưu ảnh hiện tại trước khi thay/đặt lại, giữ 5 bản gần nhất."""
    current = BASE / f"{variant}.webp"
    if not current.is_file():
        return
    backup_dir = BASE / "backups"
    backup_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    shutil.copy2(current, backup_dir / f"{variant}-{stamp}.webp")
    old = sorted(backup_dir.glob(f"{variant}-*.webp"))
    for path in old[:-KEEP_BACKUPS]:
        path.unlink(missing_ok=True)


def _describe(variant: str, meta: dict) -> dict:
    info = meta.get(variant) or {}
    custom = (BASE / f"{variant}.webp").is_file()
    return {
        "variant": variant,
        "custom": custom,
        "url": f"/api/app/login-background/{variant}?v={info.get('updated_at', '')}" if custom else None,
        "updated_at": info.get("updated_at"),
        "updated_by": info.get("updated_by"),
        "original_name": info.get("original_name"),
        "width": info.get("width"),
        "height": info.get("height"),
        "size": info.get("size"),
    }


@router.get("/app/login-background")
def login_background_meta():
    """Public: trang login đọc để biết có nền admin tải hay không."""
    meta = _meta()
    return {"status": "success", "data": {v: _describe(v, meta) for v in VARIANTS}}


@router.get("/app/login-background/{variant}")
def login_background_image(variant: str):
    """Public: file ảnh nền; URL kèm ?v=<updated_at> nên cache dài được."""
    _variant_or_404(variant)
    path = BASE / f"{variant}.webp"
    if not path.is_file():
        raise HTTPException(404, "Chưa có nền tùy chỉnh, dùng ảnh mặc định")
    return FileResponse(
        path,
        media_type="image/webp",
        headers={"Cache-Control": "public, max-age=31536000, immutable"},
    )


@router.post("/admin/login-background/{variant}", status_code=201)
async def upload_login_background(
    variant: str,
    file: UploadFile = File(...),
    x_user_code=Header(None, alias="X-User-Code"),
    x_user_role=Header(None, alias="X-User-Role"),
    x_user_dept=Header(None, alias="X-User-Dept"),
    x_user_token=Header(None, alias="X-User-Token"),
):
    user = _admin(x_user_code, x_user_role, x_user_dept, x_user_token)
    _variant_or_404(variant)
    raw = await file.read(MAX_UPLOAD_SIZE + 1)
    if len(raw) > MAX_UPLOAD_SIZE:
        raise HTTPException(400, "Ảnh tối đa 12 MB")
    try:
        image = Image.open(io.BytesIO(raw))
        image.verify()
        image = Image.open(io.BytesIO(raw))
    except Exception:
        raise HTTPException(400, "File không phải ảnh hợp lệ (JPG/PNG/WebP)")
    if image.format not in ALLOWED_FORMATS:
        raise HTTPException(400, "Chỉ chấp nhận ảnh JPG, PNG hoặc WebP")
    # Chuẩn hóa: xoay theo EXIF, bỏ alpha, thu về kích thước vừa màn hình,
    # nén WebP để trang login tải nhanh trên mọi máy.
    image = ImageOps.exif_transpose(image).convert("RGB")
    image.thumbnail(VARIANTS[variant][0], Image.LANCZOS)
    BASE.mkdir(parents=True, exist_ok=True)
    _backup_current(variant)
    tmp = BASE / f"{variant}.webp.tmp"
    image.save(tmp, "WEBP", quality=82, method=6)
    tmp.replace(BASE / f"{variant}.webp")
    meta = _meta()
    meta[variant] = {
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "updated_by": user.get("user_code") or x_user_code,
        "original_name": file.filename,
        "width": image.width,
        "height": image.height,
        "size": (BASE / f"{variant}.webp").stat().st_size,
    }
    _save_meta(meta)
    return {"status": "success", "data": _describe(variant, meta)}


@router.delete("/admin/login-background/{variant}")
def reset_login_background(
    variant: str,
    x_user_code=Header(None, alias="X-User-Code"),
    x_user_role=Header(None, alias="X-User-Role"),
    x_user_dept=Header(None, alias="X-User-Dept"),
    x_user_token=Header(None, alias="X-User-Token"),
):
    _admin(x_user_code, x_user_role, x_user_dept, x_user_token)
    _variant_or_404(variant)
    _backup_current(variant)
    (BASE / f"{variant}.webp").unlink(missing_ok=True)
    meta = _meta()
    meta.pop(variant, None)
    _save_meta(meta)
    return {"status": "success", "data": _describe(variant, meta)}


# ---------------------------------------------------------- Trợ lý AI (LLM)
# Admin gán API token/key + chọn provider/model (GoldenFarm Gateway
# 9Router mặc định, Google Gemini, ChatGPT/OpenAI)
# trong Cài đặt hệ thống. Key chỉ lưu phía server (storage/ai-llm,
# chmod 600); GET chỉ trả dạng che ••••1234, không bao giờ trả key đầy đủ.

def _ai_public(cfg):
    data = ai_llm.public_config(cfg)
    try:
        rows = fetchall("""SELECT DISTINCT department FROM employees
            WHERE department IS NOT NULL AND TRIM(department) <> ''
              AND department NOT IN ('NaN', 'admin', 'Chưa phân phòng')
            ORDER BY department""")
        data["departments"] = [r["department"] for r in rows]
    except Exception:
        data["departments"] = []
    return data


@router.get("/admin/ai-llm")
def get_ai_llm_settings(
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    _admin(x_user_code, x_user_role, x_user_dept, x_user_token)
    return {"status": "success", "data": _ai_public(ai_llm.load_config())}


@router.put("/admin/ai-llm")
def put_ai_llm_settings(
    body: dict,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    user = _admin(x_user_code, x_user_role, x_user_dept, x_user_token)
    try:
        cfg = ai_llm.apply_update(
            ai_llm.load_config(), body or {},
            user.get("user_code") or x_user_code or "")
    except ValueError as exc:
        raise HTTPException(400, str(exc))
    return {"status": "success", "data": _ai_public(cfg)}


@router.post("/admin/ai-llm/test")
def test_ai_llm_settings(
    body: dict = None,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    """Lưu cấu hình form hiện tại (nếu gửi kèm) rồi kiểm tra kết nối thật."""
    user = _admin(x_user_code, x_user_role, x_user_dept, x_user_token)
    cfg = ai_llm.load_config()
    if body:
        try:
            cfg = ai_llm.apply_update(
                cfg, body, user.get("user_code") or x_user_code or "")
        except ValueError as exc:
            raise HTTPException(400, str(exc))
    result = ai_llm.test_connection(
        cfg, user.get("user_code") or x_user_code or "")
    return {"status": "success", "data": {
        "test": result, "config": _ai_public(cfg)}}


@router.get("/admin/ai-llm/analytics")
def get_ai_llm_analytics(
    days: int = 30,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    """Thống kê vận hành Trợ lý AI (chỉ Admin, không lộ nội dung câu hỏi cá nhân)."""
    _admin(x_user_code, x_user_role, x_user_dept, x_user_token)
    days = min(90, max(1, int(days or 30)))
    from ..core.db import fetchall, fetchone
    from . import bot_demo as _bot
    from . import document_index as _di
    _bot._ensure_ai_chat_tables()
    try:
        _di.ensure_tables()
    except Exception:
        pass

    totals = fetchone("""
        SELECT
            (SELECT COUNT(*) FROM ai_conversations
             WHERE created_at >= NOW() - (:d || ' days')::interval) AS conversations,
            (SELECT COUNT(DISTINCT user_code) FROM ai_conversations
             WHERE updated_at >= NOW() - (:d || ' days')::interval) AS active_users,
            (SELECT COUNT(*) FROM ai_messages
             WHERE who = 'me' AND created_at >= NOW() - (:d || ' days')::interval) AS questions,
            (SELECT COUNT(*) FROM ai_messages
             WHERE who = 'bot' AND feedback = 1 AND created_at >= NOW() - (:d || ' days')::interval) AS thumbs_up,
            (SELECT COUNT(*) FROM ai_messages
             WHERE who = 'bot' AND feedback = -1 AND created_at >= NOW() - (:d || ' days')::interval) AS thumbs_down,
            (SELECT COUNT(*) FROM ai_messages
             WHERE who = 'bot' AND meta_json LIKE '%"used": true%' AND created_at >= NOW() - (:d || ' days')::interval) AS llm_used,
            (SELECT COUNT(*) FROM ai_messages
             WHERE who = 'bot' AND meta_json LIKE '%"used": false%' AND created_at >= NOW() - (:d || ' days')::interval) AS llm_fallback,
            (SELECT COUNT(*) FROM doc_ai_index_items WHERE is_dir = FALSE) AS indexed_files,
            (SELECT COUNT(*) FROM doc_ai_index_chunks) AS indexed_chunks
    """, {"d": str(days)}) or {}

    by_department = fetchall("""
        SELECT COALESCE(NULLIF(TRIM(e.department), ''), 'Chưa rõ phòng ban') AS department,
               COUNT(DISTINCT c.user_code) AS users,
               COUNT(m.id) AS questions
        FROM ai_messages m
        JOIN ai_conversations c ON c.id = m.conversation_id
        LEFT JOIN employees e ON e.employee_code = c.user_code
        WHERE m.who = 'me'
          AND m.created_at >= NOW() - (:d || ' days')::interval
        GROUP BY 1
        ORDER BY questions DESC
        LIMIT 12
    """, {"d": str(days)})

    by_day = fetchall("""
        SELECT TO_CHAR(m.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'DD/MM') AS day,
               COUNT(*) AS questions,
               COUNT(DISTINCT c.user_code) AS users
        FROM ai_messages m
        JOIN ai_conversations c ON c.id = m.conversation_id
        WHERE m.who = 'me'
          AND m.created_at >= NOW() - INTERVAL '7 days'
        GROUP BY DATE(m.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh'),
                 TO_CHAR(m.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'DD/MM')
        ORDER BY DATE(m.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh') DESC
        LIMIT 7
    """)

    up = int(totals.get("thumbs_up") or 0)
    down = int(totals.get("thumbs_down") or 0)
    satisfaction = round(up * 100 / (up + down)) if (up + down) > 0 else None

    return {
        "status": "success",
        "data": {
            "days": days,
            "totals": {
                "conversations": int(totals.get("conversations") or 0),
                "active_users": int(totals.get("active_users") or 0),
                "questions": int(totals.get("questions") or 0),
                "thumbs_up": up,
                "thumbs_down": down,
                "satisfaction_pct": satisfaction,
                "llm_used": int(totals.get("llm_used") or 0),
                "llm_fallback": int(totals.get("llm_fallback") or 0),
                "indexed_files": int(totals.get("indexed_files") or 0),
                "indexed_chunks": int(totals.get("indexed_chunks") or 0),
            },
            "by_department": [
                {"department": r["department"], "users": int(r["users"] or 0), "questions": int(r["questions"] or 0)}
                for r in by_department
            ],
            "by_day": [
                {"day": r["day"], "questions": int(r["questions"] or 0), "users": int(r["users"] or 0)}
                for r in by_day
            ],
        },
    }



# ---------------------------------------------------------- Âm thanh & Nhạc chuông mặc định (Chat)
# Admin tải lên file .mp3/.wav/.ogg/.m4a trong Cài đặt hệ thống để thay thế
# âm thông báo tin nhắn & nhạc chuông cuộc gọi mặc định cho toàn công ty.

SOUND_BASE = Path(
    os.getenv(
        "CHAT_SOUND_STORAGE_DIR",
        str(Path(__file__).resolve().parents[2] / "storage" / "chat-sounds"),
    )
)
SOUND_META_FILE = SOUND_BASE / "meta.json"
SOUND_KINDS = ("message", "ringtone")
MAX_SOUND_UPLOAD_SIZE = 5 * 1024 * 1024  # 5 MB
SOUND_MIME_BY_EXT = {
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".ogg": "audio/ogg",
    ".m4a": "audio/mp4",
    ".webm": "audio/webm",
}


def _sound_kind_or_404(kind: str):
    if kind not in SOUND_KINDS:
        raise HTTPException(404, "Loại âm thanh không hợp lệ (chỉ nhận message hoặc ringtone)")


def _sound_meta() -> dict:
    try:
        if SOUND_META_FILE.is_file():
            return json.loads(SOUND_META_FILE.read_text(encoding="utf-8"))
    except Exception:
        pass
    return {}


def _save_sound_meta(meta: dict):
    SOUND_BASE.mkdir(parents=True, exist_ok=True)
    tmp = SOUND_META_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(SOUND_META_FILE)


def _sound_file_path(kind: str, info: dict) -> Path | None:
    ext = (info or {}).get("ext") or ".mp3"
    p = SOUND_BASE / f"{kind}{ext}"
    if p.is_file():
        return p
    for cand_ext in SOUND_MIME_BY_EXT:
        cp = SOUND_BASE / f"{kind}{cand_ext}"
        if cp.is_file():
            return cp
    return None


def _describe_sound(kind: str, meta: dict) -> dict:
    info = meta.get(kind) or {}
    path = _sound_file_path(kind, info)
    custom = path is not None
    return {
        "kind": kind,
        "custom": custom,
        "url": f"/api/app/chat-sounds/{kind}?v={info.get('updated_at', '')}" if custom else None,
        "updated_at": info.get("updated_at") if custom else None,
        "updated_by": info.get("updated_by") if custom else None,
        "original_name": info.get("original_name") if custom else None,
        "size": path.stat().st_size if custom else None,
        "ext": info.get("ext") if custom else None,
    }


@router.get("/app/chat-sounds")
def chat_sounds_meta():
    """Public: client đọc để lấy URL âm thanh thông báo, nhạc chuông & chất lượng video mặc định."""
    meta = _sound_meta()
    vq = meta.get("video_quality") if meta.get("video_quality") in ("low", "medium", "high") else "medium"
    data = {k: _describe_sound(k, meta) for k in SOUND_KINDS}
    data["video_quality"] = vq
    return {"status": "success", "data": data}


@router.put("/admin/call-video-quality")
def save_call_video_quality(
    body: dict,
    x_user_code=Header(None, alias="X-User-Code"),
    x_user_role=Header(None, alias="X-User-Role"),
    x_user_dept=Header(None, alias="X-User-Dept"),
    x_user_token=Header(None, alias="X-User-Token"),
):
    """Admin đặt chất lượng video cuộc gọi mặc định cho toàn công ty (low | medium | high)."""
    user = _admin(x_user_code, x_user_role, x_user_dept, x_user_token)
    quality = str((body or {}).get("quality") or "medium").strip().lower()
    if quality not in ("low", "medium", "high"):
        raise HTTPException(400, "Chất lượng video không hợp lệ (chỉ nhận low, medium, high)")
    meta = _sound_meta()
    meta["video_quality"] = quality
    meta["video_quality_updated_at"] = datetime.now(timezone.utc).strftime("%Y%m%d%H%M%S")
    meta["video_quality_updated_by"] = user.get("user_code") or x_user_code
    _save_sound_meta(meta)
    return {"status": "success", "data": {"video_quality": quality}}


@router.get("/app/chat-sounds/{kind}")
def chat_sound_file(kind: str):
    """Public: tải file âm thanh mặc định mà Admin đã tải lên."""
    _sound_kind_or_404(kind)
    meta = _sound_meta()
    info = meta.get(kind) or {}
    path = _sound_file_path(kind, info)
    if not path:
        raise HTTPException(404, "Chưa có âm thanh tùy chỉnh, dùng âm mặc định")
    mime = SOUND_MIME_BY_EXT.get(path.suffix.lower(), "audio/mpeg")
    return FileResponse(
        path,
        media_type=mime,
        headers={"Cache-Control": "public, max-age=31536000, immutable"},
    )


@router.post("/admin/chat-sounds/{kind}", status_code=201)
async def upload_chat_sound(
    kind: str,
    file: UploadFile = File(...),
    x_user_code=Header(None, alias="X-User-Code"),
    x_user_role=Header(None, alias="X-User-Role"),
    x_user_dept=Header(None, alias="X-User-Dept"),
    x_user_token=Header(None, alias="X-User-Token"),
):
    user = _admin(x_user_code, x_user_role, x_user_dept, x_user_token)
    _sound_kind_or_404(kind)
    orig_name = (file.filename or "sound.mp3").strip()
    ext = Path(orig_name).suffix.lower()
    if ext not in SOUND_MIME_BY_EXT:
        raise HTTPException(400, "Chỉ chấp nhận file âm thanh .mp3, .wav, .ogg, .m4a hoặc .webm")
    raw = await file.read(MAX_SOUND_UPLOAD_SIZE + 1)
    if not raw:
        raise HTTPException(400, "File âm thanh trống")
    if len(raw) > MAX_SOUND_UPLOAD_SIZE:
        raise HTTPException(400, "File âm thanh tối đa 5 MB")

    SOUND_BASE.mkdir(parents=True, exist_ok=True)
    # Xoá các định dạng cũ của cùng kind trước khi ghi file mới
    for old_ext in SOUND_MIME_BY_EXT:
        (SOUND_BASE / f"{kind}{old_ext}").unlink(missing_ok=True)

    target = SOUND_BASE / f"{kind}{ext}"
    tmp = SOUND_BASE / f"{kind}{ext}.tmp"
    tmp.write_bytes(raw)
    tmp.replace(target)

    meta = _sound_meta()
    meta[kind] = {
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "updated_by": user.get("user_code") or x_user_code,
        "original_name": orig_name[:120],
        "size": target.stat().st_size,
        "ext": ext,
    }
    _save_sound_meta(meta)
    return {"status": "success", "data": _describe_sound(kind, meta)}


@router.delete("/admin/chat-sounds/{kind}")
def reset_chat_sound(
    kind: str,
    x_user_code=Header(None, alias="X-User-Code"),
    x_user_role=Header(None, alias="X-User-Role"),
    x_user_dept=Header(None, alias="X-User-Dept"),
    x_user_token=Header(None, alias="X-User-Token"),
):
    _admin(x_user_code, x_user_role, x_user_dept, x_user_token)
    _sound_kind_or_404(kind)
    for old_ext in SOUND_MIME_BY_EXT:
        (SOUND_BASE / f"{kind}{old_ext}").unlink(missing_ok=True)
    meta = _sound_meta()
    meta.pop(kind, None)
    _save_sound_meta(meta)
    return {"status": "success", "data": _describe_sound(kind, meta)}


# ---------------------------------------------------------- Tạm tắt giao diện Desktop PC
# Admin bật trong Cài đặt trên điện thoại/app khi triển khai cài APK cho
# nhân sự: desktop web hiện màn hình chờ + link tải APK, còn điện thoại,
# APK, PWA và toàn bộ API vẫn hoạt động bình thường để admin tắt lại.
# Desktop vẫn vào được màn hình login; phiên admin đã xác thực ở server
# được dùng PC bình thường, user thường vẫn thấy Error 503. Ngoại lệ
# 21/12/2026: whitelist theo mã nhân viên (allowed_user_codes trong
# meta, admin sửa ở Cài đặt → Tạm tắt giao diện desktop PC) — user trong
# whitelist đăng nhập qua /admin cũng dùng desktop bình thường mà không
# cần nâng role; quyền module của họ không đổi.
# Trạng thái lưu server (storage/desktop-gate/meta.json, bind-mount bền
# qua restart/rebuild), mặc định TẮT khi chưa có file.

DESKTOP_GATE_BASE = Path(
    os.getenv(
        "DESKTOP_GATE_STORAGE_DIR",
        str(Path(__file__).resolve().parents[2] / "storage" / "desktop-gate"),
    )
)
DESKTOP_GATE_META_FILE = DESKTOP_GATE_BASE / "meta.json"


def _desktop_gate_meta() -> dict:
    try:
        if DESKTOP_GATE_META_FILE.is_file():
            data = json.loads(DESKTOP_GATE_META_FILE.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                return data
    except Exception:
        pass
    return {}


def _desktop_gate_allowed_codes(meta: dict) -> list:
    raw = meta.get("allowed_user_codes") or []
    codes = []
    for item in raw if isinstance(raw, list) else []:
        code = str(item or "").strip()
        if code and code not in codes:
            codes.append(code)
    return codes


def _describe_desktop_gate(meta: dict, admin_bypass: bool = False, include_allowed: bool = False) -> dict:
    latest = {}
    try:
        releases = Path(os.getenv("APP_RELEASES_DIR", "/app-releases"))
        latest = json.loads((releases / "latest.json").read_text(encoding="utf-8"))
    except Exception:
        latest = {}
    data = {
        "enabled": bool(meta.get("enabled")),
        # admin_bypass = phiên này qua được gate (admin hoặc whitelist);
        # giữ tên cũ để frontend bản trước vẫn hiểu đúng.
        "admin_bypass": bool(admin_bypass),
        "desktop_bypass": bool(admin_bypass),
        "updated_at": meta.get("updated_at"),
        "updated_by": meta.get("updated_by"),
        "apk_url": (
            f"/api/app/apk/GoldenFarm-ICT-v{latest.get('apk_version_name')}-code{latest.get('apk_version_code')}.apk"
            if latest.get("apk_version_name") and latest.get("apk_version_code")
            else "/api/app/apk"
        ),
        "apk_version_name": latest.get("apk_version_name"),
        "apk_version_code": latest.get("apk_version_code"),
        "bundle_version": latest.get("bundle_version"),
    }
    # Danh sách whitelist chỉ trả cho admin đã xác thực (màn hình Cài
    # đặt), không lộ ra endpoint public của màn hình login.
    if include_allowed:
        data["allowed_user_codes"] = _desktop_gate_allowed_codes(meta)
    return data


@router.get("/app/desktop-gate")
def desktop_gate_status(
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    """Desktop web đọc trạng thái gate; phiên admin hoặc user trong
    whitelist mới bypass.

    Endpoint vẫn public cho màn hình login/chưa đăng nhập: thiếu hoặc sai
    phiên thì admin_bypass=false, không trả 401. Role/mã luôn lấy từ DB
    qua verify_session, không tin X-User-Role/X-User-Code tự khai —
    whitelist chỉ khớp khi token phiên hợp lệ của đúng mã đó.
    """
    meta = _desktop_gate_meta()
    admin_bypass = False
    is_admin = False
    if x_user_code and x_user_token:
        try:
            user = verify_session(x_user_code, x_user_role, x_user_dept, x_user_token)
            is_admin = user.get("user_role") == "admin"
            admin_bypass = is_admin or (user.get("user_code") or "") in _desktop_gate_allowed_codes(meta)
        except Exception:
            admin_bypass = False
            is_admin = False
    return {
        "status": "success",
        "data": _describe_desktop_gate(meta, admin_bypass=admin_bypass, include_allowed=is_admin),
    }


@router.put("/admin/desktop-gate")
def save_desktop_gate(
    body: dict,
    x_user_code=Header(None, alias="X-User-Code"),
    x_user_role=Header(None, alias="X-User-Role"),
    x_user_dept=Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    """Admin bật/tắt gate và/hoặc sửa whitelist desktop (chỉ admin).

    Body nhận enabled (true/false) và/hoặc allowed_user_codes (danh sách
    mã nhân viên được vào desktop qua /admin khi gate bật); trường nào
    không gửi thì giữ nguyên giá trị hiện tại. Mã phải tồn tại trong
    bảng users, sai mã thì báo rõ để admin sửa, không lưu nửa vời.
    """
    user = _admin(x_user_code, x_user_role, x_user_dept, x_user_token)
    body = body or {}
    if "enabled" not in body and "allowed_user_codes" not in body:
        raise HTTPException(400, "Thiếu trạng thái bật/tắt (enabled) hoặc danh sách whitelist (allowed_user_codes)")
    if "enabled" in body and not isinstance(body.get("enabled"), bool):
        raise HTTPException(400, "Trạng thái bật/tắt phải là true/false")
    current = _desktop_gate_meta()
    allowed = _desktop_gate_allowed_codes(current)
    if "allowed_user_codes" in body:
        raw = body.get("allowed_user_codes")
        if not isinstance(raw, list) or len(raw) > 50:
            raise HTTPException(400, "Whitelist phải là danh sách tối đa 50 mã nhân viên")
        allowed = []
        for item in raw:
            code = str(item or "").strip()
            if code and code not in allowed:
                allowed.append(code)
        if allowed:
            rows = fetchall(
                "SELECT employee_code FROM users WHERE employee_code = ANY(:codes)",
                {"codes": allowed},
            )
            found = {str(r.get("employee_code")) for r in rows}
            missing = [c for c in allowed if c not in found]
            if missing:
                raise HTTPException(400, f"Mã nhân viên không tồn tại: {', '.join(missing)}")
    meta = {
        "enabled": bool(body["enabled"]) if "enabled" in body else bool(current.get("enabled")),
        "allowed_user_codes": allowed,
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "updated_by": user.get("user_code") or x_user_code,
    }
    try:
        DESKTOP_GATE_BASE.mkdir(parents=True, exist_ok=True)
        # Backend chay user nobody; thu muc bind-mount tao boi root (755)
        # tung gay PermissionError khi luu meta.tmp (18/12/2026).
        try:
            DESKTOP_GATE_BASE.chmod(0o777)
        except OSError:
            pass
        tmp = DESKTOP_GATE_META_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(DESKTOP_GATE_META_FILE)
    except OSError as exc:
        raise HTTPException(500, f"Không lưu được trạng thái Desktop PC: {exc.strerror or exc}") from exc
    return {"status": "success", "data": _describe_desktop_gate(meta, admin_bypass=True, include_allowed=True)}
