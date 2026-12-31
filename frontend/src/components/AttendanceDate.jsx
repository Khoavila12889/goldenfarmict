import React, { useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import './AttendanceDate.css'

const pad = n => String(n).padStart(2, '0')
export const displayDate = value => value?.split('-').reverse().join('/') || ''
export function displayTime(value) {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(+date)) return '—'
  const options = { timeZone: 'Asia/Ho_Chi_Minh' }
  return date.toLocaleDateString('vi-VN', { ...options, day: '2-digit', month: '2-digit', year: 'numeric' })
    + ' ' + date.toLocaleTimeString('vi-VN', { ...options, hour: '2-digit', minute: '2-digit' })
}

export default function AttendanceDate({ value, onChange, monthOnly, className }) {
  const dialog = useRef(null)
  const [cursor, setCursor] = useState(new Date())
  const year = cursor.getFullYear()
  const month = cursor.getMonth()
  const prefix = year + '-' + pad(month + 1)
  const days = new Date(year, month + 1, 0).getDate()
  const offset = (new Date(year, month, 1).getDay() + 6) % 7
  const choose = next => {
    dialog.current.close()
    onChange({ target: { value: next } })
  }
  const title = monthOnly ? 'Chọn tháng' : 'Chọn ngày'
  return <>
    <button type="button" className={`attendance-date ${className || ''}`} onClick={() => {
      setCursor(value ? new Date(value.slice(0, 7) + '-01T12:00') : new Date())
      dialog.current.showModal()
    }}>{displayDate(value) || title}</button>
    {createPortal(<dialog className="attendance-calendar" ref={dialog} aria-label={title}>
      <header>
        <button type="button" aria-label="Năm trước" onClick={() => setCursor(new Date(year - 1, month, 1))}>‹</button>
        <strong>Năm {year}</strong>
        <button type="button" aria-label="Năm sau" onClick={() => setCursor(new Date(year + 1, month, 1))}>›</button>
      </header>
      <select aria-label="Tháng" value={month} onChange={e => setCursor(new Date(year, +e.target.value, 1))}>
        {Array.from({ length: 12 }, (_, i) => <option key={i} value={i}>Tháng {i + 1}</option>)}
      </select>
      {monthOnly ? <button type="button" onClick={() => choose(prefix)}>Chọn tháng {month + 1}</button> :
        <section>
          {['T2','T3','T4','T5','T6','T7','CN'].map(d => <strong key={d}>{d}</strong>)}
          {Array.from({ length: days }, (_, i) => {
            const iso = prefix + '-' + pad(i + 1)
            return <button type="button" key={iso} style={i ? undefined : { gridColumnStart: offset + 1 }}
              aria-pressed={iso === value} onClick={() => choose(iso)}>{i + 1}</button>
          })}
        </section>}
      <footer>
        <button type="button" onClick={() => choose('')}>Xóa</button>
        <button type="button" onClick={() => dialog.current.close()}>Đóng</button>
      </footer>
    </dialog>, document.body)}
  </>
}
