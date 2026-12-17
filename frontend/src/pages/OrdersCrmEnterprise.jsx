import React, { useCallback, useEffect, useState } from 'react'
import {
  Plus, Trash2, ArrowRight, ArrowLeft, Target, Trophy, Briefcase,
  Sparkles, MapPin, Send, Copy, Check, History, RefreshCw, X,
  CalendarDays, CheckCircle2, MessageSquare, Filter,
} from 'lucide-react'
import {
  addCrmCustomerActivity, apiErrorMessage, createCrmDeal, deleteCrmDeal,
  getAiCrmCustomerBrief, getCrmDeals, getCrmLeaderboard, getCrmTemplates,
  postCrmFieldCheckin, updateCrmDeal, upsertCrmSalesTarget,
} from '../services/api'

const money = value => new Intl.NumberFormat('vi-VN').format(Math.round(Number(value || 0)))
const moneyShort = value => {
  const n = Number(value || 0)
  if (n >= 1e9) return `${(n / 1e9).toFixed(2).replace('.', ',')} tỷ`
  if (n >= 1e6) return `${(n / 1e6).toFixed(1).replace('.', ',')} tr`
  if (n >= 1e3) return `${Math.round(n / 1e3)}k`
  return String(Math.round(n))
}
const fmtDate = value => value ? new Intl.DateTimeFormat('vi-VN').format(new Date(value)) : '—'

const KANBAN_STAGES = [
  { key: 'lead', label: 'Tiềm năng', prob: 15 },
  { key: 'qualified', label: 'Đã khảo sát', prob: 35 },
  { key: 'proposal', label: 'Đã báo giá', prob: 55 },
  { key: 'negotiation', label: 'Thương lượng', prob: 75 },
  { key: 'won', label: 'Chốt đơn', prob: 100 },
  { key: 'lost', label: 'Thất bại', prob: 0 },
]

