// Coordinates share the floor's 1000 × 724 viewBox. Desk centers are fixed
// by role, independent of the order in which /overview returns the agents.
export const rooms = [
  { name: 'Ban điều hành', tone: 'gold', x: 253, y: 10, w: 494,
    ids: ['executive-secretary', 'ceo-orchestrator', 'business-analyst'] },
  { name: 'Phòng Kinh doanh', tone: 'blue', x: 12, y: 250, w: 696,
    ids: ['sales-manager', 'lead-hunter', 'sales-consultant', 'deal-closer'] },
  { name: 'Phòng CSKH', tone: 'aqua', x: 724, y: 250, w: 264,
    ids: ['customer-care-retention'] },
  { name: 'Phòng Marketing', tone: 'pink', x: 12, y: 490, w: 480,
    ids: ['marketing-strategist', 'content-creator'] },
  { name: 'Sản phẩm, Vận hành & Tài chính', tone: 'green', x: 508, y: 490, w: 480,
    ids: ['product-pricing-inventory', 'order-payment-coordinator'] },
]

export const seats = Object.fromEntries(rooms.flatMap(room => room.ids.map((id, i) => [
  id, { x: room.x + room.w * (i + 0.5) / room.ids.length, y: room.y + 125 },
])))

export const labels = { idle: 'Chờ việc', queued: 'Sắp nhận', working: 'Đang xử lý', done: 'Xong ✓' }

export function officeFlow(steps, idx) {
  const states = new Map()
  const visits = []
  let previous
  for (const [i, step] of steps.entries()) {
    const id = step.agentId
    if (!id) continue
    if (i <= idx && id !== previous) visits.push(id)
    if (i < idx) {
      previous = id
      states.set(id, 'done')
    } else if (i === idx) states.set(id, 'working')
    else if (!states.has(id)) states.set(id, 'queued')
  }
  const current = steps[idx]?.agentId
  return { visits, states, current, from: previous !== current ? previous : undefined }
}

export function handoffRoute(a, b) {
  if (!a || !b || a === b) return null
  const dir = Math.sign(b.x - a.x) || 1
  const sameRow = a.y === b.y
  const inset = sameRow ? 40 : 66
  const start = { x: a.x + inset * dir, y: a.y }
  const end = { x: b.x - inset * dir, y: b.y }
  // Cross rows through the aisles between rugs, keeping labels clear.
  const dy = Math.sign(b.y-a.y)
  const exit = a.y + (dy > 0 ? 109 : -131)
  const entry = b.y + (dy > 0 ? -131 : 109)
  const lane = 716
  const x1 = start.x + dir*17
  const x2 = end.x - dir*17
  let path = `M${start.x} ${start.y} `
  if (sameRow) {
    const top = a.y - Math.min(110,Math.abs(b.x-a.x)*.28)
    path += `C${x1} ${top} ${x2} ${top} ${end.x} ${end.y}`
  } else {
    path += `C${x1} ${a.y} ${x1} ${exit} ${x1+dir*12} ${exit} `
    if (exit !== entry) {
      path += `H${lane-16} Q${lane} ${exit} ${lane} ${exit+dy*16} V${entry-dy*16} Q${lane} ${entry} ${lane+Math.sign(x2-lane)*16} ${entry} `
    }
    path += `H${x2-dir*12} C${x2} ${entry} ${x2} ${b.y} ${end.x} ${end.y}`
  }
  return { start, end, path }
}
