"""
Salary User Router
Cho phép employee xem phiếu lương dạng JSON, tải PDF.
"""
from fastapi import APIRouter, HTTPException, BackgroundTasks
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from pathlib import Path
import json
import logging
import os

from ..core.db import fetchall, fetchone, execute, insert
from ..core.auth import verify_token
from ..utils.pdf_generator import generate_single_pdf_from_json

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/salary", tags=["Salary"])

TEMPLATE_PATHS = [
    Path('/app/templates/luong.docx'),
    Path(__file__).parent.parent.parent / 'templates' / 'luong.docx',
    Path(__file__).parent.parent.parent.parent / 'frontend' / 'src' / 'template' / 'luong.docx',
    Path(__file__).parent.parent.parent / 'frontend' / 'src' / 'template' / 'luong.docx',
]
TEMPLATE_PATH = next((p for p in TEMPLATE_PATHS if p.exists()), None)


class ViewSalaryReq(BaseModel):
    employee_code: str
    month: str
    password: str = ""
    token: str = ""
    role: str = ""
    images: list[str] = Field(default_factory=list, max_length=7)
    challenge: str = ""


def _check_pdf_permission(employee_code: str) -> bool:
    row = fetchone(
        "SELECT can_view FROM user_permissions WHERE employee_code = :emp_code AND module = :module",
        {"emp_code": employee_code, "module": "salary-pdf"}
    )
    return bool(row["can_view"]) if row else False



def _face_unlock_ok(req: ViewSalaryReq) -> bool:
    if not req.images and not req.challenge:
        return False
    from .face_attendance import _identify_motion
    ident = _identify_motion(req.employee_code, req.images, req.challenge)
    return str(ident.get("code") or "") == str(req.employee_code)



def _require_salary_unlock(req: ViewSalaryReq, stored_password: str | None) -> None:
    has_password = bool(stored_password and stored_password.strip())
    if has_password and req.password == stored_password:
        return
    if _face_unlock_ok(req):
        return
    if not has_password:
        message = "Phiếu chưa đặt mật khẩu. Vui lòng xác thực bằng khuôn mặt."
        if req.images:
            message = "Chưa xác thực được khuôn mặt. Hãy thử lại hoặc liên hệ quản trị viên."
    elif req.images:
        message = "Chưa xác thực được khuôn mặt. Hãy thử lại hoặc nhập mật khẩu phiếu lương."
    elif req.password:
        message = "Mật khẩu phiếu lương không đúng."
    else:
        message = "Nhập mật khẩu phiếu lương hoặc xác thực bằng khuôn mặt."
    raise HTTPException(401, message, headers={"X-Salary-Auth": "either" if has_password else "face"})


@router.post("/verify-and-view")
def verify_salary(req: ViewSalaryReq):
    if not req.employee_code or not req.month:
        raise HTTPException(status_code=400, detail="Thiếu employee_code hoặc month")

    if not verify_token(req.employee_code, req.token, req.role):
        raise HTTPException(status_code=401, detail="Phiên đăng nhập không hợp lệ")

    # Ưu tiên đọc từ salaries (full JSON)
    record = fetchone(
        "SELECT password, data_json, created_at, payment_date FROM salaries WHERE employee_code = :emp_code AND month = :month",
        {"emp_code": req.employee_code, "month": req.month}
    )

    if record:
        _require_salary_unlock(req, record.get("password"))
        try:
            salary_data = json.loads(record["data_json"])
        except Exception:
            raise HTTPException(status_code=500, detail="Dữ liệu lương bị lỗi")
        return {
            "status": "success",
            "employee_code": req.employee_code,
            "month": req.month,
            "data": salary_data,
            "upload_date": record.get("created_at", ""),
            "payment_date": record.get("payment_date", ""),
            "pdf_enabled": _check_pdf_permission(req.employee_code)
        }

    # Fallback: đọc từ salary_slips (admin import)
    slip = fetchone(
        """SELECT basic_salary, allowances, bonus, deductions, net_salary, notes, created_at
           FROM salary_slips WHERE employee_code = :emp_code AND month = :month""",
        {"emp_code": req.employee_code, "month": req.month}
    )

    if slip:
        _require_salary_unlock(req, None)
        # Lấy thông tin nhân viên
        emp = fetchone(
            "SELECT full_name, department, position FROM employees WHERE employee_code = :code",
            {"code": req.employee_code}
        )
        salary_data = {
            "ID": req.employee_code,
            "NAME": emp.get("full_name", "") if emp else "",
            "PB": emp.get("department", "") if emp else "",
            "CHUCVU": emp.get("position", "") if emp else "",
            "LUONGCB": slip.get("basic_salary", 0),
            "PHUTCAP": slip.get("allowances", 0),
            "THUONG": slip.get("bonus", 0),
            "KHAOTRU": slip.get("deductions", 0),
            "THUCNHAN": slip.get("net_salary", 0),
            "GHICHU": slip.get("notes", ""),
        }
        return {
            "status": "success",
            "employee_code": req.employee_code,
            "month": req.month,
            "data": salary_data,
            "upload_date": slip.get("created_at", ""),
            "pdf_enabled": _check_pdf_permission(req.employee_code)
        }

    raise HTTPException(status_code=404, detail="Chưa có phiếu lương cho tháng này")


