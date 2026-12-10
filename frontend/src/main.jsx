import React from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import App from './App'
import './styles/shared.css'
import { APP_VERSION } from './version'
import { appLog, probeInsets } from './services/appLog'
import { nativePlatform } from './services/chatConnection'

// Log khởi động + bắt lỗi toàn cục (xem ở /app-log)
try {
  appLog('info', 'APP', `start v${APP_VERSION}`, {
    native: nativePlatform(window),
    ua: navigator.userAgent,
    server: localStorage.getItem('server_url') || '(mac dinh)',
  })
  window.addEventListener('error', (e) => appLog('error', 'JS', e.message || 'window error'))
  window.addEventListener('unhandledrejection', (e) => appLog('error', 'JS', `unhandledrejection: ${e?.reason?.message || e?.reason || ''}`))
  setTimeout(() => appLog('info', 'APP', 'insets probe', probeInsets()), 600)
} catch { /* noop */ }

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </React.StrictMode>
)
