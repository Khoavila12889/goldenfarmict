import asyncio
import calendar
import csv
import io
import json
import logging
import os
import time
from datetime import date as _date
from typing import List, Optional

import httpx
from fastapi import APIRouter, Header, HTTPException, Query
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from app.core.auth import verify_session
from app.core.db import execute, execute_many, fetchall, fetchone, fetchone_commit
from app.routers.auth import _get_effective_permissions
from app.routers.orders_crm import (
    compute_smart_reorder_map,
    crm_router,
    ensure_enterprise_crm_tables,
    log_crm_audit,
)

logger = logging.getLogger("orders_analytics")
router = APIRouter(prefix="/api/orders", tags=["orders"])

_ANALYTICS_READY = False
_SYNC_LOCK = asyncio.Lock()
_LAST_SYNC_AT = 0.0
_SYNC_STATE = {"running": False, "synced_pages": 0, "total_orders": 0, "last_sync_at": None, "error": ""}


def _ensure_analytics_table():
    global _ANALYTICS_READY
    if _ANALYTICS_READY:
        return
    execute("""
        CREATE TABLE IF NOT EXISTS orders_analytics_cache (
            so_ct TEXT PRIMARY KEY,
            ngay_ct TEXT NOT NULL DEFAULT '',
            order_date DATE,
            order_month TEXT NOT NULL DEFAULT '',
            gio_tao TEXT NOT NULL DEFAULT '',
            ma_kh TEXT NOT NULL DEFAULT '',
            ten_kh TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT '',
            status_text TEXT NOT NULL DEFAULT '',
            da_xuat BOOLEAN NOT NULL DEFAULT FALSE,
            tong_so_luong DOUBLE PRECISION NOT NULL DEFAULT 0,
            tong_tien_truoc_thue DOUBLE PRECISION NOT NULL DEFAULT 0,
            tong_thue DOUBLE PRECISION NOT NULL DEFAULT 0,
            tong_tien_sau_thue DOUBLE PRECISION NOT NULL DEFAULT 0,
            synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    """)
    execute("CREATE INDEX IF NOT EXISTS idx_orders_ac_month ON orders_analytics_cache (order_month DESC)")
    execute("CREATE INDEX IF NOT EXISTS idx_orders_ac_date ON orders_analytics_cache (order_date DESC)")
    execute("CREATE INDEX IF NOT EXISTS idx_orders_ac_kh ON orders_analytics_cache (ma_kh, order_date DESC)")
    execute("""
        CREATE TABLE IF NOT EXISTS crm_customers_meta (
            ma_kh TEXT PRIMARY KEY,
            lifecycle_stage TEXT NOT NULL DEFAULT 'active',
            owner_code TEXT NOT NULL DEFAULT '',
            owner_name TEXT NOT NULL DEFAULT '',
            phone TEXT NOT NULL DEFAULT '',
            email TEXT NOT NULL DEFAULT '',
            address TEXT NOT NULL DEFAULT '',
            tags_json TEXT NOT NULL DEFAULT '[]',
            next_followup_date DATE,
            next_followup_note TEXT NOT NULL DEFAULT '',
            updated_by TEXT NOT NULL DEFAULT '',
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    """)
    execute("""
        CREATE TABLE IF NOT EXISTS crm_customer_activities (
            id SERIAL PRIMARY KEY,
            ma_kh TEXT NOT NULL,
            activity_type TEXT NOT NULL DEFAULT 'note',
            content TEXT NOT NULL,
            outcome TEXT NOT NULL DEFAULT '',
            due_date DATE,
            is_done BOOLEAN NOT NULL DEFAULT FALSE,
            created_by_code TEXT NOT NULL DEFAULT '',
            created_by_name TEXT NOT NULL DEFAULT '',
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    """)
    execute("CREATE INDEX IF NOT EXISTS idx_crm_act_kh ON crm_customer_activities (ma_kh, created_at DESC)")
    execute("CREATE INDEX IF NOT EXISTS idx_crm_act_due ON crm_customer_activities (is_done, due_date ASC)")
    execute("CREATE INDEX IF NOT EXISTS idx_crm_meta_followup ON crm_customers_meta (next_followup_date ASC)")
    ensure_enterprise_crm_tables()
    _ANALYTICS_READY = True


def _parse_tags(raw: Optional[str]) -> list[str]:
    if not raw:
        return []
    try:
        val = json.loads(raw)
        if isinstance(val, list):
            return [str(x).strip() for x in val if str(x).strip()][:12]
    except Exception:
        pass
    return [s.strip() for s in str(raw).split(",") if s.strip()][:12]


def _days_since(iso_date_str: Optional[str]) -> Optional[int]:
    if not iso_date_str:
        return None
    try:
        d = _date.fromisoformat(str(iso_date_str)[:10])
        today = _datetime.now(_ZoneInfo("Asia/Ho_Chi_Minh")).date()
        return max(0, (today - d).days)
    except Exception:
        return None


def _rfm_segment(days_since: Optional[int], orders: int, revenue: float, vip_rev_cut: float) -> tuple[str, str]:
    if days_since is not None and days_since > 60:
        return "hibernating", "Ngủ đông"
    if days_since is not None and days_since > 30:
        return "at_risk", "Cần chăm sóc"
    if revenue > 0 and ((vip_rev_cut > 0 and revenue >= vip_rev_cut) or orders >= 8):
        return "vip", "VIP"
    if orders >= 3:
        return "loyal", "Thân thiết"
    return "potential", "Tiềm năng"


class CrmCustomerMetaUpdate(BaseModel):
    lifecycle_stage: str = Field("active", max_length=24)
    owner_code: str = Field("", max_length=64)
    owner_name: str = Field("", max_length=120)
    phone: str = Field("", max_length=40)
    email: str = Field("", max_length=120)
    address: str = Field("", max_length=255)
    tags: List[str] = Field(default_factory=list)
    next_followup_date: Optional[str] = Field(None, max_length=16)
    next_followup_note: str = Field("", max_length=500)


class CrmActivityCreate(BaseModel):
    activity_type: str = Field("note", pattern="^(call|zalo|meeting|email|note|task)$")
    content: str = Field(..., min_length=1, max_length=1000)
    outcome: str = Field("", max_length=120)
    due_date: Optional[str] = Field(None, max_length=16)


class CrmActivityToggle(BaseModel):
    is_done: bool


def _parse_order_row(o: dict) -> dict:
    raw_date = str(o.get("ngay_ct") or o.get("ngay_tao") or "").strip()
    order_date = None
    order_month = ""
    if raw_date:
        try:
            dt = _datetime.fromisoformat(raw_date.replace("Z", "+00:00"))
            if dt.tzinfo is not None:
                dt = dt.astimezone(_ZoneInfo("Asia/Ho_Chi_Minh"))
            order_date = dt.date()
            order_month = order_date.strftime("%Y-%m")
        except Exception:
            if len(raw_date) >= 10 and raw_date[4] == "-" and raw_date[7] == "-":
                order_date = raw_date[:10]
                order_month = raw_date[:7]
    truoc = _num(o.get("tong_tien_truoc_thue") if o.get("tong_tien_truoc_thue") is not None else o.get("tong_tien"))
    thue = _num(o.get("tong_thue"))
    sau = _num(o.get("tong_tien_sau_thue")) or (truoc + thue)
    return {
        "so_ct": str(o.get("so_ct") or "").strip(),
        "ngay_ct": raw_date[:32],
        "order_date": order_date,
        "order_month": order_month,
        "gio_tao": str(o.get("gio_tao") or "")[:16],
        "ma_kh": str(o.get("ma_kh") or "").strip(),
        "ten_kh": str(o.get("ten_kh") or "").strip(),
        "status": str(o.get("status") if o.get("status") is not None else ""),
        "status_text": str(o.get("status_text") or "")[:80],
        "da_xuat": bool(o.get("da_xuat")),
        "tong_so_luong": _num(o.get("tong_so_luong")),
        "tong_tien_truoc_thue": truoc,
        "tong_thue": thue,
        "tong_tien_sau_thue": sau,
    }


