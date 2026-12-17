# -*- coding: utf-8 -*-
"""Chỉ mục tài liệu cho Trợ lý AI — quản lý ngay trong module Tài liệu.

Nguyên tắc:
- Chỉ mục metadata + nội dung trích xuất có giới hạn cho mọi ổ Storage
  đang hoạt động; tìm kiếm chạy trên chỉ mục, không duyệt NAS mỗi câu hỏi.
- Đồng bộ tăng dần: so size/modified để giữ nội dung cũ, xoá mục biến mất
  sau lượt quét trọn vẹn; ổ mới tự vào hàng đợi; quét lại theo lịch 6 giờ.
- Phân quyền tuyệt đối lúc tìm: chỉ trả mục thuộc ổ/thư mục người hỏi
  được đọc theo storage_permissions hiện hành (admin/head bypass như
  module Tài liệu). Không lộ tên/đường dẫn/nội dung ngoài quyền.
"""
import hashlib
import io
import logging
import os
import re
import shutil
import subprocess
import threading
import time
import unicodedata
from datetime import datetime, timezone
from urllib.parse import urlencode

from fastapi import APIRouter, HTTPException, Query

from ..core.db import execute, execute_many, fetchall, fetchone
from . import documents as docs

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/documents/ai-index", tags=["documents-ai-index"])

MAX_ITEMS_PER_CONFIG = 80000
MAX_DEPTH = 14
CONTENT_EXTS = {"pdf", "docx", "xlsx", "txt", "csv", "md", "json", "xml", "log"}
CONTENT_MAX_FILE_BYTES = 25 * 1024 * 1024
CONTENT_MAX_FILES_PER_SYNC = 250
CONTENT_MAX_TOTAL_BYTES = 150 * 1024 * 1024
CONTENT_MAX_CHARS = 120000
CHUNK_SIZE = 780
CHUNK_OVERLAP = 110
MAX_CHUNKS_PER_FILE = 160
OCR_DPI = 180
OCR_MAX_PAGES = 60
STALE_AFTER_SECONDS = 6 * 3600

_queue = []
_queue_lock = threading.Lock()
_worker_started = False

# Đồng nghĩa nghiệp vụ (Hybrid RAG): cụm truy vấn -> token mở rộng ngữ nghĩa.
SYNONYMS = {
    "halal": ["halal"],
    "iso": ["iso", "22000", "9001"],
    "haccp": ["haccp", "an", "toan", "thuc", "pham"],
    "kiem nghiem": ["kiem", "nghiem", "test", "coa", "ket", "qua"],
    "chung nhan": ["chung", "nhan", "chung", "chi", "certificate", "giay", "phep"],
    "chung chi": ["chung", "chi", "chung", "nhan", "certificate"],
    "cong bo": ["cong", "bo", "tu", "tcb", "chat", "luong"],
    "quy trinh": ["quy", "trinh", "qt", "sop", "huong", "dan"],
    "quy dinh": ["quy", "dinh", "qd", "noi", "quy", "chinh", "sach"],
    "bieu mau": ["bieu", "mau", "bm", "form", "mau", "don"],
    "ho so": ["ho", "so", "hs"],
    "nhan su": ["nhan", "su", "ns", "hr", "tuyen", "dung"],
    "di tre": ["di", "tre", "muon", "som", "ky", "luat"],
    "di muon": ["di", "muon", "tre", "som", "ky", "luat"],
    "nghi phep": ["nghi", "phep", "phep", "nam", "nghi", "viec", "don"],
    "luong": ["luong", "thuong", "phu", "cap", "tang", "ca", "ot"],
    "hop dong": ["hop", "dong", "hdld", "thu", "viec"],
    "thanh toan": ["thanh", "toan", "tam", "ung", "de", "nghi", "hoa", "don"],
    "mua hang": ["mua", "hang", "nha", "cung", "cap", "bao", "gia", "po"],
    "cv ung vien": ["cv", "ung", "vien", "nhan", "su", "tuyen", "dung"],
    "cv": ["cv"],
    "ung vien": ["ung", "vien", "cv", "tuyen", "dung"],
    "tuyen dung": ["tuyen", "dung", "cv", "ung", "vien"],
}
GENERIC_TOKENS = {"chung", "nhan", "chi", "tai", "lieu", "file", "tim",
                  "xem", "cua", "cho", "thong", "tin", "ve", "cac"}


def strip_vi(text):
    text = (text or "").replace("đ", "d").replace("Đ", "D")
    return "".join(c for c in unicodedata.normalize("NFD", text)
                   if unicodedata.category(c) != "Mn").lower()


def tokens(text):
    return re.findall(r"[a-z0-9]+", strip_vi(text))


def ensure_tables():
    execute("""
        CREATE TABLE IF NOT EXISTS doc_ai_index_state (
            config_id INTEGER PRIMARY KEY,
            enabled BOOLEAN NOT NULL DEFAULT TRUE,
            status TEXT NOT NULL DEFAULT 'pending',
            last_started_at TIMESTAMP,
            last_finished_at TIMESTAMP,
            last_success_at TIMESTAMP,
            item_count INTEGER NOT NULL DEFAULT 0,
            file_count INTEGER NOT NULL DEFAULT 0,
            dir_count INTEGER NOT NULL DEFAULT 0,
            content_count INTEGER NOT NULL DEFAULT 0,
            folder_errors INTEGER NOT NULL DEFAULT 0,
            error TEXT NOT NULL DEFAULT '',
            updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        )""")
    execute("""
        CREATE TABLE IF NOT EXISTS doc_ai_index_items (
            id BIGSERIAL PRIMARY KEY,
            config_id INTEGER NOT NULL,
            item_key TEXT NOT NULL,
            name TEXT NOT NULL,
            path TEXT NOT NULL,
            parent_path TEXT NOT NULL DEFAULT '/',
            browse_path TEXT NOT NULL DEFAULT '/',
            parent_browse_path TEXT NOT NULL DEFAULT '/',
            external_id TEXT NOT NULL DEFAULT '',
            is_dir BOOLEAN NOT NULL DEFAULT FALSE,
            ext TEXT NOT NULL DEFAULT '',
            size BIGINT NOT NULL DEFAULT 0,
            modified_text TEXT NOT NULL DEFAULT '',
            search_text TEXT NOT NULL DEFAULT '',
            content_text TEXT NOT NULL DEFAULT '',
            content_done BOOLEAN NOT NULL DEFAULT FALSE,
            seen_run TEXT NOT NULL DEFAULT '',
            updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(config_id, item_key)
        )""")
    execute("CREATE INDEX IF NOT EXISTS idx_doc_ai_items_config "
            "ON doc_ai_index_items(config_id)")
    execute("CREATE INDEX IF NOT EXISTS idx_doc_ai_items_search "
            "ON doc_ai_index_items(config_id, is_dir)")
    # Bảng đoạn tài liệu (RAG Chunks) kèm vị trí trích dẫn (Trang / Sheet / Mục)
    # và chỉ mục Full-Text Search GIN của PostgreSQL.
    execute("""
        CREATE TABLE IF NOT EXISTS doc_ai_index_chunks (
            id BIGSERIAL PRIMARY KEY,
            config_id INTEGER NOT NULL,
            item_key TEXT NOT NULL,
            chunk_index INTEGER NOT NULL,
            locator TEXT NOT NULL DEFAULT '',
            content_raw TEXT NOT NULL DEFAULT '',
            content_norm TEXT NOT NULL DEFAULT '',
            tsv tsvector GENERATED ALWAYS AS (to_tsvector('simple', content_norm)) STORED,
            updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(config_id, item_key, chunk_index)
        )""")
    execute("CREATE INDEX IF NOT EXISTS idx_doc_ai_chunks_item "
            "ON doc_ai_index_chunks(config_id, item_key)")
    execute("CREATE INDEX IF NOT EXISTS idx_doc_ai_chunks_tsv "
            "ON doc_ai_index_chunks USING GIN(tsv)")
    execute("CREATE TABLE IF NOT EXISTS doc_ai_index_meta "
            "(key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '')")
    marker = fetchone("SELECT value FROM doc_ai_index_meta "
                      "WHERE key='xlsx_header_repeat_v3'")
    if not marker:
        # Bản cũ chỉ trích 10 sheet đầu của XLSX (thiếu Mayonnaise ở
        # sheet 11 của bảng giá cạnh tranh): bỏ chunk/nội dung Excel cũ
        # để backfill/sync trích lại đủ sheet. Chỉ chạy một lần.
        execute("""DELETE FROM doc_ai_index_chunks c
                   USING doc_ai_index_items i
                   WHERE i.config_id=c.config_id AND i.item_key=c.item_key
                     AND i.ext='xlsx'""")
        execute("UPDATE doc_ai_index_items SET content_done=FALSE, "
                "content_text='' WHERE ext='xlsx' AND content_done=TRUE")
        execute("INSERT INTO doc_ai_index_meta(key, value) "
                "VALUES ('xlsx_header_repeat_v3', '1') "
                "ON CONFLICT (key) DO NOTHING")
    # Ổ mới thêm tự có trạng thái pending để hàng đợi nhặt.
    execute("""
        INSERT INTO doc_ai_index_state (config_id)
        SELECT id FROM storage_config
        ON CONFLICT (config_id) DO NOTHING""")


