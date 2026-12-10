import React, { useEffect, useState } from 'react'
import api, { getServerOrigin } from '../services/api'

// Vẽ sơ đồ = DiaCraft (Visio editor tự host tại /diacraft/).
// Trước khi nạp iframe: gọi backend cấp cookie quyền module 'drawio'
// (nginx chặn /diacraft/ nếu không có cookie hợp lệ).
export default function ToolsDrawio() {
  const [state, setState] = useState('loading') // loading | ok | denied | error

  useEffect(() => {
    let alive = true
    api.post('/diacraft/authorize')
      .then(() => { if (alive) setState('ok') })
      .catch((err) => {
        if (!alive) return
        setState(err?.response?.status === 403 ? 'denied' : 'error')
      })
    return () => { alive = false }
  }, [])

  if (state !== 'ok') {
    return (
      <div style={{
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        height: '60dvh', color: '#64748b', fontSize: 15, textAlign: 'center', padding: 20,
      }}>
        {state === 'loading' && 'Đang kiểm tra quyền vẽ sơ đồ...'}
        {state === 'denied' && 'Bạn chưa được cấp quyền module Vẽ sơ đồ. Liên hệ quản trị để được phân quyền.'}
        {state === 'error' && 'Không kiểm tra được quyền lúc này. Thử tải lại trang.'}
      </div>
    )
  }

  return (
    <iframe
      title="DiaCraft — Vẽ sơ đồ"
      src={`${getServerOrigin()}/diacraft/`}
      allow="clipboard-read; clipboard-write; fullscreen"
      style={{
        position: 'fixed',
        top: 'calc(52px + max(env(safe-area-inset-top, 0px), 0px))',
        left: 0,
        right: 0,
        bottom: 0,
        width: '100%',
        height: 'calc(100dvh - 52px - max(env(safe-area-inset-top, 0px), 0px))',
        border: 'none',
        display: 'block',
        background: '#fff',
        zIndex: 1,
      }}
    />
  )
}
