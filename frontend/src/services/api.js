import axios from 'axios'
import { nativePlatform, buildChatWebSocketUrl, buildChatWebSocketConnection, chatAttachmentUrl } from './chatConnection.js'
import { getGpsPlatform, GPS_PLATFORM_HEADER } from './platform.js'

// Phiên đăng nhập bền: khi user tick "Ghi nhớ", Login lưu bản sao phiên vào
// localStorage (gf_session). App mở lại thì sessionStorage trống (WebView
// khởi động mới) -> khôi phục từ localStorage để khỏi phải đăng nhập lại.
// Mọi nơi khác vẫn đọc sessionStorage như cũ.
try {
  if (!sessionStorage.getItem('token')) {
    const saved = JSON.parse(localStorage.getItem('gf_session') || 'null')
    if (saved && saved.token) {
      for (const [k, v] of Object.entries(saved)) sessionStorage.setItem(k, v)
    }
  }
} catch { /* noop */ }

// URL backend được cấu hình lúc build cho Web — đổi nhanh trong frontend/.env (VITE_API_URL).
// - Khi deploy VPS/domain khác: chỉ cần sửa frontend/.env rồi npm run build.
// - Nếu VITE_API_URL bị bỏ trống: web dùng '/api' relative (= origin hiện tại),
//   tiện khi proxy API cùng domain với frontend (VD: https://app.domain.com/api).
// - Trên App Native (APK): người dùng tự nhập server khi login, không phụ thuộc file này.
const BUILTIN_API_URL = (import.meta.env.VITE_API_URL || '').replace(/\/+$/, '')

// Domain chính thức cho bản APK (quy định 2026-12-10): 500+ user cài vào
// dùng ngay, app native LUÔN dùng domain này, không hỏi nhập IP/domain.
const NATIVE_DEFAULT_ORIGIN = 'https://noibo.canhdongvang.vn'

// ─── Cấu hình server động cho APK ─────────────────────────────────
// User nhập IP/tên miền ngay trên màn hình đăng nhập (lưu vào localStorage),
// fallback về URL build sẵn cho web.
function normalizeOrigin(url) {
  let s = (url || '').trim().replace(/\/+$/, '')
  if (s.endsWith('/api')) s = s.slice(0, -4)
  s = s.replace(/\/+$/, '')
  if (s && !/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
    s = 'https://' + s
  }
  return s
}

export function isNativeApp() {
  try {
    return nativePlatform(window)
  } catch { return false }
}

export function getServerOrigin() {
  // App native (APK): LUÔN dùng domain chính thức ở trên — bỏ qua mọi
  // server_url cũ đã lưu, nhân viên không phải nhập IP/domain khi cài.
  // Web: dùng URL build sẵn (VITE_API_URL hoặc '/api' tương đối).
  if (isNativeApp()) {
    return normalizeOrigin(NATIVE_DEFAULT_ORIGIN)
  }
  return normalizeOrigin(BUILTIN_API_URL)
}

export function currentServerLabel() {
  return getServerOrigin() || 'mặc định'
}

export function chatFileUrl(path) {
  return chatAttachmentUrl(path, getServerOrigin())
}

export function setServerUrl(url) {
  const clean = normalizeOrigin(url)
  if (!clean) return ''
  localStorage.setItem('server_url', clean)
  return clean
}

export function getApiBase() {
  const origin = getServerOrigin()
  return origin ? `${origin}/api` : '/api'
}

// URL đầy đủ đến 1 endpoint của backend (theo server đang cấu hình).
// Idempotent với path đã chứa tiền tố /api (VD: đường dẫn trả về từ backend
// như '/api/forum/pages/x/p-001.webp') — tránh ghép đôi thành '/api/api/...'.
export function apiUrl(path) {
  let p = String(path || '')
  if (!p.startsWith('/')) p = `/${p}`
  if (p === '/api' || p.startsWith('/api/')) return `${getServerOrigin()}${p}`
  return `${getApiBase()}${p}`
}

export function eventStreamUrl() {
  const query = new URLSearchParams({
    user_code: sessionStorage.getItem('user_code') || '',
    user_role: sessionStorage.getItem('user_role') || '',
    token: sessionStorage.getItem('token') || '',
  })
  return apiUrl(`/events?${query.toString()}`)
}

const api = axios.create({
  baseURL: getApiBase(),
  headers: { 'Content-Type': 'application/json' },
  // Trần 25 giây: mạng di động chập chờn thì request lỗi rõ ràng thay vì
  // treo vô hạn (trang kẹt ở trạng thái đang tải mãi).
  timeout: 25000,
})

// Tự gắn header phiên đăng nhập cho request nào còn thiếu. Các endpoint
// kiểu mới (push, devices...) bắt buộc X-User-* qua verify_session, nhưng
// nhiều nơi gọi api trần không truyền header như các helper cũ → bị 401
// (đã gặp: máy không báo cáo thiết bị, không đăng ký được thông báo đẩy,
// trang Điện thoại nhân viên báo không tải được). Chỉ điền khi chưa có,
// không đè header nơi gọi đã truyền tường minh.
api.interceptors.request.use((config) => {
  try {
    const fill = (k, v) => {
      if (!v) return
      if (typeof config.headers?.set === 'function') config.headers.set(k, v, false)
      else if (config.headers && !config.headers[k]) config.headers[k] = v
    }
    fill('X-User-Code', sessionStorage.getItem('user_code'))
    fill('X-User-Role', sessionStorage.getItem('user_role'))
    fill('X-User-Dept', sessionStorage.getItem('user_department'))
    fill('X-User-Token', sessionStorage.getItem('token'))
    // Chấm công GPS chỉ APK Android / PWA iOS: gửi tín hiệu nền tảng để
    // backend từ chối web thường gọi API trực tiếp.
    if (String(config.url || '').includes('/gps-attendance') || String(config.url || '').includes('/face-attendance')) {
      fill(GPS_PLATFORM_HEADER, getGpsPlatform().kind)
    }
  } catch { /* noop */ }
  return config
})

// Luôn dùng URL server đang lưu (đổi được lúc login, không cần rebuild APK)
api.interceptors.request.use(config => {
  config.baseURL = getApiBase()
  try {
    if (sessionStorage.getItem('gf_satellite_active') === '1' && window.__gfSatelliteAdapter) {
      config.adapter = window.__gfSatelliteAdapter
    }
  } catch { /* noop */ }
  return config
})


export function apiErrorMessage(err) {
  if (err.response?.data?.message) return String(err.response.data.message)
  const detail = err.response?.data?.detail
  if (detail) {
    // FastAPI 422: detail là mảng object {type, loc, msg, input} — trả object
    // thẳng vào JSX gây crash React #31 (GF-YF2PHE), phải ép thành chuỗi.
    if (Array.isArray(detail)) return detail.map((d) => d?.msg || JSON.stringify(d)).join('; ')
    return typeof detail === 'string' ? detail : JSON.stringify(detail)
  }
  if (err.response) return `Lỗi server: ${err.response.status}`
  if (err.code === 'ERR_NETWORK') return 'Không thể kết nối máy chủ. Kiểm tra IP/tên miền và mạng.'
  return err.message || 'Lỗi kết nối đến server'
}


export function login(employee_code, password) {
  return api.post('/auth/login', { employee_code, password })
}

export function changePassword(employee_code, old_password, new_password) {
  return api.post('/auth/change-password', { employee_code, old_password, new_password })
}

export function getProfile(employee_code) {
  return api.get('/auth/profile', { params: { employee_code } })
}

export function updateProfile(employee_code, data) {
  return api.put(`/auth/profile?employee_code=${encodeURIComponent(employee_code)}`, data)
}

export function updateUsername(employee_code, username) {
  return api.put(`/auth/profile/username?employee_code=${encodeURIComponent(employee_code)}`, { username })
}

export function getDashboardStats() {
  const userCode = sessionStorage.getItem('user_code') || ''
  const userRole = sessionStorage.getItem('user_role') || ''
  return api.get('/dashboard/stats', { params: { user_code: userCode, user_role: userRole } })
}

function orderAuthHeaders() {
  return {
    'X-User-Code': sessionStorage.getItem('user_code') || '',
    'X-User-Role': sessionStorage.getItem('user_role') || '',
    'X-User-Dept': sessionStorage.getItem('user_department') || '',
    'X-User-Token': sessionStorage.getItem('token') || '',
  }
}

export function getOrders(params = {}) {
  return api.get('/orders', { params, headers: orderAuthHeaders() })
}

export function getOrderDetail(orderNumber) {
  return api.get(`/orders/${encodeURIComponent(orderNumber)}`, { headers: orderAuthHeaders() })
}

// Số phiếu xuất kho giấy (in sẵn) ghi vào đơn — sai thì huỷ số rồi nhập lại.
export function getOrderPxkPaper(orderNumber) {
  return api.get(`/orders/${encodeURIComponent(orderNumber)}/pxk-so`, { headers: orderAuthHeaders() })
}

