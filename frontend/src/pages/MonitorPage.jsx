import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Activity, Database, Server, Layers, Ticket, CheckSquare,
  Calendar, ShieldCheck, Monitor as MonitorIcon, AlertTriangle, RefreshCw,
  Key as KeyIcon, UserCheck, Radio, PhoneCall, Video, Cpu, HardDrive,
  MemoryStick, Pause, Play, Download, Wifi, CheckCircle2, XCircle, Building2,
} from 'lucide-react'
import { formatDate } from '../utils/date'
import { getMonitorStats } from '../services/api'
import { normalizeOnlineUsers } from './monitorUtils'
import './MonitorPage.css'

const REQUEST_TIMEOUT = 10000
const MAX_RETRY_INTERVAL = 60000
const INTERVAL_OPTIONS = [
  { value: 3000, label: '3s' },
  { value: 5000, label: '5s' },
  { value: 10000, label: '10s' },
  { value: 30000, label: '30s' },
]

function fmtUptime(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return '--'
  const seconds = Number(value)
  if (!Number.isFinite(seconds) || seconds < 0) return '--'
  const wholeSeconds = Math.floor(seconds)
  const d = Math.floor(wholeSeconds / 86400)
  const h = Math.floor((wholeSeconds % 86400) / 3600)
  const m = Math.floor((wholeSeconds % 3600) / 60)
  const s = wholeSeconds % 60
  if (d > 0) return `${d}d ${h}h ${m}m`
  if (h > 0) return `${h}h ${m}m ${s}s`
  if (m > 0) return `${m}m ${s}s`
  return `${s}s`
}

function fmtTime(value) {
  if (value === null || value === undefined || value === '') return '--'
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? '--' : date.toLocaleString('vi-VN')
}

function fmtRelativeAge(iso) {
  if (!iso) return '--'
  const t = new Date(iso).getTime()
  if (Number.isNaN(t)) return '--'
  const diff = Math.max(0, Math.floor((Date.now() - t) / 1000))
  if (diff < 5) return 'vừa xong'
  if (diff < 60) return `${diff}s trước`
  if (diff < 3600) return `${Math.floor(diff / 60)}p trước`
  return `${Math.floor(diff / 3600)}g trước`
}

function metric(value) {
  if (value === null || value === undefined || value === '') return '--'
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed.toLocaleString('vi-VN') : '--'
}

function displayText(value) {
  if (typeof value === 'string' && value.trim()) return value
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return '--'
}

function buildSparkPoints(values, minCeiling = 100) {
  if (!Array.isArray(values) || values.length < 2) return ''
  const maxVal = Math.max(minCeiling, ...values.map(v => Number(v) || 0))
  return values
    .map((v, i) => `${(i / (values.length - 1)) * 100},${26 - ((Number(v) || 0) / maxVal) * 22}`)
    .join(' ')
}

function gaugeLevel(pct) {
  if (pct === null || pct === undefined) return 'normal'
  if (pct >= 85) return 'critical'
  if (pct >= 70) return 'warn'
  return 'normal'
}

function normalizeStats(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Dữ liệu giám sát không đúng định dạng')
  }
  for (const key of ['api', 'db', 'modules']) {
    const value = payload[key]
    if (value !== undefined && value !== null && (typeof value !== 'object' || Array.isArray(value))) {
      throw new Error(`Dữ liệu giám sát không hợp lệ (${key})`)
    }
  }
  if (payload.activity !== undefined && !Array.isArray(payload.activity)) {
    throw new Error('Danh sách hoạt động không đúng định dạng')
  }
  const onlineUsers = normalizeOnlineUsers(payload.online_users)
  return {
    ...payload,
    api: payload.api || {},
    db: payload.db || {},
    system: payload.system || {},
    probes: Array.isArray(payload.probes) ? payload.probes : [],
    alerts: Array.isArray(payload.alerts) ? payload.alerts : [],
    history: Array.isArray(payload.history) ? payload.history : [],
    modules: payload.modules || {},
    online_users: onlineUsers,
    presence_summary: payload.presence_summary || {},
    call_media: payload.call_media || {},
    activity: Array.isArray(payload.activity) ? payload.activity : null,
  }
}

function safeErrorMessage(error, timedOut) {
  if (timedOut) return `Request quá thời gian ${REQUEST_TIMEOUT / 1000} giây`
  const status = error?.response?.status
  if (status === 401) return 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn.'
  if (status === 403) return 'Tài khoản hiện tại không có quyền xem trang giám sát.'
  if (status) return `Endpoint giám sát trả về HTTP ${status}.`
  if (error?.code === 'ERR_NETWORK') return 'Không thể kết nối endpoint giám sát.'
  return error?.message || 'Không thể tải dữ liệu giám sát.'
}

const MODULE_CARDS = [
  { key: 'tickets', label: 'Tickets', icon: Ticket, color: '#d97706', route: '/tickets' },
  { key: 'tickets_pending', label: 'Tickets chờ xử lý', icon: AlertTriangle, color: '#dc2626', route: '/tickets', alert: true },
  { key: 'todos', label: 'Todos', icon: CheckSquare, color: '#2563eb', route: '/todos' },
  { key: 'todos_in_progress', label: 'Todos đang làm', icon: RefreshCw, color: '#0284c7', route: '/todos' },
  { key: 'bookings_active', label: 'Booking đang mở', icon: Calendar, color: '#7c3aed', route: '/bookings' },
  { key: 'approvals_pending', label: 'Duyệt chờ xử lý', icon: ShieldCheck, color: '#0a5b35', route: '/approvals', alert: true },
  { key: 'equipment', label: 'Thiết bị', icon: MonitorIcon, color: '#db2777', route: '/equipment' },
  { key: 'licenses', label: 'License', icon: KeyIcon, color: '#059669', route: '/licenses' },
  { key: 'online_users', label: 'Người đang online', icon: UserCheck, color: '#16a34a', route: '/chat' },
]

