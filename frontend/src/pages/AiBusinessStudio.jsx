import React, { useEffect, useRef, useState } from 'react'
import api, { apiErrorMessage } from '../services/api'
import './AiBusinessStudio.css'
import { Gauge, Pause, Play, RotateCcw, ShieldCheck, SlidersHorizontal, Sprout, Workflow } from 'lucide-react'
import { LiveActivity, RoleMark, StudioIcon } from './StudioActivity'
import VirtualOfficeBoard from './VirtualOfficeBoard'
import StudioHandbook from './StudioHandbook'
import StudioSecretary from './StudioSecretary'
import StudioReview from './StudioReview'
import { isDesktopPc } from '../components/DesktopGate'
import AgentTodo from './AgentTodo'
import FactCards from './FactCards'

// AI Business Studio — CHỈ ADMIN (route StrictAdmin + API server khóa 403).
// MVP: đọc KPI ITG/CRM, xem 12 agent/12 skill/6 workflow, test tình huống
// dạng nháp. Không gửi tin khách, không giao dịch, không đổi giá.
const TABS = [
  { key: 'live', label: 'Live demo' },
  { key: 'agenttodo', label: 'Agent Todo' },
  { key: 'overview', label: 'Tổng quan' },
  { key: 'agents', label: 'Agent' },
  { key: 'workflows', label: 'Workflow' },
  { key: 'test', label: 'Test' },
  { key: 'share', label: 'Quyền share' },
]
const money = (v) => new Intl.NumberFormat('vi-VN').format(Math.round(Number(v || 0))) + ' đ'
const num = (v) => new Intl.NumberFormat('vi-VN').format(Number(v || 0))
const dmy = (v) => { const t=String(v||'').slice(0,10); return t.length===10&&t[4]==='-' ? `${t.slice(8,10)}/${t.slice(5,7)}/${t.slice(0,4)}` : t }
const AGENT_ACTION = {
  'ceo-orchestrator': 'Nhận việc, phân loại mức nhạy cảm, chia việc và giữ cổng phê duyệt',
  'business-analyst': 'Đọc KPI ITG/CRM, tìm bất thường, ghi rõ nguồn số liệu',
  'sales-manager': 'Phân loại lead, chấm điểm tiềm năng, giao người phụ trách',
  'lead-hunter': 'Tìm khách tiềm năng có nguồn, nêu lý do phù hợp',
  'sales-consultant': 'Hỏi nhu cầu, gợi ý sản phẩm khớp, soạn nháp trả lời khách',
  'deal-closer': 'Xử lý phản đối, đề xuất bước chốt, lên lịch follow-up',
  'marketing-strategist': 'Lên kế hoạch kênh/chiến dịch và KPI đo lường',
  'content-creator': 'Soạn nháp nội dung Zalo/Web/Facebook/TikTok',
  'customer-care-retention': 'Chăm sóc khách, soạn nháp nhắc mua lại, escalation khi cần',
  'product-pricing-inventory': 'Đối chiếu giá/tồn kho từ nguồn được cấp, thiếu số ghi [CẦN DỮ LIỆU]',
  'order-payment-coordinator': 'Theo dõi đơn/giao hàng/công nợ, soạn nháp nhắc việc',
}