export function saveOrderPxkPaper(orderNumber, slipNo, slipIndex = 1) {
  return api.post(`/orders/${encodeURIComponent(orderNumber)}/pxk-so`, { slip_no: slipNo, slip_index: slipIndex }, { headers: orderAuthHeaders() })
}

export function cancelOrderPxkPaper(orderNumber, slipIndex = 1) {
  return api.delete(`/orders/${encodeURIComponent(orderNumber)}/pxk-so?slip_index=${slipIndex}`, { headers: orderAuthHeaders() })
}

export function getOrdersMonthlyReport(params = {}) {
  return api.get('/orders/analytics/monthly', { params, headers: orderAuthHeaders() })
}

export function getOrdersCustomers(params = {}) {
  return api.get('/orders/analytics/customers', { params, headers: orderAuthHeaders() })
}

export function getOrdersCustomerProfile(maKh) {
  return api.get(`/orders/analytics/customers/${encodeURIComponent(maKh)}`, { headers: orderAuthHeaders() })
}

export function syncOrdersAnalytics(pages = 80) {
  return api.post('/orders/analytics/sync', null, { params: { pages }, headers: orderAuthHeaders() })
}

export function exportOrdersAnalyticsCsv(params = {}) {
  return api.get('/orders/analytics/export.csv', { params, headers: orderAuthHeaders(), responseType: 'blob' })
}

export function updateCrmCustomerMeta(maKh, payload) {
  return api.put(`/orders/crm/customers/${encodeURIComponent(maKh)}`, payload, { headers: orderAuthHeaders() })
}

export function addCrmCustomerActivity(maKh, payload) {
  return api.post(`/orders/crm/customers/${encodeURIComponent(maKh)}/activities`, payload, { headers: orderAuthHeaders() })
}

export function toggleCrmActivity(activityId, isDone) {
  return api.patch(`/orders/crm/activities/${activityId}`, { is_done: isDone }, { headers: orderAuthHeaders() })
}

export function deleteCrmActivity(activityId) {
  return api.delete(`/orders/crm/activities/${activityId}`, { headers: orderAuthHeaders() })
}

export function getCrmTasks(status = 'open') {
  return api.get('/orders/crm/tasks', { params: { status }, headers: orderAuthHeaders() })
}

export function getCrmDeals(params = {}) {
  return api.get('/orders/crm/deals', { params, headers: orderAuthHeaders() })
}

export function createCrmDeal(payload) {
  return api.post('/orders/crm/deals', payload, { headers: orderAuthHeaders() })
}

export function updateCrmDeal(dealId, payload) {
  return api.patch(`/orders/crm/deals/${dealId}`, payload, { headers: orderAuthHeaders() })
}

export function deleteCrmDeal(dealId) {
  return api.delete(`/orders/crm/deals/${dealId}`, { headers: orderAuthHeaders() })
}

export function getCrmLeaderboard(month = '') {
  return api.get('/orders/crm/leaderboard', { params: { month }, headers: orderAuthHeaders() })
}

export function upsertCrmSalesTarget(payload) {
  return api.put('/orders/crm/targets', payload, { headers: orderAuthHeaders() })
}

export function runCrmAutomations() {
  return api.post('/orders/crm/automations/run', null, { headers: orderAuthHeaders() })
}

export function getCrmTemplates() {
  return api.get('/orders/crm/templates', { headers: orderAuthHeaders() })
}

export function postCrmFieldCheckin(maKh, payload) {
  return api.post(`/orders/crm/customers/${encodeURIComponent(maKh)}/checkin`, payload, { headers: orderAuthHeaders() })
}

export function getCrmAuditLogs(params = {}) {
  return api.get('/orders/crm/audit', { params, headers: orderAuthHeaders() })
}

export function getAiCrmCustomerBrief(maKh) {
  return api.post(`/orders/crm/customers/${encodeURIComponent(maKh)}/ai-brief`, null, { headers: orderAuthHeaders() })
}

// Góp ý cải thiện (bot nhỏ cạnh bong bóng chat)
export function submitFeedback(payload) {
  return api.post('/feedback', payload, { headers: orderAuthHeaders() })
}
export function getFeedback(scope = 'mine', status = '') {
  return api.get('/feedback', { params: { scope, status }, headers: orderAuthHeaders() })
}
export function updateFeedback(id, payload) {
  return api.patch(`/feedback/${id}`, payload, { headers: orderAuthHeaders() })
}
export function getFeedbackImage(id) {
  return api.get(`/feedback/${id}/image`, { headers: orderAuthHeaders(), responseType: 'blob' })
}

export function getWaRecords(params = {}) {
  return api.get('/wa-records', { params, headers: orderAuthHeaders() })
}

export function getWaRecord(id) {
  return api.get(`/wa-records/${id}`, { headers: orderAuthHeaders() })
}

export function updateWaRecordStatus(id, status) {
  return api.patch(`/wa-records/${id}/status`, { status }, { headers: orderAuthHeaders() })
}

export function getZaloRecords(params = {}) {
  return api.get('/zalo-records', { params, headers: orderAuthHeaders() })
}

export function getZaloRecord(id) {
  return api.get(`/zalo-records/${id}`, { headers: orderAuthHeaders() })
}

export function updateZaloRecordStatus(id, status) {
  return api.patch(`/zalo-records/${id}/status`, { status }, { headers: orderAuthHeaders() })
}

export function getAttendanceGroups(params = {}) {
  return api.get('/attendance/groups', { params, headers: orderAuthHeaders() })
}
export function getAttendanceFilterOptions(params = {}) {
  return api.get('/attendance/filter-options', { params, headers: orderAuthHeaders() })
}

export function getAttendanceEvents(params = {}) {
  return api.get('/attendance/events', { params, headers: orderAuthHeaders() })
}

export function getAttendanceVisitEvents(params = {}) {
  return api.get('/attendance/visit-events', { params, headers: orderAuthHeaders() })
}

export function getAttendanceSummary(params = {}) {
  return api.get('/attendance/summary', { params, headers: orderAuthHeaders() })
}

export function exportAttendanceXLSX(params = {}) {
  return api.get('/attendance/export.xlsx', { params, headers: orderAuthHeaders(), responseType: 'blob' })
}

export function getAttendanceIdentities() {
  return api.get('/attendance/identities', { headers: orderAuthHeaders() })
}

export function updateAttendanceIdentity(body) {
  return api.put('/attendance/identities', body, { headers: orderAuthHeaders() })
}

export function updateAttendanceVisitPlace(body) {
  return api.put('/attendance/visit-place', body, { headers: orderAuthHeaders() })
}

export function getAttendanceLocations() {
  return api.get('/attendance/locations', { headers: orderAuthHeaders() })
}

export function createAttendanceLocation(body) {
  return api.post('/attendance/locations', body, { headers: orderAuthHeaders() })
}

export function updateAttendanceLocation(id, body) {
  return api.put(`/attendance/locations/${id}`, body, { headers: orderAuthHeaders() })
}

export function deleteAttendanceLocation(id) {
  return api.delete(`/attendance/locations/${id}`, { headers: orderAuthHeaders() })
}

export function importAttendanceLocationsXLSX(file) {
  const form = new FormData()
  form.append('file', file)
  return api.post('/attendance/locations/import', form, {
    headers: { ...orderAuthHeaders(), 'Content-Type': 'multipart/form-data' },
  })
}

export function downloadAttendanceLocationsTemplate() {
  return api.get('/attendance/locations/template.xlsx', {
    headers: orderAuthHeaders(),
    responseType: 'blob',
  })
}

export function getMonitorStats(config = {}) {
  return api.get('/monitor/stats', {
    ...config,
    headers: {
      'X-User-Code': sessionStorage.getItem('user_code') || '',
      'X-User-Role': sessionStorage.getItem('user_role') || '',
      'X-User-Dept': sessionStorage.getItem('user_department') || '',
      'X-User-Token': sessionStorage.getItem('token') || '',
      ...config.headers,
    },
  })
}

export function getEmployees(keyword = '', department = '', status = '') {
  return api.get('/employees', { params: { keyword, department, status } })
}

export function getEmployee(id) {
  return api.get(`/employees/${id}`)
}

export function getEmployeeByCode(code) {
  return api.get(`/employees/by-code/${code}`)
}

export function getEmployeeEquipment(id) {
  return api.get(`/employees/${id}/equipment`)
}

export function transferEquipment(id, data) {
  return api.put(`/equipment/${id}/transfer`, data)
}

export function getEquipmentList(params = {}) {
  return api.get('/equipment', { params })
}

export function createEquipment(data) {
  return api.post('/equipment', data)
}

export function importEquipment(data) {
  return api.post('/equipment/import', data)
}

export function updateEquipment(id, data) {
  return api.put(`/equipment/${id}`, data)
}

export function revokeEquipment(id) {
  return api.put(`/equipment/${id}/revoke`)
}

export function allocateEquipment(id, data) {
  return api.put(`/equipment/${id}/allocate`, data)
}

export function getEquipmentHistory(id) {
  return api.get(`/equipment/${id}/history`)
}

export function getEquipment(id) {
  return api.get(`/equipment/${id}`)
}

