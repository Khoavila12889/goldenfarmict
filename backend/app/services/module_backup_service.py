"""Backup/restore hệ thống & theo module (v2) cho toàn bộ 15 nhóm module + Full System Backup.

Hỗ trợ:
- Toàn bộ 66 bảng nghiệp vụ (cả SQLAlchemy ORM lẫn bảng tạo bằng raw SQL).
- Toàn bộ file nghiệp vụ trong uploads/ và storage/ (tự động loại trừ cache/tạm).
- Tùy chọn bảo mật include_sensitive cho dữ liệu nhạy cảm (ai-llm, website-bot, private_formulas).
- Tương thích ngược hoàn toàn khi đọc & khôi phục gói backup v1 cũ.
- Lịch tự động Auto-Backup + Retention (tự xóa bản tự động cũ).
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import shutil
import tempfile
import zipfile
from datetime import date, datetime, timedelta
from decimal import Decimal
from hashlib import sha256
from pathlib import Path
from typing import Any, BinaryIO, Optional
from zoneinfo import ZoneInfo

from sqlalchemy import inspect, or_, text

from app.core.session import SessionLocal, engine
from app.models import (
    Attachment,
    Booking,
    Comment,
    Employee,
    Notification,
    Resource,
    Todo,
    TodoSubtask,
    User,
    UserPermission,
)
from app.services.upload_service import UPLOAD_BASE

logger = logging.getLogger(__name__)

BACKUP_VERSION = 2
SUPPORTED_VERSIONS = {1, 2}
LOCAL_TZ = ZoneInfo("Asia/Ho_Chi_Minh")

APP_ROOT = Path(__file__).resolve().parents[2]
BACKUP_BASE = Path(os.environ.get("MODULE_BACKUP_DIR", str(APP_ROOT / "storage" / "module-backups")))
SCHEDULE_FILE = BACKUP_BASE / "schedule.json"

MAX_UPLOAD_SIZE = 500 * 1024 * 1024  # 500 MB
MAX_UNCOMPRESSED_SIZE = 5 * 1024 * 1024 * 1024  # 5 GB

# Các thư mục nhạy cảm: chỉ kèm trong Full Backup khi admin chủ động tick include_sensitive
SENSITIVE_DIRS = {
    "storage/ai-llm",
    "storage/website-bot",
    "storage/private_formulas",
}

# Các thư mục/file cache hoặc rác luôn loại trừ
EXCLUDED_SUBPATHS = {
    "uploads/documents/pages",
    "uploads/forum/pages",
    "storage/craft-cache",
    "storage/thumb_cache",
    "storage/crafttest",
    "storage/chat-archives",
    "storage/module-backups",
    "storage/login-background/backups",
}

# Thứ tự chuẩn để restore không lỗi FK (bảng cha trước, bảng con sau)
TABLE_RESTORE_ORDER = [
    "departments",
    "employees",
    "users",
    "user_permissions",
    "role_permissions",
    "department_permissions",
    "user_devices",
    "push_meta",
    "push_subscriptions",
    "resources",
    "bookings",
    "workflow_templates",
    "workflow_steps",
    "approval_requests",
    "approval_logs",
    "business_trips",
    "todos",
    "todo_subtasks",
    "comments",
    "attachments",
    "notifications",
    "equipment",
    "equipment_history",
    "licenses",
    "lic_categories",
    "lic_items",
    "software_categories",
    "software_items",
    "tickets",
    "salaries",
    "salary_slips",
    "salary_upload_logs",
    "chat_rooms",
    "chat_room_members",
    "chat_room_user_states",
    "chat_messages",
    "forum_posts",
    "forum_replies",
    "formula_recipes",
    "formula_print_logs",
    "formula_print_jobs",
    "ncud_meta",
    "ncud_settings",
    "ncud_recipes",
    "ncud_recipe_versions",
    "ncud_sync_files",
    "ncud_updates",
    "ncud_shares",
    "ncud_work_report_archives",
    "attendance_identities",
    "attendance_locations",
    "attendance_visit_notes",
    "wa_records",
    "zalo_records",
    "storage_config",
    "storage_permissions",
    "document_shares",
    "mail_accounts",
    "mail_folders",
    "mail_messages",
    "mail_message_bodies",
    "mail_attachments",
    "mail_sync_state",
    "mail_drafts",
    "mail_outbox",
    "app_feedback",
]

# Danh mục 15 nhóm module nghiệp vụ
MODULE_DEFINITIONS: dict[str, dict[str, Any]] = {
    "employees": {
        "label": "Nhân sự & Phân quyền",
        "slug": "nhan-vien",
        "description": "Hồ sơ nhân viên, tài khoản, phòng ban và phân quyền",
        "tables": [
            "departments",
            "employees",
            "users",
            "user_permissions",
            "role_permissions",
            "department_permissions",
        ],
        "primary_table": "employees",
        "date_col": "created_at",
        "title_col": "full_name",
        "subtitle_col": "department",
        "file_dirs": [],
        "cleanup": False,
        "sensitive": False,
        "supports_date_filter": True,
    },
    "todos": {
        "label": "Công việc (Todos)",
        "slug": "todos",
        "description": "Công việc, việc con, bình luận, thông báo và file đính kèm",
        "tables": ["todos", "todo_subtasks", "comments", "attachments", "notifications"],
        "primary_table": "todos",
        "date_col": "created_at",
        "title_col": "title",
        "subtitle_col": "status",
        "file_dirs": ["uploads/todos"],
        "cleanup": True,
        "sensitive": False,
        "supports_date_filter": True,
    },
    "bookings": {
        "label": "Đặt phòng / Xe",
        "slug": "booking",
        "description": "Lịch đặt phòng họp, xe công tác và danh mục tài nguyên",
        "tables": ["resources", "bookings"],
        "primary_table": "bookings",
        "date_col": "book_date",
        "title_col": "title",
        "subtitle_col": "book_date",
        "file_dirs": [],
        "cleanup": True,
        "sensitive": False,
        "supports_date_filter": True,
    },
    "approvals": {
        "label": "Phê duyệt & Công tác",
        "slug": "phe-duyet",
        "description": "Quy trình duyệt, đơn từ, lịch sử duyệt và lịch công tác/nghỉ phép",
        "tables": [
            "workflow_templates",
            "workflow_steps",
            "approval_requests",
            "approval_logs",
            "business_trips",
        ],
        "primary_table": "approval_requests",
        "date_col": "created_at",
        "title_col": "title",
        "subtitle_col": "status",
        "file_dirs": [],
        "cleanup": True,
        "sensitive": False,
        "supports_date_filter": True,
    },
    "equipment": {
        "label": "Thiết bị & Bản quyền ICT",
        "slug": "thiet-bi-ict",
        "description": "Thiết bị, lịch sử bàn giao, bản quyền phần mềm và hợp đồng",
        "tables": [
            "equipment",
            "equipment_history",
            "licenses",
            "lic_categories",
            "lic_items",
            "software_categories",
            "software_items",
        ],
        "primary_table": "equipment",
        "date_col": "created_at",
        "title_col": "asset_code",
        "subtitle_col": "equipment_type",
        "file_dirs": ["uploads/contracts"],
        "cleanup": False,
        "sensitive": False,
        "supports_date_filter": False,
    },
    "tickets": {
        "label": "Ticket hỗ trợ IT",
        "slug": "tickets",
        "description": "Yêu cầu hỗ trợ kỹ thuật IT",
        "tables": ["tickets"],
        "primary_table": "tickets",
        "date_col": "created_at",
        "title_col": "title",
        "subtitle_col": "status",
        "file_dirs": [],
        "cleanup": True,
        "sensitive": False,
        "supports_date_filter": True,
    },
    "salaries": {
        "label": "Phiếu lương",
        "slug": "phieu-luong",
        "description": "Dữ liệu bảng lương, phiếu lương và file Excel import (nhạy cảm)",
        "tables": ["salaries", "salary_slips", "salary_upload_logs"],
        "primary_table": "salary_upload_logs",
        "date_col": "created_at",
        "title_col": "month",
        "subtitle_col": "filename",
        "file_dirs": ["uploads/salary"],
        "cleanup": False,
        "sensitive": True,
        "supports_date_filter": False,
    },
    "chat": {
        "label": "Chat nội bộ",
        "slug": "chat",
        "description": "Phòng chat, thành viên, tin nhắn và toàn bộ ảnh/file đính kèm chat",
        "tables": ["chat_rooms", "chat_room_members", "chat_room_user_states", "chat_messages"],
        "primary_table": "chat_rooms",
        "date_col": "created_at",
        "title_col": "name",
        "subtitle_col": "type",
        "file_dirs": ["uploads/chat"],
        "cleanup": False,
        "sensitive": False,
        "supports_date_filter": False,
    },
    "forum": {
        "label": "Thông báo / Diễn đàn",
        "slug": "thong-bao",
        "description": "Bài đăng thông báo nội bộ, trao đổi và file đính kèm",
        "tables": ["forum_posts", "forum_replies"],
        "primary_table": "forum_posts",
        "date_col": "created_at",
        "title_col": "title",
        "subtitle_col": "author_name",
        "file_dirs": ["uploads/forum"],
        "cleanup": True,
        "sensitive": False,
        "supports_date_filter": True,
    },
    "formulas": {
        "label": "Công thức sản xuất",
        "slug": "cong-thuc-sx",
        "description": "Công thức bảo mật nhà máy, nhật ký in và file Excel/PDF gốc",
        "tables": ["formula_recipes", "formula_print_logs", "formula_print_jobs"],
        "primary_table": "formula_recipes",
        "date_col": "created_at",
        "title_col": "recipe_name",
        "subtitle_col": "recipe_code",
        "file_dirs": ["storage/private_formulas"],
        "cleanup": False,
        "sensitive": True,
        "supports_date_filter": False,
    },
    "ncud": {
        "label": "NCUD (Công thức & Báo cáo)",
        "slug": "ncud",
        "description": "Kho công thức NCUD, lịch sử phiên bản, chia sẻ, cài đặt và báo cáo công việc",
        "tables": [
            "ncud_meta",
            "ncud_settings",
            "ncud_recipes",
            "ncud_recipe_versions",
            "ncud_sync_files",
            "ncud_updates",
            "ncud_shares",
            "ncud_work_report_archives",
        ],
        "primary_table": "ncud_recipes",
        "date_col": None,
        "title_col": "display_name",
        "subtitle_col": "ext",
        "file_dirs": [],
        "cleanup": False,
        "sensitive": False,
        "supports_date_filter": False,
    },
    "attendance": {
        "label": "Chấm công / WA / Zalo",
        "slug": "cham-cong",
        "description": "Dữ liệu chấm công WhatsApp, Zalo, định danh nhân viên và địa điểm",
        "tables": [
            "attendance_identities",
            "attendance_locations",
            "attendance_visit_notes",
            "wa_records",
            "zalo_records",
        ],
        "primary_table": "zalo_records",
        "date_col": "created_at",
        "title_col": "sender_name",
        "subtitle_col": "group_name",
        "file_dirs": [],
        "cleanup": True,
        "sensitive": False,
        "supports_date_filter": True,
    },
    "documents": {
        "label": "Tài liệu & Chia sẻ (Cấu hình)",
        "slug": "tai-lieu-config",
        "description": "Cấu hình kết nối SMB/GDrive, phân quyền thư mục và link chia sẻ (chỉ metadata)",
        "tables": ["storage_config", "storage_permissions", "document_shares"],
        "primary_table": "storage_config",
        "date_col": "created_at",
        "title_col": "name",
        "subtitle_col": "type",
        "file_dirs": [],
        "cleanup": False,
        "sensitive": True,
        "supports_date_filter": False,
    },
    "mail": {
        "label": "Mail nội bộ",
        "slug": "mail",
        "description": "Tài khoản mail, thư mục, nội dung email, nháp và file đính kèm mail",
        "tables": [
            "mail_accounts",
            "mail_folders",
            "mail_messages",
            "mail_message_bodies",
            "mail_attachments",
            "mail_sync_state",
            "mail_drafts",
            "mail_outbox",
        ],
        "primary_table": "mail_accounts",
        "date_col": "created_at",
        "title_col": "email_address",
        "subtitle_col": "provider",
        "file_dirs": ["storage/mail"],
        "cleanup": False,
        "sensitive": True,
        "supports_date_filter": False,
    },
    "system": {
        "label": "Hệ thống, Thiết bị & Góp ý",
        "slug": "he-thong",
        "description": "Thiết bị đăng nhập, push notification, góp ý, ảnh nền login và cấu hình AI/Bot",
        "tables": ["user_devices", "push_subscriptions", "push_meta", "app_feedback"],
        "primary_table": "app_feedback",
        "date_col": "created_at",
        "title_col": "category",
        "subtitle_col": "user_name",
        "file_dirs": [
            "storage/login-background",
            "storage/feedback",
            "storage/ai-llm",
            "storage/website-bot",
        ],
        "cleanup": False,
        "sensitive": True,
        "supports_date_filter": False,
    },
}

# Tương thích các module v1 cũ
V1_MODULES = {
    "todos": {"model": Todo, "date": "created_at", "label": "todos", "cleanup": True},
    "bookings": {"model": Booking, "date": "book_date", "label": "booking", "cleanup": True},
    "employees": {"model": Employee, "date": "created_at", "label": "nhan-vien", "cleanup": False},
}


# ─── Helpers ─────────────────────────────────────────────────────────────

def _json_default(value: Any):
    if isinstance(value, (datetime, date)):
        return value.isoformat()
    if isinstance(value, Decimal):
        return float(value)
    if isinstance(value, (bytes, bytearray)):
        return value.decode("utf-8", errors="replace")
    raise TypeError(f"Unsupported type: {type(value).__name__}")


def _dates(start_date: str, end_date: str) -> tuple[date, date]:
    try:
        start, end = date.fromisoformat(start_date), date.fromisoformat(end_date)
    except (TypeError, ValueError) as exc:
        raise ValueError("Ngày phải có định dạng YYYY-MM-DD") from exc
    if end < start:
        raise ValueError("Ngày kết thúc phải bằng hoặc sau ngày bắt đầu")
    if (end - start).days > 3660:
        raise ValueError("Khoảng scan tối đa 10 năm")
    return start, end


def _file_hash(path: Path) -> str:
    digest = sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _existing_tables(db) -> set[str]:
    rows = db.execute(
        text("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'")
    ).fetchall()
    return {row[0] for row in rows}


def _table_columns_info(db, table_name: str) -> list[dict[str, str]]:
    rows = db.execute(
        text(
            "SELECT column_name, data_type, udt_name "
            "FROM information_schema.columns "
            "WHERE table_schema = 'public' AND table_name = :t "
            "ORDER BY ordinal_position"
        ),
        {"t": table_name},
    ).fetchall()
    return [{"name": r[0], "data_type": r[1], "udt_name": r[2]} for r in rows]


def _is_excluded_path(rel_posix: str) -> bool:
    for ex in EXCLUDED_SUBPATHS:
        if rel_posix == ex or rel_posix.startswith(ex + "/"):
            return True
    return False


def _is_sensitive_path(rel_posix: str) -> bool:
    for sens in SENSITIVE_DIRS:
        if rel_posix == sens or rel_posix.startswith(sens + "/"):
            return True
    return False


def _collect_dir_files(
    rel_dir: str,
    include_sensitive: bool = True,
) -> list[tuple[Path, str, bool]]:
    """Thu thập danh sách (abs_path, rel_posix_from_app_root, is_sensitive) trong 1 thư mục."""
    base = APP_ROOT / rel_dir
    if not base.exists() or not base.is_dir():
        return []
    is_dir_sensitive = _is_sensitive_path(rel_dir)
    if is_dir_sensitive and not include_sensitive:
        return []
    collected: list[tuple[Path, str, bool]] = []
    try:
        for root, dirs, files in os.walk(base):
            # Lọc thư mục con bị loại trừ
            rel_root = Path(root).relative_to(APP_ROOT).as_posix()
            dirs[:] = [
                d
                for d in sorted(dirs)
                if not _is_excluded_path(f"{rel_root}/{d}")
                and (include_sensitive or not _is_sensitive_path(f"{rel_root}/{d}"))
            ]
            for fname in sorted(files):
                fpath = Path(root) / fname
                if not fpath.is_file():
                    continue
                rel_posix = fpath.relative_to(APP_ROOT).as_posix()
                if _is_excluded_path(rel_posix):
                    continue
                sens = _is_sensitive_path(rel_posix)
                if sens and not include_sensitive:
                    continue
                collected.append((fpath, rel_posix, sens))
    except PermissionError as exc:
        logger.warning("Không thể đọc thư mục %s: %s", rel_dir, exc)
    return collected


def _dir_stats(rel_dirs: list[str], include_sensitive: bool = True) -> tuple[int, int]:
    count = 0
    total_bytes = 0
    for d in rel_dirs:
        for fpath, _, _ in _collect_dir_files(d, include_sensitive=include_sensitive):
            try:
                total_bytes += fpath.stat().st_size
                count += 1
            except OSError:
                pass
    return count, total_bytes


def _validate_module(name: str) -> dict[str, Any]:
    if name == "full":
        return {
            "label": "Toàn hệ thống (Full System)",
            "slug": "full-system",
            "description": "Toàn bộ 66 bảng nghiệp vụ PostgreSQL + file nghiệp vụ (loại trừ cache)",
            "tables": list(TABLE_RESTORE_ORDER),
            "file_dirs": sorted({d for cfg in MODULE_DEFINITIONS.values() for d in cfg["file_dirs"]}),
            "cleanup": False,
            "sensitive": True,
            "supports_date_filter": False,
        }
    if name not in MODULE_DEFINITIONS:
        raise ValueError(f"Module backup không hợp lệ: {name}")
    return MODULE_DEFINITIONS[name]


def _dump_table_rows(db, table_name: str, where_sql: str = "", params: Optional[dict] = None) -> list[dict]:
    sql = f'SELECT * FROM "{table_name}"'
    if where_sql:
        sql += f" WHERE {where_sql}"
    res = db.execute(text(sql), params or {})
    keys = list(res.keys())
    return [dict(zip(keys, row)) for row in res.fetchall()]


def _query_date_filtered_ids(
    db,
    table_name: str,
    date_col: str,
    start_date: str,
    end_date: str,
    include_null: bool = False,
) -> list[dict]:
    start, end = _dates(start_date, end_date)
    end_next = (end + timedelta(days=1)).isoformat()
    cols = _table_columns_info(db, table_name)
    col_info = next((c for c in cols if c["name"] == date_col), None)
    if not col_info:
        return _dump_table_rows(db, table_name)

    is_ts = "timestamp" in col_info["data_type"] or col_info["data_type"] == "date"
    if is_ts:
        where = f'"{date_col}" >= CAST(:start_d AS timestamp) AND "{date_col}" < CAST(:end_d AS timestamp)'
    else:
        where = f'"{date_col}" >= :start_d AND "{date_col}" < :end_d'
    if include_null:
        if is_ts:
            where = f'({where} OR "{date_col}" IS NULL)'
        else:
            where = f'({where} OR "{date_col}" IS NULL OR "{date_col}" = \'\')'

    sql = f'SELECT * FROM "{table_name}" WHERE {where} ORDER BY id'
    res = db.execute(text(sql), {"start_d": start.isoformat(), "end_d": end_next})
    keys = list(res.keys())
    return [dict(zip(keys, row)) for row in res.fetchall()]


# ─── Overview & System Stats ─────────────────────────────────────────────

def get_backup_overview() -> dict[str, Any]:
    """Thống kê trực tiếp dung lượng DB + file của toàn bộ 15 module và kho backup."""
    db = SessionLocal()
    try:
        existing = _existing_tables(db)
        # Lấy kích thước từng bảng từ PostgreSQL
        size_rows = db.execute(
            text(
                "SELECT relname, pg_total_relation_size(relid) AS total_bytes "
                "FROM pg_stat_user_tables"
            )
        ).fetchall()
        table_sizes = {r[0]: int(r[1] or 0) for r in size_rows}

        db_total_bytes = int(
            db.execute(text("SELECT pg_database_size(current_database())")).scalar() or 0
        )

        # Đếm chính xác số dòng từng bảng nghiệp vụ
        table_counts: dict[str, int] = {}
        for t in TABLE_RESTORE_ORDER:
            if t in existing:
                try:
                    table_counts[t] = int(db.execute(text(f'SELECT COUNT(*) FROM "{t}"')).scalar() or 0)
                except Exception:
                    table_counts[t] = 0

        modules_summary = []
        total_rows = 0
        total_files = 0
        total_file_bytes = 0

        for key, cfg in MODULE_DEFINITIONS.items():
            t_detail = {}
            mod_rows = 0
            mod_db_bytes = 0
            for t in cfg["tables"]:
                cnt = table_counts.get(t, 0)
                sz = table_sizes.get(t, 0)
                t_detail[t] = {"rows": cnt, "bytes": sz, "exists": t in existing}
                mod_rows += cnt
                mod_db_bytes += sz

            f_count, f_bytes = _dir_stats(cfg["file_dirs"], include_sensitive=True)
            total_rows += mod_rows
            total_files += f_count
            total_file_bytes += f_bytes

            modules_summary.append({
                "key": key,
                "label": cfg["label"],
                "description": cfg["description"],
                "cleanup_allowed": cfg["cleanup"],
                "sensitive": cfg["sensitive"],
                "supports_date_filter": cfg["supports_date_filter"],
                "table_count": len(cfg["tables"]),
                "row_count": mod_rows,
                "db_bytes": mod_db_bytes,
                "file_count": f_count,
                "file_bytes": f_bytes,
                "tables": t_detail,
                "file_dirs": cfg["file_dirs"],
            })

        BACKUP_BASE.mkdir(parents=True, exist_ok=True)
        existing_zips = list(BACKUP_BASE.glob("*.zip"))
        backup_storage_bytes = sum(p.stat().st_size for p in existing_zips if p.is_file())

        return {
            "db_total_bytes": db_total_bytes,
            "business_table_count": len([t for t in TABLE_RESTORE_ORDER if t in existing]),
            "total_rows": total_rows,
            "total_files": total_files,
            "total_file_bytes": total_file_bytes,
            "backup_count": len(existing_zips),
            "backup_storage_bytes": backup_storage_bytes,
            "sensitive_dirs": sorted(SENSITIVE_DIRS),
            "modules": modules_summary,
        }
    finally:
        db.close()


# ─── Preview / Scan ──────────────────────────────────────────────────────

def preview_module(module: str, start_date: str, end_date: str) -> dict[str, Any]:
    cfg = _validate_module(module)
    db = SessionLocal()
    try:
        existing = _existing_tables(db)
        if module == "full" or not cfg["supports_date_filter"]:
            # Snapshot mode: trả về tóm tắt số bản ghi từng bảng + số file
            related_counts = {}
            total = 0
            for t in cfg["tables"]:
                if t in existing:
                    cnt = int(db.execute(text(f'SELECT COUNT(*) FROM "{t}"')).scalar() or 0)
                    related_counts[t] = cnt
                    total += cnt
            f_count, f_bytes = _dir_stats(cfg["file_dirs"], include_sensitive=True)
            return {
                "module": module,
                "label": cfg["label"],
                "mode": "snapshot",
                "cleanup_allowed": False,
                "sensitive": cfg["sensitive"],
                "record_count": total,
                "related_counts": related_counts,
                "file_count": f_count,
                "file_bytes": f_bytes,
                "records": [],
            }

        # Date-filtered mode
        primary = cfg["primary_table"]
        if primary not in existing:
            return {
                "module": module,
                "label": cfg["label"],
                "mode": "records",
                "cleanup_allowed": cfg["cleanup"],
                "sensitive": cfg["sensitive"],
                "record_count": 0,
                "related_counts": {},
                "records": [],
            }

        rows = _query_date_filtered_ids(
            db,
            primary,
            cfg["date_col"],
            start_date,
            end_date,
            include_null=(module == "employees"),
        )
        title_col = cfg.get("title_col") or "id"
        sub_col = cfg.get("subtitle_col") or ""
        date_col = cfg.get("date_col") or ""

        items = []
        for row in rows[:500]:  # Giới hạn preview UI 500 bản ghi để tránh nặng trình duyệt
            title_val = row.get(title_col) or f"#{row.get('id')}"
            sub_val = row.get(sub_col) or ""
            d_val = row.get(date_col)
            if isinstance(d_val, (datetime, date)):
                d_val = d_val.isoformat()
            items.append({
                "id": row["id"],
                "title": str(title_val),
                "subtitle": str(sub_val),
                "date": str(d_val or ""),
            })

        ids = [r["id"] for r in rows]
        related_counts: dict[str, int] = {}
        if module == "todos" and ids:
            related_counts = {
                "todo_subtasks": db.query(TodoSubtask).filter(TodoSubtask.todo_id.in_(ids)).count(),
                "comments": db.query(Comment).filter(Comment.todo_id.in_(ids)).count(),
                "notifications": db.query(Notification).filter(Notification.todo_id.in_(ids)).count(),
                "attachments": db.query(Attachment).filter(Attachment.todo_id.in_(ids)).count(),
            }
        elif module == "bookings" and rows:
            related_counts = {"resources": len({r["resource_id"] for r in rows if r.get("resource_id")})}
        elif module == "employees" and rows:
            codes = {r["employee_code"] for r in rows if r.get("employee_code")}
            related_counts = {
                "users": db.query(User).filter(User.employee_code.in_(codes)).count() if codes else 0,
                "user_permissions": db.query(UserPermission).filter(UserPermission.employee_code.in_(codes)).count() if codes else 0,
            }
        elif module == "approvals" and ids:
            related_counts = {
                "approval_logs": int(
                    db.execute(
                        text("SELECT COUNT(*) FROM approval_logs WHERE request_id = ANY(:ids)"),
                        {"ids": ids},
                    ).scalar()
                    or 0
                ),
                "business_trips": int(
                    db.execute(text("SELECT COUNT(*) FROM business_trips")).scalar() or 0
                ),
            }
        elif module == "forum" and ids:
            related_counts = {
                "forum_replies": int(
                    db.execute(
                        text("SELECT COUNT(*) FROM forum_replies WHERE post_id = ANY(:ids)"),
                        {"ids": ids},
                    ).scalar()
                    or 0
                )
            }
        elif module == "attendance":
            start, end = _dates(start_date, end_date)
            end_next = (end + timedelta(days=1)).isoformat()
            wa_cnt = int(
                db.execute(
                    text(
                        "SELECT COUNT(*) FROM wa_records "
                        "WHERE created_at >= CAST(:s AS timestamp) AND created_at < CAST(:e AS timestamp)"
                    ),
                    {"s": start.isoformat(), "e": end_next},
                ).scalar()
                or 0
            )
            related_counts = {
                "wa_records": wa_cnt,
                "attendance_identities": int(db.execute(text("SELECT COUNT(*) FROM attendance_identities")).scalar() or 0),
                "attendance_locations": int(db.execute(text("SELECT COUNT(*) FROM attendance_locations")).scalar() or 0),
            }

        return {
            "module": module,
            "label": cfg["label"],
            "mode": "records",
            "cleanup_allowed": cfg["cleanup"],
            "sensitive": cfg["sensitive"],
            "record_count": len(rows),
            "preview_truncated": len(rows) > 500,
            "related_counts": related_counts,
            "records": items,
        }
    finally:
        db.close()


# ─── Create Backup (v2) ──────────────────────────────────────────────────

def _build_filename(
    module: str,
    start_date: Optional[str],
    end_date: Optional[str],
    auto_generated: bool = False,
) -> str:
    cfg = _validate_module(module)
    prefix = "auto_" if auto_generated else "bk_"
    stamp = datetime.now(LOCAL_TZ).strftime("%Y%m%d_%H%M%S")
    if module == "full" or not cfg["supports_date_filter"] or not start_date or not end_date:
        return f"{prefix}{stamp}_{cfg['slug']}.zip"
    return f"{prefix}{start_date.replace('-', '')}_{end_date.replace('-', '')}_{cfg['slug']}.zip"


def _available_path(filename: str) -> Path:
    path = BACKUP_BASE / filename
    number = 2
    stem = Path(filename).stem
    while path.exists():
        path = BACKUP_BASE / f"{stem}_{number}.zip"
        number += 1
    return path


def _gather_backup_data(
    db,
    module: str,
    start_date: Optional[str],
    end_date: Optional[str],
    record_ids: Optional[list[int]],
    include_sensitive: bool,
    cleanup: bool,
) -> tuple[dict[str, list[dict]], list[tuple[Path, str, bool]], list[dict], list[int]]:
    """Trả về (tables_data, files_to_pack, missing_files, primary_ids_for_cleanup)."""
    cfg = _validate_module(module)
    existing = _existing_tables(db)
    tables_data: dict[str, list[dict]] = {}
    files_to_pack: list[tuple[Path, str, bool]] = []
    missing_files: list[dict] = []
    cleanup_ids: list[int] = []

    # 1. Full System hoặc Snapshot-only module: export nguyên bảng + toàn bộ file nghiệp vụ
    if module == "full" or not cfg["supports_date_filter"]:
        for t in cfg["tables"]:
            if t in existing:
                tables_data[t] = _dump_table_rows(db, t)
        seen_rel: set[str] = set()
        for d in cfg["file_dirs"]:
            for fpath, rel_posix, sens in _collect_dir_files(d, include_sensitive=include_sensitive):
                if rel_posix not in seen_rel:
                    seen_rel.add(rel_posix)
                    files_to_pack.append((fpath, rel_posix, sens))
        return tables_data, files_to_pack, missing_files, cleanup_ids

    # 2. Module hỗ trợ lọc theo ngày / record_ids
    primary = cfg["primary_table"]
    if primary not in existing:
        return tables_data, files_to_pack, missing_files, cleanup_ids

    ids_filter = sorted({int(v) for v in (record_ids or [])})
    if ids_filter:
        primary_rows = _dump_table_rows(db, primary, "id = ANY(:ids)", {"ids": ids_filter})
    else:
        if not start_date or not end_date:
            primary_rows = _dump_table_rows(db, primary)
        else:
            primary_rows = _query_date_filtered_ids(
                db,
                primary,
                cfg["date_col"],
                start_date,
                end_date,
                include_null=(module == "employees"),
            )

    if not primary_rows:
        return tables_data, files_to_pack, missing_files, cleanup_ids

    primary_ids = [int(r["id"]) for r in primary_rows]
    cleanup_ids = list(primary_ids)
    tables_data[primary] = primary_rows

    if module == "todos":
        tables_data["todo_subtasks"] = _dump_table_rows(db, "todo_subtasks", "todo_id = ANY(:ids)", {"ids": primary_ids})
        tables_data["comments"] = _dump_table_rows(db, "comments", "todo_id = ANY(:ids)", {"ids": primary_ids})
        tables_data["notifications"] = _dump_table_rows(db, "notifications", "todo_id = ANY(:ids)", {"ids": primary_ids})
        attachments = _dump_table_rows(db, "attachments", "todo_id = ANY(:ids)", {"ids": primary_ids})
        tables_data["attachments"] = attachments
        for att in attachments:
            if att.get("file_type") == "url":
                continue
            fname = Path(att.get("file_url") or "").name
            if not fname:
                continue
            fpath = Path(UPLOAD_BASE) / fname
            if fpath.is_file():
                files_to_pack.append((fpath, f"uploads/todos/{fname}", False))
            else:
                missing_files.append({"attachment_id": att.get("id"), "file_name": att.get("file_name"), "stored_name": fname})

    elif module == "bookings":
        res_ids = sorted({int(r["resource_id"]) for r in primary_rows if r.get("resource_id")})
        tables_data["resources"] = (
            _dump_table_rows(db, "resources", "id = ANY(:ids)", {"ids": res_ids}) if res_ids else []
        )

    elif module == "employees":
        codes = sorted({r["employee_code"] for r in primary_rows if r.get("employee_code")})
        tables_data["departments"] = _dump_table_rows(db, "departments")
        tables_data["users"] = (
            _dump_table_rows(db, "users", "employee_code = ANY(:codes)", {"codes": codes}) if codes else []
        )
        tables_data["user_permissions"] = (
            _dump_table_rows(db, "user_permissions", "employee_code = ANY(:codes)", {"codes": codes}) if codes else []
        )
        tables_data["role_permissions"] = _dump_table_rows(db, "role_permissions")
        tables_data["department_permissions"] = _dump_table_rows(db, "department_permissions")

    elif module == "approvals":
        tables_data["workflow_templates"] = _dump_table_rows(db, "workflow_templates")
        tables_data["workflow_steps"] = _dump_table_rows(db, "workflow_steps")
        tables_data["approval_logs"] = _dump_table_rows(
            db, "approval_logs", "request_id = ANY(:ids)", {"ids": primary_ids}
        )
        tables_data["business_trips"] = _dump_table_rows(
            db, "business_trips", "approval_request_id = ANY(:ids)", {"ids": primary_ids}
        )

    elif module == "forum":
        tables_data["forum_replies"] = _dump_table_rows(
            db, "forum_replies", "post_id = ANY(:ids)", {"ids": primary_ids}
        )
        forum_dir = APP_ROOT / "uploads" / "forum"
        for post in primary_rows:
            aurl = post.get("attachment_url") or ""
            if aurl.startswith("/api/forum/uploads/"):
                fname = Path(aurl).name
                fpath = forum_dir / fname
                if fpath.is_file():
                    files_to_pack.append((fpath, f"uploads/forum/{fname}", False))
                else:
                    missing_files.append({"post_id": post.get("id"), "stored_name": fname})

    elif module == "attendance":
        tables_data["attendance_identities"] = _dump_table_rows(db, "attendance_identities")
        tables_data["attendance_locations"] = _dump_table_rows(db, "attendance_locations")
        tables_data["attendance_visit_notes"] = _dump_table_rows(db, "attendance_visit_notes")
        if start_date and end_date and not ids_filter:
            tables_data["wa_records"] = _query_date_filtered_ids(db, "wa_records", "created_at", start_date, end_date)
        else:
            tables_data["wa_records"] = []

    return tables_data, files_to_pack, missing_files, cleanup_ids


def create_backup(
    module: str,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    record_ids: Optional[list[int]] = None,
    cleanup: bool = False,
    include_sensitive: bool = False,
    auto_generated: bool = False,
    created_by: str = "",
) -> dict[str, Any]:
    cfg = _validate_module(module)
    if cleanup and not cfg["cleanup"]:
        raise ValueError(f"Module '{cfg['label']}' chỉ hỗ trợ snapshot, không cho phép tự động dọn dữ liệu")

    # Với các module bản thân là sensitive (VD: formulas, salaries, documents, mail), mặc định kèm file của module đó
    effective_sensitive = True if (module != "full" and cfg["sensitive"]) else bool(include_sensitive)
    if module == "system":
        effective_sensitive = bool(include_sensitive)

    BACKUP_BASE.mkdir(parents=True, exist_ok=True)
    db = SessionLocal()
    destination: Optional[Path] = None
    temp_path: Optional[Path] = None
    database_committed = False
    cleanup_warnings: list[str] = []

    try:
        tables_data, files_to_pack, missing_files, cleanup_ids = _gather_backup_data(
            db, module, start_date, end_date, record_ids, effective_sensitive, cleanup
        )
        total_records = sum(len(rows) for rows in tables_data.values())
        if total_records == 0 and not files_to_pack:
            return {"filename": None, "record_count": 0, "file_count": 0}

        file_inventory = []
        for fpath, rel_posix, is_sens in files_to_pack:
            file_inventory.append({
                "path": f"files/{rel_posix}",
                "target_rel": rel_posix,
                "size": fpath.stat().st_size,
                "sha256": _file_hash(fpath),
                "sensitive": is_sens,
            })

        table_counts = {t: len(rows) for t, rows in tables_data.items()}
        manifest = {
            "format": "goldenfarm-module-backup",
            "version": BACKUP_VERSION,
            "module": module,
            "label": cfg["label"],
            "created_at": datetime.now(LOCAL_TZ).isoformat(),
            "created_by": created_by,
            "auto_generated": auto_generated,
            "include_sensitive": effective_sensitive,
            "start_date": start_date or "",
            "end_date": end_date or "",
            "cleanup_allowed": cfg["cleanup"],
            "table_counts": table_counts,
            "total_records": total_records,
            "files": file_inventory,
            "missing_files": missing_files,
        }

        destination = _available_path(_build_filename(module, start_date, end_date, auto_generated))
        fd, raw = tempfile.mkstemp(prefix=".module-backup-", suffix=".zip", dir=BACKUP_BASE)
        os.close(fd)
        temp_path = Path(raw)

        with zipfile.ZipFile(temp_path, "w", zipfile.ZIP_DEFLATED) as package:
            package.writestr(
                "manifest.json",
                json.dumps(manifest, ensure_ascii=False, indent=2, default=_json_default),
            )
            for t_name, rows in tables_data.items():
                package.writestr(
                    f"tables/{t_name}.json",
                    json.dumps(rows, ensure_ascii=False, default=_json_default),
                )
            for fpath, rel_posix, _ in files_to_pack:
                package.write(fpath, f"files/{rel_posix}")

        with zipfile.ZipFile(temp_path) as package:
            if package.testzip() is not None:
                raise RuntimeError("ZIP backup vừa tạo bị lỗi kiểm tra toàn vẹn")

        os.replace(temp_path, destination)
        temp_path = None

        if cleanup and cleanup_ids:
            if module == "todos":
                db.execute(text("DELETE FROM notifications WHERE todo_id = ANY(:ids)"), {"ids": cleanup_ids})
                db.execute(text("DELETE FROM attachments WHERE todo_id = ANY(:ids)"), {"ids": cleanup_ids})
                db.execute(text("DELETE FROM comments WHERE todo_id = ANY(:ids)"), {"ids": cleanup_ids})
                db.execute(text("DELETE FROM todo_subtasks WHERE todo_id = ANY(:ids)"), {"ids": cleanup_ids})
                db.execute(text("DELETE FROM todos WHERE id = ANY(:ids)"), {"ids": cleanup_ids})
            elif module == "bookings":
                db.execute(text("DELETE FROM bookings WHERE id = ANY(:ids)"), {"ids": cleanup_ids})
            elif module == "tickets":
                db.execute(text("DELETE FROM tickets WHERE id = ANY(:ids)"), {"ids": cleanup_ids})
            elif module == "approvals":
                db.execute(text("DELETE FROM approval_logs WHERE request_id = ANY(:ids)"), {"ids": cleanup_ids})
                db.execute(text("DELETE FROM approval_requests WHERE id = ANY(:ids)"), {"ids": cleanup_ids})
            elif module == "forum":
                db.execute(text("DELETE FROM forum_replies WHERE post_id = ANY(:ids)"), {"ids": cleanup_ids})
                db.execute(text("DELETE FROM forum_posts WHERE id = ANY(:ids)"), {"ids": cleanup_ids})
            elif module == "attendance":
                db.execute(text("DELETE FROM zalo_records WHERE id = ANY(:ids)"), {"ids": cleanup_ids})
                wa_ids = [int(r["id"]) for r in tables_data.get("wa_records") or []]
                if wa_ids:
                    db.execute(text("DELETE FROM wa_records WHERE id = ANY(:ids)"), {"ids": wa_ids})

            db.commit()
            database_committed = True

            # Xóa file vật lý mồ côi nếu module có file cleanup
            if module == "todos":
                for fpath, _, _ in files_to_pack:
                    still_used = db.query(Attachment.id).filter(Attachment.file_url.like(f"%/{fpath.name}")).first()
                    if not still_used:
                        try:
                            fpath.unlink(missing_ok=True)
                        except OSError as exc:
                            cleanup_warnings.append(f"Không xóa được {fpath.name}: {exc}")

        return {
            "filename": destination.name,
            "module": module,
            "label": cfg["label"],
            "record_count": total_records,
            "table_counts": table_counts,
            "size": destination.stat().st_size,
            "cleaned": cleanup,
            "include_sensitive": effective_sensitive,
            "file_count": len(file_inventory),
            "missing_file_count": len(missing_files),
            "cleanup_warnings": cleanup_warnings,
        }
    except Exception:
        db.rollback()
        if destination is not None and not database_committed:
            destination.unlink(missing_ok=True)
        raise
    finally:
        db.close()
        if temp_path is not None:
            temp_path.unlink(missing_ok=True)


# ─── Read / Verify / Inspect / List / Upload ─────────────────────────────

def _read_manifest(path: Path) -> dict[str, Any]:
    with zipfile.ZipFile(path) as package:
        data = json.loads(package.read("manifest.json").decode("utf-8"))
    if (
        data.get("format") != "goldenfarm-module-backup"
        or data.get("version") not in SUPPORTED_VERSIONS
    ):
        raise ValueError("Định dạng backup module không được hỗ trợ")
    mod = data.get("module")
    if mod != "full" and mod not in MODULE_DEFINITIONS:
        raise ValueError(f"Module trong backup không được hỗ trợ: {mod}")
    return data


def _verify_declared_files(path: Path, manifest: dict[str, Any]):
    with zipfile.ZipFile(path) as package:
        names = set(package.namelist())
        for item in manifest.get("files") or []:
            if item["path"] not in names:
                raise ValueError(f"ZIP thiếu file {item['path']}")
            digest, size = sha256(), 0
            with package.open(item["path"]) as source:
                for chunk in iter(lambda: source.read(1024 * 1024), b""):
                    size += len(chunk)
                    digest.update(chunk)
            if size != item["size"] or digest.hexdigest() != item["sha256"]:
                raise ValueError(f"Checksum không khớp: {item['path']}")


def list_backups() -> list[dict[str, Any]]:
    BACKUP_BASE.mkdir(parents=True, exist_ok=True)
    result = []
    for path in sorted(BACKUP_BASE.glob("*.zip"), key=lambda p: p.stat().st_mtime, reverse=True):
        try:
            data = _read_manifest(path)
            version = data.get("version", 1)
            if version == 1:
                rec_count = len(data.get("records") or [])
                table_counts = {data["module"]: rec_count}
            else:
                rec_count = int(data.get("total_records") or 0)
                table_counts = data.get("table_counts") or {}
            mod = data["module"]
            label = data.get("label") or (
                "Toàn hệ thống" if mod == "full" else MODULE_DEFINITIONS.get(mod, {}).get("label", mod)
            )
            result.append({
                "filename": path.name,
                "size": path.stat().st_size,
                "version": version,
                "module": mod,
                "label": label,
                "created_at": data.get("created_at"),
                "created_by": data.get("created_by") or "",
                "auto_generated": bool(data.get("auto_generated")),
                "include_sensitive": bool(data.get("include_sensitive")),
                "start_date": data.get("start_date") or "",
                "end_date": data.get("end_date") or "",
                "record_count": rec_count,
                "table_counts": table_counts,
                "file_count": len(data.get("files") or []),
                "missing_file_count": len(data.get("missing_files") or []),
            })
        except Exception as exc:
            result.append({"filename": path.name, "size": path.stat().st_size, "error": str(exc)})
    return result


def inspect_backup(filename: str) -> dict[str, Any]:
    """Xem chi tiết bên trong 1 gói backup ZIP trước khi khôi phục."""
    path = BACKUP_BASE / Path(filename).name
    if path.name != filename or not path.is_file():
        raise FileNotFoundError("Không tìm thấy backup")
    manifest = _read_manifest(path)
    _verify_declared_files(path, manifest)
    version = manifest.get("version", 1)
    files = manifest.get("files") or []
    return {
        "filename": filename,
        "size": path.stat().st_size,
        "version": version,
        "module": manifest["module"],
        "label": manifest.get("label") or manifest["module"],
        "created_at": manifest.get("created_at"),
        "created_by": manifest.get("created_by") or "",
        "auto_generated": bool(manifest.get("auto_generated")),
        "include_sensitive": bool(manifest.get("include_sensitive")),
        "start_date": manifest.get("start_date") or "",
        "end_date": manifest.get("end_date") or "",
        "table_counts": manifest.get("table_counts")
        if version == 2
        else {manifest["module"]: len(manifest.get("records") or [])},
        "total_records": manifest.get("total_records")
        if version == 2
        else len(manifest.get("records") or []),
        "file_count": len(files),
        "total_file_bytes": sum(int(f.get("size") or 0) for f in files),
        "sensitive_file_count": sum(1 for f in files if f.get("sensitive")),
        "missing_files": manifest.get("missing_files") or [],
        "integrity_ok": True,
    }


def upload_backup(source: BinaryIO) -> dict[str, Any]:
    BACKUP_BASE.mkdir(parents=True, exist_ok=True)
    fd, raw = tempfile.mkstemp(prefix=".module-upload-", suffix=".zip", dir=BACKUP_BASE)
    os.close(fd)
    temp = Path(raw)
    size = 0
    try:
        with temp.open("wb") as output:
            while chunk := source.read(1024 * 1024):
                size += len(chunk)
                if size > MAX_UPLOAD_SIZE:
                    raise ValueError(f"File vượt giới hạn {MAX_UPLOAD_SIZE // (1024 * 1024)} MB")
                output.write(chunk)
        with zipfile.ZipFile(temp) as package:
            if package.testzip() is not None:
                raise ValueError("File ZIP bị lỗi")
            if sum(item.file_size for item in package.infolist()) > MAX_UNCOMPRESSED_SIZE:
                raise ValueError("Dữ liệu giải nén vượt giới hạn an toàn")
            if any(item.filename.startswith("/") or ".." in Path(item.filename).parts for item in package.infolist()):
                raise ValueError("ZIP chứa đường dẫn không an toàn")
        manifest = _read_manifest(temp)
        _verify_declared_files(temp, manifest)
        mod = manifest["module"]
        fname = _build_filename(
            mod,
            manifest.get("start_date") or None,
            manifest.get("end_date") or None,
            auto_generated=bool(manifest.get("auto_generated")),
        )
        destination = _available_path(fname)
        os.replace(temp, destination)
        rec_count = (
            manifest.get("total_records", 0)
            if manifest.get("version") == 2
            else len(manifest.get("records") or [])
        )
        return {
            "filename": destination.name,
            "module": mod,
            "record_count": rec_count,
            "size": size,
        }
    except zipfile.BadZipFile as exc:
        raise ValueError("File tải lên không phải ZIP hợp lệ") from exc
    finally:
        temp.unlink(missing_ok=True)


# ─── Restore (v1 + v2) ───────────────────────────────────────────────────

def _sync_sequence_by_name(db, table_name: str):
    try:
        seq = db.execute(
            text("SELECT pg_get_serial_sequence(:t, 'id')"),
            {"t": f"public.{table_name}"},
        ).scalar()
        if seq:
            db.execute(
                text(
                    f'SELECT setval(:seq, COALESCE((SELECT MAX(id) FROM "{table_name}"), 1), '
                    f'(SELECT COUNT(*) > 0 FROM "{table_name}"))'
                ),
                {"seq": seq},
            )
    except Exception as exc:
        logger.debug("Skip sequence sync for %s: %s", table_name, exc)


def _restore_v1(db, path: Path, manifest: dict[str, Any]) -> dict[str, Any]:
    """Khôi phục gói backup v1 cũ (tương thích ngược)."""
    module = manifest["module"]
    if module not in V1_MODULES:
        raise ValueError(f"Module v1 không hợp lệ: {module}")
    copied: list[Path] = []
    restored = 0

    def _insert_if_missing(model, row: dict, key="id") -> bool:
        if db.query(model).filter(getattr(model, key) == row[key]).first():
            return False
        allowed = {column.key for column in inspect(model).mapper.column_attrs}
        db.add(model(**{name: value for name, value in row.items() if name in allowed}))
        return True

    try:
        related = manifest.get("related") or {}
        if module == "bookings":
            for row in related.get("resources") or []:
                _insert_if_missing(Resource, row)
            db.flush()
        model = V1_MODULES[module]["model"]
        for row in manifest.get("records") or []:
            restored += int(_insert_if_missing(model, row, "employee_code" if module == "employees" else "id"))
        db.flush()
        if module == "todos":
            for name, child_model in (
                ("subtasks", TodoSubtask),
                ("comments", Comment),
                ("attachments", Attachment),
                ("notifications", Notification),
            ):
                for row in related.get(name) or []:
                    _insert_if_missing(child_model, row)
            Path(UPLOAD_BASE).mkdir(parents=True, exist_ok=True)
            with zipfile.ZipFile(path) as package:
                for item in package.infolist():
                    if not item.filename.startswith("attachments/") or item.is_dir():
                        continue
                    target = Path(UPLOAD_BASE) / Path(item.filename).name
                    if target.exists():
                        continue
                    with package.open(item) as src, target.open("xb") as dst:
                        shutil.copyfileobj(src, dst, length=1024 * 1024)
                    copied.append(target)
        elif module == "employees":
            for row in related.get("users") or []:
                _insert_if_missing(User, row, "employee_code")
            for row in related.get("permissions") or []:
                exists = (
                    db.query(UserPermission)
                    .filter(
                        UserPermission.employee_code == row["employee_code"],
                        UserPermission.module == row["module"],
                    )
                    .first()
                )
                if not exists:
                    _insert_if_missing(UserPermission, row)
        touched = [model.__tablename__]
        if module == "todos":
            touched.extend(["todo_subtasks", "comments", "attachments", "notifications"])
        elif module == "bookings":
            touched.append("resources")
        elif module == "employees":
            touched.extend(["users", "user_permissions"])
        for t in touched:
            _sync_sequence_by_name(db, t)
        db.commit()
        total = len(manifest.get("records") or [])
        return {
            "filename": path.name,
            "module": module,
            "restored_records": restored,
            "skipped_records": total - restored,
            "restored_files": len(copied),
        }
    except Exception:
        db.rollback()
        for f in copied:
            f.unlink(missing_ok=True)
        raise


def _safe_target_file(target_rel: str) -> Path:
    """Chỉ cho phép giải nén vào uploads/ hoặc storage/ bên trong APP_ROOT."""
    clean = Path(target_rel)
    if clean.is_absolute() or ".." in clean.parts or not clean.parts:
        raise ValueError(f"Đường dẫn file không hợp lệ: {target_rel}")
    if clean.parts[0] not in ("uploads", "storage"):
        raise ValueError(f"Không cho phép ghi file ngoài uploads/ hoặc storage/: {target_rel}")
    resolved = (APP_ROOT / clean).resolve()
    if not str(resolved).startswith(str(APP_ROOT.resolve()) + os.sep):
        raise ValueError(f"Đường dẫn vượt phạm vi ứng dụng: {target_rel}")
    return resolved


def restore_backup(filename: str) -> dict[str, Any]:
    path = BACKUP_BASE / Path(filename).name
    if path.name != filename or not path.is_file():
        raise FileNotFoundError("Không tìm thấy backup")
    manifest = _read_manifest(path)
    _verify_declared_files(path, manifest)

    db = SessionLocal()
    try:
        if manifest.get("version") == 1:
            return _restore_v1(db, path, manifest)

        # Restore v2
        existing = _existing_tables(db)
        copied: list[Path] = []
        restored_total = 0
        skipped_total = 0
        per_table: dict[str, dict[str, int]] = {}

        try:
            with zipfile.ZipFile(path) as package:
                # 1. Restore từng bảng theo thứ tự FK-safe
                table_names = list((manifest.get("table_counts") or {}).keys())
                ordered = [t for t in TABLE_RESTORE_ORDER if t in table_names]
                ordered.extend([t for t in table_names if t not in ordered])

                for t_name in ordered:
                    if t_name not in existing:
                        logger.warning("Bỏ qua bảng không tồn tại trong DB hiện tại: %s", t_name)
                        continue
                    arc_name = f"tables/{t_name}.json"
                    if arc_name not in package.namelist():
                        continue
                    rows = json.loads(package.read(arc_name).decode("utf-8"))
                    if not rows:
                        per_table[t_name] = {"restored": 0, "skipped": 0}
                        continue

                    cols_info = _table_columns_info(db, t_name)
                    allowed_cols = {c["name"]: c for c in cols_info}
                    t_restored = 0
                    t_skipped = 0

                    for row in rows:
                        valid_keys = [k for k in row.keys() if k in allowed_cols]
                        if not valid_keys:
                            continue
                        col_sql = ", ".join(f'"{k}"' for k in valid_keys)
                        val_parts = []
                        params: dict[str, Any] = {}
                        for idx, k in enumerate(valid_keys):
                            p = f"p{idx}"
                            cinfo = allowed_cols[k]
                            val = row[k]
                            if cinfo["udt_name"] in ("json", "jsonb") and val is not None:
                                params[p] = json.dumps(val, ensure_ascii=False)
                                val_parts.append(f"CAST(:{p} AS {cinfo['udt_name']})")
                            else:
                                params[p] = val
                                val_parts.append(f":{p}")
                        stmt = text(
                            f'INSERT INTO "{t_name}" ({col_sql}) VALUES ({", ".join(val_parts)}) '
                            f"ON CONFLICT DO NOTHING"
                        )
                        res = db.execute(stmt, params)
                        if res.rowcount and res.rowcount > 0:
                            t_restored += 1
                        else:
                            t_skipped += 1

                    _sync_sequence_by_name(db, t_name)
                    per_table[t_name] = {"restored": t_restored, "skipped": t_skipped}
                    restored_total += t_restored
                    skipped_total += t_skipped

                # 2. Restore file vật lý (không ghi đè file đã tồn tại)
                for item in manifest.get("files") or []:
                    target_rel = item.get("target_rel")
                    arc_path = item.get("path")
                    if not target_rel or not arc_path:
                        continue
                    target = _safe_target_file(target_rel)
                    if target.exists():
                        continue
                    target.parent.mkdir(parents=True, exist_ok=True)
                    with package.open(arc_path) as src, target.open("xb") as dst:
                        shutil.copyfileobj(src, dst, length=1024 * 1024)
                    copied.append(target)

            db.commit()
            return {
                "filename": filename,
                "module": manifest["module"],
                "restored_records": restored_total,
                "skipped_records": skipped_total,
                "restored_files": len(copied),
                "per_table": per_table,
            }
        except Exception:
            db.rollback()
            for f in copied:
                f.unlink(missing_ok=True)
            raise
    finally:
        db.close()


def delete_backup(filename: str):
    path = BACKUP_BASE / Path(filename).name
    if path.name != filename or not path.is_file():
        raise FileNotFoundError("Không tìm thấy backup")
    path.unlink()


# ─── Auto-Backup Schedule & Retention ────────────────────────────────────

DEFAULT_SCHEDULE = {
    "enabled": False,
    "hour": 2,
    "minute": 0,
    "modules": ["full"],
    "include_sensitive": False,
    "retention_count": 7,
    "last_run_at": None,
    "last_status": None,
    "last_filename": None,
    "last_error": None,
}


def get_schedule_config() -> dict[str, Any]:
    BACKUP_BASE.mkdir(parents=True, exist_ok=True)
    if not SCHEDULE_FILE.is_file():
        return dict(DEFAULT_SCHEDULE)
    try:
        data = json.loads(SCHEDULE_FILE.read_text(encoding="utf-8"))
        merged = dict(DEFAULT_SCHEDULE)
        merged.update(data)
        return merged
    except Exception:
        return dict(DEFAULT_SCHEDULE)


def save_schedule_config(patch: dict[str, Any]) -> dict[str, Any]:
    current = get_schedule_config()
    if "enabled" in patch:
        current["enabled"] = bool(patch["enabled"])
    if "hour" in patch:
        h = int(patch["hour"])
        if not (0 <= h <= 23):
            raise ValueError("Giờ phải từ 0 đến 23")
        current["hour"] = h
    if "minute" in patch:
        m = int(patch["minute"])
        if not (0 <= m <= 59):
            raise ValueError("Phút phải từ 0 đến 59")
        current["minute"] = m
    if "retention_count" in patch:
        r = int(patch["retention_count"])
        if not (1 <= r <= 90):
            raise ValueError("Số bản lưu giữ (retention) phải từ 1 đến 90")
        current["retention_count"] = r
    if "include_sensitive" in patch:
        current["include_sensitive"] = bool(patch["include_sensitive"])
    if "modules" in patch:
        mods = patch["modules"] or ["full"]
        for mod in mods:
            _validate_module(mod)
        current["modules"] = list(dict.fromkeys(mods))
    BACKUP_BASE.mkdir(parents=True, exist_ok=True)
    SCHEDULE_FILE.write_text(json.dumps(current, ensure_ascii=False, indent=2), encoding="utf-8")
    return current


def _apply_retention(retention_count: int) -> list[str]:
    """Giữ tối đa `retention_count` file auto_*.zip mới nhất, xóa các bản cũ hơn."""
    BACKUP_BASE.mkdir(parents=True, exist_ok=True)
    auto_files = sorted(
        BACKUP_BASE.glob("auto_*.zip"),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    removed = []
    for old_path in auto_files[retention_count:]:
        try:
            old_path.unlink()
            removed.append(old_path.name)
        except OSError as exc:
            logger.warning("Không thể xóa bản backup cũ %s: %s", old_path.name, exc)
    return removed


def run_scheduled_backup_now(triggered_by: str = "scheduler") -> dict[str, Any]:
    cfg = get_schedule_config()
    results = []
    last_err = None
    last_file = None
    for mod in cfg.get("modules") or ["full"]:
        try:
            res = create_backup(
                module=mod,
                include_sensitive=bool(cfg.get("include_sensitive")),
                auto_generated=True,
                created_by=triggered_by,
            )
            results.append(res)
            if res.get("filename"):
                last_file = res["filename"]
        except Exception as exc:
            logger.exception("Auto-backup lỗi cho module %s: %s", mod, exc)
            last_err = str(exc)

    pruned = _apply_retention(int(cfg.get("retention_count") or 7))

    cfg["last_run_at"] = datetime.now(LOCAL_TZ).isoformat()
    cfg["last_status"] = "error" if last_err else "ok"
    cfg["last_filename"] = last_file
    cfg["last_error"] = last_err
    BACKUP_BASE.mkdir(parents=True, exist_ok=True)
    SCHEDULE_FILE.write_text(json.dumps(cfg, ensure_ascii=False, indent=2), encoding="utf-8")

    return {"results": results, "pruned": pruned, "schedule": cfg}


_scheduler_task: Optional[asyncio.Task] = None


async def _scheduler_loop():
    last_triggered_day: Optional[str] = None
    while True:
        try:
            await asyncio.sleep(30)
            cfg = get_schedule_config()
            if not cfg.get("enabled"):
                continue
            now = datetime.now(LOCAL_TZ)
            day_key = now.strftime("%Y-%m-%d")
            if last_triggered_day == day_key:
                continue
            # Kiểm tra đã chạy hôm nay chưa (phòng restart container)
            last_run = cfg.get("last_run_at") or ""
            if last_run.startswith(day_key):
                last_triggered_day = day_key
                continue
            if now.hour == int(cfg.get("hour", 2)) and now.minute >= int(cfg.get("minute", 0)):
                last_triggered_day = day_key
                logger.info("Bắt đầu chạy Auto-Backup định kỳ (%s)...", day_key)
                await asyncio.to_thread(run_scheduled_backup_now, "scheduler")
        except asyncio.CancelledError:
            break
        except Exception as exc:
            logger.exception("Lỗi vòng lặp Auto-Backup scheduler: %s", exc)


async def start_backup_scheduler():
    global _scheduler_task
    if _scheduler_task is None or _scheduler_task.done():
        _scheduler_task = asyncio.create_task(_scheduler_loop())
        logger.info("Backup scheduler started")


async def stop_backup_scheduler():
    global _scheduler_task
    if _scheduler_task is not None and not _scheduler_task.done():
        _scheduler_task.cancel()
        try:
            await _scheduler_task
        except asyncio.CancelledError:
            pass
    _scheduler_task = None
