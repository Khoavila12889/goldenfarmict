import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  Activity, Archive, Bot, Download, Image as ImageIcon, KeyRound,
  MapPin, MonitorOff, Satellite, ScanFace, CheckCircle2, XCircle, Play, Plus, Radio, RotateCcw, Save, Search, Settings, Shield, Square, Trash2, Upload, Video, Volume2, Zap,
} from 'lucide-react'
import {
  apiUrl, exportGpsSummaryCsv, getAiLlmAnalytics, getAiLlmSettings, getAppChatSounds, getDesktopGate, getGpsSummary,
  getLoginBackground, resetAppChatSound, resetLoginBackground, saveAiLlmSettings, saveAppCallVideoQuality, saveDesktopGate,
  getDeviceProbe, runDeviceProbe, testAiLlmSettings, uploadAppChatSound, uploadLoginBackground,
  adminGetFaceTemplateRequests, adminApproveFaceTemplateRequest, adminRejectFaceTemplateRequest, adminGetFaceTemplateStatus,
} from '../services/api'
import { syncServerDefaultSounds } from '../services/chatSounds'
import { getSatelliteDiagnostics, logSatelliteStatus, probeInternal, probeSatelliteHealth } from '../services/satellite'
import { APP_VERSION } from '../version'
import { VIDEO_QUALITY_PRESETS } from '../components/callMedia'
import './AdminSettings.css'

const PermissionsPage = lazy(() => import('./Permissions'))
const AdminBackupsPage = lazy(() => import('./AdminBackups'))
const MonitorPage = lazy(() => import('./MonitorPage'))

// ─── Cấu trúc tab trong module Cài đặt (/admin/settings?tab=...) ──
// Admin thấy đủ các tab; người có attendance.can_edit chỉ thấy tab Chấm công.
// 1.0.322 anh chốt: Cài đặt -> Chấm công là MODULE ĐẦY ĐỦ — mọi cài đặt
// chấm công gom về đây (duyệt + dữ liệu xác thực tìm theo tên/mã NV,
// tổng hợp GPS, cài đặt ca/địa điểm/GPS & Firebase, vệ tinh GPS + Lương).
// Link cũ ?tab=gps và ?tab=satellite tự chuyển sang ?tab=cham-cong.
// Mỗi tab chỉ mount khi đang mở để tránh gọi API thừa và dừng polling Giám sát khi rời tab.
const SETTINGS_TABS = [
  { key: 'login-bg', label: 'Nền đăng nhập', icon: ImageIcon, adminOnly: true },
  { key: 'desktop-gate', label: 'Tạm tắt giao diện desktop PC', icon: MonitorOff, adminOnly: true },
  { key: 'chat-sounds', label: 'Âm thanh & Cuộc gọi', icon: Volume2, adminOnly: true },
  { key: 'ai-llm', label: 'Trợ lý AI (LLM)', icon: Bot, adminOnly: true },
  { key: 'cham-cong', label: 'Chấm công', icon: MapPin, adminOnly: false },
  { key: 'permissions', label: 'Phân quyền', icon: Shield, adminOnly: true, embedded: true },
  { key: 'backups', label: 'Backup dữ liệu', icon: Archive, adminOnly: true, embedded: true },
  { key: 'monitor', label: 'Giám sát', icon: Activity, adminOnly: true, embedded: true },
  { key: 'device-probe', label: 'Kiểm tra thiết bị', icon: Radio, adminOnly: true },
]

const VARIANTS = [
  {
    key: 'desktop',
    label: 'Nền Desktop (ngang)',
    hint: 'Ảnh ngang, gợi ý 1920×1080 trở lên. Áp dụng cho web/máy tính.',
    defaultSrc: '/assets/backgroud.webp',
    defaultLabel: 'Mặc định: nền 2026',
  },
  {
    key: 'mobile',
    label: 'Nền Mobile (dọc)',
    hint: 'Ảnh dọc, gợi ý 1080×1920. Áp dụng cho điện thoại/app.',
    defaultSrc: '/assets/backgroud-2027.webp',
    defaultLabel: 'Mặc định: nền 2027 Đinh Mùi',
  },
]

const LLM_PROVIDERS = [
  {
    key: 'goldenfarm', label: 'GoldenFarm Gateway (9Router)',
    hint: 'Gateway LLM nội bộ Golden Farm (api.goldenfarm.com.vn). Dùng key 9Router, model mặc định ag/gemini-3-flash.',
    models: ['ag/gemini-3-flash'],
  },
  {
    key: 'google', label: 'Google Gemini',
    hint: 'API key lấy ở Google AI Studio (aistudio.google.com → Get API key).',
    models: ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.5-pro'],
  },
  {
    key: 'openai', label: 'ChatGPT (OpenAI)',
    hint: 'API key lấy ở OpenAI Platform (platform.openai.com → API keys). Có thể dùng gateway tương thích OpenAI qua Base URL.',
    models: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini'],
  },
]

const GPS_STATE_LABEL = {
  open: 'Đang trong ca', closed: 'Đã ra', missing_checkout: 'Thiếu check-out',
}

const errorText = (error, fallback) =>
  typeof error?.response?.data?.detail === 'string' ? error.response.data.detail : fallback

const fmtDate = stamp => {
  if (!stamp) return ''
  let date = null
  if (typeof stamp === 'string' && /^\d{14}/.test(stamp)) {
    const [y, mo, d, h, mi] = [
      stamp.slice(0, 4), stamp.slice(4, 6), stamp.slice(6, 8),
      stamp.slice(8, 10), stamp.slice(10, 12),
    ]
    date = new Date(Date.UTC(+y, +mo - 1, +d, +h, +mi))
  } else {
    date = new Date(stamp)
  }
  if (!date || Number.isNaN(date.getTime())) return ''
  return date.toLocaleString('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh', day: '2-digit', month: '2-digit',
    year: 'numeric', hour: '2-digit', minute: '2-digit',
  })
}

const vnToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })

const fmtVnTime = iso => iso ? new Date(iso).toLocaleString('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh', day: '2-digit', month: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit',
}) : '—'

function readStoredPermissions() {
  try {
    return JSON.parse(sessionStorage.getItem('user_permissions') || '{}')
  } catch {
    return {}
  }
}

