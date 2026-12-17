// Nhận diện nền tảng được phép dùng Chấm công GPS (chốt 2026-12-16):
// chỉ APK Android GoldenFarm (Capacitor native) và PWA iOS đã cài màn hình
// chính (standalone). Trình duyệt Android, Safari iOS chưa cài PWA và
// desktop web đều không hợp lệ.
//
// Lưu ý: đây là tín hiệu phía client. Backend kiểm tra header
// X-GF-Client-Platform để chặn web thường gọi API trực tiếp, nhưng header
// vẫn có thể bị giả mạo bởi người dùng kỹ thuật — không thay thế xác thực
// phiên/quyền và không phải bằng chứng thiết bị tuyệt đối.

export const GPS_PLATFORM_HEADER = 'X-GF-Client-Platform'
export const GPS_PLATFORM_APK_ANDROID = 'apk-android'
export const GPS_PLATFORM_IOS_PWA = 'ios-pwa'
export const GPS_PLATFORM_WEB = 'web'

function capacitorPlatform(win) {
  try {
    const cap = win?.Capacitor
    if (!cap) return ''
    const platform = typeof cap.getPlatform === 'function' ? cap.getPlatform() : ''
    const isNative = typeof cap.isNativePlatform === 'function'
      ? cap.isNativePlatform()
      : Boolean(win?.cordova || platform === 'android' || platform === 'ios')
    return isNative ? String(platform || '').toLowerCase() : ''
  } catch {
    return ''
  }
}

function isIosDevice(nav) {
  const ua = String(nav?.userAgent || '')
  if (/iPhone|iPad|iPod/i.test(ua)) return true
  // iPadOS mới báo UA như macOS; phân biệt bằng cảm ứng đa điểm.
  return nav?.platform === 'MacIntel' && Number(nav?.maxTouchPoints || 0) > 1
}

function isStandalone(win, nav) {
  if (nav?.standalone === true) return true
  try {
    return Boolean(
      win?.matchMedia?.('(display-mode: standalone)')?.matches ||
      win?.matchMedia?.('(display-mode: fullscreen)')?.matches
    )
  } catch {
    return false
  }
}

export function getGpsPlatform(win = typeof window !== 'undefined' ? window : undefined) {
  try {
    const nav = win?.navigator
    const ua = String(nav?.userAgent || '')
    const native = capacitorPlatform(win)

    if (native === 'android' || (native && /Android/i.test(ua))) {
      return { kind: GPS_PLATFORM_APK_ANDROID, allowed: true, label: 'APK Android GoldenFarm' }
    }
    if (isIosDevice(nav) && isStandalone(win, nav)) {
      return { kind: GPS_PLATFORM_IOS_PWA, allowed: true, label: 'PWA iOS GoldenFarm' }
    }
  } catch {
    // Nhận diện GPS không bao giờ được làm hỏng Dashboard/login.
  }
  return { kind: GPS_PLATFORM_WEB, allowed: false, label: 'Trình duyệt web' }
}

export function isGpsPlatformAllowed(win) {
  return getGpsPlatform(win).allowed
}
