import test from 'node:test'
import assert from 'node:assert/strict'
import { mergeFetchedMessages, chatHistoryViewState } from '../src/pages/chatMessageState.js'

test('mergeFetchedMessages deduplicates by id and keeps chronological order', () => {
  const fetched = [
    { id: 102, room_id: 5, content: 'Hai', created_at: '2026-12-17T08:02:00Z' },
    { id: 101, room_id: 5, content: 'Một', created_at: '2026-12-17T08:01:00Z' },
  ]
  const current = [
    { id: 101, room_id: 5, content: 'Một (cũ)', created_at: '2026-12-17T08:01:00Z' },
    { id: 'temp-1', room_id: 5, content: 'Đang gửi...', created_at: '2026-12-17T08:03:00Z' },
    { id: 999, room_id: 99, content: 'Phòng khác', created_at: '2026-12-17T08:00:00Z' },
  ]
  const merged = mergeFetchedMessages(fetched, current, 5)
  assert.deepEqual(merged.map(m => m.id), [101, 102, 'temp-1'])
  assert.equal(merged[0].content, 'Một')
})

test('chatHistoryViewState covers none, loading, empty, messages, error states', () => {
  assert.equal(chatHistoryViewState({ activeRoomId: null, loadedRoomId: null, loading: false, error: '', messageCount: 0 }), 'none')
  assert.equal(chatHistoryViewState({ activeRoomId: 1, loadedRoomId: null, loading: true, error: '', messageCount: 0 }), 'loading')
  assert.equal(chatHistoryViewState({ activeRoomId: 1, loadedRoomId: 1, loading: false, error: '', messageCount: 0 }), 'empty')
  assert.equal(chatHistoryViewState({ activeRoomId: 1, loadedRoomId: 1, loading: false, error: '', messageCount: 3 }), 'messages')
  assert.equal(chatHistoryViewState({ activeRoomId: 1, loadedRoomId: null, loading: false, error: 'Mất kết nối', messageCount: 0 }), 'error')
  assert.equal(chatHistoryViewState({ activeRoomId: 1, loadedRoomId: null, loading: false, error: 'Mất kết nối', messageCount: 2 }), 'error-with-messages')
})