async def _sync_orders_cache(max_pages: int = 24, force: bool = False):
    """Đồng bộ tăng dần đơn hàng từ Sales Bot API vào PostgreSQL để báo cáo tức thì."""
    global _LAST_SYNC_AT
    _ensure_analytics_table()
    if not force and (time.time() - _LAST_SYNC_AT) < 120:
        row = fetchone("SELECT COUNT(*) AS cnt FROM orders_analytics_cache") or {}
        if int(row.get("cnt") or 0) > 0:
            return
    if _SYNC_LOCK.locked():
        return
    async with _SYNC_LOCK:
        _SYNC_STATE["running"] = True
        _SYNC_STATE["error"] = ""
        try:
            base_url, api_key = _sales_config()
            batch_size = 12
            total_written = 0
            pages_done = 0
            async with httpx.AsyncClient(timeout=18.0) as client:
                for start_p in range(1, max_pages + 1, batch_size):
                    end_p = min(max_pages, start_p + batch_size - 1)
                    resps = await asyncio.gather(*[
                        client.get(
                            f"{base_url}/api/zalo-personal/orders",
                            params={"status": "all", "page": p, "page_size": 500},
                            headers={"X-Bot-Key": api_key},
                        )
                        for p in range(start_p, end_p + 1)
                    ], return_exceptions=True)
                    batch_rows = []
                    got_empty = False
                    for r in resps:
                        if isinstance(r, Exception) or r.status_code >= 400:
                            continue
                        data = r.json()
                        orders_list = data.get("orders") or []
                        pages_done += 1
                        if not orders_list:
                            got_empty = True
                            continue
                        for o in orders_list:
                            parsed = _parse_order_row(o)
                            if parsed["so_ct"]:
                                batch_rows.append(parsed)
                    if batch_rows:
                        execute_many("""
                            INSERT INTO orders_analytics_cache (
                                so_ct, ngay_ct, order_date, order_month, gio_tao,
                                ma_kh, ten_kh, status, status_text, da_xuat,
                                tong_so_luong, tong_tien_truoc_thue, tong_thue,
                                tong_tien_sau_thue, synced_at
                            ) VALUES (
                                :so_ct, :ngay_ct, :order_date, :order_month, :gio_tao,
                                :ma_kh, :ten_kh, :status, :status_text, :da_xuat,
                                :tong_so_luong, :tong_tien_truoc_thue, :tong_thue,
                                :tong_tien_sau_thue, NOW()
                            )
                            ON CONFLICT (so_ct) DO UPDATE SET
                                ngay_ct = EXCLUDED.ngay_ct,
                                order_date = EXCLUDED.order_date,
                                order_month = EXCLUDED.order_month,
                                gio_tao = EXCLUDED.gio_tao,
                                ma_kh = EXCLUDED.ma_kh,
                                ten_kh = EXCLUDED.ten_kh,
                                status = EXCLUDED.status,
                                status_text = EXCLUDED.status_text,
                                da_xuat = EXCLUDED.da_xuat,
                                tong_so_luong = EXCLUDED.tong_so_luong,
                                tong_tien_truoc_thue = EXCLUDED.tong_tien_truoc_thue,
                                tong_thue = EXCLUDED.tong_thue,
                                tong_tien_sau_thue = EXCLUDED.tong_tien_sau_thue,
                                synced_at = NOW()
                        """, batch_rows)
                        total_written += len(batch_rows)
                    if got_empty:
                        break
            cnt_row = fetchone("SELECT COUNT(*) AS cnt FROM orders_analytics_cache") or {}
            _LAST_SYNC_AT = time.time()
            _SYNC_STATE.update({
                "synced_pages": pages_done,
                "total_orders": int(cnt_row.get("cnt") or total_written),
                "last_sync_at": _datetime.now(_ZoneInfo("Asia/Ho_Chi_Minh")).strftime("%d/%m/%Y %H:%M"),
            })
        except Exception as exc:
            _SYNC_STATE["error"] = str(exc)[:180]
            logger.warning("orders_analytics_sync_failed err=%s", str(exc)[:180])
        finally:
            _SYNC_STATE["running"] = False


def _auth(code, role, dept, token):
    identity = verify_session(code, role, dept, token)
    if identity.get("user_role") == "admin":
        return identity
    permission = _get_effective_permissions(identity.get("user_code", "")).get("orders", {})
    if not permission.get("can_view"):
        raise HTTPException(status_code=403, detail="Bạn chưa được cấp quyền xem Trung tâm đơn hàng")
    return identity


def _sales_config():
    base_url = os.getenv("SALES_BOT_API_URL", "http://host.docker.internal:3107").rstrip("/")
    api_key = os.getenv("SALES_BOT_API_KEY") or os.getenv("N8N_ORDER_KEY")
    if not api_key:
        raise HTTPException(status_code=503, detail="Chưa cấu hình SALES_BOT_API_KEY")
    return base_url, api_key


async def _sales_get(path: str, params=None):
    base_url, api_key = _sales_config()
    try:
        async with httpx.AsyncClient(timeout=12.0) as client:
            response = await client.get(
                f"{base_url}/api/zalo-personal{path}",
                params=params,
                headers={"X-Bot-Key": api_key},
            )
        payload = response.json()
    except (httpx.HTTPError, ValueError) as exc:
        raise HTTPException(status_code=502, detail="Không kết nối được Sales Bot API") from exc
    if response.status_code >= 400 or not payload.get("success"):
        raise HTTPException(status_code=response.status_code, detail=payload.get("message") or "Sales Bot API báo lỗi")
    return payload


@router.get("")
async def list_orders(
    status: str = Query("today", pattern="^(today|open|all)$"),
    q: str = Query("", max_length=100),
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=5, le=50),
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    _auth(x_user_code, x_user_role, x_user_dept, x_user_token)
    return await _sales_get("/orders", {"status": status, "q": q, "page": page, "page_size": page_size})


