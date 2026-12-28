from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel
import re
import hashlib
import secrets
from datetime import datetime, timedelta, timezone
from ..core.auth import authenticate, hash_password, verify_stored_password, verify_token, make_session_token, resolve_effective_identity, is_isolated
from ..core.db import fetchall, fetchone, execute, fetchone_commit

router = APIRouter(prefix="/api/auth", tags=["auth"])


class LoginRequest(BaseModel):
    employee_code: str
    password: str

    class Config:
        json_schema_extra = {"examples": [{"employee_code": "GV001 hoặc username", "password": "..."}]}


class LoginResponse(BaseModel):
    success: bool
    employee_code: str | None = None
    role: str | None = None
    department: str | None = None
    full_name: str | None = None
    token: str | None = None
    message: str
    permissions: dict = {}


# Module "announcements" = quyền tạo/sửa/xóa thông báo nội bộ trên Dashboard.
# Module "password-reset" = quyền reset mật khẩu người khác.
# Mặc định bật cho admin và trưởng phòng; cấp thêm cho user đặc biệt qua trang Phân quyền.
DEFAULT_ROLE_MODULE_PERMS = {
    "admin": {
        "wa-records": {"can_view": True, "can_edit": True},
        "zalo-records": {"can_view": True, "can_edit": True},
        "attendance": {"can_view": True, "can_edit": True},
        "orders": {"can_view": True, "can_edit": False},
        "announcements": {"can_view": True, "can_edit": True},
        "password-reset": {"can_view": True, "can_edit": True},
        "reports": {"can_view": True, "can_edit": False},
        "nghiphep": {"can_view": True, "can_edit": False},
        "mail": {"can_view": True, "can_edit": True},
        "scan-documents": {"can_view": True, "can_edit": True},
    },
    "head": {
        "announcements": {"can_view": True, "can_edit": True},
        "password-reset": {"can_view": True, "can_edit": True},
        "reports": {"can_view": True, "can_edit": False},
        "nghiphep": {"can_view": True, "can_edit": False},
        "mail": {"can_view": True, "can_edit": True},
        "scan-documents": {"can_view": True, "can_edit": True},
    },
    "deputy": {
        "announcements": {"can_view": True, "can_edit": True},
        "password-reset": {"can_view": True, "can_edit": True},
        "reports": {"can_view": True, "can_edit": False},
        "nghiphep": {"can_view": True, "can_edit": False},
        "mail": {"can_view": True, "can_edit": True},
        "scan-documents": {"can_view": True, "can_edit": True},
    },
    "manager": {
        "announcements": {"can_view": True, "can_edit": True},
        "password-reset": {"can_view": True, "can_edit": True},
        "reports": {"can_view": True, "can_edit": False},
        "nghiphep": {"can_view": True, "can_edit": False},
        "mail": {"can_view": True, "can_edit": True},
        "scan-documents": {"can_view": True, "can_edit": True},
    },
    "user": {
        "nghiphep": {"can_view": True, "can_edit": False},
        "mail": {"can_view": True, "can_edit": True},
        "scan-documents": {"can_view": True, "can_edit": True},
    },
}


def _fill_implicit_defaults(perms: dict, role: str) -> dict:
    """Bổ sung quyền mặc định khi chưa có dòng trong DB (không ghi đè giá trị đã lưu)."""
    for module, flags in DEFAULT_ROLE_MODULE_PERMS.get(role or "", {}).items():
        if module not in perms:
            perms[module] = dict(flags)
    return perms


def _has_module_capability(perms: dict, module: str) -> bool:
    p = (perms or {}).get(module) or {}
    return bool(p.get("can_edit") or p.get("can_view"))


