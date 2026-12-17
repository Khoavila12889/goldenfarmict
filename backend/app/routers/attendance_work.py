"""Module Bảng công / Ca làm việc / Cài đặt chấm công (nâng cấp /attendance).

Bổ sung trên nền module chấm công hiện có, KHÔNG sửa luồng ghi nhận:
- GPS check-in/check-out/ping (gps_attendance), địa điểm chuẩn và cơ chế
  tách nguồn GPS | Zalo | WhatsApp giữ nguyên; module này chỉ ĐỌC sự kiện
  thô của từng nguồn rồi tổng hợp thành bảng công theo ngày.
- Bảng riêng tiền tố att_*: att_shifts (ca), att_settings (OT/quy tắc/lịch),
  att_holidays (ngày lễ), att_shift_assignments (ca phòng ban/khối/nhân
  viên), att_shift_roster (lịch xoay ca theo ngày), att_daily (snapshot +
  điều chỉnh thủ công), att_daily_history (lịch sử sửa).
- Phân ca ưu tiên: roster theo ngày > ca nhân viên (effective_from/to) >
  ca phòng ban > ca khối (phòng ban thuộc khối khai trong settings).
- Engine: 1 dòng / nhân viên / ngày công (work_date). Ca đêm qua ngày:
  check-out rạng sáng hôm sau ghép về work_date tối hôm trước theo punch
  window (check-in sớm tối đa / check-out muộn tối đa của ca).
- Seed mặc định HC/CA1/CA2/CA3 + settings, KHÔNG tự gán ca cho nhân viên;
  HR gán tại tab Phân ca. Chưa gán ca thì dòng công gắn "Chưa gán ca".
- Quyền: xem cần attendance can_view; sửa settings/phân ca/override/tính
  lại cần admin hoặc attendance.can_edit.
"""
import io
import json
from datetime import date, datetime, time, timedelta
from typing import Optional
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from ..core.db import execute, fetchall, fetchone, fetchone_commit
from .attendance import (
    VN_TZ, _EVENT_COLS, _JOINS, _UNION, _auth, _load_locations,
    _match_location, _norm_source, _parse_day, _require_attendance_edit,
)

router = APIRouter(prefix="/api/attendance/work", tags=["attendance-work"])

MAX_RANGE_DAYS = 62
BLOCKS = ("office", "factory")
BLOCK_LABELS = {"office": "Văn phòng", "factory": "Xưởng sản xuất"}

DEFAULT_SETTINGS = {
    # Tăng ca
    "ot_mode": "auto",               # auto | manual (duyệt thủ công)
    "ot_early": False,               # tính OT khi đi sớm trước ca
    "ot_min_minutes": 30,            # ngưỡng tối thiểu mới tính OT
    "ot_round_block": 15,            # làm tròn xuống theo block phút
    "ot_max_minutes_per_day": 0,     # 0 = không giới hạn (chỉ cảnh báo khi >0)
    "ot_factor_normal": 1.5,
    "ot_factor_weekend": 2.0,
    "ot_factor_holiday": 3.0,
    "night_factor": 0.3,             # hệ số phụ cấp đêm cộng thêm
    "night_start": "22:00",
    "night_end": "06:00",
    # Quy tắc ghép sự kiện
    "pairing": "first_last",         # First Check-in / Last Check-out
    "require_valid_location": False, # bắt buộc địa điểm chuẩn mới tính công
    # Lịch làm việc theo khối: isoweekday 1=T2 .. 7=CN
    "workdays_office": [1, 2, 3, 4, 5],
    "half_days_office": [6],         # sáng thứ 7
    "workdays_factory": [1, 2, 3, 4, 5, 6],
    "half_days_factory": [],
    # Phòng ban thuộc khối nào (để áp ca mặc định theo khối)
    "dept_blocks": {},
}

SEED_SHIFTS = [
    # code, name, block, start, end, overnight, break_start, break_end,
    # break_minutes, deduct, early_in, late_out, std_hours, late_grace,
    # early_grace, full_min, half_min
    ("HC", "Hành chính", "office", "08:00", "17:00", False, "12:00", "13:00",
     60, True, 60, 240, 8.0, 10, 5, 7.0, 3.5),
    ("CA1", "Ca 1 (sáng)", "factory", "06:00", "14:00", False, "10:00", "10:30",
     30, True, 60, 240, 7.5, 5, 5, 7.0, 3.5),
    ("CA2", "Ca 2 (chiều)", "factory", "14:00", "22:00", False, "18:00", "18:30",
     30, True, 60, 240, 7.5, 5, 5, 7.0, 3.5),
    ("CA3", "Ca 3 (đêm)", "factory", "22:00", "06:00", True, "02:00", "02:30",
     30, True, 60, 240, 7.5, 5, 5, 7.0, 3.5),
]

_tables_ready = False


def ensure_work_tables():
    global _tables_ready
    if _tables_ready:
        return
    execute("""
        CREATE TABLE IF NOT EXISTS att_shifts (
            id BIGSERIAL PRIMARY KEY,
            code VARCHAR(20) UNIQUE NOT NULL,
            name TEXT NOT NULL,
            block VARCHAR(20) NOT NULL DEFAULT 'office',
            start_time VARCHAR(5) NOT NULL,
            end_time VARCHAR(5) NOT NULL,
            is_overnight BOOLEAN NOT NULL DEFAULT FALSE,
            break_start VARCHAR(5),
            break_end VARCHAR(5),
            break_minutes INTEGER NOT NULL DEFAULT 0,
            deduct_break BOOLEAN NOT NULL DEFAULT TRUE,
            early_checkin_minutes INTEGER NOT NULL DEFAULT 60,
            late_checkout_minutes INTEGER NOT NULL DEFAULT 240,
            standard_hours DOUBLE PRECISION NOT NULL DEFAULT 8,
            late_grace_minutes INTEGER NOT NULL DEFAULT 5,
            early_grace_minutes INTEGER NOT NULL DEFAULT 5,
            full_day_min_hours DOUBLE PRECISION NOT NULL DEFAULT 7,
            half_day_min_hours DOUBLE PRECISION NOT NULL DEFAULT 3.5,
            active BOOLEAN NOT NULL DEFAULT TRUE,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )""")
    execute("""
        CREATE TABLE IF NOT EXISTS att_settings (
            key VARCHAR(60) PRIMARY KEY,
            value JSONB NOT NULL,
            updated_by TEXT,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )""")
    execute("""
        CREATE TABLE IF NOT EXISTS att_holidays (
            id BIGSERIAL PRIMARY KEY,
            holiday_date DATE UNIQUE NOT NULL,
            name TEXT NOT NULL,
            ot_factor DOUBLE PRECISION NOT NULL DEFAULT 3.0,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )""")
    execute("""
        CREATE TABLE IF NOT EXISTS att_shift_assignments (
            id BIGSERIAL PRIMARY KEY,
            scope VARCHAR(20) NOT NULL,          -- department | block | employee
            department TEXT,
            block VARCHAR(20),
            employee_code VARCHAR(30),
            shift_id BIGINT NOT NULL REFERENCES att_shifts(id),
            effective_from DATE,
            effective_to DATE,
            created_by TEXT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )""")
    execute("""
        CREATE TABLE IF NOT EXISTS att_shift_roster (
            id BIGSERIAL PRIMARY KEY,
            employee_code VARCHAR(30) NOT NULL,
            work_date DATE NOT NULL,
            shift_id BIGINT NOT NULL REFERENCES att_shifts(id),
            created_by TEXT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            UNIQUE (employee_code, work_date)
        )""")
    execute("""
        CREATE TABLE IF NOT EXISTS att_daily (
            id BIGSERIAL PRIMARY KEY,
            employee_code VARCHAR(60) NOT NULL,
            work_date DATE NOT NULL,
            source VARCHAR(20) NOT NULL,
            computed JSONB,
            override JSONB,
            override_reason TEXT,
            updated_by TEXT,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            UNIQUE (employee_code, work_date, source)
        )""")
    execute("""
        CREATE TABLE IF NOT EXISTS att_daily_history (
            id BIGSERIAL PRIMARY KEY,
            employee_code VARCHAR(60) NOT NULL,
            work_date DATE NOT NULL,
            source VARCHAR(20) NOT NULL,
            action VARCHAR(30) NOT NULL,
            reason TEXT,
            old_value JSONB,
            new_value JSONB,
            updated_by TEXT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )""")
    # Seed ca mặc định (idempotent, không ghi đè ca HR đã sửa)
    for s in SEED_SHIFTS:
        execute("""
            INSERT INTO att_shifts (code, name, block, start_time, end_time,
                is_overnight, break_start, break_end, break_minutes,
                deduct_break, early_checkin_minutes, late_checkout_minutes,
                standard_hours, late_grace_minutes, early_grace_minutes,
                full_day_min_hours, half_day_min_hours)
            VALUES (:code, :name, :block, :start_time, :end_time,
                :is_overnight, :break_start, :break_end, :break_minutes,
                :deduct_break, :early_in, :late_out, :std_hours,
                :late_grace, :early_grace, :full_min, :half_min)
            ON CONFLICT (code) DO NOTHING
        """, {
            "code": s[0], "name": s[1], "block": s[2], "start_time": s[3],
            "end_time": s[4], "is_overnight": s[5], "break_start": s[6],
            "break_end": s[7], "break_minutes": s[8], "deduct_break": s[9],
            "early_in": s[10], "late_out": s[11], "std_hours": s[12],
            "late_grace": s[13], "early_grace": s[14], "full_min": s[15],
            "half_min": s[16],
        })
    execute("""
        INSERT INTO att_settings (key, value) VALUES ('main', CAST(:v AS jsonb))
        ON CONFLICT (key) DO NOTHING
    """, {"v": json.dumps(DEFAULT_SETTINGS)})
    _tables_ready = True


