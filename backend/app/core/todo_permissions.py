"""Shared authorization rules for Todos and their child resources."""

from typing import Any

from fastapi import HTTPException
from app.core.db import fetchall, fetchone

ADMIN = "admin"
HEAD = "head"
DEPUTY = "deputy"
USER = "user"
PERSONAL = "personal"
DEPARTMENT = "department"


def _is_manager(user: dict) -> bool:
    """Trưởng phòng và phó phòng có quyền quản lý/duyệt như nhau."""
    return user.get("user_role") in (HEAD, DEPUTY)


def _same_dept(a: Any, b: Any) -> bool:
    return bool(a) and bool(b) and str(a).strip().casefold() == str(b).strip().casefold()


def _headed_departments(user: dict) -> list[str]:
    departments = user.get("headed_departments") or []
    if departments:
        return [str(dept).strip() for dept in departments if str(dept).strip()]
    dept = str(user.get("department") or "").strip()
    return [dept] if _is_manager(user) and dept else []


def departments_for(user: dict) -> list[str] | None:
    """Departments visible for assignment lists; None means unrestricted ADMIN."""
    role = user.get("user_role")
    if role == ADMIN:
        return None
    if _is_manager(user):
        return _headed_departments(user)
    dept = str(user.get("department") or "").strip()
    return [dept] if dept else []


def can_manage_department(user: dict, department: Any) -> bool:
    if user.get("user_role") == ADMIN:
        return True
    return any(_same_dept(department, item) for item in (departments_for(user) or []))


def can_create_in_scope(user: dict, scope: str, department: Any = None) -> bool:
    if scope == PERSONAL:
        return True
    if scope != DEPARTMENT:
        return False
    return can_manage_department(user, department)


def requires_department_approval(user: dict, scope: str, department: Any = None) -> bool:
    """Only an explicit setting for the target department enables approval."""
    if scope != DEPARTMENT:
        return False
    dept = str(department or user.get("department") or "").strip()
    if dept:
        row = fetchone(
            "SELECT can_view, can_edit FROM department_permissions "
            "WHERE LOWER(TRIM(department)) = LOWER(TRIM(:dept)) AND module = :module",
            {"dept": dept, "module": "todos.requires_approval"},
        )
        if row is not None:
            return bool(row["can_view"] or row["can_edit"])
    return False


def capabilities_for(user: dict) -> dict:
    permitted_departments = departments_for(user)
    allowed = permitted_departments
    role = user.get("user_role")
    if allowed is None:
        allowed = [r["department"] for r in fetchall(
            "SELECT name AS department FROM departments "
            "UNION SELECT department FROM employees WHERE department IS NOT NULL AND TRIM(department) != '' "
            "UNION SELECT department FROM todos WHERE scope = 'department' AND department IS NOT NULL AND TRIM(department) != ''"
        )]
    module = {"module": "todos.requires_approval"}
    department_rows = fetchall(
        "SELECT department, can_view, can_edit FROM department_permissions WHERE module = :module", module
    )
    department_settings = {
        str(row["department"]).strip().casefold(): bool(row["can_view"] or row["can_edit"])
        for row in department_rows
    }
    approval_by_department = {
        dept: department_settings.get(str(dept).strip().casefold(), False)
        for dept in allowed
    }
    review_by_department = approval_by_department.copy()
    viewer_dept = str(user.get("department") or "").strip().casefold()
    viewer_review_setting = next(
        (enabled for dept, enabled in review_by_department.items() if str(dept).strip().casefold() == viewer_dept),
        None,
    ) if viewer_dept else None
    return {
        "can_create": True,
        "can_create_personal": can_create_in_scope(user, PERSONAL),
        "can_create_department": role == ADMIN or bool(allowed),
        "can_choose_department": role == ADMIN or (_is_manager(user) and bool(allowed)),
        "allowed_departments": permitted_departments,
        "approval_by_department": approval_by_department,
        "review_by_department": review_by_department,
        "requires_department_approval": viewer_review_setting if viewer_review_setting is not None else any(review_by_department.values()),
        "default_scope": DEPARTMENT if _is_manager(user) else PERSONAL,
    }


def _in_department(user: dict, department: Any) -> bool:
    if user.get("user_role") == ADMIN:
        return True
    allowed = _headed_departments(user) if _is_manager(user) else [user.get("department")]
    return any(_same_dept(department, item) for item in allowed)


def can_view(user: dict, todo: dict) -> bool:
    if user.get("user_role") == ADMIN:
        return True
    code = user.get("user_code")
    scope = todo.get("scope")
    if scope == PERSONAL:
        return code in (todo.get("creator_code"), todo.get("assignee_code"))
    if scope == DEPARTMENT and _in_department(user, todo.get("department")):
        approved = str(todo.get("is_dept_approved") or "0").strip() in {"1", "true", "True"}
        return _is_manager(user) or approved or todo.get("creator_code") == code
    return False


def can_edit(user: dict, todo: dict) -> bool:
    if user.get("user_role") == ADMIN:
        return True
    code = user.get("user_code")
    if _is_manager(user) and todo.get("scope") == DEPARTMENT:
        return _in_department(user, todo.get("department"))
    return code in (todo.get("creator_code"), todo.get("assignee_code")) and can_view(user, todo)


