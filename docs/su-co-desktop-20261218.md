# Sự cố desktop GoldenFarmICT — 18/12/2026

## Kết luận chốt (10:05–10:15, 18/12/2026)
- **Desktop ĐÃ KHÔI PHỤC.** Live `GET /api/app/version`: bundle **1.0.197**, APK **1.0.197/versionCode 33**.
- Route desktop `/chat /documents /bot-demo /attendance /orders /tickets` đều HTTP 200.
- **APK gửi người dùng ngay: GoldenFarm-ICT-v1.0.197.apk** (Documents → GOOGLE DRIVE → SOFT + `app-releases/latest.apk`), 8.890.793 byte, SHA-256 `2aa5f742740d34fb782147468ecec981f7475e6aa768ac168f002cad7e69a103`, package `com.goldenfarm.ict`, targetSdk 36. Chữ ký trùng APK 1.0.195 (cert SHA-256 `61f2e4fe…900e0`) → **cài đè được, không mất dữ liệu**. APK 1.0.195 vẫn dùng được tạm, nhưng bản gửi chính thức là 1.0.197 (gồm native camera/quyền/service của 1.0.195 + web 1.0.197).
- Người dùng desktop đang mở tab cũ: bấm **Ctrl+F5** một lần nếu còn thấy lỗi cũ (service worker cũ có thể đã cache response lỗi).

## Vì sao sáng sớm ổn, sau đó lỗi (timeline theo log)
| Giờ (Asia/Ho_Chi_Minh, 18/12) | Sự kiện |
|---|---|
| ~01:02 | OTA 1.0.191: tối ưu go-live, tách frontend thành lazy chunk theo route (JS đầu 2.224.873 → 657.960 byte). |
| ~01:44–01:45 | OTA 1.0.192: nén ảnh Chat. Sau đó **không deploy frontend nữa tới 08:29** → tab đang mở và asset trên server khớp nhau, desktop ổn. |
| 08:29–08:30 | OTA 1.0.193 deploy + build lại frontend: hash chunk đổi, **chunk của bản cũ bị xoá khỏi container** trong khi tab desktop còn giữ index/chunk cũ. |
| **08:31** | Client-error đầu tiên: `GF-CA84ZV` (/salary-slip, thiếu `SalarySlip-BbW0hn-A.js`), `GF-04TVQB` (/orders, thiếu `Orders-KuiCWAZb.js`). |
| ~08:34 / 08:45 / 08:52 | OTA 1.0.194 → 1.0.195 → 1.0.196: mỗi lần deploy lại thay hash asset, tab cũ tiếp tục mất chunk. `GF-IZ7X3S` 08:47 (/bot-demo, thiếu `BotDemo-CeszDZbE.js`). Lỗi lan Chat, Documents, Todos, Attendance, Orders, Salary Slip, WA Records. |
| Sáng 18/12 | OTA 1.0.197 khôi phục desktop (chi tiết dưới). Backup trước sửa: `/home/goldenfarmict/backups/desktop-legacy-assets-20261218-094735`. |
| 10:04 | Build xong APK 1.0.197/code 33 trên server on-prem. |
| 10:05–10:15 | Verify live + kiểm chữ ký + đặt SOFT/latest + ghi log này. |

Thời gian ảnh hưởng: từ client-error đầu tiên 08:31 tới khi verify khôi phục ~10:05 ≈ **1,5 giờ** (tab mới mở sau 1.0.197 không còn lỗi; tab cũ cần Ctrl+F5 nếu service worker đã cache lỗi).

