// Thư viện ký hiệu (stencils) cho trình vẽ sơ đồ LogicFlow.
// Node tùy biến render bằng HtmlNode + SVG inline; type ổn định để JSON round-trip.
import { HtmlNode, HtmlNodeModel } from '@logicflow/core'

const G = '#0a5b35'
const svg = (body, vb = '0 0 48 40') =>
  `<svg viewBox="${vb}" width="100%" height="100%" fill="none" stroke="${G}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`

// Icon SVG cho từng loại node tùy biến (vẽ tay, nét mảnh, tông xanh thương hiệu)
export const ICONS = {
  // Quy trình
  'gf-parallelogram': svg('<polygon points="12,6 44,6 36,34 4,34" fill="#fff"/>'),
  'gf-document': svg('<path d="M8 5 h32 v24 c-6 5 -10 -3 -16 0 c-6 3 -10 -3 -16 0 z" fill="#fff"/>'),
  'gf-multi-document': svg('<path d="M13 3 h30 v22 c-5 4 -9 -2 -15 0 c-5 2 -9 -2 -15 0 z" fill="#e7f2ec"/><path d="M5 9 h32 v24 c-6 5 -10 -3 -16 0 c-6 3 -10 -3 -16 0 z" fill="#fff"/>'),
  'gf-subprocess': svg('<rect x="4" y="7" width="40" height="26" rx="2" fill="#fff"/><path d="M12 7 v26 M36 7 v26"/>'),
  'gf-delay': svg('<path d="M8 6 h18 a14 14 0 0 1 0 28 h-18 z" fill="#fff"/>'),
  'gf-connector': svg('<circle cx="24" cy="20" r="10" fill="#fff"/>'),
  // Mạng / IT
  'gf-router': svg('<rect x="6" y="24" width="36" height="10" rx="3" fill="#fff"/><path d="M16 24 L10 8 M32 24 L38 8"/><circle cx="14" cy="29" r="1.6" fill="' + G + '"/><circle cx="21" cy="29" r="1.6" fill="' + G + '"/><path d="M30 29 h7"/>'),
  'gf-switch': svg('<rect x="4" y="14" width="40" height="14" rx="2" fill="#fff"/><path d="M10 21 h6 M20 21 h6 M30 21 h6"/><path d="M13 14 v-5 M23 14 v-5 M33 14 v-5 M13 28 v5 M23 28 v5 M33 28 v5"/>'),
  'gf-firewall': svg('<path d="M6 34 V14 M16 34 V8 M26 34 V14 M36 34 V8 M44 34 V14"/><path d="M4 14 h42 M4 24 h42"/><path d="M24 4 c3 4 -3 5 0 9 c3 -4 -3 -5 0 -9" fill="#fef3c7" stroke="#d97706"/>'),
  'gf-server': svg('<rect x="12" y="4" width="24" height="32" rx="2" fill="#fff"/><path d="M12 15 h24 M12 26 h24"/><circle cx="17" cy="9.5" r="1.6" fill="' + G + '"/><circle cx="17" cy="20.5" r="1.6" fill="' + G + '"/><circle cx="17" cy="31" r="1.6" fill="' + G + '"/>'),
  'gf-rack': svg('<rect x="10" y="2" width="28" height="36" rx="2" fill="#fff"/><rect x="14" y="6" width="20" height="6"/><rect x="14" y="15" width="20" height="6"/><rect x="14" y="24" width="20" height="6"/><circle cx="31" cy="9" r="1.2" fill="' + G + '"/><circle cx="31" cy="18" r="1.2" fill="' + G + '"/>'),
  'gf-cloud': svg('<path d="M14 32 a8 8 0 0 1 -1 -15.9 A11 11 0 0 1 34 13 a8 8 0 0 1 2 19 z" fill="#fff"/>'),
  'gf-database': svg('<ellipse cx="24" cy="9" rx="14" ry="5" fill="#fff"/><path d="M10 9 v22 c0 2.8 6.3 5 14 5 s14 -2.2 14 -5 V9"/><path d="M10 20 c0 2.8 6.3 5 14 5 s14 -2.2 14 -5"/>'),
  'gf-pc': svg('<rect x="7" y="6" width="34" height="22" rx="2" fill="#fff"/><path d="M18 36 h12 M24 28 v8"/>'),
  'gf-wifi': svg('<path d="M8 16 a24 24 0 0 1 32 0 M14 23 a15 15 0 0 1 20 0 M19.5 29.5 a7 7 0 0 1 9 0"/><circle cx="24" cy="35" r="2" fill="' + G + '"/>'),
  'gf-camera': svg('<rect x="4" y="14" width="26" height="14" rx="3" fill="#fff"/><path d="M30 18 l13 -6 v18 l-13 -6"/><circle cx="15" cy="21" r="4"/>'),
  // Nhà máy / kỹ thuật
  'gf-tank': svg('<path d="M12 8 h24 v24 a4 4 0 0 1 -4 4 h-16 a4 4 0 0 1 -4 -4 z" fill="#fff"/><path d="M12 16 c4 -3 8 3 12 0 c4 -3 8 3 12 0" stroke="#0284c7"/><path d="M18 8 V4 h12 v4"/>'),
  'gf-pump': svg('<circle cx="20" cy="22" r="13" fill="#fff"/><path d="M20 22 L20 12 M20 22 L29 27 M20 22 L11 27"/><path d="M33 14 h9 v-6 M33 30 h9 v6"/>'),
  'gf-valve': svg('<polygon points="6,12 24,20 6,28" fill="#fff"/><polygon points="42,12 24,20 42,28" fill="#fff"/><path d="M24 20 V8 M16 8 h16"/>'),
  'gf-conveyor': svg('<rect x="3" y="16" width="42" height="9" rx="4.5" fill="#fff"/><circle cx="11" cy="20.5" r="2.4"/><circle cx="24" cy="20.5" r="2.4"/><circle cx="37" cy="20.5" r="2.4"/><rect x="12" y="6" width="9" height="8"/><path d="M10 25 l-3 9 M38 25 l3 9"/>'),
  'gf-sensor': svg('<circle cx="24" cy="22" r="14" fill="#fff"/><path d="M24 22 L31 14"/><path d="M14 30 a14 14 0 0 1 20 0" stroke-dasharray="3 3"/><path d="M24 36 v-4"/>'),
  'gf-panel': svg('<rect x="12" y="3" width="24" height="34" rx="2" fill="#fff"/><rect x="17" y="8" width="14" height="9"/><circle cx="20" cy="24" r="2" fill="#16a34a" stroke="#16a34a"/><circle cx="28" cy="24" r="2" fill="#dc2626" stroke="#dc2626"/><path d="M18 32 h12"/>'),
  'gf-power': svg('<path d="M26 3 L12 23 h9 L20 37 L36 16 h-10 z" fill="#fef3c7" stroke="#d97706"/>'),
  'gf-zone': svg('<rect x="4" y="6" width="40" height="28" rx="3" fill="rgba(10,91,53,0.05)" stroke-dasharray="5 4"/>'),
  // Tổ chức
  'gf-user': svg('<circle cx="24" cy="13" r="7" fill="#fff"/><path d="M10 36 a14 10 0 0 1 28 0" fill="#fff"/>'),
  'gf-sticky': svg('<path d="M10 4 h28 v24 l-8 8 h-20 z" fill="#fef9c3" stroke="#d97706"/><path d="M38 28 h-8 v8" stroke="#d97706"/><path d="M16 13 h16 M16 20 h12" stroke="#d97706"/>'),
  'gf-arrow': svg('<path d="M6 16 h24 V8 l14 12 -14 12 v-8 H6 z" fill="#e7f2ec"/>'),
}

