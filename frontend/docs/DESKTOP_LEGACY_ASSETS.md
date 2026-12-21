# Desktop legacy assets

Tab desktop đang mở giữ index/chunk hash của bản trước. Khi deploy frontend mới,
asset cũ phải còn phục vụ được, nếu không module lazy-load trả 404 và app hiện
màn hình lỗi (GF-IZ7X3S, 18/12/2026).

- `frontend/legacy-assets/` chứa chunk JS/CSS của các bản trước, mount read-only
  vào frontend container tại `/usr/share/nginx/html/legacy-assets`.
- Nginx: `/assets/<hash>.js|css` thử bản hiện tại trước, thiếu thì fallback
  `/legacy-assets/<hash>.js|css`.
- Trước mỗi deploy frontend, chép `dist/assets/*` của bản đang chạy vào
  `frontend/legacy-assets/` (không ghi đè file cùng tên), chmod 644.
- Không xoá thư mục này khi dọn đĩa; chỉ rút gọn khi chắc chắn không còn tab cũ.
