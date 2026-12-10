# -*- coding: utf-8 -*-
"""Lõi nghiệp vụ "Trợ Lý NCUD" — port trung thực từ bản Rust (core/*.rs)
theo đặc tả ~/workspace/ncud_review/PORT_SPEC.md (mục 0–6, 8, 9).

File này THUẦN logic: không phụ thuộc FastAPI / DB. Chỉ export file
(menu .docx, phiếu mua hàng .docx, phiếu xuất kho .xlsx) mới cần
python-docx / openpyxl — import lười (lazy) bên trong hàm để các nơi chỉ
dùng tìm kiếm/tách món (vd import_ncud.py) không phải cài 2 thư viện đó.

Quy ước dữ liệu dùng chung:
- recipe / order item: dict {"id": str, "name": str, "text": str}
- recipe cho tìm kiếm: dict {"id", "display_name", "search_blob",
  "search_blob_stripped"} (search_blob_stripped thiếu/rỗng -> tính tại chỗ)
"""

import re
import struct
import unicodedata
from datetime import datetime
from io import BytesIO

__all__ = [
    "strip_diacritics",
    "get_dish_display_name",
    "search_recipes",
    "split_multi_recipes",
    "parse_synonym_rules",
    "normalize_ingredient_key",
    "extract_clean_ingredient_name",
    "split_ingredients",
    "MENU_TEMPLATES",
    "get_menu_template",
    "suggest_menu_template",
    "extract_title_and_start",
    "build_preview",
    "build_menu_docx",
    "build_purchase_docx",
    "build_warehouse_xlsx",
    "export_files",
    "find_logo_png",
    "COMPANY_LINES",
    "DEFAULT_KW_CTY",
    "DEFAULT_SYNONYMS_TEXT",
    "DEFAULT_SETTINGS",
    "AM_AUTHORITY_ROWS",
]

# ---------------------------------------------------------------------------
# Hằng số cố định (PORT_SPEC mục 5.0, 8, 9) — giữ nguyên văn
# ---------------------------------------------------------------------------

COMPANY_LINES = [
    "Địa chỉ: 7 Đường số 5, P. An Khánh, TP. HCM",
    "Điện thoại: (+84) 28 3728 1818 | 07 8888 4455",
    "Email: info@goldenfarm.com.vn",
]

# Mặc định trong code (PORT_SPEC mục 8) — KHÔNG kèm số điện thoại.
DEFAULT_KW_CTY = (
    "siro, sirô, syrup, mứt, puree, sinh tố, topping, vị á, "
    "golden farm, mama rosa, mamarosa"
)

DEFAULT_SYNONYMS_TEXT = (
    "siro vị á => siro\n"
    "sirô vị á => siro\n"
    "syrup vị á => siro\n"
    "sữa đặc có đường ông thọ => sữa đặc\n"
    "sữa đặc ông thọ => sữa đặc\n"
    "sữa ông thọ => sữa đặc\n"
    "gf => Golden Farm\n"
    "mm => Mama Rosa"
)

# Bộ cài đặt mặc định của module (bảng ncud_settings) — PORT_SPEC mục 8.
DEFAULT_SETTINGS = {
    "nguoi_de_nghi": "Du Gia Thành",
    "bo_phan": "NCUD",
    "dia_diem_nhan": "Du Gia Thành/ VP",
    "muc_dich_gan_nhat": "",
    "ngay_can_gan_nhat": "",
    "tu_khoa_hang_cty": DEFAULT_KW_CTY,
    "tu_dong_nghia": DEFAULT_SYNONYMS_TEXT,
}

# ---------------------------------------------------------------------------
# Regex dùng chung (PORT_SPEC mục 1.4, 2.1, 2.3, 2.5, 3.3)
# ---------------------------------------------------------------------------

_QTY_UNIT_BODY = (
    r"(?:\b\d+(?:[.,/]\d+)?|[¼½¾])\s*"
    r"(?:ml|gr|g|kg|lít|lit|l|quả|trái|muỗng|thìa|oz|cái|gói|hộp|lon|viên|lá|"
    r"nhánh|lát|bịch|chai|tép|củ|nhúm|ổ|túi|miếng|khoanh|giọt)\b"
)
QTY_UNIT_RX = re.compile(_QTY_UNIT_BODY, re.IGNORECASE)
QTY_ONLY_RX = re.compile(
    r"^[\d\s\-–/.,()x×]+(chiếc|cái|phần|người|ly|cốc|kg|gr|g|ml|l)?\s*$"
)
LEADING_QTY_RX = re.compile(r"^\s*" + _QTY_UNIT_BODY + r"\s*", re.IGNORECASE)
TRAILING_QTY_RX = re.compile(r"\s*" + _QTY_UNIT_BODY + r".*$", re.IGNORECASE)
LEADING_NUMBER_RX = re.compile(r"^[\d]+[.)]\s*")

INGREDIENT_HEADER_RX = re.compile(
    r"^[-•*\s]*(?:nguyên liệu(?:\s+(?:pha chế|chính|làm|cho))?|thành phần|"
    r"định lượng)(?:\s*\|.*|\s*:?)\s*$",
    re.IGNORECASE,
)
COST_HEADER_RX = re.compile(r"^[-•*\s]*cost\b", re.IGNORECASE)
EXPLICIT_DISH_HEADER_RX = re.compile(
    r"^[-•*\s]*(?:món|công thức|thức uống|đồ uống)\s*\d+\s*[:.)-]",
    re.IGNORECASE,
)
NUMBERED_DISH_HEADER_RX = re.compile(r"^[-•*\s]*(\d{1,2})\s*[.)]\s*(.+?)\s*$")
STEP_VERB_RX = re.compile(
    r"^(?:cho|thêm|đánh|khuấy|đun|nấu|rót|xay|trộn|rây|đổ|bắc|múc|rán|lấy|"
    r"dùng|đặt|bỏ|ngâm|ủ|quay|bơm|phủ|trang trí|cắt|gấp|cuộn|nướng|hấp|"
    r"luộc|chuẩn bị|lưu ý|bước|nguyên liệu|thành phần|định lượng|cách|cost)\b",
    re.IGNORECASE,
)
STEP_OR_NUMBER_RX = re.compile(r"^(?:\d+[.)]|bước\s*\d+)\s+", re.IGNORECASE)
TITLE_PREFIX_RX = re.compile(
    r"^(?:nguyên liệu|thành phần|định lượng|cách pha|cách làm|bước\s*\d+)\b",
    re.IGNORECASE,
)
NUMBERED_TITLE_STRIP_RX = re.compile(r"^(?:món\s*)?\d+[.):-]\s*", re.IGNORECASE)
EXPLICIT_TITLE_STRIP_RX = re.compile(
    r"^(?:món|công thức|thức uống|đồ uống)\s*\d+\s*[:.)-]?\s*", re.IGNORECASE
)
STEP_LINE_RX = re.compile(r"^bước\s*\d+", re.IGNORECASE)
VERB_PREFIX_RX = re.compile(r"^(?:cho|ủ|thêm|dầm|rưới|dùng|bước)\b", re.IGNORECASE)
VUA_DU_RX = re.compile(r"^(vừa đủ|tùy thích|1 ít|một ít)\b", re.IGNORECASE)
MENU_LABEL_RX = re.compile(
    r"^(nguyên liệu|cách pha chế|cách làm|thành phần)\s*:?$", re.IGNORECASE
)
PAREN_NAME_RX = re.compile(r"^\(\s*(.+?)\s*\)\s*\[")
BRACKET_TAIL_RX = re.compile(r"\s*\[.*$")

# PORT_SPEC mục 1.6 — nguyên văn
NON_INGREDIENT_PREFIXES = [
    "cost", "nguyên liệu", "cách pha", "cách làm", "lưu ý", "thời hạn",
    "bảo quản", "hạn sử dụng", "trang trí", "bước ", "công thức", "nướng",
    "cho ", "trộn", "đánh", "khuấy", "ủ ", "đun", "nấu", "lắc", "rót",
    "xay", "rây", "nhào", "cán", "hòa tan", "tiếp tục", "để nguội",
    "thêm ", "dầm ", "rưới ", "lần lượt", "dùng ", "thời gian",
    "nước cốt thu được", "nhiệt độ", "thành phẩm", "ghi chú",
]

