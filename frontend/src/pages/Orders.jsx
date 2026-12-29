import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Search, RefreshCw, ShoppingCart, X, Package, UserRound, CalendarDays,
  Banknote, FileText, ChevronLeft, ChevronRight, LayoutGrid, Table2, Copy,
  Eye, Printer, BarChart3, Users, TrendingUp, TrendingDown, Download,
  Database, Award, ArrowUpRight, CheckCircle2, Layers, Tag, Phone, Mail,
  MessageSquare, Clock, AlertTriangle, Plus, Trash2, Check, Bell,
  UserCheck, Briefcase, Sparkles, CalendarClock, Circle, Zap, Filter,
} from 'lucide-react'
import {
  addCrmCustomerActivity, apiErrorMessage, cancelOrderPxkPaper, deleteCrmActivity,
  exportOrdersAnalyticsCsv, getCrmTasks, getOrderDetail, getOrderPxkPaper, getOrders,
  getOrdersCustomerProfile, getOrdersCustomers, getOrdersMonthlyReport,
  runCrmAutomations, saveOrderPxkPaper, syncOrdersAnalytics, toggleCrmActivity, updateCrmCustomerMeta,
} from '../services/api'
import './Orders.css'
import { openExportSlip, openWarehouseSlip } from './exportSlip'
import { CustomerEnterpriseTools, PipelineQuotaPanel } from './OrdersCrmEnterprise'

const money = value => new Intl.NumberFormat('vi-VN').format(Math.round(Number(value || 0)))
const moneyShort = value => {
  const n = Number(value || 0)
  if (n >= 1e9) return `${(n / 1e9).toFixed(2).replace('.', ',')} tỷ`
  if (n >= 1e6) return `${(n / 1e6).toFixed(1).replace('.', ',')} tr`
  if (n >= 1e3) return `${Math.round(n / 1e3)}k`
  return String(Math.round(n))
}
const fmtMonth = ym => {
  if (!ym || !ym.includes('-')) return ym || '—'
  const [y, m] = ym.split('-')
  return `Tháng ${Number(m)}/${y}`
}
const fmtMonthShort = ym => {
  if (!ym || !ym.includes('-')) return ym || ''
  const [y, m] = ym.split('-')
  return `T${Number(m)}/${y.slice(2)}`
}
const weight = kg => {
  const v = Number(kg || 0)
  if (!v) return '—'
  const kgText = `${new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 1 }).format(v)} kg`
  return v >= 1000 ? `${kgText} · ${new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 2 }).format(v / 1000)} tấn` : kgText
}
const date = value => value ? new Intl.DateTimeFormat('vi-VN').format(new Date(value)) : '—'
const orderCreatedAt = order => {
  const day = date(order.ngay_tao || order.ngay_ct)
  const rawTime = String(order.gio_tao || '').trim()
  return rawTime ? `${day} · ${rawTime.slice(0, 8)}` : day
}
const PAGE_SIZE_DETAIL = 50
const orderStatusText = order => {
  const text = String(order.status_text || '').trim()
  return /^Status\s+/i.test(text) ? `Trạng thái ${order.status}` : (text || `Trạng thái ${order.status}`)
}

const RFM_SEGMENTS = [
  { key: 'all', label: 'Tất cả' },
  { key: 'vip', label: 'VIP' },
  { key: 'loyal', label: 'Thân thiết' },
  { key: 'potential', label: 'Tiềm năng' },
  { key: 'reorder_overdue', label: 'Trễ chu kỳ đặt' },
  { key: 'at_risk', label: 'Cần chăm sóc' },
  { key: 'hibernating', label: 'Ngủ đông' },
  { key: 'followup', label: 'Có lịch hẹn' },
]

const LIFECYCLE_STAGES = [
  { key: 'lead', label: 'Tiềm năng (Lead)' },
  { key: 'active', label: 'Đang mua hàng' },
  { key: 'vip', label: 'Khách hàng VIP' },
  { key: 'at_risk', label: 'Cần giữ chân' },
  { key: 'churned', label: 'Ngừng giao dịch' },
]

const ACTIVITY_TYPES = [
  { key: 'call', label: 'Gọi điện', icon: Phone },
  { key: 'zalo', label: 'Zalo', icon: MessageSquare },
  { key: 'meeting', label: 'Gặp mặt', icon: Users },
  { key: 'email', label: 'Email', icon: Mail },
  { key: 'note', label: 'Ghi chú', icon: FileText },
  { key: 'task', label: 'Nhắc việc', icon: CalendarClock },
]

const PRESET_TAGS = ['Đại lý cấp 1', 'Horeca', 'Siêu thị', 'Ưu tiên', 'Công nợ', 'Chăm sóc định kỳ']

function resolveTotals(order) {
  const truoc = Number(order.tong_tien_truoc_thue ?? order.tong_tien ?? 0)
  const thue = Number(order.tong_thue ?? 0)
  let sau = Number(order.tong_tien_sau_thue ?? 0)
  if (!sau && truoc) sau = truoc + thue
  return { truoc, thue, sau, coThue: Number(order.thue_yn ?? 0) > 0 || thue > 0 }
}

function lineAmounts(item) {
  const truoc = Number(item.tien_truoc_thue ?? item.thanh_tien ?? 0)
  const thue = Number(item.thue ?? 0)
  const sau = Number(item.tien_sau_thue ?? (truoc + thue))
  return { truoc, thue, sau, thueSuat: Number(item.thue_suat ?? 0) }
}

async function triggerCsvDownload(params, fallbackName) {
  const res = await exportOrdersAnalyticsCsv(params)
  const url = URL.createObjectURL(res.data)
  const a = document.createElement('a')
  a.href = url
  a.download = fallbackName
  a.click()
  URL.revokeObjectURL(url)
}

function MomBadge({ pct }) {
  if (pct == null || Number.isNaN(pct)) return null
  const up = pct >= 0
  return (
    <span className={`oa-mom ${up ? 'up' : 'down'}`}>
      {up ? <TrendingUp size={12} aria-hidden="true" /> : <TrendingDown size={12} aria-hidden="true" />}
      {up ? '+' : ''}{pct}% MoM
    </span>
  )
}

function RfmBadge({ segment, label }) {
  const seg = segment || 'potential'
  const text = label || (seg === 'vip' ? 'VIP' : seg === 'loyal' ? 'Thân thiết' : seg === 'at_risk' ? 'Cần chăm sóc' : seg === 'hibernating' ? 'Ngủ đông' : 'Tiềm năng')
  return <span className={`oa-tier seg-${seg}`}>{text}</span>
}

function RecencyBadge({ days }) {
  if (days == null) return <span className="crm-recency muted">—</span>
  const tone = days <= 15 ? 'fresh' : days <= 30 ? 'warm' : 'risk'
  const text = days === 0 ? 'Hôm nay' : `${days} ngày trước`
  return <span className={`crm-recency ${tone}`}>{text}</span>
}

