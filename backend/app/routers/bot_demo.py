# -*- coding: utf-8 -*-
"""
Bot demo GoldenFarmICT — /api/bot-demo/ask (2026-12-14, lệnh anh Khoa).

Truy hồi dữ liệu thật + LLM diễn đạt (Google Gemini / ChatGPT, admin
gán API key + model trong Cài đặt hệ thống; chưa bật/chưa có key/lỗi
thì tự trả bản truy hồi). Bot truy hồi dữ liệu
thật rồi trả lời theo mẫu kèm nguồn để kiểm chứng:
  1. Website goldenfarm.com.vn — sản phẩm (tên, hình, quy cách, giá từng
     biến thể qua WooCommerce Store API công khai) + công thức món ngon
     (WP REST, chuyên mục Công Thức Món Ngon: nguyên liệu + cách làm +
     hình, không chỉ đoạn trích).
  2. DB công thức chuẩn NCUD (bảng ncud_recipes, 3.056 công thức tại
     14/12/2026; chỉ admin hoặc phòng Nghiên cứu ứng dụng, đúng phân
     quyền module NCUD hiện hành) — tìm theo tên món hoặc nguyên liệu,
     trả định lượng nguyên liệu + cách làm tách từ body chuẩn.
  3. Tài liệu Drive/NAS trong module Tài liệu — tìm theo tên file/thư mục,
     chỉ trong các kho user được cấp quyền đọc, duyệt giới hạn độ sâu/số
     thư mục để không treo NAS. Chưa đọc nội dung file (OCR/RAG là bước sau).

Mọi nguồn lỗi đều bị cô lập: một nguồn hỏng không làm hỏng câu trả lời.
"""

import html
import json
import logging
import os
import time
import re
import unicodedata
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from typing import Optional

import requests
from fastapi import APIRouter, Header, HTTPException
from fastapi.responses import StreamingResponse

from ..core import ai_llm
from ..core.auth import verify_session, same_dept
from ..core.db import execute, fetchall, fetchone, fetchone_commit

logger = logging.getLogger("bot_demo")

router = APIRouter(prefix="/api/bot-demo", tags=["bot-demo"])

WEBSITE = "https://goldenfarm.com.vn"
NCUD_DEPARTMENT = "Nghiên cứu ứng dụng"
# Chuyên mục công thức website (kiểm chứng WP REST 14/12/2026):
# 26 = Công Thức Món Ngon (157 bài), 603 = Công Thức Món Chay (10 bài,
# chuyên mục con của 26 — WP REST không tự gồm bài chuyên mục con).
WEBSITE_RECIPE_CATEGORIES = "26,603"

STOPWORDS = {
    "gia", "bao", "nhieu", "cho", "xem", "tim", "kiem", "tai", "lieu",
    "hinh", "anh", "cong", "thuc", "cach", "lam", "pha", "che", "la",
    "gi", "cua", "co", "khong", "nao", "san", "pham", "goi", "y",
    "tu", "van", "em", "anh", "chi", "oi", "voi", "va", "cac", "mot",
    "file", "the", "tham", "khao", "trong", "tren", "o",
    "muon", "can", "hoi", "biet", "thong", "tin", "ve",
    # Từ ý định bán hàng — không phải tên sản phẩm (2026-12-14).
    "ban", "chay", "doanh", "thu", "top", "xep", "sanh", "thuong",
    "hieu", "danh", "muc", "nganh", "tot", "nhat", "ngay", "thang",
    "quy", "nam", "tuan", "hom", "nay", "duoc", "luong", "nhom",
    "khac", "nhau", "giua", "theo", "trong",
    # Từ ý định công thức — không phải tên món/nguyên liệu (2026-12-14).
    "nguyen", "lieu", "dinh", "mon", "dung", "uong", "menu",
    "huong", "dan", "buoc", "chuan",
}
DOC_HINTS = {
    "tai lieu", "quy trinh", "quy dinh", "bieu mau", "chinh sach",
    "huong dan", "hop dong", "file", "tham khao", "noi quy", "mau don",
    "halal", "iso", "kiem nghiem", "chung nhan", "chung chi", "ho so",
    "cv", "ung vien", "ho so ung vien", "nhan su", "tuyen dung",
    "chung tu", "mayonnaise", "kewpie", "gia canh tranh",
    "hang canh tranh", "coop", "lotte", "aeon", "mega",
    "tt bac", "tt nam", "xlsx", "docx", "pdf",
}
BRAND_TOKENS = {"golden", "farm", "mama", "rosa", "vi", "a", "hush"}


def _strip(text: str) -> str:
    text = (text or "").replace("đ", "d").replace("Đ", "D")
    return "".join(
        c for c in unicodedata.normalize("NFD", text)
        if unicodedata.category(c) != "Mn"
    ).lower()


def _tokens(text: str):
    return re.findall(r"[a-z0-9]+", _strip(text))


def _keywords(question: str):
    toks = [t for t in _tokens(question) if t not in STOPWORDS and len(t) > 1]
    return toks


def _clean_html(text: str, limit: int = 420) -> str:
    text = re.sub(r"<[^>]+>", " ", text or "")
    text = html.unescape(re.sub(r"\s+", " ", text)).strip()
    return text[:limit].rstrip() + ("…" if len(text) > limit else "")


def _money(value) -> str:
    try:
        return f"{int(float(value)):,}".replace(",", ".") + "₫"
    except Exception:
        return ""


def _score(name: str, toks) -> int:
    name_toks = set(_tokens(name))
    return sum(3 if t in name_toks else (1 if t in _strip(name) else 0) for t in toks)


def _html_lines(text: str):
    """HTML bài viết -> từng dòng sạch (giữ ranh giới p/li/h/br để tách
    được mục Nguyên liệu / Cách làm)."""
    text = re.sub(r"(?i)<br\s*/?>", "\n", text or "")
    text = re.sub(r"(?i)</(p|li|h[1-6]|tr|div)>", "\n", text)
    text = re.sub(r"<[^>]+>", " ", text)
    lines = []
    for ln in html.unescape(text).splitlines():
        ln = re.sub(r"\s+", " ", ln).strip(" \t-–•·")
        if ln and (not lines or lines[-1] != ln):
            lines.append(ln)
    return lines


_INGREDIENT_HEAD = ("nguyen lieu", "chuan bi")
_METHOD_HEAD = ("cach lam", "cach pha", "huong dan thuc hien",
                "huong dan pha", "thuc hien", "cach thuc hien")


def _parse_recipe(lines):
    """Tách (nguyên liệu[], cách làm) từ dòng body NCUD hoặc nội dung bài
    website. Không có tiêu đề mục thì nguyên liệu rỗng, cách làm = các
    dòng đầu — không tự suy diễn định lượng."""
    ing_at = method_at = None
    for i, ln in enumerate(lines):
        s = _strip(ln).rstrip(":")
        if ing_at is None and len(ln) <= 60 and any(
                s.startswith(h) for h in _INGREDIENT_HEAD):
            ing_at = i
        elif method_at is None and len(ln) <= 60 and any(
                h in s for h in _METHOD_HEAD):
            method_at = i
    ingredients, method = [], ""
    if ing_at is not None:
        end = method_at if method_at is not None and method_at > ing_at \
            else min(len(lines), ing_at + 16)
        ingredients = [ln.replace("::", ":")[:180] for ln in lines[ing_at + 1:end]
                       if len(ln) > 1][:14]
    if method_at is not None:
        method = "\n".join(lines[method_at + 1:method_at + 13])[:1000]
    if not ingredients and not method:
        method = "\n".join(lines[:10])[:900]
    return ingredients, method


# ---------------------------------------------------------------- website

def _get_json(url, params=None, timeout=8):
    r = requests.get(url, params=params, timeout=timeout,
                     headers={"User-Agent": "GoldenFarmICT-BotDemo/1.0"})
    r.raise_for_status()
    return r.json()


def _variation_prices(product):
    lines = []
    variations = (product.get("variations") or [])[:8]
    if not variations:
        price = _money((product.get("prices") or {}).get("price"))
        if price:
            lines.append(price)
        return lines

    def fetch(var):
        label = ", ".join(
            a.get("value", "") for a in var.get("attributes", []) if a.get("value")
        )
        try:
            detail = _get_json(
                f"{WEBSITE}/wp-json/wc/store/v1/products/{var['id']}", timeout=6)
            price = _money((detail.get("prices") or {}).get("price"))
        except Exception:
            price = ""
        return f"{label}: {price}" if label and price else (price or label)

    with ThreadPoolExecutor(max_workers=4) as pool:
        lines = [x for x in pool.map(fetch, variations) if x]
    return lines


def _search_products(toks):
    if not toks:
        return []
    attempts = []
    phrase = " ".join(toks)
    attempts.append(phrase)
    core = [t for t in toks if t not in BRAND_TOKENS]
    if core and " ".join(core) != phrase:
        attempts.append(" ".join(core))
    if core:
        attempts.append(max(core, key=len))
    seen, products = set(), []
    for attempt in attempts:
        try:
            data = _get_json(f"{WEBSITE}/wp-json/wc/store/v1/products",
                             {"search": attempt, "per_page": 8})
        except Exception:
            continue
        for p in data or []:
            if p.get("id") not in seen:
                seen.add(p["id"])
                products.append(p)
        if products:
            break
    def rank(p):
        brand = " ".join(b.get("name", "") for b in p.get("brands", []))
        cats = " ".join(c.get("name", "") for c in p.get("categories", []))
        return _score(f"{p.get('name','')} {brand} {cats}", toks)
    products = [p for p in products if rank(p) > 0]
    products.sort(key=rank, reverse=True)
    cards = []
    for p in products[:4]:
        brand = ", ".join(b.get("name", "") for b in p.get("brands", []))
        image = ""
        if p.get("images"):
            image = p["images"][0].get("thumbnail") or p["images"][0].get("src", "")
        cards.append({
            "kind": "product",
            "title": (f"{p.get('name','')} ({brand})" if brand else p.get("name", "")),
            "image": image,
            "lines": _variation_prices(p),
            "text": _clean_html(p.get("short_description", ""), 260),
            "url": p.get("permalink", ""),
            "source": "Website goldenfarm.com.vn · Sản phẩm",
        })
    return cards


