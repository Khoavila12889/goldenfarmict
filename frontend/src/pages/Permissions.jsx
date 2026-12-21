import React, { useState, useEffect, useCallback } from 'react'
import {
  Shield, Search, Save, Loader, User, Check, X,
  Users, BookOpen, FolderOpen, Building, Trash2, Plus, ChevronDown, CheckSquare, Square, Lock, Monitor
} from 'lucide-react'
import '../styles/booking.css'
import './Permissions.css'
import { PERM_KEYS, PERM_LABELS, EXTRA_PERMS, ALL_PERM_INFO, toPermObject, resolveEffectivePermissions } from '../utils/permission'
import { getApiBase, getDesktopGate, saveDesktopWhitelist } from '../services/api'

const MODULES = [
  { key: 'employees', label: 'Nhân viên', group: 'admin', desc: 'Quản lý thông tin nhân viên (xem, thêm, sửa)' },
  { key: 'employees.import', label: 'NV — Import Excel', group: 'admin', desc: 'Cho phép import nhân viên từ file Excel' },
  { key: 'employees.delete', label: 'NV — Xóa', group: 'admin', desc: 'Cho phép xóa nhân viên' },
  { key: 'equipment', label: 'Thiết bị', group: 'admin', desc: 'Quản lý tài sản thiết bị' },
  { key: 'licenses', label: 'License Keys', group: 'admin', desc: 'Quản lý bản quyền phần mềm' },
  { key: 'workflows', label: 'Quy trình', group: 'admin', desc: 'Tạo quy trình phê duyệt' },
  { key: 'salary-admin', label: 'Quản lý lương', group: 'admin', desc: 'Import & xuất phiếu lương' },
  { key: 'reports', label: 'Báo cáo', group: 'admin', desc: 'Xem báo cáo theo phòng ban. Trưởng phòng & Phó phòng chỉ thấy số liệu phòng mình; Admin & phòng IT xem được cả báo cáo tổng (Điều hành, Lương...).' },
  { key: 'todos', label: 'Công việc (Todos)', group: 'support', desc: 'Quản lý công việc cá nhân & phòng ban' },
  { key: 'todos.requires_approval', label: 'Công việc — Cơ chế Chờ duyệt', group: 'support', desc: 'Chỉ áp dụng theo phòng ban đích; mặc định mọi phòng ban đều tắt.' },
  { key: 'tickets', label: 'Tickets', group: 'support', desc: 'Yêu cầu hỗ trợ IT' },
  { key: 'orders', label: 'Trung tâm đơn hàng', group: 'support', desc: 'Cho phép xem danh sách và chi tiết đơn hàng từ hệ thống bán hàng' },
  { key: 'mail', label: 'Mail (Outlook)', group: 'support', desc: 'Cho phép dùng hộp thư Mail: đọc, soạn, gửi, quản lý hộp thư IMAP/SMTP' },
  { key: 'approvals', label: 'Phê duyệt', group: 'support', desc: 'Phê duyệt yêu cầu' },
  { key: 'bookings', label: 'Lịch (Booking)', group: 'support', desc: 'Đặt lịch xe & phòng họp' },
  { key: 'nghiphep', label: 'Nghỉ phép', group: 'support', desc: 'Đăng ký & theo dõi đơn nghỉ phép / việc' },
  { key: 'documents', label: 'Tài liệu', group: 'support', desc: 'Truy cập tài liệu dùng chung' },
  { key: 'salary', label: 'Phiếu lương', group: 'support', desc: 'Xem phiếu lương cá nhân' },
  { key: 'salary-pdf', label: 'Tải PDF lương', group: 'support', desc: 'Cho phép tải PDF phiếu lương' },
  { key: 'dashboard', label: 'Dashboard', group: 'support', desc: 'Quyền truy cập trang Dashboard (Mặc định: Tất cả)' },
  { key: 'announcements', label: 'Tạo thông báo Dashboard', group: 'support', desc: 'Tạo / sửa / xóa thông báo trên Dashboard. Mặc định: Admin & Trưởng phòng. Tick Xem hoặc Sửa để cấp cho nhân viên đặc biệt.' },
  { key: 'password-reset', label: 'Reset mật khẩu', group: 'support', desc: 'Cho phép reset mật khẩu người khác. Mặc định: Admin & Trưởng phòng. Tick Xem hoặc Sửa để cấp cho nhân viên đặc biệt.' },
  { key: 'drawio', label: 'Vẽ sơ đồ (Draw.io)', group: 'support', desc: 'Mặc định ẩn khỏi client. Chỉ admin hoặc user/phòng ban/vai trò được cấp Xem tại đây mới thấy và mở được công cụ vẽ sơ đồ.' },
  { key: 'permission-diagram', label: 'Sơ đồ phân quyền', group: 'admin', desc: 'Mặc định chỉ admin. Cấp Xem để user được vào Cài đặt → Phân quyền → Sơ đồ phân quyền (chỉ xem sơ đồ, không sửa phân quyền).' },
  { key: 'formula-management', label: 'Quản lý Công thức', group: 'admin', desc: 'Mặc định ẩn khỏi client. Cấp Xem để user thấy/mở Quản lý công thức, cấp Sửa để upload, sửa, xóa, kích hoạt/vô hiệu hóa công thức sản xuất.' },
  { key: 'factory-printing', label: 'In Công thức (Nhà máy)', group: 'admin', desc: 'Mặc định ẩn khỏi client. Cấp Xem để user thấy/mở In công thức và in công thức sản xuất từ nhà máy, không chỉnh sửa.' },
]

const ADMIN_MODULES = new Set(MODULES.filter(m => m.group === 'admin').map(m => m.key))

export default function Permissions() {
  const isAdminUser = sessionStorage.getItem('user_role') === 'admin'
  let storedPerms = {}
  try { storedPerms = JSON.parse(sessionStorage.getItem('user_permissions') || '{}') } catch (_) {}
  const canViewDiagram = isAdminUser || !!storedPerms?.['permission-diagram']?.can_view
  const [activeTab, setActiveTab] = useState(() => (!isAdminUser || new URLSearchParams(window.location.search).get('subtab') === 'diagram') ? 'diagram' : 'modules')
  const [saveMsg, setSaveMsg] = useState(null)

  const adminCode = sessionStorage.getItem('user_code') || ''
  const token = sessionStorage.getItem('token') || ''
  const userRole = sessionStorage.getItem('user_role') || ''
  const apiBase = `${getApiBase()}/auth`

  function apiUrl(path, extra = {}) {
    const p = new URLSearchParams({ admin_code: adminCode, token, role: userRole, ...extra })
    return `${apiBase}${path}?${p}`
  }

  return (
    <div className="booking-module" style={{ minHeight: 0, height: '100%' }}>
      <div className="bk-layout">
        <div className="bk-layout-main">
          <div style={{ flex: 1, minHeight: 0, overflow: 'auto', background: 'var(--bk-bg)', padding: '1rem' }}>
            <div className="bk-header" style={{ marginBottom: '0.75rem' }}>
              <Shield size={22} />
              Phân quyền hệ thống
            </div>

            {/* ─── Tabs ─── */}
            <div className="sa-tabs" style={{ marginBottom: '1rem' }}>
              <button className={`sa-tab${activeTab === 'diagram' ? ' active' : ''}`}
                onClick={() => setActiveTab('diagram')}>
                <Users size={16} /> Sơ đồ phân quyền
              </button>
              {isAdminUser && <button className={`sa-tab${activeTab === 'modules' ? ' active' : ''}`}
                onClick={() => setActiveTab('modules')}>
                <Shield size={16} /> Phân quyền Module
              </button>}
              {isAdminUser && <button className={`sa-tab${activeTab === 'documents' ? ' active' : ''}`}
                onClick={() => setActiveTab('documents')}>
                <FolderOpen size={16} /> Chia sẻ Tài liệu
              </button>}
              {isAdminUser && <button className={`sa-tab${activeTab === 'roles' ? ' active' : ''}`}
                onClick={() => setActiveTab('roles')}>
                <Users size={16} /> Vai trò người dùng
              </button>}
              {isAdminUser && <button className={`sa-tab${activeTab === 'desktop' ? ' active' : ''}`}
                onClick={() => setActiveTab('desktop')}>
                <Monitor size={16} /> Vào Desktop PC
              </button>}
            </div>

            {activeTab === 'diagram' && <PermissionDiagramTab apiBase={apiBase} apiUrl={apiUrl} />}
            {isAdminUser && activeTab === 'modules' && <ModulePermissionsTab apiBase={apiBase} apiUrl={apiUrl} saveMsg={saveMsg} setSaveMsg={setSaveMsg} />}
            {isAdminUser && activeTab === 'documents' && <DocumentPermissionsTab saveMsg={saveMsg} setSaveMsg={setSaveMsg} />}
            {isAdminUser && activeTab === 'roles' && <UserRolesTab apiUrl={apiUrl} saveMsg={saveMsg} setSaveMsg={setSaveMsg} />}
            {isAdminUser && activeTab === 'desktop' && <DesktopAccessTab apiUrl={apiUrl} />}
          </div>
        </div>
      </div>
    </div>
  )
}


/* ─── Tab: Sơ đồ phân quyền (mặc định chỉ admin; user được cấp
   quyền Xem 'permission-diagram' trong Phân quyền mới xem được) ─── */
