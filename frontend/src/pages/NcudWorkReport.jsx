import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { RefreshCw, Search, AlertTriangle, Loader2, X, Archive, ExternalLink } from 'lucide-react'
import api, { apiErrorMessage } from '../services/api'
import './NcudWorkReport.css'

/* =====================================================================
   Dashboard Báo Cáo Công Việc NCUD — mục con của TRỢ LÝ NCUD.
   Dữ liệu đọc trực tiếp từ sheet báo cáo của đội qua backend
   GET /api/ncud/work-report (cùng cổng phân quyền phòng NCUD/admin;
   link sheet không lộ ra frontend). Backend cache 10 phút, nút
   Cập nhật gọi ?refresh=1 để ép đọc lại.
   ===================================================================== */

const PROGRESS = {
  done: { label: 'Hoàn thành', color: '#2e7d32' },
  doing: { label: 'Đang thực hiện', color: '#f59e0b' },
  todo: { label: 'Chưa thực hiện', color: '#64748b' },
  none: { label: 'Chưa ghi tiến độ', color: '#cbd5e1' },
}

function ncudAuthHeaders() {
  return {
    'X-User-Code': sessionStorage.getItem('user_code') || '',
    'X-User-Role': sessionStorage.getItem('user_role') || '',
    'X-User-Dept': sessionStorage.getItem('user_department') || '',
    'X-User-Token': sessionStorage.getItem('token') || '',
  }
}

