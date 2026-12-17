import React, { useState, useEffect, useCallback } from 'react'
import {
  Building2,
  Radio,
  Cloud,
  RefreshCw,
  Search,
  ExternalLink,
  CheckCircle2,
  AlertTriangle,
  Save,
} from 'lucide-react'
import {
  adminGetGpsUserOffices,
  adminSetGpsUserOffices,
  adminGetGpsPings,
  getGpsFirebaseStatus,
  syncGpsFirebaseAll,
} from '../services/api'

function fmtDateTime(iso) {
  if (!iso) return '—'
  try {
    return new Date(iso).toLocaleString('vi-VN', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })
  } catch {
    return iso
  }
}

export default function GpsAdminPanel() {
  const [subTab, setSubTab] = useState('offices') // offices | pings | firebase
  const [msg, setMsg] = useState('')
  const [err, setErr] = useState('')

  // 1. User-Office Assignments
  const [searchEmp, setSearchEmp] = useState('')
  const [offices, setOffices] = useState([])
  const [employees, setEmployees] = useState([])
  const [loadingOffices, setLoadingOffices] = useState(false)
  const [savingEmp, setSavingEmp] = useState(null)

  // 2. GPS Pings
  const [pingEmp, setPingEmp] = useState('')
  const [pingDate, setPingDate] = useState('')
  const [pings, setPings] = useState([])
  const [loadingPings, setLoadingPings] = useState(false)

  // 3. Firebase status
  const [fbStatus, setFbStatus] = useState(null)
  const [fbLoading, setFbLoading] = useState(false)
  const [fbSyncing, setFbSyncing] = useState(false)

  const loadUserOffices = useCallback(async () => {
    setLoadingOffices(true)
    setErr('')
    try {
      const res = await adminGetGpsUserOffices(searchEmp)
      setOffices(res.data?.offices || [])
      setEmployees(res.data?.employees || [])
    } catch (e) {
      setErr(e?.response?.data?.detail || 'Không thể tải danh sách phân công văn phòng')
    } finally {
      setLoadingOffices(false)
    }
  }, [searchEmp])

  const loadPings = useCallback(async () => {
    setLoadingPings(true)
    setErr('')
    try {
      const res = await adminGetGpsPings({
        employee_code: pingEmp,
        date: pingDate,
        limit: 150,
      })
      setPings(res.data?.items || [])
    } catch (e) {
      setErr(e?.response?.data?.detail || 'Không thể tải nhật ký GPS Pings')
    } finally {
      setLoadingPings(false)
    }
  }, [pingEmp, pingDate])

  const loadFirebase = useCallback(async () => {
    setFbLoading(true)
    setErr('')
    try {
      const res = await getGpsFirebaseStatus()
      setFbStatus(res.data)
    } catch (e) {
      setErr(e?.response?.data?.detail || 'Không thể kiểm tra trạng thái Firebase')
    } finally {
      setFbLoading(false)
    }
  }, [])

  useEffect(() => {
    if (subTab === 'offices') loadUserOffices()
    if (subTab === 'pings') loadPings()
    if (subTab === 'firebase') loadFirebase()
  }, [subTab, loadUserOffices, loadPings, loadFirebase])

  const toggleOfficeForEmp = (empCode, locId) => {
    setEmployees((prev) =>
      prev.map((e) => {
        if (e.employee_code !== empCode) return e
        const exists = e.location_ids.includes(locId)
        return {
          ...e,
          location_ids: exists
            ? e.location_ids.filter((id) => id !== locId)
            : [...e.location_ids, locId],
        }
      })
    )
  }

  const saveEmpOffices = async (emp) => {
    setSavingEmp(emp.employee_code)
    setMsg('')
    setErr('')
    try {
      await adminSetGpsUserOffices(emp.employee_code, emp.location_ids)
      setMsg(`Đã lưu phân công văn phòng cho ${emp.employee_code} (${emp.full_name}) & đồng bộ Firebase.`)
    } catch (e) {
      setErr(e?.response?.data?.detail || 'Lỗi lưu phân công')
    } finally {
      setSavingEmp(null)
    }
  }

  const handleSyncFirebase = async () => {
    setFbSyncing(true)
    setMsg('')
    setErr('')
    try {
      const res = await syncGpsFirebaseAll()
      const s = res.data?.synced || {}
      setMsg(
        `Đã đồng bộ lên Firebase Firestore: ${s.offices || 0} văn phòng, ${s.attendance || 0} phiên chấm công, ${s.pings || 0} GPS pings, ${s.notifications || 0} thông báo.`
      )
      await loadFirebase()
    } catch (e) {
      setErr(e?.response?.data?.detail || 'Đồng bộ Firebase thất bại')
    } finally {
      setFbSyncing(false)
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button
          type="button"
          className={`at-btn ${subTab === 'offices' ? 'at-btn-primary' : ''}`}
          onClick={() => setSubTab('offices')}
        >
          <Building2 size={15} /> Phân công văn phòng
        </button>
        <button
          type="button"
          className={`at-btn ${subTab === 'pings' ? 'at-btn-primary' : ''}`}
          onClick={() => setSubTab('pings')}
        >
          <Radio size={15} /> Nhật ký GPS Ping (15p)
        </button>
        <button
          type="button"
          className={`at-btn ${subTab === 'firebase' ? 'at-btn-primary' : ''}`}
          onClick={() => setSubTab('firebase')}
        >
          <Cloud size={15} /> Đồng bộ Firebase Firestore
        </button>
      </div>

      {msg && <div className="at-map-msg">{msg}</div>}
      {err && <div className="at-error">{err}</div>}

      {/* SUBTAB 1: PHÂN CÔNG VĂN PHÒNG */}
      {subTab === 'offices' && (
        <div>
          <div className="at-context" style={{ marginBottom: 12 }}>
            <div className="at-context-group">Phân công Văn phòng / Điểm chấm công GPS</div>
            <div className="at-rule">
              Danh sách văn phòng dùng chung bảng <strong>Địa điểm chuẩn</strong>. Nhân viên chưa
              gán riêng sẽ thấy toàn bộ địa điểm chuẩn; khi gán cụ thể, app GPS và Geofencing tự
              động chỉ áp dụng cho các điểm được chọn.
            </div>
          </div>

          <div className="at-filters" style={{ marginBottom: 12 }}>
            <div className="at-search">
              <Search size={15} />
              <input
                placeholder="Tìm mã NV, họ tên, phòng ban..."
                value={searchEmp}
                onChange={(e) => setSearchEmp(e.target.value)}
              />
            </div>
            <button type="button" className="at-btn" onClick={loadUserOffices}>
              <RefreshCw size={14} /> Tìm
            </button>
          </div>

          {loadingOffices ? (
            <div className="at-empty">Đang tải danh sách nhân viên...</div>
          ) : offices.length === 0 ? (
            <div className="at-empty">
              Chưa có địa điểm chuẩn nào. Hãy thêm văn phòng ở tab <strong>Địa điểm chuẩn</strong> trước.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {employees.map((emp) => (
                <div
                  key={emp.employee_code}
                  style={{
                    border: '1px solid #e2e8f0',
                    borderRadius: 12,
                    padding: 12,
                    background: '#fff',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 10,
                      flexWrap: 'wrap',
                      marginBottom: 8,
                    }}
                  >
                    <div>
                      <strong>{emp.employee_code}</strong> — {emp.full_name}
                      {emp.department ? (
                        <span style={{ color: '#64748b', fontSize: 12 }}> · {emp.department}</span>
                      ) : null}
                    </div>
                    <button
                      type="button"
                      className="at-btn at-btn-primary"
                      disabled={savingEmp === emp.employee_code}
                      onClick={() => saveEmpOffices(emp)}
                    >
                      <Save size={14} />
                      {savingEmp === emp.employee_code ? 'Đang lưu...' : 'Lưu'}
                    </button>
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {offices.map((o) => {
                      const checked = emp.location_ids.includes(o.id)
                      return (
                        <label
                          key={o.id}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 5,
                            padding: '5px 10px',
                            borderRadius: 99,
                            fontSize: 12,
                            cursor: 'pointer',
                            border: checked ? '1px solid #0a5b35' : '1px solid #cbd5e1',
                            background: checked ? '#ecfdf5' : '#f8fafc',
                            color: checked ? '#065f46' : '#334155',
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleOfficeForEmp(emp.employee_code, o.id)}
                          />
                          <span>
                            {o.name} ({o.radius_m}m)
                          </span>
                        </label>
                      )
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* SUBTAB 2: NHẬT KÝ GPS PING */}
      {subTab === 'pings' && (
        <div>
          <div className="at-filters" style={{ marginBottom: 12 }}>
            <div className="at-search">
              <Search size={15} />
              <input
                placeholder="Lọc mã NV / tên nhân viên..."
                value={pingEmp}
                onChange={(e) => setPingEmp(e.target.value)}
              />
            </div>
            <label className="at-date">
              Ngày <input type="date" value={pingDate} onChange={(e) => setPingDate(e.target.value)} />
            </label>
            <button type="button" className="at-btn" onClick={loadPings}>
              <RefreshCw size={14} /> Tải lại
            </button>
          </div>

          {loadingPings ? (
            <div className="at-empty">Đang tải GPS Pings...</div>
          ) : pings.length === 0 ? (
            <div className="at-empty">Chưa có bản ghi GPS Ping nào.</div>
          ) : (
            <div style={{ overflowX: 'auto' }}>
              <table className="at-table" style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr>
                    <th>Thời gian</th>
                    <th>Mã NV</th>
                    <th>Nhân viên</th>
                    <th>Nguồn</th>
                    <th>Độ chính xác</th>
                    <th>Tọa độ</th>
                    <th>Firebase</th>
                  </tr>
                </thead>
                <tbody>
                  {pings.map((p) => (
                    <tr key={p.id}>
                      <td>{fmtDateTime(p.recorded_at)}</td>
                      <td><strong>{p.employee_code}</strong></td>
                      <td>{p.employee_name}</td>
                      <td>{p.source}</td>
                      <td>{p.accuracy ? `±${Math.round(p.accuracy)}m` : '—'}</td>
                      <td>
                        <a
                          href={`https://www.google.com/maps?q=${p.latitude},${p.longitude}`}
                          target="_blank"
                          rel="noreferrer"
                          style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
                        >
                          {p.latitude.toFixed(5)}, {p.longitude.toFixed(5)} <ExternalLink size={12} />
                        </a>
                      </td>
                      <td>{p.firestore_synced ? 'Đã đồng bộ' : 'Chờ đồng bộ'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* SUBTAB 3: TRẠNG THÁI & ĐỒNG BỘ FIREBASE */}
      {subTab === 'firebase' && (
        <div
          style={{
            border: '1px solid #e2e8f0',
            borderRadius: 14,
            padding: 18,
            background: '#fff',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
            <div>
              <h3 style={{ margin: 0, fontSize: 16 }}>Trạng thái Firebase Cloud Firestore (thay PocketBase)</h3>
              <p style={{ margin: '4px 0 0', fontSize: 13, color: '#64748b' }}>
                Dùng chung Service Account Firebase của dự án GoldenFarm ICT (`push_meta.fcm_service_account`).
              </p>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="at-btn" onClick={loadFirebase} disabled={fbLoading}>
                <RefreshCw size={14} /> Kiểm tra lại
              </button>
              <button
                type="button"
                className="at-btn at-btn-primary"
                onClick={handleSyncFirebase}
                disabled={fbSyncing || (fbStatus && !fbStatus.firestore_reachable)}
                title={fbStatus && !fbStatus.firestore_reachable ? 'Hoàn tất thiết lập Firestore trước khi đồng bộ' : undefined}
              >
                <Cloud size={14} /> {fbSyncing ? 'Đang đồng bộ...' : 'Đồng bộ lên Firebase ngay'}
              </button>
            </div>
          </div>

          {fbStatus && (
            <div style={{ marginTop: 16, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10 }}>
              <div style={{ padding: 12, borderRadius: 10, background: '#f8fafc' }}>
                <div style={{ fontSize: 12, color: '#64748b' }}>Firebase Project</div>
                <strong>{fbStatus.project_id || 'Chưa cấu hình'}</strong>
              </div>
              <div style={{ padding: 12, borderRadius: 10, background: fbStatus.firestore_reachable ? '#ecfdf5' : '#fef2f2' }}>
                <div style={{ fontSize: 12, color: '#64748b' }}>Kết nối Firestore</div>
                <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: fbStatus.firestore_reachable ? '#065f46' : '#b91c1c' }}>
                  {fbStatus.firestore_reachable ? <CheckCircle2 size={15} /> : <AlertTriangle size={15} />}
                  {fbStatus.firestore_reachable ? 'Hoạt động tốt' : 'Chưa kết nối'}
                </strong>
              </div>
              <div style={{ padding: 12, borderRadius: 10, background: '#f8fafc' }}>
                <div style={{ fontSize: 12, color: '#64748b' }}>Chấm công chờ đồng bộ</div>
                <strong>{fbStatus.unsynced?.attendance ?? 0}</strong>
              </div>
              <div style={{ padding: 12, borderRadius: 10, background: '#f8fafc' }}>
                <div style={{ fontSize: 12, color: '#64748b' }}>GPS Pings chờ đồng bộ</div>
                <strong>{fbStatus.unsynced?.pings ?? 0}</strong>
              </div>
              <div style={{ padding: 12, borderRadius: 10, background: '#f8fafc' }}>
                <div style={{ fontSize: 12, color: '#64748b' }}>Thông báo chờ đồng bộ</div>
                <strong>{fbStatus.unsynced?.notifications ?? 0}</strong>
              </div>
            </div>
          )}

          {fbStatus?.error && (
            <div className="at-error" style={{ marginTop: 12, lineHeight: 1.55 }}>
              <strong>{fbStatus.error}</strong>
              {fbStatus.setup_required && fbStatus.setup && (
                <>
                  <ol style={{ margin: '8px 0 10px 20px', padding: 0 }}>
                    <li>
                      Bấm <strong>Bật Cloud Firestore API</strong> (link đã gắn đúng project <strong>{fbStatus.project_id || 'goldenfarmict'}</strong>), rồi bấm Enable.
                      Nếu Google hiện <strong>Select a project</strong>, vào tab <strong>All</strong> tìm <strong>{fbStatus.project_id || 'goldenfarmict'}</strong>.
                      Nếu không thấy, tài khoản Google đang đăng nhập không có quyền project này — hãy đổi tài khoản Google (có thể là Google Workspace công ty; project thuộc Organization ID <strong>380217904864</strong>) tới khi thấy <strong>{fbStatus.project_id || 'goldenfarmict'}</strong>.
                      <strong> Tuyệt đối không chọn wordpressGF hoặc esp32-tts.</strong>
                    </li>
                    <li>Bấm <strong>Mở Firebase Console</strong> → Firestore Database → Create database.</li>
                    <li>Chọn <strong>Standard edition</strong>, Database ID <strong>{fbStatus.setup.database_id}</strong>, vị trí <strong>{fbStatus.setup.location_label}</strong>, chế độ Production.</li>
                    <li>Quay lại đây bấm <strong>Kiểm tra lại</strong>, sau đó <strong>Đồng bộ lên Firebase ngay</strong>.</li>
                  </ol>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <a
                      className="at-btn at-btn-primary"
                      href={fbStatus.setup.api_url}
                      target="_blank"
                      rel="noreferrer"
                      style={{ textDecoration: 'none' }}
                    >
                      <ExternalLink size={14} /> Bật Cloud Firestore API
                    </a>
                    <a
                      className="at-btn"
                      href={fbStatus.setup.console_url}
                      target="_blank"
                      rel="noreferrer"
                      style={{ textDecoration: 'none' }}
                    >
                      <ExternalLink size={14} /> Mở Firebase Console
                    </a>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
