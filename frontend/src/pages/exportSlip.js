// Phiếu xuất kho TẠM cho nhân viên kinh doanh, dựng từ dữ liệu đơn hàng
// ngay khi đơn vừa ra (chưa chờ phiếu chính thức từ AMIS kế toán).
// Mẫu theo PXK_OS260314359.pdf: A4 dọc, Times, bảng hàng + thuế + chữ ký.
// 2026-12-15: chữ ký nằm CÙNG trang với phiếu (trước đây ép trang 2 riêng,
// đơn ít hàng vẫn ra 2 trang). Mở phiếu bằng URL thật trên server
// (/api/orders/{so_ct}/pxk-tam) để mobile/APK bấm In / Lưu PDF được —
// blob URL + window.print() trong WebView không chạy. Template HTML ở đây
// là bản dự phòng, giữ đồng bộ với backend app/routers/orders.py.
import { apiUrl, isNativeApp } from '../services/api'

const esc = value => String(value ?? '')
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;').replaceAll("'", '&#39;')

const num = value => Number(String(value ?? 0).replaceAll(',', '')) || 0
// Mẫu AMIS dùng dấu phẩy ngăn nghìn: 152,485,200
const fmt = value => new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(num(value))

const ONES = ['không', 'một', 'hai', 'ba', 'bốn', 'năm', 'sáu', 'bảy', 'tám', 'chín']
function readTriple(n, full) {
  const h = Math.floor(n / 100), t = Math.floor((n % 100) / 10), u = n % 10
  const parts = []
  if (h || full) parts.push(`${ONES[h]} trăm`)
  if (t > 1) {
    parts.push(`${ONES[t]} mươi`)
    if (u === 1) parts.push('mốt')
    else if (u === 5) parts.push('lăm')
    else if (u) parts.push(ONES[u])
  } else if (t === 1) {
    parts.push('mười')
    if (u === 5) parts.push('lăm')
    else if (u) parts.push(ONES[u])
  } else if (u) {
    if (h || full) parts.push('lẻ')
    parts.push(ONES[u])
  }
  return parts.join(' ')
}
export function moneyInWords(value) {
  let n = Math.round(Math.abs(num(value)))
  if (!n) return 'Không đồng chẵn.'
  const scales = ['', 'nghìn', 'triệu', 'tỷ', 'nghìn tỷ', 'triệu tỷ']
  const groups = []
  while (n > 0) { groups.push(n % 1000); n = Math.floor(n / 1000) }
  const parts = []
  for (let i = groups.length - 1; i >= 0; i--) {
    if (!groups[i]) continue
    parts.push(`${readTriple(groups[i], i < groups.length - 1)} ${scales[i]}`.trim())
  }
  const text = parts.join(' ').replace(/\s+/g, ' ')
  return `${text.charAt(0).toUpperCase()}${text.slice(1)} đồng chẵn.`
}

function slipDate(order) {
  const raw = order.ngay_ct || order.ngay_tao
  const d = raw ? new Date(raw) : new Date()
  const vn = new Date(d.toLocaleString('en-US', { timeZone: 'Asia/Ho_Chi_Minh' }))
  return `Ngày ${vn.getDate()} tháng ${vn.getMonth() + 1} năm ${vn.getFullYear()}`
}

function extractPo(order) {
  const text = `${order.dien_giai || ''} ${order.so_po || ''}`
  const m = text.match(/\b(?:SỐ\s*PO|PO|Mã phiếu)\s*:?\s*([A-Z]{2}\d{6,})/i) || text.match(/\b(OS\d{9,})\b/)
  return m ? m[1].toUpperCase() : ''
}

