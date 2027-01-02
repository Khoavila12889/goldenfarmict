import React, { useState, useEffect, useRef } from 'react'
import { Outlet, NavLink, useNavigate, useLocation } from 'react-router-dom'
import { 
  LayoutDashboard, Users, Monitor, Key, Ticket, CheckCircle, 
  Settings, Calendar, Receipt, Folder, Shield, Menu, X, User, 
  Lock, Eye, EyeOff, CheckSquare, HelpCircle, Activity, MessageSquare,
  CalendarOff, Bot, PenTool, SlidersHorizontal, Printer, FileSpreadsheet, Archive, ShoppingCart, Mail, BarChart3, BellRing, ClipboardCheck, FlaskConical, Smartphone, MapPin, ScanLine,
} from 'lucide-react'
import PhosphorDuotoneIcon from './PhosphorDuotoneIcon'
import { changePassword, getProfile, getChatRooms, getPendingIncomingCall, markChatPresenceOffline, apiUrl } from '../services/api'
import { initPush } from '../services/push'
import { syncServerDefaultSounds } from '../services/chatSounds'
import { reportDevice } from '../services/deviceReport'
import { checkNativeUpdate, snoozeNativeUpdate, installNativeUpdate, installDownloadedApk, openInstallPermissionSettings } from '../services/appUpdate'
import { initGpsBackgroundServices, stopAllGpsBackgroundServices } from '../services/gpsTracking'
import { isGpsPlatformAllowed } from '../services/platform'
import { isDesktopPc } from './DesktopGate'
import assistantGif from '../assets/farm-ai.gif?inline'
import assistantStill from '../assets/farm-ai.png?inline'
import { driver } from 'driver.js'
import 'driver.js/dist/driver.css'
import BrandLogo from './BrandLogo'
import FaceTemplatePrompt from './FaceTemplatePrompt'
import { isWelcomeTourPending, markWelcomeTourSeen, WELCOME_TOUR_AUTO_DISMISS_MS } from '../utils/welcomeTour'

const iconMap = {
  dashboard: LayoutDashboard,
  ncud: FlaskConical,
  todos: CheckSquare,
  chat: MessageSquare,
  mail: Mail,
  employees: Users,
  equipment: Monitor,
  licenses: Key,
  tickets: Ticket,
  approvals: CheckCircle,
  workflows: Settings,
  bookings: Calendar,
  nghiphep: CalendarOff,
  documents: Folder,
  scanDocuments: ScanLine,
  salary: Receipt,
  salaryAdmin: Receipt,
  profile: User,
  permissions: Shield,
  monitor: Activity,
  help: HelpCircle,
  drawioTools: PenTool,
  formulaPrint: Printer,
  formulaManage: FileSpreadsheet,
  backups: Archive,
  adminSettings: SlidersHorizontal,
  orders: ShoppingCart,
  devices: Smartphone,
  reports: BarChart3,
  waRecords: BellRing,
  zaloRecords: BellRing,
  attendance: ClipboardCheck,
  gpsAttendance: MapPin,
  botDemo: Bot,
}

const allNavItems = [
  { path: '/', label: 'Trang chủ', icon: 'dashboard', roles: ['user', 'head', 'deputy', 'manager', 'admin'] },
  { path: '/reports', label: 'Báo cáo', icon: 'reports', roles: ['head', 'deputy', 'manager', 'admin'] },
  { path: '/wa-records', label: 'Thông báo WhatsApp', icon: 'waRecords', roles: ['admin'] },
  { path: '/zalo-records', label: 'Thông báo Zalo', icon: 'zaloRecords', roles: ['admin'] },
  { path: '/attendance', label: 'Chấm công Zalo, WA & GPS', icon: 'attendance', roles: ['admin'] },
  { path: '/cham-cong-gps', label: 'Chấm công GPS', icon: 'gpsAttendance', roles: ['user', 'head', 'deputy', 'manager', 'admin'] },
  { path: '/todos', label: 'Công việc (Todos)', icon: 'todos', roles: ['user', 'head', 'deputy', 'manager', 'admin'] },
  { path: '/chat', label: 'Tin nhắn', icon: 'chat', roles: ['user', 'head', 'deputy', 'manager', 'admin'] },
  { path: '/bot-demo', label: 'Trợ lý AI (demo)', icon: 'botDemo', roles: ['user', 'head', 'deputy', 'manager', 'admin'] },
  { path: '/mail', label: 'Mail', icon: 'mail', roles: ['user', 'head', 'deputy', 'manager', 'admin'] },
  { path: '/employees', label: 'Nhân viên', icon: 'employees', roles: ['head', 'deputy', 'manager', 'admin'] },
  { path: '/equipment', label: 'Thiết bị', icon: 'equipment', roles: ['head', 'deputy', 'manager', 'admin'] },
  { path: '/licenses', label: 'License Keys', icon: 'licenses', roles: ['head', 'deputy', 'manager', 'admin'] },
  { path: '/tickets', label: 'Tickets', icon: 'tickets', roles: ['user', 'head', 'deputy', 'manager', 'admin'] },
  { path: '/orders', label: 'Đơn hàng', icon: 'orders', roles: ['admin'] },
  { path: '/approvals', label: 'Phê duyệt', icon: 'approvals', roles: ['user', 'head', 'deputy', 'manager', 'admin'] },
  { path: '/workflows', label: 'Quy trình', icon: 'workflows', roles: ['head', 'deputy', 'manager', 'admin'] },
  { path: '/bookings', label: 'Lịch(Booking)', icon: 'bookings', roles: ['user', 'head', 'deputy', 'manager', 'admin'] },
  { path: '/nghiphep', label: 'Nghỉ phép', icon: 'nghiphep', roles: ['user', 'head', 'deputy', 'manager', 'admin'] },
  { path: '/documents', label: 'Tài liệu', icon: 'documents', roles: ['user', 'head', 'deputy', 'manager', 'admin'] },
  { path: '/scan-documents', label: 'Scan tài liệu', icon: 'scanDocuments', roles: ['user', 'head', 'deputy', 'manager', 'admin'] },
  { path: '/tools/drawio', label: 'Vẽ sơ đồ', icon: 'drawioTools', roles: ['user', 'head', 'deputy', 'manager', 'admin'] },
  { path: '/formulas/print', label: '🏭 In công thức', icon: 'formulaPrint', roles: ['user', 'head', 'deputy', 'manager', 'admin'] },
  { path: '/formulas/manage', label: '📋 Quản lý công thức', icon: 'formulaManage', roles: ['user', 'head', 'deputy', 'manager', 'admin'] },
  { path: '/ncud', label: '🧪 Trợ lý NCUD', icon: 'ncud', roles: ['user', 'head', 'deputy', 'manager', 'admin'] },
  { path: '/salary-slip', label: 'Phiếu lương', icon: 'salary', roles: ['user', 'head', 'deputy', 'manager', 'admin'] },
  { path: '/salary-slip-admin', label: 'Quản lý lương', icon: 'salaryAdmin', roles: ['head', 'deputy', 'manager', 'admin'] },
  { path: '/devices', label: 'Điện thoại nhân viên', icon: 'devices', roles: ['admin'] },
  { path: '/admin/settings', label: 'Cài đặt', icon: 'adminSettings', roles: ['admin'] },
  { path: '/ai-business-studio', label: 'AI Business Studio', icon: 'botDemo', roles: ['admin'] },
  { path: '/help', label: 'Trợ giúp', icon: 'help', roles: ['user', 'head', 'deputy', 'manager', 'admin'] },
]

const MODULE_MAP = {
  '/': 'dashboard',
  '/todos': 'todos',
  '/chat': 'chat',
  '/mail': 'mail',
  '/employees': 'employees',
  '/equipment': 'equipment',
  '/licenses': 'licenses',
  '/tickets': 'tickets',
  '/reports': 'reports',
  '/wa-records': 'wa-records',
  '/zalo-records': 'zalo-records',
  '/attendance': 'attendance',
  '/orders': 'orders',
  '/approvals': 'approvals',
  '/workflows': 'workflows',
  '/bookings': 'bookings',
  '/nghiphep': 'nghiphep',
  '/documents': 'documents',
  '/scan-documents': 'scan-documents',
  '/salary-slip': 'salary',
  '/salary-slip-admin': 'salary-admin',
  '/tools/drawio': 'drawio',
  '/formulas/print': 'factory-printing',
  '/formulas/manage': 'formula-management',
  '/admin/settings': 'settings',
  '/help': 'help',
}