def _edit(user: dict):
    _require_attendance_edit(user, "Bạn không có quyền sửa cài đặt/phân ca chấm công")


# ---------------------------------------------------------------------------
# Settings / ca / ngày lễ — đọc
# ---------------------------------------------------------------------------

def get_settings() -> dict:
    ensure_work_tables()
    row = fetchone("SELECT value FROM att_settings WHERE key = 'main'")
    merged = dict(DEFAULT_SETTINGS)
    if row and row.get("value"):
        merged.update(row["value"] if isinstance(row["value"], dict)
                      else json.loads(row["value"]))
    return merged


def list_shifts(active_only: bool = False) -> list:
    ensure_work_tables()
    where = "WHERE active" if active_only else ""
    return fetchall(f"SELECT * FROM att_shifts {where} ORDER BY block, code")


def _shift_public(s: dict) -> dict:
    return {k: s.get(k) for k in (
        "id", "code", "name", "block", "start_time", "end_time",
        "is_overnight", "break_start", "break_end", "break_minutes",
        "deduct_break", "early_checkin_minutes", "late_checkout_minutes",
        "standard_hours", "late_grace_minutes", "early_grace_minutes",
        "full_day_min_hours", "half_day_min_hours", "active")}


@router.get("/settings")
def api_get_settings(user: dict = Depends(_auth)):
    return {
        "settings": get_settings(),
        "shifts": [_shift_public(s) for s in list_shifts()],
        "holidays": fetchall(
            "SELECT id, holiday_date::text AS holiday_date, name, ot_factor "
            "FROM att_holidays ORDER BY holiday_date"),
        "blocks": BLOCK_LABELS,
    }


class SettingsPayload(BaseModel):
    settings: dict


@router.put("/settings")
def api_put_settings(body: SettingsPayload, user: dict = Depends(_auth)):
    _edit(user)
    ensure_work_tables()
    current = get_settings()
    incoming = {k: v for k, v in (body.settings or {}).items()
                if k in DEFAULT_SETTINGS}
    if incoming.get("ot_mode") not in (None, "auto", "manual"):
        raise HTTPException(400, "ot_mode phải là auto hoặc manual")
    for k in ("workdays_office", "half_days_office",
              "workdays_factory", "half_days_factory"):
        if k in incoming:
            vals = incoming[k]
            if not isinstance(vals, list) or any(
                    not isinstance(x, int) or x < 1 or x > 7 for x in vals):
                raise HTTPException(400, f"{k} phải là danh sách thứ 1-7")
    current.update(incoming)
    execute("""
        INSERT INTO att_settings (key, value, updated_by, updated_at)
        VALUES ('main', CAST(:v AS jsonb), :by, now())
        ON CONFLICT (key) DO UPDATE
          SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by,
              updated_at = now()
    """, {"v": json.dumps(current), "by": user["user_code"]})
    return {"ok": True, "settings": current}


class ShiftPayload(BaseModel):
    code: str
    name: str
    block: str = "office"
    start_time: str
    end_time: str
    is_overnight: bool = False
    break_start: Optional[str] = None
    break_end: Optional[str] = None
    break_minutes: int = 0
    deduct_break: bool = True
    early_checkin_minutes: int = 60
    late_checkout_minutes: int = 240
    standard_hours: float = 8.0
    late_grace_minutes: int = 5
    early_grace_minutes: int = 5
    full_day_min_hours: float = 7.0
    half_day_min_hours: float = 3.5
    active: bool = True


def _validate_shift(body: ShiftPayload) -> dict:
    code = (body.code or "").strip().upper()
    if not code or len(code) > 20:
        raise HTTPException(400, "Mã ca không hợp lệ")
    if body.block not in BLOCKS:
        raise HTTPException(400, "Khối phải là office hoặc factory")
    for label, val in (("Giờ vào", body.start_time), ("Giờ ra", body.end_time),
                       ("Nghỉ từ", body.break_start), ("Nghỉ đến", body.break_end)):
        if val:
            _parse_hm(val, label)
    if body.half_day_min_hours > body.full_day_min_hours:
        raise HTTPException(400, "Ngưỡng 0.5 công không được lớn hơn ngưỡng 1.0 công")
    data = body.model_dump()
    data["code"] = code
    data["name"] = (body.name or "").strip() or code
    return data


@router.post("/shifts")
def api_create_shift(body: ShiftPayload, user: dict = Depends(_auth)):
    _edit(user)
    ensure_work_tables()
    data = _validate_shift(body)
    if fetchone("SELECT id FROM att_shifts WHERE code = :c", {"c": data["code"]}):
        raise HTTPException(400, f"Mã ca {data['code']} đã tồn tại")
    if fetchone("SELECT id FROM att_shifts WHERE LOWER(TRIM(name)) = LOWER(:n)",
                {"n": data["name"]}):
        raise HTTPException(400, f"Tên ca {data['name']} đã tồn tại")
    row = fetchone_commit("""
        INSERT INTO att_shifts (code, name, block, start_time, end_time,
            is_overnight, break_start, break_end, break_minutes, deduct_break,
            early_checkin_minutes, late_checkout_minutes, standard_hours,
            late_grace_minutes, early_grace_minutes, full_day_min_hours,
            half_day_min_hours, active)
        VALUES (:code, :name, :block, :start_time, :end_time, :is_overnight,
            :break_start, :break_end, :break_minutes, :deduct_break,
            :early_checkin_minutes, :late_checkout_minutes, :standard_hours,
            :late_grace_minutes, :early_grace_minutes, :full_day_min_hours,
            :half_day_min_hours, :active)
        RETURNING *
    """, data)
    return {"ok": True, "shift": _shift_public(row)}


