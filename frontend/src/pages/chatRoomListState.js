const TIME_ZONE = 'Asia/Ho_Chi_Minh'

export function normalizeChatSearch(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .trim()
}

export function parseChatUtc(value) {
  if (!value) return null
  const text = String(value)
  const date = new Date(text.endsWith('Z') || /[+-]\d\d:\d\d$/.test(text) ? text : `${text}Z`)
  return Number.isNaN(date.getTime()) ? null : date
}

export function roomActivityTime(room) {
  const date = parseChatUtc(room?.last_message?.created_at)
  return date ? date.getTime() : 0
}

function roomTypeRank(room) {
  if (room?.type === 'direct') return 0
  if (room?.type === 'group') return 1
  return 2
}

export function sortChatRooms(rooms = [], displayNameOfRoom = () => '') {
  return [...rooms].sort((a, b) => {
    const activityA = roomActivityTime(a)
    const activityB = roomActivityTime(b)
    const hasA = activityA > 0
    const hasB = activityB > 0
    if (hasA !== hasB) return hasA ? -1 : 1
    if (hasA && activityA !== activityB) return activityB - activityA
    const typeDelta = roomTypeRank(a) - roomTypeRank(b)
    if (typeDelta) return typeDelta
    const nameDelta = String(displayNameOfRoom(a) || a?.name || '').localeCompare(
      String(displayNameOfRoom(b) || b?.name || ''),
      'vi',
      { sensitivity: 'base' },
    )
    if (nameDelta) return nameDelta
    return String(a?.id || '').localeCompare(String(b?.id || ''))
  })
}

export function filterChatRooms(rooms = [], query = '', searchableTextOfRoom = () => '') {
  const needle = normalizeChatSearch(query)
  if (!needle) return [...rooms]
  const terms = needle.split(/\s+/).filter(Boolean)
  return rooms.filter(room => {
    const haystack = normalizeChatSearch(searchableTextOfRoom(room))
    return terms.every(term => haystack.includes(term))
  })
}

export function roomUnreadCount(room, userCode, locallyNewRoomIds) {
  if (!room) return 0
  const explicit = Number(room.unread_count ?? room.unread)
  if (Number.isFinite(explicit) && explicit > 0) return Math.floor(explicit)
  if (locallyNewRoomIds?.has?.(room.id)) return 1
  const last = room.last_message
  if (!last || last.sender_id === userCode || last.recalled_at) return 0
  return Array.isArray(last.read_by) && last.read_by.includes(userCode) ? 0 : 1
}

function dateParts(date) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date)
  return Object.fromEntries(parts.map(part => [part.type, Number(part.value)]))
}

function dayNumber(date) {
  const { year, month, day } = dateParts(date)
  return Date.UTC(year, month - 1, day) / 86400000
}

export function formatRoomListTime(value, nowValue = Date.now()) {
  const date = parseChatUtc(value)
  if (!date) return ''
  const now = nowValue instanceof Date ? nowValue : new Date(nowValue)
  const diffDays = dayNumber(now) - dayNumber(date)
  if (diffDays === 0) {
    return date.toLocaleTimeString('vi-VN', {
      timeZone: TIME_ZONE,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    })
  }
  if (diffDays === 1) return 'Hôm qua'
  const parts = dateParts(date)
  const sameYear = parts.year === dateParts(now).year
  const day = String(parts.day).padStart(2, '0')
  const month = String(parts.month).padStart(2, '0')
  return sameYear ? `${day}/${month}` : `${day}/${month}/${parts.year}`
}

function attachmentKind(message) {
  const type = String(message?.attachment_type || '').toLowerCase()
  const name = String(message?.attachment_name || message?.attachment_url || '').toLowerCase()
  if (type.startsWith('image') || /\.(jpe?g|png|webp|gif)(\?|$)/.test(name)) return 'image'
  if (type.startsWith('audio') || /\.(webm|ogg|m4a|mp3|wav)(\?|$)/.test(name)) return 'audio'
  if (type.startsWith('video') || /\.(mp4|mov|webm)(\?|$)/.test(name)) return 'video'
  return 'file'
}

export function roomLastMessagePreview(room, userCode) {
  const last = room?.last_message
  if (!last) return 'Chưa có tin nhắn'
  if (last.recalled_at) return 'Tin nhắn đã thu hồi'

  let body = String(last.content || '').trim().replace(/\s+/g, ' ')
  if (body.startsWith('📍 Vị trí:')) body = '[Vị trí]'
  else if (body.startsWith('⏰ Nhắc hẹn:')) body = `[Nhắc hẹn] ${body.replace('⏰ Nhắc hẹn:', '').trim()}`
  else if (body.startsWith('👤 Danh thiếp:')) body = `[Danh thiếp] ${body.replace('👤 Danh thiếp:', '').trim()}`
  else if (body.startsWith('📁 My Documents:')) body = '[Tài liệu]'
  else if (!body && last.attachment_url) {
    const kind = attachmentKind(last)
    if (kind === 'image') body = '[Hình ảnh]'
    else if (kind === 'audio') body = '[Tin nhắn thoại]'
    else if (kind === 'video') body = '[Video]'
    else body = `[Tệp] ${last.attachment_name || 'Tệp đính kèm'}`
  } else if (body && last.attachment_url) {
    const kind = attachmentKind(last)
    const label = kind === 'image' ? '[Hình ảnh]' : kind === 'audio' ? '[Tin nhắn thoại]' : '[Tệp]'
    body = `${label} ${body}`
  }
  if (!body) body = 'Tin nhắn mới'

  if (last.sender_id === userCode) return `Bạn: ${body}`
  if ((room.type === 'group' || room.type === 'department') && last.sender_name) {
    return `${last.sender_name}: ${body}`
  }
  return body
}

export function presenceStatusOf(presence, nowValue = Date.now()) {
  if (!presence) return 'offline'
  if (presence.status === 'online' || presence.connected) return 'online'
  const lastSeen = parseChatUtc(presence.last_seen_at || presence.last_seen)
  const graceSeconds = Number(presence.grace_seconds || 300)
  if (lastSeen && nowValue - lastSeen.getTime() <= graceSeconds * 1000) return 'recent'
  if (presence.status === 'recent' && !lastSeen) return 'recent'
  // Máy đã cài app/PWA + đăng ký push: không online nhưng nhắn/gọi
  // đánh thức được — không hiện xám như ngoại tuyến hẳn.
  if (presence.push_ready || presence.status === 'push_ready') return 'push'
  return 'offline'
}

export function presenceLabel(presence, nowValue = Date.now()) {
  const status = presenceStatusOf(presence, nowValue)
  if (status === 'online') return 'Đang trực tuyến'
  if (status === 'recent') return 'Vừa mới hoạt động'
  if (status === 'push') return 'Có thể nhận thông báo · nhắn/gọi được'
  const lastSeen = parseChatUtc(presence?.last_seen_at || presence?.last_seen)
  if (!lastSeen) return 'Ngoại tuyến · chưa bật thông báo'
  const minutes = Math.max(1, Math.floor((nowValue - lastSeen.getTime()) / 60000))
  if (minutes < 60) return `Hoạt động ${minutes} phút trước`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `Hoạt động ${hours} giờ trước`
  const days = Math.floor(hours / 24)
  if (days < 30) return `Hoạt động ${days} ngày trước`
  return `Hoạt động ${formatRoomListTime(lastSeen.toISOString(), nowValue)}`
}
