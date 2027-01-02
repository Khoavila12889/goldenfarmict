import api, { apiUrl } from './api'
import { getGpsPlatform } from './platform'

// ─── Chế độ vệ tinh GPS + Lương ────────────────────────────────────
// Khi app không tới được mạng nội bộ (noibo.canhdongvang.vn), app chỉ
// hiện Chấm công Face+GPS + Phiếu lương qua vệ tinh
// https://gps.canhdongvang.vn (gf-satellite trên VPS mail). Đăng nhập
// vệ tinh bằng mã NV/username + mật khẩu đăng nhập app (hash đồng bộ
// từ on-prem) hoặc mật khẩu phiếu lương; session trust nhớ trên máy
// 30 ngày (localStorage) nên lần sau tự vào. Trust token thiết bị cấp
// lúc còn mạng nội bộ (POST /api/satellite/trust) vẫn giữ làm dự phòng
// và để điền sẵn mã NV. Dữ kiện đồng bộ về on-prem sau (replay UUID).

export const SATELLITE_ORIGIN = 'https://gps.canhdongvang.vn'
// Cùng một vệ tinh, hai tên miền: canhdongvang chính (DNS + HTTPS đã
// live), goldenfarm dự phòng.
const SATELLITE_ORIGINS = [SATELLITE_ORIGIN, 'https://gps.goldenfarm.com.vn']
const TRUST_KEY = 'gf_sat_trust'
const SESSION_KEY = 'gf_sat_session'
export const SATELLITE_MODE_EVENT = 'gf:satellite-mode'

// Login/màn hình khác gọi khi noibo không tới được: SatelliteGate nghe
// sự kiện này và chuyển app sang chế độ vệ tinh ngay, không kẹt login.
export function requestSatelliteMode() {
  try { window.dispatchEvent(new CustomEvent(SATELLITE_MODE_EVENT)) } catch { /* noop */ }
}

export function getSatelliteTrust() {
  try {
    const saved = JSON.parse(localStorage.getItem(TRUST_KEY) || 'null')
    if (saved && saved.code && saved.token) return saved
  } catch { /* noop */ }
  return null
}

function saveSatelliteTrust(trust) {
  try { localStorage.setItem(TRUST_KEY, JSON.stringify(trust)) } catch { /* noop */ }
}

// Mạng nội bộ còn tới được không: phải nhận đúng JSON health của hệ
// chính (status ok). Trang lỗi 502/captive portal/timeout/lỗi mạng đều
// là không tới được -> chế độ vệ tinh (bản 1.0.311 coi mọi HTTP là tới
// được nên có lúc kẹt màn login 'Không thể kết nối máy chủ').
export async function probeInternal(timeoutMs = 3000) {
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null
  try {
    const res = await fetch(`${apiUrl('/health')}?t=${Date.now()}`, {
      method: 'GET',
      cache: 'no-store',
      signal: ctrl?.signal,
    })
    if (!res.ok) return false
    const data = await res.json().catch(() => null)
    return data?.status === 'ok'
  } catch {
    return false
  } finally {
    if (timer) clearTimeout(timer)
  }
}

async function sha256Hex(text) {
  try {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
  } catch {
    return ''
  }
}

// Cấp/làm mới trust token khi còn mạng nội bộ. Chạy nền, lỗi thì bỏ qua
// (lần mở app sau thử lại) — không chặn đăng nhập hay Dashboard.
let trustEnsureInFlight = null
export function ensureSatelliteTrust() {
  if (trustEnsureInFlight) return trustEnsureInFlight
  trustEnsureInFlight = (async () => {
    try {
      const code = sessionStorage.getItem('user_code') || ''
      const token = sessionStorage.getItem('token') || ''
      if (!code || !token) return null
      const checkedKey = `gf_sat_trust_checked_${code}`
      if (sessionStorage.getItem(checkedKey)) return getSatelliteTrust()
      const existing = getSatelliteTrust()
      const currentHash = existing && existing.code === code
        ? await sha256Hex(existing.token)
        : ''
      const res = await api.post('/satellite/trust', {
        current_trust_hash: currentHash || null,
        device_label: getGpsPlatform().kind || '',
      }, { timeout: 10000 })
      const d = res?.data || {}
      sessionStorage.setItem(checkedKey, '1')
      if (d.trust_token) {
        const trust = {
          code: d.employee_code || code,
          name: d.full_name || sessionStorage.getItem('user_name') || code,
          token: d.trust_token,
          issued_at: new Date().toISOString(),
        }
        saveSatelliteTrust(trust)
        return trust
      }
      if (d.unchanged && existing && existing.code === code) return existing
      return getSatelliteTrust()
    } catch {
      return null
    } finally {
      trustEnsureInFlight = null
    }
  })()
  return trustEnsureInFlight
}

