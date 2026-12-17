"""
Approval Workflow Module
- Workflow Templates (dynamic multi-step approval process)
- Multi-level Approval Requests
- Approval Logs (history trail)
"""
import json
from fastapi import APIRouter, Query, HTTPException
from ..core.db import fetchall, fetchone, execute, insert
from ..core.events import publish_sync
from ..core.auth import same_dept, headed_departments, deputy_departments

router = APIRouter(prefix="/api", tags=["approvals"])

# Danh mục loại phép — khớp frontend src/utils/leaveTypes.js
LEAVE_TYPES = {
    "annual": "Nghỉ phép năm",
    "compensatory": "Nghỉ bù",
    "sick": "Nghỉ ốm / Khám bệnh",
    "personal_paid": "Nghỉ việc riêng có lương",
    "unpaid": "Nghỉ không hưởng lương",
    "maternity": "Nghỉ thai sản",
}


def _validate_leave_meta(meta):
    """Đơn nghỉ phép bắt buộc chọn loại phép thuộc danh mục; chuẩn hoá nhãn lưu kèm."""
    if not isinstance(meta, dict) or meta.get("kind") != "leave":
        return meta
    lt = (meta.get("leave_type") or "").strip()
    if lt not in LEAVE_TYPES:
        raise HTTPException(400, "Vui lòng chọn loại phép")
    meta["leave_type"] = lt
    meta["leave_type_label"] = LEAVE_TYPES[lt]
    if not meta.get("destination"):
        meta["destination"] = LEAVE_TYPES[lt]
    return meta


def _norm(s):
    return (s or "").strip().lower()


def _employee(code):
    return fetchone(
        "SELECT id, full_name, department, position, employee_code FROM employees WHERE employee_code=:code",
        {"code": code}
    )


def _user_role(code):
    if not code:
        return ""
    row = fetchone("SELECT role FROM users WHERE employee_code=:code", {"code": code})
    return (row or {}).get("role", "") or ""


def _approver_emp(code):
    """Employee row của người duyệt; tài khoản admin không có hồ sơ NV vẫn duyệt được tất cả."""
    emp = _employee(code)
    if emp:
        return emp
    if _user_role(code) == "admin":
        return {"id": None, "full_name": "Quản trị", "department": "", "position": "",
                "employee_code": code}
    return None


def _notify_requester(req, title, body):
    code = (req.get("requester_code") or "").strip()
    if not code:
        return
    try:
        from ..core.push import notify_user
        notify_user(code, title, body[:160], "/nghiphep")
    except Exception:
        pass


def _notify_approvers(req):
    """Push cho trưởng/phó phòng của phòng người xin khi đơn được gửi duyệt."""
    try:
        meta = _req_meta(req)
        if meta.get("kind") not in ("leave", "business_trip"):
            return
        dept = (req.get("requester_dept") or "").strip()
        if not dept:
            return
        rows = fetchall(
            "SELECT e.employee_code FROM departments d "
            "JOIN employees e ON e.id IN (d.head_id, d.deputy_id) "
            "WHERE LOWER(TRIM(d.name)) = LOWER(TRIM(:dept))",
            {"dept": dept},
        )
        from ..core.push import notify_user
        label = meta.get("leave_type_label") or LEAVE_TYPES.get(meta.get("leave_type") or "", "")
        kind_text = f"nghỉ phép ({label})" if meta.get("kind") == "leave" and label else \
            ("nghỉ phép" if meta.get("kind") == "leave" else "công tác")
        body = (f"{req.get('requester_name') or req.get('requester_code')} xin {kind_text} "
                f"{meta.get('start_date', '')} → {meta.get('end_date', '')}")
        for r in rows:
            code = (r.get("employee_code") or "").strip()
            if code and code != (req.get("requester_code") or "").strip():
                notify_user(code, "📥 Đơn chờ duyệt", body[:160], "/nghiphep")
    except Exception:
        pass


def _req_meta(req):
    try:
        return json.loads(req.get("metadata_json") or "{}") or {}
    except Exception:
        return {}


