import asyncio
import ftplib
import hashlib
import logging
import mimetypes
import os
import queue
import re
import unicodedata
import json
from datetime import datetime
from typing import Optional
from urllib.parse import quote, unquote
from fastapi import APIRouter, Query, HTTPException, Body, Request
from fastapi.responses import Response, StreamingResponse, FileResponse
from pydantic import BaseModel
from ..core.db import fetchall, fetchone, execute, insert
from ..core.auth import verify_token
from ..services import pdf_pages


def _require_auth(admin_code: str, token: str, role: str):
    if role not in ("admin", "head"):
        raise HTTPException(403, "Admin/Head access required")
    if not verify_token(admin_code, token, role):
        raise HTTPException(401, "Invalid token")
    return True

try:
    from google.oauth2 import service_account
    from googleapiclient.discovery import build
    _GOOGLE_AVAILABLE = True
except ImportError:
    _GOOGLE_AVAILABLE = False

# Email Workspace được Service Account impersonate để dùng quota thật (2TB)
# thay vì quota 0 của bản thân Service Account.
_GDRIVE_IMPERSONATE_EMAIL = os.environ.get('GDRIVE_IMPERSONATE_EMAIL', 'admin@goldenfarm.vn').strip()


def _build_gdrive_creds(cfg, scopes=None):
    """Tạo credentials cho Google Drive, impersonate user Workspace thật
    (Domain-Wide Delegation) để dùng quota lưu trữ 2TB thay vì quota 0
    của Service Account.
    """
    scopes = scopes or ['https://www.googleapis.com/auth/drive']
    creds_dict = json.loads(cfg['password'])
    creds = service_account.Credentials.from_service_account_info(creds_dict, scopes=scopes)
    
    if _GDRIVE_IMPERSONATE_EMAIL:
        creds = creds.with_subject(_GDRIVE_IMPERSONATE_EMAIL)
    
    return creds

router = APIRouter(prefix="/api/documents", tags=["documents"])

# ─── Cache tăng tốc Tài liệu (2026-12-11) ───────────────────────
# Đo thực tế: browse Drive 1.0-1.9s/lần, thumbnail Drive 2.1-3.1s/ảnh
# (tải nguyên file gốc + resize, không cache). Các cache dưới đây:
#  - browse raw entries 45s (lọc quyền vẫn chạy sau cache theo từng user)
#  - thumbnail đã resize ghi đĩa /app/storage/thumb_cache, hit là trả ngay
#  - kết quả _gdrive_is_drive_id (tránh 1 API call thừa mỗi browse)
import time as _time
import threading as _threading
_BROWSE_CACHE = {}
_BROWSE_CACHE_TTL = 45
_DRIVE_ID_CACHE = {}
_CACHE_LOCK = _threading.Lock()
_THUMB_CACHE_DIR = os.environ.get('THUMB_CACHE_DIR', '/app/storage/thumb_cache')
_THUMB_CACHE_MAX_BYTES = int(os.environ.get('THUMB_CACHE_MAX_BYTES', str(500 * 1024 * 1024)))
_THUMB_CACHE_MAX_AGE_DAYS = int(os.environ.get('THUMB_CACHE_MAX_AGE_DAYS', '30'))
_DOC_PAGES_CACHE_MAX_BYTES = int(os.environ.get('DOC_PAGES_CACHE_MAX_BYTES', str(500 * 1024 * 1024)))
_DOC_PAGES_CACHE_MAX_AGE_DAYS = int(os.environ.get('DOC_PAGES_CACHE_MAX_AGE_DAYS', '30'))
_CACHE_PRUNE_INTERVAL = 3600
_LAST_CACHE_PRUNE = 0.0
_CACHE_PRUNE_LOCK = _threading.Lock()


def _prune_dir_files(directory: str, max_bytes: int, max_age_days: int, tmp_max_age_sec: int = 3600) -> int:
    """Dọn file tạm (.tmp*) và file cache quá hạn/vượt dung lượng trong 1 thư mục phẳng."""
    if not directory or not os.path.isdir(directory):
        return 0
    now = _time.time()
    max_age_sec = max(1, int(max_age_days)) * 86400
    removed = 0
    kept = []
    for fn in os.listdir(directory):
        p = os.path.join(directory, fn)
        try:
            if not os.path.isfile(p):
                continue
            st = os.stat(p)
            if '.tmp' in fn:
                if (now - st.st_mtime) > tmp_max_age_sec:
                    os.remove(p)
                    removed += 1
                continue
            if (now - st.st_mtime) > max_age_sec:
                os.remove(p)
                removed += 1
            else:
                kept.append((st.st_mtime, st.st_size, p))
        except OSError:
            pass

    total_bytes = sum(item[1] for item in kept)
    if total_bytes > max_bytes:
        kept.sort(key=lambda x: x[0])
        for _, sz, p in kept:
            if total_bytes <= max_bytes:
                break
            try:
                os.remove(p)
                total_bytes -= sz
                removed += 1
            except OSError:
                pass
    return removed


def _maybe_prune_caches():
    """Chạy dọn cache nền tối đa 1 lần/giờ để không làm chậm request chính."""
    global _LAST_CACHE_PRUNE
    now = _time.time()
    with _CACHE_PRUNE_LOCK:
        if now - _LAST_CACHE_PRUNE < _CACHE_PRUNE_INTERVAL:
            return
        _LAST_CACHE_PRUNE = now

    def _run():
        try:
            _prune_dir_files(_THUMB_CACHE_DIR, _THUMB_CACHE_MAX_BYTES, _THUMB_CACHE_MAX_AGE_DAYS)
            pdf_pages.prune_doc_pages_cache(
                pdf_pages.DOC_PAGES_BASE,
                max_bytes=_DOC_PAGES_CACHE_MAX_BYTES,
                max_age_days=_DOC_PAGES_CACHE_MAX_AGE_DAYS,
            )
        except Exception as exc:
            logging.warning(f"[CACHE PRUNE] {exc}")

    _threading.Thread(target=_run, daemon=True).start()

# Cache credentials + discovery + pooled HTTP session cho Google Drive
_GDRIVE_CREDS_CACHE = {}
_GDRIVE_CREDS_LOCK = _threading.Lock()
_GDRIVE_DISCOVERY_DOC = None
_GDRIVE_DISCOVERY_LOCK = _threading.Lock()
_GDRIVE_HTTP_SESSION = None
_GDRIVE_HTTP_LOCK = _threading.Lock()

# Singleflight lock cho thumbnail theo cache_key để tránh N request resize cùng 1 ảnh
_THUMB_INFLIGHT = {}
_THUMB_INFLIGHT_LOCK = _threading.Lock()


def _get_gdrive_http_session():
    global _GDRIVE_HTTP_SESSION
    with _GDRIVE_HTTP_LOCK:
        if _GDRIVE_HTTP_SESSION is None:
            import requests
            from requests.adapters import HTTPAdapter
            sess = requests.Session()
            adapter = HTTPAdapter(pool_connections=32, pool_maxsize=64)
            sess.mount('https://', adapter)
            sess.mount('http://', adapter)
            _GDRIVE_HTTP_SESSION = sess
        return _GDRIVE_HTTP_SESSION


def _gdrive_creds_cache_key(cfg):
    raw_pw = (cfg.get('password') or '').encode('utf-8')
    pw_hash = hashlib.sha256(raw_pw).hexdigest()[:16]
    return (cfg.get('id'), pw_hash)


def _gdrive_creds_cache_clear(config_id=None):
    with _GDRIVE_CREDS_LOCK:
        if config_id is None:
            _GDRIVE_CREDS_CACHE.clear()
        else:
            for k in [k for k in _GDRIVE_CREDS_CACHE if k[0] == config_id]:
                del _GDRIVE_CREDS_CACHE[k]


def _get_gdrive_creds(cfg, scopes=None):
    """Lấy (hoặc tạo + cache) Credentials cho Google Drive và refresh nếu sắp hết hạn."""
    if not _GOOGLE_AVAILABLE:
        raise HTTPException(502, "Google libraries not installed (pip install google-api-python-client google-auth)")
    key = _gdrive_creds_cache_key(cfg)
    with _GDRIVE_CREDS_LOCK:
        creds = _GDRIVE_CREDS_CACHE.get(key)
    if creds is None:
        try:
            creds = _build_gdrive_creds(cfg, scopes=scopes)
        except json.JSONDecodeError:
            raise HTTPException(502, "Service Account JSON không hợp lệ")
        except Exception as e:
            raise HTTPException(502, f"Google Drive auth error: {str(e)}")
        with _GDRIVE_CREDS_LOCK:
            if len(_GDRIVE_CREDS_CACHE) > 200:
                _GDRIVE_CREDS_CACHE.clear()
            _GDRIVE_CREDS_CACHE[key] = creds

    # Kiểm tra token hợp lệ hoặc sắp hết hạn (< 120s)
    needs_refresh = not getattr(creds, 'valid', False) or not getattr(creds, 'token', None)
    if not needs_refresh and getattr(creds, 'expiry', None) is not None:
        try:
            import datetime as _dt
            exp = creds.expiry
            now = _dt.datetime.utcnow() if exp.tzinfo is None else _dt.datetime.now(exp.tzinfo)
            if (exp - now).total_seconds() < 120:
                needs_refresh = True
        except Exception:
            pass

    if needs_refresh:
        with _GDRIVE_CREDS_LOCK:
            still_needs = not getattr(creds, 'valid', False) or not getattr(creds, 'token', None)
            if not still_needs and getattr(creds, 'expiry', None) is not None:
                try:
                    import datetime as _dt
                    exp = creds.expiry
                    now = _dt.datetime.utcnow() if exp.tzinfo is None else _dt.datetime.now(exp.tzinfo)
                    if (exp - now).total_seconds() < 120:
                        still_needs = True
                except Exception:
                    pass
            if still_needs:
                from google.auth.transport.requests import Request as _GoogleAuthRequest
                creds.refresh(_GoogleAuthRequest(session=_get_gdrive_http_session()))
    return creds


def _get_gdrive_token(cfg) -> str:
    creds = _get_gdrive_creds(cfg)
    return creds.token


def _acquire_thumb_lock(cache_key: str):
    with _THUMB_INFLIGHT_LOCK:
        entry = _THUMB_INFLIGHT.get(cache_key)
        if entry is None:
            entry = [_threading.Lock(), 0]
            _THUMB_INFLIGHT[cache_key] = entry
        entry[1] += 1
        return entry[0]


def _release_thumb_lock(cache_key: str):
    with _THUMB_INFLIGHT_LOCK:
        entry = _THUMB_INFLIGHT.get(cache_key)
        if entry is not None:
            entry[1] -= 1
            if entry[1] <= 0:
                _THUMB_INFLIGHT.pop(cache_key, None)

def _browse_cache_get(key):
    with _CACHE_LOCK:
        hit = _BROWSE_CACHE.get(key)
        if hit and _time.time() - hit[0] < _BROWSE_CACHE_TTL:
            return [dict(e) for e in hit[1]]
    return None

def _browse_cache_put(key, entries):
    with _CACHE_LOCK:
        if len(_BROWSE_CACHE) > 500:
            _BROWSE_CACHE.clear()
        _BROWSE_CACHE[key] = (_time.time(), [dict(e) for e in entries])

def _browse_cache_clear(config_id=None):
    with _CACHE_LOCK:
        if config_id is None:
            _BROWSE_CACHE.clear()
        else:
            for k in [k for k in _BROWSE_CACHE if k[0] == config_id]:
                del _BROWSE_CACHE[k]


# ─── Storage Config CRUD (admin) ────────────────────────────────

@router.get("/config")
def list_configs(user_code: str = Query(''), user_role: str = Query(''), scope: str = Query('')):
    # scope=mine: cloud của chính user theo storage_permissions, admin/head cũng không thấy toàn bộ
    if user_role in ('admin', 'head') and scope != 'mine':
        rows = fetchall("SELECT * FROM storage_config ORDER BY name")
    else:
        emp = fetchone("SELECT department FROM employees WHERE employee_code=:code", {"code": user_code})
        user_dept = (emp['department'] or '') if emp else ''
        now_str = datetime.now().strftime('%Y-%m-%d %H:%M:%S')
        rows = fetchall("""
            SELECT DISTINCT sc.* FROM storage_config sc
            JOIN storage_permissions sp ON sp.storage_id = sc.id
            WHERE sc.is_active = TRUE
              AND sp.can_read = TRUE
              AND (
                sp.expires_at IS NULL
                OR CAST(sp.expires_at AS TEXT) = ''
                OR CAST(sp.expires_at AS TIMESTAMP) > CAST(:now AS TIMESTAMP)
              )
              AND (
                sp.target_type = 'EVERYONE'
                OR (sp.target_type = 'DEPARTMENT' AND sp.department = :dept AND :dept != '')
                OR (sp.target_type = '' AND sp.role = :role AND :role != '')
                OR (sp.target_type IN ('', 'USER', 'INDIVIDUAL') AND sp.employee_code = :code AND :code != '')
                OR (sp.department = '' AND sp.role = '' AND sp.employee_code = '')
              )
            ORDER BY sc.name
        """, {"role": user_role, "code": user_code, "dept": user_dept, "now": now_str})
    for r in rows:
        if r.get('password'):
            r['password'] = '********'
    return {"data": rows}

@router.get("/config/{config_id}")
def get_config(config_id: int):
    row = fetchone("SELECT * FROM storage_config WHERE id=:id", {"id": config_id})
    if not row:
        raise HTTPException(404, "Config not found")
    if row.get('password'):
        row['password'] = '********'
    return {"data": row}

@router.get("/config/{config_id}/export")
def export_config(
    config_id: int,
    admin_code: str = Query(''),
    token: str = Query(''),
    role: str = Query('')
):
    """Export full storage config including password / Service Account JSON.

    Only admin can export, so the secret is returned unmasked to allow
    re-importing the config on a fresh install.
    """
    _require_auth(admin_code, token, role)
    row = fetchone("SELECT * FROM storage_config WHERE id=:id", {"id": config_id})
    if not row:
        raise HTTPException(404, "Config not found")
    return {"data": {
        "name": row.get('name', ''),
        "type": row.get('type', ''),
        "host": row.get('host', ''),
        "port": row.get('port', 0),
        "username": row.get('username', ''),
        "password": row.get('password', ''),
        "remote_path": row.get('remote_path', ''),
        "domain": row.get('domain', ''),
    }}

@router.post("/config")
def create_config(
    body: dict,
    admin_code: str = Query(''),
    token: str = Query(''),
    role: str = Query('')
):
    _require_auth(admin_code, token, role)
    body = _resolve_smb_password(body)
    new_id = insert("""
        INSERT INTO storage_config (name, type, host, port, username, password, remote_path, domain, is_active)
        VALUES (:name, :type, :host, :port, :username, :password, :remote_path, :domain, TRUE)
        RETURNING id
    """, {
        "name": body.get('name', ''),
        "type": body.get('type', 'smb'),
        "host": body.get('host', ''),
        "port": 0 if body.get('type') == 'gdrive' else (445 if body.get('type') == 'smb' else 21),
        "username": body.get('username', ''),
        "password": body.get('password', ''),
        "remote_path": body.get('remote_path', '/'),
        "domain": body.get('domain', ''),
    })
    return {"success": True, "id": new_id}

@router.put("/config/{config_id}")
def update_config(
    config_id: int,
    body: dict,
    admin_code: str = Query(''),
    token: str = Query(''),
    role: str = Query('')
):
    _require_auth(admin_code, token, role)
    body = _normalize_smb_body(body)
    existing = fetchone("SELECT * FROM storage_config WHERE id=:id", {"id": config_id})
    if not existing:
        raise HTTPException(404, "Config not found")
    fields = ['name', 'type', 'host', 'port', 'username', 'remote_path', 'domain']
    for f in fields:
        if f in body:
            existing[f] = body[f]
    if 'password' in body and body['password'] and body['password'] != '********':
        existing['password'] = body['password']
    execute("""
        UPDATE storage_config SET name=:name, type=:type, host=:host, port=:port, username=:username, password=:password, remote_path=:remote_path, domain=:domain, updated_at=CURRENT_TIMESTAMP
        WHERE id=:id
    """, {
        "name": existing['name'], "type": existing['type'], "host": existing['host'],
        "port": existing['port'], "username": existing['username'], "password": existing['password'],
        "remote_path": existing['remote_path'], "domain": existing['domain'], "id": config_id
    })
    _browse_cache_clear(config_id)
    _gdrive_creds_cache_clear(config_id)
    return {"success": True}

@router.delete("/config/{config_id}")
def delete_config(
    config_id: int,
    admin_code: str = Query(''),
    token: str = Query(''),
    role: str = Query('')
):
    _require_auth(admin_code, token, role)
    execute("DELETE FROM storage_permissions WHERE storage_id=:id", {"id": config_id})
    execute("DELETE FROM storage_config WHERE id=:id", {"id": config_id})
    _browse_cache_clear(config_id)
    _gdrive_creds_cache_clear(config_id)
    return {"success": True}


def _smb_share_base(cfg):
    """Tách remote_path SMB thành (share, thư mục gốc trong share).

    Chấp nhận cả 'Marketing', 'Khanh/R&D' và '\\Marketing\\NGHIÊN CỨU ỨNG DỤNG'.
    Trước đây toàn bộ chuỗi bị dùng làm tên share nên tree-connect thất bại.
    """
    raw = (cfg.get('remote_path') or '').replace('\\', '/').strip().strip('/')
    parts = [part for part in raw.split('/') if part]
    if not parts:
        return '', ''
    return parts[0], '/'.join(parts[1:])


def _smb_path(cfg, path=''):
    """Trả về (share, đường dẫn SMB tuyệt đối trong share) cho path tương đối."""
    share, base = _smb_share_base(cfg)
    rel = (path or '').replace('\\', '/').strip().strip('/')
    if base and (rel == base or rel.startswith(base + '/')):
        full = rel
    elif base and rel:
        full = base + '/' + rel
    else:
        full = base or rel
    return share, ('\\' + full.replace('/', '\\')) if full else '\\'


def _friendly_smb_error(e):
    msg = str(e).split('====================')[0].strip().splitlines()
    detail = msg[0].strip() if msg else ''
    if 'Unable to connect to shared device' in detail:
        return 'Không mở được thư mục SMB. Kiểm tra tên share, đường dẫn thư mục và quyền truy cập.'
    return detail[:300] or 'Không mở được thư mục SMB.'


