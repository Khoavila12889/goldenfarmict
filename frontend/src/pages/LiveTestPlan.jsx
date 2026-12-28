import React from 'react'
import { Check, ClipboardCheck } from 'lucide-react'

const checks = [
  ['pause', 'Tạm dừng', 'Bàn và hạt bàn giao đứng yên.'],
  ['speed', 'Đổi tốc độ', 'Nút chuyển giữa 1x và 2x.'],
  ['desk', 'Chọn bàn có việc', 'Dòng việc tương ứng được đánh dấu.'],
  ['grid', 'Đổi dạng hiển thị', 'Dạng lưới giữ nguyên trạng thái các agent.'],
  ['resume', 'Tiếp tục', 'Các bước chạy tiếp từ vị trí đã dừng.'],
  ['replay', 'Chạy lại việc này', 'Luồng quay về bước nhận yêu cầu.'],
  ['decision', 'Thử cổng duyệt', 'Chọn việc cần duyệt rồi duyệt hoặc từ chối nháp trong dòng việc.'],
]

export default function LiveTestPlan({ seen, reset, openGuide }) {
  const count = checks.filter(([key]) => seen[key]).length
  return <section className="abs-card live-plan">
    <div className="live-plan-heading">
      <ClipboardCheck size={19} aria-hidden />
      <h2>Kiểm thử trực tiếp</h2>
      <b role="status" aria-label="Số thao tác đã thử">{count}/{checks.length}</b>
    </div>
    <progress aria-label="Thao tác đã thử" value={count} max={checks.length} />
    <p>Dấu tích ghi nhận thao tác trong phiên. Kiểm tra kết quả mong đợi bên dưới trước khi kết luận.</p>
    <ol>
      {checks.map(([key, title, expected], i) =>
        <li key={key} data-checked={!!seen[key]}>
          <span>{seen[key] ? <Check size={14} aria-label="Đã thử"/> : i+1}</span>
          <div><strong>{title}</strong> · {expected}</div>
        </li>)}
    </ol>
    <div className="live-plan-actions">
      <button type="button" onClick={reset}>Đặt lại tiến độ</button>
      <button type="button" onClick={openGuide}>Sổ tay 37 ca →</button>
    </div>
  </section>
}
