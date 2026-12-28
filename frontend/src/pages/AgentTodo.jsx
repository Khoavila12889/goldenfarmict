import { BadgeCheck, History, Pause, Play, RotateCcw, Trash2, X, Plus, Target, LockKeyhole } from 'lucide-react'
import { ActivityLog, RoleMark, TaskStages, timeLabel } from './StudioActivity'
import AgentTaskBoard from './AgentTaskBoard'
import React, { useEffect, useState } from 'react'
import api, { apiErrorMessage } from '../services/api'
import FactCards from './FactCards'

// Agent Todo — giao việc cho agent theo phòng ban, quản trị kiểu Paperclip:
// mục tiêu/KPI gắn việc, ngân sách AI, routine quét việc thật, thread/blocker,
// khóa nhận việc, pause/reassign, eval skill. Tách riêng admin nghiên cứu.
// Agent chỉ đề xuất + tờ trình, anh duyệt mới chốt. Không gửi khách, không giao dịch.
const STATUS_LABEL = { todo: 'Chờ agent', doing: 'Agent đang xử lý', cho_duyet: 'Chờ anh duyệt', blocked: 'Đang vướng', paused: 'Tạm dừng', done: 'Đã xong', rejected: 'Đã từ chối' }
const PRIO_LABEL = { high: 'Ưu tiên cao', medium: 'Trung bình', low: 'Thấp' }
const dmy = (v) => { const t = String(v || '').slice(0, 10); return t.length === 10 && t[4] === '-' ? `${t.slice(8, 10)}/${t.slice(5, 7)}/${t.slice(0, 4)}` : t }
const dt = (v) => { const s = String(v || ''); return s ? `${dmy(s)} ${s.slice(11, 16)}` : '' }
const money = (v) => `${Number(v || 0).toLocaleString('vi-VN')} đ`

