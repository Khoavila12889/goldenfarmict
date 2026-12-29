# 📘 HƯỚNG DẪN SỬ DỤNG PHÂN HỆ QUẢN LÝ CÔNG VIỆC (TODOS & TASK KANBAN)

*(Dành cho người dùng cuối – End-user)*

---

## I. TỔNG QUAN VỀ PHÂN HỆ

Phân hệ Quản lý Công việc & Todos giúp bạn dễ dàng theo dõi, lập kế hoạch, phân công và quản lý tiến độ công việc cá nhân cũng như phòng ban theo mô hình bảng Kanban trực quan và hiện đại.

**Các điểm nổi bật:**
- **Theo dõi tiến độ trực quan:** Dễ dàng nhận biết trạng thái công việc qua các cột Kanban (Cần làm, Đang thực hiện, Chờ duyệt, Đã hoàn thành).
- **Cập nhật thời gian thực (Realtime):** Mọi thay đổi trạng thái hay công việc mới sẽ tự động hiển thị ngay lập tức cho các thành viên liên quan.
- **Chuẩn hóa thời gian:** Hạn hoàn thành hiển thị theo chuẩn **DD/MM/YYYY** (Ví dụ: 25/07/2026), chọn bằng **lịch (calendar)** khi click vào ô, không nhập tay.
- **Kiểm tra hạn hợp lệ:** Không thể đặt hạn hoàn thành trước ngày hiện tại — hệ thống hiện cảnh báo và chặn lưu.

---

## II. GIAO DIỆN CHÍNH & CÁC THÀNH PHẦN

### 1. Thống kê KPI (Stats Cards)

Nằm ở ngay đầu trang, giúp bạn nắm bắt nhanh tổng quan công việc:

| Thẻ | Ý nghĩa |
|-----|---------|
| **Tổng công việc** | Tổng số lượng task trong bộ lọc hiện tại |
| **Cần làm** | Các công việc mới tạo, chưa bắt đầu |
| **Đang xử lý** | Công việc đang trong quá trình thực hiện |
| **Chờ kiểm tra** | Công việc đã làm xong, chờ cấp trên/đồng nghiệp duyệt |
| **Đã hoàn thành** | Công việc đã kết thúc thành công |
| **Quá hạn** | Công việc chưa xong nhưng đã quá hạn hoàn thành (Due Date) |

💡 **Mẹo:** Bạn có thể nhấp chuột trực tiếp vào từng ô KPI để lọc nhanh các công việc thuộc trạng thái đó.

### 2. Thanh công cụ & Bộ lọc (Toolbar)

| Thành phần | Chức năng |
|-----------|-----------|
| **Thẻ phạm vi (Scope): Tất cả** | Xem toàn bộ công việc cá nhân và phòng ban |
| **Cá nhân** | Chỉ hiển thị công việc do bạn tạo hoặc được giao trực tiếp |
| **Phòng ban** | Hiển thị công việc chung của phòng ban bạn |
| **Tìm kiếm** | Nhập từ khóa để tìm kiếm nhanh theo tên tiêu đề công việc |
| **Độ ưu tiên** | Lọc công việc theo mức độ: Thấp, Trung bình, Cao, Khẩn cấp |
| **Nút Tải lại** | Làm mới dữ liệu hệ thống thủ công |

---

## III. HƯỚNG DẪN THAO TÁC CHI TIẾT

### Bước 1: Tạo mới một công việc (Create Task)

1. Nhấp vào nút **+ Tạo công việc mới** (màu xanh ở góc trên bên phải).
2. Cửa sổ **Tạo mới Công việc** xuất hiện, điền các thông tin sau:

