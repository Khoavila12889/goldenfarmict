import React, { useEffect, useRef, useState } from 'react'
import { ScanFace, ArrowLeft, ArrowRight, ArrowUp, ArrowDown } from 'lucide-react'
import './FaceCheckCard.css'

export const faceCameraOptions = {
  video: {
    facingMode: 'user',
    width: { ideal: 640 }, height: { ideal: 480 },
  },
  audio: false,
}

export const ENROLL_STEPS = [
  'Nhìn thẳng vào khung',
  'Quay mặt sang trái nhẹ',
  'Quay mặt sang phải nhẹ',
  'Ngẩng mặt lên nhẹ',
  'Cúi mặt xuống nhẹ',
]

const neutral = 'Đưa mặt vào khung'
const ready = 'Giữ mặt trong khung'

// The camera and oval share a centre. Absolute offsets also work for mirrored video.
function faceGuide(box, frame, video, oval, context) {
  const { x, y, width, height } = box
  const scale = Math.min(video.clientWidth / frame.width, video.clientHeight / frame.height)
  const { width: ow, height: oh } = oval.getBoundingClientRect()
  if (!(scale > 0 && ow && oh && width > 0 && height > 0)) return neutral
  const w = width * scale / ow, h = height * scale / oh
  const dx = Math.abs(x + width / 2 - frame.width / 2) * scale / ow
  const dy = Math.abs(y + height / 2 - frame.height / 2) * scale / oh
  if (w > 0.96 || h > 0.96) return 'Đưa máy ra xa'
  if (dx > 0.12 || dy > 0.12) return 'Đưa mặt vào giữa khung'
  if (dx + w / 2 > 0.5 || dy + h / 2 > 0.5) return 'Đưa máy ra xa'
  if (w < 0.40 || h < 0.44) return 'Đưa máy lại gần'

  // Sample the middle of the face, excluding the brighter background.
  const { data } = context.getImageData(x + width / 4, y + height / 4, width / 2, height / 2)
  let light = 0
  for (let i = 0; i < data.length; i += 4) {
    light += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]
  }
  return light / (data.length / 4) >= 65 ? ready : 'Tìm nơi sáng hơn'
}

// Measure the oval's centre even on WebViews without FaceDetector.
// Keep highlights intact with a monotone curve anchored at black and white.
export function drawFaceFrame(video, canvas, { enhance = true } = {}) {
  const w = canvas.width, h = canvas.height
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  ctx.drawImage(video, 0, 0, w, h)
  const pixels = ctx.getImageData(0, 0, w, h)
  const rgb = pixels.data
  const hist = new Uint32Array(256)
  let samples = 0
  for (let y = Math.floor(h * .3); y < h * .7; y += 3) {
    for (let x = Math.floor(w * .32); x < w * .68; x += 3) {
      const i = (y * w + x) * 4
      hist[(77 * rgb[i] + 150 * rgb[i+1] + 29 * rgb[i+2]) >> 8]++
      samples++
    }
  }
  let median = 0, count = 0
  while (median < 255 && (count += hist[median]) < samples / 2) median++
  if (enhance && median < 112) {
    const gamma = Math.max(.52, Math.log(112 / 255) / Math.log(Math.max(1, median) / 255))
    const lut = new Uint8ClampedArray(256)
    for (let i = 0; i < 256; i++) lut[i] = Math.min(i * 3, 255 * (i / 255) ** gamma)
    for (let i = 0; i < rgb.length; i += 4) {
      rgb[i] = lut[rgb[i]]
      rgb[i+1] = lut[rgb[i+1]]
      rgb[i+2] = lut[rgb[i+2]]
    }
    ctx.putImageData(pixels, 0, 0)
  }
  return median
}

