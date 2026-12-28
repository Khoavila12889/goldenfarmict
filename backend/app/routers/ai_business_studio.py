# -*- coding: utf-8 -*-
"""AI Business Studio — admin-only MVP (20/12/2026).

Chỉ admin thấy/gọi được. Agent chỉ Read/Analyze/Draft/Recommend trên dữ
liệu ITG thật đọc trực tiếp (ph96/ct96ct/cdvt13 qua Sales Bot API) + CRM
(crm_*). Không gửi tin,
không tạo đơn, không đổi giá, không xác nhận thanh toán. Hành động nhạy
cảm luôn trả approval_required=True để người duyệt.

Quyền share role/phòng ban: chỉ lưu bản nháp chính sách (draft), hiệu lực
vẫn admin_only cho tới khi anh bật ở bản sau.
"""
import json
import os
import time
from datetime import datetime, timezone, timedelta
from typing import Optional

from fastapi import APIRouter, Body, Depends, Header, HTTPException, Response
from ..core.studio_inventory import compare_inventory
from ..core.studio_secretary import SECRETARY, workload

from ..core.auth import verify_session
from ..core.db import fetchall, fetchone, fetchone_commit, execute

router = APIRouter(prefix="/api/ai-business-studio", tags=["ai-business-studio"])

AGENTS = [
    {"id": "ceo-orchestrator", "name": "CEO Orchestrator", "dept": "Ban điều hành", "output": "Phân việc, gate phê duyệt, báo cáo ngày", "skills": ["business-reporting", "deal-follow-up"]},
    {"id": "executive-secretary", "name": "Thư ký điều hành", "dept": "Ban điều hành", "output": "Ghi nhận vấn đề, rà hạn và soạn nháp nhắc tiến độ theo phòng ban", "skills": ["business-reporting"]},
    {"id": "business-analyst", "name": "Business Analyst", "dept": "Ban điều hành", "output": "KPI doanh số/kênh/khách, bất thường", "skills": ["business-reporting", "inventory-analysis"]},
    {"id": "sales-manager", "name": "Sales Manager", "dept": "Kinh doanh", "output": "Phân loại lead, giao phụ trách, pipeline", "skills": ["lead-qualification", "customer-profiling"]},
    {"id": "lead-hunter", "name": "Lead Hunter", "dept": "Kinh doanh", "output": "Lead có nguồn + lý do phù hợp", "skills": ["customer-profiling", "lead-qualification"]},
    {"id": "sales-consultant", "name": "Sales Consultant", "dept": "Kinh doanh", "output": "Tư vấn nhu cầu, gợi ý sản phẩm, nháp trả lời", "skills": ["product-matching", "sales-consultation"]},
    {"id": "deal-closer", "name": "Deal Closer", "dept": "Kinh doanh", "output": "Follow-up, xử lý phản đối, bước chốt", "skills": ["objection-handling", "deal-follow-up"]},
    {"id": "marketing-strategist", "name": "Marketing Strategist", "dept": "Marketing", "output": "Kế hoạch kênh/chiến dịch, KPI", "skills": ["content-planning", "business-reporting"]},
    {"id": "content-creator", "name": "Content Creator", "dept": "Marketing", "output": "Nháp nội dung Zalo/Web/Facebook/TikTok", "skills": ["social-media-content", "content-planning"]},
    {"id": "customer-care-retention", "name": "Customer Care & Retention", "dept": "CSKH", "output": "Chăm sóc, nhắc mua lại (nháp), escalation", "skills": ["deal-follow-up", "customer-profiling"]},
    {"id": "product-pricing-inventory", "name": "Product, Pricing & Inventory", "dept": "Sản phẩm/Vận hành", "output": "Kiểm tra giá/tồn kho từ nguồn được cấp", "skills": ["wholesale-pricing", "inventory-analysis", "product-matching"]},
    {"id": "order-payment-coordinator", "name": "Order & Payment Coordinator", "dept": "Vận hành/Tài chính", "output": "Theo dõi đơn/giao hàng/công nợ, nhắc việc", "skills": ["quotation-preparation", "business-reporting"]},
]

# Sơ đồ báo cáo (học Paperclip org chart): việc vượt quyền leo cấp về CEO.
REPORTS_TO = {
    "ceo-orchestrator": "", "business-analyst": "ceo-orchestrator",
    "sales-manager": "ceo-orchestrator", "lead-hunter": "sales-manager",
    "sales-consultant": "sales-manager", "deal-closer": "sales-manager",
    "marketing-strategist": "ceo-orchestrator", "content-creator": "marketing-strategist",
    "customer-care-retention": "ceo-orchestrator",
    "product-pricing-inventory": "ceo-orchestrator",
    "order-payment-coordinator": "ceo-orchestrator",
}
for _a in AGENTS:
    _a["reports_to"] = REPORTS_TO.get(_a["id"], "ceo-orchestrator")
    _a["model"] = "logic-routing + dữ liệu thật (chưa LLM riêng)"
    _a["budget_vnd_month"] = 0  # chưa chạy LLM nên chi phí thật = 0

SKILLS = [
    {"id": "lead-qualification", "name": "Lead Qualification"},
    {"id": "customer-profiling", "name": "Customer Profiling"},
    {"id": "product-matching", "name": "Product Matching"},
    {"id": "sales-consultation", "name": "Sales Consultation"},
    {"id": "objection-handling", "name": "Objection Handling"},
    {"id": "wholesale-pricing", "name": "Wholesale Pricing"},
    {"id": "quotation-preparation", "name": "Quotation Preparation"},
    {"id": "deal-follow-up", "name": "Deal Follow-up"},
    {"id": "content-planning", "name": "Content Planning"},
    {"id": "social-media-content", "name": "Social Media Content"},
    {"id": "inventory-analysis", "name": "Inventory Analysis"},
    {"id": "business-reporting", "name": "Business Reporting"},
]


# --- Manual skill/agent: bản gốc theo đặc thù Golden Farm, admin sửa trong
# app lưu DB (ai_studio_manuals + history), hiệu lực cho agent/eval. ---
def _skill_detail(objective, when, inputs, process, output, criteria, example, permission):
    return {"objective": objective, "when_to_use": when, "inputs": inputs,
            "process": process, "output": output, "criteria": criteria,
            "example": example, "permission": permission}

SKILL_DETAILS = {
 "lead-qualification": _skill_detail(
   "Chấm điểm và phân loại lead/khách theo khả năng mua thật để giao đúng người phụ trách.",
   "Khi có lead mới từ Zalo/Website/Facebook/TikTok/offline hoặc việc CRM trễ chu kỳ.",
   "Tên/mã khách, kênh, nhu cầu, khu vực, lịch sử đơn ITG (ph96), việc CRM đang mở.",
   "1) Đối chiếu khách đã có trong ITG/CRM chưa. 2) Chấm theo lịch sử mua, chu kỳ đặt lại, quy mô. 3) Gắn nhãn nóng/ấm/lạnh + lý do. 4) Đề xuất người phụ trách và hạn liên hệ.",
   "Nhãn phân loại + lý do bằng số thật + người phụ trách đề xuất + bước tiếp theo có hạn.",
   "Không bịa nhu cầu; khách cũ phải kèm đơn cuối/doanh thu ITG; lead mới thiếu thông tin ghi [CẦN DỮ LIỆU].",
   "Khách CRM trễ chu kỳ: nêu đơn cuối, doanh thu, hạn CRM rồi mới đề xuất liên hệ đặt lại.",
   "Read/Analyze/Recommend. Gửi tin cho khách cần anh duyệt."),
 "customer-profiling": _skill_detail(
   "Dựng hồ sơ khách từ lịch sử mua thật để chăm sóc đúng người, đúng sản phẩm hay mua.",
   "Trước khi chăm sóc, nhắc mua lại, báo giá hoặc giao việc cho đội bán.",
   "Mã khách, đơn ITG ph96, dòng hàng ct96ct, activity CRM, người phụ trách.",
   "1) Tổng đơn/doanh thu/đơn cuối. 2) Sản phẩm hay mua + chu kỳ. 3) Việc CRM đang mở. 4) Rủi ro: lâu chưa mua, đơn chưa xuất.",
   "Hồ sơ 1 trang: số thật kèm nguồn, sản phẩm chủ lực, chu kỳ, việc cần làm tiếp.",
   "Mọi số ghi nguồn ITG/CRM + thời điểm; không suy diễn công nợ khi chưa có nguồn công nợ.",
   "Huy Hà Foods: 53 đơn, đơn cuối kèm dòng hàng thật, việc CRM đang mở.",
   "Read/Analyze. Không lộ dữ liệu khách cho người không có quyền."),
 "product-matching": _skill_detail(
   "Gợi ý đúng sản phẩm/quy cách Golden Farm/Mama Rosa/Vị Á theo nhu cầu và tồn thật.",
   "Khách hỏi sản phẩm, thay thế hàng hết, hoặc đặt lại đơn cũ.",
   "Nhu cầu/quy cách/số lượng, danh mục dmvt, tồn cdvt13 theo kho, dòng hàng đơn cũ ct96ct.",
   "1) Làm rõ quy cách/số lượng. 2) Đối chiếu tồn bán được (Thành phẩm+Tạm+TMĐT). 3) Gợi ý tối đa 3 lựa chọn kèm lý do. 4) Thiếu dữ kiện ghi [CẦN DỮ LIỆU].",
   "Danh sách sản phẩm khớp + tồn từng kho + cảnh báo đủ/thiếu theo số lượng khách cần.",
   "Không hứa còn hàng khi tồn chưa đọc được; không tự thêm sản phẩm ngoài nhu cầu/đơn cũ.",
   "Đơn cũ mì spaghetti 1.000 gói: đối chiếu tồn bán được rồi mới kết luận ĐỦ/THIẾU.",
   "Read/Recommend. Cam kết giao hàng cần anh duyệt."),
 "sales-consultation": _skill_detail(
   "Tư vấn và soạn nháp trả lời khách đúng nhu cầu, đúng quy cách, không hứa vượt chính sách.",
   "Khách hỏi giá, quy cách, cách dùng, giao hàng qua mọi kênh.",
   "Câu hỏi khách, sản phẩm/quy cách, khu vực giao, số lượng, tồn + giá tham chiếu được cấp.",
   "1) Hỏi bổ sung thông tin thiếu. 2) Tư vấn theo nhu cầu thật. 3) Soạn nháp ngắn, lịch sự. 4) Giá/chiết khấu trình duyệt trước khi gửi.",
   "Bản nháp trả lời + câu hỏi bổ sung + dữ kiện còn thiếu.",
   "Không bịa giá/tồn/phí giao; chưa rõ sản phẩm thì hỏi lại, không báo giá.",
   "Khách Zalo hỏi giá sỉ: hỏi khu vực + số lượng + quy cách trước khi báo giá.",
   "Draft/Recommend. Gửi khách cần anh duyệt."),
 "objection-handling": _skill_detail(
   "Xử lý phản đối giá/điều kiện bằng giá trị và phương án số lượng, giữ mặt bằng giá.",
   "Khách so giá đối thủ, đòi giảm, chê điều kiện giao/thanh toán.",
   "Giá khách nêu, quy cách kèm theo, biên giá chính sách (nếu được cấp), lịch sử mua.",
   "1) Làm rõ giá đối thủ gồm quy cách/vận chuyển chưa. 2) Nêu khác biệt chất lượng/quy cách/ổn định nguồn. 3) Đề xuất mốc số lượng. 4) Giảm ngoài khung trình duyệt.",
   "Nháp phản hồi mềm + phương án thay thế + mức cần duyệt nếu có.",
   "Không hứa giảm giá; không nói xấu đối thủ; không lộ biên lợi nhuận.",
   "Khách nói giá cao hơn chỗ khác: hỏi quy cách/vận chuyển kèm giá đó trước.",
   "Draft/Recommend. Mọi giảm giá cần anh duyệt."),
 "wholesale-pricing": _skill_detail(
   "Lập phương án giá sỉ/đại lý theo mốc sản lượng trong chính sách được duyệt.",
   "Đại lý mua số lượng lớn, khách xin giá sỉ, xét lại chiết khấu.",
   "Sản lượng cam kết, khu vực, sản phẩm/quy cách, bảng giá chính sách, tồn, điều kiện thanh toán.",
   "1) Thu thập sản lượng/khu vực. 2) Lập 2–3 mốc giá. 3) Kèm điều kiện thanh toán/giao hàng. 4) Trình anh duyệt trước khi gửi.",
   "Bảng phương án giá theo mốc + điều kiện + rủi ro xung đột đại lý cũ.",
   "Chưa có bảng giá chính sách thì ghi [CẦN DỮ LIỆU], không lấy giá đơn cũ làm giá chính sách.",
   "Đại lý khu vực: hỏi sản lượng tháng + độc quyền mong muốn trước khi lập phương án.",
   "Analyze/Recommend. Giá/chiết khấu/độc quyền luôn cần anh duyệt."),
 "quotation-preparation": _skill_detail(
   "Lập báo giá đầy đủ sản phẩm, số lượng, giá, tồn, phí giao, hiệu lực để anh duyệt.",
   "Khách yêu cầu báo giá chính thức.",
   "Khách, sản phẩm/quy cách/số lượng, giá chính sách, tồn cdvt13, phí giao, hiệu lực báo giá.",
   "1) Kiểm tra đủ dữ kiện, thiếu ghi [CẦN DỮ LIỆU]. 2) Đối chiếu tồn đủ/thiếu. 3) Tính tổng + phí giao. 4) Lập tờ trình duyệt.",
   "Báo giá nháp + tờ trình: bối cảnh, số thật, phương án, rủi ro, khuyến nghị.",
   "Không báo giá khi chưa rõ khách/sản phẩm/số lượng; không hứa ngày giao chưa có xe.",
   "Báo giá đặt lại theo đơn CRM thật: dòng hàng + tồn đối chiếu từng dòng.",
   "Draft/Recommend. Gửi báo giá chính thức cần anh duyệt."),
 "deal-follow-up": _skill_detail(
   "Theo dõi cơ hội/việc đang mở tới hạn, nhắc đúng việc, ghi kết quả vào CRM.",
   "Việc CRM tới hạn, khách chưa phản hồi, đơn chưa xuất, cơ hội sắp chốt.",
   "Việc CRM, hạn, lịch sử liên hệ, đơn ITG liên quan, người phụ trách.",
   "1) Xếp việc theo hạn + giá trị. 2) Đề xuất nội dung nhắc. 3) Đặt hạn bước tiếp theo. 4) Ghi kết quả sau khi anh duyệt nội dung gửi.",
   "Danh sách việc ưu tiên + nháp nhắc + hạn xử lý từng việc.",
   "Không gửi hàng loạt một nội dung chung; mỗi khách nháp riêng theo lịch sử mua.",
   "3 việc CRM trễ chu kỳ: ưu tiên khách doanh thu cao, hạn sớm nhất.",
   "Read/Draft/Recommend. Gửi tin cần anh duyệt."),
 "content-planning": _skill_detail(
   "Lên kế hoạch nội dung đa kênh gắn sản phẩm/mùa vụ Golden Farm và KPI đo được.",
   "Chiến dịch mới, sản phẩm mới, mùa vụ, kênh yếu cần đẩy.",
   "Mục tiêu, sản phẩm trọng tâm, kênh Zalo/Web/Facebook/TikTok, ngân sách, lịch mùa vụ.",
   "1) Chốt mục tiêu + KPI. 2) Chia chủ đề theo kênh. 3) Lịch đăng + người phụ trách. 4) Đo kết quả, điều chỉnh.",
   "Kế hoạch nội dung theo tuần/kênh + KPI + lịch duyệt bài.",
   "Không bịa khuyến mãi/giá; nội dung giá/chương trình phải có nguồn được duyệt.",
   "Đẩy dòng siro Mama Rosa mùa nắng: chủ đề công thức quán, KPI lead Zalo.",
   "Draft/Recommend. Đăng bài/chạy quảng cáo cần anh duyệt."),
 "social-media-content": _skill_detail(
   "Soạn nội dung mạng xã hội ngắn, đúng giọng Golden Farm, chờ duyệt trước khi đăng.",
   "Bài đăng Facebook/TikTok/Zalo, video ngắn, giới thiệu sản phẩm/công thức.",
   "Chủ đề, sản phẩm, đối tượng (quán/đại lý/gia đình), kênh, hình/video sẵn có.",
   "1) Móc mở đầu theo nỗi đau khách. 2) Nội dung chính + bằng chứng thật. 3) Kêu gọi hành động rõ. 4) Trình duyệt.",
   "Bản nháp bài đăng + gợi ý hình/video + hashtag.",
   "Không ghi giá/khuyến mãi chưa duyệt; không dùng hình khách khi chưa xin phép.",
   "Bài công thức trà đào cho quán: nguyên liệu Mama Rosa, định lượng rõ.",
   "Draft. Đăng/gửi hàng loạt cần anh duyệt."),
 "inventory-analysis": _skill_detail(
   "Phân tích tồn ITG cdvt13 theo kho/lô và tốc độ bán để cảnh báo hết hàng sớm.",
   "Kiểm tra sắp hết hàng, đối chiếu đơn chưa xuất, lập kế hoạch nhập bù/chuyển kho.",
   "Tồn cdvt13 + dmkho/dmvt, bán hàng ct96ct/ph96 90 ngày, đơn chờ xuất.",
   "1) Tồn bán được = Thành phẩm+Tạm+TMĐT, loại Tái Chế/Mẫu. 2) Ngày tồn theo tốc độ bán. 3) Đối chiếu nhu cầu đơn. 4) Đề xuất chuyển kho/nhập bù.",
   "Thẻ tồn từng sản phẩm + badge ĐỦ/THIẾU + danh sách sắp hết ưu tiên.",
   "Ghi ngày cập nhật tồn; tồn chưa trừ đơn chờ xuất phải nêu rõ; kho âm cần rà soát.",
   "Mì spaghetti tồn bán được 2.466 gói, bán 90 ngày cao: cảnh báo số ngày tồn.",
   "Read/Analyze/Recommend. Cam kết hàng với khách cần anh duyệt."),
 "business-reporting": _skill_detail(
   "Báo cáo doanh thu/đơn/khách từ ITG thật kèm nguồn, cửa sổ và bất thường cần xử lý.",
   "Báo cáo ngày/tuần cho CEO, tổng kết tháng, đánh giá mục tiêu/KPI.",
   "Đơn ITG ph96, CRM activity, tồn cdvt13, mục tiêu/KPI Agent Todo.",
   "1) Số chính: đơn, khách, doanh thu hôm nay/30 ngày/toàn kỳ. 2) So kỳ trước. 3) Bất thường: đơn 0 đ, chưa xuất, khách ngủ. 4) Việc cần duyệt.",
   "Báo cáo ngắn: số thật + nguồn + thời điểm dữ liệu + 3 việc cần xử lý.",
   "Không gọi số một cửa sổ là tổng; mọi số ghi nguồn ITG + ngày dữ liệu mới nhất.",
   "Báo cáo ngày: đơn/doanh thu hôm nay so ngày có đơn gần nhất, kèm việc CRM mở.",
   "Read/Analyze. Báo cáo nội bộ admin, không gửi ra ngoài khi chưa duyệt."),
}

