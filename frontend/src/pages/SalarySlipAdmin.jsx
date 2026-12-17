import React, { useState, useEffect, useRef, useCallback } from 'react'
import {
  FileText, Upload, Check, Loader, AlertCircle, TriangleAlert, Clock,
  ChevronLeft, ChevronRight, Calendar, Search, Download, Lock, Save,
  User, Building, Edit3, X, Eye, EyeOff, Printer, FileDown, Trash2
} from 'lucide-react'
import { formatDate } from '../utils/date'
import {
  getSalaryEmployees, getSalaryView, updateSalaryFields,
  exportSalaryPdf, batchExportSalaryPdf, uploadSalaryExcel,
  getSalaryUploadHistory, deleteSalarySlip, downloadSalaryTemplate, getApiBase,
  getSalaryUploadFileUrl,
} from '../services/api'
import '../styles/booking.css'
import './SalarySlip.css'

function parseMonthLabel(monthStr) {
  if (!monthStr) return '--/----'
  const [y, m] = monthStr.split('-')
  return `${m}/${y}`
}

const MONTH_NAMES = [
  'T 1', 'T 2', 'T 3', 'T 4', 'T 5', 'T 6',
  'T 7', 'T 8', 'T 9', 'T 10', 'T 11', 'T 12'
]