| Trường thông tin | Hướng dẫn nhập | Yêu cầu |
|-----------------|----------------|---------|
| **Tên công việc** | Nhập tiêu đề rõ ràng, ngắn gọn về việc cần làm | **Bắt buộc** (*) |
| **Mô tả chi tiết** | Nhập thêm hướng dẫn, yêu cầu cụ thể hoặc ghi chú | Tùy chọn |
| **Phạm vi (Scope)** | Chọn **Cá nhân** (Chỉ bạn thấy) hoặc **Phòng ban** (Cả phòng thấy) | Bắt buộc |
| **Người thực hiện** | Chọn người nhận nhiệm vụ từ danh sách nhân viên | Tùy chọn |
| **Độ ưu tiên** | Chọn: Thấp, Trung bình, Cao, Khẩn cấp 🚨 | Bắt buộc |
| **Hạn hoàn thành** | Click vào ô để mở **lịch (calendar)**, chọn ngày (hiển thị DD/MM/YYYY). **Không thể chọn ngày đã qua** — sẽ báo lỗi ⚠️ *"Đã hết giờ, không thể đặt hạn trước ngày hiện tại!"* | Tùy chọn |
| **Tags / Nhãn** | Nhập các từ khóa phân loại, cách nhau bằng dấu phẩy (VD: IT, Báo cáo) | Tùy chọn |

### Bước 2: Tạo danh sách việc nhỏ (Subtasks Checklist)

Nằm ngay trong khung Tạo mới / Chỉnh sửa công việc:

1. Di chuyển xuống phần **Danh sách việc nhỏ (Subtasks Checklist)**.
2. Nhập nội dung việc nhỏ vào ô *"Thêm mục việc cần hoàn thành..."*.
3. Nhấn nút **Thêm** (hoặc ấn phím **Enter** trên bàn phím).
4. Bạn có thể thêm nhiều công việc nhỏ nối tiếp nhau để tạo thành danh sách kiểm tra (Checklist).

### Bước 3: Cập nhật & Chuyển trạng thái công việc

Bạn có **2 cách** cập nhật trạng thái nhanh:

**Cách 1: Menu chuyển nhanh trên thẻ (Khuyên dùng)**
- Tại mỗi thẻ công việc trên bảng Kanban, bạn sẽ thấy một ô chọn trạng thái ở phía dưới.
- Bấm vào ô và chọn trạng thái mới: **Cần làm → Đang xử lý → Hoàn thành** (hoặc **Hủy**).
- ⚠️ **Không có lựa chọn "Chờ duyệt" trong danh sách** — trạng thái Chờ duyệt do hệ thống tự chuyển khi có thay đổi cần trưởng phòng duyệt (xem mục V).

**Cách 2: Cập nhật danh sách Subtask**
- Bấm vào thẻ để mở chi tiết công việc (hoặc icon ✏️ để chỉnh sửa).
- Tích chọn ☑ **nhiều** ô vuông bên cạnh các việc nhỏ đã làm xong, đổi trạng thái nếu cần — nút **Gửi duyệt (Submit)** / **Lưu thay đổi** tự hiện khi có thay đổi.
- Bấm Submit một lần để gửi toàn bộ thay đổi (phòng bật duyệt: trưởng phòng duyệt xong thanh tiến độ Subtask ngoài thẻ Kanban mới cập nhật % hoàn thành).

### Bước 4: Chỉnh sửa hoặc Xóa công việc

| Thao tác | Cách thực hiện |
|----------|----------------|
| **Chỉnh sửa** | Bấm vào icon ✏️ ở góc trên bên phải thẻ công việc để mở cửa sổ cập nhật thông tin |
| **Xóa công việc** | Bấm vào icon 🗑️ màu đỏ → Nhấn **OK** khi hệ thống hỏi xác nhận |

---

## IV. QUYỀN HẠN & BẢO MẬT (PERMISSIONS)

Tùy vào vai trò (Role) của bạn trong hệ thống, quyền hạn thao tác sẽ khác nhau:

