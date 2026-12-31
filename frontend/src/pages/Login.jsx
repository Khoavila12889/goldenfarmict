import React, { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Eye, EyeOff, ArrowRight, ArrowLeft, Check, Mail, Lock, KeyRound, Server } from 'lucide-react'
import { login, forgotPassword, verifyReset, setServerUrl, getServerOrigin, apiErrorMessage, isNativeApp, getLoginBackground, apiUrl } from '../services/api'
import { APP_VERSION } from '../version'
import BrandLogo from '../components/BrandLogo'
import { ensureSatelliteSession, probeInternal, requestSatelliteMode } from '../services/satellite'
import './Login.css'

// Nền login: mặc định desktop 2026 ngang, mobile ≤767px ảnh dọc 2027
// Đinh Mùi (Login.css). Admin thay được ở Cài đặt hệ thống
// (/admin/settings): metadata public /api/app/login-background trả URL
// ảnh admin tải; cache localStorage để mở login không nháy nền cũ,
// fetch nền mới chạy ngầm rồi cập nhật. Lỗi mạng → giữ cache/mặc định.
function cachedLoginBg() {
  try { return JSON.parse(localStorage.getItem('gf_login_bg') || 'null') || {} } catch { return {} }
}

// Chạy trên App Mobile đã build qua Capacitor/Cordova?
const isNative = isNativeApp()

