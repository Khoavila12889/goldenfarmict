# Module Chấm công GPS (tích hợp cơ chế `chamconggps` + Firebase Firestore)

Tài liệu kỹ thuật cho cơ chế chấm công định vị GPS (chuyển thể từ repo `chamconggps` branch `241225`) tích hợp trực tiếp vào **GoldenFarm ICT** (React + Capacitor 8 + FastAPI/PostgreSQL), **thay thế PocketBase bằng Firebase (Cloud Firestore + FCM)**.

---

## 1. Kiến trúc Hybrid (Firebase + FastAPI/PostgreSQL)

- **PostgreSQL (GoldenFarm ICT)**:
  - Lưu trữ chuẩn toàn bộ phiên chấm công (`gps_attendance`), phân công văn phòng (`gps_user_offices`), GPS ping định kỳ 15 phút (`gps_pings`), thông báo (`gps_notifications`, `gps_notification_reads`).
  - Dùng chung bảng danh mục văn phòng `attendance_locations`, bảng nhân viên `employees`, và phân quyền GoldenFarm ICT.
  - Tự động nối vào `_UNION` của module `/attendance` với `src = 'app'` → mọi lượt check-in / check-out GPS hiện trực tiếp trong **Chi tiết sự kiện**, **Tổng hợp chấm công**, và **Xuất Excel (.xlsx)** chung với Zalo & WhatsApp.
- **Firebase (thay thế PocketBase)**:
  - Dùng chung Service Account Firebase của project `goldenfarmict` đã lưu ở `push_meta` (`k = 'fcm_service_account'`).
  - **Cloud Firestore REST v1** (`backend/app/core/firebase_store.py`): đồng bộ bất đồng bộ các collection tương ứng schema `chamconggps`:
    | PocketBase (`chamconggps`) | Firestore (`goldenfarmict`) | PostgreSQL |
    |---|---|---|
    | `attendance` | `gps_attendance/{id}` | `gps_attendance` |
    | `offices` | `gps_offices/{id}` | `attendance_locations` |
    | `user_offices` | `gps_user_offices/{empCode}` | `gps_user_offices` |
    | `gps_pings` | `gps_pings/{id}` | `gps_pings` |
    | `notifications` | `gps_notifications/{id}` | `gps_notifications` |
  - **FCM + Web Push** (`backend/app/core/push.py`): thay thế PocketBase Realtime SSE, đẩy thông báo tức thời tới APK/PWA khi admin tạo thông báo hoặc khi tự động Check-in/Check-out qua Geofencing.

---

## 2. Tính năng đã tích hợp

### Dành cho Nhân viên (`/cham-cong-gps`)
1. **Chấm công (Home)**:
   - Bản đồ OpenStreetMap/Leaflet hiển thị vị trí hiện tại + các văn phòng + vòng bán kính Geofence.
   - Kiểm tra khoảng cách Haversine cả ở client và server khi Check-in văn phòng.
   - Chấm công từ xa (`outlet` Điểm bán / `supermarket` Siêu thị / `province` Đi tỉnh) kèm ghi chú & tọa độ GPS.
   - Xác nhận Check-out kèm tổng giờ đã làm.
2. **Lịch sử**: Danh sách phiên chấm công theo tháng, thống kê số ngày công / tổng giờ / đi muộn, link Google Maps tọa độ.
3. **Nghỉ phép**: Liên kết trực tiếp sang module `/nghiphep` hiện có của GoldenFarm ICT.
4. **Thông báo**: Lọc theo `all` / `role` / `user` / `department`, đếm chưa đọc, đánh dấu đã đọc; Admin gửi thông báo mới kèm đẩy FCM/Web Push.
5. **Hồ sơ & Cài đặt GPS**:
   - Bật/tắt **Tự động chấm công Geofencing (Vào/Ra văn phòng)** kèm hysteresis +25m tránh nhảy GPS.
   - Bật/tắt **Theo dõi vị trí định kỳ 15 phút/lần** (`gps_pings`).
   - Nút gửi tọa độ GPS thủ công & đóng phiên đang mở.

