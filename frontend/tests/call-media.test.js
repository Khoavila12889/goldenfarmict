import assert from 'node:assert/strict'
import { test } from 'node:test'
import { acquireCallMedia, callMediaConstraints, callMediaErrorMessage } from '../src/components/callMedia.js'

test('voice call requests microphone only with AEC/NS/AGC', () => {
  const c = callMediaConstraints('audio')
  assert.equal(c.video, false)
  assert.equal(c.audio.echoCancellation, true)
  assert.equal(c.audio.noiseSuppression, true)
  assert.equal(c.audio.autoGainControl, true)
  assert.equal(c.audio.sampleRate, 48000)
})

test('video call requests microphone and 480p/24fps camera', () => {
  const c = callMediaConstraints('video')
  assert.equal(c.audio.echoCancellation, true)
  assert.equal(c.video.facingMode, 'user')
  assert.equal(c.video.height.ideal, 480)
  assert.equal(c.video.frameRate.ideal, 24)
})

test('denied voice permission gives Vietnamese settings guidance, not raw error', async () => {
  const denied = Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' })
  await assert.rejects(
    acquireCallMedia('audio', { getUserMedia: async () => { throw denied } }),
    /Cài đặt ứng dụng → GoldenFarm → Quyền → Micro → Cho phép/,
  )
})

test('denied video permission mentions both Micro and Camera', () => {
  const msg = callMediaErrorMessage('video', Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' }))
  assert.match(msg, /Micro và Camera/)
  assert.doesNotMatch(msg, /Permission denied/)
})

test('acquire passes exact constraints through', async () => {
  let seen
  const stream = { id: 'stream' }
  const got = await acquireCallMedia('audio', { getUserMedia: async (c) => { seen = c; return stream } })
  assert.equal(got, stream)
  assert.deepEqual(seen, callMediaConstraints('audio'))
})