@router.put("/shifts/{shift_id}")
def api_update_shift(shift_id: int, body: ShiftPayload, user: dict = Depends(_auth)):
    _edit(user)
    ensure_work_tables()
    data = _validate_shift(body)
    data["id"] = shift_id
    dup = fetchone("SELECT id FROM att_shifts WHERE code = :c AND id <> :id", data)
    if dup:
        raise HTTPException(400, f"Mã ca {data['code']} đã tồn tại")
    dup_name = fetchone(
        "SELECT id FROM att_shifts WHERE LOWER(TRIM(name)) = LOWER(:name) AND id <> :id",
        data)
    if dup_name:
        raise HTTPException(400, f"Tên ca {data['name']} đã tồn tại")
    row = fetchone_commit("""
        UPDATE att_shifts SET code=:code, name=:name, block=:block,
            start_time=:start_time, end_time=:end_time,
            is_overnight=:is_overnight, break_start=:break_start,
            break_end=:break_end, break_minutes=:break_minutes,
            deduct_break=:deduct_break,
            early_checkin_minutes=:early_checkin_minutes,
            late_checkout_minutes=:late_checkout_minutes,
            standard_hours=:standard_hours,
            late_grace_minutes=:late_grace_minutes,
            early_grace_minutes=:early_grace_minutes,
            full_day_min_hours=:full_day_min_hours,
            half_day_min_hours=:half_day_min_hours, active=:active,
            updated_at=now()
        WHERE id=:id RETURNING *
    """, data)
    if not row:
        raise HTTPException(404, "Không tìm thấy ca")
    return {"ok": True, "shift": _shift_public(row)}


@router.delete("/shifts/{shift_id}")
def api_delete_shift(shift_id: int, user: dict = Depends(_auth)):
    _edit(user)
    ensure_work_tables()
    used = fetchone("""
        SELECT (SELECT count(*) FROM att_shift_assignments WHERE shift_id=:id)
             + (SELECT count(*) FROM att_shift_roster WHERE shift_id=:id) AS c
    """, {"id": shift_id})
    if used and used["c"] > 0:
        # Đang được gán: chỉ tắt, không xoá để không mất lịch sử phân ca.
        execute("UPDATE att_shifts SET active=FALSE, updated_at=now() WHERE id=:id",
                {"id": shift_id})
        return {"ok": True, "deactivated": True,
                "message": "Ca đang được gán nên đã chuyển sang Tắt thay vì xoá"}
    execute("DELETE FROM att_shifts WHERE id=:id", {"id": shift_id})
    return {"ok": True, "deactivated": False}


class HolidayPayload(BaseModel):
    holiday_date: str
    name: str
    ot_factor: float = 3.0


@router.post("/holidays")
def api_create_holiday(body: HolidayPayload, user: dict = Depends(_auth)):
    _edit(user)
    ensure_work_tables()
    d = _parse_day(body.holiday_date, "holiday_date")
    if not d:
        raise HTTPException(400, "Thiếu ngày lễ")
    row = fetchone_commit("""
        INSERT INTO att_holidays (holiday_date, name, ot_factor)
        VALUES (:d, :name, :f)
        ON CONFLICT (holiday_date) DO UPDATE
          SET name=EXCLUDED.name, ot_factor=EXCLUDED.ot_factor
        RETURNING id, holiday_date::text AS holiday_date, name, ot_factor
    """, {"d": d, "name": (body.name or "").strip() or "Ngày lễ",
          "f": body.ot_factor})
    return {"ok": True, "holiday": row}


@router.delete("/holidays/{holiday_id}")
def api_delete_holiday(holiday_id: int, user: dict = Depends(_auth)):
    _edit(user)
    ensure_work_tables()
    execute("DELETE FROM att_holidays WHERE id=:id", {"id": holiday_id})
    return {"ok": True}


# ---------------------------------------------------------------------------
# Phân ca
# ---------------------------------------------------------------------------

@router.get("/employees")
def api_employees(user: dict = Depends(_auth)):
    ensure_work_tables()
    emps = fetchall("""
        SELECT employee_code, full_name, department FROM employees
        WHERE employee_code IS NOT NULL AND employee_code <> ''
        ORDER BY department, full_name
    """)
    depts = fetchall("""
        SELECT department, count(*) AS users FROM employees
        WHERE department IS NOT NULL AND department <> ''
        GROUP BY department ORDER BY department
    """)
    return {"employees": emps, "departments": depts}


@router.get("/assignments")
def api_list_assignments(user: dict = Depends(_auth)):
    ensure_work_tables()
    rows = fetchall("""
        SELECT a.id, a.scope, a.department, a.block, a.employee_code,
               a.shift_id, s.code AS shift_code, s.name AS shift_name,
               a.effective_from::text AS effective_from,
               a.effective_to::text AS effective_to,
               e.full_name AS employee_name
        FROM att_shift_assignments a
        JOIN att_shifts s ON s.id = a.shift_id
        LEFT JOIN employees e ON e.employee_code = a.employee_code
        ORDER BY a.scope, a.department, a.employee_code
    """)
    return {"data": rows}


class AssignmentPayload(BaseModel):
    scope: str  # department | block | employee
    department: Optional[str] = None
    block: Optional[str] = None
    departments: Optional[list] = None  # khi scope=block: phòng ban thuộc khối
    employee_code: Optional[str] = None
    shift_code: str
    effective_from: Optional[str] = None
    effective_to: Optional[str] = None


@router.post("/assignments")
def api_create_assignment(body: AssignmentPayload, user: dict = Depends(_auth)):
    _edit(user)
    ensure_work_tables()
    if body.scope not in ("department", "block", "employee"):
        raise HTTPException(400, "scope phải là department, block hoặc employee")
    shift = fetchone("SELECT id FROM att_shifts WHERE code=:c",
                     {"c": (body.shift_code or "").strip().upper()})
    if not shift:
        raise HTTPException(400, "Không tìm thấy ca")
    if body.scope == "department" and not (body.department or "").strip():
        raise HTTPException(400, "Thiếu phòng ban")
    if body.scope == "employee" and not (body.employee_code or "").strip():
        raise HTTPException(400, "Thiếu mã nhân viên")
    if body.scope == "block" and body.block not in BLOCKS:
        raise HTTPException(400, "Thiếu khối áp dụng")
    eff_from = _parse_day(body.effective_from or "", "effective_from")
    eff_to = _parse_day(body.effective_to or "", "effective_to")
    if eff_from and eff_to and eff_from > eff_to:
        raise HTTPException(400, "Ngày hiệu lực bắt đầu lớn hơn ngày kết thúc")
    row = fetchone_commit("""
        INSERT INTO att_shift_assignments
            (scope, department, block, employee_code, shift_id,
             effective_from, effective_to, created_by)
        VALUES (:scope, :department, :block, :employee_code, :shift_id,
                :eff_from, :eff_to, :by)
        RETURNING id
    """, {
        "scope": body.scope,
        "department": (body.department or "").strip() or None,
        "block": body.block if body.scope == "block" else None,
        "employee_code": (body.employee_code or "").strip() or None,
        "shift_id": shift["id"], "eff_from": eff_from, "eff_to": eff_to,
        "by": user["user_code"],
    })
    # Gán theo khối kèm danh sách phòng ban thuộc khối -> lưu vào settings
    if body.scope == "block" and body.departments:
        settings = get_settings()
        dept_blocks = dict(settings.get("dept_blocks") or {})
        for dept in body.departments:
            dept_blocks[str(dept)] = body.block
        settings["dept_blocks"] = dept_blocks
        execute("""
            INSERT INTO att_settings (key, value, updated_by, updated_at)
            VALUES ('main', CAST(:v AS jsonb), :by, now())
            ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value,
                updated_by=EXCLUDED.updated_by, updated_at=now()
        """, {"v": json.dumps(settings), "by": user["user_code"]})
    return {"ok": True, "id": row["id"]}


