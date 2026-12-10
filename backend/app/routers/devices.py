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
    _ready = True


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
    key = f"{user_code}|{device_id}"
    execute(
        """
        INSERT INTO user_devices (user_code, device_key, platform, manufacturer,
                                  model, device_name, os_version, app_version,
                                  user_agent, last_seen)
        VALUES (:u, :k, :p, :mf, :m, :n, :os, :av, :ua, CURRENT_TIMESTAMP)
        ON CONFLICT (device_key) DO UPDATE SET
            platform = EXCLUDED.platform,
            manufacturer = EXCLUDED.manufacturer,
            model = EXCLUDED.model,
            device_name = EXCLUDED.device_name,
            os_version = EXCLUDED.os_version,
            app_version = EXCLUDED.app_version,
            user_agent = EXCLUDED.user_agent,
            last_seen = CURRENT_TIMESTAMP
        """,
        {
            "u": user_code, "k": key,
            "p": (data.get("platform") or "")[:16],
            "mf": (data.get("manufacturer") or "")[:64],
            "m": (data.get("model") or "")[:128],
            "n": (data.get("name") or "")[:128],
            "os": (data.get("os_version") or "")[:64],
            "av": (data.get("app_version") or "")[:32],
            "ua": (user_agent or "")[:300],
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
        SELECT d.user_code, e.full_name, e.department,
               d.platform, d.manufacturer, d.model, d.device_name,
               d.os_version, d.app_version,
               to_char(d.first_seen AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Ho_Chi_Minh', 'DD/MM/YYYY HH24:MI') AS first_seen,
               to_char(d.last_seen AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Ho_Chi_Minh', 'DD/MM/YYYY HH24:MI') AS last_seen
        FROM user_devices d
        LEFT JOIN employees e ON e.employee_code = d.user_code
        ORDER BY d.last_seen DESC
        LIMIT 1000
        """
    )
    q = (q or "").strip().lower()
    if q:
        rows = [r for r in rows if q in " ".join(
            str(r.get(k) or "") for k in
            ("user_code", "full_name", "department", "manufacturer", "model", "device_name")
        ).lower()]
    return {"data": rows, "total": len(rows)}