export default function Layout() {
  const [isSidebarOpen, setIsSidebarOpen] = useState(false)
  const [showUserPopup, setShowUserPopup] = useState(false)
  const location = useLocation()
  const showAssistant = isDesktopPc() && !location.pathname.startsWith('/bot-demo')
  const [ncudOpen, setNcudOpen] = useState(() => location.pathname.startsWith('/ncud'))
  
  // States cho Topbar Auto-hide
  const [isTopbarVisible, setIsTopbarVisible] = useState(true)
  const [isTourActive, setIsTourActive] = useState(() =>
    isWelcomeTourPending(sessionStorage.getItem('user_code')))

  const [oldPwd, setOldPwd] = useState('')
  const [newPwd, setNewPwd] = useState('')
  const [confirmPwd, setConfirmPwd] = useState('')
  const [showOld, setShowOld] = useState(false)
  const [showNew, setShowNew] = useState(false)
  const [showConfirm, setShowConfirm] = useState(false)
  const [pwdMsg, setPwdMsg] = useState('')
  const [pwdOk, setPwdOk] = useState(false)
  const [pwdLoading, setPwdLoading] = useState(false)
  const [userPerms, setUserPerms] = useState(null)
  const [profileData, setProfileData] = useState(null)
  
  const navigate = useNavigate()
  const userCode = sessionStorage.getItem('user_code')
  const userRole = sessionStorage.getItem('user_role')
  const userDepartment = sessionStorage.getItem('user_department')

  const [userName, setUserName] = useState(
    sessionStorage.getItem('user_name') || sessionStorage.getItem('full_name') || userCode || 'Nhân viên'
  )

  // Đăng ký nhận thông báo đẩy (FCM trên APK / Web Push trên web) — 1 lần
  useEffect(() => {
    try { initPush() } catch { /* push lỗi không chặn app */ }
    try { void syncServerDefaultSounds() } catch { /* noop */ }
    try { initGpsBackgroundServices() } catch { /* GPS nền lỗi không chặn app */ }
    return () => { try { stopAllGpsBackgroundServices() } catch { /* noop */ } }
  }, [])

  // Native (màn hình gọi đến) điều hướng SPA không reload trang.
  useEffect(() => {
    window.__gfNavigate = (url) => navigate(url)
    return () => { if (window.__gfNavigate) delete window.__gfNavigate }
  }, [navigate])

  // Tự động kiểm tra cuộc gọi đến đang chờ khi mở app / quay lại app từ thông báo
  // (đảm bảo kể cả khi app vừa khởi động từ trạng thái bị tắt hoặc đang ở Dashboard,
  // hệ thống tự chuyển thẳng sang /chat để hiện giao diện Nghe / Từ chối ngay lập tức).
  useEffect(() => {
    let alive = true
    let inFlight = false
    const checkPendingCall = async () => {
      if (!alive || document.hidden || inFlight) return
      if (window.location.pathname.startsWith('/chat')) return
      inFlight = true
      try {
        const res = await getPendingIncomingCall()
        if (alive && res?.data?.has_call && !window.location.pathname.startsWith('/chat')) {
          const p = new URLSearchParams({ incoming_call: '1' })
          if (res.data.call_id) p.set('call_id', res.data.call_id)
          if (res.data.room_id) p.set('room_id', res.data.room_id)
          try {
            if (new URLSearchParams(window.location.search).get('auto_answer') === '1') p.set('auto_answer', '1')
          } catch { /* noop */ }
          navigate(`/chat?${p}`)
        }
      } catch { /* noop */ } finally { inFlight = false }
    }
    checkPendingCall()
    const onVisible = () => { if (!document.hidden) checkPendingCall() }
    const onFocus = () => checkPendingCall()
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onFocus)
    const timer = setInterval(checkPendingCall, 12000)
    return () => {
      alive = false
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', onFocus)
    }
  }, [navigate])

  // Badge tin chưa đọc ở tab Chat thanh đáy mobile (thay bong bóng chat
  // nổi đã bỏ 2026-12-15): poll 30s khi màn ≤767px và tab đang hiện.
  const [chatUnread, setChatUnread] = useState(0)
  useEffect(() => {
    let alive = true
    const refresh = async () => {
      if (window.innerWidth > 767 || document.hidden) return
      try {
        const res = await getChatRooms()
        const rooms = res.data?.data || []
        const me = sessionStorage.getItem('user_code') || ''
        const count = rooms.reduce((sum, room) => {
          const explicit = Number(room.unread_count ?? room.unread ?? 0)
          if (explicit > 0) return sum + explicit
          const last = room.last_message
          if (!last || last.sender_id === me || last.recalled_at) return sum
          return sum + (Array.isArray(last.read_by) && last.read_by.includes(me) ? 0 : 1)
        }, 0)
        if (alive) setChatUnread(count)
      } catch (_) { /* badge không hiện, tab Chat vẫn mở được */ }
    }
    refresh()
    const timer = window.setInterval(refresh, 60000)
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('focus', refresh)
    return () => {
      alive = false
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
      window.removeEventListener('focus', refresh)
    }
  }, [location.pathname])

  // Báo thông tin điện thoại về server (IT bảo trì) — tối đa 1 lần/12 giờ
  useEffect(() => { reportDevice() }, [])

  // Có bản APK mới (thay đổi native) thì hiện banner mời cập nhật
  const [apkUpdate, setApkUpdate] = useState(null)
  // Cập nhật APK trong app: idle | downloading | verifying |
  // need_permission | installing | error (kèm % và thông báo ngắn).
  const [apkInstall, setApkInstall] = useState({ stage: 'idle', percent: 0, message: '' })
  const apkInstallRef = useRef(apkInstall)
  apkInstallRef.current = apkInstall
  const runApkInstall = async (retryDownloaded = false) => {
    if (!apkUpdate || ['downloading', 'verifying', 'installing'].includes(apkInstallRef.current.stage)) return
    setApkInstall({ stage: 'downloading', percent: 0, message: 'Đang tải bản mới…' })
    try {
      const onProgress = (e) => setApkInstall({
        stage: e?.stage || 'downloading',
        percent: Number(e?.percent) || 0,
        message: e?.message || '',
      })
      const res = retryDownloaded
        ? await installDownloadedApk()
        : await installNativeUpdate(apkUpdate, onProgress)
      if (res?.status === 'need_permission') {
        setApkInstall({ stage: 'need_permission', percent: 100, message: 'Đã tải xong. Bật “Cho phép cài ứng dụng” cho GoldenFarm rồi quay lại bấm Cài đặt.' })
      } else if (res?.status === 'browser') {
        setApkInstall({ stage: 'idle', percent: 0, message: '' })
      } else {
        setApkInstall({ stage: 'installing', percent: 100, message: 'Đang mở trình cài đặt…' })
      }
    } catch (e) {
      setApkInstall({ stage: 'error', percent: 0, message: String(e?.message || e || 'Cập nhật thất bại.') })
    }
  }
  useEffect(() => {
    let alive = true
    const check = () => {
      if (document.visibilityState === 'hidden') return
      if (apkInstallRef.current.stage === 'need_permission') {
        installDownloadedApk().then(res => {
          if (!alive) return
          if (res?.status === 'installing') setApkInstall({ stage: 'installing', percent: 100, message: 'Đang mở trình cài đặt…' })
        }).catch(() => { /* chưa cấp quyền: giữ banner hướng dẫn */ })
      }
      checkNativeUpdate().then(info => { if (alive && info) setApkUpdate(info) })
    }
    check()
    const timer = setInterval(check, 2 * 60 * 1000)
    document.addEventListener('visibilitychange', check)
    window.addEventListener('focus', check)
    return () => {
      alive = false
      clearInterval(timer)
      document.removeEventListener('visibilitychange', check)
      window.removeEventListener('focus', check)
    }
  }, [])

  // ─── LOGIC AUTO HIDE TOPBAR BẰNG TỌA ĐỘ CHUỘT ─────────────────
  useEffect(() => {
    let hideTimer

    const handleMouseMove = (e) => {
      if (isTourActive || isSidebarOpen || showUserPopup) {
        setIsTopbarVisible(true)
        clearTimeout(hideTimer)
        return
      }

      if (e.clientY <= 60) {
        setIsTopbarVisible(true)
        clearTimeout(hideTimer)
      } else {
        clearTimeout(hideTimer)
        hideTimer = setTimeout(() => {
          setIsTopbarVisible(false)
        }, 2500)
      }
    }

    window.addEventListener('mousemove', handleMouseMove)

    hideTimer = setTimeout(() => {
      if (!isTourActive && !isSidebarOpen && !showUserPopup) {
        setIsTopbarVisible(false)
      }
    }, 3000)

    return () => {
      window.removeEventListener('mousemove', handleMouseMove)
      clearTimeout(hideTimer)
    }
  }, [isTourActive, isSidebarOpen, showUserPopup])

  useEffect(() => {
    const handleProfileUpdate = () => {
      const updatedName = sessionStorage.getItem('user_name') || sessionStorage.getItem('full_name') || userCode || 'Nhân viên'
      setUserName(updatedName)
    }
    window.addEventListener('profileUpdated', handleProfileUpdate)
    return () => window.removeEventListener('profileUpdated', handleProfileUpdate)
  }, [userCode])

  // Lấy phân quyền động từ Backend — tất cả user kể cả admin
  useEffect(() => {
    const stored = sessionStorage.getItem('user_permissions')
    if (stored) {
      try { setUserPerms(JSON.parse(stored)) } catch (_) {}
    }
    fetch(apiUrl(`/auth/permissions?employee_code=${userCode}`))
      .then(r => r.json())
      .then(d => {
        const perms = d.data || {}
        setUserPerms(perms)
        sessionStorage.setItem('user_permissions', JSON.stringify(perms))
      })
      .catch(() => { /* keep existing value */ })
  }, [userCode])

  // Tour hướng dẫn
  useEffect(() => {
    if (!isTourActive) return

    let sidebarDriver = null
    let tilePoll = null
    let tileTimer = null
    let autoTimer = null

    const handleTourFinish = () => {
      if (autoTimer) { clearTimeout(autoTimer); autoTimer = null }
      markWelcomeTourSeen(userCode)
      setIsTourActive(false)
    }

    // Nút "Bỏ qua" rõ chữ trong popover tour (driver.js chỉ có nút X):
    // bấm là kết thúc tour, ở lại Dashboard, không hiện lại.
    const addSkipButton = (popover, getDriver) => {
      const footer = popover?.footerButtons
      if (!footer || footer.querySelector('.gf-tour-skip')) return
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'gf-tour-skip'
      btn.textContent = 'Bỏ qua'
      btn.addEventListener('click', () => {
        try { getDriver()?.destroy() } catch { /* noop */ }
        handleTourFinish()
      })
      footer.prepend(btn)
    }

    // Mobile lần đầu: ở Dashboard trước, highlight ô Phiếu lương ngay trên
    // Dashboard. Chỉ khi bấm "Xem ngay" mới vào Phiếu lương; đóng/bỏ qua
    // thì ở lại Dashboard dùng app bình thường, tour không lặp lại.
    const startMobileTour = () => {
      // Mở app từ thông báo/deep-link vào thẳng màn khác: không kéo
      // user về Dashboard, coi như tour phiên này đã qua.
      if (location.pathname !== '/') {
        handleTourFinish()
        return
      }
      let tries = 0
      tilePoll = setInterval(() => {
        const tile = document.querySelector('[data-tour="salary-mobile"]')
        tries += 1
        if (!tile && tries < 25) return
        clearInterval(tilePoll)
        tilePoll = null
        if (!tile) { handleTourFinish(); return }
        // Tour 1 bước ngắn như cũ (anh chốt 21/12/2026): cuộn thẳng tới
        // ô Phiếu lương, chỉ Xem ngay / Bỏ qua, không Tiếp/Quay lại.
        tile.scrollIntoView({ block: 'center', behavior: 'smooth' })
        tileTimer = setTimeout(() => {
          sidebarDriver = driver({
            animate: true,
            popoverClass: 'tour-popover',
            doneBtnText: 'Xem ngay',
            showButtons: ['next', 'close'],
            onPopoverRender: (popover) => addSkipButton(popover, () => sidebarDriver),
            steps: [{
              element: '[data-tour="salary-mobile"]',
              popover: {
                title: 'Phiếu lương',
                description: 'Dashboard → Thu nhập & Tài nguyên → Phiếu lương. Nhấn "Xem ngay" để mở.',
                side: 'bottom',
                align: 'center',
              },
            }],
            onDoneClick: () => {
              sidebarDriver.destroy()
              handleTourFinish()
              navigate('/salary-slip')
            },
            onDestroyed: handleTourFinish,
          })
          sidebarDriver.drive()
          // Tự tắt sau 5 giây nếu user không bấm Xem ngay/Bỏ qua.
          autoTimer = setTimeout(() => {
            try { sidebarDriver?.destroy() } catch { /* noop */ }
            handleTourFinish()
          }, WELCOME_TOUR_AUTO_DISMISS_MS)
        }, 300)
      }, 200)
    }

    const startSidebarTour = () => {
      if (window.innerWidth <= 767) {
        startMobileTour()
        return
      }
      setIsSidebarOpen(true)

      setTimeout(() => {
        const salaryEl = document.querySelector('[data-tour="salary"]')
        if (!salaryEl) {
          handleTourFinish()
          navigate('/salary-slip')
          return
        }

        sidebarDriver = driver({
          animate: true,
          popoverClass: 'tour-popover',
          doneBtnText: 'Xem ngay',
          showButtons: ['next', 'close'],
          onPopoverRender: (popover) => addSkipButton(popover, () => sidebarDriver),
          steps: [{
            element: '[data-tour="salary"]',
            popover: {
              title: 'Phiếu lương',
              description: 'Nhấn "Xem ngay" để mở phiếu lương của bạn.',
              side: 'right',
            },
          }],
          onDoneClick: () => {
            sidebarDriver.destroy()
            handleTourFinish()
            navigate('/salary-slip')
          },
          onDestroyed: handleTourFinish,
        })
        sidebarDriver.drive()
      }, 400)
    }

    // Tour 1 bước chỉ thẳng Phiếu lương, mobile lẫn desktop.
    const showTimer = setTimeout(startSidebarTour, 200)

    return () => {
      clearTimeout(showTimer)
      clearTimeout(tileTimer)
      if (autoTimer) clearTimeout(autoTimer)
      if (tilePoll) clearInterval(tilePoll)
      if (sidebarDriver && sidebarDriver.isActive()) sidebarDriver.destroy()
    }
  }, [navigate, userRole, isTourActive, location.pathname, userCode])

  // ─── HÀM KIỂM TRA QUYỀN TRUY CẬP MODULE CHUẨN RBAC ──────────────────
  function hasModuleAccess(path) {
    if (path === '/' || path === '/help' || path === '/chat' || path === '/bot-demo') return true
    // Chấm công GPS chỉ APK Android / PWA iOS: desktop/web không hiện menu.
    if (path === '/cham-cong-gps') {
      if (!isGpsPlatformAllowed()) return false
      if (userRole === 'admin') return true
      const gpsPerms = userPerms !== null ? userPerms : (() => {
        try { return JSON.parse(sessionStorage.getItem('user_permissions') || 'null') } catch { return null }
      })()
      if (gpsPerms?.['gps-attendance'] !== undefined) return !!gpsPerms['gps-attendance']?.can_view
      return ['user', 'head', 'deputy', 'manager', 'admin'].includes(userRole)
    }
    if (path === '/ai-business-studio') return userRole === 'admin'
    if (userRole === 'admin') return true
    if (path === '/ncud') return (userDepartment || '') === 'Nghiên cứu ứng dụng'
    if (path === '/permissions') return false
    if (path === '/tools/drawio' || path === '/formulas/print' || path === '/formulas/manage') {
      // Vẽ sơ đồ + In/Quản lý công thức mặc định ẩn: chỉ admin (đã
      // return ở trên) hoặc user được cấp Xem trong Phân quyền.
      const dp = userPerms !== null ? userPerms : (() => {
        try { return JSON.parse(sessionStorage.getItem('user_permissions') || 'null') } catch { return null }
      })()
      const key = path === '/tools/drawio' ? 'drawio'
        : path === '/formulas/print' ? 'factory-printing' : 'formula-management'
      return !!dp?.[key]?.can_view
    }
    if (path === '/admin/settings') {
      // Cài đặt: attendance.can_edit (Chấm công GPS) hoặc
      // permission-diagram.can_view (Sơ đồ phân quyền) được vào.
      const sp = userPerms !== null ? userPerms : (() => {
        try { return JSON.parse(sessionStorage.getItem('user_permissions') || 'null') } catch { return null }
      })()
      return !!sp?.attendance?.can_edit || !!sp?.['permission-diagram']?.can_view
    }

    const moduleKey = MODULE_MAP[path]
    if (!moduleKey) return false

    // 1. Dùng runtime state (từ API fetch hoặc sessionStorage)
    const perms = userPerms !== null ? userPerms : (() => {
      try { return JSON.parse(sessionStorage.getItem('user_permissions') || 'null') } catch { return null }
    })()

    if (perms && typeof perms === 'object') {
      if (perms[moduleKey] !== undefined) return !!perms[moduleKey]?.can_view
      // Được cấp module con hoặc "Reset mật khẩu" → cho vào trang Nhân viên
      if (path === '/employees') {
        const pr = perms['password-reset']
        if (pr && (pr.can_view || pr.can_edit)) return true
        if (perms['employees.import']?.can_edit || perms['employees.delete']?.can_edit) return true
      }
      return false
    }

    // 2. Fallback static role config (chờ API load lần đầu)
    const navItem = allNavItems.find(i => i.path === path)
    return navItem?.roles?.includes(userRole) ?? false
  }

  async function handleLogout() {
    stopAllGpsBackgroundServices()
    try { await markChatPresenceOffline() } catch { /* đăng xuất vẫn tiếp tục */ }
    sessionStorage.clear()
    try { localStorage.removeItem('gf_session') } catch { /* noop */ }
    navigate('/login')
  }

  function handleOpenProfile() {
    navigate('/profile')
    closeMenu()
  }

  function toggleUserPopup() {
    setShowUserPopup(s => !s)
    setOldPwd(''); setNewPwd(''); setConfirmPwd(''); setPwdMsg('')
    if (!showUserPopup) {
      getProfile(userCode).then(r => {
        const d = r.data?.data
        if (d) {
          setProfileData(d)
          setUserName(d.full_name || userName)
          sessionStorage.setItem('user_name', d.full_name || '')
        }
      }).catch(() => {})
    }
  }

  async function handleChangePwd(e) {
    e.preventDefault(); setPwdMsg('')
    if (!oldPwd || !newPwd || !confirmPwd) { setPwdMsg('Điền đầy đủ thông tin'); setPwdOk(false); return }
    if (newPwd.length < 4) { setPwdMsg('Mật khẩu mới phải ≥ 4 ký tự'); setPwdOk(false); return }
    if (newPwd !== confirmPwd) { setPwdMsg('Mật khẩu mới không khớp'); setPwdOk(false); return }
    setPwdLoading(true)
    try {
      const res = await changePassword(userCode, oldPwd, newPwd)
      setPwdMsg(res.data.message || 'Đổi mật khẩu thành công'); setPwdOk(true)
      setOldPwd(''); setNewPwd(''); setConfirmPwd('')
    } catch (err) {
      const d = err.response?.data?.detail
      setPwdMsg(typeof d === 'string' ? d : 'Lỗi đổi mật khẩu'); setPwdOk(false)
    } finally { setPwdLoading(false) }
  }

  const navItems = allNavItems.filter(item => hasModuleAccess(item.path))

  function closeMenu() { setIsSidebarOpen(false) }

  return (
    <div className={`layout ${!isTopbarVisible ? 'topbar-hidden' : ''} ${location.pathname === '/' ? 'is-dashboard' : ''} ${apkUpdate ? 'has-apk-update' : ''}`}>
      <style>{`
        :root {
          --bk-primary: #0a5b35;
          --bk-primary-light: #12804b;
          --bk-primary-dark: #063d23;
          --bk-on-primary: #ffffff;
          --bk-on-primary-muted: rgba(255, 255, 255, 0.75);
        }
        * { margin: 0; padding: 0; box-sizing: border-box; }
        body { background: #f4f7fb; }
        .layout { display: flex; flex-direction: column; min-height: 100vh; font-family: 'Inter', sans-serif; }

        .bk-topbar-trigger {
          position: fixed; top: 0; left: 0; width: 100%; height: 15px;
          z-index: 101; 
        }

        .bk-topbar {
          display: grid;
          grid-template-columns: 1fr auto 1fr;
          align-items: center;
          position: fixed; top: 0; left: 0; width: 100%; z-index: 102;
          height: calc(52px + env(safe-area-inset-top, 0px));
          padding: env(safe-area-inset-top, 0px) 0.75rem 0;
          background: var(--bk-primary); color: var(--bk-on-primary);
          box-shadow: 0 2px 8px rgba(0,0,0,0.15);
          transition: background-color 0.35s ease, box-shadow 0.35s ease;
        }

        .bk-topbar-left { display: flex; justify-content: flex-start; }
        .bk-topbar-center { display: flex; justify-content: center; transition: all 0.3s ease; }
        .bk-topbar-right { display: flex; justify-content: flex-end; transition: all 0.3s ease; }

        .layout.topbar-hidden .bk-topbar {
          background-color: transparent;
          box-shadow: none;
          pointer-events: none; 
        }

        .layout.topbar-hidden .bk-topbar-center,
        .layout.topbar-hidden .bk-topbar-right .user-btn {
          opacity: 0;
          visibility: hidden;
          transform: translateY(-20px);
        }

        .layout.topbar-hidden .bk-topbar-btn.menu-btn {
          opacity: 1;
          visibility: visible;
          transform: translateY(0);
          pointer-events: auto;
          background-color: var(--bk-primary);
          box-shadow: 0 4px 12px rgba(0,0,0,0.25);
        }

        .bk-topbar-btn {
          display: flex; align-items: center; justify-content: center;
          width: 36px; height: 36px; background: transparent; border: none;
          color: var(--bk-on-primary); cursor: pointer; border-radius: 8px;
          transition: background-color 0.2s ease, color 0.2s ease;
        }
        .bk-topbar-btn:hover { background: var(--bk-primary-light); color: #fff; }
        .bk-topbar-btn:active { background: var(--bk-primary-dark); }
        .bk-topbar-title { font-weight: 700; font-size: 0.9rem; white-space: nowrap; }

        .bk-topbar-logo {
          --gf-logo-h: 46px;
          height: 46px;
          width: auto;
          aspect-ratio: 640 / 346;
          display: block;
          object-fit: contain;
        }

        .bk-sidebar-overlay {
          position: fixed; inset: 0; z-index: 90;
          background: rgba(15, 23, 42, 0.4);
          opacity: 0; visibility: hidden;
          transition: opacity 0.3s ease, visibility 0.3s ease;
        }
        .bk-sidebar-overlay.open { opacity: 1; visibility: visible; }

        .bk-sidebar {
          position: fixed; left: 0; right: auto; z-index: 100;
          width: 248px; max-width: 70vw;
          top: calc(52px + env(safe-area-inset-top, 0px));
          height: calc(100vh - 52px - env(safe-area-inset-top, 0px));
          background: var(--bk-primary);
          display: flex; flex-direction: column;
          transform: translateX(-100%);
          transition: transform 0.3s ease;
          box-shadow: var(--bk-shadow-lg, 0 4px 16px rgba(15,23,42,0.08));
        }
        .bk-sidebar.open { transform: translateX(0); }

        .sidebar-menu { padding: 0.5rem 0; flex: 1; overflow-y: auto;
          scrollbar-width: none; -ms-overflow-style: none; }
        .sidebar-menu::-webkit-scrollbar { width: 0; height: 0; display: none; }
        .menu-item {
          display: flex; align-items: center; gap: 11px;
          min-height: 36px; padding: 6px 12px; margin: 1px 4px;
          color: rgba(255,255,255,0.8); text-decoration: none;
          font-size: 13.5px; font-weight: 500; letter-spacing: 0.01em;
          white-space: nowrap;
          border: 1px solid transparent; border-radius: 12px;
          position: relative; overflow: hidden;
          transition: all 0.25s cubic-bezier(0.4, 0, 0.2, 1);
        }
        .menu-item svg { width: 17px; height: 17px; flex-shrink: 0; }
        .menu-group {
            position: relative;
            overflow: hidden;
            background: rgba(255,255,255,0.045);
            border: 1px solid rgba(255,255,255,0.14);
            border-top: 1.5px solid rgba(167,243,208,0.25);
            border-radius: 12px;
            margin: 0 12px 6px 12px;
            padding: 4px 2px;
            box-shadow: inset 0 6px 12px -6px rgba(167,243,208,0.08);
          }
          .menu-group::before {
            content: "";
            position: absolute;
            top: 0; left: 12%; right: 12%; height: 1.5px;
            background: linear-gradient(90deg, transparent 0%, rgba(167,243,208,0.45) 50%, transparent 100%);
            box-shadow: 0 0 5px rgba(167,243,208,0.3);
            pointer-events: none;
          }
          .menu-group-icon { display: none !important; }
        .menu-group .menu-item { margin: 1px 4px; }
        .menu-item:hover, .menu-item.active {
          color: #ffffff; font-weight: 600;
          background: linear-gradient(90deg, rgba(255,255,255,0.16) 0%, rgba(255,255,255,0.05) 100%);
          border: 1px solid rgba(255,255,255,0.25);
          box-shadow: 0 4px 12px rgba(134,239,172,0.08), inset 0 1px 1px rgba(255,255,255,0.2);
          backdrop-filter: blur(8px);
        }
        .menu-item.active::before {
          content: "";
          position: absolute;
          left: 0; top: 20%; height: 60%; width: 4px;
          border-radius: 0 4px 4px 0;
          background-color: #a7f3d0;
          box-shadow: 0 0 4px rgba(167,243,208,0.7);
        }

        .sidebar-footer {
          border-top: 1px solid rgba(255,255,255,0.12);
          padding: 10px 14px 14px; margin-top: 0;
        }
        .user-profile-box {
          display: flex; align-items: center; gap: 0.5rem;
          color: var(--bk-on-primary); font-size: 13.5px;
          margin-bottom: 0.75rem; padding: 0.4rem 0.5rem;
          border-radius: 6px; cursor: pointer; transition: background 0.2s;
        }
        .user-profile-box:hover { background: var(--bk-primary-light); color: var(--bk-on-primary); }
        .profile-icon { color: var(--bk-on-primary-muted); flex-shrink: 0; }
        .user-profile-box:hover .profile-icon { color: var(--bk-on-primary); }
        .user-name { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 140px; }
        .logout-btn {
          width: 100%; height: 36px; padding: 0; background: transparent;
          border: 1px solid rgba(255,255,255,0.4); color: #fff;
          border-radius: 20px; cursor: pointer; font-size: 13px; transition: all 0.2s;
        }
        .logout-btn:hover { background: var(--bk-primary-light); color: var(--bk-on-primary); border-color: var(--bk-primary-light); }

        .main-content { 
          flex: 1; 
          padding: 1.5rem; 
          width: 100%; 
          margin-top: calc(52px + env(safe-area-inset-top, 0px));
          min-height: calc(100vh - 52px - env(safe-area-inset-top, 0px));
          transition: margin-top 0.35s cubic-bezier(0.4, 0, 0.2, 1), min-height 0.35s ease;
        }
        .layout.topbar-hidden .main-content {
          margin-top: env(safe-area-inset-top, 0px);
          min-height: calc(100vh - env(safe-area-inset-top, 0px));
        }

        /* Banner APK nam trong flow, duoi topbar + safe-area. Android
           WebView co the tra env(safe-area-inset-top)=0 du status bar
           dang de len trang, nen mobile giu toi thieu 30px nhu cac modal. */
        .apk-update-banner {
          display: flex; align-items: center; gap: 0.6rem; flex-wrap: wrap;
          width: 100%; box-sizing: border-box;
          margin-top: calc(52px + max(env(safe-area-inset-top, 0px), 30px));
          padding: 0.55rem 0.9rem;
          background: #0a5b35; color: #fff; font-size: 0.88rem;
          position: relative; z-index: 60;
        }
        .apk-update-banner-text { flex: 1 1 auto; min-width: 0; line-height: 1.35; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .apk-update-progress { flex: 1 1 100%; height: 4px; border-radius: 999px; background: rgba(255,255,255,.35); overflow: hidden; }
        .apk-update-progress > span { display: block; height: 100%; background: #fff; border-radius: 999px; transition: width .2s ease; }
        .apk-update-banner-action:disabled { opacity: .6; }
        .apk-update-banner-action,
        .apk-update-banner-close {
          min-height: 44px; cursor: pointer; flex: 0 0 auto;
        }
        .apk-update-banner-action {
          background: #fff; color: #0a5b35; border: none; font-weight: 700;
          padding: 0.35rem 0.9rem; border-radius: 999px;
        }
        .apk-update-banner-close {
          min-width: 44px; background: transparent; color: #fff; border: none;
          font-size: 1rem; padding: 0.2rem 0.4rem;
        }
        .layout.has-apk-update .main-content,
        .layout.topbar-hidden.has-apk-update .main-content {
          margin-top: 0;
          min-height: auto;
        }
        @media (min-width: 769px) {
          .apk-update-banner {
            margin-top: calc(52px + env(safe-area-inset-top, 0px));
          }
        }

        /* Mobile/app (2026-12-10): topbar LUON hien — che do an topbar (hover/
           scroll tren desktop) lam nut menu noi de len tieu de trang, chu bi
           cat va khong bam duoc. Duoi 768px vo hieu hoa topbar-hidden. */
        @media (max-width: 768px) {
          .layout.topbar-hidden .bk-topbar {
            background: var(--bk-primary);
            box-shadow: 0 2px 8px rgba(0,0,0,0.15);
            pointer-events: auto;
          }
          .layout.topbar-hidden .bk-topbar-center,
          .layout.topbar-hidden .bk-topbar-right .user-btn {
            opacity: 1; visibility: visible; transform: none;
          }
          .layout.topbar-hidden .bk-topbar-btn.menu-btn {
            background: transparent; box-shadow: none;
          }
          .layout.topbar-hidden .main-content {
            margin-top: calc(52px + env(safe-area-inset-top, 0px));
            min-height: calc(100vh - 52px - env(safe-area-inset-top, 0px));
          }
        }

        @media (max-width: 1024px) {
          .main-content { padding: 1rem; }
        }
        @media (max-width: 768px) {
          .main-content { padding: 0.625rem 0.5rem; }
        }
        @media (max-width: 480px) {
          .main-content { padding: 0.5rem; }
        }

        .user-popup-overlay {
          position: fixed; inset: 0; z-index: 200;
          background: rgba(0,0,0,0.4);
        }
        .user-popup {
          position: fixed; top: 0; right: 0; z-index: 210;
          width: 300px; height: 100vh;
          background: #fff;
          display: flex; flex-direction: column;
          box-shadow: -4px 0 20px rgba(0,0,0,0.15);
          animation: popupSlideIn 0.2s ease;
        }
        @keyframes popupSlideIn {
          from { transform: translateX(100%); }
          to { transform: translateX(0); }
        }
        @media (max-width: 768px) {
          .user-popup { width: 100%; }
        }

        .user-popup-header {
          display: flex; align-items: center; gap: 0.6rem;
          padding: 1rem 1rem 0.75rem;
          border-bottom: 1px solid #e2e8f0;
        }
        .user-popup-header > div { flex: 1; min-width: 0; }
        .user-popup-name { font-weight: 700; font-size: 0.95rem; color: #0f172a; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .user-popup-role { font-size: 0.78rem; color: #64748b; }
        .user-popup-close {
          display: flex; align-items: center; justify-content: center;
          width: 28px; height: 28px; border: none; background: transparent;
          color: #94a3b8; cursor: pointer; border-radius: 6px; flex-shrink: 0;
        }
        .user-popup-close:hover { background: #f1f5f9; color: #475569; }
        .user-popup-section {
          flex: 1; overflow-y: auto; padding: 1rem;
        }
        .user-popup-section h4 {
          margin: 0 0 0.75rem; font-size: 0.85rem; font-weight: 600;
          color: #334155; display: flex; align-items: center; gap: 0.35rem;
        }
        .user-popup-msg {
          font-size: 0.8rem; padding: 0.45rem 0.65rem; border-radius: 6px; margin-bottom: 0.75rem;
        }
        .user-popup-msg.ok { background: #dcfce7; color: #166534; border: 1px solid #86efac; }
        .user-popup-msg.err { background: #fee2e2; color: #991b1b; border: 1px solid #fca5a5; }
        .user-popup-info { margin-bottom: 1rem; }
        .user-popup-info-row {
          display: flex; justify-content: space-between; align-items: center; gap: 0.5rem;
          padding: 0.5rem 0; border-bottom: 1px dashed #e2e8f0; font-size: 0.82rem;
        }
        .user-popup-info-row:last-child { border-bottom: none; }
        .user-popup-info-row span { color: #64748b; font-weight: 500; flex-shrink: 0; }
        .user-popup-info-row strong { color: #0f172a; font-weight: 600; text-align: right; word-break: break-all; }
        .user-popup-field { margin-bottom: 0.65rem; }
        .user-popup-field label {
          display: block; font-size: 0.75rem; font-weight: 600; color: #475569; margin-bottom: 0.2rem;
        }
        .user-popup-pwd { position: relative; }
        .user-popup-pwd input {
          width: 100%; padding: 0.5rem 2.2rem 0.5rem 0.65rem;
          border: 1px solid #e2e8f0; border-radius: 6px; font-size: 0.85rem;
          outline: none; box-sizing: border-box; transition: border-color 0.15s;
        }
        .user-popup-pwd input:focus { border-color: var(--bk-primary); box-shadow: 0 0 0 2px color-mix(in srgb, var(--bk-primary) 10%, transparent); }
        .user-popup-eye {
          position: absolute; right: 5px; top: 50%; transform: translateY(-50%);
          background: none; border: none; color: #94a3b8; cursor: pointer;
          padding: 4px; display: flex;
        }
        .user-popup-eye:hover { color: #475569; }
        .user-popup-submit {
          width: 100%; padding: 0.55rem; margin-top: 0.35rem;
          background: var(--bk-primary); color: var(--bk-on-primary); border: none; border-radius: 6px;
          font-size: 0.85rem; font-weight: 600; cursor: pointer; transition: background 0.15s;
        }
        .user-popup-submit:hover { background: var(--bk-primary-dark); }
        .user-popup-submit:disabled { opacity: 0.6; cursor: not-allowed; }

        /* Mobile UI/UX audit 2026-12-10 (ui-ux-pro-max): touch target 44px,
           safe-area cho drawer/popup, khong doi chieu cao topbar (offset
           dung chung Documents/Chat) */
        @media (pointer: coarse) {
          .bk-topbar-btn { width: 44px; height: 44px; }
          .bk-sidebar { width: 248px; max-width: 70vw; }
          .sidebar-menu { padding: 0.5rem 0; }
          .menu-item {
            min-height: 36px; padding: 6px 12px; margin: 1px 4px;
            font-size: 13.5px; font-weight: 500; letter-spacing: 0.01em; gap: 11px;
            border-radius: 10px;
          }
          .menu-item svg { width: 17px; height: 17px; flex-shrink: 0; }
          .menu-item {
            color: rgba(255,255,255,0.8);
            border: 1px solid transparent;
            border-radius: 12px;
            position: relative;
            overflow: hidden;
            transition: all 0.25s cubic-bezier(0.4, 0, 0.2, 1);
          }
          .menu-item:hover, .menu-item.active {
            color: #ffffff;
            font-weight: 600;
            background: linear-gradient(90deg, rgba(255,255,255,0.16) 0%, rgba(255,255,255,0.05) 100%);
            border: 1px solid rgba(255,255,255,0.25);
            box-shadow: 0 4px 12px rgba(134,239,172,0.08), inset 0 1px 1px rgba(255,255,255,0.2);
            backdrop-filter: blur(8px);
          }
          .menu-item.active::before {
            content: "";
            position: absolute;
            left: 0; top: 20%; height: 60%; width: 4px;
            border-radius: 0 4px 4px 0;
            background-color: #a7f3d0;
            box-shadow: 0 0 4px rgba(167,243,208,0.7);
          }
          .sidebar-footer {
            border-top: 1px solid rgba(255,255,255,0.12);
            padding: 10px 14px calc(env(safe-area-inset-bottom, 16px) + 14px);
            margin-top: 0;
          }
          .user-profile-box { font-size: 13.5px; min-height: 36px; margin-bottom: 8px; }
          .logout-btn { height: 36px; padding: 0; font-size: 13px; }
          .user-profile-box { min-height: 44px; }
          .logout-btn { min-height: 44px; }
          .sidebar-footer { padding-bottom: calc(max(env(safe-area-inset-bottom, 0px), 8px) + 4px); }
          .user-popup-header { padding-top: calc(max(env(safe-area-inset-top, 0px), 30px) + 10px); }
          .user-popup-close { width: 44px; height: 44px; }
          .user-popup-section { padding-bottom: calc(max(env(safe-area-inset-bottom, 0px), 8px) + 8px); }
          .user-popup-pwd input { min-height: 44px; font-size: 16px; }
          .user-popup-eye { width: 44px; height: 44px; align-items: center; justify-content: center; right: 0; }
          .user-popup-submit { min-height: 44px; }
          .main-content { padding-bottom: calc(max(env(safe-area-inset-bottom, 0px), 8px) + 12px); }
        }
        /* ── Mobile ≤767px (2026-12-15): bỏ drawer trùng lặp ──
           Mọi module đã nằm ở Dashboard (lưới icon theo nhóm) nên mobile
           không còn hamburger/sidebar; điều hướng bằng thanh đáy toàn app
           + bấm logo về Dashboard. Desktop ≥768px giữ nguyên drawer.
           Dashboard mobile là app: hero là header duy nhất (logo 1 lần +
           profile trong hero), topbar chung ẩn ở route / để hết trùng. */
        .gf-mbottom { display: none; }
        .gf-assistant {
          position: fixed; z-index: 1200; right: 18px; bottom: 18px;
          display: flex; align-items: center; gap: 9px;
          padding: 4px 16px 4px 4px; border-radius: 40px;
          color: #084729; background: white; text-decoration: none;
          font: 700 15px/1.2 Inter, system-ui, sans-serif;
          box-shadow: 0 4px 18px #063c302e, 0 0 0 1px #06513920;
        }
        .gf-assistant:hover { background: #edfff5; color: #06412a; }
        .gf-assistant:focus-visible { outline: 3px solid #108050; outline-offset: 3px; }
        .gf-assistant img { display: block; border-radius: 50%; }
        .gf-assistant.in-chat { bottom: 104px; padding: 3px; }
        .gf-assistant.in-chat span { display: none; }
        .gf-assistant picture { position: relative; display: block; }
        @media (max-width: 768px) {
          .gf-assistant { bottom: 84px; padding: 3px; right: 12px; }
          .gf-assistant span { display: none; }
        }
        @media (prefers-reduced-motion: no-preference) {
          .gf-assistant { transition: transform 180ms ease, box-shadow 180ms ease; }
          .gf-assistant:hover, .gf-assistant:focus-visible {
            transform: translateY(-3px);
            box-shadow: 0 8px 24px #07573642;
          }
          .gf-assistant:active { transform: scale(.96); }
          .gf-assistant picture::after {
            content: ""; position: absolute; inset: 0; pointer-events: none;
            border: 2px solid #15aa75; border-radius: 50%;
            animation: gf-assistant-ring 4s ease-out infinite;
          }
          @keyframes gf-assistant-ring {
            0% { opacity: .7; transform: scale(1); }
            38%, 100% { opacity: 0; transform: scale(1.5); }
          }
        }
        .bk-topbar-logo-btn {
          background: none; border: none; padding: 0; cursor: pointer;
          display: flex; align-items: center;
          -webkit-tap-highlight-color: transparent;
        }
        @media (max-width: 767px) {
          .bk-topbar-btn.menu-btn,
          .bk-sidebar,
          .bk-sidebar-overlay { display: none !important; }
          /* Profile đã nằm trong dashboard (hàng avatar hero) + tab Tài
             khoản ở thanh đáy: bỏ nút profile trùng trên topbar mobile.
             Trang mobile khác vẫn giữ topbar logo (bấm về Dashboard). */
          .bk-topbar-right .user-btn { display: none !important; }
          /* Dashboard mobile là app mobile: hero là header duy nhất nên
             ẩn hẳn topbar chung ở route / — hết trùng logo + profile.
             Nội dung sát đỉnh, hero tự cộng safe-area. */
          .layout.is-dashboard .bk-topbar,
          .layout.is-dashboard .bk-topbar-trigger { display: none !important; }
          .layout.is-dashboard .main-content,
          .layout.is-dashboard.topbar-hidden .main-content {
            margin-top: 0;
            min-height: 100vh;
          }
          .main-content {
            padding-bottom: calc(88px + env(safe-area-inset-bottom, 0px));
          }
          .gf-mbottom {
            position: fixed; left: 0; right: 0; bottom: 0; z-index: 80;
            display: grid; grid-template-columns: repeat(5, 1fr);
            background: rgba(255,255,255,0.96);
            backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px);
            border-top: 1px solid #e2e8f0;
            padding: 8px 6px calc(8px + env(safe-area-inset-bottom, 0px));
            font-family: 'Inter', system-ui, sans-serif;
          }
          .gf-mbottom-item {
            display: flex; flex-direction: column; align-items: center; justify-content: flex-end;
            gap: 3px; min-height: 52px; padding: 2px 0;
            color: #64748b; text-decoration: none;
            font-size: 11.5px; font-weight: 600; line-height: 1.15; text-align: center;
            -webkit-tap-highlight-color: transparent;
          }
          .gf-mbottom-item.is-active { color: #0a5b35; font-weight: 800; }
          .gf-mbottom-item.is-active::after {
            content: ""; width: 5px; height: 5px; border-radius: 50%; background: #0a5b35;
          }
          .gf-mbottom-ai-btn {
            width: 56px; height: 56px; border-radius: 50%;
            margin-top: -30px;
            display: flex; align-items: center; justify-content: center;
            background: linear-gradient(150deg, #12965a 0%, #0a5b35 60%, #084729 100%);
            color: #fff;
            border: 4px solid #f4f7f6;
            box-shadow: 0 10px 22px rgba(10,91,53,0.35);
          }
          .gf-mbottom-ai { color: #475569; }
          .gf-mbottom a:focus-visible { outline: 3px solid #7ed957; outline-offset: 2px; }
          .gf-mbottom-iconwrap { position: relative; display: flex; }
          .gf-mbottom-badge {
            position: absolute; top: -7px; right: -11px;
            min-width: 18px; height: 18px; padding: 0 5px;
            border-radius: 999px; background: #dc2626; color: #fff;
            border: 2px solid #fff; box-sizing: border-box;
            font-size: 10.5px; font-weight: 800; line-height: 1;
            display: grid; place-items: center; pointer-events: none;
          }
        }
        @media (max-width: 767px) and (prefers-reduced-motion: reduce) {
          .gf-mbottom * { transition: none !important; animation: none !important; }
        }
      `}</style>

      {/* Vùng kích hoạt ẩn Topbar */}
      <div className="bk-topbar-trigger" />

      {/* TOPBAR */}
      <header className="bk-topbar">
        <div className="bk-topbar-left">
          <button className="bk-topbar-btn menu-btn" onClick={() => setIsSidebarOpen(true)}>
            <Menu size={20} />
          </button>
        </div>

        <div className="bk-topbar-center">
          <button type="button" className="bk-topbar-logo-btn" onClick={() => { closeMenu(); navigate('/') }} aria-label="Về trang chủ">
            <BrandLogo alt="GOLDENFARM ICT" imgClassName="bk-topbar-logo" />
          </button>
        </div>

        <div className="bk-topbar-right">
          <button className="bk-topbar-btn user-btn" onClick={handleOpenProfile} title="Hồ sơ cá nhân">
            <User size={20} />
          </button>
        </div>
      </header>

      {/* Sidebar Overlay */}
      <div className={`bk-sidebar-overlay${isSidebarOpen ? ' open' : ''}`} onClick={closeMenu} />

      {/* Sidebar Drawer */}
      <aside className={`bk-sidebar${isSidebarOpen ? ' open' : ''}`}>
        <div className="sidebar-menu">
          {(() => {
            const groupOf = (path) => (
              ['/', '/todos', '/orders', '/bookings', '/nghiphep', '/reports', '/approvals', '/workflows'].includes(path) ? 0
              : ['/chat', '/bot-demo', '/mail', '/tickets', '/wa-records', '/zalo-records', '/attendance'].includes(path) ? 1 : 2)
            return [0, 1, 2].map(g => {
              const items = navItems.filter(item => groupOf(item.path) === g)
              if (!items.length) return null
              return (
                <div key={g} className="menu-group">
                  {items.map(item => {
                    const IconComp = iconMap[item.icon]
                    if (item.path === '/ncud') {
                      return (
                        <div key="tro-ly-ncud" className="menu-subgroup">
                          <div className="menu-item" style={{ fontWeight: 700, cursor: 'pointer' }}
                            onClick={() => setNcudOpen(!ncudOpen)}>
                            {IconComp && <IconComp size={18} />} TRỢ LÝ NCUD {ncudOpen ? '▾' : '▸'}
                          </div>
                          {ncudOpen && (<>
                          <NavLink to="/ncud" end className={({ isActive }) => `menu-item${isActive ? ' active' : ''}`}
                            onClick={closeMenu} data-tour="ncud" style={{ paddingLeft: 38 }}>
                            Kho Công Thức
                          </NavLink>
                          <NavLink to="/ncud/bao-cao" className={({ isActive }) => `menu-item${isActive ? ' active' : ''}`}
                            onClick={closeMenu} style={{ paddingLeft: 38 }}>
                            Báo Cáo Công Việc
                          </NavLink>
                          </>)}
                        </div>
                      )
                    }
                    return (
                      <NavLink
                        key={item.path}
                        to={item.path}
                        end={item.path === '/'}
                        className={({ isActive }) => `menu-item${isActive ? ' active' : ''}`}
                        onClick={closeMenu}
                        data-tour={item.icon}
                      >
                        {IconComp && <IconComp size={18} />} {item.label}
                      </NavLink>
                    )
                  })}
                </div>
              )
            })
          })()}
        </div>
          <div className="sidebar-footer">
            <div className="user-profile-box" onClick={handleOpenProfile} title="Xem thông tin hồ sơ">
              <User size={16} className="profile-icon" />
              <span className="user-name">{userName}</span>
            </div>
            <button className="logout-btn" onClick={handleLogout}>Đăng xuất</button>
          </div>
      </aside>
      {/* Popup OTA gắn ở App.jsx (cả màn login) — không gắn lại ở đây tránh trùng. */}

      {/* User Popup */}
      {showUserPopup && (
        <>
          <div className="user-popup-overlay" onClick={toggleUserPopup} />
          <div className="user-popup">
            <div className="user-popup-header">
              <User size={22} />
              <div>
                <div className="user-popup-name">{userName}</div>
                <div className="user-popup-role">
                  {userRole === 'admin' ? 'Quản trị viên' : userRole === 'head' ? 'Trưởng phòng' : userRole === 'deputy' ? 'Phó phòng' : userRole === 'manager' ? 'Cấp quản lý' : 'Nhân viên'}
                  {userDepartment ? ` · ${userDepartment}` : ''}
                </div>
              </div>
              <button className="user-popup-close" onClick={toggleUserPopup}><X size={16} /></button>
            </div>

            <div className="user-popup-section">
              <h4><User size={14} /> Thông tin cá nhân</h4>

              <div className="user-popup-info">
                <div className="user-popup-info-row">
                  <span>Mã NV</span><strong>{userCode}</strong>
                </div>
                {profileData?.username && (
                  <div className="user-popup-info-row">
                    <span>Tên đăng nhập</span><strong>{profileData.username}</strong>
                  </div>
                )}
                <div className="user-popup-info-row">
                  <span>Vai trò</span>
                  <strong>{userRole === 'admin' ? 'Quản trị viên' : userRole === 'head' ? 'Trưởng phòng' : userRole === 'deputy' ? 'Phó phòng' : userRole === 'manager' ? 'Cấp quản lý' : 'Nhân viên'}</strong>
                </div>
                {profileData?.department && (
                  <div className="user-popup-info-row">
                    <span>Phòng ban</span><strong>{profileData.department}</strong>
                  </div>
                )}
                {profileData?.full_name && (
                  <div className="user-popup-info-row">
                    <span>Họ tên</span><strong>{profileData.full_name}</strong>
                  </div>
                )}
                {profileData?.phone && (
                  <div className="user-popup-info-row">
                    <span>Số điện thoại</span><strong>{profileData.phone}</strong>
                  </div>
                )}
                {profileData?.personal_email && (
                  <div className="user-popup-info-row">
                    <span>Email cá nhân</span><strong>{profileData.personal_email}</strong>
                  </div>
                )}
                {profileData?.email && (
                  <div className="user-popup-info-row">
                    <span>Email công ty</span><strong>{profileData.email}</strong>
                  </div>
                )}
              </div>

              <h4><Lock size={14} /> Đổi mật khẩu</h4>

              {pwdMsg && (
                <div className={`user-popup-msg ${pwdOk ? 'ok' : 'err'}`}>{pwdMsg}</div>
              )}

              <form onSubmit={handleChangePwd}>
                <div className="user-popup-field">
                  <label>Mật khẩu cũ</label>
                  <div className="user-popup-pwd">
                    <input type={showOld ? 'text' : 'password'} value={oldPwd}
                      onChange={e => setOldPwd(e.target.value)} placeholder="••••••" />
                    <button type="button" className="user-popup-eye" onClick={() => setShowOld(s => !s)}>
                      {showOld ? <EyeOff size={15} /> : <Eye size={15} />}
                    </button>
                  </div>
                </div>
                <div className="user-popup-field">
                  <label>Mật khẩu mới</label>
                  <div className="user-popup-pwd">
                    <input type={showNew ? 'text' : 'password'} value={newPwd}
                      onChange={e => setNewPwd(e.target.value)} placeholder="Tối thiểu 4 ký tự" />
                    <button type="button" className="user-popup-eye" onClick={() => setShowNew(s => !s)}>
                      {showNew ? <EyeOff size={15} /> : <Eye size={15} />}
                    </button>
                  </div>
                </div>
                <div className="user-popup-field">
                  <label>Xác nhận mật khẩu mới</label>
                  <div className="user-popup-pwd">
                    <input type={showConfirm ? 'text' : 'password'} value={confirmPwd}
                      onChange={e => setConfirmPwd(e.target.value)} placeholder="Nhập lại" />
                    <button type="button" className="user-popup-eye" onClick={() => setShowConfirm(s => !s)}>
                      {showConfirm ? <EyeOff size={15} /> : <Eye size={15} />}
                    </button>
                  </div>
                </div>
                <button type="submit" className="user-popup-submit" disabled={pwdLoading}>
                  {pwdLoading ? 'Đang xử lý...' : 'Đổi mật khẩu'}
                </button>
              </form>
            </div>
          </div>
        </>
      )}

      {apkUpdate && (
        <div className="apk-update-banner" role="status">
          <span className="apk-update-banner-text" style={['need_permission','error'].includes(apkInstall.stage) ? { whiteSpace: 'normal' } : undefined}>
            {apkInstall.stage === 'idle' && `Có bản APK mới ${apkUpdate.versionName}`}
            {apkInstall.stage === 'downloading' && `Đang tải bản mới… ${apkInstall.percent}%`}
            {apkInstall.stage === 'verifying' && 'Đang kiểm tra bản cài…'}
            {apkInstall.stage === 'need_permission' && apkInstall.message}
            {apkInstall.stage === 'installing' && 'Đang mở trình cài đặt…'}
            {apkInstall.stage === 'error' && apkInstall.message}
          </span>
          {(apkInstall.stage === 'downloading' || apkInstall.stage === 'verifying') && (
            <span className="apk-update-progress" aria-hidden="true">
              <span style={{ width: `${apkInstall.percent}%` }} />
            </span>
          )}
          {apkInstall.stage === 'idle' && (
            <button type="button" className="apk-update-banner-action" onClick={() => runApkInstall()}>
              Cập nhật
            </button>
          )}
          {apkInstall.stage === 'need_permission' && (
            <>
              <button type="button" className="apk-update-banner-action"
                onClick={() => openInstallPermissionSettings().catch(() => {})}>
                Bật quyền cài
              </button>
              <button type="button" className="apk-update-banner-action" onClick={() => runApkInstall(true)}>
                Cài đặt
              </button>
            </>
          )}
          {apkInstall.stage === 'error' && (
            <button type="button" className="apk-update-banner-action" onClick={() => runApkInstall()}>
              Thử lại
            </button>
          )}
          {!['downloading', 'verifying', 'installing'].includes(apkInstall.stage) && (
            <button
              type="button"
              className="apk-update-banner-close"
              onClick={() => { snoozeNativeUpdate(apkUpdate.versionCode); setApkUpdate(null); setApkInstall({ stage: 'idle', percent: 0, message: '' }) }}
              aria-label="Để sau"
            >
              ✕
            </button>
          )}
        </div>
      )}

      <main className="main-content">
        <FaceTemplatePrompt tourActive={isTourActive} />
        <Outlet />
      </main>

      {/* Thanh đáy mobile toàn app (thay drawer): ẩn ở Chat/Trợ lý AI
          vì hai trang này có ô nhập cố định ở đáy màn hình. */}
      {!location.pathname.startsWith('/chat') && location.pathname !== '/bot-demo' && (
        <nav className="gf-mbottom" aria-label="Điều hướng chính">
          <NavLink to="/" end className={({ isActive }) => `gf-mbottom-item${isActive ? ' is-active' : ''}`}>
            <PhosphorDuotoneIcon name="dashboard" size={26} /><span>Trang chủ</span>
          </NavLink>
          <NavLink to="/todos" className={({ isActive }) => `gf-mbottom-item${isActive ? ' is-active' : ''}`}>
            <PhosphorDuotoneIcon name="todos" size={26} /><span>Công việc</span>
          </NavLink>
          <NavLink to="/bot-demo" className="gf-mbottom-item gf-mbottom-ai">
            <span className="gf-mbottom-ai-btn"><PhosphorDuotoneIcon name="ai" size={28} /></span>
            <span>Trợ lý AI</span>
          </NavLink>
          <NavLink to="/chat" className={({ isActive }) => `gf-mbottom-item${isActive ? ' is-active' : ''}`}
            aria-label={chatUnread > 0 ? `Tin nhắn, ${chatUnread} phòng có tin chưa đọc` : 'Tin nhắn'}>
            <span className="gf-mbottom-iconwrap">
              <PhosphorDuotoneIcon name="chat" size={26} />
              {chatUnread > 0 && <span className="gf-mbottom-badge">{chatUnread > 99 ? '99+' : chatUnread}</span>}
            </span>
            <span>Tin nhắn</span>
          </NavLink>
          <NavLink to="/profile" className={({ isActive }) => `gf-mbottom-item${isActive ? ' is-active' : ''}`}>
            <PhosphorDuotoneIcon name="profile" size={26} /><span>Tài khoản</span>
          </NavLink>
        </nav>
      )}
      {showAssistant && (
        <NavLink to="/bot-demo" className={location.pathname.startsWith('/chat') ? 'gf-assistant in-chat' : 'gf-assistant'} aria-label="Trợ lý AI" title="Trợ lý AI">
          <picture>
            <source media="(prefers-reduced-motion: reduce)" srcSet={assistantStill} />
            <img src={assistantGif} width="48" height="48" alt="" />
          </picture>
          <span>Trợ lý AI</span>
        </NavLink>
      )}
    </div>
  )
}
