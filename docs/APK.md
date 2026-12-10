# GoldenFarm ICT — App Android (APK) & hướng cập nhật từ xa

> Cập nhật: 2026-12-10 · APK hiện tại: **1.0.15 (versionCode 16)** · Bundle OTA đích: **1.0.17** (cùng code với builtin 1.0.15, chỉ khác số hiển thị) · Package: `com.goldenfarm.ict`
>
> ✅ **OTA ĐÃ CHẠY (chốt 2026-12-10 16:34)**: máy anh áp dụng thành công bundle 1.0.17 qua nút Cập nhật thủ công ("Bản đang chạy: 1.0.17 (OTA)", bundle trạng thái success, server báo đã mới nhất) — checksum bật lại bình thường. **Nguyên nhân gốc của cả buổi chiều**: các file trong `app-releases/` bị quyền **640 (root)** nên tiến trình backend **không đọc được thân file** — endpoint trả header 200 + Content-Length đúng nhưng **đóng kết nối ngay, body rỗng** (log có "Exception in ASGI application"; curl báo exit 18). App/plugin nhận toàn bản tin rỗng nên tải lại vô hạn và báo "Failed to download". **QUY TẮC PHÁT HÀNH: sau khi đặt file vào `app-releases/` (bundles, latest.apk, latest.json) PHẢI `chmod 644`** — kiểm chứng bằng curl tải đủ byte + khớp sha256 trước khi báo người dùng. Bài học API kèm theo: plugin @capgo/capacitor-updater **8.54.2 KHÔNG có `getCurrentBundle()`** — hàm đúng là **`current()`** (`notifyAppReady()` thì đúng tên).
>
> Sửa kèm trong 1.0.15: **Tài liệu — tải file trong app**: WebView bỏ qua blob + `<a download>` (bấm không phản ứng) → trên app native, mở URL tải bằng trình duyệt hệ thống (`window.open(url, '_system')`); web giữ nguyên blob. **Ngày giờ trong Tài liệu**: `utils/date.js formatDate` tách chuỗi theo kiểu SQL nên làm nát chuỗi ISO của Google Drive ("2026-12-10T07:51:56Z" → ký tự lẫn lộn) → gặp chuỗi có 'T' thì parse bằng Date và hiện giờ địa phương.
>
> Kênh âm thanh `gf_alerts`: code tạo kênh đã nằm trong builtin từ APK 1.0.14 (push.js) và server gửi kèm channel_id từ bản vá 1.0.15 — không phụ thuộc OTA bundle nữa.

## Chiến lược cập nhật (hướng phát triển)

- **Tầng web** — CSS, giao diện, trang/module hiển thị, logic JS: phát hành
  bằng **OTA bundle** (mục "Tự cập nhật từ xa" bên dưới). Nhân viên KHÔNG
  phải cài lại APK; app tự tải nền và áp dụng ở lần mở sau. Số bundle được
  phép chạy trước số APK (vd APK 1.0.13 chạy bundle 1.0.14) — số Version ở
  chân trang login luôn là số bundle đang chạy, lấy đó làm mốc hỗ trợ.
- **Tầng native** — plugin Capacitor mới, quyền Android mới, icon,
  AndroidManifest, cấu hình Firebase: phải ra **APK mới** (tăng versionCode),
  phát qua SOFT + banner cập nhật trong app.
- **An toàn**: bundle mới lỗi → Capgo tự rollback về bundle trước khi app
  không gọi notifyAppReady kịp; khi cần, phát lại zip của bundle tốt gần
  nhất và sửa latest.json là toàn bộ máy quay lui.
- **Theo dõi**: trang Điện thoại nhân viên (admin) cho biết mỗi máy đang ở
  app_version nào; log server thấy lượt tải bundle và lượt POST
  /api/app/update của từng đợt phát hành.
- **Việc nên làm tiếp**: thêm nút "Kiểm tra cập nhật" thủ công trong app
  (gọi API check/download/apply của Capgo) để nhân viên chủ động cập nhật
  ngay, thay vì chờ chu trình nền — hữu ích trên máy Xiaomi/MIUI hay giữ
  tiến trình khiến bundle áp dụng chậm.