# PORT_SPEC mục 3.4 — nguyên văn
IGNORE_ITEMS = [
    "đá viên", "đá", "nước sôi", "nước nóng", "nước lọc", "nước đá", "nước",
]

_EDGE_CHARS = " -•*:\t"


def strip_edge(s):
    """Cắt các ký tự ' -•*:' và tab ở 2 đầu (strip_edge của bản Rust)."""
    return s.strip(_EDGE_CHARS)


def _collapse(s):
    """Gộp mọi dãy khoảng trắng thành 1 dấu cách + trim."""
    return " ".join(s.split())


def _splitext_root(name):
    """Bỏ đuôi file: dấu '.' cuối trong basename (vị trí > 0), giữ thư mục."""
    idx = max(name.rfind("/"), name.rfind("\\"))
    base = name[idx + 1:]
    dot = base.rfind(".")
    if dot > 0:
        return name[: idx + 1 + dot]
    return name


# ---------------------------------------------------------------------------
# 1. Tìm kiếm (PORT_SPEC mục 1)
# ---------------------------------------------------------------------------


def strip_diacritics(text):
    """Bỏ dấu tiếng Việt: NFD -> bỏ combining mark (Mn/Mc/Me) -> đ/Đ thay tay.
    Không lowercase (PORT_SPEC mục 1.1)."""
    if not text:
        return ""
    nfd = unicodedata.normalize("NFD", text)
    kept = [
        ch
        for ch in nfd
        if unicodedata.category(ch) not in ("Mn", "Mc", "Me")
    ]
    return "".join(kept).replace("đ", "d").replace("Đ", "D")


def get_dish_display_name(name, text):
    """Tên món hiển thị — 3 bước theo PORT_SPEC mục 1.5."""
    name = (name or "").strip()
    text = text or ""

    # Bước 1 — tên trong ngoặc tròn đầu tên recipe: "( TÊN MÓN ) [file...]"
    m = PAREN_NAME_RX.match(name)
    if m:
        cand = strip_edge(_collapse(m.group(1)))
        low = cand.lower()
        if (
            cand
            and 2 < len(cand) <= 80
            and not QTY_ONLY_RX.match(low)
            and not low.startswith(
                ("menu ", "công thức", "danh sách", "phiếu ", "lấy hình", "hình ")
            )
        ):
            return cand

    # Bước 2 — dòng tiêu đề IN HOA trong 40 dòng đầu của text
    for line in text.split("\n")[:40]:
        s = strip_edge(line)
        low = s.lower()
        if not (4 < len(s) <= 75):
            continue
        if not s.isupper():
            continue
        if ":" in s:
            continue
        if QTY_UNIT_RX.search(s):
            continue
        if low.startswith(
            ("cost", "nguyên liệu", "cách", "bước", "lưu ý", "nguyen lieu")
        ):
            continue
        if QTY_ONLY_RX.match(low):
            continue
        stripped = NUMBERED_TITLE_STRIP_RX.sub("", s).strip()
        return stripped if stripped else s

    # Bước 3 — dự phòng từ tên file
    s = BRACKET_TAIL_RX.sub("", name).strip()
    if len(s) >= 2 and s.startswith("(") and s.endswith(")"):
        s = s[1:-1].strip()
    s = _splitext_root(s).strip()
    return s if s else name


def search_recipes(recipes, keywords):
    """Tìm kiếm AND theo dấu phẩy, khớp blob có dấu hoặc bản stripped.
    recipes: list dict có id, display_name, search_blob, search_blob_stripped.
    Trả list {"id", "display_name"} sắp theo display_name.lower() rồi
    display_name gốc, tối đa 500 (PORT_SPEC mục 1.3)."""
    kw = [k.strip() for k in (keywords or "").lower().split(",")]
    kw = [k for k in kw if k]
    kw_stripped = [strip_diacritics(k) for k in kw]

    results = []
    for r in recipes:
        blob = r.get("search_blob") or ""
        stripped = r.get("search_blob_stripped") or ""
        if not stripped:
            stripped = strip_diacritics(blob)
        ok = True
        for k, ks in zip(kw, kw_stripped):
            if k not in blob and ks not in stripped:
                ok = False
                break
        if ok:
            results.append(
                {"id": r.get("id", ""), "display_name": r.get("display_name", "")}
            )
    results.sort(key=lambda x: (x["display_name"].lower(), x["display_name"]))
    return results[:500]


# ---------------------------------------------------------------------------
# 2. Tách món — split_multi_recipes (PORT_SPEC mục 2)
# ---------------------------------------------------------------------------


def _numbered_dish_title(line):
    """Nhận diện tiêu đề món đánh số trần. Trả (số, tiêu đề) hoặc None."""
    m = NUMBERED_DISH_HEADER_RX.match(line.strip())
    if not m:
        return None
    title = strip_edge(m.group(2))
    if not title or len(title) < 3 or len(title) > 70:
        return None
    if not re.search(r"[A-Za-zÀ-ỹ]", title):
        return None
    if ":" in title or "|" in title:
        return None
    if STEP_VERB_RX.search(title):
        return None
    if QTY_UNIT_RX.search(title):
        return None
    return (int(m.group(1)), title)


def _is_valid_dish_title_candidate(line):
    """PORT_SPEC mục 2.5."""
    s = strip_edge(line)
    if not (2 <= len(s) <= 80):
        return False
    low = s.lower()
    if low.startswith("cost"):
        return False
    if any(low.startswith(p) for p in NON_INGREDIENT_PREFIXES):
        return False
    if TITLE_PREFIX_RX.search(low):
        return False
    if "|" in s or ":" in s:
        return False
    if QTY_UNIT_RX.search(s):
        return False
    return True


def _numbered_dish_indices(lines):
    """Chỉ số các dòng đánh số được nhận làm mốc (PORT_SPEC mục 2.3)."""
    out = []
    for i, ln in enumerate(lines):
        if _numbered_dish_title(ln) is None:
            continue
        window = [t for t in (x.strip() for x in lines[i + 1: i + 7]) if t][:4]
        if any(
            INGREDIENT_HEADER_RX.search(t)
            or COST_HEADER_RX.search(t)
            or QTY_UNIT_RX.search(t)
            for t in window
        ):
            out.append(i)
    return out


