# FaceCheck VPS 1.0-rc.2 — GoldenFarm supervised pilot

Bản triển khai độc lập trên VPS khác, giao diện theo màu GoldenFarm ICT (primary #0a5b35, pressed #063d23, nền #f4f7fb). Không kết nối GPS, bảng lương, hoặc DB GoldenFarm. Đây là **release candidate thử có giám sát**, không phải sản phẩm chấm công đã được chứng nhận. Không có presentation attack detection được kiểm định; ảnh/video giả vẫn có thể khớp. Mọi bản ghi có nhãn đề xuất và không có đường ghi bảng lương thật.

## Kiến trúc
- Trình duyệt PC/Xiaomi / webcam (camera Imou ONVIF/RTSP sẽ là adapter riêng khi xác minh đúng quyền, không cần đưa RTSP/mật khẩu camera vào website).
- VPS chạy YuNet và SFace (OpenCV CPU, tổng file model khoảng 39 MB). Browser chỉ gửi khung khi có thao tác rõ ràng qua HTTPS, không thể tự gửi điểm để chốt công.
- SQLite ở Docker volume; năm embedding cùng tên được mã hóa Fernet với khóa riêng của VPS. Không lưu ảnh/video, không có lưu cloud công khai. Trạm dùng mã, không được tải danh sách mẫu. Quản trị có thể xóa mẫu; lịch sử đề xuất giữ lại để đối chiếu.
- Giờ server UTC, quy tắc dùng múi giờ Asia/Ho_Chi_Minh. Sáng 06:30–09:00 lấy lần đầu; chiều 16:30–19:00 giữ lần cuối; ngoài giờ trả thông báo. Không suy luận hướng di chuyển, thiếu vào/ra báo ngoại lệ, chưa hỗ trợ ca đêm. Trạm chọn Theo khung giờ để server tự phân loại.
- Vai trò quản trị và trạm dùng mật khẩu khác nhau; session cookie Secure/HttpOnly, CSRF, giới hạn kích thước ảnh, một worker và khóa xử lý. Quản trị đối chiếu thủ công hoặc từ chối đề xuất, không có trạng thái chốt lương.

## Triển khai thử trên VPS Linux x86_64 có Docker và Docker Compose
Từ thư mục gốc giải nén (thấy app.py, models.py, vps/):

1. Build image (lần đầu cần Internet tải thư viện và hai model đã kiểm SHA-256):
   ```bash
   docker build -t facecheck-pilot:1.0-rc.2 -f vps/Dockerfile .
   ```
2. Tạo secrets và cấu hình bằng trình hỏi tương tác (không commit file .env):
   ```bash
   docker run --rm -it --user "$(id -u):$(id -g)" -v "$PWD/vps:/config" facecheck-pilot:1.0-rc.2 python /app/vps/init_env.py
   ```
   Nhập tên miền riêng thuê/đã quản lý, hai mật khẩu dài ít nhất 16 ký tự khác nhau. Sao lưu khóa mã hóa mẫu và .env ở nơi riêng an toàn; mất khóa thì không thể đọc lại mẫu.
3. Khởi động:
   ```bash
   docker compose -f vps/compose.yaml up -d --build
   docker compose -f vps/compose.yaml ps
   docker compose -f vps/compose.yaml logs --tail=100 facecheck
   ```
   Cổng 8766 chỉ bind 127.0.0.1. Không mở firewall cho 8766. Dùng HTTPS reverse proxy (mẫu `vps/nginx.example.conf`), thay đúng tên miền/cert, hạn chế truy cập LAN/VPN hoặc danh sách thiết bị thử. Không dùng HTTP từ điện thoại; trình duyệt chặn camera và cookie Secure. Dùng một namespace VPS riêng.
4. Sau khi TLS hợp lệ, mở https://TEN-MIEN-THU/; đăng nhập quản trị, đăng ký mã thử sau khi người được đăng ký đồng ý, đủ 5 mẫu từ webcam/video. Phần lấy mẫu nằm riêng ở Cài đặt quản trị; trạm chỉ có nút ⚙ Cài đặt yêu cầu đăng nhập quản trị. Đăng xuất. Đăng nhập trạm, nhập đúng mã, mở camera, chọn Vào/Ra hoặc Xác minh theo khung giờ. Chỉ ghi đề xuất nếu điểm đủ ngưỡng, trong khung. Lịch sử quản trị hiện trạng thái chờ đối chiếu và thiếu In/Out. Không tự xử lý payroll.

## Các bước bắt buộc trước mở cho nhân viên
- Chỉ 1-2 người tự nguyện, thông báo mục đích, thời hạn, quyền truy cập/xóa, có lựa chọn chấm công thay thế. Kiểm tra quy định VN về dữ liệu sinh trắc (Luật 91/2025/QH15) và quy trình nội bộ; không coi mật khẩu đơn giản là đủ cho triển khai toàn công ty.
- Test cùng người, người khác, ảnh in, ảnh/video trên điện thoại; ghi nhận tỷ lệ nhận nhầm/từ chối và tích hợp PAD phù hợp trước khi cho chấm công thật. Ngưỡng 0.55 hiện chỉ là ngưỡng thử, không phải xác suất.
- Kiểm tra HTTPS, log không chứa ảnh/base64, khởi động lại giữ dữ liệu, phương án phục hồi volume + khóa mã hóa trên máy cô lập, định kỳ quyền truy cập và thời hạn giữ hồ sơ. Đề xuất giờ ra là ứng viên cuối trong cửa sổ, chưa chốt công; kiểm tra ca, ra vào giữa ca và ngoại lệ thủ công.
- Đo RAM/CPU/tốc độ trên chính VPS với một camera; số đo cloud tổng hợp chỉ tham khảo (~167 MiB đỉnh RSS của model, không gồm toàn bộ phục vụ và tải đồng thời). 2 vCPU + 2 GiB RAM trống là điểm xuất phát thử, không bảo đảm tải production.
- Docker chưa được chạy ở môi trường xây dựng này; cần xác nhận `docker compose ps` + HTTPS thực tế. Test Flask trên cloud 6/6 truyền qua logic với vector giả; model thật tải và chạy trên đầu vào tổng hợp. Bản web 0.2 người dùng báo hai điểm khớp, không chứng minh độ chính xác hệ thống VPS.

## Sao lưu / dừng
Dừng nếu cần: `docker compose -f vps/compose.yaml stop`. Không dùng `down -v` (sẽ mất DB). Sao lưu volume SQLite khi app dừng hoặc qua SQLite online backup, lưu .env khóa mã hóa riêng; kiểm tra restore trên bản cô lập trước khi thay đổi dữ liệu. Đừng upload DB hoặc khóa lên GitHub. Phiên này không có cập nhật native, không đụng GoldenFarm hay OTA.
