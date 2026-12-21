# -*- coding: utf-8 -*-
"""
Đẩy thông báo (push) cho GoldenFarm ICT — Web Push (PWA iOS/Android) + FCM
(APK Android). Không thêm thư viện ngoài: Web Push mã hoá theo RFC 8291 +
VAPID RFC 8292 bằng `cryptography` (đã có trong image); FCM HTTP v1 dùng
`google-auth` (đã có sẵn cho Google Drive).

Dữ liệu:
- push_subscriptions: đăng ký nhận đẩy của từng user (web endpoint / fcm token)
- push_meta: khoá VAPID (tự sinh lần đầu) + service account FCM (nạp sau,
  key 'fcm_service_account' chứa JSON) — KHÔNG lưu vào file/git.

Mọi hàm gửi đều nuốt lỗi (log) để không bao giờ làm hỏng luồng chính
(nhắc việc, bình luận...). Gửi chạy ở thread nền.
"""

import base64
import hashlib
import hmac as hmac_mod
import json
import logging
import os
import threading
import time
from urllib.parse import urlparse

import httpx
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from .db import fetchall, fetchone, execute
from .logging_config import get_request_id, set_request_id

log = logging.getLogger("push")

_tables_ready = False
_vapid_cache = None  # (private_key_obj, public_key_b64url)


# ---------------------------------------------------------------------------
# Bảng + khoá VAPID
# ---------------------------------------------------------------------------

def _ensure_tables():
    global _tables_ready
    if _tables_ready:
        return
    execute(
        """
        CREATE TABLE IF NOT EXISTS push_subscriptions (
            id SERIAL PRIMARY KEY,
            user_code VARCHAR(32) NOT NULL,
            kind VARCHAR(8) NOT NULL,
            endpoint TEXT NOT NULL UNIQUE,
            p256dh TEXT,
            auth TEXT,
            user_agent TEXT,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
        """
    )
    execute(
        """
        CREATE TABLE IF NOT EXISTS push_meta (
            k VARCHAR(64) PRIMARY KEY,
            v TEXT
        )
        """
    )
    _tables_ready = True