def split_multi_recipes(fallback_name, full_text):
    """Tách 1 file nhiều món thành list[(title, text)] — PORT_SPEC mục 2.
    File 1 món -> đúng 1 phần tử (fallback_name, full_text) nguyên văn."""
    fallback_name = fallback_name or ""
    full_text = full_text or ""
    single = [(fallback_name, full_text)]

    lines = full_text.split("\n")
    if lines and lines[-1] == "":
        lines.pop()
    lines = [ln.rstrip("\r") for ln in lines]
    if not lines:
        return single
    trimmed = [ln.strip() for ln in lines]

    nl_indices = [i for i, t in enumerate(trimmed) if INGREDIENT_HEADER_RX.search(t)]
    cost_indices = [i for i, t in enumerate(trimmed) if COST_HEADER_RX.search(t)]
    explicit_indices = [
        i for i, t in enumerate(trimmed) if EXPLICIT_DISH_HEADER_RX.search(t)
    ]
    numbered_indices = _numbered_dish_indices(lines)

    if len(nl_indices) >= 2:
        anchor_indices, anchor_kind = nl_indices, "nl"
    elif len(cost_indices) >= 2:
        anchor_indices, anchor_kind = cost_indices, "cost"
    elif len(explicit_indices) >= 2:
        anchor_indices, anchor_kind = explicit_indices, "explicit"
    elif len(numbered_indices) >= 2:
        anchor_indices, anchor_kind = numbered_indices, "numbered"
    else:
        return single

    recipe_starts = []  # list[(start_idx, title)]

    for anchor_idx in anchor_indices:
        if anchor_kind == "numbered":
            got = _numbered_dish_title(lines[anchor_idx])
            if got is None:
                continue
            _num, clean_t = got
            if not recipe_starts and anchor_idx > 2:
                first_title = None
                for ln in lines[:anchor_idx]:
                    if _is_valid_dish_title_candidate(ln):
                        first_title = strip_edge(ln)
                        break
                recipe_starts.append((0, first_title or fallback_name))
            elif (
                recipe_starts
                and anchor_idx - recipe_starts[-1][0] < 3
            ):
                continue  # 2 mốc số quá gần nhau — cùng 1 món, không cắt đôi
            recipe_starts.append((anchor_idx, clean_t))
            continue

        # Mốc nl / cost / explicit: nếu chính dòng mốc là tiêu đề explicit
        # thì lấy tiêu đề tại chỗ, ngược lại tìm ngược lên trên.
        if EXPLICIT_DISH_HEADER_RX.search(trimmed[anchor_idx]):
            raw_t = strip_edge(lines[anchor_idx])
            clean_t = EXPLICIT_TITLE_STRIP_RX.sub("", raw_t).strip()
            found = (anchor_idx, clean_t if clean_t else raw_t)
        else:
            found = None
            non_empty_checked = 0
            back = anchor_idx
            while back > 0:
                back -= 1
                raw_cand = trimmed[back]
                if not raw_cand:
                    continue
                non_empty_checked += 1
                if non_empty_checked > 5:
                    break
                # Gặp dòng định lượng / bước làm của món trước -> dừng tìm
                if QTY_UNIT_RX.search(raw_cand) or STEP_OR_NUMBER_RX.search(
                    raw_cand
                ):
                    break
                if _is_valid_dish_title_candidate(raw_cand):
                    cand = strip_edge(raw_cand)
                    clean_t = NUMBERED_TITLE_STRIP_RX.sub("", cand).strip()
                    found = (back, clean_t if clean_t else cand)
                    break
            if found is None:
                found = (
                    anchor_idx,
                    "{} (Món {})".format(
                        _splitext_root(fallback_name), len(recipe_starts) + 1
                    ),
                )

        found_idx, found_title = found
        if not recipe_starts:
            recipe_starts.append((found_idx, found_title))
        elif found_idx > recipe_starts[-1][0]:
            # Tránh tách nhầm khi 2 mốc quá gần nhau (cùng 1 món)
            if found_idx - recipe_starts[-1][0] >= 3:
                recipe_starts.append((found_idx, found_title))

    if len(recipe_starts) <= 1:
        return single

    results = []
    for idx, (start_idx, title_txt) in enumerate(recipe_starts):
        end_idx = (
            recipe_starts[idx + 1][0] if idx + 1 < len(recipe_starts) else len(lines)
        )
        chunk = "\n".join(lines[start_idx:end_idx]).strip()
        if chunk:
            results.append((title_txt, chunk))

    return results if len(results) > 1 else single


# ---------------------------------------------------------------------------
# 3. Tách nguyên liệu KT/TM (PORT_SPEC mục 3)
# ---------------------------------------------------------------------------


def parse_synonym_rules(raw_text):
    """Từ điển đồng nghĩa: list[(src, dst)] đã lowercase, sắp theo độ dài
    src giảm dần, ổn định (PORT_SPEC mục 3.1)."""
    rules = []
    for line in (raw_text or "").split("\n"):
        t = line.strip()
        if not t or t.startswith("#") or "=>" not in t:
            continue
        src_raw, _, dst_raw = t.partition("=>")
        src = _collapse(src_raw.lower())
        dst = _collapse(dst_raw.lower())
        if not src or not dst or src == dst:
            continue
        rules.append((src, dst))
    rules.sort(key=lambda r: -len(r[0]))
    return rules


def normalize_ingredient_key(name, rules):
    """Khóa chuẩn hóa để gộp trùng nguyên liệu (PORT_SPEC mục 3.2)."""
    s = _collapse((name or "").strip().lower())
    no_paren = re.sub(r"\s*\([^)]*\)", "", s)
    if no_paren.strip():
        s = no_paren
    s = re.sub(r"\bsirô\b", "siro", s, flags=re.IGNORECASE)
    s = re.sub(r"\bmamarosa\b", "mama rosa", s, flags=re.IGNORECASE)
    for src, dst in rules:
        s = re.sub(
            r"\b" + re.escape(src) + r"\b",
            lambda _m: dst,
            s,
            flags=re.IGNORECASE,
        )
    return _collapse(s)


def extract_clean_ingredient_name(line):
    """Trích tên nguyên liệu từ 1 dòng; None nếu không phải nguyên liệu
    có định lượng (PORT_SPEC mục 3.3)."""
    s = (line or "").strip(" -•*+\t\r\n")
    if not s:
        return None
    s_no_num = LEADING_NUMBER_RX.sub("", s).strip(" -•*:\t")
    low = s_no_num.lower()
    if (
        not low
        or any(low.startswith(p) for p in NON_INGREDIENT_PREFIXES)
        or STEP_LINE_RX.search(low)
    ):
        return None

    if "|" in s:
        parts = [p.strip() for p in s.split("|")]
        parts = [p for p in parts if p]
        qty_idx = None
        for i, p in enumerate(parts):
            if QTY_UNIT_RX.search(p):
                qty_idx = i
                break
        if qty_idx is None:
            return None
        cands = [
            p
            for p in parts[:qty_idx]
            if not all(c in "0123456789" for c in p)
        ]
        if not cands:
            return None
        s = cands[-1]
    elif ":" in s:
        left, _, right = s.partition(":")
        left_clean = left.strip(" -•*:\t")
        right_clean = right.strip()
        if QTY_UNIT_RX.search(right_clean):
            s = left_clean
        elif VUA_DU_RX.search(right_clean) and len(left_clean) <= 35:
            s = left_clean
        else:
            return None
    elif QTY_UNIT_RX.search(s):
        s = LEADING_QTY_RX.sub("", s).strip()
        s = TRAILING_QTY_RX.sub("", s).strip()
    else:
        return None

    # Hậu xử lý tên (mục 3.3 bước 4)
    s = LEADING_NUMBER_RX.sub("", s)
    s = s.strip(" -•*:\t,;.")
    low_final = s.lower()
    if not s or len(s) < 2 or len(s) > 65:
        return None
    if any(low_final.startswith(p) for p in NON_INGREDIENT_PREFIXES):
        return None
    if VERB_PREFIX_RX.search(low_final):
        return None
    if "," in s and len(s.split()) > 6:
        return None
    if low_final in IGNORE_ITEMS:
        return None
    if low_final.startswith(("nước sôi", "nước nóng", "nước lọc")):
        return None
    return s


def split_ingredients(recipes, kw_cty_raw, synonyms_raw):
    """Tách nguyên liệu KT (hàng công ty) / TM (mua ngoài) — PORT_SPEC 3.5.
    recipes: list dict {"name", "text"}. Trả (kt: list[str], tm: list[str])."""
    rules = parse_synonym_rules(synonyms_raw)
    kw_raw = [k.strip().lower() for k in (kw_cty_raw or "").split(",")]
    kw_raw = [k for k in kw_raw if k]
    kw_cty = []
    for k in kw_raw + [normalize_ingredient_key(k, rules) for k in kw_raw]:
        if k not in kw_cty:
            kw_cty.append(k)

    selected_titles = set()
    for r in recipes:
        t = (r.get("name") or "").partition(" [")[0]
        t = _splitext_root(t).strip().lower()
        selected_titles.add(t)

    kt, tm = [], []
    seen_kt, seen_tm = set(), set()
    for r in recipes:
        for line in (r.get("text") or "").split("\n"):
            clean = extract_clean_ingredient_name(line)
            if clean is None:
                continue
            norm = clean.lower()
            if norm in selected_titles:
                continue
            key = normalize_ingredient_key(clean, rules)
            if any((k in norm) or (k in key) for k in kw_cty):
                if key not in seen_kt:
                    seen_kt.add(key)
                    kt.append(clean)
            else:
                if key not in seen_tm:
                    seen_tm.add(key)
                    tm.append(clean)
    return kt, tm


# ---------------------------------------------------------------------------
# 6. Năm mẫu Menu (PORT_SPEC mục 6.2) + gợi ý mẫu (mục 6.3)
# ---------------------------------------------------------------------------

