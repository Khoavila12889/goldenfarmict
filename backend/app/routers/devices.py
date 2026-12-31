# -*- coding: utf-8 -*-
"""
Router thiết bị nhân viên — /api/devices

App (APK/PWA) tự báo thông tin điện thoại sau khi đăng nhập để IT nắm được
nhân viên đang dùng máy gì, bản app nào — phục vụ bảo trì/hỗ trợ sau này.

- POST /api/devices/report : user đang đăng nhập tự báo máy của mình (upsert)
- GET  /api/devices        : chỉ admin — danh sách máy đã báo, kèm tên/phòng
                             ban của nhân viên, tìm kiếm ?q=

Bảng user_devices tạo lười (CREATE TABLE IF NOT EXISTS).
"""

import re
from typing import Optional

from fastapi import APIRouter, Body, Depends, Header, HTTPException, Query

from ..core.auth import verify_session
from ..core.db import fetchall, execute

router = APIRouter(prefix="/api/devices", tags=["devices"])

_ready = False


def _ensure_table():
    global _ready
    if _ready:
        return
    execute(
        """
        CREATE TABLE IF NOT EXISTS user_devices (
            id SERIAL PRIMARY KEY,
            user_code VARCHAR(32) NOT NULL,
            device_key TEXT NOT NULL UNIQUE,
            platform VARCHAR(16),
            manufacturer VARCHAR(64),
            model VARCHAR(128),
            device_name VARCHAR(128),
            os_version VARCHAR(64),
            app_version VARCHAR(32),
            user_agent TEXT,
            first_seen TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            last_seen TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
        """
    )
    for col, typ in (
        ("client_type", "VARCHAR(32)"),
        ("standalone", "BOOLEAN"),
        ("apk_version_name", "VARCHAR(32)"),
        ("apk_version_code", "INTEGER"),
        ("physical_key", "TEXT"),
    ):
        execute(f"ALTER TABLE user_devices ADD COLUMN IF NOT EXISTS {col} {typ}")
    _ready = True

# --- Chuẩn hoá hệ điều hành + gộp trùng thiết bị (19/12/2026) ---
# Capacitor trên web/PWA trả platform="web", manufacturer="Apple Computer, Inc.",
# model="iPhone", os_version="18.7" -> trước đây UI ghi sai "Android/OS 18.7".
# Safari và PWA iOS có device_id riêng (localStorage tách) nên cùng một máy
# báo nhiều dòng; gộp theo user + dấu vân tay thiết bị, giữ lần gần nhất.

def _txt(v):
    return str(v or "").strip()


def _ver(raw):
    m = re.search(r"\d+(?:\.\d+)*", _txt(raw))
    return m.group(0) if m else ""


def _normalize_device(data, user_agent=""):
    raw_platform = _txt(data.get("platform")).lower()
    manufacturer = re.sub(r",?\s*Inc\.?$", "", _txt(data.get("manufacturer"))).strip()
    model = _txt(data.get("model"))
    name = _txt(data.get("name") or data.get("device_name"))
    os_raw = _txt(data.get("os_version"))
    hay = " ".join([raw_platform, manufacturer, model, name, os_raw, user_agent or ""]).lower()
    if raw_platform == "ios" or re.search(r"iphone|ipad|ipod", hay):
        platform = "ios"
        manufacturer = "Apple"
        if not re.search(r"iphone|ipad|ipod", model.lower()):
            model = "iPad" if "ipad" in hay else "iPhone"
        os_version = _ver(os_raw)
        os_label = f"iOS {os_version}".strip()
    elif raw_platform == "android" or "android" in hay:
        platform = "android"
        if manufacturer.lower() == "google":
            manufacturer = ""
        if model == "K":  # model rút gọn của Chrome Android, không phải tên máy
            model = ""
        os_version = _ver(os_raw)
        os_label = f"Android {os_version}".strip()
    elif raw_platform == "windows" or "windows" in hay:
        platform = "windows"
        if manufacturer.lower() == "google":
            manufacturer = ""
        if model.lower().startswith("windows"):
            model = ""
        os_version = _ver(os_raw.split(";")[0])
        os_label = f"Windows {os_version}".strip()
    elif raw_platform in ("mac", "macos") or "mac os" in hay or "macintosh" in hay:
        platform = "mac"
        manufacturer = manufacturer or "Apple"
        if model.lower().startswith("mac"):
            model = ""
        os_version = _ver(os_raw)
        os_label = f"macOS {os_version}".strip()
    else:
        platform = raw_platform if raw_platform not in ("", "web") else "unknown"
        os_version = _ver(os_raw)
        os_label = f"OS {os_version}".strip() if os_version else ""
    return {
        "raw_platform": raw_platform,
        "platform": platform,
        "manufacturer": manufacturer[:64],
        "model": model[:128],
        "device_name": name[:128],
        "os_version": os_version[:64],
        "os_label": os_label,
    }