def _b64u(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def _b64u_decode(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def _vapid_keys():
    """Trả (private_key, public_key_b64url). Tự sinh + lưu DB lần đầu."""
    global _vapid_cache
    if _vapid_cache:
        return _vapid_cache
    _ensure_tables()
    row = fetchone("SELECT v FROM push_meta WHERE k = 'vapid_private'")
    if row and row.get("v"):
        priv = ec.derive_private_key(
            int.from_bytes(_b64u_decode(row["v"]), "big"), ec.SECP256R1()
        )
    else:
        priv = ec.generate_private_key(ec.SECP256R1())
        scalar = priv.private_numbers().private_value.to_bytes(32, "big")
        execute(
            "INSERT INTO push_meta (k, v) VALUES ('vapid_private', :v) "
            "ON CONFLICT (k) DO NOTHING",
            {"v": _b64u(scalar)},
        )
        # Đọc lại: nếu có tiến trình khác sinh trước thì dùng khoá của DB.
        row = fetchone("SELECT v FROM push_meta WHERE k = 'vapid_private'")
        if row and row.get("v"):
            priv = ec.derive_private_key(
                int.from_bytes(_b64u_decode(row["v"]), "big"), ec.SECP256R1()
            )
    pub_bytes = priv.public_key().public_bytes(
        serialization.Encoding.X962,
        serialization.PublicFormat.UncompressedPoint,
    )
    _vapid_cache = (priv, _b64u(pub_bytes))
    return _vapid_cache


def get_vapid_public_key() -> str:
    return _vapid_keys()[1]


# ---------------------------------------------------------------------------
# Đăng ký / huỷ đăng ký
# ---------------------------------------------------------------------------

def save_subscription(user_code: str, kind: str, endpoint: str,
                      p256dh: str = None, auth: str = None,
                      user_agent: str = None):
    _ensure_tables()
    execute(
        """
        INSERT INTO push_subscriptions (user_code, kind, endpoint, p256dh, auth, user_agent, updated_at)
        VALUES (:u, :k, :e, :p, :a, :ua, CURRENT_TIMESTAMP)
        ON CONFLICT (endpoint) DO UPDATE SET
            user_code = EXCLUDED.user_code, kind = EXCLUDED.kind,
            p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth,
            user_agent = EXCLUDED.user_agent, updated_at = CURRENT_TIMESTAMP
        """,
        {"u": user_code, "k": kind, "e": endpoint, "p": p256dh,
         "a": auth, "ua": (user_agent or "")[:300]},
    )


def delete_subscription(endpoint: str):
    try:
        execute("DELETE FROM push_subscriptions WHERE endpoint = :e", {"e": endpoint})
    except Exception:
        log.exception("push: delete subscription failed")


# ---------------------------------------------------------------------------
# Web Push — RFC 8291 (aes128gcm) + VAPID (RFC 8292)
# ---------------------------------------------------------------------------

def _hkdf_expand(salt: bytes, ikm: bytes, info: bytes, length: int) -> bytes:
    return HKDF(algorithm=hashes.SHA256(), length=length, salt=salt, info=info).derive(ikm)


def _send_webpush(sub: dict, payload: bytes, ttl: int = 86400, detail: dict = None, topic: str = None) -> bool:
    """Gửi 1 Web Push. True = xong (kể cả lỗi tạm thời); False = endpoint chết, cần xoá."""
    endpoint = sub["endpoint"]
    ua_pub = _b64u_decode(sub["p256dh"])
    auth_secret = _b64u_decode(sub["auth"])

    ua_key = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), ua_pub)
    server_priv = ec.generate_private_key(ec.SECP256R1())
    server_pub = server_priv.public_key().public_bytes(
        serialization.Encoding.X962,
        serialization.PublicFormat.UncompressedPoint,
    )
    ecdh_secret = server_priv.exchange(ec.ECDH(), ua_key)

    key_info = b"WebPush: info\x00" + ua_pub + server_pub
    ikm = _hkdf_expand(auth_secret, ecdh_secret, key_info, 32)
    salt = os.urandom(16)
    cek = _hkdf_expand(salt, ikm, b"Content-Encoding: aes128gcm\x00", 16)
    nonce = _hkdf_expand(salt, ikm, b"Content-Encoding: nonce\x00", 12)
    ciphertext = AESGCM(cek).encrypt(nonce, payload + b"\x02", None)
    body = salt + (4096).to_bytes(4, "big") + bytes([len(server_pub)]) + server_pub + ciphertext

    priv, vapid_pub = _vapid_keys()
    aud = "{0.scheme}://{0.netloc}".format(urlparse(endpoint))
    header = _b64u(json.dumps({"typ": "JWT", "alg": "ES256"}, separators=(",", ":")).encode())
    claims = _b64u(json.dumps(
        {"aud": aud, "exp": int(time.time()) + 12 * 3600,
         "sub": "mailto:admin@risingdragon.vn"},
        separators=(",", ":")).encode())
    signing_input = f"{header}.{claims}".encode()
    der_sig = priv.sign(signing_input, ec.ECDSA(hashes.SHA256()))
    from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature
    r, s = decode_dss_signature(der_sig)
    jwt = signing_input.decode() + "." + _b64u(r.to_bytes(32, "big") + s.to_bytes(32, "big"))

    try:
        resp = httpx.post(
            endpoint,
            content=body,
            headers={
                "Authorization": f"vapid t={jwt}, k={vapid_pub}",
                "Content-Encoding": "aes128gcm",
                "Content-Type": "application/octet-stream",
                "TTL": str(max(0, int(ttl))),
                "Urgency": "high",
                **({"Topic": topic} if topic else {}),
            },
            timeout=10,
        )
    except Exception as exc:
        log.exception("push: webpush request failed")
        if detail is not None: detail.update(ok=False, error=type(exc).__name__)
        return True
    if detail is not None: detail.update(ok=resp.status_code < 400, status_code=resp.status_code)
    if resp.status_code in (404, 410):
        return False
    if resp.status_code >= 400:
        log.warning("push: webpush %s -> %s", endpoint[:60], resp.status_code)
    return True


# ---------------------------------------------------------------------------
# FCM HTTP v1 (APK Android) — cần service account trong push_meta
# ---------------------------------------------------------------------------

