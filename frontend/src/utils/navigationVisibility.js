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
  '/salary-slip': 'salary',
  '/salary-slip-admin': 'salary-admin',
  '/tools/drawio': 'drawio',
  '/formulas/print': 'factory-printing',
  '/formulas/manage': 'formula-management',
  '/admin/settings': 'settings',
  '/help': 'help',
}

const ALWAYS_VISIBLE = new Set(['/', '/help', '/chat', '/bot-demo', '/profile'])
const EXPLICIT_GRANT_ONLY = new Set(['/tools/drawio', '/formulas/print', '/formulas/manage'])
const GPS_ROLES = ['user', 'head', 'deputy', 'manager', 'admin']

// Navigation presentation only. Route and API authorization remain independent.
export function canShowNavigation(path, { role, department, permissions, gpsAllowed, fallbackRoles }) {
  if (ALWAYS_VISIBLE.has(path)) return true
  if (path === '/cham-cong-gps') {
    if (!gpsAllowed) return false
    if (role === 'admin') return true
    if (permissions?.['gps-attendance'] !== undefined) return !!permissions['gps-attendance']?.can_view
    return GPS_ROLES.includes(role)
  }
  if (role === 'admin') return true
  if (path === '/ai-business-studio' || path === '/permissions') return false
  if (path === '/ncud' || path === '/ncud/bao-cao') return department === 'Nghiên cứu ứng dụng'
  if (EXPLICIT_GRANT_ONLY.has(path)) return !!permissions?.[MODULE_MAP[path]]?.can_view
  if (path === '/admin/settings') {
    return !!(permissions?.attendance?.can_edit || permissions?.['permission-diagram']?.can_view)
  }

  const moduleKey = MODULE_MAP[path]
  if (!moduleKey) return false
  if (permissions && typeof permissions === 'object') {
    if (permissions[moduleKey] !== undefined) return !!permissions[moduleKey]?.can_view
    if (path === '/employees') {
      const reset = permissions['password-reset']
      return !!(reset?.can_view || reset?.can_edit || permissions['employees.import']?.can_edit || permissions['employees.delete']?.can_edit)
    }
    return false
  }
  return fallbackRoles?.includes(role) ?? false
}
