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

export function callMediaConstraints(callType) {
  return callType === 'video'
    ? {
        audio: CALL_AUDIO_CONSTRAINTS,
        video: {
          width: { ideal: 640, max: 854 },
          height: { ideal: 480, max: 480 },
          frameRate: { ideal: 24, max: 24 },
          facingMode: 'user',
        },
      }
    : { audio: CALL_AUDIO_CONSTRAINTS, video: false }
}

export async function applyCallBitrateCaps(pc) {
  if (!pc?.getSenders) return
  for (const sender of pc.getSenders()) {
    const kind = sender.track?.kind
    if (!kind || typeof sender.getParameters !== 'function') continue
    try {
      const params = sender.getParameters()
      if (!params.encodings || !params.encodings.length) params.encodings = [{}]
      if (kind === 'video') {
        params.encodings[0].maxBitrate = 650000 // ~650 Kbps cho 480p@24fps
        params.encodings[0].maxFramerate = 24
      } else if (kind === 'audio') {
        params.encodings[0].maxBitrate = 64000 // 64 Kbps HD Voice 48kHz, chống rè/ngắt tiếng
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
