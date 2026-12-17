"""
GoldenFarmICT Enterprise CRM Router (Steps 1-4):
- Step 1: Sales Pipeline (Kanban Deals) & Sales Quota Leaderboard
- Step 2: Smart Reorder Intelligence & CRM Automation Engine
- Step 3: Omnichannel Zalo/SMS Templates & Field Sales GPS Check-in
- Step 4: AI CRM Assistant (grounded via ai_llm), Data Scope & Audit Logs
"""
import asyncio
import logging
from datetime import date as _date, datetime as _datetime, timedelta as _timedelta
from typing import Optional
from zoneinfo import ZoneInfo as _ZoneInfo

from fastapi import APIRouter, Header, HTTPException, Query
from pydantic import BaseModel, Field

from app.core.auth import verify_session
from app.core.db import execute, fetchall, fetchone, fetchone_commit
from app.routers.auth import _get_effective_permissions

logger = logging.getLogger("orders_crm")
crm_router = APIRouter()

_CRM_ENT_READY = False

DEAL_STAGES = {
    "lead": ("Tiềm năng", 15),
    "qualified": ("Đã khảo sát", 35),
    "proposal": ("Đã báo giá", 55),
    "negotiation": ("Thương lượng", 75),
    "won": ("Chốt đơn", 100),
    "lost": ("Thất bại", 0),
}

DEFAULT_TEMPLATES = [
    (
        "reorder_gentle",
        "Nhắc tái đặt hàng định kỳ",
        "Chăm sóc",
        "Chào anh/chị {ten_kh}, đã {days_since_last} ngày kể từ đơn gần nhất tại Golden Farm. Không biết kho bên mình sắp cần bổ sung hàng chưa để em lên đơn và giữ giá tốt giúp mình ạ?",
        10,
    ),
    (
        "winback_30d",
        "Giữ chân khách >30 ngày chưa đặt",
        "Giữ chân",
        "Em chào anh/chị {ten_kh}, lâu rồi chưa thấy bên mình đặt hàng lại cùng Golden Farm ({days_since_last} ngày). Hiện bên em đang có chính sách hỗ trợ chiết khấu tháng này, em gửi bảng giá mới để anh/chị tham khảo nhé!",
        20,
    ),
    (
        "first_order_care",
        "Hỏi thăm sau đơn hàng đầu tiên",
        "Khách mới",
        "Em chào anh/chị {ten_kh}, cảm ơn mình đã tin tưởng đặt đơn đầu tiên tại Golden Farm. Không biết chất lượng hàng và tiến độ giao vừa rồi bên mình có hài lòng không ạ? Cần hỗ trợ gì anh/chị nhắn em ngay nhé!",
        30,
    ),
    (
        "quote_followup",
        "Theo dõi báo giá / thương lượng",
        "Bán hàng",
        "Em chào anh/chị {ten_kh}, em gửi lại thông tin báo giá các dòng sản phẩm Golden Farm vừa trao đổi. Anh/chị xem có cần điều chỉnh số lượng hoặc lịch giao hàng để em chốt phiếu xuất kho sớm giúp mình ạ.",
        40,
    ),
    (
        "shipping_confirm",
        "Xác nhận xuất kho & giao hàng",
        "Vận hành",
        "Em thông báo đơn hàng của {ten_kh} (Mã KH: {ma_kh}) đã được Golden Farm xuất kho và bàn giao vận chuyển. Anh/chị để ý điện thoại giúp em để nhận hàng thuận lợi nhé!",
        50,
    ),
]


def _auth_crm(code, role, dept, token):
    identity = verify_session(code, role, dept, token)
    if identity.get("user_role") == "admin":
        return identity
    permission = _get_effective_permissions(identity.get("user_code", "")).get("orders", {})
    if not permission.get("can_view"):
        raise HTTPException(status_code=403, detail="Bạn chưa được cấp quyền truy cập CRM đơn hàng")
    return identity