def _looks_like_host(part, current_host=''):
    part = (part or '').strip()
    if not part:
        return False
    if current_host and part.lower() == str(current_host).strip().lower():
        return True
    if part.lower() == 'localhost':
        return True
    # IPv4 hoặc tên miền có dấu chấm
    return bool(re.fullmatch(r'\d{1,3}(\.\d{1,3}){3}', part) or ('.' in part and ' ' not in part))


def _parse_smb_input(raw, current_host=''):
    r"""Tách đường dẫn dán vào thành (host, share, subpath).

    Chấp nhận: HOSO, /HOSO/thư-mục, \\10.0.0.90\HOSO\thư-mục,
    //10.0.0.90/HOSO, smb://10.0.0.90/HOSO/thư-mục.
    """
    text = str(raw or '').strip().strip('"').strip("'")
    if not text:
        return '', '', ''
    low = text.lower()
    if low.startswith('smb://'):
        rest = text[6:].strip('/')
        parts = [x for x in rest.replace('\\', '/').split('/') if x]
        if not parts:
            return '', '', ''
        return parts[0], (parts[1] if len(parts) > 1 else ''), '/'.join(parts[2:])
    is_unc = text.startswith('\\\\') or text.startswith('//')
    parts = [x for x in text.replace('\\', '/').split('/') if x]
    if not parts:
        return '', '', ''
    if is_unc and len(parts) >= 2 and _looks_like_host(parts[0], current_host):
        return parts[0], parts[1], '/'.join(parts[2:])
    return '', parts[0], '/'.join(parts[1:])


def _normalize_smb_body(body):
    """Chuẩn hoá body form Storage SMB: dán UNC/smb:// tự tách Host/Share/Subpath."""
    if not isinstance(body, dict) or body.get('type') not in (None, '', 'smb'):
        return body
    out = dict(body)
    host = str(out.get('host') or '').strip()
    # Host lỡ dán kèm đường dẫn
    if host and ('/' in host or '\\' in host):
        h, share, sub = _parse_smb_input(host, host)
        if h:
            host = h
            if share and not str(out.get('remote_path') or '').strip():
                out['remote_path'] = share + (('/' + sub) if sub else '')
    h, share, sub = _parse_smb_input(out.get('remote_path'), host)
    if h:
        host = h
    if share:
        out['remote_path'] = share + (('/' + sub) if sub else '')
    out['host'] = host
    return out


def _resolve_smb_password(body):
    """Password trống/che: tái dùng credential đã lưu cùng host+username (không trả ra ngoài)."""
    out = _normalize_smb_body(body)
    pw = out.get('password') or ''
    if pw and pw != '********':
        return out
    row = None
    if out.get('config_id'):
        row = fetchone("SELECT * FROM storage_config WHERE id=:id", {"id": out['config_id']})
    if not row and out.get('host') and out.get('username'):
        row = fetchone(
            "SELECT * FROM storage_config WHERE type='smb' AND host=:host "
            "AND lower(username)=lower(:username) AND password <> '' ORDER BY id DESC LIMIT 1",
            {"host": out['host'], "username": out['username']},
        )
    if row and row.get('password'):
        out['password'] = row['password']
        if not out.get('domain'):
            out['domain'] = row.get('domain') or ''
    return out


def _smb_connect(cfg):
    from smb.SMBConnection import SMBConnection
    conn = SMBConnection(
        cfg.get('username') or '', cfg.get('password') or '',
        'goldenfarm', cfg.get('host') or '', domain=cfg.get('domain') or '',
    )
    if not conn.connect(cfg.get('host') or '', int(cfg.get('port') or 445), timeout=10):
        raise ConnectionError('Không kết nối được SMB: sai host/port hoặc sai username/password.')
    return conn


def _smb_entries(conn, share, subpath=''):
    smb_path = '\\' + subpath.replace('/', '\\') if subpath else '\\'
    entries = conn.listPath(share, smb_path, timeout=15)
    out = []
    for e in entries:
        if e.filename in ('.', '..'):
            continue
        out.append({
            'name': e.filename,
            'is_dir': bool(e.isDirectory),
            'size': int(getattr(e, 'file_size', 0) or 0),
        })
    out.sort(key=lambda x: (not x['is_dir'], x['name'].lower()))
    return out

# ─── Test Connection ────────────────────────────────────────────

def _test_connection_raw(cfg):
    cfg = _resolve_smb_password(cfg) if cfg.get('type') == 'smb' else cfg
    try:
        if cfg['type'] == 'ftp':
            ftp = ftplib.FTP()
            ftp.connect(cfg['host'], cfg['port'] or 21, timeout=10)
            ftp.login(cfg['username'] or 'anonymous', cfg['password'] or '')
            names = []
            try:
                names = ftp.nlst(cfg.get('remote_path') or '/')[:5]
            except Exception:
                pass
            ftp.quit()
            return {"success": True, "readable": True, "sample": names,
                    "message": "FTP kết nối và đọc được" + (f", thấy: {', '.join(names)}" if names else "")}
        elif cfg['type'] == 'smb':
            share, base = _smb_share_base(cfg)
            if not cfg.get('host'):
                return {"success": False, "message": "Chưa nhập Host"}
            if not share:
                return {"success": False, "message": "Chưa nhập/chọn Share — bấm Quét Share để chọn"}
            try:
                conn_smb = _smb_connect(cfg)
            except ImportError:
                return {"success": False, "message": "SMB library not installed (pip install pysmb)"}
            except Exception as e:
                return {"success": False, "message": _friendly_smb_error(e)}
            try:
                shares = [sh.name for sh in conn_smb.listShares(timeout=10) if not sh.isSpecial]
                if share not in shares:
                    return {"success": False, "share": share, "share_exists": False,
                            "message": f"Share '{share}' không tồn tại trên {cfg['host']} (quét thấy {len(shares)} share)"}
                entries = _smb_entries(conn_smb, share, base)
            except Exception as e:
                return {"success": False, "share": share, "share_exists": True, "readable": False,
                        "message": f"Share '{share}' tồn tại nhưng không đọc được: {_friendly_smb_error(e)}"}
            finally:
                try:
                    conn_smb.close()
                except Exception:
                    pass
            sample = [e['name'] for e in entries[:5]]
            where = share + (('/' + base) if base else '')
            return {"success": True, "share": share, "path": where, "share_exists": True,
                    "readable": True, "entry_count": len(entries), "sample": sample,
                    "message": f"OK: share '{where}' đọc được, {len(entries)} mục"
                               + (f" — {', '.join(sample)}" if sample else "")}
        elif cfg['type'] == 'gdrive':
            return _test_gdrive(cfg)
        else:
            return {"success": False, "message": f"Unsupported type: {cfg['type']}"}
    except Exception as ex:
        return {"success": False, "message": _friendly_smb_error(ex) if cfg.get('type') == 'smb' else str(ex)[:300]}

def _test_gdrive(cfg):
    if not _GOOGLE_AVAILABLE:
        return {"success": False, "message": "Google libraries not installed (pip install google-api-python-client google-auth)"}
    try:
        service = _gdrive_service(cfg)
        folder_id = cfg['remote_path'] if cfg['remote_path'] else 'root'
        if folder_id == 'root':
            service.files().get(fileId='root', fields="id, name").execute()
        elif _gdrive_is_drive_id(service, folder_id):
            service.drives().get(driveId=folder_id).execute()
        else:
            service.files().get(fileId=folder_id, fields="id, name", supportsAllDrives=True).execute()
        return {"success": True, "message": "Google Drive connected successfully (using quota delegation)"}
    except HTTPException as he:
        return {"success": False, "message": he.detail}
    except json.JSONDecodeError:
        return {"success": False, "message": "Service Account JSON không hợp lệ"}
    except Exception as e:
        return {"success": False, "message": f"Google Drive error: {str(e)}"}

@router.post("/test-connection")
def test_connection_direct(body: dict, admin_code: str = Query(''), token: str = Query(''), role: str = Query('')):
    _require_auth(admin_code, token, role)
    return _test_connection_raw(body)

@router.post("/config/{config_id}/test")
def test_connection(config_id: int, admin_code: str = Query(''), token: str = Query(''), role: str = Query('')):
    _require_auth(admin_code, token, role)
    cfg = fetchone("SELECT * FROM storage_config WHERE id=:id", {"id": config_id})
    if not cfg:
        raise HTTPException(404, "Config not found")
    return _test_connection_raw(cfg)

@router.post("/scan-shares")
def scan_shares(body: dict, admin_code: str = Query(''), token: str = Query(''), role: str = Query('')):
    """Quét share SMB khả dụng trên NAS bằng credential form nhập (admin/head)."""
    _require_auth(admin_code, token, role)
    cfg = _resolve_smb_password({**body, 'type': 'smb'})
    if not cfg.get('host'):
        return {"success": False, "shares": [], "message": "Chưa nhập Host"}
    if not cfg.get('username'):
        return {"success": False, "shares": [], "message": "Chưa nhập Username"}
    try:
        conn = _smb_connect(cfg)
    except ImportError:
        return {"success": False, "shares": [], "message": "SMB library not installed (pip install pysmb)"}
    except Exception as e:
        return {"success": False, "shares": [], "message": _friendly_smb_error(e)}
    try:
        shares = sorted(
            [sh.name for sh in conn.listShares(timeout=10) if not sh.isSpecial],
            key=lambda x: x.lower(),
        )
    except Exception as e:
        return {"success": False, "shares": [], "message": _friendly_smb_error(e)}
    finally:
        try:
            conn.close()
        except Exception:
            pass
    return {"success": True, "host": cfg['host'], "shares": shares,
            "message": f"Quét thấy {len(shares)} share trên {cfg['host']}"}

@router.post("/scan-folders")
def scan_folders(body: dict, admin_code: str = Query(''), token: str = Query(''), role: str = Query('')):
    """Liệt kê thư mục con cấp 1 của share/subpath để gợi ý khi gõ (admin/head)."""
    _require_auth(admin_code, token, role)
    cfg = _resolve_smb_password({**body, 'type': 'smb'})
    share, base = _smb_share_base(cfg)
    if not cfg.get('host') or not share:
        return {"success": False, "folders": [], "message": "Chưa có Host/Share"}
    try:
        conn = _smb_connect(cfg)
        try:
            entries = _smb_entries(conn, share, base)
        finally:
            conn.close()
    except ImportError:
        return {"success": False, "folders": [], "message": "SMB library not installed (pip install pysmb)"}
    except Exception as e:
        return {"success": False, "folders": [], "share": share,
                "message": f"Không đọc được '{share}': {_friendly_smb_error(e)}"}
    folders = [e['name'] for e in entries if e['is_dir']]
    return {"success": True, "share": share, "path": base, "folders": folders,
            "message": f"{len(folders)} thư mục trong {share}" + (('/' + base) if base else '')}

# ─── Browse Files/Folders ───────────────────────────────────────

def _browse_entries_cached(cfg, path: str, force_refresh: bool = False):
    """Lấy danh sách entry trong thư mục (dùng cache 45s trừ khi force_refresh)."""
    config_id = cfg['id']
    entries = None if force_refresh else _browse_cache_get((config_id, path))
    if entries is None:
        if cfg['type'] == 'ftp':
            entries = _browse_ftp(cfg, path)
        elif cfg['type'] == 'smb':
            entries = _browse_smb(cfg, path)
        elif cfg['type'] == 'gdrive':
            entries = _browse_gdrive(cfg, path)
        else:
            raise HTTPException(400, f"Unsupported storage type: {cfg['type']}")
        _browse_cache_put((config_id, path), entries)
    return entries


def _load_user_storage_perms(storage_id: int, user_code: str, user_role: str, force_check: bool = False) -> dict:
    """Nạp toàn bộ rule quyền của user trên storage trong 1 lần để kiểm tra nhiều thư mục con (tránh N+1 query)."""
    if user_role in ('admin', 'head') and not force_check:
        return {"bypass": True, "no_rules": False, "rules": []}

    row = fetchone("SELECT COUNT(*) AS cnt FROM storage_permissions WHERE storage_id=:id", {"id": storage_id})
    if not row or row["cnt"] == 0:
        return {"bypass": False, "no_rules": True, "rules": []}

    user_dept = ''
    if user_code:
        emp = fetchone("SELECT department FROM employees WHERE employee_code=:code", {"code": user_code})
        if emp and emp.get('department'):
            user_dept = emp['department']

    now_str = datetime.now().strftime('%Y-%m-%d %H:%M:%S')
    rules = fetchall("""
        SELECT folder_path, target_type, department, role, employee_code,
               can_read, can_upload, can_delete, can_edit, can_write
        FROM storage_permissions
        WHERE storage_id = :sid
          AND (
            target_type = 'EVERYONE'
            OR (target_type = 'DEPARTMENT' AND department = :dept AND :dept != '')
            OR (target_type = '' AND role = :role AND :role != '')
            OR (target_type IN ('', 'USER', 'INDIVIDUAL') AND employee_code = :code AND :code != '')
            OR (target_type = '' AND department = '' AND role = '' AND employee_code = '')
          )
          AND (
            expires_at IS NULL
            OR CAST(expires_at AS TEXT) = ''
            OR CAST(expires_at AS TIMESTAMP) > CAST(:now AS TIMESTAMP)
          )
        ORDER BY
          CASE
            WHEN employee_code != '' THEN 3
            WHEN role != '' THEN 2
            WHEN target_type = 'DEPARTMENT' THEN 1
            WHEN target_type = 'EVERYONE' THEN 0
            ELSE 4
          END DESC,
          length(folder_path) DESC
    """, {
        "sid": storage_id,
        "dept": user_dept,
        "role": user_role or '',
        "code": user_code or '',
        "now": now_str,
    })
    return {"bypass": False, "no_rules": False, "rules": rules, "has_any_read": any(bool(r.get('can_read', 0)) for r in rules)}


def _eval_folder_perm(perm_ctx: dict, folder_path: str, mode: str = 'read') -> bool:
    """Đánh giá quyền read/upload/delete trên folder_path từ context đã nạp sẵn."""
    if perm_ctx.get("bypass"):
        return True
    if perm_ctx.get("no_rules"):
        return mode != 'upload'

    fp = (folder_path or '').replace('\\', '/').rstrip('/') or '/'
    fp_lower = fp.lower()

    for r in perm_ctx.get("rules", []):
        if mode in ('upload', 'delete'):
            if (r.get('target_type') or '') == '' and not (r.get('department') or '') and not (r.get('role') or '') and not (r.get('employee_code') or ''):
                continue
        r_fp = (r.get('folder_path') or '').replace('\\', '/').rstrip('/') or '/'
        if fp == r_fp or fp_lower.startswith(r_fp.lower() + '/') or r_fp == '/':
            if mode == 'read':
                return bool(r.get('can_read', 0))
            if mode == 'upload':
                return bool(r.get('can_upload', 0))
            if mode == 'delete':
                return bool(r.get('can_delete', 0) or r.get('can_edit', 0) or r.get('can_write', 0))
    return False


def _doc_search_normalize(value: str) -> str:
    text = unicodedata.normalize('NFD', str(value or ''))
    text = ''.join(ch for ch in text if unicodedata.category(ch) != 'Mn')
    return text.replace('đ', 'd').replace('Đ', 'D').lower()


def _doc_browse_sort(entries, sort_by: str):
    # Thư mục luôn trước file như UI cũ; sort chỉ trong từng nhóm.
    def name_key(e):
        return _doc_search_normalize(e.get('name'))
    def modified_key(e):
        return str(e.get('modified') or '')
    def size_key(e):
        try:
            return int(e.get('size') or 0)
        except Exception:
            return 0
    dirs = [e for e in entries if e.get('is_dir')]
    files = [e for e in entries if not e.get('is_dir')]
    for group in (dirs, files):
        if sort_by == 'name_desc':
            group.sort(key=name_key, reverse=True)
        elif sort_by == 'modified_desc':
            group.sort(key=lambda e: (modified_key(e), name_key(e)), reverse=True)
        elif sort_by == 'size_desc':
            group.sort(key=lambda e: (size_key(e), name_key(e)), reverse=True)
        else:
            group.sort(key=name_key)
    return dirs + files


@router.get("/browse/{config_id}")
def browse(
    config_id: int,
    path: str = Query('/'),
    user_code: str = Query(''),
    user_role: str = Query('user'),
    refresh: bool = Query(False),
    scope: str = Query(''),
    limit: int = Query(0, ge=0, le=1000),
    offset: int = Query(0, ge=0),
    search: str = Query('', max_length=200),
    sort_by: str = Query('name_asc', max_length=32),
):
    try:
        mine = scope == 'mine'
        active_sql = "" if (user_role in ('admin', 'head') and not mine) else "AND is_active = TRUE"
        cfg = fetchone(f"SELECT * FROM storage_config WHERE id=:id {active_sql}", {"id": config_id})
        if not cfg:
            raise HTTPException(404, "Storage not found or inactive")

        perm_ctx = _load_user_storage_perms(config_id, user_code, user_role, force_check=mine)
        if mine and (perm_ctx.get('no_rules') or not perm_ctx.get('has_any_read')):
            raise HTTPException(403, "No permission to access this storage")
        allowed = _eval_folder_perm(perm_ctx, path, mode='read')
        if not allowed:
            # Fallback: check if user has ANY permission on this storage
            # (for root path access when no specific folder permission exists)
            if path in ('/', ''):
                if not perm_ctx.get("has_any_read"):
                    raise HTTPException(403, "No permission to access this storage")
            else:
                raise HTTPException(403, "No permission to access this folder")

        entries = _browse_entries_cached(cfg, path, force_refresh=refresh)

        filtered = []
        for e in entries:
            try:
                if e.get('is_dir'):
                    # For Google Drive, sub_path is folder ID, not path
                    sub_path = e.get('id', '') if cfg['type'] == 'gdrive' else os.path.join(path, e['name']).replace('\\', '/')
                    if _eval_folder_perm(perm_ctx, sub_path, mode='read'):
                        filtered.append(e)
                else:
                    filtered.append(e)
            except Exception as ex:
                print(f"[WARN] Skip entry {e.get('name', 'unknown')} due to error: {str(ex)}")
                continue

        # Check upload permission for current folder
        try:
            can_upload = _eval_folder_perm(perm_ctx, path, mode='upload')
        except Exception as ex:
            print(f"[WARN] Failed to check upload permission: {str(ex)}")
            can_upload = False

        # Check delete permission for current folder
        try:
            can_delete = _eval_folder_perm(perm_ctx, path, mode='delete')
        except Exception as ex:
            print(f"[WARN] Failed to check delete permission: {str(ex)}")
            can_delete = False

        # Phân trang server (opt-in): client cũ không gửi limit vẫn nhận
        # toàn bộ như trước. Client mới gửi limit/offset/search/sort_by để
        # thư mục hàng nghìn file không phải tải/render một cục.
        total_all = len(filtered)
        if search.strip():
            q = _doc_search_normalize(search.strip())
            filtered = [e for e in filtered if q in _doc_search_normalize(e.get('name'))]
        filtered = _doc_browse_sort(filtered, sort_by)
        total = len(filtered)
        total_dirs = sum(1 for e in filtered if e.get('is_dir'))
        total_files = total - total_dirs
        if limit > 0:
            page = filtered[offset:offset + limit]
        else:
            page = filtered
        return {
            "data": page,
            "path": path,
            "config": {"id": cfg['id'], "name": cfg['name'], "type": cfg['type']},
            "can_upload": can_upload,
            "can_delete": can_delete,
            "total": total,
            "total_all": total_all,
            "total_dirs": total_dirs,
            "total_files": total_files,
            "offset": offset if limit > 0 else 0,
            "limit": limit,
            "has_more": bool(limit > 0 and offset + len(page) < total),
        }
    except HTTPException:
        raise
    except Exception as ex:
        import traceback
        print(f"[ERROR] Storage browse failed: {str(ex)}")
        print(traceback.format_exc())
        raise HTTPException(502, f"Storage error: {str(ex)}")

