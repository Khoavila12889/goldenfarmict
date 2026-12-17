# -*- coding: utf-8 -*-
"""
Dashboard Báo Cáo Công Việc NCUD — đọc trực tiếp sheet báo cáo của đội
phía máy chủ, chuẩn hoá 12 tab tháng (mỗi tab một bố cục cột) và trả JSON
cho trang dashboard trong app.

Sheet ID chỉ nằm phía server (ncud_settings khóa
"work_report_sheet_id" nếu có, không thì hằng số mặc định dưới đây) —
tuyệt đối không trả link/ID sheet ra frontend.

Cache trong RAM 10 phút; nút Cập nhật ở frontend gọi ?refresh=1 để ép
đọc lại. Google lỗi thì trả bản cache tốt gần nhất kèm stale=True.
"""

import io
import re
import threading
import time
import unicodedata
import urllib.request
from collections import Counter
from datetime import date, datetime, timedelta, timezone

DEFAULT_SHEET_ID = "1LiONBlRDSYPUbqfXsALCrMvzzMIpA2Dv33gtvN_VUUk"
CACHE_TTL_SEC = 600
VN_TZ = timezone(timedelta(hours=7))

# Bố cục cột theo tháng (chỉ số 0-based):
# (ngày, bộ phận, người đề xuất, địa điểm, công việc, buổi,
#  người phụ trách, tiến độ, đánh giá)
# Tháng 1 không có cột Tiến độ; tháng 2–3 có thêm cột Ngày nhận;
# tháng 10–12 buổi nằm ngay sau ngày.
_LAYOUTS = {
    1: (1, 2, 3, 4, 5, 6, 7, None, 8),
    2: (1, 2, 3, 4, 5, 6, 8, 9, 10),
    3: (1, 2, 3, 4, 5, 6, 8, 9, 10),
}
for _m in range(4, 10):
    _LAYOUTS[_m] = (1, 2, 3, 4, 5, 6, 7, 8, 9)
for _m in range(10, 13):
    _LAYOUTS[_m] = (1, 3, 4, 5, 6, 2, 7, 8, 9)

_PROGRESS = {
    "hoan thanh": ("done", "Hoàn thành"),
    "dang thuc hien": ("doing", "Đang thực hiện"),
    "chua thuc hien": ("todo", "Chưa thực hiện"),
}

_DEPT_CANON = {
    "r&d ung dung": "R&D ứng dụng",
    "phan phoi": "Phân phối",
    "ky thuat": "Kỹ thuật",
    "marketing": "Marketing",
    "food service": "Food service",
    "sieu thi": "Siêu thị",
    "nhan su": "Nhân sự",
    "thu mua": "Thu Mua",
}

_SESSION_CANON = {
    "sang": "Sáng",
    "chieu": "Chiều",
    "ca ngay": "Cả ngày",
    "toi": "Tối",
}


def _strip_accents(s: str) -> str:
    s = unicodedata.normalize("NFD", s or "")
    s = "".join(c for c in s if unicodedata.category(c) != "Mn")
    return s.replace("đ", "d").replace("Đ", "D").lower().strip()


def _text(v) -> str:
    if v is None:
        return ""
    return re.sub(r"\s+", " ", str(v)).strip()


def _parse_date(v):
    """Trả date hoặc None. Nhận datetime/date của openpyxl và chuỗi
    dd/mm/yyyy, dd-mm-yyyy, yyyy-mm-dd."""
    if isinstance(v, datetime):
        return v.date()
    if isinstance(v, date):
        return v
    s = _text(v)
    if not s:
        return None
    for fmt in ("%d/%m/%Y", "%d-%m-%Y", "%Y-%m-%d", "%d/%m/%y"):
        try:
            return datetime.strptime(s, fmt).date()
        except ValueError:
            continue
    return None


def _canon_dept(raw: str) -> str:
    if not raw:
        return ""
    parts = [p.strip() for p in raw.split(",") if p.strip()]
    return ", ".join(_DEPT_CANON.get(_strip_accents(p), p) for p in parts)


def _canon_people(raw: str):
    people = []
    for p in re.split(r"[,;]", raw or ""):
        p = p.strip()
        if not p:
            continue
        if _strip_accents(p) in ("all team", "ca team"):
            p = "Cả team"
        if p not in people:
            people.append(p)
    return people