function usePreviousMonth() {
  const d = new Date()
  d.setMonth(d.getMonth() - 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

const FIELD_LABELS = {
  NAME: 'Họ và tên', ID: 'Mã NV', PB: 'Phòng ban', CHUCVU: 'Chức vụ', NVL: 'Ngày vào làm',
  ML: 'Mức lương', MTCTA: 'Mức trợ cấp tiền ăn', MTCDT: 'Mức trợ cấp điện thoại',
  MTCXX: 'Mức trợ cấp xăng xe', MHQTT: 'Mức hiệu quả tuân thủ', MTCPCK: 'Mức trợ cấp khác',
  NCCTT: 'Ngày công chuẩn', NCHL: 'Ngày công hưởng lương', NCCD: 'Ngày công ca đêm',
  GCDC: 'Giờ chờ di chuyển', GTCNT: 'Giờ tăng ca ngày thường', GTCNN: 'Giờ tăng ca ngày nghỉ',
  GTCNLT: 'Giờ tăng ca ngày Lễ, Tết', GTCDNT: 'Giờ tăng ca đêm ngày thường',
  GTCDNN: 'Giờ tăng ca đêm ngày nghỉ', GTCDNLT: 'Giờ tăng ca đêm ngày Lễ, Tết',
  TLDGHQTT: 'Tỷ lệ HQ&TT',
  TL: 'Tiền lương', TCTA: 'Trợ cấp tiền ăn', TCDT: 'Trợ cấp điện thoại',
  TCXX: 'Trợ cấp xăng xe', HQTT: 'Hiệu quả và tuân thủ', TCPCK: 'Trợ cấp khác',
  TCCD: 'Trợ cấp ca đêm', LTC: 'Lương tăng ca', TLC: 'Truy lĩnh cộng',
  TT: 'Truy thu', K: 'Khác',
  BHXH: 'BHXH, YT, TN (10.5%)', TTNCN: 'Thuế TNCN', DP: 'Đoàn phí',
  TN: 'Thực nhận (A-B)',
  PNT: 'Phép năm tồn đầu kỳ', PNPS: 'Phép năm phát sinh', PNSD: 'Phép năm sử dụng', PNCK: 'Phép năm tồn cuối',
  TLT: 'Giờ tồn đầu kỳ', TLPS: 'Giờ phát sinh', TLSD: 'Giờ sử dụng', TLCK: 'Giờ tồn cuối',
  SNPT: 'Số người phụ thuộc', GC: 'Ghi chú',
  TONG_THU_NHAP: 'Tổng thu nhập', TONG_KHAU_TRU: 'Tổng khấu trừ',
  DAY: 'Ngày', MONTH: 'Tháng', YEAR: 'Năm',
}

const EDITABLE_FIELDS = [
  'NAME', 'ID', 'PB', 'CHUCVU', 'NVL',
  'ML', 'MTCTA', 'MTCDT', 'MTCXX', 'MHQTT', 'MTCPCK',
  'NCCTT', 'NCHL', 'NCCD', 'GCDC', 'GTCNT', 'GTCNN', 'GTCNLT', 'GTCDNT', 'GTCDNN', 'GTCDNLT', 'TLDGHQTT',
  'TL', 'TCTA', 'TCDT', 'TCXX', 'HQTT', 'TCPCK', 'TCCD', 'LTC', 'TLC', 'TT', 'K',
  'BHXH', 'TTNCN', 'DP', 'TN',
  'PNT', 'PNPS', 'PNSD', 'PNCK',
  'TLT', 'TLPS', 'TLSD', 'TLCK',
  'SNPT', 'GC',
]

export default function SalarySlipAdmin() {
  const [file, setFile] = useState(null)
  const [uploading, setUploading] = useState(false)
  const [uploadResult, setUploadResult] = useState(null)
  const [uploadError, setUploadError] = useState(null)
  const [pendingMonth, setPendingMonth] = useState(null)
  const [uploadHistory, setUploadHistory] = useState([])
  const [historyLoading, setHistoryLoading] = useState(true)

  const [selectedMonth, setSelectedMonth] = useState(usePreviousMonth)

  /* ── Custom Month Picker States ── */
  const [showPicker, setShowPicker] = useState(false)
  const [pickerYear, setPickerYear] = useState(() => new Date().getFullYear())
  const pickerRef = useRef(null)

  const [employees, setEmployees] = useState([])
  const [empLoading, setEmpLoading] = useState(false)
  const [empError, setEmpError] = useState(null)
  const [selectedEmp, setSelectedEmp] = useState(null)
  const [salaryData, setSalaryData] = useState(null)
  const [salaryLoading, setSalaryLoading] = useState(false)
  const [salaryError, setSalaryError] = useState(null)
  const [editedFields, setEditedFields] = useState({})
  const [saving, setSaving] = useState(false)
  const [saveMsg, setSaveMsg] = useState(null)

  const [searchTerm, setSearchTerm] = useState('')

  const [pdfPassword, setPdfPassword] = useState('')
  const [exportingPdf, setExportingPdf] = useState(false)
  const [showPwdField, setShowPwdField] = useState(false)
  const [batchExporting, setBatchExporting] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [batchExportMsg, setBatchExportMsg] = useState(null)

  const [activeTab, setActiveTab] = useState('employees')

  const userCode = sessionStorage.getItem('user_code') || ''
  const token = sessionStorage.getItem('token') || ''
  const role = sessionStorage.getItem('user_role') || 'admin'

  const apiBase = `${getApiBase()}/salary-slips/admin`

  const now = new Date()
  // Ngày 5 tháng sau mới trả lương tháng trước (VD: 5/9 trả lương tháng 8)
  // => Không thể import tháng hiện tại, tháng tối đa = tháng trước
  const capNow = new Date(now.getFullYear(), now.getMonth() - 1, 1)
  const capMonth = `${capNow.getFullYear()}-${String(capNow.getMonth() + 1).padStart(2, '0')}`
  const prevDisabled = selectedMonth <= '2020-01'
  const nextDisabled = selectedMonth >= capMonth

  async function fetchHistory() {
    setHistoryLoading(true)
    try {
      const res = await getSalaryUploadHistory(userCode, token, role)
      setUploadHistory(res.data.data || [])
    } catch (_) {} finally {
      setHistoryLoading(false)
    }
  }

  async function fetchEmployees() {
    setEmpLoading(true)
    setEmpError(null)
    try {
      const res = await getSalaryEmployees(selectedMonth, '', searchTerm, userCode, token, role)
      setEmployees(res.data.data || [])
    } catch (err) {
      const msg = err.response?.data?.detail || 'Lỗi kết nối máy chủ'
      setEmpError(msg)
      setEmployees([])
    } finally {
      setEmpLoading(false)
    }
  }

  useEffect(() => {
    fetchHistory()
  }, [])

  useEffect(() => {
    let cancelled = false
    setEmpLoading(true)
    setEmpError(null)
    ;(async () => {
      try {
        const res = await getSalaryEmployees(selectedMonth, '', searchTerm, userCode, token, role)
        if (!cancelled) setEmployees(res.data.data || [])
      } catch (err) {
        if (!cancelled) {
          const msg = err.response?.data?.detail || 'Lỗi kết nối máy chủ'
          setEmpError(msg)
          setEmployees([])
        }
      } finally {
        if (!cancelled) setEmpLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [selectedMonth, searchTerm, userCode, token, role])

  /* ── Sync Picker Year with Selected Month ── */
  useEffect(() => {
    if (selectedMonth) {
      setPickerYear(parseInt(selectedMonth.split('-')[0], 10))
    }
  }, [selectedMonth])

  /* ── Click outside to close picker ── */
  useEffect(() => {
    const handleClickOutside = (e) => {
      if (pickerRef.current && !pickerRef.current.contains(e.target)) {
        setShowPicker(false)
      }
    }
    if (showPicker) document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [showPicker])

  function navigate(dir) {
    const [y, m] = selectedMonth.split('-').map(Number)
    const d = new Date(y, m - 1 + dir, 1)
    const next = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
    if (next < '2020-01' || next > capMonth) return
    setSelectedMonth(next)
    setSelectedEmp(null)
    setSalaryData(null)
    setEditedFields({})
    setSaveMsg(null)
    setShowPicker(false)
  }

  function handleSelectMonth(monthIndex) {
    const next = `${pickerYear}-${String(monthIndex + 1).padStart(2, '0')}`
    if (next > capMonth) return
    setShowPicker(false)
    setSelectedMonth(next)
    setSelectedEmp(null)
    setSalaryData(null)
    setEditedFields({})
    setSaveMsg(null)
  }

  async function handleDownloadTemplate() {
    try {
      const res = await downloadSalaryTemplate()
      const url = URL.createObjectURL(new Blob([res.data]))
      const a = document.createElement('a')
      a.href = url
      a.download = 'template_luong.xlsx'
      a.click()
      URL.revokeObjectURL(url)
    } catch (_) {
      alert('Không thể tải file mẫu')
    }
  }

  async function handleUpload(force = false) {
    if (!file) return
    setUploading(true)
    setUploadError(null)
    setUploadResult(null)
    setPendingMonth(null)
    try {
      const res = await uploadSalaryExcel(file, selectedMonth, userCode, token, role, force)
      const data = res.data
      if (data.has_existing) {
        setPendingMonth(data)
        return
      }
      setUploadResult(data)
      fetchHistory()
      fetchEmployees()
    } catch (err) {
      setUploadError(err.response?.data?.detail || 'Upload thất bại')
    } finally {
      setUploading(false)
    }
  }

  async function confirmOverwrite() {
    setPendingMonth(null)
    setUploading(true)
    try {
      const res = await uploadSalaryExcel(file, selectedMonth, userCode, token, role, true)
      const data = res.data
      if (data.has_existing) {
        setPendingMonth(data)
        return
      }
      setUploadResult(data)
      fetchHistory()
      fetchEmployees()
    } catch (err) {
      setUploadError(err.response?.data?.detail || 'Upload thất bại')
    } finally {
      setUploading(false)
    }
  }
  function cancelOverwrite() { setPendingMonth(null); setUploading(false) }
  function resetUpload() { setFile(null); setUploadResult(null); setUploadError(null); setPendingMonth(null) }

  async function selectEmployee(emp) {
    setSelectedEmp(emp)
    setSearchTerm('')
    setSalaryData(null)
    setEditedFields({})
    setSaveMsg(null)
    setSalaryLoading(true)
    setSalaryError(null)
    try {
      const res = await getSalaryView(emp.employee_code, selectedMonth, userCode, token, role)
      setSalaryData(res.data.data)
    } catch (err) {
      setSelectedEmp(null)
      setSalaryError(err.response?.data?.detail || 'Lỗi tải dữ liệu')
    } finally {
      setSalaryLoading(false)
    }
  }

  function handleFieldChange(field, value) {
    setEditedFields(prev => ({ ...prev, [field]: value }))
  }

  function getDisplayValue(field) {
    if (field in editedFields) return editedFields[field]
    return salaryData?.[field] ?? ''
  }

  async function saveChanges() {
    if (!selectedEmp || Object.keys(editedFields).length === 0) return
    setSaving(true)
    setSaveMsg(null)
    try {
      const res = await updateSalaryFields(selectedEmp.employee_code, selectedMonth, editedFields, userCode, token, role)
      setSalaryData(res.data.data)
      setEditedFields({})
      setSaveMsg({ type: 'success', text: 'Đã lưu thay đổi' })
      setTimeout(() => setSaveMsg(null), 3000)
    } catch (err) {
      setSaveMsg({ type: 'error', text: err.response?.data?.detail || 'Lỗi lưu' })
    } finally {
      setSaving(false)
    }
  }

  async function handleDelete() {
    if (!selectedEmp || !window.confirm(`Xóa phiếu lương của ${selectedEmp.full_name} tháng ${parseMonthLabel(selectedMonth)}?`)) return
    setDeleting(true)
    try {
      await deleteSalarySlip(selectedEmp.employee_code, selectedMonth, userCode, token, role)
      setSelectedEmp(null)
      setSalaryData(null)
      setEditedFields({})
      setSaveMsg({ type: 'success', text: 'Đã xóa phiếu lương' })
      fetchEmployees()
      setTimeout(() => setSaveMsg(null), 3000)
    } catch (err) {
      setSaveMsg({ type: 'error', text: err.response?.data?.detail || 'Lỗi xóa' })
    } finally {
      setDeleting(false)
    }
  }

  async function handleBatchExport() {
    setBatchExporting(true)
    setBatchExportMsg(null)
    try {
      const res = await batchExportSalaryPdf(selectedMonth, '', userCode, token, role)
      const blob = new Blob([res.data], { type: 'application/zip' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `luong_${selectedMonth}.zip`
      a.click()
      URL.revokeObjectURL(url)
      setBatchExportMsg({ type: 'success', text: `Đã xuất PDF cho tháng ${parseMonthLabel(selectedMonth)}` })
    } catch (err) {
      setBatchExportMsg({ type: 'error', text: err.response?.data?.detail || 'Lỗi xuất PDF' })
    } finally {
      setBatchExporting(false)
      setTimeout(() => setBatchExportMsg(null), 4000)
    }
  }

  async function exportPdf() {
    if (!selectedEmp) return
    setExportingPdf(true)
    try {
      const res = await exportSalaryPdf(selectedEmp.employee_code, selectedMonth, pdfPassword,
        userCode, token, role,
        Object.keys(editedFields).length > 0 ? editedFields : undefined)
      const blob = new Blob([res.data], { type: 'application/pdf' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `luong_${selectedEmp.employee_code}_${selectedMonth}.pdf`
      a.click()
      URL.revokeObjectURL(url)
    } catch (err) {
      let msg = 'Lỗi xuất PDF'
      try {
        const blob = err.response?.data
        if (blob instanceof Blob) {
          const text = await blob.text()
          const json = JSON.parse(text)
          msg = json.detail || msg
        } else {
          msg = err.response?.data?.detail || err.message || msg
        }
      } catch (_) {}
      setSaveMsg({ type: 'error', text: msg })
    } finally {
      setExportingPdf(false)
    }
  }

  function renderField(field, options = {}) {
    const { className = '', readOnly = false } = options
    const value = getDisplayValue(field)
    const label = FIELD_LABELS[field] || field
    const isEdited = field in editedFields
    return (
      <div key={field} className={`sa-field ${className}`} data-edited={isEdited}>
        <label>{label}</label>
        {readOnly ? (
          <div className="sa-field-value">{value || '—'}</div>
        ) : (
          <input
            type="text"
            value={value}
            onChange={e => handleFieldChange(field, e.target.value)}
            className={`sa-field-input${isEdited ? ' edited' : ''}`}
          />
        )}
      </div>
    )
  }

  const hasEdits = Object.keys(editedFields).length > 0

  return (
    <div className="sa-wrap">
      { /* ─── Top Bar ─── */ }
      <div className="sa-topbar">
        <div className="sa-topbar-left">
          <FileText size={20} />
          <span>Quản lý phiếu lương</span>
        </div>
      </div>

      {batchExportMsg && (
        <div className={`sa-save-msg ${batchExportMsg.type}`} style={{ margin: '0.5rem 1rem 0' }}>
          {batchExportMsg.type === 'success' ? <Check size={14} /> : <AlertCircle size={14} />}
          {batchExportMsg.text}
        </div>
      )}

      { /* ─── Tab Navigation ─── */ }
      <div className="sa-tabs">
        <button className={`sa-tab${activeTab === 'employees' ? ' active' : ''}`}
          onClick={() => setActiveTab('employees')}>
          <User size={16} /> Nhân viên
        </button>
        <button className={`sa-tab${activeTab === 'upload' ? ' active' : ''}`}
          onClick={() => setActiveTab('upload')}>
          <Upload size={16} /> Import Excel
        </button>
        <button className={`sa-tab${activeTab === 'history' ? ' active' : ''}`}
          onClick={() => setActiveTab('history')}>
          <Clock size={16} /> Lịch sử
        </button>
      </div>

      { /* ─── Tab: Employees ─── */ }
      {activeTab === 'employees' && (
        <div className="sa-emp-tab">
          <div className="sa-emp-search-area">
            <div className="sa-emp-month-row">
              <div className="salary-month-selector emp-month-selector" ref={pickerRef}>
                <button className="salary-month-nav-btn" onClick={() => navigate(-1)} disabled={prevDisabled} title="Tháng trước">
                  <ChevronLeft size={16} />
                </button>
                <button className="salary-month-display" onClick={() => setShowPicker(!showPicker)} title="Chọn tháng">
                  <Calendar size={14} style={{ verticalAlign: 'middle', marginRight: '0.35rem' }} />
                  Tháng {parseMonthLabel(selectedMonth)}
                </button>
                <button className="salary-month-nav-btn" onClick={() => navigate(1)} disabled={nextDisabled} title="Tháng sau">
                  <ChevronRight size={16} />
                </button>

                {/* Custom Month Picker Popup */}
                {showPicker && (
                  <div className="salary-picker-popup">
                    <div className="salary-picker-header">
                      <button className="salary-picker-nav" onClick={() => setPickerYear(y => y - 1)}>
                        <ChevronLeft size={16} />
                      </button>
                      <span className="salary-picker-year">{pickerYear}</span>
                      <button
                        className="salary-picker-nav"
                        onClick={() => setPickerYear(y => y + 1)}
                        disabled={pickerYear >= parseInt(capMonth.split('-')[0], 10)}
                      >
                        <ChevronRight size={16} />
                      </button>
                    </div>
                    <div className="salary-picker-grid">
                      {MONTH_NAMES.map((mName, index) => {
                        const monthValue = `${pickerYear}-${String(index + 1).padStart(2, '0')}`
                        const isDisabled = monthValue > capMonth
                        const isActive = monthValue === selectedMonth
                        return (
                          <button
                            key={index}
                            className={`salary-picker-cell ${isActive ? 'active' : ''}`}
                            disabled={isDisabled}
                            onClick={() => handleSelectMonth(index)}
                          >
                            {mName}
                          </button>
                        )
                      })}
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="sa-emp-search-box">
              <Search size={18} className="sa-emp-search-icon" />
              <input type="text" className="sa-emp-search-input"
                placeholder="Tìm theo mã hoặc tên nhân viên..."
                value={searchTerm} onChange={e => setSearchTerm(e.target.value)}
                autoFocus />
              {searchTerm && (
                <button className="sa-emp-search-clear" onClick={() => setSearchTerm('')}>
                  <X size={16} />
                </button>
              )}
            </div>

            {searchTerm && (
              <div className="sa-emp-dropdown">
                {empLoading ? (
                  <div className="sa-emp-dd-item sa-emp-dd-muted"><Loader size={14} className="spin" /> Đang tìm...</div>
                ) : empError ? (
                  <div className="sa-emp-dd-item sa-emp-dd-error"><AlertCircle size={14} /> {empError}</div>
                ) : employees.length === 0 ? (
                  <div className="sa-emp-dd-item sa-emp-dd-muted">Không tìm thấy nhân viên</div>
                ) : (
                  employees.map(emp => (
                    <div key={emp.employee_code}
                      className={`sa-emp-dd-item${selectedEmp?.employee_code === emp.employee_code ? ' selected' : ''}`}
                      onClick={() => selectEmployee(emp)}>
                      <div className="sa-emp-dd-avatar"><User size={16} /></div>
                      <div className="sa-emp-dd-info">
                        <div className="sa-emp-dd-name">{emp.full_name || emp.employee_code}</div>
                        <div className="sa-emp-dd-meta">{emp.employee_code} · {emp.department || '—'}</div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>

          <div className="sa-emp-result">
            {!selectedEmp ? (
              <div className="sa-emp-empty-state">
                <FileText size={48} />
                <p>Tìm kiếm & chọn nhân viên để xem phiếu lương</p>
              </div>
            ) : salaryLoading ? (
              <div className="sa-emp-loading"><Loader size={28} className="spin" /> Đang tải...</div>
            ) : salaryError ? (
              <div className="sa-emp-empty-state">
                <AlertCircle size={32} />
                <p style={{ color: 'var(--bk-danger)' }}>{salaryError}</p>
              </div>
            ) : salaryData ? (
              <div className="sa-editor">
                <div className="sa-editor-header">
                  <div>
                    <h3>{salaryData.NAME || selectedEmp.full_name}</h3>
                    <span className="sa-editor-sub">Mã NV: {selectedEmp.employee_code} · Phòng: {salaryData.PB || selectedEmp.department}</span>
                  </div>
                  <div className="sa-editor-actions">
                    <div className="sa-pwd-wrap">
                      <input type={showPwdField ? 'text' : 'password'} className="sa-pwd-input"
                        placeholder="Pass PDF" value={pdfPassword}
                        onChange={e => setPdfPassword(e.target.value)} />
                      <button className="sa-pwd-toggle" onClick={() => setShowPwdField(s => !s)}>
                        {showPwdField ? <EyeOff size={14} /> : <Eye size={14} />}
                      </button>
                    </div>
                    <button className="sa-btn sa-btn-primary" onClick={exportPdf} disabled={exportingPdf}>
                      {exportingPdf ? <><Loader size={14} className="spin" /> Đang xuất...</> : <><Download size={14} /> PDF</>}
                    </button>
                    <button className="sa-btn sa-btn-success" onClick={saveChanges}
                      disabled={!hasEdits || saving}>
                      {saving ? <><Loader size={14} className="spin" /> Đang lưu...</> : <><Save size={14} /> Lưu</>}
                    </button>
                    <button className="sa-btn sa-btn-danger" onClick={handleDelete} disabled={deleting}
                      style={{ borderColor: '#ef4444', color: '#ef4444' }}>
                      {deleting ? <><Loader size={14} className="spin" /> Đang xóa...</> : <><Trash2 size={14} /> Xóa</>}
                    </button>
                  </div>
                </div>

                {saveMsg && (
                  <div className={`sa-save-msg ${saveMsg.type}`}>
                    {saveMsg.type === 'success' ? <Check size={14} /> : <AlertCircle size={14} />}
                    {saveMsg.text}
                  </div>
                )}

                <div className="sa-form">
                  <div className="sa-form-section">
                    <h4 className="sa-form-title">Thông tin nhân viên</h4>
                    <div className="sa-form-grid sa-form-grid-2">
                      {renderField('NAME')}
                      {renderField('ID')}
                      {renderField('PB')}
                      {renderField('CHUCVU')}
                      {renderField('NVL')}
                      {renderField('SNPT')}
                    </div>
                  </div>

                  <div className="sa-form-section">
                    <h4 className="sa-form-title">Mức lương & Công</h4>
                    <div className="sa-form-grid sa-form-grid-3">
                      {renderField('ML')}
                      {renderField('MTCTA')}
                      {renderField('MTCDT')}
                      {renderField('MTCXX')}
                      {renderField('MHQTT')}
                      {renderField('MTCPCK')}
                      {renderField('NCCTT')}
                      {renderField('NCHL')}
                      {renderField('NCCD')}
                      {renderField('GCDC')}
                      {renderField('GTCNT')}
                      {renderField('GTCNN')}
                      {renderField('GTCNLT')}
                      {renderField('GTCDNT')}
                      {renderField('GTCDNN')}
                      {renderField('GTCDNLT')}
                      {renderField('TLDGHQTT')}
                    </div>
                  </div>

                  <div className="sa-form-section">
                    <h4 className="sa-form-title">Thu nhập (A)</h4>
                    <div className="sa-form-grid sa-form-grid-3">
                      {renderField('TL')}
                      {renderField('TCTA')}
                      {renderField('TCDT')}
                      {renderField('TCXX')}
                      {renderField('HQTT')}
                      {renderField('TCPCK')}
                      {renderField('TCCD')}
                      {renderField('LTC')}
                      {renderField('TLC')}
                      {renderField('TT')}
                      {renderField('K')}
                    </div>
                  </div>

                  <div className="sa-form-section">
                    <h4 className="sa-form-title">Khấu trừ (B) & Thực nhận</h4>
                    <div className="sa-form-grid sa-form-grid-3">
                      {renderField('BHXH')}
                      {renderField('TTNCN')}
                      {renderField('DP')}
                      {renderField('TN')}
                    </div>
                  </div>

                  <div className="sa-form-section">
                    <h4 className="sa-form-title">Theo dõi phép năm & Giờ tích lũy</h4>
                    <div className="sa-form-grid sa-form-grid-4">
                      {renderField('PNT')}
                      {renderField('PNPS')}
                      {renderField('PNSD')}
                      {renderField('PNCK')}
                      {renderField('TLT')}
                      {renderField('TLPS')}
                      {renderField('TLSD')}
                      {renderField('TLCK')}
                    </div>
                  </div>

                  <div className="sa-form-section">
                    <h4 className="sa-form-title">Ghi chú</h4>
                    <div className="sa-form-grid sa-form-grid-1">
                      <div className="sa-field">
                        <textarea className="sa-field-input sa-textarea"
                          value={getDisplayValue('GC')}
                          onChange={e => handleFieldChange('GC', e.target.value)}
                          rows={3} />
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      )}

      { /* ─── Tab: Upload Excel ─── */ }
      {activeTab === 'upload' && (
        <div className="sa-upload-tab">
          <div className="bk-card" style={{ padding: '1.5rem', maxWidth: 550, margin: 0 }}>

            {/* Bước 1: Chọn tháng dữ liệu cần Import */}
            <div className="bk-form-group" style={{ marginBottom: '1.25rem' }}>
              <label className="bk-form-label" style={{ fontWeight: 600, display: 'block', marginBottom: '0.5rem', color: '#1e293b' }}>
                1. Chọn tháng cần import dữ liệu lương:
              </label>
              <div className="salary-month-selector import-month-selector" ref={pickerRef}>
                <button className="salary-month-nav-btn" onClick={() => navigate(-1)} disabled={prevDisabled} title="Tháng trước">
                  <ChevronLeft size={18} />
                </button>
                <button className="salary-month-display import-month-btn" onClick={() => setShowPicker(!showPicker)} title="Click để chọn tháng">
                  <Calendar size={18} style={{ color: '#045d33' }} />
                  <span>Tháng {parseMonthLabel(selectedMonth)}</span>
                </button>
                <button className="salary-month-nav-btn" onClick={() => navigate(1)} disabled={nextDisabled} title="Tháng sau">
                  <ChevronRight size={18} />
                </button>

                {/* Custom Month Picker Popup */}
                {showPicker && (
                  <div className="salary-picker-popup">
                    <div className="salary-picker-header">
                      <button className="salary-picker-nav" onClick={() => setPickerYear(y => y - 1)}>
                        <ChevronLeft size={16} />
                      </button>
                      <span className="salary-picker-year">{pickerYear}</span>
                      <button
                        className="salary-picker-nav"
                        onClick={() => setPickerYear(y => y + 1)}
                        disabled={pickerYear >= parseInt(capMonth.split('-')[0], 10)}
                      >
                        <ChevronRight size={16} />
                      </button>
                    </div>
                    <div className="salary-picker-grid">
                      {MONTH_NAMES.map((mName, index) => {
                        const monthValue = `${pickerYear}-${String(index + 1).padStart(2, '0')}`
                        const isDisabled = monthValue > capMonth
                        const isActive = monthValue === selectedMonth
                        return (
                          <button
                            key={index}
                            className={`salary-picker-cell ${isActive ? 'active' : ''}`}
                            disabled={isDisabled}
                            onClick={() => handleSelectMonth(index)}
                          >
                            {mName}
                          </button>
                        )
                      })}
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Bước 2: Upload file Excel */}
            <div className="bk-form-group" style={{ marginBottom: '1.25rem' }}>
              <label className="bk-form-label" style={{ fontWeight: 600, display: 'block', marginBottom: '0.5rem', color: '#1e293b' }}>
                2. Chọn file Excel bảng lương (Tháng {parseMonthLabel(selectedMonth)}):
              </label>
              <div
                className={`salary-file-zone ${file ? 'uploaded' : ''}`}
                onClick={() => document.getElementById('salary-excel-input').click()}
              >
                <input
                  id="salary-excel-input"
                  type="file"
                  accept=".xlsx,.xls"
                  style={{ display: 'none' }}
                  onChange={(e) => { setFile(e.target.files[0]); setUploadResult(null); setUploadError(null) }}
                />
                {file ? (
                  <>
                    <Check size={20} style={{ color: '#045d33' }} />
                    <span className="salary-file-text uploaded">{file.name}</span>
                  </>
                ) : (
                  <>
                    <Upload size={20} style={{ color: '#64748b' }} />
                    <span className="salary-file-text">Bấm vào đây để chọn file Excel (.xlsx, .xls)</span>
                  </>
                )}
              </div>
            </div>

           

            {/* Bước 4: Nút bấm Import */}
            <button 
              className="bk-btn bk-btn-primary import-submit-btn" 
              disabled={!file || uploading} 
              onClick={() => handleUpload(false)}
            >
              {uploading ? (
                <><Loader size={18} className="spin" /> Đang xử lý dữ liệu...</>
              ) : (
                <><Upload size={18} /> Import Phiếu Lương Tháng {parseMonthLabel(selectedMonth)}</>
              )}
            </button>

            {/* Tiến trình Upload */}
            {uploading && (
              <div className="salary-progress-wrap visible" style={{ marginTop: '0.75rem' }}>
                <div className="salary-progress-bar-bg">
                  <div className="salary-progress-bar" style={{ width: '100%', animation: 'shimmer 1.5s infinite' }}></div>
                </div>
                <div className="salary-progress-info">Đang xử lý dữ liệu...</div>
              </div>
            )}

            {/* Cảnh báo ghi đè tháng đã có dữ liệu */}
            {pendingMonth && (
              <div className="salary-status warning" style={{ marginTop: '0.75rem' }}>
                <p className="salary-status-title">
                  <TriangleAlert size={18} style={{ verticalAlign: 'middle', marginRight: '0.35rem' }} />
                  Tháng đã có dữ liệu
                </p>
                <p className="salary-status-desc">
                  Tháng <strong>{pendingMonth.month}</strong> đã có <strong>{pendingMonth.existing_count}</strong> bản ghi. Bạn có muốn ghi đè không?
                </p>
                <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.75rem' }}>
                  <button className="bk-btn bk-btn-primary" onClick={confirmOverwrite}><Upload size={16} /> Ghi đè</button>
                  <button className="bk-btn" onClick={cancelOverwrite}>Hủy</button>
                </div>
              </div>
            )}

            {/* Kết quả thành công */}
            {uploadResult && (
              <div className={`salary-status ${uploadResult.imported > 0 && !(uploadResult.errors?.length) ? 'success' : 'error'}`} style={{ marginTop: '0.75rem' }}>
                <p className="salary-status-title">
                  <Check size={18} style={{ verticalAlign: 'middle', marginRight: '0.35rem' }} />
                  {uploadResult.imported > 0 ? 'Import xong' : 'Import thất bại — 0 nhân viên'}
                </p>
                <p className="salary-status-desc">
                  Tháng: <strong>{uploadResult.month}</strong> — Đã nhập: <strong>{uploadResult.imported}</strong> nhân viên
                </p>
                {uploadResult.errors?.length > 0 && (
                  <ul className="salary-status-desc" style={{ margin: '0.5rem 0 0', paddingLeft: '1.2rem', color: 'var(--bk-danger)' }}>
                    {uploadResult.errors.slice(0, 20).map((e, i) => <li key={i}>{e}</li>)}
                    {uploadResult.errors.length > 20 && <li>… và {uploadResult.errors.length - 20} lỗi nữa</li>}
                  </ul>
                )}
                <button className="bk-btn" style={{ marginTop: '0.75rem' }} onClick={resetUpload}>
                  <Upload size={16} /> Import tiếp
                </button>
              </div>
            )}

            {/* Báo lỗi */}
            {uploadError && (
              <div className="salary-status error" style={{ marginTop: '0.75rem' }}>
                <p className="salary-status-title" style={{ color: 'var(--bk-danger)' }}>
                  <AlertCircle size={18} style={{ verticalAlign: 'middle', marginRight: '0.35rem' }} /> Lỗi
                </p>
                <p className="salary-status-desc">{uploadError}</p>
                <button className="bk-btn" style={{ marginTop: '0.75rem' }} onClick={resetUpload}>Thử lại</button>
              </div>
            )}

            <div className="import-month-hint" style={{ marginTop: '0.75rem' }}>
              <AlertCircle size={14} />
              <span>
                Chỉ import được tối đa tháng <strong>{parseMonthLabel(capMonth)}</strong>
                (tháng hiện tại {parseMonthLabel(`${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`)} chưa chốt lương).
              </span>
            </div>

          </div>
        </div>
      )}

      { /* ─── Tab: History ─── */ }
      {activeTab === 'history' && (
        <div className="sa-history-tab">
          <div className="bk-card" style={{ padding: '1.25rem', maxWidth: 600 }}>
            <div className="bk-form-label" style={{ fontSize: '0.9rem', fontWeight: 600, marginBottom: '0.75rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
              <Clock size={16} /> Lịch sử upload
            </div>
            {historyLoading ? (
              <div style={{ padding: '1rem 0', textAlign: 'center', color: 'var(--bk-text-muted)', fontSize: '0.85rem' }}>
                <Loader size={16} className="spin" /> Đang tải...
              </div>
            ) : uploadHistory.length === 0 ? (
              <div style={{ padding: '1rem 0', textAlign: 'center', color: 'var(--bk-text-muted)', fontSize: '0.85rem' }}>Chưa có dữ liệu</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                {uploadHistory.map((h, i) => (
                  <div key={h.id || i} style={{
                    display: 'flex', alignItems: 'center', gap: '0.5rem',
                    padding: '0.5rem 0.65rem', background: 'var(--bk-surface-hover)',
                    borderRadius: 'var(--bk-radius-sm)', fontSize: '0.82rem'
                  }}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontWeight: 600, color: 'var(--bk-text)' }}>{h.month}</div>
                      <div style={{ color: 'var(--bk-text-muted)', fontSize: '0.75rem', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {h.filename} · {h.record_count} NV
                      </div>
                    </div>
                    <div style={{ textAlign: 'right', flexShrink: 0, display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                      <div>
                        <div style={{ fontSize: '0.78rem', color: 'var(--bk-text-secondary)' }}>{h.uploaded_by_name || h.uploaded_by}</div>
                        <div style={{ fontSize: '0.72rem', color: 'var(--bk-text-muted)' }}>{formatDate(h.created_at)}</div>
                      </div>
                      {h.file_path && (
                        <a href={getSalaryUploadFileUrl(h.id, userCode, token, role)}
                          title="Tải file Excel gốc"
                          style={{
                            display: 'flex', alignItems: 'center', justifyContent: 'center',
                            width: 28, height: 28, borderRadius: 6,
                            background: 'var(--bk-primary)', color: '#fff', textDecoration: 'none',
                            flexShrink: 0,
                          }}>
                          <Download size={14} />
                        </a>
                      )}
                    </div>
                  </div>
                ))}
              </div>
                )}
              </div>
            </div>
      )}
    </div>
  )
}
