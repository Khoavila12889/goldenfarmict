# -*- coding: utf-8 -*-
"""Cấp trust token thiết bị cho chế độ vệ tinh GPS + Lương.

Khi app còn tới được mạng nội bộ (noibo), app gọi POST /api/satellite/trust
kèm phiên đăng nhập; server cấp một trust token ngẫu nhiên, chỉ lưu SHA-256
hash trong bảng satellite_trust_tokens (một token hiệu lực cho mỗi nhân
viên — thiết bị cấp sau thay thiết bị trước, khớp schema vệ tinh chỉ giữ
một trust_hash/nhân viên). App nhớ token thô trên máy (localStorage).

Đồng bộ snapshot on-prem -> vệ tinh (gf-satellite trên VPS mail) đọc
employee_code + token_hash từ bảng này để đưa vào employees.trust_hash;
vệ tinh so sha256(trust_token) với hash đó cho /api/check và /api/salary.

App gửi kèm current_trust_hash (hash của token đang giữ) để server biết
token trên máy còn khớp: khớp thì giữ nguyên (không xoay token mỗi lần mở
app, tránh làm mất hiệu lực snapshot đã đồng bộ), lệch/thiếu mới cấp mới.
"""

from __future__ import annotations

import hashlib
import hmac
import secrets
from typing import Optional

from fastapi import APIRouter, Header
from pydantic import BaseModel

from ..core.auth import verify_session
from ..core.db import execute, fetchone

router = APIRouter(prefix="/api/satellite", tags=["satellite"])

_tables_ready = False


def ensure_satellite_tables() -> None:
    global _tables_ready
    if _tables_ready:
        return
    execute(
        """
        CREATE TABLE IF NOT EXISTS satellite_trust_tokens (
            employee_code VARCHAR PRIMARY KEY,
            token_hash    TEXT        NOT NULL,
            device_info   TEXT        NOT NULL DEFAULT '',
            created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
            updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
        )
        """
    )
    _tables_ready = True


class TrustRequest(BaseModel):
    current_trust_hash: Optional[str] = None
    device_label: Optional[str] = None


@router.post("/trust")
def issue_satellite_trust(
    payload: TrustRequest,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    user = verify_session(x_user_code, x_user_role, x_user_dept, x_user_token)
    code = user["user_code"]
    ensure_satellite_tables()

    row = fetchone(
        "SELECT token_hash FROM satellite_trust_tokens WHERE employee_code = :code",
        {"code": code},
    )
    current = (payload.current_trust_hash or "").strip().lower()
    if row and current and hmac.compare_digest(current, row["token_hash"]):
        execute(
            "UPDATE satellite_trust_tokens SET updated_at = now() "
            "WHERE employee_code = :code",
            {"code": code},
        )
        return {
            "ok": True,
            "unchanged": True,
            "employee_code": code,
            "full_name": user.get("full_name") or code,
        }

    raw = secrets.token_urlsafe(32)
    trust_hash = hashlib.sha256(raw.encode()).hexdigest()
    execute(
        """
        INSERT INTO satellite_trust_tokens
            (employee_code, token_hash, device_info, created_at, updated_at)
        VALUES (:code, :hash, :label, now(), now())
        ON CONFLICT (employee_code) DO UPDATE SET
            token_hash = EXCLUDED.token_hash,
            device_info = EXCLUDED.device_info,
            updated_at = now()
        """,
        {
            "code": code,
            "hash": trust_hash,
            "label": (payload.device_label or "")[:120],
        },
    )
    return {
        "ok": True,
        "unchanged": False,
        "trust_token": raw,
        "employee_code": code,
        "full_name": user.get("full_name") or code,
    }
