// Đăng ký nhận thông báo đẩy sau khi đăng nhập:
// - APK Android: FCM qua @capacitor/push-notifications (cần google-services.json
//   trong bản build Android; chưa có file đó thì đăng ký lỗi và được bỏ qua).
// - Web/PWA (kể cả iPhone đã thêm vào màn hình chính): Web Push qua service
//   worker + khoá VAPID của server.
// Logic 19/12/2026: initPush KHÔNG tự xin quyền trong APK/PWA nữa (xin âm
// thầm lúc chạm đầu tiên khiến nhân viên như NV 10059 không đăng ký được mà
// không biết) — PushPermissionPrompt hiện hướng dẫn rõ, bấm nút mới xin
// quyền + đăng ký. Đã cấp quyền thì initPush đăng ký lại lặng lẽ mỗi lần mở.
// Mọi lỗi đều nuốt ở initPush — tính năng đẩy không bao giờ làm hỏng app.
import api, { isNativeApp } from './api'

let started = false
let nativeReady = null // Promise<boolean> đã gắn listener native

export function isStandalonePwa() {
  try {
    return window.navigator?.standalone === true ||
      window.matchMedia?.('(display-mode: standalone)')?.matches ||
      window.matchMedia?.('(display-mode: fullscreen)')?.matches
  } catch { return false }
}

export function initPush() {
  if (started) return
  started = true
  try {
    if (isNativeApp()) {
      // Chỉ đăng ký khi ĐÃ cấp quyền; chưa cấp thì popup hướng dẫn lo.
      void (async () => {
        const st = await getPushState()
        if (st.permission === 'granted') await registerNative()
      })()
    } else {
      initWebPush()
    }
  } catch { /* noop */ }
}

// Trạng thái push của máy hiện tại cho popup hướng dẫn:
// { platform: 'native'|'web', permission: 'granted'|'denied'|'prompt'|'unsupported',
//   subscribed: boolean }
export async function getPushState() {
  try {
    if (isNativeApp()) {
      const { PushNotifications } = await import('@capacitor/push-notifications')
      const perm = await PushNotifications.checkPermissions()
      const permission = perm.receive === 'granted' ? 'granted'
        : perm.receive === 'denied' ? 'denied' : 'prompt'
      let subscribed = false
      try { subscribed = localStorage.getItem('gf_push_registered') === 'fcm' } catch { /* noop */ }
      return { platform: 'native', permission, subscribed: permission === 'granted' && subscribed }
    }
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
      return { platform: 'web', permission: 'unsupported', subscribed: false }
    }
    const permission = Notification.permission === 'granted' ? 'granted'
      : Notification.permission === 'denied' ? 'denied' : 'prompt'
    let subscribed = false
    if (permission === 'granted') {
      try {
        const reg = await navigator.serviceWorker.ready
        subscribed = !!(await reg.pushManager.getSubscription())
      } catch { /* noop */ }
    }
    return { platform: 'web', permission, subscribed }
  } catch {
    return { platform: isNativeApp() ? 'native' : 'web', permission: 'unsupported', subscribed: false }
  }
}

// Bấm nút "Bật thông báo": xin quyền (từ thao tác chạm của user) + đăng ký
// push ngay. Trả trạng thái mới; lỗi ném ra để popup hiện tiếng Việt rõ.
export async function enablePush() {
  if (isNativeApp()) {
    const { PushNotifications } = await import('@capacitor/push-notifications')
    const perm = await PushNotifications.requestPermissions()
    if (perm.receive !== 'granted') {
      return { platform: 'native', permission: 'denied', subscribed: false }
    }
    const ok = await registerNative(true)
    if (!ok) throw new Error('Máy chưa đăng ký được với máy chủ thông báo. Kiểm tra mạng rồi thử lại.')
    return { platform: 'native', permission: 'granted', subscribed: true }
  }
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    return { platform: 'web', permission: 'unsupported', subscribed: false }
  }
  const p = await Notification.requestPermission()
  if (p !== 'granted') {
    return { platform: 'web', permission: p === 'denied' ? 'denied' : 'prompt', subscribed: false }
  }
  const ok = await subscribeWeb()
  if (!ok) throw new Error('Chưa đăng ký được thông báo với máy chủ. Kiểm tra mạng rồi thử lại.')
  return { platform: 'web', permission: 'granted', subscribed: true }
}

// Mở trang Cài đặt thông báo của hệ thống (APK Android qua cầu GfDevice có
// sẵn trong bản 1.0.195+). Web/PWA không mở được -> trả false, popup hiện
// hướng dẫn từng bước.
export async function openPushSettings() {
  try {
    const plugin = window.Capacitor?.Plugins?.GfDevice
    if (isNativeApp() && plugin?.openSettings) {
      await plugin.openSettings({ target: 'notifications' })
      return true
    }
  } catch { /* rơi xuống hướng dẫn chữ */ }
  return false
}

