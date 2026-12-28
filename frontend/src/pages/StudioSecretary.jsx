import React, { useEffect, useState } from 'react'
import { Bell, ClipboardList, RefreshCw } from 'lucide-react'
import api, { apiErrorMessage } from '../services/api'
import { businessDate } from '../utils/studioDay'
import './StudioSecretary.css'

const filters = {
  attention: ['Cần chú ý', t => t.attention],
  late: ['Quá hạn', t => t.days !== null && t.days < 0],
  today: ['Hôm nay', t => t.days === 0],
  soon: ['Trong 2 ngày tới', t => t.days > 0 && t.days <= 2],
  blocked: ['Đang vướng', t => t.status === 'blocked'],
  unset: ['Chưa có hạn', t => t.days === null],
  issues: ['Vấn đề đã ghi', t => t.source === 'secretary'],
  all: ['Tất cả việc mở', () => true],
}
const statuses = { in_progress:'Đang làm', doing:'Đang xử lý', blocked:'Đang vướng', todo:'Chờ xử lý', paused:'Tạm dừng', rejected:'Cần làm lại', review:'Chờ kiểm tra', cho_duyet:'Chờ duyệt' }
const fmt = t => t.days === null ? 'Chưa có hạn' : t.due_date.split('-').reverse().join('/')
const initial = () => ({ department:'', title:'', description:'', due_date:businessDate() })