class GfHtmlNode extends HtmlNode {
  shouldUpdate() { return true }
  setHtml(rootEl) {
    const { model } = this.props
    const p = model.properties || {}
    const st = p.style || {}
    const ts = p.textStyle || {}
    const icon = ICONS[model.type] || ''
    const label = model.text?.value || ''
    const fill = st.fill || 'transparent'
    const stroke = st.stroke || G
    rootEl.innerHTML = ''
    const wrap = document.createElement('div')
    wrap.style.cssText = [
      'width:100%', 'height:100%', 'display:flex', 'flex-direction:column',
      'align-items:center', 'justify-content:center', 'gap:2px',
      'box-sizing:border-box', 'padding:2px', 'overflow:hidden',
      `background:${fill === '#ffffff' ? 'transparent' : fill}`,
      'border-radius:8px',
    ].join(';')
    if (icon) {
      const ic = document.createElement('div')
      ic.style.cssText = 'flex:1;min-height:0;width:100%;pointer-events:none'
      ic.innerHTML = icon.replaceAll(G, stroke)
      wrap.appendChild(ic)
    }
    if (label) {
      const lb = document.createElement('div')
      lb.textContent = label
      lb.style.cssText = [
        'pointer-events:none', 'text-align:center', 'line-height:1.15',
        `font-size:${ts.fontSize || 12}px`,
        `font-weight:${ts.fontWeight || 500}`,
        `color:${ts.color || '#1e293b'}`,
        'white-space:pre-wrap', 'word-break:break-word', 'max-width:100%',
      ].join(';')
      wrap.appendChild(lb)
    }
    rootEl.appendChild(wrap)
  }
}