@router.get("/available-months")
def get_available_months(
    employee_code: str = None,
    token: str = None,
    role: str = None
):
    if not employee_code:
        raise HTTPException(status_code=400, detail="Missing employee_code")
    if not verify_token(employee_code, token, role):
        raise HTTPException(status_code=401, detail="Invalid token")

    rows = fetchall("""
        SELECT month, created_at FROM (
            SELECT month, created_at FROM salaries WHERE employee_code = :emp_code
            UNION
            SELECT month, created_at FROM salary_slips WHERE employee_code = :emp_code
        ) combined ORDER BY month DESC
    """, {"emp_code": employee_code})
    return {"data": rows, "total": len(rows)}


@router.post("/export-pdf")
def employee_export_pdf(req: ViewSalaryReq, background_tasks: BackgroundTasks):
    if not req.employee_code or not req.month:
        raise HTTPException(status_code=400, detail="Thiếu employee_code hoặc month")
    if not verify_token(req.employee_code, req.token, req.role):
        raise HTTPException(status_code=401, detail="Phiên đăng nhập không hợp lệ")
    if not _check_pdf_permission(req.employee_code):
        raise HTTPException(status_code=403, detail="Bạn không có quyền tải PDF. Vui lòng liên hệ Admin.")
    if not TEMPLATE_PATH or not TEMPLATE_PATH.exists():
        raise HTTPException(status_code=500, detail="Template file luong.docx not found")

    record = fetchone(
        "SELECT password, data_json FROM salaries WHERE employee_code = :emp_code AND month = :month",
        {"emp_code": req.employee_code, "month": req.month}
    )

    if not record:
        raise HTTPException(status_code=404, detail="Chưa có phiếu lương cho tháng này")

    _require_salary_unlock(req, record.get("password"))

    try:
        salary_data = json.loads(record["data_json"])
    except Exception:
        raise HTTPException(status_code=500, detail="Dữ liệu lương bị lỗi")

    pdf_password = record["password"] if record["password"] else ""

    output_dir = Path("temp_pdf_gen")
    output_dir.mkdir(parents=True, exist_ok=True)
    safe_code = req.employee_code.replace('/', '_').replace('\\', '_')
    output_path = output_dir / f"{safe_code}_{req.month}.pdf"

    try:
        generate_single_pdf_from_json(salary_data, str(TEMPLATE_PATH), str(output_path), pdf_password)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Lỗi tạo PDF: {str(e)}")

    if not output_path.exists():
        raise HTTPException(status_code=500, detail="Không thể tạo file PDF")

    background_tasks.add_task(os.unlink, str(output_path))

    return FileResponse(
        str(output_path),
        media_type="application/pdf",
        filename=f"luong_{safe_code}_{req.month}.pdf"
    )
