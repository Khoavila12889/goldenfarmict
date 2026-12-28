import { createPortal } from 'react-dom'
import React, { useCallback, useEffect, useId, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { X, Send, ImagePlus, MessageSquareText, CheckCircle2, ChevronRight } from 'lucide-react'
import { submitFeedback, getFeedback, updateFeedback, getFeedbackImage, apiErrorMessage } from '../services/api'
import { APP_VERSION } from '../version'
import './FeedbackBot.css'

// Bot góp ý cải thiện — mobile: mục "Góp ý cải thiện" trong Tài khoản
// (bỏ bong bóng nổi 2026-12-15, chat đã có ở thanh đáy + Dashboard);
// desktop: nút góc dưới phải như cũ. User gửi góp ý kèm trang đang xem
// + bản app + ảnh chụp; admin xử lý/trả lời ngay trong panel.
const CATEGORIES = [
  { key: 'loi', label: 'Báo lỗi' },
  { key: 'gop_y', label: 'Góp ý cải thiện' },
  { key: 'tinh_nang', label: 'Đề xuất tính năng' },
  { key: 'khac', label: 'Khác' },
]
const STATUS_OPTIONS = [
  { key: 'moi', label: 'Mới' },
  { key: 'dang_xu_ly', label: 'Đang xử lý' },
  { key: 'da_xong', label: 'Đã xong' },
  { key: 'tu_choi', label: 'Không thực hiện' },
]
const PAGE_LABELS = {
  '/': 'Trang chủ', '/orders': 'Đơn hàng', '/chat': 'Chat', '/todos': 'Công việc',
  '/documents': 'Tài liệu', '/booking': 'Đặt phòng', '/attendance': 'Chấm công',
  '/reports': 'Báo cáo', '/ncud': 'Nghiên cứu ứng dụng', '/profile': 'Tài khoản',
}
const pageLabel = path => PAGE_LABELS[path] || path

// Thư ký thân thiện — avatar SVG động kiểu GIF (nhẹ, nét, không file ảnh):
// vẫy tay chào định kỳ, chớp mắt, gật nhẹ; hover vẫy nhanh hơn.
export function SecretaryAvatar({ size = 40 }) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '')
  return (
    <svg className="fb-secretary" width={size} height={size} viewBox="0 0 64 64" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={`fb-sec-bg-${uid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#e8f7ec" />
          <stop offset="100%" stopColor="#c9ecd2" />
        </linearGradient>
        <clipPath id={`fb-sec-clip-${uid}`}><circle cx="32" cy="32" r="31" /></clipPath>
      </defs>
      <circle cx="32" cy="32" r="31" fill={`url(#fb-sec-bg-${uid})`} />
      <g clipPath={`url(#fb-sec-clip-${uid})`}>
        <g className="fb-sec-bob">
          {/* tay vẫy (phải) */}
          <g className="fb-sec-wave">
            <path d="M46 44 Q54 38 55 28" fill="none" stroke="#0a5b35" strokeWidth="7" strokeLinecap="round" />
            <circle cx="55" cy="25" r="4.6" fill="#ffd9b8" />
            <path d="M52.5 21.5 v-3 M55.5 21 v-3.4 M58.3 22 l1.6-2.8" stroke="#ffd9b8" strokeWidth="2.4" strokeLinecap="round" />
          </g>
          {/* thân áo vest */}
          <path d="M12 64 Q14 48 32 47 Q50 48 52 64 Z" fill="#0a5b35" />
          <path d="M26 47.5 L32 58 L38 47.5 Q32 45.8 26 47.5 Z" fill="#ffffff" />
          <path d="M29.5 50.5 L32 55 L34.5 50.5 L32 49 Z" fill="#7ed957" />
          {/* cổ + mặt */}
          <rect x="28.5" y="40" width="7" height="8" rx="3" fill="#f4c69b" />
          <ellipse cx="32" cy="30" rx="13" ry="14" fill="#ffd9b8" />
          {/* tóc búi thư ký */}
          <circle cx="32" cy="13.5" r="5.5" fill="#4a2c1a" />
          <path d="M18.5 31 Q17 14 32 14 Q47 14 45.5 31 Q44 20 38 18.5 Q32 24 25 18.8 Q20 20.5 18.5 31 Z" fill="#4a2c1a" />
          {/* tai nghe + mic */}
          <path d="M18.8 28 Q18.5 15 32 14.6 Q45.5 15 45.2 28" fill="none" stroke="#14201a" strokeWidth="2.6" strokeLinecap="round" />
          <rect x="16.6" y="26" width="4.6" height="8" rx="2.3" fill="#14201a" />
          <rect x="42.8" y="26" width="4.6" height="8" rx="2.3" fill="#14201a" />
          <path d="M44.8 33.5 Q43 40 37.5 40.6" fill="none" stroke="#14201a" strokeWidth="2.2" strokeLinecap="round" />
          <circle cx="36.6" cy="40.7" r="2" fill="#7ed957" />
          {/* mắt chớp + mày + má hồng + cười */}
          <g className="fb-sec-eyes">
            <circle cx="26.5" cy="30" r="1.9" fill="#26201c" />
            <circle cx="37.5" cy="30" r="1.9" fill="#26201c" />
            <circle cx="27.2" cy="29.3" r="0.65" fill="#fff" />
            <circle cx="38.2" cy="29.3" r="0.65" fill="#fff" />
          </g>
          <path d="M23.8 26.2 Q26.5 24.9 29.2 26.2 M34.8 26.2 Q37.5 24.9 40.2 26.2" fill="none" stroke="#4a2c1a" strokeWidth="1.6" strokeLinecap="round" />
          <ellipse cx="22.6" cy="35" rx="3" ry="1.9" fill="#ffb3a0" opacity="0.75" />
          <ellipse cx="41.4" cy="35" rx="3" ry="1.9" fill="#ffb3a0" opacity="0.75" />
          <path className="fb-sec-smile" d="M27.5 36 Q32 40 36.5 36" fill="none" stroke="#b3543f" strokeWidth="2" strokeLinecap="round" />
          <circle cx="19.4" cy="37.5" r="1.5" fill="#f5c542" />
          <circle cx="44.6" cy="37.5" r="1.5" fill="#f5c542" />
        </g>
      </g>
      <circle cx="32" cy="32" r="30.4" fill="none" stroke="rgba(10,91,53,.28)" strokeWidth="1.4" />
    </svg>
  )
}

function resizeImage(file) {
  return new Promise((resolve, reject) => {
    const img = new Image()
    const url = URL.createObjectURL(file)
    img.onload = () => {
      URL.revokeObjectURL(url)
      const scale = Math.min(1, 1280 / Math.max(img.width, img.height))
      const canvas = document.createElement('canvas')
      canvas.width = Math.round(img.width * scale)
      canvas.height = Math.round(img.height * scale)
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height)
      resolve(canvas.toDataURL('image/jpeg', 0.82))
    }
    img.onerror = reject
    img.src = url
  })
}

