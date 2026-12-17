import React, { useCallback, useEffect, useState } from 'react'
import {
  X, Phone, Mail, Briefcase, Building2, CalendarDays, ShieldCheck,
  FileText, Laptop, KeyRound, Pencil, Trash2, ArrowRightLeft, RotateCcw,
  Plus, CheckCircle2, Circle, Clock, Award, AlertTriangle, ClipboardCheck,
  UserCheck, MapPin, CreditCard, HeartPulse,
} from 'lucide-react'
import {
  addHrmHistory, apiErrorMessage, deleteHrmHistory, getEmployeeEquipment,
  getHrmProfile, initHrmChecklist, revokeEquipment, toggleHrmChecklist,
  transferEquipment, updateHrmProfile,
} from '../services/api'
import { formatDate } from '../utils/date'

const CONTRACT_OPTIONS = [
  { value: 'probation', label: 'Hợp đồng thử việc' },
  { value: 'fixed_12m', label: 'HĐLĐ xác định thời hạn (12 tháng)' },
  { value: 'fixed_36m', label: 'HĐLĐ xác định thời hạn (36 tháng)' },
  { value: 'indefinite', label: 'HĐLĐ không xác định thời hạn' },
  { value: 'seasonal', label: 'Hợp đồng thời vụ / CTV' },
]

const EDUCATION_OPTIONS = ['Sau đại học / Thạc sĩ', 'Đại học', 'Cao đẳng', 'Trung cấp', 'THPT', 'Khác']

const HISTORY_TYPES = [
  { value: 'contract', label: 'Ký / Gia hạn HĐLĐ' },
  { value: 'promotion', label: 'Bổ nhiệm / Thăng chức' },
  { value: 'transfer', label: 'Điều chuyển phòng ban' },
  { value: 'salary_review', label: 'Điều chỉnh lương' },
  { value: 'reward', label: 'Khen thưởng' },
  { value: 'discipline', label: 'Kỷ luật' },
  { value: 'onboarding', label: 'Hội nhập' },
  { value: 'offboarding', label: 'Nghỉ việc / Bàn giao' },
]

function initials(name) {
  const parts = String(name || '?').trim().split(/\s+/).filter(Boolean)
  if (parts.length >= 2) return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase()
  return (parts[0] || '?').slice(0, 2).toUpperCase()
}