const ACTIVITY_COLORS = {
  ticket: { label: 'Ticket', color: '#fbbf24' },
  todo: { label: 'Todo', color: '#60a5fa' },
  approval: { label: 'Duyệt', color: '#4ade80' },
}

export default function MonitorPage() {
  const navigate = useNavigate()
  const [stats, setStats] = useState(null)
  const [error, setError] = useState('')
  const [requestFailed, setRequestFailed] = useState(false)
  const [lastRefresh, setLastRefresh] = useState(null)
  const [latencyMs, setLatencyMs] = useState(null)
  const [loading, setLoading] = useState(true)
  const [authStopped, setAuthStopped] = useState(false)
  const [log, setLog] = useState([])
  const [latencyHistory, setLatencyHistory] = useState([])

  // Điều khiển realtime chuẩn Netdata/Beszel
  const [pollInterval, setPollInterval] = useState(5000)
  const [paused, setPaused] = useState(false)
  const [activeTab, setActiveTab] = useState('overview') // 'overview' | 'users' | 'media' | 'logs'

  // Bộ lọc Online Users & Logs
  const [onlineQuery, setOnlineQuery] = useState('')
  const [onlineStatusFilter, setOnlineStatusFilter] = useState('all') // 'all' | 'online' | 'recent' | 'in_call'
  const [onlineDeptFilter, setOnlineDeptFilter] = useState('')
  const [logCopied, setLogCopied] = useState(false)
  const [callLogFilter, setCallLogFilter] = useState('all')
  const [callLogCopied, setCallLogCopied] = useState(false)

  const mountedRef = useRef(false)
  const requestRef = useRef(null)
  const requestSequenceRef = useRef(0)
  const inFlightRef = useRef(false)
  const timerRef = useRef(null)
  const resumeWhenIdleRef = useRef(false)
  const failuresRef = useRef(0)
  const authStoppedRef = useRef(false)
  const pausedRef = useRef(false)
  const pollIntervalRef = useRef(5000)
  const logIdRef = useRef(0)
  const fetchRef = useRef(null)

  useEffect(() => { pausedRef.current = paused }, [paused])
  useEffect(() => { pollIntervalRef.current = pollInterval }, [pollInterval])

  const addLog = useCallback((message) => {
    const timestamp = new Date().toLocaleTimeString('vi-VN', { hour12: false })
    const id = ++logIdRef.current
    setLog(previous => [{ id, text: `[${timestamp}] ${message}` }, ...previous].slice(0, 80))
  }, [])

  const fetchStats = useCallback(async (force = false) => {
    if (!mountedRef.current || document.hidden || authStoppedRef.current || inFlightRef.current) return
    if (pausedRef.current && !force) return

    if (timerRef.current) clearTimeout(timerRef.current)
    timerRef.current = null
    inFlightRef.current = true
    const requestId = ++requestSequenceRef.current
    const controller = new AbortController()
    requestRef.current = controller
    let timedOut = false
    let retryDelay = pollIntervalRef.current
    const startedAt = performance.now()
    const timeoutId = window.setTimeout(() => {
      timedOut = true
      controller.abort()
    }, REQUEST_TIMEOUT)

    setLoading(true)
    try {
      const response = await getMonitorStats({ signal: controller.signal })
      const nextStats = normalizeStats(response?.data)
      const elapsed = Math.max(0, performance.now() - startedAt)
      if (!mountedRef.current || requestId !== requestSequenceRef.current) return

      setStats(nextStats)
      setError('')
      setRequestFailed(false)
      setLastRefresh(new Date())
      setLatencyMs(elapsed)
      setLatencyHistory(prev => [...prev, Math.round(elapsed)].slice(-24))
      failuresRef.current = 0
      const apiStatus = nextStats.api.status ?? '--'
      const dbStatus = nextStats.db.status ?? '--'
      const cpu = nextStats.system?.cpu_pct ?? '--'
      const onlineNow = nextStats.presence_summary?.online_count ?? nextStats.online_users?.length ?? 0
      addLog(`poll /api/monitor/stats → API=${apiStatus} DB=${dbStatus} CPU=${cpu}% Online=${onlineNow} (${Math.round(elapsed)}ms)`)
    } catch (requestError) {
      const wasCancelled = controller.signal.aborted && !timedOut
      if (wasCancelled || !mountedRef.current || requestId !== requestSequenceRef.current) return

      const status = requestError?.response?.status
      const message = safeErrorMessage(requestError, timedOut)
      setLatencyMs(Math.max(0, performance.now() - startedAt))
      setError(message)
      setRequestFailed(true)
      addLog(`ERROR /api/monitor/stats → ${message}`)
      failuresRef.current += 1
      retryDelay = Math.min(pollIntervalRef.current * (2 ** Math.min(failuresRef.current, 4)), MAX_RETRY_INTERVAL)

      if (status === 401 || status === 403) {
        authStoppedRef.current = true
        setAuthStopped(true)
        if (status === 401) {
          sessionStorage.clear()
          navigate('/login', { replace: true })
        }
      }
    } finally {
      window.clearTimeout(timeoutId)
      if (requestId === requestSequenceRef.current) {
        inFlightRef.current = false
        requestRef.current = null
        if (mountedRef.current) setLoading(false)
      }
      if (
        mountedRef.current &&
        !document.hidden &&
        !authStoppedRef.current &&
        !pausedRef.current &&
        requestId === requestSequenceRef.current
      ) {
        const delay = resumeWhenIdleRef.current ? 0 : retryDelay
        resumeWhenIdleRef.current = false
        timerRef.current = window.setTimeout(() => fetchRef.current?.(), delay)
      }
    }
  }, [addLog, navigate])

  useEffect(() => {
    fetchRef.current = fetchStats
  }, [fetchStats])

  useEffect(() => {
    if (!paused && mountedRef.current && !authStoppedRef.current) {
      if (timerRef.current) clearTimeout(timerRef.current)
      timerRef.current = window.setTimeout(() => fetchRef.current?.(), 100)
    } else if (paused && timerRef.current) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [paused, pollInterval])

  useEffect(() => {
    mountedRef.current = true
    authStoppedRef.current = false

    const onVisibilityChange = () => {
      if (document.hidden) {
        if (timerRef.current) clearTimeout(timerRef.current)
        timerRef.current = null
        requestRef.current?.abort()
      } else if (!authStoppedRef.current && !pausedRef.current) {
        if (timerRef.current) clearTimeout(timerRef.current)
        if (inFlightRef.current) {
          resumeWhenIdleRef.current = true
        } else {
          timerRef.current = window.setTimeout(() => fetchRef.current?.(), 0)
        }
      }
    }

    document.addEventListener('visibilitychange', onVisibilityChange)
    if (!document.hidden) fetchRef.current?.()

    return () => {
      mountedRef.current = false
      requestSequenceRef.current += 1
      if (timerRef.current) clearTimeout(timerRef.current)
      timerRef.current = null
      requestRef.current?.abort()
      requestRef.current = null
      inFlightRef.current = false
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [])

  const apiStatus = requestFailed ? 'Mất kết nối' : displayText(stats?.api?.status)
  const dbStatus = requestFailed ? 'Chưa xác định' : displayText(stats?.db?.status)
  const apiOk = !requestFailed && apiStatus === 'OK'
  const dbOk = !requestFailed && dbStatus === 'Connected'
  const uptime = fmtUptime(stats?.api?.uptime_sec)
  const sys = stats?.system || {}
  const probes = stats?.probes || []
  const alerts = stats?.alerts || []
  const history = stats?.history || []
  const presenceSummary = stats?.presence_summary || {}
  const onlineUsers = Array.isArray(stats?.online_users) ? stats.online_users : null
  const onlineCount = presenceSummary.online_count ?? (onlineUsers === null ? null : onlineUsers.length)
  const recentCount = presenceSummary.recent_count ?? 0
  const totalSockets = presenceSummary.total_sockets ?? 0
  const byDepartment = Array.isArray(presenceSummary.by_department) ? presenceSummary.by_department : []
  const modules = stats?.modules || {}

  const dataState = paused
    ? 'Đã tạm dừng live'
    : loading && !stats
      ? 'Đang tải lần đầu'
      : requestFailed && stats
        ? 'Dữ liệu cũ'
        : requestFailed
          ? 'Chưa có dữ liệu'
          : stats
            ? 'Đang giám sát live'
            : 'Chưa có dữ liệu'

  const getModuleValue = key => key === 'online_users' ? metric(onlineCount) : metric(modules[key])

  const serverVersionRaw = displayText(stats?.db?.version)
  const serverVersion = serverVersionRaw === '--' ? '--' : serverVersionRaw.split(' on ')[0]
  const num = v => { const n = Number(v); return Number.isFinite(n) ? n : 0 }
  const pendingTotal = num(modules.tickets_pending) + num(modules.approvals_pending)
  const criticalAlerts = alerts.filter(a => a.level === 'critical')

  const health = requestFailed
    ? { label: 'Mất kết nối', cls: 'bad', note: 'Không lấy được dữ liệu mới từ backend' }
    : !stats
      ? { label: 'Đang kiểm tra', cls: 'pending', note: 'Đang lấy dữ liệu lần đầu' }
      : criticalAlerts.length > 0
        ? { label: 'Cảnh báo nghiêm trọng', cls: 'bad', note: criticalAlerts[0].title }
        : apiOk && dbOk
          ? { label: 'Hệ thống ổn định', cls: 'good', note: pendingTotal > 0 ? `${pendingTotal.toLocaleString('vi-VN')} việc đang chờ xử lý` : 'Tất cả dịch vụ vận hành bình thường' }
          : { label: 'Cần chú ý', cls: 'warn', note: `API ${apiStatus} · DB ${dbStatus}` }

  const latencyLabel = latencyMs === null ? '--' : latencyMs < 300 ? 'Tốt' : latencyMs < 800 ? 'Khá' : latencyMs < 2000 ? 'Chậm' : 'Rất chậm'
  const sparkPoints = buildSparkPoints(latencyHistory, 100)
  const cpuSpark = buildSparkPoints(history.map(h => h.cpu_pct), 100)
  const memSpark = buildSparkPoints(history.map(h => h.mem_pct), 100)
  const onlineSpark = buildSparkPoints(history.map(h => h.online), 10)

  const visibleOnline = useMemo(() => {
    if (onlineUsers === null) return null
    const q = onlineQuery.trim().toLowerCase()
    return onlineUsers.filter(u => {
      if (onlineStatusFilter === 'online' && u.status !== 'online') return false
      if (onlineStatusFilter === 'recent' && u.status !== 'recent') return false
      if (onlineStatusFilter === 'in_call' && !u.in_call) return false
      if (onlineDeptFilter && (u.department || 'Chưa phân phòng') !== onlineDeptFilter) return false
      if (!q) return true
      return [u.full_name, u.employee_code, u.department, u.position].some(x =>
        String(x || '').toLowerCase().includes(q)
      )
    })
  }, [onlineUsers, onlineQuery, onlineStatusFilter, onlineDeptFilter])

  const exportOnlineCsv = () => {
    if (!visibleOnline?.length) return
    const header = ['Ma_NV', 'Ho_ten', 'Phong_ban', 'Chuc_vu', 'Trang_thai', 'So_thiet_bi', 'Dang_goi', 'Hoat_dong_cuoi']
    const rows = visibleOnline.map(u => [
      u.employee_code, u.full_name, u.department, u.position,
      u.status || 'online', u.sockets ?? 1, u.in_call ? 'Co' : 'Khong', u.last_seen_at || '',
    ].map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(','))
    const blob = new Blob(['\uFEFF' + [header.join(','), ...rows].join('\n')], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `online_users_${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }

  const copyLog = async () => {
    try {
      await navigator.clipboard.writeText(log.map(e => e.text).join('\n'))
      setLogCopied(true)
      window.setTimeout(() => setLogCopied(false), 2000)
    } catch { setLogCopied(false) }
  }

  const callMedia = stats?.call_media || {}
  const callSummary = callMedia.summary || {}
  const callTelemetry = Array.isArray(callMedia.telemetry) ? callMedia.telemetry : []
  const rawCallLogs = Array.isArray(callMedia.call_logs) ? callMedia.call_logs : []
  const filteredCallLogs = rawCallLogs.filter(line => {
    if (callLogFilter === 'media') return line.includes('stage=media_stats') || line.includes('stage=stats') || line.includes('audio=')
    if (callLogFilter === 'signal') return line.includes('CALL_') || line.includes('ICE_SERVERS') || line.includes('stage=ice') || line.includes('stage=offer')
    return true
  })
  const copyCallLogs = async () => {
    try {
      await navigator.clipboard.writeText(filteredCallLogs.join('\n'))
      setCallLogCopied(true)
      window.setTimeout(() => setCallLogCopied(false), 2000)
    } catch { setCallLogCopied(false) }
  }
  const fmtHz = hz => {
    const n = Number(hz)
    if (!Number.isFinite(n) || n <= 0) return '--'
    return n >= 1000 ? `${(n / 1000).toFixed(n % 1000 === 0 ? 0 : 1)} kHz (${n.toLocaleString('vi-VN')} Hz)` : `${n} Hz`
  }

  return (
    <div className="monitor-page">
      <div className="monitor-header">
        <div className="monitor-title-section">
          <div className="monitor-title-icon"><Activity size={24} /></div>
          <div>
            <h1 className="monitor-title">Trung tâm Giám sát Hệ thống (Admin)</h1>
            <div className="monitor-subtitle">
              Observability theo chuẩn Beszel · Uptime Kuma · WebRTC Telemetry — tự động đồng bộ mỗi {pollInterval / 1000}s
            </div>
          </div>
        </div>
        <div className="monitor-header-actions">
          <span className={`monitor-pill ${requestFailed ? 'degraded' : apiOk ? 'ok' : stats ? 'degraded' : 'unknown'}`}>
            <Server size={13} /> API {apiStatus}
          </span>
          <span className={`monitor-pill ${requestFailed ? 'unknown' : dbOk ? 'ok' : stats ? 'degraded' : 'unknown'}`}>
            <Database size={13} /> DB {dbStatus}
          </span>
          <select
            className="monitor-interval-select"
            value={pollInterval}
            aria-label="Chu kỳ làm mới"
            onChange={e => setPollInterval(Number(e.target.value))}
          >
            {INTERVAL_OPTIONS.map(opt => (
              <option key={opt.value} value={opt.value}>Mỗi {opt.label}</option>
            ))}
          </select>
          <button
            type="button"
            className={`monitor-refresh ${paused ? 'is-paused' : ''}`}
            onClick={() => setPaused(p => !p)}
            title={paused ? 'Tiếp tục giám sát tự động' : 'Tạm dừng để xem chi tiết'}
          >
            {paused ? <><Play size={14} /> Tiếp tục</> : <><Pause size={14} /> Tạm dừng</>}
          </button>
          <button
            type="button"
            className="monitor-refresh"
            onClick={() => fetchRef.current?.(true)}
            disabled={loading || authStopped}
            title="Làm mới ngay"
          >
            <RefreshCw size={14} className={loading ? 'monitor-spin' : ''} />
            {loading ? 'Đang tải' : 'Làm mới'}
          </button>
        </div>
      </div>

      <div className={`monitor-data-state ${requestFailed ? 'stale' : !stats ? 'pending' : ''}`} role="status" aria-live="polite">
        <span className={`monitor-state-dot ${requestFailed ? 'error' : paused ? 'pending' : stats ? 'fresh' : 'pending'}`} />
        <strong>{dataState}</strong>
        <span>
          {lastRefresh
            ? `Cập nhật cuối: ${fmtTime(lastRefresh)}`
            : loading ? 'Đang lấy dữ liệu từ backend.' : 'Chưa nhận được phản hồi.'}
        </span>
        {latencyMs !== null && <span>Phản hồi: {Math.round(latencyMs)} ms</span>}
        {sys.hostname && <span>Node: {sys.hostname}</span>}
      </div>

      {/* Macro Health Banner */}
      <div className={`monitor-health ${health.cls}`}>
        <div className="monitor-health-main">
          <span className="monitor-health-dot" />
          <div>
            <div className="monitor-health-label">{health.label}</div>
            <div className="monitor-health-note">{health.note}</div>
          </div>
        </div>
        <div className="monitor-health-stats">
          <div className="monitor-hstat">
            <span className="monitor-hstat-val">{latencyMs === null ? '--' : `${Math.round(latencyMs)} ms`}</span>
            <span className="monitor-hstat-lbl">Phản hồi · {latencyLabel}</span>
            {sparkPoints && (
              <svg className="monitor-spark" viewBox="0 0 100 28" preserveAspectRatio="none" aria-hidden="true">
                <polyline points={sparkPoints} fill="none" stroke="#0a5b35" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
              </svg>
            )}
          </div>
          <div className="monitor-hstat">
            <span className="monitor-hstat-val">{uptime}</span>
            <span className="monitor-hstat-lbl">Uptime API</span>
          </div>
          <button type="button" className="monitor-hstat monitor-hstat-btn" onClick={() => setActiveTab('users')}>
            <span className="monitor-hstat-val">
              {onlineCount === null ? '--' : onlineCount.toLocaleString('vi-VN')}
              {presenceSummary.active_employees ? <small className="monitor-hstat-den">/{presenceSummary.active_employees}</small> : null}
            </span>
            <span className="monitor-hstat-lbl">Online ({presenceSummary.online_ratio_pct ?? 0}%) ›</span>
          </button>
          <button type="button" className="monitor-hstat monitor-hstat-btn" onClick={() => setActiveTab('media')}>
            <span className="monitor-hstat-val">{callSummary.active_calls || 0}</span>
            <span className="monitor-hstat-lbl">Cuộc gọi live ›</span>
          </button>
          <button type="button" className="monitor-hstat monitor-hstat-btn" onClick={() => navigate('/tickets')}>
            <span className={`monitor-hstat-val ${pendingTotal > 0 ? 'warn' : ''}`}>{stats ? pendingTotal.toLocaleString('vi-VN') : '--'}</span>
            <span className="monitor-hstat-lbl">Chờ xử lý ›</span>
          </button>
        </div>
      </div>

      {/* Smart Alerts Bar */}
      {alerts.length > 0 && (
        <div className="monitor-alerts-bar">
          {alerts.map((al, i) => (
            <div key={i} className={`monitor-alert-chip is-${al.level}`}>
              <AlertTriangle size={14} />
              <strong>[{al.source}]</strong>
              <span>{al.title}</span>
              {al.detail && <span className="monitor-alert-detail">— {al.detail}</span>}
            </div>
          ))}
        </div>
      )}

      {error && (
        <div className="monitor-error">
          <AlertTriangle size={15} /> {error}
          {requestFailed && stats && <span>Đang giữ số liệu của lần cập nhật thành công gần nhất.</span>}
        </div>
      )}

      {/* Golden Signals (Beszel / Netdata style) */}
      <div className="monitor-golden-grid">
        <div className={`monitor-golden-card level-${gaugeLevel(sys.cpu_pct)}`}>
          <div className="monitor-golden-top">
            <span className="monitor-golden-lbl"><Cpu size={14} /> CPU ({sys.cpu_cores || '--'} core)</span>
            <strong className="monitor-golden-val">{sys.cpu_pct !== undefined && sys.cpu_pct !== null ? `${sys.cpu_pct}%` : '--'}</strong>
          </div>
          <div className="monitor-gauge-track"><div className="monitor-gauge-fill" style={{ width: `${Math.min(100, sys.cpu_pct || 0)}%` }} /></div>
          <div className="monitor-golden-foot">
            <span>Load: {Array.isArray(sys.load_avg) ? sys.load_avg.join(' / ') : '--'}</span>
            {cpuSpark && (
              <svg className="monitor-mini-spark" viewBox="0 0 100 28" preserveAspectRatio="none">
                <polyline points={cpuSpark} fill="none" stroke="currentColor" strokeWidth="2" />
              </svg>
            )}
          </div>
        </div>

        <div className={`monitor-golden-card level-${gaugeLevel(sys.mem_pct)}`}>
          <div className="monitor-golden-top">
            <span className="monitor-golden-lbl"><MemoryStick size={14} /> RAM Hệ thống</span>
            <strong className="monitor-golden-val">{sys.mem_pct !== undefined && sys.mem_pct !== null ? `${sys.mem_pct}%` : '--'}</strong>
          </div>
          <div className="monitor-gauge-track"><div className="monitor-gauge-fill" style={{ width: `${Math.min(100, sys.mem_pct || 0)}%` }} /></div>
          <div className="monitor-golden-foot">
            <span>{sys.mem_used_mb ? `${Math.round(sys.mem_used_mb)} / ${Math.round(sys.mem_total_mb)} MB` : '--'} · API {sys.proc_rss_mb ?? '--'}MB</span>
            {memSpark && (
              <svg className="monitor-mini-spark" viewBox="0 0 100 28" preserveAspectRatio="none">
                <polyline points={memSpark} fill="none" stroke="currentColor" strokeWidth="2" />
              </svg>
            )}
          </div>
        </div>

        <div className={`monitor-golden-card level-${gaugeLevel(sys.disk_pct)}`}>
          <div className="monitor-golden-top">
            <span className="monitor-golden-lbl"><HardDrive size={14} /> Ổ đĩa VPS</span>
            <strong className="monitor-golden-val">{sys.disk_pct !== undefined && sys.disk_pct !== null ? `${sys.disk_pct}%` : '--'}</strong>
          </div>
          <div className="monitor-gauge-track"><div className="monitor-gauge-fill" style={{ width: `${Math.min(100, sys.disk_pct || 0)}%` }} /></div>
          <div className="monitor-golden-foot">
            <span>{sys.disk_used_gb !== undefined && sys.disk_used_gb !== null ? `${sys.disk_used_gb} / ${sys.disk_total_gb} GB` : '--'}</span>
          </div>
        </div>

        <div className="monitor-golden-card level-normal">
          <div className="monitor-golden-top">
            <span className="monitor-golden-lbl"><Wifi size={14} /> Online Realtime</span>
            <strong className="monitor-golden-val">{onlineCount ?? '--'} user</strong>
          </div>
          <div className="monitor-gauge-track"><div className="monitor-gauge-fill" style={{ width: `${Math.min(100, presenceSummary.online_ratio_pct || 0)}%` }} /></div>
          <div className="monitor-golden-foot">
            <span>{totalSockets} socket · {recentCount} vừa hoạt động</span>
            {onlineSpark && (
              <svg className="monitor-mini-spark" viewBox="0 0 100 28" preserveAspectRatio="none">
                <polyline points={onlineSpark} fill="none" stroke="currentColor" strokeWidth="2" />
              </svg>
            )}
          </div>
        </div>
      </div>

      {/* Progressive Disclosure Tabs */}
      <div className="monitor-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={activeTab === 'overview'} className={activeTab === 'overview' ? 'active' : ''} onClick={() => setActiveTab('overview')}>
          <Server size={14} /> Tổng quan &amp; Dịch vụ
        </button>
        <button type="button" role="tab" aria-selected={activeTab === 'users'} className={activeTab === 'users' ? 'active' : ''} onClick={() => setActiveTab('users')}>
          <UserCheck size={14} /> Người dùng Online ({onlineCount ?? 0})
        </button>
        <button type="button" role="tab" aria-selected={activeTab === 'media'} className={activeTab === 'media' ? 'active' : ''} onClick={() => setActiveTab('media')}>
          <Radio size={14} /> Âm thanh / Video ({callSummary.active_calls || 0})
        </button>
        <button type="button" role="tab" aria-selected={activeTab === 'logs'} className={activeTab === 'logs' ? 'active' : ''} onClick={() => setActiveTab('logs')}>
          <Layers size={14} /> Nhật ký &amp; Hoạt động
        </button>
      </div>

      {/* TAB 1: TỔNG QUAN & DỊCH VỤ */}
      {activeTab === 'overview' && (
        <>
          {probes.length > 0 && (
            <div className="monitor-probes-grid">
              {probes.map(p => {
                const isUp = p.status === 'up'
                return (
                  <div key={p.key} className={`monitor-probe-card ${isUp ? 'is-up' : 'is-down'}`}>
                    <div className="monitor-probe-head">
                      <span className="monitor-probe-name">
                        {isUp ? <CheckCircle2 size={15} /> : <XCircle size={15} />}
                        {p.name}
                      </span>
                      <span className={`monitor-probe-badge ${isUp ? 'up' : 'down'}`}>
                        {isUp ? 'UP' : p.status.toUpperCase()}
                      </span>
                    </div>
                    <div className="monitor-probe-detail">{p.detail || '--'}</div>
                    <div className="monitor-probe-meta">
                      Độ trễ: <strong>{p.latency_ms !== null && p.latency_ms !== undefined ? `${p.latency_ms} ms` : '--'}</strong>
                    </div>
                  </div>
                )
              })}
            </div>
          )}

          <div className="monitor-grid">
            {MODULE_CARDS.map(card => {
              const IconComp = card.icon
              const raw = card.key === 'online_users' ? onlineCount : modules[card.key]
              const isAlert = card.alert && Number(raw) > 0
              return (
                <button type="button" key={card.key} className={`monitor-card ${isAlert ? 'alert' : ''}`} onClick={() => card.key === 'online_users' ? setActiveTab('users') : navigate(card.route)} title={`Mở ${card.label}`}>
                  <div className="monitor-card-icon" style={{ color: card.color, background: `${card.color}18` }}>
                    <IconComp size={18} />
                  </div>
                  <div className="monitor-card-info">
                    <div className="monitor-card-val">{getModuleValue(card.key)}{isAlert && <span className="monitor-card-badge">chờ</span>}</div>
                    <div className="monitor-card-lbl">{card.label}</div>
                  </div>
                </button>
              )
            })}
          </div>

          <div className="monitor-terminal">
            <div className="monitor-term-titlebar">
              <span className="monitor-dot red" />
              <span className="monitor-dot yellow" />
              <span className="monitor-dot green" />
              <span className="monitor-term-title">ops@goldenfarm:~$ monitor --live --probes</span>
            </div>
            <div className="monitor-term-body">
              <div className="monitor-line">
                <span className="monitor-tag-yellow">[API]</span>
                <span className="monitor-text">app={displayText(stats?.api?.app)} ver={displayText(stats?.api?.version)} status="{apiStatus}" uptime={uptime}</span>
              </div>
              <div className="monitor-line">
                <span className="monitor-tag-blue">[DB]</span>
                <span className="monitor-text">{dbStatus} — {serverVersion} · {metric(stats?.db?.active_tables)} tables · {metric(stats?.db?.total_employees)} NV · latency={stats?.db?.latency_ms ?? '--'}ms · cache={stats?.db?.cache_hit_pct ?? '--'}%</span>
              </div>
              <div className="monitor-line">
                <span className="monitor-tag-yellow">[HOST]</span>
                <span className="monitor-text">node={sys.hostname || '--'} cpu={sys.cpu_pct ?? '--'}% ram={sys.mem_pct ?? '--'}% disk={sys.disk_pct ?? '--'}% rss={sys.proc_rss_mb ?? '--'}MB</span>
              </div>
            </div>
          </div>
        </>
      )}

      {/* TAB 2: NGƯỜI DÙNG ONLINE TỰ ĐỘNG */}
      {activeTab === 'users' && (
        <div className="monitor-log-section">
          <div className="monitor-log-header monitor-online-header">
            <UserCheck size={15} />
            <span>Giám sát Người dùng trực tuyến (Tự động)</span>
            <span className="monitor-online-count">
              <strong>{onlineCount === null ? '--' : onlineCount.toLocaleString('vi-VN')}</strong>
              <span>online</span>
            </span>
            <span className="monitor-media-live">
              {totalSockets} thiết bị · {recentCount} vừa hoạt động
            </span>
            <button type="button" className="monitor-copy-log" onClick={exportOnlineCsv} disabled={!visibleOnline?.length}>
              <Download size={12} /> Xuất CSV
            </button>
          </div>

          {byDepartment.length > 0 && (
            <div className="monitor-dept-chips">
              <button
                type="button"
                className={`monitor-dept-chip ${onlineDeptFilter === '' ? 'active' : ''}`}
                onClick={() => setOnlineDeptFilter('')}
              >
                <Building2 size={12} /> Tất cả phòng ({onlineCount ?? 0})
              </button>
              {byDepartment.map(d => (
                <button
                  type="button"
                  key={d.department}
                  className={`monitor-dept-chip ${onlineDeptFilter === d.department ? 'active' : ''}`}
                  onClick={() => setOnlineDeptFilter(prev => prev === d.department ? '' : d.department)}
                >
                  {d.department} <strong>{d.count}</strong>
                </button>
              ))}
            </div>
          )}

          <div className="monitor-online-toolbar">
            <input
              className="monitor-online-input"
              value={onlineQuery}
              onChange={e => setOnlineQuery(e.target.value)}
              placeholder="Tìm tên, mã NV, phòng ban, chức vụ…"
              aria-label="Tìm người đang online"
            />
            <div className="monitor-online-status-pills">
              <button type="button" className={onlineStatusFilter === 'all' ? 'active' : ''} onClick={() => setOnlineStatusFilter('all')}>Tất cả</button>
              <button type="button" className={onlineStatusFilter === 'online' ? 'active' : ''} onClick={() => setOnlineStatusFilter('online')}>Đang online</button>
              <button type="button" className={onlineStatusFilter === 'recent' ? 'active' : ''} onClick={() => setOnlineStatusFilter('recent')}>Vừa hoạt động</button>
              <button type="button" className={onlineStatusFilter === 'in_call' ? 'active' : ''} onClick={() => setOnlineStatusFilter('in_call')}>Đang gọi</button>
            </div>
          </div>

          <div className="monitor-online-body monitor-online-body-tall">
            {onlineUsers === null && <div className="monitor-log-empty">Danh sách online chưa có dữ liệu.</div>}
            {onlineUsers?.length === 0 && !requestFailed && <div className="monitor-log-empty">Không có ai đang trực tuyến.</div>}
            {visibleOnline?.length === 0 && onlineUsers?.length > 0 && <div className="monitor-log-empty">Không khớp người dùng nào với bộ lọc hiện tại.</div>}
            {visibleOnline?.map(user => {
              const isOnline = (user.status || 'online') === 'online'
              const initials = (user.full_name || user.employee_code || '?').trim().split(/\s+/).slice(-1)[0].charAt(0).toUpperCase()
              return (
                <div key={user.employee_code} className="monitor-online-item monitor-online-row">
                  <div className="monitor-online-avatar">
                    {initials}
                    <span className={`monitor-online-dot ${isOnline ? '' : 'is-recent'}`} />
                  </div>
                  <div className="monitor-online-info">
                    <div className="monitor-online-name-row">
                      <span className="monitor-online-name">{displayText(user.full_name) !== '--' ? displayText(user.full_name) : displayText(user.employee_code)}</span>
                      <span className={`monitor-user-badge ${isOnline ? 'online' : 'recent'}`}>
                        {isOnline ? 'Online' : 'Vừa hoạt động'}
                      </span>
                      {user.in_call && (
                        <span className="monitor-user-badge call"><PhoneCall size={10} /> Đang gọi</span>
                      )}
                    </div>
                    <span className="monitor-online-meta">
                      {displayText(user.employee_code)}
                      {displayText(user.department) !== '--' ? ` · ${displayText(user.department)}` : ''}
                      {displayText(user.position) !== '--' ? ` · ${displayText(user.position)}` : ''}
                    </span>
                  </div>
                  <div className="monitor-online-right">
                    <span className="monitor-online-sockets">{user.sockets || 0} thiết bị</span>
                    <span className="monitor-online-age">{fmtRelativeAge(user.last_seen_at)}</span>
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* TAB 3: ÂM THANH / VIDEO & CALL LOG */}
      {activeTab === 'media' && (
        <div className="monitor-log-section">
          <div className="monitor-log-header monitor-media-header">
            <Radio size={15} />
            <span>Giám sát Tần số Âm thanh &amp; Video cuộc gọi (WebRTC)</span>
            <span className={`monitor-media-live ${callSummary.active_calls > 0 ? 'is-live' : ''}`}>
              <PhoneCall size={12} /> {callSummary.active_calls || 0} cuộc gọi đang chạy
            </span>
            <span className="monitor-log-updated">
              {callSummary.last_seen ? `mẫu cuối ${fmtTime(callSummary.last_seen)}` : 'Chờ cuộc gọi mới'}
            </span>
          </div>

          <div className="monitor-media-kpis">
            <div className="monitor-media-kpi">
              <span className="monitor-media-kpi-lbl">Tần số âm thanh</span>
              <strong className="monitor-media-kpi-val">
                {callSummary.audio_sample_rate_hz ? fmtHz(callSummary.audio_sample_rate_hz) : '--'}
              </strong>
              <span className="monitor-media-kpi-sub">
                Codec: {callSummary.audio_codec || '--'} · Bitrate: {callSummary.audio_tx_kbps ?? '--'}/{callSummary.audio_rx_kbps ?? '--'} kbps
              </span>
            </div>
            <div className="monitor-media-kpi">
              <span className="monitor-media-kpi-lbl"><Video size={12} /> Tần số / FPS Video</span>
              <strong className="monitor-media-kpi-val">
                {callSummary.video_width && callSummary.video_height
                  ? `${callSummary.video_width}×${callSummary.video_height} @ ${callSummary.video_fps || 0} fps`
                  : 'Không bật video'}
              </strong>
              <span className="monitor-media-kpi-sub">
                Clock: {callSummary.video_clock_rate_hz ? `${Math.round(callSummary.video_clock_rate_hz / 1000)} kHz` : '--'} · Codec: {callSummary.video_codec || '--'} · {callSummary.video_tx_kbps ?? '--'}/{callSummary.video_rx_kbps ?? '--'} kbps
              </span>
            </div>
            <div className="monitor-media-kpi">
              <span className="monitor-media-kpi-lbl">Chất lượng đường truyền</span>
              <strong className="monitor-media-kpi-val">
                RTT {callSummary.rtt_ms ?? '--'} ms · Jitter {callSummary.audio_jitter_ms ?? '--'} ms
              </strong>
              <span className="monitor-media-kpi-sub">
                Mất gói âm thanh: {callSummary.audio_packets_lost ?? 0} gói
              </span>
            </div>
          </div>

          {callTelemetry.length > 0 && (
            <div className="monitor-media-table-wrap">
              <table className="monitor-media-table">
                <thead>
                  <tr>
                    <th>Thời gian</th>
                    <th>User / Thiết bị</th>
                    <th>Loại / ICE</th>
                    <th>Âm thanh (Hz / Codec / kbps / Jitter / Loss)</th>
                    <th>Video (WxH @ FPS / Clock / kbps)</th>
                    <th>RTT</th>
                  </tr>
                </thead>
                <tbody>
                  {callTelemetry.slice(0, 20).map((item, idx) => {
                    const m = item.metrics || {}
                    return (
                      <tr key={`${item.ts}-${item.user_code}-${idx}`}>
                        <td>{fmtTime(item.time)}</td>
                        <td>
                          <strong>{item.user_code || '--'}</strong>
                          <div className="monitor-media-sub">{item.platform || '--'}</div>
                        </td>
                        <td>
                          <span className={`monitor-media-tag ${m.ice === 'connected' || m.ice === 'completed' ? 'ok' : 'warn'}`}>
                            {m.call_type === 'video' ? 'Video' : 'Thoại'} · {m.ice || '--'}
                          </span>
                        </td>
                        <td>
                          <strong>{m.audio_sample_rate_hz ? `${Math.round(m.audio_sample_rate_hz / 1000)}kHz` : '--'}</strong> ({m.audio_codec || 'opus'})
                          <div className="monitor-media-sub">
                            {m.audio_tx_kbps ?? 0}/{m.audio_rx_kbps ?? 0} kbps · Jitter {m.audio_jitter_ms ?? 0}ms · Loss {m.audio_packets_lost ?? 0} · Mic {m.audio_level_pct ?? 0}%
                          </div>
                        </td>
                        <td>
                          {m.call_type === 'video' ? (
                            <>
                              <strong>{m.video_width || 0}×{m.video_height || 0}@{m.video_fps || 0}fps</strong>
                              <div className="monitor-media-sub">
                                {m.video_clock_rate_hz ? `${Math.round(m.video_clock_rate_hz / 1000)}kHz` : '--'} ({m.video_codec || 'vp8'}) · {m.video_tx_kbps ?? 0}/{m.video_rx_kbps ?? 0} kbps
                              </div>
                            </>
                          ) : <span className="monitor-media-sub">Tắt video</span>}
                        </td>
                        <td>{m.rtt_ms ? `${m.rtt_ms} ms` : '--'}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}

          <div className="monitor-media-logbar">
            <div className="monitor-media-filters">
              <button type="button" className={callLogFilter === 'all' ? 'active' : ''} onClick={() => setCallLogFilter('all')}>Tất cả ({rawCallLogs.length})</button>
              <button type="button" className={callLogFilter === 'media' ? 'active' : ''} onClick={() => setCallLogFilter('media')}>Âm thanh / Video</button>
              <button type="button" className={callLogFilter === 'signal' ? 'active' : ''} onClick={() => setCallLogFilter('signal')}>Tín hiệu / ICE</button>
            </div>
            <button type="button" className="monitor-copy-log" onClick={copyCallLogs} disabled={filteredCallLogs.length === 0}>
              {callLogCopied ? 'Đã chép ✓' : 'Sao chép log gọi'}
            </button>
          </div>
          <div className="monitor-log-body monitor-call-log-body">
            {filteredCallLogs.length === 0 && (
              <div className="monitor-log-empty">Chưa có log cuộc gọi nào (khi có cuộc gọi thoại/video, thông số tần số Hz, FPS, bitrate, jitter sẽ hiện tại đây).</div>
            )}
            {filteredCallLogs.map((line, i) => (
              <div key={i} className="monitor-log-line" title={line}>{line}</div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 4: NHẬT KÝ & HOẠT ĐỘNG */}
      {activeTab === 'logs' && (
        <>
          <div className="monitor-log-section">
            <div className="monitor-log-header">
              <Layers size={15} />
              <span>Nhật ký thăm dò (Poll Log)</span>
              <span className="monitor-log-updated">{lastRefresh ? `cập nhật ${fmtTime(lastRefresh)}` : ''}</span>
              <button type="button" className="monitor-copy-log" onClick={copyLog} disabled={log.length === 0}>{logCopied ? 'Đã chép ✓' : 'Sao chép log'}</button>
            </div>
            <div className="monitor-log-body">
              {log.length === 0 && <div className="monitor-log-empty">Đang chờ dữ liệu...</div>}
              {log.map(entry => <div key={entry.id} className="monitor-log-line">{entry.text}</div>)}
            </div>
          </div>

          {stats?.activity?.length > 0 && (
            <div className="monitor-log-section">
              <div className="monitor-log-header">
                <Activity size={15} />
                <span>Hoạt động hệ thống gần đây</span>
              </div>
              <div className="monitor-log-body">
                {stats.activity.map((activity, index) => {
                  const type = displayText(activity?.type) === '--' ? '' : displayText(activity.type)
                  const meta = ACTIVITY_COLORS[type] || { label: type || '--', color: '#94a3b8' }
                  const key = activity?.id || `${type}-${activity?.updated_at || ''}-${activity?.title || ''}-${index}`
                  let updatedAt = '--'
                  if (activity?.updated_at) {
                    try { updatedAt = formatDate(activity.updated_at) || '--' } catch { updatedAt = '--' }
                  }
                  return (
                    <div key={key} className="monitor-line">
                      <span className="monitor-tag" style={{ color: meta.color }}>[{meta.label}]</span>
                      <span className="monitor-text">{displayText(activity?.title) === '--' ? '(không tiêu đề)' : displayText(activity.title)}</span>
                      <span className="monitor-sep">|</span>
                      <span className="monitor-text">{displayText(activity?.status)}</span>
                      <span className="monitor-sep">|</span>
                      <span className="monitor-text dim">{updatedAt}</span>
                    </div>
                  )
                })}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  )
}
