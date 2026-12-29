# Hướng dẫn & Quy trình Vận hành Trung tâm Đơn hàng & CRM

> **Đường dẫn:** `/orders` (Menu **Đơn hàng**)  
> **Tài liệu lộ trình kiến trúc:** [CRM_ENTERPRISE_PLAN.md](./CRM_ENTERPRISE_PLAN.md) · [CRM_ENTERPRISE_PLAN.pdf](./CRM_ENTERPRISE_PLAN.pdf)

---

## 1. Tổng quan 5 Phân hệ CRM

Màn hình **Trung tâm đơn hàng & CRM** gồm 5 tab tích hợp liền mạch trên dữ liệu đơn hàng ERP thực tế:

| Tab | Chức năng chính | Đối tượng sử dụng |
|---|---|---|
| **1. Đơn hàng** | Mặc định *Hôm nay + Tất cả XK + dạng bảng*; lọc nhanh *Chờ xuất / Đã xuất*; **chọn Ngày hoặc Tháng để xem đơn cũ** kèm tổng kế toán cả kỳ; cột **Tiền hàng (trước thuế) · Thuế VAT · Tổng thanh toán (sau thuế)** + dòng *Cộng trang này*; in **Phiếu XK tạm**, bấm tên KH mở thẳng **Hồ sơ 360°**. | Sales, Kho, Kế toán |
| **2. Báo cáo & Dự báo** | Doanh thu theo tháng & xu hướng ngày, **Dự báo doanh thu cả tháng (Run-rate)**, thanh tiến độ xuất kho, cơ cấu *Khách quay lại vs Khách mới*, Top KH & Ngành hàng/Thương hiệu, xuất CSV. | Quản lý, Ban GĐ |
| **3. Khách hàng CRM** | Phân hạng **RFM** (*VIP, Thân thiết, Tiềm năng, Cần chăm sóc >30 ngày, Ngủ đông >60 ngày*), cảnh báo **Trễ chu kỳ đặt hàng** (`Smart Reorder`), lọc nhanh **`KH của tôi`**, tìm theo tên/mã KH/phụ trách/tag. | Sales, Quản lý |
| **4. Cơ hội & Chỉ tiêu** | Bảng **Kanban 6 giai đoạn** (*Tiềm năng → Khảo sát → Báo giá → Thương lượng → Chốt đơn / Thất bại*) tính **Weighted Forecast**; **Bảng xếp hạng & Chỉ tiêu doanh số Sales** theo tháng. | Sales, Trưởng nhóm |
| **5. Lịch chăm sóc** | Gom tập trung toàn bộ lịch hẹn khách hàng & danh sách nhắc việc (Tasks), cảnh báo quá hạn và nút **`Tự động sinh nhắc việc`** (CRM Automation). | Sales, CSKH |

---

## 2. Quy trình Vận hành Chuẩn CRM (SOP)

### A. Quy trình Đầu ngày (5–10 phút — dành cho Sales)
1. Mở **Đơn hàng → Lịch chăm sóc**:
   - Kiểm tra mục **Quá hạn** và **Cần xử lý** để ưu tiên gọi điện/nhắn Zalo ngay đầu buổi.
   - Bấm **`Tự động sinh nhắc việc`** (1 lần/tuần hoặc đầu tuần) để hệ thống tự quét khách **trễ chu kỳ đặt** hoặc **>30 ngày chưa mua** và tạo nhắc việc (tự chống trùng trong 7 ngày).
2. Chuyển sang tab **Đơn hàng**:
   - Chọn **Hôm nay** + lọc **`Chờ xuất`** để phối hợp kho xử lý kịp tiến độ giao hàng; xuất **Phiếu XK tạm** khi cần.
   - Xem đơn cũ: chọn **Ngày** (một ngày) hoặc **Tháng** (cả tháng) trên thanh lọc — danh sách và dải tổng *Tiền hàng / VAT / Tổng thanh toán / Đã xuất / Chờ xuất* chuyển theo kỳ đã chọn; bấm **Xoá lọc** hoặc tab **Hôm nay/Tất cả** để quay lại. Tab **Chưa duyệt** kết hợp được với Ngày/Tháng (đơn chưa duyệt trong kỳ).

