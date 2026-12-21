// Xin quyền Micro/Camera cho cuộc gọi Chat (WebRTC).
// Gọi thoại CHỈ xin Micro; gọi video xin Micro + Camera.
// Trên APK Android, getUserMedia đi qua WebView onPermissionRequest của
// Capacitor: nó xin runtime RECORD_AUDIO (+ MODIFY_AUDIO_SETTINGS) cho
// AUDIO_CAPTURE và CAMERA cho VIDEO_CAPTURE — cả ba quyền phải khai báo
// trong AndroidManifest, thiếu một quyền Android từ chối ngay không hiện
// hộp xin quyền (lỗi "Permission denied" 1.0.166).

const CALL_AUDIO_CONSTRAINTS = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
  channelCount: 1,
  sampleRate: 48000,
}

export const VIDEO_QUALITY_PRESETS = {
  low: {
    id: 'low',
    label: 'Thấp (Tiết kiệm 4G)',
    resolution: '320×240 (240p)',
    width: 320,
    maxWidth: 480,
    height: 240,
    maxHeight: 360,
    fps: 15,
    videoBitrate: 250000,
    audioBitrate: 40000,
    bitrateLabel: '250 kbps',
    desc: 'Phù hợp mạng 4G yếu, máy cấu hình thấp, tiết kiệm dữ liệu di động.',
  },
  medium: {
    id: 'medium',
    label: 'Trung bình (Mặc định)',
    resolution: '640×480 (480p)',
    width: 640,
    maxWidth: 854,
    height: 480,
    maxHeight: 540,
    fps: 24,
    videoBitrate: 600000,
    audioBitrate: 56000,
    bitrateLabel: '600 kbps',
    desc: 'Cân bằng độ nét & độ mượt, tối ưu cho nhiều người gọi đồng thời.',
  },
  high: {
    id: 'high',
    label: 'Cao (HD sắc nét)',
    resolution: '1280×720 (720p HD)',
    width: 1280,
    maxWidth: 1280,
    height: 720,
    maxHeight: 720,
    fps: 30,
    videoBitrate: 1400000,
    audioBitrate: 64000,
    bitrateLabel: '1.4 Mbps',
    desc: 'Hình ảnh sắc nét HD, khuyên dùng khi cả 2 máy có Wi-Fi mạnh.',
  },
}

const LOCAL_VIDEO_QUALITY_KEY = 'gf_chat_video_quality'
const SERVER_VIDEO_QUALITY_KEY = 'gf_chat_server_video_quality'

export function getLocalVideoQuality() {
  try {
    const v = globalThis.localStorage?.getItem?.(LOCAL_VIDEO_QUALITY_KEY) || 'auto'
    return v === 'auto' || VIDEO_QUALITY_PRESETS[v] ? v : 'auto'
  } catch {
    return 'auto'
  }
}

export function saveLocalVideoQuality(quality) {
  const val = quality === 'auto' || VIDEO_QUALITY_PRESETS[quality] ? quality : 'auto'
  try { globalThis.localStorage?.setItem?.(LOCAL_VIDEO_QUALITY_KEY, val) } catch { /* noop */ }
  return val
}

export function getServerVideoQuality() {
  try {
    const v = globalThis.localStorage?.getItem?.(SERVER_VIDEO_QUALITY_KEY) || 'medium'
    return VIDEO_QUALITY_PRESETS[v] ? v : 'medium'
  } catch {
    return 'medium'
  }
}

export function setServerVideoQualityCache(quality) {
  const val = VIDEO_QUALITY_PRESETS[quality] ? quality : 'medium'
  try { globalThis.localStorage?.setItem?.(SERVER_VIDEO_QUALITY_KEY, val) } catch { /* noop */ }
  return val
}

export function getEffectiveVideoQuality(overrideQuality = null) {
  if (overrideQuality && VIDEO_QUALITY_PRESETS[overrideQuality]) {
    return VIDEO_QUALITY_PRESETS[overrideQuality]
  }
  const local = getLocalVideoQuality()
  if (local !== 'auto' && VIDEO_QUALITY_PRESETS[local]) {
    return VIDEO_QUALITY_PRESETS[local]
  }
  return VIDEO_QUALITY_PRESETS[getServerVideoQuality()] || VIDEO_QUALITY_PRESETS.medium
}