## Nguyên nhân gốc (2 lỗi chồng nhau)
1. **Lazy chunk + deploy xoá asset cũ:** từ 1.0.191 mỗi module là chunk hash riêng. Deploy bản mới xoá chunk hash cũ; tab desktop mở từ trước xin chunk cũ → 404 → module không vào được. Sáng sớm ổn vì không có deploy nào giữa 01:45–08:29. Thay đổi đầu tiên gây lỗi là **deploy 1.0.193 lúc 08:29** (không phải code module hỏng).
2. **Precompress thiếu file nhỏ:** `frontend/scripts/precompress.mjs` bỏ qua file <1.024 byte và chỉ ghi `.br/.gz` khi nhỏ hơn bản gốc, nhưng nginx vẫn gửi `Content-Encoding: br/gzip` theo `Accept-Encoding` → chunk nhỏ bị gửi JS thường kèm header nén → Chromium `ERR_CONTENT_DECODING_FAILED`.

## Cách khôi phục (OTA 1.0.197)
- Giữ asset cũ tương thích: `/home/goldenfarmict/frontend/legacy-assets/` (mount read-only vào container), nginx thử `/assets/<hash>` trước, fallback `/legacy-assets/<hash>`. Khôi phục chunk từ bundle 1.0.177–1.0.196 + alias cho hash trung gian đã mất (Attendance, BotDemo, Chat, Documents, MonitorPage, Todos). Tổng 961 file asset + bản `.br/.gz`.
- Sửa `precompress.mjs`: **mọi** JS/CSS đều có cả `.br` và `.gz`, kể cả file rất nhỏ.
- Chunk lỗi tự nạp lại một lần; service worker không cache response lỗi; index/sw no-cache.
- Quy tắc deploy từ nay (ghi ở server `frontend/docs/DESKTOP_LEGACY_ASSETS.md`): **trước mỗi lần deploy frontend, chép `dist/assets/*` đang chạy vào `frontend/legacy-assets/` (không ghi đè file trùng tên), chmod 644, không xoá thư mục này khi dọn đĩa.** Ưu tiên `docker compose build frontend` + `up -d --no-deps frontend` để không recreate backend ngoài ý muốn.
- Bundle 1.0.197: `app-releases/bundles/1.0.197.zip`, 1.326.230 byte, SHA-256 `52fd53d67de45fbeb23bfaabe842cecad0de9a2342464ea460ce68a31fd6d4b0`, force update.

## Test đã chạy
- Public: `/api/app/version` = bundle 1.0.197 / APK 1.0.197 code 33; 6 route desktop chính HTTP 200; `GET /api/app/apk` tải thật 206, đúng file APK.
- Chromium/CDP desktop 1440×900 (phiên admin giả chỉ để ép nạp lazy module): Documents, Trợ lý AI, Attendance, Orders, Tickets render, **0 lỗi network/console** sau fix encoding. Chat bị đá về login vì phiên giả bị từ chối → **chưa chứng minh Chat đã đăng nhập bằng test này**, cần verdict người dùng thật.
- Mọi JS/CSS hiện tại trong container đều có `.br` + `.gz`.
- APK: `aapt` package/versionCode 33/versionName 1.0.197/targetSdk 36; `apksigner` cert trùng 1.0.195; SOFT listing thấy `GoldenFarm-ICT-v1.0.197.apk` đúng 8.890.793 byte.

## Còn lại (chưa đóng)
- Verdict máy thật: desktop đã đăng nhập vào Chat/module sau Ctrl+F5; APK 1.0.197 camera chụp trong Chat, Bluetooth nghe gọi, máy ngủ có đổ chuông/full-screen không, gọi dài ổn định.
- **Regression đánh thức cuộc gọi:** anh báo trước đây máy ngủ vẫn thức, nay không — chưa điều tra so commit FCM/full-screen/pending-offer, ưu tiên sau desktop.
- Viewer ảnh Zalo-style (tap xem lớn/long-press menu) đã có ở 1.0.196, chờ verdict máy thật.
- OpenResty public vẫn ghi đè một phần cache header thành ~1 ngày thay vì immutable/no-cache của origin.
- Keystore release chính thức vẫn chưa có (APK debug-signed, cài đè cùng chữ ký).
