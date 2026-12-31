import React, { useCallback, useEffect, useRef, useState } from 'react'
import { ScanFace, Video, Upload, RotateCcw, Check, LogIn, LogOut } from 'lucide-react'
import {
  faceAttendanceCheck,
  getMyFaceTemplate,
  selfEnrollFace,
} from '../services/api'
import FaceCamera, { faceCameraOptions, ENROLL_STEPS } from './FaceCamera'

function fmtTime(iso) {
  if (!iso) return '--:--:--'
  try {
    return new Date(iso).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
  } catch {
    return '--:--:--'
  }
}
function fmtDate(iso) {
  if (!iso) return '--/--/----'
  try {
    return new Date(iso).toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric' })
  } catch {
    return '--/--/----'
  }
}

// Cập nhật dữ liệu chuẩn như app ngân hàng nhưng CHẬM (29/12: nhịp 1 giây/bước
// khiến người dùng quay theo không kịp, khung trích đúng lúc đang chuyển động
// nên mờ): mỗi bước có nhịp quay chậm rồi nhịp GIỮ YÊN, máy chỉ chụp khi mặt
// đã ổn định và chọn khung nét nhất trong nhịp giữ yên; khung mờ bị chụp lại
// tại bước đó, không gửi đi.
// Nhịp mỗi bước: quay chậm ~1,4s rồi giữ yên tối thiểu ~1,6s để chụp;
// còn mờ/chuyển động thì giữ yên thêm, tối đa ~4,2s/bước rồi chụp lại bước.
const ENROLL_MOVE_MS = 1600
const ENROLL_HOLD_MIN_MS = 1600
const ENROLL_HOLD_MAX_MS = 4200
const ENROLL_SAMPLE_MS = 200
// Ngưỡng độ nét (phương sai Laplacian vùng giữa khung, ảnh thu 160px) và
// chuyển động (sai khác xám trung bình giữa 2 khung liên tiếp). Ngưỡng nét
// cố ý thấp: chỉ loại khung mờ rõ, không chặn oan nơi ánh sáng yếu.
const ENROLL_SHARP_MIN = 28
const ENROLL_SHARP_FLOOR = 12
const ENROLL_MOTION_MAX = 3.2

function grayThumb(source, w, h) {
  const c = document.createElement('canvas')
  c.width = w; c.height = h
  const ctx = c.getContext('2d', { willReadFrequently: true })
  ctx.drawImage(source, 0, 0, w, h)
  const d = ctx.getImageData(0, 0, w, h).data
  const g = new Float32Array(w * h)
  for (let i = 0; i < w * h; i += 1) g[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]
  return g
}
// Độ nét: phương sai Laplacian vùng giữa khung (nơi có khuôn mặt).
function frameSharpness(source) {
  try {
    const w = 160; const h = 120
    const g = grayThumb(source, w, h)
    let sum = 0; let sum2 = 0; let n = 0
    for (let y = Math.floor(h * 0.15); y < h * 0.85; y += 1) {
      for (let x = Math.floor(w * 0.2); x < w * 0.8; x += 1) {
        const i = y * w + x
        const lap = 4 * g[i] - g[i - 1] - g[i + 1] - g[i - w] - g[i + w]
        sum += lap; sum2 += lap * lap; n += 1
      }
    }
    if (!n) return 0
    const mean = sum / n
    return sum2 / n - mean * mean
  } catch { return 0 }
}
function frameMotion(a, b) {
  if (!a || !b || a.length !== b.length) return Infinity
  let sum = 0
  for (let i = 0; i < a.length; i += 1) sum += Math.abs(a[i] - b[i])
  return sum / a.length
}