def _is_native(data, norm):
    source = _txt(data.get("source")).lower()
    if source == "native":
        return True
    if source == "web":
        return False
    # Client cũ: APK native báo platform="android"; web/PWA báo "web".
    return norm["raw_platform"] in ("android", "ios")


def _dedupe_key(user_code, norm, device_id, native):
    if native and device_id:
        return f"{user_code}|native|{device_id}"
    fp = "|".join([
        norm["platform"],
        norm["manufacturer"].lower(),
        norm["model"].lower(),
        norm["device_name"].lower(),
    ])
    return f"{user_code}|web|{fp}"


def _version_tuple(v):
    parts = []
    for x in _txt(v).split("."):
        parts.append(int(x) if x.isdigit() else 0)
    return tuple(parts or [0])

CLIENT_LABELS = {
    "apk_native": "APK Android native",
    "android_web": "Android Web/PWA",
    "ios_pwa": "iOS PWA đã cài",
    "ios_safari": "iOS Safari/chưa rõ",
    "windows": "Windows",
    "mac": "macOS",
    "other": "Khác",
}


def _device_id_from_key(device_key):
    parts = _txt(device_key).split("|")
    return parts[-1] if parts else ""


def _is_native_row(row, norm):
    ua = _txt(row.get("user_agent")).lower()
    key = _txt(row.get("device_key"))
    if "|native|" in key or "; wv)" in ua:
        return True
    if "|web|" in key:
        return False
    # Legacy native: device_key = user|<android-id hex>, UA WebView ở trên.
    # Legacy web: user|<uuid/web-...> và UA trình duyệt thường.
    return False


def _classify(row, norm, push_ios_web=False):
    native = _is_native_row(row, norm)
    platform = norm["platform"]
    standalone = row.get("standalone")
    stored = _txt(row.get("client_type")).lower()
    if native and platform == "android":
        client_type = "apk_native"
    elif platform == "android":
        client_type = "android_web"
    elif platform == "ios":
        # Client mới báo standalone thật. Legacy: iOS chỉ cấp Web Push cho
        # PWA đã thêm vào Màn hình chính, nên có push iOS => PWA đã cài.
        if standalone is True or stored == "ios_pwa" or push_ios_web:
            client_type = "ios_pwa"
            standalone = True
        else:
            client_type = "ios_safari"
    elif platform in ("windows", "mac"):
        client_type = platform
    else:
        client_type = stored if stored in CLIENT_LABELS else "other"
    if native:
        physical = "native:" + (_device_id_from_key(row.get("device_key")) or
                                "|".join([norm["manufacturer"], norm["model"], norm["device_name"]]).lower())
    else:
        # Web không có khóa máy vật lý chắc chắn: mỗi dòng sau gộp theo
        # user+vân tay là 1 máy đếm, tránh gộp nhầm máy Android "K" generic.
        physical = _txt(row.get("physical_key")) or ("webrow:" + _txt(row.get("user_code")) + "|" +
                   "|".join([platform, norm["manufacturer"].lower(), norm["model"].lower(),
                             norm["device_name"].lower()]))
    return native, client_type, standalone, physical


def _ua_platform(ua):
    u = _txt(ua).lower()
    if "iphone" in u or "ipad" in u:
        return "ios"
    if "android" in u:
        return "android"
    if "windows" in u:
        return "windows"
    if "macintosh" in u or "mac os" in u:
        return "mac"
    return ""


def _ua_browser(ua):
    u = _txt(ua).lower()
    for name in ("samsungbrowser", "edg/", "opr/", "firefox", "crios", "fxios", "chrome", "safari"):
        if name in u:
            return name
    return ""