def ensure_enterprise_crm_tables():
    global _CRM_ENT_READY
    if _CRM_ENT_READY:
        return
    execute("""
        CREATE TABLE IF NOT EXISTS crm_deals (
            id SERIAL PRIMARY KEY,
            ma_kh TEXT NOT NULL DEFAULT '',
            ten_kh TEXT NOT NULL DEFAULT '',
            title TEXT NOT NULL,
            stage TEXT NOT NULL DEFAULT 'lead',
            expected_value DOUBLE PRECISION NOT NULL DEFAULT 0,
            probability INTEGER NOT NULL DEFAULT 20,
            expected_close_date DATE,
            owner_code TEXT NOT NULL DEFAULT '',
            owner_name TEXT NOT NULL DEFAULT '',
            lost_reason TEXT NOT NULL DEFAULT '',
            notes TEXT NOT NULL DEFAULT '',
            created_by_code TEXT NOT NULL DEFAULT '',
            created_by_name TEXT NOT NULL DEFAULT '',
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    """)
    execute("CREATE INDEX IF NOT EXISTS idx_crm_deals_stage ON crm_deals (stage, updated_at DESC)")
    execute("CREATE INDEX IF NOT EXISTS idx_crm_deals_kh ON crm_deals (ma_kh)")
    execute("""
        CREATE TABLE IF NOT EXISTS crm_sales_targets (
            id SERIAL PRIMARY KEY,
            target_month TEXT NOT NULL,
            owner_code TEXT NOT NULL DEFAULT '',
            owner_name TEXT NOT NULL,
            target_revenue DOUBLE PRECISION NOT NULL DEFAULT 0,
            target_orders INTEGER NOT NULL DEFAULT 0,
            updated_by TEXT NOT NULL DEFAULT '',
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            UNIQUE(target_month, owner_name)
        )
    """)
    execute("""
        CREATE TABLE IF NOT EXISTS crm_message_templates (
            id SERIAL PRIMARY KEY,
            code TEXT UNIQUE NOT NULL,
            title TEXT NOT NULL,
            category TEXT NOT NULL DEFAULT 'Chăm sóc',
            body TEXT NOT NULL,
            sort_order INTEGER NOT NULL DEFAULT 10
        )
    """)
    execute("""
        CREATE TABLE IF NOT EXISTS crm_audit_logs (
            id SERIAL PRIMARY KEY,
            entity_type TEXT NOT NULL,
            entity_id TEXT NOT NULL,
            action TEXT NOT NULL,
            summary TEXT NOT NULL,
            actor_code TEXT NOT NULL DEFAULT '',
            actor_name TEXT NOT NULL DEFAULT '',
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    """)
    execute("CREATE INDEX IF NOT EXISTS idx_crm_audit_entity ON crm_audit_logs (entity_type, entity_id, created_at DESC)")

    for code, title, category, body, sort_order in DEFAULT_TEMPLATES:
        execute("""
            INSERT INTO crm_message_templates (code, title, category, body, sort_order)
            VALUES (:code, :title, :category, :body, :sort_order)
            ON CONFLICT (code) DO NOTHING
        """, {"code": code, "title": title, "category": category, "body": body, "sort_order": sort_order})

    _CRM_ENT_READY = True


def log_crm_audit(entity_type: str, entity_id: str, action: str, summary: str, identity: dict):
    try:
        ensure_enterprise_crm_tables()
        execute("""
            INSERT INTO crm_audit_logs (entity_type, entity_id, action, summary, actor_code, actor_name)
            VALUES (:et, :eid, :act, :sum, :ac, :an)
        """, {
            "et": entity_type[:32],
            "eid": str(entity_id)[:64],
            "act": action[:48],
            "sum": summary[:500],
            "ac": (identity or {}).get("user_code") or "",
            "an": (identity or {}).get("full_name") or (identity or {}).get("user_code") or "",
        })
    except Exception as exc:
        logger.warning("crm_audit_log_failed err=%s", str(exc)[:120])


def compute_smart_reorder_map(ma_kh: Optional[str] = None) -> dict:
    """
    Bước 2: Tính chu kỳ đặt hàng trung bình thực tế của từng KH có >= 2 ngày đặt hàng.
    Trả về dict[ma_kh] = {avg_cycle_days, expected_next_date, overdue_cycle_days, reorder_status}.
    """
    where = "ma_kh <> '' AND order_date IS NOT NULL"
    params = {}
    if ma_kh:
        where += " AND ma_kh = :kh"
        params["kh"] = ma_kh

    rows = fetchall(f"""
        SELECT ma_kh,
               COUNT(DISTINCT order_date) AS active_days,
               MIN(order_date) AS min_d,
               MAX(order_date) AS max_d
        FROM orders_analytics_cache
        WHERE {where}
        GROUP BY ma_kh
    """, params)

    today = _datetime.now(_ZoneInfo("Asia/Ho_Chi_Minh")).date()
    result = {}
    for r in rows:
        days_cnt = int(r["active_days"] or 0)
        min_d = r["min_d"]
        max_d = r["max_d"]
        if not max_d:
            continue
        if isinstance(min_d, str):
            min_d = _date.fromisoformat(min_d[:10])
        if isinstance(max_d, str):
            max_d = _date.fromisoformat(max_d[:10])

        if days_cnt < 2 or not min_d or max_d <= min_d:
            result[r["ma_kh"]] = {
                "avg_cycle_days": None,
                "expected_next_date": "",
                "overdue_cycle_days": 0,
                "reorder_status": "single",
            }
            continue

        span_days = (max_d - min_d).days
        avg_cycle = max(3, round(span_days / (days_cnt - 1)))
        expected_next = max_d + _timedelta(days=avg_cycle)
        delta_overdue = (today - expected_next).days
        if delta_overdue > 0:
            status = "overdue"
        elif delta_overdue >= -3:
            status = "due_soon"
        else:
            status = "on_track"

        result[r["ma_kh"]] = {
            "avg_cycle_days": avg_cycle,
            "expected_next_date": expected_next.isoformat(),
            "overdue_cycle_days": max(0, delta_overdue),
            "reorder_status": status,
        }
    return result