# ------------------------------------------------------------------ crawl

def _entry_key(cfg, path, external_id):
    if cfg["type"] == "gdrive" and external_id:
        return f"gdrive:{external_id}"
    return "path:" + (path or "/").lower()


def _list_smb(cfg):
    """Duyệt SMB bằng 1 kết nối duy nhất. Yield (display_path, entries)."""
    from smb.SMBConnection import SMBConnection
    conn = SMBConnection(cfg["username"], cfg["password"], "goldenfarm",
                         cfg["host"], domain=cfg.get("domain", ""))
    if not conn.connect(cfg["host"], cfg["port"] or 445):
        raise RuntimeError("Không kết nối được SMB")
    share, _ = docs._smb_share_base(cfg)
    if not share:
        conn.close()
        raise RuntimeError("Thiếu Remote Path / Share")
    try:
        queue = [("/", 0)]
        while queue:
            display, depth = queue.pop(0)
            smb_path = docs._smb_path(cfg, display)[1]
            try:
                raw = conn.listPath(share, smb_path)
            except Exception as e:
                yield display, None, str(e)
                continue
            entries = []
            for f in raw:
                if f.filename in (".", "..") or docs._is_hidden_system_name(f.filename):
                    continue
                modified = ""
                try:
                    if getattr(f, "last_write_time", None):
                        modified = datetime.fromtimestamp(f.last_write_time).isoformat()
                except Exception:
                    pass
                entries.append({"name": f.filename, "is_dir": bool(f.isDirectory),
                                "size": int(f.file_size or 0), "modified": modified,
                                "id": ""})
            yield display, entries, ""
            if depth < MAX_DEPTH:
                for e in entries:
                    if e["is_dir"]:
                        queue.append(((display.rstrip("/") + "/" + e["name"]), depth + 1))
    finally:
        try:
            conn.close()
        except Exception:
            pass


def _list_ftp(cfg):
    import ftplib
    ftp = ftplib.FTP()
    ftp.connect(cfg["host"], cfg["port"] or 21, timeout=20)
    ftp.login(cfg["username"] or "anonymous", cfg["password"] or "")
    base = (cfg["remote_path"] or "/").rstrip("/")
    try:
        queue = [("/", 0)]
        while queue:
            display, depth = queue.pop(0)
            full = (base + display) if display != "/" else (base or "/")
            lines = []
            try:
                ftp.cwd(full)
                ftp.retrlines("LIST", lines.append)
            except Exception as e:
                yield display, None, str(e)
                continue
            entries = []
            for item in docs._parse_ftp_list(lines):
                if docs._is_hidden_system_name(item.get("name", "")):
                    continue
                entries.append({"name": item["name"], "is_dir": bool(item.get("is_dir")),
                                "size": int(item.get("size") or 0),
                                "modified": item.get("modified", ""), "id": ""})
            yield display, entries, ""
            if depth < MAX_DEPTH:
                for e in entries:
                    if e["is_dir"]:
                        queue.append(((display.rstrip("/") + "/" + e["name"]), depth + 1))
    finally:
        try:
            ftp.quit()
        except Exception:
            pass


def _list_gdrive(cfg):
    service = docs._gdrive_service(cfg)
    root = cfg["remote_path"] or "root"
    queue = [("/", root, 0)]  # display, folder_id, depth
    while queue:
        display, folder_id, depth = queue.pop(0)
        entries = []
        page_token = None
        try:
            is_drive = display == "/" and folder_id != "root" and docs._gdrive_is_drive_id(service, folder_id)
            for _ in range(5):
                kwargs = {
                    "fields": "nextPageToken, files(id,name,mimeType,size,modifiedTime)",
                    "pageSize": 1000, "orderBy": "folder,name",
                    "includeItemsFromAllDrives": True, "supportsAllDrives": True,
                }
                if page_token:
                    kwargs["pageToken"] = page_token
                if is_drive:
                    kwargs["corpora"] = "drive"
                    kwargs["driveId"] = folder_id
                    kwargs["q"] = "'root' in parents and trashed=false"
                else:
                    kwargs["q"] = f"'{folder_id}' in parents and trashed=false"
                result = service.files().list(**kwargs).execute()
                for f in result.get("files", []):
                    if docs._is_hidden_system_name(f["name"]):
                        continue
                    is_dir = f["mimeType"] == "application/vnd.google-apps.folder"
                    entries.append({"name": f["name"], "is_dir": is_dir,
                                    "size": int(f.get("size", 0) or 0),
                                    "modified": f.get("modifiedTime", ""),
                                    "id": f["id"]})
                page_token = result.get("nextPageToken")
                if not page_token:
                    break
        except Exception as e:
            yield display, None, str(e)
            continue
        yield display, entries, ""
        if depth < MAX_DEPTH:
            for e in entries:
                if e["is_dir"]:
                    queue.append(((display.rstrip("/") + "/" + e["name"]),
                                  e["id"], depth + 1))