// ─── Tab 1: Nền màn hình đăng nhập ─────────────────────────────────
function LoginBackgroundPanel() {
  const [bg, setBg] = useState(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const fileRefs = { desktop: useRef(null), mobile: useRef(null) }

  const refresh = async () => setBg((await getLoginBackground()).data?.data || {})
  useEffect(() => {
    refresh().catch(() => setError('Không tải được cấu hình nền đăng nhập.'))
  }, [])

  const upload = variant => async event => {
    const file = event.target.files?.[0]; event.target.value = ''; if (!file) return
    if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return setError('Chỉ chấp nhận ảnh JPG, PNG hoặc WebP.')
    if (file.size > 12 * 1024 * 1024) return setError('Ảnh tối đa 12 MB.')
    setBusy(variant); setError(''); setMessage('')
    try {
      await uploadLoginBackground(variant, file)
      await refresh()
      setMessage(`Đã thay ${variant === 'desktop' ? 'nền Desktop' : 'nền Mobile'}. Mọi máy mở trang đăng nhập sẽ thấy nền mới ngay.`)
    } catch (err) {
      setError(errorText(err, 'Không thể tải ảnh nền.'))
    } finally {
      setBusy('')
    }
  }

  const reset = async variant => {
    if (!confirm(`Đặt lại ${variant === 'desktop' ? 'nền Desktop' : 'nền Mobile'} về ảnh mặc định? Ảnh hiện tại được sao lưu trên server.`)) return
    setBusy(variant); setError(''); setMessage('')
    try {
      await resetLoginBackground(variant)
      await refresh()
      setMessage('Đã đặt lại nền mặc định.')
    } catch (err) {
      setError(errorText(err, 'Không thể đặt lại nền mặc định.'))
    } finally {
      setBusy('')
    }
  }

  return (
    <section className="settings-panel">
      <h2><ImageIcon size={18} /> Nền màn hình đăng nhập</h2>
      <p className="settings-note">
        Tải ảnh riêng cho Desktop và Mobile. Ảnh tự nén WebP vừa màn hình để đăng nhập tải nhanh;
        ảnh cũ tự sao lưu trên server trước khi thay.
      </p>
      {error && <div className="settings-error">{error}</div>}
      {message && <div className="settings-ok">{message}</div>}
      <div className="login-bg-grid">
        {VARIANTS.map(item => {
          const info = bg?.[item.key]
          const custom = !!info?.custom
          return (
            <div className="login-bg-card" key={item.key}>
              <div className={`login-bg-preview ${item.key}`}>
                <img src={custom ? apiUrl(info.url) : item.defaultSrc} alt={item.label} />
                <span className="login-bg-badge">{custom ? 'Ảnh admin tải' : item.defaultLabel}</span>
              </div>
              <strong>{item.label}</strong>
              <small>{item.hint}</small>
              {custom && (
                <small>
                  {info.width}×{info.height} · {Math.ceil((info.size || 0) / 1024)} KB
                  {info.updated_at ? ` · cập nhật ${fmtDate(info.updated_at)}` : ''}
                  {info.updated_by ? ` bởi ${info.updated_by}` : ''}
                </small>
              )}
              <div className="login-bg-actions">
                <button
                  type="button"
                  className="primary"
                  onClick={() => fileRefs[item.key].current?.click()}
                  disabled={!!busy || !bg}
                >
                  <Upload size={16} /> {busy === item.key ? 'Đang tải...' : 'Tải ảnh lên'}
                </button>
                <input
                  ref={fileRefs[item.key]}
                  hidden
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={upload(item.key)}
                />
                {custom && (
                  <button type="button" onClick={() => reset(item.key)} disabled={!!busy}>
                    <RotateCcw size={16} /> Mặc định
                  </button>
                )}
              </div>
            </div>
          )
        })}
      </div>

    </section>
  )
}

// ─── Tab: Tạm tắt giao diện Desktop PC (triển khai cài APK) ───────
// Bật: desktop web hiện màn hình chờ kiểu 404 + link tải APK chốt.
// Điện thoại/APK/PWA và API vẫn dùng bình thường để admin tắt lại.
function DesktopGatePanel() {
  const [gate, setGate] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  const refresh = async () => setGate((await getDesktopGate()).data?.data || {})
  useEffect(() => {
    refresh().catch(() => setError('Không tải được trạng thái giao diện Desktop PC.'))
  }, [])

  const toggle = async next => {
    if (next && !confirm('Tạm tắt giao diện Desktop PC?\n\nMáy tính mở web sẽ thấy màn hình chờ và link tải APK. Điện thoại/app vẫn dùng bình thường để anh tắt lại tại đây.')) return
    setBusy(true); setError(''); setMessage('')
    try {
      const res = await saveDesktopGate(next)
      setGate(res.data?.data || { enabled: next })
      setMessage(next
        ? 'Đã BẬT tạm tắt Desktop PC. Máy tính mở web sẽ thấy màn hình chờ + link tải APK trong tối đa 10 giây.'
        : 'Đã TẮT chế độ chờ. Giao diện Desktop PC mở lại bình thường trong tối đa 10 giây.')
    } catch (err) {
      setError(errorText(err, 'Không lưu được trạng thái Desktop PC.'))
    } finally {
      setBusy(false)
    }
  }

  const enabled = !!gate?.enabled
  const apkUrl = apiUrl(gate?.apk_url || '/api/app/apk')

  return (
    <section className="settings-panel">
      <h2><MonitorOff size={18} /> Tạm tắt giao diện desktop PC</h2>
      <p className="settings-note">
        Dùng trong lúc cho mọi người cài APK: bật lên thì máy tính mở web chỉ thấy
        màn hình chờ “Vui lòng chờ tải trang” kèm link tải APK. Điện thoại, app
        GoldenFarm ICT và PWA vẫn hoạt động bình thường để anh vào đây tắt lại.
      </p>
      {error && <div className="settings-error">{error}</div>}
      {message && <div className="settings-ok">{message}</div>}

      <div className={`desktop-gate-box${enabled ? ' on' : ''}`}>
        <div className="desktop-gate-state">
          <strong>{gate ? (enabled ? 'Đang TẠM TẮT Desktop PC' : 'Desktop PC đang mở bình thường') : 'Đang tải trạng thái…'}</strong>
          <small>
            {gate?.updated_at
              ? `Cập nhật ${fmtDate(gate.updated_at)}${gate.updated_by ? ` bởi ${gate.updated_by}` : ''}`
              : 'Chưa từng bật chế độ này.'}
          </small>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-label="Tạm tắt giao diện desktop PC"
          className={`desktop-gate-switch${enabled ? ' on' : ''}`}
          disabled={!gate || busy}
          onClick={() => toggle(!enabled)}
        >
          <span />
        </button>
      </div>

      <div className="login-bg-actions">
        <a className="desktop-gate-apk" href={apkUrl}>
          <Download size={16} /> Tải APK{gate?.apk_version_name ? ` ${gate.apk_version_name}` : ''} chốt
        </a>
      </div>
      <p className="settings-note desktop-gate-link">{apkUrl}</p>
      <p className="settings-note">
        Cho riêng một số nhân viên vào desktop qua <strong>noibo.canhdongvang.vn/admin</strong> khi gate đang bật:
        vào <strong>Cài đặt → Phân quyền → Vào Desktop PC</strong> để bật/tắt từng người
        {Array.isArray(gate?.allowed_user_codes) ? ` (đang cho phép ${gate.allowed_user_codes.length} nhân viên)` : ''}.
      </p>
    </section>
  )
}

// ─── Tab: Âm thanh thông báo & Nhạc chuông mặc định toàn hệ thống ──
const SOUND_SLOTS = [
  {
    key: 'message',
    label: 'Âm thông báo tin nhắn mới (Mặc định)',
    hint: 'Phát khi nhân sự nhận tin nhắn Chat mới. Chấp nhận .mp3, .wav, .ogg, .m4a (tối đa 5 MB).',
    defaultSrc: '/sounds/message-default.mp3',
    defaultLabel: 'Mặc định: GoldenFarm Chime (.mp3)',
  },
  {
    key: 'ringtone',
    label: 'Nhạc chuông cuộc gọi đến (Mặc định)',
    hint: 'Phát lặp lại khi có cuộc gọi thoại/video đến. Chấp nhận .mp3, .wav, .ogg, .m4a (tối đa 5 MB).',
    defaultSrc: '/sounds/ringtone-default.mp3',
    defaultLabel: 'Mặc định: GoldenFarm Ringtone (.mp3)',
  },
]

function ChatSoundsPanel() {
  const [meta, setMeta] = useState({})
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState(null)
  const [playing, setPlaying] = useState('')
  const [videoQuality, setVideoQuality] = useState('medium')
  const audioRef = useRef(null)
  const fileRefs = useRef({})

  const stopAudio = () => {
    if (audioRef.current) {
      try { audioRef.current.pause(); audioRef.current.currentTime = 0 } catch { /* noop */ }
      audioRef.current = null
    }
    setPlaying('')
  }

  const refresh = () => {
    getAppChatSounds()
      .then(res => {
        const d = res.data?.data || {}
        setMeta(d)
        if (d.video_quality && VIDEO_QUALITY_PRESETS[d.video_quality]) {
          setVideoQuality(d.video_quality)
        }
      })
      .catch(() => {})
  }

  const onSelectVideoQuality = async (qId) => {
    setBusy('video_quality')
    setNotice(null)
    try {
      await saveAppCallVideoQuality(qId)
      setVideoQuality(qId)
      await syncServerDefaultSounds()
      const preset = VIDEO_QUALITY_PRESETS[qId]
      setNotice({ type: 'ok', text: `Đã đặt chất lượng gọi Video mặc định: ${preset.label} — ${preset.resolution} @ ${preset.fps}fps (${preset.bitrateLabel}).` })
    } catch (err) {
      setNotice({ type: 'error', text: err.response?.data?.detail || 'Lưu chất lượng video thất bại.' })
    } finally {
      setBusy('')
    }
  }

  useEffect(() => {
    refresh()
    return () => stopAudio()
  }, [])

  const onPlayToggle = (slot) => {
    if (playing === slot.key) {
      stopAudio()
      return
    }
    stopAudio()
    const info = meta[slot.key] || {}
    const src = info.custom && info.url ? apiUrl(info.url) : slot.defaultSrc
    try {
      const a = new Audio(src)
      a.loop = slot.key === 'ringtone'
      a.volume = 0.85
      a.onended = () => setPlaying(p => (p === slot.key ? '' : p))
      audioRef.current = a
      setPlaying(slot.key)
      a.play().catch(() => {
        setNotice({ type: 'error', text: 'Trình duyệt chặn tự phát âm thanh — hãy thử bấm lại.' })
        setPlaying('')
      })
    } catch {
      setNotice({ type: 'error', text: 'Không thể phát file âm thanh này.' })
    }
  }

  const onPickFile = async (kind, e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    stopAudio()
    setBusy(kind)
    setNotice(null)
    try {
      const res = await uploadAppChatSound(kind, file)
      setMeta(prev => ({ ...prev, [kind]: res.data?.data }))
      await syncServerDefaultSounds()
      setNotice({ type: 'ok', text: `Đã tải lên & thay thế ${kind === 'ringtone' ? 'nhạc chuông cuộc gọi' : 'âm thông báo tin nhắn'} mặc định cho toàn công ty.` })
    } catch (err) {
      setNotice({ type: 'error', text: err.response?.data?.detail || 'Tải lên file âm thanh thất bại.' })
    } finally {
      setBusy('')
    }
  }

  const onReset = async (kind) => {
    if (!window.confirm('Khôi phục về âm thanh mặc định của hệ thống?')) return
    stopAudio()
    setBusy(kind)
    setNotice(null)
    try {
      const res = await resetAppChatSound(kind)
      setMeta(prev => ({ ...prev, [kind]: res.data?.data }))
      await syncServerDefaultSounds()
      setNotice({ type: 'ok', text: 'Đã khôi phục về âm thanh mặc định.' })
    } catch (err) {
      setNotice({ type: 'error', text: err.response?.data?.detail || 'Khôi phục thất bại.' })
    } finally {
      setBusy('')
    }
  }

  return (
    <section className="settings-panel">
      <div className="settings-panel-head">
        <h2><Volume2 size={18} /> Âm thanh thông báo &amp; Nhạc chuông mặc định</h2>
        <p>Tải file <code>.mp3 / .wav / .ogg / .m4a</code> lên để thay thế âm thanh mặc định cho toàn bộ nhân sự trên Web &amp; App (không cần build lại).</p>
      </div>
      {notice && (
        <div className={`settings-notice ${notice.type}`} role="status">{notice.text}</div>
      )}
      <div className="login-bg-grid">
        {SOUND_SLOTS.map(slot => {
          const info = meta[slot.key] || {}
          const custom = Boolean(info.custom && info.url)
          const isPlaying = playing === slot.key
          return (
            <div className="login-bg-card" key={slot.key}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 8 }}>
                <strong style={{ fontSize: 15, color: '#0f172a' }}>{slot.label}</strong>
                <span className="login-bg-badge" style={{ position: 'static' }}>
                  {custom ? 'File Admin tải lên' : slot.defaultLabel}
                </span>
              </div>
              <p style={{ margin: '0 0 10px 0', fontSize: 13, color: '#64748b' }}>{slot.hint}</p>
              <div style={{ fontSize: 12.5, color: '#334155', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 8, padding: '8px 10px', marginBottom: 12 }}>
                {custom ? (
                  <>
                    <div><strong>File hiện tại:</strong> {info.original_name || `${slot.key}${info.ext || '.mp3'}`}</div>
                    <div style={{ color: '#64748b', marginTop: 2 }}>
                      Dung lượng: {info.size ? `${Math.max(1, Math.round(info.size / 1024))} KB` : '--'}
                      {info.updated_by ? ` · Cập nhật bởi ${info.updated_by}` : ''}
                    </div>
                  </>
                ) : (
                  <div>Đang sử dụng file mẫu tích hợp: <code>{slot.defaultSrc}</code></div>
                )}
              </div>
              <input
                ref={el => { fileRefs.current[slot.key] = el }}
                type="file"
                accept="audio/mpeg,audio/mp3,audio/wav,audio/ogg,audio/mp4,audio/x-m4a,audio/*"
                style={{ display: 'none' }}
                onChange={e => onPickFile(slot.key, e)}
              />
              <div className="login-bg-actions">
                <button
                  type="button"
                  className="settings-btn"
                  onClick={() => onPlayToggle(slot)}
                >
                  {isPlaying ? <><Square size={14} /> Dừng nghe</> : <><Play size={14} /> Nghe thử</>}
                </button>
                <button
                  type="button"
                  className="settings-btn primary"
                  disabled={busy === slot.key}
                  onClick={() => fileRefs.current[slot.key]?.click()}
                >
                  <Upload size={14} /> {busy === slot.key ? 'Đang tải lên…' : (custom ? 'Thay file khác' : 'Tải file lên & thay thế')}
                </button>
                {custom && (
                  <button
                    type="button"
                    className="settings-btn danger"
                    disabled={busy === slot.key}
                    onClick={() => onReset(slot.key)}
                  >
                    <RotateCcw size={14} /> Mặc định
                  </button>
                )}
              </div>
            </div>
          )
        })}
      </div>

      {/* Chất lượng gọi Video mặc định toàn hệ thống */}
      <div style={{ marginTop: 22, paddingTop: 18, borderTop: '1px solid #e2e8f0' }}>
        <div className="settings-panel-head" style={{ marginBottom: 12 }}>
          <h2 style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Video size={18} /> Chất lượng gọi Video mặc định (toàn hệ thống)
          </h2>
          <p>Chọn mức độ phân giải &amp; khung hình mặc định cho tất cả cuộc gọi Video. Nhân sự vẫn có thể tuỳ chỉnh riêng trên máy của mình trong Cài đặt Chat.</p>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
          {Object.values(VIDEO_QUALITY_PRESETS).map(preset => {
            const active = videoQuality === preset.id
            return (
              <button
                key={preset.id}
                type="button"
                disabled={busy === 'video_quality'}
                onClick={() => onSelectVideoQuality(preset.id)}
                style={{
                  textAlign: 'left',
                  padding: '14px 16px',
                  borderRadius: 12,
                  border: active ? '2px solid #0a5b35' : '1px solid #cbd5e1',
                  background: active ? '#f0fdf4' : '#ffffff',
                  cursor: 'pointer',
                  transition: 'all 0.15s ease',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 6 }}>
                  <strong style={{ fontSize: 14.5, color: active ? '#0a5b35' : '#0f172a' }}>{preset.label}</strong>
                  {active && (
                    <span style={{ fontSize: 11, fontWeight: 700, padding: '2px 8px', borderRadius: 999, background: '#0a5b35', color: '#fff' }}>
                      Đang chọn
                    </span>
                  )}
                </div>
                <div style={{ fontSize: 13, fontWeight: 600, color: '#1e293b', marginBottom: 4 }}>
                  {preset.resolution} · {preset.fps} fps · {preset.bitrateLabel}
                </div>
                <div style={{ fontSize: 12, color: '#64748b', lineHeight: 1.45 }}>{preset.desc}</div>
              </button>
            )
          })}
        </div>
      </div>
    </section>
  )
}

