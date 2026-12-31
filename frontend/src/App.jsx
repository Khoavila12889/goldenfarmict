import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react'
import { Routes, Route, Navigate, useLocation, useNavigate } from 'react-router-dom'
import Login from './pages/Login'
import Dashboard from './pages/Dashboard'
// Chunk lazy tải lỗi (deploy mới lúc tab cũ đang mở, mạng chập, service
// worker cache response lỗi) không được sập toàn app như GF-IZ7X3S:
// thử lại một lần, vẫn lỗi thì nạp lại trang một lần để lấy index/chunk
// mới nhất (giữ nguyên route), có chốt chống vòng lặp 60 giây.
function isChunkLoadError(error) {
  return /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Loading chunk .* failed/i
    .test(String(error?.message || error || ''))
}
function reloadOnceForChunk() {
  try {
    const key = 'gf_chunk_reload_at'
    const last = Number(sessionStorage.getItem(key) || 0)
    if (Date.now() - last < 60000) return false
    sessionStorage.setItem(key, String(Date.now()))
  } catch { /* sessionStorage bị chặn: vẫn reload một lần */ }
  window.location.reload()
  return true
}
function lazyWithRetry(loader) {
  return lazy(async () => {
    try {
      return await loader()
    } catch (error) {
      if (!isChunkLoadError(error)) throw error
      await new Promise(resolve => setTimeout(resolve, 700))
      try {
        return await loader()
      } catch (retryError) {
        if (isChunkLoadError(retryError) && reloadOnceForChunk()) {
          return new Promise(() => {}) // chờ reload, không hiện màn hình lỗi
        }
        throw retryError
      }
    }
  })
}
const Employees = lazyWithRetry(() => import('./pages/Employees'))
const Tickets = lazyWithRetry(() => import('./pages/Tickets'))
const BookingPage = lazyWithRetry(() => import('./pages/booking/BookingPage'))
const NghiPhep = lazyWithRetry(() => import('./pages/nghiphep'))
const Licenses = lazyWithRetry(() => import('./pages/Licenses'))
const Equipment = lazyWithRetry(() => import('./pages/Equipment'))
const Approvals = lazyWithRetry(() => import('./pages/Approvals'))
const WorkflowTemplates = lazyWithRetry(() => import('./pages/WorkflowTemplates'))
const SalarySlip = lazyWithRetry(() => import('./pages/SalarySlip'))
const SalarySlipAdmin = lazyWithRetry(() => import('./pages/SalarySlipAdmin'))
const Documents = lazyWithRetry(() => import('./pages/Documents'))
const ScanDocuments = lazyWithRetry(() => import('./pages/ScanDocuments'))
const Profile = lazyWithRetry(() => import('./pages/Profile'))
const Todos = lazyWithRetry(() => import('./pages/Todos'))
const HelpPage = lazyWithRetry(() => import('./pages/HelpPage'))
const Devices = lazyWithRetry(() => import('./pages/Devices'))
const Chat = lazyWithRetry(() => import('./pages/Chat'))
const MailPage = lazyWithRetry(() => import('./pages/Mail'))
const CraftDemo = lazyWithRetry(() => import('./pages/CraftDemo'))
const PublicSharePage = lazyWithRetry(() => import('./pages/PublicSharePage'))
const ToolsDrawio = lazyWithRetry(() => import('./pages/ToolsDrawio'))
const FactoryPrinting = lazyWithRetry(() => import('./pages/FactoryPrinting'))
const FormulaManagement = lazyWithRetry(() => import('./pages/FormulaManagement'))
const Ncud = lazyWithRetry(() => import('./pages/Ncud'))
const NcudShare = lazyWithRetry(() => import('./pages/NcudShare'))
const NcudWorkReport = lazyWithRetry(() => import('./pages/NcudWorkReport'))
const AdminSettings = lazyWithRetry(() => import('./pages/AdminSettings'))
const Orders = lazyWithRetry(() => import('./pages/Orders'))
const Reports = lazyWithRetry(() => import('./pages/Reports'))
const WaRecords = lazyWithRetry(() => import('./pages/WaRecords'))
const ZaloRecords = lazyWithRetry(() => import('./pages/ZaloRecords'))
const Attendance = lazyWithRetry(() => import('./pages/Attendance'))
const GpsAttendance = lazyWithRetry(() => import('./pages/GpsAttendance'))
const BotDemo = lazyWithRetry(() => import('./pages/BotDemo'))
const AiBusinessStudio = lazyWithRetry(() => import('./pages/AiBusinessStudio'))
import Layout from './components/Layout'
import DesktopGate, { ADMIN_LOGIN_FLOW_KEY } from './components/DesktopGate'
import MobileInstallPrompt from './components/MobileInstallPrompt'
import AppUpdateButton from './components/AppUpdate'
import PushPermissionPrompt from './components/PushPermissionPrompt'
import AppErrorBoundary from './components/AppErrorBoundary'
import { registerNativeBackButton } from './services/backButton'
import SatelliteMode from './pages/SatelliteMode'
import { probeInternal, ensureSatelliteSession, logSatelliteStatus, SATELLITE_MODE_EVENT, isSatelliteHost, setSatelliteActive } from './services/satellite'

