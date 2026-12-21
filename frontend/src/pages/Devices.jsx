import React, { useEffect, useState } from 'react'
import { formatVnDatesInText } from '../utils/date'
import { Smartphone, Search, RefreshCw } from 'lucide-react'
import api from '../services/api'
import './Devices.css'

// Danh sách điện thoại nhân viên đã cài app (tự báo về server) — chỉ admin.

function osLabel(r) {
  if (r.os_label) return r.os_label
  const raw = String(r.os_version || '').trim()
  const ver = (raw.match(/\d+(?:\.\d+)*/) || [''])[0]
  const hay = [r.platform, r.manufacturer, r.model, r.device_name, raw].join(' ').toLowerCase()
  if (/iphone|ipad|ipod|apple|\bios\b/.test(hay)) return ver ? `iOS ${ver}` : 'iOS'
  if (/android/.test(hay)) return ver ? `Android ${ver}` : 'Android'
  if (/windows/.test(hay)) return ver ? `Windows ${ver}` : 'Windows'
  if (/mac/.test(hay)) return ver ? `macOS ${ver}` : 'macOS'
  return ver ? `OS ${ver}` : ''
}

function deviceLabel(r) {
  const manu = String(r.manufacturer || '').replace(/,?\s*Inc\.?$/i, '').trim()
  const model = String(r.model || '').trim()
  const name = String(r.device_name || '').trim()
  if (name) return name
  if (/iphone|ipad|ipod/i.test(model)) return model
  return [manu === 'Google' ? '' : manu, model === 'K' ? '' : model].filter(Boolean).join(' ')
}

// Backend gộp trùng + phân loại thật (APK native/Android Web/iOS PWA/Safari/
// Windows) và khớp push theo thiết bị; client giữ nguyên dòng để không gộp nhầm.
function dedupeRows(rows) { return rows || [] }

const CLIENT_ORDER = ['apk_native', 'android_web', 'ios_pwa', 'ios_safari', 'windows', 'mac', 'other']

