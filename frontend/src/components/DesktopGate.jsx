import React, { useEffect, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { Cog } from 'lucide-react'
import { apiUrl, getDesktopGate } from '../services/api'
import { APP_VERSION } from '../version'
import logo from '../assets/logo.webp'

// Tạm tắt giao diện Desktop PC (admin bật trong Cài đặt trên điện thoại
// khi triển khai cài APK): desktop web hiện màn hình chờ kiểu Error 503 +
// link tải APK. Điện thoại, APK native và PWA di động dùng bình thường
// để admin tắt lại. Box Error 503 không hiện lối đăng nhập quản trị;
// admin tự vào đường ẩn /admin để mở màn hình login, đăng nhập admin
// hoặc user trong whitelist Phân quyền → Vào Desktop PC (server xác
// thực admin_bypass) thì dùng desktop bình thường, user thường khác
// vẫn thấy Error 503. API không bị chặn. Lỗi mạng/API thì mở
// (fail-open) để không khóa oan toàn công ty khi server chập.
export function isDesktopPc() {
  try {
    if (window.Capacitor?.isNativePlatform?.()) return false
    const ua = String(navigator.userAgent || '')
    if (/Android|iPhone|iPad|iPod|Mobile/i.test(ua)) return false
    // iPad Safari báo UA Macintosh nhưng có cảm ứng đa điểm.
    if (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1) return false
    return true
  } catch {
    return false
  }
}


// Icon CH Play (Google Play) vẽ SVG inline: tam giác 4 màu nhận diện.
function GooglePlayIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <polygon fill="#00d2ff" points="4,2.5 12.5,12 4,21.5"/>
      <polygon fill="#00f076" points="4,2.5 19.5,9 12.5,12"/>
      <polygon fill="#ff3a44" points="4,21.5 12.5,12 19.5,15"/>
      <polygon fill="#ffe900" points="12.5,12 19.5,9 21.5,12 19.5,15"/>
    </svg>
  )
}

// Icon Safari vẽ SVG inline: vòng tròn xanh + kim la bàn đỏ/trắng.
function SafariIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <circle cx="12" cy="12" r="10" fill="#1b9bf0"/>
      <circle cx="12" cy="12" r="8.6" fill="#ffffff"/>
      <path fill="#ff3b30" d="m15.9 8.1-2.1 5.7-5.7 2.1 2.1-5.7z"/>
      <path fill="#c7d3de" d="m8.1 15.9 5.7-2.1-2.1 5.7z" transform="rotate(180 12 12)"/>
      <circle cx="12" cy="12" r="1" fill="#ffffff"/>
    </svg>
  )
}

const CACHE_KEY = 'gf_desktop_gate_enabled'
export const ADMIN_LOGIN_FLOW_KEY = 'gf_admin_login_flow'

function cachedEnabled() {
  try {
    return sessionStorage.getItem(CACHE_KEY) === '1'
  } catch {
    return false
  }
}

