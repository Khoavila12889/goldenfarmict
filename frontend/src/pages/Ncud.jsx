import React, { useCallback, useEffect, useRef, useState } from 'react'
import { formatVnDatesInText } from '../utils/date'
import {
  Search, Eye, Plus, X, Upload, ArrowUp, ArrowDown, Trash2,
  Sparkles, Download, RefreshCw, Settings,
  FlaskConical, Loader2, Share2, Copy, Link2, HelpCircle,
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
  const previewRef = useRef(null)
  const splitRef = useRef(null)
  // Trên điện thoại, thẻ Xem trước / Tách KT-TM nằm dưới thanh thao tác
  // dính đáy — bấm nút mà không cuộn tới thì tưởng nút không chạy.
  useEffect(() => {
    if (preview && previewRef.current) {
      previewRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }
  }, [preview])
  const [previewTab, setPreviewTab] = useState('menu')
  const [previewing, setPreviewing] = useState(false)
  const [logoUrl, setLogoUrl] = useState(null) // null: chưa tải, '': không có logo
  const logoTriedRef = useRef(false)

  /* --- tách nguyên liệu --- */
  const [split, setSplit] = useState(null)
  const [splitting, setSplitting] = useState(false)
  useEffect(() => {
    if (split && splitRef.current) {
      splitRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }
  }, [split])

  /* --- xuất file --- */
  const [exMenu, setExMenu] = useState(true)
  const [exThuMua, setExThuMua] = useState(true)
  const [exXuatKho, setExXuatKho] = useState(true)
  const [exporting, setExporting] = useState(false)
  const [sharing, setSharing] = useState(false)
  const [preparedShare, setPreparedShare] = useState('')
  const [copyingId, setCopyingId] = useState('')

  /* --- cài đặt (modal) --- */
  const [cfgOpen, setCfgOpen] = useState(false)
  const [cBoPhan, setCBoPhan] = useState('')
  const [cDiaDiem, setCDiaDiem] = useState('')
  const [cTuKhoa, setCTuKhoa] = useState('')
  const [cDongNghia, setCDongNghia] = useState('')
  const [savingCfg, setSavingCfg] = useState(false)
  /* --- Settings báo cáo công việc: link sheet theo năm + quyền xem tổng --- */
  const [wrSheetYear, setWrSheetYear] = useState(() => new Date().getFullYear() + 1)
  const [wrSheetUrl, setWrSheetUrl] = useState('')
  const [wrViewCodes, setWrViewCodes] = useState('')
  const [wrBusy, setWrBusy] = useState('')
  const [wrMsg, setWrMsg] = useState('')
  const [wrErr, setWrErr] = useState('')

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
    if (c.work_report) {
      setWrViewCodes((c.work_report.view_all_codes || []).join(', '))
      setWrSheetYear((c.work_report.current_year || new Date().getFullYear()) + 1)
    }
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

  /* Sao chép công thức dạng chữ sạch (máy chủ định dạng: bỏ tab, chuẩn
     Unicode) để dán thẳng vào Zalo/WhatsApp không vỡ font/lệch cột. */
  async function copyRecipe(r) {
    setCopyingId(String(r.id)); setError(''); setMsg('')
    try {
      const res = await api.get(
        `/ncud/recipes/${encodeURIComponent(r.id)}/copy-text`,
        { headers: ncudAuthHeaders() },
      )
      const text = res.data?.text || ''
      if (!text) throw new Error('Công thức này chưa có nội dung để sao chép.')
      try {
        await navigator.clipboard.writeText(text)
      } catch {
        const ta = document.createElement('textarea')
        ta.value = text
        ta.style.position = 'fixed'; ta.style.opacity = '0'
        document.body.appendChild(ta)
        ta.select()
        document.execCommand('copy')
        ta.remove()
      }
      note('Đã sao chép công thức — dán vào Zalo/WhatsApp là gửi được.')
    } catch (e) { fail(e) }
    finally { setCopyingId('') }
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

  // Nút Back trên điện thoại đóng modal thay vì rời khỏi trang.
  useEffect(() => {
    if (!shareOpen) return undefined
    window.history.pushState({ ncudModal: 'share' }, '')
    const onPop = () => setShareOpen(false)
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [shareOpen])
  function closeShare() {
    setShareOpen(false)
    if (window.history.state?.ncudModal === 'share') window.history.back()
  }
  useEffect(() => {
    if (!cfgOpen) return undefined
    window.history.pushState({ ncudModal: 'cfg' }, '')
    const onPop = () => setCfgOpen(false)
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [cfgOpen])
  function closeCfg() {
    setCfgOpen(false)
    if (window.history.state?.ncudModal === 'cfg') window.history.back()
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

  /* Chia sẻ qua ứng dụng trên điện thoại (Zalo/WhatsApp...), 2 bước:
     bấm Chia sẻ -> tạo link nội bộ cho các phiếu đã tick; bấm Gửi ngay ->
     mở bảng chia sẻ của hệ điều hành (giống chia sẻ từ Google/Zalo).
     Không gửi thẳng file docx/xlsx được vì trình duyệt điện thoại chặn
     chia sẻ loại file này từ trang web — người nhận mở link, xem phiếu
     và tải đúng file Word/Excel trong đó. Tách 2 bước vì bảng chia sẻ
     chỉ mở được ngay trong cú chạm của người dùng. */
  async function doShareFiles() {
    if (!order.length) { setError('Order đang trống — thêm món trước khi chia sẻ.'); return }
    const kinds = [
      exMenu && 'menu', exThuMua && 'thumua', exXuatKho && 'xuatkho',
    ].filter(Boolean)
    if (!kinds.length) { setError('Hãy tick ít nhất 1 phiếu muốn chia sẻ.'); return }
    setSharing(true); setError(''); setMsg('')
    try {
      const origin = getServerOrigin() || window.location.origin
      const labels = { menu: 'Menu', thumua: 'Phiếu mua hàng', xuatkho: 'Phiếu xuất kho' }
      const lines = []
      for (const kind of kinds) {
        const r = await api.post('/ncud/shares', {
          kind, audience: 'internal',
          payload: {
            order, template_id: templateId, khach: khach.trim(),
            bo_phan: boPhan.trim(), dia_diem: diaDiem.trim(),
            muc_dich: mucDich.trim(), ngay_can: ngayCan.trim(),
          },
        }, { headers: ncudAuthHeaders() })
        lines.push(`${labels[kind]}: ${origin}${r.data.path}`)
      }
      setPreparedShare(lines.join('\n'))
      note('Link đã sẵn sàng — bấm Gửi ngay để chọn Zalo/WhatsApp.')
    } catch (e) { fail(e) }
    finally { setSharing(false) }
  }

  function sendPreparedShare() {
    if (!preparedShare) return
    if (navigator.share) {
      navigator.share({ title: 'Kho Công Thức', text: preparedShare })
        .then(() => {
          setPreparedShare('')
          note('Đã gửi qua ứng dụng đã chọn. Người nhận mở link (đăng nhập nội bộ) để xem và tải file Word/Excel.')
        })
        .catch((e) => {
          if (e && e.name === 'AbortError') return // hủy chọn, giữ link chờ gửi lại
          setError('Không mở được bảng chia sẻ: ' + (e?.message || e))
        })
    } else {
      navigator.clipboard?.writeText(preparedShare)
      setPreparedShare('')
      note('Đã sao chép link — dán vào Zalo/WhatsApp để gửi.')
    }
  }

  // Order / ô tick / mẫu đổi -> link đã chuẩn bị không còn khớp, bỏ đi.
  useEffect(() => { setPreparedShare('') },
    [order, exMenu, exThuMua, exXuatKho, templateId])

  /* ---------------- Cài đặt ---------------- */
  const [backupBusy, setBackupBusy] = useState(false)
  async function downloadBackup() {
    setBackupBusy(true); setError(''); setMsg('')
    try {
      const r = await api.get('/ncud/backup', {
        headers: ncudAuthHeaders(), responseType: 'blob',
      })
      let filename = 'SaoLuuNCUD.zip'
      const cd = r.headers?.['content-disposition'] || ''
      const m = /filename="?([^";]+)"?/i.exec(cd)
      if (m) filename = m[1]
      const url = URL.createObjectURL(r.data)
      const a = document.createElement('a')
      a.href = url; a.download = filename
      document.body.appendChild(a); a.click(); a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 4000)
      note('Đã tải bản sao lưu kho công thức + cài đặt.')
    } catch (e) {
      setError(await blobErrorMessage(e))
    } finally { setBackupBusy(false) }
  }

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
      closeCfg()
      note('Đã lưu cài đặt NCUD.')
    } catch (e) { fail(e) }
    finally { setSavingCfg(false) }
  }

  async function saveWrSheetLink() {
    setWrBusy('sheet'); setWrMsg(''); setWrErr('')
    try {
      const r = await api.post('/ncud/work-report/sheet-link', {
        year: Number(wrSheetYear), url: wrSheetUrl.trim(),
      }, { headers: ncudAuthHeaders() })
      setWrMsg(r.data?.message || 'Đã gắn link sheet.')
      setWrSheetUrl('')
      const c = await api.get('/ncud/config', { headers: ncudAuthHeaders() })
      applyConfig(c.data)
    } catch (e) { setWrErr(apiErrorMessage(e)) }
    finally { setWrBusy('') }
  }

  async function saveWrViewCodes() {
    setWrBusy('view'); setWrMsg(''); setWrErr('')
    try {
      const r = await api.post('/ncud/work-report/view-all', {
        codes: wrViewCodes,
      }, { headers: ncudAuthHeaders() })
      setWrViewCodes((r.data?.codes || []).join(', '))
      setWrMsg('Đã lưu danh sách mã nhân viên được xem tổng báo cáo.')
    } catch (e) { setWrErr(apiErrorMessage(e)) }
    finally { setWrBusy('') }
  }

  /* Xem thử như nhân viên thường — chỉ riêng tài khoản Du, máy chủ
     xác nhận mới trả preview_as_staff trong config. Bật = tạm tắt
     quyền xem tổng của chính Du trên dashboard Báo Cáo Công Việc. */
  async function toggleWrPreview(enabled) {
    setWrBusy('preview'); setWrMsg(''); setWrErr('')
    try {
      const r = await api.post('/ncud/work-report/preview-as-staff', {
        enabled,
      }, { headers: ncudAuthHeaders() })
      setWrMsg(r.data?.message || (enabled
        ? 'Đã bật xem thử như nhân viên thường.'
        : 'Đã tắt xem thử, trở lại xem tổng toàn đội.'))
      const c = await api.get('/ncud/config', { headers: ncudAuthHeaders() })
      applyConfig(c.data)
    } catch (e) { setWrErr(apiErrorMessage(e)) }
    finally { setWrBusy('') }
  }

