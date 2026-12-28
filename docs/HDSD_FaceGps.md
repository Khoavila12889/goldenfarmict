# 📘 HƯỚNG DẪN CHẤM CÔNG KHUÔN MẶT + GPS (IN / OUT)

*(Dành cho nhân viên — một chức năng duy nhất, OTA 1.0.274)*

---

## I. NGUYÊN TẮC

- Chấm công chỉ có **một nút duy nhất**: **Chấm công IN/OUT**.
- Không nhập mã nhân viên, không chọn IN/OUT: máy tự nhận diện khuôn mặt,
  lấy toạ độ GPS tươi tại nơi quét mặt (song song lúc chụp mặt, không dùng
  toạ độ cũ) và tự xác định IN hay OUT.
- Chỉ dùng trên **APK GoldenFarm Android** hoặc **PWA iOS đã cài vào màn hình
  chính** (như Chấm công GPS trước đây). Web thường không chấm được.
- Ảnh khuôn mặt không lưu trên server công ty; chỉ lưu tên/mã nhận diện,
  điểm khớp, toạ độ và thời gian chấm.

## II. QUY TRÌNH CHẤM VÀO (IN)

1. Mở app GoldenFarm → **Chấm công GPS**, tab **Khuôn mặt** (khung hình ở trên cùng, tabs module phía dưới khung). Camera tự mở.
2. Nhìn thẳng vào khung oval, đủ sáng, không che mặt.
3. Bấm **Chấm công IN/OUT** một lần.
4. Máy lấy toạ độ mới nhất + chụp mặt cùng lúc, nhận diện và hiện popup
   **“Chấm công IN thành công”** kèm vị trí văn phòng, ngày và giờ IN.
   Bấm **Đóng** để tắt popup.
5. Quét mặt ở đâu, phiên GPS được mở song song tại đúng toạ độ nơi quét:
   trong bán kính điểm chấm công thì ghi điểm đó, ngoài bán kính vẫn mở
   phiên GPS tại nơi quét (hiện trường).

## III. QUY TRÌNH CHẤM RA (OUT)

1. Cuối ca, mở lại **Chấm công GPS**, nhìn vào khung mặt.
2. Bấm đúng nút **Chấm công IN/OUT** như lúc vào.
3. Máy tự hiểu đây là lượt OUT (phiên GPS đang mở), hiện popup
   **“Chấm công OUT thành công”** kèm vị trí văn phòng, ngày và giờ OUT,
   đồng thời đóng phiên GPS.

> Tự xác định VÀO/RA theo phiên GPS đang mở (quét mặt = chấm GPS song
> song, hai nguồn luôn cùng trạng thái). Bấm nhầm hai lần liên tiếp sẽ thành VÀO rồi RA —
> kiểm tra popup sau mỗi lần bấm.

## IV. LẤY MẪU KHUÔN MẶT (QUẢN TRỊ)

1. Admin mở **Chấm công GPS** → tab **Cài đặt lấy mẫu** ở hàng tabs phía dưới khung hình.
2. Nhập mã nhân viên + tên, tick **Nhân viên đã đồng ý lấy mẫu khuôn mặt**
   (bắt buộc), tick **Thay mẫu hiện có** nếu đăng ký lại.
3. Lấy mẫu chuẩn như app ngân hàng: nhân viên đủ sáng, bỏ khẩu trang/kính
   râm, mặt trong khung oval cách camera 30–50cm. Bấm **Quay video lấy mẫu
   (5 giây)** và làm theo từng bước mỗi giây: nhìn thẳng → quay trái nhẹ →
   quay phải nhẹ → ngẩng nhẹ → cúi nhẹ. Máy tự trích 5 khung mẫu (không lưu
   video), hiện ảnh xem trước; đúng người thì bấm **Lưu 5 mẫu đã trích**,
   chưa đạt bấm **Quay lại từ đầu**. Có thể **Chọn video có sẵn** để trích
   5 khung, hoặc **Lấy 5 mẫu từ camera** nếu không quay video.
