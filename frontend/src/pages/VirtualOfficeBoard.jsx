import React, { useEffect, useRef, useState } from 'react'
import { Building2, LayoutGrid, Sprout } from 'lucide-react'
import { RoleMark } from './StudioActivity'
import AgentDesk from './AgentDesk'
import { rooms, seats, officeFlow, handoffRoute, labels } from '../utils/officeFlow'
import './VirtualOfficeBoard.css'
import './OfficeMotion.css'

function Plant({ x, y, size = 1 }) {
  return <g transform={`translate(${x} ${y}) scale(${size})`}>
    <ellipse cx="3" cy="16" rx="20" ry="7" fill="#213328" opacity=".13"/>
    <path d="M-14 -2H14L11 14Q0 22 -11 14Z" fill="#cb8052"/>
    <ellipse rx="15" ry="9" fill="#f3b477"/><ellipse rx="12" ry="6" fill="#684039"/>
    <g className="vo-leaves">{[0,65,-65,32,-32].map((angle,i) => <path key={angle} transform={'rotate('+angle+')'} fill={['#14532d','#15803d','#269654','#4da84a','#80bd53'][i]} d="M0 1Q-16 -15 0 -30Q15 -15 0 1"/>)}</g>
  </g>
}

export function Floor({ completed, total, tasks = false }) {
  const gradient = React.useId()
  return <svg className="vo-floor" viewBox="0 0 1000 724" aria-hidden="true">
    <defs><linearGradient id={gradient} x1="0" y1="0" x2="1" y2="1">
      <stop stopColor="#14532d"/><stop offset=".52" stopColor="#34d399"/><stop offset="1" stopColor="#15803d"/>
    </linearGradient></defs>
    {rooms.map((r,i) => <g key={r.tone} transform={`translate(${r.x} ${r.y})`} className={'vo-room vo-'+r.tone}>
      <rect y="6" width={r.w} height="222" rx="21" fill="var(--wall)"/>
      <rect width={r.w} height="222" rx="21" fill="var(--rug)" stroke="#fff" strokeWidth="4"/>
      <rect x="7" y="7" width={r.w-14} height="208" rx="15" fill="none" stroke="var(--wall)" strokeDasharray="4 4"/>
      {[[[196,222]],[[437,0],[260,222],[696,109]],[[0,109],[132,222]],[[260,0]],[[348,0]]][i].map(([x,y]) =>
        <rect key={x} x={x-(y===109?10:23)} y={y-(y===109?23:10)} width={y===109?20:46} height={y===109?46:20} rx="5" fill="#f4f8f2"/>)}
      <circle cx="27" cy="17" r="10" fill="var(--ink)"/>
      <text x="27" y="21" fontSize="11" fill="white" textAnchor="middle">{i+1}</text>
      <text x="46" y="22" fontSize="15" fill="var(--ink)">{r.name}</text>
      <Plant x={r.w-25} y={24} size={.65}/>
    </g>)}
    <g transform="translate(38 102)">
      <rect x="2" y="6" width="195" height="61" rx="18" fill="#658873"/>
      <rect width="195" height="58" rx="16" fill="#84ae90"/>
      {[15,71,127].map(x => <rect key={x} x={x} y="14" width="54" height="38" rx="9" fill="#b9d8b7"/>)}
      <path d="M31 10l22 6-7 23-23-6Z" fill="#fef3c7"/>
      <path d="M144 17l22-6 6 22-22 6Z" fill="#f7c977"/>
      <ellipse cx="96" cy="96" rx="53" ry="20" fill="#aec9b6"/>
      <ellipse cx="96" cy="90" rx="53" ry="20" fill="#bb8158"/>
      <ellipse cx="96" cy="85" rx="53" ry="20" fill="#f7d7ab"/>
      <path fill="#fffef2" d="M68 81l26-6 9 14-26 6Z"/>
      <g transform="translate(96 81)">
        <circle cx="7" cy="3" r="4" fill="none" stroke="white" strokeWidth="2"/>
        <rect x="-7" width="14" height="10" rx="4" fill="white"/>
        <ellipse rx="6" ry="3" fill="#995d31" stroke="white" strokeWidth="2"/>
        <path className="vo-tea" d="M0 -5q-5 -4 0 -9t0 -8" fill="none" stroke="white" strokeWidth="2"/>
      </g>
      <Plant x={119} y={80} size={.53}/><Plant x={-3} y={104}/><Plant x={190} y={101} size={.87}/>
    </g>
    <g transform="translate(762 34)">
      <rect width="196" height="114" rx="14" fill="#b3c9b8"/>
      <rect width="196" height="109" rx="14" fill="#fff" stroke="#cadbcf"/>
      <text x="18" y="26" fill="#39664a" fontSize="12" letterSpacing="1.3">{tasks ? "TIẾN ĐỘ VIỆC" : "TIẾN ĐỘ AGENT"}</text>
      <text className="vo-count" key={completed} x="18" y="63" fill="#14532d" fontSize={total >= 100 ? "19" : "26"}>{completed} / {total}</text>
      <text x="18" y="89" fill="#47694f" fontSize="13">Đã xử lý</text>
      <circle cx="148" cy="62" r="28" fill="none" stroke="#e3f2e5" strokeWidth="10"/>
      <circle cx="148" cy="62" r="28" fill="none" className="vo-meter" stroke={`url(#${gradient})`} strokeWidth="10" transform="rotate(-90 148 62)" pathLength="100" strokeDasharray={`${total ? 100*completed/total : 0} 100`}/>
      <rect x="9" y="165" width="188" height="15" rx="4" fill="#b67f56"/>
      <rect x="9" y="157" width="188" height="13" rx="4" fill="#edc38d"/>
      {[0,1,2,3,4].map(i => <rect key={i} x={50+i*13} y={124+(i%3)*5} width="12" height={36-(i%3)*5} rx="2" fill={['#598b78','#e6aa58','#9caecf'][i%3]}/>)}
      <Plant x={152} y={149}/><Plant x={22} y={153} size={.68}/>
    </g>
    <Plant x={251} y={625} size={.8}/><Plant x={748} y={625} size={.8}/>
  </svg>
}

