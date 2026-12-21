# Module âm thanh cuộc gọi GoldenFarmICT (chuẩn dùng chung)

Một module duy nhất cho mọi cuộc gọi WebRTC (thoại/video, Chat và tính năng
gọi sau này). Không tự chế định tuyến loa/mic ở nơi khác.

## Thành phần

| Lớp | File | Vai trò |
|---|---|---|
| JS dùng chung | `src/components/callMedia.js` | Xin quyền mic/camera, codec Opus, API route âm thanh |
| UI gọi | `src/components/ChatCallModal.jsx` | Nút Loa vòng route, nhãn theo đường thật |
| Native Android | `android/.../CallAudioPlugin.java` | MODE_IN_COMMUNICATION, Bluetooth SCO/BLE, loa ngoài, loa thoại |
| Quyền | `android/app/src/main/AndroidManifest.xml` | RECORD_AUDIO, CAMERA, MODIFY_AUDIO_SETTINGS, BLUETOOTH_CONNECT (Android 12+), BLUETOOTH/BLUETOOTH_ADMIN (≤ Android 11) |

## API JS

```js
import {
  setNativeCallAudio,          // (on, route) -> Promise<state|null>
  addNativeCallAudioListener,  // (cb) -> hàm gỡ listener
  nextCallAudioRoute,          // vòng route cho nút Loa
  callAudioRouteLabel,         // nhãn tiếng Việt của route
} from '../components/callMedia'

// Vào cuộc gọi: auto = tai nghe Bluetooth nếu đang kết nối, không thì loa ngoài
const state = await setNativeCallAudio(true, 'auto')
// state.route: đường THẬT đang dùng ('bluetooth'|'speaker'|'earpiece')
// state.bluetoothAvailable / state.bluetoothName

// Đổi tay: 'bluetooth' | 'speaker' | 'earpiece'
await setNativeCallAudio(true, 'speaker')

// Tai nghe cắm/rút giữa cuộc gọi: native bắn routeChanged,
// mất Bluetooth tự về loa ngoài.
const off = addNativeCallAudioListener(state => { /* cập nhật nhãn nút */ })

// Kết thúc cuộc gọi: trả MODE_NORMAL, tắt SCO
await setNativeCallAudio(false)
off()
```

Web/PWA không có plugin native: `setNativeCallAudio` trả `null`, trình duyệt
tự định tuyến (tai nghe Bluetooth do hệ điều hành xử lý).

## Quy tắc bắt buộc

1. Nút Loa chỉ đổi **nơi phát** (Bluetooth → Loa ngoài → Loa thoại → …),
   không bao giờ `muted` phần tử audio xa — tắt tiếng là nút Tắt mic.
2. Nhãn nút hiển thị đường **thật** native báo về, không hiển thị route yêu cầu.
3. Mặc định mỗi cuộc gọi là `auto`: đang đeo tai nghe thì nghe/nói qua tai
   nghe (cả mic), không đeo thì loa ngoài.
4. Bluetooth mất kết nối giữa cuộc gọi: tự về loa ngoài, không rớt cuộc gọi,
   không mất tiếng. Cắm lại tai nghe khi đang `auto`/`bluetooth`: tự chuyển qua.
5. Android 12+ xin quyền `BLUETOOTH_CONNECT` một lần mỗi cuộc gọi; chưa cấp
   thì vẫn gọi được qua loa ngoài.
6. Sửa native (plugin/manifest) **bắt buộc build APK mới** tăng versionCode;
   OTA chỉ đổi được JS/UI. Ghi version vào `src/version.js` +
   `android/app/build.gradle`, đặt APK vào Documents → GOOGLE DRIVE → SOFT
   và cập nhật `app-releases/latest.apk` + `latest.json` (chmod 644).

## Vì sao tai nghe Bluetooth từng không có tiếng (trước 1.0.172)

Plugin cũ ép `TYPE_BUILTIN_SPEAKER` + `setSpeakerphoneOn(true)`, không mở
Bluetooth SCO, và nút Loa tắt/mở bằng cách `muted` audio xa. WebView không tự
route WebRTC qua tai nghe: phải `MODE_IN_COMMUNICATION` +
`setCommunicationDevice` (Android 12+) / `startBluetoothSco` (Android cũ).

## Test tay trên máy thật

1. Cài APK mới cả hai máy, cấp quyền Bluetooth khi được hỏi.
2. Đeo/kết nối tai nghe Bluetooth → gọi thoại: nghe và nói qua tai nghe,
   nút hiện **Bluetooth**.
3. Bấm nút Loa vòng: Bluetooth → Loa ngoài → Loa thoại → Bluetooth, tiếng
   không mất ở bước nào.
4. Đang gọi tắt/ngắt tai nghe: tự về **Loa ngoài**, cuộc gọi không rớt.
5. Không tai nghe: mặc định Loa ngoài; gọi video tiếng rõ hai bên.

## Đánh thức cuộc gọi đến (máy ngủ/khoá/tắt app)

Chuẩn đường đánh thức, không tự chế nơi khác:

1. Server giữ pending offer + ICE **45 giây** (`backend/app/routers/chat.py`),
   luôn bắn push kể cả khi socket còn treo; nhắc lại push ở +12s/+25s nếu
   vẫn đổ chuông (Xiaomi ngủ sâu/Doze có thể nuốt lượt đầu).
2. FCM cuộc gọi là **data-only, priority HIGH, TTL 45s, collapse_key theo
   call_id** (`backend/app/core/push.py`, log `fcm incoming_call accepted`).
   Kèm notification payload thì Android chỉ để khay thông báo, máy ngủ
   không bật màn hình gọi — đó là lỗi trước 1.0.174.
3. Native `IncomingCallMessagingService` nhận data `incoming_call`, dựng
   thông báo category CALL kênh `gf_calls` + **fullScreenIntent** mở
   MainActivity (`showWhenLocked`/`turnScreenOn`) vào `/chat?incoming_call=1`;
   WS connect nhận lại pending offer, hiện Nghe/Từ chối. Push thường uỷ
   quyền lại cho Capacitor.
4. Quyền: `POST_NOTIFICATIONS` + `USE_FULL_SCREEN_INTENT`. Android 14+ có
   thể phải cấp tay "Hiển thị thông báo toàn màn hình" — mở Chat lần đầu
   app kiểm tra (`checkFullScreenIntent`) và mở đúng trang Cài đặt một lần.
5. Xiaomi: cần thêm Autostart bật + Pin → Không hạn chế cho GoldenFarm,
   nếu không máy có thể giết app/FCM khi vuốt tắt. Force-stop trong Cài đặt
   thì Android chặn mọi push tới khi mở app lại — không sửa bằng code được.
6. Giao lại pending offer tối đa mỗi 1 giây/user khi WS connect (frontend
   tự bỏ offer trùng call_id).
