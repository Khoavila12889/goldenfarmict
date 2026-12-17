# -*- coding: utf-8 -*-
"""
Firebase Cloud Firestore REST v1 client cho GoldenFarm ICT (thay thế PocketBase
cho module Chấm công GPS).

Dùng chung Service Account Firebase đã cấu hình trong bảng `push_meta`
(key `fcm_service_account`, project `goldenfarmict`), hoặc biến môi trường
`FIREBASE_SERVICE_ACCOUNT_JSON` / `GOOGLE_APPLICATION_CREDENTIALS`.
Không cần thêm thư viện ngoài: tận dụng `google-auth` và `httpx` có sẵn.

Collections trên Firestore (ánh xạ từ schema chamconggps):
- `gps_attendance/{id}`        : phiên chấm công GPS (checkIn, checkOut, coords, office, note)
- `gps_offices/{id}`           : văn phòng / địa điểm chuẩn (đồng bộ từ attendance_locations)
- `gps_user_offices/{empCode}` : phân công nhân viên <-> danh sách officeId
- `gps_pings/{id}`             : log tọa độ định kỳ 15 phút
- `gps_notifications/{id}`     : thông báo hệ thống (all / role / user / department)
"""

from __future__ import annotations

import json
import logging
import os
import threading
import time
from datetime import datetime, timezone
from typing import Any, Callable, Optional

import httpx

from .db import fetchone

log = logging.getLogger("firebase_store")

_FIRESTORE_SCOPE = "https://www.googleapis.com/auth/datastore"
_FIRESTORE_BASE = "https://firestore.googleapis.com/v1"

_token_lock = threading.Lock()
_token_cache: dict[str, Any] = {
    "token": None,
    "exp": 0.0,
    "project_id": None,
}


