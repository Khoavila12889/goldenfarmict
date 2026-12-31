import React, { useState, useEffect, useCallback, useMemo } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import {
  MapPin,
  Clock,
  History,
  Bell,
  User,
  CalendarOff,
  Building2,
  Navigation,
  LogIn,
  LogOut,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  Send,
  Radio,
  ShieldCheck,
  ExternalLink,
  Plus,
  Trash2,
  CheckCheck,
  X,
  ScanFace,
  Settings,
} from 'lucide-react'
import GpsMap from '../components/GpsMap'
import FaceCheckCard from '../components/FaceCheckCard'
import {
  getGpsAttendanceState,
  gpsCheckIn,
  gpsCheckOut,
  gpsCloseActiveSessions,
  getGpsAttendanceHistory,
  getGpsNotifications,
  markGpsNotificationRead,
  markAllGpsNotificationsRead,
  adminCreateGpsNotification,
  adminDeleteGpsNotification,
} from '../services/api'
import {
  calculateDistance,
  getCurrentPosition,
  watchPosition,
  isGeofenceEnabled,
  startGeofenceMonitor,
  stopGeofenceMonitor,
  isIntervalPingEnabled,
  startIntervalPing,
  stopIntervalPing,
  triggerOnePing,
  getLastPingAt,
} from '../services/gpsTracking'
import { getGpsPlatform } from '../services/platform'
import './GpsAttendance.css'

const LOCATION_TYPE_LABELS = {
  office: 'Văn phòng',
  outlet: 'Điểm bán (Outlet)',
  supermarket: 'Siêu thị',
  province: 'Đi tỉnh',
}

const NOTIF_TYPE_META = {
  urgent: { label: 'Khẩn cấp', color: '#dc2626' },
  warning: { label: 'Cảnh báo', color: '#d97706' },
  info: { label: 'Thông tin', color: '#2563eb' },
  system: { label: 'Hệ thống', color: '#7c3aed' },
}

function fmtTime(iso) {
  if (!iso) return '--:--'
  try {
    return new Date(iso).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })
  } catch {
    return '--:--'
  }
}

function fmtDate(iso) {
  if (!iso) return ''
  try {
    return new Date(iso).toLocaleDateString('vi-VN', {
      weekday: 'short',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    })
  } catch {
    return ''
  }
}

function fmtDuration(mins) {
  if (mins == null || !Number.isFinite(Number(mins)) || Number(mins) < 0) return '--:--'
  mins = Number(mins)
  const h = Math.floor(mins / 60)
  const m = mins % 60
  return `${String(h).padStart(2, '0')}h ${String(m).padStart(2, '0')}m`
}

function fmtRelative(iso) {
  if (!iso) return ''
  try {
    const diffMs = Date.now() - new Date(iso).getTime()
    const mins = Math.floor(diffMs / 60000)
    if (mins < 1) return 'Vừa xong'
    if (mins < 60) return `${mins} phút trước`
    const hrs = Math.floor(mins / 60)
    if (hrs < 24) return `${hrs} giờ trước`
    const days = Math.floor(hrs / 24)
    if (days < 7) return `${days} ngày trước`
    return new Date(iso).toLocaleDateString('vi-VN')
  } catch {
    return ''
  }
}

function asArray(value) {
  return Array.isArray(value) ? value : []
}
function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null
}
function fmtCoord(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n.toFixed(6) : '--'
}

export default function GpsAttendance() {
  const navigate = useNavigate()
  const platform = getGpsPlatform()
  if (!platform.allowed) {
    return (
      <div className="gps-page gps-blocked-page">
        <section className="gps-blocked-card" aria-labelledby="gps-blocked-title">
          <div className="gps-blocked-icon" aria-hidden="true"><MapPin size={30} /></div>
          <h1 id="gps-blocked-title">Chấm công GPS chỉ dùng trên ứng dụng</h1>
          <p>
            Tính năng này chỉ có trên <strong>APK GoldenFarm Android</strong> hoặc
            <strong> PWA GoldenFarm trên iPhone/iPad đã cài vào màn hình chính</strong>.
          </p>
          <p className="gps-blocked-note">
            Trình duyệt web và Safari chưa cài PWA không chấm công GPS được.
          </p>
          <button type="button" className="gps-blocked-btn" onClick={() => navigate('/')}>
            Về Dashboard
          </button>
        </section>
      </div>
    )
  }
  return <GpsAttendanceInner />
}