@router.delete("/assignments/{assignment_id}")
def api_delete_assignment(assignment_id: int, user: dict = Depends(_auth)):
    _edit(user)
    ensure_work_tables()
    execute("DELETE FROM att_shift_assignments WHERE id=:id",
            {"id": assignment_id})
    return {"ok": True}


class RosterPayload(BaseModel):
    employee_codes: list
    shift_code: str
    dates: Optional[list] = None
    date_from: Optional[str] = None
    date_to: Optional[str] = None
    weekdays: Optional[list] = None  # isoweekday lọc khi gán theo khoảng


@router.post("/roster")
def api_assign_roster(body: RosterPayload, user: dict = Depends(_auth)):
    """Gán lịch xoay ca hàng loạt: nhiều NV × nhiều ngày / khoảng ngày."""
    _edit(user)
    ensure_work_tables()
    shift = fetchone("SELECT id FROM att_shifts WHERE code=:c",
                     {"c": (body.shift_code or "").strip().upper()})
    if not shift:
        raise HTTPException(400, "Không tìm thấy ca")
    codes = [str(c).strip() for c in (body.employee_codes or []) if str(c).strip()]
    if not codes:
        raise HTTPException(400, "Chưa chọn nhân viên")
    days = []
    if body.dates:
        for raw in body.dates:
            d = _parse_day(str(raw), "dates")
            if d:
                days.append(d)
    else:
        d_from = _parse_day(body.date_from or "", "date_from")
        d_to = _parse_day(body.date_to or "", "date_to")
        if not d_from or not d_to:
            raise HTTPException(400, "Thiếu khoảng ngày gán ca")
        if d_from > d_to or (d_to - d_from).days > MAX_RANGE_DAYS:
            raise HTTPException(400, f"Khoảng gán ca tối đa {MAX_RANGE_DAYS} ngày")
        cur = d_from
        while cur <= d_to:
            if not body.weekdays or cur.isoweekday() in body.weekdays:
                days.append(cur)
            cur += timedelta(days=1)
    if not days:
        raise HTTPException(400, "Không có ngày nào để gán")
    count = 0
    for code in codes:
        for d in days:
            execute("""
                INSERT INTO att_shift_roster
                    (employee_code, work_date, shift_id, created_by)
                VALUES (:code, :d, :shift_id, :by)
                ON CONFLICT (employee_code, work_date)
                DO UPDATE SET shift_id=EXCLUDED.shift_id
            """, {"code": code, "d": d, "shift_id": shift["id"],
                  "by": user["user_code"]})
            count += 1
    return {"ok": True, "assigned": count, "employees": len(codes),
            "days": len(days)}


@router.get("/roster")
def api_list_roster(
    date_from: str = Query(""), date_to: str = Query(""),
    department: str = Query(""), user: dict = Depends(_auth),
):
    ensure_work_tables()
    d_from = _parse_day(date_from, "date_from") or date.today()
    d_to = _parse_day(date_to, "date_to") or (d_from + timedelta(days=6))
    params = {"d_from": d_from, "d_to": d_to}
    dept_clause = ""
    if department.strip():
        dept_clause = "AND e.department = :department"
        params["department"] = department.strip()
    rows = fetchall(f"""
        SELECT r.employee_code, r.work_date::text AS work_date,
               s.code AS shift_code, e.full_name AS employee_name,
               e.department
        FROM att_shift_roster r
        JOIN att_shifts s ON s.id = r.shift_id
        LEFT JOIN employees e ON e.employee_code = r.employee_code
        WHERE r.work_date BETWEEN :d_from AND :d_to {dept_clause}
        ORDER BY r.work_date, e.department, r.employee_code
        LIMIT 5000
    """, params)
    return {"data": rows, "date_from": str(d_from), "date_to": str(d_to)}


class RosterDeletePayload(BaseModel):
    employee_codes: list
    date_from: str
    date_to: str


@router.post("/roster/delete")
def api_delete_roster(body: RosterDeletePayload, user: dict = Depends(_auth)):
    _edit(user)
    ensure_work_tables()
    d_from = _parse_day(body.date_from, "date_from")
    d_to = _parse_day(body.date_to, "date_to")
    codes = [str(c).strip() for c in (body.employee_codes or []) if str(c).strip()]
    if not codes or not d_from or not d_to:
        raise HTTPException(400, "Thiếu nhân viên hoặc khoảng ngày")
    placeholders = ", ".join(f":c{i}" for i in range(len(codes)))
    params = {f"c{i}": c for i, c in enumerate(codes)}
    params.update({"d_from": d_from, "d_to": d_to})
    execute(f"""
        DELETE FROM att_shift_roster
        WHERE employee_code IN ({placeholders})
          AND work_date BETWEEN :d_from AND :d_to
    """, params)
    return {"ok": True}


# ---------------------------------------------------------------------------
# Engine tính công
# ---------------------------------------------------------------------------

def _parse_hm(value: str, label: str = "Giờ") -> time:
    try:
        h, m = str(value).strip().split(":")
        return time(int(h), int(m))
    except Exception:
        raise HTTPException(400, f"{label} phải dạng HH:MM")


def _dt_on(day: date, hm: str) -> datetime:
    return datetime.combine(day, _parse_hm(hm), tzinfo=VN_TZ)


def _minutes(a: datetime, b: datetime) -> float:
    return (b - a).total_seconds() / 60.0


def _overlap_minutes(a1, a2, b1, b2) -> float:
    start, end = max(a1, b1), min(a2, b2)
    return max(0.0, _minutes(start, end)) if end > start else 0.0


def shift_window(shift: dict, work_date: date):
    """(giờ vào chuẩn, giờ ra chuẩn) theo giờ VN; ca đêm ra hôm sau."""
    start = _dt_on(work_date, shift["start_time"])
    end_day = work_date + timedelta(days=1) if shift.get("is_overnight") else work_date
    end = _dt_on(end_day, shift["end_time"])
    if end <= start:  # dữ liệu ca chưa bật cờ qua ngày nhưng giờ ra < giờ vào
        end += timedelta(days=1)
    return start, end


def _break_window(shift: dict, work_date: date, start: datetime, end: datetime):
    if not shift.get("break_start") or not shift.get("break_end"):
        return None
    b_start = _dt_on(work_date, shift["break_start"])
    if b_start < start:  # nghỉ sau nửa đêm của ca đêm
        b_start += timedelta(days=1)
    b_end = _dt_on(b_start.date(), shift["break_end"])
    if b_end <= b_start:
        b_end += timedelta(days=1)
    return b_start, b_end


def _night_overlap_minutes(intervals, settings, around: date) -> float:
    total = 0.0
    for day_offset in (-1, 0, 1, 2):
        day = around + timedelta(days=day_offset)
        n_start = _dt_on(day, settings.get("night_start") or "22:00")
        n_end = _dt_on(day, settings.get("night_end") or "06:00")
        if n_end <= n_start:
            n_end += timedelta(days=1)
        for a1, a2 in intervals:
            total += _overlap_minutes(a1, a2, n_start, n_end)
    return total