def _search_website_recipes(toks, limit=3):
    """Công thức trên goldenfarm.com.vn: ưu tiên chuyên mục Công Thức Món
    Ngon + Món Chay, lấy nội dung thật (nguyên liệu/cách làm) + hình bìa.
    Chuyên mục không có kết quả thì mới mở sang Blog Món Ngon."""
    if not toks:
        return []
    phrase = " ".join(toks)
    # WP search cụm không dấu đôi khi trượt; thử thêm từ lõi dài nhất
    # (vd "siro mojito" -> "mojito") trong cùng chuyên mục công thức.
    search_terms = [phrase]
    core = max(toks, key=len)
    if core != phrase:
        search_terms.append(core)
    ranked = []
    for categories in (WEBSITE_RECIPE_CATEGORIES, "94"):
        for term in search_terms:
            params = {
                "search": term, "per_page": 12, "categories": categories,
                "_fields": "id,title,link,excerpt,content,categories,featured_media",
            }
            try:
                data = _get_json(f"{WEBSITE}/wp-json/wp/v2/posts", params)
            except Exception:
                data = []
            ranked = []
            for post in data or []:
                title = _clean_html(
                    (post.get("title") or {}).get("rendered", ""), 160)
                body = (post.get("content") or {}).get("rendered", "")
                title_hits = sum(1 for t in toks if t in _strip(title))
                body_hits = sum(1 for t in toks if t in _strip(body))
                # Tên món khớp gần đủ, hoặc cụm nguyên liệu nguyên văn
                # trong nội dung (hỏi món dùng nguyên liệu gì).
                stripped_body = _strip(body)
                if not (phrase in _strip(title)
                        or title_hits >= max(1, len(toks) - 1)
                        or phrase in stripped_body
                        or (len(toks) <= 2 and core in stripped_body
                            and "nguyen lieu" in stripped_body)):
                    continue
                score = _score(title, toks) * 4 + body_hits
                if phrase in _strip(title):
                    score += 40
                ranked.append((score, title, post))
            if ranked:
                break
        if ranked:
            break
    ranked.sort(key=lambda x: x[0], reverse=True)
    top = ranked[:limit]

    def media_url(post):
        mid = post.get("featured_media")
        if not mid:
            return ""
        try:
            media = _get_json(
                f"{WEBSITE}/wp-json/wp/v2/media/{mid}",
                {"_fields": "source_url,media_details"}, timeout=6)
            sizes = (media.get("media_details") or {}).get("sizes") or {}
            for key in ("medium", "thumbnail", "full"):
                if sizes.get(key, {}).get("source_url"):
                    return sizes[key]["source_url"]
            return media.get("source_url", "")
        except Exception:
            return ""

    with ThreadPoolExecutor(max_workers=3) as pool:
        images = list(pool.map(lambda x: media_url(x[2]), top))
    cards = []
    for (_, title, post), image in zip(top, images):
        lines = _html_lines((post.get("content") or {}).get("rendered", ""))
        ingredients, method = _parse_recipe(lines)
        is_recipe_cat = bool({26, 603} & set(post.get("categories") or []))
        cards.append({
            "kind": "recipe",
            "title": title,
            "image": image,
            "lines": ingredients,
            "text": method or _clean_html(
                (post.get("excerpt") or {}).get("rendered", ""), 420),
            "url": post.get("link", ""),
            "source": ("Website goldenfarm.com.vn · Công thức món ngon"
                       if is_recipe_cat else
                       "Website goldenfarm.com.vn · Blog món ngon"),
        })
    return cards


# ------------------------------------------------------- bán hàng / đơn hàng
# Ưu tiên sản phẩm (lệnh anh Khoa 2026-12-14): đã có dữ liệu bán hàng/đơn
# hàng thật (ph96 + ct96ct + dmvt qua Sales Bot API) — hỏi bán nhiều nhất,
# thuộc danh mục/ngành hàng, so sánh cùng tên khác thương hiệu của mình.
# Số bán là dữ liệu nội bộ: chỉ admin hoặc user có quyền xem Trung tâm
# đơn hàng, đúng cổng quyền của module Đơn hàng.

SALES_HINTS = (
    "ban nhieu", "ban chay", "ban tot", "ban duoc", "doanh so",
    "doanh thu", "xep hang", "top ", "so sanh", "thuong hieu",
    "danh muc", "nganh hang", "nhom hang",
)


def _sales_allowed(user) -> bool:
    if user.get("user_role") == "admin":
        return True
    try:
        from .auth import _get_effective_permissions
        perm = _get_effective_permissions(
            user.get("user_code", "")).get("orders", {})
        return bool(perm.get("can_view"))
    except Exception:
        return False


def _parse_days(stripped_q: str) -> int:
    m = re.search(r"(\d{1,3})\s*ngay", stripped_q)
    if m:
        return min(730, max(1, int(m.group(1))))
    if "hom nay" in stripped_q:
        return 1
    if "tuan" in stripped_q:
        return 7
    if "thang" in stripped_q:
        return 30
    if "quy" in stripped_q:
        return 90
    if re.search(r"\bnam\b", stripped_q):
        return 365
    return 90


def _fetch_sales(toks, days=90, group="product", sort="revenue", limit=10):
    base = os.getenv("SALES_BOT_API_URL",
                     "http://host.docker.internal:3107").rstrip("/")
    key = os.getenv("SALES_BOT_API_KEY", "")
    if not key:
        return None
    core = [t for t in toks if t not in BRAND_TOKENS and t != "so" and not t.isdigit()]
    try:
        r = requests.get(
            f"{base}/api/zalo-personal/products/sales",
            params={"q": " ".join(core), "days": days, "group": group,
                    "sort": sort, "limit": limit},
            headers={"X-Bot-Key": key}, timeout=15)
        r.raise_for_status()
        data = r.json()
        return data if data.get("success") else None
    except Exception:
        return None


def _qty(value) -> str:
    try:
        return f"{float(value):,.0f}".replace(",", ".")
    except Exception:
        return "0"


def _now_vn() -> str:
    return datetime.now(timezone(timedelta(hours=7))).strftime(
        "%H:%M %d/%m/%Y")


def _sales_card(row, days, rank=None):
    title = row.get("ten_vt") or row.get("category") or row.get("brand") or ""
    if rank:
        title = f"#{rank} {title}"
    lines = []
    if row.get("brand"):
        lines.append(f"Thương hiệu: {row['brand']}")
    if row.get("category"):
        lines.append(f"Danh mục/ngành hàng: {row['category']}")
    if row.get("ma_vt"):
        lines.append(f"Mã hàng: {row['ma_vt']}")
    unit = f" {row['dvt'].lower()}" if row.get("dvt") else ""
    lines.append(f"Bán {days} ngày: {_qty(row.get('qty'))}{unit} · "
                 f"{_money(row.get('revenue'))} · "
                 f"{_qty(row.get('orders'))} đơn")
    if row.get("avg_price"):
        lines.append(f"Giá bán bình quân: {_money(row['avg_price'])}{unit}")
    latest = str(row.get("latest_day") or "")[:10]
    if latest:
        y, m, d = latest.split("-")
        lines.append(f"Đơn mới nhất trong kỳ: {d}/{m}/{y}")
    return {
        "kind": "sales",
        "title": title,
        "image": "",
        "lines": lines,
        "text": "",
        "url": "/orders",
        # Số bán truy vấn trực tiếp lúc hỏi qua Sales Bot API.
        "source": (f"Dữ liệu nội bộ · truy vấn {_now_vn()}"),
    }


def _sales_answer(user, question, stripped_q, toks):
    """Trả (answer, cards, searched) nếu câu hỏi thuộc bán hàng, ngược lại
    None để luồng thường chạy. Ưu tiên sản phẩm: thẻ bán hàng trước, thẻ
    website (hình/giá) sau."""
    if not any(h in stripped_q for h in SALES_HINTS):
        return None
    days = _parse_days(stripped_q)
    searched = [f"dữ liệu bán hàng {days} ngày gần nhất"]
    if not _sales_allowed(user):
        return (
            "Số bán hàng là dữ liệu nội bộ, tài khoản của anh/chị chưa có "
            "quyền xem Trung tâm đơn hàng nên em không trả số bán. "
            "Em vẫn tìm được sản phẩm/giá/hình trên website bên dưới.",
            _search_products(toks),
            ["website goldenfarm.com.vn (sản phẩm)"],
        )

    core = [t for t in toks if t not in BRAND_TOKENS and t != "so" and not t.isdigit()]
    wants_compare = any(w in stripped_q for w in
                        ("so sanh", "thuong hieu", "khac nhau", "giua"))
    wants_category = any(w in stripped_q for w in
                         ("danh muc", "nganh hang", "nhom hang"))
    sort = "qty" if "so luong" in stripped_q else "revenue"
    sort_label = "số lượng" if sort == "qty" else "doanh thu"

    if wants_category and not wants_compare:
        data = _fetch_sales(core, days, "category", sort, 10)
        rows = (data or {}).get("rows") or []
        if not rows:
            return (f"Em chưa thấy số bán theo danh mục trong {days} ngày "
                    "gần nhất khớp câu hỏi.", [], searched)
        cards = [_sales_card(r, days, i + 1) for i, r in enumerate(rows)]
        # Kèm sản phẩm bán tốt nhất trong danh mục dẫn đầu.
        top = _fetch_sales(core, days, "product", sort, 3)
        cards += [_sales_card(r, days) for r in (top or {}).get("rows") or []]
        lines = [f"Danh mục/ngành hàng bán tốt nhất {days} ngày gần nhất "
                 f"(theo {sort_label}):"]
        for i, r in enumerate(rows[:5], 1):
            lines.append(f"{i}. {r.get('category') or r.get('category_code')}"
                         f" — {_qty(r.get('qty'))} · "
                         f"{_money(r.get('revenue'))} · "
                         f"{_qty(r.get('orders'))} đơn")
        lines.append("Thẻ bên dưới có thêm sản phẩm dẫn đầu. "
                     "Số từ dữ liệu bán hàng nội bộ, chưa gồm hàng tặng.")
        return "\n".join(lines), cards[:8], searched

    data = _fetch_sales(core, days, "product", sort,
                        20 if wants_compare else 10)
    rows = (data or {}).get("rows") or []
    if not rows:
        return (f"Em chưa thấy số bán {days} ngày gần nhất cho sản phẩm "
                "khớp câu hỏi. Anh/chị thử nêu tên sản phẩm, ví dụ: "
                "“So sánh sirô mojito các thương hiệu”, "
                "“Sản phẩm bán nhiều nhất 90 ngày”.",
                _search_products(toks), searched + ["website goldenfarm.com.vn"])
    cards = [_sales_card(r, days, i + 1) for i, r in enumerate(rows[:8])]

    if wants_compare and core:
        by_brand = {}
        for r in rows:
            b = by_brand.setdefault(r.get("brand") or "Khác",
                                    {"qty": 0, "revenue": 0, "orders": 0})
            b["qty"] += float(r.get("qty") or 0)
            b["revenue"] += float(r.get("revenue") or 0)
            b["orders"] += int(r.get("orders") or 0)
        ranked = sorted(by_brand.items(),
                        key=lambda kv: kv[1][sort], reverse=True)
        lines = [f"So sánh “{' '.join(core)}” giữa các thương hiệu của mình, "
                 f"{days} ngày gần nhất (theo {sort_label}):"]
        for i, (brand, agg) in enumerate(ranked, 1):
            lines.append(f"{i}. {brand} — {_qty(agg['qty'])} · "
                         f"{_money(agg['revenue'])} · "
                         f"{_qty(agg['orders'])} đơn")
        lines.append("Chi tiết từng mã/quy cách ở thẻ bên dưới, kèm hình/giá "
                     "website để đối chiếu.")
    else:
        lines = [f"Sản phẩm bán nhiều nhất {days} ngày gần nhất "
                 f"(theo {sort_label})"
                 + (f" cho “{' '.join(core)}”" if core else "") + ":"]
        for i, r in enumerate(rows[:5], 1):
            lines.append(f"{i}. {r.get('ten_vt')} ({r.get('brand')}, "
                         f"{r.get('category')}) — {_qty(r.get('qty'))} · "
                         f"{_money(r.get('revenue'))} · "
                         f"{_qty(r.get('orders'))} đơn")
        lines.append("Chi tiết ở thẻ bên dưới. Số từ dữ liệu bán hàng nội bộ, "
                     "chưa gồm hàng tặng.")

    # Hình/giá website cho đúng sản phẩm đang hỏi (ưu tiên sản phẩm).
    if core:
        cards += _search_products(toks)[:3]
        searched.append("website goldenfarm.com.vn (hình/giá sản phẩm)")
    return "\n".join(lines), cards[:10], searched


