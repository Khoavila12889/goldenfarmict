import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  Archive,
  ArrowRight,
  CheckCircle2,
  Clock,
  Database,
  Download,
  Eye,
  FolderArchive,
  HardDrive,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import {
  createModuleBackup,
  deleteModuleBackup,
  downloadModuleBackup,
  getBackupOverview,
  getBackupSchedule,
  getModuleBackups,
  inspectModuleBackup,
  restoreModuleBackup,
  getServerBackup,
  restoreTestServerBackup,
  runBackupScheduleNow,
  runServerBackupNow,
  saveBackupSchedule,
  saveServerBackupSchedule,
  serverBackupDownloadTicket,
  scanModuleBackup,
  uploadModuleBackup,
} from '../services/api'
import './AdminBackups.css'

const today = new Date()
const endDefault = new Date(today.getFullYear(), today.getMonth(), 0).toISOString().slice(0, 10)
const startDefault = new Date(today.getFullYear(), today.getMonth() - 1, 1).toISOString().slice(0, 10)

const DIST_COLORS = ['#0a5b35', '#0284c7', '#d97706', '#7c3aed', '#64748b']

const errorText = (error, fallback) =>
  typeof error?.response?.data?.detail === 'string' ? error.response.data.detail : fallback

function formatBytes(bytes) {
  const n = Number(bytes || 0)
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

function formatDateTime(iso) {
  if (!iso) return '—'
  try {
    return new Date(iso).toLocaleString('vi-VN')
  } catch {
    return iso
  }
}


// ─── Backup máy chủ (systemd timer, DB + file + hạ tầng) ─────────
function ServerBackupPanel() {
  const [data, setData] = useState(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [form, setForm] = useState({ hour: 2, minute: 0, retention_days: 14 })
  const load = async () => {
    const d = (await getServerBackup()).data?.data
    setData(d)
    if (d?.schedule) setForm({ hour: d.schedule.hour ?? 2, minute: d.schedule.minute ?? 0, retention_days: d.schedule.retention_days ?? 14 })
    return d
  }
  useEffect(() => { load().catch(() => setError('Không tải được trạng thái backup máy chủ.')) }, [])
  useEffect(() => {
    if (!data?.running && !data?.pending_request) return
    const t = setInterval(() => load().catch(() => {}), 5000)
    return () => clearInterval(t)
  }, [data?.running, data?.pending_request])
  const act = async (key, fn, okText) => {
    setBusy(key); setError(''); setNotice('')
    try { await fn(); setNotice(okText); await load() }
    catch (err) { setError(errorText(err, 'Không thực hiện được tác vụ backup máy chủ.')) }
    finally { setBusy('') }
  }
  const download = async filename => {
    if (!confirm(`Tải ${filename}?\nGói chứa DB, file nghiệp vụ và cấu hình hạ tầng — chỉ lưu nơi an toàn.`)) return
    setBusy(filename); setError('')
    try {
      const url = (await serverBackupDownloadTicket(filename)).data?.data?.url
      window.location.href = url
    } catch (err) { setError(errorText(err, 'Không tạo được link tải backup.')) }
    finally { setBusy('') }
  }
  const sch = data?.schedule || form
  const last = data?.archives?.[0]
  const running = data?.running || data?.pending_request
  return (
    <section className="backup-panel server-backup-panel" aria-label="Backup máy chủ tự động">
      <div className="server-backup-head">
        <div>
          <h2><HardDrive size={18} aria-hidden="true" /> Backup máy chủ tự động</h2>
          <p className="section-sub">Toàn bộ PostgreSQL + file nghiệp vụ + cấu hình hạ tầng, chạy {String(sch.hour).padStart(2,'0')}:{String(sch.minute).padStart(2,'0')} hằng ngày, giữ {sch.retention_days} ngày (~{sch.retention_days} bản).</p>
        </div>
        <span className={`badge ${running ? 'warn' : data?.timer_active ? 'safe' : 'neutral'}`}>
          {running ? 'Đang chạy…' : data?.timer_active ? 'Lịch đang bật' : 'Chưa rõ lịch'}
        </span>
      </div>
      {error && <div className="backup-alert error" role="alert">{error}</div>}
      {notice && <div className="backup-alert success" role="status">{notice}</div>}
      <div className="server-backup-kpis">
        <div><small>Bản gần nhất</small><b>{last ? formatBytes(last.size) : 'Chưa có'}</b><span>{last ? formatDateTime(last.created_at) : '—'}</span></div>
        <div><small>Kho backup máy chủ</small><b>{data?.archive_count ?? 0} gói · {formatBytes(data?.total_bytes)}</b><span>Đĩa trống {formatBytes(data?.disk_free_bytes)}</span></div>
        <div><small>Lần chạy gần nhất</small><b>{data?.last_status === 'ok' ? 'Thành công' : data?.last_status === 'error' ? 'Thất bại' : '—'}</b><span>{data?.last_run_at ? formatDateTime(data.last_run_at) : 'Theo lịch 02:00'}</span></div>
        <div><small>Restore thử DB tạm</small><b>{data?.last_restore_test ? (data.last_restore_test.ok ? 'Đạt' : 'Lỗi') : 'Chưa thử'}</b><span>{data?.last_restore_test?.ok ? `${data.last_restore_test.tables} bảng · ${data.last_restore_test.users} user` : 'Không đụng DB thật'}</span></div>
      </div>
      {data?.last_error && <div className="backup-alert error" role="alert">{data.last_error}</div>}
      <div className="server-backup-actions">
        <button type="button" className="btn-primary" disabled={!!busy || running}
          onClick={() => confirm('Chạy backup máy chủ ngay bây giờ?') && act('run', runServerBackupNow, 'Đã xếp hàng chạy backup máy chủ, trạng thái tự cập nhật.')}>
          <Play size={15} aria-hidden="true" /> Chạy backup ngay
        </button>
        <label>Giờ<input type="number" min="0" max="23" value={form.hour} onChange={e => setForm(f => ({ ...f, hour: Number(e.target.value) }))} /></label>
        <label>Phút<input type="number" min="0" max="59" value={form.minute} onChange={e => setForm(f => ({ ...f, minute: Number(e.target.value) }))} /></label>
        <label>Giữ (ngày)<input type="number" min="1" max="30" value={form.retention_days} onChange={e => setForm(f => ({ ...f, retention_days: Number(e.target.value) }))} /></label>
        <button type="button" disabled={!!busy || running} onClick={() => act('schedule', () => saveServerBackupSchedule(form), 'Đã xếp hàng áp lịch backup mới.')}>Lưu lịch</button>
        <button type="button" disabled={!!busy} onClick={() => load().catch(() => {})}><RefreshCw size={15} aria-hidden="true" /> Làm mới</button>
      </div>
      <div className="archive-list server-backup-list">
        {(data?.archives || []).map(item => (
          <div className="backup-row" key={item.filename}>
            <div className="backup-row-info">
              <div className="backup-row-title"><b>{item.filename}</b><span className="badge brand">Máy chủ</span></div>
              <small>{formatBytes(item.size)} · {formatDateTime(item.created_at)}</small>
            </div>
            <div className="backup-row-actions">
              <button type="button" disabled={!!busy || running} title="Restore thử vào DB tạm" aria-label={`Restore thử ${item.filename}`}
                onClick={() => confirm(`Restore thử ${item.filename} vào DB tạm?\nKhông ghi đè DB thật.`) && act(item.filename, () => restoreTestServerBackup(item.filename), 'Đã xếp hàng restore thử DB tạm.')}>
                <RotateCcw size={15} aria-hidden="true" />
              </button>
              <button type="button" disabled={!!busy} title="Tải xuống" aria-label={`Tải ${item.filename}`} onClick={() => download(item.filename)}>
                <Download size={15} aria-hidden="true" />
              </button>
            </div>
          </div>
        ))}
        {data && !data.archives?.length && <p className="empty-text">Chưa có gói backup máy chủ nào.</p>}
      </div>
      {!!data?.log_tail?.length && (
        <details className="server-backup-log">
          <summary>Log backup gần nhất</summary>
          <pre>{data.log_tail.join('\n')}</pre>
        </details>
      )}
      <p className="section-sub">Restore đè DB thật không mở từ giao diện này để tránh mất dữ liệu; chỉ restore thử DB tạm.</p>
    </section>
  )
}

export default function AdminBackups() {
  const [tab, setTab] = useState('overview') // overview | module | archives
  const [overview, setOverview] = useState(null)
  const [backups, setBackups] = useState([])
  const [schedule, setSchedule] = useState(null)
  const [scheduleForm, setScheduleForm] = useState({
    enabled: false,
    hour: 2,
    minute: 0,
    retention_count: 7,
    include_sensitive: false,
  })

  // Overview filters
  const [fullSensitive, setFullSensitive] = useState(false)
  const [modSearch, setModSearch] = useState('')
  const [modFilter, setModFilter] = useState('all') // all | cleanup | sensitive | files

  // Per-module backup state
  const [moduleKey, setModuleKey] = useState('todos')
  const [railSearch, setRailSearch] = useState('')
  const [startDate, setStartDate] = useState(startDefault)
  const [endDate, setEndDate] = useState(endDefault)
  const [preview, setPreview] = useState(null)
  const [selected, setSelected] = useState([])
  const [cleanup, setCleanup] = useState(false)
  const [modSensitive, setModSensitive] = useState(false)

  // Archive list filter & inspect modal
  const [filterModule, setFilterModule] = useState('all')
  const [archiveSearch, setArchiveSearch] = useState('')
  const [inspectData, setInspectData] = useState(null)

  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const fileRef = useRef(null)
  const modalCloseRef = useRef(null)

  const modules = overview?.modules || []
  const currentMod = useMemo(
    () => modules.find(m => m.key === moduleKey) || null,
    [modules, moduleKey],
  )
  const selectedCount = selected.length
  const allSelected = useMemo(
    () => !!preview?.records?.length && selectedCount === preview.records.length,
    [preview, selectedCount],
  )

  // Storage distribution breakdown (top 4 modules + others)
  const distribution = useMemo(() => {
    const ranked = modules
      .map(m => ({
        key: m.key,
        label: m.label,
        totalBytes: Number(m.db_bytes || 0) + Number(m.file_bytes || 0),
      }))
      .filter(m => m.totalBytes > 0)
      .sort((a, b) => b.totalBytes - a.totalBytes)

    const grandTotal = ranked.reduce((sum, item) => sum + item.totalBytes, 0)
    if (!grandTotal) return { total: 0, slices: [] }

    const top = ranked.slice(0, 4)
    const restBytes = ranked.slice(4).reduce((sum, item) => sum + item.totalBytes, 0)
    const slices = [
      ...top,
      ...(restBytes > 0 ? [{ key: 'others', label: 'Các module khác', totalBytes: restBytes }] : []),
    ].map((item, idx) => ({
      ...item,
      pct: Math.max(1, Math.round((item.totalBytes / grandTotal) * 100)),
      color: DIST_COLORS[idx % DIST_COLORS.length],
    }))
    return { total: grandTotal, slices }
  }, [modules])

  const filteredOverviewModules = useMemo(() => {
    const q = modSearch.trim().toLowerCase()
    return modules.filter(m => {
      if (modFilter === 'cleanup' && !m.cleanup_allowed) return false
      if (modFilter === 'sensitive' && !m.sensitive) return false
      if (modFilter === 'files' && !(m.file_count > 0)) return false
      if (!q) return true
      return (
        m.label.toLowerCase().includes(q) ||
        m.description.toLowerCase().includes(q) ||
        m.key.toLowerCase().includes(q)
      )
    })
  }, [modules, modSearch, modFilter])

  const filteredRailModules = useMemo(() => {
    const q = railSearch.trim().toLowerCase()
    if (!q) return modules
    return modules.filter(
      m => m.label.toLowerCase().includes(q) || m.key.toLowerCase().includes(q),
    )
  }, [modules, railSearch])

  const filteredBackups = useMemo(() => {
    const q = archiveSearch.trim().toLowerCase()
    return backups.filter(b => {
      if (filterModule === 'auto' && !b.auto_generated) return false
      if (filterModule !== 'all' && filterModule !== 'auto' && b.module !== filterModule) return false
      if (!q) return true
      return (
        (b.filename || '').toLowerCase().includes(q) ||
        (b.label || '').toLowerCase().includes(q) ||
        (b.created_by || '').toLowerCase().includes(q)
      )
    })
  }, [backups, filterModule, archiveSearch])

  const loadAll = async () => {
    setBusy(true)
    setError('')
    try {
      const [ovRes, bkRes, schRes] = await Promise.all([
        getBackupOverview(),
        getModuleBackups(),
        getBackupSchedule(),
      ])
      setOverview(ovRes.data?.data || null)
      setBackups(bkRes.data?.data || [])
      const sch = schRes.data?.data || null
      setSchedule(sch)
      if (sch) {
        setScheduleForm({
          enabled: !!sch.enabled,
          hour: Number(sch.hour ?? 2),
          minute: Number(sch.minute ?? 0),
          retention_count: Number(sch.retention_count ?? 7),
          include_sensitive: !!sch.include_sensitive,
        })
      }
    } catch (err) {
      setError(errorText(err, 'Không thể tải dữ liệu backup hệ thống.'))
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    loadAll()
  }, [])

  // Keyboard Escape + focus for Inspect modal
  useEffect(() => {
    if (!inspectData) return
    modalCloseRef.current?.focus()
    const onKeyDown = e => {
      if (e.key === 'Escape') setInspectData(null)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [inspectData])

  const resetModulePreview = () => {
    setPreview(null)
    setSelected([])
    setCleanup(false)
    setError('')
  }

  const openModuleInTab = key => {
    setModuleKey(key)
    resetModulePreview()
    setTab('module')
  }

  const createFullBackup = async () => {
    const sensText = fullSensitive
      ? 'CÓ kèm file nhạy cảm (AI key, Website Bot token, Công thức sản xuất)'
      : 'KHÔNG kèm file nhạy cảm (ai-llm, website-bot, private_formulas)'
    if (!confirm(`Tạo Full System Backup toàn bộ hệ thống?\n(${sensText})`)) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const res = (await createModuleBackup('full', null, null, [], false, fullSensitive)).data?.data
      setNotice(
        `Đã tạo Full Backup ${res.filename} (${res.record_count.toLocaleString('vi-VN')} bản ghi, ${res.file_count} file, ${formatBytes(res.size)}).`,
      )
      await loadAll()
      setTab('archives')
    } catch (err) {
      setError(errorText(err, 'Không thể tạo Full System Backup.'))
    } finally {
      setBusy(false)
    }
  }

  const quickSnapshotModule = async mod => {
    if (!confirm(`Tạo snapshot toàn bộ module "${mod.label}"?`)) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const res = (await createModuleBackup(mod.key, null, null, [], false, mod.key !== 'system')).data?.data
      if (!res?.filename) {
        setNotice(`Module "${mod.label}" hiện không có dữ liệu để backup.`)
      } else {
        setNotice(
          `Đã tạo snapshot ${res.filename} (${res.record_count.toLocaleString('vi-VN')} bản ghi, ${res.file_count} file, ${formatBytes(res.size)}).`,
        )
        await loadAll()
      }
    } catch (err) {
      setError(errorText(err, `Không thể tạo snapshot cho ${mod.label}.`))
    } finally {
      setBusy(false)
    }
  }

  const scan = async () => {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const data = (await scanModuleBackup(moduleKey, startDate, endDate)).data?.data
      setPreview(data)
      setSelected((data?.records || []).map(row => row.id))
      setCleanup(false)
    } catch (err) {
      setError(errorText(err, 'Không thể scan dữ liệu module.'))
    } finally {
      setBusy(false)
    }
  }

  const createFromModuleTab = async () => {
    const isSnapshot = preview?.mode === 'snapshot' || !currentMod?.supports_date_filter
    if (!isSnapshot && !selectedCount) {
      return setError('Chọn ít nhất một bản ghi.')
    }
    const label = currentMod?.label || moduleKey
    const action = cleanup ? 'backup và dọn dữ liệu' : 'tạo snapshot'
    const countText = isSnapshot ? `${preview?.record_count || 0} bản ghi` : `${selectedCount} bản ghi`
    if (!confirm(`Xác nhận ${action} (${countText}) của module "${label}"?`)) return

    setBusy(true)
    setError('')
    setNotice('')
    try {
      const res = (
        await createModuleBackup(
          moduleKey,
          isSnapshot ? null : startDate,
          isSnapshot ? null : endDate,
          isSnapshot ? [] : selected,
          cleanup,
          moduleKey === 'system' ? modSensitive : true,
        )
      ).data?.data
      if (!res?.filename) {
        setNotice('Không có bản ghi hoặc file nào để tạo backup.')
      } else {
        setNotice(
          `Đã tạo ${res.filename} (${res.record_count.toLocaleString('vi-VN')} bản ghi, ${res.file_count} file, ${formatBytes(res.size)}).`,
        )
      }
      await loadAll()
      resetModulePreview()
    } catch (err) {
      setError(errorText(err, 'Không thể tạo backup module.'))
    } finally {
      setBusy(false)
    }
  }

  const upload = async event => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const res = (await uploadModuleBackup(file)).data?.data
      setNotice(`Đã tải lên ${res.filename} (${res.record_count} bản ghi, ${formatBytes(res.size)}).`)
      await loadAll()
      setTab('archives')
    } catch (err) {
      setError(errorText(err, 'Không thể upload backup.'))
    } finally {
      setBusy(false)
    }
  }

  const inspectFile = async filename => {
    setBusy(true)
    setError('')
    try {
      const data = (await inspectModuleBackup(filename)).data?.data
      setInspectData(data)
    } catch (err) {
      setError(errorText(err, 'Không thể kiểm tra gói backup.'))
    } finally {
      setBusy(false)
    }
  }

  const restore = async filename => {
    if (
      !confirm(
        `Khôi phục dữ liệu từ ${filename}?\n• Bản ghi đã tồn tại trong DB sẽ được giữ nguyên (bỏ qua).\n• File vật lý đã tồn tại sẽ không bị ghi đè.`,
      )
    ) {
      return
    }
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const result = (await restoreModuleBackup(filename)).data?.data
      setNotice(
        `Khôi phục xong ${filename}: thêm ${result.restored_records} bản ghi, bỏ qua ${result.skipped_records} bản ghi đã có, khôi phục ${result.restored_files} file.`,
      )
      setInspectData(null)
      await loadAll()
    } catch (err) {
      setError(errorText(err, 'Không thể khôi phục backup.'))
    } finally {
      setBusy(false)
    }
  }

  const download = async filename => {
    try {
      const response = await downloadModuleBackup(filename)
      const url = URL.createObjectURL(response.data)
      const a = document.createElement('a')
      a.href = url
      a.download = filename
      a.click()
      URL.revokeObjectURL(url)
    } catch (err) {
      setError(errorText(err, 'Không thể tải xuống file backup.'))
    }
  }

  const remove = async filename => {
    if (!confirm(`Xóa vĩnh viễn ${filename} khỏi server?`)) return
    setBusy(true)
    setError('')
    try {
      await deleteModuleBackup(filename)
      setNotice(`Đã xóa ${filename}.`)
      await loadAll()
    } catch (err) {
      setError(errorText(err, 'Không thể xóa backup.'))
    } finally {
      setBusy(false)
    }
  }

  const handleSaveSchedule = async () => {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const res = (
        await saveBackupSchedule({
          ...scheduleForm,
          modules: ['full'],
        })
      ).data?.data
      setSchedule(res)
      setNotice('Đã lưu cấu hình lịch Auto-Backup.')
    } catch (err) {
      setError(errorText(err, 'Không thể lưu cấu hình lịch tự động.'))
    } finally {
      setBusy(false)
    }
  }

  const handleRunScheduleNow = async () => {
    if (!confirm('Chạy Auto-Backup Full System ngay bây giờ và áp dụng retention?')) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const res = (await runBackupScheduleNow()).data?.data
      const prunedCount = (res?.pruned || []).length
      setNotice(
        `Đã chạy Auto-Backup xong.${prunedCount > 0 ? ` Đã dọn ${prunedCount} bản tự động cũ.` : ''}`,
      )
      await loadAll()
    } catch (err) {
      setError(errorText(err, 'Không thể chạy Auto-Backup ngay.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="module-backups-page">
      {/* Page Header */}
      <header className="backup-header">
        <div>
          <h1>
            <Archive size={22} aria-hidden="true" /> Quản lý Backup Hệ thống
          </h1>
          <p>
            Sao lưu toàn bộ {overview?.business_table_count || 66} bảng DB &amp; file nghiệp vụ, quản trị 15 module và lịch tự động.
          </p>
        </div>
        <div className="backup-header-actions">
          <button type="button" onClick={loadAll} disabled={busy}>
            <RefreshCw size={15} aria-hidden="true" /> Làm mới
          </button>
          <button type="button" onClick={() => fileRef.current?.click()} disabled={busy}>
            <Upload size={15} aria-hidden="true" /> Upload ZIP
          </button>
          <input ref={fileRef} hidden type="file" accept=".zip" onChange={upload} />
        </div>
      </header>

      <ServerBackupPanel />

      {/* KPI Status Strip */}
      <section className="backup-kpi-grid" aria-label="Thống kê tổng quan backup">
        <div className="backup-kpi-card">
          <div className="kpi-icon brand" aria-hidden="true">
            <Database size={18} />
          </div>
          <div className="kpi-body">
            <small>Database PostgreSQL</small>
            <strong>{formatBytes(overview?.db_total_bytes)}</strong>
            <span>
              {overview?.business_table_count || 0} bảng · {(overview?.total_rows || 0).toLocaleString('vi-VN')} dòng
            </span>
          </div>
        </div>
        <div className="backup-kpi-card">
          <div className="kpi-icon sky" aria-hidden="true">
            <FolderArchive size={18} />
          </div>
          <div className="kpi-body">
            <small>File nghiệp vụ</small>
            <strong>{formatBytes(overview?.total_file_bytes)}</strong>
            <span>{(overview?.total_files || 0).toLocaleString('vi-VN')} file (đã loại cache)</span>
          </div>
        </div>
        <div className="backup-kpi-card">
          <div className="kpi-icon amber" aria-hidden="true">
            <HardDrive size={18} />
          </div>
          <div className="kpi-body">
            <small>Kho backup trên server</small>
            <strong>{overview?.backup_count || 0} gói ZIP</strong>
            <span>Tổng dung lượng: {formatBytes(overview?.backup_storage_bytes)}</span>
          </div>
        </div>
        <div className="backup-kpi-card">
          <div className="kpi-icon slate" aria-hidden="true">
            <Clock size={18} />
          </div>
          <div className="kpi-body">
            <small>Auto-Backup định kỳ</small>
            <strong className="kpi-status-line">
              <span className={`status-dot ${schedule?.enabled ? 'on' : 'off'}`} aria-hidden="true" />
              {schedule?.enabled
                ? `${String(schedule.hour).padStart(2, '0')}:${String(schedule.minute).padStart(2, '0')} hàng ngày`
                : 'Đang tắt'}
            </strong>
            <span>
              Giữ {schedule?.retention_count || 7} bản ·{' '}
              {schedule?.last_status === 'ok'
                ? 'Lần gần nhất OK'
                : schedule?.last_status === 'error'
                  ? 'Lần gần nhất lỗi'
                  : 'Chưa chạy'}
            </span>
          </div>
        </div>
      </section>

      {error && (
        <div className="backup-alert error" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <div className="backup-alert success" role="status">
          {notice}
        </div>
      )}

      {/* Segmented Navigation Tabs */}
      <nav className="backup-tabs" role="tablist" aria-label="Phân vùng quản lý backup">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'overview'}
          className={tab === 'overview' ? 'active' : ''}
          onClick={() => setTab('overview')}
        >
          Tổng quan &amp; Full Backup
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'module'}
          className={tab === 'module' ? 'active' : ''}
          onClick={() => setTab('module')}
        >
          Backup theo Module <span className="tab-count">{modules.length || 15}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'archives'}
          className={tab === 'archives' ? 'active' : ''}
          onClick={() => setTab('archives')}
        >
          Kho bản lưu &amp; Lịch tự động <span className="tab-count">{backups.length}</span>
        </button>
      </nav>

      {/* TAB 1: BENTO OVERVIEW + MODULE DISTRIBUTION */}
      {tab === 'overview' && (
        <div className="backup-tab-content">
          {/* Bento 2-Column Top Grid */}
          <div className="bento-top-grid">
            <section className="backup-panel full-backup-card">
              <div className="full-backup-top">
                <span className="badge brand">Khuyến nghị · Snapshot v2</span>
                <h2>Full System Backup (Toàn hệ thống)</h2>
                <p>
                  Đóng gói toàn bộ <b>{overview?.business_table_count || 66} bảng nghiệp vụ</b> và toàn bộ file đính kèm
                  trong <code>uploads/</code> &amp; <code>storage/</code> (tự động loại trừ cache <code>craft-cache</code>,{' '}
                  <code>thumb_cache</code>, <code>pages/</code>).
                </p>
              </div>
              <label className="sensitive-toggle">
                <input
                  type="checkbox"
                  checked={fullSensitive}
                  onChange={e => setFullSensitive(e.target.checked)}
                />
                <ShieldAlert size={16} aria-hidden="true" />
                <span>
                  Bao gồm file nhạy cảm (<code>ai-llm</code>, <code>website-bot</code>, <code>private_formulas</code>)
                </span>
              </label>
              <div className="full-backup-footer">
                <small>
                  Ước tính dữ liệu gốc: <b>{formatBytes(distribution.total)}</b> (sau nén ZIP nhỏ hơn nhiều)
                </small>
                <button type="button" className="btn-primary" onClick={createFullBackup} disabled={busy}>
                  <Archive size={16} aria-hidden="true" /> Tạo Full Backup ngay
                </button>
              </div>
            </section>

            {/* Storage Distribution Card */}
            <section className="backup-panel dist-card" aria-label="Phân bố dung lượng theo module">
              <div className="dist-head">
                <h2>Phân bố dung lượng</h2>
                <small>{formatBytes(distribution.total)}</small>
              </div>
              <div className="dist-bar" role="img" aria-label="Biểu đồ tỷ trọng dung lượng các nhóm module">
                {distribution.slices.map(slice => (
                  <div
                    key={slice.key}
                    className="dist-seg"
                    style={{ width: `${slice.pct}%`, background: slice.color }}
                    title={`${slice.label}: ${formatBytes(slice.totalBytes)} (${slice.pct}%)`}
                  />
                ))}
              </div>
              <ul className="dist-legend">
                {distribution.slices.map(slice => (
                  <li key={slice.key}>
                    <span className="dist-dot" style={{ background: slice.color }} aria-hidden="true" />
                    <span className="dist-label">{slice.label}</span>
                    <span className="dist-val">
                      {formatBytes(slice.totalBytes)} <small>({slice.pct}%)</small>
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          </div>

          {/* 15 Modules Table with Search & Filter Pills */}
          <section className="backup-panel">
            <div className="section-toolbar">
              <div>
                <h2>Danh mục 15 nhóm Module</h2>
                <p className="section-sub">Chọn nhanh Snapshot hoặc mở chi tiết để lọc theo ngày / dọn dữ liệu.</p>
              </div>
              <div className="toolbar-controls">
                <div className="search-box">
                  <Search size={15} aria-hidden="true" />
                  <input
                    type="search"
                    placeholder="Tìm module..."
                    aria-label="Tìm module"
                    value={modSearch}
                    onChange={e => setModSearch(e.target.value)}
                  />
                </div>
                <div className="filter-pills" role="group" aria-label="Lọc loại module">
                  <button
                    type="button"
                    className={modFilter === 'all' ? 'active' : ''}
                    onClick={() => setModFilter('all')}
                  >
                    Tất cả
                  </button>
                  <button
                    type="button"
                    className={modFilter === 'cleanup' ? 'active' : ''}
                    onClick={() => setModFilter('cleanup')}
                  >
                    Hỗ trợ dọn
                  </button>
                  <button
                    type="button"
                    className={modFilter === 'sensitive' ? 'active' : ''}
                    onClick={() => setModFilter('sensitive')}
                  >
                    Nhạy cảm
                  </button>
                  <button
                    type="button"
                    className={modFilter === 'files' ? 'active' : ''}
                    onClick={() => setModFilter('files')}
                  >
                    Có file
                  </button>
                </div>
              </div>
            </div>

            <div className="module-table-wrap">
              <table className="module-summary-table">
                <thead>
                  <tr>
                    <th>Module</th>
                    <th>Bảng</th>
                    <th>Số dòng</th>
                    <th>Dung lượng DB</th>
                    <th>File đính kèm</th>
                    <th>Chế độ</th>
                    <th className="col-actions">Thao tác</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredOverviewModules.map(mod => {
                    const modTotal = Number(mod.db_bytes || 0) + Number(mod.file_bytes || 0)
                    const sharePct = distribution.total
                      ? Math.min(100, Math.round((modTotal / distribution.total) * 100))
                      : 0
                    return (
                      <tr key={mod.key}>
                        <td data-label="Module">
                          <div className="mod-name">
                            <b>{mod.label}</b>
                            {mod.sensitive && <span className="badge warn">Nhạy cảm</span>}
                          </div>
                          <small>{mod.description}</small>
                        </td>
                        <td data-label="Bảng">{mod.table_count}</td>
                        <td data-label="Số dòng" className="num-cell">
                          {mod.row_count.toLocaleString('vi-VN')}
                        </td>
                        <td data-label="Dung lượng DB" className="num-cell">
                          <div>{formatBytes(mod.db_bytes)}</div>
                          {sharePct >= 2 && (
                            <div className="mini-bar" aria-hidden="true">
                              <span style={{ width: `${sharePct}%` }} />
                            </div>
                          )}
                        </td>
                        <td data-label="File đính kèm">
                          {mod.file_count > 0
                            ? `${mod.file_count} file (${formatBytes(mod.file_bytes)})`
                            : '—'}
                        </td>
                        <td data-label="Chế độ">
                          {mod.cleanup_allowed ? (
                            <span className="badge info">Snapshot + Dọn</span>
                          ) : (
                            <span className="badge safe">Chỉ Snapshot</span>
                          )}
                        </td>
                        <td data-label="Thao tác" className="col-actions">
                          <div className="row-btn-group">
                            <button
                              type="button"
                              className="btn-sm"
                              onClick={() => quickSnapshotModule(mod)}
                              disabled={busy}
                            >
                              <Archive size={14} aria-hidden="true" /> Snapshot
                            </button>
                            <button
                              type="button"
                              className="btn-sm btn-ghost"
                              onClick={() => openModuleInTab(mod.key)}
                              aria-label={`Mở chi tiết ${mod.label}`}
                              title="Mở chi tiết / Lọc ngày"
                            >
                              <ArrowRight size={14} aria-hidden="true" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
              {!filteredOverviewModules.length && (
                <p className="empty-text">Không tìm thấy module phù hợp bộ lọc.</p>
              )}
            </div>
          </section>
        </div>
      )}

      {/* TAB 2: MASTER-DETAIL PER-MODULE WORKSPACE */}
      {tab === 'module' && (
        <div className="module-split-layout">
          {/* Left Rail: Module Selector */}
          <aside className="backup-panel module-rail" aria-label="Danh sách chọn module">
            <div className="search-box full-width">
              <Search size={15} aria-hidden="true" />
              <input
                type="search"
                placeholder="Lọc nhanh 15 module..."
                aria-label="Lọc nhanh module"
                value={railSearch}
                onChange={e => setRailSearch(e.target.value)}
              />
            </div>
            <div className="module-rail-list" role="listbox" aria-label="Chọn module để backup">
              {filteredRailModules.map(m => (
                <button
                  type="button"
                  role="option"
                  aria-selected={m.key === moduleKey}
                  key={m.key}
                  className={`rail-item ${m.key === moduleKey ? 'active' : ''}`}
                  onClick={() => {
                    setModuleKey(m.key)
                    resetModulePreview()
                  }}
                >
                  <div className="rail-item-top">
                    <b>{m.label}</b>
                    {m.cleanup_allowed && <span className="dot-tag" title="Hỗ trợ dọn dữ liệu" />}
                  </div>
                  <small>
                    {m.row_count.toLocaleString('vi-VN')} dòng · {formatBytes(m.db_bytes + m.file_bytes)}
                  </small>
                </button>
              ))}
            </div>
          </aside>

          {/* Right Workspace: Selected Module Controls & Preview */}
          <section className="backup-panel module-workspace">
            {currentMod && (
              <div className="workspace-head">
                <div>
                  <div className="mod-name">
                    <h2>{currentMod.label}</h2>
                    {currentMod.sensitive && <span className="badge warn">Nhạy cảm</span>}
                    {currentMod.cleanup_allowed ? (
                      <span className="badge info">Hỗ trợ dọn dữ liệu</span>
                    ) : (
                      <span className="badge safe">Chỉ Snapshot</span>
                    )}
                  </div>
                  <p className="section-sub">{currentMod.description}</p>
                </div>
                <div className="workspace-stats">
                  <span>
                    <b>{currentMod.row_count.toLocaleString('vi-VN')}</b> dòng
                  </span>
                  <span>
                    <b>{formatBytes(currentMod.db_bytes)}</b> DB
                  </span>
                  {currentMod.file_count > 0 && (
                    <span>
                      <b>{currentMod.file_count}</b> file ({formatBytes(currentMod.file_bytes)})
                    </span>
                  )}
                </div>
              </div>
            )}

            {currentMod && (
              <div className="table-chips" aria-label="Các bảng thuộc module">
                {Object.entries(currentMod.tables || {}).map(([tbl, info]) => (
                  <span key={tbl} className="table-chip">
                    <code>{tbl}</code>
                    <b>{Number(info.rows || 0).toLocaleString('vi-VN')}</b>
                  </span>
                ))}
              </div>
            )}

            <div className="backup-controls">
              {currentMod?.supports_date_filter && (
                <>
                  <label>
                    Từ ngày
                    <input
                      type="date"
                      lang="vi"
                      value={startDate}
                      onChange={e => {
                        setStartDate(e.target.value)
                        resetModulePreview()
                      }}
                    />
                  </label>
                  <label>
                    Đến ngày
                    <input
                      type="date"
                      lang="vi"
                      value={endDate}
                      onChange={e => {
                        setEndDate(e.target.value)
                        resetModulePreview()
                      }}
                    />
                  </label>
                </>
              )}
              <button type="button" className="btn-primary" onClick={scan} disabled={busy}>
                <RefreshCw size={15} aria-hidden="true" />{' '}
                {currentMod?.supports_date_filter ? 'Scan dữ liệu' : 'Kiểm tra snapshot'}
              </button>
            </div>

            {moduleKey === 'system' && (
              <label className="sensitive-toggle">
                <input
                  type="checkbox"
                  checked={modSensitive}
                  onChange={e => setModSensitive(e.target.checked)}
                />
                <ShieldAlert size={15} aria-hidden="true" />
                <span>Kèm file cấu hình nhạy cảm (AI API key, Website Bot token)</span>
              </label>
            )}

            {preview && (
              <div className="backup-preview">
                <div className="backup-preview-head">
                  <strong>
                    {preview.record_count.toLocaleString('vi-VN')} bản ghi
                    {preview.file_count > 0
                      ? ` · ${preview.file_count} file (${formatBytes(preview.file_bytes)})`
                      : ''}
                  </strong>
                  {preview.mode === 'records' && preview.records?.length > 0 && (
                    <label className="checkbox-inline">
                      <input
                        type="checkbox"
                        checked={allSelected}
                        onChange={e =>
                          setSelected(e.target.checked ? preview.records.map(r => r.id) : [])
                        }
                      />
                      <span>Chọn tất cả</span>
                    </label>
                  )}
                </div>

                {!!Object.keys(preview.related_counts || {}).length && (
                  <div className="backup-dependencies">
                    Dữ liệu liên quan:{' '}
                    {Object.entries(preview.related_counts)
                      .map(([name, count]) => `${name}: ${count}`)
                      .join(' · ')}
                  </div>
                )}

                {preview.preview_truncated && (
                  <div className="backup-alert warn">
                    Hiển thị tối đa 500 bản ghi đầu tiên. Để snapshot toàn bộ module không giới hạn, hãy dùng nút Snapshot ở tab Tổng quan.
                  </div>
                )}

                {preview.mode === 'records' && preview.records?.length > 0 && (
                  <div className="backup-records">
                    {preview.records.map(row => (
                      <label key={row.id}>
                        <input
                          type="checkbox"
                          checked={selected.includes(row.id)}
                          onChange={e =>
                            setSelected(ids =>
                              e.target.checked ? [...ids, row.id] : ids.filter(id => id !== row.id),
                            )
                          }
                        />
                        <span>
                          <b>{row.title}</b>
                          <small>
                            {row.subtitle} · {row.date}
                          </small>
                        </span>
                      </label>
                    ))}
                  </div>
                )}

                <div className="backup-actions">
                  {preview.cleanup_allowed ? (
                    <label className="checkbox-inline danger">
                      <input
                        type="checkbox"
                        checked={cleanup}
                        onChange={e => setCleanup(e.target.checked)}
                      />
                      <span>Dọn dữ liệu đã chọn sau khi ZIP được kiểm tra toàn vẹn</span>
                    </label>
                  ) : (
                    <span className="safe-note">
                      Module này chỉ cho phép snapshot để bảo vệ dữ liệu liên kết.
                    </span>
                  )}
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={createFromModuleTab}
                    disabled={busy || (preview.mode === 'records' && !selectedCount)}
                  >
                    <Archive size={16} aria-hidden="true" />{' '}
                    {cleanup
                      ? `Backup & dọn (${selectedCount})`
                      : preview.mode === 'snapshot'
                        ? 'Tạo Snapshot'
                        : `Tạo Snapshot (${selectedCount})`}
                  </button>
                </div>
              </div>
            )}
          </section>
        </div>
      )}

      {/* TAB 3: 2-COLUMN ARCHIVES + STICKY SCHEDULE PANEL */}
      {tab === 'archives' && (
        <div className="archives-split-layout">
          {/* Primary Column: Archive List */}
          <section className="backup-panel">
            <div className="section-toolbar">
              <div>
                <h2>Kho bản lưu trên server ({filteredBackups.length})</h2>
                <p className="section-sub">Kiểm tra toàn vẹn SHA-256, tải về hoặc khôi phục an toàn.</p>
              </div>
              <div className="toolbar-controls">
                <div className="search-box">
                  <Search size={15} aria-hidden="true" />
                  <input
                    type="search"
                    placeholder="Tìm tên file..."
                    aria-label="Tìm tên file backup"
                    value={archiveSearch}
                    onChange={e => setArchiveSearch(e.target.value)}
                  />
                </div>
                <select
                  aria-label="Lọc theo module"
                  value={filterModule}
                  onChange={e => setFilterModule(e.target.value)}
                >
                  <option value="all">Tất cả gói</option>
                  <option value="full">Full System</option>
                  <option value="auto">Auto-Backup</option>
                  {modules.map(m => (
                    <option key={m.key} value={m.key}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {!filteredBackups.length && <p className="empty-text">Chưa có gói backup nào phù hợp.</p>}

            <div className="archive-list">
              {filteredBackups.map(item => (
                <div className="backup-row" key={item.filename}>
                  <div className="backup-row-info">
                    <div className="backup-row-title">
                      <b>{item.filename}</b>
                      {item.version && <span className="badge neutral">v{item.version}</span>}
                      {item.auto_generated && <span className="badge brand">Tự động</span>}
                      {item.include_sensitive && <span className="badge warn">Có file nhạy cảm</span>}
                    </div>
                    <small>
                      {item.label || item.module} · {(item.record_count || 0).toLocaleString('vi-VN')} dòng ·{' '}
                      {item.file_count || 0} file · <b>{formatBytes(item.size)}</b> · {formatDateTime(item.created_at)}
                      {item.created_by ? ` · bởi ${item.created_by}` : ''}
                    </small>
                    {item.missing_file_count > 0 && (
                      <small className="text-danger">
                        Thiếu {item.missing_file_count} file vật lý tại thời điểm backup
                      </small>
                    )}
                    {item.error && <small className="text-danger">{item.error}</small>}
                  </div>
                  {!item.error && (
                    <div className="backup-row-actions">
                      <button
                        type="button"
                        title="Kiểm tra toàn vẹn & chi tiết"
                        aria-label={`Kiểm tra chi tiết ${item.filename}`}
                        onClick={() => inspectFile(item.filename)}
                        disabled={busy}
                      >
                        <Eye size={15} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        title="Tải xuống"
                        aria-label={`Tải xuống ${item.filename}`}
                        onClick={() => download(item.filename)}
                        disabled={busy}
                      >
                        <Download size={15} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        title="Khôi phục"
                        aria-label={`Khôi phục ${item.filename}`}
                        onClick={() => restore(item.filename)}
                        disabled={busy}
                      >
                        <RotateCcw size={15} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="btn-danger-icon"
                        title="Xóa"
                        aria-label={`Xóa ${item.filename}`}
                        onClick={() => remove(item.filename)}
                        disabled={busy}
                      >
                        <Trash2 size={15} aria-hidden="true" />
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </section>

          {/* Right Sticky Panel: Auto-Backup Scheduler */}
          <aside className="backup-panel schedule-sidebar">
            <div className="schedule-head">
              <h2>
                <Clock size={18} aria-hidden="true" /> Lịch Auto-Backup
              </h2>
              <span className={`badge ${schedule?.enabled ? 'safe' : 'neutral'}`}>
                {schedule?.enabled ? 'Đang bật' : 'Đang tắt'}
              </span>
            </div>
            <p className="section-sub">
              Tự động tạo Full System Backup hàng ngày theo giờ Việt Nam và tự dọn bản cũ.
            </p>

            <div className="schedule-form-stack">
              <label className="checkbox-inline switch-box">
                <input
                  type="checkbox"
                  checked={scheduleForm.enabled}
                  onChange={e => setScheduleForm(f => ({ ...f, enabled: e.target.checked }))}
                />
                <span>Bật tự động backup hàng ngày</span>
              </label>

              <div className="schedule-time-row">
                <label>
                  Giờ (0-23)
                  <input
                    type="number"
                    min={0}
                    max={23}
                    value={scheduleForm.hour}
                    onChange={e => setScheduleForm(f => ({ ...f, hour: Number(e.target.value) }))}
                  />
                </label>
                <label>
                  Phút (0-59)
                  <input
                    type="number"
                    min={0}
                    max={59}
                    value={scheduleForm.minute}
                    onChange={e => setScheduleForm(f => ({ ...f, minute: Number(e.target.value) }))}
                  />
                </label>
              </div>

              <label>
                Retention (giữ N bản tự động gần nhất)
                <input
                  type="number"
                  min={1}
                  max={90}
                  value={scheduleForm.retention_count}
                  onChange={e => setScheduleForm(f => ({ ...f, retention_count: Number(e.target.value) }))}
                />
              </label>

              <label className="checkbox-inline">
                <input
                  type="checkbox"
                  checked={scheduleForm.include_sensitive}
                  onChange={e => setScheduleForm(f => ({ ...f, include_sensitive: e.target.checked }))}
                />
                <span>Kèm file nhạy cảm</span>
              </label>

              <div className="schedule-btn-stack">
                <button type="button" className="btn-primary" onClick={handleSaveSchedule} disabled={busy}>
                  Lưu cấu hình lịch
                </button>
                <button type="button" onClick={handleRunScheduleNow} disabled={busy}>
                  <Play size={15} aria-hidden="true" /> Chạy Auto-Backup ngay
                </button>
              </div>
            </div>

            {schedule?.last_run_at && (
              <div className="schedule-status">
                <div>
                  <small>Lần chạy gần nhất</small>
                  <b>{formatDateTime(schedule.last_run_at)}</b>
                </div>
                <div>
                  <small>Trạng thái:</small>{' '}
                  <b className={schedule.last_status === 'error' ? 'text-danger' : ''}>
                    {schedule.last_status === 'ok' ? 'Thành công' : schedule.last_status}
                  </b>
                </div>
                {schedule.last_filename && (
                  <small className="mono-wrap">{schedule.last_filename}</small>
                )}
                {schedule.last_error && <small className="text-danger">{schedule.last_error}</small>}
              </div>
            )}
          </aside>
        </div>
      )}

      {/* Accessible Inspect Modal */}
      {inspectData && (
        <div
          className="backup-modal-backdrop"
          role="presentation"
          onClick={() => setInspectData(null)}
        >
          <div
            className="backup-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="inspect-modal-title"
            onClick={e => e.stopPropagation()}
          >
            <div className="backup-modal-head">
              <h3 id="inspect-modal-title">
                <CheckCircle2 size={18} color="#0a5b35" aria-hidden="true" /> Chi tiết &amp; Kiểm tra gói backup
              </h3>
              <button
                ref={modalCloseRef}
                type="button"
                className="btn-icon"
                aria-label="Đóng hộp thoại"
                onClick={() => setInspectData(null)}
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>
            <div className="backup-modal-body">
              <div className="inspect-meta-grid">
                <div>
                  <small>Tên file</small>
                  <b className="mono-wrap">{inspectData.filename}</b>
                </div>
                <div>
                  <small>Kích thước</small>
                  <b>{formatBytes(inspectData.size)}</b>
                </div>
                <div>
                  <small>Module</small>
                  <b>
                    {inspectData.label} (v{inspectData.version})
                  </b>
                </div>
                <div>
                  <small>Toàn vẹn SHA-256</small>
                  <span className="badge safe">Hợp lệ</span>
                </div>
                <div>
                  <small>Thời điểm tạo</small>
                  <b>{formatDateTime(inspectData.created_at)}</b>
                </div>
                <div>
                  <small>File đính kèm</small>
                  <b>
                    {inspectData.file_count} file ({formatBytes(inspectData.total_file_bytes)})
                    {inspectData.sensitive_file_count > 0
                      ? ` · ${inspectData.sensitive_file_count} nhạy cảm`
                      : ''}
                  </b>
                </div>
              </div>

              <div className="inspect-tables">
                <strong>
                  Bảng dữ liệu trong gói ({inspectData.total_records.toLocaleString('vi-VN')} dòng):
                </strong>
                <div className="inspect-table-grid">
                  {Object.entries(inspectData.table_counts || {}).map(([tbl, cnt]) => (
                    <div key={tbl} className="inspect-table-item">
                      <code>{tbl}</code>
                      <span>{Number(cnt).toLocaleString('vi-VN')}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
            <div className="backup-modal-foot">
              <button type="button" onClick={() => setInspectData(null)}>
                Đóng
              </button>
              <button
                type="button"
                className="btn-primary"
                onClick={() => restore(inspectData.filename)}
                disabled={busy}
              >
                <RotateCcw size={15} aria-hidden="true" /> Khôi phục gói này
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