function stripAccents(s) {
  return (s || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
}

function fmtDate(iso) {
  if (!iso) return '—'
  const [y, m, d] = iso.split('-')
  return `${d}/${m}/${y}`
}

const PAGE_SIZE = 6

export default function NcudWorkReport() {
  const [rows, setRows] = useState([])
  const [fetchedAt, setFetchedAt] = useState('')
  const [stale, setStale] = useState(false)
  const [meta, setMeta] = useState({}) // year/years/source/archive_* /la_quan_tri
  const [archiving, setArchiving] = useState(false)
  const [archiveStatus, setArchiveStatus] = useState('provisional')
  const [notice, setNotice] = useState('')
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')

  const now = new Date()
  const [year, setYear] = useState(now.getFullYear())
  const [period, setPeriod] = useState(now.getMonth() + 1) // 0 = cả năm
  const [person, setPerson] = useState('')
  const [progress, setProgress] = useState('')
  const [dept, setDept] = useState('')
  const [evalFilter, setEvalFilter] = useState('') // '' | 'has' | 'none'
  const [alertFilter, setAlertFilter] = useState('')
  const [query, setQuery] = useState('')
  const [shown, setShown] = useState(PAGE_SIZE)
  // Danh sách gọn: mặc định chỉ việc cần xử lý (chưa hoàn thành),
  // việc đã xong chỉ hiện khi chọn chip "Tất cả".
  const [listTab, setListTab] = useState('need') // need | overdue | doing | all
  const [expandedKey, setExpandedKey] = useState('')

  const load = useCallback(async (refresh, forYear) => {
    if (refresh) setRefreshing(true)
    else setLoading(true)
    setError('')
    try {
      const params = { year: forYear ?? year }
      if (refresh) params.refresh = 1
      const r = await api.get('/ncud/work-report', {
        headers: ncudAuthHeaders(),
        params,
      })
      setRows(Array.isArray(r.data?.rows) ? r.data.rows : [])
      setFetchedAt(r.data?.fetched_at || '')
      setStale(!!r.data?.stale)
      setMeta(r.data || {})
    } catch (e) {
      setError(apiErrorMessage ? apiErrorMessage(e) : 'Không tải được dữ liệu báo cáo')
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [year])

  // Tắt nhanh chế độ xem thử như nhân viên thường (chỉ riêng tài
  // khoản Du) ngay trên băng nhắc của dashboard.
  const [previewBusy, setPreviewBusy] = useState(false)
  const turnOffPreview = useCallback(async () => {
    setPreviewBusy(true)
    setError('')
    try {
      await api.post('/ncud/work-report/preview-as-staff',
        { enabled: false }, { headers: ncudAuthHeaders() })
      setNotice('Đã tắt xem thử — đang xem tổng toàn đội.')
      await load(false, year)
    } catch (e) {
      setError(apiErrorMessage ? apiErrorMessage(e) : 'Không tắt được xem thử')
    } finally {
      setPreviewBusy(false)
    }
  }, [load, year])

  const archiveCurrent = useCallback(async () => {
    const scope = period === 0 ? 'year' : 'month'
    const label = scope === 'year' ? `cả năm ${year}` : `tháng ${period}/${year}`
    const statusLabel = archiveStatus === 'final' ? 'CHÍNH THỨC (khoá lại)' : 'tạm'
    if (!window.confirm(
      `Lưu trữ ${label} ở trạng thái ${statusLabel}?\n` +
      'Hệ thống đọc sheet tươi rồi lưu vào bộ nhớ app.')) return
    setArchiving(true)
    setNotice('')
    setError('')
    try {
      const r = await api.post('/ncud/work-report/archive', {
        scope, year, month: period, status: archiveStatus,
      }, { headers: ncudAuthHeaders() })
      const d = r.data || {}
      setNotice(d.action === 'saved'
        ? `Đã lưu trữ ${label}: ${d.total} việc (${statusLabel}).`
        : `Lưu trữ ${label}: ${d.action || ''} ${d.note || ''}`.trim())
      await load(false, year)
    } catch (e) {
      setError(apiErrorMessage ? apiErrorMessage(e) : 'Không lưu trữ được')
    } finally {
      setArchiving(false)
    }
  }, [period, year, archiveStatus, load])

  // Bấm mở đúng dòng trong sheet gốc (chỉ dữ liệu live năm hiện tại;
  // bản lưu trữ/fallback không bật vì dòng trong sheet có thể đã đổi).
  // Mở tab trống ngay trong cú bấm để tránh bị chặn popup, rồi mới gọi
  // backend lấy URL (link sheet không nằm sẵn ở frontend).
  const canOpenSheet = meta.source === 'sheet' && !stale
  const openInSheet = useCallback(async (r) => {
    const win = window.open('', '_blank')
    try {
      const resp = await api.get('/ncud/work-report/open', {
        headers: ncudAuthHeaders(),
        params: { month: r.month, row: r.source_row, format: 'json' },
      })
      const url = resp.data?.url
      if (!url) throw new Error('Máy chủ không trả link sheet')
      if (win) win.location.href = url
      else window.open(url, '_blank', 'noopener')
    } catch (e) {
      if (win) win.close()
      setError(apiErrorMessage
        ? apiErrorMessage(e)
        : 'Không mở được dòng này trong sheet')
    }
  }, [])

  useEffect(() => { load(false, year) }, [year]) // eslint-disable-line
  useEffect(() => { setShown(PAGE_SIZE); setExpandedKey('') },
    [period, year, person, progress, dept, evalFilter, alertFilter, query, listTab])

  const todayIso = now.toISOString().slice(0, 10)

  const periodRows = useMemo(
    () => (period === 0 ? rows : rows.filter((r) => r.month === period)),
    [rows, period])

  const kpi = useMemo(() => {
    const k = { total: periodRows.length, done: 0, doing: 0, todo: 0, none: 0, evaluated: 0 }
    for (const r of periodRows) {
      if (k[r.progress] !== undefined) k[r.progress] += 1
      if (r.has_evaluation) k.evaluated += 1
    }
    k.donePct = k.total ? Math.round((k.done / k.total) * 100) : 0
    return k
  }, [periodRows])

  const alerts = useMemo(() => ({
    overdue: periodRows.filter(
      (r) => r.date && r.date < todayIso && (r.progress === 'doing' || r.progress === 'todo')),
    missingPerson: periodRows.filter((r) => !r.assignees?.length),
    missingProgress: periodRows.filter((r) => r.progress === 'none'),
    missingEval: periodRows.filter(
      (r) => r.progress === 'done' && !r.has_evaluation),
  }), [periodRows, todayIso])

  const people = useMemo(() => {
    const map = new Map()
    for (const r of periodRows) {
      for (const p of r.assignees || []) {
        const cur = map.get(p) || { name: p, total: 0, done: 0, doing: 0, todo: 0 }
        cur.total += 1
        if (cur[r.progress] !== undefined) cur[r.progress] += 1
        map.set(p, cur)
      }
    }
    return [...map.values()].sort((a, b) => b.total - a.total)
  }, [periodRows])

  const departments = useMemo(() => {
    const map = new Map()
    for (const r of periodRows) {
      const d = (r.department || '').split(',')[0].trim() || 'Chưa ghi bộ phận'
      map.set(d, (map.get(d) || 0) + 1)
    }
    return [...map.entries()]
      .map(([name, total]) => ({ name, total }))
      .sort((a, b) => b.total - a.total)
      .slice(0, 8)
  }, [periodRows])

  const deptOptions = useMemo(() => {
    const set = new Set()
    for (const r of rows) {
      const d = (r.department || '').split(',')[0].trim()
      if (d) set.add(d)
    }
    return [...set].sort()
  }, [rows])

  const monthCounts = useMemo(() => {
    const counts = Array(13).fill(0)
    for (const r of rows) if (r.month >= 1 && r.month <= 12) counts[r.month] += 1
    return counts
  }, [rows])
  const maxMonth = Math.max(1, ...monthCounts.slice(1))
  const maxDept = Math.max(1, ...departments.map((d) => d.total))

  const isOverdue = useCallback(
    (r) => !!(r.date && r.date < todayIso
      && (r.progress === 'doing' || r.progress === 'todo')),
    [todayIso])
  // "Cần xử lý" = mọi việc chưa hoàn thành: quá hạn còn dở + đang thực
  // hiện + chưa thực hiện + chưa ghi tiến độ (khớp các dòng cảnh báo
  // quá hạn/chưa ghi tiến độ trên thẻ Cảnh báo cần xử lý).
  const needsAction = useCallback((r) => r.progress !== 'done', [])

  // Nền đếm chip: theo kỳ + người/bộ phận/tìm kiếm/đánh giá đang xem.
  const chipBase = useMemo(() => {
    let list = periodRows
    if (person) list = list.filter((r) => (r.assignees || []).includes(person))
    if (dept) list = list.filter((r) => (r.department || '').startsWith(dept))
    if (evalFilter === 'has') list = list.filter((r) => r.has_evaluation)
    if (evalFilter === 'none') list = list.filter((r) => !r.has_evaluation)
    const q = stripAccents(query.trim())
    if (q) {
      list = list.filter((r) => stripAccents(
        `${r.task} ${r.assignee} ${r.requester} ${r.location} ${r.department}`,
      ).includes(q))
    }
    return list
  }, [periodRows, person, dept, evalFilter, query])

  const chipCounts = useMemo(() => ({
    need: chipBase.filter(needsAction).length,
    overdue: chipBase.filter(isOverdue).length,
    doing: chipBase.filter((r) => r.progress === 'doing').length,
    all: chipBase.length,
  }), [chipBase, needsAction, isOverdue])

  const filtered = useMemo(() => {
    let list
    if (alertFilter === 'overdue') list = alerts.overdue
    else if (alertFilter === 'missingPerson') list = alerts.missingPerson
    else if (alertFilter === 'missingProgress') list = alerts.missingProgress
    else if (alertFilter === 'missingEval') list = alerts.missingEval
    else if (listTab === 'need') list = chipBase.filter(needsAction)
    else if (listTab === 'overdue') list = chipBase.filter(isOverdue)
    else if (listTab === 'doing') list = chipBase.filter((r) => r.progress === 'doing')
    else list = chipBase
    if (alertFilter) {
      // Lọc cảnh báo vẫn kết hợp với người/bộ phận/tìm kiếm đang chọn.
      const inBase = new Set(chipBase)
      list = list.filter((r) => inBase.has(r))
    }
    if (progress) list = list.filter((r) => r.progress === progress)
    if (listTab === 'all' && !alertFilter) {
      return [...list].sort((a, b) => (b.date || '').localeCompare(a.date || ''))
    }
    // Việc cần xử lý: quá hạn lên trước, cũ nhất trước để xử lý dần.
    return [...list].sort((a, b) => {
      const oa = isOverdue(a) ? 0 : 1
      const ob = isOverdue(b) ? 0 : 1
      if (oa !== ob) return oa - ob
      return (a.date || '9999').localeCompare(b.date || '9999')
    })
  }, [chipBase, alerts, alertFilter, listTab, progress, needsAction, isOverdue])

  const donut = useMemo(() => {
    if (!kpi.total) return '#e2e8f0'
    let acc = 0
    const parts = []
    for (const key of ['done', 'doing', 'todo', 'none']) {
      const pct = (kpi[key] / kpi.total) * 100
      if (pct > 0) parts.push(`${PROGRESS[key].color} ${acc}% ${acc + pct}%`)
      acc += pct
    }
    return `conic-gradient(${parts.join(', ')})`
  }, [kpi])

  const alertDefs = [
    ['overdue', 'Việc quá hạn còn dở', alerts.overdue.length],
    ['missingPerson', 'Thiếu người phụ trách', alerts.missingPerson.length],
    ['missingProgress', 'Chưa ghi tiến độ', alerts.missingProgress.length],
    ['missingEval', 'Hoàn thành nhưng thiếu đánh giá', alerts.missingEval.length],
  ]

  return (
    <div className="ncudwr-page">
      <div className="ncudwr-head">
        <div>
          <h1>Báo Cáo Công Việc NCUD</h1>
          <div className="ncudwr-sub">
            {meta.source === 'archive' || meta.source === 'archive-fallback' ? (
              <>Đang xem <strong>bản lưu trữ {meta.archive_status === 'final' ? 'chính thức' : 'tạm'}</strong>
                {meta.archived_at ? <> — lưu lúc <strong>{meta.archived_at}</strong></> : null}
                {meta.source === 'archive-fallback' &&
                  <span className="ncudwr-stale"> · không đọc được sheet, đang dùng bản lưu trong app</span>}</>
            ) : fetchedAt ? (
              <>Dữ liệu đọc từ sheet lúc <strong>{fetchedAt}</strong>
                {stale && <span className="ncudwr-stale"> · bản gần nhất (sheet đang lỗi)</span>}</>
            ) : 'Đang tải dữ liệu…'}
          </div>
        </div>
        <div className="ncudwr-head-actions">
          <label className="ncudwr-year">
            Năm
            <select value={year} onChange={(e) => {
              const y = Number(e.target.value)
              setYear(y)
              setPeriod(y === now.getFullYear() ? now.getMonth() + 1 : 0)
            }}>
              {(meta.years?.length ? meta.years : [year]).map((y) => (
                <option key={y} value={y}>{y}</option>
              ))}
            </select>
          </label>
          <label className="ncudwr-year">
            Kỳ
            <select value={period} onChange={(e) => setPeriod(Number(e.target.value))}
              aria-label="Chọn kỳ báo cáo">
              <option value={0}>Cả năm</option>
              {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
                <option key={m} value={m}>Tháng {m}</option>
              ))}
            </select>
          </label>
          {meta.source !== 'archive' && (
            <button type="button" className="ncudwr-btn" disabled={refreshing || loading}
              onClick={() => load(true, year)}>
              <RefreshCw size={16} className={refreshing ? 'ncudwr-spin' : ''} />
              {refreshing ? 'Đang cập nhật…' : 'Cập nhật'}
            </button>
          )}
          {meta.la_quan_tri && meta.source !== 'archive' && (
            <span className="ncudwr-archive-box">
              <select value={archiveStatus}
                onChange={(e) => setArchiveStatus(e.target.value)}
                aria-label="Trạng thái lưu trữ">
                <option value="provisional">Lưu tạm</option>
                <option value="final">Chốt chính thức</option>
              </select>
              <button type="button" className="ncudwr-btn archive"
                disabled={archiving || loading} onClick={archiveCurrent}>
                <Archive size={16} />
                {archiving ? 'Đang lưu…' : period === 0 ? 'Lưu trữ năm' : `Lưu trữ tháng ${period}`}
              </button>
            </span>
          )}
        </div>
      </div>

      {notice && <div className="ncudwr-notice">{notice}</div>}
      {error && (
        <div className="ncudwr-error">
          <AlertTriangle size={18} />
          <span>{error}</span>
          <button type="button" onClick={() => load(true, year)}>Thử lại</button>
        </div>
      )}

      {!loading && meta.xem_thu_nhan_vien && (
        <div className="ncudwr-notice" style={{
          display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap',
          background: '#fef3c7', borderColor: '#f59e0b', color: '#92400e',
        }}>
          <span style={{ flex: '1 1 220px' }}>
            <strong>Đang xem như nhân viên thường</strong> — đây là giao diện
            và số liệu nhân viên thường nhìn thấy, không phải số tổng toàn đội.
          </span>
          <button type="button" className="ncudwr-btn"
            disabled={previewBusy} onClick={turnOffPreview}>
            {previewBusy ? 'Đang tắt…' : 'Tắt xem thử, xem tổng trở lại'}
          </button>
        </div>
      )}
      {!loading && meta.scope === 'mine' && !meta.xem_thu_nhan_vien && (
        <div className="ncudwr-notice">
          Đang xem phần việc của bạn{meta.scope_name ? ` (${meta.scope_name})` : ''}.
          Số liệu toàn đội chỉ tài khoản được cấp quyền mới xem được.
        </div>
      )}
      {!loading && meta.scope === 'unmatched' && (
        <div className="ncudwr-error">
          <AlertTriangle size={18} />
          <span>Tài khoản của bạn chưa khớp được với tên người phụ trách
            trong sheet báo cáo nên chưa hiển thị được việc của bạn.
            Liên hệ quản trị để gắn đúng tên/quyền.</span>
        </div>
      )}
      {!loading && meta.source === 'future' && (
        <div className="ncudwr-notice">
          Năm {year} chưa bắt đầu — link sheet năm này đã gắn sẵn,
          sang năm mới dashboard tự chuyển sang.
        </div>
      )}

      {loading ? (
        <div className="ncudwr-loading">
          <Loader2 size={22} className="ncudwr-spin" /> Đang đọc sheet báo cáo…
        </div>
      ) : (
        <>
          <div className="ncudwr-kpis">
            <div className="ncudwr-kpi"><span>Tổng việc</span><strong>{kpi.total}</strong></div>
            <div className="ncudwr-kpi done"><span>Hoàn thành</span>
              <strong>{kpi.done} <small>({kpi.donePct}%)</small></strong></div>
            <div className="ncudwr-kpi doing"><span>Đang thực hiện</span><strong>{kpi.doing}</strong></div>
            <div className="ncudwr-kpi todo"><span>Chưa thực hiện</span><strong>{kpi.todo}</strong></div>
            <div className="ncudwr-kpi none"><span>Chưa ghi tiến độ</span><strong>{kpi.none}</strong></div>
            <div className="ncudwr-kpi eval"><span>Có đánh giá</span><strong>{kpi.evaluated}</strong></div>
          </div>

          <div className="ncudwr-alert-card">
            <div className="ncudwr-alert-title">
              <AlertTriangle size={16} /> Cảnh báo cần xử lý
              <small>(bấm từng dòng để lọc)</small>
            </div>
            {alertDefs.map(([key, label, count]) => (
              <button key={key} type="button" disabled={!count}
                className={`ncudwr-alert-row${alertFilter === key ? ' active' : ''}`}
                onClick={() => {
                  if (alertFilter === key) { setAlertFilter(''); return }
                  setAlertFilter(key)
                  setListTab(key === 'overdue' ? 'overdue'
                    : key === 'missingProgress' ? 'need' : 'all')
                }}>
                <span>{label}</span>
                <strong>{count}</strong>
              </button>
            ))}
            {alertFilter && (
              <button type="button" className="ncudwr-alert-row clear"
                onClick={() => setAlertFilter('')}>
                <span><X size={15} /> Bỏ lọc cảnh báo</span>
              </button>
            )}
          </div>

          <h2 className="ncudwr-h2">Theo nhân sự <small>(bấm để lọc)</small></h2>
          <div className="ncudwr-people">
            {people.map((p) => (
              <button key={p.name} type="button"
                className={`ncudwr-person${person === p.name ? ' active' : ''}`}
                onClick={() => setPerson(person === p.name ? '' : p.name)}>
                <span className="ncudwr-person-name">{p.name}</span>
                <span className="ncudwr-person-total">{p.total} việc</span>
                <span className="ncudwr-person-meta">
                  ✓ {p.done} · đang {p.doing} · chưa {p.todo}
                </span>
              </button>
            ))}
            {!people.length && <div className="ncudwr-empty">Kỳ này chưa có việc nào.</div>}
          </div>

          <div className="ncudwr-charts">
            <div className="ncudwr-card">
              <h3>Số việc theo tháng</h3>
              <div className="ncudwr-months">
                {monthCounts.slice(1).map((c, i) => (
                  <button key={i} type="button" title={`Tháng ${i + 1}: ${c} việc`}
                    className={period === i + 1 ? 'active' : ''}
                    onClick={() => setPeriod(period === i + 1 ? 0 : i + 1)}>
                    <span className="ncudwr-bar"
                      style={{ height: `${Math.max(4, (c / maxMonth) * 100)}%` }} />
                    <span className="ncudwr-bar-label">{i + 1}</span>
                    <span className="ncudwr-bar-count">{c}</span>
                  </button>
                ))}
              </div>
            </div>
            <div className="ncudwr-card">
              <h3>Tiến độ {period === 0 ? 'cả năm' : `tháng ${period}`}</h3>
              <div className="ncudwr-donut-wrap">
                <div className="ncudwr-donut" style={{ background: donut }}>
                  <div className="ncudwr-donut-hole">{kpi.donePct}%<small>hoàn thành</small></div>
                </div>
                <ul className="ncudwr-legend">
                  {Object.entries(PROGRESS).map(([key, v]) => (
                    <li key={key}>
                      <span className="dot" style={{ background: v.color }} />
                      {v.label}: <strong>{kpi[key]}</strong>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
            <div className="ncudwr-card">
              <h3>Bộ phận đề xuất</h3>
              {departments.map((d) => (
                <button key={d.name} type="button"
                  className={`ncudwr-dept${dept === d.name ? ' active' : ''}`}
                  onClick={() => setDept(dept === d.name ? '' : d.name)}>
                  <span className="ncudwr-dept-name">{d.name}</span>
                  <span className="ncudwr-dept-track">
                    <span style={{ width: `${(d.total / maxDept) * 100}%` }} />
                  </span>
                  <strong>{d.total}</strong>
                </button>
              ))}
            </div>
          </div>

          <h2 className="ncudwr-h2">
            Danh sách công việc{' '}
            <small>({period === 0 ? `cả năm ${year}` : `tháng ${period}/${year}`}
              {' · '}{periodRows.length} việc)</small>
          </h2>
          <div className="ncudwr-list-note">
            Mặc định chỉ hiện việc cần xử lý. Bấm vào một việc để xem chi tiết.
          </div>
          <div className="ncudwr-chips" role="tablist" aria-label="Lọc danh sách việc">
            {[['need', 'Cần xử lý'], ['overdue', 'Quá hạn'],
              ['doing', 'Đang làm'], ['all', 'Tất cả']].map(([key, label]) => (
              <button key={key} type="button" role="tab"
                aria-selected={listTab === key && !alertFilter}
                className={`ncudwr-chip${listTab === key && !alertFilter ? ' active' : ''}`}
                onClick={() => { setListTab(key); setAlertFilter('') }}>
                {label} <strong>{chipCounts[key]}</strong>
              </button>
            ))}
          </div>
          <div className="ncudwr-filters">
            <label className="ncudwr-search">
              <Search size={16} />
              <input value={query} onChange={(e) => setQuery(e.target.value)}
                placeholder="Tìm công việc, người, địa điểm…" />
            </label>
            <select value={person} onChange={(e) => setPerson(e.target.value)}>
              <option value="">Mọi nhân sự</option>
              {people.map((p) => <option key={p.name} value={p.name}>{p.name}</option>)}
            </select>
            <select value={progress} onChange={(e) => {
              setProgress(e.target.value)
              if (e.target.value) { setListTab('all'); setAlertFilter('') }
            }}>
              <option value="">Mọi tiến độ</option>
              {Object.entries(PROGRESS).map(([key, v]) => (
                <option key={key} value={key}>{v.label}</option>
              ))}
            </select>
            <select value={dept} onChange={(e) => setDept(e.target.value)}>
              <option value="">Mọi bộ phận</option>
              {deptOptions.map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
            <select value={evalFilter} onChange={(e) => setEvalFilter(e.target.value)}>
              <option value="">Đánh giá: tất cả</option>
              <option value="has">Có đánh giá</option>
              <option value="none">Thiếu đánh giá</option>
            </select>
          </div>

          <div className="ncudwr-list">
            {filtered.slice(0, shown).map((r, i) => {
              const key = `${r.month}-${r.source_row || i}-${r.date || ''}`
              const open = expandedKey === key
              const overdue = isOverdue(r)
              const badge = overdue ? 'overdue' : r.progress
              const badgeLabel = overdue ? 'Quá hạn'
                : r.progress === 'doing' ? 'Đang làm'
                : r.progress === 'todo' ? 'Chưa làm'
                : r.progress === 'none' ? 'Chưa ghi'
                : 'Hoàn thành'
              const dotColor = overdue ? '#dc2626' : PROGRESS[r.progress]?.color
              return (
                <div key={key} className={`ncudwr-item${open ? ' open' : ''}`}>
                  <button type="button" className="ncudwr-item-head"
                    aria-expanded={open}
                    onClick={() => setExpandedKey(open ? '' : key)}>
                    <span className="ncudwr-dot" style={{ background: dotColor }} />
                    <span className="ncudwr-item-main">
                      <span className="ncudwr-task">{r.task}</span>
                      <span className="ncudwr-meta">
                        {r.date ? fmtDate(r.date).slice(0, 5) : '—'}
                        {r.assignee ? ` · ${r.assignee}` : ' · Chưa gán người'}
                        {r.department ? ` · ${r.department.split(',')[0].trim()}` : ''}
                      </span>
                    </span>
                    <span className={`ncudwr-badge ${badge}`}>{badgeLabel}</span>
                  </button>
                  {open && (
                    <div className="ncudwr-item-detail">
                      <div>{fmtDate(r.date)}{r.session ? ` · ${r.session}` : ''}
                        {r.location ? ` · ${r.location}` : ''}</div>
                      {r.requester && <div>Đề xuất: {r.requester}</div>}
                      {r.department && <div>Bộ phận: {r.department}</div>}
                      <div>Đánh giá: {r.has_evaluation ? r.evaluation : 'chưa có'}</div>
                      {canOpenSheet && r.source_row > 0 && (
                        <button type="button" className="ncudwr-open-sheet"
                          onClick={() => openInSheet(r)}
                          title={`Mở đúng dòng ${r.source_row} của tab tháng ${r.month} trong sheet để chỉnh`}>
                          <ExternalLink size={14} /> Mở trong sheet
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )
            })}
            {!filtered.length && (
              <div className="ncudwr-empty">
                {listTab === 'need' && !alertFilter
                  ? 'Không có việc nào cần xử lý trong kỳ này. Chọn “Tất cả” để xem việc đã hoàn thành.'
                  : 'Không có việc nào khớp bộ lọc.'}
              </div>
            )}
          </div>
          {shown < filtered.length && (
            <button type="button" className="ncudwr-more"
              onClick={() => setShown(shown + PAGE_SIZE)}>
              Xem thêm {filtered.length - shown} việc
              {listTab === 'need' && !alertFilter ? ' cần xử lý' : ''}
            </button>
          )}
        </>
      )}
    </div>
  )
}
