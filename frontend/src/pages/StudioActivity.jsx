import React, { useState } from 'react'
import {
  Activity, ArrowRightLeft, BadgeCheck, BookOpenCheck, Building2, ChartColumn,
  Check, CheckCheck, ChevronRight, CircleCheck, CirclePause, ClipboardList, Clock3,
  FileCheck2, FileText, FlaskConical, History, Inbox, ListChecks, LockKeyhole,
  MessageSquareText, MonitorPlay, Play, ShieldCheck, TriangleAlert, UsersRound, Workflow, X,
} from 'lucide-react'
import { looks } from './agentLooks'
import LiveTestPlan from './LiveTestPlan'
import './StudioActivity.css'

const navigation = {
  live: MonitorPlay, secretary: ClipboardList, review: Building2, handbook: BookOpenCheck,
  agenttodo: ListChecks, overview: ChartColumn, agents: UsersRound, workflows: Workflow,
  test: FlaskConical, share: LockKeyhole,
}
export function StudioIcon({ name }) {
  const Icon = navigation[name] || Activity
  return <Icon size={16} aria-hidden="true"/>
}

export function RoleMark({ id, kind }) {
  const [Icon, color] = looks[id] || [{
    input: Inbox, approval: ShieldCheck, result: FileCheck2,
  }[kind] || UsersRound, '#22664b']
  return <span aria-hidden="true" className="studio-mark" style={{ '--role-color':color }}><Icon size={18}/></span>
}

const actionTypes = {
  seed:['Tạo từ dữ liệu nguồn',Inbox], create:['Ghi nhận nhiệm vụ',ClipboardList],
  run_start:['Bắt đầu xử lý',Play], proposal:['Lập đề xuất',FileText], run_done:['Kết thúc lượt chạy',CheckCheck],
  approve:['Đã duyệt',BadgeCheck], reject:['Yêu cầu làm lại',X], resolution:['Đã xử lý',CircleCheck],
  comment:['Trao đổi',MessageSquareText], blocker:['Báo vướng mắc',TriangleAlert], unblock:['Gỡ vướng',CircleCheck],
  pause:['Tạm dừng',CirclePause], resume:['Tiếp tục',Play], reassign:['Chuyển agent',ArrowRightLeft],
  checkout:['Nhận việc',LockKeyhole], release:['Mở khóa',LockKeyhole], status:['Đổi trạng thái',Activity],
  hard_stop:['Chạm giới hạn',TriangleAlert],
}
const stamp = new Intl.DateTimeFormat('vi-VN',{
  timeZone:'Asia/Ho_Chi_Minh',hourCycle:'h23',hour:'2-digit',minute:'2-digit',second:'2-digit',
})
export function timeLabel(value, full) {
  if (!value) return ''
  const date = new Date(typeof value === 'string' ? value.replace(' ','T') : value)
  if (Number.isNaN(date.getTime())) return String(value)
  return (full ? date.toLocaleDateString('vi-VN',{ timeZone:'Asia/Ho_Chi_Minh' }) + ' · ' : '') + stamp.format(date)
}

export function ActivityLog({ entries, demo = false }) {
  const [search,setSearch] = useState('')
  const rows = entries.slice().reverse().filter(e =>
    [e.actor,e.title,e.detail,e.action,actionTypes[e.action]?.[0]].join(' ').toLowerCase().includes(search.toLowerCase().trim()))
  return <div className="studio-events">
    <header><History size={17}/><strong>{demo ? 'Nhật ký mô phỏng' : 'Nhật ký nhiệm vụ'}</strong><span>Mới nhất trước</span></header>
    {!demo && <input type="search" aria-label="Tìm trong nhật ký" placeholder="Tìm người thực hiện, thao tác hoặc nội dung…" value={search} onChange={e => setSearch(e.target.value)}/>}
    {!rows.length && <p>{entries.length ? 'Không có kết quả phù hợp.' : 'Chưa có nhật ký.'}</p>}
    <ol>{rows.map(e => {
      const [title, Icon] = actionTypes[e.action] || [e.title || e.action, Activity]
      return <li key={e.id} data-action={e.action}>
        {e.agentId ? <RoleMark id={e.agentId}/> : <span className="studio-mark"><Icon size={16}/></span>}
        <div><div className="event-label"><strong>{title}</strong><time>{timeLabel(e.created_at,!demo)}</time></div>
          {e.actor && <small>{e.actor}</small>}
          {e.detail && <p>{e.detail}</p>}
        </div>
      </li>
    })}</ol>
  </div>
}