### Dành cho Quản trị (`/attendance` → tab `Quản lý GPS & Firebase`)
- **Phân công văn phòng**: Gán danh sách văn phòng từ `attendance_locations` cho từng nhân viên.
- **Nhật ký GPS Ping (15p)**: Xem lịch sử tọa độ định kỳ theo nhân viên/ngày + link Google Maps.
- **Đồng bộ Firebase Firestore**: Kiểm tra trạng thái kết nối project `goldenfarmict`, số bản ghi chờ đồng bộ, và nút đồng bộ thủ công.

---

## 3. Các bước triển khai & kích hoạt

1. **Bật Firestore trên Firebase Console** (nếu chưa bật):
   - Vào Firebase Console → Project `goldenfarmict` → **Build → Firestore Database → Create database** (chọn region `asia-southeast1` Singapore).
   - Đảm bảo Service Account trong `push_meta` (`fcm_service_account`) có quyền `Cloud Datastore User` / `Firebase Admin`.
2. **Restart Backend** (tự động tạo bảng mới nhờ `ensure_gps_tables()` hoặc chạy tay `backend/migrations/20261216_gps_attendance.sql`):
   ```bash
   docker restart goldenfarm-backend
   ```
3. **Cập nhật Frontend (Web + OTA bundle)**:
   ```bash
   docker compose -f /home/goldenfarmict/docker-compose.yml up -d --build --no-deps frontend
   ```
   *(Phát hành OTA bundle theo quy trình `docs/APK.md` — nhân viên dùng được ngay phần Web/Foreground GPS.)*
4. **Build APK mới (để bật quyền vị trí nền Android & plugin native)**:
   - `frontend/android/app/src/main/AndroidManifest.xml` đã khai báo đủ quyền (`ACCESS_FINE_LOCATION`, `ACCESS_COARSE_LOCATION`, `ACCESS_BACKGROUND_LOCATION`, `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_LOCATION`, `WAKE_LOCK`, `POST_NOTIFICATIONS`).
   - Khi build APK mới, cài thêm plugin native Capacitor nếu muốn theo dõi nền khi tắt màn hình:
     ```bash
     cd /home/goldenfarmict/frontend
     npm install @capacitor/geolocation @capacitor/local-notifications
     npx cap sync android
     ```

## Tổng hợp GPS trong Cài đặt + sửa lỗi không commit (OTA 1.0.139, 2026-12-16)

- **Lỗi gốc:** check-in/check-out/close-active/ping/tạo thông báo dùng
  `fetchone()`/`fetchall()` với INSERT/UPDATE ... RETURNING; hai hàm này
  không commit (SessionLocal autocommit=False) nên transaction rollback khi
  đóng session. PostgreSQL `gps_attendance`/`gps_pings` = 0 dòng trong khi
  Firestore có 3 phiên. Audit toàn backend: chỉ module GPS dính mẫu này.
- **Sửa:** `app/core/db.py` thêm `fetchone_commit()`/`fetchall_commit()`
  (ghi + commit, rollback khi lỗi); mọi đường ghi GPS chuyển sang hai hàm
  này. Quy tắc: câu ghi có RETURNING **không** dùng fetchone/fetchall thường.
- **Khôi phục:** 2 phiên thật từ Firestore vào PostgreSQL giữ nguyên id
  (admin 14:34:58 id 2; NV 10293 15:24:54 id 4). Phiên admin trùng 14:35:03
  (doc 3) không tạo phiên mở thứ hai; doc Firestore được đánh dấu
  `restoreStatus=merged_duplicate`, `mergedIntoId=2`, không xoá dấu vết.
- **Tổng hợp:** Cài đặt (`/admin/settings`) → **Chấm công GPS — Tổng hợp**,
  chỉ admin hoặc `attendance.can_edit` (server kiểm tra; user thường 403,
  chưa đăng nhập 401). Chỉ đọc `gps_attendance`/`gps_pings`, nhãn
  "Nguồn: GPS — Không gồm Zalo/WhatsApp". Lọc ngày/nhân viên/phòng ban/
  địa điểm/trạng thái, KPI + nhóm phòng ban/địa điểm/ngày + bảng chi tiết
  (khoảng cách, độ chính xác, nền tảng/thiết bị, ping gần nhất), xuất CSV.
  API: `GET /api/gps-attendance/admin/summary` và `.../summary/export.csv`.
- Check-in/ping ghi thêm `device_platform` (header X-GF-Client-Platform) và
  `device_info` (User-Agent) để tổng hợp hiện thiết bị/nền tảng.