/* Thông báo món mới tự cập nhật từ thư mục 2026 trên ổ Z (12/12/2026):
     hiện phía trên ô tìm kiếm, bấm X là ẩn và nhớ đã xem trên máy này. */
  const [newUpdates, setNewUpdates] = useState([])
  const loadUpdates = useCallback(async () => {
    try {
      const seen = Number(localStorage.getItem('ncud_seen_update_id') || 0)
      const r = await api.get('/ncud/updates', {
        headers: ncudAuthHeaders(), params: { since_id: seen },
      })
      const rows = r.data?.updates || []
      if (rows.length) setNewUpdates(rows)
      else if (seen === 0 && r.data?.latest_id) {
        // Lần đầu mở: không dội thông báo cũ, chỉ nhớ mốc hiện tại.
        localStorage.setItem('ncud_seen_update_id', String(r.data.latest_id))
      }
    } catch { /* thông báo là phụ, lỗi thì im lặng */ }
  }, [])
  useEffect(() => { loadUpdates() }, [loadUpdates])
  function dismissUpdates() {
    const maxId = Math.max(0, ...newUpdates.map((u) => u.id || 0))
    if (maxId) localStorage.setItem('ncud_seen_update_id', String(maxId))
    setNewUpdates([])
  }

  /* Gửi công thức mới: kéo thả file, tự lưu đúng thư mục trên ổ Z,
     quét ngay và chấm điểm so trùng (Du chốt 14/12/2026). */
  const [upYear, setUpYear] = useState(
    () => localStorage.getItem('ncud_up_year')
      || `NGHIÊN CỨU ỨNG DỤNG ${new Date().getFullYear()}`)
  const [upPerson, setUpPerson] = useState(
    () => localStorage.getItem('ncud_up_person') || '')
  const [upSub, setUpSub] = useState(
    () => localStorage.getItem('ncud_up_sub') || '')
  const [upBusy, setUpBusy] = useState(false)
  const [upResult, setUpResult] = useState('')
  const [dragOver, setDragOver] = useState(false)
  const upFileRef = useRef(null)
  const personDefault = (config?.nguoi_de_nghi || '').trim().split(' ').pop()?.toUpperCase() || ''
  const personShown = upPerson || personDefault
  async function uploadRecipeFile(file) {
    if (!file) return
    if (!file.name.toLowerCase().endsWith('.docx')) {
      setError('Chỉ nhận file .docx. File .doc cũ hãy lưu lại thành .docx trong Word rồi gửi.')
      return
    }
    setUpBusy(true); setError(''); setMsg(''); setUpResult('')
    try {
      const form = new FormData()
      form.append('file', file)
      form.append('year_folder', upYear)
      form.append('person_folder', personShown)
      form.append('sub_folder', upSub)
      // Dung fetch tho cho multipart: api (axios) mac dinh gan
      // Content-Type application/json lam hong form file (loi 422).
      const origin = getServerOrigin() || window.location.origin
      const auth = ncudAuthHeaders()
      const resp = await fetch(`${origin}/api/ncud/upload-recipe`, {
        method: 'POST',
        headers: {
          'X-User-Code': auth['X-User-Code'],
          'X-User-Role': auth['X-User-Role'],
          'X-User-Token': auth['X-User-Token'],
        },
        body: form,
      })
      const data = await resp.json().catch(() => ({}))
      if (!resp.ok) {
        const detail = typeof data?.detail === 'string'
          ? data.detail : 'Không gửi được file, thử lại giúp tôi.'
        throw new Error(detail)
      }
      const r = { data }
      localStorage.setItem('ncud_up_year', upYear)
      localStorage.setItem('ncud_up_person', personShown)
      localStorage.setItem('ncud_up_sub', upSub)
      const lines = (r.data?.results || []).map((x) => {
        if (x.action === 'new') return `✅ Đã thêm món mới ${x.dish} (${x.score_new} điểm)`
        if (x.action === 'updated') return `✅ Đã cập nhật ${x.dish} (${x.score_new} điểm)`
        if (x.action === 'replaced') return `✅ ${x.dish}: bản mới ${x.score_new} điểm đã thay bản cũ ${x.score_old} điểm`
        if (x.action === 'better') return `ℹ️ ${x.dish}: công thức đã có bản hoàn thiện hơn (${x.score_old} điểm, bản gửi ${x.score_new} điểm) — không cập nhật vào kho`
        return `ℹ️ ${x.dish}: đã có trong kho, bỏ qua bản trùng`
      })
      setUpResult(
        `Đã lưu file vào ổ Z: ${r.data?.saved_path || ''}` +
        (lines.length ? '\n' + lines.join('\n') : '') +
        (r.data?.message ? '\n' + r.data.message : ''))
      loadAll()
      loadUpdates()
    } catch (e) {
      setError(typeof e?.message === 'string' && e.message
        ? e.message : 'Không gửi được file, thử lại giúp tôi.')
    } finally { setUpBusy(false) }
  }

