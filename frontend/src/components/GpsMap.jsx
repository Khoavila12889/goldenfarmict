import React, { useEffect, useRef, useState } from 'react'
import { Crosshair, MapPin } from 'lucide-react'

const LEAFLET_CSS = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css'
const LEAFLET_JS = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js'

// Bản đồ chỉ là phần hiển thị phụ của Chấm công GPS: Leaflet tải từ CDN,
// khởi tạo trong WebView APK hoặc cập nhật layer đều có thể lỗi bất đồng bộ.
// Mọi lỗi ở đây phải rơi về khung tọa độ dự phòng, TUYỆT ĐỐI không được
// ném lên error boundary làm sập toàn app (sự cố OTA 1.0.131, 2026-12-16).

let leafletPromise = null
function loadLeaflet() {
  if (typeof window === 'undefined') return Promise.reject(new Error('no window'))
  if (window.L) return Promise.resolve(window.L)
  if (leafletPromise) return leafletPromise

  leafletPromise = new Promise((resolve, reject) => {
    let settled = false
    const fail = (err) => {
      if (settled) return
      settled = true
      leafletPromise = null
      reject(err)
    }
    const timer = window.setTimeout(
      () => fail(new Error('Bản đồ tải quá lâu')),
      8000
    )
    try {
      if (!document.querySelector(`link[href="${LEAFLET_CSS}"]`)) {
        const link = document.createElement('link')
        link.rel = 'stylesheet'
        link.href = LEAFLET_CSS
        document.head.appendChild(link)
      }
      const script = document.createElement('script')
      script.src = LEAFLET_JS
      script.async = true
      script.onload = () => {
        if (settled) return
        settled = true
        window.clearTimeout(timer)
        if (window.L) resolve(window.L)
        else {
          leafletPromise = null
          reject(new Error('Leaflet failed'))
        }
      }
      script.onerror = () => {
        window.clearTimeout(timer)
        fail(new Error('Không tải được bản đồ Leaflet'))
      }
      document.head.appendChild(script)
    } catch (err) {
      window.clearTimeout(timer)
      fail(err)
    }
  })
  return leafletPromise
}

