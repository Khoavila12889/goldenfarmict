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
    if (Date.now() - last < 12 * 3600 * 1000) return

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

    await api.post('/devices/report', {
      device_id: identifier,
      platform: info.platform || (isNativeApp() ? 'android' : 'web'),
      manufacturer: info.manufacturer || '',
      model: info.model || '',
      name: info.name || '',
      os_version: info.osVersion || info.operatingSystem || '',
      app_version: APP_VERSION,
    })
    localStorage.setItem('gf_device_report_at', String(Date.now()))
  } catch { /* noop */ }
}