| Vai trò | Quyền hạn |
|---------|-----------|
| **Quản trị viên (Admin)** | Có toàn quyền xem, chỉnh sửa, chuyển trạng thái và xóa **tất cả** công việc |
| **Trưởng phòng (Head)** | Có toàn quyền quản lý công việc thuộc phòng ban mình phụ trách và công việc do mình tạo ra/được giao |
| **Nhân viên (User)** | **Được phép:** Tạo mới công việc, chỉnh sửa/chuyển trạng thái công việc do mình tạo hoặc được giao, **xóa công việc do chính mình tạo**<br>**Hạn chế:** Các công việc không thuộc quyền hạn sẽ có biểu tượng cảnh báo ⚠️ *Chỉ xem*, nút chỉnh sửa/xóa và ô chuyển trạng thái sẽ bị ẩn hoặc vô hiệu hóa |

---

## V. QUY TRÌNH CHỜ DUYỆT — DUYỆT / KHÔNG DUYỆT (phòng ban bật duyệt)

Áp dụng cho phòng ban có bật duyệt công việc (ví dụ Kỹ Thuật). Phòng tắt duyệt (ví dụ Nghiên cứu ứng dụng/RD) và công việc cá nhân: sửa/chuyển trạng thái áp dụng ngay như cũ.

### 1. Sửa nhiều thay đổi rồi Submit gửi duyệt một lần (multiple edit)

Nhân viên mở một công việc (project) và **chỉnh sửa thoải mái nhiều thứ cùng lúc**: tick hoàn thành **nhiều việc nhỏ (subtask)**, thêm/xoá việc nhỏ, đổi trạng thái (Cần làm / Đang xử lý / Hoàn thành / Hủy), sửa nội dung, hạn, người phụ trách… Các thay đổi này trước hết chỉ là **bản nháp trên máy của bạn**, chưa gửi đi.

- Ngay khi có thay đổi, thanh **"N thay đổi chưa gửi"** tự hiện với nút **Gửi duyệt (Submit)** và **Huỷ thay đổi**. Chỉnh sửa chán chê rồi bấm **Gửi duyệt (Submit)** một lần là **toàn bộ thay đổi của project đó** được gửi cho trưởng phòng duyệt, công việc vào **Chờ duyệt**, thay đổi **chưa áp dụng ngay**.
- Đổi trạng thái ngay trên thẻ Kanban cũng vậy: chọn trạng thái mới xong bấm **Gửi duyệt (Submit)** trên thẻ mới gửi.
- Danh sách trạng thái **không còn lựa chọn "Chờ duyệt"** để chọn tay.
- Đang chờ duyệt mà sửa tiếp: mở công việc sẽ thấy bản đang chờ duyệt để sửa/gộp thêm rồi Submit lại, yêu cầu duyệt cập nhật theo nội dung mới nhất, bản gốc trước khi sửa vẫn được giữ nguyên để đối chiếu/hoàn tác. Rút hết thay đổi về như cũ rồi Submit thì yêu cầu chờ duyệt tự huỷ.
- Đóng cửa sổ khi còn thay đổi chưa gửi: hệ thống hỏi xác nhận trước khi bỏ nháp.

### 2. Trưởng phòng duyệt thế nào?

Trên thẻ công việc và trong chi tiết công việc đang Chờ duyệt sẽ hiện nhãn **Chờ duyệt**, tóm tắt thay đổi và **2 nút: Duyệt / Không duyệt** (chỉ trưởng/phó phòng và quản trị viên thấy).

| Nút | Kết quả |
|-----|---------|
| **Duyệt** | Yêu cầu cập nhật hoặc chuyển trạng thái được **hoàn tất/áp dụng** |
| **Không duyệt** | Mọi chỉnh sửa, cập nhật hoặc chuyển trạng thái **bị trả về như cũ**, công việc giữ nguyên trạng thái ban đầu |

### 3. Các trường hợp khác

- **Việc phòng ban mới tạo** (chưa duyệt): Duyệt → việc hiện cho cả phòng; Không duyệt → việc bị hủy bỏ.
- **Việc cũ đang Chờ duyệt hoàn thành**: Duyệt → Hoàn thành; Không duyệt → trả về Đang xử lý.
- **Trưởng/phó phòng và quản trị viên** sửa công việc: áp dụng ngay, không qua chờ duyệt.
- Nhân viên **không tự duyệt được** thay đổi của chính mình.
