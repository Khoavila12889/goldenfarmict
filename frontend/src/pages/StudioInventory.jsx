import React, { useState } from 'react'
import api from '../services/api'

const states = {
  low: 'Dưới tối thiểu', high: 'Vượt tối đa', ok: 'Trong mức',
  unset: 'Ngưỡng 0/0', missing: 'Thiếu tồn ITG', unit: 'Kiểm tra đơn vị',
}
const fmt = value => value == null ? '—' : value.toLocaleString('vi-VN', { maximumFractionDigits: 2 })

export default function StudioInventory() {
  const [report, setReport] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const [status, setStatus] = useState('low')
  const [query, setQuery] = useState('')
  async function load() {
    setBusy(true)
    setError(false)
    setReport(null)
    try {
      const { data } = await api.get('/ai-business-studio/inventory-plan', { timeout: 45000 })
      if (!Array.isArray(data.rows)) throw new Error()
      setReport(data)
    } catch {
      setError(true)
    } finally {
      setBusy(false)
    }
  }
  const rows = report?.rows || []
  const visible = rows.filter(r => (!status || r.status === status) &&
    (r.code + ' ' + r.name).toLowerCase().includes(query.trim().toLowerCase()))
  return <section className="abs-card studio-stock">
    <h2>Kế hoạch tồn tháng 12/2026</h2>
    <p>So sánh mức tối thiểu và tối đa trong Excel với tồn ITG hiện tại tại kho Thành phẩm, Tạm và TMĐT. Chưa trừ lượng giữ chỗ hoặc đơn chờ xuất.</p>
    <button className="abs-btn" onClick={load} disabled={busy}>
      {busy ? 'Đang đọc ITG…' : report ? 'Cập nhật tồn ITG' : 'Đối chiếu tồn ITG'}
    </button>
    {error && <p role="alert">Chưa đọc đủ kế hoạch hoặc tồn ITG. Vui lòng thử lại.</p>}
    {report && <>
      <p>Đối chiếu lúc {new Date(report.read_at).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })} · Tồn có thể được lưu tạm 3 phút. Mức kế hoạch tính theo thùng, cột W và X.</p>
      <div className="abs-chips">
        {Object.entries({ '': 'Tất cả', ...states }).map(([key,label]) => {
          const count = key ? rows.filter(r => r.status === key).length : rows.length
          return count > 0 && <button key={key} className={'abs-chipbtn' + (status === key ? ' active' : '')}
            aria-pressed={status === key} onClick={() => setStatus(key)}>{label} · {count}</button>
        })}
      </div>
      <input type="search" aria-label="Tìm mã hoặc tên hàng" placeholder="Tìm mã hoặc tên hàng" value={query} onChange={e => setQuery(e.target.value)} />
      <p role="status">{visible.length} mã khớp bộ lọc. Quy đổi theo quy cách cột G, giữ nguyên nếu ITG đã tính bằng thùng.</p>
      {!!visible.length && <div className="studio-docs"><table>
        <thead><tr>{['Mã hàng / Sản phẩm','Tồn ITG','ĐVT/thùng','Tồn thùng','Min','Max','Đánh giá'].map(t => <th key={t}>{t}</th>)}</tr></thead>
        <tbody>{visible.map(r => <tr key={r.code}>
          <td><strong>{r.code}</strong><br />{r.name}</td>
          <td>{fmt(r.quantity)} {r.unit}</td>
          <td>{['THUNG','THÙNG'].includes(r.unit) ? 1 : fmt(r.pack)}</td>
          <td>{fmt(r.boxes)}</td><td>{fmt(r.minimum)}</td><td>{fmt(r.maximum)}</td>
          <td data-state={r.status}>{states[r.status]}</td>
        </tr>)}</tbody>
      </table></div>}
      <p>Ngưỡng 0/0 cần xác nhận riêng. Thiếu dòng tồn ITG không có nghĩa là hết hàng. Mọi quyết định bổ sung hoặc chuyển kho đều cần người duyệt.</p>
    </>}
  </section>
}
