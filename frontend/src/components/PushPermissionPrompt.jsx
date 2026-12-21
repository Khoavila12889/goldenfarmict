import React, { useCallback, useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { BellRing, CheckCircle2, Settings, X } from 'lucide-react'
import { isNativeApp } from '../services/api'
import { enablePush, getPushState, isStandalonePwa, openPushSettings } from '../services/push'
import logo from '../assets/logo.webp'
import { isWelcomeTourPending } from '../utils/welcomeTour'

// Popup bật thông báo sau đăng nhập trong APK Android / PWA đã cài
// (19/12/2026, ca NV 10059 cài PWA nhưng chưa đăng ký push mà không biết):
// máy chưa cấp quyền/chưa đăng ký push thì hiện hướng dẫn rõ, bấm nút là
// xin quyền + đăng ký ngay; đã từ chối thì hướng dẫn mở Cài đặt hệ thống.
// "Để sau"/đóng nhớ 7 ngày theo tài khoản, không hiện lặp mỗi lần vào app;
// đã đăng ký xong không hiện nữa. Chờ tour Phiếu lương lần đầu xong.
const SNOOZE_DAYS = 7

function storageKey(userCode) {
  return `gf_push_prompt_${userCode || 'guest'}`
}

function isSnoozed(userCode) {
  try {
    const raw = localStorage.getItem(storageKey(userCode))
    if (!raw) return false
    return Number(JSON.parse(raw)?.until || 0) > Date.now()
  } catch { return false }
}

function remember(userCode, days, action) {
  try {
    localStorage.setItem(storageKey(userCode), JSON.stringify({
      until: Date.now() + days * 24 * 60 * 60 * 1000,
      action,
      at: new Date().toISOString(),
    }))
  } catch { /* localStorage bị chặn: chỉ ẩn trong phiên này */ }
}

function tourPending(userCode) {
  return isWelcomeTourPending(userCode)
}

function isIos() {
  try {
    const ua = String(window.navigator?.userAgent || '')
    return /iPhone|iPad|iPod/i.test(ua) ||
      (/Macintosh/i.test(ua) && window.navigator?.maxTouchPoints > 1)
  } catch { return false }
}

export default function PushPermissionPrompt() {
  const location = useLocation()
  const [state, setState] = useState(null) // trạng thái push khi cần hiện
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const [error, setError] = useState('')
  const checkedRef = useRef(false)

  const userCode = (() => {
    try { return sessionStorage.getItem('user_code') || '' } catch { return '' }
  })()

  const check = useCallback(async () => {
    const st = await getPushState()
    if (st.permission === 'granted' && st.subscribed) return null
    // Đã cấp quyền nhưng chưa có đăng ký (vd PWA vừa cài lại): tự đăng ký
    // lặng lẽ trước, được thì không cần làm phiền user.
    if (st.permission === 'granted' && !st.subscribed) {
      try {
        const after = await enablePush()
        if (after.subscribed) return null
      } catch { /* hiện popup để user bấm thử lại */ }
    }
    return st
  }, [])

  useEffect(() => {
    if (checkedRef.current || state) return undefined
    const path = location.pathname
    if (path === '/login' || path === '/admin' || path === '/admin/' ||
        path.startsWith('/s/') || path.startsWith('/share/')) return undefined
    let token = ''
    try { token = sessionStorage.getItem('token') || '' } catch { return undefined }
    if (!token) return undefined
    // Chỉ APK native hoặc PWA đã cài; trình duyệt thường đã có popup cài app.
    if (!isNativeApp() && !isStandalonePwa()) return undefined
    if (isSnoozed(userCode)) return undefined

    let cancelled = false
    let timer = null
    const tryShow = async () => {
      if (cancelled || checkedRef.current) return
      if (tourPending(userCode)) {
        timer = setTimeout(tryShow, 1500)
        return
      }
      checkedRef.current = true
      const st = await check()
      if (!cancelled && st) setState(st)
    }
    timer = setTimeout(tryShow, 1200)
    return () => {
      cancelled = true
      if (timer) clearTimeout(timer)
    }
  }, [location.pathname, state, userCode, check])

  // User vừa từ Cài đặt hệ thống quay lại: kiểm tra lại, đã bật thì đăng ký
  // luôn và báo thành công, không bắt bấm thêm.
  useEffect(() => {
    if (!state || done) return undefined
    const onReturn = async () => {
      if (document.hidden || busy) return
      const st = await getPushState()
      if (st.permission === 'granted') {
        try {
          const after = await enablePush()
          if (after.subscribed) {
            setDone(true)
            setError('')
            remember(userCode, 365, 'enabled')
            setTimeout(() => setState(null), 1800)
            return
          }
        } catch { /* giữ popup */ }
      }
      setState(st.permission === 'granted' && st.subscribed ? null : st)
    }
    document.addEventListener('visibilitychange', onReturn)
    window.addEventListener('focus', onReturn)
    return () => {
      document.removeEventListener('visibilitychange', onReturn)
      window.removeEventListener('focus', onReturn)
    }
  }, [state, done, busy, userCode])

  if (!state) return null

  const native = state.platform === 'native'
  const denied = state.permission === 'denied'
  const unsupported = state.permission === 'unsupported'

  const close = (action) => {
    remember(userCode, SNOOZE_DAYS, action)
    setState(null)
  }

  const onEnable = async () => {
    setBusy(true)
    setError('')
    try {
      const after = await enablePush()
      if (after.subscribed) {
        setDone(true)
        remember(userCode, 365, 'enabled')
        setTimeout(() => setState(null), 1800)
      } else {
        setState(after)
      }
    } catch (e) {
      setError(e?.message || 'Chưa bật được thông báo. Kiểm tra mạng rồi thử lại.')
    } finally {
      setBusy(false)
    }
  }

  const onOpenSettings = async () => {
    setError('')
    const opened = await openPushSettings()
    if (!opened) {
      setError(native
        ? 'Máy không mở được trang Cài đặt tự động. Anh/chị mở Cài đặt → Ứng dụng → GoldenFarm → Thông báo và bật Cho phép.'
        : '')
    }
  }

  return (
    <div style={styles.overlay} role="dialog" aria-modal="true" aria-label="Bật thông báo GoldenFarm">
      <style>{`
        @keyframes gf-push-pop{from{opacity:0;transform:translateY(18px) scale(.98)}to{opacity:1;transform:none}}
        .gf-push-card{animation:gf-push-pop .28s ease both}
        @media (prefers-reduced-motion: reduce){.gf-push-card{animation:none}}
      `}</style>
      <div className="gf-push-card" style={styles.card}>
        {!done && (
          <button type="button" aria-label="Đóng" onClick={() => close('dismissed')} style={styles.close}>
            <X size={20} aria-hidden="true" />
          </button>
        )}
        <img src={logo} alt="Golden Farm" style={styles.logo} />
        {done ? (
          <>
            <div style={styles.doneIcon}><CheckCircle2 size={40} aria-hidden="true" /></div>
            <h2 style={styles.title}>Đã bật thông báo</h2>
            <p style={styles.text}>Máy này đã đăng ký nhận thông báo GoldenFarm. Tin nhắn và cuộc gọi sẽ hiện ngay cả khi đóng app.</p>
          </>
        ) : (
          <>
            <div style={styles.badge}>
              <BellRing size={16} aria-hidden="true" />
              {unsupported ? 'Chưa nhận được thông báo' : denied ? 'Thông báo đang bị tắt' : 'Chưa bật thông báo'}
            </div>
            <h2 style={styles.title}>Bật thông báo GoldenFarm</h2>
            <p style={styles.text}>
              {unsupported
                ? 'Máy này chưa hỗ trợ thông báo đẩy cho GoldenFarm, nên tin nhắn và cuộc gọi khi đóng app sẽ không hiện.'
                : 'Bật thông báo để nhận tin nhắn, cuộc gọi và thông báo công việc ngay cả khi đóng app hoặc điện thoại đang ngủ.'}
            </p>
            {unsupported ? (
              <ol style={styles.steps}>
                {isIos() ? (
                  <>
                    <li>Cập nhật iPhone lên <b>iOS 16.4 trở lên</b>.</li>
                    <li>Mở GoldenFarm từ biểu tượng trên <b>Màn hình chính</b> (không mở trong Safari).</li>
                    <li>Đăng nhập lại, app sẽ hướng dẫn bật thông báo.</li>
                  </>
                ) : (
                  <>
                    <li>Cập nhật trình duyệt/app GoldenFarm lên bản mới nhất.</li>
                    <li>Mở lại GoldenFarm và đăng nhập, app sẽ hướng dẫn bật thông báo.</li>
                  </>
                )}
              </ol>
            ) : denied ? (
              <ol style={styles.steps}>
                {native ? (
                  <>
                    <li>Bấm <b>Mở Cài đặt thông báo</b> bên dưới.</li>
                    <li>Bật <b>Cho phép thông báo</b> cho GoldenFarm.</li>
                    <li>Quay lại app, hệ thống tự đăng ký nhận thông báo.</li>
                  </>
                ) : isIos() ? (
                  <>
                    <li>Mở <b>Cài đặt</b> của iPhone → <b>Thông báo</b>.</li>
                    <li>Tìm <b>GoldenFarm</b> và bật <b>Cho phép thông báo</b>.</li>
                    <li>Quay lại app, hệ thống tự đăng ký nhận thông báo.</li>
                  </>
                ) : (
                  <>
                    <li>Mở <b>Cài đặt</b> của điện thoại → <b>Ứng dụng</b> → <b>GoldenFarm</b>.</li>
                    <li>Bật <b>Thông báo / Cho phép thông báo</b>.</li>
                    <li>Quay lại app, hệ thống tự đăng ký nhận thông báo.</li>
                  </>
                )}
              </ol>
            ) : (
              <ol style={styles.steps}>
                <li>Bấm <b>Bật thông báo</b> bên dưới.</li>
                <li>Khi máy hỏi, chọn <b>Cho phép</b>.</li>
                <li>Xong — tin nhắn và cuộc gọi sẽ hiện ngay cả khi đóng app.</li>
              </ol>
            )}
            {error && <p style={styles.error}>{error}</p>}
            {!unsupported && (denied ? (
              native ? (
                <button type="button" style={styles.primary} onClick={onOpenSettings}>
                  <Settings size={20} aria-hidden="true" /> Mở Cài đặt thông báo
                </button>
              ) : (
                <button type="button" style={styles.primary} onClick={onEnable} disabled={busy}>
                  <BellRing size={20} aria-hidden="true" /> {busy ? 'Đang kiểm tra…' : 'Đã bật trong Cài đặt — kiểm tra lại'}
                </button>
              )
            ) : (
              <button type="button" style={styles.primary} onClick={onEnable} disabled={busy}>
                <BellRing size={20} aria-hidden="true" /> {busy ? 'Đang bật…' : 'Bật thông báo'}
              </button>
            ))}
            <div style={styles.actions}>
              <button type="button" style={styles.secondary} onClick={() => close('later')}>
                Để sau
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}

const styles = {
  overlay: {
    position: 'fixed',
    inset: 0,
    zIndex: 1190,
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
    background: '#fff4e5',
    color: '#9a5b00',
    fontSize: 13,
    fontWeight: 750,
  },
  doneIcon: {
    color: '#0a5b35',
    display: 'grid',
    placeItems: 'center',
    marginTop: 4,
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
  error: {
    margin: '0 auto 12px',
    maxWidth: 360,
    padding: '10px 12px',
    borderRadius: 12,
    background: '#fef2f2',
    color: '#b91c1c',
    fontSize: 14.5,
    lineHeight: 1.5,
  },
  primary: {
    width: '100%',
    minHeight: 52,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    padding: '12px 16px',
    boxSizing: 'border-box',
    border: 0,
    borderRadius: 14,
    background: '#0a5b35',
    color: '#ffffff',
    fontSize: 16,
    fontWeight: 800,
    cursor: 'pointer',
  },
  actions: {
    marginTop: 10,
  },
  secondary: {
    width: '100%',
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
