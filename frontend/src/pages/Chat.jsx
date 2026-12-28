import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react'
import {
  MessageSquare, Users, Send, Plus, X, Search, Loader2,
  MessageCircle, User as UserIcon, Paperclip, RefreshCw, ArrowLeft,
  FileText, FileSpreadsheet, File as FileIcon, Download, ExternalLink,
  Building2, Pencil, Trash2, Settings, Crown, UserPlus, Pin, PinOff, ChevronUp,
  Archive, RotateCcw, Upload, Camera, MonitorUp, Smile, Reply, Forward, Undo2, Heart,
  MoreHorizontal, Mic, EyeOff, MapPin, AlarmClock, Zap, ContactRound, FolderOpen, Copy, Info, Save, Image as ImageIcon, Check,
  CheckCheck, ArrowDown, RotateCw, Phone, Video, Volume2,
} from 'lucide-react'
import ChatImageViewer from '../components/ChatImageViewer'
import ChatCallModal, { createPeerConnection, logCallEvent, optimizeAudioSdp } from '../components/ChatCallModal'
import ChatSoundSettingsModal from '../components/ChatSoundSettingsModal'
import { playMessageSound } from '../services/chatSounds'
import { acquireCallMedia, acquireCallCamera, applyCallBitrateCaps, preferOpusAudio, preferH264Video, acquireCallWakeLock, releaseCallWakeLock, setNativeCallAudio, checkFullScreenIntent, openFullScreenIntentSettings } from '../components/callMedia'
import {
  getChatRooms, getChatMessages, createChatRoom, uploadChatFile, getChatContacts, chatWebSocketConnection,
  getChatRoomMembers, renameChatRoom, deleteChatRoom, addChatRoomMembers, removeChatRoomMember,
  getChatPinnedMessages, pinChatMessage, unpinChatMessage, getChatOnline, getChatIceServers,
  previewChatArchive, createChatArchive, getChatArchives, restoreChatArchive, downloadChatArchive,
  uploadChatArchive, deleteChatArchive, chatFileUrl, recallChatMessage, reactChatMessage,
  forwardChatMessages, searchChatMessages, markChatRoomRead, hideChatRoom, deleteChatConversation,
} from '../services/api'
import { getEmployees, getDepartments, createTodo, getStorageConfigs, browseStorage, apiUrl } from '../services/api'
import { useNavigate } from 'react-router-dom'
import { mergeFetchedMessages, chatHistoryViewState } from './chatMessageState'
import {
  filterChatRooms,
  formatRoomListTime,
  presenceLabel,
  presenceStatusOf,
  roomLastMessagePreview,
  roomUnreadCount,
  sortChatRooms,
} from './chatRoomListState'
import { compressChatImage, chatThumbUrl, isCompressibleChatImage } from '../utils/chatImage'
import './Chat.css'

const PAGE_SIZE = 50
const ALLOWED_EXTS = ['jpg', 'jpeg', 'png', 'webp', 'xlsx', 'pdf', 'doc', 'docx', 'webm', 'ogg', 'm4a', 'mp3']
const MAX_SIZE = 10 * 1024 * 1024
const TIME_ZONE = 'Asia/Ho_Chi_Minh'

