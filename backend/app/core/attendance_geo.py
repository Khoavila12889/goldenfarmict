"""Chuẩn hoá tên viết tắt chuỗi siêu thị, quận/tỉnh/thành và suy ra Tỉnh/Thành phố từ toạ độ."""
import math
import re

# Điểm neo 63 tỉnh/thành Việt Nam + các điểm đô thị/giáp ranh để phân tách chính xác.
PROVINCE_ANCHORS = [
    # TP. Hồ Chí Minh (nhiều điểm neo để không nhầm sang Bình Dương / Đồng Nai / Long An)
    ("TP. Hồ Chí Minh", 10.776, 106.701),
    ("TP. Hồ Chí Minh", 10.848, 106.774),
    ("TP. Hồ Chí Minh", 10.843, 106.843),
    ("TP. Hồ Chí Minh", 10.890, 106.595),
    ("TP. Hồ Chí Minh", 10.973, 106.493),
    ("TP. Hồ Chí Minh", 10.867, 106.641),
    ("TP. Hồ Chí Minh", 10.765, 106.603),
    ("TP. Hồ Chí Minh", 10.720, 106.570),
    ("TP. Hồ Chí Minh", 10.734, 106.722),
    ("TP. Hồ Chí Minh", 10.695, 106.735),
    # Hà Nội
    ("Hà Nội", 21.028, 105.854),
    ("Hà Nội", 21.036, 105.790),
    ("Hà Nội", 21.042, 105.893),
    ("Hà Nội", 20.971, 105.779),
    ("Hà Nội", 20.995, 105.806),
    ("Hà Nội", 21.138, 105.847),
    ("Hà Nội", 21.025, 105.945),
    ("Hà Nội", 21.092, 105.515),
    # Đồng Nai
    ("Đồng Nai", 10.945, 106.824),
    ("Đồng Nai", 10.790, 106.950),
    ("Đồng Nai", 10.955, 107.005),
    ("Đồng Nai", 10.936, 107.243),
    # Bình Dương
    ("Bình Dương", 10.980, 106.651),
    ("Bình Dương", 10.907, 106.769),
    ("Bình Dương", 10.916, 106.712),
    ("Bình Dương", 11.158, 106.595),
    # Tiền Giang
    ("Tiền Giang", 10.360, 106.360),
    ("Tiền Giang", 10.408, 106.119),
    # Bà Rịa - Vũng Tàu
    ("Bà Rịa - Vũng Tàu", 10.346, 107.084),
    ("Bà Rịa - Vũng Tàu", 10.496, 107.168),
    ("Bà Rịa - Vũng Tàu", 10.594, 107.050),
    # Khánh Hoà
    ("Khánh Hoà", 12.238, 109.196),
    ("Khánh Hoà", 11.921, 109.159),
    # Lâm Đồng
    ("Lâm Đồng", 11.940, 108.458),
    ("Lâm Đồng", 11.548, 107.808),
    # Bình Thuận
    ("Bình Thuận", 10.929, 108.100),
    ("Bình Thuận", 10.660, 107.772),
    # Quảng Ninh
    ("Quảng Ninh", 20.951, 107.074),
    ("Quảng Ninh", 21.011, 107.274),
    ("Quảng Ninh", 21.034, 106.773),
    ("Quảng Ninh", 21.525, 107.966),
    # An Giang
    ("An Giang", 10.386, 105.435),
    ("An Giang", 10.701, 105.112),
    # Kiên Giang
    ("Kiên Giang", 10.012, 105.080),
    ("Kiên Giang", 10.227, 103.957),
    # Các tỉnh / thành phố còn lại (đủ 63 tỉnh thành)
    ("Đà Nẵng", 16.054, 108.202),
    ("Cần Thơ", 10.045, 105.746),
    ("Hải Phòng", 20.844, 106.688),
    ("Thừa Thiên Huế", 16.463, 107.590),
    ("Đắk Lắk", 12.666, 108.038),
    ("Đắk Nông", 12.003, 107.690),
    ("Gia Lai", 13.983, 108.000),
    ("Kon Tum", 14.349, 108.000),
    ("Quảng Ngãi", 15.121, 108.804),
    ("Quảng Nam", 15.573, 108.474),
    ("Bình Định", 13.782, 109.219),
    ("Phú Yên", 13.095, 109.320),
    ("Ninh Thuận", 11.564, 108.988),
    ("Long An", 10.535, 106.413),
    ("Bến Tre", 10.243, 106.375),
    ("Vĩnh Long", 10.253, 105.972),
    ("Trà Vinh", 9.934, 106.345),
    ("Đồng Tháp", 10.456, 105.635),
    ("Sóc Trăng", 9.603, 105.980),
    ("Hậu Giang", 9.784, 105.470),
    ("Bạc Liêu", 9.294, 105.721),
    ("Cà Mau", 9.176, 105.152),
    ("Tây Ninh", 11.310, 106.098),
    ("Bình Phước", 11.535, 106.883),
    ("Bắc Ninh", 21.186, 106.076),
    ("Bắc Giang", 21.273, 106.194),
    ("Hải Dương", 20.937, 106.314),
    ("Hưng Yên", 20.646, 106.051),
    ("Thái Bình", 20.446, 106.336),
    ("Nam Định", 20.438, 106.162),
    ("Ninh Bình", 20.250, 105.974),
    ("Hà Nam", 20.545, 105.912),
    ("Vĩnh Phúc", 21.308, 105.604),
    ("Phú Thọ", 21.322, 105.254),
    ("Thái Nguyên", 21.567, 105.825),
    ("Quảng Bình", 17.468, 106.622),
    ("Quảng Trị", 16.816, 107.100),
    ("Hà Tĩnh", 18.343, 105.905),
    ("Nghệ An", 18.679, 105.681),
    ("Thanh Hoá", 19.806, 105.785),
    ("Hoà Bình", 20.813, 105.338),
    ("Sơn La", 21.325, 103.918),
    ("Điện Biên", 21.386, 103.023),
    ("Lai Châu", 22.396, 103.458),
    ("Lào Cai", 22.485, 103.970),
    ("Yên Bái", 21.722, 104.911),
    ("Tuyên Quang", 21.823, 105.214),
    ("Hà Giang", 22.823, 104.983),
    ("Cao Bằng", 22.665, 106.257),
    ("Bắc Kạn", 22.147, 105.834),
    ("Lạng Sơn", 21.853, 106.761),
]