def _get_effective_permissions(code: str) -> dict:
    """Merge 3-tier permissions: User Override > Department > Role"""
    user_info = fetchone(
        "SELECT u.role, e.department FROM users u LEFT JOIN employees e ON e.employee_code = u.employee_code WHERE u.employee_code = :code",
        {"code": code}
    )
    if not user_info:
        return {}
    user_role = user_info.get("role", "user")
    user_dept = user_info.get("department", "")

    role_rows = fetchall(
        "SELECT module, can_view, can_edit FROM role_permissions WHERE role = :role",
        {"role": user_role}
    )
    role_perms = {r["module"]: {"can_view": bool(r["can_view"]), "can_edit": bool(r["can_edit"])} for r in role_rows}
    _fill_implicit_defaults(role_perms, user_role)

    dept_perms = {}
    if user_dept:
        dept_rows = fetchall(
            "SELECT module, can_view, can_edit FROM department_permissions WHERE department = :dept",
            {"dept": user_dept}
        )
        dept_perms = {r["module"]: {"can_view": bool(r["can_view"]), "can_edit": bool(r["can_edit"])} for r in dept_rows}

    user_rows = fetchall(
        "SELECT module, can_view, can_edit FROM user_permissions WHERE employee_code = :code",
        {"code": code}
    )
    user_override = {r["module"]: {"can_view": bool(r["can_view"]), "can_edit": bool(r["can_edit"])} for r in user_rows}

    all_modules = set()
    for d in (role_perms, dept_perms, user_override):
        all_modules.update(d.keys())

    effective = {}
    for mod in all_modules:
        rp = role_perms.get(mod, {})
        dp = dept_perms.get(mod, {})
        up = user_override.get(mod, {})
        effective[mod] = {
            "can_view": up.get("can_view", dp.get("can_view", rp.get("can_view", False))),
            "can_edit": up.get("can_edit", dp.get("can_edit", rp.get("can_edit", False))),
        }

    import logging
    logging.debug(f"[RBAC] effective permissions for {code} (role={user_role}, dept={user_dept}): {effective}")
    return effective



def _require_diagram_access(code, token, role, allow_head=False):
    """Sơ đồ phân quyền: mặc định chỉ admin; user được cấp Xem module
    'permission-diagram' (cá nhân > phòng ban > vai trò) mới xem được.
    Chưa đăng nhập/token sai -> 401, đăng nhập nhưng không có quyền -> 403."""
    code = (code or "").strip()
    if not code or not token:
        raise HTTPException(401, "Chưa đăng nhập")
    if not verify_token(code, token, role or "user"):
        raise HTTPException(401, "Invalid token")
    if role == "admin" or (allow_head and role == "head"):
        return
    perms = _get_effective_permissions(code)
    if (perms.get("permission-diagram") or {}).get("can_view"):
        return
    raise HTTPException(403, "Chưa được cấp quyền xem Sơ đồ phân quyền")


class ChangePasswordRequest(BaseModel):
    employee_code: str
    old_password: str
    new_password: str


class UpdateProfileRequest(BaseModel):
    full_name: str | None = None
    phone: str | None = None
    personal_email: str | None = None


class ForgotPasswordRequest(BaseModel):
    employee_code: str


class VerifyResetRequest(BaseModel):
    employee_code: str
    personal_email: str
    new_password: str


class AdminResetRequest(BaseModel):
    admin_code: str
    admin_token: str
    target_code: str
    new_password: str | None = None


@router.post("/login", response_model=LoginResponse)
def login(req: LoginRequest):
    code = req.employee_code.strip()
    user = fetchone("SELECT employee_code FROM users WHERE employee_code = :code", {"code": code})
    if not user:
        emp = fetchone(
            "SELECT employee_code FROM employees WHERE email = :email OR personal_email = :email",
            {"email": code}
        )
        if emp:
            code = emp["employee_code"]
    result = authenticate(code, req.password)
    if result:
        emp_code = result["employee_code"]
        perms = _get_effective_permissions(emp_code)
        return LoginResponse(
            success=True,
            employee_code=emp_code,
            role=result["role"],
            department=result.get("department", ""),
            full_name=result.get("full_name", ""),
            token=result["token"],
            message="Đăng nhập thành công!",
            permissions=perms,
        )
    from ..core.auth import is_isolated, resolve_login
    resolved = resolve_login(code)
    if resolved and is_isolated(resolved):
        return LoginResponse(
            success=False,
            message="Tài khoản đã bị cách ly do nhân viên đã nghỉ việc. Vui lòng liên hệ quản trị viên.",
        )
    return LoginResponse(success=False, message="Sai mã NV/Username/Email hoặc mật khẩu")



