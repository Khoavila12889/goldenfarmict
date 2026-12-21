// Nén ảnh Chat trước khi upload + URL thumbnail nhẹ cho ảnh đã gửi.
// Logic chuẩn (go-live): cạnh dài tối đa 1920px, WebP q0.82 (JPEG q0.85 nếu
// WebView không hỗ trợ WebP), mục tiêu <= ~600KB. Ảnh nhỏ sẵn thì giữ nguyên
// file gốc; GIF/ảnh động và file không phải ảnh không đụng vào; PNG trong
// suốt chuyển WebP để giữ alpha, không bao giờ ép JPEG làm mất trong suốt.

export const CHAT_IMAGE_MAX_EDGE = 1920
export const CHAT_IMAGE_SKIP_BYTES = 350 * 1024
export const CHAT_IMAGE_TARGET_BYTES = 600 * 1024

const COMPRESSIBLE = new Set(['image/jpeg', 'image/png', 'image/webp'])

export function isCompressibleChatImage(file) {
  if (!file) return false
  const type = (file.type || '').toLowerCase()
  if (COMPRESSIBLE.has(type)) return true
  // Một số WebView trả type rỗng cho ảnh chụp/chọn từ thư viện.
  const ext = (file.name || '').split('.').pop()?.toLowerCase()
  return !type && ['jpg', 'jpeg', 'png', 'webp'].includes(ext)
}

// Kế hoạch nén thuần (test được): trả null khi không cần nén.
export function planChatImageCompression({ width, height, size }) {
  if (!width || !height) return null
  const longEdge = Math.max(width, height)
  if (size <= CHAT_IMAGE_SKIP_BYTES && longEdge <= CHAT_IMAGE_MAX_EDGE) return null
  const scale = Math.min(1, CHAT_IMAGE_MAX_EDGE / longEdge)
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
    resized: scale < 1,
  }
}

// URL thumbnail nhẹ do backend sinh/cache (ảnh cũ 2.8MB chỉ tải ~vài chục KB
// trong bong bóng chat; bấm Xem ảnh mới tải bản đủ nét).
export function chatThumbUrl(signedUrl, width = 720) {
  if (!signedUrl || !signedUrl.includes('/api/chat/uploads/')) return signedUrl
  const sep = signedUrl.includes('?') ? '&' : '?'
  return `${signedUrl}${sep}thumb=${width}`
}

async function decodeImage(file) {
  if (typeof createImageBitmap === 'function') {
    try {
      // from-image: tôn trọng EXIF orientation của ảnh chụp điện thoại.
      return await createImageBitmap(file, { imageOrientation: 'from-image' })
    } catch (_) { /* rơi xuống <img> */ }
  }
  const url = URL.createObjectURL(file)
  try {
    const img = new Image()
    img.decoding = 'async'
    await new Promise((resolve, reject) => {
      img.onload = resolve
      img.onerror = reject
      img.src = url
    })
    return img
  } finally {
    // Không revoke ngay nếu trả <img> đang dùng src; revoke sau khi vẽ xong
    // do caller xử lý qua bitmap.close?.() — <img> không có close nên giữ URL
    // tới khi GC trang; URL blob nhỏ, chấp nhận được.
  }
}

function canvasToBlob(canvas, type, quality) {
  return new Promise(resolve => canvas.toBlob(resolve, type, quality))
}

function hasTransparency(ctx, width, height) {
  try {
    const stepX = Math.max(1, Math.floor(width / 64))
    const stepY = Math.max(1, Math.floor(height / 64))
    const data = ctx.getImageData(0, 0, width, height).data
    for (let y = 0; y < height; y += stepY) {
      for (let x = 0; x < width; x += stepX) {
        if (data[(y * width + x) * 4 + 3] < 250) return true
      }
    }
  } catch (_) { /* canvas tainted: coi như có alpha để an toàn */ return true }
  return false
}

function renamedFile(blob, originalName, ext) {
  const base = (originalName || 'anh').replace(/\.[^.]+$/, '') || 'anh'
  return new File([blob], `${base}.${ext}`, { type: blob.type, lastModified: Date.now() })
}

/**
 * Nén một ảnh Chat. Trả về { file, compressed, originalSize, size }.
 * onProgress(percent) nội bộ — UI không hiện chữ nén, nén chạy nền im lặng.
 * Mọi lỗi decode/nén đều trả file gốc — không bao giờ chặn gửi ảnh.
 */
export async function compressChatImage(file, onProgress) {
  const originalSize = file?.size || 0
  const keep = { file, compressed: false, originalSize, size: originalSize }
  if (!isCompressibleChatImage(file)) return keep
  // Ảnh rất nhỏ: giữ nguyên, khỏi decode tốn pin.
  if (originalSize <= 120 * 1024) return keep

  try {
    onProgress?.(10)
    const bitmap = await decodeImage(file)
    const srcW = bitmap.width || bitmap.naturalWidth
    const srcH = bitmap.height || bitmap.naturalHeight
    const plan = planChatImageCompression({ width: srcW, height: srcH, size: originalSize })
    if (!plan) { bitmap.close?.(); return keep }

    let { width, height } = plan
    let blob = null
    // Vòng lặp hạ dần: q0.82 -> q0.72 -> thu cạnh 1600 q0.72 nếu vẫn nặng.
    const attempts = [
      { edge: CHAT_IMAGE_MAX_EDGE, quality: 0.82 },
      { edge: CHAT_IMAGE_MAX_EDGE, quality: 0.72 },
      { edge: 1600, quality: 0.72 },
    ]
    for (let i = 0; i < attempts.length; i += 1) {
      const { edge, quality } = attempts[i]
      const scale = Math.min(1, edge / Math.max(srcW, srcH))
      width = Math.max(1, Math.round(srcW * scale))
      height = Math.max(1, Math.round(srcH * scale))
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d')
      ctx.imageSmoothingEnabled = true
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(bitmap, 0, 0, width, height)

      const transparent = (file.type || '').toLowerCase() === 'image/png' && hasTransparency(ctx, width, height)
      onProgress?.(35 + i * 20)
      // Ưu tiên WebP (nhẹ hơn JPEG ~25-35%, giữ alpha). WebView cũ không hỗ
      // trợ sẽ trả PNG từ toBlob — nhận diện qua blob.type rồi fallback JPEG,
      // trừ ảnh trong suốt thì giữ PNG/WebP, không ép JPEG.
      blob = await canvasToBlob(canvas, 'image/webp', quality)
      if (!blob || blob.type !== 'image/webp') {
        blob = transparent
          ? await canvasToBlob(canvas, 'image/png')
          : await canvasToBlob(canvas, 'image/jpeg', Math.min(0.92, quality + 0.03))
      }
      if (!blob) break
      if (blob.size <= CHAT_IMAGE_TARGET_BYTES || i === attempts.length - 1) break
      // Ảnh trong suốt PNG thường không nhẹ thêm khi hạ quality; dừng sớm.
      if (blob.type === 'image/png') break
    }
    bitmap.close?.()
    onProgress?.(90)
    if (!blob || blob.size >= originalSize) return keep
    const ext = blob.type === 'image/webp' ? 'webp' : blob.type === 'image/png' ? 'png' : 'jpg'
    const out = renamedFile(blob, file.name, ext)
    onProgress?.(100)
    return { file: out, compressed: true, originalSize, size: out.size, width, height }
  } catch (_) {
    return keep
  }
}
