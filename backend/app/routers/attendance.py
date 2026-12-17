"""Module "Chấm công Zalo & WhatsApp" (key: attendance).

Dashboard tổng hợp dữ liệu bot ghi nhận từ HAI module nguồn — wa_records
(WhatsApp, Hermes) và zalo_records (Zalo, zalo-personal-bot) — trình bày
dạng CHẤM CÔNG: mỗi dòng tổng hợp là một nhân viên × một ngày × một group,
kèm sự kiện đầu/cuối ngày và mốc check-in/check-out rõ ràng (nếu có).

- Nguồn sự kiện chấm công: record_type checkin / checkout / vitri (tin chia
  sẻ vị trí phía Zalo). Các loại khác (datlich, baocao, thongbao) chỉ xuất
  hiện ở view chi tiết sự kiện, không tính vào tổng hợp chấm công.
- QUY TẮC GIỜ IN / OUT (chủ hệ thống chốt 2026-11-20, bản LƯỢT GHÉ): tín
  hiệu được gộp theo LƯỢT GHÉ cửa hàng — cùng user/group/ngày, hai tín hiệu
  liên tiếp cách nhau dưới 45 phút là cùng một lượt (một lượt thường gồm
  vị trí + check-in ghi tên cửa hàng lúc đến, check-out + vị trí lúc rời).
  Giờ IN = tín hiệu ĐẦU lượt (vị trí 1); giờ OUT = tín hiệu CUỐI lượt
  (vị trí 2). Tên cửa hàng của lượt bổ sung/sửa được về sau qua bảng
  attendance_visit_notes (gắn theo bản ghi đầu lượt).
- Ngày chấm công tính theo Asia/Ho_Chi_Minh từ created_at.
- Bản ghi status='huy' bị loại khỏi tổng hợp và file xuất (vẫn xem được ở
  chi tiết sự kiện).
- Quyền: admin luôn xem được; vai trò khác cần quyền module "attendance"
  (can_view/can_edit) qua trang Phân quyền — cùng khuôn wa/zalo-records.
- LOGIC LỌC NGUỒN CHUẨN (2026-12-16): ba nguồn GPS | Zalo | WhatsApp
  TÁCH RIÊNG TUYỆT ĐỐI — mỗi lần lọc chỉ một nguồn, không trộn ở API,
  KPI, bảng hay file xuất. Không gửi source thì mặc định Zalo. GPS lấy
  từ gps_attendance + gps_pings (src nội bộ "app"); Zalo từ zalo_records;
  WhatsApp từ wa_records. Lọc theo phòng ban → user; user chưa gán mã
  NV/phòng ban thuộc nhóm "Chưa gán" để không mất dữ liệu.
- Xuất .xlsx: GET /api/attendance/export.xlsx theo ĐÚNG bộ lọc đang chọn,
  2 sheet "ChamCong" + "SuKien" (chi tiết), style openpyxl như export của
  module Công việc (todos). Từ 2026-11-30 (chủ hệ thống chốt): sheet
  ChamCong là danh sách sự kiện PHẲNG — một dòng = một sự kiện theo giờ,
  KHÔNG suy IN/OUT từ lượt ghé; tên cửa hàng ghép từ tin chữ đi kèm.
"""
import io
import math
import re
import unicodedata
from datetime import datetime
from typing import Optional
from zoneinfo import ZoneInfo

from fastapi import APIRouter, File, Header, HTTPException, UploadFile
from pydantic import BaseModel
from fastapi.responses import StreamingResponse

from ..core import firebase_store
from ..core.attendance_geo import detect_province, expand_place_abbreviations
from ..core.auth import verify_session
from ..core.db import execute, fetchall, fetchone, insert
from .auth import _get_effective_permissions
from .gps_attendance import ensure_gps_tables

router = APIRouter(prefix="/api/attendance", tags=["attendance"])

VN_TZ = ZoneInfo("Asia/Ho_Chi_Minh")
ATTEND_TYPES = ("checkin", "checkout", "vitri")
ALL_TYPES = ("datlich", "checkin", "baocao", "checkout", "thongbao", "vitri")
MAX_PAGE_SIZE = 100
EXPORT_LIMIT = 10000

_UNION = """
    SELECT 'zalo' AS src, id, record_type, sender_name, sender_id AS sender_key,
           group_name, title, content, place, NULL::text AS dept,
           lat::float8 AS lat, lng::float8 AS lng, status,
           COALESCE(msg_at, created_at) AS created_at
    FROM zalo_records
    UNION ALL
    SELECT 'whatsapp' AS src, id, record_type, sender_name,
           COALESCE(NULLIF(sender_phone, ''), sender_name) AS sender_key,
           group_name, title, content, place, NULL::text AS dept,
           lat::float8 AS lat, lng::float8 AS lng, status,
           COALESCE(msg_at, created_at) AS created_at
    FROM wa_records
    UNION ALL
    SELECT 'app' AS src, (id * 2) AS id, 'checkin' AS record_type,
           COALESCE(NULLIF(employee_name, ''), employee_code) AS sender_name,
           employee_code AS sender_key,
           CASE WHEN location_type = 'office' THEN 'App GPS - Văn phòng'
                ELSE 'App GPS - Từ xa' END AS group_name,
           COALESCE(NULLIF(office_name, ''), note, '') AS title,
           COALESCE(NULLIF(note, ''), office_name, '') AS content,
           COALESCE(NULLIF(office_name, ''), note, '') AS place,
           NULLIF(department, '') AS dept,
           check_in_lat::float8 AS lat, check_in_lng::float8 AS lng,
           status, check_in AS created_at
    FROM gps_attendance
    UNION ALL
    SELECT 'app' AS src, (id * 2 + 1) AS id, 'checkout' AS record_type,
           COALESCE(NULLIF(employee_name, ''), employee_code) AS sender_name,
           employee_code AS sender_key,
           CASE WHEN location_type = 'office' THEN 'App GPS - Văn phòng'
                ELSE 'App GPS - Từ xa' END AS group_name,
           COALESCE(NULLIF(office_name, ''), note, '') AS title,
           COALESCE(NULLIF(note, ''), office_name, '') AS content,
           COALESCE(NULLIF(office_name, ''), note, '') AS place,
           NULLIF(department, '') AS dept,
           COALESCE(check_out_lat, check_in_lat)::float8 AS lat,
           COALESCE(check_out_lng, check_in_lng)::float8 AS lng,
           status, check_out AS created_at
    FROM gps_attendance
    WHERE check_out IS NOT NULL
"""

_EVENT_COLS = """
    u.src, u.id, u.record_type, u.sender_name, u.sender_key, u.group_name,
    u.title, u.content, u.place, u.lat, u.lng, u.status, u.created_at,
    COALESCE(e.employee_code,
             CASE WHEN u.src = 'app' THEN u.sender_key END) AS employee_code,
    e.full_name AS employee_name,
    COALESCE(e.department, u.dept) AS employee_department
"""

# Ánh xạ danh tính: (src, sender_key) -> employees.employee_code qua bảng
# attendance_identities; riêng nguồn 'app' đã có sẵn employee_code trong sender_key.
_JOINS = """
    LEFT JOIN attendance_identities ai
      ON ai.source = u.src AND ai.sender_key = u.sender_key
    LEFT JOIN employees e
      ON e.employee_code = COALESCE(ai.employee_code, CASE WHEN u.src = 'app' THEN u.sender_key ELSE NULL END)
"""


# ---------------------------------------------------------------------------
# Xác thực — cùng khuôn zalo_records
# ---------------------------------------------------------------------------

def _require_attendance_user(
    x_user_code: Optional[str],
    x_user_role: Optional[str],
    x_user_dept: Optional[str],
    x_user_token: Optional[str],
) -> dict:
    user = verify_session(x_user_code, x_user_role, x_user_dept, x_user_token)
    if user["user_role"] == "admin":
        return user
    perms = _get_effective_permissions(user["user_code"])
    perm = perms.get("attendance") or {}
    if not (perm.get("can_view") or perm.get("can_edit")):
        raise HTTPException(403, "Bạn không có quyền truy cập module Chấm công")
    return user


def _auth(
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
) -> dict:
    ensure_gps_tables()
    return _require_attendance_user(x_user_code, x_user_role, x_user_dept, x_user_token)


def _require_attendance_edit(
    user: dict,
    msg: str = "Bạn không có quyền sửa dữ liệu Chấm công",
) -> None:
    if user["user_role"] == "admin":
        return
    perms = _get_effective_permissions(user["user_code"])
    if not (perms.get("attendance") or {}).get("can_edit"):
        raise HTTPException(403, msg)


# ---------------------------------------------------------------------------
# Bộ lọc dùng chung
# ---------------------------------------------------------------------------

def _parse_day(value: str, field: str):
    value = (value or "").strip()
    if not value:
        return None
    try:
        return datetime.strptime(value, "%Y-%m-%d").date()
    except ValueError:
        raise HTTPException(400, f"{field} phải dạng YYYY-MM-DD")


SOURCE_LABELS = {
    "zalo": "Zalo",
    "whatsapp": "WhatsApp",
    "gps": "GPS",
}
UNASSIGNED_DEPT = "__unassigned__"