def _push_match_score(row, sub):
    """Điểm khớp endpoint push với đúng dòng thiết bị; -1 = không khớp."""
    if row.get("user_code") != sub.get("user_code"):
        return -1
    ua = _txt(sub.get("user_agent"))
    row_ua = _txt(row.get("user_agent"))
    if row.get("client_type") == "apk_native":
        if sub.get("kind") != "fcm":
            return -1
        model = _txt(row.get("model"))
        if model and model.lower() in ua.lower():
            return 100
        # FCM không lộ model: chỉ nhận khi user có đúng 1 máy APK (xử lý ở caller
        # bằng điểm thấp + phân bổ 1-1).
        return 10 if "; wv)" in ua.lower() else -1
    if sub.get("kind") != "web":
        return -1
    if _ua_platform(ua) != row.get("platform"):
        return -1
    score = 50
    if ua and ua == row_ua:
        score += 50
    elif _ua_browser(ua) and _ua_browser(ua) == _ua_browser(row_ua):
        score += 20
    model = _txt(row.get("model"))
    if model and model not in ("K", "iPhone", "iPad") and model.lower() in ua.lower():
        score += 20
    return score


def _require_user(
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
) -> dict:
    return verify_session(x_user_code, x_user_role, x_user_dept, x_user_token)


def upsert_device(user_code: str, data: dict, user_agent: str = ""):
    _ensure_table()
    device_id = (data.get("device_id") or "").strip()
    if not device_id:
        raise HTTPException(status_code=400, detail="Thiếu device_id")
    norm = _normalize_device(data, user_agent)
    native = _is_native(data, norm)
    key = _dedupe_key(user_code, norm, device_id, native)
    standalone = data.get("standalone")
    standalone = standalone if isinstance(standalone, bool) else None
    probe = {"user_code": user_code, "device_key": key, "user_agent": user_agent,
             "standalone": standalone, "client_type": data.get("client_type")}
    _, client_type, standalone, physical = _classify(probe, norm)
    apk_name = _txt(data.get("apk_version_name"))[:32] if native else ""
    try:
        apk_code = int(data.get("apk_version_code")) if native and data.get("apk_version_code") else None
    except Exception:
        apk_code = None
    execute(
        """
        INSERT INTO user_devices (user_code, device_key, platform, manufacturer,
                                  model, device_name, os_version, app_version,
                                  user_agent, client_type, standalone,
                                  apk_version_name, apk_version_code, physical_key,
                                  last_seen)
        VALUES (:u, :k, :p, :mf, :m, :n, :os, :av, :ua, :ct, :sa,
                :apkn, :apkc, :phys, CURRENT_TIMESTAMP)
        ON CONFLICT (device_key) DO UPDATE SET
            platform = EXCLUDED.platform,
            manufacturer = EXCLUDED.manufacturer,
            model = EXCLUDED.model,
            device_name = EXCLUDED.device_name,
            os_version = EXCLUDED.os_version,
            app_version = EXCLUDED.app_version,
            user_agent = EXCLUDED.user_agent,
            client_type = EXCLUDED.client_type,
            standalone = COALESCE(EXCLUDED.standalone, user_devices.standalone),
            apk_version_name = COALESCE(NULLIF(EXCLUDED.apk_version_name, ''), user_devices.apk_version_name),
            apk_version_code = COALESCE(EXCLUDED.apk_version_code, user_devices.apk_version_code),
            physical_key = EXCLUDED.physical_key,
            last_seen = CURRENT_TIMESTAMP
        """,
        {
            "u": user_code, "k": key,
            "p": norm["platform"][:16],
            "mf": norm["manufacturer"],
            "m": norm["model"],
            "n": norm["device_name"],
            "os": norm["os_version"],
            "av": (data.get("app_version") or "")[:32],
            "ua": (user_agent or "")[:300],
            "ct": client_type, "sa": standalone,
            "apkn": apk_name, "apkc": apk_code, "phys": physical,
        },
    )
    return key


@router.post("/report")
def report(payload: dict = Body({}),
           user: dict = Depends(_require_user),
           user_agent: Optional[str] = Header(None, alias="User-Agent")):
    upsert_device(user.get("user_code"), payload, user_agent or "")
    return {"success": True}


