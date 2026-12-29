import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Camera, ImagePlus, FileText, RotateCw, Trash2, ArrowUp, ArrowDown, Download, Eye, Loader2, Sparkles, Crop, X, Zap, Scan } from 'lucide-react'
import api, { apiErrorMessage, apiUrl } from '../services/api'
import PdfPagesViewer from '../components/PdfPagesViewer'
import PhosphorDuotoneIcon from '../components/PhosphorDuotoneIcon'
import { moveScanHandle, drawScanPreview, a4Frame, bindPreviewZoom } from './scanPreview'
import './ScanDocuments.css'

const MAX_PAGES = 30
const fmtSize = (n) => n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`
const fmtDate = (iso) => {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const p = (x) => String(x).padStart(2, '0')
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`
}

function encodePage(canvas, quality = 0.86) {
  return new Promise((resolve, reject) => canvas.toBlob(
    blob => blob ? resolve(blob) : reject(new Error('Không xử lý được ảnh trang')), 'image/jpeg', quality))
}

async function renderPage(page) {
  if (page.prepared) return page.prepared
  if (page.source && !page.corners) return encodePage(page.source)
  if (!page.corners && page.a4 && !page.enhance && page.rotation % 360 === 0) return page.file
  const bmp = page.source || await createImageBitmap(page.file)
  if (page.corners) {
    try {
      const canvas = document.createElement('canvas')
      drawScanPreview(bmp, canvas, page.corners, page)
      return encodePage(canvas)
    } finally { bmp.close?.() }
  }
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
  return encodePage(canvas)
}