export function callMediaConstraints(callType, overrideQuality = null) {
  if (callType !== 'video') {
    return { audio: CALL_AUDIO_CONSTRAINTS, video: false }
  }
  const q = getEffectiveVideoQuality(overrideQuality)
  return {
    audio: CALL_AUDIO_CONSTRAINTS,
    video: {
      width: { ideal: q.width, max: q.maxWidth },
      height: { ideal: q.height, max: q.maxHeight },
      frameRate: { ideal: q.fps, max: q.fps },
      facingMode: 'user',
    },
  }
}

export async function applyCallBitrateCaps(pc, overrideQuality = null) {
  if (!pc?.getSenders) return
  const q = getEffectiveVideoQuality(overrideQuality)
  for (const sender of pc.getSenders()) {
    const kind = sender.track?.kind
    if (!kind || typeof sender.getParameters !== 'function') continue
    try {
      const params = sender.getParameters()
      if (!params.encodings || !params.encodings.length) params.encodings = [{}]
      if (kind === 'video') {
        params.encodings[0].maxBitrate = q.videoBitrate
        params.encodings[0].maxFramerate = q.fps
      } else if (kind === 'audio') {
        params.encodings[0].maxBitrate = q.audioBitrate
      }
      await sender.setParameters(params)
    } catch { /* Một số trình duyệt không cho chỉnh params trước khi đàm phán */ }
  }
}

export function callMediaErrorMessage(callType, err) {
  const devices = callType === 'video' ? 'Micro và Camera' : 'Micro'
  const name = err?.name || ''
  const raw = String(err?.message || '')
  if (name === 'NotAllowedError' || name === 'SecurityError' || /permission denied|not allowed/i.test(raw)) {
    return callType === 'video'
      ? 'Chưa được cấp quyền Micro và Camera. Vào Cài đặt ứng dụng → GoldenFarm → Quyền → bật Micro và Camera, rồi gọi lại.'
      : 'Chưa được cấp quyền Micro. Vào Cài đặt ứng dụng → GoldenFarm → Quyền → Micro → Cho phép, rồi gọi lại.'
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError' || name === 'DevicesNotFoundError') {
    return `Không tìm thấy ${devices} trên thiết bị này.`
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return `${devices} đang được ứng dụng khác sử dụng. Đóng ứng dụng đó rồi gọi lại.`
  }
  if (name === 'AbortError') {
    return `Không bật được ${devices}. Thử gọi lại sau ít giây.`
  }
  return `Không thể bật ${devices}. Kiểm tra quyền trong Cài đặt ứng dụng → GoldenFarm → Quyền, rồi gọi lại.`
}

export async function acquireCallMedia(callType, mediaDevices = globalThis.navigator?.mediaDevices) {
  if (!mediaDevices?.getUserMedia) {
    throw new Error('Thiết bị/trình duyệt chưa hỗ trợ bật Micro/Camera cho cuộc gọi (cần kết nối HTTPS).')
  }
  try {
    return await mediaDevices.getUserMedia(callMediaConstraints(callType))
  } catch (err) {
    // Fallback nếu camera điện thoại không hỗ trợ chính xác độ phân giải/FPS của preset
    if (callType === 'video' && (err?.name === 'OverconstrainedError' || err?.name === 'ConstraintNotSatisfiedError')) {
      try {
        return await mediaDevices.getUserMedia({ audio: CALL_AUDIO_CONSTRAINTS, video: { facingMode: 'user' } })
      } catch (fallbackErr) {
        throw new Error(callMediaErrorMessage(callType, fallbackErr))
      }
    }
    throw new Error(callMediaErrorMessage(callType, err))
  }
}

// Ưu tiên Opus cho audio (codec thoại chuẩn WebRTC, mọi WebView Android đều
// giải mã được). Không có setCodecPreferences thì bỏ qua, SDP mặc định vẫn
// đặt Opus đầu danh sách.
export function preferOpusAudio(pc) {
  try {
    if (!pc?.getTransceivers || !globalThis.RTCRtpReceiver?.getCapabilities) return
    const caps = RTCRtpReceiver.getCapabilities('audio')
    if (!caps?.codecs?.length) return
    const opus = caps.codecs.filter(c => /opus/i.test(c.mimeType || ''))
    if (!opus.length) return
    const rest = caps.codecs.filter(c => !/opus/i.test(c.mimeType || ''))
    for (const tr of pc.getTransceivers()) {
      if (tr.sender?.track?.kind === 'audio' && tr.setCodecPreferences) {
        tr.setCodecPreferences([...opus, ...rest])
      }
    }
  } catch { /* codec mặc định vẫn dùng được */ }
}