// ─── BƯỚC 1: Tab Cơ hội bán hàng (Kanban Pipeline) & Chỉ tiêu Sales ──
export function PipelineQuotaPanel({ onOpenCustomer, refreshKey = 0 }) {
  const [subView, setSubView] = useState('pipeline') // pipeline | leaderboard
  const [dealsData, setDealsData] = useState(null)
  const [boardData, setBoardData] = useState(null)
  const [mineOnly, setMineOnly] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  // New deal modal/form
  const [showNewDeal, setShowNewDeal] = useState(false)
  const [dealForm, setDealForm] = useState({
    title: '', ma_kh: '', ten_kh: '', stage: 'lead', expected_value: '', expected_close_date: '', owner_name: '', notes: '',
  })
  const [savingDeal, setSavingDeal] = useState(false)

  // Target form
  const curMonth = new Date().toISOString().slice(0, 7)
  const [targetMonth, setTargetMonth] = useState(curMonth)
  const [targetForm, setTargetForm] = useState({ owner_name: '', target_revenue: '', target_orders: '' })
  const [savingTarget, setSavingTarget] = useState(false)
  const [targetSavedMsg, setTargetSavedMsg] = useState('')

  const loadDeals = useCallback(async () => {
    setLoading(true); setError('')
    try {
      const res = await getCrmDeals({ mine_only: mineOnly })
      setDealsData(res.data)
    } catch (err) {
      setError(apiErrorMessage(err))
    } finally {
      setLoading(false)
    }
  }, [mineOnly])

  const loadBoard = useCallback(async (m = targetMonth) => {
    setLoading(true); setError('')
    try {
      const res = await getCrmLeaderboard(m)
      setBoardData(res.data)
    } catch (err) {
      setError(apiErrorMessage(err))
    } finally {
      setLoading(false)
    }
  }, [targetMonth])

  useEffect(() => {
    if (subView === 'pipeline') void loadDeals()
    else void loadBoard(targetMonth)
  }, [subView, loadDeals, loadBoard, targetMonth, refreshKey])

  const handleCreateDeal = async e => {
    e.preventDefault()
    if (!dealForm.title.trim()) return
    setSavingDeal(true); setError('')
    try {
      await createCrmDeal({
        ...dealForm,
        expected_value: Number(dealForm.expected_value || 0),
        expected_close_date: dealForm.expected_close_date || null,
      })
      setDealForm({ title: '', ma_kh: '', ten_kh: '', stage: 'lead', expected_value: '', expected_close_date: '', owner_name: '', notes: '' })
      setShowNewDeal(false)
      await loadDeals()
    } catch (err) {
      setError(apiErrorMessage(err))
    } finally {
      setSavingDeal(false)
    }
  }

  const moveStage = async (deal, direction) => {
    const idx = KANBAN_STAGES.findIndex(s => s.key === deal.stage)
    const nextIdx = idx + direction
    if (nextIdx < 0 || nextIdx >= KANBAN_STAGES.length) return
    const nextStage = KANBAN_STAGES[nextIdx].key
    try {
      await updateCrmDeal(deal.id, { stage: nextStage })
      await loadDeals()
    } catch (err) {
      setError(apiErrorMessage(err))
    }
  }

  const handleDeleteDeal = async id => {
    try {
      await deleteCrmDeal(id)
      await loadDeals()
    } catch (err) {
      setError(apiErrorMessage(err))
    }
  }

  const handleSaveTarget = async e => {
    e.preventDefault()
    if (!targetForm.owner_name.trim()) return
    setSavingTarget(true); setTargetSavedMsg(''); setError('')
    try {
      await upsertCrmSalesTarget({
        target_month: targetMonth,
        owner_name: targetForm.owner_name.trim(),
        target_revenue: Number(targetForm.target_revenue || 0),
        target_orders: Number(targetForm.target_orders || 0),
      })
      setTargetForm({ owner_name: '', target_revenue: '', target_orders: '' })
      setTargetSavedMsg('Đã cập nhật chỉ tiêu kinh doanh')
      await loadBoard(targetMonth)
    } catch (err) {
      setError(apiErrorMessage(err))
    } finally {
      setSavingTarget(false)
    }
  }

  const sum = dealsData?.summary || {}
  const deals = dealsData?.deals || []
  const leaderboard = boardData?.leaderboard || []

  return (
    <div className="oa-wrap">
      <div className="oa-bar">
        <div className="oa-month-pills" role="tablist" aria-label="Chế độ xem Pipeline và Chỉ tiêu">
          <button type="button" role="tab" aria-selected={subView === 'pipeline'} className={subView === 'pipeline' ? 'active' : ''} onClick={() => setSubView('pipeline')}>
            <Briefcase size={14} aria-hidden="true" /> Kanban Cơ hội (Pipeline)
          </button>
          <button type="button" role="tab" aria-selected={subView === 'leaderboard'} className={subView === 'leaderboard' ? 'active' : ''} onClick={() => setSubView('leaderboard')}>
            <Trophy size={14} aria-hidden="true" /> Chỉ tiêu &amp; Bảng xếp hạng Sales
          </button>
        </div>

        <div className="oa-bar-actions">
          {subView === 'pipeline' && (
            <>
              <button type="button" className={`oa-btn${mineOnly ? ' primary' : ''}`} onClick={() => setMineOnly(v => !v)}>
                <Filter size={14} aria-hidden="true" /> <span>Chỉ cơ hội của tôi</span>
              </button>
              <button type="button" className="oa-btn primary" onClick={() => setShowNewDeal(v => !v)}>
                <Plus size={15} aria-hidden="true" /> <span>Tạo cơ hội mới</span>
              </button>
            </>
          )}
          {subView === 'leaderboard' && (
            <input
              type="month"
              className="crm-month-input"
              value={targetMonth}
              onChange={e => setTargetMonth(e.target.value)}
              aria-label="Chọn tháng bảng xếp hạng"
            />
          )}
        </div>
      </div>

      {error && <div className="orders-error">{error}</div>}

      {subView === 'pipeline' && (
        <>
          <div className="oa-kpi-grid four">
            <article className="oa-kpi accent">
              <div className="oa-kpi-top"><span>Tổng giá trị Pipeline</span></div>
              <strong>{moneyShort(sum.pipeline_value)} đ</strong>
              <small>{sum.open_deals || 0} cơ hội đang theo dõi</small>
            </article>
            <article className="oa-kpi">
              <div className="oa-kpi-top"><span>Dự báo có trọng số (Forecast)</span></div>
              <strong>{moneyShort(sum.weighted_forecast)} đ</strong>
              <small>Tính theo xác suất chốt từng giai đoạn</small>
            </article>
            <article className="oa-kpi">
              <div className="oa-kpi-top"><span>Đã chốt thành công</span></div>
              <strong style={{ color: '#059669' }}>{moneyShort(sum.won_value)} đ</strong>
              <small>Tỷ lệ chốt (Win rate): {sum.win_rate_pct || 0}%</small>
            </article>
            <article className="oa-kpi">
              <div className="oa-kpi-top"><span>Tổng số cơ hội</span></div>
              <strong>{sum.total_deals || 0}</strong>
              <small>Bấm mũi tên để chuyển bước Kanban</small>
            </article>
          </div>

          {showNewDeal && (
            <form className="oa-card crm-deal-form" onSubmit={handleCreateDeal}>
              <div className="oa-card-head">
                <h3><Plus size={15} aria-hidden="true" /> Tạo cơ hội bán hàng mới</h3>
                <button type="button" className="oa-btn" onClick={() => setShowNewDeal(false)}><X size={14} /></button>
              </div>
              <div className="crm-form-grid">
                <label>
                  <span>Tên cơ hội / Gói hàng *</span>
                  <input required value={dealForm.title} onChange={e => setDealForm(f => ({ ...f, title: e.target.value }))} placeholder="VD: Cung cấp Siro & Mứt Q1 cho Chuỗi Cafe X" />
                </label>
                <label>
                  <span>Tên khách hàng</span>
                  <input value={dealForm.ten_kh} onChange={e => setDealForm(f => ({ ...f, ten_kh: e.target.value }))} placeholder="Tên công ty / đại lý..." />
                </label>
                <label>
                  <span>Mã khách hàng (nếu đã có)</span>
                  <input value={dealForm.ma_kh} onChange={e => setDealForm(f => ({ ...f, ma_kh: e.target.value }))} placeholder="VD: KH00123" />
                </label>
                <label>
                  <span>Giá trị dự kiến (VNĐ)</span>
                  <input type="number" min="0" step="100000" value={dealForm.expected_value} onChange={e => setDealForm(f => ({ ...f, expected_value: e.target.value }))} placeholder="50000000" />
                </label>
                <label>
                  <span>Giai đoạn khởi tạo</span>
                  <select value={dealForm.stage} onChange={e => setDealForm(f => ({ ...f, stage: e.target.value }))}>
                    {KANBAN_STAGES.map(st => <option key={st.key} value={st.key}>{st.label} ({st.prob}%)</option>)}
                  </select>
                </label>
                <label>
                  <span>Ngày dự kiến chốt</span>
                  <input type="date" value={dealForm.expected_close_date} onChange={e => setDealForm(f => ({ ...f, expected_close_date: e.target.value }))} />
                </label>
                <label>
                  <span>Sales phụ trách</span>
                  <input value={dealForm.owner_name} onChange={e => setDealForm(f => ({ ...f, owner_name: e.target.value }))} placeholder="Mặc định người tạo" />
                </label>
                <label>
                  <span>Ghi chú</span>
                  <input value={dealForm.notes} onChange={e => setDealForm(f => ({ ...f, notes: e.target.value }))} placeholder="Yêu cầu mẫu thử, chiết khấu..." />
                </label>
              </div>
              <div className="crm-form-actions">
                <button type="submit" className="oa-btn primary" disabled={savingDeal}>{savingDeal ? 'Đang tạo…' : 'Lưu cơ hội'}</button>
              </div>
            </form>
          )}

          {loading && !dealsData ? (
            <div className="orders-empty">Đang tải bảng Kanban cơ hội…</div>
          ) : (
            <div className="crm-kanban-scroll">
              <div className="crm-kanban-board">
                {KANBAN_STAGES.map((st, stIdx) => {
                  const colDeals = deals.filter(d => d.stage === st.key)
                  const colSum = colDeals.reduce((s, d) => s + Number(d.expected_value || 0), 0)
                  return (
                    <section key={st.key} className={`crm-kanban-col stage-${st.key}`}>
                      <header className="crm-kanban-head">
                        <div>
                          <strong>{st.label}</strong>
                          <small>{moneyShort(colSum)} đ</small>
                        </div>
                        <span className="crm-kanban-cnt">{colDeals.length}</span>
                      </header>
                      <div className="crm-kanban-cards">
                        {colDeals.length === 0 && <div className="crm-kanban-empty">Trống</div>}
                        {colDeals.map(d => (
                          <article key={d.id} className="crm-deal-card">
                            <div className="crm-deal-top">
                              <strong className="crm-deal-title">{d.title}</strong>
                              <button type="button" className="crm-icon-del" onClick={() => handleDeleteDeal(d.id)} aria-label="Xóa cơ hội">
                                <Trash2 size={12} />
                              </button>
                            </div>
                            {d.ten_kh && (
                              <button
                                type="button"
                                className="crm-deal-cust"
                                onClick={() => d.ma_kh && onOpenCustomer(d.ma_kh)}
                                disabled={!d.ma_kh}
                              >
                                {d.ten_kh} {d.ma_kh ? `(${d.ma_kh})` : ''}
                              </button>
                            )}
                            <div className="crm-deal-val">
                              <b>{moneyShort(d.expected_value)} đ</b>
                              <span>{d.probability}%</span>
                            </div>
                            <div className="crm-deal-meta">
                              <span>{d.owner_name || '—'}</span>
                              {d.expected_close_date && <span><CalendarDays size={11} aria-hidden="true" /> {fmtDate(d.expected_close_date)}</span>}
                            </div>
                            <div className="crm-deal-move">
                              <button type="button" disabled={stIdx <= 0} onClick={() => moveStage(d, -1)} title="Lùi giai đoạn">
                                <ArrowLeft size={12} /> Lùi
                              </button>
                              <button type="button" disabled={stIdx >= KANBAN_STAGES.length - 1} onClick={() => moveStage(d, 1)} title="Chuyển bước tiếp">
                                Tiến <ArrowRight size={12} />
                              </button>
                            </div>
                          </article>
                        ))}
                      </div>
                    </section>
                  )
                })}
              </div>
            </div>
          )}
        </>
      )}

      {subView === 'leaderboard' && (
        <div className="oa-charts-grid">
          <section className="oa-card">
            <header className="oa-card-head">
              <h3><Trophy size={16} aria-hidden="true" /> Bảng xếp hạng &amp; Thực đạt chỉ tiêu · {targetMonth}</h3>
              <small>{leaderboard.length} nhân sự</small>
            </header>
            {leaderboard.length === 0 ? (
              <div className="orders-empty" style={{ minHeight: '140px' }}>Chưa có dữ liệu doanh số theo nhân viên trong tháng này.</div>
            ) : (
              <div className="crm-lb-list">
                {leaderboard.map((row, idx) => {
                  const pct = row.attainment_pct != null ? Math.min(100, Math.round(row.attainment_pct)) : 0
                  return (
                    <div key={row.owner_name} className="crm-lb-row">
                      <span className={`oa-rank-num${idx < 3 ? ' top' : ''}`}>{idx + 1}</span>
                      <div className="crm-lb-main">
                        <div className="crm-lb-head">
                          <strong>{row.owner_name}</strong>
                          <span className="crm-lb-money">{moneyShort(row.actual_revenue)} đ</span>
                        </div>
                        <small>
                          {row.actual_orders} đơn · {row.customers} KH · Pipeline: {moneyShort(row.pipeline_value)} đ ({row.open_deals} cơ hội)
                        </small>
                        {row.target_revenue > 0 && (
                          <div className="crm-lb-prog">
                            <div className="oa-prog-track"><div className="oa-prog-fill" style={{ width: `${pct}%` }} /></div>
                            <span>{row.attainment_pct}% / {moneyShort(row.target_revenue)} đ</span>
                          </div>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </section>

          <section className="oa-card">
            <header className="oa-card-head">
              <h3><Target size={16} aria-hidden="true" /> Thiết lập chỉ tiêu Sales ({targetMonth})</h3>
              <small>Gán theo tên nhân viên phụ trách</small>
            </header>
            <form className="crm-profile-form" onSubmit={handleSaveTarget}>
              <label>
                <span>Tên nhân viên kinh doanh *</span>
                <input required value={targetForm.owner_name} onChange={e => setTargetForm(f => ({ ...f, owner_name: e.target.value }))} placeholder="Trùng với tên phụ trách trên Hồ sơ KH" />
              </label>
              <div className="crm-form-grid">
                <label>
                  <span>Chỉ tiêu doanh thu (VNĐ)</span>
                  <input type="number" min="0" step="1000000" value={targetForm.target_revenue} onChange={e => setTargetForm(f => ({ ...f, target_revenue: e.target.value }))} placeholder="300000000" />
                </label>
                <label>
                  <span>Chỉ tiêu số đơn</span>
                  <input type="number" min="0" value={targetForm.target_orders} onChange={e => setTargetForm(f => ({ ...f, target_orders: e.target.value }))} placeholder="30" />
                </label>
              </div>
              {targetSavedMsg && <div className="crm-save-ok"><CheckCircle2 size={14} aria-hidden="true" /> {targetSavedMsg}</div>}
              <div className="crm-form-actions">
                <button type="submit" className="oa-btn primary" disabled={savingTarget}>{savingTarget ? 'Đang lưu…' : 'Lưu chỉ tiêu'}</button>
              </div>
            </form>
          </section>
        </div>
      )}
    </div>
  )
}

// ─── BƯỚC 3 & 4: Công cụ Nâng cao trong Hồ sơ 360° (Zalo · GPS Check-in · AI Brief · Audit)
export function CustomerEnterpriseTools({ customer, crm, auditLogs = [], onActivityCreated }) {
  const [templates, setTemplates] = useState([])
  const [selectedTpl, setSelectedTpl] = useState('')
  const [composedMsg, setComposedMsg] = useState('')
  const [copiedMsg, setCopiedMsg] = useState(false)

  // Field GPS Check-in
  const [checkinNote, setCheckinNote] = useState('')
  const [checkingIn, setCheckingIn] = useState(false)
  const [checkinOk, setCheckinOk] = useState('')

  // AI CRM Brief
  const [aiBrief, setAiBrief] = useState(null)
  const [aiLoading, setAiLoading] = useState(false)
  const [toolErr, setToolErr] = useState('')

  useEffect(() => {
    getCrmTemplates()
      .then(res => setTemplates(res.data?.templates || []))
      .catch(() => {})
  }, [])

  const applyTemplate = tpl => {
    setSelectedTpl(tpl.code)
    const filled = String(tpl.body || '')
      .replace(/\{ten_kh\}/g, customer.ten_kh || '')
      .replace(/\{ma_kh\}/g, customer.ma_kh || '')
      .replace(/\{days_since_last\}/g, String(customer.days_since_last ?? 0))
    setComposedMsg(filled)
  }

  const handleCopyAndLogZalo = async (openZalo = false) => {
    if (!composedMsg.trim()) return
    try {
      await navigator.clipboard.writeText(composedMsg)
      setCopiedMsg(true)
      setTimeout(() => setCopiedMsg(false), 1800)
      const res = await addCrmCustomerActivity(customer.ma_kh, {
        activity_type: 'zalo',
        content: `[Mẫu Zalo] ${composedMsg}`,
        outcome: openZalo ? 'Đã mở Zalo gửi tin' : 'Đã sao chép mẫu Zalo',
      })
      onActivityCreated?.(res.data?.activity)
      if (openZalo && crm?.phone) {
        const cleanPhone = String(crm.phone).replace(/[^0-9]/g, '')
        if (cleanPhone) window.open(`https://zalo.me/${cleanPhone}`, '_blank', 'noopener,noreferrer')
      }
    } catch (err) {
      setToolErr(apiErrorMessage(err))
    }
  }

  const handleFieldCheckin = async e => {
    e.preventDefault()
    if (!checkinNote.trim()) return
    setCheckingIn(true); setToolErr(''); setCheckinOk('')
    let lat = null; let lng = null
    try {
      if (navigator.geolocation) {
        const pos = await new Promise((resolve, reject) => {
          navigator.geolocation.getCurrentPosition(resolve, reject, { timeout: 4500, maximumAge: 60000 })
        }).catch(() => null)
        if (pos?.coords) {
          lat = pos.coords.latitude
          lng = pos.coords.longitude
        }
      }
      const res = await postCrmFieldCheckin(customer.ma_kh, {
        note: checkinNote.trim(),
        outcome: lat != null ? 'Check-in GPS thành công' : 'Check-in thực địa',
        lat,
        lng,
      })
      setCheckinNote('')
      setCheckinOk(lat != null ? `Đã check-in kèm GPS (${lat.toFixed(4)}, ${lng.toFixed(4)})` : 'Đã lưu check-in thăm viếng')
      onActivityCreated?.(res.data?.activity)
    } catch (err) {
      setToolErr(apiErrorMessage(err))
    } finally {
      setCheckingIn(false)
    }
  }

  const handleRunAiBrief = async () => {
    setAiLoading(true); setToolErr('')
    try {
      const res = await getAiCrmCustomerBrief(customer.ma_kh)
      setAiBrief(res.data)
      if (res.data?.zalo_script) setComposedMsg(res.data.zalo_script)
    } catch (err) {
      setToolErr(apiErrorMessage(err))
    } finally {
      setAiLoading(false)
    }
  }

  return (
    <div className="crm-ent-tools">
      {toolErr && <div className="orders-error">{toolErr}</div>}

      {/* Bước 4: Trợ lý AI CRM */}
      <section className="crm-ent-box ai">
        <div className="crm-ent-head">
          <h4><Sparkles size={14} aria-hidden="true" /> Trợ lý AI CRM 360°</h4>
          <button type="button" className="oa-btn primary" onClick={handleRunAiBrief} disabled={aiLoading}>
            <RefreshCw size={13} className={aiLoading ? 'spin' : ''} aria-hidden="true" />
            <span>{aiLoading ? 'Đang phân tích…' : 'Phân tích & Gợi ý kịch bản'}</span>
          </button>
        </div>
        {aiBrief && (
          <div className="crm-ai-result">
            <span className="crm-ai-src">{aiBrief.source === 'llm' ? 'AI LLM GoldenFarm' : 'Phân tích dữ liệu ERP'}</span>
            <ul>
              {(aiBrief.summary_points || []).map((pt, i) => <li key={i}>{pt}</li>)}
            </ul>
            <p className="crm-ai-action"><strong>Đề xuất ưu tiên:</strong> {aiBrief.recommended_action}</p>
            {aiBrief.ai_narrative && <div className="crm-ai-narrative">{aiBrief.ai_narrative}</div>}
          </div>
        )}
      </section>

      {/* Bước 3: Mẫu tin nhắn Zalo 1 chạm */}
      <section className="crm-ent-box">
        <div className="crm-ent-head">
          <h4><MessageSquare size={14} aria-hidden="true" /> Mẫu tin nhắn Zalo / SMS 1 chạm</h4>
        </div>
        <div className="crm-tag-presets">
          {templates.map(tpl => (
            <button
              key={tpl.code}
              type="button"
              className={`crm-tag-pick${selectedTpl === tpl.code ? ' active' : ''}`}
              onClick={() => applyTemplate(tpl)}
            >
              {tpl.title}
            </button>
          ))}
        </div>
        {composedMsg && (
          <div className="crm-zalo-box">
            <textarea rows={3} value={composedMsg} onChange={e => setComposedMsg(e.target.value)} />
            <div className="crm-zalo-actions">
              <button type="button" className="oa-btn" onClick={() => handleCopyAndLogZalo(false)}>
                {copiedMsg ? <Check size={13} /> : <Copy size={13} />} {copiedMsg ? 'Đã chép & lưu Timeline' : 'Chép & Lưu Timeline'}
              </button>
              {crm?.phone && (
                <button type="button" className="oa-btn primary" onClick={() => handleCopyAndLogZalo(true)}>
                  <Send size={13} /> Mở Zalo ({crm.phone})
                </button>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Bước 3: Field Sales GPS Check-in */}
      <section className="crm-ent-box">
        <div className="crm-ent-head">
          <h4><MapPin size={14} aria-hidden="true" /> Check-in thăm viếng điểm bán (GPS)</h4>
        </div>
        <form className="crm-checkin-form" onSubmit={handleFieldCheckin}>
          <input
            value={checkinNote}
            onChange={e => setCheckinNote(e.target.value)}
            placeholder="Ghi nhận tình hình kho, trưng bày, nhu cầu nhập hàng tại điểm bán..."
            required
          />
          <button type="submit" className="oa-btn primary" disabled={checkingIn || !checkinNote.trim()}>
            <MapPin size={13} aria-hidden="true" /> {checkingIn ? 'Đang check-in…' : 'Check-in'}
          </button>
        </form>
        {checkinOk && <div className="crm-save-ok" style={{ marginTop: '6px' }}><CheckCircle2 size={14} /> {checkinOk}</div>}
      </section>

      {/* Bước 4: Audit Log */}
      {auditLogs.length > 0 && (
        <section className="crm-ent-box">
          <div className="crm-ent-head">
            <h4><History size={14} aria-hidden="true" /> Lịch sử thay đổi (Audit Log)</h4>
          </div>
          <div className="crm-audit-list">
            {auditLogs.slice(0, 8).map(lg => (
              <div key={lg.id} className="crm-audit-row">
                <span>{lg.summary}</span>
                <small>{lg.actor_name} · {lg.created_at_fmt}</small>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  )
}
