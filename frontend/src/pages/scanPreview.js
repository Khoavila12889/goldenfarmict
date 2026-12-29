// Map the unit square to the four source corners. Keep previews local and
// bounded in size. The original image is retained for export and re-editing.
export function drawScanPreview(img, canvas, corners, page) {
  const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height
  const scale = Math.min(1, 2200 / Math.max(iw, ih))
  const src = document.createElement('canvas')
  const sw = src.width = Math.max(2, Math.round(iw * scale))
  const sh = src.height = Math.max(2, Math.round(ih * scale))
  const [a,b,c,d] = corners.map(p => ({ x: p.x * (sw - 1), y: p.y * (sh - 1) }))
  const dist = (u,v) => Math.hypot(u.x - v.x, u.y - v.y)
  const measuredW = Math.max(dist(a,b), dist(c,d))
  const measuredH = Math.max(dist(a,d), dist(b,c))
  const longSide = Math.min(1754, Math.max(2, Math.round(Math.max(measuredW,measuredH))))
  const shortSide = Math.max(2, Math.round(longSide * 210 / 297))
  const landscape = page.guide ? page.landscape : measuredW > measuredH
  const w = landscape ? longSide : shortSide
  const h = landscape ? shortSide : longSide
  const rot = page.rotation % 360
  canvas.width = rot % 180 ? h : w
  canvas.height = rot % 180 ? w : h
  const out = canvas.getContext('2d')
  const filter = page.enhance ? 'grayscale(35%) contrast(1.18) brightness(1.04)' : 'none'
  // Rectangular camera guide needs only one native canvas draw.
  if (a.x === d.x && b.x === c.x && a.y === b.y && c.y === d.y && b.x > a.x && d.y > a.y) {
    out.filter = filter
    out.translate(canvas.width / 2, canvas.height / 2)
    out.rotate(rot * Math.PI / 180)
    out.drawImage(img, corners[0].x*iw, corners[0].y*ih,
      (corners[1].x-corners[0].x)*iw, (corners[3].y-corners[0].y)*ih, -w/2, -h/2, w, h)
    return
  }
  const ctx = src.getContext('2d', { willReadFrequently: true })
  ctx.filter = filter
  ctx.drawImage(img, 0, 0, sw, sh)
  const pixels = ctx.getImageData(0, 0, sw, sh).data
  const dx = a.x - b.x + c.x - d.x, dy = a.y - b.y + c.y - d.y
  const det = (b.x-c.x)*(d.y-c.y) - (d.x-c.x)*(b.y-c.y)
  const g = (dx*(d.y-c.y) - dy*(d.x-c.x)) / det
  const k = (dy*(b.x-c.x) - dx*(b.y-c.y)) / det
  const result = out.createImageData(canvas.width, canvas.height)
  const output = result.data
  // Advance the projective coordinates and destination offset along each row.
  const stepX = ((1+g)*b.x - a.x)/(w-1), stepY = ((1+g)*b.y - a.y)/(w-1)
  const stepD = g/(w-1)
  const stride = rot === 90 ? h : rot === 180 ? -1 : rot === 270 ? -h : 1
  for (let y = 0; y < h; y++) {
    const v = y / (h - 1)
    const rowX = a.x + v*((1+k)*d.x - a.x), rowY = a.y + v*((1+k)*d.y - a.y)
    const rowD = 1 + k*v
    let index = rot === 90 ? h-1-y : rot === 180 ? w*h-1-y*w :
      rot === 270 ? (w-1)*h+y : y*w
    for (let x = 0; x < w; x++, index += stride) {
      const inv = 1 / (rowD + x*stepD)
      const sx = Math.min(sw-1, Math.max(0, (rowX + x*stepX)*inv))
      const sy = Math.min(sh-1, Math.max(0, (rowY + x*stepY)*inv))
      const ix = Math.min(sw-2, sx|0), iy = Math.min(sh-2, sy|0)
      const fx = sx-ix, fy = sy-iy, offset = (iy*sw+ix)*4
      for (let channel=0; channel<3; channel++) {
        const top = offset+channel, bottom = top+sw*4
        output[index*4+channel] = (pixels[top]*(1-fx)+pixels[top+4]*fx)*(1-fy)
          + (pixels[bottom]*(1-fx)+pixels[bottom+4]*fx)*fy
      }
      output[index*4+3] = 255
    }
  }
  out.putImageData(result, 0, 0)
}