def compute_day(shift, settings, work_date, first_in, last_out,
                in_place="", out_place="", valid_location=True,
                holiday=None):
    """Tính 1 dòng công. Hàm thuần để test độc lập với DB."""
    flags = []
    block = (shift or {}).get("block") or "office"
    weekday = work_date.isoweekday()
    workdays = settings.get(f"workdays_{block}") or [1, 2, 3, 4, 5]
    half_days = settings.get(f"half_days_{block}") or []
    is_half = weekday in half_days
    is_working = weekday in workdays or is_half
    day_type = "holiday" if holiday else ("working" if is_working else "weekend")

    result = {
        "work_date": str(work_date),
        "shift_code": (shift or {}).get("code"),
        "shift_name": (shift or {}).get("name"),
        "shift_time": (f"{shift['start_time']}–{shift['end_time']}"
                       if shift else None),
        "block": block if shift else None,
        "day_type": day_type,
        "holiday_name": (holiday or {}).get("name"),
        "first_in": first_in.isoformat() if first_in else None,
        "last_out": last_out.isoformat() if last_out else None,
        "in_place": in_place or "",
        "out_place": out_place or "",
        "late_minutes": 0, "early_minutes": 0,
        "work_minutes": None, "work_hours": None,
        "ot_minutes": 0, "ot_normal_minutes": 0, "ot_weekend_minutes": 0,
        "ot_holiday_minutes": 0, "ot_night_minutes": 0,
        "ot_factor": None, "ot_approved": settings.get("ot_mode") != "manual",
        "work_units": 0.0, "status": "", "flags": flags,
    }

    if not first_in and not last_out:
        if holiday:
            result["status"] = "Ngày nghỉ / Lễ"
        elif not is_working:
            result["status"] = "Ngày nghỉ"
        elif not shift:
            result["status"] = "Chưa gán ca"
        else:
            result["status"] = "Vắng"
        return result

    if not shift:
        flags.append("Chưa gán ca")
        if first_in and last_out and last_out > first_in:
            result["work_minutes"] = round(_minutes(first_in, last_out))
            result["work_hours"] = round(result["work_minutes"] / 60, 2)
        result["status"] = ("Thiếu Check-out" if first_in and not last_out
                            else "Thiếu Check-in" if last_out and not first_in
                            else "Chưa gán ca")
        return result

    start, end = shift_window(shift, work_date)
    if first_in:
        late = _minutes(start, first_in) - (shift.get("late_grace_minutes") or 0)
        result["late_minutes"] = int(round(late)) if late > 0 else 0
    if last_out:
        early = _minutes(last_out, end) - (shift.get("early_grace_minutes") or 0)
        result["early_minutes"] = int(round(early)) if early > 0 else 0

    if not first_in or not last_out or last_out <= first_in:
        result["status"] = "Thiếu Check-in" if not first_in else "Thiếu Check-out"
        flags.append(result["status"])
        return result

    # Giờ làm thực tế, trừ nghỉ giữa ca theo cấu hình
    work_min = _minutes(first_in, last_out)
    if shift.get("deduct_break"):
        bw = _break_window(shift, work_date, start, end)
        if bw:
            work_min -= _overlap_minutes(first_in, last_out, bw[0], bw[1])
        elif shift.get("break_minutes"):
            work_min -= min(float(shift["break_minutes"]), work_min)
    work_min = max(0.0, work_min)
    result["work_minutes"] = int(round(work_min))
    result["work_hours"] = round(work_min / 60, 2)

    # OT
    ot_intervals = []
    if day_type != "working":
        ot_intervals.append((first_in, last_out))
        ot_raw = work_min
    else:
        if last_out > end:
            ot_intervals.append((end, last_out))
        if settings.get("ot_early") and first_in < start:
            ot_intervals.append((first_in, start))
        ot_raw = sum(_minutes(a, b) for a, b in ot_intervals)
        # Trừ phần nghỉ giữa ca nếu OT kéo qua giờ nghỉ (hiếm) — bỏ qua,
        # OT sau giờ ra không giao giờ nghỉ của ca thường.
    ot_min = 0
    if ot_raw >= (settings.get("ot_min_minutes") or 0):
        block_min = settings.get("ot_round_block") or 1
        ot_min = int(ot_raw // block_min) * int(block_min)
    if ot_min > 0:
        factor_key = {"working": "ot_factor_normal",
                      "weekend": "ot_factor_weekend",
                      "holiday": "ot_factor_holiday"}[day_type]
        factor = (holiday or {}).get("ot_factor") if day_type == "holiday" else None
        result["ot_factor"] = float(factor or settings.get(factor_key) or 1.5)
        result["ot_minutes"] = ot_min
        bucket = {"working": "ot_normal_minutes",
                  "weekend": "ot_weekend_minutes",
                  "holiday": "ot_holiday_minutes"}[day_type]
        result[bucket] = ot_min
        night = _night_overlap_minutes(ot_intervals, settings, work_date)
        result["ot_night_minutes"] = int(min(night, ot_min))
        flags.append("Có OT")
        if settings.get("ot_mode") == "manual":
            flags.append("OT chờ duyệt")
        max_ot = settings.get("ot_max_minutes_per_day") or 0
        if max_ot and ot_min > max_ot:
            flags.append("OT vượt giới hạn ngày")

    # Số công quy đổi
    if day_type == "working":
        full_min = float(shift.get("full_day_min_hours") or 7)
        half_min = float(shift.get("half_day_min_hours") or 3.5)
        if is_half:
            full_min, half_min = full_min / 2, half_min / 2
        hours = work_min / 60
        if hours >= full_min:
            result["work_units"] = 0.5 if is_half else 1.0
        elif hours >= half_min:
            result["work_units"] = 0.5
        else:
            result["work_units"] = 0.0
            flags.append("Chưa đủ giờ công")
    else:
        result["work_units"] = 0.0

    if settings.get("require_valid_location") and not valid_location:
        result["work_units"] = 0.0
        flags.append("Vị trí chưa chuẩn")

    if result["late_minutes"] > 0:
        flags.append("Đi trễ")
    if result["early_minutes"] > 0:
        flags.append("Về sớm")

    if day_type == "holiday":
        result["status"] = "Ngày nghỉ / Lễ"
    elif day_type == "weekend":
        result["status"] = "Ngày nghỉ"
    elif result["late_minutes"] > 0:
        result["status"] = "Đi trễ"
    elif result["early_minutes"] > 0:
        result["status"] = "Về sớm"
    elif result["work_units"] >= (0.5 if is_half else 1.0):
        result["status"] = "Đủ công"
    else:
        result["status"] = "Thiếu công"
    return result


# ---------------------------------------------------------------------------
# Thu thập sự kiện thô theo nguồn + ghép ngày công
# ---------------------------------------------------------------------------

def _fetch_events(source: str, d_from: date, d_to: date) -> list:
    """Sự kiện checkin/checkout/vitri của MỘT nguồn, mở rộng ±1 ngày để
    ghép ca đêm. Trả list dict chuẩn hoá theo giờ VN."""
    lo = d_from - timedelta(days=1)
    hi = d_to + timedelta(days=2)
    events = []
    if source == "gps":
        rows = fetchall("""
            SELECT employee_code, employee_name, department, office_id,
                   office_name, check_in, check_out, location_type
            FROM gps_attendance
            WHERE (check_in AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
                  BETWEEN :lo AND :hi
        """, {"lo": lo, "hi": hi})
        for r in rows:
            base = {
                "employee_code": r["employee_code"],
                "employee_name": r["employee_name"] or r["employee_code"],
                "department": r["department"] or "",
                "place": r["office_name"] or "",
                "valid_location": r["office_id"] is not None,
            }
            if r["check_in"]:
                events.append({**base, "type": "checkin",
                               "at": r["check_in"].astimezone(VN_TZ)})
            if r["check_out"]:
                events.append({**base, "type": "checkout",
                               "at": r["check_out"].astimezone(VN_TZ)})
        return events

    rows = fetchall(f"""
        SELECT {_EVENT_COLS}
        FROM ({_UNION}) u
        {_JOINS}
        WHERE u.src = :src
          AND u.record_type IN ('checkin', 'checkout', 'vitri')
          AND COALESCE(u.status, '') <> 'huy'
          AND (u.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
              BETWEEN :lo AND :hi
        ORDER BY u.created_at
    """, {"src": source, "lo": lo, "hi": hi})
    locations = _load_locations()
    for r in rows:
        at = r["created_at"]
        if at.tzinfo is None:
            at = at.replace(tzinfo=VN_TZ)
        place = r["place"] or r["title"] or ""
        valid = False
        if r["lat"] is not None and r["lng"] is not None and locations:
            valid = _match_location(r["lat"], r["lng"], locations) is not None
        events.append({
            "employee_code": r["employee_code"] or r["sender_key"],
            "employee_name": r["employee_name"] or r["sender_name"],
            "department": r["employee_department"] or "",
            "place": place,
            "valid_location": valid,
            "type": r["record_type"],
            "at": at.astimezone(VN_TZ),
        })
    return events


def _load_assignment_data():
    shifts = {s["id"]: s for s in list_shifts()}
    shifts_by_code = {s["code"]: s for s in shifts.values()}
    roster = {}
    for r in fetchall("SELECT employee_code, work_date, shift_id "
                      "FROM att_shift_roster"):
        roster[(r["employee_code"], r["work_date"])] = r["shift_id"]
    assignments = fetchall("SELECT * FROM att_shift_assignments")
    employees = fetchall("""
        SELECT employee_code, full_name, department FROM employees
        WHERE employee_code IS NOT NULL AND employee_code <> ''
    """)
    emp_map = {e["employee_code"]: e for e in employees}
    return shifts, shifts_by_code, roster, assignments, emp_map


def _resolve_shift(code, department, work_date, shifts, roster,
                   assignments, settings):
    """roster > nhân viên > phòng ban > khối."""
    shift_id = roster.get((code, work_date))
    if shift_id and shift_id in shifts:
        return shifts[shift_id], "roster"
    dept_block = (settings.get("dept_blocks") or {}).get(department or "")
    best = {}
    for a in assignments:
        if a["effective_from"] and work_date < a["effective_from"]:
            continue
        if a["effective_to"] and work_date > a["effective_to"]:
            continue
        if a["scope"] == "employee" and a["employee_code"] == code:
            best.setdefault("employee", a["shift_id"])
        elif a["scope"] == "department" and department \
                and a["department"] == department:
            best.setdefault("department", a["shift_id"])
        elif a["scope"] == "block" and dept_block and a["block"] == dept_block:
            best.setdefault("block", a["shift_id"])
    for scope in ("employee", "department", "block"):
        if best.get(scope) in shifts:
            return shifts[best[scope]], scope
    return None, None


def build_daily(source: str, d_from: date, d_to: date) -> list:
    """Bảng công 1 dòng/NV/ngày cho một nguồn, đã merge override."""
    ensure_work_tables()
    settings = get_settings()
    shifts, shifts_by_code, roster, assignments, emp_map = \
        _load_assignment_data()
    holidays = {h["holiday_date"]: h for h in fetchall(
        "SELECT holiday_date, name, ot_factor FROM att_holidays")}
    overrides = {}
    for r in fetchall("""
        SELECT employee_code, work_date, override, override_reason,
               updated_by, updated_at
        FROM att_daily WHERE source = :src AND override IS NOT NULL
          AND work_date BETWEEN :d_from AND :d_to
    """, {"src": source, "d_from": d_from, "d_to": d_to}):
        ov = r["override"]
        overrides[(r["employee_code"], r["work_date"])] = {
            "override": ov if isinstance(ov, dict) else json.loads(ov),
            "reason": r["override_reason"], "updated_by": r["updated_by"],
            "updated_at": r["updated_at"].isoformat() if r["updated_at"] else None,
        }

    events = _fetch_events(source, d_from, d_to)
    by_emp = {}
    for ev in events:
        by_emp.setdefault(ev["employee_code"], []).append(ev)
    for lst in by_emp.values():
        lst.sort(key=lambda e: e["at"])

    # Nhân viên có phân ca trong khoảng -> sinh dòng Vắng/ngày nghỉ
    assigned_codes = set()
    for (code, day) in roster:
        if d_from <= day <= d_to:
            assigned_codes.add(code)
    for a in assignments:
        if a["scope"] == "employee":
            assigned_codes.add(a["employee_code"])
        elif a["scope"] == "department":
            for code, e in emp_map.items():
                if e["department"] == a["department"]:
                    assigned_codes.add(code)
        elif a["scope"] == "block":
            for dept, blk in (settings.get("dept_blocks") or {}).items():
                if blk == a["block"]:
                    for code, e in emp_map.items():
                        if e["department"] == dept:
                            assigned_codes.add(code)

    codes = sorted(set(by_emp) | assigned_codes
                   | {c for (c, _d) in overrides})
    rows = []
    days = [d_from + timedelta(days=i)
            for i in range((d_to - d_from).days + 1)]
    for code in codes:
        emp_events = by_emp.get(code, [])
        claimed = [False] * len(emp_events)
        emp_info = emp_map.get(code) or {}
        name = emp_info.get("full_name") or (
            emp_events[0]["employee_name"] if emp_events else code)
        department = emp_info.get("department") or (
            emp_events[0]["department"] if emp_events else "")
        for work_date in days:
            shift, shift_source = _resolve_shift(
                code, department, work_date, shifts, roster,
                assignments, settings)
            ov = overrides.get((code, work_date))
            if ov and (ov["override"] or {}).get("shift_code"):
                shift = shifts_by_code.get(ov["override"]["shift_code"], shift)
                shift_source = "override"
            if shift:
                start, end = shift_window(shift, work_date)
                in_lo = start - timedelta(
                    minutes=shift.get("early_checkin_minutes") or 0)
                out_hi = end + timedelta(
                    minutes=shift.get("late_checkout_minutes") or 0)
            else:
                in_lo = _dt_on(work_date, "00:00")
                end = in_lo + timedelta(days=1)
                out_hi = end
            day_events = []
            for idx, ev in enumerate(emp_events):
                if claimed[idx]:
                    continue
                at = ev["at"]
                if ev["type"] == "checkin":
                    ok = in_lo <= at <= end
                elif ev["type"] == "checkout":
                    ok = in_lo <= at <= out_hi
                else:  # vitri
                    ok = in_lo <= at <= out_hi
                if ok:
                    claimed[idx] = True
                    day_events.append(ev)
            if not day_events and not shift and not ov:
                continue
            if not day_events and shift:
                # Chỉ sinh dòng vắng/nghỉ cho NV có phân ca thật
                if code not in assigned_codes and not ov:
                    continue
            checkins = [e for e in day_events if e["type"] == "checkin"]
            checkouts = [e for e in day_events if e["type"] == "checkout"]
            vitris = [e for e in day_events if e["type"] == "vitri"]
            first_in = checkins[0] if checkins else (vitris[0] if vitris else None)
            last_out = checkouts[-1] if checkouts else None
            if not last_out and vitris and first_in and vitris[-1]["at"] > first_in["at"]:
                last_out = vitris[-1]
            in_at = first_in["at"] if first_in else None
            out_at = last_out["at"] if last_out else None
            in_place = first_in["place"] if first_in else ""
            out_place = last_out["place"] if last_out else ""
            valid_loc = bool(first_in and first_in["valid_location"]) or \
                bool(last_out and last_out["valid_location"])
            if ov:
                o = ov["override"] or {}
                if o.get("first_in"):
                    in_at = datetime.fromisoformat(o["first_in"])
                if o.get("last_out"):
                    out_at = datetime.fromisoformat(o["last_out"])
                if o.get("in_place"):
                    in_place = o["in_place"]
                if o.get("out_place"):
                    out_place = o["out_place"]
            row = compute_day(
                shift, settings, work_date, in_at, out_at,
                in_place=in_place, out_place=out_place,
                valid_location=valid_loc,
                holiday=holidays.get(work_date))
            if ov and (ov["override"] or {}).get("ot_approved") is not None:
                row["ot_approved"] = bool(ov["override"]["ot_approved"])
                if row["ot_approved"] and "OT chờ duyệt" in row["flags"]:
                    row["flags"].remove("OT chờ duyệt")
            row.update({
                "employee_code": code,
                "employee_name": name,
                "department": department or "",
                "source": source,
                "shift_source": shift_source,
                "events_count": len(day_events),
                "overridden": bool(ov),
                "override_reason": ov["reason"] if ov else None,
                "updated_by": ov["updated_by"] if ov else None,
                "updated_at": ov["updated_at"] if ov else None,
            })
            rows.append(row)
    rows.sort(key=lambda r: (r["work_date"], r["department"],
                             r["employee_name"] or "", r["employee_code"]))
    return rows


def _range_params(date_from: str, date_to: str):
    d_from = _parse_day(date_from, "date_from") or date.today()
    d_to = _parse_day(date_to, "date_to") or d_from
    if d_from > d_to:
        raise HTTPException(400, "Ngày bắt đầu không được lớn hơn ngày kết thúc")
    if (d_to - d_from).days > MAX_RANGE_DAYS:
        raise HTTPException(400, f"Khoảng ngày tối đa {MAX_RANGE_DAYS} ngày")
    return d_from, d_to


def _filter_rows(rows, department="", sender_key="", shift_code="",
                 status="", q=""):
    out = []
    ql = (q or "").strip().lower()
    for r in rows:
        if department == "__unassigned__":
            if r["department"]:
                continue
        elif department and r["department"] != department:
            continue
        if sender_key and r["employee_code"] != sender_key:
            continue
        if shift_code and r["shift_code"] != shift_code:
            continue
        if status and status not in (r["status"], *r["flags"]):
            continue
        if ql and ql not in (
                f"{r['employee_name']} {r['employee_code']} "
                f"{r['department']} {r['in_place']} {r['out_place']}").lower():
            continue
        out.append(r)
    return out


@router.get("/daily")
def api_daily(
    source: str = Query("zalo"), date_from: str = Query(""),
    date_to: str = Query(""), department: str = Query(""),
    sender_key: str = Query(""), shift_code: str = Query(""),
    status: str = Query(""), q: str = Query(""),
    page: int = Query(1), page_size: int = Query(50),
    user: dict = Depends(_auth),
):
    src = _norm_source(source)
    d_from, d_to = _range_params(date_from, date_to)
    rows = _filter_rows(build_daily(src, d_from, d_to), department,
                        sender_key, shift_code, status, q)
    stats = {
        "rows": len(rows),
        "employees": len({r["employee_code"] for r in rows}),
        "total_units": round(sum(r["work_units"] for r in rows), 2),
        "ot_minutes": sum(r["ot_minutes"] for r in rows),
        "late_count": sum(1 for r in rows if r["late_minutes"] > 0),
        "early_count": sum(1 for r in rows if r["early_minutes"] > 0),
        "missing_checkout": sum(1 for r in rows
                                if r["status"] == "Thiếu Check-out"),
        "absent": sum(1 for r in rows if r["status"] == "Vắng"),
    }
    page = max(1, page)
    page_size = max(1, min(200, page_size))
    start = (page - 1) * page_size
    return {"data": rows[start:start + page_size], "total": len(rows),
            "stats": stats, "source": src,
            "date_from": str(d_from), "date_to": str(d_to)}


class RecalcPayload(BaseModel):
    source: str = "zalo"
    date_from: str
    date_to: str


@router.post("/recalc")
def api_recalc(body: RecalcPayload, user: dict = Depends(_auth)):
    """Tính lại công theo khoảng ngày và lưu snapshot vào att_daily
    (giữ nguyên override thủ công)."""
    _edit(user)
    src = _norm_source(body.source)
    d_from, d_to = _range_params(body.date_from, body.date_to)
    rows = build_daily(src, d_from, d_to)
    for r in rows:
        execute("""
            INSERT INTO att_daily (employee_code, work_date, source, computed,
                                   updated_by, updated_at)
            VALUES (:code, :d, :src, CAST(:computed AS jsonb), :by, now())
            ON CONFLICT (employee_code, work_date, source) DO UPDATE
              SET computed = EXCLUDED.computed,
                  updated_by = EXCLUDED.updated_by, updated_at = now()
        """, {"code": r["employee_code"], "d": r["work_date"], "src": src,
              "computed": json.dumps(r, ensure_ascii=False),
              "by": user["user_code"]})
    return {"ok": True, "recalculated": len(rows), "source": src,
            "date_from": str(d_from), "date_to": str(d_to)}


class OverridePayload(BaseModel):
    employee_code: str
    work_date: str
    source: str = "zalo"
    first_in: Optional[str] = None    # ISO datetime hoặc HH:MM
    last_out: Optional[str] = None
    shift_code: Optional[str] = None
    ot_approved: Optional[bool] = None
    in_place: Optional[str] = None
    out_place: Optional[str] = None
    reason: str


def _override_dt(value, work_date: date):
    if not value:
        return None
    value = str(value).strip()
    if len(value) <= 5:  # HH:MM trong ngày công
        return _dt_on(work_date, value).isoformat()
    dt = datetime.fromisoformat(value)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=VN_TZ)
    return dt.isoformat()