# ─── GF Call: link trust thiết bị một lần (không user/pass) ──────────
# Admin tạo link gfcall://trust/<token> cho một employee_code; mở link
# trong GF Call + bấm xác nhận mới POST redeem (preview không tiêu thụ).
# Token chỉ lưu dạng hash SHA-256, dùng một lần, hết hạn theo giờ đặt.
# Redeem thành công cấp đúng phiên như đăng nhập; APK lưu phiên vào
# localStorage (gf_session) nên các lần mở sau vào thẳng Chat.
class DeviceLinkCreateRequest(BaseModel):
    admin_code: str
    admin_token: str
    employee_code: str
    hours: int = 24


class DeviceLinkRedeemRequest(BaseModel):
    token: str
    device_label: str | None = None


def _ensure_device_link_table():
    execute(
        """
        CREATE TABLE IF NOT EXISTS gf_call_device_links (
            id SERIAL PRIMARY KEY,
            token_hash TEXT UNIQUE NOT NULL,
            employee_code TEXT NOT NULL,
            created_by TEXT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            expires_at TIMESTAMPTZ NOT NULL,
            used_at TIMESTAMPTZ,
            device_label TEXT
        )
        """
    )


@router.post("/device-link/create")
def create_device_link(req: DeviceLinkCreateRequest):
    admin_code = (req.admin_code or "").strip()
    admin_row = fetchone("SELECT role FROM users WHERE employee_code = :code", {"code": admin_code})
    if not admin_row or admin_row.get("role") != "admin" or not verify_token(admin_code, req.admin_token, "admin"):
        raise HTTPException(403, "Chỉ admin mới tạo được link trust thiết bị")
    code = (req.employee_code or "").strip()
    user = fetchone("SELECT employee_code FROM users WHERE employee_code = :code", {"code": code})
    if not user:
        raise HTTPException(404, "Tài khoản không tồn tại")
    if is_isolated(code):
        raise HTTPException(403, "Tài khoản đang bị khóa/cách ly")
    hours = max(1, min(int(req.hours or 24), 168))
    raw = secrets.token_urlsafe(32)
    token_hash = hashlib.sha256(raw.encode("utf-8")).hexdigest()
    expires = datetime.now(timezone.utc) + timedelta(hours=hours)
    _ensure_device_link_table()
    execute(
        "INSERT INTO gf_call_device_links (token_hash, employee_code, created_by, expires_at) "
        "VALUES (:h, :code, :by, :exp)",
        {"h": token_hash, "code": code, "by": admin_code, "exp": expires},
    )
    return {
        "success": True,
        "employee_code": code,
        "link": f"gfcall://trust/{raw}",
        "expires_at": expires.isoformat(),
        "message": "Link dùng một lần; ai có link cũng trust được thiết bị, đừng chuyển tiếp.",
    }


@router.post("/device-link/redeem", response_model=LoginResponse)
def redeem_device_link(req: DeviceLinkRedeemRequest):
    raw = (req.token or "").strip()
    if len(raw) < 20 or len(raw) > 200:
        raise HTTPException(401, "Link trust không hợp lệ")
    token_hash = hashlib.sha256(raw.encode("utf-8")).hexdigest()
    _ensure_device_link_table()
    row = fetchone(
        "SELECT employee_code FROM gf_call_device_links "
        "WHERE token_hash = :h AND used_at IS NULL AND expires_at > now()",
        {"h": token_hash},
    )
    if not row:
        raise HTTPException(401, "Link đã dùng hoặc hết hạn. Xin link mới.")
    code = row["employee_code"]
    if is_isolated(code):
        raise HTTPException(403, "Tài khoản đang bị khóa/cách ly")
    claimed = fetchone_commit(
        "UPDATE gf_call_device_links SET used_at = now(), device_label = :label "
        "WHERE token_hash = :h AND used_at IS NULL AND expires_at > now() "
        "RETURNING employee_code",
        {"h": token_hash, "label": (req.device_label or "")[:120]},
    )
    if not claimed:
        raise HTTPException(401, "Link đã dùng hoặc hết hạn. Xin link mới.")
    identity = resolve_effective_identity(code)
    role = identity["user_role"]
    return LoginResponse(
        success=True,
        employee_code=code,
        role=role,
        department=identity.get("department", ""),
        full_name=identity.get("full_name", ""),
        token=make_session_token(code, role),
        message="Trust thiết bị thành công",
        permissions=_get_effective_permissions(code),
    )


