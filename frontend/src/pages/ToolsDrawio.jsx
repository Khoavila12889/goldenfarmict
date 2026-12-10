import React from 'react'
import { getServerOrigin } from '../services/api'

// Vẽ sơ đồ = DiaCraft (Visio editor tự host tại /diacraft/).
// Toàn màn hình dưới topbar, không padding, tối đa vùng vẽ trên PC.
export default function ToolsDrawio() {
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
