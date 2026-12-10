# -*- coding: utf-8 -*-
"""
Router "Trợ lý công thức NCUD" — webapp on-prem Golden Farm.

Đặt file này tại: backend/app/routers/ncud.py
Module lõi đặt tại: backend/app/ncud_core.py (import tương đối `..ncud_core`)
Logo đặt tại:      backend/app/assets/logo_golden_farm.png
                   (ncud_core.find_logo_png tìm trong thư mục assets/
                   cạnh file ncud_core.py, rồi chính thư mục chứa core.)

Phân quyền: chỉ user thuộc phòng "Nghiên cứu ứng dụng" hoặc role "admin"
mới dùng được module — kiểm tra ở _require_ncud() cho MỌI endpoint, theo
đúng mẫu _require_* của routers/bookings.py (Header X-User-* +
verify_session trong core/auth.py; verify_session trả về dict của
resolve_effective_identity: user_code / user_role / department /
full_name / headed_departments / deputy_departments).

DB: dùng ..core.db (fetchall/fetchone/execute, params :named kiểu
SQLAlchemy). Ba bảng riêng của module (ncud_recipes / ncud_meta /
ncud_settings) được tạo lười bằng CREATE TABLE IF NOT EXISTS ở lần gọi
API đầu tiên (_ensure_tables) — idempotent, không đụng cơ chế ORM
Base.metadata.create_all dùng chung của webapp (core/database.py).
DDL đầy đủ cũng ghi trong INTEGRATION_ONPREM.md để chạy tay nếu muốn.

DTO khoan dung: body nhận dạng dict thô (như bookings.py), mọi trường
đều có giá trị mặc định — thiếu trường không lỗi 422.
"""

import io
import os
import zipfile
from datetime import datetime
from typing import Optional

from fastapi import APIRouter, Header, HTTPException, Response
from fastapi.responses import StreamingResponse

from ..core.db import fetchall, fetchone, execute
from ..core.auth import verify_session, same_dept
from .. import ncud_core

router = APIRouter(prefix="/api/ncud", tags=["ncud"])

NCUD_DEPARTMENT = "Nghiên cứu ứng dụng"


# ---------------------------------------------------------------------------
# Phân quyền
# ---------------------------------------------------------------------------

def _require_ncud(
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
) -> dict:
    """Chỉ phòng Nghiên cứu ứng dụng hoặc admin mới dùng được module NCUD."""
    user = verify_session(x_user_code, x_user_role, x_user_dept, x_user_token)
    if user.get("user_role") == "admin":
        return user
    if same_dept(user.get("department"), NCUD_DEPARTMENT):
        return user
    raise HTTPException(
        status_code=403,
        detail="Module Trợ lý NCUD chỉ dành cho phòng Nghiên cứu ứng dụng",
    )


# ---------------------------------------------------------------------------
# Bảng riêng của module (tạo lười, idempotent)
# ---------------------------------------------------------------------------

_NCUD_DDL = [
    """
    CREATE TABLE IF NOT EXISTS ncud_recipes (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      display_name TEXT NOT NULL,
      path TEXT,
      ext TEXT,
      mtime DOUBLE PRECISION,
      body TEXT NOT NULL,
      search_blob TEXT NOT NULL,
      search_blob_stripped TEXT NOT NULL,
      duplicate_paths TEXT NOT NULL DEFAULT '[]'
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS ncud_meta (
      key TEXT PRIMARY KEY,
      value TEXT
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS ncud_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS ncud_shares (
      token TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      audience TEXT NOT NULL,
      payload TEXT NOT NULL,
      created_by TEXT,
      created_by_name TEXT,
      created_at TEXT,
      expires_at TEXT,
      revoked INTEGER NOT NULL DEFAULT 0
    )
    """,
]

_tables_ready = False


def _ensure_tables():
    global _tables_ready
    if _tables_ready:
        return
    for ddl in _NCUD_DDL:
        execute(ddl)
    _tables_ready = True


