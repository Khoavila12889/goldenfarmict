# -*- coding: utf-8 -*-
"""
Endpoint tổng hợp sản phẩm bán chạy ITG cho bot website goldenfarm.com.vn
(lệnh anh Khoa 2026-12-15: "Sản phẩm bán chạy lấy thử nghiệm ITG",
sau đó link ra sản phẩm website cho client).

Chuỗi dữ liệu thật: ITG 3S ERP ghi trực tiếp DB CDVANG_WMS_DATA
(ph96 + ct96ct + dmvt) -> Sales Bot API (127.0.0.1:3107, chỉ nội bộ)
-> endpoint này -> bot website (Settings -> Bot chăm khách -> ITG).

Bảo mật / phạm vi dữ liệu khách thấy:
- Bắt buộc token (Authorization: Bearer hoặc X-Bot-Key), so sánh
  hmac.compare_digest. Token lấy từ env WEBSITE_BOT_ITG_TOKEN hoặc
  file storage/website-bot/token.txt (chmod 600, bind-mount bền).
  Chưa có token -> 503 (fail-closed), không mở public trần.
- Chỉ trả thứ hạng + tên dòng sản phẩm + thương hiệu + mã hàng +
  danh mục. KHÔNG trả doanh thu / số lượng / số đơn (dữ liệu nội bộ);
  xếp hạng tính theo doanh thu ITG ở phía server rồi bỏ số đi.
- Gộp quy cách theo dòng sản phẩm (Bơ Đậu Phộng Mịn 170G/340G/22KG
  -> một dòng) để bot website khớp đúng 1 sản phẩm website và link
  ra trang sản phẩm cho khách, không trùng thẻ.
- Cache trong bộ nhớ 30 phút theo kỳ ngày; website còn cache 6 giờ.
"""

from __future__ import annotations

import hmac
import os
import re
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import requests
from fastapi import APIRouter, Header, HTTPException, Query

router = APIRouter(prefix="/api/public", tags=["public-best-sellers"])

try:
    _DEFAULT_TOKEN_FILE = str(
        Path(__file__).resolve().parents[2]
        / "storage" / "website-bot" / "token.txt")
except IndexError:  # file bị dời khỏi cấu trúc backend/app/routers
    _DEFAULT_TOKEN_FILE = "storage/website-bot/token.txt"
TOKEN_FILE = Path(os.environ.get("WEBSITE_BOT_TOKEN_FILE",
                                 _DEFAULT_TOKEN_FILE))
CACHE_TTL = 30 * 60
_cache: dict = {}

# Quy cách đóng gói ở cuối/giữa tên ITG: 170G, 22KG, 520ML, 1.0L, 2.0 LÍT...
_SIZE_RE = re.compile(
    r"\b\d+(?:[.,]\d+)?\s*(?:KG|G|ML|L|LÍT|LIT)\b", re.IGNORECASE)
# Cụm không thuộc tên dòng sản phẩm trên website.
_DROP_PHRASES = (
    "KHÔNG TÚI KHÓA", "KHONG TUI KHOA", "TÚI KHÓA", "ZIP",
    "GOLDEN FARM", "MAMA ROSA", "VỊ Á", "VI A",
)
_BRAND_LABEL = {
    "GOLDEN FARM": "Golden Farm",
    "MAMA ROSA": "Mama Rosa",
    "VỊ Á": "Vị Á",
    "VI A": "Vị Á",
}


def _expected_token() -> str:
    token = os.environ.get("WEBSITE_BOT_ITG_TOKEN", "").strip()
    if token:
        return token
    try:
        return TOKEN_FILE.read_text(encoding="utf-8").strip()
    except Exception:
        return ""


def _check_token(authorization: str, x_bot_key: str) -> None:
    expected = _expected_token()
    if not expected:
        raise HTTPException(503, "Chưa cấu hình token bot website")
    given = ""
    if authorization and authorization.lower().startswith("bearer "):
        given = authorization[7:].strip()
    elif x_bot_key:
        given = x_bot_key.strip()
    if not given or not hmac.compare_digest(given, expected):
        raise HTTPException(401, "Token không hợp lệ")