def _norm_source(source: str) -> str:
    """Chuẩn hoá tham số nguồn: GPS | Zalo | WhatsApp tách riêng tuyệt
    đối, mỗi lần chỉ một nguồn. Rỗng = Zalo (kênh chính)."""
    source = (source or "").strip().lower()
    if source == "":
        return "zalo"
    if source in ("gps", "app"):
        return "gps"
    if source in ("zalo", "whatsapp"):
        return source
    raise HTTPException(400, "source phải là gps, zalo hoặc whatsapp")


def _source_clause(source: str, col: str = "u.src"):
    """Mệnh đề SQL lọc nguồn — chặn GPS ở tầng API, không chỉ ẩn frontend."""
    src = _norm_source(source)
    if src == "gps":
        return f"{col} = 'app'", {}
    return f"{col} = :source", {"source": src}


def _build_filters(source: str, group_name: str, q: str, types: str,
                   date_from: str, date_to: str, place: str = "",
                   department: str = "", sender_key: str = ""):
    clauses = []
    params: dict = {}
    clause, src_params = _source_clause(source)
    clauses.append(clause)
    params.update(src_params)
    place = (place or "").strip()
    if place:
        clauses.append(
            "(u.place ILIKE :place OR u.title ILIKE :place "
            "OR u.content ILIKE :place)"
        )
        params["place"] = f"%{place}%"
    department = (department or "").strip()
    if department == UNASSIGNED_DEPT:
        clauses.append("COALESCE(e.department, u.dept) IS NULL")
    elif department:
        clauses.append("COALESCE(e.department, u.dept) = :department")
        params["department"] = department
    sender_key = (sender_key or "").strip()
    if sender_key:
        clauses.append("u.sender_key = :sender_key")
        params["sender_key"] = sender_key
    group_name = (group_name or "").strip()
    if group_name:
        clauses.append("u.group_name = :group_name")
        params["group_name"] = group_name
    q = (q or "").strip()
    if q:
        clauses.append(
            "(u.sender_name ILIKE :q OR u.title ILIKE :q OR u.content ILIKE :q "
            "OR u.place ILIKE :q OR e.full_name ILIKE :q OR e.employee_code ILIKE :q)"
        )
        params["q"] = f"%{q}%"
    type_list = [t.strip() for t in (types or "").split(",") if t.strip()]
    for t in type_list:
        if t not in ALL_TYPES:
            raise HTTPException(400, f"record_type không hợp lệ: {t}")
    if type_list:
        placeholders = []
        for i, t in enumerate(type_list):
            key = f"type_{i}"
            placeholders.append(f":{key}")
            params[key] = t
        clauses.append(f"u.record_type IN ({', '.join(placeholders)})")
    d_from = _parse_day(date_from, "date_from")
    d_to = _parse_day(date_to, "date_to")
    if d_from and d_to and d_from > d_to:
        raise HTTPException(
            400, "Ngày bắt đầu không được lớn hơn ngày kết thúc")
    if d_from:
        clauses.append("(u.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date >= :date_from")
        params["date_from"] = d_from
    if d_to:
        clauses.append("(u.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date <= :date_to")
        params["date_to"] = d_to
    where = " AND ".join(clauses) if clauses else "1=1"
    return where, params



NAME_PAIR_MINUTES = 15


def _pair_vitri_places(events):
    """Ghép TÊN cho sự kiện vị trí chưa có tên: nhân viên thường gửi kèm một
    tin chữ ngắn ghi tên cửa hàng ngay trước/sau khi chia sẻ vị trí; các tin
    đó được bot ghi thành 'thongbao'. Lấy tin thongbao gần nhất (±15 phút,
    cùng nguồn/group/người/ngày) làm tên (place) cho sự kiện vị trí."""
    names = {}
    for e in events:
        if e["record_type"] == "thongbao" and e.get("status") != "huy" and (e.get("content") or "").strip():
            key = (str(_vn_day_of(e["created_at"])), e["src"],
                   e["group_name"], e["sender_key"])
            names.setdefault(key, []).append(e)
    if not names:
        return events
    for e in events:
        if e["record_type"] != "vitri" or (e.get("place") or "").strip():
            continue
        key = (str(_vn_day_of(e["created_at"])), e["src"],
               e["group_name"], e["sender_key"])
        best = None
        best_gap = None
        for n in names.get(key, []):
            gap = abs((n["created_at"] - e["created_at"]).total_seconds()) / 60.0
            if gap <= NAME_PAIR_MINUTES and (best_gap is None or gap < best_gap):
                best, best_gap = n, gap
        if best is not None:
            e["place"] = (best.get("content") or "").strip()
    return events


def _paired_name_for_window(name_index, v, window_minutes):
    """Tên cửa hàng ghép cho một lượt ghé chưa có tên: tin thongbao của cùng
    người/group/ngày nằm trong cửa sổ lượt ±window phút, lấy tin gần nhất."""
    key = (str(v["day"]), v["src"], v["group_name"], v["sender_key"])
    best = None
    best_gap = None
    for n in name_index.get(key, []):
        at = n["created_at"]
        if at < v["first_at"]:
            gap = (v["first_at"] - at).total_seconds() / 60.0
        elif at > v["last_at"]:
            gap = (at - v["last_at"]).total_seconds() / 60.0
        else:
            gap = 0.0
        if gap <= window_minutes and (best_gap is None or gap < best_gap):
            best, best_gap = n, gap
    return (best.get("content") or "").strip() if best else None


def _fetch_events(where: str, params: dict, limit: int, offset: int):
    rows = fetchall(
        f"SELECT {_EVENT_COLS} FROM ({_UNION}) u {_JOINS} WHERE {where} "
        "ORDER BY u.created_at DESC LIMIT :limit OFFSET :offset",
        {**params, "limit": limit, "offset": offset},
    )
    _pair_vitri_places(rows)
    return _apply_locations_to_events(rows, _load_locations())


VISIT_GAP_MINUTES = 45
VISIT_SPLIT_METERS = 200
EXPORT_MERGE_MINUTES = 5


def _dist_m(lat1, lng1, lat2, lng2):
    """Khoang cach giua hai toa do (met) - haversine."""
    r = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def _load_locations() -> list:
    """Tải toàn bộ danh mục địa điểm chuẩn từ DB."""
    return fetchall(
        "SELECT id, name, address, lat, lng, radius_m, aliases, updated_by, updated_at "
        "FROM attendance_locations ORDER BY name ASC",
        {},
    )


def _match_location(lat, lng, locations: list):
    """Tìm địa điểm chuẩn gần nhất chứa toạ độ (lat, lng) trong bán kính radius_m."""
    if lat is None or lng is None or not locations:
        return None
    best_loc = None
    best_dist = None
    for loc in locations:
        if abs(lat - loc["lat"]) > 0.05 or abs(lng - loc["lng"]) > 0.05:
            continue
        d = _dist_m(lat, lng, loc["lat"], loc["lng"])
        if d <= loc["radius_m"] and (best_dist is None or d < best_dist):
            best_loc, best_dist = loc, d
    if best_loc is None:
        return None
    return best_loc, round(best_dist)


def _apply_locations_to_events(events: list, locations: list) -> list:
    """So khớp toạ độ với danh mục địa điểm chuẩn, xác định Tỉnh/Thành phố
    và chuẩn hoá viết tắt địa điểm (giữ nguyên content gốc của nhân viên)."""
    if not events:
        return events

    vitris_by_key = {}
    for e in events:
        raw_place = (e.get("place") or "").strip()
        e["raw_place"] = raw_place
        lat, lng = e.get("lat"), e.get("lng")
        if lat is not None and lng is not None:
            e["province"] = detect_province(lat, lng)
            matched = _match_location(lat, lng, locations) if locations else None
            if matched:
                loc, dist_m = matched
                e["matched_location_id"] = loc["id"]
                e["matched_location_name"] = loc["name"]
                e["matched_location_address"] = loc["address"]
                e["matched_distance_m"] = dist_m
                e["place"] = loc["name"]
            elif raw_place:
                e["place"] = expand_place_abbreviations(raw_place, lat, lng)
            if e.get("record_type") == "vitri":
                key = (
                    str(_vn_day_of(e["created_at"])),
                    e["src"],
                    e["group_name"],
                    e["sender_key"],
                )
                vitris_by_key.setdefault(key, []).append(e)
        elif raw_place:
            e["place"] = expand_place_abbreviations(raw_place)

    # Lan truyền tỉnh/thành & tên địa điểm (hoặc toạ độ vitri để giải nghĩa viết tắt)
    # sang tin checkin/checkout đi kèm (<= 5 phút).
    if vitris_by_key:
        max_sec = EXPORT_MERGE_MINUTES * 60
        for e in events:
            if e.get("record_type") not in ("checkin", "checkout"):
                continue
            if e.get("lat") is not None and e.get("lng") is not None:
                continue
            key = (
                str(_vn_day_of(e["created_at"])),
                e["src"],
                e["group_name"],
                e["sender_key"],
            )
            best_v = None
            best_gap = None
            for v in vitris_by_key.get(key, []):
                gap = abs((e["created_at"] - v["created_at"]).total_seconds())
                if gap <= max_sec and (best_gap is None or gap < best_gap):
                    best_v, best_gap = v, gap
            if best_v is not None:
                if best_v.get("province") and not e.get("province"):
                    e["province"] = best_v["province"]
                if best_v.get("matched_location_name"):
                    e["matched_location_id"] = best_v["matched_location_id"]
                    e["matched_location_name"] = best_v["matched_location_name"]
                    e["matched_location_address"] = best_v["matched_location_address"]
                    e["matched_distance_m"] = best_v["matched_distance_m"]
                    e["place"] = best_v["matched_location_name"]
                elif e.get("raw_place"):
                    e["place"] = expand_place_abbreviations(
                        e["raw_place"], best_v.get("lat"), best_v.get("lng")
                    )
    return events


