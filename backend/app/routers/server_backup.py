import json, os, re, secrets, shutil, time
from pathlib import Path
from typing import Optional
from fastapi import APIRouter, Header, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel
from app.core.auth import verify_session

router = APIRouter(prefix="/api/admin/server-backup", tags=["server-backup"])
ARCHIVE_DIR = Path(os.environ.get("SERVER_BACKUP_DIR", "/server-backups/server-auto"))
LOG_FILE = Path(os.environ.get("SERVER_BACKUP_LOG", "/server-backups/server-backup.log"))
CONTROL_DIR = Path(os.environ.get("BACKUP_CONTROL_DIR", "/app/storage/backup-control"))
NAME_RE = re.compile(r"^goldenfarm_server_\d{8}_\d{6}\.tar\.gz$")

def _admin(code, role, dept, token):
    user = verify_session(code, role, dept, token)
    if user.get("user_role") != "admin":
        raise HTTPException(403, "Chỉ admin được quản lý backup máy chủ")
    return user

def _status():
    CONTROL_DIR.mkdir(parents=True, exist_ok=True)
    data = {}
    p = CONTROL_DIR / "status.json"
    if p.exists():
        try: data = json.loads(p.read_text(encoding="utf-8"))
        except Exception: data = {}
    archives = []
    if ARCHIVE_DIR.exists():
        for f in sorted(ARCHIVE_DIR.glob("goldenfarm_server_*.tar.gz"), reverse=True):
            if NAME_RE.match(f.name):
                st = f.stat()
                archives.append({"filename": f.name, "size": st.st_size, "created_at": time.strftime("%Y-%m-%dT%H:%M:%S+07:00", time.localtime(st.st_mtime))})
    log_tail = []
    if LOG_FILE.exists():
        try: log_tail = LOG_FILE.read_text(encoding="utf-8", errors="replace").splitlines()[-60:]
        except Exception: pass
    disk = shutil.disk_usage(str(ARCHIVE_DIR)) if ARCHIVE_DIR.exists() else None
    return {
        "schedule": data.get("schedule", {"hour": 2, "minute": 0, "retention_days": 14, "enabled": True}),
        "next_run": data.get("next_run"), "timer_active": data.get("timer_active"),
        "running": bool(data.get("running")), "current_action": data.get("current_action"),
        "last_run_at": data.get("last_run_at"), "last_status": data.get("last_status"),
        "last_error": data.get("last_error"), "last_restore_test": data.get("last_restore_test"),
        "archives": archives, "archive_count": len(archives),
        "total_bytes": sum(a["size"] for a in archives),
        "disk_free_bytes": disk.free if disk else None,
        "log_tail": log_tail,
        "pending_request": (CONTROL_DIR / "request.json").exists(),
    }

def _request(action, payload, user):
    CONTROL_DIR.mkdir(parents=True, exist_ok=True)
    if (CONTROL_DIR / "request.json").exists():
        raise HTTPException(409, "Đang có tác vụ backup chờ/chạy, vui lòng đợi hoàn tất")
    req = {"action": action, "requested_at": time.time(), "requested_by": user.get("user_code") or "admin", **payload}
    tmp = CONTROL_DIR / "request.tmp"
    tmp.write_text(json.dumps(req), encoding="utf-8")
    tmp.replace(CONTROL_DIR / "request.json")
    return {"queued": True, "action": action}

class RestoreTestRequest(BaseModel):
    filename: str
class ScheduleRequest(BaseModel):
    hour: int
    minute: int = 0
    retention_days: int = 14
class TicketRequest(BaseModel):
    filename: str

@router.get("")
def get_status(x_user_code: Optional[str] = Header(None, alias="X-User-Code"), x_user_role: Optional[str] = Header(None, alias="X-User-Role"), x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"), x_user_token: Optional[str] = Header(None, alias="X-User-Token")):
    _admin(x_user_code, x_user_role, x_user_dept, x_user_token)
    return {"status": "success", "data": _status()}

@router.post("/run-now")
def run_now(x_user_code: Optional[str] = Header(None, alias="X-User-Code"), x_user_role: Optional[str] = Header(None, alias="X-User-Role"), x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"), x_user_token: Optional[str] = Header(None, alias="X-User-Token")):
    user = _admin(x_user_code, x_user_role, x_user_dept, x_user_token)
    return {"status": "success", "data": _request("run", {}, user)}

@router.post("/restore-test")
def restore_test(data: RestoreTestRequest, x_user_code: Optional[str] = Header(None, alias="X-User-Code"), x_user_role: Optional[str] = Header(None, alias="X-User-Role"), x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"), x_user_token: Optional[str] = Header(None, alias="X-User-Token")):
    user = _admin(x_user_code, x_user_role, x_user_dept, x_user_token)
    if not NAME_RE.match(data.filename) or not (ARCHIVE_DIR / data.filename).exists():
        raise HTTPException(404, "Không tìm thấy gói backup máy chủ")
    return {"status": "success", "data": _request("restore-test", {"filename": data.filename}, user)}

@router.put("/schedule")
def save_schedule(data: ScheduleRequest, x_user_code: Optional[str] = Header(None, alias="X-User-Code"), x_user_role: Optional[str] = Header(None, alias="X-User-Role"), x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"), x_user_token: Optional[str] = Header(None, alias="X-User-Token")):
    user = _admin(x_user_code, x_user_role, x_user_dept, x_user_token)
    if not (0 <= data.hour <= 23 and 0 <= data.minute <= 59 and 1 <= data.retention_days <= 30):
        raise HTTPException(400, "Giờ 0-23, phút 0-59, giữ 1-30 ngày")
    return {"status": "success", "data": _request("schedule", data.model_dump(), user)}

@router.post("/download-ticket")
def download_ticket(data: TicketRequest, x_user_code: Optional[str] = Header(None, alias="X-User-Code"), x_user_role: Optional[str] = Header(None, alias="X-User-Role"), x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"), x_user_token: Optional[str] = Header(None, alias="X-User-Token")):
    _admin(x_user_code, x_user_role, x_user_dept, x_user_token)
    if not NAME_RE.match(data.filename) or not (ARCHIVE_DIR / data.filename).exists():
        raise HTTPException(404, "Không tìm thấy gói backup máy chủ")
    CONTROL_DIR.mkdir(parents=True, exist_ok=True)
    ticket = secrets.token_urlsafe(32)
    (CONTROL_DIR / f"ticket-{ticket}.json").write_text(json.dumps({"filename": data.filename, "expires": time.time() + 300}), encoding="utf-8")
    return {"status": "success", "data": {"url": f"/api/admin/server-backup/download?ticket={ticket}"}}

@router.get("/download")
def download(ticket: str):
    if not re.fullmatch(r"[A-Za-z0-9_-]{20,}", ticket):
        raise HTTPException(403, "Link tải không hợp lệ")
    p = CONTROL_DIR / f"ticket-{ticket}.json"
    if not p.exists():
        raise HTTPException(403, "Link tải đã hết hạn")
    data = json.loads(p.read_text(encoding="utf-8")); p.unlink(missing_ok=True)
    if data.get("expires", 0) < time.time() or not NAME_RE.match(data.get("filename", "")):
        raise HTTPException(403, "Link tải đã hết hạn")
    f = ARCHIVE_DIR / data["filename"]
    if not f.exists():
        raise HTTPException(404, "Không tìm thấy gói backup máy chủ")
    return FileResponse(f, media_type="application/gzip", filename=f.name, headers={"X-Accel-Buffering": "no", "Cache-Control": "no-store"})