export default function Devices() {
  const [rows, setRows] = useState([])
  const [summary, setSummary] = useState({})
  const [totals, setTotals] = useState(null)
  const [group, setGroup] = useState('all')
  const [q, setQ] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  async function load(silent = false) {
    if (!silent) setLoading(true)
    setError('')
    try {
      const r = await api.get('/devices')
      setRows(dedupeRows(r.data?.data || []))
      setSummary(r.data?.summary || {})
      setTotals(r.data?.totals || null)
    } catch (e) {
      setError('Không tải được danh sách thiết bị')
    } finally {
      if (!silent) setLoading(false)
    }
  }

  useEffect(() => {
    load()
    const timer = setInterval(() => load(true), 20000)
    return () => clearInterval(timer)
  }, [])

  const kw = q.trim().toLowerCase()
  const presenceStatus = (r) => r.display_status || (
    r.presence_status === 'online' || r.presence_status === 'recent'
      ? r.presence_status
      : r.push_registered ? 'push' : 'offline'
  )
  const presenceText = (r) => presenceStatus(r) === 'online'
    ? 'đang online'
    : presenceStatus(r) === 'recent' ? 'vừa mới hoạt động'
      : presenceStatus(r) === 'push' ? 'nhận push có thể nhận thông báo nhắn gọi được' : 'ngoại tuyến'
  const presenceLabel = (r) => presenceStatus(r) === 'online'
    ? 'Đang online'
    : presenceStatus(r) === 'recent' ? 'Vừa mới hoạt động'
      : presenceStatus(r) === 'push' ? 'Liên lạc được' : 'Ngoại tuyến'
  const grouped = group === 'all' ? rows
    : group === 'push_missing' ? rows.filter(r => !r.push_registered)
    : group === 'push_ok' ? rows.filter(r => r.push_registered)
    : rows.filter(r => r.client_type === group)
  const filtered = kw
    ? grouped.filter(r => [r.user_code, r.full_name, r.department, r.manufacturer, r.model, r.device_name, r.platform, osLabel(r),
        r.client_label, r.client_type, r.apk_version_name,
        r.push_registered ? 'đã đăng ký push' : 'chưa đăng ký push', presenceText(r)]
        .join(' ').toLowerCase().includes(kw))
    : grouped
  const pushMissing = totals?.push_missing_devices ?? rows.filter(r => !r.push_registered).length
  const onlineCount = totals?.online_users ?? rows.filter(r => r.presence_status === 'online').length
  const pushReadyCount = totals?.push_ready_users ?? new Set(rows.filter(r => presenceStatus(r) === 'push').map(r => r.user_code)).size

  return (
    <div className="dev-wrap">
      <div className="dev-header">
        <h2><Smartphone size={22} /> Điện thoại nhân viên</h2>
        <span className="dev-count">{totals ? `${totals.users} user • ${totals.devices} dòng • ${totals.physical} máy` : `${filtered.length} thiết bị`} • {onlineCount} user online • {pushReadyCount} user nhận push{pushMissing > 0 ? ` • ${pushMissing} dòng chưa đăng ký push` : ''}</span>
      </div>

      <div className="dev-summary" aria-label="Bộ đếm thật theo loại thiết bị">
        <button type="button" className={group === 'all' ? 'dev-chip dev-chip-active' : 'dev-chip'} onClick={() => setGroup('all')}>
          Tất cả<strong>{totals?.users ?? '–'} user</strong><small>{totals?.physical ?? '–'} máy</small>
        </button>
        {CLIENT_ORDER.filter(ct => summary[ct]).map(ct => (
          <button key={ct} type="button" className={group === ct ? 'dev-chip dev-chip-active' : 'dev-chip'} onClick={() => setGroup(group === ct ? 'all' : ct)}>
            {summary[ct].label}<strong>{summary[ct].users} user</strong><small>{summary[ct].physical} máy • {summary[ct].devices} dòng</small>
          </button>
        ))}
        <button type="button" className={group === 'push_ok' ? 'dev-chip dev-chip-active' : 'dev-chip'} onClick={() => setGroup(group === 'push_ok' ? 'all' : 'push_ok')}>
          Đã đăng ký push<strong>{totals?.push_registered_users ?? '–'} user</strong><small>{totals?.push_registered_devices ?? '–'} dòng</small>
        </button>
        <button type="button" className={group === 'push_missing' ? 'dev-chip dev-chip-active' : 'dev-chip'} onClick={() => setGroup(group === 'push_missing' ? 'all' : 'push_missing')}>
          Chưa đăng ký push<strong>{pushMissing} dòng</strong><small>bấm để lọc nhắc</small>
        </button>
      </div>

      <div className="dev-toolbar">
        <div className="dev-search">
          <Search size={16} />
          <input
            value={q}
            onChange={e => setQ(e.target.value)}
            placeholder="Tìm theo tên, mã NV, hãng, model..."
          />
        </div>
        <button className="dev-refresh" onClick={() => load()} title="Tải lại">
          <RefreshCw size={16} />
        </button>
      </div>

      {error && <div className="dev-error">{error}</div>}
      {loading ? (
        <div className="dev-empty">Đang tải...</div>
      ) : filtered.length === 0 ? (
        <div className="dev-empty">Chưa có thiết bị nào báo về.</div>
      ) : (
        <div className="dev-list">
          {filtered.map((r, i) => (
            <div key={i} className="dev-row">
              <div className="dev-icon"><Smartphone size={22} /></div>
              <div className="dev-main">
                <div className="dev-name">
                  {r.full_name || r.user_code}
                  <span className="dev-code">{r.user_code}</span>
                </div>
                <div className="dev-meta">
                  {[r.department, deviceLabel(r), osLabel(r)]
                    .filter(Boolean).join(' • ')}
                </div>
                <span className={`dev-presence dev-presence-${presenceStatus(r)}`} title={presenceStatus(r) === 'push' ? 'Có thể nhận thông báo · nhắn/gọi được' : undefined}>
                  {presenceLabel(r)}
                </span>
                <span className="dev-client">{r.client_label || r.client_type || 'Khác'}{r.apk_version_name ? ` • APK ${r.apk_version_name}${r.apk_version_code ? `/${r.apk_version_code}` : ''}` : ''}</span>
                <span className={r.push_registered ? 'dev-push dev-push-ok' : 'dev-push dev-push-missing'}>
                  {r.push_registered ? `Đã đăng ký push${r.push_kind ? ` (${r.push_kind === 'fcm' ? 'FCM' : 'Web'})` : ''}` : 'Chưa đăng ký push'}
                </span>
              </div>
              <div className="dev-side">
                <span className="dev-badge">OTA {r.app_version || '?'}</span>
                <span className="dev-seen">{formatVnDatesInText(r.last_seen)}</span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