def _req_event(req, extra=None):
    """Payload SSE đủ để client patch UI ngay, không cần chờ refetch."""
    meta = _req_meta(req)
    data = {
        "id": req.get("id"),
        "title": req.get("title") or "",
        "requester_code": req.get("requester_code") or "",
        "requester_name": req.get("requester_name") or "",
        "requester_dept": req.get("requester_dept") or "",
        "kind": meta.get("kind") or "",
        "start_date": meta.get("start_date") or "",
        "end_date": meta.get("end_date") or "",
        "session": meta.get("session") or "",
        "reason": (meta.get("reason") or "")[:160],
        "leave_type": meta.get("leave_type") or "",
        "leave_type_label": meta.get("leave_type_label") or LEAVE_TYPES.get(meta.get("leave_type") or "", ""),
    }
    if extra:
        data.update(extra)
    return data


def _materialize_trip_from_request(req):
    """Khi đơn nghỉ phép / công tác được duyệt xong → ghi vào business_trips để hiện trên lịch & dashboard."""
    rid = req["id"]
    try:
        meta = json.loads(req.get("metadata_json") or "{}")
    except Exception:
        meta = {}
    kind = meta.get("kind", "")
    if kind not in ("leave", "business_trip"):
        print(f"  → materialize skip request #{rid}: kind={kind!r}")
        return
    # Việc ghi nhận lịch (business_trips) là 1 side-effect hỗ trợ hiển thị.
    # Không được để lỗi ở đây làm hỏng luồng phê duyệt (đơn đã được duyệt xong).
    try:
        existing = fetchone(
            "SELECT id FROM business_trips WHERE approval_request_id=:rid",
            {"rid": rid}
        )
        if existing:
            print(f"  → materialize skip request #{rid}: business_trips #{existing['id']} already exists")
            return
        start_date = meta.get("start_date", "")
        end_date = meta.get("end_date", "")
        if not start_date or not end_date:
            print(f"  → materialize warning request #{rid}: empty dates start={start_date!r} end={end_date!r}")
        insert(
            "INSERT INTO business_trips (employee_code, full_name, department, destination, purpose, start_date, end_date, notes, status, type, approval_request_id) "
            "VALUES (:employee_code, :full_name, :department, :destination, :purpose, :start_date, :end_date, :notes, 'active', :type, :rid) RETURNING id",
            {
                "employee_code": meta.get("employee_code", ""),
                "full_name": meta.get("full_name", "") or req.get("requester_name", ""),
                "department": meta.get("department", "") or req.get("requester_dept", ""),
                "destination": (meta.get("leave_type_label") or LEAVE_TYPES.get(meta.get("leave_type") or "", "") or meta.get("destination", "")) if kind == "leave" else meta.get("destination", ""),
                "purpose": meta.get("purpose", "") or req.get("description", ""),
                "start_date": start_date,
                "end_date": end_date,
                "notes": json.dumps(meta, ensure_ascii=False),
                "type": meta.get("kind", "business_trip"),
                "rid": rid,
            }
        )
        print(f"  → materialize trip from request #{rid}: OK (kind={kind}, start={start_date}, end={end_date})")
    except Exception as e:
        print(f"  → materialize trip from request #{rid} FAILED: {e}")
        return
    publish_sync("trip_created", {"id": rid, "approval_request_id": rid})


# ─── WORKFLOW TEMPLATES ─────────────────────────────────────────


@router.get("/workflows")
def list_workflows(active: bool = Query(True)):
    # active=True  → chỉ trả template ĐANG hoạt động VÀ có ít nhất 1 bước duyệt
    # active=False → trả TẤT CẢ template (cả active lẫn inactive) cho trang quản trị
    if active:
        rows = fetchall(
            "SELECT * FROM workflow_templates WHERE is_active=:active ORDER BY id",
            {"active": True}
        )
    else:
        rows = fetchall("SELECT * FROM workflow_templates ORDER BY id")
    for r in rows:
        r["steps"] = fetchall(
            "SELECT * FROM workflow_steps WHERE template_id=:id ORDER BY step_order",
            {"id": r["id"]}
        )
    if active:
        rows = [r for r in rows if r["steps"]]
    return {"data": rows}