function toDateInput(d) {
  const year = d.getFullYear()
  const month = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function previousMonthDefaults() {
  const now = new Date()
  const start = new Date(now.getFullYear(), now.getMonth() - 1, 1)
  const end = new Date(now.getFullYear(), now.getMonth(), 0)
  return { start: toDateInput(start), end: toDateInput(end), month: toDateInput(start).slice(0, 7) }
}

const DEFAULT_ARCHIVE_RANGE = previousMonthDefaults()
const MAX_ARCHIVE_DATE = toDateInput(new Date(Date.now() - 24 * 60 * 60 * 1000))

// ─── HELPER FUNCTIONS ──────────────────────────────────────────
function noAccent(s) {
  return (s || '')
    .toString()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
}

function parseUtc(iso) {
  if (!iso) return null
  const isUTC = String(iso).endsWith('Z') ? String(iso) : `${iso}Z`
  const d = new Date(isUTC)
  return isNaN(d.getTime()) ? null : d
}

export function formatChatMessageTime(dateString) {
  const d = parseUtc(dateString)
  if (!d) return ''
  return d.toLocaleString('vi-VN', {
    timeZone: TIME_ZONE,
    day: '2-digit', month: '2-digit', year: '2-digit',
    hour: '2-digit', minute: '2-digit',
  })
}

function formatTime(iso) {
  const d = parseUtc(iso)
  if (!d) return ''
  return d.toLocaleTimeString('vi-VN', { timeZone: TIME_ZONE, hour: '2-digit', minute: '2-digit', hour12: false })
}

function formatDay(iso) {
  const d = parseUtc(iso)
  if (!d) return ''
  return d.toLocaleDateString('vi-VN', { timeZone: TIME_ZONE, day: '2-digit', month: '2-digit', year: 'numeric' })
}

function archiveErrorMessage(err, fallback) {
  const detail = err?.response?.data?.detail
  if (typeof detail === 'string') return detail
  if (Array.isArray(detail)) {
    const messages = detail.map(item => item?.msg).filter(Boolean)
    if (messages.length) return messages.join('; ')
  }
  return fallback
}

function formatDayShort(iso) {
  const d = parseUtc(iso)
  if (!d) return ''
  return d.toLocaleDateString('vi-VN', { timeZone: TIME_ZONE, day: '2-digit', month: '2-digit', year: '2-digit' })
}

function isSameDay(a, b) {
  if (!a || !b) return false
  const da = parseUtc(a)
  const db = parseUtc(b)
  if (!da || !db) return false
  return da.toLocaleDateString('vi-VN', { timeZone: TIME_ZONE }) === db.toLocaleDateString('vi-VN', { timeZone: TIME_ZONE })
}

function isImageType(type) {
  return ['jpg', 'jpeg', 'png', 'webp'].includes((type || '').toLowerCase().split('/').pop())
}

function isAudioType(type) {
  return ['webm', 'ogg', 'm4a', 'mp3', 'wav'].includes((type || '').toLowerCase().split('/').pop())
}

function formatFileSize(bytes) {
  if (!bytes && bytes !== 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function attachmentFileName(m) {
  if (m.attachment_name) return m.attachment_name
  const parts = (m.attachment_url || '').split('/')
  return parts[parts.length - 1] || 'Tệp đính kèm'
}

const PresenceDot = React.memo(({ online, status, title }) => {
  const resolvedStatus = status || (online ? 'online' : 'offline')
  const label = title || (
    resolvedStatus === 'online'
      ? 'Đang trực tuyến'
      : resolvedStatus === 'recent'
        ? 'Vừa mới hoạt động'
        : resolvedStatus === 'push'
          ? 'Có thể nhận thông báo · nhắn/gọi được'
          : 'Ngoại tuyến · chưa bật thông báo'
  )
  return (
    <span
      className={`presence-dot ${resolvedStatus}`}
      title={label}
      aria-label={label}
    />
  )
})

// ─── MEMOIZED SUB-COMPONENTS ───────────────────────────────────


const QUICK_MESSAGES = ['Đã nhận, cảm ơn anh/chị.', 'Em đang kiểm tra, sẽ phản hồi ngay.', 'Anh/chị gửi giúp em file/ảnh rõ hơn nhé.', 'Đã hoàn thành.', 'Nhờ anh/chị xác nhận giúp em.']
function parseSpecialMessage(content) {
  if (!content || typeof content !== 'string') return null
  const lines = content.split('\n')
  const head = lines[0]
  if (head.startsWith('📍 Vị trí:')) return { kind:'location', title:'Vị trí đã chia sẻ', lines:lines.slice(1) }
  if (head.startsWith('⏰ Nhắc hẹn:')) return { kind:'reminder', title:head.replace('⏰ Nhắc hẹn:','').trim(), lines:lines.slice(1) }
  if (head.startsWith('👤 Danh thiếp:')) return { kind:'contact', title:head.replace('👤 Danh thiếp:','').trim(), lines:lines.slice(1) }
  if (head.startsWith('📁 My Documents:')) return { kind:'documents', title:'My Documents', lines:lines.slice(1) }
  return null
}
function readDeletedIds() {
  try {
    const raw = JSON.parse(localStorage.getItem('gf_chat_deleted_ids') || '[]')
    return Array.isArray(raw) ? raw : []
  } catch {
    return []
  }
}

function readQuickMessages() {
  try {
    const raw = JSON.parse(localStorage.getItem('gf_chat_quick') || '[]')
    return Array.isArray(raw) ? raw.filter(x => typeof x === 'string' && x.trim()) : []
  } catch {
    return []
  }
}

function renderInlineMarkup(text, keyPrefix) {
  const tokenRe = /(https?:\/\/[^\s<]+|`[^`\n]+`|\*\*[^*\n]+\*\*)/g
  const parts = String(text || '').split(tokenRe)
  return parts.map((part, idx) => {
    const key = `${keyPrefix}-${idx}`
    if (!part) return null
    if (/^https?:\/\/[^\s<]+$/.test(part)) {
      return (
        <a key={key} className="chat-inline-link" href={part} target="_blank" rel="noopener noreferrer" onClick={e => e.stopPropagation()}>
          {part}
        </a>
      )
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return <code key={key} className="chat-inline-code">{part.slice(1, -1)}</code>
    }
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return <strong key={key}>{part.slice(2, -2)}</strong>
    }
    return <React.Fragment key={key}>{part}</React.Fragment>
  })
}

function CodeBlock({ code, lang, onCopied }) {
  const [copied, setCopied] = useState(false)
  const handleCopy = async (e) => {
    e.stopPropagation()
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
      onCopied?.('Đã sao chép đoạn mã')
      setTimeout(() => setCopied(false), 1600)
    } catch { /* noop */ }
  }
  return (
    <div className="chat-code-block" onClick={e => e.stopPropagation()}>
      <div className="chat-code-head">
        <span>{lang || 'code'}</span>
        <button type="button" className="chat-code-copy" onClick={handleCopy} aria-label="Sao chép đoạn mã">
          {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
          <span>{copied ? 'Đã chép' : 'Sao chép'}</span>
        </button>
      </div>
      <pre><code>{code}</code></pre>
    </div>
  )
}

function FormattedMessageText({ content, onCopied }) {
  const text = String(content || '')
  if (!text.includes('```')) {
    return <div className="chat-msg-text">{renderInlineMarkup(text, 't')}</div>
  }
  const segments = text.split(/(```[a-zA-Z0-9_-]*\n[\s\S]*?```)/g)
  return (
    <div className="chat-msg-text">
      {segments.map((seg, i) => {
        if (!seg) return null
        const m = seg.match(/^```([a-zA-Z0-9_-]*)\n([\s\S]*?)```$/)
        if (m) return <CodeBlock key={i} lang={m[1]} code={m[2].replace(/\n$/, '')} onCopied={onCopied} />
        return <React.Fragment key={i}>{renderInlineMarkup(seg, `s${i}`)}</React.Fragment>
      })}
    </div>
  )
}

function SpecialMessageCard({ content, senderName, mine, onCopied }) {
  const special = parseSpecialMessage(content)
  if (!special) return <FormattedMessageText content={content} onCopied={onCopied} />
  const Icon = special.kind === 'location' ? MapPin : special.kind === 'reminder' ? AlarmClock : special.kind === 'contact' ? ContactRound : FolderOpen
  if (special.kind === 'location') {
    const coord = content.match(/(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)/)
    const mapUrl = content.match(/https?:\/\/\S+/)?.[0] || (coord ? `https://www.google.com/maps?q=${coord[1]},${coord[2]}` : '#')
    const label = mine ? 'Vị trí của bạn' : `Vị trí của ${senderName || 'thành viên'}`
    const initial = (mine ? 'B' : (senderName || '?').trim().charAt(0) || '?').toUpperCase()
    const accuracy = special.lines.find(l => l.includes('Độ chính xác'))
    let embed = ''
    if (coord) {
      const lat = Number(coord[1]), lon = Number(coord[2]), d = 0.006
      embed = `https://www.openstreetmap.org/export/embed.html?bbox=${lon-d}%2C${lat-d}%2C${lon+d}%2C${lat+d}&layer=mapnik&marker=${lat}%2C${lon}`
    }
    return <a className="chat-location-card" href={mapUrl} target="_blank" rel="noreferrer">
      <span className="chat-location-map">{embed ? <iframe title={label} src={embed} loading="lazy" tabIndex={-1} /> : <span className="chat-location-fallback"><MapPin size={34} /></span>}<span className="chat-location-pin"><span>{initial}</span></span></span>
      <span className="chat-location-label">{label}</span>
      {accuracy && <span className="chat-location-accuracy">{accuracy}</span>}
    </a>
  }
  return <div className={`chat-special-card ${special.kind}`}>
    <div className="chat-special-head"><span><Icon size={18} /></span><strong>{special.title}</strong></div>
    {special.lines.map((line,i) => {
      const url = line.match(/https?:\/\/\S+/)?.[0]
      return <div className="chat-special-line" key={i}>{url ? <a href={url} target="_blank" rel="noreferrer">{line.replace(url,'').trim() || 'Mở liên kết'}</a> : line}</div>
    })}
  </div>
}

// 1. Tách khung nhập liệu (Ngăn chặn gõ phím làm giật toàn bộ khung chat)
const EMOJIS = [
  '😀','😄','😁','😆','😅','😂','🤣','😊','😉','😍','🥰','😘','😎','🤩','🥳','🤗',
  '🤔','😐','😮','😢','😭','😤','😡','🤯','😴','🤒','🙏','👍','👎','👏','🙌','🤝',
  '💪','👌','✌️','❤️','🧡','💛','💚','💙','🔥','✨','🎉','🏆','✅','❌','⚠️','📌',
  '📎','📄','📊','📅','⏰','📞','💼','🚚','📦','☕',
]
const REACTIONS = ['❤️','👍','😆','😮','😢','😡','🙏','🔥']
const ChatInput = React.memo(({ wsStatus, uploading, uploadLabel, attachment, setAttachment, onFileChange, onPickCloudFile, onSendFiles, handlePaste, onSend, attachError, replyTo, setReplyTo, onTyping, onScreenshot, employees, userCode, userName, userDept }) => {
  const [text, setText] = useState('')
  const [showEmoji, setShowEmoji] = useState(false)
  const [showAttachMenu, setShowAttachMenu] = useState(false)
  const [attachPanel, setAttachPanel] = useState(null)
  const [panelBusy, setPanelBusy] = useState(false)
  const [panelError, setPanelError] = useState('')
  const [contactQuery, setContactQuery] = useState('')
  const [reminderTitle, setReminderTitle] = useState('')
  const [reminderAt, setReminderAt] = useState('')
  const [manualLocation, setManualLocation] = useState('')
  const [cloudConfigs, setCloudConfigs] = useState(null)
  const [cloudConfig, setCloudConfig] = useState(null)
  const [cloudPath, setCloudPath] = useState('/')
  const [cloudEntries, setCloudEntries] = useState([])
  const [showPhotoPicker, setShowPhotoPicker] = useState(false)
  const [recentPhotos, setRecentPhotos] = useState([])
  const [webPhotos, setWebPhotos] = useState([])
  const [selectedPhotoIds, setSelectedPhotoIds] = useState([])
  const [photoBusy, setPhotoBusy] = useState(false)
  const [photoError, setPhotoError] = useState('')
  const [recording, setRecording] = useState(false)
  const [recordSecs, setRecordSecs] = useState(0)
  const recorderRef = useRef(null)
  const recordChunksRef = useRef([])
  const recordStreamRef = useRef(null)
  const recordTimerRef = useRef(null)
  const recordCancelRef = useRef(false)
  const userRole = sessionStorage.getItem('user_role') || 'user'
  const navigate = useNavigate()
  const closePanels = () => { setShowAttachMenu(false); setAttachPanel(null); setPanelError('') }
  // Panel tự ẩn: chạm vùng trống khung tin nhắn hoặc ô nhập thì đóng
  // emoji/ảnh/... — trừ khi đã chọn ảnh (giữ panel + lựa chọn để gửi).
  useEffect(() => {
    if (!showEmoji && !showAttachMenu && !attachPanel && !showPhotoPicker) return
    if (selectedPhotoIds.length) return
    const onPointerDown = (e) => {
      const t = e.target
      const inComposerInput = t.closest?.('.chat-input-text')
      const inMessages = t.closest?.('.chat-messages')
      const onMessage = t.closest?.('.chat-bubble, .chat-msg-meta, button, a, input, textarea, select')
      if (inComposerInput || (inMessages && !onMessage)) {
        setShowEmoji(false); setShowAttachMenu(false); setAttachPanel(null); setShowPhotoPicker(false); setPanelError('')
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [showEmoji, showAttachMenu, attachPanel, showPhotoPicker, selectedPhotoIds.length])
  const sendSpecial = (content) => { onSend(content); closePanels() }
  const sendCoords = (latitude, longitude, accuracy) => {
    sendSpecial(`📍 Vị trí: ${Number(latitude).toFixed(6)}, ${Number(longitude).toFixed(6)}\nĐộ chính xác khoảng ${Math.round(accuracy || 0)} m\nMở bản đồ: https://www.google.com/maps?q=${latitude},${longitude}`)
  }
  const locationFailed = () => {
    setPanelBusy(false)
    setPanelError('Chưa lấy được vị trí. Anh/chị bật quyền vị trí cho app/trình duyệt, hoặc dán link bản đồ bên dưới.')
    setAttachPanel('location')
  }
  const shareLocation = async () => {
    setPanelError(''); setPanelBusy(true)
    // App native: dùng plugin Geolocation nếu APK đã có; chưa có thì rơi xuống web geolocation.
    try {
      const geo = window.Capacitor?.Plugins?.Geolocation
      if (window.Capacitor?.isNativePlatform?.() && geo?.getCurrentPosition) {
        try { await geo.requestPermissions?.() } catch (_) {}
        const pos = await geo.getCurrentPosition({ enableHighAccuracy:true, timeout:12000, maximumAge:60000 })
        setPanelBusy(false); sendCoords(pos.coords.latitude, pos.coords.longitude, pos.coords.accuracy); return
      }
    } catch (_) { /* thử web geolocation bên dưới */ }
    if (!navigator.geolocation) { locationFailed(); return }
    navigator.geolocation.getCurrentPosition(pos => {
      setPanelBusy(false); sendCoords(pos.coords.latitude, pos.coords.longitude, pos.coords.accuracy)
    }, () => {
      // Thử lại độ chính xác thấp (GPS yếu/trong nhà) trước khi báo lỗi.
      navigator.geolocation.getCurrentPosition(pos => {
        setPanelBusy(false); sendCoords(pos.coords.latitude, pos.coords.longitude, pos.coords.accuracy)
      }, locationFailed, { enableHighAccuracy:false, timeout:10000, maximumAge:300000 })
    }, { enableHighAccuracy:true, timeout:12000, maximumAge:60000 })
  }
  const sendManualLocation = (e) => {
    e.preventDefault()
    const v = manualLocation.trim(); if (!v) return
    const m = v.match(/(-?\d{1,3}\.\d+)\s*[, ]\s*(-?\d{1,3}\.\d+)/)
    if (m) { sendCoords(parseFloat(m[1]), parseFloat(m[2]), 0) }
    else if (/^https?:\/\//i.test(v)) { sendSpecial(`📍 Vị trí: link bản đồ\nMở bản đồ: ${v}`) }
    else { setPanelError('Dán link Google Maps hoặc tọa độ dạng 10.123456, 106.123456.'); return }
    setManualLocation('')
  }
  // Tài liệu của tôi: chỉ cloud user được cấp quyền (scope=mine, admin cũng không thấy toàn bộ).
  const openMyCloud = async () => {
    setAttachPanel('cloud'); setPanelError(''); setCloudConfig(null); setCloudEntries([]); setCloudPath('/')
    if (cloudConfigs) return
    setPanelBusy(true)
    try {
      const r = await getStorageConfigs(userCode, userRole, 'mine')
      setCloudConfigs(r.data?.data || [])
    } catch (_) { setPanelError('Không tải được Tài liệu của tôi.'); setCloudConfigs([]) }
    finally { setPanelBusy(false) }
  }
  const browseMyCloud = async (cfg, path) => {
    setPanelBusy(true); setPanelError('')
    try {
      const r = await browseStorage(cfg.id, path, userCode, userRole, 'mine')
      setCloudConfig(cfg); setCloudPath(path); setCloudEntries(r.data?.data || [])
    } catch (err) { setPanelError(err.response?.data?.detail || 'Không mở được thư mục này.') }
    finally { setPanelBusy(false) }
  }
  const pickCloudFile = async (entry) => {
    if (!cloudConfig || panelBusy) return
    const filePath = cloudPath === '/' ? entry.name : `${cloudPath.replace(/\/$/, '')}/${entry.name}`
    setPanelBusy(true); setPanelError('')
    try {
      let url = apiUrl(`/documents/download?config_id=${cloudConfig.id}&file_path=${encodeURIComponent(filePath)}&user_code=${encodeURIComponent(userCode)}&user_role=${encodeURIComponent(userRole)}&scope=mine`)
      if (cloudConfig.type === 'gdrive' && entry.id) url += `&file_id=${encodeURIComponent(entry.id)}`
      const res = await fetch(url)
      if (!res.ok) throw new Error('download')
      const blob = await res.blob()
      const ok = await onPickCloudFile?.(new File([blob], entry.name, { type: blob.type }))
      if (ok) closePanels()
    } catch (_) { setPanelError('Không tải được file từ Tài liệu của tôi.') }
    finally { setPanelBusy(false) }
  }
  const createReminder = async (e) => {
    e.preventDefault(); if (!reminderTitle.trim() || !reminderAt || panelBusy) return
    setPanelBusy(true); setPanelError('')
    try {
      const due = reminderAt.slice(0,10)
      await createTodo({ title:reminderTitle.trim(), description:'Nhắc hẹn tạo từ Chat GoldenFarm', scope:'personal', department:'', assignee_code:userCode, assignee_name:userName || userCode, priority:'medium', due_date:due, start_date:due, tags:'chat-reminder', subtasks:[] })
      const when = new Date(reminderAt).toLocaleString('vi-VN',{timeZone:TIME_ZONE})
      sendSpecial(`⏰ Nhắc hẹn: ${reminderTitle.trim()}
Thời gian: ${when}
Đã tạo trong Công việc của ${userName || userCode}`)
      setReminderTitle(''); setReminderAt('')
    } catch (err) { setPanelError(err.response?.data?.detail || 'Không tạo được nhắc hẹn.') }
    finally { setPanelBusy(false) }
  }
  const contactResults = (employees || []).filter(emp => {
    const q = noAccent(contactQuery.trim()); if (!q) return true
    return noAccent(`${emp.full_name || ''} ${emp.employee_code || ''} ${emp.department || ''}`).includes(q)
  }).slice(0,30)
  const fileInputRef = useRef(null)
  const cameraInputRef = useRef(null)
  const galleryInputRef = useRef(null)
  const pickerCameraInputRef = useRef(null)
  const nativePhotoPlugin = () => window.Capacitor?.isNativePlatform?.() ? window.Capacitor?.Plugins?.RecentPhotos : null
  const closePhotoPicker = () => {
    setShowPhotoPicker(false); setSelectedPhotoIds([]); setPhotoError('')
    setWebPhotos(prev => { prev.forEach(x => URL.revokeObjectURL(x.url)); return [] })
  }
  const openPhotoPicker = async () => {
    setShowEmoji(false); closePanels(); setPhotoError(''); setSelectedPhotoIds([]); setShowPhotoPicker(true)
    const plugin = nativePhotoPlugin()
    if (!plugin?.getRecentPhotos) { setRecentPhotos([]); return }
    setPhotoBusy(true)
    try {
      const r = await plugin.getRecentPhotos({ limit: 60 })
      setRecentPhotos(r?.photos || [])
      if (!r?.photos?.length) setPhotoError('Chưa thấy ảnh gần đây. Anh/chị có thể chụp ảnh hoặc chọn từ thư viện.')
    } catch (err) {
      setRecentPhotos([])
      setPhotoError(err?.message || 'Chưa được cấp quyền xem ảnh. Anh/chị cấp quyền rồi mở lại, hoặc chọn từ thư viện.')
    } finally { setPhotoBusy(false) }
  }
  const togglePhoto = (id) => setSelectedPhotoIds(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id])
  const base64ToFile = (data, name, mimeType) => {
    const binary = atob(data); const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
    return new File([bytes], name || `anh-${Date.now()}.jpg`, { type: mimeType || 'image/jpeg' })
  }
  // Chụp ảnh: APK dùng plugin native ChatCamera (camera hệ thống + cấp
  // quyền ghi EXTRA_OUTPUT chuẩn MIUI + nén native). Input capture của
  // WebView trên Xiaomi mở camera lên là văng ra chưa kịp chụp — chỉ còn
  // là đường dự phòng cho web/APK cũ chưa có plugin.
  const takeNativePhoto = async () => {
    const plugin = window.Capacitor?.isNativePlatform?.() ? window.Capacitor?.Plugins?.ChatCamera : null
    if (!plugin?.takePhoto) return null
    const r = await plugin.takePhoto()
    if (!r || r.cancelled) return 'cancelled'
    if (!r.data) throw new Error('Camera không trả về ảnh. Anh/chị chụp lại giúp em.')
    return base64ToFile(r.data, r.name || `anh-chup-${Date.now()}.jpg`, r.mimeType || 'image/jpeg')
  }
  const openCameraAttach = async () => {
    closePanels()
    try {
      const file = await takeNativePhoto()
      if (file === 'cancelled') return
      if (file) { await onPickCloudFile?.(file); return }
    } catch (err) { setPanelError(err?.message || 'Không mở được camera. Anh/chị thử lại.'); return }
    cameraInputRef.current?.click()
  }
  const openPickerCamera = async () => {
    try {
      const file = await takeNativePhoto()
      if (file === 'cancelled') return
      if (file) {
        setPhotoBusy(true)
        try { if (await onSendFiles?.([file])) closePhotoPicker() }
        finally { setPhotoBusy(false) }
        return
      }
    } catch (err) { setPhotoError(err?.message || 'Không mở được camera. Anh/chị thử lại.'); return }
    pickerCameraInputRef.current?.click()
  }
  const sendSelectedPhotos = async () => {
    if (!selectedPhotoIds.length || photoBusy || uploading) return
    setPhotoBusy(true); setPhotoError('')
    try {
      const files = []
      const plugin = nativePhotoPlugin()
      for (const id of selectedPhotoIds) {
        const web = webPhotos.find(x => x.id === id)
        if (web) { files.push(web.file); continue }
        const photo = recentPhotos.find(x => String(x.id) === String(id))
        if (!photo || !plugin?.getPhotoData) continue
        const r = await plugin.getPhotoData({ id: String(photo.id) })
        files.push(base64ToFile(r.data, photo.name, r.mimeType || photo.mimeType))
      }
      if (!files.length) throw new Error('Không lấy được ảnh đã chọn.')
      const ok = await onSendFiles?.(files)
      if (ok) closePhotoPicker()
      return Boolean(ok)
    } catch (err) { setPhotoError(err?.message || 'Không gửi được ảnh đã chọn.'); return false }
    finally { setPhotoBusy(false) }
  }
  const onWebPhotosChange = (e) => {
    const files = Array.from(e.target.files || []).filter(f => f.type.startsWith('image/'))
    e.target.value = ''
    if (!files.length) return
    const stamp = Date.now()
    const items = files.map((file, i) => ({ id: `web-${stamp}-${i}`, file, url: URL.createObjectURL(file), name: file.name }))
    setWebPhotos(prev => { prev.forEach(x => URL.revokeObjectURL(x.url)); return items })
    setSelectedPhotoIds(items.map(x => x.id))
    setShowPhotoPicker(true); setPhotoError('')
  }
  const onPickerCameraChange = async (e) => {
    const file = e.target.files?.[0]; e.target.value = ''
    if (!file) return
    setPhotoBusy(true)
    try { if (await onSendFiles?.([file])) closePhotoPicker() }
    catch (_) { setPhotoError('Không gửi được ảnh vừa chụp.') }
    finally { setPhotoBusy(false) }
  }
  const stopRecordStream = () => {
    clearInterval(recordTimerRef.current)
    recordStreamRef.current?.getTracks().forEach(t => t.stop())
    recordStreamRef.current = null
  }
  const toggleRecording = async () => {
    if (recording) { recorderRef.current?.stop(); return }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setPanelError('Thiết bị/trình duyệt chưa hỗ trợ ghi âm. Anh/chị cấp quyền micro rồi thử lại.'); return
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'].find(m => MediaRecorder.isTypeSupported?.(m)) || ''
      const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined)
      recordChunksRef.current = []; recordCancelRef.current = false
      rec.ondataavailable = (e) => { if (e.data?.size) recordChunksRef.current.push(e.data) }
      rec.onstop = async () => {
        stopRecordStream(); setRecording(false)
        const secs = recordSecs; setRecordSecs(0)
        if (recordCancelRef.current || !recordChunksRef.current.length) return
        const type = rec.mimeType || mime || 'audio/webm'
        const ext = type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm'
        const blob = new Blob(recordChunksRef.current, { type })
        if (blob.size < 1000) { setPanelError('Đoạn ghi quá ngắn, chưa gửi.'); return }
        const ok = await onSendFiles?.([new File([blob], `tin-thoai-${Date.now()}.${ext}`, { type })])
        if (!ok) setPanelError('Không gửi được tin thoại. Anh/chị thử lại.')
      }
      recorderRef.current = rec; recordStreamRef.current = stream
      rec.start(); setRecording(true); setRecordSecs(0); setPanelError('')
      recordTimerRef.current = setInterval(() => setRecordSecs(v => v + 1), 1000)
    } catch (_) {
      stopRecordStream(); setRecording(false)
      setPanelError('Chưa được cấp quyền micro. Anh/chị bật quyền micro cho app/trình duyệt rồi thử lại.')
    }
  }
  const cancelRecording = () => { recordCancelRef.current = true; recorderRef.current?.stop() }
  const textRef = useRef(null)
  const submit = async () => {
    const content = text.trim()
    if (uploading || photoBusy || wsStatus !== 'open') return
    if (selectedPhotoIds.length) {
      const ok = await sendSelectedPhotos()
      if (!ok || (!content && !attachment)) return
    }
    if (!content && !attachment) return
    onSend(content)
    setText('')
    setShowEmoji(false); closePanels()
    if (textRef.current) textRef.current.style.height = 'auto'
  }
  return (
    <>
      {replyTo && (
        <div className="chat-reply-bar">
          <Reply size={15} />
          <span className="chat-reply-meta"><strong>{replyTo.sender_name || 'Tin nhắn'}</strong>{replyTo.content || replyTo.attachment_name || 'Tệp đính kèm'}</span>
          <button type="button" onClick={() => setReplyTo(null)} title="Bỏ trả lời"><X size={16} /></button>
        </div>
      )}
      {(attachment || uploading) && (
        <div className="chat-pending-attach">
          {attachment && isImageType(attachment.type) && <img className="chat-pending-thumb" src={chatThumbUrl(chatFileUrl(attachment.url), 320)} alt="" />}
          <span className="chat-pending-icon">{attachment && !isImageType(attachment.type) && <FileIcon size={18} />}{uploading && !attachment && <Loader2 size={18} className="chat-spin" />}</span>
          <div className="chat-pending-meta">
            <span className="chat-pending-name">{uploading && !attachment ? (uploadLabel || 'Đang tải file lên...') : attachment.name}</span>
            {attachment && <span className="chat-pending-size">{formatFileSize(attachment.size)}</span>}
          </div>
          {!uploading && <button type="button" className="chat-pending-remove" onClick={() => setAttachment(null)} title="Bỏ đính kèm"><X size={16} /></button>}
        </div>
      )}
      {showEmoji && (
        <div className="chat-emoji-picker expanded" role="region" aria-label="Chọn biểu tượng cảm xúc">
          <div className="chat-emoji-head">
            <span>Biểu tượng cảm xúc</span>
            <button type="button" onClick={() => setShowEmoji(false)} aria-label="Đóng bảng biểu cảm"><X size={15} /></button>
          </div>
          <div className="chat-emoji-grid">
            {EMOJIS.map(e => (
              <button
                key={e}
                type="button"
                disabled={wsStatus !== 'open' || uploading}
                title={`Chèn ${e}`}
                onClick={() => {
                  setText(prev => prev + e)
                  textRef.current?.focus()
                }}
              >
                {e}
              </button>
            ))}
          </div>
        </div>
      )}

      {(panelBusy || panelError) && attachPanel !== 'reminder' && (
        <div className={`chat-attach-banner${panelError ? ' error' : ''}`} role={panelError ? 'alert' : 'status'}>
          {panelBusy && <Loader2 size={15} className="chat-spin" />}
          <span>{panelError || 'Đang xử lý…'}</span>
          {panelError && <button type="button" onClick={() => setPanelError('')} aria-label="Đóng thông báo"><X size={15} /></button>}
        </div>
      )}
      {showAttachMenu && !attachPanel && (
        <div className="chat-attach-menu" role="menu" aria-label="Menu đính kèm">
          {[
            ['file', Upload, 'Tệp từ máy', () => { closePanels(); fileInputRef.current?.click() }],
            ['camera', Camera, 'Chụp ảnh', openCameraAttach],
            ['location', MapPin, 'Vị trí', shareLocation],
            ['document', Paperclip, 'Tài liệu cloud', openMyCloud],
            ['reminder', AlarmClock, 'Nhắc hẹn', () => setAttachPanel('reminder')],
            ['quick', Zap, 'Tin nhắn nhanh', () => setAttachPanel('quick')],
            ['contact', ContactRound, 'Danh thiếp', () => setAttachPanel('contact')],
            ['screenshot', MonitorUp, 'Chụp màn hình', () => { closePanels(); onScreenshot?.() }],
          ].map(([key, Icon, label, action]) => (
            <button key={key} type="button" className="chat-attach-menu-item" onClick={action} disabled={panelBusy || wsStatus !== 'open'}>
              <span className={`chat-attach-menu-icon ${key}`}><Icon size={23} /></span><span>{label}</span>
            </button>
          ))}
        </div>
      )}
      {attachPanel === 'quick' && (
        <div className="chat-attach-panel">
          <div className="chat-attach-panel-head"><strong>Tin nhắn nhanh</strong><button type="button" onClick={closePanels}><X size={17} /></button></div>
          <div className="chat-quick-list">{[...QUICK_MESSAGES, ...readQuickMessages()].map(msg => <button key={msg} type="button" onClick={() => sendSpecial(msg)}>{msg}</button>)}</div>
        </div>
      )}
      {attachPanel === 'reminder' && (
        <form className="chat-attach-panel" onSubmit={createReminder}>
          <div className="chat-attach-panel-head"><strong>Tạo nhắc hẹn</strong><button type="button" onClick={closePanels}><X size={17} /></button></div>
          <input className="chat-attach-field" value={reminderTitle} onChange={e=>setReminderTitle(e.target.value)} placeholder="Nội dung nhắc hẹn" required />
          <input className="chat-attach-field" type="datetime-local" value={reminderAt} onChange={e=>setReminderAt(e.target.value)} required />
          {panelError && <div className="chat-attach-error">{panelError}</div>}
          <button className="chat-attach-primary" disabled={panelBusy}>{panelBusy ? 'Đang tạo…' : 'Tạo và gửi vào chat'}</button>
        </form>
      )}
      {attachPanel === 'contact' && (
        <div className="chat-attach-panel">
          <div className="chat-attach-panel-head"><strong>Gửi danh thiếp</strong><button type="button" onClick={closePanels}><X size={17} /></button></div>
          <input className="chat-attach-field" value={contactQuery} onChange={e=>setContactQuery(e.target.value)} placeholder="Tìm tên, mã NV, phòng ban" />
          <div className="chat-contact-list">
            {contactResults.map(emp => <button key={emp.employee_code} type="button" onClick={() => sendSpecial(`👤 Danh thiếp: ${emp.full_name || emp.employee_code}\nMã NV: ${emp.employee_code || ''}${emp.department ? `\nPhòng ban: ${emp.department}` : ''}${emp.position ? `\nChức vụ: ${emp.position}` : ''}${emp.phone ? `\nĐiện thoại: ${emp.phone}` : ''}${emp.email ? `\nEmail: ${emp.email}` : ''}`)}>
              <span className="chat-contact-avatar">{(emp.full_name || '?').trim().slice(0,1).toUpperCase()}</span>
              <span><strong>{emp.full_name || emp.employee_code}</strong><small>{emp.employee_code}{emp.department ? ` · ${emp.department}` : ''}</small></span>
            </button>)}
            {!contactResults.length && <div className="chat-attach-panel-note">Không tìm thấy nhân viên.</div>}
          </div>
        </div>
      )}
      {attachPanel === 'location' && (
        <form className="chat-attach-panel" onSubmit={sendManualLocation}>
          <div className="chat-attach-panel-head"><strong>Gửi vị trí thủ công</strong><button type="button" onClick={closePanels}><X size={17} /></button></div>
          <input className="chat-attach-field" value={manualLocation} onChange={e=>setManualLocation(e.target.value)} placeholder="Dán link Google Maps hoặc tọa độ 10.123456, 106.123456" />
          <button className="chat-attach-primary" disabled={!manualLocation.trim()}>Gửi vị trí</button>
          <button type="button" className="chat-attach-secondary" onClick={shareLocation} disabled={panelBusy}>Thử lấy vị trí lại</button>
        </form>
      )}
      {attachPanel === 'cloud' && (
        <div className="chat-attach-panel">
          <div className="chat-attach-panel-head"><strong>Tài liệu của tôi</strong><button type="button" onClick={closePanels}><X size={17} /></button></div>
          {!cloudConfig && (cloudConfigs || []).map(cfg => (
            <button key={cfg.id} type="button" className="chat-cloud-row" onClick={() => browseMyCloud(cfg, cfg.type === 'gdrive' ? (cfg.remote_path || 'root') : '/')} disabled={panelBusy}>
              <FolderOpen size={18} /><span>{cfg.name}</span>
            </button>
          ))}
          {!cloudConfig && cloudConfigs && !cloudConfigs.length && !panelBusy && <div className="chat-attach-panel-note">Anh/chị chưa được cấp cloud tài liệu nào.</div>}
          {cloudConfig && <>
            <button type="button" className="chat-cloud-row back" onClick={() => {
              if (cloudPath === '/' || cloudPath === 'root' || cloudPath === cloudConfig.remote_path) { setCloudConfig(null); setCloudEntries([]) }
              else browseMyCloud(cloudConfig, cloudPath.replace(/\/[^/]+$/, '') || '/')
            }} disabled={panelBusy}><ArrowLeft size={16} /><span>{cloudConfig.name}{cloudPath !== '/' ? ` · ${cloudPath}` : ''}</span></button>
            {cloudEntries.map(entry => (
              <button key={`${entry.id || entry.name}`} type="button" className="chat-cloud-row" disabled={panelBusy}
                onClick={() => entry.is_dir ? browseMyCloud(cloudConfig, cloudConfig.type === 'gdrive' ? entry.id : (cloudPath === '/' ? `/${entry.name}` : `${cloudPath}/${entry.name}`)) : pickCloudFile(entry)}>
                {entry.is_dir ? <FolderOpen size={18} /> : <FileIcon size={18} />}<span>{entry.name}</span>
                {!entry.is_dir && entry.size ? <small>{formatFileSize(entry.size)}</small> : null}
              </button>
            ))}
            {!cloudEntries.length && !panelBusy && <div className="chat-attach-panel-note">Thư mục trống.</div>}
          </>}
        </div>
      )}
      {showPhotoPicker && (
        <div className="chat-photo-picker" role="dialog" aria-label="Chọn ảnh gửi vào chat">
          {photoError && <div className="chat-photo-error" role="alert">{photoError}</div>}
          <div className="chat-photo-grid">
            <button type="button" className="chat-photo-tile chat-photo-camera-tile" onClick={openPickerCamera} disabled={photoBusy || uploading || wsStatus !== 'open'}>
              <Camera size={30} /><span>Chụp ảnh</span>
            </button>
            {webPhotos.map(photo => {
              const order = selectedPhotoIds.indexOf(photo.id)
              return <button key={photo.id} type="button" className={`chat-photo-tile${order >= 0 ? ' selected' : ''}`} onClick={() => togglePhoto(photo.id)} aria-pressed={order >= 0}>
                <img src={photo.url} alt={photo.name || 'Ảnh đã chọn'} />
                <span className="chat-photo-check">{order >= 0 ? order + 1 : ''}</span>
              </button>
            })}
            {!webPhotos.length && recentPhotos.map(photo => {
              const id = String(photo.id); const order = selectedPhotoIds.indexOf(id)
              return <button key={id} type="button" className={`chat-photo-tile${order >= 0 ? ' selected' : ''}`} onClick={() => togglePhoto(id)} aria-pressed={order >= 0}>
                <img src={photo.thumbnail} alt={photo.name || 'Ảnh'} loading="lazy" />
                <span className="chat-photo-check">{order >= 0 ? order + 1 : ''}</span>
              </button>
            })}
            {!webPhotos.length && !recentPhotos.length && !photoBusy && (
              <button type="button" className="chat-photo-tile chat-photo-gallery-tile" onClick={() => galleryInputRef.current?.click()}>
                <ImageIcon size={30} /><span>Chọn ảnh</span>
              </button>
            )}
            {photoBusy && !recentPhotos.length && !webPhotos.length && <div className="chat-photo-loading"><Loader2 size={22} className="chat-spin" /><span>Đang tải ảnh…</span></div>}
          </div>
        </div>
      )}
      {recording && (
        <div className="chat-record-bar" role="status">
          <span className="chat-record-dot" />
          <span>Đang ghi âm {Math.floor(recordSecs / 60)}:{String(recordSecs % 60).padStart(2, '0')} — chạm mic để gửi</span>
          <button type="button" onClick={cancelRecording}>Hủy</button>
        </div>
      )}
      <form className="chat-input-bar" onSubmit={e => { e.preventDefault(); submit() }}>
        <input ref={fileInputRef} type="file" accept=".jpg,.jpeg,.png,.webp,.xlsx,.pdf,.doc,.docx,image/*,application/pdf" hidden onChange={onFileChange} />
        <input ref={cameraInputRef} type="file" accept="image/*" capture="environment" hidden onChange={onFileChange} />
        <input ref={galleryInputRef} type="file" accept="image/jpeg,image/png,image/webp" multiple hidden onChange={onWebPhotosChange} />
        <input ref={pickerCameraInputRef} type="file" accept="image/*" capture="environment" hidden onChange={onPickerCameraChange} />
        <div className="chat-input-box">
          <button type="button" className={`chat-inside-btn${showEmoji ? ' active' : ''}`} onClick={() => { setShowEmoji(v => !v); closePanels(); setShowPhotoPicker(false) }} title="Biểu cảm" aria-label="Biểu cảm"><Smile size={22} /></button>
          <textarea
            ref={textRef} className="chat-input-text" rows={1} value={text}
            onChange={e => { setText(e.target.value); onTyping?.(); e.target.style.height = 'auto'; e.target.style.height = Math.min(e.target.scrollHeight, 120) + 'px' }}
            onPaste={handlePaste}
            enterKeyHint="enter"
            onKeyDown={e => {
              if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent?.isComposing) return
              const isMobile = window.matchMedia?.('(max-width: 768px), (pointer: coarse)').matches
              if (!isMobile) { e.preventDefault(); submit() }
            }}
            placeholder="Tin nhắn"
            disabled={wsStatus !== 'open'}
          />
          <button type="button" className="chat-inside-btn" onClick={() => { closePanels(); setShowEmoji(false); setShowPhotoPicker(false); fileInputRef.current?.click() }} disabled={wsStatus !== 'open' || uploading} title="Đính kèm tệp (PDF, Word, Excel, Ảnh)" aria-label="Đính kèm tệp"><Paperclip size={20} /></button>
          <button type="button" className={`chat-inside-btn chat-more-btn${showAttachMenu ? ' active' : ''}`} onClick={() => { setShowAttachMenu(v=>!v); setAttachPanel(null); setShowEmoji(false); setShowPhotoPicker(false) }} disabled={wsStatus !== 'open' || uploading} title="Thêm vị trí, tài liệu, nhắc hẹn…" aria-label="Mở menu đính kèm"><MoreHorizontal size={22} /></button>
        </div>
        {(text.trim() || attachment || selectedPhotoIds.length) ? (
          <button type="submit" className="chat-send-btn" disabled={wsStatus !== 'open' || uploading || photoBusy} title={selectedPhotoIds.length ? `Gửi ${selectedPhotoIds.length} ảnh đã chọn` : 'Gửi tin nhắn'} aria-label={selectedPhotoIds.length ? `Gửi ${selectedPhotoIds.length} ảnh đã chọn` : 'Gửi tin nhắn'}>{photoBusy && selectedPhotoIds.length ? <Loader2 size={18} className="chat-spin" /> : <Send size={18} />}</button>
        ) : (<>
          <button type="button" className={`chat-outside-btn chat-mic-btn${recording ? ' recording' : ''}`} onClick={toggleRecording} disabled={wsStatus !== 'open' || uploading} title={recording ? 'Dừng và gửi tin thoại' : 'Ghi âm tin thoại'} aria-label={recording ? 'Dừng và gửi tin thoại' : 'Ghi âm tin thoại'}><Mic size={22} /></button>
          <button type="button" className={`chat-outside-btn chat-image-btn${showPhotoPicker ? ' active' : ''}`} onClick={() => showPhotoPicker ? closePhotoPicker() : openPhotoPicker()} disabled={wsStatus !== 'open' || uploading} title="Gửi ảnh" aria-label="Mở lưới chọn ảnh"><ImageIcon size={22} /></button>
        </>)}
      </form>
      {attachError && <div className="chat-attach-error">{attachError}</div>}
    </>
  )
})

// 2. Tách bóng chat (Ngăn chặn re-render hàng loạt 50+ tin nhắn)
const MessageItem = React.memo(({ m, mine, showDay, pinBusy, handleTogglePin, setPreview, senderName, onReply, onForward, onRecall, onReact, onSaveMyDocuments, onDeleteLocal, onCreateQuick, onRetry, onCopied }) => {
  const [showActions, setShowActions] = useState(false)
  const [showDetail, setShowDetail] = useState(false)
  const [editImg, setEditImg] = useState(null)
  const pressTimer = useRef(null)
  const longPressed = useRef(false)
  const pressStart = useRef(null)
  const actionsOpenedAt = useRef(0)
  const recalled = Boolean(m.recalled_at)
  const actionable = !recalled && !String(m.id).startsWith('temp-')
  const isImage = Boolean(m.attachment_url && isImageType(m.attachment_type))
  const openActions = () => {
    if (!actionable) return
    actionsOpenedAt.current = Date.now()
    setShowActions(true)
  }
  // Logic Zalo: bấm thường vào ảnh là xem to; chỉ nhấn lâu (hoặc chuột
  // phải desktop) mới mở menu hành động/cảm xúc. Bấm thường vào tin chữ
  // không mở menu.
  const startPress = (e) => {
    if (!actionable) return
    if (e.type === 'mousedown' && e.button !== 0) return
    longPressed.current = false
    const point = e.touches?.[0] || e
    pressStart.current = { x: point.clientX, y: point.clientY }
    clearTimeout(pressTimer.current)
    pressTimer.current = setTimeout(() => { longPressed.current = true; openActions() }, 450)
  }
  const movePress = (e) => {
    const point = e.touches?.[0] || e
    if (!pressStart.current || point.clientX === undefined) return
    if (Math.hypot(point.clientX - pressStart.current.x, point.clientY - pressStart.current.y) > 10) {
      clearTimeout(pressTimer.current)
    }
  }
  const endPress = () => clearTimeout(pressTimer.current)
  const consumeLongPressClick = () => {
    if (!longPressed.current) return false
    longPressed.current = false
    return true
  }
  const openImagePreview = () => setPreview({
    url: m.attachment_url,
    name: attachmentFileName(m),
    type: m.attachment_type,
    size: m.attachment_size,
    message: m,
    senderName,
    timeLabel: `${formatDay(m.created_at)} · ${formatTime(m.created_at)}`,
  })
  const runAction = (fn) => { setShowActions(false); fn() }
  const copyText = async () => {
    try {
      await navigator.clipboard.writeText(m.content || attachmentFileName(m) || '')
      onCopied?.('Đã sao chép tin nhắn')
    } catch (_) {
      onCopied?.('Không sao chép được trên thiết bị này')
    }
  }
  const saveImage = () => {
    const a = document.createElement('a')
    a.href = chatFileUrl(m.attachment_url); a.download = attachmentFileName(m) || 'anh.jpg'
    document.body.appendChild(a); a.click(); a.remove()
  }
  const reactionCounts = Object.values(m.reactions || {}).reduce((a, e) => ({ ...a, [e]: (a[e] || 0) + 1 }), {})
  return (
    <React.Fragment>
      {showDay && (
        <div className="chat-day-sep">
          <span>{formatDay(m.created_at)}</span>
        </div>
      )}
      <div className={`chat-msg${mine ? ' mine' : ''}`} id={`chat-msg-${m.id}`}>
        <div
          className="chat-bubble"
          onContextMenu={(e) => { if (actionable) { e.preventDefault(); openActions() } }}
          onTouchStart={startPress}
          onTouchEnd={endPress}
          onTouchMove={movePress}
          onMouseDown={startPress}
          onMouseUp={endPress}
          onMouseMove={movePress}
          onMouseLeave={endPress}
        >
          {!mine && <div className="chat-msg-sender">{senderName}</div>}
          {m.forwarded_from && !recalled && <div className="chat-forwarded"><Forward size={11} /> Đã chuyển tiếp từ {m.forwarded_from}</div>}
          {m.reply_preview?.content !== undefined && m.reply_to_id && !recalled && (
            <div className="chat-quote"><strong>{m.reply_preview.sender_name || ''}</strong><span>{m.reply_preview.content || m.reply_preview.attachment_name || 'Tệp đính kèm'}</span></div>
          )}
          {recalled
            ? <div className="chat-msg-text chat-recalled">Tin nhắn đã bị thu hồi</div>
            : m.content && <SpecialMessageCard content={m.content} senderName={senderName} mine={mine} onCopied={onCopied} />}
          {m.failed && (
            <div role="alert" className="chat-attach-error chat-failed-row">
              <span>Gửi thất bại</span>
              {onRetry && (
                <button type="button" className="chat-retry-btn" onClick={(e) => { e.stopPropagation(); onRetry(m) }}>
                  <RotateCw size={12} aria-hidden="true" /> Gửi lại
                </button>
              )}
            </div>
          )}
          {m.is_sent === false && !m.failed && <small>{m.uncertain ? 'Mất kết nối trước xác nhận. Kiểm tra lịch sử trước khi gửi lại.' : 'Đang chờ xác nhận lưu…'}</small>}
          {!recalled && m.attachment_url && isImageType(m.attachment_type) ? (
            <button
              type="button"
              className="chat-msg-img-btn"
              onClick={(e) => { e.stopPropagation(); if (consumeLongPressClick()) return; openImagePreview() }}
              title="Bấm để xem ảnh"
            >
              <img className="chat-msg-img" src={chatThumbUrl(chatFileUrl(m.attachment_url))} alt={attachmentFileName(m)} loading="lazy" decoding="async" draggable={false} />
            </button>
          ) : !recalled && m.attachment_url && isAudioType(m.attachment_type) ? (
            <span className="chat-audio-msg" onClick={(e) => e.stopPropagation()}>
              <Mic size={16} />
              <audio controls preload="metadata" src={chatFileUrl(m.attachment_url)} />
            </span>
          ) : (
            !recalled && m.attachment_url && (
              <a className="chat-msg-attach" href={chatFileUrl(m.attachment_url)} target="_blank" rel="noreferrer">
                <span className="chat-file-card">
                  <span className="chat-file-icon">
                    {(() => {
                      const t = (m.attachment_type || '').toLowerCase()
                      if (t === 'pdf') return <FileText size={22} />
                      if (t === 'xlsx' || t === 'xls') return <FileSpreadsheet size={22} />
                      if (t === 'doc' || t === 'docx') return <FileText size={22} />
                      return <FileIcon size={22} />
                    })()}
                  </span>
                  <span className="chat-file-meta">
                    <span className="chat-file-name">{attachmentFileName(m)}</span>
                    <span className="chat-file-size">
                      {formatFileSize(m.attachment_size)}
                      {m.attachment_type ? ` · ${m.attachment_type.toUpperCase()}` : ''}
                    </span>
                  </span>
                </span>
              </a>
            )
          )}
        </div>
        {actionable && (
          <div className="chat-hover-actions" aria-label="Thao tác nhanh tin nhắn">
            <button type="button" onClick={() => onReply(m)} title="Trả lời" aria-label="Trả lời"><Reply size={14} /></button>
            {m.content && (
              <button type="button" onClick={copyText} title="Sao chép" aria-label="Sao chép"><Copy size={14} /></button>
            )}
            <button type="button" onClick={openActions} title="Thêm tùy chọn" aria-label="Thêm tùy chọn"><MoreHorizontal size={14} /></button>
          </div>
        )}
        <div className="chat-msg-meta">
          {m.is_pinned && <span className="chat-msg-pinned-flag" title="Tin nhắn đã ghim"><Pin size={11} /></span>}
          <span className="chat-msg-time">{formatDayShort(m.created_at)} · {formatTime(m.created_at)}</span>
          {Object.keys(reactionCounts).length > 0 && (
            <span className="chat-reaction-chips">{Object.entries(reactionCounts).map(([e, n]) => <span key={e}>{e}{n > 1 ? ` ${n}` : ''}</span>)}</span>
          )}
          {mine && !recalled && !m.failed && m.is_sent !== false && (
            m.read_by?.length > 0
              ? <span className="chat-read-receipt seen" title={`Đã xem (${m.read_by.length})`}><CheckCheck size={13} aria-hidden="true" /> Đã xem{m.read_by.length > 1 ? ` ${m.read_by.length}` : ''}</span>
              : <span className="chat-read-receipt sent" title="Đã gửi"><Check size={12} aria-hidden="true" /></span>
          )}
        </div>
      </div>
      {showActions && (
        <div className="chat-sheet-overlay" onClick={() => { if (Date.now() - actionsOpenedAt.current < 500) return; setShowActions(false) }}>
          <div className="chat-sheet" role="dialog" aria-label="Tùy chọn tin nhắn" onClick={(e) => e.stopPropagation()}>
            <div className="chat-sheet-reactions">
              {REACTIONS.map(e => (
                <button key={e} type="button" aria-label={`Thả cảm xúc ${e}`} onClick={() => runAction(() => onReact(m, e))}>{e}</button>
              ))}
            </div>
            <div className="chat-sheet-grid">
              {isImage && (
                <button type="button" onClick={() => runAction(openImagePreview)}>
                  <span className="chat-sheet-icon"><Camera size={20} /></span><span>Xem ảnh</span>
                </button>
              )}
              <button type="button" onClick={() => runAction(() => onReply(m))}>
                <span className="chat-sheet-icon"><Reply size={20} /></span><span>Trả lời</span>
              </button>
              <button type="button" onClick={() => runAction(() => onForward([m.id]))}>
                <span className="chat-sheet-icon"><Forward size={20} /></span><span>Chuyển tiếp</span>
              </button>
              <button type="button" onClick={() => runAction(() => onSaveMyDocuments?.(m))}>
                <span className="chat-sheet-icon"><FolderOpen size={20} /></span><span>Lưu My Documents</span>
              </button>
              {mine && (
                <button type="button" onClick={() => runAction(() => onRecall(m))}>
                  <span className="chat-sheet-icon"><Undo2 size={20} /></span><span>Thu hồi</span>
                </button>
              )}
              {m.content && (
                <button type="button" onClick={() => runAction(copyText)}>
                  <span className="chat-sheet-icon"><Copy size={20} /></span><span>Sao chép</span>
                </button>
              )}
              <button type="button" disabled={!!pinBusy} onClick={() => runAction(() => handleTogglePin(m))}>
                <span className="chat-sheet-icon">{m.is_pinned ? <PinOff size={20} /> : <Pin size={20} />}</span><span>{m.is_pinned ? 'Bỏ ghim' : 'Ghim'}</span>
              </button>
              {isImage && (
                <button type="button" onClick={() => runAction(saveImage)}>
                  <span className="chat-sheet-icon"><Download size={20} /></span><span>Lưu ảnh</span>
                </button>
              )}
              {isImage && (
                <button type="button" onClick={() => runAction(() => setEditImg({ rotate: 0, flip: 1 }))}>
                  <span className="chat-sheet-icon"><Pencil size={20} /></span><span>Sửa ảnh</span>
                </button>
              )}
              {m.content && (
                <button type="button" onClick={() => runAction(() => onCreateQuick?.(m))}>
                  <span className="chat-sheet-icon"><Zap size={20} /></span><span>Tạo tin nhắn nhanh</span>
                </button>
              )}
              <button type="button" onClick={() => runAction(() => setShowDetail(true))}>
                <span className="chat-sheet-icon"><Info size={20} /></span><span>Chi tiết</span>
              </button>
              <button type="button" className="danger" onClick={() => runAction(() => onDeleteLocal?.(m))}>
                <span className="chat-sheet-icon"><Trash2 size={20} /></span><span>Xóa</span>
              </button>
            </div>
          </div>
        </div>
      )}
      {showDetail && (
        <div className="chat-sheet-overlay" onClick={() => setShowDetail(false)}>
          <div className="chat-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="chat-detail-list">
              <p><strong>Người gửi:</strong> {senderName}</p>
              <p><strong>Thời gian:</strong> {formatDay(m.created_at)} {formatTime(m.created_at)}</p>
              {m.content && <p><strong>Nội dung:</strong> {m.content}</p>}
              {m.attachment_url && <p><strong>Tệp:</strong> {attachmentFileName(m)}{m.attachment_size ? ` · ${formatFileSize(m.attachment_size)}` : ''}</p>}
              {m.is_pinned && <p><strong>Đã ghim</strong></p>}
              {(m.read_by?.length > 0) && <p><strong>Đã xem:</strong> {m.read_by.length}</p>}
            </div>
            <button type="button" className="chat-sheet-close" onClick={() => setShowDetail(false)}>Đóng</button>
          </div>
        </div>
      )}
      {editImg && isImage && (
        <div className="chat-sheet-overlay" onClick={() => setEditImg(null)}>
          <div className="chat-sheet chat-edit-sheet" onClick={(e) => e.stopPropagation()}>
            <img src={chatFileUrl(m.attachment_url)} alt={attachmentFileName(m)}
              style={{ transform: `rotate(${editImg.rotate}deg) scaleX(${editImg.flip})` }} />
            <div className="chat-edit-actions">
              <button type="button" onClick={() => setEditImg(v => ({ ...v, rotate: (v.rotate + 90) % 360 }))}>Xoay</button>
              <button type="button" onClick={() => setEditImg(v => ({ ...v, flip: -v.flip }))}>Lật ngang</button>
              <button type="button" onClick={async () => {
                try {
                  const img = new Image(); img.crossOrigin = 'anonymous'
                  await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = chatFileUrl(m.attachment_url) })
                  const swap = editImg.rotate % 180 !== 0
                  const c = document.createElement('canvas')
                  c.width = swap ? img.naturalHeight : img.naturalWidth
                  c.height = swap ? img.naturalWidth : img.naturalHeight
                  const ctx = c.getContext('2d')
                  ctx.translate(c.width / 2, c.height / 2)
                  ctx.rotate(editImg.rotate * Math.PI / 180); ctx.scale(editImg.flip, 1)
                  ctx.drawImage(img, -img.naturalWidth / 2, -img.naturalHeight / 2)
                  const a = document.createElement('a')
                  a.href = c.toDataURL('image/jpeg', 0.92); a.download = 'anh-da-sua.jpg'; a.click()
                } catch (_) { window.alert('Không lưu được ảnh đã sửa.') }
              }}>Lưu ảnh đã sửa</button>
            </div>
            <button type="button" className="chat-sheet-close" onClick={() => setEditImg(null)}>Đóng</button>
          </div>
        </div>
      )}
    </React.Fragment>
  )
})