## 1. Hiện trạng

- App là vỏ **Capacitor 8** bọc webapp (frontend React) — toàn bộ module nghiệp vụ
  (Dashboard, Todo, NCUD, Booking, Documents…) chạy bằng code web bên trong.
- Máy chủ: app native **luôn dùng `https://noibo.canhdongvang.vn`** (hằng số
  `NATIVE_DEFAULT_ORIGIN` trong `frontend/src/services/api.js`). Không còn ô nhập
  IP/domain và nút Đổi máy chủ — cài vào là đăng nhập bằng mã NV + mật khẩu.
  (Quy định 2026-12-10 vì 500+ user.)
- Version: `versionName`/`versionCode` trong `frontend/android/app/build.gradle`
  phải khớp `APP_VERSION` trong `frontend/src/version.js` (hiện ở cuối màn hình
  Đăng nhập và đầu trang Nhật ký).
- Nhật ký chẩn đoán trong app: đã GỠ ở bản 1.0.5 theo yêu cầu (không cần trên
  APK). Số phiên bản vẫn hiện ở cuối màn hình Đăng nhập (`src/version.js`).
- Đăng nhập bền (có từ bản build 1.0.6, phát hành gộp vào 1.0.7): tick "Ghi
  nhớ" (mặc định bật) -> phiên được lưu thêm vào localStorage (`gf_session`);
  mở lại app, `services/api.js` khôi phục phiên vào sessionStorage nên
  **không phải đăng nhập lại**. Mã NV được nhớ sẵn (`gf_last_user`). Đăng
  xuất sẽ xóa `gf_session`. (Trước đó ô "Ghi nhớ" chỉ là hình thức, phiên
  nằm ở sessionStorage nên tắt app là mất.)
- **1.0.13 (vá 401 push/devices)**: bản 1.0.12 gọi các endpoint push/devices
  bằng axios trần, không gắn header X-User-* → server trả 401 (log thật từ
  máy anh: subscribe/report/devices đều 401, trong khi token đúc tay vẫn
  200). Đã thêm request interceptor vào `services/api.js`: tự điền header
  phiên còn thiếu cho mọi request, không đè header tường minh. Bài học:
  test endpoint bằng token đúc tay là chưa đủ — phải test qua đúng đường
  gọi của frontend.
- **1.0.12 (bật đẩy Android/FCM)**: project Firebase `goldenfarmict` (Spark,
  tạo 2026-12-10). `google-services.json` đặt ở `frontend/android/app/`
  (build.gradle tự áp plugin khi có file); service account JSON nạp vào
  `push_meta` key `fcm_service_account` trên server (không vào git);
  `FIREBASE_READY=true` trong `services/push.js`. LƯU Ý BẢO MẬT: file khóa
  service account đã đi qua chat một lần — nên thu hồi khóa đó trong
  Firebase Console (Service accounts → quản lý khóa → xoá) và cấp khóa mới
  qua File Browser khi có dịp.
- **1.0.11 (vá lỗi out sau khi cấp quyền)**: trên 1.0.10, app xin quyền thông
  báo rồi gọi đăng ký FCM trong khi Firebase chưa cấu hình (chưa có
  google-services.json) — máy anh báo "cấp quyền xong bị out". Từ 1.0.11,
  nhánh push native bị khóa bằng cờ `FIREBASE_READY=false` trong
  `services/push.js` (không xin quyền, không đăng ký) cho tới khi nạp
  Firebase; khi đó lật cờ trong cùng bản build chứa google-services.json.
  Bản này cũng đóng gói sẵn các sửa web của bundle 1.0.11 (bỏ dòng tải
  Dashboard, timeout 25s, footer/login/logo mobile).