@router.post("/workflows")
def create_workflow(body: dict):
    name = body.get("name", "").strip()
    if not name:
        raise HTTPException(400, "Missing workflow name")
    new_id = insert(
        "INSERT INTO workflow_templates (name, description, icon) VALUES (:name, :description, :icon) RETURNING id",
        {"name": name, "description": body.get("description", ""), "icon": body.get("icon", "FileCheck")}
    )
    publish_sync("workflow_created", {"id": new_id})
    return {"success": True, "id": new_id}


@router.get("/workflows/{wf_id}")
def get_workflow(wf_id: int):
    row = fetchone("SELECT * FROM workflow_templates WHERE id=:id", {"id": wf_id})
    if not row:
        raise HTTPException(404, "Workflow not found")
    row["steps"] = fetchall(
        "SELECT * FROM workflow_steps WHERE template_id=:id ORDER BY step_order",
        {"id": wf_id}
    )
    return row


@router.put("/workflows/{wf_id}")
def update_workflow(wf_id: int, body: dict):
    fields, params = [], {}
    for col in ["name", "description", "icon", "is_active"]:
        if col in body:
            fields.append(f"{col}=:{col}")
            params[col] = bool(body[col]) if col == "is_active" else body[col]
    if not fields:
        return {"success": False}
    params["wf_id"] = wf_id
    execute(f"UPDATE workflow_templates SET {', '.join(fields)}, updated_at=CURRENT_TIMESTAMP WHERE id=:wf_id", params)
    publish_sync("workflow_updated", {"id": wf_id})
    return {"success": True}


@router.delete("/workflows/{wf_id}")
def delete_workflow(wf_id: int):
    execute("DELETE FROM workflow_steps WHERE template_id=:id", {"id": wf_id})
    execute("DELETE FROM workflow_templates WHERE id=:id", {"id": wf_id})
    return {"success": True}


# ─── WORKFLOW STEPS ──────────────────────────────────────────────


@router.post("/workflows/{wf_id}/steps")
def add_step(wf_id: int, body: dict):
    result = fetchone(
        "SELECT COALESCE(MAX(step_order),0) AS max_order FROM workflow_steps WHERE template_id=:id",
        {"id": wf_id}
    )
    new_order = (result["max_order"] if result else 0) + 1
    step_id = insert(
        "INSERT INTO workflow_steps (template_id, step_order, approver_type, approver_value, department_match, can_edit) VALUES (:template_id, :step_order, :approver_type, :approver_value, :department_match, :can_edit) RETURNING id",
        {"template_id": wf_id, "step_order": new_order, "approver_type": body.get("approver_type", "role"),
         "approver_value": body.get("approver_value", ""), "department_match": bool(body.get("department_match", True)),
         "can_edit": bool(body.get("can_edit", False))}
    )
    execute("UPDATE workflow_templates SET updated_at=CURRENT_TIMESTAMP::text WHERE id=:id", {"id": wf_id})
    return {"success": True, "id": step_id, "step_order": new_order}


@router.put("/workflows/steps/{step_id}")
def update_step(step_id: int, body: dict):
    fields, params = {}, {}
    for col in ["step_order", "approver_type", "approver_value", "department_match", "can_edit"]:
        if col in body:
            fields.append(f"{col}=:{col}")
            params[col] = body[col] if col not in ("department_match", "can_edit") else bool(body[col])
    if not fields:
        return {"success": False}
    params["step_id"] = step_id
    execute(f"UPDATE workflow_steps SET {', '.join(fields)} WHERE id=:step_id", params)
    return {"success": True}


@router.delete("/workflows/steps/{step_id}")
def delete_step(step_id: int):
    execute("DELETE FROM workflow_steps WHERE id=:id", {"id": step_id})
    return {"success": True}


# ─── APPROVAL REQUESTS ────────────────────────────────────────────