export default function DesktopGate({ children }) {
  const location = useLocation()
  const desktop = isDesktopPc()
  const [gate, setGate] = useState(() => (desktop && cachedEnabled() ? { enabled: true } : null))
  const [checked, setChecked] = useState(!desktop)
  const [checking, setChecking] = useState(false)
  // Token của lần kiểm tra gate gần nhất. Vừa đăng nhập admin xong token
  // đổi nhưng effect chưa kịp chạy: checking vẫn false trong một nhịp
  // render, nếu chỉ dựa vào checking sẽ nháy Error 503 trước khi server
  // xác thực admin_bypass (PC báo lỗi 18/12/2026).
  const [checkedForToken, setCheckedForToken] = useState(null)

  useEffect(() => {
    if (!desktop) return undefined
    let alive = true
    const check = async () => {
      let tokenAtCheck = ''
      try { tokenAtCheck = sessionStorage.getItem('token') || '' } catch { tokenAtCheck = '' }
      setChecking(true)
      try {
        const res = await getDesktopGate()
        if (!alive) return
        const data = res.data?.data || {}
        setGate(data)
        try {
          sessionStorage.setItem(CACHE_KEY, data.enabled ? '1' : '0')
        } catch { /* noop */ }
        // Tab PC mở từ bản cũ (chưa có logic admin bypass//admin) sẽ kẹt
        // Error 503 dù server đã sửa. Gate đang bật mà bundle server khác
        // bản tab đang chạy thì tự nạp lại đúng một lần cho mỗi version để
        // lấy index/chunk mới; chốt sessionStorage chống vòng reload khi
        // cache phía trước còn trả bản cũ.
        if (data.enabled && data.bundle_version && data.bundle_version !== APP_VERSION) {
          let shouldReload = false
          try {
            const key = 'gf_desktop_gate_reload_version'
            if (sessionStorage.getItem(key) !== data.bundle_version) {
              sessionStorage.setItem(key, data.bundle_version)
              shouldReload = true
            }
          } catch { shouldReload = true }
          if (shouldReload) window.location.reload()
        }
      } catch {
        // Fail-open: không đọc được trạng thái thì cho dùng bình thường.
        if (alive) setGate(prev => (prev?.enabled ? prev : { enabled: false }))
      } finally {
        if (alive) {
          setChecked(true)
          setChecking(false)
          setCheckedForToken(tokenAtCheck)
        }
      }
    }
    check()
    const timer = setInterval(check, 10000)
    const onVisible = () => { if (!document.hidden) check() }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', check)
    return () => {
      alive = false
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', check)
    }
    // Đổi route (đặc biệt /login -> / sau khi đăng nhập) kiểm tra lại ngay
    // để admin không phải chờ vòng poll 10 giây mới qua được gate.
  }, [desktop, location.pathname])

  // Phiên user thường có từ trước (hoặc vừa đăng nhập qua /admin) khi
  // gate bật: server đã kiểm tra token này mà không cho admin_bypass thì
  // xóa phiên khỏi PC, chỉ còn Error 503 + nút APK. Không xóa khi role
  // khai là admin để tránh vòng lặp nếu server chập; quyền qua gate vẫn
  // do admin_bypass quyết định nên khai giả admin cũng không vào được.
  useEffect(() => {
    if (!desktop || !checked || !gate?.enabled || gate.admin_bypass) return
    let token = ''
    let role = ''
    try {
      token = sessionStorage.getItem('token') || ''
      role = sessionStorage.getItem('user_role') || ''
    } catch { return }
    if (!token || role === 'admin' || checkedForToken !== token) return
    try {
      sessionStorage.removeItem('token')
      sessionStorage.removeItem('user_code')
      sessionStorage.removeItem('user_role')
      sessionStorage.removeItem('user_department')
      sessionStorage.removeItem('user_name')
      sessionStorage.removeItem('user_permissions')
      sessionStorage.removeItem(ADMIN_LOGIN_FLOW_KEY)
      localStorage.removeItem('gf_session')
    } catch { /* noop */ }
  }, [desktop, checked, gate, checkedForToken, location.pathname])

  if (!desktop) return children
  // Đường ẩn /admin luôn mở để admin chuyển phiên khi gate đang bật;
  // route này đặt cờ ADMIN_LOGIN_FLOW_KEY rồi mới chuyển tới /login.
  // Vào thẳng /login (hoặc bất kỳ route nào khác) khi gate bật đều bị
  // chặn Error 503 — user thường không đăng nhập/dùng desktop được.
  if (location.pathname === '/admin' || location.pathname === '/admin/') {
    return children
  }
  if (!checked) {
    return (
      <div style={styles.page} role="status" aria-label="Đang tải trang">
        <img src={logo} alt="Golden Farm" style={styles.logo} />
        <p style={styles.loading}>Đang tải trang…</p>
      </div>
    )
  }
  if (!gate?.enabled) return children
  // Admin đã được server xác thực: dùng desktop bình thường khi gate bật.
  if (gate.admin_bypass) return children
  // Chỉ form login mở từ đường ẩn /admin mới được hiện khi gate bật.
  // Chưa đăng nhập mà vào thẳng /, /chat, /login... đều Error 503.
  let adminLoginFlow = false
  try { adminLoginFlow = sessionStorage.getItem(ADMIN_LOGIN_FLOW_KEY) === '1' } catch { adminLoginFlow = false }
  if (location.pathname === '/login' && adminLoginFlow) return children
  let currentToken = ''
  try { currentToken = sessionStorage.getItem('token') || '' } catch { currentToken = '' }
  // Vừa đăng nhập xong (admin hoặc user whitelist) đang chờ server xác
  // thực: hiện Đang tải thay vì nháy Error 503. Quyền qua gate vẫn do
  // server quyết định; token chưa được kiểm tra (checkedForToken khác
  // token hiện tại) cũng tính là đang chờ, kể cả nhịp render trước khi
  // effect kịp bật checking. User thường chờ một nhịp rồi mới Error 503
  // + xóa phiên ở effect phía trên.
  if (currentToken && (checking || checkedForToken !== currentToken)) {
    return (
      <div style={styles.page} role="status" aria-label="Đang tải trang">
        <img src={logo} alt="Golden Farm" style={styles.logo} />
        <p style={styles.loading}>Đang tải trang…</p>
      </div>
    )
  }

  const apkUrl = apiUrl(gate.apk_url || '/api/app/apk')
  const apkLabel = gate.apk_version_name
    ? `Tải APK GoldenFarm ICT ${gate.apk_version_name}`
    : 'Tải APK GoldenFarm ICT'

  return (
    <div style={styles.page}>
      <style>{`
        .gf-desktop-gate-gears{position:relative;width:132px;height:82px;margin:2px auto 4px;color:#0a5b35}
        .gf-desktop-gate-gear{position:absolute;display:block;transform-origin:center;will-change:transform}
        .gf-desktop-gate-gear-main{left:34px;top:8px;animation:gf-desktop-gate-spin 9s linear infinite}
        .gf-desktop-gate-gear-left{left:4px;top:38px;color:#58a873;animation:gf-desktop-gate-spin-reverse 7s linear infinite}
        .gf-desktop-gate-gear-right{right:2px;top:34px;color:#9ac7aa;animation:gf-desktop-gate-spin-reverse 11s linear infinite}
        @keyframes gf-desktop-gate-spin{to{transform:rotate(360deg)}}
        @keyframes gf-desktop-gate-spin-reverse{to{transform:rotate(-360deg)}}
        @media (prefers-reduced-motion: reduce){
          .gf-desktop-gate-gear{animation:none!important;will-change:auto}
        }
      `}</style>
      <main style={styles.card}>
        <img src={logo} alt="Golden Farm" style={styles.logo} />
        <div className="gf-desktop-gate-gears" aria-hidden="true">
          <Cog className="gf-desktop-gate-gear gf-desktop-gate-gear-left" size={38} strokeWidth={1.7} />
          <Cog className="gf-desktop-gate-gear gf-desktop-gate-gear-main" size={64} strokeWidth={1.55} />
          <Cog className="gf-desktop-gate-gear gf-desktop-gate-gear-right" size={32} strokeWidth={1.8} />
        </div>
        <div style={styles.code}>Error: 503</div>
        <h1 style={styles.title}>Lỗi tải trang – Đang chờ kết nối lại...</h1>
        <p style={styles.text}>
          Phiên bản máy tính hiện đang bị gián đoạn kết nối và đang được bảo trì.
          Anh/chị vui lòng tải ứng dụng trên điện thoại Android hoặc iOS.
        </p>
        <div style={styles.actions}>
          <a href={apkUrl} style={styles.button}>
            <GooglePlayIcon /> {apkLabel}
          </a>
          <a
            href="/videos/huong-dan-ios-9x16.mp4"
            target="_blank"
            rel="noopener noreferrer"
            style={styles.secondaryButton}
          >
            <SafariIcon /> Hướng dẫn cài trên iPhone (iOS)
          </a>
        </div>
      </main>
    </div>
  )
}