function usePreview(videoRef, previewRef, cameraOn, fill) {
  const lighting = useRef(null)
  useEffect(() => {
    const video = videoRef.current
    const canvas = previewRef.current
    const track = video?.srcObject?.getVideoTracks?.()[0]
    if (!cameraOn || !track) return
    let caps = {}, settings = {}
    try {
      caps = track.getCapabilities?.() || {}
      settings = track.getSettings?.() || {}
    } catch { /* Optional on older WebViews. */ }
    const base = {}
    if (Number.isFinite(caps.zoom?.min)) base.zoom = caps.zoom.min
    for (const key of ['exposureMode', 'whiteBalanceMode', 'focusMode']) {
      if (caps[key]?.includes('continuous')) base[key] = 'continuous'
    }
    const ev = caps.exposureCompensation
    const initial = settings.exposureCompensation ?? 0
    const step = ev?.step || .1
    const boost = ev && Math.min(ev.max, ev.min + Math.round((initial + .7 - ev.min) / step) * step)
    let dark = false, filling = false, torch = false, stopped = false, timer, last = -Infinity
    const apply = () => {
      const advanced = Object.entries(base).map(([key, value]) => ({ [key]: value }))
      if (boost > initial && boost <= initial + 1) advanced.push({ exposureCompensation: dark ? boost : initial })
      if (caps.torch === true && settings.facingMode === 'user' && !settings.torch) advanced.push({ torch })
      if (advanced.length) {
        try {
          track.applyConstraints({ ...faceCameraOptions.video, advanced }).catch(() => {})
        } catch { /* Keep the working stream if constraints are refused. */ }
      }
    }
    lighting.current = on => {
      filling = on
      const next = on && dark && caps.torch === true && settings.facingMode === "user" && !settings.torch
      if (next !== torch) { torch = next; apply() }
    }
    apply()
    const paint = () => {
      if (stopped || track.readyState === 'ended') return
      if (!document.hidden && video.readyState >= 2 && video.videoWidth && video.videoHeight) {
        const scale = Math.min(1, 480 / Math.max(video.videoWidth, video.videoHeight))
        const w = Math.round(video.videoWidth * scale), h = Math.round(video.videoHeight * scale)
        if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h }
        try {
          const light = drawFaceFrame(video, canvas)
          if (!torch && performance.now() - last > 1200 && (dark ? light > 145 : light < 85)) {
            dark = !dark
            last = performance.now()
            if (filling && dark) lighting.current(true)
            if (!torch) apply()
          }
        } catch { canvas.width = 0 /* Transparent fallback to video. */ }
      }
      timer = setTimeout(paint, 66)
    }
    paint()
    return () => {
      stopped = true
      clearTimeout(timer)
      lighting.current(false)
      lighting.current = null
      canvas.width = 0
    }
  }, [cameraOn, videoRef, previewRef])

  useEffect(() => {
    if (!fill || !cameraOn) return
    let cancelled = false, lock
    lighting.current?.(true)
    navigator.wakeLock?.request('screen').then(value => {
      if (cancelled) return value.release()
      lock = value
    }).catch(() => {})
    return () => {
      cancelled = true
      lighting.current?.(false)
      lock?.release().catch(() => {})
    }
  }, [fill, cameraOn])
}

function useFaceGuide(videoRef, ovalRef, cameraOn) {
  const [guide, setGuide] = useState(neutral)
  useEffect(() => {
    setGuide(neutral)
    const video = videoRef.current
    if (!cameraOn || !video) return
    // Keep the oval inside the visible image, including rotated mobile streams.
    const oval = ovalRef.current
    const fitOval = () => {
      if (!video.videoWidth || !video.videoHeight) return
      const scale = Math.min(video.clientWidth / video.videoWidth, video.clientHeight / video.videoHeight)
      const height = Math.min(video.videoHeight * scale * 0.96, video.clientHeight * 0.72,
        video.videoWidth * scale * 0.9 * 4 / 3)
      oval.style.width = height * 0.75 + 'px'
      oval.style.height = height + 'px'
    }
    fitOval()
    video.addEventListener('resize', fitOval)
    window.addEventListener('resize', fitOval)
    const observer = window.ResizeObserver && new ResizeObserver(fitOval)
    observer?.observe(video)
    return () => {
      video.removeEventListener('resize', fitOval)
      window.removeEventListener('resize', fitOval)
      observer?.disconnect()
      oval.style.width = oval.style.height = ''
    }
  }, [cameraOn, videoRef, ovalRef])

  useEffect(() => {
    const video = videoRef.current
    const track = video?.srcObject?.getVideoTracks?.()[0]
    if (!cameraOn || !track) return
    if (!window.FaceDetector) return
    let detector
    try {
      detector = new window.FaceDetector({ fastMode: true, maxDetectedFaces: 2 })
    } catch {
      return
    }
    const frame = document.createElement('canvas')
    const context = frame.getContext('2d', { willReadFrequently: true })
    if (!context) return
    let stopped = false, timer
    const stop = () => {
      stopped = true
      clearTimeout(timer)
    }
    const measure = async () => {
      if (stopped || track.readyState === 'ended') return
      let next = neutral
      try {
        if (video.readyState >= 2 && video.videoWidth && !video.paused && !document.hidden) {
          const scale = Math.min(1, 320 / Math.max(video.videoWidth, video.videoHeight))
          const width = Math.round(video.videoWidth * scale)
          const height = Math.round(video.videoHeight * scale)
          if (frame.width !== width || frame.height !== height) {
            frame.width = width
            frame.height = height
          }
          drawFaceFrame(video, frame)
          const faces = await detector.detect(frame)
          if (stopped || track.readyState === 'ended') return
          if (faces.length === 1) {
            next = faceGuide(faces[0].boundingBox, frame, video, ovalRef.current, context)
          }
        }
      } catch {
        // Detection is optional and never gates capture.
      }
      if (!stopped) {
        setGuide(next)
        timer = setTimeout(measure, 450)
      }
    }
    measure()
    return stop
  }, [cameraOn, videoRef, ovalRef])
  return guide
}