@router.post("/change-password")
def change_password(req: ChangePasswordRequest):
    code = req.employee_code.strip()
    row = fetchone("SELECT password_hash FROM users WHERE employee_code = :code", {"code": code})
    if not row:
        raise HTTPException(404, "User not found")
    if not verify_stored_password(row["password_hash"], req.old_password):
        raise HTTPException(400, "Mật khẩu cũ không đúng")
    if len(req.new_password) < 4:
        raise HTTPException(400, "Mật khẩu mới phải có ít nhất 4 ký tự")
    execute(
        "UPDATE users SET password_hash = :pw WHERE employee_code = :code",
        {"pw": hash_password(req.new_password), "code": code}
    )
    return {"success": True, "message": "Đổi mật khẩu thành công"}


@router.get("/profile")
def get_profile(employee_code: str = Query("")):
    if not employee_code:
        raise HTTPException(400, "employee_code is required")
    code = employee_code.strip()
    emp = fetchone(
        "SELECT employee_code, full_name, department, position, phone, email, personal_email FROM employees WHERE employee_code = :code",
        {"code": code}
    )
    if not emp:
        raise HTTPException(404, "Employee not found")
    user = fetchone("SELECT username FROM users WHERE employee_code = :code", {"code": code})
    perms = _get_effective_permissions(code)
    return {"success": True, "data": {**emp, "username": (user or {}).get("username", ""), "permissions": perms}}


@router.put("/profile")
def update_profile(employee_code: str, body: UpdateProfileRequest):
    code = employee_code.strip()
    emp = fetchone("SELECT id FROM employees WHERE employee_code = :code", {"code": code})
    if not emp:
        raise HTTPException(404, "Employee not found")
    updates = {}
    if body.full_name is not None:
        updates["full_name"] = body.full_name
    if body.phone is not None:
        updates["phone"] = body.phone
    if body.personal_email is not None:
        updates["personal_email"] = body.personal_email
    if updates:
        set_clause = ", ".join(f"{k} = :{k}" for k in updates)
        updates["code"] = code
        execute(
            f"UPDATE employees SET {set_clause}, updated_at = CURRENT_TIMESTAMP WHERE employee_code = :code",
            updates
        )
    return {"success": True, "message": "Cập nhật thông tin thành công"}


class UpdateUsernameRequest(BaseModel):
    username: str


@router.put("/profile/username")
def update_username(employee_code: str, body: UpdateUsernameRequest):
    code = employee_code.strip()
    username = body.username.strip()
    if not username:
        raise HTTPException(400, "Tên đăng nhập không được để trống")
    if not re.fullmatch(r"[A-Za-z0-9._-]{3,50}", username):
        raise HTTPException(400, "Tên đăng nhập chỉ gồm chữ, số, dấu . _ - (3-50 ký tự)")
    user = fetchone("SELECT id FROM users WHERE employee_code = :code", {"code": code})
    if not user:
        raise HTTPException(404, "Tài khoản không tồn tại")
    dup = fetchone(
        "SELECT employee_code FROM users WHERE username = :username AND employee_code != :code",
        {"username": username, "code": code}
    )
    if dup:
        raise HTTPException(409, "Tên đăng nhập này đã được sử dụng")
    execute(
        "UPDATE users SET username = :username, updated_at = CURRENT_TIMESTAMP WHERE employee_code = :code",
        {"username": username, "code": code}
    )
    return {"success": True, "message": "Đã lưu tên đăng nhập. Bạn có thể đăng nhập bằng username này."}


@router.post("/forgot-password")
def forgot_password(req: ForgotPasswordRequest):
    emp = fetchone(
        "SELECT personal_email FROM employees WHERE employee_code = :code",
        {"code": req.employee_code.strip()}
    )
    if not emp:
        raise HTTPException(404, "Mã nhân viên không tồn tại")
    if not emp["personal_email"]:
        raise HTTPException(400, "Tài khoản chưa cập nhật email cá nhân. Vui lòng liên hệ IT.")
    email = emp["personal_email"]
    masked = email[0] + "***" + email[email.index("@") - 1:] if "@" in email else email[0] + "***"
    return {"success": True, "email_hint": masked}


