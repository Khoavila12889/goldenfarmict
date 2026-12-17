export const SYSTEM_DATE_FORMAT = 'DD/MM/YYYY'

export function formatDate(s) {
  if (!s) return ''
  const str = String(s).trim()
  // Chuỗi ISO có 'T' (vd Google Drive trả "2026-12-10T07:51:56.000Z"):
  // parse bằng Date để đổi về giờ địa phương của máy. Cách tách chuỗi cũ
  // chỉ đúng với dạng SQL "YYYY-MM-DD HH:MM:SS" và làm nát chuỗi ISO.
  if (str.includes('T')) {
    const d = new Date(str)
    if (!isNaN(d.getTime())) {
      const dd = String(d.getDate()).padStart(2, '0')
      const mm = String(d.getMonth() + 1).padStart(2, '0')
      const hh = String(d.getHours()).padStart(2, '0')
      const mi = String(d.getMinutes()).padStart(2, '0')
      return `${dd}/${mm}/${d.getFullYear()} ${hh}:${mi}`
    }
    return str
  }
  const parts = str.split(/[- :]/)
  if (parts.length < 3) return s
  const d = parts[2], m = parts[1], y = parts[0]
  const time = parts[3] ? ` ${parts[3]}:${parts[4]}` : ''
  return `${d}/${m}/${y}${time}`
}

export function formatDateTime(s) {
  return formatDate(s)
}

export function formatDateDDMM(s) {
  if (!s) return ''
  try {
    const d = new Date(s)
    if (isNaN(d.getTime())) return s
    return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`
  } catch { return s }
}

export function toISODate(s) {
  const parts = s.split('/')
  if (parts.length === 3 && parts[0].length <= 2 && parts[1].length <= 2 && parts[2].length === 4) {
    return `${parts[2]}-${parts[1].padStart(2, '0')}-${parts[0].padStart(2, '0')}`
  }
  return s
}

export function parseDateInput(val) {
  if (!val) return null
  const parts = val.split('/')
  if (parts.length === 3 && parts[0].length >= 1 && parts[1].length >= 1 && parts[2].length === 4) {
    return `${parts[2]}-${parts[1].padStart(2, '0')}-${parts[0].padStart(2, '0')}`
  }
  return null
}

export function todayISO() {
  return new Date().toISOString().slice(0, 10)
}

// Chuẩn hiển thị toàn app: dd/mm/yyyy, có giờ thì dd/mm/yyyy HH:mm.
// Đổi mọi ngày ISO (yyyy-mm-dd[ T]HH:mm) lẫn trong chuỗi hiển thị.
export function formatVnDatesInText(text) {
  if (text == null) return text
  return String(text)
    .replace(/\b(20\d{2})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?\b/g,
      (m, y, mo, d, h, mi) => `${d}/${mo}/${y} ${h}:${mi}`)
    .replace(/\b(20\d{2})-(\d{2})-(\d{2})\b/g,
      (m, y, mo, d) => `${d}/${mo}/${y}`)
}
