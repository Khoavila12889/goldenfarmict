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
import json as _json
import logging
import os
import re as _re
import unicodedata as _unicodedata
import zipfile
from datetime import datetime
from typing import Optional

from fastapi import (APIRouter, File, Form, Header, HTTPException,
                     Response, UploadFile)
from fastapi.responses import RedirectResponse, StreamingResponse

from ..core.db import fetchall, fetchone, execute
from ..core.auth import verify_session, same_dept
from .. import ncud_core
from .. import ncud_work_report

router = APIRouter(prefix="/api/ncud", tags=["ncud"])
_log = logging.getLogger("ncud")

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
            "muc_dich_gan_nhat", "ngay_can_gan_nhat", "ma_quan_tri",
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



# ---------------------------------------------------------------------------
# Phân quyền xem báo cáo + sheet theo năm (yêu cầu Du 15/12/2026)
# - Xem tổng toàn đội: admin hệ thống, mã quản trị (ma_quan_tri), hoặc mã
#   nhân viên được cấp trong Settings (work_report_view_all_codes).
# - Tài khoản NCUD thường: máy chủ chỉ trả việc của chính họ.
# - Link sheet gắn theo năm trong Settings (work_report_sheet_ids);
#   dán link năm sau từ tháng 12 không chuyển sớm, sang năm mới tự dùng.
# ---------------------------------------------------------------------------

def _setting_value(key: str) -> str:
    row = fetchone(
        "SELECT value FROM ncud_settings WHERE key = :key", {"key": key})
    return (row or {}).get("value") or ""


def _sheet_ids_by_year() -> dict:
    raw = _setting_value("work_report_sheet_ids")
    out = {}
    if raw:
        try:
            data = _json.loads(raw)
            if isinstance(data, dict):
                for y, sid in data.items():
                    try:
                        out[int(y)] = str(sid).strip()
                    except (TypeError, ValueError):
                        continue
        except Exception:
            pass
    return {y: sid for y, sid in out.items() if sid}


def _work_report_sheet_id(year=None) -> str:
    """Sheet ID của một năm. Năm đã gắn link trong Settings thì dùng link
    đó; chưa gắn mà là năm <=2026 thì dùng cấu hình cũ/mặc định trong
    module; năm tương lai chưa gắn link trả '' để không đọc nhầm sheet
    năm cũ thành dữ liệu năm mới."""
    year = int(year or _now_vn_dt().year)
    sid = _sheet_ids_by_year().get(year)
    if sid:
        return sid
    if year <= 2026:
        return _setting_value("work_report_sheet_id")
    return ""


def _view_all_codes() -> list:
    raw = _setting_value("work_report_view_all_codes")
    return [c.strip() for c in _re.split(r"[,;\s]+", raw or "") if c.strip()]


def _is_du_account(user: dict, settings: dict) -> bool:
    """Riêng tài khoản Du: đúng mã nhân viên ghi trong 'ma_quan_tri'
    VÀ họ tên đăng nhập khớp người phụ trách 'Thành Du' trong sheet.
    Hai điều kiện cùng lúc để nút xem thử không lọt sang quản trị/
    admin khác (yêu cầu Du 15/12/2026)."""
    ma = (settings.get("ma_quan_tri") or "").strip()
    code = str(user.get("user_code") or "").strip()
    if not ma or code != ma:
        return False
    return {"thanh", "du"} <= _name_tokens(user.get("full_name") or "")


def _preview_as_staff(user: dict, settings: dict) -> bool:
    """Du đang bật 'Xem thử như nhân viên thường' (lưu phía máy chủ
    theo tài khoản Du, web/mobile đồng bộ). Chỉ hạ quyền xem tổng
    của chính Du xuống, không nâng quyền cho ai."""
    return (_is_du_account(user, settings)
            and _setting_value("work_report_preview_as_staff") == "1")


def _can_view_all(user: dict, settings: dict) -> bool:
    if _preview_as_staff(user, settings):
        return False
    if _la_quan_tri(user, settings):
        return True
    code = str(user.get("user_code") or "").strip()
    return bool(code) and code in _view_all_codes()


def _name_tokens(name: str) -> set:
    s = _unicodedata.normalize("NFD", name or "")
    s = "".join(c for c in s if _unicodedata.category(c) != "Mn")
    s = s.replace("đ", "d").replace("Đ", "D").lower()
    return set(_re.findall(r"[a-z0-9]+", s))


def _match_sheet_person(user: dict, rows: list):
    """Khớp tài khoản đăng nhập với tên người phụ trách trong sheet.

    Tên trong sheet là dạng ngắn của họ tên đầy đủ (vd họ tên 3 từ ->
    sheet ghi 2 từ cuối, có trường hợp đảo thứ tự). Chỉ nhận khi tập từ
    của tên sheet nằm trong họ tên đầy đủ (hoặc ngược lại) VÀ duy nhất
    một tên khớp; mơ hồ/không khớp trả None, không đoán bừa."""
    full = _name_tokens(user.get("full_name") or "")
    if not full:
        return None
    names = []
    for r in rows:
        for p in r.get("assignees") or []:
            if p and p != "Cả team" and p not in names:
                names.append(p)
    matched = []
    for name in names:
        tokens = _name_tokens(name)
        if tokens and (tokens <= full or full <= tokens):
            matched.append(name)
    return matched[0] if len(matched) == 1 else None


def _scope_payload(payload: dict, user: dict, settings: dict) -> dict:
    """Giới hạn payload dashboard theo quyền xem của tài khoản.

    Xem tổng: giữ nguyên. Thường: chỉ việc của chính mình (kèm việc
    'Cả team'), assignees rút còn tên mình, summary tính lại. Không
    khớp được tên trong sheet: trả rỗng kèm scope='unmatched'."""
    payload = dict(payload)
    if _can_view_all(user, settings):
        payload["scope"] = "all"
        payload["scope_name"] = ""
        return payload
    rows = payload.get("rows") or []
    person = _match_sheet_person(user, rows)
    if not person:
        _log.warning(
            "work-report: khong khop duoc ten trong sheet cho user_code=%s",
            user.get("user_code"))
        payload["rows"] = []
        payload["summary"] = ncud_work_report.summarize([])
        payload["scope"] = "unmatched"
        payload["scope_name"] = ""
        return payload
    mine = []
    for r in rows:
        assignees = r.get("assignees") or []
        if person in assignees or "Cả team" in assignees:
            row = dict(r)
            keep = [p for p in assignees if p in (person, "Cả team")]
            row["assignees"] = keep
            row["assignee"] = ", ".join(keep)
            mine.append(row)
    payload["rows"] = mine
    payload["summary"] = ncud_work_report.summarize(mine)
    payload["scope"] = "mine"
    payload["scope_name"] = person
    return payload


def _report_years() -> list:
    years = set(_archive_years())
    years.update(_sheet_ids_by_year().keys())
    years.add(_now_vn_dt().year)
    return sorted(years)

