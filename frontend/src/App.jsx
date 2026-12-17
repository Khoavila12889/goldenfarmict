import React, { useEffect, useRef } from 'react'
import { Routes, Route, Navigate, useLocation, useNavigate } from 'react-router-dom'
import Login from './pages/Login'
import Dashboard from './pages/Dashboard'
import Employees from './pages/Employees'
import Tickets from './pages/Tickets'
import BookingPage from './pages/booking/BookingPage'
import NghiPhep from './pages/nghiphep'
import Licenses from './pages/Licenses'
import Equipment from './pages/Equipment'
import Approvals from './pages/Approvals'
import WorkflowTemplates from './pages/WorkflowTemplates'
import SalarySlip from './pages/SalarySlip'
import SalarySlipAdmin from './pages/SalarySlipAdmin'
import Documents from './pages/Documents'
import Profile from './pages/Profile'
import Todos from './pages/Todos'
import HelpPage from './pages/HelpPage'
import Devices from './pages/Devices'
import Chat from './pages/Chat'
import MailPage from './pages/Mail'
import CraftDemo from './pages/CraftDemo'
import PublicSharePage from './pages/PublicSharePage'
import ToolsDrawio from './pages/ToolsDrawio'
import FactoryPrinting from './pages/FactoryPrinting'
import FormulaManagement from './pages/FormulaManagement'
import Ncud from './pages/Ncud'
import NcudShare from './pages/NcudShare'
import NcudWorkReport from './pages/NcudWorkReport'
import AdminSettings from './pages/AdminSettings'
import Orders from './pages/Orders'
import Reports from './pages/Reports'
import WaRecords from './pages/WaRecords'
import ZaloRecords from './pages/ZaloRecords'
import Attendance from './pages/Attendance'
import GpsAttendance from './pages/GpsAttendance'
import BotDemo from './pages/BotDemo'
import Layout from './components/Layout'
import AppErrorBoundary from './components/AppErrorBoundary'
import { registerNativeBackButton } from './services/backButton'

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
  return perms.attendance?.can_edit ? children : <Navigate to="/" replace />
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
    if (pathname === '/' || pathname === '/login') return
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

export default function App() {
  return (
    <>
    <ScrollToTop />
    <BackToDashboardGuard />
    <NativeBackButtonHandler />
    <Routes>
      <Route path="/login" element={<LoginGuard />} />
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
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
    </>
  )
}
