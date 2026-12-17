import React, { useEffect, useMemo, useState } from 'react'
import { getApiBase } from '../services/api'
import './Reports.css'

// Báo cáo — layout theo logic dashboard Báo cáo NCUD (NcudWorkReport):
// token brand GoldenFarm, một điểm nhấn chính mỗi khu vực, thang 4/8px,
// vùng chạm >=44px, focus-visible rõ, tabular-nums, tôn trọng reduced-motion,
// mobile-first không tràn ngang, desktop tận dụng chiều ngang bằng lưới.
// Chỉ trình bày — không đổi API/dữ liệu/phân quyền.

// ─── Helpers ────────────────────────────────────────────────────────────────
function authParams() {
  return {
    employee_code: sessionStorage.getItem('user_code') || '',
    token: sessionStorage.getItem('token') || '',
    role: sessionStorage.getItem('user_role') || '',
  }
}

async function apiGet(path, extra = {}) {
  const qs = new URLSearchParams({ ...authParams(), ...extra })
  const res = await fetch(`${getApiBase()}${path}?${qs.toString()}`)
  if (!res.ok) {
    const txt = await res.text().catch(() => '')
    throw new Error(`${res.status}: ${txt.slice(0, 160)}`)
  }
  return res.json()
}

function fmtNum(v) {
  if (typeof v !== 'number') return v
  if (Number.isInteger(v)) return v.toLocaleString('vi-VN')
  return v.toLocaleString('vi-VN', { maximumFractionDigits: 1 })
}

function fmtKpi(k) {
  const v = k.value
  if (typeof v !== 'number') return String(v ?? '')
  if (k.unit === 'đ') {
    if (Math.abs(v) >= 1e9) return `${(v / 1e9).toLocaleString('vi-VN', { maximumFractionDigits: 2 })} tỷ`
    if (Math.abs(v) >= 1e6) return `${(v / 1e6).toLocaleString('vi-VN', { maximumFractionDigits: 1 })} tr`
    return `${fmtNum(v)} đ`
  }
  return fmtNum(v)
}

function fmtCell(v) {
  if (typeof v === 'number') return fmtNum(v)
  return v ?? ''
}

function iso(d) {
  const x = new Date(d.getTime() - d.getTimezoneOffset() * 60000)
  return x.toISOString().slice(0, 10)
}

function fmtDateVi(s) {
  if (!s) return ''
  const [y, m, d] = s.split('-')
  return `${d}/${m}/${y}`
}

// Bảng màu biểu đồ dẫn bằng xanh brand (cùng hệ NCUD: xanh / hổ phách / xám / trời)
const PALETTE = ['#0a5b35', '#d97706', '#0284c7', '#64748b', '#16a34a', '#b45309', '#0e7490', '#4d7c0f']

const PRESETS = [
  { key: '7d', label: '7 ngày' },
  { key: '30d', label: '30 ngày' },
  { key: 'month', label: 'Tháng này' },
  { key: 'quarter', label: 'Quý này' },
]

function presetRange(key) {
  const now = new Date()
  const to = iso(now)
  if (key === '7d') { const d = new Date(now); d.setDate(d.getDate() - 6); return [iso(d), to] }
  if (key === '30d') { const d = new Date(now); d.setDate(d.getDate() - 29); return [iso(d), to] }
  if (key === 'month') return [iso(new Date(now.getFullYear(), now.getMonth(), 1)), to]
  if (key === 'quarter') return [iso(new Date(now.getFullYear(), Math.floor(now.getMonth() / 3) * 3, 1)), to]
  return [to, to]
}

// ─── Charts (SVG thuần, không thêm thư viện) ────────────────────────────────
function BarItems({ items }) {
  const max = Math.max(...items.map(i => i.value), 1)
  if (items.length === 0) return <div className="rp-empty">Chưa có dữ liệu</div>
  return (
    <div className="rp-bars">
      {items.map((it, idx) => (
        <div key={idx} className="rp-bar-row">
          <div className="rp-bar-name" title={it.name}>{it.name}</div>
          <div className="rp-bar-track" role="img" aria-label={`${it.name}: ${fmtNum(it.value)}`}>
            <div className="rp-bar-fill" style={{ width: `${Math.max(2, (it.value / max) * 100)}%`, background: PALETTE[idx % PALETTE.length] }} />
          </div>
          <div className="rp-bar-val">{fmtNum(it.value)}</div>
        </div>
      ))}
    </div>
  )
}