@router.post("/requests")
def create_request(body: dict):
    title = body.get("title", "").strip()
    if not title:
        raise HTTPException(400, "Missing request title")
    template_id = body.get("template_id")
    if not template_id:
        raise HTTPException(400, "Missing template_id")
    tmpl = fetchone("SELECT * FROM workflow_templates WHERE id=:id", {"id": template_id})
    if not tmpl:
        raise HTTPException(404, "Workflow template not found")
    steps = fetchall(
        "SELECT * FROM workflow_steps WHERE template_id=:id ORDER BY step_order",
        {"id": template_id}
    )
    if not steps:
        raise HTTPException(400, "Workflow has no steps")
    metadata = _validate_leave_meta(body.get("metadata", {}) or {})
    requester_code = body.get("requester_code", "")
    requester_name = ""
    requester_dept = ""
    if requester_code:
        emp = _employee(requester_code)
        if emp:
            requester_name = emp["full_name"]
            requester_dept = emp["department"]
    new_id = insert(
        "INSERT INTO approval_requests (template_id, title, description, requester_code, requester_name, requester_dept, status, current_step, total_steps, metadata_json) VALUES (:template_id, :title, :description, :requester_code, :requester_name, :requester_dept, :status, :current_step, :total_steps, :metadata_json) RETURNING id",
        {"template_id": template_id, "title": title, "description": body.get("description", ""),
         "requester_code": requester_code, "requester_name": requester_name,
         "requester_dept": requester_dept, "status": "draft", "current_step": 1,
         "total_steps": len(steps), "metadata_json": json.dumps(metadata, ensure_ascii=False)}
    )
    return {"success": True, "id": new_id}


@router.get("/requests")
def list_requests(
    status: str = Query("all"),
    requester: str = Query(""),
    template_id: int | None = Query(None),
    search: str = Query(""),
):
    sql = "SELECT * FROM approval_requests WHERE 1=1"
    params = {}
    if status != "all":
        sql += " AND status=:status"
        params["status"] = status
    if requester:
        sql += " AND requester_code=:requester"
        params["requester"] = requester
    if template_id:
        sql += " AND template_id=:template_id"
        params["template_id"] = template_id
    if search:
        sql += " AND (LOWER(title) LIKE LOWER(:search) OR LOWER(requester_name) LIKE LOWER(:search) OR LOWER(requester_code) LIKE LOWER(:search))"
        params["search"] = f"%{search}%"
    sql += " ORDER BY id DESC"
    rows = fetchall(sql, params)
    for r in rows:
        r["logs"] = fetchall(
            "SELECT * FROM approval_logs WHERE request_id=:id ORDER BY id",
            {"id": r["id"]}
        )
    return {"data": rows}


@router.get("/requests/pending")
def pending_requests(user_code: str = Query("")):
    """Get all approval requests awaiting action from the specified user (by role/dept match)."""
    if not user_code:
        raise HTTPException(400, "Missing user_code")
    emp = _approver_emp(user_code)
    if not emp:
        return {"data": []}
    headed = headed_departments(user_code)
    deputied = deputy_departments(user_code)
    rows = []
    all_reqs = fetchall(
        "SELECT * FROM approval_requests WHERE status IN ('pending','in_progress') ORDER BY id DESC"
    )
    for req in all_reqs:
        steps = fetchall(
            "SELECT * FROM workflow_steps WHERE template_id=:id ORDER BY step_order",
            {"id": req["template_id"]}
        )
        current = next((s for s in steps if s["step_order"] == req["current_step"]), None)
        if not current:
            continue
        if _is_approver(current, req, emp, headed, deputied):
            req["logs"] = fetchall(
                "SELECT * FROM approval_logs WHERE request_id=:id ORDER BY id",
                {"id": req["id"]}
            )
            req["current_step_info"] = current
            rows.append(req)
    return {"data": rows}