// Keep a full frame for editing. Quick save crops the guide immediately.
function ScanCamera({ pageCount, onCapture, onClose, onNativePhoto }) {
  const videoRef = useRef(null)
  const streamRef = useRef(null)
  const [attempt, setAttempt] = useState(0)
  const [cameraError, setCameraError] = useState('')
  const nativeCamera = window.Capacitor?.Plugins?.ChatCamera
  const [hasTorch, setHasTorch] = useState(false)
  const [torch, setTorch] = useState(false)
  const [ready, setReady] = useState(false)
  const [capturing, setCapturing] = useState(false)
  const [error, setError] = useState('')

  const [frame, setFrame] = useState(null)
  const measure = useCallback(() => {
    const v = videoRef.current
    if (!v) return null
    const box = v.getBoundingClientRect()
    return a4Frame(v.videoWidth, v.videoHeight, box.width, box.height, window.innerWidth > window.innerHeight)
  }, [])

  useEffect(() => {
    const video = videoRef.current
    const update = () => setFrame(measure())
    const observer = new ResizeObserver(update)
    observer.observe(video)
    video.addEventListener('resize', update)
    window.addEventListener('resize', update)
    update()
    return () => {
      observer.disconnect()
      video.removeEventListener('resize', update)
      window.removeEventListener('resize', update)
    }
  }, [measure])

  async function capture(edit) {
    const video = videoRef.current
    if (capturing || !frame || !video?.videoWidth || video.readyState < 2) return
    const crop = measure()
    if (!crop || crop.w !== frame.w || crop.h !== frame.h) {
      setFrame(crop)
      return
    }
    setCapturing(true)
    setError('')
    try {
      const { sx, sy, sw, sh } = crop
      const vw = video.videoWidth, vh = video.videoHeight
      const guide = edit ? [
        {x:sx/vw, y:sy/vh}, {x:(sx+sw)/vw, y:sy/vh},
        {x:(sx+sw)/vw, y:(sy+sh)/vh}, {x:sx/vw, y:(sy+sh)/vh},
      ] : null
      const width = edit ? vw : sw, height = edit ? vh : sh
      const scale = Math.min(1, (edit ? 2200 : 1754) / Math.max(width,height))
      const canvas = document.createElement('canvas')
      canvas.width = Math.round(width * scale)
      canvas.height = Math.round(height * scale)
      canvas.getContext('2d').drawImage(video, edit ? 0 : sx, edit ? 0 : sy, width, height, 0, 0, canvas.width, canvas.height)
      // Keep pixels in memory until the user saves or files a draft.
      onCapture(canvas, guide, sw > sh)
    } catch {
      setError('Không chụp được ảnh. Vui lòng thử lại.')
      setCapturing(false)
    }
  }

  useEffect(() => {
    let dead = false
    const video = videoRef.current
    setReady(false)
    setCameraError('')
    setHasTorch(false)
    setTorch(false)
    setError('')
    async function start() {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error()
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
          audio: false,
        })
        if (dead) { stream.getTracks().forEach(track => track.stop()); return }
        streamRef.current = stream
        const track = stream.getVideoTracks()[0]
        try { setHasTorch(!!track?.getCapabilities?.().torch) } catch { /* unsupported */ }
        video.srcObject = stream
        await video.play()
      } catch (err) {
        if (dead) return
        streamRef.current?.getTracks().forEach(track => track.stop())
        video.srcObject = null
        setReady(false)
        setCameraError(err.name === 'NotAllowedError'
          ? 'Hãy cấp quyền camera cho ứng dụng rồi thử lại.'
          : 'Không mở được camera. Hãy đóng ứng dụng khác đang dùng camera rồi thử lại.')
      }
    }
    // A cancelled mount should not request camera access twice.
    queueMicrotask(() => { if (!dead) start() })
    return () => {
      dead = true
      streamRef.current?.getTracks().forEach(track => track.stop())
      streamRef.current = null
      video.srcObject = null
    }
  }, [attempt])

  async function useNativeCamera() {
    setCapturing(true)
    try {
      const photo = await nativeCamera.takePhoto()
      if (!photo || photo.cancelled) return
      if (!photo.data) throw new Error()
      const bytes = Uint8Array.from(atob(photo.data), c => c.charCodeAt(0))
      if (videoRef.current) onNativePhoto(new File([bytes], photo.name || 'scan.jpg', { type: 'image/jpeg' }))
    } catch {
      setCameraError('Không chụp được ảnh. Hãy kiểm tra quyền camera.')
    } finally { setCapturing(false) }
  }

  async function toggleTorch() {
    const track = streamRef.current?.getVideoTracks()[0]
    if (!track) return
    try {
      await track.applyConstraints({ advanced: [{ torch: !torch }] })
      setTorch(!torch)
    } catch { setHasTorch(false) }
  }

  return (
    <div className="scan-cam" role="dialog" aria-modal="true" aria-label="Camera scan tài liệu">
      <div className="scan-camera-frame">
        <video ref={videoRef} className="scan-cam-video" style={{ opacity: ready ? 1 : 0 }} playsInline muted onPlaying={() => { setFrame(measure()); setReady(true) }} />
        {!ready && <div className="scan-camera-pending" role="status">
          {cameraError ? <>
            <p>{cameraError}</p>
            <button type="button" disabled={capturing} onClick={() => setAttempt(n => n + 1)}>Thử lại</button>
            {nativeCamera?.takePhoto && <button type="button" disabled={capturing} onClick={useNativeCamera}>Dùng camera của máy</button>}
          </> : <Loader2 className="scan-doc-spin" size={32} />}
        </div>}
        {ready && frame && (
          <div className="scan-a4-guide" aria-hidden="true" style={{ width: frame.w, height: frame.h }}>
            <i /><i /><i /><i />
          </div>
        )}
      </div>
      <div className="scan-cam-top">
        <button type="button" className="scan-cam-icon-btn" title="Đóng camera" onClick={onClose}><X size={24} /></button>
        <div className="scan-cam-status">
          {cameraError ? 'Camera' : error || (ready ? 'Căn mép giấy theo viền A4' : 'Đang mở camera…')}
        </div>
        {hasTorch
          ? <button type="button" className={`scan-cam-icon-btn${torch ? ' on' : ''}`} title="Đèn flash" onClick={toggleTorch}><Zap size={22} /></button>
          : <span className="scan-cam-icon-spacer" />}
      </div>
      <div className="scan-cam-bottom">
        <span className="scan-counter" aria-live="polite">{pageCount ? `Đã thêm ${pageCount} trang` : 'A4'}</span>
        <button type="button" className="scan-cam-shutter" onClick={() => capture(true)}
          disabled={!ready || !frame || capturing} aria-label="Chụp để chỉnh khung">
          <span><Camera size={27} /></span>Chụp
        </button>
        <button type="button" className="scan-cam-done" onClick={() => capture(false)}
          disabled={!ready || !frame || capturing}><Download size={20} aria-hidden="true"/>Lưu nhanh</button>
      </div>
    </div>
  )
}