function ProtectedRoute({ children }) {
  const token = sessionStorage.getItem('token')
  if (!token) return <Navigate to="/login" replace />
  return children
}

function AdminRoute({ children, requiredModule }) {
  const role = sessionStorage.getItem('user_role')
  if (role === 'admin') return children
  if (!requiredModule) return <Navigate to="/" replace />
  let perms = {}
  try { perms = JSON.parse(sessionStorage.getItem('user_permissions') || '{}') } catch (_) {}
  if (requiredModule && perms[requiredModule]?.can_view) return children
  // Trang Nhân viên mở thêm cho người được cấp module con (import, delete) hoặc "Reset mật khẩu"
  if (requiredModule === 'employees') {
    if (perms['password-reset']?.can_view || perms['password-reset']?.can_edit) return children
    if (perms['employees.import']?.can_edit || perms['employees.delete']?.can_edit) return children
  }
  return <Navigate to="/" replace />
}

function StrictAdminRoute({ children }) {
  return sessionStorage.getItem('user_role') === 'admin' ? children : <Navigate to="/" replace />
}

// Cài đặt: admin thấy toàn bộ; người có attendance.can_edit vào được để xem
// tổng hợp Chấm công GPS (các mục admin khác ẩn + API server vẫn khóa).
function SettingsRoute({ children }) {
  if (sessionStorage.getItem('user_role') === 'admin') return children
  let perms = {}
  try { perms = JSON.parse(sessionStorage.getItem('user_permissions') || '{}') } catch (_) {}
  return (perms.attendance?.can_edit || perms['permission-diagram']?.can_view) ? children : <Navigate to="/" replace />
}

function NcudRoute({ children }) {
  const role = sessionStorage.getItem('user_role')
  const dept = sessionStorage.getItem('user_department')
  if (role === 'admin' || dept === 'Nghiên cứu ứng dụng') return children
  return <Navigate to="/" replace />
}

function LoginGuard() {
  const token = sessionStorage.getItem('token')
  return token ? <Navigate to="/" replace /> : <Login />
}

// Đường ẩn /admin: mở màn hình login để admin chuyển phiên khi Desktop
// PC đang tạm tắt. Không hiện lối này trong box Error 503. Xóa phiên
// hiện tại (kể cả phiên user thường đang bị gate chặn) rồi về /login;
// đăng nhập xong DesktopGate hỏi server xác thực admin_bypass như cũ,
// nên user thường đăng nhập qua đây vẫn thấy Error 503.
function AdminLoginRoute() {
  const navigate = useNavigate()
  useEffect(() => {
    try {
      sessionStorage.removeItem('token')
      sessionStorage.removeItem('user_code')
      sessionStorage.removeItem('user_role')
      sessionStorage.removeItem('user_department')
      sessionStorage.removeItem('user_name')
      sessionStorage.removeItem('user_permissions')
      sessionStorage.setItem(ADMIN_LOGIN_FLOW_KEY, '1')
      localStorage.removeItem('gf_session')
    } catch { /* noop */ }
    navigate('/login', { replace: true })
  }, [navigate])
  return null
}

