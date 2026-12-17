from typing import List, Optional
from fastapi import APIRouter, File, Header, HTTPException, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel

from app.core.auth import verify_session
from app.services.module_backup_service import (
    BACKUP_BASE,
    create_backup,
    delete_backup,
    get_backup_overview,
    get_schedule_config,
    inspect_backup,
    list_backups,
    preview_module,
    restore_backup,
    run_scheduled_backup_now,
    save_schedule_config,
    upload_backup,
)

router = APIRouter(prefix="/api/admin/module-backups", tags=["module-backups"])


class ScanRequest(BaseModel):
    module: str
    start_date: str = ""
    end_date: str = ""


class CreateRequest(BaseModel):
    module: str
    start_date: Optional[str] = None
    end_date: Optional[str] = None
    record_ids: List[int] = []
    cleanup: bool = False
    include_sensitive: bool = False


class RestoreRequest(BaseModel):
    filename: str


class ScheduleUpdateRequest(BaseModel):
    enabled: Optional[bool] = None
    hour: Optional[int] = None
    minute: Optional[int] = None
    modules: Optional[List[str]] = None
    include_sensitive: Optional[bool] = None
    retention_count: Optional[int] = None


def _require_admin(
    code: Optional[str],
    role: Optional[str],
    dept: Optional[str],
    token: Optional[str],
) -> dict:
    user = verify_session(code, role, dept, token)
    if user.get("user_role") != "admin":
        raise HTTPException(403, "Chỉ admin được quản lý backup hệ thống")
    return user


@router.get("/overview")
def overview(
    x_user_code=Header(None, alias="X-User-Code"),
    x_user_role=Header(None, alias="X-User-Role"),
    x_user_dept=Header(None, alias="X-User-Dept"),
    x_user_token=Header(None, alias="X-User-Token"),
):
    _require_admin(x_user_code, x_user_role, x_user_dept, x_user_token)
    return {"status": "success", "data": get_backup_overview()}


@router.get("/schedule")
def get_schedule(
    x_user_code=Header(None, alias="X-User-Code"),
    x_user_role=Header(None, alias="X-User-Role"),
    x_user_dept=Header(None, alias="X-User-Dept"),
    x_user_token=Header(None, alias="X-User-Token"),
):
    _require_admin(x_user_code, x_user_role, x_user_dept, x_user_token)
    return {"status": "success", "data": get_schedule_config()}


@router.put("/schedule")
def update_schedule(
    data: ScheduleUpdateRequest,
    x_user_code=Header(None, alias="X-User-Code"),
    x_user_role=Header(None, alias="X-User-Role"),
    x_user_dept=Header(None, alias="X-User-Dept"),
    x_user_token=Header(None, alias="X-User-Token"),
):
    _require_admin(x_user_code, x_user_role, x_user_dept, x_user_token)
    try:
        patch = data.model_dump(exclude_none=True) if hasattr(data, "model_dump") else data.dict(exclude_none=True)
        return {"status": "success", "data": save_schedule_config(patch)}
    except ValueError as exc:
        raise HTTPException(400, str(exc))


@router.post("/schedule/run-now")
def trigger_schedule_now(
    x_user_code=Header(None, alias="X-User-Code"),
    x_user_role=Header(None, alias="X-User-Role"),
    x_user_dept=Header(None, alias="X-User-Dept"),
    x_user_token=Header(None, alias="X-User-Token"),
):
    user = _require_admin(x_user_code, x_user_role, x_user_dept, x_user_token)
    try:
        return {
            "status": "success",
            "data": run_scheduled_backup_now(triggered_by=user.get("user_code") or "admin"),
        }
    except Exception as exc:
        raise HTTPException(500, f"Lỗi chạy backup tự động: {exc}")


@router.post("/scan")
def scan(
    data: ScanRequest,
    x_user_code=Header(None, alias="X-User-Code"),
    x_user_role=Header(None, alias="X-User-Role"),
    x_user_dept=Header(None, alias="X-User-Dept"),
    x_user_token=Header(None, alias="X-User-Token"),
):
    _require_admin(x_user_code, x_user_role, x_user_dept, x_user_token)
    try:
        return {"status": "success", "data": preview_module(data.module, data.start_date, data.end_date)}
    except ValueError as exc:
        raise HTTPException(400, str(exc))