export function getDepartments() {
  return api.get('/employees/departments/list')
}

export function createEmployee(data, admin_code, token, role) {
  return api.post('/employees', data, { params: { admin_code, token, role } })
}

export function updateEmployee(id, data, admin_code, token, role) {
  return api.put(`/employees/${id}`, data, { params: { admin_code, token, role } })
}

export function importEmployees(data, admin_code, token, role) {
  return api.post('/employees/import', data, { params: { admin_code, token, role } })
}

export function deduplicateEmployees(admin_code, token, role) {
  return api.post('/employees/deduplicate', null, { params: { admin_code, token, role } })
}

export function deleteEmployee(id, admin_code, token, role) {
  return api.delete(`/employees/${id}`, { params: { admin_code, token, role } })
}

export function getHrmDashboard() {
  return api.get('/employees/hrm/dashboard', { headers: orderAuthHeaders() })
}

export function getHrmOrgChart() {
  return api.get('/employees/hrm/org-chart', { headers: orderAuthHeaders() })
}

export function getHrmProfile(employeeCode) {
  return api.get(`/employees/hrm/profile/${encodeURIComponent(employeeCode)}`, { headers: orderAuthHeaders() })
}

export function updateHrmProfile(employeeCode, payload) {
  return api.put(`/employees/hrm/profile/${encodeURIComponent(employeeCode)}`, payload, { headers: orderAuthHeaders() })
}

export function addHrmHistory(employeeCode, payload) {
  return api.post(`/employees/hrm/history/${encodeURIComponent(employeeCode)}`, payload, { headers: orderAuthHeaders() })
}

export function deleteHrmHistory(eventId) {
  return api.delete(`/employees/hrm/history/${eventId}`, { headers: orderAuthHeaders() })
}

export function initHrmChecklist(employeeCode, flowType = 'onboarding') {
  return api.post(`/employees/hrm/checklist/${encodeURIComponent(employeeCode)}/init`, null, {
    params: { flow_type: flowType },
    headers: orderAuthHeaders(),
  })
}

export function toggleHrmChecklist(taskId, isDone) {
  return api.patch(`/employees/hrm/checklist/${taskId}`, { is_done: isDone }, { headers: orderAuthHeaders() })
}

export function createDepartment(data) {
  return api.post('/departments', data)
}

export function updateDepartment(id, data) {
  return api.put(`/departments/${id}`, data)
}

export function deleteDepartment(id) {
  return api.delete(`/departments/${id}`)
}

export function getTickets(status = 'Tất cả', priority = 'Tất cả', search = '') {
  return api.get('/tickets', { params: { status, priority, search } })
}

export function createTicket(data) {
  return api.post('/tickets', data)
}

export function updateTicket(id, data) {
  return api.put(`/tickets/${id}`, data)
}

export function getTicketQueuePosition(userCode) {
  return api.get('/tickets/queue-position', { params: { user_code: userCode } })
}

export function deleteTicket(id) {
  return api.delete(`/tickets/${id}`)
}

export function getBookings(date = '', resource_type = 'all', status = 'all') {
  return api.get('/bookings', { params: { date, resource_type, status } })
}

export function createBooking(data) {
  return api.post('/bookings', data, { headers: bookingAuthHeaders() })
}

export function finishBooking(id) {
  return api.put(`/bookings/${id}`, { status: 'finished' })
}

export function updateBooking(id, data) {
  return api.put(`/bookings/${id}`, data)
}

export function getResources() {
  return api.get('/bookings/resources')
}

function bookingAuthHeaders() {
  return {
    'X-User-Code': sessionStorage.getItem('user_code') || '',
    'X-User-Role': sessionStorage.getItem('user_role') || '',
    'X-User-Dept': sessionStorage.getItem('user_department') || '',
    'X-User-Token': sessionStorage.getItem('token') || '',
  }
}

export function createResource(data) {
  return api.post('/bookings/resources', data, { headers: bookingAuthHeaders() })
}

export function deleteResource(id) {
  return api.delete(`/bookings/resources/${id}`, { headers: bookingAuthHeaders() })
}

export function getBookingDates() {
  return api.get('/bookings/dates')
}

export function checkOverlap(resource_id, date, start_time, end_time) {
  return api.get('/bookings/overlap', { params: { resource_id, date, start_time, end_time } })
}

// Licenses
export function getLicenses(search = '') {
  return api.get('/licenses', { params: { search } })
}

export function getLicenseStats() {
  return api.get('/licenses/stats')
}

export function createLicense(data) {
  return api.post('/licenses', data)
}

export function deleteLicense(id) {
  return api.delete(`/licenses/${id}`)
}

export function updateLicense(id, data) {
  return api.put(`/licenses/${id}`, data)
}

export function bulkImportLicenses(equipment_id, keys, product_name, employee_id = null) {
  return api.post('/licenses/bulk', { equipment_id, keys, product_name, employee_id })
}

export function scanLicenses() {
  return api.post('/licenses/scan')
}

export function importLicenses(data) {
  return api.post('/licenses/import', data)
}

// License Categories & Items
export function getLicenseCategories() {
  return api.get('/licenses/categories')
}

export function createLicenseCategory(data) {
  return api.post('/licenses/categories', data)
}

export function updateLicenseCategory(id, data) {
  return api.put(`/licenses/categories/${id}`, data)
}

export function deleteLicenseCategory(id) {
  return api.delete(`/licenses/categories/${id}`)
}

export function getLicenseItems(catId, search = '') {
  return api.get(`/licenses/categories/${catId}/items`, { params: { search } })
}

export function createLicenseItem(catId, data) {
  return api.post(`/licenses/categories/${catId}/items`, data)
}

export function updateLicenseItem(id, data) {
  return api.put(`/licenses/items/${id}`, data)
}

export function deleteLicenseItem(id) {
  return api.delete(`/licenses/items/${id}`)
}

export function uploadLicenseContract(itemId, file) {
  const fd = new FormData()
  fd.append('file', file)
  return api.post(`/licenses/items/${itemId}/upload`, fd, {
    headers: { 'Content-Type': 'multipart/form-data' },
  })
}

// ─── Approvals ──────────────────────────────────────────────────

export function getWorkflows(active = true) {
  return api.get('/workflows', { params: { active } })
}

export function createWorkflow(data) {
  return api.post('/workflows', data)
}

export function getWorkflow(id) {
  return api.get(`/workflows/${id}`)
}

export function updateWorkflow(id, data) {
  return api.put(`/workflows/${id}`, data)
}

export function deleteWorkflow(id) {
  return api.delete(`/workflows/${id}`)
}

export function addWorkflowStep(wfId, data) {
  return api.post(`/workflows/${wfId}/steps`, data)
}

export function updateWorkflowStep(stepId, data) {
  return api.put(`/workflows/steps/${stepId}`, data)
}

export function deleteWorkflowStep(stepId) {
  return api.delete(`/workflows/steps/${stepId}`)
}

export function createApprovalRequest(data) {
  return api.post('/requests', data)
}

export function listApprovalRequests(params = {}) {
  return api.get('/requests', { params })
}

export function getApprovalRequest(id) {
  return api.get(`/requests/${id}`)
}

export function updateApprovalRequest(id, data) {
  return api.put(`/requests/${id}`, data)
}

export function submitApprovalRequest(id) {
  return api.put(`/requests/${id}/submit`)
}

export function cancelApprovalRequest(id) {
  return api.put(`/requests/${id}/cancel`)
}

export function approveRequest(id, data) {
  return api.put(`/requests/${id}/approve`, data)
}

export function rejectRequest(id, data) {
  return api.put(`/requests/${id}/reject`, data)
}

export function getPendingApprovals(userCode) {
  return api.get('/requests/pending', { params: { user_code: userCode } })
}

// ─── Business Trips ──────────────────────────────────────────────

export function getBusinessTrips(params = {}) {
  // Thêm thông tin user để backend kiểm tra phân quyền
  const userRole = sessionStorage.getItem('user_role') || 'user'
  const userCode = sessionStorage.getItem('user_code') || ''
  const userDept = sessionStorage.getItem('user_department') || ''
  
  return api.get('/business-trips', { 
    params: { 
      ...params, 
      user_code: userCode,
      user_role: userRole,
      user_dept: userDept
    } 
  })
}

export function createBusinessTrip(data) {
  return api.post('/business-trips', data)
}

export function updateBusinessTrip(id, data) {
  // Thêm thông tin user để backend kiểm tra quyền
  const userRole = sessionStorage.getItem('user_role') || 'user'
  const userCode = sessionStorage.getItem('user_code') || ''
  
  return api.put(`/business-trips/${id}`, {
    ...data,
    user_code: userCode,
    user_role: userRole
  })
}

export function deleteBusinessTrip(id) {
  // Thêm thông tin user để backend kiểm tra quyền
  const userRole = sessionStorage.getItem('user_role') || 'user'
  const userCode = sessionStorage.getItem('user_code') || ''
  
  return api.delete(`/business-trips/${id}`, {
    params: {
      user_code: userCode,
      user_role: userRole
    }
  })
}

