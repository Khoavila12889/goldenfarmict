import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  filterChatRooms,
  formatRoomListTime,
  presenceLabel,
  presenceStatusOf,
  roomLastMessagePreview,
  roomUnreadCount,
  sortChatRooms,
} from '../src/pages/chatRoomListState.js'

const room = (id, type, name, createdAt, extra = {}) => ({
  id,
  type,
  name,
  last_message: createdAt ? { id: `${id}-msg`, sender_id: 'other', content: 'Hi', created_at: createdAt, read_by: [] } : null,
  ...extra,
})

test('unified list puts newest activity first and empty department rooms last', () => {
  const rooms = [
    room('dept-empty', 'department', 'QC', null),
    room('direct-new', 'direct', 'Du Gia Thành', '2026-12-16T02:00:00Z'),
    room('dept-old', 'department', 'Kỹ Thuật', '2026-09-25T02:00:00Z'),
    room('group-mid', 'group', 'Nhóm A', '2026-12-15T02:00:00Z'),
    room('direct-empty', 'direct', 'Anh Vi', null),
  ]
  assert.deepEqual(
    sortChatRooms(rooms, r => r.name).map(r => r.id),
    ['direct-new', 'group-mid', 'dept-old', 'direct-empty', 'dept-empty'],
  )
})

test('search matches Vietnamese names without accents and department names', () => {
  const rooms = [
    room('1', 'direct', 'Đàng Anh Vi', '2026-12-16T02:00:00Z'),
    room('2', 'department', 'Kỹ Thuật', null),
    room('3', 'group', 'Kinh doanh', '2026-12-15T02:00:00Z'),
  ]
  const text = r => `${r.name} ${r.type}`
  assert.deepEqual(filterChatRooms(rooms, 'dang anh', text).map(r => r.id), ['1'])
  assert.deepEqual(filterChatRooms(rooms, 'ky thuat', text).map(r => r.id), ['2'])
  assert.deepEqual(filterChatRooms(rooms, 'khong co', text), [])
})

test('unread count prefers server count and falls back to last message read state', () => {
  assert.equal(roomUnreadCount({ id: 'a', unread_count: 7 }, 'me', new Set()), 7)
  assert.equal(roomUnreadCount(room('b', 'direct', 'B', '2026-12-16T02:00:00Z'), 'me', new Set()), 1)
  const read = room('c', 'direct', 'C', '2026-12-16T02:00:00Z')
  read.last_message.read_by = ['me']
  assert.equal(roomUnreadCount(read, 'me', new Set()), 0)
  assert.equal(roomUnreadCount(read, 'me', new Set(['c'])), 1)
})

test('room time is compact for today, yesterday and older dates', () => {
  const now = new Date('2026-12-16T03:00:00Z') // 10:00 Asia/Ho_Chi_Minh
  assert.equal(formatRoomListTime('2026-12-16T01:28:00Z', now), '08:28')
  assert.equal(formatRoomListTime('2026-12-15T10:00:00Z', now), 'Hôm qua')
  assert.equal(formatRoomListTime('2026-09-25T10:00:00Z', now), '25/09')
  assert.equal(formatRoomListTime('2025-09-25T10:00:00Z', now), '25/09/2025')
})

test('preview labels media and sender context', () => {
  const image = room('i', 'direct', 'I', '2026-12-16T02:00:00Z')
  image.last_message = { sender_id: 'other', content: '', attachment_url: '/x.jpg', attachment_type: 'image/jpeg' }
  assert.equal(roomLastMessagePreview(image, 'me'), '[Hình ảnh]')

  const voice = room('v', 'group', 'V', '2026-12-16T02:00:00Z')
  voice.last_message = { sender_id: 'other', sender_name: 'Thành', content: '', attachment_url: '/x.ogg', attachment_type: 'audio/ogg' }
  assert.equal(roomLastMessagePreview(voice, 'me'), 'Thành: [Tin nhắn thoại]')

  const ownFile = room('f', 'direct', 'F', '2026-12-16T02:00:00Z')
  ownFile.last_message = { sender_id: 'me', content: '', attachment_url: '/bao-cao.pdf', attachment_name: 'bao-cao.pdf', attachment_type: 'application/pdf' }
  assert.equal(roomLastMessagePreview(ownFile, 'me'), 'Bạn: [Tệp] bao-cao.pdf')
})

test('presence keeps recent during grace then shows last active age', () => {
  const now = Date.parse('2026-12-16T03:00:00Z')
  const recent = { status: 'recent', last_seen_at: '2026-12-16T02:57:00Z', grace_seconds: 300 }
  assert.equal(presenceStatusOf(recent, now), 'recent')
  assert.equal(presenceLabel(recent, now), 'Vừa mới hoạt động')

  const expired = { status: 'recent', last_seen_at: '2026-12-16T02:40:00Z', grace_seconds: 300 }
  assert.equal(presenceStatusOf(expired, now), 'offline')
  assert.equal(presenceLabel(expired, now), 'Hoạt động 20 phút trước')
  assert.equal(presenceLabel({ status: 'online', connected: true }, now), 'Đang trực tuyến')
})
