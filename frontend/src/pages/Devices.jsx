import React, { useEffect, useState } from 'react'
import { formatVnDatesInText } from '../utils/date'
import { Smartphone, Search, RefreshCw } from 'lucide-react'
import api from '../services/api'
import './Devices.css'

// Danh sách điện thoại nhân viên đã cài app (tự báo về server) — chỉ admin.
export default function Devices() {
  const [rows, setRows] = useState([])
  const [q, setQ] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  async function load() {
    setLoading(true)
    setError('')
    try {
      const r = await api.get('/devices')
      setRows(r.data?.data || [])
    } catch (e) {
      setError('Không tải được danh sách thiết bị')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { load() }, [])

  const kw = q.trim().toLowerCase()
  const filtered = kw
    ? rows.filter(r => [r.user_code, r.full_name, r.department, r.manufacturer, r.model, r.device_name]
        .join(' ').toLowerCase().includes(kw))
    : rows

  return (
    <div className="dev-wrap">
      <div className="dev-header">
        <h2><Smartphone size={22} /> Điện thoại nhân viên</h2>
        <span className="dev-count">{filtered.length} thiết bị</span>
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
        <button className="dev-refresh" onClick={load} title="Tải lại">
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
                  {[r.department, r.device_name || [r.manufacturer, r.model].filter(Boolean).join(' '),
                    r.os_version ? `Android/OS ${r.os_version}` : '']
                    .filter(Boolean).join(' • ')}
                </div>
              </div>
              <div className="dev-side">
                <span className="dev-badge">App {r.app_version || '?'}</span>
                <span className="dev-seen">{formatVnDatesInText(r.last_seen)}</span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
