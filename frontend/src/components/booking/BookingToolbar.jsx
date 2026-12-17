import React, { useRef, useState, useEffect } from 'react'
import { getBookingStats } from '../../utils/bookingUtils'
import { formatDate } from '../../utils/date'

export default function BookingToolbar({
  tab, onNewBooking, onNewTrip,
  filterDate, filterType, onFilterChange,
  bookings, canManageResources, onManageResources,
}) {
  const isBooking = tab === 'bookings'
  const stats = getBookingStats(bookings || [])
  const dateInputRef = useRef(null)
  const [displayDate, setDisplayDate] = useState(() => formatDate(filterDate))

  useEffect(() => {
    setDisplayDate(formatDate(filterDate))
  }, [filterDate])

  const shiftDay = (delta) => {
    const d = new Date(filterDate)
    d.setDate(d.getDate() + delta)
    const y = d.getFullYear()
    const m = String(d.getMonth() + 1).padStart(2, '0')
    const day = String(d.getDate()).padStart(2, '0')
    onFilterChange(`${y}-${m}-${day}`, null, null)
  }

  const openDatePicker = () => {
    dateInputRef.current?.showPicker()
  }

  const handleDateChange = (e) => {
    const val = e.target.value
    if (!val) return
    setDisplayDate(formatDate(val))
    onFilterChange(val, null, null)
  }

  const STAT_ITEMS = [
    { key: 'total', label: 'Tổng số', short: 'Tổng', icon: '📋' },
    { key: 'active', label: 'Đang sử dụng', short: 'Đang dùng', icon: '🟢' },
    { key: 'upcoming', label: 'Sắp diễn ra', short: 'Sắp tới', icon: '🟡' },
    { key: 'finished', label: 'Đã kết thúc', short: 'Đã xong', icon: '✅' },
    { key: 'expired', label: 'Đã hết giờ', short: 'Hết giờ', icon: '⏰' },
  ]

  const todayLocal = (() => {
    const d = new Date()
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  })()
  const weekdayLabel = (() => {
    const d = new Date(`${filterDate}T00:00:00`)
    if (isNaN(d.getTime())) return ''
    return ['Chủ nhật', 'Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6', 'Thứ 7'][d.getDay()]
  })()

  return (
    <div className="bk-toolbar-root">
      <div className="bk-toolbar-row">
        <div className="bk-toolbar-left">
          <button className="bk-btn bk-btn-primary" onClick={isBooking ? onNewBooking : onNewTrip}>
            <span className="bk-primary-full">{isBooking ? '+ Đặt lịch mới' : '+ Đăng ký công tác'}</span>
            <span className="bk-primary-short">{isBooking ? '+ Đặt lịch' : '+ Công tác'}</span>
          </button>
          {canManageResources && (
            <button className="bk-btn bk-manage-btn" onClick={onManageResources} aria-label="Quản lý tài nguyên" title="Quản lý tài nguyên">
              ⚙️<span className="bk-manage-label">Quản lý tài nguyên</span>
            </button>
          )}
          <select className="bk-select bk-toolbar-filter-type" value={filterType}
            onChange={e => onFilterChange(null, e.target.value, null)}>
            <option value="all">Tất cả loại</option>
            <option value="car">🚗 Xe</option>
            <option value="meeting_room">🏢 Phòng họp</option>
          </select>
        </div>

        <div className="bk-toolbar-right">
          <div className="bk-toolbar-stats">
            {STAT_ITEMS.map(item => (
              <span key={item.key} className="bk-stat-pill">
                <span className="bk-stat-pill-value">{stats[item.key]}</span>
                <span className="bk-stat-pill-label">{item.label}</span>
                <span className="bk-stat-pill-short">{item.short}</span>
              </span>
            ))}
          </div>

          <div className="bk-date-nav">
            <button className="bk-date-nav-btn" onClick={() => shiftDay(-1)} title="Ngày trước" aria-label="Ngày trước">‹</button>
            <button className="bk-date-display" onClick={openDatePicker} title="Chọn ngày" aria-label="Chọn ngày">
              <span className="bk-date-cal">📅</span>{weekdayLabel ? <span className="bk-date-weekday">{weekdayLabel} · </span> : null}<span>{displayDate}</span>
            </button>
            <input ref={dateInputRef} type="date" lang="vi" className="bk-date-hidden" aria-hidden="true" tabIndex={-1}
              value={filterDate} onChange={handleDateChange} />
            <button className="bk-date-nav-btn bk-date-next" onClick={() => shiftDay(1)} title="Ngày sau" aria-label="Ngày sau">›</button>
            {filterDate !== todayLocal && (
              <button className="bk-today-btn" onClick={() => onFilterChange(todayLocal, null, null)}>Hôm nay</button>
            )}
          </div>

        </div>
      </div>
    </div>
  )
}
