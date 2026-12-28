import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Camera, ImagePlus, FileText, RotateCw, Trash2, ArrowUp, ArrowDown, Download, Eye, Loader2, Sparkles, Crop, X, Zap, Check, Scan } from 'lucide-react'
import { detectPaperQuad } from './scanDetect'
import api, { apiErrorMessage, apiUrl } from '../services/api'
import PdfPagesViewer from '../components/PdfPagesViewer'
import PhosphorDuotoneIcon from '../components/PhosphorDuotoneIcon'
import './ScanDocuments.css'

const MAX_PAGES = 30
const fmtSize = (n) => n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`
const fmtDate = (iso) => {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const p = (x) => String(x).padStart(2, '0')
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`
}

// Góc tay lưu theo ảnh gốc; ảnh gửi đi đã xoay nên đổi toạ độ chuẩn hoá
// theo chiều xoay thuận kim đồng hồ của renderPage.
function rotatePoint(pt, rotation) {
  const rot = ((rotation % 360) + 360) % 360
  if (rot === 90) return [1 - pt.y, pt.x]
  if (rot === 180) return [1 - pt.x, 1 - pt.y]
  if (rot === 270) return [pt.y, 1 - pt.x]
  return [pt.x, pt.y]
}
// Xoay trang làm góc trên-trái gốc thành góc khác: sắp lại thứ tự để
// backend luôn nhận [trên-trái, trên-phải, dưới-phải, dưới-trái] của
// ảnh đã xoay, warp không bị xoay sai hướng.
function rotateCorners(corners, rotation) {
  const rot = ((rotation % 360) + 360) % 360
  const pts = corners.map((pt) => rotatePoint(pt, rotation))
  const start = rot === 90 ? 3 : rot === 180 ? 2 : rot === 270 ? 1 : 0
  return [0, 1, 2, 3].map((i) => pts[(start + i) % 4])
}

// Xoay + tăng nét + nén trang thành JPEG tối đa 2200px cạnh dài trước khi gửi
// (giữ nét cho giấy chụp xa, backend còn cắt mép/warp).
async function renderPage(page) {
  const bmp = await createImageBitmap(page.file)
  const rot = ((page.rotation % 360) + 360) % 360
  const swap = rot === 90 || rot === 270
  const scale = Math.min(1, 2200 / Math.max(bmp.width, bmp.height))
  const w = Math.round((swap ? bmp.height : bmp.width) * scale)
  const h = Math.round((swap ? bmp.width : bmp.height) * scale)
  const canvas = document.createElement('canvas')
  canvas.width = w; canvas.height = h
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h)
  if (page.enhance) ctx.filter = 'grayscale(35%) contrast(1.18) brightness(1.04)'
  ctx.translate(w / 2, h / 2); ctx.rotate(rot * Math.PI / 180); ctx.scale(scale, scale)
  ctx.drawImage(bmp, -bmp.width / 2, -bmp.height / 2)
  bmp.close?.()
  return new Promise((resolve, reject) => canvas.toBlob(
    (b) => b ? resolve(b) : reject(new Error('Không xử lý được ảnh trang')), 'image/jpeg', 0.86))
}


