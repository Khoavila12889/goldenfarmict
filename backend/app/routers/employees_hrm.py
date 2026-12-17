"""
GoldenFarmICT Enterprise HRM Router (Vietnam Labor Law & Best Practices
inspired by Horilla HRM, Frappe HR, OrangeHRM):
- 360° Employee Legal & Contract Profile (CCCD, BHXH, BHYT, MST, HĐLĐ, Bank, Emergency)
- Career History Timeline (Contract, Promotion, Transfer, Reward, Discipline)
- Onboarding & Offboarding Checklists (Vietnam HR standard)
- HRM Analytics Dashboard (Headcount, Retention, Expiring Contracts/Probation, Birthdays, Tenure)
- Organization Chart (Departments + Head/Deputy + Members)
"""
from datetime import date as _date, datetime as _datetime
from typing import Optional
from zoneinfo import ZoneInfo as _ZoneInfo

from fastapi import APIRouter, Header, HTTPException, Query
from pydantic import BaseModel, Field

from ..core.auth import verify_session
from ..core.db import execute, fetchall, fetchone, fetchone_commit

hrm_router = APIRouter()
_HRM_READY = False

CONTRACT_LABELS = {
    "probation": "Thử việc",
    "fixed_12m": "HĐLĐ 12 tháng",
    "fixed_36m": "HĐLĐ 36 tháng",
    "indefinite": "Không xác định thời hạn",
    "seasonal": "Thời vụ / CTV",
}

DEFAULT_ONBOARDING_TASKS = [
    "Thu hồ sơ pháp lý (CCCD, Sơ yếu lý lịch, Bằng cấp)",
    "Ký Hợp đồng thử việc / Hợp đồng lao động",
    "Đăng ký Mã số thuế TNCN & Sổ BHXH / BHYT",
    "Cấp tài khoản hệ thống GoldenFarmICT & Email nội bộ",
    "Bàn giao thiết bị làm việc (Laptop/PC/Thẻ nhân viên)",
    "Đào tạo hội nhập văn hóa & quy trình phòng ban",
]

DEFAULT_OFFBOARDING_TASKS = [
    "Tiếp nhận đơn xin nghỉ việc & phê duyệt quản lý",
    "Bàn giao công việc, tài liệu & khách hàng đang phụ trách",
    "Thu hồi thiết bị IT, thẻ ra vào & khóa tài khoản hệ thống",
    "Hoàn tất thanh toán lương, phép năm còn lại & thanh lý HĐLĐ",
    "Chốt & trả sổ BHXH theo quy định",
]


def ensure_hrm_tables():
    global _HRM_READY
    if _HRM_READY:
        return
    execute("""
        CREATE TABLE IF NOT EXISTS hrm_employee_profiles (
            employee_code TEXT PRIMARY KEY,
            gender TEXT NOT NULL DEFAULT '',
            birth_date TEXT NOT NULL DEFAULT '',
            cccd_number TEXT NOT NULL DEFAULT '',
            cccd_issue_date TEXT NOT NULL DEFAULT '',
            cccd_issue_place TEXT NOT NULL DEFAULT '',
            tax_code TEXT NOT NULL DEFAULT '',
            social_insurance_no TEXT NOT NULL DEFAULT '',
            health_insurance_no TEXT NOT NULL DEFAULT '',
            dependents_count INTEGER NOT NULL DEFAULT 0,
            bank_name TEXT NOT NULL DEFAULT '',
            bank_account TEXT NOT NULL DEFAULT '',
            permanent_address TEXT NOT NULL DEFAULT '',
            current_address TEXT NOT NULL DEFAULT '',
            emergency_contact_name TEXT NOT NULL DEFAULT '',
            emergency_contact_phone TEXT NOT NULL DEFAULT '',
            education_level TEXT NOT NULL DEFAULT '',
            contract_type TEXT NOT NULL DEFAULT 'indefinite',
            contract_no TEXT NOT NULL DEFAULT '',
            contract_start_date TEXT NOT NULL DEFAULT '',
            contract_end_date TEXT NOT NULL DEFAULT '',
            probation_end_date TEXT NOT NULL DEFAULT '',
            work_location TEXT NOT NULL DEFAULT '',
            manager_code TEXT NOT NULL DEFAULT '',
            updated_by TEXT NOT NULL DEFAULT '',
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    """)
    execute("""
        CREATE TABLE IF NOT EXISTS hrm_employee_history (
            id SERIAL PRIMARY KEY,
            employee_code TEXT NOT NULL,
            event_type TEXT NOT NULL DEFAULT 'contract',
            event_date TEXT NOT NULL DEFAULT '',
            title TEXT NOT NULL,
            detail TEXT NOT NULL DEFAULT '',
            created_by TEXT NOT NULL DEFAULT '',
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    """)
    execute("CREATE INDEX IF NOT EXISTS idx_hrm_hist_emp ON hrm_employee_history (employee_code, event_date DESC, id DESC)")
    execute("""
        CREATE TABLE IF NOT EXISTS hrm_onboarding_tasks (
            id SERIAL PRIMARY KEY,
            employee_code TEXT NOT NULL,
            flow_type TEXT NOT NULL DEFAULT 'onboarding',
            title TEXT NOT NULL,
            is_done BOOLEAN NOT NULL DEFAULT FALSE,
            updated_by TEXT NOT NULL DEFAULT '',
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    """)
    execute("CREATE INDEX IF NOT EXISTS idx_hrm_task_emp ON hrm_onboarding_tasks (employee_code, flow_type, id ASC)")
    _HRM_READY = True