MAX_PROVINCE_DIST_M = 120_000.0
MAX_DISAMBIG_DIST_M = 120_000.0


def _haversine_m(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    r = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def detect_province(lat, lng) -> str:
    """Suy ra tên Tỉnh / Thành phố Việt Nam gần nhất từ toạ độ (lat, lng)."""
    if lat is None or lng is None:
        return ""
    if not (8.0 <= lat <= 23.6 and 102.0 <= lng <= 110.0):
        return ""
    best_name = ""
    best_dist = None
    for name, a_lat, a_lng in PROVINCE_ANCHORS:
        if abs(lat - a_lat) > 1.3 or abs(lng - a_lng) > 1.3:
            continue
        d = _haversine_m(lat, lng, a_lat, a_lng)
        if best_dist is None or d < best_dist:
            best_name, best_dist = name, d
    if best_dist is not None and best_dist <= MAX_PROVINCE_DIST_M:
        return best_name
    return ""


# Tiền tố chuỗi siêu thị / điểm bán (áp dụng ở đầu chuỗi hoặc sau dấu , / ;)
_CHAIN_RULES = [
    (re.compile(r"(^|[,;]\s*)(?:cm)\b(?![\s.]*(?:co\.?op|mart))", re.IGNORECASE), r"\1Co.opmart"),
    (re.compile(r"(^|[,;]\s*)(?:bhx)\b", re.IGNORECASE), r"\1Bách Hoá Xanh"),
    (re.compile(r"(^|[,;]\s*)(?:cf)\b", re.IGNORECASE), r"\1Co.op Food"),
    (re.compile(r"(^|[,;]\s*)(?:xtra)\b", re.IGNORECASE), r"\1Co.opXtra"),
    (re.compile(r"(^|[,;]\s*)(?:mm)\b(?!\s*mega\s*market)", re.IGNORECASE), r"\1MM Mega Market"),
    (re.compile(r"(^|[,;]\s*)(?:wm)\b", re.IGNORECASE), r"\1WinMart"),
    (re.compile(r"(^|[,;]\s*)(?:win\+|w\+)(?=\s|$|[,;])", re.IGNORECASE), r"\1WinMart+"),
    (re.compile(r"(^|[,;]\s*)(?:tops)\b(?!\s*market)", re.IGNORECASE), r"\1Tops Market"),
    (re.compile(r"(^|[,;]\s*)(?:go)\b(?!\s*!)", re.IGNORECASE), r"\1GO!"),
]

_DISTRICT_RE = re.compile(r"(?<![A-Za-zÀ-ỹ0-9_])[qQ](1[0-2]|[1-9])(?![A-Za-zÀ-ỹ0-9_])")
_VP_ONLY_RE = re.compile(r"^(?:vp|văn\s*phòng)$", re.IGNORECASE)

# Mã viết tắt đơn nghĩa
_UNAMBIGUOUS_TOKENS = {
    "bmt": "Buôn Ma Thuột",
    "hcm": "TP. Hồ Chí Minh",
    "tphcm": "TP. Hồ Chí Minh",
    "tp.hcm": "TP. Hồ Chí Minh",
    "hn": "Hà Nội",
    "hp": "Hải Phòng",
    "ct": "Cần Thơ",
    "vt": "Vũng Tàu",
    "nt": "Nha Trang",
    "lx": "Long Xuyên",
    "gl": "Gia Lai",
    "kh": "Khánh Hoà",
    "py": "Phú Yên",
    "brvt": "Bà Rịa - Vũng Tàu",
    "st": "Siêu thị",
}

# Mã viết tắt đa nghĩa -> giải nghĩa theo khoảng cách tới toạ độ (lat, lng)
_AMBIGUOUS_COORDS = {
    "đn": [("Đà Nẵng", 16.054, 108.202), ("Đồng Nai", 10.945, 106.824), ("Đắk Nông", 12.003, 107.690)],
    "dn": [("Đà Nẵng", 16.054, 108.202), ("Đồng Nai", 10.945, 106.824), ("Đắk Nông", 12.003, 107.690)],
    "qn": [("Quảng Ngãi", 15.121, 108.804), ("Quy Nhơn", 13.782, 109.219), ("Quảng Ninh", 20.951, 107.074), ("Quảng Nam", 15.573, 108.474)],
    "lb": [("Long Biên", 21.042, 105.893), ("Long Bình", 10.895, 106.865)],
    "bd": [("Bình Dương", 10.980, 106.651), ("Bình Định", 13.782, 109.219)],
    "bt": [("Bình Thuận", 10.929, 108.100), ("Bến Tre", 10.243, 106.375), ("Bình Tân", 10.765, 106.603)],
    "đl": [("Đà Lạt", 11.940, 108.458), ("Đắk Lắk", 12.666, 108.038)],
    "dl": [("Đà Lạt", 11.940, 108.458), ("Đắk Lắk", 12.666, 108.038)],
    "tb": [("Thái Bình", 20.446, 106.336), ("Tân Bình", 10.801, 106.652)],
    "pt": [("Phan Thiết", 10.929, 108.100), ("Phú Thọ", 21.322, 105.254)],
    "bl": [("Bạc Liêu", 9.294, 105.721), ("Bảo Lộc", 11.548, 107.808)],
    "td": [("Thủ Đức", 10.848, 106.774)],
    "tđ": [("Thủ Đức", 10.848, 106.774)],
    "la": [("Long An", 10.535, 106.413)],
    "tg": [("Tiền Giang", 10.360, 106.360)],
    "ag": [("An Giang", 10.386, 105.435)],
    "kg": [("Kiên Giang", 10.012, 105.080)],
    "dt": [("Đồng Tháp", 10.456, 105.635)],
    "đt": [("Đồng Tháp", 10.456, 105.635)],
    "na": [("Nghệ An", 18.679, 105.681)],
    "th": [("Thanh Hoá", 19.806, 105.785)],
}

# Các mã 2 chữ cái dễ trùng từ tiếng Việt khi nằm trong câu dài
_SHORT_CONFUSABLE = {"la", "th", "na", "td", "dt", "bt", "tb", "bl", "pt"}
_CHAIN_WORDS = ("co.opmart", "bách hoá xanh", "co.op food", "co.opxtra", "mm mega market", "winmart", "tops market", "go!")

_TOKEN_RE = re.compile(r"(?<![A-Za-zÀ-ỹ0-9_.])([A-Za-zÀ-ỹ]+(?:\.[A-Za-zÀ-ỹ]+)*)(?![A-Za-zÀ-ỹ0-9_])")


def _disambiguate_by_coords(code: str, lat, lng) -> str:
    if lat is None or lng is None:
        return ""
    cands = _AMBIGUOUS_COORDS.get(code)
    if not cands:
        return ""
    best_name = ""
    best_dist = None
    for name, c_lat, c_lng in cands:
        d = _haversine_m(lat, lng, c_lat, c_lng)
        if best_dist is None or d < best_dist:
            best_name, best_dist = name, d
    if best_dist is not None and best_dist <= MAX_DISAMBIG_DIST_M:
        return best_name
    return ""


def expand_place_abbreviations(text: str, lat=None, lng=None) -> str:
    """Mở rộng viết tắt chuỗi siêu thị, quận và tỉnh/thành (dùng toạ độ để giải nghĩa mã trùng)."""
    cleaned = re.sub(r"\s+", " ", (text or "").strip())
    if not cleaned:
        return ""
    if _VP_ONLY_RE.match(cleaned):
        return "Văn phòng"

    out = cleaned
    for pattern, repl in _CHAIN_RULES:
        out = pattern.sub(repl, out)
    out = _DISTRICT_RE.sub(r"Quận \1", out)

    word_count = len(out.split())
    starts_with_chain = out.lower().startswith(_CHAIN_WORDS)

    def _replace_token(match):
        tok = match.group(1)
        low = tok.lower()
        # Không chuyển "là", "nà"... có dấu thành mã tỉnh
        if low in _UNAMBIGUOUS_TOKENS:
            # Với 'st', chỉ mở rộng ở đầu chuỗi để tránh đụng câu dài
            if low == "st" and match.start() > 0:
                return tok
            return _UNAMBIGUOUS_TOKENS[low]
        if low in _AMBIGUOUS_COORDS:
            if low in _SHORT_CONFUSABLE and word_count > 6 and not starts_with_chain:
                return tok
            resolved = _disambiguate_by_coords(low, lat, lng)
            if resolved:
                return resolved
        return tok

    out = _TOKEN_RE.sub(_replace_token, out)
    return re.sub(r"\s+", " ", out).strip()
