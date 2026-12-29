// OTA chạy ngầm, không popup, không overlay che màn hình, không reload
// giữa chừng, không nút bấm:
// - Kiểm tra khi mở app/quay lại tiền cảnh/mạng trở lại/mỗi 5 phút.
//   Kiểm tra không có bản mới thì KHÔNG hiện gì (tránh phiền mỗi 5 phút).
// - Có bản mới: hiện pill MỜ nhỏ phía trên thanh điều hướng đáy
//   (pointer-events: none, không chặn thao tác) với % tải thật từ
//   listener 'download' của plugin Capgo; chưa có % thì spinner.
// - Tải xong: CapacitorUpdater.next() — áp dụng ở lần mở app kế tiếp,
//   pill báo ngắn rồi tự ẩn.
// - Chống loop: mỗi version chỉ tải một lần (ghi localStorage); nếu bundle
//   ghi sai version khiến server mời lại cùng version, máy không tải lại.
import { useCallback, useEffect, useRef, useState } from 'react'
import { APP_VERSION } from '../version'

const UPDATE_URL = 'https://noibo.canhdongvang.vn/api/app/update'
const PENDING_KEY = 'gf_ota_pending'

const pillStyle = {
  position: 'fixed',
  left: '50%',
  transform: 'translateX(-50%)',
  bottom: 'calc(env(safe-area-inset-bottom, 0px) + 84px)',
  zIndex: 9990,
  pointerEvents: 'none',
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  maxWidth: 'calc(100vw - 32px)',
  padding: '7px 12px',
  borderRadius: 999,
  background: 'rgba(10, 91, 53, 0.72)',
  backdropFilter: 'blur(6px)',
  WebkitBackdropFilter: 'blur(6px)',
  color: 'rgba(255, 255, 255, 0.95)',
  fontSize: 12,
  lineHeight: 1.35,
  whiteSpace: 'nowrap',
  boxShadow: '0 2px 10px rgba(0, 0, 0, 0.18)',
}

export default function AppUpdateButton() {
  const isNative = !!window.Capacitor?.isNativePlatform?.()
  const lastCheckRef = useRef(0)
  const busyRef = useRef(false)
  const hideTimerRef = useRef(null)
  // null = ẩn. { phase: 'downloading'|'ready', version, percent: number|null }
  const [status, setStatus] = useState(null)

  const scheduleHide = useCallback((ms) => {
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current)
    hideTimerRef.current = setTimeout(() => setStatus(null), ms)
  }, [])

  const check = useCallback(async () => {
    if (!isNative || busyRef.current) return
    if (Date.now() - lastCheckRef.current < 60000) return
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
      if (!data?.version || !data?.url || data.version.localeCompare(APP_VERSION, 'en', { numeric: true }) <= 0) return
      try {
        if (localStorage.getItem(PENDING_KEY) === data.version) return
      } catch { /* noop */ }
      busyRef.current = true
      let progressHandle = null
      try {
        const { CapacitorUpdater } = await import('@capgo/capacitor-updater')
        // Chỉ từ lúc bắt đầu tải bản mới mới hiện indicator mờ.
        if (hideTimerRef.current) clearTimeout(hideTimerRef.current)
        setStatus({ phase: 'downloading', version: data.version, percent: null })
        try {
          // % thật từ plugin (DownloadEvent.percent 0–100), không tự bịa.
          progressHandle = await CapacitorUpdater.addListener('download', (ev) => {
            const p = Number(ev?.percent)
            if (Number.isFinite(p)) {
              setStatus((s) => (s?.phase === 'downloading'
                ? { ...s, percent: Math.max(0, Math.min(100, Math.round(p))) }
                : s))
            }
          })
        } catch { /* plugin cũ không có listener: giữ spinner + chữ giai đoạn */ }
        const dl = await CapacitorUpdater.download({
          url: data.url, version: data.version, checksum: data.checksum || undefined,
        })
        // next(): áp dụng lần mở app sau, không reload/crash giữa chừng.
        if (typeof CapacitorUpdater.next === 'function') {
          await CapacitorUpdater.next({ id: dl.id })
        }
        try { localStorage.setItem(PENDING_KEY, data.version) } catch { /* noop */ }
        setStatus({ phase: 'ready', version: data.version, percent: 100 })
        scheduleHide(6000)
      } catch {
        // Tải lỗi: ẩn indicator, lần kiểm tra sau thử lại, im lặng.
        setStatus(null)
      } finally {
        try { await progressHandle?.remove?.() } catch { /* noop */ }
      }
      busyRef.current = false
    } catch { /* mất mạng: bỏ qua */ }
  }, [isNative, scheduleHide])

  useEffect(() => {
    check()
    const t = setInterval(check, 300000)
    const onVisible = () => { if (document.visibilityState === 'visible') check() }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('online', check)
    return () => {
      clearInterval(t)
      if (hideTimerRef.current) clearTimeout(hideTimerRef.current)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('online', check)
    }
  }, [check])

  if (!status) return null

  const downloading = status.phase === 'downloading'
  const label = downloading
    ? `Đang tải bản mới ${status.version}${status.percent != null ? ` · ${status.percent}%` : '…'}`
    : `Đã tải bản ${status.version} · mở lại app để áp dụng`

  return (
    <div role="status" aria-live="polite" style={pillStyle}>
      <style>{`
        @keyframes gf-ota-spin { to { transform: rotate(360deg); } }
        .gf-ota-spinner {
          width: 12px; height: 12px; flex: none; border-radius: 50%;
          border: 2px solid rgba(255,255,255,0.35);
          border-top-color: rgba(255,255,255,0.95);
          animation: gf-ota-spin 0.9s linear infinite;
        }
        @media (prefers-reduced-motion: reduce) {
          .gf-ota-spinner { animation: none; }
        }
      `}</style>
      {downloading && status.percent == null && <span className="gf-ota-spinner" aria-hidden="true" />}
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{label}</span>
      {downloading && status.percent != null && (
        <span aria-hidden="true" style={{
          width: 44, height: 3, flex: 'none', borderRadius: 999,
          background: 'rgba(255,255,255,0.3)', overflow: 'hidden',
        }}>
          <span style={{
            display: 'block', height: '100%', width: `${status.percent}%`,
            background: 'rgba(255,255,255,0.95)', borderRadius: 999,
            transition: 'width 0.3s ease',
          }} />
        </span>
      )}
    </div>
  )
}