# ---------------------------------------------------------------------------
# Cài đặt (ncud_settings) + bộ nhớ đệm tìm kiếm
# ---------------------------------------------------------------------------

def _get_settings() -> dict:
    """Cài đặt hiện hành: DEFAULT_SETTINGS của core phủ bởi ncud_settings."""
    settings = dict(ncud_core.DEFAULT_SETTINGS)
    rows = fetchall("SELECT key, value FROM ncud_settings")
    for r in rows:
        if r.get("key") in settings or r.get("key") in (
            "muc_dich_gan_nhat", "ngay_can_gan_nhat",
        ):
            settings[r["key"]] = r.get("value") or ""
    return settings


def _upsert_setting(key: str, value: str):
    execute(
        """
        INSERT INTO ncud_settings (key, value) VALUES (:key, :value)
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
        """,
        {"key": key, "value": value},
    )


def _config_for_core(settings: dict) -> dict:
    """Dict config đúng khóa mà ncud_core.export_files / build_preview cần."""
    return {
        "nguoi_de_nghi": settings.get("nguoi_de_nghi") or "",
        "bo_phan": settings.get("bo_phan") or "",
        "dia_diem_nhan": settings.get("dia_diem_nhan") or "",
        "tu_khoa_hang_cty": settings.get("tu_khoa_hang_cty") or "",
        "tu_dong_nghia": settings.get("tu_dong_nghia") or "",
    }


def _effective_nguoi(user: dict, settings: dict) -> str:
    """Người đề nghị = họ tên của nhân viên đang đăng nhập (yêu cầu nghiệp vụ
    2026-12-09). Chỉ khi hồ sơ nhân viên thiếu họ tên mới dùng giá trị cài
    đặt chung trong ncud_settings."""
    name = ""
    if isinstance(user, dict):
        name = (user.get("full_name") or "").strip()
    return name or (settings.get("nguoi_de_nghi") or "")


_search_cache = None


def _search_rows():
    """Nạp (id, display_name, search_blob, search_blob_stripped) 1 lần rồi
    giữ trong RAM — dữ liệu chỉ đổi khi chạy lại script import (kèm restart
    backend) nên cache không cần cơ chế hết hạn."""
    global _search_cache
    if _search_cache is None:
        _search_cache = fetchall(
            "SELECT id, display_name, search_blob, search_blob_stripped "
            "FROM ncud_recipes"
        )
    return _search_cache


def _order_dicts(body: dict):
    """Chuẩn hóa order từ body: list dict {id, name, text}, khoan dung."""
    order = body.get("order") or []
    items = []
    if isinstance(order, list):
        for o in order:
            if isinstance(o, dict):
                items.append({
                    "id": str(o.get("id") or ""),
                    "name": o.get("name") or "",
                    "text": o.get("text") or "",
                })
    return items


def _get_recipe_or_404(rid: str) -> dict:
    row = fetchone(
        "SELECT id, name, display_name, body FROM ncud_recipes WHERE id = :id",
        {"id": rid},
    )
    if not row:
        raise HTTPException(status_code=404, detail="Không tìm thấy món")
    return row


# ---------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------

