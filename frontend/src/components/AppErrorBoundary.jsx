import React from 'react'
import { APP_VERSION } from '../version'

// Lưới an toàn cuối cùng: một module lỗi render không được làm trắng toàn app.
// Fallback dùng inline style để vẫn hiện kể cả khi CSS của module lỗi.
//
// 2026-12-16 (sau sự cố OTA 1.0.131): boundary phải
// - hiện mã lỗi ngắn để người dùng đọc cho IT,
// - gửi stack về server (POST /api/app/client-error) để chẩn đoán từ log,
// - tự reset khi đổi route (resetKeys) và Về Dashboard bằng điều hướng
//   trong app thay vì reload cứng gây vòng lỗi.

function errorCode(error) {
  const text = `${error?.name || 'Error'}:${error?.message || ''}`
  let hash = 0
  for (let i = 0; i < text.length; i += 1) {
    hash = ((hash << 5) - hash + text.charCodeAt(i)) | 0
  }
  return `GF-${Math.abs(hash).toString(36).toUpperCase().padStart(6, '0').slice(0, 6)}`
}

export function isChunkLoadError(error) {
  return /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Loading chunk .* failed/i
    .test(String(error?.message || error || ''))
}

export function reloadOnceForChunk() {
  try {
    const key = 'gf_chunk_reload_at'
    const last = Number(sessionStorage.getItem(key) || 0)
    if (Date.now() - last < 60000) return false
    sessionStorage.setItem(key, String(Date.now()))
  } catch { /* vẫn reload */ }
  window.location.reload()
  return true
}

function reportClientError(error, info, scope) {
  try {
    const payload = {
      code: errorCode(error),
      scope: scope || 'app',
      message: String(error?.message || error || 'unknown').slice(0, 500),
      stack: String(error?.stack || '').slice(0, 3000),
      component_stack: String(info?.componentStack || '').slice(0, 2000),
      path: typeof window !== 'undefined' ? window.location.pathname : '',
      app_version: APP_VERSION,
      user_code: (() => {
        try { return sessionStorage.getItem('user_code') || '' } catch { return '' }
      })(),
      user_agent: typeof navigator !== 'undefined' ? String(navigator.userAgent || '').slice(0, 300) : '',
    }
    const origin =
      typeof window !== 'undefined' && window.Capacitor?.isNativePlatform?.()
        ? 'https://noibo.canhdongvang.vn'
        : ''
    fetch(`${origin}/api/app/client-error`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      keepalive: true,
    }).catch(() => { /* mất mạng: mã lỗi trên màn hình vẫn đọc được */ })
    try {
      localStorage.setItem('gf_last_client_error', JSON.stringify({ ...payload, at: new Date().toISOString() }))
    } catch { /* noop */ }
  } catch { /* báo lỗi không được tự gây lỗi */ }
}

export default class AppErrorBoundary extends React.Component {
  constructor(props) {
    super(props)
    this.state = { error: null }
  }

  static getDerivedStateFromError(error) {
    return { error }
  }

  componentDidCatch(error, info) {
    console.error('[GoldenFarm] Lỗi giao diện:', error, info?.componentStack || '')
    reportClientError(error, info, this.props.scope)
    // Chunk cũ sau deploy: tự nạp lại một lần lấy bản mới, không bắt
    // người dùng nhìn màn hình lỗi (GF-IZ7X3S desktop 18/12/2026).
    if (isChunkLoadError(error)) reloadOnceForChunk()
  }

  componentDidUpdate(prevProps) {
    // Đổi route (hoặc resetKeys khác) thì gỡ trạng thái lỗi để trang mới
    // render bình thường, không kẹt ở màn hình khôi phục.
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null })
    }
  }

  reset = () => this.setState({ error: null })

  render() {
    if (!this.state.error) return this.props.children

    if (isChunkLoadError(this.state.error)) {
      return (
        <main style={{ minHeight: '100dvh', display: 'grid', placeItems: 'center', background: '#000', color: '#fff', fontFamily: 'system-ui, sans-serif' }}>
          <p>Đang tải bản mới…</p>
        </main>
      )
    }
    const code = errorCode(this.state.error)
    const isModule = this.props.scope && this.props.scope !== 'app'
    const goDashboard = () => {
      this.reset()
      if (typeof this.props.onGoDashboard === 'function') {
        this.props.onGoDashboard()
        return
      }
      try {
        window.location.assign('/')
      } catch {
        window.location.href = '/'
      }
    }
    const retry = () => {
      this.reset()
      if (typeof this.props.onRetry === 'function') this.props.onRetry()
    }
    const reload = () => window.location.reload()

    return (
      <main
        style={{
          minHeight: isModule ? 'auto' : '100dvh',
          display: 'grid',
          placeItems: 'center',
          padding: '24px 16px',
          background: '#f4f7fb',
          color: '#0f172a',
          fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
        }}
      >
        <section
          style={{
            width: 'min(100%, 420px)',
            background: '#fff',
            border: '1px solid #e2e8f0',
            borderRadius: 20,
            boxShadow: '0 12px 32px rgba(15,23,42,.08)',
            padding: '28px 22px',
            textAlign: 'center',
          }}
        >
          <h1 style={{ margin: '0 0 10px', fontSize: 21 }}>
            {isModule ? 'Module vừa gặp lỗi hiển thị' : 'Ứng dụng vừa gặp lỗi hiển thị'}
          </h1>
          <p style={{ margin: 0, color: '#475569', lineHeight: 1.55 }}>
            Dữ liệu của bạn không bị mất. Hãy thử lại hoặc về Dashboard.
          </p>
          <p style={{ margin: '10px 0 0', color: '#94a3b8', fontSize: 13 }}>
            Mã lỗi: <strong style={{ color: '#475569' }}>{code}</strong>
            {' · '}bản {APP_VERSION}
          </p>
          {isModule && (
            <button
              type="button"
              onClick={retry}
              style={{
                width: '100%',
                minHeight: 48,
                marginTop: 22,
                border: 0,
                borderRadius: 14,
                background: '#0a5b35',
                color: '#fff',
                fontSize: 16,
                fontWeight: 700,
              }}
            >
              Thử lại module
            </button>
          )}
          <button
            type="button"
            onClick={goDashboard}
            style={{
              width: '100%',
              minHeight: 48,
              marginTop: isModule ? 10 : 22,
              border: isModule ? '1px solid #cbd5e1' : 0,
              borderRadius: 14,
              background: isModule ? '#fff' : '#0a5b35',
              color: isModule ? '#0f172a' : '#fff',
              fontSize: 16,
              fontWeight: 700,
            }}
          >
            Về Dashboard
          </button>
          <button
            type="button"
            onClick={reload}
            style={{
              width: '100%',
              minHeight: 48,
              marginTop: 10,
              border: '1px solid #cbd5e1',
              borderRadius: 14,
              background: '#fff',
              color: '#0f172a',
              fontSize: 16,
              fontWeight: 600,
            }}
          >
            Tải lại
          </button>
        </section>
      </main>
    )
  }
}
