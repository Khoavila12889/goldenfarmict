import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as XLSX from 'xlsx'
import { useSearchParams } from 'react-router-dom'
import {
  Users, UserPlus, Upload, Download, Building2, Search, X, LayoutGrid,
  Table2, BarChart3, Network, CalendarClock, Cake, AlertTriangle,
  CheckCircle2, Phone, Mail, Laptop, Pencil, KeyRound, Trash2, CopyCheck,
  Briefcase, ShieldCheck, Clock,
} from 'lucide-react'
import '../styles/shared.css'
import './Employees.css'
import { formatDate } from '../utils/date'
import {
  adminResetPassword, apiErrorMessage, createDepartment, createEmployee,
  deduplicateEmployees, deleteDepartment, deleteEmployee, getDepartments,
  getEmployees, getHrmDashboard, getHrmOrgChart, importEmployees,
  updateDepartment, updateEmployee,
} from '../services/api'
import EmployeesHrmDrawer from './EmployeesHrmDrawer'

const STATUS_OPTIONS = [
  { value: 'active', label: 'Đang làm việc', color: '#166534', bg: '#dcfce7' },
  { value: 'maternity', label: 'Thai sản', color: '#92400e', bg: '#fef3c7' },
  { value: 'suspended', label: 'Tạm nghỉ', color: '#475569', bg: '#f1f5f9' },
  { value: 'resigned', label: 'Đã nghỉ việc', color: '#991b1b', bg: '#fee2e2' },
]

const POSITION_OPTIONS = [
  { value: 'Nhân viên', label: 'Nhân viên' },
  { value: 'Trưởng phòng', label: 'Trưởng phòng' },
  { value: 'Phó phòng', label: 'Phó phòng' },
  { value: 'Cấp quản lý', label: 'Cấp quản lý' },
  { value: 'Giám đốc', label: 'Giám đốc' },
]

function getStatusInfo(status) {
  return STATUS_OPTIONS.find(s => s.value === status) || STATUS_OPTIONS[0]
}

function mapStatusValue(raw) {
  const text = (raw || '').trim().toLowerCase()
  if (!text) return 'active'
  const byValue = STATUS_OPTIONS.find(s => s.value.toLowerCase() === text)
  if (byValue) return byValue.value
  const byLabel = STATUS_OPTIONS.find(s => s.label.toLowerCase() === text)
  if (byLabel) return byLabel.value
  if (text.includes('nghỉ việc') || text.includes('nghỉ việ')) return 'resigned'
  if (text.includes('thai sản') || text.includes('thai san')) return 'maternity'
  if (text.includes('tạm nghỉ') || text.includes('tam nghi') || text.includes('đình chỉ') || text.includes('suspended')) return 'suspended'
  return 'active'
}

function emptyForm() {
  return {
    employee_code: '', full_name: '', department: '', position: 'Nhân viên',
    handover_date: '', start_date: '', phone: '', email: '', notes: '', status: 'active',
  }
}

function toISOInput(val) {
  if (!val) return ''
  const parts = String(val).split('/')
  if (parts.length === 3 && parts[2].length === 4) {
    return `${parts[2]}-${parts[1].padStart(2, '0')}-${parts[0].padStart(2, '0')}`
  }
  return String(val)
}

function initials(name) {
  const parts = String(name || '?').trim().split(/\s+/).filter(Boolean)
  if (parts.length >= 2) return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase()
  return (parts[0] || '?').slice(0, 2).toUpperCase()
}

