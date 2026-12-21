// Tự cập nhật app:
// - OTA bundle web: plugin Capgo tự kiểm tra/tải ở nền (cấu hình trong
//   capacitor.config.json, updateUrl trỏ về server công ty), áp dụng lần mở sau.
//   File này chỉ gọi notifyAppReady() để xác nhận bundle mới chạy tốt.
// - APK native: nếu server có bản APK mới hơn (thay đổi native), trả thông tin
//   để Layout hiện banner mời cập nhật ngay khi mở app/quay lại app.
import api from './api'

export async function notifyAppReady() {
  try {
    const { CapacitorUpdater } = await import('@capgo/capacitor-updater')
    await CapacitorUpdater.notifyAppReady()
  } catch { /* web hoặc plugin chưa có — bỏ qua */ }
}

const APK_SNOOZE_KEY = 'gf_apk_update_snooze'

export function snoozeNativeUpdate(versionCode) {
  try {
    localStorage.setItem(APK_SNOOZE_KEY, JSON.stringify({ code: Number(versionCode) || 0, at: Date.now() }))
  } catch { /* noop */ }
}

export async function checkNativeUpdate() {
  try {
    if (!window.Capacitor?.isNativePlatform?.()) return null

    // Version APK native nằm ở @capacitor/app (version/build), KHÔNG phải
    // @capacitor/device (getInfo không có appVersion/appBuild -> luôn 0).
    let currentVersionName = ''
    let currentVersionCode = 0
    try {
      const { App } = await import('@capacitor/app')
      const info = await App.getInfo()
      currentVersionName = String(info?.version || '')
      currentVersionCode = parseInt(info?.build || '0', 10) || 0
    } catch { /* APK rất cũ chưa có plugin App: coi như cần cập nhật */ }

    // Không khóa kiểm tra 6 giờ: bản APK mới phát hành là lần mở app kế
    // tiếp phải thấy banner. Chỉ tôn trọng "Để sau" cho đúng versionCode đó.
    const r = await api.get('/app/version')
    const latest = r.data || {}
    const latestCode = Number(latest.apk_version_code) || 0
    if (latestCode && latestCode > currentVersionCode) {
      try {
        const snooze = JSON.parse(localStorage.getItem(APK_SNOOZE_KEY) || 'null')
        if (snooze?.code === latestCode && Date.now() - Number(snooze.at || 0) < 24 * 3600 * 1000) return null
      } catch { /* noop */ }
      return {
        versionName: latest.apk_version_name || '',
        versionCode: latestCode,
        currentVersionName,
        currentVersionCode,
        url: latest.apk_url || 'https://noibo.canhdongvang.vn/api/app/apk',
        sha256: latest.apk_sha256 || '',
        size: Number(latest.apk_size) || 0,
      }
    }
  } catch { /* noop */ }
  return null
}

// Cập nhật APK ngay trong app (APK >= 1.0.229 có plugin GfApkUpdater):
// tải trong app có tiến trình, native kiểm SHA-256 + package + versionCode
// + chữ ký rồi mở trình cài đặt cài đè — không qua Brave/Chrome.
// APK cũ chưa có plugin: rơi về mở trình duyệt như trước (một lần cuối).
export function hasInAppApkUpdater() {
  return Boolean(window.Capacitor?.Plugins?.GfApkUpdater)
}

export async function installNativeUpdate(info, onProgress) {
  const plugin = window.Capacitor?.Plugins?.GfApkUpdater
  if (!plugin) {
    window.open(info.url, '_system')
    return { status: 'browser' }
  }
  let handle = null
  try {
    if (onProgress && plugin.addListener) {
      handle = await plugin.addListener('apkUpdateProgress', onProgress)
    }
    return await plugin.downloadAndInstall({
      url: info.url,
      sha256: info.sha256 || '',
      versionCode: info.versionCode,
      versionName: info.versionName || '',
    })
  } finally {
    try { await handle?.remove?.() } catch { /* noop */ }
  }
}

export async function installDownloadedApk() {
  const plugin = window.Capacitor?.Plugins?.GfApkUpdater
  if (!plugin) return { status: 'browser' }
  return plugin.installDownloaded()
}

export async function openInstallPermissionSettings() {
  const plugin = window.Capacitor?.Plugins?.GfApkUpdater
  if (!plugin) return false
  await plugin.openInstallSettings()
  return true
}