def _moved_too_far(current, sig):
    """Tin hieu vi tri moi cach diem vi tri gan nhat trong luot qua xa
    -> da sang cua hang khac, tach luot moi du chua qua 45 phut."""
    if sig["record_type"] != "vitri" or sig["lat"] is None or sig["lng"] is None:
        return False
    if current.get("_last_lat") is None or current.get("_last_lng") is None:
        return False
    return _dist_m(
        current["_last_lat"], current["_last_lng"], sig["lat"], sig["lng"]
    ) > VISIT_SPLIT_METERS


def _fetch_visits(where: str, params: dict):
    """Gộp tín hiệu chấm công thành từng LƯỢT GHÉ (một box = một lượt ghé
    cửa hàng): cùng người, cùng group, cùng ngày; hai tín hiệu liên tiếp
    cách nhau dưới VISIT_GAP_MINUTES phút thì cùng một lượt; NGOẠI LỆ: tín hiệu vị trí cách điểm vị trí trước trong lượt quá VISIT_SPLIT_METERS mét thì tách lượt mới (đã sang cửa hàng khác). Tên cửa hàng
    hiển thị = tên đã sửa tay (attendance_visit_notes) nếu có, không thì
    tên trích từ tin check-in/check-out trong lượt."""
    summary_where = (
        f"({where}) AND u.record_type IN ('checkin', 'checkout', 'vitri') "
        "AND u.status <> 'huy'"
    )
    signals = fetchall(
        f"""
        SELECT u.id, (u.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS day,
               u.src, u.group_name, u.sender_key, u.sender_name,
               COALESCE(e.employee_code,
                        CASE WHEN u.src = 'app' THEN u.sender_key END)
                   AS employee_code,
               e.full_name AS employee_name,
               COALESCE(e.department, u.dept) AS employee_department,
               u.record_type, u.place, u.lat, u.lng, u.created_at
        FROM ({_UNION}) u {_JOINS}
        WHERE {summary_where}
        ORDER BY day ASC, u.src, u.group_name, u.sender_key, u.created_at ASC
        """,
        params,
    )
    overrides = {
        (o["source"], o["record_id"]): o["place"]
        for o in fetchall(
            "SELECT source, record_id, place FROM attendance_visit_notes", {}
        )
    }
    name_rows = fetchall(
        f"""
        SELECT (u.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS day,
               u.src, u.group_name, u.sender_key, u.content, u.created_at
        FROM ({_UNION}) u {_JOINS}
        WHERE ({where}) AND u.record_type = 'thongbao' AND u.status <> 'huy'
        """,
        params,
    )
    name_index = {}
    for n in name_rows:
        if (n.get("content") or "").strip():
            k = (str(n["day"]), n["src"], n["group_name"], n["sender_key"])
            name_index.setdefault(k, []).append(n)
    visits = []
    counters = {}
    current = None
    for sig in signals:
        key = (sig["day"], sig["src"], sig["group_name"], sig["sender_key"])
        new_visit = current is None or current["_key"] != key
        if not new_visit:
            gap_min = (sig["created_at"] - current["_last_signal"]).total_seconds() / 60.0
            new_visit = gap_min > VISIT_GAP_MINUTES
            if not new_visit:
                new_visit = _moved_too_far(current, sig)
        if new_visit:
            counters[key] = counters.get(key, 0) + 1
            current = {
                "_key": key, "_last_signal": sig["created_at"],
                "first_record_id": sig["id"],
                "day": sig["day"], "src": sig["src"],
                "group_name": sig["group_name"], "sender_key": sig["sender_key"],
                "sender_name": sig["sender_name"],
                "employee_code": sig["employee_code"],
                "employee_name": sig["employee_name"],
                "employee_department": sig["employee_department"],
                "visit_no": counters[key],
                "first_at": sig["created_at"], "last_at": sig["created_at"],
                "first_type": sig["record_type"], "last_type": sig["record_type"],
                "events": 0, "checkins": 0, "checkouts": 0, "vitris": 0,
                "_places": [], "lat": None, "lng": None, "_last_lat": None, "_last_lng": None,
            }
            visits.append(current)
        current["_last_signal"] = sig["created_at"]
        current["last_at"] = sig["created_at"]
        current["last_type"] = sig["record_type"]
        current["events"] += 1
        if sig["record_type"] == "checkin":
            current["checkins"] += 1
        elif sig["record_type"] == "checkout":
            current["checkouts"] += 1
        elif sig["record_type"] == "vitri":
            current["vitris"] += 1
            if current["lat"] is None and sig["lat"] is not None:
                current["lat"], current["lng"] = sig["lat"], sig["lng"]
            if sig["lat"] is not None:
                current["_last_lat"], current["_last_lng"] = sig["lat"], sig["lng"]
        place = (sig["place"] or "").strip()
        if place and place not in current["_places"]:
            current["_places"].append(place)
    locations = _load_locations()
    totals = {}
    for v in visits:
        totals[v["_key"]] = totals.get(v["_key"], 0) + 1
    for v in visits:
        v["visit_total"] = totals[v["_key"]]
        v["duration_minutes"] = int(
            (v["last_at"] - v["first_at"]).total_seconds() // 60
        )
        override = overrides.get((v["src"], v["first_record_id"]))
        v["place_edited"] = override is not None
        v["province"] = detect_province(v.get("lat"), v.get("lng"))
        matched = (
            _match_location(v["lat"], v["lng"], locations)
            if override is None and v.get("lat") is not None and v.get("lng") is not None
            else None
        )
        if override is not None:
            v["places"] = override
        elif matched is not None:
            loc, dist_m = matched
            v["places"] = loc["name"]
            v["matched_location_name"] = loc["name"]
            v["matched_distance_m"] = dist_m
        else:
            raw_places = "; ".join(v["_places"]) or None
            if not raw_places and name_index:
                raw_places = _paired_name_for_window(name_index, v, NAME_PAIR_MINUTES)
            v["places"] = (
                expand_place_abbreviations(raw_places, v.get("lat"), v.get("lng"))
                if raw_places else None
            )
        del v["_key"], v["_last_signal"], v["_places"], v["_last_lat"], v["_last_lng"]
    visits.sort(key=lambda v: (str(v["day"]), v["group_name"], v["sender_name"], v["first_at"]))
    visits.sort(key=lambda v: str(v["day"]), reverse=True)
    return visits


