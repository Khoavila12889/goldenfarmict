import React from 'react'

// Hiển thị "số liệu thật" của agent dạng thẻ dễ đọc trên mobile.
// Backend trả fact là chuỗi dài, nhiều sản phẩm nối bằng ' · ' — ở đây tách:
// - Tồn kho: mỗi sản phẩm một thẻ, tồn bán được nổi bật, chi tiết từng kho
//   thu gọn trong <details> (bấm mới mở).
// - Đối chiếu tồn với đơn: mỗi sản phẩm một dòng, badge ĐỦ xanh / THIẾU đỏ.
// - Fact dài khác: tách từng ý theo ' · ' thành danh sách dòng riêng.

const INV_RE = /^(.*?)([^\s:][^:]*?)\s*\(([A-Z0-9][A-Z0-9._-]{2,})\):\s*tồn bán được\s*\([^)]*\)\s*([\d.,]+)\s*(\S+)\s*\[(.*)\]\s*(?:\(cập nhật\s*([^)]+)\))?\s*$/
const CMP_RE = /^(.+?):\s*cần\s*([\d.,]+)\s*(\S+?),\s*tồn bán được\s*([\d.,]+)\s*(\S+)\s*→\s*(.+)$/

function parseInventory(fact) {
  const parts = String(fact).split(' · ')
  const items = []
  let prefix = ''
  let updated = ''
  for (const part of parts) {
    const m = part.match(INV_RE)
    if (!m) return null
    if (m[1] && m[1].trim()) prefix = m[1].trim().replace(/[:：]\s*$/, '')
    if (m[7]) updated = m[7].trim()
    const warehouses = m[6].split(';').map(s => s.trim()).filter(Boolean).map(w => {
      const wm = w.match(/^(.*?)\s+(-?[\d.,]+)$/)
      return wm ? { name: wm[1], qty: wm[2] } : { name: w, qty: '' }
    })
    items.push({ name: m[2].trim(), code: m[3], qty: m[4], unit: m[5], warehouses })
  }
  return items.length ? { prefix, updated, items } : null
}

function parseCompare(fact) {
  const body = String(fact).replace(/^Đối chiếu tồn với đơn:\s*/, '')
  if (body === String(fact)) return null
  const items = []
  for (const part of body.split(' · ')) {
    const m = part.match(CMP_RE)
    if (!m) return null
    items.push({ name: m[1].trim(), need: m[2], needUnit: m[3], stock: m[4], stockUnit: m[5], verdict: m[6].trim() })
  }
  return items.length ? items : null
}

export default function FactCards({ facts }) {
  if (!facts?.length) return null
  return (
    <div className="abs-facts">
      {facts.map((fact, i) => {
        const inv = parseInventory(fact)
        if (inv) {
          return (
            <div className="abs-fact-block" key={i}>
              <div className="abs-fact-title">
                📦 Tồn kho theo sản phẩm ({inv.items.length})
                {inv.updated ? <span> · cập nhật {inv.updated}</span> : null}
              </div>
              {inv.prefix && <div className="abs-muted">{inv.prefix}</div>}
              <div className="abs-stock-grid">
                {inv.items.map(it => (
                  <div className="abs-stock-card" key={it.code}>
                    <div className="abs-stock-name">{it.name}</div>
                    <div className="abs-stock-code">{it.code}</div>
                    <div className="abs-stock-qty">{it.qty} <small>{it.unit}</small></div>
                    <div className="abs-stock-label">tồn bán được</div>
                    {it.warehouses.length > 0 && (
                      <details className="abs-stock-detail">
                        <summary>Chi tiết từng kho</summary>
                        {it.warehouses.map((w, j) => (
                          <div className="abs-stock-row" key={j}>
                            <span>{w.name}</span><b>{w.qty}</b>
                          </div>
                        ))}
                      </details>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )
        }
        const cmp = parseCompare(fact)
        if (cmp) {
          return (
            <div className="abs-fact-block" key={i}>
              <div className="abs-fact-title">⚖️ Đối chiếu tồn với đơn</div>
              <div className="abs-cmp-list">
                {cmp.map((c, j) => {
                  const ok = /^ĐỦ/i.test(c.verdict)
                  return (
                    <div className={`abs-cmp-card ${ok ? 'ok' : 'short'}`} key={j}>
                      <div className="abs-cmp-head">
                        <span className="abs-cmp-name">{c.name}</span>
                        <span className={`abs-cmp-badge ${ok ? 'ok' : 'short'}`}>{ok ? '✓ ĐỦ' : '✗ THIẾU'}</span>
                      </div>
                      <div className="abs-cmp-nums">
                        <span>Cần <b>{c.need} {c.needUnit}</b></span>
                        <span>Tồn bán được <b>{c.stock} {c.stockUnit}</b></span>
                      </div>
                      {!ok && <div className="abs-cmp-verdict">{c.verdict}</div>}
                    </div>
                  )
                })}
              </div>
            </div>
          )
        }
        const text = String(fact)
        const parts = text.split(' · ').map(s => s.trim()).filter(Boolean)
        if (text.length > 180 && parts.length >= 3) {
          return (
            <div className="abs-fact-block" key={i}>
              <ul className="abs-fact-lines">
                {parts.map((p, j) => <li key={j}>{p}</li>)}
              </ul>
            </div>
          )
        }
        return <p className="abs-fact" key={i}>📌 {text}</p>
      })}
    </div>
  )
}