_HEADER_KEYS = (
    ("date", ("ngay/thang", "ngay thang", "ngay")),
    ("dept", ("bo phan",)),
    ("req", ("de xuat", "de nghi")),
    ("loc", ("dia diem",)),
    ("task", ("cong viec", "noi dung")),
    ("sess", ("buoi",)),
    ("who", ("phu trach",)),
    ("prog", ("tien do",)),
    ("eval", ("danh gia",)),
)


def _layout_from_header(row):
    """Nhận diện bố cục cột từ hàng tiêu đề (file năm mới dựng theo mẫu
    tháng 12 cho cả 12 tab nên không thể dựa bố cục cố định theo tháng
    của file 2026). Trả tuple 9 cột hoặc None nếu không đủ chắc."""
    found = {}
    for idx, cell in enumerate(row[:14]):
        head = _strip_accents(_text(cell))
        if not head:
            continue
        for key, needles in _HEADER_KEYS:
            if key in found:
                continue
            if any(n in head for n in needles):
                # Cột Thứ chứa "thu" không khớp khóa nào; cột Ngày phải
                # đúng là ngày, tránh khớp "ngay nhan" của tháng 2-3.
                if key == "date" and "nhan" in head:
                    continue
                found[key] = idx
                break
    if not all(k in found for k in ("date", "task", "who")):
        return None
    if len(found) < 6:
        return None
    return (found["date"], found.get("dept"), found.get("req"),
            found.get("loc"), found["task"], found.get("sess"),
            found["who"], found.get("prog"), found.get("eval"))


def parse_workbook(data: bytes):
    rows, summary, _months = parse_workbook_meta(data)
    return rows, summary


def parse_workbook_meta(data: bytes):
    """Parse xlsx bytes -> (rows, summary, months). Chỉ lấy tab tháng
    1–12 của báo cáo công việc, bỏ tab hội chợ/demo/báo cáo chuyến đi.
    months = danh sách tab tháng tìm thấy (kể cả tab chưa có việc) để
    kiểm tra link sheet năm mới trước khi lưu."""
    import openpyxl

    wb = openpyxl.load_workbook(io.BytesIO(data), data_only=True, read_only=True)
    rows = []
    months = []
    for ws in wb.worksheets:
        title = ws.title or ""
        m = re.search(r"tháng\s*(\d{1,2})\s*$", title, re.I)
        if not m or "hội chợ" in title.lower():
            continue
        month = int(m.group(1))
        if month not in _LAYOUTS or month in months:
            continue
        months.append(month)
        layout = _LAYOUTS[month]
        (c_date, c_dept, c_req, c_loc, c_task,
         c_sess, c_who, c_prog, c_eval) = layout

        cur_date = None
        header_seen = False
        for idx, raw in enumerate(ws.iter_rows(values_only=True)):
            row = list(raw) + [None] * 12
            if not header_seen:
                # Dòng tiêu đề: ưu tiên nhận diện bố cục từ chính hàng
                # tiêu đề; không nhận diện được thì dùng bố cục cố định
                # theo tháng của file 2026. Tháng 6 tiêu đề ở dòng 3.
                detected = _layout_from_header(row)
                if detected:
                    (c_date, c_dept, c_req, c_loc, c_task,
                     c_sess, c_who, c_prog, c_eval) = detected
                    header_seen = True
                    continue
                head_date = _strip_accents(_text(row[c_date]))
                head_task = _strip_accents(_text(row[c_task]))
                if "ngay/thang" in head_date or head_task in (
                        "noi dung", "cong viec"):
                    header_seen = True
                if idx > 6:
                    header_seen = True
                continue
            d = _parse_date(row[c_date])
            if d is not None:
                cur_date = d
            task = _text(row[c_task])
            if not task:
                continue
            prog_raw = _text(row[c_prog]) if c_prog is not None else ""
            code, label = _PROGRESS.get(
                _strip_accents(prog_raw),
                ("none", prog_raw or "Chưa ghi tiến độ"))
            evaluation = _text(row[c_eval]) if c_eval is not None else ""
            people = _canon_people(_text(row[c_who]))
            rows.append({
                "date": cur_date.isoformat() if cur_date else "",
                "month": month,
                # Nguồn gốc trong sheet để bấm mở đúng dòng (yêu cầu Du
                # 15/12/2026): tab tháng + số dòng gốc 1-based.
                "source_tab": title,
                "source_row": idx + 1,
                "session": (_SESSION_CANON.get(
                    _strip_accents(_text(row[c_sess])), _text(row[c_sess]))
                    if c_sess is not None else ""),
                "department": (_canon_dept(_text(row[c_dept]))
                               if c_dept is not None else ""),
                "requester": _text(row[c_req]) if c_req is not None else "",
                "location": _text(row[c_loc]) if c_loc is not None else "",
                "task": task,
                "assignees": people,
                "assignee": ", ".join(people),
                "progress": code,
                "progress_label": label,
                "evaluation": evaluation,
                "has_evaluation": bool(evaluation),
            })
    rows.sort(key=lambda r: (r["date"] or "9999", r["month"]))
    by_prog = Counter(r["progress"] for r in rows)
    by_month = Counter(r["month"] for r in rows)
    summary = {
        "total": len(rows),
        "done": by_prog.get("done", 0),
        "doing": by_prog.get("doing", 0),
        "todo": by_prog.get("todo", 0),
        "none": by_prog.get("none", 0),
        "evaluated": sum(1 for r in rows if r["has_evaluation"]),
        "missing_assignee": sum(1 for r in rows if not r["assignees"]),
        "by_month": {str(m): by_month.get(m, 0) for m in range(1, 13)},
    }
    return rows, summary, sorted(months)