export default function Login() {
  const [server, setServer] = useState(() => getServerOrigin() || '')
  // Chỉ hiện ô nhập máy chủ trên App Native + lần đầu chưa lưu server_url
  // APK luôn dùng domain chính thức (xem services/api.js) — không còn ô
  // nhập máy chủ / nút Đổi máy chủ cho nhân viên (2026-12-10).
  const [showServerInput] = useState(false)
  const [code, setCode] = useState(() => { try { return localStorage.getItem('gf_last_user') || '' } catch { return '' } })
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [remember, setRemember] = useState(true)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const navigate = useNavigate()

  // Forgot password state
  const [showForgot, setShowForgot] = useState(false)
  const [fpStep, setFpStep] = useState(1) // 1: enter code, 2: enter email + new password
  const [fpCode, setFpCode] = useState('')
  const [fpEmail, setFpEmail] = useState('')
  const [fpNewPass, setFpNewPass] = useState('')
  const [fpConfirm, setFpConfirm] = useState('')
  const [fpEmailHint, setFpEmailHint] = useState('')
  const [fpMsg, setFpMsg] = useState('')
  const [fpMsgType, setFpMsgType] = useState('')
  const [fpLoading, setFpLoading] = useState(false)
  const [loginBg, setLoginBg] = useState(cachedLoginBg)
  // Bàn phím mở trên mobile: footer slogan/version trước đây fixed ở đáy
  // viewport nên trồi lên đè nút Đăng nhập (ảnh anh báo 19/12). Nay footer
  // nằm trong luồng trang dưới card; khi bàn phím mở thì co padding-top
  // để card + nút + footer cuộn gọn trong phần màn còn lại.
  const [kbOpen, setKbOpen] = useState(false)

  useEffect(() => {
    const vv = window.visualViewport
    const checkViewport = () => {
      if (vv && window.innerHeight - vv.height > 120) setKbOpen(true)
    }
    const onFocusIn = (e) => {
      if (e.target?.matches?.('input, textarea')) {
        setKbOpen(true)
        setTimeout(() => e.target.scrollIntoView?.({ block: 'center', behavior: 'smooth' }), 250)
      }
    }
    const onFocusOut = () => {
      setTimeout(() => {
        if (!document.activeElement?.matches?.('input, textarea')) setKbOpen(false)
      }, 120)
    }
    vv?.addEventListener('resize', checkViewport)
    document.addEventListener('focusin', onFocusIn)
    document.addEventListener('focusout', onFocusOut)
    return () => {
      vv?.removeEventListener('resize', checkViewport)
      document.removeEventListener('focusin', onFocusIn)
      document.removeEventListener('focusout', onFocusOut)
    }
  }, [])

  useEffect(() => {
    let alive = true
    getLoginBackground().then(res => {
      if (!alive) return
      const data = res.data?.data || {}
      const next = {}
      for (const variant of ['desktop', 'mobile']) {
        if (data[variant]?.custom && data[variant]?.url) next[variant] = apiUrl(data[variant].url)
      }
      setLoginBg(next)
      try { localStorage.setItem('gf_login_bg', JSON.stringify(next)) } catch { /* noop */ }
    }).catch(() => { /* giữ cache/mặc định */ })
    return () => { alive = false }
  }, [])

  const loginBgStyle = {}
  if (loginBg.desktop) loginBgStyle['--gf-login-bg-desktop'] = `url("${loginBg.desktop}")`
  if (loginBg.mobile) {
    loginBgStyle['--gf-login-bg-mobile'] = `url("${loginBg.mobile}")`
    // Ảnh admin tải canh giữa; 36% chỉ dành cho chữ 2027 của ảnh mặc định
    loginBgStyle['--gf-login-bg-mobile-pos'] = 'center'
  }

  async function handleSubmit(e) {
    e.preventDefault()
    if (showServerInput && !server.trim()) { setError('Vui lòng nhập IP hoặc tên miền máy chủ'); return }
    if (!code || !password) { setError('Vui lòng nhập mã NV/username và mật khẩu'); return }
    setLoading(true); setError('')
    try {
      const saved = setServerUrl(server)
      if (saved) {
        setServer(saved)
        localStorage.setItem('server_url', saved)
      }
      const res = await login(code, password)
      if (res.data.success) {
        // Cờ mở form login qua /admin chỉ dùng một lần; đăng nhập xong
        // DesktopGate quyết định theo admin_bypass của server.
        try { sessionStorage.removeItem('gf_admin_login_flow') } catch { /* noop */ }
        sessionStorage.setItem('token', res.data.token)
        sessionStorage.setItem('user_code', res.data.employee_code)
        sessionStorage.setItem('user_role', res.data.role)
        sessionStorage.setItem('user_department', res.data.department || '')
        sessionStorage.setItem('user_name', res.data.full_name || res.data.name || res.data.employee_code)
        sessionStorage.setItem('user_permissions', JSON.stringify(res.data.permissions || {}))
        try {
          localStorage.setItem('gf_last_user', res.data.employee_code)
          if (remember) {
            localStorage.setItem('gf_session', JSON.stringify({
              token: res.data.token,
              user_code: res.data.employee_code,
              user_role: res.data.role,
              user_department: res.data.department || '',
              user_name: res.data.full_name || res.data.name || res.data.employee_code,
              user_permissions: JSON.stringify(res.data.permissions || {}),
            }))
          } else {
            localStorage.removeItem('gf_session')
          }
        } catch { /* noop */ }
        // Kích hoạt vệ tinh GPS+Lương cho thiết bị này lúc còn mạng.
        ensureSatelliteSession()
        navigate('/')
      } else {
        setError(res.data.message)
      }
    } catch (err) {
      // Lỗi mạng (không có response) + noibo không tới được: chuyển
      // thẳng sang chế độ vệ tinh đăng nhập mã NV + mật khẩu, không
      // kẹt ở màn login 'Không thể kết nối máy chủ' (31/12 14:49).
      if (!err?.response && !(await probeInternal(3000))) {
        try { localStorage.setItem('gf_last_user', code.trim()) } catch { /* noop */ }
        requestSatelliteMode()
        return
      }
      setError(apiErrorMessage(err))
    } finally {
      setLoading(false)
    }
  }

  function openForgot() {
    setShowForgot(true)
    setFpStep(1)
    setFpCode('')
    setFpEmail('')
    setFpNewPass('')
    setFpConfirm('')
    setFpEmailHint('')
    setFpMsg('')
    setFpMsgType('')
  }

  function closeForgot() {
    setShowForgot(false)
    setError('')
  }

  async function handleCheckCode() {
    if (!fpCode.trim()) { setFpMsg('Vui lòng nhập mã nhân viên'); setFpMsgType('error'); return }
    setFpLoading(true); setFpMsg(''); setFpMsgType('')
    try {
      const res = await forgotPassword(fpCode.trim())
      setFpEmailHint(res.data.email_hint)
      setFpStep(2)
    } catch (err) {
      const detail = err.response?.data?.detail || 'Lỗi kết nối'
      setFpMsg(detail); setFpMsgType('error')
    } finally { setFpLoading(false) }
  }

  async function handleResetSubmit(e) {
    e.preventDefault()
    if (!fpEmail.trim()) { setFpMsg('Vui lòng nhập email cá nhân'); setFpMsgType('error'); return }
    if (fpNewPass.length < 4) { setFpMsg('Mật khẩu mới phải có ít nhất 4 ký tự'); setFpMsgType('error'); return }
    if (fpNewPass !== fpConfirm) { setFpMsg('Mật khẩu xác nhận không khớp'); setFpMsgType('error'); return }
    setFpLoading(true); setFpMsg(''); setFpMsgType('')
    try {
      const res = await verifyReset(fpCode.trim(), fpEmail.trim(), fpNewPass)
      setFpMsg(res.data.message); setFpMsgType('success')
      setTimeout(() => { closeForgot() }, 2000)
    } catch (err) {
      const detail = err.response?.data?.detail || 'Lỗi kết nối'
      setFpMsg(detail); setFpMsgType('error')
    } finally { setFpLoading(false) }
  }

  return (
    <div className={`login-page${kbOpen ? ' login-kb-open' : ''}`} style={loginBgStyle}>
      <div className="login-overlay" />

      <div className="login-card">
        <div className="login-logo">
          <BrandLogo alt="Golden Farm" />
        </div>
        {!showForgot ? (
          <>
            {error && (
              <div className="login-error">{error}</div>
            )}

            <form onSubmit={handleSubmit}>

                <div className="login-field">
                  <input
                    type="text"
                    placeholder="Mã NV, username hoặc Email..."
                    value={code}
                    onChange={e => setCode(e.target.value)}
                    autoFocus
                    autoComplete="username"
                    autoCapitalize="none"
                    autoCorrect="off"
                    enterKeyHint="next"
                    aria-label="Mã nhân viên, username hoặc email"
                  />
              </div>

              <div className="login-field login-password-field">
                <input
                  type={showPassword ? 'text' : 'password'}
                  placeholder="Mật khẩu..."
                  value={password}
                  onChange={e => setPassword(e.target.value)}
                  autoComplete="current-password"
                  enterKeyHint="go"
                  aria-label="Mật khẩu"
                />
                <button
                  type="button"
                  className="login-password-toggle"
                  onClick={() => setShowPassword(p => !p)}
                  tabIndex={-1}
                  aria-label={showPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                >
                  {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                </button>
              </div>

              <div className="login-row">
                <label className="login-remember">
                  <input
                    type="checkbox"
                    checked={remember}
                    onChange={e => setRemember(e.target.checked)}
                  />
                  <span>Ghi nhớ</span>
                </label>
                <button type="button" className="login-link-btn" onClick={openForgot}>
                  <KeyRound size={14} /> Quên mật khẩu?
                </button>
              </div>

              <button type="submit" className="login-submit" disabled={loading}>
                {loading ? 'Đang xử lý...' : <><ArrowRight size={18} /> Đăng nhập</>}
              </button>
              <button
                type="button"
                className="login-link-btn"
                style={{ display: 'block', margin: '14px auto 0', minHeight: 44 }}
                onClick={() => {
                  try { if (code.trim()) localStorage.setItem('gf_last_user', code.trim()) } catch { /* noop */ }
                  requestSatelliteMode()
                }}
              >
                Chấm công + Phiếu lương
              </button>
            </form>
          </>
        ) : (
          <>
            <h2 className="login-title">
              {fpStep === 1 ? 'Xác nhận tài khoản' : 'Đặt lại mật khẩu'}
            </h2>

            {fpMsg && (
              <div className={`login-error ${fpMsgType === 'success' ? 'login-success' : ''}`}
                style={fpMsgType === 'success' ? { background: '#f0fdf4', borderColor: '#86efac', color: '#166534' } : {}}>
                {fpMsg}
              </div>
            )}

            {fpStep === 1 ? (
              <div className="login-forgot-step">
                <div className="login-field">
                  <input
                    type="text"
                    placeholder="Nhập mã nhân viên..."
                    value={fpCode}
                    onChange={e => setFpCode(e.target.value)}
                    autoFocus
                    onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); handleCheckCode() } }}
                  />
                </div>
                <button className="login-submit" onClick={handleCheckCode} disabled={fpLoading}>
                  {fpLoading ? 'Đang kiểm tra...' : <><ArrowRight size={18} /> Xác nhận</>}
                </button>
                <div className="login-links" style={{ marginTop: '0.75rem' }}>
                  <button type="button" className="login-link-btn" onClick={closeForgot}>
                    <ArrowLeft size={14} /> Quay lại đăng nhập
                  </button>
                </div>
              </div>
            ) : (
              <form onSubmit={handleResetSubmit}>
                {fpEmailHint && (
                  <div className="login-email-hint">
                    <Mail size={14} />
                    Email xác nhận: <strong>{fpEmailHint}</strong>
                  </div>
                )}
                <div className="login-field">
                  <input
                    type="email"
                    placeholder="Nhập email cá nhân để xác nhận..."
                    value={fpEmail}
                    onChange={e => setFpEmail(e.target.value)}
                    autoFocus
                  />
                </div>
                <div className="login-field login-password-field">
                  <input
                    type="password"
                    placeholder="Mật khẩu mới..."
                    value={fpNewPass}
                    onChange={e => setFpNewPass(e.target.value)}
                  />
                </div>
                <div className="login-field login-password-field">
                  <input
                    type="password"
                    placeholder="Xác nhận mật khẩu mới..."
                    value={fpConfirm}
                    onChange={e => setFpConfirm(e.target.value)}
                  />
                </div>
                <button type="submit" className="login-submit" disabled={fpLoading}>
                  {fpLoading ? 'Đang xử lý...' : <><Check size={18} /> Đặt lại mật khẩu</>}
                </button>
                <div className="login-links" style={{ marginTop: '0.75rem' }}>
                  <button type="button" className="login-link-btn" onClick={() => setFpStep(1)}>
                    <ArrowLeft size={14} /> Quay lại
                  </button>
                </div>
              </form>
            )}
          </>
        )}
      </div>

      <div className="login-footer">
        <span className="login-footer-tag">Một ngôi nhà an toàn cho toàn bộ dữ liệu của bạn</span>
        <span className="login-footer-version">Version {APP_VERSION}</span>
      </div>
    </div>
  )
}
