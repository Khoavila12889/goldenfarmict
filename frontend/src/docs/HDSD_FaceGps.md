# Chấm công Face + GPS (IN/OUT)

## I. NGUYÊN TẮC

- Chấm công chỉ có **một nút duy nhất**: **Chấm công IN/OUT**.
- Không nhập mã nhân viên, không chọn IN/OUT: máy tự nhận diện khuôn mặt,
  lấy toạ độ GPS tươi tại nơi quét mặt (song song lúc chụp mặt, không dùng
  toạ độ cũ) và tự xác định IN hay OUT.
- Chỉ dùng trên **APK GoldenFarm Android** hoặc **PWA iOS đã cài vào màn hình
  chính** (như Chấm công GPS trước đây). Web thường không chấm được.
- Hệ thống đối chiếu khuôn mặt với dữ liệu đã duyệt của mã đăng nhập. Năm ảnh chờ duyệt được lưu tạm và xóa khỏi yêu cầu sau khi xử lý.

## II. QUY TRÌNH CHẤM VÀO (IN)

1. Mở app GoldenFarm → **Chấm công GPS**, tab **Khuôn mặt** (khung hình ở trên cùng, tabs module phía dưới khung). Camera tự mở.
2. Nhìn thẳng vào khung oval, đủ sáng, không che mặt.
3. Bấm **Chấm công IN/OUT** một lần.
4. Máy lấy toạ độ mới nhất + chụp mặt cùng lúc, nhận diện và hiện popup
   icon IN màu xanh kèm vị trí văn phòng, ngày và giờ IN.
   Bấm **Đóng** để tắt popup.
5. Quét mặt ở đâu, phiên GPS được mở song song tại đúng toạ độ nơi quét:
   trong bán kính điểm chấm công thì ghi điểm đó, ngoài bán kính vẫn mở
   phiên GPS tại nơi quét (hiện trường).

## III. QUY TRÌNH CHẤM RA (OUT)

1. Cuối ca, mở lại **Chấm công GPS**, nhìn vào khung mặt.
2. Bấm đúng nút **Chấm công IN/OUT** như lúc vào.
3. Máy tự hiểu đây là lượt OUT (phiên GPS đang mở), hiện popup
   icon OUT màu cam kèm vị trí văn phòng, ngày và giờ OUT,
   đồng thời đóng phiên GPS.

> Tự xác định VÀO/RA theo phiên GPS đang mở (quét mặt = chấm GPS song
> song, hai nguồn luôn cùng trạng thái). Bấm nhầm hai lần liên tiếp sẽ thành VÀO rồi RA —
> kiểm tra popup sau mỗi lần bấm.

## IV. Cập nhật dữ liệu xác thực

1. Bấm **Cập nhật dữ liệu xác thực**, đồng ý sử dụng dữ liệu của chính mình. Để trọn mặt và cằm trong khung oval, bỏ khẩu trang và kính râm.
2. Chọn **Quay chậm 5 bước (~16 giây)**. Nhìn thẳng, quay trái, quay phải, ngẩng rồi cúi nhẹ. Mỗi bước di chuyển chậm trong 1,6 giây và giữ yên ít nhất 1,6 giây. Nếu ảnh mờ, làm lại bước đang hiển thị.
3. Kiểm tra năm ảnh rồi bấm **Gửi dữ liệu chờ duyệt**. Chưa được duyệt thì chưa chấm công được. Nếu bị từ chối, xem lý do và cập nhật lại. Khi được duyệt, nút cập nhật sẽ ẩn.
4. Trong **Phiếu lương**, nhập mật khẩu hoặc chọn **Mở bằng khuôn mặt** để xác thực cho chính tài khoản đang đăng nhập.

## V. LỖI THƯỜNG GẶP

| Thông báo | Cách xử lý |
|---|---|
| Chưa có toạ độ GPS | Bật GPS + quyền Vị trí cho app, chờ định vị rồi bấm lại |
| Không mở được camera | Cấp quyền Camera cho app, mở lại trang |
| Không nhận ra khuôn mặt / chưa đủ chắc chắn | Đủ sáng, nhìn thẳng khung, bỏ khẩu trang/kính râm, bấm lại; vẫn lỗi thì báo quản trị viên |
| Khuôn mặt không khớp tài khoản đăng nhập | Đăng nhập đúng tài khoản của mình rồi chấm lại |
| Ngoài bán kính văn phòng | Vẫn chấm được: phiên GPS mở tại toạ độ nơi quét mặt (hiện trường) |
| Chưa cấu hình máy nhận diện / không kết nối được | Báo IT (lỗi cấu hình/kết nối máy nhận diện, không phải lỗi điện thoại) |

## VI. Quản trị chấm công

Vào **Cài đặt → Chấm công → Duyệt xác thực**. Kiểm tra đúng người và đủ năm ảnh rõ nét trước khi chọn **Duyệt dữ liệu**. Khi chọn **Không duyệt**, phải nhập lý do để nhân viên biết cần sửa gì. Thẻ đã xử lý biến mất và danh sách tự cập nhật.

Trong **Nhân viên và dữ liệu xác thực**, tìm theo tên, mã nhân viên, ID hoặc phòng ban và lọc theo trạng thái. Bấm tên để mở hồ sơ trong mục Nhân viên. Chỉ quản trị viên xem được chi tiết xác thực khi chấm công.

Các mục ca, phân ca, địa điểm, GPS và Firebase, bảng công và sự kiện mở trực tiếp từ đầu trang. **Tổng hợp GPS** chỉ tính nguồn GPS. Cuối trang có trạng thái **Vệ tinh GPS + Lương**.
