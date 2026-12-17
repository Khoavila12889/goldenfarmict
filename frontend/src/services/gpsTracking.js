/**
 * Dịch vụ định vị GPS, Geofencing tự động (Enter/Exit) và gửi tọa độ định kỳ 15 phút
 * cho GoldenFarm ICT (chuyển thể từ chamconggps sang Capacitor 8 + Web/PWA).
 *
 * - Tự động dùng plugin native Capacitor Geolocation nếu có trong APK;
 *   fallback mượt sang navigator.geolocation trên Web/PWA/OTA bundle.
 * - Lưu trạng thái bật/tắt vào localStorage để tự khôi phục khi mở lại app.
 */
import {
  getGpsAttendanceState,
  gpsCheckIn,
  gpsCheckOut,
  sendGpsPing,
} from './api'
import { isGpsPlatformAllowed } from './platform'

const KEY_INTERVAL_ENABLED = 'gf_gps_interval_enabled'
const KEY_GEOFENCE_ENABLED = 'gf_gps_geofence_enabled'
const KEY_LAST_PING_AT = 'gf_gps_last_ping_at'

const PING_INTERVAL_MS = 15 * 60 * 1000 // 15 phút giống chamconggps
const EXIT_HYSTERESIS_M = 25 // tránh nhảy GPS ở rìa vòng bán kính

function storageGet(key) {
  try { return localStorage.getItem(key) } catch { return null }
}
function storageSet(key, value) {
  try { localStorage.setItem(key, value) } catch { /* noop */ }
}
function sessionToken() {
  try { return sessionStorage.getItem('token') } catch { return null }
}
function normalizePosition(pos) {
  const latitude = Number(pos?.coords?.latitude ?? pos?.latitude)
  const longitude = Number(pos?.coords?.longitude ?? pos?.longitude)
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null
  const accuracy = Number(pos?.coords?.accuracy ?? pos?.accuracy)
  const speed = Number(pos?.coords?.speed ?? pos?.speed)
  return {
    latitude,
    longitude,
    accuracy: Number.isFinite(accuracy) ? accuracy : null,
    speed: Number.isFinite(speed) ? speed : null,
    timestamp: pos?.timestamp || Date.now(),
  }
}

let intervalTimerId = null
let geofenceWatchCleanup = null
let geofenceBusy = false
let lastInsideOfficeId = null

export function calculateDistance(lat1, lon1, lat2, lon2) {
  const R = 6371000
  const p1 = (lat1 * Math.PI) / 180
  const p2 = (lat2 * Math.PI) / 180
  const dp = ((lat2 - lat1) * Math.PI) / 180
  const dl = ((lon2 - lon1) * Math.PI) / 180
  const a =
    Math.sin(dp / 2) * Math.sin(dp / 2) +
    Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) * Math.sin(dl / 2)
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)))
  return R * c
}

function getCapGeolocation() {
  try {
    const cap = window?.Capacitor
    if (cap?.isNativePlatform?.() && cap?.Plugins?.Geolocation) {
      return cap.Plugins.Geolocation
    }
  } catch (_) {}
  return null
}

function showLocalNotice(title, body) {
  try {
    const cap = window?.Capacitor
    if (cap?.isNativePlatform?.() && cap?.Plugins?.LocalNotifications) {
      Promise.resolve(cap.Plugins.LocalNotifications.schedule({
        notifications: [
          {
            id: Math.floor(Date.now() % 1000000),
            title,
            body,
            schedule: { at: new Date(Date.now() + 200) },
          },
        ],
      })).catch(() => {})
      return
    }
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      new Notification(title, { body })
    }
  } catch (_) {}
}

export async function getCurrentPosition(options = {}) {
  const capGeo = getCapGeolocation()
  if (capGeo) {
    try {
      await Promise.resolve(capGeo.requestPermissions()).catch(() => {})
      const pos = await capGeo.getCurrentPosition({
        enableHighAccuracy: true,
        timeout: options.timeout || 15000,
        maximumAge: options.maximumAge || 30000,
      })
      const normalized = normalizePosition(pos)
      if (!normalized) throw new Error('Tọa độ GPS không hợp lệ')
      return normalized
    } catch (err) {
      // fallback sang navigator.geolocation nếu plugin báo lỗi
      console.warn('[GPS] Capacitor Geolocation fallback:', err)
    }
  }

  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    throw new Error('Thiết bị/trình duyệt không hỗ trợ định vị GPS.')
  }

  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const normalized = normalizePosition(pos)
        if (!normalized) {
          reject(new Error('Tọa độ GPS không hợp lệ'))
          return
        }
        resolve(normalized)
      },
      (err) => {
        if (err.code === 1) {
          reject(new Error('Ứng dụng chưa được cấp quyền vị trí (GPS). Vui lòng cho phép trong cài đặt.'))
        } else if (err.code === 2) {
          reject(new Error('Không thể xác định vị trí GPS. Vui lòng bật Dịch vụ Vị trí.'))
        } else if (err.code === 3) {
          reject(new Error('Hết thời gian chờ tín hiệu GPS. Vui lòng thử lại ở nơi thoáng hơn.'))
        } else {
          reject(new Error(err.message || 'Lỗi lấy vị trí GPS'))
        }
      },
      {
        enableHighAccuracy: true,
        timeout: options.timeout || 15000,
        maximumAge: options.maximumAge || 30000,
      }
    )
  })
}

