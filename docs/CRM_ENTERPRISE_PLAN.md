# GoldenFarmICT — Kế Hoạch Phát Triển CRM Doanh Nghiệp (4 Bước)

> **Phiên bản:** 2.0 (Enterprise CRM Roadmap)  
> **Ngày lập:** 17/12/2026  
> **Phạm vi:** Phân hệ Trung tâm Đơn hàng · Báo cáo & Dự báo · Khách hàng CRM · Lịch chăm sóc · Cơ hội bán hàng  
> **Chuẩn giao diện:** UI/UX Pro Max · Brand GoldenFarm (`#0a5b35`) · Responsive Desktop & Mobile · WCAG Accessibility

---

## 1. Tổng quan Kiến trúc CRM

Hệ thống CRM của GoldenFarmICT được xây dựng trực tiếp trên dữ liệu đơn hàng thực tế từ **Sales Bot API / ERP** đồng bộ về PostgreSQL (`orders_analytics_cache`), kết hợp các bảng nghiệp vụ CRM chuyên sâu:

| Bảng PostgreSQL | Mục đích | Bước triển khai |
|---|---|---|
| `orders_analytics_cache` | Cache đơn hàng ERP để báo cáo tức thì | Nền tảng |
| `crm_customers_meta` | Hồ sơ 360° (Lifecycle, Phụ trách, SĐT/Email, Tags, Lịch hẹn) | Nền tảng |
| `crm_customer_activities` | Nhật ký chăm sóc & Nhắc việc (`call`, `zalo`, `meeting`, `email`, `note`, `task`) | Nền tảng |
| `crm_deals` | Cơ hội bán hàng (Kanban Pipeline, giá trị dự kiến, xác suất chốt) | **Bước 1** |
| `crm_sales_targets` | Chỉ tiêu doanh số & đơn hàng theo nhân viên kinh doanh theo tháng | **Bước 1** |
| `crm_message_templates` | Mẫu tin nhắn Zalo / SMS chăm sóc khách hàng B2B có biến động | **Bước 3** |
| `crm_audit_logs` | Nhật ký kiểm toán mọi thay đổi hồ sơ CRM / cơ hội / chỉ tiêu | **Bước 4** |

---

## 2. Lộ trình Triển khai Chi tiết (Bước 1 → Bước 4)

### Bước 1: Quản trị Doanh số & Cơ hội bán hàng (Sales Pipeline & Quota)
**Mục tiêu:** Quản lý dòng doanh thu *trước khi thành đơn hàng* và đo lường hiệu suất đội ngũ kinh doanh theo chỉ tiêu tháng.
- **Backend (`backend/app/routers/orders.py`):**
  - Tạo bảng `crm_deals` với 6 giai đoạn chuẩn B2B: `lead` (Tiềm năng) → `qualified` (Đã khảo sát) → `proposal` (Báo giá) → `negotiation` (Thương lượng) → `won` (Chốt đơn) / `lost` (Thất bại).
  - Tạo bảng `crm_sales_targets` lưu chỉ tiêu doanh thu & số đơn theo tháng và nhân viên phụ trách.
  - Endpoints:
    - `GET /api/orders/crm/deals` — Danh sách cơ hội + tổng giá trị Pipeline + **Weighted Forecast** (doanh thu dự báo theo xác suất).
    - `POST /api/orders/crm/deals` — Tạo cơ hội mới gắn với khách hàng (`ma_kh`).
    - `PATCH /api/orders/crm/deals/{id}` — Chuyển giai đoạn Kanban, cập nhật giá trị, xác suất, lý do rớt đơn.
    - `DELETE /api/orders/crm/deals/{id}` — Xóa cơ hội.
    - `GET /api/orders/crm/leaderboard` & `PUT /api/orders/crm/targets` — Bảng xếp hạng doanh số Sales (Thực đạt vs Mục tiêu tháng, % hoàn thành, số cơ hội đang mở).
- **Frontend (`Orders.jsx`, `Orders.css`):**
  - Tab **Cơ hội & Chỉ tiêu** gồm:
    - Dải KPI Pipeline (Tổng giá trị Pipeline, Dự báo có trọng số, Tỷ lệ chốt, Cơ hội đang mở).
    - **Bảng Kanban tương tác** có nút chuyển bước trực tiếp (hỗ trợ cả bàn phím & mobile, không phụ thuộc kéo-thả thuần).
    - **Bảng Xếp hạng & Chỉ tiêu Sales (Quota Leaderboard)** với thanh tiến độ mục tiêu và form giao chỉ tiêu nhanh.