function GpsAttendanceInner() {
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const autoCreateFace = searchParams.get('face') === 'create'
  const userRole = sessionStorage.getItem('user_role') || 'user'
  const isAdmin = userRole === 'admin'

  const [activeTab, setActiveTab] = useState('face') // face | gps | enroll | history | leave | notifications | profile
  const [stateData, setStateData] = useState(null)
  const [selectedOffice, setSelectedOffice] = useState(null)
  const [loadingState, setLoadingState] = useState(true)
  const [stateError, setStateError] = useState('')
  const [actionLoading, setActionLoading] = useState(false)
  const [toast, setToast] = useState(null)

  // Live GPS
  const [userLocation, setUserLocation] = useState(null)
  const [locLoading, setLocLoading] = useState(true)
  const [locError, setLocError] = useState('')

  // Remote check-in modal
  const [showRemoteModal, setShowRemoteModal] = useState(false)
  const [remoteNote, setRemoteNote] = useState('')
  const [remoteType, setRemoteType] = useState('outlet')

  // History
  const [historyMonth, setHistoryMonth] = useState(() => {
    const d = new Date()
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
  })
  const [historyItems, setHistoryItems] = useState([])
  const [historyStats, setHistoryStats] = useState({
    present_count: 0,
    late_count: 0,
    half_day_count: 0,
    absent_count: 0,
    total_sessions: 0,
    total_hours: 0,
  })
  const [historyLoading, setHistoryLoading] = useState(false)

  // Notifications
  const [notifications, setNotifications] = useState([])
  const [unreadCount, setUnreadCount] = useState(0)
  const [notifLoading, setNotifLoading] = useState(false)
  const [showCreateNotif, setShowCreateNotif] = useState(false)
  const [notifForm, setNotifForm] = useState({
    title: '',
    content: '',
    notif_type: 'info',
    target_type: 'all',
    target_role: '',
    target_user: '',
    target_department: '',
    send_push: true,
  })

  // Background tracking toggles
  const [geofenceOn, setGeofenceOn] = useState(() => isGeofenceEnabled())
  const [intervalOn, setIntervalOn] = useState(() => isIntervalPingEnabled())
  const [lastPingAt, setLastPingAt] = useState(() => getLastPingAt())
  const [pingBusy, setPingBusy] = useState(false)

  const showToast = useCallback((msg, type = 'success') => {
    setToast({ msg, type })
    window.setTimeout(() => setToast(null), 4000)
  }, [])

  // Tải trạng thái chấm công hiện tại + văn phòng
  const loadState = useCallback(async () => {
    setLoadingState(true)
    setStateError('')
    try {
      const res = await getGpsAttendanceState()
      const raw = asObject(res?.data)
      if (!raw) {
        throw new Error('Dữ liệu trạng thái chấm công GPS không hợp lệ. Kiểm tra kết nối rồi thử lại.')
      }
      const data = {
        ...raw,
        user: asObject(raw.user) || {},
        offices: asArray(raw.offices).filter((o) => asObject(o)),
        active_record: asObject(raw.active_record),
        last_completed_today: asObject(raw.last_completed_today),
      }
      setStateData(data)
      if (data.offices.length) {
        setSelectedOffice((prev) => {
          if (data.active_record?.office_id) {
            const actOff = data.offices.find((o) => o.id === data.active_record.office_id)
            if (actOff) return actOff
          }
          if (prev) {
            const still = data.offices.find((o) => o.id === prev.id)
            if (still) return still
          }
          return data.offices[0]
        })
      }
    } catch (err) {
      const message = err?.response?.data?.detail || err?.message || 'Không thể tải trạng thái chấm công GPS. Kiểm tra kết nối rồi thử lại.'
      setStateError(message)
      showToast(message, 'error')
    } finally {
      setLoadingState(false)
    }
  }, [showToast])

  const loadHistory = useCallback(async () => {
    setHistoryLoading(true)
    try {
      const res = await getGpsAttendanceHistory({ month: historyMonth })
      setHistoryItems(asArray(res?.data?.items).filter((it) => asObject(it)))
      const stats = asObject(res?.data?.stats)
      if (stats) {
        setHistoryStats((prev) => ({ ...prev, ...stats }))
      }
    } catch (err) {
      showToast(err?.response?.data?.detail || 'Không thể tải lịch sử chấm công', 'error')
    } finally {
      setHistoryLoading(false)
    }
  }, [historyMonth, showToast])

  const loadNotifications = useCallback(async () => {
    setNotifLoading(true)
    try {
      const res = await getGpsNotifications()
      setNotifications(asArray(res?.data?.items).filter((it) => asObject(it)))
      setUnreadCount(Number(res?.data?.unread_count) || 0)
    } catch (_) {
    } finally {
      setNotifLoading(false)
    }
  }, [])

  useEffect(() => {
    loadState()
    loadNotifications()
  }, [loadState, loadNotifications])

  useEffect(() => {
    if (activeTab === 'history' || activeTab === 'profile') {
      loadHistory()
    }
    if (activeTab === 'notifications') {
      loadNotifications()
    }
  }, [activeTab, loadHistory, loadNotifications])

  // Theo dõi GPS foreground
  const refreshLocation = useCallback(async (options = {}) => {
    setLocLoading(true)
    setLocError('')
    try {
      const pos = await getCurrentPosition({
        timeout: options.timeout ?? 15000,
        maximumAge: options.maximumAge ?? 15000,
      })
      setUserLocation(pos)
      return pos
    } catch (err) {
      setLocError(err.message || 'Không thể lấy vị trí GPS')
      return null
    } finally {
      setLocLoading(false)
    }
  }, [])

  useEffect(() => {
    refreshLocation()
    const stopWatch = watchPosition(
      (pos) => {
        setUserLocation(pos)
        setLocLoading(false)
        setLocError('')
      },
      (msg) => {
        setLocError(msg)
        setLocLoading(false)
      }
    )
    return () => stopWatch()
  }, [refreshLocation])

  const offices = asArray(stateData?.offices)
  const activeRecord = stateData?.active_record || null
  const lastCompletedToday = stateData?.last_completed_today || null
  const attendanceStatus = stateData?.attendance_status || 'NEW_DAY'
  const isCheckedIn = attendanceStatus === 'WORKING'
  const isWorkingRemotely = isCheckedIn && activeRecord?.location_type !== 'office'

  const distanceM = useMemo(() => {
    if (!userLocation || !selectedOffice) return null
    if (![userLocation.latitude, userLocation.longitude, selectedOffice.latitude, selectedOffice.longitude].every((v) => Number.isFinite(Number(v)))) return null
    return calculateDistance(
      userLocation.latitude,
      userLocation.longitude,
      selectedOffice.latitude,
      selectedOffice.longitude
    )
  }, [userLocation, selectedOffice])

  const isInOfficeArea =
    distanceM !== null && selectedOffice && distanceM <= (selectedOffice.radius || 200)

  const handleOfficeCheckIn = async () => {
    if (!selectedOffice) {
      showToast('Vui lòng chọn văn phòng trước khi check-in', 'error')
      return
    }
    setActionLoading(true)
    try {
      const pos = (await refreshLocation()) || userLocation
      if (!pos) {
        showToast('Chưa lấy được tọa độ GPS. Hãy bật GPS và thử lại.', 'error')
        return
      }
      const dist = calculateDistance(
        pos.latitude,
        pos.longitude,
        selectedOffice.latitude,
        selectedOffice.longitude
      )
      const rad = selectedOffice.radius || 200
      if (dist > rad) {
        showToast(`Bạn đang ở ngoài khu vực "${selectedOffice.name}".`, 'error')
        return
      }
      await gpsCheckIn({
        check_in_as: 'office',
        office_id: selectedOffice.id,
        latitude: pos.latitude,
        longitude: pos.longitude,
        accuracy: pos.accuracy,
      })
      showToast(`Check-in thành công tại ${selectedOffice.name}!`)
      await loadState()
    } catch (err) {
      showToast(err?.response?.data?.detail || 'Lỗi check-in', 'error')
    } finally {
      setActionLoading(false)
    }
  }

  const handleRemoteCheckIn = async (e) => {
    e.preventDefault()
    if (!remoteNote.trim()) {
      showToast('Vui lòng nhập tên địa điểm / ghi chú chấm công từ xa', 'error')
      return
    }
    setActionLoading(true)
    try {
      const pos = (await refreshLocation()) || userLocation
      if (!pos) {
        showToast('Chưa lấy được tọa độ GPS để ghi nhận chấm công từ xa.', 'error')
        return
      }
      await gpsCheckIn({
        check_in_as: 'remote',
        remote_note: remoteNote.trim(),
        remote_location_type: remoteType,
        latitude: pos.latitude,
        longitude: pos.longitude,
        accuracy: pos.accuracy,
      })
      setShowRemoteModal(false)
      setRemoteNote('')
      showToast('Đã check-in từ xa thành công!')
      await loadState()
    } catch (err) {
      showToast(err?.response?.data?.detail || 'Lỗi check-in từ xa', 'error')
    } finally {
      setActionLoading(false)
    }
  }

  const handleCheckOut = async () => {
    const startedAt = activeRecord?.check_in
    const mins = startedAt
      ? Math.max(0, Math.floor((Date.now() - new Date(startedAt).getTime()) / 60000))
      : null
    if (
      !window.confirm(
        `Bạn đã làm việc được ${fmtDuration(mins)}. Xác nhận Check-out khỏi "${
          activeRecord?.office_name || activeRecord?.note || 'phiên hiện tại'
        }"?`
      )
    ) {
      return
    }
    setActionLoading(true)
    try {
      const pos = (await refreshLocation()) || userLocation
      await gpsCheckOut({
        record_id: activeRecord?.id,
        latitude: pos?.latitude ?? null,
        longitude: pos?.longitude ?? null,
        accuracy: pos?.accuracy ?? null,
      })
      showToast('Check-out thành công!')
      await loadState()
    } catch (err) {
      showToast(err?.response?.data?.detail || 'Lỗi check-out', 'error')
    } finally {
      setActionLoading(false)
    }
  }

  const handleToggleGeofence = async () => {
    try {
      if (!geofenceOn) {
        await startGeofenceMonitor(() => loadState())
        setGeofenceOn(true)
        showToast('Đã bật tự động Check-in / Check-out theo Geofencing!')
      } else {
        stopGeofenceMonitor()
        setGeofenceOn(false)
        showToast('Đã tắt tự động Geofencing.')
      }
    } catch (err) {
      showToast(err.message || 'Không thể bật Geofencing (kiểm tra quyền GPS)', 'error')
    }
  }

  const handleToggleInterval = async () => {
    try {
      if (!intervalOn) {
        await startIntervalPing()
        setIntervalOn(true)
        setLastPingAt(getLastPingAt())
        showToast('Đã bật theo dõi vị trí định kỳ (15 phút/lần).')
      } else {
        stopIntervalPing()
        setIntervalOn(false)
        showToast('Đã tắt theo dõi vị trí định kỳ.')
      }
    } catch (err) {
      showToast(err.message || 'Không thể bật theo dõi vị trí định kỳ', 'error')
    }
  }

  const handleManualPing = async () => {
    setPingBusy(true)
    try {
      const res = await triggerOnePing('manual')
      setLastPingAt(res?.recorded_at || new Date().toISOString())
      showToast('Đã gửi tọa độ GPS hiện tại lên hệ thống & Firebase!')
    } catch (err) {
      showToast(err.message || 'Lỗi gửi tọa độ GPS', 'error')
    } finally {
      setPingBusy(false)
    }
  }

  const handleCloseActive = async () => {
    if (!window.confirm('Đóng toàn bộ phiên chấm công đang mở của bạn?')) return
    try {
      const res = await gpsCloseActiveSessions()
      showToast(`Đã đóng ${res.data?.closed_count || 0} phiên đang mở.`)
      await loadState()
    } catch (err) {
      showToast(err?.response?.data?.detail || 'Không thể đóng phiên', 'error')
    }
  }

  const handleToggleReadNotif = async (item) => {
    try {
      await markGpsNotificationRead(item.id, !item.is_read)
      setNotifications((prev) =>
        prev.map((n) => (n.id === item.id ? { ...n, is_read: !item.is_read } : n))
      )
      setUnreadCount((c) => (item.is_read ? c + 1 : Math.max(0, c - 1)))
    } catch (_) {}
  }

  const handleMarkAllRead = async () => {
    try {
      await markAllGpsNotificationsRead()
      setNotifications((prev) => prev.map((n) => ({ ...n, is_read: true })))
      setUnreadCount(0)
    } catch (_) {}
  }

  const handleCreateNotif = async (e) => {
    e.preventDefault()
    if (!notifForm.title.trim()) {
      showToast('Vui lòng nhập tiêu đề thông báo', 'error')
      return
    }
    try {
      await adminCreateGpsNotification(notifForm)
      setShowCreateNotif(false)
      setNotifForm({
        title: '',
        content: '',
        notif_type: 'info',
        target_type: 'all',
        target_role: '',
        target_user: '',
        target_department: '',
        send_push: true,
      })
      showToast('Đã gửi thông báo & đồng bộ Firebase!')
      await loadNotifications()
    } catch (err) {
      showToast(err?.response?.data?.detail || 'Không thể gửi thông báo', 'error')
    }
  }

  const handleDeleteNotif = async (id) => {
    if (!window.confirm('Xoá thông báo này?')) return
    try {
      await adminDeleteGpsNotification(id)
      setNotifications((prev) => prev.filter((n) => n.id !== id))
      showToast('Đã xoá thông báo.')
    } catch (_) {}
  }

  const moduleTabs = (
    <nav className="gps-tabs gps-module-tabs" aria-label="Chức năng chấm công">
      <button type="button" className={`gps-tab ${activeTab === 'face' ? 'active' : ''}`} onClick={() => setActiveTab('face')}>
        <ScanFace size={16} /><span className="gps-tab-label-full">Khuôn mặt</span><span className="gps-tab-label-short">Khuôn mặt</span>
      </button>
      <button type="button" className={`gps-tab ${activeTab === 'gps' ? 'active' : ''}`} onClick={() => setActiveTab('gps')}>
        <Navigation size={16} /><span className="gps-tab-label-full">Chấm công GPS</span><span className="gps-tab-label-short">GPS</span>
      </button>
      <button type="button" className="gps-tab" onClick={() => { refreshLocation(); loadState() }}>
        <RefreshCw size={16} className={locLoading ? 'spin' : ''} /><span className="gps-tab-label-full">Cập nhật GPS</span><span className="gps-tab-label-short">Cập nhật</span>
      </button>
      <button type="button" className={`gps-tab ${activeTab === 'history' ? 'active' : ''}`} onClick={() => setActiveTab('history')}>
        <History size={16} /><span className="gps-tab-label-full">Lịch sử</span><span className="gps-tab-label-short">Lịch sử</span>
      </button>
      <button type="button" className={`gps-tab ${activeTab === 'leave' ? 'active' : ''}`} onClick={() => setActiveTab('leave')}>
        <CalendarOff size={16} /><span className="gps-tab-label-full">Nghỉ phép</span><span className="gps-tab-label-short">Nghỉ phép</span>
      </button>
      <button type="button" className={`gps-tab ${activeTab === 'notifications' ? 'active' : ''}`} onClick={() => setActiveTab('notifications')}>
        <Bell size={16} /><span className="gps-tab-label-full">Thông báo</span><span className="gps-tab-label-short">Thông báo</span>
        {unreadCount > 0 && <span className="gps-badge">{unreadCount}</span>}
      </button>
      <button type="button" className={`gps-tab ${activeTab === 'profile' ? 'active' : ''}`} onClick={() => setActiveTab('profile')}>
        <User size={16} /><span className="gps-tab-label-full">Hồ sơ & GPS</span><span className="gps-tab-label-short">Hồ sơ</span>
      </button>
      {isAdmin && (
        <button type="button" className={`gps-tab gps-tab-admin ${activeTab === 'enroll' ? 'active' : ''}`} aria-label="Cài đặt xác thực — duyệt dữ liệu chờ duyệt" onClick={() => setActiveTab('enroll')}>
          <Settings size={16} /><span className="gps-tab-label-full">Cài đặt xác thực</span><span className="gps-tab-label-short">Duyệt xác thực</span>
        </button>
      )}
    </nav>
  )

  return (
    <div className="gps-page">
      {toast && (
        <div className={`gps-toast ${toast.type === 'error' ? 'is-error' : 'is-success'}`}>
          {toast.type === 'error' ? <AlertTriangle size={16} /> : <CheckCircle2 size={16} />}
          <span>{String(toast.msg || '')}</span>
        </div>
      )}

      {/* Header chỉ ở tab phụ; tab khuôn mặt/lấy mẫu đưa khung hình lên cao nhất */}
      {activeTab !== 'face' && activeTab !== 'enroll' && (
      <div className="gps-header">
        <div>
          <h1 className="gps-title">
            <MapPin size={22} /> Chấm công GPS
          </h1>
          <p className="gps-subtitle">
            Xin chào, <strong>{stateData?.user?.full_name || sessionStorage.getItem('user_name') || 'Nhân viên'}</strong>
            {stateData?.user?.department ? ` · ${stateData.user.department}` : ''}
          </p>
        </div>
      </div>
      )}

      {stateError && (
        <div className="gps-state-error" role="alert">
          <AlertTriangle size={18} />
          <span>{stateError}</span>
          <button type="button" onClick={loadState} disabled={loadingState}>
            {loadingState ? 'Đang tải...' : 'Thử lại'}
          </button>
        </div>
      )}

      {loadingState && !stateData && !stateError && (
        <div className="gps-state-loading" role="status">Đang tải trạng thái chấm công GPS...</div>
      )}


      {/* TAB KHUÔN MẶT / CÀI ĐẶT LẤY MẪU: khung hình lên cao, tabs module ngay dưới khung */}
      {(activeTab === 'face' || activeTab === 'enroll') && (
        <FaceCheckCard
          userLocation={userLocation}
          refreshLocation={refreshLocation}
          isAdmin={isAdmin}
          showToast={showToast}
          onDone={loadState}
          view={activeTab === 'enroll' ? 'enroll' : 'check'}
          belowViewport={moduleTabs}
          autoCreate={autoCreateFace}
        />
      )}

      {/* TAB CHẤM CÔNG GPS: bản đồ + văn phòng + phiên hôm nay */}
      {activeTab === 'gps' && (
        <div className="gps-home-stack">
          {moduleTabs}
          <div className="gps-home-grid">
          <div className="gps-map-card">
            <GpsMap
              userLocation={userLocation}
              offices={offices}
              selectedOffice={selectedOffice}
              onOfficeSelect={setSelectedOffice}
              isInOfficeArea={Boolean(isInOfficeArea)}
            />
          </div>

          <div className="gps-control-card">
            {/* Danh sách văn phòng */}
            <div className="gps-section">
              <div className="gps-section-label">
                <Building2 size={15} /> Văn phòng / Điểm chấm công
              </div>
              {offices.length > 0 ? (
                <div className="gps-office-chips">
                  {offices.map((o) => (
                    <button
                      key={o.id}
                      type="button"
                      className={`gps-office-chip ${selectedOffice?.id === o.id ? 'selected' : ''}`}
                      onClick={() => setSelectedOffice(o)}
                    >
                      <Building2 size={14} />
                      <span>{o.name}</span>
                    </button>
                  ))}
                </div>
              ) : (
                <div className="gps-empty-inline">
                  Chưa có văn phòng/địa điểm chuẩn nào. Admin có thể thêm tại trang Quản lý Chấm công → Địa điểm chuẩn.
                </div>
              )}
            </div>

            {/* Trạng thái vị trí GPS */}
            <div
              className={`gps-distance-banner ${
                isWorkingRemotely
                  ? 'is-remote'
                  : isInOfficeArea
                  ? 'is-inside'
                  : 'is-outside'
              }`}
            >
              <div className="gps-distance-main">
                {isWorkingRemotely
                  ? `Đang làm việc từ xa (${LOCATION_TYPE_LABELS[activeRecord?.location_type] || activeRecord?.location_type || 'địa điểm khác'})`
                  : locLoading
                  ? 'Đang lấy tín hiệu GPS...'
                  : locError
                  ? locError
                  : !selectedOffice
                  ? 'Vui lòng chọn văn phòng'
                  : distanceM == null
                  ? 'Chưa xác định được vị trí'
                  : isInOfficeArea
                  ? `Bạn đang ở trong khu vực "${selectedOffice.name}"`
                  : `Bạn đang ở ngoài khu vực "${selectedOffice.name}"`}
              </div>
            </div>

            {/* Tổng quan phiên hôm nay */}
            <div className="gps-summary-grid">
              <div className="gps-summary-box">
                <span className="gps-summary-lbl">Check In</span>
                <strong className="gps-summary-val">
                  {fmtTime(activeRecord?.check_in || lastCompletedToday?.check_in)}
                </strong>
              </div>
              <div className="gps-summary-box">
                <span className="gps-summary-lbl">Check Out</span>
                <strong className="gps-summary-val">
                  {fmtTime(lastCompletedToday?.check_out)}
                </strong>
              </div>
              <div className="gps-summary-box">
                <span className="gps-summary-lbl">Tổng giờ</span>
                <strong className="gps-summary-val">
                  {isCheckedIn
                    ? 'Đang tính...'
                    : fmtDuration(lastCompletedToday?.duration_minutes)}
                </strong>
              </div>
            </div>

            <div className={`gps-status-pill ${isCheckedIn ? 'working' : 'idle'}`}>
              <Clock size={15} />
              <span>
                {attendanceStatus === 'WORKING'
                  ? `Đang làm việc tại: ${activeRecord?.office_name || activeRecord?.note || 'phiên hiện tại'}`
                  : attendanceStatus === 'COMPLETED_TODAY'
                  ? 'Đã hoàn thành phiên làm việc hôm nay'
                  : 'Chưa check-in hôm nay'}
              </span>
            </div>

            {/* Một chức năng duy nhất: nút chấm công khuôn mặt + toạ độ ở thẻ trên. */}

            {/* Chỉ báo tính năng tự động */}
            <div className="gps-mini-flags">
              <span className={`gps-flag ${geofenceOn ? 'on' : ''}`}>
                <ShieldCheck size={13} /> Auto Geofence: {geofenceOn ? 'BẬT' : 'TẮT'}
              </span>
              <span className={`gps-flag ${intervalOn ? 'on' : ''}`}>
                <Radio size={13} /> GPS Ping 15p: {intervalOn ? 'BẬT' : 'TẮT'}
              </span>
            </div>
          </div>
          </div>
        </div>
      )}

      {/* TAB 2: LỊCH SỬ CHẤM CÔNG */}
      {activeTab === 'history' && (<>
        {moduleTabs}
        <div className="gps-panel">
          <div className="gps-panel-top">
            <div className="gps-stats-row">
              <div className="gps-stat-chip green">
                <strong>{historyStats.present_count}</strong>
                <span>Ngày công</span>
              </div>
              <div className="gps-stat-chip blue">
                <strong>{historyStats.total_hours}h</strong>
                <span>Tổng giờ</span>
              </div>
              <div className="gps-stat-chip amber">
                <strong>{historyStats.late_count}</strong>
                <span>Đi muộn</span>
              </div>
              <div className="gps-stat-chip slate">
                <strong>{historyStats.total_sessions}</strong>
                <span>Số phiên</span>
              </div>
            </div>
            <input
              type="month"
              className="gps-month-input"
              value={historyMonth}
              onChange={(e) => setHistoryMonth(e.target.value)}
            />
          </div>

          {historyLoading ? (
            <div className="gps-empty">Đang tải lịch sử chấm công...</div>
          ) : historyItems.length === 0 ? (
            <div className="gps-empty">Chưa có bản ghi chấm công GPS nào trong tháng {historyMonth}.</div>
          ) : (
            <div className="gps-history-list">
              {historyItems.map((it) => (
                <div key={it.id} className="gps-history-card">
                  <div className="gps-history-head">
                    <div>
                      <strong>{fmtDate(it.check_in)}</strong>
                      <span className="gps-history-loc">
                        {it.office_name || it.note || 'Chấm công GPS'}
                      </span>
                    </div>
                    <div className="gps-history-badges">
                      <span className={`gps-type-badge ${it.location_type}`}>
                        {LOCATION_TYPE_LABELS[it.location_type] || it.location_type}
                      </span>
                      {it.is_auto && <span className="gps-auto-badge">Auto</span>}
                      {!it.check_out && <span className="gps-open-badge">Đang mở</span>}
                    </div>
                  </div>
                  <div className="gps-history-times">
                    <div>
                      <span>Check In</span>
                      <strong>{fmtTime(it.check_in)}</strong>
                    </div>
                    <div>
                      <span>Check Out</span>
                      <strong>{fmtTime(it.check_out)}</strong>
                    </div>
                    <div>
                      <span>Tổng giờ</span>
                      <strong>{fmtDuration(it.duration_minutes)}</strong>
                    </div>
                    {it.check_in_coords && (
                      <div>
                        <span>Tọa độ</span>
                        <a
                          href={`https://www.google.com/maps?q=${it.check_in_coords.latitude},${it.check_in_coords.longitude}`}
                          target="_blank"
                          rel="noreferrer"
                          className="gps-map-link"
                        >
                          Xem bản đồ <ExternalLink size={12} />
                        </a>
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </>)}

      {/* TAB 3: NGHỈ PHÉP */}
      {activeTab === 'leave' && (<>
        {moduleTabs}
        <div className="gps-panel gps-leave-bridge">
          <CalendarOff size={40} className="gps-leave-icon" />
          <h3>Quản lý Đơn nghỉ phép</h3>
          <p>
            Hệ thống GoldenFarm ICT đã tích hợp quy trình tạo & phê duyệt đơn nghỉ phép chuẩn.
            Bấm nút bên dưới để mở trang Nghỉ phép ngay.
          </p>
          <button
            type="button"
            className="gps-primary-btn is-checkin"
            onClick={() => navigate('/nghiphep')}
          >
            <CalendarOff size={18} />
            <span>Mở trang Nghỉ phép</span>
          </button>
        </div>
      </>)}

      {/* TAB 4: THÔNG BÁO HỆ THỐNG */}
      {activeTab === 'notifications' && (<>
        {moduleTabs}
        <div className="gps-panel">
          <div className="gps-panel-top">
            <div className="gps-notif-title">
              <strong>Thông báo chấm công & hệ thống</strong>
              {unreadCount > 0 && <span>({unreadCount} chưa đọc)</span>}
            </div>
            <div className="gps-notif-actions">
              {unreadCount > 0 && (
                <button type="button" className="gps-icon-btn" onClick={handleMarkAllRead}>
                  <CheckCheck size={15} /> Đã đọc hết
                </button>
              )}
              {isAdmin && (
                <button
                  type="button"
                  className="gps-primary-btn is-checkin small"
                  onClick={() => setShowCreateNotif(true)}
                >
                  <Plus size={15} /> Gửi thông báo
                </button>
              )}
            </div>
          </div>

          {notifLoading ? (
            <div className="gps-empty">Đang tải thông báo...</div>
          ) : notifications.length === 0 ? (
            <div className="gps-empty">Chưa có thông báo nào.</div>
          ) : (
            <div className="gps-notif-list">
              {notifications.map((n) => {
                const meta = NOTIF_TYPE_META[n.notif_type] || NOTIF_TYPE_META.info
                return (
                  <div
                    key={n.id}
                    className={`gps-notif-card ${n.is_read ? 'read' : 'unread'}`}
                    onClick={() => handleToggleReadNotif(n)}
                  >
                    <div
                      className="gps-notif-dot"
                      style={{ backgroundColor: n.is_read ? '#94a3b8' : meta.color }}
                    />
                    <div className="gps-notif-body">
                      <div className="gps-notif-meta">
                        <span style={{ color: n.is_read ? '#64748b' : meta.color, fontWeight: 600 }}>
                          {meta.label}
                        </span>
                        <span>{fmtRelative(n.created_at)}</span>
                      </div>
                      <h4>{n.title}</h4>
                      {n.content && <p>{n.content}</p>}
                      {n.created_by_name && (
                        <small>Từ: {n.created_by_name}</small>
                      )}
                    </div>
                    {isAdmin && (
                      <button
                        type="button"
                        className="gps-del-btn"
                        title="Xoá thông báo"
                        onClick={(e) => {
                          e.stopPropagation()
                          handleDeleteNotif(n.id)
                        }}
                      >
                        <Trash2 size={15} />
                      </button>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </>)}

      {/* TAB 5: HỒ SƠ & CÀI ĐẶT GPS */}
      {activeTab === 'profile' && (<>
        {moduleTabs}
        <div className="gps-panel">
          <div className="gps-profile-banner">
            <div className="gps-avatar">
              {String(stateData?.user?.full_name || 'NV').slice(0, 2).toUpperCase()}
            </div>
            <div>
              <h3>{stateData?.user?.full_name || sessionStorage.getItem('user_name')}</h3>
              <p>
                Mã NV: <strong>{stateData?.user?.employee_code}</strong>
                {stateData?.user?.department ? ` · ${stateData.user.department}` : ''}
              </p>
              <span className="gps-fb-pill">
                Firebase Firestore:{' '}
                {stateData?.firebase_configured ? 'Đã kết nối cấu hình' : 'Đang lưu cục bộ (chưa nạp key)'}
              </span>
            </div>
          </div>

          <div className="gps-settings-list">
            <div className="gps-setting-item">
              <div>
                <strong>Tự động chấm công Geofencing (Vào / Ra văn phòng)</strong>
                <p>
                  Tự động check-in khi vào bán kính văn phòng được gán và tự động check-out khi rời
                  khỏi khu vực.
                </p>
              </div>
              <label className="gps-switch">
                <input
                  type="checkbox"
                  checked={geofenceOn}
                  onChange={handleToggleGeofence}
                />
                <span className="gps-slider" />
              </label>
            </div>

            <div className="gps-setting-item">
              <div>
                <strong>Theo dõi vị trí định kỳ (15 phút / lần)</strong>
                <p>
                  Tự động gửi tọa độ GPS lên hệ thống & Firebase (`gps_pings`) mỗi 15 phút để đối
                  chiếu hiện diện.
                  {lastPingAt ? ` Lần cuối: ${fmtRelative(lastPingAt)}.` : ''}
                </p>
              </div>
              <label className="gps-switch">
                <input
                  type="checkbox"
                  checked={intervalOn}
                  onChange={handleToggleInterval}
                />
                <span className="gps-slider" />
              </label>
            </div>

            <div className="gps-setting-actions">
              <button
                type="button"
                className="gps-icon-btn"
                disabled={pingBusy}
                onClick={handleManualPing}
              >
                <Send size={15} />
                <span>{pingBusy ? 'Đang gửi...' : 'Gửi tọa độ GPS ngay'}</span>
              </button>
              {isCheckedIn && (
                <button
                  type="button"
                  className="gps-icon-btn danger"
                  onClick={handleCloseActive}
                >
                  <LogOut size={15} />
                  <span>Đóng phiên đang mở</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </>)}

      {/* MODAL: CHẤM CÔNG TỪ XA */}
      {showRemoteModal && (
        <div className="gps-modal-backdrop" onClick={() => setShowRemoteModal(false)}>
          <div className="gps-modal" onClick={(e) => e.stopPropagation()}>
            <div className="gps-modal-head">
              <h3>Chấm công tại địa điểm khác</h3>
              <button type="button" onClick={() => setShowRemoteModal(false)}>
                <X size={18} />
              </button>
            </div>
            <form onSubmit={handleRemoteCheckIn}>
              <label className="gps-field-label">Tên địa điểm / Ghi chú *</label>
              <input
                type="text"
                className="gps-input"
                placeholder="Vd: Đại lý A, Co.opmart Nguyễn Đình Chiểu, Đi công tác..."
                value={remoteNote}
                onChange={(e) => setRemoteNote(e.target.value)}
                autoFocus
                required
              />
              <label className="gps-field-label">Loại hình công việc</label>
              <div className="gps-remote-types">
                {['outlet', 'supermarket', 'province'].map((t) => (
                  <button
                    key={t}
                    type="button"
                    className={`gps-remote-chip ${remoteType === t ? 'selected' : ''}`}
                    onClick={() => setRemoteType(t)}
                  >
                    {LOCATION_TYPE_LABELS[t]}
                  </button>
                ))}
              </div>
              <div className="gps-modal-foot">
                <button
                  type="button"
                  className="gps-secondary-btn"
                  onClick={() => setShowRemoteModal(false)}
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  className="gps-primary-btn is-checkin"
                  disabled={actionLoading}
                >
                  {actionLoading ? 'Đang gửi...' : 'Xác nhận Check-in'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: ADMIN GỬI THÔNG BÁO MỚI */}
      {showCreateNotif && (
        <div className="gps-modal-backdrop" onClick={() => setShowCreateNotif(false)}>
          <div className="gps-modal" onClick={(e) => e.stopPropagation()}>
            <div className="gps-modal-head">
              <h3>Gửi thông báo mới (Firebase + Push)</h3>
              <button type="button" onClick={() => setShowCreateNotif(false)}>
                <X size={18} />
              </button>
            </div>
            <form onSubmit={handleCreateNotif}>
              <label className="gps-field-label">Tiêu đề *</label>
              <input
                type="text"
                className="gps-input"
                value={notifForm.title}
                onChange={(e) => setNotifForm((f) => ({ ...f, title: e.target.value }))}
                required
              />
              <label className="gps-field-label">Nội dung</label>
              <textarea
                className="gps-input"
                rows={3}
                value={notifForm.content}
                onChange={(e) => setNotifForm((f) => ({ ...f, content: e.target.value }))}
              />
              <div className="gps-form-row">
                <div>
                  <label className="gps-field-label">Mức độ</label>
                  <select
                    className="gps-input"
                    value={notifForm.notif_type}
                    onChange={(e) => setNotifForm((f) => ({ ...f, notif_type: e.target.value }))}
                  >
                    <option value="info">Thông tin</option>
                    <option value="warning">Cảnh báo</option>
                    <option value="urgent">Khẩn cấp</option>
                    <option value="system">Hệ thống</option>
                  </select>
                </div>
                <div>
                  <label className="gps-field-label">Đối tượng nhận</label>
                  <select
                    className="gps-input"
                    value={notifForm.target_type}
                    onChange={(e) => setNotifForm((f) => ({ ...f, target_type: e.target.value }))}
                  >
                    <option value="all">Tất cả nhân viên</option>
                    <option value="department">Theo phòng ban</option>
                    <option value="role">Theo vai trò</option>
                    <option value="user">1 nhân viên (Mã NV)</option>
                  </select>
                </div>
              </div>
              {notifForm.target_type === 'department' && (
                <input
                  type="text"
                  className="gps-input"
                  placeholder="Tên phòng ban..."
                  value={notifForm.target_department}
                  onChange={(e) => setNotifForm((f) => ({ ...f, target_department: e.target.value }))}
                />
              )}
              {notifForm.target_type === 'role' && (
                <select
                  className="gps-input"
                  value={notifForm.target_role}
                  onChange={(e) => setNotifForm((f) => ({ ...f, target_role: e.target.value }))}
                >
                  <option value="">-- Chọn vai trò --</option>
                  <option value="user">user</option>
                  <option value="head">head</option>
                  <option value="deputy">deputy</option>
                  <option value="admin">admin</option>
                </select>
              )}
              {notifForm.target_type === 'user' && (
                <input
                  type="text"
                  className="gps-input"
                  placeholder="Nhập mã NV (vd: GF001)..."
                  value={notifForm.target_user}
                  onChange={(e) => setNotifForm((f) => ({ ...f, target_user: e.target.value }))}
                />
              )}
              <label className="gps-checkbox-row">
                <input
                  type="checkbox"
                  checked={notifForm.send_push}
                  onChange={(e) => setNotifForm((f) => ({ ...f, send_push: e.target.checked }))}
                />
                <span>Gửi kèm thông báo đẩy (FCM / Web Push)</span>
              </label>
              <div className="gps-modal-foot">
                <button
                  type="button"
                  className="gps-secondary-btn"
                  onClick={() => setShowCreateNotif(false)}
                >
                  Hủy
                </button>
                <button type="submit" className="gps-primary-btn is-checkin">
                  Gửi thông báo
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