def _clean_chunk_text(text):
    text = re.sub(r"\r\n?", "\n", text or "")
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def _split_into_chunks(text, locator="", size=CHUNK_SIZE, overlap=CHUNK_OVERLAP):
    """Cắt văn bản dài thành các đoạn 600-850 ký tự có gối đầu, giữ nguyên dấu tiếng Việt."""
    clean = _clean_chunk_text(text)
    if not clean:
        return []
    if len(clean) <= size:
        return [(locator, clean)]
    out = []
    start = 0
    n = len(clean)
    while start < n and len(out) < MAX_CHUNKS_PER_FILE:
        end = min(n, start + size)
        if end < n:
            # Ưu tiên ngắt tại xuống dòng hoặc dấu chấm/khoảng trắng
            cut = clean.rfind("\n", start + int(size * 0.55), end)
            if cut < 0:
                cut = clean.rfind(". ", start + int(size * 0.55), end)
                if cut > 0:
                    cut += 1
            if cut < 0:
                cut = clean.rfind(" ", start + int(size * 0.65), end)
            if cut > start:
                end = cut
        piece = clean[start:end].strip()
        if piece:
            out.append((locator, piece))
        if end >= n:
            break
        start = max(end - overlap, start + 1)
    return out


def _ocr_pdf_page(page):
    """OCR một trang PDF scan bằng Tesseract vie+eng; không có binary thì trả rỗng."""
    exe = shutil.which("tesseract")
    if not exe:
        return ""
    try:
        pix = page.get_pixmap(dpi=OCR_DPI, alpha=False)
        proc = subprocess.run(
            [exe, "stdin", "stdout", "-l", "vie+eng", "--psm", "6"],
            input=pix.tobytes("png"), stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL, timeout=60,
            env={**os.environ, "OMP_THREAD_LIMIT": "2"})
        return _clean_chunk_text(proc.stdout.decode("utf-8", "ignore"))
    except Exception as e:
        logger.warning("doc-index OCR failed: %s", type(e).__name__)
        return ""


def _extract_chunks(name, data):
    """Trích nội dung theo cấu trúc (Trang PDF / Sheet XLSX / Mục DOCX) để RAG trích dẫn chính xác.
    Trả (flat_text, chunks) với chunks = list[(locator, raw_text)].
    """
    ext = name.rsplit(".", 1)[-1].lower() if "." in name else ""
    chunks = []
    flat_parts = []
    total_chars = 0
    try:
        if ext in ("txt", "csv", "md", "json", "xml", "log"):
            raw = data.decode("utf-8", "ignore")[:CONTENT_MAX_CHARS]
            flat_parts.append(raw)
            for idx, (_, piece) in enumerate(_split_into_chunks(raw, ""), 1):
                chunks.append((f"Phần {idx}", piece))
        elif ext == "pdf":
            import fitz
            with fitz.open(stream=data, filetype="pdf") as doc:
                for page_no, page in enumerate(doc[:OCR_MAX_PAGES], 1):
                    ptxt = _clean_chunk_text(page.get_text())
                    if len(ptxt) < 40:
                        ptxt = _ocr_pdf_page(page) or ptxt
                    if not ptxt:
                        continue
                    flat_parts.append(ptxt)
                    total_chars += len(ptxt)
                    for loc, piece in _split_into_chunks(ptxt, f"Trang {page_no}"):
                        if len(chunks) < MAX_CHUNKS_PER_FILE:
                            chunks.append((loc, piece))
                    if total_chars >= CONTENT_MAX_CHARS or len(chunks) >= MAX_CHUNKS_PER_FILE:
                        break
        elif ext == "docx":
            import docx
            d = docx.Document(io.BytesIO(data))
            cur_heading = "Nội dung chính"
            buf = []
            def _flush():
                nonlocal total_chars
                if not buf:
                    return
                block = "\n".join(buf)
                buf.clear()
                flat_parts.append(block)
                total_chars += len(block)
                for loc, piece in _split_into_chunks(block, cur_heading):
                    if len(chunks) < MAX_CHUNKS_PER_FILE:
                        chunks.append((loc, piece))
            for p in d.paragraphs:
                t = (p.text or "").strip()
                if not t:
                    continue
                style_name = (getattr(p.style, "name", "") or "").lower()
                is_heading = ("heading" in style_name or "title" in style_name
                              or (len(t) <= 85 and re.match(r"^(chương|mục|điều|phần|\d+\.)\s+", t, re.I)))
                if is_heading and buf:
                    _flush()
                    cur_heading = f"Mục: {t[:60]}"
                    buf.append(t)
                elif is_heading:
                    cur_heading = f"Mục: {t[:60]}"
                    buf.append(t)
                else:
                    buf.append(t)
                    if sum(len(x) for x in buf) >= CHUNK_SIZE:
                        _flush()
                if total_chars >= CONTENT_MAX_CHARS or len(chunks) >= MAX_CHUNKS_PER_FILE:
                    break
            _flush()
            for t_idx, table in enumerate(d.tables[:15], 1):
                if total_chars >= CONTENT_MAX_CHARS or len(chunks) >= MAX_CHUNKS_PER_FILE:
                    break
                t_lines = []
                for row in table.rows[:120]:
                    vals = [c.text.strip() for c in row.cells if c.text.strip()]
                    if vals:
                        t_lines.append(" | ".join(vals))
                if t_lines:
                    t_block = "\n".join(t_lines)
                    flat_parts.append(t_block)
                    total_chars += len(t_block)
                    for loc, piece in _split_into_chunks(t_block, f"Bảng {t_idx}"):
                        if len(chunks) < MAX_CHUNKS_PER_FILE:
                            chunks.append((loc, piece))
        elif ext == "xlsx":
            import openpyxl
            wb = openpyxl.load_workbook(io.BytesIO(data), read_only=True,
                                        data_only=True)
            for ws in wb.worksheets[:60]:
                s_lines = []
                for row in ws.iter_rows(max_row=1000, values_only=True):
                    vals = [str(v).strip() for v in row if v is not None and str(v).strip()]
                    if vals:
                        s_lines.append(" | ".join(vals))
                    if sum(len(x) for x in s_lines) >= CONTENT_MAX_CHARS:
                        break
                if s_lines:
                    s_block = "\n".join(s_lines)
                    flat_parts.append(f"[{ws.title}]\n" + s_block)
                    total_chars += len(s_block)
                    header = next(
                        (ln for ln in s_lines[:8]
                         if "mega" in strip_vi(ln) and "coop" in strip_vi(ln)),
                        s_lines[0] if s_lines else "")
                    for loc, piece in _split_into_chunks(s_block, f"Sheet: {ws.title[:48]}"):
                        if header and header not in piece:
                            piece = header + "\n" + piece
                        if len(chunks) < MAX_CHUNKS_PER_FILE:
                            chunks.append((loc, piece))
                if total_chars >= CONTENT_MAX_CHARS or len(chunks) >= MAX_CHUNKS_PER_FILE:
                    break
            wb.close()
    except Exception as e:
        logger.warning("doc-index extract %s failed: %s", name, type(e).__name__)
    return "\n".join(flat_parts)[:CONTENT_MAX_CHARS], chunks[:MAX_CHUNKS_PER_FILE]