def can_delete(user: dict, todo: dict) -> bool:
    if user.get("user_role") == ADMIN:
        return True
    if todo.get("scope") == DEPARTMENT and _is_manager(user):
        return _in_department(user, todo.get("department"))
    return todo.get("creator_code") == user.get("user_code") and can_view(user, todo)


def can_change_status(user: dict, todo: dict) -> bool:
    if user.get("user_role") == ADMIN:
        return True
    if _is_manager(user) and todo.get("scope") == DEPARTMENT:
        return _in_department(user, todo.get("department"))
    return user.get("user_code") in (todo.get("creator_code"), todo.get("assignee_code")) and can_view(user, todo)


def can_complete(user: dict, todo: dict) -> bool:
    """Được kết luận Hoàn thành trực tiếp hay không.

    Công việc phòng ban có bật cơ chế duyệt: chỉ admin hoặc trưởng/phó phòng
    của chính phòng đó mới kết luận Hoàn thành trực tiếp. Nhân viên bấm
    Hoàn thành thì hệ thống chuyển việc vào Chờ duyệt (xem routers/todos.py).
    """
    if not can_change_status(user, todo):
        return False
    if todo.get("scope") != DEPARTMENT:
        return True
    if user.get("user_role") == ADMIN:
        return True
    if _is_manager(user) and _in_department(user, todo.get("department")):
        return True
    return not requires_department_approval(user, todo.get("scope"), todo.get("department"))


def is_department_manager(user: dict, department: Any) -> bool:
    """Admin hoặc trưởng/phó chính phòng đó — người được kết luận duyệt."""
    return user.get("user_role") == ADMIN or (
        _is_manager(user) and _in_department(user, department)
    )


def can_approve(user: dict, todo: dict) -> bool:
    """Được bấm Duyệt/Không duyệt khi việc đang chờ duyệt ở bất kỳ dạng nào:
    việc phòng mới chưa duyệt, việc Hoàn thành chờ kết luận (status=review),
    hoặc nhân viên gửi sửa/cập nhật/chuyển trạng thái (pending_change)."""
    if todo.get("scope") != DEPARTMENT:
        return False
    approved = str(todo.get("is_dept_approved") or "0").strip() in {"1", "true", "True"}
    awaiting = (not approved) or todo.get("status") == "review" or bool(todo.get("pending_change"))
    if not awaiting:
        return False
    return is_department_manager(user, todo.get("department"))


def can_delete_attachment(user: dict, todo: dict, uploader_code: str) -> bool:
    return can_view(user, todo) and (
        user.get("user_role") == ADMIN or uploader_code == user.get("user_code")
    )


def permissions_for(user: dict, todo: dict) -> dict:
    visible = can_view(user, todo)
    editable = can_edit(user, todo)
    return {
        "can_view": visible,
        "can_edit": editable,
        "can_delete": can_delete(user, todo),
        "can_change_status": can_change_status(user, todo),
        "can_complete": can_complete(user, todo),
        "can_approve": can_approve(user, todo),
        "can_reject": can_approve(user, todo),
        "can_comment": visible,
        "can_manage_subtasks": editable,
        "can_manage_attachments": editable,
    }


def require_view(user: dict, todo: dict) -> None:
    if not can_view(user, todo):
        raise HTTPException(status_code=403, detail="Bạn không có quyền truy cập công việc này")


def require_edit(user: dict, todo: dict) -> None:
    if not can_edit(user, todo):
        raise HTTPException(status_code=403, detail="Bạn không có quyền chỉnh sửa công việc này")


def visible_sql(user: dict, alias: str = "") -> tuple[str, dict]:
    """Return the shared list visibility predicate and its bound SQL parameters."""
    prefix = f"{alias}." if alias else ""
    code = user.get("user_code") or ""
    role = user.get("user_role")
    if role == ADMIN:
        return "1=1", {}

    if role in (HEAD, DEPUTY):
        departments = _headed_departments(user)
        if departments:
            params = {f"todo_dept_{idx}": dept.casefold() for idx, dept in enumerate(departments)}
            dept_sql = ", ".join(f":todo_dept_{idx}" for idx in range(len(departments)))
            return (
                f"(({prefix}scope = 'personal' AND ({prefix}creator_code = :todo_code OR {prefix}assignee_code = :todo_code)) "
                f"OR ({prefix}scope = 'department' AND LOWER(TRIM({prefix}department)) IN ({dept_sql})))",
                {"todo_code": code, **params},
            )
        return f"{prefix}scope = 'personal' AND ({prefix}creator_code = :todo_code OR {prefix}assignee_code = :todo_code)", {"todo_code": code}

    dept = str(user.get("department") or "").strip().casefold()
    if not dept:
        return f"{prefix}scope = 'personal' AND ({prefix}creator_code = :todo_code OR {prefix}assignee_code = :todo_code)", {"todo_code": code}
    return (
        f"(({prefix}scope = 'personal' AND ({prefix}creator_code = :todo_code OR {prefix}assignee_code = :todo_code)) "
        f"OR ({prefix}scope = 'department' AND LOWER(TRIM({prefix}department)) = :todo_dept "
        f"AND ({prefix}is_dept_approved = 1 OR {prefix}creator_code = :todo_code)))",
        {"todo_code": code, "todo_dept": dept},
    )