const DEFAULT_CORNERS = [
  { x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 },
]
function quadConvex(q) {
  let twiceArea = 0
  for (let e = 0; e < 4; e++) {
    const a = q[e], b = q[(e + 1) % 4], c = q[(e + 2) % 4]
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x)
    if (!(cross > 0)) return false
    twiceArea += a.x * b.y - a.y * b.x
  }
  return twiceArea >= 0.04
}
function CornerEditor({ page, count, onSave, onClose }) {
  const wrapRef = useRef(null)
  const imageRef = useRef(null)
  const previewRef = useRef(null)
  const [preview, setPreview] = useState(false)
  useEffect(() => {
    if (preview) return bindPreviewZoom(previewRef.current)
  }, [preview])
  const [warning, setWarning] = useState('')
  const [preparing, setPreparing] = useState(false)
  const encodedPreview = useRef(null)
  const attachFrame = useCallback(el => {
    if (el && page.source) el.replaceChildren(page.source)
  }, [page.source])

  async function commit(action) {
    if (preparing) return
    setPreparing(true)
    try {
      const prepared = preview ? await encodedPreview.current : null
      if (preview && !prepared) throw new Error()
      // Only drafts need a compressed original for re-editing later.
      const original = page.source && action !== 'save' ? await encodePage(page.source, 0.94) : null
      if (previewRef.current) onSave(corners, action, prepared, original)
    } catch {
      setWarning('Không tạo được ảnh A4. Hãy thử lại.')
      setPreparing(false)
    }
  }

  function showPreview() {
    try {
      drawScanPreview(page.source || imageRef.current, previewRef.current, corners, page)
      encodedPreview.current = encodePage(previewRef.current).catch(() => null)
      setWarning('')
      setPreview(true)
    } catch {
      setWarning('Không thể xem trước ảnh. Bạn vẫn có thể chỉnh góc và lưu PDF.')
    }
  }
  const dragRef = useRef(null)
  const [corners, setCorners] = useState(page.corners || DEFAULT_CORNERS)
  const [natural, setNatural] = useState(page.source ? { w: page.source.width, h: page.source.height } : null)
  const [box, setBox] = useState({ w: 0, h: 0 })
  const [dragging, setDragging] = useState(-1)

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
  const valid = !!disp && quadConvex(corners)

  function startDrag(e, idx) {
    e.preventDefault()
    if (dragRef.current) return
    e.currentTarget.setPointerCapture?.(e.pointerId)
    setWarning('')
    dragRef.current = { pointer: e.pointerId, idx, origin: corners, startX: e.clientX, startY: e.clientY }
    setDragging(idx)
  }
  function moveCorner(e) {
    const drag = dragRef.current
    if (!drag || drag.pointer !== e.pointerId || !disp) return
    setCorners(moveScanHandle(drag.origin, drag.idx, (e.clientX - drag.startX) / disp.w, (e.clientY - drag.startY) / disp.h))
  }
  function adjustKey(e, idx) {
    const step = e.shiftKey ? 0.02 : 0.005
    const delta = { ArrowLeft: [-step,0], ArrowRight: [step,0], ArrowUp: [0,-step], ArrowDown: [0,step] }[e.key]
    if (!delta) return
    e.preventDefault()
    setCorners(old => moveScanHandle(old, idx, ...delta))
  }
  function endDrag(e) {
    if (dragRef.current?.pointer !== e.pointerId) return
    dragRef.current = null
    setDragging(-1)
  }
  const dragPt = dragging >= 0 && dragging < 4 ? corners[dragging] : null
  const dragPx = dragPt ? toPx(dragPt) : null

  return (
    <div className="scan-corner" role="dialog" aria-modal="true" aria-label="Kéo góc giấy">
      <div className="scan-corner-top">
        <button type="button" className="scan-cam-icon-btn" title={preview ? "Chỉnh lại" : "Đóng"} disabled={preparing} onClick={preview ? () => setPreview(false) : page.source ? () => commit('close') : onClose}><X size={24} /></button>
        <div className="scan-corner-title">{preview ? 'A4 · Chụm hai ngón để thu phóng' : 'Kéo cạnh hoặc góc theo mép giấy'}</div>
        <span className="scan-cam-icon-spacer" />
      </div>
      <div className={preview ? "scan-corner-wrap zoomable" : "scan-corner-wrap"} ref={wrapRef}
        onPointerMove={moveCorner}
        onPointerUp={endDrag} onPointerCancel={endDrag} onLostPointerCapture={endDrag}>
        {page.source ? <div hidden={preview} ref={attachFrame} className="scan-frame-source" /> :
        <img hidden={preview} ref={imageRef} src={page.url} alt="Trang scan" draggable={false}
          onLoad={(e) => setNatural({ w: e.target.naturalWidth, h: e.target.naturalHeight })} />}
        <canvas hidden={!preview} ref={previewRef} className="scan-preview" />
        {disp && !preview && (
          <>
            <svg className="scan-corner-svg" style={{ left: disp.x, top: disp.y, width: disp.w, height: disp.h }}
              viewBox="0 0 100 100" preserveAspectRatio="none">
              <polygon points={corners.map((pt) => `${pt.x * 100},${pt.y * 100}`).join(' ')} />
            </svg>
            {corners.map((pt, i) => {
              const start = toPx(pt), end = toPx(corners[(i + 1) % 4])
              const dx = end.x - start.x, dy = end.y - start.y
              return <button key={i} type="button" aria-label={['Cạnh trên','Cạnh phải','Cạnh dưới','Cạnh trái'][i]}
                className={`scan-edge${dragging === i + 4 ? ' on' : ''}`}
                style={{ left: start.x, top: start.y, width: Math.hypot(dx, dy), transform: `rotate(${Math.atan2(dy, dx)}rad)` }}
                onKeyDown={e => adjustKey(e, i + 4)} onPointerDown={e => startDrag(e, i + 4)} />
            })}
            {corners.map((pt, i) => {
              const px = toPx(pt)
              return <button key={i} type="button" aria-label={`Góc ${i + 1}`}
                className={`scan-corner-handle${dragging === i ? ' on' : ''}`}
                style={{ left: px.x, top: px.y }}
                onKeyDown={e => adjustKey(e, i)} onPointerDown={e => startDrag(e, i)} />
            })}
            {dragPt && (
              <div className="scan-corner-loupe" style={{
                left: Math.max(8, Math.min(box.w - 124, dragPx.x - 58)),
                top: dragPx.y < 140 ? Math.max(8, box.h - 126) : dragPx.y - 140,
                backgroundImage: page.url ? `url(${page.url})` : undefined,
                backgroundSize: `${disp.w * 2.4}px ${disp.h * 2.4}px`,
                backgroundPosition: `${55 - dragPt.x * disp.w * 2.4}px ${55 - dragPt.y * disp.h * 2.4}px`,
                overflow: 'hidden',
              }}>
                {page.source && <canvas width={110} height={110} ref={el => {
                  if (!el) return
                  const w = disp.w * 2.4, h = disp.h * 2.4
                  const ctx = el.getContext('2d')
                  ctx.clearRect(0, 0, 110, 110)
                  ctx.drawImage(page.source, 55 - dragPt.x*w, 55 - dragPt.y*h, w, h)
                }} />}
              </div>
            )}
          </>
        )}
      </div>
      {disp && !valid && <div className="scan-corner-warn">Khung quá nhỏ hoặc bị chéo. Hãy kéo lại các góc.</div>}
      {warning && <div role="status" className="scan-corner-warn">{warning}</div>}
      <div className="scan-corner-bottom" style={{ gridTemplateColumns: `repeat(${2 + Number(!preview) + Number(count < MAX_PAGES)}, minmax(0,1fr))` }}>
        <button type="button" className="scan-corner-btn" disabled={!valid || preparing}
          onClick={preview ? () => setPreview(false) : showPreview}>{preview ? <Crop size={20}/> : <Eye size={20}/>}{preview ? 'Chỉnh lại' : 'Nắn A4'}</button>
        {!preview && <button type="button" className="scan-corner-btn" onClick={() => {
          setWarning('')
          setCorners(page.guide || DEFAULT_CORNERS)
        }}><Scan size={20}/> Đặt lại</button>}
        <button type="button" className="scan-corner-btn" disabled={!valid || preparing} onClick={() => commit()}><FileText size={20}/> Xếp trang</button>
        {count < MAX_PAGES && <button type="button" className="scan-corner-btn" disabled={!valid || preparing}
          onClick={() => commit('next')}><Camera size={20}/> Chụp tiếp</button>}
        <button type="button" className="scan-corner-btn primary" disabled={!valid || preparing}
          onClick={() => commit('save')}>
          <Download size={20} /> Lưu PDF ({count} trang)
        </button>
      </div>
    </div>
  )
}


