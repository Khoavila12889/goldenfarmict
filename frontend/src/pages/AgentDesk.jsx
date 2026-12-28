import React from 'react'
import { Bell, Zap } from 'lucide-react'
import { labels, seats } from '../utils/officeFlow'
import { looks } from './agentLooks'

function Portrait({ hair, styleId, skin, headset }) {
  return <g className="vo-head">
    <circle className="vo-aura" cx="80" cy="32" r="29" />
    {styleId === 1 && <circle cx="92" cy="12" r="11" fill={hair} />}
    <rect x="57" y="8" width="46" height={styleId === 4 ? 54 : 40} rx="20" fill={hair} />
    <g fill={skin}>
      <circle cx="60" cy="36" r="5" /><circle cx="100" cy="36" r="5" />
      <rect x="61" y="15" width="38" height="38" rx="16" />
    </g>
    <path fill={hair} d={[
      'M58 31Q51 3 85 7L100 3Q110 20 100 32L94 20Q76 28 65 22Z',
      'M58 33Q54 7 80 7Q105 7 102 34Q94 31 88 19Q72 29 58 33',
      'M59 28L55 14L63 15L67 5L73 9L86 3L90 9Q108 10 101 31L94 21H66Z',
      'M58 32Q50 24 57 16Q58 7 70 9Q79 0 88 8Q109 5 103 30L96 27Q94 21 85 25Q79 29 70 22Z',
      'M57 36Q50 6 80 7Q108 6 102 38L96 24H79L76 18L74 25H64Z',
    ][styleId]} />
    <g fill="#272735"><ellipse cx="72" cy="35" rx="2" ry="2.6"/><ellipse cx="88" cy="35" rx="2" ry="2.6"/></g>
    <path d="M76 43Q80 47 84 43" stroke="#973e37" strokeWidth="1.6" strokeLinecap="round" fill="none"/>
    {(styleId === 0 || styleId === 1) && <g fill="none" stroke="#243142" strokeWidth="1.7">
      <rect x="65" y="30" width="13" height="10" rx="4"/><rect x="82" y="30" width="13" height="10" rx="4"/><path d="M78 34h4"/>
    </g>}
    {headset && <g stroke="#153c48" strokeWidth="3" fill="none">
      <path d="M55 35C50 -3 110 -3 105 35Q105 47 91 45"/>
      <path strokeWidth="8" strokeLinecap="round" d="M55 30v8m50-8v8"/>
    </g>}
    <ellipse className="vo-lit" cx="80" cy="47" rx="19" ry="6" />
  </g>
}