def _is_approver(step, request, emp, headed=None, deputied=None):
    """Quyền duyệt một bước:
    - admin duyệt tất cả.
    - Trưởng/phó phòng duyệt đơn của NV thuộc phòng mình quản lý
      (departments.head_id/deputy_id, hoặc role head/deputy + cùng phòng,
      hoặc chức vụ Trưởng phòng/Phó phòng + cùng phòng).
    - Không tự duyệt đơn của chính mình (trừ admin).
    - Bước chỉ định người cụ thể / role khác giữ nguyên logic cũ.
    """
    code = emp.get("employee_code", "")
    if _user_role(code) == "admin":
        return True
    if _norm(code) and _norm(code) == _norm(request.get("requester_code")):
        return False
    if step["approver_type"] == "specific":
        return _norm(code) == _norm(step["approver_value"])
    if step["approver_type"] != "role":
        return False

    want = _norm(step["approver_value"])
    is_head_step = want in ("trưởng phòng", "truong phong", "phó phòng", "pho phong",
                            "trưởng/phó phòng", "quản lý", "quan ly")
    req_dept = request.get("requester_dept", "")
    if headed is None:
        headed = headed_departments(code)
    if deputied is None:
        deputied = deputy_departments(code)
    managed = list(headed or []) + list(deputied or [])
    dept_managed = any(same_dept(d, req_dept) for d in managed)

    if is_head_step:
        if dept_managed:
            return True
        # role head/deputy trong users + cùng phòng với người xin
        if _user_role(code) in ("head", "deputy") and same_dept(emp.get("department"), req_dept):
            return True
        pos = _norm(emp.get("position"))
        if (pos.startswith("trưởng phòng") or pos.startswith("phó phòng")) and \
                same_dept(emp.get("department"), req_dept):
            return True
        return False

    pos_match = _norm(emp.get("position")) == want
    if not step["department_match"]:
        return pos_match
    dept_match = same_dept(emp.get("department"), req_dept) or dept_managed
    return pos_match and dept_match


def _get_approval_request(req_id):
    req = fetchone(
        "SELECT * FROM approval_requests WHERE id=:id AND status IN ('pending','in_progress')",
        {"id": req_id}
    )
    if not req:
        raise HTTPException(400, "Request not found or not pending")
    steps = fetchall(
        "SELECT * FROM workflow_steps WHERE template_id=:id ORDER BY step_order",
        {"id": req["template_id"]}
    )
    current_step = next((s for s in steps if s["step_order"] == req["current_step"]), None)
    if not current_step:
        raise HTTPException(400, "Invalid current step")
    return req, steps, current_step


@router.get("/requests/{req_id}")
def get_request(req_id: int):
    row = fetchone("SELECT * FROM approval_requests WHERE id=:id", {"id": req_id})
    if not row:
        raise HTTPException(404, "Request not found")
    row["logs"] = fetchall(
        "SELECT * FROM approval_logs WHERE request_id=:id ORDER BY id",
        {"id": req_id}
    )
    tmpl = fetchone("SELECT * FROM workflow_templates WHERE id=:id", {"id": row["template_id"]})
    row["template"] = tmpl
    row["steps"] = fetchall(
        "SELECT * FROM workflow_steps WHERE template_id=:id ORDER BY step_order",
        {"id": row["template_id"]}
    )
    return row


@router.put("/requests/{req_id}")
def update_request(req_id: int, body: dict):
    existing = fetchone(
        "SELECT * FROM approval_requests WHERE id=:id AND status='draft'", {"id": req_id}
    )
    if not existing:
        raise HTTPException(400, "Only draft requests can be edited")
    fields, params = [], {}
    for col in ["title", "description", "metadata_json"]:
        if col in body:
            fields.append(f"{col}=:{col}")
            params[col] = body[col]
    if not fields:
        return {"success": False}
    params["req_id"] = req_id
    execute(f"UPDATE approval_requests SET {', '.join(fields)}, updated_at=CURRENT_TIMESTAMP::text WHERE id=:req_id", params)
    return {"success": True}


@router.put("/requests/{req_id}/submit")
def submit_request(req_id: int):
    req = fetchone(
        "SELECT * FROM approval_requests WHERE id=:id AND status='draft'", {"id": req_id}
    )
    if not req:
        raise HTTPException(400, "Request not found or not in draft status")
    meta = _validate_leave_meta(_req_meta(req))
    execute(
        "UPDATE approval_requests SET status='pending', metadata_json=:meta, updated_at=CURRENT_TIMESTAMP::text WHERE id=:id",
        {"id": req_id, "meta": json.dumps(meta, ensure_ascii=False)}
    )
    req["metadata_json"] = json.dumps(meta, ensure_ascii=False)
    publish_sync("request_submitted", _req_event(req, {"status": "pending"}))
    _notify_approvers(req)
    return {"success": True}


