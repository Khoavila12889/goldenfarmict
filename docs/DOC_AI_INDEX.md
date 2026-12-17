# Chỉ mục tài liệu cho Trợ lý AI

Quản lý ngay trong module **Tài liệu → Chỉ mục Trợ lý AI** (admin/head):
trạng thái từng ổ, Đồng bộ tất cả/Quét lại, lần quét cuối, số mục/file/thư mục,
số file đã trích nội dung, lỗi, bật/tắt ổ trong Trợ lý AI, mở Phân quyền.

## Cơ chế
- Bảng doc_ai_index_state + doc_ai_index_items (PostgreSQL).
- Crawl SMB/FTP/Google Drive theo lịch 6 giờ, ổ mới tự vào hàng đợi,
  đồng bộ tăng dần theo size/modified, xoá mục biến mất sau quét trọn vẹn.
- Trích nội dung PDF/DOCX/XLSX/TXT/CSV/MD/JSON/XML/LOG: file <=5MB,
  tối đa 250 file/lượt/ổ, tổng <=150MB, text <=30.000 ký tự/file.
- Tìm không dấu/có dấu, đồng nghĩa nghiệp vụ (Halal, ISO, kiểm nghiệm,
  chứng nhận/chứng chỉ, quy trình, biểu mẫu), ưu tiên tên/thư mục/đường dẫn
  rồi nội dung; khớp token nguyên vẹn (ISO không dính Atiso).
- Phân quyền lúc tìm theo storage_permissions + thư mục: chỉ trả mục
  người hỏi được đọc; admin/head theo quyền module Tài liệu hiện hành.
- API: GET /api/documents/ai-index/status,
  POST /api/documents/ai-index/sync,
  PUT /api/documents/ai-index/{config_id}/enabled (admin/head).