class GfHtmlModel extends HtmlNodeModel {
  setAttributes() {
    const p = this.properties || {}
    this.width = p.width || 84
    this.height = p.height || 72
    this.text.editable = true
  }
  getNodeStyle() {
    const style = super.getNodeStyle()
    style.fill = 'transparent'
    style.stroke = 'transparent'
    return style
  }
}

// Thẻ chức danh: tên + chức vụ (2 dòng, sửa qua properties orgName/orgTitle hoặc text)
class GfOrgNode extends HtmlNode {
  shouldUpdate() { return true }
  setHtml(rootEl) {
    const { model } = this.props
    const p = model.properties || {}
    const st = p.style || {}
    rootEl.innerHTML = ''
    const wrap = document.createElement('div')
    wrap.style.cssText = [
      'width:100%', 'height:100%', 'box-sizing:border-box', 'overflow:hidden',
      `background:${st.fill || '#ffffff'}`,
      `border:${st.strokeWidth || 1.6}px solid ${st.stroke || G}`,
      'border-radius:10px', 'display:flex', 'flex-direction:column',
      'align-items:center', 'justify-content:center', 'gap:1px', 'padding:4px 6px',
    ].join(';')
    const name = document.createElement('div')
    name.textContent = model.text?.value || 'Họ tên'
    name.style.cssText = 'font-size:13px;font-weight:700;color:#0f172a;text-align:center;line-height:1.2;pointer-events:none'
    const sub = document.createElement('div')
    sub.textContent = p.orgTitle || 'Chức vụ / Bộ phận'
    sub.style.cssText = 'font-size:11px;color:#64748b;text-align:center;line-height:1.2;pointer-events:none'
    wrap.appendChild(name)
    wrap.appendChild(sub)
    rootEl.appendChild(wrap)
  }
}
class GfOrgModel extends HtmlNodeModel {
  setAttributes() {
    const p = this.properties || {}
    this.width = p.width || 150
    this.height = p.height || 62
    this.text.editable = true
  }
  getNodeStyle() {
    const s = super.getNodeStyle()
    s.fill = 'transparent'; s.stroke = 'transparent'
    return s
  }
}

export function registerStencils(lf) {
  Object.keys(ICONS).forEach((type) => {
    lf.register({ type, view: GfHtmlNode, model: GfHtmlModel })
  })
  lf.register({ type: 'gf-org-card', view: GfOrgNode, model: GfOrgModel })
}