@router.post("/verify-reset")
def verify_reset(req: VerifyResetRequest):
    if len(req.new_password) < 4:
        raise HTTPException(400, "Mật khẩu mới phải có ít nhất 4 ký tự")
    emp = fetchone(
        "SELECT id FROM employees WHERE employee_code = :code AND personal_email = :email",
        {"code": req.employee_code.strip(), "email": req.personal_email.strip()}
    )
    if not emp:
        raise HTTPException(400, "Email xác nhận không khớp")
    user = fetchone(
        "SELECT id FROM users WHERE employee_code = :code",
        {"code": req.employee_code.strip()}
    )
    if not user:
        raise HTTPException(404, "Tài khoản không tồn tại")
    execute(
        "UPDATE users SET password_hash = :pw WHERE employee_code = :code",
        {"pw": hash_password(req.new_password), "code": req.employee_code.strip()}
    )
    return {"success": True, "message": "Mật khẩu đã được đặt lại thành công"}


@router.post("/admin-reset-password")
def admin_reset_password(req: AdminResetRequest):
    admin = fetchone(
        "SELECT role FROM users WHERE employee_code = :code",
        {"code": req.admin_code.strip()}
    )
    if not admin:
        raise HTTPException(401, "Tài khoản không tồn tại")
    perms = _get_effective_permissions(req.admin_code.strip())
    can_reset = admin["role"] in ("admin", "head") or _has_module_capability(perms, "password-reset")
    if not can_reset:
        raise HTTPException(403, "Bạn không có quyền reset mật khẩu")
    if not verify_token(req.admin_code.strip(), req.admin_token.strip(), admin["role"]):
        raise HTTPException(401, "Phiên đăng nhập không hợp lệ")
    target = fetchone(
        "SELECT id FROM users WHERE employee_code = :code",
        {"code": req.target_code.strip()}
    )
    if not target:
        raise HTTPException(404, "Nhân viên không tồn tại trong hệ thống")
    new_pw = req.new_password.strip() if req.new_password else req.target_code.strip()
    if len(new_pw) < 4:
        raise HTTPException(400, "Mật khẩu phải có ít nhất 4 ký tự")
    execute(
        "UPDATE users SET password_hash = :pw WHERE employee_code = :code",
        {"pw": hash_password(new_pw), "code": req.target_code.strip()}
    )
    return {"success": True, "message": f"Đã reset mật khẩu cho {req.target_code.strip()}"}


# ─── Permission Management ─────────────────────────────────────────────

ALL_MODULES = [
    {"key": "employees", "label": "Nhân viên", "group": "admin"},
    {"key": "employees.import", "label": "NV — Import Excel", "group": "admin"},
    {"key": "employees.delete", "label": "NV — Xóa", "group": "admin"},
    {"key": "equipment", "label": "Thiết bị", "group": "admin"},
    {"key": "licenses", "label": "License Keys", "group": "admin"},
    {"key": "todos", "label": "Công việc (Todos)", "group": "support"},
    {"key": "todos.requires_approval", "label": "Công việc — Cơ chế Chờ duyệt", "group": "support"},
    {"key": "tickets", "label": "Tickets", "group": "support"},
    {"key": "orders", "label": "Trung tâm đơn hàng", "group": "support"},
    {"key": "mail", "label": "Mail (Outlook)", "group": "support"},
    {"key": "approvals", "label": "Phê duyệt", "group": "support"},
    {"key": "workflows", "label": "Quy trình", "group": "admin"},
    {"key": "bookings", "label": "Lịch", "group": "support"},
    {"key": "nghiphep", "label": "Nghỉ phép", "group": "support"},
    {"key": "documents", "label": "Tài liệu", "group": "support"},
    {"key": "scan-documents", "label": "Scan tài liệu (PDF)", "group": "support"},
    {"key": "salary", "label": "Phiếu lương", "group": "support"},
    {"key": "salary-admin", "label": "Quản lý lương", "group": "admin"},
    {"key": "reports", "label": "Báo cáo", "group": "admin"},
    {"key": "wa-records", "label": "Thông báo WhatsApp", "group": "support"},
    {"key": "zalo-records", "label": "Thông báo Zalo", "group": "support"},
    {"key": "attendance", "label": "Chấm công Zalo & WhatsApp", "group": "support"},
    {"key": "dashboard", "label": "Dashboard", "group": "support"},
    {"key": "announcements", "label": "Tạo thông báo Dashboard", "group": "support"},
    {"key": "password-reset", "label": "Reset mật khẩu", "group": "support"},
    {"key": "drawio", "label": "Vẽ sơ đồ (Draw.io)", "group": "support"},
    {"key": "permission-diagram", "label": "Sơ đồ phân quyền", "group": "admin"},
    {"key": "formula-management", "label": "Quản lý Công thức", "group": "admin"},
    {"key": "factory-printing", "label": "In Công thức (Nhà máy)", "group": "admin"},
]