@router.get("/status")
def ncud_status(
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    _require_ncud(x_user_code, x_user_role, x_user_dept, x_user_token)
    _ensure_tables()
    total = fetchone("SELECT COUNT(*) AS n FROM ncud_recipes")
    meta = {
        r["key"]: r.get("value")
        for r in fetchall("SELECT key, value FROM ncud_meta")
    }

    def _meta_int(key):
        try:
            return int(meta.get(key) or 0)
        except (TypeError, ValueError):
            return 0

    return {
        "total_recipes": (total or {}).get("n") or 0,
        "last_sync": meta.get("last_sync") or "Chưa đồng bộ",
        "total_scanned": _meta_int("total_scanned"),
        "duplicates_filtered": _meta_int("duplicates_filtered"),
    }


@router.post("/search")
def ncud_search(
    body: dict,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    _require_ncud(x_user_code, x_user_role, x_user_dept, x_user_token)
    _ensure_tables()
    tu_khoa = (body or {}).get("tu_khoa") or ""
    return ncud_core.search_recipes(_search_rows(), tu_khoa)


@router.get("/recipes/{rid}")
def ncud_recipe_detail(
    rid: str,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    _require_ncud(x_user_code, x_user_role, x_user_dept, x_user_token)
    _ensure_tables()
    row = _get_recipe_or_404(rid)
    return {
        "id": row["id"],
        "name": row["name"],
        "display_name": row["display_name"],
        "text": row["body"],
    }


@router.post("/split")
def ncud_split(
    body: dict,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    _require_ncud(x_user_code, x_user_role, x_user_dept, x_user_token)
    _ensure_tables()
    rid = str((body or {}).get("id") or "")
    row = _get_recipe_or_404(rid)
    parts = ncud_core.split_multi_recipes(row["name"], row["body"])
    return [{"title": t, "text": x} for t, x in parts]


@router.post("/split-ingredients")
def ncud_split_ingredients(
    body: dict,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    _require_ncud(x_user_code, x_user_role, x_user_dept, x_user_token)
    _ensure_tables()
    settings = _get_settings()
    kt, tm = ncud_core.split_ingredients(
        _order_dicts(body or {}),
        settings.get("tu_khoa_hang_cty") or "",
        settings.get("tu_dong_nghia") or "",
    )
    return {"kt": kt, "tm": tm}


@router.get("/templates")
def ncud_templates(
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    _require_ncud(x_user_code, x_user_role, x_user_dept, x_user_token)
    return [
        {"id": t["id"], "name": t["name"], "desc": t["desc"]}
        for t in ncud_core.MENU_TEMPLATES
    ]


@router.post("/suggest")
def ncud_suggest(
    body: dict,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    _require_ncud(x_user_code, x_user_role, x_user_dept, x_user_token)
    body = body or {}
    template_id, reason = ncud_core.suggest_menu_template(
        _order_dicts(body), body.get("khach") or ""
    )
    return {"template_id": template_id, "reason": reason}


@router.post("/preview")
def ncud_preview(
    body: dict,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    user = _require_ncud(x_user_code, x_user_role, x_user_dept, x_user_token)
    _ensure_tables()
    body = body or {}
    settings = _get_settings()
    # Người/BP/địa điểm cho bản xem trước dạng phiếu: ưu tiên ô nhập trên
    # form (như export), trống thì lấy cấu hình — khớp file xuất thật.
    bo_phan = (body.get("bo_phan") or "").strip() or (settings.get("bo_phan") or "")
    dia_diem = (body.get("dia_diem") or "").strip() or (settings.get("dia_diem_nhan") or "")
    return ncud_core.build_preview(
        _order_dicts(body),
        body.get("template_id") or "",
        body.get("muc_dich") or "",
        body.get("ngay_can") or "",
        settings.get("tu_khoa_hang_cty") or "",
        settings.get("tu_dong_nghia") or "",
        nguoi=_effective_nguoi(user, settings),
        bo_phan=bo_phan,
        dia_diem=dia_diem,
    )


# ---------------------------------------------------------------------------
# Convert PDF qua OnlyOffice Conversion API — chạy ngầm phía server (giống
# routers/formulas.py), user KHÔNG mở OnlyOffice Editor nên điện thoại
# không tốn thời gian nạp trình xem nặng.
# ---------------------------------------------------------------------------

_OO_URL = os.environ.get("ONLYOFFICE_URL", "http://onlyoffice")
_OO_SECRET = os.environ.get("ONLYOFFICE_SECRET", "")
_BACKEND_PUBLIC = os.environ.get("BACKEND_PUBLIC_URL", "http://backend:8000")
_pdf_temp = {}  # token -> (filename, bytes, mime, expires_ts)


def _pdf_store(filename: str, data: bytes, mime: str) -> str:
    import secrets
    import time

    now = time.time()
    for k in [k for k, v in _pdf_temp.items() if v[3] < now]:
        _pdf_temp.pop(k, None)
    token = secrets.token_urlsafe(24)
    _pdf_temp[token] = (filename, data, mime, now + 600)
    return token


@router.get("/_internal/file/{token}")
def ncud_internal_file(token: str):
    """Serve file tạm cho OnlyOffice Server tải về khi convert — cổng bằng
    token ngẫu nhiên (không header X-User-* vì OnlyOffice gọi server-to-server).
    Trả Response có Content-Length (trình tải của OnlyOffice lỗi -4 nếu
    nhận chunked streaming không rõ độ dài)."""
    import time

    item = _pdf_temp.get(token)
    if not item or item[3] < time.time():
        raise HTTPException(status_code=404, detail="File tạm không còn")
    filename, data, mime, _exp = item
    return Response(
        content=data,
        media_type=mime,
        headers={
            "Content-Length": str(len(data)),
            "Content-Disposition": f'attachment; filename="{filename}"',
        },
    )


def _convert_to_pdf(filename: str, filetype: str, token: str) -> bytes:
    import time as _time
    from urllib.parse import urljoin

    import requests

    payload = {
        "async": False,
        "url": f"{_BACKEND_PUBLIC}/api/ncud/_internal/file/{token}",
        "outputtype": "pdf",
        "filetype": filetype,
        "title": filename,
        "key": f"ncud_{int(_time.time())}_{token[:8]}",
    }
    if _OO_SECRET:
        import jwt

        payload["token"] = jwt.encode(payload, _OO_SECRET, algorithm="HS256")
    try:
        r = requests.post(
            urljoin(_OO_URL, "/ConvertService.ashx"),
            json=payload,
            timeout=120,
            headers={"Accept": "application/json"},
        )
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Lỗi kết nối OnlyOffice: {e}")
    if r.status_code != 200:
        raise HTTPException(
            status_code=502, detail=f"Lỗi convert PDF (HTTP {r.status_code})"
        )
    try:
        res = r.json()
    except Exception:
        # OnlyOffice trả XML khi không nhận được Accept: application/json.
        import re

        m = re.search(r"<Error>(-?\d+)</Error>", r.text or "")
        code = m.group(1) if m else "?"
        raise HTTPException(
            status_code=502, detail=f"Lỗi convert PDF (mã {code})"
        )
    if res.get("error"):
        raise HTTPException(
            status_code=502, detail=f"Lỗi convert PDF (mã {res['error']})"
        )
    pdf_url = res.get("fileUrl") or res.get("url")
    if not pdf_url:
        raise HTTPException(status_code=502, detail="Convert PDF không trả file")
    g = requests.get(pdf_url, timeout=60)
    if g.status_code != 200:
        raise HTTPException(status_code=502, detail="Không tải được PDF đã convert")
    return g.content


@router.post("/pdf")
def ncud_pdf(
    body: dict,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    """Sinh 1 phiếu (menu/thumua/xuatkho) rồi convert sang PDF, trả file PDF
    để user in qua mạng LAN hoặc tải về. Không lưu 'lần gần nhất'."""
    user = _require_ncud(x_user_code, x_user_role, x_user_dept, x_user_token)
    _ensure_tables()
    body = body or {}
    loai = (body.get("loai") or "").strip()
    if loai not in ("menu", "thumua", "xuatkho"):
        raise HTTPException(status_code=400, detail="Loại phiếu không hợp lệ")
    options = {
        "menu": loai == "menu",
        "thumua": loai == "thumua",
        "xuatkho": loai == "xuatkho",
        "template_id": body.get("template_id") or "",
        "khach": body.get("khach") or "",
        "bo_phan": body.get("bo_phan") or "",
        "dia_diem": body.get("dia_diem") or "",
        "muc_dich": body.get("muc_dich") or "",
        "ngay_can": body.get("ngay_can") or "",
    }
    settings = _get_settings()
    config = _config_for_core(settings)
    config["nguoi_de_nghi"] = _effective_nguoi(user, settings)
    logo_png = ncud_core.find_logo_png(
        os.path.dirname(os.path.abspath(ncud_core.__file__))
    )
    try:
        files = ncud_core.export_files(
            _order_dicts(body), options, config, logo_png
        )
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Lỗi tạo phiếu: {e}")
    if not files:
        raise HTTPException(status_code=400, detail="Chưa tạo được file phiếu")
    (fname, data), = files.items()
    ext = fname.rsplit(".", 1)[-1].lower()
    mime = (
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        if ext == "docx"
        else "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    )
    token = _pdf_store(fname, data, mime)
    try:
        pdf_bytes = _convert_to_pdf(fname, ext, token)
    finally:
        _pdf_temp.pop(token, None)
    pdf_name = fname.rsplit(".", 1)[0] + ".pdf"
    return StreamingResponse(
        io.BytesIO(pdf_bytes),
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{pdf_name}"'},
    )


@router.get("/logo")
def ncud_logo(
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    """Logo Golden Farm (PNG) cho bản xem trước dạng phiếu — frontend gọi
    bằng axios (kèm header X-User-*) rồi tạo object URL."""
    _require_ncud(x_user_code, x_user_role, x_user_dept, x_user_token)
    logo_png = ncud_core.find_logo_png(
        os.path.dirname(os.path.abspath(ncud_core.__file__))
    )
    if not logo_png:
        raise HTTPException(status_code=404, detail="Chưa có file logo")
    return StreamingResponse(io.BytesIO(logo_png), media_type="image/png")


@router.post("/export")
def ncud_export(
    body: dict,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    user = _require_ncud(x_user_code, x_user_role, x_user_dept, x_user_token)
    _ensure_tables()
    body = body or {}
    options = {
        "menu": bool(body.get("menu")),
        "thumua": bool(body.get("thumua")),
        "xuatkho": bool(body.get("xuatkho")),
        "template_id": body.get("template_id") or "",
        "khach": body.get("khach") or "",
        "bo_phan": body.get("bo_phan") or "",
        "dia_diem": body.get("dia_diem") or "",
        "muc_dich": body.get("muc_dich") or "",
        "ngay_can": body.get("ngay_can") or "",
    }
    if not (options["menu"] or options["thumua"] or options["xuatkho"]):
        raise HTTPException(
            status_code=400, detail="Chưa chọn file nào để xuất"
        )

    settings = _get_settings()
    config = _config_for_core(settings)
    # Người đề nghị trên phiếu = họ tên user đang đăng nhập.
    config["nguoi_de_nghi"] = _effective_nguoi(user, settings)
    # Logo: ncud_core.py nằm ở backend/app/, logo ở backend/app/assets/.
    logo_png = ncud_core.find_logo_png(
        os.path.dirname(os.path.abspath(ncud_core.__file__))
    )
    try:
        files = ncud_core.export_files(
            _order_dicts(body), options, config, logo_png
        )
    except Exception as e:  # lỗi dựng docx/xlsx — báo tiếng Việt cho user
        raise HTTPException(status_code=500, detail=f"Lỗi xuất file: {e}")
    if not files:
        raise HTTPException(
            status_code=400, detail="Chưa chọn file nào để xuất"
        )

    # Lưu "lần gần nhất" để lần sau tự điền sẵn (như bản gốc).
    if (options["muc_dich"] or "").strip():
        _upsert_setting("muc_dich_gan_nhat", options["muc_dich"].strip())
    if (options["ngay_can"] or "").strip():
        _upsert_setting("ngay_can_gan_nhat", options["ngay_can"].strip())

    stamp = datetime.now().strftime("%Y%m%d_%H%M")
    zip_name = f"TroLyNCUD_{stamp}.zip"
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for fname, data in files.items():
            zf.writestr(fname, data)
    payload = buf.getvalue()
    return StreamingResponse(
        iter([payload]),
        media_type="application/zip",
        headers={
            "Content-Disposition": f'attachment; filename="{zip_name}"',
            "Content-Length": str(len(payload)),
        },
    )


@router.get("/config")
def ncud_get_config(
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    user = _require_ncud(x_user_code, x_user_role, x_user_dept, x_user_token)
    _ensure_tables()
    s = _get_settings()
    return {
        # Hiển thị cho user thấy đúng tên sẽ in trên phiếu: họ tên của chính họ.
        "nguoi_de_nghi": _effective_nguoi(user, s),
        "bo_phan": s.get("bo_phan") or "",
        # dia_diem (API) <-> dia_diem_nhan (lưu trữ / core)
        "dia_diem": s.get("dia_diem_nhan") or "",
        "muc_dich_gan_nhat": s.get("muc_dich_gan_nhat") or "",
        "ngay_can_gan_nhat": s.get("ngay_can_gan_nhat") or "",
        "tu_khoa_hang_cty": s.get("tu_khoa_hang_cty") or "",
        "tu_dong_nghia": s.get("tu_dong_nghia") or "",
    }


@router.post("/config")
def ncud_save_config(
    body: dict,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    _require_ncud(x_user_code, x_user_role, x_user_dept, x_user_token)
    _ensure_tables()
    body = body or {}
    # Chỉ cập nhật trường được gửi (khác None); dia_diem -> dia_diem_nhan.
    # nguoi_de_nghi KHÔNG còn sửa ở đây: luôn lấy họ tên user đăng nhập.
    field_map = {
        "bo_phan": "bo_phan",
        "dia_diem": "dia_diem_nhan",
        "tu_khoa_hang_cty": "tu_khoa_hang_cty",
        "tu_dong_nghia": "tu_dong_nghia",
    }
    for api_key, db_key in field_map.items():
        if api_key in body and body.get(api_key) is not None:
            _upsert_setting(db_key, str(body.get(api_key)))
    return {"ok": True}


# ---------------------------------------------------------------------------
# Link chia sẻ (yêu cầu 2026-12-10):
# - Nội bộ: gửi cho user / phòng ban khác — mở link phải ĐĂNG NHẬP web nội
#   bộ (bất kỳ tài khoản nào), dùng cho Menu + Phiếu mua hàng + Phiếu xuất
#   kho. Không hết hạn, thu hồi được.
# - Công khai: cho khách hàng — KHÔNG cần đăng nhập, CHỈ Menu, hạn 30
#   ngày, thu hồi được.
# Link chụp lại order + thông tin phiếu tại thời điểm tạo (payload JSON);
# "Người đề nghị" trên phiếu là người TẠO link, không phải người mở link.
# ---------------------------------------------------------------------------

import json as _json
import secrets as _secrets
from datetime import timedelta as _timedelta

_SHARE_KINDS = ("menu", "thumua", "xuatkho")
_SHARE_PUBLIC_DAYS = 30


def _share_preview(payload: dict, nguoi_name: str):
    """Dựng bản xem trước từ payload đã lưu khi tạo link."""
    settings = _get_settings()
    bo_phan = (payload.get("bo_phan") or "").strip() or (settings.get("bo_phan") or "")
    dia_diem = (payload.get("dia_diem") or "").strip() or (settings.get("dia_diem_nhan") or "")
    return ncud_core.build_preview(
        _order_dicts(payload),
        payload.get("template_id") or "",
        payload.get("muc_dich") or "",
        payload.get("ngay_can") or "",
        settings.get("tu_khoa_hang_cty") or "",
        settings.get("tu_dong_nghia") or "",
        nguoi=nguoi_name or "",
        bo_phan=bo_phan,
        dia_diem=dia_diem,
    )


def _get_share(token: str) -> dict:
    _ensure_tables()
    row = fetchone("SELECT * FROM ncud_shares WHERE token = :t", {"t": token})
    if not row or row.get("revoked"):
        raise HTTPException(
            status_code=404,
            detail="Link chia sẻ không tồn tại hoặc đã bị thu hồi",
        )
    exp = (row.get("expires_at") or "").strip()
    if exp and exp < datetime.now().strftime("%Y-%m-%d %H:%M:%S"):
        raise HTTPException(status_code=410, detail="Link chia sẻ đã hết hạn")
    return row


def _share_view(row: dict) -> dict:
    try:
        payload = _json.loads(row.get("payload") or "{}")
    except Exception:
        payload = {}
    return {
        "kind": row.get("kind"),
        "audience": row.get("audience"),
        "created_by_name": row.get("created_by_name") or "",
        "created_at": row.get("created_at") or "",
        "payload": payload,
        "preview": _share_preview(payload, row.get("created_by_name") or ""),
    }


def _pdf_bytes_for(payload: dict, loai: str, nguoi_name: str) -> bytes:
    """Sinh PDF 1 phiếu từ payload — cùng đường convert OnlyOffice như
    /pdf, nhưng người đề nghị là người tạo link."""
    options = {
        "menu": loai == "menu",
        "thumua": loai == "thumua",
        "xuatkho": loai == "xuatkho",
        "template_id": payload.get("template_id") or "",
        "khach": payload.get("khach") or "",
        "bo_phan": payload.get("bo_phan") or "",
        "dia_diem": payload.get("dia_diem") or "",
        "muc_dich": payload.get("muc_dich") or "",
        "ngay_can": payload.get("ngay_can") or "",
    }
    settings = _get_settings()
    config = _config_for_core(settings)
    config["nguoi_de_nghi"] = nguoi_name or ""
    logo_png = ncud_core.find_logo_png(
        os.path.dirname(os.path.abspath(ncud_core.__file__))
    )
    try:
        files = ncud_core.export_files(_order_dicts(payload), options, config, logo_png)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Lỗi tạo phiếu: {e}")
    if not files:
        raise HTTPException(status_code=400, detail="Chưa tạo được file phiếu")
    (fname, data), = files.items()
    ext = fname.rsplit(".", 1)[-1].lower()
    mime = (
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        if ext == "docx"
        else "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    )
    tmp = _pdf_store(fname, data, mime)
    try:
        return _convert_to_pdf(fname, ext, tmp)
    finally:
        _pdf_temp.pop(tmp, None)


@router.post("/shares")
def ncud_create_share(
    body: dict,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    user = _require_ncud(x_user_code, x_user_role, x_user_dept, x_user_token)
    _ensure_tables()
    body = body or {}
    kind = (body.get("kind") or "").strip()
    audience = (body.get("audience") or "internal").strip()
    if kind not in _SHARE_KINDS:
        raise HTTPException(status_code=400, detail="Loại phiếu không hợp lệ")
    if audience not in ("internal", "public"):
        raise HTTPException(status_code=400, detail="Đối tượng chia sẻ không hợp lệ")
    if audience == "public" and kind != "menu":
        raise HTTPException(
            status_code=400,
            detail="Link công khai cho khách hàng chỉ dùng cho Menu",
        )
    payload = body.get("payload") or {}
    if not _order_dicts(payload):
        raise HTTPException(
            status_code=400, detail="Order đang trống — thêm món trước khi chia sẻ"
        )
    token = _secrets.token_urlsafe(24)
    now = datetime.now()
    expires = ""
    if audience == "public":
        expires = (now + _timedelta(days=_SHARE_PUBLIC_DAYS)).strftime(
            "%Y-%m-%d %H:%M:%S"
        )
    execute(
        """
        INSERT INTO ncud_shares
          (token, kind, audience, payload, created_by, created_by_name,
           created_at, expires_at, revoked)
        VALUES (:t, :k, :a, :p, :cb, :cbn, :ca, :ea, 0)
        """,
        {
            "t": token,
            "k": kind,
            "a": audience,
            "p": _json.dumps(payload, ensure_ascii=False),
            "cb": user.get("user_code") or "",
            "cbn": _effective_nguoi(user, _get_settings()),
            "ca": now.strftime("%Y-%m-%d %H:%M:%S"),
            "ea": expires,
        },
    )
    return {
        "token": token,
        "path": f"/share/ncud/{token}",
        "kind": kind,
        "audience": audience,
        "expires_at": expires,
    }


@router.get("/shares")
def ncud_list_shares(
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    user = _require_ncud(x_user_code, x_user_role, x_user_dept, x_user_token)
    _ensure_tables()
    if user.get("user_role") == "admin":
        rows = fetchall(
            "SELECT * FROM ncud_shares ORDER BY created_at DESC LIMIT 100"
        )
    else:
        rows = fetchall(
            "SELECT * FROM ncud_shares WHERE created_by = :cb "
            "ORDER BY created_at DESC LIMIT 100",
            {"cb": user.get("user_code") or ""},
        )
    out = []
    for r in rows:
        try:
            payload = _json.loads(r.get("payload") or "{}")
        except Exception:
            payload = {}
        items = _order_dicts(payload)
        out.append({
            "token": r.get("token"),
            "kind": r.get("kind"),
            "audience": r.get("audience"),
            "created_by_name": r.get("created_by_name") or "",
            "created_at": r.get("created_at") or "",
            "expires_at": r.get("expires_at") or "",
            "revoked": bool(r.get("revoked")),
            "dish_count": len(items),
            "first_dish": (items[0].get("name") if items else "") or "",
            "path": f"/share/ncud/{r.get('token')}",
        })
    return out


@router.delete("/shares/{token}")
def ncud_revoke_share(
    token: str,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    user = _require_ncud(x_user_code, x_user_role, x_user_dept, x_user_token)
    _ensure_tables()
    row = fetchone("SELECT * FROM ncud_shares WHERE token = :t", {"t": token})
    if not row:
        raise HTTPException(status_code=404, detail="Không tìm thấy link chia sẻ")
    if user.get("user_role") != "admin" and row.get("created_by") != user.get("user_code"):
        raise HTTPException(status_code=403, detail="Chỉ thu hồi được link của mình")
    execute(
        "UPDATE ncud_shares SET revoked = 1 WHERE token = :t", {"t": token}
    )
    return {"ok": True}


@router.get("/shared/{token}")
def ncud_shared_view(
    token: str,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    """Xem link nội bộ: chỉ cần ĐĂNG NHẬP (mọi user/phòng ban), KHÔNG giới
    hạn phòng NCUD — đúng mục đích gửi link cho phòng ban khác."""
    verify_session(x_user_code, x_user_role, x_user_dept, x_user_token)
    return _share_view(_get_share(token))


@router.get("/public/{token}")
def ncud_public_view(token: str):
    """Xem link công khai cho khách hàng: không cần đăng nhập, chỉ link
    audience='public' (tạo cho Menu) mới mở được."""
    row = _get_share(token)
    if row.get("audience") != "public":
        raise HTTPException(status_code=404, detail="Link chia sẻ không tồn tại")
    return _share_view(row)


@router.get("/public/{token}/logo")
def ncud_public_logo(token: str):
    row = _get_share(token)
    if row.get("audience") != "public":
        raise HTTPException(status_code=404, detail="Link chia sẻ không tồn tại")
    logo_png = ncud_core.find_logo_png(
        os.path.dirname(os.path.abspath(ncud_core.__file__))
    )
    if not logo_png:
        raise HTTPException(status_code=404, detail="Chưa có file logo")
    return StreamingResponse(io.BytesIO(logo_png), media_type="image/png")


@router.post("/public/{token}/pdf")
def ncud_public_pdf(token: str):
    """Khách tải PDF Menu từ link công khai."""
    row = _get_share(token)
    if row.get("audience") != "public" or row.get("kind") != "menu":
        raise HTTPException(status_code=404, detail="Link chia sẻ không tồn tại")
    try:
        payload = _json.loads(row.get("payload") or "{}")
    except Exception:
        payload = {}
    pdf_bytes = _pdf_bytes_for(payload, "menu", row.get("created_by_name") or "")
    return StreamingResponse(
        io.BytesIO(pdf_bytes),
        media_type="application/pdf",
        headers={"Content-Disposition": 'attachment; filename="Menu.pdf"'},
    )