# ------------------------------------------------------------------- NCUD

def _search_ncud(user, toks, limit=5):
    """DB công thức chuẩn NCUD (ncud_recipes). Trả
    (cards, allowed, total_matches, db_total). Tìm theo tên món trước,
    nguyên liệu trong body sau; thẻ kèm định lượng + cách làm tách từ
    body chuẩn. Phân quyền giữ nguyên: admin / phòng NCUD."""
    allowed = user.get("user_role") == "admin" or same_dept(
        user.get("department"), NCUD_DEPARTMENT)
    if not allowed or not toks:
        return [], allowed, 0, 0
    try:
        from . import ncud as ncud_router
        ncud_router._ensure_tables()
        rows = ncud_router._search_rows()
        db_total = (fetchone("SELECT COUNT(*) AS n FROM ncud_recipes")
                    or {}).get("n") or len(rows)
        phrase = " ".join(toks)
        candidates = []
        for row in rows:
            name = row.get("display_name", "")
            stripped_name = _strip(name)
            name_toks = set(_tokens(name))
            name_hits = sum(1 for t in toks if t in name_toks)
            blob = row.get("search_blob_stripped") or ""
            blob_hits = sum(1 for t in toks if t in blob)
            # Tên món khớp gần đủ, hoặc cụm nguyên liệu nguyên văn
            # trong body (hỏi "món nào dùng sirô mojito") — tránh phồng
            # số khớp vì từng từ rời rạc (trà/đào) xuất hiện khắp nơi.
            if not (phrase in stripped_name
                    or name_hits >= max(1, len(toks) - 1)
                    or phrase in blob
                    or (len(toks) == 1 and blob_hits == 1)):
                continue
            score = name_hits * 10 + blob_hits * 2
            if phrase in stripped_name:
                score += 50
            if name_hits == len(toks):
                score += 20
            candidates.append((score, row))
        candidates.sort(key=lambda x: x[0], reverse=True)
        total_matches = len(candidates)

        # Đọc body ứng viên đầu để xếp lại theo nguyên liệu thật + bỏ trùng tên.
        cards, seen = [], set()
        for score, item in candidates[:14]:
            name = item.get("display_name", "")
            key = _strip(name)
            if key in seen:
                continue
            seen.add(key)
            ingredients, method = [], ""
            try:
                row = fetchone(
                    "SELECT body FROM ncud_recipes WHERE id=:id",
                    {"id": item["id"]})
                lines = [ln.strip(" \t-–•·") for ln in
                         ((row or {}).get("body") or "").splitlines()
                         if ln.strip()]
                ingredients, method = _parse_recipe(lines)
            except Exception:
                pass
            ing_hits = sum(1 for t in toks
                           if any(t in _strip(ln) for ln in ingredients))
            cards.append((score + ing_hits * 5, {
                "kind": "recipe",
                "title": name,
                "image": "",
                "lines": ingredients,
                "text": method,
                "url": "/ncud",
                "source": (f"DB công thức chuẩn NCUD · "
                           f"{int(db_total):,} công thức".replace(",", ".")),
            }))
            if len(cards) >= limit + 3:
                break
        cards.sort(key=lambda x: x[0], reverse=True)
        return [c for _, c in cards[:limit]], True, total_matches, int(db_total)
    except Exception:
        return [], True, 0, 0


# --------------------------------------------------------------- tài liệu

def _search_documents_live_fallback(user, toks):
    """Tìm theo tên file/thư mục trong các kho user được đọc. Giới hạn chặt
    (tối đa 70 thư mục, sâu 3 cấp) để demo không treo NAS/Drive."""
    if not toks:
        return []
    try:
        from . import documents as docs
        configs_by_id = {}
        for scope in ("mine", ""):
            listed = docs.list_configs(
                user_code=user.get("user_code", ""),
                user_role=user.get("user_role", "user"), scope=scope)
            for cfg in (listed.get("data", []) if isinstance(listed, dict) else []):
                item = dict(cfg)
                item["_scope"] = scope
                # Ưu tiên nhãn "của tôi" nếu cùng kho xuất hiện ở cả hai.
                if cfg["id"] not in configs_by_id or scope == "mine":
                    configs_by_id[cfg["id"]] = item
        configs = list(configs_by_id.values())
    except Exception:
        return []

    results = []
    folders_left = [70]

    for listed_cfg in configs:
        if folders_left[0] <= 0 or len(results) >= 6:
            break
        cfg = fetchone("SELECT * FROM storage_config WHERE id=:id",
                       {"id": listed_cfg["id"]})
        if not cfg:
            continue
        try:
            perm_ctx = docs._load_user_storage_perms(
                cfg["id"], user.get("user_code", ""),
                user.get("user_role", "user"))
        except Exception:
            continue
        # BFS: (path hiển thị, path duyệt, độ sâu). GDrive duyệt theo id.
        queue = [("/", "/", 0)]
        visited = 0
        while queue and folders_left[0] > 0 and visited < 14 and len(results) < 6:
            display_path, browse_path, depth = queue.pop(0)
            if not docs._eval_folder_perm(perm_ctx, browse_path, mode="read"):
                if browse_path not in ("/", ""):
                    continue
                if not (perm_ctx.get("bypass") or perm_ctx.get("has_any_read")
                        or perm_ctx.get("no_rules")):
                    continue
            folders_left[0] -= 1
            visited += 1
            try:
                entries = docs._browse_entries_cached(cfg, browse_path)
            except Exception:
                continue
            subfolders = []
            for entry in entries or []:
                name = entry.get("name", "")
                if not name or docs._is_hidden_system_name(name):
                    continue
                child_display = (display_path.rstrip("/") + "/" + name)
                child_browse = (entry.get("id", "") if cfg["type"] == "gdrive"
                                else child_display)
                if entry.get("is_dir") and not docs._eval_folder_perm(
                        perm_ctx, child_browse, mode="read"):
                    continue
                metadata = " ".join(str(entry.get(k) or "") for k in
                                    ("name", "mimeType", "modified", "size"))
                score = _score(f"{name} {child_display} {metadata}", toks)
                if score > 0 and score >= min(3, len(toks) * 2):
                    from urllib.parse import urlencode
                    target_path = child_browse if entry.get("is_dir") else browse_path
                    query = {"config_id": cfg["id"], "path": target_path,
                             "label": name}
                    if listed_cfg.get("_scope") == "mine":
                        query["scope"] = "mine"
                    if not entry.get("is_dir"):
                        query["search"] = name
                    size = entry.get("size")
                    lines = [f"Kho: {cfg.get('name','')}",
                             f"Đường dẫn: {child_display}"]
                    if size:
                        lines.append(f"Dung lượng: {int(size):,} byte".replace(",", "."))
                    if entry.get("modified"):
                        lines.append(f"Cập nhật: {_fmt_vn_dates(str(entry['modified'])[:10])}")
                    results.append({
                        "kind": "document",
                        "title": name,
                        "image": "",
                        "lines": lines,
                        "text": "Thư mục" if entry.get("is_dir") else "Tệp tài liệu",
                        "url": "/documents?" + urlencode(query),
                        "source": ("Tài liệu của tôi" if listed_cfg.get("_scope") == "mine"
                                   else f"Tài liệu được chia sẻ · {cfg.get('name','')}"),
                        "_score": score,
                    })
                if entry.get("is_dir") and depth < 3:
                    if child_browse:
                        subfolders.append((score, child_display, child_browse,
                                           depth + 1))
            subfolders.sort(key=lambda x: x[0], reverse=True)
            queue.extend((d, b, dep) for _, d, b, dep in subfolders[:10])

    results.sort(key=lambda r: r.pop("_score", 0), reverse=True)
    return results[:6]



def _search_documents(user, toks):
    """Tìm tài liệu qua chỉ mục permission-aware (module Tài liệu quản lý).

    Chỉ mục chưa sẵn sàng mới dùng duyệt trực tiếp giới hạn làm dự phòng;
    không trả kết quả không liên quan khi chỉ mục đã sẵn sàng mà không khớp.
    """
    try:
        from . import document_index
        cards, searched, ready = document_index.search_documents(user, toks)
        if cards or ready:
            return cards
    except Exception:
        pass
    return _search_documents_live_fallback(user, toks)


# ------------------------------------------------- tác vụ nội bộ theo quyền
_PENDING_TODOS = {}