def _is_hidden_system_name(name: str) -> bool:
    """True for NAS/system entries that must be hidden from listings.

    Covers Synology/SMB artifacts and dotfiles:
      - leading '.'   (e.g. .docker, .DS_Store)
      - leading '_'   (e.g. _DAV, _dev)
      - leading '#'   (e.g. #recycle, #snapshot)
      - contains '@eaDir'  (Synology thumbnail/metadata folders)
    """
    name = (name or '')
    return (
        name.startswith('.')
        or name.startswith('_')
        or name.startswith('#')
        or '@eaDir' in name
    )


def _browse_ftp(cfg, path):
    ftp = ftplib.FTP()
    ftp.connect(cfg['host'], cfg['port'] or 21, timeout=15)
    ftp.login(cfg['username'] or 'anonymous', cfg['password'] or '')
    base = cfg['remote_path'] or '/'
    full_path = os.path.join(base, path.lstrip('/')).replace('\\', '/')
    try:
        ftp.cwd(full_path)
    except Exception:
        ftp.quit()
        raise HTTPException(404, "Path not found on FTP server")
    items = []
    try:
        ftp.retrlines('LIST', items.append)
    except Exception:
        pass
    ftp.quit()
    return _parse_ftp_list(items)

def _parse_ftp_list(lines):
    entries = []
    for line in lines:
        parts = line.split()
        if len(parts) < 9:
            continue
        name = ' '.join(parts[8:])
        if name in ('.', '..') or _is_hidden_system_name(name):
            continue
        perms = parts[0]
        is_dir = perms.startswith('d')
        raw_size = parts[4] if len(parts) > 4 else '0'
        try:
            size = int(raw_size)
        except ValueError:
            size = 0
        date_parts = parts[5:8] if len(parts) > 7 else []
        modified = ''
        if len(date_parts) == 3:
            try:
                modified = datetime.strptime(' '.join(date_parts), '%b %d %H:%M').replace(year=datetime.now().year).isoformat()
            except ValueError:
                try:
                    modified = datetime.strptime(' '.join(date_parts), '%b %d %Y').isoformat()
                except ValueError:
                    modified = ''
        entries.append({"name": name, "is_dir": is_dir, "size": size, "modified": modified})
    return entries


@router.get("/folders")
def list_folders(
    config_id: int = Query(...),
    user_code: str = Query(''),
    user_role: str = Query('user')
):
    """List all folders in a storage for permission selection.
    
    Returns a flat list of folders with their full paths for admin to select
    when creating granular permissions.
    """
    active_sql = "" if user_role in ('admin', 'head') else "AND is_active = TRUE"
    cfg = fetchone(f"SELECT * FROM storage_config WHERE id=:id {active_sql}", {"id": config_id})
    if not cfg:
        raise HTTPException(404, "Storage not found or inactive")

    folders = []
    try:
        if cfg['type'] == 'ftp':
            folders = _list_folders_ftp(cfg)
        elif cfg['type'] == 'smb':
            folders = _list_folders_smb(cfg)
        elif cfg['type'] == 'gdrive':
            folders = _list_folders_gdrive(cfg)
    except Exception as ex:
        raise HTTPException(502, f"Storage error: {str(ex)}")

    return {"data": folders, "config": {"id": cfg['id'], "name": cfg['name']}}


def _list_folders_ftp(cfg):
    """Recursively list all folders in FTP server."""
    ftp = ftplib.FTP()
    ftp.connect(cfg['host'], cfg['port'] or 21, timeout=15)
    ftp.login(cfg['username'] or 'anonymous', cfg['password'] or '')

    base = cfg['remote_path'] or '/'
    folders = []
    
    def list_recursive(current_path):
        try:
            ftp.cwd(current_path)
            items = []
            ftp.retrlines('LIST', items.append)
            
            for item in items:
                parts = item.split()
                if len(parts) < 9:
                    continue
                name = ' '.join(parts[8:])
                
                if name in ('.', '..') or _is_hidden_system_name(name):
                    continue
                    
                perms = parts[0]
                is_dir = perms.startswith('d')
                
                if is_dir:
                    sub_path = os.path.join(current_path, name).replace('\\', '/')
                    folders.append({
                        "path": sub_path,
                        "name": name,
                        "full_path": sub_path.replace(base + '/', '', 1) or '/'
                    })
                    try:
                        list_recursive(sub_path)
                    except:
                        pass
        except:
            pass
    
    try:
        list_recursive(base)
    except:
        pass
    
    ftp.quit()
    return folders


def _list_folders_smb(cfg):
    """Recursively list all folders in SMB share."""
    try:
        from smb.SMBConnection import SMBConnection
    except ImportError:
        raise HTTPException(502, "SMB library not installed (pip install pysmb)")
    
    conn = SMBConnection(cfg['username'], cfg['password'], 'goldenfarm', cfg['host'], domain=cfg.get('domain', ''))
    connected = conn.connect(cfg['host'], cfg['port'] or 445)
    if not connected:
        raise HTTPException(502, "Cannot connect to SMB server")

    share, _smb_base = _smb_share_base(cfg)
    if not share:
        conn.close()
        raise HTTPException(400, "Remote Path / Share name is required for SMB")

    folders = []
    
    def list_recursive(current_path):
        try:
            items = conn.listPath(share, _smb_path(cfg, current_path)[1])
            for item in items:
                if item.filename in ('.', '..') or _is_hidden_system_name(item.filename):
                    continue
                    
                if item.isDirectory:
                    sub_path = os.path.join(current_path, item.filename).replace('\\', '/')
                    folders.append({
                        "path": '/' + sub_path.lstrip('/'),
                        "name": item.filename,
                        "full_path": '/' + sub_path.lstrip('/')
                    })
                    try:
                        list_recursive(sub_path)
                    except:
                        pass
        except Exception:
            if not current_path:
                raise
    
    try:
        list_recursive('')
    except Exception as e:
        conn.close()
        raise HTTPException(502, _friendly_smb_error(e))
    conn.close()
    return folders


def _list_folders_gdrive(cfg):
    """Recursively list all folders in Google Drive."""
    service = _gdrive_service(cfg)

    folders = []
    root_id = cfg['remote_path'] if cfg['remote_path'] else 'root'
    root_is_drive = _gdrive_is_drive_id(service, root_id)
    
    def list_recursive(parent_id, current_path='', parent_is_drive=False):
        try:
            if parent_is_drive:
                results = service.files().list(
                    corpora='drive',
                    driveId=parent_id,
                    includeItemsFromAllDrives=True,
                    supportsAllDrives=True,
                    q="'root' in parents and mimeType='application/vnd.google-apps.folder' and trashed=false",
                    fields="files(id, name)",
                    pageSize=1000
                ).execute()
            else:
                results = service.files().list(
                    q=f"'{parent_id}' in parents and mimeType='application/vnd.google-apps.folder' and trashed=false",
                    fields="files(id, name)",
                    pageSize=1000,
                    includeItemsFromAllDrives=True,
                    supportsAllDrives=True
                ).execute()
            
            for f in results.get('files', []):
                folder_path = os.path.join(current_path, f['name']).replace('\\', '/')
                folders.append({
                    "path": f['id'],
                    "name": f['name'],
                    "full_path": folder_path
                })
                list_recursive(f['id'], folder_path, False)
        except:
            pass
    
    try:
        list_recursive(root_id, '', root_is_drive)
    except:
        pass
    
    return folders

def _browse_smb(cfg, path):
    try:
        from smb.SMBConnection import SMBConnection
    except ImportError:
        raise HTTPException(502, "SMB library not installed (pip install pysmb)")
    conn_smb = SMBConnection(cfg['username'], cfg['password'], 'goldenfarm', cfg['host'], domain=cfg.get('domain', ''))
    connected = conn_smb.connect(cfg['host'], cfg['port'] or 445)
    if not connected:
        raise HTTPException(502, "Cannot connect to SMB server")
    share, _smb_base = _smb_share_base(cfg)
    if not share:
        conn_smb.close()
        raise HTTPException(400, "Remote Path / Share name is required for SMB")
    smb_path = _smb_path(cfg, path)[1]
    try:
        shares = conn_smb.listPath(share, smb_path)
    except Exception as e:
        conn_smb.close()
        raise HTTPException(502, _friendly_smb_error(e))
    entries = []
    for f in shares:
        if f.filename in ('.', '..') or _is_hidden_system_name(f.filename):
            continue
        modified = ''
        try:
            if hasattr(f, 'last_write_time') and f.last_write_time:
                modified = datetime.fromtimestamp(f.last_write_time).isoformat()
        except Exception:
            pass
        entries.append({"name": f.filename, "is_dir": f.isDirectory, "size": f.file_size, "modified": modified})
    conn_smb.close()
    return entries

def _browse_gdrive(cfg, folder_id):
    service = _gdrive_service(cfg)

    current_id = folder_id if folder_id and folder_id not in ('/', '') else (cfg['remote_path'] or 'root')
    is_drive = current_id != 'root' and _gdrive_is_drive_id(service, current_id)

    entries = []
    page_token = None
    try:
        for _ in range(5):  # tối đa 5 trang x 1000 = 5000 mục
            kwargs = {
                "fields": "nextPageToken, files(id, name, mimeType, size, modifiedTime, thumbnailLink)",
                "pageSize": 1000,
                "orderBy": "folder,name",
                "includeItemsFromAllDrives": True,
                "supportsAllDrives": True,
            }
            if page_token:
                kwargs["pageToken"] = page_token
            if is_drive:
                # Root of the storage is a Shared Drive (Team Drive): list top-level
                # items with corpora='drive' + driveId.
                kwargs["corpora"] = 'drive'
                kwargs["driveId"] = current_id
                kwargs["q"] = "'root' in parents and trashed=false"
            else:
                kwargs["q"] = f"'{current_id}' in parents and trashed=false"

            results = service.files().list(**kwargs).execute()
            for f in results.get('files', []):
                is_dir = f['mimeType'] == 'application/vnd.google-apps.folder'
                entries.append({
                    "id": f['id'],
                    "name": f['name'],
                    "is_dir": is_dir,
                    "size": int(f.get('size', 0)) if not is_dir else 0,
                    "modified": f.get('modifiedTime', ''),
                    "thumbnail_link": (f.get('thumbnailLink', '') or '') if not is_dir else '',
                })
            page_token = results.get('nextPageToken')
            if not page_token:
                break
    except Exception as e:
        raise HTTPException(502, f"Google Drive list error: {str(e)}")

    return entries

# ─── Folder Permissions CRUD ────────────────────────────────────

@router.get("/departments")
def list_departments():
    rows = fetchall("SELECT id, name FROM departments ORDER BY name")
    return {"data": rows}

@router.get("/permissions/{config_id}")
def list_permissions(
    config_id: int,
    admin_code: str = Query(''),
    token: str = Query(''),
    role: str = Query('')
):
    _require_auth(admin_code, token, role)
    rows = fetchall("""
        SELECT sp.*, COALESCE(d.name, sp.department) AS department_name
        FROM storage_permissions sp
        LEFT JOIN departments d ON d.name = sp.department
        WHERE sp.storage_id=:sid ORDER BY sp.folder_path, sp.target_type DESC, sp.department
    """, {"sid": config_id})
    for r in rows:
        for k in ('can_read','can_write','can_edit','can_delete','allow_download','can_reshare','can_upload'):
            r[k] = bool(r.get(k, 0))
    return {"data": rows}

@router.post("/permissions")
def create_permission(
    body: dict,
    admin_code: str = Query(''),
    token: str = Query(''),
    role: str = Query('')
):
    _require_auth(admin_code, token, role)
    perm = body.get('permission', 'read')
    role_val = body.get('role', '')
    ec = body.get('employee_code', '')
    dept = body.get('department', '')
    # Determine target_type from the inputs
    if not role_val and not ec and not dept:
        tt = 'EVERYONE'
    elif dept and not role_val and not ec:
        tt = 'DEPARTMENT'
    else:
        tt = ''  # individual/role override
    
    # Use bool instead of int for PostgreSQL boolean columns
    can_read = True if perm in ('read', 'write') else False
    can_write = True if perm == 'write' else False
    can_edit = True if perm == 'write' else False
    can_delete = True if perm == 'write' else False
    can_upload = True if body.get('can_upload', perm == 'write') else False
    
    new_id = insert("""
        INSERT INTO storage_permissions
            (storage_id, folder_path, role, employee_code, department, permission,
             target_type, can_read, can_write, can_edit, can_delete, allow_download, can_reshare, can_upload)
        VALUES (:sid, :fp, :role, :ec, :dept, :perm,
                :tt, :cr, :cw, :ce, :cd, TRUE, FALSE, :cu) RETURNING id
    """, {
        "sid": body.get('storage_id'),
        "fp": body.get('folder_path', '/'),
        "role": role_val,
        "ec": ec,
        "dept": dept,
        "perm": perm,
        "tt": tt,
        "cr": can_read,
        "cw": can_write,
        "ce": can_edit,
        "cd": can_delete,
        "cu": can_upload,
    })
    return {"success": True, "id": new_id}

@router.post("/permissions/share")
def create_share_permission(
    body: dict = Body(...),
    admin_code: str = Query(''),
    token: str = Query(''),
    role: str = Query('')
):
    """Create or update permission for storage with granular control"""
    try:
        _require_auth(admin_code, token, role)
        storage_id = body.get('storage_id')
        folder_path = body.get('folder_path', '/')
        target_type = body.get('target_type', 'DEPARTMENT')
        department = body.get('department', '')
        employee_code = body.get('employee_code', '')
        perm_data = {
            'cr': bool(body.get('can_read', True)),
            'cw': bool(body.get('can_write', False)),
            'ce': bool(body.get('can_edit', False)),
            'cd': bool(body.get('can_delete', False)),
            'ad': bool(body.get('allow_download', True)),
            'crs': bool(body.get('can_reshare', False)),
            'cu': bool(body.get('can_upload', False)),
            'ea': body.get('expires_at') or None,
        }
        
        # 2. Tìm bản ghi hiện tại dựa trên mức độ phân quyền
        existing = None
        
        if target_type == 'EVERYONE':
            existing = fetchone(
                "SELECT id FROM storage_permissions WHERE storage_id=:sid AND folder_path=:fp AND target_type='EVERYONE'",
                {"sid": storage_id, "fp": folder_path}
            )
        elif target_type == 'DEPARTMENT':
            if not department:
                raise HTTPException(400, "Missing department for DEPARTMENT target")
            existing = fetchone(
                "SELECT id FROM storage_permissions WHERE storage_id=:sid AND folder_path=:fp AND target_type='DEPARTMENT' AND department=:dept",
                {"sid": storage_id, "fp": folder_path, "dept": department}
            )
        elif target_type in ('USER', 'INDIVIDUAL'):
            if not employee_code:
                raise HTTPException(400, "Missing employee_code for USER target")
            existing = fetchone(
                "SELECT id FROM storage_permissions WHERE storage_id=:sid AND folder_path=:fp AND target_type IN ('USER', 'INDIVIDUAL') AND employee_code=:ec",
                {"sid": storage_id, "fp": folder_path, "ec": employee_code}
            )

        # 3. Cập nhật hoặc Thêm mới (Không dùng updated_at)
        if existing:
            execute("""
                UPDATE storage_permissions SET
                    can_read=:cr, can_write=:cw, can_edit=:ce, can_delete=:cd,
                    allow_download=:ad, can_reshare=:crs, can_upload=:cu, expires_at=:ea
                WHERE id=:id
            """, {**perm_data, "id": existing['id']})
        else:
            execute("""
                INSERT INTO storage_permissions
                    (storage_id, folder_path, target_type, department, employee_code, role, permission,
                     can_read, can_write, can_edit, can_delete, allow_download, can_reshare, can_upload, expires_at)
                VALUES 
                    (:sid, :fp, :tt, :dept, :ec, '', 'custom',
                     :cr, :cw, :ce, :cd, :ad, :crs, :cu, :ea)
            """, {
                **perm_data,
                "sid": storage_id, "fp": folder_path, "tt": target_type,
                "dept": department if target_type == 'DEPARTMENT' else '',
                "ec": employee_code if target_type in ('USER', 'INDIVIDUAL') else ''
            })
        
        if target_type in ('USER', 'INDIVIDUAL'):
            target_label = f"Nhân viên {employee_code}"
        elif target_type == 'EVERYONE':
            target_label = 'Tất cả nhân viên'
        else:
            target_label = department
        
        return {"success": True, "message": f"Đã cập nhật quyền cho {target_label}"}
    
    except HTTPException:
        raise
    except Exception as e:
        import traceback
        print(f"[ERROR] create_share_permission failed: {str(e)}")
        print(traceback.format_exc())
        raise HTTPException(500, f"Database error: {str(e)}")

