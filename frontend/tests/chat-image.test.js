import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  isCompressibleChatImage,
  planChatImageCompression,
  chatThumbUrl,
  CHAT_IMAGE_MAX_EDGE,
} from '../src/utils/chatImage.js'

test('ảnh 2.8MB chụp điện thoại được thu về cạnh dài 1920', () => {
  const plan = planChatImageCompression({ width: 4032, height: 3024, size: 2.8 * 1024 * 1024 })
  assert.equal(Math.max(plan.width, plan.height), CHAT_IMAGE_MAX_EDGE)
  assert.equal(plan.resized, true)
  // Giữ tỉ lệ khung hình
  assert.ok(Math.abs(plan.width / plan.height - 4032 / 3024) < 0.01)
})

test('ảnh nhỏ sẵn giữ nguyên, không nén lại', () => {
  assert.equal(planChatImageCompression({ width: 1280, height: 960, size: 200 * 1024 }), null)
})

test('ảnh nhẹ nhưng cạnh quá dài vẫn thu nhỏ để hiển thị nhanh', () => {
  const plan = planChatImageCompression({ width: 6000, height: 1000, size: 300 * 1024 })
  assert.equal(plan.width, CHAT_IMAGE_MAX_EDGE)
})

test('chỉ nén JPG/PNG/WebP, không đụng GIF/tài liệu/tin thoại', () => {
  assert.equal(isCompressibleChatImage({ type: 'image/jpeg', name: 'a.jpg' }), true)
  assert.equal(isCompressibleChatImage({ type: 'image/png', name: 'a.png' }), true)
  assert.equal(isCompressibleChatImage({ type: 'image/gif', name: 'a.gif' }), false)
  assert.equal(isCompressibleChatImage({ type: 'application/pdf', name: 'a.pdf' }), false)
  assert.equal(isCompressibleChatImage({ type: 'audio/webm', name: 'a.webm' }), false)
  assert.equal(isCompressibleChatImage({ type: '', name: 'IMG_1.JPG' }), true)
})

test('thumbnail URL gắn vào signed URL, không phá chữ ký', () => {
  const signed = '/api/chat/uploads/abc.jpg?expires=123&signature=xyz'
  assert.equal(chatThumbUrl(signed), `${signed}&thumb=720`)
  assert.equal(chatThumbUrl('https://example.com/a.jpg'), 'https://example.com/a.jpg')
  assert.equal(chatThumbUrl(''), '')
})