MENU_TEMPLATES = [
    {
        "id": "chuan",
        "name": "Mẫu Chuẩn",
        "desc": "Mẫu gốc theo 'MENU mau.docx' — Letter, tên món IN HOA đậm, không logo.",
        "page_width_cm": 21.59, "page_height_cm": 27.94,
        "margin_top_cm": 2.06, "margin_bottom_cm": 0.64,
        "margin_left_cm": 2.54, "margin_right_cm": 2.54,
        "title_font": "Times New Roman", "title_size_pt": 14,
        "title_color": "000000", "title_align": "left",
        "body_font": "Times New Roman", "body_size_pt": 12,
        "header_color": "000000", "accent_color": "000000",
        "bullet_indent_cm": 1.27, "use_dash_bullet": False,
        "show_logo": False, "brand_line": False,
    },
    {
        "id": "xanh-la",
        "name": "Xanh Lá Golden Farm",
        "desc": "Tươi mới, chuyên nghiệp, hợp logo xanh lá Golden Farm — A4, tiêu đề xanh lá đậm, có logo.",
        "page_width_cm": 21.0, "page_height_cm": 29.7,
        "margin_top_cm": 2.0, "margin_bottom_cm": 1.5,
        "margin_left_cm": 2.5, "margin_right_cm": 2.5,
        "title_font": "Times New Roman", "title_size_pt": 16,
        "title_color": "1B5E20", "title_align": "center",
        "body_font": "Calibri", "body_size_pt": 12,
        "header_color": "2E7D32", "accent_color": "7CB342",
        "bullet_indent_cm": 1.27, "use_dash_bullet": False,
        "show_logo": True, "brand_line": True,
    },
    {
        "id": "tra-ca-phe",
        "name": "Trà & Cà Phê",
        "desc": "Ấm, hiện đại cho menu trà / cà phê / trà sữa — A4, tiêu đề nâu đậm, có logo.",
        "page_width_cm": 21.0, "page_height_cm": 29.7,
        "margin_top_cm": 2.0, "margin_bottom_cm": 1.5,
        "margin_left_cm": 2.5, "margin_right_cm": 2.5,
        "title_font": "Arial", "title_size_pt": 15,
        "title_color": "4E342E", "title_align": "left",
        "body_font": "Calibri", "body_size_pt": 12,
        "header_color": "6D4C41", "accent_color": "A1887F",
        "bullet_indent_cm": 1.27, "use_dash_bullet": False,
        "show_logo": True, "brand_line": True,
    },
    {
        "id": "hoi-cho",
        "name": "Hội Chợ & Sự Kiện",
        "desc": "Tiêu đề lớn, nổi bật từ xa cho hội chợ, demo, sự kiện — Letter, có logo.",
        "page_width_cm": 21.59, "page_height_cm": 27.94,
        "margin_top_cm": 1.8, "margin_bottom_cm": 1.2,
        "margin_left_cm": 2.2, "margin_right_cm": 2.2,
        "title_font": "Times New Roman", "title_size_pt": 17,
        "title_color": "BF360C", "title_align": "center",
        "body_font": "Arial", "body_size_pt": 12,
        "header_color": "E65100", "accent_color": "FF8A65",
        "bullet_indent_cm": 1.27, "use_dash_bullet": False,
        "show_logo": True, "brand_line": True,
    },
    {
        "id": "toi-gian",
        "name": "Tối Giản",
        "desc": "Tối giản, sang trọng, chữ serif đen/xám — A4, chỉ có dòng thương hiệu, không logo lớn.",
        "page_width_cm": 21.0, "page_height_cm": 29.7,
        "margin_top_cm": 2.5, "margin_bottom_cm": 2.0,
        "margin_left_cm": 3.0, "margin_right_cm": 3.0,
        "title_font": "Times New Roman", "title_size_pt": 15,
        "title_color": "212121", "title_align": "left",
        "body_font": "Times New Roman", "body_size_pt": 12,
        "header_color": "616161", "accent_color": "BDBDBD",
        "bullet_indent_cm": 1.27, "use_dash_bullet": False,
        "show_logo": False, "brand_line": True,
    },
]


def get_menu_template(template_id):
    """Mẫu theo id; không tìm thấy -> mẫu 'chuan' (PORT_SPEC mục 4)."""
    for t in MENU_TEMPLATES:
        if t["id"] == template_id:
            return t
    return MENU_TEMPLATES[0]


def suggest_menu_template(recipes, khach):
    """Gợi ý mẫu Menu — PORT_SPEC mục 6.3. Trả (template_id, reason)."""
    parts = [khach or ""]
    n_dishes = 0
    for r in recipes:
        parts.append(r.get("name") or "")
        parts.append(r.get("text") or "")
        n_dishes += len(
            split_multi_recipes(r.get("name") or "", r.get("text") or "")
        )
    blob = " ".join(parts).lower()

    if "hội chợ" in blob or "hoi cho" in blob or n_dishes >= 8:
        return (
            "hoi-cho",
            "Có {} món / menu hội chợ — cần tiêu đề lớn, nổi bật từ xa.".format(
                n_dishes
            ),
        )
    if any(w in blob for w in ["trà", "tra ", "cà phê", "cafe", "trà sữa", "sữa"]):
        return (
            "tra-ca-phe",
            "Menu nhiều món trà / cà phê / trà sữa — mẫu ấm, hiện đại hợp nhất.",
        )
    if any(w in blob for w in ["bánh", "kem", "sinh tố", "soda", "trái cây"]):
        return (
            "xanh-la",
            "Menu bánh / sinh tố / trái cây — mẫu xanh lá tươi mới, "
            "hợp logo Golden Farm.",
        )
    return (
        "xanh-la",
        "Mặc định: mẫu xanh lá tươi mới, chuyên nghiệp, hợp logo Golden Farm.",
    )


# ---------------------------------------------------------------------------
# 4. Ba biểu mẫu xem trước (PORT_SPEC mục 4)
# ---------------------------------------------------------------------------


def extract_title_and_start(recipe_name, raw_lines):
    """(tiêu đề IN HOA, chỉ số dòng bắt đầu nội dung) — PORT_SPEC mục 4.1.
    raw_lines: các dòng đã trim + lọc rỗng của text món."""
    clean_base = (recipe_name or "").partition(" [")[0].strip()
    dot = clean_base.rfind(".")
    if dot > 0:
        fallback_title = clean_base[:dot].strip().upper()
    else:
        fallback_title = clean_base.upper()
    if not raw_lines:
        return (fallback_title, 0)
    first = strip_edge(raw_lines[0])
    low = first.lower()
    if (
        len(first) <= 75
        and ":" not in first
        and not QTY_UNIT_RX.search(first)
        and not low.startswith(("cost", "nguyên liệu", "cách"))
    ):
        stripped = NUMBERED_TITLE_STRIP_RX.sub("", first).strip()
        title = stripped if stripped else first
        return (title.upper(), 1)
    return (fallback_title, 0)


def _trimmed_lines(text):
    return [ln for ln in (x.strip() for x in (text or "").split("\n")) if ln]