export function buildExportSlipHtml(data) {
  const order = data?.phieu_to2 || {}
  const items = data?.chi_tiet || []
  const preTax = num(order.tong_tien_truoc_thue ?? order.tong_tien)
  const tax = num(order.tong_thue)
  const total = num(order.tong_tien_sau_thue) || preTax + tax
  const rates = [...new Set(items.map(it => num(it.thue_suat)).filter(r => r > 0))]
  const rateText = rates.length ? rates.map(r => `${fmt(r)} %`).join(' / ') : '0 %'
  const po = extractPo(order)
  const address = order.dia_chi || (String(order.dia_chi_gh || '').length > 10 ? order.dia_chi_gh : '')
  const salesperson = order.ten_nv_ban_hang || order.nhan_vien_ban_hang || order.ten_nvbh || ''
  const rows = items.map((it, i) => {
    const qty = num(it.so_luong)
    const amount = num(it.tien_truoc_thue ?? it.thanh_tien)
    const unitPrice = num(it.don_gia) || (qty ? amount / qty : 0)
    return `<tr><td class="c">${i + 1}</td><td>${esc(it.ma_vt)}</td><td>${esc(it.ten_vt)}</td><td class="c">${esc(it.dvt)}</td><td class="r">${fmt(qty)}</td><td class="r">${fmt(unitPrice)}</td><td class="r">${fmt(amount)}</td></tr>`
  }).join('')
  const poRow = po ? `<tr><td></td><td></td><td>SỐ PO: ${esc(po)}</td><td></td><td></td><td></td><td></td></tr>` : ''
  const company = `<div class="company">CÔNG TY TNHH CÁNH ĐỒNG VÀNG<br>7 Đường số 5, Phường An Khánh, Thành phố Hồ Chí Minh,<br>Việt Nam<br>Mã số thuế: 0302106549</div>`

  return `<!doctype html><html lang="vi"><head><meta charset="utf-8">
<title>Phiếu xuất kho tạm ${esc(order.so_ct)}</title>
<style>
@page{size:A4 portrait;margin:14mm 15mm 16mm}
*{box-sizing:border-box}body{margin:0;color:#000;font-family:"Times New Roman",Times,serif;font-size:14.5px;line-height:1.35}
.company{font-size:14px}.title{text-align:center;margin:12px 0 10px}.title h1{font-size:22px;margin:0;letter-spacing:.02em}
.title .date{font-style:italic;font-weight:700}.title .no{font-size:16px}.temp{display:inline-block;margin-top:5px;padding:2px 12px;border:1.5px solid #0a5b35;color:#0a5b35;border-radius:999px;font:700 11px Arial,sans-serif;letter-spacing:.12em}
.head{display:grid;grid-template-columns:1fr 145px;gap:24px}.head p{margin:2px 0}.indent{padding-left:58px}
table{width:100%;border-collapse:collapse;margin-top:8px}th,td{border:1px solid #000;padding:5px 6px;vertical-align:top}
th{text-align:center}.c{text-align:center}.r{text-align:right}.total-label{font-weight:700}
tfoot td{padding:5px 6px}.words{margin-top:10px}.sign-wrap{break-inside:avoid}.sign-date{text-align:right;font-style:italic;margin:14px 18px 6px}
.sign{display:grid;grid-template-columns:repeat(4,1fr);text-align:center;min-height:78px}.sign b{display:block}.sign i{display:block}
.footer{position:fixed;bottom:0;left:0;right:0;display:flex;justify-content:space-between;font-size:9px;color:#555}
.toolbar{display:flex;gap:8px}.toolbar button{border:0;border-radius:10px;padding:11px 16px;background:#0a5b35;color:#fff;font:700 14px Arial,sans-serif;cursor:pointer}
.toolbar button.secondary{background:#fff;color:#17352b}
.note{margin-top:6px;font-style:italic}tr{break-inside:avoid}thead{display:table-header-group}
/* Xem trên màn hình: tờ A4 thật căn giữa trên nền xám, không kéo full màn hình.
   In / Lưu PDF giữ nguyên @page A4 ở trên. */
@media screen{
body{background:#e6ece8;padding:20px 16px 40px}
.toolbar{position:sticky;top:14px;z-index:5;width:min(210mm,100%);margin:0 auto 14px;justify-content:flex-end}
.toolbar button{box-shadow:0 8px 22px rgba(10,40,25,.20)}
.sheet{position:relative;width:min(210mm,100%);min-height:297mm;margin:0 auto;padding:14mm 15mm 18mm;background:#fff;border-radius:2px;box-shadow:0 18px 50px rgba(10,40,25,.18),0 2px 10px rgba(10,40,25,.10)}
.sheet+.sheet{margin-top:24px}
.footer{position:absolute;left:15mm;right:15mm;bottom:9mm}
}
@media screen and (max-width:820px){
body{padding:10px 8px 24px}
.toolbar{top:8px;margin-bottom:10px}
.sheet{min-height:auto;padding:20px 14px 46px;font-size:12.5px}
.company{font-size:12px}.title{margin:14px 0 10px}.title h1{font-size:18px}.title .no{font-size:14px}
.head{grid-template-columns:1fr 84px;gap:12px}
table{table-layout:fixed}th{width:auto!important}th,td{padding:4px 3px;font-size:11px;overflow-wrap:anywhere}
.footer{left:14px;right:14px;bottom:12px}.sign{font-size:11px}.sign-date{margin:20px 4px 8px}
}
@media print{
body{padding:0;background:#fff}.toolbar{display:none}
.sheet{width:auto;min-height:auto;margin:0;padding:0;box-shadow:none}
.footer{position:fixed;bottom:0;left:0;right:0}
}
</style></head><body>
<div class="toolbar"><button class="secondary" onclick="window.close()">Đóng</button><button onclick="window.print()">In / Lưu PDF</button></div>
<main class="sheet">
${company}
<div class="title"><h1>PHIẾU XUẤT KHO BÁN HÀNG</h1><div class="date">${slipDate(order)}</div><div class="no">Số: <b>${esc(order.so_ct)}</b></div><span class="temp">PHIẾU TẠM · GOLDENFARM ICT</span></div>
<div class="head"><div>
<p>Người mua:</p><p>Tên khách hàng: ${esc(order.ten_kh)}</p>
<p>Địa chỉ: ${esc(address)}</p><p>Điện thoại: ${esc(order.dien_thoai)}</p>
<p>Mã số thuế: ${esc(order.ma_so_thue)}</p>
<p>Diễn giải: Bán hàng ${esc(order.ten_kh)}</p>
<p>Nhân viên bán hàng: ${esc(salesperson)}</p></div>
<div><p>Nợ: 131</p><p>Có: 5112</p><p>Loại tiền: VND</p></div></div>
<table><thead><tr><th style="width:38px">STT</th><th style="width:92px">Mã hàng</th><th>Tên hàng</th><th style="width:62px">Đơn vị</th><th style="width:78px">Số lượng</th><th style="width:92px">Đơn giá</th><th style="width:112px">Thành tiền</th></tr></thead>
<tbody>${rows}${poRow}</tbody>
<tfoot>
<tr><td colspan="6" class="total-label">Cộng</td><td class="r"><b>${fmt(preTax)}</b></td></tr>
<tr><td colspan="6" class="c">Cộng tiền hàng</td><td class="r"><b>${fmt(preTax)}</b></td></tr>
<tr><td colspan="3">Thuế suất thuế GTGT: <b style="float:right">${rateText}</b></td><td colspan="3" class="c">Tiền thuế GTGT:</td><td class="r"><b>${fmt(tax)}</b></td></tr>
<tr><td colspan="6" class="c">Tổng tiền thanh toán</td><td class="r"><b>${fmt(total)}</b></td></tr>
</tfoot></table>
<p class="words">Số tiền bằng chữ: <b><i>${esc(moneyInWords(total))}</i></b></p>
<p>Số chứng từ gốc kèm theo: ...</p>
<p class="note">Phiếu tạm tạo từ GoldenFarmICT để kinh doanh/kho xử lý trước; phiếu chính thức theo AMIS kế toán.</p>
<div class="sign-wrap"><div class="sign-date">Ngày ..... tháng ..... năm ........</div>
<div class="sign"><div><b>Người mua hàng</b><i>(Ký, họ tên)</i></div><div><b>Người Bán</b><i>(Ký, họ tên)</i></div><div><b>Thủ Kho</b><i>(Ký, họ tên)</i></div><div><b>Kế toán trưởng</b><i>(Ký, họ tên)</i></div></div></div>
<div class="footer"><span>GoldenFarmICT</span><span>${esc(order.so_ct)}</span></div>
</main>
</body></html>`
}

