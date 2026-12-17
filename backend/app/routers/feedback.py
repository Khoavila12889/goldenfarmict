# -*- coding: utf-8 -*-
"""
Router góp ý cải thiện app/web — /api/feedback (bot nhỏ cạnh bong bóng chat).

Logic (2026-12-14, lệnh anh Khoa): rất nhiều user góp ý phản hồi cải thiện
GoldenFarmICT — cho họ một bot nhỏ ngay cạnh bong bóng chat để gửi góp ý
kèm ngữ cảnh (trang đang xem, phiên bản app, ảnh chụp màn hình), IT/admin
xem + đổi trạng thái + trả lời ngay trong panel đó, user theo dõi được
góp ý của mình đã xử lý tới đâu.

- POST  /api/feedback            : user đăng nhập gửi góp ý (push báo admin)
- GET   /api/feedback?scope=mine : góp ý của chính mình
- GET   /api/feedback?scope=all  : chỉ admin — tất cả, lọc ?status=
- PATCH /api/feedback/{id}       : chỉ admin — trạng thái + trả lời (push báo user)
- GET   /api/feedback/{id}/image : ảnh đính kèm (chủ góp ý hoặc admin)

Bảng app_feedback tạo lười (CREATE TABLE IF NOT EXISTS), ảnh lưu
storage/feedback/. Trạng thái: moi -> dang_xu_ly -> da_xong | tu_choi.
"""

import base64
import os
import re
import uuid
from typing import Optional

from fastapi import APIRouter, Body, Depends, Header, HTTPException, Query
from fastapi.responses import FileResponse

from ..core.auth import verify_session
from ..core.db import fetchall, fetchone, execute, insert

router = APIRouter(prefix="/api/feedback", tags=["feedback"])

CATEGORIES = {"loi", "gop_y", "tinh_nang", "khac"}
STATUSES = {"moi", "dang_xu_ly", "da_xong", "tu_choi"}
STATUS_LABEL = {
    "moi": "Mới",
    "dang_xu_ly": "Đang xử lý",
    "da_xong": "Đã xong",
    "tu_choi": "Không thực hiện",
}
IMAGE_DIR = os.path.join(os.path.dirname(__file__), "..", "..", "storage", "feedback")
_ready = False


def _ensure_table():
    global _ready
    if _ready:
        return
    execute(
        """
        CREATE TABLE IF NOT EXISTS app_feedback (
            id SERIAL PRIMARY KEY,
            user_code VARCHAR(32) NOT NULL,
            user_name VARCHAR(128),
            department VARCHAR(128),
            category VARCHAR(16) NOT NULL DEFAULT 'gop_y',
            content TEXT NOT NULL,
            page VARCHAR(256),
            app_version VARCHAR(32),
            image_file VARCHAR(128),
            status VARCHAR(16) NOT NULL DEFAULT 'moi',
            reply TEXT,
            replied_by VARCHAR(32),
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
        """
    )
    _ready = True


def _require_user(
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
) -> dict:
    return verify_session(x_user_code, x_user_role, x_user_dept, x_user_token)


def _is_admin(user: dict) -> bool:
    return user.get("user_role") == "admin"


def _save_image(data_url: str) -> Optional[str]:
    match = re.match(r"^data:image/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$", data_url or "")
    if not match:
        raise HTTPException(status_code=400, detail="Ảnh đính kèm không hợp lệ")
    if len(match.group(2)) > 2_800_000:  # ~2MB nhị phân
        raise HTTPException(status_code=400, detail="Ảnh quá lớn (tối đa ~2MB)")
    ext = {"jpeg": "jpg", "png": "png", "webp": "webp"}[match.group(1)]
    os.makedirs(IMAGE_DIR, exist_ok=True)
    name = f"{uuid.uuid4().hex}.{ext}"
    with open(os.path.join(IMAGE_DIR, name), "wb") as fh:
        fh.write(base64.b64decode(match.group(2)))
    return name


def _notify(codes, title, body):
    try:
        from ..core.push import notify_user

        for code in codes:
            if code:
                notify_user(code, title, body, "/")
    except Exception:
        pass  # push lỗi không chặn góp ý


def _row_out(row: dict) -> dict:
    return {
        "id": row["id"],
        "user_code": row["user_code"],
        "user_name": row.get("user_name") or row["user_code"],
        "department": row.get("department") or "",
        "category": row["category"],
        "content": row["content"],
        "page": row.get("page") or "",
        "app_version": row.get("app_version") or "",
        "has_image": bool(row.get("image_file")),
        "status": row["status"],
        "status_label": STATUS_LABEL.get(row["status"], row["status"]),
        "reply": row.get("reply") or "",
        "created_at": str(row["created_at"]) if row.get("created_at") else "",
        "updated_at": str(row["updated_at"]) if row.get("updated_at") else "",
    }


