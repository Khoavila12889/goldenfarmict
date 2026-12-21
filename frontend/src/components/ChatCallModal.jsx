import React, { useEffect, useRef, useState } from 'react'
import { Phone, PhoneOff, Video, VideoOff, Mic, MicOff, PhoneIncoming, Volume2, Bluetooth, Ear } from 'lucide-react'
import { setNativeCallAudio, addNativeCallAudioListener, callAudioRouteLabel, nextCallAudioRoute, adaptCallVideoBitrate } from './callMedia'
import { postChatCallLog } from '../services/api'
import { startCallRingtone } from '../services/chatSounds'

function detectCallPlatform() {
  if (typeof window === 'undefined') return 'unknown'
  if (window.Capacitor?.isNativePlatform?.()) return `cap-${window.Capacitor.getPlatform?.() || 'native'}`
  return /Android|iPhone|iPad/i.test(navigator.userAgent || '') ? 'mobile-web' : 'desktop-web'
}

export function logCallEvent(callId, roomId, stage, detail = '', metrics = null) {
  const payload = {
    call_id: String(callId || ''),
    room_id: String(roomId || ''),
    stage: String(stage || ''),
    detail: String(detail || ''),
    platform: detectCallPlatform(),
  }
  if (metrics && typeof metrics === 'object') {
    payload.metrics = metrics
  }
  void postChatCallLog(payload)
}

const ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
  { urls: 'stun:stun3.l.google.com:19302' },
  // TURN (nếu cấu hình VITE_TURN_URL lúc build): đường relay khi NAT/firewall
  // chặn P2P — nguyên nhân mất tiếng/rớt cuộc gọi giữa hai mạng khác nhau.
  ...(import.meta.env?.VITE_TURN_URL ? [{
    urls: import.meta.env.VITE_TURN_URL,
    username: import.meta.env.VITE_TURN_USER || '',
    credential: import.meta.env.VITE_TURN_PASS || '',
  }] : []),
]

