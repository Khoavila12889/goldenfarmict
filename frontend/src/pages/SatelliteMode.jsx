import React, { useEffect, useState } from 'react'
import { useLocation, Navigate } from 'react-router-dom'
import BrandLogo from '../components/BrandLogo'
import {
  getSatelliteSession, satelliteLogin, satelliteTrustLogin, satelliteMe,
  satelliteApiAdapter, setSatelliteActive, SATELLITE_ALLOWED_PATHS,
} from '../services/satellite'
import { APP_VERSION } from '../version'
import './SatelliteMode.css'

// Nguyên source GoldenFarmICT, chỉ đổi API phía sau (anh chốt
// 31/12 19:29): nội bộ mất vẫn Layout/Dashboard/Chấm công khuôn
// mặt/Phiếu lương thật, logo/tỉ lệ/size 100% app local. Chỉ chạy
// Chấm công Face+GPS + Phiếu lương + Thông báo chấm công; icon/
// module khác thấy thật, mờ, không bấm được. User không biết.
export default function SatelliteMode({ children }) {
  const location = useLocation()
  const [ready, setReady] = useState(false)
  const [needLogin, setNeedLogin] = useState(false)
  const [code, setCode] = useState(() => getSatelliteSession()?.code || localStorage.getItem('gf_last_user') || '')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const enter = (profile) => {
    const session = getSatelliteSession()
    try {
      sessionStorage.setItem('user_code', profile.employee_code)
      sessionStorage.setItem('user_name', profile.name || profile.employee_code)
      sessionStorage.setItem('full_name', profile.name || profile.employee_code)
      sessionStorage.setItem('user_department', profile.dept || '')
      if (!sessionStorage.getItem('user_role')) sessionStorage.setItem('user_role', 'user')
      if (!sessionStorage.getItem('token')) sessionStorage.setItem('token', session?.token || 'satellite')
    } catch { /* noop */ }
    window.__gfSatelliteAdapter = satelliteApiAdapter
    setSatelliteActive(true)
    setReady(true)
  }

  useEffect(() => {
    let alive = true
    ;(async () => {
      try {
        if (getSatelliteSession()) { const p = await satelliteMe(); if (alive) return enter(p) }
        const r = await satelliteTrustLogin()
        if (r?.profile && alive) return enter(r.profile)
        if (alive) setNeedLogin(true)
      } catch { if (alive) setNeedLogin(true) }
    })()
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  if (!ready) {
    return (
      <div className="sat-login-page">
        <div className="sat-login-head"><BrandLogo /></div>
        {needLogin ? (
          <form className="sat-login-card" onSubmit={async (e) => {
            e.preventDefault(); setBusy(true); setError('')
            try { const r = await satelliteLogin(code, password); enter(r.profile) }
            catch (err) { setError(err.message || 'Đăng nhập không được') }
            finally { setBusy(false) }
          }}>
            <h1>Đăng nhập</h1>
            <label>Mã nhân viên<input value={code} onChange={(e) => setCode(e.target.value)} autoComplete="username" /></label>
            <label>Mật khẩu<input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" /></label>
            {error && <div className="sat-login-error">{error}</div>}
            <button type="submit" disabled={busy}>{busy ? 'Đang đăng nhập…' : 'Đăng nhập'}</button>
            <div className="sat-login-version">GoldenFarm {APP_VERSION}</div>
          </form>
        ) : <div className="sat-boot"><div className="sat-boot-spinner" /><div>Đang kết nối...</div></div>}
      </div>
    )
  }
  if (!SATELLITE_ALLOWED_PATHS.includes(location.pathname)) {
    return <Navigate to="/" replace />
  }
  return children
}
