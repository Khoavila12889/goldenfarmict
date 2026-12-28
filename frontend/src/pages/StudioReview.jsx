import StudioInventory from './StudioInventory'
import StudioDay from './StudioDay'
import React, { useState } from 'react'
import { countLabel, reviewCases } from '../utils/studioReview'

export default function StudioReview({ data }) {
  const [filter, setFilter] = useState('')
  const rows = reviewCases(data.scenarios)
  const visible = rows.filter(row => !filter || row.group === filter)
  const kpi = data.kpi || {}
  const cards = [
    ['Đơn chưa xuất', kpi.unshipped_orders, 'ITG · ph96'],
    ['Đơn 0 đồng', kpi.zero_revenue_orders, 'ITG · ph96'],
    ['Việc CRM đang mở', kpi.crm_open_tasks, 'CRM · Hoạt động khách hàng'],
  ]
  return (
    <section className="studio-review" aria-label="Điều hành kinh doanh">
      <StudioDay start={kpi.window_from} />
      <StudioInventory />
      <h2>Toàn kỳ ITG và CRM hiện tại</h2>
      <p>ITG từ {kpi.window_from || "chưa rõ"} đến {kpi.latest_order_date || "chưa rõ"}. Bộ chọn ngày chỉ áp dụng cho đơn hàng theo ngày chứng từ.</p>
      <div className="abs-kpis">
        {cards.map(([title, value, source]) => (
          <div className="abs-kpi" key={title}>
            <span>{title}</span><strong>{countLabel(value)}</strong><small>{source}</small>
          </div>
        ))}
      </div>
      <div className="abs-card">
        <h2>Việc cần đối chiếu · không lọc theo ngày</h2>
        <p>Lập báo cáo lúc {data.evidence?.generated_at || 'chưa rõ'}. Thời điểm cập nhật từng nguồn chưa được xác nhận.</p>
        {rows.length ? <>
          <div className="abs-chips" aria-label="Lọc theo nghiệp vụ">
            {['', ...new Set(rows.map(row => row.group))].map(group => (
              <button key={group} type="button" aria-pressed={group === filter}
                className={group === filter ? 'abs-chipbtn active' : 'abs-chipbtn'}
                onClick={() => setFilter(group)}>{group || 'Tất cả'}</button>
            ))}
          </div>
          <p role="status">{visible.length} tình huống được chọn từ ITG và CRM. Danh sách có thể chưa đầy đủ.</p>
          {visible.map((row, i) => (
            <details key={row.id + '-' + i}>
              <summary><small>{row.group}</small> {row.name}</summary>
              <p>{row.message}</p>
              <strong>{row.check}</strong>
              {row.id === "low-stock-real" && <p>Ước tính theo 90 ngày bán. Hãy xác nhận số tồn bằng 0 với kho vì thiếu dòng tồn cũng có thể cho kết quả 0.</p>}
              <ul>{row.facts?.map((fact, index) => <li key={index}>{fact}</li>)}</ul>
              {row.missing_data?.length > 0 && <p>Cần bổ sung • {row.missing_data.join(' · ')}</p>}
              {row.risk && <p>Rủi ro • {row.risk}</p>}
              {row.draft && <blockquote><strong>Bản nháp nội bộ</strong><br />{row.draft}</blockquote>}
            </details>
          ))}
        </> : <p>Chưa có tình huống thực để đối chiếu. Kiểm tra nguồn ITG và CRM hoặc mở Live demo để xem mô phỏng.</p>}
      </div>
    </section>
  )
}
