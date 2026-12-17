// Nút Back vật lý/cử chỉ của điện thoại Android (báo lỗi 17/12/2026:
// đang ở Trợ lý AI bấm Back máy không về Dashboard).
//
// Gốc lỗi: APK chưa có plugin @capacitor/app nên Android không chuyển
// sự kiện Back vào WebView — bấm Back là thoát/thu app bất kể đang ở
// module nào. APK mới (versionCode 25) đóng gói @capacitor/app; OTA này
// đăng ký listener qua window.Capacitor.Plugins.App (không import gói
// JS để bundle vẫn chạy trên APK cũ chưa có plugin native — khi đó
// hàm này tự bỏ qua, không lỗi).
//
// Thứ tự xử lý khi bấm Back:
//   1. Phát sự kiện huỷ được 'gf:hardware-back' — module đang mở lớp
//      riêng tự đóng lớp đó và preventDefault(): Chat đang trong phòng
//      về danh sách phòng; Tài liệu đang trong thư mục quay ra thư mục
//      cha từng cấp (SOFT -> GOOGLE DRIVE -> gốc Tài liệu).
//   2. Đóng modal/bottom-sheet/drawer đang mở (overlay trên cùng).
//   3. Đang ở module bất kỳ (gồm Trợ lý AI) -> về Dashboard.
//   4. Đang ở Dashboard (hoặc Login) -> thu nhỏ app (minimizeApp),
//      không thoát hẳn, đúng chuẩn Android.
export function closeTopOverlay() {
  if (typeof document === 'undefined') return false
  const overlays = document.querySelectorAll(
    '.modal-overlay, [class*="modal-overlay"], [class*="drawer-backdrop"], ' +
    '[class*="sheet-backdrop"], [class*="action-sheet-backdrop"], [class*="lightbox-backdrop"]'
  )
  for (let i = overlays.length - 1; i >= 0; i -= 1) {
    const el = overlays[i]
    const rect = el.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) continue
    const style = window.getComputedStyle(el)
    if (style.display === 'none' || style.visibility === 'hidden') continue
    el.click()
    return true
  }
  return false
}

export function registerNativeBackButton(getPathname, navigate) {
  const cap = typeof window !== 'undefined' ? window.Capacitor : null
  if (!cap?.isNativePlatform?.()) return () => {}
  const appPlugin = cap.Plugins?.App
  if (!appPlugin?.addListener) return () => {}

  let handle = null
  let removed = false
  const onBack = () => {
    const event = new CustomEvent('gf:hardware-back', { cancelable: true })
    if (!window.dispatchEvent(event)) return
    if (closeTopOverlay()) return
    const pathname = getPathname() || '/'
    if (pathname !== '/' && pathname !== '/login') {
      navigate('/', { replace: false })
      return
    }
    try {
      const result = appPlugin.minimizeApp?.()
      if (result && typeof result.catch === 'function') result.catch(() => {})
    } catch (_) { /* APK cũ không có minimizeApp: bỏ qua */ }
  }

  try {
    const result = appPlugin.addListener('backButton', onBack)
    if (result && typeof result.then === 'function') {
      result.then((h) => {
        if (removed) h?.remove?.()
        else handle = h
      }).catch(() => {})
    } else if (result) {
      handle = result
    }
  } catch (_) { /* plugin native chưa có trong APK cũ */ }

  return () => {
    removed = true
    try { handle?.remove?.() } catch (_) { /* noop */ }
  }
}