function LineItems({ items }) {
  const w = 640, h = 200, pad = 30
  if (items.length === 0) return <div className="rp-empty">Chưa có dữ liệu</div>
  const max = Math.max(...items.map(i => i.value), 1)
  const step = items.length > 1 ? (w - pad * 2) / (items.length - 1) : 0
  const pts = items.map((it, i) => [pad + i * step, h - pad - (it.value / max) * (h - pad * 2)])
  const line = pts.map(p => p.join(',')).join(' ')
  const area = `${pad},${h - pad} ${line} ${w - pad},${h - pad}`
  const labelIdx = items.length > 10 ? items.map((_, i) => i).filter(i => i % Math.ceil(items.length / 6) === 0) : items.map((_, i) => i)
  const gridY = [0.25, 0.5, 0.75, 1].map(f => h - pad - f * (h - pad * 2))
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="rp-svg" role="img" aria-label={`Biểu đồ xu hướng, giá trị lớn nhất ${fmtNum(max)}`}>
      {gridY.map((y, i) => <line key={i} x1={pad} x2={w - pad} y1={y} y2={y} stroke="#e6edf5" strokeWidth="1" />)}
      <polygon points={area} fill="#0a5b35" opacity="0.10" />
      <polyline points={line} fill="none" stroke="#0a5b35" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" />
      {pts.map((p, i) => <circle key={i} cx={p[0]} cy={p[1]} r="3" fill="#fff" stroke="#0a5b35" strokeWidth="2" />)}
      {labelIdx.map(i => (
        <text key={i} x={pts[i][0]} y={h - 8} fontSize="10" textAnchor="middle" fill="#64748b">
          {String(items[i].name).slice(5)}
        </text>
      ))}
      <text x={pad} y={16} fontSize="11" fontWeight="600" fill="#64748b">max {fmtNum(max)}</text>
    </svg>
  )
}

function DonutItems({ items, onPick }) {
  const total = items.reduce((s, i) => s + i.value, 0) || 1
  const R = 62, C = 2 * Math.PI * R
  let off = 0
  const segs = items.map((it, idx) => {
    const frac = it.value / total
    const seg = { ...it, dash: `${frac * C} ${C}`, offset: -off * C, color: PALETTE[idx % PALETTE.length], pct: (frac * 100).toFixed(1) }
    off += frac
    return seg
  })
  if (items.length === 0) return <div className="rp-empty">Chưa có dữ liệu</div>
  return (
    <div className="rp-donut-wrap">
      <svg viewBox="0 0 160 160" className="rp-donut" role="img" aria-label={`Tổng ${fmtNum(total)}`}>
        {segs.map((s, i) => (
          <circle key={i} cx="80" cy="80" r={R} fill="none" stroke={s.color} strokeWidth="20"
            strokeDasharray={s.dash} strokeDashoffset={s.offset} transform="rotate(-90 80 80)" />
        ))}
        <text x="80" y="78" textAnchor="middle" fontSize="18" fontWeight="800" fill="#0f172a">{fmtNum(total)}</text>
        <text x="80" y="96" textAnchor="middle" fontSize="10" fontWeight="600" fill="#64748b">tổng</text>
      </svg>
      <div className="rp-legend">
        {segs.map((s, i) => {
          const clickable = !!(s.group && onPick)
          const inner = (
            <>
              <span className="rp-dot" style={{ background: s.color }} />
              <span className="rp-legend-name">{s.name}</span>
              <span className="rp-legend-val">{fmtNum(s.value)} · {s.pct}%</span>
              {clickable && <span className="rp-legend-chev" aria-hidden="true">›</span>}
            </>
          )
          return clickable ? (
            <button key={i} type="button" className="rp-legend-row clk" onClick={() => onPick(s.group, s.name)}>{inner}</button>
          ) : (
            <div key={i} className="rp-legend-row">{inner}</div>
          )
        })}
      </div>
    </div>
  )
}

function ChartView({ chart, onPick }) {
  if (!chart) return null
  return (
    <section className="rp-card">
      <h2 className="rp-card-title">{chart.title}</h2>
      {chart.kind === 'donut' ? <DonutItems items={chart.items || []} onPick={onPick} />
        : chart.kind === 'line' ? <LineItems items={chart.items || []} />
        : <BarItems items={chart.items || []} />}
    </section>
  )
}

