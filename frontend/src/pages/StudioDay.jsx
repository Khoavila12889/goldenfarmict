import React, { useEffect, useState } from 'react'
import { getOrders } from '../services/api'
import { businessDate, readStudioDay, summarizeDay } from '../utils/studioDay'

const money = n => Number.isFinite(n) ? n.toLocaleString('vi-VN') + ' đ' : 'Thiếu dữ liệu'

export default function StudioDay({ start }) {
  const [day, setDay] = useState(() => businessDate())
  const [refresh, setRefresh] = useState(0)
  const [state, setState] = useState({})
  const [filter, setFilter] = useState('all')
  useEffect(() => {
    let active = true
    if (!day) return
    readStudioDay(day, async params => {
      if (!active) throw new Error()
      return (await getOrders(params)).data
    }).then(rows => {
      if (active) setState({ rows, time: new Date().toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' }) })
    }).catch(() => {
      if (active) setState({ error: 'Không đọc đủ chứng từ ITG. Hãy tải lại để đối chiếu.' })
    })
    return () => { active = false }
  }, [day, refresh])
  function select(value) {
    setState({})
    setFilter('all')
    setDay(value)
    setRefresh(n => n + 1)
  }
  const { rows, time, error } = state
  const { revenue, zero, pending } = summarizeDay(rows || [])
  const list = rows?.filter(r => filter === 'all' || (filter === 'zero' ? r.amount === 0 : r.shipped === false))
  const today = businessDate()
  return <section className="abs-card studio-day">
    <h2>Đơn hàng theo ngày chứng từ</h2>
    <div className="abs-chips">
      <input aria-label="Ngày chứng từ ITG" type="date" value={day} min={start || undefined} max={today}
        onChange={e => select(e.target.value)} />
      <button className="abs-chipbtn" onClick={() => select(today)}>Hôm nay</button>
      <button className="abs-chipbtn" onClick={() => select(businessDate(new Date(Date.now()-86400000)))}>Hôm qua</button>
      <button className="abs-chipbtn" disabled={!day || (!rows && !error)} onClick={() => select(day)}>Tải lại ngày</button>
    </div>
    <p role="status">{!day ? 'Chọn ngày cần kiểm tra.' : error || (!rows ? 'Đang đối chiếu ITG…' :
      'ITG · ph96 · Đọc lúc ' + time + ' (giờ Việt Nam)' + (day === today ? ' · Ngày chưa kết thúc' : ''))}</p>
    {rows?.length === 0 && <p>Không tìm thấy chứng từ trong dữ liệu ITG trả về cho ngày này.</p>}
    {rows?.length > 0 && <>
      <div className="abs-kpis">
        {[['Số đơn', rows.length], ['Giá trị sau thuế', money(revenue)], ['Hiện chưa xuất', pending], ['Đơn 0 đồng', zero]].map(([title,value]) =>
          <div className="abs-kpi" key={title}><span>{title}</span><strong>{value ?? 'Thiếu dữ liệu'}</strong></div>)}
      </div>
      <details>
        <summary>Xem chứng từ trong ngày</summary>
        <div className="abs-chips">{[['all','Tất cả'],['pending','Chưa xuất'],['zero','0 đồng']].map(([id,label]) =>
          <button key={id} className={'abs-chipbtn' + (filter === id ? ' active' : '')}
            aria-pressed={filter === id} onClick={() => setFilter(id)}>{label}</button>)}</div>
        <p>{list.length} chứng từ khớp bộ lọc. Trạng thái xuất là hiện tại, có thể khác thời điểm cuối ngày.</p>
        <div className="studio-docs"><table><thead><tr><th>Số chứng từ</th><th>Xuất kho</th><th>Sau thuế</th></tr></thead>
          <tbody>{list.map(r => <tr key={r.code}><td>{r.code}</td><td>{typeof r.shipped === 'boolean' ? (r.shipped ? 'Đã xuất' : 'Chưa xuất') : 'Chưa rõ'}</td><td>{money(r.amount)}</td></tr>)}</tbody>
        </table></div>
      </details>
    </>}
  </section>
}
