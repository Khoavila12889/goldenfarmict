# Muse · OTA 1.0.331 · FaceCheck mail và vệ tinh

Không có cây source mail trên VPS này. Hai patch mặc định thêm module mới. Nếu đã cài module 330 nguyên bản, dùng hai patch upgrade-330 tương ứng thay cho patch tạo mới. Kiểm tra git apply --check trước khi áp dụng. Cần OpenCV và NumPy. Ghép các đoạn dưới vào handler thật, nối tên hàm và kiểu dữ liệu theo code mail. Không chép đè file dịch vụ. Sao lưu trước khi đổi. Giữ kiểm tra token nội bộ, xác thực phiên, giới hạn body, khóa hoặc instance riêng của YuNet/SFace và các kiểm tra hiện có. Không log payload, không ghi file, không cập nhật mẫu. Chạy python3 -B -m unittest -v test_motion trước khi nhận traffic.

## FaceCheck — POST /api/internal/identify

Sau xác thực token, ngay trước nhánh đọc một image, thay luồng cũ bằng đoạn sau. Giữ kiểm tra DELETED_CODES ở đầu trước cả validate ảnh. Không dùng fallback ảnh đơn khi lỗi. Ví dụ adapter Flask, đổi tên hàm sang hàm có sẵn trên mail.

```python
from facecheck_motion import identify, Denied

def detect(frame):
    detector.setInputSize((frame.shape[1], frame.shape[0]))
    return detector.detect(frame)[1]

def embed(frame, row):
    aligned = recognizer.alignCrop(frame, row)
    return recognizer.feature(aligned).reshape(-1)

try:
    # inference_lock bảo vệ model dùng chung. Nếu dùng pool, lấy instance riêng.
    with inference_lock:
        result = identify(request.get_json(), deleted_codes=DELETED_CODES,
                          decode=decode_existing_bounded_jpeg, detect=detect,
                          embed=embed, lookup=lookup_existing_local,
                          legacy=verify_existing_aws_1to1, threshold=existing_threshold)
    return jsonify(result), 200
except Denied as exc:
    return jsonify(ok=False, message=str(exc)), exc.status
```

decode nhận JPEG base64 không có data prefix, giới hạn kích thước pixel, trả BGR gốc chưa lật hoặc None nếu lỗi. lookup(code) chỉ đọc mẫu đã duyệt theo đúng mã. Trả (dict có code/name/source, danh sách vector 1 chiều đã giải mã). Chỉ trả None cho mã cần tra legacy. Lỗi đọc mẫu phải dừng. legacy(code, jpeg_base64) chỉ gọi AWS 1:1 với khung rõ nhất sau khi đạt kiểm tra thụ động và cả bảy khung cùng người. Trả dict có code sau khi AWS xác minh thành công. Giữ lỗi 404 theo dịch vụ cũ. Không trả embedding/ảnh trong dict. Không khóa chung cuộc gọi mạng nếu wrapper hiện tại đã khóa từng lần inference.

Gửi images gồm 7 JPEG chưa lật, cách nhau 350 ms sau 200 ms ổn định sáng. challenge là passive hoặc bỏ trường này. Không nhận ảnh đơn hay chuỗi 330. Nếu thiếu phiên bản tương thích, xác thực dừng. Đổi existing_threshold thành ngưỡng chuẩn đang dùng. Không thay đổi DELETED_CODES hoặc dữ liệu mẫu.

YuNet trả mỗi hàng gồm xywh, hai mắt, mũi, hai khóe miệng và độ tin cậy. Kiểm tra một mặt, giới hạn lệch hộp, chuẩn hóa theo trục mắt, bù dịch chuyển vùng mắt và trừ nhiễu vùng má. Chấp nhận thay đổi rõ đồng thời ở hai mắt hoặc thay đổi nhỏ vùng mắt kèm dịch chuyển mũi/miệng ở ít nhất hai khung so với khung trước đó. Đo độ nét bằng phương sai Laplacian. So cosine từng cặp embedding và từng khung với mẫu đã duyệt. Khung nét nhất cần đạt ngưỡng chuẩn tối thiểu 0,55. Các ngưỡng phụ thấp hơn 0,10 và tối thiểu 0,45.

Các ngưỡng chưa hiệu chuẩn bằng người thật. Chuỗi 2,1 giây do client lấy, máy chủ không chứng thực thời gian. Video phát lại, ảnh di chuyển hoặc thay đổi ánh sáng cục bộ có thể qua kiểm tra. Người thật ít cử động có thể bị từ chối. Không có cảm biến chiều sâu hoặc nonce. Không lưu ảnh khi thử.

## satellite.py — /api/web/check và /api/web/salary

Giữ token nội bộ, URL và timeout của hàm gọi mail. Đổi wrapper để chuyển nguyên payload JSON và trả cả status HTTP cùng JSON kể cả khi 422/404. Không dùng raise_for_status trước khi lấy lỗi.

```python
from satellite_motion import verify_session_face

def post_identify(payload):
    r = internal_session.post(identify_url, headers=internal_headers,
                              json=payload, timeout=25)
    return r.status_code, r.json()

# /api/web/check sau session, trước ghi IN/OUT
# /api/web/salary trong nhánh face trước trả dữ liệu
# điều kiện chọn nhánh face là "images" in body or "challenge" in body
# loại bỏ mọi nhánh nhận một image hoặc face_image, giữ nhánh password
ident, status = verify_session_face(body, session["employee_code"], post_identify)
if status != 200:
    return jsonify(ident), status
# tiếp tục luồng cũ với ident, giữ GPS, quyền và điều kiện duyệt
```

Triển khai FaceCheck trước, sau đó satellite.py và web gf-web-331.tgz. Giữ assets cũ cho tab đang mở. Giới hạn JSON phải đủ cho 7 JPEG base64, tối đa 900.000 ký tự mỗi ảnh. Kiểm tra 422 trên cả hai đường, mã xóa 404, sai người, ảnh tĩnh, khung trùng và mẫu chờ duyệt không được ghi công. Kiểm tra quyền mở lương, tài khoản đã duyệt, AWS và ảnh in trên Xiaomi. Nếu phải quay lại, khôi phục đồng bộ handler, module và web 330.