def _extract_text(name, data):
    flat, _ = _extract_chunks(name, data)
    return flat


def _save_item_chunks(config_id, item_key, chunks):
    """Lưu các đoạn RAG vào PostgreSQL cho 1 tài liệu."""
    execute(
        "DELETE FROM doc_ai_index_chunks WHERE config_id=:cid AND item_key=:key",
        {"cid": config_id, "key": item_key},
    )
    if not chunks:
        return
    rows = [{
        "config_id": config_id,
        "item_key": item_key,
        "chunk_index": idx,
        "locator": (loc or "")[:80],
        "content_raw": (raw or "")[:2000],
        "content_norm": re.sub(
            r"(\d+)\s+(kg|ml|gr|g|l)\b", r"\1\2 \1 \2",
            strip_vi(raw or ""))[:2000],
    } for idx, (loc, raw) in enumerate(chunks)]
    execute_many("""
        INSERT INTO doc_ai_index_chunks
          (config_id, item_key, chunk_index, locator, content_raw, content_norm, updated_at)
        VALUES (:config_id, :item_key, :chunk_index, :locator, :content_raw, :content_norm, CURRENT_TIMESTAMP)
        ON CONFLICT (config_id, item_key, chunk_index) DO UPDATE SET
          locator=EXCLUDED.locator,
          content_raw=EXCLUDED.content_raw,
          content_norm=EXCLUDED.content_norm,
          updated_at=CURRENT_TIMESTAMP
    """, rows)


def sync_config(config_id):
    ensure_tables()
    cfg = fetchone("SELECT * FROM storage_config WHERE id=:id", {"id": config_id})
    if not cfg:
        return {"ok": False, "error": "config not found"}
    state = fetchone("SELECT * FROM doc_ai_index_state WHERE config_id=:id",
                     {"id": config_id})
    if state and not state.get("enabled", True):
        return {"ok": False, "error": "disabled"}
    run_id = hashlib.sha1(f"{config_id}-{time.time()}".encode()).hexdigest()[:16]
    execute("""UPDATE doc_ai_index_state SET status='syncing', error='',
               last_started_at=CURRENT_TIMESTAMP, updated_at=CURRENT_TIMESTAMP
               WHERE config_id=:id""", {"id": config_id})
    old = {r["item_key"]: r for r in fetchall(
        "SELECT item_key,size,modified_text,content_text,content_done "
        "FROM doc_ai_index_items WHERE config_id=:id", {"id": config_id})}
    existing_chunk_keys = {r["item_key"] for r in fetchall(
        "SELECT DISTINCT item_key FROM doc_ai_index_chunks WHERE config_id=:id",
        {"id": config_id})}
    rows, extract_queue = [], []
    folder_errors = 0
    first_error = ""
    try:
        if cfg["type"] == "smb":
            listing = _list_smb(cfg)
        elif cfg["type"] == "ftp":
            listing = _list_ftp(cfg)
        elif cfg["type"] == "gdrive":
            listing = _list_gdrive(cfg)
        else:
            raise RuntimeError(f"Loại storage chưa hỗ trợ: {cfg['type']}")
        # GDrive cần parent browse id theo display path.
        browse_by_display = {"/": (cfg["remote_path"] or "root")
                             if cfg["type"] == "gdrive" else "/"}
        for display, entries, err in listing:
            if entries is None:
                folder_errors += 1
                first_error = first_error or err[:300]
                continue
            parent_browse = browse_by_display.get(display, display)
            for e in entries:
                if len(rows) >= MAX_ITEMS_PER_CONFIG:
                    break
                path = display.rstrip("/") + "/" + e["name"]
                browse = e["id"] if cfg["type"] == "gdrive" else path
                if e["is_dir"]:
                    browse_by_display[path] = browse
                key = _entry_key(cfg, path, e.get("id", ""))
                ext = (e["name"].rsplit(".", 1)[-1].lower()
                       if "." in e["name"] and not e["is_dir"] else "")
                prev = old.get(key)
                unchanged = bool(prev and int(prev["size"] or 0) == int(e["size"] or 0)
                                 and (prev["modified_text"] or "") == (e["modified"] or ""))
                content = prev["content_text"] if (prev and unchanged) else ""
                content_done = bool(prev and unchanged and prev["content_done"])
                row = {
                    "config_id": config_id, "item_key": key, "name": e["name"],
                    "path": path, "parent_path": display,
                    "browse_path": browse, "parent_browse_path": parent_browse,
                    "external_id": e.get("id", ""), "is_dir": bool(e["is_dir"]),
                    "ext": ext, "size": int(e["size"] or 0),
                    "modified_text": e["modified"] or "",
                    "search_text": strip_vi(f"{cfg['name']} {path} {e['name']} {ext}"),
                    "content_text": strip_vi(content)[:CONTENT_MAX_CHARS],
                    "content_done": content_done, "seen_run": run_id,
                }
                rows.append(row)
                if (not e["is_dir"] and ext in CONTENT_EXTS
                        and 0 < row["size"] <= CONTENT_MAX_FILE_BYTES
                        and (not content_done or key not in existing_chunk_keys)):
                    extract_queue.append(row)
            if len(rows) >= MAX_ITEMS_PER_CONFIG:
                break
    except Exception as e:
        execute("""UPDATE doc_ai_index_state SET status='error', error=:err,
                   last_finished_at=CURRENT_TIMESTAMP,
                   updated_at=CURRENT_TIMESTAMP WHERE config_id=:id""",
                {"id": config_id, "err": str(e)[:500]})
        logger.warning("doc-index sync config=%s failed: %s", config_id, e)
        return {"ok": False, "error": str(e)}

    # Trích nội dung có giới hạn: file mới nhất/nhỏ trước.
    extract_queue.sort(key=lambda r: (r["modified_text"], -r["size"]), reverse=True)
    total_bytes = 0
    extracted = 0
    for row in extract_queue:
        if extracted >= CONTENT_MAX_FILES_PER_SYNC:
            break
        if total_bytes + row["size"] > CONTENT_MAX_TOTAL_BYTES:
            continue
        try:
            data = docs._get_file_bytes(cfg, row["path"], row["external_id"])
            flat_text, chunks = _extract_chunks(row["name"], data)
            row["content_text"] = strip_vi(flat_text)[:CONTENT_MAX_CHARS]
            row["content_done"] = True
            _save_item_chunks(config_id, row["item_key"], chunks)
            extracted += 1
            total_bytes += row["size"]
        except Exception:
            row["content_done"] = False

    for i in range(0, len(rows), 500):
        execute_many("""
            INSERT INTO doc_ai_index_items
              (config_id,item_key,name,path,parent_path,browse_path,
               parent_browse_path,external_id,is_dir,ext,size,modified_text,
               search_text,content_text,content_done,seen_run,updated_at)
            VALUES (:config_id,:item_key,:name,:path,:parent_path,:browse_path,
               :parent_browse_path,:external_id,:is_dir,:ext,:size,:modified_text,
               :search_text,:content_text,:content_done,:seen_run,CURRENT_TIMESTAMP)
            ON CONFLICT (config_id,item_key) DO UPDATE SET
              name=EXCLUDED.name, path=EXCLUDED.path,
              parent_path=EXCLUDED.parent_path, browse_path=EXCLUDED.browse_path,
              parent_browse_path=EXCLUDED.parent_browse_path,
              external_id=EXCLUDED.external_id, is_dir=EXCLUDED.is_dir,
              ext=EXCLUDED.ext, size=EXCLUDED.size,
              modified_text=EXCLUDED.modified_text,
              search_text=EXCLUDED.search_text,
              content_text=EXCLUDED.content_text,
              content_done=EXCLUDED.content_done, seen_run=EXCLUDED.seen_run,
              updated_at=CURRENT_TIMESTAMP
        """, rows[i:i + 500])
    if folder_errors == 0:
        # Quét trọn vẹn mới xoá mục đã biến mất/đổi tên.
        execute("DELETE FROM doc_ai_index_items WHERE config_id=:id AND seen_run<>:run",
                {"id": config_id, "run": run_id})
        execute("""
            DELETE FROM doc_ai_index_chunks c
            WHERE c.config_id=:id
              AND NOT EXISTS (
                SELECT 1 FROM doc_ai_index_items i
                WHERE i.config_id=c.config_id AND i.item_key=c.item_key
              )
        """, {"id": config_id})
    file_count = sum(1 for r in rows if not r["is_dir"])
    dir_count = len(rows) - file_count
    content_count = sum(1 for r in rows if r["content_done"])
    execute("""UPDATE doc_ai_index_state SET
               status=:status, error=:err, item_count=:items,
               file_count=:files, dir_count=:dirs, content_count=:content,
               folder_errors=:ferr, last_finished_at=CURRENT_TIMESTAMP,
               last_success_at=CURRENT_TIMESTAMP,
               updated_at=CURRENT_TIMESTAMP WHERE config_id=:id""",
            {"id": config_id,
             "status": "ready" if folder_errors == 0 else "partial",
             "err": first_error, "items": len(rows), "files": file_count,
             "dirs": dir_count, "content": content_count, "ferr": folder_errors})
    logger.info("doc-index config=%s items=%s files=%s dirs=%s content=%s errors=%s",
                config_id, len(rows), file_count, dir_count, content_count,
                folder_errors)
    return {"ok": True, "items": len(rows), "files": file_count,
            "dirs": dir_count, "content": content_count,
            "folder_errors": folder_errors}


