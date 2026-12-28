import React, { useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { Play, Smartphone, X } from 'lucide-react'
import { apiUrl } from '../services/api'
import logo from '../assets/logo.webp'
import { isWelcomeTourPending } from '../utils/welcomeTour'

// Popup mời cài app trên mobile web sau khi đăng nhập (rollout 18/12/2026):
// Android hiện nút tải APK, iPhone hiện nút xem video hướng dẫn cài PWA
// dọc 9:16 tự host. Không hiện trong APK native, PWA đã cài (standalone),
// desktop, màn hình login/share. Đóng/bỏ qua nhớ 14 ngày theo tài khoản;
// bấm tải/xem hướng dẫn hoặc "Đã cài rồi" nhớ 180 ngày. Chỉ hiện một lần
// trong phiên và chờ tour Phiếu lương lần đầu xong để không chồng popup.
const IOS_GUIDE_URL = '/videos/huong-dan-ios-9x16.mp4'
const DISMISS_DAYS = 14
const DONE_DAYS = 180
const LOGIN_BANNER_KEY = 'gf_install_login_banner'

// Icon CH Play (Google Play) vẽ SVG inline, cùng nhận diện màn Error 503.
function GooglePlayIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" focusable="false" style={{ flexShrink: 0 }}>
      <polygon fill="#00d2ff" points="4,2.5 12.5,12 4,21.5"/>
      <polygon fill="#00f076" points="4,2.5 19.5,9 12.5,12"/>
      <polygon fill="#ff3a44" points="4,21.5 12.5,12 19.5,15"/>
      <polygon fill="#ffe900" points="12.5,12 19.5,9 21.5,12 19.5,15"/>
    </svg>
  )
}

function detectMobilePlatform() {
  try {
    if (window.Capacitor?.isNativePlatform?.()) return ''
    const standalone = window.navigator?.standalone === true ||
      window.matchMedia?.('(display-mode: standalone)')?.matches ||
      window.matchMedia?.('(display-mode: fullscreen)')?.matches
    if (standalone) return ''
    const ua = String(window.navigator?.userAgent || '')
    if (/Android/i.test(ua)) return 'android'
    if (/iPhone|iPad|iPod/i.test(ua)) return 'ios'
    // iPadOS mới báo UA Macintosh nhưng có cảm ứng đa điểm.
    if (/Macintosh/i.test(ua) && window.navigator?.maxTouchPoints > 1) return 'ios'
    return ''
  } catch {
    return ''
  }
}

function storageKey(userCode) {
  return `gf_install_prompt_${userCode || 'guest'}`
}

function isSnoozed(userCode) {
  try {
    const raw = localStorage.getItem(storageKey(userCode))
    if (!raw) return false
    const until = Number(JSON.parse(raw)?.until || 0)
    return until > Date.now()
  } catch {
    return false
  }
}

function remember(userCode, days, action) {
  try {
    localStorage.setItem(storageKey(userCode), JSON.stringify({
      until: Date.now() + days * 24 * 60 * 60 * 1000,
      action,
      at: new Date().toISOString(),
    }))
  } catch { /* localStorage bị chặn: popup chỉ ẩn trong phiên này */ }
}

function tourPending(userCode) {
  return isWelcomeTourPending(userCode)
}

