import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Search, RefreshCw, Download, Upload, MapPin, UserRound, Users, Speaker, LogIn, LogOut, CalendarDays, ClipboardList, Clock3, Link2, Unlink, Pencil, Trash2, Plus, RotateCcw, Navigation } from 'lucide-react'
import {
  apiErrorMessage, getAttendanceGroups, getAttendanceFilterOptions, getAttendanceEvents, getAttendanceSummary, exportAttendanceXLSX,
  getAttendanceIdentities, updateAttendanceIdentity, updateAttendanceVisitPlace,
  getAttendanceLocations, createAttendanceLocation, updateAttendanceLocation, deleteAttendanceLocation,
  importAttendanceLocationsXLSX, downloadAttendanceLocationsTemplate,
} from '../services/api'
import GpsAdminPanel from '../components/GpsAdminPanel'
import { WorkBoard, ShiftAssignment, AttendanceSettings } from './AttendanceWork'
import './Attendance.css'

const TYPE_META = {
  datlich: { label: 'Đặt lịch', cls: 'at-badge-datlich', Icon: CalendarDays },
  checkin: { label: 'Check-in', cls: 'at-badge-checkin', Icon: LogIn },
  baocao: { label: 'Báo cáo', cls: 'at-badge-baocao', Icon: ClipboardList },
  checkout: { label: 'Check-out', cls: 'at-badge-checkout', Icon: LogOut },
  thongbao: { label: 'Thông báo', cls: 'at-badge-thongbao', Icon: Speaker },
  vitri: { label: 'Vị trí', cls: 'at-badge-vitri', Icon: MapPin },
}

// Ba nguồn tách riêng tuyệt đối — mỗi lần lọc chỉ một nguồn, không trộn.
const SOURCE_META = {
  gps: { label: 'GPS', title: 'Chấm công GPS', cls: 'at-src-gps' },
  zalo: { label: 'Zalo', title: 'Chấm công Zalo', cls: 'at-src-zalo' },
  whatsapp: { label: 'WhatsApp', title: 'Chấm công WhatsApp', cls: 'at-src-whatsapp' },
}
const srcLabel = src => (src === 'app' ? 'GPS' : SOURCE_META[src]?.label || src || '')
const srcCls = src => (src === 'app' ? 'at-src-gps' : SOURCE_META[src]?.cls || '')

const STATUS_META = {
  moi: { label: 'Mới', cls: 'at-status-moi' },
  daxuly: { label: 'Đã xử lý', cls: 'at-status-daxuly' },
  huy: { label: 'Đã hủy', cls: 'at-status-huy' },
}

function TypeBadge({ type }) {
  const meta = TYPE_META[type] || TYPE_META.thongbao
  const Icon = meta.Icon
  return <span className={`at-badge ${meta.cls}`}><Icon size={13} /> {meta.label}</span>
}

function TypeChip({ type }) {
  const meta = TYPE_META[type]
  if (!meta) return null
  return <span className={`at-chip ${meta.cls}`}>{meta.label}</span>
}

const pad = n => String(n).padStart(2, '0')
const todayStr = () => {
  const d = new Date()
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}
const fmtTime = value => value
  ? new Intl.DateTimeFormat('vi-VN', { hour: '2-digit', minute: '2-digit' }).format(new Date(value))
  : '—'