// Đề xuất cụ thể của từng bộ phận/agent theo tình huống (demo nháp, không gửi khách).
const PROPOSALS = {
  'zalo-hoi-gia': {
    'sales-manager': 'Xếp lead mới Zalo, tiềm năng trung bình; giao Sales Consultant, chưa báo giá khi chưa rõ khu vực và số lượng.',
    'sales-consultant': 'Hỏi khách khu vực giao hàng + số lượng dự kiến + quy cách; gửi nháp cảm ơn và xin thông tin để báo đúng giá.',
    'product-pricing-inventory': 'Đối chiếu bảng giá sỉ theo số lượng và tồn ITG cdvt13 theo kho; chưa rõ sản phẩm thì không cam kết còn hàng.',
  },
  'dai-ly-lon': {
    'sales-manager': 'Đánh dấu cơ hội đại lý khu vực, hỏi sản lượng tháng, khu vực độc quyền mong muốn, năng lực phân phối.',
    'product-pricing-inventory': 'Lập 2–3 phương án giá theo mốc sản lượng, kèm điều kiện thanh toán; chưa chốt chiết khấu ngoài chính sách.',
    'ceo-orchestrator': 'Trình anh duyệt chính sách đại lý và mức chiết khấu trước khi gửi bản chính thức.',
  },
  'phan-doi-gia': {
    'deal-closer': 'Giữ khách bằng giá trị: quy cách, chất lượng, ổn định nguồn; đề xuất mốc số lượng để giá tốt hơn thay vì giảm thẳng.',
    'sales-consultant': 'Soạn nháp phản hồi mềm, hỏi giá đối thủ gồm quy cách/vận chuyển chưa, tránh tranh cãi giá.',
    'product-pricing-inventory': 'Kiểm tra biên giá sàn theo chính sách; mọi mức giảm ngoài khung phải trình duyệt, không tự hứa.',
  },
  'bao-gia': {
    'sales-consultant': 'Chưa rõ khách/sản phẩm/quy cách/số lượng: ghi [CẦN DỮ LIỆU], hỏi bổ sung, không tự bịa.',
    'product-pricing-inventory': 'Chưa có sản phẩm/số lượng thật: không tính giá, ghi [CẦN DỮ LIỆU].',
    'ceo-orchestrator': 'Duyệt báo giá chính thức: giá, tồn, phí giao, hiệu lực báo giá.',
  },
  'sap-het-hang': {
    'product-pricing-inventory': 'Liệt kê mặt hàng dưới ngưỡng tồn, đối chiếu đơn đang chờ; đề xuất nhập bù hoặc chuyển kho.',
    'business-analyst': 'Tính tốc độ bán 30 ngày, dự báo ngày hết hàng, xếp ưu tiên mặt hàng doanh thu cao.',
    'sales-manager': 'Cảnh báo đội bán tạm ngừng hứa hàng sắp hết, gợi ý sản phẩm thay thế cho khách.',
  },
  'dat-lai': {
    'customer-care-retention': 'Tra đơn lần trước, hỏi khách giữ nguyên hay đổi số lượng, gợi ý thêm mặt hàng hay mua kèm.',
    'order-payment-coordinator': 'Soạn đơn nháp giống đơn cũ, kiểm tra công nợ và lịch giao trước khi tạo đơn thật.',
    'product-pricing-inventory': 'Cập nhật giá hiện tại (có thể khác đơn cũ) và tồn ITG cdvt13 theo kho, báo khách xác nhận lại.',
  },
  'chua-thanh-toan': {
    'order-payment-coordinator': 'Tổng hợp số đơn, số tiền, ngày quá hạn; đối chiếu sao kê trước khi nhắc, không tự xác nhận đã thanh toán.',
    'customer-care-retention': 'Soạn nháp nhắc thanh toán lịch sự, giữ quan hệ, đề xuất mốc thanh toán cụ thể.',
    'ceo-orchestrator': 'Duyệt nội dung nhắc nợ và quyết định có tạm giữ đơn mới hay không.',
  },
  'ceo-bao-cao': {
    'business-analyst': 'Tổng doanh thu, số đơn, khách mới từ ITG/CRM; chỉ ra bất thường so với hôm qua/tuần trước.',
    'sales-manager': 'Báo pipeline: lead mới, cơ hội sắp chốt, khách lâu chưa mua lại cần chăm.',
    'order-payment-coordinator': 'Báo đơn chờ giao và công nợ quá hạn cần xử lý.',
    'ceo-orchestrator': 'Chốt báo cáo ngày cho anh: 3 số chính, 3 việc cần duyệt, thiếu dữ kiện ghi [CẦN DỮ LIỆU].',
  },
}
const PROPOSAL_FALLBACK = {
  'ceo-orchestrator': 'Chia việc cho đúng bộ phận, giữ cổng duyệt cho hành động nhạy cảm.',
  'business-analyst': 'Đọc KPI ITG/CRM, nêu số liệu kèm nguồn, thiếu ghi [CẦN DỮ LIỆU].',
  'sales-manager': 'Phân loại lead và giao phụ trách, đặt bước tiếp theo có hạn.',
  'lead-hunter': 'Đề xuất danh sách lead có nguồn và lý do phù hợp.',
  'sales-consultant': 'Soạn nháp tư vấn theo nhu cầu khách, chưa gửi khi chưa duyệt.',
  'deal-closer': 'Đề xuất cách xử lý phản đối và bước chốt tiếp theo.',
  'marketing-strategist': 'Đề xuất kênh, thông điệp và KPI cho chiến dịch.',
  'content-creator': 'Soạn nháp nội dung đa kênh chờ duyệt trước khi đăng.',
  'customer-care-retention': 'Soạn nháp chăm sóc/nhắc mua lại, chờ duyệt trước khi gửi.',
  'product-pricing-inventory': 'Đối chiếu giá/tồn từ nguồn được cấp, không cam kết khi thiếu số.',
  'order-payment-coordinator': 'Tổng hợp đơn/giao/công nợ và nháp nhắc việc.',
}
const proposalFor = (sc, id) => sc.proposals?.[id] || PROPOSALS[sc.id]?.[id] || PROPOSAL_FALLBACK[id] || 'Soạn đề xuất nháp theo output của agent.'