def build_preview(recipes, template_id, muc_dich, ngay_can,
                  kw_cty_raw="", synonyms_raw="",
                  nguoi="", bo_phan="", dia_diem=""):
    """3 chuỗi xem trước {"menu", "thumua", "xuatkho"} — PORT_SPEC mục 4.
    kw_cty_raw / synonyms_raw: cấu hình hiện hành để tách KT/TM.
    Kèm khóa "structured": dữ liệu có cấu trúc để frontend dựng bản xem
    trước dạng tờ giấy A4 đúng mẫu phiếu (menu/phiếu mua/phiếu xuất)."""
    tpl = get_menu_template(template_id)
    menu = "MENU — {} ({})\n\n".format(tpl["name"], tpl["id"])
    for recipe in recipes:
        for title, text in split_multi_recipes(
            recipe.get("name") or "", recipe.get("text") or ""
        ):
            raw = _trimmed_lines(text)
            title_text, start_idx = extract_title_and_start(title, raw)
            menu += title_text + "\n"
            for line in raw[start_idx:]:
                menu += line + "\n"
            menu += "\n"

    kt, tm = split_ingredients(recipes, kw_cty_raw, synonyms_raw)

    thumua = "PHIẾU ĐỀ NGHỊ MUA HÀNG (BM01/QT01/TM)\n"
    thumua += "Ngày cần/ Ghi chú: {}\nMục đích sử dụng: {}\n".format(
        (ngay_can or "").strip(), (muc_dich or "").strip()
    )
    if not tm:
        thumua += "(chưa có nguyên liệu mua ngoài)\n"
    else:
        for i, name in enumerate(tm, 1):
            thumua += "{}. {}\n".format(i, name)

    xuatkho = "PHIẾU YÊU CẦU XUẤT HÀNG KHÔNG THU TIỀN\n"
    xuatkho += "Mục đích xuất hàng/ sử dụng: {}\nNgày cần: {}\n".format(
        (muc_dich or "").strip(), (ngay_can or "").strip()
    )
    if not kt:
        xuatkho += "(chưa có nguyên liệu hàng công ty)\n"
    else:
        for i, name in enumerate(kt, 1):
            xuatkho += "{}. {}\n".format(i, name)

    # --- Dữ liệu có cấu trúc cho bản xem trước dạng tờ giấy (đúng mẫu) ---
    dishes = []
    for recipe in recipes:
        for title, text in split_multi_recipes(
            recipe.get("name") or "", recipe.get("text") or ""
        ):
            raw = _trimmed_lines(text)
            title_text, start_idx = extract_title_and_start(title, raw)
            lines = []
            bullet = False
            for clean in raw[start_idx:]:
                low = clean.lower()
                if low.startswith("cost"):
                    lines.append({"kind": "cost",
                                  "text": clean.lstrip("-•* ")})
                    bullet = False
                elif MENU_LABEL_RX.match(clean):
                    t = clean[:-1] if clean.endswith(":") else clean
                    lines.append({"kind": "label", "text": t + ":"})
                    bullet = True
                elif low.startswith("lưu ý"):
                    lines.append({"kind": "note", "text": clean})
                    bullet = False
                else:
                    lines.append({"kind": "line",
                                  "text": clean.lstrip("-•*+ "),
                                  "indent": bullet})
            dishes.append({"title": title_text, "lines": lines})

    tpl_out = {
        k: tpl[k]
        for k in (
            "id", "name", "title_font", "title_size_pt", "title_color",
            "title_align", "body_font", "body_size_pt", "header_color",
            "accent_color", "show_logo", "brand_line",
            "page_width_cm", "page_height_cm",
        )
    }
    structured = {
        "menu": {
            "template": tpl_out,
            "company_lines": list(COMPANY_LINES),
            "dishes": dishes,
        },
        "thumua": {
            "nguoi": nguoi or "",
            "bo_phan": bo_phan or "",
            "muc_dich": (muc_dich or "").strip(),
            "ngay_can": (ngay_can or "").strip(),
            "items": tm,
            "min_rows": 11,
            "so_line": "Số: " + "…" * 4,
            "ma_so_lines": ["Mã số: BM01/QT01/TM", "Lần ban hành: 02",
                            "Ngày hiệu lực: 19/11/2024"],
            "info_line": (
                "Người đề nghị: " + "…" * 5 + (nguoi or "") + " " + "…" * 7
                + "phòng ban/Bộ phận:" + "…" + ".." + (bo_phan or "")
                + "…" * 10
            ),
            "signatures": [
                ["Ngày" + "." * 25, "Người đề nghị"],
                ["Ngày" + "…" * 2 + "." + "…" * 4 + ".", "TBP Đề nghị"],
                ["Ngày" + "…" * 2 + "." + "…" * 2 + "." + "…" + "." * 2,
                 "BP Chuyên môn KS"],
                ["Ngày" + "…" * 4 + "." + "…" + "." * 2, "Phê duyệt"],
            ],
        },
        "xuatkho": {
            "nguoi": nguoi or "",
            "bo_phan": bo_phan or "",
            "dia_diem": dia_diem or "",
            "muc_dich": (muc_dich or "").strip(),
            "ngay_can": (ngay_can or "").strip(),
            "items": kt,
            "min_rows": 5,
            "ma_so_lines": ["Mã số:", "Lần ban hành: 01",
                            "Ngày hiệu lực: 07/10/2025"],
            "signatures": [
                ["Ngày" + "." * 18, "Người yêu cầu"],
                ["Ngày" + "." * 27, "TBP Yêu cầu"],
                ["Ngày" + "." * 28, "Kiểm soát"],
                ["Ngày" + "." * 30, "Phê duyệt"],
            ],
            "am_rows": [list(r) for r in AM_AUTHORITY_ROWS],
            "am_title": "PHÂN QUYỀN PHÊ DUYỆT\nXUẤT HÀNG KHÔNG THU TIỀN",
            "am_ma_so_lines": ["Mã số:", "Lần ban hành: 01",
                               "Ngày hiệu lực: "],
            "am_footer": ["Ngày" + "…" * 10, "Phê duyệt BGĐ"],
        },
    }

    return {"menu": menu, "thumua": thumua, "xuatkho": xuatkho,
            "structured": structured}


# ---------------------------------------------------------------------------
# 5. Xuất file (PORT_SPEC mục 5) — python-docx / openpyxl (import lười)
# ---------------------------------------------------------------------------

LOGO_FILE_NAMES = ("logo_golden_farm.png", "LOGO GOLDEN FARM.png")


def find_logo_png(base_dir):
    """Đọc logo PNG trong thư mục assets cạnh base_dir (rồi chính base_dir),
    thử 2 tên file theo thứ tự. Trả bytes hoặc None."""
    import os

    for name in LOGO_FILE_NAMES:
        for cand in (
            os.path.join(base_dir, "assets", name),
            os.path.join(base_dir, name),
        ):
            if os.path.isfile(cand):
                with open(cand, "rb") as f:
                    return f.read()
    return None


def _png_size(data):
    """Kích thước (w, h) px từ IHDR của PNG; đọc lỗi -> giả định 100x54."""
    if data and len(data) >= 24 and data[:8] == b"\x89PNG\r\n\x1a\n":
        return struct.unpack(">II", data[16:24])
    return (100, 54)


def _docx_run(paragraph, text, font_name, size_pt, bold=False, italic=False,
              color=None):
    from docx.oxml.ns import qn
    from docx.shared import Pt, RGBColor

    run = paragraph.add_run(text)
    run.font.name = font_name
    run.font.size = Pt(size_pt)
    run.bold = bold
    run.italic = italic
    if color:
        run.font.color.rgb = RGBColor.from_string(color)
    rpr = run._element.get_or_add_rPr()
    rfonts = rpr.get_or_add_rFonts()
    rfonts.set(qn("w:eastAsia"), font_name)
    return run


def _docx_text_runs(paragraph, text, font_name, size_pt, bold=False,
                    italic=False, color=None):
    """Ghi text có thể chứa '\n' thành nhiều run nối bằng line break."""
    for i, part in enumerate(text.split("\n")):
        if i > 0:
            paragraph.add_run().add_break()
        _docx_run(paragraph, part, font_name, size_pt, bold=bold,
                  italic=italic, color=color)


def _table_no_borders(table):
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn

    tbl_pr = table._tbl.tblPr
    borders = OxmlElement("w:tblBorders")
    for edge in ("top", "left", "bottom", "right", "insideH", "insideV"):
        el = OxmlElement("w:{}".format(edge))
        el.set(qn("w:val"), "none")
        el.set(qn("w:sz"), "0")
        el.set(qn("w:space"), "0")
        el.set(qn("w:color"), "auto")
        borders.append(el)
    tbl_pr.append(borders)


def _set_table_widths(table, widths_cm):
    from docx.shared import Cm

    table.autofit = False
    for i, w in enumerate(widths_cm):
        for cell in table.columns[i].cells:
            cell.width = Cm(w)


# --- 5.1 + 5.2: Menu .docx ---------------------------------------------------


def _menu_header(doc, tpl, logo_png):
    from docx.enum.text import WD_ALIGN_PARAGRAPH
    from docx.shared import Cm

    section = doc.sections[0]
    content_w = (
        tpl["page_width_cm"] - tpl["margin_left_cm"] - tpl["margin_right_cm"]
    )
    htable = doc.sections[0].header.add_table(
        rows=1, cols=2, width=Cm(content_w)
    )
    _table_no_borders(htable)
    _set_table_widths(htable, [4.0, content_w - 4.0])
    c0 = htable.cell(0, 0)
    c1 = htable.cell(0, 1)
    p0 = c0.paragraphs[0]
    if logo_png:
        p0.add_run().add_picture(BytesIO(logo_png), width=Cm(3.2))
    else:
        _docx_run(p0, "GOLDEN FARM", "Times New Roman", 14, bold=True,
                  color="1B5E20")
    for i, line in enumerate(COMPANY_LINES):
        p = c1.paragraphs[0] if i == 0 else c1.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.RIGHT
        _docx_run(p, line, "Times New Roman", 9, color="37474F")
    return section


