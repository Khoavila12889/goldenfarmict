# -*- coding: utf-8 -*-
"""Module Chấm công GPS (tích hợp cơ chế chamconggps + đồng bộ Firebase Firestore).

Thay thế PocketBase bằng kiến trúc Hybrid:
- PostgreSQL: lưu trữ chuẩn, tích hợp thẳng vào module /attendance (xuất Excel chung
  với Zalo & WhatsApp) và dùng chung tài khoản/phân quyền GoldenFarm ICT.
- Firebase Cloud Firestore: đồng bộ real-time các collection `gps_attendance`,
  `gps_offices`, `gps_user_offices`, `gps_pings`, `gps_notifications`.
- Firebase Cloud Messaging (FCM) + Web Push: bắn thông báo đẩy tức thời khi admin
  tạo thông báo mới hoặc khi tự động check-in/check-out qua geofencing.
"""

from __future__ import annotations

import csv
import io
import logging
import math
from datetime import datetime, timezone
from typing import List, Optional
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request
from fastapi.responses import Response
from pydantic import BaseModel, Field

from ..core import firebase_store
from ..core.auth import verify_session
from ..core.db import execute, fetchall, fetchall_commit, fetchone, fetchone_commit
from ..core.push import notify_user
from .auth import _get_effective_permissions

log = logging.getLogger("gps_attendance")

# Chấm công GPS của nhân viên chỉ APK Android / PWA iOS (chốt 2026-12-16).
# Frontend gửi tín hiệu nền tảng qua header này; web thường/thiếu header bị
# từ chối 403 ở endpoint chấm công/state/ping/thông báo của nhân viên.
# Endpoint quản trị GPS/Firebase được miễn khóa nền tảng để admin hoặc người
# có quyền sửa module attendance quản lý trên web desktop; các endpoint đó
# vẫn bắt buộc session hợp lệ và _require_admin_or_edit().
# Giới hạn: header phía client có thể bị giả mạo bởi người dùng kỹ thuật,
# nên đây là lớp chặn web thường, không thay thế xác thực phiên/quyền.
GPS_ALLOWED_PLATFORMS = {"apk-android", "ios-pwa"}
GPS_ADMIN_PATH_PREFIXES = (
    "/api/gps-attendance/admin/",
    "/api/gps-attendance/firebase/",
)


def _require_gps_platform(
    request: Request,
    x_gf_client_platform: Optional[str] = Header(None, alias="X-GF-Client-Platform"),
) -> None:
    if request.url.path.startswith(GPS_ADMIN_PATH_PREFIXES):
        return
    if (x_gf_client_platform or "").strip().lower() not in GPS_ALLOWED_PLATFORMS:
        raise HTTPException(
            403,
            "Chấm công GPS chỉ dùng trên APK GoldenFarm Android hoặc PWA iOS đã cài vào màn hình chính.",
        )


router = APIRouter(
    prefix="/api/gps-attendance",
    tags=["gps-attendance"],
    dependencies=[Depends(_require_gps_platform)],
)

VN_TZ = ZoneInfo("Asia/Ho_Chi_Minh")
VALID_LOCATION_TYPES = ("office", "outlet", "supermarket", "province")
VALID_NOTIF_TYPES = ("info", "warning", "urgent", "system")
VALID_TARGET_TYPES = ("all", "role", "user", "department")

_tables_ready = False


# ---------------------------------------------------------------------------
# Auto-create tables (idempotent)
# ---------------------------------------------------------------------------

def ensure_gps_tables() -> None:
    global _tables_ready
    if _tables_ready:
        return
    execute(
        """
        CREATE TABLE IF NOT EXISTS attendance_locations (
            id          BIGSERIAL PRIMARY KEY,
            name        TEXT             NOT NULL,
            address     TEXT             NOT NULL DEFAULT '',
            lat         DOUBLE PRECISION NOT NULL,
            lng         DOUBLE PRECISION NOT NULL,
            radius_m    INTEGER          NOT NULL DEFAULT 200,
            aliases     TEXT             NOT NULL DEFAULT '',
            updated_by  VARCHAR(32)      NOT NULL DEFAULT '',
            created_at  TIMESTAMPTZ      NOT NULL DEFAULT now(),
            updated_at  TIMESTAMPTZ      NOT NULL DEFAULT now()
        )
        """
    )
    execute(
        """
        CREATE TABLE IF NOT EXISTS gps_attendance (
            id                  BIGSERIAL PRIMARY KEY,
            employee_code       VARCHAR(32)      NOT NULL,
            employee_name       TEXT             NOT NULL DEFAULT '',
            department          TEXT             NOT NULL DEFAULT '',
            office_id           BIGINT           REFERENCES attendance_locations(id) ON DELETE SET NULL,
            office_name         TEXT             NOT NULL DEFAULT '',
            check_in            TIMESTAMPTZ      NOT NULL DEFAULT now(),
            check_out           TIMESTAMPTZ      NULL,
            status              VARCHAR(20)      NOT NULL DEFAULT 'present',
            location_type       VARCHAR(20)      NOT NULL DEFAULT 'office',
            worker_type         VARCHAR(20)      NOT NULL DEFAULT 'office',
            check_in_lat        DOUBLE PRECISION NULL,
            check_in_lng        DOUBLE PRECISION NULL,
            check_in_accuracy   DOUBLE PRECISION NULL,
            check_out_lat       DOUBLE PRECISION NULL,
            check_out_lng       DOUBLE PRECISION NULL,
            check_out_accuracy  DOUBLE PRECISION NULL,
            note                TEXT             NOT NULL DEFAULT '',
            is_auto             BOOLEAN          NOT NULL DEFAULT FALSE,
            firestore_synced    BOOLEAN          NOT NULL DEFAULT FALSE,
            created_at          TIMESTAMPTZ      NOT NULL DEFAULT now(),
            updated_at          TIMESTAMPTZ      NOT NULL DEFAULT now()
        )
        """
    )
    execute(
        "CREATE INDEX IF NOT EXISTS ix_gps_attendance_emp_checkin "
        "ON gps_attendance (employee_code, check_in DESC)"
    )
    execute(
        """
        CREATE TABLE IF NOT EXISTS gps_user_offices (
            employee_code       VARCHAR(32)      NOT NULL,
            location_id         BIGINT           NOT NULL REFERENCES attendance_locations(id) ON DELETE CASCADE,
            assigned_by         VARCHAR(32)      NOT NULL DEFAULT '',
            created_at          TIMESTAMPTZ      NOT NULL DEFAULT now(),
            PRIMARY KEY (employee_code, location_id)
        )
        """
    )
    execute(
        """
        CREATE TABLE IF NOT EXISTS gps_pings (
            id                  BIGSERIAL PRIMARY KEY,
            employee_code       VARCHAR(32)      NOT NULL,
            employee_name       TEXT             NOT NULL DEFAULT '',
            lat                 DOUBLE PRECISION NOT NULL,
            lng                 DOUBLE PRECISION NOT NULL,
            accuracy            DOUBLE PRECISION NULL,
            speed               DOUBLE PRECISION NULL,
            source              VARCHAR(24)      NOT NULL DEFAULT 'interval',
            recorded_at         TIMESTAMPTZ      NOT NULL DEFAULT now(),
            firestore_synced    BOOLEAN          NOT NULL DEFAULT FALSE
        )
        """
    )
    execute(
        "CREATE INDEX IF NOT EXISTS ix_gps_pings_emp_time "
        "ON gps_pings (employee_code, recorded_at DESC)"
    )
    execute(
        """
        CREATE TABLE IF NOT EXISTS gps_notifications (
            id                  BIGSERIAL PRIMARY KEY,
            title               TEXT             NOT NULL,
            content             TEXT             NOT NULL DEFAULT '',
            notif_type          VARCHAR(20)      NOT NULL DEFAULT 'info',
            target_type         VARCHAR(20)      NOT NULL DEFAULT 'all',
            target_role         VARCHAR(32)      NOT NULL DEFAULT '',
            target_user         VARCHAR(32)      NOT NULL DEFAULT '',
            target_department   TEXT             NOT NULL DEFAULT '',
            created_by          VARCHAR(32)      NOT NULL DEFAULT '',
            created_by_name     TEXT             NOT NULL DEFAULT '',
            created_at          TIMESTAMPTZ      NOT NULL DEFAULT now(),
            firestore_synced    BOOLEAN          NOT NULL DEFAULT FALSE
        )
        """
    )
    execute(
        """
        CREATE TABLE IF NOT EXISTS gps_notification_reads (
            notification_id     BIGINT           NOT NULL REFERENCES gps_notifications(id) ON DELETE CASCADE,
            employee_code       VARCHAR(32)      NOT NULL,
            read_at             TIMESTAMPTZ      NOT NULL DEFAULT now(),
            PRIMARY KEY (notification_id, employee_code)
        )
        """
    )
    # Thiết bị/nền tảng của lượt chấm (tổng hợp trong Cài đặt, 2026-12-16)
    execute("ALTER TABLE gps_attendance ADD COLUMN IF NOT EXISTS device_platform TEXT NOT NULL DEFAULT ''")
    execute("ALTER TABLE gps_attendance ADD COLUMN IF NOT EXISTS device_info TEXT NOT NULL DEFAULT ''")
    execute("ALTER TABLE gps_pings ADD COLUMN IF NOT EXISTS device_platform TEXT NOT NULL DEFAULT ''")
    _tables_ready = True