### B. Quy trình Chăm sóc Khách hàng 360° (Trong ngày)
1. Bấm vào tên bất kỳ khách hàng nào (từ bảng Đơn hàng, Top KH hoặc Khách hàng CRM) để mở **Drawer Hồ sơ Khách hàng 360°** (đóng nhanh bằng phím `Esc`):
   - **Tab Tổng quan**: Xem doanh thu, AOV, tỷ lệ xuất kho, **chu kỳ mua TB & ngày dự kiến đơn tiếp theo**, biểu đồ mua theo tháng và lịch sử đơn.
   - **Tab AI & Zalo**:
     - Bấm **`Phân tích & Gợi ý kịch bản`** để **Trợ lý AI CRM** tóm tắt tình hình mua hàng và đề xuất lời nhắn cá nhân hóa.
     - Chọn **Mẫu tin nhắn Zalo 1 chạm** (tự điền tên KH, mã KH, số ngày chưa đặt) → bấm **Chép & Lưu Timeline** hoặc **Mở Zalo** để gửi ngay.
     - Khi đi tuyến thăm khách hàng: nhập ghi chú thực địa và bấm **`Check-in`** để ghi nhận tọa độ GPS vào Timeline chăm sóc.
   - **Tab Chăm sóc**: Ghi nhật ký tương tác (*Gọi điện, Zalo, Gặp mặt, Email, Ghi chú, Nhắc việc*), gắn kết quả và hạn xử lý.
   - **Tab Hồ sơ CRM**: Cập nhật **Giai đoạn (Lifecycle)**, **Nhân viên phụ trách**, SĐT/Email, **Tags** (`Đại lý cấp 1`, `Horeca`, `Ưu tiên`, `Công nợ`...) và **Ngày hẹn chăm sóc tiếp theo**. Mọi thay đổi đều lưu trong **Audit Log**.

### C. Quy trình Theo dõi Cơ hội bán hàng (Pipeline)
1. Mở tab **Cơ hội & Chỉ tiêu → Kanban Cơ hội**:
   - Tạo cơ hội mới (`Tạo cơ hội mới`) cho khách tiềm năng hoặc đơn hàng lớn đang thương lượng.
   - Cập nhật tiến độ bằng nút **Tiến / Lùi** giai đoạn; hệ thống tự tính **Tổng Pipeline** và **Dự báo có trọng số (Weighted Forecast)**.
   - Dùng nút **`Chỉ cơ hội của tôi`** để lọc tập trung các cơ hội mình đang theo.

### D. Quy trình Đánh giá Cuối tuần / Cuối tháng (dành cho Quản lý)
1. Mở **Báo cáo & Dự báo**:
   - Bấm **`Đồng bộ sâu`** nếu cần nạp thêm lịch sử đơn hàng từ ERP.
   - Theo dõi **Dự báo cả tháng (Run-rate)**, **Tỷ lệ xuất kho**, **Tỷ lệ khách quay lại** và bấm thẳng vào cảnh báo **`KH >30 ngày chưa đặt`** để giao Sales chăm sóc.
   - Bấm **`Xuất CSV`** khi cần báo cáo tổng hợp.
2. Mở **Cơ hội & Chỉ tiêu → Chỉ tiêu & Bảng xếp hạng Sales**:
   - Chọn tháng, thiết lập **Chỉ tiêu doanh thu & số đơn** cho từng nhân viên phụ trách và theo dõi thanh tiến độ thực đạt.

---

## 3. Kiến trúc Kỹ thuật & Bảo trì

### Thành phần mã nguồn
- **Backend Core & Analytics:** `backend/app/routers/orders.py`
- **Backend Enterprise CRM (Steps 1–4):** `backend/app/routers/orders_crm.py`
- **Frontend UI:** `frontend/src/pages/Orders.jsx`, `frontend/src/pages/OrdersCrmEnterprise.jsx`, `frontend/src/pages/Orders.css`
- **Frontend API Wrapper:** `frontend/src/services/api.js`
- **API nguồn ERP:** `/home/sales-bot-api/routes/zalo-personal.js` (cấu hình `SALES_BOT_API_URL`, `SALES_BOT_API_KEY` trong `.env`)

### Bảng PostgreSQL (tự động khởi tạo an toàn)
- `orders_analytics_cache` — Cache đơn hàng ERP
- `crm_customers_meta` — Hồ sơ CRM 360° & lịch hẹn
- `crm_customer_activities` — Nhật ký chăm sóc, Check-in & Tasks
- `crm_deals` — Kanban Cơ hội bán hàng
- `crm_sales_targets` — Chỉ tiêu doanh số Sales theo tháng
- `crm_message_templates` — Mẫu tin nhắn Zalo/SMS B2B
- `crm_audit_logs` — Nhật ký kiểm toán thay đổi CRM

### Kiểm thử & Triển khai trên Server
```bash
# 1. Kiểm tra cú pháp backend
python3 -m py_compile backend/app/routers/orders.py backend/app/routers/orders_crm.py backend/main.py

# 2. Restart backend (do ./backend/app đã mount volume) & rebuild frontend
cd /home/goldenfarmict
docker compose restart backend
docker compose up -d --build frontend

# 3. Kiểm tra log khởi động
docker logs --tail 40 goldenfarm-backend
```

> **Lưu ý an toàn:** Chỉ restart/rebuild `backend` và `frontend`; không `down` toàn bộ stack và không đụng volume `postgres-data`.
