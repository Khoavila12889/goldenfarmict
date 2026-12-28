import React from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter, useLocation, useNavigate } from 'react-router-dom'
import App from './App'
import AppErrorBoundary from './components/AppErrorBoundary'
import './styles/shared.css'
import { notifyAppReady } from './services/appUpdate'
import { APP_VERSION } from './version'

// PWA: chỉ đăng ký service worker trên web — bản APK (Capacitor) bỏ qua.
try {
  const isNative = !!(window.Capacitor?.isNativePlatform?.())
  if (!isNative && 'serviceWorker' in navigator && window.location.protocol === 'https:') {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register(`/sw.js?v=${APP_VERSION}`, { updateViaCache: 'none' }).then((reg) => reg.update()).catch(() => {})
    })
  }
} catch { /* noop */ }

// Boundary nằm trong Router để đổi route là tự reset và "Về Dashboard"
// điều hướng trong app, không reload cứng gây vòng lỗi (2026-12-16).
function RootBoundary({ children }) {
  const location = useLocation()
  const navigate = useNavigate()
  return (
    <AppErrorBoundary
      scope="app"
      resetKey={location.pathname}
      onGoDashboard={() => navigate('/', { replace: true })}
    >
      {children}
    </AppErrorBoundary>
  )
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <BrowserRouter>
      <RootBoundary>
        <App />
      </RootBoundary>
    </BrowserRouter>
  </React.StrictMode>
)

// OTA: chỉ xác nhận bundle tốt SAU khi React đã render khung đầu tiên.
// Nếu bundle lỗi trước bước này, Capgo còn cơ hội rollback thay vì giữ
// một bản trắng màn hình.
try {
  window.__GF_BOOTED = true
  const splash = document.getElementById('gf-boot')
  if (splash) splash.remove()
} catch { /* noop */ }
try {
  const confirmReady = () => { notifyAppReady() }
  if (typeof window.requestAnimationFrame === 'function') {
    window.requestAnimationFrame(() => window.requestAnimationFrame(confirmReady))
  } else {
    window.setTimeout(confirmReady, 0)
  }
} catch {
  notifyAppReady()
}