export default function MobileInstallPrompt() {
  const location = useLocation()
  const [platform, setPlatform] = useState('')
  const [visible, setVisible] = useState(false)
  const [loginBanner, setLoginBanner] = useState(false)
  const [bannerFocusHidden, setBannerFocusHidden] = useState(false)
  const shownRef = useRef(false)

  // Màn đăng nhập Android trình duyệt: thanh Tải APK gọn ở đáy, hiện ngay
  // không cần đăng nhập (user chưa login không thấy popup sau đăng nhập).
  // Không hiện trong APK native/PWA đã cài/desktop/iOS. Đóng thì nhớ 14 ngày
  // riêng cho thanh này, không bị snooze của popup cũ che mất.
  useEffect(() => {
    if (location.pathname !== '/login') { setLoginBanner(false); return }
    if (detectMobilePlatform() !== 'android' || window.innerWidth > 767) return
    try {
      const until = Number(JSON.parse(localStorage.getItem(LOGIN_BANNER_KEY) || '{}')?.until || 0)
      if (until > Date.now()) return
    } catch { /* hiện bình thường */ }
    setLoginBanner(true)
    // Bàn phím mở (đang gõ đăng nhập): ẩn thanh để không che form.
    const onFocusIn = (e) => { if (/INPUT|TEXTAREA/.test(e.target?.tagName || '')) setBannerFocusHidden(true) }
    const onFocusOut = () => setBannerFocusHidden(false)
    document.addEventListener('focusin', onFocusIn)
    document.addEventListener('focusout', onFocusOut)
    return () => {
      document.removeEventListener('focusin', onFocusIn)
      document.removeEventListener('focusout', onFocusOut)
    }
  }, [location.pathname])

  useEffect(() => {
    if (shownRef.current || visible) return undefined
    const path = location.pathname
    if (path === '/login' || path === '/admin' || path === '/admin/' ||
        path.startsWith('/s/') || path.startsWith('/share/')) return undefined
    let token = ''
    let userCode = ''
    try {
      token = sessionStorage.getItem('token') || ''
      userCode = sessionStorage.getItem('user_code') || ''
    } catch { return undefined }
    if (!token) return undefined
    const detected = detectMobilePlatform()
    if (!detected || window.innerWidth > 767) return undefined
    if (isSnoozed(userCode)) return undefined

    let cancelled = false
    let timer = null
    const tryShow = () => {
      if (cancelled || shownRef.current) return
      // Tour Phiếu lương lần đầu đang chờ/đang chạy: đợi tour xong.
      if (tourPending(userCode)) {
        timer = setTimeout(tryShow, 1500)
        return
      }
      shownRef.current = true
      setPlatform(detected)
      setVisible(true)
    }
    timer = setTimeout(tryShow, 900)
    return () => {
      cancelled = true
      if (timer) clearTimeout(timer)
    }
  }, [location.pathname, visible])

  if (loginBanner && !bannerFocusHidden && location.pathname === '/login') {
    const dismissBanner = () => {
      try {
        localStorage.setItem(LOGIN_BANNER_KEY, JSON.stringify({
          until: Date.now() + DISMISS_DAYS * 24 * 60 * 60 * 1000,
        }))
      } catch { /* ẩn trong phiên này */ }
      setLoginBanner(false)
    }
    return (
      <div style={styles.loginBanner} role="region" aria-label="Tải ứng dụng GoldenFarm">
        <a href={apiUrl('/api/app/apk')} style={styles.loginBannerButton}>
          <GooglePlayIcon /> Tải APK GoldenFarm
        </a>
        <button type="button" aria-label="Đóng" onClick={dismissBanner} style={styles.loginBannerClose}>
          <X size={18} aria-hidden="true" />
        </button>
      </div>
    )
  }

  if (!visible || !platform) return null

  const userCode = (() => {
    try { return sessionStorage.getItem('user_code') || '' } catch { return '' }
  })()
  const close = (days, action) => {
    remember(userCode, days, action)
    setVisible(false)
  }
  const isAndroid = platform === 'android'
  const apkUrl = apiUrl('/api/app/apk')

  return (
    <div style={styles.overlay} role="dialog" aria-modal="true" aria-label="Cài ứng dụng GoldenFarm">
      <style>{`
        @keyframes gf-install-pop{from{opacity:0;transform:translateY(18px) scale(.98)}to{opacity:1;transform:none}}
        .gf-install-card{animation:gf-install-pop .28s ease both}
        @media (prefers-reduced-motion: reduce){.gf-install-card{animation:none}}
      `}</style>
      <div className="gf-install-card" style={styles.card}>
        <button
          type="button"
          aria-label="Đóng"
          onClick={() => close(DISMISS_DAYS, 'dismissed')}
          style={styles.close}
        >
          <X size={20} aria-hidden="true" />
        </button>
        <img src={logo} alt="Golden Farm" style={styles.logo} />
        <div style={styles.badge}>
          <Smartphone size={16} aria-hidden="true" />
          {isAndroid ? 'Dành cho Android' : 'Dành cho iPhone (iOS)'}
        </div>
        <h2 style={styles.title}>Cài ứng dụng GoldenFarm</h2>
        <p style={styles.text}>
          {isAndroid
            ? 'Cài APK GoldenFarm ICT để mở nhanh, nhận thông báo và chấm công GPS ổn định hơn trên điện thoại.'
            : 'Thêm GoldenFarm vào Màn hình chính để mở như ứng dụng, nhận thông báo và chấm công GPS ổn định hơn trên iPhone.'}
        </p>
        <ol style={styles.steps}>
          {isAndroid ? (
            <>
              <li>Bấm <b>Tải APK</b> bên dưới.</li>
              <li>Mở file vừa tải và chọn <b>Cài đặt</b>.</li>
              <li>Mở GoldenFarm, đăng nhập và cho phép thông báo.</li>
            </>
          ) : (
            <>
              <li>Xem video hướng dẫn dọc 9:16 bên dưới.</li>
              <li>Trong Safari: <b>Chia sẻ → Thêm vào Màn hình chính</b>.</li>
              <li>Bật <b>Mở dưới dạng ứng dụng web</b> rồi bấm <b>Thêm</b>.</li>
            </>
          )}
        </ol>
        {isAndroid ? (
          <a
            href={apkUrl}
            style={styles.primary}
            onClick={() => close(DONE_DAYS, 'apk-download')}
          >
            <GooglePlayIcon /> Tải APK GoldenFarm ICT
          </a>
        ) : (
          <a
            href={IOS_GUIDE_URL}
            target="_blank"
            rel="noopener noreferrer"
            style={styles.primary}
            onClick={() => close(DONE_DAYS, 'ios-guide')}
          >
            <Play size={20} aria-hidden="true" /> Xem hướng dẫn cài trên iPhone
          </a>
        )}
        <div style={styles.actions}>
          <button type="button" style={styles.secondary} onClick={() => close(DONE_DAYS, 'installed')}>
            Đã cài rồi
          </button>
          <button type="button" style={styles.secondary} onClick={() => close(DISMISS_DAYS, 'dismissed')}>
            Để sau
          </button>
        </div>
      </div>
    </div>
  )
}

