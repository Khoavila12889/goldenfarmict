import React, { useState } from 'react'
import { APP_VERSION } from '../version'
import { readAppLog, clearAppLog, appLogText } from '../services/appLog'

/* Trang xem nhật ký chẩn đoán của app — mở được cả khi chưa đăng nhập
   (link ở cuối màn hình Đăng nhập hoặc gõ địa chỉ /app-log). */
export default function AppLog() {
  const [entries, setEntries] = useState(() => readAppLog())
  const [msg, setMsg] = useState('')

  async function copyAll() {
    try {
      await navigator.clipboard.writeText(appLogText() || '(log trống)')
      setMsg('Đã sao chép toàn bộ log — dán gửi cho IT.')
    } catch {
      setMsg('Không sao chép tự động được — bôi đen nội dung bên dưới rồi copy tay.')
    }
  }

  function download() {
    const blob = new Blob([appLogText() || '(log trống)'], { type: 'text/plain' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `goldenfarm-app-log-v${APP_VERSION}.txt`
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 4000)
  }

  function wipe() {
    clearAppLog()
    setEntries([])
    setMsg('Đã xóa log.')
  }

  return (
    <div style={{ minHeight: '100vh', background: '#f4f7fb', fontFamily: "'Inter', sans-serif", padding: '1rem' }}>
      <div style={{ maxWidth: 860, margin: '0 auto' }}>
        <h1 style={{ fontSize: '1.15rem', color: '#0a5b35', margin: '0 0 .25rem' }}>
          Nhật ký ứng dụng — GoldenFarm ICT v{APP_VERSION}
        </h1>
        <p style={{ color: '#64748b', fontSize: '.85rem', margin: '0 0 .8rem' }}>
          {entries.length} dòng gần nhất (tự giữ tối đa 300). Khi app lỗi: bấm Sao chép rồi gửi cho IT.
        </p>
        <div style={{ display: 'flex', gap: '.5rem', flexWrap: 'wrap', marginBottom: '.8rem' }}>
          <button onClick={copyAll} style={btn('#0a5b35', '#fff')}>Sao chép log</button>
          <button onClick={download} style={btn('#fff', '#0a5b35')}>Tải file .txt</button>
          <button onClick={() => setEntries(readAppLog())} style={btn('#fff', '#0a5b35')}>Tải lại</button>
          <button onClick={wipe} style={btn('#fff', '#b91c1c')}>Xóa log</button>
          <a href="/login" style={{ ...btn('#fff', '#334155'), textDecoration: 'none' }}>Về đăng nhập</a>
        </div>
        {msg && <p style={{ color: '#0a5b35', fontSize: '.85rem' }}>{msg}</p>}
        <pre style={{
          background: '#0f172a', color: '#d1fae5', borderRadius: 10, padding: '.8rem',
          fontSize: '.72rem', lineHeight: 1.5, overflowX: 'auto', whiteSpace: 'pre-wrap',
          wordBreak: 'break-word', minHeight: 240,
        }}>
          {entries.length ? appLogText() : '(log trống — mở lại app / đăng nhập để tạo log mới)'}
        </pre>
      </div>
    </div>
  )
}

function btn(bg, fg) {
  return {
    background: bg, color: fg, border: '1px solid #0a5b35', borderRadius: 8,
    padding: '.5rem .9rem', fontWeight: 600, cursor: 'pointer', fontSize: '.85rem',
    display: 'inline-flex', alignItems: 'center',
  }
}