@router.put("/requests/{req_id}/cancel")
def cancel_request(req_id: int):
    req = fetchone(
        "SELECT * FROM approval_requests WHERE id=:id AND status IN ('draft','pending','in_progress')",
        {"id": req_id}
    )
    if not req:
        raise HTTPException(400, "Request cannot be cancelled")
    execute(
        "UPDATE approval_requests SET status='cancelled', updated_at=CURRENT_TIMESTAMP::text WHERE id=:id",
        {"id": req_id}
    )
    return {"success": True}


@router.put("/requests/{req_id}/approve")
def approve_request(req_id: int, body: dict):
    approver_code = body.get("approver_code", "").strip()
    comment = body.get("comment", "").strip()
    if not approver_code:
        raise HTTPException(400, "Missing approver_code")
    req, steps, current_step = _get_approval_request(req_id)
    emp = _approver_emp(approver_code)
    if not emp:
        raise HTTPException(400, "Approver not found")
    if not _is_approver(current_step, req, emp, headed_departments(approver_code),
                        deputy_departments(approver_code)):
        raise HTTPException(403, "User is not the assigned approver for this step")
    execute(
        "INSERT INTO approval_logs (request_id, step_order, approver_code, approver_name, action, comment) VALUES (:request_id, :step_order, :approver_code, :approver_name, :action, :comment)",
        {"request_id": req_id, "step_order": req["current_step"], "approver_code": approver_code,
         "approver_name": emp["full_name"], "action": "approved", "comment": comment}
    )
    next_step = req["current_step"] + 1
    if next_step > req["total_steps"]:
        execute(
            "UPDATE approval_requests SET status='approved', updated_at=CURRENT_TIMESTAMP::text WHERE id=:id",
            {"id": req_id}
        )
        _materialize_trip_from_request(req)
        new_status = "approved"
    else:
        execute(
            "UPDATE approval_requests SET status='in_progress', current_step=:step, updated_at=CURRENT_TIMESTAMP::text WHERE id=:id",
            {"step": next_step, "id": req_id}
        )
        new_status = "in_progress"
    publish_sync("request_approved", _req_event(req, {
        "status": new_status,
        "approver_code": approver_code,
        "approver_name": emp["full_name"],
    }))
    if new_status == "approved":
        _notify_requester(req, "✅ Đơn đã được duyệt",
                          f"{req.get('title') or 'Đơn của bạn'} — {emp['full_name']} đã duyệt.")
    return {"success": True, "status": new_status}


@router.put("/requests/{req_id}/reject")
def reject_request(req_id: int, body: dict):
    approver_code = body.get("approver_code", "").strip()
    comment = body.get("comment", "").strip()
    if not approver_code:
        raise HTTPException(400, "Missing approver_code")
    req, steps, current_step = _get_approval_request(req_id)
    emp = _approver_emp(approver_code)
    if not emp:
        raise HTTPException(400, "Approver not found")
    if not _is_approver(current_step, req, emp, headed_departments(approver_code),
                        deputy_departments(approver_code)):
        raise HTTPException(403, "User is not the assigned approver for this step")
    execute(
        "INSERT INTO approval_logs (request_id, step_order, approver_code, approver_name, action, comment) VALUES (:request_id, :step_order, :approver_code, :approver_name, :action, :comment)",
        {"request_id": req_id, "step_order": req["current_step"], "approver_code": approver_code,
         "approver_name": emp["full_name"], "action": "rejected", "comment": comment}
    )
    execute(
        "UPDATE approval_requests SET status='rejected', updated_at=CURRENT_TIMESTAMP::text WHERE id=:id",
        {"id": req_id}
    )
    publish_sync("request_rejected", _req_event(req, {
        "status": "rejected",
        "approver_code": approver_code,
        "approver_name": emp["full_name"],
        "comment": comment,
    }))
    _notify_requester(req, "❌ Đơn bị từ chối",
                      f"{req.get('title') or 'Đơn của bạn'} — {emp['full_name']} đã từ chối."
                      + (f" Lý do: {comment}" if comment else ""))
    return {"success": True, "status": "rejected"}