// ─── Tab 2: Trợ lý AI (LLM) ────────────────────────────────────────
function buildLlmForm(data) {
  return {
    enabled: !!data.enabled,
    company_scope_enabled: data.company_scope_enabled !== false,
    company_scope_refusal: data.company_scope_refusal || '',
    provider: data.provider || 'goldenfarm',
    temperature: data.temperature ?? 0.2,
    timeout_seconds: data.timeout_seconds ?? 30,
    hourly_limit: data.hourly_limit ?? 60,
    extra_instructions: data.extra_instructions || '',
    suggestions: (data.suggestions || []).map(item => ({
      id: item.id || '', label: item.label || '', question: item.question || '',
      departments: item.departments || [], sort_order: item.sort_order ?? 0,
      enabled: item.enabled !== false, icon: item.icon || 'sparkles',
    })),
    providers: Object.fromEntries(LLM_PROVIDERS.map(item => [item.key, {
      model: data.providers?.[item.key]?.model || '',
      base_url: data.providers?.[item.key]?.base_url || '',
      api_key: '',
      clear_key: false,
    }])),
  }
}

function AiAnalyticsPanel() {
  const [days, setDays] = useState(30)
  const [stats, setStats] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const load = async (nextDays = days) => {
    setBusy(true); setError('')
    try {
      const res = await getAiLlmAnalytics(nextDays)
      setStats(res.data?.data || null)
    } catch (err) {
      setError(errorText(err, 'Không tải được thống kê Trợ lý AI.'))
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => { load(30) }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const changeDays = d => { setDays(d); load(d) }
  const t = stats?.totals || {}
  const kpis = [
    ['Lượt hỏi', t.questions ?? 0],
    ['Phiên chat', t.conversations ?? 0],
    ['Người dùng', t.active_users ?? 0],
    ['Hài lòng (👍)', t.satisfaction_pct != null ? `${t.satisfaction_pct}%` : '—'],
    ['LLM / Fallback', `${t.llm_used ?? 0} / ${t.llm_fallback ?? 0}`],
    ['Đoạn RAG', (t.indexed_chunks ?? 0).toLocaleString('vi-VN')],
  ]

  return (
    <section className="settings-panel">
      <div className="settings-panel-head">
        <h2><Activity size={18} /> Thống kê vận hành Trợ lý AI</h2>
        <div className="login-bg-actions" style={{ marginTop: 0 }}>
          {[7, 30].map(d => (
            <button
              key={d}
              type="button"
              className={days === d ? 'primary' : ''}
              onClick={() => changeDays(d)}
              disabled={busy}
            >
              {d} ngày
            </button>
          ))}
        </div>
      </div>
      <p className="settings-note">
        Số liệu tổng hợp hoạt động Trợ lý Golden Farm (không hiển thị nội dung câu hỏi cá nhân).
        Đã lập chỉ mục {(t.indexed_files ?? 0).toLocaleString('vi-VN')} tài liệu · {(t.indexed_chunks ?? 0).toLocaleString('vi-VN')} đoạn trích dẫn RAG.
      </p>
      {error && <div className="settings-error">{error}</div>}
      {stats && (
        <>
          <div className="ai-analytics-kpis">
            {kpis.map(([label, val]) => (
              <div className="gps-kpi" key={label}>
                <strong>{val}</strong>
                <span>{label}</span>
              </div>
            ))}
          </div>
          <div className="gps-groups ai-analytics-groups">
            <div className="gps-group">
              <h3>Theo phòng ban ({days} ngày)</h3>
              {(stats.by_department || []).length === 0 && <p className="settings-note">Chưa có dữ liệu.</p>}
              {(stats.by_department || []).map(r => (
                <div className="gps-group-row" key={r.department}>
                  <span>{r.department}</span>
                  <small>{r.questions} lượt hỏi · {r.users} nhân viên</small>
                </div>
              ))}
            </div>
            <div className="gps-group">
              <h3>Xu hướng 7 ngày gần nhất</h3>
              {(stats.by_day || []).length === 0 && <p className="settings-note">Chưa có dữ liệu.</p>}
              {(stats.by_day || []).map(r => (
                <div className="gps-group-row" key={r.day}>
                  <span>Ngày {r.day}</span>
                  <small>{r.questions} lượt hỏi · {r.users} nhân viên</small>
                </div>
              ))}
            </div>
          </div>
        </>
      )}
    </section>
  )
}

function AiLlmSettings() {
  const [cfg, setCfg] = useState(null)
  const [form, setForm] = useState(null)
  const [savedSnapshot, setSavedSnapshot] = useState('')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  const apply = data => {
    const nextForm = buildLlmForm(data)
    setCfg(data)
    setForm(nextForm)
    setSavedSnapshot(JSON.stringify(nextForm))
  }

  useEffect(() => {
    getAiLlmSettings()
      .then(res => apply(res.data?.data || {}))
      .catch(() => setError('Không tải được cấu hình Trợ lý AI.'))
  }, [])

  const isDirty = useMemo(
    () => !!form && savedSnapshot !== '' && JSON.stringify(form) !== savedSnapshot,
    [form, savedSnapshot],
  )

  if (!form) {
    return (
      <section className="settings-panel">
        <h2><Bot size={18} /> Trợ lý AI (LLM)</h2>
        {error ? <div className="settings-error">{error}</div> : <p className="settings-note">Đang tải cấu hình…</p>}
      </section>
    )
  }

  const setProviderField = (provider, field, value) => setForm(f => {
    const next = { ...f.providers[provider], [field]: value }
    if (field === 'api_key' && value) next.clear_key = false
    if (field === 'clear_key' && value) next.api_key = ''
    return { ...f, providers: { ...f.providers, [provider]: next } }
  })

  const validate = () => {
    const temp = Number(form.temperature)
    const timeout = Number(form.timeout_seconds)
    const limit = Number(form.hourly_limit)
    if (!Number.isFinite(temp) || temp < 0 || temp > 1) {
      return 'Độ sáng tạo (temperature) phải nằm trong khoảng 0 đến 1.'
    }
    if (!Number.isFinite(timeout) || timeout < 5 || timeout > 60) {
      return 'Thời gian chờ tối đa phải từ 5 đến 60 giây.'
    }
    if (!Number.isFinite(limit) || limit < 1 || limit > 600) {
      return 'Hạn mức mỗi người/giờ phải từ 1 đến 600.'
    }
    const seen = new Set()
    for (const item of form.suggestions || []) {
      if (!item.label.trim() || item.label.trim().length > 80) {
        return 'Nhãn gợi ý phải từ 1 đến 80 ký tự.'
      }
      if (!item.question.trim() || item.question.trim().length > 300) {
        return 'Câu hỏi gợi ý phải từ 1 đến 300 ký tự.'
      }
      const key = `${item.label.trim().toLowerCase()}|${item.question.trim().toLowerCase()}|${[...item.departments].sort().join(',')}`
      if (seen.has(key)) return `Gợi ý bị trùng: ${item.label}`
      seen.add(key)
    }
    return ''
  }

  const payload = () => ({
    enabled: form.enabled,
    company_scope_enabled: form.company_scope_enabled,
    company_scope_refusal: form.company_scope_refusal,
    provider: form.provider,
    temperature: Number(form.temperature),
    timeout_seconds: Math.round(Number(form.timeout_seconds)),
    hourly_limit: Math.round(Number(form.hourly_limit)),
    extra_instructions: form.extra_instructions,
    suggestions: form.suggestions,
    providers: form.providers,
  })

  const save = async () => {
    const invalid = validate()
    if (invalid) return setError(invalid)
    setBusy('save'); setError(''); setMessage('')
    try {
      const res = await saveAiLlmSettings(payload())
      apply(res.data?.data?.config || res.data?.data || {})
      setMessage('Đã lưu cấu hình LLM. Trợ lý AI áp dụng ngay, không cần cập nhật app.')
    } catch (err) {
      setError(errorText(err, 'Không lưu được cấu hình LLM.'))
    } finally {
      setBusy('')
    }
  }

  const test = async () => {
    const invalid = validate()
    if (invalid) return setError(invalid)
    setBusy('test'); setError(''); setMessage('')
    try {
      const res = await testAiLlmSettings(payload())
      const data = res.data?.data
      apply(data?.config || data || {})
      if (data?.test?.ok) {
        setMessage(`Kết nối OK (${data.test.provider} · ${data.test.model}): ${data.test.message}`)
      } else {
        setError(`Kết nối chưa được (${data?.test?.provider || ''} · ${data?.test?.model || ''}): ${data?.test?.message || 'lỗi không rõ'}`)
      }
    } catch (err) {
      setError(errorText(err, 'Không kiểm tra được kết nối LLM.'))
    } finally {
      setBusy('')
    }
  }

  const setSuggestion = (index, field, value) => setForm(f => ({
    ...f,
    suggestions: f.suggestions.map((item, i) =>
      i === index ? { ...item, [field]: value } : item),
  }))
  const toggleSuggestionDept = (index, dept) => setForm(f => ({
    ...f,
    suggestions: f.suggestions.map((item, i) => {
      if (i !== index) return item
      const departments = item.departments.includes(dept)
        ? item.departments.filter(d => d !== dept)
        : [...item.departments, dept]
      return { ...item, departments }
    }),
  }))
  const addSuggestion = () => setForm(f => ({
    ...f,
    suggestions: [...f.suggestions, {
      id: '', label: '', question: '', departments: [],
      sort_order: (f.suggestions.length + 1) * 10,
      enabled: true, icon: 'sparkles',
    }],
  }))
  const removeSuggestion = index => setForm(f => ({
    ...f, suggestions: f.suggestions.filter((_, i) => i !== index),
  }))

  return (
    <section className="settings-panel">
      <div className="settings-panel-head">
        <h2><Bot size={18} /> Trợ lý AI (LLM)</h2>
        {isDirty && <span className="settings-dirty-badge">Có thay đổi chưa lưu</span>}
      </div>
      <p className="settings-note">
        Đây là nơi quản trị duy nhất của Trợ lý AI: chọn provider/model/base URL,
        gán key và kiểm tra kết nối tại đây, áp dụng ngay không cần sửa code.
        Mặc định dùng GoldenFarm Gateway (9Router); Google/OpenAI cần API key riêng
        (không phải đăng nhập Google AI Pro hay ChatGPT Plus). Key chỉ lưu trên
        server, trang này chỉ hiện dạng che ••••1234; để trống ô key khi lưu là
        giữ key cũ. Chưa bật hoặc lỗi LLM, trợ lý tự trả bản truy hồi như cũ.
      </p>
      {error && <div className="settings-error">{error}</div>}
      {message && <div className="settings-ok">{message}</div>}

      <label className="llm-switch">
        <input
          type="checkbox"
          checked={form.enabled}
          onChange={e => setForm(f => ({ ...f, enabled: e.target.checked }))}
        />
        <span>Bật LLM cho Trợ lý AI</span>
      </label>

      {cfg && (
        <div className={`llm-status ${cfg.enabled ? 'on' : 'off'}`} role="status">
          <strong>{cfg.enabled ? 'LLM đang bật' : 'LLM đang tắt'}</strong>
          <span>{cfg.providers?.[cfg.provider]?.label || cfg.provider} · {cfg.providers?.[cfg.provider]?.model || ''}</span>
          <span>
            {cfg.providers?.[cfg.provider]?.key_set
              ? `Key đã lưu ${cfg.providers[cfg.provider].key_masked}`
              : 'Chưa có key'}
          </span>
          {cfg.last_test && (
            <span>
              Test gần nhất: {cfg.last_test.ok ? 'OK' : 'lỗi'}
              {cfg.last_test.at ? ` · ${fmtDate(cfg.last_test.at)}` : ''}
              {cfg.last_test.message ? ` · ${cfg.last_test.message}` : ''}
            </span>
          )}
          <span>Giới hạn phạm vi công ty: {cfg.company_scope_enabled !== false ? 'đang bật' : 'đang tắt'}</span>
        </div>
      )}

      <label className="llm-switch">
        <input
          type="checkbox"
          checked={form.company_scope_enabled}
          onChange={e => setForm(f => ({ ...f, company_scope_enabled: e.target.checked }))}
        />
        <span>Giới hạn phạm vi công ty</span>
      </label>
      <div className="llm-fields">
        <label>
          Nội dung từ chối câu hỏi ngoài phạm vi
          <textarea
            rows="3"
            value={form.company_scope_refusal}
            maxLength={500}
            disabled={!form.company_scope_enabled}
            onChange={e => setForm(f => ({ ...f, company_scope_refusal: e.target.value }))}
            placeholder="Để trống để dùng nội dung mặc định"
          />
          <small>
            Mặc định bật. Câu hỏi cá nhân/không liên quan sản phẩm hoặc công việc
            Golden Farm bị chặn trước khi tra dữ liệu và gọi LLM, nên không tốn token.
            Câu mơ hồ sẽ được hỏi làm rõ; follow-up trong hội thoại công ty vẫn được phép.
          </small>
        </label>
      </div>

      <div className="llm-provider-tabs" role="tablist" aria-label="Nhà cung cấp LLM">
        {LLM_PROVIDERS.map(item => (
          <button
            key={item.key}
            type="button"
            role="tab"
            aria-selected={form.provider === item.key}
            className={form.provider === item.key ? 'active' : ''}
            onClick={() => setForm(f => ({ ...f, provider: item.key }))}
          >
            {item.label}
            {cfg?.providers?.[item.key]?.key_set && <small>đã có key {cfg.providers[item.key].key_masked}</small>}
          </button>
        ))}
      </div>

      {LLM_PROVIDERS.filter(item => item.key === form.provider).map(item => {
        const saved = cfg?.providers?.[item.key] || {}
        const value = form.providers[item.key]
        return (
          <div className="llm-fields" key={item.key}>
            <p className="settings-note">{item.hint}</p>
            <label>
              Model
              <input
                list={`llm-models-${item.key}`}
                value={value.model}
                onChange={e => setProviderField(item.key, 'model', e.target.value)}
                placeholder={item.models[0]}
                autoComplete="off"
              />
              <datalist id={`llm-models-${item.key}`}>
                {item.models.map(model => <option key={model} value={model} />)}
              </datalist>
            </label>
            <label>
              <KeyRound size={15} /> API token / key
              <input
                type="password"
                value={value.api_key}
                autoComplete="new-password"
                onChange={e => setProviderField(item.key, 'api_key', e.target.value)}
                placeholder={saved.key_set ? `Đã lưu ${saved.key_masked} — để trống để giữ nguyên` : 'Dán API key vào đây'}
              />
            </label>
            {saved.key_set && (
              <label className="llm-check">
                <input
                  type="checkbox"
                  checked={value.clear_key}
                  onChange={e => setProviderField(item.key, 'clear_key', e.target.checked)}
                />
                <span>Xóa key đã lưu của {item.label} khi bấm Lưu</span>
              </label>
            )}
            <label>
              Base URL <small>(để trống = mặc định {saved.default_base_url || ''})</small>
              <input
                value={value.base_url}
                autoComplete="off"
                onChange={e => setProviderField(item.key, 'base_url', e.target.value)}
                placeholder={saved.default_base_url || ''}
              />
            </label>
          </div>
        )
      })}

      <div className="llm-fields">
        <label>
          Độ sáng tạo (temperature): {Number(form.temperature).toFixed(2)}
          <input
            type="range"
            min="0"
            max="1"
            step="0.05"
            value={form.temperature}
            onChange={e => setForm(f => ({ ...f, temperature: e.target.value }))}
          />
          <small>Thấp (0.2) bám dữ liệu chặt — khuyến nghị cho số bán/giá/công thức.</small>
        </label>
        <div className="llm-two">
          <label>
            Thời gian chờ tối đa (giây)
            <input
              type="number"
              min="5"
              max="60"
              step="1"
              value={form.timeout_seconds}
              onChange={e => setForm(f => ({ ...f, timeout_seconds: e.target.value }))}
            />
            <small>Quá thời gian này trợ lý tự trả bản truy hồi.</small>
          </label>
          <label>
            Hạn mức mỗi người/giờ
            <input
              type="number"
              min="1"
              max="600"
              step="1"
              value={form.hourly_limit}
              onChange={e => setForm(f => ({ ...f, hourly_limit: e.target.value }))}
            />
            <small>Chống hỏi dồn cháy quota; chạm hạn mức vẫn trả bản truy hồi.</small>
          </label>
        </div>
        <label>
          Hướng dẫn thêm cho trợ lý <small>(tùy chọn)</small>
          <textarea
            rows="3"
            value={form.extra_instructions}
            maxLength={2000}
            onChange={e => setForm(f => ({ ...f, extra_instructions: e.target.value }))}
            placeholder="Ví dụ: Ưu tiên gợi ý quy cách bán cho quán cà phê…"
          />
        </label>
      </div>

      <div className="ai-suggestions-admin">
        <div className="ai-suggestions-head">
          <div>
            <h3>Gợi ý theo phòng ban</h3>
            <p>
              Thêm bằng tay cho từng phòng ban. Không chọn phòng ban = gợi ý chung
              cho mọi người. User chỉ thấy gợi ý chung + phòng ban của mình;
              admin thấy tất cả để kiểm tra. Box AI hiện tối đa 6 gợi ý/lượt
              và tự luân phiên.
            </p>
          </div>
          <button type="button" onClick={addSuggestion}>
            <Plus size={16} /> Thêm gợi ý
          </button>
        </div>
        {form.suggestions.map((item, index) => (
          <div className="ai-suggestion-row" key={item.id || index}>
            <label>
              Nhãn ngắn
              <input
                value={item.label} maxLength={80}
                placeholder="Ví dụ: Chứng nhận Halal"
                onChange={e => setSuggestion(index, 'label', e.target.value)}
              />
            </label>
            <label>
              Câu hỏi khi bấm
              <input
                value={item.question} maxLength={300}
                placeholder="Ví dụ: Tìm chứng nhận Halal"
                onChange={e => setSuggestion(index, 'question', e.target.value)}
              />
            </label>
            <label>
              Thứ tự
              <input
                type="number" value={item.sort_order}
                onChange={e => setSuggestion(index, 'sort_order', Number(e.target.value))}
              />
            </label>
            <label>
              Icon
              <select
                value={item.icon}
                onChange={e => setSuggestion(index, 'icon', e.target.value)}
              >
                <option value="sparkles">Gợi ý</option>
                <option value="shield">Chứng nhận</option>
                <option value="factory">Sản xuất</option>
                <option value="users">Nhân sự</option>
                <option value="file">Tài liệu</option>
                <option value="wallet">Lương</option>
                <option value="todo">Todo</option>
                <option value="calendar">Lịch</option>
                <option value="ticket">Ticket</option>
                <option value="clock">Chấm công</option>
                <option value="package">Sản phẩm</option>
                <option value="book">Công thức</option>
              </select>
            </label>
            <div className="ai-suggestion-depts">
              <strong>Phòng ban áp dụng</strong>
              <small>{item.departments.length ? item.departments.join(' · ') : 'Tất cả phòng ban'}</small>
              <div>
                {(cfg?.departments || []).map(dept => (
                  <label key={dept}>
                    <input
                      type="checkbox"
                      checked={item.departments.includes(dept)}
                      onChange={() => toggleSuggestionDept(index, dept)}
                    />
                    <span>{dept}</span>
                  </label>
                ))}
              </div>
            </div>
            <div className="ai-suggestion-actions">
              <label className="llm-check">
                <input
                  type="checkbox" checked={item.enabled}
                  onChange={e => setSuggestion(index, 'enabled', e.target.checked)}
                />
                <span>Bật gợi ý</span>
              </label>
              <button type="button" className="danger" onClick={() => removeSuggestion(index)}>
                <Trash2 size={16} /> Xoá
              </button>
            </div>
          </div>
        ))}
        {form.suggestions.length === 0 && (
          <p className="settings-note">Chưa có gợi ý phòng ban nào. Bấm “Thêm gợi ý” để tạo.</p>
        )}
      </div>

      <div className="login-bg-actions">
        <button type="button" className="primary" onClick={save} disabled={!!busy}>
          <Save size={16} /> {busy === 'save' ? 'Đang lưu…' : 'Lưu cấu hình LLM'}
        </button>
        <button type="button" onClick={test} disabled={!!busy}>
          <Zap size={16} /> {busy === 'test' ? 'Đang kiểm tra…' : 'Lưu + kiểm tra kết nối'}
        </button>
      </div>
    </section>
  )
}


// ─── Duyệt dữ liệu xác thực khuôn mặt (admin, ngay đầu tab Chấm công GPS) ──
// Anh chốt 29/12: vào Cài đặt -> Chấm công GPS là thấy mục duyệt ngay,
// không phải đi tìm trong module mobile. Tái dùng API duyệt hiện có,
// backend vẫn chỉ admin mới duyệt được.
const FACE_STEP_LABELS = ['Nhìn thẳng', 'Quay trái nhẹ', 'Quay phải nhẹ', 'Ngẩng nhẹ', 'Cúi nhẹ']
function FaceReviewPanel() {
  const [requests, setRequests] = useState(null)
  const [notes, setNotes] = useState({})
  const [busyId, setBusyId] = useState(0)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const inFlightRef = useRef(new Set())

  const load = async () => {
    try {
      const res = await adminGetFaceTemplateRequests()
      setRequests(Array.isArray(res?.data?.requests) ? res.data.requests : [])
    } catch (err) {
      setRequests([])
      setError(errorText(err, 'Không tải được danh sách dữ liệu chờ duyệt.'))
    }
  }
  useEffect(() => { load() }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const review = async (req, approve) => {
    const note = (notes[req.id] || '').trim()
    if (!approve && !note) {
      setError(`Nhập lý do không duyệt cho ${req.employee_name} (${req.employee_code}) — nhân viên sẽ thấy lý do này để cập nhật lại.`)
      setMessage('')
      return
    }
    if (inFlightRef.current.has(req.id)) return
    inFlightRef.current.add(req.id)
    setBusyId(req.id); setError(''); setMessage('')
    try {
      const res = approve
        ? await adminApproveFaceTemplateRequest(req.id)
        : await adminRejectFaceTemplateRequest(req.id, { note })
      setMessage(res?.data?.message || (approve ? 'Đã duyệt dữ liệu xác thực.' : 'Đã không duyệt dữ liệu xác thực.'))
      setRequests(list => (list || []).filter(r => r.id !== req.id))
      await load()
    } catch (err) {
      const code = err?.response?.status
      if (code === 404 || code === 409) {
        setRequests(list => (list || []).filter(r => r.id !== req.id))
        await load()
        setMessage('Dữ liệu này đã được xử lý rồi. Danh sách chờ duyệt đã làm mới.')
      } else {
        setError(errorText(err, 'Không xử lý được dữ liệu chờ duyệt.'))
        load()
      }
    } finally {
      inFlightRef.current.delete(req.id)
      setBusyId(0)
    }
  }

  const count = requests?.length ?? 0
  return (
    <section id="cham-cong-duyet-xac-thuc" className="settings-panel face-review-panel" aria-label="Dữ liệu xác thực chờ admin duyệt">
      <div className="settings-panel-head">
        <h2>
          <ScanFace size={18} /> Dữ liệu chờ admin duyệt
          <span className={`face-review-count${count ? ' has-pending' : ''}`}>{requests === null ? '…' : count}</span>
        </h2>
        <button type="button" className="face-review-refresh" onClick={load} disabled={Boolean(busyId)}>
          <RotateCcw size={15} /> Làm mới
        </button>
      </div>
      <p className="settings-note">
        Nhân viên tự cập nhật dữ liệu xác thực khuôn mặt gửi lên đây. Kiểm tra đúng người, đủ 5 khung nét rồi
        <strong> Duyệt dữ liệu</strong>; chưa đạt thì nhập lý do và <strong>Không duyệt</strong> để nhân viên cập nhật lại.
      </p>
      {error && <div className="settings-error" role="alert">{error}</div>}
      {message && <div className="face-review-message" role="status">{message}</div>}
      {requests === null && <p className="settings-note">Đang tải dữ liệu chờ duyệt…</p>}
      {requests !== null && count === 0 && (
        <p className="face-review-empty"><CheckCircle2 size={16} /> Không có dữ liệu nào đang chờ duyệt.</p>
      )}
      {(requests || []).map(req => (
        <article className="face-review-card" key={req.id}>
          <div className="face-review-head">
            <strong>{req.employee_code} · {req.employee_name}</strong>
            <span>{req.department || 'Chưa rõ phòng ban'} · gửi {fmtVnTime(req.created_at)}</span>
          </div>
          <div className="face-review-frames" aria-label={`5 khung xác thực chờ duyệt của ${req.employee_name}`}>
            {(req.images || []).map((img, i) => (
              <figure key={i}>
                <img src={`data:image/jpeg;base64,${img}`} alt={`Khung xác thực ${i + 1}: ${FACE_STEP_LABELS[i] || ''}`} />
                <figcaption>{i + 1}. {FACE_STEP_LABELS[i] || ''}</figcaption>
              </figure>
            ))}
          </div>
          <input
            className="face-review-note"
            value={notes[req.id] || ''}
            onChange={e => setNotes(m => ({ ...m, [req.id]: e.target.value }))}
            placeholder="Lý do không duyệt (bắt buộc nếu không duyệt — nhân viên sẽ thấy)"
            aria-label={`Lý do không duyệt dữ liệu của ${req.employee_name}`}
          />
          <div className="face-review-actions">
            <button type="button" className="face-review-approve" disabled={Boolean(busyId)} onClick={() => review(req, true)}>
              <CheckCircle2 size={16} /> {busyId === req.id ? 'Đang xử lý…' : 'Duyệt dữ liệu'}
            </button>
            <button type="button" className="face-review-reject" disabled={Boolean(busyId)} onClick={() => review(req, false)}>
              <XCircle size={16} /> Không duyệt
            </button>
          </div>
        </article>
      ))}
    </section>
  )
}


// ─── Danh sách dữ liệu xác thực toàn nhân viên (admin) ───────────
// Anh chốt 31/12: liệt kê mã NV, tên, phòng, trạng thái mẫu
// đã duyệt/chờ/chưa có; tìm/lọc được; bấm tên sang module Nhân viên.
const FACE_STATUS_META = {
  approved: { label: 'Đã duyệt', cls: 'is-approved' },
  pending: { label: 'Chờ duyệt', cls: 'is-pending' },
  rejected: { label: 'Không duyệt', cls: 'is-rejected' },
  none: { label: 'Chưa có', cls: 'is-none' },
  unknown: { label: 'Chưa rõ', cls: 'is-none' },
}
function FaceTemplateStatusPanel() {
  const [data, setData] = useState(null)
  const [q, setQ] = useState('')
  const [status, setStatus] = useState('all')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const timerRef = useRef(null)

  const load = async (nextQ = q, nextStatus = status) => {
    setLoading(true)
    try {
      const res = await adminGetFaceTemplateStatus({ q: nextQ.trim(), status: nextStatus })
      setData(res?.data || null); setError('')
    } catch (err) {
      setError(errorText(err, 'Không tải được danh sách dữ liệu xác thực.'))
    } finally { setLoading(false) }
  }
  useEffect(() => { load('', 'all') }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const onSearch = (value) => {
    setQ(value)
    clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => load(value, status), 300)
  }
  const onStatus = (value) => { setStatus(value); load(q, value) }
  const counts = data?.counts || {}
  const items = data?.items || []
  return (
    <section id="cham-cong-nhan-vien" className="settings-panel face-status-panel" aria-label="Nhân viên và dữ liệu xác thực">
      <div className="settings-panel-head">
        <h2><ScanFace size={18} /> Dữ liệu xác thực nhân viên
          <span className="face-review-count">{data ? data.total : '…'}</span>
        </h2>
        <button type="button" className="face-review-refresh" onClick={() => load()} disabled={loading}>
          <RotateCcw size={15} /> Làm mới
        </button>
      </div>
      <div className="face-status-filters">
        <label className="face-status-search">
          <Search size={16} />
          <input value={q} onChange={e => onSearch(e.target.value)}
            placeholder="Tìm nhân viên theo tên hoặc mã NV (ID), phòng…" aria-label="Tìm nhân viên theo tên hoặc mã NV" />
        </label>
        <select value={status} onChange={e => onStatus(e.target.value)} aria-label="Lọc trạng thái dữ liệu xác thực">
          <option value="all">Tất cả trạng thái</option>
          <option value="approved">Đã duyệt ({counts.approved || 0})</option>
          <option value="pending">Chờ duyệt ({counts.pending || 0})</option>
          <option value="rejected">Không duyệt ({counts.rejected || 0})</option>
          <option value="none">Chưa có ({counts.none || 0})</option>
        </select>
      </div>
      {error && <div className="settings-error" role="alert">{error}</div>}
      {data && !data.facecheck_ok && (
        <p className="settings-note">Chưa hỏi được máy nhận diện, trạng thái đã duyệt tạm chưa rõ.</p>
      )}
      <div className="face-status-table-wrap">
        <table className="face-status-table">
          <thead><tr>
            <th>Mã NV</th><th>Tên nhân viên</th><th>Phòng</th><th>Dữ liệu xác thực</th><th>Cập nhật</th>
          </tr></thead>
          <tbody>
            {items.map(it => {
              const meta = FACE_STATUS_META[it.face_status] || FACE_STATUS_META.none
              return (
                <tr key={it.employee_code}>
                  <td className="face-status-code">{it.employee_code}</td>
                  <td><a className="face-status-name" href={`/employees?search=${encodeURIComponent(it.employee_code)}`}
                    title="Mở module Nhân viên">{it.employee_name}</a></td>
                  <td>{it.department || '—'}</td>
                  <td><span className={`face-status-chip ${meta.cls}`}>{meta.label}</span></td>
                  <td className="face-status-date">{it.updated_at ? fmtVnTime(it.updated_at) : '—'}</td>
                </tr>
              )
            })}
            {data && items.length === 0 && (
              <tr><td colSpan={5} className="face-status-empty">Không có nhân viên khớp tìm kiếm/lọc.</td></tr>
            )}
            {!data && !error && (
              <tr><td colSpan={5} className="face-status-empty">Đang tải danh sách…</td></tr>
            )}
          </tbody>
        </table>
      </div>
      {data && <p className="settings-note">Hiển thị {items.length}/{data.total} nhân viên · Đã duyệt {counts.approved || 0} · Chờ duyệt {counts.pending || 0} · Chưa có {counts.none || 0}. Bấm tên để mở module Nhân viên.</p>}
    </section>
  )
}

// ─── Tab 3: Tổng hợp Chấm công GPS ─────────────────────────────────
function GpsSummaryPanel() {
  const today = vnToday()
  const [filters, setFilters] = useState({
    date_from: today, date_to: today, q: '', department: '', office_id: 0, status: 'all',
  })
  const [data, setData] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const reqIdRef = useRef(0)

  const load = async (next = filters) => {
    if (next.date_from && next.date_to && next.date_from > next.date_to) {
      setError('Khoảng ngày không hợp lệ: "Từ ngày" không được lớn hơn "Đến ngày".')
      return
    }
    const reqId = ++reqIdRef.current
    setBusy(true); setError('')
    try {
      const res = await getGpsSummary(next)
      if (reqId === reqIdRef.current) setData(res.data || null)
    } catch (err) {
      if (reqId === reqIdRef.current) {
        setError(errorText(err, 'Không tải được tổng hợp Chấm công GPS.'))
      }
    } finally {
      if (reqId === reqIdRef.current) setBusy(false)
    }
  }
  useEffect(() => { load() }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const set = (key, value) => setFilters(f => ({ ...f, [key]: value }))
  const quick = kind => {
    const now = vnToday()
    const next = kind === 'month'
      ? { ...filters, date_from: `${now.slice(0, 8)}01`, date_to: now }
      : { ...filters, date_from: now, date_to: now }
    setFilters(next); load(next)
  }
  const exportCsv = async () => {
    if (filters.date_from && filters.date_to && filters.date_from > filters.date_to) {
      setError('Khoảng ngày không hợp lệ: "Từ ngày" không được lớn hơn "Đến ngày".')
      return
    }
    setBusy(true); setError('')
    try {
      const res = await exportGpsSummaryCsv(filters)
      const url = URL.createObjectURL(res.data)
      const a = document.createElement('a')
      a.href = url
      a.download = `cham-cong-gps_${filters.date_from}_${filters.date_to}.csv`
      a.click()
      URL.revokeObjectURL(url)
    } catch (err) {
      setError(errorText(err, 'Không xuất được file CSV.'))
    } finally {
      setBusy(false)
    }
  }

  const totals = data?.totals || {}
  const kpis = [
    ['Lượt check-in', totals.check_ins], ['Lượt check-out', totals.check_outs],
    ['Nhân viên đã chấm', totals.employees], ['Đang trong ca', totals.open],
    ['Đã ra', totals.closed], ['Ngoài bán kính', totals.outside_radius],
    ['Thiếu check-out', totals.missing_checkout],
  ]
  const groups = [
    ['Theo phòng ban', data?.by_department], ['Theo địa điểm', data?.by_office],
    ['Theo ngày', data?.by_day],
  ]

  return (
    <section id="cham-cong-tong-hop-gps" className="settings-panel gps-summary">
      <h2><MapPin size={18} /> Chấm công GPS — Tổng hợp</h2>
      <p className="settings-note">
        <strong>Nguồn: GPS</strong> (APK Android / PWA iOS). <strong>Không gồm Zalo/WhatsApp</strong> —
        dữ liệu hai nguồn kia xem ở module Chấm công Zalo, WA &amp; GPS.
        {totals.latest_ping_at && <> Ping gần nhất: {fmtVnTime(totals.latest_ping_at)}.</>}
      </p>
      {error && <div className="settings-error">{error}</div>}

      <div className="gps-filters">
        <label>
          Từ ngày
          <input type="date" value={filters.date_from} onChange={e => set('date_from', e.target.value)} />
        </label>
        <label>
          Đến ngày
          <input type="date" value={filters.date_to} onChange={e => set('date_to', e.target.value)} />
        </label>
        <label>
          Nhân viên / mã NV
          <input
            value={filters.q}
            placeholder="Tìm tên hoặc mã NV"
            onChange={e => set('q', e.target.value)}
            onKeyDown={e => e.key === 'Enter' && load()}
          />
        </label>
        <label>
          Phòng ban
          <select value={filters.department} onChange={e => set('department', e.target.value)}>
            <option value="">Tất cả</option>
            {(data?.options?.departments || []).map(d => <option key={d} value={d}>{d}</option>)}
          </select>
        </label>
        <label>
          Địa điểm
          <select value={filters.office_id} onChange={e => set('office_id', Number(e.target.value))}>
            <option value={0}>Tất cả</option>
            {(data?.options?.offices || []).map(o => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
        </label>
        <label>
          Trạng thái
          <select value={filters.status} onChange={e => set('status', e.target.value)}>
            <option value="all">Tất cả</option>
            <option value="open">Đang trong ca</option>
            <option value="closed">Đã ra</option>
            <option value="missing_checkout">Thiếu check-out</option>
            <option value="outside_radius">Ngoài bán kính</option>
          </select>
        </label>
      </div>
      <div className="login-bg-actions gps-actions">
        <button type="button" className="primary" onClick={() => load()} disabled={busy}>
          <Search size={16} /> {busy ? 'Đang tải…' : 'Xem tổng hợp'}
        </button>
        <button type="button" onClick={() => quick('today')} disabled={busy}>Hôm nay</button>
        <button type="button" onClick={() => quick('month')} disabled={busy}>Tháng này</button>
        <button type="button" onClick={exportCsv} disabled={busy || !data}>
          <Download size={16} /> Xuất Excel (CSV)
        </button>
      </div>

      {!data && !error && <p className="settings-note">Đang tải dữ liệu GPS…</p>}
      {data && (
        <>
          <div className="gps-kpis">
            {kpis.map(([label, value]) => (
              <div className="gps-kpi" key={label}>
                <strong>{value ?? 0}</strong><span>{label}</span>
              </div>
            ))}
          </div>
          <div className="gps-groups">
            {groups.map(([title, rows]) => (
              <div className="gps-group" key={title}>
                <h3>{title}</h3>
                {(rows || []).length === 0 && <p className="settings-note">Chưa có dữ liệu.</p>}
                {(rows || []).map(r => (
                  <div className="gps-group-row" key={r.name}>
                    <span>{r.name}</span>
                    <small>
                      {r.sessions} lượt · {r.employees} NV · đang ca {r.open} · đã ra {r.closed}
                      {r.outside_radius ? ` · ngoài bán kính ${r.outside_radius}` : ''}
                    </small>
                  </div>
                ))}
              </div>
            ))}
          </div>
          <h3 className="gps-detail-title">Chi tiết {data.items_total} phiên GPS</h3>
          <div className="gps-table-wrap">
            <table className="gps-table">
              <thead>
                <tr>
                  <th>Nhân viên</th><th>Phòng ban</th><th>Địa điểm</th>
                  <th>Giờ vào</th><th>Giờ ra</th><th>Trạng thái</th>
                  <th>Khoảng cách</th><th>Độ chính xác</th><th>Thiết bị</th><th>Ping gần nhất</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map(i => (
                  <tr key={i.id}>
                    <td><strong>{i.employee_name}</strong><small>{i.employee_code}</small></td>
                    <td>{i.department || '—'}</td>
                    <td>{i.office_name || i.note || '—'}</td>
                    <td>{fmtVnTime(i.check_in)}</td>
                    <td>{fmtVnTime(i.check_out)}</td>
                    <td>
                      <span className={`gps-state ${i.state}`}>{GPS_STATE_LABEL[i.state] || i.state}</span>
                      {i.outside_radius && <span className="gps-state outside">Ngoài bán kính</span>}
                    </td>
                    <td>
                      {i.distance_m != null ? `${i.distance_m} m` : '—'}
                      {i.office_radius_m ? <small>bán kính {i.office_radius_m} m</small> : null}
                    </td>
                    <td>
                      {i.check_in_coords?.accuracy != null
                        ? `±${Math.round(i.check_in_coords.accuracy)} m` : '—'}
                    </td>
                    <td>{i.device_platform || '—'}</td>
                    <td>{fmtVnTime(i.last_ping_at)}</td>
                  </tr>
                ))}
                {data.items.length === 0 && (
                  <tr>
                    <td colSpan={10}>Chưa có phiên Chấm công GPS nào trong khoảng lọc này.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  )
}


function DeviceProbePanel() {
  const [data, setData] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const refresh = async () => setData((await getDeviceProbe()).data?.data || {})
  useEffect(() => { refresh().catch(() => setError('Không tải được trạng thái thiết bị.')) }, [])
  const run = async () => {
    setBusy(true); setError(''); setMessage('')
    try {
      const res = await runDeviceProbe()
      const last = res.data?.data
      setData(prev => ({ ...(prev || {}), last, ws: last?.ws || prev?.ws }))
      setMessage('Đã gửi tín hiệu ngầm. User không thấy thông báo; kết quả thực tế ở dưới.')
    } catch (err) { setError(errorText(err, 'Không gửi được tín hiệu kiểm tra.')) }
    finally { setBusy(false) }
  }
  const last = data?.last
  const reg = data?.registered || {}
  const seen = data?.seen || {}
  const cards = [
    ['Liên lạc được', reg.users ?? '—', `${reg.devices ?? 0} thiết bị đã cài + bật thông báo · nhắn/gọi dậy cả khi ngủ`],
    ['Đang mở app', data?.ws?.online_users ?? '—', `${data?.ws?.connected_users ?? 0} WS Chat · hoạt động trong 3 phút`],
    ['Đã thấy đăng nhập', seen.users ?? '—', `${seen.today_users ?? 0} user hôm nay · ${seen.devices ?? 0} bản ghi máy`],
    ['Lần test gần nhất', last ? `${last.success}/${last.registered?.devices ?? 0}` : 'Chưa test', last ? fmtDate(last.at) : 'Bấm nút để gửi'],
  ]
  return (
    <section className="settings-panel">
      <h2><Radio size={18} /> Kiểm tra tín hiệu thiết bị</h2>
      <p className="settings-note">Gửi tín hiệu ngầm silent qua WS, FCM và Web Push. User không thấy thông báo. Chuẩn WhatsApp: đã cài + đăng nhập + bật thông báo là “Liên lạc được” — không mở app vẫn nhắn/gọi dậy được. “Đang mở app” chỉ là đang hoạt động trong 3 phút gần nhất.</p>
      {error && <div className="settings-error">{error}</div>}
      {message && <div className="settings-ok">{message}</div>}
      <div className="device-probe-kpis">
        {cards.map(([label, value, hint]) => <div className="device-probe-kpi" key={label}><span>{label}</span><strong>{value}</strong><small>{hint}</small></div>)}
      </div>
      <button type="button" className="device-probe-run" onClick={run} disabled={busy}>
        <Radio size={18} /> {busy ? 'Đang gửi tín hiệu…' : 'Gửi tín hiệu ngầm ngay'}
      </button>
      {last && (
        <div className="device-probe-result">
          <h3>Kết quả {fmtDate(last.at)} · {last.duration_ms} ms</h3>
          <div className="device-probe-table-wrap"><table className="device-probe-table">
            <thead><tr><th>Kênh</th><th>Thiết bị</th><th>User</th><th>Thành công</th><th>Thất bại</th></tr></thead>
            <tbody>
              <tr><td>WS đang mở app</td><td>{last.ws?.local_sockets ?? 0} socket local</td><td>{last.ws?.connected_users ?? 0}</td><td>{last.ws?.success ?? 0} user</td><td>{last.ws?.failed ?? 0}</td></tr>
              <tr><td>FCM APK</td><td>{last.fcm?.devices ?? 0}</td><td>{last.fcm?.users ?? 0}</td><td>{last.fcm?.success ?? 0}</td><td>{last.fcm?.failed ?? 0}</td></tr>
              <tr><td>Web Push PWA/web</td><td>{last.web?.devices ?? 0}</td><td>{last.web?.users ?? 0}</td><td>{last.web?.success ?? 0}</td><td>{last.web?.failed ?? 0}</td></tr>
            </tbody></table></div>
          {(last.details || []).some(x => !x.ok) && (
            <details className="device-probe-log"><summary>Log thất bại gần nhất</summary>
              {(last.details || []).filter(x => !x.ok).map((x, i) => <div key={i}>{x.user_code} · {x.kind === 'fcm' ? 'FCM' : 'Web'} · {x.status_code || x.error || 'lỗi'}{x.dead ? ' · đã xoá đăng ký chết' : ''}</div>)}
            </details>
          )}
        </div>
      )}
    </section>
  )
}

// ─── Tab: Vệ tinh GPS + Lương (CHỈ admin/kỹ thuật) ─────────────────
// Nhân viên không thấy banner/thông báo vệ tinh; trạng thái kỹ thuật
// chỉ ở đây + log. Không hiện token/session.
function SatellitePanel() {
  const [state, setState] = useState(null)
  const [busy, setBusy] = useState(false)
  const refresh = async () => {
    setBusy(true)
    try {
      const [internalOk, sat] = await Promise.all([probeInternal(4000), probeSatelliteHealth()])
      const diag = getSatelliteDiagnostics()
      logSatelliteStatus('admin-settings-check', { internalOk, satelliteOk: sat.ok })
      setState({ internalOk, sat, diag, at: new Date() })
    } finally { setBusy(false) }
  }
  useEffect(() => { refresh() }, [])
  const h = state?.sat?.health || {}
  const rows = state ? [
    ['Phiên bản app', APP_VERSION],
    ['Mạng nội bộ (noibo)', state.internalOk ? 'Tới được' : 'Không tới được — app nhân viên chỉ hiện Chấm công + Phiếu lương'],
    ['Vệ tinh', state.sat.ok ? `Hoạt động · ${state.sat.origin}` : `Không phản hồi · ${state.sat.origin}`],
    ['Snapshot vệ tinh', h.snapshot_at || '—'],
    ['Nhân viên / phiếu lương', h.employees != null ? `${h.employees} / ${h.salary ?? '—'}` : '—'],
    ['Phiên đang mở / chờ đồng bộ', h.open_sessions != null ? `${h.open_sessions} / ${h.pending_events ?? '—'}` : '—'],
    ['Trust thiết bị này', state.diag.trustCode ? `Đã cấp · ${state.diag.trustCode}${state.diag.trustIssuedAt ? ` · ${state.diag.trustIssuedAt}` : ''}` : 'Chưa cấp'],
    ['Session vệ tinh máy này', state.diag.sessionCode ? `Có · ${state.diag.sessionCode}` : 'Không có'],
    ['Kiểm tra lúc', state.at.toLocaleString('vi-VN')],
  ] : []
  return (
    <section id="cham-cong-ve-tinh" className="settings-panel">
      <h2><Satellite size={18} /> Vệ tinh GPS + Lương</h2>
      <p className="settings-note">Chỉ admin/kỹ thuật thấy mục này. Nhân viên chỉ thấy Chấm công + Phiếu lương như app chuẩn, không banner/thông báo vệ tinh hay dự phòng.</p>
      {rows.map(([k, v]) => (
        <div key={k} style={{ display: 'flex', justifyContent: 'space-between', gap: 16, padding: '9px 2px', borderBottom: '1px solid #eef2f1', fontSize: 14.5 }}>
          <span style={{ color: '#475569' }}>{k}</span><strong style={{ textAlign: 'right' }}>{v}</strong>
        </div>
      ))}
      {!state && <p className="settings-note">Đang kiểm tra…</p>}
      <button type="button" className="device-probe-run" onClick={refresh} disabled={busy} style={{ marginTop: 14 }}>
        <Satellite size={18} /> {busy ? 'Đang kiểm tra…' : 'Kiểm tra lại'}
      </button>
    </section>
  )
}

// ─── Module Chấm công đầy đủ trong Cài đặt (1.0.322) ─────────────
// Một nơi duy nhất cho mọi cài đặt chấm công: duyệt dữ liệu xác thực,
// tìm nhân viên theo tên/mã NV (ID) + trạng thái dữ liệu xác thực,
// tổng hợp GPS, cài đặt ca/địa điểm chuẩn/GPS & Firebase (mở đúng
// tab module Chấm công Zalo, WA & GPS), vệ tinh GPS + Lương (admin).
const ATTENDANCE_SETTING_LINKS = [
  { view: 'work-settings', label: 'Cài đặt ca & quy tắc công', hint: 'Ca làm việc, grace đi trễ/về sớm, OT, lịch làm việc/ngày lễ' },
  { view: 'roster', label: 'Phân ca', hint: 'Tạo ca của công ty, gán ca/roster theo nhân viên, phòng ban, khối' },
  { view: 'locations', label: 'Địa điểm chuẩn', hint: 'Văn phòng/điểm chấm, toạ độ, bán kính, nhập Excel' },
  { view: 'gps-admin', label: 'Quản lý GPS & Firebase', hint: 'Phân công văn phòng theo nhân viên, ping GPS, đồng bộ Firestore' },
  { view: 'summary', label: 'Bảng công / Tổng hợp chấm công', hint: 'Bảng công theo ngày, xuất Excel GPS | Zalo | WhatsApp tách nguồn' },
  { view: 'events', label: 'Chi tiết sự kiện chấm công', hint: 'Sự kiện phẳng theo nguồn, gán mã NV cho tin chưa khớp' },
]
function ChamCongModulePanel({ isAdmin }) {
  const jump = (id) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  return (
    <>
      <section className="settings-panel cham-cong-module">
        <h2><MapPin size={18} /> Chấm công</h2>
        <p className="settings-note">
          Module chấm công đầy đủ trong Cài đặt: duyệt dữ liệu xác thực, tìm nhân viên theo
          tên/mã NV (ID) và trạng thái dữ liệu xác thực, tổng hợp GPS, cài đặt ca/địa điểm
          và vệ tinh GPS + Lương — tất cả ở mục này.
        </p>
        <nav className="cham-cong-subnav" aria-label="Mục trong module Chấm công">
          {isAdmin && <button type="button" onClick={() => jump('cham-cong-duyet-xac-thuc')}>Duyệt xác thực</button>}
          {isAdmin && <button type="button" onClick={() => jump('cham-cong-nhan-vien')}>Nhân viên &amp; dữ liệu xác thực</button>}
          <button type="button" onClick={() => jump('cham-cong-cai-dat')}>Cài đặt ca &amp; địa điểm</button>
          <button type="button" onClick={() => jump('cham-cong-tong-hop-gps')}>Tổng hợp GPS</button>
          {isAdmin && <button type="button" onClick={() => jump('cham-cong-ve-tinh')}>Vệ tinh GPS + Lương</button>}
        </nav>
      </section>
      {isAdmin && <FaceReviewPanel />}
      {isAdmin && <FaceTemplateStatusPanel />}
      <section id="cham-cong-cai-dat" className="settings-panel" aria-label="Cài đặt chấm công">
        <h2><Settings size={18} /> Cài đặt chấm công</h2>
        <p className="settings-note">Ca, phân ca, địa điểm chuẩn và GPS &amp; Firebase mở đúng tab quản trị tương ứng:</p>
        <div className="cham-cong-links">
          {ATTENDANCE_SETTING_LINKS.map(link => (
            <a key={link.view} className="cham-cong-link" href={`/attendance?view=${link.view}`}>
              <strong>{link.label}</strong>
              <span>{link.hint}</span>
            </a>
          ))}
        </div>
      </section>
      <GpsSummaryPanel />
      {isAdmin && <SatellitePanel />}
    </>
  )
}

function TabFallback() {
  return (
    <section className="settings-panel">
      <p className="settings-note" style={{ margin: 0 }}>Đang tải mục cài đặt…</p>
    </section>
  )
}

export default function AdminSettings() {
  const isAdmin = sessionStorage.getItem('user_role') === 'admin'
  const canEditAttendance = !!readStoredPermissions()?.attendance?.can_edit
  const canViewDiagram = !!readStoredPermissions()?.['permission-diagram']?.can_view
  const [searchParams, setSearchParams] = useSearchParams()

  const allowedTabs = useMemo(() => {
    if (isAdmin) return SETTINGS_TABS
    return SETTINGS_TABS.filter(t =>
      (t.key === 'cham-cong' && canEditAttendance) ||
      (t.key === 'permissions' && canViewDiagram))
  }, [isAdmin, canEditAttendance, canViewDiagram])

  const rawTab = searchParams.get('tab')
  // Link cũ ?tab=gps / ?tab=satellite -> module Chấm công đầy đủ.
  const requestedTab = (rawTab === 'gps' || rawTab === 'satellite') ? 'cham-cong' : rawTab
  const activeTab = useMemo(() => {
    if (requestedTab && allowedTabs.some(t => t.key === requestedTab)) return requestedTab
    return allowedTabs[0]?.key || ''
  }, [requestedTab, allowedTabs])

  useEffect(() => {
    if (activeTab && requestedTab && requestedTab !== activeTab) {
      setSearchParams({ tab: activeTab }, { replace: true })
    }
  }, [activeTab, requestedTab, setSearchParams])

  const selectTab = key => {
    if (key === activeTab) return
    setSearchParams({ tab: key })
  }

  const activeMeta = allowedTabs.find(t => t.key === activeTab)

  return (
    <div className="admin-settings-page">
      <header className="settings-page-header">
        <div>
          <h1><Settings size={22} /> Cài đặt hệ thống</h1>
          <p>
            {isAdmin
              ? 'Quản trị cấu hình giao diện, Trợ lý AI, Chấm công, Phân quyền, Backup và Giám sát.'
              : 'Module Chấm công (quyền sửa module Chấm công).'}
          </p>
        </div>
      </header>

      {allowedTabs.length > 1 && (
        <nav className="settings-tabs" role="tablist" aria-label="Danh mục Cài đặt">
          {allowedTabs.map(tab => {
            const Icon = tab.icon
            const selected = tab.key === activeTab
            return (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={selected}
                className={`settings-tab${selected ? ' active' : ''}`}
                onClick={() => selectTab(tab.key)}
              >
                <Icon size={16} aria-hidden="true" />
                <span>{tab.label}</span>
              </button>
            )
          })}
        </nav>
      )}

      <div className={`settings-tab-body${activeMeta?.embedded ? ' embedded' : ''}`} role="tabpanel">
        {activeTab === 'login-bg' && isAdmin && <LoginBackgroundPanel />}
        {activeTab === 'desktop-gate' && isAdmin && <DesktopGatePanel />}
        {activeTab === 'chat-sounds' && isAdmin && <ChatSoundsPanel />}
        {activeTab === 'ai-llm' && isAdmin && (
          <>
            <AiAnalyticsPanel />
            <AiLlmSettings />
          </>
        )}
        {activeTab === 'cham-cong' && (isAdmin || canEditAttendance) && <ChamCongModulePanel isAdmin={isAdmin} />}
        {activeTab === 'permissions' && (isAdmin || canViewDiagram) && (
          <Suspense fallback={<TabFallback />}>
            <PermissionsPage />
          </Suspense>
        )}
        {activeTab === 'backups' && isAdmin && (
          <Suspense fallback={<TabFallback />}>
            <AdminBackupsPage />
          </Suspense>
        )}
        {activeTab === 'device-probe' && isAdmin && <DeviceProbePanel />}
        {activeTab === 'monitor' && isAdmin && (
          <Suspense fallback={<TabFallback />}>
            <MonitorPage />
          </Suspense>
        )}
        {!activeTab && (
          <section className="settings-panel">
            <div className="settings-error">Bạn không có quyền truy cập mục Cài đặt nào.</div>
          </section>
        )}
      </div>
    </div>
  )
}
