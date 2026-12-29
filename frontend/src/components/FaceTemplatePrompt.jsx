import React, { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { ScanFace, Video, CheckCircle2 } from 'lucide-react'
import { getMyFaceTemplate } from '../services/api'
import { isGpsPlatformAllowed } from '../services/platform'
import './FaceTemplatePrompt.css'

// Popup như tour Phiếu lương: mỗi lần mở app, user chưa có mẫu khuôn
// mặt được nhắc tạo mẫu (chưa mẫu thì chưa chấm IN/OUT được). Bấm
// "Để sau" chỉ tắt trong lần mở này, mở app lần sau nhắc lại tới khi
// đã tạo mẫu. Chờ tour Phiếu lương xong mới hiện, không chồng popup.
let shownThisOpen = false

export default function FaceTemplatePrompt({ tourActive }) {
  const [show, setShow] = useState(false)
  const location = useLocation()
  const navigate = useNavigate()

  useEffect(() => {
    if (tourActive || shownThisOpen || show) return undefined
    if (location.pathname.startsWith('/cham-cong-gps')) return undefined
    if (!isGpsPlatformAllowed()) return undefined
    let alive = true
    const timer = setTimeout(async () => {
      try {
        const res = await getMyFaceTemplate()
        if (alive && res?.data?.has_template === false && res?.data?.status !== 'pending' && !shownThisOpen) {
          shownThisOpen = true
          setShow(true)
        }
      } catch { /* không rõ trạng thái mẫu thì không popup */ }
    }, 700)
    return () => { alive = false; clearTimeout(timer) }
  }, [tourActive, location.pathname, show])

  if (!show) return null
  return (
    <div className="face-prompt-overlay" role="presentation">
      <div className="face-prompt" role="alertdialog" aria-modal="true" aria-label="Cập nhật dữ liệu xác thực để chấm công">
        <span className="face-prompt-icon" aria-hidden="true"><ScanFace size={34} /></span>
        <h2>Cập nhật dữ liệu xác thực</h2>
        <p>Bạn chưa có dữ liệu xác thực nên chưa chấm công IN/OUT được. Cập nhật chỉ mất khoảng 1 phút:</p>
        <ol className="face-prompt-steps">
          <li><span>1</span> Vào <strong>Chấm công GPS</strong>, nhìn vào khung hình</li>
          <li><span>2</span> <Video size={15} aria-hidden="true" /> Quay video 5 giây theo hướng dẫn từng góc mặt</li>
          <li><span>3</span> <CheckCircle2 size={15} aria-hidden="true" /> Gửi dữ liệu, admin duyệt xong thì bấm <strong>Chấm công IN/OUT</strong></li>
        </ol>
        <button
          type="button"
          className="face-prompt-primary"
          autoFocus
          onClick={() => { setShow(false); navigate('/cham-cong-gps?face=create') }}
        >
          Cập nhật ngay
        </button>
        <button type="button" className="face-prompt-later" onClick={() => setShow(false)}>
          Để sau
        </button>
      </div>
    </div>
  )
}