def _load_service_account() -> Optional[dict]:
    """Đọc Firebase service account từ push_meta (DB) hoặc biến môi trường."""
    env_json = os.environ.get("FIREBASE_SERVICE_ACCOUNT_JSON", "").strip()
    if env_json:
        try:
            return json.loads(env_json)
        except Exception:
            log.warning("firebase_store: FIREBASE_SERVICE_ACCOUNT_JSON invalid")

    env_path = os.environ.get("GOOGLE_APPLICATION_CREDENTIALS", "").strip()
    if env_path and os.path.isfile(env_path):
        try:
            with open(env_path, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            log.warning("firebase_store: cannot read GOOGLE_APPLICATION_CREDENTIALS")

    try:
        row = fetchone("SELECT v FROM push_meta WHERE k = 'fcm_service_account'")
        if row and row.get("v"):
            return json.loads(row["v"])
    except Exception:
        log.debug("firebase_store: push_meta query failed", exc_info=True)
    return None


def _get_auth() -> tuple[Optional[str], Optional[str]]:
    """Trả (access_token, project_id) hoặc (None, None) nếu chưa cấu hình."""
    now = time.time()
    with _token_lock:
        if _token_cache["token"] and _token_cache["exp"] > now + 60:
            return _token_cache["token"], _token_cache["project_id"]

    sa = _load_service_account()
    if not sa or not sa.get("project_id"):
        return None, None

    try:
        from google.auth.transport.requests import Request
        from google.oauth2.service_account import Credentials

        creds = Credentials.from_service_account_info(sa, scopes=[_FIRESTORE_SCOPE])
        creds.refresh(Request())
        exp = creds.expiry.timestamp() if creds.expiry else (now + 3000)
        with _token_lock:
            _token_cache["token"] = creds.token
            _token_cache["exp"] = exp
            _token_cache["project_id"] = sa["project_id"]
        return creds.token, sa["project_id"]
    except Exception as exc:
        log.warning("firebase_store: failed to obtain OAuth2 token: %s", exc)
        return None, sa.get("project_id")


def is_configured() -> bool:
    sa = _load_service_account()
    return bool(sa and sa.get("project_id"))


# ---------------------------------------------------------------------------
# Firestore Value encoding / decoding
# ---------------------------------------------------------------------------

def _to_fs_value(val: Any) -> dict:
    if val is None:
        return {"nullValue": None}
    if isinstance(val, bool):
        return {"booleanValue": val}
    if isinstance(val, int):
        return {"integerValue": str(val)}
    if isinstance(val, float):
        return {"doubleValue": val}
    if isinstance(val, datetime):
        dt = val if val.tzinfo else val.replace(tzinfo=timezone.utc)
        iso = dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ")
        return {"timestampValue": iso}
    if isinstance(val, str):
        return {"stringValue": val}
    if isinstance(val, (list, tuple)):
        return {"arrayValue": {"values": [_to_fs_value(item) for item in val]}}
    if isinstance(val, dict):
        return {
            "mapValue": {
                "fields": {str(k): _to_fs_value(v) for k, v in val.items()}
            }
        }
    return {"stringValue": str(val)}


def _to_fs_document(data: dict) -> dict:
    return {"fields": {str(k): _to_fs_value(v) for k, v in data.items()}}


def _from_fs_value(val: dict) -> Any:
    if "nullValue" in val:
        return None
    if "booleanValue" in val:
        return bool(val["booleanValue"])
    if "integerValue" in val:
        return int(val["integerValue"])
    if "doubleValue" in val:
        return float(val["doubleValue"])
    if "timestampValue" in val:
        return val["timestampValue"]
    if "stringValue" in val:
        return val["stringValue"]
    if "arrayValue" in val:
        return [_from_fs_value(v) for v in val["arrayValue"].get("values", [])]
    if "mapValue" in val:
        return {
            k: _from_fs_value(v)
            for k, v in val["mapValue"].get("fields", {}).items()
        }
    return None


def _from_fs_document(doc: dict) -> dict:
    out = {k: _from_fs_value(v) for k, v in doc.get("fields", {}).items()}
    name = doc.get("name", "")
    if name:
        out["_docId"] = name.rsplit("/", 1)[-1]
    return out


# ---------------------------------------------------------------------------
# Public CRUD helpers
# ---------------------------------------------------------------------------

def _doc_url(project_id: str, collection: str, doc_id: str) -> str:
    return f"{_FIRESTORE_BASE}/projects/{project_id}/databases/(default)/documents/{collection}/{doc_id}"


def _collection_url(project_id: str, collection: str) -> str:
    return f"{_FIRESTORE_BASE}/projects/{project_id}/databases/(default)/documents/{collection}"


def upsert_doc(collection: str, doc_id: str, data: dict, timeout: float = 8.0) -> bool:
    """Tạo hoặc cập nhật document trên Firestore. Trả True nếu thành công."""
    token, project_id = _get_auth()
    if not token or not project_id:
        return False
    url = _doc_url(project_id, collection, str(doc_id))
    body = _to_fs_document(data)
    try:
        resp = httpx.patch(
            url,
            json=body,
            headers={"Authorization": f"Bearer {token}"},
            timeout=timeout,
        )
        if resp.status_code in (200, 201):
            return True
        log.warning(
            "firebase_store: upsert %s/%s -> HTTP %s: %s",
            collection, doc_id, resp.status_code, resp.text[:250],
        )
        return False
    except Exception as exc:
        log.warning("firebase_store: upsert %s/%s failed: %s", collection, doc_id, exc)
        return False


def delete_doc(collection: str, doc_id: str, timeout: float = 8.0) -> bool:
    token, project_id = _get_auth()
    if not token or not project_id:
        return False
    url = _doc_url(project_id, collection, str(doc_id))
    try:
        resp = httpx.delete(
            url,
            headers={"Authorization": f"Bearer {token}"},
            timeout=timeout,
        )
        if resp.status_code in (200, 204, 404):
            return True
        log.warning(
            "firebase_store: delete %s/%s -> HTTP %s",
            collection, doc_id, resp.status_code,
        )
        return False
    except Exception as exc:
        log.warning("firebase_store: delete %s/%s failed: %s", collection, doc_id, exc)
        return False


def list_docs(collection: str, page_size: int = 100, timeout: float = 10.0) -> list[dict]:
    token, project_id = _get_auth()
    if not token or not project_id:
        return []
    url = _collection_url(project_id, collection)
    try:
        resp = httpx.get(
            url,
            params={"pageSize": min(max(page_size, 1), 300)},
            headers={"Authorization": f"Bearer {token}"},
            timeout=timeout,
        )
        if resp.status_code == 200:
            docs = resp.json().get("documents", [])
            return [_from_fs_document(d) for d in docs]
        log.warning(
            "firebase_store: list %s -> HTTP %s: %s",
            collection, resp.status_code, resp.text[:200],
        )
        return []
    except Exception as exc:
        log.warning("firebase_store: list %s failed: %s", collection, exc)
        return []


def upsert_doc_async(
    collection: str,
    doc_id: str,
    data: dict,
    on_done: Optional[Callable[[bool], None]] = None,
) -> None:
    """Đẩy document lên Firestore ở thread nền để không làm chậm API check-in."""
    def _worker():
        ok = upsert_doc(collection, doc_id, data)
        if on_done:
            try:
                on_done(ok)
            except Exception:
                log.debug("firebase_store: on_done callback failed", exc_info=True)

    threading.Thread(target=_worker, daemon=True).start()


def delete_doc_async(collection: str, doc_id: str) -> None:
    threading.Thread(
        target=lambda: delete_doc(collection, doc_id),
        daemon=True,
    ).start()


def _setup_fields(project_id: Optional[str]) -> dict:
    project = project_id or "goldenfarmict"
    return {
        "setup_required": True,
        "setup": {
            "api_url": f"https://console.cloud.google.com/apis/library/firestore.googleapis.com?project={project}",
            "console_url": f"https://console.firebase.google.com/project/{project}/firestore",
            "database_id": "(default)",
            "location_id": "asia-southeast1",
            "location_label": "Singapore (asia-southeast1)",
        },
    }


def get_status() -> dict:
    """Kiểm tra trạng thái cấu hình và kết nối Cloud Firestore."""
    sa = _load_service_account()
    if not sa:
        return {
            "configured": False,
            "project_id": None,
            "firestore_reachable": False,
            "error_code": "not_configured",
            "error": "Chưa cấu hình Firebase Service Account cho GoldenFarmICT.",
        }

    project_id = sa.get("project_id")
    token, _ = _get_auth()
    if not token:
        return {
            "configured": True,
            "project_id": project_id,
            "firestore_reachable": False,
            "error_code": "auth_failed",
            "error": "Không xác thực được Firebase Service Account. Kiểm tra lại cấu hình Service Account.",
        }

    try:
        url = _collection_url(project_id, "gps_offices")
        resp = httpx.get(
            url,
            params={"pageSize": 1},
            headers={"Authorization": f"Bearer {token}"},
            timeout=6.0,
        )
        if resp.status_code == 200:
            return {
                "configured": True,
                "project_id": project_id,
                "firestore_reachable": True,
                "setup_required": False,
                "error_code": None,
                "error": None,
            }

        raw_error = resp.text or ""
        if resp.status_code == 403 and (
            "SERVICE_DISABLED" in raw_error
            or "Cloud Firestore API has not been used" in raw_error
            or "firestore.googleapis.com" in raw_error
        ):
            return {
                "configured": True,
                "project_id": project_id,
                "firestore_reachable": False,
                "error_code": "api_disabled",
                "error": "Cloud Firestore API chưa được bật cho project này. Service Account hiện tại không có quyền tự bật API hoặc tạo database.",
                **_setup_fields(project_id),
            }
        if resp.status_code == 404:
            return {
                "configured": True,
                "project_id": project_id,
                "firestore_reachable": False,
                "error_code": "database_not_found",
                "error": "Chưa có Firestore database (default) trong project này.",
                **_setup_fields(project_id),
            }
        if resp.status_code in (401, 403):
            return {
                "configured": True,
                "project_id": project_id,
                "firestore_reachable": False,
                "error_code": "permission_denied",
                "error": "Firebase Service Account chưa có quyền đọc/ghi Firestore. Kiểm tra IAM của project.",
                **_setup_fields(project_id),
            }
        log.warning("firebase_store: status HTTP %s: %s", resp.status_code, raw_error[:250])
        return {
            "configured": True,
            "project_id": project_id,
            "firestore_reachable": False,
            "error_code": "firestore_unavailable",
            "error": "Chưa kết nối được Firestore. Thử kiểm tra lại sau ít phút.",
        }
    except Exception as exc:
        log.warning("firebase_store: status check failed: %s", exc)
        return {
            "configured": True,
            "project_id": project_id,
            "firestore_reachable": False,
            "error_code": "network_error",
            "error": "Chưa kết nối được Firestore. Kiểm tra mạng rồi thử lại.",
        }