def _direct(answer, cards=None, searched=None, action=None):
    return {"answer": _sanitize_user_text(answer), "cards": _sanitize_cards(cards or []),
            "searched": searched or [], "keywords": [],
            "scope": {"allowed": True, "action": "allow"},
            "llm": {"used": False, "note": ""}, "action": action}


# Chuẩn hiển thị ngày cho người dùng: dd/mm/yyyy, có giờ dd/mm/yyyy HH:mm
# (lệnh anh Khoa 2026-12-17). API/DB giữ ISO, chỉ đổi khi trình bày.
_ISO_DT_RE = re.compile(
    r"\b(20\d{2})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::\d{2})?"
    r"(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?\b")
_ISO_D_RE = re.compile(r"\b(20\d{2})-(\d{2})-(\d{2})\b")

def _fmt_vn_dates(text):
    text = str(text or "")
    text = _ISO_DT_RE.sub(
        lambda m: f"{m.group(3)}/{m.group(2)}/{m.group(1)} "
                  f"{m.group(4)}:{m.group(5)}", text)
    return _ISO_D_RE.sub(
        lambda m: f"{m.group(3)}/{m.group(2)}/{m.group(1)}", text)

def _sanitize_cards(cards):
    out = []
    for raw in cards or []:
        card = dict(raw)
        if card.get("rag_chunks"):
            card["rag_chunks"] = [{
                "locator": _fmt_vn_dates(ai_llm.repair_mojibake(ch.get("locator") or "")),
                "text": _fmt_vn_dates(ai_llm.repair_mojibake(ch.get("text") or "")),
            } for ch in card["rag_chunks"][:3] if isinstance(ch, dict)]
        for key in ("title", "text", "source"):
            if card.get(key):
                card[key] = _fmt_vn_dates(ai_llm.repair_mojibake(card[key]))
        if card.get("lines"):
            card["lines"] = [_fmt_vn_dates(ai_llm.repair_mojibake(x))
                             for x in card["lines"]]
        out.append(card)
    return out

def _sanitize_user_text(text):
    text = ai_llm.repair_mojibake(str(text or ""))
    text = _fmt_vn_dates(text)
    text = re.sub(r"ITG\s*3S\s*ERP|ITG", "dữ liệu nội bộ", text, flags=re.I)
    try:
        st = ai_llm.status()
        for value in (st.get("model"), st.get("provider_label")):
            if value:
                text = text.replace(str(value), "trợ lý")
                text = text.replace(str(value).upper(), "trợ lý")
    except Exception:
        pass
    return text

def _module_allowed(user, module):
    if user.get("user_role") == "admin":
        return True
    try:
        from .auth import _get_effective_permissions
        perm = _get_effective_permissions(user.get("user_code", "")).get(module, {})
        return bool(perm.get("can_view") or perm.get("can_edit"))
    except Exception:
        return False

def _suggestions(user):
    # Gợi ý phòng ban do admin thêm tay trong Cài đặt -> Trợ lý AI.
    # User thường chỉ thấy gợi ý chung + phòng ban mình; admin thấy tất cả.
    dept = _strip(user.get("department") or user.get("user_dept") or "")
    manual = []
    for item in ai_llm.load_config().get("suggestions") or []:
        if not item.get("enabled", True):
            continue
        departments = item.get("departments") or []
        own = not departments or dept in {_strip(d) for d in departments}
        if user.get("user_role") != "admin" and not own:
            continue
        manual.append({**item, "scope": "department" if departments else "common",
                       "own_department": own})
    manual.sort(key=lambda x: (0 if x["own_department"] and x["departments"] else 1,
                               x.get("sort_order", 0), x.get("label", "")))
    common = []
    if _sales_allowed(user):
        common += [
            {"label": "Danh mục bán tốt nhất", "question": "Danh mục nào bán tốt nhất?", "icon": "package", "scope": "permission"},
            {"label": "So sánh sirô Mojito", "question": "So sánh sirô mojito các thương hiệu", "icon": "package", "scope": "permission"},
        ]
    common += [
        {"label": "Giá sirô Mojito", "question": "Giá sirô mojito bao nhiêu?", "icon": "package", "scope": "common"},
        {"label": "Công thức trà đào", "question": "Công thức trà đào dưa lưới", "icon": "book", "scope": "common"},
        {"label": "Tài liệu của tôi", "question": "Xem tài liệu của tôi", "icon": "file", "scope": "common"},
        {"label": "Tìm tài liệu quy trình", "question": "Tìm tài liệu quy trình", "icon": "file", "scope": "common"},
        {"label": "Xem lương của tôi", "question": "Xem lương của tôi", "icon": "wallet", "scope": "common"},
        {"label": "Hướng dẫn tạo Todo", "question": "Hướng dẫn tạo todo", "icon": "todo", "scope": "common"},
        {"label": "Tạo Todo cho tôi", "question": "Tạo todo cho tôi", "icon": "todo", "scope": "common"},
        {"label": "Lịch booking hôm nay", "question": "Lịch booking hôm nay", "icon": "calendar", "scope": "common"},
        {"label": "Ticket của tôi", "question": "Ticket của tôi", "icon": "ticket", "scope": "common"},
        {"label": "Chấm công hôm nay", "question": "Chấm công hôm nay", "icon": "clock", "scope": "common"},
    ]
    out, seen = [], set()
    for item in manual + common:
        key = _strip(item.get("question") or "")
        if key and key not in seen:
            seen.add(key); out.append(item)
    return out

def _salary_answer(user, question, stripped_q):
    if not any(x in stripped_q for x in ("luong", "phieu luong")):
        return None
    own = str(user.get("user_code") or "")
    codes = re.findall(r"\b\d{4,6}\b", question)
    target = codes[0] if codes else own
    salary_admin = user.get("user_role") in ("admin", "head") or _module_allowed(user, "salary-admin")
    # Mã 4-6 số có thể là tháng/năm; chỉ coi là mã NV khi khác mã mình
    # và tồn tại nhân viên, hoặc câu nói rõ mã NV.
    if target != own:
        emp = fetchone("SELECT employee_code, full_name FROM employees WHERE employee_code=:c", {"c": target})
        if not emp:
            target = own
    if target != own and not salary_admin:
        return _direct("Em chỉ xem được phiếu lương của chính anh/chị. Lương của người khác không được hiển thị qua trợ lý.",
                       [{"kind":"document","title":"Phiếu lương của tôi","image":"","lines":[],"text":"Mở phiếu lương của chính anh/chị","url":"/salary-slip","source":"Phiếu lương"}], ["phiếu lương của tôi"])
    month = None
    m = re.search(r"\b(20\d{2})[-/](0?[1-9]|1[0-2])\b", question)
    if m: month = f"{m.group(1)}-{int(m.group(2)):02d}"
    if not month:
        m = re.search(r"thang\s*(0?[1-9]|1[0-2])(?:\s*(?:nam|/|-)\s*(20\d{2}))?", stripped_q)
        if m:
            year = int(m.group(2) or datetime.now(timezone(timedelta(hours=7))).year)
            month = f"{year}-{int(m.group(1)):02d}"
    if not month:
        row = fetchone("""SELECT MAX(month) AS month FROM (
            SELECT month FROM salaries WHERE employee_code=:c
            UNION ALL SELECT month FROM salary_slips WHERE employee_code=:c) x""", {"c": target})
        month = (row or {}).get("month")
    card = {"kind":"document","title":f"Phiếu lương {month or ''}".strip(),"image":"",
            "lines":[],"text":"Mở module Phiếu lương","url":"/salary-slip","source":"Phiếu lương"}
    if not month:
        return _direct("Chưa có phiếu lương nào cho tài khoản của anh/chị.", [card], ["phiếu lương"])
    rec = fetchone("SELECT password, data_json, payment_date FROM salaries WHERE employee_code=:c AND month=:m", {"c":target,"m":month})
    slip = fetchone("SELECT basic_salary, allowances, bonus, deductions, net_salary FROM salary_slips WHERE employee_code=:c AND month=:m", {"c":target,"m":month})
    if not rec and not slip:
        return _direct(f"Chưa có phiếu lương tháng {month[5:]}/{month[:4]}.", [card], ["phiếu lương"])
    lines = [f"Tháng: {month[5:]}/{month[:4]}"]
    if rec and rec.get("payment_date"):
        lines.append(f"Ngày thanh toán: {str(rec['payment_date'])[:10]}")
    protected = bool(rec and rec.get("password")) and not salary_admin
    if protected:
        lines.append("Phiếu được bảo vệ bằng mật khẩu riêng")
        card["lines"] = lines
        return _direct(f"Phiếu lương tháng {month[5:]}/{month[:4]} đã có. Để bảo vệ số lương, anh/chị bấm mở Phiếu lương và nhập mật khẩu phiếu tại đó; em không nhận mật khẩu qua chat.", [card], ["phiếu lương của tôi"])
    data = {}
    if rec:
        try: data = json.loads(rec.get("data_json") or "{}")
        except Exception: data = {}
    total_income = data.get("TONG_THU_NHAP") or (slip or {}).get("basic_salary")
    total_deduct = data.get("TONG_KHAU_TRU") or (slip or {}).get("deductions")
    net = data.get("TN") or data.get("THUCNHAN") or (slip or {}).get("net_salary")
    if total_income not in (None, ""): lines.append(f"Tổng thu nhập: {_money(total_income)}")
    if total_deduct not in (None, ""): lines.append(f"Tổng khấu trừ: {_money(total_deduct)}")
    if net not in (None, ""): lines.append(f"Thực nhận: {_money(net)}")
    card["lines"] = lines
    return _direct("Tóm tắt phiếu lương:\n" + "\n".join("- " + x for x in lines), [card], ["phiếu lương"])

def _todo_guide():
    card = {"kind":"document","title":"Mở Công việc / Todo","image":"","lines":["Tạo, giao việc và theo dõi hạn"],"text":"","url":"/todos","source":"Công việc"}
    return _direct("""Cách tạo todo trực tiếp:
1. Mở Công việc → bấm “Tạo công việc mới”.
2. Nhập tiêu đề, chọn Cá nhân hoặc Phòng ban.
3. Chọn người nhận (nếu giao việc), hạn hoàn thành và ưu tiên.
4. Bấm “Tạo mới”. Việc phòng ban có thể vào Chờ duyệt theo cấu hình phòng.

Tạo bằng trợ lý: nhắn “Tạo todo: [nội dung], hạn [ngày], giao cho [tên/mã NV]”. Em hiện bản xác nhận trước; chỉ khi anh/chị bấm/nhắn xác nhận em mới ghi hệ thống.""", [card], ["hướng dẫn todo"])

