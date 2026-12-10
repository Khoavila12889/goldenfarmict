import React from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import App from './App'
import './styles/shared.css'
import { notifyAppReady } from './services/appUpdate'

// OTA: xác nhận bundle web hiện tại chạy tốt (tránh bị plugin rollback).
notifyAppReady()

// PWA: chỉ đăng ký service worker trên web — bản APK (Capacitor) bỏ qua.
try {
  const isNative = !!(window.Capacitor?.isNativePlatform?.())
  if (!isNative && 'serviceWorker' in navigator && window.location.protocol === 'https:') {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch(() => {})
    })
  }
} catch { /* noop */ }

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </React.StrictMode>
)