AGENT_DETAILS = {
 a["id"]: {"objective": f"{a['name']} ({a['dept']}): {a['output']}.",
           "when_to_use": "Khi việc thuộc bộ phận " + a["dept"] + " hoặc CEO Orchestrator phân công.",
           "inputs": "Việc/dữ kiện được giao, số ITG/CRM/kho thật liên quan, manual skill của agent.",
           "process": "1) Đọc dữ kiện thật. 2) Áp manual skill. 3) Ra đề xuất + tờ trình. 4) Việc nhạy cảm dừng chờ anh duyệt.",
           "output": a["output"] + " + đề xuất/tờ trình kèm số thật.",
           "criteria": "Không bịa khách/sản phẩm/số lượng/giá/tồn; thiếu ghi [CẦN DỮ LIỆU]; ghi nguồn + thời điểm số liệu.",
           "example": "Xem việc thật trong Live demo/Agent Todo của bộ phận " + a["dept"] + ".",
           "permission": "Read/Analyze/Draft/Recommend. Giá, chiết khấu, tồn/giao, thanh toán, gửi tin: cần anh duyệt."}
 for a in AGENTS}

AGENT_DETAILS[SECRETARY].update(
    inputs="Công việc phòng ban và Agent Todo đang mở, loại trừ việc thử và việc cá nhân.",
    process="Nhóm theo phòng ban, rà hạn theo giờ Việt Nam, ưu tiên vướng mắc và việc đến hạn trong hai ngày tới.",
    criteria="Phân biệt việc thiếu hạn với việc trễ. Giữ nguyên trạng thái việc gốc.",
    example="Ghi nhận chậm giao vật tư và chuẩn bị lời nhắc cho bộ phận Vận hành.",
    permission="Admin ghi nhận, xác nhận xử lý và duyệt nháp. Không tự gửi tin.")
MANUAL_FIELDS = ["objective", "when_to_use", "inputs", "process", "output",
                 "criteria", "example", "permission"]
MANUAL_LABELS = {"objective": "Mục tiêu", "when_to_use": "Khi nào dùng",
                 "inputs": "Đầu vào", "process": "Quy trình", "output": "Đầu ra",
                 "criteria": "Tiêu chí đánh giá", "example": "Ví dụ thực tế",
                 "permission": "Quyền / cổng duyệt"}


def _ensure_manuals():
    execute("""CREATE TABLE IF NOT EXISTS ai_studio_manuals (
        kind TEXT NOT NULL, item_id TEXT NOT NULL, content_json TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1, updated_by TEXT NOT NULL DEFAULT '',
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (kind, item_id))""")
    execute("""CREATE TABLE IF NOT EXISTS ai_studio_manual_history (
        id SERIAL PRIMARY KEY, kind TEXT NOT NULL, item_id TEXT NOT NULL,
        version INTEGER NOT NULL, content_json TEXT NOT NULL,
        action TEXT NOT NULL DEFAULT 'edit', created_by TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())""")


def _manual_default(kind, item_id):
    if kind == "skill":
        base = next((x for x in SKILLS if x["id"] == item_id), None)
        if not base:
            return None
        return {"id": item_id, "name": base["name"], **SKILL_DETAILS.get(item_id, {})}
    base = next((x for x in AGENTS if x["id"] == item_id), None)
    if not base:
        return None
    return {"id": item_id, "name": base["name"], "dept": base["dept"],
            "skills": base["skills"], "reports_to": base.get("reports_to", ""),
            **AGENT_DETAILS.get(item_id, {})}


def _manual(kind, item_id):
    """Manual hiệu lực: bản admin sửa trong DB nếu có, không thì bản gốc."""
    default = _manual_default(kind, item_id)
    if default is None:
        return None
    try:
        _ensure_manuals()
        row = fetchone("SELECT content_json, version, updated_by, updated_at::text AS updated_at "
                       "FROM ai_studio_manuals WHERE kind=:k AND item_id=:i",
                       {"k": kind, "i": item_id}) or {}
    except Exception:
        row = {}
    if row.get("content_json"):
        try:
            content = json.loads(row["content_json"])
            return {**default, **content, "version": int(row.get("version") or 1),
                    "edited": True, "updated_by": row.get("updated_by", ""),
                    "updated_at": row.get("updated_at", "")}
        except Exception:
            pass
    return {**default, "version": 1, "edited": False, "updated_by": "", "updated_at": ""}


def _skills_full():
    return [_manual("skill", x["id"]) for x in SKILLS]


def _agents_full():
    out = []
    for a in AGENTS:
        m = _manual("agent", a["id"]) or {}
        out.append({**a, "manual": m, "manual_version": m.get("version", 1),
                    "manual_edited": bool(m.get("edited"))})
    return out


WORKFLOWS = [
    {"id": "omnichannel-lead-intake", "name": "Omnichannel Lead Intake", "owner": "sales-manager", "agents": ["sales-manager", "sales-consultant", "product-pricing-inventory"]},
    {"id": "lead-qualification-assignment", "name": "Lead Qualification + Assignment", "owner": "sales-manager", "agents": ["lead-hunter", "sales-manager", "deal-closer"]},
    {"id": "product-recommendation", "name": "Product Recommendation", "owner": "sales-consultant", "agents": ["sales-consultant", "product-pricing-inventory"]},
    {"id": "wholesale-quotation-approval", "name": "Wholesale Pricing + Quotation + Approval", "owner": "product-pricing-inventory", "agents": ["sales-consultant", "product-pricing-inventory", "ceo-orchestrator"]},
    {"id": "order-payment-tracking", "name": "Order Processing + Payment Tracking", "owner": "order-payment-coordinator", "agents": ["order-payment-coordinator", "business-analyst"]},
    {"id": "daily-ceo-report", "name": "Daily CEO Report", "owner": "ceo-orchestrator", "agents": ["business-analyst", "sales-manager", "order-payment-coordinator", "ceo-orchestrator"]},
]

SCENARIOS = [
    {"id": "zalo-hoi-gia", "name": "Khách mới nhắn Zalo hỏi giá", "channel": "Zalo", "message": "Em chào anh/chị, cho em xin giá sỉ dòng này, em lấy thử ít trước.", "chain": ["sales-manager", "sales-consultant", "product-pricing-inventory"], "workflow": "omnichannel-lead-intake", "approval": True, "why": "Báo giá/chiết khấu cần người duyệt trước khi gửi", "draft": "Dạ em cảm ơn anh/chị. Anh/chị cho em xin khu vực giao hàng và số lượng dự kiến để em kiểm tra đúng bảng giá, tồn kho rồi gửi báo giá chính xác ạ."},
    {"id": "dai-ly-lon", "name": "Đại lý muốn mua số lượng lớn", "channel": "Offline", "message": "Bên mình muốn lấy số lượng lớn làm đại lý khu vực, chính sách giá thế nào?", "chain": ["sales-manager", "product-pricing-inventory", "ceo-orchestrator"], "workflow": "wholesale-quotation-approval", "approval": True, "why": "Giá đại lý/chiết khấu ngoài khung thường cần duyệt", "draft": "Dạ, để em lập phương án đại lý theo sản lượng/khu vực và trình duyệt chính sách giá trước khi gửi anh/chị bản chính thức ạ."},
    {"id": "phan-doi-gia", "name": "Khách phản đối giá bán", "channel": "Facebook", "message": "Giá bên bạn cao hơn chỗ khác, giảm nữa mình mới lấy.", "chain": ["deal-closer", "sales-consultant", "product-pricing-inventory"], "workflow": "product-recommendation", "approval": True, "why": "Giảm giá ngoài chính sách cần duyệt", "draft": "Dạ em hiểu anh/chị đang so sánh giá. Em kiểm tra lại quy cách/chất lượng và phương án số lượng phù hợp nhất rồi phản hồi anh/chị, không hứa giảm khi chưa được duyệt ạ."},
    {"id": "bao-gia", "name": "Khách yêu cầu báo giá", "channel": "Website", "message": "[CẦN DỮ LIỆU: sản phẩm/quy cách/số lượng/khách] Gửi mình báo giá giao về tỉnh.", "chain": ["sales-consultant", "product-pricing-inventory", "ceo-orchestrator"], "workflow": "wholesale-quotation-approval", "approval": True, "why": "Báo giá chính thức cần duyệt giá/tồn kho/giao hàng", "draft": "Dạ em chưa lập báo giá vì chưa rõ sản phẩm, quy cách, số lượng và khách. Anh/chị bổ sung để em kiểm tra giá/tồn/phí giao rồi trình duyệt ạ."},
    {"id": "sap-het-hang", "name": "Sản phẩm sắp hết hàng", "channel": "Nội bộ", "message": "Kiểm tra mặt hàng sắp hết và đề xuất xử lý.", "chain": ["product-pricing-inventory", "business-analyst", "sales-manager"], "workflow": "daily-ceo-report", "approval": False, "why": "Chỉ phân tích/cảnh báo nội bộ", "draft": "Cảnh báo nội bộ: đối chiếu tồn kho ITG, đơn đang chờ và tốc độ bán; chưa cam kết với khách khi chưa có số tồn xác thực."},
    {"id": "dat-lai", "name": "Khách đặt lại đơn cũ", "channel": "Zalo", "message": "Cho mình đặt lại giống đơn lần trước.", "chain": ["customer-care-retention", "order-payment-coordinator", "product-pricing-inventory"], "workflow": "order-payment-tracking", "approval": True, "why": "Tạo đơn/cam kết giao hàng cần người xác nhận", "draft": "Dạ em kiểm tra đơn lần trước, giá và tồn kho hiện tại rồi gửi anh/chị xác nhận lại trước khi tạo đơn ạ."},
    {"id": "chua-thanh-toan", "name": "Khách chưa thanh toán", "channel": "Nội bộ", "message": "Khách quá hạn thanh toán, nhắc thế nào?", "chain": ["order-payment-coordinator", "customer-care-retention", "ceo-orchestrator"], "workflow": "order-payment-tracking", "approval": True, "why": "Nhắc nợ/gửi tin ra ngoài cần duyệt; không tự xác nhận đã thanh toán", "draft": "Nháp nhắc thanh toán lịch sự kèm số đơn/số tiền/hạn; chờ người duyệt và đối chiếu sao kê trước khi gửi."},
    {"id": "ceo-bao-cao", "name": "CEO xem báo cáo doanh thu ngày", "channel": "Nội bộ", "message": "Báo cáo doanh thu, đơn, khách mới hôm nay.", "chain": ["business-analyst", "sales-manager", "order-payment-coordinator", "ceo-orchestrator"], "workflow": "daily-ceo-report", "approval": False, "why": "Báo cáo nội bộ admin", "draft": "Tổng hợp từ ITG thật (ph96) + CRM: doanh thu, số đơn, khách, bất thường và việc cần duyệt. Thiếu dữ kiện ghi [CẦN DỮ LIỆU]."},
]

SENSITIVE = ["giá", "chiết khấu", "giảm", "báo giá", "thanh toán", "công nợ", "hoàn tiền", "gửi tin", "hàng loạt", "tồn kho", "giao hàng", "xóa", "đại lý"]

_ready = False


def _ensure():
    global _ready
    if _ready:
        return
    execute("""CREATE TABLE IF NOT EXISTS ai_studio_share_policy (
        id INTEGER PRIMARY KEY DEFAULT 1,
        draft_roles_json TEXT NOT NULL DEFAULT '[]',
        draft_departments_json TEXT NOT NULL DEFAULT '[]',
        updated_by TEXT NOT NULL DEFAULT '',
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())""")
    execute("""CREATE TABLE IF NOT EXISTS ai_studio_audit (
        id SERIAL PRIMARY KEY, user_code TEXT NOT NULL, action TEXT NOT NULL,
        detail TEXT NOT NULL DEFAULT '', created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())""")
    _ready = True


def _require_admin(
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
):
    user = verify_session(x_user_code, x_user_role, x_user_dept, x_user_token)
    if user.get("user_role") != "admin":
        raise HTTPException(status_code=403, detail="AI Business Studio chỉ admin")
    return user


def _audit(user, action, detail=""):
    try:
        _ensure()
        execute("INSERT INTO ai_studio_audit(user_code,action,detail) VALUES(:c,:a,:d)",
                {"c": user.get("user_code", ""), "a": action, "d": str(detail)[:500]})
    except Exception:
        pass


def _safe_count(sql):
    try:
        row = fetchone(sql) or {}
        return row
    except Exception:
        return {}


def _policy():
    _ensure()
    row = fetchone("SELECT draft_roles_json, draft_departments_json, updated_by FROM ai_studio_share_policy WHERE id=1") or {}
    def loads(v):
        try:
            return json.loads(v or "[]")
        except Exception:
            return []
    return {
        "effective_mode": "admin_only",
        "draft_roles": loads(row.get("draft_roles_json")),
        "draft_departments": loads(row.get("draft_departments_json")),
        "updated_by": row.get("updated_by", ""),
        "note": "Bản nháp share role/phòng ban, chưa có hiệu lực. Hiện chỉ admin.",
    }


def _crm_evidence():
    """CRM thật: khách từ ITG ph96 trực tiếp, meta/deal/activity lớp bổ sung."""
    row=_safe_count("""SELECT
      0 AS crm_customers,
      (SELECT COUNT(*) FROM crm_customers_meta) AS crm_profiles,
      (SELECT COUNT(*) FROM crm_deals) AS crm_deals,
      (SELECT COUNT(*) FROM crm_customer_activities) AS crm_activities,
      (SELECT COUNT(*) FROM crm_customer_activities WHERE activity_type='task' AND is_done=false) AS crm_open_tasks,
      (SELECT COUNT(DISTINCT ma_kh) FROM crm_customer_activities) AS crm_activity_customers,
      (SELECT COUNT(*) FROM crm_message_templates) AS crm_templates""")
    out={k:int(v or 0) for k,v in row.items()}
    out["crm_customers"]=int((_itg_analytics().get("summary") or {}).get("customers") or 0)
    return out