export function getTodos(params = {}) {
  const userCode = sessionStorage.getItem('user_code') || ''
  const userRole = sessionStorage.getItem('user_role') || ''
  const userDept = sessionStorage.getItem('user_department') || ''
  const userToken = sessionStorage.getItem('token') || ''
  return api.get('/todos', {
    params,
    headers: {
      'X-User-Code': userCode,
      'X-User-Role': userRole,
      'X-User-Dept': userDept,
      'X-User-Token': userToken
    }
  })
}

export function getTodoStats() {
  const userCode = sessionStorage.getItem('user_code') || ''
  const userRole = sessionStorage.getItem('user_role') || ''
  const userDept = sessionStorage.getItem('user_department') || ''
  const userToken = sessionStorage.getItem('token') || ''
  return api.get('/todos/stats', {
    headers: {
      'X-User-Code': userCode,
      'X-User-Role': userRole,
      'X-User-Dept': userDept,
      'X-User-Token': userToken
    }
  })
}

export function createTodo(data) {
  const userCode = sessionStorage.getItem('user_code') || ''
  const userRole = sessionStorage.getItem('user_role') || ''
  const userDept = sessionStorage.getItem('user_department') || ''
  const userToken = sessionStorage.getItem('token') || ''
  return api.post('/todos', data, {
    headers: {
      'X-User-Code': userCode,
      'X-User-Role': userRole,
      'X-User-Dept': userDept,
      'X-User-Token': userToken
    }
  })
}

export function updateTodo(id, data) {
  const userCode = sessionStorage.getItem('user_code') || ''
  const userRole = sessionStorage.getItem('user_role') || ''
  const userToken = sessionStorage.getItem('token') || ''
  return api.put(`/todos/${id}`, data, {
    headers: {
      'X-User-Code': userCode,
      'X-User-Role': userRole,
      'X-User-Token': userToken
    }
  })
}

export function updateTodoStatus(id, status) {
  const userCode = sessionStorage.getItem('user_code') || ''
  const userRole = sessionStorage.getItem('user_role') || ''
  const userDept = sessionStorage.getItem('user_department') || ''
  const userToken = sessionStorage.getItem('token') || ''
  return api.patch(`/todos/${id}/status`, { status }, {
    headers: {
      'X-User-Code': userCode,
      'X-User-Role': userRole,
      'X-User-Dept': userDept,
      'X-User-Token': userToken
    }
  })
}

export function approveTodo(id) {
  const userCode = sessionStorage.getItem('user_code') || ''
  const userRole = sessionStorage.getItem('user_role') || ''
  const userDept = sessionStorage.getItem('user_department') || ''
  const userToken = sessionStorage.getItem('token') || ''
  return api.patch(`/todos/${id}/approve`, {}, {
    headers: {
      'X-User-Code': userCode,
      'X-User-Role': userRole,
      'X-User-Dept': userDept,
      'X-User-Token': userToken
    }
  })
}

export function rejectTodo(id) {
  const userCode = sessionStorage.getItem('user_code') || ''
  const userRole = sessionStorage.getItem('user_role') || ''
  const userDept = sessionStorage.getItem('user_department') || ''
  const userToken = sessionStorage.getItem('token') || ''
  return api.patch(`/todos/${id}/reject`, {}, {
    headers: {
      'X-User-Code': userCode,
      'X-User-Role': userRole,
      'X-User-Dept': userDept,
      'X-User-Token': userToken
    }
  })
}

export function getTodoAssignees() {
  const userCode = sessionStorage.getItem('user_code') || ''
  const userRole = sessionStorage.getItem('user_role') || ''
  const userDept = sessionStorage.getItem('user_department') || ''
  const userToken = sessionStorage.getItem('token') || ''
  return api.get('/todos/assignees', {
    headers: {
      'X-User-Code': userCode,
      'X-User-Role': userRole,
      'X-User-Dept': userDept,
      'X-User-Token': userToken
    }
  })
}

export function exportTodosReport(scope = 'all') {
  const userCode = sessionStorage.getItem('user_code') || ''
  const userRole = sessionStorage.getItem('user_role') || ''
  const userDept = sessionStorage.getItem('user_department') || ''
  const userToken = sessionStorage.getItem('token') || ''
  return api.get('/todos/export', {
    params: { scope },
    headers: {
      'X-User-Code': userCode,
      'X-User-Role': userRole,
      'X-User-Dept': userDept,
      'X-User-Token': userToken
    },
    responseType: 'blob'
  })
}

export function deleteTodo(id) {
  const userCode = sessionStorage.getItem('user_code') || ''
  const userRole = sessionStorage.getItem('user_role') || ''
  const userToken = sessionStorage.getItem('token') || ''
  return api.delete(`/todos/${id}`, {
    headers: {
      'X-User-Code': userCode,
      'X-User-Role': userRole,
      'X-User-Token': userToken
    }
  })
}

function todoAuthHeaders() {
  return {
    'X-User-Code': sessionStorage.getItem('user_code') || '',
    'X-User-Role': sessionStorage.getItem('user_role') || '',
    'X-User-Dept': sessionStorage.getItem('user_department') || '',
    'X-User-Token': sessionStorage.getItem('token') || ''
  }
}

export function getTodoOnlyOfficeConfig({ type = 'report', scope = 'all', attachmentId } = {}) {
  const params = { type, scope, mobile: ooMobileParam() }
  if (attachmentId) params.attachment_id = attachmentId
  return api.get('/todos/onlyoffice/config', { params, headers: todoAuthHeaders() })
}

export function getTodoComments(todoId) {
  return api.get(`/todos/${todoId}/comments`, { headers: todoAuthHeaders() })
}

export function addTodoComment(todoId, content) {
  return api.post(`/todos/${todoId}/comments`, { content }, { headers: todoAuthHeaders() })
}

export function getTodoAttachments(todoId) {
  return api.get(`/todos/${todoId}/attachments`, { headers: todoAuthHeaders() })
}

export function uploadTodoAttachment(todoId, file) {
  const fd = new FormData()
  fd.append('file', file)
  return api.post(`/todos/${todoId}/attachments`, fd, {
    headers: { ...todoAuthHeaders(), 'Content-Type': 'multipart/form-data' }
  })
}

export function addTodoUrl(todoId, url, title = '') {
  return api.post(`/todos/${todoId}/links`, { url, title }, { headers: todoAuthHeaders() })
}

export function deleteTodoAttachment(attachmentId) {
  return api.delete(`/attachments/${attachmentId}`, { headers: todoAuthHeaders() })
}

export function downloadTodoAttachment(attachmentId) {
  return api.get(`/attachments/${attachmentId}/download`, {
    headers: todoAuthHeaders(),
    responseType: 'blob'
  })
}

// ─── Documents / Storage ──────────────────────────────────────
export function getStorageConfigs(userCode = '', userRole = '', scope = '') {
  return api.get('/documents/config', {
    params: { user_code: userCode, user_role: userRole, scope }
  })
}
function docAuthParams() {
  const adminCode = sessionStorage.getItem('user_code') || ''
  const token = sessionStorage.getItem('token') || ''
  const role = sessionStorage.getItem('user_role') || ''
  return { admin_code: adminCode, token, role }
}

export function getStorageConfig(id) {
  return api.get(`/documents/config/${id}`, { params: docAuthParams() })
}
export function exportStorageConfig(id) {
  return api.get(`/documents/config/${id}/export`, { params: docAuthParams() })
}
export function createStorageConfig(data) {
  return api.post('/documents/config', data, { params: docAuthParams() })
}
export function updateStorageConfig(id, data) {
  return api.put(`/documents/config/${id}`, data, { params: docAuthParams() })
}
export function deleteStorageConfig(id) {
  return api.delete(`/documents/config/${id}`, { params: docAuthParams() })
}
export function testStorageConnection(id) {
  return api.post(`/documents/config/${id}/test`, {}, { params: docAuthParams() })
}
export function testStorageConnectionDirect(data) {
  return api.post('/documents/test-connection', data, { params: docAuthParams() })
}
export function scanStorageShares(data) {
  return api.post('/documents/scan-shares', data, { params: docAuthParams() })
}
export function scanStorageFolders(data) {
  return api.post('/documents/scan-folders', data, { params: docAuthParams() })
}
export function browseStorage(id, path = '/', userCode = '', userRole = 'user', scope = '', options = {}) {
  return api.get(`/documents/browse/${id}`, {
    params: {
      path, user_code: userCode, user_role: userRole, scope,
      limit: options.limit || 0,
      offset: options.offset || 0,
      search: options.search || '',
      sort_by: options.sortBy || 'name_asc',
    }
  })
}
export function getStoragePermissions(id) {
  return api.get(`/documents/permissions/${id}`, { params: docAuthParams() })
}
export function createStoragePermission(data) {
  return api.post('/documents/permissions', data, { params: docAuthParams() })
}
export function deleteStoragePermission(id) {
  return api.delete(`/documents/permissions/${id}`, { params: docAuthParams() })
}
export function getStorageDepartments() {
  return api.get('/documents/departments')
}

