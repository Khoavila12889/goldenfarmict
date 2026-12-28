const groups = [
  ['crm-', 'Chăm sóc khách', 'Đối chiếu hạn CRM và lần mua gần nhất.'],
  ['dormant-real', 'Mua lại', 'Kiểm tra chu kỳ mua riêng của khách trước khi liên hệ.'],
  ['unshipped-', 'Đơn chưa xuất', 'Đối chiếu chứng từ xuất và phần hàng còn thiếu.'],
  ['low-stock-real', 'Tồn kho', 'Kiểm tra hàng giữ chỗ và thời gian bổ sung trước khi hứa giao.'],
  ['zero-revenue-real', 'Đơn 0 đồng', 'Loại trừ hàng mẫu và khuyến mại trước khi kết luận sai giá.'],
  ['ceo-report-real', 'Báo cáo ngày', 'Kiểm tra ngày chốt và hai kỳ được so sánh.'],
]

export function reviewCases(scenarios) {
  return (Array.isArray(scenarios) ? scenarios : []).flatMap(item => {
    if (item?.real !== true || typeof item.id !== 'string') return []
    const match = groups.find(([key]) => key.endsWith('-') ? item.id.startsWith(key) : item.id === key)
    return match ? [{ ...item, group: match[1], check: match[2] }] : []
  })
}

export function countLabel(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value.toLocaleString('vi-VN') : 'Chưa có dữ liệu'
}
