import FeedbackBot from '../components/FeedbackBot'
import { isDesktopPc } from '../components/DesktopGate'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import {
  Send, ExternalLink, FileText, FileSpreadsheet, Folder, Package, BookOpen,
  Newspaper, TrendingUp, Sparkles, ShieldCheck, Factory, Users, Wallet,
  ListTodo, CalendarCheck, Ticket, Clock, Check, Copy, ThumbsUp, ThumbsDown,
  MessageSquarePlus, History, Trash2, Square, RotateCw, X, MessageSquare,
  Eye, FileCode, ArrowLeft,
} from 'lucide-react'
import api, { apiErrorMessage, apiUrl } from '../services/api'
import PhosphorDuotoneIcon from '../components/PhosphorDuotoneIcon'
import { formatVnDatesInText } from '../utils/date'
import './BotDemo.css'

const WELCOME_MSG = {
  who: 'bot',
  text: 'Chào anh/chị, em là **Trợ lý Golden Farm**. Em hỗ trợ tra cứu sản phẩm, công thức, tài liệu nội bộ và tạo nhanh công việc/ticket — chọn gợi ý bên dưới hoặc gõ câu hỏi, em luôn trả kèm nguồn kiểm chứng.',
  cards: [],
  welcome: true,
}

const QUICK = [
  { label: 'Giá sirô Mojito', question: 'Giá sirô mojito bao nhiêu?' },
  { label: 'Công thức trà đào', question: 'Công thức trà đào dưa lưới' },
  { label: 'Tài liệu của tôi', question: 'Xem tài liệu của tôi' },
  { label: 'Tìm tài liệu quy trình', question: 'Tìm tài liệu quy trình' },
  { label: 'Xem lương của tôi', question: 'Xem lương của tôi' },
  { label: 'Tạo Todo cho tôi', question: 'Tạo todo cho tôi' },
  { label: 'Lịch booking hôm nay', question: 'Lịch booking hôm nay' },
  { label: 'Ticket của tôi', question: 'Ticket của tôi' },
  { label: 'Tạo Ticket IT', question: 'Tạo ticket: ' },
  { label: 'Chấm công hôm nay', question: 'Chấm công hôm nay' },
]

const QUICK_PAGE_SIZE = 5

const KIND_ICON = {
  product: Package,
  recipe: BookOpen,
  document: FileText,
  post: Newspaper,
  sales: TrendingUp,
  salary: Wallet,
  todo: ListTodo,
  booking: CalendarCheck,
  ticket: Ticket,
  attendance: Clock,
}

const KIND_LABEL = {
  product: 'Sản phẩm',
  recipe: 'Công thức',
  document: 'Tài liệu',
  post: 'Bài viết',
  sales: 'Bán hàng',
  salary: 'Phiếu lương',
  todo: 'Todo',
  booking: 'Booking',
  ticket: 'Ticket',
  attendance: 'Chấm công',
}

// ─── Document Citation Helpers ─────────────────────────────────────
function formatHumanBytes(raw) {
  const s = String(raw || '').trim()
  if (!s) return ''
  // Already formatted (KB/MB/GB)?
  if (/\b(kb|mb|gb)\b/i.test(s)) return s
  const digits = s.replace(/[^\d]/g, '')
  if (!digits) return s
  const bytes = Number(digits)
  if (!Number.isFinite(bytes) || bytes <= 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function getDocFileVisual(name = '', isFolder = false) {
  if (isFolder) return { Icon: Folder, tone: 'folder' }
  const ext = String(name).includes('.') ? String(name).split('.').pop().toLowerCase() : ''
  if (['xlsx', 'xls', 'csv'].includes(ext)) return { Icon: FileSpreadsheet, tone: 'excel' }
  if (ext === 'pdf') return { Icon: FileText, tone: 'pdf' }
  if (['doc', 'docx'].includes(ext)) return { Icon: FileText, tone: 'word' }
  if (['json', 'xml', 'md', 'txt', 'log'].includes(ext)) return { Icon: FileCode, tone: 'code' }
  return { Icon: FileText, tone: 'default' }
}

function cleanExcerptForPreview(rawText = '') {
  let s = String(rawText || '').trim()
  if (!s || /^Tệp tài liệu$|^Thư mục( tài liệu)?$/i.test(s)) return ''
  // Bỏ tiền tố [Sheet: ...] / [Trang ...] nếu đã hiện ở tag
  s = s.replace(/^\[(Sheet:[^\]]+|Trang\s+\d+|Mục:[^\]]+|Bảng\s+\d+|Phần\s+\d+)\]\s*/i, '')
  // Dọn chuỗi | dư thừa thành phân tách gọn mắt
  s = s
    .replace(/\|(\s*\|)+/g, ' | ')
    .replace(/\s*\|\s*/g, ' · ')
    .replace(/\n+/g, ' · ')
    .replace(/(?:\s*·\s*){2,}/g, ' · ')
    .replace(/^\s*·\s*|\s*·\s*$/g, '')
    .trim()
  return formatVnDatesInText(s)
}