def _clean_family_name(raw: str) -> str:
    """Tên ITG -> tên dòng sản phẩm khớp tiêu đề website.

    'SINH TỐ CHANH DÂY - GF 1.0L' -> 'Sinh Tố Chanh Dây'
    'SIRÔ ĐÀO - MAMA ROSA 700ML'  -> 'Sirô Đào' (+ thương hiệu riêng)
    'BƠ ĐẬU PHỘNG MỊN 22KG'       -> 'Bơ Đậu Phộng Mịn'
    """
    name = " " + (raw or "").strip().upper() + " "
    name = _SIZE_RE.sub(" ", name)
    for phrase in _DROP_PHRASES:
        name = name.replace(phrase, " ")
    name = re.sub(r"\bGF\b", " ", name)
    name = re.sub(r"[-–—/]+", " ", name)
    name = re.sub(r"\s+", " ", name).strip(" .")
    return name.title()


def _fetch_itg_rows(days: int) -> list:
    base = os.getenv("SALES_BOT_API_URL",
                     "http://host.docker.internal:3107").rstrip("/")
    key = os.getenv("SALES_BOT_API_KEY", "")
    if not key:
        raise HTTPException(503, "Chưa cấu hình SALES_BOT_API_KEY")
    try:
        resp = requests.get(
            f"{base}/api/zalo-personal/products/sales",
            params={"q": "", "days": days, "group": "product",
                    "sort": "revenue", "limit": 50},
            headers={"X-Bot-Key": key}, timeout=20)
        resp.raise_for_status()
        data = resp.json()
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(502, "Không lấy được dữ liệu bán hàng ITG")
    if not data.get("success"):
        raise HTTPException(502, "Sales Bot API trả lỗi")
    return data.get("rows") or []


def _aggregate(rows: list) -> list:
    """Gộp quy cách theo dòng sản phẩm + thương hiệu, xếp theo doanh thu
    ITG (số chỉ dùng xếp hạng nội bộ, không trả ra ngoài)."""
    families: dict = {}
    for row in rows:
        family = _clean_family_name(row.get("ten_vt") or "")
        if not family:
            continue
        brand_raw = (row.get("brand") or "").strip().upper()
        brand = _BRAND_LABEL.get(brand_raw, brand_raw.title())
        key = (family.lower(), brand.lower())
        item = families.setdefault(key, {
            "name": f"{family} {brand}".strip() if brand else family,
            "family": family,
            "brand": brand,
            "sku": row.get("ma_vt") or "",
            "category": (row.get("category") or "").title(),
            "_revenue": 0.0,
        })
        try:
            item["_revenue"] += float(row.get("revenue") or 0)
        except (TypeError, ValueError):
            pass
    ranked = sorted(families.values(),
                    key=lambda item: item["_revenue"], reverse=True)
    for item in ranked:
        item.pop("_revenue", None)
    return ranked


@router.get("/best-sellers")
def best_sellers(
    days: int = Query(90, ge=1, le=730),
    limit: int = Query(4, ge=1, le=8),
    authorization: str = Header(default=""),
    x_bot_key: str = Header(default="", alias="X-Bot-Key"),
):
    """Sản phẩm bán chạy ITG cho bot website (chỉ tên/thứ hạng, không số).

    Trả nhiều ứng viên hơn limit (tối đa 20) để bot website khớp sản
    phẩm website + khử trùng rồi mới cắt đúng số thẻ cần hiện.
    """
    _check_token(authorization, x_bot_key)
    now = time.time()
    cached = _cache.get(days)
    if cached and now - cached[0] < CACHE_TTL:
        ranked = cached[1]
    else:
        ranked = _aggregate(_fetch_itg_rows(days))
        _cache[days] = (now, ranked)
    want = min(20, max(limit * 4, 16))
    items = []
    for rank, item in enumerate(ranked[:want], 1):
        items.append({
            "rank": rank,
            "name": item["name"],
            "family": item["family"],
            "brand": item["brand"],
            "sku": item["sku"],
            "category": item["category"],
            "source": "ITG",
        })
    return {
        "success": True,
        "source": "ITG 3S ERP",
        "days": days,
        "generated_at": datetime.now(
            timezone(timedelta(hours=7))).strftime("%Y-%m-%d %H:%M:%S"),
        "items": items,
    }