// Chuyển trang luôn về đầu trang: trước đây vị trí cuộn của Dashboard
// (danh sách module dài) bị giữ nguyên nên header trang đích (vd bộ
// chọn tháng Phiếu lương) trôi lên dưới topbar, người dùng không thấy.
// Chấm công GPS có boundary riêng: lỗi render/map/geolocation trong module
// chỉ hiện trạng thái thử lại của module, không sập toàn app (2026-12-16).
function GpsRoute() {
  const navigate = useNavigate()
  const location = useLocation()
  return (
    <AppErrorBoundary
      scope="gps-attendance"
      resetKey={location.pathname}
      onGoDashboard={() => navigate('/', { replace: true })}
    >
      <GpsAttendance />
    </AppErrorBoundary>
  )
}

function ScrollToTop() {
  const { pathname } = useLocation()
  useEffect(() => { window.scrollTo(0, 0) }, [pathname])
  return null
}

// Nút Back hệ thống (Android/trình duyệt) luôn về được Dashboard:
// khi app khôi phục thẳng vào một module (vd Trợ lý AI sau OTA reload,
// mở lại app ở route cũ, deep-link) thì history chỉ có 1 mục (idx=0),
// bấm Back không có trang trước để lui — người dùng kẹt, phải bấm logo
// (báo lỗi 17/12/2026). Gieo một mục Dashboard nằm dưới route hiện tại
// để Back lui về Dashboard thay vì thoát app. Áp dụng mọi module.
function BackToDashboardGuard() {
  const location = useLocation()
  const navigate = useNavigate()
  const seededRef = useRef(false)
  useEffect(() => {
    if (seededRef.current) return
    const { pathname, search } = location
    if (pathname === '/' || pathname === '/login' || pathname === '/admin' || pathname === '/admin/') return
    if (pathname.startsWith('/s/') || pathname.startsWith('/share/')) return
    if (!sessionStorage.getItem('token')) return
    const idx = window.history.state?.idx
    if (typeof idx === 'number' && idx > 0) return
    seededRef.current = true
    navigate('/', { replace: true })
    navigate(`${pathname}${search}`)
    // Chỉ chạy một lần lúc app khởi động ở route module.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  return null
}

// Nút Back vật lý/cử chỉ của điện thoại Android: đóng modal/lớp riêng
// trước, đang ở module (gồm Trợ lý AI) thì về Dashboard, ở Dashboard
// mới thu nhỏ app. Cần plugin @capacitor/app trong APK (versionCode 25+);
// APK cũ không có plugin thì listener tự bỏ qua. Chi tiết:
// services/backButton.js.
function NativeBackButtonHandler() {
  const location = useLocation()
  const navigate = useNavigate()
  const pathnameRef = useRef(location.pathname)
  pathnameRef.current = location.pathname
  const navigateRef = useRef(navigate)
  navigateRef.current = navigate
  useEffect(() => registerNativeBackButton(
    () => pathnameRef.current,
    (to, opts) => navigateRef.current(to, opts),
  ), [])
  return null
}

// Nạp trước lúc rảnh các module thanh đáy (Chat/Tài liệu/Trợ lý AI) để
// bấm là mở ngay, nhưng không chặn lần tải/parse đầu tiên (go-live opt).
function PreloadIdleModules() {
  useEffect(() => {
    if (!sessionStorage.getItem('token')) return undefined
    const preload = () => { void import('./pages/Chat').catch(() => {}); void import('./pages/Documents').catch(() => {}); void import('./pages/BotDemo').catch(() => {}) }
    if ('requestIdleCallback' in window) {
      const id = window.requestIdleCallback(preload, { timeout: 4000 })
      return () => window.cancelIdleCallback?.(id)
    }
    const t = setTimeout(preload, 2500)
    return () => clearTimeout(t)
  }, [])
  return null
}

// Chế độ vệ tinh GPS + Lương: mở app mà không tới được mạng nội bộ
// (noibo) thì chỉ hiện Chấm công + Phiếu lương qua
// gps.goldenfarm.com.vn bằng trust token nhớ trên máy (cấp lúc còn
// mạng). Tới được mạng nội bộ thì app đầy đủ như cũ và chạy nền cấp/
// làm mới trust token. Link chia sẻ công khai không qua cổng này.
function SatelliteGate({ children }) {
  const location = useLocation()
  const skip = location.pathname.startsWith('/s/') || location.pathname.startsWith('/share/')
  const [mode, setMode] = useState(skip ? 'online' : (isSatelliteHost() ? 'satellite' : 'checking'))
  const retryInternal = useCallback(async () => {
    const ok = await probeInternal(4000)
    if (ok) {
      setMode('online')
      ensureSatelliteSession()
    }
    return ok
  }, [])
  useEffect(() => {
    if (skip) return undefined
    let alive = true
    probeInternal().then((ok) => {
      if (!alive) return
      setMode(ok ? 'online' : 'satellite')
      logSatelliteStatus(ok ? 'internal-online' : 'satellite-mode')
      if (ok) ensureSatelliteSession()
    })
    return () => { alive = false }
    // Dò lúc mở app; các lần dò lại nằm ở effect dưới.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // App đã mở sẵn ở màn login rồi mạng nội bộ mới ngắt (test 31/12
  // 14:49, 1.0.311 kẹt 'Không thể kết nối máy chủ'): Login báo sự kiện
  // khi đăng nhập lỗi mạng, và cổng tự dò lại mỗi 15 giây / khi app
  // trở lại foreground chừng nào chưa đăng nhập được.
  useEffect(() => {
    if (skip) return undefined
    const toSatellite = () => setMode('satellite')
    window.addEventListener(SATELLITE_MODE_EVENT, toSatellite)
    return () => window.removeEventListener(SATELLITE_MODE_EVENT, toSatellite)
  }, [skip])
  useEffect(() => {
    if (skip || mode !== 'online') return undefined
    let alive = true
    const reprobe = async () => {
      if (sessionStorage.getItem('token')) return
      const ok = await probeInternal()
      if (alive && !ok) setMode('satellite')
    }
    const timer = setInterval(reprobe, 15000)
    const onVisible = () => { if (!document.hidden) reprobe() }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onVisible)
    return () => {
      alive = false
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', onVisible)
    }
  }, [skip, mode])
  useEffect(() => {
    if (mode !== 'satellite') return undefined
    const onOnline = () => { retryInternal() }
    window.addEventListener('online', onOnline)
    return () => window.removeEventListener('online', onOnline)
  }, [mode, retryInternal])
  if (mode === 'checking') {
    return (
      <div className="sat-boot" role="status" aria-label="Đang kết nối">
        <div className="sat-boot-spinner" aria-hidden="true" />
        <div>Đang kết nối...</div>
      </div>
    )
  }
  if (mode === 'satellite') return <SatelliteMode>{children}</SatelliteMode>
  setSatelliteActive(false)
  return children
}

export default function App() {
  return (
    <SatelliteGate>
    <DesktopGate>
    {/* OTA check ở gốc app, kể cả màn login chưa đăng nhập: trước đây
        popup chỉ gắn trong Layout sau đăng nhập nên máy mới cài APK
        1.0.197 đứng ở login không thấy bản mới (ảnh anh báo 19/12). */}
    <AppUpdateButton />
    <MobileInstallPrompt />
    <PushPermissionPrompt />
    <ScrollToTop />
    <BackToDashboardGuard />
    <NativeBackButtonHandler />
    <PreloadIdleModules />
    <Suspense fallback={<div style={{padding:24,textAlign:'center',color:'#64748b'}}>Đang tải…</div>}>
    <Routes>
      <Route path="/login" element={<LoginGuard />} />
      <Route path="/admin" element={<AdminLoginRoute />} />
      <Route path="/admin/" element={<AdminLoginRoute />} />
      <Route path="/s/:token" element={<PublicSharePage />} />
      <Route path="/share/ncud/:token" element={<NcudShare />} />
      <Route
        path="/"
        element={
          <ProtectedRoute>
            <Layout />
          </ProtectedRoute>
        }
      >
        <Route index element={<Dashboard />} />
        <Route path="todos" element={<Todos />} />
        <Route path="employees" element={<AdminRoute requiredModule="employees"><Employees /></AdminRoute>} />
        <Route path="tickets" element={<Tickets />} />
        <Route path="orders" element={<AdminRoute requiredModule="orders"><Orders /></AdminRoute>} />
        <Route path="bookings" element={<BookingPage />} />
        <Route path="nghiphep" element={<NghiPhep />} />
        <Route path="licenses" element={<AdminRoute requiredModule="licenses"><Licenses /></AdminRoute>} />
        <Route path="equipment" element={<AdminRoute requiredModule="equipment"><Equipment /></AdminRoute>} />
        <Route path="approvals" element={<Approvals />} />
        <Route path="workflows" element={<AdminRoute requiredModule="workflows"><WorkflowTemplates /></AdminRoute>} />
        <Route path="salary-slip" element={<SalarySlip />} />
        <Route path="salary-slip-admin" element={<AdminRoute requiredModule="salary-admin"><SalarySlipAdmin /></AdminRoute>} />
        <Route path="documents" element={<Documents />} />
        <Route path="scan-documents" element={<ScanDocuments />} />
        <Route path="profile" element={<Profile />} />
        <Route path="devices" element={<AdminRoute><Devices /></AdminRoute>} />
        <Route path="permissions" element={<StrictAdminRoute><Navigate to="/admin/settings?tab=permissions" replace /></StrictAdminRoute>} />
        <Route path="monitor" element={<StrictAdminRoute><Navigate to="/admin/settings?tab=monitor" replace /></StrictAdminRoute>} />
        <Route path="admin/backups" element={<StrictAdminRoute><Navigate to="/admin/settings?tab=backups" replace /></StrictAdminRoute>} />
        <Route path="admin/settings" element={<SettingsRoute><AdminSettings /></SettingsRoute>} />
        <Route path="help" element={<HelpPage />} />
        <Route path="chat" element={<Chat />} />
        <Route path="mail" element={<AdminRoute requiredModule="mail"><MailPage /></AdminRoute>} />
        <Route path="craft-demo" element={<CraftDemo />} />
        <Route path="tools/drawio" element={<AdminRoute requiredModule="drawio"><ToolsDrawio /></AdminRoute>} />
        <Route path="formulas/print" element={<AdminRoute requiredModule="factory-printing"><FactoryPrinting /></AdminRoute>} />
        <Route path="formulas/manage" element={<AdminRoute requiredModule="formula-management"><FormulaManagement /></AdminRoute>} />
        <Route path="ncud" element={<NcudRoute><Ncud /></NcudRoute>} />
        <Route path="ncud/bao-cao" element={<NcudRoute><NcudWorkReport /></NcudRoute>} />
        <Route path="reports" element={<AdminRoute requiredModule="reports"><Reports /></AdminRoute>} />
        <Route path="wa-records" element={<AdminRoute requiredModule="wa-records"><WaRecords /></AdminRoute>} />
        <Route path="zalo-records" element={<AdminRoute requiredModule="zalo-records"><ZaloRecords /></AdminRoute>} />
        <Route path="attendance" element={<AdminRoute requiredModule="attendance"><Attendance /></AdminRoute>} />
        <Route path="cham-cong-gps" element={<GpsRoute />} />
        <Route path="bot-demo" element={<BotDemo />} />
        <Route path="ai-business-studio" element={<StrictAdminRoute><AiBusinessStudio /></StrictAdminRoute>} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
    </Suspense>
    </DesktopGate>
    </SatelliteGate>
  )
}