@router.put("/permissions/{perm_id}")
def update_permission(
    perm_id: int,
    body: dict = Body(...),
    admin_code: str = Query(''),
    token: str = Query(''),
    role: str = Query('')
):
    """Update granular permissions for an existing permission entry"""
    try:
        _require_auth(admin_code, token, role)
        existing = fetchone("SELECT id FROM storage_permissions WHERE id=:id", {"id": perm_id})
        if not existing:
            raise HTTPException(404, "Permission not found")
        
        fields = ['can_read','can_write','can_edit','can_delete','allow_download','can_reshare','can_upload','expires_at','folder_path']
        updates = {k: body[k] for k in fields if k in body}
        if not updates:
            raise HTTPException(400, "No fields to update")
        
        # Convert to bool for PostgreSQL boolean columns
        for k in ('can_read','can_write','can_edit','can_delete','allow_download','can_reshare','can_upload'):
            if k in updates:
                updates[k] = bool(updates[k])
        
        if 'expires_at' in updates and not updates['expires_at']:
            updates['expires_at'] = None
        
        set_clause = ", ".join(f"{k}=:{k}" for k in updates)
        params = {k: v for k, v in updates.items()}
        params['perm_id'] = perm_id
        
        execute(f"UPDATE storage_permissions SET {set_clause} WHERE id=:perm_id", params)
        return {"success": True}
    
    except HTTPException:
        raise
    except Exception as e:
        import traceback
        print(f"[ERROR] update_permission failed: {str(e)}")
        print(traceback.format_exc())
        raise HTTPException(500, f"Database error: {str(e)}")

@router.delete("/permissions/{perm_id}")
def delete_permission(
    perm_id: int,
    admin_code: str = Query(''),
    token: str = Query(''),
    role: str = Query('')
):
    _require_auth(admin_code, token, role)
    execute("DELETE FROM storage_permissions WHERE id=:id", {"id": perm_id})
    return {"success": True}

# ─── Permission Check Helper ────────────────────────────────────

def _check_folder_permission(storage_id, folder_path, user_code, user_role, force_check=False):
    """Check if user has permission to access the folder.
    
    Permission check order (most general to most specific):
    1. EVERYONE permission
    2. DEPARTMENT permission (match user's department)
    3. ROLE permission (match user's role)
    4. EMPLOYEE permission (match specific employee_code)
    
    Folder path matching:
    - Exact match: folder_path = '/path'
    - Parent match: current path starts with folder_path
    - Root permission: folder_path = '/' grants access to all
    """
    folder_path = folder_path.replace('\\', '/').rstrip('/') or '/'
    
    # 1. Admin & Head luôn có quyền (trừ scope=mine: chỉ cloud của chính user)
    if user_role in ('admin', 'head') and not force_check:
        return True
        
    # 2. Nếu storage chưa thiết lập bất kỳ permission nào -> Mặc định mở
    row = fetchone("SELECT COUNT(*) AS cnt FROM storage_permissions WHERE storage_id=:id", {"id": storage_id})
    if not row or row["cnt"] == 0:
        return not force_check
    
    user_dept = ''
    if user_code:
        emp = fetchone("SELECT department FROM employees WHERE employee_code=:code", {"code": user_code})
        if emp and emp.get('department'):
            user_dept = emp['department']
    
    now_str = datetime.now().strftime('%Y-%m-%d %H:%M:%S')
    
    # Fixed: Use CAST for safe TEXT comparison (expires_at can be NULL or empty string)
    row = fetchone("""
        SELECT can_read FROM storage_permissions
        WHERE storage_id = :sid
          AND (
            target_type = 'EVERYONE'
            OR (target_type = 'DEPARTMENT' AND department = :dept AND :dept != '')
            OR (target_type = '' AND role = :role AND :role != '')
            OR (target_type IN ('', 'USER', 'INDIVIDUAL') AND employee_code = :code AND :code != '')
            OR (target_type = '' AND department = '' AND role = '' AND employee_code = '')
          )
          AND (:fp = folder_path OR LOWER(:fp2) LIKE LOWER(folder_path || '/%') OR folder_path = '/')
          AND (
            expires_at IS NULL 
            OR CAST(expires_at AS TEXT) = '' 
            OR CAST(expires_at AS TIMESTAMP) > CAST(:now AS TIMESTAMP)
          )
        ORDER BY
          CASE
            WHEN employee_code != '' THEN 3
            WHEN role != '' THEN 2
            WHEN target_type = 'DEPARTMENT' THEN 1
            WHEN target_type = 'EVERYONE' THEN 0
            ELSE 4
          END DESC,
          length(folder_path) DESC
        LIMIT 1
    """, {
        "sid": storage_id, 
        "dept": user_dept, 
        "role": user_role or '', 
        "code": user_code or '',
        "fp": folder_path, 
        "fp2": folder_path, 
        "now": now_str
    })
    
    if not row:
        return False
    return bool(row.get('can_read', 0))


def _check_share_access(config_id, file_path, user_code, user_role):
    """Check whether the current user is allowed to access a file via a share.

    ALL  -> any authenticated user.
    DEPT -> authenticated user whose department matches the share's department.
    USER -> authenticated user whose employee_code is listed in the share.
    PUBLIC -> handled separately via token, not here.

    Folder shares (item_type='folder') grant access to every file nested inside
    the shared folder (inherited permission).

    Returns the matching share row or None.
    """
    if not user_code:
        return None
    now_str = datetime.now().strftime('%Y-%m-%d %H:%M:%S')
    shares = fetchall("""
        SELECT * FROM document_shares
        WHERE config_id=:sid AND share_type IN ('ALL','DEPT','USER')
          AND (expires_at IS NULL OR expires_at = '' OR expires_at > :now)
        ORDER BY expires_at DESC
    """, {"sid": config_id, "now": now_str})
    if not shares:
        return None

    target = _norm_path(file_path)
    for s in shares:
        if s.get('item_type', 'file') == 'folder':
            root = _norm_path(s.get('file_path', ''))
            if not _path_within(root, target):
                continue
        elif s.get('file_path') != file_path:
            continue

        if s['share_type'] == 'ALL':
            return s
        if s['share_type'] == 'DEPT':
            emp = fetchone("SELECT department FROM employees WHERE employee_code=:code", {"code": user_code})
            user_dept = (emp['department'] or '') if emp else ''
            dept = fetchone("SELECT name FROM departments WHERE id=:id", {"id": s['department_id']})
            if dept and dept['name'] == user_dept:
                return s
        if s['share_type'] == 'USER':
            granted = {c.strip() for c in (s.get('employee_code') or '').split(',') if c.strip()}
            if user_code in granted:
                return s
    return None


def _norm_path(p: str) -> str:
    """Normalize a storage path to '/'-separated absolute form."""
    p = (p or '').strip().replace('\\', '/')
    if not p:
        return '/'
    if not p.startswith('/'):
        p = '/' + p
    return os.path.normpath(p)


def _path_within(root: str, target: str) -> bool:
    """True when `target` equals `root` or lives strictly inside `root`.

    A path can never 'escape' above the root because traversal is resolved
    with normpath before the prefix comparison.
    """
    root = _norm_path(root)
    target = _norm_path(target)
    if root == '/':
        return True
    return target == root or target.startswith(root.rstrip('/') + '/')


def _gdrive_service(cfg):
    """Build a Google Drive service object from a storage config (tái sử dụng token & discovery)."""
    global _GDRIVE_DISCOVERY_DOC
    creds = _get_gdrive_creds(cfg)
    try:
        with _GDRIVE_DISCOVERY_LOCK:
            doc = _GDRIVE_DISCOVERY_DOC
        if doc is not None:
            try:
                from googleapiclient.discovery import build_from_document
                return build_from_document(doc, credentials=creds)
            except Exception:
                pass
        service = build('drive', 'v3', credentials=creds, cache_discovery=False)
        try:
            schema = getattr(service, '_resourceDesc', None)
            if schema:
                with _GDRIVE_DISCOVERY_LOCK:
                    _GDRIVE_DISCOVERY_DOC = json.dumps(schema)
        except Exception:
            pass
        return service
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(502, f"Google Drive auth error: {str(e)}")


def _gdrive_is_drive_id(service, node_id: str) -> bool:
    """True when `node_id` is a Shared Drive ID (not a folder/file ID).

    Shared Drive IDs (Team Drive) must be handled with `corpora='drive'` +
    `driveId`, while regular folder IDs use `'<id>' in parents`.
    """
    if not node_id or node_id == 'root':
        return False
    cached = _DRIVE_ID_CACHE.get(node_id)
    if cached is not None:
        return cached
    try:
        service.drives().get(driveId=node_id).execute()
        result = True
    except Exception:
        result = False
    if len(_DRIVE_ID_CACHE) > 1000:
        _DRIVE_ID_CACHE.clear()
    _DRIVE_ID_CACHE[node_id] = result
    return result


def _gdrive_drive_root_folder_id(service, drive_id: str):
    """Return the root folder ID of a Shared Drive.

    The Drive API has no direct method for this, but the `parents` of any
    top-level item ('root' in parents) equals the drive's root folder ID.
    Returns None when the drive is empty or the lookup fails.
    """
    try:
        results = service.files().list(
            corpora='drive',
            driveId=drive_id,
            includeItemsFromAllDrives=True,
            supportsAllDrives=True,
            q="'root' in parents",
            pageSize=1,
            fields="files(parents)"
        ).execute()
        files = results.get('files', [])
        if files and files[0].get('parents'):
            return files[0]['parents'][0]
    except Exception:
        pass
    return None


def _gdrive_folder_within(cfg, root_folder_id: str, folder_id: str) -> bool:
    """True when `folder_id` is `root_folder_id` or a descendant of it.

    Walks the `parents` chain up to the drive root, so a guest can never
    browse an arbitrary folder id that lives outside the shared folder.
    Works for both regular folders and Shared Drive roots (matched by driveId).
    """
    if not folder_id:
        return False
    root = (root_folder_id or '').strip() or (cfg.get('remote_path') or 'root')
    svc = _gdrive_service(cfg)

    if root != 'root' and _gdrive_is_drive_id(svc, root):
        # Root is a Shared Drive: any item inside it has this driveId.
        try:
            meta = svc.files().get(fileId=folder_id, fields="driveId", supportsAllDrives=True).execute()
            return meta.get('driveId') == root
        except Exception:
            return False

    current = folder_id
    seen = set()
    for _ in range(200):
        if current == root:
            return True
        if current in seen:
            return False
        seen.add(current)
        try:
            meta = svc.files().get(fileId=current, fields="parents", supportsAllDrives=True).execute()
        except Exception:
            return False
        parents = meta.get('parents') or []
        if not parents:
            return False
        current = parents[0]
    return False


def _check_download_allowed(storage_id, folder_path, user_code, user_role, force_check=False):
    """Check if user is allowed to download files from this folder"""
    folder_path = folder_path.replace('\\', '/').rstrip('/') or '/'
    if user_role in ('admin', 'head') and not force_check:
        return True
    now_str = datetime.now().strftime('%Y-%m-%d %H:%M:%S')
    user_dept = ''
    emp = fetchone("SELECT department FROM employees WHERE employee_code=:code", {"code": user_code})
    if emp:
        user_dept = emp['department'] or ''
    row = fetchone("""
        SELECT allow_download FROM storage_permissions
        WHERE storage_id=:sid
          AND (
            target_type='EVERYONE'
            OR (target_type='DEPARTMENT' AND department != '' AND department=:dept)
            OR (role=:role)
            OR (employee_code=:code)
          )
          AND (:fp = folder_path OR LOWER(:fp2) LIKE LOWER(folder_path || '/%') OR folder_path = '/')
          AND (expires_at IS NULL OR expires_at > :now)
        ORDER BY length(folder_path) DESC
        LIMIT 1
    """, {
        "sid": storage_id, "dept": user_dept, "role": user_role, "code": user_code,
        "fp": folder_path, "fp2": folder_path, "now": now_str
    })
    if not row:
        return True
    return bool(row['allow_download'])


# ─── Download File ──────────────────────────────────────────────

import io


def _content_disposition(filename: str, inline: bool = False) -> str:
    """Build RFC 5987 Content-Disposition header safe for non-ASCII filenames."""
    kind = 'inline' if inline else 'attachment'
    ascii_fallback = re.sub(
        r'["\\\r\n]', '_', (filename or 'download').encode('ascii', 'ignore').decode('ascii')
    ).strip()
    if not ascii_fallback:
        ascii_fallback = 'download'
    return f'{kind}; filename="{ascii_fallback}"; filename*=UTF-8\'\'{quote(filename or "download")}'


def _parse_byte_range(range_header: Optional[str], file_size: Optional[int]):
    """Parse HTTP Range header ('bytes=start-end'). Returns (start, end) or None.

    Raises HTTPException(416) when out of bounds. Multi-range falls back to None (200).
    """
    if not range_header or file_size is None or file_size <= 0:
        return None
    header = range_header.strip()
    if not header.lower().startswith('bytes=') or ',' in header:
        return None
    m = re.match(r'^bytes=(\d*)-(\d*)$', header, re.IGNORECASE)
    if not m:
        return None
    start_s, end_s = m.group(1), m.group(2)
    if not start_s and not end_s:
        return None
    if not start_s:
        suffix = int(end_s)
        if suffix <= 0:
            raise HTTPException(416, detail="Requested range not satisfiable", headers={"Content-Range": f"bytes */{file_size}"})
        start = max(0, file_size - suffix)
        end = file_size - 1
    else:
        start = int(start_s)
        end = int(end_s) if end_s else file_size - 1
    if start >= file_size:
        raise HTTPException(416, detail="Requested range not satisfiable", headers={"Content-Range": f"bytes */{file_size}"})
    end = min(end, file_size - 1)
    if start < 0 or start > end:
        raise HTTPException(416, detail="Requested range not satisfiable", headers={"Content-Range": f"bytes */{file_size}"})
    return start, end


def _verify_download_access(config_id: int, file_path: str, user_code: str, user_role: str, scope: str = ''):
    mine = scope == 'mine'
    active_sql = "" if (user_role in ('admin', 'head') and not mine) else "AND is_active = TRUE"
    cfg = fetchone(f"SELECT * FROM storage_config WHERE id=:id {active_sql}", {"id": config_id})
    if not cfg:
        raise HTTPException(404, "Storage not found or inactive")

    folder_path = os.path.dirname(file_path).replace('\\', '/')
    allowed = _check_folder_permission(config_id, folder_path, user_code, user_role, force_check=mine)
    share_grant = None if mine else _check_share_access(config_id, file_path, user_code, user_role)
    if not allowed and share_grant is None:
        raise HTTPException(403, "No permission to access this file")
    download_allowed = _check_download_allowed(config_id, folder_path, user_code, user_role, force_check=mine)
    if not download_allowed and share_grant is None:
        raise HTTPException(403, "Download not allowed for this file")
    return cfg


@router.get("/download")
def download_file(
    request: Request,
    config_id: int = Query(...),
    file_path: str = Query(...),
    file_id: str = Query(''),
    user_code: str = Query(''),
    user_role: str = Query('user'),
    inline: bool = Query(False),
    disposition: str = Query(''),
    scope: str = Query(''),
):
    logging.info(f"[DOWNLOAD] config_id={config_id}, file_path={file_path}")
    cfg = _verify_download_access(config_id, file_path, user_code, user_role, scope=scope)
    is_inline = bool(inline or disposition == 'inline')
    range_header = request.headers.get('range')

    try:
        return _stream_storage_file(
            cfg,
            file_path,
            file_id=file_id,
            inline=is_inline,
            range_header=range_header,
        )
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(502, f"Download error: {str(e)}")


@router.head("/download")
def head_download_file(
    config_id: int = Query(...),
    file_path: str = Query(...),
    file_id: str = Query(''),
    user_code: str = Query(''),
    user_role: str = Query('user'),
    inline: bool = Query(False),
    disposition: str = Query(''),
    scope: str = Query(''),
):
    cfg = _verify_download_access(config_id, file_path, user_code, user_role, scope=scope)
    is_inline = bool(inline or disposition == 'inline')
    try:
        return _head_storage_file(cfg, file_path, file_id=file_id, inline=is_inline)
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(502, f"Head error: {str(e)}")


# ─── Thumbnail (on-the-fly resize cho card ảnh) ────────────────

