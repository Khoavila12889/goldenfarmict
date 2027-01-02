# -*- coding: utf-8 -*-
"""Chấm công khuôn mặt + GPS song song với Chấm công GPS.

Luồng: nhân viên mở trang Chấm công GPS (APK Android / PWA iOS), camera
chụp khuôn mặt SONG SONG lấy toạ độ GPS tươi tại nơi quét mặt. Backend
GoldenFarmICT xác thực phiên, gửi ảnh sang máy nhận diện FaceCheck (AWS
VPS, chỉ qua Tailscale, token nội bộ) để xác thực 1:1, rồi ghi CÙNG một
thời điểm quét: bản ghi face_attendance_records kèm toạ độ nơi quét VÀ
phiên gps_attendance (vào: mở phiên tại toạ độ quét — trong bán kính điểm
chấm công được gán thì ghi văn phòng đó, ngoài bán kính vẫn mở phiên tại
nơi quét dạng hiện trường kèm khoảng cách tới điểm gần nhất; ra: đóng
phiên đang mở kèm toạ độ nơi quét). VÀO/RA tự động theo phiên GPS đang mở
để hai nguồn không bao giờ lệch nhau.

Ảnh khuôn mặt không lưu trên server này; chỉ lưu mã/tên nhận diện, điểm
khớp, toạ độ và thời gian. Mẫu khuôn mặt nằm ở FaceCheck (mã hoá).
FaceCheck kiểm tra thụ động trên bảy khung — bản ghi đánh dấu source='face+gps'.
"""

from __future__ import annotations

import json
import logging
import math
import os
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import List, Optional
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request
from pydantic import BaseModel, Field

from ..core.auth import verify_session
from ..core.db import execute, fetchall, fetchone, fetchone_commit
from sqlalchemy import text
from ..core.session import SessionLocal

log = logging.getLogger("face_attendance")
VN_TZ = ZoneInfo("Asia/Ho_Chi_Minh")

# Cùng khoá nền tảng như Chấm công GPS: nhân viên chỉ APK Android / PWA iOS.
# Endpoint quản trị (lấy mẫu, danh sách mẫu) miễn khoá để admin quản lý web.
ALLOWED_PLATFORMS = {"apk-android", "ios-pwa"}


def _require_platform(
    request: Request,
    x_gf_client_platform: Optional[str] = Header(None, alias="X-GF-Client-Platform"),
) -> None:
    if request.url.path.startswith("/api/face-attendance/admin/"):
        return
    # Trạng thái mẫu của chính mình + tự tạo mẫu: chỉ cần đăng nhập,
    # mã nhân viên lấy từ phiên, không nhận mã từ client.
    if request.url.path in ("/api/face-attendance/my-template", "/api/face-attendance/self-enroll"):
        return
    if (x_gf_client_platform or "").strip().lower() not in ALLOWED_PLATFORMS:
        raise HTTPException(
            403,
            "Chấm công khuôn mặt + GPS chỉ dùng trên APK GoldenFarm Android hoặc PWA iOS đã cài vào màn hình chính.",
        )


router = APIRouter(
    prefix="/api/face-attendance",
    tags=["face-attendance"],
    dependencies=[Depends(_require_platform)],
)

_tables_ready = False


