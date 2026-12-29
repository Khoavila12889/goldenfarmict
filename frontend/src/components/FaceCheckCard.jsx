import React, { useCallback, useEffect, useRef, useState } from 'react'
import { ScanFace, MapPin, Video, Upload, RotateCcw, CheckCircle2, Check, LogIn, LogOut, ArrowLeft, ArrowRight, ArrowUp, ArrowDown } from 'lucide-react'
import {
  faceAttendanceCheck,
  getMyFaceTemplate,
  selfEnrollFace,
  adminGetFaceTemplates,
  adminGetFaceRecords,
  adminEnrollFace,
  adminGetFaceTemplateRequests,
  adminApproveFaceTemplateRequest,
  adminRejectFaceTemplateRequest,
} from '../services/api'
import './FaceCheckCard.css'

function fmtCoord(v) {
  const n = Number(v)
  return Number.isFinite(n) ? n.toFixed(6) : '--'
}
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

// Cập nhật dữ liệu chuẩn như app ngân hàng: quay video 5 giây theo hướng dẫn
// từng góc, máy tự trích 5 khung hình làm mẫu, xem trước rồi mới lưu.
const ENROLL_STEPS = [
  'Nhìn thẳng vào khung',
  'Quay mặt sang trái nhẹ',
  'Quay mặt sang phải nhẹ',
  'Ngẩng mặt lên nhẹ',
  'Cúi mặt xuống nhẹ',
]