const ooMobileParam = () => (typeof window !== 'undefined' && window.innerWidth < 768 ? 1 : 0)

export function getOnlyOfficeConfig(configId, filePath, userCode, userRole, fileId = '') {
  return api.get('/documents/onlyoffice/config', {
    params: { config_id: configId, file_path: filePath, file_id: fileId, user_code: userCode, user_role: userRole, mobile: ooMobileParam() }
  })
}

// ─── Draw.io (Diagrams.net) ───────────────────────────────────
export function loadDrawioFile(configId, filePath, userCode, userRole) {
  return api.get('/documents/drawio/load', {
    params: { config_id: configId, file_path: filePath, user_code: userCode, user_role: userRole },
    responseType: 'text',
  })
}

export function saveDrawioFile(configId, filePath, xml, userCode, userRole) {
  return api.put('/documents/drawio/save', { xml }, {
    params: { config_id: configId, file_path: filePath, user_code: userCode, user_role: userRole },
  })
}

// ─── Document Sharing ───────────────────────────────────────────
function shareAuthParams() {
  const userCode = sessionStorage.getItem('user_code') || ''
  const token = sessionStorage.getItem('token') || ''
  const role = sessionStorage.getItem('user_role') || 'user'
  return { user_code: userCode, token, user_role: role }
}

export function getDocumentShares(configId, filePath) {
  return api.get('/documents/shares', {
    params: { config_id: configId, file_path: filePath, ...shareAuthParams() }
  })
}

export function createDocumentShare(data) {
  return api.post('/documents/shares', data, { params: shareAuthParams() })
}

export function deleteDocumentShare(id) {
  return api.delete(`/documents/shares/${id}`, { params: shareAuthParams() })
}

export function getShareInfo(token) {
  return api.get(`/shares/${token}/info`, { params: shareAuthParams() })
}

export function getShareContents(token, path = '') {
  return api.get(`/shares/${token}/contents`, {
    params: { path, ...shareAuthParams() }
  })
}

export function getShareOnlyOfficeConfig(token, file = {}) {
  return api.get(`/shares/${token}/onlyoffice/config`, {
    params: {
      mobile: ooMobileParam(),
      ...(file.file_path ? { file_path: file.file_path } : {}),
      ...(file.file_id ? { file_id: file.file_id } : {}),
      ...(file.file_name ? { file_name: file.file_name } : {}),
      ...shareAuthParams(),
    }
  })
}

export function getShareDownloadUrl(token, filePath = '', fileId = '', disposition = 'inline') {
  const userCode = sessionStorage.getItem('user_code') || ''
  const userToken = sessionStorage.getItem('token') || ''
  const role = sessionStorage.getItem('user_role') || 'user'
  const auth = `user_code=${encodeURIComponent(userCode)}&user_role=${encodeURIComponent(role)}&token=${encodeURIComponent(userToken)}`
  let url = `${getApiBase()}/shares/${token}/download?${auth}`
  if (filePath) url += `&file_path=${encodeURIComponent(filePath)}`
  if (fileId) url += `&file_id=${encodeURIComponent(fileId)}`
  if (disposition === 'attachment') url += '&disposition=attachment'
  return url
}

export function getShareArchiveUrl(token, path = '') {
  const userCode = sessionStorage.getItem('user_code') || ''
  const userToken = sessionStorage.getItem('token') || ''
  const role = sessionStorage.getItem('user_role') || 'user'
  const auth = `user_code=${encodeURIComponent(userCode)}&user_role=${encodeURIComponent(role)}&token=${encodeURIComponent(userToken)}`
  let url = `${getApiBase()}/shares/${token}/archive?${auth}`
  if (path) url += `&path=${encodeURIComponent(path)}`
  return url
}

// ─── Auth / Password Reset ──────────────────────────────────────
export function forgotPassword(employee_code) {
  return api.post('/auth/forgot-password', { employee_code })
}

export function verifyReset(employee_code, personal_email, new_password) {
  return api.post('/auth/verify-reset', { employee_code, personal_email, new_password })
}

export function adminResetPassword(admin_code, admin_token, target_code, new_password) {
  return api.post('/auth/admin-reset-password', { admin_code, admin_token, target_code, new_password })
}

// ─── Software Categories & Items (Refactored Module) ───────────
export function getSoftwareCategories() {
  return api.get('/software/categories')
}

export function createSoftwareCategory(data) {
  return api.post('/software/categories', data)
}

export function updateSoftwareCategory(id, data) {
  return api.put(`/software/categories/${id}`, data)
}

export function deleteSoftwareCategory(id) {
  return api.delete(`/software/categories/${id}`)
}

export function getSoftwareItems(catId, search = '') {
  return api.get(`/software/categories/${catId}/items`, { params: { search } })
}

export function createSoftwareItem(catId, data) {
  return api.post(`/software/categories/${catId}/items`, data)
}

export function updateSoftwareItem(id, data) {
  return api.put(`/software/items/${id}`, data)
}

export function deleteSoftwareItem(id) {
  return api.delete(`/software/items/${id}`)
}

export function uploadSoftwareContract(itemId, file) {
  const fd = new FormData()
  fd.append('file', file)
  return api.post(`/software/items/${itemId}/upload`, fd, {
    headers: { 'Content-Type': 'multipart/form-data' },
  })
}

// ─── Salary Slip Admin ─────────────────────────────────────────
export function getSalaryEmployees(month, department, search, admin_code, token, role) {
  return api.get('/salary-slips/admin/with-salary', {
    params: { month, department, search, admin_code, token, role }
  })
}

export function searchAllEmployees(department, search, admin_code, token, role) {
  return api.get('/salary-slips/admin/employees', {
    params: { department, search, admin_code, token, role }
  })
}

export function getSalaryView(employee_code, month, admin_code, token, role) {
  return api.get(`/salary-slips/admin/view/${employee_code}`, {
    params: { month, admin_code, token, role }
  })
}

export function updateSalaryFields(employee_code, month, fields, admin_code, token, role) {
  return api.put('/salary-slips/admin/update-fields', {
    employee_code, month, fields
  }, {
    params: { admin_code, token, role }
  })
}

export function exportSalaryPdf(employee_code, month, password, admin_code, token, role, fields) {
  return api.post('/salary-slips/admin/export-pdf', {
    employee_code, month, password, fields
  }, {
    params: { admin_code, token, role },
    responseType: 'blob'
  })
}

export function batchExportSalaryPdf(month, department, admin_code, token, role) {
  return api.post('/salary-slips/admin/batch-export-pdf', {
    month, department
  }, {
    params: { admin_code, token, role },
    responseType: 'blob'
  })
}

export function downloadSalaryTemplate() {
  return api.get('/salary-slips/admin/download-template', {
    responseType: 'blob',
  })
}

export function uploadSalaryExcel(file, month, admin_code, token, role, force = false, payment_date = '') {
  const fd = new FormData()
  fd.append('excel_file', file)
  const params = { admin_code, token, role, month, payment_date }
  if (force) params.force = 'true'
  return api.post('/salary-slips/admin/upload-salaries', fd, {
    params,
    headers: { 'Content-Type': 'multipart/form-data' },
  })
}

export function getSalaryUploadHistory(admin_code, token, role) {
  return api.get('/salary-slips/admin/upload-history', {
    params: { admin_code, token, role }
  })
}

export function getSalaryUploadFileUrl(logId, admin_code, token, role) {
  const base = getApiBase()
  const params = new URLSearchParams({ admin_code, token, role })
  return `${base}/salary-slips/admin/download-upload/${logId}?${params}`
}

export function deleteSalarySlip(employee_code, month, admin_code, token, role) {
  return api.delete(`/salary-slips/admin/${employee_code}`, {
    params: { month, admin_code, token, role }
  })
}

// ─── Salary Slip Employee ───────────────────────────────────────
export function verifySalaryView(employee_code, month, password, token, role) {
  return api.post('/salary/verify-and-view', {
    employee_code, month, password, token, role
  })
}

export function getAvailableMonths(employee_code, token, role) {
  return api.get('/salary/available-months', {
    params: { employee_code, token, role }
  })
}

export function downloadSalaryPdf(employee_code, month, password, token, role) {
  return api.post('/salary/export-pdf', {
    employee_code, month, password, token, role
  }, { responseType: 'blob' })
}

// ─── Permissions ─────────────────────────────────────────────────
export function getUsers(adminCode, token, role) {
  return api.get('/auth/users', { params: { admin_code: adminCode, token, role } })
}
export function searchUsers(q, dept, adminCode, token, role) {
  return api.get('/auth/users/search', { params: { q, department: dept, admin_code: adminCode, token, role } })
}
export function getUserPermissions(targetCode, adminCode, token, role) {
  return api.get(`/auth/permissions/${targetCode}`, { params: { admin_code: adminCode, token, role } })
}
export function updateUserPermissions(targetCode, perms, adminCode, token, role) {
  return api.put(`/auth/permissions/${targetCode}`, perms, { params: { admin_code: adminCode, token, role } })
}
export function updateUserRole(targetCode, newRole, adminCode, token, role) {
  return api.put(`/auth/role/${targetCode}`, { role: newRole }, { params: { admin_code: adminCode, token, role } })
}
export function getPermissionModules() {
  return api.get('/auth/permissions/modules')
}
// ─── Document Permissions ────────────────────────────────────────
export function createDepartmentPermission(data, adminCode, token, role) {
  return api.post('/documents/permissions/department', data, { params: { admin_code: adminCode, token, role } })
}