// Số liệu thật kèm mỗi đề xuất (từ overview.evidence / simulate.evidence).
function evidenceFor(id, ev) {
  if (!ev) return ''
  const map = {
    'business-analyst': `${num(ev.orders)} đơn · ${money(ev.revenue)} · cửa sổ ${dmy(ev.window_from)} → ${dmy(ev.latest_order_date)} · đơn 0 đ: ${num(ev.zero_revenue_orders)}`,
    'sales-manager': `CRM thật ${num(ev.crm_customers)} khách ITG thật · hồ sơ meta ${num(ev.crm_profiles)} · deal ${num(ev.crm_deals)} · activity ${num(ev.crm_activities)}/việc mở ${num(ev.crm_open_tasks)}`,
    'sales-consultant': `Giá trị đơn trung bình ${money(ev.avg_order_value)} (${num(ev.orders)} đơn ITG) — chưa phải bảng giá sỉ chính sách`,
    'deal-closer': `Đơn trung bình ${money(ev.avg_order_value)} · chưa có giá đối thủ/biên giá sàn trong hệ thống`,
    'product-pricing-inventory': (() => { const items=(ev.inventory?.items||[]).filter(i=>Number(i.ton)!==0); const upd=items.map(i=>String(i.updated_at||'').slice(0,10)).sort().pop(); return items.length ? `Tồn ITG cdvt13: ${items.map(i=>`${i.ten_kho||i.ma_kho} ${num(i.ton)} ${i.dvt||''}`).join(' · ')}${upd?` · cập nhật ${dmy(upd)}`:''} · đơn chưa xuất ${num(ev.unshipped_orders)}` : `Tồn kho: chưa đọc được cdvt13 · đơn chưa xuất ${num(ev.unshipped_orders)} (${money(ev.unshipped_revenue)})` })(),
    'order-payment-coordinator': `Đơn chưa xuất ${num(ev.unshipped_orders)} · giá trị ${money(ev.unshipped_revenue)} · công nợ: [CẦN DỮ LIỆU]`,
    'customer-care-retention': `CRM thật ${num(ev.crm_customers)} khách · ${num(ev.crm_activity_customers)} khách có activity · ${num(ev.crm_open_tasks)} việc đang mở`,
    'ceo-orchestrator': `${num(ev.orders)} đơn · ${money(ev.revenue)} · cửa sổ ${dmy(ev.window_from)} → ${dmy(ev.latest_order_date)}`,
  }
  return map[id] || `${num(ev.orders)} đơn · ${num(ev.customers)} khách · nguồn ${ev.source || 'ITG thật'}`
}
function Dossier({ d }) {
  if (!d) return null
  return (
    <div className="abs-dossier">
      <h3>📋 {d.title || 'Tờ trình duyệt'}</h3>
      <p><strong>1. Bối cảnh:</strong> {d.context}</p>
      <p><strong>2. Dữ kiện thật của việc này:</strong></p>
      <FactCards facts={d.facts||[]} />
      <div className="abs-evidence">
        {d.evidence.map(e => (
          <div key={e.label}><span>{e.label}</span><strong>{e.money ? money(e.value) : (typeof e.value === 'string' ? e.value : num(e.value))}</strong><small>{e.source}</small></div>
        ))}
      </div>
      <p><strong>Nguồn:</strong> {d.source} · <strong>Cửa sổ dữ liệu:</strong> {d.data_window} · <strong>Thời điểm dữ liệu:</strong> {d.synced_at} · <strong>Lập hồ sơ:</strong> {d.generated_at}</p>
      <p className="abs-warn">⚠️ {d.freshness_warning}</p>
      <p><strong>3. Phương án:</strong></p>
      {d.options.map(o => <p key={o.label}><strong>{o.label}</strong><br />✓ {o.pros}<br />✗ {o.cons}</p>)}
      <p><strong>Thiếu dữ kiện:</strong> {d.missing_data.join(' · ')}</p>
      <p><strong>4. Rủi ro nếu duyệt vội:</strong> {d.risk}</p>
      <p><strong>Vì sao cần duyệt:</strong> {d.why_approval}</p>
      <p><strong>Câu hỏi duyệt:</strong> {d.decision_question}</p>
      <p className="abs-verdict"><strong>5. Khuyến nghị:</strong> {d.recommendation}</p>
    </div>
  )
}

function buildSteps(res, agentsById, ev) {
  const sc = res.scenario
  const steps = [{ kind: 'input', title: `Yêu cầu đến · ${sc.channel}`, desc: sc.message, log: `Nhận yêu cầu qua ${sc.channel}: “${sc.message}”` }]
  sc.chain.forEach((id, i) => {
    const a = agentsById[id] || { name: id, dept: '', output: '' }
    const next = sc.chain[i + 1] ? (agentsById[sc.chain[i + 1]]?.name || sc.chain[i + 1]) : null
    steps.push({
      kind: 'agent', agentId: id, title: a.name, dept: a.dept,
      desc: AGENT_ACTION[id] || a.output,
      proposal: proposalFor(sc, id), evidence: evidenceFor(id, ev || res.evidence),
      handoff: next ? `Bàn giao → ${next}` : 'Bàn giao → cổng kiểm tra cuối',
      log: `${a.name} nhận việc${next ? `, xong bàn giao cho ${next}` : ''}`,
    })
  })
  if (res.approval_required) steps.push({
    kind: 'approval', title: 'Chờ anh duyệt', desc: sc.why,
    log: 'Dừng ở cổng phê duyệt — chưa gửi khách, chưa giao dịch',
  })
  steps.push({ kind: 'result', title: 'Kết quả nháp', desc: sc.draft, log: 'Hoàn thành bản nháp, chờ người dùng thật quyết định' })
  return steps
}
const clock = (d) => d ? d.toLocaleTimeString('vi-VN', { hour12: false }) : ''