_fcm_token_cache = {"token": None, "exp": 0, "project": None}


def _fcm_service_account():
    _ensure_tables()
    row = fetchone("SELECT v FROM push_meta WHERE k = 'fcm_service_account'")
    if row and row.get("v"):
        try:
            return json.loads(row["v"])
        except Exception:
            log.exception("push: fcm_service_account JSON invalid")
    return None


def _send_fcm(sub: dict, title: str, body: str, url: str, data: dict = None, ttl: int = None, detail: dict = None) -> bool:
    """True = xong; False = token chết, cần xoá. Chưa cấu hình FCM -> True (bỏ qua)."""
    sa = _fcm_service_account()
    if not sa:
        if detail is not None: detail.update(ok=False, error="fcm_not_configured")
        return True
    try:
        now = time.time()
        if not _fcm_token_cache["token"] or _fcm_token_cache["exp"] < now + 60:
            from google.oauth2.service_account import Credentials
            from google.auth.transport.requests import Request
            creds = Credentials.from_service_account_info(
                sa, scopes=["https://www.googleapis.com/auth/firebase.messaging"]
            )
            creds.refresh(Request())
            _fcm_token_cache["token"] = creds.token
            _fcm_token_cache["exp"] = creds.expiry.timestamp() if creds.expiry else now + 3000
            _fcm_token_cache["project"] = sa.get("project_id")
        token = _fcm_token_cache["token"]
        project = _fcm_token_cache["project"]
        is_call = (data or {}).get("type") == "incoming_call"
        is_silent = is_call or (data or {}).get("type") in ("device_probe", "call_cancel")
        data_payload = {
            "url": url or "/",
            "title": title,
            "body": body,
            **{str(k): str(v) for k, v in (data or {}).items()},
        }
        if is_silent:
            # DATA-ONLY ưu tiên HIGH (logic đã ổn của IncomingCallMessagingService):
            # tuyệt đối không kèm notification payload. Android xử lý
            # notification+data khi app nền/ngủ bằng cách đưa thẳng vào khay
            # thông báo và KHÔNG gọi onMessageReceived, nên service native
            # không dựng được fullScreenIntent Nghe/Từ chối. Data-only mới
            # vào service để bật màn hình cuộc gọi; title/body nằm trong data.
            message = {
                "token": sub["endpoint"],
                "data": data_payload,
                "android": {
                    "priority": "HIGH",
                    "direct_boot_ok": True,
                    "collapse_key": f"{(data or {}).get('type', 'silent')}_{(data or {}).get('call_id') or (data or {}).get('probe_id', '')}",
                    **({"ttl": f"{max(0, int(ttl))}s"} if ttl is not None else {}),
                },
            }
        else:
            message = {
                "token": sub["endpoint"],
                "notification": {"title": title, "body": body},
                "data": data_payload,
                "android": {
                    "priority": "HIGH",
                    **({"ttl": f"{max(0, int(ttl))}s"} if ttl is not None else {}),
                    "notification": {"channel_id": "gf_alerts", "sound": "default"},
                },
            }
        resp = httpx.post(
            f"https://fcm.googleapis.com/v1/projects/{project}/messages:send",
            json={"message": message},
            headers={"Authorization": f"Bearer {token}"},
            timeout=10,
        )
        if detail is not None: detail.update(ok=resp.status_code < 400, status_code=resp.status_code)
        if (resp.status_code == 404 and "UNREGISTERED" in resp.text) or (resp.status_code == 400 and "INVALID_ARGUMENT" in resp.text and ("registration" in resp.text.lower() or "token" in resp.text.lower())) or (resp.status_code == 403 and "SENDER_ID_MISMATCH" in resp.text):
            logging.getLogger("chat.call").info("FCM_UNREGISTERED user=%s call_id=%s", sub.get("user_code"), (data or {}).get("call_id"))
            return False
        if resp.status_code >= 400:
            log.warning("push: fcm -> %s %s", resp.status_code, resp.text[:200])
            if is_call:
                logging.getLogger("chat.call").info("FCM_ERR user=%s call_id=%s status=%s body=%s", sub.get("user_code"), (data or {}).get("call_id"), resp.status_code, resp.text[:160])
        elif is_call:
            # Bằng chứng FCM đã nhận (không log token).
            logging.getLogger("chat.call").info("FCM_OK user=%s call_id=%s attempt=%s", sub.get("user_code"), (data or {}).get("call_id"), (data or {}).get("attempt"))
            log.info("push: fcm incoming_call accepted user=%s call_id=%s resp=%s",
                     sub.get("user_code"), (data or {}).get("call_id"), resp.text[:120])
    except Exception as exc:
        log.exception("push: fcm send failed")
        if detail is not None: detail.update(ok=False, error=type(exc).__name__)
    return True