@router.post("/analytics/sync")
async def sync_orders_analytics(
    pages: int = Query(80, ge=10, le=300),
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    _auth(x_user_code, x_user_role, x_user_dept, x_user_token)
    await _sync_orders_cache(max_pages=pages, force=True)
    return {"success": True, "sync": dict(_SYNC_STATE)}


@router.get("/analytics/monthly")
async def orders_monthly_report(
    month: str = Query("", max_length=7),
    months: int = Query(6, ge=3, le=12),
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    """Báo cáo doanh thu, số đơn, tỷ lệ xuất kho theo tháng + theo ngày + ngành hàng/thương hiệu."""
    _auth(x_user_code, x_user_role, x_user_dept, x_user_token)
    _ensure_analytics_table()
    existing = fetchone("SELECT COUNT(*) AS cnt FROM orders_analytics_cache") or {}
    if int(existing.get("cnt") or 0) == 0:
        await _sync_orders_cache(max_pages=160, force=True)
    elif (time.time() - _LAST_SYNC_AT) >= 180:
        asyncio.create_task(_sync_orders_cache(max_pages=2, force=True))

    monthly_rows = fetchall("""
        SELECT order_month AS month,
               COUNT(*) AS orders,
               COUNT(DISTINCT NULLIF(ma_kh, '')) AS customers,
               COALESCE(SUM(tong_tien_sau_thue), 0) AS revenue,
               COALESCE(SUM(tong_tien_truoc_thue), 0) AS revenue_pre_tax,
               COALESCE(SUM(CASE WHEN da_xuat THEN 1 ELSE 0 END), 0) AS exported_orders
        FROM orders_analytics_cache
        WHERE order_month <> ''
        GROUP BY order_month
        ORDER BY order_month DESC
        LIMIT :lim
    """, {"lim": months})

    monthly_rows.reverse()
    available_months = [r["month"] for r in monthly_rows]
    selected_month = month if month in available_months else (available_months[-1] if available_months else "")

    cur = next((r for r in monthly_rows if r["month"] == selected_month), None) or {}
    prev = None
    if selected_month in available_months:
        idx = available_months.index(selected_month)
        if idx > 0:
            prev = monthly_rows[idx - 1]

    def _pct_change(now_v, prev_v):
        if not prev_v:
            return None
        return round((float(now_v) - float(prev_v)) * 100.0 / float(prev_v), 1)

    cur_rev = float(cur.get("revenue") or 0)
    cur_orders = int(cur.get("orders") or 0)
    cur_cust = int(cur.get("customers") or 0)
    cur_exported = int(cur.get("exported_orders") or 0)

    # Khách hàng mới (lần đầu xuất hiện trong cache nằm trong tháng đang chọn)
    new_cust_row = fetchone("""
        SELECT COUNT(*) AS cnt FROM (
            SELECT ma_kh, MIN(order_month) AS first_month
            FROM orders_analytics_cache
            WHERE ma_kh <> ''
            GROUP BY ma_kh
        ) t WHERE first_month = :m
    """, {"m": selected_month}) if selected_month else {"cnt": 0}

    # Xu hướng theo ngày trong tháng đang chọn
    daily_rows = fetchall("""
        SELECT TO_CHAR(order_date, 'DD/MM') AS day,
               order_date::text AS iso_date,
               COUNT(*) AS orders,
               COALESCE(SUM(tong_tien_sau_thue), 0) AS revenue
        FROM orders_analytics_cache
        WHERE order_month = :m AND order_date IS NOT NULL
        GROUP BY order_date
        ORDER BY order_date ASC
    """, {"m": selected_month}) if selected_month else []

    # Top 8 khách hàng của tháng đang chọn
    top_customers = fetchall("""
        SELECT ma_kh,
               MAX(ten_kh) AS ten_kh,
               COUNT(*) AS orders,
               COALESCE(SUM(tong_tien_sau_thue), 0) AS revenue,
               COALESCE(SUM(CASE WHEN da_xuat THEN 1 ELSE 0 END), 0) AS exported_orders
        FROM orders_analytics_cache
        WHERE order_month = :m AND ma_kh <> ''
        GROUP BY ma_kh
        ORDER BY revenue DESC
        LIMIT 8
    """, {"m": selected_month}) if selected_month else []

    # Cơ cấu ngành hàng & thương hiệu (30 ngày gần nhất từ Sales API)
    categories, brands = [], []
    try:
        cat_res, brand_res = await asyncio.gather(
            _sales_get("/products/sales", {"days": 30, "group": "category", "sort": "revenue", "limit": 8}),
            _sales_get("/products/sales", {"days": 30, "group": "brand", "sort": "revenue", "limit": 8}),
            return_exceptions=True,
        )
        if isinstance(cat_res, dict):
            categories = [
                {
                    "name": r.get("category") or r.get("category_code") or "Khác",
                    "revenue": float(r.get("revenue") or 0),
                    "qty": float(r.get("qty") or 0),
                    "orders": int(r.get("orders") or 0),
                }
                for r in (cat_res.get("rows") or [])
            ]
        if isinstance(brand_res, dict):
            brands = [
                {
                    "name": r.get("brand") or r.get("brand_code") or "Khác",
                    "revenue": float(r.get("revenue") or 0),
                    "qty": float(r.get("qty") or 0),
                    "orders": int(r.get("orders") or 0),
                }
                for r in (brand_res.get("rows") or [])
            ]
    except Exception:
        pass

    meta_row = fetchone("""
        SELECT COUNT(*) AS total_cached,
               MIN(order_date)::text AS min_date,
               MAX(order_date)::text AS max_date
        FROM orders_analytics_cache
    """) or {}

    # Dự báo doanh thu cuối tháng (Run-rate nếu đang xem tháng hiện tại)
    now_vn = _datetime.now(_ZoneInfo("Asia/Ho_Chi_Minh")).date()
    cur_ym = now_vn.strftime("%Y-%m")
    projected_revenue = cur_rev
    if selected_month == cur_ym and now_vn.day > 0:
        days_in_month = calendar.monthrange(now_vn.year, now_vn.month)[1]
        projected_revenue = round(cur_rev * days_in_month / now_vn.day)

    # Khách có nguy cơ rời bỏ (>30 ngày chưa phát sinh đơn) & lịch chăm sóc đang mở
    risk_row = fetchone("""
        SELECT COUNT(*) AS cnt FROM (
            SELECT ma_kh, MAX(order_date) AS last_d
            FROM orders_analytics_cache
            WHERE ma_kh <> '' AND order_date IS NOT NULL
            GROUP BY ma_kh
        ) t WHERE last_d < CURRENT_DATE - INTERVAL '30 days'
    """) or {}
    pending_fu_row = fetchone("""
        SELECT
            (SELECT COUNT(*) FROM crm_customers_meta WHERE next_followup_date IS NOT NULL)
            + (SELECT COUNT(*) FROM crm_customer_activities WHERE activity_type = 'task' AND is_done = FALSE)
            AS cnt
    """) or {}
    new_cust_cnt = int((new_cust_row or {}).get("cnt") or 0)
    returning_cust_cnt = max(0, cur_cust - new_cust_cnt)

    return {
        "success": True,
        "selected_month": selected_month,
        "kpis": {
            "revenue": cur_rev,
            "revenue_pre_tax": float(cur.get("revenue_pre_tax") or 0),
            "revenue_mom_pct": _pct_change(cur_rev, prev.get("revenue") if prev else 0),
            "projected_revenue": projected_revenue,
            "orders": cur_orders,
            "orders_mom_pct": _pct_change(cur_orders, prev.get("orders") if prev else 0),
            "exported_orders": cur_exported,
            "pending_orders": max(0, cur_orders - cur_exported),
            "customers": cur_cust,
            "new_customers": new_cust_cnt,
            "returning_customers": returning_cust_cnt,
            "aov": round(cur_rev / cur_orders) if cur_orders else 0,
            "fulfillment_pct": round(cur_exported * 100.0 / cur_orders, 1) if cur_orders else 0,
            "at_risk_customers": int(risk_row.get("cnt") or 0),
            "pending_followups": int(pending_fu_row.get("cnt") or 0),
        },
        "monthly": [
            {
                "month": r["month"],
                "orders": int(r["orders"] or 0),
                "customers": int(r["customers"] or 0),
                "revenue": float(r["revenue"] or 0),
                "exported_orders": int(r["exported_orders"] or 0),
            }
            for r in monthly_rows
        ],
        "daily": [
            {
                "day": r["day"],
                "iso_date": r["iso_date"],
                "orders": int(r["orders"] or 0),
                "revenue": float(r["revenue"] or 0),
            }
            for r in daily_rows
        ],
        "top_customers": [
            {
                "ma_kh": r["ma_kh"],
                "ten_kh": r["ten_kh"],
                "orders": int(r["orders"] or 0),
                "revenue": float(r["revenue"] or 0),
                "exported_orders": int(r["exported_orders"] or 0),
                "share_pct": round(float(r["revenue"] or 0) * 100.0 / cur_rev, 1) if cur_rev else 0,
            }
            for r in top_customers
        ],
        "categories": categories,
        "brands": brands,
        "coverage": {
            "total_cached": int(meta_row.get("total_cached") or 0),
            "min_date": meta_row.get("min_date") or "",
            "max_date": meta_row.get("max_date") or "",
            "syncing": _SYNC_STATE["running"],
            "last_sync_at": _SYNC_STATE["last_sync_at"],
        },
    }


@router.get("/analytics/customers")
async def orders_customers_analytics(
    month: str = Query("all", max_length=10),
    q: str = Query("", max_length=100),
    sort: str = Query("revenue", pattern="^(revenue|orders|latest|risk)$"),
    segment: str = Query("all", pattern="^(all|vip|loyal|potential|at_risk|hibernating|followup|reorder_overdue)$"),
    mine_only: bool = Query(False),
    limit: int = Query(150, ge=10, le=300),
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    """Phân tích & xếp hạng khách hàng chuẩn CRM (RFM, Smart Reorder, Churn-risk, Lifecycle, Data Scope)."""
    identity = _auth(x_user_code, x_user_role, x_user_dept, x_user_token)
    _ensure_analytics_table()
    existing = fetchone("SELECT COUNT(*) AS cnt FROM orders_analytics_cache") or {}
    if int(existing.get("cnt") or 0) == 0:
        await _sync_orders_cache(max_pages=160, force=True)

    where = ["o.ma_kh <> ''"]
    params = {}
    if month and month != "all":
        where.append("o.order_month = :m")
        params["m"] = month
    if q.strip():
        where.append("(LOWER(o.ten_kh) LIKE :q OR LOWER(o.ma_kh) LIKE :q OR LOWER(COALESCE(m.owner_name, '')) LIKE :q OR LOWER(COALESCE(m.tags_json, '')) LIKE :q)")
        params["q"] = f"%{q.strip().lower()}%"
    if mine_only:
        uc = (identity.get("user_code") or "").lower()
        un = (identity.get("full_name") or "").lower()
        where.append("(LOWER(COALESCE(m.owner_code, '')) = :uc OR (:un <> '' AND LOWER(COALESCE(m.owner_name, '')) LIKE :un_like))")
        params["uc"] = uc
        params["un"] = un
        params["un_like"] = f"%{un}%"

    where_sql = " AND ".join(where)
    rows = fetchall(f"""
        SELECT o.ma_kh,
               MAX(o.ten_kh) AS ten_kh,
               COUNT(*) AS orders,
               COALESCE(SUM(o.tong_tien_sau_thue), 0) AS revenue,
               COALESCE(SUM(CASE WHEN o.da_xuat THEN 1 ELSE 0 END), 0) AS exported_orders,
               MAX(o.order_date)::text AS last_order_date,
               MIN(o.order_date)::text AS first_order_date,
               COALESCE(MAX(m.lifecycle_stage), '') AS lifecycle_stage,
               COALESCE(MAX(m.owner_name), '') AS owner_name,
               COALESCE(MAX(m.phone), '') AS phone,
               COALESCE(MAX(m.email), '') AS email,
               COALESCE(MAX(m.tags_json), '[]') AS tags_json,
               MAX(m.next_followup_date)::text AS next_followup_date,
               COALESCE(MAX(m.next_followup_note), '') AS next_followup_note
        FROM orders_analytics_cache o
        LEFT JOIN crm_customers_meta m ON m.ma_kh = o.ma_kh
        WHERE {where_sql}
        GROUP BY o.ma_kh
    """, params)

    # Đếm số việc đang mở theo từng KH + Smart Reorder map
    task_rows = fetchall("""
        SELECT ma_kh, COUNT(*) AS cnt
        FROM crm_customer_activities
        WHERE activity_type = 'task' AND is_done = FALSE
        GROUP BY ma_kh
    """)
    open_tasks_map = {r["ma_kh"]: int(r["cnt"] or 0) for r in task_rows}
    reorder_map = compute_smart_reorder_map()

    total_rev = sum(float(r["revenue"] or 0) for r in rows)
    total_orders = sum(int(r["orders"] or 0) for r in rows)
    total_cust = len(rows)
    repeat_cnt = sum(1 for r in rows if int(r["orders"] or 0) >= 2)

    # Ngưỡng doanh thu VIP = top 20%
    revs_sorted = sorted((float(r["revenue"] or 0) for r in rows if float(r["revenue"] or 0) > 0), reverse=True)
    vip_rev_cut = revs_sorted[max(0, int(len(revs_sorted) * 0.2) - 1)] if revs_sorted else 0.0

    segment_counts = {"all": total_cust, "vip": 0, "loyal": 0, "potential": 0, "at_risk": 0, "hibernating": 0, "followup": 0, "reorder_overdue": 0}
    enriched = []
    for r in rows:
        rev = float(r["revenue"] or 0)
        ords = int(r["orders"] or 0)
        exp = int(r["exported_orders"] or 0)
        days_since = _days_since(r["last_order_date"])
        seg_key, seg_label = _rfm_segment(days_since, ords, rev, vip_rev_cut)
        segment_counts[seg_key] = segment_counts.get(seg_key, 0) + 1
        has_followup = bool(r["next_followup_date"]) or open_tasks_map.get(r["ma_kh"], 0) > 0
        if has_followup:
            segment_counts["followup"] += 1
        ro = reorder_map.get(r["ma_kh"]) or {}
        if ro.get("reorder_status") == "overdue":
            segment_counts["reorder_overdue"] += 1

        tier = "VIP" if seg_key == "vip" else ("Thân thiết" if seg_key == "loyal" else "Phổ thông")
        enriched.append({
            "ma_kh": r["ma_kh"],
            "ten_kh": r["ten_kh"],
            "orders": ords,
            "revenue": rev,
            "aov": round(rev / ords) if ords else 0,
            "fulfillment_pct": round(exp * 100.0 / ords, 1) if ords else 0,
            "share_pct": round(rev * 100.0 / total_rev, 1) if total_rev else 0,
            "last_order_date": r["last_order_date"] or "",
            "first_order_date": r["first_order_date"] or "",
            "days_since_last": days_since,
            "tier": tier,
            "rfm_segment": seg_key,
            "rfm_label": seg_label,
            "lifecycle_stage": r["lifecycle_stage"] or ("vip" if seg_key == "vip" else ("at_risk" if seg_key in ("at_risk", "hibernating") else "active")),
            "owner_name": r["owner_name"] or "",
            "phone": r["phone"] or "",
            "email": r["email"] or "",
            "tags": _parse_tags(r["tags_json"]),
            "next_followup_date": r["next_followup_date"] or "",
            "next_followup_note": r["next_followup_note"] or "",
            "open_tasks": open_tasks_map.get(r["ma_kh"], 0),
            "avg_cycle_days": ro.get("avg_cycle_days"),
            "expected_next_date": ro.get("expected_next_date") or "",
            "overdue_cycle_days": ro.get("overdue_cycle_days") or 0,
            "reorder_status": ro.get("reorder_status") or "single",
        })

    if segment != "all":
        if segment == "followup":
            enriched = [c for c in enriched if c["next_followup_date"] or c["open_tasks"] > 0]
        elif segment == "reorder_overdue":
            enriched = [c for c in enriched if c["reorder_status"] == "overdue"]
        else:
            enriched = [c for c in enriched if c["rfm_segment"] == segment]

    if sort == "orders":
        enriched.sort(key=lambda c: (c["orders"], c["revenue"]), reverse=True)
    elif sort == "latest":
        enriched.sort(key=lambda c: (c["last_order_date"] or "", c["revenue"]), reverse=True)
    elif sort == "risk":
        enriched.sort(key=lambda c: (1 if (c["days_since_last"] or 0) > 30 else 0, c["revenue"], c["days_since_last"] or 0), reverse=True)
    else:
        enriched.sort(key=lambda c: c["revenue"], reverse=True)

    months_rows = fetchall(
        "SELECT DISTINCT order_month AS m FROM orders_analytics_cache WHERE order_month <> '' ORDER BY m DESC LIMIT 12"
    )
    return {
        "success": True,
        "summary": {
            "total_customers": total_cust,
            "total_orders": total_orders,
            "total_revenue": total_rev,
            "avg_revenue_per_customer": round(total_rev / total_cust) if total_cust else 0,
            "repeat_rate_pct": round(repeat_cnt * 100.0 / total_cust, 1) if total_cust else 0,
            "at_risk_count": segment_counts["at_risk"] + segment_counts["hibernating"],
            "followup_count": segment_counts["followup"],
        },
        "segment_counts": segment_counts,
        "months": [r["m"] for r in months_rows],
        "customers": enriched[:limit],
    }


@router.get("/analytics/customers/{ma_kh}")
async def orders_customer_profile(
    ma_kh: str,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    """Hồ sơ chi tiết 360° của 1 khách hàng: KPI, RFM, CRM metadata, lịch sử chăm sóc và đơn hàng."""
    _auth(x_user_code, x_user_role, x_user_dept, x_user_token)
    _ensure_analytics_table()
    summary = fetchone("""
        SELECT ma_kh,
               MAX(ten_kh) AS ten_kh,
               COUNT(*) AS orders,
               COALESCE(SUM(tong_tien_sau_thue), 0) AS revenue,
               COALESCE(SUM(CASE WHEN da_xuat THEN 1 ELSE 0 END), 0) AS exported_orders,
               MAX(order_date)::text AS last_order_date,
               MIN(order_date)::text AS first_order_date
        FROM orders_analytics_cache
        WHERE ma_kh = :kh
        GROUP BY ma_kh
    """, {"kh": ma_kh})
    if not summary:
        raise HTTPException(status_code=404, detail="Không tìm thấy dữ liệu khách hàng")

    by_month = fetchall("""
        SELECT order_month AS month,
               COUNT(*) AS orders,
               COALESCE(SUM(tong_tien_sau_thue), 0) AS revenue
        FROM orders_analytics_cache
        WHERE ma_kh = :kh AND order_month <> ''
        GROUP BY order_month
        ORDER BY order_month ASC
        LIMIT 12
    """, {"kh": ma_kh})

    recent_orders = fetchall("""
        SELECT so_ct, ngay_ct, gio_tao, status, status_text, da_xuat,
               tong_tien_truoc_thue, tong_thue, tong_tien_sau_thue
        FROM orders_analytics_cache
        WHERE ma_kh = :kh
        ORDER BY order_date DESC NULLS LAST, so_ct DESC
        LIMIT 50
    """, {"kh": ma_kh})

    crm_row = fetchone("""
        SELECT lifecycle_stage, owner_code, owner_name, phone, email, address,
               tags_json, next_followup_date::text AS next_followup_date,
               next_followup_note, updated_by, updated_at::text AS updated_at
        FROM crm_customers_meta
        WHERE ma_kh = :kh
    """, {"kh": ma_kh}) or {}

    activities = fetchall("""
        SELECT id, ma_kh, activity_type, content, outcome,
               due_date::text AS due_date, is_done,
               created_by_code, created_by_name,
               TO_CHAR(created_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'DD/MM/YYYY HH24:MI') AS created_at_fmt
        FROM crm_customer_activities
        WHERE ma_kh = :kh
        ORDER BY created_at DESC
        LIMIT 50
    """, {"kh": ma_kh})

    rev = float(summary["revenue"] or 0)
    ords = int(summary["orders"] or 0)
    days_since = _days_since(summary["last_order_date"])
    seg_key, seg_label = _rfm_segment(days_since, ords, rev, 0.0)
    ro = compute_smart_reorder_map(ma_kh).get(ma_kh) or {}
    audit_logs = fetchall("""
        SELECT id, action, summary, actor_name,
               TO_CHAR(created_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'DD/MM/YYYY HH24:MI') AS created_at_fmt
        FROM crm_audit_logs
        WHERE entity_id = :kh
        ORDER BY created_at DESC
        LIMIT 15
    """, {"kh": ma_kh})
    return {
        "success": True,
        "customer": {
            "ma_kh": summary["ma_kh"],
            "ten_kh": summary["ten_kh"],
            "orders": ords,
            "revenue": rev,
            "aov": round(rev / ords) if ords else 0,
            "fulfillment_pct": round(int(summary["exported_orders"] or 0) * 100.0 / ords, 1) if ords else 0,
            "first_order_date": summary["first_order_date"] or "",
            "last_order_date": summary["last_order_date"] or "",
            "days_since_last": days_since,
            "rfm_segment": seg_key,
            "rfm_label": seg_label,
            "avg_cycle_days": ro.get("avg_cycle_days"),
            "expected_next_date": ro.get("expected_next_date") or "",
            "overdue_cycle_days": ro.get("overdue_cycle_days") or 0,
            "reorder_status": ro.get("reorder_status") or "single",
        },
        "crm": {
            "lifecycle_stage": crm_row.get("lifecycle_stage") or ("vip" if seg_key == "vip" else ("at_risk" if seg_key in ("at_risk", "hibernating") else "active")),
            "owner_code": crm_row.get("owner_code") or "",
            "owner_name": crm_row.get("owner_name") or "",
            "phone": crm_row.get("phone") or "",
            "email": crm_row.get("email") or "",
            "address": crm_row.get("address") or "",
            "tags": _parse_tags(crm_row.get("tags_json")),
            "next_followup_date": crm_row.get("next_followup_date") or "",
            "next_followup_note": crm_row.get("next_followup_note") or "",
            "updated_by": crm_row.get("updated_by") or "",
        },
        "activities": activities,
        "audit_logs": audit_logs,
        "by_month": [
            {"month": r["month"], "orders": int(r["orders"] or 0), "revenue": float(r["revenue"] or 0)}
            for r in by_month
        ],
        "orders": recent_orders,
    }


@router.put("/crm/customers/{ma_kh}")
async def update_crm_customer_meta(
    ma_kh: str,
    payload: CrmCustomerMetaUpdate,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    """Cập nhật thông tin CRM của khách hàng (giai đoạn, phụ trách, tags, lịch hẹn chăm sóc)."""
    identity = _auth(x_user_code, x_user_role, x_user_dept, x_user_token)
    _ensure_analytics_table()
    clean_tags = [t.strip()[:32] for t in (payload.tags or []) if t and t.strip()][:12]
    fu_date = payload.next_followup_date.strip() if payload.next_followup_date else None
    if fu_date:
        try:
            _date.fromisoformat(fu_date[:10])
            fu_date = fu_date[:10]
        except ValueError:
            raise HTTPException(status_code=400, detail="Ngày hẹn chăm sóc không hợp lệ (YYYY-MM-DD)")

    updated_by = identity.get("full_name") or identity.get("user_code") or ""
    execute("""
        INSERT INTO crm_customers_meta (
            ma_kh, lifecycle_stage, owner_code, owner_name, phone, email, address,
            tags_json, next_followup_date, next_followup_note, updated_by, updated_at
        ) VALUES (
            :ma_kh, :stage, :owner_code, :owner_name, :phone, :email, :address,
            :tags_json, :fu_date, :fu_note, :updated_by, NOW()
        )
        ON CONFLICT (ma_kh) DO UPDATE SET
            lifecycle_stage = EXCLUDED.lifecycle_stage,
            owner_code = EXCLUDED.owner_code,
            owner_name = EXCLUDED.owner_name,
            phone = EXCLUDED.phone,
            email = EXCLUDED.email,
            address = EXCLUDED.address,
            tags_json = EXCLUDED.tags_json,
            next_followup_date = EXCLUDED.next_followup_date,
            next_followup_note = EXCLUDED.next_followup_note,
            updated_by = EXCLUDED.updated_by,
            updated_at = NOW()
    """, {
        "ma_kh": ma_kh,
        "stage": payload.lifecycle_stage.strip() or "active",
        "owner_code": payload.owner_code.strip(),
        "owner_name": payload.owner_name.strip(),
        "phone": payload.phone.strip(),
        "email": payload.email.strip(),
        "address": payload.address.strip(),
        "tags_json": json.dumps(clean_tags, ensure_ascii=False),
        "fu_date": fu_date,
        "fu_note": payload.next_followup_note.strip(),
        "updated_by": updated_by,
    })
    log_crm_audit("customer", ma_kh, "update_profile", f"Cập nhật hồ sơ CRM (giai đoạn: {payload.lifecycle_stage}, phụ trách: {payload.owner_name or '—'})", identity)
    return {"success": True, "ma_kh": ma_kh, "tags": clean_tags}


@router.post("/crm/customers/{ma_kh}/activities")
async def create_crm_activity(
    ma_kh: str,
    payload: CrmActivityCreate,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    """Thêm nhật ký tương tác / nhắc việc CRM cho khách hàng."""
    identity = _auth(x_user_code, x_user_role, x_user_dept, x_user_token)
    _ensure_analytics_table()
    due_d = payload.due_date.strip()[:10] if payload.due_date else None
    if due_d:
        try:
            _date.fromisoformat(due_d)
        except ValueError:
            raise HTTPException(status_code=400, detail="Ngày hạn không hợp lệ")
    row = fetchone_commit("""
        INSERT INTO crm_customer_activities (
            ma_kh, activity_type, content, outcome, due_date, is_done,
            created_by_code, created_by_name
        ) VALUES (
            :ma_kh, :atype, :content, :outcome, :due_date, FALSE,
            :u_code, :u_name
        )
        RETURNING id, ma_kh, activity_type, content, outcome,
                  due_date::text AS due_date, is_done,
                  created_by_code, created_by_name,
                  TO_CHAR(created_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'DD/MM/YYYY HH24:MI') AS created_at_fmt
    """, {
        "ma_kh": ma_kh,
        "atype": payload.activity_type,
        "content": payload.content.strip(),
        "outcome": payload.outcome.strip(),
        "due_date": due_d,
        "u_code": identity.get("user_code") or "",
        "u_name": identity.get("full_name") or identity.get("user_code") or "",
    })
    return {"success": True, "activity": row}


@router.patch("/crm/activities/{activity_id}")
async def toggle_crm_activity(
    activity_id: int,
    payload: CrmActivityToggle,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    _auth(x_user_code, x_user_role, x_user_dept, x_user_token)
    _ensure_analytics_table()
    row = fetchone_commit(
        "UPDATE crm_customer_activities SET is_done = :done WHERE id = :id RETURNING id, is_done",
        {"done": payload.is_done, "id": activity_id},
    )
    if not row:
        raise HTTPException(status_code=404, detail="Không tìm thấy hoạt động CRM")
    return {"success": True, "activity": row}


@router.delete("/crm/activities/{activity_id}")
async def delete_crm_activity(
    activity_id: int,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    identity = _auth(x_user_code, x_user_role, x_user_dept, x_user_token)
    _ensure_analytics_table()
    existing = fetchone("SELECT id, created_by_code FROM crm_customer_activities WHERE id = :id", {"id": activity_id})
    if not existing:
        raise HTTPException(status_code=404, detail="Không tìm thấy hoạt động CRM")
    if identity.get("user_role") != "admin" and existing.get("created_by_code") != identity.get("user_code"):
        raise HTTPException(status_code=403, detail="Chỉ người tạo hoặc admin mới được xóa nhật ký này")
    execute("DELETE FROM crm_customer_activities WHERE id = :id", {"id": activity_id})
    return {"success": True}


@router.get("/crm/tasks")
async def list_crm_tasks(
    status: str = Query("open", pattern="^(open|overdue|done|all)$"),
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    """Trung tâm lịch chăm sóc & nhắc việc CRM (tổng hợp cả lịch hẹn KH và task)."""
    _auth(x_user_code, x_user_role, x_user_dept, x_user_token)
    _ensure_analytics_table()
    today_iso = _datetime.now(_ZoneInfo("Asia/Ho_Chi_Minh")).date().isoformat()

    # 1. Các task trong crm_customer_activities
    where = ["a.activity_type = 'task'"]
    if status == "open":
        where.append("a.is_done = FALSE")
    elif status == "overdue":
        where.append("a.is_done = FALSE AND a.due_date IS NOT NULL AND a.due_date < CURRENT_DATE")
    elif status == "done":
        where.append("a.is_done = TRUE")

    tasks = fetchall(f"""
        SELECT a.id, a.ma_kh,
               COALESCE((SELECT MAX(ten_kh) FROM orders_analytics_cache o WHERE o.ma_kh = a.ma_kh), a.ma_kh) AS ten_kh,
               a.activity_type, a.content, a.outcome,
               a.due_date::text AS due_date, a.is_done,
               a.created_by_name,
               TO_CHAR(a.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'DD/MM/YYYY HH24:MI') AS created_at_fmt
        FROM crm_customer_activities a
        WHERE {' AND '.join(where)}
        ORDER BY a.is_done ASC, a.due_date ASC NULLS LAST, a.created_at DESC
        LIMIT 120
    """)

    # 2. Lịch hẹn chăm sóc trên hồ sơ khách hàng (crm_customers_meta)
    followups = []
    if status in ("open", "overdue", "all"):
        fu_cond = "m.next_followup_date IS NOT NULL"
        if status == "overdue":
            fu_cond += " AND m.next_followup_date < CURRENT_DATE"
        followups = fetchall(f"""
            SELECT m.ma_kh,
                   COALESCE((SELECT MAX(ten_kh) FROM orders_analytics_cache o WHERE o.ma_kh = m.ma_kh), m.ma_kh) AS ten_kh,
                   m.lifecycle_stage, m.owner_name, m.phone,
                   m.next_followup_date::text AS next_followup_date,
                   m.next_followup_note
            FROM crm_customers_meta m
            WHERE {fu_cond}
            ORDER BY m.next_followup_date ASC
            LIMIT 100
        """)

    overdue_tasks = sum(1 for t in tasks if not t["is_done"] and t["due_date"] and t["due_date"] < today_iso)
    overdue_fu = sum(1 for f in followups if f["next_followup_date"] and f["next_followup_date"] < today_iso)
    return {
        "success": True,
        "today": today_iso,
        "summary": {
            "tasks_count": len(tasks),
            "followups_count": len(followups),
            "overdue_count": overdue_tasks + overdue_fu,
        },
        "tasks": tasks,
        "followups": followups,
    }


@router.get("/analytics/export.csv")
async def export_orders_analytics_csv(
    kind: str = Query("customers", pattern="^(customers|monthly)$"),
    month: str = Query("all", max_length=10),
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    _auth(x_user_code, x_user_role, x_user_dept, x_user_token)
    _ensure_analytics_table()
    buf = io.StringIO()
    buf.write("\ufeff")
    writer = csv.writer(buf)
    if kind == "monthly":
        writer.writerow(["Thang", "So don", "Khach hang", "Da xuat kho", "Doanh thu truoc thue", "Doanh thu sau thue"])
        rows = fetchall("""
            SELECT order_month, COUNT(*) AS orders, COUNT(DISTINCT NULLIF(ma_kh, '')) AS customers,
                   COALESCE(SUM(CASE WHEN da_xuat THEN 1 ELSE 0 END), 0) AS exported,
                   COALESCE(SUM(tong_tien_truoc_thue), 0) AS pre_tax,
                   COALESCE(SUM(tong_tien_sau_thue), 0) AS revenue
            FROM orders_analytics_cache WHERE order_month <> ''
            GROUP BY order_month ORDER BY order_month DESC LIMIT 12
        """)
        for r in rows:
            writer.writerow([r["order_month"], r["orders"], r["customers"], r["exported"], round(r["pre_tax"]), round(r["revenue"])])
        filename = "bao-cao-don-hang-theo-thang.csv"
    else:
        writer.writerow(["Ma KH", "Ten khach hang", "So don", "Da xuat kho", "Doanh thu sau thue", "Don gan nhat"])
        where = "ma_kh <> ''" + (" AND order_month = :m" if (month and month != "all") else "")
        rows = fetchall(f"""
            SELECT ma_kh, MAX(ten_kh) AS ten_kh, COUNT(*) AS orders,
                   COALESCE(SUM(CASE WHEN da_xuat THEN 1 ELSE 0 END), 0) AS exported,
                   COALESCE(SUM(tong_tien_sau_thue), 0) AS revenue,
                   MAX(order_date)::text AS last_date
            FROM orders_analytics_cache WHERE {where}
            GROUP BY ma_kh ORDER BY revenue DESC LIMIT 500
        """, {"m": month} if (month and month != "all") else {})
        for r in rows:
            writer.writerow([r["ma_kh"], r["ten_kh"], r["orders"], r["exported"], round(r["revenue"]), r["last_date"] or ""])
        filename = f"khach-hang-don-hang-{month or 'all'}.csv"

    return StreamingResponse(
        iter([buf.getvalue()]),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


router.include_router(crm_router)


@router.get("/{order_number}")
async def order_detail(
    order_number: str,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    _auth(x_user_code, x_user_role, x_user_dept, x_user_token)
    return await _sales_get(f"/orders/{order_number}")


# ─── Phiếu xuất kho TẠM (HTML 1 trang A4) ────────────────────────────────
# 2026-12-15: phục vụ trang phiếu bằng URL thật để mobile/APK mở bằng trình
# duyệt hệ thống rồi In / Lưu PDF được (blob URL + window.print() trong
# WebView không chạy). Chữ ký nằm cùng trang với phiếu — đơn ít hàng ra
# đúng 1 trang. Template giữ đồng bộ với frontend src/pages/exportSlip.js.
# Auth qua query (user_code/user_role/user_dept/token) như /events vì trang
# mở bằng trình duyệt không gắn được header phiên.
import html as _html
import re as _re
from datetime import datetime as _datetime
from zoneinfo import ZoneInfo as _ZoneInfo

from fastapi.responses import HTMLResponse as _HTMLResponse

_ONES = ["không", "một", "hai", "ba", "bốn", "năm", "sáu", "bảy", "tám", "chín"]


def _num(value):
    try:
        return float(str(value if value is not None else 0).replace(",", "")) or 0.0
    except (TypeError, ValueError):
        return 0.0


def _fmt(value):
    n = _num(value)
    text = f"{n:,.2f}"
    if "." in text:
        text = text.rstrip("0").rstrip(".")
    return text


def _read_triple(n, full):
    h, t, u = n // 100, (n % 100) // 10, n % 10
    parts = []
    if h or full:
        parts.append(f"{_ONES[h]} trăm")
    if t > 1:
        parts.append(f"{_ONES[t]} mươi")
        if u == 1:
            parts.append("mốt")
        elif u == 5:
            parts.append("lăm")
        elif u:
            parts.append(_ONES[u])
    elif t == 1:
        parts.append("mười")
        if u == 5:
            parts.append("lăm")
        elif u:
            parts.append(_ONES[u])
    elif u:
        if h or full:
            parts.append("lẻ")
        parts.append(_ONES[u])
    return " ".join(parts)


def _money_in_words(value):
    n = int(round(abs(_num(value))))
    if not n:
        return "Không đồng chẵn."
    scales = ["", "nghìn", "triệu", "tỷ", "nghìn tỷ", "triệu tỷ"]
    groups = []
    while n > 0:
        groups.append(n % 1000)
        n //= 1000
    parts = []
    for i in range(len(groups) - 1, -1, -1):
        if not groups[i]:
            continue
        parts.append(f"{_read_triple(groups[i], i < len(groups) - 1)} {scales[i]}".strip())
    text = " ".join(" ".join(parts).split())
    return f"{text[0].upper()}{text[1:]} đồng chẵn."


def _slip_date(order):
    raw = order.get("ngay_ct") or order.get("ngay_tao")
    dt = None
    if raw:
        try:
            dt = _datetime.fromisoformat(str(raw).replace("Z", "+00:00"))
        except ValueError:
            dt = None
    if dt is None:
        dt = _datetime.now(_ZoneInfo("Asia/Ho_Chi_Minh"))
    elif dt.tzinfo is not None:
        dt = dt.astimezone(_ZoneInfo("Asia/Ho_Chi_Minh"))
    return f"Ngày {dt.day} tháng {dt.month} năm {dt.year}"


def _extract_po(order):
    text = f"{order.get('dien_giai') or ''} {order.get('so_po') or ''}"
    m = _re.search(r"\b(?:SỐ\s*PO|PO|Mã phiếu)\s*:?\s*([A-Z]{2}\d{6,})", text, _re.I) \
        or _re.search(r"\b(OS\d{9,})\b", text)
    return m.group(1).upper() if m else ""


_PXK_STYLE = """
@page{size:A4 portrait;margin:14mm 15mm 16mm}
*{box-sizing:border-box}body{margin:0;color:#000;font-family:"Times New Roman",Times,serif;font-size:14.5px;line-height:1.35}
.company{font-size:14px}.title{text-align:center;margin:12px 0 10px}.title h1{font-size:22px;margin:0;letter-spacing:.02em}
.title .date{font-style:italic;font-weight:700}.title .no{font-size:16px}.temp{display:inline-block;margin-top:5px;padding:2px 12px;border:1.5px solid #0a5b35;color:#0a5b35;border-radius:999px;font:700 11px Arial,sans-serif;letter-spacing:.12em}
.head{display:grid;grid-template-columns:1fr 145px;gap:24px}.head p{margin:2px 0}
table{width:100%;border-collapse:collapse;margin-top:8px}th,td{border:1px solid #000;padding:5px 6px;vertical-align:top}
th{text-align:center}.c{text-align:center}.r{text-align:right}.total-label{font-weight:700}
tfoot td{padding:5px 6px}.words{margin-top:10px}.sign-wrap{break-inside:avoid}.sign-date{text-align:right;font-style:italic;margin:14px 18px 6px}
.sign{display:grid;grid-template-columns:repeat(4,1fr);text-align:center;min-height:78px}.sign b{display:block}.sign i{display:block}
.footer{position:fixed;bottom:0;left:0;right:0;display:flex;justify-content:space-between;font-size:9px;color:#555}
.toolbar{display:flex;gap:8px}.toolbar button{border:0;border-radius:10px;padding:11px 16px;background:#0a5b35;color:#fff;font:700 14px Arial,sans-serif;cursor:pointer}
.toolbar button.secondary{background:#fff;color:#17352b}
.note{margin-top:6px;font-style:italic}tr{break-inside:avoid}thead{display:table-header-group}
@media screen{
body{background:#e6ece8;padding:20px 16px 40px}
.toolbar{position:sticky;top:14px;z-index:5;width:min(210mm,100%);margin:0 auto 14px;justify-content:flex-end}
.toolbar button{box-shadow:0 8px 22px rgba(10,40,25,.20)}
.sheet{position:relative;width:min(210mm,100%);min-height:297mm;margin:0 auto;padding:14mm 15mm 18mm;background:#fff;border-radius:2px;box-shadow:0 18px 50px rgba(10,40,25,.18),0 2px 10px rgba(10,40,25,.10)}
.footer{position:absolute;left:15mm;right:15mm;bottom:9mm}
}
@media screen and (max-width:820px){
body{padding:10px 8px 24px}
.toolbar{top:8px;margin-bottom:10px}
.sheet{min-height:auto;padding:20px 14px 46px;font-size:12.5px}
.company{font-size:12px}.title{margin:14px 0 10px}.title h1{font-size:18px}.title .no{font-size:14px}
.head{grid-template-columns:1fr 84px;gap:12px}
table{table-layout:fixed}th{width:auto!important}th,td{padding:4px 3px;font-size:11px;overflow-wrap:anywhere}
.footer{left:14px;right:14px;bottom:12px}.sign{font-size:11px;min-height:64px}.sign-date{margin:14px 4px 6px}
}
@media print{
body{padding:0;background:#fff}.toolbar{display:none}
.sheet{width:auto;min-height:auto;margin:0;padding:0;box-shadow:none}
.footer{position:fixed;bottom:0;left:0;right:0}
}
"""


def _build_pxk_html(data):
    order = (data or {}).get("phieu_to2") or {}
    items = (data or {}).get("chi_tiet") or []
    esc = lambda v: _html.escape(str(v if v is not None else ""), quote=True)
    pre_tax = _num(order.get("tong_tien_truoc_thue") if order.get("tong_tien_truoc_thue") is not None else order.get("tong_tien"))
    tax = _num(order.get("tong_thue"))
    total = _num(order.get("tong_tien_sau_thue")) or pre_tax + tax
    rates = sorted({r for r in (_num(it.get("thue_suat")) for it in items) if r > 0})
    rate_text = " / ".join(f"{_fmt(r)} %" for r in rates) if rates else "0 %"
    po = _extract_po(order)
    address = order.get("dia_chi") or (order.get("dia_chi_gh") if len(str(order.get("dia_chi_gh") or "")) > 10 else "")
    salesperson = order.get("ten_nv_ban_hang") or order.get("nhan_vien_ban_hang") or order.get("ten_nvbh") or ""
    rows = []
    for i, it in enumerate(items):
        qty = _num(it.get("so_luong"))
        amount = _num(it.get("tien_truoc_thue") if it.get("tien_truoc_thue") is not None else it.get("thanh_tien"))
        unit_price = _num(it.get("don_gia")) or (amount / qty if qty else 0)
        rows.append(
            f'<tr><td class="c">{i + 1}</td><td>{esc(it.get("ma_vt"))}</td><td>{esc(it.get("ten_vt"))}</td>'
            f'<td class="c">{esc(it.get("dvt"))}</td><td class="r">{_fmt(qty)}</td>'
            f'<td class="r">{_fmt(unit_price)}</td><td class="r">{_fmt(amount)}</td></tr>'
        )
    po_row = f"<tr><td></td><td></td><td>SỐ PO: {esc(po)}</td><td></td><td></td><td></td><td></td></tr>" if po else ""
    company = (
        '<div class="company">CÔNG TY TNHH CÁNH ĐỒNG VÀNG<br>'
        "7 Đường số 5, Phường An Khánh, Thành phố Hồ Chí Minh,<br>"
        "Việt Nam<br>Mã số thuế: 0302106549</div>"
    )
    return f"""<!doctype html><html lang="vi"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Phiếu xuất kho tạm {esc(order.get("so_ct"))}</title>
<style>{_PXK_STYLE}</style></head><body>
<div class="toolbar"><button class="secondary" onclick="window.close()">Đóng</button><button onclick="window.print()">In / Lưu PDF</button></div>
<main class="sheet">
{company}
<div class="title"><h1>PHIẾU XUẤT KHO BÁN HÀNG</h1><div class="date">{_slip_date(order)}</div><div class="no">Số: <b>{esc(order.get("so_ct"))}</b></div><span class="temp">PHIẾU TẠM · GOLDENFARM ICT</span></div>
<div class="head"><div>
<p>Người mua:</p><p>Tên khách hàng: {esc(order.get("ten_kh"))}</p>
<p>Địa chỉ: {esc(address)}</p><p>Điện thoại: {esc(order.get("dien_thoai"))}</p>
<p>Mã số thuế: {esc(order.get("ma_so_thue"))}</p>
<p>Diễn giải: Bán hàng {esc(order.get("ten_kh"))}</p>
<p>Nhân viên bán hàng: {esc(salesperson)}</p></div>
<div><p>Nợ: 131</p><p>Có: 5112</p><p>Loại tiền: VND</p></div></div>
<table><thead><tr><th style="width:38px">STT</th><th style="width:92px">Mã hàng</th><th>Tên hàng</th><th style="width:62px">Đơn vị</th><th style="width:78px">Số lượng</th><th style="width:92px">Đơn giá</th><th style="width:112px">Thành tiền</th></tr></thead>
<tbody>{''.join(rows)}{po_row}</tbody>
<tfoot>
<tr><td colspan="6" class="total-label">Cộng</td><td class="r"><b>{_fmt(pre_tax)}</b></td></tr>
<tr><td colspan="6" class="c">Cộng tiền hàng</td><td class="r"><b>{_fmt(pre_tax)}</b></td></tr>
<tr><td colspan="3">Thuế suất thuế GTGT: <b style="float:right">{rate_text}</b></td><td colspan="3" class="c">Tiền thuế GTGT:</td><td class="r"><b>{_fmt(tax)}</b></td></tr>
<tr><td colspan="6" class="c">Tổng tiền thanh toán</td><td class="r"><b>{_fmt(total)}</b></td></tr>
</tfoot></table>
<p class="words">Số tiền bằng chữ: <b><i>{esc(_money_in_words(total))}</i></b></p>
<p>Số chứng từ gốc kèm theo: ...</p>
<p class="note">Phiếu tạm tạo từ GoldenFarmICT để kinh doanh/kho xử lý trước; phiếu chính thức theo AMIS kế toán.</p>
<div class="sign-wrap"><div class="sign-date">Ngày ..... tháng ..... năm ........</div>
<div class="sign"><div><b>Người mua hàng</b><i>(Ký, họ tên)</i></div><div><b>Người Bán</b><i>(Ký, họ tên)</i></div><div><b>Thủ Kho</b><i>(Ký, họ tên)</i></div><div><b>Kế toán trưởng</b><i>(Ký, họ tên)</i></div></div></div>
<div class="footer"><span>GoldenFarmICT</span><span>{esc(order.get("so_ct"))}</span></div>
</main>
</body></html>"""


@router.get("/{order_number}/pxk-tam", response_class=_HTMLResponse)
async def order_pxk_tam(
    order_number: str,
    user_code: str = Query(""),
    user_role: str = Query(""),
    user_dept: str = Query(""),
    token: str = Query(""),
):
    _auth(user_code, user_role, user_dept, token)
    payload = await _sales_get(f"/orders/{order_number}")
    data = payload.get("order") or payload.get("data") or payload
    return _HTMLResponse(
        content=_build_pxk_html(data),
        headers={"Cache-Control": "no-store"},
    )