const MANUAL_FIELDS = [
  ['objective','Mục tiêu'],['when_to_use','Khi nào dùng'],['inputs','Đầu vào'],
  ['process','Quy trình'],['output','Đầu ra'],['criteria','Tiêu chí đánh giá'],
  ['example','Ví dụ thực tế'],['permission','Quyền / cổng duyệt'],
]
function ManualDetail({ kind, item, onClose, onSaved }) {
  const [detail, setDetail] = useState(item)
  const [editing, setEditing] = useState(false)
  const [form, setForm] = useState({})
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')
  useEffect(() => {
    let alive = true
    api.get(`/ai-business-studio/${kind}s/${item.id}`)
      .then(r => { if (alive) setDetail(r.data[kind]) })
      .catch(e => { if (alive) setErr(apiErrorMessage(e)) })
    return () => { alive = false }
  }, [kind, item.id])
  function startEdit() {
    const f = {}; MANUAL_FIELDS.forEach(([k]) => { f[k] = detail?.[k] || '' })
    setForm(f); setEditing(true); setErr('')
  }
  async function save() {
    setBusy('save'); setErr('')
    try {
      const r = await api.put(`/ai-business-studio/${kind}s/${item.id}`, form)
      setDetail(r.data[kind]); setEditing(false); onSaved && onSaved()
    } catch (e) { setErr(apiErrorMessage(e)) } finally { setBusy('') }
  }
  async function reset() {
    if (!window.confirm('Khôi phục bản gốc? Nội dung đã sửa sẽ vào lịch sử.')) return
    setBusy('reset'); setErr('')
    try {
      const r = await api.post(`/ai-business-studio/${kind}s/${item.id}/reset`)
      setDetail(r.data[kind]); setEditing(false); onSaved && onSaved()
    } catch (e) { setErr(apiErrorMessage(e)) } finally { setBusy('') }
  }
  if (!detail) return null
  return (
    <section className="abs-card abs-manual">
      <div className="abs-manual-head">
        <div>
          <small>{kind === 'skill' ? 'Skill' : `Agent · ${detail.dept || ''}`} · v{detail.version || 1}{detail.edited ? ' · đã sửa manual' : ' · bản gốc'}</small>
          <h2>{detail.name}</h2>
        </div>
        <button className="abs-btn ghost" onClick={onClose}>Đóng</button>
      </div>
      {err && <div className="abs-error">{err}</div>}
      {kind === 'skill' && detail.agents?.length > 0 && (
        <p><strong>Agent dùng skill:</strong> {detail.agents.map(a => `${a.name} (${a.dept})`).join(' · ')}</p>)}
      {kind === 'agent' && detail.skill_manuals?.length > 0 && (
        <p><strong>Skill của agent:</strong> {detail.skill_manuals.map(x => `${x.name} v${x.version}`).join(' · ')}</p>)}
      {!editing && MANUAL_FIELDS.map(([k, label]) => (
        <div className="abs-manual-field" key={k}><strong>{label}</strong><p>{detail[k] || '—'}</p></div>
      ))}
      {editing && MANUAL_FIELDS.map(([k, label]) => (
        <label className="abs-manual-field" key={k}><strong>{label}</strong>
          <textarea rows={3} value={form[k] || ''} onChange={e => setForm({ ...form, [k]: e.target.value })} />
        </label>
      ))}
      <div className="abs-live-controls">
        {!editing && <button className="abs-btn" onClick={startEdit}>✏️ Sửa manual</button>}
        {editing && <button className="abs-btn" disabled={!!busy} onClick={save}>{busy === 'save' ? 'Đang lưu…' : 'Lưu manual'}</button>}
        {editing && <button className="abs-btn ghost" disabled={!!busy} onClick={() => setEditing(false)}>Hủy</button>}
        {detail.edited && <button className="abs-btn danger" disabled={!!busy} onClick={reset}>Khôi phục bản gốc</button>}
      </div>
      <p className="abs-muted">Sửa xong lưu server, tăng version, hiệu lực ngay cho agent chạy việc và eval skill.</p>
      {detail.history?.length > 0 && (
        <div className="abs-manual-history"><strong>Lịch sử sửa</strong>
          {detail.history.map((h, i) => (
            <p key={i}>v{h.version} · {h.action === 'reset' ? 'Khôi phục gốc' : 'Sửa'} · {h.created_by || 'admin'} · {String(h.created_at || '').slice(0, 16).replace('T', ' ')}</p>
          ))}
        </div>)}
    </section>
  )
}