### Bước 2: Chăm sóc B2B Thông minh & Tự động hóa (Smart Reorder & Automation)
**Mục tiêu:** Chủ động phát hiện khách hàng sắp rời bỏ theo **chu kỳ mua thực tế của từng khách**, không chờ cố định 30 ngày.
- **Backend:**
  - **Smart Reorder Intelligence**: Tự động tính khoảng cách trung bình giữa các lần đặt hàng (`avg_cycle_days`) cho mỗi khách có từ 2 đơn trở lên, dự đoán ngày đặt tiếp theo (`expected_next_date`) và gắn trạng thái:
    - `on_track`: Đúng nhịp mua hàng.
    - `due_soon`: Sắp đến chu kỳ đặt (còn ≤ 3 ngày).
    - `overdue`: **Trễ chu kỳ đặt hàng** (`overdue_cycle_days` > 0).
  - **CRM Automation Engine (`POST /api/orders/crm/automations/run`)**: Quét tự động các khách VIP/Thân thiết bị trễ chu kỳ đặt hàng hoặc >30 ngày chưa đặt, tự động sinh nhắc việc (`task`) trong `crm_customer_activities` (có chống trùng lặp trong 7 ngày).
- **Frontend:**
  - Hiển thị huy hiệu **Chu kỳ mua & Trễ chu kỳ** ngay trên bảng Khách hàng CRM và Hồ sơ 360°.
  - Nút **"Chạy tự động sinh nhắc việc"** trên Tab Lịch chăm sóc kèm báo cáo số nhắc việc vừa tạo.

### Bước 3: Đa kênh Zalo & Thăm viếng Điểm bán (Omnichannel & Field Sales Check-in)
**Mục tiêu:** Rút ngắn thao tác liên hệ khách hàng xuống 1 chạm và lưu toàn bộ vết tương tác ngoài thị trường.
- **Backend:**
  - Tạo bảng `crm_message_templates` và tự động nạp sẵn 5 mẫu kịch bản B2B chuẩn (Nhắc tái đặt hàng, Chăm sóc sau đơn đầu, Gửi báo giá/chính sách, Giữ chân khách >30 ngày, Xác nhận xuất kho).
  - `GET /api/orders/crm/templates` — Lấy danh sách mẫu tin nhắn.
  - `POST /api/orders/crm/customers/{ma_kh}/checkin` — Ghi nhận **Check-in thăm viếng điểm bán** (tọa độ GPS `lat/lng` tùy chọn + ghi chú thực địa) và tự động ghi vào Timeline chăm sóc.
- **Frontend:**
  - Trong **Hồ sơ Khách hàng 360°**:
    - Bộ chọn **Mẫu tin Zalo 1 chạm** tự điền biến `{ten_kh}`, `{ma_kh}`, `{days_since_last}` → Sao chép / mở Zalo (`https://zalo.me/{phone}`) và tự động ghi nhật ký vào Timeline.
    - Nút **Check-in thăm viếng (GPS)** lấy vị trí hiện tại (hoặc nhập ghi chú thủ công nếu từ chối định vị) và lưu trực tiếp vào lịch sử chăm sóc.

### Bước 4: Trợ lý AI CRM, Phân quyền phạm vi & Audit Log (Enterprise Governance)
**Mục tiêu:** Ứng dụng AI tạo kịch bản chăm sóc cá nhân hóa và đảm bảo quản trị minh bạch cấp doanh nghiệp.
- **Backend:**
  - Tạo bảng `crm_audit_logs` tự động ghi nhận mọi thao tác cập nhật Hồ sơ CRM, tạo/chuyển bước Cơ hội, thiết lập Chỉ tiêu Sales.
  - `GET /api/orders/crm/audit` — Xem lịch sử thay đổi theo khách hàng hoặc toàn hệ thống.
  - `POST /api/orders/crm/customers/{ma_kh}/ai-brief` — Gọi lõi `app.core.ai_llm` (nếu đã bật trong Cài đặt) để tóm tắt tình hình mua hàng 360° + đề xuất kịch bản gọi điện/nhắn Zalo cá nhân hóa; tự động chuyển về bộ phân tích quy tắc thông minh (grounded fallback) nếu chưa cấu hình LLM key.
  - Hỗ trợ tham số `mine_only=true` trên API Khách hàng & Cơ hội để nhân viên kinh doanh lọc nhanh danh sách mình phụ trách.
- **Frontend:**
  - Thẻ **Trợ lý AI CRM** trong Hồ sơ 360°: 1 chạm sinh tóm tắt điều hành + hành động ưu tiên + kịch bản nhắn/gọi sao chép ngay.
  - Nút chuyển nhanh **"Chỉ KH của tôi"** trên Tab Khách hàng & Cơ hội.
  - Khối **Lịch sử thay đổi (Audit Log)** trong tab Hồ sơ CRM của Drawer 360°.

---

## 3. Tiêu chuẩn Kiểm thử & Nghiệm thu
- **Backend:** Kiểm tra cú pháp Python (`py_compile`), tương thích ngược 100% API cũ, bảng DB tự tạo an toàn (`CREATE TABLE IF NOT EXISTS`).
- **Frontend:** Kiểm tra đóng gói JSX & CSS (`esbuild`), 100% icon SVG Lucide, hỗ trợ phím `Esc` và `focus-visible`, responsive 375px / 768px / 1440px.
- **Tài liệu:** Đồng bộ `docs/CRM_ENTERPRISE_PLAN.md` và xuất bản in `docs/CRM_ENTERPRISE_PLAN.pdf`.