const DIAGRAM_ROLES = [
  { key: 'admin', label: 'Admin', color: '#dc2626' },
  { key: 'head', label: 'Trưởng phòng', color: '#2563eb' },
  { key: 'deputy', label: 'Phó phòng', color: '#0891b2' },
  { key: 'manager', label: 'Cấp quản lý', color: '#7c3aed' },
  { key: 'user', label: 'Nhân viên', color: '#64748b' },
]
// Module ngoài danh sách cấp quyền: mở cho mọi user đăng nhập,
// hoặc khóa cứng admin / theo phòng ban (đối chiếu route trong App.jsx).
const DIAGRAM_EXTRA = [
  { key: 'chat', label: 'Chat', open: true },
  { key: 'bot-demo', label: 'Trợ lý AI', open: true },
  { key: 'cham-cong-gps', label: 'Chấm công GPS', open: true },
  { key: 'attendance', label: 'Chấm công (quản trị)', perm: 'attendance' },
  { key: 'ncud', label: 'Trợ lý NCUD', deptOnly: 'Nghiên cứu ứng dụng' },
  { key: 'wa-records', label: 'TB WhatsApp', adminOnly: true },
  { key: 'zalo-records', label: 'TB Zalo', adminOnly: true },
  { key: 'devices', label: 'Điện thoại NV', adminOnly: true },
  { key: 'settings', label: 'Cài đặt hệ thống', adminOnly: true },
]
function permLevel(mod, roleKey, rolePerms) {
  if (roleKey === 'admin') return 'Quản trị'
  if (mod.adminOnly) return '—'
  if (mod.open) return 'Xem'
  if (mod.deptOnly) return 'Theo phòng'
  const p = (rolePerms?.[roleKey] || {})[mod.perm || mod.key]
  if (p?.can_edit) return 'Sửa'
  if (p?.can_view) return 'Xem'
  return '—'
}
const LEVEL_STYLE = {
  'Quản trị': { bg: '#fef2f2', color: '#dc2626' },
  'Sửa': { bg: '#ecfdf5', color: '#047857' },
  'Xem': { bg: '#eff6ff', color: '#2563eb' },
  'Theo phòng': { bg: '#fffbeb', color: '#b45309' },
  '—': { bg: 'transparent', color: '#cbd5e1' },
}
function PermissionDiagramTab({ apiBase, apiUrl }) {
  const [users, setUsers] = useState([])
  const [departments, setDepartments] = useState([])
  const [rolePerms, setRolePerms] = useState({})
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [deptFilter, setDeptFilter] = useState('all')
  const [selectedUser, setSelectedUser] = useState(null)
  const [userPerms, setUserPerms] = useState(null)
  const isAdmin = sessionStorage.getItem('user_role') === 'admin'
  let diagramPerms = {}
  try { diagramPerms = JSON.parse(sessionStorage.getItem('user_permissions') || '{}') } catch (_) {}
  const canViewDiagram = isAdmin || !!diagramPerms?.['permission-diagram']?.can_view
  const adminCode = sessionStorage.getItem('user_code') || ''
  const token = sessionStorage.getItem('token') || ''
  const role = sessionStorage.getItem('user_role') || ''

  useEffect(() => {
    if (!canViewDiagram) { setLoading(false); return }
    let alive = true
    ;(async () => {
      try {
        const authQRole = new URLSearchParams({ admin_code: adminCode, token, admin_role: role })
        const [uRes, dRes, ...rRes] = await Promise.all([
          fetch(apiUrl('/users')),
          fetch(`${getApiBase()}/employees/departments/list`),
          ...DIAGRAM_ROLES.map(r => fetch(`${apiBase}/permissions/role/${r.key}?${authQRole}`)),
        ])
        if (!alive) return
        if (!uRes.ok) throw new Error('Không tải được danh sách user')
        const uData = await uRes.json(); setUsers(uData.data || [])
        const dData = await dRes.json().catch(() => ({})); setDepartments(dData.data || [])
        const rp = {}
        for (let i = 0; i < DIAGRAM_ROLES.length; i++) {
          const d = await rRes[i].json().catch(() => ({}))
          rp[DIAGRAM_ROLES[i].key] = d.data || {}
        }
        setRolePerms(rp)
      } catch (e) { if (alive) setError(e.message || 'Lỗi tải sơ đồ phân quyền') }
      finally { if (alive) setLoading(false) }
    })()
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function pickUser(u) {
    setSelectedUser(u); setUserPerms(null)
    try {
      const q = new URLSearchParams({ admin_code: adminCode, token, role })
      const res = await fetch(`${apiBase}/permissions/${u.employee_code}?${q}`)
      const d = await res.json()
      if (res.ok) setUserPerms(d)
    } catch (_) {}
  }

  if (!canViewDiagram) return <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--bk-text-muted)' }}>Bạn chưa được cấp quyền xem Sơ đồ phân quyền. Liên hệ quản trị để được phân quyền.</div>
  if (loading) return <div style={{ padding: '2rem', textAlign: 'center' }}><Loader size={20} className="spin" /><div style={{ marginTop: 8 }}>Đang tải quyền thật từ hệ thống…</div></div>
  if (error) return <div style={{ padding: '1rem', color: '#dc2626' }}>{error}</div>

  const counts = {}
  users.forEach(u => { counts[u.role] = (counts[u.role] || 0) + 1 })
  const q = search.trim().toLowerCase()
  const filteredUsers = users.filter(u =>
    (deptFilter === 'all' || (u.department || '') === deptFilter) &&
    (!q || (u.employee_code || '').toLowerCase().includes(q) || (u.full_name || '').toLowerCase().includes(q) || (u.department || '').toLowerCase().includes(q))
  ).slice(0, 60)
  const allMods = [...MODULES, ...DIAGRAM_EXTRA]
  const eff = userPerms?.data || {}
  const effMods = allMods.filter(m => selectedUser?.role === 'admin' || m.open || eff[m.perm || m.key]?.can_view || eff[m.perm || m.key]?.can_edit)

  return (
    <div>
      <p className="pd-intro">
        Quyền thật hiện tại: <strong>{users.length} user</strong> · {departments.length} phòng ban.
        Thứ tự áp dụng: <strong>cá nhân &gt; phòng ban &gt; vai trò</strong>. Admin toàn quyền.
        Trưởng/phó phòng xem báo cáo &amp; duyệt nghỉ phép trong phòng mình.
      </p>
      {/* Sơ đồ vai trò */}
      <div className="pd-roles">
        {DIAGRAM_ROLES.map((r, i) => (
          <React.Fragment key={r.key}>
            <div className={`pd-role-card${i < 2 ? ' pd-role-card--wide' : ''}`} style={{ borderColor: r.color }}>
              <div className="pd-role-label" style={{ color: r.color }}>{r.label}</div>
              <div className="pd-role-count">{counts[r.key] || 0}</div>
              <div className="pd-role-unit">user</div>
            </div>
            {i < DIAGRAM_ROLES.length - 1 && <div className="pd-role-arrow">→</div>}
          </React.Fragment>
        ))}
      </div>
      {/* Ma trận role → module: bảng trên desktop, card trên mobile (CSS ẩn/hiện) */}
      <div className="pd-matrix-cards">
        {allMods.map(m => (
          <div key={m.key} className="pd-module-card">
            <div className="pd-module-name">{m.label}</div>
            <div className="pd-module-levels">
              {DIAGRAM_ROLES.map(r => {
                const lv = permLevel(m, r.key, rolePerms)
                return (
                  <span key={r.key} className="pd-level-chip" style={{ ...LEVEL_STYLE[lv] }}>
                    <span style={{ color: r.color }}>{r.label}</span> · {lv}
                  </span>
                )
              })}
            </div>
          </div>
        ))}
      </div>
      <div className="pd-matrix-table-wrap">
        <table style={{ borderCollapse: 'collapse', width: '100%', minWidth: 720, fontSize: '0.86rem' }}>
          <thead>
            <tr style={{ background: 'var(--bk-surface-hover)' }}>
              <th style={{ textAlign: 'left', padding: '0.6rem 0.8rem' }}>Module</th>
              {DIAGRAM_ROLES.map(r => <th key={r.key} style={{ padding: '0.6rem', color: r.color }}>{r.label}</th>)}
            </tr>
          </thead>
          <tbody>
            {allMods.map(m => (
              <tr key={m.key} style={{ borderTop: '1px solid var(--bk-border)' }}>
                <td style={{ padding: '0.5rem 0.8rem', fontWeight: 600 }}>{m.label}</td>
                {DIAGRAM_ROLES.map(r => {
                  const lv = permLevel(m, r.key, rolePerms)
                  return <td key={r.key} style={{ padding: '0.4rem', textAlign: 'center' }}>
                    <span style={{ ...LEVEL_STYLE[lv], borderRadius: 999, padding: '0.15rem 0.6rem', fontWeight: 700, fontSize: '0.78rem', whiteSpace: 'nowrap' }}>{lv}</span>
                  </td>
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {/* Tìm user / lọc phòng ban */}
      <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap', marginBottom: '0.8rem' }}>
        <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Tìm user theo tên / mã NV / phòng ban…"
          style={{ flex: '2 1 240px', minHeight: 44, borderRadius: 12, border: '1px solid var(--bk-border)', padding: '0 0.8rem', fontSize: 16 }} />
        <select value={deptFilter} onChange={e => setDeptFilter(e.target.value)}
          style={{ flex: '1 1 180px', minHeight: 44, borderRadius: 12, border: '1px solid var(--bk-border)', padding: '0 0.6rem', fontSize: 16 }}>
          <option value="all">Tất cả phòng ban</option>
          {departments.map(d => <option key={d.name} value={d.name}>{d.name}</option>)}
        </select>
      </div>
      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '1rem' }}>
        {filteredUsers.map(u => (
          <button key={u.employee_code} onClick={() => pickUser(u)}
            style={{ minHeight: 44, borderRadius: 12, border: '1px solid var(--bk-border)', padding: '0.4rem 0.7rem', cursor: 'pointer',
              background: selectedUser?.employee_code === u.employee_code ? '#0a5b35' : 'var(--bk-surface)',
              color: selectedUser?.employee_code === u.employee_code ? '#fff' : 'var(--bk-text)', textAlign: 'left' }}>
            <strong>{u.full_name || u.employee_code}</strong>
            <div style={{ fontSize: '0.75rem', opacity: 0.8 }}>{u.employee_code} · {u.department || '—'} · {DIAGRAM_ROLES.find(r => r.key === u.role)?.label || u.role}</div>
          </button>
        ))}
        {filteredUsers.length === 0 && <div style={{ color: 'var(--bk-text-muted)' }}>Không có user khớp bộ lọc.</div>}
      </div>
      {selectedUser && (
        <div style={{ border: '2px solid #0a5b35', borderRadius: 14, padding: '0.9rem' }}>
          <div style={{ fontWeight: 800, marginBottom: '0.5rem' }}>
            {selectedUser.full_name || selectedUser.employee_code} → {DIAGRAM_ROLES.find(r => r.key === selectedUser.role)?.label || selectedUser.role}
            {' → '}{selectedUser.department || 'Chưa gán phòng'} → quyền hiệu lực
          </div>
          {!userPerms && selectedUser.role !== 'admin'
            ? <div>Đang tải quyền hiệu lực…</div>
            : <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
                {effMods.map(m => {
                  const lv = selectedUser.role === 'admin' ? 'Quản trị'
                    : m.open ? 'Xem'
                    : eff[m.perm || m.key]?.can_edit ? 'Sửa' : 'Xem'
                  return <span key={m.key} style={{ ...LEVEL_STYLE[lv], borderRadius: 999, padding: '0.25rem 0.7rem', fontWeight: 700, fontSize: '0.8rem' }}>{m.label}: {lv}</span>
                })}
                {effMods.length === 0 && <span>Chưa được cấp module nào ngoài mặc định.</span>}
              </div>}
        </div>
      )}
    </div>
  )
}

/* ─── Tab 1: Module Permissions ─── */

/* ─── Tab: Vào Desktop PC (whitelist qua /admin khi gate tạm tắt
   desktop đang bật). Admin tìm nhân viên, bật/tắt cho phép — lưu
   server ngay, hiệu lực trong tối đa 10 giây (vòng kiểm tra gate).
   Không đổi role/quyền module của nhân viên. ─── */
function DesktopAccessTab({ apiUrl }) {
  const [users, setUsers] = useState([])
  const [allowed, setAllowed] = useState([])
  const [gateEnabled, setGateEnabled] = useState(null)
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')
  const [busyCode, setBusyCode] = useState('')
  const [msg, setMsg] = useState(null)

  useEffect(() => {
    let alive = true
    ;(async () => {
      try {
        const [uRes, gateRes] = await Promise.all([
          fetch(apiUrl('/users')),
          getDesktopGate().catch(() => null),
        ])
        const uData = await uRes.json().catch(() => ({}))
        if (!alive) return
        if (uRes.ok) setUsers(uData.data || [])
        const gate = gateRes?.data?.data || {}
        setGateEnabled(!!gate.enabled)
        setAllowed(Array.isArray(gate.allowed_user_codes) ? gate.allowed_user_codes.map(String) : [])
      } catch (_) {
        if (alive) setMsg({ type: 'error', text: 'Không tải được danh sách nhân viên / trạng thái Desktop PC.' })
      } finally {
        if (alive) setLoading(false)
      }
    })()
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const norm = v => String(v || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd')
  const q = norm(search.trim())
  const allowedSet = new Set(allowed)
  const visible = users
    .filter(u => u.role !== 'admin')
    .filter(u => !q || norm(u.employee_code).includes(q) || norm(u.full_name).includes(q) || norm(u.department).includes(q))
    .sort((a, b) => (allowedSet.has(String(b.employee_code)) ? 1 : 0) - (allowedSet.has(String(a.employee_code)) ? 1 : 0)
      || String(a.employee_code).localeCompare(String(b.employee_code)))
    .slice(0, 60)

  async function toggle(user) {
    const code = String(user.employee_code)
    const next = allowedSet.has(code) ? allowed.filter(c => c !== code) : [...allowed, code]
    setBusyCode(code); setMsg(null)
    try {
      const res = await saveDesktopWhitelist(next)
      const saved = res.data?.data?.allowed_user_codes
      setAllowed(Array.isArray(saved) ? saved.map(String) : next)
      setMsg({
        type: 'ok',
        text: allowedSet.has(code)
          ? `Đã tắt quyền vào Desktop PC của ${user.full_name || code} (${code}).`
          : `Đã cho phép ${user.full_name || code} (${code}) vào Desktop PC qua noibo.canhdongvang.vn/admin.`,
      })
    } catch (err) {
      setMsg({ type: 'error', text: err?.response?.data?.detail || 'Không lưu được, thử lại sau.' })
    } finally {
      setBusyCode('')
    }
  }

  return (
    <div className="dta-wrap">
      <p className="dta-intro">
        Khi <strong>Tạm tắt giao diện desktop PC</strong> đang bật, nhân viên thường mở máy tính chỉ thấy
        màn hình chờ Error: 503. Nhân viên được bật tại đây đăng nhập qua{' '}
        <strong>noibo.canhdongvang.vn/admin</strong> sẽ vào desktop bình thường như admin —
        không đổi vai trò, không thêm quyền module. Admin luôn vào được.
      </p>
      <div className={`dta-gate${gateEnabled ? ' on' : ''}`}>
        {gateEnabled === null ? 'Đang tải trạng thái Desktop PC…'
          : gateEnabled ? 'Gate đang BẬT — danh sách dưới đây là ngoại lệ được vào desktop.'
          : 'Gate đang TẮT — mọi người vào desktop bình thường, danh sách này áp dụng khi bật gate lại.'}
        <span className="dta-count">Đang cho phép: {allowed.length} nhân viên</span>
      </div>
      {msg && <div className={msg.type === 'ok' ? 'dta-msg ok' : 'dta-msg error'}>{msg.text}</div>}
      <div className="dta-search">
        <Search size={16} />
        <input
          value={search}
          onChange={e => setSearch(e.target.value)}
          placeholder="Tìm theo tên, mã nhân viên, phòng ban…"
          aria-label="Tìm nhân viên"
        />
      </div>
      {loading ? (
        <div className="dta-empty"><Loader size={20} className="spin" /> Đang tải danh sách…</div>
      ) : visible.length === 0 ? (
        <div className="dta-empty">Không thấy nhân viên khớp tìm kiếm.</div>
      ) : (
        <div className="dta-list">
          {visible.map(u => {
            const code = String(u.employee_code)
            const on = allowedSet.has(code)
            return (
              <div key={code} className={`dta-row${on ? ' on' : ''}`}>
                <div className="dta-info">
                  <strong>{u.full_name || code}</strong>
                  <small>{code}{u.department ? ` · ${u.department}` : ''}</small>
                </div>
                <span className={`dta-badge${on ? ' on' : ''}`}>{on ? 'Được vào desktop' : 'Chưa cho phép'}</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={on}
                  aria-label={`Cho phép ${u.full_name || code} vào Desktop PC`}
                  className={`dta-switch${on ? ' on' : ''}`}
                  disabled={busyCode === code}
                  onClick={() => toggle(u)}
                >
                  <span />
                </button>
              </div>
            )
          })}
        </div>
      )}
      {!loading && !q && users.length > 60 && (
        <p className="dta-note">Đang hiện nhân viên được cho phép trước + 60 dòng đầu — gõ tìm kiếm để chọn người khác.</p>
      )}
    </div>
  )
}

function ModulePermissionsTab({ apiBase, apiUrl, saveMsg, setSaveMsg }) {
  const [users, setUsers] = useState([])
  const [departments, setDepartments] = useState([])
  const [loading, setLoading] = useState(true)
  const [targetType, setTargetType] = useState(null)
  const [selectedRole, setSelectedRole] = useState(null)
  const [selectedDept, setSelectedDept] = useState(null)
  const [selectedUser, setSelectedUser] = useState(null)
  const [permissions, setPermissions] = useState({})
  const [rolePermissions, setRolePermissions] = useState({})
  const [deptPermissions, setDeptPermissions] = useState({})
  const [userOverrides, setUserOverrides] = useState({})
  const [dirtyDeptModules, setDirtyDeptModules] = useState([])
  const [permLoading, setPermLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [search, setSearch] = useState('')
  const [filterRole, setFilterRole] = useState('all')
  const [expandedSection, setExpandedSection] = useState('roles')

  const adminCode = sessionStorage.getItem('user_code') || ''
  const token = sessionStorage.getItem('token') || ''
  const role = sessionStorage.getItem('user_role') || ''

  const qp = new URLSearchParams({ admin_code: adminCode, token, role })
  const authQ = `?${qp}`
  const authQRole = new URLSearchParams({ admin_code: adminCode, token, admin_role: role })

  const fetchUsers = useCallback(async () => {
    setLoading(true)
    try {
      const [uRes, dRes] = await Promise.all([
        fetch(apiUrl('/users')),
        fetch(`${getApiBase()}/employees/departments/list`),
      ])
      const uData = await uRes.json()
      const dData = await dRes.json()
      if (uRes.ok) setUsers(uData.data || [])
      if (dRes.ok) setDepartments(dData.data || [])
    } catch (_) {} finally { setLoading(false) }
  }, [apiUrl])

  useEffect(() => { fetchUsers() }, [fetchUsers])

  function buildPermBody(perms) {
    return MODULES.filter(m => targetType === 'department' || m.key !== 'todos.requires_approval').map(m => ({
      module: m.key,
      can_view: !!(perms[m.key]?.can_view),
      can_edit: !!(perms[m.key]?.can_edit),
    }))
  }

  async function selectRole(r) {
    setDirtyDeptModules([])
    setTargetType('role')
    setSelectedRole(r)
    setSelectedDept(null)
    setSelectedUser(null)
    setSaveMsg(null)
    setPermLoading(true)
    try {
      const res = await fetch(`${apiBase}/permissions/role/${r}?${authQRole}`)
      const data = await res.json()
      if (res.ok) setPermissions(data.data || {})
    } catch (_) { setPermissions({}) }
    finally { setPermLoading(false) }
  }

  async function selectDept(dept) {
    setDirtyDeptModules([])
    setTargetType('department')
    setSelectedDept(dept)
    setSelectedRole(null)
    setSelectedUser(null)
    setSaveMsg(null)
    setPermLoading(true)
    try {
      const res = await fetch(`${apiBase}/permissions/department/${encodeURIComponent(dept.name)}?${authQRole}`)
      const data = await res.json()
      if (res.ok) setPermissions(data.data || {})
    } catch (_) { setPermissions({}) }
    finally { setPermLoading(false) }
  }

  async function selectUser(user) {
    setDirtyDeptModules([])
    setTargetType('individual')
    setSelectedUser(user)
    setSelectedRole(null)
    setSelectedDept(null)
    setSaveMsg(null)
    setPermLoading(true)
    try {
      const res = await fetch(`${apiBase}/permissions/${user.employee_code}${authQ}`)
      const data = await res.json()
      if (res.ok) {
        setPermissions(data.data || {})
        setRolePermissions(data.role_permissions || {})
        setDeptPermissions(data.department_permissions || {})
        setUserOverrides(data.user_overrides || {})
      } else {
        setPermissions({})
        setRolePermissions({})
        setDeptPermissions({})
        setUserOverrides({})
      }
    } catch (_) {
      setPermissions({})
      setRolePermissions({})
      setDeptPermissions({})
      setUserOverrides({})
    }
    finally { setPermLoading(false) }
  }

  function togglePerm(moduleKey, field) {
    if (targetType === 'department') {
      setDirtyDeptModules(prev => prev.includes(moduleKey) ? prev : [...prev, moduleKey])
    }
    if (moduleKey === 'todos.requires_approval') {
      setPermissions(prev => {
        const enabled = !!(prev[moduleKey]?.can_view || prev[moduleKey]?.can_edit)
        return { ...prev, [moduleKey]: { can_view: !enabled, can_edit: false } }
      })
      return
    }
    if (targetType === 'individual') {
      const current = permissions[moduleKey] || { can_view: false, can_edit: false }
      const updated = { ...current, [field]: !current[field] }
      if (field === 'can_edit' && updated.can_edit) updated.can_view = true
      if (field === 'can_view' && !updated.can_view) updated.can_edit = false
      setUserOverrides(prev => ({ ...prev, [moduleKey]: updated }))
      setPermissions(prev => ({ ...prev, [moduleKey]: updated }))
    } else {
      setPermissions(prev => {
        const current = prev[moduleKey] || { can_view: false, can_edit: false }
        const updated = { ...current, [field]: !current[field] }
        if (field === 'can_edit' && updated.can_edit) updated.can_view = true
        if (field === 'can_view' && !updated.can_view) updated.can_edit = false
        return { ...prev, [moduleKey]: updated }
      })
    }
  }

  function selectAll(val) {
    if (targetType === 'department') {
      setDirtyDeptModules(MODULES.map(m => m.key))
    }
    const updated = {}
    MODULES.forEach(m => {
      if (targetType !== 'department' && m.key === 'todos.requires_approval') return
      const isA = ADMIN_MODULES.has(m.key)
      updated[m.key] = { can_view: val, can_edit: isA || m.key === 'todos.requires_approval' ? false : val }
    })
    setPermissions(updated)
    if (targetType === 'individual') {
      setUserOverrides(updated)
    }
  }

  async function handleSave() {
    setSaving(true)
    try {
      let url, body
      if (targetType === 'role') {
        url = `${apiBase}/permissions/role/${selectedRole}?${authQRole}`
        body = buildPermBody(permissions)
      } else if (targetType === 'department') {
        url = `${apiBase}/permissions/department/${encodeURIComponent(selectedDept.name)}?${authQRole}`
        body = buildPermBody(permissions).filter(p => dirtyDeptModules.includes(p.module))
      } else {
        url = `${apiBase}/permissions/${selectedUser.employee_code}${authQ}`
        body = Object.entries(userOverrides).map(([k, v]) => ({
          module: k,
          can_view: !!v.can_view,
          can_edit: !!v.can_edit,
        }))
      }
      const res = await fetch(url, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (res.ok) {
        if (targetType === 'department') setDirtyDeptModules([])
        setSaveMsg({ type: 'success', text: 'Đã lưu phân quyền hệ thống thành công' })
        if (targetType === 'individual') {
          const r = await fetch(`${apiBase}/permissions/${selectedUser.employee_code}${authQ}`)
          const data = await r.json()
          if (r.ok) {
            setPermissions(data.data || {})
            setRolePermissions(data.role_permissions || {})
            setDeptPermissions(data.department_permissions || {})
            setUserOverrides(data.user_overrides || {})
          }
        }
      } else {
        const d = await res.json()
        setSaveMsg({ type: 'error', text: d.detail || 'Lỗi khi lưu phân quyền' })
      }
    } catch (err) {
      setSaveMsg({ type: 'error', text: 'Lỗi kết nối máy chủ' })
    } finally { setSaving(false) }
  }

  const filtered = users.filter(u => {
    if (filterRole !== 'all' && u.role !== filterRole) return false
    if (!search) return true
    const q = search.toLowerCase()
    return (u.employee_code || '').toLowerCase().includes(q)
      || (u.full_name || '').toLowerCase().includes(q)
      || (u.department || '').toLowerCase().includes(q)
  })

  const adminMods = MODULES.filter(m => m.group === 'admin')
  const supportMods = MODULES.filter(m => m.group === 'support')

  const roleList = [
    { key: 'admin', label: 'Admin', color: '#dc2626' },
    { key: 'head', label: 'Trưởng phòng', color: '#2563eb' },
    { key: 'deputy', label: 'Phó phòng', color: '#0891b2' },
    { key: 'manager', label: 'Cấp quản lý', color: '#7c3aed' },
    { key: 'user', label: 'Nhân viên', color: '#64748b' },
  ]

  return (
    <div style={{ display: 'flex', gap: '1.25rem', flexWrap: 'wrap' }}>
      {/* ── Left Sidebar ── */}
      <div className="bk-card" style={{ padding: '0.75rem', flex: '1 1 300px', minWidth: 260, maxWidth: 400 }}>
        {loading ? (
          <div style={{ padding: '2rem 0', textAlign: 'center', color: 'var(--bk-text-muted)' }}>
            <Loader size={20} className="spin" />
            <div style={{ fontSize: '0.85rem', marginTop: '0.5rem' }}>Đang tải danh sách...</div>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', maxHeight: '520px', overflowY: 'auto' }}>
            {/* ── Roles ── */}
            <div>
              <div onClick={() => setExpandedSection(expandedSection === 'roles' ? null : 'roles')}
                style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', padding: '0.4rem 0.5rem', cursor: 'pointer', borderRadius: 'var(--bk-radius-sm)', fontWeight: 700, fontSize: '0.82rem', color: 'var(--bk-text-secondary)', background: 'var(--bk-surface-hover)' }}>
                <Shield size={14} />
                <span style={{ flex: 1 }}>Vai trò</span>
                <ChevronDown size={14} style={{ transform: expandedSection === 'roles' ? 'rotate(180deg)' : '', transition: 'transform 0.15s' }} />
              </div>
              {expandedSection === 'roles' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.2rem', marginTop: '0.25rem', paddingLeft: '0.25rem' }}>
                  {roleList.map(r => (
                    <div key={r.key} onClick={() => selectRole(r.key)}
                      style={{
                        display: 'flex', alignItems: 'center', gap: '0.45rem', padding: '0.45rem 0.6rem',
                        borderRadius: 'var(--bk-radius-sm)', cursor: 'pointer', fontSize: '0.82rem',
                        background: selectedRole === r.key && targetType === 'role' ? 'var(--bk-primary)' : 'var(--bk-surface-hover)',
                        color: selectedRole === r.key && targetType === 'role' ? '#fff' : 'var(--bk-text)',
                      }}>
                      <div style={{ width: 8, height: 8, borderRadius: '50%', background: r.color, flexShrink: 0 }} />
                      <span style={{ fontWeight: 600 }}>{r.label}</span>
                      <span style={{ marginLeft: 'auto', fontSize: '0.7rem', opacity: 0.6 }}>{r.key}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* ── Departments ── */}
            <div>
              <div onClick={() => setExpandedSection(expandedSection === 'departments' ? null : 'departments')}
                style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', padding: '0.4rem 0.5rem', cursor: 'pointer', borderRadius: 'var(--bk-radius-sm)', fontWeight: 700, fontSize: '0.82rem', color: 'var(--bk-text-secondary)', background: 'var(--bk-surface-hover)' }}>
                <Building size={14} />
                <span style={{ flex: 1 }}>Phòng ban</span>
                <ChevronDown size={14} style={{ transform: expandedSection === 'departments' ? 'rotate(180deg)' : '', transition: 'transform 0.15s' }} />
              </div>
              {expandedSection === 'departments' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.2rem', marginTop: '0.25rem', paddingLeft: '0.25rem' }}>
                  {departments.length === 0 ? (
                    <div style={{ padding: '0.5rem', fontSize: '0.78rem', color: 'var(--bk-text-muted)', textAlign: 'center' }}>Không có phòng ban</div>
                  ) : departments.map(d => (
                    <div key={d.name} onClick={() => selectDept(d)}
                      style={{
                        display: 'flex', alignItems: 'center', gap: '0.45rem', padding: '0.45rem 0.6rem',
                        borderRadius: 'var(--bk-radius-sm)', cursor: 'pointer', fontSize: '0.82rem',
                        background: selectedDept?.name === d.name && targetType === 'department' ? 'var(--bk-primary)' : 'var(--bk-surface-hover)',
                        color: selectedDept?.name === d.name && targetType === 'department' ? '#fff' : 'var(--bk-text)',
                      }}>
                      <Building size={14} style={{ flexShrink: 0, opacity: 0.6 }} />
                      <span style={{ fontWeight: 600 }}>{d.name}</span>
                      <span style={{ marginLeft: 'auto', fontSize: '0.68rem', opacity: 0.6 }}>{d.emp_count || 0}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* ── Individuals ── */}
            <div>
              <div onClick={() => setExpandedSection(expandedSection === 'individuals' ? null : 'individuals')}
                style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', padding: '0.4rem 0.5rem', cursor: 'pointer', borderRadius: 'var(--bk-radius-sm)', fontWeight: 700, fontSize: '0.82rem', color: 'var(--bk-text-secondary)', background: 'var(--bk-surface-hover)' }}>
                <User size={14} />
                <span style={{ flex: 1 }}>Cá nhân</span>
                <ChevronDown size={14} style={{ transform: expandedSection === 'individuals' ? 'rotate(180deg)' : '', transition: 'transform 0.15s' }} />
              </div>
              {expandedSection === 'individuals' && (
                <>
                  <div style={{ display: 'flex', gap: '0.35rem', marginTop: '0.25rem', marginBottom: '0.3rem' }}>
                    <div style={{ flex: 1, position: 'relative' }}>
                      <Search size={13} style={{ position: 'absolute', left: '0.45rem', top: '50%', transform: 'translateY(-50%)', color: 'var(--bk-text-muted)' }} />
                      <input className="bk-form-input" placeholder="Tìm kiếm..." value={search}
                        onChange={e => setSearch(e.target.value)}
                        style={{ paddingLeft: '1.5rem', height: '30px', fontSize: '0.78rem' }} />
                    </div>
                    <select value={filterRole} onChange={e => setFilterRole(e.target.value)}
                      className="bk-form-input" style={{ width: 'auto', height: '30px', fontSize: '0.75rem' }}>
                      <option value="all">All</option>
                      <option value="admin">Admin</option>
                      <option value="head">TP</option>
                      <option value="user">NV</option>
                    </select>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.2rem', paddingLeft: '0.25rem' }}>
                    {filtered.length === 0 ? (
                      <div style={{ padding: '0.5rem', fontSize: '0.78rem', color: 'var(--bk-text-muted)', textAlign: 'center' }}>Không tìm thấy</div>
                    ) : filtered.map(u => (
                      <div key={u.employee_code} onClick={() => selectUser(u)}
                        style={{
                          display: 'flex', alignItems: 'center', gap: '0.45rem', padding: '0.45rem 0.6rem',
                          borderRadius: 'var(--bk-radius-sm)', cursor: 'pointer',
                          background: selectedUser?.employee_code === u.employee_code && targetType === 'individual' ? 'var(--bk-primary)' : 'var(--bk-surface-hover)',
                          color: selectedUser?.employee_code === u.employee_code && targetType === 'individual' ? '#fff' : 'var(--bk-text)',
                        }}>
                        <User size={14} style={{ flexShrink: 0, opacity: 0.6 }} />
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontWeight: 600, fontSize: '0.8rem', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {u.full_name || u.employee_code}
                          </div>
                          <div style={{ fontSize: '0.7rem', opacity: 0.6, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {u.employee_code} · {u.department || '—'}
                          </div>
                        </div>
                        <span style={{
                          fontSize: '0.65rem', fontWeight: 600, padding: '0.1rem 0.4rem', borderRadius: '99px',
                          background: selectedUser?.employee_code === u.employee_code && targetType === 'individual' ? 'rgba(255,255,255,0.2)' : 'var(--bk-surface)',
                          color: selectedUser?.employee_code === u.employee_code && targetType === 'individual' ? '#fff' : 'var(--bk-text-muted)',
                          flexShrink: 0,
                        }}>
                          {u.role === 'admin' ? 'Admin' : u.role === 'head' ? 'TP' : 'NV'}
                        </span>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>
          </div>
        )}
      </div>

      {/* ── Right Panel ── */}
      <div className="bk-card" style={{ padding: '1.25rem', flex: '1 1 520px', minWidth: 340 }}>
        {!targetType ? (
          <div style={{ padding: '2rem 0', textAlign: 'center', color: 'var(--bk-text-muted)', fontSize: '0.9rem' }}>
            <Shield size={40} style={{ marginBottom: '0.75rem', opacity: 0.4 }} />
            <div>Chọn Vai trò, Phòng ban hoặc Cá nhân để phân quyền</div>
          </div>
        ) : permLoading ? (
          <div style={{ padding: '2rem 0', textAlign: 'center' }}>
            <Loader size={24} className="spin" style={{ marginBottom: '0.5rem' }} />
            <div style={{ fontSize: '0.85rem', color: 'var(--bk-text-muted)' }}>Đang tải dữ liệu phân quyền...</div>
          </div>
        ) : (
          <>
            {/* ── Header ── */}
            <div style={{ marginBottom: '1rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem' }}>
              <div>
                {targetType === 'role' && (
                  <>
                    <div style={{ fontWeight: 700, fontSize: '1rem', color: 'var(--bk-text)', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                      <Shield size={16} />
                      {roleList.find(r => r.key === selectedRole)?.label}
                    </div>
                    <div style={{ fontSize: '0.82rem', color: 'var(--bk-text-secondary)', marginTop: '0.15rem' }}>
                      Phân quyền mặc định cho tất cả {roleList.find(r => r.key === selectedRole)?.label}
                    </div>
                  </>
                )}
                {targetType === 'department' && (
                  <>
                    <div style={{ fontWeight: 700, fontSize: '1rem', color: 'var(--bk-text)', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                      <Building size={16} />
                      {selectedDept?.name}
                    </div>
                    <div style={{ fontSize: '0.82rem', color: 'var(--bk-text-secondary)', marginTop: '0.15rem' }}>
                      Phân quyền cho phòng ban · {selectedDept?.head_name ? `TP: ${selectedDept.head_name}` : ''}
                    </div>
                  </>
                )}
                {targetType === 'individual' && (
                  <div>
                    <div style={{ fontWeight: 700, fontSize: '1rem', color: 'var(--bk-text)' }}>
                      {selectedUser.full_name || selectedUser.employee_code}
                    </div>
                    <div style={{ fontSize: '0.82rem', color: 'var(--bk-text-secondary)', marginTop: '0.15rem', display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                      <span>{selectedUser.employee_code} · {selectedUser.department || '—'}</span>
                      <span style={{ padding: '0.15rem 0.45rem', borderRadius: '99px', background: 'var(--bk-surface)', fontSize: '0.7rem', fontWeight: 600 }}>
                        {selectedUser.role === 'admin' ? 'Admin' : selectedUser.role === 'head' ? 'Trưởng phòng' : selectedUser.role === 'deputy' ? 'Phó phòng' : selectedUser.role === 'manager' ? 'Cấp quản lý' : 'Nhân viên'}
                      </span>
                    </div>
                  </div>
                )}
              </div>

              {/* Nút chọn nhanh */}
              <div style={{ display: 'flex', gap: '0.4rem' }}>
                <button type="button" onClick={() => selectAll(true)}
                  style={{ display: 'flex', alignItems: 'center', gap: '0.2rem', padding: '0.3rem 0.5rem', borderRadius: '4px', border: '1px solid var(--bk-border)', background: 'var(--bk-surface)', fontSize: '0.75rem', cursor: 'pointer', color: 'var(--bk-text)' }}>
                  <CheckSquare size={13} /> Chọn tất cả
                </button>
                <button type="button" onClick={() => selectAll(false)}
                  style={{ display: 'flex', alignItems: 'center', gap: '0.2rem', padding: '0.3rem 0.5rem', borderRadius: '4px', border: '1px solid var(--bk-border)', background: 'var(--bk-surface)', fontSize: '0.75rem', cursor: 'pointer', color: 'var(--bk-text)' }}>
                  <Square size={13} /> Bỏ chọn tất cả
                </button>
              </div>
            </div>

            {/* ── Permission grid: Admin mods ── */}
            <div style={{ marginBottom: '1rem' }}>
              <h4 style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--bk-danger)', margin: '0 0 0.5rem', display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                <Shield size={14} /> Quản trị
              </h4>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: '0.4rem' }}>
                {adminMods.map(m => (
                  <ModulePermCard key={m.key} mod={m} permissions={permissions}
                    togglePerm={togglePerm} targetType={targetType}
                    rolePerms={rolePermissions} deptPerms={deptPermissions}
                    userOverrides={userOverrides} selectedUser={selectedUser} />
                ))}
              </div>
            </div>

            {/* ── Permission grid: Support mods ── */}
            <div style={{ marginBottom: '1rem' }}>
              <h4 style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--bk-primary)', margin: '0 0 0.5rem', display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                <BookOpen size={14} /> Nghiệp vụ
              </h4>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: '0.4rem' }}>
                {supportMods.filter(m => targetType === 'department' || m.key !== 'todos.requires_approval').map(m => (
                  <ModulePermCard key={m.key} mod={m} permissions={permissions}
                    togglePerm={togglePerm} targetType={targetType}
                    rolePerms={rolePermissions} deptPerms={deptPermissions}
                    userOverrides={userOverrides} selectedUser={selectedUser} />
                ))}
              </div>
            </div>

            {saveMsg && (
              <div style={{
                marginTop: '0.5rem', padding: '0.5rem 0.75rem', borderRadius: 'var(--bk-radius-sm)',
                fontSize: '0.85rem',
                background: saveMsg.type === 'success' ? '#f0fdf4' : '#fef2f2',
                border: `1px solid ${saveMsg.type === 'success' ? '#bbf7d0' : '#fecaca'}`,
                color: saveMsg.type === 'success' ? 'var(--bk-success)' : 'var(--bk-danger)',
                display: 'flex', alignItems: 'center', gap: '0.4rem',
              }}>
                {saveMsg.type === 'success' ? <Check size={14} /> : <X size={14} />}
                {saveMsg.text}
              </div>
            )}

            <button className="bk-btn bk-btn-primary"
              style={{ marginTop: '0.75rem', width: '100%', height: '36px' }}
              onClick={handleSave} disabled={saving || (targetType === 'department' && dirtyDeptModules.length === 0)}>
              {saving ? <><Loader size={16} className="spin" /> Đang lưu...</> : <><Save size={16} /> Lưu phân quyền</>}
            </button>
          </>
        )}
      </div>
    </div>
  )
}

function ModulePermCard({ mod, permissions, togglePerm, targetType, rolePerms, deptPerms, userOverrides, selectedUser }) {
  const perm = permissions[mod.key] || { can_view: false, can_edit: false }
  const isAdminMod = ADMIN_MODULES.has(mod.key)

  const rp = rolePerms?.[mod.key]
  const dp = deptPerms?.[mod.key]
  const up = userOverrides?.[mod.key]

  let inheritBadge = null
  if (targetType === 'individual' && selectedUser) {
    if (up) {
      inheritBadge = { label: 'Ghi đè', color: '#7c3aed', bg: '#f5f3ff' }
    } else if (dp) {
      inheritBadge = { label: `PB: ${selectedUser.department || ''}`, color: '#2563eb', bg: '#eff6ff' }
    } else if (rp) {
      inheritBadge = { label: `Role: ${selectedUser.role || ''}`, color: '#64748b', bg: '#f1f5f9' }
    }
  }

  return (
    <div style={{
      padding: '0.5rem 0.65rem',
      background: 'var(--bk-surface-hover)',
      borderRadius: 'var(--bk-radius-sm)',
      border: '1px solid var(--bk-border)',
      position: 'relative',
    }}>
      <div style={{ fontWeight: 600, fontSize: '0.8rem', marginBottom: '0.35rem', color: 'var(--bk-text)', display: 'flex', alignItems: 'center', gap: '0.3rem', flexWrap: 'wrap' }}>
        {mod.label}
        {inheritBadge && (
          <span style={{
            fontSize: '0.6rem', padding: '0.05rem 0.35rem', borderRadius: '99px',
            background: inheritBadge.bg, color: inheritBadge.color, fontWeight: 600,
            whiteSpace: 'nowrap',
          }}>{inheritBadge.label}</span>
        )}
      </div>
      {mod.desc && (
        <div style={{ fontSize: '0.68rem', color: 'var(--bk-text-muted)', marginBottom: '0.35rem', lineHeight: 1.35 }}>
          {mod.desc}
        </div>
      )}
      {mod.key === 'todos.requires_approval' ? (
        <label style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.78rem', cursor: 'pointer', color: 'var(--bk-text-secondary)' }}>
          <input type="checkbox" checked={!!(perm.can_view || perm.can_edit)}
            onChange={() => togglePerm(mod.key, 'can_view')}
            style={{ accentColor: 'var(--bk-primary)' }} />
          Bật chờ duyệt
        </label>
      ) : (
      <div style={{ display: 'flex', gap: '0.65rem', alignItems: 'center' }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: '0.25rem', fontSize: '0.78rem', cursor: 'pointer', color: 'var(--bk-text-secondary)' }}>
          <input type="checkbox" checked={!!perm.can_view}
            onChange={() => togglePerm(mod.key, 'can_view')}
            style={{ accentColor: 'var(--bk-primary)' }} />
          Xem
        </label>
        <label style={{ display: 'flex', alignItems: 'center', gap: '0.25rem', fontSize: '0.78rem', cursor: 'pointer',
          color: isAdminMod && targetType === 'role' ? 'var(--bk-text-muted)' : 'var(--bk-text-secondary)' }}>
          <input type="checkbox" checked={!!perm.can_edit}
            onChange={() => togglePerm(mod.key, 'can_edit')}
            style={{ accentColor: 'var(--bk-primary)' }}
            disabled={isAdminMod && targetType === 'role'} />
          Sửa
        </label>
      </div>
      )}
    </div>
  )
}

/* ─── Tab 2 & 3 Giữ Nguyên Logic Chuẩn ─── */

function PermissionRow({ title, subtitle, icon: Icon, isExpanded, onToggle, onDelete, values = {}, inheritedState = {}, onChange, isGlobal }) {
  const allKeys = [...Object.keys(PERM_LABELS), ...Object.keys(EXTRA_PERMS)]

  return (
    <div className={`pq-row${isExpanded ? ' open' : ''}`}>
      <div className="pq-row-header" onClick={onToggle}>
        <div className="pq-row-icon"><Icon size={16} /></div>
        <div className="pq-row-info">
          <div className="pq-row-title">
            {title}
            {isGlobal && <span className="pq-badge-global">Đã cấp quyền</span>}
          </div>
          {subtitle && <div className="pq-row-subtitle">{subtitle}</div>}
        </div>
        {onDelete && (
          <div className="pq-row-actions">
            <button className="pq-icon-btn" title="Xóa quyền" onClick={(e) => { e.stopPropagation(); onDelete() }}>
              <Trash2 size={14} />
            </button>
          </div>
        )}
        <ChevronDown size={16} className={`pq-chevron${isExpanded ? ' open' : ''}`} />
      </div>

      {isExpanded && (
        <div className="pq-row-body">
          <div className="pq-perm-grid">
            {allKeys.map(k => {
              const info = ALL_PERM_INFO[k]
              const isInherited = Boolean(inheritedState[k])
              const isChecked = Boolean(values[k]) || isInherited

              return (
                <label key={k} title={info.desc}
                  className={`pq-perm-item${isChecked ? ' on' : ''}${isInherited ? ' inherited' : ''}`}>
                  <input
                    type="checkbox"
                    checked={isChecked}
                    disabled={isInherited}
                    onChange={() => !isInherited && onChange(k)}
                  />
                  {info.label}
                  {isInherited && <span className="pq-badge-inherited">Kế thừa</span>}
                </label>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}

function DocumentPermissionsTab({ saveMsg, setSaveMsg }) {
  const [storages, setStorages] = useState([])
  const [selectedStorage, setSelectedStorage] = useState(null)
  const [permissions, setPermissions] = useState([])
  const [departments, setDepartments] = useState([])
  const [loading, setLoading] = useState(true)
  const [permLoading, setPermLoading] = useState(false)

  const [everyonePerms, setEveryonePerms] = useState({ can_read: true, allow_download: true })
  const [everyoneExists, setEveryoneExists] = useState(false)

  const [deptSearch, setDeptSearch] = useState('')
  const [newDept, setNewDept] = useState('')
  const [deptPerms, setDeptPerms] = useState({ can_read: true, allow_download: true })
  const [saving, setSaving] = useState(false)
  const [expandedPerm, setExpandedPerm] = useState(null)
  const [showAddDept, setShowAddDept] = useState(false)
  const [showAddUser, setShowAddUser] = useState(false)

  const [users, setUsers] = useState([])
  const [userSearch, setUserSearch] = useState('')
  const [selectedEmployee, setSelectedEmployee] = useState('')
  const [userPerms, setUserPerms] = useState({ can_read: true, can_upload: true, allow_download: true })

  const userCode = sessionStorage.getItem('user_code') || ''
  const token = sessionStorage.getItem('token') || ''
  const role = sessionStorage.getItem('user_role') || ''
  const adminCode = userCode

  function apiParams() {
    return new URLSearchParams({ admin_code: adminCode, token, role })
  }

  useEffect(() => {
    Promise.all([
      fetch(`${getApiBase()}/documents/config?user_code=${userCode}&user_role=${role}`).then(r => r.json()),
      fetch(`${getApiBase()}/documents/departments`).then(r => r.json()),
      fetch(`${getApiBase()}/auth/users?${apiParams()}`).then(r => r.json()),
    ]).then(([sRes, dRes, uRes]) => {
      if (sRes.data) setStorages(sRes.data)
      if (dRes.data) setDepartments(dRes.data)
      if (uRes.data) setUsers(uRes.data)
    }).catch(() => {}).finally(() => setLoading(false))
  }, [userCode, role])

  async function loadPermissions(storageId) {
    setPermLoading(true)
    try {
      const res = await fetch(`${getApiBase()}/documents/permissions/${storageId}?${apiParams()}`)
      const data = await res.json()
      setPermissions(data.data || [])
    } catch (_) { setPermissions([]) }
    finally { setPermLoading(false) }
  }

  function selectStorage(s) {
    setSelectedStorage(s)
    setEveryoneExists(false)
    setEveryonePerms({ can_read: true, allow_download: true })
    setDeptSearch('')
    setNewDept('')
    setDeptPerms({ can_read: true, allow_download: true })
    setUserSearch('')
    setSelectedEmployee('')
    setUserPerms({ can_read: true, can_upload: true, allow_download: true })
    loadPermissions(s.id)
  }

  useEffect(() => {
    const everyone = permissions.find(p => p.target_type === 'EVERYONE')
    if (everyone) {
      setEveryoneExists(true)
      setEveryonePerms({
        can_read: Boolean(everyone.can_read),
        can_write: Boolean(everyone.can_write),
        can_edit: Boolean(everyone.can_edit),
        can_delete: Boolean(everyone.can_delete),
        allow_download: Boolean(everyone.allow_download),
        can_reshare: Boolean(everyone.can_reshare),
        can_upload: Boolean(everyone.can_upload),
      })
    } else {
      setEveryoneExists(false)
      setEveryonePerms({ can_read: true, allow_download: true })
    }
  }, [permissions])

  const deptPermsList = permissions.filter(p => p.target_type === 'DEPARTMENT' && !p.role && !p.employee_code)
  const userPermsList = permissions.filter(p => p.target_type === 'USER' || (p.employee_code && !p.role))
  const rolePermsList = permissions.filter(p => p.role && !p.employee_code)
  const usedDepts = new Set(deptPermsList.map(p => p.department))
  const availDepts = departments.filter(d => !usedDepts.has(d.name))
    .filter(d => !deptSearch || d.name.toLowerCase().includes(deptSearch.toLowerCase()))
  const usedUsers = new Set(userPermsList.map(p => p.employee_code))
  const availUsers = users.filter(u => !usedUsers.has(u.employee_code))
    .filter(u => !userSearch
      || (u.full_name || '').toLowerCase().includes(userSearch.toLowerCase())
      || (u.employee_code || '').toLowerCase().includes(userSearch.toLowerCase()))

  async function saveEveryone() {
    if (!selectedStorage) return
    setSaving(true)
    try {
      const body = {
        storage_id: selectedStorage.id,
        folder_path: '/',
        target_type: 'EVERYONE',
        can_read: Boolean(everyonePerms.can_read),
        can_write: Boolean(everyonePerms.can_write),
        can_edit: Boolean(everyonePerms.can_edit),
        can_delete: Boolean(everyonePerms.can_delete),
        allow_download: Boolean(everyonePerms.allow_download),
        can_reshare: Boolean(everyonePerms.can_reshare),
        can_upload: Boolean(everyonePerms.can_upload),
      }
      const res = await fetch(`${getApiBase()}/documents/permissions/share?${apiParams()}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (res.ok) {
        setSaveMsg({ type: 'success', text: 'Đã cập nhật quyền cho Tất cả nhân viên' })
        await loadPermissions(selectedStorage.id)
      } else {
        const d = await res.json().catch(() => ({}))
        setSaveMsg({ type: 'error', text: d.detail || d.message || 'Lỗi máy chủ' })
      }
    } catch (err) { setSaveMsg({ type: 'error', text: `Lỗi kết nối: ${err.message}` }) }
    finally { setSaving(false) }
  }

  async function addDepartmentPerm() {
    if (!newDept || !selectedStorage) return
    setSaving(true)
    try {
      const body = {
        storage_id: selectedStorage.id,
        folder_path: '/',
        target_type: 'DEPARTMENT',
        department: newDept,
        ...deptPerms,
      }
      const res = await fetch(`${getApiBase()}/documents/permissions/share?${apiParams()}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (res.ok) {
        setSaveMsg({ type: 'success', text: `Đã cập nhật quyền cho ${newDept}` })
        loadPermissions(selectedStorage.id)
        setNewDept('')
        setDeptSearch('')
        setDeptPerms({ can_read: true, allow_download: true })
      } else {
        const d = await res.json().catch(() => ({}))
        setSaveMsg({ type: 'error', text: d.detail || d.message || 'Lỗi máy chủ' })
      }
    } catch (err) { setSaveMsg({ type: 'error', text: `Lỗi kết nối: ${err.message}` }) }
    finally { setSaving(false) }
  }

  async function addUserPerm() {
    if (!selectedEmployee || !selectedStorage) return
    setSaving(true)
    try {
      const body = {
        storage_id: selectedStorage.id,
        folder_path: '/',
        target_type: 'USER',
        employee_code: selectedEmployee,
        ...userPerms,
      }
      const res = await fetch(`${getApiBase()}/documents/permissions/share?${apiParams()}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (res.ok) {
        const u = users.find(x => x.employee_code === selectedEmployee)
        setSaveMsg({ type: 'success', text: `Đã cấp quyền cho ${u?.full_name || selectedEmployee}` })
        loadPermissions(selectedStorage.id)
        setUserSearch('')
        setSelectedEmployee('')
        setUserPerms({ can_read: true, can_upload: true, allow_download: true })
      } else {
        const d = await res.json().catch(() => ({}))
        setSaveMsg({ type: 'error', text: d.detail || d.message || 'Lỗi máy chủ' })
      }
    } catch (err) { setSaveMsg({ type: 'error', text: `Lỗi kết nối: ${err.message}` }) }
    finally { setSaving(false) }
  }

  async function updateDeptPerm(perm, field) {
    const newVal = !perm[field]
    try {
      const res = await fetch(`${getApiBase()}/documents/permissions/${perm.id}?${apiParams()}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ [field]: newVal }),
      })
      if (!res.ok) {
        const d = await res.json().catch(() => ({}))
        setSaveMsg({ type: 'error', text: d.detail || d.message || 'Lỗi cập nhật quyền' })
      }
      loadPermissions(selectedStorage.id)
    } catch (err) { setSaveMsg({ type: 'error', text: `Lỗi kết nối: ${err.message}` }) }
  }

  async function removePerm(permId) {
    if (!window.confirm('Xóa quyền này?')) return
    try {
      const res = await fetch(`${getApiBase()}/documents/permissions/${permId}?${apiParams()}`, { method: 'DELETE' })
      if (!res.ok) {
        const d = await res.json().catch(() => ({}))
        setSaveMsg({ type: 'error', text: d.detail || d.message || 'Lỗi xóa quyền' })
      }
      loadPermissions(selectedStorage.id)
    } catch (err) { setSaveMsg({ type: 'error', text: `Lỗi kết nối: ${err.message}` }) }
  }

  if (loading) {
    return <div className="pq-loading"><Loader size={20} className="spin" /></div>
  }

  const everyoneRow = permissions.find(p => p.target_type === 'EVERYONE')

  return (
    <div className="pq-wrap">
      <div className="pq-sidebar">
        <div className="pq-card">
          <div className="pq-card-title"><FolderOpen size={16} className="pq-accent" /> Kho tài liệu</div>
          {storages.length === 0 ? (
            <div className="pq-empty">Chưa có cấu hình lưu trữ</div>
          ) : (
            (() => {
              const accessibleStorages = storages.filter(s => {
                if (role === 'admin' || role === 'head') return true
                return permissions.some(p => p.storage_id === s.id && p.can_read)
              })
              return accessibleStorages.length === 0 ? (
                <div className="pq-empty danger">Bạn chưa được cấp quyền truy cập tài liệu nào.</div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
                  {accessibleStorages.map(s => (
                    <div key={s.id} onClick={() => selectStorage(s)}
                      className={`pq-storage-item${selectedStorage?.id === s.id ? ' active' : ''}`}>
                      <Building size={16} className="pq-icon" />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="pq-name">{s.name}</div>
                        <div className="pq-sub">{s.type?.toUpperCase()} · {s.host || '—'}</div>
                      </div>
                    </div>
                  ))}
                </div>
              )
            })()
          )}
        </div>
      </div>

      <div className="pq-main">
        <div className="pq-card">
          {!selectedStorage ? (
            <div className="pq-empty" style={{ padding: '2rem 0' }}>
              <FolderOpen size={40} style={{ marginBottom: '0.75rem', opacity: 0.4, display: 'block', marginLeft: 'auto', marginRight: 'auto' }} />
              <div>Chọn kho tài liệu để quản lý quyền chia sẻ</div>
            </div>
          ) : permLoading ? (
            <div className="pq-loading"><Loader size={20} className="spin" /></div>
          ) : (
            <>
              <div className="pq-header-title">
                <Building size={16} className="pq-accent" />
                {selectedStorage.name}
                <span className="pq-muted">· {selectedStorage.type?.toUpperCase()}</span>
              </div>

              {/* ─── KHỐI 1: TẤT CẢ NHÂN VIÊN ─── */}
              <div className="pq-section-title"><Shield size={15} className="pq-accent" /> Cấp quyền toàn cục</div>
              <PermissionRow
                title="Tất cả nhân viên"
                subtitle="Mọi nhân viên nội bộ đều được hưởng các quyền này"
                icon={Users}
                isGlobal={everyoneExists}
                isExpanded={expandedPerm === 'everyone'}
                onToggle={() => setExpandedPerm(expandedPerm === 'everyone' ? null : 'everyone')}
                onDelete={everyoneExists ? () => removePerm(everyoneRow?.id) : null}
                values={everyonePerms}
                inheritedState={{}}
                onChange={k => setEveryonePerms(p => ({ ...p, [k]: !p[k] }))}
              />
              {expandedPerm === 'everyone' && (
                <div className="pq-add-btn-row">
                  <button className="pq-btn pq-btn-primary" onClick={saveEveryone} disabled={saving}>
                    {saving ? <Loader size={13} className="spin" /> : <Save size={13} />}
                    {everyoneExists ? 'Cập nhật quyền' : 'Áp dụng cho hệ thống'}
                  </button>
                </div>
              )}

              <hr className="pq-divider" />

              {/* ─── KHỐI 2: PHÒNG BAN ─── */}
              <div className="pq-toolbar">
                <div className="pq-section-title" style={{ margin: 0 }}><Building size={15} className="pq-accent" /> Phòng ban được chia sẻ</div>
                <button className="pq-btn pq-btn-ghost" onClick={() => setShowAddDept(v => !v)}>
                  <Plus size={14} /> Thêm phòng ban
                </button>
              </div>

              {showAddDept && (
                <div className="pq-add-box">
                  <div className="pq-form-row">
                    <div className="pq-input-wrap">
                      <Search size={13} className="pq-search-ic" />
                      <input className="pq-input" style={{ paddingLeft: '1.6rem' }} placeholder="Tìm phòng ban..."
                        value={deptSearch} onChange={e => setDeptSearch(e.target.value)} />
                    </div>
                    <select className="pq-select" value={newDept} onChange={e => setNewDept(e.target.value)}>
                      <option value="">Chọn phòng ban...</option>
                      {deptSearch && !availDepts.find(d => d.name === deptSearch) && (
                        <option value={deptSearch}>+ Thêm "{deptSearch}"</option>
                      )}
                      {availDepts.map(d => <option key={d.id || d.name} value={d.name}>{d.name}</option>)}
                    </select>
                  </div>
                  <PermissionRow
                    title="Quyền mặc định"
                    icon={Building}
                    isExpanded
                    onToggle={() => {}}
                    onDelete={null}
                    values={deptPerms}
                    inheritedState={{}}
                    onChange={k => setDeptPerms(p => ({ ...p, [k]: !p[k] }))}
                  />
                  <div className="pq-add-btn-row">
                    <button className="pq-btn pq-btn-primary" onClick={addDepartmentPerm} disabled={!newDept || saving}>
                      {saving ? <Loader size={13} className="spin" /> : <Plus size={13} />}
                      Thêm
                    </button>
                  </div>
                </div>
              )}

              {deptPermsList.length === 0 ? (
                <div className="pq-empty-state">Chưa có phòng ban nào được cấp quyền</div>
              ) : (
                deptPermsList.map(p => {
                  const inherited = resolveEffectivePermissions(everyonePerms, null, toPermObject(p)).inheritedFrom
                  return (
                    <PermissionRow
                      key={p.id}
                      title={p.department_name || p.department}
                      subtitle={p.folder_path ? `Đường dẫn: ${p.folder_path}` : `Phòng: ${p.department_name || p.department}`}
                      icon={Building}
                      isExpanded={expandedPerm === p.id}
                      onToggle={() => setExpandedPerm(expandedPerm === p.id ? null : p.id)}
                      onDelete={() => removePerm(p.id)}
                      values={toPermObject(p)}
                      inheritedState={inherited}
                      onChange={k => updateDeptPerm(p, k)}
                    />
                  )
                })
              )}

              <hr className="pq-divider" />

              {/* ─── KHỐI 3: CÁ NHÂN ─── */}
              <div className="pq-toolbar">
                <div className="pq-section-title" style={{ margin: 0 }}><User size={15} className="pq-accent" /> Cá nhân được chia sẻ</div>
                <button className="pq-btn pq-btn-ghost" onClick={() => setShowAddUser(v => !v)}>
                  <Plus size={14} /> Thêm cá nhân
                </button>
              </div>

              {showAddUser && (
                <div className="pq-add-box">
                  <div className="pq-form-row">
                    <div className="pq-input-wrap">
                      <Search size={13} className="pq-search-ic" />
                      <input className="pq-input" style={{ paddingLeft: '1.6rem' }} placeholder="Tìm theo tên hoặc mã nhân viên..."
                        value={userSearch} onChange={e => setUserSearch(e.target.value)} />
                    </div>
                    <select className="pq-select" value={selectedEmployee} onChange={e => setSelectedEmployee(e.target.value)}>
                      <option value="">Chọn nhân viên...</option>
                      {availUsers.map(u => (
                        <option key={u.employee_code} value={u.employee_code}>
                          {u.full_name || u.employee_code} — {u.employee_code}
                        </option>
                      ))}
                    </select>
                  </div>
                  <PermissionRow
                    title="Quyền mặc định"
                    icon={User}
                    isExpanded
                    onToggle={() => {}}
                    onDelete={null}
                    values={userPerms}
                    inheritedState={{}}
                    onChange={k => setUserPerms(p => ({ ...p, [k]: !p[k] }))}
                  />
                  <div className="pq-add-btn-row">
                    <button className="pq-btn pq-btn-primary" onClick={addUserPerm} disabled={!selectedEmployee || saving}>
                      {saving ? <Loader size={13} className="spin" /> : <Plus size={13} />}
                      Thêm
                    </button>
                  </div>
                </div>
              )}

              {userPermsList.length === 0 ? (
                <div className="pq-empty-state">Chưa có cá nhân nào được cấp quyền</div>
              ) : (
                userPermsList.map(p => {
                  const u = users.find(x => x.employee_code === p.employee_code)
                  const deptPerm = deptPermsList.find(d => d.department === (u?.department || '')) || null
                  const { inheritedFrom } = resolveEffectivePermissions(everyonePerms, deptPerm, toPermObject(p))
                  return (
                    <PermissionRow
                      key={p.id}
                      title={u?.full_name || p.employee_code}
                      subtitle={`Mã NV: ${p.employee_code}${u?.department ? ` · Phòng: ${u.department}` : ''}`}
                      icon={User}
                      isExpanded={expandedPerm === p.id}
                      onToggle={() => setExpandedPerm(expandedPerm === p.id ? null : p.id)}
                      onDelete={() => removePerm(p.id)}
                      values={toPermObject(p)}
                      inheritedState={inheritedFrom}
                      onChange={k => updateDeptPerm(p, k)}
                    />
                  )
                })
              )}

              {rolePermsList.length > 0 && (
                <>
                  <div className="pq-section-title" style={{ color: '#64748b' }}>Quyền khác</div>
                  {rolePermsList.map(p => (
                    <div key={p.id} className="pq-row">
                      <div className="pq-row-header" style={{ cursor: 'default' }}>
                        <div className="pq-row-icon"><User size={14} /></div>
                        <div className="pq-row-info">
                          <div className="pq-row-title">Vai trò: <strong>{p.role}</strong></div>
                          <div className="pq-row-subtitle">{p.folder_path}</div>
                        </div>
                        <button className="pq-icon-btn" onClick={() => removePerm(p.id)} title="Xóa quyền">
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </div>
                  ))}
                </>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  )
}

function UserRolesTab({ apiUrl, saveMsg, setSaveMsg }) {
  const [users, setUsers] = useState([])
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')
  const [savingRole, setSavingRole] = useState(null)
  const [busyAction, setBusyAction] = useState(null)

  const adminCode = sessionStorage.getItem('user_code') || ''
  const token = sessionStorage.getItem('token') || ''
  const userRole = sessionStorage.getItem('user_role') || ''

  const resignedUsers = users.filter(u => (u.status || '').toLowerCase() === 'resigned')

  const fetchUsers = useCallback(async () => {
    setLoading(true)
    try {
      const res = await fetch(apiUrl('/users'))
      const data = await res.json()
      if (res.ok) setUsers(data.data || [])
    } catch (_) {} finally { setLoading(false) }
  }, [apiUrl])

  useEffect(() => { fetchUsers() }, [fetchUsers])

  async function isolateResigned() {
    if (!resignedUsers.length) return
    if (!window.confirm(`Cách ly ${resignedUsers.length} tài khoản của nhân viên đã nghỉ việc? Các tài khoản này sẽ bị chặn đăng nhập.`)) return
    setBusyAction('isolate')
    try {
      const res = await fetch(apiUrl('/users/isolate-resigned'), { method: 'POST' })
      const data = await res.json().catch(() => ({}))
      if (res.ok) {
        setSaveMsg({ type: 'success', text: `Đã cách ly ${data.isolated ?? resignedUsers.length} tài khoản nhân viên đã nghỉ việc` })
        fetchUsers()
      } else {
        setSaveMsg({ type: 'error', text: data.detail || 'Lỗi khi cách ly tài khoản' })
      }
    } catch (_) {
      setSaveMsg({ type: 'error', text: 'Lỗi kết nối máy chủ' })
    } finally { setBusyAction(null) }
  }

  async function deleteResigned() {
    if (!resignedUsers.length) return
    if (!window.confirm(`Xóa vĩnh viễn ${resignedUsers.length} nhân viên đã nghỉ việc cùng tài khoản đăng nhập? Hành động này không thể hoàn tác.`)) return
    if (!window.confirm('Xác nhận lần cuối: xóa toàn bộ nhân viên đã nghỉ việc?')) return
    setBusyAction('delete')
    try {
      const q = new URLSearchParams({ admin_code: adminCode, token, role: userRole })
      const res = await fetch(`${getApiBase()}/employees/bulk/resigned?${q}`, { method: 'DELETE' })
      const data = await res.json().catch(() => ({}))
      if (res.ok && data.success !== false) {
        setSaveMsg({ type: 'success', text: data.message || `Đã xóa ${data.deleted ?? 0} nhân viên đã nghỉ việc` })
        fetchUsers()
      } else {
        setSaveMsg({ type: 'error', text: data.detail || data.message || 'Lỗi khi xóa nhân viên đã nghỉ việc' })
        fetchUsers()
      }
    } catch (_) {
      setSaveMsg({ type: 'error', text: 'Lỗi kết nối máy chủ' })
    } finally { setBusyAction(null) }
  }

  async function reactivateUser(user) {
    if (!window.confirm(`Kích hoạt lại tài khoản ${user.full_name || user.employee_code}? Nhân viên sẽ trở lại trạng thái "Đang làm việc" và có thể đăng nhập.`)) return
    setBusyAction(`reactivate:${user.employee_code}`)
    try {
      const res = await fetch(apiUrl(`/users/${encodeURIComponent(user.employee_code)}/reactivate`), { method: 'POST' })
      const data = await res.json().catch(() => ({}))
      if (res.ok) {
        setSaveMsg({ type: 'success', text: data.message || `Đã kích hoạt lại ${user.employee_code}` })
        fetchUsers()
      } else {
        setSaveMsg({ type: 'error', text: data.detail || 'Lỗi khi kích hoạt lại tài khoản' })
      }
    } catch (_) {
      setSaveMsg({ type: 'error', text: 'Lỗi kết nối máy chủ' })
    } finally { setBusyAction(null) }
  }

  async function changeRole(user, newRole) {
    if (user.employee_code === adminCode) {
      setSaveMsg({ type: 'error', text: 'Không thể thay đổi role của chính mình' })
      return
    }
    setSavingRole(user.employee_code)
    try {
      const res = await fetch(apiUrl(`/role/${user.employee_code}`), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role: newRole }),
      })
      if (res.ok) {
        setSaveMsg({ type: 'success', text: `Đã đổi role ${user.employee_code} → ${newRole}` })
        fetchUsers()
      } else {
        const d = await res.json()
        setSaveMsg({ type: 'error', text: d.detail || 'Lỗi' })
      }
    } catch (err) {
      setSaveMsg({ type: 'error', text: 'Lỗi kết nối' })
    } finally { setSavingRole(null) }
  }

  const roleColors = { admin: '#dc2626', head: '#2563eb', deputy: '#0891b2', manager: '#7c3aed', user: '#64748b' }
  const roleLabels = { admin: 'Admin', head: 'Trưởng phòng', deputy: 'Phó phòng', manager: 'Cấp quản lý', user: 'Nhân viên' }

  const filtered = users.filter(u => {
    if (!search) return true
    const q = search.toLowerCase()
    return (u.employee_code || '').toLowerCase().includes(q)
      || (u.full_name || '').toLowerCase().includes(q)
      || (u.department || '').toLowerCase().includes(q)
  })

  return (
    <div className="bk-card" style={{ padding: '1.25rem', maxWidth: 1000 }}>
      <div className="bk-form-group" style={{ marginBottom: '0.75rem', position: 'relative' }}>
        <Search size={14} style={{ position: 'absolute', left: '0.6rem', top: '50%', transform: 'translateY(-50%)', color: 'var(--bk-text-muted)' }} />
        <input className="bk-form-input" placeholder="Tìm kiếm người dùng..."
          value={search} onChange={e => setSearch(e.target.value)}
          style={{ paddingLeft: '1.8rem', height: '34px', fontSize: '0.85rem' }} />
      </div>

      <div style={{
        display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.5rem',
        marginBottom: '0.75rem', padding: '0.5rem 0.65rem', borderRadius: 8,
        background: resignedUsers.length ? '#fef2f2' : 'var(--bk-surface-hover)',
        border: `1px solid ${resignedUsers.length ? '#fecaca' : 'var(--bk-border)'}`,
      }}>
        <span style={{ fontSize: '0.8rem', fontWeight: 600, color: resignedUsers.length ? '#991b1b' : 'var(--bk-text-secondary)' }}>
          {resignedUsers.length > 0
            ? `${resignedUsers.length} nhân viên đã nghỉ việc`
            : 'Không có nhân viên đã nghỉ việc'}
        </span>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: '0.4rem' }}>
          <button type="button" onClick={isolateResigned}
            disabled={!resignedUsers.length || busyAction !== null}
            style={{
              display: 'flex', alignItems: 'center', gap: '0.3rem', padding: '0.35rem 0.6rem',
              borderRadius: 6, border: '1px solid #f59e0b', background: '#fffbeb',
              color: '#b45309', fontSize: '0.78rem', fontWeight: 600, cursor: 'pointer',
              opacity: (!resignedUsers.length || busyAction !== null) ? 0.5 : 1,
            }}>
            {busyAction === 'isolate' ? <Loader size={13} className="spin" /> : <Lock size={13} />}
            Cách ly
          </button>
          <button type="button" onClick={deleteResigned}
            disabled={!resignedUsers.length || busyAction !== null}
            style={{
              display: 'flex', alignItems: 'center', gap: '0.3rem', padding: '0.35rem 0.6rem',
              borderRadius: 6, border: '1px solid #dc2626', background: '#dc2626',
              color: '#fff', fontSize: '0.78rem', fontWeight: 600, cursor: 'pointer',
              opacity: (!resignedUsers.length || busyAction !== null) ? 0.5 : 1,
            }}>
            {busyAction === 'delete' ? <Loader size={13} className="spin" /> : <Trash2 size={13} />}
            Xóa tất cả nhân viên đã nghỉ
          </button>
        </div>
      </div>

      {saveMsg && (
        <div style={{
          marginBottom: '0.75rem', padding: '0.5rem 0.75rem', borderRadius: 6, fontSize: '0.82rem',
          background: saveMsg.type === 'success' ? '#f0fdf4' : '#fef2f2',
          border: `1px solid ${saveMsg.type === 'success' ? '#bbf7d0' : '#fecaca'}`,
          color: saveMsg.type === 'success' ? 'var(--bk-success)' : 'var(--bk-danger)',
          display: 'flex', alignItems: 'center', gap: '0.4rem',
        }}>
          {saveMsg.type === 'success' ? <Check size={14} /> : <X size={14} />}
          {saveMsg.text}
        </div>
      )}

      {loading ? (
        <div style={{ textAlign: 'center', padding: '2rem', color: 'var(--bk-text-muted)' }}>
          <Loader size={20} className="spin" />
        </div>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
            <thead>
              <tr style={{ borderBottom: '2px solid var(--bk-border)' }}>
                <th style={{ textAlign: 'left', padding: '0.5rem 0.65rem', fontWeight: 700, color: 'var(--bk-text-secondary)' }}>NV</th>
                <th style={{ textAlign: 'left', padding: '0.5rem 0.65rem', fontWeight: 700, color: 'var(--bk-text-secondary)' }}>Họ tên</th>
                <th style={{ textAlign: 'left', padding: '0.5rem 0.65rem', fontWeight: 700, color: 'var(--bk-text-secondary)' }}>Phòng ban</th>
                <th style={{ textAlign: 'left', padding: '0.5rem 0.65rem', fontWeight: 700, color: 'var(--bk-text-secondary)' }}>Trạng thái</th>
                <th style={{ textAlign: 'left', padding: '0.5rem 0.65rem', fontWeight: 700, color: 'var(--bk-text-secondary)' }}>Vai trò</th>
                <th style={{ textAlign: 'right', padding: '0.5rem 0.65rem', fontWeight: 700, color: 'var(--bk-text-secondary)' }}>Thao tác</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map(u => (
                <tr key={u.employee_code} style={{ borderBottom: '1px solid var(--bk-border)' }}>
                  <td style={{ padding: '0.55rem 0.65rem', fontWeight: 600 }}>{u.employee_code}</td>
                  <td style={{ padding: '0.55rem 0.65rem' }}>{u.full_name || '—'}</td>
                  <td style={{ padding: '0.55rem 0.65rem', color: 'var(--bk-text-secondary)' }}>{u.department || '—'}</td>
                  <td style={{ padding: '0.55rem 0.65rem' }}>
                    {(u.status || '').toLowerCase() === 'resigned' ? (
                      <span style={{
                        display: 'inline-block', padding: '0.2rem 0.55rem', borderRadius: '99px',
                        fontSize: '0.72rem', fontWeight: 600, background: '#fee2e2', color: '#dc2626',
                      }}>Đã nghỉ việc</span>
                    ) : (
                      <span style={{
                        display: 'inline-block', padding: '0.2rem 0.55rem', borderRadius: '99px',
                        fontSize: '0.72rem', fontWeight: 600, background: '#dcfce7', color: '#16a34a',
                      }}>Đang làm việc</span>
                    )}
                    {u.is_locked && (
                      <span style={{
                        display: 'inline-flex', alignItems: 'center', gap: '0.2rem', marginLeft: '0.35rem',
                        padding: '0.2rem 0.5rem', borderRadius: '99px', fontSize: '0.7rem',
                        fontWeight: 600, background: '#fef3c7', color: '#b45309',
                      }}><Lock size={10} /> Cách ly</span>
                    )}
                  </td>
                  <td style={{ padding: '0.55rem 0.65rem' }}>
                    <span style={{
                      display: 'inline-block', padding: '0.2rem 0.55rem', borderRadius: '99px',
                      fontSize: '0.72rem', fontWeight: 600,
                      background: u.role === 'admin' ? '#fef2f2' : u.role === 'head' ? '#eff6ff' : '#f1f5f9',
                      color: roleColors[u.role],
                    }}>
                      {roleLabels[u.role]}
                    </span>
                  </td>
                  <td style={{ padding: '0.55rem 0.65rem', textAlign: 'right' }}>
                    {((u.status || '').toLowerCase() === 'resigned' || u.is_locked) && (
                      <button type="button" onClick={() => reactivateUser(u)}
                        disabled={busyAction === `reactivate:${u.employee_code}`}
                        title="Đưa nhân viên về trạng thái Đang làm việc và mở khóa đăng nhập"
                        style={{
                          display: 'inline-flex', alignItems: 'center', gap: '0.25rem',
                          padding: '0.28rem 0.5rem', marginRight: '0.4rem', borderRadius: 6,
                          border: '1px solid #16a34a', background: '#f0fdf4', color: '#15803d',
                          fontSize: '0.72rem', fontWeight: 600, cursor: 'pointer',
                          opacity: busyAction === `reactivate:${u.employee_code}` ? 0.5 : 1,
                        }}>
                        {busyAction === `reactivate:${u.employee_code}` ? <Loader size={11} className="spin" /> : <Check size={11} />}
                        Kích hoạt lại
                      </button>
                    )}
                    <select value={u.role} onChange={e => changeRole(u, e.target.value)}
                      disabled={savingRole === u.employee_code || u.employee_code === adminCode}
                      style={{
                        padding: '0.3rem 0.5rem', borderRadius: '6px',
                        border: '1px solid var(--bk-border)', fontSize: '0.78rem',
                        fontFamily: 'inherit', cursor: 'pointer',
                        background: u.employee_code === adminCode ? 'var(--bk-surface-hover)' : 'var(--bk-surface)',
                        color: u.employee_code === adminCode ? 'var(--bk-text-muted)' : 'var(--bk-text)',
                      }}>
                      <option value="user">Nhân viên</option>
                      <option value="head">Trưởng phòng</option>
                      <option value="deputy">Phó phòng</option>
                      <option value="manager">Cấp quản lý</option>
                      <option value="admin">Admin</option>
                    </select>
                    {u.employee_code === adminCode && (
                      <span style={{ fontSize: '0.7rem', color: 'var(--bk-text-muted)', marginLeft: '0.35rem' }}>(Bạn)</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