def queue_sync(config_id=None):
    ensure_tables()
    if config_id:
        ids = [int(config_id)]
    else:
        ids = [r["id"] for r in fetchall(
            """SELECT sc.id FROM storage_config sc
               JOIN doc_ai_index_state st ON st.config_id=sc.id
               WHERE sc.is_active=TRUE AND st.enabled=TRUE
               ORDER BY CASE WHEN sc.type='gdrive' THEN 1 ELSE 0 END, sc.id""")]
    with _queue_lock:
        for cid in ids:
            st = fetchone("SELECT status FROM doc_ai_index_state WHERE config_id=:id",
                          {"id": cid})
            if cid not in _queue and (st or {}).get("status") != "syncing":
                _queue.append(cid)
                execute("""UPDATE doc_ai_index_state SET status='queued',
                           updated_at=CURRENT_TIMESTAMP
                           WHERE config_id=:id AND status<>'syncing'""",
                        {"id": cid})
    _ensure_worker()
    return ids


def _worker_loop():
    while True:
        with _queue_lock:
            cid = _queue.pop(0) if _queue else None
        if cid is None:
            time.sleep(5)
            continue
        try:
            sync_config(cid)
        except Exception as e:
            logger.warning("doc-index worker config=%s: %s", cid, e)


def _ensure_worker():
    global _worker_started
    with _queue_lock:
        if _worker_started:
            return
        _worker_started = True
    for i in range(3):
        threading.Thread(target=_worker_loop, daemon=True,
                         name=f"doc-ai-index-{i}").start()


def _scheduler_loop():
    while True:
        try:
            ensure_tables()
            stale = fetchall("""
                SELECT sc.id FROM storage_config sc
                JOIN doc_ai_index_state st ON st.config_id=sc.id
                WHERE sc.is_active=TRUE AND st.enabled=TRUE
                  AND st.status<>'syncing'
                  AND (st.last_success_at IS NULL
                       OR st.last_success_at < CURRENT_TIMESTAMP
                          - (:secs || ' seconds')::interval)
                ORDER BY sc.id""", {"secs": str(STALE_AFTER_SECONDS)})
            for r in stale:
                queue_sync(r["id"])
        except Exception as e:
            logger.warning("doc-index scheduler: %s", e)
        time.sleep(1800)


def start_index_runtime():
    ensure_tables()
    # Lượt quét dở dang của tiến trình cũ không còn chạy sau restart.
    execute("UPDATE doc_ai_index_state SET status='pending' WHERE status IN ('syncing','queued')")
    _ensure_worker()
    threading.Thread(target=_scheduler_loop, daemon=True,
                     name="doc-ai-index-scheduler").start()


# ------------------------------------------------------------------ search

def _expand_query(toks):
    phrase = " ".join(toks)
    expanded = list(toks)
    for tok in toks:
        m = re.fullmatch(r"(\d+)(kg|ml|gr|g|l)", tok)
        if m:
            expanded.extend([m.group(1), m.group(2)])
    for key, syns in SYNONYMS.items():
        if key in phrase:
            expanded.extend(syns)
    distinctive = [t for t in dict.fromkeys(expanded)
                   if t not in GENERIC_TOKENS and len(t) > 1]
    return list(dict.fromkeys(expanded)), distinctive



def _fmt_vn_date(value):
    """Hiển thị dd/mm/yyyy (có giờ: dd/mm/yyyy HH:mm); DB giữ ISO."""
    text = str(value or "").strip()
    m = re.match(r"(20\d{2})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})", text)
    if m:
        return (f"{m.group(3)}/{m.group(2)}/{m.group(1)} "
                f"{m.group(4)}:{m.group(5)}")
    m = re.match(r"(20\d{2})-(\d{2})-(\d{2})", text)
    if m:
        return f"{m.group(3)}/{m.group(2)}/{m.group(1)}"
    return text[:10]