export function openExportSlip(data) {
  const soCt = data?.phieu_to2?.so_ct
  // Đường chính: mở URL thật trên server. Trên APK (WebView) blob URL và
  // window.print() đều không chạy nên phải mở bằng trình duyệt hệ thống
  // (_system) — ở đó nút In / Lưu PDF của Chrome mới dùng được. Web/mobile
  // browser mở tab mới cùng URL đó. Phiên đăng nhập đi kèm query như cơ chế
  // /events và tải file Documents hiện tại.
  if (soCt) {
    const query = new URLSearchParams({
      user_code: sessionStorage.getItem('user_code') || '',
      user_role: sessionStorage.getItem('user_role') || '',
      user_dept: sessionStorage.getItem('user_department') || '',
      token: sessionStorage.getItem('token') || '',
    })
    const url = apiUrl(`/orders/${encodeURIComponent(soCt)}/pxk-tam?${query.toString()}`)
    const win = window.open(url, isNativeApp() ? '_system' : '_blank')
    if (win || isNativeApp()) return
    window.location.href = url
    return
  }
  // Dự phòng khi thiếu số chứng từ: dựng HTML tại chỗ như cũ.
  const html = buildExportSlipHtml(data)
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const win = window.open(url, '_blank')
  if (!win) {
    const a = document.createElement('a')
    a.href = url
    a.download = 'PXK-tam-don-hang.html'
    a.click()
  }
  setTimeout(() => URL.revokeObjectURL(url), 60000)
}