def ensure_face_tables() -> None:
    global _tables_ready
    if _tables_ready:
        return
    execute(
        """
        CREATE TABLE IF NOT EXISTS face_attendance_records (
            id              BIGSERIAL PRIMARY KEY,
            employee_code   VARCHAR(32)      NOT NULL,
            employee_name   TEXT             NOT NULL DEFAULT '',
            department      TEXT             NOT NULL DEFAULT '',
            identified_code VARCHAR(32)      NOT NULL DEFAULT '',
            identified_name TEXT             NOT NULL DEFAULT '',
            action          VARCHAR(8)       NOT NULL,
            score           DOUBLE PRECISION NULL,
            latitude        DOUBLE PRECISION NOT NULL,
            longitude       DOUBLE PRECISION NOT NULL,
            accuracy        DOUBLE PRECISION NULL,
            office_id       BIGINT           NULL,
            office_name     TEXT             NOT NULL DEFAULT '',
            distance_m      DOUBLE PRECISION NULL,
            gps_synced      BOOLEAN          NOT NULL DEFAULT FALSE,
            gps_reason      TEXT             NOT NULL DEFAULT '',
            source          VARCHAR(32)      NOT NULL DEFAULT 'face+gps',
            device_platform TEXT             NOT NULL DEFAULT '',
            created_at      TIMESTAMPTZ      NOT NULL DEFAULT now()
        )
        """
    )
    execute(
        "ALTER TABLE face_attendance_records "
        "ADD COLUMN IF NOT EXISTS captured_at TIMESTAMPTZ NULL"
    )
    execute(
        "ALTER TABLE face_attendance_records "
        "ADD COLUMN IF NOT EXISTS gps_captured_at TIMESTAMPTZ NULL"
    )
    execute(
        "CREATE INDEX IF NOT EXISTS ix_face_att_emp_created "
        "ON face_attendance_records (employee_code, created_at DESC)"
    )
    # Mẫu nhân viên tự tạo KHÔNG dùng ngay: nằm chờ admin kiểm tra/duyệt
    # cuối cùng. 5 khung giữ tạm để admin xem đúng người/đủ chất lượng;
    # duyệt xong (hoặc không duyệt) là xoá ảnh, chỉ còn mẫu nhận diện
    # mã hoá ở FaceCheck.
    execute(
        """
        CREATE TABLE IF NOT EXISTS face_template_requests (
            id              BIGSERIAL PRIMARY KEY,
            employee_code   VARCHAR(32) NOT NULL,
            employee_name   TEXT        NOT NULL DEFAULT '',
            department      TEXT        NOT NULL DEFAULT '',
            images          TEXT        NOT NULL DEFAULT '',
            status          VARCHAR(16) NOT NULL DEFAULT 'pending',
            note            TEXT        NOT NULL DEFAULT '',
            created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
            reviewed_by     VARCHAR(32) NOT NULL DEFAULT '',
            reviewed_at     TIMESTAMPTZ NULL
        )
        """
    )
    execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS ux_face_req_pending "
        "ON face_template_requests (employee_code) WHERE status = 'pending'"
    )
    _tables_ready = True


def _auth_user(
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
) -> dict:
    return verify_session(x_user_code, x_user_role, x_user_dept, x_user_token)


def _emp_info(employee_code: str, fallback_dept: str = ""):
    row = fetchone(
        "SELECT full_name, department FROM employees WHERE employee_code = :c",
        {"c": employee_code},
    )
    if row:
        return (row.get("full_name") or employee_code), (row.get("department") or fallback_dept or "")
    return employee_code, (fallback_dept or "")


def _haversine_m(lat1, lng1, lat2, lng2) -> float:
    r = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return r * 2 * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1 - a)))


def _parse_client_time(value: Optional[str]):
    """Thời điểm quét do máy gửi; chỉ nhận nếu lệch giờ server <= 10 phút."""
    if not value:
        return None
    try:
        dt = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=VN_TZ)
        if abs((datetime.now(timezone.utc) - dt.astimezone(timezone.utc)).total_seconds()) > 600:
            return None
        return dt
    except Exception:
        return None


def _facecheck_config():
    url = (os.getenv("FACECHECK_INTERNAL_URL") or "").strip()
    token = (os.getenv("FACECHECK_INTERNAL_TOKEN") or "").strip()
    if url and token:
        return url.rstrip("/"), token
    for cand in (
        Path("/app/storage/facecheck_internal.json"),
        Path(__file__).resolve().parents[2] / "storage" / "facecheck_internal.json",
    ):
        try:
            if cand.is_file():
                data = json.loads(cand.read_text(encoding="utf-8"))
                return str(data.get("url") or "").rstrip("/"), str(data.get("token") or "")
        except Exception:
            log.exception("Không đọc được cấu hình FaceCheck nội bộ")
    return "", ""


def _facecheck_call(path: str, payload: Optional[dict] = None, method: str = "POST") -> dict:
    url, token = _facecheck_config()
    if not url or not token:
        raise HTTPException(503, "Chưa cấu hình máy nhận diện khuôn mặt. Liên hệ IT.")
    data = json.dumps(payload or {}).encode() if method == "POST" else None
    req = urllib.request.Request(
        url + path,
        data=data,
        method=method,
        headers={"Content-Type": "application/json", "X-Face-Internal-Token": token},
    )
    try:
        with urllib.request.urlopen(req, timeout=25) as resp:
            return json.loads(resp.read().decode())
    except urllib.error.HTTPError as e:
        try:
            body = json.loads(e.read().decode())
            msg = body.get("message") or "Máy nhận diện khuôn mặt từ chối yêu cầu"
        except Exception:
            msg = "Máy nhận diện khuôn mặt từ chối yêu cầu"
        log.warning("FaceCheck %s HTTP %s: %s", path, e.code, msg)
        raise HTTPException(e.code if e.code in (400, 404, 409, 422) else 502, msg)
    except Exception:
        log.exception("Không gọi được FaceCheck nội bộ %s", path)
        raise HTTPException(502, "Không kết nối được máy nhận diện khuôn mặt. Thử lại sau ít phút.")


