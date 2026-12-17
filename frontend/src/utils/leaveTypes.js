// Danh mục loại phép dùng chung: form xin nghỉ, Dashboard duyệt,
// module Nghỉ phép/Phê duyệt, lịch nghỉ. Backend approvals.py giữ
// danh mục tương ứng để validate — sửa ở đây phải sửa cả backend.
export const LEAVE_TYPES = [
  { id: 'annual', label: 'Nghỉ phép năm', icon: '🏖️', hint: 'Trừ phép năm' },
  { id: 'compensatory', label: 'Nghỉ bù', icon: '🔁', hint: 'Bù ngày/giờ đã làm thêm' },
  { id: 'sick', label: 'Nghỉ ốm / Khám bệnh', icon: '🏥', hint: '' },
  { id: 'personal_paid', label: 'Nghỉ việc riêng có lương', icon: '💍', hint: 'Cưới hỏi, hiếu hỷ' },
  { id: 'unpaid', label: 'Nghỉ không hưởng lương', icon: '⏳', hint: '' },
  { id: 'maternity', label: 'Nghỉ thai sản', icon: '👶', hint: '' },
]

export function leaveTypeOf(id) {
  return LEAVE_TYPES.find(t => t.id === id) || null
}

// Nhãn hiển thị từ metadata đơn. Đơn cũ chưa có leave_type → "Nghỉ phép".
export function leaveTypeLabel(meta) {
  if (!meta || typeof meta !== 'object') return 'Nghỉ phép'
  if (meta.leave_type_label) return meta.leave_type_label
  const t = leaveTypeOf(meta.leave_type)
  if (t) return t.label
  // Đơn cũ: destination từng lưu nhãn loại nghỉ kèm emoji
  if (meta.destination && /nghỉ|phép/i.test(meta.destination)) {
    return meta.destination.replace(/^[^A-Za-zÀ-ỹ]+/, '').trim() || 'Nghỉ phép'
  }
  return 'Nghỉ phép'
}

export function leaveTypeDisplay(meta) {
  const t = meta && typeof meta === 'object' ? leaveTypeOf(meta.leave_type) : null
  const label = leaveTypeLabel(meta)
  return t ? `${t.icon} ${label}` : `🏖️ ${label}`
}
