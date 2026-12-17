// Đăng ký nhận thông báo đẩy sau khi đăng nhập:
// - APK Android: FCM qua @capacitor/push-notifications (cần google-services.json
//   trong bản build Android; chưa có file đó thì đăng ký lỗi và được bỏ qua).
// - Web/PWA (kể cả iPhone đã thêm vào màn hình chính): Web Push qua service
//   worker + khoá VAPID của server.
// Mọi lỗi đều nuốt — tính năng đẩy không bao giờ được làm hỏng app.
import api, { isNativeApp } from './api'

let started = false

export function initPush() {
  if (started) return
  started = true
  try {
    if (isNativeApp()) initNativePush()
    else initWebPush()
  } catch { /* noop */ }
}

// ---------------------------------------------------------------------------
// APK Android — FCM
// ---------------------------------------------------------------------------

// Cờ bật đẩy native Android: chỉ bật khi bản build đã có google-services.json.
// Khi Firebase chưa cấu hình, plugin push chạm vào Firebase chưa khởi tạo lúc
// xin quyền/đăng ký có thể làm app bị văng (đã gặp trên 1.0.10: cấp quyền xong
// bị out). Giữ false cho tới khi nạp Firebase — Web Push không bị ảnh hưởng.
const FIREBASE_READY = true

async function initNativePush() {
  if (!FIREBASE_READY) return
  try {
    const { PushNotifications } = await import('@capacitor/push-notifications')
    const perm = await PushNotifications.requestPermissions()
    if (perm.receive !== 'granted') return
    // Kênh thông báo có âm thanh + ưu tiên cao (banner). Trên Android, âm
    // thanh do KÊNH quyết định, không do nội dung tin FCM — kênh mặc định
    // của plugin trên nhiều máy Xiaomi bị im lặng. Server gửi kèm
    // channel_id 'gf_alerts' để khớp kênh này. Kênh tạo 1 lần, thuộc tính
    // giữ nguyên về sau (muốn đổi phải tăng id kênh mới).
    try {
      await PushNotifications.createChannel({
        id: 'gf_alerts',
        name: 'Thông báo GoldenFarm',
        description: 'Thông báo công việc từ GoldenFarm',
        importance: 5,
        visibility: 1,
        sound: 'default',
        vibration: true,
        lights: true,
        lightColor: '#0a5b35',
      })
      // Kênh cuộc gọi riêng: chuông + rung, hiện trên màn hình khoá.
      // Native IncomingCallMessagingService cũng tự tạo kênh này khi nhận
      // FCM data-only, tạo ở đây để người dùng thấy/chỉnh trong Cài đặt.
      await PushNotifications.createChannel({
        id: 'gf_calls',
        name: 'Cuộc gọi GoldenFarm',
        description: 'Cuộc gọi thoại/video đến',
        importance: 5,
        visibility: 1,
        sound: 'default',
        vibration: true,
        lights: true,
        lightColor: '#0a5b35',
      })
    } catch { /* máy không hỗ trợ kênh — bỏ qua */ }
    await PushNotifications.addListener('registration', async (t) => {
      try { await api.post('/push/subscribe', { kind: 'fcm', token: t.value }) } catch { /* noop */ }
    })
    await PushNotifications.addListener('registrationError', () => {})
    await PushNotifications.addListener('pushNotificationActionPerformed', (action) => {
      const url = action?.notification?.data?.url
      if (url) window.location.assign(url)
    })
    // Cuộc gọi đến khi app đang mở nhưng chưa ở Chat: vào Chat để WS nhận
    // pending offer và hiện Nghe/Từ chối (app ngủ do native full-screen lo).
    await PushNotifications.addListener('pushNotificationReceived', (notification) => {
      const data = notification?.data || {}
      if (data.type === 'incoming_call' && !window.location.pathname.startsWith('/chat')) {
        window.location.assign(data.url || '/chat?incoming_call=1')
      }
    })
    await PushNotifications.register()
  } catch { /* chưa có google-services.json hoặc plugin lỗi -> bỏ qua */ }
}

// ---------------------------------------------------------------------------
// Web / PWA — Web Push
// ---------------------------------------------------------------------------

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4)
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/')
  const raw = window.atob(base64)
  const arr = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i)
  return arr
}

async function subscribeWeb() {
  try {
    const reg = await navigator.serviceWorker.ready
    const { data } = await api.get('/push/vapid-public-key')
    if (!data?.key) return
    let sub = await reg.pushManager.getSubscription()
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(data.key),
      })
    }
    await api.post('/push/subscribe', { kind: 'web', subscription: sub.toJSON() })
  } catch { /* noop */ }
}

function initWebPush() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return
  if (Notification.permission === 'granted') {
    subscribeWeb()
  } else if (Notification.permission === 'default') {
    // iOS yêu cầu xin quyền từ một thao tác chạm — chờ lần chạm đầu tiên.
    const once = async () => {
      window.removeEventListener('pointerdown', once)
      try {
        const p = await Notification.requestPermission()
        if (p === 'granted') subscribeWeb()
      } catch { /* noop */ }
    }
    window.addEventListener('pointerdown', once)
  }
}