async function satellitePost(path, extra = {}, timeoutMs = 15000) {
  const trust = getSatelliteTrust()
  if (!trust) {
    throw new Error('Chưa đăng nhập được trên thiết bị này. Đăng nhập lại.')
  }
  let lastNetworkError = null
  for (const origin of SATELLITE_ORIGINS) {
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null
  try {
    const res = await fetch(`${origin}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        employee_code: trust.code,
        trust_token: trust.token,
        ...extra,
      }),
      signal: ctrl?.signal,
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      throw new Error(data?.error || `Máy chủ trả lỗi ${res.status}`)
    }
    return data
  } catch (err) {
    if (err?.name === 'AbortError' || err instanceof TypeError) {
      // Lỗi mạng/DNS ở tên miền này: thử tên miền vệ tinh còn lại.
      lastNetworkError = err
      continue
    }
    throw err
  } finally {
    if (timer) clearTimeout(timer)
  }
  }
  if (lastNetworkError?.name === 'AbortError') {
    throw new Error('Máy chủ không phản hồi. Kiểm tra mạng rồi thử lại.')
  }
  throw new Error('Không kết nối được máy chủ. Kiểm tra mạng rồi thử lại.')
}

// Chấm IN/OUT qua vệ tinh: vệ tinh tự xác định IN/OUT theo phiên mở.
export function satelliteCheck({ latitude, longitude, accuracy }) {
  return satellitePost('/api/check', {
    lat: latitude,
    lng: longitude,
    accuracy: accuracy ?? null,
    device_platform: getGpsPlatform().kind || '',
  })
}

// Phiếu lương chính chủ qua vệ tinh, hai bước như nội bộ:
// không month -> { months: [...] }; có month (+ salary_password nếu
// phiếu có mật khẩu) -> { month, data: payload }.
export function satelliteSalaryMonths() {
  return satellitePost('/api/salary')
}

export async function satelliteSalaryMonth(month, salaryPassword = '') {
  if (!salaryPassword.trim()) {
    throw Object.assign(new Error('Cần mật khẩu phiếu lương'), { needSalaryPassword: true })
  }
  return satellitePost('/api/salary', {
    month,
    ...(salaryPassword ? { salary_password: salaryPassword } : {}),
  })
}

// ─── Session đăng nhập vệ tinh (trust nhớ máy) ──────────────────────
export function getSatelliteSession() {
  try {
    const saved = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null')
    if (saved && saved.code && saved.token) return saved
  } catch { /* noop */ }
  return null
}

function saveSatelliteSession(session) {
  try { localStorage.setItem(SESSION_KEY, JSON.stringify(session)) } catch { /* noop */ }
}

export function clearSatelliteSession() {
  try { localStorage.removeItem(SESSION_KEY) } catch { /* noop */ }
}

export function clearSatelliteTrust() {
  try { localStorage.removeItem(TRUST_KEY) } catch { /* noop */ }
  clearSatelliteSession()
}

async function satelliteFetch(path, { body = {}, token = '', timeoutMs = 20000 } = {}) {
  const session = getSatelliteSession()
  const origins = session?.origin
    ? [session.origin, ...SATELLITE_ORIGINS.filter((o) => o !== session.origin)]
    : SATELLITE_ORIGINS
  let lastNetworkError = null
  for (const origin of origins) {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null
    try {
      const res = await fetch(`${origin}${path}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(body),
        signal: ctrl?.signal,
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        const err = new Error(data?.error || `Máy chủ trả lỗi ${res.status}`)
        err.status = res.status
        err.needSalaryPassword = Boolean(data?.need_salary_password)
        throw err
      }
      return { data, origin }
    } catch (err) {
      if (err?.name === 'AbortError' || err instanceof TypeError) {
        lastNetworkError = err
        continue
      }
      throw err
    } finally {
      if (timer) clearTimeout(timer)
    }
  }
  if (lastNetworkError?.name === 'AbortError') {
    throw new Error('Máy chủ không phản hồi. Kiểm tra mạng rồi thử lại.')
  }
  throw new Error('Không kết nối được máy chủ. Kiểm tra mạng rồi thử lại.')
}