// ─── MAIN COMPONENT ────────────────────────────────────────────
export default function Chat() {
  const userCode = sessionStorage.getItem('user_code') || ''
  const userRole = sessionStorage.getItem('user_role') || 'user'
  const userDept = sessionStorage.getItem('user_department') || ''

  const isAdmin = userRole === 'admin'
  const isHead = userRole === 'head'
  const canCreateDeptRoom = isAdmin || isHead

  // State
  const [rooms, setRooms] = useState([])
  const [employees, setEmployees] = useState([])
  const [departments, setDepartments] = useState([])
  const [nameMap, setNameMap] = useState({})
  const [presenceByCode, setPresenceByCode] = useState({})
  const [presenceNow, setPresenceNow] = useState(Date.now())
  const [roomSearch, setRoomSearch] = useState('')
  const [activeRoomId, setActiveRoomId] = useState(null)
  const [messages, setMessages] = useState([])
  const [hasMore, setHasMore] = useState(false)
  const [loadingRooms, setLoadingRooms] = useState(true)
  const [loadingMsgs, setLoadingMsgs] = useState(false)
  const [loadedRoomId, setLoadedRoomId] = useState(null)
  const [messageLoadError, setMessageLoadError] = useState('')
  const [wsStatus, setWsStatus] = useState('connecting')

  const [attachment, setAttachment] = useState(null)
  const [uploading, setUploading] = useState(false)
  const [uploadLabel, setUploadLabel] = useState('')
  const [attachError, setAttachError] = useState('')
  const [newMessageRooms, setNewMessageRooms] = useState(new Set())
  const [preview, setPreview] = useState(null)

  const [pinnedMessages, setPinnedMessages] = useState([])
  const [showPinsList, setShowPinsList] = useState(false)
  const [pinBusy, setPinBusy] = useState(null)
  const [replyTo, setReplyTo] = useState(null)
  const [typingUsers, setTypingUsers] = useState({})
  const [forwardIds, setForwardIds] = useState(null)
  const [msgSearch, setMsgSearch] = useState('')
  const [showMsgSearch, setShowMsgSearch] = useState(false)
  const [searchResults, setSearchResults] = useState(null)
  const [searchLoading, setSearchLoading] = useState(false)
  const [searchIndex, setSearchIndex] = useState(-1)
  const searchInputRef = useRef(null)
  const lastSearchQueryRef = useRef('')
  const closeMsgSearch = useCallback(() => {
    setShowMsgSearch(false)
    setSearchResults(null)
    setSearchLoading(false)
    setSearchIndex(-1)
    setMsgSearch('')
    lastSearchQueryRef.current = ''
  }, [])
  const [deletedIds, setDeletedIds] = useState(() => readDeletedIds())
  const [showScrollDown, setShowScrollDown] = useState(false)
  const [pendingNewCount, setPendingNewCount] = useState(0)
  // activeRoom phải khai báo TRƯỚC khối gọi WebRTC bên dưới: startCall
  // đưa activeRoom vào dependency array của useCallback, mảng này được
  // đánh giá ngay lúc render — khai báo sau gây TDZ
  // "Cannot access 'Ha' before initialization" (GF-U28LNG, 1.0.165).
  const activeRoom = useMemo(() => rooms.find(r => r.id === activeRoomId), [rooms, activeRoomId])
  const [toastMsg, setToastMsg] = useState(null)
  const toastTimerRef = useRef(null)
  const prevMsgCountRef = useRef(0)
  const typingSentRef = useRef(0)

  // WebRTC Voice / Video Call state
  const [callState, setCallState] = useState(null)
  const callStateRef = useRef(null)
  const [localStream, setLocalStream] = useState(null)
  const localStreamRef = useRef(null)
  const [remoteStream, setRemoteStream] = useState(null)
  const [callMuted, setCallMuted] = useState(false)
  const [callCamOff, setCallCamOff] = useState(false)
  const pcRef = useRef(null)
  // Một call_id một màn: native Android đã hiện màn gọi (khoá/tắt màn/nền)
  // thì web không dựng modal thứ hai; claim có thể tới trước offer.
  const nativeClaimedCallsRef = useRef(new Set())
  const pendingIceRef = useRef([])
  const callTimeoutRef = useRef(null)
  const iceRestartAttemptsRef = useRef(0)
  const disconnectTimerRef = useRef(null)
  const iceWatchdogTimerRef = useRef(null)
  const callSignalQueueRef = useRef([])
  const wakeLockRef = useRef(null)
  const camToggleBusyRef = useRef(false)
  // Render window: lịch sử/search có thể nạp 1.500 tin nhưng DOM chỉ giữ
  // tối đa 300 tin gần nhất (mở rộng khi tải cũ/tìm kiếm) để tránh lag.
  const [messageRenderLimit, setMessageRenderLimit] = useState(300)

  const setCallStateSync = useCallback((next) => {
    callStateRef.current = typeof next === 'function' ? next(callStateRef.current) : next
    setCallState(callStateRef.current)
  }, [])

  const showToast = useCallback((msg, tone = 'info', duration = 2600) => {
    setToastMsg({ text: msg, tone })
    clearTimeout(toastTimerRef.current)
    toastTimerRef.current = setTimeout(() => setToastMsg(null), duration)
  }, [])

  const flushCallSignals = useCallback(() => {
    if (wsRef.current?.readyState !== WebSocket.OPEN) return
    const now = Date.now()
    const queued = callSignalQueueRef.current.filter(item => now - item.queuedAt < 60000)
    callSignalQueueRef.current = []
    for (const item of queued) {
      try { wsRef.current.send(JSON.stringify(item.payload)) } catch {
        callSignalQueueRef.current.push(item)
      }
    }
  }, [])

  const sendCallSignal = useCallback((payload) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      try { wsRef.current.send(JSON.stringify(payload)); return } catch { /* queue below */ }
    }
    // WS rớt giữa cuộc gọi: giữ tín hiệu quan trọng (offer/answer/ICE/end)
    // tối đa 60 giây, reconnect xong gửi lại — không mất restart/end oan.
    const queue = callSignalQueueRef.current
    queue.push({ payload, queuedAt: Date.now() })
    if (queue.length > 100) queue.splice(0, queue.length - 100)
  }, [])

  const cleanupCall = useCallback(() => {
    clearTimeout(callTimeoutRef.current)
    callTimeoutRef.current = null
    clearTimeout(disconnectTimerRef.current)
    disconnectTimerRef.current = null
    clearTimeout(iceWatchdogTimerRef.current)
    iceWatchdogTimerRef.current = null
    void releaseCallWakeLock(wakeLockRef.current)
    wakeLockRef.current = null
    iceRestartAttemptsRef.current = 0
    pendingIceRef.current = []
    if (pcRef.current) {
      try { pcRef.current.close() } catch { /* noop */ }
      pcRef.current = null
    }
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach(t => { try { t.stop() } catch { /* noop */ } })
      localStreamRef.current = null
    }
    setLocalStream(null)
    setRemoteStream(null)
    setCallMuted(false)
    setCallCamOff(false)
    setCallStateSync(null)
  }, [setCallStateSync])

  useEffect(() => () => cleanupCall(), [cleanupCall])

  // Android 14+: chưa cấp quyền toàn màn hình thì máy ngủ chỉ hiện thông
  // báo thường, không bật màn hình Nghe/Từ chối. Nhắc + mở Cài đặt một lần.
  useEffect(() => {
    let alive = true
    checkFullScreenIntent().then(granted => {
      if (!alive || granted) return
      try {
        const askedAt = Number(localStorage.getItem('gf_fsi_asked') || 0)
        if (Date.now() - askedAt < 24 * 3600 * 1000) return
        localStorage.setItem('gf_fsi_asked', String(Date.now()))
      } catch { /* noop */ }
      showToast('Bật "Hiển thị thông báo toàn màn hình" để máy ngủ hiện cuộc gọi đến', 'error', 6000)
      setTimeout(() => { void openFullScreenIntentSettings() }, 1200)
    })
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Route âm thanh chỉ do ChatCallModal điều khiển (auto lúc mở, nút Loa
  // đổi tay). Chat.jsx KHÔNG áp lại 'auto' khi connected nữa — trước đây
  // hai nơi cùng điều khiển làm Bluetooth bị ghi đè về auto. Ở đây chỉ
  // trả audio về bình thường khi cuộc gọi đã kết thúc.
  useEffect(() => {
    if (!callState) setNativeCallAudio(false)
  }, [callState])

  // Wake-lock: giữ màn hình sáng khi đang gọi/kết nối, thả khi kết thúc;
  // tab ẩn rồi hiện lại thì xin lại vì trình duyệt tự thả lock.
  useEffect(() => {
    const active = ['calling', 'connecting', 'connected'].includes(callState?.status)
    if (!active) return undefined
    let alive = true
    const acquire = async () => {
      if (!alive || wakeLockRef.current) return
      const lock = await acquireCallWakeLock()
      if (!alive) { void releaseCallWakeLock(lock); return }
      wakeLockRef.current = lock
      lock?.addEventListener?.('release', () => {
        if (wakeLockRef.current === lock) wakeLockRef.current = null
      })
    }
    void acquire()
    const onVisible = () => { if (!document.hidden) void acquire() }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      alive = false
      document.removeEventListener('visibilitychange', onVisible)
      void releaseCallWakeLock(wakeLockRef.current)
      wakeLockRef.current = null
    }
  }, [callState?.status, callState?.callId])

  const logCallHistory = useCallback((roomId, text) => {
    if (!roomId || wsRef.current?.readyState !== WebSocket.OPEN) return
    try {
      wsRef.current.send(JSON.stringify({ room_id: roomId, content: text }))
    } catch { /* noop */ }
  }, [])

  // Mạng chập (ICE disconnected/failed) KHÔNG kết thúc cuộc gọi ngay:
  // chờ khôi phục, người gọi tự ICE-restart tối đa 3 lần. Chỉ hết lượt
  // nối lại mới đóng cả hai phía.
  const initiateIceRestart = useCallback(async () => {
    const cur = callStateRef.current
    const pc = pcRef.current
    if (!cur || !pc || !cur.isCaller) return
    if (iceRestartAttemptsRef.current >= 3) {
      sendCallSignal({ event: 'call_end', room_id: cur.roomId, call_id: cur.callId, target_code: cur.targetCode, reason: 'Mất kết nối' })
      cleanupCall()
      showToast('Mất kết nối cuộc gọi', 'error')
      return
    }
    iceRestartAttemptsRef.current += 1
    try {
      if (pc.restartIce) pc.restartIce()
      const offer = await pc.createOffer({ iceRestart: true })
      await pc.setLocalDescription(offer)
      sendCallSignal({
        event: 'call_offer',
        room_id: cur.roomId,
        call_id: cur.callId,
        call_type: cur.callType,
        target_code: cur.targetCode,
        sdp: { type: offer.type, sdp: offer.sdp },
        restart: true,
      })
    } catch { /* lượt sau qua disconnect timer */ }
  }, [sendCallSignal, cleanupCall, showToast])

  const handleCallConnectionState = useCallback((st) => {
    const cur = callStateRef.current
    if (!cur) return
    if (st === 'connected' || st === 'completed') {
      if (pcRef.current) void applyCallBitrateCaps(pcRef.current)
      clearTimeout(callTimeoutRef.current)
      clearTimeout(disconnectTimerRef.current)
      disconnectTimerRef.current = null
      clearTimeout(iceWatchdogTimerRef.current)
      iceWatchdogTimerRef.current = null
      iceRestartAttemptsRef.current = 0
      setCallStateSync(prev => prev ? {
        ...prev, status: 'connected', reconnecting: false,
        connectedAt: prev.connectedAt || Date.now(),
      } : prev)
    } else if (st === 'checking') {
      // Watchdog connecting: ICE checking quá 15 giây chưa connected thì
      // người gọi ICE-restart (tối đa 3 lượt trong initiateIceRestart),
      // máy nhận chờ offer restart thay vì treo Đang kết nối vô hạn.
      clearTimeout(iceWatchdogTimerRef.current)
      iceWatchdogTimerRef.current = setTimeout(() => {
        const now = callStateRef.current
        const pc = pcRef.current
        if (!now || !pc || pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') return
        setCallStateSync(prev => prev ? { ...prev, reconnecting: true } : prev)
        if (now.isCaller) void initiateIceRestart()
      }, 15000)
    } else if (st === 'disconnected') {
      // Chập mạng ngắn thường tự hồi trong vài giây — chờ, chưa out.
      // Áp cả khi đang connecting (trước đây chỉ connected nên connecting
      // bị disconnected không bao giờ restart).
      if (cur.status === 'connected' || cur.status === 'connecting' || cur.status === 'calling') {
        setCallStateSync(prev => prev ? { ...prev, reconnecting: true } : prev)
      }
      clearTimeout(disconnectTimerRef.current)
      disconnectTimerRef.current = setTimeout(() => {
        const now = callStateRef.current
        const pc = pcRef.current
        if (!now || !pc || pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') return
        if (now.isCaller) void initiateIceRestart()
        else if (now.reconnecting) {
          disconnectTimerRef.current = setTimeout(() => {
            if (callStateRef.current?.reconnecting) {
              cleanupCall()
              showToast('Mất kết nối cuộc gọi', 'error')
            }
          }, 25000)
        }
      }, 8000)
    } else if (st === 'failed') {
      if (cur.status === 'connected' || cur.status === 'connecting') {
        setCallStateSync(prev => prev ? { ...prev, reconnecting: true } : prev)
        clearTimeout(disconnectTimerRef.current)
        disconnectTimerRef.current = setTimeout(() => {
          const now = callStateRef.current
          if (!now) return
          if (now.isCaller) {
            void initiateIceRestart()
          } else if (now.reconnecting) {
            // Máy nhận chờ offer ICE-restart từ người gọi; quá 25s không
            // thấy mới đóng, tránh treo vô hạn.
            disconnectTimerRef.current = setTimeout(() => {
              if (callStateRef.current?.reconnecting) {
                cleanupCall()
                showToast('Mất kết nối cuộc gọi', 'error')
              }
            }, 25000)
          }
        }, 1500)
      }
    } else if (st === 'closed') {
      cleanupCall()
    }
  }, [initiateIceRestart, cleanupCall, setCallStateSync, showToast])

  const startCall = useCallback(async (callType) => {
    if (!activeRoom || wsStatus !== 'open') {
      showToast('Chưa kết nối máy chủ chat để thực hiện cuộc gọi', 'error')
      return
    }
    if (callStateRef.current) {
      showToast('Bạn đang trong một cuộc gọi khác', 'error')
      return
    }
    const targetCode = activeRoom.type === 'direct'
      ? (activeRoom.member_codes || []).find(c => c !== userCode) || ''
      : ''
    const callId = `call-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    try {
      const [stream, iceRes] = await Promise.all([
        acquireCallMedia(callType),
        getChatIceServers().catch(() => null),
      ])
      const iceServers = iceRes?.data?.iceServers
      logCallEvent(callId, activeRoom.id, 'caller_media_ok', `type=${callType} audio=${stream.getAudioTracks().length} video=${stream.getVideoTracks().length} iceServers=${iceServers?.length || 0}`)
      localStreamRef.current = stream
      setLocalStream(stream)
      const pc = createPeerConnection({
        iceServers,
        onIceCandidate: (candidate) => {
          sendCallSignal({
            event: 'call_ice',
            room_id: activeRoom.id,
            call_id: callId,
            target_code: targetCode,
            candidate,
          })
        },
        onRemoteStream: (rStream) => setRemoteStream(rStream),
        onConnectionState: handleCallConnectionState,
      })
      stream.getAudioTracks().forEach(t => { t.enabled = true })
      if (!stream.getAudioTracks().length) throw new Error('Không bật được Micro cho cuộc gọi.')
      stream.getTracks().forEach(t => pc.addTrack(t, stream))
      preferOpusAudio(pc)
      preferH264Video(pc)
      void applyCallBitrateCaps(pc)
      pcRef.current = pc

      setCallStateSync({
        callId,
        roomId: activeRoom.id,
        callType,
        targetCode,
        peerName: roomDisplayName(activeRoom),
        status: 'calling',
        isCaller: true,
      })

      const offer = await pc.createOffer()
      const tunedOffer = { type: offer.type, sdp: optimizeAudioSdp(offer.sdp) }
      await pc.setLocalDescription(tunedOffer)
      sendCallSignal({
        event: 'call_offer',
        room_id: activeRoom.id,
        call_id: callId,
        call_type: callType,
        target_code: targetCode,
        sdp: tunedOffer,
      })

      callTimeoutRef.current = setTimeout(() => {
        const cur = callStateRef.current
        if (cur && cur.callId === callId && cur.status === 'calling') {
          sendCallSignal({ event: 'call_end', room_id: cur.roomId, call_id: callId, target_code: cur.targetCode, reason: 'Không có phản hồi' })
          logCallHistory(cur.roomId, `${callType === 'video' ? 'Cuộc gọi video' : 'Cuộc gọi thoại'} nhỡ (không có phản hồi)`)
          cleanupCall()
          showToast('Không liên lạc được — người nhận không nghe máy', 'info')
        }
      }, 45000)
    } catch (err) {
      cleanupCall()
      showToast(err?.message || 'Không thể bật Micro/Camera', 'error', 8000)
    }
  }, [activeRoom, wsStatus, userCode, sendCallSignal, cleanupCall, setCallStateSync, showToast, logCallHistory, handleCallConnectionState])

  const acceptIncomingCall = useCallback(async () => {
    const cur = callStateRef.current
    if (!cur || (cur.status !== 'incoming' && !(cur.status === 'connecting' && cur.autoAnswer))) return
    try {
      setCallStateSync(prev => prev ? { ...prev, status: 'connecting', autoAnswer: false } : prev)
      const [stream, iceRes] = await Promise.all([
        acquireCallMedia(cur.callType),
        getChatIceServers().catch(() => null),
      ])
      const iceServers = iceRes?.data?.iceServers
      logCallEvent(cur.callId, cur.roomId, 'callee_media_ok', `type=${cur.callType} audio=${stream.getAudioTracks().length} video=${stream.getVideoTracks().length} iceServers=${iceServers?.length || 0}`)
      localStreamRef.current = stream
      setLocalStream(stream)
      const pc = createPeerConnection({
        iceServers,
        onIceCandidate: (candidate) => {
          sendCallSignal({
            event: 'call_ice',
            room_id: cur.roomId,
            call_id: cur.callId,
            target_code: cur.targetCode,
            candidate,
          })
        },
        onRemoteStream: (rStream) => setRemoteStream(rStream),
        onConnectionState: handleCallConnectionState,
      })
      stream.getAudioTracks().forEach(t => { t.enabled = true })
      if (!stream.getAudioTracks().length) throw new Error('Không bật được Micro cho cuộc gọi.')
      stream.getTracks().forEach(t => pc.addTrack(t, stream))
      preferOpusAudio(pc)
      preferH264Video(pc)
      void applyCallBitrateCaps(pc)
      pcRef.current = pc
      await pc.setRemoteDescription(new RTCSessionDescription(cur.remoteSdp))
      for (const cand of pendingIceRef.current) {
        try { await pc.addIceCandidate(new RTCIceCandidate(cand)) } catch { /* noop */ }
      }
      pendingIceRef.current = []
      const answer = await pc.createAnswer()
      const tunedAnswer = { type: answer.type, sdp: optimizeAudioSdp(answer.sdp) }
      await pc.setLocalDescription(tunedAnswer)
      sendCallSignal({
        event: 'call_answer',
        room_id: cur.roomId,
        call_id: cur.callId,
        call_type: cur.callType,
        target_code: cur.targetCode,
        sdp: tunedAnswer,
      })
      setCallStateSync(prev => prev ? { ...prev, status: 'connecting' } : prev)
    } catch (err) {
      sendCallSignal({ event: 'call_reject', room_id: cur.roomId, call_id: cur.callId, target_code: cur.targetCode, reason: 'Không bật được thiết bị' })
      cleanupCall()
      showToast(err?.message || 'Không thể bật Micro/Camera', 'error', 8000)
    }
  }, [sendCallSignal, cleanupCall, setCallStateSync, showToast, handleCallConnectionState])

  // Bấm Nghe ở màn hình gọi native (khoá máy): vào /chat auto_answer=1,
  // tự nghe luôn, không bắt bấm Nghe lần hai.
  const autoAnswerDoneRef = useRef('')
  useEffect(() => {
    if (!callState || (callState.status !== 'incoming' && !(callState.status === 'connecting' && callState.autoAnswer))) return
    try {
      const params = new URLSearchParams(window.location.search)
      if (params.get('auto_answer') !== '1') return
      const wanted = params.get('call_id') || ''
      if (wanted && wanted !== callState.callId) return
      if (autoAnswerDoneRef.current === callState.callId) return
      autoAnswerDoneRef.current = callState.callId
      params.delete('auto_answer')
      window.history.replaceState(null, '', `${window.location.pathname}${params.toString() ? `?${params}` : ''}`)
      void acceptIncomingCall()
    } catch { /* noop */ }
  }, [callState, acceptIncomingCall])

  const rejectIncomingCall = useCallback(() => {
    const cur = callStateRef.current
    if (cur) {
      sendCallSignal({ event: 'call_reject', room_id: cur.roomId, call_id: cur.callId, target_code: cur.targetCode, reason: 'Đã từ chối' })
    }
    cleanupCall()
  }, [sendCallSignal, cleanupCall])

  const endActiveCall = useCallback((elapsedSec = 0) => {
    const cur = callStateRef.current
    if (cur) {
      sendCallSignal({ event: 'call_end', room_id: cur.roomId, call_id: cur.callId, target_code: cur.targetCode })
      if (cur.status === 'connected' && elapsedSec > 0) {
        const mm = String(Math.floor(elapsedSec / 60)).padStart(2, '0')
        const ss = String(elapsedSec % 60).padStart(2, '0')
        logCallHistory(cur.roomId, `${cur.callType === 'video' ? 'Cuộc gọi video' : 'Cuộc gọi thoại'} · ${mm}:${ss}`)
      }
    }
    cleanupCall()
  }, [sendCallSignal, cleanupCall, logCallHistory])

  // Cuộc gọi đến không ai huỷ (người gọi mất mạng): tự hết chuông sau 50s,
  // không treo màn hình Nghe/Từ chối vô hạn.
  useEffect(() => {
    if (callState?.status !== 'incoming') return undefined
    const timer = setTimeout(() => {
      if (callStateRef.current?.status === 'incoming') {
        cleanupCall()
        showToast('Cuộc gọi nhỡ', 'info')
      }
    }, 50000)
    return () => clearTimeout(timer)
  }, [callState?.status, callState?.callId, cleanupCall, showToast])

  const toggleCallMute = useCallback(() => {
    const tracks = localStreamRef.current?.getAudioTracks() || []
    setCallMuted(prev => {
      const next = !prev
      tracks.forEach(t => { t.enabled = !next })
      return next
    })
  }, [])

  const toggleCallCam = useCallback(async () => {
    if (camToggleBusyRef.current || !pcRef.current || !localStreamRef.current) return
    camToggleBusyRef.current = true
    try {
      const sender = pcRef.current.getSenders().find(item => item.track?.kind === 'video')
        || pcRef.current.getTransceivers?.().find(item => item.sender?.track?.kind === 'video' || item.receiver?.track?.kind === 'video')?.sender
      if (!callCamOff) {
        // Tắt thật: replaceTrack(null) + stop() để cảm biến/đèn camera tắt,
        // không chỉ enabled=false (cảm biến vẫn chạy, tốn pin/nhiệt).
        const tracks = localStreamRef.current.getVideoTracks()
        if (sender?.replaceTrack) await sender.replaceTrack(null)
        tracks.forEach(track => { try { track.stop() } catch { /* noop */ } })
        const audioTracks = localStreamRef.current.getAudioTracks()
        const nextStream = new MediaStream(audioTracks)
        localStreamRef.current = nextStream
        setLocalStream(nextStream)
        setCallCamOff(true)
      } else {
        const track = await acquireCallCamera()
        track.enabled = true
        if (sender?.replaceTrack) await sender.replaceTrack(track)
        else pcRef.current.addTrack(track, localStreamRef.current)
        const nextStream = new MediaStream([
          ...localStreamRef.current.getAudioTracks(),
          track,
        ])
        localStreamRef.current = nextStream
        setLocalStream(nextStream)
        preferH264Video(pcRef.current)
        void applyCallBitrateCaps(pcRef.current)
        setCallCamOff(false)
      }
    } catch (err) {
      showToast(err?.message || 'Không bật lại được Camera', 'error', 6000)
    } finally {
      camToggleBusyRef.current = false
    }
  }, [callCamOff, showToast])

  // Modals
  const [showCreate, setShowCreate] = useState(false)
  const [showSoundSettings, setShowSoundSettings] = useState(false)
  const [roomType, setRoomType] = useState('direct')
  const [groupName, setGroupName] = useState('')
  const [deptSelect, setDeptSelect] = useState('')
  const [selectedCodes, setSelectedCodes] = useState([])
  const [empSearch, setEmpSearch] = useState('')
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState('')

  const [manageRoom, setManageRoom] = useState(null)
  const [manageTab, setManageTab] = useState('members')
  const [memberList, setMemberList] = useState([])
  const [memberSearch, setMemberSearch] = useState('')
  const [renameName, setRenameName] = useState('')
  const [managing, setManaging] = useState(false)
  const [manageError, setManageError] = useState('')

  const [deleteTarget, setDeleteTarget] = useState(null)
  const [deleting, setDeleting] = useState(false)
  const [roomMenu, setRoomMenu] = useState(null)
  const [roomActionConfirm, setRoomActionConfirm] = useState(null)
  const [roomActionBusy, setRoomActionBusy] = useState(false)
  const roomPressTimerRef = useRef(null)
  const roomLongPressedRef = useRef(false)
  const roomPressStartRef = useRef(null)

  const [showArchive, setShowArchive] = useState(false)
  const [archiveMode, setArchiveMode] = useState('month')
  const [archiveDay, setArchiveDay] = useState(DEFAULT_ARCHIVE_RANGE.end)
  const [archiveMonth, setArchiveMonth] = useState(DEFAULT_ARCHIVE_RANGE.month)
  const [archiveStart, setArchiveStart] = useState(DEFAULT_ARCHIVE_RANGE.start)
  const [archiveEnd, setArchiveEnd] = useState(DEFAULT_ARCHIVE_RANGE.end)
  const [archiveTypes, setArchiveTypes] = useState({ department: true, group: true, direct: true })
  const [archivePreview, setArchivePreview] = useState(null)
  const [selectedArchiveRoomIds, setSelectedArchiveRoomIds] = useState([])
  const [archives, setArchives] = useState([])
  const [archiveBusy, setArchiveBusy] = useState(false)
  const [archiveError, setArchiveError] = useState('')
  const archiveFileRef = useRef(null)

  // Refs
  const wsRef = useRef(null)
  const reconnectTimerRef = useRef(null)
  const shouldReconnectRef = useRef(true)
  const activeRoomIdRef = useRef(activeRoomId)
  const msgsBoxRef = useRef(null)
  const retryCountRef = useRef(0)
  const heartbeatRef = useRef(null)
  const pollTimerRef = useRef(null)
  const lastMsgTimestampRef = useRef(null)
  const isAtBottomRef = useRef(true)
  const roomLoadSeqRef = useRef(0)
  const seenWsMessageIdsRef = useRef(new Set())

  useEffect(() => { activeRoomIdRef.current = activeRoomId }, [activeRoomId])

  // Nhãn "Vừa mới hoạt động / Hoạt động X phút trước" tự già theo thời gian,
  // kể cả khi không có sự kiện presence mới từ server.
  useEffect(() => {
    const timer = window.setInterval(() => setPresenceNow(Date.now()), 30000)
    return () => window.clearInterval(timer)
  }, [])

  // Đồng bộ presence định kỳ khi Chat đang mở: server hợp nhất WS + hoạt
  // động API/SSE gần đây, nên người đang dùng app ở module khác vẫn xanh.
  useEffect(() => {
    const refreshPresence = () => {
      if (document.visibilityState === 'hidden' || navigator.onLine === false) return
      getChatOnline().then(res => {
        const next = {}
        ;(res.data?.data || []).forEach(user => {
          if (!user.employee_code) return
          next[user.employee_code] = {
            employee_code: user.employee_code,
            status: user.presence_status || (user.online ? 'online' : 'offline'),
            online: Boolean(user.online),
            connected: Boolean(user.connected),
            last_seen_at: user.last_seen_at || null,
            grace_seconds: user.grace_seconds || 300,
            push_ready: Boolean(user.push_ready),
          }
        })
        setPresenceByCode(prev => ({ ...prev, ...next }))
        setPresenceNow(Date.now())
      }).catch(() => {})
    }
    refreshPresence()
    const timer = window.setInterval(refreshPresence, 20000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    const isMobile = /Mobi|Android/i.test(navigator.userAgent)
    if (isMobile && wsStatus === 'open') {
      const audio = new Audio('https://www.soundjay.com/buttons/sounds/button-3.mp3')
      audio.play().catch(() => {})
    }
  }, [wsStatus])

  const displayNameOf = useCallback((code) => nameMap[code] || code || 'Nhân viên', [nameMap])

  const roomDisplayName = useCallback((room) => {
    if (!room) return ''
    if (room.type === 'group') return room.name || 'Nhóm chat'
    if (room.type === 'department') return room.name || 'Phòng ban'
    const others = (room.member_codes || []).filter(c => c !== userCode)
    return others.map(displayNameOf).join(', ') || 'Chat 1-1'
  }, [userCode, displayNameOf])

  const presenceOf = useCallback((code, room) => {
    return presenceByCode[code] || room?.member_presence?.[code] || null
  }, [presenceByCode])

  const roomPresence = useCallback((room) => {
    if (!room || room.type !== 'direct') return null
    const other = (room.member_codes || []).find(c => c !== userCode)
    return other ? presenceOf(other, room) : null
  }, [userCode, presenceOf])

  const roomPresenceStatus = useCallback((room) => {
    return presenceStatusOf(roomPresence(room), presenceNow)
  }, [roomPresence, presenceNow])

  const roomOnline = useCallback((room) => {
    if (!room) return false
    if (room.type === 'direct') return roomPresenceStatus(room) !== 'offline'
    return (room.member_codes || [])
      .filter(c => c !== userCode)
      .some(c => presenceStatusOf(presenceOf(c, room), presenceNow) !== 'offline')
  }, [userCode, presenceOf, presenceNow, roomPresenceStatus])

  const roomSubtitle = useCallback((room) => {
    if (!room) return ''
    if (room.type === 'department' || room.type === 'group') {
      const statuses = (room.member_codes || [])
        .filter(c => c !== userCode)
        .map(c => presenceStatusOf(presenceOf(c, room), presenceNow))
      const onlineCount = statuses.filter(status => status === 'online').length
      const recentCount = statuses.filter(status => status === 'recent').length
      const presenceText = !onlineCount && recentCount
        ? ` · ${recentCount} vừa mới hoạt động`
        : ''
      return `${room.member_count || 0} thành viên${presenceText}`
    }
    if (roomPresenceStatus(room) === 'online') return ''
    return presenceLabel(roomPresence(room), presenceNow)
  }, [userCode, presenceOf, presenceNow, roomPresence, roomPresenceStatus])

  const refreshRooms = useCallback(async () => {
    try {
      const res = await getChatRooms()
      setRooms(res.data?.data || [])
    } catch (_) { }
  }, [])

  const selectRoom = useCallback(async (roomId) => {
    const loadSeq = ++roomLoadSeqRef.current
    activeRoomIdRef.current = roomId
    isAtBottomRef.current = true
    setActiveRoomId(roomId)
    setNewMessageRooms(prev => {
      const newSet = new Set(prev)
      newSet.delete(roomId)
      return newSet
    })
    setRooms(prev => prev.map(room => (
      room.id === roomId ? { ...room, unread_count: 0 } : room
    )))
    setMessages([])
    setHasMore(false)
    closeMsgSearch()
    setLoadedRoomId(null)
    setMessageLoadError('')
    setLoadingMsgs(true)
    setPinnedMessages([])
    setShowPinsList(false)
    try {
      const [msgRes, pinRes] = await Promise.allSettled([
        getChatMessages(roomId, PAGE_SIZE, 0),
        getChatPinnedMessages(roomId),
      ])
      if (activeRoomIdRef.current !== roomId || roomLoadSeqRef.current !== loadSeq) return
      if (pinRes.status === 'fulfilled') setPinnedMessages(pinRes.value.data?.data || [])
      if (msgRes.status !== 'fulfilled') throw msgRes.reason
      const rows = msgRes.value.data?.data || []
      setMessages(prev => mergeFetchedMessages(rows, prev, roomId))
      setHasMore(Boolean(msgRes.value.data?.has_more))
      setLoadedRoomId(roomId)
      markChatRoomRead(roomId).catch(() => {})
    } catch (_) {
      if (activeRoomIdRef.current === roomId && roomLoadSeqRef.current === loadSeq) {
        setMessageLoadError('Không tải được tin nhắn. Kiểm tra kết nối rồi thử lại.')
      }
    } finally {
      if (activeRoomIdRef.current === roomId && roomLoadSeqRef.current === loadSeq) setLoadingMsgs(false)
    }
  }, [])

  // Desktop hai cột tự mở hội thoại hoạt động mới nhất. Mobile hiện danh
  // sách trước như Zalo, không tự nhảy vào phòng khi vừa bấm tab Chat.
  const autoSelectRoom = useCallback(async (roomList) => {
    if (!roomList?.length || activeRoomIdRef.current) return
    if (!window.matchMedia('(min-width: 769px)').matches) return
    const targetRoom = sortChatRooms(roomList, roomDisplayName)[0]
    if (targetRoom) await selectRoom(targetRoom.id)
  }, [selectRoom, roomDisplayName])

  const closeRoom = useCallback(() => {
    roomLoadSeqRef.current += 1
    activeRoomIdRef.current = null
    setActiveRoomId(null)
    setMessages([])
    closeMsgSearch()
    setPinnedMessages([])
    setLoadedRoomId(null)
    setMessageLoadError('')
    setLoadingMsgs(false)
  }, [closeMsgSearch])

  // Nút Back của điện thoại: đang trong phòng chat (mobile) thì về danh
  // sách phòng trước, chưa về Dashboard (services/backButton.js).
  useEffect(() => {
    const onHardwareBack = (event) => {
      if (!activeRoomIdRef.current) return
      if (window.matchMedia('(min-width: 769px)').matches) return
      event.preventDefault()
      if (showMsgSearch) closeMsgSearch()
      else closeRoom()
    }
    window.addEventListener('gf:hardware-back', onHardwareBack)
    return () => window.removeEventListener('gf:hardware-back', onHardwareBack)
  }, [closeRoom, closeMsgSearch, showMsgSearch])

  useEffect(() => {
    let cancelled = false
    Promise.allSettled([
      getEmployees(), getChatContacts(), getChatRooms(), getDepartments(), getChatOnline(),
    ]).then(([empRes, contactRes, roomRes, deptRes, onlineRes]) => {
      if (cancelled) return
      const emps = empRes.status === 'fulfilled' ? (empRes.value.data?.data || []) : []
      const map = {}
      emps.forEach(e => { if (e.employee_code) map[e.employee_code] = e.full_name || e.employee_code })
      setNameMap(map)
      const contacts = contactRes.status === 'fulfilled' ? (contactRes.value.data?.data || []) : []
      setEmployees(contacts)
      const roomList = roomRes.status === 'fulfilled' ? (roomRes.value.data?.data || []) : []
      setRooms(roomList)
      const deptList = deptRes.status === 'fulfilled' ? (deptRes.value.data?.data || []) : []
      setDepartments(deptList)
      const onlineList = onlineRes.status === 'fulfilled' ? (onlineRes.value.data?.data || []) : []
      const initialPresence = {}
      roomList.forEach(room => Object.assign(initialPresence, room.member_presence || {}))
      contacts.forEach(contact => {
        if (contact.employee_code && contact.presence_status) {
          initialPresence[contact.employee_code] = {
            employee_code: contact.employee_code,
            status: contact.presence_status,
            online: Boolean(contact.online),
            connected: contact.presence_status === 'online', push_ready: Boolean(contact.push_ready),
            last_seen_at: contact.last_seen_at || null,
            grace_seconds: 300,
          }
        }
      })
      onlineList.forEach(user => {
        if (!user.employee_code) return
        initialPresence[user.employee_code] = {
          employee_code: user.employee_code,
          status: user.presence_status || (user.online ? 'online' : 'offline'),
          online: Boolean(user.online),
          connected: Boolean(user.connected),
          last_seen_at: user.last_seen_at || null,
          grace_seconds: user.grace_seconds || 300,
          push_ready: Boolean(user.push_ready),
        }
      })
      setPresenceByCode(initialPresence)
      setPresenceNow(Date.now())
      setDeptSelect(prev => prev || userDept || deptList[0]?.name || '')
      setLoadingRooms(false)
      
      // Auto-select first room after rooms loaded (fix: F5 mới thấy tin nhắn)
      if (!cancelled && roomList.length && !activeRoomIdRef.current) {
        setTimeout(() => autoSelectRoom(roomList), 100)
      }
    })
    return () => { cancelled = true }
  }, [userDept, autoSelectRoom])

  const handleWsMessage = useCallback((raw) => {
    let msg
    try { msg = JSON.parse(raw) } catch (_) { return }
    if (!msg) return
    if (msg.event === 'ping') {
      try {
        if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
          wsRef.current.send(JSON.stringify({ event: 'pong', ts: msg.ts || Date.now() }))
        }
      } catch (_) {}
      return
    }
    if (msg.event === 'pong') return
    if (msg.event === 'message_error') {
      setAttachError(msg.detail || 'Không thể lưu tin nhắn. Vui lòng thử lại.')
      setMessages(prev => prev.map(m => m.id === msg.client_temp_id ? { ...m, failed: true } : m))
      return
    }
    if (msg.event === 'pin_updated') {
      if (msg.room_id === activeRoomIdRef.current) setPinnedMessages(msg.pinned || [])
      return
    }
    if (msg.event === 'typing') {
      if (msg.room_id === activeRoomIdRef.current && msg.employee_code !== userCode) {
        setTypingUsers(prev => ({ ...prev, [msg.employee_code]: { name: msg.full_name, until: Date.now() + 3500 } }))
      }
      return
    }
    if (msg.event === 'call_offer') {
      if (msg.from_code === userCode) return
      // ICE-restart của chính cuộc gọi đang diễn ra: nhận SDP mới, trả
      // answer, giữ nguyên stream/mic/camera — không đổ chuông lại.
      const curCall = callStateRef.current
      if (msg.restart && curCall?.callId === msg.call_id && pcRef.current && msg.sdp) {
        ;(async () => {
          try {
            await pcRef.current.setRemoteDescription(new RTCSessionDescription(msg.sdp))
            const answer = await pcRef.current.createAnswer()
            await pcRef.current.setLocalDescription(answer)
            sendCallSignal({
              event: 'call_answer',
              room_id: curCall.roomId,
              call_id: curCall.callId,
              call_type: curCall.callType,
              target_code: curCall.targetCode,
              sdp: { type: answer.type, sdp: answer.sdp },
              restart: true,
            })
          } catch { /* người gọi sẽ thử lượt restart kế tiếp */ }
        })()
        return
      }
      // Offer giao lại khi mở app sau push / WS reconnect: cùng call_id thì
      // bỏ qua, không báo bận chính cuộc gọi đang đổ chuông.
      if (callStateRef.current?.callId === msg.call_id) return
      if (callStateRef.current) {
        sendCallSignal({ event: 'call_busy', room_id: msg.room_id, call_id: msg.call_id, target_code: msg.from_code })
        return
      }
      pendingIceRef.current = []
      // Bấm Nghe ở màn native: vào thẳng Đang kết nối, không chớp modal
      // Nghe/Từ chối web lần hai (hai màn cùng call_id, 22/12 13:44).
      let autoAnswer = false
      try {
        const params = new URLSearchParams(window.location.search)
        autoAnswer = params.get('auto_answer') === '1'
          && (!params.get('call_id') || params.get('call_id') === msg.call_id)
      } catch { /* noop */ }
      setCallStateSync({
        callId: msg.call_id,
        roomId: msg.room_id,
        callType: msg.call_type === 'video' ? 'video' : 'audio',
        targetCode: msg.from_code,
        peerName: msg.from_name || msg.from_code,
        status: autoAnswer ? 'connecting' : 'incoming',
        autoAnswer,
        nativeClaimed: !autoAnswer && nativeClaimedCallsRef.current.has(msg.call_id),
        isCaller: false,
        remoteSdp: msg.sdp,
      })
      return
    }
    if (msg.event === 'call_answer') {
      const cur = callStateRef.current
      if (cur && cur.callId === msg.call_id && pcRef.current && msg.sdp) {
        clearTimeout(callTimeoutRef.current)
        pcRef.current.setRemoteDescription(new RTCSessionDescription(msg.sdp))
          .then(async () => {
            for (const cand of pendingIceRef.current) {
              try { await pcRef.current?.addIceCandidate(new RTCIceCandidate(cand)) } catch { /* noop */ }
            }
            pendingIceRef.current = []
            setCallStateSync(prev => prev ? {
              ...prev,
              status: prev.status === 'connected' ? 'connected' : 'connecting',
            } : prev)
          })
          .catch(() => cleanupCall())
      }
      return
    }
    if (msg.event === 'call_ice') {
      const cur = callStateRef.current
      if (cur && cur.callId === msg.call_id && msg.candidate) {
        if (pcRef.current?.remoteDescription) {
          pcRef.current.addIceCandidate(new RTCIceCandidate(msg.candidate)).catch(() => {})
        } else {
          pendingIceRef.current.push(msg.candidate)
        }
      }
      return
    }
    if (msg.event === 'call_ringing') {
      // Máy nhận đang tắt app: server đã gửi push đánh thức và giữ cuộc gọi
      // chờ — vẫn Đang đổ chuông, chưa kết luận không liên lạc được.
      const cur = callStateRef.current
      if (cur && cur.callId === msg.call_id && cur.status === 'calling') {
        setCallStateSync(prev => prev ? { ...prev, ringingNote: msg.reason || 'Đang đổ chuông…' } : prev)
      }
      return
    }
    if (msg.event === 'call_native_claimed' || msg.event === 'call_native_released') {
      const claimed = msg.event === 'call_native_claimed'
      if (msg.call_id) {
        if (claimed) nativeClaimedCallsRef.current.add(msg.call_id)
        else nativeClaimedCallsRef.current.delete(msg.call_id)
      }
      const cur = callStateRef.current
      if (cur && cur.callId === msg.call_id && cur.status === 'incoming') {
        setCallStateSync(prev => prev ? { ...prev, nativeClaimed: claimed } : prev)
      }
      return
    }
    if (msg.event === 'call_reject' || msg.event === 'call_busy' || msg.event === 'call_unavailable' || msg.event === 'call_end') {
      const cur = callStateRef.current
      if (cur && (!msg.call_id || cur.callId === msg.call_id)) {
        if (msg.event === 'call_reject') showToast(`${cur.peerName} đã từ chối cuộc gọi`, 'info')
        else if (msg.event === 'call_busy') showToast(`${cur.peerName} đang bận cuộc gọi khác`, 'info')
        else if (msg.event === 'call_unavailable') {
          showToast(msg.reason || 'Không liên lạc được', 'info', 6000)
          if (cur.isCaller) {
            logCallHistory(cur.roomId, `${cur.callType === 'video' ? 'Cuộc gọi video' : 'Cuộc gọi thoại'} nhỡ (không liên lạc được)`)
          }
        }
        else if (msg.event === 'call_end' && !msg.silent) showToast(cur.status === 'incoming' ? 'Cuộc gọi nhỡ' : 'Cuộc gọi đã kết thúc', 'info')
        cleanupCall()
      }
      return
    }
    if (msg.event === 'message_updated') {
      if (msg.room_id === activeRoomIdRef.current) {
        setMessages(prev => prev.map(m => m.id === msg.message.id ? { ...m, ...msg.message } : m))
      }
      return
    }
    if (msg.event === 'read_updated') {
      // Đọc tin = đang hoạt động thật: chấm xanh ngay, không chờ poll presence.
      if (msg.reader && msg.reader !== userCode) {
        setPresenceByCode(prev => ({
          ...prev,
          [msg.reader]: { employee_code: msg.reader, status: 'online', online: true, connected: true, last_seen_at: new Date().toISOString() },
        }))
        setPresenceNow(Date.now())
      }
      if (msg.room_id === activeRoomIdRef.current) {
        setMessages(prev => prev.map(m => msg.message_ids?.includes(m.id)
          ? { ...m, read_by: Array.from(new Set([...(m.read_by || []), msg.reader])) } : m))
      }
      return
    }
    if (msg.event === 'presence') {
      if (msg.presence && typeof msg.presence === 'object') {
        setPresenceByCode(prev => {
          const next = { ...prev }
          Object.entries(msg.presence).forEach(([code, item]) => {
            next[code] = { ...item, push_ready: item.push_ready ?? prev[code]?.push_ready }
          })
          return next
        })
      } else if (Array.isArray(msg.online)) {
        const next = {}
        msg.online.forEach(code => {
          next[code] = { employee_code: code, status: 'online', online: true, connected: true }
        })
        setPresenceByCode(next)
      }
      setPresenceNow(Date.now())
      return
    }
    if (!msg.id) return
    if (seenWsMessageIdsRef.current.has(msg.id)) return
    seenWsMessageIdsRef.current.add(msg.id)
    if (seenWsMessageIdsRef.current.size > 1000) {
      seenWsMessageIdsRef.current = new Set([...seenWsMessageIdsRef.current].slice(-500))
    }
    if (msg.sender_id && msg.sender_id !== userCode) {
      playMessageSound()
      // Vừa nhắn tin = đang online thật (kể cả WS của họ vừa rớt/xuống nền
      // nhưng API vẫn hoạt động): chấm xanh ngay thay vì cam "vừa mới".
      setPresenceByCode(prev => ({
        ...prev,
        [msg.sender_id]: { employee_code: msg.sender_id, status: 'online', online: true, connected: true, last_seen_at: msg.created_at || new Date().toISOString() },
      }))
      setPresenceNow(Date.now())
    }
    setRooms(prev => prev.map(room => {
      if (room.id !== msg.room_id) return room
      const isActive = msg.room_id === activeRoomIdRef.current
      const currentUnread = roomUnreadCount(room, userCode, new Set())
      return {
        ...room,
        last_message: msg,
        unread_count: isActive || msg.sender_id === userCode
          ? 0
          : currentUnread + 1,
      }
    }))
    if (msg.room_id === activeRoomIdRef.current && msg.sender_id !== userCode) {
      markChatRoomRead(msg.room_id).catch(() => {})
    }
    if (msg.room_id === activeRoomIdRef.current) {
      setMessages(prev => {
        // Replace optimistic temp msg with real server msg
        const clientTempId = msg.client_temp_id
        if (clientTempId) {
          const idx = prev.findIndex(m => m.id === clientTempId)
          if (idx !== -1) {
            const next = [...prev]
            next[idx] = msg
            return next
          }
        }
        // Fallback: match by content + sender for self-sent messages
        if (msg.sender_id === userCode) {
          const idx = prev.findLastIndex(m =>
            m.id?.startsWith?.('temp-') &&
            m.content === msg.content &&
            m.sender_id === msg.sender_id
          )
          if (idx !== -1) {
            const next = [...prev]
            next[idx] = msg
            return next
          }
        }
        if (prev.some(m => m.id === msg.id)) return prev
        return [...prev, msg]
      })
    }
    if (msg.room_id !== activeRoomIdRef.current) {
      setNewMessageRooms(prev => {
        const newSet = new Set(prev)
        newSet.add(msg.room_id)
        return newSet
      })
    }
  }, [userCode])

  const connectWs = useCallback(() => {
    if (!shouldReconnectRef.current || navigator.onLine === false) return
    if (wsRef.current && [WebSocket.OPEN, WebSocket.CONNECTING].includes(wsRef.current.readyState)) return
    clearTimeout(reconnectTimerRef.current)
    setWsStatus('connecting')
    let url, ws
    try {
      const conn = chatWebSocketConnection()
      url = conn.url
      ws = new WebSocket(url, conn.protocols)
    } catch (err) {
      setWsStatus('closed')
      return
    }

    wsRef.current = ws
    ws.onopen = () => {
      if (wsRef.current !== ws || !shouldReconnectRef.current) return
      setWsStatus('open')
      retryCountRef.current = 0
      flushCallSignals()
      // Client-side heartbeat: ping server every 20s
      clearInterval(heartbeatRef.current)
      heartbeatRef.current = setInterval(() => {
        try {
          if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
            wsRef.current.send(JSON.stringify({ event: 'ping', ts: Date.now() }))
          }
        } catch (_) {}
      }, 20000)
      // Mở khóa/foreground: đồng bộ presence + thứ tự/unread ngay sau reconnect.
      refreshRooms()
      getChatOnline().then(res => {
        const next = {}
        ;(res.data?.data || []).forEach(user => {
          if (!user.employee_code) return
          next[user.employee_code] = {
            employee_code: user.employee_code,
            status: user.presence_status || (user.online ? 'online' : 'offline'),
            online: Boolean(user.online),
            connected: Boolean(user.connected),
            last_seen_at: user.last_seen_at || null,
            grace_seconds: user.grace_seconds || 300,
            push_ready: Boolean(user.push_ready),
          }
        })
        setPresenceByCode(prev => ({ ...prev, ...next }))
        setPresenceNow(Date.now())
      }).catch(() => {})
      // Fetch missed messages after reconnect
      const activeId = activeRoomIdRef.current
      if (activeId && lastMsgTimestampRef.current) {
        getChatMessages(activeId, PAGE_SIZE, 0).then(res => {
          if (activeRoomIdRef.current !== activeId) return
          setHasMore(Boolean(res.data?.has_more))
          const rows = res.data?.data || []
          if (rows.length) {
            setMessages(prev => {
              if (activeRoomIdRef.current !== activeId) return prev
              return [...rows, ...prev.filter(m => m.id?.startsWith('temp-'))]
            })
          }
        }).catch(() => {})
      }
    }
    ws.onmessage = (e) => { if (wsRef.current === ws) handleWsMessage(e.data) }
    ws.onclose = (ev) => {
      if (wsRef.current !== ws) return
      setMessages(prev => prev.map(m => m.is_sent === false ? { ...m, uncertain: true } : m))
      setWsStatus('closed')
      if (ev.code === 1008) shouldReconnectRef.current = false
      clearInterval(heartbeatRef.current)
      if (shouldReconnectRef.current && ev.code !== 1008) {
        retryCountRef.current += 1
        // Đang gọi thì reconnect nhanh (0,5s -> tối đa 5s) để signaling
        // restart/end không trễ; ngoài cuộc gọi giữ backoff tiết kiệm pin.
        const inCall = Boolean(callStateRef.current)
        const baseDelay = inCall
          ? Math.min(500 * Math.pow(2, retryCountRef.current - 1), 5000)
          : Math.min(3000 * Math.pow(2, retryCountRef.current - 1), 30000)
        const delay = baseDelay * (0.75 + Math.random() * 0.5)
        reconnectTimerRef.current = setTimeout(connectWs, delay)
      }
    }
    ws.onerror = (ev) => { try { ws.close() } catch (_) {} }
  }, [handleWsMessage, refreshRooms, flushCallSignals])

  useEffect(() => {
    shouldReconnectRef.current = true
    connectWs()
    const resume = () => {
      if (document.visibilityState === 'hidden' || navigator.onLine === false || !shouldReconnectRef.current) return
      // Đang gọi và socket còn OPEN: không chủ động đóng/mở lại (tránh mất
      // signaling restart/end); media WebRTC vẫn chạy độc lập với WS.
      if (callStateRef.current && wsRef.current?.readyState === WebSocket.OPEN) return
      // Android may retain an OPEN socket after suspending the WebView.
      // Retire it first; late callbacks must not mutate the replacement socket.
      const previous = wsRef.current
      wsRef.current = null
      clearInterval(heartbeatRef.current)
      if (previous) {
        setMessages(prev => prev.map(m => m.is_sent === false ? { ...m, uncertain: true } : m))
        try { previous.close() } catch (_) {}
      }
      connectWs()
    }
    window.addEventListener('online', resume)
    document.addEventListener('visibilitychange', resume)
    return () => {
      window.removeEventListener('online', resume)
      document.removeEventListener('visibilitychange', resume)
      shouldReconnectRef.current = false
      clearTimeout(reconnectTimerRef.current)
      clearInterval(heartbeatRef.current)
      clearInterval(pollTimerRef.current)
      const previous = wsRef.current
      wsRef.current = null
      if (previous) { try { previous.close() } catch (_) {} }
    }
  }, [connectWs])

  // Track last message timestamp for missed-message recovery
  useEffect(() => {
    if (messages.length) {
      const last = messages[messages.length - 1]
      if (last?.created_at && !last.id?.startsWith('temp-')) lastMsgTimestampRef.current = last.created_at
    }
  }, [messages])

  // Polling fallback: fetch new messages every 5s when WS is disconnected
  useEffect(() => {
    if (wsStatus !== 'closed' || !activeRoomId) {
      clearInterval(pollTimerRef.current)
      return
    }
    pollTimerRef.current = setInterval(() => {
      if (!activeRoomIdRef.current || !shouldReconnectRef.current || navigator.onLine === false || document.visibilityState === 'hidden') return
      const requestedRoom = activeRoomIdRef.current
      getChatMessages(requestedRoom, PAGE_SIZE, 0).then(res => {
        if (activeRoomIdRef.current !== requestedRoom) return
        setHasMore(Boolean(res.data?.has_more))
        const rows = res.data?.data || []
        if (rows.length) {
          setMessages(prev => {
            return [...rows, ...prev.filter(m => m.id?.startsWith('temp-'))]
          })
          // Also update rooms sidebar
          if (rows.length) {
            const lastMsg = rows[rows.length - 1]
            setRooms(prev => prev.map(room => (
              room.id === lastMsg.room_id
                ? { ...room, last_message: lastMsg, unread_count: 0 }
                : room
            )))
          }
        }
      }).catch(() => {})
    }, 5000)
    return () => clearInterval(pollTimerRef.current)
  }, [wsStatus, activeRoomId])

  const loadOlder = async () => {
    const oldest = messages.find(m => !m.id?.startsWith('temp-'))
    if (!activeRoomId || !oldest || loadingMsgs) return
    const roomId = activeRoomId
    const box = msgsBoxRef.current
    const oldHeight = box?.scrollHeight || 0
    const oldTop = box?.scrollTop || 0
    setLoadingMsgs(true)
    try {
      const res = await getChatMessages(roomId, PAGE_SIZE, 0, `${oldest.created_at}|${oldest.id}`)
      if (activeRoomIdRef.current !== roomId) return
      const older = res.data?.data || []
      setHasMore(Boolean(res.data?.has_more))
      isAtBottomRef.current = false
      setMessageRenderLimit(limit => limit + PAGE_SIZE)
      setMessages(prev => {
        const ids = new Set(prev.map(m => m.id))
        return [...older.filter(m => !ids.has(m.id)), ...prev]
      })
      requestAnimationFrame(() => { if (box) box.scrollTop = oldTop + box.scrollHeight - oldHeight })
    } catch (_) {
      setAttachError('Không tải được lịch sử. Vui lòng thử lại.')
    } finally {
      if (activeRoomIdRef.current === roomId) setLoadingMsgs(false)
    }
  }

  useEffect(() => {
    const box = msgsBoxRef.current
    if (!box) return
    // Auto-scroll chỉ khi đang ở gần cuối hoặc mới vào phòng
    if (isAtBottomRef.current) {
      setPendingNewCount(0)
      requestAnimationFrame(() => {
        box.scrollTop = box.scrollHeight
      })
    } else if (messages.length > prevMsgCountRef.current && prevMsgCountRef.current > 0) {
      setPendingNewCount(c => c + (messages.length - prevMsgCountRef.current))
    }
    prevMsgCountRef.current = messages.length
  }, [activeRoomId, messages.length])

  useEffect(() => {
    setShowScrollDown(false)
    setPendingNewCount(0)
    prevMsgCountRef.current = 0
    setMessageRenderLimit(300)
  }, [activeRoomId])

  // Phím tắt Esc đóng reply / tìm kiếm
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'Escape') return
      if (showMsgSearch) closeMsgSearch()
      else if (replyTo) setReplyTo(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [showMsgSearch, replyTo, closeMsgSearch])

  useEffect(() => {
    if (!showMsgSearch) return
    const frame = requestAnimationFrame(() => searchInputRef.current?.focus({ preventScroll: true }))
    return () => cancelAnimationFrame(frame)
  }, [showMsgSearch])

  // Track vị trí scroll để quyết định có auto-scroll không
  useEffect(() => {
    const box = msgsBoxRef.current
    if (!box) return
    let rafId = 0
    const handleScroll = () => {
      if (rafId) return
      rafId = requestAnimationFrame(() => {
        rafId = 0
        const dist = box.scrollHeight - box.scrollTop - box.clientHeight
        const atBottom = dist < 100
        isAtBottomRef.current = atBottom
        setShowScrollDown(dist > 160)
        if (atBottom) setPendingNewCount(0)
      })
    }
    box.addEventListener('scroll', handleScroll, { passive: true })
    return () => { cancelAnimationFrame(rafId); box.removeEventListener('scroll', handleScroll) }
  }, [activeRoomId])

  const scrollToLatest = useCallback(() => {
    const box = msgsBoxRef.current
    if (!box) return
    isAtBottomRef.current = true
    setShowScrollDown(false)
    setPendingNewCount(0)
    box.scrollTo({ top: box.scrollHeight, behavior: 'smooth' })
  }, [])

  const visibleMessages = useMemo(() => {
    if (!deletedIds.length) return messages
    const hidden = new Set(deletedIds)
    return messages.filter(m => !hidden.has(m.id))
  }, [messages, deletedIds])
  const renderedMessages = useMemo(
    () => visibleMessages.slice(-messageRenderLimit),
    [visibleMessages, messageRenderLimit],
  )
  const hiddenRenderedCount = Math.max(0, visibleMessages.length - renderedMessages.length)

  // ─── Tương tác tin nhắn ─────────────────────────────────────
  const handleSend = useCallback(async (content) => {
    if (!activeRoomId || wsStatus !== 'open') return

    const tempId = `temp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`

    const tempMsg = {
      id: tempId,
      room_id: activeRoomId,
      attachment_url: attachment?.url || null,
      attachment_name: attachment?.name || null,
      attachment_type: attachment?.type || null,
      attachment_size: attachment?.size ?? null,
      content,
      reply_to_id: replyTo?.id || null,
      reply_preview: replyTo ? { sender_name: replyTo.sender_name || '', content: replyTo.content || '', attachment_name: replyTo.attachment_name || null } : {},
      sender_id: userCode,
      created_at: new Date().toISOString(),
      is_sent: false,
    }

    isAtBottomRef.current = true
    setMessages(prev => [...prev, tempMsg])

    try {
      wsRef.current.send(JSON.stringify({
        room_id: activeRoomId,
        content,
        client_temp_id: tempId,
        attachment_url: attachment?.url || null,
        attachment_name: attachment?.name || null,
        attachment_type: attachment?.type || null,
        attachment_size: attachment?.size ?? null,
        reply_to_id: replyTo?.id || null,
      }))
    } catch (err) {
      setMessages(prev => prev.map(m => m.id === tempId ? { ...m, failed: true } : m))
    }

    setAttachment(null)
    setReplyTo(null)
    setAttachError('')
  }, [activeRoomId, wsStatus, attachment, userCode, replyTo])

  const uploadAndAttach = async (file) => {
    const ext = (file.name.split('.').pop() || '').toLowerCase()
    if (!ALLOWED_EXTS.includes(ext)) {
      setAttachError('Chỉ hỗ trợ ảnh (JPG/PNG/WebP), tin thoại, file Word (.doc/.docx), Excel (.xlsx) và PDF.')
      return false
    }
    if (file.size > MAX_SIZE && !isCompressibleChatImage(file)) {
      setAttachError('Dung lượng file vượt quá giới hạn 10MB.')
      return false
    }
    setUploading(true)
    setAttachError('')
    try {
      // Ảnh tự nén nền trước upload (cạnh dài 1920, WebP) — im lặng,
      // không hiện chữ nén; người dùng chỉ thấy đang tải/gửi.
      setUploadLabel('Đang tải ảnh...')
      const { file: ready } = await compressChatImage(file)
      if (ready.size > MAX_SIZE) {
        setAttachError('Dung lượng file vượt quá giới hạn 10MB.')
        return false
      }
      setUploadLabel('Đang tải file lên...')
      const res = await uploadChatFile(ready)
      const data = res.data?.data || {}
      setAttachment({ url: data.file_url, name: data.file_name, type: data.file_type, size: data.file_size })
      return true
    } catch (err) {
      setAttachError(err?.response?.data?.detail || 'Tải file lên thất bại. Vui lòng thử lại.')
      return false
    } finally {
      setUploading(false)
      setUploadLabel('')
    }
  }

  const handleFileChange = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (file) await uploadAndAttach(file)
  }

  const handleSendFiles = async (files) => {
    if (!activeRoomId || wsStatus !== 'open' || !files?.length) return false
    setUploading(true); setAttachError('')
    let sent = 0
    try {
      for (let idx = 0; idx < files.length; idx += 1) {
        const file = files[idx]
        const ext = (file.name.split('.').pop() || '').toLowerCase()
        if (!['jpg', 'jpeg', 'png', 'webp', 'webm', 'ogg', 'm4a', 'mp3'].includes(ext)) { setAttachError('Chỉ hỗ trợ ảnh JPG/PNG/WebP và tin thoại.'); continue }
        if (file.size > MAX_SIZE && !isCompressibleChatImage(file)) { setAttachError('Có file vượt quá giới hạn 10MB.'); continue }
        setUploadLabel(files.length > 1 ? `Đang tải ảnh ${idx + 1}/${files.length}...` : 'Đang tải ảnh...')
        const { file: ready } = await compressChatImage(file)
        if (ready.size > MAX_SIZE) { setAttachError('Có file vượt quá giới hạn 10MB.'); continue }
        setUploadLabel(files.length > 1 ? `Đang tải ảnh ${idx + 1}/${files.length}...` : 'Đang tải file lên...')
        const res = await uploadChatFile(ready)
        const data = res.data?.data || {}
        const tempId = `temp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
        const tempMsg = {
          id: tempId, room_id: activeRoomId, content: '',
          attachment_url: data.file_url, attachment_name: data.file_name,
          attachment_type: data.file_type, attachment_size: data.file_size,
          reply_to_id: null, reply_preview: {}, sender_id: userCode,
          created_at: new Date().toISOString(), is_sent: false,
        }
        isAtBottomRef.current = true
        setMessages(prev => [...prev, tempMsg])
        wsRef.current.send(JSON.stringify({
          room_id: activeRoomId, content: '', client_temp_id: tempId,
          attachment_url: data.file_url, attachment_name: data.file_name,
          attachment_type: data.file_type, attachment_size: data.file_size,
          reply_to_id: null,
        }))
        sent += 1
      }
      return sent > 0
    } catch (err) {
      setAttachError(err?.response?.data?.detail || 'Gửi file thất bại. Vui lòng thử lại.')
      return sent > 0
    } finally { setUploading(false); setUploadLabel('') }
  }

  const handlePaste = async (e) => {
    const items = e.clipboardData?.items
    if (!items) return
    for (const item of items) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        e.preventDefault()
        const file = item.getAsFile()
        if (!file) return
        const mimeExt = item.type === 'image/jpeg' ? 'jpg' : (item.type === 'image/webp' ? 'webp' : 'png')
        const clean = new File([file], `hinh-chup.${mimeExt}`, { type: file.type })
        await uploadAndAttach(clean)
        return
      }
    }
  }

  const handleReplyMessage = useCallback((msg) => {
    setReplyTo({ ...msg, sender_name: displayNameOf(msg.sender_id) })
  }, [displayNameOf])

  const handleTogglePin = useCallback(async (m) => {
    if (!m || pinBusy) return
    setPinBusy(m.id)
    try {
      if (m.is_pinned) await unpinChatMessage(m.id)
      else await pinChatMessage(m.id)
      setMessages(prev => prev.map(x => x.id === m.id ? { ...x, is_pinned: !m.is_pinned } : x))
      showToast(m.is_pinned ? 'Đã bỏ ghim tin nhắn' : 'Đã ghim tin nhắn', 'success')
    } catch (err) {
      const detail = err.response?.data?.detail
      showToast(typeof detail === 'string' ? detail : 'Không thể thao tác ghim tin nhắn.', 'error')
    } finally {
      setPinBusy(null)
    }
  }, [pinBusy, showToast])

  const handleRecall = useCallback(async (m) => {
    if (!window.confirm('Thu hồi tin nhắn này? Mọi người sẽ thấy tin đã bị thu hồi.')) return
    try {
      const res = await recallChatMessage(m.id)
      const data = res.data?.data
      if (data) setMessages(prev => prev.map(x => x.id === m.id ? { ...x, ...data } : x))
      showToast('Đã thu hồi tin nhắn', 'success')
    } catch (err) { showToast(err.response?.data?.detail || 'Không thu hồi được tin nhắn.', 'error') }
  }, [showToast])
  const handleReact = useCallback(async (m, emoji) => {
    try {
      const res = await reactChatMessage(m.id, emoji)
      const data = res.data?.data
      if (data) setMessages(prev => prev.map(x => x.id === m.id ? { ...x, ...data } : x))
    } catch (_) {}
  }, [])
  const handleSaveMyDocuments = useCallback(async (m) => {
    try {
      const r = await getStorageConfigs(userCode, userRole, 'mine')
      const configs = r.data?.data || []
      if (!configs.length) { showToast('Chưa có My Documents nào được cấp cho tài khoản của anh/chị.', 'error'); return }
      let file
      if (m.attachment_url) {
        const res = await fetch(chatFileUrl(m.attachment_url))
        if (!res.ok) throw new Error('download')
        const blob = await res.blob()
        file = new File([blob], attachmentFileName(m) || 'tep-chat', { type: blob.type })
      } else {
        file = new File([m.content || ''], `tin-nhan-${m.id}.txt`, { type: 'text/plain' })
      }
      let lastErr = null
      for (const cfg of configs) {
        try {
          const fd = new FormData(); fd.append('file', file)
          const res = await fetch(apiUrl(`/documents/upload?config_id=${cfg.id}&folder_path=${encodeURIComponent('/')}&user_code=${encodeURIComponent(userCode)}&user_role=${encodeURIComponent(userRole)}&scope=mine`), {
            method: 'POST', headers: { Authorization: 'Bearer ' + (sessionStorage.getItem('token') || '') }, body: fd,
          })
          if (res.ok) { showToast(`Đã lưu vào My Documents (${cfg.name || 'Tài liệu của tôi'})`, 'success'); return }
          lastErr = new Error(`HTTP ${res.status}`)
        } catch (e) { lastErr = e }
      }
      throw lastErr || new Error('upload')
    } catch (_) { showToast('Không lưu được vào My Documents. Kiểm tra quyền ghi của mây riêng.', 'error') }
  }, [userCode, userRole, showToast])
  const handleDeleteLocal = useCallback((m) => {
    if (!window.confirm('Xóa tin nhắn này khỏi màn hình của anh/chị?')) return
    const nextIds = [...new Set([...readDeletedIds(), m.id])]
    try { localStorage.setItem('gf_chat_deleted_ids', JSON.stringify(nextIds)) } catch { /* noop */ }
    setDeletedIds(nextIds)
    setMessages(prev => prev.filter(x => x.id !== m.id))
    showToast('Đã xóa tin nhắn khỏi màn hình', 'info')
  }, [showToast])
  const handleRetryFailed = useCallback((m) => {
    if (!m?.content || wsStatus !== 'open') return
    setMessages(prev => prev.filter(x => x.id !== m.id))
    void handleSend(m.content)
  }, [wsStatus, handleSend])
  const handleCreateQuick = useCallback((m) => {
    const text = (m.content || '').trim(); if (!text) return
    const list = readQuickMessages()
    if (!list.includes(text)) {
      try { localStorage.setItem('gf_chat_quick', JSON.stringify([...list, text].slice(-20))) } catch { /* noop */ }
    }
    showToast('Đã lưu vào Tin nhắn nhanh', 'success')
  }, [showToast])
  const handleForwardTo = async (roomId) => {
    try {
      await forwardChatMessages(forwardIds, roomId)
      setForwardIds(null); setSelectMode(false); setSelectedMsgIds([])
      showToast('Đã chuyển tiếp tin nhắn', 'success')
    } catch (err) { showToast(err.response?.data?.detail || 'Không chuyển tiếp được.', 'error') }
  }
  const handleTyping = useCallback(() => {
    const now = Date.now()
    if (now - typingSentRef.current < 2000 || wsRef.current?.readyState !== WebSocket.OPEN || !activeRoomIdRef.current) return
    typingSentRef.current = now
    try { wsRef.current.send(JSON.stringify({ event: 'typing', room_id: activeRoomIdRef.current })) } catch (_) {}
  }, [])
  const handleScreenshot = async () => {
    if (!navigator.mediaDevices?.getDisplayMedia) {
      setAttachError('Thiết bị chưa hỗ trợ chụp màn hình trực tiếp — dùng icon máy ảnh hoặc dán ảnh Ctrl+V.')
      return
    }
    let stream
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({ video: true })
      const video = document.createElement('video')
      video.srcObject = stream
      await video.play()
      await new Promise(r => setTimeout(r, 350))
      const canvas = document.createElement('canvas')
      canvas.width = video.videoWidth; canvas.height = video.videoHeight
      canvas.getContext('2d').drawImage(video, 0, 0)
      const blob = await new Promise(r => canvas.toBlob(r, 'image/png'))
      if (blob) await uploadAndAttach(new File([blob], `chup-man-hinh-${Date.now()}.png`, { type: 'image/png' }))
    } catch (_) { setAttachError('Đã hủy chụp màn hình.') }
    finally { stream?.getTracks().forEach(t => t.stop()) }
  }
  const scrollToSearchMessage = useCallback((messageId) => {
    const el = document.getElementById(`chat-msg-${messageId}`)
    if (!el) return false
    isAtBottomRef.current = false
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    el.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' })
    el.classList.remove('search-hit')
    void el.offsetWidth
    el.classList.add('search-hit')
    window.setTimeout(() => el.classList.remove('search-hit'), 1800)
    return true
  }, [])
  const jumpToSearchResult = async (result) => {
    if (!result || !activeRoomId) return
    const loadedIndex = visibleMessages.findIndex(m => m.id === result.id)
    if (loadedIndex >= 0 && loadedIndex < hiddenRenderedCount) {
      setMessageRenderLimit(visibleMessages.length - loadedIndex + 20)
      await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 60)))
    }
    if (scrollToSearchMessage(result.id)) return
    const roomId = activeRoomId
    let cursorMessages = messages
    let canLoad = hasMore
    for (let page = 0; page < 30 && canLoad; page += 1) {
      const oldest = cursorMessages.find(m => !String(m.id).startsWith('temp-'))
      if (!oldest) break
      try {
        const res = await getChatMessages(roomId, PAGE_SIZE, 0, `${oldest.created_at}|${oldest.id}`)
        if (activeRoomIdRef.current !== roomId) return
        const older = res.data?.data || []
        canLoad = Boolean(res.data?.has_more)
        setHasMore(canLoad)
        if (!older.length) break
        const knownIds = new Set(cursorMessages.map(m => m.id))
        const freshOlder = older.filter(m => !knownIds.has(m.id))
        cursorMessages = [...freshOlder, ...cursorMessages]
        setMessageRenderLimit(limit => Math.max(limit, cursorMessages.length))
        isAtBottomRef.current = false
        setMessages(prev => {
          const ids = new Set(prev.map(m => m.id))
          return [...freshOlder.filter(m => !ids.has(m.id)), ...prev]
        })
        if (older.some(m => m.id === result.id)) {
          await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 60)))
          scrollToSearchMessage(result.id)
          return
        }
      } catch (_) {
        break
      }
    }
    showToast('Chưa tải được tới tin nhắn này. Anh/chị thử lại.', 'info')
  }
  const runMsgSearch = async () => {
    const query = msgSearch.trim()
    if (!activeRoomId || !query) { setSearchResults(null); setSearchIndex(-1); return }
    if (searchResults?.length && lastSearchQueryRef.current === query && searchIndex >= 0) {
      const nextIndex = (searchIndex + 1) % searchResults.length
      setSearchIndex(nextIndex)
      await jumpToSearchResult(searchResults[nextIndex])
      return
    }
    setSearchLoading(true)
    try {
      const res = await searchChatMessages(activeRoomId, query)
      const rows = res.data?.data || []
      lastSearchQueryRef.current = query
      setSearchResults(rows)
      setSearchIndex(rows.length ? 0 : -1)
      if (rows[0]) await jumpToSearchResult(rows[0])
    } catch (_) {
      setSearchResults([])
      setSearchIndex(-1)
    } finally {
      setSearchLoading(false)
    }
  }
  const typingNames = Object.values(typingUsers).filter(t => t.until > Date.now()).map(t => t.name)

  // ─── Lọc dùng useMemo ─────────────────────────────────────────
  const historyViewState = chatHistoryViewState({
    activeRoomId,
    loadedRoomId,
    loading: loadingMsgs,
    error: messageLoadError,
    messageCount: messages.length,
  })
  const sortedRooms = useMemo(
    () => sortChatRooms(rooms, roomDisplayName),
    [rooms, roomDisplayName],
  )
  const visibleRooms = useMemo(() => filterChatRooms(
    sortedRooms,
    roomSearch,
    (room) => {
      const memberText = (room.member_codes || [])
        .map(code => `${code} ${displayNameOf(code)}`)
        .join(' ')
      const typeText = room.type === 'department'
        ? 'phòng ban'
        : room.type === 'group'
          ? 'nhóm'
          : 'nhắn riêng'
      return [
        roomDisplayName(room),
        room.name,
        room.department,
        typeText,
        memberText,
        roomLastMessagePreview(room, userCode),
      ].filter(Boolean).join(' ')
    },
  ), [sortedRooms, roomSearch, roomDisplayName, displayNameOf, userCode])

  const availableEmps = useMemo(() => {
    const qNorm = noAccent(empSearch.trim())
    return employees.filter(e =>
      e.employee_code !== userCode &&
      e.status !== 'resigned' &&
      (!qNorm ||
        noAccent(e.full_name).includes(qNorm) ||
        noAccent(e.employee_code).includes(qNorm) ||
        noAccent(e.department).includes(qNorm))
    )
  }, [employees, empSearch, userCode])

  const memberSet = useMemo(() => new Set(memberList.map(m => m.employee_code)), [memberList])
  const addableEmps = useMemo(() => {
    const mqNorm = noAccent(memberSearch.trim())
    return employees.filter(e =>
      !memberSet.has(e.employee_code) &&
      e.status !== 'resigned' &&
      (!mqNorm ||
        noAccent(e.full_name).includes(mqNorm) ||
        noAccent(e.employee_code).includes(mqNorm) ||
        noAccent(e.department).includes(mqNorm))
    )
  }, [employees, memberSet, memberSearch])

  // ─── Quản lý Modal & Handler ──────────────────────────────────
  const toggleSelect = (code) => setSelectedCodes(prev => prev.includes(code) ? prev.filter(c => c !== code) : [...prev, code])

  const handleCreateRoom = async () => {
    setCreateError('')
    if (roomType === 'direct' && selectedCodes.length !== 1) { setCreateError('Phòng chat 1-1 cần chọn đúng 1 người.'); return }
    if (roomType === 'group' && selectedCodes.length < 2) { setCreateError('Phòng nhóm cần chọn ít nhất 2 người.'); return }
    if (roomType === 'group' && !groupName.trim()) { setCreateError('Vui lòng nhập tên nhóm.'); return }
    if (roomType === 'department' && !deptSelect.trim()) { setCreateError('Vui lòng chọn phòng ban.'); return }

    setCreating(true)
    try {
      const res = await createChatRoom({
        type: roomType,
        name: roomType === 'group' ? groupName.trim() : null,
        department: roomType === 'department' ? deptSelect.trim() : null,
        member_codes: roomType === 'department' ? [] : selectedCodes,
      })
      const room = res.data?.data
      setShowCreate(false)
      setRoomType('direct')
      setGroupName('')
      setDeptSelect(prev => prev || userDept)
      setSelectedCodes([])
      setEmpSearch('')
      await refreshRooms()
      if (room && room.id) selectRoom(room.id)
    } catch (err) {
      const detail = err.response?.data?.detail
      setCreateError(typeof detail === 'string' ? detail : 'Không thể tạo phòng chat.')
    } finally {
      setCreating(false)
    }
  }

  const openManage = async (room) => {
    setManageError('')
    setManageTab('members')
    setRenameName(room.name || '')
    setMemberSearch('')
    setSelectedCodes([])
    setManageRoom(room)
    setMemberList([])
    try {
      const res = await getChatRoomMembers(room.id)
      const members = res.data?.data || []
      setMemberList(members)
      setPresenceByCode(prev => {
        const next = { ...prev }
        members.forEach(member => {
          if (!member.employee_code || !member.presence_status) return
          next[member.employee_code] = {
            employee_code: member.employee_code,
            status: member.presence_status,
            online: Boolean(member.online),
            connected: member.presence_status === 'online', push_ready: Boolean(member.push_ready),
            last_seen_at: member.last_seen_at || null,
            grace_seconds: 300,
          }
        })
        return next
      })
    } catch (_) {}
  }

  const handleAddMembers = async () => {
    if (!manageRoom || selectedCodes.length === 0) return
    setManaging(true)
    setManageError('')
    try {
      const res = await addChatRoomMembers(manageRoom.id, selectedCodes)
      setSelectedCodes([])
      setMemberSearch('')
      await Promise.all([
        getChatRoomMembers(manageRoom.id).then(r => setMemberList(r.data?.data || [])),
        refreshRooms(),
      ])
      if (res.data?.member_codes) {
        setRooms(prev => prev.map(r => r.id === manageRoom.id ? { ...r, member_codes: res.data.member_codes, member_count: res.data.member_codes.length } : r))
      }
    } catch (err) {
      const detail = err.response?.data?.detail
      setManageError(typeof detail === 'string' ? detail : 'Không thể thêm thành viên.')
    } finally {
      setManaging(false)
    }
  }

  const handleRemoveMember = async (m) => {
    if (!manageRoom || m.is_owner) return
    if (!window.confirm(`Xoá ${m.full_name || m.employee_code} khỏi nhóm?`)) return
    setManaging(true)
    try {
      const res = await removeChatRoomMember(manageRoom.id, m.employee_code)
      setMemberList(prev => prev.filter(x => x.employee_code !== m.employee_code))
      await refreshRooms()
      if (res.data?.member_codes) {
        setRooms(prev => prev.map(r => r.id === manageRoom.id ? { ...r, member_codes: res.data.member_codes, member_count: res.data.member_codes.length } : r))
      }
    } catch (err) {
      const detail = err.response?.data?.detail
      setManageError(typeof detail === 'string' ? detail : 'Không thể xoá thành viên.')
    } finally {
      setManaging(false)
    }
  }

  const handleRename = async () => {
    if (!manageRoom) return
    const name = renameName.trim()
    if (!name) { setManageError('Tên phòng không được để trống.'); return }
    setManaging(true)
    try {
      await renameChatRoom(manageRoom.id, name)
      setRooms(prev => prev.map(r => r.id === manageRoom.id ? { ...r, name, department: r.type === 'department' ? name : r.department } : r))
      setManageRoom(null)
    } catch (err) {
      const detail = err.response?.data?.detail
      setManageError(typeof detail === 'string' ? detail : 'Không thể đổi tên phòng.')
    } finally {
      setManaging(false)
    }
  }

  const handleDeleteRoom = async () => {
    if (!deleteTarget) return
    setDeleting(true)
    try {
      await deleteChatRoom(deleteTarget.id)
      setRooms(prev => prev.filter(r => r.id !== deleteTarget.id))
      if (activeRoomIdRef.current === deleteTarget.id) closeRoom()
      setDeleteTarget(null)
    } catch (err) {
      const detail = err.response?.data?.detail
      window.alert(typeof detail === 'string' ? detail : 'Không thể xoá phòng.')
    } finally {
      setDeleting(false)
    }
  }

  const handleRoomMenuAction = async () => {
    if (!roomActionConfirm) return
    const { room, action } = roomActionConfirm
    setRoomActionBusy(true)
    try {
      if (action === 'hide') await hideChatRoom(room.id)
      else await deleteChatConversation(room.id)
      setRooms(prev => prev.filter(r => r.id !== room.id))
      setNewMessageRooms(prev => { const next = new Set(prev); next.delete(room.id); return next })
      if (activeRoomIdRef.current === room.id) closeRoom()
      setRoomActionConfirm(null)
      setRoomMenu(null)
    } catch (err) {
      const detail = err.response?.data?.detail
      window.alert(typeof detail === 'string' ? detail : 'Không thực hiện được thao tác.')
    } finally {
      setRoomActionBusy(false)
    }
  }

  const selectedArchiveTypes = useMemo(
    () => Object.keys(archiveTypes).filter(type => archiveTypes[type]),
    [archiveTypes],
  )

  const selectedArchiveRange = useMemo(() => {
    if (archiveMode === 'day') return { start: archiveDay, end: archiveDay }
    if (archiveMode === 'month') {
      if (!archiveMonth) return { start: '', end: '' }
      const [year, month] = archiveMonth.split('-').map(Number)
      const lastDay = new Date(year, month, 0).getDate()
      return { start: `${archiveMonth}-01`, end: `${archiveMonth}-${String(lastDay).padStart(2, '0')}` }
    }
    return { start: archiveStart, end: archiveEnd }
  }, [archiveMode, archiveDay, archiveMonth, archiveStart, archiveEnd])

  const resetArchivePreview = useCallback(() => {
    setArchivePreview(null)
    setSelectedArchiveRoomIds([])
  }, [])

  const setArchiveType = useCallback((type, checked) => {
    setArchiveTypes(current => ({ ...current, [type]: checked }))
    resetArchivePreview()
  }, [resetArchivePreview])

  const toggleArchiveRoom = useCallback((roomId, checked) => {
    setSelectedArchiveRoomIds(current => checked
      ? (current.includes(roomId) ? current : [...current, roomId])
      : current.filter(id => id !== roomId))
  }, [])

  const selectedArchiveRooms = useMemo(
    () => (archivePreview?.rooms || []).filter(room => selectedArchiveRoomIds.includes(room.id)),
    [archivePreview, selectedArchiveRoomIds],
  )

  const selectedArchiveMessageCount = useMemo(
    () => selectedArchiveRooms.reduce((total, room) => total + room.message_count, 0),
    [selectedArchiveRooms],
  )

  const loadArchiveData = async () => {
    if (!selectedArchiveTypes.length) { setArchiveError('Chọn ít nhất một loại phòng.'); return }
    if (!selectedArchiveRange.start || !selectedArchiveRange.end) { setArchiveError('Chọn đầy đủ khoảng ngày backup.'); return }
    setArchiveBusy(true)
    setArchiveError('')
    try {
      const [previewRes, archivesRes] = await Promise.all([
        previewChatArchive(selectedArchiveRange.start, selectedArchiveRange.end, selectedArchiveTypes),
        getChatArchives(),
      ])
      const nextPreview = previewRes.data?.data || null
      setArchivePreview(nextPreview)
      setSelectedArchiveRoomIds((nextPreview?.rooms || []).map(room => room.id))
      setArchives(archivesRes.data?.data || [])
    } catch (err) {
      setArchiveError(archiveErrorMessage(err, 'Không thể tải dữ liệu quản lý backup.'))
    } finally {
      setArchiveBusy(false)
    }
  }

  const openArchiveManager = () => {
    setShowArchive(true)
    resetArchivePreview()
    setArchiveError('')
    setTimeout(loadArchiveData, 0)
  }

  const handleCreateArchive = async () => {
    if (!selectedArchiveMessageCount) { setArchiveError('Chọn ít nhất một phòng chat để backup.'); return }
    if (!window.confirm(`Nén và backup ${selectedArchiveMessageCount} tin nhắn của ${selectedArchiveRooms.length} phòng đã chọn từ ${archivePreview.start_date} đến ${archivePreview.end_date}, sau đó xóa đúng các tin này khỏi dữ liệu đang hoạt động? Phòng chat và thành viên vẫn được giữ nguyên.`)) return
    setArchiveBusy(true)
    setArchiveError('')
    try {
      const res = await createChatArchive(selectedArchiveRange.start, selectedArchiveRange.end, selectedArchiveTypes, selectedArchiveRoomIds)
      await refreshRooms()
      if (activeRoomIdRef.current) {
        const [messageRes, pinRes] = await Promise.allSettled([
          getChatMessages(activeRoomIdRef.current, PAGE_SIZE, 0),
          getChatPinnedMessages(activeRoomIdRef.current),
        ])
        if (messageRes.status === 'fulfilled') setMessages(messageRes.value.data?.data || [])
        if (pinRes.status === 'fulfilled') setPinnedMessages(pinRes.value.data?.data || [])
        markChatRoomRead(activeRoomIdRef.current).catch(() => {})
      }
      setArchivePreview(null)
      const archivesRes = await getChatArchives()
      setArchives(archivesRes.data?.data || [])
      window.alert(res.data?.message || 'Đã backup và dọn dữ liệu chat cũ.')
    } catch (err) {
      setArchiveError(archiveErrorMessage(err, 'Không thể tạo backup.'))
    } finally {
      setArchiveBusy(false)
    }
  }

  const handleRestoreArchive = async (filename) => {
    if (!window.confirm(`Khôi phục dữ liệu từ ${filename}?`)) return
    setArchiveBusy(true)
    setArchiveError('')
    try {
      await restoreChatArchive(filename)
      await refreshRooms()
      const archivesRes = await getChatArchives()
      setArchives(archivesRes.data?.data || [])
      window.alert('Đã khôi phục dữ liệu chat.')
    } catch (err) {
      setArchiveError(archiveErrorMessage(err, 'Không thể khôi phục backup.'))
    } finally {
      setArchiveBusy(false)
    }
  }

  const handleDownloadArchive = async (filename) => {
    try {
      const res = await downloadChatArchive(filename)
      const url = URL.createObjectURL(res.data)
      const link = document.createElement('a')
      link.href = url
      link.download = filename
      document.body.appendChild(link)
      link.click()
      link.remove()
      URL.revokeObjectURL(url)
    } catch (_) {
      setArchiveError('Không thể tải file backup.')
    }
  }

  const handleUploadArchive = async (event) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    if (!file.name.toLowerCase().endsWith('.zip')) {
      setArchiveError('Chỉ chấp nhận file backup ZIP.')
      return
    }
    if (file.size > 50 * 1024 * 1024) {
      setArchiveError('File backup vượt quá giới hạn 50 MB.')
      return
    }
    setArchiveBusy(true)
    setArchiveError('')
    try {
      await uploadChatArchive(file)
      const archivesRes = await getChatArchives()
      setArchives(archivesRes.data?.data || [])
      window.alert('Đã tải và kiểm tra file backup. Bạn có thể bấm Khôi phục.')
    } catch (err) {
      setArchiveError(archiveErrorMessage(err, 'Không thể tải file backup lên server.'))
    } finally {
      setArchiveBusy(false)
    }
  }

  const handleDeleteArchive = async (filename) => {
    if (!window.confirm(`Xóa ${filename} khỏi server? Hãy chắc chắn bạn đã tải file về PC và lưu an toàn.`)) return
    setArchiveBusy(true)
    setArchiveError('')
    try {
      await deleteChatArchive(filename)
      setArchives(items => items.filter(item => item.filename !== filename))
    } catch (err) {
      setArchiveError(archiveErrorMessage(err, 'Không thể xóa file backup khỏi server.'))
    } finally {
      setArchiveBusy(false)
    }
  }

  useEffect(() => {
    if (!preview) return
    const onKey = (e) => { if (e.key === 'Escape') setPreview(null) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [preview])

  const renderRoomItem = (room) => {
    const last = room.last_message
    const unread = room.id === activeRoomId
      ? 0
      : roomUnreadCount(room, userCode, newMessageRooms)
    const presence = roomPresence(room)
    const presenceStatus = roomPresenceStatus(room)
    return (
      <button
        key={room.id}
        type="button"
        className={`chat-room-item${room.id === activeRoomId ? ' active' : ''}${unread ? ' unread' : ''}`}
        aria-label={`${roomDisplayName(room)}${unread ? `, ${unread} tin chưa đọc` : ''}`}
        onClick={() => {
          if (roomLongPressedRef.current) { roomLongPressedRef.current = false; return }
          selectRoom(room.id)
        }}
        onContextMenu={(e) => { e.preventDefault(); setRoomMenu(room) }}
        onPointerDown={(e) => {
          if (e.pointerType === 'mouse') return
          roomLongPressedRef.current = false
          roomPressStartRef.current = { x: e.clientX, y: e.clientY }
          clearTimeout(roomPressTimerRef.current)
          roomPressTimerRef.current = setTimeout(() => {
            roomLongPressedRef.current = true
            setRoomMenu(room)
          }, 500)
        }}
        onPointerMove={(e) => {
          const start = roomPressStartRef.current
          if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) clearTimeout(roomPressTimerRef.current)
        }}
        onPointerUp={() => clearTimeout(roomPressTimerRef.current)}
        onPointerLeave={() => clearTimeout(roomPressTimerRef.current)}
        onPointerCancel={() => clearTimeout(roomPressTimerRef.current)}
      >
        <span className="chat-avatar-wrap">
          <span className={`chat-avatar ${room.type === 'group' ? 'group' : room.type === 'department' ? 'dept' : ''}`}>
            {room.type === 'group' ? <Users size={19} /> : room.type === 'department' ? <Building2 size={19} /> : <UserIcon size={19} />}
          </span>
          {room.type === 'direct' && (
            <PresenceDot
              status={presenceStatus}
              title={presenceLabel(presence, presenceNow)}
            />
          )}
        </span>
        <span className="chat-room-meta">
          <span className="chat-room-name">
            <span className="chat-room-name-text">{roomDisplayName(room)}</span>
            {room.type === 'department' && <span className="chat-room-tag">Phòng ban</span>}
            {room.type === 'group' && <span className="chat-room-tag">Nhóm</span>}
          </span>
          <span className="chat-room-last">{roomLastMessagePreview(room, userCode)}</span>
        </span>
        <span className="chat-room-side">
          {last && (
            <span className="chat-room-time">
              {formatRoomListTime(last.created_at, presenceNow)}
            </span>
          )}
          {unread > 0 && (
            <span className="chat-unread-badge" aria-hidden="true">
              {unread > 99 ? '99+' : unread}
            </span>
          )}
        </span>
      </button>
    )
  }

  return (
    <div className={`chat-page${activeRoomId ? ' room-open' : ''}`}>
      {/* ── Room list ── */}
      <aside className="chat-rooms-panel">
        <div className="chat-panel-header">
          <div className="chat-panel-title">
            <MessageSquare size={18} />
            <span>Chat nội bộ</span>
          </div>
          <div className="chat-panel-actions">
            <button type="button" className="chat-icon-btn" onClick={() => setShowSoundSettings(true)} title="Cài đặt âm thanh & nhạc chuông" aria-label="Cài đặt âm thanh & nhạc chuông"><Volume2 size={17} /></button>
            {isAdmin && <button type="button" className="chat-icon-btn" onClick={openArchiveManager} title="Quản lý backup chat" aria-label="Quản lý backup chat"><Archive size={17} /></button>}
            <button type="button" className="chat-icon-btn" onClick={() => setShowCreate(true)} title="Tạo phòng chat" aria-label="Tạo phòng chat"><Plus size={18} /></button>
          </div>
        </div>

        <div className="chat-room-search">
          <Search size={18} aria-hidden="true" />
          <input
            type="search"
            value={roomSearch}
            onChange={event => setRoomSearch(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Escape') setRoomSearch('')
            }}
            placeholder="Tìm người, nhóm, phòng ban"
            aria-label="Tìm cuộc trò chuyện"
            autoComplete="off"
          />
          {roomSearch && (
            <button
              type="button"
              onClick={() => setRoomSearch('')}
              title="Xóa tìm kiếm"
              aria-label="Xóa tìm kiếm"
            >
              <X size={17} />
            </button>
          )}
        </div>

        <div className="chat-rooms-list">
          {loadingRooms && <div className="chat-loading"><Loader2 size={18} className="chat-spin" /> Đang tải phòng...</div>}
          {!loadingRooms && rooms.length === 0 && (
            <div className="chat-empty">
              <MessageCircle size={32} />
              <p>Chưa có phòng chat nào.</p>
              <button className="chat-btn-primary" onClick={() => setShowCreate(true)}><Plus size={15} /> Tạo phòng chat</button>
            </div>
          )}
          {!loadingRooms && rooms.length > 0 && visibleRooms.length === 0 && (
            <div className="chat-empty chat-search-empty">
              <Search size={30} />
              <p>Không tìm thấy cuộc trò chuyện phù hợp.</p>
              <button type="button" className="chat-btn-secondary" onClick={() => setRoomSearch('')}>
                Xóa tìm kiếm
              </button>
            </div>
          )}
          {visibleRooms.map(renderRoomItem)}
        </div>
      </aside>

      {/* ── Chat window ── */}
      <section className="chat-window">
        {!activeRoom ? (
          <div className="chat-window-empty">
            <MessageSquare size={48} />
            <p>Chọn một phòng chat để bắt đầu trò chuyện</p>
            <button className="chat-btn-primary" onClick={() => setShowCreate(true)}><Plus size={15} /> Tạo phòng chat</button>
          </div>
        ) : (
          <>
            <header className={`chat-window-header${showMsgSearch ? ' search-open' : ''}`}>
              <button className="chat-back-btn" onClick={closeRoom} title="Quay lại danh sách phòng">
                <ArrowLeft size={18} />
              </button>
              <div className="chat-avatar-header-wrap">
                <div className="chat-avatar-header">
                  {activeRoom.type === 'group' ? <Users size={18} /> : activeRoom.type === 'department' ? <Building2 size={18} /> : <UserIcon size={18} />}
                </div>
                <PresenceDot status={activeRoom.type === 'direct' ? roomPresenceStatus(activeRoom) : (roomOnline(activeRoom) ? 'online' : 'offline')} title={roomSubtitle(activeRoom) || 'Đang trực tuyến'} />
              </div>
              <div className="chat-window-title">
                <div className="chat-room-name" title={roomDisplayName(activeRoom)}>
                  <span className="chat-room-name-text">{roomDisplayName(activeRoom)}</span>
                  {activeRoom.type === 'department' && <span className="chat-room-tag">Phòng ban</span>}
                  {activeRoom.type === 'group' && <span className="chat-room-tag">Nhóm</span>}
                </div>
                {roomSubtitle(activeRoom) && <div className="chat-room-sub">{roomSubtitle(activeRoom)}</div>}
              </div>
              {activeRoom.type === 'direct' && (
                <>
                  <button type="button" className="chat-manage-btn chat-call-trigger" onClick={() => startCall('audio')} disabled={wsStatus !== 'open'} title="Gọi thoại" aria-label="Gọi thoại">
                    <Phone size={17} />
                  </button>
                  <button type="button" className="chat-manage-btn chat-call-trigger" onClick={() => startCall('video')} disabled={wsStatus !== 'open'} title="Gọi video" aria-label="Gọi video">
                    <Video size={17} />
                  </button>
                </>
              )}
              {showMsgSearch ? (
                <form className="chat-header-search expanded" role="search" onSubmit={e => { e.preventDefault(); if (!e.nativeEvent.isComposing) runMsgSearch() }}>
                  <button type="submit" className="chat-search-submit" title="Tìm tin nhắn" aria-label="Tìm tin nhắn">
                    {searchLoading ? <Loader2 size={18} className="chat-spin" aria-hidden="true" /> : <Search size={18} aria-hidden="true" />}
                  </button>
                  <input ref={searchInputRef} type="search" enterKeyHint="search" autoComplete="off" value={msgSearch}
                    onChange={e => { setMsgSearch(e.target.value); setSearchResults(null); setSearchIndex(-1); lastSearchQueryRef.current = '' }}
                    onKeyDown={e => { if (e.key === 'Escape') closeMsgSearch() }}
                    placeholder="Tìm tin nhắn, Enter để tìm" aria-label="Tìm tin nhắn" />
                  <button type="button" className="chat-search-close" onClick={closeMsgSearch} title="Đóng tìm kiếm" aria-label="Đóng tìm kiếm"><X size={18} aria-hidden="true" /></button>
                </form>
              ) : (
                <button type="button" className="chat-manage-btn" onClick={() => setShowMsgSearch(true)} title="Tìm tin nhắn" aria-label="Tìm tin nhắn">
                  <Search size={17} />
                </button>
              )}
              {activeRoom.can_manage && (
                <button
                  className="chat-manage-btn chat-settings-trigger"
                  onClick={() => openManage(activeRoom)}
                  title={isAdmin ? 'Quản trị phòng' : isHead ? 'Quản lý phòng ban' : 'Quản lý nhóm'}
                >
                  <Settings size={17} />
                </button>
              )}
            </header>

            {pinnedMessages.length > 0 && (
              <div className="chat-pinned-bar">
                <Pin size={13} className="chat-pinned-bar-icon" />
                <div className="chat-pinned-scroll">
                  {pinnedMessages.slice(0, 3).map(p => (
                    <span key={p.id} className="chat-pin-item" title={`${displayNameOf(p.sender_id)}: ${p.content || 'Tệp đính kèm'}`}>
                      <span className="chat-pin-sender">{displayNameOf(p.sender_id)}</span>
                      <span className="chat-pin-content">{p.content || <><Paperclip size={11} aria-hidden="true" /> tệp đính kèm</>}</span>
                    </span>
                  ))}
                </div>
                {pinnedMessages.length > 3 && (
                  <button className="chat-pin-more" onClick={() => setShowPinsList(true)} title="Xem tất cả tin đã ghim">
                    +{pinnedMessages.length - 3} nữa
                  </button>
                )}
                {pinnedMessages.length <= 3 && (
                  <button className="chat-pin-open" onClick={() => setShowPinsList(true)} title="Xem tất cả tin đã ghim">
                    <ChevronUp size={14} />
                  </button>
                )}
              </div>
            )}

            {searchResults && (
              <div className="chat-search-results" aria-live="polite">
                {searchResults.length === 0
                  ? <span>Không tìm thấy tin nhắn.</span>
                  : <span className="chat-search-count">{searchResults.length} kết quả · Enter để tới kết quả tiếp theo</span>}
                {searchResults.map((r, index) => (
                  <button key={r.id} type="button" className={index === searchIndex ? 'active' : ''} onClick={() => { setSearchIndex(index); jumpToSearchResult(r) }}>
                    <strong>{r.sender_name}</strong> {r.content}
                  </button>
                ))}
              </div>
            )}
            <div className="chat-messages" ref={msgsBoxRef}>
              {hasMore && (
                <div className="chat-load-more">
                  <button className="chat-btn-secondary" onClick={loadOlder} disabled={loadingMsgs}>
                    <RefreshCw size={14} /> Tải tin nhắn cũ hơn
                  </button>
                </div>
              )}
              {historyViewState === 'loading' && (
                <div className="chat-loading"><Loader2 size={18} className="chat-spin" /> Đang tải tin nhắn...</div>
              )}
              {(historyViewState === 'error' || historyViewState === 'error-with-messages') && (
                <div className="chat-empty-mid" role="alert">
                  <div>{messageLoadError}</div>
                  <button type="button" className="chat-btn-secondary" onClick={() => selectRoom(activeRoomId)}>
                    <RefreshCw size={14} /> Thử lại
                  </button>
                </div>
              )}
              {historyViewState === 'empty' && (
                <div className="chat-empty-mid">Chưa có tin nhắn. Hãy gửi lời chào đầu tiên!</div>
              )}

              {hiddenRenderedCount > 0 && (
                <div className="chat-load-more">
                  <button className="chat-btn-secondary" onClick={() => setMessageRenderLimit(limit => limit + 300)}>
                    Hiện thêm {Math.min(300, hiddenRenderedCount)} tin cũ hơn
                  </button>
                </div>
              )}
              {renderedMessages.map((m, i) => {
                const mine = m.sender_id === userCode
                const showDay = i === 0 || !isSameDay(renderedMessages[i - 1].created_at, m.created_at)
                return (
                  <MessageItem
                    key={m.id}
                    m={m}
                    mine={mine}
                    showDay={showDay}
                    pinBusy={pinBusy === m.id}
                    handleTogglePin={handleTogglePin}
                    setPreview={setPreview}
                    senderName={displayNameOf(m.sender_id)}
                    onReply={handleReplyMessage}
                    onForward={setForwardIds}
                    onRecall={handleRecall}
                    onReact={handleReact}
                    onSaveMyDocuments={handleSaveMyDocuments}
                    onDeleteLocal={handleDeleteLocal}
                    onCreateQuick={handleCreateQuick}
                    onRetry={handleRetryFailed}
                    onCopied={showToast}
                  />
                )
              })}
            </div>

            {showScrollDown && (
              <button
                type="button"
                className="chat-scroll-bottom-btn"
                onClick={scrollToLatest}
                aria-label="Cuộn xuống tin nhắn mới nhất"
                title="Xuống cuối cuộc trò chuyện"
              >
                <ArrowDown size={18} aria-hidden="true" />
                {pendingNewCount > 0 && <span className="chat-scroll-badge">{pendingNewCount > 99 ? '99+' : pendingNewCount}</span>}
              </button>
            )}

            {toastMsg && <div className={`chat-toast ${toastMsg.tone || 'info'}`} role="status" aria-live="polite">{toastMsg.text}</div>}

            {typingNames.length > 0 && <div className="chat-typing">{typingNames.join(', ')} đang nhập…</div>}
            <ChatInput
              replyTo={replyTo}
              setReplyTo={setReplyTo}
              onTyping={handleTyping}
              onScreenshot={handleScreenshot}
              wsStatus={wsStatus}
              uploading={uploading}
              uploadLabel={uploadLabel}
              attachment={attachment}
              setAttachment={setAttachment}
              onFileChange={handleFileChange}
              onPickCloudFile={uploadAndAttach}
              onSendFiles={handleSendFiles}
              handlePaste={handlePaste}
              onSend={handleSend}
              attachError={attachError}
              employees={employees}
              userCode={userCode}
              userName={displayNameOf(userCode)}
              userDept={userDept}
            />
            {wsStatus !== 'open' && (
              <div className="chat-offline">Kết nối chat đang mất — hệ thống đang tự kết nối lại...</div>
            )}
          </>
        )}
      </section>

      <ChatSoundSettingsModal
        open={showSoundSettings}
        onClose={() => setShowSoundSettings(false)}
      />

      <ChatCallModal
        key={callState?.callId || 'no-call'}
        callState={callState?.status === 'incoming' && callState?.nativeClaimed ? null : callState}
        pcRef={pcRef}
        localStream={localStream}
        remoteStream={remoteStream}
        muted={callMuted}
        camOff={callCamOff}
        onAccept={acceptIncomingCall}
        onReject={rejectIncomingCall}
        onEnd={endActiveCall}
        onToggleMute={toggleCallMute}
        onToggleCam={toggleCallCam}
      />

      {forwardIds && (
        <>
          <div className="chat-modal-overlay" onClick={() => setForwardIds(null)} />
          <div className="chat-modal chat-forward-modal">
            <div className="chat-modal-header">
              <div><div className="chat-modal-title"><Forward size={16} /> Chuyển tiếp {forwardIds.length} tin nhắn</div>
              <div className="chat-modal-sub">Chọn phòng nhận</div></div>
              <button className="chat-icon-btn" onClick={() => setForwardIds(null)}><X size={18} /></button>
            </div>
            <div className="chat-modal-body chat-forward-list">
              {rooms.map(r => (
                <button key={r.id} type="button" onClick={() => handleForwardTo(r.id)}>{roomDisplayName(r)}</button>
              ))}
            </div>
          </div>
        </>
      )}
      {/* ── Modals (Dữ nguyên logic và cấu trúc UI) ── */}
      {showArchive && (
        <>
          <div className="chat-modal-overlay" onClick={() => !archiveBusy && setShowArchive(false)} />
          <div className="chat-modal chat-archive-modal">
            <div className="chat-modal-header">
              <div>
                <div className="chat-modal-title"><Archive size={16} /> Quản lý dữ liệu chat cũ</div>
                <div className="chat-modal-sub">Backup phòng ban, nhóm và chat 1-1; chỉ dọn tin của các phòng được chọn.</div>
              </div>
              <button className="chat-icon-btn" onClick={() => setShowArchive(false)} disabled={archiveBusy}><X size={18} /></button>
            </div>
            <div className="chat-modal-body">
              <div className="chat-archive-controls">
                <div className="chat-field">
                  <label>Chọn kỳ backup</label>
                  <select className="chat-field-select" value={archiveMode} onChange={e => { setArchiveMode(e.target.value); resetArchivePreview() }}>
                    <option value="day">Theo ngày</option>
                    <option value="month">Theo tháng</option>
                    <option value="custom">Khoảng tùy chọn</option>
                  </select>
                </div>
                {archiveMode === 'day' && <div className="chat-field"><label>Ngày</label><input className="chat-archive-date" type="date" lang="vi" max={MAX_ARCHIVE_DATE} value={archiveDay} onChange={e => { setArchiveDay(e.target.value); resetArchivePreview() }} /></div>}
                {archiveMode === 'month' && <div className="chat-field"><label>Tháng</label><input className="chat-archive-date" type="month" max={DEFAULT_ARCHIVE_RANGE.month} value={archiveMonth} onChange={e => { setArchiveMonth(e.target.value); resetArchivePreview() }} /></div>}
                {archiveMode === 'custom' && (
                  <div className="chat-archive-range">
                    <div className="chat-field"><label>Từ ngày</label><input className="chat-archive-date" type="date" lang="vi" max={MAX_ARCHIVE_DATE} value={archiveStart} onChange={e => { setArchiveStart(e.target.value); resetArchivePreview() }} /></div>
                    <div className="chat-field"><label>Đến ngày</label><input className="chat-archive-date" type="date" lang="vi" max={MAX_ARCHIVE_DATE} value={archiveEnd} onChange={e => { setArchiveEnd(e.target.value); resetArchivePreview() }} /></div>
                  </div>
                )}
                <div className="chat-field">
                  <label>Loại phòng</label>
                  <div className="chat-archive-checks">
                    <label><input type="checkbox" checked={archiveTypes.department} onChange={e => setArchiveType('department', e.target.checked)} /> Phòng ban</label>
                    <label><input type="checkbox" checked={archiveTypes.group} onChange={e => setArchiveType('group', e.target.checked)} /> Nhóm</label>
                    <label><input type="checkbox" checked={archiveTypes.direct} onChange={e => setArchiveType('direct', e.target.checked)} /> Chat 1-1</label>
                  </div>
                </div>
                <button className="chat-btn-secondary" onClick={loadArchiveData} disabled={archiveBusy}>
                  {archiveBusy ? <Loader2 size={15} className="chat-spin" /> : <RefreshCw size={15} />} Xem trước
                </button>
              </div>

              {archiveError && <div className="chat-error">{archiveError}</div>}
              {archivePreview && (
                <div className="chat-archive-preview">
                  <div className="chat-archive-summary">
                    <strong>{archivePreview.room_count}</strong> phòng · <strong>{archivePreview.message_count}</strong> tin nhắn đủ điều kiện
                  </div>
                  {archivePreview.rooms?.length > 0 && (
                    <div className="chat-archive-room-list">
                      <label className="chat-archive-select-all">
                        <input
                          type="checkbox"
                          checked={selectedArchiveRoomIds.length === archivePreview.rooms.length}
                          onChange={e => setSelectedArchiveRoomIds(e.target.checked ? archivePreview.rooms.map(room => room.id) : [])}
                        />
                        Chọn tất cả ({archivePreview.rooms.length} phòng)
                      </label>
                      {archivePreview.rooms.map(room => (
                        <label className="chat-archive-room-option" key={room.id}>
                          <input
                            type="checkbox"
                            checked={selectedArchiveRoomIds.includes(room.id)}
                            onChange={e => toggleArchiveRoom(room.id, e.target.checked)}
                          />
                          <span>{room.display_name || room.name || (room.type === 'direct' ? 'Chat 1-1' : room.type === 'department' ? 'Phòng ban' : 'Nhóm không tên')} <em className={`chat-archive-type ${room.type}`}>{room.type === 'department' ? 'Phòng ban' : room.type === 'group' ? 'Nhóm' : '1-1'}</em></span>
                          <small>{room.message_count} tin · {formatDay(room.first_message_at)} đến {formatDay(room.last_message_at)}</small>
                        </label>
                      ))}
                    </div>
                  )}
                  <button className="chat-btn-danger-solid" onClick={handleCreateArchive} disabled={archiveBusy || selectedArchiveRoomIds.length === 0}>
                    <Archive size={15} /> Backup và dọn {selectedArchiveRoomIds.length} phòng đã chọn
                  </button>
                  <p className="chat-archive-note">Phòng và thành viên được giữ nguyên. Hệ thống kiểm tra ZIP trước khi xóa các tin nhắn trong kỳ đã chọn.</p>
                </div>
              )}

              <div className="chat-archive-history">
                <div className="chat-archive-heading">
                  <span>Các bản backup trên server</span>
                  <button className="chat-btn-secondary" onClick={() => archiveFileRef.current?.click()} disabled={archiveBusy}>
                    <Upload size={15} /> Tải backup từ PC
                  </button>
                  <input ref={archiveFileRef} type="file" accept=".zip,application/zip" hidden onChange={handleUploadArchive} />
                </div>
                <p className="chat-archive-note">Có thể tải ZIP về PC, xóa bản trên VPS để tiết kiệm dung lượng, rồi tải ZIP lên lại khi cần khôi phục. Không sửa nội dung file ZIP.</p>
                {archives.length === 0 && <div className="chat-empty"><p>Chưa có bản backup chat.</p></div>}
                {archives.map(item => (
                  <div className="chat-archive-item" key={item.filename}>
                    <div>
                      <strong>{item.filename}</strong>
                      {item.error ? <small className="chat-error-text">File lỗi: {item.error}</small> : (
                        <>
                          <small>{item.start_date} → {item.end_date} · {item.room_count} phòng · {item.message_count} tin · {formatFileSize(item.size)}</small>
                          {item.room_names?.length > 0 && <small>{item.room_names.join(', ')}</small>}
                        </>
                      )}
                    </div>
                    {!item.error && (
                      <div className="chat-archive-item-actions">
                        <button className="chat-icon-btn" onClick={() => handleDownloadArchive(item.filename)} title="Tải backup"><Download size={15} /></button>
                        <button className="chat-icon-btn" onClick={() => handleRestoreArchive(item.filename)} disabled={archiveBusy} title="Khôi phục"><RotateCcw size={15} /></button>
                        <button className="chat-icon-btn" onClick={() => handleDeleteArchive(item.filename)} disabled={archiveBusy} title="Xóa khỏi server"><Trash2 size={15} /></button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </>
      )}

      {showCreate && (
        <>
          <div className="chat-modal-overlay" onClick={() => setShowCreate(false)} />
          <div className="chat-modal">
            <div className="chat-modal-header">
              <div>
                <div className="chat-modal-title">Tạo phòng chat</div>
                <div className="chat-modal-sub">{canCreateDeptRoom ? 'Chọn loại phòng: 1-1, nhóm hoặc phòng ban' : 'Chọn loại phòng và thành viên'}</div>
              </div>
              <button className="chat-icon-btn" onClick={() => setShowCreate(false)}><X size={18} /></button>
            </div>
            <div className="chat-modal-body">
              <div className={`chat-type-tabs${canCreateDeptRoom ? ' three' : ''}`}>
                <button className={`chat-type-tab${roomType === 'direct' ? ' active' : ''}`} onClick={() => setRoomType('direct')}><UserIcon size={16} /> 1-1</button>
                <button className={`chat-type-tab${roomType === 'group' ? ' active' : ''}`} onClick={() => setRoomType('group')}><Users size={16} /> Nhóm</button>
                {canCreateDeptRoom && <button className={`chat-type-tab${roomType === 'department' ? ' active' : ''}`} onClick={() => setRoomType('department')}><Building2 size={16} /> Phòng ban</button>}
              </div>

              {roomType === 'group' && (
                <div className="chat-field">
                  <label>Tên nhóm</label>
                  <input type="text" value={groupName} onChange={e => setGroupName(e.target.value)} placeholder="VD: Phòng IT, Dự án ABC..." />
                </div>
              )}

              {roomType === 'department' && (
                <div className="chat-field">
                  <label>Chọn phòng ban</label>
                  {isAdmin ? (
                    <select className="chat-field-select" value={deptSelect} onChange={e => setDeptSelect(e.target.value)}>
                      {departments.map(d => <option key={d.name} value={d.name}>{d.name}</option>)}
                    </select>
                  ) : (
                    <div className="chat-dept-fixed"><Building2 size={16} /><span>{userDept}</span></div>
                  )}
                  <div className="chat-dept-hint">Toàn bộ nhân viên của phòng ban sẽ tự động tham gia phòng này.</div>
                </div>
              )}

              {roomType !== 'department' && (
                <div className="chat-field">
                  <label>{roomType === 'direct' ? 'Chọn 1 đồng nghiệp' : `Chọn thành viên (đã chọn ${selectedCodes.length})`}</label>
                  <div className="chat-emp-search">
                    <Search size={15} />
                    <input type="text" value={empSearch} onChange={e => setEmpSearch(e.target.value)} placeholder="Tìm theo tên / mã NV / phòng ban..." />
                  </div>
                  <div className="chat-emp-list">
                    {availableEmps.map(emp => {
                      const sel = selectedCodes.includes(emp.employee_code)
                      return (
                        <button key={emp.employee_code} className={`chat-emp-item${sel ? ' selected' : ''}`} onClick={() => toggleSelect(emp.employee_code)}>
                          <span className="chat-emp-check">{sel ? '✓' : ''}</span>
                          <span className="chat-emp-name">
                            <PresenceDot status={presenceStatusOf(presenceOf(emp.employee_code), presenceNow)} title={presenceLabel(presenceOf(emp.employee_code), presenceNow)} />
                            {emp.full_name || emp.employee_code}
                            {emp.employee_code && <span className="chat-emp-code">{emp.employee_code}</span>}
                          </span>
                          <span className="chat-emp-dept">{emp.department || ''}</span>
                        </button>
                      )
                    })}
                    {availableEmps.length === 0 && <div className="chat-empty">Không tìm thấy nhân viên.</div>}
                  </div>
                </div>
              )}
              {createError && <div className="chat-error">{createError}</div>}
            </div>
            <div className="chat-modal-footer">
              <button className="chat-btn-secondary" onClick={() => setShowCreate(false)}>Huỷ</button>
              <button className="chat-btn-primary" onClick={handleCreateRoom} disabled={creating}>
                {creating ? <Loader2 size={15} className="chat-spin" /> : <Plus size={15} />} Tạo phòng
              </button>
            </div>
          </div>
        </>
      )}

      {manageRoom && (
        <>
          <div className="chat-modal-overlay" onClick={() => setManageRoom(null)} />
          <div className="chat-modal chat-manage-modal">
            <div className="chat-modal-header">
              <div>
                <div className="chat-modal-title">{roomDisplayName(manageRoom)}</div>
                <div className="chat-modal-sub">Quản lý phòng</div>
              </div>
              <button className="chat-icon-btn" onClick={() => setManageRoom(null)}><X size={18} /></button>
            </div>
            <div className="chat-modal-body">
              <div className="chat-manage-tabs">
                <button className={`chat-manage-tab${manageTab === 'members' ? ' active' : ''}`} onClick={() => setManageTab('members')}><Users size={15} /> Thành viên ({memberList.length})</button>
                <button className={`chat-manage-tab${manageTab === 'settings' ? ' active' : ''}`} onClick={() => setManageTab('settings')}><Settings size={15} /> Cài đặt</button>
              </div>

              {manageTab === 'members' && (
                <>
                  {manageRoom.type === 'group' && (
                    <div className="chat-field">
                      <label>Thêm thành viên</label>
                      <div className="chat-emp-search">
                        <Search size={15} />
                        <input type="text" value={memberSearch} onChange={e => setMemberSearch(e.target.value)} placeholder="Tìm..." />
                      </div>
                      <div className="chat-emp-list chat-emp-list-sm">
                        {addableEmps.map(emp => {
                          const sel = selectedCodes.includes(emp.employee_code)
                          return (
                            <button key={emp.employee_code} className={`chat-emp-item${sel ? ' selected' : ''}`} onClick={() => toggleSelect(emp.employee_code)}>
                              <span className="chat-emp-check">{sel ? '✓' : ''}</span>
                              <span className="chat-emp-name">
                                <PresenceDot status={presenceStatusOf(presenceOf(emp.employee_code), presenceNow)} title={presenceLabel(presenceOf(emp.employee_code), presenceNow)} />
                                {emp.full_name || emp.employee_code}
                                {emp.employee_code && <span className="chat-emp-code">{emp.employee_code}</span>}
                              </span>
                            </button>
                          )
                        })}
                      </div>
                      {selectedCodes.length > 0 && (
                        <button className="chat-btn-primary chat-btn-block" onClick={handleAddMembers} disabled={managing}>
                          {managing ? <Loader2 size={15} className="chat-spin" /> : <UserPlus size={15} />} Thêm {selectedCodes.length} người
                        </button>
                      )}
                    </div>
                  )}

                  <div className="chat-field">
                    <label>Danh sách thành viên</label>
                    <div className="chat-members-list">
                      {memberList.map(m => (
                        <div className="chat-member-item" key={m.employee_code}>
                          <span className="chat-member-avatar">{(m.full_name || m.employee_code || '?').charAt(0).toUpperCase()}</span>
                          <div className="chat-member-info">
                            <span className="chat-member-name">
                              <PresenceDot status={presenceStatusOf(presenceOf(m.employee_code), presenceNow)} title={presenceLabel(presenceOf(m.employee_code), presenceNow)} />
                              {m.full_name || m.employee_code}
                              {m.is_owner && <span className="chat-owner-badge"><Crown size={11} /> Chủ nhóm</span>}
                              {m.employee_code === userCode && <span className="chat-me-badge">Bạn</span>}
                            </span>
                            <span className="chat-member-dept">{m.department || ''}</span>
                          </div>
                          {manageRoom.type === 'group' && !m.is_owner && (
                            <button className="chat-member-remove" onClick={() => handleRemoveMember(m)} disabled={managing} title="Xoá"><Trash2 size={15} /></button>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                </>
              )}

              {manageTab === 'settings' && (
                <>
                  <div className="chat-field">
                    <label>Tên phòng</label>
                    <input type="text" value={renameName} onChange={e => setRenameName(e.target.value)} placeholder="Nhập tên phòng..." />
                  </div>
                  {manageError && <div className="chat-error">{manageError}</div>}
                  <div className="chat-manage-actions">
                    <button className="chat-btn-secondary chat-btn-danger" onClick={() => { setManageRoom(null); setDeleteTarget(manageRoom) }}><Trash2 size={15} /> Xoá phòng</button>
                    <button className="chat-btn-primary" onClick={handleRename} disabled={managing}>{managing ? <Loader2 size={15} className="chat-spin" /> : <Pencil size={15} />} Lưu tên</button>
                  </div>
                </>
              )}
            </div>
          </div>
        </>
      )}

      {roomMenu && (
        <div className="chat-sheet-overlay" onClick={() => setRoomMenu(null)}>
          <div className="chat-sheet chat-room-menu-sheet" onClick={e => e.stopPropagation()}>
            <div className="chat-room-menu-title">{roomDisplayName(roomMenu)}</div>
            <button type="button" className="chat-room-menu-item" onClick={() => { setRoomActionConfirm({ room: roomMenu, action: 'hide' }); setRoomMenu(null) }}>
              <EyeOff size={19} /> Ẩn cuộc trò chuyện
            </button>
            {roomMenu.type !== 'department' && (
              <button type="button" className="chat-room-menu-item danger" onClick={() => { setRoomActionConfirm({ room: roomMenu, action: 'delete' }); setRoomMenu(null) }}>
                <Trash2 size={19} /> Xóa cuộc trò chuyện
              </button>
            )}
            {roomMenu.type === 'department' && <p className="chat-room-menu-note">Phòng phòng ban chỉ ẩn phía bạn, không xóa dữ liệu của người khác.</p>}
          </div>
        </div>
      )}

      {roomActionConfirm && (
        <>
          <div className="chat-modal-overlay" onClick={() => !roomActionBusy && setRoomActionConfirm(null)} />
          <div className="chat-modal chat-confirm-modal">
            <div className="chat-modal-body">
              <div className="chat-confirm-title">
                {roomActionConfirm.action === 'hide' ? <EyeOff size={20} /> : <Trash2 size={20} />}
                {roomActionConfirm.action === 'hide' ? ' Ẩn cuộc trò chuyện' : ' Xóa cuộc trò chuyện'}
              </div>
              <p className="chat-confirm-text">
                {roomActionConfirm.action === 'hide'
                  ? <>Ẩn <strong>{roomDisplayName(roomActionConfirm.room)}</strong> khỏi danh sách của bạn? Cuộc trò chuyện tự hiện lại khi có tin nhắn mới.</>
                  : <>Xóa lịch sử <strong>{roomDisplayName(roomActionConfirm.room)}</strong> phía bạn? Người còn lại vẫn giữ nguyên cuộc trò chuyện.</>}
              </p>
            </div>
            <div className="chat-modal-footer">
              <button className="chat-btn-secondary" onClick={() => setRoomActionConfirm(null)} disabled={roomActionBusy}>Huỷ</button>
              <button className={roomActionConfirm.action === 'delete' ? 'chat-btn-danger-solid' : 'chat-btn-primary'} onClick={handleRoomMenuAction} disabled={roomActionBusy}>
                {roomActionBusy ? <Loader2 size={15} className="chat-spin" /> : roomActionConfirm.action === 'hide' ? <EyeOff size={15} /> : <Trash2 size={15} />}
                {roomActionConfirm.action === 'hide' ? ' Ẩn' : ' Xóa'}
              </button>
            </div>
          </div>
        </>
      )}

      {deleteTarget && (
        <>
          <div className="chat-modal-overlay" onClick={() => setDeleteTarget(null)} />
          <div className="chat-modal chat-confirm-modal">
            <div className="chat-modal-body">
              <div className="chat-confirm-title"><Trash2 size={20} /> Xoá phòng chat</div>
              <p className="chat-confirm-text">Bạn có chắc muốn xoá phòng <strong>{roomDisplayName(deleteTarget)}</strong>? Hành động này không thể hoàn tác.</p>
            </div>
            <div className="chat-modal-footer">
              <button className="chat-btn-secondary" onClick={() => setDeleteTarget(null)}>Huỷ</button>
              <button className="chat-btn-danger-solid" onClick={handleDeleteRoom} disabled={deleting}>{deleting ? <Loader2 size={15} className="chat-spin" /> : <Trash2 size={15} />} Xoá</button>
            </div>
          </div>
        </>
      )}

      {showPinsList && (
        <>
          <div className="chat-modal-overlay" onClick={() => setShowPinsList(false)} />
          <div className="chat-modal chat-pins-modal">
            <div className="chat-modal-header">
              <div>
                <div className="chat-modal-title"><Pin size={15} /> Tin nhắn đã ghim</div>
              </div>
              <button className="chat-icon-btn" onClick={() => setShowPinsList(false)}><X size={18} /></button>
            </div>
            <div className="chat-modal-body">
              <div className="chat-pins-list">
                {pinnedMessages.map(p => (
                  <div className="chat-pins-item" key={p.id}>
                    <div className="chat-pins-avatar">{displayNameOf(p.sender_id).charAt(0).toUpperCase()}</div>
                    <div className="chat-pins-content">
                      <div className="chat-pins-meta">
                        <span className="chat-pins-sender">{displayNameOf(p.sender_id)}</span>
                        <span className="chat-pins-time">{formatDay(p.created_at)} {formatTime(p.created_at)}</span>
                      </div>
                      <div className="chat-pins-text">{p.content || '📎 file đính kèm'}</div>
                    </div>
                    <button className="chat-pins-unpin" onClick={() => handleTogglePin(p)} disabled={pinBusy === p.id}><PinOff size={15} /></button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </>
      )}

      {preview && (
        <ChatImageViewer
          preview={preview}
          imageUrl={chatFileUrl(preview.url)}
          onClose={() => setPreview(null)}
          onForward={() => { const id = preview.message?.id; setPreview(null); if (id) setForwardIds([id]) }}
          onReact={(emoji) => { if (preview.message) handleReact(preview.message, emoji) }}
        />
      )}
    </div>
  )
}