- **Tự cập nhật từ xa (1.0.10)**: 2 lớp, đều self-hosted trên server công ty.
  (1) **OTA bundle web** — plugin `@capgo/capacitor-updater`, `autoUpdate`,
  `updateUrl = https://noibo.canhdongvang.vn/api/app/update`; backend
  `app/routers/app_update.py` đọc thư mục phát hành `/app-releases/`
  (bind-mount `./app-releases:/app-releases:ro`): nếu `version_name` của máy
  khác `bundle_version` trong `latest.json` thì trả link bundle zip + sha256,
  app tải ngầm và áp dụng ở lần mở sau (`notifyAppReady` gọi ở `main.jsx`).
  (2) **APK native** — `GET /api/app/version` + `GET /api/app/apk`; app kiểm
  tra 1 lần/6 giờ (`services/appUpdate.js`), có bản native mới thì Layout
  hiện banner "Cập nhật" mở tải APK bằng trình duyệt máy.
  **Quy trình phát hành từ nay**: sửa web → build → zip nội dung `dist`
  thành `<version>.zip` để vào `app-releases/bundles/` + cập nhật
  `latest.json` (bundle_version, bundle_file, bundle_sha256) → máy tự nhận,
  KHÔNG cần build APK. Chỉ khi thêm/đổi plugin native mới build APK mới,
  đồng thời chép APK vào `app-releases/latest.apk` và tăng
  `apk_version_code` trong `latest.json`.
- **Báo thiết bị (1.0.10)**: app tự gửi hãng/model/tên máy/bản OS/bản app về
  server sau đăng nhập (tối đa 1 lần/12 giờ; `src/services/deviceReport.js`
  dùng `@capacitor/device`). Backend `app/routers/devices.py`, bảng
  `user_devices`; trang admin **Điện thoại nhân viên** (`/devices`, chỉ
  admin) xem danh sách máy + nhân viên + lần cuối online để IT bảo trì.
  Lưu ý: Android không cho app đọc "tên máy" do người dùng đặt — lấy
  hãng + model + mã máy thay thế; iOS có tên máy thật.
- **Thông báo đẩy (1.0.9)**: backend `app/core/push.py` + `app/routers/push.py`
  (bảng `push_subscriptions`, `push_meta`); Web Push tự cài bằng
  `cryptography` (RFC 8291/8292, khoá VAPID lưu DB) — PWA iOS/Android nhận
  được ngay. Frontend: `src/services/push.js` (Layout gọi `initPush()`),
  sw.js có handler `push`/`notificationclick`. Điểm bắn hiện tại: nhắc việc
  @mention trong Todo (`mention_parser` gọi `notify_user`). **FCM cho APK
  Android còn chờ**: cần `google-services.json` (từ Firebase project của
  công ty) đặt vào `android/app/` — build.gradle đã có sẵn đoạn apply plugin
  có điều kiện — và service-account JSON nạp vào `push_meta` key
  `fcm_service_account`; code gửi FCM đã xong, thiếu hai file này thì tự
  bỏ qua.
- **Fix link chia sẻ (1.0.8)**: link/QR chia sẻ Tài liệu (và link chia sẻ
  NCUD) trước đây dựng từ `window.location.origin` — trong APK origin là
  `https://localhost` nên quét QR không mở/tải được. Nay dựng từ
  `getServerOrigin()` (domain chính thức), web tự rơi về origin hiện tại.
- **PWA cho iPhone/iOS (1.0.7)**: web tại `noibo.canhdongvang.vn` cài được
  như app — Safari > Chia sẻ > "Thêm vào màn hình chính". Gồm
  `public/manifest.webmanifest`, icon trong `public/icons/` (gồm
  apple-touch-icon 180), thẻ meta Apple trong `index.html`, service worker
  `public/sw.js` (chỉ cache file tĩnh có hash + icon; `/api/` luôn qua mạng;
  chỉ đăng ký trên web, APK bỏ qua). Không cần App Store/Mac.
- Thanh menu đã chừa vùng an toàn (safe-area) trong `Layout.jsx` — không bị
  thanh trạng thái điện thoại đè. Trên mobile (≤768px) topbar **luôn hiện**:
  chế độ tự ẩn topbar của desktop bị vô hiệu hóa để nút menu không đè lên
  tiêu đề trang.