// Định nghĩa thư viện theo tab: {type, label, text, width, height, properties}
export const STENCIL_TABS = [
  {
    key: 'process', label: 'Quy trình',
    items: [
      { type: 'rect', label: 'Quy trình', text: 'Quy trình', width: 130, height: 54, properties: { radius: 10 } },
      { type: 'diamond', label: 'Điều kiện', text: 'Điều kiện?', width: 120, height: 76 },
      { type: 'ellipse', label: 'Bắt đầu/Kết thúc', text: 'Bắt đầu', width: 130, height: 54 },
      { type: 'gf-parallelogram', label: 'Dữ liệu I/O', text: 'Dữ liệu', width: 120, height: 64 },
      { type: 'gf-document', label: 'Tài liệu', text: 'Tài liệu', width: 104, height: 76 },
      { type: 'gf-multi-document', label: 'Nhiều tài liệu', text: 'Hồ sơ', width: 110, height: 76 },
      { type: 'gf-subprocess', label: 'Quy trình con', text: 'Quy trình con', width: 140, height: 62 },
      { type: 'gf-delay', label: 'Trì hoãn', text: 'Chờ', width: 110, height: 64 },
      { type: 'gf-connector', label: 'Điểm nối', text: '', width: 44, height: 44 },
      { type: 'dynamic-group', label: 'Khung làn (Swimlane)', text: 'Phòng ban', width: 460, height: 300, swimlane: true },
    ],
  },
  {
    key: 'network', label: 'Mạng/IT',
    items: [
      { type: 'gf-router', label: 'Router', text: 'Router' },
      { type: 'gf-switch', label: 'Switch mạng', text: 'Switch' },
      { type: 'gf-firewall', label: 'Firewall', text: 'Firewall' },
      { type: 'gf-server', label: 'Server', text: 'Server' },
      { type: 'gf-rack', label: 'Tủ Rack', text: 'Tủ Rack' },
      { type: 'gf-cloud', label: 'Đám mây/Internet', text: 'Internet' },
      { type: 'gf-database', label: 'Cơ sở dữ liệu', text: 'Database' },
      { type: 'gf-pc', label: 'Máy tính trạm', text: 'PC' },
      { type: 'gf-wifi', label: 'Wi-Fi AP', text: 'Wi-Fi AP' },
      { type: 'gf-camera', label: 'Camera', text: 'Camera' },
    ],
  },
  {
    key: 'factory', label: 'Nhà máy',
    items: [
      { type: 'gf-tank', label: 'Bồn chứa/Silo', text: 'Bồn chứa' },
      { type: 'gf-pump', label: 'Máy bơm/Động cơ', text: 'Máy bơm' },
      { type: 'gf-valve', label: 'Van công nghiệp', text: 'Van' },
      { type: 'gf-conveyor', label: 'Băng chuyền', text: 'Băng chuyền', width: 110 },
      { type: 'gf-sensor', label: 'Cảm biến/Đồng hồ', text: 'Cảm biến' },
      { type: 'gf-panel', label: 'Tủ điện điều khiển', text: 'Tủ điện' },
      { type: 'gf-power', label: 'Nguồn điện/Tiếp địa', text: 'Nguồn điện' },
      { type: 'gf-zone', label: 'Khu vực/Kệ kho', text: 'Khu vực', width: 220, height: 150 },
    ],
  },
  {
    key: 'org', label: 'Tổ chức',
    items: [
      { type: 'gf-org-card', label: 'Thẻ chức danh', text: 'Họ tên', width: 150, height: 62 },
      { type: 'gf-user', label: 'Người dùng', text: 'Người dùng' },
      { type: 'gf-sticky', label: 'Ghi chú', text: 'Ghi chú' },
      { type: 'gf-arrow', label: 'Mũi tên khối', text: '', width: 110, height: 56 },
      { type: 'text', label: 'Văn bản', text: 'Văn bản', width: 110, height: 36 },
    ],
  },
]

export function stencilNodeConfig(item, x, y) {
  const properties = { ...(item.properties || {}) }
  if (item.width) properties.width = item.width
  if (item.height) properties.height = item.height
  if (item.swimlane) {
    properties.children = []
    properties.collapsible = false
    properties.isRestrict = false
  }
  return { type: item.type, x, y, text: item.text, properties }
}

// Cạnh tùy biến: mũi tên theo properties.arrowMode (end | both | none)
import {
  PolylineEdge, PolylineEdgeModel, LineEdge, LineEdgeModel,
  BezierEdge, BezierEdgeModel,
} from '@logicflow/core'

function arrowModel(Base) {
  return class extends Base {
    getArrowStyle() {
      const style = super.getArrowStyle()
      const mode = this.properties?.arrowMode || 'end'
      style.startArrowType = mode === 'both' ? 'solid' : 'none'
      style.endArrowType = mode === 'none' ? 'none' : 'solid'
      return style
    }
  }
}

export function registerEdges(lf) {
  lf.register({ type: 'gf-polyline', view: PolylineEdge, model: arrowModel(PolylineEdgeModel) })
  lf.register({ type: 'gf-line', view: LineEdge, model: arrowModel(LineEdgeModel) })
  lf.register({ type: 'gf-bezier', view: BezierEdge, model: arrowModel(BezierEdgeModel) })
}

// Icon hiển thị trong panel cho khối built-in (không phải node type)
export const PANEL_ICONS = {
  rect: svg('<rect x="5" y="9" width="38" height="22" rx="5" fill="#fff"/>'),
  diamond: svg('<polygon points="24,4 43,20 24,36 5,20" fill="#fff"/>'),
  ellipse: svg('<ellipse cx="24" cy="20" rx="19" ry="12" fill="#fff"/>'),
  text: svg('<text x="24" y="28" font-size="20" font-weight="700" text-anchor="middle" fill="' + G + '" stroke="none">T</text>'),
  'dynamic-group': svg('<rect x="4" y="5" width="40" height="30" rx="3" fill="rgba(10,91,53,0.06)"/><path d="M4 14 h40"/><rect x="9" y="19" width="13" height="9" rx="2" fill="#fff"/><rect x="27" y="19" width="13" height="9" rx="2" fill="#fff"/>'),
}
