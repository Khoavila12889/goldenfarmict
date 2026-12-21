# GoldenFarmICT Android — Quyền, native bridge, service, OTA (chuẩn go-live)

Cập nhật: APK/OTA **1.0.195, versionCode 32** (18/12/2026).
Mục tiêu: khai báo quyền + native bridge **một lần đầy đủ** để các thay đổi
web/UI/logic sau này chỉ đi OTA, không bắt nhân viên cài lại APK.

## Nguyên tắc

- Thay đổi web (UI, module, logic JS) → **OTA bundle**, app tự nhận:
  kiểm tra khi mở app, quay lại tiền cảnh, mạng trở lại, mỗi **2 phút**;
  Capgo `periodCheckDelay: 120` giây; bản mới được **tải nền sẵn**, bấm
  "Cập nhật ngay" là áp dụng + nạp lại tức thì.
- Chỉ khi thêm native plugin/quyền mới mới cần APK mới. Bản 1.0.195 đã
  khai báo trước các quyền ngoại vi/service dự kiến để tránh việc đó.
- Quyền runtime chỉ xin **đúng lúc dùng**: camera khi chụp/gọi video,
  micro khi gọi/ghi âm, vị trí khi chấm công, Bluetooth khi vào cuộc gọi,
  thư viện khi chọn ảnh, thông báo khi mở Chat lần đầu. Không xin dồn lúc
  mở app.
- Không khai báo quyền thừa: không `MANAGE_EXTERNAL_STORAGE`, không
  `SYSTEM_ALERT_WINDOW`, không vị trí nền (`ACCESS_BACKGROUND_LOCATION`),
  không đọc SMS/danh bạ/ghi âm cuộc gọi hệ thống.

## Quyền đã khai báo (AndroidManifest)

| Nhóm | Quyền | Dùng cho |
|---|---|---|
| Mạng | INTERNET, ACCESS_NETWORK_STATE, ACCESS_WIFI_STATE | Chat, OTA, push, trạng thái kết nối |
| Vị trí | ACCESS_COARSE_LOCATION, ACCESS_FINE_LOCATION | Chấm công GPS (tiền cảnh) |
| Camera/Micro | CAMERA, RECORD_AUDIO, MODIFY_AUDIO_SETTINGS | Chụp ảnh, gọi thoại/video, tin thoại. Thiếu MODIFY_AUDIO_SETTINGS thì WebView bị từ chối mic ngay, không hiện hộp xin quyền |
| Thông báo | POST_NOTIFICATIONS, USE_FULL_SCREEN_INTENT, VIBRATE, WAKE_LOCK | Push chat, màn hình Nghe/Từ chối khi máy ngủ, rung/đánh thức |
| Pin | REQUEST_IGNORE_BATTERY_OPTIMIZATIONS | Xin miễn tối ưu pin (chỉ mở trang hệ thống khi user đồng ý) để Xiaomi không giết push/cuộc gọi |
| Foreground service | FOREGROUND_SERVICE, _MICROPHONE, _CAMERA, _PHONE_CALL | Giữ cuộc gọi sống khi app xuống nền/khoá máy (Android 14+ theo type) |
| Bluetooth | BLUETOOTH_CONNECT, BLUETOOTH_SCAN (neverForLocation), BLUETOOTH/BLUETOOTH_ADMIN (≤ Android 11) | Tai nghe cuộc gọi; BLE ngoại vi tương lai (máy in/cảm biến) không kéo quyền vị trí |
| Thư viện/file | READ_MEDIA_IMAGES/VIDEO/AUDIO, READ_MEDIA_VISUAL_USER_SELECTED, READ_EXTERNAL_STORAGE (≤32), WRITE_EXTERNAL_STORAGE (≤28) | Chọn ảnh/video/audio, tải file cũ |
| Dự kiến | USE_BIOMETRIC, NFC | Mở khoá sinh trắc học, thẻ NFC chấm công/kho — khai báo trước, chưa xin |

`uses-feature` đều `required=false`: camera, autofocus, microphone,
location.gps, bluetooth, bluetooth_le, wifi, nfc, fingerprint, telephony,
usb.host — máy thiếu phần cứng vẫn cài được.

`<queries>` IMAGE_CAPTURE / VIDEO_CAPTURE / GET_CONTENT / OPEN_DOCUMENT:
Android 11+ package visibility, thiếu là resolve app camera trả null,
mở camera lên văng ra.

## Native bridge (plugin tự viết, `android/app/src/main/java/com/goldenfarm/ict/`)

| Plugin | JS gọi | Việc |
|---|---|---|
| `ChatCamera` | `Capacitor.Plugins.ChatCamera.takePhoto()` | Chụp ảnh Chat bằng camera hệ thống: xin CAMERA đúng lúc, FileProvider + ClipData grant + grantUriPermission theo package camera (điều kiện camera MIUI ghi EXTRA_OUTPUT), nhận thumbnail nếu camera bỏ qua EXTRA_OUTPUT, nén native cạnh dài 1920 JPEG q82 đúng chiều EXIF, trả base64. Huỷ chụp trả `{cancelled:true}`, lỗi trả message tiếng Việt |
| `CallAudio` | `setCallAudio({on, route})`, `checkFullScreenIntent`, `openFullScreenIntentSettings` | Route mic/loa Bluetooth SCO/BLE → loa ngoài → loa thoại, keep-screen-on, start/stop CallForegroundService |
| `RecentPhotos` | `getRecentPhotos`, `getPhotoData` | Lưới ảnh gần đây trong Chat |
| `GfDevice` | `getPermissionStates()`, `openSettings({target})` | OTA đọc trạng thái mọi quyền + pin/full-screen; mở đúng trang Cài đặt: `app`, `notifications`, `battery`, `autostart` (MIUI/HyperOS), `fullScreen`, `location` |

Plugin Capacitor dùng: App (Back), Device, Geolocation, PushNotifications,
Capgo CapacitorUpdater (OTA).

## Service

- `IncomingCallMessagingService`: FCM data-only HIGH priority →
  thông báo category CALL + full-screen Nghe/Từ chối, TTL 45 giây.
- `CallForegroundService`: foreground service type
  `microphone|camera|phoneCall`, lúc start chỉ xin type theo quyền đã cấp
  (gọi thoại không xin type camera). Thông báo "Đang trong cuộc gọi",
  bấm vào về `/chat`. Start/stop theo `CallAudio.setCallAudio`.

## Việc máy thật vẫn cần (không code thay được)

- Xiaomi/HyperOS mỗi máy: Autostart bật, Pin → Không hạn chế, thông báo
  + hiển thị toàn màn hình cho GoldenFarm. Mở nhanh qua
  `GfDevice.openSettings({target:'autostart'|'battery'|'fullScreen'})`.
- Force-stop trong Cài đặt thì Android chặn push tới khi mở app lại.
- Keystore release chính thức vẫn cần trước phát hành rộng (APK hiện
  debug-signed, cài đè cùng chữ ký).

## Phát hành

- OTA: zip `dist/` → server `app-releases/bundles/<version>.zip` chmod 644,
  cập nhật `latest.json` (bundle_version/file/sha256/force_update).
- APK: `GoldenFarm-ICT-v<version>.apk` vào Documents → GOOGLE DRIVE →
  SOFT + `app-releases/latest.apk`, `latest.json` apk_version_code/name.
- Version nguồn duy nhất: `src/version.js` khớp `versionName` trong
  `android/app/build.gradle`; mỗi APK mới tăng `versionCode`.