@router.get("")
def list_devices(user: dict = Depends(_require_user),
                 q: str = Query("")):
    if user.get("user_role") != "admin":
        raise HTTPException(status_code=403, detail="Chỉ admin xem được danh sách thiết bị")
    _ensure_table()
    rows = fetchall(
        """
        SELECT d.id, d.user_code, d.device_key, d.user_agent,
               e.full_name, e.department,
               d.platform, d.manufacturer, d.model, d.device_name,
               d.os_version, d.app_version, d.client_type, d.standalone,
               d.apk_version_name, d.apk_version_code, d.physical_key,
               EXTRACT(EPOCH FROM d.last_seen) AS last_seen_ts,
               to_char(d.first_seen AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Ho_Chi_Minh', 'DD/MM/YYYY HH24:MI') AS first_seen,
               to_char(d.last_seen AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Ho_Chi_Minh', 'DD/MM/YYYY HH24:MI') AS last_seen
        FROM user_devices d
        LEFT JOIN employees e ON e.employee_code = d.user_code
        ORDER BY d.last_seen DESC
        LIMIT 1000
        """
    )
    # Chuẩn hoá dữ liệu cũ + gộp trùng: cùng user/thiết bị chỉ giữ 1 dòng,
    # ưu tiên lần báo gần nhất, hoà thì bản app mới nhất.
    best = {}
    for r in rows:
        norm = _normalize_device(r, r.get("user_agent") or "")
        native, client_type, standalone, physical = _classify(r, norm)
        device_id = _device_id_from_key(r.get("device_key"))
        # Native gộp theo user+máy vật lý (legacy user|id và mới user|native|id
        # là cùng một máy); web gộp theo user+vân tay như trước.
        key = (f"{r.get('user_code')}|{physical}" if native
               else _dedupe_key(r.get("user_code"), norm, device_id, False))
        r.update({
            "platform": norm["platform"],
            "manufacturer": norm["manufacturer"],
            "model": norm["model"],
            "device_name": norm["device_name"],
            "os_version": norm["os_version"],
            "os_label": norm["os_label"],
            "native": native,
            "client_type": client_type,
            "client_label": CLIENT_LABELS.get(client_type, client_type),
            "standalone": standalone,
            "physical_key": physical,
        })
        rank = (float(r.get("last_seen_ts") or 0), _version_tuple(r.get("app_version")), int(r.get("id") or 0))
        if key not in best or rank > best[key][0]:
            best[key] = (rank, r)
    rows = [r for _, r in sorted(best.values(), key=lambda x: x[0], reverse=True)]
    # Push gắn theo đúng thiết bị/endpoint (19/12/2026): APK = FCM khớp
    # model máy, web/PWA = Web Push khớp nền tảng/trình duyệt. Phân bổ 1-1
    # theo điểm khớp cao nhất, không gắn theo user cho mọi dòng nữa.
    subs = []
    try:
        subs = fetchall(
            "SELECT user_code, kind, user_agent FROM push_subscriptions "
            "WHERE endpoint IS NOT NULL AND endpoint <> ''"
        )
    except Exception:
        subs = []
    # iOS legacy có Web Push => PWA đã cài (phân loại lại trước khi khớp).
    ios_push_users = {x.get("user_code") for x in subs
                      if x.get("kind") == "web" and _ua_platform(x.get("user_agent")) == "ios"}
    for r in rows:
        if r.get("platform") == "ios" and r.get("user_code") in ios_push_users:
            r["client_type"] = "ios_pwa"
            r["client_label"] = CLIENT_LABELS["ios_pwa"]
            r["standalone"] = True
        r["push_registered"] = False
        r["push_kind"] = ""
    pairs = []
    for ri, r in enumerate(rows):
        for si, sub in enumerate(subs):
            score = _push_match_score(r, sub)
            if score >= 0:
                pairs.append((score, ri, si))
    used_rows, used_subs = set(), set()
    for score, ri, si in sorted(pairs, reverse=True):
        if ri in used_rows or si in used_subs:
            continue
        used_rows.add(ri); used_subs.add(si)
        rows[ri]["push_registered"] = True
        rows[ri]["push_kind"] = subs[si].get("kind") or ""
    # Presence dong bo Chat: cung nguon WS + hoat dong API gan day.
    try:
        from .chat import manager as _chat_manager
        _presence = _chat_manager.presence_snapshot(
            [r.get("user_code") for r in rows if r.get("user_code")]
        )
    except Exception:
        _presence = {}
    for r in rows:
        item = _presence.get(r.get("user_code")) or {}
        status = item.get("status", "offline")
        r["presence_status"] = status
        r["online"] = bool(item.get("online"))
        r["presence_last_seen_at"] = item.get("last_seen_at")
        # Dong bo Chat: may da cai app/PWA + dang ky push thi khong online
        # van nhan/gọi danh thuc duoc, hien "Nhan push" thay vi "Ngoai tuyen"
        # (vd iPhone Vi 10157 goi OK 17:38-17:39, 17:46 het grace).
        r["push_ready"] = bool(r.get("push_registered"))
        r["display_status"] = (
            status if status in ("online", "recent")
            else "push" if r["push_ready"] else "offline"
        )
    # Bộ đếm thật đầu danh sách: user / dòng thiết bị / máy vật lý từng loại.
    summary = {}
    for ct in CLIENT_LABELS:
        part = [r for r in rows if r.get("client_type") == ct]
        if part:
            summary[ct] = {
                "label": CLIENT_LABELS[ct],
                "users": len({r.get("user_code") for r in part}),
                "devices": len(part),
                "physical": len({r.get("physical_key") for r in part}),
                "push_registered": sum(1 for r in part if r.get("push_registered")),
            }
    totals = {
        "users": len({r.get("user_code") for r in rows}),
        "devices": len(rows),
        "physical": len({r.get("physical_key") for r in rows}),
        "push_registered_devices": sum(1 for r in rows if r.get("push_registered")),
        "push_missing_devices": sum(1 for r in rows if not r.get("push_registered")),
        "push_registered_users": len({r.get("user_code") for r in rows if r.get("push_registered")}),
        "online_users": len({r.get("user_code") for r in rows if r.get("presence_status") == "online"}),
        "push_ready_users": len({r.get("user_code") for r in rows if r.get("display_status") == "push"}),
        "push_ready_devices": sum(1 for r in rows if r.get("display_status") == "push"),
        "fcm_endpoints": sum(1 for x in subs if x.get("kind") == "fcm"),
        "web_push_endpoints": sum(1 for x in subs if x.get("kind") == "web"),
    }
    for r in rows:
        for k in ("id", "device_key", "user_agent", "last_seen_ts", "physical_key"):
            r.pop(k, None)
    q = (q or "").strip().lower()
    if q:
        rows = [r for r in rows if q in " ".join(
            str(r.get(k) or "") for k in
            ("user_code", "full_name", "department", "manufacturer", "model",
             "device_name", "platform", "os_label", "client_type", "client_label",
             "apk_version_name") + [
            "đã đăng ký push" if r.get("push_registered") else "chưa đăng ký push",
            {"online": "đang online", "recent": "vừa mới hoạt động",
             "push": "nhận push có thể nhận thông báo nhắn gọi được"}.get(
                r.get("display_status"), "ngoại tuyến"
            ),
        ]
        ).lower()]
    return {"data": rows, "total": len(rows), "summary": summary, "totals": totals}