def _menu_dish_block(doc, title, text, tpl):
    from docx.enum.text import WD_ALIGN_PARAGRAPH
    from docx.shared import Cm

    raw = _trimmed_lines(text)
    title_text, start_idx = extract_title_and_start(title, raw)
    p = doc.add_paragraph()
    p.paragraph_format.keep_with_next = True
    p.alignment = (
        WD_ALIGN_PARAGRAPH.CENTER
        if tpl["title_align"] == "center"
        else WD_ALIGN_PARAGRAPH.LEFT
    )
    _docx_run(p, title_text, tpl["title_font"], tpl["title_size_pt"],
              bold=True, color=tpl["title_color"])

    body_font, body_size = tpl["body_font"], tpl["body_size_pt"]
    header_color = tpl["header_color"]
    bullet = False
    for clean in raw[start_idx:]:
        low = clean.lower()
        if low.startswith("cost"):
            # Dòng Cost: đậm + nghiêng, màu header, cắt ký tự '-•* ' ở đầu
            p = doc.add_paragraph()
            p.paragraph_format.keep_with_next = True
            _docx_run(p, clean.lstrip("-•* "), body_font, body_size,
                      bold=True, italic=True, color=header_color)
            bullet = False
        elif MENU_LABEL_RX.match(clean):
            # Dòng nhãn mục: luôn kết thúc bằng đúng 1 dấu ':'
            p = doc.add_paragraph()
            p.paragraph_format.keep_with_next = True
            t = clean[:-1] if clean.endswith(":") else clean
            _docx_run(p, t + ":", body_font, body_size,
                      bold=True, italic=True, color=header_color)
            bullet = True
        elif low.startswith("lưu ý"):
            bullet = False
            p = doc.add_paragraph()
            if ":" in clean:
                idx = clean.index(":")
                _docx_run(p, clean[: idx + 1], body_font, body_size,
                          bold=True, italic=True, color=header_color)
                # SỬA QUIRK (khác bản Rust — PORT_SPEC mục 5.2 nhánh 3 /
                # 10.1): bản Rust split_at() tại vị trí ':' nên run 2 vẫn
                # chứa dấu ':' -> hiển thị "Lưu ý:: ...". Bản port chủ động
                # SỬA: run 2 bắt đầu NGAY SAU dấu ':' (không còn ':' thừa).
                _docx_run(p, clean[idx + 1:], body_font, body_size,
                          color="000000")
            else:
                _docx_run(p, clean, body_font, body_size,
                          bold=True, italic=True, color=header_color)
        else:
            p = doc.add_paragraph()
            if bullet:
                p.paragraph_format.left_indent = Cm(tpl["bullet_indent_cm"])
            _docx_run(p, clean.lstrip("-•*+ "), body_font, body_size,
                      color="000000")
    doc.add_paragraph()  # 1 đoạn trống sau mỗi món


def build_menu_docx(recipes, tpl, logo_png=None):
    """Menu .docx theo mẫu tpl (dict trong MENU_TEMPLATES) -> bytes."""
    from docx import Document
    from docx.shared import Cm

    doc = Document()
    section = doc.sections[0]
    section.page_width = Cm(tpl["page_width_cm"])
    section.page_height = Cm(tpl["page_height_cm"])
    section.top_margin = Cm(tpl["margin_top_cm"])
    section.bottom_margin = Cm(tpl["margin_bottom_cm"])
    section.left_margin = Cm(tpl["margin_left_cm"])
    section.right_margin = Cm(tpl["margin_right_cm"])
    section.header_distance = Cm(1.27)  # 720 twip
    section.footer_distance = Cm(1.27)
    _menu_header(doc, tpl, logo_png)
    for recipe in recipes:
        for title, text in split_multi_recipes(
            recipe.get("name") or "", recipe.get("text") or ""
        ):
            _menu_dish_block(doc, title, text, tpl)
    buf = BytesIO()
    doc.save(buf)
    return buf.getvalue()


# --- 5.3: Phiếu mua hàng .docx (BM01/QT01/TM) --------------------------------


def build_purchase_docx(tm, nguoi, bo_phan, muc_dich, ngay_can, logo_png=None):
    """Phiếu đề nghị mua hàng .docx -> bytes. ĐVT / Số lượng luôn TRỐNG."""
    from docx import Document
    from docx.enum.text import WD_ALIGN_PARAGRAPH
    from docx.shared import Cm

    doc = Document()
    section = doc.sections[0]
    section.page_width = Cm(21.0)   # A4
    section.page_height = Cm(29.7)
    section.top_margin = Cm(1.2)
    section.bottom_margin = Cm(1.2)
    section.left_margin = Cm(1.5)
    section.right_margin = Cm(1.5)
    section.header_distance = Cm(1.27)
    section.footer_distance = Cm(1.27)

    # Bảng đầu phiếu (TableGrid)
    t = doc.add_table(rows=1, cols=3)
    t.style = "Table Grid"
    _set_table_widths(t, [4.3, 8.7, 5.0])
    c0, c1, c2 = t.cell(0, 0), t.cell(0, 1), t.cell(0, 2)
    p = c0.paragraphs[0]
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    if logo_png:
        p.add_run().add_picture(BytesIO(logo_png), width=Cm(3.5))
    else:
        _docx_run(p, "GOLDEN FARM", "Times New Roman", 14, bold=True,
                  color="1B5E20")
    p = c1.paragraphs[0]
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    _docx_run(p, "PHIẾU ĐỀ NGHỊ MUA HÀNG", "Times New Roman", 15, bold=True)
    p = c1.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    _docx_run(p, "Số: " + "…" * 4, "Times New Roman", 11)
    for i, (label, value) in enumerate(
        [
            ("Mã số: ", "BM01/QT01/TM"),
            ("Lần ban hành: ", "02"),
            ("Ngày hiệu lực: ", "19/11/2024"),
        ]
    ):
        p = c2.paragraphs[0] if i == 0 else c2.add_paragraph()
        _docx_run(p, label, "Times New Roman", 10, bold=True)
        _docx_run(p, value, "Times New Roman", 10)

    # Đoạn thông tin người đề nghị (nguyên văn mẫu chuỗi — PORT_SPEC 5.3)
    p = doc.add_paragraph()
    info = (
        "Người đề nghị: "
        + "…" * 5
        + (nguoi or "")
        + " "
        + "…" * 7
        + "phòng ban/Bộ phận:"
        + "…"
        + ".."
        + (bo_phan or "")
        + "…" * 10
    )
    _docx_run(p, info, "Times New Roman", 11, bold=True)

    # Bảng mặt hàng — 8 cột
    n_rows = max(len(tm), 11)
    t2 = doc.add_table(rows=2 + n_rows, cols=8)
    t2.style = "Table Grid"
    _set_table_widths(t2, [0.9, 5.4, 1.3, 1.9, 1.5, 1.7, 2.1, 3.2])
    hdr = [[t2.cell(r, c) for c in range(8)] for r in range(2)]
    # Gộp dọc các cột đơn + gộp ngang "Số lượng" (cột 4-6, chỉ số 3-5)
    hdr[0][0].merge(hdr[1][0])
    hdr[0][1].merge(hdr[1][1])
    hdr[0][2].merge(hdr[1][2])
    hdr[0][6].merge(hdr[1][6])
    hdr[0][7].merge(hdr[1][7])
    hdr[0][3].merge(hdr[0][5])

    def hcell(cell, text):
        p = cell.paragraphs[0]
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        _docx_text_runs(p, text, "Times New Roman", 10.5, bold=True)

    hcell(hdr[0][0], "TT")
    hcell(hdr[0][1], "Tên hàng hóa")
    hcell(hdr[0][2], "ĐVT")
    hcell(hdr[0][3], "Số lượng")
    hcell(hdr[0][6], "Sử dụng\nsau mua\n(tháng)")
    hcell(hdr[0][7], "Ghi chú")
    hcell(hdr[1][3], "Tiêu thụ\nBQ/tháng")
    hcell(hdr[1][4], "Tồn\nkho")
    hcell(hdr[1][5], "Đề nghị\nmua")

    for i in range(n_rows):
        r = 2 + i
        p = t2.cell(r, 0).paragraphs[0]
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        _docx_run(p, "{}.".format(i + 1), "Times New Roman", 11, bold=True)
        p = t2.cell(r, 1).paragraphs[0]
        p.alignment = WD_ALIGN_PARAGRAPH.LEFT
        _docx_run(
            p, tm[i] if i < len(tm) else "", "Times New Roman", 11
        )
        # 6 cột còn lại (ĐVT, 3 cột Số lượng, Sử dụng sau mua, Ghi chú)
        # ĐỂ TRỐNG hoàn toàn cho viết tay — quy tắc cứng của phòng NCUD.

    # Hai đoạn cuối
    for text in (
        "Ngày cần/ Ghi chú: {}".format(ngay_can or ""),
        "Mục đích sử dụng: {}".format(muc_dich or ""),
    ):
        p = doc.add_paragraph()
        p.paragraph_format.keep_with_next = True
        _docx_run(p, text, "Times New Roman", 11, bold=True)

    # Bảng chữ ký — không viền, 4 cột x 4.5 cm (dòng ngày nguyên văn 5.3)
    t3 = doc.add_table(rows=1, cols=4)
    _table_no_borders(t3)
    _set_table_widths(t3, [4.5, 4.5, 4.5, 4.5])
    sig = [
        ("Ngày" + "." * 25, "Người đề nghị"),
        ("Ngày" + "…" * 2 + "." + "…" * 4 + ".", "TBP Đề nghị"),
        ("Ngày" + "…" * 2 + "." + "…" * 2 + "." + "…" + "." * 2,
         "BP Chuyên môn KS"),
        ("Ngày" + "…" * 4 + "." + "…" + "." * 2, "Phê duyệt"),
    ]
    for i, (date_line, title_line) in enumerate(sig):
        cell = t3.cell(0, i)
        p = cell.paragraphs[0]
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        _docx_run(p, date_line, "Times New Roman", 11)
        p = cell.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        _docx_run(p, title_line, "Times New Roman", 11, bold=True)

    buf = BytesIO()
    doc.save(buf)
    return buf.getvalue()