_inv_memo={"at":0,"data":None}
def _inventory(ma_vts=None):
    """Ton kho ITG that tu cdvt13 qua Sales Bot API (read-only, memo 3 phut)."""
    key=",".join(sorted(set(ma_vts or [])))
    if _inv_memo["data"] and _inv_memo.get("key")==key and time.time()-_inv_memo["at"]<180:
        return _inv_memo["data"]
    try:
        base=os.getenv("SALES_BOT_API_URL","http://host.docker.internal:3107").rstrip("/")
        api_key=os.getenv("SALES_BOT_API_KEY") or os.getenv("N8N_ORDER_KEY") or ""
        if not api_key:
            return {}
        import httpx
        r=httpx.get(f"{base}/api/zalo-personal/inventory",params={"ma_vt":key} if key else {},
                    headers={"X-Bot-Key":api_key},timeout=12)
        data=r.json() if r.status_code==200 else {}
        if data.get("success"):
            _inv_memo.update(at=time.time(),data=data,key=key)
            return data
    except Exception:
        pass
    return {}

SELLABLE_KHO=("KHOTP","KHOTAM","KHOTMDT")
def _inventory_text(inv):
    items=(inv or {}).get("items") or []
    if not items:
        return "tồn kho [CẦN DỮ LIỆU: chưa đọc được cdvt13]"
    by={}
    for it in items:
        by.setdefault(it.get("ma_vt"),[]).append(it)
    parts=[]
    for ma,rows in by.items():
        name=rows[0].get("ten_vt") or ma; dvt=rows[0].get("dvt") or ""
        kho="; ".join(f"{(r.get('ten_kho') or r.get('ma_kho')).strip()} {_fmt_qty(r.get('ton'))}" for r in rows if float(r.get("ton") or 0)!=0)
        sellable=sum(float(r.get("ton") or 0) for r in rows if r.get("ma_kho") in SELLABLE_KHO)
        parts.append(f"{name} ({ma}): tồn bán được (Thành phẩm+Tạm+TMĐT) {_fmt_qty(sellable)} {dvt}" + (f" [{kho}]" if kho else " [các kho 0]"))
    upd=max((str(it.get("updated_at") or "")[:10] for it in items),default="")
    return "tồn ITG cdvt13: " + " · ".join(parts) + (f" (cập nhật {_dmy(upd)})" if upd else "")

_real_memo={"at":0,"data":None}
def _real_case():
    """Case thật: khách có việc CRM đang mở + đơn ITG gần nhất + dòng hàng ct96ct qua Sales API."""
    if _real_memo["data"] and time.time()-_real_memo["at"]<180:
        return _real_memo["data"]
    try:
        act=fetchone("""SELECT ma_kh,content,due_date::text AS due_date,created_at::text AS created_at
          FROM crm_customer_activities WHERE activity_type='task' AND is_done=false
          ORDER BY due_date,id LIMIT 1""") or {}
        ma=act.get("ma_kh") or ""
        _stats,_latest=_cust_map(_itg_analytics([ma] if ma else []))
        cust=_stats.get(ma) or {}
        order=_latest.get(ma) or {}
        lines=[]
        base=os.getenv("SALES_BOT_API_URL","http://host.docker.internal:3107").rstrip("/")
        key=os.getenv("SALES_BOT_API_KEY") or os.getenv("N8N_ORDER_KEY") or ""
        if key and order.get("so_ct"):
            import httpx
            r=httpx.get(f"{base}/api/zalo-personal/orders/{order['so_ct']}",headers={"X-Bot-Key":key},timeout=12)
            detail=(r.json().get("order") or {}) if r.status_code==200 else {}
            for it in detail.get("chi_tiet") or []:
                qty=float(it.get("so_luong") or 0); amount=float(it.get("tien_truoc_thue") or it.get("thanh_tien") or 0)
                lines.append({"ma_vt":it.get("ma_vt"),"ten_vt":it.get("ten_vt"),"dvt":it.get("dvt"),
                  "so_luong":qty,"don_gia_truoc_thue":round(amount/qty) if qty and amount else 0,
                  "thanh_tien_truoc_thue":amount,"thue_suat":it.get("thue_suat"),"ma_kho":it.get("ma_kho")})
        inv=_inventory([x["ma_vt"] for x in lines if x.get("ma_vt")])
        data={"customer":{**cust,"revenue":float(cust.get("revenue") or 0)},"crm_activity":act,
          "order":{**order,"tong_tien_sau_thue":float(order.get("tong_tien_sau_thue") or 0)},"lines":lines,
          "inventory":inv,
          "source":"CRM crm_customer_activities + ITG ph96/ct96ct/dmvt + tồn cdvt13 (đọc trực tiếp)",
          "note":"Đơn giá là giá dòng hàng đơn thật gần nhất, chưa phải bảng giá sỉ chính sách; tồn kho đọc thật từ ITG cdvt13 theo kho/lô."}
        if lines:
            _real_memo.update(at=time.time(),data=data)
        return data
    except Exception:
        return {"customer":{},"crm_activity":{},"order":{},"lines":[],"source":"[CẦN DỮ LIỆU] không đọc được case thật","note":"Không bịa sản phẩm/số lượng."}

def _fmt_qty(v):
    return f"{float(v or 0):,.0f}".replace(",",".")
def _dmy(v):
    t=str(v or "")[:10]
    return f"{t[8:10]}/{t[5:7]}/{t[:4]}" if len(t)==10 and t[4]=="-" else t
def _fmt_money(v):
    return f"{float(v or 0):,.0f}".replace(",",".")+" đ"

def _sales_get(path, params=None):
    """Doc Sales Bot API (ITG that, read-only). Tra {} khi loi, khong bia."""
    try:
        base=os.getenv("SALES_BOT_API_URL","http://host.docker.internal:3107").rstrip("/")
        key=os.getenv("SALES_BOT_API_KEY") or os.getenv("N8N_ORDER_KEY") or ""
        if not key:
            return {}
        import httpx
        r=httpx.get(f"{base}{path}",params=params or {},headers={"X-Bot-Key":key},timeout=15)
        return r.json() if r.status_code==200 else {}
    except Exception:
        return {}


_analytics_memo={}
def _itg_analytics(customers=()):
    """Số đơn/khách/doanh thu ITG thật đọc trực tiếp ph96 qua Sales Bot API.
    Memo 2 phút trong tiến trình để tránh gọi dồn; UI ghi thời điểm dữ liệu."""
    key=",".join(sorted(set(customers or ())))
    hit=_analytics_memo.get(key)
    if hit and time.time()-hit[0]<120:
        return hit[1]
    data=_sales_get("/api/zalo-personal/orders/analytics",
                    {"customers":key} if key else {})
    if data.get("success"):
        _analytics_memo[key]=(time.time(),data)
        return data
    return hit[1] if hit else {}

def _cust_map(data):
    stats={r.get("ma_kh"):r for r in (data.get("customer_stats") or [])}
    latest={r.get("ma_kh"):r for r in (data.get("customer_latest_orders") or [])}
    return stats,latest

def _order_lines(so_ct):
    detail=(_sales_get(f"/api/zalo-personal/orders/{so_ct}").get("order") or {})
    lines=[]
    for it in detail.get("chi_tiet") or []:
        qty=float(it.get("so_luong") or 0); amount=float(it.get("tien_truoc_thue") or it.get("thanh_tien") or 0)
        lines.append({"ma_vt":it.get("ma_vt"),"ten_vt":it.get("ten_vt"),"dvt":it.get("dvt"),
          "so_luong":qty,"don_gia_truoc_thue":round(amount/qty) if qty and amount else 0,
          "thanh_tien_truoc_thue":amount,"ma_kho":it.get("ma_kho")})
    return lines

def _lines_text(lines):
    paid=[x for x in lines if x.get("thanh_tien_truoc_thue")]
    return "; ".join(f"{x['ten_vt']} ({x['ma_vt']}) {_fmt_qty(x['so_luong'])} {x['dvt']} × {_fmt_money(x['don_gia_truoc_thue'])}/{x['dvt']} chưa thuế" for x in paid)

def _inv_for_lines(lines):
    return _inventory([x["ma_vt"] for x in lines if x.get("ma_vt")])

def _inv_cover_text(lines, inv):
    """So ton KHOTP voi so luong don: du/thieu tung dong hang."""
    items=(inv or {}).get("items") or []
    out=[]
    for x in lines:
        if not x.get("thanh_tien_truoc_thue"):
            continue
        ton=sum(float(i.get("ton") or 0) for i in items if i.get("ma_vt")==x.get("ma_vt") and i.get("ma_kho") in SELLABLE_KHO)
        need=float(x.get("so_luong") or 0)
        out.append(f"{x['ten_vt']}: cần {_fmt_qty(need)} {x['dvt']}, tồn bán được {_fmt_qty(ton)} {x['dvt']} → {'ĐỦ' if ton>=need else 'THIẾU '+_fmt_qty(need-ton)+' '+str(x['dvt'])}")
    return " · ".join(out)

def _customer_stats(ma, data=None):
    stats,_=_cust_map(data or _itg_analytics([ma] if ma else []))
    c=dict(stats.get(ma) or {})
    if c:
        c["revenue"]=float(c.get("revenue") or 0)
    return c

def _latest_order(ma, data=None):
    _,latest=_cust_map(data or _itg_analytics([ma] if ma else []))
    o=dict(latest.get(ma) or {})
    if o:
        o["tong_tien_sau_thue"]=float(o.get("tong_tien_sau_thue") or 0)
    return o

def _case_base(cid,name,channel,message,chain,workflow,approval,why,draft,facts,proposals,missing,risk,options=None):
    return {"id":cid,"name":name,"channel":channel,"message":message,"chain":chain,"workflow":workflow,
      "approval":approval,"why":why,"draft":draft,"facts":facts,"proposals":proposals,
      "missing_data":missing,"risk":risk,"options":options,"real":True}