export function watchPosition(onPosition, onError) {
  const capGeo = getCapGeolocation()
  if (capGeo) {
    let watchId = null
    let cancelled = false
    try {
      // GỐC LỖI GF-S959CV (2026-12-16): gọi thẳng window.Capacitor.Plugins
      // .Geolocation.watchPosition là plugin method kiểu CALLBACK — bridge
      // native trả callback-id (string) ngay lập tức, KHÔNG phải Promise
      // như wrapper @capacitor/geolocation. Gọi .then() trên string ném
      // TypeError đồng bộ trong useEffect và làm sập module GPS.
      const result = capGeo.watchPosition(
        { enableHighAccuracy: true, timeout: 15000, maximumAge: 15000 },
        (pos, err) => {
          if (cancelled) return
          if (err) {
            onError?.(err.message || 'Lỗi theo dõi vị trí')
            return
          }
          const normalized = normalizePosition(pos)
          if (normalized) onPosition(normalized)
        }
      )
      if (result && typeof result.then === 'function') {
        result
          .then((id) => { watchId = id })
          .catch((e) => onError?.(e?.message || 'Không thể theo dõi vị trí'))
      } else if (result != null) {
        watchId = result
      }
    } catch (e) {
      onError?.(e?.message || 'Không thể theo dõi vị trí')
    }

    return () => {
      cancelled = true
      if (watchId != null) {
        try {
          Promise.resolve(capGeo.clearWatch({ id: watchId })).catch(() => {})
        } catch { /* noop */ }
      }
    }
  }

  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    onError?.('Thiết bị không hỗ trợ GPS')
    return () => {}
  }

  const id = navigator.geolocation.watchPosition(
    (pos) => {
      const normalized = normalizePosition(pos)
      if (normalized) onPosition(normalized)
    },
    (err) => {
      onError?.(err.message || 'Không thể theo dõi vị trí GPS')
    },
    { enableHighAccuracy: true, timeout: 20000, maximumAge: 15000 }
  )

  return () => {
    try {
      navigator.geolocation.clearWatch(id)
    } catch (_) {}
  }
}

// ---------------------------------------------------------------------------
// 1. Theo dõi vị trí định kỳ 15 phút (backgroundIntervalTask)
// ---------------------------------------------------------------------------

export function isIntervalPingEnabled() {
  return storageGet(KEY_INTERVAL_ENABLED) === '1'
}

export function getLastPingAt() {
  return storageGet(KEY_LAST_PING_AT) || null
}

export async function triggerOnePing(source = 'interval') {
  if (!isGpsPlatformAllowed() || !sessionToken()) return null
  const pos = await getCurrentPosition({ timeout: 15000, maximumAge: 30000 })
  const res = await sendGpsPing({
    latitude: pos.latitude,
    longitude: pos.longitude,
    accuracy: pos.accuracy,
    speed: pos.speed,
    source,
    timestamp: new Date().toISOString(),
  })
  const nowIso = res?.data?.recorded_at || new Date().toISOString()
  storageSet(KEY_LAST_PING_AT, nowIso)
  return { ...pos, recorded_at: nowIso }
}

export async function startIntervalPing() {
  if (!isGpsPlatformAllowed()) throw new Error('Chấm công GPS chỉ dùng trên APK GoldenFarm Android hoặc PWA iOS đã cài.')
  // Kiểm tra quyền GPS trước khi bật
  await triggerOnePing('interval_start')
  storageSet(KEY_INTERVAL_ENABLED, '1')
  if (intervalTimerId) clearInterval(intervalTimerId)
  intervalTimerId = setInterval(() => {
    triggerOnePing('interval').catch((e) => {
      console.warn('[GPS Ping] Failed:', e?.message || e)
    })
  }, PING_INTERVAL_MS)
  return true
}

export function stopIntervalPing() {
  storageSet(KEY_INTERVAL_ENABLED, '0')
  if (intervalTimerId) {
    clearInterval(intervalTimerId)
    intervalTimerId = null
  }
}

