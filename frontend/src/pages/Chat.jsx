import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react'
import {
  MessageSquare, Users, Send, Plus, X, Search, Loader2,
  MessageCircle, User as UserIcon, Paperclip, RefreshCw, ArrowLeft,
  FileText, FileSpreadsheet, File as FileIcon, Download, ExternalLink,
  Building2, Pencil, Trash2, Settings, Crown, UserPlus, Pin, PinOff, ChevronUp,
  Archive, RotateCcw, Upload,
} from 'lucide-react'
import {
  getChatRooms, getChatMessages, createChatRoom, uploadChatFile, getChatContacts, chatWebSocketUrl,
  getChatRoomMembers, renameChatRoom, deleteChatRoom, addChatRoomMembers, removeChatRoomMember,
  getChatPinnedMessages, pinChatMessage, unpinChatMessage, getChatOnline,
  previewChatArchive, createChatArchive, getChatArchives, restoreChatArchive, downloadChatArchive,
  uploadChatArchive, deleteChatArchive, chatFileUrl,
} from '../services/api'
import { getEmployees, getDepartments } from '../services/api'
import './Chat.css'

const PAGE_SIZE = 50
const ALLOWED_EXTS = ['jpg', 'jpeg', 'png', 'webp', 'xlsx', 'pdf', 'doc', 'docx']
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

const PresenceDot = React.memo(({ online, title }) => (
  <span
    className={`presence-dot${online ? '' : ' offline'}`}
    title={title || (online ? 'Đang trực tuyến' : 'Đang ngoại tuyến')}
  />
))

// ─── MEMOIZED SUB-COMPONENTS ───────────────────────────────────

// 1. Tách khung nhập liệu (Ngăn chặn gõ phím làm giật toàn bộ khung chat)
const ChatInput = React.memo(({ wsStatus, uploading, attachment, setAttachment, onFileChange, handlePaste, onSend, attachError }) => {
  const [text, setText] = useState('')
  const fileInputRef = useRef(null)

  const handleSubmit = (e) => {
    e.preventDefault()
    const content = text.trim()
    if ((!content && !attachment) || uploading || wsStatus !== 'open') return
    onSend(content)
    setText('')
  }

  return (
    <>
      {(attachment || uploading) && (
        <div className="chat-pending-attach">
          {attachment && isImageType(attachment.type) && (
            <img className="chat-pending-thumb" src={chatFileUrl(attachment.url)} alt="" />
          )}
          <span className="chat-pending-icon">
            {attachment && !isImageType(attachment.type) && (
              (() => {
                const t = (attachment.type || '').toLowerCase()
                if (t === 'pdf') return <FileText size={18} />
                if (t === 'xlsx' || t === 'xls') return <FileSpreadsheet size={18} />
                return <FileIcon size={18} />
              })()
            )}
            {uploading && !attachment && <Loader2 size={18} className="chat-spin" />}
          </span>
          <div className="chat-pending-meta">
            <span className="chat-pending-name">
              {uploading && !attachment ? 'Đang tải file lên...' : attachment.name}
            </span>
            {attachment && <span className="chat-pending-size">{formatFileSize(attachment.size)}</span>}
          </div>
          {!uploading && (
            <button type="button" className="chat-pending-remove" onClick={() => setAttachment(null)} title="Bỏ đính kèm">
              <X size={16} />
            </button>
          )}
        </div>
      )}
      <form className="chat-input-bar" onSubmit={handleSubmit}>
        <button
          type="button"
          className="chat-attach-btn"
          onClick={() => fileInputRef.current?.click()}
          disabled={wsStatus !== 'open' || uploading}
          title="Đính kèm ảnh / PDF / Excel"
        >
          <Paperclip size={18} />
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept=".jpg,.jpeg,.png,.webp,.xlsx,.pdf,.doc,.docx,image/*,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          hidden
          onChange={onFileChange}
        />
        <input
          className="chat-input-text"
          type="text"
          value={text}
          onChange={e => setText(e.target.value)}
          onPaste={handlePaste}
          placeholder="Nhập tin nhắn... (Ctrl+V để dán ảnh)"
          disabled={wsStatus !== 'open'}
        />
        <button
          type="submit"
          className="chat-send-btn"
          disabled={wsStatus !== 'open' || uploading || (!text.trim() && !attachment)}
          title="Gửi tin nhắn"
        >
          <Send size={18} />
        </button>
      </form>
      {attachError && <div className="chat-attach-error">{attachError}</div>}
    </>
  )
})