// Ưu tiên H.264 (thường có encoder/decoder phần cứng trên Android, mát máy
// và ít pin hơn VP8) khi cả hai phía hỗ trợ; VP8/VP9/AV1 vẫn ở sau làm
// fallback đàm phán. Codec phụ RTX/RED/ULPFEC giữ cuối danh sách để SDP
// vẫn hợp lệ trên WebView cũ. Không có setCodecPreferences thì bỏ qua.
export function preferH264Video(pc) {
  try {
    if (!pc?.getTransceivers || !globalThis.RTCRtpReceiver?.getCapabilities) return false
    const caps = RTCRtpReceiver.getCapabilities('video')
    if (!caps?.codecs?.length) return false
    const rank = (codec) => {
      const mime = String(codec?.mimeType || '').toLowerCase()
      if (mime === 'video/h264') return 0
      if (mime === 'video/vp8') return 1
      if (mime === 'video/vp9') return 2
      if (mime === 'video/av1') return 3
      return 4 // rtx/red/ulpfec/flexfec...
    }
    const ordered = [...caps.codecs].sort((a, b) => rank(a) - rank(b))
    if (!ordered.some(c => rank(c) === 0)) return false
    let applied = false
    for (const tr of pc.getTransceivers()) {
      if (tr.sender?.track?.kind === 'video' && tr.setCodecPreferences) {
        tr.setCodecPreferences(ordered)
        applied = true
      }
    }
    return applied
  } catch { return false }
}

// Bật lại camera sau khi đã stop() track cũ (tắt cảm biến thật). Chỉ xin
// video, không xin lại micro để không làm gián đoạn tiếng đang gọi.
export async function acquireCallCamera(mediaDevices = globalThis.navigator?.mediaDevices) {
  if (!mediaDevices?.getUserMedia) throw new Error('Thiết bị chưa hỗ trợ bật lại Camera.')
  try {
    const stream = await mediaDevices.getUserMedia({
      audio: false,
      video: callMediaConstraints('video').video,
    })
    const track = stream.getVideoTracks()[0]
    if (!track) throw new Error('Không bật được Camera.')
    return track
  } catch (err) {
    if (err?.name === 'OverconstrainedError' || err?.name === 'ConstraintNotSatisfiedError') {
      const stream = await mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'user' } })
      const track = stream.getVideoTracks()[0]
      if (track) return track
    }
    throw new Error(callMediaErrorMessage('video', err))
  }
}

// Wake-lock màn hình trong cuộc gọi dài. Trình duyệt/WebView có thể tự
// thả lock khi tab ẩn; caller gọi lại khi visibilitychange -> visible.
export async function acquireCallWakeLock() {
  try {
    if (!globalThis.navigator?.wakeLock?.request || globalThis.document?.hidden) return null
    return await navigator.wakeLock.request('screen')
  } catch { return null }
}

export async function releaseCallWakeLock(lock) {
  try { await lock?.release?.() } catch { /* noop */ }
}

// ── Module âm thanh cuộc gọi dùng chung (chuẩn, xem docs/CALL_AUDIO.md) ──
// Android WebView không tự mở Bluetooth SCO cho WebRTC và phát tiếng qua
// loa thoại rất nhỏ nếu không đặt MODE_IN_COMMUNICATION. Plugin native
// CallAudio (APK) định tuyến cả mic + loa theo route:
//   'auto'      ưu tiên tai nghe Bluetooth, không có thì loa ngoài
//   'bluetooth' tai nghe Bluetooth (SCO/BLE), mất kết nối tự về loa ngoài
//   'speaker'   loa ngoài
//   'earpiece'  loa thoại áp tai
// setNativeCallAudio trả Promise<state|null>; state.route là đường THẬT
// đang dùng, state.bluetoothAvailable cho biết có tai nghe hay không.
// Web/PWA không có plugin thì trả null, trình duyệt tự định tuyến.
export const CALL_AUDIO_ROUTES = ['auto', 'bluetooth', 'speaker', 'earpiece']

export function callAudioRouteLabel(route) {
  if (route === 'bluetooth') return 'Tai nghe Bluetooth'
  if (route === 'earpiece') return 'Loa thoại'
  return 'Loa ngoài'
}