# ─── Pydantic Models ────────────────────────────────────────────────────
class DealCreate(BaseModel):
    ma_kh: str = Field("", max_length=64)
    ten_kh: str = Field("", max_length=200)
    title: str = Field(..., min_length=2, max_length=200)
    stage: str = Field("lead", pattern="^(lead|qualified|proposal|negotiation|won|lost)$")
    expected_value: float = Field(0, ge=0)
    probability: Optional[int] = Field(None, ge=0, le=100)
    expected_close_date: Optional[str] = Field(None, max_length=16)
    owner_name: str = Field("", max_length=120)
    notes: str = Field("", max_length=1000)


class DealUpdate(BaseModel):
    title: Optional[str] = Field(None, min_length=2, max_length=200)
    stage: Optional[str] = Field(None, pattern="^(lead|qualified|proposal|negotiation|won|lost)$")
    expected_value: Optional[float] = Field(None, ge=0)
    probability: Optional[int] = Field(None, ge=0, le=100)
    expected_close_date: Optional[str] = Field(None, max_length=16)
    owner_name: Optional[str] = Field(None, max_length=120)
    lost_reason: Optional[str] = Field(None, max_length=255)
    notes: Optional[str] = Field(None, max_length=1000)


class SalesTargetUpsert(BaseModel):
    target_month: str = Field(..., pattern=r"^\d{4}-\d{2}$")
    owner_name: str = Field(..., min_length=2, max_length=120)
    owner_code: str = Field("", max_length=64)
    target_revenue: float = Field(0, ge=0)
    target_orders: int = Field(0, ge=0)


class FieldCheckinCreate(BaseModel):
    note: str = Field(..., min_length=2, max_length=1000)
    outcome: str = Field("Đã thăm viếng", max_length=120)
    lat: Optional[float] = None
    lng: Optional[float] = None
    location_label: str = Field("", max_length=200)


