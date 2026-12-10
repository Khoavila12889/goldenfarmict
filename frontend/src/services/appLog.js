/* Nhật ký chẩn đoán trong app (yêu cầu 2026-12-10): ghi sự kiện quan
   trọng + lỗi vào localStorage (vòng 300 dòng) để xem ở trang /app-log
   thay vì chụp màn hình mô tả. KHÔNG ghi mật khẩu/token vào log. */

const KEY = 'gf_app_log_v1'
const MAX = 300

export function appLog(level, tag, message, data) {
  try {
    const arr = JSON.parse(localStorage.getItem(KEY) || '[]')
    const entry = { t: new Date().toISOString(), level, tag, message }
    if (data !== undefined) {
      try { entry.data = JSON.parse(JSON.stringify(data)) } catch { entry.data = String(data) }
    }
    arr.push(entry)
    while (arr.length > MAX) arr.shift()
    localStorage.setItem(KEY, JSON.stringify(arr))
  } catch { /* localStorage đầy/chặn — bỏ qua */ }
  try {
    const fn = level === 'error' ? 'error' : 'log'
    console[fn](`[${tag}] ${message}`, data ?? '')
  } catch { /* noop */ }
}

export function readAppLog() {
  try { return JSON.parse(localStorage.getItem(KEY) || '[]') } catch { return [] }
}

export function clearAppLog() {
  try { localStorage.removeItem(KEY) } catch { /* noop */ }
}

export function appLogText() {
  return readAppLog()
    .map((e) => `${e.t} [${e.level}] [${e.tag}] ${e.message}${e.data !== undefined ? ' ' + JSON.stringify(e.data) : ''}`)
    .join('\n')
}

/* Đo vùng an toàn thật mà WebView trả về (px) — số này quyết định thanh
   menu có bị thanh trạng thái điện thoại đè hay không. */
export function probeInsets() {
  try {
    const el = document.createElement('div')
    el.style.cssText = 'position:fixed;top:0;left:0;width:0;visibility:hidden;' +
      'padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px);'
    document.body.appendChild(el)
    const cs = getComputedStyle(el)
    const r = {
      insetTop: cs.paddingTop,
      insetBottom: cs.paddingBottom,
      viewport: `${window.innerWidth}x${window.innerHeight}`,
      dpr: window.devicePixelRatio,
    }
    el.remove()
    return r
  } catch (e) {
    return { error: String(e) }
  }
}
