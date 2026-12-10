import React, { useEffect, useRef, useState, useCallback } from 'react'
import { getServerOrigin } from '../services/api'
import { PenTool, Save, ImageDown, Check, Trash2, Search, X, Shapes } from 'lucide-react'
import LogicFlow from '@logicflow/core'
import {
  SelectionSelect, Control, Menu, Snapshot, DynamicGroup, NodeResize,
} from '@logicflow/extension'
import '@logicflow/core/dist/index.css'
import '@logicflow/extension/lib/index.css'
import { registerStencils, registerEdges, STENCIL_TABS, stencilNodeConfig, ICONS, PANEL_ICONS } from './diagram/stencils'

const LS_KEY = 'gf_diagram_logicflow'
const LS_NAME = 'gf_diagram_name'
const BRAND = '#0a5b35'

const DEFAULT_DATA = {
  nodes: [
    { id: 'n1', type: 'ellipse', x: 240, y: 90, text: 'Bắt đầu' },
    { id: 'n2', type: 'rect', x: 240, y: 200, text: 'Quy trình', properties: { width: 130, height: 54, radius: 10 } },
    { id: 'n3', type: 'diamond', x: 240, y: 320, text: 'Điều kiện?' },
    { id: 'n4', type: 'ellipse', x: 240, y: 440, text: 'Kết thúc' },
  ],
  edges: [
    { id: 'e1', type: 'polyline', sourceNodeId: 'n1', targetNodeId: 'n2' },
    { id: 'e2', type: 'polyline', sourceNodeId: 'n2', targetNodeId: 'n3' },
    { id: 'e3', type: 'polyline', sourceNodeId: 'n3', targetNodeId: 'n4', text: 'Đúng' },
  ],
}

const SWATCHES = ['#ffffff', '#e7f2ec', '#fef9c3', '#fee2e2', '#dbeafe', '#f3e8ff', '#ffedd5', '#f1f5f9']
const STROKES = ['#0a5b35', '#1e293b', '#64748b', '#dc2626', '#d97706', '#0284c7', '#7c3aed']