def _parse_date(raw: Optional[str]) -> Optional[_date]:
    if not raw:
        return None
    s = str(raw).strip()
    if not s:
        return None
    # YYYY-MM-DD
    if len(s) >= 10 and s[4] == "-" and s[7] == "-":
        try:
            return _date.fromisoformat(s[:10])
        except ValueError:
            return None
    # DD/MM/YYYY
    parts = s.split("/")
    if len(parts) == 3 and len(parts[2]) == 4:
        try:
            return _date(int(parts[2]), int(parts[1]), int(parts[0]))
        except ValueError:
            return None
    return None


def _tenure_info(start_date_str: Optional[str], today: _date) -> dict:
    d = _parse_date(start_date_str)
    if not d or d > today:
        return {"years": None, "months": None, "label": "—", "bucket": "unknown"}
    total_days = (today - d).days
    years = total_days // 365
    months = (total_days % 365) // 30
    if years >= 5:
        bucket = "5y_plus"
    elif years >= 3:
        bucket = "3_5y"
    elif years >= 1:
        bucket = "1_3y"
    else:
        bucket = "under_1y"
    label = f"{years} năm {months} tháng" if years > 0 else f"{max(1, months)} tháng"
    return {"years": years, "months": months, "label": label, "bucket": bucket}


def _profile_completeness(emp: dict, prof: dict) -> int:
    checks = [
        bool((emp or {}).get("phone")),
        bool((emp or {}).get("email")),
        bool((emp or {}).get("start_date")),
        bool((prof or {}).get("birth_date")),
        bool((prof or {}).get("cccd_number")),
        bool((prof or {}).get("tax_code")),
        bool((prof or {}).get("social_insurance_no")),
        bool((prof or {}).get("bank_account")),
        bool((prof or {}).get("contract_type")),
        bool((prof or {}).get("emergency_contact_phone")),
    ]
    return round(sum(1 for x in checks if x) * 100 / len(checks))


def _auth_hrm(code, role, dept, token, require_edit: bool = False):
    identity = verify_session(code, role, dept, token)
    u_role = identity.get("user_role") or "user"
    if u_role in ("admin", "head", "deputy", "manager"):
        return identity
    from .auth import _get_effective_permissions
    perms = _get_effective_permissions(identity.get("user_code", "")).get("employees", {})
    if require_edit and not perms.get("can_edit"):
        raise HTTPException(status_code=403, detail="Bạn chưa được cấp quyền chỉnh sửa hồ sơ nhân sự")
    if not require_edit and not (perms.get("can_view") or perms.get("can_edit")):
        raise HTTPException(status_code=403, detail="Bạn chưa được cấp quyền xem hồ sơ nhân sự")
    return identity