4. Mẫu đăng ký bằng mã nhân viên thật: khuôn mặt phải khớp tài khoản đang
   đăng nhập mới ghi chấm công; không khớp máy báo rõ và không ghi.

## V. LỖI THƯỜNG GẶP

| Thông báo | Cách xử lý |
|---|---|
| Chưa có toạ độ GPS | Bật GPS + quyền Vị trí cho app, chờ hiện toạ độ rồi bấm lại |
| Không mở được camera | Cấp quyền Camera cho app, mở lại trang |
| Không nhận ra khuôn mặt / chưa đủ chắc chắn | Đủ sáng, nhìn thẳng khung, bỏ khẩu trang/kính râm, bấm lại; vẫn lỗi thì admin lấy lại 5 mẫu |
| Khuôn mặt không khớp tài khoản đăng nhập | Đăng nhập đúng tài khoản của mình rồi chấm lại |
| Ngoài bán kính văn phòng | Vẫn chấm được: phiên GPS mở tại toạ độ nơi quét mặt (hiện trường) |
| Chưa cấu hình máy nhận diện / không kết nối được | Báo IT (lỗi cấu hình/kết nối máy nhận diện, không phải lỗi điện thoại) |

## VI. CHI TIẾT (CHỈ ADMIN)

Nhân viên chỉ thấy popup thành công IN/OUT (vị trí văn phòng, ngày, giờ).
Chi tiết từng lượt chấm (điểm khớp, toạ độ, khoảng cách, lý do đồng bộ GPS)
chỉ admin xem trong **Chấm công GPS → Cài đặt lấy mẫu → Chi tiết chấm
khuôn mặt — chỉ admin**.

## VII. TỰ TẠO MẪU — ADMIN DUYỆT CUỐI CÙNG

1. Chưa có mẫu: mở app hiện popup **Tạo mẫu khuôn mặt**, bấm **Tạo mẫu
   ngay**: khung camera đưa lên đầu màn hình, hướng dẫn hiện ngay trên khung hình (đủ sáng, bỏ khẩu trang/kính râm, mặt trong khung oval), nút thao tác ngay dưới khung. Tích đồng ý, bấm **Quay video tạo mẫu (5 giây)** và làm theo thanh hướng dẫn trên khung từng giây (nhìn thẳng → quay trái nhẹ → quay phải nhẹ → ngẩng nhẹ → cúi nhẹ, chấm tiến trình 5 bước, ký hiệu mũi tên trên khung chỉ hướng quay mặt: trái/phải/ngẩng lên/cúi xuống), kiểm tra 5 khung
   rồi bấm **Gửi mẫu chờ admin duyệt**.
2. Mẫu gửi đi **chưa dùng để chấm công**: admin là người kiểm tra dữ liệu
   mẫu cuối cùng. Trong lúc chờ, app hiện **Mẫu đang chờ admin kiểm tra
   duyệt** và chưa chấm IN/OUT được.
3. Admin vào **Chấm công GPS → Cài đặt lấy mẫu → Mẫu chờ admin duyệt**,
   xem 5 khung của từng nhân viên: đúng người, đủ sáng, rõ mặt thì bấm
   **Duyệt mẫu** (lúc này mẫu chính thức mới được lưu, ảnh chờ duyệt bị
   xoá); chưa đạt bấm **Không duyệt** kèm lý do, nhân viên thấy lý do và
   tạo lại mẫu mới.
4. Duyệt xong nhân viên bấm **Chấm công IN/OUT** ngay trong app đang mở
   (app tự kiểm tra lại trạng thái mẫu lúc bấm, không cần đóng/mở lại).
   Nếu 5 khung không thấy khuôn mặt rõ, mẫu tự chuyển **Không duyệt** kèm
   lý do để nhân viên lấy lại mẫu, không kẹt chờ duyệt.

Khi mở phần lấy mẫu trên điện thoại, khung nút **Quay video 5 giây / Lấy 5 mẫu từ camera (hoặc Gửi mẫu chờ duyệt) / Để sau** bám cố định phía trên thanh điều hướng đáy, cuộn trang vẫn bấm được, không bị che nút.