// Preview is mirrored by CSS only. Send the original sensor orientation.
// Company-basic proof: one white base frame + R/G/B screen-light frames in
// random order. The oval/UI colour follows each stage smoothly; no turn
// guidance and no motion-liveness gate for a still, real face.
export function usePassiveCapture(videoRef) {
  const active = useRef(false)
  const [scanStage, setScanStage] = useState('')
  const capture = async () => {
    if (active.current) return null
    active.current = true
    const video = videoRef.current
    const stream = video?.srcObject
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
    const started = performance.now()
    try {
      if (!video || !stream) return null
      for (let i = 0; video.readyState < 2 && i < 10; i++) await wait(50)
      if (!video.videoWidth || !video.videoHeight) return null
      const canvas = document.createElement('canvas')
      const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight))
      canvas.width = Math.round(video.videoWidth * scale)
      canvas.height = Math.round(video.videoHeight * scale)
      const order = ['R', 'G', 'B']
      for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1))
        ;[order[i], order[j]] = [order[j], order[i]]
      }
      const stages = ['base', ...order]
      const images = []
      const track = stream.getVideoTracks?.()[0]
      let caps = {}
      try { caps = track?.getCapabilities?.() || {} } catch { /* optional */ }
      const lockModes = {}
      for (const key of ['exposureMode', 'whiteBalanceMode']) {
        if (caps[key]?.includes('manual')) lockModes[key] = 'manual'
      }
      if (track && Object.keys(lockModes).length) {
        try { await track.applyConstraints({ advanced: [lockModes] }) } catch { /* keep stream */ }
      }
      for (const stage of stages) {
        setScanStage(stage)
        // Let the screen colour settle on skin before capturing. Short
        // enough to feel instant, long enough for exposure/reflection.
        await wait(stage === 'base' ? 150 : 230)
        let image = ''
        for (let attempt = 0; attempt < 4; attempt++) {
          if (videoRef.current !== video || video.srcObject !== stream ||
              video.paused || video.readyState < 2 || document.hidden ||
              !canvas.width || !canvas.height ||
              performance.now() - started > 2400) return null
          // Raw colour for reflection measurement; FaceCheck enhances a
          // copy server-side for detection/embedding.
          drawFaceFrame(video, canvas, { enhance: false })
          image = canvas.toDataURL('image/jpeg', 0.86).split(',')[1]
          if (image && !images.includes(image)) break
          image = ''
          await wait(55)
        }
        if (!image) return null
        images.push(image)
      }
      return {
        images,
        challenge: `flash1:${order.join('')}`,
        capture_ms: Math.round(performance.now() - started),
      }
    } finally {
      const track = stream?.getVideoTracks?.()[0]
      let caps = {}
      try { caps = track?.getCapabilities?.() || {} } catch { /* optional */ }
      const restore = {}
      for (const key of ['exposureMode', 'whiteBalanceMode']) {
        if (caps[key]?.includes('continuous')) restore[key] = 'continuous'
      }
      if (track && Object.keys(restore).length) {
        try { await track.applyConstraints({ advanced: [restore] }) } catch { /* keep stream */ }
      }
      active.current = false
      setScanStage('')
    }
  }
  return { capture, scanStage }
}