def _parse_todo_draft(user, question, stripped_q):
    if not any(x in stripped_q for x in ("tao todo", "tao task", "tao cong viec", "giao viec", "them todo", "them task")):
        return None
    today = datetime.now(timezone(timedelta(hours=7))).date()
    due = ""
    m = re.search(r"\b(\d{1,2})[/-](\d{1,2})(?:[/-](20\d{2}))?\b", question)
    if m:
        year = int(m.group(3) or today.year)
        try: due = datetime(year, int(m.group(2)), int(m.group(1))).date().isoformat()
        except Exception: due = ""
    elif "ngay mai" in stripped_q: due = (today + timedelta(days=1)).isoformat()
    elif "hom nay" in stripped_q: due = today.isoformat()
    elif "tuan sau" in stripped_q: due = (today + timedelta(days=7)).isoformat()
    title = question.strip()
    if ":" in title: title = title.split(":", 1)[1].strip()
    else:
        title = re.sub(r"(?i)^(tạo|them|thêm)\s+(todo|task|công việc|cong viec)\s*", "", title).strip()
    title = re.split(r"(?i),\s*(hạn|han|giao cho|cho)\b", title)[0].strip(" .")
    if not title or _strip(title) in ("cho toi", "cua toi"):
        return _direct("Anh/chị cho em tiêu đề todo, hạn và người nhận nếu có. Ví dụ: “Tạo todo: Kiểm tra tồn kho, hạn ngày mai”.", [], ["todo"])
    assignee_code, assignee_name, dept = user.get("user_code",""), user.get("full_name",""), ""
    scope = "personal"
    am = re.search(r"(?i)(?:giao cho|cho)\s+([^,.;]+)", question)
    if am and _strip(am.group(1)) not in ("toi", "minh", "em"):
        who = am.group(1).strip()
        rows = fetchall("""SELECT employee_code, full_name, department FROM employees
            WHERE COALESCE(NULLIF(TRIM(status),''),'active')='active'""")
        exact = [r for r in rows if str(r["employee_code"]) == who or _strip(r["full_name"]) == _strip(who)]
        matches = exact or [r for r in rows if _strip(who) in _strip(r["full_name"])]
        if not matches:
            return _direct(f"Em chưa tìm thấy nhân viên “{who}”. Anh/chị cho em mã NV để giao đúng người.", [], ["todo"])
        if len(matches) > 1:
            names = "; ".join(f"{r['full_name']} ({r['employee_code']})" for r in matches[:6])
            return _direct("Có nhiều người khớp tên: " + names + ". Anh/chị nhắn lại kèm mã NV.", [], ["todo"])
        emp = matches[0]
        assignee_code, assignee_name, dept = emp["employee_code"], emp["full_name"], emp.get("department") or ""
        if assignee_code != user.get("user_code"):
            scope = "department"
    draft = {"title": title[:300], "description": "", "scope": scope,
             "department": dept, "assignee_code": assignee_code,
             "assignee_name": assignee_name, "priority": "medium",
             "due_date": due, "start_date": "", "tags": "tro-ly-ai", "subtasks": []}
    _set_pending_action(user.get("user_code", ""), "todo", draft, ttl_sec=600)
    due_label = due or "chưa đặt hạn"
    return _direct(f"Xác nhận tạo todo:\n- Nội dung: {title}\n- Người nhận: {assignee_name} ({assignee_code})\n- Hạn: {due_label}\n- Phạm vi: {'Phòng ban' if scope=='department' else 'Cá nhân'}\nAnh/chị bấm Xác nhận tạo hoặc nhắn “xác nhận tạo todo”.",
                   [], ["todo"], {"type":"todo_confirm","confirm_label":"Xác nhận tạo","cancel_label":"Huỷ"})

def _confirm_todo(user, headers):
    draft = _pop_pending_action(user.get("user_code", ""), "todo")
    if not draft:
        return _direct("Bản nháp todo đã hết hạn hoặc chưa có. Anh/chị nhắn lại nội dung todo giúp em.", [], ["todo"])
    from .todos import TodoCreate, create_todo
    try:
        result = create_todo(TodoCreate(**draft), *headers)
    except HTTPException as exc:
        return _direct(f"Chưa tạo được todo: {exc.detail}", [], ["todo"])
    card = {"kind":"todo","title":draft["title"],"image":"",
            "lines":[f"Người nhận: {draft['assignee_name']}", f"Hạn: {draft['due_date'] or 'chưa đặt'}"],
            "text":"Mở Công việc / Todo","url":"/todos","source":"Công việc"}
    return _direct(f"Đã tạo todo #{result.get('id')}: {draft['title']}.", [card], ["todo"])


def _parse_ticket_draft(user, question, stripped_q):
    if not any(x in stripped_q for x in (
            "tao ticket", "gui ticket", "mo ticket", "bao loi it",
            "ho tro it", "yeu cau it", "ticket moi")):
        return None
    priority = "Binh thuong"
    if any(w in stripped_q for w in ("khan cap", "gap", "khẩn", "urgent")):
        priority = "Khan cap"
    elif any(w in stripped_q for w in ("uu tien cao", "muc cao", "quan trong")):
        priority = "Cao"
    elif any(w in stripped_q for w in ("uu tien thap", "muc thap")):
        priority = "Thap"

    title = question.strip()
    if ":" in title:
        title = title.split(":", 1)[1].strip()
    else:
        title = re.sub(
            r"(?i)^(tạo|tao|gửi|gui|mở|mo|báo lỗi|bao loi|hỗ trợ|ho tro|yêu cầu|yeu cau)\s+(ticket(\s+mới|\s+moi)?|it)\s*",
            "", title).strip()
    title = re.sub(r"(?i),?\s*(ưu tiên|uu tien|mức|muc)\s+(khẩn cấp|khan cap|cao|bình thường|binh thuong|thấp|thap|gấp|gap)\b", "", title).strip(" .,-")
    if not title or _strip(title) in ("cho toi", "cua toi", "moi", "it"):
        return _direct(
            "Anh/chị cho em nội dung cần IT hỗ trợ và mức ưu tiên nếu có. "
            "Ví dụ: “Tạo ticket: Máy in tầng 2 bị kẹt giấy, ưu tiên cao”.",
            [], ["ticket"],
        )
    emp = fetchone(
        "SELECT id, full_name, department, employee_code FROM employees WHERE employee_code = :c",
        {"c": user.get("user_code") or ""},
    ) or {}
    draft = {
        "employee_id": emp.get("id"),
        "employee_code": user.get("user_code") or emp.get("employee_code") or "",
        "full_name": emp.get("full_name") or user.get("full_name") or user.get("user_code") or "",
        "department": emp.get("department") or user.get("department") or "",
        "title": title[:250],
        "description": f"Tạo qua Trợ lý Golden Farm: {question.strip()[:500]}",
        "priority": priority,
    }
    _set_pending_action(user.get("user_code", ""), "ticket", draft, ttl_sec=600)
    prio_vi = {"Khan cap": "Khẩn cấp", "Cao": "Cao", "Binh thuong": "Bình thường", "Thap": "Thấp"}.get(priority, priority)
    return _direct(
        f"Xác nhận gửi Ticket IT:\n"
        f"- Tiêu đề: {draft['title']}\n"
        f"- Người gửi: {draft['full_name']} ({draft['employee_code']})\n"
        f"- Phòng ban: {draft['department'] or '—'}\n"
        f"- Ưu tiên: {prio_vi}\n"
        "Anh/chị bấm **Xác nhận gửi Ticket** hoặc nhắn “xác nhận tạo ticket”.",
        [], ["ticket"],
        {"type": "ticket_confirm", "confirm_label": "Xác nhận gửi Ticket", "cancel_label": "Huỷ"},
    )


def _confirm_ticket(user):
    draft = _pop_pending_action(user.get("user_code", ""), "ticket")
    if not draft:
        return _direct("Bản nháp ticket đã hết hạn hoặc chưa có. Anh/chị nhắn lại nội dung sự cố giúp em.", [], ["ticket"])
    from .tickets import create_ticket
    try:
        result = create_ticket(draft)
    except Exception as exc:
        return _direct(f"Chưa gửi được ticket: {str(exc)[:160]}", [], ["ticket"])
    tid = result.get("id")
    card = {
        "kind": "ticket",
        "title": f"Ticket #{tid}: {draft['title']}",
        "image": "",
        "lines": [
            f"Trạng thái: Chờ xử lý",
            f"Ưu tiên: {draft['priority']}",
            f"Phòng ban: {draft['department'] or '—'}",
        ],
        "text": "Bộ phận IT đã nhận yêu cầu của anh/chị.",
        "url": "/tickets",
        "source": "Tickets IT",
    }
    return _direct(f"Đã tạo thành công **Ticket #{tid}**: {draft['title']}.", [card], ["ticket"])

