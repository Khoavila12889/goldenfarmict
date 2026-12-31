import React from 'react'
import { ScanFace, ArrowLeft, ArrowRight, ArrowUp, ArrowDown } from 'lucide-react'
import './FaceCheckCard.css'

export const faceCameraOptions = {
  video: { facingMode: 'user', width: { ideal: 720 }, height: { ideal: 960 } },
  audio: false,
}

export const ENROLL_STEPS = [
  'Nhìn thẳng vào khung',
  'Quay mặt sang trái nhẹ',
  'Quay mặt sang phải nhẹ',
  'Ngẩng mặt lên nhẹ',
  'Cúi mặt xuống nhẹ',
]

export default function FaceCamera({ videoRef, viewportRef, cameraOn, onPlaying, busy, success,
  creatingTemplate, recording, enrollStep, enrollPhase, enrollImages = [],
  guideOverlayText = 'Đủ sáng · mặt trong khung oval' }) {
  const Direction = [ScanFace, ArrowLeft, ArrowRight, ArrowUp, ArrowDown][enrollStep]
  return (
      <div className={`face-viewport gf-camera ${creatingTemplate || busy ? "is-scanning" : ""}`} ref={viewportRef}>
        <video ref={videoRef} autoPlay onPlaying={onPlaying} playsInline muted className={cameraOn ? 'is-on' : ''} />
        <div className="face-oval" aria-hidden="true" />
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
          <div className={`face-guide-overlay ${recording ? 'is-recording' : ''} ${enrollPhase ? `is-${enrollPhase}` : ''}`} role="status" aria-live="polite">
            {recording && Direction && <Direction size={16} aria-hidden="true" />}
            <span className="face-guide-overlay-text">{guideOverlayText}</span>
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