# --- Trust token thiết bị cho vệ tinh GPS+Lương (31/12/2026) ---
# App gọi khi còn mạng nội bộ sau đăng nhập; token thô trả về đúng 1 lần để
# app lưu trên máy, server chỉ lưu SHA-256 hash. Snapshot 5 phút mang hash
# sang vệ tinh VPS mail; nhân viên nghỉ việc bị snapshot xoá hash (mất quyền).
# Cấp lại = token cũ mất hiệu lực ngay khi snapshot kế tiếp (thiết bị mới nhất thắng).
import hashlib as _hashlib
import secrets as _secrets


def _ensure_trust_table():
    execute(
        """
        CREATE TABLE IF NOT EXISTS satellite_trust_tokens (
            employee_code VARCHAR PRIMARY KEY,
            token_hash TEXT NOT NULL,
            device_info TEXT NOT NULL DEFAULT '',
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )
        """
    )


@router.post("/satellite-trust-token")
def issue_satellite_trust_token(payload: dict = Body({}),
                                user: dict = Depends(_require_user),
                                user_agent: Optional[str] = Header(None, alias="User-Agent")):
    _ensure_trust_table()
    code = user.get("user_code")
    token = _secrets.token_urlsafe(32)
    token_hash = _hashlib.sha256(token.encode()).hexdigest()
    device_info = str(payload.get("device_info") or user_agent or "")[:300]
    execute(
        """
        INSERT INTO satellite_trust_tokens (employee_code, token_hash, device_info)
        VALUES (:c, :h, :d)
        ON CONFLICT (employee_code) DO UPDATE
           SET token_hash = EXCLUDED.token_hash,
               device_info = EXCLUDED.device_info,
               updated_at = now()
        """,
        {"c": code, "h": token_hash, "d": device_info},
    )
    return {"success": True, "employee_code": code, "trust_token": token,
            "satellite_url": "https://gps.goldenfarm.com.vn"}


@router.post("/satellite-trust-token/revoke")
def revoke_satellite_trust_token(user: dict = Depends(_require_user)):
    _ensure_trust_table()
    execute("DELETE FROM satellite_trust_tokens WHERE employee_code = :c",
            {"c": user.get("user_code")})
    return {"success": True}
