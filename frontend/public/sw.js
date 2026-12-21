// Service worker GoldenFarm ICT (PWA) — bản an toàn cho app nội bộ:
// - API (/api/) luôn qua mạng, không cache.
// - Điều hướng (mở app/chuyển trang) ưu tiên mạng, rớt mạng mới dùng bản cache.
// - Chỉ cache-first với file tĩnh có hash trong tên (JS/CSS của Vite) và icon.
const CACHE = 'gf-shell-v5-callwake'
const SHELL = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/apple-touch-icon.png',
]

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())
  )
})

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      // Dọn asset hash cũ trong cache hiện tại: mỗi bản deploy sinh tên
      // hash mới, bản cũ không còn được index.html tham chiếu nữa.
      .then(() => caches.open(CACHE))
      .then(async (c) => {
        const keys = await c.keys()
        const hashed = keys.filter((r) => /\/assets\/[^/]+-[A-Za-z0-9_-]{8}\.(js|css)$/.test(new URL(r.url).pathname))
        // Giữ tối đa 40 asset hash gần nhất, xóa phần còn lại.
        await Promise.all(hashed.slice(0, Math.max(0, hashed.length - 40)).map((r) => c.delete(r)))
      })
      .then(() => self.clients.claim())
  )
})

// Nhận thông báo đẩy (Web Push) và hiện thông báo hệ thống
function callAck(d, stage) {
  if (!d.call_id || !d.ack_token) return Promise.resolve()
  return fetch('/api/chat/call-ack', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ call_id: d.call_id, ack_token: d.ack_token, stage, platform: 'ios-pwa' }),
  }).catch(() => {})
}

self.addEventListener('push', (e) => {
  let d = {}
  try { d = e.data ? e.data.json() : {} } catch { d = { body: e.data ? e.data.text() : '' } }
  if (d.type === 'device_probe' || d.silent) return // tín hiệu kiểm tra ngầm: không hiện thông báo
  if (d.type === 'call_cancel') {
    // Đã nghe/từ chối/kết thúc ở máy khác: đóng thông báo cuộc gọi này.
    e.waitUntil(self.registration.getNotifications({ tag: 'gf-call-' + d.call_id })
      .then((ns) => ns.forEach((n) => n.close())).catch(() => {}))
    return
  }
  const isCall = d.type === 'incoming_call'
  const title = d.title || 'GoldenFarm ICT'
  const options = {
    body: d.body || '',
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    data: { url: d.url || '/', call_id: d.call_id || '', ack_token: d.ack_token || '' },
    // Cuộc gọi: cùng tag + renotify để mỗi lượt nhắc 8/16/25/35s kêu/rung lại
    // trên iOS thay vì lặng lẽ thay thông báo cũ; giữ trên màn hình khóa.
    ...(isCall ? {
      tag: 'gf-call-' + d.call_id,
      renotify: true,
      requireInteraction: true,
      silent: false,
      vibrate: [600, 400, 600, 400, 600],
      timestamp: Date.now(),
    } : {}),
  }
  e.waitUntil(Promise.all([
    self.registration.showNotification(title, options),
    isCall ? callAck(d, 'shown') : Promise.resolve(),
  ]))
})

self.addEventListener('notificationclick', (e) => {
  e.notification.close()
  const nd = e.notification.data || {}
  const url = nd.url || '/'
  e.waitUntil(Promise.all([
    nd.call_id ? callAck(nd, 'clicked') : Promise.resolve(),
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        if ('focus' in c) {
          try { c.navigate(url) } catch { /* noop */ }
          return c.focus()
        }
      }
      return clients.openWindow(url)
    }),
  ]))
})

const HASHED = /-[A-Za-z0-9_-]{8,}\.(?:js|css)$/

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url)
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return
  if (url.pathname.startsWith('/api/')) return
  if (e.request.mode === 'navigate') {
    e.respondWith(fetch(e.request).catch(() => caches.match('/index.html')))
    return
  }
  if (url.pathname.startsWith('/icons/') || HASHED.test(url.pathname)) {
    e.respondWith(
      caches.match(e.request).then((hit) => hit || fetch(e.request).then((res) => {
        // Chỉ cache response thành công: cache cả 404 lúc đang deploy sẽ
        // làm chunk đó hỏng vĩnh viễn trên máy (GF-IZ7X3S).
        if (res.ok) {
          const copy = res.clone()
          caches.open(CACHE).then((c) => c.put(e.request, copy))
        }
        return res
      }))
    )
  }
})