// ─── Chat Nội bộ ─────────────────────────────────────────────────
function chatAuthHeaders() {
  return {
    'X-User-Code': sessionStorage.getItem('user_code') || '',
    'X-User-Role': sessionStorage.getItem('user_role') || '',
    'X-User-Dept': sessionStorage.getItem('user_department') || '',
    'X-User-Token': sessionStorage.getItem('token') || '',
  }
}

export function getChatRooms() {
  return api.get('/chat/rooms', { headers: chatAuthHeaders() })
}

export function getChatMessages(roomId, limit = 50, offset = 0, before = undefined) {
  return api.get(`/chat/messages/${roomId}`, {
    params: { limit, offset, before },
    headers: chatAuthHeaders(),
  })
}

export function createChatRoom(data) {
  return api.post('/chat/rooms', data, { headers: chatAuthHeaders() })
}

export function uploadChatFile(file) {
  const fd = new FormData()
  fd.append('file', file)
  return api.post('/chat/upload', fd, {
    headers: { ...chatAuthHeaders(), 'Content-Type': 'multipart/form-data' },
  })
}

export function getChatContacts(q = '') {
  return api.get('/chat/contacts', { params: { q }, headers: chatAuthHeaders() })
}

export function getChatOnline() {
  return api.get('/chat/online', { headers: chatAuthHeaders() })
}

export function getChatIceServers() {
  return api.get('/chat/ice-servers', { headers: chatAuthHeaders(), timeout: 2500 })
}

export function getPendingIncomingCall() {
  return api.get('/chat/pending-call', { headers: chatAuthHeaders(), timeout: 2500 })
}

export function postChatCallLog(payload) {
  return api.post('/chat/call-log', payload, { headers: chatAuthHeaders(), timeout: 3000 }).catch(() => {})
}

export function getChatClientId() {
  const key = 'gf_chat_client_id'
  let clientId = sessionStorage.getItem(key)
  if (!clientId) {
    clientId = globalThis.crypto?.randomUUID?.()
      || `client-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`
    sessionStorage.setItem(key, clientId)
  }
  return clientId
}

export function markChatPresenceOffline() {
  const clientId = sessionStorage.getItem('gf_chat_client_id')
  if (!clientId) return Promise.resolve()
  return api.post(
    '/chat/presence/offline',
    { client_id: clientId },
    { headers: chatAuthHeaders(), timeout: 1500 },
  )
}

export function getChatRoomMembers(roomId) {
  return api.get(`/chat/rooms/${roomId}/members`, { headers: chatAuthHeaders() })
}

export function renameChatRoom(roomId, name) {
  return api.put(`/chat/rooms/${roomId}`, { name }, { headers: chatAuthHeaders() })
}

export function hideChatRoom(roomId) {
  return api.post(`/chat/rooms/${roomId}/hide`, {}, { headers: chatAuthHeaders() })
}

export function deleteChatConversation(roomId) {
  return api.delete(`/chat/rooms/${roomId}/conversation`, { headers: chatAuthHeaders() })
}

export function deleteChatRoom(roomId) {
  return api.delete(`/chat/rooms/${roomId}`, { headers: chatAuthHeaders() })
}

export function addChatRoomMembers(roomId, employeeCodes) {
  return api.post(`/chat/rooms/${roomId}/members`, { employee_codes: employeeCodes }, { headers: chatAuthHeaders() })
}

export function removeChatRoomMember(roomId, employeeCode) {
  return api.delete(`/chat/rooms/${roomId}/members/${encodeURIComponent(employeeCode)}`, { headers: chatAuthHeaders() })
}

export function getChatPinnedMessages(roomId) {
  return api.get(`/chat/rooms/${roomId}/pinned`, { headers: chatAuthHeaders() })
}

export function pinChatMessage(messageId) {
  return api.put(`/chat/messages/${messageId}/pin`, {}, { headers: chatAuthHeaders() })
}

export function unpinChatMessage(messageId) {
  return api.delete(`/chat/messages/${messageId}/pin`, { headers: chatAuthHeaders() })
}

export function recallChatMessage(messageId) {
  return api.post(`/chat/messages/${messageId}/recall`, {}, { headers: chatAuthHeaders() })
}
export function reactChatMessage(messageId, emoji) {
  return api.put(`/chat/messages/${messageId}/reaction`, { emoji }, { headers: chatAuthHeaders() })
}
export function forwardChatMessages(messageIds, roomId) {
  return api.post('/chat/messages/forward', { message_ids: messageIds, room_id: roomId }, { headers: chatAuthHeaders() })
}
export function searchChatMessages(roomId, q) {
  return api.get(`/chat/rooms/${roomId}/search`, { params: { q }, headers: chatAuthHeaders() })
}
export function markChatRoomRead(roomId) {
  return api.post(`/chat/rooms/${roomId}/read`, {}, { headers: chatAuthHeaders() })
}
export function previewChatArchive(startDate, endDate, roomTypes = ['department', 'group', 'direct'], roomIds = []) {
  return api.post('/chat/archives/preview', { start_date: startDate, end_date: endDate, room_types: roomTypes, room_ids: roomIds }, { headers: chatAuthHeaders() })
}

export function createChatArchive(startDate, endDate, roomTypes = ['department', 'group', 'direct'], roomIds = []) {
  return api.post('/chat/archives', { start_date: startDate, end_date: endDate, room_types: roomTypes, room_ids: roomIds }, { headers: chatAuthHeaders() })
}

export function getChatArchives() {
  return api.get('/chat/archives', { headers: chatAuthHeaders() })
}

export function uploadChatArchive(file) {
  const formData = new FormData()
  formData.append('file', file)
  return api.post('/chat/archives/upload', formData, {
    headers: { ...chatAuthHeaders(), 'Content-Type': 'multipart/form-data' },
  })
}

export function deleteChatArchive(filename) {
  return api.delete(`/chat/archives/${encodeURIComponent(filename)}`, { headers: chatAuthHeaders() })
}

export function restoreChatArchive(filename) {
  return api.post('/chat/archives/restore', { filename }, { headers: chatAuthHeaders() })
}

export function downloadChatArchive(filename) {
  return api.get(`/chat/archives/${encodeURIComponent(filename)}/download`, {
    headers: chatAuthHeaders(),
    responseType: 'blob',
  })
}

export function chatWebSocketUrl() {
  const code = sessionStorage.getItem('user_code') || ''
  const token = sessionStorage.getItem('token') || ''
  const origin = getServerOrigin()
  return buildChatWebSocketUrl(origin, window.location.origin, token, code, getChatClientId())
}

export function chatWebSocketConnection() {
  const code = sessionStorage.getItem('user_code') || ''
  const token = sessionStorage.getItem('token') || ''
  const origin = getServerOrigin()
  return buildChatWebSocketConnection(origin, window.location.origin, token, code, getChatClientId())
}

// ─── Admin module backups (v2) ──────────────────────────────────
export const getBackupOverview = () => api.get('/admin/module-backups/overview', { headers: chatAuthHeaders() })
export const scanModuleBackup = (module, startDate, endDate) => api.post('/admin/module-backups/scan', { module, start_date: startDate || '', end_date: endDate || '' }, { headers: chatAuthHeaders() })
export const createModuleBackup = (module, startDate, endDate, recordIds, cleanup, includeSensitive = false) =>
  api.post('/admin/module-backups', {
    module,
    start_date: startDate || null,
    end_date: endDate || null,
    record_ids: recordIds || [],
    cleanup: !!cleanup,
    include_sensitive: !!includeSensitive,
  }, { headers: chatAuthHeaders() })
export const getModuleBackups = () => api.get('/admin/module-backups', { headers: chatAuthHeaders() })
export const inspectModuleBackup = filename => api.get(`/admin/module-backups/${encodeURIComponent(filename)}/inspect`, { headers: chatAuthHeaders() })
export const restoreModuleBackup = filename => api.post('/admin/module-backups/restore', { filename }, { headers: chatAuthHeaders() })
export const deleteModuleBackup = filename => api.delete(`/admin/module-backups/${encodeURIComponent(filename)}`, { headers: chatAuthHeaders() })
export const downloadModuleBackup = filename => api.get(`/admin/module-backups/${encodeURIComponent(filename)}/download`, { headers: chatAuthHeaders(), responseType: 'blob' })
export function uploadModuleBackup(file) {
  const formData = new FormData(); formData.append('file', file)
  return api.post('/admin/module-backups/upload', formData, { headers: { ...chatAuthHeaders(), 'Content-Type': 'multipart/form-data' } })
}
export const getBackupSchedule = () => api.get('/admin/module-backups/schedule', { headers: chatAuthHeaders() })
export const saveBackupSchedule = data => api.put('/admin/module-backups/schedule', data, { headers: chatAuthHeaders() })
export const runBackupScheduleNow = () => api.post('/admin/module-backups/schedule/run-now', {}, { headers: chatAuthHeaders() })