const styles = {
  page: {
    minHeight: '100dvh',
    display: 'grid',
    placeItems: 'center',
    padding: 24,
    boxSizing: 'border-box',
    background: 'linear-gradient(160deg, #063d24 0%, #0a5b35 55%, #0d6e40 100%)',
    fontFamily: 'system-ui, -apple-system, "Segoe UI", sans-serif',
  },
  card: {
    width: 'min(600px, 100%)',
    background: '#ffffff',
    borderRadius: 20,
    padding: '32px 40px 28px',
    textAlign: 'center',
    boxShadow: '0 24px 60px rgba(0,0,0,.28)',
    boxSizing: 'border-box',
  },
  logo: {
    width: 190,
    maxWidth: '70%',
    height: 'auto',
    objectFit: 'contain',
    margin: '0 auto 6px',
    display: 'block',
  },
  code: {
    display: 'inline-block',
    margin: '8px auto 14px',
    padding: '5px 14px',
    borderRadius: 999,
    background: '#fef2f2',
    border: '1px solid #fecaca',
    fontSize: 15,
    lineHeight: 1.35,
    fontWeight: 800,
    letterSpacing: .4,
    color: '#b91c1c',
  },
  title: {
    margin: '0 0 12px',
    fontSize: 27,
    lineHeight: 1.3,
    color: '#0a5b35',
  },
  text: {
    margin: '0 auto 22px',
    maxWidth: 500,
    fontSize: 16,
    lineHeight: 1.6,
    color: '#475569',
  },
  actions: {
    display: 'flex',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 12,
  },
  button: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 9,
    minHeight: 52,
    padding: '0 26px',
    borderRadius: 12,
    background: '#0a5b35',
    color: '#ffffff',
    fontSize: 16.5,
    fontWeight: 750,
    textDecoration: 'none',
    boxSizing: 'border-box',
  },
  secondaryButton: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 9,
    minHeight: 52,
    padding: '0 22px',
    borderRadius: 12,
    border: '2px solid #0a5b35',
    background: '#ffffff',
    color: '#0a5b35',
    fontSize: 16.5,
    fontWeight: 750,
    textDecoration: 'none',
    boxSizing: 'border-box',
  },
  loading: {
    margin: 0,
    fontSize: 16,
    fontWeight: 600,
    color: '#ffffff',
  },
}