def _fetch_xlsx(sheet_id: str) -> bytes:
    url = ("https://docs.google.com/spreadsheets/d/%s/export?format=xlsx"
           % sheet_id)
    req = urllib.request.Request(
        url, headers={"User-Agent": "Mozilla/5.0 (NCUD dashboard)"})
    with urllib.request.urlopen(req, timeout=30) as resp:
        data = resp.read()
    if len(data) < 10000 or not data.startswith(b"PK"):
        raise RuntimeError("Sheet trả về dữ liệu không phải file xlsx")
    return data


# ---------------------------------------------------------------------------
# Mở đúng dòng trong sheet (yêu cầu Du 15/12/2026)
# File xlsx export không chứa gid của tab. Mapping tên tab -> gid lấy từ
# trang edit của workbook (bootstrap data liệt kê mọi tab kể cả tab ẩn),
# cache 1 giờ phía server; lỗi thì dùng mapping tốt gần nhất. Không đoán
# gid: không lấy được mapping thì báo lỗi rõ ràng.
# ---------------------------------------------------------------------------

_GID_TTL_SEC = 3600
_gid_cache = {}  # sheet_id -> {"map":..., "epoch":...}

# Mẫu bootstrap: [chỉ số tab,0,"<gid>",[{"1":[[0,0,"<tên tab>"],...
_GID_RE = re.compile(
    r'\[(\d+),0,\\"(\d+)\\",\[\{\\"1\\":\[\[0,0,\\"((?:[^"\\]|\\.)*?)\\"\]')


def _fetch_gid_map(sheet_id: str):
    url = "https://docs.google.com/spreadsheets/d/%s/edit" % sheet_id
    req = urllib.request.Request(
        url, headers={"User-Agent": "Mozilla/5.0 (NCUD dashboard)"})
    with urllib.request.urlopen(req, timeout=30) as resp:
        html = resp.read().decode("utf-8", "ignore")
    mapping = {}
    for _idx, gid, title in _GID_RE.findall(html):
        title = title.replace('\\"', '"').replace("\\\\", "\\")
        m = re.search(r"tháng\s*(\d{1,2})\s*$", title, re.I)
        if not m or "hội chợ" in title.lower():
            continue
        month = int(m.group(1))
        if month in _LAYOUTS and month not in mapping:
            mapping[month] = int(gid)
    if not mapping:
        raise RuntimeError("Không lấy được gid của tab tháng nào")
    return mapping


def gid_map(sheet_id: str = ""):
    sheet_id = (sheet_id or "").strip() or DEFAULT_SHEET_ID
    with _lock:
        now = time.time()
        cached = _gid_cache.get(sheet_id)
        if cached and now - cached["epoch"] < _GID_TTL_SEC:
            return dict(cached["map"])
        try:
            mapping = _fetch_gid_map(sheet_id)
        except Exception as exc:
            if cached:
                return dict(cached["map"])
            raise RuntimeError(
                "Không lấy được mã tab (gid) của sheet: %s" % exc) from exc
        _gid_cache[sheet_id] = {"map": mapping, "epoch": now}
        return dict(mapping)