def seed_default_role_permissions():
    """Ghi quyền mặc định cho admin + trưởng phòng (không ghi đè nếu đã có)."""
    for role, modules in DEFAULT_ROLE_MODULE_PERMS.items():
        for module, flags in modules.items():
            try:
                execute("""
                    INSERT INTO role_permissions (role, module, can_view, can_edit)
                    VALUES (:role, :module, :view, :edit)
                    ON CONFLICT (role, module) DO NOTHING
                """, {
                    "role": role,
                    "module": module,
                    "view": int(bool(flags.get("can_view"))),
                    "edit": int(bool(flags.get("can_edit"))),
                })
            except Exception as e:
                print(f"  → seed perm {role}/{module}: {e}")

ADMIN_MODULES = {m["key"] for m in ALL_MODULES if m["group"] == "admin"}


@router.get("/users")
def list_users(admin_code: str = None, token: str = None, role: str = None):
    _require_diagram_access(admin_code, token, role)
    rows = fetchall("""
        SELECT u.employee_code, u.role, u.created_at, u.is_locked,
               e.full_name, e.department, e.position, e.status
        FROM users u
        LEFT JOIN employees e ON e.employee_code = u.employee_code
        ORDER BY u.role, e.department, e.full_name
    """)
    return {"data": rows}


@router.post("/users/isolate-resigned")
def isolate_resigned_users(admin_code: str = None, token: str = None, role: str = None):
    """Cách ly toàn bộ tài khoản của nhân viên đã nghỉ việc (khóa đăng nhập & token cũ)."""
    if role != "admin":
        raise HTTPException(403, "Admin access required")
    if not verify_token(admin_code, token, role):
        raise HTTPException(401, "Invalid token")
    execute("""
        UPDATE users u
        SET is_locked = TRUE, updated_at = CURRENT_TIMESTAMP
        WHERE u.employee_code IN (
            SELECT employee_code FROM employees WHERE status = 'resigned'
        )
    """)
    row = fetchone("""
        SELECT COUNT(*) AS total
        FROM users u
        JOIN employees e ON e.employee_code = u.employee_code
        WHERE e.status = 'resigned'
    """)
    return {"success": True, "isolated": int((row or {}).get("total", 0))}


@router.post("/users/{employee_code}/reactivate")
def reactivate_user(employee_code: str, admin_code: str = None, token: str = None, role: str = None):
    """Mở cách ly: đưa nhân viên trở lại trạng thái đang làm việc và mở khóa tài khoản."""
    if role != "admin":
        raise HTTPException(403, "Admin access required")
    if not verify_token(admin_code, token, role):
        raise HTTPException(401, "Invalid token")
    code = (employee_code or "").strip()
    if not code:
        raise HTTPException(400, "Thiếu mã nhân viên")
    execute(
        "UPDATE employees SET status = 'active', updated_at = CURRENT_TIMESTAMP::text WHERE employee_code = :code",
        {"code": code},
    )
    execute(
        "UPDATE users SET is_locked = FALSE, updated_at = CURRENT_TIMESTAMP WHERE employee_code = :code",
        {"code": code},
    )
    return {"success": True, "message": f"Đã kích hoạt lại tài khoản {code}"}