function fmtDuration(sec) {
  const m = Math.floor(sec / 60)
  const s = sec % 60
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

export function optimizeAudioSdp(sdp) {
  if (!sdp || typeof sdp !== 'string') return sdp
  // Opus HD Voice 48kHz Mono + In-Band FEC (chống giật khi rớt gói, không dùng DTX gây cụt tiếng,
  // stereo=0 giúp bộ khử vọng AEC phần cứng hoạt động chính xác nhất)
  return sdp.replace(
    /(a=fmtp:\d+\s+minptime=10;useinbandfec=1)(?!;maxaveragebitrate)/g,
    '$1;stereo=0;sprop-stereo=0;maxaveragebitrate=56000;maxplaybackrate=48000',
  )
}

export function createPeerConnection({ iceServers, onIceCandidate, onRemoteStream, onConnectionState, onIceState }) {
  const servers = Array.isArray(iceServers) && iceServers.length ? iceServers : ICE_SERVERS
  const pc = new RTCPeerConnection({ iceServers: servers, iceCandidatePoolSize: 4 })
  // Gom mọi track xa (audio + video) vào MỘT MediaStream bền: ontrack bắn
  // riêng từng track, lấy e.streams[0] từng lần có thể ghi đè stream chỉ có
  // video lên stream có audio (hoặc ngược lại) làm mất tiếng.
  const remoteStream = new MediaStream()
  pc.onicecandidate = e => {
    if (e.candidate) {
      onIceCandidate?.(typeof e.candidate.toJSON === 'function' ? e.candidate.toJSON() : e.candidate)
    }
  }
  pc.ontrack = e => {
    const tracks = [e.track, ...(e.streams?.[0]?.getTracks?.() || [])].filter(Boolean)
    for (const track of tracks) {
      if (!remoteStream.getTracks().some(t => t.id === track.id)) {
        remoteStream.addTrack(track)
      }
    }
    // Giảm jitter buffer trễ/giật tiếng trên Wi-Fi & 4G
    try {
      if (e.receiver && e.track?.kind === 'audio' && 'playoutDelayHint' in e.receiver) {
        e.receiver.playoutDelayHint = 0.06
      }
    } catch { /* noop */ }
    // Stream mới mỗi lần thêm track để effect gắn srcObject chạy lại,
    // audio element nhận track tiếng vừa tới.
    onRemoteStream?.(new MediaStream(remoteStream.getTracks()))
  }
  pc.onconnectionstatechange = () => {
    onConnectionState?.(pc.connectionState)
  }
  pc.oniceconnectionstatechange = () => {
    onIceState?.(pc.iceConnectionState)
    onConnectionState?.(pc.iceConnectionState)
  }
  return pc
}

export default function ChatCallModal({
  callState,
  pcRef,
  localStream,
  remoteStream,
  muted,
  camOff,
  onAccept,
  onReject,
  onEnd,
  onToggleMute,
  onToggleCam,
}) {
  const localVideoRef = useRef(null)
  const remoteVideoRef = useRef(null)
  const remoteAudioRef = useRef(null)
  const [elapsed, setElapsed] = useState(0)
  // Đường âm thanh: mặc định 'auto' (tai nghe Bluetooth nếu có, không thì
  // loa ngoài). audioRoute là đường THẬT native báo về để nhãn nút đúng.
  const [requestedRoute, setRequestedRoute] = useState('auto')
  const [audioRoute, setAudioRoute] = useState('speaker')
  const [bluetoothAvailable, setBluetoothAvailable] = useState(false)
  // Chưa có frame video xa thật thì KHÔNG hiện thẻ <video> trống: WebView
  // Android vẽ icon Play khổng lồ lên video chưa có stream. Hiện avatar/
  // tên/Đang kết nối, video chỉ lộ diện khi đã playing.
  const [audioBlocked, setAudioBlocked] = useState(false)
  const [remoteVideoReady, setRemoteVideoReady] = useState(false)
  const [localVideoReady, setLocalVideoReady] = useState(false)

  // Thống kê ICE/bitrate chỉ ghi log nội bộ (media_stats), không hiện UI.
  useEffect(() => {
    if (!callState || (callState.status !== 'connected' && callState.status !== 'connecting')) {
      return undefined
    }
    let prevTs = 0
    let prevAudioTx = 0
    let prevAudioRx = 0
    let prevVideoTx = 0
    let prevVideoRx = 0

    const poll = async () => {
      const pc = pcRef?.current
      if (!pc?.getStats) return
      try {
        const stats = await pc.getStats()
        const codecs = new Map()
        stats.forEach(rep => {
          if (rep.type === 'codec') codecs.set(rep.id, rep)
        })

        let audioRxBytes = 0
        let audioTxBytes = 0
        let videoRxBytes = 0
        let videoTxBytes = 0
        let audioCodec = ''
        let audioSampleRate = 0
        let audioChannels = 0
        let audioJitterMs = 0
        let audioPacketsLost = 0
        let audioLevelPct = 0
        let videoCodec = ''
        let videoClockRate = 0
        let videoWidth = 0
        let videoHeight = 0
        let videoFps = 0
        let videoPacketsLost = 0
        let rttMs = 0
        let availableKbps = 0
        let videoLossPct = 0

        stats.forEach(rep => {
          if (rep.type === 'inbound-rtp' && rep.kind === 'audio') {
            audioRxBytes += Number(rep.bytesReceived || 0)
            audioPacketsLost += Number(rep.packetsLost || 0)
            if (typeof rep.jitter === 'number') audioJitterMs = Math.max(audioJitterMs, Math.round(rep.jitter * 1000))
            if (typeof rep.audioLevel === 'number') audioLevelPct = Math.max(audioLevelPct, Math.round(rep.audioLevel * 100))
            const c = codecs.get(rep.codecId)
            if (c) {
              audioCodec = (c.mimeType || '').replace(/^audio\//i, '') || audioCodec
              audioSampleRate = Number(c.clockRate || 0) || audioSampleRate
              audioChannels = Number(c.channels || 0) || audioChannels
            }
          }
          if (rep.type === 'outbound-rtp' && rep.kind === 'audio') {
            audioTxBytes += Number(rep.bytesSent || 0)
            const c = codecs.get(rep.codecId)
            if (c) {
              audioCodec = audioCodec || (c.mimeType || '').replace(/^audio\//i, '')
              audioSampleRate = audioSampleRate || Number(c.clockRate || 0)
              audioChannels = audioChannels || Number(c.channels || 0)
            }
          }
          if (rep.type === 'media-source' && rep.kind === 'audio' && typeof rep.audioLevel === 'number') {
            audioLevelPct = Math.max(audioLevelPct, Math.round(rep.audioLevel * 100))
          }
          if (rep.type === 'inbound-rtp' && rep.kind === 'video') {
            videoRxBytes += Number(rep.bytesReceived || 0)
            videoPacketsLost += Number(rep.packetsLost || 0)
            if (rep.frameWidth) videoWidth = Number(rep.frameWidth)
            if (rep.frameHeight) videoHeight = Number(rep.frameHeight)
            if (typeof rep.framesPerSecond === 'number') videoFps = Math.round(rep.framesPerSecond)
            const c = codecs.get(rep.codecId)
            if (c) {
              videoCodec = (c.mimeType || '').replace(/^video\//i, '') || videoCodec
              videoClockRate = Number(c.clockRate || 0) || videoClockRate
            }
          }
          if (rep.type === 'outbound-rtp' && rep.kind === 'video') {
            videoTxBytes += Number(rep.bytesSent || 0)
            if (!videoWidth && rep.frameWidth) videoWidth = Number(rep.frameWidth)
            if (!videoHeight && rep.frameHeight) videoHeight = Number(rep.frameHeight)
            if (!videoFps && typeof rep.framesPerSecond === 'number') videoFps = Math.round(rep.framesPerSecond)
            const c = codecs.get(rep.codecId)
            if (c) {
              videoCodec = videoCodec || (c.mimeType || '').replace(/^video\//i, '')
              videoClockRate = videoClockRate || Number(c.clockRate || 0)
            }
          }
          if (rep.type === 'candidate-pair' && (rep.nominated || rep.state === 'succeeded')) {
            if (typeof rep.currentRoundTripTime === 'number') rttMs = Math.round(rep.currentRoundTripTime * 1000)
            if (typeof rep.availableOutgoingBitrate === 'number') availableKbps = Math.round(rep.availableOutgoingBitrate / 1000)
          }
          if (rep.type === 'remote-inbound-rtp' && rep.kind === 'video' && typeof rep.fractionLost === 'number') {
            videoLossPct = Math.max(videoLossPct, Math.round(rep.fractionLost * 100))
          }
        })

        // Fallback lấy sampleRate / độ phân giải từ track settings nếu codec chưa báo
        const localAudioSettings = localStream?.getAudioTracks?.()[0]?.getSettings?.()
        if (!audioSampleRate && localAudioSettings?.sampleRate) {
          audioSampleRate = Number(localAudioSettings.sampleRate)
        }
        const localVideoSettings = localStream?.getVideoTracks?.()[0]?.getSettings?.()
        if (!videoWidth && localVideoSettings?.width) videoWidth = Number(localVideoSettings.width)
        if (!videoHeight && localVideoSettings?.height) videoHeight = Number(localVideoSettings.height)
        if (!videoFps && localVideoSettings?.frameRate) videoFps = Math.round(Number(localVideoSettings.frameRate))

        const now = Date.now()
        const dtSec = prevTs > 0 ? Math.max(0.5, (now - prevTs) / 1000) : 0
        const audioTxKbps = dtSec > 0 ? Math.max(0, Math.round(((audioTxBytes - prevAudioTx) * 8) / (dtSec * 1000))) : 0
        const audioRxKbps = dtSec > 0 ? Math.max(0, Math.round(((audioRxBytes - prevAudioRx) * 8) / (dtSec * 1000))) : 0
        const videoTxKbps = dtSec > 0 ? Math.max(0, Math.round(((videoTxBytes - prevVideoTx) * 8) / (dtSec * 1000))) : 0
        const videoRxKbps = dtSec > 0 ? Math.max(0, Math.round(((videoRxBytes - prevVideoRx) * 8) / (dtSec * 1000))) : 0
        prevTs = now
        prevAudioTx = audioTxBytes
        prevAudioRx = audioRxBytes
        prevVideoTx = videoTxBytes
        prevVideoRx = videoRxBytes

        const ice = pc.iceConnectionState || callState.iceState || 'checking'
        if (callState.callType === 'video' && callState.status === 'connected') {
          void adaptCallVideoBitrate(pc, { availableKbps, lossPct: videoLossPct, rttMs })
        }

        if (tick % 5 === 1) {
          const detail = [
            `call_type=${callState.callType || 'audio'}`,
            `ice=${ice}`,
            `audio=${audioCodec || 'opus'}@${audioSampleRate || 48000}Hz`,
            `audio_kbps=${audioTxKbps}/${audioRxKbps}`,
            `jitter=${audioJitterMs}ms`,
            `rtt=${rttMs}ms`,
            `a_loss=${audioPacketsLost}`,
            `a_lvl=${audioLevelPct}%`,
            callState.callType === 'video'
              ? `video=${videoCodec || 'vp8'}@${videoClockRate || 90000}Hz ${videoWidth}x${videoHeight}@${videoFps}fps v_kbps=${videoTxKbps}/${videoRxKbps} v_loss=${videoPacketsLost}`
              : 'video=off',
            `audioPaused=${remoteAudioRef.current?.paused ?? 'n/a'}`,
          ].join(' ')
          logCallEvent(callState.callId, callState.roomId, 'media_stats', detail, {
            call_type: callState.callType || 'audio',
            ice,
            audio_codec: audioCodec || 'opus',
            audio_sample_rate_hz: audioSampleRate || 48000,
            audio_channels: audioChannels || 1,
            audio_tx_kbps: audioTxKbps,
            audio_rx_kbps: audioRxKbps,
            audio_jitter_ms: audioJitterMs,
            audio_packets_lost: audioPacketsLost,
            audio_level_pct: audioLevelPct,
            video_codec: callState.callType === 'video' ? (videoCodec || 'vp8') : '',
            video_clock_rate_hz: callState.callType === 'video' ? (videoClockRate || 90000) : 0,
            video_width: videoWidth,
            video_height: videoHeight,
            video_fps: videoFps,
            video_tx_kbps: videoTxKbps,
            video_rx_kbps: videoRxKbps,
            video_packets_lost: videoPacketsLost,
            rtt_ms: rttMs,
          })
        }
      } catch { /* noop */ }
    }
    let tick = 0
    const run = () => { tick += 1; void poll() }
    run()
    const timer = setInterval(run, 3000)
    return () => clearInterval(timer)
  }, [callState?.status, callState?.callId, callState?.iceState, callState?.callType, pcRef, localStream])

  // Áp đường âm thanh native + nhận báo đổi đường thật (tai nghe cắm/rút).
  // Tiếng xa qua <audio> riêng và KHÔNG BAO GIỜ muted theo nút Loa: nút Loa
  // chỉ đổi nơi phát (Bluetooth/loa ngoài/loa thoại), không tắt tiếng.
  useEffect(() => {
    if (remoteAudioRef.current) {
      remoteAudioRef.current.muted = false
      remoteAudioRef.current.volume = 0.85
    }
    if (remoteVideoRef.current) remoteVideoRef.current.muted = true
    if (callState?.status === 'connected' || callState?.status === 'connecting') {
      let alive = true
      setNativeCallAudio(true, requestedRoute).then(state => {
        if (!alive || !state) return
        if (state.route) setAudioRoute(state.route)
        setBluetoothAvailable(!!state.bluetoothAvailable)
      })
      return () => { alive = false }
    }
    return undefined
  }, [requestedRoute, remoteStream, callState?.status])

  useEffect(() => addNativeCallAudioListener(state => {
    if (!state) return
    if (state.route) setAudioRoute(state.route)
    setBluetoothAvailable(!!state.bluetoothAvailable)
  }), [])

  // Cuộc gọi mới: về auto để tai nghe đang đeo được dùng ngay.
  useEffect(() => {
    setRequestedRoute('auto')
    setAudioRoute('speaker')
  }, [callState?.callId])

  // Ép phát tiếng xa: autoplay có thể bị WebView chặn nếu chưa có thao tác
  // chạm đúng lúc stream tới — chạy cả lúc connecting & connected để không trễ tiếng.
  useEffect(() => {
    if (!remoteStream) return undefined
    if (callState?.status !== 'connected' && callState?.status !== 'connecting') return undefined
    const tryPlay = () => {
      const el = remoteAudioRef.current
      if (!el) return
      if (el.srcObject !== remoteStream) {
        el.srcObject = remoteStream
      }
      el.muted = false
      el.volume = 0.85
      if (el.paused) {
        const p = el.play?.()
        if (p && typeof p.then === 'function') {
          p.then(() => setAudioBlocked(false)).catch(() => setAudioBlocked(true))
        }
      } else {
        setAudioBlocked(false)
      }
    }
    tryPlay()
    const timer = setInterval(tryPlay, 1000)
    return () => clearInterval(timer)
  }, [remoteStream, callState?.status])

  useEffect(() => { setLocalVideoReady(false) }, [localStream])
  useEffect(() => { setRemoteVideoReady(false) }, [remoteStream, callState?.callId])

  useEffect(() => {
    const el = localVideoRef.current
    if (el && localStream && el.srcObject !== localStream) {
      el.srcObject = localStream
      el.play?.().catch(() => {})
    }
  }, [localStream, callState?.status])

  useEffect(() => {
    const vEl = remoteVideoRef.current
    if (vEl && remoteStream && vEl.srcObject !== remoteStream) {
      vEl.muted = true
      vEl.srcObject = remoteStream
      vEl.play?.().catch(() => {})
    }
    const aEl = remoteAudioRef.current
    if (aEl && remoteStream && aEl.srcObject !== remoteStream) {
      aEl.muted = false
      aEl.volume = 0.85
      aEl.srcObject = remoteStream
      const p = aEl.play?.()
      if (p && typeof p.then === 'function') {
        p.then(() => setAudioBlocked(false)).catch(() => setAudioBlocked(true))
      }
    }
  }, [remoteStream, callState?.status])

  useEffect(() => {
    if (callState?.status !== 'connected') {
      setElapsed(0)
      return undefined
    }
    const start = callState.connectedAt || Date.now()
    const timer = setInterval(() => {
      setElapsed(Math.max(0, Math.floor((Date.now() - start) / 1000)))
    }, 1000)
    return () => clearInterval(timer)
  }, [callState?.status, callState?.connectedAt])

  useEffect(() => {
    if (!callState) return undefined
    if (callState.status === 'incoming') {
      // Android APK: native phát chuông riêng GoldenFarm (một nguồn duy
      // nhất, như WhatsApp). Web chỉ đổ chuông trên iOS/web/desktop.
      if (detectCallPlatform() === 'cap-android') return undefined
      return startCallRingtone('incoming')
    }
    if (callState.status === 'calling') return startCallRingtone('calling')
    return undefined
  }, [callState?.status])

  if (!callState) return null
  const isVideo = callState.callType === 'video'
  const isIncoming = callState.status === 'incoming'
  const isConnected = callState.status === 'connected'
  const peerLabel = callState.peerName || 'Thành viên'
  const avatarChar = peerLabel.trim().charAt(0).toUpperCase() || '?'

  const showVideoStage = isVideo && (isConnected || callState.status === 'connecting')
  const statusText = callState.reconnecting
    ? 'Mạng chập — đang nối lại…'
    : isIncoming
    ? (isVideo ? 'Cuộc gọi video đến' : 'Cuộc gọi thoại đến')
    : callState.status === 'calling'
      ? (callState.ringingNote || (isVideo ? 'Đang gọi video…' : 'Đang đổ chuông…'))
      : callState.status === 'connecting' || (isVideo && isConnected && !remoteVideoReady)
        ? 'Đang kết nối…'
        : `Đang trò chuyện · ${fmtDuration(elapsed)}`

  return (
    <div className={`chat-call-backdrop${isIncoming ? ' is-incoming' : ''}`} role="dialog" aria-modal="true" aria-label={isVideo ? 'Cuộc gọi video' : 'Cuộc gọi thoại'}>
      <div className={`chat-call-card${showVideoStage && remoteVideoReady ? ' is-video' : ''}`}>
        <audio ref={remoteAudioRef} autoPlay playsInline />
        {audioBlocked && callState.status === 'connected' && (
          <button
            type="button"
            className="chat-call-unblock"
            onClick={() => {
              const el = remoteAudioRef.current
              if (el) {
                el.muted = false
                el.volume = 1
                el.play?.().then(() => setAudioBlocked(false)).catch(() => {})
              }
              setNativeCallAudio(true, requestedRoute)
            }}
          >
            <Volume2 size={15} aria-hidden="true" /> Đang chặn tiếng — Chạm để bật âm thanh
          </button>
        )}

        {showVideoStage ? (
          <div className="chat-call-stage">
            <video
              ref={remoteVideoRef}
              className={`chat-call-remote-video${remoteVideoReady ? '' : ' not-ready'}`}
              autoPlay
              muted
              playsInline
              disablePictureInPicture
              onPlaying={() => setRemoteVideoReady(true)}
              onWaiting={() => setRemoteVideoReady(false)}
              onEmptied={() => setRemoteVideoReady(false)}
            />
            {!remoteVideoReady && (
              <div className="chat-call-connecting-overlay">
                <div className="chat-call-avatar-wrap ringing">
                  <span className="chat-call-ring ring-1" aria-hidden="true" />
                  <span className="chat-call-ring ring-2" aria-hidden="true" />
                  <span className="chat-call-ring ring-3" aria-hidden="true" />
                  <div className="chat-call-avatar">{avatarChar}</div>
                </div>
                <h3>{peerLabel}</h3>
                <p className="chat-call-status">Đang kết nối…</p>
              </div>
            )}
            <video
              ref={localVideoRef}
              className={`chat-call-local-video${camOff ? ' off' : ''}${localVideoReady ? '' : ' not-ready'}`}
              autoPlay
              muted
              playsInline
              disablePictureInPicture
              onPlaying={() => setLocalVideoReady(true)}
            />
            <div className="chat-call-stage-top">
              <strong>{peerLabel}</strong>
              <span className="chat-call-timer">{remoteVideoReady ? fmtDuration(elapsed) : 'Đang kết nối…'}</span>
            </div>
          </div>
        ) : (
          <div className="chat-call-voice-stage">
            <div className={`chat-call-avatar-wrap${isIncoming || callState.status === 'calling' ? ' ringing' : ''}`}>
              <span className="chat-call-ring ring-1" aria-hidden="true" />
              <span className="chat-call-ring ring-2" aria-hidden="true" />
              <span className="chat-call-ring ring-3" aria-hidden="true" />
              <div className="chat-call-avatar">{avatarChar}</div>
              {isIncoming && (
                <span className="chat-call-incoming-badge" aria-hidden="true">
                  {isVideo ? <Video size={26} /> : <PhoneIncoming size={26} />}
                </span>
              )}
            </div>
            <h3>{peerLabel}</h3>
            <p className="chat-call-status">{statusText}</p>
            {isVideo && localStream && !isIncoming && (
              <video
                ref={localVideoRef}
                className={`chat-call-preview-video${localVideoReady ? '' : ' not-ready'}`}
                autoPlay
                muted
                playsInline
                disablePictureInPicture
                onPlaying={() => setLocalVideoReady(true)}
              />
            )}
          </div>
        )}

        <div className={`chat-call-controls${isIncoming ? ' incoming' : ''}`}>
          {isIncoming ? (
            <>
              <button type="button" className="chat-call-btn reject" onClick={onReject} aria-label="Từ chối cuộc gọi" title="Từ chối cuộc gọi">
                <span className="chat-call-btn-icon"><PhoneOff size={32} /></span>
              </button>
              <button type="button" className="chat-call-btn accept" onClick={onAccept} aria-label="Nghe máy" title="Nghe máy">
                <span className="chat-call-btn-icon">
                  <span className="chat-call-accept-pulse" aria-hidden="true" />
                  {isVideo ? <Video size={32} /> : <Phone size={32} />}
                </span>
              </button>
            </>
          ) : (
            <>
              <button type="button" className={`chat-call-btn util${muted ? ' active' : ''}`} onClick={onToggleMute} aria-label={muted ? 'Bật micro' : 'Tắt micro'} title={muted ? 'Bật micro' : 'Tắt micro'} aria-pressed={!!muted}>
                <span className="chat-call-btn-icon">{muted ? <MicOff size={26} /> : <Mic size={26} />}</span>
              </button>
              {isVideo && (
                <button type="button" className={`chat-call-btn util${camOff ? ' active' : ''}`} onClick={onToggleCam} aria-label={camOff ? 'Bật camera' : 'Tắt camera'} title={camOff ? 'Bật camera' : 'Tắt camera'} aria-pressed={!!camOff}>
                  <span className="chat-call-btn-icon">{camOff ? <VideoOff size={26} /> : <Video size={26} />}</span>
                </button>
              )}
              <button type="button" className={`chat-call-btn util${audioRoute !== 'speaker' ? ' active' : ''}`} onClick={() => setRequestedRoute(nextCallAudioRoute(audioRoute, bluetoothAvailable))} aria-label={`Âm thanh: ${callAudioRouteLabel(audioRoute)}. Bấm để đổi`} title={callAudioRouteLabel(audioRoute)}>
                <span className="chat-call-btn-icon">{audioRoute === 'bluetooth' ? <Bluetooth size={26} /> : audioRoute === 'earpiece' ? <Ear size={26} /> : <Volume2 size={26} />}</span>
              </button>
              <button type="button" className="chat-call-btn reject" onClick={() => onEnd(elapsed)} aria-label="Kết thúc cuộc gọi" title="Kết thúc cuộc gọi">
                <span className="chat-call-btn-icon"><PhoneOff size={28} /></span>
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
