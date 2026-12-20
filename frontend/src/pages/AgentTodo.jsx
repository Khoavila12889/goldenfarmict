import React, { useEffect, useState } from 'react'
import api, { apiErrorMessage } from '../services/api'

// Agent Todo — bộ agent giao việc giống Todo, tách riêng admin nghiên cứu.
// Giao việc cho agent theo phòng ban thật, agent chạy ra đề xuất + tờ trình,
// anh duyệt mới chốt. Mọi thao tác có log. Không gửi khách, không giao dịch.
const STATUS_LABEL = { todo: 'Chờ agent', doing: 'Agent đang xử lý', cho_duyet: 'Chờ anh duyệt', done: 'Đã xong', rejected: 'Đã từ chối' }
const PRIO_LABEL = { high: 'Ưu tiên cao', medium: 'Trung bình', low: 'Thấp' }
const dmy = (v) => { const t = String(v || '').slice(0, 10); return t.length === 10 && t[4] === '-' ? `${t.slice(8, 10)}/${t.slice(5, 7)}/${t.slice(0, 4)}` : t }
const dt = (v) => { const s = String(v || ''); return s ? `${dmy(s)} ${s.slice(11, 16)}` : '' }

export default function AgentTodo() {
  const [meta, setMeta] = useState(null)
  const [tasks, setTasks] = useState([])
  const [filter, setFilter] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [form, setForm] = useState({ title: '', description: '', department: '', agent_id: '', priority: 'medium', due_date: '' })
  const [openId, setOpenId] = useState(null)
  const [logs, setLogs] = useState({})

  async function load(st = filter) {
    setError('')
    try {
      const [m, t] = await Promise.all([
        api.get('/ai-business-studio/agent-tasks/meta'),
        api.get('/ai-business-studio/agent-tasks' + (st ? `?status=${st}` : '')),
      ])
      setMeta(m.data); setTasks(t.data.tasks || [])
    } catch (e) { setError(apiErrorMessage(e)) }
  }
  useEffect(() => { load('') }, []) // eslint-disable-line

  function pickDept(name) {
    const d = (meta?.departments || []).find(x => x.name === name)
    setForm(f => ({ ...f, department: name, agent_id: d?.agent_id || f.agent_id }))
  }

  async function create() {
    if (!form.title.trim()) { setError('Nhập tiêu đề việc trước anh'); return }
    setBusy('create')
    try {
      await api.post('/ai-business-studio/agent-tasks', form)
      setForm({ title: '', description: '', department: form.department, agent_id: form.agent_id, priority: 'medium', due_date: '' })
      await load()
    } catch (e) { setError(apiErrorMessage(e)) } finally { setBusy('') }
  }

  async function act(task, action) {
    setBusy(task.id + action)
    try {
      if (action === 'delete') {
        if (!window.confirm(`Xoá việc "${task.title}"?`)) return
        await api.delete(`/ai-business-studio/agent-tasks/${task.id}`)
      } else if (action === 'reject') {
        const note = window.prompt('Lý do từ chối / yêu cầu làm lại:', '') || ''
        await api.post(`/ai-business-studio/agent-tasks/${task.id}/reject`, { note })
      } else {
        await api.post(`/ai-business-studio/agent-tasks/${task.id}/${action}`, {})
      }
      await load()
      if (openId === task.id) await toggleLogs(task.id, true)
    } catch (e) { setError(apiErrorMessage(e)) } finally { setBusy('') }
  }

  async function toggleLogs(id, force) {
    if (openId === id && !force) { setOpenId(null); return }
    setOpenId(id)
    try {
      const r = await api.get(`/ai-business-studio/agent-tasks/${id}`)
      setLogs(l => ({ ...l, [id]: r.data.logs || [] }))
    } catch (e) { setError(apiErrorMessage(e)) }
  }

  const counts = meta?.counts || {}
  return (
    <>
      <section className="abs-card">
        <h2>Agent Todo — giao việc cho agent theo phòng ban</h2>
        <p>Tách riêng admin nghiên cứu. Giao việc → agent xử lý trên dữ liệu ITG/CRM/kho thật → đề xuất + tờ trình → anh duyệt mới chốt. Không gửi khách, không giao dịch.</p>
        <div className="abs-chips">
          <button className={!filter ? 'abs-chipbtn active' : 'abs-chipbtn'} onClick={() => { setFilter(''); load('') }}>Tất cả</button>
          {(meta?.statuses || []).map(s => (
            <button key={s.key} className={filter === s.key ? 'abs-chipbtn active' : 'abs-chipbtn'}
              onClick={() => { setFilter(s.key); load(s.key) }}>{s.label}{counts[s.key] ? ` (${counts[s.key]})` : ''}</button>
          ))}
        </div>
      </section>

      <section className="abs-card">
        <h3>Giao việc mới</h3>
        <div className="abs-form">
          <input placeholder="Tiêu đề việc, VD: Kiểm tra khách chưa mua lại KD - Siêu thị" value={form.title}
            onChange={e => setForm({ ...form, title: e.target.value })} />
          <textarea rows={3} placeholder="Mô tả / dữ kiện: khách, sản phẩm, số lượng, hạn… Thiếu dữ kiện agent ghi [CẦN DỮ LIỆU], không tự bịa."
            value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} />
          <div className="abs-form-row">
            <select value={form.department} onChange={e => pickDept(e.target.value)}>
              <option value="">— Phòng ban —</option>
              {(meta?.departments || []).map(d => (
                <option key={d.id} value={d.name}>{d.name} · {d.staff} NV{d.head_name ? ` · TP ${d.head_name}` : ''}</option>
              ))}
            </select>
            <select value={form.agent_id} onChange={e => setForm({ ...form, agent_id: e.target.value })}>
              <option value="">— Agent (tự theo phòng ban) —</option>
              {(meta?.agents || []).map(a => <option key={a.id} value={a.id}>{a.name} · {a.dept}</option>)}
            </select>
          </div>
          <div className="abs-form-row">
            <select value={form.priority} onChange={e => setForm({ ...form, priority: e.target.value })}>
              <option value="high">Ưu tiên cao</option><option value="medium">Trung bình</option><option value="low">Thấp</option>
            </select>
            <input type="date" value={form.due_date} onChange={e => setForm({ ...form, due_date: e.target.value })} />
          </div>
          <button className="abs-btn" disabled={busy === 'create'} onClick={create}>Giao việc cho agent</button>
        </div>
      </section>

      {error && <div className="abs-error">{error}</div>}
      {!meta && !error && <div className="abs-card">Đang tải Agent Todo…</div>}
      {meta && tasks.length === 0 && <div className="abs-card">Chưa có việc nào ở trạng thái này.</div>}

      {tasks.map(t => (
        <section className="abs-card abs-task" key={t.id}>
          <div className="abs-task-head">
            <div>
              <strong>#{t.id} {t.title}</strong>
              <div className="abs-muted">{t.department || '—'} · {t.agent_name} · {PRIO_LABEL[t.priority] || t.priority}
                {t.due_date ? ` · Hạn ${dmy(t.due_date)}` : ''} · Tạo {dt(t.created_at)}</div>
            </div>
            <span className={`abs-status st-${t.status}`}>{STATUS_LABEL[t.status] || t.status}</span>
          </div>
          {t.description && <p>{t.description}</p>}
          {t.proposal && (
            <div className="abs-proposal">
              <strong>Đề xuất của agent</strong>
              <p>{t.proposal}</p>
              {t.dossier?.facts?.length > 0 && (
                <>
                  <strong>Số liệu thật kèm nguồn</strong>
                  <ul>{t.dossier.facts.map((f, i) => <li key={i}>{f}</li>)}</ul>
                </>
              )}
              {t.dossier?.options?.length > 0 && (
                <>
                  <strong>Phương án</strong>
                  <ul>{t.dossier.options.map(o => <li key={o.key}><b>{o.key}. {o.label}:</b> {o.detail}</li>)}</ul>
                </>
              )}
              {t.dossier?.risks?.length > 0 && <p className="abs-muted">Rủi ro: {t.dossier.risks.join(' ')}</p>}
              {t.dossier?.recommendation && <p><b>Khuyến nghị:</b> {t.dossier.recommendation}</p>}
            </div>
          )}
          {t.decision_note && <p className="abs-muted">Quyết định: {t.decision_note}{t.decided_by ? ` (${t.decided_by})` : ''}</p>}
          <div className="abs-task-actions">
            {(t.status === 'todo' || t.status === 'rejected') && (
              <button className="abs-btn" disabled={!!busy} onClick={() => act(t, 'run')}>Chạy agent</button>
            )}
            {t.status === 'cho_duyet' && (
              <>
                <button className="abs-btn" disabled={!!busy} onClick={() => act(t, 'approve')}>Duyệt</button>
                <button className="abs-btn ghost" disabled={!!busy} onClick={() => act(t, 'reject')}>Từ chối</button>
              </>
            )}
            <button className="abs-btn ghost" onClick={() => toggleLogs(t.id)}>{openId === t.id ? 'Ẩn log' : 'Log'}</button>
            <button className="abs-btn ghost danger" disabled={!!busy} onClick={() => act(t, 'delete')}>Xoá</button>
          </div>
          {openId === t.id && (
            <div className="abs-log">
              {(logs[t.id] || []).map(l => (
                <div key={l.id}><span>{dt(l.created_at)}</span> <b>{l.actor}</b> · {l.action}{l.detail ? ` — ${l.detail}` : ''}</div>
              ))}
              {(logs[t.id] || []).length === 0 && <div>Chưa có log.</div>}
            </div>
          )}
        </section>
      ))}
    </>
  )
}