// Handles 0–3 move one corner. Handles 4–7 slide a whole edge without
// changing its slope, stopping as soon as either endpoint hits the image.
export function moveScanHandle(points, handle, dx, dy) {
  const first = handle % 4
  const second = handle < 4 ? first : (first + 1) % 4
  const a = points[first], b = points[second]
  const limit = (v, p, q) => Math.max(-Math.min(p,q), Math.min(v, 1 - Math.max(p,q)))
  const x = handle === 4 || handle === 6 ? 0 : limit(dx, a.x, b.x)
  const y = handle === 5 || handle === 7 ? 0 : limit(dy, a.y, b.y)
  return points.map((pt,i) => i === first || i === second ? { x: pt.x + x, y: pt.y + y } : pt)
}

// The preview is centered (object-fit: cover). Use one rectangle for the
// visible A4 guide and the source pixels, independent of devicePixelRatio.
export function a4Frame(vw, vh, width, height, landscape) {
  if (![vw, vh, width, height].every(n => Number.isFinite(n) && n > 0)) return null
  const ratio = landscape ? 297 / 210 : 210 / 297
  const w = Math.min(width, height * ratio) * 0.92
  const h = w / ratio
  const scale = Math.max(width / vw, height / vh)
  const sw = w / scale, sh = h / scale
  return { w, h, sx: (vw - sw) / 2, sy: (vh - sh) / 2, sw, sh }
}

// Keep the point under the fingers stationary. Only transform the displayed
// canvas, never its pixels: the same bitmap is used to encode the PDF.
export function bindPreviewZoom(canvas) {
  const area = canvas.parentElement
  const fingers = new Map()
  let scale = 1, x = 0, y = 0, frame = 0, lastTap = null, tap = null
  let rect, width, height
  function paint() {
    frame = 0
    canvas.style.transform = `translate3d(${x}px,${y}px,0) scale(${scale})`
  }
  function reset() {
    fingers.clear()
    tap = lastTap = null
    rect = area.getBoundingClientRect()
    const fit = Math.min(rect.width / canvas.width, rect.height / canvas.height)
    width = canvas.width * fit
    height = canvas.height * fit
    scale = 1
    x = y = 0
    paint()
  }
  function change(next, from, to) {
    const ratio = next / scale
    const limit = (v, size) => Math.max(-size, Math.min(size, v))
    x = limit(to.x - (from.x - x) * ratio, Math.max(0, (width * next - rect.width) / 2))
    y = limit(to.y - (from.y - y) * ratio, Math.max(0, (height * next - rect.height) / 2))
    scale = next
    if (!frame) frame = requestAnimationFrame(paint)
  }
  function focus() {
    const [a,b] = fingers.values()
    if (!b) return a
    return { x: (a.x+b.x)/2, y: (a.y+b.y)/2, distance: Math.max(1, Math.hypot(a.x-b.x,a.y-b.y)) }
  }
  function point(e) {
    return { x: e.clientX - rect.left - rect.width/2, y: e.clientY - rect.top - rect.height/2 }
  }
  function down(e) {
    if (e.button !== 0 || fingers.size >= 2) return
    area.setPointerCapture(e.pointerId)
    const p = point(e)
    fingers.set(e.pointerId, p)
    tap = fingers.size === 1 ? { ...p, time: e.timeStamp } : null
    if (!tap) lastTap = null
  }
  function move(e) {
    if (!fingers.has(e.pointerId)) return
    const before = focus(), p = point(e)
    fingers.set(e.pointerId, p)
    const after = focus()
    if (tap && Math.hypot(p.x-tap.x, p.y-tap.y) > 8) tap = lastTap = null
    const next = fingers.size === 2 ? scale * after.distance / before.distance : scale
    change(Math.min(5, Math.max(1, next)), before, after)
  }
  function end(e) {
    if (!fingers.delete(e.pointerId)) return
    if (tap && e.type === 'pointerup' && e.timeStamp - tap.time < 280) {
      if (lastTap && tap.time - lastTap.time < 320 && Math.hypot(tap.x-lastTap.x,tap.y-lastTap.y) < 32) {
        change(scale > 1.05 ? 1 : 2.5, tap, tap)
        lastTap = null
      } else lastTap = tap
    }
    tap = null
  }
  reset()
  const observer = new ResizeObserver(() => {
    if (area.clientWidth !== Math.round(rect.width) || area.clientHeight !== Math.round(rect.height)) reset()
  })
  observer.observe(area)
  const handlers = { pointerdown: down, pointermove: move, pointerup: end, pointercancel: end, lostpointercapture: end }
  for (const [name, fn] of Object.entries(handlers)) area.addEventListener(name, fn)
  return () => {
    observer.disconnect()
    cancelAnimationFrame(frame)
    for (const [name, fn] of Object.entries(handlers)) area.removeEventListener(name, fn)
    canvas.style.transform = ''
  }
}