// Camera scan trong app: line khung giấy realtime (như Xiaomi Tài liệu).
// Nhận diện 4 góc giấy ngay trên máy mỗi ~180ms, vẽ line xanh bám mép giấy,
// làm mờ ngoài khung; giữ yên ổn định ~0,9 giây thì tự chụp (bật/tắt Auto),
// nút chụp tay luôn dùng được. Chụp xong 1 trang là camera tự đóng (xong 1
// thì thôi) — muốn chụp trang nữa bấm Chụp trang lại.
function ScanCamera({ pageCount, onCapture, onClose, onFallback }) {
  const videoRef = useRef(null)
  const overlayRef = useRef(null)
  const streamRef = useRef(null)
  const smoothRef = useRef(null)
  const anchorRef = useRef(null)
  const stableSinceRef = useRef(0)
  const capturingRef = useRef(false)
  const doneRef = useRef(false)
  const autoRef = useRef(true)
  const onCaptureRef = useRef(onCapture)
  const onCloseRef = useRef(onClose)
  const onFallbackRef = useRef(onFallback)
  onCaptureRef.current = onCapture
  onCloseRef.current = onClose
  onFallbackRef.current = onFallback
  const [quad, setQuad] = useState(null)
  const [progress, setProgress] = useState(0)
  const [auto, setAuto] = useState(true)
  const [flash, setFlash] = useState(false)
  const [hasTorch, setHasTorch] = useState(false)
  const [torch, setTorch] = useState(false)
  const [justCaptured, setJustCaptured] = useState(false)
  const [, setSizeTick] = useState(0)

  const capture = useCallback(async () => {
    const video = videoRef.current
    if (!video || !video.videoWidth || capturingRef.current || doneRef.current) return
    capturingRef.current = true
    try {
      const scale = Math.min(1, 2200 / Math.max(video.videoWidth, video.videoHeight))
      const canvas = document.createElement('canvas')
      canvas.width = Math.round(video.videoWidth * scale)
      canvas.height = Math.round(video.videoHeight * scale)
      canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height)
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92))
      if (!blob) return
      onCaptureRef.current(new File([blob], `scan-${Date.now()}.jpg`, { type: 'image/jpeg' }), smoothRef.current)
      // Xong 1 trang thì thôi: nháy flash + rung rồi tự đóng camera,
      // không ở lại tự chụp tiếp trang sau.
      doneRef.current = true
      anchorRef.current = null
      setProgress(0)
      setJustCaptured(true)
      setFlash(true)
      try { navigator.vibrate?.(35) } catch { /* máy không rung */ }
      setTimeout(() => onCloseRef.current(), 400)
    } finally { capturingRef.current = false }
  }, [])

  useEffect(() => { autoRef.current = auto }, [auto])

  useEffect(() => {
    let dead = false
    let timer = null
    const detectCanvas = document.createElement('canvas')
    async function start() {
      const attempts = [
        { video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false },
        { video: { facingMode: 'environment' }, audio: false },
        { video: true, audio: false },
      ]
      let stream = null
      for (const constraints of attempts) {
        try { stream = await navigator.mediaDevices.getUserMedia(constraints); break } catch { /* thử mức thấp hơn */ }
      }
      if (dead) { stream?.getTracks().forEach((t) => t.stop()); return }
      if (!stream) { onFallbackRef.current(); return }
      streamRef.current = stream
      const track = stream.getVideoTracks()[0]
      try { setHasTorch(!!track?.getCapabilities?.().torch) } catch { setHasTorch(false) }
      const video = videoRef.current
      if (!video) return
      video.srcObject = stream
      try { await video.play() } catch { /* WebView tự phát khi có stream */ }
      timer = setInterval(() => {
        const v = videoRef.current
        if (!v || v.readyState < 2 || !v.videoWidth) return
        const w = 384
        const h = Math.max(8, Math.round(w * v.videoHeight / v.videoWidth))
        detectCanvas.width = w; detectCanvas.height = h
        const ctx = detectCanvas.getContext('2d', { willReadFrequently: true })
        ctx.drawImage(v, 0, 0, w, h)
        let found = null
        try { found = detectPaperQuad(ctx.getImageData(0, 0, w, h)) } catch { found = null }
        if (!found) {
          smoothRef.current = null
          anchorRef.current = null
          setQuad(null); setProgress(0)
          return
        }
        const prev = smoothRef.current
        const jump = prev ? Math.max(...found.map((pt, i) => Math.hypot(pt.x - prev[i].x, pt.y - prev[i].y))) : 1
        const smoothed = (!prev || jump > 0.25)
          ? found
          : found.map((pt, i) => ({ x: prev[i].x + (pt.x - prev[i].x) * 0.5, y: prev[i].y + (pt.y - prev[i].y) * 0.5 }))
        smoothRef.current = smoothed
        setQuad(smoothed)
        if (!autoRef.current || doneRef.current) { setProgress(0); return }
        const anchor = anchorRef.current
        const drift = anchor
          ? Math.max(...smoothed.map((pt, i) => Math.hypot(pt.x - anchor[i].x, pt.y - anchor[i].y)))
          : 1
        const now = Date.now()
        if (!anchor || drift > 0.02) {
          anchorRef.current = smoothed
          stableSinceRef.current = now
          setProgress(0)
        } else {
          const p = Math.min(1, (now - stableSinceRef.current) / 900)
          setProgress(p)
          if (p >= 1) capture()
        }
      }, 180)
    }
    start()
    const onResize = () => setSizeTick((x) => x + 1)
    window.addEventListener('resize', onResize)
    return () => {
      dead = true
      if (timer) clearInterval(timer)
      window.removeEventListener('resize', onResize)
      streamRef.current?.getTracks().forEach((t) => t.stop())
      streamRef.current = null
    }
  }, [capture])

  // Vẽ line khung: video object-fit cover nên phải quy đổi toạ độ giấy
  // (chuẩn hoá theo khung hình gốc) sang toạ độ màn hình có cắt cover.
  useEffect(() => {
    const canvas = overlayRef.current
    const video = videoRef.current
    if (!canvas) return
    const rect = canvas.getBoundingClientRect()
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    canvas.width = Math.round(rect.width * dpr)
    canvas.height = Math.round(rect.height * dpr)
    const ctx = canvas.getContext('2d')
    ctx.scale(dpr, dpr)
    ctx.clearRect(0, 0, rect.width, rect.height)
    if (!quad || !video?.videoWidth) return
    const scale = Math.max(rect.width / video.videoWidth, rect.height / video.videoHeight)
    const dispW = video.videoWidth * scale
    const dispH = video.videoHeight * scale
    const offX = (rect.width - dispW) / 2
    const offY = (rect.height - dispH) / 2
    const pts = quad.map((pt) => ({ x: offX + pt.x * dispW, y: offY + pt.y * dispH }))
    ctx.beginPath()
    ctx.rect(0, 0, rect.width, rect.height)
    ctx.moveTo(pts[0].x, pts[0].y)
    pts.slice(1).forEach((pt) => ctx.lineTo(pt.x, pt.y))
    ctx.closePath()
    ctx.fillStyle = 'rgba(0,0,0,0.45)'
    ctx.fill('evenodd')
    ctx.beginPath()
    ctx.moveTo(pts[0].x, pts[0].y)
    pts.slice(1).forEach((pt) => ctx.lineTo(pt.x, pt.y))
    ctx.closePath()
    ctx.strokeStyle = '#35e08a'
    ctx.lineWidth = 3
    ctx.lineJoin = 'round'
    ctx.shadowColor = 'rgba(53,224,138,0.9)'
    ctx.shadowBlur = 10
    ctx.stroke()
    ctx.shadowBlur = 0
    pts.forEach((pt) => {
      ctx.beginPath()
      ctx.arc(pt.x, pt.y, 7, 0, Math.PI * 2)
      ctx.fillStyle = '#fff'
      ctx.fill()
      ctx.strokeStyle = '#0a5b35'
      ctx.lineWidth = 3
      ctx.stroke()
    })
  }, [quad])

  async function toggleTorch() {
    const track = streamRef.current?.getVideoTracks()[0]
    if (!track) return
    try {
      await track.applyConstraints({ advanced: [{ torch: !torch }] })
      setTorch(!torch)
    } catch { setHasTorch(false) }
  }

  const quadArea = quad ? Math.abs(quad.reduce((sum, pt, i) => {
    const n = quad[(i + 1) % 4]
    return sum + pt.x * n.y - n.x * pt.y
  }, 0)) / 2 : 0
  const status = justCaptured
    ? 'Đã chụp 1 trang · đóng camera'
    : quad
      ? (quadArea < 0.12
        ? 'Giấy hơi xa · vẫn tự chụp, đưa gần hơn cho nét'
        : (auto ? 'Đã nhận khung giấy · giữ yên để tự chụp' : 'Đã nhận khung giấy'))
      : 'Đưa giấy vào khung, đủ sáng'

  return (
    <div className="scan-cam" role="dialog" aria-label="Camera scan tài liệu">
      <video ref={videoRef} className="scan-cam-video" playsInline muted autoPlay />
      <canvas ref={overlayRef} className="scan-cam-overlay" />
      {flash && <div className="scan-cam-flash" />}
      <div className="scan-cam-top">
        <button type="button" className="scan-cam-icon-btn" title="Đóng camera" onClick={onClose}><X size={24} /></button>
        <div className="scan-cam-status">
          <span>{status}</span>
          {auto && quad && !justCaptured && (
            <span className="scan-cam-progress"><span style={{ width: `${Math.round(progress * 100)}%` }} /></span>
          )}
        </div>
        {hasTorch
          ? <button type="button" className={`scan-cam-icon-btn${torch ? ' on' : ''}`} title="Đèn flash" onClick={toggleTorch}><Zap size={22} /></button>
          : <span className="scan-cam-icon-spacer" />}
      </div>
      <div className="scan-cam-bottom">
        <button type="button" className={`scan-cam-auto${auto ? ' on' : ''}`} onClick={() => setAuto(!auto)}>
          Auto {auto ? 'BẬT' : 'TẮT'}
        </button>
        <button type="button" className="scan-cam-shutter" title="Chụp trang" onClick={capture} aria-label="Chụp trang">
          <span />
        </button>
        <button type="button" className="scan-cam-done" onClick={onClose}>
          <Check size={20} /> Xong{pageCount ? ` (${pageCount})` : ''}
        </button>
      </div>
    </div>
  )
}

