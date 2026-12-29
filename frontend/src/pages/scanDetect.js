// Nhận diện khung giấy realtime trên khung hình camera (chạy ngay trên máy,
// không gửi ảnh đi đâu): giấy sáng ít bão hoà màu -> thành phần sáng lớn
// nhất -> lấp lỗ -> bao lồi -> tứ giác 4 góc diện tích lớn nhất.
// Cùng cơ chế với backend tự cắt mép/warp khi lưu PDF, nhưng nhẹ để chạy
// liên tục trên khung hình nhỏ (~384px). Giấy ở xa chỉ chiếm vài % khung
// hình vẫn nhận (ngưỡng diện tích thấp + kiểm tỉ lệ cạnh/tương phản để
// không nhận bừa vật sáng nhỏ). Không chắc chắn thì trả null
// (không vẽ line bừa).
// Vào: ImageData (hoặc {data,width,height}). Ra: [{x,y} x4] chuẩn hoá 0..1
// theo thứ tự trên-trái, trên-phải, dưới-phải, dưới-trái.

function otsu(gray) {
  const hist = new Float64Array(256)
  for (let i = 0; i < gray.length; i++) hist[Math.max(0, Math.min(255, gray[i] | 0))]++
  const total = gray.length
  let sum = 0
  for (let i = 0; i < 256; i++) sum += i * hist[i]
  let w0 = 0, sum0 = 0, best = 0, thr = 127
  for (let i = 0; i < 256; i++) {
    w0 += hist[i]
    if (!w0) continue
    const w1 = total - w0
    if (!w1) break
    sum0 += i * hist[i]
    const mu0 = sum0 / w0
    const mu1 = (sum - sum0) / w1
    const between = w0 * w1 * (mu0 - mu1) * (mu0 - mu1)
    if (between > best) { best = between; thr = i }
  }
  return thr
}

function largestComponent(mask, w, h) {
  const seen = new Uint8Array(w * h)
  const stack = new Int32Array(w * h)
  let best = null, bestScore = 0
  for (let start = 0; start < w * h; start++) {
    if (!mask[start] || seen[start]) continue
    let sp = 0
    stack[sp++] = start
    seen[start] = 1
    let sx = 0, sy = 0, clipped = 0
    const pts = []
    while (sp > 0) {
      const p = stack[--sp]
      pts.push(p)
      const x = p % w, y = (p / w) | 0
      sx += x
      sy += y
      if (!x || !y || x === w - 1 || y === h - 1) clipped++
      if (x > 0 && mask[p - 1] && !seen[p - 1]) { seen[p - 1] = 1; stack[sp++] = p - 1 }
      if (x < w - 1 && mask[p + 1] && !seen[p + 1]) { seen[p + 1] = 1; stack[sp++] = p + 1 }
      if (y > 0 && mask[p - w] && !seen[p - w]) { seen[p - w] = 1; stack[sp++] = p - w }
      if (y < h - 1 && mask[p + w] && !seen[p + w]) { seen[p + w] = 1; stack[sp++] = p + w }
    }
    if (clipped > 3 || pts.length < w * h * 0.03) continue
    const distance = Math.hypot(sx / pts.length / w - 0.5, sy / pts.length / h - 0.5)
    const score = pts.length / (1 + 6 * distance)
    if (score > bestScore) { best = pts; bestScore = score }
  }
  return best
}

function fillHoles(compPts, w, h) {
  const mask = new Uint8Array(w * h)
  for (const p of compPts) mask[p] = 1
  // Nền = vùng không thuộc giấy nối được ra biên; còn lại là giấy đã lấp lỗ
  // (chữ/hình in trên giấy không làm thủng khung).
  const bg = new Uint8Array(w * h)
  const stack = new Int32Array(w * h)
  let sp = 0
  const seed = (p) => { if (!mask[p] && !bg[p]) { bg[p] = 1; stack[sp++] = p } }
  for (let x = 0; x < w; x++) { seed(x); seed((h - 1) * w + x) }
  for (let y = 0; y < h; y++) { seed(y * w); seed(y * w + w - 1) }
  while (sp > 0) {
    const p = stack[--sp]
    const x = p % w, y = (p / w) | 0
    if (x > 0) seed(p - 1)
    if (x < w - 1) seed(p + 1)
    if (y > 0) seed(p - w)
    if (y < h - 1) seed(p + w)
  }
  const filled = new Uint8Array(w * h)
  let count = 0
  for (let i = 0; i < w * h; i++) if (!bg[i]) { filled[i] = 1; count++ }
  return { filled, count }
}

function convexHull(points) {
  const pts = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1])
  if (pts.length <= 2) return pts
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
  const lower = [], upper = []
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop()
    lower.push(p)
  }
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i]
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop()
    upper.push(p)
  }
  lower.pop(); upper.pop()
  return lower.concat(upper)
}