const fmtDateTime = value => value
  ? new Intl.DateTimeFormat('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(value))
  : '—'
const fmtDay = day => {
  if (!day) return '—'
  const [y, m, d] = String(day).split('-')
  return d && m && y ? `${d}/${m}/${y}` : day
}
const fmtDayInput = value => {
  if (!value) return '...'
  const [y, m, d] = String(value).split('-')
  return d && m && y ? `${d}/${m}/${y}` : value
}
const fmtDuration = mins => {
  if (mins == null) return '—'
  const m = parseInt(mins, 10)
  return `${Math.floor(m / 60)}g${pad(m % 60)}`
}
const fmtVisitTime = r => {
  if (!r.first_at) return '—'
  const a = fmtTime(r.first_at)
  const b = fmtTime(r.last_at)
  return a === b ? a : `${a} – ${b}`
}
const eventBreakdown = r => {
  const parts = []
  if (r.checkins > 0) parts.push(`${r.checkins} check-in`)
  if (r.checkouts > 0) parts.push(`${r.checkouts} check-out`)
  if (r.vitris > 0) parts.push(`${r.vitris} vị trí`)
  return parts.join(' · ')
}
const displayName = r => r.employee_name || r.sender_name
const codeLine = r => r.employee_code
  ? `Mã ${r.employee_code}${r.employee_department ? ' · ' + r.employee_department : ''}`
  : `Tên ${srcLabel(r.src)} · chưa gán mã NV`
const empLabel = e => `${e.employee_code} — ${e.full_name}${e.department ? ' — ' + e.department : ''}`
const parseCoords = raw => {
  const parts = String(raw || '').split(',').map(s => Number(s.trim()))
  if (parts.length !== 2 || Number.isNaN(parts[0]) || Number.isNaN(parts[1])) return null
  if (parts[0] < -90 || parts[0] > 90 || parts[1] < -180 || parts[1] > 180) return null
  return { lat: parts[0], lng: parts[1] }
}
const EMPTY_LOC_FORM = { id: null, name: '', address: '', coords: '', radius_m: 200, aliases: '' }

export default function Attendance() {
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  // Cài đặt -> Chấm công link thẳng từng tab: /attendance?view=work-settings...
  const initialView = ['events', 'summary', 'mapping', 'locations', 'gps-admin', 'roster', 'work-settings']
    .includes(searchParams.get('view')) ? searchParams.get('view') : 'summary'
  const [view, setView] = useState(initialView)
  // Bộ lọc chuẩn: Nguồn (GPS | Zalo | WhatsApp tách riêng) → Phòng ban →
  // User → Group (Zalo/WhatsApp) → Ngày → Loại → Địa điểm.
  const [source, setSource] = useState('zalo')
  const [department, setDepartment] = useState('')
  const [senderKey, setSenderKey] = useState('')
  const [departments, setDepartments] = useState([])
  const [filterUsers, setFilterUsers] = useState([])
  const [groups, setGroups] = useState([])
  const [groupName, setGroupName] = useState('')
  const [eventType, setEventType] = useState('')
  const [place, setPlace] = useState('')
  const [serverPlace, setServerPlace] = useState('')
  const [query, setQuery] = useState('')
  const [serverQuery, setServerQuery] = useState('')
  const [dateFrom, setDateFrom] = useState(todayStr())
  const [dateTo, setDateTo] = useState(todayStr())
  const [page, setPage] = useState(1)
  const [rows, setRows] = useState([])
  const [total, setTotal] = useState(0)
  const [stats, setStats] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [exporting, setExporting] = useState(false)
  const pageSize = 20
  const totalPages = Math.max(1, Math.ceil(total / pageSize))

  // Gán mã nhân viên
  const [identities, setIdentities] = useState([])
  const [employees, setEmployees] = useState([])
  const [picks, setPicks] = useState({})
  const [savingKey, setSavingKey] = useState('')
  const [mapMsg, setMapMsg] = useState('')
  const [mapLoading, setMapLoading] = useState(false)

  // Sua ten cua hang cua luot ghe
  const [editingPlace, setEditingPlace] = useState('')
  const [placeDraft, setPlaceDraft] = useState('')
  const [savingPlace, setSavingPlace] = useState(false)

  // Danh muc dia diem chuan + cum toa do
  const [locations, setLocations] = useState([])
  const [clusters, setClusters] = useState([])
  const [locLoading, setLocLoading] = useState(false)
  const [locMsg, setLocMsg] = useState('')
  const [locForm, setLocForm] = useState(EMPTY_LOC_FORM)
  const [locSaving, setLocSaving] = useState(false)
  const [clusterDrafts, setClusterDrafts] = useState({})
  const [savingClusterIdx, setSavingClusterIdx] = useState(-1)
  const [importingLoc, setImportingLoc] = useState(false)
  const fileInputRef = useRef(null)

  // Group chỉ thuộc nguồn đang chọn (GPS không có group).
  useEffect(() => {
    if (source === 'gps') { setGroups([]); return }
    getAttendanceGroups({ source })
      .then(res => {
        const list = res.data.data || []
        setGroups(list)
        setGroupName(prev => (list.some(g => g.group_name === prev) ? prev : ''))
      })
      .catch(() => setGroups([]))
  }, [source])

  // Phòng ban → User: đổi nguồn/phòng ban thì user không thuộc bị reset.
  useEffect(() => {
    getAttendanceFilterOptions({ source, department: department || undefined })
      .then(res => {
        setDepartments(res.data.departments || [])
        const users = res.data.users || []
        setFilterUsers(users)
        setSenderKey(prev => (users.some(u => u.sender_key === prev) ? prev : ''))
      })
      .catch(() => { setDepartments([]); setFilterUsers([]) })
  }, [source, department])

  const dateError = dateFrom && dateTo && dateFrom > dateTo
    ? 'Ngày bắt đầu không được lớn hơn ngày kết thúc.'
    : ''

  const filters = useMemo(() => ({
    source,
    department: department || undefined,
    sender_key: senderKey || undefined,
    group_name: source === 'gps' ? undefined : (groupName || undefined),
    types: eventType || undefined,
    place: serverPlace || undefined,
    q: serverQuery || undefined,
    date_from: dateFrom || undefined,
    date_to: dateTo || undefined,
  }), [source, department, senderKey, groupName, eventType, serverPlace, serverQuery, dateFrom, dateTo])

  const load = useCallback(async () => {
    if (view !== 'events') return
    if (dateError) { setError(dateError); setRows([]); setTotal(0); setStats(null); return }
    setLoading(true)
    try {
      const res = view === 'summary'
        ? await getAttendanceSummary({ ...filters, page, page_size: pageSize })
        : await getAttendanceEvents({ ...filters, page, page_size: pageSize })
      setRows(res.data.data || [])
      setTotal(res.data.total || 0)
      setStats(res.data.stats || null)
      setError('')
    } catch (err) {
      setError(apiErrorMessage(err))
    } finally {
      setLoading(false)
    }
  }, [view, filters, page, dateError])

  useEffect(() => { load() }, [load])

  useEffect(() => {
    const t = setTimeout(() => { setServerQuery(query); setServerPlace(place); setPage(1) }, 400)
    return () => clearTimeout(t)
  }, [query, place])

  const changeSource = next => {
    setSource(next)
    setDepartment('')
    setSenderKey('')
    setGroupName('')
    setPage(1)
  }

  const resetFilters = () => {
    setDepartment('')
    setSenderKey('')
    setGroupName('')
    setEventType('')
    setPlace('')
    setServerPlace('')
    setQuery('')
    setServerQuery('')
    setDateFrom(todayStr())
    setDateTo(todayStr())
    setPage(1)
  }

  const loadIdentities = useCallback(async () => {
    setMapLoading(true)
    try {
      const res = await getAttendanceIdentities()
      setIdentities(res.data.data || [])
      setEmployees(res.data.employees || [])
      setError('')
    } catch (err) {
      setError(apiErrorMessage(err))
    } finally {
      setMapLoading(false)
    }
  }, [])

  useEffect(() => {
    if (view === 'mapping') loadIdentities()
  }, [view, loadIdentities])

  const loadLocations = useCallback(async () => {
    setLocLoading(true)
    try {
      const res = await getAttendanceLocations()
      setLocations(res.data.locations || [])
      setClusters(res.data.clusters || [])
      setError('')
    } catch (err) {
      setError(apiErrorMessage(err))
    } finally {
      setLocLoading(false)
    }
  }, [])

  useEffect(() => {
    if (view === 'locations') loadLocations()
  }, [view, loadLocations])

  const saveLocationForm = async e => {
    e.preventDefault()
    const name = locForm.name.trim()
    const pt = parseCoords(locForm.coords)
    if (!name) { setLocMsg('Vui lòng nhập tên địa điểm chuẩn.'); return }
    if (!pt) { setLocMsg('Toạ độ không hợp lệ — nhập dạng "10.808000, 106.753050".'); return }
    const radius = Math.max(20, Math.min(5000, Number(locForm.radius_m) || 200))
    const payload = {
      name,
      address: locForm.address.trim(),
      lat: pt.lat,
      lng: pt.lng,
      radius_m: radius,
      aliases: locForm.aliases.trim(),
    }
    setLocSaving(true)
    setLocMsg('')
    try {
      if (locForm.id) {
        await updateAttendanceLocation(locForm.id, payload)
        setLocMsg(`Đã cập nhật địa điểm "${name}".`)
      } else {
        await createAttendanceLocation(payload)
        setLocMsg(`Đã thêm địa điểm "${name}".`)
      }
      setLocForm(EMPTY_LOC_FORM)
      await loadLocations()
    } catch (err) {
      setLocMsg(apiErrorMessage(err))
    } finally {
      setLocSaving(false)
    }
  }

  const editLocation = loc => {
    setLocForm({
      id: loc.id,
      name: loc.name || '',
      address: loc.address || '',
      coords: `${loc.lat}, ${loc.lng}`,
      radius_m: loc.radius_m || 200,
      aliases: loc.aliases || '',
    })
    setLocMsg('')
  }

  const removeLocation = async loc => {
    if (!window.confirm(`Xoá địa điểm chuẩn "${loc.name}"?`)) return
    setLocMsg('')
    try {
      await deleteAttendanceLocation(loc.id)
      if (locForm.id === loc.id) setLocForm(EMPTY_LOC_FORM)
      setLocMsg(`Đã xoá "${loc.name}".`)
      await loadLocations()
    } catch (err) {
      setLocMsg(apiErrorMessage(err))
    }
  }

  const saveClusterLocation = async (cluster, idx) => {
    const draft = clusterDrafts[idx] || {}
    const name = (draft.name || '').trim()
    if (!name) { setLocMsg('Vui lòng nhập tên địa điểm thật trước khi lưu.'); return }
    const radius = Math.max(20, Math.min(5000, Number(draft.radius_m) || 200))
    setSavingClusterIdx(idx)
    setLocMsg('')
    try {
      await createAttendanceLocation({
        name,
        address: (draft.address || '').trim(),
        lat: cluster.lat,
        lng: cluster.lng,
        radius_m: radius,
        aliases: (cluster.sample_texts || []).slice(0, 3).join(', '),
      })
      setLocMsg(`Đã lưu địa điểm "${name}" cho cụm toạ độ ${cluster.lat}, ${cluster.lng}.`)
      setClusterDrafts(prev => { const next = { ...prev }; delete next[idx]; return next })
      await loadLocations()
    } catch (err) {
      setLocMsg(apiErrorMessage(err))
    } finally {
      setSavingClusterIdx(-1)
    }
  }

  const downloadTemplate = async () => {
    try {
      const res = await downloadAttendanceLocationsTemplate()
      const url = URL.createObjectURL(new Blob([res.data]))
      const a = document.createElement('a')
      a.href = url
      a.download = 'mau-dia-diem-chuan.xlsx'
      document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(url)
    } catch (err) {
      setLocMsg(apiErrorMessage(err))
    }
  }

  const handleImportFile = async e => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setImportingLoc(true)
    setLocMsg('')
    try {
      const res = await importAttendanceLocationsXLSX(file)
      const d = res.data || {}
      setLocMsg(`Import xong: thêm mới ${d.inserted || 0}, cập nhật ${d.updated || 0}, bỏ qua ${d.skipped || 0}.`)
      await loadLocations()
    } catch (err) {
      setLocMsg(apiErrorMessage(err))
    } finally {
      setImportingLoc(false)
    }
  }

  const resetPage = fn => e => { fn(e.target.value); setPage(1) }

  const doExport = async () => {
    if (dateError) { setError(dateError); return }
    setExporting(true)
    try {
      const res = await exportAttendanceXLSX(filters)
      const url = URL.createObjectURL(new Blob([res.data]))
      const a = document.createElement('a')
      a.href = url
      a.download = `cham-cong-${source}-${dateFrom || 'all'}-${dateTo || 'now'}.xlsx`
      document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(url)
    } catch (err) {
      setError(apiErrorMessage(err))
    } finally {
      setExporting(false)
    }
  }

  const saveIdentity = async (row, code) => {
    const key = `${row.src}|${row.sender_key}`
    setSavingKey(key)
    setMapMsg('')
    try {
      await updateAttendanceIdentity({ source: row.src, sender_key: row.sender_key, employee_code: code || null })
      setMapMsg(code ? `Đã gán ${row.sender_name} → mã ${code}` : `Đã xoá gán mã của ${row.sender_name}`)
      await loadIdentities()
    } catch (err) {
      setMapMsg(apiErrorMessage(err))
    } finally {
      setSavingKey('')
    }
  }

  const savePick = row => {
    const key = `${row.src}|${row.sender_key}`
    const raw = (picks[key] || '').trim()
    const code = raw.split('—')[0].trim()
    if (!employees.some(e => e.employee_code === code)) {
      setMapMsg('Mã nhân viên chưa đúng — hãy chọn từ danh sách gợi ý.')
      return
    }
    saveIdentity(row, code)
  }

  const savePlace = async r => {
    setSavingPlace(true)
    try {
      await updateAttendanceVisitPlace({ source: r.src, record_id: r.first_record_id, place: placeDraft })
      setEditingPlace('')
      await load()
    } catch (err) {
      setError(apiErrorMessage(err))
    } finally {
      setSavingPlace(false)
    }
  }

  const renderPlace = r => {
    const key = `${r.day}|${r.src}|${r.sender_key}|${r.visit_no}`
    if (editingPlace === key) {
      return (
        <span className="at-place-edit">
          <input value={placeDraft} onChange={e => setPlaceDraft(e.target.value)} placeholder="Tên cửa hàng (để trống = tên tự trích)" />
          <button className="at-btn" disabled={savingPlace} onClick={() => savePlace(r)}>Lưu</button>
          <button className="at-btn" disabled={savingPlace} onClick={() => setEditingPlace('')}>Huỷ</button>
        </span>
      )
    }
    return (
      <span className="at-place-view">
        {r.places
          ? <span>{r.places}{r.place_edited ? ' · đã sửa' : ''}</span>
          : (r.lat != null && r.lng != null)
            ? <a href={`https://www.google.com/maps?q=${r.lat},${r.lng}`} target="_blank" rel="noreferrer">Xem vị trí</a>
            : <span className="at-sub">Chưa có tên cửa hàng</span>}
        {r.src !== 'app' && (
          <button className="at-icon-btn" title="Bổ sung / sửa tên cửa hàng" onClick={() => { setEditingPlace(key); setPlaceDraft(r.places || '') }}>
            <Pencil size={13} />
          </button>
        )}
      </span>
    )
  }

  const switchView = v => { setView(v); setPage(1) }

  return (
    <div className="at-page">
      <div className="at-header">
        <div>
          <h1>{SOURCE_META[source].title}</h1>
          <p>
            Nguồn: <strong>{SOURCE_META[source].label}</strong> — tách riêng, không trộn nguồn khác.
            {source === 'gps'
              ? ' Dữ liệu từ app chấm công GPS (phiên + ping).'
              : ' Check-in, check-out và vị trí nhân viên gửi trong group.'}
          </p>
        </div>
        <div className="at-header-actions">
          <button
            className="at-btn"
            onClick={view === 'mapping' ? loadIdentities : view === 'locations' ? loadLocations : load}
            disabled={loading || mapLoading || locLoading}
          >
            <RefreshCw size={15} className={loading || mapLoading || locLoading ? 'at-spin' : ''} /> Làm mới
          </button>
          {view === 'events' && (
            <button className="at-btn at-btn-primary" onClick={doExport} disabled={exporting}>
              <Download size={15} /> {exporting ? 'Đang xuất...' : 'Xuất .xlsx'}
            </button>
          )}
        </div>
      </div>

      <div className="at-tabs">
        <button className={view === 'events' ? 'at-tab-on' : ''} onClick={() => switchView('events')}>Chi tiết sự kiện</button>
        <button className={view === 'summary' ? 'at-tab-on' : ''} onClick={() => switchView('summary')}>Tổng hợp chấm công</button>
        <button className={view === 'mapping' ? 'at-tab-on' : ''} onClick={() => switchView('mapping')}>Gán mã NV</button>
        <button className={view === 'locations' ? 'at-tab-on' : ''} onClick={() => switchView('locations')}>Địa điểm chuẩn</button>
        <button className={view === 'gps-admin' ? 'at-tab-on' : ''} onClick={() => switchView('gps-admin')}>Quản lý GPS & Firebase</button>
        <button className={view === 'roster' ? 'at-tab-on' : ''} onClick={() => switchView('roster')}>Phân ca</button>
        <button className={view === 'work-settings' ? 'at-tab-on' : ''} onClick={() => switchView('work-settings')}>Cài đặt chấm công</button>
      </div>

      {(view === 'events' || view === 'summary') && (
        <div className="at-filter-box">
          <div className="at-source-seg" role="tablist" aria-label="Nguồn chấm công">
            {['gps', 'zalo', 'whatsapp'].map(key => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={source === key}
                className={source === key ? `at-seg-on ${SOURCE_META[key].cls}` : ''}
                onClick={() => changeSource(key)}
              >
                {SOURCE_META[key].label}
              </button>
            ))}
            <button
              type="button"
              className="at-seg-link"
              title="Tổng hợp GPS chi tiết trong Cài đặt"
              onClick={() => navigate('/admin/settings?tab=cham-cong')}
            >
              <Navigation size={14} /> GPS trong Cài đặt
            </button>
          </div>
          <div className="at-filters">
            <select
              aria-label="Phòng ban"
              value={department}
              onChange={e => { setDepartment(e.target.value); setSenderKey(''); setPage(1) }}
            >
              <option value="">Tất cả phòng ban</option>
              {departments.map(d => (
                <option key={d.value} value={d.value}>{d.label} ({d.users} user)</option>
              ))}
            </select>
            <select
              aria-label="User / nhân viên"
              value={senderKey}
              onChange={resetPage(setSenderKey)}
            >
              <option value="">Tất cả user</option>
              {filterUsers.map(u => (
                <option key={`${u.src}-${u.sender_key}`} value={u.sender_key}>
                  {u.employee_name || u.sender_name}
                  {u.employee_code ? ` · Mã ${u.employee_code}` : ' · chưa gán mã'}
                  {u.department ? ` · ${u.department}` : ''}
                </option>
              ))}
            </select>
            {source !== 'gps' && (
              <select aria-label="Group" value={groupName} onChange={resetPage(setGroupName)}>
                <option value="">Tất cả group {SOURCE_META[source].label}</option>
                {groups.map(g => (
                  <option key={`${g.src}-${g.group_name}`} value={g.group_name}>
                    {g.group_name} ({g.records})
                  </option>
                ))}
              </select>
            )}
            <label className="at-date">Từ <input type="date" lang="vi" value={dateFrom} onChange={resetPage(setDateFrom)} /></label>
            <label className="at-date">Đến <input type="date" lang="vi" value={dateTo} onChange={resetPage(setDateTo)} /></label>
            <select aria-label="Loại sự kiện" value={eventType} onChange={resetPage(setEventType)}>
              <option value="">Tất cả loại</option>
              <option value="checkin">Check-in</option>
              <option value="checkout">Check-out</option>
              <option value="vitri">Vị trí</option>
            </select>
            <div className="at-search at-place-search">
              <MapPin size={15} />
              <input placeholder="Địa điểm..." value={place} onChange={e => setPlace(e.target.value)} />
            </div>
            <div className="at-search">
              <Search size={15} />
              <input placeholder="Tìm tên, mã NV, nội dung..." value={query} onChange={e => setQuery(e.target.value)} />
            </div>
            <button type="button" className="at-btn at-reset-btn" onClick={resetFilters}>
              <RotateCcw size={14} /> Xoá lọc
            </button>
          </div>
          {dateError && <div className="at-error">{dateError}</div>}
        </div>
      )}

      {view === 'summary' ? (
        <WorkBoard source={source} department={department} senderKey={senderKey}
          dateFrom={dateFrom} dateTo={dateTo} query={serverQuery} />
      ) : view === 'roster' ? (
        <ShiftAssignment />
      ) : view === 'work-settings' ? (
        <AttendanceSettings />
      ) : view === 'gps-admin' ? (
        <GpsAdminPanel />
      ) : view === 'mapping' ? (
        <>
          <div className="at-context">
            <div className="at-context-group">Gán mã nhân viên</div>
            <div className="at-rule">Tên hiển thị trên Zalo/WhatsApp thường thiếu họ tên đầy đủ. Gán 1 lần theo tài khoản người gửi — từ đó trang chấm công và file xuất dùng họ tên chuẩn + mã NV, và ô tìm kiếm lọc được theo mã NV / họ tên chuẩn.</div>
          </div>
          {mapMsg && <div className="at-map-msg">{mapMsg}</div>}
          {error && <div className="at-error">{error}</div>}
          {mapLoading ? (
            <div className="at-empty">Đang tải...</div>
          ) : (
            <div className="at-map-list">
              <datalist id="at-emp-list">
                {employees.map(e => <option key={e.employee_code} value={empLabel(e)} />)}
              </datalist>
              {identities.map(row => {
                const key = `${row.src}|${row.sender_key}`
                const busy = savingKey === key
                return (
                  <article key={key} className="at-map-row">
                    <div className="at-map-head">
                      <span className="at-sum-name"><UserRound size={16} /> {row.sender_name}</span>
                      <span className="at-sub">{row.groups} · {row.records} tin</span>
                    </div>
                    {row.employee_code ? (
                      <div className="at-map-current">
                        <span className="at-map-assigned"><Link2 size={14} /> {row.employee_code} · {row.employee_name}{row.employee_department ? ' · ' + row.employee_department : ''} <span className="at-sub">({row.origin === 'auto' ? 'tự khớp' : 'thủ công'})</span></span>
                        <button className="at-btn" disabled={busy} onClick={() => saveIdentity(row, null)}><Unlink size={14} /> Xoá gán</button>
                      </div>
                    ) : (
                      <>
                        {row.suggestions?.length > 0 && (
                          <div className="at-chips">
                            <span className="at-sub">Ứng viên:</span>
                            {row.suggestions.map(sug => (
                              <button key={sug.employee_code} className="at-chip-btn" disabled={busy} onClick={() => saveIdentity(row, sug.employee_code)}>
                                {sug.employee_code} · {sug.full_name}
                              </button>
                            ))}
                          </div>
                        )}
                        <div className="at-map-form">
                          <input
                            list="at-emp-list"
                            placeholder="Gõ mã NV hoặc họ tên để tìm..."
                            value={picks[key] || ''}
                            onChange={e => setPicks(prev => ({ ...prev, [key]: e.target.value }))}
                          />
                          <button className="at-btn at-btn-primary" disabled={busy} onClick={() => savePick(row)}>Lưu gán</button>
                        </div>
                      </>
                    )}
                  </article>
                )
              })}
            </div>
          )}
        </>
      ) : view === 'locations' ? (
        <>
          <div className="at-context at-loc-header">
            <div>
              <div className="at-context-group">Địa điểm chuẩn</div>
              <div className="at-rule">Gán tên thật + toạ độ cho cửa hàng/văn phòng. Khi nhân viên gửi vị trí trong bán kính thiết lập, hệ thống tự đổi viết tắt thành tên địa điểm thật trên web và file Excel (giữ nguyên tin gốc ở cột Nội dung).</div>
            </div>
            <div className="at-loc-tools">
              <button type="button" className="at-btn" onClick={downloadTemplate}>
                <Download size={14} /> Tải mẫu Excel
              </button>
              <button type="button" className="at-btn" disabled={importingLoc} onClick={() => fileInputRef.current?.click()}>
                <Upload size={14} /> {importingLoc ? 'Đang import...' : 'Import .xlsx'}
              </button>
              <input ref={fileInputRef} type="file" accept=".xlsx" hidden onChange={handleImportFile} />
            </div>
          </div>

          {locMsg && <div className="at-map-msg">{locMsg}</div>}
          {error && <div className="at-error">{error}</div>}

          <form className="at-loc-form" onSubmit={saveLocationForm}>
            <div className="at-loc-form-title">
              {locForm.id ? 'Sửa địa điểm chuẩn' : 'Thêm địa điểm chuẩn'}
            </div>
            <div className="at-loc-grid">
              <input
                placeholder="Tên địa điểm thật * (vd: Văn phòng Golden Farm)"
                value={locForm.name}
                onChange={e => setLocForm(f => ({ ...f, name: e.target.value }))}
              />
              <input
                placeholder="Địa chỉ chính (tuỳ chọn)"
                value={locForm.address}
                onChange={e => setLocForm(f => ({ ...f, address: e.target.value }))}
              />
              <input
                placeholder="Toạ độ lat, lng * (vd: 10.808000, 106.753050)"
                value={locForm.coords}
                onChange={e => setLocForm(f => ({ ...f, coords: e.target.value }))}
              />
              <input
                type="number"
                min={20}
                max={5000}
                placeholder="Bán kính (m)"
                value={locForm.radius_m}
                onChange={e => setLocForm(f => ({ ...f, radius_m: e.target.value }))}
              />
              <input
                placeholder="Viết tắt (vd: vp, văn phòng)"
                value={locForm.aliases}
                onChange={e => setLocForm(f => ({ ...f, aliases: e.target.value }))}
              />
            </div>
            <div className="at-loc-form-actions">
              <button type="submit" className="at-btn at-btn-primary" disabled={locSaving}>
                <Plus size={14} /> {locSaving ? 'Đang lưu...' : (locForm.id ? 'Cập nhật địa điểm' : 'Lưu địa điểm')}
              </button>
              {locForm.id && (
                <button type="button" className="at-btn" onClick={() => setLocForm(EMPTY_LOC_FORM)}>Huỷ sửa</button>
              )}
            </div>
          </form>

          {locLoading ? (
            <div className="at-empty">Đang tải...</div>
          ) : (
            <>
              <div className="at-loc-section-title">Danh mục đã lưu ({locations.length})</div>
              {locations.length === 0 ? (
                <div className="at-empty">Chưa có địa điểm chuẩn nào — hãy thêm ở trên hoặc chọn từ cụm toạ độ gợi ý bên dưới.</div>
              ) : (
                <div className="at-map-list">
                  {locations.map(loc => (
                    <article key={loc.id} className="at-map-row at-loc-row">
                      <div className="at-loc-main">
                        <div className="at-map-head">
                          <span className="at-sum-name"><MapPin size={15} /> {loc.name}</span>
                          <span className="at-chip at-badge-checkin">Bán kính {loc.radius_m}m</span>
                          <span className="at-sub">{loc.matched_records || 0} lượt khớp</span>
                        </div>
                        <div className="at-loc-meta">
                          {loc.address && <span>{loc.address}</span>}
                          <a href={`https://www.google.com/maps?q=${loc.lat},${loc.lng}`} target="_blank" rel="noreferrer">
                            {loc.lat}, {loc.lng}
                          </a>
                          {loc.aliases && <span className="at-sub">Viết tắt: {loc.aliases}</span>}
                        </div>
                      </div>
                      <div className="at-loc-actions">
                        <button type="button" className="at-btn" onClick={() => editLocation(loc)}>
                          <Pencil size={13} /> Sửa
                        </button>
                        <button type="button" className="at-btn at-btn-danger" onClick={() => removeLocation(loc)}>
                          <Trash2 size={13} /> Xoá
                        </button>
                      </div>
                    </article>
                  ))}
                </div>
              )}

              <div className="at-loc-section-title">Cụm toạ độ hay gặp chưa đặt tên ({clusters.length})</div>
              {clusters.length === 0 ? (
                <div className="at-empty">Không còn cụm toạ độ nào chưa đặt tên.</div>
              ) : (
                <div className="at-map-list">
                  {clusters.map((c, idx) => {
                    const draft = clusterDrafts[idx] || {}
                    const busy = savingClusterIdx === idx
                    return (
                      <article key={`${c.lat}-${c.lng}-${idx}`} className="at-map-row">
                        <div className="at-map-head">
                          <a className="at-map-link" href={`https://www.google.com/maps?q=${c.lat},${c.lng}`} target="_blank" rel="noreferrer">
                            <MapPin size={15} /> {c.lat}, {c.lng}
                          </a>
                          <span className="at-chip at-badge-vitri">{c.count} lượt</span>
                          {c.province && <span className="at-chip at-badge-thongbao">{c.province}</span>}
                          <span className="at-sub">{c.senders_count} nhân viên · {(c.groups || []).join(', ')}</span>
                        </div>
                        {(c.suggested_name || c.sample_texts?.length > 0) && (
                          <div className="at-chips">
                            <span className="at-sub">Gợi ý:</span>
                            {c.suggested_name && (
                              <button
                                type="button"
                                className="at-chip-btn"
                                title="Bấm để điền tên đã mở rộng viết tắt"
                                onClick={() => setClusterDrafts(prev => ({
                                  ...prev,
                                  [idx]: { ...(prev[idx] || {}), name: c.suggested_name },
                                }))}
                              >
                                {c.suggested_name}
                              </button>
                            )}
                            {(c.sample_texts || []).filter(txt => txt !== c.suggested_name).map(txt => (
                              <button
                                key={txt}
                                type="button"
                                className="at-chip-btn"
                                title="Bấm để điền nhanh vào ô tên"
                                onClick={() => setClusterDrafts(prev => ({
                                  ...prev,
                                  [idx]: { ...(prev[idx] || {}), name: txt },
                                }))}
                              >
                                {txt}
                              </button>
                            ))}
                          </div>
                        )}
                        <div className="at-cluster-form">
                          <input
                            placeholder="Tên địa điểm thật..."
                            value={draft.name || ''}
                            onChange={e => setClusterDrafts(prev => ({
                              ...prev,
                              [idx]: { ...(prev[idx] || {}), name: e.target.value },
                            }))}
                          />
                          <input
                            placeholder="Địa chỉ (tuỳ chọn)"
                            value={draft.address || ''}
                            onChange={e => setClusterDrafts(prev => ({
                              ...prev,
                              [idx]: { ...(prev[idx] || {}), address: e.target.value },
                            }))}
                          />
                          <input
                            className="at-radius-input"
                            type="number"
                            min={20}
                            max={5000}
                            placeholder="200m"
                            value={draft.radius_m ?? 200}
                            onChange={e => setClusterDrafts(prev => ({
                              ...prev,
                              [idx]: { ...(prev[idx] || {}), radius_m: e.target.value },
                            }))}
                          />
                          <button
                            type="button"
                            className="at-btn at-btn-primary"
                            disabled={busy}
                            onClick={() => saveClusterLocation(c, idx)}
                          >
                            {busy ? 'Đang lưu...' : 'Lưu điểm chuẩn'}
                          </button>
                        </div>
                      </article>
                    )
                  })}
                </div>
              )}
            </>
          )}
        </>
      ) : (
        <>
          <div className="at-context">
            <div className="at-context-group">
              <span className={`at-src-chip ${SOURCE_META[source].cls}`}>{SOURCE_META[source].label}</span>{' '}
              {source === 'gps' ? 'Phiên chấm công GPS' : (groupName || `Tất cả group ${SOURCE_META[source].label}`)}
            </div>
            <div className="at-context-sub">
              {fmtDayInput(dateFrom)} → {fmtDayInput(dateTo)} · {total} {view === 'summary' ? 'lượt' : 'mục'}
              {department ? ` · ${department === '__unassigned__' ? 'Chưa gán phòng ban' : department}` : ''}
            </div>
            {view === 'summary' && stats && (
              <div className="at-kpi-row">
                <span><strong>{stats.employees}</strong> nhân viên</span>
                <span><strong>{stats.checkins}</strong> check-in</span>
                <span><strong>{stats.checkouts}</strong> check-out</span>
                {source === 'gps'
                  ? <span><strong>{stats.pings || 0}</strong> ping GPS</span>
                  : <span><strong>{stats.vitris}</strong> vị trí</span>}
                <span><strong>{stats.events}</strong> sự kiện</span>
              </div>
            )}
            {view === 'summary' && source !== 'gps' && (
              <div className="at-rule">Mỗi lượt ghé cửa hàng = 1 dòng: các tin cách nhau dưới 45 phút gộp chung 1 lượt. Tên cửa hàng bấm nút bút chì để bổ sung/sửa. Chi tiết từng tin theo giờ xem ở tab Chi tiết sự kiện.</div>
            )}
          </div>

          {error && <div className="at-error">{error}</div>}

          {loading ? (
            <div className="at-empty">Đang tải...</div>
          ) : rows.length === 0 ? (
            <div className="at-empty">Chưa có dữ liệu khớp bộ lọc.</div>
          ) : view === 'summary' ? (
            <>
              <div className="at-table-wrap">
                <table className="at-table">
                  <thead>
                    <tr>
                      <th>Ngày</th><th>Nguồn</th><th>Nhân viên</th>
                      <th>Giờ</th>
                      <th>Số tin</th><th>Địa điểm</th>
                      {source === 'gps' && <th>Ping GPS</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map(r => (
                      <tr key={`${r.day}-${r.src}-${r.group_name}-${r.sender_key}-${r.visit_no}`}>
                        <td className="at-nowrap">{fmtDay(r.day)}</td>
                        <td><span className={`at-src-chip ${srcCls(r.src)}`}>{srcLabel(r.src)}</span></td>
                        <td>
                          <div><UserRound size={13} /> {displayName(r)}</div>
                          <div className="at-sub">{codeLine(r)}</div>
                        </td>
                        <td className="at-nowrap">{fmtVisitTime(r)}</td>
                        <td className="at-nowrap">{r.events} tin <span className="at-sub">({eventBreakdown(r)})</span></td>
                        <td>
                          <div>{renderPlace(r)}</div>
                          {r.province && <div className="at-sub">{r.province}</div>}
                        </td>
                        {source === 'gps' && (
                          <td className="at-nowrap">
                            {r.ping_count || 0} ping
                            {r.last_ping_at && <div className="at-sub">cuối {fmtTime(r.last_ping_at)}</div>}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="at-cards">
                {rows.map(r => (
                  <article key={`${r.day}-${r.src}-${r.group_name}-${r.sender_key}-${r.visit_no}`} className="at-sum-card">
                    <div className="at-sum-head">
                      <div>
                        <span className="at-sum-name"><UserRound size={16} /> {displayName(r)}</span>
                        <div className="at-sub">{codeLine(r)}</div>
                      </div>
                      <span className="at-sum-date">{fmtDay(r.day)}{r.visit_total > 1 ? ` · Lượt ${r.visit_no}/${r.visit_total}` : ''}</span>
                    </div>
                    <div className="at-sum-times">
                      <div><label>Giờ</label><strong>{fmtVisitTime(r)}</strong></div>
                    </div>
                    <div className="at-sum-foot">
                      <span className={`at-src-chip ${srcCls(r.src)}`}>{srcLabel(r.src)}</span>
                      <span>{r.events} tin ghi nhận: {eventBreakdown(r)}</span>
                      {source === 'gps' && (
                        <span>{r.ping_count || 0} ping{r.last_ping_at ? ` · cuối ${fmtTime(r.last_ping_at)}` : ''}</span>
                      )}
                      <span>
                        <MapPin size={13} /> {renderPlace(r)}
                        {r.province ? ` · ${r.province}` : ''}
                      </span>
                    </div>
                  </article>
                ))}
              </div>
            </>
          ) : (
            <div className="at-list">
              {rows.map(ev => (
                <article key={`e-${ev.src}-${ev.id}`} className="at-card">
                  <div className="at-card-top">
                    <span className={`at-src-chip ${srcCls(ev.src)}`}>{srcLabel(ev.src)}</span>
                    <TypeBadge type={ev.record_type} />
                    <span className={`at-status ${STATUS_META[ev.status]?.cls || ''}`}>{STATUS_META[ev.status]?.label || ev.status}</span>
                    <span className="at-card-time"><Clock3 size={13} /> {fmtDateTime(ev.created_at)}</span>
                  </div>
                  <h3>{ev.record_type === 'vitri'
                    ? (ev.place || 'Chia sẻ vị trí')
                    : (ev.title || ev.content?.slice(0, 90) || '(Không có tiêu đề)')}</h3>
                  {ev.record_type === 'vitri' && ev.matched_location_address && (
                    <p className="at-card-content">{ev.matched_location_address}</p>
                  )}
                  {ev.record_type !== 'vitri' && ev.title && ev.content && ev.content !== ev.title && (
                    <p className="at-card-content">{ev.content}</p>
                  )}
                  <div className="at-card-meta">
                    <span><UserRound size={13} /> {displayName(ev)}{ev.employee_code ? ` · Mã ${ev.employee_code}` : ''}</span>
                    {(ev.place && ev.record_type !== 'vitri') ? (
                      <span>
                        <MapPin size={13} /> {ev.place}
                        {ev.province ? ` · ${ev.province}` : ''}
                        {ev.matched_distance_m != null ? ` (${ev.matched_distance_m}m)` : ''}
                      </span>
                    ) : (
                      ev.province && <span><MapPin size={13} /> {ev.province}</span>
                    )}
                    {(ev.lat != null && ev.lng != null) && (
                      <span><MapPin size={13} /> <a href={`https://www.google.com/maps?q=${ev.lat},${ev.lng}`} target="_blank" rel="noreferrer">{ev.lat}, {ev.lng}</a></span>
                    )}
                  </div>
                </article>
              ))}
            </div>
          )}

          <div className="at-pagination">
            <button className="at-btn" disabled={page <= 1} onClick={() => setPage(p => p - 1)}>← Trước</button>
            <span>Trang {page}/{totalPages} · {total} {view === 'summary' ? 'dòng' : 'mục'}</span>
            <button className="at-btn" disabled={page >= totalPages} onClick={() => setPage(p => p + 1)}>Sau →</button>
          </div>
        </>
      )}
    </div>
  )
}