# ---------------------------------------------------------------------------
# Helpers & Auth
# ---------------------------------------------------------------------------

def _auth_user(
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
) -> dict:
    return verify_session(x_user_code, x_user_role, x_user_dept, x_user_token)


def _require_admin_or_edit(user: dict) -> None:
    if user.get("user_role") == "admin":
        return
    perms = _get_effective_permissions(user["user_code"])
    if not (perms.get("attendance") or {}).get("can_edit"):
        raise HTTPException(403, "Bạn không có quyền quản trị Chấm công GPS")


def _haversine_m(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    r = 6371000.0
    p1 = math.radians(lat1)
    p2 = math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return r * 2 * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1 - a)))


def _emp_info(employee_code: str, fallback_dept: str = "") -> tuple[str, str]:
    row = fetchone(
        "SELECT full_name, department FROM employees WHERE employee_code = :c",
        {"c": employee_code},
    )
    if row:
        return (row.get("full_name") or employee_code), (row.get("department") or fallback_dept or "")
    return employee_code, (fallback_dept or "")


def _iso(dt) -> Optional[str]:
    if dt is None:
        return None
    if isinstance(dt, str):
        return dt
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.isoformat()


def _serialize_attendance(row: Optional[dict]) -> Optional[dict]:
    if not row:
        return None
    check_in = row.get("check_in")
    check_out = row.get("check_out")
    duration_minutes = None
    if check_in and check_out:
        try:
            ci = check_in if not isinstance(check_in, str) else datetime.fromisoformat(check_in)
            co = check_out if not isinstance(check_out, str) else datetime.fromisoformat(check_out)
            duration_minutes = max(0, int((co - ci).total_seconds() // 60))
        except Exception:
            duration_minutes = None
    return {
        "id": row["id"],
        "employee_code": row["employee_code"],
        "employee_name": row.get("employee_name") or row["employee_code"],
        "department": row.get("department") or "",
        "office_id": row.get("office_id"),
        "office_name": row.get("office_name") or "",
        "check_in": _iso(check_in),
        "check_out": _iso(check_out),
        "duration_minutes": duration_minutes,
        "status": row.get("status") or "present",
        "location_type": row.get("location_type") or "office",
        "worker_type": row.get("worker_type") or "office",
        "check_in_coords": (
            {
                "latitude": row["check_in_lat"],
                "longitude": row["check_in_lng"],
                "accuracy": row.get("check_in_accuracy"),
            }
            if row.get("check_in_lat") is not None and row.get("check_in_lng") is not None
            else None
        ),
        "check_out_coords": (
            {
                "latitude": row["check_out_lat"],
                "longitude": row["check_out_lng"],
                "accuracy": row.get("check_out_accuracy"),
            }
            if row.get("check_out_lat") is not None and row.get("check_out_lng") is not None
            else None
        ),
        "note": row.get("note") or "",
        "device_platform": row.get("device_platform") or "",
        "device_info": row.get("device_info") or "",
        "is_auto": bool(row.get("is_auto")),
        "firestore_synced": bool(row.get("firestore_synced")),
    }


def _sync_attendance_to_firestore(record: dict) -> None:
    rec_id = record["id"]
    payload = {
        "id": rec_id,
        "employeeCode": record["employee_code"],
        "employeeName": record["employee_name"],
        "department": record["department"],
        "officeId": record["office_id"],
        "officeName": record["office_name"],
        "checkIn": record["check_in"],
        "checkOut": record["check_out"],
        "durationMinutes": record["duration_minutes"],
        "status": record["status"],
        "locationType": record["location_type"],
        "workerType": record["worker_type"],
        "checkInCoords": record["check_in_coords"],
        "checkOutCoords": record["check_out_coords"],
        "note": record["note"],
        "devicePlatform": record.get("device_platform") or "",
        "deviceInfo": record.get("device_info") or "",
        "isAuto": record["is_auto"],
        "updatedAt": datetime.now(timezone.utc),
    }

    def _mark(ok: bool):
        if ok:
            execute(
                "UPDATE gps_attendance SET firestore_synced = TRUE WHERE id = :id",
                {"id": rec_id},
            )

    firebase_store.upsert_doc_async("gps_attendance", str(rec_id), payload, on_done=_mark)


# ---------------------------------------------------------------------------
# Pydantic Schemas
# ---------------------------------------------------------------------------

class CheckInBody(BaseModel):
    check_in_as: str = Field("office", description="'office' hoặc 'remote'")
    office_id: Optional[int] = None
    latitude: float
    longitude: float
    accuracy: Optional[float] = None
    remote_note: Optional[str] = ""
    remote_location_type: Optional[str] = "outlet"
    worker_type: Optional[str] = "office"
    is_auto: bool = False


class CheckOutBody(BaseModel):
    record_id: Optional[int] = None
    latitude: Optional[float] = None
    longitude: Optional[float] = None
    accuracy: Optional[float] = None
    is_auto: bool = False


class GpsPingBody(BaseModel):
    latitude: float
    longitude: float
    accuracy: Optional[float] = None
    speed: Optional[float] = None
    source: str = "interval"
    timestamp: Optional[str] = None


class AssignOfficesBody(BaseModel):
    location_ids: List[int] = Field(default_factory=list)


class CreateNotificationBody(BaseModel):
    title: str
    content: str = ""
    notif_type: str = "info"
    target_type: str = "all"
    target_role: str = ""
    target_user: str = ""
    target_department: str = ""
    send_push: bool = True


# ---------------------------------------------------------------------------
# Employee Endpoints
# ---------------------------------------------------------------------------

@router.get("/state")
def get_gps_state(
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    ensure_gps_tables()
    user = _auth_user(x_user_code, x_user_role, x_user_dept, x_user_token)
    emp_code = user["user_code"]
    emp_name, emp_dept = _emp_info(emp_code, user.get("user_dept") or "")

    # 1. Danh sách văn phòng được gán (fallback: tất cả attendance_locations nếu chưa gán riêng)
    assigned_rows = fetchall(
        """
        SELECT l.id, l.name, l.address, l.lat, l.lng, l.radius_m, l.aliases
        FROM gps_user_offices uo
        JOIN attendance_locations l ON l.id = uo.location_id
        WHERE uo.employee_code = :c
        ORDER BY l.name ASC
        """,
        {"c": emp_code},
    )
    assigned_only = len(assigned_rows) > 0
    if not assigned_rows:
        assigned_rows = fetchall(
            "SELECT id, name, address, lat, lng, radius_m, aliases "
            "FROM attendance_locations ORDER BY name ASC"
        )

    offices = [
        {
            "id": r["id"],
            "name": r["name"],
            "address": r.get("address") or "",
            "latitude": float(r["lat"]),
            "longitude": float(r["lng"]),
            "radius": int(r.get("radius_m") or 200),
            "aliases": r.get("aliases") or "",
        }
        for r in assigned_rows
    ]

    # 2. Phiên đang mở (WORKING)
    active = fetchone(
        """
        SELECT * FROM gps_attendance
        WHERE employee_code = :c AND check_out IS NULL
        ORDER BY check_in DESC
        LIMIT 1
        """,
        {"c": emp_code},
    )

    last_completed_today = None
    if active:
        attendance_status = "WORKING"
    else:
        today_vn = datetime.now(VN_TZ).strftime("%Y-%m-%d")
        last_completed_today = fetchone(
            """
            SELECT * FROM gps_attendance
            WHERE employee_code = :c
              AND check_out IS NOT NULL
              AND (check_in AT TIME ZONE 'Asia/Ho_Chi_Minh')::date = CAST(:d AS date)
            ORDER BY check_in DESC
            LIMIT 1
            """,
            {"c": emp_code, "d": today_vn},
        )
        attendance_status = "COMPLETED_TODAY" if last_completed_today else "NEW_DAY"

    return {
        "user": {
            "employee_code": emp_code,
            "full_name": emp_name,
            "department": emp_dept,
            "role": user.get("user_role") or "user",
        },
        "offices": offices,
        "assigned_only": assigned_only,
        "attendance_status": attendance_status,
        "active_record": _serialize_attendance(active),
        "last_completed_today": _serialize_attendance(last_completed_today),
        "firebase_configured": firebase_store.is_configured(),
    }


@router.post("/check-in")
def gps_check_in(
    body: CheckInBody,
    x_gf_client_platform: Optional[str] = Header(None, alias="X-GF-Client-Platform"),
    user_agent: Optional[str] = Header(None, alias="User-Agent"),
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    ensure_gps_tables()
    user = _auth_user(x_user_code, x_user_role, x_user_dept, x_user_token)
    emp_code = user["user_code"]
    emp_name, emp_dept = _emp_info(emp_code, user.get("user_dept") or "")

    # Kiểm tra phiên đang mở
    existing = fetchone(
        "SELECT id, office_name, note FROM gps_attendance "
        "WHERE employee_code = :c AND check_out IS NULL LIMIT 1",
        {"c": emp_code},
    )
    if existing:
        raise HTTPException(
            409,
            f"Bạn đang có phiên làm việc chưa check-out ({existing.get('note') or existing.get('office_name') or 'đang mở'}). "
            "Vui lòng check-out trước khi check-in mới.",
        )

    office_id = None
    office_name = ""
    location_type = "office"
    note = ""

    if body.check_in_as == "office":
        if not body.office_id:
            raise HTTPException(400, "Vui lòng chọn văn phòng để check-in")
        loc = fetchone(
            "SELECT id, name, lat, lng, radius_m FROM attendance_locations WHERE id = :id",
            {"id": body.office_id},
        )
        if not loc:
            raise HTTPException(404, "Không tìm thấy văn phòng đã chọn")
        radius_m = int(loc.get("radius_m") or 200)
        dist = _haversine_m(body.latitude, body.longitude, float(loc["lat"]), float(loc["lng"]))
        if dist > radius_m:
            raise HTTPException(
                400,
                f"Bạn đang ở ngoài khu vực văn phòng '{loc['name']}' "
                f"(khoảng cách {round(dist)}m > bán kính cho phép {radius_m}m).",
            )
        office_id = loc["id"]
        office_name = loc["name"]
        location_type = "office"
        note = loc["name"]
    elif body.check_in_as == "remote":
        remote_note = (body.remote_note or "").strip()
        if not remote_note:
            raise HTTPException(400, "Vui lòng nhập ghi chú địa điểm chấm công từ xa")
        loc_type = (body.remote_location_type or "outlet").strip().lower()
        if loc_type not in ("outlet", "supermarket", "province"):
            raise HTTPException(400, "Loại hình chấm công từ xa phải là outlet, supermarket hoặc province")
        location_type = loc_type
        note = remote_note
    else:
        raise HTTPException(400, "check_in_as phải là 'office' hoặc 'remote'")

    worker_type = (body.worker_type or "office").strip().lower()
    if worker_type not in ("office", "mobile", "field"):
        worker_type = "office"

    # fetchone_commit: ghi + commit trong cùng transaction (fetchone thường
    # không commit -> rollback, mất bản ghi; lỗi gốc 2026-12-16).
    row = fetchone_commit(
        """
        INSERT INTO gps_attendance (
            employee_code, employee_name, department,
            office_id, office_name, check_in, status,
            location_type, worker_type,
            check_in_lat, check_in_lng, check_in_accuracy,
            note, is_auto, device_platform, device_info
        )
        VALUES (
            :emp_code, :emp_name, :dept,
            :office_id, :office_name, now(), 'present',
            :location_type, :worker_type,
            :lat, :lng, :acc,
            :note, :is_auto, :platform, :device_info
        )
        RETURNING *
        """,
        {
            "emp_code": emp_code,
            "emp_name": emp_name,
            "dept": emp_dept,
            "office_id": office_id,
            "office_name": office_name,
            "location_type": location_type,
            "worker_type": worker_type,
            "lat": body.latitude,
            "lng": body.longitude,
            "acc": body.accuracy,
            "note": note,
            "is_auto": bool(body.is_auto),
            "platform": (x_gf_client_platform or "").strip().lower()[:32],
            "device_info": (user_agent or "")[:240],
        },
    )
    record = _serialize_attendance(row)
    _sync_attendance_to_firestore(record)

    if body.is_auto:
        notify_user(
            emp_code,
            "Tự động Check-in",
            f"Bạn đã được tự động check-in tại {office_name or note}.",
            url="/cham-cong-gps",
        )

    return {"ok": True, "record": record}


@router.post("/check-out")
def gps_check_out(
    body: CheckOutBody,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    ensure_gps_tables()
    user = _auth_user(x_user_code, x_user_role, x_user_dept, x_user_token)
    emp_code = user["user_code"]

    if body.record_id:
        active = fetchone(
            "SELECT * FROM gps_attendance WHERE id = :id AND employee_code = :c AND check_out IS NULL",
            {"id": body.record_id, "c": emp_code},
        )
    else:
        active = fetchone(
            "SELECT * FROM gps_attendance WHERE employee_code = :c AND check_out IS NULL "
            "ORDER BY check_in DESC LIMIT 1",
            {"c": emp_code},
        )

    if not active:
        raise HTTPException(404, "Không tìm thấy phiên làm việc đang mở để check-out")

    updated = fetchone_commit(
        """
        UPDATE gps_attendance
        SET check_out = now(),
            check_out_lat = COALESCE(:lat, check_out_lat),
            check_out_lng = COALESCE(:lng, check_out_lng),
            check_out_accuracy = COALESCE(:acc, check_out_accuracy),
            firestore_synced = FALSE,
            updated_at = now()
        WHERE id = :id
        RETURNING *
        """,
        {
            "id": active["id"],
            "lat": body.latitude,
            "lng": body.longitude,
            "acc": body.accuracy,
        },
    )
    record = _serialize_attendance(updated)
    _sync_attendance_to_firestore(record)

    if body.is_auto:
        notify_user(
            emp_code,
            "Tự động Check-out",
            f"Bạn đã được tự động check-out khỏi {record['office_name'] or record['note']}.",
            url="/cham-cong-gps",
        )

    return {"ok": True, "record": record}


@router.post("/close-active")
def close_all_active_sessions(
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    """Đóng toàn bộ phiên đang mở khi nhân viên đăng xuất (tương tự chamconggps)."""
    ensure_gps_tables()
    user = _auth_user(x_user_code, x_user_role, x_user_dept, x_user_token)
    emp_code = user["user_code"]
    rows = fetchall_commit(
        """
        UPDATE gps_attendance
        SET check_out = now(), firestore_synced = FALSE, updated_at = now()
        WHERE employee_code = :c AND check_out IS NULL
        RETURNING *
        """,
        {"c": emp_code},
    )
    for r in rows:
        _sync_attendance_to_firestore(_serialize_attendance(r))
    return {"ok": True, "closed_count": len(rows)}


@router.get("/history")
def get_my_history(
    month: Optional[str] = Query(None, description="YYYY-MM"),
    limit: int = Query(100, ge=1, le=300),
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    ensure_gps_tables()
    user = _auth_user(x_user_code, x_user_role, x_user_dept, x_user_token)
    emp_code = user["user_code"]

    params: dict = {"c": emp_code, "limit": limit}
    month_clause = ""
    if month and len(month.strip()) == 7:
        month_clause = "AND to_char(check_in AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM') = :m"
        params["m"] = month.strip()

    rows = fetchall(
        f"""
        SELECT * FROM gps_attendance
        WHERE employee_code = :c {month_clause}
        ORDER BY check_in DESC
        LIMIT :limit
        """,
        params,
    )
    items = [_serialize_attendance(r) for r in rows]

    # Thống kê tháng / toàn bộ tập lọc
    present_days = set()
    late_count = 0
    half_day_count = 0
    absent_count = 0
    total_minutes = 0
    for it in items:
        day_key = (it["check_in"] or "")[:10]
        st = it["status"]
        if st == "present":
            present_days.add(day_key)
        elif st == "late":
            late_count += 1
            present_days.add(day_key)
        elif st == "half-day":
            half_day_count += 1
        elif st == "absent":
            absent_count += 1
        if it.get("duration_minutes"):
            total_minutes += it["duration_minutes"]

    return {
        "items": items,
        "stats": {
            "present_count": len(present_days),
            "late_count": late_count,
            "half_day_count": half_day_count,
            "absent_count": absent_count,
            "total_sessions": len(items),
            "total_hours": round(total_minutes / 60.0, 1),
        },
    }


@router.post("/ping")
def record_gps_ping(
    body: GpsPingBody,
    x_gf_client_platform: Optional[str] = Header(None, alias="X-GF-Client-Platform"),
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    """Ghi nhận tọa độ GPS định kỳ 15 phút/lần (thay collection gps_pings của PocketBase)."""
    ensure_gps_tables()
    user = _auth_user(x_user_code, x_user_role, x_user_dept, x_user_token)
    emp_code = user["user_code"]
    emp_name, _ = _emp_info(emp_code)

    row = fetchone_commit(
        """
        INSERT INTO gps_pings (employee_code, employee_name, lat, lng, accuracy, speed, source, device_platform)
        VALUES (:c, :n, :lat, :lng, :acc, :spd, :src, :platform)
        RETURNING *
        """,
        {
            "c": emp_code,
            "n": emp_name,
            "lat": body.latitude,
            "lng": body.longitude,
            "acc": body.accuracy,
            "spd": body.speed,
            "src": (body.source or "interval")[:24],
            "platform": (x_gf_client_platform or "").strip().lower()[:32],
        },
    )
    ping_id = row["id"]
    payload = {
        "id": ping_id,
        "employeeCode": emp_code,
        "employeeName": emp_name,
        "latitude": body.latitude,
        "longitude": body.longitude,
        "accuracy": body.accuracy,
        "speed": body.speed,
        "source": row["source"],
        "recordedAt": _iso(row["recorded_at"]),
    }

    def _mark(ok: bool):
        if ok:
            execute("UPDATE gps_pings SET firestore_synced = TRUE WHERE id = :id", {"id": ping_id})

    firebase_store.upsert_doc_async("gps_pings", str(ping_id), payload, on_done=_mark)
    return {"ok": True, "id": ping_id, "recorded_at": _iso(row["recorded_at"])}


# ---------------------------------------------------------------------------
# Notifications (thay collection `notifications` của PocketBase)
# ---------------------------------------------------------------------------

@router.get("/notifications")
def list_my_notifications(
    limit: int = Query(50, ge=1, le=200),
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    ensure_gps_tables()
    user = _auth_user(x_user_code, x_user_role, x_user_dept, x_user_token)
    emp_code = user["user_code"]
    role = (user.get("user_role") or "user").strip()
    _, dept = _emp_info(emp_code, user.get("user_dept") or "")

    rows = fetchall(
        """
        SELECT n.*,
               (r.notification_id IS NOT NULL) AS is_read
        FROM gps_notifications n
        LEFT JOIN gps_notification_reads r
          ON r.notification_id = n.id AND r.employee_code = :c
        WHERE n.target_type = 'all'
           OR (n.target_type = 'role' AND LOWER(n.target_role) = LOWER(:role))
           OR (n.target_type = 'user' AND n.target_user = :c)
           OR (n.target_type = 'department' AND :dept <> '' AND LOWER(n.target_department) = LOWER(:dept))
        ORDER BY n.created_at DESC
        LIMIT :limit
        """,
        {"c": emp_code, "role": role, "dept": dept, "limit": limit},
    )
    items = [
        {
            "id": r["id"],
            "title": r["title"],
            "content": r.get("content") or "",
            "notif_type": r.get("notif_type") or "info",
            "target_type": r.get("target_type") or "all",
            "target_role": r.get("target_role") or "",
            "target_user": r.get("target_user") or "",
            "target_department": r.get("target_department") or "",
            "created_by": r.get("created_by") or "",
            "created_by_name": r.get("created_by_name") or "",
            "created_at": _iso(r.get("created_at")),
            "is_read": bool(r.get("is_read")),
        }
        for r in rows
    ]
    unread_count = sum(1 for it in items if not it["is_read"])
    return {"items": items, "unread_count": unread_count}


@router.post("/notifications/{notif_id}/read")
def toggle_notification_read(
    notif_id: int,
    read: bool = Query(True),
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    ensure_gps_tables()
    user = _auth_user(x_user_code, x_user_role, x_user_dept, x_user_token)
    emp_code = user["user_code"]
    if read:
        execute(
            """
            INSERT INTO gps_notification_reads (notification_id, employee_code)
            VALUES (:nid, :c)
            ON CONFLICT (notification_id, employee_code) DO NOTHING
            """,
            {"nid": notif_id, "c": emp_code},
        )
    else:
        execute(
            "DELETE FROM gps_notification_reads WHERE notification_id = :nid AND employee_code = :c",
            {"nid": notif_id, "c": emp_code},
        )
    return {"ok": True, "is_read": read}


@router.post("/notifications/read-all")
def mark_all_notifications_read(
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    ensure_gps_tables()
    user = _auth_user(x_user_code, x_user_role, x_user_dept, x_user_token)
    emp_code = user["user_code"]
    role = (user.get("user_role") or "user").strip()
    _, dept = _emp_info(emp_code, user.get("user_dept") or "")
    execute(
        """
        INSERT INTO gps_notification_reads (notification_id, employee_code)
        SELECT n.id, :c
        FROM gps_notifications n
        WHERE n.target_type = 'all'
           OR (n.target_type = 'role' AND LOWER(n.target_role) = LOWER(:role))
           OR (n.target_type = 'user' AND n.target_user = :c)
           OR (n.target_type = 'department' AND :dept <> '' AND LOWER(n.target_department) = LOWER(:dept))
        ON CONFLICT (notification_id, employee_code) DO NOTHING
        """,
        {"c": emp_code, "role": role, "dept": dept},
    )
    return {"ok": True}


# ---------------------------------------------------------------------------
# Admin Endpoints (phân công VP, xem GPS pings, gửi thông báo, đồng bộ Firebase)
# ---------------------------------------------------------------------------

@router.get("/admin/user-offices")
def admin_list_user_offices(
    q: str = Query("", description="Tìm theo mã NV, họ tên, phòng ban"),
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    ensure_gps_tables()
    user = _auth_user(x_user_code, x_user_role, x_user_dept, x_user_token)
    _require_admin_or_edit(user)

    offices = fetchall(
        "SELECT id, name, address, lat, lng, radius_m FROM attendance_locations ORDER BY name ASC"
    )
    where = ""
    params: dict = {}
    if q.strip():
        where = "WHERE e.employee_code ILIKE :q OR e.full_name ILIKE :q OR COALESCE(e.department, '') ILIKE :q"
        params["q"] = f"%{q.strip()}%"

    employees = fetchall(
        f"""
        SELECT e.employee_code, e.full_name, COALESCE(e.department, '') AS department
        FROM employees e
        {where}
        ORDER BY e.employee_code ASC
        LIMIT 300
        """,
        params,
    )
    mappings = fetchall(
        "SELECT employee_code, location_id FROM gps_user_offices"
    )
    by_emp: dict[str, list[int]] = {}
    for m in mappings:
        by_emp.setdefault(m["employee_code"], []).append(int(m["location_id"]))

    return {
        "offices": offices,
        "employees": [
            {
                "employee_code": e["employee_code"],
                "full_name": e["full_name"],
                "department": e["department"],
                "location_ids": by_emp.get(e["employee_code"], []),
            }
            for e in employees
        ],
    }


@router.put("/admin/user-offices/{employee_code}")
def admin_set_user_offices(
    employee_code: str,
    body: AssignOfficesBody,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    ensure_gps_tables()
    user = _auth_user(x_user_code, x_user_role, x_user_dept, x_user_token)
    _require_admin_or_edit(user)

    emp_code = employee_code.strip()
    if not emp_code:
        raise HTTPException(400, "employee_code không hợp lệ")

    unique_ids = sorted({int(i) for i in body.location_ids if i})
    execute("DELETE FROM gps_user_offices WHERE employee_code = :c", {"c": emp_code})
    for loc_id in unique_ids:
        execute(
            """
            INSERT INTO gps_user_offices (employee_code, location_id, assigned_by)
            VALUES (:c, :lid, :by)
            ON CONFLICT (employee_code, location_id) DO NOTHING
            """,
            {"c": emp_code, "lid": loc_id, "by": user["user_code"]},
        )

    firebase_store.upsert_doc_async(
        "gps_user_offices",
        emp_code,
        {
            "employeeCode": emp_code,
            "officeIds": unique_ids,
            "assignedBy": user["user_code"],
            "updatedAt": datetime.now(timezone.utc),
        },
    )
    return {"ok": True, "employee_code": emp_code, "location_ids": unique_ids}


@router.get("/admin/pings")
def admin_list_pings(
    employee_code: str = Query("", description="Lọc mã NV"),
    date: str = Query("", description="YYYY-MM-DD"),
    limit: int = Query(100, ge=1, le=500),
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    ensure_gps_tables()
    user = _auth_user(x_user_code, x_user_role, x_user_dept, x_user_token)
    _require_admin_or_edit(user)

    clauses = []
    params: dict = {"limit": limit}
    if employee_code.strip():
        clauses.append("(employee_code ILIKE :c OR employee_name ILIKE :c)")
        params["c"] = f"%{employee_code.strip()}%"
    if date.strip():
        clauses.append("(recorded_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date = CAST(:d AS date)")
        params["d"] = date.strip()
    where = ("WHERE " + " AND ".join(clauses)) if clauses else ""

    rows = fetchall(
        f"SELECT * FROM gps_pings {where} ORDER BY recorded_at DESC LIMIT :limit",
        params,
    )
    return {
        "items": [
            {
                "id": r["id"],
                "employee_code": r["employee_code"],
                "employee_name": r.get("employee_name") or r["employee_code"],
                "latitude": float(r["lat"]),
                "longitude": float(r["lng"]),
                "accuracy": r.get("accuracy"),
                "speed": r.get("speed"),
                "source": r.get("source") or "interval",
                "recorded_at": _iso(r.get("recorded_at")),
                "firestore_synced": bool(r.get("firestore_synced")),
            }
            for r in rows
        ]
    }


@router.post("/admin/notifications")
def admin_create_notification(
    body: CreateNotificationBody,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    ensure_gps_tables()
    user = _auth_user(x_user_code, x_user_role, x_user_dept, x_user_token)
    _require_admin_or_edit(user)

    title = body.title.strip()
    if not title:
        raise HTTPException(400, "Tiêu đề thông báo không được để trống")
    notif_type = body.notif_type if body.notif_type in VALID_NOTIF_TYPES else "info"
    target_type = body.target_type if body.target_type in VALID_TARGET_TYPES else "all"
    creator_name, _ = _emp_info(user["user_code"])

    row = fetchone_commit(
        """
        INSERT INTO gps_notifications (
            title, content, notif_type, target_type,
            target_role, target_user, target_department,
            created_by, created_by_name
        )
        VALUES (:t, :c, :nt, :tt, :tr, :tu, :td, :by, :byn)
        RETURNING *
        """,
        {
            "t": title,
            "c": (body.content or "").strip(),
            "nt": notif_type,
            "tt": target_type,
            "tr": (body.target_role or "").strip(),
            "tu": (body.target_user or "").strip(),
            "td": (body.target_department or "").strip(),
            "by": user["user_code"],
            "byn": creator_name,
        },
    )
    nid = row["id"]

    # Đồng bộ Firestore
    def _mark(ok: bool):
        if ok:
            execute("UPDATE gps_notifications SET firestore_synced = TRUE WHERE id = :id", {"id": nid})

    firebase_store.upsert_doc_async(
        "gps_notifications",
        str(nid),
        {
            "id": nid,
            "title": row["title"],
            "content": row["content"],
            "type": row["notif_type"],
            "targetType": row["target_type"],
            "targetRole": row["target_role"],
            "targetUser": row["target_user"],
            "targetDepartment": row["target_department"],
            "createdBy": row["created_by"],
            "createdByName": row["created_by_name"],
            "createdAt": _iso(row["created_at"]),
        },
        on_done=_mark,
    )

    # Đẩy FCM + Web Push tới người nhận
    if body.send_push:
        try:
            recipients: list[str] = []
            if target_type == "user" and row["target_user"]:
                recipients = [row["target_user"]]
            elif target_type == "department" and row["target_department"]:
                emps = fetchall(
                    "SELECT employee_code FROM employees WHERE LOWER(COALESCE(department,'')) = LOWER(:d)",
                    {"d": row["target_department"]},
                )
                recipients = [e["employee_code"] for e in emps]
            elif target_type == "role" and row["target_role"]:
                usrs = fetchall(
                    "SELECT employee_code FROM users WHERE LOWER(COALESCE(role,'')) = LOWER(:r)",
                    {"r": row["target_role"]},
                )
                recipients = [u["employee_code"] for u in usrs]
            else:
                subs = fetchall("SELECT DISTINCT user_code FROM push_subscriptions")
                recipients = [s["user_code"] for s in subs]
            for emp_target in recipients:
                notify_user(emp_target, title, (row["content"] or title)[:160], url="/cham-cong-gps")
        except Exception:
            log.warning("gps_attendance: push broadcast failed", exc_info=True)

    return {"ok": True, "id": nid}


@router.delete("/admin/notifications/{notif_id}")
def admin_delete_notification(
    notif_id: int,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    ensure_gps_tables()
    user = _auth_user(x_user_code, x_user_role, x_user_dept, x_user_token)
    _require_admin_or_edit(user)
    execute("DELETE FROM gps_notifications WHERE id = :id", {"id": notif_id})
    firebase_store.delete_doc_async("gps_notifications", str(notif_id))
    return {"ok": True}


# ---------------------------------------------------------------------------
# Tổng hợp Chấm công GPS (Cài đặt) — tách hoàn toàn Zalo/WhatsApp.
# Chỉ đọc gps_attendance/gps_pings (nguồn GPS), không trộn attendance_events.
# ---------------------------------------------------------------------------

def _gps_summary_data(date_from: str, date_to: str, q: str, department: str,
                      office_id: int, status: str, limit: int) -> dict:
    today_vn = datetime.now(VN_TZ).date()
    d_from = (date_from or "").strip() or today_vn.isoformat()
    d_to = (date_to or "").strip() or d_from
    clauses = ["(g.check_in AT TIME ZONE 'Asia/Ho_Chi_Minh')::date BETWEEN CAST(:df AS date) AND CAST(:dt AS date)"]
    params: dict = {"df": d_from, "dt": d_to}
    if q.strip():
        clauses.append("(g.employee_code ILIKE :q OR g.employee_name ILIKE :q)")
        params["q"] = f"%{q.strip()}%"
    if department.strip():
        clauses.append("COALESCE(g.department,'') = :dept")
        params["dept"] = department.strip()
    if office_id:
        clauses.append("g.office_id = :oid")
        params["oid"] = office_id
    where = " AND ".join(clauses)
    rows = fetchall(
        f"""
        SELECT g.*, l.lat AS office_lat, l.lng AS office_lng, l.radius_m AS office_radius,
               (SELECT MAX(p.recorded_at) FROM gps_pings p
                 WHERE p.employee_code = g.employee_code) AS last_ping_at
        FROM gps_attendance g
        LEFT JOIN attendance_locations l ON l.id = g.office_id
        WHERE {where}
        ORDER BY g.check_in DESC
        LIMIT 20000
        """,
        params,
    )
    items = []
    for r in rows:
        dist = None
        if (r.get("check_in_lat") is not None and r.get("office_lat") is not None):
            dist = round(_haversine_m(float(r["check_in_lat"]), float(r["check_in_lng"]),
                                      float(r["office_lat"]), float(r["office_lng"])))
        radius = int(r["office_radius"]) if r.get("office_radius") else None
        outside = bool(dist is not None and radius and dist > radius)
        ci = r["check_in"]
        ci_vn_date = ci.astimezone(VN_TZ).date() if hasattr(ci, "astimezone") else today_vn
        is_open = r.get("check_out") is None
        missing = bool(is_open and ci_vn_date < today_vn)
        if is_open:
            state = "missing_checkout" if missing else "open"
        else:
            state = "closed"
        rec = _serialize_attendance(r)
        rec.update({
            "distance_m": dist,
            "office_radius_m": radius,
            "outside_radius": outside,
            "state": state,
            "missing_checkout": missing,
            "last_ping_at": _iso(r.get("last_ping_at")),
            "source": "GPS",
        })
        items.append(rec)
    if status and status != "all":
        if status == "outside_radius":
            items = [i for i in items if i["outside_radius"]]
        elif status in ("open", "closed", "missing_checkout"):
            items = [i for i in items if i["state"] == status]
    totals = {
        "sessions": len(items),
        "check_ins": len(items),
        "check_outs": sum(1 for i in items if i["check_out"]),
        "employees": len({i["employee_code"] for i in items}),
        "open": sum(1 for i in items if i["state"] == "open"),
        "closed": sum(1 for i in items if i["state"] == "closed"),
        "missing_checkout": sum(1 for i in items if i["missing_checkout"]),
        "outside_radius": sum(1 for i in items if i["outside_radius"]),
        "latest_ping_at": max((i["last_ping_at"] for i in items if i["last_ping_at"]), default=None),
    }
    def _group(keyfn):
        groups: dict = {}
        for i in items:
            k = keyfn(i) or "(chưa có)"
            g = groups.setdefault(k, {"name": k, "sessions": 0, "employees": set(),
                                      "open": 0, "closed": 0, "outside_radius": 0})
            g["sessions"] += 1
            g["employees"].add(i["employee_code"])
            if i["state"] == "open":
                g["open"] += 1
            if i["state"] == "closed":
                g["closed"] += 1
            if i["outside_radius"]:
                g["outside_radius"] += 1
        return sorted(
            [{**g, "employees": len(g["employees"])} for g in groups.values()],
            key=lambda x: -x["sessions"],
        )
    departments = [r["department"] for r in fetchall(
        "SELECT DISTINCT COALESCE(department,'') AS department FROM gps_attendance "
        "WHERE COALESCE(department,'') <> '' ORDER BY 1")]
    offices = fetchall("SELECT id, name FROM attendance_locations ORDER BY name")
    return {
        "source": "GPS",
        "note": "Chỉ dữ liệu Chấm công GPS (gps_attendance/gps_pings). Không gồm Zalo/WhatsApp.",
        "filters": {"date_from": d_from, "date_to": d_to, "q": q,
                    "department": department, "office_id": office_id, "status": status or "all"},
        "totals": totals,
        "by_department": _group(lambda i: i["department"]),
        "by_office": _group(lambda i: i["office_name"] or i["note"]),
        "by_day": _group(lambda i: (i["check_in"] or "")[:10]),
        "options": {"departments": departments,
                    "offices": [{"id": o["id"], "name": o["name"]} for o in offices]},
        "items": items[:limit],
        "items_total": len(items),
    }


@router.get("/admin/summary")
def admin_gps_summary(
    date_from: str = Query("", description="YYYY-MM-DD, mặc định hôm nay"),
    date_to: str = Query("", description="YYYY-MM-DD"),
    q: str = Query("", description="Tìm mã NV / họ tên"),
    department: str = Query(""),
    office_id: int = Query(0),
    status: str = Query("all", description="all|open|closed|missing_checkout|outside_radius"),
    limit: int = Query(500, ge=1, le=2000),
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    ensure_gps_tables()
    user = _auth_user(x_user_code, x_user_role, x_user_dept, x_user_token)
    _require_admin_or_edit(user)
    return _gps_summary_data(date_from, date_to, q, department, office_id, status, limit)


@router.get("/admin/summary/export.csv")
def admin_gps_summary_export(
    date_from: str = Query(""),
    date_to: str = Query(""),
    q: str = Query(""),
    department: str = Query(""),
    office_id: int = Query(0),
    status: str = Query("all"),
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    ensure_gps_tables()
    user = _auth_user(x_user_code, x_user_role, x_user_dept, x_user_token)
    _require_admin_or_edit(user)
    data = _gps_summary_data(date_from, date_to, q, department, office_id, status, 20000)
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(["Nguồn", "Mã NV", "Họ tên", "Phòng ban", "Địa điểm",
                     "Giờ vào", "Giờ ra", "Trạng thái", "Ngoài bán kính",
                     "Khoảng cách vào (m)", "Bán kính (m)", "Độ chính xác vào (m)",
                     "Độ chính xác ra (m)", "Nền tảng", "Thiết bị", "Ping gần nhất", "Ghi chú"])
    state_label = {"open": "Đang trong ca", "closed": "Đã ra",
                   "missing_checkout": "Thiếu check-out"}
    for i in data["items"]:
        writer.writerow([
            "GPS", i["employee_code"], i["employee_name"], i["department"],
            i["office_name"] or i["note"], i["check_in"] or "", i["check_out"] or "",
            state_label.get(i["state"], i["state"]),
            "Có" if i["outside_radius"] else "Không",
            i["distance_m"] if i["distance_m"] is not None else "",
            i["office_radius_m"] or "",
            (i["check_in_coords"] or {}).get("accuracy") or "",
            (i["check_out_coords"] or {}).get("accuracy") or "",
            i.get("device_platform") or "", i.get("device_info") or "",
            i["last_ping_at"] or "", i["note"],
        ])
    content = "\ufeff" + buf.getvalue()
    fname = f"cham-cong-gps_{data['filters']['date_from']}_{data['filters']['date_to']}.csv"
    return Response(content=content, media_type="text/csv; charset=utf-8",
                    headers={"Content-Disposition": f'attachment; filename="{fname}"'})


@router.get("/firebase/status")
def firebase_status(
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    ensure_gps_tables()
    user = _auth_user(x_user_code, x_user_role, x_user_dept, x_user_token)
    _require_admin_or_edit(user)

    status = firebase_store.get_status()
    unsynced_att = fetchone("SELECT COUNT(*) AS cnt FROM gps_attendance WHERE firestore_synced = FALSE")
    unsynced_pings = fetchone("SELECT COUNT(*) AS cnt FROM gps_pings WHERE firestore_synced = FALSE")
    unsynced_notifs = fetchone("SELECT COUNT(*) AS cnt FROM gps_notifications WHERE firestore_synced = FALSE")
    return {
        **status,
        "unsynced": {
            "attendance": int((unsynced_att or {}).get("cnt") or 0),
            "pings": int((unsynced_pings or {}).get("cnt") or 0),
            "notifications": int((unsynced_notifs or {}).get("cnt") or 0),
        },
    }


@router.post("/firebase/sync")
def firebase_sync_all(
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    """Đẩy toàn bộ văn phòng, phân công và bản ghi chưa đồng bộ lên Firebase Firestore."""
    ensure_gps_tables()
    user = _auth_user(x_user_code, x_user_role, x_user_dept, x_user_token)
    _require_admin_or_edit(user)

    if not firebase_store.is_configured():
        raise HTTPException(400, "Chưa cấu hình Firebase Service Account cho GoldenFarmICT.")

    status = firebase_store.get_status()
    if not status.get("firestore_reachable"):
        raise HTTPException(
            409,
            status.get("error")
            or "Chưa kết nối được Firestore. Hoàn tất thiết lập rồi thử đồng bộ lại.",
        )

    synced = {"offices": 0, "attendance": 0, "pings": 0, "notifications": 0}

    # 1. Offices
    offices = fetchall("SELECT * FROM attendance_locations")
    for o in offices:
        ok = firebase_store.upsert_doc(
            "gps_offices",
            str(o["id"]),
            {
                "id": o["id"],
                "name": o["name"],
                "address": o.get("address") or "",
                "latitude": float(o["lat"]),
                "longitude": float(o["lng"]),
                "radius": int(o.get("radius_m") or 200),
                "aliases": o.get("aliases") or "",
                "updatedAt": datetime.now(timezone.utc),
            },
        )
        if ok:
            synced["offices"] += 1

    # 2. Unsynced attendance (tối đa 100 bản ghi/lần)
    att_rows = fetchall(
        "SELECT * FROM gps_attendance WHERE firestore_synced = FALSE ORDER BY id ASC LIMIT 100"
    )
    for r in att_rows:
        rec = _serialize_attendance(r)
        ok = firebase_store.upsert_doc(
            "gps_attendance",
            str(rec["id"]),
            {
                "id": rec["id"],
                "employeeCode": rec["employee_code"],
                "employeeName": rec["employee_name"],
                "department": rec["department"],
                "officeId": rec["office_id"],
                "officeName": rec["office_name"],
                "checkIn": rec["check_in"],
                "checkOut": rec["check_out"],
                "durationMinutes": rec["duration_minutes"],
                "status": rec["status"],
                "locationType": rec["location_type"],
                "workerType": rec["worker_type"],
                "checkInCoords": rec["check_in_coords"],
                "checkOutCoords": rec["check_out_coords"],
                "note": rec["note"],
                "isAuto": rec["is_auto"],
                "updatedAt": datetime.now(timezone.utc),
            },
        )
        if ok:
            execute("UPDATE gps_attendance SET firestore_synced = TRUE WHERE id = :id", {"id": rec["id"]})
            synced["attendance"] += 1

    # 3. Unsynced pings (tối đa 100 bản ghi/lần)
    ping_rows = fetchall(
        "SELECT * FROM gps_pings WHERE firestore_synced = FALSE ORDER BY id ASC LIMIT 100"
    )
    for p in ping_rows:
        ok = firebase_store.upsert_doc(
            "gps_pings",
            str(p["id"]),
            {
                "id": p["id"],
                "employeeCode": p["employee_code"],
                "employeeName": p.get("employee_name") or p["employee_code"],
                "latitude": float(p["lat"]),
                "longitude": float(p["lng"]),
                "accuracy": p.get("accuracy"),
                "speed": p.get("speed"),
                "source": p.get("source") or "interval",
                "recordedAt": _iso(p.get("recorded_at")),
            },
        )
        if ok:
            execute("UPDATE gps_pings SET firestore_synced = TRUE WHERE id = :id", {"id": p["id"]})
            synced["pings"] += 1

    # 4. Unsynced notifications
    notif_rows = fetchall(
        "SELECT * FROM gps_notifications WHERE firestore_synced = FALSE ORDER BY id ASC LIMIT 100"
    )
    for n in notif_rows:
        ok = firebase_store.upsert_doc(
            "gps_notifications",
            str(n["id"]),
            {
                "id": n["id"],
                "title": n["title"],
                "content": n.get("content") or "",
                "type": n.get("notif_type") or "info",
                "targetType": n.get("target_type") or "all",
                "targetRole": n.get("target_role") or "",
                "targetUser": n.get("target_user") or "",
                "targetDepartment": n.get("target_department") or "",
                "createdBy": n.get("created_by") or "",
                "createdByName": n.get("created_by_name") or "",
                "createdAt": _iso(n.get("created_at")),
            },
        )
        if ok:
            execute("UPDATE gps_notifications SET firestore_synced = TRUE WHERE id = :id", {"id": n["id"]})
            synced["notifications"] += 1

    return {"ok": True, "synced": synced}