function validCoord(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function validLatLng(point) {
  if (!point || typeof point !== 'object') return null
  const lat = validCoord(point.latitude)
  const lng = validCoord(point.longitude)
  if (lat === null || lng === null) return null
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null
  return [lat, lng]
}

export default function GpsMap({
  userLocation,
  offices = [],
  selectedOffice = null,
  onOfficeSelect,
  isInOfficeArea = false,
}) {
  const containerRef = useRef(null)
  const mapRef = useRef(null)
  const layersRef = useRef({ userMarker: null, userHalo: null, officeLayers: [] })
  const [mapFailed, setMapFailed] = useState(false)
  const [mapReady, setMapReady] = useState(0)

  const safeOffices = Array.isArray(offices) ? offices.filter((o) => validLatLng(o)) : []
  const userLatLng = validLatLng(userLocation)
  const selectedLatLng = validLatLng(selectedOffice)

  // Khởi tạo bản đồ Leaflet 1 lần
  useEffect(() => {
    let alive = true
    loadLeaflet()
      .then((L) => {
        if (!alive || !containerRef.current || mapRef.current) return
        try {
          const center = selectedLatLng || userLatLng || [10.7769, 106.7009]
          // Container còn dấu vết Leaflet của lần mount trước (reload OTA,
          // chuyển tab nhanh) sẽ làm L.map ném "already initialized".
          if (containerRef.current._leaflet_id) {
            delete containerRef.current._leaflet_id
            containerRef.current.innerHTML = ''
          }
          const map = L.map(containerRef.current, {
            center,
            zoom: 16,
            zoomControl: true,
          })
          L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
            maxZoom: 19,
            attribution: '&copy; OpenStreetMap',
          }).addTo(map)
          mapRef.current = map
          if (alive) setMapReady((v) => v + 1)
          window.setTimeout(() => {
            try { map.invalidateSize() } catch { /* khung dự phòng vẫn dùng được */ }
          }, 120)
        } catch (err) {
          console.warn('[GPS Map] Không khởi tạo được Leaflet:', err?.message || err)
          if (alive) setMapFailed(true)
        }
      })
      .catch(() => {
        if (alive) setMapFailed(true)
      })

    return () => {
      alive = false
      try {
        if (mapRef.current) mapRef.current.remove()
      } catch { /* dọn dẹp lỗi không được chặn unmount */ }
      mapRef.current = null
      layersRef.current = { userMarker: null, userHalo: null, officeLayers: [] }
    }
    // Chỉ khởi tạo 1 lần; tâm ban đầu lấy từ props lúc mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Cập nhật các văn phòng & vòng geofence
  useEffect(() => {
    const L = typeof window !== 'undefined' ? window.L : null
    const map = mapRef.current
    if (!L || !map || mapFailed) return
    try {
      layersRef.current.officeLayers.forEach((l) => {
        try { map.removeLayer(l) } catch { /* layer đã bị gỡ */ }
      })
      layersRef.current.officeLayers = []

      safeOffices.forEach((office) => {
        const latLng = validLatLng(office)
        if (!latLng) return
        const isSelected = selectedOffice?.id === office.id
        const color = isSelected ? (isInOfficeArea ? '#16a34a' : '#0ea5e9') : '#64748b'
        const radius = validCoord(office.radius) || 200

        const circle = L.circle(latLng, {
          radius,
          color,
          fillColor: color,
          fillOpacity: isSelected ? 0.18 : 0.08,
          weight: isSelected ? 2.5 : 1.5,
        }).addTo(map)

        const marker = L.circleMarker(latLng, {
          radius: isSelected ? 9 : 7,
          color: '#ffffff',
          weight: 2,
          fillColor: color,
          fillOpacity: 1,
        })
          .bindPopup(
            `<b>${String(office.name || 'Văn phòng')}</b><br/>Bán kính: ${radius}m${
              office.address ? `<br/>${String(office.address)}` : ''
            }`
          )
          .on('click', () => {
            try { onOfficeSelect?.(office) } catch { /* chọn văn phòng lỗi không sập map */ }
          })
          .addTo(map)

        layersRef.current.officeLayers.push(circle, marker)
      })

      if (selectedLatLng) {
        map.setView(selectedLatLng, Math.max(map.getZoom() || 16, 16), { animate: true })
      }
    } catch (err) {
      console.warn('[GPS Map] Lỗi cập nhật văn phòng:', err?.message || err)
      setMapFailed(true)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offices, selectedOffice, isInOfficeArea, onOfficeSelect, mapReady, mapFailed])

  // Cập nhật chấm vị trí hiện tại của nhân viên
  useEffect(() => {
    const L = typeof window !== 'undefined' ? window.L : null
    const map = mapRef.current
    if (!L || !map || mapFailed || !userLatLng) return
    try {
      const accuracy = validCoord(userLocation?.accuracy)
      if (layersRef.current.userMarker) {
        layersRef.current.userMarker.setLatLng(userLatLng)
        layersRef.current.userHalo?.setLatLng(userLatLng)
        if (accuracy) {
          layersRef.current.userHalo?.setRadius(Math.min(accuracy, 150))
        }
      } else {
        layersRef.current.userHalo = L.circle(userLatLng, {
          radius: Math.min(accuracy || 25, 150),
          color: '#2563eb',
          fillColor: '#3b82f6',
          fillOpacity: 0.16,
          weight: 1,
        }).addTo(map)

        layersRef.current.userMarker = L.circleMarker(userLatLng, {
          radius: 7,
          color: '#ffffff',
          weight: 2.5,
          fillColor: '#2563eb',
          fillOpacity: 1,
        })
          .bindPopup('Vị trí hiện tại của bạn')
          .addTo(map)

        if (!selectedLatLng) {
          map.setView(userLatLng, 16)
        }
      }
    } catch (err) {
      console.warn('[GPS Map] Lỗi cập nhật vị trí:', err?.message || err)
      setMapFailed(true)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userLocation, selectedOffice, mapReady, mapFailed])

  const recenterUser = () => {
    try {
      const map = mapRef.current
      if (!map) return
      if (userLatLng) {
        map.setView(userLatLng, 17, { animate: true })
      } else if (selectedLatLng) {
        map.setView(selectedLatLng, 16, { animate: true })
      }
    } catch { /* nút định tâm lỗi không được sập module */ }
  }

  if (mapFailed) {
    const point = userLatLng || selectedLatLng
    return (
      <div className="gps-map-fallback">
        <MapPin size={28} />
        <div>
          <strong>Bản đồ ngoại tuyến</strong>
          {point ? (
            <p>
              Tọa độ: {point[0].toFixed(6)}, {point[1].toFixed(6)}{' '}
              <a
                href={`https://www.google.com/maps?q=${point[0]},${point[1]}`}
                target="_blank"
                rel="noreferrer"
              >
                Mở Google Maps
              </a>
            </p>
          ) : (
            <p>Đang chờ tín hiệu GPS...</p>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="gps-map-wrap">
      <div ref={containerRef} className="gps-map-canvas" />
      <button
        type="button"
        className="gps-recenter-btn"
        onClick={recenterUser}
        title="Về vị trí hiện tại"
      >
        <Crosshair size={18} />
      </button>
    </div>
  )
}