@router.get("/users/search")
def search_users(
    q: str = "",
    department: str = "",
    admin_code: str = None,
    token: str = None,
    role: str = None
):
    if role not in ("admin", "head"):
        raise HTTPException(403, "Admin/Head access required")
    if not verify_token(admin_code, token, role):
        raise HTTPException(401, "Invalid token")
    params = {}
    sql = """
        SELECT u.employee_code, u.role,
               e.full_name, e.department, e.position
        FROM users u
        LEFT JOIN employees e ON e.employee_code = u.employee_code
        WHERE 1=1
    """
    if q:
        sql += " AND (LOWER(u.employee_code) LIKE LOWER(:q) OR LOWER(e.full_name) LIKE LOWER(:q) OR LOWER(e.department) LIKE LOWER(:q))"
        params["q"] = f"%{q}%"
    if department:
        sql += " AND e.department = :dept"
        params["dept"] = department
    sql += " ORDER BY u.role, e.department, e.full_name LIMIT 50"
    rows = fetchall(sql, params)
    return {"data": rows}


@router.get("/permissions/modules")
def list_modules():
    return {"data": ALL_MODULES}


@router.get("/permissions")
def get_my_permissions(employee_code: str = None):
    if not employee_code:
        raise HTTPException(400, "employee_code is required")
    effective = _get_effective_permissions(employee_code.strip())
    return {"data": effective}


class PermissionUpdate(BaseModel):
    module: str
    can_view: bool = True
    can_edit: bool = False


@router.put("/permissions/{target_code}")
def update_user_permissions(
    target_code: str,
    body: list[PermissionUpdate],
    admin_code: str = None,
    token: str = None,
    role: str = None
):
    if role not in ("admin", "head"):
        raise HTTPException(403, "Admin access required")
    if not verify_token(admin_code, token, role):
        raise HTTPException(401, "Invalid token")
    for perm in body:
        execute("""
            INSERT INTO user_permissions (employee_code, module, can_view, can_edit)
            VALUES (:code, :module, :view, :edit)
            ON CONFLICT (employee_code, module) DO UPDATE SET
                can_view = EXCLUDED.can_view,
                can_edit = EXCLUDED.can_edit,
                updated_at = CURRENT_TIMESTAMP
        """, {
            "code": target_code.strip(),
            "module": perm.module,
            "view": int(perm.can_view),
            "edit": int(perm.can_edit)
        })
    return {"success": True, "message": f"Đã cập nhật phân quyền cho {target_code}"}


@router.get("/permissions/role/{role}")
def get_role_permissions(
    role: str,
    admin_code: str = None,
    token: str = None,
    admin_role: str = None
):
    _require_diagram_access(admin_code, token, admin_role, allow_head=True)
    rows = fetchall(
        "SELECT module, can_view, can_edit FROM role_permissions WHERE role = :role",
        {"role": role}
    )
    perms = {r["module"]: {"can_view": bool(r["can_view"]), "can_edit": bool(r["can_edit"])} for r in rows}
    _fill_implicit_defaults(perms, role)
    return {"data": perms, "role": role}


@router.put("/permissions/role/{role}")
def update_role_permissions(
    role: str,
    body: list[PermissionUpdate],
    admin_code: str = None,
    token: str = None,
    admin_role: str = None
):
    if admin_role not in ("admin", "head"):
        raise HTTPException(403, "Admin access required")
    if not verify_token(admin_code, token, admin_role):
        raise HTTPException(401, "Invalid token")
    for perm in body:
        execute("""
            INSERT INTO role_permissions (role, module, can_view, can_edit)
            VALUES (:role, :module, :view, :edit)
            ON CONFLICT (role, module) DO UPDATE SET
                can_view = EXCLUDED.can_view,
                can_edit = EXCLUDED.can_edit,
                updated_at = CURRENT_TIMESTAMP
        """, {
            "role": role,
            "module": perm.module,
            "view": int(perm.can_view),
            "edit": int(perm.can_edit)
        })
    return {"success": True, "message": f"Đã cập nhật phân quyền cho vai trò {role}"}


@router.get("/permissions/department/{department}")
def get_department_permissions(
    department: str,
    admin_code: str = None,
    token: str = None,
    admin_role: str = None
):
    if admin_role not in ("admin", "head"):
        raise HTTPException(403, "Admin access required")
    if not verify_token(admin_code, token, admin_role):
        raise HTTPException(401, "Invalid token")
    rows = fetchall(
        "SELECT module, can_view, can_edit FROM department_permissions WHERE department = :dept",
        {"dept": department}
    )
    perms = {r["module"]: {"can_view": bool(r["can_view"]), "can_edit": bool(r["can_edit"])} for r in rows}
    return {"data": perms, "department": department}