function HandoffLayer({ visits, current, paused, speed, hoverAgent }) {
  const svg = useRef(null)
  const links = visits.slice(1).map((to,i) => {
    const from = visits[i]
    return { route:handoffRoute(seats[from],seats[to]), linked:hoverAgent === from || hoverAgent === to }
  })
  const route = current && links.at(-1)?.route
  const path = route?.path
  useEffect(() => {
    const layer = svg.current
    if (!layer) return
    if (paused) layer.pauseAnimations()
    else layer.unpauseAnimations()
  }, [paused, path])
  if (!visits.length) return null
  return <svg ref={svg} className="vo-transfer" viewBox="0 0 1000 724" aria-hidden="true">
    {links.map(({route:r,linked},i) => r && <path key={i} className="vo-history" data-linked={linked}
      d={r.path} fill="none" stroke="#10b981" strokeWidth="2.4" strokeDasharray="6 7" strokeLinecap="round"/>)}
    {path && <>
    <path d={path} stroke="white" strokeWidth="8" strokeLinecap="round" fill="none"/>
    <path d={path} stroke="#a7f3d0" strokeWidth="5" strokeLinecap="round" fill="none"/>
    <path className="vo-dash" data-linked={links.at(-1)?.linked} d={path} fill="none" stroke="#166534" strokeWidth="2.5" strokeLinecap="round" strokeDasharray="6 7"/>
    <path className="vo-trail" d={path} pathLength="100" fill="none" stroke="#10b981" strokeWidth="5" strokeLinecap="round" strokeDasharray="14 100"/>
    {[route.start, route.end].map((point, i) =>
      <g key={i} transform={`translate(${point.x} ${point.y})`}>
        <circle className={i ? 'vo-signal vo-arrive' : 'vo-signal'} r="6" fill="none" stroke="#059669" strokeWidth="2"/>
        <circle r="5" fill={i ? '#15803d' : '#fff'} stroke={i ? '#fff' : '#15803d'} strokeWidth="2"/>
      </g>)}
    <g className="vo-packet">
      <ellipse cx="-11" rx="20" ry="5" fill="#34d399" opacity=".62"/>
      <circle r="14" fill="#34d399" opacity=".35"/>
      <circle r="9" fill="#047857" stroke="white" strokeWidth="2"/>
      <path d="M-3 -4L3 0L-3 4" stroke="white" fill="none" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
      <animateMotion path={path} rotate="auto" dur={1.35/speed + 's'} fill="freeze"/>
    </g>
    </>}
    {visits.map((id,i) => {
      const seat = seats[id]
      if (!seat || visits.indexOf(id) !== i) return null
      const order = visits.flatMap((v,j) => v === id ? [j+1] : []).join('·')
      return <g key={id} transform={`translate(${seat.x-53} ${seat.y-42})`}>
        <rect x={-Math.max(11,order.length*5)} y="-11" width={Math.max(22,order.length*10)} height="22" rx="11" fill="#14532d" stroke="white" strokeWidth="2"/>
        <text y="4" textAnchor="middle" fontSize="13" fontWeight="700" fill="white">{order}</text>
      </g>
    })}
  </svg>
}