// MỘT chức năng chấm công duy nhất: nhận diện khuôn mặt + lấy toạ độ.
// Một lượt bấm: lấy toạ độ mới nhất + chụp mặt gửi backend; backend nhận
// diện 1:N, tự xác định IN/OUT, ghi bản ghi mặt+toạ độ và đồng bộ
// phiên GPS. Nhân viên chỉ thấy popup thành công (IN/OUT, vị trí văn
// phòng, ngày, giờ); chi tiết điểm/toạ độ/khoảng cách chỉ quản trị viên xem
// trong tab Cài đặt xác thực của module.
export default function FaceCheckCard({ userLocation, refreshLocation, onDone, showToast, belowViewport = null, autoCreate = false }) {
  const videoRef = useRef(null)
  const viewportRef = useRef(null)
  const streamRef = useRef(null)
  const [cameraOn, setCameraOn] = useState(false)
  const [busy, setBusy] = useState('')
  const [status, setStatus] = useState('')
  const [statusErr, setStatusErr] = useState(false)
  const [success, setSuccess] = useState(null)
  const [enrollForm, setEnrollForm] = useState({ code: '', name: '', consent: false, replace: false })
  const [enrollCount, setEnrollCount] = useState(0)
  const [enrollImages, setEnrollImages] = useState([])
  const [enrollStep, setEnrollStep] = useState(-1)
  const [enrollPhase, setEnrollPhase] = useState('') // move|hold|retry
  const [recording, setRecording] = useState(false)
  const [hasTemplate, setHasTemplate] = useState(null)
  const [templateStatus, setTemplateStatus] = useState(null) // approved|pending|rejected|none
  const [rejectNote, setRejectNote] = useState('')
  const [showCreatePopup, setShowCreatePopup] = useState(false)
  const [selfEnrollOpen, setSelfEnrollOpen] = useState(false)
  // Trạng thái mẫu phải TƯƠI: quản trị viên duyệt xong là chấm được ngay,
  // không kẹt trạng thái 'pending' nạp lúc mở màn hình.
  const refreshTemplateStatus = useCallback(async () => {
    const res = await getMyFaceTemplate()
    const has = res?.data?.has_template
    const st = res?.data?.status || (has === true ? 'approved' : has === false ? 'none' : null)
    setHasTemplate(typeof has === 'boolean' ? has : null)
    setTemplateStatus(st)
    if (st === 'approved') { setSelfEnrollOpen(false); setShowCreatePopup(false) }
    if (st === 'rejected') setRejectNote(res?.data?.request?.note || '')
    return { has, st }
  }, [])

  // Chưa có mẫu: popup nhắc + tutorial tạo mẫu (như tour Phiếu lương).
  // Từ popup ở Dashboard (?face=create) thì mở thẳng phần tạo mẫu.
  useEffect(() => {
    let alive = true
    refreshTemplateStatus()
      .then(({ has, st }) => {
        if (!alive) return
        // Đang chờ quản trị viên duyệt: không popup tạo mẫu nữa.
        if (has === false && st !== 'pending') {
          if (autoCreate) setSelfEnrollOpen(true)
          else setShowCreatePopup(true)
        }
      })
      .catch(() => { /* không rõ trạng thái mẫu thì không popup */ })
    // Đang chờ duyệt thì tự làm mới: duyệt xong nút lấy mẫu tự ẩn,
    // chấm IN/OUT được ngay không cần đóng/mở lại app.
    const timer = setInterval(() => { refreshTemplateStatus().catch(() => {}) }, 20000)
    const onVisible = () => { if (!document.hidden) refreshTemplateStatus().catch(() => {}) }
    document.addEventListener('visibilitychange', onVisible)
    return () => { alive = false; clearInterval(timer); document.removeEventListener('visibilitychange', onVisible) }
  }, [autoCreate, refreshTemplateStatus])

  // Mở tạo mẫu là đưa khung camera lên đầu màn hình: hướng dẫn nằm
  // ngay trên khung, nút thao tác ngay dưới khung, client không phải
  // cuộn xuống tìm từng bước như trước.
  useEffect(() => {
    if (!selfEnrollOpen) return undefined
    const t = setTimeout(() => {
      viewportRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }, 60)
    return () => clearTimeout(t)
  }, [selfEnrollOpen])

  const stopCamera = useCallback(() => {
    streamRef.current?.getTracks?.().forEach((t) => t.stop())
    streamRef.current = null
    if (videoRef.current) videoRef.current.srcObject = null
    setCameraOn(false)
  }, [])

  useEffect(() => () => stopCamera(), [stopCamera])

  const startCamera = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia(faceCameraOptions)
      if (!videoRef.current) {
        stream.getTracks().forEach(track => track.stop())
        return false
      }
      streamRef.current = stream
      if (videoRef.current) {
        videoRef.current.srcObject = stream
        await videoRef.current.play()
      }
      setCameraOn(true)
      setStatus('')
      setStatusErr(false)
      return true
    } catch (_) {
      setStatus('Không mở được camera. Kiểm tra quyền Camera của app rồi thử lại.')
      setStatusErr(true)
      return false
    }
  }

  // Camera tự mở khi vào trang: nhân viên chỉ nhìn khung và bấm một nút.
  useEffect(() => { startCamera() }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const captureCanvas = () => {
    const video = videoRef.current
    if (!video || !video.videoWidth) return null
    const scale = Math.min(1, 640 / video.videoWidth)
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(video.videoWidth * scale)
    canvas.height = Math.round(video.videoHeight * scale)
    canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height)
    return canvas
  }
  const captureFrame = () => {
    const canvas = captureCanvas()
    return canvas ? canvas.toDataURL('image/jpeg', 0.88).split(',')[1] : null
  }

  // Một nút duy nhất, SONG SONG: bấm là lấy fix GPS tươi (maximumAge 0)
  // tại nơi quét mặt đồng thời chụp khung mặt; không dùng toạ độ cũ.
  // Backend ghi mặt + mở/đóng phiên GPS cùng thời điểm, cùng toạ độ quét.
  // Đóng popup mới reload trạng thái + chạy lại camera: lúc popup hiện
  // không re-render toàn trang, không vẽ video/scanline phía sau -> hết lag.
  const closeSuccess = () => {
    setSuccess(null)
    videoRef.current?.play?.().catch(() => {})
    onDone?.()
  }

  const handleCheck = async () => {
    let st = templateStatus
    let has = hasTemplate
    try {
      const fresh = await refreshTemplateStatus()
      st = fresh.st
      has = fresh.has
    } catch (_) { /* giữ trạng thái đang có */ }
    if (st === 'pending') {
      setStatus('Bạn có thể chấm công sau khi dữ liệu được duyệt.')
      setStatusErr(true)
      return
    }
    if (has === false && st !== 'approved') { setShowCreatePopup(true); return }
    setBusy('check')
    setStatus('Đang quét mặt + lấy toạ độ GPS tại nơi quét...')
    setStatusErr(false)
    try {
      if (!cameraOn && !(await startCamera())) return
      // Toạ độ tại nơi quét, không chờ lag: watch GPS đang chạy sẵn, fix
      // mới <=15 giây là toạ độ ngay tại chỗ quét -> dùng ngay. Fix cũ hơn
      // mới lấy tươi (maximumAge 0) song song lúc chụp mặt, không dùng cũ.
      const watchAge = userLocation?.timestamp ? Date.now() - userLocation.timestamp : Infinity
      const watchPos = userLocation
        && Number.isFinite(userLocation.latitude)
        && Number.isFinite(userLocation.longitude)
        && watchAge >= 0 && watchAge <= 15000
        ? userLocation
        : null
      const gpsPromise = watchPos
        ? Promise.resolve(watchPos)
        : refreshLocation
          ? refreshLocation({ timeout: 15000, maximumAge: 0 })
          : Promise.resolve(null)
      // Chụp ngay, bỏ delay cố định; camera vừa mở chưa có khung mới chờ.
      let image = captureFrame()
      for (let i = 0; !image && i < 14; i += 1) {
        await new Promise((r) => setTimeout(r, 50))
        image = captureFrame()
      }
      const capturedAt = new Date()
      if (!image) {
        gpsPromise.catch(() => {})
        setStatus('Chưa lấy được khung hình. Nhìn vào khung rồi bấm lại.')
        setStatusErr(true)
        return
      }
      const pos = await gpsPromise.catch(() => null)
      if (!pos) {
        setStatus('Chưa lấy được toạ độ GPS tại nơi quét. Bật GPS, chờ tín hiệu rồi quét lại — không chấm bằng toạ độ cũ.')
        setStatusErr(true)
        return
      }
      const gpsAt = pos.timestamp ? new Date(pos.timestamp) : new Date()
      if (Math.abs(capturedAt - gpsAt) > 60000) {
        setStatus('Toạ độ GPS không cùng thời điểm quét mặt. Chờ GPS ổn định rồi quét lại.')
        setStatusErr(true)
        return
      }
      const res = await faceAttendanceCheck({
        action: 'auto',
        image,
        latitude: pos.latitude,
        longitude: pos.longitude,
        accuracy: pos.accuracy ?? null,
        captured_at: capturedAt.toISOString(),
        gps_captured_at: gpsAt.toISOString(),
      })
      const d = res?.data || {}
      if (d.gps_synced) {
        // Popup thành công gọn: icon IN/OUT + vị trí văn phòng + ngày +
        // giờ, không tiêu đề. Tạm dừng video phía sau cho popup mượt;
        // reload trạng thái để lúc đóng popup (closeSuccess).
        setStatus('')
        setStatusErr(false)
        videoRef.current?.pause?.()
        setSuccess({
          action: d.action === 'out' ? 'OUT' : 'IN',
          officeName: d.in_radius && d.office_name ? d.office_name : 'Hiện trường',
          eventAt: d.event_at || capturedAt.toISOString(),
        })
      } else {
        setStatus('Đã ghi khuôn mặt nhưng chưa đồng bộ được GPS. Báo quản trị kiểm tra trong Cài đặt module.')
        setStatusErr(true)
        onDone?.()
      }
    } catch (err) {
      const msg = err?.response?.data?.detail || 'Không chấm được khuôn mặt. Thử lại.'
      setStatus(msg)
      setStatusErr(true)
      showToast?.(msg, 'error')
    } finally {
      setBusy('')
    }
  }

  // Trích 5 khung hình đều nhau từ video (quay trực tiếp hoặc file có sẵn).
  const extractFrames = (blob) => new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob)
    const video = document.createElement('video')
    video.muted = true
    video.playsInline = true
    video.preload = 'auto'
    const cleanup = () => URL.revokeObjectURL(url)
    video.onerror = () => { cleanup(); reject(new Error('Không đọc được video')) }
    video.onloadedmetadata = async () => {
      try {
        let duration = video.duration
        if (!Number.isFinite(duration) || duration <= 0) {
          // WebM quay trực tiếp hay báo Infinity: tua xa để trình duyệt dò độ dài.
          await new Promise((res) => {
            const onSeek = () => { video.removeEventListener('seeked', onSeek); res() }
            video.addEventListener('seeked', onSeek)
            video.currentTime = 1e7
            setTimeout(res, 2500)
          })
          duration = video.duration
        }
        if (!Number.isFinite(duration) || duration < 1) throw new Error('Video quá ngắn, quay chậm lại khoảng 16 giây theo 5 bước')
        const frames = []
        for (let i = 0; i < 5; i += 1) {
          // Không lấy khung giữa đoạn (đúng lúc đang quay mặt -> mờ): dò
          // 5 mốc trong đoạn, chọn khung NÉT NHẤT của đoạn đó.
          let best = null
          for (const frac of [0.3, 0.45, 0.6, 0.75, 0.9]) {
            const t = (duration * (i + frac)) / 5
            await new Promise((res) => {
              const onSeek = () => { video.removeEventListener('seeked', onSeek); res() }
              video.addEventListener('seeked', onSeek)
              video.currentTime = t
              setTimeout(res, 3000)
            })
            const scale = Math.min(1, 640 / (video.videoWidth || 640))
            const canvas = document.createElement('canvas')
            canvas.width = Math.round((video.videoWidth || 640) * scale)
            canvas.height = Math.round((video.videoHeight || 480) * scale)
            canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height)
            const sharp = frameSharpness(canvas)
            if (!best || sharp > best.sharp) best = { sharp, img: canvas.toDataURL('image/jpeg', 0.88).split(',')[1] }
          }
          frames.push(best.img)
          setEnrollCount(i + 1)
          setStatus(`Đang trích khung xác thực ${i + 1}/5 từ video...`)
          setStatusErr(false)
        }
        cleanup()
        resolve(frames)
      } catch (e) {
        cleanup()
        reject(e)
      }
    }
    video.src = url
  })

  // Chụp chậm 5 bước: quay chậm -> giữ yên -> chỉ chụp khi mặt ổn định,
  // chọn khung nét nhất trong nhịp giữ yên. Còn mờ thì giữ yên thêm/chụp
  // lại đúng bước đó, không gửi khung mờ đi duyệt.
  const captureGuidedStep = async (i) => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      setEnrollStep(i)
      setEnrollPhase(attempt ? 'retry' : 'move')
      setStatus(attempt
        ? `Bước ${i + 1}/5 còn mờ — quay chậm lại: ${ENROLL_STEPS[i]}, rồi giữ yên`
        : `Bước ${i + 1}/5: ${ENROLL_STEPS[i]} — quay chậm, chưa cần giữ yên vội`)
      setStatusErr(false)
      await new Promise((r) => setTimeout(r, ENROLL_MOVE_MS))
      setEnrollPhase('hold')
      setStatus(`Bước ${i + 1}/5: giữ yên — đang chờ mặt ổn định để chụp khung nét...`)
      const started = Date.now()
      let prevThumb = null
      let best = null
      let stableCount = 0
      while (Date.now() - started < ENROLL_HOLD_MAX_MS) {
        const canvas = captureCanvas()
        if (canvas) {
          const thumb = grayThumb(canvas, 64, 48)
          const motion = frameMotion(prevThumb, thumb)
          prevThumb = thumb
          const sharp = frameSharpness(canvas)
          if (motion <= ENROLL_MOTION_MAX) {
            stableCount += 1
            if (!best || sharp > best.sharp) {
              best = { sharp, img: canvas.toDataURL('image/jpeg', 0.88).split(',')[1] }
            }
          } else {
            stableCount = 0
          }
          const heldMs = Date.now() - started
          if (heldMs >= ENROLL_HOLD_MIN_MS && stableCount >= 3 && best && best.sharp >= ENROLL_SHARP_MIN) {
            return best.img
          }
          if (heldMs >= ENROLL_HOLD_MIN_MS && (!best || best.sharp < ENROLL_SHARP_MIN)) {
            setStatus(`Bước ${i + 1}/5: ảnh còn mờ — giữ yên, đủ sáng, mặt trọn trong khung oval...`)
          }
        }
        await new Promise((r) => setTimeout(r, ENROLL_SAMPLE_MS))
      }
      // Hết nhịp giữ yên: khung nét nhất đủ dùng thì nhận, mờ rõ thì
      // chụp lại bước này một lần; lần hai vẫn mờ rõ thì dừng, không gửi.
      if (best && best.sharp >= ENROLL_SHARP_FLOOR) return best.img
      if (attempt === 1) {
        throw new Error(`Bước ${i + 1}/5 vẫn mờ. Ra chỗ đủ sáng, lau camera, giữ điện thoại yên rồi quay chậm lại từ đầu.`)
      }
    }
    throw new Error('Chưa chụp được khung xác thực')
  }

  const recordEnrollVideo = async () => {
    if (!cameraOn && !(await startCamera())) return
    viewportRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    setEnrollImages([])
    setEnrollCount(0)
    setRecording(true)
    setBusy('record')
    try {
      const frames = []
      for (let i = 0; i < ENROLL_STEPS.length; i += 1) {
        frames.push(await captureGuidedStep(i))
        setEnrollCount(i + 1)
        try { navigator.vibrate?.(15) } catch { /* rung chỉ là phụ */ }
      }
      setEnrollImages(frames)
      setStatus('Đã chụp đủ 5 khung nét. Kiểm tra ảnh xem trước, đúng người thì gửi dữ liệu chờ duyệt.')
      setStatusErr(false)
    } catch (err) {
      setStatus(err?.message || 'Không chụp được khung xác thực. Thử lại.')
      setStatusErr(true)
    } finally {
      setRecording(false)
      setEnrollStep(-1)
      setEnrollPhase('')
      setBusy('')
      setEnrollCount(0)
    }
  }

  const handleEnrollFile = async (file) => {
    if (!file) return
    setBusy('record')
    setEnrollImages([])
    try {
      const frames = await extractFrames(file)
      setEnrollImages(frames)
      setStatus('Đã trích đủ 5 khung nét nhất từ video. Kiểm tra ảnh xem trước, đúng người thì bấm Lưu dữ liệu xác thực.')
      setStatusErr(false)
    } catch (err) {
      setStatus(err?.message || 'Không trích được khung từ video này.')
      setStatusErr(true)
    } finally {
      setBusy('')
      setEnrollCount(0)
    }
  }

  const handleSelfEnroll = async () => {
    if (!enrollForm.consent) {
      showToast?.('Tích đồng ý cập nhật dữ liệu xác thực khuôn mặt của chính bạn trước khi gửi', 'error')
      return
    }
    if (enrollImages.length !== 5) return
    setBusy('enroll')
    setEnrollCount(0)
    try {
      await selfEnrollFace({ consent: true, images: enrollImages })
      setTemplateStatus('pending')
      setSelfEnrollOpen(false)
      setShowCreatePopup(false)
      setEnrollImages([])
      setStatus('Đã gửi dữ liệu xác thực. Vui lòng chờ duyệt.')
      setStatusErr(false)
      showToast?.('Đã gửi dữ liệu xác thực, chờ quản trị viên duyệt')
    } catch (err) {
      const msg = err?.response?.data?.detail || err?.message || 'Không gửi được dữ liệu xác thực'
      setStatus(msg)
      setStatusErr(true)
      showToast?.(msg, 'error')
    } finally {
      setBusy('')
      setEnrollCount(0)
    }
  }

  // Hướng dẫn tạo mẫu hiển thị NGAY TRÊN khung camera (overlay):
  // trước khi quay là điều kiện chuẩn, đang quay là bước góc mặt hiện
  // tại + chấm tiến trình, đủ 5 khung là nhắc kiểm tra/gửi dữ liệu.
  const creatingTemplate = selfEnrollOpen
  const guideOverlayText = recording && enrollStep >= 0
    ? enrollPhase === 'hold'
      ? `Bước ${enrollStep + 1}/5 · Giữ yên`
      : enrollPhase === 'retry'
        ? `Bước ${enrollStep + 1}/5 · Mờ, thử lại`
        : `Bước ${enrollStep + 1}/5 · ${['Nhìn thẳng', 'Quay trái', 'Quay phải', 'Ngẩng nhẹ', 'Cúi nhẹ'][enrollStep]}`
    : busy === 'record'
      ? 'Đang trích 5 khung…'
    : enrollImages.length === 5
        ? 'Kiểm tra 5 ảnh rồi gửi'
        : 'Đủ sáng · mặt trong khung oval'

  return (
    <section className={`face-card ${selfEnrollOpen ? 'is-self-enroll-open' : ''}`} aria-label="Chấm công">
      <div className="face-body">
      <FaceCamera {...{ videoRef, viewportRef, cameraOn, busy, success, creatingTemplate,
        recording, enrollStep, enrollPhase, enrollImages, guideOverlayText }} />
      <div className="face-side">
      {!selfEnrollOpen && <>
      <button type="button" className="face-one-btn" disabled={Boolean(busy)} onClick={handleCheck}>
        <ScanFace size={19} />
        {busy === 'check' ? 'Đang lấy toạ độ + nhận diện...' : 'Chấm công IN/OUT'}
      </button>

      {/* Nút lấy mẫu NGAY DƯỚI nút chấm công; mẫu đã được quản trị viên duyệt
          thì ẩn hẳn. Chưa có mẫu / bị không duyệt: bấm mở panel lấy
          mẫu ngay dưới. Đang chờ duyệt: nút còn đó nhưng chỉ báo chờ. */}
      {templateStatus && templateStatus !== 'approved' && (
        <button
          type="button"
          className={`face-sample-btn ${selfEnrollOpen ? 'is-open' : ''}`}
          disabled={Boolean(busy)}
          aria-expanded={selfEnrollOpen}
          onClick={() => {
            if (templateStatus === 'pending') {
              setStatus('Bạn có thể chấm công sau khi dữ liệu được duyệt.')
              setStatusErr(true)
              return
            }
            setShowCreatePopup(false)
            setSelfEnrollOpen((v) => !v)
          }}
        >
          <Video size={18} />
          {templateStatus === 'pending'
            ? 'Dữ liệu đang chờ quản trị viên duyệt'
            : templateStatus === 'rejected'
              ? 'Cập nhật lại dữ liệu xác thực'
              : 'Cập nhật dữ liệu xác thực'}
        </button>
      )}

      </>}
      {templateStatus === 'rejected' && rejectNote && <div className="face-status is-error" role="status">Lý do không duyệt: {rejectNote}</div>}
      {!selfEnrollOpen && status && <div className={`face-status ${statusErr ? 'is-error' : 'is-ok'}`} role="status">{status}</div>}
      {selfEnrollOpen && (
        <div className="face-enroll face-self-enroll">
          <strong>Cập nhật dữ liệu xác thực</strong>
          {!recording && status && <div className={`face-status ${statusErr ? 'is-error' : 'is-ok'}`} role="status" aria-live="polite">{status}</div>}
          <label className="face-enroll-check">
            <input
              type="checkbox"
              checked={enrollForm.consent}
              onChange={(e) => setEnrollForm((f) => ({ ...f, consent: e.target.checked }))}
            />
            Tôi đồng ý cập nhật dữ liệu xác thực của chính tôi
          </label>
          {enrollImages.length === 5 && (
          <div className="face-guide" aria-label="5 khung xác thực đã trích">
              <>
                <div className="face-preview" aria-label="5 khung xác thực đã trích">
                  {enrollImages.map((img, i) => (
                    <figure key={i}>
                      <img src={`data:image/jpeg;base64,${img}`} alt={`Khung xác thực ${i + 1}: ${ENROLL_STEPS[i]}`} />
                      <figcaption>{i + 1}. {ENROLL_STEPS[i]}</figcaption>
                    </figure>
                  ))}
                </div>
                <button type="button" className="face-retake-btn" disabled={Boolean(busy)} onClick={() => setEnrollImages([])}>
                  <RotateCcw size={14} /> Quay lại từ đầu
                </button>
              </>
          </div>
          )}
          {/* Khung nút bám cố định: mobile cố định trên thanh điều hướng
              đáy, cuộn trang không che/mất nút chính lấy mẫu. */}
          <div className="face-sticky-actions">
            {enrollImages.length === 5
              ? <button type="button" className="face-enroll-btn" disabled={Boolean(busy)} onClick={handleSelfEnroll}>
                  {busy === 'enroll' ? 'Đang gửi…' : 'Gửi dữ liệu chờ duyệt'}
                </button>
              : <button type="button" className="face-video-btn" disabled={Boolean(busy)} onClick={recordEnrollVideo}>
                  <Video size={17} /> {recording ? 'Đang quay…' : 'Quay chậm 5 bước (~16 giây)'}
                </button>}
            <label className={`face-upload-btn ${busy ? 'is-disabled' : ''}`}>
              <Upload size={15} /> Chọn video có sẵn
              <input type="file" accept="video/*" hidden disabled={Boolean(busy)}
                onChange={(e) => { handleEnrollFile(e.target.files?.[0]); e.target.value = '' }} />
            </label>
            <button type="button" className="face-later-btn" disabled={Boolean(busy)} onClick={() => setSelfEnrollOpen(false)}>
              Để sau
            </button>
          </div>
        </div>
      )}

      {!selfEnrollOpen && belowViewport}
      </div>
      </div>

      {showCreatePopup && !selfEnrollOpen && (
        <div className="face-success-overlay" role="presentation">
          <div className="face-create-popup" role="alertdialog" aria-modal="true" aria-label="Cập nhật dữ liệu xác thực để chấm công">
            <span className="face-create-icon" aria-hidden="true"><ScanFace size={34} /></span>
            <h2>Cập nhật dữ liệu xác thực</h2>
            <p>{templateStatus === 'rejected'
              ? `Dữ liệu trước chưa được quản trị viên duyệt${rejectNote ? `: ${rejectNote}` : ''}. Cập nhật lại dữ liệu mới, chỉ mất khoảng 1 phút:`
              : 'Bạn chưa có dữ liệu xác thực nên chưa chấm công IN/OUT được. Cập nhật chỉ mất khoảng 1 phút:'}</p>
            <ol className="face-create-steps">
              <li><span>1</span> Nhìn vào khung hình, đủ sáng, bỏ khẩu trang/kính râm</li>
              <li><span>2</span> Quay chậm 5 bước (~16 giây): quay chậm rồi giữ yên khi máy báo</li>
              <li><span>3</span> Gửi dữ liệu, quản trị viên kiểm tra duyệt xong thì bấm Chấm công IN/OUT</li>
            </ol>
            <button type="button" className="face-success-close" autoFocus
              onClick={() => { setShowCreatePopup(false); setSelfEnrollOpen(true) }}>
              Cập nhật ngay
            </button>
            <button type="button" className="face-create-later" onClick={() => setShowCreatePopup(false)}>
              Để sau
            </button>
          </div>
        </div>
      )}

      {success && (
        <div className="face-success-overlay" role="presentation" onClick={closeSuccess}>
          <div
            className={`face-success-popup is-${success.action.toLowerCase()}`}
            role="alertdialog"
            aria-modal="true"
            aria-label={`Chấm công ${success.action} thành công`}
            onClick={(e) => e.stopPropagation()}
          >
            <span className={`face-success-icon is-${success.action.toLowerCase()}`} aria-hidden="true">
              <span className="face-success-ring" />
              {success.action === 'IN'
                ? <LogIn size={40} strokeWidth={2.2} />
                : <LogOut size={40} strokeWidth={2.2} />}
              <span className="face-success-badge"><Check size={15} strokeWidth={3.2} /></span>
            </span>
            <span className={`face-success-chip is-${success.action.toLowerCase()}`}>{success.action}</span>
            <div className="face-success-rows">
              <div><span>Vị trí</span><strong>{success.officeName}</strong></div>
              <div><span>Ngày</span><strong>{fmtDate(success.eventAt)}</strong></div>
              <div><span>Giờ {success.action}</span><strong>{fmtTime(success.eventAt)}</strong></div>
            </div>
            <button type="button" className="face-success-close" autoFocus onClick={closeSuccess}>
              Đóng
            </button>
          </div>
        </div>
      )}
    </section>
  )
}
