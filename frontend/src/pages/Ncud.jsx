import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  Search, Eye, Plus, X, ArrowUp, ArrowDown, Trash2,
  Sparkles, Download, RefreshCw, Settings,
  FlaskConical, Loader2, Printer, FileDown, Share2, Copy, Link2,
} from 'lucide-react'
import api, { apiErrorMessage, getServerOrigin } from '../services/api'
import './Ncud.css'

/* =====================================================================
   Trợ lý công thức NCUD — trang dành riêng cho phòng
   "Nghiên cứu ứng dụng" (admin cũng vào được; backend gate 403).

   Bản v2 — CHỈ viết lại lớp trình bày/bố cục (workspace 2 cột, form
   lưới gọn, thanh thao tác dính đáy, Cài đặt trong modal). Toàn bộ
   logic/API/hành vi giữ nguyên bản cũ:
   tìm công thức -> xem chi tiết -> thêm vào Order (file nhiều món thì
   mở hộp chọn món con) -> tách nguyên liệu KT/TM -> chọn mẫu Menu
   (có ✨ đề xuất) -> xem trước 3 biểu mẫu -> xuất ZIP.
   Order giữ ở localStorage khóa "ncud_order_v1".

   Gọi API qua axios client dùng chung (services/api.js) + header
   X-User-* lấy từ sessionStorage — đúng mẫu bookingAuthHeaders()
   trong services/api.js.
   ===================================================================== */

const ORDER_KEY = 'ncud_order_v1'
const NCUD_DEPT = 'Nghiên cứu ứng dụng'

function ncudAuthHeaders() {
  return {
    'X-User-Code': sessionStorage.getItem('user_code') || '',
    'X-User-Role': sessionStorage.getItem('user_role') || '',
    'X-User-Dept': sessionStorage.getItem('user_department') || '',
    'X-User-Token': sessionStorage.getItem('token') || '',
  }
}

function loadOrder() {
  try {
    const s = localStorage.getItem(ORDER_KEY)
    if (!s) return []
    const arr = JSON.parse(s)
    if (!Array.isArray(arr)) return []
    return arr.filter(
      (o) => o && typeof o.id === 'string' && typeof o.name === 'string' && typeof o.text === 'string'
    )
  } catch {
    return []
  }
}

async function blobErrorMessage(err) {
  // Khi responseType 'blob', body lỗi (JSON) cũng về dạng Blob.
  const data = err?.response?.data
  if (data instanceof Blob) {
    try {
      const parsed = JSON.parse(await data.text())
      if (parsed?.detail) return parsed.detail
      if (parsed?.message) return parsed.message
    } catch { /* rơi xuống thông báo mặc định */ }
  }
  return apiErrorMessage(err)
}

/* =====================================================================
   Bản xem trước dạng tờ giấy A4 — dựng từ khóa "structured" của
   POST /ncud/preview, bám đúng mẫu phiếu thật:
   - Menu: theo mẫu template (font/màu/cỡ chữ của build_menu_docx).
   - Phiếu mua hàng: BM01/QT01/TM (build_purchase_docx).
   - Phiếu xuất kho: sheet "1" + sheet "AM" (build_warehouse_xlsx).
   Logo: object URL từ GET /ncud/logo; không có logo thì in chữ
   "GOLDEN FARM" đậm xanh — đúng hành vi file xuất khi thiếu logo.
   ===================================================================== */

const NCUD_DOTS = '……………………………………' // 30 dấu … cho ô để trống

function ncudWithBr(text) {
  return String(text || '').split('\n').map((part, i, arr) => (
    <React.Fragment key={i}>{part}{i < arr.length - 1 && <br />}</React.Fragment>
  ))
}

function NcudDocLogo({ logoUrl, imgStyle }) {
  if (logoUrl) return <img src={logoUrl} alt="Golden Farm" style={imgStyle} />
  return <span className="ncud-doc-logo-text">GOLDEN FARM</span>
}

/* Nhóm dòng "Mã số: ..." — phần nhãn trước ':' in đậm (mẫu phiếu mua). */
function NcudMaSoLines({ lines, boldLabel }) {
  return (lines || []).map((l, i) => {
    const idx = String(l).indexOf(':')
    if (boldLabel && idx >= 0) {
      return <div key={i}><strong>{String(l).slice(0, idx + 1)}</strong>{String(l).slice(idx + 1)}</div>
    }
    return <div key={i}>{l}</div>
  })
}

/* Khung hiển thị phiếu đúng khổ A4: tờ giấy giữ nguyên kích thước thật
   (cm) rồi thu nhỏ vừa khung bằng transform scale — bố cục không bị bóp
   méo như khi ép width 100%. Chạm vào phiếu để phóng to 100% / thu lại. */
function PaperFit({ children }) {
  const wrapRef = useRef(null)
  const innerRef = useRef(null)
  const [scale, setScale] = useState(1)
  const [fitH, setFitH] = useState(null)
  const [zoomed, setZoomed] = useState(false)

  const measure = useCallback(() => {
    const wrap = wrapRef.current
    const inner = innerRef.current
    if (!wrap || !inner) return
    const avail = wrap.clientWidth - 24 /* padding 2 bên của wrap */
    const natW = inner.offsetWidth
    const natH = inner.offsetHeight
    if (!natW || !natH) return
    const s = zoomed ? 1 : Math.min(1, avail / natW)
    setScale(s)
    setFitH(Math.ceil(natH * s))
  }, [zoomed])

  useEffect(() => {
    measure()
    const t1 = setTimeout(measure, 250)
    const t2 = setTimeout(measure, 900)
    window.addEventListener('resize', measure)
    window.addEventListener('load', measure)
    return () => {
      clearTimeout(t1); clearTimeout(t2)
      window.removeEventListener('resize', measure)
      window.removeEventListener('load', measure)
    }
  }, [measure, children])

  return (
    <div
      className="ncud-paper-wrap"
      ref={wrapRef}
      style={zoomed ? { overflowX: 'auto' } : undefined}
    >
      <div className="ncud-paper-fit" style={fitH ? { height: `${fitH}px` } : undefined}>
        <div
          className="ncud-paper-scale"
          ref={innerRef}
          style={{
            transform: `scale(${scale})`,
            transformOrigin: zoomed ? 'top left' : 'top center',
            margin: zoomed ? '0' : '0 auto',
            cursor: zoomed ? 'zoom-out' : 'zoom-in',
          }}
          onClick={() => setZoomed((z) => !z)}
          title={zoomed ? 'Chạm để thu nhỏ vừa màn hình' : 'Chạm để phóng to 100%'}
        >
          {children}
        </div>
      </div>
    </div>
  )
}