const waiting = { steps: [], idx: -1, status: 'loading' }

export default function VirtualOfficeBoard({ agents, live: playback, speed, desktop, selected, onSelect, onGrid, alerts, hoverAgent, onHover, onApproval }) {
  const live = playback || waiting
  const [mode, setMode] = useState('office')
  const { visits, states, current, from } = officeFlow(live.steps, live.idx)
  const office = desktop && mode === 'office'
  const paused = live.status === 'paused'
  const list = agents.map(agent => ({ agent, state: states.get(agent.id) || 'idle' }))
  const known = list.filter(({agent}) => seats[agent.id])
  const grid = <div className="abs-agent-board">
    {list.map(({ agent, state }) => <div key={agent.id} className={'abs-agent ' + state}>
      {desktop && <RoleMark id={agent.id}/>}<strong>{agent.name}</strong><small>{agent.dept}</small><span>{labels[state]}</span>
    </div>)}
  </div>
  if (!desktop) return <section className="abs-card"><h2>Bảng agent</h2>{grid}</section>
  const owner = seats[visits.at(-1)] || seats['executive-secretary']
  const finished = known.filter(a => a.state === 'done').length
  const participating = known.filter(a => a.state !== 'idle').length
  return <section className="abs-card vo-board" data-paused={paused} style={{ '--office-speed': speed }}>
    <div className="vo-toolbar">
      <h2><Building2 size={18}/>Bảng agent</h2>
      <div role="group" aria-label="Kiểu hiển thị">
        <button type="button" aria-pressed={office} onClick={() => setMode('office')}><Building2 size={16}/>Văn phòng 2D</button>
        <button type="button" aria-pressed={!office} onClick={() => { onHover(null); if (office) onGrid(); setMode('grid') }}><LayoutGrid size={16}/>Dạng lưới</button>
      </div>
    </div>
    {office ? <>
      <div className="vo-scroll" tabIndex={0} aria-label="Sơ đồ văn phòng, cuộn ngang để xem các phòng">
        <div className="vo-map">
          {live.idx === 0 && live.times && <div className="vo-reset" key={+live.times[0]}/>}
          <Floor completed={finished} total={participating}/>
          <div className="vo-brand"><Sprout size={30} strokeWidth={2.5}/><span>Golden Farm<small>AI BUSINESS STUDIO</small></span></div>
          {known.map(({ agent, state }) => <AgentDesk key={agent.id} onHover={onHover} attention={agent.id === 'executive-secretary' && alerts > 0} agent={agent} state={state}
            caption={agent.id === 'executive-secretary' ? (alerts ? alerts + ' cần chú ý' : 'Mở sổ theo dõi') : undefined}
            selected={selected === agent.id} onSelect={onSelect}
            message={state === 'working' ? live.steps[live.idx].desc || live.steps[live.idx].title : ''}/>)}
          <HandoffLayer key={live.idx} visits={visits} current={current} hoverAgent={hoverAgent} speed={speed} paused={paused}/>
          {live.status === 'approval' && <button type="button" className="vo-approval" onClick={onApproval}
            style={{ left:owner.x/10+'%', top:(owner.y-59)/724*100+'%' }}>
            ✋ Chờ anh duyệt{/báo giá/i.test(live.res.scenario.name) ? ' báo giá' : ''}!
          </button>}
        </div>
      </div>
      <div className="vo-help" role="status">
        {selected ? <>
          <button type="button" onClick={() => onSelect(selected)}>Bỏ chọn ×</button>
          {states.has(selected) ? 'Đã đánh dấu các bước của ' : 'Chưa có bước trong việc này · '}
          {agents.find(a => a.id === selected)?.name}
        </> : from && current ? <span className="vo-direction">
          Bàn giao · {agents.find(a => a.id === from)?.name} → {agents.find(a => a.id === current)?.name}
        </span> : 'Chọn một bàn để xem bước tương ứng trong dòng việc.'}
      </div>
    </> : grid}
  </section>
}