def _score_chunk_rows(chunks, distinctive, phrase):
    """Chấm điểm từng đoạn RAG theo từ khóa + cụm từ; trả tối đa 3 đoạn khớp nhất."""
    ranked = []
    for ch in chunks:
        norm = ch.get("content_norm") or strip_vi(ch.get("content_raw") or "")
        loc_norm = strip_vi(ch.get("locator") or "")
        hits = [t for t in distinctive
                if re.search(rf"(?<![a-z0-9]){re.escape(t)}(?![a-z0-9])", norm)]
        loc_hits = [t for t in distinctive
                    if re.search(rf"(?<![a-z0-9]){re.escape(t)}(?![a-z0-9])",
                                 loc_norm)]
        score = (float(ch.get("rank") or 0) * 20.0 + len(hits) * 8.0
                 + len(hits) * len(hits) * 4.0 + len(loc_hits) * 16.0)
        if phrase and phrase in norm:
            score += 18.0
        if phrase and phrase in loc_norm:
            score += 24.0
        ranked.append((score, ch))
    ranked.sort(key=lambda x: x[0], reverse=True)
    return [c for _, c in ranked[:3]]


def _get_or_backfill_chunks(cfg, row, distinctive, phrase, preloaded_chunks=None):
    """Lấy các đoạn trích dẫn (Trang/Sheet/Mục) cho 1 tài liệu; nếu chưa có chunk trong DB
    thì tự trích nhanh on-demand (tối đa 5MB) và lưu lại vào doc_ai_index_chunks."""
    if row.get("is_dir"):
        return []
    if preloaded_chunks:
        return _score_chunk_rows(preloaded_chunks, distinctive, phrase)
    stored = fetchall(
        "SELECT locator, content_raw, content_norm FROM doc_ai_index_chunks "
        "WHERE config_id=:cid AND item_key=:key ORDER BY chunk_index ASC LIMIT 80",
        {"cid": row["config_id"], "key": row["item_key"]},
    )
    if stored:
        return _score_chunk_rows(stored, distinctive, phrase)
    ext = (row.get("ext") or "").lower()
    size = int(row.get("size") or 0)
    if ext in CONTENT_EXTS and 0 < size <= CONTENT_MAX_FILE_BYTES:
        try:
            # list_configs() trả bản công khai đã lược host/credential để không lộ ra API;
            # backfill phải nạp cấu hình đầy đủ phía server mới đọc được SMB/FTP/Drive.
            full_cfg = fetchone("SELECT * FROM storage_config WHERE id=:id",
                                {"id": row["config_id"]}) or cfg
            data = docs._get_file_bytes(full_cfg, row["path"], row.get("external_id") or "")
            flat_text, chunks = _extract_chunks(row["name"], data)
            if chunks:
                _save_item_chunks(row["config_id"], row["item_key"], chunks)
                if flat_text and not row.get("content_done"):
                    execute(
                        "UPDATE doc_ai_index_items SET content_text=:ct, content_done=TRUE "
                        "WHERE config_id=:cid AND item_key=:key",
                        {"ct": strip_vi(flat_text)[:CONTENT_MAX_CHARS],
                         "cid": row["config_id"], "key": row["item_key"]},
                    )
                wrapped = [{"locator": loc, "content_raw": raw, "content_norm": strip_vi(raw)}
                           for loc, raw in chunks]
                return _score_chunk_rows(wrapped, distinctive, phrase)
        except Exception as e:
            logger.warning("doc-index backfill failed config=%s ext=%s: %s",
                           row.get("config_id"), ext, type(e).__name__)
    return []


