import React, { useEffect, useRef, useState } from 'react'
import {
  Volume2, VolumeX, Bell, PhoneIncoming, Upload, Trash2, Play, Square, X, Check, RotateCcw, Video,
} from 'lucide-react'
import {
  VIDEO_QUALITY_PRESETS,
  getLocalVideoQuality,
  saveLocalVideoQuality,
  getServerVideoQuality,
} from './callMedia'
import {
  MESSAGE_SOUND_PRESETS,
  RINGTONE_PRESETS,
  DEFAULT_SOUND_SETTINGS,
  loadChatSoundSettings,
  saveChatSoundSettings,
  saveCustomAudioData,
  clearCustomAudioData,
  getCustomAudioData,
  playMessageSound,
  startCallRingtone,
} from '../services/chatSounds'

const MAX_MSG_AUDIO_BYTES = 1.5 * 1024 * 1024
const MAX_RING_AUDIO_BYTES = 2 * 1024 * 1024

export default function ChatSoundSettingsModal({ open, onClose }) {
  const [settings, setSettings] = useState(() => loadChatSoundSettings())
  const [videoQuality, setVideoQuality] = useState(() => getLocalVideoQuality())
  const serverVideoQuality = getServerVideoQuality()
  const [hasCustomMsg, setHasCustomMsg] = useState(() => !!getCustomAudioData('msg'))
  const [hasCustomCall, setHasCustomCall] = useState(() => !!getCustomAudioData('call'))
  const [previewing, setPreviewing] = useState(null) // 'msg' | 'call' | null
  const [error, setError] = useState('')
  const [savedToast, setSavedToast] = useState('')

  const stopPreviewRef = useRef(null)
  const msgFileRef = useRef(null)
  const callFileRef = useRef(null)

  const stopPreview = () => {
    if (stopPreviewRef.current) {
      try { stopPreviewRef.current() } catch { /* noop */ }
      stopPreviewRef.current = null
    }
    setPreviewing(null)
  }

  useEffect(() => {
    if (open) {
      setSettings(loadChatSoundSettings())
      setVideoQuality(getLocalVideoQuality())
      setHasCustomMsg(!!getCustomAudioData('msg'))
      setHasCustomCall(!!getCustomAudioData('call'))
      setError('')
      setSavedToast('')
    } else {
      stopPreview()
    }
    return () => stopPreview()
  }, [open])

  useEffect(() => {
    if (!open) return undefined
    const onKey = (e) => {
      if (e.key === 'Escape') onClose?.()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open) return null

  const flashSaved = (label = 'Đã lưu cài đặt âm thanh') => {
    setSavedToast(label)
    setTimeout(() => setSavedToast(prev => (prev === label ? '' : prev)), 2200)
  }

  const updateSettings = (patch, toastMsg) => {
    setError('')
    const next = saveChatSoundSettings({ ...settings, ...patch })
    setSettings(next)
    if (toastMsg) flashSaved(toastMsg)
  }

  const handlePreviewMsg = () => {
    setError('')
    if (previewing === 'msg') {
      stopPreview()
      return
    }
    stopPreview()
    if (settings.msgPreset === 'none') {
      setError('Đang chọn chế độ tắt âm thông báo.')
      return
    }
    if (settings.msgPreset === 'custom' && !getCustomAudioData('msg')) {
      setError('Chưa có file âm thanh tự tải lên cho tin nhắn.')
      return
    }
    setPreviewing('msg')
    const stop = playMessageSound(settings.msgPreset, settings.volume, true)
    const timer = setTimeout(() => {
      setPreviewing(prev => (prev === 'msg' ? null : prev))
    }, 2500)
    stopPreviewRef.current = () => {
      clearTimeout(timer)
      stop?.()
    }
  }

  const handlePreviewCall = () => {
    setError('')
    if (previewing === 'call') {
      stopPreview()
      return
    }
    stopPreview()
    if (settings.callPreset === 'none') {
      setError('Đang chọn chế độ tắt nhạc chuông.')
      return
    }
    if (settings.callPreset === 'custom' && !getCustomAudioData('call')) {
      setError('Chưa có file nhạc chuông tự tải lên.')
      return
    }
    setPreviewing('call')
    const stop = startCallRingtone('incoming', settings.callPreset, settings.volume)
    stopPreviewRef.current = () => {
      stop?.()
    }
  }

  const handleUploadAudio = (kind, event) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setError('')

    const maxBytes = kind === 'call' ? MAX_RING_AUDIO_BYTES : MAX_MSG_AUDIO_BYTES
    const maxMbLabel = kind === 'call' ? '2MB' : '1.5MB'
    if (file.size > maxBytes) {
      setError(`File âm thanh quá lớn (${(file.size / 1024 / 1024).toFixed(2)}MB). Vui lòng chọn file nhỏ hơn ${maxMbLabel}.`)
      return
    }
    if (file.type && !file.type.startsWith('audio/')) {
      setError('Vui lòng chọn định dạng âm thanh hợp lệ (.mp3, .wav, .ogg, .m4a).')
      return
    }

    const reader = new FileReader()
    reader.onload = () => {
      try {
        const dataUrl = String(reader.result || '')
        if (!dataUrl.startsWith('data:audio/')) {
          setError('Không thể đọc dữ liệu file âm thanh này.')
          return
        }
        const next = saveCustomAudioData(kind, dataUrl, file.name)
        setSettings(next)
        if (kind === 'call') setHasCustomCall(true)
        else setHasCustomMsg(true)
        stopPreview()
        flashSaved(kind === 'call' ? 'Đã lưu nhạc chuông riêng' : 'Đã lưu âm thông báo riêng')
      } catch (err) {
        if (err?.name === 'QuotaExceededError') {
          setError('Bộ nhớ trình duyệt không đủ để lưu file này. Hãy chọn file nhẹ hơn (dưới 800KB).')
        } else {
          setError('Lưu file âm thanh thất bại. Vui lòng thử lại.')
        }
      }
    }
    reader.onerror = () => setError('Không thể đọc file từ thiết bị.')
    reader.readAsDataURL(file)
  }

  const handleClearCustom = (kind) => {
    stopPreview()
    const next = clearCustomAudioData(kind)
    setSettings(next)
    if (kind === 'call') setHasCustomCall(false)
    else setHasCustomMsg(false)
    flashSaved(kind === 'call' ? 'Đã xoá nhạc chuông riêng' : 'Đã xoá âm thông báo riêng')
  }

  const handleResetDefault = () => {
    stopPreview()
    clearCustomAudioData('msg')
    clearCustomAudioData('call')
    const next = saveChatSoundSettings(DEFAULT_SOUND_SETTINGS)
    setSettings(next)
    setVideoQuality(saveLocalVideoQuality('auto'))
    setHasCustomMsg(false)
    setHasCustomCall(false)
    setError('')
    flashSaved('Đã khôi phục cài đặt mặc định')
  }

  const volumePct = Math.round((settings.volume ?? 0.75) * 100)

  return (
    <>
      <div className="chat-modal-overlay" onClick={onClose} />
      <div
        className="chat-modal chat-sound-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="chat-sound-modal-title"
      >
        <div className="chat-modal-header">
          <div>
            <div className="chat-modal-title" id="chat-sound-modal-title">
              <Volume2 size={17} /> Cài đặt âm thanh &amp; nhạc chuông
            </div>
            <div className="chat-modal-sub">
              Tuỳ chỉnh âm báo tin nhắn và nhạc chuông cuộc gọi trên thiết bị này
            </div>
          </div>
          <button type="button" className="chat-icon-btn" onClick={onClose} aria-label="Đóng">
            <X size={18} />
          </button>
        </div>

        <div className="chat-modal-body chat-sound-body">
          {error && <div className="chat-sound-alert is-error">{error}</div>}
          {savedToast && !error && (
            <div className="chat-sound-alert is-success">
              <Check size={14} /> {savedToast}
            </div>
          )}

          {/* Âm lượng chung */}
          <div className="chat-sound-card">
            <div className="chat-sound-row">
              <div className="chat-sound-label">
                {volumePct === 0 ? <VolumeX size={16} /> : <Volume2 size={16} />}
                <span>Âm lượng chung</span>
              </div>
              <span className="chat-sound-badge">{volumePct}%</span>
            </div>
            <input
              type="range"
              min="10"
              max="100"
              step="5"
              value={volumePct}
              aria-label="Âm lượng chung"
              className="chat-sound-slider"
              onChange={(e) => updateSettings({ volume: Number(e.target.value) / 100 })}
            />
          </div>

          {/* Âm thông báo tin nhắn */}
          <div className="chat-sound-card">
            <div className="chat-sound-row">
              <div className="chat-sound-label">
                <Bell size={16} />
                <div>
                  <div className="chat-sound-title">Âm thông báo tin nhắn</div>
                  <div className="chat-sound-desc">Phát khi có tin nhắn mới từ đồng nghiệp</div>
                </div>
              </div>
              <label className="chat-sound-switch">
                <input
                  type="checkbox"
                  checked={!!settings.msgEnabled}
                  onChange={(e) => updateSettings({ msgEnabled: e.target.checked })}
                />
                <span className="chat-sound-switch-slider" />
              </label>
            </div>

            <div className="chat-sound-controls">
              <select
                className="chat-sound-select"
                aria-label="Chọn âm thông báo tin nhắn"
                value={settings.msgPreset}
                disabled={!settings.msgEnabled}
                onChange={(e) => {
                  stopPreview()
                  updateSettings({ msgPreset: e.target.value }, 'Đã đổi âm thông báo tin nhắn')
                }}
              >
                {MESSAGE_SOUND_PRESETS.map(p => (
                  <option key={p.id} value={p.id} disabled={p.id === 'custom' && !hasCustomMsg}>
                    {p.label}{p.id === 'custom' && settings.msgCustomName ? ` (${settings.msgCustomName})` : ''}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className={`chat-sound-preview-btn${previewing === 'msg' ? ' is-playing' : ''}`}
                disabled={!settings.msgEnabled || settings.msgPreset === 'none'}
                onClick={handlePreviewMsg}
              >
                {previewing === 'msg' ? <><Square size={14} /> Dừng</> : <><Play size={14} /> Nghe thử</>}
              </button>
            </div>

            <div className="chat-sound-upload-row">
              <input
                ref={msgFileRef}
                type="file"
                accept="audio/mpeg,audio/mp3,audio/wav,audio/ogg,audio/mp4,audio/x-m4a,audio/*"
                style={{ display: 'none' }}
                onChange={(e) => handleUploadAudio('msg', e)}
              />
              <button
                type="button"
                className="chat-sound-upload-btn"
                onClick={() => msgFileRef.current?.click()}
              >
                <Upload size={14} /> {hasCustomMsg ? 'Đổi file âm báo (.mp3/.wav)' : 'Tải lên âm báo riêng (.mp3/.wav)'}
              </button>
              {hasCustomMsg && (
                <button
                  type="button"
                  className="chat-sound-clear-btn"
                  title="Xoá file âm báo riêng"
                  aria-label="Xoá file âm báo riêng"
                  onClick={() => handleClearCustom('msg')}
                >
                  <Trash2 size={14} />
                </button>
              )}
            </div>
            {hasCustomMsg && settings.msgCustomName && (
              <div className="chat-sound-file-chip">File hiện tại: {settings.msgCustomName}</div>
            )}
          </div>

          {/* Nhạc chuông cuộc gọi */}
          <div className="chat-sound-card">
            <div className="chat-sound-row">
              <div className="chat-sound-label">
                <PhoneIncoming size={16} />
                <div>
                  <div className="chat-sound-title">Nhạc chuông cuộc gọi đến</div>
                  <div className="chat-sound-desc">Phát khi có cuộc gọi thoại hoặc video đến</div>
                </div>
              </div>
              <label className="chat-sound-switch">
                <input
                  type="checkbox"
                  checked={!!settings.callEnabled}
                  onChange={(e) => {
                    stopPreview()
                    updateSettings({ callEnabled: e.target.checked })
                  }}
                />
                <span className="chat-sound-switch-slider" />
              </label>
            </div>

            <div className="chat-sound-controls">
              <select
                className="chat-sound-select"
                aria-label="Chọn nhạc chuông cuộc gọi"
                value={settings.callPreset}
                disabled={!settings.callEnabled}
                onChange={(e) => {
                  stopPreview()
                  updateSettings({ callPreset: e.target.value }, 'Đã đổi nhạc chuông cuộc gọi')
                }}
              >
                {RINGTONE_PRESETS.map(p => (
                  <option key={p.id} value={p.id} disabled={p.id === 'custom' && !hasCustomCall}>
                    {p.label}{p.id === 'custom' && settings.callCustomName ? ` (${settings.callCustomName})` : ''}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className={`chat-sound-preview-btn${previewing === 'call' ? ' is-playing' : ''}`}
                disabled={!settings.callEnabled || settings.callPreset === 'none'}
                onClick={handlePreviewCall}
              >
                {previewing === 'call' ? <><Square size={14} /> Dừng</> : <><Play size={14} /> Nghe thử</>}
              </button>
            </div>

            <div className="chat-sound-upload-row">
              <input
                ref={callFileRef}
                type="file"
                accept="audio/mpeg,audio/mp3,audio/wav,audio/ogg,audio/mp4,audio/x-m4a,audio/*"
                style={{ display: 'none' }}
                onChange={(e) => handleUploadAudio('call', e)}
              />
              <button
                type="button"
                className="chat-sound-upload-btn"
                onClick={() => callFileRef.current?.click()}
              >
                <Upload size={14} /> {hasCustomCall ? 'Đổi nhạc chuông riêng (.mp3/.wav)' : 'Tải lên nhạc chuông riêng (.mp3/.wav)'}
              </button>
              {hasCustomCall && (
                <button
                  type="button"
                  className="chat-sound-clear-btn"
                  title="Xoá nhạc chuông riêng"
                  aria-label="Xoá nhạc chuông riêng"
                  onClick={() => handleClearCustom('call')}
                >
                  <Trash2 size={14} />
                </button>
              )}
            </div>
            {hasCustomCall && settings.callCustomName && (
              <div className="chat-sound-file-chip">File hiện tại: {settings.callCustomName}</div>
            )}
          </div>

          {/* Chất lượng gọi Video */}
          <div className="chat-sound-card">
            <div className="chat-sound-row">
              <div className="chat-sound-label">
                <Video size={16} />
                <div>
                  <div className="chat-sound-title">Chất lượng gọi Video</div>
                  <div className="chat-sound-desc">
                    {videoQuality === 'auto'
                      ? `Theo mặc định công ty: ${VIDEO_QUALITY_PRESETS[serverVideoQuality]?.resolution} · ${VIDEO_QUALITY_PRESETS[serverVideoQuality]?.fps}fps`
                      : `${VIDEO_QUALITY_PRESETS[videoQuality]?.resolution} · ${VIDEO_QUALITY_PRESETS[videoQuality]?.fps}fps · ${VIDEO_QUALITY_PRESETS[videoQuality]?.bitrateLabel}`}
                  </div>
                </div>
              </div>
            </div>
            <select
              className="chat-sound-select"
              aria-label="Chọn chất lượng gọi Video"
              value={videoQuality}
              onChange={(e) => {
                const nextQ = saveLocalVideoQuality(e.target.value)
                setVideoQuality(nextQ)
                flashSaved('Đã lưu chất lượng gọi Video')
              }}
            >
              <option value="auto">
                Theo mặc định công ty ({VIDEO_QUALITY_PRESETS[serverVideoQuality]?.label} — {VIDEO_QUALITY_PRESETS[serverVideoQuality]?.resolution})
              </option>
              {Object.values(VIDEO_QUALITY_PRESETS).map(p => (
                <option key={p.id} value={p.id}>
                  {p.label} — {p.resolution} · {p.fps}fps ({p.bitrateLabel})
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="chat-modal-footer chat-sound-footer">
          <button type="button" className="chat-btn-secondary" onClick={handleResetDefault}>
            <RotateCcw size={14} /> Mặc định
          </button>
          <button type="button" className="chat-btn-primary" onClick={onClose}>
            Xong
          </button>
        </div>
      </div>
    </>
  )
}