# ---------------------------------------------------------------------------
# Hàm gửi chính — gọi từ các luồng nghiệp vụ
# ---------------------------------------------------------------------------

def _deliver(user_code: str, title: str, body: str, url: str, data: dict = None, ttl: int = None, request_id: str = None):
    set_request_id(request_id)
    try:
        _ensure_tables()
        subs = fetchall(
            "SELECT * FROM push_subscriptions WHERE user_code = :u",
            {"u": user_code},
        )
        if not subs:
            return
        payload = json.dumps(
            {"title": title, "body": body, "url": url or "/", **(data or {})},
            ensure_ascii=False,
        ).encode()
        # Cuộc gọi: FCM native gửi TRƯỚC Web Push. Trước đây 5 endpoint web
        # cũ của admin chạy tuần tự làm FCM chậm ~2,5s mỗi lượt nhắc
        # (log 20/12 19:20: offer 19:20:42, FCM_OK 19:20:45).
        if (data or {}).get("type") in ("incoming_call", "call_cancel"):
            subs = sorted(subs, key=lambda x: 0 if x.get("kind") == "fcm" else 1)
        for sub in subs:
            alive = True
            detail = {}
            if sub["kind"] == "web":
                topic = None
                if (data or {}).get("type") == "incoming_call":
                    topic = "gfcall" + hashlib.sha256(str(data.get("call_id") or "").encode()).hexdigest()[:16]
                alive = _send_webpush(sub, payload, ttl=ttl if ttl is not None else 86400,
                                      detail=detail, topic=topic)
                if (data or {}).get("type") in ("incoming_call", "call_cancel"):
                    logging.getLogger("chat.call").info(
                        "CALL_WEBPUSH user=%s call_id=%s type=%s attempt=%s status=%s ok=%s",
                        user_code, (data or {}).get("call_id"), (data or {}).get("type"),
                        (data or {}).get("attempt"), detail.get("status_code"), detail.get("ok"))
            elif sub["kind"] == "fcm":
                alive = _send_fcm(sub, title, body, url, data=data, ttl=ttl, detail=detail)
            log.info("PUSH user=%s kind=%s ok=%s", user_code, sub.get("kind"), bool(alive))
            if not alive:
                delete_subscription(sub["endpoint"])
    except Exception:
        log.exception("push: deliver failed")


def notify_user(user_code: str, title: str, body: str, url: str = "/",
                data: dict = None, ttl: int = None):
    """Bắn push cho 1 user ở thread nền — không chặn luồng chính, không ném lỗi.
    data/ttl dùng cho cuộc gọi đến: push chỉ sống trong lúc còn đổ chuông."""
    if not user_code:
        return
    threading.Thread(
        target=_deliver,
        args=(user_code, title, body, url, data, ttl, get_request_id()),
        daemon=True,
    ).start()


def has_push_subscription(user_code: str) -> bool:
    """User có thiết bị nào đã đăng ký nhận đẩy không (APK FCM / PWA Web Push)."""
    if not user_code:
        return False
    try:
        _ensure_tables()
        row = fetchone(
            "SELECT COUNT(*) AS n FROM push_subscriptions WHERE user_code = :u",
            {"u": user_code},
        )
        return bool(row and int(row.get("n") or 0) > 0)
    except Exception:
        log.exception("push: has_push_subscription failed")
        return False


def _probe_counts(subs):
    out = {}
    for kind in ("fcm", "web"):
        rows = [x for x in subs if x.get("kind") == kind]
        out[kind] = {"devices": len(rows), "users": len({x.get("user_code") for x in rows})}
    out["devices"] = len(subs)
    out["users"] = len({x.get("user_code") for x in subs})
    return out