function ReportTable({ table, onRow }) {
  if (!table) return null
  const numericCol = table.columns.map((_, j) =>
    table.rows.length > 0 && table.rows.every(r => r[j] === null || r[j] === '' || typeof r[j] === 'number'))
  return (
    <section className="rp-card rp-card-table">
      <h2 className="rp-card-title">{table.title}</h2>
      <div className="tbl-wrap rp-tbl-wrap">
        <table className="tbl rp-tbl">
          <thead>
            <tr>{table.columns.map((c, i) => <th key={i} className={numericCol[i] ? 'num' : undefined}>{c}</th>)}</tr>
          </thead>
          <tbody>
            {table.rows.map((r, i) => {
              const id = table.ids?.[i]
              const clickable = !!(onRow && id)
              return (
                <tr key={i} className={clickable ? 'rp-click' : undefined}
                  onClick={clickable ? () => onRow(id) : undefined}
                  title={clickable ? 'Bấm để xem nội dung công việc' : undefined}>
                  {r.map((c, j) => <td key={j} className={numericCol[j] ? 'num' : undefined}>{fmtCell(c)}</td>)}
                </tr>
              )
            })}
            {table.rows.length === 0 && (
              <tr><td colSpan={table.columns.length} className="rp-empty-cell">Chưa có dữ liệu</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  )
}

const TODO_STATUS = { todo: 'Chưa làm', in_progress: 'Đang thực hiện', review: 'Chờ duyệt', completed: 'Hoàn thành', cancelled: 'Đã hủy' }

function Skeleton() {
  return (
    <div className="rp-skel" aria-label="Đang tải số liệu">
      <div className="rp-kpis">
        {[0, 1, 2, 3].map(i => <div key={i} className="rp-skel-card" />)}
      </div>
      <div className="rp-grid">
        <div className="rp-skel-card tall" /><div className="rp-skel-card tall" />
      </div>
    </div>
  )
}

// ─── Page ───────────────────────────────────────────────────────────────────
export default function Reports() {
  const [index, setIndex] = useState([])
  const [active, setActive] = useState('dieuhanh')
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [preset, setPreset] = useState('30d')
  const [reloadKey, setReloadKey] = useState(0)
  const [from, setFrom] = useState(() => presetRange('30d')[0])
  const [to, setTo] = useState(() => presetRange('30d')[1])
  const [dept, setDept] = useState('')
  const [depts, setDepts] = useState([])
  const [isFull, setIsFull] = useState(false)
  const [todo, setTodo] = useState(null)
  const [list, setList] = useState(null)

  const rangeInvalid = from && to && from > to

  const openList = (group, title) => {
    setList({ loading: true, title })
    apiGet('/reports/todos-list', { group, from, to, ...(dept ? { dept } : {}) })
      .then(d => setList(d.data))
      .catch(e => setList({ error: e.message, title }))
  }

  const openTodo = (id) => {
    setTodo({ loading: true })
    apiGet(`/reports/todo/${id}`)
      .then(d => setTodo(d.data))
      .catch(e => setTodo({ error: e.message }))
  }

  useEffect(() => {
    apiGet('/reports')
      .then(d => {
        const allowed = (d.data || []).filter(x => x.allowed)
        setIndex(allowed)
        setDepts(d.departments || [])
        setIsFull(!!d.full)
        setActive(prev => (allowed.some(x => x.key === prev) ? prev : (allowed[0]?.key || '')))
      })
      .catch(e => setError(e.message))
  }, [reloadKey])

  const activeItem = index.find(x => x.key === active)
  const deptParam = isFull && activeItem?.scopable ? dept : ''

  useEffect(() => {
    if (!active || rangeInvalid) return
    setLoading(true); setError('')
    apiGet(`/reports/${active}`, { from, to, ...(deptParam ? { dept: deptParam } : {}) })
      .then(setData)
      .catch(e => { setError(e.message); setData(null) })
      .finally(() => setLoading(false))
  }, [active, from, to, deptParam, rangeInvalid, reloadKey])

  // Esc đóng popup (logic NCUD: bàn phím đầy đủ)
  useEffect(() => {
    if (!list && !todo) return
    const onKey = (e) => { if (e.key === 'Escape') { if (todo) setTodo(null); else setList(null) } }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [list, todo])

  const charts = useMemo(() => {
    if (!data) return []
    const list = [...(data.charts || [])]
    if (data.chart) list.unshift(data.chart)
    return list
  }, [data])

  const kpis = data?.kpis || []

  const applyPreset = (key) => {
    const [f, t] = presetRange(key)
    setPreset(key); setFrom(f); setTo(t)
  }

  return (
    <div className="rp-page">
      <div className="rp-head">
        <div className="rp-head-main">
          <h1>Báo cáo</h1>
          <div className="rp-sub">
            {activeItem ? <strong>{activeItem.title}</strong> : 'Số liệu vận hành'}
            {' · '}{fmtDateVi(from)} – {fmtDateVi(to)}
            {data && <> · {data.scope ? `phòng ${data.scope}` : 'toàn công ty'}</>}
          </div>
        </div>
        {data && (
          <span className="rp-scope">{data.scope ? `Phạm vi: phòng ${data.scope}` : 'Phạm vi: toàn công ty'}</span>
        )}
      </div>

      <div className="rp-filters">
        <div className="rp-tabs" role="tablist" aria-label="Loại báo cáo">
          {index.map(it => (
            <button key={it.key} type="button" role="tab" aria-selected={active === it.key}
              className={`rp-tab ${active === it.key ? 'on' : ''} ${it.built ? '' : 'off'}`}
              onClick={() => setActive(it.key)}>
              {it.title}
            </button>
          ))}
        </div>
        <div className="rp-dates">
          <div className="rp-presets" aria-label="Khoảng thời gian nhanh">
            {PRESETS.map(p => (
              <button key={p.key} type="button" aria-pressed={preset === p.key}
                className={`rp-preset ${preset === p.key ? 'on' : ''}`}
                onClick={() => applyPreset(p.key)}>{p.label}</button>
            ))}
          </div>
          {isFull && activeItem?.scopable && (
            <label className="rp-field">Phòng ban
              <select className="rp-deptsel" value={dept} onChange={e => setDept(e.target.value)}>
                <option value="">Toàn công ty</option>
                {depts.map(d => <option key={d} value={d}>{d}</option>)}
              </select>
            </label>
          )}
          <label className="rp-field">Từ ngày
            <input type="date" lang="vi" value={from} max={to || undefined}
              onChange={e => { setFrom(e.target.value); setPreset('') }} />
          </label>
          <label className="rp-field">Đến ngày
            <input type="date" lang="vi" value={to} min={from || undefined}
              onChange={e => { setTo(e.target.value); setPreset('') }} />
          </label>
        </div>
        {rangeInvalid && <div className="rp-range-err">Ngày bắt đầu đang sau ngày kết thúc — chọn lại khoảng ngày để xem số liệu.</div>}
      </div>

      {error && (
        <div className="rp-err" role="alert">
          <span>Không tải được báo cáo. {error.includes('403') ? 'Báo cáo chỉ dành cho trưởng phòng và quản trị viên.' : error}</span>
          <button type="button" onClick={() => setReloadKey(k => k + 1)}>Thử lại</button>
        </div>
      )}
      {loading && <Skeleton />}

      {data && !loading && !rangeInvalid && (
        <>
          {kpis.length > 0 && (
            <div className="rp-kpis">
              {kpis.map((k, i) => {
                const clickable = !!k.group
                const inner = (
                  <>
                    <span className="rp-kpi-lb">{k.label}</span>
                    <span className="rp-kpi-v">{fmtKpi(k)}{k.unit && k.unit !== 'đ' ? <small> {k.unit}</small> : null}</span>
                    {k.delta !== null && k.delta !== undefined && (
                      <span className={`rp-delta ${k.delta >= 0 ? 'up' : 'down'}`}>
                        {k.delta >= 0 ? '▲' : '▼'} {Math.abs(k.delta).toLocaleString('vi-VN')}% so với kỳ trước
                      </span>
                    )}
                    {clickable && <span className="rp-kpi-hint">Xem danh sách ›</span>}
                  </>
                )
                const cls = `rp-kpi${i === 0 ? ' hero' : ''}${clickable ? ' clk' : ''}`
                const style = i > 0 ? { borderTopColor: PALETTE[i % PALETTE.length] } : undefined
                return clickable ? (
                  <button key={i} type="button" className={cls} style={style} onClick={() => openList(k.group, k.label)}>{inner}</button>
                ) : (
                  <div key={i} className={cls} style={style}>{inner}</div>
                )
              })}
            </div>
          )}

          {charts.length > 0 && (
            <div className="rp-grid">
              {charts.map((c, i) => <ChartView key={i} chart={c} onPick={openList} />)}
            </div>
          )}

          {data.actions && <ReportTable table={data.actions} onRow={openTodo} />}
          {data.details && <ReportTable table={data.details} />}

          {kpis.length === 0 && charts.length === 0 && !data.actions && !data.details && (
            <div className="rp-card rp-empty-card">Chưa có số liệu cho khoảng ngày đã chọn.</div>
          )}

          {data.notes && data.notes.length > 0 && (
            <div className="rp-notes">
              <div className="rp-notes-title">Ghi chú</div>
              {data.notes.map((n, i) => <div key={i} className="rp-note-row">{n}</div>)}
            </div>
          )}
        </>
      )}

      {list && (
        <div className="rp-modal-back" onClick={() => setList(null)}>
          <div className="rp-modal rp-modal-lg" role="dialog" aria-modal="true" onClick={e => e.stopPropagation()}>
            {list.loading ? <p className="rp-modal-load">Đang tải danh sách…</p>
              : list.error ? <p className="rp-err">Không mở được danh sách. {list.error}</p>
              : (
                <>
                  <div className="rp-modal-head">
                    <h3>{list.title} — {list.total} việc{list.scope ? ` · phòng ${list.scope}` : ''}</h3>
                    <button type="button" className="rp-modal-x" aria-label="Đóng" onClick={() => setList(null)}>✕</button>
                  </div>
                  <div className="tbl-wrap rp-list-wrap">
                    <table className="tbl rp-tbl">
                      <thead><tr><th>Tiêu đề</th><th>Người thực hiện</th><th>Hạn</th><th>Trạng thái</th></tr></thead>
                      <tbody>
                        {list.rows.map(r => (
                          <tr key={r.id} className="rp-row-clk" onClick={() => openTodo(r.id)}>
                            <td>{r.title}</td>
                            <td>{r.assignee || '—'}</td>
                            <td>{r.due || '—'}{r.overdue_days ? <span className="rp-od"> · quá {r.overdue_days} ngày</span> : null}</td>
                            <td>{r.status}</td>
                          </tr>
                        ))}
                        {list.rows.length === 0 && <tr><td colSpan={4} className="rp-empty">Không có công việc nào</td></tr>}
                      </tbody>
                    </table>
                  </div>
                  <p className="rp-list-note">Bấm vào từng dòng để xem nội dung chi tiết của công việc.</p>
                </>
              )}
          </div>
        </div>
      )}

      {todo && (
        <div className="rp-modal-back" onClick={() => setTodo(null)}>
          <div className="rp-modal" role="dialog" aria-modal="true" onClick={e => e.stopPropagation()}>
            {todo.loading ? <p className="rp-modal-load">Đang tải nội dung công việc…</p>
              : todo.error ? <p className="rp-err">Không mở được công việc. {todo.error}</p>
              : (
                <>
                  <div className="rp-modal-head">
                    <h3>{todo.title}</h3>
                    <button type="button" className="rp-modal-x" aria-label="Đóng" onClick={() => setTodo(null)}>✕</button>
                  </div>
                  <div className="rp-modal-meta">
                    <div><span>Phòng ban</span><b>{todo.department || '—'}</b></div>
                    <div><span>Người thực hiện</span><b>{todo.assignee_name || '—'}</b></div>
                    <div><span>Người giao</span><b>{todo.creator_name || '—'}</b></div>
                    <div><span>Trạng thái</span><b>{TODO_STATUS[todo.status] || todo.status || '—'}</b></div>
                    <div><span>Ưu tiên</span><b>{todo.priority || '—'}</b></div>
                    <div><span>Hạn</span><b>{todo.due || '—'}</b></div>
                    <div><span>Ngày tạo</span><b>{todo.created || '—'}</b></div>
                    {todo.completed && <div><span>Hoàn thành</span><b>{todo.completed}</b></div>}
                  </div>
                  <div className="rp-modal-lb">Nội dung công việc</div>
                  <div className="rp-modal-desc">{todo.description || '(Chưa có nội dung mô tả)'}</div>
                  {todo.tags ? <div className="rp-modal-tags">Tags: {String(todo.tags)}</div> : null}
                </>
              )}
          </div>
        </div>
      )}
    </div>
  )
}
