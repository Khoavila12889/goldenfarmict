# FaceCheck Pilot 0.3 — trạm chấm công thử nghiệm

Bản nghiên cứu độc lập, không tích hợp hệ thống GoldenFarm, không ghi công/lương thật. Mục tiêu: một camera, một mã thử do người tự nguyện nhập, xác minh 1:1; không tự nhận dạng người đi qua.

## Windows (Python 3.12 x64)
1. Giải nén thư mục. Cài Python 3.12 x64 từ https://www.python.org/downloads/ nếu chưa có.
2. Nhấp `run-windows.cmd`. Lần đầu cần Internet để cài thư viện và tải model ONNX (~37 MiB) từ OpenCV Zoo ở commit cố định, kiểm SHA-256. Không tải video lên Internet.
3. Mở http://127.0.0.1:8765 trong Chrome/Edge. Chọn webcam hoặc video tự nguyện. Mã mẫu DEMO-01; xác nhận đồng ý thử.
4. Chụp 5 mẫu cùng người, hoặc chọn video 5–10 giây và “Trích 5 khung từ video”, xem lại rồi đăng ký. Không dùng cùng video để chứng minh độ chính xác hay chống giả; xác minh bằng lượt webcam độc lập.
5. Chọn Vào/Ra ca, dùng webcam mới, xem kết quả, xác nhận bằng tay. Mỗi mã tối đa một Vào và một Ra mỗi ngày trong bản thử; chưa hỗ trợ ca đêm/tách ca. Lịch sử thử lưu SQLite tại LocalAppData/GoldenFarmFacePilot, mẫu sinh trắc chỉ lưu RAM phiên chạy; xóa đăng ký hoặc thoát tiến trình để xóa mẫu.
6. Dừng bằng Ctrl+C ở cửa sổ chạy. Không mở cổng LAN hoặc VPS; nếu cần sử dụng nhiều thiết bị thật, cần thiết kế HTTPS, phân quyền, bảo vệ và xóa dữ liệu trước.
 
Web 0.2 có AI thật: ONNX Runtime Web WASM + YuNet + SFace INT8. Tách màn đăng ký và chấm công. Mỗi phiên trình duyệt chứa năm mẫu trong RAM; tải lại mất cả mẫu và nhật ký web. Không gửi ảnh hoặc video lên máy chủ. Dùng video đăng ký một lần và webcam mới để thử xác minh 1:1. Lần tải đầu khoảng 25 MB; tốc độ Xiaomi chưa được đo.

## Phạm vi và giới hạn
- YuNet phát hiện một mặt; SFace xác minh 1:1 theo mã thử. Ngưỡng cosine 0.55 là giả định pilot cần hiệu chỉnh, không phải độ chính xác cam kết. Không có liveness đã kiểm định, không chống được ảnh/video giả; không dùng cho công ty thật.
- Các ảnh không lưu trên đĩa; không đưa dữ liệu thật vào repository. Lịch sử mã thử có thể xóa thủ công bằng cách đóng bản thử rồi xóa DB thử nếu không cần nữa.
- ONVIF/RTSP Imou là giai đoạn tiếp; không quét mạng, không dùng mật khẩu camera trong bản thử.
- Model có giấy phép riêng đi kèm (YuNet MIT, SFace Apache-2.0 ở OpenCV Zoo); kiểm tra cả quyền dữ liệu huấn luyện và điều kiện triển khai với tổ chức trước khi dùng thật.
- Kiểm thử: sau khi cài thư viện và tải model, chạy `.venv\Scripts\python.exe -m unittest -v`.

## Build web trên cloud / Windows
`npm ci` rồi `python prepare_web.py` để tạo dist. Phục vụ dist bằng HTTPS hoặc localhost. `npm test` chạy model với ảnh trống/đầu vào tổng hợp, không chứng minh tỷ lệ nhận diện thật. Không dùng HTTP LAN cho camera thiết bị khác.

## Link kỹ thuật
- https://docs.opencv.org/4.13.0/d0/dd4/tutorial_dnn_face.html
- https://github.com/opencv/opencv_zoo/tree/48b10fa505aeb51fbd127fc60a5c660040e823b7/models/face_detection_yunet
- https://github.com/opencv/opencv_zoo/tree/48b10fa505aeb51fbd127fc60a5c660040e823b7/models/face_recognition_sface

## Web 0.3: quy tắc theo ca
Một mã tự nguyện, bật AI thử 60 giây trong tab hiện; chỉ ghi đề xuất RAM theo lần xác minh đầu sáng và lần cuối chiều. Điểm >=0.55 và hai lượt liên tiếp là điều kiện thử, **không phải** liveness. Ngoài giờ không phân tích; thiếu check-in được đánh dấu ngoại lệ. Không suy ra chiều đi qua cổng. Mô phỏng giờ có bản ghi riêng. Chưa có ca qua đêm, lưu bền, bảng lương, chống giả được kiểm định hoặc nhiều nhân viên; kiểm thử `node --test test_schedule.cjs`.