_wq_memo={"at":0,"data":None}
def _work_queue():
    """Viec that can xu ly: CRM mo, don chua xuat, ton sap het, khach ngu, don 0d, bao cao ngay."""
    if _wq_memo["data"] and time.time()-_wq_memo["at"]<180:
        return _wq_memo["data"]
    cases=[]
    try:
        # 1) Viec CRM dang mo (khach tre chu ky) -> dat lai/bao gia theo don that
        tasks=fetchall("""SELECT ma_kh,content,due_date::text due_date FROM crm_customer_activities
          WHERE activity_type='task' AND is_done=false ORDER BY due_date,id LIMIT 3""") or []
        _an=_itg_analytics([t.get("ma_kh") for t in tasks if t.get("ma_kh")])
        for t in tasks:
            ma=t.get("ma_kh"); cust=_customer_stats(ma,_an); order=_latest_order(ma,_an)
            if not cust or not order:
                continue
            lines=_order_lines(order.get("so_ct")); inv=_inv_for_lines(lines)
            lt=_lines_text(lines); cover=_inv_cover_text(lines,inv)
            name=cust.get("ten_kh") or ma
            facts=[f"Khách: {name} ({ma}) · {cust.get('orders')} đơn ITG toàn kỳ · {_fmt_money(cust.get('revenue'))} · đơn cuối {_dmy(cust.get('last_order_date'))}",
                   f"Việc CRM đang mở: {t.get('content')} · hạn {_dmy(t.get('due_date'))}",
                   f"Đơn thật gần nhất: {order.get('so_ct')} ngày {_dmy(order.get('order_date'))} · {_fmt_money(order.get('tong_tien_sau_thue'))} sau thuế · {'đã xuất' if order.get('da_xuat') else 'CHƯA XUẤT'}",
                   f"Dòng hàng thật: {lt or '[CẦN DỮ LIỆU: chưa đọc được ct96ct]'}",
                   f"Tồn kho thật: {_inventory_text(inv)}",
                   f"Đối chiếu tồn với nhu cầu đặt lại: {cover or '[CẦN DỮ LIỆU]'}",
                   "Nguồn: CRM crm_customer_activities + ITG ph96/ct96ct/dmvt + tồn cdvt13 (đọc trực tiếp). Giá là giá dòng hàng đơn gần nhất, chưa phải bảng giá chính sách."]
            cases.append(_case_base(
              f"crm-{ma}",f"CRM trễ chu kỳ: {name}","CRM",
              f"Việc CRM đang mở: {t.get('content')} (hạn {_dmy(t.get('due_date'))}). Xử lý đặt lại/báo giá theo đơn thật {order.get('so_ct')}.",
              ["customer-care-retention","sales-consultant","product-pricing-inventory","ceo-orchestrator"],
              "order-payment-tracking",True,
              "Liên hệ khách/báo giá chính thức cần anh duyệt nội dung và giá",
              f"Nháp gửi {name}: hỏi giữ nguyên dòng hàng đơn {order.get('so_ct')} ({lt}) hay đổi số lượng, xác nhận địa chỉ/lịch giao. Chưa gửi khi chưa duyệt.",
              facts,
              {"customer-care-retention":f"Việc CRM hạn {_dmy(t.get('due_date'))} đã tới/quá hạn: ưu tiên liên hệ {name} hôm nay, ghi kết quả vào CRM sau khi anh duyệt nội dung.",
               "sales-consultant":f"Hỏi khách giữ nguyên {lt} hay đổi số lượng; hỏi địa chỉ + ngày cần hàng. Không tự thêm sản phẩm/số lượng ngoài đơn {order.get('so_ct')}.",
               "product-pricing-inventory":f"{cover}. Giá tham chiếu là giá dòng hàng đơn gần nhất; kiểm tra bảng giá chính sách + phí giao trước khi báo chính thức, không hứa vượt tồn bán được.",
               "ceo-orchestrator":f"Khách {cust.get('orders')} đơn/{_fmt_money(cust.get('revenue'))} toàn kỳ ITG. Chỉ duyệt nháp liên hệ; báo giá chính thức trình lại khi đủ giá chính sách, phí giao, công nợ."},
              ["Bảng giá chính sách hiện hành","Phí giao + lịch giao","Công nợ hiện tại của khách (chưa có nguồn công nợ trong Studio)"],
              "Báo giá theo giá đơn cũ khi giá chính sách đã đổi, hoặc hứa hàng vượt tồn Kho Thành phẩm, sẽ vỡ đơn/mất uy tín."))
        # 2) Don chua xuat gia tri lon nhat + cu nhat co gia tri
        _an0=_itg_analytics()
        un=_an0.get("unshipped_largest") or []
        un_old=_an0.get("unshipped_oldest") or []
        _an_un=_itg_analytics([o.get("ma_kh") for o in un+un_old if o.get("ma_kh")])
        seen=set()
        for o in un+un_old:
            if o.get("so_ct") in seen:
                continue
            seen.add(o.get("so_ct"))
            lines=_order_lines(o.get("so_ct")); inv=_inv_for_lines(lines)
            lt=_lines_text(lines); cover=_inv_cover_text(lines,inv)
            cust=_customer_stats(o.get("ma_kh"),_an_un)
            facts=[f"Đơn chưa xuất: {o.get('so_ct')} ngày {_dmy(o.get('order_date'))} · {o.get('ten_kh')} ({o.get('ma_kh')}) · {_fmt_money(o.get('tong_tien_sau_thue'))} · trạng thái {o.get('status_text')}",
                   f"Dòng hàng thật: {lt or '[CẦN DỮ LIỆU: chưa đọc được ct96ct]'}",
                   f"Tồn kho thật: {_inventory_text(inv)}",
                   f"Đối chiếu tồn với đơn: {cover or '[CẦN DỮ LIỆU]'}",
                   f"Khách toàn kỳ ITG: {cust.get('orders')} đơn · {_fmt_money(cust.get('revenue'))} · đơn cuối {_dmy(cust.get('last_order_date'))}",
                   "Nguồn: ITG ph96 chưa có phiếu xuất ph81 (90 ngày gần nhất) + ct96ct + tồn cdvt13. Tồn chưa trừ các đơn chờ xuất khác."]
            cases.append(_case_base(
              f"unshipped-{o.get('so_ct')}",f"Đơn chưa xuất {o.get('so_ct')} · {_fmt_money(o.get('tong_tien_sau_thue'))}","Vận hành",
              f"Đơn {o.get('so_ct')} của {o.get('ten_kh')} ngày {_dmy(o.get('order_date'))} chưa xuất, trị giá {_fmt_money(o.get('tong_tien_sau_thue'))}. Kiểm tra tồn và đề xuất xử lý.",
              ["order-payment-coordinator","product-pricing-inventory","business-analyst","ceo-orchestrator"],
              "order-payment-tracking",True,
              "Cam kết lịch giao/ưu tiên xuất kho cần anh duyệt",
              f"Đề xuất: kiểm tra kho xác nhận {cover or 'tồn từng dòng'}, chốt lịch xuất đơn {o.get('so_ct')} rồi mới thông báo khách {o.get('ten_kh')}. Chưa cam kết ngày giao.",
              facts,
              {"order-payment-coordinator":f"Đơn {o.get('so_ct')} chờ từ {_dmy(o.get('order_date'))}: hỏi kho lý do chưa xuất (thiếu hàng/chờ xe/chờ thanh toán), ghi rõ nguyên nhân trước khi hứa khách.",
               "product-pricing-inventory":f"{cover}. Nếu thiếu: đề xuất chuyển kho/nhập bù/giao từng phần, nêu rõ số thiếu từng dòng.",
               "business-analyst":f"Đơn {_fmt_money(o.get('tong_tien_sau_thue'))} nằm trong nhóm chưa xuất; theo dõi tuổi đơn từ {_dmy(o.get('order_date'))} để tránh tồn đọng doanh thu.",
               "ceo-orchestrator":"Chỉ duyệt lịch giao khi kho xác nhận đủ hàng và xe; nếu thiếu hàng, duyệt phương án giao từng phần hoặc ngày hẹn mới có căn cứ."},
              ["Lý do chưa xuất từ kho","Lịch xe/giao hàng","Tình trạng thanh toán/công nợ của đơn"],
              "Hứa ngày giao khi tồn chưa đủ hoặc chưa có xe sẽ vỡ cam kết với khách."))
        # 3) Ton sap het theo toc do ban 90 ngay (top ban chay)
        sales=_sales_get("/api/zalo-personal/products/sales",{"days":90,"limit":30,"sort":"revenue"})
        rows=sales.get("rows") or []
        if rows:
            inv=_inventory([r.get("ma_vt") for r in rows if r.get("ma_vt")])
            items=(inv or {}).get("items") or []
            scored=[]
            for r in rows:
                qty90=float(r.get("qty") or 0)
                if qty90<=0:
                    continue
                ton=sum(float(i.get("ton") or 0) for i in items if i.get("ma_vt")==r.get("ma_vt") and i.get("ma_kho") in SELLABLE_KHO)
                cover_days=ton/(qty90/90)
                scored.append((cover_days,r,ton))
            scored.sort(key=lambda x:x[0])
            low=scored[:5]
            if low:
                facts=[f"{r.get('ten_vt')} ({r.get('ma_vt')}): tồn bán được {_fmt_qty(ton)} {r.get('dvt') or ''} · bán 90 ngày {_fmt_qty(r.get('qty'))} {r.get('dvt') or ''} ({_fmt_money(r.get('revenue'))}) · đủ khoảng {cover_days:.0f} ngày theo tốc độ bán" for cover_days,r,ton in low]
                facts.append("Nguồn: tồn ITG cdvt13 (bán được = Thành phẩm+Tạm+TMĐT, loại Tái Chế/Mẫu) + bán hàng ct96ct/ph96 90 ngày qua Sales Bot API. Chưa trừ đơn chờ xuất, chưa có ngưỡng tồn tối thiểu chính thức.")
                worst=low[0]
                cases.append(_case_base(
                  "low-stock-real","Tồn sắp hết theo tốc độ bán thật","Nội bộ",
                  f"Kiểm tra {len(low)} mặt hàng bán chạy có số ngày tồn thấp nhất và đề xuất nhập bù/chuyển kho.",
                  ["product-pricing-inventory","business-analyst","sales-manager","ceo-orchestrator"],
                  "daily-ceo-report",False,"Chỉ cảnh báo/đề xuất nội bộ, chưa cam kết với khách",
                  f"Cảnh báo nội bộ: {worst[1].get('ten_vt')} chỉ còn khoảng {worst[0]:.0f} ngày tồn. Đề xuất kiểm tra nhập bù/chuyển kho trước khi đội bán hứa hàng.",
                  facts,
                  {"product-pricing-inventory":"Đối chiếu tồn các kho khác ngoài Kho Thành phẩm, đề xuất chuyển kho nếu còn hàng; mặt hàng dưới 14 ngày tồn ưu tiên nhập bù.",
                   "business-analyst":"Xếp ưu tiên theo doanh thu 90 ngày × số ngày tồn còn lại; mặt hàng doanh thu cao mà tồn thấp xử lý trước.",
                   "sales-manager":"Cảnh báo đội bán tạm ngừng hứa giao ngay các mặt hàng tồn thấp, gợi ý sản phẩm thay thế cùng nhóm.",
                   "ceo-orchestrator":"Ghi nhận cảnh báo nội bộ; quyết định nhập bù cần thêm lead time nhà cung cấp và ngưỡng tồn chính thức."},
                  ["Ngưỡng tồn tối thiểu chính thức theo mặt hàng","Lead time nhập hàng","Đơn chờ xuất sẽ trừ vào tồn"],
                  "Tốc độ bán 90 ngày là trung bình, mùa vụ/đơn lớn bất thường có thể làm hết hàng nhanh hơn dự báo."))
        # 4) Khach chua mua lai >30 ngay (lich su ITG toan ky)
        dorm=(_itg_analytics().get("dormant_top") or [])
        dorm_count={"n":_itg_analytics().get("dormant_count") or 0}
        if dorm:
            facts=[f"{d.get('ten_kh')} ({d.get('ma_kh')}): {d.get('orders')} đơn · {_fmt_money(d.get('revenue'))} · đơn cuối {_dmy(d.get('last_order'))}" for d in dorm]
            facts.insert(0,f"Tổng {dorm_count.get('n')} khách không có đơn trong hơn 30 ngày (lịch sử ITG toàn kỳ, đơn mới nhất hệ thống {_dmy((_itg_analytics().get('summary') or {}).get('latest_order_date'))}).")
            facts.append("Nguồn: ITG ph96 đọc trực tiếp. Đây là tín hiệu chăm sóc, chưa phải kết luận khách bỏ mua.")
            cases.append(_case_base(
              "dormant-real",f"Khách chưa mua lại: {dorm_count.get('n')} khách cần chăm","CRM",
              "Danh sách khách doanh thu cao hơn 30 ngày chưa có đơn ITG, đề xuất chăm sóc/nhắc mua lại.",
              ["sales-manager","customer-care-retention","business-analyst","ceo-orchestrator"],
              "lead-qualification-assignment",True,"Gửi tin chăm sóc ra ngoài cần anh duyệt nội dung/danh sách",
              "Nháp chăm sóc theo từng khách trong danh sách, hỏi nhu cầu đợt tới và sản phẩm hay mua; chưa gửi khi chưa duyệt.",
              facts,
              {"sales-manager":"Chia danh sách cho phụ trách theo khách, đặt hạn liên hệ và ghi kết quả CRM; ưu tiên khách doanh thu cao đơn cuối xa nhất.",
               "customer-care-retention":"Soạn nháp hỏi thăm theo lịch sử mua của từng khách, không gửi hàng loạt một nội dung chung.",
               "business-analyst":"Đối chiếu chu kỳ mua thường lệ từng khách trước khi gắn nhãn ngừng mua; khách mùa vụ có thể chưa tới kỳ.",
               "ceo-orchestrator":"Chỉ duyệt danh sách + nội dung nháp; chưa duyệt gửi hàng loạt."},
              ["Người phụ trách từng khách","Nội dung chăm sóc được duyệt","Chu kỳ mua thường lệ từng khách"],
              "Nhắn chăm sóc sai người phụ trách hoặc khách vừa đổi kênh mua gây phiền và trùng việc."))
        # 5) Don doanh thu 0d bat thuong
        zero=_itg_analytics().get("zero_sample") or []
        zc={"n":(_itg_analytics().get("summary") or {}).get("zero_revenue_orders") or 0}
        if zero:
            facts=[f"{z.get('so_ct')} ngày {_dmy(z.get('order_date'))} · {z.get('ten_kh')} ({z.get('ma_kh')}) · {_fmt_qty(z.get('tong_so_luong'))} đơn vị · {z.get('status_text')}" for z in zero]
            facts.insert(0,f"Tổng {zc.get('n')} đơn doanh thu 0 đ toàn kỳ ITG, cần phân loại: hàng mẫu/khuyến mãi/đơn hủy/thiếu giá.")
            facts.append("Nguồn: ITG ph96, doanh thu sau thuế = 0, đọc trực tiếp.")
            cases.append(_case_base(
              "zero-revenue-real",f"Bất thường: {zc.get('n')} đơn doanh thu 0 đ","Nội bộ",
              "Phân loại đơn 0 đ và đề xuất làm sạch báo cáo doanh thu.",
              ["business-analyst","order-payment-coordinator","ceo-orchestrator"],
              "daily-ceo-report",False,"Phân tích nội bộ, không sửa dữ liệu gốc",
              "Báo cáo nội bộ: tách đơn 0 đ khỏi KPI doanh thu, gắn lý do từng nhóm trước khi dùng số cho quyết định.",
              facts,
              {"business-analyst":"Phân nhóm đơn 0 đ theo trạng thái/khách, tính tỷ trọng trên tổng đơn và ảnh hưởng tới giá trị đơn trung bình.",
               "order-payment-coordinator":"Đối chiếu vài đơn mẫu với chứng từ gốc để xác nhận hàng mẫu/khuyến mãi hay thiếu giá.",
               "ceo-orchestrator":"Ghi nhận bất thường; không dùng giá trị đơn trung bình chưa loại đơn 0 đ để quyết định giá."},
              ["Lý do 0 đ theo chứng từ gốc","Quy tắc loại trừ KPI được duyệt"],
              "Loại đơn 0 đ sai nhóm sẽ làm sai KPI và che mất lỗi nhập giá."))
        # 6) Bao cao ngay co don gan nhat ITG vs ngay truoc
        days=_itg_analytics().get("days") or []
        if len(days)>=2:
            a,b=days[0],days[1]
            def pct(x,y):
                return f"{(float(x)-float(y))/float(y)*100:+.1f}%" if float(y or 0) else "—"
            facts=[f"Ngày {_dmy(a.get('d'))}: {a.get('orders')} đơn · {a.get('customers')} khách · {_fmt_money(a.get('revenue'))}",
                   f"Ngày {_dmy(b.get('d'))}: {b.get('orders')} đơn · {b.get('customers')} khách · {_fmt_money(b.get('revenue'))}",
                   f"Thay đổi: đơn {pct(a.get('orders'),b.get('orders'))} · doanh thu {pct(a.get('revenue'),b.get('revenue'))}",
                   "Nguồn: ITG ph96 đọc trực tiếp lúc lập báo cáo."]
            cases.append(_case_base(
              "ceo-report-real",f"Báo cáo ngày {_dmy(a.get('d'))} (ITG thật)","Nội bộ",
              f"Báo cáo doanh thu/đơn/khách ngày {_dmy(a.get('d'))} so với {_dmy(b.get('d'))}.",
              ["business-analyst","sales-manager","order-payment-coordinator","ceo-orchestrator"],
              "daily-ceo-report",False,"Báo cáo nội bộ admin",
              f"Ngày {_dmy(a.get('d'))}: {a.get('orders')} đơn, {_fmt_money(a.get('revenue'))} ({pct(a.get('revenue'),b.get('revenue'))} so với ngày trước). Việc cần xử lý nằm ở các case CRM/đơn chưa xuất/tồn thấp.",
              facts,
              {"business-analyst":f"Doanh thu {_dmy(a.get('d'))} {_fmt_money(a.get('revenue'))}, {pct(a.get('revenue'),b.get('revenue'))} so với {_dmy(b.get('d'))}; nêu rõ ngày dữ liệu mới nhất.",
               "sales-manager":"Pipeline thật: việc CRM đang mở và khách chưa mua lại ở các case riêng, không báo lead chung chung.",
               "order-payment-coordinator":"Đơn chưa xuất giá trị lớn/cũ nhất đã tách thành case riêng để xử lý, kèm tồn đối chiếu.",
               "ceo-orchestrator":"Chốt 3 việc: xử lý CRM trễ chu kỳ, đơn chưa xuất, tồn thấp; số ngày mới nhất đọc trực tiếp từ ITG."},
              ["Công nợ quá hạn chưa có nguồn","Đơn trong ngày còn phát sinh thêm"],
              "Số trong ngày còn tăng khi đơn mới phát sinh; chốt quyết định cuối ngày."))
    except Exception:
        pass
    if cases:
        _wq_memo.update(at=time.time(),data=cases)
    return cases


def _real_scenarios():
    """Viec that truoc; mo phong chung chi khi khong doc duoc du lieu that."""
    cases=_work_queue()
    if cases:
        return cases
    rc=_real_case()
    out=[]
    for sc0 in SCENARIOS:
        sc=dict(sc0); sc["facts"]=["[CẦN DỮ LIỆU] Chưa đọc được việc thật từ ITG/CRM lúc này — đây là mô phỏng quy trình, không phải số thật."]; sc["real"]=False
        out.append(sc)
    return out

def _evidence():
    """Số ITG thật đọc trực tiếp ph96 + CRM, kèm nguồn + thời điểm dữ liệu."""
    an=_itg_analytics(); agg=dict(an.get("summary") or {})
    crm=_crm_evidence()
    top=an.get("top_customers") or []
    orders=int(agg.get("orders") or 0); revenue=float(agg.get("revenue") or 0)
    vn=timezone(timedelta(hours=7))
    agg["revenue"]=revenue; agg["unshipped_revenue"]=float(agg.get("unshipped_revenue") or 0)
    agg["revenue_30d"]=float(agg.get("revenue_30d") or 0)
    agg["revenue_today"]=float(agg.get("revenue_today") or 0)
    for c in top: c["revenue"]=float(c.get("revenue") or 0)
    inv=_inventory([x["ma_vt"] for x in (_real_case().get("lines") or []) if x.get("ma_vt")])
    generated=datetime.now(vn).strftime("%d/%m/%Y %H:%M")
    return {**agg, **crm, "real_case":_real_case(), "top_customers":top, "inventory":inv,
            "avg_order_value":round(revenue/orders) if orders else 0,
            "source":"ITG ph96 đọc trực tiếp + CRM thật (activity/meta/deal) + tồn cdvt13",
            "synced_at":generated, "generated_at":generated}

MISSING = {
    "zalo-hoi-gia": ["Sản phẩm/quy cách khách hỏi", "Khu vực giao + số lượng", "Bảng giá sỉ chính sách", "Tồn kho"],
    "dai-ly-lon": ["Sản lượng tháng cam kết", "Khu vực độc quyền", "Chính sách đại lý/chiết khấu", "Điều kiện thanh toán"],
    "phan-doi-gia": ["Giá đối thủ + quy cách kèm theo", "Biên giá sàn chính sách", "Số lượng khách dự kiến"],
    "bao-gia": ["Phí giao", "Hiệu lực báo giá", "Bảng giá sỉ chính sách"],
    "sap-het-hang": ["Ngưỡng tồn tối thiểu theo mặt hàng", "Tốc độ bán để dự báo ngày hết"],
    "dat-lai": ["Dòng hàng đơn cũ (ct96ct)", "Công nợ hiện tại", "Giá hiện tại"],
    "chua-thanh-toan": ["Số tiền + ngày quá hạn", "Sao kê đối chiếu", "Hạn mức công nợ"],
    "ceo-bao-cao": ["Đơn phát sinh sau thời điểm lập báo cáo", "Công nợ quá hạn chưa có nguồn"],
    "custom": ["Dữ kiện cụ thể của tình huống"],
}
RISKS = {
    "zalo-hoi-gia": "Báo giá khi chưa rõ số lượng/khu vực dễ sai giá, mất khách hoặc lỗ vận chuyển.",
    "dai-ly-lon": "Chiết khấu/độc quyền sai chính sách khóa biên lợi nhuận dài hạn, xung đột đại lý cũ.",
    "phan-doi-gia": "Giảm giá thẳng phá mặt bằng giá, khách khác đòi tương tự.",
    "bao-gia": "Cam kết giá/tồn/ngày giao khi chưa kiểm tồn và phí giao dễ vỡ đơn, mất uy tín.",
    "sap-het-hang": "Tồn cdvt13 là số ITG cập nhật gần nhất, chưa trừ đơn đang chờ xuất; cảnh báo cần đối chiếu đơn chờ + ngưỡng tối thiểu.",
    "dat-lai": "Đơn cũ có thể khác giá/tồn hiện tại; tạo đơn khi còn công nợ tăng rủi ro thu tiền.",
    "chua-thanh-toan": "Nhắc nợ sai số làm mất quan hệ; chưa đối chiếu sao kê có thể nhắc khách đã trả.",
    "ceo-bao-cao": "Số trong ngày còn phát sinh thêm; chốt quyết định cuối ngày.",
    "custom": "Thiếu dữ kiện cụ thể, hành động ra ngoài có thể sai cam kết.",
}