// Chọn tứ giác giấy bằng điểm F1 độ phủ vùng giấy thật (filled), KHÔNG
// phải tứ giác diện tích lớn nhất: vật sáng dính giấy (khăn, mép bàn sáng)
// làm bao lồi kéo một góc ra xa, tứ giác max-area khi đó chứa cả bàn phím/
// mặt bàn (độ phủ thấp) trong khi tứ giác đúng ôm sát giấy (độ phủ cao,
// chỉ bỏ sót vật sáng dính kèm). Điểm ứng viên lấy từ bao lồi + mẫu biên
// vùng giấy (gồm cả góc lõm chỗ vật sáng dính vào giấy).
function pickPaperQuad(boundary, filled, count, w, h) {
  const hull = convexHull(boundary)
  const cand = []
  const seenKey = new Set()
  const addPt = (pt) => {
    const key = pt[0] + ',' + pt[1]
    if (!seenKey.has(key)) { seenKey.add(key); cand.push(pt) }
  }
  const hullStep = Math.max(1, Math.floor(hull.length / 16))
  for (let i = 0; i < hull.length; i += hullStep) addPt(hull[i])
  // Điểm cực trị biên (góc giấy thật thường nằm ở đây)
  let extremes = [boundary[0], boundary[0], boundary[0], boundary[0]]
  for (const pt of boundary) {
    if (pt[0] + pt[1] < extremes[0][0] + extremes[0][1]) extremes[0] = pt
    if (pt[0] + pt[1] > extremes[1][0] + extremes[1][1]) extremes[1] = pt
    if (pt[1] - pt[0] < extremes[2][1] - extremes[2][0]) extremes[2] = pt
    if (pt[1] - pt[0] > extremes[3][1] - extremes[3][0]) extremes[3] = pt
  }
  extremes.forEach(addPt)
  const bStep = Math.max(1, Math.floor(boundary.length / 24))
  for (let i = 0; i < boundary.length && cand.length < 28; i += bStep) addPt(boundary[i])
  const n = cand.length
  if (n < 4) return null
  const minSide = 0.08 * Math.max(w, h)
  const combos = []
  for (let i = 0; i < n - 3; i++) for (let j = i + 1; j < n - 2; j++)
    for (let k = j + 1; k < n - 1; k++) for (let l = k + 1; l < n; l++) {
      const raw = [cand[i], cand[j], cand[k], cand[l]]
      const cx = (raw[0][0] + raw[1][0] + raw[2][0] + raw[3][0]) / 4
      const cy = (raw[0][1] + raw[1][1] + raw[2][1] + raw[3][1]) / 4
      const q = raw.slice().sort((a, b) => {
        const ha = a[1] < cy || (a[1] === cy && a[0] < cx) ? 0 : 1
        const hb = b[1] < cy || (b[1] === cy && b[0] < cx) ? 0 : 1
        if (ha !== hb) return ha - hb
        return (a[0] - cx) * (b[1] - cy) - (a[1] - cy) * (b[0] - cx)
      })
      let area2 = 0, convex = true, sign = 0
      const sides = []
      for (let e = 0; e < 4; e++) {
        const a = q[e], b = q[(e + 1) % 4], c = q[(e + 2) % 4]
        area2 += a[0] * b[1] - b[0] * a[1]
        sides.push(Math.hypot(b[0] - a[0], b[1] - a[1]))
        const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])
        if (cross === 0 || (sign && Math.sign(cross) !== sign)) { convex = false; break }
        sign = Math.sign(cross)
      }
      if (!convex) continue
      const area = Math.abs(area2) / 2
      if (area < 0.45 * count || area > 1.35 * count) continue
      if (area > 0.985 * w * h) continue
      if (Math.min(...sides) < minSide) continue
      const opp = Math.max(sides[0] / sides[2], sides[2] / sides[0],
                           sides[1] / sides[3], sides[3] / sides[1])
      if (opp > 2.5 || Math.min(...sides) / Math.max(...sides) < 0.32) continue
      // Góc khung giấy gần vuông (phối cảnh vừa phải): khung chéo kéo qua
      // vật sáng dính kèm có góc nhọn ~50° và cạnh đối lệch hướng lớn.
      let angleOk = true
      for (let e = 0; e < 4; e++) {
        const a = q[(e + 3) % 4], b = q[e], c = q[(e + 1) % 4]
        const v1 = [a[0] - b[0], a[1] - b[1]], v2 = [c[0] - b[0], c[1] - b[1]]
        const cos = (v1[0] * v2[0] + v1[1] * v2[1]) /
          ((Math.hypot(...v1) || 1) * (Math.hypot(...v2) || 1))
        const deg = Math.acos(Math.max(-1, Math.min(1, cos))) * 180 / Math.PI
        if (deg < 58 || deg > 122) { angleOk = false; break }
      }
      if (!angleOk) continue
      combos.push({ q, area, diff: Math.abs(area - count) / count })
    }
  if (!combos.length) return null
  combos.sort((a, b) => a.diff - b.diff)
  // Lưới mẫu độ phủ: điểm trong tứ giác có thuộc vùng giấy thật không
  const step = Math.max(3, Math.round(Math.min(w, h) / 40))
  const gx = [], gy = [], gf = []
  for (let y = step >> 1; y < h; y += step) for (let x = step >> 1; x < w; x += step) {
    gx.push(x); gy.push(y); gf.push(filled[y * w + x])
  }
  let best = null
  for (const { q, area } of combos.slice(0, 250)) {
    let tp = 0, fp = 0, fn = 0
    for (let g = 0; g < gx.length; g++) {
      let inside = true, sgn = 0
      for (let e = 0; e < 4; e++) {
        const a = q[e], b = q[(e + 1) % 4]
        const cross = (b[0] - a[0]) * (gy[g] - a[1]) - (b[1] - a[1]) * (gx[g] - a[0])
        if (cross !== 0) {
          if (sgn && Math.sign(cross) !== sgn) { inside = false; break }
          sgn = Math.sign(cross)
        }
      }
      if (inside && gf[g]) tp++
      else if (inside) fp++
      else if (gf[g]) fn++
    }
    if (!tp) continue
    const precision = tp / (tp + fp)
    const recall = tp / (tp + fn)
    // F0.5: trọng độ chính xác hơn độ phủ — khung kéo xa ôm thêm
    // vật sáng dính kèm nhưng chứa vùng không phải giấy phải thua.
    const f1 = 1.25 * precision * recall / (0.25 * precision + recall)
    if (precision < 0.78 || recall < 0.5) continue
    if (!best || f1 > best.f1) best = { q, area, f1, precision, recall }
  }
  return best
}

