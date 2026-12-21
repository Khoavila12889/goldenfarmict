// Hệ thống âm thanh thông báo & nhạc chuông cuộc gọi tùy chỉnh cho Module Chat
// Hỗ trợ bộ âm thanh chuẩn (Web Audio API, không phụ thuộc file ngoài) + tải lên file âm thanh riêng (.mp3/.wav/.ogg)

import { apiUrl, getAppChatSounds } from './api'
import { setServerVideoQualityCache } from '../components/callMedia'

const SETTINGS_KEY = 'gf_chat_sound_settings'
const CUSTOM_MSG_KEY = 'gf_chat_custom_msg_sound'
const CUSTOM_RING_KEY = 'gf_chat_custom_ring_sound'
const SERVER_SOUNDS_KEY = 'gf_chat_server_default_sounds'

const DEFAULT_MSG_MP3_URL = '/sounds/message-default.mp3'
const DEFAULT_RING_MP3_URL = '/sounds/ringtone-default.mp3'

function loadServerSoundUrls() {
  try {
    const raw = JSON.parse(localStorage.getItem(SERVER_SOUNDS_KEY) || '{}')
    return raw && typeof raw === 'object' ? raw : {}
  } catch {
    return {}
  }
}

export async function syncServerDefaultSounds() {
  try {
    const res = await getAppChatSounds()
    const data = res?.data?.data || {}
    const next = {
      message: data.message?.custom && data.message?.url ? apiUrl(data.message.url) : '',
      ringtone: data.ringtone?.custom && data.ringtone?.url ? apiUrl(data.ringtone.url) : '',
      video_quality: data.video_quality || 'medium',
    }
    setServerVideoQualityCache(next.video_quality)
    try { localStorage.setItem(SERVER_SOUNDS_KEY, JSON.stringify(next)) } catch { /* noop */ }
    return next
  } catch {
    return loadServerSoundUrls()
  }
}

export function getEffectiveDefaultSoundUrl(kind) {
  const srv = loadServerSoundUrls()
  if (kind === 'ringtone' || kind === 'call') {
    return srv.ringtone || DEFAULT_RING_MP3_URL
  }
  return srv.message || DEFAULT_MSG_MP3_URL
}

export const MESSAGE_SOUND_PRESETS = [
  { id: 'mp3_default', label: 'GoldenFarm mặc định (.mp3)' },
  { id: 'chime', label: 'Chuông nhẹ' },
  { id: 'pop', label: 'Bong bóng nhanh' },
  { id: 'ding', label: 'Ting trong trẻo' },
  { id: 'double', label: 'Kép 2 nhịp' },
  { id: 'custom', label: 'Âm thanh tự tải lên' },
  { id: 'none', label: 'Tắt âm thông báo' },
]

export const RINGTONE_PRESETS = [
  { id: 'mp3_default', label: 'Nhạc chuông GoldenFarm (.mp3)' },
  { id: 'classic', label: 'Chuông điện thoại' },
  { id: 'melody', label: 'Giai điệu êm dịu' },
  { id: 'urgent', label: 'Nhịp nhanh rõ ràng' },
  { id: 'zen', label: 'Chuông trầm ấm' },
  { id: 'custom', label: 'Nhạc chuông tự tải lên' },
  { id: 'none', label: 'Tắt nhạc chuông' },
]

export const DEFAULT_SOUND_SETTINGS = {
  msgEnabled: true,
  msgPreset: 'mp3_default',
  msgCustomName: '',
  callEnabled: true,
  callPreset: 'mp3_default',
  callCustomName: '',
  volume: 0.75,
}

export function loadChatSoundSettings() {
  try {
    const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}')
    return { ...DEFAULT_SOUND_SETTINGS, ...(raw && typeof raw === 'object' ? raw : {}) }
  } catch {
    return { ...DEFAULT_SOUND_SETTINGS }
  }
}

export function saveChatSoundSettings(next) {
  const merged = { ...DEFAULT_SOUND_SETTINGS, ...next }
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(merged))
  } catch { /* quota */ }
  return merged
}

export function getCustomAudioData(kind) {
  try {
    return localStorage.getItem(kind === 'call' ? CUSTOM_RING_KEY : CUSTOM_MSG_KEY) || ''
  } catch {
    return ''
  }
}

export function saveCustomAudioData(kind, dataUrl, fileName) {
  const key = kind === 'call' ? CUSTOM_RING_KEY : CUSTOM_MSG_KEY
  localStorage.setItem(key, dataUrl)
  const cur = loadChatSoundSettings()
  if (kind === 'call') {
    return saveChatSoundSettings({ ...cur, callPreset: 'custom', callCustomName: fileName || 'Nhạc chuông riêng', callEnabled: true })
  }
  return saveChatSoundSettings({ ...cur, msgPreset: 'custom', msgCustomName: fileName || 'Âm thông báo riêng', msgEnabled: true })
}

export function clearCustomAudioData(kind) {
  try {
    localStorage.removeItem(kind === 'call' ? CUSTOM_RING_KEY : CUSTOM_MSG_KEY)
  } catch { /* noop */ }
  const cur = loadChatSoundSettings()
  if (kind === 'call') {
    return saveChatSoundSettings({ ...cur, callPreset: cur.callPreset === 'custom' ? 'mp3_default' : cur.callPreset, callCustomName: '' })
  }
  return saveChatSoundSettings({ ...cur, msgPreset: cur.msgPreset === 'custom' ? 'mp3_default' : cur.msgPreset, msgCustomName: '' })
}