def _documents_answer(user, question, stripped_q, toks):
    if not any(x in stripped_q for x in DOC_HINTS):
        return None
    # Ý định tài liệu rõ ràng (CV/Halal/ISO/quy trình...) chỉ truy hồi
    # tài liệu theo quyền; không lẫn sản phẩm/công thức do trùng token
    # như "viên" trong "ứng viên" khớp Trà Gừng Mật Ong Viên.
    mine_only = "cua toi" in stripped_q or "tai lieu cua toi" in stripped_q
    search_toks = [t for t in toks if t not in ("xem","tim","tai","lieu","cua","toi","file")]
    if mine_only and not search_toks:
        cards = _search_documents(user, ["a"])[:0]
        # Liệt kê kho của tôi qua thẻ mở đúng scope; tìm chi tiết bằng từ khóa.
        try:
            from . import documents as docs
            listed = docs.list_configs(user_code=user.get("user_code",""), user_role=user.get("user_role","user"), scope="mine")
            for cfg in (listed.get("data") or [])[:8]:
                cards.append({"kind":"document","title":cfg.get("name","Tài liệu của tôi"),"image":"",
                              "lines":["Kho tài liệu của tôi"],"text":"Mở thư mục","url":f"/documents?scope=mine&config_id={cfg['id']}&path=/",
                              "source":"Tài liệu của tôi"})
        except Exception:
            pass
        if cards:
            return _direct("Tài liệu của anh/chị ở các thẻ bên dưới. Nhắn “Tìm tài liệu [tên/quy trình]” để em tìm sâu trong kho của anh/chị và thư mục được chia sẻ.", cards, ["tài liệu của tôi"])
        return _direct("Tài khoản chưa có kho Tài liệu của tôi hoặc chưa được cấp quyền đọc.", [{"kind":"document","title":"Mở Tài liệu","image":"","lines":[],"text":"","url":"/documents?scope=mine","source":"Tài liệu"}], ["tài liệu của tôi"])
    cards = _search_documents(user, search_toks or toks)
    if cards:
        if "cv" in stripped_q or "ung vien" in stripped_q:
            has_cv_file = any(
                "cv" in _tokens(card.get("title") or "")
                for card in cards)
            if not has_cv_file:
                return _direct(
                    "Em chưa thấy file CV ứng viên riêng trong kho anh/chị có quyền xem; "
                    "các thẻ bên dưới là biểu mẫu/thư mục ứng viên và tuyển dụng Nhân sự liên quan. "
                    "Anh/chị nhắn kèm tên ứng viên hoặc vị trí tuyển dụng để em tìm hẹp hơn.",
                    cards, ["tài liệu CV/Nhân sự theo quyền"])
        content_question = any(x in stripped_q for x in (
            "noi dung", "quy dinh", "la gi", "ghi gi", "nhu the nao",
            "bao nhieu", "tom tat", "giai thich", "dieu ", "muc ",
            "trang ", "sheet", "di tre", "di muon", "ve som"))
        if content_question:
            cited = []
            for card in cards:
                for ch in (card.get("rag_chunks") or [])[:3]:
                    loc = f"[{ch.get('locator')}] " if ch.get("locator") else ""
                    cited.append(f"Theo {card.get('title')}, {loc}{ch.get('text') or ''}")
            if cited:
                draft = "\n\n".join(cited[:6])
            else:
                draft = ("Em tìm thấy tài liệu liên quan nhưng chưa trích được đoạn nội dung "
                         "để trả lời chắc chắn. Anh/chị mở thẻ tài liệu bên dưới để xem file gốc.")
            return {"mode": "llm", "answer": draft, "cards": cards,
                    "searched": ["chỉ mục RAG tài liệu theo quyền"], "toks": toks}
        return _direct(f"Em tìm thấy {len(cards)} tài liệu/thư mục anh/chị có quyền xem. Bấm thẻ để mở đúng vị trí.", cards, ["tài liệu theo quyền"])
    if "cv" in stripped_q or "ung vien" in stripped_q:
        return _direct(
            "Em chưa tìm thấy CV ứng viên nào trong kho tài liệu anh/chị có quyền xem. "
            "Anh/chị thử nhắn kèm tên ứng viên, vị trí tuyển dụng hoặc thư mục Nhân sự; "
            "nếu CV nằm ở kho chưa được cấp quyền, cần quản trị cấp quyền thư mục trước.",
            [], ["tài liệu CV/Nhân sự theo quyền"])
    return _direct(
        "Em chưa tìm thấy tài liệu khớp trong kho của anh/chị và thư mục được chia sẻ. "
        "Anh/chị thử nêu rõ tên file, mã quy trình/biểu mẫu hoặc thư mục chứa tài liệu.",
        [], ["tài liệu theo quyền"])

def _own_modules_answer(user, stripped_q):
    today = datetime.now(timezone(timedelta(hours=7))).date().isoformat()
    code = user.get("user_code","")
    if "booking" in stripped_q or "lich hop" in stripped_q or "dat phong" in stripped_q:
        rows = fetchall("""SELECT title, book_date, start_time, end_time, status FROM bookings
            WHERE book_date=:d AND (employee_id=:c OR full_name=:n) ORDER BY start_time LIMIT 8""",
            {"d":today,"c":code,"n":user.get("full_name","")})
        lines = [f"{r.get('start_time','')}–{r.get('end_time','')} · {r.get('title','')} · {r.get('status','')}" for r in rows]
        card = {"kind":"document","title":"Lịch booking hôm nay","image":"","lines":lines or ["Chưa có lịch booking hôm nay"],"text":"","url":"/bookings","source":"Lịch booking"}
        return _direct("Lịch booking hôm nay của anh/chị:\n" + "\n".join("- "+x for x in card["lines"]), [card], ["booking"])
    if "ticket" in stripped_q:
        rows = fetchall("""SELECT id, title, status, priority, created_at FROM tickets
            WHERE employee_code=:c ORDER BY created_at DESC LIMIT 8""", {"c":code})
        lines = [f"#{r['id']} · {r.get('title','')} · {r.get('status','')}" for r in rows]
        card = {"kind":"document","title":"Ticket của tôi","image":"","lines":lines or ["Chưa có ticket"],"text":"","url":"/tickets","source":"Tickets"}
        return _direct("Ticket gần nhất của anh/chị:\n" + "\n".join("- "+x for x in card["lines"]), [card], ["ticket"])
    if "cham cong" in stripped_q:
        rows = fetchall("""SELECT office_name, check_in, check_out, status FROM gps_attendance
            WHERE employee_code=:c AND DATE(check_in)=CAST(:d AS date) ORDER BY check_in DESC LIMIT 4""",
            {"c":code,"d":today})
        lines = [f"{r.get('office_name','')} · vào {str(r.get('check_in') or '')[11:16]} · ra {str(r.get('check_out') or 'chưa ra')[11:16] if r.get('check_out') else 'chưa ra'}" for r in rows]
        card = {"kind":"document","title":"Chấm công hôm nay","image":"","lines":lines or ["Chưa có phiên chấm công GPS hôm nay"],"text":"","url":"/cham-cong-gps","source":"Chấm công GPS"}
        return _direct("Chấm công GPS hôm nay:\n" + "\n".join("- "+x for x in card["lines"]), [card], ["chấm công"])
    return None


# ------------------------------------------------------------------ route