def sheet_open_url(month: int, row: int, sheet_id: str = "") -> str:
    """URL mở sheet tại đúng tab tháng + dòng gốc, bôi sáng cả dòng theo
    bề rộng bố cục cột của tháng đó. Ném ValueError nếu month/row sai,
    RuntimeError nếu không lấy được gid."""
    if month not in _LAYOUTS:
        raise ValueError("Tháng không hợp lệ: %r" % (month,))
    if not isinstance(row, int) or row < 1 or row > 100000:
        raise ValueError("Số dòng không hợp lệ: %r" % (row,))
    sheet_id = (sheet_id or "").strip() or DEFAULT_SHEET_ID
    gid = gid_map(sheet_id).get(month)
    if gid is None:
        raise RuntimeError("Không tìm thấy gid của tab tháng %d" % month)
    last_col = max(c for c in _LAYOUTS[month] if c is not None)
    end_letter = chr(ord("A") + last_col)
    return ("https://docs.google.com/spreadsheets/d/%s/edit"
            "#gid=%d&range=A%d:%s%d"
            % (sheet_id, gid, row, end_letter, row))


_cache = {}  # sheet_id -> {"payload":..., "epoch":...}
_lock = threading.Lock()


def get_work_report(refresh: bool = False, sheet_id: str = ""):
    """Trả payload dashboard. Ném RuntimeError nếu chưa có cache nào mà
    đọc sheet thất bại (router đổi thành 502 dễ đọc)."""
    sheet_id = (sheet_id or "").strip() or DEFAULT_SHEET_ID
    with _lock:
        now = time.time()
        cached = _cache.get(sheet_id)
        if (not refresh and cached
                and now - cached["epoch"] < CACHE_TTL_SEC):
            return dict(cached["payload"], stale=False)
        try:
            rows, summary = parse_workbook(_fetch_xlsx(sheet_id))
            if not rows:
                raise RuntimeError("Sheet không có dòng công việc nào")
        except Exception as exc:
            if cached:
                return dict(cached["payload"], stale=True)
            raise RuntimeError(
                "Không đọc được sheet báo cáo công việc: %s" % exc) from exc
        payload = {
            "rows": rows,
            "summary": summary,
            "fetched_at": datetime.now(VN_TZ).strftime("%H:%M %d/%m/%Y"),
            "stale": False,
        }
        _cache[sheet_id] = {"payload": payload, "epoch": now}
        return dict(payload)


def validate_sheet(sheet_id: str):
    """Kiểm tra thật một sheet trước khi gắn vào Settings: tải workbook,
    parse tab tháng. Trả {months, missing_months, total}. Ném
    RuntimeError nếu không đọc được hoặc không có tab tháng nào.
    File năm mới chưa có việc vẫn hợp lệ nếu đủ tab tháng."""
    sheet_id = (sheet_id or "").strip()
    if not sheet_id:
        raise RuntimeError("Thiếu mã sheet")
    try:
        rows, _summary, months = parse_workbook_meta(_fetch_xlsx(sheet_id))
    except Exception as exc:
        raise RuntimeError(
            "Không đọc được sheet từ link này (link sai, hoặc file chưa "
            "chia sẻ quyền xem): %s" % exc) from exc
    if not months:
        raise RuntimeError(
            "File này không có tab tháng báo cáo nào (cần tab dạng "
            "'THÁNG 1' … 'THÁNG 12')")
    missing = [m for m in range(1, 13) if m not in months]
    # Nạp sẵn cache để dashboard dùng ngay số liệu vừa kiểm tra.
    if rows:
        with _lock:
            _cache[sheet_id] = {
                "payload": {
                    "rows": rows,
                    "summary": summarize(rows),
                    "fetched_at": datetime.now(VN_TZ).strftime(
                        "%H:%M %d/%m/%Y"),
                    "stale": False,
                },
                "epoch": time.time(),
            }
    return {"months": months, "missing_months": missing,
            "total": len(rows)}


# ---------------------------------------------------------------------------
# Lưu trữ tháng/năm (yêu cầu Du 15/12/2026)
# Hết tháng lưu bản tạm, ngày 07 tháng sau chốt chính thức; hết năm cũng
# vậy (31/12 tạm, 07/01 chốt). Mục đích: sheet lỡ bị xoá thì app vẫn còn
# bản lưu trong bộ nhớ máy chủ, không mất dữ liệu báo cáo.
# ---------------------------------------------------------------------------

import calendar
import hashlib
import json as _json