// ---------------------------------------------------------------------------
// 2. Tự động Check-in / Check-out bằng Geofencing (backgroundLocationTask)
// ---------------------------------------------------------------------------

export function isGeofenceEnabled() {
  return storageGet(KEY_GEOFENCE_ENABLED) === '1'
}

async function evaluateGeofence(pos, onStateChange) {
  if (geofenceBusy || !sessionToken()) return
  geofenceBusy = true
  try {
    const res = await getGpsAttendanceState()
    const data = res?.data
    if (!data) return
    const offices = data.offices || []
    const active = data.active_record

    // Tìm văn phòng gần nhất đang nằm trong bán kính
    let matchedOffice = null
    let bestDist = Infinity
    for (const o of offices) {
      const d = calculateDistance(pos.latitude, pos.longitude, o.latitude, o.longitude)
      const radius = o.radius || 200
      if (d <= radius && d < bestDist) {
        bestDist = d
        matchedOffice = o
      }
    }

    // ENTER: chưa có phiên đang mở & đi vào vùng văn phòng
    if (!active && matchedOffice && lastInsideOfficeId !== matchedOffice.id) {
      lastInsideOfficeId = matchedOffice.id
      await gpsCheckIn({
        check_in_as: 'office',
        office_id: matchedOffice.id,
        latitude: pos.latitude,
        longitude: pos.longitude,
        accuracy: pos.accuracy,
        is_auto: true,
      })
      showLocalNotice('Tự động Check-in', `Bạn đã được tự động check-in tại ${matchedOffice.name}.`)
      onStateChange?.()
      return
    }

    // EXIT: đang có phiên tại văn phòng & đã rời khỏi bán kính (+ hysteresis)
    if (active && active.location_type === 'office' && active.office_id) {
      const activeOffice = offices.find((o) => o.id === active.office_id)
      if (activeOffice) {
        const dist = calculateDistance(
          pos.latitude,
          pos.longitude,
          activeOffice.latitude,
          activeOffice.longitude
        )
        const exitThreshold = (activeOffice.radius || 200) + EXIT_HYSTERESIS_M
        if (dist > exitThreshold) {
          lastInsideOfficeId = null
          await gpsCheckOut({
            record_id: active.id,
            latitude: pos.latitude,
            longitude: pos.longitude,
            accuracy: pos.accuracy,
            is_auto: true,
          })
          showLocalNotice(
            'Tự động Check-out',
            `Bạn đã rời khỏi ${activeOffice.name} (${Math.round(dist)}m) và được tự động check-out.`
          )
          onStateChange?.()
        }
      }
    }
  } catch (err) {
    console.warn('[Geofence] evaluate failed:', err?.message || err)
  } finally {
    geofenceBusy = false
  }
}

export async function startGeofenceMonitor(onStateChange) {
  if (!isGpsPlatformAllowed()) throw new Error('Chấm công GPS chỉ dùng trên APK GoldenFarm Android hoặc PWA iOS đã cài.')
  // Đảm bảo có quyền vị trí trước
  await getCurrentPosition({ timeout: 15000 })
  storageSet(KEY_GEOFENCE_ENABLED, '1')
  if (geofenceWatchCleanup) geofenceWatchCleanup()
  geofenceWatchCleanup = watchPosition(
    (pos) => {
      evaluateGeofence(pos, onStateChange)
    },
    (err) => console.warn('[Geofence] watch error:', err)
  )
  return true
}

export function stopGeofenceMonitor() {
  storageSet(KEY_GEOFENCE_ENABLED, '0')
  lastInsideOfficeId = null
  if (geofenceWatchCleanup) {
    geofenceWatchCleanup()
    geofenceWatchCleanup = null
  }
}

export function initGpsBackgroundServices() {
  try {
    if (!isGpsPlatformAllowed() || !sessionToken()) return
    if (isIntervalPingEnabled() && !intervalTimerId) {
      intervalTimerId = setInterval(() => {
        triggerOnePing('interval').catch(() => {})
      }, PING_INTERVAL_MS)
    }
    if (isGeofenceEnabled() && !geofenceWatchCleanup) {
      geofenceWatchCleanup = watchPosition(
        (pos) => evaluateGeofence(pos),
        () => {}
      )
    }
  } catch (err) {
    // GPS nền lỗi không được chặn app chính mở Dashboard.
    console.warn('[GPS] Không khởi động được dịch vụ nền:', err?.message || err)
  }
}

export function stopAllGpsBackgroundServices() {
  if (intervalTimerId) {
    clearInterval(intervalTimerId)
    intervalTimerId = null
  }
  if (geofenceWatchCleanup) {
    geofenceWatchCleanup()
    geofenceWatchCleanup = null
  }
}