// 2. Tách bóng chat (Ngăn chặn re-render hàng loạt 50+ tin nhắn)
const MessageItem = React.memo(({ m, mine, showDay, pinBusy, handleTogglePin, setPreview, senderName }) => {
  return (
    <React.Fragment>
      {showDay && (
        <div className="chat-day-sep">
          <span>{formatDay(m.created_at)}</span>
        </div>
      )}
      <div className={`chat-msg${mine ? ' mine' : ''}`}>
        <div className="chat-bubble">
          {!mine && <div className="chat-msg-sender">{senderName}</div>}
          {m.content && <div className="chat-msg-text">{m.content}</div>}
          {m.failed && <div role="alert" className="chat-attach-error">Gửi thất bại — hãy sao chép nội dung và gửi lại.</div>}
          {m.is_sent === false && !m.failed && <small>{m.uncertain ? 'Mất kết nối trước xác nhận. Kiểm tra lịch sử trước khi gửi lại.' : 'Đang chờ xác nhận lưu…'}</small>}
          {m.attachment_url && isImageType(m.attachment_type) ? (
            <button
              type="button"
              className="chat-msg-img-btn"
              onClick={() => setPreview({ url: m.attachment_url, name: attachmentFileName(m), type: m.attachment_type })}
              title="Xem ảnh"
            >
              <img className="chat-msg-img" src={chatFileUrl(m.attachment_url)} alt={attachmentFileName(m)} loading="lazy" />
            </button>
          ) : (
            m.attachment_url && (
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
        <div className="chat-msg-meta">
          {m.is_pinned && <span className="chat-msg-pinned-flag" title="Tin nhắn đã ghim"><Pin size={11} /></span>}
          <span className="chat-msg-time">{formatDayShort(m.created_at)} · {formatTime(m.created_at)}</span>
          <button
            type="button"
            className={`chat-msg-pin${m.is_pinned ? ' active' : ''}`}
            onClick={() => handleTogglePin(m)}
            disabled={pinBusy === m.id}
            title={m.is_pinned ? 'Bỏ ghim tin nhắn' : 'Ghim tin nhắn quan trọng'}
          >
            {pinBusy === m.id ? <Loader2 size={13} className="chat-spin" /> : (m.is_pinned ? <PinOff size={13} /> : <Pin size={13} />)}
          </button>
        </div>
      </div>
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
  const [onlineUsers, setOnlineUsers] = useState([])
  const [activeRoomId, setActiveRoomId] = useState(null)
  const [messages, setMessages] = useState([])
  const [hasMore, setHasMore] = useState(false)
  const [loadingRooms, setLoadingRooms] = useState(true)
  const [loadingMsgs, setLoadingMsgs] = useState(false)
  const [wsStatus, setWsStatus] = useState('connecting')

  const [attachment, setAttachment] = useState(null)
  const [uploading, setUploading] = useState(false)
  const [attachError, setAttachError] = useState('')
  const [newMessageRooms, setNewMessageRooms] = useState(new Set())
  const [preview, setPreview] = useState(null)

  const [pinnedMessages, setPinnedMessages] = useState([])
  const [showPinsList, setShowPinsList] = useState(false)
  const [pinBusy, setPinBusy] = useState(null)

  // Modals
  const [showCreate, setShowCreate] = useState(false)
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

  useEffect(() => { activeRoomIdRef.current = activeRoomId }, [activeRoomId])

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

  const roomSubtitle = useCallback((room) => {
    if (!room) return ''
    if (room.type === 'department') return `${room.member_count || 0} thành viên phòng ban`
    if (room.type === 'group') return `${room.member_count || 0} thành viên`
    const others = (room.member_codes || []).filter(c => c !== userCode)
    const base = others.map(displayNameOf).join(', ')
    if (!others.length) return base
    const anyOnline = others.some(c => onlineUsers.includes(c))
    return `${base} — ${anyOnline ? '● Trực tuyến' : '○ Ngoại tuyến'}`
  }, [userCode, displayNameOf, onlineUsers])

  const refreshRooms = useCallback(async () => {
    try {
      const res = await getChatRooms()
      setRooms(res.data?.data || [])
    } catch (_) { }
  }, [])

  // Auto-select first room with recent activity or department room
  const autoSelectRoom = useCallback(async (roomList) => {
    if (!roomList?.length) return
    // Ưu tiên: 1) phòng có tin nhắn mới nhất, 2) phòng phòng ban, 3) phòng đầu tiên
    let targetRoom = roomList.find(r => r.last_message) || roomList.find(r => r.type === 'department') || roomList[0]
    if (!targetRoom || activeRoomIdRef.current) return // Đã có phòng được chọn rồi
    
    activeRoomIdRef.current = targetRoom.id
    setActiveRoomId(targetRoom.id)
    setLoadingMsgs(true)
    try {
      const [msgRes, pinRes] = await Promise.allSettled([
        getChatMessages(targetRoom.id, PAGE_SIZE, 0),
        getChatPinnedMessages(targetRoom.id),
      ])
      if (activeRoomIdRef.current !== targetRoom.id) return
      if (msgRes.status === 'fulfilled') {
        setMessages(msgRes.value.data?.data || [])
        setHasMore(Boolean(msgRes.value.data?.has_more))
      }
      if (pinRes.status === 'fulfilled') setPinnedMessages(pinRes.value.data?.data || [])
    } catch (_) {
      if (activeRoomIdRef.current === targetRoom.id) setMessages([])
    } finally {
      if (activeRoomIdRef.current === targetRoom.id) setLoadingMsgs(false)
    }
  }, [])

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
      setOnlineUsers(onlineList.map(u => u.employee_code).filter(Boolean))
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
    if (msg.event === 'presence') {
      setOnlineUsers(Array.isArray(msg.online) ? msg.online : [])
      return
    }
    if (!msg.id) return
    setRooms(prev => {
      const idx = prev.findIndex(r => r.id === msg.room_id)
      if (idx === -1) return prev
      const room = { ...prev[idx], last_message: msg }
      return [room, ...prev.slice(0, idx), ...prev.slice(idx + 1)]
    })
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
      url = chatWebSocketUrl()
      ws = new WebSocket(url)
    } catch (err) {
      setWsStatus('closed')
      return
    }

    wsRef.current = ws
    ws.onopen = () => {
      if (wsRef.current !== ws || !shouldReconnectRef.current) return
      setWsStatus('open')
      retryCountRef.current = 0
      // Client-side heartbeat: ping server every 20s
      clearInterval(heartbeatRef.current)
      heartbeatRef.current = setInterval(() => {
        try {
          if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
            wsRef.current.send(JSON.stringify({ event: 'ping', ts: Date.now() }))
          }
        } catch (_) {}
      }, 20000)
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
        const delay = Math.min(3000 * Math.pow(2, retryCountRef.current - 1), 30000) * (0.75 + Math.random() * 0.5)
        reconnectTimerRef.current = setTimeout(connectWs, delay)
      }
    }
    ws.onerror = (ev) => { try { ws.close() } catch (_) {} }
  }, [handleWsMessage])

  useEffect(() => {
    shouldReconnectRef.current = true
    connectWs()
    const resume = () => {
      if (document.visibilityState === 'hidden' || navigator.onLine === false || !shouldReconnectRef.current) return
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
            setRooms(prev => {
              const idx = prev.findIndex(r => r.id === lastMsg.room_id)
              if (idx === -1) return prev
              const room = { ...prev[idx], last_message: lastMsg }
              return [room, ...prev.slice(0, idx), ...prev.slice(idx + 1)]
            })
          }
        }
      }).catch(() => {})
    }, 5000)
    return () => clearInterval(pollTimerRef.current)
  }, [wsStatus, activeRoomId])

  const selectRoom = useCallback(async (roomId) => {
    activeRoomIdRef.current = roomId
    isAtBottomRef.current = true
    setActiveRoomId(roomId)
    setNewMessageRooms(prev => {
      const newSet = new Set(prev)
      newSet.delete(roomId)
      return newSet
    })
    setMessages([])
    setHasMore(false)
    setLoadingMsgs(true)
    setPinnedMessages([])
    setShowPinsList(false)
    try {
      const [msgRes, pinRes] = await Promise.allSettled([
        getChatMessages(roomId, PAGE_SIZE, 0),
        getChatPinnedMessages(roomId),
      ])
      if (activeRoomIdRef.current !== roomId) return
      if (msgRes.status === 'fulfilled') {
        const rows = msgRes.value.data?.data || []
        setMessages(rows)
        setHasMore(Boolean(msgRes.value.data?.has_more))
      }
      if (pinRes.status === 'fulfilled') setPinnedMessages(pinRes.value.data?.data || [])
    } catch (_) {
      if (activeRoomIdRef.current === roomId) setHasMore(false)
    } finally {
      if (activeRoomIdRef.current === roomId) setLoadingMsgs(false)
    }
  }, [])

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

  const isAtBottomRef = useRef(true)

  useEffect(() => {
    const box = msgsBoxRef.current
    if (!box) return
    // Auto-scroll chỉ khi đang ở gần cuối hoặc mới vào phòng
    if (isAtBottomRef.current) {
      requestAnimationFrame(() => {
        box.scrollTop = box.scrollHeight
      })
    }
  }, [activeRoomId, messages.length])

  // Track vị trí scroll để quyết định có auto-scroll không
  useEffect(() => {
    const box = msgsBoxRef.current
    if (!box) return
    const handleScroll = () => {
      const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 100
      isAtBottomRef.current = atBottom
    }
    box.addEventListener('scroll', handleScroll)
    return () => box.removeEventListener('scroll', handleScroll)
  }, [activeRoomId])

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
      }))
    } catch (err) {
      setMessages(prev => prev.map(m => m.id === tempId ? { ...m, failed: true } : m))
    }

    setAttachment(null)
    setAttachError('')
  }, [activeRoomId, wsStatus, attachment, userCode])

  const uploadAndAttach = async (file) => {
    const ext = (file.name.split('.').pop() || '').toLowerCase()
    if (!ALLOWED_EXTS.includes(ext)) {
      setAttachError('Chỉ hỗ trợ ảnh (JPG/PNG/WebP), file Word (.doc/.docx), Excel (.xlsx) và PDF.')
      return false
    }
    if (file.size > MAX_SIZE) {
      setAttachError('Dung lượng file vượt quá giới hạn 10MB.')
      return false
    }
    setUploading(true)
    setAttachError('')
    try {
      const res = await uploadChatFile(file)
      const data = res.data?.data || {}
      setAttachment({ url: data.file_url, name: data.file_name, type: data.file_type, size: data.file_size })
      return true
    } catch (_) {
      setAttachError('Tải file lên thất bại. Vui lòng thử lại.')
      return false
    } finally {
      setUploading(false)
    }
  }

  const handleFileChange = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (file) await uploadAndAttach(file)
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

  const handleTogglePin = useCallback(async (m) => {
    if (!m || pinBusy) return
    setPinBusy(m.id)
    try {
      if (m.is_pinned) await unpinChatMessage(m.id)
      else await pinChatMessage(m.id)
      setMessages(prev => prev.map(x => x.id === m.id ? { ...x, is_pinned: !m.is_pinned } : x))
    } catch (err) {
      const detail = err.response?.data?.detail
      window.alert(typeof detail === 'string' ? detail : 'Không thể thao tác ghim tin nhắn.')
    } finally {
      setPinBusy(null)
    }
  }, [pinBusy])

  // ─── Lọc dùng useMemo ─────────────────────────────────────────
  const activeRoom = useMemo(() => rooms.find(r => r.id === activeRoomId), [rooms, activeRoomId])
  const deptRooms = useMemo(() => rooms.filter(r => r.type === 'department'), [rooms])
  const groupRooms = useMemo(() => rooms.filter(r => r.type === 'group'), [rooms])
  const directRooms = useMemo(() => rooms.filter(r => r.type === 'direct'), [rooms])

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
      setMemberList(res.data?.data || [])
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
      if (activeRoomIdRef.current === deleteTarget.id) {
        setActiveRoomId(null)
        setMessages([])
      }
      setDeleteTarget(null)
    } catch (err) {
      const detail = err.response?.data?.detail
      window.alert(typeof detail === 'string' ? detail : 'Không thể xoá phòng.')
    } finally {
      setDeleting(false)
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
    const lastContent = last ? (last.sender_id === userCode ? 'Bạn: ' : '') + (last.content || (last.attachment_url ? `📎 ${attachmentFileName(last)}` : '')) : 'Chưa có tin nhắn'
    const isDirect = room.type === 'direct'
    const otherOnline = isDirect ? (room.member_codes || []).filter(c => c !== userCode).some(c => onlineUsers.includes(c)) : false
    return (
      <button
        key={room.id}
        className={`chat-room-item${room.id === activeRoomId ? ' active' : ''}`}
        onClick={() => selectRoom(room.id)}
      >
        <div className={`chat-avatar ${room.type === 'group' ? 'group' : room.type === 'department' ? 'dept' : ''}`}>
          {room.type === 'group' ? <Users size={17} /> : room.type === 'department' ? <Building2 size={17} /> : <UserIcon size={17} />}
        </div>
        {newMessageRooms.has(room.id) && activeRoomId !== room.id && <span className="chat-new-bubble" title="Có tin mới"></span>}
        <div className="chat-room-meta">
          <div className="chat-room-name">
            {room.type === 'direct' && <PresenceDot online={otherOnline} />}
            {roomDisplayName(room)}
            {room.type === 'department' && <span className="chat-room-tag">Phòng ban</span>}
            {room.type === 'group' && <span className="chat-room-tag">Nhóm</span>}
          </div>
          <div className="chat-room-last">{last ? lastContent : 'Chưa có tin nhắn'}</div>
        </div>
        {last && <div className="chat-room-time">{formatDay(last.created_at)}</div>}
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
            {isAdmin && <button className="chat-icon-btn" onClick={openArchiveManager} title="Quản lý backup chat"><Archive size={17} /></button>}
            <button className="chat-icon-btn" onClick={() => setShowCreate(true)} title="Tạo phòng chat"><Plus size={18} /></button>
          </div>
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
          {deptRooms.length > 0 && <div className="chat-section-label">Phòng ban</div>}
          {deptRooms.map(renderRoomItem)}
          {groupRooms.length > 0 && <div className="chat-section-label">Nhóm</div>}
          {groupRooms.map(renderRoomItem)}
          {directRooms.length > 0 && <div className="chat-section-label">Nhắn riêng</div>}
          {directRooms.map(renderRoomItem)}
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
            <header className="chat-window-header">
              <button className="chat-back-btn" onClick={() => setActiveRoomId(null)} title="Quay lại danh sách phòng">
                <ArrowLeft size={18} />
              </button>
              <div className="chat-avatar-header">
                {activeRoom.type === 'group' ? <Users size={18} /> : activeRoom.type === 'department' ? <Building2 size={18} /> : <UserIcon size={18} />}
              </div>
              <div className="chat-window-title">
                <div className="chat-room-name">
                  {roomDisplayName(activeRoom)}
                  {activeRoom.type === 'department' && <span className="chat-room-tag">Phòng ban</span>}
                  {activeRoom.type === 'group' && <span className="chat-room-tag">Nhóm</span>}
                </div>
                <div className="chat-room-sub">{roomSubtitle(activeRoom)}</div>
              </div>
              {activeRoom.can_manage && (
                <button
                  className="chat-manage-btn"
                  onClick={() => openManage(activeRoom)}
                  title={isAdmin ? 'Quản trị phòng' : isHead ? 'Quản lý phòng ban' : 'Quản lý nhóm'}
                >
                  <Settings size={17} />
                </button>
              )}
              <span className={`chat-ws-dot ${wsStatus}`} title={wsStatus === 'open' ? 'Đã kết nối' : 'Đang kết nối lại...'}>
                {wsStatus === 'open' ? '● Trực tuyến' : '○ Đang kết nối...'}
              </span>
            </header>

            {pinnedMessages.length > 0 && (
              <div className="chat-pinned-bar">
                <Pin size={13} className="chat-pinned-bar-icon" />
                <div className="chat-pinned-scroll">
                  {pinnedMessages.slice(0, 3).map(p => (
                    <span key={p.id} className="chat-pin-item" title={`${displayNameOf(p.sender_id)}: ${p.content || '📎 file đính kèm'}`}>
                      <span className="chat-pin-sender">{displayNameOf(p.sender_id)}</span>
                      <span className="chat-pin-content">{p.content || '📎 file đính kèm'}</span>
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

            <div className="chat-messages" ref={msgsBoxRef}>
              {hasMore && (
                <div className="chat-load-more">
                  <button className="chat-btn-secondary" onClick={loadOlder} disabled={loadingMsgs}>
                    <RefreshCw size={14} /> Tải tin nhắn cũ hơn
                  </button>
                </div>
              )}
              {loadingMsgs && messages.length === 0 && (
                <div className="chat-loading"><Loader2 size={18} className="chat-spin" /> Đang tải tin nhắn...</div>
              )}
              {!loadingMsgs && messages.length === 0 && (
                <div className="chat-empty-mid">Chưa có tin nhắn. Hãy gửi lời chào đầu tiên!</div>
              )}

              {messages.map((m, i) => {
                const mine = m.sender_id === userCode
                const showDay = i === 0 || !isSameDay(messages[i - 1].created_at, m.created_at)
                return (
                  <MessageItem
                    key={m.id}
                    m={m}
                    mine={mine}
                    showDay={showDay}
                    pinBusy={pinBusy}
                    handleTogglePin={handleTogglePin}
                    setPreview={setPreview}
                    senderName={displayNameOf(m.sender_id)}
                  />
                )
              })}
            </div>

            <ChatInput
              wsStatus={wsStatus}
              uploading={uploading}
              attachment={attachment}
              setAttachment={setAttachment}
              onFileChange={handleFileChange}
              handlePaste={handlePaste}
              onSend={handleSend}
              attachError={attachError}
            />
            {wsStatus !== 'open' && (
              <div className="chat-offline">Kết nối chat đang mất — hệ thống đang tự kết nối lại...</div>
            )}
          </>
        )}
      </section>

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
                            <PresenceDot online={onlineUsers.includes(emp.employee_code)} />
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
                                <PresenceDot online={onlineUsers.includes(emp.employee_code)} />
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
                              <PresenceDot online={onlineUsers.includes(m.employee_code)} />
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
        <>
          <div className="chat-lightbox-overlay" onClick={() => setPreview(null)} />
          <div className="chat-lightbox">
            <div className="chat-lightbox-header">
              <span className="chat-lightbox-name" title={preview.name}>{preview.name}</span>
              <div className="chat-lightbox-actions">
                <a className="chat-lightbox-btn" href={chatFileUrl(preview.url)} download={preview.name} title="Tải xuống"><Download size={16} /></a>
                <a className="chat-lightbox-btn" href={chatFileUrl(preview.url)} target="_blank" rel="noreferrer" title="Mở trong tab mới"><ExternalLink size={16} /></a>
                <button className="chat-lightbox-btn" onClick={() => setPreview(null)}><X size={18} /></button>
              </div>
            </div>
            <div className="chat-lightbox-body" onClick={() => setPreview(null)}>
              <img src={chatFileUrl(preview.url)} alt={preview.name} />
            </div>
          </div>
        </>
      )}
    </div>
  )
}