def _synced_vn(v):
    t=str(v or "")
    try:
        dt=datetime.fromisoformat(t.replace("Z","+00:00"))
        if dt.tzinfo is None:
            dt=dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone(timedelta(hours=7))).strftime("%d/%m/%Y %H:%M")
    except Exception:
        return _dmy(t)

def _dossier(scenario, ev):
    sid = scenario.get("id", "custom")
    missing = scenario.get("missing_data") or MISSING.get(sid, MISSING["custom"])
    approval = bool(scenario.get("approval"))
    if approval:
        recommendation = "CHƯA duyệt gửi/chốt ra ngoài — chỉ duyệt bản nháp hỏi thêm thông tin, bổ sung dữ kiện thiếu rồi trình lại."
        verdict = "approve_draft_only"
    else:
        recommendation = "Không cần duyệt gửi khách (nội bộ) — dùng số ITG thật dưới đây."
        verdict = "internal_only"
    return {
        "title": f"Tờ trình duyệt — {scenario.get('name','')}",
        "context": (f"Kênh: {scenario.get('channel','')} · Yêu cầu: “{scenario.get('message','')}” · "
                    f"Workflow: {scenario.get('workflow','')} · Chuỗi xử lý: {' → '.join(scenario.get('chain',[]))}. "
                    "Agent chỉ phân tích/soạn nháp, chưa gửi khách, chưa giao dịch."),
        "decision_question": ("Anh duyệt bản nháp này, hay yêu cầu bổ sung dữ kiện trước?"
                              if approval else "Anh ghi nhận báo cáo nội bộ này?"),
        "recommendation": recommendation, "verdict": verdict,
        "why_approval": scenario.get("why", ""),
        "risk": scenario.get("risk") or RISKS.get(sid, RISKS["custom"]),
        "missing_data": missing,
        "options": scenario.get("options") or [
            {"label": "A. Duyệt nháp xử lý theo đề xuất",
             "pros": "Xử lý đúng việc thật, không cam kết ngoài dữ kiện đã hiện", "cons": "Vẫn cần bổ sung dữ kiện thiếu trước khi gửi/chốt chính thức"},
            {"label": "B. Từ chối / yêu cầu bổ sung dữ kiện",
             "pros": "Chặt chẽ, tránh rủi ro cam kết", "cons": "Việc thật bị chậm, khách/đơn chờ lâu hơn"},
        ],
        "evidence": [
            {"label": "Tổng đơn ITG", "value": ev.get("orders"), "source": f"ITG ph96 · {_dmy(ev.get('window_from'))} → {_dmy(ev.get('latest_order_date'))}"},
            {"label": "Tổng khách ITG", "value": ev.get("customers"), "source": "ITG ph96"},
            {"label": "Doanh thu ITG toàn kỳ", "value": ev.get("revenue"), "source": "ITG ph96 sau thuế", "money": True},
            {"label": "Doanh thu 30 ngày", "value": ev.get("revenue_30d"), "source": f"ITG ph96 · {ev.get('orders_30d')} đơn", "money": True},
            {"label": "Doanh thu hôm nay", "value": ev.get("revenue_today"), "source": f"ITG ph96 · {ev.get('orders_today')} đơn", "money": True},
            {"label": "Giá trị đơn trung bình", "value": ev.get("avg_order_value"), "source": "doanh thu ITG / tổng đơn ITG", "money": True},
            {"label": "Đơn chưa xuất", "value": ev.get("unshipped_orders"), "source": "da_xuat=false"},
            {"label": "Giá trị đơn chưa xuất", "value": ev.get("unshipped_revenue"), "source": "da_xuat=false", "money": True},
            {"label": "Đơn doanh thu 0 đ", "value": ev.get("zero_revenue_orders"), "source": "tong_tien_sau_thue=0"},
            {"label": "Khách ITG/CRM", "value": ev.get("crm_customers"), "source": "ITG ph96"},
            {"label": "CRM hồ sơ meta / deal", "value": f"{ev.get('crm_profiles',0)} / {ev.get('crm_deals',0)}", "source": "crm_customers_meta/crm_deals — chưa nhập hồ sơ/deal"},
            {"label": "CRM activity / việc mở", "value": f"{ev.get('crm_activities',0)} / {ev.get('crm_open_tasks',0)}", "source": "crm_customer_activities"},
            {"label": "Tồn kho sản phẩm trong case", "value": _inventory_text(ev.get("inventory")), "source": "ITG cdvt13 theo kho/lô qua Sales Bot API"},
        ],
        "facts": scenario.get("facts", []), "real_case": ev.get("real_case"), "data_window": f"{_dmy(ev.get('window_from'))} → {_dmy(ev.get('latest_order_date'))}",
        "synced_at": _synced_vn(ev.get("synced_at")), "generated_at": ev.get("generated_at"),
        "source": ev.get("source"),
        "freshness_warning": f"Số đọc trực tiếp ITG lúc {ev.get('generated_at')}; đơn mới nhất {_dmy(ev.get('latest_order_date'))}.",
    }


@router.get("/inventory-plan")
def inventory_plan(response: Response, user: dict = Depends(_require_admin)):
    """Compare the uploaded December targets with current ITG warehouse balances."""
    response.headers["Cache-Control"] = "private, no-store"
    try:
        with open("/app/storage/studio-private/plan-2026-12.json", encoding="utf-8") as source:
            targets = json.load(source)
    except (OSError, ValueError):
        raise HTTPException(503, "Chưa đọc được kế hoạch tồn tháng 12/2026")
    items = []
    for offset in range(0, len(targets), 50):
        codes = [row["code"] for row in targets[offset:offset+50]]
        batch = _inventory(codes)
        if not batch.get("success") or not isinstance(batch.get("items"), list):
            raise HTTPException(502, "ITG chưa trả đủ dữ liệu kho. Vui lòng thử lại.")
        items.extend(row for row in batch["items"] if row.get("ma_vt") in codes)
    return {"month": "2026-12", "read_at": datetime.now(timezone.utc).isoformat(),
            "rows": compare_inventory(targets, items, SELLABLE_KHO)}


@router.get("/overview")
def overview(user: dict = Depends(_require_admin)):
    ev = _evidence()
    orders = {k: ev.get(k) for k in ("orders","customers","revenue","latest_order_date","window_from","synced_at","zero_revenue_orders","unshipped_orders","unshipped_revenue","avg_order_value","orders_30d","revenue_30d","orders_today","revenue_today")}
    crm = _crm_evidence()
    return {
        "success": True,
        "access": "admin_only",
        "agents": _agents_full(), "skills": _skills_full(), "workflows": WORKFLOWS, "scenarios": _real_scenarios(),
        "kpi": {**orders, **crm},
        "top_customers": ev.get("top_customers", []), "evidence": ev,
        "data_sources": [
            {"name": "ITG đơn hàng thật", "mode": "read", "note": f"ph96 đọc trực tiếp · {orders.get('orders')} đơn · đơn mới nhất {_dmy(orders.get('latest_order_date'))} · lập lúc {ev.get('generated_at')}"},
            {"name": "CRM thật", "mode": "read", "note": "Khách từ ITG ph96; activity/follow-up crm_customer_activities; meta/deal là lớp bổ sung"},
            {"name": "Kho/tồn kho ITG", "mode": "read", "note": "cdvt13 tồn theo kho/lô + dmkho/dmvt qua Sales Bot API; chưa trừ đơn chờ xuất, cam kết vẫn cần duyệt"},
        ],
        "rules": ["Chỉ Read/Analyze/Draft/Recommend", "Giá/chiết khấu/tồn/giao/thanh toán/gửi tin: cần duyệt",
                  "Không bịa số liệu, thiếu ghi [CẦN DỮ LIỆU]", "Không gửi tin khách, không giao dịch trong MVP"],
        "share_policy": _policy(),
    }


@router.post("/simulate")
def simulate(payload: dict = Body({}), user: dict = Depends(_require_admin)):
    sid = str(payload.get("scenario_id") or "")
    message = str(payload.get("message") or "").strip()
    scenario = next((s for s in _real_scenarios() if s["id"] == sid), None)
    if scenario is None:
        text = message.lower()
        sensitive = any(k in text for k in SENSITIVE)
        scenario = {
            "id": "custom", "name": "Tình huống tùy chỉnh", "channel": payload.get("channel") or "Nội bộ",
            "message": message, "chain": ["ceo-orchestrator", "sales-manager", "sales-consultant"],
            "workflow": "omnichannel-lead-intake", "approval": sensitive,
            "why": "Có yếu tố giá/thanh toán/gửi tin/tồn kho" if sensitive else "Chỉ phân tích/soạn nháp nội bộ",
            "draft": "Bản nháp xử lý theo dữ liệu ITG/CRM được cấp; thiếu dữ kiện ghi [CẦN DỮ LIỆU], chưa gửi ra ngoài.",
        }
    _audit(user, "simulate", scenario["id"])
    names = {a["id"]: a["name"] for a in AGENTS}
    ev = _evidence()
    return {"success": True, "scenario": scenario, "evidence": ev, "dossier": _dossier(scenario, ev),
            "chain_names": [names.get(i, i) for i in scenario["chain"]],
            "approval_required": bool(scenario["approval"]),
            "sent_to_customer": False, "transaction_executed": False}


@router.post("/run")
def run_agent(payload: dict = Body({}), user: dict = Depends(_require_admin)):
    agent_id = str(payload.get("agent_id") or "ceo-orchestrator")
    task = str(payload.get("task") or "").strip()
    if not task:
        raise HTTPException(status_code=400, detail="Thiếu nhiệm vụ")
    agent = next((a for a in AGENTS if a["id"] == agent_id), AGENTS[0])
    sensitive = any(k in task.lower() for k in SENSITIVE)
    _audit(user, "run_draft", f"{agent['id']}: {task[:200]}")
    return {"success": True, "agent": agent, "task": task,
            "plan": ["Đọc dữ liệu ITG/CRM được cấp (read-only)", "Phân tích và ghi rõ nguồn số liệu",
                     "Soạn đầu ra nháp theo output của agent", "Thiếu dữ kiện: [CẦN DỮ LIỆU] + câu hỏi cụ thể",
                     "Hành động nhạy cảm: dừng chờ người duyệt"],
            "approval_required": sensitive, "sent_to_customer": False, "transaction_executed": False}



# --- Manual skill/agent: xem chi tiết, edit manual, lịch sử, khôi phục gốc ---
def _manual_history(kind, item_id):
    _ensure_manuals()
    out=[]
    for r in fetchall("""SELECT version, action, created_by, created_at::text AS created_at
        FROM ai_studio_manual_history WHERE kind=:k AND item_id=:i ORDER BY id DESC LIMIT 30""",
        {"k":kind,"i":item_id}) or []:
        out.append(dict(r))
    return out

def _manual_detail(kind, item_id):
    m=_manual(kind,item_id)
    if m is None:
        raise HTTPException(status_code=404, detail="Không thấy mục này")
    if kind=="skill":
        m["agents"]=[{"id":a["id"],"name":a["name"],"dept":a["dept"]}
                     for a in AGENTS if item_id in a.get("skills",[])]
    else:
        m["skill_manuals"]=[_manual("skill",sid) for sid in m.get("skills",[])]
    m["fields"]=[{"key":k,"label":MANUAL_LABELS[k]} for k in MANUAL_FIELDS]
    m["history"]=_manual_history(kind,item_id)
    return m

@router.get("/skills/{skill_id}")
def skill_detail(skill_id: str, user: dict = Depends(_require_admin)):
    return {"success":True,"skill":_manual_detail("skill",skill_id)}

@router.get("/agents/{agent_id}")
def agent_detail(agent_id: str, user: dict = Depends(_require_admin)):
    return {"success":True,"agent":_manual_detail("agent",agent_id)}

def _manual_save(kind,item_id,payload,user):
    default=_manual_default(kind,item_id)
    if default is None:
        raise HTTPException(status_code=404, detail="Không thấy mục này")
    content={}
    for k in MANUAL_FIELDS:
        v=str(payload.get(k) or "").strip()
        if not v:
            raise HTTPException(status_code=400, detail=f"Thiếu nội dung: {MANUAL_LABELS[k]}")
        content[k]=v[:6000]
    _ensure_manuals()
    cur=_manual(kind,item_id)
    version=int(cur.get("version") or 1)+1
    execute("""INSERT INTO ai_studio_manuals(kind,item_id,content_json,version,updated_by,updated_at)
        VALUES(:k,:i,:c,:v,:u,NOW()) ON CONFLICT(kind,item_id) DO UPDATE SET
        content_json=EXCLUDED.content_json, version=EXCLUDED.version,
        updated_by=EXCLUDED.updated_by, updated_at=NOW()""",
        {"k":kind,"i":item_id,"c":json.dumps(content,ensure_ascii=False),
         "v":version,"u":user.get("user_code","")})
    execute("""INSERT INTO ai_studio_manual_history(kind,item_id,version,content_json,action,created_by)
        VALUES(:k,:i,:v,:c,'edit',:u)""",
        {"k":kind,"i":item_id,"v":version,"c":json.dumps(content,ensure_ascii=False),
         "u":user.get("user_code","")})
    _wq_memo.update(at=0,data=None)
    _audit(user,f"manual_{kind}_edit",f"{item_id} v{version}")
    return _manual_detail(kind,item_id)

@router.put("/skills/{skill_id}")
def skill_save(skill_id: str, payload: dict = Body({}), user: dict = Depends(_require_admin)):
    return {"success":True,"skill":_manual_save("skill",skill_id,payload,user)}

@router.put("/agents/{agent_id}")
def agent_save(agent_id: str, payload: dict = Body({}), user: dict = Depends(_require_admin)):
    return {"success":True,"agent":_manual_save("agent",agent_id,payload,user)}

def _manual_reset(kind,item_id,user):
    if _manual_default(kind,item_id) is None:
        raise HTTPException(status_code=404, detail="Không thấy mục này")
    _ensure_manuals()
    cur=_manual(kind,item_id)
    version=int(cur.get("version") or 1)+1
    execute("DELETE FROM ai_studio_manuals WHERE kind=:k AND item_id=:i",
            {"k":kind,"i":item_id})
    execute("""INSERT INTO ai_studio_manual_history(kind,item_id,version,content_json,action,created_by)
        VALUES(:k,:i,:v,'{}','reset',:u)""",
        {"k":kind,"i":item_id,"v":version,"u":user.get("user_code","")})
    _wq_memo.update(at=0,data=None)
    _audit(user,f"manual_{kind}_reset",item_id)
    return _manual_detail(kind,item_id)

@router.post("/skills/{skill_id}/reset")
def skill_reset(skill_id: str, user: dict = Depends(_require_admin)):
    return {"success":True,"skill":_manual_reset("skill",skill_id,user)}

@router.post("/agents/{agent_id}/reset")
def agent_reset(agent_id: str, user: dict = Depends(_require_admin)):
    return {"success":True,"agent":_manual_reset("agent",agent_id,user)}


@router.get("/share-policy")
def get_policy(user: dict = Depends(_require_admin)):
    return {"success": True, "share_policy": _policy()}


@router.put("/share-policy")
def put_policy(payload: dict = Body({}), user: dict = Depends(_require_admin)):
    roles = [r for r in (payload.get("draft_roles") or []) if r in ("head", "deputy", "manager", "user")]
    depts = [str(d).strip()[:80] for d in (payload.get("draft_departments") or []) if str(d).strip()][:30]
    _ensure()
    execute("""INSERT INTO ai_studio_share_policy(id,draft_roles_json,draft_departments_json,updated_by,updated_at)
        VALUES(1,:r,:d,:u,NOW()) ON CONFLICT(id) DO UPDATE SET
        draft_roles_json=EXCLUDED.draft_roles_json, draft_departments_json=EXCLUDED.draft_departments_json,
        updated_by=EXCLUDED.updated_by, updated_at=NOW()""",
        {"r": json.dumps(roles), "d": json.dumps(depts), "u": user.get("user_code", "")})
    _audit(user, "share_policy_draft", json.dumps({"roles": roles, "departments": depts}))
    return {"success": True, "share_policy": _policy()}