export default function AgentTodo({ desktop = false }) {
  const showTime = desktop ? value => timeLabel(value, true) : dt
  const [meta, setMeta] = useState(null)
  const [tasks, setTasks] = useState([])
  const [filter, setFilter] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState('')
  const [form, setForm] = useState({ title: '', description: '', department: '', agent_id: '', priority: 'medium', due_date: '', goal_id: '', kpi_note: '' })
  const [goalForm, setGoalForm] = useState({ title: '', kpi_name: '', kpi_target: '' })
  const [budgetInput, setBudgetInput] = useState('')
  const [openId, setOpenId] = useState(null)
  const [detail, setDetail] = useState({})
  const [comment, setComment] = useState({})
  const [showForm, setShowForm] = useState(false)
  const [showGov, setShowGov] = useState(!desktop)

  async function load(st = filter) {
    setError('')
    try {
      const [m, t] = await Promise.all([
        api.get('/ai-business-studio/agent-tasks/meta'),
        api.get('/ai-business-studio/agent-tasks' + (st ? `?status=${st}` : '')),
      ])
      setMeta(m.data); setTasks(t.data.tasks || [])
      setBudgetInput(String(m.data.budget?.monthly_limit_vnd ?? ''))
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
      await api.post('/ai-business-studio/agent-tasks', { ...form, goal_id: form.goal_id ? Number(form.goal_id) : null })
      setForm({ title: '', description: '', department: form.department, agent_id: form.agent_id, priority: 'medium', due_date: '', goal_id: form.goal_id, kpi_note: '' })
      setNotice('Đã giao việc cho agent.')
      await load()
    } catch (e) { setError(apiErrorMessage(e)) } finally { setBusy('') }
  }

  async function act(task, action, payload = {}) {
    setBusy(task.id + action)
    try {
      if (action === 'delete') {
        if (!window.confirm(`Xoá việc "${task.title}"?`)) return
        await api.delete(`/ai-business-studio/agent-tasks/${task.id}`)
      } else if (action === 'reject') {
        const note = window.prompt('Lý do từ chối / yêu cầu làm lại:', '') || ''
        await api.post(`/ai-business-studio/agent-tasks/${task.id}/reject`, { note })
      } else if (action === 'blocker') {
        const body = window.prompt('Vướng ở đâu, thiếu dữ kiện gì, ai bổ sung:', '') || ''
        if (!body) return
        await api.post(`/ai-business-studio/agent-tasks/${task.id}/blocker`, { body })
      } else if (action === 'unblock') {
        const body = window.prompt('Đã gỡ vướng thế nào:', 'Đã bổ sung dữ kiện') || ''
        await api.post(`/ai-business-studio/agent-tasks/${task.id}/unblock`, { body })
      } else {
        await api.post(`/ai-business-studio/agent-tasks/${task.id}/${action}`, payload)
      }
      await load()
      if (openId === task.id) await toggleDetail(task.id, true)
    } catch (e) { setError(apiErrorMessage(e)) } finally { setBusy('') }
  }

  async function toggleDetail(id, force) {
    if (openId === id && !force) { setOpenId(null); return }
    setOpenId(id)
    try {
      const r = await api.get(`/ai-business-studio/agent-tasks/${id}`)
      setDetail(d => ({ ...d, [id]: r.data }))
    } catch (e) { setError(apiErrorMessage(e)) }
  }

  async function sendComment(task) {
    const body = (comment[task.id] || '').trim()
    if (!body) return
    setBusy(task.id + 'comment')
    try {
      await api.post(`/ai-business-studio/agent-tasks/${task.id}/comment`, { body })
      setComment(c => ({ ...c, [task.id]: '' }))
      await toggleDetail(task.id, true)
    } catch (e) { setError(apiErrorMessage(e)) } finally { setBusy('') }
  }

  async function gov(action, fn) {
    setBusy(action); setError(''); setNotice('')
    try { const msg = await fn(); if (msg) setNotice(msg); await load() }
    catch (e) { setError(apiErrorMessage(e)) } finally { setBusy('') }
  }

  const counts = meta?.counts || {}
  const budget = meta?.budget || {}
  const ST_ORDER = { cho_duyet: 0, blocked: 1, doing: 2, todo: 3, paused: 4, rejected: 5, done: 6 }
  const sortedTasks = [...tasks].sort((a, b) =>
    (ST_ORDER[a.status] ?? 9) - (ST_ORDER[b.status] ?? 9) || b.id - a.id)
  const evalBySkill = {}
  ;(meta?.skill_evals || []).forEach(e => { evalBySkill[e.skill_id] = e })
  const agentName = (id) => (meta?.agents || []).find(a => a.id === id)?.name || id

  const taskForm = showForm && (
        <section className="abs-card">
          <h3>Giao việc mới</h3>
          <div className="abs-form">
            <input placeholder="Tiêu đề việc, VD: Kiểm tra khách chưa mua lại KD - Siêu thị" value={form.title}
              onChange={e => setForm({ ...form, title: e.target.value })} />
            <textarea rows={3} placeholder="Mô tả / dữ kiện: khách, sản phẩm, số lượng, hạn… Thiếu dữ kiện agent ghi [CẦN DỮ LIỆU], không tự bịa."
              value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} />
            <div className="abs-form-row">
              <select value={form.goal_id} onChange={e => setForm({ ...form, goal_id: e.target.value })}>
                <option value="">— Mục tiêu / KPI —</option>
                {(meta?.goals || []).map(g => <option key={g.id} value={g.id}>🎯 {g.title}</option>)}
              </select>
              <input placeholder="KPI của việc này, VD: liên hệ 5 khách trong 24 giờ" value={form.kpi_note}
                onChange={e => setForm({ ...form, kpi_note: e.target.value })} />
            </div>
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
  )

  return (
    <>
      <section className="abs-card at-heading">
        <h2>Agent Todo — điều hành đội agent theo phòng ban</h2>
        {!desktop && <p>Chỉ admin nghiên cứu. Việc gắn mục tiêu/KPI → agent xử lý trên dữ liệu ITG/CRM/kho thật → đề xuất + tờ trình → anh duyệt mới chốt. Không gửi khách, không giao dịch.</p>}
        <div className="abs-chips">
          <button className={!filter ? 'abs-chipbtn active' : 'abs-chipbtn'} onClick={() => { setFilter(''); load('') }}>Tất cả</button>
          {(meta?.statuses || []).map(s => (
            <button key={s.key} className={filter === s.key ? 'abs-chipbtn active' : 'abs-chipbtn'}
              onClick={() => { setFilter(s.key); load(s.key) }}>{s.label}{counts[s.key] ? ` (${counts[s.key]})` : ''}</button>
          ))}
        </div>
        {!desktop && counts.cho_duyet > 0 && !filter && (
          <p className="abs-muted"><b>{counts.cho_duyet} việc chờ anh duyệt</b> — việc mới nhất ở ngay đầu danh sách bên dưới.</p>
        )}
        <div className="abs-task-actions">
          {desktop && <button className="abs-btn ghost" disabled={!!busy} onClick={() => load()}>{desktop && <RotateCcw size={15}/>}Làm mới</button>}
          <button className="abs-btn" onClick={() => {
            if (desktop && !showForm) setShowGov(false)
            setShowForm(v => !v)
          }}>{desktop && !showForm && <Plus size={15}/>}{showForm ? 'Ẩn form giao việc' : desktop ? 'Giao việc mới' : '＋ Giao việc mới'}</button>
          <button className="abs-btn ghost" onClick={() => setShowGov(v => !v)}>{showGov ? 'Ẩn bảng điều hành' : 'Bảng điều hành'}</button>
        </div>
      </section>

      {error && <div className="abs-error">{error}</div>}
      {notice && <div className="abs-notice">{notice}</div>}
      {!meta && !error && <div className="abs-card">Đang tải Agent Todo…</div>}

      {desktop && taskForm}
      {desktop && meta && !showGov && !showForm && (
        <AgentTaskBoard tasks={sortedTasks} agents={meta.agents || []} labels={STATUS_LABEL} />
      )}
      {meta && showGov && (
        <div className="abs-gov">
          <section className="abs-card">
            <h3>🎯 Mục tiêu / KPI</h3>
            {(meta.goals || []).map(g => (
              <div className="abs-row" key={g.id}>
                <span><b>{g.title}</b><br />{g.kpi_name}: {g.kpi_target}</span>
                <em>{g.open_tasks} việc mở · {g.done_tasks} xong</em>
              </div>
            ))}
            <div className="abs-form">
              <input placeholder="Mục tiêu mới, VD: Tăng khách mua lại KD - Siêu thị" value={goalForm.title}
                onChange={e => setGoalForm({ ...goalForm, title: e.target.value })} />
              <div className="abs-form-row">
                <input placeholder="KPI đo bằng gì" value={goalForm.kpi_name}
                  onChange={e => setGoalForm({ ...goalForm, kpi_name: e.target.value })} />
                <input placeholder="Mức đích" value={goalForm.kpi_target}
                  onChange={e => setGoalForm({ ...goalForm, kpi_target: e.target.value })} />
              </div>
              <button className="abs-btn ghost" disabled={busy === 'goal'} onClick={() => gov('goal', async () => {
                if (!goalForm.title.trim()) throw new Error('Nhập tên mục tiêu trước anh')
                await api.post('/ai-business-studio/agent-tasks/goals', goalForm)
                setGoalForm({ title: '', kpi_name: '', kpi_target: '' })
                return 'Đã thêm mục tiêu/KPI.'
              })}>Thêm mục tiêu</button>
            </div>
          </section>

          <section className="abs-card">
            <h3>💰 Ngân sách AI tháng</h3>
            <div className="abs-row"><span>Đã dùng tháng này</span><em>{money(budget.spent_vnd)} / {money(budget.monthly_limit_vnd)}</em></div>
            <div className="abs-progress"><div style={{ width: `${Math.min(100, budget.pct_used || 0)}%` }} /></div>
            <p className="abs-muted">{budget.runs_month || 0} lượt agent chạy · token vào {budget.tokens_in || 0} / ra {budget.tokens_out || 0}
              {budget.hard_stop ? ' · ĐÃ CHẠM NGÂN SÁCH — agent dừng cứng' : ` · cảnh báo ở ${budget.warn_pct || 80}%`}</p>
            <p className="abs-muted">{budget.note}</p>
            {(budget.by_agent || []).map(b => (
              <div className="abs-row" key={b.agent_id}><span>{agentName(b.agent_id)}</span><em>{b.runs} lượt · {money(b.cost_vnd)}</em></div>
            ))}
            <div className="abs-form-row">
              <input inputMode="numeric" placeholder="Giới hạn tháng (đ)" value={budgetInput}
                onChange={e => setBudgetInput(e.target.value.replace(/[^0-9]/g, ''))} />
              <button className="abs-btn ghost" disabled={busy === 'budget'} onClick={() => gov('budget', async () => {
                await api.put('/ai-business-studio/agent-tasks/budget', { monthly_limit_vnd: Number(budgetInput || 0) })
                return 'Đã cập nhật ngân sách AI tháng.'
              })}>Lưu ngân sách</button>
            </div>
          </section>

          <section className="abs-card">
            <h3>🔁 Routine quét việc thật</h3>
            {(meta.routines || []).map(r => (
              <div className="abs-row" key={r.id}>
                <span><b>{r.name}</b> {r.enabled ? '' : '(đang tắt)'}<br />
                  Mục tiêu: {r.goal_title}<br />
                  {r.last_run_at ? `Quét cuối ${showTime(r.last_run_at)} — ${r.last_result}` : 'Chưa quét lần nào'}</span>
                <span className="abs-row-btns">
                  <button className="abs-btn ghost" disabled={busy === 'routine' + r.id}
                    onClick={() => gov('routine' + r.id, async () => {
                      const res = await api.post(`/ai-business-studio/agent-tasks/routines/${r.id}/run`, {})
                      return `${r.name}: ${res.data.result}`
                    })}>Quét ngay</button>
                  <button className="abs-btn ghost" disabled={busy === 'rtoggle' + r.id}
                    onClick={() => gov('rtoggle' + r.id, async () => {
                      await api.post(`/ai-business-studio/agent-tasks/routines/${r.id}/toggle`, {})
                      return r.enabled ? `Đã tắt ${r.name}.` : `Đã bật ${r.name}.`
                    })}>{r.enabled ? 'Tắt' : 'Bật'}</button>
                </span>
              </div>
            ))}
            <p className="abs-muted">Routine tự quét khi anh mở Studio nếu quá 24 giờ chưa quét, tạo việc thật, chống trùng việc đang mở. Không tự gửi khách.</p>
          </section>

          <section className="abs-card">
            <h3>🧪 Eval skill</h3>
            {(meta.skills || []).map(s => {
              const e = evalBySkill[s.id]
              return (
                <div className="abs-row" key={s.id}>
                  <span>{s.name}</span>
                  <em>{e ? `${e.score}/100 · đạt ${e.passed}/${e.total} · v${e.version} · ${showTime(e.created_at)}` : 'chưa eval'}</em>
                </div>
              )
            })}
            <button className="abs-btn ghost" disabled={busy === 'eval'} onClick={() => gov('eval', async () => {
              const res = await api.post('/ai-business-studio/agent-tasks/skill-evals/run', {})
              const avg = Math.round((res.data.evals || []).reduce((a, x) => a + x.score, 0) / Math.max(1, (res.data.evals || []).length))
              return `Đã eval ${(res.data.evals || []).length} skill trên dữ kiện thật, điểm trung bình ${avg}/100. ${res.data.note || ''}`
            })}>Chạy eval skill</button>
          </section>

          <section className="abs-card">
            <h3>🏢 Sơ đồ báo cáo agent</h3>
            {(meta.agents || []).map(a => (
              <div className="abs-row" key={a.id}>
                <span><b>{a.name}</b> · {a.dept}<br />{a.output}</span>
                <em>{a.reports_to ? `báo cáo ${agentName(a.reports_to)}` : 'điều phối toàn đội'}</em>
              </div>
            ))}
            <p className="abs-muted">Việc vượt quyền (giá/chiết khấu/thanh toán/gửi tin/cam kết tồn-giao) leo cấp về CEO Orchestrator và dừng ở cổng anh duyệt.</p>
          </section>
        </div>
      )}

      {meta && tasks.length === 0 && <div className="abs-card">Chưa có việc nào ở trạng thái này.</div>}

      {sortedTasks.map(t => {
        const d = detail[t.id] || {}
        return (
          <section className="abs-card abs-task" key={t.id} id={'agent-task-' + t.id} tabIndex={-1}>
            <div className="abs-task-head">
              {desktop && <RoleMark id={t.agent_id}/>}
              <div>
                <strong>#{t.id} {t.title}</strong>
                <div className="abs-muted">{t.department || '—'} · {t.agent_name} · {PRIO_LABEL[t.priority] || t.priority}
                  {t.due_date ? ` · Hạn ${dmy(t.due_date)}` : ''} · Tạo {showTime(t.created_at)}
                  {t.source && t.source !== 'manual' ? ` · Nguồn ${t.source}` : ''}</div>
                {t.goal_title && <div className="abs-goal">{desktop ? <Target size={15}/> : '🎯'} {t.goal_title}{t.kpi_note ? ` — ${t.kpi_note}` : ''}</div>}
                {t.locked_by && <div className="abs-muted">{desktop ? <LockKeyhole size={14}/> : '🔒'} Đang khóa nhận bởi {t.locked_by}{t.lock_expires_at ? ` tới ${showTime(t.lock_expires_at)}` : ''}</div>}
              </div>
              <span className={`abs-status st-${t.status}`}>{STATUS_LABEL[t.status] || t.status}</span>
            </div>
            {desktop && <TaskStages task={t}/>}
            {t.status === 'blocked' && t.blocker && <div className="abs-blocker">⛔ Đang vướng: {t.blocker}</div>}
            {t.description && <p className="abs-desc">{t.description}</p>}
            {t.proposal && (
              <div className="abs-proposal">
                <strong>Đề xuất của agent</strong>
                <p>{t.proposal}</p>
                {t.dossier?.facts?.length > 0 && (
                  <>
                    <strong>Số liệu thật kèm nguồn</strong>
                    <FactCards facts={t.dossier.facts} />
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
                <button className="abs-btn" disabled={!!busy} onClick={() => act(t, 'run')}>{desktop && <Play size={15}/>}Chạy agent</button>
              )}
              {t.status === 'cho_duyet' && (
                <>
                  <button className="abs-btn" disabled={!!busy} onClick={() => act(t, 'approve')}>{desktop && <BadgeCheck size={15}/>}Duyệt</button>
                  <button className="abs-btn ghost" disabled={!!busy} onClick={() => act(t, 'reject')}>{desktop && <X size={15}/>}Từ chối</button>
                </>
              )}
              {t.status === 'paused' && <button className="abs-btn" disabled={!!busy} onClick={() => act(t, 'resume')}>Tiếp tục</button>}
              {t.status === 'blocked' && <button className="abs-btn" disabled={!!busy} onClick={() => act(t, 'unblock')}>Gỡ vướng</button>}
              {['todo', 'doing', 'cho_duyet'].includes(t.status) && (
                <button className="abs-btn ghost" disabled={!!busy} onClick={() => act(t, 'pause')}>{desktop && <Pause size={15}/>}Tạm dừng</button>
              )}
              {t.status !== 'done' && t.status !== 'blocked' && (
                <button className="abs-btn ghost" disabled={!!busy} onClick={() => act(t, 'blocker')}>Báo vướng</button>
              )}
              {!t.locked_by && ['todo', 'rejected', 'cho_duyet'].includes(t.status) && (
                <button className="abs-btn ghost" disabled={!!busy} onClick={() => act(t, 'checkout')}>Khóa nhận việc</button>
              )}
              {t.locked_by && (
                <button className="abs-btn ghost" disabled={!!busy} onClick={() => act(t, 'release')}>Mở khóa</button>
              )}
              <select className="abs-reassign" value="" disabled={!!busy}
                onChange={e => { if (e.target.value) act(t, 'reassign', { agent_id: e.target.value }) }}>
                <option value="">Chuyển agent…</option>
                {(meta?.agents || []).filter(a => a.id !== t.agent_id).map(a => (
                  <option key={a.id} value={a.id}>{a.name} · {a.dept}</option>
                ))}
              </select>
              <button className="abs-btn ghost" onClick={() => toggleDetail(t.id)}>{desktop && <History size={15}/>}{openId === t.id ? 'Ẩn trao đổi/log' : 'Trao đổi / Log'}</button>
              <button className="abs-btn ghost danger" disabled={!!busy} onClick={() => act(t, 'delete')}>{desktop && <Trash2 size={15}/>}Xoá</button>
            </div>
            {openId === t.id && (
              <div className="abs-thread">
                <div className="studio-discussion">
                <strong>Trao đổi trong việc</strong>
                {(d.comments || []).map(c => (
                  <div className={`abs-comment kind-${c.kind}`} key={c.id}>
                    <span>{showTime(c.created_at)}</span> <b>{c.author}</b>
                    {c.kind === 'blocker' ? ' ⛔ vướng: ' : c.kind === 'resolution' ? ' ✅ gỡ vướng: ' : ': '}{c.body}
                  </div>
                ))}
                {(d.comments || []).length === 0 && <div className="abs-muted">Chưa có trao đổi.</div>}
                <div className="abs-form-row">
                  <input placeholder="Nhắn bổ sung dữ kiện / chỉ đạo cho việc này…" value={comment[t.id] || ''}
                    onChange={e => setComment(c => ({ ...c, [t.id]: e.target.value }))}
                    onKeyDown={e => { if (e.key === 'Enter') sendComment(t) }} />
                  <button className="abs-btn ghost" disabled={busy === t.id + 'comment'} onClick={() => sendComment(t)}>Gửi vào việc</button>
                </div>
                {(d.runs || []).length > 0 && (
                  <>
                    <strong>Lịch sử agent chạy</strong>
                    {(d.runs || []).map(r => (
                      <div className="abs-muted" key={r.id}>{showTime(r.created_at)} · {agentName(r.agent_id)} · {r.model} · {r.duration_ms} ms · token {r.tokens_in}/{r.tokens_out} · {money(r.cost_vnd)} · {STATUS_LABEL[r.status] || r.status}</div>
                    ))}
                  </>
                )}
                </div>
                {desktop ? <ActivityLog entries={d.logs || []}/> : <div className="abs-log">
                  {(d.logs || []).map(l => (
                    <div key={l.id}><span>{showTime(l.created_at)}</span> <b>{l.actor}</b> · {l.action}{l.detail ? ` — ${l.detail}` : ''}</div>
                  ))}
                  {(d.logs || []).length === 0 && <div>Chưa có log.</div>}
                </div>}
              </div>
            )}
          </section>
        )
      })}
      {!desktop && taskForm}
    </>
  )
}