// Tinh chỉnh góc: khớp đường thẳng vào điểm biên thật dọc mỗi cạnh rồi lấy
// giao tuyến hai cạnh kề — góc mẫu biên bị hụt (chỗ vật sáng dính giấy)
// được kéo về đúng mép giấy. Lệch quá xa thì giữ góc cũ.
function refineQuad(q, boundary, w, h) {
  const tol = Math.max(4, 0.015 * Math.min(w, h))
  const lines = []
  for (let e = 0; e < 4; e++) {
    const a = q[e], b = q[(e + 1) % 4]
    const dx = b[0] - a[0], dy = b[1] - a[1]
    const len2 = dx * dx + dy * dy || 1
    const pts = []
    for (const pt of boundary) {
      const t = ((pt[0] - a[0]) * dx + (pt[1] - a[1]) * dy) / len2
      if (t < 0.1 || t > 0.9) continue
      const dist = Math.abs((pt[0] - a[0]) * dy - (pt[1] - a[1]) * dx) / Math.sqrt(len2)
      if (dist <= tol) pts.push(pt)
    }
    if (pts.length < 8) { lines.push({ p: a, d: [dx, dy] }); continue }
    let mx = 0, my = 0
    for (const pt of pts) { mx += pt[0]; my += pt[1] }
    mx /= pts.length; my /= pts.length
    let sxx = 0, syy = 0, sxy = 0
    for (const pt of pts) {
      const ux = pt[0] - mx, uy = pt[1] - my
      sxx += ux * ux; syy += uy * uy; sxy += ux * uy
    }
    const theta = 0.5 * Math.atan2(2 * sxy, sxx - syy)
    lines.push({ p: [mx, my], d: [Math.cos(theta), Math.sin(theta)] })
  }
  const maxMove = 0.07 * Math.max(w, h)
  return q.map((corner, e) => {
    const l1 = lines[(e + 3) % 4], l2 = lines[e]
    const det = l1.d[0] * l2.d[1] - l1.d[1] * l2.d[0]
    if (Math.abs(det) < 0.2) return corner
    const rx = l2.p[0] - l1.p[0], ry = l2.p[1] - l1.p[1]
    const t = (rx * l2.d[1] - ry * l2.d[0]) / det
    const pt = [l1.p[0] + l1.d[0] * t, l1.p[1] + l1.d[1] * t]
    if (Math.hypot(pt[0] - corner[0], pt[1] - corner[1]) > maxMove) return corner
    if (pt[0] < -0.02 * w || pt[0] > 1.02 * w || pt[1] < -0.02 * h || pt[1] > 1.02 * h) return corner
    return pt
  })
}

