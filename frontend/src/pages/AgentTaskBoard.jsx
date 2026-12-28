import React, { useState } from 'react'
import { Building2, Columns3, List, Sprout } from 'lucide-react'
import { seats } from '../utils/officeFlow'
import { Floor } from './VirtualOfficeBoard'
import { RoleMark } from './StudioActivity'
import AgentDesk from './AgentDesk'
import './AgentTaskBoard.css'

const lanes = [
  ['Chờ agent', ['todo'], '#536c81'],
  ['Đang xử lý', ['doing'], '#1d62b1'],
  ['Cần xử lý lại', ['blocked', 'paused', 'rejected'], '#aa4027'],
  ['Chờ duyệt', ['cho_duyet'], '#93580e'],
  ['Đã xong', ['done'], '#15803d'],
]

function TaskLink({ task, labels }) {
  const isTest = task.source?.startsWith('uat:') || /^\[TEST\b/i.test(task.title)
  return <button type="button" className="at-link" onClick={() => {
    const target = document.getElementById('agent-task-' + task.id)
    target?.focus({ preventScroll:true })
    target?.scrollIntoView({ block:'start', behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })
  }}>
    <span className="at-meta">#{task.id} {isTest && <b>TEST</b>}
      {task.priority === 'high' && <em>Ưu tiên cao</em>}
      <span className={'abs-status st-' + task.status}>{labels[task.status]}</span>
    </span>
    <strong>{task.title}</strong>
    <span className="at-owner"><RoleMark id={task.agent_id}/>{task.agent_name}{task.due_date && ' · Hạn ' + task.due_date.split('-').reverse().join('/')}</span>
  </button>
}

function DeskWorkload({ agent, tasks, selected, onSelect, labels }) {
  const assigned = tasks.filter(t => t.agent_id === agent.id)
  const current = ['doing','blocked','cho_duyet','todo','paused','rejected','done']
    .map(status => assigned.find(t => t.status === status)).find(Boolean)
  const status = current?.status
  const state = !current ? 'idle' : status === 'doing' ? 'working' : status === 'done' ? 'done' :
    ['blocked','paused','rejected'].includes(status) ? 'attention' : 'queued'
  const caption = current ? assigned.length + ' việc · ' + labels[status] : 'Chờ việc'
  return <AgentDesk agent={agent} state={state} caption={caption} selected={selected}
    message={state === 'working' ? current.title : ''} onSelect={onSelect} />
}

export default function AgentTaskBoard({ tasks, agents, labels }) {
  const [mode,setMode] = useState('office')
  const [agentId,setAgentId] = useState('')
  const [query,setQuery] = useState('')
  const filtered = tasks.filter(t => [t.id,t.title,t.department,t.agent_name].join(' ').toLowerCase().includes(query.trim().toLowerCase()))
  const shown = filtered.filter(t => !agentId || t.agent_id === agentId)
  const name = agents.find(a => a.id === agentId)?.name
  const select = id => setAgentId(id === agentId ? '' : id)
  const links = items => items.map(t => <TaskLink key={t.id} task={t} labels={labels}/>)
  return <div className="at-visual">
    <div className="vo-toolbar">
      <div role="group" aria-label="Xem nhiệm vụ theo">
        {[[Building2,'office','Văn phòng 2D'],[Columns3,'kanban','Kanban'],[List,'list','Danh sách']].map(([Icon,id,title]) =>
          <button type="button" key={id} aria-pressed={mode === id} onClick={() => { setMode(id); setAgentId('') }}>
            <Icon size={16}/>{title}
          </button>)}
      </div>
      {mode !== 'list' && <input type="search" aria-label="Tìm trong bảng trực quan" value={query}
        onChange={e => setQuery(e.target.value)} placeholder="Tìm mã, tên việc, phòng ban hoặc agent…" />}
    </div>
    {mode === 'office' && <div className="live-stage">
      <section className="abs-card vo-board" style={{ '--office-speed':1 }}>
        <div className="vo-scroll" tabIndex={0} aria-label="Sơ đồ phân công nhiệm vụ">
          <div className="vo-map">
            <Floor tasks completed={filtered.filter(t => t.status === 'done').length} total={filtered.length} />
            <div className="vo-brand"><Sprout size={30}/><span>Golden Farm<small>AGENT TODO</small></span></div>
            {agents.filter(a => seats[a.id]).map(a => <DeskWorkload key={a.id} agent={a} tasks={filtered}
              selected={agentId === a.id} onSelect={select} labels={labels}/>)}
          </div>
        </div>
        <div className="vo-help">Mỗi bàn hiển thị số việc khớp bộ lọc và một trạng thái ưu tiên. Chọn bàn để xem từng việc.</div>
      </section>
      <section className="abs-card at-stack">
        <h2>{name || 'Nhiệm vụ'} · {shown.length}</h2>
        {agentId && <button className="at-clear" onClick={() => select('')}>Xem tất cả agent ×</button>}
        <div className="at-scroll">{shown.length ? links(shown) : <p>Không có việc khớp bộ lọc.</p>}</div>
      </section>
    </div>}
    {mode === 'kanban' && <div className="at-lanes">
      {lanes.map(([title,statuses,accent]) => {
        const items = filtered.filter(t => statuses.includes(t.status))
        return <section key={title} style={{ '--accent':accent }}>
          <h3>{title} · {items.length}</h3>
          <div className="at-scroll">{items.length ? links(items) : <p>Chưa có việc</p>}</div>
        </section>
      })}
    </div>}
    {mode !== 'list' && <p className="abs-muted">Bảng hiển thị tối đa 200 nhiệm vụ đã tải. Chọn thẻ để đến phần xử lý bên dưới. Danh sách chi tiết giữ bộ lọc trạng thái gốc.</p>}
  </div>
}