const stages = ['Ghi nhận','Xử lý','Duyệt','Hoàn tất']
export function TaskStages({ task }) {
  const state = task.status
  const step = state === 'done' ? 3 : state === 'cho_duyet' ? 2 : state === 'todo' ? 0 : 1
  return <ol className="task-stages" aria-label="Trạng thái nhiệm vụ">
    {stages.map((name,i) => {
      if (i === 2 && !task.approval_required && state !== 'cho_duyet' && state !== 'rejected') return null
      const done = step > i || state === 'done'
      return <li key={name} data-phase={done ? 'done' : step === i ? 'now' : 'later'}
        aria-current={i === step ? 'step' : undefined}>
        {done ? <CircleCheck size={15}/> : <Clock3 size={15}/>}
        {i === 1 ? ({ blocked:'Đang vướng',paused:'Tạm dừng',rejected:'Cần làm lại' }[state] || name) : name}
      </li>
    })}
  </ol>
}

const panels = [['flow','Tiến trình',Workflow],['log','Nhật ký',History],['test','Kiểm thử',ListChecks]]
export function LiveActivity({ hoverAgent, live, seen, reset, openGuide, jump }) {
  const [panel,setPanel] = useState('flow')
  const events = live?.steps.slice(0, live.idx + 1).map((s,i) => ({
    id:i, title:s.title, detail:s.log, agentId:s.agentId, created_at:live.times[i],
  })) || []
  if (live?.decision) events.push({
    id:'decision',action:live.decision === 'approved' ? 'approve' : 'reject',
    created_at:live.times[live.idx],detail:'Quyết định trong demo · Chưa gửi khách',
  })
  return <section className="abs-card live-activity">
    <div className="activity-selector" role="group" aria-label="Theo dõi demo">
      {panels.map(([key,name,Icon]) => <button type="button" key={key} aria-pressed={panel === key} onClick={() => setPanel(key)}>
        <Icon size={16}/>{name}{key === 'test' && <small>{Object.keys(seen).length}/7</small>}
      </button>)}
    </div>
    {panel === 'test' ? <LiveTestPlan seen={seen} reset={reset} openGuide={openGuide}/> :
      panel === 'log' ? <ActivityLog entries={events} demo/> :
      !live ? <p>Đang chuẩn bị các bước…</p> : <>
        <div className="flow-summary"><strong>Luồng xử lý</strong><span>Bước {live.idx+1} / {live.steps.length}</span></div>
        <ol className="stage-list">{live.steps.map((step,i) => {
          const current = i === live.idx
          const done = i < live.idx || live.status === 'done'
          return <li key={i} data-linked={!!hoverAgent && step.agentId === hoverAgent} data-phase={done ? 'done' : current ? 'now' : 'later'}>
            <button type="button" aria-current={current ? 'step' : undefined} onClick={() => jump(i)}>
              <RoleMark id={step.agentId} kind={step.kind}/>
              <span><strong>{step.title}</strong>
                <small>{current && live.status === 'paused' ? 'Tạm dừng' : step.dept || (i > live.idx ? 'Chờ bàn giao' : step.desc)}</small>
              </span>
              <time>{timeLabel(live.times[i])}</time>
              {done ? <Check size={16}/> : <ChevronRight size={16}/>}
            </button>
          </li>
        })}</ol>
      </>}
  </section>
}