_PASSIVE_ERROR = "Chưa thấy người thật. Giữ mặt trong khung rồi thử lại."


def _identify_motion(code: str, images: List[str], challenge: str) -> dict:
    if (challenge not in ("", "passive") or len(images) != 7
            or any(not 100 <= len(frame) <= 900000 for frame in images)
            or len(set(images)) != 7):
        raise HTTPException(422, _PASSIVE_ERROR)
    try:
        result = _facecheck_call("/api/internal/identify", {
            "code": str(code), "images": images, "challenge": "passive",
        })
    except HTTPException as exc:
        if exc.status_code == 422 and "quay mặt" in str(exc.detail).lower():
            raise HTTPException(422, _PASSIVE_ERROR) from exc
        raise
    if result.get("ok") is False or result.get("live") is not True:
        raise HTTPException(422, _PASSIVE_ERROR)
    return result


class FaceCheckBody(BaseModel):
    action: str = Field(default="auto")  # auto | in | out
    images: List[str] = Field(default_factory=list, max_length=7)
    challenge: str = ""
    latitude: float
    longitude: float
    accuracy: Optional[float] = None
    office_id: Optional[int] = None  # cũ: backend tự xác định điểm gần nhất theo toạ độ quét
    captured_at: Optional[str] = None  # ISO thời điểm chụp khung mặt trên máy
    gps_captured_at: Optional[str] = None  # ISO timestamp của fix GPS tại nơi quét


class FaceEnrollBody(BaseModel):
    code: str = Field(..., min_length=1, max_length=24)
    name: str = Field(..., min_length=1, max_length=100)
    consent: bool = False
    replace: bool = False
    images: List[str] = Field(..., min_length=5, max_length=5)


def _serialize(row: dict) -> dict:
    if not row:
        return None
    out = dict(row)
    for k in ("created_at", "captured_at", "gps_captured_at"):
        v = out.get(k)
        if isinstance(v, datetime):
            out[k] = v.isoformat()
    for k in ("score", "latitude", "longitude", "accuracy", "distance_m"):
        if out.get(k) is not None:
            out[k] = float(out[k])
    return out