def probe_status():
    _ensure_tables()
    subs = fetchall("SELECT user_code, kind FROM push_subscriptions WHERE endpoint IS NOT NULL AND endpoint <> ''")
    row = fetchone("SELECT v FROM push_meta WHERE k = 'device_probe_last'")
    last = None
    if row and row.get("v"):
        try: last = json.loads(row["v"])
        except Exception: last = None
    seen = {"users": 0, "devices": 0, "today_users": 0}
    try:
        row = fetchone(
            "SELECT COUNT(*) AS devices, COUNT(DISTINCT user_code) AS users, "
            "COUNT(DISTINCT user_code) FILTER (WHERE last_seen >= "
            "((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date::timestamp - interval '7 hours')) AS today_users "
            "FROM user_devices"
        ) or {}
        seen = {"users": int(row.get("users") or 0), "devices": int(row.get("devices") or 0),
                "today_users": int(row.get("today_users") or 0)}
    except Exception:
        pass
    return {"registered": _probe_counts(subs), "seen": seen, "last": last}

def save_probe_result(result):
    _ensure_tables()
    execute("INSERT INTO push_meta (k, v) VALUES ('device_probe_last', :v) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v",
            {"v": json.dumps(result, ensure_ascii=False)})
    return result

def probe_all(requested_by="admin"):
    """Gui tin hieu silent toi moi dang ky push-ready; user khong thay noi dung."""
    import uuid
    from concurrent.futures import ThreadPoolExecutor
    from datetime import datetime, timezone
    _ensure_tables()
    subs = fetchall("SELECT * FROM push_subscriptions WHERE endpoint IS NOT NULL AND endpoint <> '' ORDER BY kind, user_code")
    probe_id = uuid.uuid4().hex[:16]
    started = time.time()
    payload = json.dumps({"type": "device_probe", "silent": True, "probe_id": probe_id}, ensure_ascii=False).encode()
    def one(sub):
        detail = {"user_code": sub.get("user_code"), "kind": sub.get("kind"), "ok": False}
        try:
            if sub.get("kind") == "web":
                alive = _send_webpush(sub, payload, ttl=60, detail=detail)
            elif sub.get("kind") == "fcm":
                alive = _send_fcm(sub, "", "", "/", data={"type": "device_probe", "silent": "1", "probe_id": probe_id}, ttl=60, detail=detail)
            else:
                alive = True; detail["error"] = "unknown_kind"
            detail["dead"] = not alive
            if not alive: delete_subscription(sub["endpoint"])
        except Exception as exc:
            detail.update(ok=False, error=type(exc).__name__, dead=False)
        log.info("DEVICE_PROBE probe_id=%s user=%s kind=%s ok=%s status=%s error=%s", probe_id, detail["user_code"], detail["kind"], detail["ok"], detail.get("status_code"), detail.get("error"))
        return detail
    with ThreadPoolExecutor(max_workers=10) as pool:
        details = list(pool.map(one, subs)) if subs else []
    result = {"probe_id": probe_id, "requested_by": requested_by,
              "at": datetime.fromtimestamp(started, tz=timezone.utc).isoformat().replace("+00:00", "Z"),
              "duration_ms": round((time.time() - started) * 1000),
              "registered": _probe_counts(subs), "details": details}
    for kind in ("fcm", "web"):
        rows = [x for x in details if x["kind"] == kind]
        result[kind] = {"devices": len(rows), "users": len({x["user_code"] for x in rows}),
                        "success": sum(1 for x in rows if x["ok"]), "failed": sum(1 for x in rows if not x["ok"]),
                        "success_users": len({x["user_code"] for x in rows if x["ok"]}),
                        "failed_users": len({x["user_code"] for x in rows if not x["ok"]})}
    result["success"] = sum(1 for x in details if x["ok"])
    result["failed"] = sum(1 for x in details if not x["ok"])
    result["success_users"] = len({x["user_code"] for x in details if x["ok"]})
    result["failed_users"] = len({x["user_code"] for x in details if not x["ok"]})
    return save_probe_result(result)