function playToneNotes(notes, volume = 0.75) {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext
    if (!AudioCtx) return () => {}
    const ctx = new AudioCtx()
    const now = ctx.currentTime
    const gainScale = Math.max(0.05, Math.min(1, Number(volume || 0.75))) * 0.16
    let maxEnd = 0
    for (const [freq, startOff, dur, type = 'sine'] of notes) {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = type
      osc.frequency.setValueAtTime(freq, now + startOff)
      gain.gain.setValueAtTime(0.001, now + startOff)
      gain.gain.linearRampToValueAtTime(gainScale, now + startOff + 0.015)
      gain.gain.exponentialRampToValueAtTime(0.0008, now + startOff + dur)
      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start(now + startOff)
      osc.stop(now + startOff + dur + 0.02)
      maxEnd = Math.max(maxEnd, startOff + dur + 0.06)
    }
    const closeTimer = setTimeout(() => {
      try { ctx.close() } catch { /* noop */ }
    }, Math.ceil(maxEnd * 1000) + 120)
    return () => {
      clearTimeout(closeTimer)
      try { ctx.close() } catch { /* noop */ }
    }
  } catch {
    return () => {}
  }
}

let lastMsgPlayAt = 0

export function playMessageSound(overridePreset = null, overrideVolume = null, force = false) {
  const cfg = loadChatSoundSettings()
  if (!force && !cfg.msgEnabled) return () => {}
  const preset = overridePreset || cfg.msgPreset
  if (!preset || preset === 'none') return () => {}
  const now = Date.now()
  if (!force && now - lastMsgPlayAt < 1200) return () => {}
  lastMsgPlayAt = now

  const vol = overrideVolume != null ? overrideVolume : cfg.volume
  if (preset === 'mp3_default') {
    try {
      const audio = new Audio(getEffectiveDefaultSoundUrl('message'))
      audio.volume = Math.max(0.05, Math.min(1, Number(vol || 0.75)))
      const p = audio.play()
      if (p && typeof p.catch === 'function') {
        p.catch(() => playToneNotes([[880, 0, 0.14], [1174.66, 0.11, 0.22]], vol))
      }
      return () => { try { audio.pause(); audio.currentTime = 0 } catch { /* noop */ } }
    } catch { /* fallback below */ }
  }
  if (preset === 'custom') {
    const dataUrl = getCustomAudioData('msg')
    if (dataUrl) {
      try {
        const audio = new Audio(dataUrl)
        audio.volume = Math.max(0.05, Math.min(1, Number(vol || 0.75)))
        audio.play().catch(() => {})
        return () => { try { audio.pause(); audio.currentTime = 0 } catch { /* noop */ } }
      } catch { /* fallback below */ }
    }
  }

  const patterns = {
    chime: [[880, 0, 0.14], [1174.66, 0.11, 0.22]],
    pop: [[520, 0, 0.08, 'triangle'], [780, 0.05, 0.1, 'sine']],
    ding: [[1318.5, 0, 0.28, 'sine']],
    double: [[740, 0, 0.1], [740, 0.14, 0.12]],
  }
  return playToneNotes(patterns[preset] || patterns.chime, vol)
}

export function startCallRingtone(mode = 'incoming', overridePreset = null, overrideVolume = null) {
  const cfg = loadChatSoundSettings()
  const vol = overrideVolume != null ? overrideVolume : cfg.volume

  if (mode === 'calling') {
    // Âm chờ gọi đi nhẹ nhàng
    let stopped = false
    const tick = () => {
      if (stopped) return
      playToneNotes([[440, 0, 0.45, 'sine']], Math.min(0.5, vol))
    }
    tick()
    const timer = setInterval(tick, 2400)
    return () => { stopped = true; clearInterval(timer) }
  }

  if (!overridePreset && !cfg.callEnabled) return () => {}
  const preset = overridePreset || cfg.callPreset
  if (!preset || preset === 'none') return () => {}

  if (preset === 'mp3_default') {
    try {
      const audio = new Audio(getEffectiveDefaultSoundUrl('ringtone'))
      audio.loop = true
      audio.volume = Math.max(0.05, Math.min(1, Number(vol || 0.75)))
      audio.play().catch(() => {})
      return () => { try { audio.pause(); audio.currentTime = 0 } catch { /* noop */ } }
    } catch { /* fallback below */ }
  }

  if (preset === 'custom') {
    const dataUrl = getCustomAudioData('call')
    if (dataUrl) {
      try {
        const audio = new Audio(dataUrl)
        audio.loop = true
        audio.volume = Math.max(0.05, Math.min(1, Number(vol || 0.75)))
        audio.play().catch(() => {})
        return () => { try { audio.pause(); audio.currentTime = 0 } catch { /* noop */ } }
      } catch { /* fallback below */ }
    }
  }

  const patterns = {
    classic: { interval: 1700, notes: [[523.25, 0, 0.22], [659.25, 0.24, 0.24], [523.25, 0.52, 0.22], [659.25, 0.76, 0.26]] },
    melody: { interval: 2000, notes: [[523.25, 0, 0.18], [659.25, 0.18, 0.18], [783.99, 0.36, 0.24], [1046.5, 0.62, 0.35]] },
    urgent: { interval: 1100, notes: [[880, 0, 0.14, 'triangle'], [987.77, 0.16, 0.14, 'triangle'], [880, 0.34, 0.14, 'triangle']] },
    zen: { interval: 2200, notes: [[392, 0, 0.45, 'sine'], [523.25, 0.4, 0.55, 'sine']] },
  }
  const chosen = patterns[preset] || patterns.classic
  let stopped = false
  let stopLast = () => {}
  const ring = () => {
    if (stopped) return
    stopLast = playToneNotes(chosen.notes, vol)
  }
  ring()
  const timer = setInterval(ring, chosen.interval)
  return () => {
    stopped = true
    clearInterval(timer)
    stopLast()
  }
}