class HrmProfileUpdate(BaseModel):
    gender: str = Field("", max_length=20)
    birth_date: str = Field("", max_length=20)
    cccd_number: str = Field("", max_length=32)
    cccd_issue_date: str = Field("", max_length=20)
    cccd_issue_place: str = Field("", max_length=160)
    tax_code: str = Field("", max_length=32)
    social_insurance_no: str = Field("", max_length=32)
    health_insurance_no: str = Field("", max_length=32)
    dependents_count: int = Field(0, ge=0, le=20)
    bank_name: str = Field("", max_length=120)
    bank_account: str = Field("", max_length=64)
    permanent_address: str = Field("", max_length=255)
    current_address: str = Field("", max_length=255)
    emergency_contact_name: str = Field("", max_length=120)
    emergency_contact_phone: str = Field("", max_length=40)
    education_level: str = Field("", max_length=80)
    contract_type: str = Field("indefinite", max_length=32)
    contract_no: str = Field("", max_length=64)
    contract_start_date: str = Field("", max_length=20)
    contract_end_date: str = Field("", max_length=20)
    probation_end_date: str = Field("", max_length=20)
    work_location: str = Field("", max_length=120)
    manager_code: str = Field("", max_length=64)


class HrmHistoryCreate(BaseModel):
    event_type: str = Field("contract", pattern="^(contract|promotion|transfer|salary_review|reward|discipline|onboarding|offboarding)$")
    event_date: str = Field("", max_length=20)
    title: str = Field(..., min_length=2, max_length=200)
    detail: str = Field("", max_length=1000)


class HrmChecklistToggle(BaseModel):
    is_done: bool