// Kéo tay 4 góc giấy sau khi chụp: góc khởi đầu từ line auto (hoặc tự nhận
// lại trên ảnh), kéo từng góc cho khớp mép giấy (có kính lúp), Xong thì
// trang warp theo đúng 4 góc này khi lưu PDF. Bỏ góc tay = quay về tự cắt.
const DEFAULT_CORNERS = [
  { x: 0.08, y: 0.08 }, { x: 0.92, y: 0.08 },
  { x: 0.92, y: 0.92 }, { x: 0.08, y: 0.92 },
]
function quadConvex(q) {
  let sign = 0
  for (let e = 0; e < 4; e++) {
    const a = q[e], b = q[(e + 1) % 4], c = q[(e + 2) % 4]
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x)
    if (!cross || (sign && Math.sign(cross) !== sign)) return false
    sign = Math.sign(cross)
  }
  return true
}
function CornerEditor({ page, onSave, onClose }) {
  const wrapRef = useRef(null)
  const dragRef = useRef(-1)
  const touchedRef = useRef(false)
  const [corners, setCorners] = useState(page.corners || page.autoQuad || DEFAULT_CORNERS)
  const [natural, setNatural] = useState(null)
  const [box, setBox] = useState({ w: 0, h: 0 })
  const [dragging, setDragging] = useState(-1)

  const detect = useCallback(async () => {
    try {
      const bmp = await createImageBitmap(page.file)
      const w = 384
      const h = Math.max(8, Math.round(w * bmp.height / bmp.width))
      const canvas = document.createElement('canvas')
      canvas.width = w; canvas.height = h
      const ctx = canvas.getContext('2d', { willReadFrequently: true })
      ctx.drawImage(bmp, 0, 0, w, h)
      bmp.close?.()
      const found = detectPaperQuad(ctx.getImageData(0, 0, w, h))
      if (found && !touchedRef.current) setCorners(found)
      return found
    } catch { return null }
  }, [page.file])

  useEffect(() => { if (!page.corners && !page.autoQuad) detect() }, [detect, page.corners, page.autoQuad])
  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // Ảnh hiển thị contain trong khung: tính rect thật để đặt góc/kính lúp.
  const disp = natural && box.w && box.h
    ? (() => {
        const scale = Math.min(box.w / natural.w, box.h / natural.h)
        const w = natural.w * scale, h = natural.h * scale
        return { w, h, x: (box.w - w) / 2, y: (box.h - h) / 2 }
      })()
    : null
  const toPx = (pt) => disp ? { x: disp.x + pt.x * disp.w, y: disp.y + pt.y * disp.h } : { x: 0, y: 0 }
  const valid = quadConvex(corners)

  function moveCorner(e) {
    const idx = dragRef.current
    if (idx < 0 || !disp) return
    const rect = wrapRef.current.getBoundingClientRect()
    const x = Math.max(0, Math.min(1, (e.clientX - rect.left - disp.x) / disp.w))
    const y = Math.max(0, Math.min(1, (e.clientY - rect.top - disp.y) / disp.h))
    touchedRef.current = true
    setCorners((old) => old.map((pt, i) => i === idx ? { x, y } : pt))
  }
  const dragPt = dragging >= 0 ? corners[dragging] : null
  const dragPx = dragPt ? toPx(dragPt) : null

  return (
    <div className="scan-corner" role="dialog" aria-label="Kéo góc giấy">
      <div className="scan-corner-top">
        <button type="button" className="scan-cam-icon-btn" title="Đóng" onClick={onClose}><X size={24} /></button>
        <div className="scan-corner-title">Kéo 4 góc cho khớp mép giấy</div>
        <span className="scan-cam-icon-spacer" />
      </div>
      <div className="scan-corner-wrap" ref={wrapRef}
        onPointerMove={moveCorner}
        onPointerUp={() => { dragRef.current = -1; setDragging(-1) }}
        onPointerCancel={() => { dragRef.current = -1; setDragging(-1) }}>
        <img src={page.url} alt="Trang scan" draggable={false}
          onLoad={(e) => setNatural({ w: e.target.naturalWidth, h: e.target.naturalHeight })} />
        {disp && (
          <>
            <svg className="scan-corner-svg" style={{ left: disp.x, top: disp.y, width: disp.w, height: disp.h }}
              viewBox="0 0 100 100" preserveAspectRatio="none">
              <polygon points={corners.map((pt) => `${pt.x * 100},${pt.y * 100}`).join(' ')} />
            </svg>
            {corners.map((pt, i) => {
              const px = toPx(pt)
              return (
                <button key={i} type="button" aria-label={`Góc ${i + 1}`}
                  className={`scan-corner-handle${dragging === i ? ' on' : ''}`}
                  style={{ left: px.x, top: px.y }}
                  onPointerDown={(e) => {
                    e.preventDefault()
                    e.currentTarget.setPointerCapture?.(e.pointerId)
                    dragRef.current = i; setDragging(i); moveCorner(e)
                  }} />
              )
            })}
            {dragPt && (
              <div className="scan-corner-loupe" style={{
                left: Math.max(8, Math.min(box.w - 118, dragPx.x - 55)),
                top: Math.max(8, dragPx.y - 140),
                backgroundImage: `url(${page.url})`,
                backgroundSize: `${disp.w * 2.4}px ${disp.h * 2.4}px`,
                backgroundPosition: `${55 - dragPt.x * disp.w * 2.4}px ${55 - dragPt.y * disp.h * 2.4}px`,
              }} />
            )}
          </>
        )}
      </div>
      {!valid && <div className="scan-corner-warn">Khung góc đang chéo nhau — kéo lại cho 4 góc đúng thứ tự quanh tờ giấy.</div>}
      <div className="scan-corner-bottom">
        <button type="button" className="scan-corner-btn" onClick={async () => {
          touchedRef.current = false
          const found = await detect()
          if (!found) setCorners(DEFAULT_CORNERS)
        }}>Tự nhận lại</button>
        <button type="button" className="scan-corner-btn" onClick={() => onSave(null)}>Bỏ góc tay</button>
        <button type="button" className="scan-corner-btn primary" disabled={!valid}
          onClick={() => onSave(corners)}>
          <Check size={20} /> Xong · warp theo góc này
        </button>
      </div>
    </div>
  )
}