def search_documents(user, toks, limit=6):
    """Trả (cards, searched_labels, index_ready). Lọc quyền tuyệt đối."""
    if not toks:
        return [], [], True
    try:
        ensure_tables()
    except Exception:
        return [], [], False
    # Ổ người hỏi được thấy (mine + chia sẻ), đúng logic module Tài liệu.
    configs_by_id = {}
    try:
        for scope in ("mine", ""):
            listed = docs.list_configs(user_code=user.get("user_code", ""),
                                       user_role=user.get("user_role", "user"),
                                       scope=scope)
            for cfg in (listed.get("data", []) if isinstance(listed, dict) else []):
                if not cfg.get("is_active", True):
                    continue
                item = dict(cfg)
                item["_scope"] = scope
                if cfg["id"] not in configs_by_id or scope == "mine":
                    configs_by_id[cfg["id"]] = item
    except Exception:
        return [], [], False
    if not configs_by_id:
        return [], [], True
    states = {r["config_id"]: r for r in fetchall(
        "SELECT * FROM doc_ai_index_state WHERE config_id = ANY(:ids)",
        {"ids": list(configs_by_id)})}
    enabled_ids = [cid for cid in configs_by_id
                   if (states.get(cid) or {}).get("enabled", True)]
    ready = all((states.get(cid) or {}).get("status") in ("ready", "partial")
                for cid in enabled_ids) if enabled_ids else True
    if not ready:
        for cid in enabled_ids:
            if (states.get(cid) or {}).get("status") not in (
                    "ready", "partial", "syncing", "queued"):
                queue_sync(cid)
    if not enabled_ids:
        return [], [], ready
    expanded, distinctive = _expand_query(toks)
    if not distinctive:
        distinctive = expanded
    phrase = " ".join(toks)

    # 1. Truy vấn Full-Text Search (PostgreSQL GIN tsvector) trên bảng đoạn tài liệu (RAG Chunks)
    chunks_by_item = {}
    clean_ts_tokens = [re.sub(r"[^a-z0-9]", "", t) for t in distinctive[:10]]
    clean_ts_tokens = [t for t in dict.fromkeys(clean_ts_tokens) if len(t) > 1]
    if clean_ts_tokens:
        ts_query = " | ".join(f"{t}:*" for t in clean_ts_tokens)
        try:
            chunk_rows = fetchall("""
                SELECT config_id, item_key, chunk_index, locator, content_raw, content_norm,
                       ts_rank_cd(tsv, to_tsquery('simple', :tsq)) AS rank
                FROM doc_ai_index_chunks
                WHERE config_id = ANY(:ids)
                  AND tsv @@ to_tsquery('simple', :tsq)
                ORDER BY rank DESC
                LIMIT 240
            """, {"ids": enabled_ids, "tsq": ts_query})
            for cr in chunk_rows:
                chunks_by_item.setdefault((cr["config_id"], cr["item_key"]), []).append(cr)
        except Exception as e:
            logger.warning("doc-index chunk FTS failed: %s", e)

    # 1b. Token hiếm (mayonnaise/kewpie/210g...) truy thẳng vào chunk để
    # file đúng không bị LIMIT của FTS OR đẩy ra khi kho chunk lớn dần.
    rare_tokens = [t for t in distinctive
                   if len(t) >= 4 and t not in (
                       "coop", "lotte", "aeon", "mega", "xlsx", "docx",
                       "gia", "canh", "tranh")][:4]
    if rare_tokens:
        try:
            rconds = " OR ".join(
                f"content_norm LIKE :r{i}" for i in range(len(rare_tokens)))
            rparams = {"ids": enabled_ids}
            for i, tok in enumerate(rare_tokens):
                rparams[f"r{i}"] = f"%{tok}%"
            for cr in fetchall(f"""
                SELECT config_id, item_key, chunk_index, locator,
                       content_raw, content_norm, 0 AS rank
                FROM doc_ai_index_chunks
                WHERE config_id = ANY(:ids) AND ({rconds})
                LIMIT 240
            """, rparams):
                key = (cr["config_id"], cr["item_key"])
                known_idx = {c.get("chunk_index")
                             for c in chunks_by_item.get(key, [])}
                if cr["chunk_index"] not in known_idx:
                    chunks_by_item.setdefault(key, []).append(cr)
        except Exception as e:
            logger.warning("doc-index rare-token chunk search failed: %s", e)

    # 2. Truy vấn metadata + content trên doc_ai_index_items
    conds, params = [], {"ids": enabled_ids}
    for i, tok in enumerate(distinctive[:8]):
        conds.append(f"(search_text LIKE :t{i} OR content_text LIKE :t{i})")
        params[f"t{i}"] = f"%{tok}%"
    rows = fetchall(f"""
        SELECT * FROM doc_ai_index_items
        WHERE config_id = ANY(:ids) AND ({' OR '.join(conds)})
        LIMIT 1200""", params)

    # Tên file/token dài (gfhangcanhtranh, 20260707...) truy nhắm thẳng
    # vào metadata để file đúng không bị LIMIT 1200 của truy vấn OR nuốt.
    long_tokens = [t for t in distinctive if len(t) >= 6][:4]
    if long_tokens:
        lconds = " OR ".join(f"search_text LIKE :l{i}"
                              for i in range(len(long_tokens)))
        lparams = {"ids": enabled_ids}
        for i, tok in enumerate(long_tokens):
            lparams[f"l{i}"] = f"%{tok}%"
        known = {(r["config_id"], r["item_key"]) for r in rows}
        for r in fetchall(f"""
            SELECT * FROM doc_ai_index_items
            WHERE config_id = ANY(:ids) AND ({lconds})
            ORDER BY modified_text DESC LIMIT 200
        """, lparams):
            if (r["config_id"], r["item_key"]) not in known:
                rows.append(r)
                known.add((r["config_id"], r["item_key"]))

    targeted_phrases = []
    if "noi quy" in phrase:
        targeted_phrases += ["noi quy lao dong", "noi quy"]
    if "halal" in phrase:
        targeted_phrases += ["chung nhan halal", "halal statement", "halal"]
    if "di tre" in phrase or "di muon" in phrase:
        targeted_phrases += ["noi quy lao dong", "ky luat lao dong"]
    for tp in dict.fromkeys(targeted_phrases):
        extra = fetchall("""
            SELECT * FROM doc_ai_index_items
            WHERE config_id = ANY(:ids) AND search_text LIKE :tp
            ORDER BY is_dir ASC, size ASC LIMIT 80
        """, {"ids": enabled_ids, "tp": f"%{tp}%"})
        known = {(r["config_id"], r["item_key"]) for r in rows}
        rows.extend(r for r in extra
                    if (r["config_id"], r["item_key"]) not in known)

    seen_item_keys = {(r["config_id"], r["item_key"]) for r in rows}
    missing_pairs = [k for k in chunks_by_item if k not in seen_item_keys]
    if missing_pairs:
        miss_keys = [k[1] for k in missing_pairs[:120]]
        extra_rows = fetchall(
            "SELECT * FROM doc_ai_index_items WHERE config_id = ANY(:ids) AND item_key = ANY(:keys)",
            {"ids": enabled_ids, "keys": miss_keys},
        )
        for er in extra_rows:
            if (er["config_id"], er["item_key"]) not in seen_item_keys:
                rows.append(er)
                seen_item_keys.add((er["config_id"], er["item_key"]))

    perm_cache = {}
    scored = []
    for row in rows:
        cfg = configs_by_id[row["config_id"]]
        if row["config_id"] not in perm_cache:
            try:
                perm_cache[row["config_id"]] = docs._load_user_storage_perms(
                    row["config_id"], user.get("user_code", ""),
                    user.get("user_role", "user"),
                    force_check=(cfg.get("_scope") == "mine"))
            except Exception:
                perm_cache[row["config_id"]] = {"bypass": False, "rules": []}
        perm_ctx = perm_cache[row["config_id"]]
        check_path = row["browse_path"] if row["is_dir"] else row["parent_browse_path"]
        if not docs._eval_folder_perm(perm_ctx, check_path, mode="read"):
            if not (check_path in ("/", "")
                    and (perm_ctx.get("has_any_read") or perm_ctx.get("no_rules"))):
                continue
        name_s = strip_vi(row["name"])
        path_s = strip_vi(row["path"])
        content_s = row["content_text"] or ""
        name_toks = set(tokens(row["name"]))
        path_toks = set(tokens(row["path"]))
        hits_name = [t for t in distinctive if t in name_toks]
        hits_path = [t for t in distinctive if t in path_toks]
        hits_content = [t for t in distinctive
                        if re.search(rf"(?<![a-z0-9]){re.escape(t)}(?![a-z0-9])",
                                     content_s)]
        item_chunks = chunks_by_item.get((row["config_id"], row["item_key"])) or []
        if not (hits_name or hits_path or hits_content or item_chunks):
            continue
        chunk_bonus = 0.0
        if item_chunks:
            best_rank = max(float(c.get("rank") or 0) for c in item_chunks)
            best_coverage = 0
            best_loc_hits = 0
            for c in item_chunks:
                cnorm = c.get("content_norm") or ""
                loc_norm = strip_vi(c.get("locator") or "")
                cov = sum(1 for t in distinctive
                          if re.search(rf"(?<![a-z0-9]){re.escape(t)}(?![a-z0-9])",
                                       cnorm))
                loc_hits = sum(1 for t in distinctive
                               if re.search(
                                   rf"(?<![a-z0-9]){re.escape(t)}(?![a-z0-9])",
                                   loc_norm))
                best_coverage = max(best_coverage, cov + loc_hits)
                best_loc_hits = max(best_loc_hits, loc_hits)
            chunk_bonus = (min(28.0, 6.0 + best_rank * 22.0
                               + len(item_chunks) * 2.0)
                           + best_coverage * 14.0 + best_loc_hits * 16.0)
            if distinctive and best_coverage >= len(distinctive):
                chunk_bonus += 40.0
        score = (len(hits_name) * 12 + len(hits_path) * 6
                 + len(hits_content) * 2 + chunk_bonus)
        if phrase and phrase in name_s:
            score += 30
        if phrase and phrase in path_s:
            score += 18
        if row["is_dir"] and hits_name:
            score += 8
        # Ưu tiên văn bản quy định/chứng nhận thật cho câu hỏi nội dung,
        # hạ biểu mẫu/phiếu tăng ca không trả lời được quy định.
        if "noi quy" in phrase and "noi quy" in name_s:
            score += 90
        if ("di tre" in phrase or "di muon" in phrase):
            if "di muon" in content_s or "di tre" in content_s:
                score += 70
            if "noi quy lao dong" in name_s:
                score += 70
            if any(x in name_s for x in ("ngoai gio", "bieu mau", "phieu de nghi")):
                score -= 45
        if "halal" in phrase:
            if "halal" in name_s:
                score += 55
            if "chung nhan halal" in path_s or "halal statement" in name_s:
                score += 45
            if row["is_dir"]:
                score -= 12
        # Token dài khớp tên file (mã/ngày trong tên) là tín hiệu rất mạnh.
        for t in distinctive:
            if len(t) >= 6 and t in name_s:
                score += 80
        # Bảng giá cạnh tranh: ưu tiên file mới nhất ngoài thư mục Old,
        # hạ file email/không liên quan khi hỏi giá theo kênh bán.
        price_query = any(t in distinctive for t in (
            "mayonnaise", "kewpie", "mut", "coop", "lotte", "aeon",
            "mega", "hangcanhtranh"))
        if price_query:
            if "hangcanhtranh" in name_s:
                score += 60
                date_m = re.search(r"(20\d{2})-(\d{2})-(\d{2})",
                                   row.get("modified_text") or "")
                if date_m:
                    score += ((int(date_m.group(1)) - 2024) * 12
                              + int(date_m.group(2))) * 4
                if "/old/" in path_s:
                    score -= 70
                if "doi chieu" in path_s or "file trong" in name_s:
                    score -= 50
            if "email" in name_s:
                score -= 80
        # Câu hỏi có token đặc trưng (halal/iso...) bắt buộc khớp token đó.
        strong = [t for t in distinctive if t in ("halal", "iso")]
        chunk_norm = " ".join(c.get("content_norm") or "" for c in item_chunks)
        if strong and not any(t in hits_name or t in hits_path
                              or re.search(rf"(?<![a-z0-9]){t}(?![a-z0-9])", chunk_norm)
                              for t in strong):
            continue
        # CV ứng viên: nhận file CV thật hoặc biểu mẫu/thư mục ứng viên,
        # tuyển dụng, Nhân sự; không nhận token cv nằm trong mã khác.
        if "cv" in toks and not (
                "cv" in hits_name or "cv" in hits_path
                or "ung vien" in name_s or "ung vien" in path_s
                or "tuyen dung" in path_s):
            continue
        scored.append((score, row, cfg, item_chunks))

    scored.sort(key=lambda x: (x[0], not x[1]["is_dir"]), reverse=True)
    cards = []
    seen = set()
    backfilled = 0
    for score, row, cfg, item_chunks in scored:
        if row["id"] in seen:
            continue
        seen.add(row["id"])
        target = row["browse_path"] if row["is_dir"] else row["parent_browse_path"]
        query = {"config_id": cfg["id"], "path": target, "label": row["name"]}
        if cfg.get("_scope") == "mine":
            query["scope"] = "mine"
        if not row["is_dir"]:
            query["search"] = row["name"]

        matched_chunks = []
        if not row["is_dir"]:
            if item_chunks:
                matched_chunks = _score_chunk_rows(item_chunks, distinctive, phrase)
            elif (backfilled < 6
                  and (row.get("ext") or "").lower() in CONTENT_EXTS
                  and 0 < int(row.get("size") or 0) <= CONTENT_MAX_FILE_BYTES):
                matched_chunks = _get_or_backfill_chunks(cfg, row, distinctive, phrase)
                backfilled += 1

        lines = [f"Kho: {cfg.get('name', '')}", f"Đường dẫn: {row['path']}"]
        locators = list(dict.fromkeys(c.get("locator") for c in matched_chunks if c.get("locator")))
        if locators:
            lines.append("Vị trí trích dẫn: " + ", ".join(locators[:3]))
        if row["size"]:
            lines.append("Dung lượng: "
                         + f"{int(row['size']):,} byte".replace(",", "."))
        if row["modified_text"]:
            lines.append("Cập nhật: " + _fmt_vn_date(row["modified_text"]))

        if row["is_dir"]:
            card_text = "Thư mục tài liệu"
        elif matched_chunks:
            top = matched_chunks[0]
            prefix = f"[{top['locator']}] " if top.get("locator") else ""
            card_text = (prefix + (top.get("content_raw") or "")).strip()[:650]
        else:
            card_text = "Tệp tài liệu"

        rag_chunks = [{
            "locator": c.get("locator") or "",
            "text": (c.get("content_raw") or "")[:850],
        } for c in matched_chunks[:3]]

        cards.append({
            "kind": "document", "title": row["name"], "image": "",
            "lines": lines,
            "text": card_text,
            "rag_chunks": rag_chunks,
            "url": "/documents?" + urlencode(query),
            "source": ("Tài liệu của tôi" if cfg.get("_scope") == "mine"
                       else f"Tài liệu · {cfg.get('name', '')}"),
        })
        if len(cards) >= limit:
            break
    searched = [f"chỉ mục RAG tài liệu ({len(enabled_ids)} kho theo quyền)"]
    return cards, searched, ready