@router.get("/state")
def face_state(
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    ensure_face_tables()
    user = _auth_user(x_user_code, x_user_role, x_user_dept, x_user_token)
    emp_code = user["user_code"]
    today_vn = datetime.now(VN_TZ).strftime("%Y-%m-%d")
    rows = fetchall(
        """
        SELECT * FROM face_attendance_records
        WHERE employee_code = :c
          AND (created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date = CAST(:d AS date)
        ORDER BY created_at DESC
        """,
        {"c": emp_code, "d": today_vn},
    )
    if user.get("user_role") == "admin":
        return {"ok": True, "today": [_serialize(r) for r in rows]}
    return {"ok": True, "today": [
        {"id": r["id"], "action": r["action"],
         "created_at": _serialize(r)["created_at"],
         "office_name": r.get("office_name") or ""}
        for r in rows
    ]}


@router.post("/check")
def face_check(
    body: FaceCheckBody,
    x_gf_client_platform: Optional[str] = Header(None, alias="X-GF-Client-Platform"),
    user_agent: Optional[str] = Header(None, alias="User-Agent"),
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    ensure_face_tables()
    user = _auth_user(x_user_code, x_user_role, x_user_dept, x_user_token)
    emp_code = user["user_code"]
    emp_name, emp_dept = _emp_info(emp_code, user.get("user_dept") or "")
    action_req = (body.action or "auto").strip().lower()
    if action_req not in ("auto", "in", "out"):
        raise HTTPException(400, "Thao tác phải là auto, in hoặc out")
    if not (-90 <= body.latitude <= 90 and -180 <= body.longitude <= 180):
        raise HTTPException(400, "Toạ độ GPS không hợp lệ")

    latest = _latest_request(emp_code)
    if latest and latest["status"] != "approved":
        raise HTTPException(403, "Dữ liệu xác thực chưa được duyệt.")

    # Verify 1:1 theo ma dang nhap (khong identify 1:N): hai mau cung
    # mot khuon mat (vd 10135 + 10474) bi 1:N tu choi "hai mau qua giong"
    # du nhan vien da co mau duyet. Gui code de FaceCheck doi chieu dung
    # mau cua nguoi dang dang nhap, giong duong ve tinh.
    ident = _identify_motion(emp_code, body.images, body.challenge)
    identified_code = str(ident.get("code") or "")
    identified_name = str(ident.get("name") or identified_code)
    score = ident.get("score")

    is_admin = user.get("user_role") == "admin"
    if identified_code != str(emp_code):
        raise HTTPException(
            403,
            f"Khuôn mặt không khớp tài khoản đang đăng nhập ({emp_code}). Không ghi chấm công.",
        )

    # Điểm chấm công theo TOẠ ĐỘ NƠI QUÉT MẶT (không theo lựa chọn trên
    # màn hình): điểm được gán cho nhân viên, chưa gán thì mọi điểm chuẩn;
    # lấy điểm gần nhất, trong bán kính thì phiên GPS ghi điểm đó.
    loc_rows = fetchall(
        """
        SELECT l.id, l.name, l.lat, l.lng, l.radius_m
        FROM gps_user_offices uo
        JOIN attendance_locations l ON l.id = uo.location_id
        WHERE uo.employee_code = :c
        """,
        {"c": emp_code},
    )
    if not loc_rows:
        loc_rows = fetchall(
            "SELECT id, name, lat, lng, radius_m FROM attendance_locations"
        )
    office_id = None
    office_name = ""
    distance_m = None
    radius_m = None
    in_radius = False
    for loc in loc_rows:
        d = _haversine_m(body.latitude, body.longitude, float(loc["lat"]), float(loc["lng"]))
        if distance_m is None or d < distance_m:
            distance_m = d
            office_id = loc["id"]
            office_name = loc["name"]
            radius_m = int(loc.get("radius_m") or 200)
    if distance_m is not None and radius_m is not None:
        in_radius = distance_m <= radius_m

    # Thời điểm quét: khung mặt + fix GPS lấy song song trên máy; bản ghi
    # mặt và phiên GPS dùng chung mốc này.
    captured_at = _parse_client_time(body.captured_at)
    gps_captured_at = _parse_client_time(body.gps_captured_at)
    event_at = captured_at or gps_captured_at or datetime.now(timezone.utc)

    # VÀO/RA tự động theo phiên GPS đang mở: quét mặt là chấm GPS song
    # song nên hai nguồn luôn cùng trạng thái, không lệch theo lịch sử mặt.
    open_gps = fetchone(
        "SELECT id, office_name, note FROM gps_attendance "
        "WHERE employee_code = :c AND check_out IS NULL ORDER BY check_in DESC LIMIT 1",
        {"c": emp_code},
    )
    if action_req == "auto":
        action = "out" if open_gps else "in"
    else:
        action = action_req

    # Chấm GPS song song tại toạ độ nơi quét mặt — luôn mở/đóng phiên,
    # kể cả ngoài bán kính văn phòng (ghi hiện trường + khoảng cách).
    gps_synced = False
    gps_reason = ""
    gps_record_id = open_gps["id"] if open_gps else None
    try:
        if action == "in":
            if open_gps:
                gps_reason = "Đã có phiên GPS đang mở, giữ nguyên phiên"
                gps_synced = True
            else:
                if in_radius:
                    g_office_id, g_office_name = office_id, office_name
                    g_loc_type, g_worker = "office", "office"
                    g_note = f"FaceCheck + GPS tại {office_name}"
                    gps_reason = f"Đã mở phiên GPS tại {office_name}"
                else:
                    g_office_id, g_office_name = None, ""
                    g_loc_type, g_worker = "outlet", "field"
                    g_note = "FaceCheck + GPS tại nơi quét mặt"
                    gps_reason = "Đã mở phiên GPS tại nơi quét mặt"
                grow = fetchone_commit(
                    """
                    INSERT INTO gps_attendance (
                        employee_code, employee_name, department,
                        office_id, office_name, check_in, status,
                        location_type, worker_type,
                        check_in_lat, check_in_lng, check_in_accuracy,
                        note, is_auto, device_platform, device_info
                    ) VALUES (
                        :emp_code, :emp_name, :dept,
                        :office_id, :office_name, :event_at, 'present',
                        :loc_type, :worker,
                        :lat, :lng, :acc,
                        :note, FALSE, :platform, :device_info
                    ) RETURNING id
                    """,
                    {
                        "emp_code": emp_code,
                        "emp_name": emp_name,
                        "dept": emp_dept,
                        "office_id": g_office_id,
                        "office_name": g_office_name,
                        "event_at": event_at,
                        "loc_type": g_loc_type,
                        "worker": g_worker,
                        "lat": body.latitude,
                        "lng": body.longitude,
                        "acc": body.accuracy,
                        "note": g_note,
                        "platform": (x_gf_client_platform or "").strip().lower()[:32],
                        "device_info": (user_agent or "")[:240],
                    },
                )
                gps_record_id = grow["id"] if grow else None
                gps_synced = True
        else:  # out
            if open_gps:
                fetchone_commit(
                    """
                    UPDATE gps_attendance
                    SET check_out = :event_at,
                        check_out_lat = :lat,
                        check_out_lng = :lng,
                        check_out_accuracy = :acc,
                        firestore_synced = FALSE,
                        updated_at = now()
                    WHERE id = :id RETURNING id
                    """,
                    {"id": open_gps["id"], "event_at": event_at,
                     "lat": body.latitude, "lng": body.longitude, "acc": body.accuracy},
                )
                gps_synced = True
                gps_reason = "Đã đóng phiên GPS tại nơi quét mặt"
            else:
                gps_reason = "Không có phiên GPS đang mở để đóng"
    except Exception:
        log.exception("Chấm GPS song song khi quét khuôn mặt lỗi")
        gps_synced = False
        gps_reason = "Chấm GPS song song lỗi, đã ghi khuôn mặt + toạ độ nơi quét"

    row = fetchone_commit(
        """
        INSERT INTO face_attendance_records (
            employee_code, employee_name, department,
            identified_code, identified_name, action, score,
            latitude, longitude, accuracy,
            office_id, office_name, distance_m,
            gps_synced, gps_reason, source, device_platform,
            captured_at, gps_captured_at, created_at
        ) VALUES (
            :emp_code, :emp_name, :dept,
            :identified_code, :identified_name, :action, :score,
            :lat, :lng, :acc,
            :office_id, :office_name, :distance_m,
            :gps_synced, :gps_reason, 'face+gps', :platform,
            :captured_at, :gps_captured_at, :event_at
        ) RETURNING *
        """,
        {
            "emp_code": emp_code,
            "emp_name": emp_name,
            "dept": emp_dept,
            "identified_code": identified_code,
            "identified_name": identified_name,
            "action": action,
            "score": score,
            "lat": body.latitude,
            "lng": body.longitude,
            "acc": body.accuracy,
            "office_id": office_id,
            "office_name": office_name,
            "distance_m": distance_m,
            "gps_synced": gps_synced,
            "gps_reason": gps_reason,
            "platform": (x_gf_client_platform or "").strip().lower()[:32],
            "captured_at": captured_at,
            "gps_captured_at": gps_captured_at,
            "event_at": event_at,
        },
    )
    now_vn = event_at.astimezone(VN_TZ)
    # Nhân viên chỉ nhận đủ cho popup thành công: IN/OUT, vị trí văn
    # phòng, ngày giờ. Chi tiết (điểm, toạ độ, khoảng cách, lý do GPS)
    # chỉ admin xem trong Cài đặt module (/admin/records).
    out = {
        "ok": True,
        "message": f"Chấm công {'IN' if action == 'in' else 'OUT'} thành công lúc {now_vn.strftime('%H:%M:%S')} ngày {now_vn.strftime('%d/%m/%Y')}",
        "action": action,
        "office_name": office_name if in_radius else "",
        "in_radius": in_radius,
        "gps_synced": gps_synced,
        "event_at": event_at.isoformat(),
    }
    if is_admin:
        out.update({
            "identified_code": identified_code,
            "identified_name": identified_name,
            "score": score,
            "latitude": body.latitude,
            "longitude": body.longitude,
            "accuracy": body.accuracy,
            "office_name": office_name,
            "distance_m": round(distance_m) if distance_m is not None else None,
            "gps_reason": gps_reason,
            "gps_record_id": gps_record_id,
            "record": _serialize(row),
        })
    return out


class FaceSelfEnrollBody(BaseModel):
    consent: bool = False
    images: List[str] = Field(..., min_length=5, max_length=5)


def _has_template(employee_code: str):
    """True/False theo danh sách mẫu FaceCheck; None khi không hỏi được."""
    try:
        data = _facecheck_call("/api/internal/templates", method="GET")
    except HTTPException:
        return None
    templates = data.get("templates") if isinstance(data, dict) else None
    if not isinstance(templates, list):
        return None
    return any(str(t.get("code") or "").strip() == str(employee_code).strip()
               for t in templates if isinstance(t, dict))


def _latest_request(employee_code: str):
    ensure_face_tables()
    return fetchone(
        "SELECT id, status, note, created_at, reviewed_by, reviewed_at "
        "FROM face_template_requests WHERE employee_code = :c "
        "ORDER BY created_at DESC LIMIT 1",
        {"c": str(employee_code).strip()},
    )


@router.get("/my-template")
def my_template(
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    user = _auth_user(x_user_code, x_user_role, x_user_dept, x_user_token)
    has = _has_template(user["user_code"])
    req = _latest_request(user["user_code"])
    if has is True:
        status = "approved"
    elif req and req.get("status") == "pending":
        status = "pending"
    elif req and req.get("status") == "rejected":
        status = "rejected"
    elif has is None:
        status = "unknown"
    else:
        status = "none"
    out = {"ok": True, "employee_code": user["user_code"],
           "has_template": has, "status": status}
    if req:
        out["request"] = {
            "id": req.get("id"), "status": req.get("status"),
            "note": req.get("note") or "",
            "created_at": req["created_at"].isoformat() if isinstance(req.get("created_at"), datetime) else req.get("created_at"),
        }
    return out


@router.post("/self-enroll")
def self_enroll(
    body: FaceSelfEnrollBody,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    """Nhân viên tự tạo mẫu -> gửi chờ ADMIN kiểm tra duyệt cuối cùng.

    Chưa duyệt thì chưa có mẫu chính thức, chưa chấm IN/OUT được.
    """
    ensure_face_tables()
    user = _auth_user(x_user_code, x_user_role, x_user_dept, x_user_token)
    if not body.consent:
        raise HTTPException(400, "Cần đồng ý cập nhật dữ liệu xác thực khuôn mặt của chính bạn trước khi gửi")
    has = _has_template(user["user_code"])
    if has is True:
        raise HTTPException(409, "Bạn đã có dữ liệu xác thực. Cần cập nhật lại thì liên hệ quản trị.")
    if has is None:
        raise HTTPException(502, "Chưa kiểm tra được dữ liệu xác thực hiện có. Thử lại sau ít phút.")
    for img in body.images:
        if not isinstance(img, str) or len(img) < 1000 or len(img) > 700000:
            raise HTTPException(400, "Khung xác thực không hợp lệ. Quay lại video xác thực.")
    name, dept = _emp_info(user["user_code"], user.get("user_dept") or "")
    try:
        row = fetchone_commit(
            "INSERT INTO face_template_requests "
            "(employee_code, employee_name, department, images, status) "
            "VALUES (:c, :n, :d, :i, 'pending') RETURNING id, created_at",
            {"c": user["user_code"], "n": name, "d": dept,
             "i": json.dumps(body.images)},
        )
    except Exception:
        raise HTTPException(409, "Dữ liệu đang chờ duyệt. Bạn có thể chấm công sau khi được duyệt.")
    return {"ok": True, "status": "pending", "request_id": (row or {}).get("id"),
            "message": "Đã gửi dữ liệu xác thực. Chờ admin kiểm tra duyệt, duyệt xong mới chấm IN/OUT được."}


def _require_admin(user: dict) -> None:
    if user.get("user_role") != "admin":
        raise HTTPException(403, "Chỉ admin mới kiểm tra duyệt dữ liệu xác thực")


@router.get("/admin/template-requests")
def admin_template_requests(
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    ensure_face_tables()
    user = _auth_user(x_user_code, x_user_role, x_user_dept, x_user_token)
    _require_admin(user)
    rows = fetchall(
        "SELECT id, employee_code, employee_name, department, images, status, created_at "
        "FROM face_template_requests WHERE status = 'pending' "
        "ORDER BY created_at ASC LIMIT 50",
        {},
    )
    out = []
    for r in rows:
        try:
            images = json.loads(r.get("images") or "[]")
        except Exception:
            images = []
        out.append({
            "id": r.get("id"), "employee_code": r.get("employee_code"),
            "employee_name": r.get("employee_name"), "department": r.get("department"),
            "status": r.get("status"), "images": images,
            "created_at": r["created_at"].isoformat() if isinstance(r.get("created_at"), datetime) else r.get("created_at"),
        })
    return {"ok": True, "requests": out}


class FaceReviewBody(BaseModel):
    note: str = Field(default="", max_length=300)



def _already_reviewed(request_id: int):
    """Yêu cầu đã được duyệt/không duyệt rồi (bấm đúp, hai phiên admin,
    danh sách cũ trên điện thoại): trả trạng thái thật thay vì 404 để
    giao diện làm mới danh sách, không kẹt lỗi 'Không còn dữ liệu...'."""
    req = fetchone(
        "SELECT id, employee_code, employee_name, status, note "
        "FROM face_template_requests WHERE id = :id",
        {"id": request_id},
    )
    if not req:
        raise HTTPException(404, "Không tìm thấy dữ liệu chờ duyệt này. Danh sách đã làm mới, kiểm tra lại.")
    if req.get("status") == "approved":
        msg = (f"Dữ liệu xác thực {req['employee_name']} ({req['employee_code']}) "
               "đã được duyệt rồi. Danh sách chờ duyệt đã làm mới.")
    elif req.get("status") == "rejected":
        msg = (f"Dữ liệu xác thực {req['employee_name']} ({req['employee_code']}) "
               "đã không duyệt rồi, nhân viên cập nhật lại. Danh sách chờ duyệt đã làm mới.")
    else:
        msg = "Dữ liệu này đã được xử lý rồi. Danh sách chờ duyệt đã làm mới."
    return {"ok": True, "status": req.get("status"), "already_processed": True,
            "employee_code": req.get("employee_code"), "message": msg}


@router.post("/admin/template-requests/{request_id}/approve")
def admin_approve_template(
    request_id: int,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    """Admin kiểm tra 5 khung xong mới duyệt: lúc này mới lưu mẫu chính
    thức vào máy nhận diện, rồi xoá ảnh chờ duyệt."""
    ensure_face_tables()
    user = _auth_user(x_user_code, x_user_role, x_user_dept, x_user_token)
    _require_admin(user)
    # Lock before calling FaceCheck, including across worker processes.
    with SessionLocal() as session:
        req = session.execute(text(
            "SELECT * FROM face_template_requests WHERE id = :id FOR UPDATE"
        ), {"id": request_id}).mappings().first()
        if req and req["status"] == "pending":
            return _approve_locked(session, req, user)
    return _already_reviewed(request_id)


def _approve_locked(session, req, user):
    request_id = req["id"]
    try:
        images = json.loads(req.get("images") or "[]")
    except Exception:
        images = []
    if len(images) != 5:
        raise HTTPException(422, "Dữ liệu chờ duyệt thiếu khung hình, yêu cầu nhân viên cập nhật lại")
    try:
        result = _facecheck_call(
            "/api/internal/enroll",
            {"code": req["employee_code"], "name": req["employee_name"],
             "consent": True, "replace": True, "images": images},
        )
    except HTTPException as exc:
        # Khung xác thực không dùng được (không thấy khuôn mặt rõ): giữ
        # 'pending' thì nhân viên kẹt vĩnh viễn, không gửi lại được.
        # Chuyển không duyệt kèm lý do để nhân viên cập nhật lại dữ liệu xác thực ngay.
        if exc.status_code in (400, 422):
            note = ("Khung xác thực không thấy khuôn mặt rõ nên chưa duyệt được. "
                    "Cập nhật lại dữ liệu xác thực: đủ sáng, mặt trọn trong khung oval, "
                    "không bị che, quay đủ 5 góc theo hướng dẫn.")
            session.execute(text(
                "UPDATE face_template_requests SET status = 'rejected', images = '', "
                "note = :note, reviewed_by = :by, reviewed_at = now() "
                "WHERE id = :id AND status = 'pending'"),
                {"note": note, "by": user["user_code"], "id": request_id},
            )
            session.commit()
            log.warning("Duyệt dữ liệu %s không được (%s), đã chuyển không duyệt để lấy lại",
                        req["employee_code"], exc.detail)
            raise HTTPException(422, f"Chưa duyệt được dữ liệu xác thực {req['employee_name']} "
                                     f"({req['employee_code']}): {note}")
        raise
    session.execute(text(
        "UPDATE face_template_requests SET status = 'approved', images = '', "
        "reviewed_by = :by, reviewed_at = now() WHERE id = :id AND status = 'pending'"),
        {"by": user["user_code"], "id": request_id},
    )
    session.commit()
    return {"ok": True, "status": "approved",
            "employee_code": req["employee_code"],
            "message": f"Đã duyệt dữ liệu xác thực {req['employee_name']} ({req['employee_code']})",
            "enroll": result}


@router.post("/admin/template-requests/{request_id}/reject")
def admin_reject_template(
    request_id: int,
    body: FaceReviewBody,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    ensure_face_tables()
    user = _auth_user(x_user_code, x_user_role, x_user_dept, x_user_token)
    _require_admin(user)
    req = fetchone(
        "SELECT id, employee_code, employee_name FROM face_template_requests "
        "WHERE id = :id AND status = 'pending'",
        {"id": request_id},
    )
    if not req:
        return _already_reviewed(request_id)
    if not (body.note or "").strip():
        raise HTTPException(400, "Nhập lý do không duyệt — nhân viên sẽ thấy lý do này để cập nhật lại dữ liệu xác thực.")
    updated = fetchone_commit(
        "UPDATE face_template_requests SET status = 'rejected', images = '', "
        "note = :note, reviewed_by = :by, reviewed_at = now() "
        "WHERE id = :id AND status = 'pending' RETURNING id",
        {"note": (body.note or "").strip(), "by": user["user_code"], "id": request_id},
    )
    if not updated:
        return _already_reviewed(request_id)
    return {"ok": True, "status": "rejected",
            "employee_code": req["employee_code"],
            "message": f"Đã không duyệt dữ liệu xác thực {req['employee_name']} ({req['employee_code']}), nhân viên cập nhật lại"}


@router.get("/admin/templates")
def admin_templates(
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    user = _auth_user(x_user_code, x_user_role, x_user_dept, x_user_token)
    _require_admin(user)
    return _facecheck_call("/api/internal/templates", method="GET")


@router.post("/admin/enroll")
def admin_enroll(
    body: FaceEnrollBody,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    user = _auth_user(x_user_code, x_user_role, x_user_dept, x_user_token)
    _require_admin(user)
    return _facecheck_call(
        "/api/internal/enroll",
        {
            "code": body.code.strip(),
            "name": body.name.strip(),
            "consent": body.consent,
            "replace": body.replace,
            "images": body.images,
        },
    )


@router.get("/admin/records")
def admin_records(
    limit: int = Query(100, ge=1, le=300),
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    ensure_face_tables()
    user = _auth_user(x_user_code, x_user_role, x_user_dept, x_user_token)
    _require_admin(user)
    rows = fetchall(
        "SELECT * FROM face_attendance_records ORDER BY created_at DESC LIMIT :limit",
        {"limit": limit},
    )
    return {"ok": True, "records": [_serialize(r) for r in rows]}

@router.get("/admin/template-status")
def admin_template_status(
    q: str = Query("", max_length=100),
    status: str = Query("all", max_length=20),
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    """Danh sách admin: mọi nhân viên + trạng thái dữ liệu xác thực.

    Nguồn: module Nhân viên (employees) là danh sách gốc; mẫu đã duyệt
    theo FaceCheck (kèm source mail/legacy-aws); chờ/không duyệt theo
    yêu cầu mới nhất. Tìm theo mã/tên/phòng, lọc theo trạng thái.
    """
    ensure_face_tables()
    user = _auth_user(x_user_code, x_user_role, x_user_dept, x_user_token)
    _require_admin(user)
    templates = {}
    facecheck_ok = True
    try:
        data = _facecheck_call("/api/internal/templates", method="GET")
        for t in (data.get("templates") or []):
            if isinstance(t, dict) and t.get("code"):
                templates[str(t["code"]).strip()] = t
    except HTTPException:
        facecheck_ok = False
    latest = {}
    for r in fetchall(
        "SELECT DISTINCT ON (employee_code) employee_code, status, note, "
        "created_at, reviewed_at FROM face_template_requests "
        "ORDER BY employee_code, created_at DESC", {}):
        latest[str(r["employee_code"]).strip()] = r
    employees = fetchall(
        "SELECT id, employee_code, full_name, department, position, status "
        "FROM employees WHERE employee_code IS NOT NULL AND employee_code <> '' "
        "ORDER BY department, full_name", {})
    needle = (q or "").strip().lower()
    want = (status or "all").strip().lower()
    items, counts = [], {"approved": 0, "pending": 0, "rejected": 0, "none": 0, "unknown": 0}
    for e in employees:
        code = str(e["employee_code"]).strip()
        tpl = templates.get(code)
        req = latest.get(code)
        if tpl:
            st = "approved"
        elif req and req.get("status") == "pending":
            st = "pending"
        elif req and req.get("status") == "rejected":
            st = "rejected"
        elif not facecheck_ok:
            st = "unknown"
        else:
            st = "none"
        counts[st] = counts.get(st, 0) + 1
        if want != "all" and st != want:
            continue
        hay = f"{e['id']} {code} {e.get('full_name') or ''} {e.get('department') or ''}".lower()
        if needle and needle not in hay:
            continue
        updated = (tpl or {}).get("updated_at") or (
            req["reviewed_at"].isoformat() if req and isinstance(req.get("reviewed_at"), datetime)
            else req["created_at"].isoformat() if req and isinstance(req.get("created_at"), datetime)
            else None)
        items.append({
            "employee_code": code,
            "employee_name": e.get("full_name") or code,
            "department": e.get("department") or "",
            "position": e.get("position") or "",
            "employee_status": e.get("status") or "active",
            "face_status": st,
            "source": (tpl or {}).get("source") or "",
            "updated_at": updated,
            "note": (req or {}).get("note") or "",
        })
    return {"ok": True, "total": len(employees), "counts": counts,
            "facecheck_ok": facecheck_ok, "items": items}

