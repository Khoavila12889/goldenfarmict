import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const source = readFileSync(new URL('../src/pages/AdminSettings.jsx', import.meta.url), 'utf8')

test('video quality settings render once inside ChatSoundsPanel with state and handler', () => {
  const marker = 'Chất lượng gọi Video mặc định (toàn hệ thống)'
  assert.equal(source.split(marker).length - 1, 1)
  assert.ok(source.indexOf('function ChatSoundsPanel()') < source.indexOf(marker))
  assert.ok(source.indexOf('const [videoQuality, setVideoQuality]') < source.indexOf(marker))
  assert.ok(source.indexOf('const onSelectVideoQuality') < source.indexOf(marker))

  const loginPanel = source.slice(
    source.indexOf('function LoginBackgroundPanel()'),
    source.indexOf('// ─── Tab: Âm thanh'),
  )
  assert.doesNotMatch(loginPanel, /videoQuality|onSelectVideoQuality/)
})