@hrm_router.get("/hrm/dashboard")
def hrm_dashboard(
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    """Bảng điều khiển HRM tổng quan: sĩ số, hợp đồng sắp hết hạn, thử việc, sinh nhật, thâm niên."""
    _auth_hrm(x_user_code, x_user_role, x_user_dept, x_user_token, require_edit=False)
    ensure_hrm_tables()
    today = _datetime.now(_ZoneInfo("Asia/Ho_Chi_Minh")).date()

    rows = fetchall("""
        SELECT e.id, e.employee_code, e.full_name, e.department, e.position,
               e.start_date, e.phone, e.email, e.status,
               p.gender, p.birth_date, p.cccd_number, p.tax_code,
               p.social_insurance_no, p.bank_account, p.emergency_contact_phone,
               COALESCE(p.contract_type, '') AS contract_type,
               COALESCE(p.contract_no, '') AS contract_no,
               COALESCE(p.contract_end_date, '') AS contract_end_date,
               COALESCE(p.probation_end_date, '') AS probation_end_date,
               COALESCE(p.work_location, '') AS work_location
        FROM employees e
        LEFT JOIN hrm_employee_profiles p ON p.employee_code = e.employee_code
        ORDER BY e.full_name ASC
    """)

    total = len(rows)
    active = 0
    resigned = 0
    maternity = 0
    suspended = 0
    probation_cnt = 0
    incomplete_cnt = 0

    dept_counts = {}
    contract_counts = {}
    tenure_buckets = {"under_1y": 0, "1_3y": 0, "3_5y": 0, "5y_plus": 0, "unknown": 0}
    expiring_contracts = []
    expiring_probation = []
    upcoming_birthdays = []

    for r in rows:
        st = (r.get("status") or "active").strip()
        if st == "resigned":
            resigned += 1
            continue
        if st == "maternity":
            maternity += 1
        elif st == "suspended":
            suspended += 1
        else:
            active += 1

        dept = (r.get("department") or "Chưa phân phòng").strip() or "Chưa phân phòng"
        dept_counts[dept] = dept_counts.get(dept, 0) + 1

        ct = r.get("contract_type") or "unset"
        if ct == "probation":
            probation_cnt += 1
        contract_counts[ct] = contract_counts.get(ct, 0) + 1

        ten = _tenure_info(r.get("start_date"), today)
        tenure_buckets[ten["bucket"]] = tenure_buckets.get(ten["bucket"], 0) + 1

        comp = _profile_completeness(r, r)
        if comp < 60:
            incomplete_cnt += 1

        # Hợp đồng sắp hết hạn trong 30 ngày (hoặc đã quá hạn)
        c_end = _parse_date(r.get("contract_end_date"))
        if c_end:
            days_left = (c_end - today).days
            if days_left <= 30:
                expiring_contracts.append({
                    "id": r["id"],
                    "employee_code": r["employee_code"],
                    "full_name": r["full_name"],
                    "department": dept,
                    "contract_type": CONTRACT_LABELS.get(ct, ct or "HĐLĐ"),
                    "contract_no": r.get("contract_no") or "",
                    "contract_end_date": c_end.isoformat(),
                    "days_left": days_left,
                })

        # Thử việc sắp kết thúc trong 14 ngày
        p_end = _parse_date(r.get("probation_end_date"))
        if p_end:
            p_left = (p_end - today).days
            if p_left <= 14:
                expiring_probation.append({
                    "id": r["id"],
                    "employee_code": r["employee_code"],
                    "full_name": r["full_name"],
                    "department": dept,
                    "probation_end_date": p_end.isoformat(),
                    "days_left": p_left,
                })

        # Sinh nhật trong tháng hiện tại
        bd = _parse_date(r.get("birth_date"))
        if bd and bd.month == today.month:
            upcoming_birthdays.append({
                "id": r["id"],
                "employee_code": r["employee_code"],
                "full_name": r["full_name"],
                "department": dept,
                "birth_date": bd.isoformat(),
                "day": bd.day,
                "age": today.year - bd.year,
            })

    expiring_contracts.sort(key=lambda x: x["days_left"])
    expiring_probation.sort(key=lambda x: x["days_left"])
    upcoming_birthdays.sort(key=lambda x: x["day"])

    active_total = active + maternity + suspended
    retention_pct = round(active_total * 100.0 / total, 1) if total else 100.0

    by_department = [
        {"department": k, "count": v}
        for k, v in sorted(dept_counts.items(), key=lambda kv: kv[1], reverse=True)
    ]
    by_contract = [
        {"key": k, "label": CONTRACT_LABELS.get(k, "Chưa cập nhật" if k == "unset" else k), "count": v}
        for k, v in sorted(contract_counts.items(), key=lambda kv: kv[1], reverse=True)
    ]

    return {
        "success": True,
        "today": today.isoformat(),
        "kpis": {
            "total": total,
            "active": active,
            "active_total": active_total,
            "probation": probation_cnt,
            "maternity": maternity,
            "suspended": suspended,
            "resigned": resigned,
            "retention_pct": retention_pct,
            "incomplete_profiles": incomplete_cnt,
            "expiring_contracts_count": len(expiring_contracts),
            "expiring_probation_count": len(expiring_probation),
            "birthdays_this_month": len(upcoming_birthdays),
        },
        "by_department": by_department,
        "by_contract": by_contract,
        "tenure": [
            {"key": "under_1y", "label": "Dưới 1 năm", "count": tenure_buckets["under_1y"]},
            {"key": "1_3y", "label": "1 – 3 năm", "count": tenure_buckets["1_3y"]},
            {"key": "3_5y", "label": "3 – 5 năm", "count": tenure_buckets["3_5y"]},
            {"key": "5y_plus", "label": "Trên 5 năm", "count": tenure_buckets["5y_plus"]},
        ],
        "expiring_contracts": expiring_contracts[:30],
        "expiring_probation": expiring_probation[:20],
        "upcoming_birthdays": upcoming_birthdays[:30],
    }


@hrm_router.get("/hrm/org-chart")
def hrm_org_chart(
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    """Sơ đồ tổ chức doanh nghiệp theo phòng ban, Trưởng/Phó phòng và thành viên."""
    _auth_hrm(x_user_code, x_user_role, x_user_dept, x_user_token, require_edit=False)
    ensure_hrm_tables()
    depts = fetchall("""
        SELECT d.id, d.name, d.description,
               h.full_name AS head_name, h.employee_code AS head_code,
               dep.full_name AS deputy_name, dep.employee_code AS deputy_code
        FROM departments d
        LEFT JOIN employees h ON h.id = d.head_id
        LEFT JOIN employees dep ON dep.id = d.deputy_id
        ORDER BY d.name ASC
    """)
    emps = fetchall("""
        SELECT id, employee_code, full_name, department, position, status, phone, email
        FROM employees
        WHERE status <> 'resigned'
        ORDER BY full_name ASC
    """)
    by_dept = {}
    for e in emps:
        key = (e.get("department") or "").strip().upper()
        by_dept.setdefault(key, []).append(e)

    nodes = []
    seen = set()
    for d in depts:
        k = (d["name"] or "").strip().upper()
        seen.add(k)
        members = by_dept.get(k, [])
        nodes.append({
            "id": d["id"],
            "name": d["name"],
            "description": d.get("description") or "",
            "head_name": d.get("head_name") or "",
            "head_code": d.get("head_code") or "",
            "deputy_name": d.get("deputy_name") or "",
            "deputy_code": d.get("deputy_code") or "",
            "member_count": len(members),
            "members": members,
        })
    for k, members in by_dept.items():
        if k not in seen:
            nodes.append({
                "id": None,
                "name": k or "Chưa phân phòng",
                "description": "",
                "head_name": "",
                "head_code": "",
                "deputy_name": "",
                "deputy_code": "",
                "member_count": len(members),
                "members": members,
            })
    return {"success": True, "departments": nodes, "total_active": len(emps)}


@hrm_router.get("/hrm/profile/{employee_code}")
def get_hrm_profile(
    employee_code: str,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    _auth_hrm(x_user_code, x_user_role, x_user_dept, x_user_token, require_edit=False)
    ensure_hrm_tables()
    emp = fetchone("SELECT * FROM employees WHERE employee_code = :code", {"code": employee_code})
    if not emp:
        raise HTTPException(status_code=404, detail="Không tìm thấy nhân viên")

    prof = fetchone("SELECT * FROM hrm_employee_profiles WHERE employee_code = :code", {"code": employee_code}) or {}
    history = fetchall("""
        SELECT id, employee_code, event_type, event_date, title, detail, created_by,
               TO_CHAR(created_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'DD/MM/YYYY HH24:MI') AS created_at_fmt
        FROM hrm_employee_history
        WHERE employee_code = :code
        ORDER BY event_date DESC, id DESC
        LIMIT 50
    """, {"code": employee_code})
    tasks = fetchall("""
        SELECT id, employee_code, flow_type, title, is_done, updated_by
        FROM hrm_onboarding_tasks
        WHERE employee_code = :code
        ORDER BY flow_type ASC, id ASC
    """, {"code": employee_code})

    today = _datetime.now(_ZoneInfo("Asia/Ho_Chi_Minh")).date()
    tenure = _tenure_info(emp.get("start_date"), today)
    completeness = _profile_completeness(emp, prof)

    return {
        "success": True,
        "employee": emp,
        "profile": {
            "gender": prof.get("gender") or "",
            "birth_date": prof.get("birth_date") or "",
            "cccd_number": prof.get("cccd_number") or "",
            "cccd_issue_date": prof.get("cccd_issue_date") or "",
            "cccd_issue_place": prof.get("cccd_issue_place") or "",
            "tax_code": prof.get("tax_code") or "",
            "social_insurance_no": prof.get("social_insurance_no") or "",
            "health_insurance_no": prof.get("health_insurance_no") or "",
            "dependents_count": int(prof.get("dependents_count") or 0),
            "bank_name": prof.get("bank_name") or "",
            "bank_account": prof.get("bank_account") or "",
            "permanent_address": prof.get("permanent_address") or "",
            "current_address": prof.get("current_address") or "",
            "emergency_contact_name": prof.get("emergency_contact_name") or "",
            "emergency_contact_phone": prof.get("emergency_contact_phone") or "",
            "education_level": prof.get("education_level") or "",
            "contract_type": prof.get("contract_type") or "indefinite",
            "contract_no": prof.get("contract_no") or "",
            "contract_start_date": prof.get("contract_start_date") or "",
            "contract_end_date": prof.get("contract_end_date") or "",
            "probation_end_date": prof.get("probation_end_date") or "",
            "work_location": prof.get("work_location") or "",
            "manager_code": prof.get("manager_code") or "",
            "updated_by": prof.get("updated_by") or "",
        },
        "metrics": {
            "tenure_label": tenure["label"],
            "completeness_pct": completeness,
        },
        "history": history,
        "tasks": tasks,
    }


@hrm_router.put("/hrm/profile/{employee_code}")
def update_hrm_profile(
    employee_code: str,
    payload: HrmProfileUpdate,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    identity = _auth_hrm(x_user_code, x_user_role, x_user_dept, x_user_token, require_edit=True)
    ensure_hrm_tables()
    actor = identity.get("full_name") or identity.get("user_code") or ""
    execute("""
        INSERT INTO hrm_employee_profiles (
            employee_code, gender, birth_date, cccd_number, cccd_issue_date, cccd_issue_place,
            tax_code, social_insurance_no, health_insurance_no, dependents_count,
            bank_name, bank_account, permanent_address, current_address,
            emergency_contact_name, emergency_contact_phone, education_level,
            contract_type, contract_no, contract_start_date, contract_end_date,
            probation_end_date, work_location, manager_code, updated_by, updated_at
        ) VALUES (
            :code, :gender, :birth_date, :cccd_number, :cccd_issue_date, :cccd_issue_place,
            :tax_code, :social_insurance_no, :health_insurance_no, :dependents_count,
            :bank_name, :bank_account, :permanent_address, :current_address,
            :emergency_contact_name, :emergency_contact_phone, :education_level,
            :contract_type, :contract_no, :contract_start_date, :contract_end_date,
            :probation_end_date, :work_location, :manager_code, :actor, NOW()
        )
        ON CONFLICT (employee_code) DO UPDATE SET
            gender = EXCLUDED.gender,
            birth_date = EXCLUDED.birth_date,
            cccd_number = EXCLUDED.cccd_number,
            cccd_issue_date = EXCLUDED.cccd_issue_date,
            cccd_issue_place = EXCLUDED.cccd_issue_place,
            tax_code = EXCLUDED.tax_code,
            social_insurance_no = EXCLUDED.social_insurance_no,
            health_insurance_no = EXCLUDED.health_insurance_no,
            dependents_count = EXCLUDED.dependents_count,
            bank_name = EXCLUDED.bank_name,
            bank_account = EXCLUDED.bank_account,
            permanent_address = EXCLUDED.permanent_address,
            current_address = EXCLUDED.current_address,
            emergency_contact_name = EXCLUDED.emergency_contact_name,
            emergency_contact_phone = EXCLUDED.emergency_contact_phone,
            education_level = EXCLUDED.education_level,
            contract_type = EXCLUDED.contract_type,
            contract_no = EXCLUDED.contract_no,
            contract_start_date = EXCLUDED.contract_start_date,
            contract_end_date = EXCLUDED.contract_end_date,
            probation_end_date = EXCLUDED.probation_end_date,
            work_location = EXCLUDED.work_location,
            manager_code = EXCLUDED.manager_code,
            updated_by = EXCLUDED.updated_by,
            updated_at = NOW()
    """, {
        "code": employee_code,
        "gender": payload.gender.strip(),
        "birth_date": payload.birth_date.strip(),
        "cccd_number": payload.cccd_number.strip(),
        "cccd_issue_date": payload.cccd_issue_date.strip(),
        "cccd_issue_place": payload.cccd_issue_place.strip(),
        "tax_code": payload.tax_code.strip(),
        "social_insurance_no": payload.social_insurance_no.strip(),
        "health_insurance_no": payload.health_insurance_no.strip(),
        "dependents_count": payload.dependents_count,
        "bank_name": payload.bank_name.strip(),
        "bank_account": payload.bank_account.strip(),
        "permanent_address": payload.permanent_address.strip(),
        "current_address": payload.current_address.strip(),
        "emergency_contact_name": payload.emergency_contact_name.strip(),
        "emergency_contact_phone": payload.emergency_contact_phone.strip(),
        "education_level": payload.education_level.strip(),
        "contract_type": payload.contract_type.strip() or "indefinite",
        "contract_no": payload.contract_no.strip(),
        "contract_start_date": payload.contract_start_date.strip(),
        "contract_end_date": payload.contract_end_date.strip(),
        "probation_end_date": payload.probation_end_date.strip(),
        "work_location": payload.work_location.strip(),
        "manager_code": payload.manager_code.strip(),
        "actor": actor,
    })
    return {"success": True}


@hrm_router.post("/hrm/history/{employee_code}")
def add_hrm_history(
    employee_code: str,
    payload: HrmHistoryCreate,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    identity = _auth_hrm(x_user_code, x_user_role, x_user_dept, x_user_token, require_edit=True)
    ensure_hrm_tables()
    ev_date = payload.event_date.strip() or _datetime.now(_ZoneInfo("Asia/Ho_Chi_Minh")).date().isoformat()
    row = fetchone_commit("""
        INSERT INTO hrm_employee_history (employee_code, event_type, event_date, title, detail, created_by)
        VALUES (:code, :et, :ed, :title, :detail, :actor)
        RETURNING id, employee_code, event_type, event_date, title, detail, created_by,
                  TO_CHAR(created_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'DD/MM/YYYY HH24:MI') AS created_at_fmt
    """, {
        "code": employee_code,
        "et": payload.event_type,
        "ed": ev_date,
        "title": payload.title.strip(),
        "detail": payload.detail.strip(),
        "actor": identity.get("full_name") or identity.get("user_code") or "",
    })
    return {"success": True, "event": row}


@hrm_router.delete("/hrm/history/{event_id}")
def delete_hrm_history(
    event_id: int,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    _auth_hrm(x_user_code, x_user_role, x_user_dept, x_user_token, require_edit=True)
    ensure_hrm_tables()
    execute("DELETE FROM hrm_employee_history WHERE id = :id", {"id": event_id})
    return {"success": True}


@hrm_router.post("/hrm/checklist/{employee_code}/init")
def init_hrm_checklist(
    employee_code: str,
    flow_type: str = Query("onboarding", pattern="^(onboarding|offboarding)$"),
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    identity = _auth_hrm(x_user_code, x_user_role, x_user_dept, x_user_token, require_edit=True)
    ensure_hrm_tables()
    existing = fetchone(
        "SELECT COUNT(*) AS cnt FROM hrm_onboarding_tasks WHERE employee_code = :code AND flow_type = :ft",
        {"code": employee_code, "ft": flow_type},
    ) or {}
    if int(existing.get("cnt") or 0) == 0:
        items = DEFAULT_ONBOARDING_TASKS if flow_type == "onboarding" else DEFAULT_OFFBOARDING_TASKS
        actor = identity.get("full_name") or identity.get("user_code") or ""
        for title in items:
            execute("""
                INSERT INTO hrm_onboarding_tasks (employee_code, flow_type, title, is_done, updated_by)
                VALUES (:code, :ft, :title, FALSE, :actor)
            """, {"code": employee_code, "ft": flow_type, "title": title, "actor": actor})
    tasks = fetchall(
        "SELECT id, employee_code, flow_type, title, is_done, updated_by FROM hrm_onboarding_tasks WHERE employee_code = :code ORDER BY flow_type ASC, id ASC",
        {"code": employee_code},
    )
    return {"success": True, "tasks": tasks}


@hrm_router.patch("/hrm/checklist/{task_id}")
def toggle_hrm_checklist(
    task_id: int,
    payload: HrmChecklistToggle,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    identity = _auth_hrm(x_user_code, x_user_role, x_user_dept, x_user_token, require_edit=True)
    ensure_hrm_tables()
    actor = identity.get("full_name") or identity.get("user_code") or ""
    row = fetchone_commit(
        "UPDATE hrm_onboarding_tasks SET is_done = :done, updated_by = :actor, updated_at = NOW() WHERE id = :id RETURNING id, is_done, updated_by",
        {"done": payload.is_done, "actor": actor, "id": task_id},
    )
    if not row:
        raise HTTPException(status_code=404, detail="Không tìm thấy đầu mục checklist")
    return {"success": True, "task": row}
