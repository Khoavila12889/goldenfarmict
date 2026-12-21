import React, { useEffect, useRef, useState } from 'react'
import { ArrowLeft, Download, ExternalLink, Forward, Heart, MoreVertical, X } from 'lucide-react'

// Viewer ảnh kiểu Zalo: nền đen, header người gửi/thời gian + tải xuống/menu,
// ảnh giữa (pinch/wheel/double-tap zoom, kéo pan), footer HD/cảm xúc/chia sẻ.
// Back điện thoại và Escape đóng viewer trước, không rời phòng chat.
export default function ChatImageViewer({ preview, imageUrl, onClose, onForward, onReact }) {
  const [scale, setScale] = useState(1)
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const [menuOpen, setMenuOpen] = useState(false)
  const [liked, setLiked] = useState(false)
  const [natural, setNatural] = useState(null)
  const pointers = useRef(new Map())
  const gesture = useRef(null)
  const lastTap = useRef(0)

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose() }
    const onHardwareBack = (e) => { e.preventDefault(); e.stopPropagation(); onClose() }
    window.addEventListener('keydown', onKey)
    window.addEventListener('gf:hardware-back', onHardwareBack, true)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('gf:hardware-back', onHardwareBack, true)
    }
  }, [onClose])

  const clampScale = (v) => Math.min(5, Math.max(1, v))
  const applyScale = (next) => {
    const s = clampScale(next)
    setScale(s)
    if (s === 1) setOffset({ x: 0, y: 0 })
  }

  const onPointerDown = (e) => {
    e.currentTarget.setPointerCapture?.(e.pointerId)
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()]
      gesture.current = {
        type: 'pinch',
        dist: Math.hypot(a.x - b.x, a.y - b.y),
        scale,
      }
    } else {
      gesture.current = { type: 'pan', x: e.clientX, y: e.clientY, offset, moved: false }
    }
  }
  const onPointerMove = (e) => {
    if (!pointers.current.has(e.pointerId)) return
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    const g = gesture.current
    if (!g) return
    if (g.type === 'pinch' && pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()]
      const dist = Math.hypot(a.x - b.x, a.y - b.y)
      if (g.dist > 0) applyScale(g.scale * (dist / g.dist))
    } else if (g.type === 'pan' && scale > 1) {
      const dx = e.clientX - g.x
      const dy = e.clientY - g.y
      if (Math.abs(dx) + Math.abs(dy) > 4) g.moved = true
      setOffset({ x: g.offset.x + dx, y: g.offset.y + dy })
    }
  }
  const endPointer = (e) => {
    const wasPan = gesture.current?.type === 'pan' && !gesture.current.moved
    pointers.current.delete(e.pointerId)
    if (pointers.current.size === 0) {
      gesture.current = null
      if (wasPan && e.type === 'pointerup') {
        const now = Date.now()
        if (now - lastTap.current < 320) {
          applyScale(scale > 1 ? 1 : 2.5)
          lastTap.current = 0
        } else {
          lastTap.current = now
        }
      }
    }
  }
  const onWheel = (e) => {
    e.preventDefault()
    applyScale(scale * (e.deltaY < 0 ? 1.15 : 0.87))
  }

  const sender = preview.senderName || 'GoldenFarm'
  const sizeLabel = preview.size
    ? (preview.size >= 1024 * 1024
      ? `${(preview.size / 1024 / 1024).toFixed(1)} MB`
      : `${Math.max(1, Math.round(preview.size / 1024))} KB`)
    : ''
  const hdLabel = natural && Math.max(natural.w, natural.h) >= 1600 ? 'HD' : 'Ảnh gốc'

  return (
    <div className="chat-image-viewer" role="dialog" aria-modal="true" aria-label={`Xem ảnh từ ${sender}`}>
      <header className="chat-image-viewer-header">
        <button type="button" className="chat-image-viewer-btn" onClick={onClose} aria-label="Quay lại">
          <ArrowLeft size={22} />
        </button>
        <span className="chat-image-viewer-avatar" aria-hidden="true">{sender.charAt(0).toUpperCase()}</span>
        <span className="chat-image-viewer-meta">
          <strong>{sender}</strong>
          <small>{preview.timeLabel || preview.name}</small>
        </span>
        <a className="chat-image-viewer-btn" href={imageUrl} download={preview.name} aria-label="Tải xuống" title="Tải xuống">
          <Download size={21} />
        </a>
        <span className="chat-image-viewer-menu-wrap">
          <button type="button" className="chat-image-viewer-btn" onClick={() => setMenuOpen(v => !v)} aria-label="Thêm tùy chọn" aria-expanded={menuOpen}>
            <MoreVertical size={21} />
          </button>
          {menuOpen && (
            <span className="chat-image-viewer-menu">
              <a href={imageUrl} download={preview.name} onClick={() => setMenuOpen(false)}>
                <Download size={17} /> Tải xuống
              </a>
              <a href={imageUrl} target="_blank" rel="noreferrer" onClick={() => setMenuOpen(false)}>
                <ExternalLink size={17} /> Mở trong tab mới
              </a>
              <button type="button" onClick={() => { setMenuOpen(false); onForward?.() }}>
                <Forward size={17} /> Chuyển tiếp
              </button>
            </span>
          )}
        </span>
        <button type="button" className="chat-image-viewer-btn chat-image-viewer-close" onClick={onClose} aria-label="Đóng">
          <X size={22} />
        </button>
      </header>

      <div
        className="chat-image-viewer-stage"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endPointer}
        onPointerCancel={endPointer}
        onWheel={onWheel}
        onDoubleClick={() => applyScale(scale > 1 ? 1 : 2.5)}
      >
        <img
          src={imageUrl}
          alt={preview.name}
          draggable={false}
          onLoad={(e) => setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
          style={{ transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})` }}
        />
      </div>

      <footer className="chat-image-viewer-footer">
        <span className="chat-image-viewer-hd">{hdLabel}{sizeLabel ? ` · ${sizeLabel}` : ''}</span>
        <span className="chat-image-viewer-reactions" aria-label="Thả cảm xúc">
          {['❤️', '😆', '😮', '😢', '👍'].map(emoji => (
            <button
              key={emoji}
              type="button"
              aria-label={`Thả cảm xúc ${emoji}`}
              onClick={() => { setLiked(true); onReact?.(emoji) }}
            >
              {emoji}
            </button>
          ))}
        </span>
        <button
          type="button"
          className={`chat-image-viewer-action${liked ? ' active' : ''}`}
          aria-label="Thích ảnh"
          onClick={() => { setLiked(v => !v); onReact?.('❤️') }}
        >
          <Heart size={22} fill={liked ? 'currentColor' : 'none'} />
        </button>
        <button type="button" className="chat-image-viewer-action" aria-label="Chia sẻ / chuyển tiếp" onClick={() => onForward?.()}>
          <Forward size={22} />
        </button>
      </footer>
    </div>
  )
}