export default function AgentDesk({ agent, state, message, attention, onHover, selected, onSelect, caption = labels[state] }) {
  const [Role, color, hair, styleId] = looks[agent.id]
  const phase = Object.keys(seats).indexOf(agent.id)
  const skin = ['#ffca91','#ffceab','#d99766','#f1ae79','#ffcb9e'][styleId]
  const { x,y } = seats[agent.id]
  return (
    <button type="button" className={'vo-desk vo-' + state}
      style={{ left: x/10 + '%', top: (y-56)/724*100 + '%', '--uniform': color,
        '--breath': (2.6 + (phase*7%12)*.145)+'s', '--delay': -phase*.37+'s' }}
      onMouseEnter={() => onHover?.(agent.id)} onMouseLeave={() => onHover?.(null)}
      onFocus={() => onHover?.(agent.id)} onBlur={() => onHover?.(null)}
      onClick={() => onSelect(agent.id)} aria-pressed={selected}
      aria-label={agent.name + " · " + caption} title={message || agent.name}>
      {message && <span className="vo-bubble"><Zap size={14} fill="currentColor"/><span>{message}</span><b aria-hidden="true"><i/><i/><i/></b></span>}
      <svg className="vo-art" viewBox="0 0 160 112" aria-hidden="true">
        <ellipse cx="80" cy="96" rx="69" ry="10" fill="#172c3e" opacity=".12"/>
        <rect x="49" y="19" width="62" height="67" rx="17" fill="#36495c"/>
        <rect x="53" y="23" width="54" height="56" rx="14" fill="#536b80"/>
        <g className="vo-body">
        <path fill={color} d="M48 76Q48 50 80 50Q112 50 112 76Z"/>
        <path fill="#fff" d="M70 52L80 64L90 52Z"/>
        <Portrait hair={hair} styleId={styleId} skin={skin} headset={agent.id === 'customer-care-retention'} />
        </g>
        <path stroke="#94592e" strokeWidth="8" strokeLinecap="round" d="M23 92v11m114-11v11"/>
        <path fill="#ba7948" d="M9 88L19 65H141L151 88V94Q151 99 144 99H16Q9 99 9 94Z"/>
        <path className="vo-wood" fill="#f8d299" stroke="#d39856" d="M20 63H140Q144 63 145 68L151 88Q151 93 145 93H15Q9 93 9 88L15 68Q16 63 20 63Z"/>
        <path d="M22 67H137M20 89H50M109 89H138" stroke="#fff0cc" strokeWidth="2"/>
        <rect x="58" y="66" width="44" height="10" rx="3" fill="#525f68" />
        <path stroke="#c9d5db" strokeWidth="2" strokeDasharray="3 1" d="M61 69h38m-38 4h38"/>
        {[0,1].map(i => <g key={i} transform={i ? 'translate(160 0) scale(-1 1)' : undefined}>
          <g className={i ? 'vo-hand vo-other' : 'vo-hand'}>
            <path d="M54 59Q44 71 64 70" stroke={color} strokeLinecap="round" fill="none" strokeWidth="10"/>
            <ellipse cx="66" cy="70" rx="6" ry="4.5" fill={skin}/>
          </g>
        </g>)}
        <g transform="translate(33 74)">
          <ellipse cy="10" rx="11" ry="4" fill="#c68c59"/>
          <circle cx="8" cy="3" r="4" stroke="white" strokeWidth="2" fill="none"/>
          <path fill="white" d="M-8 0H8V6Q8 12 0 12T-8 6Z"/>
          <ellipse rx="8" ry="4" fill="#fff"/><ellipse rx="6" ry="2.7" fill="#77422c"/>
          <path className="vo-steam" d="M0 -6q-3 -4 0 -8" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round"/>
        </g>
        {attention && <circle className="vo-alert" cx="127" cy="76" r="11" fill="none" stroke="#ea7709" strokeWidth="3"/>}
        <path fill="#fff9e8" d="M118 68l15 2 4 15-16-2Z"/><path stroke={color} strokeWidth="2" d="M122 73l10 1m-9 3 7 1"/>
        <rect x="68" y="97" width="24" height="8" rx="3" fill="#36495c"/>
        <rect x="54" y="75" width="52" height="27" rx="5" fill="#253649"/>
        <rect className="vo-screen" x="57" y="78" width="46" height="20" rx="3" fill="#475971"/>
        {state === 'done' ? <path d="M73 87l5 5 9-10" stroke="#9df6ad" strokeWidth="3" fill="none"/> :
          <path d="M62 83h21M62 88h34M62 93h15" stroke={state === 'working' ? '#d6ffcd' : '#738497'} strokeWidth="2" />}
        {state === 'working' && <g className="vo-code" fill="#047857" fontSize="15" fontWeight="bold">
          <text x="104" y="73">✦</text><text x="34" y="73">⚡</text>
        </g>}
        <circle cx="124" cy="42" r="14" fill={color} stroke="white" strokeWidth="2"/>
        <Role x={116} y={34} width={16} height={16} color="white" />
        {state === 'queued' && <g className="vo-bell"><circle cx="50" cy="13" r="13" fill="#fbbf24" stroke="white" strokeWidth="2"/><Bell x={42} y={5} width={16} height={16} color="#713600" fill="#fff0af"/></g>}
      </svg>
      <strong>{agent.name}</strong>
      <span className="vo-pill">{caption}</span>
    </button>
  )
}