@router.put("/permissions/department/{department}")
def update_department_permissions(
    department: str,
    body: list[PermissionUpdate],
    admin_code: str = None,
    token: str = None,
    admin_role: str = None
):
    if admin_role not in ("admin", "head"):
        raise HTTPException(403, "Admin access required")
    if not verify_token(admin_code, token, admin_role):
        raise HTTPException(401, "Invalid token")
    for perm in body:
        execute("""
            INSERT INTO department_permissions (department, module, can_view, can_edit)
            VALUES (:dept, :module, :view, :edit)
            ON CONFLICT (department, module) DO UPDATE SET
                can_view = EXCLUDED.can_view,
                can_edit = EXCLUDED.can_edit,
                updated_at = CURRENT_TIMESTAMP
        """, {
            "dept": department,
            "module": perm.module,
            "view": int(perm.can_view),
            "edit": int(perm.can_edit)
        })
    return {"success": True, "message": f"Đã cập nhật phân quyền cho phòng ban {department}"}


@router.get("/permissions/{target_code}")
def get_user_permissions(
    target_code: str,
    admin_code: str = None,
    token: str = None,
    role: str = None
):
    _require_diagram_access(admin_code, token, role, allow_head=True)
    user_info = fetchone("""
        SELECT u.role, e.full_name, e.department, e.position
        FROM users u
        LEFT JOIN employees e ON e.employee_code = u.employee_code
        WHERE u.employee_code = :code
    """, {"code": target_code.strip()})

    user_role = (user_info or {}).get("role", "user")
    user_dept = (user_info or {}).get("department", "")

    role_perms_raw = fetchall(
        "SELECT module, can_view, can_edit FROM role_permissions WHERE role = :role",
        {"role": user_role}
    )
    role_perms = {r["module"]: {"can_view": bool(r["can_view"]), "can_edit": bool(r["can_edit"])} for r in role_perms_raw}
    _fill_implicit_defaults(role_perms, user_role)

    dept_perms = {}
    if user_dept:
        dept_raw = fetchall(
            "SELECT module, can_view, can_edit FROM department_permissions WHERE department = :dept",
            {"dept": user_dept}
        )
        dept_perms = {r["module"]: {"can_view": bool(r["can_view"]), "can_edit": bool(r["can_edit"])} for r in dept_raw}

    user_overrides_raw = fetchall(
        "SELECT module, can_view, can_edit FROM user_permissions WHERE employee_code = :code",
        {"code": target_code.strip()}
    )
    user_overrides = {r["module"]: {"can_view": bool(r["can_view"]), "can_edit": bool(r["can_edit"])} for r in user_overrides_raw}

    all_modules = set()
    for d in (role_perms, dept_perms, user_overrides):
        all_modules.update(d.keys())

    effective = {}
    for mod in all_modules:
        rp = role_perms.get(mod, {})
        dp = dept_perms.get(mod, {})
        up = user_overrides.get(mod, {})
        effective[mod] = {
            "can_view": up.get("can_view", dp.get("can_view", rp.get("can_view", False))),
            "can_edit": up.get("can_edit", dp.get("can_edit", rp.get("can_edit", False))),
        }

    return {
        "data": effective,
        "role_permissions": role_perms,
        "department_permissions": dept_perms,
        "user_overrides": user_overrides,
        "employee_code": target_code,
        "user": user_info,
    }


class RoleUpdate(BaseModel):
    role: str


@router.put("/role/{target_code}")
def update_user_role(
    target_code: str,
    body: RoleUpdate,
    admin_code: str = None,
    token: str = None,
    role: str = None
):
    if role != "admin":
        raise HTTPException(403, "Admin access required")
    if not verify_token(admin_code, token, role):
        raise HTTPException(401, "Invalid token")
    if body.role not in ("user", "head", "deputy", "manager", "admin"):
        raise HTTPException(400, "Invalid role")
    if target_code == admin_code:
        raise HTTPException(400, "Không thể thay đổi role của chính mình")
    execute(
        "UPDATE users SET role = :role WHERE employee_code = :code",
        {"role": body.role, "code": target_code.strip()}
    )
    return {"success": True, "message": f"Đã đổi role của {target_code} thành {body.role}"}
