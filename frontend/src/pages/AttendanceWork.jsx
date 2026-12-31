import AttendanceDate from '../components/AttendanceDate'
import React, { useCallback, useEffect, useState } from 'react'
import { Download, Pencil, Plus, RefreshCw, Trash2, X } from 'lucide-react'
import {
  apiErrorMessage, getAttendanceWorkSettings, updateAttendanceWorkSettings,
  createAttendanceShift, updateAttendanceShift, deleteAttendanceShift,
  createAttendanceHoliday, deleteAttendanceHoliday,
  getAttendanceWorkEmployees, getAttendanceAssignments,
  createAttendanceAssignment, deleteAttendanceAssignment,
  assignAttendanceRoster, getAttendanceRoster, deleteAttendanceRoster,
  getAttendanceDaily, recalcAttendanceDaily, overrideAttendanceDaily,
  exportAttendanceWorkXLSX,
} from '../services/api'

const BLOCK_LABELS = { office: 'Văn phòng', factory: 'Xưởng sản xuất' }
const EMPTY_SHIFT = {
  id: null, code: '', name: '', block: 'office', start_time: '08:00',
  end_time: '17:00', is_overnight: false, break_start: '12:00',
  break_end: '13:00', break_minutes: 60, deduct_break: true,
  early_checkin_minutes: 60, late_checkout_minutes: 240,
  standard_hours: 8, late_grace_minutes: 5, early_grace_minutes: 5,
  full_day_min_hours: 7, half_day_min_hours: 3.5, active: true,
}
const WEEKDAYS = [[1, 'T2'], [2, 'T3'], [3, 'T4'], [4, 'T5'], [5, 'T6'], [6, 'T7'], [7, 'CN']]
const STATUS_OPTIONS = ['Đủ công', 'Đi trễ', 'Về sớm', 'Thiếu Check-out',
  'Thiếu Check-in', 'Thiếu công', 'Vắng', 'Ngày nghỉ / Lễ', 'Chưa gán ca', 'Có OT']
const pad = n => String(n).padStart(2, '0')
const todayStr = () => {
  const d = new Date()
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}
const fmtDay = day => {
  if (!day) return '—'
  const [y, m, d] = String(day).split('-')
  return `${d}/${m}/${y}`
}
const fmtHM = iso => iso
  ? new Intl.DateTimeFormat('vi-VN', { hour: '2-digit', minute: '2-digit' }).format(new Date(iso))
  : '—'
const statusLabel = value => value?.replace('Check-in', 'chấm vào').replace('Check-out', 'chấm ra').replace('Có OT', 'Có tăng ca')
const statusCls = s => ({
  'Đủ công': 'at-wk-ok', 'Đi trễ': 'at-wk-warn', 'Về sớm': 'at-wk-warn',
  'Thiếu Check-out': 'at-wk-bad', 'Thiếu Check-in': 'at-wk-bad',
  'Thiếu công': 'at-wk-warn', 'Vắng': 'at-wk-bad',
  'Ngày nghỉ / Lễ': 'at-wk-off', 'Ngày nghỉ': 'at-wk-off',
  'Chưa gán ca': 'at-wk-off',
}[s] || 'at-wk-off')

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