@router.post("/daily/override")
def api_override(body: OverridePayload, user: dict = Depends(_auth)):
    _edit(user)
    ensure_work_tables()
    reason = (body.reason or "").strip()
    if not reason:
        raise HTTPException(400, "Bắt buộc nhập lý do điều chỉnh")
    src = _norm_source(body.source)
    work_date = _parse_day(body.work_date, "work_date")
    if not work_date or not (body.employee_code or "").strip():
        raise HTTPException(400, "Thiếu nhân viên hoặc ngày công")
    override = {}
    if body.first_in:
        override["first_in"] = _override_dt(body.first_in, work_date)
    if body.last_out:
        override["last_out"] = _override_dt(body.last_out, work_date)
    if body.shift_code:
        override["shift_code"] = body.shift_code.strip().upper()
    if body.ot_approved is not None:
        override["ot_approved"] = body.ot_approved
    if body.in_place:
        override["in_place"] = body.in_place
    if body.out_place:
        override["out_place"] = body.out_place
    if not override:
        raise HTTPException(400, "Chưa có nội dung điều chỉnh")
    old = fetchone("""
        SELECT override FROM att_daily
        WHERE employee_code=:code AND work_date=:d AND source=:src
    """, {"code": body.employee_code, "d": work_date, "src": src})
    execute("""
        INSERT INTO att_daily (employee_code, work_date, source, override,
                               override_reason, updated_by, updated_at)
        VALUES (:code, :d, :src, CAST(:ov AS jsonb), :reason, :by, now())
        ON CONFLICT (employee_code, work_date, source) DO UPDATE
          SET override = EXCLUDED.override,
              override_reason = EXCLUDED.override_reason,
              updated_by = EXCLUDED.updated_by, updated_at = now()
    """, {"code": body.employee_code, "d": work_date, "src": src,
          "ov": json.dumps(override), "reason": reason,
          "by": user["user_code"]})
    execute("""
        INSERT INTO att_daily_history
            (employee_code, work_date, source, action, reason,
             old_value, new_value, updated_by)
        VALUES (:code, :d, :src, 'override', :reason,
                CAST(:old AS jsonb), CAST(:new AS jsonb), :by)
    """, {"code": body.employee_code, "d": work_date, "src": src,
          "reason": reason,
          "old": json.dumps(old["override"]) if old and old["override"] else None,
          "new": json.dumps(override), "by": user["user_code"]})
    rows = [r for r in build_daily(src, work_date, work_date)
            if r["employee_code"] == body.employee_code]
    return {"ok": True, "row": rows[0] if rows else None}


