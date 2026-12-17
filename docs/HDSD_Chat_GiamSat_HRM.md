# HƯỚNG DẪN SỬ DỤNG & VẬN HÀNH HỆ THỐNG GOLDENFARM ICT
## Bản cập nhật v1.0.175 — Chat Pro (Call & Âm thanh Custom) · Giám sát Pro · HRM Việt Nam

---

## 1. Tổng quan bản cập nhật
Bản phát hành **v1.0.175** nâng cấp toàn diện 3 trụ cột vận hành của GoldenFarm ICT:
1. **Module Chat Nội bộ & Gọi thoại/Video WebRTC:** Giao diện hiện đại chuẩn ZapFast, gọi thoại/video 1-1 tối ưu băng thông & chống vọng, hỗ trợ tai nghe Bluetooth, đổ chuông khi khóa màn hình qua Push, **cài đặt âm thông báo & nhạc chuông tự custom**, và máy chủ **Coturn TURN/STUN** tích hợp Docker.
2. **Trung tâm Giám sát Hệ thống Pro (`/monitor`):** Kiến trúc Observability nhẹ tham khảo **Beszel, Uptime Kuma, Netdata** — theo dõi CPU/RAM/Disk, Service Probes (API, PostgreSQL, TURN, Chat WS), **tự động nhận diện người dùng Online toàn hệ thống (Web/App + Chat WS)**, và **Log tần số Âm thanh/Video WebRTC (Hz, FPS, Bitrate, Jitter, RTT)**.
3. **Module Nhân sự chuẩn HRM Việt Nam (`/employees`) & Phân quyền:** Bổ sung cấp bậc **`Cấp quản lý` (`manager`)** sau Trưởng/Phó phòng, quản lý hồ sơ nhân sự, hợp đồng, BHXH/Thuế TNCN và thống kê nhân sự.

---

## 2. Hướng dẫn Module Chat Pro & Gọi thoại / Video

### 2.1. Gọi thoại & Gọi Video 1-1
- Mở phòng chat 1-1 bất kỳ, bấm biểu tượng **Điện thoại (Gọi thoại)** hoặc **Camera (Gọi video)** ở góc trên bên phải.
- **Tối ưu chất lượng & tải máy chủ:**
  - **Video:** Giới hạn `480p @ 24fps` giúp mượt mà trên Wi-Fi/4G và không gây nghẽn băng thông khi nhiều nhân sự gọi cùng lúc.
  - **Âm thanh HD Voice:** Codec **Opus 48kHz Mono**, bật In-Band FEC chống rớt gói và **Khử vọng phần cứng (AEC/NS/AGC)**.
  - **Định tuyến âm thanh (Android):** Nút Loa hỗ trợ xoay vòng **Tai nghe Bluetooth / Loa ngoài / Loa thoại**; tự động trả về loa ngoài khi ngắt Bluetooth.
- **Nhận cuộc gọi khi tắt app / khóa màn hình:** Hệ thống tự động gửi thông báo đẩy (Push) đánh thức máy nhận và giao lại tín hiệu cuộc gọi ngay khi mở app.

### 2.2. Cài đặt âm thanh thông báo & nhạc chuông tự custom
1. Tại màn hình **Chat nội bộ**, bấm biểu tượng **Cài đặt âm thanh (chiếc loa)** cạnh nút Tạo phòng chat.
2. **Âm lượng chung:** Kéo thanh trượt từ `10% – 100%`.
3. **Âm thông báo tin nhắn mới:**
   - Bật/tắt độc lập.
   - Chọn 1 trong 4 âm có sẵn (*Chuông nhẹ*, *Bong bóng nhanh*, *Ting trong trẻo*, *Kép 2 nhịp*) hoặc bấm **Tải lên âm báo riêng** (`.mp3`, `.wav`, `.ogg`, `.m4a`, tối đa `1.5MB`).
   - Bấm **Nghe thử** để kiểm tra ngay.
4. **Nhạc chuông cuộc gọi đến:**
   - Bật/tắt độc lập.
   - Chọn 1 trong 4 nhạc chuông có sẵn hoặc **Tải lên nhạc chuông riêng** (tối đa `2MB`), bấm **Nghe thử / Dừng**.
5. Bấm **Mặc định** bất cứ lúc nào để khôi phục cài đặt ban đầu.