export default function FeedbackBot({ variant = 'mobile' }) {
  const location = useLocation()
  const [open, setOpen] = useState(false)
  const [tab, setTab] = useState('send')
  const [category, setCategory] = useState('gop_y')
  const [content, setContent] = useState('')
  const [image, setImage] = useState('')
  const [sending, setSending] = useState(false)
  const [sent, setSent] = useState(false)
  const [error, setError] = useState('')
  const [mine, setMine] = useState([])
  const [all, setAll] = useState([])
  const [isAdmin, setIsAdmin] = useState(false)
  const [counts, setCounts] = useState({})
  const [statusFilter, setStatusFilter] = useState('')
  const [replyDraft, setReplyDraft] = useState({})
  const [imageUrls, setImageUrls] = useState({})
  const [nativeVersion, setNativeVersion] = useState('')
  const fileRef = useRef(null)

  useEffect(() => {
    if (variant !== 'account' || !window.Capacitor?.isNativePlatform?.()) return
    let alive = true
    import('@capacitor/app')
      .then(({ App }) => App.getInfo())
      .then(info => { if (alive && info?.version) setNativeVersion(info.version) })
      .catch(() => {})
    return () => { alive = false }
  }, [variant])

  const loadMine = useCallback(async () => {
    try {
      const res = await getFeedback('mine')
      setMine(res.data.items || [])
      setIsAdmin(Boolean(res.data.is_admin))
    } catch (_) { /* panel vẫn gửi được */ }
  }, [])

  const loadAll = useCallback(async () => {
    try {
      const res = await getFeedback('all', statusFilter)
      setAll(res.data.items || [])
      setCounts(res.data.counts || {})
    } catch (err) { setError(apiErrorMessage(err)) }
  }, [statusFilter])

  useEffect(() => { if (open) loadMine() }, [open, loadMine])
  useEffect(() => { if (open && tab === 'all') loadAll() }, [open, tab, loadAll])

  const pickImage = async file => {
    if (!file) return
    try { setImage(await resizeImage(file)) } catch (_) { setError('Không đọc được ảnh') }
  }

  const send = async () => {
    if (content.trim().length < 3 || sending) return
    setSending(true); setError('')
    try {
      await submitFeedback({
        category,
        content: content.trim(),
        page: `${pageLabel(location.pathname)} (${location.pathname})`,
        app_version: APP_VERSION,
        image_data_url: image || undefined,
      })
      setContent(''); setImage(''); setSent(true)
      loadMine()
      window.setTimeout(() => setSent(false), 4000)
    } catch (err) {
      setError(apiErrorMessage(err))
    } finally { setSending(false) }
  }

  const showImage = async id => {
    if (imageUrls[id]) { setImageUrls(u => ({ ...u, [id]: '' })); return }
    try {
      const res = await getFeedbackImage(id)
      setImageUrls(u => ({ ...u, [id]: URL.createObjectURL(res.data) }))
    } catch (_) { setError('Không tải được ảnh') }
  }

  const adminUpdate = async (item, patch) => {
    try {
      await updateFeedback(item.id, patch)
      loadAll()
    } catch (err) { setError(apiErrorMessage(err)) }
  }

  const renderItem = (item, admin) => (
    <article key={item.id} className="fb-item">
      <header>
        <span className={`fb-status fb-status-${item.status}`}>{item.status_label}</span>
        <small>{CATEGORIES.find(c => c.key === item.category)?.label || item.category} · {item.created_at.slice(0, 16)}</small>
      </header>
      {admin && <div className="fb-who">{item.user_name} ({item.user_code}){item.department ? ` · ${item.department}` : ''}</div>}
      <p>{item.content}</p>
      <small className="fb-meta">{item.page}{item.app_version ? ` · bản ${item.app_version}` : ''}</small>
      {item.has_image && (
        <button type="button" className="fb-img-btn" onClick={() => showImage(item.id)}>
          {imageUrls[item.id] ? 'Ẩn ảnh' : 'Xem ảnh đính kèm'}
        </button>
      )}
      {imageUrls[item.id] && <img className="fb-img" src={imageUrls[item.id]} alt="Ảnh góp ý" />}
      {item.reply && <div className="fb-reply"><b>IT trả lời:</b> {item.reply}</div>}
      {admin && (
        <div className="fb-admin">
          <select value={item.status} onChange={e => adminUpdate(item, { status: e.target.value })}>
            {STATUS_OPTIONS.map(s => <option key={s.key} value={s.key}>{s.label}</option>)}
          </select>
          <input
            placeholder="Trả lời người gửi…"
            value={replyDraft[item.id] ?? item.reply ?? ''}
            onChange={e => setReplyDraft(d => ({ ...d, [item.id]: e.target.value }))}
          />
          <button type="button" onClick={() => adminUpdate(item, { reply: replyDraft[item.id] ?? item.reply ?? '' })}>
            Gửi trả lời
          </button>
        </div>
      )}
    </article>
  )

  const renderPanel = panel => variant === 'assistant' ? createPortal(panel, document.body) : panel
  return (
    <>
      {variant === 'assistant' ? (
        <button type="button" className="botdemo-head-btn assistant-feedback"
          title="Góp ý cải thiện chức năng" aria-label="Góp ý cải thiện chức năng"
          aria-haspopup="dialog" onClick={() => setOpen(true)}>
          <MessageSquareText size={18} />
          <span>Góp ý cải thiện</span>
        </button>
      ) : variant === 'account' ? (
        <button
          type="button"
          className="feedback-bot-btn feedback-bot-account"
          onClick={() => setOpen(true)}
          aria-label="Góp ý cải thiện app"
        >
          <span className="fb-sec-wrap"><SecretaryAvatar size={44} /></span>
          <span className="fb-account-text">
            <strong>Góp ý cải thiện</strong>
            <small>Báo lỗi, đề xuất tính năng — IT trả lời tại đây</small>
            <span className="fb-account-version">
              Phiên bản OTA {APP_VERSION}
              {nativeVersion ? ` · APK ${nativeVersion}` : ''}
            </span>
          </span>
          <ChevronRight size={20} className="fb-account-chevron" />
        </button>
      ) : (
        <button
          type="button"
          className={`feedback-bot-btn feedback-bot-${variant}`}
          onClick={() => setOpen(true)}
          aria-label="Góp ý cải thiện app"
          title="Góp ý cải thiện"
        >
          <span className="fb-sec-wrap"><SecretaryAvatar size={40} /></span>
          {variant === 'desktop' && <span>Góp ý</span>}
        </button>
      )}

      {open && renderPanel(
        <div className="fb-overlay" onClick={() => setOpen(false)}>
          <section role="dialog" className="fb-panel" onClick={e => e.stopPropagation()} aria-label="Góp ý cải thiện">
            <header className="fb-head">
              <span className="fb-avatar"><SecretaryAvatar size={40} /></span>
              <div>
                <strong>Bot góp ý cải thiện</strong>
                <small>Em ghi nhận và chuyển IT xử lý, anh/chị theo dõi tại đây</small>
              </div>
              <button type="button" className="fb-close" onClick={() => setOpen(false)} aria-label="Đóng"><X size={20} /></button>
            </header>

            <nav className="fb-tabs">
              <button type="button" className={tab === 'send' ? 'active' : ''} onClick={() => setTab('send')}>Gửi góp ý</button>
              <button type="button" className={tab === 'mine' ? 'active' : ''} onClick={() => setTab('mine')}>Của tôi{mine.length ? ` (${mine.length})` : ''}</button>
              {isAdmin && (
                <button type="button" className={tab === 'all' ? 'active' : ''} onClick={() => setTab('all')}>
                  Tất cả{counts.moi ? ` · ${counts.moi} mới` : ''}
                </button>
              )}
            </nav>

            {error && <div className="fb-error">{error}</div>}

            {tab === 'send' && (
              <div className="fb-body">
                {sent ? (
                  <div className="fb-sent">
                    <CheckCircle2 size={40} />
                    <strong>Đã gửi, cảm ơn anh/chị!</strong>
                    <span>IT sẽ xem và trả lời trong mục “Của tôi”.</span>
                    <button type="button" onClick={() => setTab('mine')}>Xem góp ý của tôi</button>
                  </div>
                ) : (
                  <>
                    <div className="fb-chips">
                      {CATEGORIES.map(c => (
                        <button key={c.key} type="button" className={category === c.key ? 'active' : ''} onClick={() => setCategory(c.key)}>
                          {c.label}
                        </button>
                      ))}
                    </div>
                    <textarea
                      value={content}
                      onChange={e => setContent(e.target.value)}
                      onPaste={e => {
                        const file = [...(e.clipboardData?.files || [])][0]
                        if (file) pickImage(file)
                      }}
                      placeholder={`Mô tả góp ý tại trang ${pageLabel(location.pathname)}… (vd: chi tiết đơn thêm dòng tải trọng)`}
                      rows={5}
                      maxLength={2000}
                    />
                    {image && (
                      <div className="fb-preview">
                        <img src={image} alt="Ảnh đính kèm" />
                        <button type="button" onClick={() => setImage('')} aria-label="Bỏ ảnh"><X size={16} /></button>
                      </div>
                    )}
                    <div className="fb-actions">
                      <button type="button" className="fb-attach" onClick={() => fileRef.current?.click()}>
                        <ImagePlus size={18} /> Ảnh chụp
                      </button>
                      <input ref={fileRef} type="file" accept="image/*" hidden onChange={e => pickImage(e.target.files?.[0])} />
                      <small>Kèm trang đang xem + bản {APP_VERSION}</small>
                      <button type="button" className="fb-send" disabled={sending || content.trim().length < 3} onClick={send}>
                        <Send size={17} /> {sending ? 'Đang gửi…' : 'Gửi'}
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}

            {tab === 'mine' && (
              <div className="fb-body fb-list">
                {mine.length === 0 && <p className="fb-empty">Chưa có góp ý nào. Gửi góp ý đầu tiên ở tab bên cạnh nhé.</p>}
                {mine.map(item => renderItem(item, false))}
              </div>
            )}

            {tab === 'all' && isAdmin && (
              <div className="fb-body fb-list">
                <div className="fb-chips">
                  <button type="button" className={statusFilter === '' ? 'active' : ''} onClick={() => setStatusFilter('')}>Tất cả</button>
                  {STATUS_OPTIONS.map(s => (
                    <button key={s.key} type="button" className={statusFilter === s.key ? 'active' : ''} onClick={() => setStatusFilter(s.key)}>
                      {s.label}{counts[s.key] ? ` (${counts[s.key]})` : ''}
                    </button>
                  ))}
                </div>
                {all.length === 0 && <p className="fb-empty">Không có góp ý ở trạng thái này.</p>}
                {all.map(item => renderItem(item, true))}
              </div>
            )}
          </section>
        </div>
      )}
    </>
  )
}