// ---------------------------------------------------------------------------
// APK Android — FCM
// ---------------------------------------------------------------------------

// Cờ bật đẩy native Android: chỉ bật khi bản build đã có google-services.json.
// Khi Firebase chưa cấu hình, plugin push chạm vào Firebase chưa khởi tạo lúc
// xin quyền/đăng ký có thể làm app bị văng (đã gặp trên 1.0.10: cấp quyền xong
// bị out). Giữ false cho tới khi nạp Firebase — Web Push không bị ảnh hưởng.
const FIREBASE_READY = true

// Gắn listener + kênh + register(). waitToken=true: chờ sự kiện registration
// và POST token lên server xong mới trả true (tối đa 12 giây).
function registerNative(waitToken = false) {
  if (!FIREBASE_READY) return Promise.resolve(false)
  if (!nativeReady) {
    nativeReady = (async () => {
      const { PushNotifications } = await import('@capacitor/push-notifications')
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
        // Kênh cuộc gọi gf_calls_v3 do native tạo: im lặng hoàn toàn,
        // chuông riêng GoldenFarm do native phát (một nguồn duy nhất).
        // Không tạo kênh gf_calls sound mặc định ở đây nữa.
      } catch { /* máy không hỗ trợ kênh — bỏ qua */ }
      await PushNotifications.addListener('registration', async (t) => {
        try {
          await api.post('/push/subscribe', { kind: 'fcm', token: t.value })
          try { localStorage.setItem('gf_push_registered', 'fcm') } catch { /* noop */ }
          window.dispatchEvent(new CustomEvent('gf-push-registered'))
        } catch { /* noop */ }
      })
      await PushNotifications.addListener('registrationError', () => {})
      await PushNotifications.addListener('pushNotificationActionPerformed', (action) => {
        const url = action?.notification?.data?.url
        if (!url) return
        // Điều hướng SPA, không reload trang (reload = lag + chớp giao diện).
        if (window.__gfNavigate) window.__gfNavigate(url)
        else window.location.assign(url)
      })
      // Cuộc gọi đến khi app đang mở nhưng chưa ở Chat: vào Chat để WS nhận
      // pending offer và hiện Nghe/Từ chối (app ngủ do native full-screen lo).
      let lastIncomingCallId = ''
      await PushNotifications.addListener('pushNotificationReceived', (notification) => {
        const data = notification?.data || {}
        if (data.type !== 'incoming_call') return
        if (data.call_id && data.call_id === lastIncomingCallId) return
        lastIncomingCallId = data.call_id || lastIncomingCallId
        if (!window.location.pathname.startsWith('/chat')) {
          const url = data.url || '/chat?incoming_call=1'
          if (window.__gfNavigate) window.__gfNavigate(url)
          else window.location.assign(url)
        }
      })
      await PushNotifications.register()
      return true
    })().catch(() => { nativeReady = null; return false })
  }
  if (!waitToken) return nativeReady
  return (async () => {
    const startedOk = await nativeReady
    if (!startedOk) return false
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        cleanup()
        let done = false
        try { done = localStorage.getItem('gf_push_registered') === 'fcm' } catch { /* noop */ }
        resolve(done)
      }, 12000)
      const onReg = () => { cleanup(); resolve(true) }
      const cleanup = () => {
        clearTimeout(timer)
        window.removeEventListener('gf-push-registered', onReg)
      }
      window.addEventListener('gf-push-registered', onReg)
    })
  })()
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
    if (!data?.key) return false
    let sub = await reg.pushManager.getSubscription()
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(data.key),
      })
    }
    await api.post('/push/subscribe', { kind: 'web', subscription: sub.toJSON() })
    try { localStorage.setItem('gf_push_registered', 'web') } catch { /* noop */ }
    return true
  } catch { return false }
}

function initWebPush() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return
  if (Notification.permission === 'granted') {
    void subscribeWeb()
  } else if (Notification.permission === 'default' && !isStandalonePwa()) {
    // Trình duyệt thường (desktop/Android web): chờ lần chạm đầu tiên như cũ.
    // PWA đã cài: PushPermissionPrompt hiện hướng dẫn, bấm nút mới xin quyền.
    const once = async () => {
      window.removeEventListener('pointerdown', once)
      try {
        const p = await Notification.requestPermission()
        if (p === 'granted') void subscribeWeb()
      } catch { /* noop */ }
    }
    window.addEventListener('pointerdown', once)
  }
}