// Đăng nhập vệ tinh: mã NV/username + mật khẩu đăng nhập app (hoặc mật
// khẩu phiếu lương). remember -> session trust nhớ máy 30 ngày.
export async function satelliteLogin(code, password) {
  const { data, origin } = await satelliteFetch('/api/web/login', {
    body: { employee_code: String(code || '').trim(), password, remember: true },
  })
  const session = {
    code: data.employee_code,
    name: data.name || data.employee_code,
    dept: data.dept || '',
    token: data.token,
    origin,
    expires_at: data.expires_at || null,
  }
  saveSatelliteSession(session)
  try { localStorage.setItem('gf_last_user', session.code) } catch { /* noop */ }
  return { session, profile: data }
}

// User đã đăng nhập app lúc còn mạng nội bộ -> thiết bị có trust token.
// Nội bộ mất: đổi trust lấy session vệ tinh, vào thẳng Chấm công +
// Phiếu lương, KHÔNG hỏi lại mã NV/mật khẩu (anh chốt 31/12). Form mật
// khẩu chỉ còn cho máy chưa từng đăng nhập app/trust hết hiệu lực.
export async function satelliteTrustLogin() {
  const trust = getSatelliteTrust()
  if (!trust) return null
  const { data, origin } = await satelliteFetch('/api/web/trust-login', {
    body: { employee_code: trust.code, trust_token: trust.token },
  })
  const session = {
    code: data.employee_code,
    name: data.name || data.employee_code,
    dept: data.dept || '',
    token: data.token,
    origin,
    expires_at: data.expires_at || null,
  }
  saveSatelliteSession(session)
  return { session, profile: data }
}

// Lúc còn mạng nội bộ + đã đăng nhập app: cấp trust rồi đổi sẵn session
// vệ tinh nhớ máy 30 ngày, để cúp điện/mất mạng là vào thẳng. Chạy nền.
let sessionEnsureInFlight = null
export function ensureSatelliteSession() {
  if (sessionEnsureInFlight) return sessionEnsureInFlight
  sessionEnsureInFlight = (async () => {
    try {
      const trust = await ensureSatelliteTrust()
      if (!trust) return null
      const existing = getSatelliteSession()
      if (existing && existing.code === trust.code) return existing
      const r = await satelliteTrustLogin()
      return r?.session || null
    } catch {
      return null
    } finally {
      sessionEnsureInFlight = null
    }
  })()
  return sessionEnsureInFlight
}

async function satelliteSessionPost(path, extra = {}, timeoutMs = 20000) {
  const session = getSatelliteSession()
  if (!session) {
    const err = new Error('Chưa đăng nhập.')
    err.status = 401
    throw err
  }
  try {
    const { data } = await satelliteFetch(path, {
      body: extra, token: session.token, timeoutMs,
    })
    return data
  } catch (err) {
    if (err?.status === 401 && !err.needSalaryPassword) clearSatelliteSession()
    throw err
  }
}

export function satelliteMe() {
  return satelliteSessionPost('/api/web/me')
}

export async function satelliteLogout() {
  try { await satelliteSessionPost('/api/web/logout') } catch { /* noop */ }
  clearSatelliteSession()
}

// Chấm Face+GPS qua vệ tinh: ảnh mặt + toạ độ tại nơi quét; vệ tinh
// nhận diện khớp mã đang đăng nhập rồi tự IN/OUT theo phiên mở.
export function satelliteWebCheck({ images, challenge, capture_ms, latitude, longitude, accuracy, deviceTime }) {
  return satelliteSessionPost('/api/web/check', {
    images, challenge, capture_ms,
    lat: latitude,
    lng: longitude,
    accuracy: accuracy ?? null,
    device_platform: getGpsPlatform().kind || 'app-satellite',
    // Giờ thiết bị ngay lúc bấm chấm; vệ tinh chuẩn Asia/Ho_Chi_Minh,
    // lưu kèm giờ máy chủ, lệch >2 phút thì đánh dấu kiểm tra.
    device_time: deviceTime || new Date().toISOString(),
  }, 40000)
}