useEffect(() => {
    const onPaste = (e) => {
      const tag = (e.target?.tagName || '').toLowerCase()
      if (tag === 'input' || tag === 'textarea') return
      const file = e.clipboardData?.files?.[0]
      if (file) { e.preventDefault(); uploadRecipeFile(file) }
    }
    const prevent = (e) => e.preventDefault()
    window.addEventListener('paste', onPaste)
    window.addEventListener('dragover', prevent)
    window.addEventListener('drop', prevent)
    return () => {
      window.removeEventListener('paste', onPaste)
      window.removeEventListener('dragover', prevent)
      window.removeEventListener('drop', prevent)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [upYear, upPerson, upSub, config])

  /* ---------------- Hướng dẫn sử dụng: tour tương tác + trang chi tiết
     Tour kiểu chơi game (Du đề xuất 14/12/2026): người dùng tự thao tác
     theo hướng dẫn trên một món ví dụ, làm đúng bước mới qua bước tiếp.
     Có nút "Làm giúp tôi" cho ai muốn xem nhanh. Khóa cuộn trang trong
     lúc tour chạy để thẻ hướng dẫn không nhảy khỏi mục đang giới thiệu. */
  const [manualOpen, setManualOpen] = useState(false)
  const [tourStep, setTourStep] = useState(null)
  const [tourRect, setTourRect] = useState(null)
  const tourSteps = [
    { sel: '[data-tour="search"]', title: '1. Tìm món',
      body: 'Tôi đã nhập sẵn món ví dụ "trà đào". Bạn bấm nút Tìm giúp tôi nhé. Gõ không dấu cũng ra, nhiều món cách nhau bằng dấu phẩy.',
      waitClick: 'Tìm',
      help: () => [...document.querySelectorAll('.ncud-search-row button')]
        .find((b) => b.textContent.includes('Tìm'))?.click() },
    { sel: '[data-tour="search"]', title: '2. Mở công thức',
      body: 'Có kết quả rồi. Bạn bấm vào một món bất kỳ trong danh sách để mở công thức.',
      wait: () => [...document.querySelectorAll('button')]
        .find((b) => b.textContent.includes('Thêm vào Order')),
      help: () => {
        const rows = [...document.querySelectorAll('.ncud-result-row')]
        const orderText = document.querySelector('[data-tour="order"]')?.textContent || ''
        const row = rows.find((r) => !orderText.includes(
          r.querySelector('.ncud-result-name')?.textContent?.trim() || '§')) || rows[1] || rows[0]
        row?.querySelector('.ncud-result-name')?.click()
      } },
    { sel: '[data-tour="search"]', title: '3. Sao chép và thêm vào Order',
      body: 'Đây là công thức của món. Nút Sao chép lấy nội dung sạch dán thẳng vào Zalo. Giờ bạn bấm Thêm vào Order để làm phiếu thử.',
      wait: () => {
        const badge = document.querySelector('[data-tour="order"] .ncud-badge')
        return badge && Number(badge.textContent) > (window.__ncudTourOrderBase || 0)
      },
      help: () => [...document.querySelectorAll('button')]
        .find((b) => b.textContent.includes('Thêm vào Order'))?.click() },
    { sel: '[data-tour="actionbar"]', title: '4. Xem trước phiếu',
      body: 'Món đã vào Order. Thanh này để tick Menu, Phiếu mua hàng, Phiếu xuất kho. Bạn bấm Xem trước để kiểm tra nội dung phiếu.',
      waitClick: 'Xem trước',
      help: () => [...document.querySelectorAll('[data-tour="actionbar"] button')]
        .find((b) => b.textContent.includes('Xem trước'))?.click() },
    { sel: '[data-tour="preview"]', title: '5. Kiểm tra rồi mới xuất',
      body: 'Đây là bản xem trước của món ví dụ. Ưng ý rồi mới bấm Xuất file ở thanh thao tác để tải Word/Excel đúng mẫu công ty, hoặc Chia sẻ để gửi link qua Zalo. File xuất ra luôn sửa được, điền đơn vị và số lượng bằng tay trước khi in. Tôi tự qua bước tiếp theo cho bạn xem.',
      auto: 11000 },
    { sel: '[data-tour="upload"]', title: '6. Gửi công thức mới',
      body: 'Khi có công thức mới, kéo thả file .docx vào ô này, bấm Chọn file, hoặc copy file rồi nhấn Ctrl+V. File tự lưu đúng thư mục của bạn trên ổ Z và được quét ngay. Tôi làm mẫu kết quả ở dưới cho bạn hình dung.',
      auto: 11000,
      demo: () => setUpResult('Ví dụ kết quả gửi file:\nĐã lưu file vào ổ Z: /NGHIÊN CỨU ỨNG DỤNG 2026/THÀNH/TraDaoMau.docx\n✅ Đã thêm món mới TRÀ ĐÀO MẪU (92 điểm)') },
    { sel: '[data-tour="score-result"]', title: '7. Chấm điểm và trùng món',
      body: 'Công thức được chấm điểm hoàn thiện thang 100. Món mới vào kho ngay; trùng tên thì bản điểm cao hơn mới thay bản cũ, bản thấp hơn sẽ báo "công thức đã có bản hoàn thiện hơn" kèm điểm hai bản. Món mới hiện thông báo phía trên ô tìm kiếm.',
      auto: 11000,
      demo: () => setUpResult('Ví dụ kết quả gửi file:\nĐã lưu file vào ổ Z: /NGHIÊN CỨU ỨNG DỤNG 2026/THÀNH/TraDaoMau.docx\n✅ Đã thêm món mới TRÀ ĐÀO MẪU (92 điểm)') },
    ...(config?.la_quan_tri ? [
      { sel: '[data-tour="settings"]', title: '8. Cài đặt quản trị',
        body: 'Nút Cài đặt chỉ tài khoản quản trị thấy: sửa từ khóa hàng công ty, từ đồng nghĩa nguyên liệu, và Tải bản sao lưu toàn bộ kho công thức về máy.',
        auto: 11000 },
    ] : []),
  ]
  function startTour() {
    setManualOpen(false)
    // Nhập sẵn món ví dụ vào ô tìm kiếm
    const input = document.querySelector('.ncud-search-row input')
    if (input) {
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype, 'value').set
      setter.call(input, 'trà đào')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }
    const badge = document.querySelector('[data-tour="order"] .ncud-badge')
    window.__ncudTourOrderBase = badge ? Number(badge.textContent) || 0 : 0
    document.querySelector('.ncud-results')?.scrollTo(0, 0)
    setHover(null)
    setTourStep(0)
  }
  function endTour() {
    setUpResult('')
    setTourStep(null)
    setTourRect(null)
    localStorage.setItem('ncud_tour_seen', '1')
  }
  useEffect(() => {
    if (!localStorage.getItem('ncud_tour_seen')) {
      const t = setTimeout(startTour, 900)
      return () => clearTimeout(t)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => {
    if (tourStep === null) return
    const step = tourSteps[tourStep]
    if (!step) { endTour(); return }
    const el = document.querySelector(step.sel)
    if (!el) { setTourStep(tourStep + 1); return }
    // Khóa cuộn trang: thẻ hướng dẫn đứng yên theo mục đang giới thiệu,
    // chỉ tour mới cuộn tới mục tiếp theo.
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    el.scrollIntoView({ behavior: 'smooth', block: 'center' })
    const measure = () => setTourRect(el.getBoundingClientRect())
    measure()
    const timers = [setTimeout(measure, 350), setTimeout(measure, 800)]
    const tick = setInterval(measure, 250)
    window.addEventListener('resize', measure)
    // Bước làm mẫu: tự chạy ví dụ rồi tự qua bước tiếp
    let autoTimer = null
    if (step.auto) {
      try { step.demo?.() } catch { /* bỏ qua */ }
      autoTimer = setTimeout(() => {
        setTourStep((s) => (s === tourStep ? s + 1 : s))
      }, step.auto)
    }
    if (tourStep >= 3) setHover(null)
    // Bước chờ đúng cú bấm nút (tránh ăn theo trạng thái có sẵn)
    let clickHandler = null
    if (step.waitClick) {
      clickHandler = (e) => {
        const btn = e.target.closest?.('button')
        if (btn && btn.textContent.includes(step.waitClick)) {
          document.removeEventListener('click', clickHandler, true)
          setTimeout(() => setTourStep((s) => (s === tourStep ? s + 1 : s)), 1800)
        }
      }
      document.addEventListener('click', clickHandler, true)
    }
    // Bước thao tác: làm đúng mới tự qua bước tiếp
    let waitTick = null
    if (step.wait) {
      waitTick = setInterval(() => {
        try {
          if (step.wait()) {
            clearInterval(waitTick)
            setTimeout(() => setTourStep((s) => (s === tourStep ? s + 1 : s)), 1500)
          }
        } catch { /* chờ tiếp */ }
      }, 400)
    }
    return () => {
      document.body.style.overflow = prevOverflow
      timers.forEach(clearTimeout)
      clearInterval(tick)
      if (waitTick) clearInterval(waitTick)
      if (autoTimer) clearTimeout(autoTimer)
      if (clickHandler) document.removeEventListener('click', clickHandler, true)
      window.removeEventListener('resize', measure)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tourStep])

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
          <button className="ncud-btn" onClick={() => setManualOpen(true)}>
            <HelpCircle size={16} /> Hướng dẫn
          </button>
          <button className="ncud-icon-btn" onClick={loadAll} title="Làm mới">
            <RefreshCw size={16} />
          </button>
          {config?.la_quan_tri && (
            <button className="ncud-btn" onClick={() => setCfgOpen(true)} data-tour="settings">
              <Settings size={16} /> Cài đặt
            </button>
          )}
        </div>
      </div>

      {msg && <div className="ncud-alert ncud-alert-ok">{msg}</div>}
      {error && <div className="ncud-alert ncud-alert-err">{error}</div>}

      {newUpdates.length > 0 && (
        <div className="ncud-alert ncud-alert-ok ncud-updates-banner">
          <div style={{ flex: 1 }}>
            <strong>🆕 Có món mới từ thư mục 2026:</strong>{' '}
            {newUpdates.map((u) => u.kind === 'doc-manual'
              ? `File ${u.dish_name} (.doc cũ, cần kiểm tra tay)`
              : u.kind === 'better'
                ? `${u.dish_name}: ${u.detail || 'công thức đã có bản hoàn thiện hơn'}`
                : `${u.dish_name}${u.kind === 'updated' ? ' (đã cập nhật)' : ''}${u.kind === 'replaced' ? ' (bản mới hoàn thiện hơn đã thay bản cũ)' : ''}`
            ).join(' • ')}
          </div>
          <button className="ncud-icon-btn" onClick={dismissUpdates} title="Đã xem">
            <X size={16} />
          </button>
        </div>
      )}

      {/* ----- Gửi công thức mới: kéo thả, tự lưu ổ Z + quét ngay ----- */}
      <div className="ncud-card ncud-upload-card" data-tour="upload">
        <h2 className="ncud-card-title"><Upload size={18} /> Gửi công thức mới</h2>
        <div className="ncud-form-grid">
          <div className="ncud-field">
            <label>Người tạo</label>
            <div className="ncud-readonly">{config?.nguoi_de_nghi || '—'}</div>
          </div>
          <div className="ncud-field">
            <label>Thư mục năm</label>
            <input className="ncud-input" value={upYear}
              onChange={(e) => setUpYear(e.target.value)} />
          </div>
          <div className="ncud-field">
            <label>Thư mục của tôi</label>
            <input className="ncud-input" value={personShown}
              onChange={(e) => setUpPerson(e.target.value)} />
          </div>
          <div className="ncud-field">
            <label>Khách / sự kiện (không bắt buộc)</label>
            <input className="ncud-input" value={upSub}
              placeholder="Vd: Hội chợ Cà phê 2027"
              onChange={(e) => setUpSub(e.target.value)} />
          </div>
        </div>
        <p className="ncud-muted" style={{ margin: '8px 0' }}>
          File sẽ lưu vào: {upYear} / {personShown}{upSub.trim() ? ` / ${upSub.trim()}` : ''}
        </p>
        <div
          className={`ncud-dropzone${dragOver ? ' ncud-dropzone-over' : ''}`}
          tabIndex={0}
          onDragOver={(e) => { e.preventDefault(); setDragOver(true) }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault(); setDragOver(false)
            uploadRecipeFile(e.dataTransfer.files?.[0])
          }}
          onPaste={(e) => {
            const file = e.clipboardData?.files?.[0]
            if (file) { e.preventDefault(); uploadRecipeFile(file) }
          }}
        >
          {upBusy
            ? <><Loader2 size={18} className="ncud-spin" /> Đang lưu vào ổ Z và quét công thức…</>
            : <>
                <span>Kéo thả file .docx vào đây, hoặc bấm vào ô này rồi nhấn Ctrl+V để dán file đã copy</span>
                <button type="button" className="ncud-btn ncud-btn-sm"
                  onClick={(e) => { e.stopPropagation(); upFileRef.current?.click() }}>
                  Chọn file
                </button>
              </>}
          <input ref={upFileRef} type="file" accept=".docx" hidden
            onChange={(e) => { uploadRecipeFile(e.target.files?.[0]); e.target.value = '' }} />
        </div>
        {upResult && (
          <div className="ncud-alert ncud-alert-ok" data-tour="score-result" style={{ whiteSpace: 'pre-line', marginTop: 10 }}>
            {upResult}
          </div>
        )}
      </div>

      {/* ----- Khu làm việc: Tìm món | Order ----- */}
      <div className="ncud-workspace">
        <section className="ncud-card ncud-search-card" data-tour="search">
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
                  onClick={(e) => toggleHover(r, e.currentTarget)}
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
                  className="ncud-btn ncud-hoverpop-copy"
                  disabled={copyingId === hover.id}
                  onClick={() => copyRecipe(hover.recipe)}
                >
                  <Copy size={16} /> {copyingId === hover.id ? 'Đang chép…' : 'Sao chép'}
                </button>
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

        <aside className="ncud-card ncud-order-card" data-tour="order">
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
      <div className="ncud-actionbar" data-tour="actionbar">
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
          {preparedShare ? (
            <button className="ncud-btn ncud-btn-share ncud-btn-primary" onClick={sendPreparedShare}>
              <Share2 size={16} /> Gửi ngay
            </button>
          ) : (
            <button className="ncud-btn ncud-btn-share" disabled={sharing || !order.length} onClick={doShareFiles}>
              {sharing ? <><Loader2 size={16} className="ncud-spin" /> Đang chuẩn bị…</> : <><Share2 size={16} /> Chia sẻ</>}
            </button>
          )}
        </div>
      </div>
      {suggestReason && <p className="ncud-muted ncud-suggest-note">✨ {suggestReason}</p>}

      {/* ----- Kết quả tách KT / TM ----- */}
      {split && (
        <div className="ncud-card" ref={splitRef}>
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
        <div className="ncud-card" ref={previewRef} data-tour="preview">
          <h2 className="ncud-card-title">Xem trước</h2>
          <div className="ncud-tabs">
            <button className={'ncud-btn' + (previewTab === 'menu' ? ' ncud-btn-primary' : '')} onClick={() => setPreviewTab('menu')}>Menu</button>
            <button className={'ncud-btn' + (previewTab === 'thumua' ? ' ncud-btn-primary' : '')} onClick={() => setPreviewTab('thumua')}>Phiếu mua hàng</button>
            <button className={'ncud-btn' + (previewTab === 'xuatkho' ? ' ncud-btn-primary' : '')} onClick={() => setPreviewTab('xuatkho')}>Phiếu xuất kho</button>
            <span className="ncud-tabs-spacer" />
            <button className="ncud-btn" onClick={openShare}>
              <Link2 size={16} /> Chia sẻ link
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
        <div className="ncud-modal-overlay" onClick={(e) => { if (e.target === e.currentTarget) closeShare() }}>
          <div className="ncud-modal-card">
            <h2>
              <Share2 size={18} /> Chia sẻ phiếu
              <span style={{ flex: 1 }} />
              <button className="ncud-icon-btn" onClick={closeShare} aria-label="Đóng">
                <X size={16} />
              </button>
            </h2>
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
                    <span style={{ flex: 1, minWidth: 0, wordBreak: 'break-word' }}>
                      <b>{kindLabel(s.kind)}</b> • {s.audience === 'public' ? 'Công khai' : 'Nội bộ'} • {s.first_dish || '—'}{s.dish_count > 1 ? ` (+${s.dish_count - 1} món)` : ''}
                      <br />
                      <span className="ncud-muted">{formatVnDatesInText(s.created_at)}{s.expires_at ? ` • Hết hạn ${formatVnDatesInText(String(s.expires_at).slice(0, 10))}` : ''}{s.revoked ? ' • ĐÃ THU HỒI' : ''}</span>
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
        <div className="ncud-modal-overlay" onClick={(e) => { if (e.target === e.currentTarget) closeCfg() }}>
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
            <div className="ncud-field" style={{ marginTop: 16 }}>
              <label>Sheet báo cáo công việc theo năm</label>
              <div className="ncud-muted" style={{ marginBottom: 6 }}>
                {(config?.work_report?.sheet_years || []).length
                  ? 'Đã gắn: ' + config.work_report.sheet_years
                      .map((y) => `năm ${y.year} (${y.masked})`).join(' · ')
                  : 'Chưa gắn link sheet theo năm nào.'}
                {' '}Dán link file năm mới từ tháng 12, sang năm mới dashboard tự chuyển sang.
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <input className="ncud-input" type="number" style={{ width: 110 }}
                  value={wrSheetYear} onChange={(e) => setWrSheetYear(e.target.value)}
                  aria-label="Năm của sheet báo cáo" />
                <input className="ncud-input" style={{ flex: '1 1 220px' }}
                  value={wrSheetUrl} onChange={(e) => setWrSheetUrl(e.target.value)}
                  placeholder="Dán link Google Sheets file báo cáo năm mới…" />
                <button className="ncud-btn" disabled={wrBusy === 'sheet' || !wrSheetUrl.trim()}
                  onClick={saveWrSheetLink}>
                  {wrBusy === 'sheet'
                    ? <><Loader2 size={16} className="ncud-spin" /> Đang kiểm tra…</>
                    : 'Kiểm tra và lưu'}
                </button>
              </div>
            </div>
            <div className="ncud-field" style={{ marginTop: 12 }}>
              <label>Mã nhân viên được xem tổng báo cáo công việc (cách nhau bằng dấu phẩy)</label>
              <div className="ncud-muted" style={{ marginBottom: 6 }}>
                Quản trị và admin luôn xem được tổng. Nhân viên thường chỉ xem việc của chính mình.
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <input className="ncud-input" style={{ flex: '1 1 220px' }}
                  value={wrViewCodes} onChange={(e) => setWrViewCodes(e.target.value)}
                  placeholder="Nhập mã nhân viên của quản lý…" />
                <button className="ncud-btn" disabled={wrBusy === 'view'}
                  onClick={saveWrViewCodes}>
                  {wrBusy === 'view'
                    ? <><Loader2 size={16} className="ncud-spin" /> Đang lưu…</>
                    : 'Lưu quyền xem tổng'}
                </button>
              </div>
            </div>
            {config?.work_report?.preview_as_staff?.available && (
              <div className="ncud-field" style={{ marginTop: 12 }}>
                <label>Xem thử như nhân viên thường</label>
                <div className="ncud-muted" style={{ marginBottom: 6 }}>
                  Riêng tài khoản của bạn: bật lên là tạm tắt quyền xem tổng,
                  dashboard Báo Cáo Công Việc hiển thị đúng như nhân viên
                  thường (chỉ việc của bạn). Tắt đi là xem tổng toàn đội trở lại.
                  Trạng thái lưu trên máy chủ, web và điện thoại đồng bộ.
                </div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <button className="ncud-btn"
                    disabled={wrBusy === 'preview'}
                    onClick={() => toggleWrPreview(
                      !config.work_report.preview_as_staff.enabled)}
                    aria-pressed={!!config.work_report.preview_as_staff.enabled}
                    style={config.work_report.preview_as_staff.enabled
                      ? { background: '#b45309', borderColor: '#b45309', color: '#fff' }
                      : undefined}>
                    {wrBusy === 'preview'
                      ? <><Loader2 size={16} className="ncud-spin" /> Đang đổi…</>
                      : config.work_report.preview_as_staff.enabled
                        ? 'Đang BẬT xem thử — bấm để tắt, xem tổng trở lại'
                        : 'Đang TẮT — bấm để bật xem thử như nhân viên'}
                  </button>
                </div>
              </div>
            )}
            {wrMsg && <div className="ncud-alert ncud-alert-ok" style={{ marginTop: 10 }}>{wrMsg}</div>}
            {wrErr && <div className="ncud-alert ncud-alert-err" style={{ marginTop: 10 }}>{wrErr}</div>}
            <div className="ncud-modal-actions">
              <button className="ncud-btn" disabled={backupBusy} onClick={downloadBackup}>
                {backupBusy ? <><Loader2 size={16} className="ncud-spin" /> Đang tải…</> : <><Download size={16} /> Tải bản sao lưu</>}
              </button>
              <span style={{ flex: 1 }} />
              <button className="ncud-btn" onClick={closeCfg}>Đóng</button>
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

      {/* ----- Tour hướng dẫn từng bước ----- */}
      {tourStep !== null && tourRect && tourSteps[tourStep] && (
        <>
          <div className="ncud-tour-highlight" style={{
            top: tourRect.top - 6, left: tourRect.left - 6,
            width: tourRect.width + 12, height: tourRect.height + 12,
          }} />
          <div className="ncud-tour-card" style={{
            top: Math.max(12, Math.min(
              tourRect.bottom + 240 < window.innerHeight
                ? tourRect.bottom + 14
                : tourRect.top - 230,
              window.innerHeight - 240)),
            left: Math.max(12, Math.min(tourRect.left, window.innerWidth - 372)),
          }}>
            <h3>{tourSteps[tourStep].title}</h3>
            <p>{tourSteps[tourStep].body}</p>
            <div className="ncud-tour-foot">
              <div className="ncud-tour-dots">
                {tourSteps.map((_, i) => (
                  <span key={i} className={i === tourStep ? 'on' : ''} />
                ))}
              </div>
              <span style={{ flex: 1 }} />
              <button className="ncud-btn ncud-btn-sm" onClick={endTour}>Bỏ qua</button>
              {(tourSteps[tourStep].wait || tourSteps[tourStep].waitClick) ? (
                <button className="ncud-btn ncud-btn-sm ncud-btn-primary"
                  onClick={() => tourSteps[tourStep].help?.()}>
                  Làm giúp tôi
                </button>
              ) : (
                <button className="ncud-btn ncud-btn-sm ncud-btn-primary"
                  onClick={() => tourStep + 1 >= tourSteps.length
                    ? endTour() : setTourStep(tourStep + 1)}>
                  {tourStep + 1 >= tourSteps.length ? 'Hoàn thành' : 'Tiếp theo'}
                </button>
              )}
            </div>
          </div>
        </>
      )}

      {/* ----- Trang hướng dẫn chi tiết ----- */}
      {manualOpen && (
        <div className="ncud-modal-overlay"
          onClick={(e) => { if (e.target === e.currentTarget) setManualOpen(false) }}>
          <div className="ncud-modal-card ncud-manual-card">
            <h2><HelpCircle size={18} /> Hướng dẫn Kho Công Thức</h2>
            <button className="ncud-btn ncud-btn-primary" onClick={startTour}>
              Chạy tour hướng dẫn từng bước
            </button>

            <h3>Tra cứu nhanh, nhất là trên điện thoại</h3>
            <p>Gõ tên món vào ô Tìm món, gõ không dấu cũng ra. Tìm nhiều món
              cùng lúc thì cách nhau bằng dấu phẩy. Bấm vào món để xem công
              thức, bấm <strong>Sao chép</strong> rồi dán vào Zalo hoặc
              WhatsApp là gửi được ngay cho khách.</p>

            <h3>Làm phiếu cho khách</h3>
            <p>Bấm <strong>Thêm vào Order</strong> cho từng món cần làm phiếu.
              Điền thông tin phiếu: khách/sự kiện, mục đích sử dụng, ngày
              cần. Tick chọn Menu, Phiếu mua hàng, Phiếu xuất kho, bấm
              <strong> Xem trước</strong> kiểm tra, rồi <strong>Xuất
              file</strong> tải Word/Excel đúng mẫu công ty. File xuất ra
              luôn chỉnh sửa được, kiểm tra và điền đơn vị, số lượng bằng
              tay trước khi in. Muốn gửi nhanh cho đồng đội thì bấm
              <strong> Chia sẻ</strong>, chọn Zalo/WhatsApp, người nhận mở
              link để xem và tải file.</p>
            <p><strong>Tách KT/TM</strong> chia nguyên liệu thành hàng công
              ty (KT) và hàng mua ngoài (TM) dựa trên từ khóa hàng công ty
              trong Cài đặt. <strong>Gợi ý</strong> đề xuất mẫu Menu phù hợp
              với khách/sự kiện đã điền.</p>

            <h3>Gửi công thức mới</h3>
            <p>Ở thẻ <strong>Gửi công thức mới</strong>: kiểm tra thư mục
              năm và thư mục của bạn, gõ thêm khách/sự kiện nếu muốn tạo
              thư mục con, rồi kéo thả file .docx vào ô, bấm Chọn file,
              hoặc copy file trong máy tính rồi nhấn Ctrl+V. File tự lưu
              đúng thư mục trên ổ Z, ví dụ NGHIÊN CỨU ỨNG DỤNG 2026 / THÀNH,
              và được quét ngay vào kho. Không cần mở ổ Z, không lo dán
              nhầm thư mục. File .doc cũ hãy lưu lại thành .docx trong
              Word trước khi gửi.</p>
            <p>Ngoài cách gửi trực tiếp, ứng dụng vẫn tự kiểm tra thư mục
              NGHIÊN CỨU ỨNG DỤNG 2026 trên ổ Z mỗi 10 phút. File mới hoặc
              file vừa sửa sẽ được quét, món mới hiện thông báo phía trên
              ô tìm kiếm.</p>

            <h3>Luật chấm điểm và trùng món</h3>
            <p>Mỗi công thức được chấm điểm hoàn thiện thang 100: dòng Cost
              rõ ràng 15 điểm, nguyên liệu có định lượng đầy đủ 30 điểm,
              cách làm đủ bước 30 điểm, đủ mục theo mẫu vàng đúng thứ tự
              15 điểm, trình bày sạch 10 điểm.</p>
            <p>Món chưa có trong kho sẽ được thêm ngay. Trùng tên món đã có
              thì so điểm: bản mới hơn bản cũ ít nhất 5 điểm mới thay thế,
              bản cũ vẫn được giữ lại để khôi phục. Bản gửi điểm thấp hơn
              sẽ không vào kho và ứng dụng báo "công thức đã có bản hoàn
              thiện hơn" kèm điểm của hai bản. File không phải công thức
              sẽ bị bỏ qua, không làm bẩn kho.</p>
            <p>Muốn công thức đạt điểm cao: viết đủ Cost, nguyên liệu từng
              dòng kèm định lượng, cách làm từng bước rõ ràng, theo đúng
              mẫu công thức chuẩn của đội.</p>

            <h3>Câu hỏi thường gặp</h3>
            <p><strong>Gửi file xong không thấy món?</strong> Xem thông báo
              kết quả ngay dưới ô kéo thả: có thể món đã có bản hoàn thiện
              hơn, hoặc file không phải công thức. Thử tìm món theo tên
              trong ô Tìm món.</p>
            <p><strong>Sửa công thức đã gửi thì sao?</strong> Sửa file rồi
              gửi lại đúng cách trên, món sẽ được cập nhật. Sửa trực tiếp
              file trên ổ Z cũng được, ứng dụng tự quét trong vòng 10
              phút.</p>
            <p><strong>Ai sửa được Cài đặt?</strong> Chỉ tài khoản quản
              trị. Từ khóa hàng công ty và từ đồng nghĩa là cài đặt chung
              của cả đội, sửa một chỗ ảnh hưởng mọi phiếu xuất ra.</p>

            <div className="ncud-modal-actions">
              <button className="ncud-btn" onClick={() => setManualOpen(false)}>Đóng</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