export function MenuPaper({ data, logoUrl }) {
  const tpl = data.template || {}
  const headColor = { color: `#${tpl.header_color || '000000'}` }
  return (
    <div
      className="ncud-paper ncud-paper-menu"
      style={{
        width: `${tpl.page_width_cm || 21}cm`,
        fontFamily: tpl.body_font || 'Times New Roman',
        fontSize: `${tpl.body_size_pt || 12}pt`,
      }}
    >
      <div className="ncud-menu-head">
        <div>
          <NcudDocLogo logoUrl={logoUrl} imgStyle={{ height: 34 }} />
        </div>
        <div className="ncud-menu-company">
          {(data.company_lines || []).map((l, i) => <div key={i}>{l}</div>)}
        </div>
      </div>
      {(data.dishes || []).map((dish, di) => (
        <div className="ncud-menu-dish" key={di}>
          <div
            className="ncud-menu-dish-title"
            style={{
              fontFamily: tpl.title_font || 'Times New Roman',
              fontSize: `${tpl.title_size_pt || 14}pt`,
              color: `#${tpl.title_color || '000000'}`,
              textAlign: tpl.title_align || 'left',
            }}
          >
            {dish.title}
          </div>
          {(dish.lines || []).map((ln, li) => {
            if (ln.kind === 'cost' || ln.kind === 'label') {
              return <div key={li} className="ncud-menu-line-strong" style={headColor}>{ln.text}</div>
            }
            if (ln.kind === 'note') {
              const idx = String(ln.text).indexOf(':')
              if (idx >= 0) {
                return (
                  <div key={li}>
                    <span className="ncud-menu-line-strong" style={headColor}>{String(ln.text).slice(0, idx + 1)}</span>
                    <span>{String(ln.text).slice(idx + 1)}</span>
                  </div>
                )
              }
              return <div key={li} className="ncud-menu-line-strong" style={headColor}>{ln.text}</div>
            }
            return (
              <div key={li} style={ln.indent ? { marginLeft: '1.27cm' } : undefined}>{ln.text}</div>
            )
          })}
        </div>
      ))}
    </div>
  )
}

export function PurchasePaper({ data, logoUrl }) {
  const items = data.items || []
  const nRows = Math.max(items.length, data.min_rows || 11)
  const rows = Array.from({ length: nRows }, (_, i) => items[i] || '')
  return (
    <div className="ncud-paper ncud-paper-form">
      <table className="ncud-doc-table">
        <colgroup>
          <col style={{ width: '23.9%' }} />
          <col style={{ width: '48.3%' }} />
          <col style={{ width: '27.8%' }} />
        </colgroup>
        <tbody>
          <tr>
            <td className="ncud-doc-center">
              <NcudDocLogo logoUrl={logoUrl} imgStyle={{ width: '3.5cm', maxWidth: '100%' }} />
            </td>
            <td className="ncud-doc-center">
              <div className="ncud-purchase-title">PHIẾU ĐỀ NGHỊ MUA HÀNG</div>
              <div className="ncud-purchase-so">{data.so_line}</div>
            </td>
            <td className="ncud-purchase-maso">
              <NcudMaSoLines lines={data.ma_so_lines} boldLabel />
            </td>
          </tr>
        </tbody>
      </table>

      <p className="ncud-purchase-info">{data.info_line}</p>

      <table className="ncud-doc-table ncud-purchase-items">
        <colgroup>
          <col style={{ width: '5%' }} />
          <col style={{ width: '30%' }} />
          <col style={{ width: '7.2%' }} />
          <col style={{ width: '10.6%' }} />
          <col style={{ width: '8.3%' }} />
          <col style={{ width: '9.4%' }} />
          <col style={{ width: '11.7%' }} />
          <col style={{ width: '17.8%' }} />
        </colgroup>
        <thead>
          <tr>
            <th rowSpan={2}>TT</th>
            <th rowSpan={2}>Tên hàng hóa</th>
            <th rowSpan={2}>ĐVT</th>
            <th colSpan={3}>Số lượng</th>
            <th rowSpan={2}>Sử dụng<br />sau mua<br />(tháng)</th>
            <th rowSpan={2}>Ghi chú</th>
          </tr>
          <tr>
            <th>Tiêu thụ<br />BQ/tháng</th>
            <th>Tồn<br />kho</th>
            <th>Đề nghị<br />mua</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((name, i) => (
            <tr key={i}>
              <td className="ncud-doc-center"><strong>{i + 1}.</strong></td>
              <td>{name}</td>
              <td></td>
              <td></td>
              <td></td>
              <td></td>
              <td></td>
              <td></td>
            </tr>
          ))}
        </tbody>
      </table>

      <p className="ncud-doc-bold-line">Ngày cần/ Ghi chú: {data.ngay_can}</p>
      <p className="ncud-doc-bold-line">Mục đích sử dụng: {data.muc_dich}</p>

      <table className="ncud-doc-sign">
        <tbody>
          <tr>
            {(data.signatures || []).map((s, i) => (
              <td key={i} style={{ width: '25%' }}>
                <div>{s[0]}</div>
                <div className="ncud-doc-sign-title">{s[1]}</div>
              </td>
            ))}
          </tr>
        </tbody>
      </table>
    </div>
  )
}

