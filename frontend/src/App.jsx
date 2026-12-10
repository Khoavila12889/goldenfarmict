import React from 'react'
import { Routes, Route, Navigate } from 'react-router-dom'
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
import Permissions from './pages/Permissions'
import Todos from './pages/Todos'
import HelpPage from './pages/HelpPage'
import MonitorPage from './pages/MonitorPage'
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
import AdminBackups from './pages/AdminBackups'
import Orders from './pages/Orders'
import Reports from './pages/Reports'
import WaRecords from './pages/WaRecords'
import ZaloRecords from './pages/ZaloRecords'
import Attendance from './pages/Attendance'
import Layout from './components/Layout'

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

export default function App() {
  return (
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
        <Route path="permissions" element={<AdminRoute><Permissions /></AdminRoute>} />
        <Route path="monitor" element={<AdminRoute><MonitorPage /></AdminRoute>} />
        <Route path="admin/backups" element={<StrictAdminRoute><AdminBackups /></StrictAdminRoute>} />
        <Route path="help" element={<HelpPage />} />
        <Route path="chat" element={<Chat />} />
        <Route path="mail" element={<AdminRoute requiredModule="mail"><MailPage /></AdminRoute>} />
        <Route path="craft-demo" element={<CraftDemo />} />
        <Route path="tools/drawio" element={<AdminRoute requiredModule="drawio"><ToolsDrawio /></AdminRoute>} />
        <Route path="formulas/print" element={<AdminRoute requiredModule="factory-printing"><FactoryPrinting /></AdminRoute>} />
        <Route path="formulas/manage" element={<AdminRoute requiredModule="formula-management"><FormulaManagement /></AdminRoute>} />
        <Route path="ncud" element={<NcudRoute><Ncud /></NcudRoute>} />
        <Route path="reports" element={<AdminRoute requiredModule="reports"><Reports /></AdminRoute>} />
        <Route path="wa-records" element={<AdminRoute requiredModule="wa-records"><WaRecords /></AdminRoute>} />
        <Route path="zalo-records" element={<AdminRoute requiredModule="zalo-records"><ZaloRecords /></AdminRoute>} />
        <Route path="attendance" element={<AdminRoute requiredModule="attendance"><Attendance /></AdminRoute>} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}