// Phiếu lương chính chủ theo session đăng nhập (mã lấy từ session ở
// vệ tinh, client không gửi mã người khác được).
export function satelliteWebSalaryMonths() {
  return satelliteSessionPost('/api/web/salary')
}

export async function satelliteWebSalaryMonth(month, salaryPassword = '', proof = null) {
  if (!salaryPassword.trim() && !proof) {
    throw Object.assign(new Error('Cần xác thực để xem phiếu lương'), { needSalaryPassword: true })
  }
  return satelliteSessionPost('/api/web/salary', {
    month,
    ...proof,
    ...(salaryPassword ? { salary_password: salaryPassword } : {}),
  })
}

// ─── Chẩn đoán vệ tinh: CHỈ admin/kỹ thuật (Cài đặt) + log ─────────
// Nhân viên không thấy banner/thông báo vệ tinh; trạng thái kỹ thuật
// nằm ở Cài đặt → Vệ tinh GPS + Lương (admin) và console log này.
export function logSatelliteStatus(tag, extra = {}) {
  try {
    console.info('[gf-satellite]', tag, {
      trust: Boolean(getSatelliteTrust()),
      session: Boolean(getSatelliteSession()),
      origin: getSatelliteSession()?.origin || SATELLITE_ORIGIN,
      ...extra,
    })
  } catch { /* noop */ }
}

export async function probeSatelliteHealth(timeoutMs = 6000) {
  for (const origin of SATELLITE_ORIGINS) {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null
    try {
      const res = await fetch(`${origin}/health?t=${Date.now()}`, {
        cache: 'no-store', signal: ctrl?.signal,
      })
      const data = await res.json().catch(() => null)
      if (res.ok && data) return { ok: true, origin, health: data }
    } catch { /* thử origin còn lại */ } finally {
      if (timer) clearTimeout(timer)
    }
  }
  return { ok: false, origin: SATELLITE_ORIGIN, health: null }
}

export function getSatelliteDiagnostics() {
  const trust = getSatelliteTrust()
  const session = getSatelliteSession()
  return {
    origin: session?.origin || SATELLITE_ORIGIN,
    trustCode: trust?.code || '',
    trustIssuedAt: trust?.issued_at || '',
    sessionCode: session?.code || '',
    sessionExpiresAt: session?.expires_at || '',
  }
}

