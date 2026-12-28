import React, { useRef, useState } from 'react'
import { BookOpen, Download, Plus } from 'lucide-react'
import { cases, labels, newRun, reportCsv, screens } from '../utils/studioHandbook'
import './StudioHandbook.css'

const groups = [...new Set(cases.map(c => c.group))]
const date = iso => new Date(iso).toLocaleString('vi-VN')
function read(key) {
  try {
    const raw = localStorage.getItem(key)
    const data = JSON.parse(raw)
    if (data === null) return { runs: [newRun()], raw }
    if (Array.isArray(data) && data.length && data.every(r => r.started && r.results)) return { runs: data, raw }
  } catch { /* Browser storage may be disabled. */ }
  return { runs: [newRun()], unavailable: true }
}

function download(run) {
  const url = URL.createObjectURL(new Blob([reportCsv(run)], { type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = 'Studio-UAT-' + run.started.replaceAll(':', '-') + '.csv'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}

export default function StudioHandbook({ openTab }) {
  const key = 'gf.studio.uat.v1.' + sessionStorage.getItem('user_code')
  const [initial] = useState(() => read(key))
  const saved = useRef(initial.raw)
  const [runs, setRuns] = useState(initial.runs)
  const [failed, setFailed] = useState(initial.unavailable)
  const [index, setIndex] = useState(0)
  const [group, setGroup] = useState('')
  const [status, setStatus] = useState('')
  const [search, setSearch] = useState('')
  const [active, setActive] = useState('')
  const run = runs[index]
  const result = c => run.results[c.id]?.status || 'pending'
  const count = value => cases.filter(c => result(c) === value).length
  const completed = count('pass') + count('fail')
  const filtered = cases.filter(c => (!group || c.group === group) && (!status || result(c) === status) &&
    [c.id,c.group,c.title,c.setup].join(' ').toLowerCase().includes(search.trim().toLowerCase()))
  const current = filtered.find(c => c.id === active) || filtered[0]
  const entry = run.results[current?.id] || {}
  function save(next) {
    setRuns(next)
    if (initial.unavailable) return
    try {
      if (localStorage.getItem(key) !== saved.current) {
        setFailed(true)
        return
      }
      const raw = JSON.stringify(next)
      localStorage.setItem(key, raw)
      saved.current = raw
      setFailed(false)
    } catch { setFailed(true) }
  }
  function update(patch) {
    const record = { ...entry, ...patch, time: new Date().toISOString() }
    save(runs.map((r,i) => i === index ? { ...r, results: { ...r.results, [current.id]: record } } : r))
    if (patch.status && status) setStatus('')
    setActive(current.id)
  }
  function resetFilters() {
    setSearch(''); setGroup(''); setStatus(''); setActive('')
  }
  return <section className="abs-guide">
    <div className="abs-card">
      <div className="uat-bar">
        <h2><BookOpen size={20} aria-hidden /> Sổ tay kiểm thử</h2>
        <select aria-label="Đợt kiểm thử" value={index} onChange={e => { setIndex(Number(e.target.value)); resetFilters() }}>
          {runs.map((r,i) => <option key={r.started} value={i}>Đợt {runs.length-i} · {date(r.started)}</option>)}
        </select>
        <button onClick={() => { save([newRun(), ...runs]); setIndex(0); resetFilters() }}><Plus size={16} />Đợt mới</button>
        <button className="uat-primary" onClick={() => download(run)}><Download size={16} />Xuất CSV</button>
      </div>
      <p>30 ca nghiệp vụ và 7 ca Agent Todo. Đợt mới chỉ tạo phiếu trống, giữ nguyên các đợt cũ và nhiệm vụ trên hệ thống.</p>
      <details>
        <summary>Hướng dẫn 8 màn hình và cách chấm kết quả</summary>
        <ol>
          <li>Chọn một ca và chuẩn bị dữ liệu. Nếu thiếu điều kiện, ghi lý do. Không tạo lỗi trên hệ thống thật.</li>
          <li>Mở màn hình liên quan rồi quay lại Sổ tay kiểm thử. Đối chiếu chứng từ cùng kỳ. Danh sách gợi ý chỉ là mẫu, không đủ để kết luận một bản ghi không tồn tại.</li>
          <li>Ghi nhận kết quả thực tế, chọn trạng thái và xuất CSV khi cần chia sẻ. Chỉ dùng mã tham chiếu ẩn danh.</li>
        </ol>
        <dl>{screens.map(([name,info]) => <React.Fragment key={name}><dt>{name}</dt><dd>{info}</dd></React.Fragment>)}</dl>
      </details>
      <div className="uat-bar uat-stats">
        <strong>Đã chấm {completed}/{cases.length}</strong>
        <progress max={cases.length} value={completed} aria-label="Tiến độ kiểm thử" />
        {Object.entries(labels).map(([k,name]) => <span key={k} data-state={k}>{name} {count(k)}</span>)}
      </div>
      {failed ? <p role="alert">Chưa lưu được hoặc dữ liệu đã đổi ở tab khác. Hãy xuất CSV trước khi tải lại.</p> :
        <p>Tự lưu theo tài khoản trên trình duyệt này. Không nhập dữ liệu nhạy cảm. CSV gồm toàn bộ 37 ca của đợt đang chọn.</p>}
    </div>
    <div className="uat-bar uat-filters">
      <input type="search" aria-label="Tìm ca kiểm thử" placeholder="Tìm mã, tình huống…" value={search} onChange={e => setSearch(e.target.value)} />
      <select value={group} aria-label="Nhóm nghiệp vụ" onChange={e => setGroup(e.target.value)}>
        <option value="">Tất cả nhóm</option>{groups.map(g => <option key={g}>{g}</option>)}
      </select>
      <select value={status} aria-label="Lọc kết quả" onChange={e => setStatus(e.target.value)}>
        <option value="">Tất cả kết quả</option>{Object.entries(labels).map(([k,name]) => <option key={k} value={k}>{name}</option>)}
      </select>
      <button onClick={resetFilters}>Xóa bộ lọc</button>
    </div>
    {!current ? <p role="status">Không tìm thấy ca phù hợp. Hãy xóa bộ lọc.</p> :
      <div className="uat-columns">
        <div className="uat-list" aria-label="Ca kiểm thử">
          {filtered.map(c => <button key={c.id} aria-pressed={c.id === current.id} onClick={() => setActive(c.id)}>
            <small>{c.id} · {c.group}</small><span data-state={result(c)}>{labels[result(c)]}</span>
            <strong>{c.title}</strong>
          </button>)}
        </div>
        <article className="abs-card">
          <small>{current.id} · {current.source}</small>
          <h2>{current.title}</h2>
          <h3>Chuẩn bị</h3><p>{current.setup}</p>
          <h3>Thao tác</h3><p>{current.steps}</p>
          <button onClick={() => openTab(current.tab)}>Mở {current.tab === 'review' ? 'Điều hành' : 'Agent Todo'} →</button>
          <div className="uat-expected"><strong>Kết quả mong đợi</strong><p>{current.expected}</p></div>
          <label>Ghi nhận thực tế
            <textarea value={entry.note || ''} rows={3} maxLength={1200} onChange={e => update({ note:e.target.value })}
              placeholder="Mốc đối chiếu, kết quả, sai lệch hoặc lý do chưa thử được…" />
          </label>
          <div className="uat-bar">{Object.entries(labels).map(([k,name]) =>
            <button key={k} aria-pressed={k === result(current)} onClick={() => update({ status:k })}>{name}</button>)}</div>
          {entry.time && <p role="status">{failed ? 'Chưa lưu' : 'Đã lưu'} · {date(entry.time)}</p>}
        </article>
      </div>}
  </section>
}