export default function EmployeesHrmDrawer({
  employee,
  allEmployees = [],
  statusInfo,
  canEdit,
  canDelete,
  canResetPw,
  onClose,
  onEditBasic,
  onDeleteEmployee,
  onResetPassword,
  onDataChanged,
}) {
  const [subTab, setSubTab] = useState('overview') // overview | legal | history | checklist
  const [hrm, setHrm] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [saveMsg, setSaveMsg] = useState('')

  // Equipment state
  const [equip, setEquip] = useState([])
  const [equipLoading, setEquipLoading] = useState(false)
  const [transferEqId, setTransferEqId] = useState(null)
  const [transferSearch, setTransferSearch] = useState('')

  // Legal & Contract form
  const [profForm, setProfForm] = useState({
    gender: '', birth_date: '', cccd_number: '', cccd_issue_date: '', cccd_issue_place: '',
    tax_code: '', social_insurance_no: '', health_insurance_no: '', dependents_count: 0,
    bank_name: '', bank_account: '', permanent_address: '', current_address: '',
    emergency_contact_name: '', emergency_contact_phone: '', education_level: '',
    contract_type: 'indefinite', contract_no: '', contract_start_date: '',
    contract_end_date: '', probation_end_date: '', work_location: '', manager_code: '',
  })
  const [savingProf, setSavingProf] = useState(false)

  // Career history form
  const [histForm, setHistForm] = useState({
    event_type: 'contract',
    event_date: new Date().toISOString().slice(0, 10),
    title: '',
    detail: '',
  })
  const [savingHist, setSavingHist] = useState(false)

  const loadAll = useCallback(async () => {
    if (!employee) return
    setLoading(true); setError('')
    try {
      const [pRes, eRes] = await Promise.all([
        getHrmProfile(employee.employee_code),
        getEmployeeEquipment(employee.id).catch(() => ({ data: { data: [] } })),
      ])
      setHrm(pRes.data)
      setEquip(eRes.data?.data || [])
      const p = pRes.data?.profile || {}
      setProfForm({
        gender: p.gender || '',
        birth_date: p.birth_date || '',
        cccd_number: p.cccd_number || '',
        cccd_issue_date: p.cccd_issue_date || '',
        cccd_issue_place: p.cccd_issue_place || '',
        tax_code: p.tax_code || '',
        social_insurance_no: p.social_insurance_no || '',
        health_insurance_no: p.health_insurance_no || '',
        dependents_count: Number(p.dependents_count || 0),
        bank_name: p.bank_name || '',
        bank_account: p.bank_account || '',
        permanent_address: p.permanent_address || '',
        current_address: p.current_address || '',
        emergency_contact_name: p.emergency_contact_name || '',
        emergency_contact_phone: p.emergency_contact_phone || '',
        education_level: p.education_level || '',
        contract_type: p.contract_type || 'indefinite',
        contract_no: p.contract_no || '',
        contract_start_date: p.contract_start_date || '',
        contract_end_date: p.contract_end_date || '',
        probation_end_date: p.probation_end_date || '',
        work_location: p.work_location || '',
        manager_code: p.manager_code || '',
      })
    } catch (err) {
      setError(apiErrorMessage(err))
    } finally {
      setLoading(false); setEquipLoading(false)
    }
  }, [employee])

  useEffect(() => {
    setSubTab('overview')
    setSaveMsg('')
    setTransferEqId(null)
    void loadAll()
  }, [loadAll])

  useEffect(() => {
    if (!employee) return undefined
    const onKey = e => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [employee, onClose])

  const handleSaveProfile = async e => {
    e.preventDefault()
    setSavingProf(true); setSaveMsg(''); setError('')
    try {
      await updateHrmProfile(employee.employee_code, {
        ...profForm,
        dependents_count: Number(profForm.dependents_count || 0),
      })
      setSaveMsg('Đã lưu hồ sơ pháp lý & hợp đồng lao động')
      await loadAll()
      onDataChanged?.()
    } catch (err) {
      setError(apiErrorMessage(err))
    } finally {
      setSavingProf(false)
    }
  }

  const handleAddHistory = async e => {
    e.preventDefault()
    if (!histForm.title.trim()) return
    setSavingHist(true); setError('')
    try {
      const res = await addHrmHistory(employee.employee_code, histForm)
      setHrm(prev => prev ? { ...prev, history: [res.data.event, ...(prev.history || [])] } : prev)
      setHistForm(f => ({ ...f, title: '', detail: '' }))
      setSaveMsg('Đã thêm mốc quá trình công tác')
    } catch (err) {
      setError(apiErrorMessage(err))
    } finally {
      setSavingHist(false)
    }
  }

  const handleDeleteHistory = async id => {
    try {
      await deleteHrmHistory(id)
      setHrm(prev => prev ? { ...prev, history: (prev.history || []).filter(x => x.id !== id) } : prev)
    } catch (err) {
      setError(apiErrorMessage(err))
    }
  }

  const handleInitChecklist = async flowType => {
    setError('')
    try {
      const res = await initHrmChecklist(employee.employee_code, flowType)
      setHrm(prev => prev ? { ...prev, tasks: res.data?.tasks || [] } : prev)
      setSaveMsg(flowType === 'onboarding' ? 'Đã tạo checklist Hội nhập chuẩn VN' : 'Đã tạo checklist Nghỉ việc / Bàn giao')
    } catch (err) {
      setError(apiErrorMessage(err))
    }
  }

  const handleToggleTask = async task => {
    try {
      await toggleHrmChecklist(task.id, !task.is_done)
      setHrm(prev => prev ? {
        ...prev,
        tasks: (prev.tasks || []).map(t => t.id === task.id ? { ...t, is_done: !task.is_done } : t),
      } : prev)
    } catch (err) {
      setError(apiErrorMessage(err))
    }
  }

  const handleRevoke = async eqId => {
    if (!window.confirm('Thu hồi thiết bị này về kho?')) return
    try {
      await revokeEquipment(eqId)
      const r = await getEmployeeEquipment(employee.id)
      setEquip(r.data?.data || [])
      setSaveMsg('Đã thu hồi thiết bị về kho')
      onDataChanged?.()
    } catch (err) {
      setError(apiErrorMessage(err))
    }
  }

  const handleTransfer = async (eqId, target) => {
    if (!window.confirm(`Bàn giao thiết bị cho ${target.full_name}?`)) return
    try {
      await transferEquipment(eqId, {
        employee_id: target.id,
        employee_code: target.employee_code,
        employee_name: target.full_name,
      })
      setTransferEqId(null); setTransferSearch('')
      const r = await getEmployeeEquipment(employee.id)
      setEquip(r.data?.data || [])
      setSaveMsg(`Đã bàn giao thiết bị cho ${target.full_name}`)
      onDataChanged?.()
    } catch (err) {
      setError(apiErrorMessage(err))
    }
  }

  if (!employee) return null
  const metrics = hrm?.metrics || {}
  const history = hrm?.history || []
  const tasks = hrm?.tasks || []
  const onbTasks = tasks.filter(t => t.flow_type === 'onboarding')
  const offTasks = tasks.filter(t => t.flow_type === 'offboarding')
  const transferMatches = transferSearch.trim()
    ? allEmployees.filter(e =>
        e.id !== employee.id && (
          String(e.full_name || '').toLowerCase().includes(transferSearch.toLowerCase()) ||
          String(e.employee_code || '').toLowerCase().includes(transferSearch.toLowerCase())
        )
      ).slice(0, 6)
    : []

  return (
    <div className="hrm-drawer-backdrop" onClick={onClose}>
      <aside className="hrm-drawer" role="dialog" aria-modal="true" aria-label="Hồ sơ nhân sự 360" onClick={e => e.stopPropagation()}>
        <button type="button" className="hrm-drawer-close" onClick={onClose} aria-label="Đóng hồ sơ nhân sự">
          <X size={18} />
        </button>

        {/* Header */}
        <div className="hrm-drawer-header">
          <div className="hrm-avatar lg">{initials(employee.full_name)}</div>
          <div className="hrm-drawer-title">
            <div className="hrm-eyebrow-row">
              <span className="hrm-eyebrow">HỒ SƠ NHÂN SỰ 360°</span>
              <span className="hrm-status-pill" style={{ background: statusInfo.bg, color: statusInfo.color }}>
                {statusInfo.label}
              </span>
              {metrics.completeness_pct != null && (
                <span className={`hrm-comp-pill${metrics.completeness_pct >= 80 ? ' ok' : ''}`}>
                  Hoàn thiện {metrics.completeness_pct}%
                </span>
              )}
            </div>
            <h2>{employee.full_name}</h2>
            <p className="hrm-drawer-sub">
              <strong>{employee.employee_code}</strong> · {employee.position || 'Nhân viên'} · {employee.department || 'Chưa phân phòng'}
            </p>
          </div>
        </div>

        {/* Quick actions & contact */}
        <div className="hrm-quick-row">
          {employee.phone && (
            <a className="hrm-quick-link" href={`tel:${employee.phone}`}><Phone size={13} aria-hidden="true" /> {employee.phone}</a>
          )}
          {employee.email && (
            <a className="hrm-quick-link" href={`mailto:${employee.email}`}><Mail size={13} aria-hidden="true" /> {employee.email}</a>
          )}
          <div className="hrm-quick-actions">
            {canEdit && (
              <button type="button" className="hrm-btn sm" onClick={() => onEditBasic(employee)}>
                <Pencil size={13} aria-hidden="true" /> Sửa cơ bản
              </button>
            )}
            {canResetPw && (
              <button type="button" className="hrm-btn sm" onClick={() => onResetPassword(employee)}>
                <KeyRound size={13} aria-hidden="true" /> Mật khẩu
              </button>
            )}
            {canDelete && (
              <button type="button" className="hrm-btn sm danger" onClick={() => onDeleteEmployee(employee.id)}>
                <Trash2 size={13} aria-hidden="true" /> Xóa
              </button>
            )}
          </div>
        </div>

        {/* Sub-tabs */}
        <div className="hrm-drawer-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={subTab === 'overview'} className={subTab === 'overview' ? 'active' : ''} onClick={() => setSubTab('overview')}>
            <UserCheck size={14} aria-hidden="true" /> Tổng quan
          </button>
          <button type="button" role="tab" aria-selected={subTab === 'legal'} className={subTab === 'legal' ? 'active' : ''} onClick={() => setSubTab('legal')}>
            <ShieldCheck size={14} aria-hidden="true" /> Pháp lý &amp; HĐ
          </button>
          <button type="button" role="tab" aria-selected={subTab === 'history'} className={subTab === 'history' ? 'active' : ''} onClick={() => setSubTab('history')}>
            <Clock size={14} aria-hidden="true" /> Quá trình ({history.length})
          </button>
          <button type="button" role="tab" aria-selected={subTab === 'checklist'} className={subTab === 'checklist' ? 'active' : ''} onClick={() => setSubTab('checklist')}>
            <ClipboardCheck size={14} aria-hidden="true" /> Hội nhập
          </button>
        </div>

        {error && <div className="hrm-alert error">{error}</div>}
        {saveMsg && <div className="hrm-alert ok"><CheckCircle2 size={15} aria-hidden="true" /> {saveMsg}</div>}

        {loading && !hrm ? (
          <div className="hrm-empty">Đang tải hồ sơ nhân sự 360°…</div>
        ) : (
          <div className="hrm-drawer-body">
            {subTab === 'overview' && (
              <>
                <div className="hrm-facts-grid">
                  <div><small>Ngày vào làm</small><strong>{employee.start_date ? formatDate(employee.start_date) : '—'}</strong></div>
                  <div><small>Thâm niên</small><strong style={{ color: '#0a5b35' }}>{metrics.tenure_label || '—'}</strong></div>
                  <div><small>Loại hợp đồng</small><strong>{CONTRACT_OPTIONS.find(c => c.value === profForm.contract_type)?.label || '—'}</strong></div>
                  <div><small>Hết hạn HĐLĐ</small><strong>{profForm.contract_end_date ? formatDate(profForm.contract_end_date) : 'Không thời hạn'}</strong></div>
                  <div><small>CCCD / MST</small><strong>{profForm.cccd_number || 'Chưa nhập'} {profForm.tax_code ? `· ${profForm.tax_code}` : ''}</strong></div>
                  <div><small>Sổ BHXH</small><strong>{profForm.social_insurance_no || 'Chưa nhập'}</strong></div>
                </div>

                {employee.notes && (
                  <div className="hrm-note-box">
                    <FileText size={14} aria-hidden="true" /> <span>{employee.notes}</span>
                  </div>
                )}

                <section className="hrm-section">
                  <div className="hrm-section-head">
                    <h3><Laptop size={15} aria-hidden="true" /> Thiết bị &amp; License đang giữ <span>{equip.length}</span></h3>
                  </div>
                  {equipLoading ? (
                    <div className="hrm-muted">Đang tải danh sách thiết bị…</div>
                  ) : equip.length === 0 ? (
                    <div className="hrm-empty compact">Nhân sự này chưa được bàn giao thiết bị IT nào.</div>
                  ) : (
                    <div className="hrm-equip-list">
                      {equip.map(eq => (
                        <div key={eq.id} className="hrm-equip-item">
                          <div className="hrm-equip-main">
                            <strong>{eq.name || eq.equipment_type} {eq.asset_code ? `(${eq.asset_code})` : ''}</strong>
                            <small>
                              {eq.brand} {eq.model} {eq.serial_number ? `· SN: ${eq.serial_number}` : ''}
                              {eq.lic_count > 0 ? ` · ${eq.lic_count} license` : ''}
                            </small>
                          </div>
                          {canEdit && (
                            <div className="hrm-equip-actions">
                              <button type="button" className="hrm-btn xs" onClick={() => setTransferEqId(transferEqId === eq.id ? null : eq.id)}>
                                <ArrowRightLeft size={12} aria-hidden="true" /> Chuyển
                              </button>
                              <button type="button" className="hrm-btn xs danger" onClick={() => handleRevoke(eq.id)}>
                                <RotateCcw size={12} aria-hidden="true" /> Thu hồi
                              </button>
                            </div>
                          )}
                          {transferEqId === eq.id && (
                            <div className="hrm-transfer-box">
                              <input
                                value={transferSearch}
                                onChange={e => setTransferSearch(e.target.value)}
                                placeholder="Nhập tên hoặc mã NV nhận bàn giao..."
                                autoFocus
                              />
                              {transferMatches.length > 0 && (
                                <div className="hrm-transfer-list">
                                  {transferMatches.map(t => (
                                    <button key={t.id} type="button" onClick={() => handleTransfer(eq.id, t)}>
                                      <strong>{t.full_name}</strong> <span>{t.employee_code} · {t.department}</span>
                                    </button>
                                  ))}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </>
            )}

            {subTab === 'legal' && (
              <form className="hrm-form" onSubmit={handleSaveProfile}>
                <h4 className="hrm-form-sec"><ShieldCheck size={14} aria-hidden="true" /> Định danh &amp; Pháp lý Việt Nam</h4>
                <div className="hrm-form-grid">
                  <label>
                    <span>Giới tính</span>
                    <select value={profForm.gender} onChange={e => setProfForm(f => ({ ...f, gender: e.target.value }))} disabled={!canEdit}>
                      <option value="">-- Chọn --</option>
                      <option value="Nam">Nam</option>
                      <option value="Nữ">Nữ</option>
                      <option value="Khác">Khác</option>
                    </select>
                  </label>
                  <label>
                    <span>Ngày sinh</span>
                    <input type="date" value={profForm.birth_date} onChange={e => setProfForm(f => ({ ...f, birth_date: e.target.value }))} disabled={!canEdit} />
                  </label>
                  <label>
                    <span>Số CCCD / CMND</span>
                    <input value={profForm.cccd_number} onChange={e => setProfForm(f => ({ ...f, cccd_number: e.target.value }))} placeholder="079xxxxxxxxx" disabled={!canEdit} />
                  </label>
                  <label>
                    <span>Ngày cấp CCCD</span>
                    <input type="date" value={profForm.cccd_issue_date} onChange={e => setProfForm(f => ({ ...f, cccd_issue_date: e.target.value }))} disabled={!canEdit} />
                  </label>
                  <label className="span-2">
                    <span>Nơi cấp CCCD</span>
                    <input value={profForm.cccd_issue_place} onChange={e => setProfForm(f => ({ ...f, cccd_issue_place: e.target.value }))} placeholder="Cục Cảnh sát QLHC về TTXH" disabled={!canEdit} />
                  </label>
                  <label>
                    <span>Mã số thuế TNCN</span>
                    <input value={profForm.tax_code} onChange={e => setProfForm(f => ({ ...f, tax_code: e.target.value }))} placeholder="8xxxxxxxxx" disabled={!canEdit} />
                  </label>
                  <label>
                    <span>Số người phụ thuộc</span>
                    <input type="number" min="0" max="20" value={profForm.dependents_count} onChange={e => setProfForm(f => ({ ...f, dependents_count: e.target.value }))} disabled={!canEdit} />
                  </label>
                  <label>
                    <span>Số sổ BHXH</span>
                    <input value={profForm.social_insurance_no} onChange={e => setProfForm(f => ({ ...f, social_insurance_no: e.target.value }))} placeholder="79xxxxxxxx" disabled={!canEdit} />
                  </label>
                  <label>
                    <span>Số thẻ BHYT</span>
                    <input value={profForm.health_insurance_no} onChange={e => setProfForm(f => ({ ...f, health_insurance_no: e.target.value }))} placeholder="DN479..." disabled={!canEdit} />
                  </label>
                </div>

                <h4 className="hrm-form-sec"><Briefcase size={14} aria-hidden="true" /> Hợp đồng lao động &amp; Địa điểm</h4>
                <div className="hrm-form-grid">
                  <label>
                    <span>Loại hợp đồng</span>
                    <select value={profForm.contract_type} onChange={e => setProfForm(f => ({ ...f, contract_type: e.target.value }))} disabled={!canEdit}>
                      {CONTRACT_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                  </label>
                  <label>
                    <span>Số HĐLĐ</span>
                    <input value={profForm.contract_no} onChange={e => setProfForm(f => ({ ...f, contract_no: e.target.value }))} placeholder="VD: 120/2026/HĐLĐ-GF" disabled={!canEdit} />
                  </label>
                  <label>
                    <span>Ngày ký / Hiệu lực HĐ</span>
                    <input type="date" value={profForm.contract_start_date} onChange={e => setProfForm(f => ({ ...f, contract_start_date: e.target.value }))} disabled={!canEdit} />
                  </label>
                  <label>
                    <span>Ngày hết hạn HĐ (để trống nếu KTH)</span>
                    <input type="date" value={profForm.contract_end_date} onChange={e => setProfForm(f => ({ ...f, contract_end_date: e.target.value }))} disabled={!canEdit} />
                  </label>
                  <label>
                    <span>Ngày kết thúc thử việc</span>
                    <input type="date" value={profForm.probation_end_date} onChange={e => setProfForm(f => ({ ...f, probation_end_date: e.target.value }))} disabled={!canEdit} />
                  </label>
                  <label>
                    <span>Trình độ học vấn</span>
                    <select value={profForm.education_level} onChange={e => setProfForm(f => ({ ...f, education_level: e.target.value }))} disabled={!canEdit}>
                      <option value="">-- Chọn --</option>
                      {EDUCATION_OPTIONS.map(ed => <option key={ed} value={ed}>{ed}</option>)}
                    </select>
                  </label>
                  <label className="span-2">
                    <span>Địa điểm làm việc</span>
                    <input value={profForm.work_location} onChange={e => setProfForm(f => ({ ...f, work_location: e.target.value }))} placeholder="VD: Văn phòng An Khánh / Nhà máy / Kho / Thị trường" disabled={!canEdit} />
                  </label>
                </div>

                <h4 className="hrm-form-sec"><CreditCard size={14} aria-hidden="true" /> Ngân hàng, Địa chỉ &amp; Liên hệ khẩn cấp</h4>
                <div className="hrm-form-grid">
                  <label>
                    <span>Ngân hàng nhận lương</span>
                    <input value={profForm.bank_name} onChange={e => setProfForm(f => ({ ...f, bank_name: e.target.value }))} placeholder="VD: Vietcombank / ACB / Techcombank" disabled={!canEdit} />
                  </label>
                  <label>
                    <span>Số tài khoản</span>
                    <input value={profForm.bank_account} onChange={e => setProfForm(f => ({ ...f, bank_account: e.target.value }))} placeholder="Số tài khoản ngân hàng" disabled={!canEdit} />
                  </label>
                  <label className="span-2">
                    <span>Địa chỉ thường trú</span>
                    <input value={profForm.permanent_address} onChange={e => setProfForm(f => ({ ...f, permanent_address: e.target.value }))} disabled={!canEdit} />
                  </label>
                  <label className="span-2">
                    <span>Chỗ ở hiện tại</span>
                    <input value={profForm.current_address} onChange={e => setProfForm(f => ({ ...f, current_address: e.target.value }))} disabled={!canEdit} />
                  </label>
                  <label>
                    <span>Người liên hệ khẩn cấp</span>
                    <input value={profForm.emergency_contact_name} onChange={e => setProfForm(f => ({ ...f, emergency_contact_name: e.target.value }))} placeholder="Họ tên & quan hệ" disabled={!canEdit} />
                  </label>
                  <label>
                    <span>SĐT khẩn cấp</span>
                    <input value={profForm.emergency_contact_phone} onChange={e => setProfForm(f => ({ ...f, emergency_contact_phone: e.target.value }))} placeholder="09xx xxx xxx" disabled={!canEdit} />
                  </label>
                </div>

                {canEdit && (
                  <div className="hrm-form-actions">
                    <button type="submit" className="hrm-btn primary" disabled={savingProf}>
                      {savingProf ? 'Đang lưu…' : 'Lưu hồ sơ HRM'}
                    </button>
                  </div>
                )}
              </form>
            )}

            {subTab === 'history' && (
              <div className="hrm-history-wrap">
                {canEdit && (
                  <form className="hrm-hist-form" onSubmit={handleAddHistory}>
                    <div className="hrm-form-grid">
                      <label>
                        <span>Loại sự kiện</span>
                        <select value={histForm.event_type} onChange={e => setHistForm(f => ({ ...f, event_type: e.target.value }))}>
                          {HISTORY_TYPES.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
                        </select>
                      </label>
                      <label>
                        <span>Ngày hiệu lực</span>
                        <input type="date" value={histForm.event_date} onChange={e => setHistForm(f => ({ ...f, event_date: e.target.value }))} />
                      </label>
                    </div>
                    <input
                      required
                      value={histForm.title}
                      onChange={e => setHistForm(f => ({ ...f, title: e.target.value }))}
                      placeholder="Tiêu đề (vd: Ký HĐLĐ chính thức 12 tháng / Bổ nhiệm Phó phòng...)"
                    />
                    <input
                      value={histForm.detail}
                      onChange={e => setHistForm(f => ({ ...f, detail: e.target.value }))}
                      placeholder="Ghi chú chi tiết, số quyết định (tùy chọn)..."
                    />
                    <div className="hrm-form-actions">
                      <button type="submit" className="hrm-btn primary" disabled={savingHist}>
                        <Plus size={14} aria-hidden="true" /> {savingHist ? 'Đang lưu…' : 'Thêm mốc công tác'}
                      </button>
                    </div>
                  </form>
                )}

                {history.length === 0 ? (
                  <div className="hrm-empty compact">Chưa có lịch sử quá trình công tác.</div>
                ) : (
                  <div className="hrm-timeline">
                    {history.map(ev => (
                      <article key={ev.id} className="hrm-tl-item">
                        <span className={`hrm-tl-dot type-${ev.event_type}`} />
                        <div className="hrm-tl-content">
                          <div className="hrm-tl-head">
                            <strong>{ev.title}</strong>
                            <span>{ev.event_date ? formatDate(ev.event_date) : ev.created_at_fmt}</span>
                          </div>
                          {ev.detail && <p>{ev.detail}</p>}
                          <div className="hrm-tl-foot">
                            <span className="hrm-tl-tag">{HISTORY_TYPES.find(t => t.value === ev.event_type)?.label || ev.event_type}</span>
                            <small>Ghi nhận: {ev.created_by || 'HR'}</small>
                            {canEdit && (
                              <button type="button" className="hrm-del-link" onClick={() => handleDeleteHistory(ev.id)} aria-label="Xóa sự kiện">
                                <Trash2 size={12} />
                              </button>
                            )}
                          </div>
                        </div>
                      </article>
                    ))}
                  </div>
                )}
              </div>
            )}

            {subTab === 'checklist' && (
              <div className="hrm-checklist-wrap">
                <section className="hrm-check-card">
                  <div className="hrm-section-head">
                    <h3><UserCheck size={15} aria-hidden="true" /> Quy trình Hội nhập (Onboarding)</h3>
                    {onbTasks.length === 0 && canEdit && (
                      <button type="button" className="hrm-btn sm primary" onClick={() => handleInitChecklist('onboarding')}>
                        <Plus size={13} aria-hidden="true" /> Khởi tạo 6 bước VN
                      </button>
                    )}
                  </div>
                  {onbTasks.length === 0 ? (
                    <div className="hrm-muted">Chưa khởi tạo checklist hội nhập cho nhân sự này.</div>
                  ) : (
                    <>
                      <div className="hrm-prog-bar">
                        <div className="hrm-prog-fill" style={{ width: `${Math.round((onbTasks.filter(t => t.is_done).length / onbTasks.length) * 100)}%` }} />
                      </div>
                      <div className="hrm-check-list">
                        {onbTasks.map(t => (
                          <button key={t.id} type="button" className={`hrm-check-row${t.is_done ? ' done' : ''}`} onClick={() => canEdit && handleToggleTask(t)}>
                            {t.is_done ? <CheckCircle2 size={17} /> : <Circle size={17} />}
                            <span>{t.title}</span>
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                </section>

                <section className="hrm-check-card">
                  <div className="hrm-section-head">
                    <h3><AlertTriangle size={15} aria-hidden="true" /> Quy trình Nghỉ việc &amp; Bàn giao (Offboarding)</h3>
                    {offTasks.length === 0 && canEdit && (
                      <button type="button" className="hrm-btn sm" onClick={() => handleInitChecklist('offboarding')}>
                        <Plus size={13} aria-hidden="true" /> Khởi tạo 5 bước VN
                      </button>
                    )}
                  </div>
                  {offTasks.length === 0 ? (
                    <div className="hrm-muted">Chỉ khởi tạo khi nhân sự làm thủ tục nghỉ việc / bàn giao.</div>
                  ) : (
                    <>
                      <div className="hrm-prog-bar">
                        <div className="hrm-prog-fill warn" style={{ width: `${Math.round((offTasks.filter(t => t.is_done).length / offTasks.length) * 100)}%` }} />
                      </div>
                      <div className="hrm-check-list">
                        {offTasks.map(t => (
                          <button key={t.id} type="button" className={`hrm-check-row${t.is_done ? ' done' : ''}`} onClick={() => canEdit && handleToggleTask(t)}>
                            {t.is_done ? <CheckCircle2 size={17} /> : <Circle size={17} />}
                            <span>{t.title}</span>
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                </section>
              </div>
            )}
          </div>
        )}
      </aside>
    </div>
  )
}