// ─── Tab 2: Báo cáo doanh thu & dự báo CRM ──────────────────────────
function MonthlyReportPanel({ onOpenCustomer, onJumpAtRisk, onJumpTasks }) {
  const [month, setMonth] = useState('')
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [syncing, setSyncing] = useState(false)
  const [error, setError] = useState('')

  const load = useCallback(async (targetMonth = month) => {
    setLoading(true); setError('')
    try {
      const res = await getOrdersMonthlyReport({ month: targetMonth || '', months: 6 })
      setData(res.data)
      if (!targetMonth && res.data?.selected_month) {
        setMonth(res.data.selected_month)
      }
    } catch (err) {
      setError(apiErrorMessage(err))
    } finally {
      setLoading(false)
    }
  }, [month])

  useEffect(() => { void load('') }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const selectMonth = m => {
    setMonth(m)
    void load(m)
  }

  const handleDeepSync = async () => {
    setSyncing(true); setError('')
    try {
      await syncOrdersAnalytics(120)
      await load(month)
    } catch (err) {
      setError(apiErrorMessage(err))
    } finally {
      setSyncing(false)
    }
  }

  const handleExport = async () => {
    try {
      await triggerCsvDownload({ kind: 'monthly' }, 'bao-cao-don-hang-theo-thang.csv')
    } catch (err) {
      setError(apiErrorMessage(err))
    }
  }

  const kpis = data?.kpis || {}
  const monthly = data?.monthly || []
  const daily = data?.daily || []
  const maxMonthRev = Math.max(1, ...monthly.map(m => Number(m.revenue || 0)))
  const maxDailyRev = Math.max(1, ...daily.map(d => Number(d.revenue || 0)))
  const maxCatRev = Math.max(1, ...(data?.categories || []).map(c => Number(c.revenue || 0)))
  const maxBrandRev = Math.max(1, ...(data?.brands || []).map(b => Number(b.revenue || 0)))

  const totalCust = Math.max(1, Number(kpis.customers || 0))
  const returningPct = Math.round((Number(kpis.returning_customers || 0) / totalCust) * 100)
  const newPct = Math.max(0, 100 - returningPct)
  const hasForecast = kpis.projected_revenue && kpis.projected_revenue > kpis.revenue

  return (
    <div className="oa-wrap">
      <div className="oa-bar">
        <div className="oa-month-pills" role="tablist" aria-label="Chọn tháng báo cáo">
          {monthly.map(m => (
            <button
              key={m.month}
              type="button"
              role="tab"
              aria-selected={data?.selected_month === m.month}
              className={data?.selected_month === m.month ? 'active' : ''}
              onClick={() => selectMonth(m.month)}
            >
              {fmtMonthShort(m.month)}
            </button>
          ))}
        </div>
        <div className="oa-bar-actions">
          <button type="button" className="oa-btn" onClick={handleDeepSync} disabled={syncing || loading} title="Đồng bộ thêm dữ liệu đơn hàng lịch sử">
            <Database size={15} className={syncing ? 'spin' : ''} aria-hidden="true" />
            <span>{syncing ? 'Đang đồng bộ…' : 'Đồng bộ sâu'}</span>
          </button>
          <button type="button" className="oa-btn primary" onClick={handleExport} disabled={!data}>
            <Download size={15} aria-hidden="true" /> <span>Xuất CSV</span>
          </button>
        </div>
      </div>

      {data?.coverage && (
        <div className="oa-coverage">
          <span>
            Dữ liệu phân tích: <strong>{money(data.coverage.total_cached)} đơn</strong>
            {data.coverage.min_date && data.coverage.max_date && (
              <> · từ <strong>{date(data.coverage.min_date)}</strong> đến <strong>{date(data.coverage.max_date)}</strong></>
            )}
            {data.coverage.last_sync_at && <> · cập nhật {data.coverage.last_sync_at}</>}
          </span>
          {(kpis.at_risk_customers > 0 || kpis.pending_followups > 0) && (
            <div className="crm-alert-strip">
              {kpis.at_risk_customers > 0 && (
                <button type="button" className="crm-alert-pill warn" onClick={onJumpAtRisk}>
                  <AlertTriangle size={13} aria-hidden="true" />
                  <span>{kpis.at_risk_customers} KH &gt;30 ngày chưa đặt</span>
                </button>
              )}
              {kpis.pending_followups > 0 && (
                <button type="button" className="crm-alert-pill info" onClick={onJumpTasks}>
                  <Bell size={13} aria-hidden="true" />
                  <span>{kpis.pending_followups} lịch chăm sóc đang mở</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {error && <div className="orders-error">{error}</div>}
      {loading && !data ? (
        <div className="orders-empty">Đang tổng hợp báo cáo theo tháng…</div>
      ) : data && (
        <>
          {/* 5 KPI Cards */}
          <div className="oa-kpi-grid">
            <article className="oa-kpi accent">
              <div className="oa-kpi-top">
                <span>Doanh thu {fmtMonthShort(data.selected_month)}</span>
                <MomBadge pct={kpis.revenue_mom_pct} />
              </div>
              <strong>{moneyShort(kpis.revenue)} đ</strong>
              <small>
                {hasForecast ? `Dự báo cả tháng: ~${moneyShort(kpis.projected_revenue)} đ` : `Chính xác: ${money(kpis.revenue)} đ`}
              </small>
            </article>
            <article className="oa-kpi">
              <div className="oa-kpi-top">
                <span>Tổng đơn hàng</span>
                <MomBadge pct={kpis.orders_mom_pct} />
              </div>
              <strong>{money(kpis.orders)}</strong>
              <small>Trước thuế: {moneyShort(kpis.revenue_pre_tax)} đ</small>
            </article>
            <article className="oa-kpi">
              <div className="oa-kpi-top"><span>Khách hàng mua</span></div>
              <strong>{money(kpis.customers)}</strong>
              <small>+{money(kpis.new_customers)} mới · {money(kpis.returning_customers)} quay lại</small>
            </article>
            <article className="oa-kpi">
              <div className="oa-kpi-top"><span>Giá trị TB / đơn</span></div>
              <strong>{moneyShort(kpis.aov)} đ</strong>
              <small>{money(kpis.aov)} đ / đơn</small>
            </article>
            <article className="oa-kpi">
              <div className="oa-kpi-top"><span>Tỷ lệ xuất kho</span></div>
              <strong>{kpis.fulfillment_pct}%</strong>
              <small>{money(kpis.exported_orders)} đã xuất · {money(kpis.pending_orders)} chờ</small>
            </article>
          </div>

          {/* CRM Pipeline & Customer Retention Strip */}
          <div className="crm-pipeline-grid">
            <section className="oa-card crm-pipe-card">
              <header className="oa-card-head">
                <h3><CheckCircle2 size={16} aria-hidden="true" /> Tiến độ xử lý &amp; xuất kho</h3>
                <small>{kpis.fulfillment_pct}% hoàn tất</small>
              </header>
              <div className="crm-stacked-bar" role="img" aria-label={`Đã xuất ${kpis.exported_orders} đơn, chờ xuất ${kpis.pending_orders} đơn`}>
                <div className="crm-stacked-seg done" style={{ width: `${Math.min(100, Number(kpis.fulfillment_pct || 0))}%` }} />
              </div>
              <div className="crm-pipe-legend">
                <span><i className="dot done" /> Đã xuất kho: <strong>{money(kpis.exported_orders)}</strong></span>
                <span><i className="dot pending" /> Chờ xuất kho: <strong>{money(kpis.pending_orders)}</strong></span>
              </div>
            </section>

            <section className="oa-card crm-pipe-card">
              <header className="oa-card-head">
                <h3><UserCheck size={16} aria-hidden="true" /> Cơ cấu giữ chân khách hàng</h3>
                <small>{returningPct}% khách quay lại</small>
              </header>
              <div className="crm-stacked-bar" role="img" aria-label={`Khách quay lại ${returningPct}%, khách mới ${newPct}%`}>
                <div className="crm-stacked-seg returning" style={{ width: `${returningPct}%` }} />
                <div className="crm-stacked-seg newcust" style={{ width: `${newPct}%` }} />
              </div>
              <div className="crm-pipe-legend">
                <span><i className="dot returning" /> Khách quay lại: <strong>{money(kpis.returning_customers)} ({returningPct}%)</strong></span>
                <span><i className="dot newcust" /> Khách mới: <strong>{money(kpis.new_customers)} ({newPct}%)</strong></span>
              </div>
            </section>
          </div>

          {/* 2 Charts side-by-side: Monthly comparison + Daily trend */}
          <div className="oa-charts-grid">
            <section className="oa-card">
              <header className="oa-card-head">
                <h3><BarChart3 size={16} aria-hidden="true" /> Doanh thu theo tháng</h3>
                <small>Bấm cột để xem chi tiết tháng</small>
              </header>
              <div className="oa-bar-chart">
                {monthly.map(m => {
                  const pct = Math.max(8, Math.round((Number(m.revenue || 0) / maxMonthRev) * 100))
                  const active = m.month === data.selected_month
                  return (
                    <button
                      key={m.month}
                      type="button"
                      className={`oa-bar-col${active ? ' active' : ''}`}
                      onClick={() => selectMonth(m.month)}
                      title={`${fmtMonth(m.month)}: ${money(m.revenue)} đ (${m.orders} đơn)`}
                    >
                      <span className="oa-bar-val">{moneyShort(m.revenue)}</span>
                      <div className="oa-bar-track">
                        <div className="oa-bar-fill" style={{ height: `${pct}%` }} />
                      </div>
                      <span className="oa-bar-lbl">{fmtMonthShort(m.month)}</span>
                      <small className="oa-bar-sub">{m.orders} đơn</small>
                    </button>
                  )
                })}
              </div>
            </section>

            <section className="oa-card">
              <header className="oa-card-head">
                <h3><CalendarDays size={16} aria-hidden="true" /> Xu hướng ngày · {fmtMonth(data.selected_month)}</h3>
                <small>{daily.length} ngày có đơn</small>
              </header>
              {daily.length === 0 ? (
                <div className="orders-empty" style={{ padding: '2rem 1rem' }}>Chưa có dữ liệu ngày.</div>
              ) : (
                <div className="oa-daily-chart">
                  {daily.map(d => {
                    const pct = Math.max(8, Math.round((Number(d.revenue || 0) / maxDailyRev) * 100))
                    return (
                      <div
                        key={d.iso_date}
                        className="oa-daily-col"
                        title={`Ngày ${d.day}: ${money(d.revenue)} đ · ${d.orders} đơn`}
                      >
                        <div className="oa-daily-track">
                          <div className="oa-daily-fill" style={{ height: `${pct}%` }} />
                        </div>
                        <span>{d.day.slice(0, 2)}</span>
                      </div>
                    )
                  })}
                </div>
              )}
            </section>
          </div>

          {/* Bottom 2-column: Top Customers of Month + Category/Brand breakdown */}
          <div className="oa-charts-grid">
            <section className="oa-card">
              <header className="oa-card-head">
                <h3><Award size={16} aria-hidden="true" /> Top khách hàng · {fmtMonthShort(data.selected_month)}</h3>
                <small>Bấm vào KH để mở hồ sơ CRM 360°</small>
              </header>
              <div className="oa-rank-list">
                {(data.top_customers || []).length === 0 && <p className="oa-muted">Chưa có dữ liệu khách hàng.</p>}
                {(data.top_customers || []).map((c, idx) => (
                  <button
                    key={c.ma_kh}
                    type="button"
                    className="oa-rank-row"
                    onClick={() => onOpenCustomer(c.ma_kh)}
                  >
                    <span className={`oa-rank-num${idx < 3 ? ' top' : ''}`}>{idx + 1}</span>
                    <div className="oa-rank-main">
                      <strong>{c.ten_kh}</strong>
                      <small>{c.ma_kh} · {c.orders} đơn · tỷ trọng {c.share_pct}%</small>
                    </div>
                    <div className="oa-rank-val">
                      <strong>{moneyShort(c.revenue)} đ</strong>
                      <ArrowUpRight size={14} aria-hidden="true" />
                    </div>
                  </button>
                ))}
              </div>
            </section>

            <section className="oa-card">
              <header className="oa-card-head">
                <h3><Layers size={16} aria-hidden="true" /> Ngành hàng &amp; Thương hiệu (30 ngày)</h3>
                <small>Dữ liệu bán hàng ERP</small>
              </header>
              <div className="oa-split-bars">
                <div>
                  <h4 className="oa-sub-title"><Layers size={13} aria-hidden="true" /> Top Ngành hàng</h4>
                  {(data.categories || []).length === 0 && <p className="oa-muted">Chưa có dữ liệu.</p>}
                  {(data.categories || []).slice(0, 6).map(cat => (
                    <div className="oa-prog-row" key={cat.name}>
                      <div className="oa-prog-head">
                        <span>{cat.name}</span>
                        <strong>{moneyShort(cat.revenue)} đ</strong>
                      </div>
                      <div className="oa-prog-track">
                        <div className="oa-prog-fill" style={{ width: `${Math.max(5, Math.round((cat.revenue / maxCatRev) * 100))}%` }} />
                      </div>
                    </div>
                  ))}
                </div>
                <div>
                  <h4 className="oa-sub-title"><Tag size={13} aria-hidden="true" /> Top Thương hiệu</h4>
                  {(data.brands || []).length === 0 && <p className="oa-muted">Chưa có dữ liệu.</p>}
                  {(data.brands || []).slice(0, 6).map(br => (
                    <div className="oa-prog-row" key={br.name}>
                      <div className="oa-prog-head">
                        <span>{br.name}</span>
                        <strong>{moneyShort(br.revenue)} đ</strong>
                      </div>
                      <div className="oa-prog-track">
                        <div className="oa-prog-fill alt" style={{ width: `${Math.max(5, Math.round((br.revenue / maxBrandRev) * 100))}%` }} />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </section>
          </div>
        </>
      )}
    </div>
  )
}

// ─── Tab 3: Phân tích Khách hàng chuẩn CRM (RFM + Churn + Follow-up) ──
function CustomersPanel({ onOpenCustomer, initialSegment = 'all', refreshKey = 0 }) {
  const [month, setMonth] = useState('all')
  const [segment, setSegment] = useState(initialSegment)
  const [mineOnly, setMineOnly] = useState(false)
  const [q, setQ] = useState('')
  const [sort, setSort] = useState('revenue')
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    if (initialSegment) setSegment(initialSegment)
  }, [initialSegment])

  const load = useCallback(async (next = { month, q, sort, segment, mineOnly }) => {
    setLoading(true); setError('')
    try {
      const res = await getOrdersCustomers({
        month: next.month,
        q: next.q.trim(),
        sort: next.sort,
        segment: next.segment,
        mine_only: next.mineOnly,
        limit: 150,
      })
      setData(res.data)
    } catch (err) {
      setError(apiErrorMessage(err))
    } finally {
      setLoading(false)
    }
  }, [month, q, sort, segment, mineOnly])

  useEffect(() => { void load({ month, q, sort, segment, mineOnly }) }, [month, sort, segment, mineOnly, refreshKey]) // eslint-disable-line react-hooks/exhaustive-deps

  const handleExport = async () => {
    try {
      await triggerCsvDownload({ kind: 'customers', month }, `khach-hang-crm-${month}.csv`)
    } catch (err) {
      setError(apiErrorMessage(err))
    }
  }

  const s = data?.summary || {}
  const segCounts = data?.segment_counts || {}
  const list = data?.customers || []

  return (
    <div className="oa-wrap">
      {data && (
        <div className="oa-kpi-grid four">
          <article className="oa-kpi accent">
            <div className="oa-kpi-top"><span>Tổng doanh thu</span></div>
            <strong>{moneyShort(s.total_revenue)} đ</strong>
            <small>{money(s.total_orders)} đơn hàng</small>
          </article>
          <article className="oa-kpi">
            <div className="oa-kpi-top"><span>Tổng khách hàng</span></div>
            <strong>{money(s.total_customers)}</strong>
            <small>TB {moneyShort(s.avg_revenue_per_customer)} đ / KH</small>
          </article>
          <article className="oa-kpi">
            <div className="oa-kpi-top"><span>Tỷ lệ mua lặp lại</span></div>
            <strong>{s.repeat_rate_pct}%</strong>
            <small>Khách có từ 2 đơn trở lên</small>
          </article>
          <button
            type="button"
            className={`oa-kpi crm-kpi-action${segment === 'at_risk' ? ' is-selected' : ''}`}
            onClick={() => setSegment(segment === 'at_risk' ? 'all' : 'at_risk')}
          >
            <div className="oa-kpi-top">
              <span>Cần chăm sóc (&gt;30 ngày)</span>
              <AlertTriangle size={14} className="crm-warn-ico" aria-hidden="true" />
            </div>
            <strong>{money(s.at_risk_count)}</strong>
            <small>Bấm để lọc khách có nguy cơ rời bỏ</small>
          </button>
        </div>
      )}

      {/* RFM Segment Chips — flex-wrap reflow safe */}
      <div className="crm-segment-chips" role="tablist" aria-label="Phân khúc khách hàng RFM">
        {RFM_SEGMENTS.map(seg => (
          <button
            key={seg.key}
            type="button"
            role="tab"
            aria-selected={segment === seg.key}
            className={`crm-chip seg-${seg.key}${segment === seg.key ? ' active' : ''}`}
            onClick={() => setSegment(seg.key)}
          >
            <span>{seg.label}</span>
            {segCounts[seg.key] != null && <b>{segCounts[seg.key]}</b>}
          </button>
        ))}
      </div>

      <div className="oa-filter-bar">
        <form className="orders-search" onSubmit={e => { e.preventDefault(); void load({ month, q, sort, segment }) }}>
          <Search size={16} aria-hidden="true" />
          <input
            value={q}
            onChange={e => { setQ(e.target.value); if (!e.target.value) void load({ month, q: '', sort, segment }) }}
            placeholder="Tìm tên KH, mã KH, người phụ trách, tag..."
            autoComplete="off"
          />
          {q && (
            <button type="button" className="orders-search-clear" aria-label="Xóa từ khóa" onClick={() => { setQ(''); void load({ month, q: '', sort, segment }) }}>
              <X size={15} />
            </button>
          )}
        </form>
        <div className="oa-filter-controls">
          <select value={month} onChange={e => setMonth(e.target.value)} aria-label="Lọc theo tháng">
            <option value="all">Tất cả các tháng</option>
            {(data?.months || []).map(m => <option key={m} value={m}>{fmtMonth(m)}</option>)}
          </select>
          <select value={sort} onChange={e => setSort(e.target.value)} aria-label="Sắp xếp khách hàng">
            <option value="revenue">Doanh thu cao nhất</option>
            <option value="risk">Ưu tiên chăm sóc (Rủi ro cao)</option>
            <option value="orders">Số đơn nhiều nhất</option>
            <option value="latest">Mua gần nhất</option>
          </select>
          <button type="button" className={`oa-btn${mineOnly ? ' primary' : ''}`} onClick={() => setMineOnly(v => !v)} title="Chỉ hiện khách hàng bạn phụ trách">
            <Filter size={14} aria-hidden="true" /> <span>KH của tôi</span>
          </button>
          <button type="button" className="oa-btn primary" onClick={handleExport} disabled={!data}>
            <Download size={15} aria-hidden="true" /> <span>Xuất CSV</span>
          </button>
        </div>
      </div>

      {error && <div className="orders-error">{error}</div>}
      {loading && !data ? (
        <div className="orders-empty">Đang phân tích dữ liệu khách hàng CRM…</div>
      ) : list.length === 0 ? (
        <div className="orders-empty"><Users size={38} aria-hidden="true" /> Không tìm thấy khách hàng trong phân khúc này</div>
      ) : (
        <>
          <div className="orders-table-view">
            <table>
              <thead>
                <tr>
                  <th>#</th>
                  <th>Khách hàng &amp; Tags</th>
                  <th>Phân khúc RFM</th>
                  <th>Phụ trách / Lịch hẹn</th>
                  <th className="money-col">Số đơn</th>
                  <th className="money-col">Doanh thu</th>
                  <th>Tỷ trọng</th>
                  <th>Mua gần nhất</th>
                </tr>
              </thead>
              <tbody>
                {list.map((c, idx) => (
                  <tr key={c.ma_kh} className="oa-clickable-row" onClick={() => onOpenCustomer(c.ma_kh)}>
                    <td><span className={`oa-rank-num${idx < 3 ? ' top' : ''}`}>{idx + 1}</span></td>
                    <td>
                      <strong>{c.ten_kh}</strong>
                      <small>{c.ma_kh}{c.phone ? ` · ${c.phone}` : ''}</small>
                      {c.tags?.length > 0 && (
                        <div className="crm-inline-tags">
                          {c.tags.slice(0, 3).map(t => <span key={t} className="crm-tag-mini">{t}</span>)}
                          {c.tags.length > 3 && <span className="crm-tag-mini more">+{c.tags.length - 3}</span>}
                        </div>
                      )}
                    </td>
                    <td><RfmBadge segment={c.rfm_segment} label={c.rfm_label} /></td>
                    <td>
                      <div className="crm-owner-cell">
                        {c.owner_name ? <span className="crm-owner-name"><Briefcase size={12} aria-hidden="true" /> {c.owner_name}</span> : <span className="oa-muted">Chưa gán</span>}
                        {c.next_followup_date && (
                          <span className="crm-fu-badge"><CalendarClock size={11} aria-hidden="true" /> {date(c.next_followup_date)}</span>
                        )}
                        {c.open_tasks > 0 && (
                          <span className="crm-task-dot">{c.open_tasks} việc</span>
                        )}
                      </div>
                    </td>
                    <td className="money-col">
                      <strong>{money(c.orders)}</strong>
                      <small>XK {c.fulfillment_pct}%</small>
                    </td>
                    <td className="money-col">
                      <strong style={{ color: '#0a5b35' }}>{money(c.revenue)} đ</strong>
                      <small>TB {moneyShort(c.aov)}</small>
                    </td>
                    <td>
                      <div className="oa-share-cell">
                        <div className="oa-prog-track"><div className="oa-prog-fill" style={{ width: `${Math.min(100, Math.max(4, c.share_pct * 3))}%` }} /></div>
                        <small>{c.share_pct}%</small>
                      </div>
                    </td>
                    <td>
                      <div className="crm-recency-cell">
                        <span>{date(c.last_order_date)}</span>
                        <RecencyBadge days={c.days_since_last} />
                        {c.reorder_status === 'overdue' && (
                          <span className="crm-reorder-pill overdue">Trễ chu kỳ {c.overdue_cycle_days}d (TB {c.avg_cycle_days}d)</span>
                        )}
                        {c.reorder_status === 'due_soon' && (
                          <span className="crm-reorder-pill soon">Sắp đến chu kỳ ({c.avg_cycle_days}d)</span>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="oa-mobile-cust-list">
            {list.map((c, idx) => (
              <article key={c.ma_kh} className="order-card oa-cust-card" onClick={() => onOpenCustomer(c.ma_kh)}>
                <div className="order-card-top">
                  <span className={`oa-rank-num${idx < 3 ? ' top' : ''}`}>{idx + 1}</span>
                  <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                    <RecencyBadge days={c.days_since_last} />
                    <RfmBadge segment={c.rfm_segment} label={c.rfm_label} />
                  </div>
                </div>
                <h3>{c.ten_kh}</h3>
                {c.tags?.length > 0 && (
                  <div className="crm-inline-tags" style={{ marginBottom: '6px' }}>
                    {c.tags.slice(0, 3).map(t => <span key={t} className="crm-tag-mini">{t}</span>)}
                  </div>
                )}
                <div className="order-meta">
                  <span>{c.ma_kh} · {c.orders} đơn{c.owner_name ? ` · ${c.owner_name}` : ''}</span>
                  <span className="order-card-total"><b>{moneyShort(c.revenue)} đ</b></span>
                </div>
                <div className="order-footer">
                  <small>Tỷ trọng {c.share_pct}% · TB {moneyShort(c.aov)} đ</small>
                  {c.next_followup_date ? (
                    <span className="crm-fu-badge"><CalendarClock size={11} aria-hidden="true" /> Hẹn {date(c.next_followup_date)}</span>
                  ) : (
                    <small>Gần nhất: {date(c.last_order_date)}</small>
                  )}
                </div>
              </article>
            ))}
          </div>
        </>
      )}
    </div>
  )
}

// ─── Tab 4: Trung tâm Lịch chăm sóc & Nhắc việc CRM ──────────────────
function CrmTasksPanel({ onOpenCustomer, refreshKey = 0 }) {
  const [status, setStatus] = useState('open')
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [runningAuto, setRunningAuto] = useState(false)
  const [autoMsg, setAutoMsg] = useState('')
  const [error, setError] = useState('')

  const load = useCallback(async (st = status) => {
    setLoading(true); setError('')
    try {
      const res = await getCrmTasks(st)
      setData(res.data)
    } catch (err) {
      setError(apiErrorMessage(err))
    } finally {
      setLoading(false)
    }
  }, [status])

  useEffect(() => { void load(status) }, [status, refreshKey]) // eslint-disable-line react-hooks/exhaustive-deps

  const handleToggle = async (task) => {
    try {
      await toggleCrmActivity(task.id, !task.is_done)
      await load(status)
    } catch (err) {
      setError(apiErrorMessage(err))
    }
  }

  const handleRunAutomation = async () => {
    setRunningAuto(true); setAutoMsg(''); setError('')
    try {
      const res = await runCrmAutomations()
      const d = res.data || {}
      setAutoMsg(`CRM Automation: đã quét ${d.scanned_overdue || 0} KH trễ chu kỳ / >30 ngày, tạo mới ${d.created_count || 0} nhắc việc.`)
      await load(status)
    } catch (err) {
      setError(apiErrorMessage(err))
    } finally {
      setRunningAuto(false)
    }
  }

  const today = data?.today || ''
  const tasks = data?.tasks || []
  const followups = data?.followups || []
  const sum = data?.summary || {}

  return (
    <div className="oa-wrap">
      <div className="oa-bar">
        <div className="oa-month-pills" role="tablist" aria-label="Trạng thái lịch chăm sóc">
          {[
            ['open', 'Cần xử lý'],
            ['overdue', 'Quá hạn'],
            ['done', 'Đã hoàn thành'],
            ['all', 'Tất cả'],
          ].map(([k, lbl]) => (
            <button key={k} type="button" role="tab" aria-selected={status === k} className={status === k ? 'active' : ''} onClick={() => setStatus(k)}>
              {lbl}
            </button>
          ))}
        </div>
        <div className="oa-bar-actions">
          <button type="button" className="oa-btn primary" onClick={handleRunAutomation} disabled={runningAuto || loading}>
            <Zap size={14} aria-hidden="true" /> <span>{runningAuto ? 'Đang quét…' : 'Tự động sinh nhắc việc'}</span>
          </button>
          <button type="button" className="oa-btn" onClick={() => load(status)} disabled={loading}>
            <RefreshCw size={14} className={loading ? 'spin' : ''} aria-hidden="true" /> Làm mới
          </button>
        </div>
      </div>
      {autoMsg && <div className="crm-save-ok"><CheckCircle2 size={15} aria-hidden="true" /> {autoMsg}</div>}

      {data && (
        <div className="oa-kpi-grid four" style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
          <article className="oa-kpi accent">
            <div className="oa-kpi-top"><span>Lịch hẹn khách hàng</span></div>
            <strong>{sum.followups_count || 0}</strong>
            <small>Khách hàng đã đặt lịch chăm sóc</small>
          </article>
          <article className="oa-kpi">
            <div className="oa-kpi-top"><span>Nhắc việc CRM</span></div>
            <strong>{sum.tasks_count || 0}</strong>
            <small>Đầu việc theo dõi đơn / chăm sóc</small>
          </article>
          <article className="oa-kpi">
            <div className="oa-kpi-top"><span>Quá hạn cần xử lý</span></div>
            <strong style={{ color: (sum.overdue_count || 0) > 0 ? '#dc2626' : '#0a5b35' }}>{sum.overdue_count || 0}</strong>
            <small>Ưu tiên liên hệ trong hôm nay</small>
          </article>
        </div>
      )}

      {error && <div className="orders-error">{error}</div>}

      {loading && !data ? (
        <div className="orders-empty">Đang tải lịch chăm sóc CRM…</div>
      ) : (
        <div className="oa-charts-grid">
          <section className="oa-card">
            <header className="oa-card-head">
              <h3><CalendarClock size={16} aria-hidden="true" /> Lịch hẹn chăm sóc khách hàng</h3>
              <small>{followups.length} lịch hẹn</small>
            </header>
            {followups.length === 0 ? (
              <div className="orders-empty" style={{ minHeight: '140px' }}>
                <CalendarClock size={28} aria-hidden="true" />
                <span>Chưa có lịch hẹn nào. Mở Hồ sơ KH 360° để đặt lịch chăm sóc.</span>
              </div>
            ) : (
              <div className="oa-rank-list">
                {followups.map(f => {
                  const isOverdue = f.next_followup_date && today && f.next_followup_date < today
                  return (
                    <button key={f.ma_kh} type="button" className={`oa-rank-row${isOverdue ? ' is-overdue' : ''}`} onClick={() => onOpenCustomer(f.ma_kh)}>
                      <span className={`crm-date-pill${isOverdue ? ' overdue' : ''}`}>{date(f.next_followup_date)}</span>
                      <div className="oa-rank-main">
                        <strong>{f.ten_kh}</strong>
                        <small>{f.next_followup_note || 'Chăm sóc định kỳ'}{f.owner_name ? ` · ${f.owner_name}` : ''}</small>
                      </div>
                      <ArrowUpRight size={15} aria-hidden="true" />
                    </button>
                  )
                })}
              </div>
            )}
          </section>

          <section className="oa-card">
            <header className="oa-card-head">
              <h3><CheckCircle2 size={16} aria-hidden="true" /> Danh sách nhắc việc (Tasks)</h3>
              <small>{tasks.length} việc</small>
            </header>
            {tasks.length === 0 ? (
              <div className="orders-empty" style={{ minHeight: '140px' }}>
                <CheckCircle2 size={28} aria-hidden="true" />
                <span>Chưa có nhắc việc nào trong mục này.</span>
              </div>
            ) : (
              <div className="crm-task-list">
                {tasks.map(t => {
                  const isOverdue = !t.is_done && t.due_date && today && t.due_date < today
                  return (
                    <div key={t.id} className={`crm-task-row${t.is_done ? ' done' : ''}${isOverdue ? ' overdue' : ''}`}>
                      <button
                        type="button"
                        className="crm-check-btn"
                        onClick={() => handleToggle(t)}
                        aria-label={t.is_done ? 'Đánh dấu chưa xong' : 'Đánh dấu hoàn thành'}
                      >
                        {t.is_done ? <CheckCircle2 size={18} /> : <Circle size={18} />}
                      </button>
                      <div className="crm-task-body" onClick={() => onOpenCustomer(t.ma_kh)}>
                        <strong>{t.content}</strong>
                        <small>
                          <span className="crm-task-cust">{t.ten_kh}</span>
                          {t.due_date && <> · Hạn {date(t.due_date)}</>}
                          {t.created_by_name && <> · {t.created_by_name}</>}
                        </small>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  )
}

// ─── Customer 360° CRM Drawer (Overview · Timeline · CRM Profile) ────
function CustomerProfileDrawer({ maKh, onClose, onOpenOrder, onCrmChanged }) {
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [subTab, setSubTab] = useState('overview') // overview | activities | profile

  // Activity form state
  const [actType, setActType] = useState('call')
  const [actContent, setActContent] = useState('')
  const [actOutcome, setActOutcome] = useState('')
  const [actDueDate, setActDueDate] = useState('')
  const [submittingAct, setSubmittingAct] = useState(false)

  // CRM Profile form state
  const [crmForm, setCrmForm] = useState({
    lifecycle_stage: 'active',
    owner_name: '',
    phone: '',
    email: '',
    address: '',
    tags: [],
    next_followup_date: '',
    next_followup_note: '',
  })
  const [tagInput, setTagInput] = useState('')
  const [savingProfile, setSavingProfile] = useState(false)
  const [saveMsg, setSaveMsg] = useState('')

  const fetchProfile = useCallback(async () => {
    if (!maKh) return
    setLoading(true); setError('')
    try {
      const res = await getOrdersCustomerProfile(maKh)
      setData(res.data)
      const crm = res.data?.crm || {}
      setCrmForm({
        lifecycle_stage: crm.lifecycle_stage || 'active',
        owner_name: crm.owner_name || '',
        phone: crm.phone || '',
        email: crm.email || '',
        address: crm.address || '',
        tags: crm.tags || [],
        next_followup_date: crm.next_followup_date || '',
        next_followup_note: crm.next_followup_note || '',
      })
    } catch (err) {
      setError(apiErrorMessage(err))
    } finally {
      setLoading(false)
    }
  }, [maKh])

  useEffect(() => {
    setSubTab('overview')
    setSaveMsg('')
    void fetchProfile()
  }, [fetchProfile])

  useEffect(() => {
    if (!maKh) return undefined
    const onKey = e => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [maKh, onClose])

  const handleAddActivity = async e => {
    e.preventDefault()
    if (!actContent.trim()) return
    setSubmittingAct(true); setError('')
    try {
      const res = await addCrmCustomerActivity(maKh, {
        activity_type: actType,
        content: actContent.trim(),
        outcome: actOutcome.trim(),
        due_date: actType === 'task' && actDueDate ? actDueDate : null,
      })
      setData(prev => prev ? { ...prev, activities: [res.data.activity, ...(prev.activities || [])] } : prev)
      setActContent(''); setActOutcome(''); setActDueDate('')
      onCrmChanged?.()
    } catch (err) {
      setError(apiErrorMessage(err))
    } finally {
      setSubmittingAct(false)
    }
  }

  const handleToggleActivity = async act => {
    try {
      await toggleCrmActivity(act.id, !act.is_done)
      setData(prev => prev ? {
        ...prev,
        activities: (prev.activities || []).map(a => a.id === act.id ? { ...a, is_done: !a.is_done } : a),
      } : prev)
      onCrmChanged?.()
    } catch (err) {
      setError(apiErrorMessage(err))
    }
  }

  const handleDeleteActivity = async actId => {
    try {
      await deleteCrmActivity(actId)
      setData(prev => prev ? {
        ...prev,
        activities: (prev.activities || []).filter(a => a.id !== actId),
      } : prev)
      onCrmChanged?.()
    } catch (err) {
      setError(apiErrorMessage(err))
    }
  }

  const toggleTag = tag => {
    setCrmForm(prev => {
      const exists = prev.tags.includes(tag)
      return { ...prev, tags: exists ? prev.tags.filter(t => t !== tag) : [...prev.tags, tag].slice(0, 12) }
    })
  }

  const addCustomTag = () => {
    const clean = tagInput.trim()
    if (!clean) return
    if (!crmForm.tags.includes(clean)) {
      setCrmForm(prev => ({ ...prev, tags: [...prev.tags, clean].slice(0, 12) }))
    }
    setTagInput('')
  }

  const handleSaveProfile = async e => {
    e.preventDefault()
    setSavingProfile(true); setSaveMsg(''); setError('')
    try {
      await updateCrmCustomerMeta(maKh, {
        ...crmForm,
        next_followup_date: crmForm.next_followup_date || null,
      })
      setSaveMsg('Đã lưu hồ sơ CRM khách hàng')
      await fetchProfile()
      onCrmChanged?.()
    } catch (err) {
      setError(apiErrorMessage(err))
    } finally {
      setSavingProfile(false)
    }
  }

  if (!maKh) return null
  const c = data?.customer || {}
  const crm = data?.crm || {}
  const byMonth = data?.by_month || []
  const activities = data?.activities || []
  const maxM = Math.max(1, ...byMonth.map(m => Number(m.revenue || 0)))

  return (
    <div className="order-drawer-backdrop" onClick={onClose}>
      <aside className="order-drawer crm-drawer" role="dialog" aria-modal="true" aria-label="Hồ sơ khách hàng CRM 360" onClick={e => e.stopPropagation()}>
        <button type="button" className="drawer-close" onClick={onClose} aria-label="Đóng hồ sơ khách hàng"><X size={18} /></button>
        {loading && !data ? (
          <div className="orders-empty">Đang tải hồ sơ khách hàng 360°…</div>
        ) : error && !data ? (
          <div className="orders-error">{error}</div>
        ) : data && (
          <div className="drawer-content">
            <div className="crm-drawer-eyebrow-row">
              <span className="orders-eyebrow">HỒ SƠ KHÁCH HÀNG 360°</span>
              <RfmBadge segment={c.rfm_segment} label={c.rfm_label} />
              <RecencyBadge days={c.days_since_last} />
            </div>
            <h2>{c.ten_kh}</h2>
            <p className="oa-muted" style={{ marginTop: '-10px', marginBottom: '10px' }}>
              Mã KH: <strong>{c.ma_kh}</strong> · Đơn đầu: {date(c.first_order_date)} · Gần nhất: {date(c.last_order_date)}
            </p>

            {/* Quick contact & tags bar */}
            <div className="crm-quick-bar">
              {crm.phone && (
                <a className="crm-quick-link" href={`tel:${crm.phone}`}><Phone size={13} aria-hidden="true" /> {crm.phone}</a>
              )}
              {crm.email && (
                <a className="crm-quick-link" href={`mailto:${crm.email}`}><Mail size={13} aria-hidden="true" /> {crm.email}</a>
              )}
              {crm.owner_name && (
                <span className="crm-quick-chip"><Briefcase size={13} aria-hidden="true" /> Phụ trách: {crm.owner_name}</span>
              )}
              {crm.next_followup_date && (
                <span className="crm-quick-chip fu"><CalendarClock size={13} aria-hidden="true" /> Hẹn: {date(crm.next_followup_date)}</span>
              )}
            </div>

            {crm.tags?.length > 0 && (
              <div className="crm-inline-tags" style={{ marginBottom: '12px' }}>
                {crm.tags.map(t => <span key={t} className="crm-tag-mini">{t}</span>)}
              </div>
            )}

            {/* Drawer sub-tabs */}
            <div className="crm-drawer-tabs four" role="tablist">
              <button type="button" role="tab" aria-selected={subTab === 'overview'} className={subTab === 'overview' ? 'active' : ''} onClick={() => setSubTab('overview')}>
                <BarChart3 size={14} aria-hidden="true" /> Tổng quan
              </button>
              <button type="button" role="tab" aria-selected={subTab === 'activities'} className={subTab === 'activities' ? 'active' : ''} onClick={() => setSubTab('activities')}>
                <MessageSquare size={14} aria-hidden="true" /> Chăm sóc ({activities.length})
              </button>
              <button type="button" role="tab" aria-selected={subTab === 'tools'} className={subTab === 'tools' ? 'active' : ''} onClick={() => setSubTab('tools')}>
                <Sparkles size={14} aria-hidden="true" /> AI &amp; Zalo
              </button>
              <button type="button" role="tab" aria-selected={subTab === 'profile'} className={subTab === 'profile' ? 'active' : ''} onClick={() => setSubTab('profile')}>
                <UserCheck size={14} aria-hidden="true" /> Hồ sơ CRM
              </button>
            </div>

            {error && <div className="orders-error">{error}</div>}

            {subTab === 'overview' && (
              <>
                <div className="drawer-facts">
                  <div><small>Tổng doanh thu</small><strong style={{ color: '#0a5b35' }}>{moneyShort(c.revenue)} đ</strong></div>
                  <div><small>Tổng số đơn</small><strong>{money(c.orders)}</strong></div>
                  <div><small>Giá trị TB / đơn</small><strong>{moneyShort(c.aov)} đ</strong></div>
                  <div><small>Tỷ lệ xuất kho</small><strong>{c.fulfillment_pct}%</strong></div>
                  {c.avg_cycle_days && (
                    <div>
                      <small>Chu kỳ mua TB</small>
                      <strong>{c.avg_cycle_days} ngày{c.reorder_status === 'overdue' ? ` (Trễ ${c.overdue_cycle_days}d)` : ''}</strong>
                    </div>
                  )}
                  {c.expected_next_date && (
                    <div><small>Dự kiến đơn tiếp</small><strong>{date(c.expected_next_date)}</strong></div>
                  )}
                </div>

                {byMonth.length > 0 && (
                  <div className="oa-drawer-chart-box">
                    <h4><BarChart3 size={15} aria-hidden="true" /> Mua hàng theo tháng</h4>
                    <div className="oa-bar-chart compact">
                      {byMonth.map(m => {
                        const pct = Math.max(10, Math.round((Number(m.revenue || 0) / maxM) * 100))
                        return (
                          <div key={m.month} className="oa-bar-col active" title={`${fmtMonth(m.month)}: ${money(m.revenue)} đ (${m.orders} đơn)`}>
                            <span className="oa-bar-val">{moneyShort(m.revenue)}</span>
                            <div className="oa-bar-track"><div className="oa-bar-fill" style={{ height: `${pct}%` }} /></div>
                            <span className="oa-bar-lbl">{fmtMonthShort(m.month)}</span>
                          </div>
                        )
                      })}
                    </div>
                  </div>
                )}

                <div className="drawer-items-header">
                  <h3><ShoppingCart size={15} aria-hidden="true" /> Lịch sử đơn hàng <span>{(data.orders || []).length}</span></h3>
                </div>
                <div className="drawer-items">
                  {(data.orders || []).map(ord => (
                    <button
                      key={ord.so_ct}
                      type="button"
                      className="drawer-item oa-hist-order-btn"
                      onClick={() => onOpenOrder(ord.so_ct)}
                    >
                      <span className="order-number">{ord.so_ct}</span>
                      <span className="drawer-item-info">
                        <strong>{date(ord.ngay_ct)} {ord.gio_tao ? `· ${ord.gio_tao.slice(0, 5)}` : ''}</strong>
                        <small>{ord.da_xuat ? 'Đã xuất kho' : 'Chưa xuất kho'} · {ord.status_text || `TT ${ord.status}`}</small>
                      </span>
                      <span className="drawer-item-money">
                        <strong>{money(ord.tong_tien_sau_thue)} đ</strong>
                      </span>
                    </button>
                  ))}
                </div>
              </>
            )}

            {subTab === 'activities' && (
              <div className="crm-act-panel">
                <form className="crm-act-form" onSubmit={handleAddActivity}>
                  <div className="crm-act-types" role="radiogroup" aria-label="Loại tương tác">
                    {ACTIVITY_TYPES.map(t => {
                      const Icon = t.icon
                      return (
                        <button
                          key={t.key}
                          type="button"
                          className={actType === t.key ? 'active' : ''}
                          onClick={() => setActType(t.key)}
                        >
                          <Icon size={13} aria-hidden="true" /> {t.label}
                        </button>
                      )
                    })}
                  </div>
                  <textarea
                    rows={3}
                    value={actContent}
                    onChange={e => setActContent(e.target.value)}
                    placeholder={actType === 'task' ? 'Nội dung nhắc việc cần thực hiện...' : 'Ghi nhận nội dung trao đổi, nhu cầu khách hàng, báo giá...'}
                    required
                  />
                  <div className="crm-act-form-row">
                    <input
                      value={actOutcome}
                      onChange={e => setActOutcome(e.target.value)}
                      placeholder="Kết quả (vd: Đã chốt đơn, Hẹn gọi lại...)"
                    />
                    {actType === 'task' && (
                      <input
                        type="date"
                        value={actDueDate}
                        onChange={e => setActDueDate(e.target.value)}
                        aria-label="Hạn hoàn thành"
                      />
                    )}
                    <button type="submit" className="oa-btn primary" disabled={submittingAct || !actContent.trim()}>
                      <Plus size={14} aria-hidden="true" /> {submittingAct ? 'Đang lưu…' : 'Lưu nhật ký'}
                    </button>
                  </div>
                </form>

                <div className="crm-timeline">
                  {activities.length === 0 ? (
                    <div className="orders-empty" style={{ minHeight: '140px' }}>
                      <MessageSquare size={28} aria-hidden="true" />
                      <span>Chưa có nhật ký chăm sóc khách hàng này.</span>
                    </div>
                  ) : activities.map(act => {
                    const meta = ACTIVITY_TYPES.find(t => t.key === act.activity_type) || ACTIVITY_TYPES[4]
                    const Icon = meta.icon
                    return (
                      <article key={act.id} className={`crm-timeline-item${act.is_done ? ' done' : ''}`}>
                        <div className={`crm-tl-icon type-${act.activity_type}`}>
                          <Icon size={14} aria-hidden="true" />
                        </div>
                        <div className="crm-tl-body">
                          <div className="crm-tl-head">
                            <strong>{meta.label}</strong>
                            <span>{act.created_at_fmt} · {act.created_by_name}</span>
                          </div>
                          <p>{act.content}</p>
                          <div className="crm-tl-foot">
                            {act.outcome && <span className="crm-outcome-pill">{act.outcome}</span>}
                            {act.due_date && <span className="crm-fu-badge"><Clock size={11} aria-hidden="true" /> Hạn {date(act.due_date)}</span>}
                            <div className="crm-tl-actions">
                              {act.activity_type === 'task' && (
                                <button type="button" onClick={() => handleToggleActivity(act)}>
                                  <Check size={13} aria-hidden="true" /> {act.is_done ? 'Mở lại' : 'Hoàn thành'}
                                </button>
                              )}
                              <button type="button" className="danger" onClick={() => handleDeleteActivity(act.id)} aria-label="Xóa nhật ký">
                                <Trash2 size={13} aria-hidden="true" />
                              </button>
                            </div>
                          </div>
                        </div>
                      </article>
                    )
                  })}
                </div>
              </div>
            )}

            {subTab === 'tools' && (
              <CustomerEnterpriseTools
                customer={c}
                crm={crm}
                auditLogs={data.audit_logs || []}
                onActivityCreated={act => {
                  if (act) {
                    setData(prev => prev ? { ...prev, activities: [act, ...(prev.activities || [])] } : prev)
                    onCrmChanged?.()
                  }
                }}
              />
            )}

            {subTab === 'profile' && (
              <form className="crm-profile-form" onSubmit={handleSaveProfile}>
                <div className="crm-form-grid">
                  <label>
                    <span>Giai đoạn khách hàng (Lifecycle)</span>
                    <select value={crmForm.lifecycle_stage} onChange={e => setCrmForm(f => ({ ...f, lifecycle_stage: e.target.value }))}>
                      {LIFECYCLE_STAGES.map(st => <option key={st.key} value={st.key}>{st.label}</option>)}
                    </select>
                  </label>
                  <label>
                    <span>Nhân viên kinh doanh phụ trách</span>
                    <input value={crmForm.owner_name} onChange={e => setCrmForm(f => ({ ...f, owner_name: e.target.value }))} placeholder="VD: Nguyễn Văn A" />
                  </label>
                  <label>
                    <span>Số điện thoại liên hệ</span>
                    <input value={crmForm.phone} onChange={e => setCrmForm(f => ({ ...f, phone: e.target.value }))} placeholder="09xx xxx xxx" />
                  </label>
                  <label>
                    <span>Email</span>
                    <input type="email" value={crmForm.email} onChange={e => setCrmForm(f => ({ ...f, email: e.target.value }))} placeholder="email@congty.vn" />
                  </label>
                </div>

                <label className="crm-form-full">
                  <span>Địa chỉ giao hàng / văn phòng</span>
                  <input value={crmForm.address} onChange={e => setCrmForm(f => ({ ...f, address: e.target.value }))} placeholder="Địa chỉ khách hàng..." />
                </label>

                <div className="crm-form-full">
                  <span>Nhãn phân loại (Tags)</span>
                  <div className="crm-tag-presets">
                    {PRESET_TAGS.map(t => (
                      <button
                        key={t}
                        type="button"
                        className={`crm-tag-pick${crmForm.tags.includes(t) ? ' active' : ''}`}
                        onClick={() => toggleTag(t)}
                      >
                        <Tag size={11} aria-hidden="true" /> {t}
                      </button>
                    ))}
                  </div>
                  <div className="crm-tag-add-row">
                    <input
                      value={tagInput}
                      onChange={e => setTagInput(e.target.value)}
                      onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addCustomTag() } }}
                      placeholder="Thêm nhãn riêng..."
                    />
                    <button type="button" className="oa-btn" onClick={addCustomTag}><Plus size={14} aria-hidden="true" /> Thêm</button>
                  </div>
                  {crmForm.tags.length > 0 && (
                    <div className="crm-inline-tags" style={{ marginTop: '6px' }}>
                      {crmForm.tags.map(t => (
                        <button key={t} type="button" className="crm-tag-mini removable" onClick={() => toggleTag(t)}>
                          {t} <X size={11} aria-hidden="true" />
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className="crm-followup-box">
                  <h4><CalendarClock size={14} aria-hidden="true" /> Lịch hẹn chăm sóc tiếp theo</h4>
                  <div className="crm-form-grid">
                    <label>
                      <span>Ngày hẹn</span>
                      <input type="date" value={crmForm.next_followup_date} onChange={e => setCrmForm(f => ({ ...f, next_followup_date: e.target.value }))} />
                    </label>
                    <label>
                      <span>Ghi chú hẹn chăm sóc</span>
                      <input value={crmForm.next_followup_note} onChange={e => setCrmForm(f => ({ ...f, next_followup_note: e.target.value }))} placeholder="VD: Gọi chốt đơn đầu tháng, gửi bảng giá mới..." />
                    </label>
                  </div>
                </div>

                {saveMsg && <div className="crm-save-ok"><CheckCircle2 size={15} aria-hidden="true" /> {saveMsg}</div>}
                <div className="crm-form-actions">
                  <button type="submit" className="oa-btn primary" disabled={savingProfile}>
                    {savingProfile ? 'Đang lưu…' : 'Lưu hồ sơ CRM'}
                  </button>
                </div>
              </form>
            )}
          </div>
        )}
      </aside>
    </div>
  )
}

export default function Orders() {
  const [workspaceTab, setWorkspaceTab] = useState('orders') // orders | monthly | customers | tasks
  const [customerInitialSegment, setCustomerInitialSegment] = useState('all')
  const [crmRefreshKey, setCrmRefreshKey] = useState(0)

  const [orders, setOrders] = useState([])
  const [status, setStatus] = useState('today')
  const [exportFilter, setExportFilter] = useState('all') // all | exported | pending
  const [query, setQuery] = useState('')
  const [serverQuery, setServerQuery] = useState('')
  const [viewMode, setViewMode] = useState(() => localStorage.getItem('orders-view-mode-v2') || 'table')
  const [dateFilter, setDateFilter] = useState('')
  const [monthFilter, setMonthFilter] = useState('')
  const [periodSummary, setPeriodSummary] = useState(null)
  const [page, setPage] = useState(1)
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [selected, setSelected] = useState(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [selectedCustomer, setSelectedCustomer] = useState(null)
  const [copiedCode, setCopiedCode] = useState('')
  const known = useRef(new Set())
  const [newIds, setNewIds] = useState(new Set())

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true)
    try {
      const response = await getOrders({
        status, q: serverQuery, page, page_size: 20,
        ...(dateFilter ? { date: dateFilter } : {}),
        ...(monthFilter ? { month: monthFilter } : {}),
      })
      const rows = response.data.orders || []
      if (known.current.size) {
        const fresh = rows.filter(row => !known.current.has(row.so_ct)).map(row => row.so_ct)
        if (fresh.length) setNewIds(new Set(fresh))
      }
      rows.forEach(row => known.current.add(row.so_ct))
      setOrders(rows)
      setTotal(response.data.total || 0)
      setPeriodSummary(response.data.summary || null)
      setError('')
    } catch (err) {
      setError(apiErrorMessage(err))
    } finally {
      setLoading(false)
    }
  }, [status, serverQuery, page, dateFilter, monthFilter])

  useEffect(() => { if (workspaceTab === 'orders') void load() }, [load, workspaceTab])
  useEffect(() => {
    // Đơn cũ theo ngày/tháng là dữ liệu tĩnh, không tự làm mới 30 giây.
    if (workspaceTab !== 'orders' || dateFilter || monthFilter) return undefined
    const timer = setInterval(() => void load(true), 30000)
    return () => clearInterval(timer)
  }, [load, workspaceTab, dateFilter, monthFilter])

  useEffect(() => {
    if (!selected) return undefined
    const onKey = e => { if (e.key === 'Escape') setSelected(null) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [selected])

  const openDetail = async orderNumber => {
    setDetailLoading(true)
    setSelected({ phieu_to2: { so_ct: orderNumber }, chi_tiet: [] })
    try {
      const response = await getOrderDetail(orderNumber)
      setSelected(response.data.order)
      setNewIds(ids => { const next = new Set(ids); next.delete(orderNumber); return next })
    } catch (err) {
      setError(apiErrorMessage(err))
      setSelected(null)
    } finally { setDetailLoading(false) }
  }

  const maxPage = Math.max(1, Math.ceil(total / 20))
  const visibleOrders = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase('vi')
    return orders.filter(order => {
      if (exportFilter === 'exported' && !order.da_xuat) return false
      if (exportFilter === 'pending' && order.da_xuat) return false
      if (!needle) return true
      return (
        String(order.so_ct || '').toLocaleLowerCase('vi').includes(needle) ||
        String(order.ten_kh || '').toLocaleLowerCase('vi').includes(needle) ||
        String(order.ma_kh || '').toLocaleLowerCase('vi').includes(needle)
      )
    })
  }, [orders, query, exportFilter])

  const pageSummary = useMemo(() => {
    const sums = visibleOrders.reduce((acc, o) => {
      const t = resolveTotals(o)
      acc.truoc += t.truoc; acc.thue += t.thue; acc.sau += t.sau
      return acc
    }, { truoc: 0, thue: 0, sau: 0 })
    const exp = visibleOrders.filter(o => o.da_xuat).length
    const pend = visibleOrders.length - exp
    const pct = visibleOrders.length ? Math.round((exp / visibleOrders.length) * 100) : 0
    return { ...sums, rev: sums.sau, exp, pend, pct }
  }, [visibleOrders])

  const todayIso = new Date().toLocaleDateString('en-CA')
  const periodLabel = dateFilter
    ? `ngày ${dateFilter.split('-').reverse().join('/')}`
    : monthFilter ? fmtMonth(monthFilter).toLowerCase() : ''
  const usePeriodTotals = Boolean(periodSummary) && exportFilter === 'all'
  const stripTotals = usePeriodTotals
    ? {
        truoc: periodSummary.truoc, thue: periodSummary.thue, sau: periodSummary.sau,
        exp: periodSummary.exported, pend: Math.max(0, total - periodSummary.exported),
        pct: total ? Math.round((periodSummary.exported / total) * 100) : 0,
      }
    : pageSummary
  const pickDate = value => {
    setDateFilter(value)
    if (value) { setMonthFilter(''); if (status === 'today') setStatus('all') }
    setPage(1); known.current.clear()
  }
  const pickMonth = value => {
    setMonthFilter(value)
    if (value) { setDateFilter(''); if (status === 'today') setStatus('all') }
    setPage(1); known.current.clear()
  }
  const clearPeriod = () => { setDateFilter(''); setMonthFilter(''); setPage(1); known.current.clear() }
  const pickStatus = key => {
    setStatus(key)
    if (key !== 'open') { setDateFilter(''); setMonthFilter('') }
    setPage(1); known.current.clear()
  }

  const changeView = mode => {
    setViewMode(mode)
    localStorage.setItem('orders-view-mode-v2', mode)
  }

  const copyOrderCode = async (event, code) => {
    event.stopPropagation()
    try {
      await navigator.clipboard.writeText(code)
      setCopiedCode(code)
      setTimeout(() => setCopiedCode(c => (c === code ? '' : c)), 1600)
    } catch {
      setError(`Không thể sao chép mã ${code}`)
    }
  }

  const renderCards = extraClass => (
    <div className={`orders-grid ${extraClass || ''}`.trim()}>
      {visibleOrders.map(order => {
        const t = resolveTotals(order)
        const isCopied = copiedCode === order.so_ct
        return (
          <article className={`order-card ${newIds.has(order.so_ct) ? 'is-new' : ''}`} key={order.so_ct}>
            <div className="order-card-top">
              <span className="order-number">{order.so_ct}</span>
              {newIds.has(order.so_ct) && <span className="new-badge">MỚI</span>}
            </div>
            <h3
              className="oa-cust-link"
              title="Bấm để xem hồ sơ CRM 360°"
              onClick={() => order.ma_kh && setSelectedCustomer(order.ma_kh)}
            >
              {order.ten_kh}
            </h3>
            <div className="order-meta">
              <span className="order-created-at" title="Thời gian tạo đơn"><CalendarDays size={14} aria-hidden="true" />{orderCreatedAt(order)}</span>
              <span className="order-card-total"><Banknote size={14} aria-hidden="true" /><b>{t.coThue ? `${money(t.sau)} đ` : `${money(t.truoc)} đ`}</b></span>
            </div>
            <div className="order-tax-line">
              <span>Tiền hàng <b>{money(t.truoc)} đ</b></span>
              <span>VAT <b>{t.thue ? `${money(t.thue)} đ` : '—'}</b></span>
              <span>Tổng <b>{money(t.sau)} đ</b></span>
            </div>
            <div className="order-footer">
              <span className={`status status-${String(order.status)}`}>{orderStatusText(order)}</span>
              <span className={`warehouse-state ${order.da_xuat ? 'is-exported' : 'is-pending'}`}>
                {order.da_xuat ? <><CheckCircle2 size={13} aria-hidden="true" /> Đã xuất kho</> : <><Clock size={13} aria-hidden="true" /> Chờ xuất kho</>}
              </span>
            </div>
            <div className="order-actions">
              <button type="button" onClick={event => copyOrderCode(event, order.so_ct)} title="Sao chép số chứng từ">
                {isCopied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />} {isCopied ? 'Đã chép' : 'Sao chép'}
              </button>
              <button type="button" className="primary" onClick={() => openDetail(order.so_ct)}>
                <Eye size={14} aria-hidden="true" /> Chi tiết
              </button>
            </div>
          </article>
        )
      })}
    </div>
  )

  return (
    <main className="orders-page">
      <header className="orders-hero">
        <div className="orders-title">
          <span className="orders-title-icon"><ShoppingCart size={20} aria-hidden="true" /></span>
          <div><span className="orders-eyebrow">GOLDENFARM SALES CRM</span><h1>Trung tâm đơn hàng &amp; CRM</h1></div>
        </div>
        <div className="orders-metrics" aria-label="Thống kê đơn hàng">
          <span><small>Kết quả</small><strong>{total}</strong></span>
          <span><small>Đơn mới</small><strong>{newIds.size}</strong></span>
          <span><small>Trang này</small><strong>{moneyShort(pageSummary.rev)}</strong></span>
        </div>
        {workspaceTab === 'orders' && (
          <button type="button" className="orders-refresh" onClick={() => load()} disabled={loading} aria-label="Làm mới danh sách đơn hàng" title="Làm mới">
            <RefreshCw size={17} className={loading ? 'spin' : ''} aria-hidden="true" /> <span>Làm mới</span>
          </button>
        )}
      </header>

      {/* Workspace Navigation Tabs: Đơn hàng · Báo cáo & Dự báo · Khách hàng CRM · Cơ hội & Chỉ tiêu · Lịch chăm sóc */}
      <nav className="oa-workspace-tabs five-tabs" role="tablist" aria-label="Phân hệ Trung tâm đơn hàng CRM">
        <button type="button" role="tab" aria-selected={workspaceTab === 'orders'} className={workspaceTab === 'orders' ? 'active' : ''} onClick={() => setWorkspaceTab('orders')}>
          <ShoppingCart size={16} aria-hidden="true" /> <span>Đơn hàng</span>
        </button>
        <button type="button" role="tab" aria-selected={workspaceTab === 'monthly'} className={workspaceTab === 'monthly' ? 'active' : ''} onClick={() => setWorkspaceTab('monthly')}>
          <BarChart3 size={16} aria-hidden="true" /> <span>Báo cáo &amp; Dự báo</span>
        </button>
        <button type="button" role="tab" aria-selected={workspaceTab === 'customers'} className={workspaceTab === 'customers' ? 'active' : ''} onClick={() => { setCustomerInitialSegment('all'); setWorkspaceTab('customers') }}>
          <Users size={16} aria-hidden="true" /> <span>Khách hàng CRM</span>
        </button>
        <button type="button" role="tab" aria-selected={workspaceTab === 'pipeline'} className={workspaceTab === 'pipeline' ? 'active' : ''} onClick={() => setWorkspaceTab('pipeline')}>
          <Briefcase size={16} aria-hidden="true" /> <span>Cơ hội &amp; Chỉ tiêu</span>
        </button>
        <button type="button" role="tab" aria-selected={workspaceTab === 'tasks'} className={workspaceTab === 'tasks' ? 'active' : ''} onClick={() => setWorkspaceTab('tasks')}>
          <CalendarClock size={16} aria-hidden="true" /> <span>Lịch chăm sóc</span>
        </button>
      </nav>

      {workspaceTab === 'orders' && (
        <section className="orders-panel">
          <div className="orders-toolbar">
            <div className="orders-tabs">
              {[['today', 'Hôm nay'], ['open', 'Chưa duyệt'], ['all', 'Tất cả']].map(([key, label]) => (
                <button type="button" key={key} className={status === key ? 'active' : ''} aria-pressed={status === key} onClick={() => pickStatus(key)}>{label}</button>
              ))}
            </div>
            <div className="crm-export-pills" role="group" aria-label="Lọc trạng thái xuất kho">
              {[['all', 'Tất cả XK'], ['pending', 'Chờ xuất'], ['exported', 'Đã xuất']].map(([key, label]) => (
                <button type="button" key={key} className={exportFilter === key ? 'active' : ''} onClick={() => setExportFilter(key)}>
                  {label}
                </button>
              ))}
            </div>
            <div className="orders-period" role="group" aria-label="Lọc đơn cũ theo ngày hoặc tháng">
              <label><span>Ngày</span><input type="date" value={dateFilter} max={todayIso} onChange={e => pickDate(e.target.value)} aria-label="Chọn ngày xem đơn cũ" /></label>
              <label><span>Tháng</span><input type="month" value={monthFilter} max={todayIso.slice(0, 7)} onChange={e => pickMonth(e.target.value)} aria-label="Chọn tháng xem đơn cũ" /></label>
              {(dateFilter || monthFilter) && (
                <button type="button" className="orders-period-clear" onClick={clearPeriod}><X size={14} aria-hidden="true" /> Xoá lọc</button>
              )}
            </div>
            <div className="orders-tools">
              <form className="orders-search" onSubmit={event => { event.preventDefault(); setPage(1); setServerQuery(query.trim()) }}>
                <Search size={17} aria-hidden="true" />
                <input value={query} onChange={e => { setQuery(e.target.value); if (!e.target.value) { setServerQuery(''); setPage(1) } }} placeholder="Lọc nhanh mã đơn / khách hàng..." aria-label="Tìm mã đơn hoặc khách hàng" inputMode="search" autoComplete="off" />
                {query && <button type="button" className="orders-search-clear" aria-label="Xóa tìm kiếm" onClick={() => { setQuery(''); setServerQuery(''); setPage(1) }}><X size={16} /></button>}
              </form>
              <div className="orders-view-toggle" aria-label="Kiểu hiển thị">
                <button type="button" className={viewMode === 'cards' ? 'active' : ''} onClick={() => changeView('cards')} title="Dạng thẻ"><LayoutGrid size={16} /></button>
                <button type="button" className={viewMode === 'table' ? 'active' : ''} onClick={() => changeView('table')} title="Dạng bảng"><Table2 size={16} /></button>
              </div>
            </div>
          </div>

          {/* Inline Fulfillment Summary Strip */}
          {!loading && (visibleOrders.length > 0 || periodSummary) && (
            <div className="crm-orders-strip orders-accounting-strip">
              <span>{periodLabel
                ? <>Đơn <strong>{periodLabel}</strong>: <strong>{money(total)}</strong> đơn</>
                : <>Hiển thị <strong>{visibleOrders.length}</strong> đơn</>}</span>
              <span>Tiền hàng: <strong>{money(stripTotals.truoc)} đ</strong></span>
              <span>VAT: <strong>{money(stripTotals.thue)} đ</strong></span>
              <span>Tổng thanh toán: <strong className="ok">{money(stripTotals.sau)} đ</strong></span>
              <span>Đã xuất kho: <strong className="ok">{stripTotals.exp}</strong> ({stripTotals.pct}%)</span>
              <span>Chờ xuất: <strong className="warn">{stripTotals.pend}</strong></span>
            </div>
          )}

          {error && <div className="orders-error">{error}</div>}
          {loading ? <div className="orders-empty">Đang tải đơn hàng…</div> : !visibleOrders.length ? <div className="orders-empty"><Package size={40} aria-hidden="true" />Không có đơn phù hợp</div> : viewMode === 'cards' ? renderCards() : <>
            <div className="orders-table-view orders-main-table"><table><thead><tr><th>Số CT</th><th>Khách hàng</th><th>Giờ tạo</th><th>Trạng thái</th><th>Xuất kho</th><th className="money-col">Tiền hàng<small>trước thuế</small></th><th className="money-col">Thuế VAT</th><th className="money-col">Tổng thanh toán<small>sau thuế</small></th><th>Thao tác</th></tr></thead><tbody>
              {visibleOrders.map(order => { const t = resolveTotals(order); return <tr key={order.so_ct} className={newIds.has(order.so_ct) ? 'is-new' : ''}>
                <td><span className="order-number">{order.so_ct}</span>{newIds.has(order.so_ct) && <span className="new-badge">MỚI</span>}</td>
                <td><strong className="oa-cust-link" onClick={() => order.ma_kh && setSelectedCustomer(order.ma_kh)}>{order.ten_kh}</strong><small>{order.ma_kh}</small></td>
                <td><strong className="created-time">{orderCreatedAt(order)}</strong><small>Ngày CT: {date(order.ngay_ct)}</small></td>
                <td><span className={`status status-${String(order.status)}`}>{orderStatusText(order)}</span></td>
                <td><span className={`warehouse-state ${order.da_xuat ? 'is-exported' : 'is-pending'}`}>{order.da_xuat ? 'Đã xuất' : 'Chờ xuất'}</span></td>
                <td className={`money-col ${t.truoc ? '' : 'money-zero'}`}>{money(t.truoc)} đ</td>
                <td className={`money-col vat-col ${t.thue ? '' : 'money-zero'}`}>{t.thue ? `${money(t.thue)} đ` : '—'}</td>
                <td className={`money-col total-col ${t.sau ? '' : 'money-zero'}`}><strong>{money(t.sau)} đ</strong></td>
                <td><div className="table-actions"><button type="button" onClick={event => copyOrderCode(event, order.so_ct)} title="Sao chép">{copiedCode === order.so_ct ? <Check size={14} /> : <Copy size={14} />}</button><button type="button" className="primary" onClick={() => openDetail(order.so_ct)}><Eye size={14} /> Chi tiết</button></div></td>
              </tr> })}
            </tbody><tfoot><tr>
              <td colSpan={5}>Cộng trang này ({visibleOrders.length} đơn)</td>
              <td className="money-col">{money(pageSummary.truoc)} đ</td>
              <td className="money-col vat-col">{pageSummary.thue ? `${money(pageSummary.thue)} đ` : '—'}</td>
              <td className="money-col total-col"><strong>{money(pageSummary.sau)} đ</strong></td>
              <td />
            </tr></tfoot></table></div>
            {renderCards('orders-mobile-fallback')}
          </>}
          <div className="orders-pagination"><button type="button" disabled={page <= 1} onClick={() => setPage(p => p - 1)} aria-label="Trang trước">← Trang trước</button><span aria-live="polite">{page} / {maxPage}</span><button type="button" disabled={page >= maxPage} onClick={() => setPage(p => p + 1)} aria-label="Trang sau">Trang sau →</button></div>
        </section>
      )}

      {workspaceTab === 'monthly' && (
        <section className="orders-panel">
          <MonthlyReportPanel
            onOpenCustomer={maKh => setSelectedCustomer(maKh)}
            onJumpAtRisk={() => { setCustomerInitialSegment('at_risk'); setWorkspaceTab('customers') }}
            onJumpTasks={() => setWorkspaceTab('tasks')}
          />
        </section>
      )}

      {workspaceTab === 'customers' && (
        <section className="orders-panel">
          <CustomersPanel
            onOpenCustomer={maKh => setSelectedCustomer(maKh)}
            initialSegment={customerInitialSegment}
            refreshKey={crmRefreshKey}
          />
        </section>
      )}

      {workspaceTab === 'pipeline' && (
        <section className="orders-panel">
          <PipelineQuotaPanel
            onOpenCustomer={maKh => setSelectedCustomer(maKh)}
            refreshKey={crmRefreshKey}
          />
        </section>
      )}

      {workspaceTab === 'tasks' && (
        <section className="orders-panel">
          <CrmTasksPanel
            onOpenCustomer={maKh => setSelectedCustomer(maKh)}
            refreshKey={crmRefreshKey}
          />
        </section>
      )}

      {selectedCustomer && (
        <CustomerProfileDrawer
          maKh={selectedCustomer}
          onClose={() => setSelectedCustomer(null)}
          onOpenOrder={soCt => { setSelectedCustomer(null); void openDetail(soCt) }}
          onCrmChanged={() => setCrmRefreshKey(k => k + 1)}
        />
      )}

      {selected && <div className="order-drawer-backdrop" onClick={() => setSelected(null)}><aside className="order-drawer" role="dialog" aria-modal="true" aria-label="Chi tiết đơn hàng" onClick={e => e.stopPropagation()}>
        <button type="button" className="drawer-close" onClick={() => setSelected(null)} aria-label="Đóng chi tiết đơn hàng"><X size={18} /></button>
        {detailLoading ? <div className="orders-empty">Đang tải chi tiết…</div> : (
          <OrderDetail
            data={selected}
            onOpenCustomer={maKh => { setSelected(null); setSelectedCustomer(maKh) }}
          />
        )}
      </aside></div>}
    </main>
  )
}

function OrderDetail({ data, onOpenCustomer }) {
  const order = data.phieu_to2 || {}
  const items = data.chi_tiet || []
  const exportInfo = data.phieu_xuat || {}
  const t = resolveTotals(order)
  const tongDong = Number(data.tong_so_dong ?? items.length)

  const [itemQuery, setItemQuery] = useState('')
  const [itemPage, setItemPage] = useState(1)

  // Số phiếu xuất kho giấy (in sẵn): phiếu A5 12 dòng, đơn nhiều dòng tự
  // phân nhiều phiếu cùng khách/số đơn, mỗi phiếu một số giấy riêng.
  // Nhập -> lưu vào đơn -> in đúng số đó. Sai thì huỷ số của phiếu đó.
  const sheetCount = Math.max(1, Math.ceil(items.length / 12))
  const [paperNos, setPaperNos] = useState([])
  const [savedPaperNos, setSavedPaperNos] = useState([])
  const [paperBusy, setPaperBusy] = useState(false)
  const [paperMsg, setPaperMsg] = useState('')

  const applySlips = slips => {
    const saved = []
    for (const slip of slips || []) saved[(slip.slip_index || 1) - 1] = slip.slip_no || ''
    setSavedPaperNos(saved)
    setPaperNos(prev => {
      const next = [...prev]
      saved.forEach((no, idx) => { if (no) next[idx] = no })
      return next
    })
    return saved
  }

  useEffect(() => {
    let alive = true
    setPaperNos([]); setSavedPaperNos([]); setPaperMsg('')
    if (!order.so_ct) return undefined
    getOrderPxkPaper(order.so_ct)
      .then(res => {
        if (!alive) return
        const slips = res.data?.slips?.length
          ? res.data.slips
          : (res.data?.slip_no ? [{ slip_no: res.data.slip_no, slip_index: 1 }] : [])
        applySlips(slips)
      })
      .catch(() => {})
    return () => { alive = false }
  }, [order.so_ct])

  const savePaper = async sheetIdx => {
    const slip = (paperNos[sheetIdx] || '').trim()
    if (!slip) { setPaperMsg(`Nhập số phiếu giấy phiếu ${sheetIdx + 1} trước khi lưu`); return '' }
    setPaperBusy(true); setPaperMsg('')
    try {
      const res = await saveOrderPxkPaper(order.so_ct, slip, sheetIdx + 1)
      applySlips(res.data?.slips || [{ slip_no: slip, slip_index: sheetIdx + 1 }])
      setPaperMsg(`Đã lưu số phiếu giấy ${slip} (phiếu ${sheetIdx + 1}/${sheetCount}) vào đơn`)
      return slip
    } catch (err) {
      setPaperMsg(apiErrorMessage(err, 'Không lưu được số phiếu giấy'))
      return ''
    } finally {
      setPaperBusy(false)
    }
  }

  const cancelPaper = async sheetIdx => {
    const saved = savedPaperNos[sheetIdx]
    if (!saved) return
    if (!window.confirm(`Huỷ số phiếu giấy ${saved} của phiếu ${sheetIdx + 1}/${sheetCount}?`)) return
    setPaperBusy(true); setPaperMsg('')
    try {
      const res = await cancelOrderPxkPaper(order.so_ct, sheetIdx + 1)
      applySlips(res.data?.slips || [])
      setSavedPaperNos(prev => { const next = [...prev]; next[sheetIdx] = ''; return next })
      setPaperNos(prev => { const next = [...prev]; next[sheetIdx] = ''; return next })
      setPaperMsg(`Đã huỷ số phiếu giấy ${saved}, nhập số đúng rồi lưu lại`)
    } catch (err) {
      setPaperMsg(apiErrorMessage(err, 'Không huỷ được số phiếu giấy'))
    } finally {
      setPaperBusy(false)
    }
  }

  const printWarehouse = async () => {
    const slipNos = []
    for (let idx = 0; idx < sheetCount; idx++) {
      const entered = (paperNos[idx] || '').trim()
      if (entered && entered !== savedPaperNos[idx]) {
        const saved = await savePaper(idx)
        if (!saved) return
        slipNos[idx] = saved
      } else {
        slipNos[idx] = savedPaperNos[idx] || ''
      }
    }
    openWarehouseSlip({
      ...data,
      phieu_xuat: { ...(data.phieu_xuat || {}), so_ct_hda: slipNos[0] || '', slip_nos: slipNos },
    })
  }

  const filtered = useMemo(() => {
    const q = itemQuery.trim().toLowerCase()
    if (!q) return items
    return items.filter(it =>
      String(it.ten_vt || '').toLowerCase().includes(q) ||
      String(it.ma_vt || '').toLowerCase().includes(q)
    )
  }, [items, itemQuery])

  const totalItemPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE_DETAIL))
  const safeItemPage = Math.min(itemPage, totalItemPages)
  const visible = filtered.slice((safeItemPage - 1) * PAGE_SIZE_DETAIL, safeItemPage * PAGE_SIZE_DETAIL)

  useEffect(() => { setItemPage(1) }, [itemQuery])

  const sumVisibleTruoc = visible.reduce((s, it) => s + lineAmounts(it).truoc, 0)
  const sumVisibleSau = visible.reduce((s, it) => s + lineAmounts(it).sau, 0)

  return <div className="drawer-content">
    <span className="orders-eyebrow">CHI TIẾT ĐƠN HÀNG</span>
    <h2>{order.so_ct}</h2>

    <div className="drawer-customer">
      <UserRound aria-hidden="true" />
      <div style={{ flex: 1 }}>
        <small>Khách hàng</small>
        <strong>{order.ten_kh}</strong>
        <span>{order.ma_kh}{order.ma_so_thue ? ` · MST ${order.ma_so_thue}` : ''}</span>
        {(order.dia_chi || order.dia_chi_gh) && <span className="drawer-addr">{order.dia_chi || order.dia_chi_gh}</span>}
      </div>
      {order.ma_kh && onOpenCustomer && (
        <button type="button" className="crm-open-360-btn" onClick={() => onOpenCustomer(order.ma_kh)}>
          <Sparkles size={13} aria-hidden="true" /> Hồ sơ 360°
        </button>
      )}
    </div>

    <div className="drawer-facts">
      <div><small>Thời gian tạo đơn</small><strong>{orderCreatedAt(order)}</strong></div>
      <div><small>Ngày chứng từ</small><strong>{date(order.ngay_ct)}</strong></div>
      <div><small>Trạng thái</small><strong>{orderStatusText(order)}</strong></div>
      <div><small>Tổng số lượng</small><strong>{money(order.tong_so_luong)}</strong></div>
      <div><small>Tải trọng</small><strong>{weight(order.tong_tai_trong_kg ?? items.reduce((sum, it) => sum + Number(it.tai_trong_kg || 0), 0))}</strong></div>
      <div><small>Số dòng hàng</small><strong>{money(tongDong)}</strong></div>
    </div>

    <div className="drawer-totals">
      <div className="drawer-total-row">
        <span>Tiền trước thuế</span>
        <strong>{money(t.truoc)} đ</strong>
      </div>
      {t.coThue && (
        <div className="drawer-total-row">
          <span>Thuế VAT</span>
          <strong className="tax">{money(t.thue)} đ</strong>
        </div>
      )}
      <div className="drawer-total-row grand">
        <span>Tổng sau thuế</span>
        <strong>{money(t.sau)} đ</strong>
      </div>
    </div>

    <div className={`drawer-export ${exportInfo.co_phieu ? 'done' : ''}`}>
      <span>{exportInfo.co_phieu ? `Đã xuất kho · ${exportInfo.so_ct_hda || ''}` : 'Chưa xuất kho'}</span>
      <div className="drawer-pxk-actions">
        <button type="button" className="drawer-pxk-button" onClick={printWarehouse} disabled={paperBusy}>
          <Printer size={16} aria-hidden="true" /> Phiếu xuất kho
        </button>
        <button type="button" className="drawer-pxk-button secondary" onClick={() => openExportSlip(data)}>
          <Printer size={16} aria-hidden="true" /> Phiếu XK tạm
        </button>
      </div>
      <div className="drawer-pxk-paper">
        <label>Số phiếu giấy (in sẵn){sheetCount > 1 ? ` · ${items.length} dòng = ${sheetCount} phiếu A5, mỗi phiếu 12 dòng, mỗi phiếu một số riêng` : ' · phiếu A5 12 dòng'}</label>
        {Array.from({ length: sheetCount }, (_, idx) => (
          <div className="drawer-pxk-paper-row" key={idx}>
            <span className="drawer-pxk-sheet-tag">Phiếu {idx + 1}/{sheetCount}</span>
            <input
              aria-label={`Số phiếu giấy phiếu ${idx + 1}`}
              value={paperNos[idx] || ''}
              onChange={e => {
                const value = e.target.value.replace(/[^A-Za-z0-9\-/]/g, '').slice(0, 24)
                setPaperNos(prev => { const next = [...prev]; next[idx] = value; return next })
              }}
              placeholder="Vd: 014634"
              inputMode="numeric"
              autoComplete="off"
              disabled={paperBusy || Boolean(savedPaperNos[idx])}
            />
            {!savedPaperNos[idx] && (
              <button type="button" className="drawer-pxk-button" onClick={() => savePaper(idx)} disabled={paperBusy || !(paperNos[idx] || '').trim()}>
                <Check size={16} aria-hidden="true" /> Lưu vào đơn
              </button>
            )}
            {savedPaperNos[idx] && (
              <button type="button" className="drawer-pxk-button danger" onClick={() => cancelPaper(idx)} disabled={paperBusy}>
                <Trash2 size={16} aria-hidden="true" /> Huỷ số
              </button>
            )}
          </div>
        ))}
        <small>{paperMsg || (sheetCount > 1
          ? 'Quá 12 dòng tự sang phiếu khác, cùng khách hàng và số đơn; nhập đủ số giấy từng phiếu rồi in'
          : 'Nhập số in sẵn trên phiếu giấy, lưu vào đơn rồi in phiếu')}</small>
      </div>
    </div>

    <div className="drawer-items-header">
      <h3><FileText size={16} aria-hidden="true" /> Hàng hóa <span>{items.length}</span></h3>
      {items.length > PAGE_SIZE_DETAIL && (
        <div className="drawer-items-search">
          <Search size={14} aria-hidden="true" />
          <input value={itemQuery} onChange={e => setItemQuery(e.target.value)} placeholder="Lọc mã / tên hàng..." />
        </div>
      )}
    </div>

    {items.length > PAGE_SIZE_DETAIL && (
      <div className="drawer-items-meta">
        Hiển thị {((safeItemPage - 1) * PAGE_SIZE_DETAIL) + 1}–{Math.min(safeItemPage * PAGE_SIZE_DETAIL, filtered.length)} / {filtered.length} dòng
        {filtered.length > 0 && (
          <span className="drawer-items-sum">· Trang này: {money(sumVisibleTruoc)} → {money(sumVisibleSau)} đ</span>
        )}
      </div>
    )}

    <div className="drawer-items">
      {visible.length === 0 && <div className="drawer-items-empty">Không có dòng hàng phù hợp</div>}
      {visible.map((item, i) => {
        const a = lineAmounts(item)
        const idx = (safeItemPage - 1) * PAGE_SIZE_DETAIL + i + 1
        return (
          <div key={`${item.ma_vt}-${item.ln ?? i}`} className="drawer-item">
            <b>{String(idx).padStart(3, '0')}</b>
            <span className="drawer-item-info">
              <strong>{item.ten_vt || item.ma_vt}</strong>
              <small>
                {item.ma_vt} · {money(item.so_luong)} {item.dvt}
                {Number(item.tai_trong_kg) > 0 && <> · tải {weight(item.tai_trong_kg)}</>}
                {a.thueSuat > 0 && <> · <em className="rate">{a.thueSuat}%</em></>}
              </small>
            </span>
            <span className="drawer-item-money">
              <em>{money(a.truoc)} đ</em>
              {t.coThue && a.thue > 0 && <small>+{money(a.thue)} VAT</small>}
              {t.coThue && a.sau !== a.truoc && <strong>{money(a.sau)} đ</strong>}
            </span>
          </div>
        )
      })}
    </div>

    {totalItemPages > 1 && (
      <div className="drawer-pagination">
        <button type="button" disabled={safeItemPage <= 1} onClick={() => setItemPage(p => Math.max(1, p - 1))}>
          <ChevronLeft size={15} aria-hidden="true" /> Trước
        </button>
        <span>Trang {safeItemPage} / {totalItemPages}</span>
        <button type="button" disabled={safeItemPage >= totalItemPages} onClick={() => setItemPage(p => Math.min(totalItemPages, p + 1))}>
          Sau <ChevronRight size={15} aria-hidden="true" />
        </button>
      </div>
    )}

    {order.dien_giai && (
      <div className="drawer-note">
        <FileText size={15} aria-hidden="true" style={{ flexShrink: 0, marginTop: '2px' }} />
        <span>{order.dien_giai}</span>
      </div>
    )}
  </div>
}