@router.post("", status_code=201)
def create(
    data: CreateRequest,
    x_user_code=Header(None, alias="X-User-Code"),
    x_user_role=Header(None, alias="X-User-Role"),
    x_user_dept=Header(None, alias="X-User-Dept"),
    x_user_token=Header(None, alias="X-User-Token"),
):
    user = _require_admin(x_user_code, x_user_role, x_user_dept, x_user_token)
    try:
        result = create_backup(
            module=data.module,
            start_date=data.start_date,
            end_date=data.end_date,
            record_ids=data.record_ids,
            cleanup=data.cleanup,
            include_sensitive=data.include_sensitive,
            created_by=user.get("user_code") or "admin",
        )
        return {"status": "success", "data": result}
    except ValueError as exc:
        raise HTTPException(400, str(exc))


@router.get("")
def listing(
    x_user_code=Header(None, alias="X-User-Code"),
    x_user_role=Header(None, alias="X-User-Role"),
    x_user_dept=Header(None, alias="X-User-Dept"),
    x_user_token=Header(None, alias="X-User-Token"),
):
    _require_admin(x_user_code, x_user_role, x_user_dept, x_user_token)
    return {"status": "success", "data": list_backups()}


@router.post("/upload", status_code=201)
def upload(
    file: UploadFile = File(...),
    x_user_code=Header(None, alias="X-User-Code"),
    x_user_role=Header(None, alias="X-User-Role"),
    x_user_dept=Header(None, alias="X-User-Dept"),
    x_user_token=Header(None, alias="X-User-Token"),
):
    _require_admin(x_user_code, x_user_role, x_user_dept, x_user_token)
    if not (file.filename or "").lower().endswith(".zip"):
        raise HTTPException(400, "Chỉ chấp nhận file .zip")
    try:
        return {"status": "success", "data": upload_backup(file.file)}
    except ValueError as exc:
        raise HTTPException(400, str(exc))


@router.post("/restore")
def restore(
    data: RestoreRequest,
    x_user_code=Header(None, alias="X-User-Code"),
    x_user_role=Header(None, alias="X-User-Role"),
    x_user_dept=Header(None, alias="X-User-Dept"),
    x_user_token=Header(None, alias="X-User-Token"),
):
    _require_admin(x_user_code, x_user_role, x_user_dept, x_user_token)
    try:
        return {"status": "success", "data": restore_backup(data.filename)}
    except (ValueError, FileNotFoundError) as exc:
        raise HTTPException(400, str(exc))


@router.get("/{filename}/inspect")
def inspect_file(
    filename: str,
    x_user_code=Header(None, alias="X-User-Code"),
    x_user_role=Header(None, alias="X-User-Role"),
    x_user_dept=Header(None, alias="X-User-Dept"),
    x_user_token=Header(None, alias="X-User-Token"),
):
    _require_admin(x_user_code, x_user_role, x_user_dept, x_user_token)
    try:
        return {"status": "success", "data": inspect_backup(filename)}
    except FileNotFoundError as exc:
        raise HTTPException(404, str(exc))
    except ValueError as exc:
        raise HTTPException(400, str(exc))


@router.get("/{filename}/download")
def download(
    filename: str,
    x_user_code=Header(None, alias="X-User-Code"),
    x_user_role=Header(None, alias="X-User-Role"),
    x_user_dept=Header(None, alias="X-User-Dept"),
    x_user_token=Header(None, alias="X-User-Token"),
):
    _require_admin(x_user_code, x_user_role, x_user_dept, x_user_token)
    path = BACKUP_BASE / filename
    if path.name != filename or not path.is_file():
        raise HTTPException(404, "Không tìm thấy backup")
    return FileResponse(path, filename=filename, media_type="application/zip")


@router.delete("/{filename}")
def remove(
    filename: str,
    x_user_code=Header(None, alias="X-User-Code"),
    x_user_role=Header(None, alias="X-User-Role"),
    x_user_dept=Header(None, alias="X-User-Dept"),
    x_user_token=Header(None, alias="X-User-Token"),
):
    _require_admin(x_user_code, x_user_role, x_user_dept, x_user_token)
    try:
        delete_backup(filename)
        return {"status": "success"}
    except FileNotFoundError as exc:
        raise HTTPException(404, str(exc))