export default function StudioSecretary({ active, onCount, openTasks }) {
  const [report,setReport] = useState(null)
  const [tick,setTick] = useState(0)
  const [dept,setDept] = useState('')
  const [filter,setFilter] = useState('attention')
  const [form,setForm] = useState(initial)
  const [loading,setLoading] = useState(false)
  const [saving,setSaving] = useState(false)
  const [error,setError] = useState('')
  const [notice,setNotice] = useState('')
  const [draft,setDraft] = useState('')
  const refresh = () => setTick(n => n+1)

  useEffect(() => {
    let alive = true
    async function read() {
      setLoading(true)
      try {
        const { data } = await api.get('/ai-business-studio/secretary')
        if (!alive) return
        setReport(data)
        onCount(data.tasks.filter(t => t.attention).length)
        setError('')
      } catch (e) {
        if (alive) { setError(apiErrorMessage(e)); onCount(null) }
      } finally { if (alive) setLoading(false) }
    }
    read()
    const timer = setInterval(() => { if (!document.hidden) refresh() }, 300000)
    return () => { alive = false; clearInterval(timer) }
  }, [tick,active,onCount])

  async function save(issue) {
    const note = issue && window.prompt('Ghi cách xử lý vấn đề #' + issue.id)
    if (issue && !note?.trim()) return
    setSaving(true)
    setNotice('')
    try {
      if (issue) {
        await api.post('/ai-business-studio/secretary/' + issue.id + '/resolve', { note })
        setNotice('Đã lưu cách xử lý #' + issue.id + ' trong Agent Todo.')
      } else {
        const {data} = await api.post('/ai-business-studio/agent-tasks', {
          ...form, agent_id:'executive-secretary', source:'secretary',
        })
        setNotice('Đã ghi nhận vấn đề #' + data.task.id + ' trong Agent Todo.')
        setDept(form.department)
        setFilter('issues')
        setForm({ ...initial(), department:form.department })
      }
      setDraft('')
      refresh()
    } catch (e) { setNotice(apiErrorMessage(e)) } finally { setSaving(false) }
  }

  if (!active) return null
  const rows = report?.tasks || []
  const departments = report?.departments || []
  const choices = [...new Set([...departments,...rows.map(t => t.department)])].sort((a,b) => a.localeCompare(b,'vi'))
  const scoped = rows.filter(t => !dept || t.department === dept)
  const visible = scoped.filter(filters[filter][1])
  const choose = key => ({ value:form[key], onChange:e => setForm({ ...form, [key]:e.target.value }) })
  return <section className="sec-panel">
    <div className="sec-main abs-card">
      <div className="sec-heading">
        <h2><Bell size={19}/> Nhắc tiến độ phòng ban</h2>
        <button className="abs-chipbtn" onClick={refresh} disabled={loading}><RefreshCw size={15}/> Làm mới</button>
      </div>
      <p>Công việc phòng ban và Agent Todo · Bỏ qua việc cá nhân và nhãn TEST/UAT. Nhắc trong Studio, kiểm tra mỗi 5 phút khi trang đang hiển thị.</p>
      {error && <div className="abs-error" role="alert">Không thể cập nhật. {error}</div>}
      <div className="sec-heading">
        <select aria-label="Lọc phòng ban" value={dept} onChange={e => {setDept(e.target.value);setDraft('')}}>
          <option value="">Tất cả phòng ban</option>
          {choices.map(d => <option key={d} value={d}>{d} ({rows.filter(t => t.department === d && t.attention).length} cần chú ý)</option>)}
        </select>
        <small>{loading ? 'Đang kiểm tra…' : report && 'Lần đọc gần nhất · ' + new Date(report.read_at).toLocaleString('vi-VN',{timeZone:'Asia/Ho_Chi_Minh'})}</small>
      </div>
      {report && <>
        <div className="abs-chips">{Object.entries(filters).map(([key,[name,match]]) =>
          <button key={key} aria-pressed={filter===key} className={'abs-chipbtn'+(filter===key?' active':'')}
            onClick={() => {setFilter(key);setDraft('')}}>{name} · {scoped.filter(match).length}</button>)}</div>
        {!visible.length && <p>Không có việc trong nhóm này.</p>}
        <div className="sec-list">{visible.map(t =>
          <article key={t.source+':'+t.id}>
            <div>
              <small>{t.department} · {t.source === 'department' ? 'Công việc' : t.source === 'secretary' ? 'Vấn đề' : 'Agent Todo'} #{t.id}</small>
              <h3>{t.title}</h3>
              <p>{t.owner || 'Chưa phân công'} · {statuses[t.status] || t.status} · Hạn {fmt(t)}</p>
              {t.detail && <p>{t.detail}</p>}
            </div>
            <div className="sec-actions">
              {t.days < 0 && <b>Trễ {-t.days} ngày</b>}
              <button className="abs-chipbtn" onClick={() => setDraft(
                'Gửi ' + t.department + ', vui lòng cập nhật tiến độ “' + t.title + '” (#' + t.id + ')' +
                (t.days === null ? '' : ', hạn ' + fmt(t)) + '. Nhờ bộ phận xác nhận phần đã hoàn thành, vướng mắc và ngày dự kiến hoàn tất.'
              )}>Soạn nhắc</button>
              {t.source === 'secretary' && t.status === 'todo' &&
                <button className="abs-chipbtn" disabled={saving} onClick={() => save(t)}>Đã xử lý</button>}
            </div>
          </article>)}</div>
      </>}
    </div>
    <aside>
      {notice && <div role="status" className="abs-notice">{notice}</div>}
      {draft && <section className="abs-card">
        <h2>Nháp nhắc tiến độ</h2>
        <textarea rows={5} aria-label="Nháp nhắc tiến độ" value={draft} onChange={e => setDraft(e.target.value)}/>
        <button className="abs-btn" onClick={async () => {
          try { await navigator.clipboard.writeText(draft); setNotice('Đã sao chép nháp. Chưa gửi tin.') }
          catch { setNotice('Hãy chọn nội dung và sao chép thủ công.') }
        }}>Sao chép nháp</button>
        <button className="abs-btn ghost" onClick={() => setDraft('')}>Đóng</button>
      </section>}
      <form className="abs-card" onSubmit={e => {e.preventDefault();save()}}>
        <h2><ClipboardList size={19}/> Ghi nhận vấn đề</h2>
        <label>Phòng ban phụ trách<select required {...choose('department')}>
          <option value="">Chọn phòng ban</option>{departments.map(d => <option key={d}>{d}</option>)}
        </select></label>
        <label>Vấn đề phát sinh<input required maxLength={300} placeholder="Nội dung cần theo dõi" {...choose('title')}/></label>
        <label>Chi tiết<textarea rows={3} maxLength={2000} placeholder="Ảnh hưởng, người phối hợp và việc cần làm" {...choose('description')}/></label>
        <label>Hạn cập nhật<input type="date" required {...choose('due_date')}/></label>
        <button className="abs-btn" disabled={saving || !form.title.trim()}>Lưu vào Agent Todo</button>
        <button type="button" className="abs-btn ghost" onClick={openTasks}>Mở Agent Todo</button>
        <p>Thư ký chỉ ghi nhận và soạn nháp. Không tự gửi tin hoặc thay đổi công việc gốc.</p>
      </form>
    </aside>
  </section>
}