// Nút Loa bấm vòng: Bluetooth -> Loa ngoài -> Loa thoại -> Bluetooth…
// Không có tai nghe thì chỉ vòng Loa ngoài <-> Loa thoại.
export function nextCallAudioRoute(current, bluetoothAvailable) {
  if (current === 'bluetooth') return 'speaker'
  if (current === 'speaker') return 'earpiece'
  return bluetoothAvailable ? 'bluetooth' : 'speaker'
}

function callAudioPlugin() {
  try {
    return globalThis.Capacitor?.Plugins?.CallAudio || null
  } catch {
    return null
  }
}

export async function setNativeCallAudio(on, route = 'auto') {
  const plugin = callAudioPlugin()
  if (!plugin?.setCallAudio) return null
  // Tương thích ngược: boolean speaker cũ -> route tương ứng.
  const normalized = typeof route === 'boolean'
    ? (route ? 'speaker' : 'earpiece')
    : (CALL_AUDIO_ROUTES.includes(route) ? route : 'auto')
  try {
    return await plugin.setCallAudio({ on: !!on, route: normalized })
  } catch {
    return null
  }
}

// Nghe native báo đổi đường thật (tai nghe cắm/rút giữa cuộc gọi).
// Trả hàm gỡ listener; web/PWA trả hàm rỗng.
export function addNativeCallAudioListener(callback) {
  const plugin = callAudioPlugin()
  if (!plugin?.addListener) return () => {}
  let handle = null
  try {
    const pending = plugin.addListener('routeChanged', callback)
    if (pending && typeof pending.then === 'function') {
      pending.then(h => { handle = h }).catch(() => {})
    } else {
      handle = pending
    }
  } catch { /* không phải APK */ }
  return () => {
    try { handle?.remove?.() } catch { /* noop */ }
  }
}

// Quyền hiển thị cuộc gọi toàn màn hình (Android 14+ có thể phải cấp tay
// trong Cài đặt). Trả true nếu đã cấp/không cần; web/PWA trả true.
export async function checkFullScreenIntent() {
  const plugin = callAudioPlugin()
  if (!plugin?.checkFullScreenIntent) return true
  try {
    const state = await plugin.checkFullScreenIntent()
    return state?.granted !== false
  } catch {
    return true
  }
}

export async function openFullScreenIntentSettings() {
  const plugin = callAudioPlugin()
  try { await plugin?.openFullScreenIntentSettings?.() } catch { /* noop */ }
}

// ── Thích ứng chất lượng video theo mạng thật (go-live opt) ──
// Preset là TRẦN chất lượng; khi mạng yếu (băng thông khả dụng thấp,
// mất gói, RTT cao) tự hạ bitrate + độ phân giải gửi để giữ tiếng và
// hình không giật/đóng băng, mạng tốt trở lại thì nâng dần về trần.
// Chỉ chỉnh khi lệch >15% để tránh dao động liên tục.
let lastAdaptedBitrate = 0
export async function adaptCallVideoBitrate(pc, { availableKbps = 0, lossPct = 0, rttMs = 0 } = {}) {
  if (!pc?.getSenders) return
  const cap = getEffectiveVideoQuality().videoBitrate
  let target = cap
  if (availableKbps > 0) target = Math.min(target, Math.round(availableKbps * 1000 * 0.85))
  if (lossPct > 8) target = Math.min(target, Math.round(cap * 0.45))
  else if (lossPct > 3) target = Math.min(target, Math.round(cap * 0.7))
  if (rttMs > 450) target = Math.min(target, Math.round(cap * 0.55))
  target = Math.max(120000, Math.min(cap, target))
  if (lastAdaptedBitrate && Math.abs(target - lastAdaptedBitrate) / lastAdaptedBitrate < 0.15) return
  for (const sender of pc.getSenders()) {
    if (sender.track?.kind !== 'video' || typeof sender.getParameters !== 'function') continue
    try {
      const params = sender.getParameters()
      if (!params.encodings?.length) params.encodings = [{}]
      params.degradationPreference = 'balanced'
      params.encodings[0].maxBitrate = target
      params.encodings[0].scaleResolutionDownBy = target < 300000 ? 2 : target < 500000 ? 1.5 : 1
      await sender.setParameters(params)
      lastAdaptedBitrate = target
    } catch { /* WebView cũ không cho chỉnh — giữ trần preset */ }
  }
}
