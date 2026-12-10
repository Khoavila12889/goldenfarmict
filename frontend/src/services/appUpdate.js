// Tự cập nhật app:
// - OTA bundle web: plugin Capgo tự kiểm tra/tải ở nền (cấu hình trong
//   capacitor.config.json, updateUrl trỏ về server công ty), áp dụng lần mở sau.
//   File này chỉ gọi notifyAppReady() để xác nhận bundle mới chạy tốt.
// - APK native: nếu server có bản APK mới hơn (thay đổi native), trả thông tin
//   để Layout hiện banner mời cập nhật. Kiểm tra tối đa 1 lần/6 giờ.
import api from './api'

export async function notifyAppReady() {
  try {
    const { CapacitorUpdater } = await import('@capgo/capacitor-updater')
    await CapacitorUpdater.notifyAppReady()
  } catch { /* web hoặc plugin chưa có — bỏ qua */ }
}

export async function checkNativeUpdate() {
  try {
    if (!window.Capacitor?.isNativePlatform?.()) return null
    const last = Number(localStorage.getItem('gf_apk_check_at') || 0)
    if (Date.now() - last < 6 * 3600 * 1000) return null
    localStorage.setItem('gf_apk_check_at', String(Date.now()))

    const { Device } = await import('@capacitor/device')
    const info = await Device.getInfo()
    const current = parseInt(info.appBuild || '0', 10) || 0

    const r = await api.get('/app/version')
    const latest = r.data || {}
    if (latest.apk_version_code && latest.apk_version_code > current) {
      return {
        versionName: latest.apk_version_name || '',
        url: latest.apk_url || 'https://noibo.canhdongvang.vn/api/app/apk',
      }
    }
  } catch { /* noop */ }
  return null
}