// ── Bảng công theo ngày (tab Tổng hợp chấm công) ──────────────────────────
export function WorkBoard({ source, department, senderKey, dateFrom, dateTo, query }) {
  const [rows, setRows] = useState([])
  const [total, setTotal] = useState(0)
  const [stats, setStats] = useState(null)
  const [shifts, setShifts] = useState([])
  const [shiftCode, setShiftCode] = useState('')
  const [status, setStatus] = useState('')
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState('')
  const [editing, setEditing] = useState(null)
  const pageSize = 50

  useEffect(() => {
    getAttendanceWorkSettings()
      .then(res => setShifts(res.data.shifts || []))
      .catch(() => setShifts([]))
  }, [])
  useEffect(() => { setPage(1) }, [source, department, senderKey, dateFrom, dateTo, query, shiftCode, status])

  const params = {
    source, date_from: dateFrom, date_to: dateTo,
    department: department || undefined,
    sender_key: senderKey || undefined,
    shift_code: shiftCode || undefined,
    status: status || undefined,
    q: query || undefined,
  }
  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await getAttendanceDaily({ ...params, page, page_size: pageSize })
      setRows(res.data.data || [])
      setTotal(res.data.total || 0)
      setStats(res.data.stats || null)
      setError('')
    } catch (err) {
      setError(apiErrorMessage(err))
    } finally {
      setLoading(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, department, senderKey, dateFrom, dateTo, query, shiftCode, status, page])
  useEffect(() => { load() }, [load])

  const doExport = async mode => {
    setBusy(mode)
    try {
      const res = await exportAttendanceWorkXLSX({ ...params, mode })
      downloadBlob(res.data, mode === 'month'
        ? `tong-hop-cong-thang-${source}.xlsx` : `bang-cong-ngay-${source}.xlsx`)
    } catch (err) {
      setError(apiErrorMessage(err))
    } finally {
      setBusy('')
    }
  }
  const doRecalc = async () => {
    setBusy('recalc')
    try {
      const res = await recalcAttendanceDaily({ source, date_from: dateFrom, date_to: dateTo })
      setMsg(`Đã tính lại công ${res.data.recalculated} dòng (${fmtDay(dateFrom)} → ${fmtDay(dateTo)}).`)
      await load()
    } catch (err) {
      setError(apiErrorMessage(err))
    } finally {
      setBusy('')
    }
  }

  const totalPages = Math.max(1, Math.ceil(total / pageSize))
  return (
    <div>
      <div className="at-wk-toolbar">
        <select aria-label="Ca làm việc" value={shiftCode} onChange={e => setShiftCode(e.target.value)}>
          <option value="">Tất cả ca</option>
          {shifts.map(s => <option key={s.id} value={s.code}>{s.code} — {s.name}</option>)}
        </select>
        <select aria-label="Trạng thái công" value={status} onChange={e => setStatus(e.target.value)}>
          <option value="">Tất cả trạng thái</option>
          {STATUS_OPTIONS.map(s => <option key={s} value={s}>{statusLabel(s)}</option>)}
        </select>
        <button className="at-btn" onClick={doRecalc} disabled={busy === 'recalc'}>
          <RefreshCw size={14} className={busy === 'recalc' ? 'at-spin' : ''} /> Tính lại công
        </button>
        <button className="at-btn" onClick={() => doExport('detail')} disabled={busy === 'detail'}>
          <Download size={14} /> Xuất bảng công ngày
        </button>
        <button className="at-btn at-btn-primary" onClick={() => doExport('month')} disabled={busy === 'month'}>
          <Download size={14} /> Xuất tổng hợp tháng
        </button>
      </div>
      {msg && <div className="at-map-msg">{msg}</div>}
      {error && <div className="at-error">{error}</div>}
      {stats && (
        <div className="at-kpi-row">
          <span><strong>{stats.rows}</strong> dòng công</span>
          <span><strong>{stats.employees}</strong> nhân viên</span>
          <span>Tổng công <strong>{stats.total_units}</strong></span>
          <span>Tăng ca <strong>{Math.round(stats.ot_minutes / 60 * 10) / 10}g</strong></span>
          <span>Đi trễ <strong>{stats.late_count}</strong></span>
          <span>Về sớm <strong>{stats.early_count}</strong></span>
          <span>Thiếu chấm ra <strong>{stats.missing_checkout}</strong></span>
          <span>Vắng <strong>{stats.absent}</strong></span>
        </div>
      )}
      {loading ? <div className="at-empty">Đang tải bảng công...</div> : rows.length === 0 ? (
        <div className="at-empty">Chưa có dòng công nào trong khoảng lọc. Gán ca tại tab Phân ca để hệ thống tính công/trễ/tăng ca.</div>
      ) : (
        <div className="at-table-wrap at-wk-wrap">
          <table className="at-table at-wk-table">
            <thead>
              <tr>
                <th>Ngày</th><th>Nhân viên</th><th>Ca</th><th>Giờ vào</th>
                <th>Giờ ra</th><th>Trễ/Sớm</th><th>Giờ làm</th><th>Tăng ca</th>
                <th>Công</th><th>Trạng thái</th><th>Địa điểm</th><th></th>
              </tr>
            </thead>
            <tbody>
              {rows.map(r => (
                <tr key={`${r.employee_code}|${r.work_date}`}>
                  <td>{fmtDay(r.work_date)}</td>
                  <td>
                    <div className="at-wk-name">{r.employee_name}</div>
                    <div className="at-sub">Mã {r.employee_code}{r.department ? ` · ${r.department}` : ''}</div>
                  </td>
                  <td>{r.shift_code
                    ? <><strong>{r.shift_code}</strong><div className="at-sub">{r.shift_time}</div></>
                    : <span className="at-sub">Chưa gán</span>}</td>
                  <td>{fmtHM(r.first_in)}</td>
                  <td>{fmtHM(r.last_out)}</td>
                  <td>
                    {r.late_minutes > 0 && <div className="at-wk-late">Trễ {r.late_minutes}p</div>}
                    {r.early_minutes > 0 && <div className="at-wk-late">Sớm {r.early_minutes}p</div>}
                    {!r.late_minutes && !r.early_minutes && '—'}
                  </td>
                  <td>{r.work_hours != null ? `${r.work_hours}g` : '—'}</td>
                  <td>{r.ot_minutes > 0
                    ? <>{Math.round(r.ot_minutes / 60 * 100) / 100}g
                      <div className="at-sub">×{r.ot_factor}{r.ot_approved ? '' : ' · chờ duyệt'}</div></>
                    : '—'}</td>
                  <td><strong>{r.work_units}</strong></td>
                  <td>
                    <span className={`at-wk-status ${statusCls(r.status)}`}>{statusLabel(r.status)}</span>
                    {r.flags.filter(f => f !== r.status).map(f => (
                      <div key={f} className="at-sub">{f}</div>
                    ))}
                    {r.overridden && <div className="at-sub">Đã sửa thủ công</div>}
                  </td>
                  <td className="at-wk-place">{r.in_place || r.out_place || '—'}</td>
                  <td>
                    <button className="at-icon-btn" title="Điều chỉnh thủ công"
                      onClick={() => setEditing(r)}>
                      <Pencil size={14} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {totalPages > 1 && (
        <div className="at-pagination">
          <button className="at-btn" disabled={page <= 1} onClick={() => setPage(p => p - 1)}>Trước</button>
          <span>Trang {page}/{totalPages} · {total} dòng</span>
          <button className="at-btn" disabled={page >= totalPages} onClick={() => setPage(p => p + 1)}>Sau</button>
        </div>
      )}
      {editing && (
        <OverrideModal row={editing} source={source} shifts={shifts}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); load() }} />
      )}
    </div>
  )
}

function OverrideModal({ row, source, shifts, onClose, onSaved }) {
  const [form, setForm] = useState({
    first_in: row.first_in ? fmtHM(row.first_in) : '',
    last_out: row.last_out ? fmtHM(row.last_out) : '',
    shift_code: row.shift_code || '',
    ot_approved: row.ot_approved,
    reason: '',
  })
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const save = async () => {
    if (!form.reason.trim()) { setError('Bắt buộc nhập lý do điều chỉnh.'); return }
    setSaving(true)
    try {
      await overrideAttendanceDaily({
        employee_code: row.employee_code, work_date: row.work_date, source,
        first_in: form.first_in || undefined,
        last_out: form.last_out || undefined,
        shift_code: form.shift_code || undefined,
        ot_approved: form.ot_approved,
        reason: form.reason.trim(),
      })
      onSaved()
    } catch (err) {
      setError(apiErrorMessage(err))
    } finally {
      setSaving(false)
    }
  }
  return (
    <div className="at-modal-backdrop" onClick={onClose}>
      <div className="at-modal" onClick={e => e.stopPropagation()}>
        <button className="at-modal-close" onClick={onClose}><X size={18} /></button>
        <h2>Điều chỉnh công — {row.employee_name}</h2>
        <p className="at-sub">Ngày {fmtDay(row.work_date)} · Mã {row.employee_code} · Nguồn {source.toUpperCase()}</p>
        {error && <div className="at-error">{error}</div>}
        <div className="at-wk-form">
          <label>Giờ vào (HH:MM)
            <input type="time" value={form.first_in}
              onChange={e => setForm(f => ({ ...f, first_in: e.target.value }))} />
          </label>
          <label>Giờ ra (HH:MM)
            <input type="time" value={form.last_out}
              onChange={e => setForm(f => ({ ...f, last_out: e.target.value }))} />
          </label>
          <label>Ca áp dụng
            <select value={form.shift_code}
              onChange={e => setForm(f => ({ ...f, shift_code: e.target.value }))}>
              <option value="">Giữ nguyên</option>
              {shifts.map(s => <option key={s.id} value={s.code}>{s.code} — {s.name}</option>)}
            </select>
          </label>
          <label className="at-wk-check">
            <input type="checkbox" checked={form.ot_approved}
              onChange={e => setForm(f => ({ ...f, ot_approved: e.target.checked }))} />
            Duyệt tăng ca ngày này
          </label>
          <label>Lý do điều chỉnh *
            <input value={form.reason} placeholder="VD: Quên chấm ra, xác nhận với quản lý"
              onChange={e => setForm(f => ({ ...f, reason: e.target.value }))} />
          </label>
        </div>
        <div className="at-actions">
          <button className="at-btn at-btn-primary" disabled={saving} onClick={save}>
            {saving ? 'Đang lưu...' : 'Lưu điều chỉnh'}
          </button>
          <button className="at-btn" onClick={onClose}>Huỷ</button>
        </div>
      </div>
    </div>
  )
}

// ── Phân ca ───────────────────────────────────────────────────────────────
export function ShiftAssignment() {
  const [shifts, setShifts] = useState([])
  const [employees, setEmployees] = useState([])
  const [departments, setDepartments] = useState([])
  const [assignments, setAssignments] = useState([])
  const [roster, setRoster] = useState([])
  const [error, setError] = useState('')
  const [msg, setMsg] = useState('')
  const [form, setForm] = useState({
    scope: 'department', department: '', block: 'office', departments: [],
    employee_code: '', shift_code: 'HC', effective_from: '', effective_to: '',
  })
  const [rosterForm, setRosterForm] = useState({
    department: '', employee_codes: [], shift_code: 'CA1',
    date_from: todayStr(), date_to: todayStr(), weekdays: [1, 2, 3, 4, 5, 6, 7],
  })
  const [showShiftForm, setShowShiftForm] = useState(false)
  const [shiftForm, setShiftForm] = useState(EMPTY_SHIFT)
  const [viewFrom, setViewFrom] = useState(todayStr())
  const [viewTo, setViewTo] = useState(() => {
    const d = new Date(); d.setDate(d.getDate() + 6)
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  })

  const load = useCallback(async () => {
    try {
      const [s, e, a] = await Promise.all([
        getAttendanceWorkSettings(), getAttendanceWorkEmployees(),
        getAttendanceAssignments(),
      ])
      setShifts(s.data.shifts || [])
      setEmployees(e.data.employees || [])
      setDepartments(e.data.departments || [])
      setAssignments(a.data.data || [])
      setError('')
    } catch (err) {
      setError(apiErrorMessage(err))
    }
  }, [])
  useEffect(() => { load() }, [load])

  const loadRoster = useCallback(async () => {
    try {
      const res = await getAttendanceRoster({
        date_from: viewFrom, date_to: viewTo,
        department: rosterForm.department || undefined,
      })
      setRoster(res.data.data || [])
    } catch (err) {
      setError(apiErrorMessage(err))
    }
  }, [viewFrom, viewTo, rosterForm.department])
  useEffect(() => { loadRoster() }, [loadRoster])

  const deptEmployees = rosterForm.department
    ? employees.filter(e => e.department === rosterForm.department)
    : employees

  const saveShift = async () => {
    const code = (shiftForm.code || '').trim().toUpperCase()
    const name = (shiftForm.name || '').trim()
    if (!code) { setError('Nhập mã ca (ví dụ: SX1, KD-SANG).'); return }
    if (!name) { setError('Nhập tên ca để quản lý (ví dụ: Ca sản xuất sáng).'); return }
    if (shifts.some(x => x.id !== shiftForm.id && x.code.toUpperCase() === code)) {
      setError(`Mã ca ${code} đã tồn tại.`); return
    }
    if (shifts.some(x => x.id !== shiftForm.id
        && (x.name || '').trim().toLowerCase() === name.toLowerCase())) {
      setError(`Tên ca "${name}" đã tồn tại.`); return
    }
    try {
      const body = { ...shiftForm, code, name }
      delete body.id
      if (shiftForm.id) await updateAttendanceShift(shiftForm.id, body)
      else await createAttendanceShift(body)
      setMsg(`Đã ${shiftForm.id ? 'cập nhật' : 'tạo'} ca ${code} — ${name}. Ca đã có trong danh sách chọn Phân ca bên dưới.`)
      setShiftForm(EMPTY_SHIFT)
      setShowShiftForm(false)
      setForm(f => ({ ...f, shift_code: code }))
      setRosterForm(f => ({ ...f, shift_code: code }))
      load()
    } catch (err) {
      setError(apiErrorMessage(err))
    }
  }
  const removeShift = async shift => {
    try {
      const res = await deleteAttendanceShift(shift.id)
      setMsg(res.data.message || `Đã xoá ca ${shift.code} — ${shift.name}.`)
      load()
    } catch (err) {
      setError(apiErrorMessage(err))
    }
  }
  const sf = (k, label, type = 'text', extra = {}) => (
    <label key={k}>{label}
      <input type={type} value={shiftForm[k] ?? ''} {...extra}
        onChange={e => setShiftForm(f => ({
          ...f, [k]: type === 'number' ? Number(e.target.value) : e.target.value,
        }))} />
    </label>
  )

  const submitAssignment = async () => {
    try {
      await createAttendanceAssignment({
        scope: form.scope,
        department: form.department || undefined,
        block: form.block,
        departments: form.scope === 'block' ? form.departments : undefined,
        employee_code: form.employee_code || undefined,
        shift_code: form.shift_code,
        effective_from: form.effective_from || undefined,
        effective_to: form.effective_to || undefined,
      })
      setMsg('Đã lưu phân ca mặc định.')
      load()
    } catch (err) {
      setError(apiErrorMessage(err))
    }
  }
  const submitRoster = async () => {
    if (!rosterForm.employee_codes.length) {
      setError('Chưa chọn nhân viên cho lịch xoay ca.'); return
    }
    try {
      const res = await assignAttendanceRoster(rosterForm)
      setMsg(`Đã gán ${res.data.assigned} lượt ca (${res.data.employees} NV × ${res.data.days} ngày).`)
      loadRoster()
    } catch (err) {
      setError(apiErrorMessage(err))
    }
  }

  return (
    <div>
      {error && <div className="at-error">{error}</div>}
      {msg && <div className="at-map-msg">{msg}</div>}
      <div className="at-context">
        <div className="at-context-group">Phân ca làm việc</div>
        <div className="at-rule">Ưu tiên: lịch xoay ca theo ngày &gt; ca riêng nhân viên &gt; ca phòng ban &gt; ca khối.</div>
      </div>

      <section className="at-wk-section">
        <h3>Ca làm việc của công ty</h3>
        <div className="at-rule">Mỗi ca có mã + tên riêng để quản lý. Tạo ca xong, ca xuất hiện ngay trong ô chọn Ca ở mục Ca mặc định và Lịch xoay ca bên dưới.</div>
        <div className="at-table-wrap at-wk-wrap">
          <table className="at-table">
            <thead>
              <tr><th>Mã ca</th><th>Tên ca</th><th>Khối</th><th>Giờ vào–ra</th>
                <th>Nghỉ giữa ca</th><th>Trạng thái</th><th></th></tr>
            </thead>
            <tbody>
              {shifts.map(s => (
                <tr key={s.id}>
                  <td><strong>{s.code}</strong></td>
                  <td>{s.name}</td>
                  <td>{BLOCK_LABELS[s.block]}</td>
                  <td>{s.start_time}–{s.end_time}{s.is_overnight ? ' (qua đêm)' : ''}</td>
                  <td>{s.break_start ? `${s.break_start}–${s.break_end}` : `${s.break_minutes}p`}
                    {s.deduct_break ? ' · trừ' : ' · không trừ'}</td>
                  <td>{s.active ? 'Bật' : 'Tắt'}</td>
                  <td>
                    <button className="at-icon-btn" title="Sửa ca"
                      onClick={() => { setShiftForm({ ...s }); setShowShiftForm(true) }}>
                      <Pencil size={14} />
                    </button>
                    <button className="at-icon-btn" title="Xoá/tắt ca"
                      onClick={() => removeShift(s)}>
                      <Trash2 size={14} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!showShiftForm ? (
          <button className="at-btn at-btn-primary"
            onClick={() => { setShiftForm(EMPTY_SHIFT); setShowShiftForm(true) }}>
            <Plus size={14} /> Tạo ca mới
          </button>
        ) : (
          <>
            <h4>{shiftForm.id ? `Sửa ca ${shiftForm.code}` : 'Tạo ca mới'}</h4>
            <div className="at-wk-form at-wk-form-grid">
              {sf('code', 'Mã ca *', 'text', { placeholder: 'VD: SX1' })}
              {sf('name', 'Tên ca *', 'text', { placeholder: 'VD: Ca sản xuất sáng' })}
              <label>Khối áp dụng
                <select value={shiftForm.block}
                  onChange={e => setShiftForm(f => ({ ...f, block: e.target.value }))}>
                  {Object.entries(BLOCK_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </label>
              {sf('start_time', 'Giờ bắt đầu', 'time')}
              {sf('end_time', 'Giờ kết thúc', 'time')}
              <label className="at-wk-check">
                <input type="checkbox" checked={shiftForm.is_overnight}
                  onChange={e => setShiftForm(f => ({ ...f, is_overnight: e.target.checked }))} />
                Ca qua đêm
              </label>
              {sf('break_start', 'Nghỉ từ', 'time')}
              {sf('break_end', 'Nghỉ đến', 'time')}
              {sf('break_minutes', 'Phút nghỉ', 'number')}
              <label className="at-wk-check">
                <input type="checkbox" checked={shiftForm.deduct_break}
                  onChange={e => setShiftForm(f => ({ ...f, deduct_break: e.target.checked }))} />
                Trừ giờ nghỉ vào giờ làm
              </label>
              {sf('standard_hours', 'Giờ chuẩn 1 công', 'number', { step: '0.5' })}
              <label className="at-wk-check">
                <input type="checkbox" checked={shiftForm.active}
                  onChange={e => setShiftForm(f => ({ ...f, active: e.target.checked }))} />
                Bật ca
              </label>
            </div>
            <div className="at-actions">
              <button className="at-btn at-btn-primary" onClick={saveShift}>
                {shiftForm.id ? 'Cập nhật ca' : 'Tạo ca'}
              </button>
              <button className="at-btn"
                onClick={() => { setShiftForm(EMPTY_SHIFT); setShowShiftForm(false) }}>
                Huỷ
              </button>
            </div>
          </>
        )}
      </section>

      <section className="at-wk-section">
        <h3>Ca mặc định (phòng ban / khối / nhân viên)</h3>
        <div className="at-wk-form at-wk-form-grid">
          <label>Phạm vi
            <select value={form.scope} onChange={e => setForm(f => ({ ...f, scope: e.target.value }))}>
              <option value="department">Phòng ban</option>
              <option value="block">Khối</option>
              <option value="employee">Nhân viên</option>
            </select>
          </label>
          {form.scope === 'department' && (
            <label>Phòng ban
              <select value={form.department} onChange={e => setForm(f => ({ ...f, department: e.target.value }))}>
                <option value="">Chọn phòng ban</option>
                {departments.map(d => <option key={d.department} value={d.department}>{d.department} ({d.users})</option>)}
              </select>
            </label>
          )}
          {form.scope === 'block' && (
            <>
              <label>Khối
                <select value={form.block} onChange={e => setForm(f => ({ ...f, block: e.target.value }))}>
                  {Object.entries(BLOCK_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </label>
              <label>Phòng ban thuộc khối
                <select multiple size={4} value={form.departments}
                  onChange={e => setForm(f => ({ ...f, departments: [...e.target.selectedOptions].map(o => o.value) }))}>
                  {departments.map(d => <option key={d.department} value={d.department}>{d.department}</option>)}
                </select>
              </label>
            </>
          )}
          {form.scope === 'employee' && (
            <label>Nhân viên
              <select value={form.employee_code} onChange={e => setForm(f => ({ ...f, employee_code: e.target.value }))}>
                <option value="">Chọn nhân viên</option>
                {employees.map(e => (
                  <option key={e.employee_code} value={e.employee_code}>
                    {e.employee_code} — {e.full_name} — {e.department}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>Ca
            <select value={form.shift_code} onChange={e => setForm(f => ({ ...f, shift_code: e.target.value }))}>
              {shifts.filter(s => s.active).map(s => (
                <option key={s.id} value={s.code}>{s.code} — {s.name} ({s.start_time}–{s.end_time})</option>
              ))}
            </select>
          </label>
          <label>Hiệu lực từ
            <AttendanceDate value={form.effective_from}
              onChange={e => setForm(f => ({ ...f, effective_from: e.target.value }))} />
          </label>
          <label>Hiệu lực đến
            <AttendanceDate value={form.effective_to}
              onChange={e => setForm(f => ({ ...f, effective_to: e.target.value }))} />
          </label>
        </div>
        <button className="at-btn at-btn-primary" onClick={submitAssignment}>
          <Plus size={14} /> Lưu phân ca
        </button>
        {assignments.length > 0 && (
          <div className="at-table-wrap at-wk-wrap">
            <table className="at-table">
              <thead><tr><th>Phạm vi</th><th>Đối tượng</th><th>Ca</th><th>Hiệu lực</th><th></th></tr></thead>
              <tbody>
                {assignments.map(a => (
                  <tr key={a.id}>
                    <td>{{ department: 'Phòng ban', block: 'Khối', employee: 'Nhân viên' }[a.scope]}</td>
                    <td>{a.scope === 'employee'
                      ? `${a.employee_code} — ${a.employee_name || ''}`
                      : a.scope === 'block' ? BLOCK_LABELS[a.block] : a.department}</td>
                    <td><strong>{a.shift_code}</strong> {a.shift_name}</td>
                    <td>{a.effective_from ? fmtDay(a.effective_from) : '—'} → {a.effective_to ? fmtDay(a.effective_to) : 'không hạn'}</td>
                    <td>
                      <button className="at-icon-btn" title="Xoá phân ca"
                        onClick={async () => { await deleteAttendanceAssignment(a.id); load() }}>
                        <Trash2 size={14} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="at-wk-section">
        <h3>Lịch xoay ca theo ngày / tuần (xưởng sản xuất)</h3>
        <div className="at-wk-form at-wk-form-grid">
          <label>Phòng ban (lọc NV)
            <select value={rosterForm.department}
              onChange={e => setRosterForm(f => ({ ...f, department: e.target.value, employee_codes: [] }))}>
              <option value="">Tất cả phòng ban</option>
              {departments.map(d => <option key={d.department} value={d.department}>{d.department} ({d.users})</option>)}
            </select>
          </label>
          <label>Nhân viên (chọn nhiều)
            <select multiple size={6} value={rosterForm.employee_codes}
              onChange={e => setRosterForm(f => ({ ...f, employee_codes: [...e.target.selectedOptions].map(o => o.value) }))}>
              {deptEmployees.map(e => (
                <option key={e.employee_code} value={e.employee_code}>
                  {e.employee_code} — {e.full_name}
                </option>
              ))}
            </select>
          </label>
          <label>Ca gán
            <select value={rosterForm.shift_code}
              onChange={e => setRosterForm(f => ({ ...f, shift_code: e.target.value }))}>
              {shifts.filter(s => s.active).map(s => (
                <option key={s.id} value={s.code}>{s.code} — {s.name} ({s.start_time}–{s.end_time})</option>
              ))}
            </select>
          </label>
          <label>Từ ngày
            <AttendanceDate value={rosterForm.date_from}
              onChange={e => setRosterForm(f => ({ ...f, date_from: e.target.value }))} />
          </label>
          <label>Đến ngày
            <AttendanceDate value={rosterForm.date_to}
              onChange={e => setRosterForm(f => ({ ...f, date_to: e.target.value }))} />
          </label>
          <div>
            <div className="at-sub">Chỉ gán các thứ</div>
            <div className="at-wk-weekdays">
              {WEEKDAYS.map(([v, label]) => (
                <label key={v} className="at-wk-check">
                  <input type="checkbox" checked={rosterForm.weekdays.includes(v)}
                    onChange={e => setRosterForm(f => ({
                      ...f,
                      weekdays: e.target.checked
                        ? [...f.weekdays, v] : f.weekdays.filter(x => x !== v),
                    }))} /> {label}
                </label>
              ))}
            </div>
          </div>
        </div>
        <div className="at-actions">
          <button className="at-btn at-btn-primary" onClick={submitRoster}>
            <Plus size={14} /> Gán lịch xoay ca ({rosterForm.employee_codes.length} NV)
          </button>
          <button className="at-btn" onClick={async () => {
            if (!rosterForm.employee_codes.length) { setError('Chưa chọn nhân viên.'); return }
            await deleteAttendanceRoster({
              employee_codes: rosterForm.employee_codes,
              date_from: rosterForm.date_from, date_to: rosterForm.date_to,
            })
            setMsg('Đã xoá lịch xoay ca trong khoảng đã chọn.')
            loadRoster()
          }}>
            <Trash2 size={14} /> Xoá lịch trong khoảng
          </button>
        </div>
        <div className="at-wk-toolbar">
          <span className="at-sub">Xem lịch:</span>
          <AttendanceDate value={viewFrom} onChange={e => setViewFrom(e.target.value)} />
          <AttendanceDate value={viewTo} onChange={e => setViewTo(e.target.value)} />
          <span className="at-sub">{roster.length} lượt ca</span>
        </div>
        {roster.length > 0 && (
          <div className="at-table-wrap at-wk-wrap">
            <table className="at-table">
              <thead><tr><th>Ngày</th><th>Nhân viên</th><th>Phòng ban</th><th>Ca</th></tr></thead>
              <tbody>
                {roster.slice(0, 200).map((r, i) => (
                  <tr key={i}>
                    <td>{fmtDay(r.work_date)}</td>
                    <td>{r.employee_code} — {r.employee_name || ''}</td>
                    <td>{r.department || ''}</td>
                    <td><strong>{r.shift_code}</strong></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  )
}

// ── Cài đặt chấm công ─────────────────────────────────────────────────────

export function AttendanceSettings() {
  const [settings, setSettings] = useState(null)
  const [shifts, setShifts] = useState([])
  const [holidays, setHolidays] = useState([])
  const [shiftForm, setShiftForm] = useState(EMPTY_SHIFT)
  const [holidayForm, setHolidayForm] = useState({ holiday_date: '', name: '', ot_factor: 3 })
  const [error, setError] = useState('')
  const [msg, setMsg] = useState('')

  const load = useCallback(async () => {
    try {
      const res = await getAttendanceWorkSettings()
      setSettings(res.data.settings)
      setShifts(res.data.shifts || [])
      setHolidays(res.data.holidays || [])
      setError('')
    } catch (err) {
      setError(apiErrorMessage(err))
    }
  }, [])
  useEffect(() => { load() }, [load])
  if (!settings) return <div className="at-empty">Đang tải cài đặt chấm công...</div>

  const set = (k, v) => setSettings(s => ({ ...s, [k]: v }))
  const num = (k, label, step = '1') => (
    <label key={k}>{label}
      <input type="number" step={step} value={settings[k]}
        onChange={e => set(k, Number(e.target.value))} />
    </label>
  )
  const saveSettings = async () => {
    try {
      await updateAttendanceWorkSettings(settings)
      setMsg('Đã lưu cài đặt chấm công.')
      load()
    } catch (err) {
      setError(apiErrorMessage(err))
    }
  }
  const saveShift = async () => {
    try {
      const body = { ...shiftForm }
      delete body.id
      if (shiftForm.id) await updateAttendanceShift(shiftForm.id, body)
      else await createAttendanceShift(body)
      setMsg(`Đã lưu ca ${body.code}.`)
      setShiftForm(EMPTY_SHIFT)
      load()
    } catch (err) {
      setError(apiErrorMessage(err))
    }
  }
  const weekdayPicker = (key, label) => (
    <div>
      <div className="at-sub">{label}</div>
      <div className="at-wk-weekdays">
        {WEEKDAYS.map(([v, l]) => (
          <label key={v} className="at-wk-check">
            <input type="checkbox" checked={(settings[key] || []).includes(v)}
              onChange={e => set(key, e.target.checked
                ? [...(settings[key] || []), v]
                : (settings[key] || []).filter(x => x !== v))} /> {l}
          </label>
        ))}
      </div>
    </div>
  )
  const sf = (k, label, type = 'text', extra = {}) => (
    <label key={k}>{label}
      <input type={type} value={shiftForm[k] ?? ''} {...extra}
        onChange={e => setShiftForm(f => ({
          ...f, [k]: type === 'number' ? Number(e.target.value) : e.target.value,
        }))} />
    </label>
  )

  return (
    <div>
      {error && <div className="at-error">{error}</div>}
      {msg && <div className="at-map-msg">{msg}</div>}
      <div className="at-context">
        <div className="at-context-group">Cài đặt chấm công</div>
        <div className="at-rule">Ca làm việc, tăng ca, lịch làm việc và quy tắc ghép sự kiện cho khối Văn phòng và Xưởng sản xuất.</div>
      </div>

      <section className="at-wk-section">
        <h3>Ca làm việc</h3>
        <div className="at-table-wrap at-wk-wrap">
          <table className="at-table">
            <thead>
              <tr><th>Mã ca</th><th>Tên ca</th><th>Khối</th><th>Giờ vào–ra</th>
                <th>Nghỉ giữa ca</th><th>Giờ chuẩn</th><th>Dung sai trễ/sớm</th>
                <th>Trạng thái</th><th></th></tr>
            </thead>
            <tbody>
              {shifts.map(s => (
                <tr key={s.id}>
                  <td><strong>{s.code}</strong></td>
                  <td>{s.name}</td>
                  <td>{BLOCK_LABELS[s.block]}</td>
                  <td>{s.start_time}–{s.end_time}{s.is_overnight ? ' (qua ngày)' : ''}</td>
                  <td>{s.break_start ? `${s.break_start}–${s.break_end}` : `${s.break_minutes}p`}
                    {s.deduct_break ? ' · trừ' : ' · không trừ'}</td>
                  <td>{s.standard_hours}g</td>
                  <td>{s.late_grace_minutes}p / {s.early_grace_minutes}p</td>
                  <td>{s.active ? 'Bật' : 'Tắt'}</td>
                  <td>
                    <button className="at-icon-btn" title="Sửa ca"
                      onClick={() => setShiftForm({ ...s })}>
                      <Pencil size={14} />
                    </button>
                    <button className="at-icon-btn" title="Xoá/tắt ca"
                      onClick={async () => {
                        const res = await deleteAttendanceShift(s.id)
                        setMsg(res.data.message || `Đã xoá ca ${s.code}.`)
                        load()
                      }}>
                      <Trash2 size={14} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <h4>{shiftForm.id ? `Sửa ca ${shiftForm.code}` : 'Thêm ca mới'}</h4>
        <div className="at-wk-form at-wk-form-grid">
          {sf('code', 'Mã ca *')}
          {sf('name', 'Tên ca')}
          <label>Khối áp dụng
            <select value={shiftForm.block}
              onChange={e => setShiftForm(f => ({ ...f, block: e.target.value }))}>
              {Object.entries(BLOCK_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
          {sf('start_time', 'Giờ vào chuẩn', 'time')}
          {sf('end_time', 'Giờ ra chuẩn', 'time')}
          <label className="at-wk-check">
            <input type="checkbox" checked={shiftForm.is_overnight}
              onChange={e => setShiftForm(f => ({ ...f, is_overnight: e.target.checked }))} />
            Ca qua ngày (ca đêm)
          </label>
          {sf('break_start', 'Nghỉ từ', 'time')}
          {sf('break_end', 'Nghỉ đến', 'time')}
          {sf('break_minutes', 'Phút nghỉ', 'number')}
          <label className="at-wk-check">
            <input type="checkbox" checked={shiftForm.deduct_break}
              onChange={e => setShiftForm(f => ({ ...f, deduct_break: e.target.checked }))} />
            Trừ giờ nghỉ vào giờ làm
          </label>
          {sf('early_checkin_minutes', 'Chấm vào sớm tối đa (phút)', 'number')}
          {sf('late_checkout_minutes', 'Chấm ra muộn tối đa (phút)', 'number')}
          {sf('standard_hours', 'Giờ chuẩn 1 công', 'number', { step: '0.5' })}
          {sf('late_grace_minutes', 'Dung sai đi trễ (phút)', 'number')}
          {sf('early_grace_minutes', 'Dung sai về sớm (phút)', 'number')}
          {sf('full_day_min_hours', 'Ngưỡng đủ 1.0 công (giờ)', 'number', { step: '0.5' })}
          {sf('half_day_min_hours', 'Ngưỡng 0.5 công (giờ)', 'number', { step: '0.5' })}
          <label className="at-wk-check">
            <input type="checkbox" checked={shiftForm.active}
              onChange={e => setShiftForm(f => ({ ...f, active: e.target.checked }))} />
            Bật ca
          </label>
        </div>
        <div className="at-actions">
          <button className="at-btn at-btn-primary" onClick={saveShift}>
            {shiftForm.id ? 'Cập nhật ca' : 'Thêm ca'}
          </button>
          {shiftForm.id && (
            <button className="at-btn" onClick={() => setShiftForm(EMPTY_SHIFT)}>Huỷ sửa</button>
          )}
        </div>
      </section>

      <section className="at-wk-section">
        <h3>Tăng ca</h3>
        <div className="at-wk-form at-wk-form-grid">
          <label>Chế độ tính tăng ca
            <select value={settings.ot_mode} onChange={e => set('ot_mode', e.target.value)}>
              <option value="auto">Tự động từ chấm công</option>
              <option value="manual">Yêu cầu duyệt thủ công</option>
            </select>
          </label>
          <label className="at-wk-check">
            <input type="checkbox" checked={settings.ot_early}
              onChange={e => set('ot_early', e.target.checked)} />
            Tính tăng ca khi đi sớm trước ca
          </label>
          {num('ot_min_minutes', 'Ngưỡng tối thiểu tính tăng ca (phút)')}
          {num('ot_round_block', 'Làm tròn xuống theo block (phút)')}
          {num('ot_max_minutes_per_day', 'Giới hạn tăng ca tối đa/ngày (phút, 0 = không)')}
          {num('ot_factor_normal', 'Hệ số tăng ca ngày thường', '0.1')}
          {num('ot_factor_weekend', 'Hệ số tăng ca ngày nghỉ tuần', '0.1')}
          {num('ot_factor_holiday', 'Hệ số tăng ca lễ/Tết', '0.1')}
          {num('night_factor', 'Hệ số phụ cấp đêm cộng thêm', '0.05')}
          <label>Giờ đêm từ
            <input type="time" value={settings.night_start}
              onChange={e => set('night_start', e.target.value)} />
          </label>
          <label>Giờ đêm đến
            <input type="time" value={settings.night_end}
              onChange={e => set('night_end', e.target.value)} />
          </label>
        </div>
      </section>

      <section className="at-wk-section">
        <h3>Lịch làm việc & quy tắc ghép sự kiện</h3>
        <div className="at-wk-form at-wk-form-grid">
          {weekdayPicker('workdays_office', 'Văn phòng làm việc')}
          {weekdayPicker('half_days_office', 'Văn phòng làm nửa ngày')}
          {weekdayPicker('workdays_factory', 'Xưởng sản xuất làm việc')}
          {weekdayPicker('half_days_factory', 'Xưởng làm nửa ngày')}
          <label>Nguyên tắc ghép sự kiện
            <select value={settings.pairing} onChange={e => set('pairing', e.target.value)}>
              <option value="first_last">Lần vào đầu / lần ra cuối</option>
            </select>
          </label>
          <label className="at-wk-check">
            <input type="checkbox" checked={settings.require_valid_location}
              onChange={e => set('require_valid_location', e.target.checked)} />
            Bắt buộc vị trí thuộc Địa điểm chuẩn mới tính công
          </label>
        </div>
        <p className="at-sub">Hệ thống cảnh báo khi thiếu lượt chấm vào hoặc ra.</p>
        <button className="at-btn at-btn-primary" onClick={saveSettings}>
          Lưu cài đặt OT & lịch làm việc
        </button>
      </section>

      <section className="at-wk-section">
        <h3>Ngày nghỉ lễ công ty</h3>
        <div className="at-wk-form at-wk-form-grid">
          <label>Ngày lễ
            <AttendanceDate value={holidayForm.holiday_date}
              onChange={e => setHolidayForm(f => ({ ...f, holiday_date: e.target.value }))} />
          </label>
          <label>Tên ngày lễ
            <input value={holidayForm.name} placeholder="VD: Tết Dương lịch"
              onChange={e => setHolidayForm(f => ({ ...f, name: e.target.value }))} />
          </label>
          <label>Hệ số OT lễ
            <input type="number" step="0.1" value={holidayForm.ot_factor}
              onChange={e => setHolidayForm(f => ({ ...f, ot_factor: Number(e.target.value) }))} />
          </label>
        </div>
        <button className="at-btn at-btn-primary" onClick={async () => {
          try {
            await createAttendanceHoliday(holidayForm)
            setMsg('Đã lưu ngày lễ.')
            setHolidayForm({ holiday_date: '', name: '', ot_factor: 3 })
            load()
          } catch (err) { setError(apiErrorMessage(err)) }
        }}>
          <Plus size={14} /> Thêm ngày lễ
        </button>
        {holidays.length > 0 && (
          <div className="at-table-wrap at-wk-wrap">
            <table className="at-table">
              <thead><tr><th>Ngày</th><th>Tên ngày lễ</th><th>Hệ số OT</th><th></th></tr></thead>
              <tbody>
                {holidays.map(h => (
                  <tr key={h.id}>
                    <td>{fmtDay(h.holiday_date)}</td>
                    <td>{h.name}</td>
                    <td>×{h.ot_factor}</td>
                    <td>
                      <button className="at-icon-btn" title="Xoá ngày lễ"
                        onClick={async () => { await deleteAttendanceHoliday(h.id); load() }}>
                        <Trash2 size={14} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  )
}