// ─── Nguyên source GoldenFarmICT, chỉ đổi API phía sau (1.0.320) ───
// Nội bộ mất: vẫn Layout/Dashboard/GpsAttendance/SalarySlip thật,
// adapter này trả dữ liệu vệ tinh cho đúng các endpoint app gọi.
// Chỉ chạy: Chấm công Face+GPS, Phiếu lương, Thông báo chấm công.
// Module nặng khác: hiển thị đầy đủ y app, chỉ không bấm được (CSS body class).
export const SATELLITE_ALLOWED_PATHS = ['/', '/cham-cong-gps', '/salary-slip']
export function isSatelliteHost() {
  try { return /^gps\./.test(window.location.hostname) } catch { return false }
}
export function setSatelliteActive(on) {
  try {
    if (on) { sessionStorage.setItem('gf_satellite_active', '1'); document.body.classList.add('gf-satellite-active') }
    else { sessionStorage.removeItem('gf_satellite_active'); document.body.classList.remove('gf-satellite-active') }
  } catch { /* noop */ }
}
export function isSatelliteActive() {
  try { return sessionStorage.getItem('gf_satellite_active') === '1' || isSatelliteHost() } catch { return false }
}
function ok(config, data) {
  return Promise.resolve({ data, status: 200, statusText: 'OK', headers: {}, config })
}
function fail(config, status, detail) {
  const err = new Error(detail)
  err.config = config
  err.response = { status, data: { detail, message: detail, error: detail } }
  return Promise.reject(err)
}
let meCache = null
async function me() {
  if (!meCache) meCache = await satelliteMe()
  return meCache
}
export async function satelliteApiAdapter(config) {
  const url = String(config.url || '')
  const method = String(config.method || 'get').toLowerCase()
  let body = config.data
  if (typeof body === 'string') { try { body = JSON.parse(body) } catch { body = {} } }
  body = body || {}
  try {
    if (url.includes('/dashboard/stats')) {
      return ok(config, { total_employees: 0, total_equipment: 0, pending_tickets: 0,
        bookings_today: [], trips_today: [], leaves_today: [], trips_count: 0, leaves_count: 0,
        tickets_by_status: [], pending_absences: { total_employees: 0, total_requests: 0, items: [] } })
    }
    if (url.includes('/employees/by-code/')) {
      const p = await me()
      return ok(config, { id: p.employee_code, employee_code: p.employee_code,
        full_name: p.name, department: p.dept })
    }
    if (url.includes('/auth/permissions')) return ok(config, { data: {} })
    if (url.includes('/auth/profile')) {
      const p = await me()
      return ok(config, { data: { employee_code: p.employee_code, full_name: p.name, department: p.dept } })
    }
    if (url.includes('/forum/posts')) {
      // Thông báo nội bộ THẬT đồng bộ snapshot từ local (forum_posts +
      // forum_replies), hiển thị đúng app. Không tự sinh thông báo
      // chấm công, không bình luận giả; vệ tinh chỉ xem (can_create
      // false, không tạo/sửa/xoá/bình luận khi nội bộ mất).
      const repliesMatch = url.match(/\/forum\/posts\/(\d+)\/replies/)
      if (repliesMatch && method === 'get') {
        const d = await satelliteSessionPost('/api/web/announcements/replies',
          { post_id: Number(repliesMatch[1]) })
        return ok(config, { data: d.replies || [] })
      }
      if (method !== 'get') {
        return fail(config, 403, 'Thông báo nội bộ chỉ xem được lúc này')
      }
      const d = await satelliteSessionPost('/api/web/announcements')
      return ok(config, { data: d.posts || [], can_create: false })
    }
    if (url.includes('/gps-attendance/state')) {
      const p = await me()
      return ok(config, {
        user: { employee_code: p.employee_code, full_name: p.name, department: p.dept },
        offices: [],
        attendance_status: p.open_session ? 'WORKING' : 'NEW_DAY',
        active_record: p.open_session
          ? { check_in: p.open_session.started_at, check_in_at: p.open_session.started_at,
              started_at: p.open_session.started_at, location_type: 'office' } : null,
        last_completed_today: null,
      })
    }
    if (url.includes('/gps-attendance/notifications')) {
      // Thông báo chấm công THẬT từ local (gps_notifications đồng bộ
      // snapshot). Đánh dấu đã đọc lưu trên máy, gộp với trạng thái
      // đã đọc đồng bộ từ local.
      const readKey = `gf_sat_notif_reads_${sessionStorage.getItem('user_code') || ''}`
      let localReads = []
      try { localReads = JSON.parse(localStorage.getItem(readKey) || '[]') } catch { localReads = [] }
      if (method !== 'get') {
        const readMatch = url.match(/\/notifications\/(\d+)\/read/)
        if (readMatch) {
          const id = Number(readMatch[1])
          if (!localReads.includes(id)) localReads = [...localReads, id]
        }
        try { localStorage.setItem(readKey, JSON.stringify(localReads)) } catch { /* noop */ }
        return ok(config, { ok: true, is_read: true })
      }
      const d = await satelliteSessionPost('/api/web/notifications')
      const items = (d.notifications || []).map((n) => ({
        ...n, is_read: !!n.is_read || localReads.includes(Number(n.id)),
      }))
      return ok(config, { items, unread_count: items.filter((n) => !n.is_read).length })
    }
    if (url.includes('/gps-attendance/history')) {
      // Lịch sử vệ tinh hiện NGAY sự kiện vừa chấm (kể cả chưa đồng bộ
      // về nội bộ): API trả từng event IN/OUT, adapter ghép thành phiên
      // đúng field UI Lịch sử đọc (check_in/check_out/duration_minutes).
      // Bản trước trả check_in_at nên UI hiện trống --:-- dù vừa chấm.
      const d = await satelliteSessionPost('/api/web/history')
      const events = [...(d.history || [])]
        .filter((h) => h && h.created_at)
        .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))
      const sessions = []
      let open = null
      for (const h of events) {
        const action = String(h.action || '').toUpperCase()
        if (action === 'IN') {
          if (open) sessions.push(open)
          open = {
            id: h.uuid, check_in: h.created_at, check_out: null,
            duration_minutes: null, location_type: 'office',
            office_name: 'Chấm công khuôn mặt + GPS', note: '',
            status: 'present', is_auto: false,
            check_in_coords: h.lat != null && h.lng != null
              ? { latitude: h.lat, longitude: h.lng, accuracy: h.accuracy ?? null } : null,
          }
        } else if (action === 'OUT') {
          if (open) {
            open.check_out = h.created_at
            const mins = Math.floor((new Date(h.created_at) - new Date(open.check_in)) / 60000)
            open.duration_minutes = Number.isFinite(mins) && mins >= 0 ? mins : null
            sessions.push(open)
            open = null
          } else {
            // OUT vệ tinh mà IN chấm ở nội bộ trước khi mất mạng:
            // vẫn hiện giờ ra ngay, không nuốt sự kiện.
            sessions.push({
              id: h.uuid, check_in: h.created_at, check_out: h.created_at,
              duration_minutes: 0, location_type: 'office',
              office_name: 'Chấm công khuôn mặt + GPS', note: '',
              status: 'present', is_auto: false,
              check_in_coords: h.lat != null && h.lng != null
                ? { latitude: h.lat, longitude: h.lng, accuracy: h.accuracy ?? null } : null,
            })
          }
        }
      }
      if (open) sessions.push(open)
      const month = String(config.params?.month || '')
      const items = sessions
        .filter((it) => !month || String(it.check_in).slice(0, 7) === month)
        .sort((a, b) => String(b.check_in).localeCompare(String(a.check_in)))
      const presentDays = new Set(items.map((it) => String(it.check_in).slice(0, 10)))
      const totalMinutes = items.reduce((sum, it) => sum + (it.duration_minutes || 0), 0)
      return ok(config, {
        items,
        stats: {
          present_count: presentDays.size, late_count: 0, half_day_count: 0,
          absent_count: 0, total_sessions: items.length,
          total_hours: Math.round((totalMinutes / 60) * 10) / 10,
        },
      })
    }
    if (url.includes('/face-attendance/state') || url.includes('/face-attendance/my-template')) {
      return ok(config, { has_template: true, template_status: 'approved', status: 'approved' })
    }
    if (url.includes('/face-attendance/check')) {
      meCache = null
      const d = await satelliteWebCheck({
        images: body.images, challenge: body.challenge, capture_ms: body.capture_ms, latitude: body.latitude, longitude: body.longitude,
        accuracy: body.accuracy, deviceTime: body.captured_at,
      })
      return ok(config, { ...d, action: String(d.action || '').toLowerCase(),
        gps_synced: true, in_radius: false, office_name: '', event_at: d.event_at || d.created_at })
    }
    if (url.includes('/salary/available-months')) {
      const d = await satelliteWebSalaryMonths()
      return ok(config, { data: d.months || [] })
    }
    if (url.includes('/salary/verify-and-view')) {
      try {
        const d = await satelliteWebSalaryMonth(body.month, body.password || '', body.images ? { images: body.images, challenge: body.challenge, capture_ms: body.capture_ms } : null)
        return ok(config, { status: 'success', data: d.data, pdf_enabled: false })
      } catch (e) {
        if (e.status !== 422 && (e.needSalaryPassword || e.status === 401)) return fail(config, 401, body.password || body.images ? 'Xác thực chưa thành công. Vui lòng thử lại.' : 'Nhập mật khẩu phiếu lương hoặc xác thực bằng khuôn mặt.')
        return fail(config, e.status || 404, e.message)
      }
    }
    if (url.includes('/salary/export-pdf')) return fail(config, 404, 'Chưa xuất PDF được')
    // Module nội bộ khác: rỗng, không gọi noibo đang mất.
    if (method === 'get') return ok(config, { data: [], items: [], total: 0 })
    return ok(config, { data: null, ok: true })
  } catch (e) {
    return fail(config, e.status || 502, e.message || 'Không kết nối được máy chủ')
  }
}