export default function ToolsDrawio() {
  const containerRef = useRef(null)
  const lfRef = useRef(null)
  const clipboardRef = useRef(null)
  const [engine, setEngine] = useState(() => localStorage.getItem('gf_diagram_engine') || 'diacraft')
  const [fileName, setFileName] = useState(() => localStorage.getItem(LS_NAME) || 'So_do_1')
  const [saved, setSaved] = useState(false)
  const [tab, setTab] = useState('process')
  const [search, setSearch] = useState('')
  const [panelOpen, setPanelOpen] = useState(false)
  const [selected, setSelected] = useState(null) // {id, kind:'node'|'edge'}
  const [inspTab, setInspTab] = useState('style')
  const [, setTick] = useState(0)
  const refresh = useCallback(() => setTick((t) => t + 1), [])

  useEffect(() => {
    if (engine !== 'logicflow') return
    if (!containerRef.current || lfRef.current) return
    const lf = new LogicFlow({
      container: containerRef.current,
      grid: { size: 10, visible: true, type: 'dot', config: { color: '#d7e3dc' } },
      background: { backgroundColor: '#fbfdfc' },
      edgeType: 'gf-polyline',
      snapline: true,
      allowResize: true,
      keyboard: {
        enabled: true,
        shortcuts: [
          {
            keys: ['ctrl + c', 'cmd + c'],
            callback: () => {
              const sel = lf.getSelectElements()
              if (sel.nodes.length || sel.edges.length) clipboardRef.current = sel
            },
          },
          {
            keys: ['ctrl + v', 'cmd + v'],
            callback: () => {
              const data = clipboardRef.current
              if (!data) return
              const idMap = {}
              data.nodes.forEach((n) => {
                const copy = lf.addNode({
                  ...n, id: undefined, x: n.x + 30, y: n.y + 30,
                  properties: JSON.parse(JSON.stringify(n.properties || {})),
                })
                idMap[n.id] = copy.id
              })
              data.edges.forEach((e) => {
                if (idMap[e.sourceNodeId] && idMap[e.targetNodeId]) {
                  lf.addEdge({
                    ...e, id: undefined,
                    sourceNodeId: idMap[e.sourceNodeId],
                    targetNodeId: idMap[e.targetNodeId],
                    properties: JSON.parse(JSON.stringify(e.properties || {})),
                  })
                }
              })
            },
          },
        ],
      },
      nodeTextEdit: true,
      edgeTextEdit: true,
      plugins: [SelectionSelect, Control, Menu, Snapshot, DynamicGroup, NodeResize],
    })
    registerStencils(lf)
    registerEdges(lf)
    lf.setTheme({
      baseNode: { stroke: BRAND, strokeWidth: 1.6, fill: '#ffffff' },
      baseEdge: { stroke: '#475569', strokeWidth: 1.6 },
      nodeText: { color: '#1e293b', fontSize: 13 },
      edgeText: { color: '#334155', fontSize: 12, background: { fill: '#ffffff' } },
      anchor: { fill: BRAND, stroke: BRAND },
      outline: { stroke: BRAND, hover: { stroke: BRAND } },
      snapline: { stroke: '#22c55e', strokeWidth: 1 },
    })

    // Control: Việt hóa
    const control = lf.extension.control
    if (control) {
      ;['zoom-out', 'zoom-in', 'reset', 'undo', 'redo'].forEach((k) => control.removeItem(k))
      control.addItem({ key: 'zoom-out', iconClass: 'lf-control-zoomOut', title: 'Thu nhỏ', text: 'Thu nhỏ', onClick: () => lf.zoom(false) })
      control.addItem({ key: 'zoom-in', iconClass: 'lf-control-zoomIn', title: 'Phóng to', text: 'Phóng to', onClick: () => lf.zoom(true) })
      control.addItem({ key: 'reset', iconClass: 'lf-control-fit', title: 'Vừa khung', text: 'Vừa khung', onClick: () => lf.fitView() })
      control.addItem({ key: 'undo', iconClass: 'lf-control-undo', title: 'Hoàn tác', text: 'Hoàn tác', onClick: () => lf.undo() })
      control.addItem({ key: 'redo', iconClass: 'lf-control-redo', title: 'Làm lại', text: 'Làm lại', onClick: () => lf.redo() })
    }

    const duplicate = (node) => {
      const data = lf.getNodeDataById(node.id)
      if (data) {
        lf.addNode({
          ...data, id: undefined, x: data.x + 30, y: data.y + 30,
          properties: JSON.parse(JSON.stringify(data.properties || {})),
        })
      }
    }
    lf.extension.menu.setMenuConfig({
      nodeMenu: [
        { text: 'Nhân bản', callback: duplicate },
        { text: 'Sửa chữ', callback(node) { lf.editText(node.id) } },
        { text: 'Đưa lên trên', callback(node) { lf.setElementZIndex(node.id, 'top') } },
        { text: 'Đưa xuống dưới', callback(node) { lf.setElementZIndex(node.id, 'bottom') } },
        { text: 'Xóa', callback(node) { lf.deleteNode(node.id) } },
      ],
      edgeMenu: [
        { text: 'Sửa chữ', callback(edge) { lf.editText(edge.id) } },
        { text: 'Đưa lên trên', callback(edge) { lf.setElementZIndex(edge.id, 'top') } },
        { text: 'Đưa xuống dưới', callback(edge) { lf.setElementZIndex(edge.id, 'bottom') } },
        { text: 'Xóa', callback(edge) { lf.deleteEdge(edge.id) } },
      ],
      graphMenu: [],
    })

    lf.on('node:click', ({ data }) => { setSelected({ id: data.id, kind: 'node' }); refresh() })
    lf.on('edge:click', ({ data }) => { setSelected({ id: data.id, kind: 'edge' }); refresh() })
    lf.on('blank:click', () => setSelected(null))
    lf.on('node:delete,edge:delete', () => setSelected(null))

    let data = DEFAULT_DATA
    try {
      const raw = localStorage.getItem(LS_KEY)
      if (raw) data = JSON.parse(raw)
    } catch { /* dùng mẫu */ }
    lf.render(data)
    lfRef.current = lf
    return () => { lf.destroy(); lfRef.current = null }
  }, [refresh])

  const addStencil = useCallback((item) => {
    const lf = lfRef.current
    if (!lf) return
    const { width, height } = containerRef.current.getBoundingClientRect()
    const point = lf.getPointByClient(width / 2, height / 2)
    const pos = point?.canvasOverlayPosition || { x: 300, y: 250 }
    lf.addNode(stencilNodeConfig(item, Math.round(pos.x), Math.round(pos.y)))
    if (window.innerWidth < 768) setPanelOpen(false)
  }, [engine])

  const onStencilMouseDown = useCallback((item) => (e) => {
    const lf = lfRef.current
    if (!lf || e.pointerType === 'touch') return
    lf.dnd.startDrag(stencilNodeConfig(item, 0, 0))
  }, [])

  const handleSave = useCallback(() => {
    const lf = lfRef.current
    if (!lf) return
    const data = lf.getGraphData()
    localStorage.setItem(LS_KEY, JSON.stringify(data))
    localStorage.setItem(LS_NAME, fileName || 'So_do')
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${fileName || 'so_do'}.json`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    setTimeout(() => URL.revokeObjectURL(url), 2000)
    setSaved(true)
    setTimeout(() => setSaved(false), 1800)
  }, [fileName])

  const handlePng = useCallback(() => {
    const lf = lfRef.current
    if (!lf) return
    try { lf.getSnapshot(fileName || 'so_do', { backgroundColor: '#ffffff' }) } catch { /* noop */ }
  }, [fileName])

  const handleClear = useCallback(() => {
    const lf = lfRef.current
    if (!lf) return
    if (window.confirm('Xóa toàn bộ sơ đồ trên canvas?')) {
      lf.clearData()
      localStorage.removeItem(LS_KEY)
      setSelected(null)
    }
  }, [])

  // ----- Inspector helpers -----
  const lf = lfRef.current
  const selModel = selected && lf
    ? (selected.kind === 'node' ? lf.getNodeModelById(selected.id) : lf.getEdgeModelById(selected.id))
    : null
  const selProps = selModel?.properties || {}
  const selStyle = selProps.style || {}
  const selTextStyle = selProps.textStyle || {}
  const shapeData = selProps.shapeData || {}

  const setProp = (patch) => {
    if (!lf || !selected) return
    lf.setProperties(selected.id, patch)
    refresh()
  }
  const setStyle = (patch) => setProp({ style: { ...selStyle, ...patch } })
  const setTextStyle = (patch) => setProp({ textStyle: { ...selTextStyle, ...patch } })
  const setShapeData = (key, value) => setProp({ shapeData: { ...shapeData, [key]: value } })

  const changeEdgeType = (type) => {
    if (!lf || !selected || selected.kind !== 'edge') return
    const data = lf.getEdgeDataById(selected.id)
    if (!data) return
    lf.deleteEdge(selected.id)
    const edge = lf.addEdge({ ...data, id: undefined, type: `gf-${type}` })
    setSelected({ id: edge.id, kind: 'edge' })
    refresh()
  }
  const setArrow = (mode) => {
    if (!lf || !selected || selected.kind !== 'edge') return
    const data = lf.getEdgeDataById(selected.id)
    if (!data) return
    if (!data.type.startsWith('gf-')) {
      // Cạnh cũ (polyline/line/bezier): chuyển sang loại gf- để điều khiển mũi tên
      lf.deleteEdge(selected.id)
      const edge = lf.addEdge({
        ...data, id: undefined, type: `gf-${data.type}`,
        properties: { ...(data.properties || {}), arrowMode: mode },
      })
      setSelected({ id: edge.id, kind: 'edge' })
      refresh()
      return
    }
    setProp({ arrowMode: mode })
  }

  const norm = (s) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd')
  const visibleTabs = STENCIL_TABS.map((t) => ({
    ...t,
    items: search
      ? t.items.filter((i) => norm(i.label).includes(norm(search)))
      : t.items,
  })).filter((t) => !search || t.items.length)
  const activeTab = visibleTabs.find((t) => t.key === tab) || visibleTabs[0]

  return (
    <div className="lf-page">
      <style>{`
        .lf-page { display:flex; flex-direction:column;
          height: calc(100dvh - 52px - max(env(safe-area-inset-top, 0px), 30px));
          background:#f4f7f6; font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; }
        .lf-engine-toggle { display:flex; background:#eef4f0; border-radius:9px; padding:2px; flex-shrink:0; }
        .lf-engine-toggle button { border:none; background:transparent; padding:6px 10px;
          font-size:12.5px; font-weight:600; color:#64748b; border-radius:7px; cursor:pointer; }
        .lf-engine-toggle button.active { background:#0a5b35; color:#fff; }
        .lf-toolbar { display:flex; align-items:center; gap:8px; padding:8px 12px;
          background:#fff; border-bottom:1px solid #e2e8f0; flex-shrink:0; }
        .lf-title { display:flex; align-items:center; gap:8px; font-size:15px;
          font-weight:600; color:#1e293b; white-space:nowrap; }
        .lf-icon-circle { width:32px; height:32px; border-radius:9px; background:${BRAND};
          display:flex; align-items:center; justify-content:center; flex-shrink:0; }
        .lf-name { flex:0 1 220px; min-width:0; padding:7px 10px; font-size:14px;
          border:1px solid #e2e8f0; border-radius:8px; outline:none; background:#f8fafc;
          color:#1e293b; font-weight:500; }
        .lf-btn { display:inline-flex; align-items:center; gap:6px; height:38px; padding:0 14px;
          font-size:13.5px; font-weight:600; border-radius:9px; cursor:pointer; white-space:nowrap;
          border:1px solid #e2e8f0; background:#fff; color:#1e293b; }
        .lf-btn-primary { background:${BRAND}; border-color:${BRAND}; color:#fff; }
        .lf-body { flex:1; display:flex; min-height:0; position:relative; }
        .lf-stencils { width:196px; flex-shrink:0; background:#fff; border-right:1px solid #e2e8f0;
          display:flex; flex-direction:column; min-height:0; }
        .lf-search { display:flex; align-items:center; gap:6px; margin:10px 10px 6px;
          border:1px solid #e2e8f0; border-radius:8px; padding:6px 8px; background:#f8fafc; }
        .lf-search input { border:none; outline:none; background:transparent; width:100%;
          font-size:13px; color:#1e293b; }
        .lf-tabs { display:flex; flex-wrap:wrap; gap:4px; padding:4px 10px 8px; }
        .lf-tab { border:1px solid #e2e8f0; background:#fff; color:#475569; font-size:12px;
          font-weight:600; padding:5px 9px; border-radius:999px; cursor:pointer; }
        .lf-tab.active { background:${BRAND}; border-color:${BRAND}; color:#fff; }
        .lf-stencil-grid { flex:1; overflow-y:auto; padding:2px 10px 12px;
          display:grid; grid-template-columns:1fr 1fr; gap:8px; align-content:start; }
        .lf-stencil { border:1px solid #e2e8f0; border-radius:10px; background:#fff;
          padding:8px 4px 6px; cursor:grab; text-align:center; user-select:none;
          touch-action:manipulation; }
        .lf-stencil:active { border-color:${BRAND}; background:#e7f2ec; }
        .lf-stencil-icon { height:38px; pointer-events:none; }
        .lf-stencil-icon svg { max-height:38px; }
        .lf-stencil-label { font-size:11px; color:#475569; margin-top:3px; line-height:1.2;
          pointer-events:none; }
        .lf-canvas-wrap { flex:1; position:relative; min-width:0; }
        .lf-canvas { position:absolute; inset:0; }
        .lf-inspector { width:232px; flex-shrink:0; background:#fff;
          border-left:1px solid #e2e8f0; overflow-y:auto; padding:12px; }
        .lf-insp-head { display:flex; align-items:center; justify-content:space-between;
          font-size:13.5px; font-weight:700; color:#0f172a; margin-bottom:10px; }
        .lf-insp-tabs { display:flex; gap:4px; margin-bottom:12px; }
        .lf-field { margin-bottom:12px; }
        .lf-field > label { display:block; font-size:12px; font-weight:600;
          color:#475569; margin-bottom:5px; }
        .lf-swatches { display:flex; flex-wrap:wrap; gap:5px; align-items:center; }
        .lf-swatch { width:24px; height:24px; border-radius:7px; cursor:pointer;
          border:1px solid #cbd5e1; padding:0; }
        .lf-swatch.active { outline:2px solid ${BRAND}; outline-offset:1px; }
        .lf-seg { display:flex; gap:4px; flex-wrap:wrap; }
        .lf-seg button { border:1px solid #e2e8f0; background:#fff; color:#475569;
          font-size:12px; font-weight:600; padding:6px 9px; border-radius:8px; cursor:pointer; }
        .lf-seg button.active { background:${BRAND}; border-color:${BRAND}; color:#fff; }
        .lf-input { width:100%; box-sizing:border-box; padding:8px 10px; font-size:13.5px;
          border:1px solid #e2e8f0; border-radius:8px; outline:none; background:#f8fafc;
          color:#1e293b; }
        .lf-fab { display:none; }
        @media (max-width: 768px) {
          .lf-title span, .lf-btn .lf-btn-label { display:none; }
          .lf-btn { padding:0 10px; }
          .lf-stencils { position:absolute; left:0; right:0; bottom:0; top:auto; width:auto;
            height:46dvh; z-index:30; border-right:none; border-top:1px solid #e2e8f0;
            border-radius:16px 16px 0 0; box-shadow:0 -8px 30px rgba(15,23,42,0.18);
            transform:translateY(105%); transition:transform 0.25s ease;
            padding-bottom:env(safe-area-inset-bottom, 0px); }
          .lf-stencils.open { transform:translateY(0); }
          .lf-stencil-grid { grid-template-columns:repeat(4, 1fr); }
          .lf-fab { display:inline-flex; position:absolute; left:12px; bottom:14px; z-index:25;
            align-items:center; gap:6px; height:44px; padding:0 16px; border:none;
            border-radius:999px; background:${BRAND}; color:#fff; font-size:13.5px;
            font-weight:700; box-shadow:0 6px 18px rgba(10,91,53,0.4); cursor:pointer; }
          .lf-inspector { position:absolute; left:0; right:0; bottom:0; width:auto;
            max-height:52dvh; z-index:28; border-left:none; border-top:1px solid #e2e8f0;
            border-radius:16px 16px 0 0; box-shadow:0 -8px 30px rgba(15,23,42,0.18);
            padding-bottom:calc(env(safe-area-inset-bottom, 0px) + 12px); }
        }
      `}</style>

      <div className="lf-toolbar">
        <div className="lf-title">
          <div className="lf-icon-circle"><PenTool size={16} color="#fff" /></div>
          <span>Vẽ sơ đồ</span>
        </div>
        <input className="lf-name" type="text" value={fileName}
          onChange={(e) => setFileName(e.target.value)}
          placeholder="Tên sơ đồ..." spellCheck={false} />
        <div style={{ flex: 1 }} />
        <div className="lf-engine-toggle">
          <button className={engine === 'diacraft' ? 'active' : ''}
            onClick={() => { setEngine('diacraft'); localStorage.setItem('gf_diagram_engine', 'diacraft') }}>DiaCraft</button>
          <button className={engine === 'logicflow' ? 'active' : ''}
            onClick={() => { setEngine('logicflow'); localStorage.setItem('gf_diagram_engine', 'logicflow') }}>LogicFlow</button>
        </div>
        {engine === 'logicflow' && (<>
        <button className="lf-btn" onClick={handleClear} title="Xóa toàn bộ">
          <Trash2 size={15} />
        </button>
        <button className="lf-btn" onClick={handlePng} title="Xuất ảnh PNG">
          <ImageDown size={15} /><span className="lf-btn-label">Xuất PNG</span>
        </button>
        <button className="lf-btn lf-btn-primary" onClick={handleSave} title="Lưu sơ đồ">
          {saved ? <Check size={15} /> : <Save size={15} />}
          <span className="lf-btn-label">{saved ? 'Đã lưu!' : 'Lưu sơ đồ'}</span>
        </button>
        </>)}
      </div>

      {engine === 'diacraft' ? (
        <iframe title="DiaCraft" src={`${getServerOrigin()}/diacraft/`}
          style={{ flex: 1, border: 'none', width: '100%', minHeight: 0 }}
          allow="clipboard-read; clipboard-write" />
      ) : (
      <div className="lf-body">
        <aside className={`lf-stencils${panelOpen ? ' open' : ''}`}>
          <div className="lf-search">
            <Search size={14} color="#94a3b8" />
            <input value={search} onChange={(e) => setSearch(e.target.value)}
              placeholder="Tìm ký hiệu..." />
            {panelOpen && (
              <button onClick={() => setPanelOpen(false)} aria-label="Đóng thư viện"
                style={{ border: 'none', background: 'none', cursor: 'pointer', padding: 2 }}>
                <X size={16} color="#64748b" />
              </button>
            )}
          </div>
          <div className="lf-tabs">
            {visibleTabs.map((t) => (
              <button key={t.key}
                className={`lf-tab${activeTab?.key === t.key ? ' active' : ''}`}
                onClick={() => setTab(t.key)}>{t.label}</button>
            ))}
          </div>
          <div className="lf-stencil-grid">
            {(activeTab?.items || []).map((item) => (
              <div key={item.type + item.label} className="lf-stencil"
                title={`${item.label} — kéo thả hoặc chạm để thêm`}
                onPointerDown={onStencilMouseDown(item)}
                onClick={() => { if (window.innerWidth < 768) addStencil(item) }}
                onDoubleClick={() => addStencil(item)}>
                <div className="lf-stencil-icon"
                  dangerouslySetInnerHTML={{
                    __html: ICONS[item.type] || PANEL_ICONS[item.type] || ICONS['gf-document'],
                  }} />
                <div className="lf-stencil-label">{item.label}</div>
              </div>
            ))}
          </div>
        </aside>

        <div className="lf-canvas-wrap">
          <div className="lf-canvas" ref={containerRef} />
          <button className="lf-fab" onClick={() => setPanelOpen(true)}>
            <Shapes size={17} /> Ký hiệu
          </button>
        </div>

        {selected && selModel && (
          <aside className="lf-inspector">
            <div className="lf-insp-head">
              <span>{selected.kind === 'edge' ? 'Đường nối' : 'Hình khối'}</span>
              <button onClick={() => setSelected(null)} aria-label="Đóng thuộc tính"
                style={{ border: 'none', background: 'none', cursor: 'pointer', padding: 2 }}>
                <X size={16} color="#64748b" />
              </button>
            </div>
            <div className="lf-insp-tabs">
              <button className={`lf-tab${inspTab === 'style' ? ' active' : ''}`}
                onClick={() => setInspTab('style')}>Định dạng</button>
              <button className={`lf-tab${inspTab === 'data' ? ' active' : ''}`}
                onClick={() => setInspTab('data')}>Thông số kỹ thuật</button>
            </div>

            {inspTab === 'style' ? (
              <>
                {selected.kind === 'node' && (
                  <div className="lf-field">
                    <label>Màu nền</label>
                    <div className="lf-swatches">
                      {SWATCHES.map((c) => (
                        <button key={c} className={`lf-swatch${selStyle.fill === c ? ' active' : ''}`}
                          style={{ background: c }} onClick={() => setStyle({ fill: c })} />
                      ))}
                      <input type="color" value={selStyle.fill || '#ffffff'}
                        onChange={(e) => setStyle({ fill: e.target.value })}
                        style={{ width: 28, height: 24, border: 'none', padding: 0, background: 'none' }} />
                    </div>
                  </div>
                )}
                <div className="lf-field">
                  <label>Màu viền / nét</label>
                  <div className="lf-swatches">
                    {STROKES.map((c) => (
                      <button key={c} className={`lf-swatch${selStyle.stroke === c ? ' active' : ''}`}
                        style={{ background: c }} onClick={() => setStyle({ stroke: c })} />
                    ))}
                    <input type="color" value={selStyle.stroke || BRAND}
                      onChange={(e) => setStyle({ stroke: e.target.value })}
                      style={{ width: 28, height: 24, border: 'none', padding: 0, background: 'none' }} />
                  </div>
                </div>
                <div className="lf-field">
                  <label>Độ dày nét</label>
                  <div className="lf-seg">
                    {[1, 2, 3].map((w) => (
                      <button key={w}
                        className={(selStyle.strokeWidth || 1.6) === w ? 'active' : ''}
                        onClick={() => setStyle({ strokeWidth: w })}>{w}px</button>
                    ))}
                  </div>
                </div>
                <div className="lf-field">
                  <label>Kiểu nét</label>
                  <div className="lf-seg">
                    {[
                      { v: undefined, label: 'Liền' },
                      { v: '6 4', label: 'Đứt gạch' },
                      { v: '2 3', label: 'Chấm' },
                    ].map((o) => (
                      <button key={o.label}
                        className={(selStyle.strokeDasharray || undefined) === o.v ? 'active' : ''}
                        onClick={() => setStyle({ strokeDasharray: o.v })}>{o.label}</button>
                    ))}
                  </div>
                </div>
                {selected.kind === 'edge' && (
                  <>
                    <div className="lf-field">
                      <label>Kiểu dây</label>
                      <div className="lf-seg">
                        {[
                          { v: 'polyline', label: 'Vuông góc' },
                          { v: 'line', label: 'Thẳng' },
                          { v: 'bezier', label: 'Cong' },
                        ].map((o) => (
                          <button key={o.v}
                            className={selModel.type.replace('gf-', '') === o.v ? 'active' : ''}
                            onClick={() => changeEdgeType(o.v)}>{o.label}</button>
                        ))}
                      </div>
                    </div>
                    <div className="lf-field">
                      <label>Mũi tên</label>
                      <div className="lf-seg">
                        {[
                          { v: 'end', label: '1 chiều' },
                          { v: 'both', label: '2 chiều' },
                          { v: 'none', label: 'Không' },
                        ].map((o) => (
                          <button key={o.v}
                            className={(selProps.arrowMode || 'end') === o.v ? 'active' : ''}
                            onClick={() => setArrow(o.v)}>{o.label}</button>
                        ))}
                      </div>
                    </div>
                  </>
                )}
                <div className="lf-field">
                  <label>Chữ</label>
                  <div className="lf-seg">
                    {[12, 13, 15, 18].map((s) => (
                      <button key={s}
                        className={(selTextStyle.fontSize || 13) === s ? 'active' : ''}
                        onClick={() => setTextStyle({ fontSize: s })}>{s}</button>
                    ))}
                    <button className={selTextStyle.fontWeight === 700 ? 'active' : ''}
                      onClick={() => setTextStyle({ fontWeight: selTextStyle.fontWeight === 700 ? 500 : 700 })}>
                      <b>B</b>
                    </button>
                  </div>
                  <div className="lf-swatches" style={{ marginTop: 6 }}>
                    {STROKES.map((c) => (
                      <button key={c} className={`lf-swatch${selTextStyle.color === c ? ' active' : ''}`}
                        style={{ background: c }} onClick={() => setTextStyle({ color: c })} />
                    ))}
                  </div>
                </div>
                {selModel.type === 'gf-org-card' && (
                  <div className="lf-field">
                    <label>Chức vụ / Bộ phận</label>
                    <input className="lf-input" value={selProps.orgTitle || ''}
                      onChange={(e) => setProp({ orgTitle: e.target.value })}
                      placeholder="VD: Trưởng ca / Sản xuất" />
                  </div>
                )}
              </>
            ) : (
              <>
                {[
                  { key: 'code', label: 'Mã thiết bị / IP', ph: 'VD: PLC-01 / 10.0.0.15' },
                  { key: 'location', label: 'Vị trí đặt', ph: 'VD: Xưởng A, line 2' },
                  { key: 'owner', label: 'Người phụ trách', ph: 'Họ tên / bộ phận' },
                  { key: 'note', label: 'Ghi chú kỹ thuật', ph: 'Thông số, lưu ý...' },
                ].map((f) => (
                  <div className="lf-field" key={f.key}>
                    <label>{f.label}</label>
                    <input className="lf-input" value={shapeData[f.key] || ''}
                      onChange={(e) => setShapeData(f.key, e.target.value)}
                      placeholder={f.ph} />
                  </div>
                ))}
                <p style={{ fontSize: 12, color: '#94a3b8', lineHeight: 1.5, margin: 0 }}>
                  Thông số được lưu kèm khối trong file sơ đồ, mở lại vẫn nguyên.
                </p>
              </>
            )}
          </aside>
        )}
      </div>
      )}
    </div>
  )
}