def summarize(rows):
    by_prog = Counter(r["progress"] for r in rows)
    by_month = Counter(r["month"] for r in rows)
    return {
        "total": len(rows),
        "done": by_prog.get("done", 0),
        "doing": by_prog.get("doing", 0),
        "todo": by_prog.get("todo", 0),
        "none": by_prog.get("none", 0),
        "evaluated": sum(1 for r in rows if r["has_evaluation"]),
        "missing_assignee": sum(1 for r in rows if not r["assignees"]),
        "by_month": {str(m): by_month.get(m, 0) for m in range(1, 13)},
    }


def rows_checksum(rows) -> str:
    blob = _json.dumps(rows, ensure_ascii=False, sort_keys=True)
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()


def slice_period(rows, scope: str, month: int = 0):
    """Cắt rows của một kỳ lưu trữ: scope='year' lấy cả năm,
    scope='month' lấy đúng tab tháng đó."""
    if scope == "month":
        return [r for r in rows if r.get("month") == month]
    return list(rows)


def candidate_ok(candidate, existing_rows, year: int):
    """Chống ghi đè bản lưu tốt bằng dữ liệu rỗng/sụt/không thuộc kỳ.

    Trả (ok, reason). candidate rỗng, phần lớn ngày không thuộc năm lưu
    trữ (sheet đã đổi sang năm mới), hoặc số dòng sụt >20% so với bản
    tạm đang có (sheet bị xoá một phần) đều bị từ chối."""
    if not candidate:
        return False, "dữ liệu đọc được trống"
    dated = [r for r in candidate if (r.get("date") or "")[:4].isdigit()]
    if dated:
        same_year = sum(
            1 for r in dated if int(r["date"][:4]) == year)
        if same_year < 0.8 * len(dated):
            return False, "phần lớn ngày không thuộc năm %d" % year
    if existing_rows:
        if len(candidate) < 0.8 * len(existing_rows):
            return False, (
                "số dòng sụt bất thường (%d so với bản lưu %d)"
                % (len(candidate), len(existing_rows)))
    return True, ""


def period_bounds(scope: str, year: int, month: int = 0):
    """(mốc lưu tạm, mốc chốt chính thức) theo giờ VN cho một kỳ.
    Tạm: 23:00 ngày cuối kỳ. Chính thức: 23:00 ngày 07 kỳ sau."""
    if scope == "month":
        last = calendar.monthrange(year, month)[1]
        prov = datetime(year, month, last, 23, 0, tzinfo=VN_TZ)
        ny, nm = (year + 1, 1) if month == 12 else (year, month + 1)
        final = datetime(ny, nm, 7, 23, 0, tzinfo=VN_TZ)
        return prov, final
    prov = datetime(year, 12, 31, 23, 0, tzinfo=VN_TZ)
    final = datetime(year + 1, 1, 7, 23, 0, tzinfo=VN_TZ)
    return prov, final


def due_periods(now: datetime):
    """Các kỳ cần xử lý lưu trữ tại thời điểm now (giờ VN), gồm bắt kịp
    các tháng đã qua của năm hiện tại và kỳ năm trước nếu chưa chốt.
    Trả list dict {scope, year, month, phase} phase='provisional'|'final'
    là mốc cao nhất đã tới hạn; việc đã làm hay chưa do tầng DB quyết
    định theo trạng thái bản lưu hiện có."""
    out = []
    # Năm trước: chốt chính thức từ 07/01 năm nay.
    _, final_prev = period_bounds("year", now.year - 1)
    if now >= final_prev:
        out.append({"scope": "year", "year": now.year - 1, "month": 0,
                    "phase": "final"})
    # Tháng 12 năm trước cũng chốt 07/01.
    _, final_dec = period_bounds("month", now.year - 1, 12)
    if now >= final_dec:
        out.append({"scope": "month", "year": now.year - 1, "month": 12,
                    "phase": "final"})
    for month in range(1, 13):
        prov, final = period_bounds("month", now.year, month)
        if now >= final:
            out.append({"scope": "month", "year": now.year,
                        "month": month, "phase": "final"})
        elif now >= prov:
            out.append({"scope": "month", "year": now.year,
                        "month": month, "phase": "provisional"})
    prov_y, _ = period_bounds("year", now.year)
    if now >= prov_y:
        out.append({"scope": "year", "year": now.year, "month": 0,
                    "phase": "provisional"})
    return out