@router.get("/filter-options")
def list_filter_options(
    source: str = "",
    department: str = "",
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    """Danh mục lọc Phòng ban → User theo đúng một nguồn. Chọn phòng ban
    thì users chỉ còn người thuộc phòng đó; chưa gán mã NV/phòng ban nằm
    ở nhóm Chưa gán để không mất dữ liệu Zalo/WhatsApp."""
    _auth(x_user_code, x_user_role, x_user_dept, x_user_token)
    clause, params = _source_clause(source)
    senders = fetchall(
        f"""
        SELECT u.src, u.sender_key, MAX(u.sender_name) AS sender_name,
               COALESCE(MAX(e.employee_code),
                        CASE WHEN MAX(u.src) = 'app' THEN u.sender_key END)
                   AS employee_code,
               MAX(e.full_name) AS employee_name,
               COALESCE(MAX(e.department), MAX(u.dept)) AS department,
               COUNT(*) AS records, MAX(u.created_at) AS last_at
        FROM ({_UNION}) u {_JOINS}
        WHERE {clause}
        GROUP BY u.src, u.sender_key
        ORDER BY department NULLS LAST, sender_name
        """,
        params,
    )
    dept_counts: dict = {}
    for row in senders:
        key = row["department"] or UNASSIGNED_DEPT
        dept_counts[key] = dept_counts.get(key, 0) + 1
    departments = [
        {"value": k, "label": "Chưa gán phòng ban" if k == UNASSIGNED_DEPT else k,
         "users": c}
        for k, c in sorted(dept_counts.items(),
                           key=lambda kv: (kv[0] == UNASSIGNED_DEPT, kv[0]))
    ]
    department = (department or "").strip()
    users = senders
    if department == UNASSIGNED_DEPT:
        users = [r for r in senders if not r["department"]]
    elif department:
        users = [r for r in senders if r["department"] == department]
    return {"source": _norm_source(source), "departments": departments,
            "users": users}


@router.get("/groups")
def list_groups(
    source: str = "",
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    _auth(x_user_code, x_user_role, x_user_dept, x_user_token)
    clause, params = _source_clause(source, col="src")
    rows = fetchall(
        f"SELECT src, group_name, COUNT(*) AS records FROM ({_UNION}) u "
        f"WHERE {clause} "
        "GROUP BY src, group_name ORDER BY src ASC, group_name ASC",
        params,
    )
    return {"data": rows, "source": _norm_source(source)}


@router.get("/events")
def list_events(
    source: str = "",
    group_name: str = "",
    q: str = "",
    types: str = "",
    place: str = "",
    department: str = "",
    sender_key: str = "",
    date_from: str = "",
    date_to: str = "",
    page: int = 1,
    page_size: int = 20,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    _auth(x_user_code, x_user_role, x_user_dept, x_user_token)
    page = max(1, page)
    page_size = max(1, min(page_size, MAX_PAGE_SIZE))
    where, params = _build_filters(source, group_name, q, types, date_from,
                                   date_to, place, department, sender_key)
    total_row = fetchone(
        f"SELECT COUNT(*) AS total FROM ({_UNION}) u {_JOINS} WHERE {where}", params
    )
    total = int((total_row or {}).get("total", 0))
    rows = _fetch_events(where, params, page_size, (page - 1) * page_size)
    return {"data": rows, "total": total, "page": page, "page_size": page_size}


@router.get("/summary")
def list_summary(
    source: str = "",
    group_name: str = "",
    q: str = "",
    types: str = "",
    place: str = "",
    department: str = "",
    sender_key: str = "",
    date_from: str = "",
    date_to: str = "",
    page: int = 1,
    page_size: int = 20,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    _auth(x_user_code, x_user_role, x_user_dept, x_user_token)
    page = max(1, page)
    page_size = max(1, min(page_size, MAX_PAGE_SIZE))
    where, params = _build_filters(source, group_name, q, "", date_from,
                                   date_to, "", department, sender_key)
    visits = _fetch_visits(where, params)
    # Lọc loại sự kiện / địa điểm ở tầng lượt ghé (giữ nguyên cách gộp lượt,
    # tên địa điểm hiển thị gồm cả tên địa điểm chuẩn khớp toạ độ).
    type_list = [t.strip() for t in (types or "").split(",") if t.strip()]
    for t in type_list:
        if t not in ATTEND_TYPES:
            raise HTTPException(400, f"types cho tổng hợp phải là {ATTEND_TYPES}")
    if type_list:
        count_key = {"checkin": "checkins", "checkout": "checkouts",
                     "vitri": "vitris"}
        visits = [v for v in visits
                  if any(v[count_key[t]] > 0 for t in type_list)]
    place_q = _unaccent((place or "").strip().lower())
    if place_q:
        visits = [
            v for v in visits
            if place_q in _unaccent(
                f"{v.get('places') or ''} {v.get('province') or ''} "
                f"{v.get('group_name') or ''}".lower())
        ]
    if _norm_source(source) == "gps" and visits:
        ping_rows = fetchall(
            """
            SELECT employee_code,
                   (recorded_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS day,
                   COUNT(*) AS ping_count, MAX(recorded_at) AS last_ping_at
            FROM gps_pings
            GROUP BY employee_code, day
            """,
            {},
        )
        ping_map = {(r["employee_code"], str(r["day"])): r for r in ping_rows}
        for v in visits:
            pr = ping_map.get((v["sender_key"], str(v["day"])))
            v["ping_count"] = int(pr["ping_count"]) if pr else 0
            v["last_ping_at"] = pr["last_ping_at"] if pr else None
    total = len(visits)
    by_source: dict = {}
    for v in visits:
        by_source[v["src"]] = by_source.get(v["src"], 0) + 1
    stats = {
        "visits": total,
        "employees": len({(v["src"], v["sender_key"]) for v in visits}),
        "events": sum(v["events"] for v in visits),
        "checkins": sum(v["checkins"] for v in visits),
        "checkouts": sum(v["checkouts"] for v in visits),
        "vitris": sum(v["vitris"] for v in visits),
        "pings": sum(v.get("ping_count", 0) for v in visits),
        "by_source": by_source,
    }
    start = (page - 1) * page_size
    return {
        "data": visits[start:start + page_size],
        "total": total, "page": page, "page_size": page_size,
        "stats": stats, "source": _norm_source(source),
    }


# ---------------------------------------------------------------------------
# Ánh xạ danh tính: (nguồn, sender_key) -> mã nhân viên (employees)
# ---------------------------------------------------------------------------

def _norm_name(value: str) -> str:
    return re.sub(r"\s+", " ", (value or "").lower().strip())


def _unaccent(value: str) -> str:
    text = unicodedata.normalize("NFD", value or "")
    text = "".join(c for c in text if unicodedata.category(c) != "Mn")
    return text.replace("đ", "d").replace("Đ", "D").lower().strip()


def _suggestions(sender_name: str, emps: list) -> list:
    sn, su = _norm_name(sender_name), _unaccent(sender_name)
    exact, fuzzy = [], []
    for e in emps:
        en, eu = _norm_name(e["full_name"]), _unaccent(e["full_name"])
        item = {
            "employee_code": e["employee_code"],
            "full_name": e["full_name"],
            "department": e["department"],
        }
        if en == sn or eu == su:
            exact.append({**item, "match": "exact"})
        elif (
            en.endswith(" " + sn) or eu.endswith(" " + su)
            or en.split(" ")[-1] == sn or eu.split(" ")[-1] == su
        ):
            fuzzy.append({**item, "match": "fuzzy"})
    return (exact + fuzzy)[:5]


def _vn_day_of(dt):
    return dt.astimezone(ZoneInfo("Asia/Ho_Chi_Minh")).date()


def _fetch_visit_feed(where: str, params: dict):
    """Trang Chi tiết dạng BOX LƯỢT GHÉ: tín hiệu chấm công của một lượt nằm
    chung một box (kèm từng tin gốc bên trong để đối chiếu); các loại tin
    khác (thông báo, đặt lịch, báo cáo...) đứng riêng từng thẻ như cũ."""
    events = _fetch_events(where, params, 3000, 0)
    overrides = {
        (o["source"], o["record_id"]): o["place"]
        for o in fetchall(
            "SELECT source, record_id, place FROM attendance_visit_notes", {}
        )
    }
    signals = [
        e for e in events
        if e["record_type"] in ("checkin", "checkout", "vitri") and e["status"] != "huy"
    ]
    signals.sort(
        key=lambda e: (
            str(_vn_day_of(e["created_at"])), e["src"], e["group_name"],
            e["sender_key"], e["created_at"],
        )
    )
    boxes = []
    counters = {}
    consumed = set()
    current = None
    for sig in signals:
        day = _vn_day_of(sig["created_at"])
        key = (day, sig["src"], sig["group_name"], sig["sender_key"])
        new_visit = current is None or current["_key"] != key
        if not new_visit:
            gap_min = (sig["created_at"] - current["_last_signal"]).total_seconds() / 60.0
            new_visit = gap_min > VISIT_GAP_MINUTES
            if not new_visit:
                new_visit = _moved_too_far(current, sig)
        if new_visit:
            counters[key] = counters.get(key, 0) + 1
            current = {
                "_key": key, "_last_signal": sig["created_at"],
                "kind": "visit",
                "first_record_id": sig["id"],
                "day": day, "src": sig["src"],
                "group_name": sig["group_name"], "sender_key": sig["sender_key"],
                "sender_name": sig["sender_name"],
                "employee_code": sig["employee_code"],
                "employee_name": sig["employee_name"],
                "employee_department": sig["employee_department"],
                "visit_no": counters[key],
                "first_at": sig["created_at"], "last_at": sig["created_at"],
                "first_type": sig["record_type"], "last_type": sig["record_type"],
                "events": 0, "checkins": 0, "checkouts": 0, "vitris": 0,
                "_places": [], "lat": None, "lng": None, "_last_lat": None, "_last_lng": None,
                "signals": [],
            }
            boxes.append(current)
        current["_last_signal"] = sig["created_at"]
        current["last_at"] = sig["created_at"]
        current["last_type"] = sig["record_type"]
        current["events"] += 1
        if sig["record_type"] == "checkin":
            current["checkins"] += 1
        elif sig["record_type"] == "checkout":
            current["checkouts"] += 1
        elif sig["record_type"] == "vitri":
            current["vitris"] += 1
            if current["lat"] is None and sig["lat"] is not None:
                current["lat"], current["lng"] = sig["lat"], sig["lng"]
            if sig["lat"] is not None:
                current["_last_lat"], current["_last_lng"] = sig["lat"], sig["lng"]
        place = (sig["place"] or "").strip()
        if place and place not in current["_places"]:
            current["_places"].append(place)
        current["signals"].append({
            "id": sig["id"], "record_type": sig["record_type"],
            "title": sig["title"], "content": sig["content"],
            "place": sig["place"], "lat": sig["lat"], "lng": sig["lng"],
            "status": sig["status"], "created_at": sig["created_at"],
        })
        consumed.add((sig["src"], sig["id"]))
    totals = {}
    for b in boxes:
        totals[b["_key"]] = totals.get(b["_key"], 0) + 1
    feed = []
    for b in boxes:
        b["visit_total"] = totals[b["_key"]]
        b["duration_minutes"] = int(
            (b["last_at"] - b["first_at"]).total_seconds() // 60
        )
        override = overrides.get((b["src"], b["first_record_id"]))
        b["place_edited"] = override is not None
        b["places"] = override if override is not None else ("; ".join(b["_places"]) or None)
        del b["_key"], b["_last_signal"], b["_places"], b["_last_lat"], b["_last_lng"]
        feed.append(b)
    for e in events:
        if (e["src"], e["id"]) not in consumed:
            feed.append({"kind": "single", "record": e})
    feed.sort(
        key=lambda item: item["last_at"] if item["kind"] == "visit" else item["record"]["created_at"],
        reverse=True,
    )
    return feed


@router.get("/visit-events")
def list_visit_events(
    source: str = "",
    group_name: str = "",
    q: str = "",
    types: str = "",
    place: str = "",
    department: str = "",
    sender_key: str = "",
    date_from: str = "",
    date_to: str = "",
    page: int = 1,
    page_size: int = 20,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    _auth(x_user_code, x_user_role, x_user_dept, x_user_token)
    page = max(1, page)
    page_size = max(1, min(page_size, MAX_PAGE_SIZE))
    where, params = _build_filters(source, group_name, q, types, date_from,
                                   date_to, place, department, sender_key)
    feed = _fetch_visit_feed(where, params)
    total = len(feed)
    start = (page - 1) * page_size
    return {
        "data": feed[start:start + page_size],
        "total": total, "page": page, "page_size": page_size,
    }


@router.get("/identities")
def list_identities(
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    _auth(x_user_code, x_user_role, x_user_dept, x_user_token)
    senders = fetchall(
        f"""
        SELECT src, sender_key, MAX(sender_name) AS sender_name,
               STRING_AGG(DISTINCT group_name, '; ') AS groups,
               COUNT(*) AS records
        FROM ({_UNION}) u
        WHERE u.src IN ('zalo', 'whatsapp')
        GROUP BY src, sender_key
        ORDER BY sender_name
        """,
        {},
    )
    mappings = {
        (m["source"], m["sender_key"]): m
        for m in fetchall(
            "SELECT source, sender_key, employee_code, origin FROM attendance_identities",
            {},
        )
    }
    emps = fetchall(
        "SELECT employee_code, full_name, department FROM employees ORDER BY full_name",
        {},
    )
    emp_by_code = {e["employee_code"]: e for e in emps}
    out = []
    for row in senders:
        m = mappings.get((row["src"], row["sender_key"]))
        code = m["employee_code"] if m else None
        emp = emp_by_code.get(code) if code else None
        out.append({
            **row,
            "employee_code": code,
            "origin": m["origin"] if m else None,
            "employee_name": emp["full_name"] if emp else None,
            "employee_department": emp["department"] if emp else None,
            "suggestions": [] if code else _suggestions(row["sender_name"], emps),
        })
    return {"data": out, "employees": emps}


class IdentityUpdate(BaseModel):
    source: str
    sender_key: str
    employee_code: Optional[str] = None


@router.put("/identities")
def update_identity(
    body: IdentityUpdate,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    user = _auth(x_user_code, x_user_role, x_user_dept, x_user_token)
    if user["user_role"] != "admin":
        perms = _get_effective_permissions(user["user_code"])
        if not (perms.get("attendance") or {}).get("can_edit"):
            raise HTTPException(403, "Bạn không có quyền gán mã nhân viên")
    if body.source not in ("zalo", "whatsapp"):
        raise HTTPException(400, "source phải là zalo hoặc whatsapp")
    code = (body.employee_code or "").strip()
    if code:
        emp = fetchone(
            "SELECT employee_code FROM employees WHERE employee_code = :c",
            {"c": code},
        )
        if not emp:
            raise HTTPException(400, "Mã nhân viên không tồn tại trong bảng nhân viên")
        execute(
            """
            INSERT INTO attendance_identities
                (source, sender_key, employee_code, origin, updated_by, updated_at)
            VALUES (:src, :sk, :code, 'manual', :by, now())
            ON CONFLICT (source, sender_key) DO UPDATE SET
                employee_code = EXCLUDED.employee_code,
                origin = 'manual',
                updated_by = EXCLUDED.updated_by,
                updated_at = now()
            """,
            {"src": body.source, "sk": body.sender_key, "code": code, "by": user["user_code"]},
        )
    else:
        execute(
            "DELETE FROM attendance_identities WHERE source = :src AND sender_key = :sk",
            {"src": body.source, "sk": body.sender_key},
        )
    return {"success": True}

# ---------------------------------------------------------------------------
# Tên cửa hàng của lượt ghé: bổ sung / sửa tay (attendance_visit_notes)
# ---------------------------------------------------------------------------

class VisitPlaceUpdate(BaseModel):
    source: str
    record_id: int
    place: Optional[str] = None


@router.put("/visit-place")
def update_visit_place(
    body: VisitPlaceUpdate,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    user = _auth(x_user_code, x_user_role, x_user_dept, x_user_token)
    if user["user_role"] != "admin":
        perms = _get_effective_permissions(user["user_code"])
        if not (perms.get("attendance") or {}).get("can_edit"):
            raise HTTPException(403, "Bạn không có quyền sửa tên cửa hàng")
    if body.source not in ("zalo", "whatsapp"):
        raise HTTPException(400, "source phải là zalo hoặc whatsapp")
    place = (body.place or "").strip()
    if place:
        execute(
            """
            INSERT INTO attendance_visit_notes (source, record_id, place, updated_by, updated_at)
            VALUES (:src, :rid, :place, :by, now())
            ON CONFLICT (source, record_id) DO UPDATE SET
                place = EXCLUDED.place,
                updated_by = EXCLUDED.updated_by,
                updated_at = now()
            """,
            {"src": body.source, "rid": body.record_id, "place": place, "by": user["user_code"]},
        )
    else:
        execute(
            "DELETE FROM attendance_visit_notes WHERE source = :src AND record_id = :rid",
            {"src": body.source, "rid": body.record_id},
        )
    return {"success": True}


# ---------------------------------------------------------------------------
# Danh mục địa điểm chuẩn & gom cụm toạ độ hay gặp (attendance_locations)
# ---------------------------------------------------------------------------

CLUSTER_RADIUS_M = 150


class LocationPayload(BaseModel):
    name: str
    address: str = ""
    lat: float
    lng: float
    radius_m: int = 200
    aliases: str = ""


def _validate_location_payload(body: LocationPayload) -> dict:
    name = (body.name or "").strip()
    if not name:
        raise HTTPException(400, "Tên địa điểm không được trống")
    if not (-90 <= body.lat <= 90) or not (-180 <= body.lng <= 180):
        raise HTTPException(400, "Toạ độ lat/lng không hợp lệ")
    if not (20 <= int(body.radius_m) <= 5000):
        raise HTTPException(400, "Bán kính phải từ 20 đến 5000 mét")
    return {
        "name": name,
        "address": (body.address or "").strip(),
        "lat": float(body.lat),
        "lng": float(body.lng),
        "radius_m": int(body.radius_m),
        "aliases": (body.aliases or "").strip(),
    }


def _find_nearby_sample_text(vitri_row: dict, text_index: dict) -> str:
    key = (
        str(_vn_day_of(vitri_row["created_at"])),
        vitri_row["src"],
        vitri_row["group_name"],
        vitri_row["sender_key"],
    )
    best = None
    best_gap = None
    for t in text_index.get(key, []):
        gap = abs((t["created_at"] - vitri_row["created_at"]).total_seconds())
        if gap <= 300 and (best_gap is None or gap < best_gap):
            best, best_gap = t, gap
    if best is not None:
        return (best.get("content") or best.get("place") or "").strip()
    return (vitri_row.get("place") or "").strip()


@router.get("/locations")
def list_locations(
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    _auth(x_user_code, x_user_role, x_user_dept, x_user_token)
    locations = _load_locations()
    vitri_rows = fetchall(
        f"""
        SELECT u.src, u.group_name, u.sender_key, u.place,
               u.lat, u.lng, u.created_at
        FROM ({_UNION}) u
        WHERE u.src IN ('zalo', 'whatsapp')
          AND u.record_type = 'vitri'
          AND u.lat IS NOT NULL AND u.lng IS NOT NULL
          AND u.status <> 'huy'
        ORDER BY u.created_at DESC
        """,
        {},
    )
    text_rows = fetchall(
        f"""
        SELECT u.src, u.group_name, u.sender_key, u.place, u.content, u.created_at
        FROM ({_UNION}) u
        WHERE u.src IN ('zalo', 'whatsapp')
          AND u.record_type IN ('checkin', 'checkout', 'thongbao')
          AND u.status <> 'huy'
        """,
        {},
    )
    text_index = {}
    for t in text_rows:
        if (t.get("content") or t.get("place") or "").strip():
            key = (str(_vn_day_of(t["created_at"])), t["src"], t["group_name"], t["sender_key"])
            text_index.setdefault(key, []).append(t)

    matched_counts = {loc["id"]: 0 for loc in locations}
    clusters = []
    for row in vitri_rows:
        matched = _match_location(row["lat"], row["lng"], locations)
        if matched is not None:
            matched_counts[matched[0]["id"]] += 1
            continue

        sample = _find_nearby_sample_text(row, text_index)
        target = None
        for c in clusters:
            c_lat = c["lat_sum"] / c["count"]
            c_lng = c["lng_sum"] / c["count"]
            if abs(row["lat"] - c_lat) > 0.02 or abs(row["lng"] - c_lng) > 0.02:
                continue
            if _dist_m(c_lat, c_lng, row["lat"], row["lng"]) <= CLUSTER_RADIUS_M:
                target = c
                break
        if target is None:
            target = {
                "lat_sum": 0.0, "lng_sum": 0.0, "count": 0,
                "senders": set(), "groups": set(),
                "last_seen": row["created_at"], "text_counts": {},
            }
            clusters.append(target)
        target["lat_sum"] += row["lat"]
        target["lng_sum"] += row["lng"]
        target["count"] += 1
        target["senders"].add((row["src"], row["sender_key"]))
        if row["group_name"]:
            target["groups"].add(row["group_name"])
        if row["created_at"] > target["last_seen"]:
            target["last_seen"] = row["created_at"]
        if sample:
            target["text_counts"][sample] = target["text_counts"].get(sample, 0) + 1

    locations_out = [
        {**loc, "matched_records": matched_counts.get(loc["id"], 0)}
        for loc in locations
    ]
    clusters.sort(key=lambda c: (c["count"], c["last_seen"]), reverse=True)
    clusters_out = []
    for c in clusters[:50]:
        c_lat = round(c["lat_sum"] / c["count"], 6)
        c_lng = round(c["lng_sum"] / c["count"], 6)
        top_texts = [
            t for t, _ in sorted(c["text_counts"].items(), key=lambda x: (-x[1], x[0]))[:5]
        ]
        clusters_out.append({
            "lat": c_lat,
            "lng": c_lng,
            "province": detect_province(c_lat, c_lng),
            "suggested_name": expand_place_abbreviations(top_texts[0], c_lat, c_lng) if top_texts else "",
            "count": c["count"],
            "senders_count": len(c["senders"]),
            "sample_texts": top_texts,
            "groups": sorted(c["groups"])[:3],
            "last_seen": c["last_seen"],
        })
    return {"locations": locations_out, "clusters": clusters_out}


@router.post("/locations")
def create_location(
    body: LocationPayload,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    user = _auth(x_user_code, x_user_role, x_user_dept, x_user_token)
    _require_attendance_edit(user, "Bạn không có quyền thêm địa điểm chuẩn")
    data = _validate_location_payload(body)
    new_id = insert(
        """
        INSERT INTO attendance_locations
            (name, address, lat, lng, radius_m, aliases, updated_by, updated_at)
        VALUES (:name, :address, :lat, :lng, :radius_m, :aliases, :by, now())
        RETURNING id
        """,
        {**data, "by": user["user_code"]},
    )
    row = fetchone(
        "SELECT id, name, address, lat, lng, radius_m, aliases, updated_by, updated_at "
        "FROM attendance_locations WHERE id = :id",
        {"id": new_id},
    )
    if row:
        firebase_store.upsert_doc_async("gps_offices", str(row["id"]), {
            "id": row["id"], "name": row["name"], "address": row.get("address") or "",
            "latitude": float(row["lat"]), "longitude": float(row["lng"]),
            "radius": int(row.get("radius_m") or 200), "aliases": row.get("aliases") or "",
        })
    return {"success": True, "data": row}


@router.get("/locations/template.xlsx")
def download_locations_template(
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    _auth(x_user_code, x_user_role, x_user_dept, x_user_token)
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font, PatternFill

    wb = Workbook()
    ws = wb.active
    ws.title = "DiaDiemChuan"
    headers = ["Tên địa điểm", "Địa chỉ", "Vĩ độ (lat)", "Kinh độ (lng)", "Bán kính (m)", "Viết tắt"]
    header_font = Font(name="Calibri", size=11, bold=True, color="FFFFFF")
    header_fill = PatternFill(start_color="4472C4", end_color="4472C4", fill_type="solid")
    for idx, h in enumerate(headers, start=1):
        cell = ws.cell(row=1, column=idx, value=h)
        cell.font = header_font
        cell.fill = header_fill
        cell.alignment = Alignment(horizontal="center", vertical="center")
    ws.append([
        "Văn phòng Golden Farm",
        "An Phú, TP. Thủ Đức, TP.HCM",
        10.808,
        106.75305,
        200,
        "vp, văn phòng",
    ])
    for col, w in zip("ABCDEF", [28, 38, 16, 16, 15, 24]):
        ws.column_dimensions[col].width = w
    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    return StreamingResponse(
        buf,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={
            "Content-Disposition": 'attachment; filename="mau-dia-diem-chuan.xlsx"',
            "Content-Length": str(buf.getbuffer().nbytes),
        },
    )


def _detect_location_columns(header_row) -> dict:
    cols = {}
    for idx, raw in enumerate(header_row):
        norm = _unaccent(str(raw or ""))
        if not norm:
            continue
        if "name" not in cols and any(k in norm for k in ("ten", "name", "dia diem", "cua hang", "sieu thi")):
            cols["name"] = idx
        elif "address" not in cols and any(k in norm for k in ("dia chi", "address")):
            cols["address"] = idx
        elif "lat" not in cols and ("lat" in norm or "vi do" in norm):
            cols["lat"] = idx
        elif "lng" not in cols and any(k in norm for k in ("lng", "lon", "kinh do")):
            cols["lng"] = idx
        elif "coords" not in cols and any(k in norm for k in ("toa do", "coord")):
            cols["coords"] = idx
        elif "radius" not in cols and any(k in norm for k in ("ban kinh", "radius")):
            cols["radius"] = idx
        elif "aliases" not in cols and any(k in norm for k in ("viet tat", "alias")):
            cols["aliases"] = idx
    return cols


def _parse_float_pair(row_vals, cols: dict):
    lat_val = row_vals[cols["lat"]] if "lat" in cols and cols["lat"] < len(row_vals) else None
    lng_val = row_vals[cols["lng"]] if "lng" in cols and cols["lng"] < len(row_vals) else None
    if lat_val is not None and lng_val is not None and str(lat_val).strip() and str(lng_val).strip():
        return float(str(lat_val).strip().replace(",", ".")), float(str(lng_val).strip().replace(",", "."))
    if "coords" in cols and cols["coords"] < len(row_vals):
        raw = str(row_vals[cols["coords"]] or "").strip()
        parts = [p.strip() for p in raw.split(",") if p.strip()]
        if len(parts) == 2:
            return float(parts[0]), float(parts[1])
    raise ValueError("Thiếu hoặc sai toạ độ lat/lng")


@router.post("/locations/import")
async def import_locations(
    file: UploadFile = File(...),
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    user = _auth(x_user_code, x_user_role, x_user_dept, x_user_token)
    _require_attendance_edit(user, "Bạn không có quyền import địa điểm chuẩn")
    raw_bytes = await file.read()
    if not raw_bytes:
        raise HTTPException(400, "File trống")
    from openpyxl import load_workbook

    try:
        wb = load_workbook(io.BytesIO(raw_bytes), data_only=True)
    except Exception:
        raise HTTPException(400, "Không đọc được file Excel (.xlsx)")
    ws = wb.active
    rows_iter = ws.iter_rows(values_only=True)
    header = next(rows_iter, None)
    if not header:
        raise HTTPException(400, "File Excel không có dòng tiêu đề")
    cols = _detect_location_columns(header)
    if "name" not in cols or (("lat" not in cols or "lng" not in cols) and "coords" not in cols):
        raise HTTPException(400, "File phải có cột Tên địa điểm và Vĩ độ/Kinh độ (hoặc Toạ độ)")

    existing = {
        loc["name"].strip().lower(): loc["id"]
        for loc in _load_locations()
    }
    inserted, updated, skipped = 0, 0, 0
    errors = []
    for row_idx, row_vals in enumerate(rows_iter, start=2):
        if not row_vals or all(v is None or str(v).strip() == "" for v in row_vals):
            continue
        name = str(row_vals[cols["name"]] or "").strip() if cols["name"] < len(row_vals) else ""
        if not name:
            skipped += 1
            errors.append(f"Dòng {row_idx}: thiếu tên địa điểm")
            continue
        try:
            lat, lng = _parse_float_pair(row_vals, cols)
            if not (-90 <= lat <= 90) or not (-180 <= lng <= 180):
                raise ValueError("Toạ độ ngoài phạm vi")
        except Exception as exc:
            skipped += 1
            errors.append(f"Dòng {row_idx} ({name}): {exc}")
            continue

        address = str(row_vals[cols["address"]] or "").strip() if "address" in cols and cols["address"] < len(row_vals) else ""
        aliases = str(row_vals[cols["aliases"]] or "").strip() if "aliases" in cols and cols["aliases"] < len(row_vals) else ""
        radius_m = 200
        if "radius" in cols and cols["radius"] < len(row_vals) and row_vals[cols["radius"]] is not None:
            try:
                radius_m = max(20, min(5000, int(float(row_vals[cols["radius"]]))))
            except (TypeError, ValueError):
                radius_m = 200

        norm_key = name.lower()
        params = {
            "name": name, "address": address, "lat": lat, "lng": lng,
            "radius_m": radius_m, "aliases": aliases, "by": user["user_code"],
        }
        if norm_key in existing:
            execute(
                """
                UPDATE attendance_locations
                SET name = :name, address = :address, lat = :lat, lng = :lng,
                    radius_m = :radius_m, aliases = :aliases, updated_by = :by, updated_at = now()
                WHERE id = :id
                """,
                {**params, "id": existing[norm_key]},
            )
            updated += 1
        else:
            new_id = insert(
                """
                INSERT INTO attendance_locations
                    (name, address, lat, lng, radius_m, aliases, updated_by, updated_at)
                VALUES (:name, :address, :lat, :lng, :radius_m, :aliases, :by, now())
                RETURNING id
                """,
                params,
            )
            existing[norm_key] = new_id
            inserted += 1

    return {
        "success": True,
        "inserted": inserted,
        "updated": updated,
        "skipped": skipped,
        "errors": errors[:20],
    }


@router.put("/locations/{location_id}")
def update_location(
    location_id: int,
    body: LocationPayload,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    user = _auth(x_user_code, x_user_role, x_user_dept, x_user_token)
    _require_attendance_edit(user, "Bạn không có quyền sửa địa điểm chuẩn")
    row = fetchone("SELECT id FROM attendance_locations WHERE id = :id", {"id": location_id})
    if not row:
        raise HTTPException(404, "Không tìm thấy địa điểm chuẩn")
    data = _validate_location_payload(body)
    execute(
        """
        UPDATE attendance_locations
        SET name = :name, address = :address, lat = :lat, lng = :lng,
            radius_m = :radius_m, aliases = :aliases, updated_by = :by, updated_at = now()
        WHERE id = :id
        """,
        {**data, "by": user["user_code"], "id": location_id},
    )
    updated = fetchone(
        "SELECT id, name, address, lat, lng, radius_m, aliases, updated_by, updated_at "
        "FROM attendance_locations WHERE id = :id",
        {"id": location_id},
    )
    if updated:
        firebase_store.upsert_doc_async("gps_offices", str(updated["id"]), {
            "id": updated["id"], "name": updated["name"], "address": updated.get("address") or "",
            "latitude": float(updated["lat"]), "longitude": float(updated["lng"]),
            "radius": int(updated.get("radius_m") or 200), "aliases": updated.get("aliases") or "",
        })
    return {"success": True, "data": updated}


@router.delete("/locations/{location_id}")
def delete_location(
    location_id: int,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    user = _auth(x_user_code, x_user_role, x_user_dept, x_user_token)
    _require_attendance_edit(user, "Bạn không có quyền xoá địa điểm chuẩn")
    row = fetchone("SELECT id FROM attendance_locations WHERE id = :id", {"id": location_id})
    if not row:
        raise HTTPException(404, "Không tìm thấy địa điểm chuẩn")
    execute("DELETE FROM attendance_locations WHERE id = :id", {"id": location_id})
    firebase_store.delete_doc_async("gps_offices", str(location_id))
    return {"success": True}


# ---------------------------------------------------------------------------
# Xuất Excel — cùng bộ lọc, 2 sheet: tổng hợp chấm công + chi tiết sự kiện
# ---------------------------------------------------------------------------

def _vn(dt):
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=ZoneInfo("UTC"))
    return dt.astimezone(VN_TZ)


EXPORT_DUP_VITRI_SECONDS = 60
EXPORT_DUP_VITRI_METERS = 50
EXPORT_FOLLOWUP_TEXT_SECONDS = 60


def _merge_sender_export_events(items: list) -> list:
    """Gộp các sự kiện của cùng một người trong cùng ngày/group khi xuất Excel."""
    # Bước A: Khử trùng vitri gửi đúp tại cùng 1 vị trí trong <= 60s.
    deduped = []
    for item in items:
        if (
            deduped
            and item["record_type"] == "vitri"
            and deduped[-1]["record_type"] == "vitri"
            and item.get("lat") is not None and item.get("lng") is not None
            and deduped[-1].get("lat") is not None and deduped[-1].get("lng") is not None
        ):
            gap_s = (item["created_at"] - deduped[-1]["created_at"]).total_seconds()
            if gap_s <= EXPORT_DUP_VITRI_SECONDS and _dist_m(
                deduped[-1]["lat"], deduped[-1]["lng"], item["lat"], item["lng"]
            ) <= EXPORT_DUP_VITRI_METERS:
                if not (deduped[-1].get("place") or "").strip() and (item.get("place") or "").strip():
                    deduped[-1]["place"] = item["place"]
                continue
        deduped.append(item)

    # Bước B: Gộp 2 tin checkin (hoặc 2 tin checkout) liên tiếp trong <= 60s.
    normalized = []
    for item in deduped:
        if (
            normalized
            and item["record_type"] in ("checkin", "checkout")
            and normalized[-1]["record_type"] == item["record_type"]
            and (item["created_at"] - normalized[-1]["created_at"]).total_seconds() <= EXPORT_FOLLOWUP_TEXT_SECONDS
        ):
            prev = normalized[-1]
            c_prev = (prev.get("content") or "").strip()
            c_curr = (item.get("content") or "").strip()
            if c_curr and c_curr != c_prev:
                prev["content"] = f"{c_prev} | {c_curr}" if c_prev else c_curr
            p_curr = (item.get("place") or "").strip()
            if p_curr:
                prev["place"] = p_curr
            continue
        normalized.append(item)

    # Bước C: Ghép 1-1 gần nhất.
    vitris = [(idx, it) for idx, it in enumerate(normalized) if it["record_type"] == "vitri"]
    att_texts = [(idx, it) for idx, it in enumerate(normalized) if it["record_type"] in ("checkin", "checkout")]
    note_texts = [
        (idx, it) for idx, it in enumerate(normalized)
        if it["record_type"] == "thongbao" and (it.get("content") or "").strip()
    ]

    used_vitri = set()
    used_text = set()
    merged_rows = []

    def _pair_candidates(v_list, t_list, max_seconds):
        cands = []
        for v_idx, v in v_list:
            for t_idx, t in t_list:
                diff = (t["created_at"] - v["created_at"]).total_seconds()
                gap_s = abs(diff)
                if gap_s <= max_seconds:
                    order_pref = 0 if diff >= 0 else 1
                    cands.append((gap_s, order_pref, v_idx, t_idx, v, t))
        cands.sort(key=lambda x: (x[0], x[1], x[2], x[3]))
        return cands

    # Ưu tiên 1: vitri <-> checkin/checkout trong <= 5 phút.
    for _, _, v_idx, t_idx, v, t in _pair_candidates(vitris, att_texts, EXPORT_MERGE_MINUTES * 60):
        if v_idx in used_vitri or t_idx in used_text:
            continue
        used_vitri.add(v_idx)
        used_text.add(t_idx)
        text_content = (t.get("content") or "").strip()
        canonical = (v.get("matched_location_name") or "").strip()
        t_raw = (t.get("raw_place") if "raw_place" in t else t.get("place") or "").strip()
        v_raw = (v.get("raw_place") if "raw_place" in v else v.get("place") or "").strip()
        raw_or_text = t_raw or v_raw
        place = canonical or (expand_place_abbreviations(raw_or_text, v.get("lat"), v.get("lng")) if raw_or_text else "")
        province = v.get("province") or t.get("province") or detect_province(v.get("lat"), v.get("lng"))
        merged_rows.append({
            **v,
            "created_at": min(v["created_at"], t["created_at"]),
            "record_type": t["record_type"],
            "export_content": text_content,
            "place": place,
            "province": province,
        })

    # Ưu tiên 2: vitri chưa ghép <-> thongbao trong <= NAME_PAIR_MINUTES (15 phút).
    rem_vitris = [(idx, it) for idx, it in vitris if idx not in used_vitri]
    for _, _, v_idx, t_idx, v, t in _pair_candidates(rem_vitris, note_texts, NAME_PAIR_MINUTES * 60):
        if v_idx in used_vitri or t_idx in used_text:
            continue
        used_vitri.add(v_idx)
        used_text.add(t_idx)
        text_content = (t.get("content") or "").strip()
        canonical = (v.get("matched_location_name") or "").strip()
        v_raw = (v.get("raw_place") if "raw_place" in v else v.get("place") or "").strip()
        raw_or_text = v_raw or text_content
        place = canonical or expand_place_abbreviations(raw_or_text, v.get("lat"), v.get("lng"))
        province = v.get("province") or detect_province(v.get("lat"), v.get("lng"))
        merged_rows.append({
            **v,
            "created_at": min(v["created_at"], t["created_at"]),
            "record_type": "vitri",
            "export_content": text_content,
            "place": place,
            "province": province,
        })

    # Bước D: Các sự kiện đứng một mình còn lại.
    for idx, it in enumerate(normalized):
        if idx in used_vitri or idx in used_text:
            continue
        rtype = it["record_type"]
        if rtype == "vitri":
            canonical = (it.get("matched_location_name") or "").strip()
            raw_place = (it.get("raw_place") if "raw_place" in it else it.get("place") or "").strip()
            place = canonical or expand_place_abbreviations(raw_place, it.get("lat"), it.get("lng"))
            province = it.get("province") or detect_province(it.get("lat"), it.get("lng"))
            merged_rows.append({
                **it,
                "export_content": raw_place,
                "place": place,
                "province": province,
            })
        elif rtype in ("checkin", "checkout"):
            canonical = (it.get("matched_location_name") or "").strip()
            raw_place = (it.get("raw_place") if "raw_place" in it else it.get("place") or "").strip()
            place = canonical or expand_place_abbreviations(raw_place, it.get("lat"), it.get("lng"))
            merged_rows.append({
                **it,
                "export_content": (it.get("content") or "").strip(),
                "place": place,
                "province": it.get("province") or "",
            })

    return merged_rows


def _merge_export_events(event_rows: list) -> list:
    """Gộp tín hiệu chấm công (vị trí + nội dung check-in/out hoặc địa điểm)
    thành 1 dòng sự kiện duy nhất cho sheet ChamCong khi xuất Excel."""
    groups = {}
    for row in event_rows:
        if row.get("status") == "huy":
            continue
        if row.get("record_type") not in ("checkin", "checkout", "vitri", "thongbao"):
            continue
        copy_row = dict(row)
        key = (
            _vn_day_of(copy_row["created_at"]),
            copy_row["src"],
            copy_row["group_name"],
            copy_row["sender_key"],
        )
        groups.setdefault(key, []).append(copy_row)

    out = []
    for items in groups.values():
        items.sort(key=lambda r: (r["created_at"], r["id"]))
        out.extend(_merge_sender_export_events(items))

    out.sort(key=lambda row: (
        _vn_day_of(row["created_at"]),
        row.get("employee_name") or row["sender_name"],
        row["created_at"],
    ))
    return out


@router.get("/export.xlsx")
def export_xlsx(
    source: str = "",
    group_name: str = "",
    q: str = "",
    types: str = "",
    place: str = "",
    department: str = "",
    sender_key: str = "",
    date_from: str = "",
    date_to: str = "",
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    _auth(x_user_code, x_user_role, x_user_dept, x_user_token)
    where, params = _build_filters(source, group_name, q, types, date_from,
                                   date_to, place, department, sender_key)
    event_rows = _fetch_events(where, params, EXPORT_LIMIT, 0)
    src_norm = _norm_source(source)
    src_label = SOURCE_LABELS[src_norm]
    row_src_label = {"zalo": "Zalo", "whatsapp": "WhatsApp", "app": "GPS"}

    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Border, Font, PatternFill, Side

    title_font = Font(name="Calibri", size=14, bold=True, color="1F4E79")
    sub_font = Font(name="Calibri", size=10, italic=True, color="666666")
    header_font = Font(name="Calibri", size=11, bold=True, color="FFFFFF")
    header_fill = PatternFill(start_color="4472C4", end_color="4472C4", fill_type="solid")
    link_font = Font(name="Calibri", size=11, color="0563C1", underline="single")
    thin_border = Border(
        left=Side(style="thin"), right=Side(style="thin"),
        top=Side(style="thin"), bottom=Side(style="thin"),
    )

    def style_header(ws, row, ncols):
        for c in range(1, ncols + 1):
            cell = ws.cell(row=row, column=c)
            cell.font = header_font
            cell.fill = header_fill
            cell.border = thin_border
            cell.alignment = Alignment(horizontal="center", vertical="center")

    scope_parts = [f"Nguồn: {src_label}",
                   f"Group: {group_name}" if group_name else "Tất cả group"]
    if department:
        scope_parts.append(
            "Phòng ban: " + ("Chưa gán" if department == UNASSIGNED_DEPT
                             else department))
    if sender_key:
        scope_parts.append(f"User: {sender_key}")
    if types:
        scope_parts.append(f"Loại: {types}")
    if place:
        scope_parts.append(f"Địa điểm: {place}")
    if q:
        scope_parts.append(f"Tìm: {q}")
    if date_from or date_to:
        scope_parts.append(f"Từ {date_from or '...'} đến {date_to or '...'}")
    scope = " | ".join(scope_parts)
    exported_at = datetime.now(VN_TZ).strftime("%d/%m/%Y %H:%M")

    wb = Workbook()

    # ── Sheet 1: Danh sách sự kiện phẳng (gộp vị trí + nội dung đi kèm) ──
    # Người dùng gửi vị trí rồi ghi nội dung check-in/out hoặc địa điểm cùng
    # giờ (hoặc ngược lại) được gộp thành 1 dòng duy nhất (xem _merge_export_events).
    ws = wb.active
    ws.title = "ChamCong"
    ws.sheet_properties.tabColor = "4472C4"
    ws.merge_cells("A1:K1")
    ws["A1"] = f"THỐNG KÊ CHẤM CÔNG — {src_label.upper()}"
    ws["A1"].font = title_font
    ws.merge_cells("A2:K2")
    ws["A2"] = f"{scope} | Ngày xuất: {exported_at}"
    ws["A2"].font = sub_font
    headers = [
        "Ngày", "Giờ", "Nguồn", "Nhân viên", "Mã NV", "Loại",
        "Nội dung", "Địa điểm", "Tỉnh / Thành phố", "Toạ độ", "Link bản đồ",
    ]
    for i, h in enumerate(headers, start=1):
        ws.cell(row=4, column=i, value=h)
    style_header(ws, 4, len(headers))
    type_label = {"checkin": "Check-in", "checkout": "Check-out", "vitri": "Vị trí"}
    flat = _merge_export_events(event_rows)
    r = 5
    for row in flat:
        at = _vn(row["created_at"])
        coords = ""
        link = ""
        if row.get("lat") is not None and row.get("lng") is not None:
            coords = f"{row['lat']}, {row['lng']}"
            link = f"https://www.google.com/maps?q={row['lat']},{row['lng']}"
        values = [
            at.strftime("%d/%m/%Y") if at else "",
            at.strftime("%H:%M") if at else "",
            row_src_label.get(row.get("src"), row.get("src") or ""),
            row.get("employee_name") or row["sender_name"],
            row.get("employee_code") or "",
            type_label.get(row["record_type"], row["record_type"]),
            row.get("export_content") or "",
            row.get("place") or "",
            row.get("province") or "",
            coords,
            link,
        ]
        for i, v in enumerate(values, start=1):
            cell = ws.cell(row=r, column=i, value=v)
            cell.border = thin_border
        if coords:
            coord_cell = ws.cell(row=r, column=10)
            coord_cell.hyperlink = link
            coord_cell.font = link_font
            link_cell = ws.cell(row=r, column=11)
            link_cell.hyperlink = link
            link_cell.font = link_font
        r += 1
    for col, w in zip("ABCDEFGHIJK", [12, 8, 11, 24, 10, 11, 40, 32, 20, 30, 44]):
        ws.column_dimensions[col].width = w
    if r > 5:
        ws.auto_filter.ref = f"A4:K{r - 1}"
    ws.freeze_panes = "A5"

    # ── Sheet 2: Chi tiết sự kiện ──
    ws2 = wb.create_sheet("SuKien")
    ws2.sheet_properties.tabColor = "70AD47"
    ws2.merge_cells("A1:J1")
    ws2["A1"] = f"CHI TIẾT SỰ KIỆN — {src_label.upper()}"
    ws2["A1"].font = title_font
    ws2.merge_cells("A2:J2")
    ws2["A2"] = f"{scope} | Ngày xuất: {exported_at}"
    ws2["A2"].font = sub_font
    headers2 = [
        "Thời gian", "Nguồn", "Nhân viên", "Mã NV", "Loại",
        "Tiêu đề / Nội dung", "Địa điểm", "Tỉnh / Thành phố", "Toạ độ", "Trạng thái",
    ]
    for i, h in enumerate(headers2, start=1):
        ws2.cell(row=4, column=i, value=h)
    style_header(ws2, 4, len(headers2))
    all_type_label = {
        "datlich": "Đặt lịch", "checkin": "Check-in", "baocao": "Báo cáo",
        "checkout": "Check-out", "thongbao": "Thông báo", "vitri": "Vị trí",
    }
    status_label = {"moi": "Mới", "daxuly": "Đã xử lý", "huy": "Đã hủy"}
    r = 5
    for row in event_rows:
        at = _vn(row["created_at"])
        coords = ""
        if row.get("lat") is not None and row.get("lng") is not None:
            coords = f"{row['lat']}, {row['lng']}"
        content = row.get("title") or row.get("content") or ""
        values = [
            at.strftime("%d/%m/%Y %H:%M") if at else "",
            row_src_label.get(row.get("src"), row.get("src") or ""),
            row.get("employee_name") or row["sender_name"],
            row.get("employee_code") or "",
            all_type_label.get(row["record_type"], row["record_type"]),
            content,
            row.get("place") or "",
            row.get("province") or "",
            coords,
            status_label.get(row["status"], row["status"]),
        ]
        for i, v in enumerate(values, start=1):
            cell = ws2.cell(row=r, column=i, value=v)
            cell.border = thin_border
        if coords:
            coord_cell = ws2.cell(row=r, column=9)
            coord_cell.hyperlink = f"https://www.google.com/maps?q={row['lat']},{row['lng']}"
            coord_cell.font = link_font
        r += 1
    for col, w in zip("ABCDEFGHIJ", [17, 11, 24, 10, 12, 52, 32, 20, 24, 11]):
        ws2.column_dimensions[col].width = w

    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    fname = f"cham-cong-{src_norm}-{date_from or 'all'}-{date_to or 'now'}.xlsx"
    return StreamingResponse(
        buf,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={
            "Content-Disposition": f'attachment; filename="{fname}"',
            "Content-Length": str(buf.getbuffer().nbytes),
        },
    )
