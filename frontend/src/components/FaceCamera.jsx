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

const neutral = 'Đưa mặt vào trong khung oval'
const ready = 'Đủ sáng · mặt trong khung oval'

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

async function widenCamera(track) {
  try {
    const zoom = track.getCapabilities?.().zoom
    if (Number.isFinite(zoom?.min)) {
      await track.applyConstraints({ ...faceCameraOptions.video, advanced: [{ zoom: zoom.min }] })
    }
  } catch {
    // Some WebViews report zoom but reject constraints. Keep the original stream.
  }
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
    widenCamera(track)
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
          context.drawImage(video, 0, 0, width, height)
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
export function useFaceChallenge(videoRef) {
  const [motion, setMotion] = useState('')
  const active = useRef(false)
  const capture = async () => {
    if (active.current) return null
    active.current = true
    const video = videoRef.current
    const stream = video?.srcObject
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
    try {
      if (!video || !stream) return null
      setMotion('front')
      await wait(200)
      for (let i = 0; video.readyState < 2 && i < 10; i++) await wait(50)
      const canvas = document.createElement('canvas')
      const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight))
      canvas.width = Math.round(video.videoWidth * scale)
      canvas.height = Math.round(video.videoHeight * scale)
      const ctx = canvas.getContext('2d')
      const images = []
      const start = performance.now()
      const challenge = crypto.getRandomValues(new Uint8Array(1))[0] & 1 ? 'left' : 'right'
      for (const offset of [0, 400, 800, 1200]) {
        if (offset) await wait(Math.max(0, start + offset - performance.now()))
        if (videoRef.current !== video || video.srcObject !== stream ||
            video.paused || video.readyState < 2 || document.hidden ||
            !canvas.width || !canvas.height || performance.now() - start > 1500) return null
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
        images.push(canvas.toDataURL('image/jpeg', 0.88).split(',')[1])
        if (!offset) setMotion(challenge)
      }
      return { images, challenge }
    } finally {
      active.current = false
      setMotion('')
    }
  }
  return { motion, capture }
}

export default function FaceCamera({ motion, videoRef, viewportRef, cameraOn, onPlaying, busy, success,
  creatingTemplate, recording, enrollStep, enrollPhase, enrollImages = [],
  guideOverlayText }) {
  const ovalRef = useRef(null)
  const guide = useFaceGuide(videoRef, ovalRef, cameraOn)
  const correction = cameraOn && guide !== neutral && guide !== ready
  const showStep = recording && !correction
  const message = motion === 'left' ? 'Quay mặt sang trái'
    : motion === 'right' ? 'Quay mặt sang phải'
    : motion === 'front' ? 'Nhìn thẳng vào khung'
    : recording
    ? (correction ? guide : guideOverlayText || neutral)
    : busy === 'record' || enrollImages.length === 5
      ? guideOverlayText
      : cameraOn ? guide : neutral
  const Direction = motion === 'left' ? ArrowLeft : motion === 'right' ? ArrowRight
    : motion ? ScanFace : [ScanFace, ArrowLeft, ArrowRight, ArrowUp, ArrowDown][enrollStep]
  return (
      <div className={`face-viewport gf-camera ${creatingTemplate || busy ? "is-scanning" : ""}`} ref={viewportRef}>
        <video ref={videoRef} autoPlay onPlaying={onPlaying} playsInline muted className={cameraOn ? 'is-on' : ''} />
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
          <div className={`face-guide-overlay ${recording ? 'is-recording' : ''} ${enrollPhase ? `is-${enrollPhase}` : ''}`} style={motion ? { top: '68%', bottom: 'auto' } : undefined} role="status" aria-live="polite">
            {(motion || showStep) && Direction && <Direction size={16} aria-hidden="true" />}
            <span className="face-guide-overlay-text">{message}</span>
            {recording && <span className="face-guide-dots" aria-hidden="true">
              {ENROLL_STEPS.map((step, i) => (
                <span
                  key={step}
                  className={enrollImages.length === 5 || enrollStep > i ? 'is-done' : enrollStep === i ? 'is-active' : ''}
                />
              ))}
            </span>}
          </div>
      </div>

  )
}
