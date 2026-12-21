// Popup cập nhật OTA giữa màn hình (thay nút Cập nhật trong menu):
// - Kiểm tra khi mở app/đăng nhập, khi app quay lại tiền cảnh, khi mạng
//   trở lại và mỗi 2 phút — user nhận OTA nhanh nhất, không chờ cài APK.
// - Có bản mới -> tải nền sẵn ngay; bấm "Cập nhật ngay" là áp dụng + nạp
//   lại tức thì, không chờ tải. Thay đổi web không bao giờ bắt cài APK.
// - "Để sau" ẩn trong phiên này (trừ khi server đặt forceUpdate).
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Rocket } from 'lucide-react'
import { APP_VERSION } from '../version'

const UPDATE_URL = 'https://noibo.canhdongvang.vn/api/app/update'

export default function AppUpdateButton() {
  const [offer, setOffer] = useState(null)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState(null)
  const [error, setError] = useState(false)
  const isNative = !!window.Capacitor?.isNativePlatform?.()
  const lastCheckRef = useRef(0)
  const downloadedRef = useRef(null) // { version, id } đã tải nền sẵn

  const check = useCallback(async () => {
    if (!isNative) return
    // Chống dồn dập focus/visibility (quay lại từ camera...) — tối đa
    // một lần kiểm tra mỗi 15 giây, vẫn đủ nhanh nhận bản mới.
    if (Date.now() - lastCheckRef.current < 15000) return
    lastCheckRef.current = Date.now()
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
        const snoozed = sessionStorage.getItem('gf_ota_snooze') === data.version
        if (!snoozed || data.forceUpdate) setOffer(data)
        // Tải nền sẵn một lần cho mỗi version để bấm cập nhật là xong ngay.
        if (downloadedRef.current?.version !== data.version) {
          downloadedRef.current = { version: data.version, id: null }
          import('@capgo/capacitor-updater')
            .then(({ CapacitorUpdater }) => CapacitorUpdater.download({
              url: data.url, version: data.version, checksum: data.checksum || undefined,
            }))
            .then(dl => { if (downloadedRef.current?.version === data.version) downloadedRef.current.id = dl.id })
            .catch(() => { downloadedRef.current = null })
        }
      }
    } catch { /* mất mạng: bỏ qua, lần kiểm tra sau */ }
  }, [isNative])

  useEffect(() => {
    check()
    const t = setInterval(check, 120000)
    const onVisible = () => { if (document.visibilityState === 'visible') check() }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onVisible)
    window.addEventListener('online', check)
    return () => {
      clearInterval(t)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', onVisible)
      window.removeEventListener('online', check)
    }
  }, [check])

  async function onUpdate() {
    if (!offer || busy) return
    setBusy(true); setError(false); setProgress(0)
    try {
      const { CapacitorUpdater } = await import('@capgo/capacitor-updater')
      try {
        await CapacitorUpdater.addListener('download', (e) => {
          if (typeof e?.percent === 'number') setProgress(Math.round(e.percent))
        })
      } catch { /* plugin cũ không có sự kiện tiến trình */ }
      const readyId = downloadedRef.current?.version === offer.version
        ? downloadedRef.current.id : null
      const dl = readyId ? { id: readyId } : await CapacitorUpdater.download({
        url: offer.url,
        version: offer.version,
        checksum: offer.checksum || undefined,
      })
      setProgress(100)
      await CapacitorUpdater.set({ id: dl.id })
      await CapacitorUpdater.reload()
    } catch {
      setBusy(false); setProgress(null); setError(true)
    }
  }

  function onLater() {
    if (offer) sessionStorage.setItem('gf_ota_snooze', offer.version)
    setOffer(null)
  }

  if (!offer) return null

  return (
    <div className="ota-overlay" role="dialog" aria-modal="true" aria-label="Có bản cập nhật mới">
      <style>{`
        .ota-overlay {
          position: fixed; inset: 0; z-index: 9999;
          background: rgba(15, 23, 42, 0.55);
          display: flex; align-items: flex-start; justify-content: center;
          padding: calc(52px + max(env(safe-area-inset-top, 0px), 30px) + 14px) 20px 20px;
        }
        .ota-card {
          background: #fff; border-radius: 16px; max-width: 340px; width: 100%;
          padding: 22px 20px 16px; text-align: center;
          animation: otaPulse 1.6s ease-in-out infinite;
        }
        @keyframes otaPulse {
          0%, 100% { box-shadow: 0 0 0 0 rgba(10, 91, 53, 0.35), 0 18px 50px rgba(15,23,42,0.3); }
          50% { box-shadow: 0 0 0 10px rgba(10, 91, 53, 0), 0 18px 50px rgba(15,23,42,0.3); }
        }
        .ota-badge-wrap { display: flex; align-items: center; justify-content: center; gap: 10px; margin-bottom: 12px; }
        .ota-badge {
          position: relative; width: 52px; height: 52px; border-radius: 50%;
          background: #0a5b35; color: #fff;
          display: flex; align-items: center; justify-content: center;
        }
        .ota-dot {
          position: absolute; top: 1px; right: 1px; width: 12px; height: 12px;
          border-radius: 50%; background: #22c55e; border: 2px solid #fff;
          animation: otaDot 1.2s ease-in-out infinite;
        }
        @keyframes otaDot { 0%,100% { transform: scale(1); opacity: 1; } 50% { transform: scale(1.35); opacity: 0.7; } }
        .ota-pill {
          background: #e7f2ec; color: #0a5b35; font-size: 11px; font-weight: 700;
          letter-spacing: 0.04em; padding: 4px 10px; border-radius: 999px;
        }
        .ota-title { font-size: 18px; font-weight: 700; color: #0f172a; margin: 0 0 16px; }
        .ota-notes { font-size: 13.5px; color: #64748b; line-height: 1.5; margin: 0 0 16px; }
        .ota-btn {
          width: 100%; height: 44px; border: none; border-radius: 10px;
          background: #0a5b35; color: #ffffff; font-size: 15px; font-weight: 600;
          cursor: pointer; animation: otaBtnPulse 1.6s ease-in-out infinite;
        }
        .ota-btn:active { background: #084729; }
        .ota-btn:disabled { opacity: 0.75; animation: none; }
        @keyframes otaBtnPulse {
          0%, 100% { box-shadow: 0 0 0 0 rgba(10, 91, 53, 0.4); }
          50% { box-shadow: 0 0 0 7px rgba(10, 91, 53, 0); }
        }
        .ota-later {
          margin-top: 10px; background: none; border: none; color: #64748b;
          font-size: 13.5px; cursor: pointer; padding: 6px 12px;
        }
        .ota-progress {
          height: 8px; border-radius: 999px; background: #e2e8f0;
          overflow: hidden; margin: 4px 0 12px;
        }
        .ota-progress-bar {
          height: 100%; background: #0a5b35; border-radius: 999px;
          transition: width 0.25s ease;
        }
        .ota-error { color: #dc2626; font-size: 13px; margin: 0 0 10px; }
      `}</style>
      <div className="ota-card">
        <div className="ota-badge-wrap">
          <div className="ota-badge"><Rocket size={26} /><span className="ota-dot" /></div>
          <span className="ota-pill">PHIÊN BẢN MỚI • v{offer.version}</span>
        </div>
        <h3 className="ota-title">Có bản cập nhật mới!</h3>
        {busy && (
          <>
            <div className="ota-progress">
              <div className="ota-progress-bar" style={{ width: `${progress ?? 0}%` }} />
            </div>
            <p className="ota-notes" style={{ marginBottom: 12 }}>
              Đang tải bản cập nhật...{progress != null ? ` ${progress}%` : ''}
            </p>
          </>
        )}
        {error && <p className="ota-error">Tải cập nhật chưa thành công. Kiểm tra mạng rồi thử lại.</p>}
        <button className="ota-btn" onClick={onUpdate} disabled={busy}>
          {busy ? 'Đang cập nhật...' : error ? 'Thử lại' : 'Cập nhật ngay'}
        </button>
        {!busy && !offer.forceUpdate && (
          <div><button className="ota-later" onClick={onLater}>Để sau</button></div>
        )}
      </div>
    </div>
  )
}