export default function AiBusinessStudio() {
  const desktop = isDesktopPc()
  const [tab, setTab] = useState('live')
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [result, setResult] = useState(null)
  const [busy, setBusy] = useState('')
  const [custom, setCustom] = useState('')
  const [roles, setRoles] = useState([])
  const [depts, setDepts] = useState('')
  const [hoverAgent, setHoverAgent] = useState(null)
  const showApproval = () => timeline.current?.children[live.idx]?.scrollIntoView({ block: 'start' })
  const [live, setLive] = useState(null) // {res, steps, idx, status, decision, times}
  const [speed, setSpeed] = useState(1)
  const [liveScenario, setLiveScenario] = useState('')
  const [manualSel, setManualSel] = useState(null) // {kind, item}
  const autoRan = useRef(false)
  const timeline = useRef(null)
  const [alerts, setAlerts] = useState(null)
  const [selectedAgent, setSelectedAgent] = useState(null)
  const [seen, setSeen] = useState({})
  function record(key) {
    if (desktop) setSeen(prev => prev[key] ? prev : { ...prev, [key]: true })
  }
  function selectAgent(id) {
    if (id === 'executive-secretary') { setTab('secretary'); return }
    if (!live) return
    const next = id === selectedAgent ? null : id
    setSelectedAgent(next)
    if (!next) return
    const index = live.steps.findIndex(step => step.agentId === next)
    if (index >= 0) record('desk')
    timeline.current?.children[index]?.scrollIntoView({
      block: 'center', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    })
  }

  async function load() {
    setError('')
    try {
      const r = await api.get('/ai-business-studio/overview')
      setData(r.data)
      setRoles(r.data?.share_policy?.draft_roles || [])
      setDepts((r.data?.share_policy?.draft_departments || []).join(', '))
    } catch (e) { setError(apiErrorMessage(e)) }
  }
  useEffect(() => { load() }, [])

  async function simulate(scenarioId) {
    setBusy(scenarioId); setResult(null)
    try {
      const r = await api.post('/ai-business-studio/simulate',
        scenarioId ? { scenario_id: scenarioId } : { message: custom, channel: 'Nội bộ' })
      setResult(r.data)
    } catch (e) { setError(apiErrorMessage(e)) } finally { setBusy('') }
  }

  async function runLive(scenarioId, replay = false) {
    const sid = scenarioId ?? liveScenario ?? data?.scenarios?.[0]?.id
    setBusy('live'); setError('')
    try {
      const r = await api.post('/ai-business-studio/simulate',
        sid ? { scenario_id: sid } : { message: custom, channel: 'Nội bộ' })
      const agentsById = Object.fromEntries((data?.agents || []).map(a => [a.id, a]))
      if (replay) record('replay')
      setSelectedAgent(null)
      setLive({ res: r.data, steps: buildSteps(r.data, agentsById, r.data.evidence || data?.evidence), idx: 0, status: 'running', decision: '', times: [new Date()] })
    } catch (e) { setError(apiErrorMessage(e)) } finally { setBusy('') }
  }
  // Tự chạy demo đầu tiên khi mở trang để anh thấy agent hoạt động ngay.
  useEffect(() => {
    if (tab === 'live' && data && !autoRan.current) {
      autoRan.current = true
      setLiveScenario(data.scenarios?.[0]?.id || '')
      runLive(data.scenarios?.[0]?.id)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, tab])
  // Đồng hồ phát lại: mỗi bước một nhịp, tới cổng duyệt thì dừng chờ anh.
  useEffect(() => {
    if (!live || live.status !== 'running') return
    const t = setTimeout(() => {
      setLive(prev => {
        if (!prev || prev.status !== 'running') return prev
        const next = prev.idx + 1
        if (next >= prev.steps.length) return { ...prev, status: 'done' }
        const times = [...prev.times]; times[next] = new Date()
        const st = prev.steps[next].kind === 'approval' ? 'approval'
          : next === prev.steps.length - 1 ? 'done' : 'running'
        return { ...prev, idx: next, status: st, times }
      })
    }, 1500 / speed)
    return () => clearTimeout(t)
  }, [live, speed])
  function decide(ok) {
    record('decision')
    setLive(prev => {
      if (!prev) return prev
      const next = prev.idx + 1
      const times = [...prev.times]; times[next] = new Date()
      return { ...prev, idx: next, decision: ok ? 'approved' : 'rejected', status: 'done', times }
    })
  }

  async function savePolicy() {
    setBusy('policy')
    try {
      const r = await api.put('/ai-business-studio/share-policy', {
        draft_roles: roles,
        draft_departments: depts.split(',').map(s => s.trim()).filter(Boolean),
      })
      setData(d => ({ ...d, share_policy: r.data.share_policy }))
      setResult({ saved: true })
    } catch (e) { setError(apiErrorMessage(e)) } finally { setBusy('') }
  }

  const kpi = data?.kpi || {}
  return (
    <div className={desktop ? 'abs-page abs-desktop' : 'abs-page'}>
      <header className="abs-head">
        <div>
          <h1>{desktop && <Sprout size={21} aria-hidden/>}AI Business Studio</h1>
          <p>{data?.agents?.length ?? '…'} agent · {data?.skills?.length ?? '…'} skill · {data?.workflows?.length ?? '…'} workflow — dữ liệu ITG/CRM read-only</p>
        </div>
        <span className="abs-badge">{desktop && <ShieldCheck size={15}/>}Chỉ admin</span>
      </header>
      <div className="abs-alert">MVP chỉ phân tích &amp; soạn nháp. Giá, chiết khấu, tồn kho, giao hàng, thanh toán, gửi tin khách đều chờ người duyệt.</div>
      <nav className="abs-tabs">
        {(desktop ? [TABS[0], { key: 'secretary', label: alerts ? 'Thư ký · ' + alerts : 'Thư ký' }, { key: 'review', label: 'Điều hành' }, { key: 'handbook', label: 'Sổ tay kiểm thử' }, ...TABS.slice(1)] : TABS).map(t => (
          <button key={t.key} className={tab === t.key ? 'active' : ''} aria-pressed={tab === t.key} onClick={() => setTab(t.key)}>{desktop && <StudioIcon name={t.key}/>}{t.label}</button>
        ))}
      </nav>
      {desktop && <StudioSecretary active={tab === 'secretary'} onCount={setAlerts} openTasks={() => setTab('agenttodo')} />}
      {desktop && <div hidden={tab !== 'handbook'}><StudioHandbook openTab={setTab} /></div>}
      {error && tab !== 'secretary' && tab !== 'handbook' && <div className="abs-error">{error}</div>}
      {tab !== 'secretary' && tab !== 'handbook' && !data && !error && <div className="abs-card">Đang tải…</div>}

      {data && tab === 'review' && <StudioReview data={data} />}
      {tab === 'agenttodo' && <AgentTodo desktop={desktop} />}
      {data && tab === 'live' && (
        <>
          <div className={desktop ? 'live-stage' : undefined}>
            {desktop && <VirtualOfficeBoard agents={data.agents} live={live} speed={speed} desktop
              onApproval={showApproval} hoverAgent={hoverAgent} onHover={setHoverAgent} alerts={alerts} selected={selectedAgent} onSelect={selectAgent} onGrid={() => record('grid')} />}
            <div className={desktop ? 'live-side' : undefined}>
              <section className="abs-card live-commands">
                {desktop ? <>
                  <h2><SlidersHorizontal size={17}/>Điều khiển demo <small>Mô phỏng</small></h2>
                  <label>Chọn tình huống
                    <select value={liveScenario} disabled={busy === 'live'} onChange={e => {
                      setLiveScenario(e.target.value)
                      runLive(e.target.value)
                    }}>
                      {data.scenarios.map(sc => <option key={sc.id} value={sc.id}>{sc.name}</option>)}
                    </select>
                  </label>
                </> : <>
                  <h2>Việc thật cần xử lý — xem agent làm việc</h2>
                  <p>Mỗi mục là một việc thật từ ITG/CRM/kho: khách, đơn, dòng hàng, tồn kho cụ thể. Agent đề xuất từng bộ phận, dừng ở cổng duyệt. Chưa gửi khách, chưa giao dịch.</p>
                  <div className="abs-chips abs-scenarios">
                    {data.scenarios.map(sc => (
                      <button key={sc.id} className={liveScenario === sc.id ? 'abs-chipbtn active' : 'abs-chipbtn'}
                        onClick={() => { setLiveScenario(sc.id); runLive(sc.id) }}>{sc.name}</button>
                    ))}
                  </div>
                </>}
                <div className="abs-live-controls">
                  <button className="abs-btn" disabled={busy === 'live'} onClick={() => runLive(undefined, !!live)}>
                    {desktop && (live ? <RotateCcw size={15}/> : <Play size={15}/>)}
                    {busy === 'live' ? 'Đang nạp…' : live ? desktop ? 'Chạy lại việc này' : '↻ Chạy lại việc này' : desktop ? 'Chạy' : '▶ Chạy'}
                  </button>
                  {live && live.status === 'running' && <button className="abs-btn ghost" onClick={() => { record('pause'); setLive({ ...live, status: 'paused' }) }}>{desktop && <Pause size={15}/>}Tạm dừng</button>}
                  {live && live.status === 'paused' && <button className="abs-btn ghost" onClick={() => { record('resume'); setLive({ ...live, status: 'running' }) }}>{desktop && <Play size={15}/>}Tiếp tục</button>}
                  <button className="abs-btn ghost" onClick={() => { record('speed'); setSpeed(speed === 1 ? 2 : 1) }}>{desktop && <Gauge size={15}/>}Tốc độ {speed}x</button>
                </div>
                {live && (
                  <>
                    <div className="abs-progress"><div style={{ width: `${Math.round(((live.idx + 1) / live.steps.length) * 100)}%` }} /></div>
                    <p className="abs-live-status">
                      {live.status === 'running' && `Đang chạy: ${live.steps[live.idx].title}…`}
                      {live.status === 'paused' && 'Đã tạm dừng'}
                      {live.status === 'approval' && '⏸ Dừng chờ anh duyệt — agent không tự gửi khách'}
                      {live.status === 'done' && (live.decision === 'rejected' ? 'Anh đã từ chối nháp — dừng tại đây, không gửi khách' : '✓ Hoàn thành demo — bản nháp sẵn sàng, chưa gửi khách')}
                    </p>
                  </>
                )}
                {desktop && live?.status === 'approval' &&
                  <button type="button" className="abs-btn ghost" onClick={showApproval}>Xem bước chờ duyệt ↓</button>}
              </section>
              {desktop && <LiveActivity hoverAgent={hoverAgent} live={live} jump={i => timeline.current?.children[i]?.scrollIntoView({ block:'center', behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })}
                seen={seen} reset={() => setSeen({})} openGuide={() => setTab('handbook')} />}
            </div>
            {!desktop && live && <VirtualOfficeBoard agents={data.agents} live={live} speed={speed} desktop={false} />}
          </div>

          {live && (
            <section className="abs-card vo-timeline" data-paused={live.status !== 'running'}>
              <h2>{desktop && <Workflow size={19}/>}Dòng việc theo thời gian</h2>
              {selectedAgent && <button type="button" onClick={() => setSelectedAgent(null)}>
                Bỏ chọn {data.agents.find(a => a.id === selectedAgent)?.name} ×
              </button>}
              <ol ref={timeline} className="abs-timeline">
                {live.steps.map((st, i) => (
                  <li key={i} className={`${i < live.idx ? 'done' : i === live.idx ? 'current' : 'waiting'}${selectedAgent && st.agentId === selectedAgent ? ' vo-highlight' : ''}`}>
                    {desktop ? <RoleMark id={st.agentId} kind={st.kind}/> : <span className="abs-dot" />}
                    <div>
                      <strong>{st.title}</strong>
                      {st.dept && <small> · {st.dept}</small>}
                      <span className="abs-time">{clock(live.times[i])}</span>
                      <p>{i <= live.idx ? st.desc : 'Chờ bàn giao…'}</p>
                      {i <= live.idx && st.proposal && <p className="abs-proposal"><strong>Đề xuất của {st.dept || 'bộ phận'}:</strong> {st.proposal}{st.evidence && <><br /><small>Số đối chiếu: {st.evidence}</small></>}</p>}
                      {i <= live.idx && st.handoff && <em>{st.handoff}</em>}
                      {st.kind === 'approval' && i <= live.idx && <Dossier d={live.res.dossier} />}
                      {st.kind === 'approval' && live.status === 'approval' && (
                        <div className="abs-live-controls">
                          <button className="abs-btn" onClick={() => decide(true)}>Duyệt nháp (chưa gửi khách)</button>
                          <button className="abs-btn danger" onClick={() => decide(false)}>Từ chối / bổ sung dữ kiện</button>
                        </div>
                      )}
                      {st.kind === 'approval' && live.decision && <em>{live.decision === 'approved' ? 'Anh đã duyệt nháp (demo)' : 'Anh đã từ chối (demo)'}</em>}
                    </div>
                  </li>
                ))}
              </ol>
              {!desktop && <>
              <h2>Log trực tiếp</h2>
              <div className="abs-log">
                {live.steps.slice(0, live.idx + 1).map((st, i) => (
                  <p key={i}><span>{clock(live.times[i])}</span> {st.log}</p>
                ))}
                {live.decision && <p><span>{clock(live.times[live.idx])}</span> {live.decision === 'approved' ? 'Anh duyệt nháp — demo kết thúc, chưa gửi khách' : 'Anh từ chối — dừng, không gửi khách'}</p>}
              </div>
              </>}
            </section>
          )}

          {live && (
            <section className="abs-card">
              <h2>Đề xuất của từng bộ phận</h2>
              {live.steps.slice(0, live.idx + 1).filter(st => st.proposal).length === 0 && <p>Agent đang nhận việc, đề xuất sẽ hiện tại đây…</p>}
              {live.steps.slice(0, live.idx + 1).filter(st => st.proposal).map((st, i) => (
                <div className="abs-row" key={i}>
                  <strong>{st.dept}<br /><small>{st.title}</small></strong>
                  <span>{st.proposal}{st.evidence && <><br /><small>📊 {st.evidence}</small></>}</span>
                </div>
              ))}
            </section>
          )}
        </>
      )}

      {data && tab === 'overview' && (
        <>
          <section className="abs-kpis">
            <div className="abs-kpi"><span>Doanh thu ITG toàn kỳ {dmy(kpi.window_from)} → {dmy(kpi.latest_order_date)}</span><strong>{money(kpi.revenue)}</strong><small>{num(kpi.orders)} đơn · {num(kpi.customers)} khách · nguồn ITG ph96</small></div>
            <div className="abs-kpi"><span>Doanh thu 30 ngày / hôm nay</span><strong>{money(kpi.revenue_30d)}</strong><small>{num(kpi.orders_30d)} đơn 30 ngày · hôm nay {money(kpi.revenue_today)} ({num(kpi.orders_today)} đơn)</small></div>
            <div className="abs-kpi"><span>Đơn chưa xuất</span><strong>{num(kpi.unshipped_orders)}</strong><small>{money(kpi.unshipped_revenue)} · đơn 0 đ: {num(kpi.zero_revenue_orders)}</small></div>
            <div className="abs-kpi"><span>CRM khách thật</span><strong>{num(kpi.crm_customers)}</strong><small>hồ sơ meta {num(kpi.crm_profiles)} · deal {num(kpi.crm_deals)} · activity {num(kpi.crm_activities)}/việc mở {num(kpi.crm_open_tasks)}</small></div>
            <div className="abs-kpi"><span>Giá trị đơn trung bình</span><strong>{money(kpi.avg_order_value)}</strong><small>doanh thu ITG / tổng đơn ITG (gồm đơn 0 đ)</small></div>
          </section>
          <section className="abs-card">
            <h2>Nguồn dữ liệu</h2>
            {data.data_sources.map(s => <div className="abs-row" key={s.name}><strong>{s.name}</strong><span>{s.note}</span><em>{s.mode}</em></div>)}
          </section>
          <section className="abs-card">
            <h2>Khách doanh thu cao</h2>
            {(data.top_customers || []).map(c => (
              <div className="abs-row" key={c.ma_kh}><strong>{c.ten_kh || c.ma_kh}</strong><span>{num(c.orders)} đơn</span><em>{money(c.revenue)}</em></div>
            ))}
          </section>
          <section className="abs-card"><h2>Luật cứng</h2>{data.rules.map(r => <p key={r}>• {r}</p>)}</section>
        </>
      )}

      {data && tab === 'agents' && (
        <>
          <p className="abs-muted">Bấm từng agent hoặc skill để xem chi tiết và sửa manual theo đặc thù Golden Farm.</p>
          {manualSel && <ManualDetail kind={manualSel.kind} item={manualSel.item}
            onClose={() => setManualSel(null)} onSaved={load} />}
          <section className="abs-grid">
            {data.agents.map(a => (
              <article className="abs-card abs-clickable" key={a.id}
                onClick={() => setManualSel({ kind: 'agent', item: a.manual || a })}>
                <small>{a.dept} · manual v{a.manual_version || 1}{a.manual_edited ? ' · đã sửa' : ''}</small>
                <h2>{desktop && <RoleMark id={a.id}/>}{a.name}</h2><p>{a.output}</p>
                <div className="abs-chips">{a.skills.map(sid => {
                  const sk = (data.skills || []).find(x => x.id === sid)
                  return <button type="button" key={sid} className="abs-chipbtn"
                    onClick={e => { e.stopPropagation(); setManualSel({ kind: 'skill', item: sk || { id: sid, name: sid } }) }}>
                    {sk?.name || sid}</button>
                })}</div>
                <p className="abs-muted">Bấm xem chi tiết / sửa manual →</p>
              </article>
            ))}
          </section>
          <section className="abs-card"><h2>12 Skill — bấm xem chi tiết / sửa manual</h2>
            <div className="abs-chips">{data.skills.map(sk => (
              <button type="button" key={sk.id} className="abs-chipbtn"
                onClick={() => setManualSel({ kind: 'skill', item: sk })}>
                {sk.name} · v{sk.version || 1}{sk.edited ? ' ✏️' : ''}</button>
            ))}</div>
          </section>
        </>
      )}

      {data && tab === 'workflows' && (
        <section className="abs-grid">
          {data.workflows.map(w => (
            <article className="abs-card" key={w.id}><small>Owner: {w.owner}</small><h2>{w.name}</h2>
              <div className="abs-chips">{w.agents.map(a => <span key={a}>{a}</span>)}</div></article>
          ))}
        </section>
      )}

      {data && tab === 'test' && (
        <>
          <section className="abs-grid">
            {data.scenarios.map(s => (
              <article className="abs-card" key={s.id}>
                <small>{s.channel}</small><h2>{s.name}</h2><p>{s.message}</p>
                <button className="abs-btn" disabled={!!busy} onClick={() => simulate(s.id)}>
                  {busy === s.id ? 'Đang test…' : 'Chạy test nháp'}
                </button>
              </article>
            ))}
          </section>
          <section className="abs-card">
            <h2>Tình huống tùy chỉnh</h2>
            <textarea value={custom} onChange={e => setCustom(e.target.value)} rows={3}
              placeholder="VD: Khách xin giảm giá và gửi báo giá qua Zalo" />
            <button className="abs-btn" disabled={!custom.trim() || !!busy} onClick={() => simulate('')}>Phân tích routing</button>
          </section>
          {result?.scenario && (
            <section className="abs-card abs-result">
              <h2>{result.scenario.name}</h2>
              <p><strong>Chuỗi agent:</strong> {result.chain_names.join(' → ')}</p>{Object.entries(result.scenario.proposals||{}).map(([id,txt])=><p key={id}><strong>Đề xuất {id}:</strong> {txt}</p>)}
              <p><strong>Workflow:</strong> {result.scenario.workflow}</p>
              <p><strong>Phê duyệt:</strong> {result.approval_required ? 'CẦN DUYỆT — ' + result.scenario.why : 'Không cần (nội bộ)'}</p>
              <FactCards facts={result.scenario.facts||[]} /><p><strong>Nháp:</strong> {result.scenario.draft}</p>
              <Dossier d={result.dossier} /><p className="abs-safe">Chưa gửi khách · Chưa giao dịch</p>
            </section>
          )}
        </>
      )}

      {data && tab === 'share' && (
        <section className="abs-card">
          <h2>Quyền share sau này</h2>
          <p>Hiện tại <strong>chỉ admin</strong> thấy và gọi được API. Phần dưới chỉ lưu bản nháp role/phòng ban, chưa có hiệu lực.</p>
          <div className="abs-checks">
            {[['head', 'Trưởng phòng'], ['deputy', 'Phó phòng'], ['manager', 'Cấp quản lý'], ['user', 'Nhân viên']].map(([v, label]) => (
              <label key={v}><input type="checkbox" checked={roles.includes(v)}
                onChange={e => setRoles(e.target.checked ? [...roles, v] : roles.filter(r => r !== v))} /> {label}</label>
            ))}
          </div>
          <label className="abs-label">Phòng ban dự kiến (cách nhau dấu phẩy)</label>
          <input className="abs-input" value={depts} onChange={e => setDepts(e.target.value)}
            placeholder="VD: Kinh doanh, Marketing" />
          <button className="abs-btn" disabled={busy === 'policy'} onClick={savePolicy}>Lưu bản nháp share</button>
          {result?.saved && <p className="abs-safe">Đã lưu nháp — hiệu lực vẫn chỉ admin.</p>}
        </section>
      )}
    </div>
  )
}