function parseDocumentCard(card) {
  const lines = card.lines || []
  let repo = ''
  let fullPath = ''
  let sizeStr = ''
  let dateStr = ''
  let locators = []
  const extraLines = []

  for (const raw of lines) {
    const line = formatVnDatesInText(String(raw || '').trim())
    const idx = line.indexOf(':')
    if (idx <= 0) { extraLines.push(line); continue }
    const key = line.slice(0, idx).trim().toLowerCase()
    const val = line.slice(idx + 1).trim()
    if (key === 'kho') repo = val
    else if (key === 'đường dẫn' || key === 'duong dan') fullPath = val
    else if (key === 'dung lượng' || key === 'dung luong') sizeStr = formatHumanBytes(val)
    else if (key === 'cập nhật' || key === 'cap nhat') dateStr = val.split(' ')[0]
    else if (key.includes('vị trí') || key.includes('vi tri')) {
      locators = val.split(',').map(x => x.trim()).filter(Boolean)
    } else {
      extraLines.push(line)
    }
  }

  const rawTitle = formatVnDatesInText(card.title || '')
  const shortName = rawTitle.includes('/') ? rawTitle.split('/').filter(Boolean).pop() : rawTitle
  const isFolder = /^Thư mục/i.test(String(card.text || '').trim())
  const visual = getDocFileVisual(shortName, isFolder)

  // Trích thêm tag [Sheet: ...] / [Trang X] từ text nếu lines chưa có
  const rawText = String(card.text || '').trim()
  if (locators.length === 0) {
    const m = rawText.match(/^\[([^\]]{2,48})\]/)
    if (m) locators = [m[1].trim()]
  }

  const metaParts = [sizeStr, dateStr].filter(Boolean)
  const preview = cleanExcerptForPreview(rawText)

  return {
    shortName,
    fullPath: fullPath || rawTitle,
    repo: repo || (card.source || '').replace(/^Tài liệu\s*·\s*/i, '').trim(),
    metaLine: metaParts.join(' • '),
    locators,
    preview,
    rawText: formatVnDatesInText(rawText),
    isFolder,
    visual,
    url: card.url || '',
    source: card.source || '',
    extraLines,
  }
}

// Parse pipe-separated excerpt into HTML table rows if tabular
function parseTabularText(text) {
  const cleaned = String(text || '')
    .replace(/^\[(Sheet:[^\]]+|Trang\s+\d+|Mục:[^\]]+|Bảng\s+\d+|Phần\s+\d+)\]\s*/i, '')
    .trim()
  const lines = cleaned.split('\n').map(l => l.trim()).filter(Boolean)
  const pipeLines = lines.filter(l => l.includes('|'))
  if (pipeLines.length < 2) return null

  const rows = pipeLines.map(l =>
    l.replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim()).filter((_, idx, arr) => !(arr.length > 1 && idx === arr.length - 1 && arr[idx] === ''))
  ).filter(r => r.some(Boolean))
  if (rows.length < 2) return null

  const colCount = Math.min(12, Math.max(...rows.map(r => r.length)))
  if (colCount < 2) return null

  return {
    headers: Array.from({ length: colCount }, (_, i) => rows[0][i] || `Cột ${i + 1}`),
    body: rows.slice(1).map(r => Array.from({ length: colCount }, (_, i) => r[i] || '')),
  }
}

// ─── Safe React Markdown Renderer (zero dangerouslySetInnerHTML) ──
function renderInlineMd(text, keyPrefix = '') {
  const str = String(text || '')
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g
  const parts = str.split(pattern)
  return parts.map((part, idx) => {
    const key = `${keyPrefix}-${idx}`
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return <strong key={key}>{part.slice(2, -2)}</strong>
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return <code key={key} className="botdemo-inline-code">{part.slice(1, -1)}</code>
    }
    if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
      return <em key={key}>{part.slice(1, -1)}</em>
    }
    return <React.Fragment key={key}>{part}</React.Fragment>
  })
}

function isTableDivider(line) {
  return /^\s*\|?(\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/.test(line)
}

function splitTableRow(line) {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim())
}

function MarkdownText({ text }) {
  const formatted = formatVnDatesInText(text || '')
  const lines = formatted.split('\n')
  const blocks = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]
    const trimmed = line.trim()
    if (!trimmed) { i += 1; continue }

    if (trimmed.includes('|') && i + 1 < lines.length && isTableDivider(lines[i + 1])) {
      const headers = splitTableRow(trimmed)
      i += 2
      const rows = []
      while (i < lines.length && lines[i].trim().includes('|')) {
        rows.push(splitTableRow(lines[i]))
        i += 1
      }
      blocks.push(
        <div className="botdemo-md-table-wrap" key={`tbl-${i}`}>
          <table className="botdemo-md-table">
            <thead>
              <tr>{headers.map((h, ci) => <th key={ci}>{renderInlineMd(h, `th-${i}-${ci}`)}</th>)}</tr>
            </thead>
            <tbody>
              {rows.map((row, ri) => (
                <tr key={ri}>
                  {headers.map((_, ci) => <td key={ci}>{renderInlineMd(row[ci] || '', `td-${i}-${ri}-${ci}`)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
      continue
    }

    const headMatch = trimmed.match(/^(#{1,4})\s+(.+)$/)
    if (headMatch) {
      blocks.push(<h4 className="botdemo-md-h" key={`h-${i}`}>{renderInlineMd(headMatch[2], `h-${i}`)}</h4>)
      i += 1
      continue
    }

    if (/^[-*•]\s+/.test(trimmed)) {
      const items = []
      while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*•]\s+/, ''))
        i += 1
      }
      blocks.push(
        <ul className="botdemo-md-ul" key={`ul-${i}`}>
          {items.map((item, li) => <li key={li}>{renderInlineMd(item, `ul-${i}-${li}`)}</li>)}
        </ul>
      )
      continue
    }

    if (/^\d+[.)]\s+/.test(trimmed)) {
      const items = []
      while (i < lines.length && /^\d+[.)]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+[.)]\s+/, ''))
        i += 1
      }
      blocks.push(
        <ol className="botdemo-md-ol" key={`ol-${i}`}>
          {items.map((item, li) => <li key={li}>{renderInlineMd(item, `ol-${i}-${li}`)}</li>)}
        </ol>
      )
      continue
    }

    const para = []
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^#{1,4}\s+/.test(lines[i].trim()) &&
      !/^[-*•]\s+/.test(lines[i].trim()) &&
      !/^\d+[.)]\s+/.test(lines[i].trim()) &&
      !(lines[i].trim().includes('|') && i + 1 < lines.length && isTableDivider(lines[i + 1]))
    ) {
      para.push(lines[i].trim())
      i += 1
    }
    blocks.push(
      <p className="botdemo-md-p" key={`p-${i}`}>
        {para.map((pl, pi) => (
          <React.Fragment key={pi}>
            {pi > 0 && <br />}
            {renderInlineMd(pl, `p-${i}-${pi}`)}
          </React.Fragment>
        ))}
      </p>
    )
  }

  return <div className="botdemo-md">{blocks}</div>
}

// ─── Compact Citation Card (Perplexity / Enterprise RAG style) ─────
function DocumentCitationCard({ card, onInspect }) {
  const doc = useMemo(() => parseDocumentCard(card), [card])
  const { Icon, tone } = doc.visual
  const external = /^https?:\/\//.test(doc.url)
  const hasExcerpt = !!doc.preview

  return (
    <article className="botdemo-cite-card">
      <div className="botdemo-cite-head">
        <span className={`botdemo-cite-ico ${tone}`} aria-hidden="true">
          <Icon size={17} />
        </span>
        <div className="botdemo-cite-title-wrap">
          <h4 className="botdemo-cite-name" title={doc.fullPath}>{doc.shortName}</h4>
          <div className="botdemo-cite-meta">
            {doc.repo && <span className="botdemo-cite-repo" title={doc.repo}>{doc.repo}</span>}
            {doc.metaLine && <span className="botdemo-cite-sub">{doc.metaLine}</span>}
            {doc.locators[0] && (
              <span className="botdemo-cite-loc" title={doc.locators.join(', ')}>
                {doc.locators[0]}
              </span>
            )}
          </div>
        </div>
      </div>

      {hasExcerpt && (
        <p className="botdemo-cite-preview">{doc.preview}</p>
      )}

      <div className="botdemo-cite-foot">
        {hasExcerpt && (
          <button
            type="button"
            className="botdemo-cite-btn primary"
            onClick={() => onInspect(doc)}
          >
            <Eye size={13} /> Xem trích dẫn
          </button>
        )}
        {doc.url && (external ? (
          <a className="botdemo-cite-btn" href={doc.url} target="_blank" rel="noreferrer">
            Mở file <ExternalLink size={12} />
          </a>
        ) : (
          <Link className="botdemo-cite-btn" to={doc.url}>
            Mở file <ExternalLink size={12} />
          </Link>
        ))}
      </div>
    </article>
  )
}

// ─── Citation Detail Drawer / Modal ────────────────────────────────
function CitationDrawer({ doc, onClose }) {
  const [copied, setCopied] = useState(false)
  const tableData = useMemo(() => (doc ? parseTabularText(doc.rawText) : null), [doc])

  useEffect(() => {
    if (!doc) return undefined
    const onKey = e => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [doc, onClose])

  if (!doc) return null
  const { Icon, tone } = doc.visual
  const external = /^https?:\/\//.test(doc.url)

  const copyExcerpt = () => {
    navigator.clipboard?.writeText(doc.rawText || doc.preview).then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1800)
    }).catch(() => {})
  }

  return (
    <div className="botdemo-modal-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label={`Trích dẫn ${doc.shortName}`}>
      <div className="botdemo-modal-sheet" onClick={e => e.stopPropagation()}>
        <div className="botdemo-modal-handle" aria-hidden="true" />
        <header className="botdemo-modal-head">
          <span className={`botdemo-cite-ico ${tone}`} aria-hidden="true">
            <Icon size={20} />
          </span>
          <div className="botdemo-modal-title-wrap">
            <h3>{doc.shortName}</h3>
            <div className="botdemo-cite-meta">
              {doc.repo && <span className="botdemo-cite-repo">{doc.repo}</span>}
              {doc.metaLine && <span className="botdemo-cite-sub">{doc.metaLine}</span>}
              {doc.locators.map((loc, idx) => (
                <span className="botdemo-cite-loc" key={idx}>{loc}</span>
              ))}
            </div>
          </div>
          <button type="button" className="botdemo-icon-btn" onClick={onClose} aria-label="Đóng">
            <X size={20} />
          </button>
        </header>

        {doc.fullPath && (
          <div className="botdemo-modal-path" title={doc.fullPath}>
            <span>Đường dẫn:</span> {doc.fullPath}
          </div>
        )}

        <div className="botdemo-modal-body">
          {tableData ? (
            <div className="botdemo-md-table-wrap">
              <table className="botdemo-md-table botdemo-cite-table">
                <thead>
                  <tr>
                    {tableData.headers.map((h, i) => <th key={i}>{h}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {tableData.body.map((row, ri) => (
                    <tr key={ri}>
                      {row.map((cell, ci) => <td key={ci}>{cell}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="botdemo-modal-text">
              {(doc.rawText || doc.preview || 'Không có nội dung trích dẫn.').split('\n').map((line, i) => (
                <p key={i}>{line}</p>
              ))}
            </div>
          )}
        </div>

        <footer className="botdemo-modal-foot">
          <button type="button" className="botdemo-cite-btn" onClick={copyExcerpt}>
            {copied ? <><Check size={14} /> Đã sao chép</> : <><Copy size={14} /> Chép trích dẫn</>}
          </button>
          {doc.url && (external ? (
            <a className="botdemo-cite-btn primary" href={doc.url} target="_blank" rel="noreferrer">
              Mở file gốc <ExternalLink size={14} />
            </a>
          ) : (
            <Link className="botdemo-cite-btn primary" to={doc.url} onClick={onClose}>
              Mở file gốc <ExternalLink size={14} />
            </Link>
          ))}
        </footer>
      </div>
    </div>
  )
}

// ─── Non-document rich cards (Product, Recipe, Sales, Salary, etc.) ─
function splitLine(line) {
  const s = String(line || '').trim()
  const i = s.indexOf(':')
  if (i > 0 && i < 42) return { label: s.slice(0, i).trim(), value: s.slice(i + 1).trim() }
  return { label: '', value: s }
}

function ExpandableText({ text, limit = 220 }) {
  const [open, setOpen] = useState(false)
  const long = (text || '').length > limit
  return (
    <>
      <p className={`botdemo-card-text${open ? ' open' : ''}`}>{text}</p>
      {long && (
        <button type="button" className="botdemo-more" aria-expanded={open} onClick={() => setOpen(o => !o)}>
          {open ? 'Thu gọn' : 'Xem thêm'}
        </button>
      )}
    </>
  )
}

function RecipeBody({ card }) {
  const [open, setOpen] = useState(false)
  const ingredients = card.lines || []
  const short = ingredients.every(l => String(l).length <= 34)
  const rawLines = String(card.text || '').split('\n').map(s => s.trim()).filter(Boolean)
  const steps = []
  const notes = []
  let inNote = false
  for (const line of rawLines) {
    if (/^(trang trí|ghi chú|note)\b/i.test(line)) { inNote = true; notes.push(line); continue }
    ;(inNote ? notes : steps).push(line.replace(/^\d+[.)]\s*/, ''))
  }
  const long = steps.length > 5 || ingredients.length > 10
  const shownSteps = open ? steps : steps.slice(0, 5)
  const shownIng = open ? ingredients : ingredients.slice(0, 10)
  return (
    <>
      {shownIng.length > 0 && (
        <>
          <h5 className="botdemo-sec">Nguyên liệu</h5>
          <ul className={`botdemo-ing${short ? ' two' : ''}`}>
            {shownIng.map((line, i) => (
              <li key={i}><Check size={14} aria-hidden="true" /><span>{formatVnDatesInText(line)}</span></li>
            ))}
          </ul>
        </>
      )}
      {shownSteps.length > 0 && (
        <>
          <h5 className="botdemo-sec">Cách làm</h5>
          <ol className="botdemo-steps">
            {shownSteps.map((step, i) => <li key={i}><span>{formatVnDatesInText(step)}</span></li>)}
          </ol>
        </>
      )}
      {open && notes.length > 0 && (
        <div className="botdemo-note-box">{formatVnDatesInText(notes.join(' · '))}</div>
      )}
      {long && (
        <button type="button" className="botdemo-more" aria-expanded={open} onClick={() => setOpen(o => !o)}>
          {open ? 'Thu gọn' : 'Xem đầy đủ công thức'}
        </button>
      )}
    </>
  )
}

function Card({ card, onInspectDoc }) {
  if (card.kind === 'document') {
    return <DocumentCitationCard card={card} onInspect={onInspectDoc} />
  }
  const Icon = KIND_ICON[card.kind] || FileText
  const external = /^https?:\/\//.test(card.url || '')
  const lines = card.lines || []
  return (
    <article className={`botdemo-card ${card.kind || ''}`}>
      <div className="botdemo-card-head">
        {card.image
          ? <img className="botdemo-card-img" src={card.image} alt={formatVnDatesInText(card.title)} loading="lazy" />
          : <div className="botdemo-card-icon"><Icon size={24} /></div>}
        <div className="botdemo-card-title">
          {KIND_LABEL[card.kind] && <span className="botdemo-kind">{KIND_LABEL[card.kind]}</span>}
          <h4>{formatVnDatesInText(card.title)}</h4>
        </div>
      </div>
      <div className="botdemo-card-body">
        {card.kind === 'recipe' ? (
          <RecipeBody card={card} />
        ) : card.kind === 'product' ? (
          <>
            {lines.length > 0 && (
              <div className="botdemo-prices">
                {lines.map((line, i) => {
                  const { label, value } = splitLine(formatVnDatesInText(line))
                  return (
                    <div className="botdemo-price" key={i}>
                      {label && <span>{label}</span>}
                      <strong>{value}</strong>
                    </div>
                  )
                })}
              </div>
            )}
            {card.text && <ExpandableText text={formatVnDatesInText(card.text)} />}
          </>
        ) : (
          <>
            {lines.length > 0 && (
              <dl className="botdemo-meta">
                {lines.map((line, i) => {
                  const { label, value } = splitLine(formatVnDatesInText(line))
                  return label ? (
                    <div className="botdemo-meta-row" key={i}><dt>{label}</dt><dd>{value}</dd></div>
                  ) : (
                    <div className="botdemo-meta-row plain" key={i}><dd>{value}</dd></div>
                  )
                })}
              </dl>
            )}
            {card.text && <ExpandableText text={formatVnDatesInText(card.text)} />}
          </>
        )}
        {card.url && (
          <div className="botdemo-card-foot">
            {external
              ? <a href={card.url} target="_blank" rel="noreferrer" title={card.source ? `Nguồn: ${formatVnDatesInText(card.source)}` : undefined}>Mở nguồn <ExternalLink size={14} /></a>
              : <Link to={card.url} title={card.source ? `Nguồn: ${formatVnDatesInText(card.source)}` : undefined}>Mở trong app <ExternalLink size={14} /></Link>}
          </div>
        )}
      </div>
    </article>
  )
}

function fmtConvTime(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleString('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh', day: '2-digit', month: '2-digit',
    hour: '2-digit', minute: '2-digit',
  })
}

function buildAuthHeaders() {
  const headers = { 'Content-Type': 'application/json' }
  const code = sessionStorage.getItem('user_code')
  const role = sessionStorage.getItem('user_role')
  const dept = sessionStorage.getItem('user_department')
  const token = sessionStorage.getItem('token')
  if (code) headers['X-User-Code'] = code
  if (role) headers['X-User-Role'] = role
  if (dept) headers['X-User-Dept'] = encodeURIComponent(dept)
  if (token) headers['X-User-Token'] = token
  return headers
}

export default function BotDemo() {
  const navigate = useNavigate()
  const [messages, setMessages] = useState([WELCOME_MSG])
  const [conversationId, setConversationId] = useState(null)
  const [conversations, setConversations] = useState([])
  const [historyOpen, setHistoryOpen] = useState(false)
  const [inspectedDoc, setInspectedDoc] = useState(null)
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [stageText, setStageText] = useState('Đang tra dữ liệu nội bộ…')
  const [copiedIdx, setCopiedIdx] = useState(null)
  const [quick, setQuick] = useState(QUICK)
  const [quickPage, setQuickPage] = useState(0)
  const [quickPaused, setQuickPaused] = useState(false)

  const endRef = useRef(null)
  const inputRef = useRef(null)
  const abortRef = useRef(null)
  const quickResumeRef = useRef(null)

  const loadConversations = useCallback(() => {
    api.get('/bot-demo/conversations')
      .then(res => setConversations(res.data?.data || []))
      .catch(() => {})
  }, [])

  useEffect(() => {
    loadConversations()
    api.get('/bot-demo/suggestions?format=object')
      .then(res => {
        const items = (res.data?.data || []).map(item =>
          typeof item === 'string' ? { label: item, question: item } : item)
        if (items.length) { setQuick(items); setQuickPage(0) }
      })
      .catch(() => {})
  }, [loadConversations])

  const quickPages = Math.max(1, Math.ceil(quick.length / QUICK_PAGE_SIZE))
  const shownQuick = quick.slice(
    (quickPage % quickPages) * QUICK_PAGE_SIZE,
    (quickPage % quickPages) * QUICK_PAGE_SIZE + QUICK_PAGE_SIZE)

  function pauseQuick(resumeAfter = 0) {
    window.clearTimeout(quickResumeRef.current)
    setQuickPaused(true)
    if (resumeAfter > 0) {
      quickResumeRef.current = window.setTimeout(() => setQuickPaused(false), resumeAfter)
    }
  }

  function resumeQuick() {
    window.clearTimeout(quickResumeRef.current)
    setQuickPaused(false)
  }

  useEffect(() => () => {
    window.clearTimeout(quickResumeRef.current)
    abortRef.current?.abort()
  }, [])

  // Tự luân phiên nhóm gợi ý lần lượt khi có nhiều mục; dừng khi chạm/hover/gõ/đang hỏi
  useEffect(() => {
    if (quickPaused || busy || input || quickPages < 2) return undefined
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return undefined
    const timer = window.setInterval(
      () => setQuickPage(p => (p + 1) % quickPages), 5500)
    return () => window.clearInterval(timer)
  }, [quickPaused, busy, input, quickPages])

  // Auto-grow textarea (1–4 dòng)
  useEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 112)}px`
  }, [input])

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [messages, busy])

  function startNewChat() {
    abortRef.current?.abort()
    setBusy(false)
    setConversationId(null)
    setMessages([WELCOME_MSG])
    setHistoryOpen(false)
  }

  async function openConversation(convId) {
    if (busy) return
    try {
      const res = await api.get(`/bot-demo/conversations/${convId}`)
      const data = res.data?.data
      if (data) {
        setConversationId(data.id)
        const loaded = (data.messages || []).map(m => ({
          id: m.id,
          who: m.who,
          text: m.text,
          cards: m.cards || [],
          llm: m.llm || null,
          scope: m.scope || null,
          action: m.action || null,
          feedback: m.feedback || 0,
        }))
        setMessages(loaded.length ? loaded : [WELCOME_MSG])
        setHistoryOpen(false)
      }
    } catch (_) {}
  }

  async function deleteConversation(ev, convId) {
    ev.stopPropagation()
    try {
      await api.delete(`/bot-demo/conversations/${convId}`)
      setConversations(list => list.filter(c => c.id !== convId))
      if (conversationId === convId) startNewChat()
    } catch (_) {}
  }

  async function sendFeedback(msgIndex, msgId, nextVal) {
    if (!msgId) return
    const current = messages[msgIndex]?.feedback || 0
    const value = current === nextVal ? 0 : nextVal
    setMessages(list => list.map((m, idx) => idx === msgIndex ? { ...m, feedback: value } : m))
    try {
      await api.post(`/bot-demo/messages/${msgId}/feedback`, { feedback: value })
    } catch (_) {}
  }

  function copyAnswer(idx, text) {
    if (!text) return
    navigator.clipboard?.writeText(text).then(() => {
      setCopiedIdx(idx)
      window.setTimeout(() => setCopiedIdx(c => (c === idx ? null : c)), 1800)
    }).catch(() => {})
  }

  function stopStreaming() {
    abortRef.current?.abort()
    setBusy(false)
    setMessages(list => list.map(m => m.streaming ? { ...m, streaming: false } : m))
  }

  function pickQuick(question) {
    if (question.endsWith(': ')) {
      setInput(question)
      inputRef.current?.focus()
      return
    }
    ask(question)
  }

  async function ask(raw, action = null) {
    const question = (raw || '').trim()
    if (!question || busy) return
    setInput('')
    const history = messages
      .filter(m => !m.welcome)
      .slice(-12)
      .map(m => ({ who: m.who, text: m.text }))

    const streamKey = `s-${Date.now()}`
    setMessages(m => [
      ...m,
      { who: 'me', text: question, cards: [] },
      { who: 'bot', text: '', cards: [], streaming: true, streamKey },
    ])
    setStageText('Đang tra dữ liệu nội bộ…')
    setBusy(true)

    const controller = new AbortController()
    abortRef.current = controller

    const updateBot = updater => {
      setMessages(list => list.map(item =>
        item.streamKey === streamKey ? updater(item) : item))
    }

    try {
      const resp = await fetch(apiUrl('/bot-demo/ask-stream'), {
        method: 'POST',
        headers: buildAuthHeaders(),
        body: JSON.stringify({ question, history, action, conversation_id: conversationId }),
        signal: controller.signal,
      })
      if (!resp.ok || !resp.body) {
        throw new Error(`HTTP ${resp.status}`)
      }
      const reader = resp.body.getReader()
      const decoder = new TextDecoder('utf-8')
      let buffer = ''
      let eventName = 'message'

      const handleEvent = (evName, payloadStr) => {
        let data = null
        try { data = JSON.parse(payloadStr) } catch { return }
        if (evName === 'status' && data.text) {
          setStageText(data.text)
        } else if (evName === 'cards') {
          updateBot(m => ({ ...m, cards: data.cards || [], scope: data.scope || m.scope }))
        } else if (evName === 'delta' && data.text) {
          updateBot(m => ({ ...m, text: (m.text || '') + data.text }))
        } else if (evName === 'done') {
          updateBot(m => ({
            ...m,
            id: data.message_id || null,
            text: data.answer || m.text || 'Em chưa có câu trả lời.',
            cards: data.cards ?? m.cards ?? [],
            llm: data.llm || null,
            scope: data.scope || null,
            action: data.action || null,
            streaming: false,
          }))
          if (data.conversation_id) {
            setConversationId(data.conversation_id)
            loadConversations()
          }
        }
      }

      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() || ''
        for (const rawLine of lines) {
          const line = rawLine.trimEnd()
          if (line.startsWith('event:')) {
            eventName = line.slice(6).trim()
          } else if (line.startsWith('data:')) {
            handleEvent(eventName, line.slice(5).trim())
            eventName = 'message'
          }
        }
      }
      updateBot(m => ({ ...m, streaming: false }))
    } catch (err) {
      if (err?.name === 'AbortError') {
        updateBot(m => ({
          ...m,
          text: m.text || 'Đã dừng tạo câu trả lời.',
          streaming: false,
        }))
      } else {
        try {
          const res = await api.post('/bot-demo/ask', {
            question, history, action, conversation_id: conversationId,
          })
          updateBot(m => ({
            ...m,
            id: res.data.message_id || null,
            text: res.data.answer || 'Em chưa có câu trả lời.',
            cards: res.data.cards || [],
            llm: res.data.llm || null,
            scope: res.data.scope || null,
            action: res.data.action || null,
            streaming: false,
          }))
          if (res.data.conversation_id) {
            setConversationId(res.data.conversation_id)
            loadConversations()
          }
        } catch (fallbackErr) {
          updateBot(m => ({
            ...m,
            text: `Em chưa truy hồi được dữ liệu: ${apiErrorMessage(fallbackErr)}`,
            cards: [],
            streaming: false,
          }))
        }
      }
    } finally {
      setBusy(false)
      abortRef.current = null
    }
  }

  function retryLast() {
    const lastUser = [...messages].reverse().find(m => m.who === 'me')
    if (lastUser?.text) ask(lastUser.text)
  }

  function handleKeyDown(e) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      if (!busy && input.trim()) ask(input)
    }
  }

  const lastBotIndex = (() => {
    for (let idx = messages.length - 1; idx >= 0; idx -= 1) {
      if (messages[idx].who === 'bot' && !messages[idx].welcome) return idx
    }
    return -1
  })()

  return (
    <div className="botdemo-shell">
      {/* ─── Sidebar / Drawer Lịch sử hội thoại ─── */}
      {historyOpen && <div className="botdemo-drawer-backdrop" onClick={() => setHistoryOpen(false)} />}
      <aside className={`botdemo-sidebar${historyOpen ? ' open' : ''}`} aria-label="Lịch sử hội thoại">
        <div className="botdemo-sidebar-head">
          <span><History size={16} /> Hội thoại gần đây</span>
          <button type="button" className="botdemo-icon-btn" onClick={() => setHistoryOpen(false)} aria-label="Đóng lịch sử">
            <X size={18} />
          </button>
        </div>
        <button type="button" className="botdemo-new-btn" onClick={startNewChat}>
          <MessageSquarePlus size={16} /> Cuộc trò chuyện mới
        </button>
        <div className="botdemo-conv-list">
          {conversations.length === 0 && (
            <p className="botdemo-conv-empty">Chưa có cuộc trò chuyện nào được lưu.</p>
          )}
          {conversations.map(conv => (
            <div
              key={conv.id}
              role="button"
              tabIndex={0}
              className={`botdemo-conv-item${conversationId === conv.id ? ' active' : ''}`}
              onClick={() => openConversation(conv.id)}
              onKeyDown={e => (e.key === 'Enter' || e.key === ' ') && openConversation(conv.id)}
            >
              <MessageSquare size={15} className="botdemo-conv-ico" />
              <div className="botdemo-conv-info">
                <span className="botdemo-conv-title">{conv.title}</span>
                <small>{fmtConvTime(conv.updated_at)}</small>
              </div>
              <button
                type="button"
                className="botdemo-conv-del"
                aria-label="Xóa cuộc trò chuyện"
                title="Xóa"
                onClick={ev => deleteConversation(ev, conv.id)}
              >
                <Trash2 size={14} />
              </button>
            </div>
          ))}
        </div>
      </aside>

      {/* ─── Khung chat chính ─── */}
      <div className="botdemo">
        <header className="botdemo-head">
          <button
            type="button"
            className="botdemo-head-btn botdemo-head-back"
            onClick={() => navigate('/')}
            aria-label="Về Dashboard"
            title="Về Dashboard"
          >
            <ArrowLeft size={19} />
          </button>
          <button
            type="button"
            className="botdemo-head-btn"
            onClick={() => setHistoryOpen(o => !o)}
            aria-label="Lịch sử hội thoại"
            title="Lịch sử hội thoại"
          >
            <History size={19} />
          </button>
          <span className="botdemo-avatar"><PhosphorDuotoneIcon name="ai" size={24} /></span>
          <div className="botdemo-head-text">
            <h2>Trợ lý Golden Farm</h2>
            <p>Dữ liệu thật · sản phẩm · công thức NCUD · tài liệu nội bộ</p>
          </div>
          {isDesktopPc() && <FeedbackBot variant="assistant" />}
          <button
            type="button"
            className="botdemo-head-btn botdemo-head-new"
            onClick={startNewChat}
            aria-label="Cuộc trò chuyện mới"
            title="Cuộc trò chuyện mới"
          >
            <MessageSquarePlus size={18} />
            <span>Mới</span>
          </button>
        </header>

        <main className="botdemo-chat">
          <div className="botdemo-chat-inner">
            {messages.map((msg, i) => {
              const docCards = (msg.cards || []).filter(c => c.kind === 'document')
              const otherCards = (msg.cards || []).filter(c => c.kind !== 'document')
              return (
                <div key={msg.id || msg.streamKey || i} className={`botdemo-msg ${msg.who}`}>
                  {msg.streaming && !msg.text ? (
                    <div className="botdemo-text botdemo-typing" role="status" aria-live="polite">
                      <span className="botdemo-dots" aria-hidden="true"><i /><i /><i /></span>
                      <span>{stageText}</span>
                    </div>
                  ) : msg.who === 'bot' ? (
                    <div className={`botdemo-text${msg.streaming ? ' is-streaming' : ''}`}>
                      <MarkdownText text={msg.text} />
                    </div>
                  ) : (
                    <div className="botdemo-text">{formatVnDatesInText(msg.text)}</div>
                  )}

                  {msg.who === 'bot' && msg.scope && !msg.scope.allowed && (
                    <div className="botdemo-llm-note">Ngoài phạm vi công ty</div>
                  )}
                  {msg.who === 'bot' && (!msg.scope || msg.scope.allowed) && msg.llm && !msg.llm.used && msg.llm.note && (
                    <div className="botdemo-llm-note">Đang trả bản truy hồi dữ liệu thật.</div>
                  )}

                  {msg.who === 'bot' && msg.action?.type === 'todo_confirm' && (
                    <div className="botdemo-actions">
                      <button type="button" disabled={busy} onClick={() => ask('Xác nhận tạo todo', { type: 'todo_confirm' })}>
                        {msg.action.confirm_label || 'Xác nhận tạo'}
                      </button>
                      <button type="button" className="ghost" disabled={busy} onClick={() => ask('Huỷ tạo todo', { type: 'todo_cancel' })}>
                        {msg.action.cancel_label || 'Huỷ'}
                      </button>
                    </div>
                  )}
                  {msg.who === 'bot' && msg.action?.type === 'ticket_confirm' && (
                    <div className="botdemo-actions">
                      <button type="button" disabled={busy} onClick={() => ask('Xác nhận tạo ticket', { type: 'ticket_confirm' })}>
                        {msg.action.confirm_label || 'Xác nhận gửi Ticket'}
                      </button>
                      <button type="button" className="ghost" disabled={busy} onClick={() => ask('Huỷ tạo ticket', { type: 'ticket_cancel' })}>
                        {msg.action.cancel_label || 'Huỷ'}
                      </button>
                    </div>
                  )}

                  {/* Nguồn tài liệu trích dẫn gọn (Compact Citation Cards) */}
                  {docCards.length > 0 && (
                    <div className="botdemo-cite-section">
                      <div className="botdemo-cite-section-head">
                        <FileText size={13} /> Nguồn tài liệu ({docCards.length})
                      </div>
                      <div className={`botdemo-cite-grid${docCards.length === 1 ? ' single' : ''}`}>
                        {docCards.map((card, j) => (
                          <DocumentCitationCard key={j} card={card} onInspect={setInspectedDoc} />
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Thẻ sản phẩm / công thức / bán hàng / lương / ticket */}
                  {otherCards.length > 0 && (
                    <div className="botdemo-cards">
                      {otherCards.map((card, j) => <Card key={j} card={card} onInspectDoc={setInspectedDoc} />)}
                    </div>
                  )}

                  {/* Thanh hành động: Sao chép / Hữu ích / Chưa đúng / Hỏi lại */}
                  {msg.who === 'bot' && !msg.welcome && !msg.streaming && msg.text && (
                    <div className="botdemo-msg-tools">
                      <button
                        type="button"
                        className={`botdemo-tool-btn${copiedIdx === i ? ' active' : ''}`}
                        onClick={() => copyAnswer(i, msg.text)}
                        title="Sao chép câu trả lời"
                      >
                        {copiedIdx === i ? <><Check size={14} /> Đã chép</> : <><Copy size={14} /> Sao chép</>}
                      </button>
                      {msg.id && (
                        <>
                          <button
                            type="button"
                            className={`botdemo-tool-btn${msg.feedback === 1 ? ' active' : ''}`}
                            onClick={() => sendFeedback(i, msg.id, 1)}
                            aria-label="Hữu ích"
                            title="Hữu ích"
                          >
                            <ThumbsUp size={14} />
                          </button>
                          <button
                            type="button"
                            className={`botdemo-tool-btn${msg.feedback === -1 ? ' active down' : ''}`}
                            onClick={() => sendFeedback(i, msg.id, -1)}
                            aria-label="Chưa chính xác"
                            title="Chưa chính xác"
                          >
                            <ThumbsDown size={14} />
                          </button>
                        </>
                      )}
                      {i === lastBotIndex && !busy && (
                        <button
                          type="button"
                          className="botdemo-tool-btn"
                          onClick={retryLast}
                          title="Hỏi lại câu này"
                        >
                          <RotateCw size={14} /> Hỏi lại
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )
            })}
            <div ref={endRef} />
          </div>
        </main>

        {/* Gợi ý nhanh: text thuần (không icon), tự thay đổi lần lượt khi có nhiều gợi ý */}
        <section
          className="botdemo-quick-rail"
          aria-label="Gợi ý tìm nhanh"
          onPointerEnter={() => pauseQuick()}
          onPointerLeave={resumeQuick}
          onTouchStart={() => pauseQuick()}
          onTouchEnd={() => pauseQuick(4000)}
          onFocus={() => pauseQuick()}
          onBlur={resumeQuick}
        >
          <div key={quickPage} className="botdemo-quick-scroll">
            {shownQuick.map((item, idx) => (
              <button
                key={item.id || item.question}
                type="button"
                className="botdemo-quick-pill"
                style={{ '--pill-idx': idx }}
                disabled={busy}
                title={item.question}
                onClick={() => pickQuick(item.question)}
              >
                {item.label || item.question}
              </button>
            ))}
          </div>
          {quickPages > 1 && (
            <div className="botdemo-quick-dots" aria-hidden="true">
              {Array.from({ length: quickPages }, (_, i) => (
                <button
                  key={i}
                  type="button"
                  tabIndex={-1}
                  className={i === quickPage % quickPages ? 'active' : ''}
                  onClick={() => setQuickPage(i)}
                />
              ))}
            </div>
          )}
        </section>

        {/* Ô nhập liệu tự giãn (1-4 dòng), Enter gửi, Shift+Enter xuống dòng */}
        <form
          className="botdemo-form"
          onSubmit={e => { e.preventDefault(); ask(input) }}
        >
          <div className="botdemo-input-box">
            <textarea
              ref={inputRef}
              rows={1}
              value={input}
              onChange={e => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Hỏi sản phẩm, giá, công thức, tài liệu…"
              autoComplete="off"
              maxLength={300}
            />
            {busy ? (
              <button type="button" className="botdemo-stop-btn" onClick={stopStreaming} aria-label="Dừng">
                <Square size={15} /><span>Dừng</span>
              </button>
            ) : (
              <button type="submit" disabled={!input.trim()} aria-label="Gửi">
                <Send size={18} /><span>Gửi</span>
              </button>
            )}
          </div>
        </form>
      </div>

      {/* Modal / Drawer xem toàn văn trích dẫn + bảng HTML */}
      <CitationDrawer doc={inspectedDoc} onClose={() => setInspectedDoc(null)} />
    </div>
  )
}
