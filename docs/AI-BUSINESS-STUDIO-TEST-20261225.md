# AI Business Studio • Hướng dẫn kiểm thử Admin ngày 25/12/2026

Vào [AI Business Studio](https://noibo.canhdongvang.vn/ai-business-studio) trên máy tính. Trong Agent Todo, lọc **Chờ agent** và tìm nhãn **[TEST**. Chỉ thao tác trên các mã trong bảng bên dưới. Danh sách cũng chứa nhiệm vụ kinh doanh.

## Các màn hình và phạm vi tác động

| Màn hình | Nhiệm vụ | Cách kiểm tra |
|---|---|---|
| Điều hành | Đọc chứng từ theo ngày Việt Nam, đối chiếu tồn và xem các việc cần kiểm tra | Thử 24/12 và 25/12. Đổi ngày chỉ áp dụng cho chứng từ. Số tồn, CRM và trạng thái xuất phản ánh lúc đọc. |
| Live demo | Phát lại từng bước của tình huống, hiển thị chứng cứ và nháp | Tạm dừng, tiếp tục, thử từ chối. Quyết định mô phỏng chỉ nằm trên màn hình. |
| Agent Todo | Lưu việc, chạy, duyệt, từ chối, giao lại, tạm dừng, gỡ vướng, xem lịch sử | Kiểm tra trạng thái sau khi tải lại. Mở trang có thể kích hoạt quy trình tự quét đã quá 24 giờ. |
| Tổng quan | KPI ITG và CRM theo kỳ | Phân biệt toàn kỳ, 30 ngày và hôm nay. Không dùng số 0 để kết luận khi nguồn lỗi. |
| Agent | Xem vai trò và hướng dẫn xử lý | Kiểm tra phạm vi, kỹ năng, phiên bản. Sửa hướng dẫn sẽ lưu thay đổi. |
| Workflow | Tra cứu luồng phối hợp | Đối chiếu vai trò và bước chờ duyệt với tình huống. |
| Test | Mô phỏng yêu cầu và kiểm tra nháp | Thử câu hỏi có từ “chiết khấu”. Phải báo cần duyệt và chưa gửi khách. |
| Quyền share | Lưu dự thảo chia sẻ | Quyền hiệu lực vẫn chỉ dành cho Admin. |

## Bộ kiểm thử Agent Todo

| Mã | Chức năng | Sau khi nhấn Chạy agent |
|---|---|---|
| #26 RD | Checklist R&D, xác nhận tồn kho | Chờ anh duyệt |
| #27 CEO | Đối chiếu báo cáo ngày | Đã xong |
| #28 CRM | Nháp gửi tin chăm sóc khách | Chờ anh duyệt |
| #29 BUY | Rà khách mua lại | Đã xong |
| #30 ORD | Kiểm tra giao hàng | Chờ anh duyệt |
| #31 INV | Tồn kho so với ngưỡng tháng 12 | Chờ anh duyệt |
| #32 REV | Phân loại đơn 0 đồng | Đã xong |

1. Chạy #26, chọn **Từ chối**, nhập lý do và kiểm tra trạng thái Đã từ chối. Chạy lại rồi chọn **Duyệt**. Kỳ vọng Đã xong và có nhật ký.
2. Chạy #27–32 và so trạng thái với bảng. Không có thao tác gửi tin hoặc giao dịch. Kiểm tra riêng nội dung nháp, số liệu và nguồn.
3. Với #27 và #32, vào Điều hành chọn 24/12/2026. Lần đối chiếu ngày 25/12 ghi nhận 195 đơn, 3.030.687.754 đ sau thuế và 24 đơn 0 đồng. Ghi nhận thời điểm nếu có thay đổi.
4. Với #31, bấm Đối chiếu tồn ITG, chọn Tất cả rồi tìm 05500MIKTK. Tính số gói chia 20, so với 1.572 và 3.144 thùng. Kiểm tra mã 2022NHO nếu không có dòng tồn phải ghi thiếu dữ liệu. Ngưỡng 0/0 được tách riêng khi có tồn.

## Kết quả và giới hạn

Đã chạy 7 ca qua hàm xử lý backend với cùng bộ dữ liệu nguồn và thử từ chối, chạy lại, duyệt trên #26. Đã hoàn tác giao dịch thử. Cả 7 nhiệm vụ trở về Chờ agent. Chưa nghiệm thu trên trình duyệt đăng nhập.

Agent Todo hiện dùng từ khóa để định tuyến và mẫu tờ trình chung. Trạng thái Đã xong không chứng minh đã xử lý đúng ngày, đúng mã hàng hay soạn nội dung đạt yêu cầu. Cần đối chiếu tại Điều hành. Kiểm tra quyền và chuyển trạng thái ở backend trước khi mở rộng ngoài Admin. Các nhiệm vụ [TEST] nằm chung danh sách và được tính vào bộ đếm tổng.