const styles = {
  loginBanner: {
    position: 'fixed',
    left: 14,
    right: 14,
    bottom: 'calc(12px + env(safe-area-inset-bottom))',
    zIndex: 1100,
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    maxWidth: 430,
    margin: '0 auto',
    padding: 6,
    boxSizing: 'border-box',
    borderRadius: 16,
    background: 'rgba(255,255,255,.96)',
    boxShadow: '0 12px 32px rgba(0,0,0,.28)',
    fontFamily: 'system-ui, -apple-system, "Segoe UI", sans-serif',
  },
  loginBannerButton: {
    flex: 1,
    minHeight: 48,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 12,
    background: '#0a5b35',
    color: '#ffffff',
    fontSize: 16,
    fontWeight: 800,
    textDecoration: 'none',
  },
  loginBannerClose: {
    width: 44,
    height: 44,
    flexShrink: 0,
    display: 'grid',
    placeItems: 'center',
    border: 0,
    borderRadius: '50%',
    background: '#eef4f0',
    color: '#0a5b35',
    cursor: 'pointer',
  },
  overlay: {
    position: 'fixed',
    inset: 0,
    zIndex: 1200,
    display: 'grid',
    placeItems: 'end center',
    padding: '16px 14px calc(16px + env(safe-area-inset-bottom))',
    boxSizing: 'border-box',
    background: 'rgba(4, 32, 20, .58)',
    backdropFilter: 'blur(3px)',
    fontFamily: 'system-ui, -apple-system, "Segoe UI", sans-serif',
  },
  card: {
    position: 'relative',
    width: 'min(430px, 100%)',
    maxHeight: 'calc(100dvh - 32px)',
    overflowY: 'auto',
    boxSizing: 'border-box',
    background: '#ffffff',
    borderRadius: 22,
    padding: '22px 20px 18px',
    textAlign: 'center',
    boxShadow: '0 24px 60px rgba(0,0,0,.30)',
  },
  close: {
    position: 'absolute',
    top: 10,
    right: 10,
    width: 44,
    height: 44,
    display: 'grid',
    placeItems: 'center',
    border: 0,
    borderRadius: '50%',
    background: '#eef4f0',
    color: '#0a5b35',
    cursor: 'pointer',
  },
  logo: {
    width: 150,
    maxWidth: '58%',
    height: 'auto',
    objectFit: 'contain',
    display: 'block',
    margin: '0 auto 10px',
  },
  badge: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    padding: '5px 12px',
    borderRadius: 999,
    background: '#e8f5ee',
    color: '#0a5b35',
    fontSize: 13,
    fontWeight: 750,
  },
  title: {
    margin: '12px 0 8px',
    fontSize: 24,
    lineHeight: 1.25,
    color: '#0a5b35',
  },
  text: {
    margin: '0 auto 14px',
    maxWidth: 360,
    fontSize: 15.5,
    lineHeight: 1.55,
    color: '#334155',
  },
  steps: {
    margin: '0 auto 16px',
    padding: '12px 14px 12px 34px',
    maxWidth: 360,
    boxSizing: 'border-box',
    borderRadius: 14,
    background: '#f4f8f5',
    color: '#1e293b',
    fontSize: 14.5,
    lineHeight: 1.55,
    textAlign: 'left',
  },
  primary: {
    minHeight: 52,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    padding: '12px 16px',
    boxSizing: 'border-box',
    borderRadius: 14,
    background: '#0a5b35',
    color: '#ffffff',
    fontSize: 16,
    fontWeight: 800,
    textDecoration: 'none',
  },
  actions: {
    display: 'grid',
    gridTemplateColumns: '1fr 1fr',
    gap: 10,
    marginTop: 10,
  },
  secondary: {
    minHeight: 46,
    border: '1px solid #cbd5e1',
    borderRadius: 12,
    background: '#ffffff',
    color: '#334155',
    fontSize: 15,
    fontWeight: 700,
    cursor: 'pointer',
  },
}