@router.get("/llm-status")
def bot_demo_llm_status(
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    """Trạng thái LLM cho giao diện (không chứa API key)."""
    verify_session(x_user_code, x_user_role, x_user_dept, x_user_token)
    st = ai_llm.status()
    return {"status": "success", "data": {
        "enabled": st["enabled"], "configured": st["configured"],
        "company_scope_enabled": st["company_scope_enabled"]}}


def _finalize(user, question, history, answer, cards, searched, toks):
    """LLM diễn đạt lại trên dữ liệu truy hồi; lỗi/tắt -> bản truy hồi cũ."""
    result = ai_llm.grounded_answer(
        user.get("user_code") or "", question, history, answer, cards)
    final_answer = result["answer"]
    citations = []
    for card in cards or []:
        for ch in (card.get("rag_chunks") or [])[:1]:
            if ch.get("locator"):
                citations.append(f"{card.get('title')} — {ch['locator']}")
    if citations and not any(c.rsplit(" — ", 1)[-1] in final_answer
                             for c in citations):
        final_answer += "\n\nNguồn trích dẫn: " + "; ".join(citations[:3]) + "."
    return {
        "answer": _sanitize_user_text(final_answer),
        "cards": _sanitize_cards(cards),
        "searched": [_sanitize_user_text(x) for x in searched],
        "keywords": toks,
        "scope": {"allowed": True, "action": "allow"},
        "llm": {"used": result["llm_used"],
                "note": "Đang trả bản truy hồi dữ liệu thật." if result["llm_note"] else ""},
        "action": None,
    }


@router.get("/suggestions")
def bot_demo_suggestions(
    format: str = "legacy",
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    user = verify_session(x_user_code, x_user_role, x_user_dept, x_user_token)
    items = _suggestions(user)
    # Tương thích ngược GF-BJGR5C: frontend <=1.0.147 render gợi ý dạng
    # chuỗi; trả object cho bản cũ gây React error #31. Chỉ bản mới xin
    # ?format=object mới nhận object nhãn/icon/phòng ban.
    if format != "object":
        items = [item.get("question") or item.get("label") or "" for item in items]
    return {"status": "success", "data": items}


_AI_TABLES_READY = False


def _ensure_ai_chat_tables():
    global _AI_TABLES_READY
    if _AI_TABLES_READY:
        return
    try:
        execute("""
            CREATE TABLE IF NOT EXISTS ai_conversations (
                id TEXT PRIMARY KEY,
                user_code TEXT NOT NULL,
                title TEXT NOT NULL DEFAULT 'Cuộc trò chuyện mới',
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
        """)
        execute("""
            CREATE INDEX IF NOT EXISTS idx_ai_conversations_user
            ON ai_conversations (user_code, updated_at DESC)
        """)
        execute("""
            CREATE TABLE IF NOT EXISTS ai_messages (
                id BIGSERIAL PRIMARY KEY,
                conversation_id TEXT NOT NULL REFERENCES ai_conversations(id) ON DELETE CASCADE,
                who TEXT NOT NULL,
                text TEXT NOT NULL,
                cards_json TEXT NOT NULL DEFAULT '[]',
                meta_json TEXT NOT NULL DEFAULT '{}',
                feedback SMALLINT NOT NULL DEFAULT 0,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
        """)
        execute("""
            CREATE INDEX IF NOT EXISTS idx_ai_messages_conv
            ON ai_messages (conversation_id, id ASC)
        """)
        execute("""
            CREATE TABLE IF NOT EXISTS ai_pending_actions (
                user_code TEXT PRIMARY KEY,
                action_type TEXT NOT NULL,
                payload_json TEXT NOT NULL,
                expires_at TIMESTAMPTZ NOT NULL,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
        """)
        _AI_TABLES_READY = True
    except Exception as exc:
        logger.warning("ai_chat_tables_init_failed err=%s", str(exc)[:160])


def _set_pending_action(user_code: str, action_type: str, payload: dict, ttl_sec: int = 600):
    """Lưu bản nháp tác vụ xác nhận 2 bước vào PostgreSQL (bền qua restart & multi-worker)."""
    if not user_code:
        return
    _ensure_ai_chat_tables()
    try:
        execute("""
            INSERT INTO ai_pending_actions (user_code, action_type, payload_json, expires_at, created_at)
            VALUES (:u, :t, :p, NOW() + (:ttl || ' seconds')::interval, NOW())
            ON CONFLICT (user_code) DO UPDATE SET
                action_type = EXCLUDED.action_type,
                payload_json = EXCLUDED.payload_json,
                expires_at = EXCLUDED.expires_at,
                created_at = NOW()
        """, {
            "u": user_code,
            "t": action_type,
            "p": json.dumps(payload, ensure_ascii=False),
            "ttl": str(int(ttl_sec)),
        })
    except Exception as exc:
        logger.warning("ai_pending_action_save_failed err=%s", str(exc)[:160])


def _pop_pending_action(user_code: str, expected_type: Optional[str] = None):
    if not user_code:
        return None
    _ensure_ai_chat_tables()
    try:
        row = fetchone(
            "SELECT action_type, payload_json FROM ai_pending_actions "
            "WHERE user_code = :u AND expires_at > NOW()",
            {"u": user_code},
        )
        execute("DELETE FROM ai_pending_actions WHERE user_code = :u", {"u": user_code})
        if not row:
            return None
        if expected_type and row.get("action_type") != expected_type:
            return None
        return json.loads(row.get("payload_json") or "{}")
    except Exception as exc:
        logger.warning("ai_pending_action_pop_failed err=%s", str(exc)[:160])
        return None


def _make_conv_title(question: str) -> str:
    clean = re.sub(r"\s+", " ", (question or "").strip())
    if len(clean) <= 64:
        return clean or "Cuộc trò chuyện mới"
    return clean[:61].rstrip() + "…"


def _save_turn(user_code: str, conversation_id: Optional[str],
               question: str, bot_payload: dict):
    """Lưu cặp câu hỏi + câu trả lời vào PostgreSQL theo chính chủ user_code."""
    if not user_code:
        return conversation_id, None
    _ensure_ai_chat_tables()
    try:
        conv_id = (conversation_id or "").strip()[:64]
        if conv_id:
            existing = fetchone(
                "SELECT id FROM ai_conversations WHERE id = :id AND user_code = :u",
                {"id": conv_id, "u": user_code},
            )
            if not existing:
                conv_id = ""
        if not conv_id:
            conv_id = uuid.uuid4().hex[:24]
            execute(
                "INSERT INTO ai_conversations (id, user_code, title) VALUES (:id, :u, :t)",
                {"id": conv_id, "u": user_code, "t": _make_conv_title(question)},
            )
        else:
            execute(
                "UPDATE ai_conversations SET updated_at = NOW() WHERE id = :id",
                {"id": conv_id},
            )
        execute(
            "INSERT INTO ai_messages (conversation_id, who, text, cards_json, meta_json) "
            "VALUES (:c, 'me', :t, '[]', '{}')",
            {"c": conv_id, "t": (question or "")[:2000]},
        )
        cards_json = json.dumps(bot_payload.get("cards") or [], ensure_ascii=False)
        meta_json = json.dumps({
            "llm": bot_payload.get("llm"),
            "scope": bot_payload.get("scope"),
            "action": bot_payload.get("action"),
        }, ensure_ascii=False)
        row = fetchone_commit(
            "INSERT INTO ai_messages (conversation_id, who, text, cards_json, meta_json) "
            "VALUES (:c, 'bot', :t, :cards, :meta) RETURNING id",
            {
                "c": conv_id,
                "t": str(bot_payload.get("answer") or "")[:12000],
                "cards": cards_json,
                "meta": meta_json,
            },
        )
        return conv_id, (row["id"] if row else None)
    except Exception as exc:
        logger.warning("ai_chat_save_failed user=%s err=%s", user_code, str(exc)[:160])
        return conversation_id, None


_FOLLOW_UP_MARKERS = (
    "con loai", "con chai", "con hop", "con goi", "con size", "con quy cach",
    "mon do", "loai do", "san pham do", "file do", "cai do", "no ", "cua no",
    "the con", "vay con", "chi tiet hon", "cu the hon", "ban chay khong",
    "gia bao nhieu", "cong thuc mon", "dung tich",
)


def _contextualize_tokens(stripped_q: str, toks: list, history: list) -> list:
    """Ghép thêm từ khóa chủ thể từ câu hỏi gần nhất khi nhân viên hỏi nối tiếp."""
    if not history:
        return toks
    is_short = len(stripped_q.split()) <= 7
    has_marker = any(m in stripped_q for m in _FOLLOW_UP_MARKERS)
    if not (len(toks) <= 1 or (is_short and has_marker)):
        return toks
    for turn in reversed(history[-6:]):
        if turn.get("who") != "me":
            continue
        prev_toks = _keywords(turn.get("text") or "")
        if prev_toks:
            merged = list(dict.fromkeys(toks + prev_toks))[:8]
            return merged
    return toks


def _prepare_answer(user: dict, question: str, history: list,
                    action: dict, headers: tuple) -> dict:
    """Chạy Scope Check + Direct Handlers + Truy hồi song song (dùng chung cho /ask và /ask-stream)."""
    cfg = ai_llm.load_config()
    decision = ai_llm.classify_company_scope(question, history, cfg)
    if not decision["allowed"]:
        ai_llm.log_scope_block(
            user.get("user_code") or "", question, decision)
        answer = (ai_llm.SCOPE_CLARIFY if decision["action"] == "clarify"
                  else cfg.get("company_scope_refusal")
                  or ai_llm.DEFAULT_SCOPE_REFUSAL)
        return {
            "mode": "direct",
            "payload": {
                "answer": answer,
                "cards": [],
                "searched": [],
                "keywords": [],
                "scope": {
                    "allowed": False,
                    "action": decision["action"],
                    "category": decision["category"],
                },
                "llm": {"used": False, "note": ""},
                "action": None,
            },
        }

    raw_toks = _keywords(question)
    stripped_q = _strip(question)
    toks = _contextualize_tokens(stripped_q, raw_toks, history)

    if action.get("type") == "todo_confirm" or stripped_q in (
            "xac nhan tao todo", "xac nhan tao", "dong y tao todo"):
        return {"mode": "direct", "payload": _confirm_todo(user, headers)}
    if action.get("type") == "todo_cancel" or stripped_q in ("huy tao todo", "huy todo"):
        _pop_pending_action(user.get("user_code", ""))
        return {"mode": "direct", "payload": _direct("Đã huỷ bản nháp todo, chưa ghi dữ liệu.", [], ["todo"])}
    if action.get("type") == "ticket_confirm" or stripped_q in (
            "xac nhan tao ticket", "xac nhan gui ticket", "dong y tao ticket"):
        return {"mode": "direct", "payload": _confirm_ticket(user)}
    if action.get("type") == "ticket_cancel" or stripped_q in ("huy tao ticket", "huy ticket"):
        _pop_pending_action(user.get("user_code", ""))
        return {"mode": "direct", "payload": _direct("Đã huỷ bản nháp ticket IT, chưa ghi dữ liệu.", [], ["ticket"])}
    if "huong dan" in stripped_q and ("todo" in stripped_q or "task" in stripped_q or "cong viec" in stripped_q):
        return {"mode": "direct", "payload": _todo_guide()}
    for handler in (
            lambda: _parse_todo_draft(user, question, stripped_q),
            lambda: _parse_ticket_draft(user, question, stripped_q),
            lambda: _salary_answer(user, question, stripped_q),
            lambda: _documents_answer(user, question, stripped_q, toks),
            lambda: _own_modules_answer(user, stripped_q)):
        direct = handler()
        if direct is not None:
            if isinstance(direct, dict) and direct.get("mode") == "llm":
                return direct
            return {"mode": "direct", "payload": direct}

    wants_doc = any(h in stripped_q for h in DOC_HINTS)
    wants_recipe = any(w in stripped_q for w in
                       ("cong thuc", "cach lam", "cach pha", "pha che",
                        "dinh luong", "nguyen lieu", "mon nao", "lam mon",
                        "thuc don", "menu"))
    wants_price = any(w in stripped_q for w in ("gia", "bao nhieu", "quy cach"))

    # Tổng hợp đa nguồn: vừa hỏi bán hàng/so sánh VÀ vừa hỏi giá/công thức -> gom cả hai nguồn cho LLM.
    sales_result = _sales_answer(user, question, stripped_q, toks)
    if sales_result is not None:
        s_answer, s_cards, s_searched = sales_result
        if not (wants_price or wants_recipe):
            return {"mode": "llm", "answer": s_answer, "cards": s_cards,
                    "searched": s_searched, "toks": toks}
        extra_cards = []
        extra_searched = list(s_searched)
        with ThreadPoolExecutor(max_workers=2) as pool:
            f_prod = pool.submit(_search_products, toks) if wants_price else None
            f_rec = pool.submit(_search_website_recipes, toks) if wants_recipe else None
            if f_prod:
                extra_cards.extend(f_prod.result()[:3])
                extra_searched.append("website goldenfarm.com.vn (giá/quy cách)")
            if f_rec:
                extra_cards.extend(f_rec.result()[:2])
                extra_searched.append("công thức món ngon goldenfarm.com.vn")
        combined_cards = (s_cards[:5] + extra_cards)[:9]
        return {"mode": "llm", "answer": s_answer, "cards": combined_cards,
                "searched": list(dict.fromkeys(extra_searched)), "toks": toks}

    documents = _search_documents(user, toks) if wants_doc else []
    products, web_recipes, recipes = [], [], []
    ncud_allowed, ncud_matches, ncud_total = False, 0, 0
    if not (wants_doc and documents):
        with ThreadPoolExecutor(max_workers=3) as pool:
            f_products = pool.submit(_search_products, toks)
            f_web = pool.submit(_search_website_recipes, toks)
            f_ncud = pool.submit(_search_ncud, user, toks)
            products = f_products.result()
            web_recipes = f_web.result()
            recipes, ncud_allowed, ncud_matches, ncud_total = f_ncud.result()
        if not documents and not products and not web_recipes and not recipes:
            documents = _search_documents(user, toks)

    if wants_doc and documents and not wants_recipe:
        cards = documents
    elif wants_recipe:
        cards = recipes + web_recipes + products[:1] + documents
    elif wants_price:
        cards = products + web_recipes[:1]
    else:
        cards = products + recipes[:2] + web_recipes[:2] + documents
    cards = cards[:9]

    product_cards = [c for c in cards if c.get("kind") == "product"]
    if product_cards and _sales_allowed(user):
        data = _fetch_sales(toks, 90, "product", "revenue", 20)
        rows = (data or {}).get("rows") or []
        if rows:
            qty = sum(float(r.get("qty") or 0) for r in rows)
            revenue = sum(float(r.get("revenue") or 0) for r in rows)
            orders = sum(int(r.get("orders") or 0) for r in rows)
            cats = sorted({r.get("category") for r in rows if r.get("category")})
            brands = sorted({r.get("brand") for r in rows if r.get("brand")})
            extra = [f"Bán 90 ngày (các mã khớp tên): {_qty(qty)} · "
                     f"{_money(revenue)} · {_qty(orders)} đơn"]
            if cats:
                extra.append("Danh mục/ngành hàng: " + ", ".join(cats))
            if brands:
                extra.append("Thương hiệu của mình: " + ", ".join(brands))
            product_cards[0]["lines"] = (product_cards[0].get("lines") or []) + extra

    searched = ["website goldenfarm.com.vn (sản phẩm + công thức món ngon)"]
    if ncud_allowed:
        searched.insert(0, "DB công thức chuẩn NCUD"
                        + (f" ({ncud_total:,} công thức)".replace(",", ".")
                           if ncud_total else ""))
    if wants_doc or documents:
        searched.append("chỉ mục tài liệu theo quyền của anh/chị")

    if wants_recipe and (recipes or web_recipes):
        parts = []
        if ncud_allowed:
            parts.append(
                f"DB công thức chuẩn NCUD: {ncud_matches} món khớp"
                + (f" trong {ncud_total:,} công thức".replace(",", ".")
                   if ncud_total else "")
                + f"; website goldenfarm.com.vn: {len(web_recipes)} "
                  "công thức khớp.")
        else:
            parts.append(
                "Kho công thức chuẩn NCUD chỉ mở cho admin/phòng Nghiên "
                "cứu ứng dụng; em trả công thức trên website "
                f"goldenfarm.com.vn ({len(web_recipes)} bài khớp).")
        best = (recipes or web_recipes)[0]
        parts.append(f"Món khớp nhất: {best['title']} "
                     f"({best['source']}).")
        if best.get("lines"):
            parts.append("Nguyên liệu:\n"
                         + "\n".join(f"- {ln}" for ln in best["lines"]))
        if best.get("text"):
            parts.append("Cách làm:\n" + best["text"])
        others = [c["title"] for c in (recipes + web_recipes)[1:6]]
        if others:
            parts.append("Món liên quan: " + "; ".join(others) + ".")
        parts.append("Chi tiết từng món + nguồn ở thẻ bên dưới. "
                     "Định lượng lấy nguyên từ dữ liệu chuẩn/website, "
                     "em không tự đoán.")
        answer = "\n".join(parts)
    elif not cards:
        answer = (
            "Em chưa tìm thấy dữ liệu khớp trong " + ", ".join(searched) + ".\n"
            "Anh/chị thử nêu rõ tên sản phẩm/món/file, ví dụ: "
            "“Giá sirô mojito”, “Công thức trà đào dưa lưới”, "
            "“Tìm tài liệu quy trình …”."
        )
    else:
        parts = [f"Em tìm thấy {len(cards)} kết quả thật từ "
                 + ", ".join(searched) + ":"]
        for card in cards[:4]:
            line = f"• {card['title']}"
            if card.get("lines"):
                line += " — " + "; ".join(card["lines"][:4])
            parts.append(line)
        parts.append("Chi tiết, hình và nguồn ở các thẻ bên dưới.")
        answer = "\n".join(parts)

    return {"mode": "llm", "answer": answer, "cards": cards,
            "searched": searched, "toks": toks}


@router.get("/conversations")
def bot_demo_list_conversations(
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    user = verify_session(x_user_code, x_user_role, x_user_dept, x_user_token)
    _ensure_ai_chat_tables()
    rows = fetchall(
        "SELECT id, title, created_at, updated_at FROM ai_conversations "
        "WHERE user_code = :u ORDER BY updated_at DESC LIMIT 30",
        {"u": user.get("user_code") or ""},
    )
    items = [{
        "id": r["id"],
        "title": r["title"],
        "created_at": r["created_at"].isoformat() if r.get("created_at") else None,
        "updated_at": r["updated_at"].isoformat() if r.get("updated_at") else None,
    } for r in rows]
    return {"status": "success", "data": items}


@router.get("/conversations/{conv_id}")
def bot_demo_get_conversation(
    conv_id: str,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    user = verify_session(x_user_code, x_user_role, x_user_dept, x_user_token)
    _ensure_ai_chat_tables()
    conv = fetchone(
        "SELECT id, title, created_at, updated_at FROM ai_conversations "
        "WHERE id = :id AND user_code = :u",
        {"id": conv_id, "u": user.get("user_code") or ""},
    )
    if not conv:
        raise HTTPException(status_code=404, detail="Không tìm thấy cuộc trò chuyện")
    rows = fetchall(
        "SELECT id, who, text, cards_json, meta_json, feedback, created_at "
        "FROM ai_messages WHERE conversation_id = :c ORDER BY id ASC LIMIT 200",
        {"c": conv_id},
    )
    messages = []
    for r in rows:
        try:
            cards = json.loads(r.get("cards_json") or "[]")
        except Exception:
            cards = []
        try:
            meta = json.loads(r.get("meta_json") or "{}")
        except Exception:
            meta = {}
        messages.append({
            "id": r["id"],
            "who": r["who"],
            "text": _sanitize_user_text(r["text"]),
            "cards": _sanitize_cards(cards) if isinstance(cards, list) else [],
            "llm": meta.get("llm"),
            "scope": meta.get("scope"),
            "action": meta.get("action"),
            "feedback": int(r.get("feedback") or 0),
            "created_at": r["created_at"].isoformat() if r.get("created_at") else None,
        })
    return {
        "status": "success",
        "data": {
            "id": conv["id"],
            "title": conv["title"],
            "messages": messages,
        },
    }


@router.delete("/conversations/{conv_id}")
def bot_demo_delete_conversation(
    conv_id: str,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    user = verify_session(x_user_code, x_user_role, x_user_dept, x_user_token)
    _ensure_ai_chat_tables()
    execute(
        "DELETE FROM ai_conversations WHERE id = :id AND user_code = :u",
        {"id": conv_id, "u": user.get("user_code") or ""},
    )
    return {"status": "success"}


@router.post("/messages/{msg_id}/feedback")
def bot_demo_message_feedback(
    msg_id: int,
    body: dict,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    user = verify_session(x_user_code, x_user_role, x_user_dept, x_user_token)
    _ensure_ai_chat_tables()
    raw = (body or {}).get("feedback", 0)
    try:
        fb = int(raw)
    except Exception:
        fb = 0
    if fb not in (-1, 0, 1):
        raise HTTPException(status_code=400, detail="Giá trị đánh giá không hợp lệ")
    row = fetchone_commit(
        "UPDATE ai_messages m SET feedback = :fb "
        "FROM ai_conversations c "
        "WHERE m.id = :mid AND m.conversation_id = c.id AND c.user_code = :u "
        "RETURNING m.id, m.feedback",
        {"fb": fb, "mid": msg_id, "u": user.get("user_code") or ""},
    )
    if not row:
        raise HTTPException(status_code=404, detail="Không tìm thấy tin nhắn")
    logger.info("ai_feedback user=%s msg_id=%d feedback=%d",
                user.get("user_code") or "?", msg_id, fb)
    return {"status": "success", "data": row}


@router.post("/ask")
def bot_demo_ask(
    body: dict,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    user = verify_session(x_user_code, x_user_role, x_user_dept, x_user_token)
    question = ((body or {}).get("question") or "").strip()[:300]
    history = (body or {}).get("history") or []
    action = (body or {}).get("action") or {}
    conv_id = (body or {}).get("conversation_id")
    if not question:
        raise HTTPException(status_code=400, detail="Chưa có câu hỏi")

    headers = (x_user_code, x_user_role, x_user_dept, x_user_token)
    prep = _prepare_answer(user, question, history, action, headers)
    if prep["mode"] == "direct":
        payload = prep["payload"]
    else:
        payload = _finalize(
            user, question, history,
            prep["answer"], prep["cards"], prep["searched"], prep["toks"])
    saved_conv, msg_id = _save_turn(user.get("user_code") or "", conv_id, question, payload)
    payload["conversation_id"] = saved_conv
    payload["message_id"] = msg_id
    return payload


def _sse_event(event_name: str, data: dict) -> str:
    return f"event: {event_name}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


@router.post("/ask-stream")
def bot_demo_ask_stream(
    body: dict,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    user = verify_session(x_user_code, x_user_role, x_user_dept, x_user_token)
    question = ((body or {}).get("question") or "").strip()[:300]
    history = (body or {}).get("history") or []
    action = (body or {}).get("action") or {}
    conv_id = (body or {}).get("conversation_id")
    if not question:
        raise HTTPException(status_code=400, detail="Chưa có câu hỏi")

    headers = (x_user_code, x_user_role, x_user_dept, x_user_token)

    def generate():
        yield _sse_event("status", {"stage": "retrieving", "text": "Đang tra dữ liệu nội bộ…"})
        prep = _prepare_answer(user, question, history, action, headers)
        if prep["mode"] == "direct":
            payload = prep["payload"]
            saved_conv, msg_id = _save_turn(user.get("user_code") or "", conv_id, question, payload)
            payload["conversation_id"] = saved_conv
            payload["message_id"] = msg_id
            yield _sse_event("done", payload)
            return

        sanitized_cards = _sanitize_cards(prep["cards"])
        sanitized_searched = [_sanitize_user_text(x) for x in prep["searched"]]
        yield _sse_event("cards", {
            "cards": sanitized_cards,
            "searched": sanitized_searched,
            "scope": {"allowed": True, "action": "allow"},
        })
        yield _sse_event("status", {"stage": "generating", "text": "Đang tổng hợp câu trả lời…"})

        final_result = None
        for kind, val in ai_llm.stream_grounded_answer(
                user.get("user_code") or "", question, history,
                prep["answer"], prep["cards"]):
            if kind == "delta":
                yield _sse_event("delta", {"text": _sanitize_user_text(val)})
            elif kind == "done":
                final_result = val

        final_result = final_result or {
            "answer": prep["answer"], "llm_used": False, "llm_note": "",
        }
        payload = {
            "answer": _sanitize_user_text(final_result["answer"]),
            "cards": sanitized_cards,
            "searched": sanitized_searched,
            "keywords": prep["toks"],
            "scope": {"allowed": True, "action": "allow"},
            "llm": {
                "used": bool(final_result.get("llm_used")),
                "note": "Đang trả bản truy hồi dữ liệu thật." if final_result.get("llm_note") else "",
            },
            "action": None,
        }
        saved_conv, msg_id = _save_turn(user.get("user_code") or "", conv_id, question, payload)
        payload["conversation_id"] = saved_conv
        payload["message_id"] = msg_id
        yield _sse_event("done", payload)

    return StreamingResponse(
        generate(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )
