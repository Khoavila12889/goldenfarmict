import React, { useEffect, useRef, useState, useCallback } from 'react'
import { PenTool, Save, ImageDown, Check, Trash2 } from 'lucide-react'
import LogicFlow from '@logicflow/core'
import { DndPanel, SelectionSelect, Control, Menu, Snapshot } from '@logicflow/extension'
import '@logicflow/core/dist/index.css'
import '@logicflow/extension/lib/index.css'

const LS_KEY = 'gf_diagram_logicflow'
const LS_NAME = 'gf_diagram_name'

const COLORS = {
  primary: '#0a5b35',
  primaryHover: '#084729',
  border: '#e2e8f0',
  text: '#1e293b',
  textMuted: '#64748b',
}

const svgIcon = (inner) =>
  'data:image/svg+xml;utf8,' + encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="36" height="28" viewBox="0 0 36 28">${inner}</svg>`)

const PATTERN_ITEMS = [
  {
    type: 'rect', text: 'Quy trình', label: 'Quy trình',
    icon: svgIcon('<rect x="3" y="5" width="30" height="18" rx="2" fill="#fff" stroke="#0a5b35" stroke-width="1.6"/>'),
  },
  {
    type: 'diamond', text: 'Điều kiện?', label: 'Điều kiện',
    icon: svgIcon('<polygon points="18,2 34,14 18,26 2,14" fill="#fff" stroke="#0a5b35" stroke-width="1.6"/>'),
  },
  {
    type: 'ellipse', text: 'Bắt đầu', label: 'Bắt đầu/Kết thúc',
    icon: svgIcon('<ellipse cx="18" cy="14" rx="16" ry="11" fill="#fff" stroke="#0a5b35" stroke-width="1.6"/>'),
  },
  {
    type: 'circle', text: '', label: 'Hình tròn',
    icon: svgIcon('<circle cx="18" cy="14" r="11" fill="#fff" stroke="#0a5b35" stroke-width="1.6"/>'),
  },
  {
    type: 'text', text: 'Văn bản', label: 'Văn bản',
    icon: svgIcon('<text x="18" y="20" font-size="16" font-weight="600" text-anchor="middle" fill="#0a5b35">T</text>'),
  },
]

const DEFAULT_DATA = {
  nodes: [
    { id: 'n1', type: 'ellipse', x: 220, y: 90, text: 'Bắt đầu' },
    { id: 'n2', type: 'rect', x: 220, y: 200, text: 'Quy trình' },
    { id: 'n3', type: 'diamond', x: 220, y: 320, text: 'Điều kiện?' },
    { id: 'n4', type: 'ellipse', x: 220, y: 440, text: 'Kết thúc' },
  ],
  edges: [
    { id: 'e1', type: 'polyline', sourceNodeId: 'n1', targetNodeId: 'n2' },
    { id: 'e2', type: 'polyline', sourceNodeId: 'n2', targetNodeId: 'n3' },
    { id: 'e3', type: 'polyline', sourceNodeId: 'n3', targetNodeId: 'n4', text: 'Đúng' },
  ],
}

export default function ToolsDrawio() {
  const containerRef = useRef(null)
  const lfRef = useRef(null)
  const [fileName, setFileName] = useState(() => localStorage.getItem(LS_NAME) || 'So_do_1')
  const [saved, setSaved] = useState(false)

  useEffect(() => {
    if (!containerRef.current || lfRef.current) return
    const lf = new LogicFlow({
      container: containerRef.current,
      grid: { size: 10, visible: true, type: 'dot', config: { color: '#d7e3dc' } },
      background: { backgroundColor: '#fbfdfc' },
      edgeType: 'polyline',
      keyboard: { enabled: true },
      nodeTextEdit: true,
      edgeTextEdit: true,
      plugins: [DndPanel, SelectionSelect, Control, Menu, Snapshot],
      pluginsOptions: {
        control: { autoExpand: false },
      },
    })
    lf.setTheme({
      baseNode: { stroke: '#0a5b35', strokeWidth: 1.6, fill: '#ffffff' },
      baseEdge: { stroke: '#475569', strokeWidth: 1.6 },
      nodeText: { color: '#1e293b', fontSize: 13 },
      edgeText: { color: '#334155', fontSize: 12, background: { fill: '#ffffff' } },
      anchor: { fill: '#0a5b35', stroke: '#0a5b35' },
      outline: { stroke: '#0a5b35', hover: { stroke: '#0a5b35' } },
    })
    lf.extension.dndPanel.setPatternItems(PATTERN_ITEMS)
    lf.extension.menu.setMenuConfig({
      nodeMenu: [
        { text: 'Sửa chữ', callback(node) { lf.editText(node.id) } },
        { text: 'Xóa', callback(node) { lf.deleteNode(node.id) } },
      ],
      edgeMenu: [
        { text: 'Sửa chữ', callback(edge) { lf.editText(edge.id) } },
        { text: 'Xóa', callback(edge) { lf.deleteEdge(edge.id) } },
      ],
      graphMenu: [],
    })

    let data = DEFAULT_DATA
    try {
      const raw = localStorage.getItem(LS_KEY)
      if (raw) data = JSON.parse(raw)
    } catch { /* dữ liệu cũ hỏng: dùng mẫu */ }
    lf.render(data)
    lfRef.current = lf
    return () => { lf.destroy(); lfRef.current = null }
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
    try {
      lf.getSnapshot(fileName || 'so_do', { backgroundColor: '#ffffff' })
    } catch {
      lf.extension?.snapshot?.getSnapshot?.(fileName || 'so_do')
    }
  }, [fileName])

  const handleClear = useCallback(() => {
    const lf = lfRef.current
    if (!lf) return
    if (window.confirm('Xóa toàn bộ sơ đồ trên canvas?')) {
      lf.clearData()
      localStorage.removeItem(LS_KEY)
    }
  }, [])

  return (
    <div className="lf-page">
      <style>{`
        .lf-page {
          display: flex; flex-direction: column;
          height: calc(100dvh - 52px - max(env(safe-area-inset-top, 0px), 30px));
          background: #f4f7f6;
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        }
        .lf-toolbar {
          display: flex; align-items: center; gap: 8px;
          padding: 8px 12px; background: #fff;
          border-bottom: 1px solid ${COLORS.border}; flex-shrink: 0;
        }
        .lf-title {
          display: flex; align-items: center; gap: 8px;
          font-size: 15px; font-weight: 600; color: ${COLORS.text};
          white-space: nowrap;
        }
        .lf-icon-circle {
          width: 32px; height: 32px; border-radius: 9px; background: ${COLORS.primary};
          display: flex; align-items: center; justify-content: center; flex-shrink: 0;
        }
        .lf-name {
          flex: 0 1 220px; min-width: 0; padding: 7px 10px; font-size: 14px;
          border: 1px solid ${COLORS.border}; border-radius: 8px; outline: none;
          background: #f8fafc; color: ${COLORS.text}; font-weight: 500;
        }
        .lf-btn {
          display: inline-flex; align-items: center; gap: 6px;
          height: 38px; padding: 0 14px; font-size: 13.5px; font-weight: 600;
          border-radius: 9px; cursor: pointer; white-space: nowrap;
          border: 1px solid ${COLORS.border}; background: #fff; color: ${COLORS.text};
        }
        .lf-btn-primary { background: ${COLORS.primary}; border-color: ${COLORS.primary}; color: #fff; }
        .lf-btn-primary:active { background: ${COLORS.primaryHover}; }
        .lf-canvas-wrap { flex: 1; position: relative; min-height: 0; }
        .lf-canvas { position: absolute; inset: 0; }
        /* DndPanel: thanh hình khối bên trái (desktop) */
        .lf-dndpanel {
          background: #fff; border-right: 1px solid ${COLORS.border};
          padding: 10px 4px; width: 76px;
        }
        @media (max-width: 768px) {
          .lf-title span { display: none; }
          .lf-btn { padding: 0 10px; }
          .lf-btn .lf-btn-label { display: none; }
          /* Mobile: DndPanel thành thanh trượt ngang ở đáy canvas */
          .lf-dndpanel {
            top: auto !important; bottom: 0; left: 0; right: 0;
            width: auto; height: 74px;
            display: flex; flex-direction: row; align-items: center;
            overflow-x: auto; overflow-y: hidden;
            border-right: none; border-top: 1px solid ${COLORS.border};
            padding: 4px 8px calc(env(safe-area-inset-bottom, 0px) + 4px);
          }
          .lf-dnd-item { flex: none; }
        }
      `}</style>
      <div className="lf-toolbar">
        <div className="lf-title">
          <div className="lf-icon-circle"><PenTool size={16} color="#fff" /></div>
          <span>Vẽ sơ đồ</span>
        </div>
        <input
          className="lf-name"
          type="text"
          value={fileName}
          onChange={(e) => setFileName(e.target.value)}
          placeholder="Tên sơ đồ..."
          spellCheck={false}
        />
        <div style={{ flex: 1 }} />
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
      </div>
      <div className="lf-canvas-wrap">
        <div className="lf-canvas" ref={containerRef} />
      </div>
    </div>
  )
}