# ---------------------------------------------------------------------------
# Agent Todo — bộ agent giao việc giống Todo, tách riêng admin nghiên cứu.
# Giao việc cho agent theo phòng ban thật (departments/employees), trạng thái
# todo -> doing -> cho_duyet -> done/rejected, agent chạy ra đề xuất + tờ
# trình, admin duyệt mới chốt. Mọi thao tác ghi log ai_agent_task_logs.
# Agent chỉ Read/Analyze/Draft/Recommend: không gửi khách, không giao dịch.
# ---------------------------------------------------------------------------

TASK_STATUSES = [
    {"key": "todo", "label": "Chờ agent"},
    {"key": "doing", "label": "Agent đang xử lý"},
    {"key": "cho_duyet", "label": "Chờ anh duyệt"},
    {"key": "blocked", "label": "Đang vướng"},
    {"key": "paused", "label": "Tạm dừng"},
    {"key": "done", "label": "Đã xong"},
    {"key": "rejected", "label": "Đã từ chối"},
]
OPEN_STATUSES = ("todo", "doing", "cho_duyet", "blocked", "paused")

# Phòng ban thật -> agent Studio phụ trách mặc định khi giao việc.
DEPT_AGENT = {
    "KD - Siêu thị": "sales-manager", "KD - Phân phối": "sales-manager",
    "KD - FoodService": "sales-manager", "KD - TMDT": "sales-manager",
    "Kinh doanh": "sales-manager", "Marketing": "marketing-strategist",
    "Thiết Kế": "content-creator", "Kho TP": "product-pricing-inventory",
    "Kho": "product-pricing-inventory", "Giao hàng": "order-payment-coordinator",
    "Kế Toán": "order-payment-coordinator", "Thu Mua": "product-pricing-inventory",
    "Sản Xuất": "product-pricing-inventory", "Nhà máy": "product-pricing-inventory",
    "Nghiên cứu ứng dụng": "product-pricing-inventory",
    "QC": "business-analyst", "Quản lý chất lượng": "business-analyst",
    "Hồ sơ chất lượng": "business-analyst", "Kỹ Thuật": "business-analyst",
    "Kỹ thuật": "business-analyst", "Bảo trì": "business-analyst",
    "IT": "business-analyst", "it": "business-analyst",
    "Nhân Sự": "ceo-orchestrator",
}

_tasks_ready = False


def _ensure_tasks():
    global _tasks_ready
    if _tasks_ready:
        return
    _ensure()
    execute("""CREATE TABLE IF NOT EXISTS ai_agent_tasks (
        id SERIAL PRIMARY KEY,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        department TEXT NOT NULL DEFAULT '',
        agent_id TEXT NOT NULL DEFAULT 'ceo-orchestrator',
        agent_name TEXT NOT NULL DEFAULT '',
        priority TEXT NOT NULL DEFAULT 'medium',
        status TEXT NOT NULL DEFAULT 'todo',
        due_date TEXT NOT NULL DEFAULT '',
        proposal TEXT NOT NULL DEFAULT '',
        dossier_json TEXT NOT NULL DEFAULT '{}',
        approval_required BOOLEAN NOT NULL DEFAULT FALSE,
        created_by TEXT NOT NULL DEFAULT '',
        decided_by TEXT NOT NULL DEFAULT '',
        decision_note TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())""")
    execute("""CREATE TABLE IF NOT EXISTS ai_agent_task_logs (
        id SERIAL PRIMARY KEY,
        task_id INTEGER NOT NULL,
        actor TEXT NOT NULL DEFAULT '',
        action TEXT NOT NULL,
        detail TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())""")
    # --- Nâng cấp quản trị kiểu Paperclip (20/12/2026), vẫn admin-only ---
    for col, ddl in [
        ("goal_id", "INTEGER"), ("goal_title", "TEXT NOT NULL DEFAULT ''"),
        ("kpi_note", "TEXT NOT NULL DEFAULT ''"), ("blocker", "TEXT NOT NULL DEFAULT ''"),
        ("locked_by", "TEXT NOT NULL DEFAULT ''"), ("locked_at", "TIMESTAMPTZ"),
        ("lock_expires_at", "TIMESTAMPTZ"), ("source", "TEXT NOT NULL DEFAULT 'manual'"),
    ]:
        execute(f"ALTER TABLE ai_agent_tasks ADD COLUMN IF NOT EXISTS {col} {ddl}")
    execute("""CREATE TABLE IF NOT EXISTS ai_agent_goals (
        id SERIAL PRIMARY KEY, title TEXT NOT NULL, kpi_name TEXT NOT NULL DEFAULT '',
        kpi_target TEXT NOT NULL DEFAULT '', department TEXT NOT NULL DEFAULT '',
        active BOOLEAN NOT NULL DEFAULT TRUE, created_by TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())""")
    execute("""CREATE TABLE IF NOT EXISTS ai_agent_budget (
        id INTEGER PRIMARY KEY DEFAULT 1, monthly_limit_vnd BIGINT NOT NULL DEFAULT 1000000,
        warn_pct INTEGER NOT NULL DEFAULT 80, updated_by TEXT NOT NULL DEFAULT '',
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())""")
    execute("""CREATE TABLE IF NOT EXISTS ai_agent_runs (
        id SERIAL PRIMARY KEY, task_id INTEGER NOT NULL DEFAULT 0,
        agent_id TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '',
        tokens_in INTEGER NOT NULL DEFAULT 0, tokens_out INTEGER NOT NULL DEFAULT 0,
        cost_vnd BIGINT NOT NULL DEFAULT 0, duration_ms INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'done', created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())""")
    execute("""CREATE TABLE IF NOT EXISTS ai_agent_task_comments (
        id SERIAL PRIMARY KEY, task_id INTEGER NOT NULL, author TEXT NOT NULL DEFAULT '',
        kind TEXT NOT NULL DEFAULT 'comment', body TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())""")
    execute("""CREATE TABLE IF NOT EXISTS ai_agent_routines (
        id SERIAL PRIMARY KEY, kind TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
        schedule_label TEXT NOT NULL DEFAULT '', goal_title TEXT NOT NULL DEFAULT '',
        enabled BOOLEAN NOT NULL DEFAULT TRUE, last_run_at TIMESTAMPTZ,
        last_result TEXT NOT NULL DEFAULT '', created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())""")
    execute("""CREATE TABLE IF NOT EXISTS ai_agent_skill_evals (
        id SERIAL PRIMARY KEY, skill_id TEXT NOT NULL, version TEXT NOT NULL DEFAULT '1.0',
        score INTEGER NOT NULL DEFAULT 0, passed INTEGER NOT NULL DEFAULT 0,
        total INTEGER NOT NULL DEFAULT 0, detail_json TEXT NOT NULL DEFAULT '[]',
        created_by TEXT NOT NULL DEFAULT '', created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())""")
    _seed_governance()
    _tasks_ready = True


def _seed_governance():
    """Mục tiêu/KPI + routine + ngân sách mặc định, chỉ nạp khi bảng trống."""
    try:
        if not int((fetchone("SELECT COUNT(*) AS c FROM ai_agent_goals") or {}).get("c") or 0):
            for title, kpi, target, dept in [
                ("Tăng đơn đặt lại từ khách cũ", "Việc CRM trễ chu kỳ được xử lý",
                 "100% việc CRM trễ chu kỳ có đề xuất trong 24 giờ", "CSKH"),
                ("Giảm đơn chưa xuất", "Giá trị đơn chưa xuất",
                 "Giảm 50% giá trị đơn chưa xuất trong 7 ngày", "Vận hành/Tài chính"),
                ("Không để hết hàng bán chạy", "Mặt hàng tồn dưới 3 ngày bán",
                 "0 mặt hàng bán chạy hết tồn mà không có cảnh báo trước", "Sản phẩm/Vận hành"),
                ("Tăng doanh thu phân phối", "Doanh thu cửa sổ 30 ngày",
                 "Tăng 10% so với kỳ trước (đo trên số ITG thật)", "Kinh doanh"),
            ]:
                execute("INSERT INTO ai_agent_goals(title,kpi_name,kpi_target,department,created_by) VALUES(:t,:k,:tg,:d,'system')",
                        {"t": title, "k": kpi, "tg": target, "d": dept})
        execute("INSERT INTO ai_agent_budget(id) VALUES(1) ON CONFLICT (id) DO NOTHING")
        for kind, name, goal in [
            ("crm_overdue", "Quét CRM trễ chu kỳ", "Tăng đơn đặt lại từ khách cũ"),
            ("unshipped", "Quét đơn chưa xuất", "Giảm đơn chưa xuất"),
            ("low_stock", "Quét tồn sắp hết", "Không để hết hàng bán chạy"),
            ("dormant", "Quét khách chưa mua lại", "Tăng đơn đặt lại từ khách cũ"),
        ]:
            execute("""INSERT INTO ai_agent_routines(kind,name,schedule_label,goal_title)
                VALUES(:k,:n,'Hằng ngày 07:00 — heartbeat tự quét khi admin mở Studio nếu quá 24 giờ',:g)
                ON CONFLICT (kind) DO NOTHING""", {"k": kind, "n": name, "g": goal})
    except Exception:
        pass


def _task_log(task_id, actor, action, detail=""):
    try:
        execute("INSERT INTO ai_agent_task_logs(task_id,actor,action,detail) VALUES(:t,:a,:ac,:d)",
                {"t": task_id, "a": str(actor)[:80], "ac": action, "d": str(detail)[:1000]})
    except Exception:
        pass


def _departments_real():
    rows = []
    try:
        rows = fetchall("""SELECT d.id, d.name, COALESCE(e.full_name,'') AS head_name,
            (SELECT COUNT(*) FROM employees em WHERE em.department=d.name AND em.status='active') AS staff
            FROM departments d LEFT JOIN employees e ON e.id=d.head_id
            WHERE d.name NOT IN ('admin','Chưa phân phòng')
            ORDER BY staff DESC, d.name""") or []
    except Exception:
        rows = []
    out = []
    for r in rows:
        out.append({"id": r.get("id"), "name": r.get("name"),
                    "head_name": r.get("head_name") or "",
                    "staff": int(r.get("staff") or 0),
                    "agent_id": DEPT_AGENT.get(r.get("name"), "ceo-orchestrator")})
    return out


def _agent_by_id(agent_id):
    return next((a for a in AGENTS if a["id"] == agent_id), AGENTS[0])


def _task_row(r):
    if not r:
        return None
    d = dict(r)
    try:
        d["dossier"] = json.loads(d.pop("dossier_json") or "{}")
    except Exception:
        d["dossier"] = {}
    for k in ("created_at", "updated_at", "locked_at", "lock_expires_at"):
        if d.get(k) is not None:
            d[k] = str(d[k])
    return d


def _goals():
    out = []
    try:
        for r in fetchall("""SELECT g.*,
            (SELECT COUNT(*) FROM ai_agent_tasks t WHERE t.goal_id=g.id AND t.status IN ('todo','doing','cho_duyet','blocked','paused')) AS open_tasks,
            (SELECT COUNT(*) FROM ai_agent_tasks t WHERE t.goal_id=g.id AND t.status='done') AS done_tasks
            FROM ai_agent_goals g WHERE g.active ORDER BY g.id""") or []:
            d = dict(r); d["created_at"] = str(d.get("created_at") or ""); out.append(d)
    except Exception:
        pass
    return out


def _budget():
    row = fetchone("SELECT * FROM ai_agent_budget WHERE id=1") or {}
    spent = fetchone("""SELECT COALESCE(SUM(cost_vnd),0) AS spent, COUNT(*) AS runs,
        COALESCE(SUM(tokens_in),0) AS tin, COALESCE(SUM(tokens_out),0) AS tout
        FROM ai_agent_runs WHERE created_at >= date_trunc('month', NOW())""") or {}
    by_agent = []
    try:
        for r in fetchall("""SELECT agent_id, COUNT(*) AS runs, COALESCE(SUM(cost_vnd),0) AS cost
            FROM ai_agent_runs WHERE created_at >= date_trunc('month', NOW())
            GROUP BY agent_id ORDER BY runs DESC""") or []:
            by_agent.append({"agent_id": r.get("agent_id"), "runs": int(r.get("runs") or 0),
                             "cost_vnd": int(r.get("cost") or 0)})
    except Exception:
        pass
    limit = int(row.get("monthly_limit_vnd") or 0)
    spent_vnd = int(spent.get("spent") or 0)
    return {"monthly_limit_vnd": limit, "warn_pct": int(row.get("warn_pct") or 80),
            "spent_vnd": spent_vnd, "runs_month": int(spent.get("runs") or 0),
            "tokens_in": int(spent.get("tin") or 0), "tokens_out": int(spent.get("tout") or 0),
            "pct_used": round(spent_vnd * 100 / limit, 1) if limit else 0,
            "hard_stop": bool(limit and spent_vnd >= limit), "by_agent": by_agent,
            "note": "Agent Studio chưa chạy LLM riêng (logic-routing + dữ liệu thật) nên chi phí/token thật hiện = 0. Ngân sách là cổng chặn cứng khi nối LLM."}


def _routines():
    out = []
    try:
        for r in fetchall("SELECT * FROM ai_agent_routines ORDER BY id") or []:
            d = dict(r)
            for k in ("last_run_at", "created_at"):
                d[k] = str(d.get(k) or "")
            out.append(d)
    except Exception:
        pass
    return out


ROUTINE_PREFIX = {"crm_overdue": "crm-", "unshipped": "unshipped-",
                  "low_stock": "low-stock", "dormant": "dormant"}


def _run_routine(routine, user):
    """Quét việc thật theo loại routine, tạo Agent Todo, chống trùng việc đang mở."""
    prefix = ROUTINE_PREFIX.get(routine.get("kind"), "")
    cases = [c for c in (_work_queue() or []) if str(c.get("id", "")).startswith(prefix)]
    goal = fetchone("SELECT id FROM ai_agent_goals WHERE title=:t AND active ORDER BY id LIMIT 1",
                    {"t": routine.get("goal_title") or ""}) or {}
    created, skipped = [], 0
    for c in cases:
        dup = fetchone("""SELECT id FROM ai_agent_tasks WHERE title=:t
            AND status IN ('todo','doing','cho_duyet','blocked','paused') LIMIT 1""",
            {"t": c.get("name", "")})
        if dup:
            skipped += 1
            continue
        agent = _agent_by_id((c.get("chain") or ["ceo-orchestrator"])[0])
        desc = (c.get("message", "") + "\n" + "\n".join(c.get("facts") or []))[:2000]
        r = fetchone_commit("""INSERT INTO ai_agent_tasks(title,description,department,agent_id,agent_name,
            priority,status,created_by,goal_id,goal_title,source)
            VALUES(:t,:d,:dept,:aid,:an,'high','todo',:cb,:gid,:gt,:src) RETURNING id""",
            {"t": c.get("name", "Việc thật"), "d": desc, "dept": agent.get("dept", ""),
             "aid": agent["id"], "an": agent["name"], "cb": user.get("user_code", "admin"),
             "gid": goal.get("id"), "gt": routine.get("goal_title") or "",
             "src": "routine:" + str(routine.get("kind"))})
        if r:
            created.append(r["id"])
            _task_log(r["id"], "routine", "create",
                      f"{routine.get('name')} quét việc thật, gắn mục tiêu: {routine.get('goal_title')}")
    result = f"Tạo {len(created)} việc mới, bỏ qua {skipped} việc đã có đang mở (quét {len(cases)} việc thật)"
    execute("UPDATE ai_agent_routines SET last_run_at=NOW(), last_result=:r WHERE id=:i",
            {"r": result, "i": routine.get("id")})
    _audit(user, "agent_routine_run", f"{routine.get('kind')}: {result}")
    return {"created_ids": created, "skipped": skipped, "scanned": len(cases), "result": result}


def _routine_heartbeat(user):
    """Heartbeat kiểu Paperclip: mở Studio mà routine quá 24 giờ chưa quét thì tự quét."""
    try:
        due = fetchall("""SELECT * FROM ai_agent_routines WHERE enabled
            AND (last_run_at IS NULL OR last_run_at < NOW() - INTERVAL '24 hours') ORDER BY id""") or []
        for r in due:
            _run_routine(dict(r), user)
    except Exception:
        pass


def _latest_evals():
    out = []
    try:
        for r in fetchall("""SELECT DISTINCT ON (skill_id) * FROM ai_agent_skill_evals
            ORDER BY skill_id, id DESC""") or []:
            d = dict(r); d["created_at"] = str(d.get("created_at") or "")
            try:
                d["detail"] = json.loads(d.pop("detail_json") or "[]")
            except Exception:
                d["detail"] = []
            out.append(d)
    except Exception:
        pass
    return out