// MỘT chức năng chấm công duy nhất: nhận diện khuôn mặt + lấy toạ độ.
// Một lượt bấm: lấy toạ độ mới nhất + chụp mặt gửi backend; backend nhận
// diện 1:N, tự xác định IN/OUT, ghi bản ghi mặt+toạ độ và đồng bộ
// phiên GPS. Nhân viên chỉ thấy popup thành công (IN/OUT, vị trí văn
// phòng, ngày, giờ); chi tiết điểm/toạ độ/khoảng cách chỉ admin xem
// trong tab Cài đặt xác thực của module.
export default function FaceCheckCard({ userLocation, refreshLocation, isAdmin, onDone, showToast, view = 'check', belowViewport = null, autoCreate = false }) {
  const videoRef = useRef(null)
  const viewportRef = useRef(null)
  const streamRef = useRef(null)
  const [cameraOn, setCameraOn] = useState(false)
  const [busy, setBusy] = useState('')
  const [status, setStatus] = useState('')
  const [statusErr, setStatusErr] = useState(false)
  const [success, setSuccess] = useState(null)
  const showEnroll = view === 'enroll'
  const [templates, setTemplates] = useState([])
  const [records, setRecords] = useState([])
  const [enrollForm, setEnrollForm] = useState({ code: '', name: '', consent: false, replace: false })
  const [enrollCount, setEnrollCount] = useState(0)
  const [enrollImages, setEnrollImages] = useState([])
  const [enrollStep, setEnrollStep] = useState(-1)
  const [recording, setRecording] = useState(false)
  const [hasTemplate, setHasTemplate] = useState(null)
  const [templateStatus, setTemplateStatus] = useState(null) // approved|pending|rejected|none
  const [rejectNote, setRejectNote] = useState('')
  const [templateRequests, setTemplateRequests] = useState([])
  const [reviewNotes, setReviewNotes] = useState({})
  const [showCreatePopup, setShowCreatePopup] = useState(false)
  const [selfEnrollOpen, setSelfEnrollOpen] = useState(false)

  useEffect(() => {
    if (showEnroll && isAdmin) { loadTemplates(); loadRecords(); loadTemplateRequests() }
  }, [showEnroll, isAdmin]) // eslint-disable-line react-hooks/exhaustive-deps

  // Trạng thái mẫu phải TƯƠI: admin duyệt xong là chấm được ngay,
  // không kẹt trạng thái 'pending' nạp lúc mở màn hình.
  const refreshTemplateStatus = useCallback(async () => {
    const res = await getMyFaceTemplate()
    const has = res?.data?.has_template
    const st = res?.data?.status || (has === true ? 'approved' : has === false ? 'none' : null)
    setHasTemplate(typeof has === 'boolean' ? has : null)
    setTemplateStatus(st)
    if (st === 'rejected') setRejectNote(res?.data?.request?.note || '')
    return { has, st }
  }, [])

  // Chưa có mẫu: popup nhắc + tutorial tạo mẫu (như tour Phiếu lương).
  // Từ popup ở Dashboard (?face=create) thì mở thẳng phần tạo mẫu.
  useEffect(() => {
    if (showEnroll) return undefined
    let alive = true
    refreshTemplateStatus()
      .then(({ has, st }) => {
        if (!alive) return
        // Đang chờ admin duyệt: không popup tạo mẫu nữa.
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
  }, [showEnroll, autoCreate, refreshTemplateStatus])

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
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false,
      })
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

  const captureFrame = () => {
    const video = videoRef.current
    if (!video || !video.videoWidth) return null
    const scale = Math.min(1, 640 / video.videoWidth)
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(video.videoWidth * scale)
    canvas.height = Math.round(video.videoHeight * scale)
    canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/jpeg', 0.85).split(',')[1]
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
    // Kiểm tra lại trạng thái mẫu ngay lúc bấm: admin vừa duyệt xong
    // là chấm được, không kẹt 'pending' cũ. Admin không bị chặn bởi
    // mẫu chờ duyệt của chính tài khoản admin (backend vẫn nhận diện
    // 1:N và ghi rõ mã nhận diện được).
    let st = templateStatus
    let has = hasTemplate
    try {
      const fresh = await refreshTemplateStatus()
      st = fresh.st
      has = fresh.has
    } catch (_) { /* giữ trạng thái đang có */ }
    if (st === 'pending' && !isAdmin) {
      setStatus('Dữ liệu của bạn đang chờ admin kiểm tra duyệt. Admin duyệt xong mới chấm IN/OUT được.')
      setStatusErr(true)
      return
    }
    if (has === false && st !== 'approved' && !isAdmin) { setShowCreatePopup(true); return }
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

  const loadTemplates = async () => {
    try {
      const res = await adminGetFaceTemplates()
      setTemplates(Array.isArray(res?.data?.templates) ? res.data.templates : [])
    } catch (err) {
      showToast?.(err?.response?.data?.detail || 'Không tải được danh sách dữ liệu xác thực', 'error')
    }
  }

  // Chi tiết chấm khuôn mặt: chỉ admin, chỉ trong tab Cài đặt của module.
  const loadRecords = async () => {
    try {
      const res = await adminGetFaceRecords(30)
      setRecords(Array.isArray(res?.data?.records) ? res.data.records : [])
    } catch (_) { /* chi tiết admin không chặn lấy mẫu */ }
  }


  // Mẫu nhân viên tự tạo chờ ADMIN kiểm tra duyệt cuối cùng.
  const loadTemplateRequests = async () => {
    try {
      const res = await adminGetFaceTemplateRequests()
      setTemplateRequests(Array.isArray(res?.data?.requests) ? res.data.requests : [])
    } catch (_) { /* hàng chờ duyệt không chặn lấy mẫu */ }
  }

  const handleReview = async (req, approve) => {
    setBusy(`review-${req.id}`)
    try {
      const res = approve
        ? await adminApproveFaceTemplateRequest(req.id)
        : await adminRejectFaceTemplateRequest(req.id, { note: (reviewNotes[req.id] || '').trim() })
      showToast?.(res?.data?.message || (approve ? 'Đã duyệt dữ liệu xác thực' : 'Đã không duyệt dữ liệu xác thực'))
      setStatus(res?.data?.message || '')
      setStatusErr(false)
      loadTemplateRequests()
      loadTemplates()
    } catch (err) {
      const msg = err?.response?.data?.detail || 'Không xử lý được dữ liệu chờ duyệt'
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
        if (!Number.isFinite(duration) || duration < 1) throw new Error('Video quá ngắn, quay lại khoảng 5 giây')
        const frames = []
        for (let i = 0; i < 5; i += 1) {
          const t = (duration * (i + 0.5)) / 5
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
          frames.push(canvas.toDataURL('image/jpeg', 0.85).split(',')[1])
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

  // Quay video 5 giây, mỗi giây một hướng dẫn góc mặt như app ngân hàng.
  const recordEnrollVideo = async () => {
    if (!cameraOn && !(await startCamera())) return
    if (!streamRef.current || typeof MediaRecorder === 'undefined') {
      setStatus('Thiết bị không hỗ trợ quay video. Dùng Chọn video có sẵn hoặc Lấy 5 khung từ camera.')
      setStatusErr(true)
      return
    }
    viewportRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    setEnrollImages([])
    setEnrollCount(0)
    setRecording(true)
    setBusy('record')
    try {
      const mime = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4']
        .find((m) => { try { return MediaRecorder.isTypeSupported(m) } catch { return false } })
      const recorder = new MediaRecorder(streamRef.current, mime ? { mimeType: mime } : undefined)
      const chunks = []
      recorder.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data) }
      const stopped = new Promise((res) => { recorder.onstop = res })
      recorder.start(250)
      for (let i = 0; i < ENROLL_STEPS.length; i += 1) {
        setEnrollStep(i)
        setStatus(`Bước ${i + 1}/5: ${ENROLL_STEPS[i]} — giữ mặt trong khung oval`)
        setStatusErr(false)
        await new Promise((r) => setTimeout(r, 1000))
      }
      recorder.stop()
      await stopped
      setEnrollStep(-1)
      const frames = await extractFrames(new Blob(chunks, { type: recorder.mimeType || 'video/webm' }))
      setEnrollImages(frames)
      setStatus('Đã trích đủ 5 khung xác thực. Kiểm tra ảnh xem trước, đúng người thì bấm Lưu dữ liệu xác thực.')
      setStatusErr(false)
    } catch (err) {
      setStatus(err?.message || 'Không quay/trích được video xác thực. Thử lại.')
      setStatusErr(true)
    } finally {
      setRecording(false)
      setEnrollStep(-1)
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
      setStatus('Đã trích đủ 5 khung xác thực từ video. Kiểm tra ảnh xem trước, đúng người thì bấm Lưu dữ liệu xác thực.')
      setStatusErr(false)
    } catch (err) {
      setStatus(err?.message || 'Không trích được khung từ video này.')
      setStatusErr(true)
    } finally {
      setBusy('')
      setEnrollCount(0)
    }
  }

  const handleEnroll = async () => {
    const code = enrollForm.code.trim()
    const name = enrollForm.name.trim()
    if (!code || !name) {
      showToast?.('Nhập mã nhân viên và tên để cập nhật dữ liệu xác thực', 'error')
      return
    }
    if (!enrollForm.consent) {
      showToast?.('Chỉ cập nhật dữ liệu xác thực sau khi nhân viên đã đồng ý', 'error')
      return
    }
    if (enrollImages.length !== 5 && !cameraOn && !(await startCamera())) return
    setBusy('enroll')
    setEnrollCount(0)
    try {
      // Ưu tiên 5 khung đã trích từ video quay theo hướng dẫn; chưa có thì
      // chụp trực tiếp 5 khung từ camera như cách cũ.
      let images = enrollImages
      if (images.length !== 5) {
        images = []
        for (let i = 0; i < 5; i += 1) {
          await new Promise((r) => setTimeout(r, i === 0 ? 700 : 450))
          const img = captureFrame()
          if (!img) throw new Error('Chưa lấy được khung hình xác thực')
          images.push(img)
          setEnrollCount(i + 1)
          setStatus(`Đang lấy khung ${i + 1}/5 — giữ mặt trong khung, đổi góc nhẹ...`)
          setStatusErr(false)
        }
      }
      const res = await adminEnrollFace({
        code, name, consent: true, replace: enrollForm.replace, images,
      })
      setStatus(res?.data?.message || `Đã cập nhật dữ liệu xác thực cho ${name}`)
      setEnrollImages([])
      showToast?.(`Đã cập nhật dữ liệu xác thực khuôn mặt: ${name} (${code})`)
      loadTemplates()
    } catch (err) {
      const msg = err?.response?.data?.detail || err?.message || 'Không cập nhật được dữ liệu xác thực'
      setStatus(msg)
      setStatusErr(true)
      showToast?.(msg, 'error')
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
    if (enrollImages.length !== 5 && !cameraOn && !(await startCamera())) return
    setBusy('enroll')
    setEnrollCount(0)
    try {
      let images = enrollImages
      if (images.length !== 5) {
        images = []
        for (let i = 0; i < 5; i += 1) {
          await new Promise((r) => setTimeout(r, i === 0 ? 700 : 450))
          const img = captureFrame()
          if (!img) throw new Error('Chưa lấy được khung hình xác thực')
          images.push(img)
          setEnrollCount(i + 1)
          setStatus(`Đang lấy khung ${i + 1}/5 — giữ mặt trong khung, đổi góc nhẹ...`)
          setStatusErr(false)
        }
      }
      await selfEnrollFace({ consent: true, images })
      setTemplateStatus('pending')
      setSelfEnrollOpen(false)
      setShowCreatePopup(false)
      setEnrollImages([])
      setStatus('Đã gửi dữ liệu xác thực. Chờ admin kiểm tra duyệt, duyệt xong mới chấm IN/OUT được.')
      setStatusErr(false)
      showToast?.('Đã gửi dữ liệu xác thực, chờ admin duyệt')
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
  const creatingTemplate = selfEnrollOpen || showEnroll
  const guideOverlayText = recording && enrollStep >= 0
    ? `Bước ${enrollStep + 1}/5 · ${ENROLL_STEPS[enrollStep]}`
    : busy === 'record'
      ? 'Đang trích 5 khung xác thực...'
      : enrollImages.length === 5
        ? 'Đã đủ 5 khung — kiểm tra ảnh, tích đồng ý rồi gửi dữ liệu'
        : 'Đủ sáng · bỏ khẩu trang/kính râm · mặt trong khung oval, cách camera 30–50cm'

  return (
    <section className={`face-card ${selfEnrollOpen && !showEnroll ? 'is-self-enroll-open' : ''}`} aria-label="Chấm công khuôn mặt">
      <div className="face-card-head">
        <span className="face-card-title">
          <span className="face-title-icon"><ScanFace size={20} /></span>
          <span className="face-title-text">
            <strong>{showEnroll ? 'Cài đặt xác thực' : 'Chấm công khuôn mặt'}</strong>
            <small>Nhận diện khuôn mặt · tự xác định IN / OUT</small>
          </span>
        </span>
        <span className="face-head-actions">
          <span className={`face-live-chip ${cameraOn ? 'is-live' : ''}`}>
            <span className="face-live-dot" aria-hidden="true" />
            {cameraOn ? 'Camera sẵn sàng' : 'Camera đang tắt'}
          </span>
        </span>
      </div>

      <div className="face-body">
      <div className="face-viewport" ref={viewportRef}>
        <video ref={videoRef} playsInline muted className={cameraOn ? 'is-on' : ''} />
        <div className="face-oval" aria-hidden="true" />
        <span className="face-corner tl" aria-hidden="true" />
        <span className="face-corner tr" aria-hidden="true" />
        <span className="face-corner bl" aria-hidden="true" />
        <span className="face-corner br" aria-hidden="true" />
        {cameraOn && !success && <span className="face-scanline" aria-hidden="true" />}
        {creatingTemplate && (
          <div className={`face-guide-overlay ${recording ? 'is-recording' : ''}`} role="status" aria-live="polite">
            <span className="face-guide-overlay-text">{guideOverlayText}</span>
            <span className="face-guide-dots" aria-hidden="true">
              {ENROLL_STEPS.map((step, i) => (
                <span
                  key={step}
                  className={enrollImages.length === 5 || enrollStep > i ? 'is-done' : enrollStep === i ? 'is-active' : ''}
                />
              ))}
            </span>
          </div>
        )}
        {creatingTemplate && recording && enrollStep >= 0 && (
          <span className={`face-dir-symbol is-step-${enrollStep}`} aria-hidden="true">
            {enrollStep === 0 && <ScanFace size={54} strokeWidth={2.2} />}
            {enrollStep === 1 && <ArrowLeft size={56} strokeWidth={2.8} />}
            {enrollStep === 2 && <ArrowRight size={56} strokeWidth={2.8} />}
            {enrollStep === 3 && <ArrowUp size={56} strokeWidth={2.8} />}
            {enrollStep === 4 && <ArrowDown size={56} strokeWidth={2.8} />}
          </span>
        )}
        {!cameraOn && <div className="face-viewport-hint">Mở camera, nhìn vào khung</div>}
        {!showEnroll && (
          <span
            className={`face-gps-badge ${userLocation ? 'is-ready' : 'is-searching'} ${success ? 'is-paused' : ''}`}
            role="img"
            aria-label={userLocation ? 'Định vị GPS sẵn sàng' : 'Đang định vị GPS'}
            title={userLocation ? 'Định vị GPS sẵn sàng' : 'Đang định vị GPS'}
          >
            <span className="face-gps-ring" aria-hidden="true" />
            <span className="face-gps-ring face-gps-ring-delay" aria-hidden="true" />
            <MapPin size={19} aria-hidden="true" />
          </span>
        )}
      </div>

      <div className="face-side">
      {showEnroll && belowViewport}
      {!showEnroll && (<>
      <button type="button" className="face-one-btn" disabled={Boolean(busy)} onClick={handleCheck}>
        <ScanFace size={19} />
        {busy === 'check' ? 'Đang lấy toạ độ + nhận diện...' : 'Chấm công IN/OUT'}
      </button>

      {/* Nút lấy mẫu NGAY DƯỚI nút chấm công; mẫu đã được admin duyệt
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
              setStatus('Dữ liệu của bạn đang chờ admin kiểm tra duyệt. Admin duyệt xong mới chấm IN/OUT được.')
              setStatusErr(true)
              return
            }
            setShowCreatePopup(false)
            setSelfEnrollOpen((v) => !v)
          }}
        >
          <Video size={18} />
          {templateStatus === 'pending'
            ? 'Dữ liệu đang chờ admin duyệt'
            : templateStatus === 'rejected'
              ? 'Cập nhật lại dữ liệu xác thực'
              : 'Cập nhật dữ liệu xác thực'}
        </button>
      )}

      {!selfEnrollOpen && templateStatus === 'pending' && !status && (
        <div className="face-status is-ok" role="status">Dữ liệu đang chờ admin kiểm tra duyệt. Admin duyệt xong mới chấm IN/OUT được.</div>
      )}
      {!selfEnrollOpen && status && <div className={`face-status ${statusErr ? 'is-error' : 'is-ok'}`} role="status" aria-live="polite">{status}</div>}

      {selfEnrollOpen && !showEnroll && (
        <div className="face-enroll face-self-enroll">
          <div className="face-enroll-title">Cập nhật dữ liệu xác thực — làm theo hướng dẫn trên khung hình</div>
          {status && <div className={`face-status ${statusErr ? 'is-error' : 'is-ok'}`} role="status" aria-live="polite">{status}</div>}
          <label className="face-enroll-check">
            <input
              type="checkbox"
              checked={enrollForm.consent}
              onChange={(e) => setEnrollForm((f) => ({ ...f, consent: e.target.checked }))}
            />
            Tôi đồng ý cập nhật dữ liệu xác thực khuôn mặt của chính tôi để chấm công
          </label>
          <div className="face-guide" aria-label="Hướng dẫn quay video xác thực">
            <div className="face-guide-actions">
              <label className={`face-upload-btn ${busy ? 'is-disabled' : ''}`}>
                <Upload size={15} /> Chọn video có sẵn
                <input type="file" accept="video/*" hidden disabled={Boolean(busy)}
                  onChange={(e) => { handleEnrollFile(e.target.files?.[0]); e.target.value = '' }} />
              </label>
            </div>
            {enrollImages.length === 5 && (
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
            )}
          </div>
          {/* Khung nút bám cố định: mobile cố định trên thanh điều hướng
              đáy, cuộn trang không che/mất nút chính lấy mẫu. */}
          <div className="face-sticky-actions">
            <button type="button" className="face-video-btn" disabled={Boolean(busy)} onClick={recordEnrollVideo}>
              <Video size={17} />
              {recording ? `Đang quay ${enrollStep + 1}/5...` : busy === 'record' ? `Đang trích ${enrollCount}/5...` : 'Quay video 5 giây'}
            </button>
            <button type="button" className="face-enroll-btn" disabled={Boolean(busy)} onClick={handleSelfEnroll}>
              {busy === 'enroll' ? `Đang gửi ${enrollCount}/5...` : enrollImages.length === 5 ? 'Gửi dữ liệu chờ duyệt' : 'Lấy 5 khung từ camera'}
            </button>
            <button type="button" className="face-later-btn" disabled={Boolean(busy)} onClick={() => setSelfEnrollOpen(false)}>
              Để sau
            </button>
          </div>
        </div>
      )}

      {belowViewport}
      </>)}
      {showEnroll && status && <div className={`face-status ${statusErr ? 'is-error' : 'is-ok'}`} role="status" aria-live="polite">{status}</div>}
      </div>
      </div>

      {isAdmin && showEnroll && (
        <div className="face-enroll">
          <div className="face-enroll-title">Dữ liệu chờ admin duyệt ({templateRequests.length})</div>
          {templateRequests.length === 0 ? (
            <div className="face-template-row">Không có dữ liệu nào đang chờ duyệt.</div>
          ) : templateRequests.map((r) => (
            <div key={r.id} className="face-request-card">
              <div className="face-request-head">
                <strong>{r.employee_code} · {r.employee_name}</strong>
                <span>{r.department || ''} · gửi {fmtDate(r.created_at)} {fmtTime(r.created_at)}</span>
              </div>
              <div className="face-preview" aria-label={`5 khung xác thực chờ duyệt của ${r.employee_name}`}>
                {(r.images || []).map((img, i) => (
                  <figure key={i}>
                    <img src={`data:image/jpeg;base64,${img}`} alt={`Khung xác thực ${i + 1}: ${ENROLL_STEPS[i] || ''}`} />
                    <figcaption>{i + 1}. {ENROLL_STEPS[i] || ''}</figcaption>
                  </figure>
                ))}
              </div>
              <input
                className="face-request-note"
                value={reviewNotes[r.id] || ''}
                onChange={(e) => setReviewNotes((m) => ({ ...m, [r.id]: e.target.value }))}
                placeholder="Lý do không duyệt (nếu có, nhân viên sẽ thấy)"
              />
              <div className="face-request-actions">
                <button type="button" className="face-approve-btn" disabled={Boolean(busy)} onClick={() => handleReview(r, true)}>
                  {busy === `review-${r.id}` ? 'Đang xử lý...' : 'Duyệt dữ liệu'}
                </button>
                <button type="button" className="face-reject-btn" disabled={Boolean(busy)} onClick={() => handleReview(r, false)}>
                  Không duyệt
                </button>
              </div>
            </div>
          ))}
          <div className="face-enroll-title">Cài đặt — Cập nhật dữ liệu xác thực</div>
          <div className="face-enroll-grid">
            <input
              value={enrollForm.code}
              onChange={(e) => setEnrollForm((f) => ({ ...f, code: e.target.value }))}
              placeholder="Mã nhân viên (vd 10135)"
              inputMode="numeric"
            />
            <input
              value={enrollForm.name}
              onChange={(e) => setEnrollForm((f) => ({ ...f, name: e.target.value }))}
              placeholder="Tên nhân viên"
            />
          </div>
          <label className="face-enroll-check">
            <input
              type="checkbox"
              checked={enrollForm.consent}
              onChange={(e) => setEnrollForm((f) => ({ ...f, consent: e.target.checked }))}
            />
            Nhân viên đã đồng ý cập nhật dữ liệu xác thực khuôn mặt
          </label>
          <label className="face-enroll-check">
            <input
              type="checkbox"
              checked={enrollForm.replace}
              onChange={(e) => setEnrollForm((f) => ({ ...f, replace: e.target.checked }))}
            />
            Thay dữ liệu xác thực hiện có của đúng mã này
          </label>
          <div className="face-guide" aria-label="Hướng dẫn quay video xác thực">
            <div className="face-guide-title">Quay video xác thực chuẩn như app ngân hàng</div>
            <ol className="face-guide-steps">
              {ENROLL_STEPS.map((s, i) => (
                <li key={s} className={enrollStep === i ? 'is-active' : enrollStep > i || enrollImages.length === 5 ? 'is-done' : ''}>
                  <span className="face-guide-num">{enrollImages.length === 5 || enrollStep > i ? <CheckCircle2 size={15} /> : i + 1}</span>
                  {s}
                </li>
              ))}
            </ol>
            <p className="face-guide-note">
              Đủ sáng, bỏ khẩu trang/kính râm, mặt nằm trong khung oval, cách camera 30–50cm.
              Bấm quay, làm theo từng bước mỗi giây; máy tự trích 5 khung xác thực, không lưu video.
            </p>
            <div className="face-guide-actions">
              <button type="button" className="face-video-btn" disabled={Boolean(busy)} onClick={recordEnrollVideo}>
                <Video size={17} />
                {recording ? `Đang quay bước ${enrollStep + 1}/5...` : busy === 'record' ? `Đang trích khung ${enrollCount}/5...` : 'Quay video xác thực (5 giây)'}
              </button>
              <label className={`face-upload-btn ${busy ? 'is-disabled' : ''}`}>
                <Upload size={15} /> Chọn video có sẵn
                <input
                  type="file"
                  accept="video/*"
                  hidden
                  disabled={Boolean(busy)}
                  onChange={(e) => { handleEnrollFile(e.target.files?.[0]); e.target.value = '' }}
                />
              </label>
            </div>
            {enrollImages.length === 5 && (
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
            )}
          </div>
          <button type="button" className="face-enroll-btn" disabled={Boolean(busy)} onClick={handleEnroll}>
            {busy === 'enroll'
              ? `Đang lưu dữ liệu ${enrollCount}/5...`
              : enrollImages.length === 5
                ? 'Lưu dữ liệu xác thực đã trích'
                : 'Lấy 5 khung từ camera (không quay video)'}
          </button>
          {templates.length > 0 && (
            <div className="face-templates">
              {templates.map((t) => (
                <div key={t.code} className="face-template-row">
                  <span>{t.code} · {t.name}</span>
                </div>
              ))}
            </div>
          )}
          <div className="face-admin-detail">
            <div className="face-admin-detail-head">
              <span>Chi tiết chấm khuôn mặt — chỉ admin</span>
              <button type="button" className="face-retake-btn" onClick={loadRecords}>Làm mới</button>
            </div>
            {records.length === 0 ? (
              <div className="face-template-row">Chưa có lượt chấm khuôn mặt nào.</div>
            ) : records.map((r) => (
              <div key={r.id} className="face-record-row">
                <strong>{r.action === 'in' ? 'IN' : 'OUT'} {fmtDate(r.created_at)} {fmtTime(r.created_at)}</strong>
                <span>{r.employee_code} · {r.employee_name} · nhận diện {r.identified_code} {r.identified_name}</span>
                <span>
                  {r.office_name || 'Hiện trường'}
                  {r.distance_m != null ? ` · cách ${Math.round(r.distance_m)}m` : ''}
                  {r.score != null ? ` · điểm ${Number(r.score).toFixed(3)}` : ''}
                </span>
                <span>{fmtCoord(r.latitude)}, {fmtCoord(r.longitude)}{r.accuracy ? ` (±${Math.round(r.accuracy)}m)` : ''}</span>
                {r.gps_reason && <span>{r.gps_reason}</span>}
              </div>
            ))}
          </div>
        </div>
      )}

      {showCreatePopup && !selfEnrollOpen && (
        <div className="face-success-overlay" role="presentation">
          <div className="face-create-popup" role="alertdialog" aria-modal="true" aria-label="Cập nhật dữ liệu xác thực để chấm công">
            <span className="face-create-icon" aria-hidden="true"><ScanFace size={34} /></span>
            <h2>Cập nhật dữ liệu xác thực</h2>
            <p>{templateStatus === 'rejected'
              ? `Dữ liệu trước chưa được admin duyệt${rejectNote ? `: ${rejectNote}` : ''}. Cập nhật lại dữ liệu mới, chỉ mất khoảng 1 phút:`
              : 'Bạn chưa có dữ liệu xác thực nên chưa chấm công IN/OUT được. Cập nhật chỉ mất khoảng 1 phút:'}</p>
            <ol className="face-create-steps">
              <li><span>1</span> Nhìn vào khung hình, đủ sáng, bỏ khẩu trang/kính râm</li>
              <li><span>2</span> Quay video 5 giây theo hướng dẫn từng góc mặt</li>
              <li><span>3</span> Gửi dữ liệu, admin kiểm tra duyệt xong thì bấm Chấm công IN/OUT</li>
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
