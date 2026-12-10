// Nút "Cập nhật ứng dụng" trong menu: kiểm tra và áp dụng bản OTA ngay
// theo yêu cầu (không chờ chu trình nền), đồng thời hiện từng bước +
// lỗi thật của plugin để chẩn đoán khi OTA nền không áp dụng được.
import React, { useState } from 'react'
import { RefreshCw, X } from 'lucide-react'
import { APP_VERSION } from '../version'

const UPDATE_URL = 'https://noibo.canhdongvang.vn/api/app/update'

export default function AppUpdateButton() {
  const [open, setOpen] = useState(false)
  const [lines, setLines] = useState([])
  const [busy, setBusy] = useState(false)

  const push = (s) => setLines((prev) => [...prev, s])

  async function run() {
    setBusy(true)
    setLines([])
    try {
      if (!window.Capacitor?.isNativePlatform?.()) {
        push('Chức năng này chỉ dùng trong app Android.')
        return
      }
      const { CapacitorUpdater } = await import('@capgo/capacitor-updater')

      const cur = await CapacitorUpdater.current()
      const curVer = cur?.bundle?.version || '(không rõ)'
      const curId = cur?.bundle?.id || ''
      push(`Bản đang chạy: ${curVer}${curId === 'builtin' ? ' (gốc trong APK)' : ' (OTA)'}`)

      try {
        const list = await CapacitorUpdater.list()
        for (const b of list?.bundles || []) {
          push(`Đã tải: ${b.version} — trạng thái ${b.status}`)
        }
      } catch (e) {
        push(`Không đọc được danh sách bundle: ${e?.message || e}`)
      }

      push('Đang hỏi server có bản mới...')
      const resp = await fetch(UPDATE_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          platform: 'android',
          app_id: 'com.goldenfarm.ict',
          version_name: curVer,
        }),
      })
      const offer = await resp.json().catch(() => ({}))
      if (!offer?.version || !offer?.url) {
        push('Server: bạn đang ở bản mới nhất.')
        return
      }
      push(`Server có bản ${offer.version}. Đang tải...`)
      let dl
      try {
        dl = await CapacitorUpdater.download({
          url: offer.url,
          version: offer.version,
          checksum: offer.checksum || undefined,
        })
        push(`Tải xong bản ${offer.version} (id ${dl?.id || '?'}).`)
      } catch (e) {
        push(`TẢI LỖI: ${e?.message || e}`)
        return
      }
      try {
        await CapacitorUpdater.set({ id: dl.id })
        push('Đã đặt làm bản chạy chính. Đang nạp lại app...')
      } catch (e) {
        push(`ÁP DỤNG LỖI: ${e?.message || e}`)
        return
      }
      await CapacitorUpdater.reload()
    } catch (e) {
      push(`LỖI: ${e?.message || e}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <button
        className="logout-btn"
        style={{ marginBottom: '0.5rem' }}
        onClick={() => setOpen(true)}
      >
        <RefreshCw size={14} style={{ verticalAlign: '-2px', marginRight: 6 }} />
        Cập nhật
        <span style={{ opacity: 0.65, fontSize: '0.82em', marginLeft: 6 }}>{APP_VERSION}</span>
      </button>
      {open && (
        <div
          style={{
            position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            zIndex: 9999, padding: '1rem',
          }}
          onClick={() => !busy && setOpen(false)}
        >
          <div
            style={{
              background: '#fff', borderRadius: 14, padding: '1rem',
              width: '100%', maxWidth: 420, maxHeight: '80vh',
              display: 'flex', flexDirection: 'column', gap: '0.75rem',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong style={{ fontSize: '1rem' }}>Cập nhật</strong>
              <button
                onClick={() => !busy && setOpen(false)}
                style={{ border: 'none', background: 'transparent', cursor: 'pointer' }}
                aria-label="Đóng"
              >
                <X size={18} />
              </button>
            </div>
            <div
              style={{
                background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 10,
                padding: '0.6rem 0.75rem', fontSize: '0.82rem', lineHeight: 1.55,
                overflowY: 'auto', minHeight: 90, whiteSpace: 'pre-wrap', wordBreak: 'break-word',
              }}
            >
              {lines.length === 0
                ? 'Bấm "Kiểm tra & cập nhật" để app tự hỏi server, tải và áp dụng bản giao diện mới nhất.'
                : lines.map((l, i) => <div key={i}>{l}</div>)}
            </div>
            <button
              onClick={run}
              disabled={busy}
              style={{
                background: '#007A61', color: '#fff', border: 'none', borderRadius: 10,
                padding: '0.65rem', fontWeight: 600, cursor: busy ? 'wait' : 'pointer',
              }}
            >
              {busy ? 'Đang xử lý...' : 'Kiểm tra & cập nhật'}
            </button>
          </div>
        </div>
      )}
    </>
  )
}
