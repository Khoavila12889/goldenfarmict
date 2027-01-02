import FaceCamera, { faceCameraOptions, usePassiveCapture } from '../components/FaceCamera'
import React, { useEffect, useState, useRef, useCallback } from 'react'
import { Loader, Lock, ChevronLeft, ChevronRight, Check, AlertCircle, X, Calendar, ScanFace } from 'lucide-react'
import { driver } from 'driver.js'
import 'driver.js/dist/driver.css'
import useSalarySlip from '../hooks/useSalarySlip'
import './SalarySlip.css'

// "YYYY-MM" → ["MM", "YYYY"]
function parseMonth(monthStr) {
  if (!monthStr) return ['--', '----']
  const [y, m] = monthStr.split('-')
  return [m, y]
}

const MONTH_NAMES = [
  'T 1', 'T 2', 'T 3', 'T 4', 'T 5', 'T 6',
  'T 7', 'T 8', 'T 9', 'T 10', 'T 11', 'T 12'
]

export default function SalarySlip() {
  const {
    selectedMonth, salaryData, isLoading, error, needPassword, faceOnly,
    pdfExporting, pdfEnabled, uploadDate, paymentDate,
    fetchSalarySlip, downloadPdf, changeMonth,
  } = useSalarySlip()

  const [pwd, setPwd] = useState('')
  const [faceMode, setFaceMode] = useState(false)
  const [faceBusy, setFaceBusy] = useState(false)
  const faceVideoRef = useRef(null)
  const { capture, scanStage } = usePassiveCapture(faceVideoRef)
  const faceStreamRef = useRef(null)
  const [pwdError, setPwdError] = useState('')
  const [pdfMsg, setPdfMsg] = useState(null)
  const [hasRequested, setHasRequested] = useState(false)
  const [slipZoom, setSlipZoom] = useState(1)
  const slipZoomRef = useRef(1)
  const slipViewerRef = useRef(null)
  const slipStageRef = useRef(null)
  const slipSheetRef = useRef(null)
  const slipBaseRef = useRef(null)
  const slipZoomBadgeRef = useRef(null)

  /* ── Custom Month Picker States ── */
  const [showPicker, setShowPicker] = useState(false)
  const [pickerYear, setPickerYear] = useState(() => new Date().getFullYear())
  const pickerRef = useRef(null)

  const driverRef = useRef(null)
  const tourTimerRef = useRef(null)
  const monthClickCleanupRef = useRef(null)

  const destroyTour = useCallback(() => {
    if (tourTimerRef.current) {
      clearTimeout(tourTimerRef.current)
      tourTimerRef.current = null
    }
    if (monthClickCleanupRef.current) {
      try { monthClickCleanupRef.current() } catch (_) {}
      monthClickCleanupRef.current = null
    }
    if (driverRef.current) {
      try { driverRef.current.destroy() } catch (_) {}
      driverRef.current = null
    }
  }, [])

  const startTour = useCallback(() => {
    // 1. Dọn dẹp tour cũ nếu đang chạy
    destroyTour()

    const steps = [
      // Bước 1: Phiếu lương (nếu Modal đang mở)
      ...(document.querySelector('.salary-pwd-modal') ? [{
        element: '.salary-pwd-modal',
        popover: {
          title: 'Phiếu lương',
          description: 'Xác thực bằng khuôn mặt hoặc nhập mật khẩu phiếu lương.',
          side: 'top',
          showButtons: ['next', 'close'],
          nextBtnText: '>>',
        },
      }] : []),

      // Bước 2: Chọn tháng
      ...(document.querySelector('.salary-month-selector') ? [{
        element: '.salary-month-selector',
        popover: {
          title: 'Chọn tháng',
          description: 'Chuyển tháng hoặc bấm vào đây để xem phiếu lương tháng khác.',
          side: 'bottom',
          showButtons: ['close'],
        },
      }] : [])
    ]

    if (steps.length === 0) return

    // 2. Khởi tạo Driver với logic thoát đa tầng
    const d = driver({
      showProgress: false,
      animate: true,
      allowClose: true,         // Cho phép bấm ESC để thoát
      stagePadding: 4,
      stageRadius: 8,
      popoverClass: 'tour-popover-custom',
      steps: steps,

      // LOGIC THOÁT 1: Click vào nền đen -> Tắt Tour
      overlayClickBehavior: () => {
        destroyTour()
      },
      // LOGIC THOÁT 2: Click nút Close/X -> Tắt Tour
      onCloseClick: () => {
        destroyTour()
      },
      // LOGIC THOÁT 3: Khi tour tắt -> Xóa sạch Ref
      onDestroyStarted: () => {
        destroyTour()
      }
    })

    driverRef.current = d
    localStorage.setItem('has_seen_salary_tour', 'true')
    d.drive()

    // LOGIC THOÁT 4: Nếu user click thẳng vào ô Chọn Tháng -> Tắt Tour ngay lập tức để mở Dropdown chọn tháng
    setTimeout(() => {
      if (driverRef.current !== d) return
      const monthEl = document.querySelector('.salary-month-selector')
      if (monthEl) {
        const handleMonthClick = () => {
          monthEl.removeEventListener('click', handleMonthClick)
          monthClickCleanupRef.current = null
          destroyTour()
        }
        monthEl.addEventListener('click', handleMonthClick, { once: true })
        monthClickCleanupRef.current = () => {
          monthEl.removeEventListener('click', handleMonthClick)
        }
      }
    }, 200)

  }, [destroyTour])

  // Dọn dẹp bắt buộc khi component unmount
  useEffect(() => destroyTour, [destroyTour])

  useEffect(() => {
    if (isLoading) return
    if (localStorage.getItem('has_seen_salary_tour')) return

    // Hủy tour/instance cũ (nếu có) trước khi tạo hiệu ứng mới
    destroyTour()

    tourTimerRef.current = setTimeout(startTour, 600)

    // Dọn dẹp khi effect chạy lại hoặc unmount
    return () => destroyTour()
  }, [startTour, destroyTour, isLoading])

  /* ── Pinch zoom phiếu lương — phóng như ảnh ───────────────────
     KHÔNG dùng CSS `zoom`: zoom bắt trình duyệt dàn lại bảng
     (chữ xuống dòng khác, hàng tự co giãn) nên không giống ảnh.
     Tờ phiếu giữ nguyên kích thước layout cố định, chỉ phóng
     bằng transform: scale() — toàn bộ tờ phiếu to lên như một
     tấm ảnh, không reflow. Khi chụm ngón chỉ sửa transform +
     kích thước khung cuộn trực tiếp trên DOM (rAF), không
     setState/render lại bảng mỗi frame nên mượt. Chạm đúp phóng
     200%/thu 100% có chuyển động quanh điểm chạm. Đổi tháng
     tự về 100%. */
  const clampSlipZoom = (z) => Math.min(3, Math.max(1, +z.toFixed(3)))

  const measureSlipBase = () => {
    const viewer = slipViewerRef.current
    const stage = slipStageRef.current
    const sheet = slipSheetRef.current
    if (!viewer || !stage || !sheet) return null
    if (!slipBaseRef.current) {
      /* Đo ở trạng thái chưa phóng: bỏ kích thước khung đã đặt,
         tờ phiếu về bề rộng tự nhiên rồi mới đo. */
      stage.style.width = ''
      stage.style.height = ''
      stage.style.marginLeft = ''
      stage.style.removeProperty('--slip-w')
      sheet.style.transform = 'scale(1)'
      slipBaseRef.current = { w: sheet.offsetWidth, h: sheet.offsetHeight }
    }
    return slipBaseRef.current
  }

  const applySlipZoom = (nextZoom, clientX, clientY, commit = false) => {
    const viewer = slipViewerRef.current
    const stage = slipStageRef.current
    const sheet = slipSheetRef.current
    const base = measureSlipBase()
    if (!viewer || !stage || !sheet || !base) return
    const oldZoom = slipZoomRef.current
    const next = clampSlipZoom(nextZoom)
    const cs = getComputedStyle(viewer)
    const padL = parseFloat(cs.paddingLeft) || 0
    const padT = parseFloat(cs.paddingTop) || 0
    const padR = parseFloat(cs.paddingRight) || 0
    const innerW = viewer.clientWidth - padL - padR
    const marginFor = (z) => Math.max(0, (innerW - base.w * z) / 2)
    const rect = viewer.getBoundingClientRect()
    const viewX = clientX != null ? clientX - rect.left : innerW / 2
    const viewY = clientY != null ? clientY - rect.top : viewer.clientHeight / 2
    /* Điểm nội dung dưới ngón tay (toạ độ tờ phiếu chưa phóng). */
    const contentX = (viewer.scrollLeft + viewX - padL - marginFor(oldZoom)) / oldZoom
    const contentY = (viewer.scrollTop + viewY - padT) / oldZoom
    stage.style.setProperty('--slip-w', `${base.w}px`)
    stage.style.width = `${base.w * next}px`
    stage.style.height = `${base.h * next}px`
    stage.style.marginLeft = `${marginFor(next)}px`
    sheet.style.transition = 'none'
    sheet.style.transformOrigin = '0 0'
    sheet.style.transform = `scale(${next})`
    viewer.scrollLeft = Math.max(0, padL + marginFor(next) + contentX * next - viewX)
    viewer.scrollTop = Math.max(0, padT + contentY * next - viewY)
    slipZoomRef.current = next
    viewer.classList.toggle('is-zoomed', next > 1.01)
    const badge = slipZoomBadgeRef.current
    if (badge) {
      badge.textContent = `${Math.round(next * 100)}% · Thu về 100%`
      badge.classList.toggle('show', next > 1.01)
    }
    if (commit) setSlipZoom(next)
  }

  /* Chạm đúp / nút thu về: phóng quanh điểm chạm như xem ảnh,
     xong mới chuẩn hoá khung cuộn. */
  const animateSlipZoom = (nextZoom, clientX, clientY) => {
    const viewer = slipViewerRef.current
    const sheet = slipSheetRef.current
    const base = measureSlipBase()
    if (!viewer || !sheet || !base) return
    const oldZoom = slipZoomRef.current
    const next = clampSlipZoom(nextZoom)
    const rect = viewer.getBoundingClientRect()
    const viewX = clientX != null ? clientX - rect.left : viewer.clientWidth / 2
    const viewY = clientY != null ? clientY - rect.top : viewer.clientHeight / 2
    const cs = getComputedStyle(viewer)
    const padL = parseFloat(cs.paddingLeft) || 0
    const padT = parseFloat(cs.paddingTop) || 0
    const padR = parseFloat(cs.paddingRight) || 0
    const innerW = viewer.clientWidth - padL - padR
    const marginOld = Math.max(0, (innerW - base.w * oldZoom) / 2)
    const contentX = (viewer.scrollLeft + viewX - padL - marginOld) / oldZoom
    const contentY = (viewer.scrollTop + viewY - padT) / oldZoom
    sheet.style.transition = 'transform .3s cubic-bezier(.22,.61,.36,1)'
    sheet.style.transformOrigin = `${contentX}px ${contentY}px`
    sheet.style.transform = `scale(${next})`
    slipZoomRef.current = next
    window.setTimeout(() => {
      applySlipZoom(next, rect.left + viewX, rect.top + viewY, true)
    }, 320)
  }

  useEffect(() => {
    slipBaseRef.current = null
    slipZoomRef.current = 1
    setSlipZoom(1)
    const raf = requestAnimationFrame(() => {
      const viewer = slipViewerRef.current
      if (viewer) { viewer.scrollLeft = 0; viewer.scrollTop = 0 }
      if (salaryData) applySlipZoom(1, null, null)
    })
    return () => cancelAnimationFrame(raf)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedMonth, salaryData])

  useEffect(() => {
    const onResize = () => {
      if (slipZoomRef.current > 1.01) return
      slipBaseRef.current = null
      requestAnimationFrame(() => applySlipZoom(1, null, null))
    }
    window.addEventListener('resize', onResize)
    window.addEventListener('orientationchange', onResize)
    return () => {
      window.removeEventListener('resize', onResize)
      window.removeEventListener('orientationchange', onResize)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const el = slipViewerRef.current
    if (!el || !salaryData) return
    let startDist = 0
    let startZoom = 1
    let gestureStartZoom = 1
    let lastTap = 0
    let tapX = 0
    let tapY = 0
    let moved = false
    let rafId = 0
    let pending = null
    const dist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY)
    const queueZoom = (z, x, y) => {
      pending = { z, x, y }
      if (rafId) return
      rafId = requestAnimationFrame(() => {
        rafId = 0
        if (pending) applySlipZoom(pending.z, pending.x, pending.y)
        pending = null
      })
    }
    const onStart = (e) => {
      if (e.touches.length === 2) {
        startDist = dist(e.touches)
        startZoom = slipZoomRef.current
        moved = true
      } else if (e.touches.length === 1) {
        tapX = e.touches[0].clientX
        tapY = e.touches[0].clientY
        moved = false
      }
    }
    const onMove = (e) => {
      if (e.touches.length === 2 && startDist > 0) {
        e.preventDefault()
        const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2
        const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2
        queueZoom(startZoom * dist(e.touches) / startDist, midX, midY)
      } else if (e.touches.length === 1) {
        if (Math.hypot(e.touches[0].clientX - tapX, e.touches[0].clientY - tapY) > 12) moved = true
      }
    }
    const onEnd = (e) => {
      if (e.touches.length === 0 && !moved && e.changedTouches.length === 1) {
        const nowTap = Date.now()
        if (nowTap - lastTap < 320) {
          lastTap = 0
          const t = e.changedTouches[0]
          animateSlipZoom(slipZoomRef.current > 1.05 ? 1 : 2, t.clientX, t.clientY)
        } else {
          lastTap = nowTap
        }
      }
      if (e.touches.length < 2 && startDist > 0) {
        startDist = 0
        setSlipZoom(slipZoomRef.current)
      }
    }
    /* Safari/iOS PWA dùng gesture event thay cho touch pinch. */
    const onGestureStart = (e) => { e.preventDefault(); gestureStartZoom = slipZoomRef.current }
    const onGestureChange = (e) => {
      e.preventDefault()
      if (e.scale) queueZoom(gestureStartZoom * e.scale, e.clientX || tapX, e.clientY || tapY)
    }
    const onGestureEnd = (e) => { e.preventDefault(); setSlipZoom(slipZoomRef.current) }
    el.addEventListener('touchstart', onStart, { passive: true })
    el.addEventListener('touchmove', onMove, { passive: false })
    el.addEventListener('touchend', onEnd, { passive: true })
    el.addEventListener('touchcancel', onEnd, { passive: true })
    el.addEventListener('gesturestart', onGestureStart, { passive: false })
    el.addEventListener('gesturechange', onGestureChange, { passive: false })
    el.addEventListener('gestureend', onGestureEnd, { passive: false })
    return () => {
      if (rafId) cancelAnimationFrame(rafId)
      el.removeEventListener('touchstart', onStart)
      el.removeEventListener('touchmove', onMove)
      el.removeEventListener('touchend', onEnd)
      el.removeEventListener('touchcancel', onEnd)
      el.removeEventListener('gesturestart', onGestureStart)
      el.removeEventListener('gesturechange', onGestureChange)
      el.removeEventListener('gestureend', onGestureEnd)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [salaryData])

  const resetSlipZoom = () => {
    const viewer = slipViewerRef.current
    if (!viewer) return
    const rect = viewer.getBoundingClientRect()
    animateSlipZoom(1, rect.left + viewer.clientWidth / 2, rect.top + viewer.clientHeight / 2)
  }

  /* ── Sync Picker Year with Selected Month ── */
  useEffect(() => {
    if (selectedMonth) {
      setPickerYear(parseInt(selectedMonth.split('-')[0], 10))
    }
  }, [selectedMonth])

  /* ── Click outside to close picker ── */
  useEffect(() => {
    const handleClickOutside = (e) => {
      if (pickerRef.current && !pickerRef.current.contains(e.target)) {
        setShowPicker(false)
      }
    }
    if (showPicker) document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [showPicker])

  /* ── Month navigation ── */
  const now = new Date()
  const capMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
  const nextDisabled = selectedMonth >= capMonth

  const navigate = (dir) => {
    const [y, m] = selectedMonth.split('-').map(Number)
    const d = new Date(y, m - 1 + dir, 1)
    const next = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
    if (next > capMonth) return
    
    setHasRequested(true)
    changeMonth(next)
    setPwd('')
    setPwdError('')
    fetchSalarySlip(next)
  }

  /* Chỉ chọn tháng ở thanh trên cùng; không hiện thêm nút/chip tháng
     ở thân trang để tránh trùng và gây rối. */
  const handleSelectMonth = (monthIndex) => {
    const next = `${pickerYear}-${String(monthIndex + 1).padStart(2, '0')}`
    if (next > capMonth) return
    
    setShowPicker(false)
    setHasRequested(true)
    changeMonth(next)
    setPwd('')
    setPwdError('')
    fetchSalarySlip(next)
  }

  /* ── Password submit ── */
  const handleClosePwd = () => {
    stopFaceCamera(); setFaceMode(false)
    destroyTour()
    setPwd('')
    setPwdError('')
    setHasRequested(false)
    changeMonth(selectedMonth)
  }

  const handleSubmit = () => {
    destroyTour()
    if (!pwd.trim()) { setPwdError('Vui lòng nhập mật khẩu'); return }
    setPwdError('')
    fetchSalarySlip(selectedMonth, pwd)
  }

  const handleKeyDown = (e) => {
    destroyTour()
    if (e.key === 'Enter') handleSubmit()
  }

  const handlePwdChange = (e) => {
    destroyTour()
    setPwd(e.target.value)
  }

  const handlePwdFocus = () => destroyTour()


  /* Mở phiếu lương bằng khuôn mặt song song mật khẩu (1.0.324):
     quét mặt verify 1:1 đúng mã đăng nhập ở backend/vệ tinh. */
  const [faceReady, setFaceReady] = useState(false)
  const autoScan = useRef(false)
  const stopFaceCamera = () => {
    autoScan.current = false
    setFaceReady(false)
    try { faceStreamRef.current?.getTracks().forEach((t) => t.stop()) } catch (_) {}
    faceStreamRef.current = null
  }
  useEffect(() => () => stopFaceCamera(), [])
  const startFaceCamera = async () => {
    destroyTour(); setPwdError(''); setFaceMode(true)
    try {
      const stream = await navigator.mediaDevices.getUserMedia(faceCameraOptions)
      if (!faceVideoRef.current) {
        stream.getTracks().forEach(track => track.stop())
        return false
      }
      faceStreamRef.current = stream
      if (faceVideoRef.current) {
        autoScan.current = true
        faceVideoRef.current.srcObject = stream
        await faceVideoRef.current.play().catch(() => {})
      }
    } catch (_) {
      setFaceMode(false)
      setPwdError('Không mở được camera. Hãy kiểm tra quyền truy cập camera.')
    }
  }
  // A tap on “Mở bằng khuôn mặt” starts exactly one attempt. A resumed
  // camera or a failed match must never submit another scan automatically.
  const onFacePlaying = () => {
    setFaceReady(true)
    if (!autoScan.current) return
    autoScan.current = false
    submitFaceUnlock()
  }
  const submitFaceUnlock = async () => {
    const video = faceVideoRef.current
    if (!video || !video.videoWidth) { setPwdError('Camera chưa sẵn sàng, thử lại.'); return }
    setFaceBusy(true); setPwdError('')
    try {
      const proof = await capture()
      if (!proof) { setPwdError('Chưa lấy được khung hình. Thử lại.'); return }
      await fetchSalarySlip(selectedMonth, '', proof)
      stopFaceCamera(); setFaceMode(false)
    } catch (err) {
      const detail = err.response?.data?.detail
      setPwdError(typeof detail === 'string' && err.response.status !== 401
        ? detail : 'Chưa xác thực được khuôn mặt. Vui lòng thử lại.')
    } finally { setFaceBusy(false) }
  }

  const handleDownloadPdf = async () => {
    setPdfMsg(null)
    try {
      await downloadPdf(selectedMonth, pwd)
      setPdfMsg({ type: 'success', text: 'Đã tải PDF' })
    } catch (err) {
      setPdfMsg({ type: 'error', text: err.message })
    }
    setTimeout(() => setPdfMsg(null), 3000)
  }

  const d = salaryData

  /* ────────────── RENDER ────────────── */
  return (
    <div className="salary-container">

      {/* Password overlay */}
      {!isLoading && needPassword && (
        <div className="salary-pwd-overlay">
          <div className={`salary-pwd-modal${faceMode ? ' is-camera' : ''}`} role="dialog" aria-modal="true" aria-labelledby="salary-unlock-title">
            <div className="salary-unlock-header">
              <h3 id="salary-unlock-title" className="salary-pwd-heading">Mở phiếu lương</h3>
              <button disabled={faceBusy} className="salary-pwd-close" onClick={handleClosePwd} aria-label="Đóng">
                <X size={20} />
              </button>
            </div>
            {faceMode ? (
              <div className="salary-face-box">
                <FaceCamera scanStage={scanStage} videoRef={faceVideoRef} cameraOn={faceReady} busy={faceBusy} onPlaying={onFacePlaying} />
                <div className="salary-face-actions">
                  <button onClick={submitFaceUnlock} aria-busy={faceBusy} disabled={faceBusy || !faceReady} className="salary-btn salary-btn-primary">
                    <ScanFace size={18} /> {faceBusy ? 'Đang quét…' : faceReady ? 'Quét lại' : 'Đang mở…'}
                  </button>
                  <button disabled={faceBusy} onClick={() => { stopFaceCamera(); setFaceMode(false) }} className="salary-btn">{faceOnly ? 'Quay lại' : 'Nhập mật khẩu'}</button>
                </div>
              </div>
            ) : (
              <button onClick={startFaceCamera} className="salary-face-open-btn">
                <ScanFace size={20} /> Mở bằng khuôn mặt
              </button>
            )}
            {!faceMode && !faceOnly && (<div className="salary-pwd-row">
              <input
                type="password"
                value={pwd}
                onChange={handlePwdChange}
                onFocus={handlePwdFocus}
                onKeyDown={handleKeyDown}
                placeholder="Mật khẩu phiếu lương"
                className={`salary-pwd-input${pwdError ? ' input-error' : ''}`}
                autoFocus
              />
              <button onClick={handleSubmit} className="salary-btn salary-btn-primary">Xem</button>
            </div>)}
            {pwdError && <p className="salary-pwd-error">{pwdError}</p>}
            {error && (
              <p className="salary-pwd-error">{error}</p>
            )}
          </div>
        </div>
      )}

      {/* Top bar */}
      <div className="salary-header">
        <div className="salary-controls">
          
          {/* Bộ điều hướng tháng kèm Custom Picker */}
          <div className="salary-month-selector" ref={pickerRef}>
            <button className="salary-month-nav-btn" onClick={() => navigate(-1)} title="Tháng trước">
              <ChevronLeft size={16} />
            </button>
            
            <button 
              className="salary-month-display" 
              onClick={() => setShowPicker(!showPicker)} 
              title="Chọn tháng"
            >
              <Calendar size={16} />
              <span> {parseMonth(selectedMonth)[0]}/{parseMonth(selectedMonth)[1]}</span>
            </button>
            
            <button className="salary-month-nav-btn" onClick={() => navigate(1)} disabled={nextDisabled} title="Tháng sau">
              <ChevronRight size={16} />
            </button>

            {/* Custom Month Picker Popup */}
            {showPicker && (
              <div className="salary-picker-popup">
                <div className="salary-picker-header">
                  <button className="salary-picker-nav" onClick={() => setPickerYear(y => y - 1)}>
                    <ChevronLeft size={16} />
                  </button>
                  <span className="salary-picker-year">{pickerYear}</span>
                  <button 
                    className="salary-picker-nav" 
                    onClick={() => setPickerYear(y => y + 1)}
                    disabled={pickerYear >= now.getFullYear()}
                  >
                    <ChevronRight size={16} />
                  </button>
                </div>
                <div className="salary-picker-grid">
                  {MONTH_NAMES.map((mName, index) => {
                    const monthValue = `${pickerYear}-${String(index + 1).padStart(2, '0')}`;
                    const isDisabled = monthValue > capMonth;
                    const isActive = monthValue === selectedMonth;

                    return (
                      <button
                        key={index}
                        className={`salary-picker-cell ${isActive ? 'active' : ''}`}
                        disabled={isDisabled}
                        onClick={() => handleSelectMonth(index)}
                      >
                        {mName}
                      </button>
                    )
                  })}
                </div>
              </div>
            )}
          </div>

        </div>
      </div>

      {pdfMsg && (
        <div className={`salary-pdf-msg ${pdfMsg.type}`}>
          {pdfMsg.type === 'success' ? <Check size={14} /> : <AlertCircle size={14} />}
          {pdfMsg.text}
        </div>
      )}

      {/* Body */}
      <div className="salary-content">
        {/* Loading */}
        {isLoading && (
          <div className="salary-state">
            <Loader size={40} className="spin" />
            <p className="salary-state-title">Đang tải...</p>
          </div>
        )}

        {/* Error */}
        {!isLoading && !needPassword && error && (
          <div className="salary-state">
            <p className="salary-state-title salary-state-error">{error}</p>
          </div>
        )}

        {/* Initial state — chỉ chọn tháng ở thanh trên cùng */}
        {!isLoading && !needPassword && !error && !salaryData && !hasRequested && (
          <div className="salary-state">
            <Lock size={40} className="salary-state-muted" />
            <p className="salary-state-title">Chọn tháng ở thanh trên để xem phiếu lương</p>
          </div>
        )}

        {/* No data for this month */}
        {!isLoading && !needPassword && !error && !salaryData && hasRequested && (
          <div className="salary-state">
            <p className="salary-state-title">
              Chưa có phiếu lương tháng {parseMonth(selectedMonth)[0]}/{parseMonth(selectedMonth)[1]}
            </p>
          </div>
        )}

        {/* Salary slip */}
        {!isLoading && !needPassword && !error && salaryData && (
          <div
            ref={slipViewerRef}
            className={`salary-viewer pdf-paper-wrapper${slipZoom > 1.01 ? ' is-zoomed' : ''}`}
            aria-label="Phiếu lương — chụm hai ngón tay để phóng to, chạm đúp để phóng hoặc thu"
          >
            <div ref={slipStageRef} className="salary-zoom-stage">
            <div ref={slipSheetRef} className="pdf-a4-portrait">
              {/* ... Toàn bộ nội dung PDF phiếu lương giữ nguyên ... */}
              <div className="pdf-header">
                <div className="pdf-company-info">
                  <strong>CÔNG TY TNHH CÁNH ĐỒNG VÀNG (GOLDEN FARM)</strong><br />
                  7 Đường số 5, Phường An Khánh, TP. Hồ Chí Minh
                </div>
                <div className="pdf-title">PHIẾU LƯƠNG THÁNG {d.MONTH}/{d.YEAR}</div>
                <div className="pdf-date">Ngày thanh toán: {paymentDate ? new Date(paymentDate).toLocaleDateString('vi-VN') : (uploadDate ? new Date(uploadDate).toLocaleDateString('vi-VN') : '--/--/----')}</div>
              </div>
              
              <table className="pdf-info-table">
                <tbody>
                  <tr>
                    <td width="50%"><strong>Họ và tên:</strong> {d.NAME}</td>
                    <td width="50%"><strong>Mã nhân viên:</strong> {d.ID}</td>
                  </tr>
                  <tr>
                    <td><strong>Chức danh công việc:</strong> {d.CHUCVU}</td>
                    <td><strong>Phòng ban:</strong> {d.PB}</td>
                  </tr>
                  <tr>
                    <td><strong>Ngày vào làm:</strong> {d.NVL}</td>
                    <td></td>
                  </tr>
                </tbody>
              </table>

              <table className="pdf-main-table">
                <thead>
                  <tr className="bg-yellow bold">
                    <th colSpan="2">THÔNG TIN TÍNH LƯƠNG</th>
                    <th colSpan="2">CÁC KHOẢN THU NHẬP (A)</th>
                    <th width="5%">đồng</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td width="22%">Mức lương</td><td width="15%" className="text-right">{d.ML}</td>
                    <td width="30%">Tiền lương</td><td width="23%" className="text-right">{d.TL}</td><td className="text-center">đồng</td>
                  </tr>
                  <tr>
                    <td>Mức trợ cấp tiền ăn</td><td className="text-right">{d.MTCTA}</td>
                    <td>Trợ cấp tiền ăn</td><td className="text-right">{d.TCTA}</td><td className="text-center">đồng</td>
                  </tr>
                  <tr>
                    <td>Mức trợ cấp điện thoại</td><td className="text-right">{d.MTCDT}</td>
                    <td>Trợ cấp điện thoại</td><td className="text-right">{d.TCDT}</td><td className="text-center">đồng</td>
                  </tr>
                  <tr>
                    <td>Mức trợ cấp xăng xe</td><td className="text-right">{d.MTCXX}</td>
                    <td>Trợ cấp xăng xe</td><td className="text-right">{d.TCXX}</td><td className="text-center">đồng</td>
                  </tr>
                  <tr>
                    <td>Mức hiệu quả &amp; tuân thủ</td><td className="text-right">{d.MHQTT}</td>
                    <td>Hiệu quả và tuân thủ</td><td className="text-right">{d.HQTT}</td><td className="text-center">đồng</td>
                  </tr>
                  <tr>
                    <td>Mức trợ cấp / phụ cấp khác</td><td className="text-right">{d.MTCPCK}</td>
                    <td>Trợ cấp / phụ cấp khác</td><td className="text-right">{d.TCPCK}</td><td className="text-center">đồng</td>
                  </tr>
                  <tr>
                    <td>Ngày công chuẩn trong tháng</td><td className="text-right">{d.NCCTT}</td>
                    <td>Trợ cấp ca đêm</td><td className="text-right">{d.TCCD}</td><td className="text-center">đồng</td>
                  </tr>
                  <tr>
                    <td>Ngày công hưởng lương</td><td className="text-right">{d.NCHL}</td>
                    <td>Lương tăng ca</td><td className="text-right">{d.LTC}</td><td className="text-center">đồng</td>
                  </tr>
                  <tr>
                    <td>Giờ công ca đêm</td><td className="text-right">{d.NCCD}</td>
                    <td>Truy lĩnh/ Cộng</td><td className="text-right">{d.TLC}</td><td className="text-center">đồng</td>
                  </tr>
                  <tr>
                    <td>Giờ chờ / di chuyển</td><td className="text-right">{d.GCDC}</td>
                    <td>Truy thu</td><td className="text-right">{d.TT}</td><td className="text-center">đồng</td>
                  </tr>
                  <tr>
                    <td>Giờ tăng ca ngày thường</td><td className="text-right">{d.GTCNT}</td>
                    <td>Khác</td><td className="text-right">{d.K}</td><td className="text-center">đồng</td>
                  </tr>
                  <tr>
                    <td>Giờ tăng ca ngày nghỉ</td><td className="text-right">{d.GTCNN}</td>
                    <td></td><td></td><td></td>
                  </tr>
                  <tr>
                    <td>Giờ tăng ca ngày Lễ, Tết</td><td className="text-right">{d.GTCNLT ?? d.GTCLT ?? 0}</td>
                    <td></td><td></td><td></td>
                  </tr>
                  <tr>
                    <td>Giờ tăng ca đêm ngày thường</td><td className="text-right">{d.GTCDNT ?? 0}</td>
                    <td></td><td></td><td></td>
                  </tr>
                  <tr>
                    <td>Giờ tăng ca đêm ngày nghỉ</td><td className="text-right">{d.GTCDNN ?? 0}</td>
                    <td></td><td></td><td></td>
                  </tr>
                  <tr>
                    <td>Giờ tăng ca đêm ngày Lễ, Tết</td><td className="text-right">{d.GTCDNLT ?? d.GTCDLT ?? 0}</td>
                    <td></td><td></td><td></td>
                  </tr>
                  <tr>
                    <td>Tỷ lệ hưởng HQ&amp;TT</td><td className="text-right">{d.TLDGHQTT}</td>
                    <td></td><td></td><td></td>
                  </tr>
                  <tr>
                    <td>Số người phụ thuộc</td><td className="text-right">{d.SNPT}</td>
                    <td colSpan="2" className="bg-yellow bold">CÁC KHOẢN KHẤU TRỪ (B)</td>
                    <td className="bg-yellow text-center bold">đồng</td>
                  </tr>
                  <tr>
                    <td colSpan="2" className="no-border-left"></td>
                    <td>BHXH, YT, TN (10.5%)</td><td className="text-right">{d.BHXH}</td><td className="text-center">đồng</td>
                  </tr>
                  <tr>
                    <td colSpan="2" className="no-border-left"></td>
                    <td>Thuế TNCN</td><td className="text-right">{d.TTNCN}</td><td className="text-center">đồng</td>
                  </tr>
                  <tr>
                    <td colSpan="2" className="no-border-left"></td>
                    <td>Đoàn phí</td><td className="text-right">{d.DP}</td><td className="text-center">đồng</td>
                  </tr>
                  <tr>
                    <td colSpan="2" className="no-border-left"></td>
                    <td className="bg-yellow bold">THỰC NHẬN (A-B)</td>
                    <td className="bg-yellow text-right bold">{d.TN}</td>
                    <td className="bg-yellow text-center bold">đồng</td>
                  </tr>
                </tbody>
              </table>

              <div className="pdf-notes">Ghi chú: {d.GC || '0'}</div>

              <table className="pdf-tracking-table">
                <thead>
                  <tr className="bg-yellow bold text-center">
                    <th>THEO DÕI</th>
                    <th>Tồn đầu kỳ</th>
                    <th>Phát sinh có</th>
                    <th>Sử dụng</th>
                    <th>Tồn cuối kỳ</th>
                  </tr>
                </thead>
                <tbody>
                  <tr className="text-center">
                    <td className="text-left">Phép năm</td>
                    <td>{d.PNT}</td><td>{d.PNPS}</td><td>{d.PNSD}</td><td>{d.PNCK}</td>
                  </tr>
                  <tr className="text-center">
                    <td className="text-left">Giờ tích lũy (nghỉ bù)</td>
                    <td>{d.TLT}</td><td>{d.TLPS}</td><td>{d.TLSD}</td><td>{d.TLCK}</td>
                  </tr>
                </tbody>
              </table>

              <div className="pdf-footer">
                Mọi thắc mắc (nếu có), anh/chị vui lòng liên hệ <span className="text-red bold">0902.180.900</span> để được giải đáp/ hướng dẫn.
              </div>

            </div>
            </div>
          </div>
        )}
        {salaryData && (
          <button ref={slipZoomBadgeRef} type="button" className={`salary-zoom-reset${slipZoom > 1.01 ? ' show' : ''}`} onClick={resetSlipZoom} aria-label="Thu phiếu lương về 100 phần trăm">
            {Math.round(slipZoom * 100)}% · Thu về 100%
          </button>
        )}
      </div>
    </div>
  )
}