export function WarehousePaper({ data, logoUrl }) {
  const items = data.items || []
  const nRows = Math.max(items.length, data.min_rows || 5)
  const rows = Array.from({ length: nRows }, (_, i) => items[i] || '')
  const val = (v) => (v && String(v).trim() ? v : NCUD_DOTS)
  const signWidths = ['24.6%', '22.9%', '22.7%', '29.8%']
  return (
    <>
      {/* ----- Sheet "1" ----- */}
      <div className="ncud-paper ncud-paper-warehouse">
        <table className="ncud-doc-table">
          <colgroup>
            <col style={{ width: '24.6%' }} />
            <col style={{ width: '52.5%' }} />
            <col style={{ width: '22.9%' }} />
          </colgroup>
          <tbody>
            <tr>
              <td>
                <NcudDocLogo logoUrl={logoUrl} imgStyle={{ maxHeight: 56, maxWidth: '100%' }} />
              </td>
              <td className="ncud-wh-title">
                <div>PHIẾU YÊU CẦU XUẤT HÀNG KHÔNG THU TIỀN</div>
                <div>Loại hàng:  ☐ Hàng bán    ☐ Hàng mẫu</div>
                <div>(Vui lòng chuyển phiếu này cho Kế toán bán hàng để lên đơn)</div>
              </td>
              <td>
                <NcudMaSoLines lines={data.ma_so_lines} />
              </td>
            </tr>
          </tbody>
        </table>

        <div className="ncud-wh-info">
          <span>Người yêu cầu: {val(data.nguoi)}</span>
          <span>BP Yêu cầu: {val(data.bo_phan)}</span>
        </div>
        <div className="ncud-wh-info-line">Mục đích xuất hàng/ sử dụng: {val(data.muc_dich)}</div>

        <table className="ncud-doc-table ncud-wh-items">
          <colgroup>
            <col style={{ width: '4.7%' }} />
            <col style={{ width: '42.7%' }} />
            <col style={{ width: '10.8%' }} />
            <col style={{ width: '11.9%' }} />
            <col style={{ width: '29.8%' }} />
          </colgroup>
          <thead>
            <tr>
              <th>TT</th>
              <th>Hàng hóa cần xuất</th>
              <th>ĐVT</th>
              <th>SL</th>
              <th>Ghi chú</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((name, i) => (
              <tr key={i}>
                <td className="ncud-doc-center">{i + 1}</td>
                <td>{name}</td>
                <td></td>
                <td></td>
                <td></td>
              </tr>
            ))}
          </tbody>
        </table>

        <div className="ncud-wh-info-line">Người nhận & Địa điểm nhận hàng: {val(data.dia_diem)}</div>
        <div className="ncud-wh-info">
          <span>Ngày cần: {val(data.ngay_can)}</span>
          <span>Yêu cầu khác: …………………………</span>
        </div>

        <table className="ncud-doc-sign ncud-wh-sign">
          <tbody>
            <tr>
              {(data.signatures || []).map((s, i) => (
                <td key={i} style={{ width: signWidths[i] || '25%' }}>
                  <div>{s[0]}</div>
                  <div className="ncud-doc-sign-title">{s[1]}</div>
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>

      {/* ----- Sheet "AM": phân quyền phê duyệt ----- */}
      <div className="ncud-paper ncud-paper-warehouse">
        <table className="ncud-doc-table">
          <colgroup>
            <col style={{ width: '17.2%' }} />
            <col style={{ width: '59.5%' }} />
            <col style={{ width: '23.3%' }} />
          </colgroup>
          <tbody>
            <tr>
              <td>
                <NcudDocLogo logoUrl={logoUrl} imgStyle={{ maxHeight: 54, maxWidth: '100%' }} />
              </td>
              <td className="ncud-am-title">{ncudWithBr(data.am_title)}</td>
              <td>
                <NcudMaSoLines lines={data.am_ma_so_lines} />
              </td>
            </tr>
          </tbody>
        </table>

        <table className="ncud-doc-table ncud-am-items">
          <colgroup>
            <col style={{ width: '3.8%' }} />
            <col style={{ width: '34.9%' }} />
            <col style={{ width: '18.4%' }} />
            <col style={{ width: '19.7%' }} />
            <col style={{ width: '23.3%' }} />
          </colgroup>
          <thead>
            <tr>
              <th>TT</th>
              <th>Mục đích xuất hàng</th>
              <th>Mô tả/ Diễn giải</th>
              <th>Thẩm quyền<br />Phê duyệt</th>
              <th>Ghi chú</th>
            </tr>
          </thead>
          <tbody>
            {(data.am_rows || []).map((r, i) => (
              <tr key={i}>
                <td className="ncud-doc-center">{i + 1}</td>
                <td>{r[0]}</td>
                <td></td>
                <td className="ncud-doc-center">{ncudWithBr(r[1])}</td>
                <td></td>
              </tr>
            ))}
          </tbody>
        </table>

        <div className="ncud-am-footer">
          <div>{(data.am_footer || [])[0]}</div>
          <div className="ncud-am-approve">{(data.am_footer || [])[1]}</div>
        </div>
      </div>
    </>
  )
}

export default function Ncud() {
  /* --- trạng thái chung --- */
  const [msg, setMsg] = useState('')
  const [error, setError] = useState('')
  const [status, setStatus] = useState(null)
  const [config, setConfig] = useState(null)
  const [forbidden, setForbidden] = useState(false)

  /* --- tìm kiếm + chi tiết --- */
  const [query, setQuery] = useState('')
  const [results, setResults] = useState([])
  const [searched, setSearched] = useState(false)
  const [searching, setSearching] = useState(false)
  const [addingId, setAddingId] = useState('')
  /* --- popup xem nhanh khi rê chuột / chạm vào tên món trong kết quả --- */
  const [hover, setHover] = useState(null) // {id, name, rect:{top,left,bottom}, data, loading}
  const hoverCacheRef = useRef({})
  const hoverTimerRef = useRef(null)
  const closeTimerRef = useRef(null)

  /* --- hộp chọn món con trong file nhiều món --- */
  const [dishDlg, setDishDlg] = useState(null) // {baseId, parts, checked}

  /* --- Order --- */
  const [order, setOrder] = useState(loadOrder)
  useEffect(() => {
    try { localStorage.setItem(ORDER_KEY, JSON.stringify(order)) } catch { /* bỏ qua nếu đầy */ }
  }, [order])

  /* --- thông tin phiếu --- */
  const [khach, setKhach] = useState('')
  const [boPhan, setBoPhan] = useState('')
  const [diaDiem, setDiaDiem] = useState('')
  const [mucDich, setMucDich] = useState('')
  const [ngayCan, setNgayCan] = useState('')

  /* --- mẫu Menu + xem trước --- */
  const [templates, setTemplates] = useState([])
  const [templateId, setTemplateId] = useState('')
  const [suggestReason, setSuggestReason] = useState('')
  const [suggesting, setSuggesting] = useState(false)
  const [preview, setPreview] = useState(null)
  const [previewTab, setPreviewTab] = useState('menu')
  const [previewing, setPreviewing] = useState(false)
  const [logoUrl, setLogoUrl] = useState(null) // null: chưa tải, '': không có logo
  const logoTriedRef = useRef(false)

  /* --- tách nguyên liệu --- */
  const [split, setSplit] = useState(null)
  const [splitting, setSplitting] = useState(false)

  /* --- xuất file --- */
  const [exMenu, setExMenu] = useState(true)
  const [exThuMua, setExThuMua] = useState(true)
  const [exXuatKho, setExXuatKho] = useState(true)
  const [exporting, setExporting] = useState(false)

  /* --- cài đặt (modal) --- */
  const [cfgOpen, setCfgOpen] = useState(false)
  const [cBoPhan, setCBoPhan] = useState('')
  const [cDiaDiem, setCDiaDiem] = useState('')
  const [cTuKhoa, setCTuKhoa] = useState('')
  const [cDongNghia, setCDongNghia] = useState('')
  const [savingCfg, setSavingCfg] = useState(false)

  const note = (ok) => { setError(''); setMsg(ok) }
  const fail = (e) => { setMsg(''); setError(apiErrorMessage(e)) }

  /* Đổi Order -> kết quả tách nguyên liệu + xem trước cũ không còn
     khớp, xóa đi để tránh in nhầm số liệu cũ. */
  const changeOrder = (next) => {
    setOrder(next)
    setSplit(null)
    setPreview(null)
  }

  const applyConfig = useCallback((c) => {
    setConfig(c)
    setBoPhan(c.bo_phan || '')
    setDiaDiem(c.dia_diem || '')
    setMucDich(c.muc_dich_gan_nhat || '')
    setNgayCan(c.ngay_can_gan_nhat || '')
    setCBoPhan(c.bo_phan || '')
    setCDiaDiem(c.dia_diem || '')
    setCTuKhoa(c.tu_khoa_hang_cty || '')
    setCDongNghia(c.tu_dong_nghia || '')
  }, [])

  const loadAll = useCallback(async () => {
    const opts = { headers: ncudAuthHeaders() }
    const [s, c, t] = await Promise.allSettled([
      api.get('/ncud/status', opts),
      api.get('/ncud/config', opts),
      api.get('/ncud/templates', opts),
    ])
    if (s.status === 'fulfilled') setStatus(s.value.data)
    else {
      if (s.reason?.response?.status === 403) setForbidden(true)
      setError(apiErrorMessage(s.reason))
    }
    if (c.status === 'fulfilled') applyConfig(c.value.data)
    if (t.status === 'fulfilled') {
      const list = Array.isArray(t.value.data) ? t.value.data : []
      setTemplates(list)
      setTemplateId((prev) => prev || (list[0] ? list[0].id : ''))
    }
  }, [applyConfig])

  useEffect(() => { loadAll() }, [loadAll])

  /* ---------------- Tìm kiếm ---------------- */
  async function doSearch() {
    const q = query.trim()
    if (!q) { setError('Nhập từ khóa món cần tìm trước đã.'); return }
    setSearching(true); setError(''); setMsg('')
    try {
      const r = await api.post('/ncud/search', { tu_khoa: q }, { headers: ncudAuthHeaders() })
      setResults(Array.isArray(r.data) ? r.data : [])
      setSearched(true)
    } catch (e) { fail(e) }
    finally { setSearching(false) }
  }

  /* Rê chuột (hoặc chạm) vào 1 dòng kết quả -> hiện popup nội dung công
     thức ngay tại dòng đó, không cần nút Xem. Nội dung được cache theo
     id nên rê lại là hiện tức thì. */
  async function loadHoverDetail(r) {
    const cached = hoverCacheRef.current[String(r.id)]
    if (cached) {
      setHover((h) => (h && h.id === String(r.id) ? { ...h, data: cached, loading: false } : h))
      return
    }
    try {
      const res = await api.get(`/ncud/recipes/${encodeURIComponent(r.id)}`, { headers: ncudAuthHeaders() })
      hoverCacheRef.current[String(r.id)] = res.data
      setHover((h) => (h && h.id === String(r.id) ? { ...h, data: res.data, loading: false } : h))
    } catch (e) {
      setHover((h) => (h && h.id === String(r.id) ? { ...h, loading: false } : h))
      fail(e)
    }
  }

  function showHover(r, el) {
    if (closeTimerRef.current) { clearTimeout(closeTimerRef.current); closeTimerRef.current = null }
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current)
    hoverTimerRef.current = setTimeout(() => {
      const rect = el.getBoundingClientRect()
      setHover({
        id: String(r.id),
        name: r.display_name,
        recipe: r,
        rect: { top: rect.top, left: rect.left, bottom: rect.bottom },
        data: hoverCacheRef.current[String(r.id)] || null,
        loading: !hoverCacheRef.current[String(r.id)],
      })
      loadHoverDetail(r)
    }, 250)
  }

  function scheduleHideHover() {
    if (hoverTimerRef.current) { clearTimeout(hoverTimerRef.current); hoverTimerRef.current = null }
    if (closeTimerRef.current) clearTimeout(closeTimerRef.current)
    closeTimerRef.current = setTimeout(() => setHover(null), 180)
  }

  function keepHover() {
    if (closeTimerRef.current) { clearTimeout(closeTimerRef.current); closeTimerRef.current = null }
  }

  /* Chạm/click vào tên món (màn hình cảm ứng không có hover): bật/tắt popup. */
  function toggleHover(r, el) {
    if (hover && hover.id === String(r.id)) { setHover(null); return }
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current)
    const rect = el.getBoundingClientRect()
    setHover({
      id: String(r.id),
      name: r.display_name,
      recipe: r,
      rect: { top: rect.top, left: rect.left, bottom: rect.bottom },
      data: hoverCacheRef.current[String(r.id)] || null,
      loading: !hoverCacheRef.current[String(r.id)],
    })
    loadHoverDetail(r)
  }

  /* Thêm 1 công thức vào Order: hỏi máy chủ tách món trước.
     - Tách được > 1 món con: mở hộp chọn món con.
     - Đúng 1 phần: thêm phần đó (id giữ id gốc như bản gốc).
     - Không tách được (0 phần): thêm cả file bằng nội dung chi tiết. */
  async function addToOrder(r) {
    setAddingId(String(r.id)); setError(''); setMsg('')
    try {
      const res = await api.post('/ncud/split', { id: r.id }, { headers: ncudAuthHeaders() })
      const parts = res.data
      if (Array.isArray(parts) && parts.length > 1) {
        setDishDlg({ baseId: r.id, parts, checked: parts.map(() => true) })
        return
      }
      if (Array.isArray(parts) && parts.length === 1) {
        changeOrder([...order, { id: String(r.id), name: parts[0].title || r.display_name, text: parts[0].text || '' }])
        note(`Đã thêm “${parts[0].title || r.display_name}” vào Order.`)
        return
      }
      const d = await api.get(`/ncud/recipes/${encodeURIComponent(r.id)}`, { headers: ncudAuthHeaders() })
      const det = d.data
      changeOrder([...order, { id: String(r.id), name: det.display_name || det.name, text: det.text || '' }])
      note(`Đã thêm “${det.display_name || det.name}” vào Order.`)
    } catch (e) { fail(e) }
    finally { setAddingId('') }
  }

  function addDishesFromDialog(all) {
    if (!dishDlg) return
    const picked = dishDlg.parts
      .map((p, i) => ({ p, i }))
      .filter(({ i }) => all || dishDlg.checked[i])
    if (!picked.length) { setError('Chưa tick chọn món nào trong file.'); return }
    const items = picked.map(({ p, i }) => ({
      id: `${dishDlg.baseId}#${i}`,
      name: p.title || `Món ${i + 1}`,
      text: p.text || '',
    }))
    changeOrder([...order, ...items])
    setDishDlg(null)
    note(`Đã thêm ${items.length} món vào Order.`)
  }

  /* ---------------- Order ---------------- */
  function moveOrder(i, dir) {
    const j = i + dir
    if (j < 0 || j >= order.length) return
    const next = [...order]
    const tmp = next[i]; next[i] = next[j]; next[j] = tmp
    changeOrder(next)
  }

  function removeOrder(i) {
    const removed = order[i]
    changeOrder(order.filter((_, k) => k !== i))
    if (removed) note(`Đã xóa “${removed.name}” khỏi Order.`)
  }

  function clearOrder() {
    if (!order.length) return
    changeOrder([])
    note('Đã xóa toàn bộ Order.')
  }

  /* ---------------- Tách nguyên liệu KT/TM ---------------- */
  async function doSplitIngredients() {
    if (!order.length) { setError('Order đang trống — thêm món trước khi tách nguyên liệu.'); return }
    setSplitting(true); setError(''); setMsg('')
    try {
      const r = await api.post('/ncud/split-ingredients', { order }, { headers: ncudAuthHeaders() })
      setSplit(r.data)
    } catch (e) { fail(e) }
    finally { setSplitting(false) }
  }

  /* ---------------- Mẫu Menu + xem trước ---------------- */
  /* Logo cho bản xem trước dạng tờ giấy — tải 1 lần ở lần xem trước
     đầu tiên; lỗi/không có file thì logoUrl = '' và các tờ giấy tự in
     chữ GOLDEN FARM thay ảnh (giống file xuất khi thiếu logo). */
  async function ensureLogo() {
    if (logoTriedRef.current) return
    logoTriedRef.current = true
    try {
      const r = await api.get('/ncud/logo', { headers: ncudAuthHeaders(), responseType: 'blob' })
      setLogoUrl(URL.createObjectURL(r.data))
    } catch {
      setLogoUrl('')
    }
  }

  async function doPreview(tplId) {
    if (!order.length) { setError('Order đang trống — thêm món trước khi xem trước.'); return }
    setPreviewing(true); setError(''); setMsg('')
    ensureLogo()
    try {
      const r = await api.post('/ncud/preview', {
        order,
        template_id: tplId !== undefined ? tplId : templateId,
        bo_phan: boPhan.trim(),
        dia_diem: diaDiem.trim(),
        muc_dich: mucDich.trim(),
        ngay_can: ngayCan.trim(),
      }, { headers: ncudAuthHeaders() })
      setPreview(r.data)
    } catch (e) { fail(e) }
    finally { setPreviewing(false) }
  }

  /* PDF của phiếu đang xem (server convert ngầm qua OnlyOffice):
     'print' -> mở PDF ở tab mới để in ra máy in LAN; 'download' -> tải về. */
  const [pdfBusy, setPdfBusy] = useState('')
  async function doPdf(mode) {
    if (!order.length) { setError('Order đang trống — thêm món trước khi tạo PDF.'); return }
    setPdfBusy(mode); setError(''); setMsg('')
    let win = null
    if (mode === 'print') win = window.open('', '_blank')
    try {
      const r = await api.post('/ncud/pdf', {
        order,
        loai: previewTab,
        template_id: templateId,
        bo_phan: boPhan.trim(),
        dia_diem: diaDiem.trim(),
        muc_dich: mucDich.trim(),
        ngay_can: ngayCan.trim(),
      }, { headers: ncudAuthHeaders(), responseType: 'blob' })
      const url = URL.createObjectURL(r.data)
      if (mode === 'print') {
        if (win) win.location = url
        else window.open(url, '_blank')
        setTimeout(() => URL.revokeObjectURL(url), 60000)
      } else {
        const name = previewTab === 'menu' ? 'Menu.pdf'
          : previewTab === 'thumua' ? 'PhieuMuaHang.pdf' : 'PhieuXuatKho.pdf'
        const a = document.createElement('a')
        a.href = url; a.download = name; a.click()
        setTimeout(() => URL.revokeObjectURL(url), 4000)
        note('Đã tải file PDF.')
      }
    } catch (e) { if (win) win.close(); fail(e) }
    finally { setPdfBusy('') }
  }

  /* Chia sẻ link: nội bộ cho user/phòng ban (mở link phải đăng nhập) +
     công khai cho khách hàng (không đăng nhập, chỉ Menu, hạn 30 ngày). */
  const [shareOpen, setShareOpen] = useState(false)
  const [shareKind, setShareKind] = useState('menu')
  const [shareAudience, setShareAudience] = useState('internal')
  const [shareBusy, setShareBusy] = useState(false)
  const [shareLink, setShareLink] = useState('')
  const [myShares, setMyShares] = useState([])
  const kindLabel = (k) => (k === 'menu' ? 'Menu' : k === 'thumua' ? 'Phiếu mua hàng' : 'Phiếu xuất kho')
  async function loadMyShares() {
    try {
      const r = await api.get('/ncud/shares', { headers: ncudAuthHeaders() })
      setMyShares(Array.isArray(r.data) ? r.data : [])
    } catch { /* danh sách link là phụ — lỗi thì bỏ qua */ }
  }
  function openShare() {
    if (!order.length) { setError('Order đang trống — thêm món trước khi chia sẻ.'); return }
    setShareKind(previewTab); setShareAudience('internal'); setShareLink('')
    setShareOpen(true); loadMyShares()
  }
  async function createShare() {
    setShareBusy(true); setError('')
    try {
      const r = await api.post('/ncud/shares', {
        kind: shareKind, audience: shareAudience,
        payload: {
          order, template_id: templateId, khach: khach.trim(),
          bo_phan: boPhan.trim(), dia_diem: diaDiem.trim(),
          muc_dich: mucDich.trim(), ngay_can: ngayCan.trim(),
        },
      }, { headers: ncudAuthHeaders() })
      setShareLink((getServerOrigin() || window.location.origin) + r.data.path)
      loadMyShares()
    } catch (e) { fail(e) }
    finally { setShareBusy(false) }
  }
  async function copyShareLink() {
    try { await navigator.clipboard.writeText(shareLink); note('Đã sao chép link chia sẻ.') }
    catch { setError('Không sao chép tự động được — hãy bôi đen link và copy tay.') }
  }
  async function revokeShare(t) {
    try { await api.delete(`/ncud/shares/${t}`, { headers: ncudAuthHeaders() }); loadMyShares() }
    catch (e) { fail(e) }
  }

  async function doSuggest() {
    if (!order.length) { setError('Thêm món vào Order trước rồi mới đề xuất mẫu.'); return }
    setSuggesting(true); setError(''); setMsg('')
    try {
      const r = await api.post('/ncud/suggest', { order, khach: khach.trim() }, { headers: ncudAuthHeaders() })
      if (r.data && r.data.template_id) {
        setTemplateId(r.data.template_id)
        setSuggestReason(r.data.reason || '')
        note('Đã áp dụng mẫu được đề xuất — xem lại ở phần Xem trước.')
        await doPreview(r.data.template_id)
      }
    } catch (e) { fail(e) }
    finally { setSuggesting(false) }
  }

  /* ---------------- Xuất file ---------------- */
  async function doExport() {
    if (!order.length) { setError('Order đang trống — thêm món trước khi xuất file.'); return }
    if (!exMenu && !exThuMua && !exXuatKho) { setError('Hãy tick ít nhất 1 file muốn xuất.'); return }
    setExporting(true); setError(''); setMsg('')
    try {
      const r = await api.post('/ncud/export', {
        order,
        menu: exMenu,
        thumua: exThuMua,
        xuatkho: exXuatKho,
        template_id: templateId,
        khach: khach.trim(),
        bo_phan: boPhan.trim(),
        dia_diem: diaDiem.trim(),
        muc_dich: mucDich.trim(),
        ngay_can: ngayCan.trim(),
      }, { headers: ncudAuthHeaders(), responseType: 'blob' })

      let filename = ''
      const cd = r.headers?.['content-disposition'] || ''
      const m = /filename="?([^";]+)"?/i.exec(cd)
      if (m) filename = m[1]
      if (!filename) {
        const d = new Date()
        const p = (n) => String(n).padStart(2, '0')
        filename = `TroLyNCUD_${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}.zip`
      }
      const url = URL.createObjectURL(r.data)
      const a = document.createElement('a')
      a.href = url
      a.download = filename
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 4000)
      note('Đã xuất file ZIP — kiểm tra thư mục tải xuống của trình duyệt.')
    } catch (e) {
      setMsg('')
      setError(await blobErrorMessage(e))
    } finally { setExporting(false) }
  }

  /* ---------------- Cài đặt ---------------- */
  async function saveConfig() {
    setSavingCfg(true); setError(''); setMsg('')
    try {
      await api.post('/ncud/config', {
        bo_phan: cBoPhan.trim(),
        dia_diem: cDiaDiem.trim(),
        tu_khoa_hang_cty: cTuKhoa.trim(),
        tu_dong_nghia: cDongNghia,
      }, { headers: ncudAuthHeaders() })
      const c = await api.get('/ncud/config', { headers: ncudAuthHeaders() })
      applyConfig(c.data)
      setCfgOpen(false)
      note('Đã lưu cài đặt NCUD.')
    } catch (e) { fail(e) }
    finally { setSavingCfg(false) }
  }

  if (forbidden) {
    return (
      <div className="ncud-page">
        <div className="ncud-card">
          <h2 className="ncud-card-title"><FlaskConical size={20} /> Trợ lý công thức NCUD</h2>
          <p className="ncud-muted">
            Module này chỉ dành cho phòng {NCUD_DEPT} và quản trị viên.
            Tài khoản của bạn không thuộc phòng này nên không xem được nội dung.
          </p>
        </div>
      </div>
    )
  }

  const previewText = preview ? (preview[previewTab] || '') : ''
  const statusChip = status
    ? `${Number(status.total_recipes || 0).toLocaleString('vi-VN')} công thức • Đồng bộ ${status.last_sync || 'Chưa đồng bộ'}`
    : 'Đang tải…'

  return (
    <div className="ncud-page">
      {/* ----- Thanh công cụ (chỉ còn nút, tiêu đề + trạng thái đã chuyển vào Cài đặt) ----- */}
      <div className="ncud-topbar">
        <div className="ncud-topbar-right">
          <button className="ncud-icon-btn" onClick={loadAll} title="Làm mới">
            <RefreshCw size={16} />
          </button>
          <button className="ncud-btn" onClick={() => setCfgOpen(true)}>
            <Settings size={16} /> Cài đặt
          </button>
        </div>
      </div>

      {msg && <div className="ncud-alert ncud-alert-ok">{msg}</div>}
      {error && <div className="ncud-alert ncud-alert-err">{error}</div>}

      {/* ----- Khu làm việc: Tìm món | Order ----- */}
      <div className="ncud-workspace">
        <section className="ncud-card ncud-search-card">
          <h2 className="ncud-card-title"><Search size={18} /> Tìm món</h2>
          <div className="ncud-search-row">
            <input
              className="ncud-input"
              value={query}
              placeholder="Vd: trà đào, cà phê — cách nhau bằng dấu phẩy, không cần gõ dấu"
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') doSearch() }}
            />
            <button className="ncud-btn ncud-btn-primary" disabled={searching} onClick={doSearch}>
              {searching ? <><Loader2 size={16} className="ncud-spin" /> Đang tìm…</> : <><Search size={16} /> Tìm</>}
            </button>
          </div>
          {searched && (
            <p className="ncud-muted ncud-count">
              {results.length ? `${results.length} món` : 'Không tìm thấy món nào.'}
            </p>
          )}
          {results.length > 0 && (
            <div className="ncud-results" onScroll={() => setHover(null)}>
              {results.map((r) => (
                <div
                  className={`ncud-result-row${hover && hover.id === String(r.id) ? ' ncud-result-active' : ''}`}
                  key={String(r.id)}
                  onMouseEnter={(e) => showHover(r, e.currentTarget)}
                  onMouseLeave={scheduleHideHover}
                >
                  <span
                    className="ncud-result-name"
                    onClick={(e) => toggleHover(r, e.currentTarget.parentElement)}
                  >
                    {r.display_name}
                  </span>
                </div>
              ))}
            </div>
          )}
          {hover && (
            <div
              className="ncud-hoverpop"
              style={(() => {
                const W = Math.min(580, window.innerWidth * 0.97)
                const left = Math.max(4, Math.min(hover.rect.left, window.innerWidth - W - 4))
                const spaceBelow = window.innerHeight - hover.rect.bottom
                const maxH = Math.round(window.innerHeight * 0.74)
                const placeAbove = spaceBelow < 340 && hover.rect.top > spaceBelow
                return placeAbove
                  ? { left, width: W, bottom: window.innerHeight - hover.rect.top + 6, maxHeight: Math.min(maxH, hover.rect.top - 12) }
                  : { left, width: W, top: hover.rect.bottom + 6, maxHeight: Math.min(maxH, spaceBelow - 12) }
              })()}
              onMouseEnter={keepHover}
              onMouseLeave={scheduleHideHover}
            >
              <div className="ncud-hoverpop-head">
                <span>{hover.data ? (hover.data.display_name || hover.data.name) : hover.name}</span>
                <button className="ncud-icon-btn" onClick={() => setHover(null)} aria-label="Đóng">
                  <X size={14} />
                </button>
              </div>
              {hover.loading ? (
                <p className="ncud-muted ncud-hoverpop-loading">
                  <Loader2 size={14} className="ncud-spin" /> Đang tải công thức…
                </p>
              ) : (
                <pre className="ncud-hoverpop-body">{hover.data ? (hover.data.text || 'Công thức này chưa có nội dung.') : 'Không tải được nội dung.'}</pre>
              )}
              <div className="ncud-hoverpop-foot">
                <button
                  className="ncud-btn ncud-btn-primary ncud-hoverpop-add"
                  disabled={addingId === hover.id}
                  onClick={() => { const r = hover.recipe; setHover(null); addToOrder(r) }}
                >
                  <Plus size={16} /> {addingId === hover.id ? 'Đang thêm…' : 'Thêm vào Order'}
                </button>
              </div>
            </div>
          )}
        </section>

        <aside className="ncud-card ncud-order-card">
          <div className="ncud-order-head">
            <h2 className="ncud-card-title">
              Order <span className="ncud-badge">{order.length}</span>
            </h2>
            <button className="ncud-btn ncud-btn-sm" disabled={!order.length} onClick={clearOrder}>
              <Trash2 size={14} /> Xóa tất cả
            </button>
          </div>
          {order.length > 0 ? (
            <div className="ncud-order-list">
              {order.map((o, i) => (
                <div className="ncud-order-row" key={o.id + '-' + i}>
                  <span className="ncud-order-idx">{i + 1}</span>
                  <span className="ncud-order-name">{o.name}</span>
                  <div className="ncud-row-actions">
                    <button className="ncud-icon-btn" title="Đưa lên trên" onClick={() => moveOrder(i, -1)}><ArrowUp size={15} /></button>
                    <button className="ncud-icon-btn" title="Đưa xuống dưới" onClick={() => moveOrder(i, 1)}><ArrowDown size={15} /></button>
                    <button className="ncud-icon-btn ncud-icon-btn-danger" title="Xóa món" onClick={() => removeOrder(i)}><X size={15} /></button>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="ncud-muted">Chưa có món nào — tìm và thêm món ở cột trái.</p>
          )}
        </aside>
      </div>

      {/* ----- Thông tin phiếu ----- */}
      <div className="ncud-card">
        <h2 className="ncud-card-title">Thông tin phiếu</h2>
        <div className="ncud-form-grid">
          <div className="ncud-field">
            <label>Người đề nghị</label>
            <div className="ncud-readonly">{config ? (config.nguoi_de_nghi || '—') : '—'}</div>
          </div>
          <div className="ncud-field">
            <label>Bộ phận</label>
            <input className="ncud-input" value={boPhan} onChange={(e) => setBoPhan(e.target.value)} placeholder="Vd: NCUD" />
          </div>
          <div className="ncud-field">
            <label>Địa điểm nhận hàng</label>
            <input className="ncud-input" value={diaDiem} onChange={(e) => setDiaDiem(e.target.value)} placeholder="Vd: VP / kho" />
          </div>
          <div className="ncud-field">
            <label>Khách / sự kiện</label>
            <input className="ncud-input" value={khach} onChange={(e) => setKhach(e.target.value)} placeholder="Vd: Hội chợ Cà phê 2027" />
          </div>
          <div className="ncud-field">
            <label>Mục đích sử dụng</label>
            <input className="ncud-input" value={mucDich} onChange={(e) => setMucDich(e.target.value)} placeholder="Vd: Demo 1-1 khách food ngày 4,5/12/2026" />
          </div>
          <div className="ncud-field">
            <label>Ngày cần / ghi chú</label>
            <input className="ncud-input" value={ngayCan} onChange={(e) => setNgayCan(e.target.value)} placeholder="Vd: 20/12/2026" />
          </div>
        </div>
      </div>

      {/* ----- Thanh thao tác (dính đáy) ----- */}
      <div className="ncud-actionbar">
        <div className="ncud-checks">
          <label><input type="checkbox" checked={exMenu} onChange={(e) => setExMenu(e.target.checked)} /> Menu</label>
          <label><input type="checkbox" checked={exThuMua} onChange={(e) => setExThuMua(e.target.checked)} /> Phiếu mua hàng</label>
          <label><input type="checkbox" checked={exXuatKho} onChange={(e) => setExXuatKho(e.target.checked)} /> Phiếu xuất kho</label>
        </div>
        <div className="ncud-actionbar-template">
          <select className="ncud-input ncud-template-select" value={templateId} onChange={(e) => setTemplateId(e.target.value)} title="Mẫu Menu">
            {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
          <button className="ncud-btn ncud-btn-sm" disabled={suggesting || !order.length} onClick={doSuggest}>
            {suggesting ? <><Loader2 size={14} className="ncud-spin" /> Đang gợi ý…</> : <><Sparkles size={14} /> Gợi ý</>}
          </button>
        </div>
        <div className="ncud-actionbar-actions">
          <button className="ncud-btn" disabled={splitting || !order.length} onClick={doSplitIngredients}>
            {splitting ? <><Loader2 size={16} className="ncud-spin" /> Đang tách…</> : 'Tách KT/TM'}
          </button>
          <button className="ncud-btn" disabled={previewing || !order.length} onClick={() => doPreview()}>
            {previewing ? <><Loader2 size={16} className="ncud-spin" /> Đang tạo…</> : <><Eye size={16} /> Xem trước</>}
          </button>
          <button className="ncud-btn ncud-btn-export" disabled={exporting || !order.length} onClick={doExport}>
            {exporting ? <><Loader2 size={16} className="ncud-spin" /> Đang xuất…</> : <><Download size={16} /> Xuất file</>}
          </button>
        </div>
      </div>
      {suggestReason && <p className="ncud-muted ncud-suggest-note">✨ {suggestReason}</p>}

      {/* ----- Kết quả tách KT / TM ----- */}
      {split && (
        <div className="ncud-card">
          <h2 className="ncud-card-title">Nguyên liệu KT / TM</h2>
          <div className="ncud-two-col">
            <div>
              <p className="ncud-col-title">Hàng công ty (KT) <span className="ncud-badge">{split.kt.length}</span></p>
              {split.kt.length ? (
                <ol className="ncud-ing">{split.kt.map((s, i) => <li key={i}>{s}</li>)}</ol>
              ) : <p className="ncud-muted">Không có.</p>}
            </div>
            <div>
              <p className="ncud-col-title">Mua ngoài (TM) <span className="ncud-badge">{split.tm.length}</span></p>
              {split.tm.length ? (
                <ol className="ncud-ing">{split.tm.map((s, i) => <li key={i}>{s}</li>)}</ol>
              ) : <p className="ncud-muted">Không có.</p>}
            </div>
          </div>
        </div>
      )}

      {/* ----- Xem trước ----- */}
      {preview && (
        <div className="ncud-card">
          <h2 className="ncud-card-title">Xem trước</h2>
          <div className="ncud-tabs">
            <button className={'ncud-btn' + (previewTab === 'menu' ? ' ncud-btn-primary' : '')} onClick={() => setPreviewTab('menu')}>Menu</button>
            <button className={'ncud-btn' + (previewTab === 'thumua' ? ' ncud-btn-primary' : '')} onClick={() => setPreviewTab('thumua')}>Phiếu mua hàng</button>
            <button className={'ncud-btn' + (previewTab === 'xuatkho' ? ' ncud-btn-primary' : '')} onClick={() => setPreviewTab('xuatkho')}>Phiếu xuất kho</button>
            <span className="ncud-tabs-spacer" />
            <button className="ncud-btn" disabled={!!pdfBusy} onClick={() => doPdf('print')}>
              {pdfBusy === 'print' ? <><Loader2 size={16} className="ncud-spin" /> Đang tạo PDF…</> : <><Printer size={16} /> In PDF</>}
            </button>
            <button className="ncud-btn" disabled={!!pdfBusy} onClick={() => doPdf('download')}>
              {pdfBusy === 'download' ? <><Loader2 size={16} className="ncud-spin" /> Đang tạo PDF…</> : <><FileDown size={16} /> Tải PDF</>}
            </button>
            <button className="ncud-btn" onClick={openShare}>
              <Share2 size={16} /> Chia sẻ
            </button>
          </div>
          {preview.structured ? (
            <>
              <p className="ncud-muted" style={{ marginTop: 0 }}>
                Phiếu đúng khổ A4, thu nhỏ vừa màn hình — chạm vào phiếu để phóng to xem rõ.
              </p>
              {previewTab === 'menu' ? (
                <PaperFit key="menu">
                  <MenuPaper data={preview.structured.menu} logoUrl={logoUrl} />
                </PaperFit>
              ) : previewTab === 'thumua' ? (
                <PaperFit key="thumua">
                  <PurchasePaper data={preview.structured.thumua} logoUrl={logoUrl} />
                </PaperFit>
              ) : (
                <PaperFit key="xuatkho">
                  <div className="ncud-paper-stack">
                    <WarehousePaper data={preview.structured.xuatkho} logoUrl={logoUrl} />
                  </div>
                </PaperFit>
              )}
            </>
          ) : (
            <pre className="ncud-preview">{previewText}</pre>
          )}
        </div>
      )}

      {/* ----- Modal: Chia sẻ link ----- */}
      {shareOpen && (
        <div className="ncud-modal-overlay" onClick={(e) => { if (e.target === e.currentTarget) setShareOpen(false) }}>
          <div className="ncud-modal-card">
            <h2><Share2 size={18} /> Chia sẻ phiếu</h2>
            <div className="ncud-field">
              <label>Loại phiếu</label>
              <div style={{ display: 'flex', gap: '.4rem', flexWrap: 'wrap' }}>
                {[['menu', 'Menu'], ['thumua', 'Phiếu mua hàng'], ['xuatkho', 'Phiếu xuất kho']].map(([k, lb]) => (
                  <button key={k} className={'ncud-btn' + (shareKind === k ? ' ncud-btn-primary' : '')}
                    disabled={shareAudience === 'public' && k !== 'menu'}
                    onClick={() => setShareKind(k)}>{lb}</button>
                ))}
              </div>
            </div>
            <div className="ncud-field">
              <label>Đối tượng xem</label>
              <div style={{ display: 'flex', gap: '.4rem', flexWrap: 'wrap' }}>
                <button className={'ncud-btn' + (shareAudience === 'internal' ? ' ncud-btn-primary' : '')}
                  onClick={() => setShareAudience('internal')}>Nội bộ — user / phòng ban</button>
                <button className={'ncud-btn' + (shareAudience === 'public' ? ' ncud-btn-primary' : '')}
                  onClick={() => { setShareAudience('public'); setShareKind('menu') }}>Công khai — khách hàng</button>
              </div>
              <p className="ncud-muted" style={{ margin: '.35rem 0 0' }}>
                {shareAudience === 'internal'
                  ? 'Người nhận mở link phải đăng nhập web nội bộ — mọi user/phòng ban đều xem được. Link không hết hạn, thu hồi được.'
                  : 'Ai có link cũng xem được, không cần đăng nhập — chỉ dùng cho Menu. Link hết hạn sau 30 ngày, thu hồi được.'}
              </p>
            </div>
            {shareLink ? (
              <div className="ncud-field">
                <label>Link chia sẻ</label>
                <div style={{ display: 'flex', gap: '.4rem' }}>
                  <input readOnly value={shareLink} onFocus={(e) => e.target.select()}
                    style={{ flex: 1, minWidth: 0, padding: '.45rem .6rem', border: '1px solid #cbd5e1', borderRadius: 8 }} />
                  <button className="ncud-btn ncud-btn-primary" onClick={copyShareLink}><Copy size={15} /> Sao chép</button>
                </div>
              </div>
            ) : (
              <button className="ncud-btn ncud-btn-primary" disabled={shareBusy} onClick={createShare}>
                {shareBusy ? <><Loader2 size={16} className="ncud-spin" /> Đang tạo…</> : <><Link2 size={16} /> Tạo link chia sẻ</>}
              </button>
            )}
            {myShares.length > 0 && (
              <div style={{ marginTop: '1rem' }}>
                <label style={{ fontWeight: 600, fontSize: '.85rem' }}>Link đã tạo</label>
                {myShares.map((s) => (
                  <div key={s.token} style={{ display: 'flex', gap: '.5rem', alignItems: 'center', padding: '.4rem 0', borderTop: '1px solid #e2e8f0', fontSize: '.85rem', flexWrap: 'wrap' }}>
                    <span style={{ flex: 1, minWidth: 180 }}>
                      <b>{kindLabel(s.kind)}</b> • {s.audience === 'public' ? 'Công khai' : 'Nội bộ'} • {s.first_dish || '—'}{s.dish_count > 1 ? ` (+${s.dish_count - 1} món)` : ''}
                      <br />
                      <span className="ncud-muted">{s.created_at}{s.expires_at ? ` • Hết hạn ${String(s.expires_at).slice(0, 10)}` : ''}{s.revoked ? ' • ĐÃ THU HỒI' : ''}</span>
                    </span>
                    {!s.revoked && (
                      <>
                        <a className="ncud-btn" href={(getServerOrigin() || window.location.origin) + s.path} target="_blank" rel="noreferrer">Mở</a>
                        <button className="ncud-btn" onClick={() => revokeShare(s.token)}>Thu hồi</button>
                      </>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ----- Modal: Cài đặt ----- */}
      {cfgOpen && (
        <div className="ncud-modal-overlay" onClick={(e) => { if (e.target === e.currentTarget) setCfgOpen(false) }}>
          <div className="ncud-modal-card">
            <h2><Settings size={18} /> Cài đặt NCUD</h2>
            <p className="ncud-muted" style={{ marginTop: 0 }}>📚 {statusChip}</p>
            <div className="ncud-form-grid">
              <div className="ncud-field">
                <label>Người đề nghị</label>
                <div className="ncud-readonly">{config ? (config.nguoi_de_nghi || '—') : '—'}</div>
              </div>
              <div className="ncud-field">
                <label>Bộ phận</label>
                <input className="ncud-input" value={cBoPhan} onChange={(e) => setCBoPhan(e.target.value)} placeholder="Vd: NCUD" />
              </div>
              <div className="ncud-field">
                <label>Địa điểm nhận hàng</label>
                <input className="ncud-input" value={cDiaDiem} onChange={(e) => setCDiaDiem(e.target.value)} placeholder="Vd: VP" />
              </div>
              <div className="ncud-field">
                <label>Từ khóa hàng công ty (cách nhau bằng dấu phẩy)</label>
                <input className="ncud-input" value={cTuKhoa} onChange={(e) => setCTuKhoa(e.target.value)} placeholder="siro, syrup, mứt, puree, …" />
              </div>
            </div>
            <div className="ncud-field" style={{ marginTop: 10 }}>
              <label>Từ đồng nghĩa nguyên liệu (mỗi dòng: tên khác =&gt; tên chuẩn)</label>
              <textarea className="ncud-input" rows={6} value={cDongNghia} onChange={(e) => setCDongNghia(e.target.value)} placeholder={'syrup => siro\nsirô => siro'} />
            </div>
            <div className="ncud-modal-actions">
              <button className="ncud-btn" onClick={() => setCfgOpen(false)}>Đóng</button>
              <button className="ncud-btn ncud-btn-primary" disabled={savingCfg} onClick={saveConfig}>
                {savingCfg ? <><Loader2 size={16} className="ncud-spin" /> Đang lưu…</> : 'Lưu cài đặt'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ----- Modal: chọn món con trong file nhiều món ----- */}
      {dishDlg && (
        <div className="ncud-modal-overlay" onClick={(e) => { if (e.target === e.currentTarget) setDishDlg(null) }}>
          <div className="ncud-modal-card">
            <h2>Chọn món trong file</h2>
            <p className="ncud-muted">File này có {dishDlg.parts.length} món — tick chọn món muốn thêm vào Order (mặc định chọn tất cả).</p>
            <div className="ncud-dish-list">
              {dishDlg.parts.map((p, i) => (
                <label key={i}>
                  <input
                    type="checkbox"
                    checked={dishDlg.checked[i]}
                    onChange={(e) => {
                      const next = [...dishDlg.checked]
                      next[i] = e.target.checked
                      setDishDlg({ ...dishDlg, checked: next })
                    }}
                  />
                  <span>{p.title || `Món ${i + 1}`}</span>
                </label>
              ))}
            </div>
            <div className="ncud-modal-actions">
              <button className="ncud-btn" onClick={() => setDishDlg(null)}>Đóng</button>
              <button className="ncud-btn" onClick={() => addDishesFromDialog(true)}>Thêm cả file</button>
              <button className="ncud-btn ncud-btn-primary" onClick={() => addDishesFromDialog(false)}>Thêm món đã chọn</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