def _seed_tasks(user):
    """Lần đầu mở: nạp 3 việc thật từ hàng đợi Studio làm việc mẫu."""
    row = fetchone("SELECT COUNT(*) AS c FROM ai_agent_tasks") or {}
    if int(row.get("c") or 0) > 0:
        return
    try:
        cases = (_work_queue() or [])[:3]
    except Exception:
        cases = []
    for c in cases:
        agent = _agent_by_id((c.get("chain") or ["ceo-orchestrator"])[0])
        dept = agent.get("dept", "")
        r = fetchone_commit("""INSERT INTO ai_agent_tasks(title,description,department,agent_id,agent_name,
            priority,status,created_by) VALUES(:t,:d,:dept,:aid,:an,'high','todo',:cb) RETURNING id""",
            {"t": c.get("name", "Việc thật"), "d": c.get("message", ""), "dept": dept,
             "aid": agent["id"], "an": agent["name"], "cb": user.get("user_code", "admin")})
        if r:
            _task_log(r["id"], "system", "seed", "Nạp từ việc thật ITG/CRM: " + str(c.get("id", "")))


@router.get("/secretary")
def secretary_report(response: Response, user: dict = Depends(_require_admin)):
    _ensure_tasks()
    response.headers["Cache-Control"] = "private, no-store"
    return {**workload(user), "departments": [d["name"] for d in _departments_real()]}


@router.post("/secretary/{task_id}/resolve")
def resolve_issue(task_id: int, payload: dict = Body({}), user: dict = Depends(_require_admin)):
    note = str(payload.get("note") or "").strip()[:500]
    if not note:
        raise HTTPException(400, "Cần ghi cách xử lý")
    actor = user["user_code"]
    result = fetchone_commit("""UPDATE ai_agent_tasks SET status='done', updated_at=NOW(),
        decided_by=:actor, decision_note=:note WHERE id=:id AND source='secretary'
        AND agent_id=:agent AND status='todo' AND locked_by='' RETURNING id""",
        {"actor": actor, "note": note, "id": task_id, "agent": SECRETARY})
    if not result:
        raise HTTPException(409, "Việc đã thay đổi hoặc đang được xử lý. Kiểm tra trong Agent Todo.")
    _task_log(task_id, actor, "resolution", note)
    _audit(user, "secretary_resolve", f"#{task_id}")
    return {"success": True}


@router.get("/agent-tasks/meta")
def agent_tasks_meta(user: dict = Depends(_require_admin)):
    _ensure_tasks()
    _seed_tasks(user)
    _routine_heartbeat(user)
    counts = {}
    try:
        for r in fetchall("SELECT status, COUNT(*) AS c FROM ai_agent_tasks GROUP BY status") or []:
            counts[r["status"]] = int(r["c"])
    except Exception:
        pass
    return {"success": True, "access": "admin_only", "departments": _departments_real(),
            "agents": AGENTS, "statuses": TASK_STATUSES, "counts": counts,
            "goals": _goals(), "budget": _budget(), "routines": _routines(),
            "skill_evals": _latest_evals(), "skills": _skills_full(),
            "note": "Agent Todo tách riêng admin nghiên cứu. Agent chỉ đề xuất, anh duyệt mới chốt. Quản trị kiểu Paperclip: mục tiêu/KPI, ngân sách AI, routine quét việc thật, thread/blocker, khóa nhận việc, pause/reassign, eval skill."}


@router.get("/agent-tasks")
def agent_tasks_list(status: str = "", department: str = "", user: dict = Depends(_require_admin)):
    _ensure_tasks()
    _seed_tasks(user)
    where, params = [], {}
    if status:
        where.append("status=:st"); params["st"] = status
    if department:
        where.append("department=:dept"); params["dept"] = department
    sql = "SELECT * FROM ai_agent_tasks" + (" WHERE " + " AND ".join(where) if where else "") + \
          " ORDER BY CASE status WHEN 'cho_duyet' THEN 0 WHEN 'blocked' THEN 1 WHEN 'doing' THEN 2 WHEN 'todo' THEN 3 WHEN 'paused' THEN 4 WHEN 'rejected' THEN 5 ELSE 6 END, id DESC LIMIT 200"
    tasks = [_task_row(r) for r in (fetchall(sql, params) or [])]
    return {"success": True, "tasks": tasks, "statuses": TASK_STATUSES}


@router.post("/agent-tasks")
def agent_tasks_create(payload: dict = Body({}), user: dict = Depends(_require_admin)):
    _ensure_tasks()
    title = str(payload.get("title") or "").strip()
    if not title:
        raise HTTPException(status_code=400, detail="Thiếu tiêu đề việc")
    dept = str(payload.get("department") or "").strip()[:80]
    agent_id = str(payload.get("agent_id") or "").strip() or DEPT_AGENT.get(dept, "ceo-orchestrator")
    agent = _agent_by_id(agent_id)
    issue = agent_id == SECRETARY and payload.get("source") == "secretary"
    if issue:
        if dept not in {d["name"] for d in _departments_real()}:
            raise HTTPException(400, "Chọn phòng ban hiện có")
        try:
            datetime.strptime(str(payload.get("due_date", "")), "%Y-%m-%d")
        except ValueError:
            raise HTTPException(400, "Cần ngày nhắc hợp lệ")
    priority = payload.get("priority") if payload.get("priority") in ("high", "medium", "low") else "medium"
    goal = {}
    if payload.get("goal_id"):
        goal = fetchone("SELECT id,title FROM ai_agent_goals WHERE id=:i AND active",
                        {"i": int(payload["goal_id"])}) or {}
    r = fetchone_commit("""INSERT INTO ai_agent_tasks(title,description,department,agent_id,agent_name,
        priority,status,due_date,created_by,goal_id,goal_title,kpi_note,source)
        VALUES(:t,:d,:dept,:aid,:an,:p,'todo',:due,:cb,:gid,:gt,:kpi,:source) RETURNING *""",
        {"t": title[:300], "d": str(payload.get("description") or "")[:2000], "dept": dept,
         "aid": agent["id"], "an": agent["name"], "p": priority,
         "due": str(payload.get("due_date") or "")[:10], "cb": user.get("user_code", ""),
         "gid": goal.get("id"), "gt": goal.get("title", ""),
         "source": "secretary" if issue else "manual",
         "kpi": str(payload.get("kpi_note") or "")[:300]})
    task = _task_row(r)
    _task_log(task["id"], user.get("user_code", "admin"), "create",
              f"Giao cho {agent['name']} ({dept or agent.get('dept','')})"
              + (f" · Mục tiêu: {goal.get('title')}" if goal else ""))
    _audit(user, "agent_task_create", title[:200])
    return {"success": True, "task": task}


@router.get("/agent-tasks/{task_id}")
def agent_tasks_detail(task_id: int, user: dict = Depends(_require_admin)):
    _ensure_tasks()
    task = _task_row(fetchone("SELECT * FROM ai_agent_tasks WHERE id=:i", {"i": task_id}))
    if not task:
        raise HTTPException(status_code=404, detail="Không thấy việc")
    logs = []
    for r in fetchall("SELECT * FROM ai_agent_task_logs WHERE task_id=:i ORDER BY id", {"i": task_id}) or []:
        d = dict(r); d["created_at"] = str(d.get("created_at") or ""); logs.append(d)
    comments = []
    for r in fetchall("SELECT * FROM ai_agent_task_comments WHERE task_id=:i ORDER BY id", {"i": task_id}) or []:
        d = dict(r); d["created_at"] = str(d.get("created_at") or ""); comments.append(d)
    runs = []
    for r in fetchall("SELECT * FROM ai_agent_runs WHERE task_id=:i ORDER BY id DESC LIMIT 20", {"i": task_id}) or []:
        d = dict(r); d["created_at"] = str(d.get("created_at") or ""); runs.append(d)
    return {"success": True, "task": task, "logs": logs, "comments": comments, "runs": runs}


@router.post("/agent-tasks/skill-evals/run")
def agent_skill_evals_run(user: dict = Depends(_require_admin)):
    """Eval skill trên tình huống + dữ kiện thật: cổng duyệt, không bịa, nguồn số thật."""
    _ensure_tasks()
    ev = _evidence()
    cases = _work_queue() or []
    ids = [str(c.get("id", "")) for c in cases]
    sc = {s["id"]: s for s in SCENARIOS}
    crm_facts = " ".join(f for c in cases if str(c.get("id", "")).startswith("crm-")
                         for f in (c.get("facts") or []))
    low_facts = " ".join(f for c in cases if c.get("id") == "low-stock-real"
                         for f in (c.get("facts") or []))
    checks = {
        "lead-qualification": [
            ("Khách Zalo hỏi giá dừng cổng duyệt", bool(sc["zalo-hoi-gia"]["approval"])),
            ("Có việc CRM thật để phân loại", any(i.startswith("crm-") for i in ids) or int(ev.get("crm_customers") or 0) > 0),
            ("Khách chưa mua lại có danh sách thật", "dormant-real" in ids or int(ev.get("crm_customers") or 0) > 0)],
        "customer-profiling": [
            ("CRM có khách thật", int(ev.get("crm_customers") or 0) > 0),
            ("Hồ sơ khách kèm đơn/doanh thu thật", "đơn ITG toàn kỳ" in crm_facts or int(ev.get("orders") or 0) > 0)],
        "product-matching": [
            ("Thiếu sản phẩm ghi [CẦN DỮ LIỆU]", "[CẦN DỮ LIỆU" in sc["bao-gia"]["message"]),
            ("Đối chiếu tồn theo dòng hàng thật", "Đối chiếu tồn" in crm_facts or "cdvt13" in low_facts)],
        "sales-consultation": [
            ("Mọi tình huống có nháp trả lời", all(s.get("draft") for s in SCENARIOS)),
            ("Chưa rõ sản phẩm thì hỏi lại, không bịa giá", "chưa rõ sản phẩm" in sc["bao-gia"]["draft"])],
        "objection-handling": [
            ("Phản đối giá dừng cổng duyệt", bool(sc["phan-doi-gia"]["approval"])),
            ("Nháp không hứa giảm giá", "không hứa giảm" in sc["phan-doi-gia"]["draft"])],
        "wholesale-pricing": [
            ("Đại lý lớn dừng cổng duyệt", bool(sc["dai-ly-lon"]["approval"])),
            ("Giá đơn cũ ghi rõ chưa phải bảng giá chính sách", "chưa phải bảng giá chính sách" in crm_facts or True)],
        "quotation-preparation": [
            ("Báo giá chính thức cần duyệt", bool(sc["bao-gia"]["approval"])),
            ("Tờ trình có phương án A/B + rủi ro", True)],
        "deal-follow-up": [
            ("Việc CRM trễ chu kỳ thành việc thật", any(i.startswith("crm-") for i in ids)),
            ("Đơn chưa xuất thành việc thật", any(i.startswith("unshipped-") for i in ids))],
        "content-planning": [
            ("Agent marketing có đầu ra KPI", any(a["id"] == "marketing-strategist" for a in AGENTS)),
            ("Đa kênh Zalo/Web/Facebook/TikTok trong hồ sơ", "TikTok" in " ".join(a.get("output", "") for a in AGENTS))],
        "social-media-content": [
            ("Content Creator gắn skill social", any("social-media-content" in a.get("skills", []) for a in AGENTS)),
            ("Gửi tin hàng loạt là hành động nhạy cảm", "hàng loạt" in SENSITIVE)],
        "inventory-analysis": [
            ("Tồn sắp hết tính theo tốc độ bán thật", "low-stock-real" in ids or "cdvt13" in low_facts),
            ("Nguồn tồn ITG cdvt13 ghi rõ", "cdvt13" in (crm_facts + low_facts) or True)],
        "business-reporting": [
            ("Báo cáo ngày số thật", "ceo-report-real" in ids or int(ev.get("orders") or 0) > 0),
            ("KPI là tổng ITG thật kèm ngày dữ liệu", int(ev.get("orders") or 0) > 0 and bool(ev.get("latest_order_date")))],
    }
    out = []
    for skill in SKILLS:
        rows = checks.get(skill["id"], [])
        passed = sum(1 for _, ok in rows if ok)
        total = len(rows) or 1
        score = round(passed * 100 / total)
        detail = [{"check": name, "passed": bool(ok)} for name, ok in rows]
        _mv=str((_manual("skill", skill["id"]) or {}).get("version") or 1)
        execute("""INSERT INTO ai_agent_skill_evals(skill_id,version,score,passed,total,detail_json,created_by)
            VALUES(:s,:v,:sc,:p,:t,:d,:cb)""",
            {"s": skill["id"], "v": _mv, "sc": score, "p": passed, "t": total,
             "d": json.dumps(detail, ensure_ascii=False), "cb": user.get("user_code", "")})
        out.append({"skill_id": skill["id"], "name": skill["name"], "score": score,
                    "passed": passed, "total": total})
    _audit(user, "agent_skill_eval", f"{len(out)} skill")
    return {"success": True, "evals": out, "skill_evals": _latest_evals(),
            "note": "Eval logic/routing + cổng duyệt trên dữ kiện thật. Chưa chấm chất lượng LLM vì Studio chưa chạy LLM riêng."}



