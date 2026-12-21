// Báo thông tin điện thoại về server sau khi đăng nhập (phục vụ IT bảo trì):
// hãng, model, tên máy (nếu hệ điều hành cho phép), bản Android/iOS, bản app.
// Gửi tối đa 1 lần mỗi 12 giờ cho mỗi máy; mọi lỗi đều nuốt.
import api, { isNativeApp } from './api'
import { APP_VERSION } from '../version'

let done = false

export async function reportDevice() {
  if (done) return
  done = true
  try {
    const last = Number(localStorage.getItem('gf_device_report_at') || 0)
    const lastVersion = localStorage.getItem('gf_device_report_version') || ''
    const standalone = !!(window.matchMedia?.('(display-mode: standalone)')?.matches || window.navigator?.standalone)
    const signature = [APP_VERSION, isNativeApp() ? 'native' : 'web', standalone ? 'standalone' : 'browser'].join('|')
    // Báo lại ngay khi bản app/loại client/standalone đổi để bộ đếm thật đúng.
    if (Date.now() - last < 12 * 3600 * 1000 && lastVersion === signature) return

    let info = {}
    let identifier = ''
    try {
      const { Device } = await import('@capacitor/device')
      info = (await Device.getInfo()) || {}
      const id = await Device.getId()
      identifier = id?.identifier || ''
    } catch { /* web fallback bên dưới */ }

    if (!identifier) {
      identifier = localStorage.getItem('gf_device_id') || ''
      if (!identifier) {
        identifier = 'web-' + Math.random().toString(36).slice(2) + Date.now().toString(36)
        localStorage.setItem('gf_device_id', identifier)
      }
    }

    // Capacitor web trả platform='web' nhưng operatingSystem='ios'/'android'
    // — gửi đúng hệ điều hành, kèm source để server gộp trùng Safari/PWA.
    let apkVersionName = ''
    let apkVersionCode = null
    if (isNativeApp()) {
      try {
        const { App } = await import('@capacitor/app')
        const appInfo = await App.getInfo()
        apkVersionName = String(appInfo?.version || '')
        apkVersionCode = Number(appInfo?.build) || null
      } catch { /* APK cũ chưa có plugin: server giữ giá trị đã biết */ }
    }
    const osRaw = String(info.osVersion || '')
    const osVersion = (osRaw.match(/\d+(?:\.\d+)*/) || [osRaw])[0]
    await api.post('/devices/report', {
      device_id: identifier,
      platform: info.operatingSystem || info.platform || (isNativeApp() ? 'android' : 'web'),
      source: isNativeApp() ? 'native' : 'web',
      manufacturer: String(info.manufacturer || '').replace(/,?\s*Inc\.?$/i, ''),
      model: info.model || '',
      name: info.name || '',
      os_version: osVersion,
      app_version: APP_VERSION,
      standalone,
      apk_version_name: apkVersionName,
      apk_version_code: apkVersionCode,
    })
    localStorage.setItem('gf_device_report_at', String(Date.now()))
    localStorage.setItem('gf_device_report_version', signature)
  } catch { /* noop */ }
}