export default function FaceCamera({ videoRef, viewportRef, cameraOn, onPlaying, busy, success,
  creatingTemplate, recording, enrollStep, enrollPhase, enrollImages = [],
  guideOverlayText, scanStage }) {
  const fill = busy === true || busy === 'check'
  const previewRef = useRef(null)
  usePreview(videoRef, previewRef, cameraOn, fill)
  const ovalRef = useRef(null)
  const flashRef = useRef(null)
  // Lo trong suot overlay khop dung oval that (1.0.339): lo co dinh
  // 118x152px cua 1.0.338 nho hon oval tren Xiaomi nen lop mau phu
  // len mat, mat bi cat/mo ("Bi mat luon hinh" 16:14). Do rect oval
  // that, dat bien CSS de mask trong suot dung vung mat moi man hinh/
  // modal, phan con lai phu mau kin khong lo mang den.
  useEffect(() => {
    if (!fill) return
    const place = () => {
      const o = ovalRef.current?.getBoundingClientRect()
      const el = flashRef.current
      if (!o || !el || !o.width) return
      el.style.setProperty('--flash-cx', `${o.left + o.width / 2}px`)
      el.style.setProperty('--flash-cy', `${o.top + o.height / 2}px`)
      el.style.setProperty('--flash-rx', `${o.width / 2 + 14}px`)
      el.style.setProperty('--flash-ry', `${o.height / 2 + 14}px`)
    }
    place()
    const raf = requestAnimationFrame(place)
    window.addEventListener('resize', place)
    return () => { cancelAnimationFrame(raf); window.removeEventListener('resize', place) }
  }, [fill, scanStage])
  const guide = useFaceGuide(videoRef, ovalRef, cameraOn)
  const correction = cameraOn && guide !== neutral && guide !== ready
  const enrolling = Boolean(creatingTemplate && recording)
  const showStep = enrolling && !correction
  const verifying = !creatingTemplate && cameraOn && !correction
  let message = cameraOn ? guide : neutral
  if (verifying) {
    message = !fill ? 'Nhìn thẳng vào camera'
      : scanStage ? 'Giữ mặt trong khung' : 'Đang xác thực…'
  } else if (showStep || (creatingTemplate && !recording && (busy === 'record' || enrollImages.length === 5))) {
    message = guideOverlayText || neutral
  }
  const Direction = [ScanFace, ArrowLeft, ArrowRight, ArrowUp, ArrowDown][enrollStep]
  return (
    <>
      {/* Quét màu phủ sáng TOÀN màn hình quanh oval (1.0.335, làm đẹp
          1.0.336 gradient dịu + oval phát sáng + pill/nút rõ, giữ nguyên
          màu lõi/timing/giao thức): trước đây
          ánh sáng chỉ trong box camera 304px (overflow hidden cắt
          box-shadow 100vmax) nên ngoài nắng phản xạ yếu, mặt thật rớt
          cổng flash. Overlay fixed, lỗ trong suốt quanh mặt để vẫn thấy
          preview/oval; chỉ là đèn màn hình, khung gửi vẫn từ video
          640x480 contain không crop/zoom. Một UI chung chấm công/lương. */}
      {fill && (
        <div ref={flashRef} className="face-flash-overlay" data-light={scanStage || undefined} aria-hidden="true" />
      )}
      <div data-light={fill && scanStage || undefined} className={`face-viewport gf-camera ${fill ? "is-fill" : ""} ${creatingTemplate || busy ? "is-scanning" : ""}`} ref={viewportRef}>
        <video ref={videoRef} autoPlay onPlaying={onPlaying} playsInline muted className={cameraOn ? 'is-on' : ''} />
        <canvas ref={previewRef} aria-hidden="true" />
        <div ref={ovalRef} className="face-oval" aria-hidden="true" />
        <span className="face-corner tl" aria-hidden="true" />
        <span className="face-corner tr" aria-hidden="true" />
        <span className="face-corner bl" aria-hidden="true" />
        <span className="face-corner br" aria-hidden="true" />
        {cameraOn && !success && <span className="face-scanline" aria-hidden="true" />}
        {!creatingTemplate && !busy && (
          <span className="face-corner-icon" aria-hidden="true"><ScanFace size={19} /></span>
        )}
        {!creatingTemplate && !busy && (
          <span className={`face-live-chip is-overlay ${cameraOn ? 'is-live' : ''}`}>
            <span className="face-live-dot" aria-hidden="true" />
            {cameraOn ? 'Camera sẵn sàng' : 'Camera đang tắt'}
          </span>
        )}
          <div className={`face-guide-overlay ${enrolling ? 'is-recording' : ''} ${enrolling && enrollPhase ? `is-${enrollPhase}` : ''}`} role="status" aria-live="polite">
            {showStep && Direction && <Direction size={16} aria-hidden="true" />}
            <span className="face-guide-overlay-text">{message}</span>
            {enrolling && <span className="face-guide-dots" aria-hidden="true">
              {ENROLL_STEPS.map((step, i) => (
                <span
                  key={step}
                  className={enrollImages.length === 5 || enrollStep > i ? 'is-done' : enrollStep === i ? 'is-active' : ''}
                />
              ))}
            </span>}
          </div>
      </div>
    </>
  )
}
