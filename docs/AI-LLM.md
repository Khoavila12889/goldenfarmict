# Trợ lý AI (LLM) — vận hành lâu dài

Cập nhật: 2026-12-16. Nơi quản trị duy nhất: **Cài đặt → Trợ lý AI (LLM)**
(chỉ admin). Đổi provider/model/base URL/key tại đó, áp dụng ngay,
không sửa code hay file thủ công.

## Kiến trúc

0. **Giới hạn phạm vi công ty** (mặc định BẬT): bộ lọc xác định tại
   server chạy trước truy hồi và trước LLM. Chỉ cho phép sản phẩm/
   thương hiệu Golden Farm, công thức NCUD, giá/bán hàng theo quyền,
   tài liệu nội bộ, quy trình/module/chấm công/booking/ticket/phiếu
   lương và công việc công ty. Chủ đề cá nhân/ngoài phạm vi bị từ chối
   ngay, không tra dữ liệu và không tốn token LLM. Câu mơ hồ được hỏi
   làm rõ; follow-up ngắn trong hội thoại công ty vẫn được phép.
   Admin bật/tắt và sửa nội dung từ chối tại **Cài đặt → Trợ lý AI
   (LLM)**. Log `ai_scope_blocked` chỉ ghi user, thời gian của log,
   nhóm chủ đề và độ dài câu hỏi, không lưu nội dung câu hỏi.
1. Bot truy hồi dữ liệu thật trước theo quyền người hỏi: số bán ITG,
   giá/hình website goldenfarm.com.vn, công thức NCUD (admin/NCUD),
   tài liệu theo quyền Documents.
2. LLM chỉ tổng hợp/diễn đạt tiếng Việt tự nhiên trên dữ liệu đã truy
   hồi (grounded), giữ nguyên số liệu, nêu nguồn, không bịa giá/số
   bán/công thức. Thẻ nguồn/sản phẩm vẫn hiển thị dưới câu trả lời.
3. Lịch sử hội thoại gửi kèm tối đa 6 lượt gần nhất.
4. LLM tắt / chưa có key / lỗi / quá thời gian chờ / chạm hạn mức
   giờ: bot tự trả bản truy hồi cũ, không hỏng tính năng.

## Provider

| Provider | Model mặc định | Base URL mặc định | Key |
|---|---|---|---|
| GoldenFarm Gateway (9Router) | `ag/gemini-3-flash` | `https://api.goldenfarm.com.vn/v1` | Key 9Router |
| Google Gemini | `gemini-2.5-flash` | `https://generativelanguage.googleapis.com/v1beta` | Google AI Studio |
| ChatGPT (OpenAI) | `gpt-4o-mini` | `https://api.openai.com/v1` | OpenAI Platform |

- Model gõ tự do được (ô Model có gợi ý). Tránh `ag/gemini-3.5-flash`
  trên gateway: model này trả câu canned, không dùng cho bot.
- Base URL để trống = mặc định của provider. Chỉ nhận `https://`
  (hoặc http localhost khi dev), không nhúng credential trong URL.
- Đăng nhập Google AI Pro / ChatGPT Plus không thay API key.

## Key và bảo mật

- Key chỉ lưu phía server: `backend/storage/ai-llm/config.json`
  (thư mục 700, file 600; bản trước giữ ở `config.json.bak` cùng 600).
- Trang Cài đặt chỉ nhận dạng che `••••1234`; ô key để trống khi lưu
  là giữ key cũ, muốn xóa thì tick "Xóa key đã lưu".
- Không ghi key/prompt vào log. Log `ai_llm` chỉ có provider, model,
  độ trễ, loại lỗi.
- Có thể cấp key qua biến môi trường container thay cho Settings:
  `GOLDENFARM_API_KEY` / `GEMINI_API_KEY` / `OPENAI_API_KEY`
  (Settings hiện nguồn key là settings/env).

## Thông số chỉnh trong Settings

- Bật/tắt LLM, provider đang dùng, model, base URL, key.
- Bật/tắt **Giới hạn phạm vi công ty** (mặc định bật) và nội dung
  từ chối câu hỏi ngoài phạm vi (tối đa 500 ký tự; để trống dùng mặc định).
- Temperature mặc định 0.2 (bám dữ liệu; tăng sẽ sáng tạo hơn).
- Thời gian chờ tối đa 5–60 giây (mặc định 30).
- Hạn mức mỗi người/giờ 1–600 (mặc định 60) chống cháy quota.
- Hướng dẫn thêm cho trợ lý (tối đa 2.000 ký tự).
- Nút "Lưu + kiểm tra kết nối" gọi thật một câu ngắn và ghi kết quả
  + thời gian vào trạng thái "Kiểm tra gần nhất".

## Đổi model/provider sau này

1. Vào Cài đặt → Trợ lý AI (LLM), chọn tab provider.
2. Sửa model/base URL/key nếu cần, bấm "Lưu + kiểm tra kết nối".
3. Thấy "Kết nối OK" là dùng ngay; lỗi thì bot vẫn trả bản truy hồi,
   kiểm tra lại key/model/base URL rồi test lại.

## Kiểm tra nhanh khi có sự cố

- Header Trợ lý AI hiện `LLM · <model>` là đã bật; `chưa bật LLM`
  là đang tắt hoặc chưa có key.
- Câu trả lời kèm dòng "LLM lỗi (...) — đang trả bản truy hồi" nghĩa
  là fallback đang hoạt động; xem trạng thái test gần nhất trong
  Cài đặt và log backend (`docker logs goldenfarm-backend`, lọc
  `ai_llm`).
- Lưu ý quyền file trên on-prem: thư mục/file config thuộc user
  `nobody` (65534, user chạy container backend) với quyền 700/600.
  Nếu từng tạo file bằng root, container sẽ không đọc được và bot báo
  chưa bật LLM — sửa bằng `chown -R 65534:65534 backend/storage/ai-llm`.

## 2026-12-17 — Ẩn model/ITG, tác vụ trợ lý
- Giao diện người dùng không hiện model/provider hay tên hệ thống bán hàng nội bộ; admin vẫn quản lý tại Cài đặt → Trợ lý AI (LLM).
- Gợi ý theo quyền; bỏ chip sản phẩm bán 90 ngày nhưng vẫn hỏi bán hàng bằng câu tự gõ nếu có quyền.
- Xem lương chính chủ (phiếu có mật khẩu riêng thì mở module nhập tại đó), hướng dẫn/tạo Todo có xác nhận, tài liệu của tôi/chia sẻ theo quyền, booking/ticket/chấm công của tôi.


## Gợi ý theo phòng ban (1.0.148)
Admin quản lý tại Cài đặt → Trợ lý AI (LLM) → Gợi ý theo phòng ban: nhãn, câu hỏi, phòng ban (trống = tất cả), thứ tự, icon, bật/tắt. Seed: Chứng nhận Halal (Hồ sơ chất lượng), Quy trình sản xuất (Sản Xuất), CV ứng viên (Nhân Sự). User chỉ thấy gợi ý chung + phòng ban mình + gợi ý theo quyền; admin thấy tất cả. Box AI hiện tối đa 6 chip/lượt, tự luân phiên 6 giây, dừng khi chạm/gõ, có Đổi gợi ý và Xem tất cả.
