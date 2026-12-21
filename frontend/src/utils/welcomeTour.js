// Tour Phiếu lương (anh chốt 21/12/2026):
// - Mobile: mỗi lần MỞ APP / đăng nhập hiện nhanh 1 màn hình chỉ
//   Phiếu lương, tự tắt sau 5 giây nếu user không bấm (Layout đặt
//   timer). Bấm Xem ngay vào Phiếu lương, Bỏ qua tắt ngay.
// - Không lặp khi chỉ chuyển tab trong cùng phiên mở app: cờ trong
//   bộ nhớ JS (shownThisOpen) — tải lại app/đăng nhập lại mới hiện.
// - Desktop: giữ logic cũ, xem 1 lần theo tài khoản.
// Popup cài app + popup bật thông báo chờ tour xong mới hiện
// (tour trước, popup sau) nên cả 3 nơi dùng chung logic ở đây.
export const WELCOME_TOUR_VERSION = 2
export const WELCOME_TOUR_AUTO_DISMISS_MS = 5000

const shownThisOpen = new Set()

function seenKey(userCode) {
  return userCode
    ? `has_seen_welcome_tour_v${WELCOME_TOUR_VERSION}_${userCode}`
    : `has_seen_welcome_tour_v${WELCOME_TOUR_VERSION}`
}

function isMobileClient() {
  try { return window.innerWidth <= 767 } catch { return false }
}

export function isWelcomeTourPending(userCode) {
  const code = userCode || ''
  if (isMobileClient()) return !shownThisOpen.has(code)
  try {
    return !localStorage.getItem(seenKey(code))
  } catch {
    return false
  }
}

export function markWelcomeTourSeen(userCode) {
  shownThisOpen.add(userCode || '')
  try {
    localStorage.setItem(seenKey(userCode), 'true')
    localStorage.setItem(seenKey(''), 'true')
    localStorage.setItem('has_seen_welcome_tour', 'true')
    if (userCode) localStorage.setItem(`has_seen_welcome_tour_${userCode}`, 'true')
  } catch { /* localStorage bị chặn: cờ bộ nhớ vẫn chặn lặp trong phiên */ }
}