# ------------------------------------------------------------------ API

@router.get("/status")
def index_status(admin_code: str = Query(""), token: str = Query(""),
                 role: str = Query("")):
    docs._require_auth(admin_code, token, role)
    ensure_tables()
    rows = fetchall("""
        SELECT sc.id, sc.name, sc.type, sc.is_active, sc.remote_path,
               st.enabled, st.status, st.last_started_at, st.last_finished_at,
               st.last_success_at, st.item_count, st.file_count, st.dir_count,
               st.content_count, st.folder_errors, st.error,
               (SELECT COUNT(*) FROM doc_ai_index_chunks ch
                WHERE ch.config_id=sc.id) AS chunk_count,
               (SELECT COUNT(*) FROM storage_permissions sp
                WHERE sp.storage_id=sc.id) AS perm_count
        FROM storage_config sc
        LEFT JOIN doc_ai_index_state st ON st.config_id=sc.id
        ORDER BY sc.name""")
    for r in rows:
        for k in ("last_started_at", "last_finished_at", "last_success_at"):
            if r.get(k):
                r[k] = str(r[k])[:19]
        r["enabled"] = bool(r.get("enabled", True))
        r["status"] = r.get("status") or "pending"
    return {"data": rows}


@router.post("/sync")
def index_sync(body: dict = None, admin_code: str = Query(""),
               token: str = Query(""), role: str = Query("")):
    docs._require_auth(admin_code, token, role)
    config_id = (body or {}).get("config_id")
    ids = queue_sync(int(config_id) if config_id else None)
    return {"success": True, "queued": ids}


@router.put("/{config_id}/enabled")
def index_set_enabled(config_id: int, body: dict,
                      admin_code: str = Query(""), token: str = Query(""),
                      role: str = Query("")):
    docs._require_auth(admin_code, token, role)
    ensure_tables()
    enabled = bool((body or {}).get("enabled", True))
    execute("""INSERT INTO doc_ai_index_state (config_id, enabled)
               VALUES (:id,:en)
               ON CONFLICT (config_id) DO UPDATE
               SET enabled=EXCLUDED.enabled, updated_at=CURRENT_TIMESTAMP""",
            {"id": config_id, "en": enabled})
    if enabled:
        queue_sync(config_id)
    return {"success": True, "enabled": enabled}