export default function ScanDocuments() {
  const [pages, setPages] = useState([])
  const [title, setTitle] = useState('')
  const [saved, setSaved] = useState([])
  const [jobs, setJobs] = useState([])
  const queue = useRef({ active: 0, waiting: [] })
  const recent = useRef(null)
  const listVersion = useRef(0)
  const [viewer, setViewer] = useState(null)
  const [cameraOpen, setCameraOpen] = useState(false)
  const [capture, setCapture] = useState(null)
  const [editId, setEditId] = useState(null)
  const [err, setErr] = useState('')
  const galleryRef = useRef(null)

  const loadSaved = useCallback(async () => {
    const version = ++listVersion.current
    try {
      const res = await api.get('/scan-documents')
      if (version !== listVersion.current) return
      const rows = res.data?.data || []
      setSaved(old => [...old.filter(item => !rows.some(row => row.id === item.id)), ...rows].slice(0, 200))
    } catch (e) { setErr(apiErrorMessage(e)) }
  }, [])
  useEffect(() => { loadSaved() }, [loadSaved])
  const activePages = useRef([])
  useEffect(() => { activePages.current = pages }, [pages])
  useEffect(() => () => activePages.current.forEach(p => URL.revokeObjectURL(p.url)), [])

  function addFiles(fileList) {
    const imgs = [...fileList].filter(f => f.type.startsWith('image/'))
    if (!imgs.length) return
    const added = imgs.slice(0, MAX_PAGES - pages.length).map(file => ({
      id: `${Date.now()}-${Math.random()}`, file, url: URL.createObjectURL(file),
      rotation: 0, enhance: true, corners: null,
    }))
    setPages(old => [...old, ...added])
    setErr(added.length < imgs.length ? `Chỉ nhận tối đa ${MAX_PAGES} trang.` : '')
    if (added.length === 1 && imgs.length === 1) setEditId(added[0].id)
  }
  function addCaptured(source, guide, landscape) {
    const page = {
      id: `${Date.now()}-${Math.random()}`, source,
      rotation: 0, enhance: false, corners: guide, guide, landscape, a4: true,
    }
    setErr('')
    setCameraOpen(false)
    if (guide) setCapture(page)
    else savePdf([...pages, page])
  }
  const patch = (id, fn) => setPages((old) => old.map((p) => p.id === id ? fn(p) : p))
  const remove = (id) => setPages((old) => { const p = old.find((x) => x.id === id); if (p) URL.revokeObjectURL(p.url); return old.filter((x) => x.id !== id) })
  const move = (idx, dir) => setPages((old) => {
    const next = [...old]; const j = idx + dir
    if (j < 0 || j >= next.length) return old
    ;[next[idx], next[j]] = [next[j], next[idx]]; return next
  })

  function savePdf(batch) {
    if (!batch.length) return
    const captured = new Date()
    const job = {
      key: batch[0].id, batch,
      title: title.trim() || `Scan ${fmtDate(captured.toISOString())}:${String(captured.getSeconds()).padStart(2, '0')}`,
      status: 'Đang chuẩn bị ảnh',
    }
    setJobs(old => [job, ...old])
    setPages([])
    setTitle('')
    setErr('')
    // The queue owns File objects, not the draft's temporary URLs.
    batch.forEach(p => { if (p.url) URL.revokeObjectURL(p.url) })
    enqueue(job)
  }

  function enqueue(job) {
    const pool = queue.current
    setJobs(old => old.map(j => j.key === job.key ? { ...j, status: pool.active >= 2 ? 'Đang chờ gửi' : 'Đang chuẩn bị ảnh', error: '' } : j))
    // Allow the next scan to finish even if one upload is on a slow link.
    function run() {
      pool.active++
      upload(job).finally(() => {
        pool.active--
        pool.waiting.shift()?.()
      })
    }
    if (pool.active < 2) run()
    else pool.waiting.push(run)
  }

  async function upload(job) {
    const { batch } = job
    try {
      // Give the editor a chance to close before a synchronous perspective warp.
      if (batch.some(p => p.source && p.corners && !p.prepared)) {
        await new Promise(resolve => setTimeout(resolve, 0))
      }
      const form = new FormData()
      form.append('title', job.title)
      const files = []
      for (let i = 0; i < batch.length; i++) {
        const jpeg = job.localFiles?.[i] || await renderPage(batch[i])
        files.push(jpeg)
        form.append('files', jpeg, `trang-${i + 1}.jpg`)
        form.append('autocrop', '0')
        form.append('corners', '')
      }
      const update = changes => setJobs(old => old.map(j => j.key === job.key ? { ...j, ...changes } : j))
      // Release full-resolution sources while the network request is pending.
      const ready = files.map((prepared, i) => ({ id: batch[i].id, prepared }))
      update({ batch: ready, localFiles: files, status: 'Đang gửi ảnh' })
      const res = await api.post('/scan-documents', form, {
        timeout: 120000,
        headers: { 'Content-Type': 'multipart/form-data' },
        onUploadProgress: ({ loaded, total }) => {
          if (total) update({ status: loaded >= total ? 'Đang tạo PDF' : `Đang gửi ${Math.floor(loaded * 100 / total)}%` })
        },
      })
      const item = res.data?.data
      if (!item?.id) throw new Error('Chưa có xác nhận lưu PDF.')
      // Only keep the latest local preview in memory, not every saved PDF.
      recent.current = { id: item.id, files }
      setSaved(old => [item, ...old.filter(x => x.id !== item.id)].sort((a, b) => b.id - a.id).slice(0, 200))
      setJobs(old => old.filter(j => j.key !== job.key))
      setViewer(current => current?.key === job.key ? { ...current, id: item.id, title: item.title } : current)
    } catch (e) {
      setJobs(old => old.map(j => j.key === job.key ? { ...j, error: apiErrorMessage(e) || 'Không lưu được PDF' } : j))
    }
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

  const viewerFile = useMemo(() => viewer ? {
    name: viewer.id ? `${viewer.title}.pdf` : 'Xem trước bản scan',
    url: viewer.id ? pdfUrl(viewer, true) : null,
    scanId: viewer.id,
    localFiles: viewer.localFiles,
  } : null, [viewer])

  function downloadPdf(item) {
    const url = pdfUrl(item, true)
    if (window.Capacitor?.isNativePlatform?.()) { window.open(url, '_system'); return }
    const a = document.createElement('a')
    a.href = url; a.download = `${item.title}.pdf`; a.rel = 'noopener'
    document.body.appendChild(a); a.click(); a.remove()
  }

  async function deletePdf(item) {
    if (!window.confirm(`Xoá PDF "${item.title}"?`)) return
    try {
      await api.delete(`/scan-documents/${item.id}`)
      if (recent.current?.id === item.id) recent.current = null
      setSaved(old => old.filter(row => row.id !== item.id))
    }
    catch (e) { setErr(apiErrorMessage(e)) }
  }

  return (
    <div className="scan-doc">
      <fieldset className="scan-inputs">
      <div className="scan-start">
      <div className="scan-doc-head">
        <span className="scan-doc-head-icon"><PhosphorDuotoneIcon name="scanDocuments" size={34} /></span>
        <div>
          <h1>Scan tài liệu</h1>
          <p>Chụp, chỉnh viền rồi nắn phẳng thành PDF A4.</p>
        </div>
      </div>

      <div className="scan-doc-actions">
        <button type="button" className="scan-doc-btn primary" disabled={pages.length >= MAX_PAGES} onClick={() => setCameraOpen(true)}>
          <Camera size={22} /> Bắt đầu Scans
        </button>
        <button type="button" className="scan-doc-btn" disabled={pages.length >= MAX_PAGES} onClick={() => galleryRef.current?.click()}>
          <ImagePlus size={22} /> Chọn ảnh
        </button>
        <input ref={galleryRef} type="file" accept="image/*" multiple hidden
          onChange={(e) => { addFiles(e.target.files); e.target.value = '' }} />
      </div>

      </div>
      {jobs.map(job => <div key={job.key} className="scan-job">
        <div role="status">
          <strong>{job.title}</strong>
          <small>{job.error || `${job.status} · ${job.batch.length} trang`}</small>
        </div>
        {job.localFiles && <button type="button" onClick={() => setViewer(job)}><Eye size={18}/> Xem</button>}
        {job.error ? <>
          <button type="button" onClick={() => enqueue(job)}>Thử lại</button>
          <button type="button" aria-label="Bỏ bản chưa lưu" onClick={() => {
            if (window.confirm('Bỏ bản scan chưa lưu này?')) setJobs(old => old.filter(j => j.key !== job.key))
          }}><Trash2 size={18}/></button>
        </> : <Loader2 className="scan-doc-spin" size={20}/>}
      </div>)}
      {err && <div role="alert" className="scan-doc-alert err">{err}</div>}

      {pages.length > 0 && (
        <section className="scan-doc-card">
          <div className="scan-doc-card-title">Bản nháp ({pages.length}/{MAX_PAGES})</div>
          <div className="scan-doc-grid">
            {pages.map((p, i) => (
              <div key={p.id} className="scan-doc-page">
                <button type="button" className="scan-open-page" onClick={() => setEditId(p.id)}>
                  <img src={p.url} alt={`Chỉnh trang ${i + 1}`}
                  style={{ transform: `rotate(${p.rotation}deg)`, filter: p.enhance ? 'grayscale(35%) contrast(1.18)' : 'none' }} />
                </button>
                <span className="scan-doc-page-no">{i + 1}</span>
                {p.corners && <span className="scan-doc-crop-badge">Đã chỉnh khung</span>}
                <div className="scan-doc-page-tools">
                  <button type="button" title="Xoay" onClick={() => patch(p.id, (x) => ({ ...x, prepared: null, rotation: x.rotation + 90 }))}><RotateCw size={16} /></button>
                  <button type="button" title="Tăng nét" className={p.enhance ? 'on' : ''}
                    onClick={() => patch(p.id, (x) => ({ ...x, prepared: null, enhance: !x.enhance }))}><Sparkles size={16} /></button>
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
          <button type="button" className="scan-doc-btn primary wide" onClick={() => savePdf(pages)}>
            <FileText size={22} />
            Lưu PDF ({pages.length} trang)
          </button>
        </section>
      )}

      </fieldset>
      <section className="scan-doc-card">
        <h2 className="scan-doc-card-title">PDF đã lưu <span>{saved.length}</span></h2>
        {!saved.length && <div className="scan-doc-empty"><FileText size={30} aria-hidden="true"/>Chưa có PDF nào</div>}
        {saved.map((item) => (
          <div key={item.id} className="scan-doc-item">
            <button type="button" className="scan-doc-item-main" aria-label={`Xem PDF ${item.title}`} onClick={() => setViewer(recent.current?.id === item.id ? { ...item, localFiles: recent.current.files } : item)}>
              <span className="scan-doc-item-icon" aria-hidden="true">PDF</span>
              <strong>{item.title}</strong>
              <small>{item.page_count} trang · {fmtSize(item.size_bytes)} · {fmtDate(item.created_at)}</small>
            </button>

            <button type="button" title="Tải PDF về máy" aria-label={`Tải ${item.title}`} onClick={() => downloadPdf(item)}><Download size={19} /></button>
            <button type="button" title="Xoá" aria-label={`Xoá ${item.title}`} className="danger" onClick={() => deletePdf(item)}><Trash2 size={19} /></button>
          </div>
        ))}
      </section>

      {cameraOpen && (
        <ScanCamera
          pageCount={pages.length}
          onCapture={addCaptured}
          onClose={() => setCameraOpen(false)}
          onNativePhoto={file => { setCameraOpen(false); addFiles([file]) }}
        />
      )}

      {!cameraOpen && (capture || pages.some(p => p.id === editId)) && (
        <CornerEditor
          page={capture || pages.find((p) => p.id === editId)}
          onClose={() => setEditId(null)}
          count={pages.length + Number(!!capture)}
          onSave={(corners, action, prepared, original) => {
            const batch = capture ? [...pages, {
              ...capture, corners: action === 'close' ? capture.guide : corners, prepared,
              ...(original && { file: original, url: URL.createObjectURL(original), source: null }),
            }] : pages.map(p => p.id === editId ? { ...p, corners, prepared } : p)
            setCapture(null)
            setPages(batch)
            setEditId(null)
            if (action === 'next') setCameraOpen(true)
            if (action === 'save') savePdf(batch)
          }}
        />
      )}

      <PdfPagesViewer
        file={viewerFile}
        isOpen={!!viewer}
        onClose={() => setViewer(null)}
      />
    </div>
  )
}