@router.get("/work-report")
def ncud_work_report_data(
    refresh: bool = False,
    year: Optional[int] = None,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    """Dashboard Báo Cáo Công Việc. Năm hiện tại đọc trực tiếp sheet
    phía máy chủ (cache 10 phút, refresh=1 ép đọc lại); năm cũ trả bản
    lưu trữ trong bộ nhớ app. Sheet lỗi và không còn cache thì phục vụ
    bản lưu tháng đã có. Link/ID sheet không trả ra frontend.

    Phân quyền (Du 15/12/2026): chỉ tài khoản được cấp quyền xem tổng
    mới thấy toàn đội; tài khoản thường máy chủ chỉ trả việc của chính
    họ (lọc tại đây, payload không chứa việc người khác)."""
    user = _require_ncud(x_user_code, x_user_role, x_user_dept, x_user_token)
    _ensure_tables()
    _ensure_archive_table()
    settings = _get_settings()
    years = _report_years()
    cur_year = _now_vn_dt().year
    req_year = int(year) if year else cur_year
    la_qt = _la_quan_tri(user, settings)

    def finish(payload):
        payload = _scope_payload(payload, user, settings)
        preview = _preview_as_staff(user, settings)
        # Đang xem thử như nhân viên thường thì dashboard không hiện
        # nút lưu trữ; Cài đặt vẫn vào được qua /config để tắt.
        payload["la_quan_tri"] = la_qt and not preview
        payload["xem_thu_nhan_vien"] = preview
        payload["co_the_xem_thu"] = _is_du_account(user, settings)
        payload["years"] = years
        return payload

    if req_year > cur_year:
        if req_year not in _sheet_ids_by_year():
            raise HTTPException(
                status_code=404,
                detail="Chưa gắn link sheet báo cáo năm %d trong Settings"
                       % req_year)
        # Đã gắn link năm sau nhưng chưa tới năm đó: chưa có dữ liệu,
        # không đọc sheet năm sau thành số liệu hiện tại.
        return finish({
            "rows": [], "summary": ncud_work_report.summarize([]),
            "fetched_at": "", "stale": False, "year": req_year,
            "source": "future", "archive_status": "", "archived_at": "",
        })
    if req_year != cur_year:
        rec = _archive_get("year", req_year, 0)
        if rec:
            payload = _archive_payload(rec, req_year, years)
        else:
            payload = _assembled_archive_payload(req_year, years)
            if payload:
                payload["source"] = "archive"
                payload["stale"] = False
        if not payload:
            raise HTTPException(
                status_code=404,
                detail="Chưa có bản lưu trữ báo cáo công việc năm %d"
                       % req_year)
        return finish(payload)
    sheet_id = _work_report_sheet_id(cur_year)
    if not sheet_id and cur_year > 2026:
        fallback = _assembled_archive_payload(cur_year, years)
        if fallback:
            fallback["sheet_error"] = (
                "Chưa gắn link sheet báo cáo năm %d trong Settings"
                % cur_year)
            return finish(fallback)
        raise HTTPException(
            status_code=404,
            detail="Chưa gắn link sheet báo cáo năm %d trong Settings "
                   "của app NCUD" % cur_year)
    try:
        payload = ncud_work_report.get_work_report(
            refresh=refresh, sheet_id=sheet_id)
    except RuntimeError as exc:
        fallback = _assembled_archive_payload(cur_year, years)
        if fallback:
            fallback["sheet_error"] = str(exc)
            return finish(fallback)
        rec = _archive_get("year", cur_year, 0)
        if rec:
            payload = _archive_payload(rec, cur_year, years)
            payload["source"] = "archive-fallback"
            payload["stale"] = True
            payload["sheet_error"] = str(exc)
            return finish(payload)
        raise HTTPException(status_code=502, detail=str(exc))
    _snapshot_current(payload)
    payload = dict(payload)
    payload.update({
        "year": cur_year, "source": "sheet",
        "archive_status": "", "archived_at": "",
    })
    return finish(payload)


@router.get("/work-report/open")
def ncud_work_report_open(
    month: int = 0,
    row: int = 0,
    format: str = "",
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    """Mở đúng dòng công việc trong sheet gốc (yêu cầu Du 15/12/2026).

    Chỉ nhận month + row; gid lấy từ mapping phía server, không nhận gid
    từ client để tránh open-redirect. Tài khoản thường chỉ mở được dòng
    việc của chính mình (kiểm tra phía máy chủ); xem tổng mở mọi dòng."""
    user = _require_ncud(x_user_code, x_user_role, x_user_dept, x_user_token)
    _ensure_tables()
    settings = _get_settings()
    cur_year = _now_vn_dt().year
    sheet_id = _work_report_sheet_id(cur_year)
    if not _can_view_all(user, settings):
        try:
            payload = ncud_work_report.get_work_report(sheet_id=sheet_id)
        except RuntimeError as exc:
            raise HTTPException(status_code=502, detail=str(exc))
        rows = payload.get("rows") or []
        person = _match_sheet_person(user, rows)
        allowed = False
        if person:
            for r in rows:
                if (r.get("month") == int(month)
                        and r.get("source_row") == int(row)):
                    assignees = r.get("assignees") or []
                    allowed = person in assignees or "Cả team" in assignees
                    break
        if not allowed:
            raise HTTPException(
                status_code=403,
                detail="Bạn chỉ mở được dòng việc của chính mình trong "
                       "sheet báo cáo")
    try:
        url = ncud_work_report.sheet_open_url(
            int(month), int(row), sheet_id=sheet_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc))
    if (format or "").lower() == "json":
        return {"url": url, "month": int(month), "row": int(row)}
    return RedirectResponse(url=url, status_code=302)


@router.post("/work-report/sheet-link")
def ncud_work_report_sheet_link(
    body: dict,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    """Gắn link sheet báo cáo theo năm (chỉ quản trị, Du 15/12/2026).

    Kiểm tra thật trước khi lưu: tải workbook, parse tab tháng; link
    sai/không đọc được/không có tab tháng thì từ chối, cấu hình cũ giữ
    nguyên. Chỉ chấp nhận link docs.google.com/spreadsheets/d/<id>,
    máy chủ tự dựng URL đọc từ ID (chống SSRF)."""
    user = _require_ncud(x_user_code, x_user_role, x_user_dept, x_user_token)
    _ensure_tables()
    if not _la_quan_tri(user, _get_settings()):
        raise HTTPException(
            status_code=403,
            detail="Gắn link sheet báo cáo chỉ quản trị viên mới làm được")
    body = body or {}
    try:
        year = int(body.get("year"))
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail="Năm không hợp lệ")
    if not (2020 <= year <= 2100):
        raise HTTPException(status_code=400, detail="Năm không hợp lệ")
    url = str(body.get("url") or "").strip()
    m = _re.match(
        r"^https://docs\.google\.com/spreadsheets/d/"
        r"([A-Za-z0-9_-]{20,})(?:[/?#].*)?$", url)
    if not m:
        raise HTTPException(
            status_code=400,
            detail="Link không đúng dạng Google Sheets "
                   "(https://docs.google.com/spreadsheets/d/…)")
    sheet_id = m.group(1)
    try:
        info = ncud_work_report.validate_sheet(sheet_id)
    except RuntimeError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    mapping = _sheet_ids_by_year()
    mapping[year] = sheet_id
    _upsert_setting(
        "work_report_sheet_ids",
        _json.dumps({str(y): sid for y, sid in sorted(mapping.items())}))
    missing = info["missing_months"]
    return {
        "ok": True, "year": year,
        "months": info["months"], "missing_months": missing,
        "total": info["total"],
        "message": (
            "Đã gắn sheet năm %d: đọc được %d/12 tab tháng, %d dòng việc.%s"
            % (year, len(info["months"]), info["total"],
               (" Còn thiếu tab tháng: %s." % ", ".join(
                   str(x) for x in missing)) if missing else "")),
        "sheet_years": _sheet_years_public(),
    }


@router.post("/work-report/view-all")
def ncud_work_report_view_all(
    body: dict,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    """Cấp quyền xem tổng báo cáo cho quản lý theo mã nhân viên (chỉ
    quản trị sửa; người được cấp không có quyền Settings)."""
    user = _require_ncud(x_user_code, x_user_role, x_user_dept, x_user_token)
    _ensure_tables()
    if not _la_quan_tri(user, _get_settings()):
        raise HTTPException(
            status_code=403,
            detail="Cấp quyền xem tổng báo cáo chỉ quản trị viên mới "
                   "làm được")
    body = body or {}
    raw = body.get("codes")
    if isinstance(raw, list):
        codes = [str(c).strip() for c in raw if str(c).strip()]
    else:
        codes = [c.strip() for c in _re.split(r"[,;\s]+", str(raw or ""))
                 if c.strip()]
    codes = list(dict.fromkeys(codes))
    unknown = []
    for code in codes:
        emp = fetchone(
            "SELECT employee_code FROM employees "
            "WHERE employee_code = :code", {"code": code})
        if not emp:
            unknown.append(code)
    if unknown:
        raise HTTPException(
            status_code=400,
            detail="Mã nhân viên không tồn tại: %s" % ", ".join(unknown))
    _upsert_setting("work_report_view_all_codes", ",".join(codes))
    return {"ok": True, "codes": codes}


@router.post("/work-report/preview-as-staff")
def ncud_work_report_preview_as_staff(
    body: dict,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    """Bật/tắt 'Xem thử như nhân viên thường' — CHỈ riêng tài khoản
    Du (mã quản trị + họ tên khớp 'Thành Du'), yêu cầu 15/12/2026.
    Bật = tạm tắt quyền xem tổng của chính Du để xem dashboard đúng
    như nhân viên thường; tắt = xem tổng trở lại. Trạng thái lưu
    phía máy chủ nên web/mobile đồng bộ. Không ai khác dùng được,
    kể cả admin/quản trị khác, và đường này không cấp thêm quyền
    cho bất kỳ ai."""
    user = _require_ncud(x_user_code, x_user_role, x_user_dept, x_user_token)
    _ensure_tables()
    settings = _get_settings()
    if not _is_du_account(user, settings):
        raise HTTPException(
            status_code=403,
            detail="Xem thử như nhân viên thường chỉ riêng tài khoản "
                   "phụ trách mới dùng được")
    enabled = bool((body or {}).get("enabled"))
    _upsert_setting(
        "work_report_preview_as_staff", "1" if enabled else "0")
    return {
        "ok": True,
        "enabled": enabled,
        "message": (
            "Đã bật xem thử như nhân viên thường: dashboard Báo Cáo "
            "Công Việc chỉ còn phần việc của bạn."
            if enabled else
            "Đã tắt xem thử: dashboard trở lại xem tổng toàn đội."),
    }


def _sheet_years_public() -> list:
    """Danh sách năm đã gắn sheet cho Settings — che ID, chỉ hiện vài
    ký tự cuối để đối chiếu."""
    out = []
    for year, sid in sorted(_sheet_ids_by_year().items()):
        out.append({"year": year, "configured": True,
                    "masked": "…" + sid[-4:] if len(sid) > 4 else "…"})
    return out


# ---------------------------------------------------------------------------
# Lưu trữ báo cáo công việc theo tháng/năm (yêu cầu Du 15/12/2026):
# hết tháng/năm tự lưu bản tạm, ngày 07 kỳ sau chốt chính thức, để sheet
# lỡ bị xoá thì app vẫn còn bản lưu trong bộ nhớ máy chủ.
# ---------------------------------------------------------------------------

_ARCHIVE_DDL = """
CREATE TABLE IF NOT EXISTS ncud_work_report_archives (
  scope TEXT NOT NULL,
  year INTEGER NOT NULL,
  month INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  rows JSONB NOT NULL,
  summary JSONB NOT NULL,
  source TEXT NOT NULL DEFAULT 'sheet',
  fetched_at TEXT,
  archived_at TEXT NOT NULL,
  checksum TEXT NOT NULL,
  PRIMARY KEY (scope, year, month)
)
"""

_archive_table_ready = False


def _ensure_archive_table():
    global _archive_table_ready
    if _archive_table_ready:
        return
    _ensure_tables()
    execute(_ARCHIVE_DDL)
    _archive_table_ready = True


def _now_vn_dt():
    from datetime import timedelta as _td, timezone as _tz
    return datetime.now(_tz(_td(hours=7)))


def _fmt_vn(iso: str) -> str:
    try:
        dt = datetime.fromisoformat(iso)
        return dt.strftime("%H:%M %d/%m/%Y")
    except Exception:
        return iso or ""


def _archive_get(scope: str, year: int, month: int = 0):
    _ensure_archive_table()
    return fetchone(
        "SELECT scope, year, month, status, rows, summary, source, "
        "fetched_at, archived_at, checksum "
        "FROM ncud_work_report_archives "
        "WHERE scope = :s AND year = :y AND month = :m",
        {"s": scope, "y": int(year), "m": int(month or 0)},
    )


def _archive_rows_of(rec) -> list:
    rows = (rec or {}).get("rows") or []
    if isinstance(rows, str):
        try:
            rows = _json.loads(rows)
        except Exception:
            rows = []
    return rows if isinstance(rows, list) else []


def _archive_upsert(scope, year, month, status, rows, source, fetched_at):
    _ensure_archive_table()
    now_iso = _now_vn_dt().isoformat(timespec="seconds")
    execute(
        """
        INSERT INTO ncud_work_report_archives
          (scope, year, month, status, rows, summary, source,
           fetched_at, archived_at, checksum)
        VALUES (:scope, :year, :month, :status, CAST(:rows AS JSONB),
                CAST(:summary AS JSONB), :source, :fetched_at,
                :archived_at, :checksum)
        ON CONFLICT (scope, year, month) DO UPDATE SET
          status = EXCLUDED.status, rows = EXCLUDED.rows,
          summary = EXCLUDED.summary, source = EXCLUDED.source,
          fetched_at = EXCLUDED.fetched_at,
          archived_at = EXCLUDED.archived_at,
          checksum = EXCLUDED.checksum
        """,
        {
            "scope": scope, "year": int(year), "month": int(month or 0),
            "status": status,
            "rows": _json.dumps(rows, ensure_ascii=False),
            "summary": _json.dumps(
                ncud_work_report.summarize(rows), ensure_ascii=False),
            "source": source, "fetched_at": fetched_at or "",
            "archived_at": now_iso,
            "checksum": ncud_work_report.rows_checksum(rows),
        },
    )
    return _archive_get(scope, year, month)


def _archive_from_sheet_rows(all_rows, fetched_at, scope, year, month,
                             status, force=False):
    """Lưu một kỳ từ rows đọc tươi của sheet, có chống ghi đè bản tốt.
    Trả dict kết quả {scope, year, month, status, total, action, note}."""
    existing = _archive_get(scope, year, month)
    existing_rows = _archive_rows_of(existing)
    if existing and existing.get("status") == "final" and not force:
        return {"scope": scope, "year": year, "month": month,
                "status": "final", "total": len(existing_rows),
                "action": "skip-final", "note": "đã chốt chính thức"}
    candidate = ncud_work_report.slice_period(all_rows, scope, month)
    ok, reason = ncud_work_report.candidate_ok(
        candidate, existing_rows, year)
    if not ok and not force:
        if status == "final" and existing_rows:
            # Sheet đã bị xoá trắng/đổi năm: chốt chính thức từ bản tạm.
            rec = _archive_upsert(
                scope, year, month, "final", existing_rows,
                "provisional-fallback", existing.get("fetched_at") or "")
            return {"scope": scope, "year": year, "month": month,
                    "status": "final", "total": len(existing_rows),
                    "action": "final-from-provisional", "note": reason}
        return {"scope": scope, "year": year, "month": month,
                "status": (existing or {}).get("status") or "",
                "total": len(existing_rows),
                "action": "skip-unsafe", "note": reason}
    rec = _archive_upsert(scope, year, month, status, candidate,
                          "sheet", fetched_at)
    return {"scope": scope, "year": year, "month": month,
            "status": status, "total": len(candidate),
            "action": "saved", "note": ""}


_snapshot_marks = {}


def _snapshot_current(payload):
    """Cập nhật bản tạm tháng/năm hiện tại sau mỗi lần đọc sheet tươi
    thành công (chỉ ghi khi nội dung đổi) — sheet lỡ bị xoá giữa tháng
    thì chỉ mất phần rất gần nhất chưa kịp đọc."""
    try:
        rows = payload.get("rows") or []
        if not rows or payload.get("stale"):
            return
        now = _now_vn_dt()
        for scope, month in (("month", now.month), ("year", 0)):
            part = ncud_work_report.slice_period(rows, scope, month)
            if not part:
                continue
            mark = ncud_work_report.rows_checksum(part)
            key = (scope, now.year, month)
            if _snapshot_marks.get(key) == mark:
                continue
            existing = _archive_get(scope, now.year, month)
            if existing and existing.get("status") == "final":
                _snapshot_marks[key] = mark
                continue
            if existing and existing.get("checksum") == mark:
                _snapshot_marks[key] = mark
                continue
            res = _archive_from_sheet_rows(
                rows, payload.get("fetched_at") or "",
                scope, now.year, month, "provisional")
            if res["action"] == "saved":
                _snapshot_marks[key] = mark
    except Exception:
        pass  # lưu trữ phụ trợ không được làm hỏng dashboard


def _archive_years():
    _ensure_archive_table()
    rows = fetchall(
        "SELECT DISTINCT year FROM ncud_work_report_archives ORDER BY year")
    years = [int(r["year"]) for r in rows if r.get("year")]
    cur = _now_vn_dt().year
    if cur not in years:
        years.append(cur)
    return sorted(years)


def _archive_payload(rec, year, years):
    rows = _archive_rows_of(rec)
    return {
        "rows": rows,
        "summary": ncud_work_report.summarize(rows),
        "fetched_at": rec.get("fetched_at") or "",
        "stale": False,
        "year": int(year),
        "years": years,
        "source": "archive",
        "archive_status": rec.get("status") or "",
        "archived_at": _fmt_vn(rec.get("archived_at") or ""),
        "archive_source": rec.get("source") or "",
    }


def _assembled_archive_payload(year, years):
    """Ghép các bản lưu tháng của một năm (khi chưa có bản lưu cả năm,
    hoặc sheet lỗi không đọc được). None nếu không có bản lưu nào."""
    _ensure_archive_table()
    recs = fetchall(
        "SELECT scope, year, month, status, rows, summary, source, "
        "fetched_at, archived_at, checksum "
        "FROM ncud_work_report_archives "
        "WHERE scope = 'month' AND year = :y ORDER BY month",
        {"y": int(year)},
    )
    if not recs:
        return None
    rows = []
    for rec in recs:
        rows.extend(_archive_rows_of(rec))
    rows.sort(key=lambda r: (r.get("date") or "9999", r.get("month") or 0))
    latest = max((r.get("archived_at") or "") for r in recs)
    status = ("final" if all(r.get("status") == "final" for r in recs)
              else "provisional")
    return {
        "rows": rows,
        "summary": ncud_work_report.summarize(rows),
        "fetched_at": "",
        "stale": True,
        "year": int(year),
        "years": years,
        "source": "archive-fallback",
        "archive_status": status,
        "archived_at": _fmt_vn(latest),
        "archive_source": "month-archives",
        "archived_months": [int(r["month"]) for r in recs],
    }


def _archive_tick(now=None):
    """Một vòng kiểm tra mốc lưu trữ. Trả list kết quả từng kỳ (để test
    bằng ngày giả lập và ghi log khi cần)."""
    now = now or _now_vn_dt()
    _ensure_archive_table()
    due = ncud_work_report.due_periods(now)
    # Kỳ hiện tại luôn giữ bản tạm (bắt đầu từ bây giờ, không chờ cuối kỳ).
    current = [
        {"scope": "month", "year": now.year, "month": now.month,
         "phase": "provisional"},
        {"scope": "year", "year": now.year, "month": 0,
         "phase": "provisional"},
    ]
    plan = {}
    for item in due + current:
        key = (item["scope"], item["year"], item["month"])
        old = plan.get(key)
        if old is None or item["phase"] == "final":
            plan[key] = item
    # Chỉ đọc sheet khi thật sự có kỳ cần xử lý.
    todo = []
    for item in plan.values():
        existing = _archive_get(item["scope"], item["year"], item["month"])
        if existing and existing.get("status") == "final":
            continue
        if not existing:
            # Kỳ quá cũ mà chưa từng có bản tạm (vd năm trước khi cơ chế
            # mới bật): không cố đọc sheet hiện tại để lưu cho kỳ đó nữa.
            from datetime import timedelta as _td2
            _, _final_due = ncud_work_report.period_bounds(
                item["scope"], item["year"], item["month"])
            if item["year"] < now.year and _final_due < now - _td2(days=45):
                continue
        if item["phase"] == "provisional" and existing:
            prov_due, _ = ncud_work_report.period_bounds(
                item["scope"], item["year"], item["month"])
            is_current = (item["year"] == now.year and (
                item["scope"] == "year" or item["month"] == now.month))
            if is_current:
                # Bản tạm kỳ hiện tại: làm mới nếu đã quá 6 giờ.
                try:
                    archived = datetime.fromisoformat(
                        existing.get("archived_at") or "")
                except Exception:
                    archived = None
                if archived and (now - archived).total_seconds() < 6 * 3600:
                    continue
            elif (existing.get("archived_at") or "") >= prov_due.isoformat():
                continue
        todo.append(item)
    if not todo:
        return []
    # Đọc sheet đúng của từng năm cần lưu (link gắn theo năm trong
    # Settings): chốt năm cũ đọc sheet năm cũ, kỳ hiện tại đọc sheet
    # năm hiện tại, không lẫn nhau khi đã sang năm mới.
    results = []
    by_year = {}
    for item in todo:
        by_year.setdefault(item["year"], []).append(item)
    for year, items in sorted(by_year.items()):
        sheet_id = _work_report_sheet_id(year)
        try:
            if not sheet_id and year > 2026:
                raise RuntimeError(
                    "chưa gắn link sheet năm %d trong Settings" % year)
            payload = ncud_work_report.get_work_report(
                refresh=True, sheet_id=sheet_id)
            if payload.get("stale"):
                raise RuntimeError("sheet đang lỗi, chỉ có bản cache cũ")
        except Exception as exc:
            for item in items:
                existing = _archive_get(
                    item["scope"], item["year"], item["month"])
                existing_rows = _archive_rows_of(existing)
                _, final_due = ncud_work_report.period_bounds(
                    item["scope"], item["year"], item["month"])
                from datetime import timedelta as _td
                if (item["phase"] == "final" and existing_rows
                        and now >= final_due + _td(hours=24)):
                    _archive_upsert(
                        item["scope"], item["year"], item["month"], "final",
                        existing_rows, "provisional-fallback",
                        existing.get("fetched_at") or "")
                    results.append({**item,
                                    "action": "final-from-provisional",
                                    "note": "không đọc được sheet: %s" % exc})
                else:
                    results.append({**item, "action": "retry-next-round",
                                    "note": str(exc)})
            continue
        for item in items:
            results.append(_archive_from_sheet_rows(
                payload.get("rows") or [],
                payload.get("fetched_at") or "",
                item["scope"], item["year"], item["month"], item["phase"]))
    return results

def _archive_loop():
    import time as _t
    _t.sleep(20)
    while True:
        try:
            _archive_tick()
        except Exception:
            pass  # vòng sau thử lại; không để thread chết
        _t.sleep(600)


import threading as _archive_threading
_archive_thread = _archive_threading.Thread(
    target=_archive_loop, daemon=True, name="ncud-work-report-archive")
_archive_thread.start()



@router.post("/work-report/archive")
def ncud_work_report_archive(
    body: dict,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    """Lưu trữ thủ công một kỳ báo cáo (chỉ quản trị NCUD). Body:
    {scope: 'month'|'year', year, month, status: 'provisional'|'final',
     force: bool}. Đọc sheet tươi rồi lưu, vẫn chống ghi đè bản tốt
    trừ khi force."""
    user = _require_ncud(x_user_code, x_user_role, x_user_dept, x_user_token)
    _ensure_tables()
    _ensure_archive_table()
    settings = _get_settings()
    if not _la_quan_tri(user, settings) or _preview_as_staff(user, settings):
        raise HTTPException(
            status_code=403,
            detail="Lưu trữ báo cáo chỉ quản trị viên mới thực hiện được")
    body = body or {}
    scope = body.get("scope") if body.get("scope") in ("month", "year") else "month"
    now = _now_vn_dt()
    try:
        year = int(body.get("year") or now.year)
        month = int(body.get("month") or now.month) if scope == "month" else 0
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail="Năm/tháng không hợp lệ")
    if scope == "month" and not (1 <= month <= 12):
        raise HTTPException(status_code=400, detail="Tháng không hợp lệ")
    status = body.get("status") if body.get("status") in (
        "provisional", "final") else "provisional"
    sheet_id = _work_report_sheet_id(year)
    if not sheet_id and year > 2026:
        raise HTTPException(
            status_code=400,
            detail="Chưa gắn link sheet báo cáo năm %d trong Settings"
                   % year)
    try:
        payload = ncud_work_report.get_work_report(
            refresh=True, sheet_id=sheet_id)
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc))
    if payload.get("stale"):
        raise HTTPException(
            status_code=502,
            detail="Sheet đang lỗi, chưa lưu trữ được từ dữ liệu cũ")
    result = _archive_from_sheet_rows(
        payload.get("rows") or [], payload.get("fetched_at") or "",
        scope, year, month, status, force=bool(body.get("force")))
    result["ok"] = result["action"] in (
        "saved", "final-from-provisional", "skip-final")
    result["years"] = _archive_years()
    return result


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


@router.get("/recipes/{rid}/copy-text")
def ncud_recipe_copy_text(
    rid: str,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    """Chữ thuần sạch của 1 món để sao chép dán Zalo/WhatsApp (không tab,
    Unicode NFC, gạch đầu dòng) — nút Sao chép trong khung công thức."""
    _require_ncud(x_user_code, x_user_role, x_user_dept, x_user_token)
    _ensure_tables()
    row = _get_recipe_or_404(rid)
    return {
        "id": row["id"],
        "text": ncud_core.format_recipe_copy_text(
            row["display_name"] or row["name"], row["body"]
        ),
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
    # Kho đã là dish-level (11/12/2026): mỗi dòng là 1 món, trả nguyên
    # văn 1 phần. Không tách lại bằng split_multi_recipes — món có 2
    # dòng Cost (Cost món + Cost công thức con) sẽ bị xé thành
    # "(Món 1)/(Món 2)" và mất cách làm (Hồng Trà Sữa Xốt Bơ,
    # CÁCH NẤU TÀU HŨ). split_multi_recipes vẫn giữ trong ncud_core
    # cho trường hợp dán file nhiều món (nếu sau này có).
    return [{"title": row["display_name"], "text": row["body"]}]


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
    # single="menu"|"thumua"|"xuatkho": trả thẳng 1 file docx/xlsx
    # (nút Chia sẻ trên điện thoại gửi qua Zalo/WhatsApp), không gói ZIP.
    single = str(body.get("single") or "").strip().lower()
    if single not in ("menu", "thumua", "xuatkho"):
        single = ""
    options = {
        "menu": single == "menu" if single else bool(body.get("menu")),
        "thumua": single == "thumua" if single else bool(body.get("thumua")),
        "xuatkho": single == "xuatkho" if single else bool(body.get("xuatkho")),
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

    if single:
        fname, data = next(iter(files.items()))
        mime = (
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            if fname.lower().endswith(".xlsx")
            else "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        )
        return StreamingResponse(
            iter([data]),
            media_type=mime,
            headers={
                "Content-Disposition": f'attachment; filename="{fname}"',
                "Content-Length": str(len(data)),
            },
        )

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


def _la_quan_tri(user: dict, settings: dict) -> bool:
    """Quản trị cài đặt chung: admin hệ thống, hoặc đúng mã nhân viên
    được ghi trong settings 'ma_quan_tri' (Du, người phụ trách kho).
    Cài đặt là của CHUNG cả đội (từ khóa KT/TM, từ đồng nghĩa) nên
    không để mọi thành viên NCUD tự sửa (yêu cầu Du 11/12/2026)."""
    if user.get("user_role") == "admin":
        return True
    ma = (settings.get("ma_quan_tri") or "").strip()
    return bool(ma) and str(user.get("user_code") or "").strip() == ma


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
        # Frontend ẩn nút Cài đặt với người không phải quản trị.
        "la_quan_tri": _la_quan_tri(user, s),
        # Mục Settings báo cáo công việc (chỉ quản trị nhận được):
        # năm đã gắn sheet (ID đã che) + mã được xem tổng.
        "work_report": ({
            "sheet_years": _sheet_years_public(),
            "view_all_codes": _view_all_codes(),
            "current_year": _now_vn_dt().year,
            # Nút xem thử như nhân viên thường: chỉ riêng tài khoản Du.
            "preview_as_staff": ({
                "available": True,
                "enabled": _preview_as_staff(user, s),
            } if _is_du_account(user, s) else None),
        } if _la_quan_tri(user, s) else None),
    }


@router.post("/config")
def ncud_save_config(
    body: dict,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    user = _require_ncud(x_user_code, x_user_role, x_user_dept, x_user_token)
    _ensure_tables()
    if not _la_quan_tri(user, _get_settings()):
        raise HTTPException(
            status_code=403,
            detail="Cài đặt chung chỉ quản trị viên mới sửa được",
        )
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


@router.get("/backup")
def ncud_backup(
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    """Tải bản sao lưu kho công thức + cài đặt (chỉ quản trị).

    Đường lui cho Du giữ trong tay: bo_nho_cong_thuc.json (toàn bộ món
    trên web) + cai_dat.json. Lưu ý: danh sách chặn món đã xóa
    (deleted_hashes) nằm trong gói bộ nhớ offline v3.5.4, web không
    lưu nên bản sao lưu này không kèm danh sách đó."""
    user = _require_ncud(x_user_code, x_user_role, x_user_dept, x_user_token)
    _ensure_tables()
    settings = _get_settings()
    if not _la_quan_tri(user, settings):
        raise HTTPException(
            status_code=403,
            detail="Bản sao lưu chỉ quản trị viên mới tải được",
        )
    rows = fetchall(
        "SELECT id, name, display_name, path, ext, mtime, body, "
        "search_blob, search_blob_stripped, duplicate_paths "
        "FROM ncud_recipes ORDER BY name"
    )
    meta = fetchone(
        "SELECT value AS last_sync FROM ncud_meta WHERE key = :k",
        {"k": "last_sync"},
    ) or {}
    recipes = []
    for r in rows:
        try:
            dup = _json.loads(r.get("duplicate_paths") or "[]")
        except Exception:
            dup = []
        recipes.append({
            "id": r.get("id"),
            "name": r.get("name"),
            "display_name": r.get("display_name"),
            "path": r.get("path"),
            "ext": r.get("ext"),
            "mtime": r.get("mtime"),
            "text": r.get("body"),
            "search_blob": r.get("search_blob"),
            "search_blob_stripped": r.get("search_blob_stripped"),
            "duplicate_paths": dup,
        })
    memory = {
        "recipes": recipes,
        "last_sync": meta.get("last_sync") or "",
        "total_recipes": len(recipes),
        "deleted_hashes": [],
        "ghi_chu": (
            "Sao lưu từ web NCUD. Danh sach chan mon da xoa "
            "(deleted_hashes) nam trong goi bo nho offline v3.5.4, "
            "ban sao luu nay khong kem danh sach do."
        ),
    }
    stamp = datetime.now().strftime("%Y%m%d_%H%M")
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr(
            "bo_nho_cong_thuc.json",
            _json.dumps(memory, ensure_ascii=False),
        )
        zf.writestr(
            "cai_dat.json",
            _json.dumps(settings, ensure_ascii=False, indent=2),
        )
    data = buf.getvalue()
    return StreamingResponse(
        io.BytesIO(data),
        media_type="application/zip",
        headers={
            "Content-Disposition": (
                f'attachment; filename="SaoLuuNCUD_{stamp}.zip"'
            ),
            "Content-Length": str(len(data)),
        },
    )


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


def _file_bytes_for(payload: dict, loai: str, nguoi_name: str):
    """Sinh file docx/xlsx đúng mẫu của 1 phiếu từ payload link chia sẻ
    (người đề nghị là người tạo link) -> (tên file, bytes, mime)."""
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
    mime = (
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        if fname.lower().endswith(".xlsx")
        else "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    )
    return fname, data, mime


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


@router.get("/shared/{token}/file")
def ncud_shared_file(
    token: str,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    """Tải file docx/xlsx đúng mẫu từ link nội bộ (đã đăng nhập)."""
    verify_session(x_user_code, x_user_role, x_user_dept, x_user_token)
    row = _get_share(token)
    try:
        payload = _json.loads(row.get("payload") or "{}")
    except Exception:
        payload = {}
    fname, data, mime = _file_bytes_for(
        payload, row.get("kind") or "menu", row.get("created_by_name") or ""
    )
    return StreamingResponse(
        io.BytesIO(data),
        media_type=mime,
        headers={"Content-Disposition": f'attachment; filename="{fname}"'},
    )


@router.get("/public/{token}/file")
def ncud_public_file(token: str):
    """Khách tải file Word Menu từ link công khai."""
    row = _get_share(token)
    if row.get("audience") != "public" or row.get("kind") != "menu":
        raise HTTPException(status_code=404, detail="Link chia sẻ không tồn tại")
    try:
        payload = _json.loads(row.get("payload") or "{}")
    except Exception:
        payload = {}
    fname, data, mime = _file_bytes_for(
        payload, "menu", row.get("created_by_name") or ""
    )
    return StreamingResponse(
        io.BytesIO(data),
        media_type=mime,
        headers={"Content-Disposition": f'attachment; filename="{fname}"'},
    )


# ---------------------------------------------------------------------------
# Tự động cập nhật từ thư mục NGHIÊN CỨU ỨNG DỤNG 2026 trên ổ Z
# (Du yêu cầu 12/12/2026, link chia sẻ thư mục do IT cấp):
# - Backend tự kiểm tra định kỳ (mặc định 10 phút) qua link chia sẻ nội bộ.
# - Lần đầu chạy chỉ chụp "mốc nền" toàn bộ file hiện có, KHÔNG thêm món
#   nào (tránh hồi sinh món rác/trùng đã xóa khỏi kho 3.031 món).
# - File .docx mới/sửa sau mốc nền: tải về, tách món, kiểm tra có phải
#   công thức không, chuẩn hóa theo mẫu vàng, lưu vào kho + ghi thông báo
#   để giao diện hiện phía trên ô tìm kiếm.
# - File .doc cũ chưa đọc tự động được: ghi thông báo cần kiểm tra tay.
# Token link chia sẻ lưu trong ncud_settings (sync_share_token), không ghi
# cứng trong code, không trả ra API cài đặt.
# ---------------------------------------------------------------------------

import hashlib as _hashlib
import re as _re
import threading as _threading
import time as _time
import unicodedata as _unicodedata
import urllib.parse as _urlparse
import urllib.request as _urlrequest

_SYNC_TABLES = [
    """
    CREATE TABLE IF NOT EXISTS ncud_sync_files (
        path TEXT PRIMARY KEY,
        size BIGINT NOT NULL DEFAULT 0,
        modified TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT '',
        checked_at TEXT NOT NULL DEFAULT ''
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS ncud_updates (
        id SERIAL PRIMARY KEY,
        created_at TEXT NOT NULL DEFAULT '',
        kind TEXT NOT NULL DEFAULT 'new',
        dish_name TEXT NOT NULL DEFAULT '',
        source_path TEXT NOT NULL DEFAULT ''
    )
    """,
    "ALTER TABLE ncud_updates ADD COLUMN IF NOT EXISTS detail TEXT "
    "NOT NULL DEFAULT ''",
    """
    CREATE TABLE IF NOT EXISTS ncud_recipe_versions (
        id SERIAL PRIMARY KEY,
        replaced_at TEXT NOT NULL DEFAULT '',
        dish_name TEXT NOT NULL DEFAULT '',
        old_body TEXT NOT NULL DEFAULT '',
        old_path TEXT NOT NULL DEFAULT '',
        score_old INT NOT NULL DEFAULT 0,
        score_new INT NOT NULL DEFAULT 0
    )
    """,
]

_RECIPE_MARKERS = (
    "nguyên liệu", "nguyen lieu", "cost", "cách pha chế", "cách làm",
    "chế biến", "sơ chế", "khẩu phần",
)
_SECTION_CANON = {
    "nguyên liệu": "Nguyên liệu:",
    "nguyen lieu": "Nguyên liệu:",
    "cách pha chế": "Cách pha chế:",
    "cach pha che": "Cách pha chế:",
    "cách làm": "Cách làm:",
    "cach lam": "Cách làm:",
    "sơ chế": "Sơ chế:",
    "so che": "Sơ chế:",
    "chế biến": "Chế biến:",
    "che bien": "Chế biến:",
    "khẩu phần": "Khẩu phần:",
    "khau phan": "Khẩu phần:",
}


def _sync_settings() -> dict:
    rows = fetchall(
        "SELECT key, value FROM ncud_settings WHERE key IN "
        "('sync_share_token', 'sync_share_token_2027', 'sync_enabled', 'sync_interval_min')"
    )
    return {r["key"]: (r.get("value") or "") for r in rows}


def _share_api(token: str, suffix: str, params: dict = None) -> bytes:
    url = f"http://127.0.0.1:8000/api/shares/{token}{suffix}"
    if params:
        url += "?" + _urlparse.urlencode(params)
    req = _urlrequest.Request(url, headers={"User-Agent": "ncud-sync"})
    with _urlrequest.urlopen(req, timeout=120) as resp:
        return resp.read()


def _walk_share_folder(token: str) -> list:
    files, stack = [], [""]
    while stack:
        path = stack.pop()
        params = {"path": path} if path else None
        data = _json.loads(_share_api(token, "/contents", params))
        for e in data.get("data") or []:
            if e.get("is_dir"):
                stack.append(e.get("path") or "")
            else:
                files.append(e)
    return files


def _docx_text(data: bytes) -> str:
    """Text từ .docx: đoạn văn + bảng ĐÚNG thứ tự trong file.

    (Bản đầu lấy hết đoạn văn rồi mới tới bảng, nên công thức để nguyên
    liệu trong bảng bị đảo thứ tự: cách làm lên trước, nguyên liệu xuống
    cuối. Sửa 12/12/2026: duyệt body theo thứ tự phần tử.)"""
    from docx import Document as _DocxDocument
    from docx.table import Table as _DocxTable
    from docx.text.paragraph import Paragraph as _DocxParagraph
    doc = _DocxDocument(io.BytesIO(data))
    lines = []
    for child in doc.element.body.iterchildren():
        if child.tag.endswith("}p"):
            t = _DocxParagraph(child, doc).text.strip()
            if t:
                lines.append(t)
        elif child.tag.endswith("}tbl"):
            for row in _DocxTable(child, doc).rows:
                cells = [c.text.strip() for c in row.cells if c.text.strip()]
                if cells:
                    lines.append(": ".join(cells) if len(cells) == 2
                                 else " ".join(cells))
    return "\n".join(lines)


def _norm_path(p: str) -> str:
    """Chuẩn hóa đường dẫn để so khớp: bỏ dấu, thường, '/' thống nhất.

    Đường dẫn trong kho dạng 'Z:/NGHIÊN CỨU ỨNG DỤNG\\\\NGHIÊN CỨU ỨNG
    DỤNG 2026\\\\THÀNH\\\\...' còn link chia sẻ chỉ cho đường dẫn tương đối
    từ thư mục 2026 ('THÀNH/...'), nên phải so theo đuôi đường dẫn."""
    s = (p or "").replace("\\", "/")
    s = _re.sub(r"/+", "/", s).strip("/")
    return ncud_core.strip_diacritics(s).lower()


def _looks_like_recipe(text: str) -> bool:
    low = (text or "").lower()
    hits = sum(1 for m in _RECIPE_MARKERS if m in low)
    if hits < 2:
        return False
    qty_lines = sum(
        1 for ln in low.split("\n")
        if _re.search(r"\d+\s*(ml|gr|g|kg|l|muỗng|thìa|giọt|viên|quả|trái)\b", ln)
    )
    return qty_lines >= 2


def _normalize_body(title: str, text: str) -> str:
    """Chuẩn hóa thân món theo mẫu vàng: bỏ dòng tiêu đề lặp, tiêu đề mục
    thống nhất, bỏ bullet/tab thừa, dòng trống gọn."""
    lines = []
    title_norm = ncud_core.strip_diacritics(title or "").strip().lower()
    for raw in (text or "").split("\n"):
        ln = _unicodedata.normalize("NFC", raw).strip()
        ln = ln.replace("\t", " ")
        ln = _re.sub(r"\s+", " ", ln)
        if not ln:
            continue
        if not lines and title_norm and \
                ncud_core.strip_diacritics(ln).strip().lower() == title_norm:
            continue  # tiêu đề đã nằm ở display_name
        ln = _re.sub(r"^[-•·]\s*", "", ln)
        key = ln.rstrip(":").strip().lower()
        if key in _SECTION_CANON:
            ln = _SECTION_CANON[key]
        lines.append(ln)
    return "\n".join(lines).strip()


def _dish_id(title: str, body: str) -> str:
    seed = ncud_core.strip_diacritics(title).strip().lower() + "\n" + body
    return _hashlib.sha256(seed.encode("utf-8")).hexdigest()[:16]



def _now_vn() -> str:
    """Giờ Việt Nam (máy chủ chạy UTC) dạng dd/mm/yyyy HH:MM."""
    from datetime import timedelta as _td, timezone as _tz
    return datetime.now(_tz(_td(hours=7))).strftime("%d/%m/%Y %H:%M")


def _score_recipe(body: str) -> int:
    """Chấm điểm hoàn thiện công thức thang 100 (Du chốt 14/12/2026,
    sau này có ý tưởng hay hơn thì đổi):
    Cost rõ ràng 15, nguyên liệu có định lượng 30, cách làm đủ bước 30,
    đủ mục mẫu vàng đúng thứ tự 15, trình bày sạch 10."""
    lines = [ln.strip() for ln in (body or "").split("\n") if ln.strip()]
    low = [ln.lower() for ln in lines]
    score = 0
    # Cost: có dòng cost kèm số tiền
    if any(ln.startswith("cost") and _re.search(r"\d", ln) for ln in low):
        score += 15
    # Nguyên liệu: tỉ lệ dòng trong mục nguyên liệu có định lượng
    def _section_lines(start_keys, stop_keys):
        out, inside = [], False
        for ln, l in zip(lines, low):
            key = l.rstrip(":").strip()
            if key in start_keys:
                inside = True
                continue
            if inside and key in stop_keys:
                break
            if inside:
                out.append(ln)
        return out
    ing = _section_lines(
        {"nguyên liệu"},
        {"cách pha chế", "cách làm", "sơ chế", "chế biến", "khẩu phần"})
    if ing:
        with_qty = sum(
            1 for ln in ing
            if _re.search(r"\d+\s*(ml|gr|g|kg|l|muỗng|thìa|giọt|viên|"
                          r"quả|trái|lá|gói|hộp|chai|%)\b", ln.lower()))
        score += round(30 * with_qty / len(ing))
    # Cách làm: số bước
    steps = _section_lines(
        {"cách pha chế", "cách làm", "chế biến"},
        {"nguyên liệu", "khẩu phần"})
    if len(steps) >= 3:
        score += 30
    elif len(steps) == 2:
        score += 20
    elif len(steps) == 1:
        score += 10
    # Đủ mục mẫu vàng: nguyên liệu + cách làm (+ cost/khẩu phần)
    has_ing = any(l.rstrip(":").strip() == "nguyên liệu" for l in low)
    has_method = any(
        l.rstrip(":").strip() in ("cách pha chế", "cách làm", "chế biến")
        for l in low)
    if has_ing and has_method:
        score += 10
        idx_ing = next(i for i, l in enumerate(low)
                       if l.rstrip(":").strip() == "nguyên liệu")
        idx_met = next(i for i, l in enumerate(low)
                       if l.rstrip(":").strip() in
                       ("cách pha chế", "cách làm", "chế biến"))
        if idx_ing < idx_met:
            score += 5
    # Trình bày sạch: không dòng rác/dài bất thường
    junk = sum(1 for ln in lines
               if len(ln) > 220 or _re.search(r"[\x00-\x08\x0b\x0c]", ln))
    if lines and junk == 0:
        score += 10
    elif lines and junk <= 2:
        score += 5
    return min(100, score)


def _record_update(kind: str, dish_name: str, source_path: str,
                   detail: str = ""):
    execute(
        "INSERT INTO ncud_updates (created_at, kind, dish_name, "
        "source_path, detail) VALUES (:t, :k, :n, :p, :d)",
        {"t": _now_vn(), "k": kind, "n": dish_name,
         "p": source_path, "d": detail},
    )


def _process_recipe_parts(name: str, rel_path: str, text: str,
                          is_new_file: bool) -> list:
    """Tách món từ text 1 file, chấm điểm, so với kho, lưu/thay/từ chối.

    Luật Du chốt 14/12/2026:
    - Tên món chưa có trong kho -> thêm mới.
    - Món vốn lấy từ đúng file này -> cập nhật tại chỗ (người tạo sửa file).
    - Trùng tên món từ file khác -> so điểm hoàn thiện thang 100: bản mới
      hơn bản cũ ít nhất 5 điểm thì thay (bản cũ giữ ở ncud_recipe_versions
      để khôi phục), còn lại giữ bản cũ và báo 'đã có bản hoàn thiện hơn'.
    Trả list kết quả từng món để giao diện/thông báo dùng."""
    fallback = name.rsplit(".", 1)[0]
    parts = ncud_core.split_multi_recipes(fallback, text)
    z_path = "Z:" + rel_path.replace("/", "\\")
    mtime = _time.time()
    results = []
    global _search_cache
    for title, chunk in parts:
        if not _looks_like_recipe(chunk):
            continue
        display = ncud_core.get_dish_display_name(title, chunk) or title
        display = display.strip().upper()
        body = _normalize_body(display, chunk)
        if not body:
            continue
        score_new = _score_recipe(body)
        rid = _dish_id(display, body)
        blob = (display + "\n" + body).lower()
        stripped = ncud_core.strip_diacritics(blob)
        dupe = fetchone(
            "SELECT id FROM ncud_recipes WHERE id = :id "
            "OR search_blob_stripped = :s",
            {"id": rid, "s": stripped})
        if dupe:
            results.append({"dish": display, "action": "duplicate",
                            "score_new": score_new, "score_old": score_new})
            continue
        same_name = fetchall(
            "SELECT id, path, body FROM ncud_recipes "
            "WHERE display_name = :n", {"n": display})
        rel = _norm_path(rel_path)
        old_same_file = next(
            (r for r in same_name
             if _norm_path(r.get("path") or "").endswith("/" + rel)), None)
        if old_same_file:
            execute(
                "UPDATE ncud_recipes SET id = :id, body = :b, name = :name, "
                "path = :p, search_blob = :sb, search_blob_stripped = :ss, "
                "mtime = :m WHERE id = :old",
                {"id": rid, "b": body, "name": name, "p": z_path,
                 "sb": blob, "ss": stripped, "m": mtime,
                 "old": old_same_file["id"]},
            )
            _record_update("updated", display, rel_path,
                           f"Điểm {score_new}/100")
            results.append({"dish": display, "action": "updated",
                            "score_new": score_new, "score_old": None})
            continue
        if same_name:
            best = max(same_name,
                       key=lambda r: _score_recipe(r.get("body") or ""))
            score_old = _score_recipe(best.get("body") or "")
            if score_new >= score_old + 5:
                execute(
                    "INSERT INTO ncud_recipe_versions (replaced_at, "
                    "dish_name, old_body, old_path, score_old, score_new) "
                    "VALUES (:t, :n, :b, :p, :so, :sn)",
                    {"t": _now_vn(), "n": display,
                     "b": best.get("body") or "",
                     "p": best.get("path") or "",
                     "so": score_old, "sn": score_new},
                )
                execute(
                    "UPDATE ncud_recipes SET id = :id, body = :b, "
                    "name = :name, path = :p, search_blob = :sb, "
                    "search_blob_stripped = :ss, mtime = :m WHERE id = :old",
                    {"id": rid, "b": body, "name": name, "p": z_path,
                     "sb": blob, "ss": stripped, "m": mtime,
                     "old": best["id"]},
                )
                _record_update(
                    "replaced", display, rel_path,
                    f"Bản mới {score_new} điểm thay bản cũ {score_old} điểm")
                results.append({"dish": display, "action": "replaced",
                                "score_new": score_new,
                                "score_old": score_old})
            else:
                seen = fetchone(
                    "SELECT id FROM ncud_updates WHERE kind = 'better' "
                    "AND dish_name = :n AND source_path = :p",
                    {"n": display, "p": rel_path})
                if not seen or is_new_file:
                    _record_update(
                        "better", display, rel_path,
                        f"Công thức đã có bản hoàn thiện hơn "
                        f"({score_old} điểm, bản gửi {score_new} điểm)")
                results.append({"dish": display, "action": "better",
                                "score_new": score_new,
                                "score_old": score_old})
            continue
        execute(
            "INSERT INTO ncud_recipes (id, name, display_name, path, ext, "
            "mtime, body, search_blob, search_blob_stripped, "
            "duplicate_paths) VALUES (:id, :name, :dn, :p, '.docx', :m, "
            ":b, :sb, :ss, '[]')",
            {"id": rid, "name": name, "dn": display, "p": z_path,
             "m": mtime, "b": body, "sb": blob, "ss": stripped},
        )
        _record_update("new", display, rel_path, f"Điểm {score_new}/100")
        results.append({"dish": display, "action": "new",
                        "score_new": score_new, "score_old": None})
    if any(r["action"] in ("new", "updated", "replaced") for r in results):
        _search_cache = None
        execute(
            "INSERT INTO ncud_meta (key, value) VALUES ('last_sync', :t) "
            "ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
            {"t": _now_vn()},
        )
    return results


def _sync_one_file(token: str, entry: dict, is_new_file: bool = True) -> str:
    """Xử lý 1 file mới/sửa trong thư mục 2026 qua link chia sẻ."""
    path = entry.get("path") or ""
    name = entry.get("name") or ""
    ext = ("." + name.rsplit(".", 1)[-1].lower()) if "." in name else ""
    if name.startswith("~$"):
        return "temp"
    if ext == ".doc":
        _record_update("doc-manual", name, path,
                       "File .doc cũ, cần kiểm tra tay")
        return "doc-manual"
    if ext != ".docx":
        return "ignored"
    data = _share_api(token, "/download",
                      {"file_path": path, "disposition": "attachment"})
    text = _docx_text(data)
    if not _looks_like_recipe(text):
        return "not-recipe"
    results = _process_recipe_parts(name, path, text, is_new_file)
    if not results:
        return "not-recipe"
    actions = {}
    for r in results:
        actions[r["action"]] = actions.get(r["action"], 0) + 1
    return ",".join(f"{k}-{v}" for k, v in sorted(actions.items()))


def _run_sync_once() -> dict:
    _ensure_tables()
    for ddl in _SYNC_TABLES:
        execute(ddl)
    cfg = _sync_settings()
    token = (cfg.get("sync_share_token") or "").strip()
    if not token or cfg.get("sync_enabled") == "0":
        return {"skipped": "chưa cấu hình token hoặc đang tắt"}
    files = [(token, e) for e in _walk_share_folder(token)]
    token27 = (cfg.get("sync_share_token_2027") or "").strip()
    if token27:
        files += [(token27, e) for e in _walk_share_folder(token27)]
    known = {
        r["path"]: r
        for r in fetchall("SELECT path, size, modified FROM ncud_sync_files")
    }
    baseline = not known
    changed = []
    now = _now_vn()
    for tok, e in files:
        path = e.get("path") or ""
        name = e.get("name") or ""
        if not name.lower().endswith((".docx", ".doc")):
            continue
        old = known.get(path)
        if old and int(old.get("size") or 0) == int(e.get("size") or 0) \
                and (old.get("modified") or "") == (e.get("modified") or ""):
            continue
        changed.append((tok, e))
    results = {}
    for tok, e in changed:
        status = "baseline" if baseline else "error"
        if not baseline:
            try:
                status = _sync_one_file(
                    tok, e,
                    is_new_file=(e.get("path") or "") not in known)
            except Exception as ex:  # 1 file lỗi không chặn các file khác
                status = f"error: {str(ex)[:120]}"
        execute(
            "INSERT INTO ncud_sync_files (path, size, modified, status, "
            "checked_at) VALUES (:p, :s, :m, :st, :t) "
            "ON CONFLICT (path) DO UPDATE SET size = EXCLUDED.size, "
            "modified = EXCLUDED.modified, status = EXCLUDED.status, "
            "checked_at = EXCLUDED.checked_at",
            {"p": e.get("path") or "", "s": int(e.get("size") or 0),
             "m": e.get("modified") or "", "st": status, "t": now},
        )
        results[status] = results.get(status, 0) + 1
    return {"baseline": baseline, "files": len(files),
            "changed": len(changed), "results": results}


def _sync_loop():
    _time.sleep(45)
    while True:
        try:
            _run_sync_once()
        except Exception:
            pass  # vòng sau thử lại; không để thread chết
        try:
            mins = int(_sync_settings().get("sync_interval_min") or 10)
        except Exception:
            mins = 10
        _time.sleep(max(2, mins) * 60)


_sync_thread = _threading.Thread(target=_sync_loop, daemon=True,
                                 name="ncud-sync-2026")
_sync_thread.start()


@router.get("/updates")
def ncud_updates(
    since_id: int = 0,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    """Món mới tự cập nhật từ thư mục 2026, để hiện thông báo trên ô tìm."""
    _require_ncud(x_user_code, x_user_role, x_user_dept, x_user_token)
    _ensure_tables()
    for ddl in _SYNC_TABLES:
        execute(ddl)
    rows = fetchall(
        "SELECT id, created_at, kind, dish_name, source_path, detail "
        "FROM ncud_updates WHERE id > :since ORDER BY id DESC LIMIT 20",
        {"since": int(since_id or 0)},
    )
    latest = fetchone("SELECT COALESCE(MAX(id), 0) AS m FROM ncud_updates")
    return {"updates": rows, "latest_id": int((latest or {}).get("m") or 0)}


# ---------------------------------------------------------------------------
# Gửi công thức mới: kéo thả file trong NCUD (Du chốt 14/12/2026)
# - Người tạo tự hiện theo đăng nhập; thư mục năm mặc định
#   "NGHIÊN CỨU ỨNG DỤNG <năm hiện tại>" (sang năm tự đổi, sửa được);
#   thư mục người tạo mặc định tên riêng viết hoa (vd THÀNH), sửa được;
#   thư mục con khách/sự kiện không bắt buộc, có thì tự tạo.
# - File lưu thẳng vào ổ Z qua cấu hình SMB "NCUD" của module Tài liệu,
#   rồi quét ngay file đó: tách món, chấm điểm, so trùng, báo kết quả.
# ---------------------------------------------------------------------------

def _clean_segment(raw: str) -> str:
    seg = _unicodedata.normalize("NFC", raw or "").strip()
    seg = seg.replace("/", " ").replace("\\", " ")
    seg = _re.sub(r'[<>:"|?*]', "", seg)
    seg = _re.sub(r"\s+", " ", seg).strip(" .")
    return seg[:120]


def _smb_write_recipe_file(year_folder: str, person_folder: str,
                           sub_folder: str, filename: str,
                           data: bytes) -> str:
    """Ghi file vào Z qua SMB, tự tạo thư mục còn thiếu.
    Trả đường dẫn tương đối kiểu /NGHIÊN CỨU ỨNG DỤNG 2026/THÀNH/..."""
    cfg = fetchone(
        "SELECT * FROM storage_config WHERE name = 'NCUD' AND type = 'smb' "
        "ORDER BY id LIMIT 1")
    if not cfg:
        raise HTTPException(
            status_code=502,
            detail="Chưa có cấu hình ổ Z (SMB NCUD) trên máy chủ")
    from smb.SMBConnection import SMBConnection
    raw = (cfg.get("remote_path") or "").replace("\\", "/").strip("/")
    parts = [x for x in raw.split("/") if x]
    share = parts[0] if parts else ""
    base = "/".join(parts[1:])
    rel_dirs = [year_folder, person_folder] +         ([sub_folder] if sub_folder else [])
    conn = SMBConnection(cfg.get("username") or "", cfg.get("password") or "",
                         "goldenfarm", cfg.get("host") or "",
                         domain=cfg.get("domain") or "")
    if not conn.connect(cfg.get("host") or "", cfg.get("port") or 445):
        raise HTTPException(status_code=502,
                            detail="Không kết nối được ổ Z trên máy chủ")
    try:
        cur = base
        for seg in rel_dirs:
            cur = f"{cur}/{seg}" if cur else seg
            smb_dir = "\\" + cur.replace("/", "\\")
            try:
                conn.listPath(share, smb_dir)
            except Exception:
                conn.createDirectory(share, smb_dir)
        smb_file = "\\" + f"{cur}/{filename}".replace("/", "\\")
        conn.storeFile(share, smb_file, io.BytesIO(data))
    finally:
        try:
            conn.close()
        except Exception:
            pass
    return "/" + "/".join(rel_dirs + [filename])


@router.post("/upload-recipe")
async def ncud_upload_recipe(
    file: UploadFile = File(...),
    year_folder: str = Form(""),
    person_folder: str = Form(""),
    sub_folder: str = Form(""),
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    user = _require_ncud(x_user_code, x_user_role, x_user_dept, x_user_token)
    _ensure_tables()
    for ddl in _SYNC_TABLES:
        execute(ddl)
    filename = _clean_segment(file.filename or "")
    if not filename.lower().endswith(".docx"):
        raise HTTPException(
            status_code=400,
            detail="Chỉ nhận file .docx. File .doc cũ hãy lưu lại thành "
                   ".docx trong Word rồi gửi.")
    data = await file.read()
    if not data or len(data) > 30 * 1024 * 1024:
        raise HTTPException(status_code=400,
                            detail="File trống hoặc quá lớn (tối đa 30MB)")
    from datetime import timedelta as _td, timezone as _tz
    year_now = datetime.now(_tz(_td(hours=7))).year
    year_folder = _clean_segment(year_folder) or         f"NGHIÊN CỨU ỨNG DỤNG {year_now}"
    full_name = (user.get("full_name") or "").strip()
    default_person = full_name.split()[-1].upper() if full_name else "NCUD"
    person_folder = _clean_segment(person_folder) or default_person
    sub_folder = _clean_segment(sub_folder)
    try:
        rel_path = _smb_write_recipe_file(
            year_folder, person_folder, sub_folder, filename, data)
    except HTTPException:
        raise
    except Exception as ex:
        raise HTTPException(
            status_code=502,
            detail=f"Không lưu được file vào ổ Z: {str(ex)[:200]}")
    text = _docx_text(data)
    if not _looks_like_recipe(text):
        return {"ok": True, "saved_path": rel_path, "results": [],
                "message": "Đã lưu file vào ổ Z, nhưng nội dung không "
                           "phải công thức nên không đưa vào kho."}
    results = _process_recipe_parts(filename, rel_path, text,
                                    is_new_file=True)
    # Ghi mốc để vòng quét 10 phút không xử lý lại file này.
    execute(
        "INSERT INTO ncud_sync_files (path, size, modified, status, "
        "checked_at) VALUES (:p, :s, :m, 'uploaded', :t) "
        "ON CONFLICT (path) DO UPDATE SET size = EXCLUDED.size, "
        "status = 'uploaded', checked_at = EXCLUDED.checked_at",
        {"p": rel_path, "s": len(data), "m": _now_vn(), "t": _now_vn()},
    )
    return {"ok": True, "saved_path": rel_path, "results": results}