# --- 5.4 + 5.5: Phiếu xuất kho .xlsx ------------------------------------------

# 10 dòng thẩm quyền sheet "AM" (PORT_SPEC mục 5.5) — giữ nguyên hoa/thường.
AM_AUTHORITY_ROWS = [
    ("Tài trợ, Cho tặng Khách hàng", "BGĐ"),
    ("Khuyến mại, tặng kèm", "BGĐ"),
    ("Sampling/ Trải nghiệm", "BGĐ"),
    ("Workshop/ Pico", "BGĐ"),
    ("Hàng thành phẩm gửi chào hàng cho khách", "TBP yêu cầu"),
    ("Hàng mẫu chào hàng xuất từ Xưởng về Kho mẫu của Kỹ thuật", "TP R&D"),
    ("Hàng mẫu chào hàng xuất từ Kho mẫu của Kỹ thuật tại Văn phòng",
     "TBP Yêu cầu"),
    ("Xuất hàng kiểm nghiệm/ Kiểm tra chất lượng",
     "TP R&D/ \nTP Quản lý chất lượng"),
    ("Cho tặng các cơ quan nhà nước", "BGĐ, Quản lý xưởng"),
    ("Mượn hàng (trưng bày/ chào hàng khi đi công tác)", "TBP Yêu cầu"),
]


def _xlsx_add_logo(ws, logo_png, anchor, max_w_px, max_h_px):
    from openpyxl.drawing.image import Image as XLImage

    w, h = _png_size(logo_png)
    scale = min(max_w_px / w, max_h_px / h)
    img = XLImage(BytesIO(logo_png))
    img.width = int(round(w * scale))
    img.height = int(round(h * scale))
    img.anchor = anchor
    ws.add_image(img)


