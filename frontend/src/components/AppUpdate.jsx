// Nút "Cập nhật <version>" trong menu (không hộp thoại):
// - Hiện version đang chạy; khi server có bundle mới, hiện thêm
//   "→ <version mới>" ngay kế bên version cũ.
// - Bấm nút là tải + áp dụng + nạp lại app ngay (OTA thủ công).
// - Tự kiểm tra khi mở app và mỗi 10 phút (chỉ trong app Android).
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { APP_VERSION } from '../version'

const UPDATE_URL = 'https://noibo.canhdongvang.vn/api/app/update'

export default function AppUpdateButton() {
  const [offer, setOffer] = useState(null)
  const [state, setState] = useState('idle') // idle | busy | latest | error
  const timer = useRef(null)
  const isNative = !!window.Capacitor?.isNativePlatform?.()

  const check = useCallback(async () => {
    if (!isNative) return null
    try {
      const resp = await fetch(UPDATE_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          platform: 'android',
          app_id: 'com.goldenfarm.ict',
          version_name: APP_VERSION,
        }),
      })
      const data = await resp.json().catch(() => ({}))
      if (data?.version && data?.url && data.version !== APP_VERSION) {
        setOffer(data)
        return data
      }
      setOffer(null)
      return null
    } catch {
      return null
    }
  }, [isNative])

  useEffect(() => {
    check()
    const t = setInterval(check, 600000)
    return () => clearInterval(t)
  }, [check])

  function flash(next, ms = 2500) {
    setState(next)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setState('idle'), ms)
  }

  async function onTap() {
    if (state === 'busy') return
    if (!isNative) { flash('latest'); return }
    let target = offer
    if (!target) {
      target = await check()
      if (!target) { flash('latest'); return }
    }
    setState('busy')
    try {
      const { CapacitorUpdater } = await import('@capgo/capacitor-updater')
      const dl = await CapacitorUpdater.download({
        url: target.url,
        version: target.version,
        checksum: target.checksum || undefined,
      })
      await CapacitorUpdater.set({ id: dl.id })
      await CapacitorUpdater.reload()
    } catch {
      flash('error', 3500)
    }
  }

  return (
    <button className="logout-btn" style={{ marginBottom: '0.5rem' }} onClick={onTap}>
      <RefreshCw size={14} style={{ verticalAlign: '-2px', marginRight: 6 }} />
      {state === 'busy' ? (
        'Đang cập nhật...'
      ) : state === 'latest' ? (
        'Đã mới nhất'
      ) : state === 'error' ? (
        'Lỗi cập nhật, thử lại'
      ) : (
        <>
          Cập nhật
          <span style={{ opacity: 0.65, fontSize: '0.82em', marginLeft: 6 }}>{APP_VERSION}</span>
          {offer && (
            <span style={{ color: '#FFD166', fontWeight: 700, fontSize: '0.82em', marginLeft: 4 }}>
              → {offer.version}
            </span>
          )}
        </>
      )}
    </button>
  )
}
