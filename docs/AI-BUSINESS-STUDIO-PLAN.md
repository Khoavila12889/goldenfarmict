# Golden Farm | Kế hoạch AI Business Studio

Phạm vi hiện tại là giao diện desktop dành cho Admin tại /ai-business-studio. Giữ nguyên mobile, API, cổng, quyền và dữ liệu nghiệp vụ. Chưa có phỏng vấn hoặc đối chiếu sổ thực tế. Thời lượng là dự kiến, tính theo ngày làm việc.

| Level | Kết quả cần bàn giao | Điều kiện nghiệm thu | Dự kiến |
|---|---|---|---|
| 1. Khảo sát | Bản đồ nguồn bên dưới và biên bản đối chiếu | Chủ nghiệp vụ xác nhận cách tính, quyền, ngưỡng | 5 ngày |
| 2. Điều hành desktop | Số liệu có nguồn, phân biệt thiếu dữ liệu và số 0, tách demo | Kiểm thử dữ liệu rỗng, lỗi, quyền, màn hình 1024 và 1440 px | 3–5 ngày |
| 3. Thử nghiệm nghiệp vụ | Danh sách việc, bộ lọc, bằng chứng và nháp cho 6 nhóm bên dưới | Mỗi nhóm kiểm tra 5 trường hợp, đối chiếu chứng từ, ghi nhận bỏ sót và báo sai | 5–7 ngày |
| 4. AI Gateway | Thử diễn giải bằng LLM trên dữ liệu đã giảm định danh, có nguồn, giới hạn chi phí và phương án dự phòng | Kiểm tra quyền dùng dữ liệu, không sai số hoặc bịa nguồn trên bộ thử, mất kết nối vẫn đọc được số liệu | 7–10 ngày |
| 5. Duyệt và giao việc | Liên kết Agent Todo với người chịu trách nhiệm, hạn và lịch sử quyết định | Kiểm thử từ chối, duyệt trùng, sai quyền, dữ liệu thay đổi sau khi lập nháp | 5–7 ngày |
| 6. Thí điểm | Admin cùng đại diện các phòng kiểm tra trên dữ liệu được phép, tổng kết và quyết định mở rộng | Đo thời gian trước/sau, tỷ lệ chấp nhận, sửa và hoàn thành đúng hạn, không lộ dữ liệu | 5–10 ngày |

Có thể làm mẫu chỉ đọc ở Level 2–3 trong khi chờ đối chiếu Level 1. Chưa tự động gửi, tạo đơn, đổi giá hoặc ghi nhận thanh toán. Chưa mở thêm quyền. Thay đổi backend hay triển khai production là bước riêng.

## Level 1 – đối chiếu trong 5 ngày

| Ngày và đầu mối | Nguồn hiện có | Việc cần xác nhận |
|---|---|---|
| 1 • Điều hành | ITG ph96, ceo-report-real | Đối chiếu hai ngày có đơn gần nhất, ghi rõ ngày chốt, thuế, đơn hủy/trả. Không mặc định là hôm nay và hôm qua. |
| 2 • Sales và CRM | crm_customer_activities và ph96, crm-* và dormant-real | So sánh hạn chăm sóc với ngày mua cuối. Kiểm tra khách theo mùa và khách mới. Mốc 30 ngày hiện có cần được xác nhận theo kênh. |
| 3 • Kho và vận hành | ph96, ct96ct, cdvt13, unshipped-* và low-stock-real | Kiểm tra xuất một phần, kho được bán, đơn vị tính, hàng giữ chỗ, tốc độ 90 ngày và thời gian bổ sung. Tồn kế toán chưa trừ đơn chờ xuất. |
| 4 • Kế toán | ph96, zero-revenue-real | Phân loại hàng mẫu, khuyến mại, thiếu giá và sai chứng từ. Không quy mọi đơn 0 đồng là lỗi. |
| 5 • IT và trưởng phòng | overview, Agent Todo, chính sách quyền | Đối chiếu vai trò, thời điểm nguồn, chủ xử lý và quyền duyệt. Chốt trường hợp được phép dùng với AI Gateway. |

### Kết quả rà soát mã nguồn

- backend/app/routers/ai_business_studio.py có 6 nhóm việc trong _work_queue. Danh sách tuyển chọn có thể thiếu nhóm khi nguồn lỗi. Không dùng số tình huống làm tổng số đơn hoặc khách.
- _real_scenarios có thể trả mô phỏng. Chỉ lấy real bằng true cho khu điều hành.
- _evidence gán generated_at và synced_at bằng giờ lập báo cáo, một số trường tiền thiếu được thay bằng 0. Chưa xác minh được nguồn cho các số tiền 0. Cần bổ sung trạng thái từng nguồn trước khi chốt số liệu.
- _inventory lưu tạm 180 giây theo danh sách mã hàng. Không suy rộng từ một nhóm mã ra toàn kho.
- run_agent dùng quy tắc. Nút duyệt trong Live demo chỉ đổi trạng thái giao diện. Không tính là phê duyệt nghiệp vụ.

### Mẫu ghi nhận từng trường hợp

| Mã tham chiếu nội bộ | Ngày chốt | Kết quả nguồn | Kết quả Studio | Sai lệch và nguyên nhân | Người xác nhận | Trạng thái |
|---|---|---|---|---|---|---|
| | | | | | | Chờ đối chiếu |

Dùng mã ẩn danh trong tài liệu dự án. Lưu chứng từ gốc tại hệ thống nghiệp vụ. Với mỗi quy trình đo thời gian từ lúc nhận việc đến khi có nháp dùng được. So sánh trung vị trước và sau trên cùng loại việc. Mục tiêu thử nghiệm giảm 50% thời gian lập báo cáo. Sai quyền hoặc sai số liệu trọng yếu thì dừng mở rộng, quay về quy trình hiện hành và kiểm tra nguồn.

## Tiến độ

- Level 1 đã rà mã nguồn và chuẩn bị [30 ca đối chiếu](AI-BUSINESS-STUDIO-UAT.csv). Chưa có kết quả từ các phòng ban.
- Level 2–3 có bản mẫu desktop trong mã nguồn. Chạy từ frontend bằng `node --test tests/studio-review.test.js`. Đã kiểm tra logic và kết xuất HTML với dữ liệu thử. Chưa nghiệm thu trình duyệt hay triển khai.
- Level 4–6 chưa kích hoạt. Dùng kết quả đối chiếu để chọn nghiệp vụ thí điểm trước khi đưa dữ liệu vào mô hình.