_IMAGE_EXTS = ('jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'bmp', 'ico', 'avif', 'tif', 'tiff')
_THUMB_CACHE_MAX_AGE = 604800  # 7 ngày — URL chứa file_id/size, nội dung ổn định


def _guess_mime(filename: str) -> str:
    mime, _ = mimetypes.guess_type(filename)
    return mime or 'application/octet-stream'


def _serve_thumbnail(
    cfg,
    file_path: str,
    file_id: str = '',
    size: int = 400,
    thumb_link: str = '',
    if_none_match: str = '',
):
    """Trả về ảnh thumbnail (có cache đĩa, singleflight lock, ETag/304, Google thumbnailLink)."""
    ext = file_path.rsplit('.', 1)[-1].lower() if '.' in file_path else ''
    if ext not in _IMAGE_EXTS:
        raise HTTPException(415, "Not an image file")

    size = max(64, min(int(size or 400), 2048))
    config_id = cfg['id']
    cache_key = hashlib.sha256(
        f"{config_id}|{file_id or file_path}|{size}".encode()
    ).hexdigest()
    etag = f'"{cache_key[:16]}"'
    cache_headers = {
        "Cache-Control": f"public, max-age={_THUMB_CACHE_MAX_AGE}",
        "ETag": etag,
    }
    cache_file = os.path.join(_THUMB_CACHE_DIR, cache_key)

    def _detect_cached_mime(path: str) -> str:
        try:
            with open(path, 'rb') as _f:
                head = _f.read(8)
            return 'image/png' if head == b'\x89PNG\r\n\x1a\n' else 'image/jpeg'
        except Exception:
            return 'image/jpeg'

    if os.path.isfile(cache_file) and os.path.getsize(cache_file) > 0:
        if if_none_match and etag in if_none_match:
            return Response(status_code=304, headers=cache_headers)
        return FileResponse(cache_file, media_type=_detect_cached_mime(cache_file), headers=cache_headers)

    def _store_cache(content: bytes):
        tmp = cache_file + f".tmp.{os.getpid()}.{_threading.get_ident()}"
        try:
            os.makedirs(_THUMB_CACHE_DIR, exist_ok=True)
            with open(tmp, 'wb') as _f:
                _f.write(content)
            os.replace(tmp, cache_file)
        except Exception:
            try:
                if os.path.exists(tmp):
                    os.remove(tmp)
            except Exception:
                pass

    lock = _acquire_thumb_lock(cache_key)
    try:
        with lock:
            # Kiểm tra lại cache đĩa sau khi đợi singleflight lock
            if os.path.isfile(cache_file) and os.path.getsize(cache_file) > 0:
                if if_none_match and etag in if_none_match:
                    return Response(status_code=304, headers=cache_headers)
                return FileResponse(cache_file, media_type=_detect_cached_mime(cache_file), headers=cache_headers)

            # Google Drive: dùng thumbnailLink có sẵn (Google đã resize) qua pooled session
            if cfg['type'] == 'gdrive' and ext not in ('svg',):
                link = (thumb_link or '').strip()
                if not link and file_id:
                    try:
                        svc = _gdrive_service(cfg)
                        meta = svc.files().get(
                            fileId=file_id, fields="thumbnailLink", supportsAllDrives=True
                        ).execute()
                        link = meta.get('thumbnailLink', '') or ''
                    except Exception:
                        link = ''
                if link.startswith('https://') and 'googleusercontent.com' in link:
                    sized = re.sub(r'=s\d+', f'=s{size}', link)
                    if '=s' not in sized:
                        sized = sized + f'=s{size}'
                    try:
                        sess = _get_gdrive_http_session()
                        r = sess.get(sized, headers={'User-Agent': 'Mozilla/5.0'}, timeout=15)
                        if r.status_code in (401, 403):
                            tok = _get_gdrive_token(cfg)
                            r = sess.get(
                                sized,
                                headers={'User-Agent': 'Mozilla/5.0', 'Authorization': f'Bearer {tok}'},
                                timeout=15,
                            )
                        if r.status_code == 200 and r.content:
                            content = r.content
                            _store_cache(content)
                            _maybe_prune_caches()
                            mime_g = 'image/png' if content[:8] == b'\x89PNG\r\n\x1a\n' else 'image/jpeg'
                            return Response(content=content, media_type=mime_g, headers=cache_headers)
                    except Exception:
                        pass  # rơi xuống đường tải file gốc + resize

            try:
                data = _get_file_bytes(cfg, file_path, file_id)
            except HTTPException:
                raise
            except Exception as e:
                raise HTTPException(502, f"Thumbnail read error: {str(e)}")

            mime = _guess_mime(file_path)

            # SVG (vector) và GIF (animated): gửi nguyên file, không resize.
            if ext in ('svg', 'gif'):
                return Response(content=data, media_type=mime, headers=cache_headers)

            try:
                from PIL import Image
                import io as _io
                img = Image.open(_io.BytesIO(data))
                img.load()
                img.thumbnail((size, size), Image.Resampling.LANCZOS)

                out = _io.BytesIO()
                if img.mode in ('RGBA', 'LA', 'P'):
                    if img.mode == 'P' and 'transparency' not in img.info:
                        img = img.convert('RGB')
                    else:
                        img = img.convert('RGBA')
                    out_mime = 'image/png'
                    img.save(out, format='PNG', optimize=True)
                else:
                    if img.mode != 'RGB':
                        img = img.convert('RGB')
                    out_mime = 'image/jpeg'
                    img.save(out, format='JPEG', quality=82, optimize=True, progressive=True)
                out.seek(0)
                content = out.getvalue()
                _store_cache(content)
                _maybe_prune_caches()
                return Response(content=content, media_type=out_mime, headers=cache_headers)
            except ImportError:
                return Response(content=data, media_type=mime, headers=cache_headers)
            except Exception:
                return Response(content=data, media_type=mime, headers=cache_headers)
    finally:
        _release_thumb_lock(cache_key)


@router.get("/thumbnail")
def file_thumbnail(
    request: Request,
    config_id: int = Query(...),
    file_path: str = Query(...),
    file_id: str = Query(''),
    user_code: str = Query(''),
    user_role: str = Query('user'),
    size: int = Query(400),
    thumb_link: str = Query(''),
):
    """Trả về ảnh thumbnail (đã resize) cho file ảnh từ SMB/FTP/GDrive."""
    cfg = fetchone("SELECT * FROM storage_config WHERE id=:id", {"id": config_id})
    if not cfg:
        raise HTTPException(404, "Storage not found")

    folder_path = os.path.dirname(file_path).replace('\\', '/')
    if not _check_folder_permission(config_id, folder_path, user_code, user_role):
        raise HTTPException(403, "No permission to access this file")

    return _serve_thumbnail(
        cfg,
        file_path,
        file_id=file_id,
        size=size,
        thumb_link=thumb_link,
        if_none_match=request.headers.get('if-none-match', ''),
    )


class _StreamAborted(Exception):
    pass


def _stream_storage_file(
    cfg,
    file_path: str,
    file_id: str = '',
    filename_override: str = '',
    inline: bool = False,
    range_header: Optional[str] = None,
    extra_headers: Optional[dict] = None,
):
    """Stream file trực tiếp từ FTP/SMB/Google Drive (không buffer toàn bộ RAM, hỗ trợ Range/206)."""
    if cfg['type'] == 'ftp':
        return _download_ftp(
            cfg, file_path, filename_override=filename_override, inline=inline,
            range_header=range_header, extra_headers=extra_headers,
        )
    if cfg['type'] == 'smb':
        return _download_smb(
            cfg, file_path, filename_override=filename_override, inline=inline,
            range_header=range_header, extra_headers=extra_headers,
        )
    if cfg['type'] == 'gdrive':
        return _download_gdrive(
            cfg, file_path, file_id=file_id, filename_override=filename_override,
            inline=inline, range_header=range_header, extra_headers=extra_headers,
        )
    raise HTTPException(400, f"Unsupported storage type: {cfg['type']}")


def _head_storage_file(
    cfg,
    file_path: str,
    file_id: str = '',
    filename_override: str = '',
    inline: bool = False,
    extra_headers: Optional[dict] = None,
):
    """Trả về header Content-Length / Accept-Ranges / Content-Disposition mà không tải nội dung file."""
    filename = filename_override or os.path.basename(file_path) or 'download'
    mime_type = _guess_mime(filename)
    headers = {
        "Content-Disposition": _content_disposition(filename, inline=inline),
        "Accept-Ranges": "bytes",
        "Cache-Control": "no-cache, no-transform",
            "X-Accel-Buffering": "no",
        "X-Content-Type-Options": "nosniff",
    }

    if cfg['type'] == 'smb':
        try:
            from smb.SMBConnection import SMBConnection
        except ImportError:
            raise HTTPException(502, "SMB library not installed")
        conn_smb = SMBConnection(cfg['username'], cfg['password'], 'goldenfarm', cfg['host'], domain=cfg.get('domain', ''))
        if not conn_smb.connect(cfg['host'], cfg['port'] or 445):
            raise HTTPException(502, "Cannot connect to SMB server")
        try:
            share, _smb_base = _smb_share_base(cfg)
            if not share:
                raise HTTPException(400, "Remote Path / Share name is required")
            smb_path = _smb_path(cfg, file_path)[1]
            try:
                attrs = conn_smb.getAttributes(share, smb_path)
            except Exception as e:
                raise HTTPException(404, "Không tìm thấy file trên SMB")
            headers["Content-Length"] = str(int(getattr(attrs, 'file_size', 0) or 0))
        finally:
            try:
                conn_smb.close()
            except Exception:
                pass
    elif cfg['type'] == 'ftp':
        ftp = ftplib.FTP()
        try:
            ftp.connect(cfg['host'], cfg['port'] or 21, timeout=15)
            ftp.login(cfg['username'] or 'anonymous', cfg['password'] or '')
            ftp.voidcmd('TYPE I')
            base = cfg['remote_path'] or '/'
            full_path = os.path.join(base, file_path.lstrip('/')).replace('\\', '/')
            try:
                sz = ftp.size(full_path)
            except Exception:
                sz = None
            if sz is not None:
                headers["Content-Length"] = str(int(sz))
            else:
                headers.pop("Accept-Ranges", None)
        except HTTPException:
            raise
        except Exception as e:
            raise HTTPException(404, "Không tìm thấy file trên SMB")
        finally:
            try:
                ftp.quit()
            except Exception:
                try:
                    ftp.close()
                except Exception:
                    pass
    elif cfg['type'] == 'gdrive':
        fid = (file_id or '').strip() or file_path.split('/')[0]
        meta = _gdrive_fetch_meta(cfg, fid)
        filename = filename_override or meta.get('name', 'download')
        raw_mime = meta.get('mimeType', 'application/octet-stream')
        if raw_mime.startswith('application/vnd.google-apps.'):
            export_mime = _GDRIVE_EXPORT_MIME.get(raw_mime)
            if not export_mime:
                raise HTTPException(400, f"Google native format chưa được hỗ trợ xuất: {raw_mime}")
            ext_suffix = _GDRIVE_EXPORT_EXT.get(raw_mime, '')
            if ext_suffix and not filename.lower().endswith(ext_suffix):
                filename = f"{filename}{ext_suffix}"
            mime_type = export_mime
            headers.pop("Accept-Ranges", None)
        else:
            mime_type = raw_mime
            if meta.get('size') is not None:
                headers["Content-Length"] = str(int(meta['size']))
        headers["Content-Disposition"] = _content_disposition(filename, inline=inline)
    else:
        raise HTTPException(400, f"Unsupported storage type: {cfg['type']}")

    if extra_headers:
        headers.update(extra_headers)
    return Response(status_code=200, media_type=mime_type, headers=headers)


def _download_ftp(
    cfg,
    file_path: str,
    filename_override: str = '',
    inline: bool = False,
    range_header: Optional[str] = None,
    extra_headers: Optional[dict] = None,
):
    ftp = ftplib.FTP()
    try:
        ftp.connect(cfg['host'], cfg['port'] or 21, timeout=15)
        ftp.login(cfg['username'] or 'anonymous', cfg['password'] or '')
        ftp.voidcmd('TYPE I')
    except Exception as e:
        try:
            ftp.close()
        except Exception:
            pass
        raise HTTPException(502, f"Cannot connect to FTP server: {str(e)}")

    base = cfg['remote_path'] or '/'
    full_path = os.path.join(base, file_path.lstrip('/')).replace('\\', '/')
    try:
        file_size = ftp.size(full_path)
    except Exception:
        file_size = None

    try:
        byte_range = _parse_byte_range(range_header, file_size)
    except HTTPException:
        try:
            ftp.quit()
        except Exception:
            ftp.close()
        raise

    start = byte_range[0] if byte_range else 0
    end = byte_range[1] if byte_range else (file_size - 1 if file_size else None)
    length = (end - start + 1) if (byte_range is not None) else file_size

    filename = filename_override or os.path.basename(file_path) or 'download'
    mime_type = _guess_mime(filename)

    headers = {
        "Content-Disposition": _content_disposition(filename, inline=inline),
        "Cache-Control": "no-cache, no-transform",
            "X-Accel-Buffering": "no",
        "X-Content-Type-Options": "nosniff",
    }
    if file_size is not None:
        headers["Accept-Ranges"] = "bytes"
    if length is not None:
        headers["Content-Length"] = str(length)
    if byte_range is not None and file_size is not None:
        headers["Content-Range"] = f"bytes {start}-{end}/{file_size}"
    if extra_headers:
        headers.update(extra_headers)

    if file_size == 0:
        try:
            ftp.quit()
        except Exception:
            ftp.close()
        return Response(content=b'', status_code=200, media_type=mime_type, headers=headers)

    try:
        sock = ftp.transfercmd(f'RETR {full_path}', rest=start if start > 0 else None)
    except ftplib.error_perm as e:
        try:
            ftp.quit()
        except Exception:
            ftp.close()
        if '550' in str(e):
            raise HTTPException(404, "Không tìm thấy file trên SMB")
        raise HTTPException(502, f"FTP error: {str(e)}")
    except Exception as e:
        try:
            ftp.close()
        except Exception:
            pass
        raise HTTPException(502, f"FTP transfer error: {str(e)}")

    def iter_ftp():
        remaining = length
        completed_full = False
        try:
            while remaining is None or remaining > 0:
                to_read = 131072 if remaining is None else min(131072, remaining)
                chunk = sock.recv(to_read)
                if not chunk:
                    if remaining is None:
                        completed_full = True
                    break
                if remaining is not None:
                    remaining -= len(chunk)
                    if remaining <= 0 and byte_range is None:
                        completed_full = True
                yield chunk
        finally:
            try:
                sock.close()
            except Exception:
                pass
            if completed_full:
                try:
                    ftp.voidresp()
                except Exception:
                    pass
                try:
                    ftp.quit()
                except Exception:
                    try:
                        ftp.close()
                    except Exception:
                        pass
            else:
                try:
                    ftp.close()
                except Exception:
                    pass

    return StreamingResponse(
        iter_ftp(),
        status_code=206 if byte_range is not None else 200,
        media_type=mime_type,
        headers=headers,
    )


def _download_smb(
    cfg,
    file_path: str,
    filename_override: str = '',
    inline: bool = False,
    range_header: Optional[str] = None,
    extra_headers: Optional[dict] = None,
):
    try:
        from smb.SMBConnection import SMBConnection
    except ImportError:
        raise HTTPException(502, "SMB library not installed")

    conn_smb = SMBConnection(cfg['username'], cfg['password'], 'goldenfarm', cfg['host'], domain=cfg.get('domain', ''))
    connected = conn_smb.connect(cfg['host'], cfg['port'] or 445)
    if not connected:
        raise HTTPException(502, "Cannot connect to SMB server")

    share, _smb_base = _smb_share_base(cfg)
    if not share:
        conn_smb.close()
        raise HTTPException(400, "Remote Path / Share name is required")

    smb_path = _smb_path(cfg, file_path)[1]
    try:
        attrs = conn_smb.getAttributes(share, smb_path)
    except Exception as e:
        conn_smb.close()
        raise HTTPException(404, "Không tìm thấy file trên SMB")

    file_size = int(getattr(attrs, 'file_size', 0) or 0)
    try:
        byte_range = _parse_byte_range(range_header, file_size)
    except HTTPException:
        conn_smb.close()
        raise

    start = byte_range[0] if byte_range else 0
    end = byte_range[1] if byte_range else max(0, file_size - 1)
    length = (end - start + 1) if byte_range is not None else file_size

    filename = filename_override or os.path.basename(file_path) or 'download'
    mime_type = _guess_mime(filename)

    headers = {
        "Content-Disposition": _content_disposition(filename, inline=inline),
        "Content-Length": str(length),
        "Accept-Ranges": "bytes",
        "Cache-Control": "no-cache, no-transform",
            "X-Accel-Buffering": "no",
        "X-Content-Type-Options": "nosniff",
    }
    if byte_range is not None:
        headers["Content-Range"] = f"bytes {start}-{end}/{file_size}"
    if extra_headers:
        headers.update(extra_headers)

    if file_size == 0:
        conn_smb.close()
        return Response(content=b'', status_code=200, media_type=mime_type, headers=headers)

    q = queue.Queue(maxsize=16)
    cancel_event = _threading.Event()
    err_box = [None]

    class _QueueWriter:
        def write(self, data: bytes):
            if cancel_event.is_set():
                raise _StreamAborted()
            if not data:
                return 0
            mv = bytes(data)
            while not cancel_event.is_set():
                try:
                    q.put(mv, timeout=0.5)
                    return len(mv)
                except queue.Full:
                    continue
            raise _StreamAborted()

    def _worker():
        try:
            conn_smb.retrieveFileFromOffset(
                share, smb_path, _QueueWriter(), offset=start, max_length=length
            )
        except _StreamAborted:
            pass
        except Exception as exc:
            if not cancel_event.is_set():
                err_box[0] = exc
        finally:
            try:
                conn_smb.close()
            except Exception:
                pass
            while not cancel_event.is_set():
                try:
                    q.put(None, timeout=0.5)
                    break
                except queue.Full:
                    continue
            if cancel_event.is_set():
                try:
                    q.put_nowait(None)
                except queue.Full:
                    pass

    def iter_smb():
        t = _threading.Thread(target=_worker, daemon=True)
        t.start()
        try:
            while True:
                chunk = q.get()
                if chunk is None:
                    if err_box[0] is not None:
                        logging.error(f"[DOWNLOAD SMB] stream error for {file_path}: {err_box[0]}")
                    break
                yield chunk
        finally:
            cancel_event.set()
            while not q.empty():
                try:
                    q.get_nowait()
                except queue.Empty:
                    break

    return StreamingResponse(
        iter_smb(),
        status_code=206 if byte_range is not None else 200,
        media_type=mime_type,
        headers=headers,
    )


_GDRIVE_EXPORT_MIME = {
    'application/vnd.google-apps.document': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',  # docx
    'application/vnd.google-apps.spreadsheet': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',    # xlsx
    'application/vnd.google-apps.presentation': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',  # pptx
    'application/vnd.google-apps.drawing': 'image/png',
    'application/vnd.google-apps.form': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
}

_GDRIVE_EXPORT_EXT = {
    'application/vnd.google-apps.document': '.docx',
    'application/vnd.google-apps.spreadsheet': '.xlsx',
    'application/vnd.google-apps.presentation': '.pptx',
    'application/vnd.google-apps.drawing': '.png',
    'application/vnd.google-apps.form': '.xlsx',
}


def _gdrive_fetch_meta(cfg, file_id: str) -> dict:
    """Lấy metadata (name, mimeType, size) qua pooled session với cached token."""
    token = _get_gdrive_token(cfg)
    sess = _get_gdrive_http_session()
    url = f"https://www.googleapis.com/drive/v3/files/{file_id}"
    params = {"fields": "name,mimeType,size", "supportsAllDrives": "true"}
    resp = sess.get(url, params=params, headers={"Authorization": f"Bearer {token}"}, timeout=15)
    if resp.status_code == 401:
        _gdrive_creds_cache_clear(cfg.get('id'))
        token = _get_gdrive_token(cfg)
        resp = sess.get(url, params=params, headers={"Authorization": f"Bearer {token}"}, timeout=15)
    if resp.status_code == 404:
        raise HTTPException(404, "File not found on Google Drive")
    if resp.status_code >= 400:
        raise HTTPException(502, f"Google Drive metadata error: HTTP {resp.status_code}")
    return resp.json()


def _gdrive_download_stream(service, file_id):
    """Fetch file bytes from Google Drive using the server-side service account.

    Regular files use alt=media; Google-native formats (Docs/Sheets/Slides)
    cannot use alt=media and must be exported to a standard Office MIME type.

    Returns (filename, mime_type, BytesIO).
    """
    meta = service.files().get(fileId=file_id, fields="name, mimeType", supportsAllDrives=True).execute()
    filename = meta.get('name', 'download')
    mime = meta.get('mimeType', 'application/octet-stream')
    buf = io.BytesIO()

    if mime.startswith('application/vnd.google-apps.'):
        export_mime = _GDRIVE_EXPORT_MIME.get(mime)
        if not export_mime:
            raise HTTPException(400, f"Google native format chưa được hỗ trợ xuất: {mime}")
        buf.write(service.files().export(fileId=file_id, mimeType=export_mime, supportsAllDrives=True).execute())
        mime = export_mime
    else:
        from googleapiclient.http import MediaIoBaseDownload
        dl = MediaIoBaseDownload(buf, service.files().get_media(fileId=file_id, supportsAllDrives=True))
        done = False
        while not done:
            _, done = dl.next_chunk()

    buf.seek(0)
    return filename, mime, buf


def _download_gdrive(
    cfg,
    file_path: str,
    file_id: str = '',
    filename_override: str = '',
    inline: bool = False,
    range_header: Optional[str] = None,
    extra_headers: Optional[dict] = None,
):
    if not _GOOGLE_AVAILABLE:
        raise HTTPException(502, "Google libraries not installed")

    fid = (file_id or '').strip() or file_path.split('/')[0]
    meta = _gdrive_fetch_meta(cfg, fid)
    filename = filename_override or meta.get('name', 'download')
    mime_type = meta.get('mimeType', 'application/octet-stream')
    raw_size = meta.get('size')
    file_size = int(raw_size) if raw_size is not None else None

    token = _get_gdrive_token(cfg)
    sess = _get_gdrive_http_session()

    if mime_type.startswith('application/vnd.google-apps.'):
        export_mime = _GDRIVE_EXPORT_MIME.get(mime_type)
        if not export_mime:
            raise HTTPException(400, f"Google native format chưa được hỗ trợ xuất: {mime_type}")
        ext_suffix = _GDRIVE_EXPORT_EXT.get(mime_type, '')
        if ext_suffix and not filename.lower().endswith(ext_suffix):
            filename = f"{filename}{ext_suffix}"
        mime_type = export_mime
        resp = sess.get(
            f"https://www.googleapis.com/drive/v3/files/{fid}/export",
            params={"mimeType": export_mime},
            headers={"Authorization": f"Bearer {token}"},
            stream=True,
            timeout=(15, 300),
        )
        if resp.status_code >= 400:
            code = resp.status_code
            resp.close()
            raise HTTPException(404 if code == 404 else 502, f"Google Drive export error: HTTP {code}")
        headers = {
            "Content-Disposition": _content_disposition(filename, inline=inline),
            "Cache-Control": "no-cache, no-transform",
            "X-Accel-Buffering": "no",
            "X-Content-Type-Options": "nosniff",
        }
        if resp.headers.get('Content-Length'):
            headers["Content-Length"] = resp.headers['Content-Length']
        if extra_headers:
            headers.update(extra_headers)

        def iter_export():
            try:
                for chunk in resp.iter_content(chunk_size=131072):
                    if chunk:
                        yield chunk
            finally:
                resp.close()

        return StreamingResponse(iter_export(), status_code=200, media_type=mime_type, headers=headers)

    byte_range = _parse_byte_range(range_header, file_size)
    req_headers = {"Authorization": f"Bearer {token}"}
    if byte_range is not None:
        start, end = byte_range
        req_headers["Range"] = f"bytes={start}-{end}"

    resp = sess.get(
        f"https://www.googleapis.com/drive/v3/files/{fid}",
        params={"alt": "media", "supportsAllDrives": "true"},
        headers=req_headers,
        stream=True,
        timeout=(15, 300),
    )
    if resp.status_code == 416:
        resp.close()
        raise HTTPException(416, detail="Requested range not satisfiable", headers={"Content-Range": f"bytes */{file_size or '*'}"})
    if resp.status_code >= 400:
        code = resp.status_code
        resp.close()
        raise HTTPException(404 if code == 404 else 502, f"Google Drive download error: HTTP {code}")

    headers = {
        "Content-Disposition": _content_disposition(filename, inline=inline),
        "Accept-Ranges": "bytes",
        "Cache-Control": "no-cache, no-transform",
            "X-Accel-Buffering": "no",
        "X-Content-Type-Options": "nosniff",
    }
    if resp.headers.get('Content-Length'):
        headers["Content-Length"] = resp.headers['Content-Length']
    elif byte_range is not None:
        headers["Content-Length"] = str(byte_range[1] - byte_range[0] + 1)
    elif file_size is not None:
        headers["Content-Length"] = str(file_size)

    if resp.status_code == 206:
        if resp.headers.get('Content-Range'):
            headers["Content-Range"] = resp.headers['Content-Range']
        elif byte_range is not None and file_size is not None:
            headers["Content-Range"] = f"bytes {byte_range[0]}-{byte_range[1]}/{file_size}"

    if extra_headers:
        headers.update(extra_headers)

    def iter_gdrive():
        try:
            for chunk in resp.iter_content(chunk_size=131072):
                if chunk:
                    yield chunk
        finally:
            resp.close()

    return StreamingResponse(
        iter_gdrive(),
        status_code=206 if resp.status_code == 206 else 200,
        media_type=mime_type,
        headers=headers,
    )

# ─── Test Endpoint ──────────────────────────────────────────────

@router.get("/test")
def test_download(
    config_id: int = Query(...),
    file_path: str = Query(...)
):
    print(f"[TEST] config_id={config_id}, file_path={file_path}")

    cfg = fetchone("SELECT * FROM storage_config WHERE id=:id", {"id": config_id})
    if not cfg:
        raise HTTPException(404, "Config not found")

    return {
        "success": True,
        "config": cfg,
        "file_path": file_path,
        "message": "Connection OK - check logs for full download flow"
    }


# ═══════════════════════════════════════════════════════════════
# ONLYOFFICE Document Server Integration
# ═══════════════════════════════════════════════════════════════

import hashlib
import hmac
import base64
import time as _time
import threading
import jwt as pyjwt

_ONLYOFFICE_URL = os.environ.get('ONLYOFFICE_URL', 'http://onlyoffice:80')
# Use relative path so DocsAPI loads through the same-origin frontend nginx
_ONLYOFFICE_PUBLIC_URL = os.environ.get('ONLYOFFICE_PUBLIC_URL', '/onlyoffice')
_ONLYOFFICE_SECRET = os.environ.get('ONLYOFFICE_SECRET', 'MySuperSecret123456')
_ONLYOFFICE_ENABLED = os.environ.get('ONLYOFFICE_ENABLED', 'true').lower() == 'true'
_TEMP_TOKEN_EXPIRE = 3600  # 1 hour (download token — DS may retry)
_DOC_KEY_EXPIRE = 86400  # 24h (edit session)

# In-memory map for long file paths that cannot fit in a 128-char document key
_oo_doc_keys: dict[str, dict] = {}
_oo_doc_keys_lock = threading.Lock()

_OFFICE_EXTS = {
    'docx', 'xlsx', 'pptx', 'doc', 'xls', 'ppt',
    'odt', 'ods', 'odp', 'csv', 'txt', 'rtf', 'pdf',
}

_OO_MIME = {
    'docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'doc': 'application/msword',
    'xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'xls': 'application/vnd.ms-excel',
    'pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'ppt': 'application/vnd.ms-powerpoint',
    'odt': 'application/vnd.oasis.opendocument.text',
    'ods': 'application/vnd.oasis.opendocument.spreadsheet',
    'odp': 'application/vnd.oasis.opendocument.presentation',
    'pdf': 'application/pdf',
    'csv': 'text/csv',
    'txt': 'text/plain',
    'rtf': 'application/rtf',
}


def _sign_doc_token(payload: dict) -> str:
    token = pyjwt.encode(payload, _ONLYOFFICE_SECRET, algorithm="HS256")
    if isinstance(token, bytes):
        token = token.decode('utf-8')
    return token


def _verify_doc_token(token: str) -> dict | None:
    try:
        return pyjwt.decode(token, _ONLYOFFICE_SECRET, algorithms=["HS256"])
    except Exception:
        return None


def _oo_document_type(ext: str) -> str:
    """Map file extension to OnlyOffice documentType."""
    if ext in ('xlsx', 'xls', 'ods', 'csv'):
        return 'cell'
    if ext in ('pptx', 'ppt', 'odp'):
        return 'slide'
    if ext == 'pdf':
        return 'pdf'
    return 'word'


def _cleanup_oo_keys():
    now = _time.time()
    expired = [k for k, v in _oo_doc_keys.items() if v.get('exp', 0) < now]
    for k in expired:
        del _oo_doc_keys[k]


def _make_doc_key(config_id: int, file_path: str, file_id: str = '') -> str:
    """Build an OnlyOffice document key.

    Constraints (OnlyOffice API):
      - max 128 characters
      - allowed chars: 0-9, a-z, A-Z, -._=

    Prefer a compact signed payload so callback works after backend restart.
    Fall back to a short hash + in-memory map when the path is too long.
    """
    ts = int(_time.time())
    raw = json.dumps({"c": config_id, "p": file_path, "t": ts, "f": file_id}, separators=(',', ':'))
    b64 = base64.urlsafe_b64encode(raw.encode()).decode().rstrip('=')
    sig = hmac.new(
        _ONLYOFFICE_SECRET.encode(), raw.encode(), hashlib.sha256
    ).hexdigest()[:16]
    key = f"{b64}.{sig}"
    if len(key) <= 128:
        return key

    # Path too long for inline key — use hash lookup (survives only while process lives)
    h = hashlib.sha256(f"{config_id}:{file_path}:{ts}:{sig}".encode()).hexdigest()[:40]
    with _oo_doc_keys_lock:
        _cleanup_oo_keys()
        _oo_doc_keys[h] = {
            "config_id": config_id,
            "file_path": file_path,
            "file_id": file_id,
            "exp": ts + _DOC_KEY_EXPIRE,
        }
    return h


def _resolve_doc_key(key: str) -> dict | None:
    """Recover config_id + file_path from an OnlyOffice document key."""
    if not key:
        return None

    with _oo_doc_keys_lock:
        meta = _oo_doc_keys.get(key)
        if meta:
            if meta.get('exp', 0) < _time.time():
                del _oo_doc_keys[key]
                return None
            return {"config_id": meta["config_id"], "file_path": meta["file_path"], "file_id": meta.get("file_id", "")}

    # Compact signed form: base64url(json).sig16
    if '.' not in key:
        return None
    try:
        b64, sig = key.rsplit('.', 1)
        pad = '=' * (-len(b64) % 4)
        raw = base64.urlsafe_b64decode(b64 + pad)
        expected = hmac.new(
            _ONLYOFFICE_SECRET.encode(), raw, hashlib.sha256
        ).hexdigest()[:16]
        if not hmac.compare_digest(sig, expected):
            return None
        data = json.loads(raw)
        return {"config_id": data["c"], "file_path": data["p"], "file_id": data.get("f", "")}
    except Exception:
        return None


def _get_file_bytes(cfg, file_path: str, file_id: str = '') -> bytes:
    """Download file from storage and return raw bytes."""
    import io as _io
    buf = _io.BytesIO()
    try:
        if cfg['type'] == 'ftp':
            ftp = ftplib.FTP()
            try:
                ftp.connect(cfg['host'], cfg['port'] or 21, timeout=15)
                ftp.login(cfg['username'] or 'anonymous', cfg['password'] or '')
                base = cfg['remote_path'] or '/'
                full = os.path.join(base, file_path.lstrip('/')).replace('\\', '/')
                ftp.retrbinary(f'RETR {full}', buf.write)
                ftp.quit()
            except Exception:
                try:
                    ftp.close()
                except Exception:
                    pass
                raise
        elif cfg['type'] == 'smb':
            from smb.SMBConnection import SMBConnection
            conn = SMBConnection(cfg['username'], cfg['password'], 'goldenfarm', cfg['host'], domain=cfg.get('domain', ''))
            if not conn.connect(cfg['host'], cfg['port'] or 445):
                raise HTTPException(502, "Cannot connect to SMB server")
            try:
                share, _smb_base = _smb_share_base(cfg)
                smb_p = _smb_path(cfg, file_path)[1]
                conn.retrieveFile(share, smb_p, buf)
            finally:
                try:
                    conn.close()
                except Exception:
                    pass
        elif cfg['type'] == 'gdrive':
            file_id = (file_id or '').strip() or file_path.split('/')[0]
            svc = _gdrive_service(cfg)
            _, _, stream = _gdrive_download_stream(svc, file_id)
            buf.write(stream.read())
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(502, f"Failed to read file: {str(e)}")
    buf.seek(0)
    return buf.read()


def _put_file_bytes(cfg, file_path: str, data: bytes, file_id: str = ''):
    """Write raw bytes back to storage, overwriting the original file."""
    import io as _io
    try:
        if cfg['type'] == 'ftp':
            ftp = ftplib.FTP()
            ftp.connect(cfg['host'], cfg['port'] or 21, timeout=15)
            ftp.login(cfg['username'] or 'anonymous', cfg['password'] or '')
            base = cfg['remote_path'] or '/'
            full = os.path.join(base, file_path.lstrip('/')).replace('\\', '/')
            ftp.storbinary(f'STOR {full}', _io.BytesIO(data))
            ftp.quit()
        elif cfg['type'] == 'smb':
            from smb.SMBConnection import SMBConnection
            conn = SMBConnection(cfg['username'], cfg['password'], 'goldenfarm', cfg['host'], domain=cfg.get('domain', ''))
            if not conn.connect(cfg['host'], cfg['port'] or 445):
                raise HTTPException(502, "Cannot connect to SMB server")
            try:
                share, _smb_base = _smb_share_base(cfg)
                smb_p = _smb_path(cfg, file_path)[1]
                conn.storeFile(share, smb_p, _io.BytesIO(data))
            finally:
                try:
                    conn.close()
                except Exception:
                    pass
        elif cfg['type'] == 'gdrive':
            file_id = (file_id or '').strip() or file_path.split('/')[0]
            svc = _gdrive_service(cfg)
            from googleapiclient.http import MediaIoBaseUpload
            media = MediaIoBaseUpload(_io.BytesIO(data), mimetype='application/octet-stream', resumable=True)
            svc.files().update(fileId=file_id, media_body=media, supportsAllDrives=True).execute()
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(502, f"Failed to write file: {str(e)}")


@router.get("/onlyoffice/config")
def onlyoffice_config(
    request: Request,
    config_id: int = Query(...),
    file_path: str = Query(...),
    file_id: str = Query(''),
    user_code: str = Query(''),
    user_role: str = Query('user'),
    mobile: int = Query(0)
):
    # Check if OnlyOffice is enabled
    if not _ONLYOFFICE_ENABLED:
        raise HTTPException(503, "OnlyOffice Document Server không được bật. Vui lòng cấu hình ONLYOFFICE_ENABLED=true trong .env")
    
    cfg = fetchone(f"SELECT * FROM storage_config WHERE id=:id", {"id": config_id})
    if not cfg:
        raise HTTPException(404, "Storage not found")

    folder_path = os.path.dirname(file_path).replace('\\', '/')
    allowed = _check_folder_permission(config_id, folder_path, user_code, user_role)
    share_grant = _check_share_access(config_id, file_path, user_code, user_role)
    allowed = allowed or (share_grant is not None)
    if not allowed:
        raise HTTPException(403, "No permission to access this file")

    filename = os.path.basename(file_path)
    ext = filename.rsplit('.', 1)[-1].lower() if '.' in filename else ''

    if ext not in _OFFICE_EXTS:
        raise HTTPException(400, f"Unsupported file type: .{ext}")

    can_edit = allowed and _check_can_edit(config_id, folder_path, user_code, user_role)
    # Legacy binary formats + PDF: view-only (DS converts .doc/.xls/.ppt; PDF is not a full editor)
    if ext in ('pdf', 'doc', 'xls', 'ppt'):
        can_edit = False

    download_token = _sign_doc_token({
        "config_id": config_id,
        "file_path": file_path,
        "file_id": file_id,
        "exp": int(_time.time()) + _TEMP_TOKEN_EXPIRE,
    })

    user_name = user_code
    user_rows = fetchall("SELECT full_name FROM employees WHERE employee_code=:code", {"code": user_code})
    if user_rows and user_rows[0].get('full_name'):
        user_name = user_rows[0]['full_name']

    # URL mà OnlyOffice Document Server dùng để tải file + gửi callback.
    # DS chạy trong container nên PHẢI là địa chỉ resolve được từ DS
    # (thường là DNS nội bộ Docker: http://backend:8000).
    # Suy ra từ header Host của browser là fallback cuối và gần như luôn sai —
    # nó trỏ về frontend, DS sẽ báo "connect ECONNREFUSED" trong docservice/out.log.
    backend_public_url = (
        os.environ.get('BACKEND_PUBLIC_URL', '').strip()
        or os.environ.get('ONLYOFFICE_BACKEND_URL', '').strip()
    )
    if backend_public_url:
        base_url = backend_public_url.rstrip('/')
    else:
        forwarded_proto = request.headers.get("x-forwarded-proto", "http")
        forwarded_host = request.headers.get("x-forwarded-host") or request.headers.get("host") or "localhost:8000"
        base_url = f"{forwarded_proto}://{forwarded_host}".rstrip('/')
        logging.warning(
            "[ONLYOFFICE] BACKEND_PUBLIC_URL chưa được cấu hình — dùng %s suy ra từ header. "
            "Document Server nhiều khả năng KHÔNG gọi được địa chỉ này.", base_url
        )

    # Public URL the BROWSER uses to load DocsAPI JS
    doc_service = _ONLYOFFICE_PUBLIC_URL.rstrip('/')
    document_type = _oo_document_type(ext)
    doc_key = _make_doc_key(config_id, file_path, file_id)

    # Build config WITHOUT token / custom fields first — JWT must sign only the public payload
    editor_config = {
        "document": {
            "fileType": ext,
            "key": doc_key,
            "title": filename,
            "url": f"{base_url}/api/documents/onlyoffice/download?token={download_token}",
            "permissions": {
                "edit": can_edit,
                "download": True,
                "print": True,
                "review": can_edit,
                "comment": True,
                "copy": True,
            },
        },
        "editorConfig": {
            "callbackUrl": f"{base_url}/api/documents/onlyoffice/callback",
            "lang": "vi",
            "mode": "edit" if can_edit else "view",
            "user": {
                "id": user_code or "anonymous",
                "name": user_name or "User",
            },
            "customization": {
                "autosave": can_edit,
                "forcesave": can_edit,
                "chat": False,
                "compactHeader": False,
                "compactToolbar": False,
                "help": False,
                "plugins": False,
                "goback": {
                    "url": "/documents",
                    "text": "Quay lại Tài liệu",
                },
                "review": {"reviewDisplay": "original", "showReviewChanges": can_edit},
                "statusBar": True,
                "toolbarDocked": "top",
            },
        },
        "documentType": document_type,
        "height": "100%",
        "width": "100%",
        "type": "mobile" if mobile else "desktop",
    }

    # Sign the clean config, then attach token + internal helper field for the React client

    if mobile:
        # Dien thoai: chi xem sach nhu Google Sheets, khong sua
        editor_config["editorConfig"]["mode"] = "view"
        editor_config["editorConfig"]["zoom"] = -1
        editor_config["document"]["permissions"]["edit"] = False
        editor_config["document"]["permissions"]["review"] = False
        editor_config["document"]["permissions"]["comment"] = False
        # Ban mobile cua OnlyOffice vo JS voi goi ngon ngu vi (changesError replace)
        editor_config["editorConfig"]["lang"] = "en"
        # Giao dien mobile cua OnlyOffice de vo voi customization desktop
        # (goback/review/statusBar...) -> chi giu toi thieu
        editor_config["editorConfig"]["customization"] = {
            "compactHeader": True,
            "toolbarNoTabs": True,
            "compactToolbar": True,
            "help": False,
            "plugins": False,
            "chat": False,
        }
    editor_config["token"] = _sign_doc_token(editor_config)
    # Đường dẫn tương đối (mặc định "/onlyoffice") để browser luôn load DocsAPI
    # qua same-origin — nginx của frontend / Vite dev proxy sẽ chuyển tiếp tới DS.
    # Chỉ đặt ONLYOFFICE_PUBLIC_URL thành URL tuyệt đối khi DS expose riêng.
    editor_config["_docsApiUrl"] = f"{doc_service or '/onlyoffice'}/web-apps/apps/api/documents/api.js"

    return editor_config


def _check_can_edit(storage_id, folder_path, user_code, user_role):
    """Check if user has can_edit permission on the folder."""
    folder_path = folder_path.replace('\\', '/').rstrip('/') or '/'
    if user_role in ('admin', 'head'):
        return True
    row = fetchone("SELECT COUNT(*) AS cnt FROM storage_permissions WHERE storage_id=:id", {"id": storage_id})
    if row["cnt"] == 0:
        return True
    user_dept = ''
    emp = fetchone("SELECT department FROM employees WHERE employee_code=:code", {"code": user_code})
    if emp:
        user_dept = emp['department'] or ''
    now_str = datetime.now().strftime('%Y-%m-%d %H:%M:%S')
    row = fetchone("""
        SELECT can_edit FROM storage_permissions
        WHERE storage_id=:sid
          AND (
            target_type='EVERYONE'
            OR (target_type='DEPARTMENT' AND department != '' AND department=:dept)
            OR (role=:role)
            OR (employee_code=:code)
            OR (department='' AND role='' AND employee_code='')
          )
          AND (:fp = folder_path OR LOWER(:fp2) LIKE LOWER(folder_path || '/%') OR folder_path = '/')
          AND (expires_at IS NULL OR expires_at > :now)
        ORDER BY
          CASE target_type WHEN 'EVERYONE' THEN 0 ELSE 1 END,
          length(folder_path) DESC
        LIMIT 1
    """, {
        "sid": storage_id, "dept": user_dept, "role": user_role, "code": user_code,
        "fp": folder_path, "fp2": folder_path, "now": now_str
    })
    if not row:
        return False
    return bool(row['can_edit'])


@router.get("/onlyoffice/download")
def onlyoffice_download(token: str = Query(...)):
    payload = _verify_doc_token(token)
    if not payload:
        raise HTTPException(401, "Invalid or expired download token")

    # Reject expired download tokens (exp is unix seconds)
    exp = payload.get("exp")
    if exp is not None and int(exp) < int(_time.time()):
        raise HTTPException(401, "Download token expired")

    config_id = payload.get("config_id")
    file_path = payload.get("file_path")
    file_id = payload.get("file_id", "")
    if not config_id or not file_path:
        raise HTTPException(400, "Invalid token payload")

    cfg = fetchone("SELECT * FROM storage_config WHERE id=:id", {"id": config_id})
    if not cfg:
        raise HTTPException(404, "Storage not found")

    filename = os.path.basename(file_path)
    ext = filename.rsplit('.', 1)[-1].lower() if '.' in filename else ''
    mime_type = _OO_MIME.get(ext)
    if not mime_type:
        import mimetypes
        mime_type, _ = mimetypes.guess_type(filename)
    if not mime_type:
        mime_type = 'application/octet-stream'

    data = _get_file_bytes(cfg, file_path, file_id)

    # ASCII-safe Content-Disposition; non-ASCII names use filename*
    safe_name = filename.encode('ascii', 'ignore').decode('ascii') or 'document'
    from urllib.parse import quote
    cd = f"inline; filename=\"{safe_name}\"; filename*=UTF-8''{quote(filename)}"

    return StreamingResponse(
        io.BytesIO(data),
        media_type=mime_type,
        headers={
            "Content-Disposition": cd,
            "Content-Length": str(len(data)),
            "Access-Control-Allow-Origin": "*",
        }
    )


class OnlyOfficeCallback(BaseModel):
    status: int = 0
    key: str = ''
    url: str = ''
    token: str = ''
    users: list[str] = []
    history: dict | None = None
    historyData: dict | None = None


@router.post("/onlyoffice/callback")
def onlyoffice_callback(body: OnlyOfficeCallback):
    import logging
    logging.info(f"[ONLYOFFICE] Callback: status={body.status}, key={body.key[:40] if body.key else ''}...")

    # status 1 = editing, 2 = ready for save, 6 = force-save, 7 = error force-save
    if body.status in (2, 6):
        if not body.url:
            raise HTTPException(400, "No download URL provided for saving")

        payload = _resolve_doc_key(body.key) if body.key else None
        if not payload:
            raise HTTPException(400, "Invalid document key")

        config_id = payload.get("config_id")
        file_path = payload.get("file_path")
        if not config_id or not file_path:
            raise HTTPException(400, "Invalid key payload")

        cfg = fetchone("SELECT * FROM storage_config WHERE id=:id", {"id": config_id})
        if not cfg:
            raise HTTPException(404, "Storage config not found")

        import requests
        resp = requests.get(body.url, timeout=60)
        if resp.status_code != 200:
            raise HTTPException(502, f"Failed to download saved file from ONLYOFFICE: HTTP {resp.status_code}")

        _put_file_bytes(cfg, file_path, resp.content, payload.get("file_id", ""))
        _browse_cache_clear(config_id)

        from ..core.events import publish_sync
        publish_sync("document_updated", {
            "config_id": config_id,
            "file_path": file_path,
            "ts": datetime.now().isoformat(),
        })

        logging.info(f"[ONLYOFFICE] File saved successfully: {file_path}")

    return {"error": 0}


# ═══════════════════════════════════════════════════════════════
# DRAW.IO INTEGRATION (Diagrams.net)
# ═══════════════════════════════════════════════════════════════

@router.get("/drawio/load")
def load_drawio_file(
    config_id: int = Query(...),
    file_path: str = Query(...),
    user_code: str = Query(''),
    user_role: str = Query('user')
):
    """Đọc nội dung XML file .drawio từ storage (SMB/FTP/GDrive)."""
    from fastapi.responses import Response as FastAPIResponse

    active_sql = "" if user_role in ('admin', 'head') else "AND is_active = TRUE"
    cfg = fetchone(f"SELECT * FROM storage_config WHERE id=:id {active_sql}", {"id": config_id})
    if not cfg:
        raise HTTPException(404, "Storage not found or inactive")

    folder_path = os.path.dirname(file_path).replace('\\', '/')
    allowed = _check_folder_permission(config_id, folder_path, user_code, user_role)
    share_grant = _check_share_access(config_id, file_path, user_code, user_role)
    if not allowed and share_grant is None:
        raise HTTPException(403, "No permission to access this file")

    try:
        data = _get_file_bytes(cfg, file_path)
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(502, f"Failed to read file: {str(e)}")

    return FastAPIResponse(content=data, media_type="application/xml")


@router.put("/drawio/save")
def save_drawio_file(
    config_id: int = Query(...),
    file_path: str = Query(...),
    body: dict = Body(...),
    user_code: str = Query(''),
    user_role: str = Query('user')
):
    """Nhận XML từ postMessage 'save' event, ghi đè lên storage."""
    active_sql = "" if user_role in ('admin', 'head') else "AND is_active = TRUE"
    cfg = fetchone(f"SELECT * FROM storage_config WHERE id=:id {active_sql}", {"id": config_id})
    if not cfg:
        raise HTTPException(404, "Storage not found or inactive")

    folder_path = os.path.dirname(file_path).replace('\\', '/')
    allowed = _check_folder_permission(config_id, folder_path, user_code, user_role)
    share_grant = _check_share_access(config_id, file_path, user_code, user_role)
    if not allowed and share_grant is None:
        raise HTTPException(403, "No permission to access this file")

    xml_content = body.get("xml", "")
    if not xml_content:
        raise HTTPException(400, "No XML content provided")

    try:
        _put_file_bytes(cfg, file_path, xml_content.encode("utf-8"))
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(502, f"Failed to save file: {str(e)}")

    _browse_cache_clear(config_id)
    from ..core.events import publish_sync
    publish_sync("document_updated", {
        "config_id": config_id,
        "file_path": file_path,
        "action": "drawio_save",
        "ts": datetime.now().isoformat(),
    })

    return {"status": "success"}


# ═══════════════════════════════════════════════════════════════
# PDF → WEBP: xem nhanh tài liệu PDF dạng trang ảnh (thay OnlyOffice)
# ═══════════════════════════════════════════════════════════════

_DOC_ID_RE = re.compile(r'^[a-f0-9]{32}$')
_PAGE_FILE_RE = re.compile(r'^p-\d{3}\.webp$')


def _doc_pages_doc_id(config_id: int, file_path: str, size: int = 0) -> str:
    """doc_id bất định danh cho cache: sha256(storage|path|size) — file đổi nội dung
    (size khác) tự nhận cache mới; không đoán được từ ngoài."""
    raw = f"doc|{config_id}|{file_path}|{int(size or 0)}"
    return hashlib.sha256(raw.encode('utf-8')).hexdigest()[:32]


def _schedule_doc_pdf_convert(cfg, config_id: int, file_path: str, file_id: str, doc_id: str) -> bool:
    """Tải PDF về cache tạm (nếu chưa có) rồi lên hàng convert nền. Trả True nếu đã/đang xử lý."""
    tmp_dir = os.path.join(pdf_pages.DOC_PAGES_BASE, '_src')
    os.makedirs(tmp_dir, exist_ok=True)
    pdf_path = os.path.join(tmp_dir, f'{doc_id}.pdf')
    if not os.path.exists(pdf_path):
        data = _get_file_bytes(cfg, file_path, file_id)
        with open(pdf_path, 'wb') as f:
            f.write(data)
    _maybe_prune_caches()
    return pdf_pages.schedule_source(pdf_path, doc_id, pdf_pages.DOC_PAGES_BASE, cleanup_source=True)


@router.get("/pdf-pages")
def document_pdf_pages(
    config_id: int = Query(...),
    file_path: str = Query(...),
    file_id: str = Query(''),
    size: int = Query(0),
    user_code: str = Query(''),
    user_role: str = Query('user')
):
    active_sql = "" if user_role in ('admin', 'head') else "AND is_active = TRUE"
    cfg = fetchone(f"SELECT * FROM storage_config WHERE id=:id {active_sql}", {"id": config_id})
    if not cfg:
        raise HTTPException(404, "Storage not found or inactive")

    folder_path = os.path.dirname(file_path).replace('\\', '/')
    allowed = _check_folder_permission(config_id, folder_path, user_code, user_role)
    share_grant = _check_share_access(config_id, file_path, user_code, user_role)
    if not allowed and share_grant is None:
        raise HTTPException(403, "No permission to access this file")

    filename = os.path.basename(file_path)
    ext = filename.rsplit('.', 1)[-1].lower() if '.' in filename else ''
    if ext != 'pdf':
        raise HTTPException(400, f"File không phải PDF: .{ext}")

    doc_id = _doc_pages_doc_id(config_id, file_path, size)
    m = pdf_pages.read_manifest(doc_id, pdf_pages.DOC_PAGES_BASE)

    data = {
        'file': filename,
        'ready': bool(m),
        'converting': False,
        'original_url': f"/api/documents/download?config_id={config_id}&file_path={unquote(file_path)}&user_code={user_code}&user_role={user_role}",
    }
    if m:
        base = f"/api/documents/pdf-pages/{doc_id}"
        data.update({
            'page_count': m['page_count'],
            'width': m['width'],
            'height': m['height'],
            'pages': [f"{base}/{p}" for p in m['pages']],
        })
        return {"data": data}

    # Chưa có manifest → lên hàng convert lazy (lần xem đầu)
    try:
        scheduled = _schedule_doc_pdf_convert(cfg, config_id, file_path, file_id, doc_id)
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(502, f"Không tải được file PDF từ storage: {e}")
    data['converting'] = bool(scheduled)
    if not scheduled:
        raise HTTPException(502, "Không thể chuyển đổi file PDF này")
    return {"data": data}


@router.get("/pdf-pages/{doc_id}/{page_file}")
def document_pdf_page_image(doc_id: str, page_file: str):
    # doc_id là sha256 hex + page_file theo mẫu p-001.webp → chặt chẽ, không cần auth
    if not _DOC_ID_RE.match(doc_id) or not _PAGE_FILE_RE.match(page_file):
        raise HTTPException(400, "Yêu cầu không hợp lệ")

    file_path = os.path.join(pdf_pages.DOC_PAGES_BASE, doc_id, page_file)
    real_path = os.path.realpath(file_path)
    if not real_path.startswith(os.path.realpath(pdf_pages.DOC_PAGES_BASE)):
        raise HTTPException(400, "Đường dẫn file không hợp lệ")
    if not os.path.exists(file_path):
        raise HTTPException(404, "Trang ảnh chưa sẵn sàng")

    return FileResponse(
        file_path,
        media_type='image/webp',
        headers={'Cache-Control': 'public, max-age=31536000, immutable'},
    )


# ═══════════════════════════════════════════════════════════════
# FILE UPLOAD WITH PERMISSION CHECK
# ═══════════════════════════════════════════════════════════════

from fastapi import UploadFile, File


def _check_can_upload(storage_id, folder_path, user_code, user_role):
    """Check if user has can_upload permission on the folder.
    
    Security: Default to NO upload permission unless explicitly granted by admin.
    Only admin can grant can_upload permission to other users.
    
    Permission check order (most specific wins):
    1. EMPLOYEE permission (specific employee_code)
    2. ROLE permission (user's role)
    3. DEPARTMENT permission (user's department)
    4. EVERYONE permission
    """
    folder_path = folder_path.replace('\\', '/').rstrip('/') or '/'
    if user_role in ('admin', 'head'):
        return True
    row = fetchone("SELECT COUNT(*) AS cnt FROM storage_permissions WHERE storage_id=:id", {"id": storage_id})
    if row["cnt"] == 0:
        # No permissions defined = NO upload allowed (security by default)
        return False
    user_dept = ''
    emp = fetchone("SELECT department FROM employees WHERE employee_code=:code", {"code": user_code})
    if emp:
        user_dept = emp['department'] or ''
    now_str = datetime.now().strftime('%Y-%m-%d %H:%M:%S')
    
    # Fixed SQL: Check all permission types correctly
    # Note: expires_at stored as TEXT but may be cast to timestamp in PostgreSQL
    row = fetchone("""
        SELECT can_upload FROM storage_permissions
        WHERE storage_id=:sid
          AND (
            target_type='EVERYONE'
            OR (target_type='DEPARTMENT' AND department=:dept AND :dept != '')
            OR (target_type='' AND role=:role AND role != '')
            OR (target_type IN ('', 'USER', 'INDIVIDUAL') AND employee_code=:code AND employee_code != '')
          )
          AND (:fp = folder_path OR LOWER(:fp2) LIKE LOWER(folder_path || '/%') OR folder_path = '/')
          AND (expires_at IS NULL OR CAST(expires_at AS TEXT) = '' OR CAST(expires_at AS TIMESTAMP) > CAST(:now AS TIMESTAMP))
        ORDER BY
          CASE
            WHEN employee_code != '' THEN 3
            WHEN role != '' THEN 2
            WHEN target_type='DEPARTMENT' THEN 1
            WHEN target_type='EVERYONE' THEN 0
            ELSE 4
          END DESC,
          length(folder_path) DESC
        LIMIT 1
    """, {
        "sid": storage_id, "dept": user_dept, "role": user_role, "code": user_code,
        "fp": folder_path, "fp2": folder_path, "now": now_str
    })
    if not row:
        return False
    return bool(row.get('can_upload', 0))


@router.post("/upload")
async def upload_file(
    config_id: int = Query(...),
    folder_path: str = Query('/'),
    user_code: str = Query(''),
    user_role: str = Query('user'),
    file: UploadFile = File(...)
):
    """Upload a file to the specified folder in storage.

    Permission check: user must have can_upload=True on the target folder.
    """
    logging.info(f"[UPLOAD] config_id={config_id}, folder={folder_path}, filename={file.filename}, user={user_code}")

    # Check storage exists
    active_sql = "" if user_role in ('admin', 'head') else "AND is_active = TRUE"
    cfg = await asyncio.to_thread(fetchone, f"SELECT * FROM storage_config WHERE id=:id {active_sql}", {"id": config_id})
    if not cfg:
        raise HTTPException(404, "Storage not found or inactive")

    # Check upload permission
    can_up = await asyncio.to_thread(_check_can_upload, config_id, folder_path, user_code, user_role)
    if not can_up:
        raise HTTPException(403, "Bạn không có quyền upload vào thư mục này")

    # Validate filename
    filename = file.filename or 'unnamed'
    if '..' in filename or '/' in filename or '\\' in filename:
        raise HTTPException(400, "Tên file không hợp lệ")

    # Read file content
    content = await file.read()
    if len(content) == 0:
        raise HTTPException(400, "File rỗng")

    # Build destination path
    folder_path = folder_path.replace('\\', '/').rstrip('/') or '/'

    try:
        if cfg['type'] == 'ftp':
            await asyncio.to_thread(_upload_ftp, cfg, folder_path, filename, content)
        elif cfg['type'] == 'smb':
            await asyncio.to_thread(_upload_smb, cfg, folder_path, filename, content)
        elif cfg['type'] == 'gdrive':
            res = await asyncio.to_thread(_upload_gdrive, cfg, folder_path, filename, content, file.content_type)
            _browse_cache_clear(config_id)
            return res
        else:
            raise HTTPException(400, f"Unsupported storage type: {cfg['type']}")
    except HTTPException:
        raise
    except Exception as e:
        logging.error(f"[UPLOAD] Error: {e}")
        raise HTTPException(502, f"Upload error: {str(e)}")

    _browse_cache_clear(config_id)

    # Publish SSE event
    from ..core.events import publish_sync
    publish_sync("document_updated", {
        "config_id": config_id,
        "folder_path": folder_path,
        "filename": filename,
        "action": "upload",
        "ts": datetime.now().isoformat(),
    })

    return {"success": True, "filename": filename, "size": len(content)}


def _upload_ftp(cfg, folder_path: str, filename: str, content: bytes):
    """Upload file to FTP server."""
    ftp = ftplib.FTP()
    ftp.connect(cfg['host'], cfg['port'] or 21, timeout=30)
    ftp.login(cfg['username'] or 'anonymous', cfg['password'] or '')

    base = cfg['remote_path'] or '/'
    # Build full path
    if folder_path == '/':
        full_path = os.path.join(base, filename).replace('\\', '/')
    else:
        full_path = os.path.join(base, folder_path.lstrip('/'), filename).replace('\\', '/')

    # Ensure directory exists
    dir_path = os.path.dirname(full_path)
    try:
        ftp.cwd(dir_path)
    except ftplib.error_perm:
        # Try to create directory
        _ftp_mkdirs(ftp, dir_path)

    # Upload file
    ftp.storbinary(f'STOR {filename}', io.BytesIO(content))
    ftp.quit()


def _ftp_mkdirs(ftp, path: str):
    """Recursively create directories on FTP server."""
    dirs = path.strip('/').split('/')
    current = ''
    for d in dirs:
        if not d:
            continue
        current = f"{current}/{d}"
        try:
            ftp.cwd(current)
        except ftplib.error_perm:
            try:
                ftp.mkd(current)
            except:
                pass


def _upload_smb(cfg, folder_path: str, filename: str, content: bytes):
    """Upload file to SMB share."""
    try:
        from smb.SMBConnection import SMBConnection
    except ImportError:
        raise HTTPException(502, "SMB library not installed (pip install pysmb)")

    conn = SMBConnection(cfg['username'], cfg['password'], 'goldenfarm', cfg['host'], domain=cfg.get('domain', ''))
    connected = conn.connect(cfg['host'], cfg['port'] or 445)
    if not connected:
        raise HTTPException(502, "Cannot connect to SMB server")

    share, _smb_base = _smb_share_base(cfg)
    if not share:
        conn.close()
        raise HTTPException(400, "Remote Path / Share name is required for SMB")

    # Build SMB path
    smb_path = _smb_path(cfg, filename if folder_path == '/' else folder_path.strip('/') + '/' + filename)[1]

    # Upload file
    try:
        conn.storeFile(share, smb_path, io.BytesIO(content))
    except Exception as e:
        conn.close()
        raise HTTPException(502, _friendly_smb_error(e))

    conn.close()


def _upload_gdrive(cfg, folder_path: str, filename: str, content: bytes, mime_type: str = None):
    """Upload file to Google Drive (supports Shared Drives) using Domain-Wide Delegation.
    
    Service Account impersonate Workspace user (admin@goldenfarm.vn) để dùng quota 2TB
    thay vì quota 0 của bản thân Service Account.
    """
    service = _gdrive_service(cfg)

    # folder_path for GDrive is the Google Folder ID
    # For Shared Drive, use 'drive' parameter in file creation
    parent_id = folder_path.strip('/') if folder_path and folder_path != '/' else cfg['remote_path'] or 'root'

    # When the target parent is a Shared Drive ID, resolve it to the drive's
    # root folder ID (a Drive ID cannot be used in the `parents` field).
    if parent_id and parent_id != 'root' and _gdrive_is_drive_id(service, parent_id):
        drive_root = _gdrive_drive_root_folder_id(service, parent_id)
        if not drive_root:
            raise HTTPException(502, "Không tìm thấy thư mục gốc của Shared Drive. Vui lòng thử upload vào một thư mục con.")
        parent_id = drive_root

    # Determine MIME type
    if not mime_type:
        import mimetypes
        mime_type, _ = mimetypes.guess_type(filename)
    if not mime_type:
        mime_type = 'application/octet-stream'

    # Upload to Google Drive
    from googleapiclient.http import MediaIoBaseUpload
    media = MediaIoBaseUpload(io.BytesIO(content), mimetype=mime_type, resumable=True)

    file_metadata = {
        'name': filename,
        'parents': [parent_id]
    }

    try:
        # Try to upload - if it's a Shared Drive, we need to specify the drive
        result = service.files().create(
            body=file_metadata,
            media_body=media,
            fields='id, name, size, parents, driveId',
            supportsAllDrives=True  # Support Shared Drives
        ).execute()
    except Exception as e:
        error_str = str(e)
        # Check for specific error patterns
        if 'storage quota' in error_str.lower() or 'quota' in error_str.lower():
            raise HTTPException(503, "Google Drive Service Account không có đủ dung lượng lưu trữ. Vui lòng sử dụng Shared Drive hoặc OAuth delegation.")
        if 'notFound' in error_str:
            raise HTTPException(404, "Thư mục gốc không tồn tại. Vui lòng kiểm tra Folder ID.")
        raise HTTPException(502, f"Google Drive upload failed: {error_str}")

    return {
        "success": True,
        "filename": filename,
        "size": len(content),
        "file_id": result.get('id'),
        "gdrive_name": result.get('name'),
        "drive_id": result.get('driveId')  # For Shared Drive
    }


# ═══════════════════════════════════════════════════════════════
# CREATE FOLDER WITH PERMISSION CHECK
# ═══════════════════════════════════════════════════════════════

class CreateFolderRequest(BaseModel):
    folder_name: str


@router.post("/create-folder")
def create_folder(
    config_id: int = Query(...),
    parent_path: str = Query('/'),
    user_code: str = Query(''),
    user_role: str = Query('user'),
    body: CreateFolderRequest = Body(...)
):
    """Create a new folder in storage.

    Permission check: user must have can_upload=True on the parent folder.
    """
    logging.info(f"[CREATE_FOLDER] config_id={config_id}, parent={parent_path}, name={body.folder_name}, user={user_code}")

    # Check storage exists
    active_sql = "" if user_role in ('admin', 'head') else "AND is_active = TRUE"
    cfg = fetchone(f"SELECT * FROM storage_config WHERE id=:id {active_sql}", {"id": config_id})
    if not cfg:
        raise HTTPException(404, "Storage not found or inactive")

    # Check upload permission (same as upload)
    if not _check_can_upload(config_id, parent_path, user_code, user_role):
        raise HTTPException(403, "Bạn không có quyền tạo thư mục ở đây")

    # Validate folder name
    folder_name = body.folder_name.strip()
    if not folder_name:
        raise HTTPException(400, "Tên thư mục không được để trống")
    if '..' in folder_name or '/' in folder_name or '\\' in folder_name:
        raise HTTPException(400, "Tên thư mục không hợp lệ")

    try:
        if cfg['type'] == 'ftp':
            _create_folder_ftp(cfg, parent_path, folder_name)
        elif cfg['type'] == 'smb':
            _create_folder_smb(cfg, parent_path, folder_name)
        elif cfg['type'] == 'gdrive':
            res = _create_folder_gdrive(cfg, parent_path, folder_name)
            _browse_cache_clear(config_id)
            return res
        else:
            raise HTTPException(400, f"Unsupported storage type: {cfg['type']}")
    except HTTPException:
        raise
    except Exception as e:
        logging.error(f"[CREATE_FOLDER] Error: {e}")
        raise HTTPException(502, f"Create folder error: {str(e)}")

    _browse_cache_clear(config_id)
    return {"success": True, "folder_name": folder_name}


def _create_folder_ftp(cfg, parent_path: str, folder_name: str):
    """Create folder on FTP server."""
    ftp = ftplib.FTP()
    ftp.connect(cfg['host'], cfg['port'] or 21, timeout=30)
    ftp.login(cfg['username'] or 'anonymous', cfg['password'] or '')

    base = cfg['remote_path'] or '/'
    if parent_path == '/':
        full_path = os.path.join(base, folder_name).replace('\\', '/')
    else:
        full_path = os.path.join(base, parent_path.lstrip('/'), folder_name).replace('\\', '/')

    try:
        ftp.mkd(full_path)
    except ftplib.error_perm as e:
        ftp.quit()
        if '550' in str(e) or 'exists' in str(e).lower():
            raise HTTPException(409, f"Thư mục '{folder_name}' đã tồn tại")
        raise HTTPException(502, f"FTP error: {str(e)}")

    ftp.quit()


def _create_folder_smb(cfg, parent_path: str, folder_name: str):
    """Create folder on SMB share."""
    try:
        from smb.SMBConnection import SMBConnection
    except ImportError:
        raise HTTPException(502, "SMB library not installed (pip install pysmb)")

    conn = SMBConnection(cfg['username'], cfg['password'], 'goldenfarm', cfg['host'], domain=cfg.get('domain', ''))
    connected = conn.connect(cfg['host'], cfg['port'] or 445)
    if not connected:
        raise HTTPException(502, "Cannot connect to SMB server")

    share, _smb_base = _smb_share_base(cfg)
    if not share:
        conn.close()
        raise HTTPException(400, "Remote Path / Share name is required for SMB")

    # Build SMB path
    smb_path = _smb_path(cfg, folder_name if parent_path == '/' else parent_path.strip('/') + '/' + folder_name)[1]

    try:
        conn.createDirectory(share, smb_path)
    except Exception as e:
        conn.close()
        if 'STATUS_OBJECT_NAME_COLLISION' in str(e) or 'exists' in str(e).lower():
            raise HTTPException(409, f"Thư mục '{folder_name}' đã tồn tại")
        raise HTTPException(502, _friendly_smb_error(e))

    conn.close()


def _create_folder_gdrive(cfg, parent_path: str, folder_name: str):
    """Create folder in Google Drive using Domain-Wide Delegation."""
    service = _gdrive_service(cfg)

    # parent_path for GDrive is the Google Folder ID
    parent_id = parent_path.strip('/') if parent_path and parent_path != '/' else cfg['remote_path'] or 'root'

    # When the parent is a Shared Drive ID, resolve it to the drive's root
    # folder ID (a Drive ID cannot be used in the `parents` field).
    if parent_id and parent_id != 'root' and _gdrive_is_drive_id(service, parent_id):
        drive_root = _gdrive_drive_root_folder_id(service, parent_id)
        if not drive_root:
            raise HTTPException(502, "Không tìm thấy thư mục gốc của Shared Drive. Vui lòng thử tạo trong một thư mục con.")
        parent_id = drive_root

    file_metadata = {
        'name': folder_name,
        'mimeType': 'application/vnd.google-apps.folder',
        'parents': [parent_id]
    }

    try:
        result = service.files().create(
            body=file_metadata,
            fields='id, name',
            supportsAllDrives=True
        ).execute()
    except Exception as e:
        if 'alreadyExists' in str(e) or 'duplicate' in str(e).lower():
            raise HTTPException(409, f"Thư mục '{folder_name}' đã tồn tại")
        raise HTTPException(502, f"Google Drive error: {str(e)}")

    return {
        "success": True,
        "folder_name": folder_name,
        "folder_id": result.get('id')
    }


# ═══════════════════════════════════════════════════════════════
# DELETE FILE/FOLDER WITH PERMISSION CHECK
# ═══════════════════════════════════════════════════════════════

@router.delete("/delete")
def delete_item(
    config_id: int = Query(...),
    item_path: str = Query(...),
    is_dir: bool = Query(False),
    file_id: str = Query(''),
    user_code: str = Query(''),
    user_role: str = Query('user')
):
    """Delete a file or folder from storage.

    Permission check: admin/head or user with can_delete/can_edit/can_write
    (edit storage permission) on the parent folder.
    """
    logging.info(f"[DELETE] config_id={config_id}, path={item_path}, is_dir={is_dir}, user={user_code}")

    # Check storage exists
    active_sql = "" if user_role in ('admin', 'head') else "AND is_active = TRUE"
    cfg = fetchone(f"SELECT * FROM storage_config WHERE id=:id {active_sql}", {"id": config_id})
    if not cfg:
        raise HTTPException(404, "Storage not found or inactive")

    # Check delete permission
    parent_path = os.path.dirname(item_path).replace('\\', '/') or '/'
    if not _check_can_delete(config_id, parent_path, user_code, user_role):
        raise HTTPException(403, "Bạn không có quyền xóa item này")

    try:
        if cfg['type'] == 'ftp':
            _delete_ftp(cfg, item_path, is_dir)
        elif cfg['type'] == 'smb':
            _delete_smb(cfg, item_path, is_dir)
        elif cfg['type'] == 'gdrive':
            _delete_gdrive(cfg, file_id or item_path)
        else:
            raise HTTPException(400, f"Unsupported storage type: {cfg['type']}")
    except HTTPException:
        raise
    except Exception as e:
        logging.error(f"[DELETE] Error: {e}")
        raise HTTPException(502, f"Delete error: {str(e)}")

    _browse_cache_clear(config_id)

    # Publish SSE event
    from ..core.events import publish_sync
    publish_sync("document_updated", {
        "config_id": config_id,
        "item_path": item_path,
        "action": "delete",
        "ts": datetime.now().isoformat(),
    })

    return {"success": True}


def _check_can_delete(storage_id, folder_path, user_code, user_role):
    """Check if user can delete files/folders inside the folder.

    Allowed when:
      - user is admin/head, OR
      - a storage_permissions row grants can_delete, OR
      - a storage_permissions row grants edit access (can_edit or can_write):
        users granted "edit storage" permission may delete their files/folders.
    """
    folder_path = folder_path.replace('\\', '/').rstrip('/') or '/'
    if user_role in ('admin', 'head'):
        return True
    row = fetchone("SELECT COUNT(*) AS cnt FROM storage_permissions WHERE storage_id=:id", {"id": storage_id})
    if row["cnt"] == 0:
        return True
    user_dept = ''
    emp = fetchone("SELECT department FROM employees WHERE employee_code=:code", {"code": user_code})
    if emp:
        user_dept = emp['department'] or ''
    now_str = datetime.now().strftime('%Y-%m-%d %H:%M:%S')
    row = fetchone("""
        SELECT can_delete, can_edit, can_write FROM storage_permissions
        WHERE storage_id=:sid
          AND (
            target_type='EVERYONE'
            OR (target_type='DEPARTMENT' AND department=:dept AND :dept != '')
            OR (target_type='' AND role=:role AND role != '')
            OR (target_type IN ('', 'USER', 'INDIVIDUAL') AND employee_code=:code AND employee_code != '')
          )
          AND (:fp = folder_path OR LOWER(:fp2) LIKE LOWER(folder_path || '/%') OR folder_path = '/')
          AND (expires_at IS NULL OR CAST(expires_at AS TEXT) = '' OR CAST(expires_at AS TIMESTAMP) > CAST(:now AS TIMESTAMP))
        ORDER BY
          CASE
            WHEN employee_code != '' THEN 3
            WHEN role != '' THEN 2
            WHEN target_type='DEPARTMENT' THEN 1
            WHEN target_type='EVERYONE' THEN 0
            ELSE 4
          END DESC,
          length(folder_path) DESC
        LIMIT 1
    """, {
        "sid": storage_id, "dept": user_dept, "role": user_role, "code": user_code,
        "fp": folder_path, "fp2": folder_path, "now": now_str
    })
    if not row:
        return False
    return bool(row.get('can_delete', 0) or row.get('can_edit', 0) or row.get('can_write', 0))


def _delete_ftp(cfg, item_path: str, is_dir: bool):
    """Delete file or folder on FTP server."""
    ftp = ftplib.FTP()
    ftp.connect(cfg['host'], cfg['port'] or 21, timeout=30)
    ftp.login(cfg['username'] or 'anonymous', cfg['password'] or '')

    base = cfg['remote_path'] or '/'
    full_path = os.path.join(base, item_path.lstrip('/')).replace('\\', '/')

    try:
        if is_dir:
            ftp.rmd(full_path)
        else:
            ftp.delete(full_path)
    except ftplib.error_perm as e:
        ftp.quit()
        if '550' in str(e):
            raise HTTPException(404, "Item không tồn tại hoặc thư mục không rỗng")
        raise HTTPException(502, f"FTP error: {str(e)}")

    ftp.quit()


def _delete_smb(cfg, item_path: str, is_dir: bool):
    """Delete file or folder on SMB share."""
    try:
        from smb.SMBConnection import SMBConnection
    except ImportError:
        raise HTTPException(502, "SMB library not installed")

    conn = SMBConnection(cfg['username'], cfg['password'], 'goldenfarm', cfg['host'], domain=cfg.get('domain', ''))
    connected = conn.connect(cfg['host'], cfg['port'] or 445)
    if not connected:
        raise HTTPException(502, "Cannot connect to SMB server")

    share, _smb_base = _smb_share_base(cfg)
    if not share:
        conn.close()
        raise HTTPException(400, "Remote Path / Share name is required for SMB")

    smb_path = _smb_path(cfg, item_path)[1]

    try:
        if is_dir:
            conn.deleteDirectory(share, smb_path)
        else:
            conn.deleteFiles(share, smb_path)
    except Exception as e:
        conn.close()
        if 'STATUS_OBJECT_NAME_NOT_FOUND' in str(e):
            raise HTTPException(404, "Item không tồn tại")
        if 'STATUS_DIRECTORY_NOT_EMPTY' in str(e):
            raise HTTPException(400, "Thư mục không rỗng. Vui lòng xóa nội dung bên trong trước.")
        raise HTTPException(502, _friendly_smb_error(e))

    conn.close()


def _delete_gdrive(cfg, file_id: str):
    """Delete file or folder in Google Drive using Domain-Wide Delegation."""
    service = _gdrive_service(cfg)
    try:
        service.files().delete(fileId=file_id, supportsAllDrives=True).execute()
    except Exception as e:
        if 'notFound' in str(e):
            raise HTTPException(404, "Item không tồn tại")
        raise HTTPException(502, f"Google Drive error: {str(e)}")