function orderQuad(quad) {
  // Preserve cyclic order even when a rotated corner has two extrema.
  let start = 0
  for (let i = 1; i < 4; i++) {
    if (quad[i][0] + quad[i][1] < quad[start][0] + quad[start][1]) start = i
  }
  const [a,b,c,d] = quad.slice(start).concat(quad.slice(0, start))
  return (b[0]-a[0])*(c[1]-a[1]) > (b[1]-a[1])*(c[0]-a[0]) ? [a,b,c,d] : [a,d,c,b]
}

function detectWithMask(gray, mask, w, h) {
  let bright = 0
  for (let i = 0; i < mask.length; i++) bright += mask[i]
  const frac = bright / mask.length
  if (frac < 0.03 || frac > 0.97) return null
  const comp = largestComponent(mask, w, h)
  if (!comp || comp.length < 0.03 * w * h) return null
  const { filled, count } = fillHoles(comp, w, h)
  if (count >= w * h || w * h - count < 0.02 * w * h) return null
  let inSum = 0, outSum = 0
  for (let i = 0; i < w * h; i++) { if (filled[i]) inSum += gray[i]; else outSum += gray[i] }
  if (inSum / count - outSum / (w * h - count) < 24) return null
  const boundary = []
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = y * w + x
    if (!filled[p]) continue
    if (x === 0 || y === 0 || x === w - 1 || y === h - 1 ||
        !filled[p - 1] || !filled[p + 1] || !filled[p - w] || !filled[p + w]) {
      boundary.push([x, y])
    }
  }
  const res = pickPaperQuad(boundary, filled, count, w, h)
  if (!res) return null
  const q = refineQuad(orderQuad(res.q), boundary, w, h)
  if (q.some(([x, y]) => x < 1 || y < 1 || x > w - 2 || y > h - 2)) return null
  // Bám cạnh: dọc mỗi cạnh, điểm ngay phía trong khung phải thuộc vùng
  // giấy — cạnh chéo kéo qua bàn phím/mặt bàn sẽ rớt kiểm này.
  const cx = (q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4
  const cy = (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4
  const inset = Math.max(3, 0.02 * Math.min(w, h))
  for (let e = 0; e < 4; e++) {
    const a = q[e], b = q[(e + 1) % 4]
    const dx = b[0] - a[0], dy = b[1] - a[1]
    const len = Math.hypot(dx, dy) || 1
    let nx = -dy / len, ny = dx / len
    if ((cx - a[0]) * nx + (cy - a[1]) * ny < 0) { nx = -nx; ny = -ny }
    let hit = 0, total = 0
    for (let t = 0.08; t <= 0.921; t += 0.04) {
      const x = Math.round(a[0] + dx * t + nx * inset)
      const y = Math.round(a[1] + dy * t + ny * inset)
      if (x < 0 || y < 0 || x >= w || y >= h) continue
      total++
      const ox = Math.round(a[0] + dx * t - nx * inset)
      const oy = Math.round(a[1] + dy * t - ny * inset)
      if (ox < 0 || oy < 0 || ox >= w || oy >= h) continue
      const inside = y * w + x, outside = oy * w + ox
      if (filled[inside] && !filled[outside] && gray[inside] - gray[outside] >= 12) hit++
    }
    if (!total || hit / total < 0.55) return null
  }
  return q.map(([x, y]) => ({ x: x / w, y: y / h }))
}

export function detectPaperQuad(imageData) {
  const { data, width: w, height: h } = imageData
  if (!w || !h || data.length < w * h * 4) return null
  const gray = new Float32Array(w * h)
  const sat = new Float32Array(w * h)
  for (let i = 0, p = 0; i < w * h; i++, p += 4) {
    const r = data[p], g = data[p + 1], b = data[p + 2]
    gray[i] = 0.299 * r + 0.587 * g + 0.114 * b
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b)
    sat[i] = mx ? (mx - mn) / mx : 0
  }
  // Try a brighter level when paper and table merge at the Otsu threshold.
  const base = Math.max(otsu(gray) + 0.5, 90)
  const mask = new Uint8Array(w * h)
  for (const [thr, satMax] of [[base, 0.28], [Math.min(245, Math.max(175, base + 28)), 0.34], [base, 0.45]]) {
    for (let i = 0; i < w * h; i++) mask[i] = gray[i] > thr && sat[i] < satMax ? 1 : 0
    const q = detectWithMask(gray, mask, w, h)
    if (q) return q
  }
  return null
}

export function canAutoCapture(q) {
  const area = q.reduce((sum, pt, i) => {
    const next = q[(i + 1) % 4]
    return sum + pt.x * next.y - next.x * pt.y
  }, 0) / 2
  return area >= 0.14 && q.every((pt, i) => {
    const next = q[(i + 1) % 4]
    return (next.x - pt.x) * (0.5 - pt.y) > (next.y - pt.y) * (0.5 - pt.x)
  })
}