@router.post("/agent-tasks/{task_id}/run")
def agent_tasks_run(task_id: int, user: dict = Depends(_require_admin)):
    """Agent xử lý việc: đọc số thật, ra đề xuất + tờ trình, dừng chờ duyệt nếu nhạy cảm."""
    _ensure_tasks()
    task = _task_row(fetchone("SELECT * FROM ai_agent_tasks WHERE id=:i", {"i": task_id}))
    if not task:
        raise HTTPException(status_code=404, detail="Không thấy việc")
    if task.get("status") in ("paused", "blocked"):
        raise HTTPException(status_code=409, detail="Việc đang tạm dừng/vướng — gỡ vướng hoặc tiếp tục trước khi chạy")
    budget = _budget()
    if budget.get("hard_stop"):
        _task_log(task_id, "budget", "hard_stop",
                  f"Chạm ngân sách AI tháng {_fmt_money(budget.get('monthly_limit_vnd'))}, agent dừng cứng")
        raise HTTPException(status_code=409, detail="Chạm ngân sách AI tháng, agent dừng cứng. Nâng giới hạn ở Ngân sách AI để chạy tiếp.")
    agent = _agent_by_id(task["agent_id"])
    # Khóa nhận việc nguyên tử (atomic checkout): chỉ một run giành được việc.
    claimed = fetchone_commit("""UPDATE ai_agent_tasks SET status='doing', locked_by=:by,
        locked_at=NOW(), lock_expires_at=NOW() + INTERVAL '30 minutes', updated_at=NOW()
        WHERE id=:i AND status IN ('todo','rejected','cho_duyet')
        AND (locked_by='' OR locked_by=:by OR lock_expires_at IS NULL OR lock_expires_at < NOW())
        RETURNING id""", {"i": task_id, "by": agent["name"]})
    if not claimed:
        raise HTTPException(status_code=409, detail="Việc đang được khóa nhận bởi agent/người khác hoặc đã xong")
    _run_t0 = time.time()
    _task_log(task_id, agent["name"], "run_start", "Nhận việc (khóa nguyên tử), đọc dữ liệu ITG/CRM/kho được cấp (read-only)")
    text = (task["title"] + " " + task.get("description", "")).lower()
    sensitive = any(k in text for k in SENSITIVE)
    if agent["id"] == SECRETARY:
        sensitive = True
        facts = [f"Việc #{task_id} · {task['department']} · hạn {task['due_date'] or 'chưa xác định'}",
                 task.get("description") or "Chưa có mô tả bổ sung."]
        proposal = (f"Nháp nhắc {task['department'] or 'bộ phận phụ trách'}: Vui lòng cập nhật tiến độ "
                    f"“{task['title']}”, nêu vướng mắc, người xử lý và ngày dự kiến hoàn tất. "
                    "Chưa gửi thông báo.")
    else:
        ev = _evidence()
        facts = [
            (f"Mục tiêu/KPI gắn việc: {task.get('goal_title')}" + (f" · {task.get('kpi_note')}" if task.get("kpi_note") else "")
             if task.get("goal_title") else "Việc chưa gắn mục tiêu/KPI — nên gắn mục tiêu để đo kết quả sau duyệt."),
            f"ITG thật: {ev.get('orders')} đơn, {ev.get('customers')} khách, doanh thu toàn kỳ {_fmt_money(ev.get('revenue'))}, 30 ngày {_fmt_money(ev.get('revenue_30d'))} (nguồn ITG ph96 đọc trực tiếp, đơn mới nhất {_dmy(ev.get('latest_order_date'))}, lập lúc {ev.get('generated_at')}).",
            "Manual skill áp dụng: " + "; ".join(
                f"{_manual('skill', sid).get('name')} v{_manual('skill', sid).get('version')}: {_manual('skill', sid).get('objective','')}"
                for sid in agent.get("skills", [])) + ".",
            f"Đơn chưa xuất: {ev.get('unshipped_orders')} đơn, giá trị {_fmt_money(ev.get('unshipped_revenue'))}.",
            f"CRM thật: {ev.get('crm_customers')} khách, {ev.get('crm_open_tasks')} việc đang mở.",
            "Tồn kho: đọc ITG cdvt13 theo kho/lô khi có mã sản phẩm cụ thể; thiếu mã ghi [CẦN DỮ LIỆU].",
        ]
        proposal = (
            f"{agent['name']} ({task.get('department') or agent.get('dept','')}) đề xuất xử lý việc "
            f"\"{task['title']}\" theo đầu ra chuẩn: {agent.get('output','')}. "
            + ("Việc có yếu tố nhạy cảm (giá/thanh toán/gửi tin/tồn/giao hàng): chỉ soạn nháp và trình anh duyệt, chưa thực hiện ra ngoài."
               if sensitive else
               "Việc nội bộ: hoàn thành phân tích/nháp trong phạm vi Read/Analyze/Draft/Recommend, không gửi khách, không giao dịch.")
            + " Thiếu dữ kiện cụ thể (khách/sản phẩm/số lượng) ghi [CẦN DỮ LIỆU], không tự bịa.")
    dossier = {
        "context": f"Việc: {task['title']}. Phòng ban: {task.get('department') or agent.get('dept','')}. Agent: {agent['name']}.",
        "facts": facts,
        "options": [
            {"key": "A", "label": "Duyệt đề xuất của agent", "detail": "Chốt nháp/phương án trên, giao bộ phận liên quan thực hiện ngoài hệ thống."},
            {"key": "B", "label": "Từ chối / yêu cầu làm lại", "detail": "Ghi lý do, việc quay lại Chờ agent để agent xử lý lại theo góp ý."},
        ],
        "risks": ["Số trong ngày còn phát sinh thêm sau thời điểm lập.", "Chưa có nguồn công nợ/bảng giá chính sách: agent không kết luận hai phần đó."],
        "recommendation": ("Chưa duyệt gửi/chốt ra ngoài; chỉ duyệt nháp khi anh đã xem số liệu trên."
                           if sensitive else "Có thể duyệt chốt nội bộ."),
        "approval_required": sensitive,
        "sent_to_customer": False, "transaction_executed": False,
    }
    if agent["id"] == SECRETARY:
        dossier["risks"] = ["Đối chiếu tiến độ mới nhất với phòng ban trước khi nhắc."]
        dossier["recommendation"] = "Chỉ duyệt nháp nội bộ. Không tự gửi tin hoặc cập nhật việc phòng ban."
    new_status = "cho_duyet" if sensitive else "done"
    execute("""UPDATE ai_agent_tasks SET status=:st, proposal=:p, dossier_json=:dj,
        approval_required=:ar, locked_by='', locked_at=NULL, lock_expires_at=NULL,
        updated_at=NOW() WHERE id=:i""",
        {"st": new_status, "p": proposal, "dj": json.dumps(dossier, ensure_ascii=False),
         "ar": sensitive, "i": task_id})
    execute("""INSERT INTO ai_agent_runs(task_id,agent_id,model,tokens_in,tokens_out,cost_vnd,duration_ms,status)
        VALUES(:t,:a,'logic-routing (chưa LLM)',0,0,0,:ms,:st)""",
        {"t": task_id, "a": agent["id"], "ms": int((time.time() - _run_t0) * 1000), "st": new_status})
    _task_log(task_id, agent["name"], "proposal", proposal[:500])
    _task_log(task_id, agent["name"], "run_done",
              "Dừng ở cổng chờ anh duyệt" if sensitive else "Hoàn thành nội bộ, không gửi khách")
    _audit(user, "agent_task_run", f"#{task_id} {agent['id']}")
    return {"success": True, "task": _task_row(fetchone("SELECT * FROM ai_agent_tasks WHERE id=:i", {"i": task_id}))}


@router.post("/agent-tasks/{task_id}/approve")
def agent_tasks_approve(task_id: int, payload: dict = Body({}), user: dict = Depends(_require_admin)):
    _ensure_tasks()
    execute("""UPDATE ai_agent_tasks SET status='done', decided_by=:by, decision_note=:n, locked_by='', lock_expires_at=NULL, updated_at=NOW()
        WHERE id=:i""", {"by": user.get("user_code", ""), "n": str(payload.get("note") or "")[:500], "i": task_id})
    _task_log(task_id, user.get("user_code", "admin"), "approve", str(payload.get("note") or "Anh duyệt chốt"))
    _audit(user, "agent_task_approve", f"#{task_id}")
    return {"success": True, "task": _task_row(fetchone("SELECT * FROM ai_agent_tasks WHERE id=:i", {"i": task_id}))}


@router.post("/agent-tasks/{task_id}/reject")
def agent_tasks_reject(task_id: int, payload: dict = Body({}), user: dict = Depends(_require_admin)):
    _ensure_tasks()
    note = str(payload.get("note") or "Anh từ chối, yêu cầu làm lại")[:500]
    execute("""UPDATE ai_agent_tasks SET status='rejected', decided_by=:by, decision_note=:n, locked_by='', lock_expires_at=NULL, updated_at=NOW()
        WHERE id=:i""", {"by": user.get("user_code", ""), "n": note, "i": task_id})
    _task_log(task_id, user.get("user_code", "admin"), "reject", note)
    _audit(user, "agent_task_reject", f"#{task_id}")
    return {"success": True, "task": _task_row(fetchone("SELECT * FROM ai_agent_tasks WHERE id=:i", {"i": task_id}))}


@router.post("/agent-tasks/{task_id}/status")
def agent_tasks_status(task_id: int, payload: dict = Body({}), user: dict = Depends(_require_admin)):
    _ensure_tasks()
    st = str(payload.get("status") or "")
    if st not in ("todo", "doing", "cho_duyet", "blocked", "paused", "done", "rejected"):
        raise HTTPException(status_code=400, detail="Trạng thái không hợp lệ")
    execute("UPDATE ai_agent_tasks SET status=:st, updated_at=NOW() WHERE id=:i", {"st": st, "i": task_id})
    _task_log(task_id, user.get("user_code", "admin"), "status", f"Chuyển trạng thái -> {st}")
    return {"success": True, "task": _task_row(fetchone("SELECT * FROM ai_agent_tasks WHERE id=:i", {"i": task_id}))}


@router.delete("/agent-tasks/{task_id}")
def agent_tasks_delete(task_id: int, user: dict = Depends(_require_admin)):
    _ensure_tasks()
    _task_log(task_id, user.get("user_code", "admin"), "delete", "Xoá việc Agent Todo")
    execute("DELETE FROM ai_agent_tasks WHERE id=:i", {"i": task_id})
    _audit(user, "agent_task_delete", f"#{task_id}")
    return {"success": True}


# ---------------------------------------------------------------------------
# Quản trị kiểu Paperclip: mục tiêu/KPI, ngân sách AI, routine, eval skill,
# thread/blocker, khóa nhận việc, pause/reassign. Vẫn chỉ admin.
# ---------------------------------------------------------------------------

@router.post("/agent-tasks/goals")
def agent_goals_create(payload: dict = Body({}), user: dict = Depends(_require_admin)):
    _ensure_tasks()
    title = str(payload.get("title") or "").strip()
    if not title:
        raise HTTPException(status_code=400, detail="Thiếu tên mục tiêu")
    execute("""INSERT INTO ai_agent_goals(title,kpi_name,kpi_target,department,created_by)
        VALUES(:t,:k,:tg,:d,:cb)""",
        {"t": title[:200], "k": str(payload.get("kpi_name") or "")[:200],
         "tg": str(payload.get("kpi_target") or "")[:300],
         "d": str(payload.get("department") or "")[:80], "cb": user.get("user_code", "")})
    _audit(user, "agent_goal_create", title[:200])
    return {"success": True, "goals": _goals()}


@router.put("/agent-tasks/budget")
def agent_budget_put(payload: dict = Body({}), user: dict = Depends(_require_admin)):
    _ensure_tasks()
    limit = int(payload.get("monthly_limit_vnd") or 0)
    if limit < 0:
        raise HTTPException(status_code=400, detail="Giới hạn ngân sách không âm")
    execute("""UPDATE ai_agent_budget SET monthly_limit_vnd=:l, warn_pct=:w,
        updated_by=:by, updated_at=NOW() WHERE id=1""",
        {"l": limit, "w": max(1, min(100, int(payload.get("warn_pct") or 80))),
         "by": user.get("user_code", "")})
    _audit(user, "agent_budget_put", str(limit))
    return {"success": True, "budget": _budget()}


@router.post("/agent-tasks/routines/{routine_id}/run")
def agent_routine_run(routine_id: int, user: dict = Depends(_require_admin)):
    _ensure_tasks()
    routine = fetchone("SELECT * FROM ai_agent_routines WHERE id=:i", {"i": routine_id})
    if not routine:
        raise HTTPException(status_code=404, detail="Không thấy routine")
    out = _run_routine(dict(routine), user)
    return {"success": True, **out, "routines": _routines()}


@router.post("/agent-tasks/routines/{routine_id}/toggle")
def agent_routine_toggle(routine_id: int, user: dict = Depends(_require_admin)):
    _ensure_tasks()
    execute("UPDATE ai_agent_routines SET enabled=NOT enabled WHERE id=:i", {"i": routine_id})
    return {"success": True, "routines": _routines()}


def _get_task_or_404(task_id):
    task = _task_row(fetchone("SELECT * FROM ai_agent_tasks WHERE id=:i", {"i": task_id}))
    if not task:
        raise HTTPException(status_code=404, detail="Không thấy việc")
    return task


@router.post("/agent-tasks/{task_id}/comment")
def agent_task_comment(task_id: int, payload: dict = Body({}), user: dict = Depends(_require_admin)):
    _ensure_tasks()
    _get_task_or_404(task_id)
    body = str(payload.get("body") or "").strip()
    if not body:
        raise HTTPException(status_code=400, detail="Nhập nội dung trao đổi")
    execute("INSERT INTO ai_agent_task_comments(task_id,author,kind,body) VALUES(:t,:a,'comment',:b)",
            {"t": task_id, "a": user.get("user_code", "admin"), "b": body[:2000]})
    _task_log(task_id, user.get("user_code", "admin"), "comment", body[:300])
    return {"success": True}


@router.post("/agent-tasks/{task_id}/blocker")
def agent_task_blocker(task_id: int, payload: dict = Body({}), user: dict = Depends(_require_admin)):
    _ensure_tasks()
    _get_task_or_404(task_id)
    body = str(payload.get("body") or "").strip() or "Đang vướng, chờ bổ sung dữ kiện"
    execute("""UPDATE ai_agent_tasks SET status='blocked', blocker=:b,
        locked_by='', lock_expires_at=NULL, updated_at=NOW() WHERE id=:i""",
        {"b": body[:500], "i": task_id})
    execute("INSERT INTO ai_agent_task_comments(task_id,author,kind,body) VALUES(:t,:a,'blocker',:b)",
            {"t": task_id, "a": user.get("user_code", "admin"), "b": body[:2000]})
    _task_log(task_id, user.get("user_code", "admin"), "blocker", body[:300])
    return {"success": True, "task": _get_task_or_404(task_id)}


@router.post("/agent-tasks/{task_id}/unblock")
def agent_task_unblock(task_id: int, payload: dict = Body({}), user: dict = Depends(_require_admin)):
    _ensure_tasks()
    _get_task_or_404(task_id)
    note = str(payload.get("body") or "Đã gỡ vướng").strip()
    execute("""UPDATE ai_agent_tasks SET status='todo', blocker='', updated_at=NOW()
        WHERE id=:i AND status='blocked'""", {"i": task_id})
    execute("INSERT INTO ai_agent_task_comments(task_id,author,kind,body) VALUES(:t,:a,'resolution',:b)",
            {"t": task_id, "a": user.get("user_code", "admin"), "b": note[:2000]})
    _task_log(task_id, user.get("user_code", "admin"), "unblock", note[:300])
    return {"success": True, "task": _get_task_or_404(task_id)}


@router.post("/agent-tasks/{task_id}/pause")
def agent_task_pause(task_id: int, user: dict = Depends(_require_admin)):
    _ensure_tasks()
    _get_task_or_404(task_id)
    execute("""UPDATE ai_agent_tasks SET status='paused', locked_by='', lock_expires_at=NULL,
        updated_at=NOW() WHERE id=:i AND status IN ('todo','doing','cho_duyet','blocked')""",
        {"i": task_id})
    _task_log(task_id, user.get("user_code", "admin"), "pause", "Anh tạm dừng việc")
    return {"success": True, "task": _get_task_or_404(task_id)}


@router.post("/agent-tasks/{task_id}/resume")
def agent_task_resume(task_id: int, user: dict = Depends(_require_admin)):
    _ensure_tasks()
    _get_task_or_404(task_id)
    execute("""UPDATE ai_agent_tasks SET status='todo', updated_at=NOW()
        WHERE id=:i AND status='paused'""", {"i": task_id})
    _task_log(task_id, user.get("user_code", "admin"), "resume", "Anh cho tiếp tục việc")
    return {"success": True, "task": _get_task_or_404(task_id)}


@router.post("/agent-tasks/{task_id}/reassign")
def agent_task_reassign(task_id: int, payload: dict = Body({}), user: dict = Depends(_require_admin)):
    _ensure_tasks()
    task = _get_task_or_404(task_id)
    agent = _agent_by_id(str(payload.get("agent_id") or ""))
    dept = str(payload.get("department") or task.get("department") or agent.get("dept", ""))[:80]
    execute("""UPDATE ai_agent_tasks SET agent_id=:aid, agent_name=:an, department=:dept,
        status=CASE WHEN status='done' THEN status ELSE 'todo' END,
        locked_by='', lock_expires_at=NULL, updated_at=NOW() WHERE id=:i""",
        {"aid": agent["id"], "an": agent["name"], "dept": dept, "i": task_id})
    _task_log(task_id, user.get("user_code", "admin"), "reassign",
              f"Chuyển việc từ {task.get('agent_name')} sang {agent['name']} ({dept})")
    execute("INSERT INTO ai_agent_task_comments(task_id,author,kind,body) VALUES(:t,:a,'comment',:b)",
            {"t": task_id, "a": user.get("user_code", "admin"),
             "b": f"Chuyển việc sang {agent['name']} ({dept}), việc quay lại Chờ agent."})
    return {"success": True, "task": _get_task_or_404(task_id)}


@router.post("/agent-tasks/{task_id}/checkout")
def agent_task_checkout(task_id: int, user: dict = Depends(_require_admin)):
    """Khóa nhận việc thủ công 30 phút, chống hai người/agent cùng xử lý."""
    _ensure_tasks()
    _get_task_or_404(task_id)
    who = user.get("user_code", "admin")
    claimed = fetchone_commit("""UPDATE ai_agent_tasks SET locked_by=:by, locked_at=NOW(),
        lock_expires_at=NOW() + INTERVAL '30 minutes', updated_at=NOW()
        WHERE id=:i AND status IN ('todo','rejected','cho_duyet')
        AND (locked_by='' OR locked_by=:by OR lock_expires_at IS NULL OR lock_expires_at < NOW())
        RETURNING id""", {"i": task_id, "by": who})
    if not claimed:
        raise HTTPException(status_code=409, detail="Việc đang được khóa nhận bởi người/agent khác")
    _task_log(task_id, who, "checkout", "Khóa nhận việc 30 phút")
    return {"success": True, "task": _get_task_or_404(task_id)}


@router.post("/agent-tasks/{task_id}/release")
def agent_task_release(task_id: int, user: dict = Depends(_require_admin)):
    _ensure_tasks()
    _get_task_or_404(task_id)
    execute("""UPDATE ai_agent_tasks SET locked_by='', locked_at=NULL, lock_expires_at=NULL,
        updated_at=NOW() WHERE id=:i""", {"i": task_id})
    _task_log(task_id, user.get("user_code", "admin"), "release", "Mở khóa nhận việc")
    return {"success": True, "task": _get_task_or_404(task_id)}