- Icon app: **nguyên logo Golden Farm đầy đủ** (cối xay gió + chữ) trên nền
  trắng, bản tròn + adaptive trong `android/app/src/main/res/mipmap-*`;
  màu nền adaptive `#FFFFFF` ở `values/ic_launcher_background.xml`.
  (Bản 1.0.4 dùng riêng cối xay gió — đã thay theo yêu cầu.)
- Chữ ký: hiện ký bằng **debug key** trên máy build. App nội bộ không lên store
  nên không bắt buộc release keystore — điều bắt buộc là **một key duy nhất, cố
  định và được sao lưu**: đổi/mất key là mọi máy phải gỡ app cài lại, mất khả
  năng cập nhật đè. Nếu đổi sang keystore chính thức thì đổi MỘT lần trước khi
  phát hành diện rộng.

## 2. Cách build APK (máy build = server nội bộ)

1. Sửa code web trong `frontend/src` như bình thường.
2. Tăng `versionCode` (+1) và `versionName` trong `app/build.gradle` + `APP_VERSION`.
3. `cd frontend && npm run build && npx cap sync android`
4. Trên server (đã cài sẵn JDK 21 tại `/usr/lib/jvm/java-21-openjdk`,
   Android SDK tại `/opt/android-sdk`, project tại `/home/goldenfarmict/build-apk`):
   `./gradlew assembleDebug` (sau này: `assembleRelease` khi có keystore).
5. Kiểm tra `aapt2 dump badging` (đúng version) → tải lên Documents → GOOGLE DRIVE → SOFT
   với tên `GoldenFarm-ICT-v<version>.apk`, xóa file bản cũ cùng dòng.

## 3. Vấn đề: cập nhật cho 500+ máy

Hiện tại mỗi lần sửa lỗi/ thêm module phải gửi lại file APK và từng người tự cài
đè. Ba hướng, theo thứ tự nên làm:

### Giai đoạn 1 — App tự báo có bản mới (làm ngay, ít công)
- Server thêm endpoint `GET /api/app/version` trả về
  `{ versionCode, versionName, apkUrl, notes, force }`.
- App khi mở máy gọi endpoint này, so `versionCode` của mình: nếu thấp hơn thì
  hiện banner "Có bản mới x.y — Cập nhật" (bắt buộc nếu `force: true`), bấm vào
  tải APK từ SOFT/Drive và cài đè (Android luôn bắt người dùng chạm xác nhận cài,
  không cài thầm lặng được với app ngoài Play Store).
- Lợi: rẻ, dùng hạ tầng sẵn có. Hạn chế: vẫn phải chạm cài từng máy.

### Giai đoạn 2 — OTA cho phần web (khuyên làm, hiệu quả nhất)
- 99% thay đổi (module mới, sửa lỗi giao diện/logic) nằm ở **code web**, không
  cần APK mới. Dùng **Capgo `@capgo/capacitor-updater`** (self-host trên server
  của công ty hoặc Capgo cloud): app tự tải bundle web mới ở lần mở sau, có
  kênh (stable/beta), rollback khi lỗi, và vẫn chạy bundle đóng gói sẵn khi mất mạng.
- Sau giai đoạn này, APK chỉ phải build lại khi đổi native: thêm plugin,
  quyền (permission), SDK, icon — rất hiếm.
- Việc cần làm: cài plugin vào shell, dựng endpoint cập nhật self-host, quy
  trình CI: mỗi lần deploy web xong thì publish bundle lên kênh stable.

### Ngoài phạm vi (đã chốt 2026-12-10)
App nội bộ, **không lên Play Store / Managed Play / MDM**. Tiêu chí duy nhất:
nhanh, ổn định, tối ưu cho người dùng. Mọi cơ chế cập nhật đều self-host trên
hạ tầng của công ty (server nội bộ / SOFT).

## 4. Khuyến nghị

Làm Giai đoạn 1 trong đợt tới (kèm bản 1.0.4), rồi Giai đoạn 2 để các lần cập
nhật module sau đó về đích tự động, người dùng gần như không phải thao tác.
Sao lưu key ký hiện tại (và mật khẩu của nó) ở nơi an toàn ngay từ bây giờ —
đó là điều kiện để mọi bản cập nhật sau cài đè được.