// ─── Cài đặt hệ thống (admin): nền màn hình đăng nhập ──────────
// GET metadata public (trang login chưa đăng nhập vẫn đọc được);
// upload/reset cần phiên admin như module Backup dữ liệu.
export const getLoginBackground = () => api.get('/app/login-background')
export function uploadLoginBackground(variant, file) {
  const formData = new FormData(); formData.append('file', file)
  return api.post(`/admin/login-background/${variant}`, formData, { headers: { ...chatAuthHeaders(), 'Content-Type': 'multipart/form-data' } })
}
export const resetLoginBackground = variant => api.delete(`/admin/login-background/${variant}`, { headers: chatAuthHeaders() })

// ─── Tạm tắt giao diện Desktop PC (admin bật trên điện thoại) ───
// GET public để desktop web tự hiện màn hình chờ + link APK; kèm phiên
// hiện tại để server xác thực admin_bypass (role lấy từ DB, không tin
// client tự khai). PUT chỉ admin. Điện thoại/APK/PWA không bị chặn.
export const getDesktopGate = () => api.get('/app/desktop-gate', { timeout: 4000, headers: chatAuthHeaders() })
export const saveDesktopGate = (enabled, allowedUserCodes) => api.put(
  '/admin/desktop-gate',
  allowedUserCodes === undefined ? { enabled } : { enabled, allowed_user_codes: allowedUserCodes },
  { headers: chatAuthHeaders() },
)
// Whitelist vào Desktop PC (Cài đặt → Phân quyền → Vào Desktop PC):
// chỉ gửi danh sách mã, trạng thái bật/tắt gate giữ nguyên ở server.
export const saveDesktopWhitelist = allowedUserCodes => api.put(
  '/admin/desktop-gate',
  { allowed_user_codes: allowedUserCodes },
  { headers: chatAuthHeaders() },
)

// ─── Cài đặt hệ thống (admin): âm thanh thông báo & nhạc chuông mặc định ──
export const getAppChatSounds = () => api.get('/app/chat-sounds')
export function uploadAppChatSound(kind, file) {
  const formData = new FormData()
  formData.append('file', file)
  return api.post(`/admin/chat-sounds/${kind}`, formData, {
    headers: { ...chatAuthHeaders(), 'Content-Type': 'multipart/form-data' },
  })
}
export const resetAppChatSound = kind => api.delete(`/admin/chat-sounds/${kind}`, { headers: chatAuthHeaders() })
export const saveAppCallVideoQuality = quality => api.put('/admin/call-video-quality', { quality }, { headers: chatAuthHeaders() })

// ─── Cài đặt Trợ lý AI (LLM) — chỉ admin ───────────────────────
// Gán API token/key Google Gemini / ChatGPT (OpenAI) + chọn model.
// Key chỉ gửi lên server lưu, GET chỉ nhận dạng che ••••1234.
export const getAiLlmSettings = () => api.get('/admin/ai-llm', { headers: chatAuthHeaders() })
export const saveAiLlmSettings = data => api.put('/admin/ai-llm', data, { headers: chatAuthHeaders() })
export const testAiLlmSettings = data => api.post('/admin/ai-llm/test', data, { headers: chatAuthHeaders() })
export const getAiLlmAnalytics = (days = 30) => api.get('/admin/ai-llm/analytics', { params: { days }, headers: chatAuthHeaders() })

// ─── Forum — Thông báo nội bộ (forum-like) ──────────────────────────
function forumAuthHeaders() {
  return {
    'X-User-Code': sessionStorage.getItem('user_code') || '',
    'X-User-Role': sessionStorage.getItem('user_role') || '',
    'X-User-Dept': sessionStorage.getItem('user_department') || '',
    'X-User-Token': sessionStorage.getItem('token') || '',
  }
}

export function getForumPosts() {
  return api.get('/forum/posts', { headers: forumAuthHeaders() })
}

export function createForumPost(data) {
  return api.post('/forum/posts', data, { headers: forumAuthHeaders() })
}

export function updateForumPost(id, data) {
  return api.put(`/forum/posts/${id}`, data, { headers: forumAuthHeaders() })
}

export function deleteForumPost(id) {
  return api.delete(`/forum/posts/${id}`, { headers: forumAuthHeaders() })
}

export function getForumReplies(postId) {
  return api.get(`/forum/posts/${postId}/replies`, { headers: forumAuthHeaders() })
}

export function getForumOnlyOfficeConfig(postId) {
  return api.get(`/forum/posts/${postId}/onlyoffice/config`, { params: { mobile: ooMobileParam() }, headers: forumAuthHeaders() })
}

export function createForumReply(postId, content) {
  return api.post(`/forum/posts/${postId}/replies`, { content }, { headers: forumAuthHeaders() })
}

export function uploadForumFile(file) {
  const fd = new FormData()
  fd.append('file', file)
  return api.post('/forum/upload', fd, {
    headers: { ...forumAuthHeaders(), 'Content-Type': 'multipart/form-data' },
  })
}

// PDF đính kèm → danh sách trang ảnh WebP đã convert (xem nhanh thay OnlyOffice)
export function getForumPdfPages(filename) {
  return api.get(`/forum/uploads/${encodeURIComponent(filename)}/pages`, { headers: forumAuthHeaders() })
}

// PDF scan tai lieu -> trang anh WebP (xem trong app, WebView khong render PDF)
export function getScanPdfPages(scanId) {
  return api.get(`/scan-documents/${scanId}/pages`)
}

// PDF trong module Tài liệu → trang ảnh WebP (storage FTP/SMB/GDrive)
export function getDocumentPdfPages({ configId, filePath, fileId = '', size = 0, userCode, userRole }) {
  const params = {
    config_id: configId,
    file_path: filePath,
    file_id: fileId,
    size,
    user_code: userCode,
    user_role: userRole,
  }
  return api.get('/documents/pdf-pages', { params })
}

// ─── Mail (Outlook-like) ────────────────────────────────────────────────
function mailAuthHeaders() {
  return {
    'X-User-Code': sessionStorage.getItem('user_code') || '',
    'X-User-Role': sessionStorage.getItem('user_role') || '',
    'X-User-Dept': sessionStorage.getItem('user_department') || '',
    'X-User-Token': sessionStorage.getItem('token') || '',
  }
}

export function getMailAccounts() {
  return api.get('/mail/accounts', { headers: mailAuthHeaders() })
}

export function createMailAccount(data) {
  return api.post('/mail/accounts', data, { headers: mailAuthHeaders() })
}

export function testMailAccount(data) {
  return api.post('/mail/accounts/test', data, { headers: mailAuthHeaders() })
}

export function deleteMailAccount(accountId) {
  return api.delete(`/mail/accounts/${accountId}`, { headers: mailAuthHeaders() })
}

export function syncMailAccount(accountId, limit) {
  return api.post(`/mail/accounts/${accountId}/sync`, null, {
    params: limit ? { limit } : {},
    headers: mailAuthHeaders(),
  })
}

export function createMailDemo() {
  return api.post('/mail/demo', null, { headers: mailAuthHeaders() })
}

export function getMailFolders(accountId) {
  return api.get('/mail/folders', {
    params: accountId ? { account_id: accountId } : {},
    headers: mailAuthHeaders(),
  })
}

export function getMailMessages(params = {}) {
  return api.get('/mail/messages', { params, headers: mailAuthHeaders() })
}

export function getMailMessage(messageId) {
  return api.get(`/mail/messages/${messageId}`, { headers: mailAuthHeaders() })
}

export function getMailThread(threadKey) {
  return api.get(`/mail/threads/${encodeURIComponent(threadKey)}`, { headers: mailAuthHeaders() })
}

export function updateMailFlags(messageId, payload) {
  return api.post(`/mail/messages/${messageId}/flags`, payload, { headers: mailAuthHeaders() })
}

export function deleteMailMessage(messageId) {
  return api.delete(`/mail/messages/${messageId}`, { headers: mailAuthHeaders() })
}

export function getMailUnread() {
  return api.get('/mail/unread', { headers: mailAuthHeaders() })
}

export function getMailContacts(q = '') {
  return api.get('/mail/contacts', { params: { q }, headers: mailAuthHeaders() })
}

export function getMailDrafts() {
  return api.get('/mail/drafts', { headers: mailAuthHeaders() })
}

export function createMailDraft(data) {
  return api.post('/mail/drafts', data, { headers: mailAuthHeaders() })
}

export function updateMailDraft(draftId, data) {
  return api.patch(`/mail/drafts/${draftId}`, data, { headers: mailAuthHeaders() })
}