### 2.3. Vận hành máy chủ Coturn TURN/STUN (Docker)
- Service `goldenfarm-coturn` chạy ở chế độ `network_mode: host` trong `docker-compose.yml`.
- **Cổng firewall bắt buộc mở trên VPS:**
  ```bash
  firewall-cmd --permanent --add-port=3478/tcp --add-port=3478/udp --add-port=49152-49252/udp
  firewall-cmd --reload
  ```
- **Cấu hình mạng nội bộ vs. 4G ngoài công ty:**
  - Trong mạng LAN công ty: `TURN_PUBLIC_HOST=10.0.0.114` (mặc định lấy theo `VPS_IP`).
  - Gọi qua 4G/Internet ngoài công ty: đặt `TURN_PUBLIC_HOST=<IP_WAN_hoặc_Domain>` trong `.env` và Port Forward cổng `3478 (TCP/UDP)` + `49152-49252 (UDP)` trên router về server.

---

## 3. Hướng dẫn Trung tâm Giám sát Hệ thống Pro (`/monitor`)

Chỉ tài khoản **Admin** được truy cập `/monitor`. Giao diện gồm thanh trạng thái trực tiếp (chọn chu kỳ làm mới `3s / 5s / 10s / 30s`, nút **Tạm dừng / Tiếp tục**), dải **Golden Signals (CPU, RAM, Ổ đĩa, Online Realtime)**, **Cảnh báo thông minh** và **4 Tab chuyên biệt**:

1. **Tab Tổng quan & Dịch vụ:**
   - **Service Probes (kiểu Uptime Kuma):** Theo dõi trạng thái `UP/DOWN` và độ trễ (`ms`) của **API FastAPI**, **PostgreSQL DB** (số kết nối, dung lượng MB, Cache Hit %), **TURN/STUN Voice**, và **Chat Realtime WS**.
   - Bảng KPI nhanh toàn bộ module (Tickets, Todos, Booking, Phê duyệt, Thiết bị, License, Người online).
2. **Tab Người dùng Online (Tự động toàn hệ thống):**
   - Tự động tổng hợp người dùng đang hoạt động từ **cả Chat WebSocket lẫn mọi thao tác trên Web/App** (Dashboard, Đơn hàng, Nhân sự, Chấm công, Giám sát...).
   - Phân loại trạng thái: **Online** (hoạt động trong 3 phút gần nhất), **Vừa hoạt động** (3–10 phút), **Đang gọi** (`in_call`).
   - Lọc nhanh theo **Phòng ban**, tìm theo tên/mã NV, xem số thiết bị/socket và bấm **Xuất CSV**.
3. **Tab Âm thanh / Video (WebRTC Telemetry & Call Log):**
   - Giám sát trực tiếp chất lượng từng cuộc gọi: **Tần số lấy mẫu âm thanh (Hz / kHz)**, **Codec (Opus/VP8/H264)**, **Bitrate TX/RX (kbps)**, **Độ phân giải & FPS Video**, **Jitter (ms)**, **RTT (ms)**, **Packet Loss**, **Mức mic (%)**.
   - Xem trực tiếp file log `backend/logs/chat_call.log` có bộ lọc (*Tất cả* / *Âm thanh & Video* / *Tín hiệu / ICE*) và nút sao chép.
4. **Tab Nhật ký & Hoạt động:**
   - Theo dõi Poll Log thời gian thực và dòng hoạt động mới nhất của Tickets, Todos, Phê duyệt.

---

## 4. Module Nhân sự HRM Việt Nam & Cấp quản lý
- Truy cập `/employees`: Quản lý hồ sơ nhân sự chuẩn HRM Việt Nam (hợp đồng lao động, BHXH/BHYT/BHTN, MST cá nhân, người phụ thuộc, quá trình công tác, thống kê biến động).
- Bổ sung chức danh/vai trò **`Cấp quản lý` (`manager`)** ngay sau Trưởng phòng / Phó phòng trên toàn bộ hệ thống phân quyền, phê duyệt và báo cáo.

---

## 5. Quy trình triển khai Docker & Phát hành OTA
1. Cập nhật số phiên bản trong `frontend/src/version.js` (ví dụ `1.0.175`).
2. Build và khởi động lại container:
   ```bash
   docker compose up -d --build backend frontend
   ```
3. Đóng gói bản OTA từ container `goldenfarm-frontend` vào `app-releases/bundles/<version>.zip` (loại trừ thư mục `diacraft/`), tính mã kiểm tra `SHA-256` và cập nhật `app-releases/latest.json`.
4. Người dùng Web tải lại trang (`Ctrl+F5`); người dùng App Android mở app sẽ tự nhận gói cập nhật OTA.