# ─── BƯỚC 1: Sales Pipeline (Deals) & Quota Leaderboard ─────────────────
@crm_router.get("/crm/deals")
async def list_crm_deals(
    stage: str = Query("all", pattern="^(all|lead|qualified|proposal|negotiation|won|lost)$"),
    q: str = Query("", max_length=100),
    mine_only: bool = Query(False),
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    identity = _auth_crm(x_user_code, x_user_role, x_user_dept, x_user_token)
    ensure_enterprise_crm_tables()

    where = ["1=1"]
    params = {}
    if stage != "all":
        where.append("stage = :stage")
        params["stage"] = stage
    if q.strip():
        where.append("(LOWER(title) LIKE :q OR LOWER(ten_kh) LIKE :q OR LOWER(ma_kh) LIKE :q OR LOWER(owner_name) LIKE :q)")
        params["q"] = f"%{q.strip().lower()}%"
    if mine_only:
        ucode = (identity.get("user_code") or "").lower()
        uname = (identity.get("full_name") or "").lower()
        where.append("(LOWER(owner_code) = :uc OR LOWER(created_by_code) = :uc OR (:un <> '' AND LOWER(owner_name) LIKE :un_like))")
        params["uc"] = ucode
        params["un"] = uname
        params["un_like"] = f"%{uname}%"

    rows = fetchall(f"""
        SELECT id, ma_kh, ten_kh, title, stage, expected_value, probability,
               expected_close_date::text AS expected_close_date,
               owner_code, owner_name, lost_reason, notes,
               created_by_code, created_by_name,
               TO_CHAR(updated_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'DD/MM/YYYY HH24:MI') AS updated_at_fmt
        FROM crm_deals
        WHERE {' AND '.join(where)}
        ORDER BY updated_at DESC, id DESC
        LIMIT 200
    """, params)

    stage_counts = {k: 0 for k in DEAL_STAGES}
    open_val = 0.0
    weighted_val = 0.0
    won_val = 0.0
    won_cnt = 0
    closed_cnt = 0
    for r in rows:
        st = r["stage"]
        val = float(r["expected_value"] or 0)
        prob = int(r["probability"] or 0)
        stage_counts[st] = stage_counts.get(st, 0) + 1
        if st == "won":
            won_val += val
            won_cnt += 1
            closed_cnt += 1
        elif st == "lost":
            closed_cnt += 1
        else:
            open_val += val
            weighted_val += val * prob / 100.0

    return {
        "success": True,
        "summary": {
            "total_deals": len(rows),
            "open_deals": len(rows) - closed_cnt,
            "pipeline_value": round(open_val),
            "weighted_forecast": round(weighted_val),
            "won_value": round(won_val),
            "win_rate_pct": round(won_cnt * 100.0 / closed_cnt, 1) if closed_cnt else 0,
        },
        "stage_counts": stage_counts,
        "deals": rows,
    }


@crm_router.post("/crm/deals")
async def create_crm_deal(
    payload: DealCreate,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    identity = _auth_crm(x_user_code, x_user_role, x_user_dept, x_user_token)
    ensure_enterprise_crm_tables()
    close_d = payload.expected_close_date.strip()[:10] if payload.expected_close_date else None
    if close_d:
        try:
            _date.fromisoformat(close_d)
        except ValueError:
            raise HTTPException(status_code=400, detail="Ngày dự kiến chốt không hợp lệ")

    prob = payload.probability if payload.probability is not None else DEAL_STAGES[payload.stage][1]
    owner_name = payload.owner_name.strip() or identity.get("full_name") or identity.get("user_code") or ""
    ten_kh = payload.ten_kh.strip()
    if not ten_kh and payload.ma_kh.strip():
        kh_row = fetchone("SELECT MAX(ten_kh) AS t FROM orders_analytics_cache WHERE ma_kh = :kh", {"kh": payload.ma_kh.strip()})
        ten_kh = (kh_row or {}).get("t") or payload.ma_kh.strip()

    row = fetchone_commit("""
        INSERT INTO crm_deals (
            ma_kh, ten_kh, title, stage, expected_value, probability,
            expected_close_date, owner_code, owner_name, notes,
            created_by_code, created_by_name
        ) VALUES (
            :ma_kh, :ten_kh, :title, :stage, :val, :prob,
            :close_d, :oc, :on, :notes, :uc, :un
        )
        RETURNING id, ma_kh, ten_kh, title, stage, expected_value, probability,
                  expected_close_date::text AS expected_close_date,
                  owner_code, owner_name, lost_reason, notes
    """, {
        "ma_kh": payload.ma_kh.strip(),
        "ten_kh": ten_kh,
        "title": payload.title.strip(),
        "stage": payload.stage,
        "val": payload.expected_value,
        "prob": prob,
        "close_d": close_d,
        "oc": identity.get("user_code") or "",
        "on": owner_name,
        "notes": payload.notes.strip(),
        "uc": identity.get("user_code") or "",
        "un": identity.get("full_name") or identity.get("user_code") or "",
    })
    log_crm_audit("deal", str(row["id"]), "create", f"Tạo cơ hội '{row['title']}' ({round(row['expected_value'])} đ)", identity)
    return {"success": True, "deal": row}


@crm_router.patch("/crm/deals/{deal_id}")
async def update_crm_deal(
    deal_id: int,
    payload: DealUpdate,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    identity = _auth_crm(x_user_code, x_user_role, x_user_dept, x_user_token)
    ensure_enterprise_crm_tables()
    cur = fetchone("SELECT * FROM crm_deals WHERE id = :id", {"id": deal_id})
    if not cur:
        raise HTTPException(status_code=404, detail="Không tìm thấy cơ hội bán hàng")

    new_stage = payload.stage or cur["stage"]
    new_prob = payload.probability
    if new_prob is None:
        new_prob = DEAL_STAGES[new_stage][1] if payload.stage and payload.stage != cur["stage"] else int(cur["probability"] or 0)

    close_d = cur["expected_close_date"]
    if payload.expected_close_date is not None:
        close_d = payload.expected_close_date.strip()[:10] or None
        if close_d:
            try:
                _date.fromisoformat(close_d)
            except ValueError:
                raise HTTPException(status_code=400, detail="Ngày dự kiến chốt không hợp lệ")

    row = fetchone_commit("""
        UPDATE crm_deals SET
            title = :title,
            stage = :stage,
            expected_value = :val,
            probability = :prob,
            expected_close_date = :close_d,
            owner_name = :on,
            lost_reason = :lr,
            notes = :notes,
            updated_at = NOW()
        WHERE id = :id
        RETURNING id, ma_kh, ten_kh, title, stage, expected_value, probability,
                  expected_close_date::text AS expected_close_date,
                  owner_code, owner_name, lost_reason, notes
    """, {
        "id": deal_id,
        "title": payload.title.strip() if payload.title is not None else cur["title"],
        "stage": new_stage,
        "val": payload.expected_value if payload.expected_value is not None else cur["expected_value"],
        "prob": new_prob,
        "close_d": close_d,
        "on": payload.owner_name.strip() if payload.owner_name is not None else cur["owner_name"],
        "lr": payload.lost_reason.strip() if payload.lost_reason is not None else cur["lost_reason"],
        "notes": payload.notes.strip() if payload.notes is not None else cur["notes"],
    })
    log_crm_audit("deal", str(deal_id), "update", f"Cập nhật cơ hội '{row['title']}' → {DEAL_STAGES[new_stage][0]}", identity)
    return {"success": True, "deal": row}


@crm_router.delete("/crm/deals/{deal_id}")
async def delete_crm_deal(
    deal_id: int,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    identity = _auth_crm(x_user_code, x_user_role, x_user_dept, x_user_token)
    ensure_enterprise_crm_tables()
    cur = fetchone("SELECT id, title, created_by_code FROM crm_deals WHERE id = :id", {"id": deal_id})
    if not cur:
        raise HTTPException(status_code=404, detail="Không tìm thấy cơ hội bán hàng")
    if identity.get("user_role") != "admin" and cur.get("created_by_code") != identity.get("user_code"):
        raise HTTPException(status_code=403, detail="Chỉ người tạo hoặc admin mới được xóa cơ hội")
    execute("DELETE FROM crm_deals WHERE id = :id", {"id": deal_id})
    log_crm_audit("deal", str(deal_id), "delete", f"Xóa cơ hội '{cur['title']}'", identity)
    return {"success": True}


@crm_router.get("/crm/leaderboard")
async def crm_sales_leaderboard(
    month: str = Query("", max_length=7),
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    _auth_crm(x_user_code, x_user_role, x_user_dept, x_user_token)
    ensure_enterprise_crm_tables()
    target_month = month.strip() or _datetime.now(_ZoneInfo("Asia/Ho_Chi_Minh")).strftime("%Y-%m")

    # Doanh thu thực đạt theo nhân viên phụ trách (từ crm_customers_meta + orders_analytics_cache)
    actual_rows = fetchall("""
        SELECT COALESCE(NULLIF(TRIM(m.owner_name), ''), 'Chưa gán phụ trách') AS owner_name,
               COUNT(*) AS orders,
               COUNT(DISTINCT o.ma_kh) AS customers,
               COALESCE(SUM(o.tong_tien_sau_thue), 0) AS revenue
        FROM orders_analytics_cache o
        LEFT JOIN crm_customers_meta m ON m.ma_kh = o.ma_kh
        WHERE o.order_month = :m
        GROUP BY 1
    """, {"m": target_month})

    target_rows = fetchall("""
        SELECT owner_name, owner_code, target_revenue, target_orders
        FROM crm_sales_targets
        WHERE target_month = :m
    """, {"m": target_month})

    deal_rows = fetchall("""
        SELECT COALESCE(NULLIF(TRIM(owner_name), ''), 'Chưa gán phụ trách') AS owner_name,
               COUNT(*) FILTER (WHERE stage NOT IN ('won', 'lost')) AS open_deals,
               COALESCE(SUM(expected_value) FILTER (WHERE stage NOT IN ('won', 'lost')), 0) AS pipeline_value,
               COUNT(*) FILTER (WHERE stage = 'won') AS won_deals
        FROM crm_deals
        GROUP BY 1
    """)

    merged = {}
    def _slot(name):
        if name not in merged:
            merged[name] = {
                "owner_name": name,
                "actual_revenue": 0.0,
                "actual_orders": 0,
                "customers": 0,
                "target_revenue": 0.0,
                "target_orders": 0,
                "open_deals": 0,
                "pipeline_value": 0.0,
                "won_deals": 0,
            }
        return merged[name]

    for r in actual_rows:
        s = _slot(r["owner_name"])
        s["actual_revenue"] = float(r["revenue"] or 0)
        s["actual_orders"] = int(r["orders"] or 0)
        s["customers"] = int(r["customers"] or 0)

    for r in target_rows:
        s = _slot(r["owner_name"])
        s["target_revenue"] = float(r["target_revenue"] or 0)
        s["target_orders"] = int(r["target_orders"] or 0)

    for r in deal_rows:
        s = _slot(r["owner_name"])
        s["open_deals"] = int(r["open_deals"] or 0)
        s["pipeline_value"] = float(r["pipeline_value"] or 0)
        s["won_deals"] = int(r["won_deals"] or 0)

    board = []
    for s in merged.values():
        t_rev = s["target_revenue"]
        s["attainment_pct"] = round(s["actual_revenue"] * 100.0 / t_rev, 1) if t_rev > 0 else None
        board.append(s)

    board.sort(key=lambda x: (x["actual_revenue"], x["target_revenue"], x["pipeline_value"]), reverse=True)
    return {
        "success": True,
        "month": target_month,
        "leaderboard": board,
    }


@crm_router.put("/crm/targets")
async def upsert_crm_sales_target(
    payload: SalesTargetUpsert,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    identity = _auth_crm(x_user_code, x_user_role, x_user_dept, x_user_token)
    ensure_enterprise_crm_tables()
    execute("""
        INSERT INTO crm_sales_targets (target_month, owner_code, owner_name, target_revenue, target_orders, updated_by, updated_at)
        VALUES (:m, :oc, :on, :rev, :ords, :ub, NOW())
        ON CONFLICT (target_month, owner_name) DO UPDATE SET
            owner_code = EXCLUDED.owner_code,
            target_revenue = EXCLUDED.target_revenue,
            target_orders = EXCLUDED.target_orders,
            updated_by = EXCLUDED.updated_by,
            updated_at = NOW()
    """, {
        "m": payload.target_month,
        "oc": payload.owner_code.strip(),
        "on": payload.owner_name.strip(),
        "rev": payload.target_revenue,
        "ords": payload.target_orders,
        "ub": identity.get("full_name") or identity.get("user_code") or "",
    })
    log_crm_audit("target", f"{payload.target_month}:{payload.owner_name.strip()}", "upsert", f"Đặt chỉ tiêu {payload.owner_name.strip()} tháng {payload.target_month}: {round(payload.target_revenue)} đ", identity)
    return {"success": True}


# ─── BƯỚC 2: CRM Automation Engine ──────────────────────────────────────
@crm_router.post("/crm/automations/run")
async def run_crm_automations(
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    """Quét khách hàng trễ chu kỳ đặt hàng hoặc >30 ngày chưa mua và tự động sinh nhắc việc."""
    identity = _auth_crm(x_user_code, x_user_role, x_user_dept, x_user_token)
    ensure_enterprise_crm_tables()
    reorder_map = compute_smart_reorder_map()

    custs = fetchall("""
        SELECT ma_kh, MAX(ten_kh) AS ten_kh, COUNT(*) AS orders,
               COALESCE(SUM(tong_tien_sau_thue), 0) AS revenue,
               MAX(order_date)::text AS last_d
        FROM orders_analytics_cache
        WHERE ma_kh <> '' AND order_date IS NOT NULL
        GROUP BY ma_kh
        ORDER BY revenue DESC
        LIMIT 250
    """)

    recent_auto = fetchall("""
        SELECT DISTINCT ma_kh
        FROM crm_customer_activities
        WHERE activity_type = 'task'
          AND is_done = FALSE
          AND created_at >= NOW() - INTERVAL '7 days'
    """)
    skip_set = {r["ma_kh"] for r in recent_auto}

    today = _datetime.now(_ZoneInfo("Asia/Ho_Chi_Minh")).date()
    due_iso = (today + _timedelta(days=2)).isoformat()
    created_items = []
    scanned_overdue = 0

    for c in custs:
        kh = c["ma_kh"]
        ords = int(c["orders"] or 0)
        ro = reorder_map.get(kh) or {}
        last_d = _date.fromisoformat(str(c["last_d"])[:10]) if c["last_d"] else None
        days_since = (today - last_d).days if last_d else 0

        is_reorder_overdue = ro.get("reorder_status") == "overdue" and (ro.get("overdue_cycle_days") or 0) >= 3
        is_vip_churn = ords >= 3 and days_since > 30

        if not (is_reorder_overdue or is_vip_churn):
            continue
        scanned_overdue += 1
        if kh in skip_set or len(created_items) >= 25:
            continue

        if is_reorder_overdue:
            content = f"[Tự động] Khách {c['ten_kh']} trễ chu kỳ đặt hàng {ro['overdue_cycle_days']} ngày (chu kỳ TB {ro['avg_cycle_days']} ngày). Liên hệ hỏi thăm & chốt đơn."
        else:
            content = f"[Tự động] Khách thân thiết {c['ten_kh']} đã {days_since} ngày chưa phát sinh đơn mới. Gọi điện / nhắn Zalo giữ chân."

        fetchone_commit("""
            INSERT INTO crm_customer_activities (
                ma_kh, activity_type, content, outcome, due_date, is_done,
                created_by_code, created_by_name
            ) VALUES (
                :kh, 'task', :content, 'CRM Automation', :due, FALSE, :uc, :un
            ) RETURNING id
        """, {
            "kh": kh,
            "content": content,
            "due": due_iso,
            "uc": identity.get("user_code") or "system",
            "un": "CRM Automation",
        })
        created_items.append({"ma_kh": kh, "ten_kh": c["ten_kh"], "reason": "Trễ chu kỳ" if is_reorder_overdue else ">30 ngày chưa đặt"})

    log_crm_audit("automation", "reorder_scan", "run", f"Quét {scanned_overdue} KH rủi ro, tạo mới {len(created_items)} nhắc việc", identity)
    return {
        "success": True,
        "scanned_overdue": scanned_overdue,
        "created_count": len(created_items),
        "created_items": created_items,
    }


# ─── BƯỚC 3: Omnichannel Templates & Field Sales GPS Check-in ───────────
@crm_router.get("/crm/templates")
async def list_crm_templates(
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    _auth_crm(x_user_code, x_user_role, x_user_dept, x_user_token)
    ensure_enterprise_crm_tables()
    rows = fetchall("SELECT id, code, title, category, body FROM crm_message_templates ORDER BY sort_order ASC, id ASC")
    return {"success": True, "templates": rows}


@crm_router.post("/crm/customers/{ma_kh}/checkin")
async def crm_customer_field_checkin(
    ma_kh: str,
    payload: FieldCheckinCreate,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    """Bước 3: Check-in thăm viếng điểm bán (GPS tùy chọn) -> ghi thẳng vào Timeline chăm sóc."""
    identity = _auth_crm(x_user_code, x_user_role, x_user_dept, x_user_token)
    ensure_enterprise_crm_tables()

    gps_tag = ""
    if payload.lat is not None and payload.lng is not None:
        gps_tag = f" [GPS: {payload.lat:.5f}, {payload.lng:.5f}]"
    loc_tag = f" ({payload.location_label.strip()})" if payload.location_label.strip() else ""
    full_content = f"Check-in thăm viếng điểm bán{loc_tag}{gps_tag}: {payload.note.strip()}"

    row = fetchone_commit("""
        INSERT INTO crm_customer_activities (
            ma_kh, activity_type, content, outcome, is_done, created_by_code, created_by_name
        ) VALUES (
            :kh, 'meeting', :content, :outcome, TRUE, :uc, :un
        )
        RETURNING id, ma_kh, activity_type, content, outcome,
                  due_date::text AS due_date, is_done,
                  created_by_code, created_by_name,
                  TO_CHAR(created_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'DD/MM/YYYY HH24:MI') AS created_at_fmt
    """, {
        "kh": ma_kh,
        "content": full_content,
        "outcome": payload.outcome.strip() or "Check-in thực địa",
        "uc": identity.get("user_code") or "",
        "un": identity.get("full_name") or identity.get("user_code") or "",
    })
    log_crm_audit("customer", ma_kh, "checkin", f"Check-in thăm viếng điểm bán{gps_tag}", identity)
    return {"success": True, "activity": row}


# ─── BƯỚC 4: AI CRM Assistant & Audit Logs ──────────────────────────────
@crm_router.get("/crm/audit")
async def list_crm_audit_logs(
    ma_kh: str = Query("", max_length=64),
    limit: int = Query(30, ge=5, le=100),
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    _auth_crm(x_user_code, x_user_role, x_user_dept, x_user_token)
    ensure_enterprise_crm_tables()
    if ma_kh.strip():
        rows = fetchall("""
            SELECT id, entity_type, entity_id, action, summary, actor_name,
                   TO_CHAR(created_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'DD/MM/YYYY HH24:MI') AS created_at_fmt
            FROM crm_audit_logs
            WHERE entity_id = :kh
            ORDER BY created_at DESC
            LIMIT :lim
        """, {"kh": ma_kh.strip(), "lim": limit})
    else:
        rows = fetchall("""
            SELECT id, entity_type, entity_id, action, summary, actor_name,
                   TO_CHAR(created_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'DD/MM/YYYY HH24:MI') AS created_at_fmt
            FROM crm_audit_logs
            ORDER BY created_at DESC
            LIMIT :lim
        """, {"lim": limit})
    return {"success": True, "logs": rows}


@crm_router.post("/crm/customers/{ma_kh}/ai-brief")
async def ai_crm_customer_brief(
    ma_kh: str,
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    """Bước 4: Trợ lý AI CRM tóm tắt hồ sơ 360° & gợi ý kịch bản gọi điện/nhắn Zalo (dùng ai_llm + fallback quy tắc)."""
    _auth_crm(x_user_code, x_user_role, x_user_dept, x_user_token)
    ensure_enterprise_crm_tables()

    summary = fetchone("""
        SELECT ma_kh, MAX(ten_kh) AS ten_kh, COUNT(*) AS orders,
               COALESCE(SUM(tong_tien_sau_thue), 0) AS revenue,
               COALESCE(SUM(CASE WHEN da_xuat THEN 1 ELSE 0 END), 0) AS exported,
               MAX(order_date)::text AS last_d, MIN(order_date)::text AS first_d
        FROM orders_analytics_cache
        WHERE ma_kh = :kh
        GROUP BY ma_kh
    """, {"kh": ma_kh})
    if not summary:
        raise HTTPException(status_code=404, detail="Không tìm thấy dữ liệu khách hàng")

    ro = compute_smart_reorder_map(ma_kh).get(ma_kh) or {}
    today = _datetime.now(_ZoneInfo("Asia/Ho_Chi_Minh")).date()
    last_d = _date.fromisoformat(str(summary["last_d"])[:10]) if summary["last_d"] else None
    days_since = (today - last_d).days if last_d else 0
    rev = float(summary["revenue"] or 0)
    ords = int(summary["orders"] or 0)
    aov = round(rev / ords) if ords else 0
    ten_kh = summary["ten_kh"]

    # Rule-based grounded baseline (luôn chính xác theo số liệu thật)
    pts = [
        f"Tổng doanh thu {rev:,.0f} đ qua {ords} đơn hàng (giá trị TB {aov:,.0f} đ/đơn).",
        f"Đơn gần nhất cách đây {days_since} ngày ({summary['last_d'] or '—'})."
        + (f" Chu kỳ mua TB {ro['avg_cycle_days']} ngày." if ro.get("avg_cycle_days") else ""),
    ]
    if ro.get("reorder_status") == "overdue":
        pts.append(f"Cảnh báo: Trễ chu kỳ đặt hàng {ro['overdue_cycle_days']} ngày — cần ưu tiên liên hệ ngay.")
        action = "Gọi điện hỏi thăm tồn kho & gửi chính sách ưu đãi tái đặt hàng trong hôm nay."
        script = f"Em chào anh/chị {ten_kh}, bình thường khoảng {ro['avg_cycle_days']} ngày bên mình hay nhập thêm hàng Golden Farm, nay đã {days_since} ngày rồi nên em nhắn hỏi xem kho mình sắp cần bổ sung mã nào để em giữ hàng và ưu tiên giao sớm ạ?"
    elif days_since > 30:
        pts.append("Cảnh báo: Khách đã hơn 30 ngày chưa phát sinh đơn, có nguy cơ rời bỏ.")
        action = "Liên hệ kiểm tra lý do gián đoạn, cập nhật bảng giá mới và đặt lịch thăm viếng."
        script = f"Em chào anh/chị {ten_kh}, lâu rồi ({days_since} ngày) chưa thấy bên mình lên đơn cùng Golden Farm. Tháng này bên em có chương trình hỗ trợ riêng cho đối tác, anh/chị cho em xin 5 phút trao đổi hoặc gửi bảng giá mới qua Zalo nhé!"
    else:
        pts.append("Nhịp mua hàng ổn định, phù hợp chào bán chéo thêm dòng sản phẩm mới.")
        action = "Chăm sóc định kỳ & giới thiệu sản phẩm bán chạy cùng ngành hàng để tăng AOV."
        script = f"Em chào anh/chị {ten_kh}, cảm ơn mình luôn đồng hành cùng Golden Farm ({ords} đơn vừa qua). Sắp tới bên em có thêm dòng sản phẩm mới đang bán rất tốt, anh/chị có muốn em gửi mẫu thử kèm đơn tới không ạ?"

    source = "rules"
    ai_text = ""
    try:
        from app.core import ai_llm
        cfg = ai_llm.load_config()
        if cfg.get("enabled"):
            sys_prompt = (
                "Bạn là Chuyên gia Tư vấn CRM B2B của Công ty TNHH Cánh Đồng Vàng (Golden Farm). "
                "Dựa CHÍNH XÁC trên dữ liệu khách hàng được cung cấp (không bịa số), hãy viết ngắn gọn bằng tiếng Việt "
                "gồm 2 phần rõ ràng: (1) Nhận định nhanh 2 câu, (2) Gợi ý 1 tin nhắn Zalo ngắn gọn, tự nhiên, lịch sự để Sales gửi ngay."
            )
            user_prompt = (
                f"Khách hàng: {ten_kh} (Mã: {ma_kh})\n"
                f"Doanh thu: {rev:,.0f} đ | Số đơn: {ords} | TB/đơn: {aov:,.0f} đ\n"
                f"Ngày đơn gần nhất: {summary['last_d']} (cách đây {days_since} ngày)\n"
                f"Chu kỳ mua TB: {ro.get('avg_cycle_days') or 'Chưa đủ dữ liệu'} ngày | Trạng thái chu kỳ: {ro.get('reorder_status')}\n"
            )
            ai_text = await asyncio.to_thread(ai_llm.chat, cfg, sys_prompt, user_prompt, 16)
            if ai_text and ai_text.strip():
                source = "llm"
    except Exception as exc:
        logger.info("ai_crm_brief_fallback err=%s", str(exc)[:100])

    return {
        "success": True,
        "source": source,
        "summary_points": pts,
        "recommended_action": action,
        "zalo_script": script,
        "ai_narrative": ai_text.strip(),
    }