@router.post("", status_code=201)
def create_feedback(payload: dict = Body({}), user: dict = Depends(_require_user)):
    _ensure_table()
    content = (payload.get("content") or "").strip()
    if len(content) < 3:
        raise HTTPException(status_code=400, detail="Nội dung góp ý quá ngắn")
    if len(content) > 2000:
        raise HTTPException(status_code=400, detail="Nội dung tối đa 2000 ký tự")
    category = payload.get("category") if payload.get("category") in CATEGORIES else "gop_y"

    today = fetchone(
        "SELECT COUNT(*) AS n FROM app_feedback WHERE user_code = :code AND created_at::date = CURRENT_DATE",
        {"code": user["user_code"]},
    )
    if today and int(today["n"]) >= 30:
        raise HTTPException(status_code=429, detail="Hôm nay bạn đã gửi nhiều góp ý, mai gửi tiếp nhé")

    image_file = _save_image(payload["image_data_url"]) if payload.get("image_data_url") else None
    fid = insert(
        """
        INSERT INTO app_feedback (user_code, user_name, department, category, content,
                                  page, app_version, image_file)
        VALUES (:code, :name, :dept, :category, :content, :page, :version, :image)
        RETURNING id
        """,
        {
            "code": user["user_code"],
            "name": user.get("full_name") or user["user_code"],
            "dept": user.get("department") or "",
            "category": category,
            "content": content,
            "page": (payload.get("page") or "")[:256],
            "version": (payload.get("app_version") or "")[:32],
            "image": image_file,
        },
    )
    admins = fetchall("SELECT employee_code FROM users WHERE role = 'admin'")
    _notify(
        [a["employee_code"] for a in admins if a["employee_code"] != user["user_code"]],
        "Góp ý cải thiện mới",
        f"{user.get('full_name') or user['user_code']}: {content[:120]}",
    )
    return {"success": True, "id": fid}


@router.get("")
def list_feedback(
    scope: str = Query("mine", pattern="^(mine|all)$"),
    status: str = Query("", max_length=16),
    user: dict = Depends(_require_user),
):
    _ensure_table()
    if scope == "all":
        if not _is_admin(user):
            raise HTTPException(status_code=403, detail="Chỉ admin xem được tất cả góp ý")
        sql = "SELECT * FROM app_feedback"
        params = {}
        if status in STATUSES:
            sql += " WHERE status = :status"
            params["status"] = status
        sql += " ORDER BY (status = 'moi') DESC, created_at DESC LIMIT 200"
        rows = fetchall(sql, params)
        counts = fetchall("SELECT status, COUNT(*) AS n FROM app_feedback GROUP BY status")
    else:
        rows = fetchall(
            "SELECT * FROM app_feedback WHERE user_code = :code ORDER BY created_at DESC LIMIT 100",
            {"code": user["user_code"]},
        )
        counts = []
    return {
        "success": True,
        "is_admin": _is_admin(user),
        "counts": {c["status"]: int(c["n"]) for c in counts},
        "items": [_row_out(r) for r in rows],
    }


@router.patch("/{feedback_id}")
def update_feedback(feedback_id: int, payload: dict = Body({}), user: dict = Depends(_require_user)):
    _ensure_table()
    if not _is_admin(user):
        raise HTTPException(status_code=403, detail="Chỉ admin xử lý góp ý")
    row = fetchone("SELECT * FROM app_feedback WHERE id = :id", {"id": feedback_id})
    if not row:
        raise HTTPException(status_code=404, detail="Không tìm thấy góp ý")
    status = payload.get("status") if payload.get("status") in STATUSES else row["status"]
    reply = (payload.get("reply") or "").strip()[:2000] or row.get("reply")
    execute(
        """
        UPDATE app_feedback
        SET status = :status, reply = :reply, replied_by = :by, updated_at = CURRENT_TIMESTAMP
        WHERE id = :id
        """,
        {"status": status, "reply": reply, "by": user["user_code"], "id": feedback_id},
    )
    if row["user_code"] != user["user_code"]:
        _notify(
            [row["user_code"]],
            "Góp ý của bạn đã được xử lý",
            f"Trạng thái: {STATUS_LABEL.get(status, status)}"
            + (f" — {reply[:120]}" if reply else ""),
        )
    return {"success": True}


@router.get("/{feedback_id}/image")
def feedback_image(feedback_id: int, user: dict = Depends(_require_user)):
    _ensure_table()
    row = fetchone("SELECT user_code, image_file FROM app_feedback WHERE id = :id", {"id": feedback_id})
    if not row or not row.get("image_file"):
        raise HTTPException(status_code=404, detail="Không có ảnh")
    if not _is_admin(user) and row["user_code"] != user["user_code"]:
        raise HTTPException(status_code=403, detail="Không có quyền xem ảnh này")
    path = os.path.join(IMAGE_DIR, os.path.basename(row["image_file"]))
    if not os.path.isfile(path):
        raise HTTPException(status_code=404, detail="Ảnh không còn trên máy chủ")
    return FileResponse(path)