@router.get("/daily/history")
def api_daily_history(employee_code: str = Query(""),
                      user: dict = Depends(_auth)):
    ensure_work_tables()
    params, clause = {}, ""
    if employee_code.strip():
        clause = "WHERE employee_code = :code"
        params["code"] = employee_code.strip()
    rows = fetchall(f"""
        SELECT employee_code, work_date::text AS work_date, source, action,
               reason, old_value, new_value, updated_by,
               created_at::text AS created_at
        FROM att_daily_history {clause}
        ORDER BY created_at DESC LIMIT 200
    """, params)
    return {"data": rows}


# ---------------------------------------------------------------------------
# Xuất Excel: chi tiết ngày + tổng hợp tháng
# ---------------------------------------------------------------------------

def _fmt_hm(iso):
    if not iso:
        return ""
    return datetime.fromisoformat(iso).astimezone(VN_TZ).strftime("%H:%M")


@router.get("/export.xlsx")
def api_export(
    mode: str = Query("detail"), source: str = Query("zalo"),
    date_from: str = Query(""), date_to: str = Query(""),
    department: str = Query(""), sender_key: str = Query(""),
    shift_code: str = Query(""), status: str = Query(""),
    q: str = Query(""), user: dict = Depends(_auth),
):
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
    from openpyxl.utils import get_column_letter

    if mode not in ("detail", "month"):
        raise HTTPException(400, "mode phải là detail hoặc month")
    src = _norm_source(source)
    d_from, d_to = _range_params(date_from, date_to)
    rows = _filter_rows(build_daily(src, d_from, d_to), department,
                        sender_key, shift_code, status, q)
    src_label = {"gps": "GPS", "zalo": "Zalo", "whatsapp": "WhatsApp"}[src]

    # Loại phép đã duyệt (gồm Nghỉ bù) theo NV + ngày, từ lịch nghỉ business_trips
    leave_map = {}
    try:
        leave_rows = fetchall("""
            SELECT employee_code, destination, start_date::text AS start_date,
                   end_date::text AS end_date
            FROM business_trips
            WHERE type = 'leave' AND status = 'active'
              AND start_date <= :d_to AND end_date >= :d_from
        """, {"d_from": d_from, "d_to": d_to})
        for lr in leave_rows:
            try:
                cur = date.fromisoformat(str(lr["start_date"])[:10])
                last = date.fromisoformat(str(lr["end_date"])[:10])
            except Exception:
                continue
            while cur <= last:
                leave_map[(lr["employee_code"], cur.isoformat())] = lr["destination"] or ""
                cur += timedelta(days=1)
    except Exception:
        leave_map = {}

    def _fmt_day(iso):
        try:
            return date.fromisoformat(str(iso)[:10]).strftime("%d/%m/%Y")
        except Exception:
            return iso or ""

    wb = Workbook()
    ws = wb.active
    header_fill = PatternFill("solid", fgColor="0A5B35")
    header_font = Font(bold=True, color="FFFFFF")
    thin = Side(style="thin", color="D9E2EC")
    border = Border(left=thin, right=thin, top=thin, bottom=thin)

    def write_header(headers, widths):
        for i, (h, w) in enumerate(zip(headers, widths), start=1):
            c = ws.cell(row=1, column=i, value=h)
            c.fill, c.font, c.border = header_fill, header_font, border
            c.alignment = Alignment(horizontal="center", vertical="center",
                                    wrap_text=True)
            ws.column_dimensions[get_column_letter(i)].width = w
        ws.row_dimensions[1].height = 32
        ws.freeze_panes = "A2"
        ws.auto_filter.ref = f"A1:{get_column_letter(len(headers))}1"

    if mode == "detail":
        ws.title = "BangCongNgay"
        headers = ["Ngày", "Mã NV", "Nhân viên", "Phòng ban", "Nguồn", "Ca",
                   "Khung giờ ca", "Giờ vào", "Địa điểm vào", "Giờ ra",
                   "Địa điểm ra", "Trễ (phút)", "Về sớm (phút)",
                   "Giờ làm", "OT (phút)", "OT thường", "OT cuối tuần",
                   "OT lễ", "OT đêm", "Hệ số OT", "Số công", "Trạng thái",
                   "Loại phép", "Cờ cảnh báo", "Điều chỉnh thủ công", "Ghi chú/lý do"]
        write_header(headers, [12, 10, 24, 20, 10, 8, 13, 9, 24, 9, 24, 10,
                               11, 9, 9, 10, 11, 9, 9, 9, 9, 16, 20, 24, 14, 28])
        for r in rows:
            ws.append([
                _fmt_day(r["work_date"]), r["employee_code"], r["employee_name"],
                r["department"], src_label, r["shift_code"] or "",
                r["shift_time"] or "", _fmt_hm(r["first_in"]), r["in_place"],
                _fmt_hm(r["last_out"]), r["out_place"], r["late_minutes"],
                r["early_minutes"], r["work_hours"] if r["work_hours"] is not None else "",
                r["ot_minutes"], r["ot_normal_minutes"],
                r["ot_weekend_minutes"], r["ot_holiday_minutes"],
                r["ot_night_minutes"], r["ot_factor"] or "",
                r["work_units"], r["status"],
                leave_map.get((r["employee_code"], r["work_date"]), ""),
                ", ".join(r["flags"]),
                "Có" if r["overridden"] else "",
                r["override_reason"] or "",
            ])
        filename = f"bang-cong-ngay-{src}-{d_from}-{d_to}.xlsx"
    else:
        ws.title = "TongHopThang"
        # Cột ngày 01→31 của tháng chứa date_from
        import calendar as _cal
        year, month = d_from.year, d_from.month
        ndays = _cal.monthrange(year, month)[1]
        headers = (["Mã NV", "Nhân viên", "Phòng ban", "Nguồn"]
                   + [f"{d:02d}" for d in range(1, ndays + 1)]
                   + ["Tổng công", "OT thường (giờ)", "OT cuối tuần (giờ)",
                      "OT lễ (giờ)", "OT đêm (giờ)", "Số lần trễ",
                      "Tổng phút trễ", "Số lần về sớm", "Tổng phút về sớm",
                      "Thiếu check-out", "Vắng"])
        write_header(headers, [10, 24, 20, 10] + [5] * ndays
                     + [11, 13, 15, 11, 12, 10, 12, 12, 14, 13, 8])
        by_emp = {}
        for r in rows:
            by_emp.setdefault(r["employee_code"], []).append(r)
        for code in sorted(by_emp):
            emp_rows = by_emp[code]
            first = emp_rows[0]
            day_cells = []
            by_day = {int(r["work_date"].split("-")[2]): r for r in emp_rows
                      if r["work_date"].startswith(f"{year}-{month:02d}")}
            for d in range(1, ndays + 1):
                r = by_day.get(d)
                if not r:
                    day_cells.append("")
                elif r["status"] in ("Vắng",):
                    day_cells.append("V")
                elif r["status"].startswith("Thiếu"):
                    day_cells.append("T")
                elif r["day_type"] != "working" and not r["first_in"]:
                    day_cells.append("N")
                else:
                    day_cells.append(r["work_units"])
            ws.append(
                [code, first["employee_name"], first["department"], src_label]
                + day_cells
                + [round(sum(r["work_units"] for r in emp_rows), 2),
                   round(sum(r["ot_normal_minutes"] for r in emp_rows) / 60, 2),
                   round(sum(r["ot_weekend_minutes"] for r in emp_rows) / 60, 2),
                   round(sum(r["ot_holiday_minutes"] for r in emp_rows) / 60, 2),
                   round(sum(r["ot_night_minutes"] for r in emp_rows) / 60, 2),
                   sum(1 for r in emp_rows if r["late_minutes"] > 0),
                   sum(r["late_minutes"] for r in emp_rows),
                   sum(1 for r in emp_rows if r["early_minutes"] > 0),
                   sum(r["early_minutes"] for r in emp_rows),
                   sum(1 for r in emp_rows if r["status"] == "Thiếu Check-out"),
                   sum(1 for r in emp_rows if r["status"] == "Vắng")])
        filename = f"tong-hop-cong-thang-{src}-{year}-{month:02d}.xlsx"

    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    return StreamingResponse(
        buf,
        media_type="application/vnd.openxmlformats-officedocument."
                   "spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'})