export default function Employees() {
  const userRole = sessionStorage.getItem('user_role') || ''
  const userCode = sessionStorage.getItem('user_code') || ''
  const authToken = sessionStorage.getItem('token') || ''
  const isAdmin = userRole === 'admin' || userRole === 'head'
  const _perms = (() => {
    try { return JSON.parse(sessionStorage.getItem('user_permissions') || '{}') } catch { return {} }
  })()
  const canEditEmployees = isAdmin || !!(_perms['employees'] || {}).can_edit
  const canImportEmployees = isAdmin || !!(_perms['employees.import'] || {}).can_edit
  const canDeleteEmployees = isAdmin || !!(_perms['employees.delete'] || {}).can_edit
  const canResetPw = isAdmin || (() => {
    const p = _perms['password-reset'] || {}
    return !!(p.can_edit || p.can_view)
  })()

  const [workspaceTab, setWorkspaceTab] = useState('directory') // directory | analytics | org | compliance
  const [viewMode, setViewMode] = useState(() => localStorage.getItem('hrm-view-mode') || 'table')

  const [emps, setEmps] = useState([])
  const [depts, setDepts] = useState([])
  const [hrmDash, setHrmDash] = useState(null)
  const [orgData, setOrgData] = useState(null)

  const [searchParams] = useSearchParams()
  const [search, setSearch] = useState(() => searchParams.get('search') || '')
  const [deptFilter, setDeptFilter] = useState('Tất cả')
  const [statusFilter, setStatusFilter] = useState('Tất cả')
  const [loading, setLoading] = useState(true)
  const [alert, setAlert] = useState(null)

  const [selectedEmp, setSelectedEmp] = useState(null)

  // Add/Edit basic employee modal
  const [formOpen, setFormOpen] = useState(false)
  const [editId, setEditId] = useState(null)
  const [formData, setFormData] = useState(emptyForm())

  // Reset password modal
  const [resetPwTarget, setResetPwTarget] = useState(null)
  const [resetPwNewPass, setResetPwNewPass] = useState('')
  const [resetPwMsg, setResetPwMsg] = useState('')
  const [resetPwLoading, setResetPwLoading] = useState(false)

  // Department management modal
  const [deptOpen, setDeptOpen] = useState(false)
  const [deptEditId, setDeptEditId] = useState(null)
  const [deptForm, setDeptForm] = useState({ name: '', head_id: '', deputy_id: '', description: '' })

  const fileInputRef = useRef(null)

  const showAlert = useCallback((text, tone = 'ok') => {
    setAlert({ text, tone })
    setTimeout(() => setAlert(null), 4000)
  }, [])

  const loadAll = useCallback(async () => {
    setLoading(true)
    try {
      const [eRes, dRes, hRes] = await Promise.all([
        getEmployees('', '', ''),
        getDepartments(),
        getHrmDashboard().catch(() => ({ data: null })),
      ])
      setEmps(eRes.data?.data || [])
      setDepts(dRes.data?.data || [])
      if (hRes?.data) setHrmDash(hRes.data)
    } catch (err) {
      showAlert(apiErrorMessage(err), 'error')
    } finally {
      setLoading(false)
    }
  }, [showAlert])

  const loadOrg = useCallback(async () => {
    try {
      const res = await getHrmOrgChart()
      setOrgData(res.data)
    } catch { /* noop */ }
  }, [])

  useEffect(() => { void loadAll() }, [loadAll])
  useEffect(() => { if (workspaceTab === 'org') void loadOrg() }, [workspaceTab, loadOrg])

  const filteredEmps = useMemo(() => {
    const q = search.trim().toLowerCase()
    return emps.filter(emp => {
      if (deptFilter !== 'Tất cả' && (emp.department || '') !== deptFilter) return false
      if (statusFilter !== 'Tất cả' && (emp.status || 'active') !== statusFilter) return false
      if (!q) return true
      return (
        String(emp.full_name || '').toLowerCase().includes(q) ||
        String(emp.employee_code || '').toLowerCase().includes(q) ||
        String(emp.department || '').toLowerCase().includes(q) ||
        String(emp.position || '').toLowerCase().includes(q) ||
        String(emp.phone || '').toLowerCase().includes(q)
      )
    })
  }, [emps, search, deptFilter, statusFilter])

  const statusCounts = useMemo(() => {
    const c = { 'Tất cả': emps.length, active: 0, maternity: 0, suspended: 0, resigned: 0 }
    emps.forEach(e => {
      const st = e.status || 'active'
      c[st] = (c[st] || 0) + 1
    })
    return c
  }, [emps])

  const deptNames = useMemo(() => {
    const set = new Set(depts.map(d => d.name).filter(Boolean))
    emps.forEach(e => { if (e.department) set.add(e.department) })
    return [...set].sort((a, b) => a.localeCompare(b, 'vi'))
  }, [depts, emps])

  function openAdd() {
    setEditId(null); setFormData(emptyForm()); setFormOpen(true)
  }

  function openEdit(emp) {
    setEditId(emp.id)
    setFormData({
      employee_code: emp.employee_code || '',
      full_name: emp.full_name || '',
      department: emp.department || '',
      position: emp.position || 'Nhân viên',
      handover_date: toISOInput(emp.handover_date),
      start_date: toISOInput(emp.start_date),
      phone: emp.phone || '',
      email: emp.email || '',
      notes: emp.notes || '',
      status: emp.status || 'active',
    })
    setFormOpen(true)
  }

  async function handleFormSubmit(e) {
    e.preventDefault()
    if (!formData.full_name.trim()) { showAlert('Họ tên không được để trống', 'error'); return }
    if (!formData.employee_code.trim()) { showAlert('Mã NV không được để trống', 'error'); return }
    try {
      if (editId) {
        await updateEmployee(editId, formData, userCode, authToken, userRole)
        showAlert('Đã cập nhật thông tin nhân sự')
      } else {
        await createEmployee({ ...formData, department: formData.department.toUpperCase() }, userCode, authToken, userRole)
        showAlert('Đã thêm nhân sự mới thành công')
      }
      setFormOpen(false)
      await loadAll()
    } catch (err) {
      showAlert(apiErrorMessage(err), 'error')
    }
  }

  async function handleDelete(id) {
    const emp = emps.find(e => e.id === id)
    if (!window.confirm(`Xóa nhân viên ${emp?.full_name}? Toàn bộ thiết bị và license cũng sẽ được thu hồi.`)) return
    try {
      await deleteEmployee(id, userCode, authToken, userRole)
      showAlert('Đã xóa nhân viên thành công')
      if (selectedEmp?.id === id) setSelectedEmp(null)
      await loadAll()
    } catch (err) {
      showAlert(apiErrorMessage(err), 'error')
    }
  }

  async function handleDeduplicate() {
    if (!window.confirm('Kiểm tra và gộp các bản ghi nhân viên trùng mã NV?')) return
    try {
      const r = await deduplicateEmployees(userCode, authToken, userRole)
      showAlert(r.data?.message || 'Đã kiểm tra dữ liệu trùng')
      await loadAll()
    } catch (err) {
      showAlert(apiErrorMessage(err), 'error')
    }
  }

  function openResetPw(emp) {
    setResetPwTarget(emp); setResetPwNewPass(''); setResetPwMsg(''); setResetPwLoading(false)
  }

  async function handleAdminResetPw(e) {
    e.preventDefault()
    if (!resetPwTarget) return
    const pw = resetPwNewPass.trim() || resetPwTarget.employee_code
    if (pw.length < 4) { setResetPwMsg('Mật khẩu phải có ít nhất 4 ký tự'); return }
    setResetPwLoading(true); setResetPwMsg('')
    try {
      await adminResetPassword(userCode, authToken, resetPwTarget.employee_code, pw)
      showAlert(`Đã đặt lại mật khẩu cho ${resetPwTarget.full_name}`)
      setResetPwTarget(null)
    } catch (err) {
      setResetPwMsg(apiErrorMessage(err))
    } finally {
      setResetPwLoading(false)
    }
  }

  async function handleDeptSubmit(e) {
    e.preventDefault()
    if (!deptForm.name.trim()) return
    try {
      const payload = {
        name: deptForm.name.trim(),
        head_id: deptForm.head_id ? Number(deptForm.head_id) : null,
        deputy_id: deptForm.deputy_id ? Number(deptForm.deputy_id) : null,
        description: deptForm.description.trim(),
      }
      if (deptEditId) {
        await updateDepartment(deptEditId, payload)
        showAlert('Đã cập nhật phòng ban')
      } else {
        await createDepartment(payload)
        showAlert('Đã thêm phòng ban mới')
      }
      setDeptEditId(null)
      setDeptForm({ name: '', head_id: '', deputy_id: '', description: '' })
      await loadAll()
      if (workspaceTab === 'org') await loadOrg()
    } catch (err) {
      showAlert(apiErrorMessage(err), 'error')
    }
  }

  async function handleDeptDelete(d) {
    if (!window.confirm(`Xóa phòng ban "${d.name}"?`)) return
    try {
      await deleteDepartment(d.id)
      showAlert('Đã xóa phòng ban')
      await loadAll()
      if (workspaceTab === 'org') await loadOrg()
    } catch (err) {
      showAlert(apiErrorMessage(err), 'error')
    }
  }

  function handleExportXLSX() {
    const sortedEmps = [...filteredEmps].sort((a, b) =>
      (a.employee_code || '').localeCompare(b.employee_code || '', undefined, { numeric: true, sensitivity: 'base' })
    )
    const data = sortedEmps.map(emp => ({
      'Mã NV': emp.employee_code,
      'Họ và tên': emp.full_name,
      'Bộ phận': emp.department,
      'Chức vụ': emp.position,
      'Trạng thái': getStatusInfo(emp.status).label,
      'Số điện thoại': emp.phone,
      'Email': emp.email,
      'Ngày bàn giao': emp.handover_date ? formatDate(emp.handover_date) : '',
      'Ngày vào làm': emp.start_date ? formatDate(emp.start_date) : '',
      'Ghi chú': emp.notes || '',
    }))
    const worksheet = XLSX.utils.json_to_sheet(data)
    const workbook = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(workbook, worksheet, 'DanhSachNhanVien')
    XLSX.writeFile(workbook, `nhan-su-goldenfarm-${new Date().toISOString().slice(0, 10)}.xlsx`)
  }

  async function handleImportXLSX(e) {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = async evt => {
      try {
        const wb = XLSX.read(evt.target.result, { type: 'binary' })
        const ws = wb.Sheets[wb.SheetNames[0]]
        const data = XLSX.utils.sheet_to_json(ws, { header: 1 })
        if (data.length < 2) { showAlert('File Excel không có dữ liệu', 'error'); return }

        const nor = v => (v ? String(v) : '').trim()
        const headerRow = (data[0] || []).map(h => nor(h).toLowerCase())
        const colOf = (...names) => headerRow.findIndex(h => names.includes(h))
        let colMap = {
          code: colOf('mã nv', 'ma nv', 'mã nhân viên', 'employee_code', 'emp_code', 'employee code'),
          name: colOf('họ và tên', 'ho va ten', 'họ tên', 'tên', 'full_name', 'full name', 'name'),
          dept: colOf('bộ phận', 'bo phan', 'phòng ban', 'phong ban', 'department', 'dept'),
          position: colOf('chức vụ', 'chuc vu', 'position', 'pos'),
          status: colOf('trạng thái', 'trang thai', 'status'),
          phone: colOf('số điện thoại', 'so dien thoai', 'điện thoại', 'dien thoai', 'phone', 'sđt'),
          email: colOf('email', 'e-mail', 'mail'),
          handover: colOf('ngày bàn giao', 'ngay ban giao', 'handover_date', 'handover date'),
          startDate: colOf('ngày vào làm', 'ngay vao lam', 'ngay bat dau lam', 'start_date', 'start date', 'join date'),
          notes: colOf('ghi chú', 'ghi chu', 'notes', 'note'),
        }
        if (colMap.code < 0 || colMap.name < 0) {
          colMap = { code: 0, name: 1, dept: 2, position: 3, status: 4, phone: 5, email: 6, handover: 7, startDate: 8, notes: 9 }
        }
        const employees = []
        for (let i = 1; i < data.length; i++) {
          const row = data[i]
          if (!row || row.length === 0) continue
          const get = idx => (idx >= 0 ? row[idx] : '')
          const code = nor(get(colMap.code)).replace(/\.0$/, '')
          if (!code) continue
          employees.push({
            employee_code: code,
            full_name: nor(get(colMap.name)),
            department: nor(get(colMap.dept)),
            position: nor(get(colMap.position)) || 'Nhân viên',
            status: mapStatusValue(get(colMap.status)),
            phone: nor(get(colMap.phone)),
            email: nor(get(colMap.email)),
            handover_date: nor(get(colMap.handover)),
            start_date: nor(get(colMap.startDate)),
            notes: nor(get(colMap.notes)),
          })
        }
        if (!employees.length) { showAlert('Không đọc được dòng nhân viên hợp lệ nào', 'error'); return }
        const res = await importEmployees({ employees }, userCode, authToken, userRole)
        const s = res.data || {}
        showAlert(`Đã import: thêm mới ${s.created || 0}, cập nhật ${s.updated || 0} (tạo ${s.users_created || 0} tài khoản)`)
        await loadAll()
      } catch (err) {
        showAlert(apiErrorMessage(err), 'error')
      } finally {
        e.target.value = ''
      }
    }
    reader.readAsBinaryString(file)
  }

  const openByCode = code => {
    const found = emps.find(e => e.employee_code === code)
    if (found) setSelectedEmp(found)
  }

  const k = hrmDash?.kpis || {}
  const alertTotal = (k.expiring_contracts_count || 0) + (k.expiring_probation_count || 0)
  const maxDeptCount = Math.max(1, ...(hrmDash?.by_department || []).map(x => x.count))
  const maxContractCount = Math.max(1, ...(hrmDash?.by_contract || []).map(x => x.count))
  const maxTenureCount = Math.max(1, ...(hrmDash?.tenure || []).map(x => x.count))

  return (
    <main className="hrm-page">
      {/* Command Header */}
      <header className="hrm-hero">
        <div className="hrm-hero-left">
          <span className="hrm-hero-icon"><Users size={22} aria-hidden="true" /></span>
          <div>
            <span className="hrm-eyebrow">GOLDENFARM ENTERPRISE HRM</span>
            <h1>Quản trị Nhân sự &amp; Hồ sơ 360°</h1>
          </div>
        </div>
        <div className="hrm-hero-actions">
          {canEditEmployees && (
            <button type="button" className="hrm-btn ghost" onClick={() => setDeptOpen(true)}>
              <Building2 size={15} aria-hidden="true" /> Phòng ban
            </button>
          )}
          {canImportEmployees && (
            <>
              <input ref={fileInputRef} type="file" accept=".xlsx,.xls,.csv" hidden onChange={handleImportXLSX} />
              <button type="button" className="hrm-btn ghost" onClick={() => fileInputRef.current?.click()}>
                <Upload size={15} aria-hidden="true" /> Nhập Excel
              </button>
            </>
          )}
          <button type="button" className="hrm-btn ghost" onClick={handleExportXLSX}>
            <Download size={15} aria-hidden="true" /> Xuất Excel
          </button>
          {canEditEmployees && (
            <button type="button" className="hrm-btn" onClick={openAdd}>
              <UserPlus size={15} aria-hidden="true" /> Thêm nhân sự
            </button>
          )}
        </div>
      </header>

      {/* 4 Workspace Tabs */}
      <nav className="hrm-tabs" role="tablist" aria-label="Phân hệ Quản trị Nhân sự">
        <button type="button" role="tab" aria-selected={workspaceTab === 'directory'} className={workspaceTab === 'directory' ? 'active' : ''} onClick={() => setWorkspaceTab('directory')}>
          <Users size={15} aria-hidden="true" /> <span>Danh bạ nhân sự</span>
        </button>
        <button type="button" role="tab" aria-selected={workspaceTab === 'analytics'} className={workspaceTab === 'analytics' ? 'active' : ''} onClick={() => setWorkspaceTab('analytics')}>
          <BarChart3 size={15} aria-hidden="true" /> <span>Tổng quan HRM</span>
        </button>
        <button type="button" role="tab" aria-selected={workspaceTab === 'org'} className={workspaceTab === 'org' ? 'active' : ''} onClick={() => setWorkspaceTab('org')}>
          <Network size={15} aria-hidden="true" /> <span>Sơ đồ tổ chức</span>
        </button>
        <button type="button" role="tab" aria-selected={workspaceTab === 'compliance'} className={workspaceTab === 'compliance' ? 'active' : ''} onClick={() => setWorkspaceTab('compliance')}>
          <CalendarClock size={15} aria-hidden="true" /> <span>Hợp đồng &amp; Sinh nhật</span>
          {alertTotal > 0 && <span className="hrm-tab-badge">{alertTotal}</span>}
        </button>
      </nav>

      {alert && (
        <div className={`hrm-alert ${alert.tone}`} role="status">
          {alert.tone === 'ok' ? <CheckCircle2 size={16} aria-hidden="true" /> : <AlertTriangle size={16} aria-hidden="true" />}
          <span>{alert.text}</span>
        </div>
      )}

      {/* 5 KPI Summary Strip */}
      <section className="hrm-kpi-grid" aria-label="Chỉ số nhân sự chính">
        <article className="hrm-kpi accent">
          <span>Đang làm việc</span>
          <strong>{k.active ?? statusCounts.active}</strong>
          <small>Tổng {k.total ?? emps.length} hồ sơ · Giữ chân {k.retention_pct ?? 100}%</small>
        </article>
        <article className="hrm-kpi">
          <span>Phòng ban</span>
          <strong>{deptNames.length}</strong>
          <small>Thai sản: {statusCounts.maternity} · Tạm nghỉ: {statusCounts.suspended}</small>
        </article>
        <article className="hrm-kpi">
          <span>HĐ / Thử việc sắp hạn</span>
          <strong style={{ color: alertTotal > 0 ? '#d97706' : '#0a5b35' }}>{alertTotal}</strong>
          <small>{k.expiring_contracts_count || 0} HĐLĐ · {k.expiring_probation_count || 0} thử việc</small>
        </article>
        <article className="hrm-kpi">
          <span>Sinh nhật tháng này</span>
          <strong>{k.birthdays_this_month || 0}</strong>
          <small>Tự động lọc theo ngày sinh</small>
        </article>
        <article className="hrm-kpi">
          <span>Hồ sơ thiếu pháp lý</span>
          <strong style={{ color: (k.incomplete_profiles || 0) > 0 ? '#b91c1c' : '#0a5b35' }}>{k.incomplete_profiles || 0}</strong>
          <small>Thiếu CCCD / BHXH / MST (&lt;60%)</small>
        </article>
      </section>

      {/* TAB 1: DANH BẠ NHÂN SỰ */}
      {workspaceTab === 'directory' && (
        <section className="hrm-panel">
          <div className="hrm-toolbar">
            <div className="hrm-search">
              <Search size={16} aria-hidden="true" />
              <input
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder="Tìm theo họ tên, mã NV, phòng ban, chức vụ, SĐT..."
                aria-label="Tìm nhân sự"
              />
              {search && (
                <button type="button" className="hrm-btn xs" onClick={() => setSearch('')} aria-label="Xóa từ khóa">
                  <X size={14} />
                </button>
              )}
            </div>
            <div className="hrm-filter-group">
              <select value={deptFilter} onChange={e => setDeptFilter(e.target.value)} aria-label="Lọc phòng ban">
                <option value="Tất cả">Tất cả phòng ban</option>
                {deptNames.map(d => <option key={d} value={d}>{d}</option>)}
              </select>
              {canEditEmployees && (
                <button type="button" className="hrm-btn sm" onClick={handleDeduplicate} title="Kiểm tra và gộp bản ghi trùng mã NV">
                  <CopyCheck size={14} aria-hidden="true" /> Gộp trùng
                </button>
              )}
              <div className="hrm-view-toggle" aria-label="Kiểu hiển thị">
                <button type="button" className={viewMode === 'table' ? 'active' : ''} onClick={() => { setViewMode('table'); localStorage.setItem('hrm-view-mode', 'table') }} title="Dạng bảng">
                  <Table2 size={16} />
                </button>
                <button type="button" className={viewMode === 'cards' ? 'active' : ''} onClick={() => { setViewMode('cards'); localStorage.setItem('hrm-view-mode', 'cards') }} title="Dạng thẻ">
                  <LayoutGrid size={16} />
                </button>
              </div>
            </div>
          </div>

          <div className="hrm-status-chips" role="tablist" aria-label="Lọc trạng thái làm việc">
            {[{ value: 'Tất cả', label: 'Tất cả' }, ...STATUS_OPTIONS].map(st => (
              <button
                key={st.value}
                type="button"
                role="tab"
                aria-selected={statusFilter === st.value}
                className={`hrm-chip${statusFilter === st.value ? ' active' : ''}`}
                onClick={() => setStatusFilter(st.value)}
              >
                <span>{st.label}</span>
                <b>{statusCounts[st.value] || 0}</b>
              </button>
            ))}
          </div>

          {loading ? (
            <div className="hrm-empty">Đang tải danh sách nhân sự…</div>
          ) : filteredEmps.length === 0 ? (
            <div className="hrm-empty"><Users size={36} aria-hidden="true" /> Không có nhân sự phù hợp bộ lọc</div>
          ) : viewMode === 'table' ? (
            <div className="hrm-table-wrap">
              <table className="hrm-table">
                <thead>
                  <tr>
                    <th>Nhân sự</th>
                    <th>Phòng ban</th>
                    <th>Chức vụ</th>
                    <th>Liên hệ</th>
                    <th>Ngày vào làm</th>
                    <th>Thiết bị</th>
                    <th>Trạng thái</th>
                    <th>Thao tác</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredEmps.map(emp => {
                    const st = getStatusInfo(emp.status)
                    return (
                      <tr key={emp.id} onClick={() => setSelectedEmp(emp)}>
                        <td>
                          <div className="hrm-emp-cell">
                            <span className="hrm-avatar">{initials(emp.full_name)}</span>
                            <div>
                              <strong>{emp.full_name}</strong>
                              <small>{emp.employee_code}</small>
                            </div>
                          </div>
                        </td>
                        <td><span className="hrm-dept-tag">{emp.department || '—'}</span></td>
                        <td>{emp.position || 'Nhân viên'}</td>
                        <td>
                          <div>{emp.phone || '—'}</div>
                          {emp.email && <small className="hrm-muted">{emp.email}</small>}
                        </td>
                        <td>{emp.start_date ? formatDate(emp.start_date) : '—'}</td>
                        <td><strong>{emp.eq_count || 0}</strong></td>
                        <td>
                          <span className="hrm-status-pill" style={{ background: st.bg, color: st.color }}>{st.label}</span>
                        </td>
                        <td onClick={e => e.stopPropagation()}>
                          <div className="hrm-row-actions">
                            {canEditEmployees && (
                              <button type="button" className="hrm-btn xs" onClick={() => openEdit(emp)} title="Sửa nhanh">
                                <Pencil size={12} />
                              </button>
                            )}
                            {canResetPw && (
                              <button type="button" className="hrm-btn xs" onClick={() => openResetPw(emp)} title="Đặt lại mật khẩu">
                                <KeyRound size={12} />
                              </button>
                            )}
                            {canDeleteEmployees && (
                              <button type="button" className="hrm-btn xs danger" onClick={() => handleDelete(emp.id)} title="Xóa nhân viên">
                                <Trash2 size={12} />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="hrm-cards-grid">
              {filteredEmps.map(emp => {
                const st = getStatusInfo(emp.status)
                return (
                  <article key={emp.id} className="hrm-emp-card" onClick={() => setSelectedEmp(emp)}>
                    <div className="hrm-card-top">
                      <div className="hrm-emp-cell">
                        <span className="hrm-avatar">{initials(emp.full_name)}</span>
                        <div>
                          <strong>{emp.full_name}</strong>
                          <small>{emp.employee_code}</small>
                        </div>
                      </div>
                      <span className="hrm-status-pill" style={{ background: st.bg, color: st.color }}>{st.label}</span>
                    </div>
                    <div className="hrm-card-meta">
                      <span><Building2 size={13} aria-hidden="true" /> {emp.department || '—'} · {emp.position || 'Nhân viên'}</span>
                      {emp.phone && <span><Phone size={13} aria-hidden="true" /> {emp.phone}</span>}
                      {emp.email && <span><Mail size={13} aria-hidden="true" /> {emp.email}</span>}
                      <span><Laptop size={13} aria-hidden="true" /> {emp.eq_count || 0} thiết bị · Vào làm: {emp.start_date ? formatDate(emp.start_date) : '—'}</span>
                    </div>
                  </article>
                )
              })}
            </div>
          )}
        </section>
      )}

      {/* TAB 2: TỔNG QUAN HRM (ANALYTICS) */}
      {workspaceTab === 'analytics' && (
        <div className="hrm-charts-grid">
          <section className="hrm-card">
            <header className="hrm-card-head">
              <h3><Building2 size={16} aria-hidden="true" /> Phân bố nhân sự theo Phòng ban</h3>
              <small>{k.active_total || 0} nhân sự hoạt động</small>
            </header>
            <div className="hrm-bar-list">
              {(hrmDash?.by_department || []).map(row => (
                <div key={row.department} className="hrm-bar-row">
                  <div className="hrm-bar-head">
                    <span>{row.department}</span>
                    <strong>{row.count} người</strong>
                  </div>
                  <div className="hrm-prog-bar">
                    <div className="hrm-prog-fill" style={{ width: `${Math.max(4, Math.round((row.count / maxDeptCount) * 100))}%` }} />
                  </div>
                </div>
              ))}
            </div>
          </section>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
            <section className="hrm-card">
              <header className="hrm-card-head">
                <h3><Briefcase size={16} aria-hidden="true" /> Cơ cấu Loại Hợp đồng lao động</h3>
                <small>Chuẩn Luật Lao động VN</small>
              </header>
              <div className="hrm-bar-list">
                {(hrmDash?.by_contract || []).map(row => (
                  <div key={row.key} className="hrm-bar-row">
                    <div className="hrm-bar-head">
                      <span>{row.label}</span>
                      <strong>{row.count}</strong>
                    </div>
                    <div className="hrm-prog-bar">
                      <div className="hrm-prog-fill alt" style={{ width: `${Math.max(4, Math.round((row.count / maxContractCount) * 100))}%` }} />
                    </div>
                  </div>
                ))}
              </div>
            </section>

            <section className="hrm-card">
              <header className="hrm-card-head">
                <h3><Clock size={16} aria-hidden="true" /> Phân bố Thâm niên làm việc</h3>
                <small>Dựa trên ngày vào làm</small>
              </header>
              <div className="hrm-bar-list">
                {(hrmDash?.tenure || []).map(row => (
                  <div key={row.key} className="hrm-bar-row">
                    <div className="hrm-bar-head">
                      <span>{row.label}</span>
                      <strong>{row.count}</strong>
                    </div>
                    <div className="hrm-prog-bar">
                      <div className="hrm-prog-fill warn" style={{ width: `${Math.max(4, Math.round((row.count / maxTenureCount) * 100))}%` }} />
                    </div>
                  </div>
                ))}
              </div>
            </section>
          </div>
        </div>
      )}

      {/* TAB 3: SƠ ĐỒ TỔ CHỨC (ORG CHART) */}
      {workspaceTab === 'org' && (
        <section className="hrm-panel">
          <div className="hrm-card-head">
            <h3><Network size={16} aria-hidden="true" /> Sơ đồ Tổ chức GoldenFarm ({orgData?.total_active ?? statusCounts.active} nhân sự đang làm)</h3>
            {canEditEmployees && (
              <button type="button" className="hrm-btn sm primary" onClick={() => setDeptOpen(true)}>
                <Building2 size={14} aria-hidden="true" /> Quản lý phòng ban
              </button>
            )}
          </div>
          <div className="hrm-org-grid">
            {(orgData?.departments || []).map(dept => (
              <article key={dept.name} className="hrm-org-card">
                <div className="hrm-org-head">
                  <h3>{dept.name}</h3>
                  <span className="hrm-org-cnt">{dept.member_count}</span>
                </div>
                <div className="hrm-org-leaders">
                  <span><strong>Trưởng phòng:</strong> {dept.head_name || 'Chưa gán'}</span>
                  {dept.deputy_name && <span><strong>Phó phòng:</strong> {dept.deputy_name}</span>}
                </div>
                <div className="hrm-org-members">
                  {(dept.members || []).slice(0, 12).map(m => (
                    <button key={m.id} type="button" className="hrm-member-chip" onClick={() => openByCode(m.employee_code)}>
                      {m.full_name}
                    </button>
                  ))}
                  {(dept.members || []).length > 12 && (
                    <span className="hrm-muted">+{dept.members.length - 12} người nữa</span>
                  )}
                </div>
              </article>
            ))}
          </div>
        </section>
      )}

      {/* TAB 4: HỢP ĐỒNG & SINH NHẬT */}
      {workspaceTab === 'compliance' && (
        <div className="hrm-charts-grid">
          <section className="hrm-card">
            <header className="hrm-card-head">
              <h3><ShieldCheck size={16} aria-hidden="true" /> Hợp đồng lao động sắp hết hạn (≤30 ngày)</h3>
              <small>{(hrmDash?.expiring_contracts || []).length} hồ sơ</small>
            </header>
            {(hrmDash?.expiring_contracts || []).length === 0 ? (
              <div className="hrm-empty compact">Không có hợp đồng nào sắp hết hạn trong 30 ngày tới.</div>
            ) : (
              <div className="hrm-event-list">
                {(hrmDash?.expiring_contracts || []).map(c => (
                  <button key={c.employee_code} type="button" className="hrm-event-row" onClick={() => openByCode(c.employee_code)}>
                    <div>
                      <strong>{c.full_name} ({c.employee_code})</strong>
                      <small>{c.department} · {c.contract_type} · Hết hạn {formatDate(c.contract_end_date)}</small>
                    </div>
                    <span className={`hrm-days-badge${c.days_left <= 7 ? ' danger' : ''}`}>
                      {c.days_left < 0 ? `Quá hạn ${Math.abs(c.days_left)}d` : `Còn ${c.days_left}d`}
                    </span>
                  </button>
                ))}
              </div>
            )}

            <header className="hrm-card-head" style={{ marginTop: '8px' }}>
              <h3><AlertTriangle size={16} aria-hidden="true" /> Thử việc sắp kết thúc (≤14 ngày)</h3>
              <small>{(hrmDash?.expiring_probation || []).length} hồ sơ</small>
            </header>
            {(hrmDash?.expiring_probation || []).length === 0 ? (
              <div className="hrm-empty compact">Không có nhân sự thử việc nào sắp hết hạn trong 14 ngày tới.</div>
            ) : (
              <div className="hrm-event-list">
                {(hrmDash?.expiring_probation || []).map(p => (
                  <button key={p.employee_code} type="button" className="hrm-event-row" onClick={() => openByCode(p.employee_code)}>
                    <div>
                      <strong>{p.full_name} ({p.employee_code})</strong>
                      <small>{p.department} · Hết thử việc {formatDate(p.probation_end_date)}</small>
                    </div>
                    <span className={`hrm-days-badge${p.days_left <= 3 ? ' danger' : ''}`}>
                      {p.days_left < 0 ? `Quá hạn ${Math.abs(p.days_left)}d` : `Còn ${p.days_left}d`}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </section>

          <section className="hrm-card">
            <header className="hrm-card-head">
              <h3><Cake size={16} aria-hidden="true" /> Sinh nhật trong tháng</h3>
              <small>{(hrmDash?.upcoming_birthdays || []).length} nhân sự</small>
            </header>
            {(hrmDash?.upcoming_birthdays || []).length === 0 ? (
              <div className="hrm-empty compact">Chưa có dữ liệu sinh nhật trong tháng này. Cập nhật Ngày sinh trong Hồ sơ 360° → Pháp lý &amp; HĐ.</div>
            ) : (
              <div className="hrm-event-list">
                {(hrmDash?.upcoming_birthdays || []).map(b => (
                  <button key={b.employee_code} type="button" className="hrm-event-row" onClick={() => openByCode(b.employee_code)}>
                    <div>
                      <strong>{b.full_name}</strong>
                      <small>{b.employee_code} · {b.department} · {formatDate(b.birth_date)}</small>
                    </div>
                    <span className="hrm-days-badge bday">Ngày {b.day} · {b.age} tuổi</span>
                  </button>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {/* 360° HRM PROFILE DRAWER */}
      {selectedEmp && (
        <EmployeesHrmDrawer
          employee={selectedEmp}
          allEmployees={emps}
          statusInfo={getStatusInfo(selectedEmp.status)}
          canEdit={canEditEmployees}
          canDelete={canDeleteEmployees}
          canResetPw={canResetPw}
          onClose={() => setSelectedEmp(null)}
          onEditBasic={emp => openEdit(emp)}
          onDeleteEmployee={handleDelete}
          onResetPassword={emp => openResetPw(emp)}
          onDataChanged={loadAll}
        />
      )}

      {/* MODAL: ADD / EDIT BASIC EMPLOYEE */}
      {formOpen && (
        <div className="hrm-modal-backdrop" onClick={() => setFormOpen(false)}>
          <div className="hrm-modal" role="dialog" aria-modal="true" aria-label={editId ? 'Cập nhật nhân sự' : 'Thêm nhân sự mới'} onClick={e => e.stopPropagation()}>
            <div className="hrm-modal-head">
              <h3>{editId ? 'Cập nhật thông tin nhân sự' : 'Thêm nhân sự mới'}</h3>
              <button type="button" className="hrm-btn xs" onClick={() => setFormOpen(false)} aria-label="Đóng"><X size={15} /></button>
            </div>
            <form className="hrm-form" onSubmit={handleFormSubmit}>
              <div className="hrm-form-grid">
                <label>
                  <span>Mã nhân viên *</span>
                  <input required value={formData.employee_code} onChange={e => setFormData(f => ({ ...f, employee_code: e.target.value }))} placeholder="VD: GF001" />
                </label>
                <label>
                  <span>Họ và tên *</span>
                  <input required value={formData.full_name} onChange={e => setFormData(f => ({ ...f, full_name: e.target.value }))} placeholder="Nguyễn Văn A" />
                </label>
                <label>
                  <span>Phòng ban</span>
                  <input list="hrm-dept-list" value={formData.department} onChange={e => setFormData(f => ({ ...f, department: e.target.value }))} placeholder="Chọn hoặc nhập phòng ban" />
                  <datalist id="hrm-dept-list">
                    {deptNames.map(d => <option key={d} value={d} />)}
                  </datalist>
                </label>
                <label>
                  <span>Chức vụ</span>
                  <select value={formData.position} onChange={e => setFormData(f => ({ ...f, position: e.target.value }))}>
                    {POSITION_OPTIONS.map(p => <option key={p.value} value={p.value}>{p.label}</option>)}
                  </select>
                </label>
                <label>
                  <span>Trạng thái làm việc</span>
                  <select value={formData.status} onChange={e => setFormData(f => ({ ...f, status: e.target.value }))}>
                    {STATUS_OPTIONS.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
                  </select>
                </label>
                <label>
                  <span>Ngày vào làm</span>
                  <input type="date" value={formData.start_date} onChange={e => setFormData(f => ({ ...f, start_date: e.target.value }))} />
                </label>
                <label>
                  <span>Số điện thoại</span>
                  <input value={formData.phone} onChange={e => setFormData(f => ({ ...f, phone: e.target.value }))} placeholder="09xx xxx xxx" />
                </label>
                <label>
                  <span>Email</span>
                  <input type="email" value={formData.email} onChange={e => setFormData(f => ({ ...f, email: e.target.value }))} placeholder="ten@goldenfarm.com.vn" />
                </label>
                <label className="span-2">
                  <span>Ghi chú</span>
                  <textarea rows={2} value={formData.notes} onChange={e => setFormData(f => ({ ...f, notes: e.target.value }))} />
                </label>
              </div>
              <div className="hrm-form-actions">
                <button type="button" className="hrm-btn" onClick={() => setFormOpen(false)}>Hủy</button>
                <button type="submit" className="hrm-btn primary">{editId ? 'Lưu thay đổi' : 'Thêm nhân sự'}</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: RESET PASSWORD */}
      {resetPwTarget && (
        <div className="hrm-modal-backdrop" onClick={() => setResetPwTarget(null)}>
          <div className="hrm-modal" role="dialog" aria-modal="true" aria-label="Đặt lại mật khẩu" onClick={e => e.stopPropagation()}>
            <div className="hrm-modal-head">
              <h3>Đặt lại mật khẩu · {resetPwTarget.full_name}</h3>
              <button type="button" className="hrm-btn xs" onClick={() => setResetPwTarget(null)} aria-label="Đóng"><X size={15} /></button>
            </div>
            <form className="hrm-form" onSubmit={handleAdminResetPw}>
              <label>
                <span>Mật khẩu mới (để trống sẽ đặt về Mã NV: {resetPwTarget.employee_code})</span>
                <input value={resetPwNewPass} onChange={e => setResetPwNewPass(e.target.value)} placeholder={resetPwTarget.employee_code} />
              </label>
              {resetPwMsg && <div className="hrm-alert error">{resetPwMsg}</div>}
              <div className="hrm-form-actions">
                <button type="button" className="hrm-btn" onClick={() => setResetPwTarget(null)}>Hủy</button>
                <button type="submit" className="hrm-btn primary" disabled={resetPwLoading}>
                  {resetPwLoading ? 'Đang đặt lại…' : 'Xác nhận đặt lại'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: DEPARTMENT MANAGEMENT */}
      {deptOpen && (
        <div className="hrm-modal-backdrop" onClick={() => setDeptOpen(false)}>
          <div className="hrm-modal" role="dialog" aria-modal="true" aria-label="Quản lý phòng ban" onClick={e => e.stopPropagation()}>
            <div className="hrm-modal-head">
              <h3>Quản lý Phòng ban</h3>
              <button type="button" className="hrm-btn xs" onClick={() => setDeptOpen(false)} aria-label="Đóng"><X size={15} /></button>
            </div>
            <form className="hrm-form" onSubmit={handleDeptSubmit}>
              <div className="hrm-form-grid">
                <label className="span-2">
                  <span>Tên phòng ban *</span>
                  <input required value={deptForm.name} onChange={e => setDeptForm(f => ({ ...f, name: e.target.value }))} placeholder="VD: KINH DOANH / IT / NHÂN SỰ" />
                </label>
                <label>
                  <span>Trưởng phòng</span>
                  <select value={deptForm.head_id} onChange={e => setDeptForm(f => ({ ...f, head_id: e.target.value }))}>
                    <option value="">-- Chọn Trưởng phòng --</option>
                    {emps.filter(e => e.status !== 'resigned').map(e => (
                      <option key={e.id} value={e.id}>{e.full_name} ({e.employee_code})</option>
                    ))}
                  </select>
                </label>
                <label>
                  <span>Phó phòng</span>
                  <select value={deptForm.deputy_id} onChange={e => setDeptForm(f => ({ ...f, deputy_id: e.target.value }))}>
                    <option value="">-- Chọn Phó phòng --</option>
                    {emps.filter(e => e.status !== 'resigned').map(e => (
                      <option key={e.id} value={e.id}>{e.full_name} ({e.employee_code})</option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="hrm-form-actions">
                {deptEditId && (
                  <button type="button" className="hrm-btn" onClick={() => { setDeptEditId(null); setDeptForm({ name: '', head_id: '', deputy_id: '', description: '' }) }}>
                    Hủy sửa
                  </button>
                )}
                <button type="submit" className="hrm-btn primary">{deptEditId ? 'Cập nhật phòng ban' : 'Thêm phòng ban'}</button>
              </div>
            </form>

            <div className="hrm-event-list" style={{ maxHeight: '260px', overflowY: 'auto' }}>
              {depts.map(d => (
                <div key={d.id || d.name} className="hrm-event-row" style={{ cursor: 'default' }}>
                  <div>
                    <strong>{d.name}</strong>
                    <small>{d.emp_count || 0} nhân sự{d.head_name ? ` · TP: ${d.head_name}` : ''}</small>
                  </div>
                  <div className="hrm-row-actions">
                    {d.id && (
                      <>
                        <button type="button" className="hrm-btn xs" onClick={() => { setDeptEditId(d.id); setDeptForm({ name: d.name, head_id: d.head_id || '', deputy_id: d.deputy_id || '', description: d.description || '' }) }}>
                          <Pencil size={12} />
                        </button>
                        <button type="button" className="hrm-btn xs danger" onClick={() => handleDeptDelete(d)}>
                          <Trash2 size={12} />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </main>
  )
}