def build_warehouse_xlsx(kt, nguoi, bo_phan, dia_diem, muc_dich, ngay_can,
                         logo_png=None):
    """Phiếu yêu cầu xuất hàng không thu tiền .xlsx (sheet "1" + "AM").
    ĐVT / SL luôn TRỐNG cho viết tay."""
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Border, Font, Side
    from openpyxl.utils import get_column_letter
    from openpyxl.worksheet.page import PageMargins

    thin = Side(style="thin")
    border = Border(left=thin, right=thin, top=thin, bottom=thin)
    f_cambria = Font(name="Cambria", size=11)
    f_cambria_bold = Font(name="Cambria", size=11, bold=True)
    f_cambria12_bold = Font(name="Cambria", size=12, bold=True)
    f_tnr = Font(name="Times New Roman", size=11)
    f_tnr_bold = Font(name="Times New Roman", size=11, bold=True)
    al_center = Alignment(horizontal="center", vertical="center")
    al_center_wrap = Alignment(
        horizontal="center", vertical="center", wrap_text=True
    )
    al_left = Alignment(horizontal="left", vertical="center", wrap_text=True)

    def put(ws, row0, col0, value=None, font=None, bord=None, align=None):
        cell = ws.cell(row=row0 + 1, column=col0 + 1)
        if value is not None:
            cell.value = value
        if font is not None:
            cell.font = font
        if bord is not None:
            cell.border = bord
        if align is not None:
            cell.alignment = align
        return cell

    def merge_put(ws, row0, col_from, col_to, value=None, font=None,
                  bord=None, align=None):
        for c in range(col_from, col_to + 1):
            put(ws, row0, c, None, font, bord, align)
        if col_to > col_from:
            ws.merge_cells(
                start_row=row0 + 1, start_column=col_from + 1,
                end_row=row0 + 1, end_column=col_to + 1,
            )
        if value is not None:
            put(ws, row0, col_from, value, font, bord, align)

    def set_widths(ws, widths):
        for i, w in enumerate(widths):
            ws.column_dimensions[get_column_letter(i + 1)].width = w

    def set_height(ws, row0, h):
        ws.row_dimensions[row0 + 1].height = h

    wb = Workbook()

    # ================= Sheet "1" =================
    ws = wb.active
    ws.title = "1"
    set_widths(ws, [5.5, 10.5, 12.5, 26.5, 12.5, 13.8, 8.0, 26.5])

    # Hàng 0: logo (A-C trống) | tiêu đề (D-G) | mã số (H)
    set_height(ws, 0, 46)
    merge_put(ws, 0, 0, 2, None, f_cambria, border, al_left)
    merge_put(
        ws, 0, 3, 6,
        "PHIẾU YÊU CẦU XUẤT HÀNG KHÔNG THU TIỀN\n"
        "Loại hàng:  ☐ Hàng bán    ☐ Hàng mẫu\n"
        "(Vui lòng chuyển phiếu này cho Kế toán bán hàng để lên đơn)",
        f_cambria_bold, border, al_center_wrap,
    )
    put(ws, 0, 7, "Mã số:\nLần ban hành: 01\nNgày hiệu lực: 07/10/2025",
        f_cambria, border, al_left)
    if logo_png:
        _xlsx_add_logo(ws, logo_png, "A1", 168, 56)

    # Hàng 1: người yêu cầu / BP yêu cầu (đậm, không viền)
    set_height(ws, 1, 24)
    merge_put(
        ws, 1, 0, 4,
        "Người yêu cầu: {}".format(nguoi)
        if nguoi
        else "Người yêu cầu: " + "." * 72,
        f_cambria_bold,
    )
    merge_put(
        ws, 1, 5, 7,
        "BP Yêu cầu: {}".format(bo_phan)
        if bo_phan
        else "BP Yêu cầu: " + "." * 41,
        f_cambria_bold,
    )

    # Hàng 2: mục đích (đậm, không viền)
    set_height(ws, 2, 22)
    merge_put(
        ws, 2, 0, 7,
        "Mục đích xuất hàng/ sử dụng: {}".format(muc_dich)
        if muc_dich
        else "Mục đích xuất hàng/ sử dụng: " + "." * 136,
        f_cambria_bold,
    )

    # Hàng 3: tiêu đề bảng
    set_height(ws, 3, 24)
    put(ws, 3, 0, "TT", f_cambria_bold, border, al_center)
    merge_put(ws, 3, 1, 3, "Hàng hóa cần xuất", f_cambria_bold, border,
              al_center)
    put(ws, 3, 4, "ĐVT", f_cambria_bold, border, al_center)
    put(ws, 3, 5, "SL", f_cambria_bold, border, al_center)
    merge_put(ws, 3, 6, 7, "Ghi chú", f_cambria_bold, border, al_center)

    # Hàng mặt hàng: từ hàng 4, tối thiểu 5 hàng; ĐVT/SL trống
    n_items = max(len(kt), 5)
    for i in range(n_items):
        r = 4 + i
        name = kt[i] if i < len(kt) else ""
        set_height(ws, r, 28 if len(name) > 42 else 20)
        put(ws, r, 0, i + 1, f_cambria, border, al_center)
        merge_put(ws, r, 1, 3, name if name else None, f_cambria, border,
                  al_left)
        put(ws, r, 4, None, f_cambria, border, al_center)
        put(ws, r, 5, None, f_cambria, border, al_center)
        merge_put(ws, r, 6, 7, None, f_cambria, border, al_left)

    # Hàng địa điểm + ngày cần (đậm, không viền)
    r_addr = 4 + n_items
    set_height(ws, r_addr, 22)
    merge_put(
        ws, r_addr, 0, 7,
        "Người nhận & Địa điểm nhận hàng: {}".format(dia_diem)
        if dia_diem
        else "Người nhận & Địa điểm nhận hàng: " + "." * 119,
        f_cambria_bold,
    )
    r_need = r_addr + 1
    set_height(ws, r_need, 22)
    merge_put(
        ws, r_need, 0, 3,
        "Ngày cần: {}".format(ngay_can)
        if ngay_can
        else "Ngày cần: " + "." * 60,
        f_cambria_bold,
    )
    merge_put(ws, r_need, 4, 7, "Yêu cầu khác: " + "." * 67, f_cambria_bold)

    # Khối chữ ký (chừa 1 hàng trống)
    r_date = r_need + 2
    r_title = r_need + 3
    set_height(ws, r_date, 18)
    set_height(ws, r_title, 20)
    for col_from, col_to, date_line, title_line in (
        (0, 2, "Ngày" + "." * 18, "Người yêu cầu"),
        (3, 3, "Ngày" + "." * 27, "TBP Yêu cầu"),
        (4, 5, "Ngày" + "." * 28, "Kiểm soát"),
        (6, 7, "Ngày" + "." * 30, "Phê duyệt"),
    ):
        merge_put(ws, r_date, col_from, col_to, date_line, f_tnr, None,
                  al_center)
        merge_put(ws, r_title, col_from, col_to, title_line, f_tnr_bold,
                  None, al_center)

    ws.page_setup.paperSize = 9  # A4
    ws.page_setup.fitToPage = True
    ws.page_setup.fitToWidth = 1
    ws.page_setup.fitToHeight = 1
    ws.sheet_properties.pageSetUpPr.fitToPage = True
    ws.page_margins = PageMargins(
        left=0.25, right=0.18, top=0.45, bottom=0.27, header=0.3, footer=0.3
    )

    # ================= Sheet "AM" =================
    am = wb.create_sheet("AM")
    set_widths(am, [0.8, 4.2, 15.0, 24.0, 20.5, 22.0, 26.0])

    set_height(am, 0, 52)
    merge_put(am, 0, 1, 2, None, f_cambria, border, al_left)
    merge_put(
        am, 0, 3, 5,
        "PHÂN QUYỀN PHÊ DUYỆT\nXUẤT HÀNG KHÔNG THU TIỀN",
        f_cambria12_bold, border, al_center_wrap,
    )
    put(am, 0, 6, "Mã số:\nLần ban hành: 01\nNgày hiệu lực: ",
        f_cambria, border, al_left)
    if logo_png:
        _xlsx_add_logo(am, logo_png, "B1", 160, 54)

    set_height(am, 1, 8)  # hàng đệm trống

    set_height(am, 2, 34)
    put(am, 2, 1, "TT", f_cambria_bold, border, al_center_wrap)
    merge_put(am, 2, 2, 3, "Mục đích xuất hàng", f_cambria_bold, border,
              al_center_wrap)
    put(am, 2, 4, "Mô tả/ Diễn giải", f_cambria_bold, border, al_center_wrap)
    put(am, 2, 5, "Thẩm quyền \nPhê duyệt", f_cambria_bold, border,
        al_center_wrap)
    put(am, 2, 6, "Ghi chú", f_cambria_bold, border, al_center_wrap)

    for i, (purpose, authority) in enumerate(AM_AUTHORITY_ROWS):
        r = 3 + i
        set_height(am, r, 36)
        put(am, r, 1, i + 1, f_cambria, border, al_center)
        merge_put(am, r, 2, 3, purpose, f_cambria, border, al_left)
        put(am, r, 4, None, f_cambria, border, al_center)
        put(am, r, 5, authority, f_cambria, border, al_center)
        put(am, r, 6, None, f_cambria, border, al_left)

    set_height(am, 13, 14)  # hàng trống cuối bảng
    set_height(am, 14, 18)
    merge_put(am, 14, 5, 6, "Ngày" + "…" * 10, f_cambria)
    set_height(am, 15, 20)
    merge_put(am, 15, 5, 6, "Phê duyệt BGĐ", f_cambria12_bold)

    am.page_setup.paperSize = 9  # A4
    am.page_setup.fitToPage = True
    am.page_setup.fitToWidth = 1
    am.page_setup.fitToHeight = 1
    am.sheet_properties.pageSetUpPr.fitToPage = True
    am.page_margins = PageMargins(
        left=0.25, right=0.25, top=0.25, bottom=0.25, header=0.3, footer=0.3
    )

    buf = BytesIO()
    wb.save(buf)
    return buf.getvalue()


# --- 5.0: export_files — áp quy tắc lấy giá trị -------------------------------


def export_files(recipes, options, config, logo_png=None):
    """Xuất các file đã chọn -> dict {tên file: bytes} (PORT_SPEC mục 5.0).

    options: {"menu", "thumua", "xuatkho": bool, "template_id", "khach",
              "bo_phan", "dia_diem", "muc_dich", "ngay_can"}
    config:  {"nguoi_de_nghi", "bo_phan", "dia_diem_nhan",
              "tu_khoa_hang_cty", "tu_dong_nghia"}
    Quy tắc: nguoi LUÔN lấy từ config.nguoi_de_nghi; bo_phan / dia_diem
    lấy options nếu trim không rỗng, ngược lại lấy config.
    """
    options = options or {}
    config = config or {}
    nguoi = config.get("nguoi_de_nghi") or ""
    bo_phan = options.get("bo_phan") or ""
    if not bo_phan.strip():
        bo_phan = config.get("bo_phan") or ""
    dia_diem = options.get("dia_diem") or ""
    if not dia_diem.strip():
        dia_diem = config.get("dia_diem_nhan") or ""
    muc_dich = options.get("muc_dich") or ""
    ngay_can = options.get("ngay_can") or ""

    kt, tm = split_ingredients(
        recipes,
        config.get("tu_khoa_hang_cty") or "",
        config.get("tu_dong_nghia") or "",
    )
    stamp = datetime.now().strftime("%Y%m%d_%H%M")
    files = {}
    if options.get("menu"):
        tpl = get_menu_template(options.get("template_id") or "")
        files["Menu_{}.docx".format(stamp)] = build_menu_docx(
            recipes, tpl, logo_png
        )
    if options.get("thumua"):
        files["PhieuMuaHang_{}.docx".format(stamp)] = build_purchase_docx(
            tm, nguoi, bo_phan, muc_dich, ngay_can, logo_png
        )
    if options.get("xuatkho"):
        files["PhieuXuatKho_{}.xlsx".format(stamp)] = build_warehouse_xlsx(
            kt, nguoi, bo_phan, dia_diem, muc_dich, ngay_can, logo_png
        )
    return files