export default function ScanDocuments() {
  const [pages, setPages] = useState([])
  const [title, setTitle] = useState('')
  const [saved, setSaved] = useState([])
  const [busy, setBusy] = useState('')
  const [viewer, setViewer] = useState(null)
  const [cameraOpen, setCameraOpen] = useState(false)
  const [editId, setEditId] = useState(null)
  const [msg, setMsg] = useState('')
  const [err, setErr] = useState('')
  const cameraRef = useRef(null)
  const galleryRef = useRef(null)

  const loadSaved = useCallback(async () => {
    try {
      const res = await api.get('/scan-documents')
      setSaved(res.data?.data || [])
    } catch (e) { setErr(apiErrorMessage(e)) }
  }, [])
  useEffect(() => { loadSaved() }, [loadSaved])
  useEffect(() => () => pages.forEach((p) => URL.revokeObjectURL(p.url)), []) // eslint-disable-line

  function addFiles(fileList) {
    const imgs = [...fileList].filter((f) => f.type.startsWith('image/'))
    if (!imgs.length) return
    setPages((old) => [...old, ...imgs.map((file) => ({
      id: `${Date.now()}-${Math.random()}`, file, url: URL.createObjectURL(file), rotation: 0, enhance: true, autocrop: true, corners: null, autoQuad: null,
    }))].slice(0, MAX_PAGES))
    setMsg(''); setErr('')
  }
  // Chụp xong: thêm trang rồi mở kéo góc ngay (góc khởi đầu = line auto).
  function addCaptured(file, autoQuad) {
    const page = {
      id: `${Date.now()}-${Math.random()}`, file, url: URL.createObjectURL(file),
      rotation: 0, enhance: true, autocrop: true, corners: null, autoQuad: autoQuad || null,
    }
    setPages((old) => [...old, page].slice(0, MAX_PAGES))
    setMsg(''); setErr('')
    setTimeout(() => setEditId(page.id), 450)
  }
  const patch = (id, fn) => setPages((old) => old.map((p) => p.id === id ? fn(p) : p))
  const remove = (id) => setPages((old) => { const p = old.find((x) => x.id === id); if (p) URL.revokeObjectURL(p.url); return old.filter((x) => x.id !== id) })
  const move = (idx, dir) => setPages((old) => {
    const next = [...old]; const j = idx + dir
    if (j < 0 || j >= next.length) return old
    ;[next[idx], next[j]] = [next[j], next[idx]]; return next
  })

  async function savePdf() {
    if (!pages.length || busy) return
    setBusy('save'); setErr(''); setMsg('')
    try {
      const form = new FormData()
      form.append('title', title.trim() || `Tài liệu scan ${fmtDate(new Date().toISOString())}`)
      for (let i = 0; i < pages.length; i++) {
        form.append('files', await renderPage(pages[i]), `trang-${i + 1}.jpg`)
        form.append('autocrop', pages[i].autocrop ? '1' : '0')
        form.append('corners', pages[i].corners
          ? JSON.stringify(rotateCorners(pages[i].corners, pages[i].rotation))
          : '')
      }
      const res = await api.post('/scan-documents', form, { timeout: 120000, headers: { 'Content-Type': 'multipart/form-data' } })
      setMsg(res.data?.message || 'Đã lưu PDF')
      // Tải luôn PDF về máy người dùng (thư mục Download), bản trên server vẫn giữ.
      if (res.data?.data?.id) {
        try { downloadPdf(res.data.data) } catch { /* vẫn còn nút tải trong danh sách */ }
      }
      pages.forEach((p) => URL.revokeObjectURL(p.url))
      setPages([]); setTitle('')
      await loadSaved()
    } catch (e) { setErr(apiErrorMessage(e)) } finally { setBusy('') }
  }

  // URL PDF that kem auth query: APK WebView bo qua blob PDF/<a download>
  // (bam Xem/Tai khong co gi xay ra) nen mo bang trinh duyet he thong,
  // cung cach module Tai lieu. Xem trong app dung PdfPagesViewer (trang anh).
  function pdfUrl(item, download) {
    const q = new URLSearchParams({
      user_code: sessionStorage.getItem('user_code') || '',
      user_role: sessionStorage.getItem('user_role') || 'user',
      token: sessionStorage.getItem('token') || '',
    })
    if (download) q.set('download', '1')
    return apiUrl(`/scan-documents/${item.id}/file?${q.toString()}`)
  }

  function downloadPdf(item) {
    const url = pdfUrl(item, true)
    if (window.Capacitor?.isNativePlatform?.()) { window.open(url, '_system'); return }
    const a = document.createElement('a')
    a.href = url; a.download = `${item.title}.pdf`; a.rel = 'noopener'
    document.body.appendChild(a); a.click(); a.remove()
  }

  async function deletePdf(item) {
    if (!window.confirm(`Xoá PDF "${item.title}"?`)) return
    try { await api.delete(`/scan-documents/${item.id}`); await loadSaved() }
    catch (e) { setErr(apiErrorMessage(e)) }
  }

  return (
    <div className="scan-doc">
      <div className="scan-doc-head">
        <span className="scan-doc-head-icon"><PhosphorDuotoneIcon name="scanDocuments" size={34} /></span>
        <div>
          <h1>Scan tài liệu</h1>
          <p>Camera tự nhận line khung giấy realtime (kể cả giấy ở xa), giữ yên là tự chụp 1 trang, kéo tay 4 góc cho khớp mép giấy rồi app warp nắn thẳng, ghép PDF.</p>
        </div>
      </div>

      <div className="scan-doc-actions">
        <button type="button" className="scan-doc-btn primary" onClick={() => setCameraOpen(true)}>
          <Camera size={22} /> Chụp trang
        </button>
        <button type="button" className="scan-doc-btn" onClick={() => galleryRef.current?.click()}>
          <ImagePlus size={22} /> Chọn ảnh
        </button>
        <input ref={cameraRef} type="file" accept="image/*" capture="environment" hidden
          onChange={(e) => { addFiles(e.target.files); e.target.value = '' }} />
        <input ref={galleryRef} type="file" accept="image/*" multiple hidden
          onChange={(e) => { addFiles(e.target.files); e.target.value = '' }} />
      </div>

      {err && <div className="scan-doc-alert err">{err}</div>}
      {msg && <div className="scan-doc-alert ok">{msg}</div>}

      {pages.length > 0 && (
        <section className="scan-doc-card">
          <div className="scan-doc-card-title">Trang đã chụp ({pages.length}/{MAX_PAGES})</div>
          <div className="scan-doc-grid">
            {pages.map((p, i) => (
              <div key={p.id} className="scan-doc-page">
                <img src={p.url} alt={`Trang ${i + 1}`}
                  style={{ transform: `rotate(${p.rotation}deg)`, filter: p.enhance ? 'grayscale(35%) contrast(1.18)' : 'none' }} />
                <span className="scan-doc-page-no">{i + 1}</span>
                {p.corners ? <span className="scan-doc-crop-badge">Góc tay · warp</span> : p.autocrop && <span className="scan-doc-crop-badge">Tự cắt mép</span>}
                <div className="scan-doc-page-tools">
                  <button type="button" title="Xoay" onClick={() => patch(p.id, (x) => ({ ...x, rotation: x.rotation + 90 }))}><RotateCw size={16} /></button>
                  <button type="button" title="Tăng nét" className={p.enhance ? 'on' : ''}
                    onClick={() => patch(p.id, (x) => ({ ...x, enhance: !x.enhance }))}><Sparkles size={16} /></button>
                  <button type="button" title="Tự cắt mép giấy" className={p.autocrop ? 'on' : ''}
                    onClick={() => patch(p.id, (x) => ({ ...x, autocrop: !x.autocrop }))}><Crop size={16} /></button>
                  <button type="button" title="Kéo góc giấy" className={p.corners ? 'on' : ''}
                    onClick={() => setEditId(p.id)}><Scan size={16} /></button>
                  <button type="button" title="Đưa lên" disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp size={16} /></button>
                  <button type="button" title="Đưa xuống" disabled={i === pages.length - 1} onClick={() => move(i, 1)}><ArrowDown size={16} /></button>
                  <button type="button" title="Xoá trang" className="danger" onClick={() => remove(p.id)}><Trash2 size={16} /></button>
                </div>
              </div>
            ))}
          </div>
          <label className="scan-doc-label">Tên tài liệu
            <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={160}
              placeholder="Ví dụ: Hợp đồng mua hàng 28/12/2026" />
          </label>
          <button type="button" className="scan-doc-btn primary wide" disabled={busy === 'save'} onClick={savePdf}>
            {busy === 'save' ? <Loader2 size={22} className="scan-doc-spin" /> : <FileText size={22} />}
            {busy === 'save' ? 'Đang tạo PDF…' : `Lưu PDF (${pages.length} trang)`}
          </button>
        </section>
      )}

      <section className="scan-doc-card">
        <div className="scan-doc-card-title">PDF đã lưu của tôi</div>
        {!saved.length && <p className="scan-doc-empty">Chưa có tài liệu scan nào. Bấm “Chụp trang” để bắt đầu.</p>}
        {saved.map((item) => (
          <div key={item.id} className="scan-doc-item">
            <span className="scan-doc-item-icon"><FileText size={22} /></span>
            <div className="scan-doc-item-main">
              <strong>{item.title}</strong>
              <small>{item.page_count} trang · {fmtSize(item.size_bytes)} · {fmtDate(item.created_at)}</small>
            </div>
            <button type="button" title="Xem PDF" onClick={() => setViewer(item)}><Eye size={19} /></button>
            <button type="button" title="Tải PDF về máy" onClick={() => downloadPdf(item)}><Download size={19} /></button>
            <button type="button" title="Xoá" className="danger" onClick={() => deletePdf(item)}><Trash2 size={19} /></button>
          </div>
        ))}
      </section>

      {cameraOpen && (
        <ScanCamera
          pageCount={pages.length}
          onCapture={addCaptured}
          onClose={() => setCameraOpen(false)}
          onFallback={() => {
            setCameraOpen(false)
            setErr('Không mở được camera trong app, chuyển sang camera của máy.')
            cameraRef.current?.click()
          }}
        />
      )}

      {editId && pages.find((p) => p.id === editId) && (
        <CornerEditor
          page={pages.find((p) => p.id === editId)}
          onClose={() => setEditId(null)}
          onSave={(corners) => {
            patch(editId, (x) => ({ ...x, corners }))
            setEditId(null)
          }}
        />
      )}

      <PdfPagesViewer
        file={viewer ? { name: `${viewer.title}.pdf`, url: pdfUrl(viewer, true), scanId: viewer.id } : null}
        isOpen={!!viewer}
        onClose={() => setViewer(null)}
      />
    </div>
  )
}