export function deleteMailDraft(draftId) {
  return api.delete(`/mail/drafts/${draftId}`, { headers: mailAuthHeaders() })
}

export function sendMailDraft(draftId) {
  return api.post(`/mail/drafts/${draftId}/send`, null, { headers: mailAuthHeaders() })
}

export function uploadMailAttachment(file) {
  const fd = new FormData()
  fd.append('file', file)
  return api.post('/mail/attachments/upload', fd, {
    headers: { ...mailAuthHeaders(), 'Content-Type': 'multipart/form-data' },
  })
}

export function mailAttachmentUrl(path) {
  return apiUrl(path)
}

export default api

export function getShareThumbnailUrl(token, filePath = '', fileId = '', size = 400, thumbLink = '', fileName = '') {
  const userCode = sessionStorage.getItem('user_code') || ''
  const userToken = sessionStorage.getItem('token') || ''
  const role = sessionStorage.getItem('user_role') || 'user'
  const params = new URLSearchParams({ user_code: userCode, user_role: role, token: userToken, size: String(size) })
  if (filePath) params.set('file_path', filePath)
  if (fileId) params.set('file_id', fileId)
  if (fileName) params.set('file_name', fileName)
  if (thumbLink) params.set('thumb_link', thumbLink)
  return `${getApiBase()}/shares/${token}/thumbnail?${params.toString()}`
}

// ─── Chấm công GPS (tích hợp chamconggps + Firebase Firestore) ───────────
export function getGpsAttendanceState() {
  return api.get('/gps-attendance/state')
}
export function gpsCheckIn(payload) {
  return api.post('/gps-attendance/check-in', payload)
}
export function gpsCheckOut(payload = {}) {
  return api.post('/gps-attendance/check-out', payload)
}
// Chấm công khuôn mặt kèm toạ độ GPS, song song với GPS
export function getFaceAttendanceState() {
  return api.get('/face-attendance/state')
}
export function faceAttendanceCheck(payload) {
  return api.post('/face-attendance/check', payload)
}
export function getMyFaceTemplate() {
  return api.get('/face-attendance/my-template')
}
export function selfEnrollFace(payload) {
  return api.post('/face-attendance/self-enroll', payload)
}
export function adminGetFaceTemplates() {
  return api.get('/face-attendance/admin/templates')
}
export function adminGetFaceRecords(limit = 30) {
  return api.get('/face-attendance/admin/records', { params: { limit } })
}
export function adminEnrollFace(payload) {
  return api.post('/face-attendance/admin/enroll', payload)
}
export function adminGetFaceTemplateStatus(params = {}) {
  return api.get('/face-attendance/admin/template-status', { params })
}
export function adminGetFaceTemplateRequests() {
  return api.get('/face-attendance/admin/template-requests')
}
export function adminApproveFaceTemplateRequest(id) {
  return api.post('/face-attendance/admin/template-requests/' + id + '/approve')
}
export function adminRejectFaceTemplateRequest(id, payload) {
  return api.post('/face-attendance/admin/template-requests/' + id + '/reject', payload)
}
export function gpsCloseActiveSessions() {
  return api.post('/gps-attendance/close-active')
}
export function getGpsAttendanceHistory(params = {}) {
  return api.get('/gps-attendance/history', { params })
}
export function sendGpsPing(payload) {
  return api.post('/gps-attendance/ping', payload)
}
export function getGpsNotifications(params = {}) {
  return api.get('/gps-attendance/notifications', { params })
}
export function markGpsNotificationRead(notifId, read = true) {
  return api.post(`/gps-attendance/notifications/${notifId}/read`, null, { params: { read } })
}
export function markAllGpsNotificationsRead() {
  return api.post('/gps-attendance/notifications/read-all')
}
export function adminGetGpsUserOffices(q = '') {
  return api.get('/gps-attendance/admin/user-offices', { params: { q } })
}
export function adminSetGpsUserOffices(employeeCode, locationIds) {
  return api.put(`/gps-attendance/admin/user-offices/${encodeURIComponent(employeeCode)}`, {
    location_ids: locationIds,
  })
}
export function adminGetGpsPings(params = {}) {
  return api.get('/gps-attendance/admin/pings', { params })
}
export function adminCreateGpsNotification(payload) {
  return api.post('/gps-attendance/admin/notifications', payload)
}
export function adminDeleteGpsNotification(notifId) {
  return api.delete(`/gps-attendance/admin/notifications/${notifId}`)
}
export function getGpsFirebaseStatus() {
  return api.get('/gps-attendance/firebase/status')
}
export function syncGpsFirebaseAll() {
  return api.post('/gps-attendance/firebase/sync')
}
// Tổng hợp Chấm công GPS trong Cài đặt — chỉ nguồn GPS, không gồm Zalo/WhatsApp
export function getGpsSummary(params = {}) {
  return api.get('/gps-attendance/admin/summary', { params })
}
export function exportGpsSummaryCsv(params = {}) {
  return api.get('/gps-attendance/admin/summary/export.csv', { params, responseType: 'blob' })
}

// ── Bảng công / Ca làm việc / Cài đặt chấm công ──
export function getAttendanceWorkSettings() {
  return api.get('/attendance/work/settings', { headers: orderAuthHeaders() })
}
export function updateAttendanceWorkSettings(settings) {
  return api.put('/attendance/work/settings', { settings }, { headers: orderAuthHeaders() })
}
export function createAttendanceShift(body) {
  return api.post('/attendance/work/shifts', body, { headers: orderAuthHeaders() })
}
export function updateAttendanceShift(id, body) {
  return api.put(`/attendance/work/shifts/${id}`, body, { headers: orderAuthHeaders() })
}
export function deleteAttendanceShift(id) {
  return api.delete(`/attendance/work/shifts/${id}`, { headers: orderAuthHeaders() })
}
export function createAttendanceHoliday(body) {
  return api.post('/attendance/work/holidays', body, { headers: orderAuthHeaders() })
}
export function deleteAttendanceHoliday(id) {
  return api.delete(`/attendance/work/holidays/${id}`, { headers: orderAuthHeaders() })
}
export function getAttendanceWorkEmployees() {
  return api.get('/attendance/work/employees', { headers: orderAuthHeaders() })
}
export function getAttendanceAssignments() {
  return api.get('/attendance/work/assignments', { headers: orderAuthHeaders() })
}
export function createAttendanceAssignment(body) {
  return api.post('/attendance/work/assignments', body, { headers: orderAuthHeaders() })
}
export function deleteAttendanceAssignment(id) {
  return api.delete(`/attendance/work/assignments/${id}`, { headers: orderAuthHeaders() })
}
export function assignAttendanceRoster(body) {
  return api.post('/attendance/work/roster', body, { headers: orderAuthHeaders() })
}
export function getAttendanceRoster(params = {}) {
  return api.get('/attendance/work/roster', { params, headers: orderAuthHeaders() })
}
export function deleteAttendanceRoster(body) {
  return api.post('/attendance/work/roster/delete', body, { headers: orderAuthHeaders() })
}
export function getAttendanceDaily(params = {}) {
  return api.get('/attendance/work/daily', { params, headers: orderAuthHeaders() })
}
export function recalcAttendanceDaily(body) {
  return api.post('/attendance/work/recalc', body, { headers: orderAuthHeaders() })
}
export function overrideAttendanceDaily(body) {
  return api.post('/attendance/work/daily/override', body, { headers: orderAuthHeaders() })
}
export function exportAttendanceWorkXLSX(params = {}) {
  return api.get('/attendance/work/export.xlsx', { params, headers: orderAuthHeaders(), responseType: 'blob' })
}

// ─── Chỉ mục tài liệu cho Trợ lý AI (quản lý trong module Tài liệu) ───
export function getDocAiIndexStatus() {
  return api.get('/documents/ai-index/status', { params: docAuthParams() })
}
export function syncDocAiIndex(configId = null) {
  return api.post('/documents/ai-index/sync',
    configId ? { config_id: configId } : {}, { params: docAuthParams() })
}
export function setDocAiIndexEnabled(configId, enabled) {
  return api.put(`/documents/ai-index/${configId}/enabled`,
    { enabled }, { params: docAuthParams() })
}

// ─── Server backup (systemd 02:00, admin) ───────────────────────
export const getServerBackup = () => api.get('/admin/server-backup', { headers: chatAuthHeaders() })
export const runServerBackupNow = () => api.post('/admin/server-backup/run-now', {}, { headers: chatAuthHeaders() })
export const restoreTestServerBackup = filename => api.post('/admin/server-backup/restore-test', { filename }, { headers: chatAuthHeaders() })
export const saveServerBackupSchedule = data => api.put('/admin/server-backup/schedule', data, { headers: chatAuthHeaders() })
export const serverBackupDownloadTicket = filename => api.post('/admin/server-backup/download-ticket', { filename }, { headers: chatAuthHeaders() })

export const getDeviceProbe = () => api.get('/push/admin/probe', { headers: chatAuthHeaders() })
export const runDeviceProbe = () => api.post('/push/admin/probe', {}, { headers: chatAuthHeaders(), timeout: 60000 })
