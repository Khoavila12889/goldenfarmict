import React, { useEffect, useState, useCallback, useMemo, useRef } from 'react'
import {
  Folder, File, FolderOpen, Plus, Trash2,
  Server, Wifi, Cloud, RefreshCw, ChevronRight, Home, Shield,
  MoreVertical, FileText, Archive, Image, Eye,
  FileSpreadsheet, FileCode, Music, Video, FileCog,
  Download, LayoutGrid, List, Search, X, Upload, Share2, UploadCloud, FolderPlus,
  Settings, CheckCircle2, ArrowUpDown, Check
} from 'lucide-react'
import '../styles/shared.css'
import './Documents.css'
import FileViewer from '../components/FileViewer'
import OnlyOfficeViewer from '../components/OnlyOfficeViewer'
import CraftPreview from '../components/CraftPreview'
import DrawioViewer from '../components/DrawioViewer'
import PdfPagesViewer from '../components/PdfPagesViewer'
import ShareDocument from '../components/ShareDocument'
import ImageLightbox from '../components/ImageLightbox'
import PhosphorDuotoneIcon from '../components/PhosphorDuotoneIcon'
import { getStorageConfigs, browseStorage, getStoragePermissions, createStoragePermission, deleteStoragePermission, createStorageConfig, updateStorageConfig, deleteStorageConfig, exportStorageConfig, testStorageConnection, testStorageConnectionDirect, scanStorageShares, scanStorageFolders, getStorageDepartments, getDocAiIndexStatus, syncDocAiIndex, setDocAiIndexEnabled, apiUrl } from '../services/api'
import { formatDate } from '../utils/date'
import { documentsBackIndex } from './documentsBack'

// ─── SMB share typeahead helpers ────────────────────────────────
function stripVi(str) {
  return (str || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase()
}
function looksLikeHost(part, currentHost) {
  const p = (part || '').trim()
  if (!p) return false
  if (currentHost && p.toLowerCase() === currentHost.trim().toLowerCase()) return true
  if (p.toLowerCase() === 'localhost') return true
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(p) || (p.includes('.') && !p.includes(' '))
}
function parseSmbInput(raw, currentHost = '') {
  const text = String(raw || '').trim().replace(/^["']|["']$/g, '')
  if (!text) return { host: '', share: '', sub: '' }
  if (/^smb:\/\//i.test(text)) {
    const parts = text.slice(6).replace(/\\/g, '/').split('/').filter(Boolean)
    return { host: parts[0] || '', share: parts[1] || '', sub: parts.slice(2).join('/') }
  }
  const isUnc = text.startsWith('\\\\') || text.startsWith('//')
  const parts = text.replace(/\\/g, '/').split('/').filter(Boolean)
  if (!parts.length) return { host: '', share: '', sub: '' }
  if (isUnc && parts.length >= 2 && looksLikeHost(parts[0], currentHost)) {
    return { host: parts[0], share: parts[1], sub: parts.slice(2).join('/') }
  }
  return { host: '', share: parts[0], sub: parts.slice(1).join('/') }
}

const INITIAL_CONFIG = { name: '', type: 'smb', host: '', port: 445, username: '', password: '', remote_path: '', domain: '' }

// ─── Image helpers ────────────────────────────────────────────────
const IMAGE_EXTS = new Set(['jpg','jpeg','png','gif','webp','svg','bmp','ico','avif','tif','tiff'])

function isImageFile(name) {
  return IMAGE_EXTS.has((name || '').split('.').pop().toLowerCase())
}

function buildThumbnailUrl(cfg, entry, currentPath, userCode, userRole) {
  if (!cfg || !entry || !isImageFile(entry.name)) return null
  const isGdrive = cfg.type === 'gdrive'
  const normalizedPath = currentPath === '/'
    ? entry.name
    : `${currentPath.replace(/\/$/, '')}/${entry.name}`
  
  let url = ''
  if (isGdrive) {
    // Qua backend proxy (tránh CORS/cookie Firefox) nhưng backend dùng
    // thumbnailLink của Google + cache đĩa nên nhanh; card chỉ cần 400px.
    url = apiUrl(`/documents/thumbnail?config_id=${cfg.id}&file_path=${encodeURIComponent(normalizedPath)}&file_id=${encodeURIComponent(entry.id)}&user_code=${userCode}&user_role=${userRole}&size=400`)
    if (entry.thumbnail_link) url += `&thumb_link=${encodeURIComponent(entry.thumbnail_link)}`
  } else {
    url = apiUrl(`/documents/thumbnail?config_id=${cfg.id}&file_path=${encodeURIComponent(normalizedPath)}&user_code=${userCode}&user_role=${userRole}&size=400`)
  }
  return url
}

function getFileIcon(name, isDir) {
  if (isDir) return { icon: FolderOpen, color: '#f59e0b' }
  const ext = name.split('.').pop().toLowerCase()
  const map = {
    pdf:    { icon: FileText, color: '#dc2626' },
    doc:    { icon: FileText, color: '#2563eb' },
    docx:   { icon: FileText, color: '#2563eb' },
    xls:    { icon: FileSpreadsheet, color: '#16a34a' },
    xlsx:   { icon: FileSpreadsheet, color: '#16a34a' },
    ppt:    { icon: FileText, color: '#c026d3' },
    pptx:   { icon: FileText, color: '#c026d3' },
    txt:    { icon: FileCode, color: '#64748b' },
    csv:    { icon: FileSpreadsheet, color: '#16a34a' },
    zip:    { icon: Archive, color: '#64748b' },
    rar:    { icon: Archive, color: '#64748b' },
    '7z':   { icon: Archive, color: '#64748b' },
    tar:    { icon: Archive, color: '#64748b' },
    gz:     { icon: Archive, color: '#64748b' },
    drawio: { icon: FileCode, color: '#f97316' },
    exe:    { icon: FileCog, color: '#1e293b' },
    msi:    { icon: FileCog, color: '#1e293b' },
    jpg:    { icon: Image, color: '#16a34a' },
    jpeg:   { icon: Image, color: '#16a34a' },
    png:    { icon: Image, color: '#16a34a' },
    gif:    { icon: Image, color: '#16a34a' },
    svg:    { icon: Image, color: '#16a34a' },
    webp:   { icon: Image, color: '#16a34a' },
    mp4:    { icon: Video, color: '#7c3aed' },
    avi:    { icon: Video, color: '#7c3aed' },
    mov:    { icon: Video, color: '#7c3aed' },
    mkv:    { icon: Video, color: '#7c3aed' },
    mp3:    { icon: Music, color: '#7c3aed' },
    wav:    { icon: Music, color: '#7c3aed' },
    flac:   { icon: Music, color: '#7c3aed' },
  }
  return map[ext] || { icon: File, color: '#94a3b8' }
}

function formatSize(bytes) {
  if (bytes == null || bytes === 0) return ''
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let i = 0
  let size = bytes
  while (size >= 1024 && i < units.length - 1) { size /= 1024; i++ }
  return (i === 0 ? size.toFixed(0) : size.toFixed(1)) + ' ' + units[i]
}

function shortDate(v) {
  const d = formatDate(v)
  return d ? d.split(' ')[0] : ''
}

function fileExtLabel(name = '') {
  const parts = String(name).split('.')
  if (parts.length < 2) return ''
  const ext = parts.pop().toUpperCase()
  return ext.length <= 5 ? ext : ext.slice(0, 5)
}

function entryMeta(entry) {
  const date = shortDate(entry.modified)
  if (entry.is_dir) return date
  return [formatSize(entry.size), date].filter(Boolean).join(' · ')
}

function cardKey(handler) {
  return (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handler() }
  }
}

function buildFileDownloadUrl(cfg, entry, currentPath, userCode, userRole, inline = false) {
  const isGdrive = cfg?.type === 'gdrive'
  const normalizedPath = currentPath === '/'
    ? entry.name
    : `${currentPath.replace(/\/$/, '')}/${entry.name}`
  let url = apiUrl(`/documents/download?config_id=${cfg.id}&file_path=${encodeURIComponent(normalizedPath)}`)
  if (isGdrive && entry.id) url += `&file_id=${encodeURIComponent(entry.id)}`
  url += `&user_code=${encodeURIComponent(userCode)}&user_role=${encodeURIComponent(userRole)}`
  if (inline) url += '&inline=true'
  return url
}

function SkeletonRows({ count = 5 }) {
  return (
    <div className="doc-grid-body">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="doc-grid-row doc-skeleton-row">
          <div className="doc-col-name"><span className="skeleton skeleton-icon" /><span className="doc-entry-main"><span className="skeleton skeleton-text" style={{ width: `${40 + Math.random() * 40}%` }} /><span className="doc-entry-meta"><span className="skeleton" style={{ width: 70 }} /></span></span></div>
          <div className="doc-col-size"><span className="skeleton" style={{ width: 50 }} /></div>
          <div className="doc-col-date"><span className="skeleton" style={{ width: 70 }} /></div>
          <div className="doc-col-actions"><span className="skeleton skeleton-icon" /></div>
        </div>
      ))}
    </div>
  )
}

function SkeletonCards({ count = 8 }) {
  return (
    <div className="doc-card-grid">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="doc-card doc-card-skeleton">
          <div className="doc-card-icon"><div className="skeleton" style={{ width: 48, height: 48, borderRadius: 12 }} /></div>
          <div className="doc-card-foot">
            <span className="doc-card-foot-icon"><span className="skeleton" style={{ width: 20, height: 20, borderRadius: 6 }} /></span>
            <span className="doc-card-foot-main">
              <span className="skeleton" style={{ width: '80%', height: 14 }} />
              <span className="skeleton" style={{ width: '45%', height: 11, marginTop: 5 }} />
            </span>
            <span className="doc-card-more-spacer" />
          </div>
        </div>
      ))}
    </div>
  )
}

function truncateFileName(name, maxLen = 18) {
  if (!name || name.length <= maxLen) return name
  const lastDot = name.lastIndexOf('.')
  if (lastDot === -1) return name.slice(0, maxLen - 3) + '...'
  
  const ext = name.slice(lastDot)
  const baseName = name.slice(0, lastDot)
  const keepLen = maxLen - ext.length - 3
  
  if (keepLen <= 2) return baseName.slice(0, 5) + '...' + ext
  return baseName.slice(0, keepLen) + '...' + ext
}


const AI_INDEX_STATUS = {
  ready: ['Sẵn sàng', '#0a5b35'], partial: ['Một phần', '#b45309'],
  syncing: ['Đang quét', '#2563eb'], queued: ['Đang chờ', '#2563eb'],
  pending: ['Chưa quét', '#64748b'], error: ['Lỗi', '#dc2626'],
}
function DocAiIndexPanel({ onClose, onOpenPerms }) {
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(true)
  const [msg, setMsg] = useState('')
  const load = useCallback(() => {
    getDocAiIndexStatus()
      .then(r => setRows(r.data?.data || []))
      .catch(() => setMsg('Không tải được trạng thái chỉ mục.'))
      .finally(() => setLoading(false))
  }, [])
  useEffect(() => { load() }, [load])
  useEffect(() => {
    if (!rows.some(r => ['syncing', 'queued'].includes(r.status))) return
    const t = setInterval(load, 4000)
    return () => clearInterval(t)
  }, [rows, load])
  async function syncOne(id) {
    setMsg('')
    try { await syncDocAiIndex(id); setMsg('Đã đưa vào hàng đợi quét.'); load() }
    catch (_) { setMsg('Không đưa được vào hàng đợi quét.') }
  }
  async function toggle(row) {
    try { await setDocAiIndexEnabled(row.id, !row.enabled); load() }
    catch (_) { setMsg('Không đổi được trạng thái ổ.') }
  }
  return (
    <section className="doc-ai-index" aria-label="Chỉ mục Trợ lý AI">
      <div className="doc-ai-index-head">
        <div>
          <h3>Chỉ mục Trợ lý AI</h3>
          <p>Trợ lý tìm tài liệu trên chỉ mục này, chỉ trả mục người hỏi có quyền đọc. Ổ mới tự vào hàng đợi; quét lại tự động mỗi 6 giờ.</p>
        </div>
        <div className="doc-ai-index-actions">
          <button className="doc-btn doc-btn-primary" onClick={() => syncOne(null)}>
            <RefreshCw size={15} /> Đồng bộ tất cả
          </button>
          <button className="doc-btn doc-btn-ghost" onClick={onClose} aria-label="Đóng chỉ mục Trợ lý AI"><X size={16} /></button>
        </div>
      </div>
      {msg && <p className="doc-ai-index-msg">{msg}</p>}
      {loading ? <p>Đang tải…</p> : (
        <div className="doc-ai-index-table-wrap">
          <table className="doc-ai-index-table">
            <thead><tr>
              <th>Ổ đĩa</th><th>Trạng thái</th><th>Số mục</th><th>Nội dung</th>
              <th>Quét cuối</th><th>Phân quyền</th><th>Trợ lý AI</th><th></th>
            </tr></thead>
            <tbody>
              {rows.map(row => {
                const [label, color] = AI_INDEX_STATUS[row.status] || [row.status, '#64748b']
                return (
                  <tr key={row.id}>
                    <td><strong>{row.name}</strong><span>{String(row.type || '').toUpperCase()}{row.is_active ? '' : ' · đang tắt'}</span></td>
                    <td><span className="doc-ai-index-badge" style={{ color, borderColor: color }}>{label}</span>
                      {row.error ? <span className="doc-ai-index-error" title={row.error}>{row.error}</span> : null}
                      {row.folder_errors ? <span className="doc-ai-index-error">{row.folder_errors} thư mục lỗi</span> : null}</td>
                    <td>{Number(row.item_count || 0).toLocaleString('vi-VN')}<span>{row.file_count || 0} file · {row.dir_count || 0} thư mục</span></td>
                    <td>{Number(row.content_count || 0).toLocaleString('vi-VN')} file</td>
                    <td>{row.last_success_at ? String(row.last_success_at).slice(0, 16) : '—'}</td>
                    <td>{row.perm_count ? `${row.perm_count} rule` : 'Admin/Head'}
                      <button className="doc-ai-index-link" onClick={() => onOpenPerms(row)}>Phân quyền</button></td>
                    <td>
                      <button type="button" role="switch" aria-checked={!!row.enabled}
                        className={`doc-ai-index-switch${row.enabled ? ' on' : ''}`}
                        onClick={() => toggle(row)} aria-label={`${row.enabled ? 'Tắt' : 'Bật'} ${row.name} trong Trợ lý AI`}>
                        <span />
                      </button>
                    </td>
                    <td><button className="doc-btn doc-btn-secondary" disabled={!row.enabled || row.status === 'syncing'}
                      onClick={() => syncOne(row.id)}>Quét lại</button></td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}

export default function Documents() {
  const userRole = sessionStorage.getItem('user_role') || 'user'
  const userCode = sessionStorage.getItem('user_code') || ''
  const mineScope = new URLSearchParams(window.location.search).get('scope') === 'mine'
  const isAdmin = !mineScope && (userRole === 'admin' || userRole === 'head')

  const [configs, setConfigs] = useState([])
  const [activeConfig, setActiveConfig] = useState(null)
  
  // ROOT represents the top-level where configs are displayed as folders
  const [breadcrumbs, setBreadcrumbs] = useState([{ id: 'ROOT', name: 'Home' }])
  
  const [entries, setEntries] = useState([])
  const [entriesTotal, setEntriesTotal] = useState(0)
  const [entriesTotalDirs, setEntriesTotalDirs] = useState(0)
  const [entriesTotalFiles, setEntriesTotalFiles] = useState(0)
  const [entriesHasMore, setEntriesHasMore] = useState(false)
  const [loadingMoreEntries, setLoadingMoreEntries] = useState(false)
  const browseSeqRef = useRef(0)
  const [loading, setLoading] = useState(false)
  const [browseError, setBrowseError] = useState('')
  const [showConfig, setShowConfig] = useState(false)
  const [configForm, setConfigForm] = useState({ ...INITIAL_CONFIG })
  const [editingConfig, setEditingConfig] = useState(null)
  const [testMsg, setTestMsg] = useState('')
  const [testOk, setTestOk] = useState(false)
  const [shareScan, setShareScan] = useState({ loading: false, shares: [], msg: '', ok: false, key: '' })
  const [subFolders, setSubFolders] = useState({}) // share -> [folder]
  const [suggestOpen, setSuggestOpen] = useState(false)
  const [suggestIdx, setSuggestIdx] = useState(0)
  const [remoteFocused, setRemoteFocused] = useState(false)
  const [parseNote, setParseNote] = useState('')
  const [typedPlaceholder, setTypedPlaceholder] = useState('')
  const scanTimerRef = useRef(null)
  const folderTimerRef = useRef(null)
  const [perms, setPerms] = useState([])
  const [showPerms, setShowPerms] = useState(false)
  const [departments, setDepartments] = useState([])
  const [permForm, setPermForm] = useState({ folder_path: '/', role: '', employee_code: '', department: '', permission: 'read', can_upload: false })
  const [foldersList, setFoldersList] = useState([])
  const [loadingFolders, setLoadingFolders] = useState(false)

  const [viewerFile, setViewerFile] = useState(null)
  const [viewerOpen, setViewerOpen] = useState(false)
  const [ooFile, setOoFile] = useState(null)
  const [ooOpen, setOoOpen] = useState(false)
  const [ooConfigId, setOoConfigId] = useState(null)
  // Xem bằng Craft (WordCraft/GridCraft convert server-side) thay OnlyOffice — beta.
  const [craftMode, setCraftMode] = useState(() => {
    try { return localStorage.getItem('craft_viewer') === '1' } catch (_) { return false }
  })
  const [craftFile, setCraftFile] = useState(null)
  const [showMoreMenu, setShowMoreMenu] = useState(false)
  const [craftEntry, setCraftEntry] = useState(null)
  // Draw.io viewer state
  const [drawioFile, setDrawioFile] = useState(null)
  const [drawioOpen, setDrawioOpen] = useState(false)
  const [drawioConfigId, setDrawioConfigId] = useState(null)
  // Xem PDF dạng trang ảnh WebP (thay OnlyOffice — giảm tải Document Server)
  const [pdfPagesFile, setPdfPagesFile] = useState(null)
  const [shareFile, setShareFile] = useState(null)
  const [shareOpen, setShareOpen] = useState(false)
  const [contextMenu, setContextMenu] = useState({ visible: false, x: 0, y: 0, file: null })
  const [configMenu, setConfigMenu] = useState(null)

  // Upload state
  const [showUpload, setShowUpload] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [uploadProgress, setUploadProgress] = useState(0)
  const [uploadStatusText, setUploadStatusText] = useState('')
  const [uploadError, setUploadError] = useState('')
  const [uploadSuccess, setUploadSuccess] = useState(false)
  const [canUploadCurrent, setCanUploadCurrent] = useState(false)
  const [canDeleteCurrent, setCanDeleteCurrent] = useState(false)

  const uploadCloseTimerRef = useRef(null)
  const longPressTimerRef = useRef(null)
  const longPressFiredRef = useRef(false)
  const longPressPosRef = useRef(null)

  // Create folder state
  const [showCreateFolder, setShowCreateFolder] = useState(false)
  const [newFolderName, setNewFolderName] = useState('')

  // Lightbox state
  const [showLightbox, setShowLightbox] = useState(false)
  const [lightboxIndex, setLightboxIndex] = useState(0)

  const fileInputRef = useRef(null)

  // View mode & search
  const [viewMode, setViewMode] = useState(() => {
    try { return localStorage.getItem('documents_view_mode') === 'list' ? 'list' : 'grid' } catch (_) { return 'grid' }
  })
  function selectViewMode(mode) {
    setViewMode(mode)
    try { localStorage.setItem('documents_view_mode', mode) } catch (_) {}
  }
  const [searchQuery, setSearchQuery] = useState('')
  const [searchDraft, setSearchDraft] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const searchInputRef = useRef(null)
  const searchButtonRef = useRef(null)
  const clearDocumentSearch = (close = true) => {
    const hadQuery = Boolean(searchQuery)
    setSearchDraft('')
    setSearchQuery('')
    if (close) setSearchOpen(false)
    if (hadQuery && activeConfig) {
      browseFolder(activeConfig.id, breadcrumbs.at(-1)?.id || '/', { search: '', keepSearch: true })
    }
  }
  const openDocumentSearch = () => {
    setSearchOpen(true)
    window.requestAnimationFrame(() => {
      searchInputRef.current?.focus()
      searchInputRef.current?.select()
    })
  }
  const submitDocumentSearch = () => {
    const query = searchDraft.trim()
    setSearchQuery(query)
    searchInputRef.current?.blur()
    if (activeConfig) {
      browseFolder(activeConfig.id, breadcrumbs.at(-1)?.id || '/', { search: query, keepSearch: true })
    }
  }
  const [showAiIndex, setShowAiIndex] = useState(false)
  const [sortBy, setSortBy] = useState('name_asc') // name_asc | name_desc | modified_desc | size_desc
  const [showSortSheet, setShowSortSheet] = useState(false)
  const [showCreateSheet, setShowCreateSheet] = useState(false)

  const SORT_OPTIONS = [
    { key: 'name_asc', label: 'Tên (A → Z)', short: 'Tên ↑' },
    { key: 'name_desc', label: 'Tên (Z → A)', short: 'Tên ↓' },
    { key: 'modified_desc', label: 'Sửa đổi gần nhất', short: 'Mới nhất ↓' },
    { key: 'size_desc', label: 'Kích thước lớn nhất', short: 'Kích thước ↓' },
  ]
  const currentSort = SORT_OPTIONS.find(o => o.key === sortBy) || SORT_OPTIONS[0]

  const loadConfigs = useCallback(() => {
    getStorageConfigs(userCode, userRole, mineScope ? 'mine' : '').then(r => setConfigs(r.data?.data || [])).catch(() => {})
  }, [userCode, userRole, mineScope])

  useEffect(() => { loadConfigs() }, [loadConfigs])

  const deepLinkDoneRef = useRef(false)
  useEffect(() => {
    if (deepLinkDoneRef.current || !configs.length) return
    const params = new URLSearchParams(window.location.search)
    const configId = Number(params.get('config_id') || 0)
    if (!configId) return
    const cfg = configs.find(c => Number(c.id) === configId)
    if (!cfg) return
    deepLinkDoneRef.current = true
    const path = params.get('path') || '/'
    const label = params.get('label') || cfg.name
    const search = params.get('search') || ''
    setActiveConfig(cfg)
    setBrowseError('')
    const rootId = cfg.type === 'gdrive' ? (cfg.remote_path || 'root') : '/'
    const crumbs = [{ id: 'ROOT', name: 'Home' }, { id: rootId, name: cfg.name }]
    if (path && path !== rootId && path !== '/') {
      if (cfg.type === 'gdrive') {
        crumbs.push({ id: path, name: label })
      } else {
        let acc = ''
        path.split('/').filter(Boolean).forEach(part => {
          acc += '/' + part
          crumbs.push({ id: acc, name: part })
        })
      }
    }
    setBreadcrumbs(crumbs)
    setEntries([])
    if (search) {
      setSearchDraft(search)
      setSearchQuery(search)
      setSearchOpen(true)
    }
    browseFolder(cfg.id, path, { search, keepSearch: true })
  }, [configs])

  useEffect(() => {
    getStorageDepartments().then(r => setDepartments(r.data?.data || [])).catch(() => {})
  }, [])

  useEffect(() => () => clearTimeout(uploadCloseTimerRef.current), [])

  // Server đã tìm (không dấu) + sắp xếp + phân trang; client chỉ render
  // trang đã tải, không lọc/sort lại trên tập con gây sai kết quả.
  const filteredEntries = entries

  // Thư mục nhiều file: chỉ render 120 mục đầu, bấm "Hiện thêm" mới vẽ tiếp
  // (tránh DOM/thumbnail hàng trăm ảnh làm lag điện thoại).
  const [visibleCount, setVisibleCount] = useState(120)
  useEffect(() => { setVisibleCount(120) }, [viewMode])
  const visibleEntries = useMemo(
    () => filteredEntries.slice(0, visibleCount),
    [filteredEntries, visibleCount]
  )
  const visibleDirs = useMemo(() => visibleEntries.filter(e => e.is_dir), [visibleEntries])
  const visibleFiles = useMemo(() => visibleEntries.filter(e => !e.is_dir), [visibleEntries])

  const imageEntries = useMemo(() => {
    return entries.filter(e => !e.is_dir && isImageFile(e.name))
  }, [entries])

  // Thu muc chu yeu la anh -> an nut OnlyOffice/Craft (khong lien quan)
  const isImageFolder = useMemo(() => {
    const files = entries.filter(e => !e.is_dir)
    return files.length > 0 && imageEntries.length / files.length >= 0.6
  }, [entries, imageEntries])

  const lightboxSlides = useMemo(() => {
    if (!activeConfig) return []
    const currentPath = breadcrumbs.at(-1)?.id || '/'
    return imageEntries.map(e => {
      const thumbUrlSmall = buildThumbnailUrl(activeConfig, e, currentPath, userCode, userRole)
      const thumbUrlLarge = thumbUrlSmall ? thumbUrlSmall.replace('size=400', 'size=1920') : null
      const downloadUrl = buildFileDownloadUrl(activeConfig, e, currentPath, userCode, userRole, false)
      return {
        src: thumbUrlLarge || thumbUrlSmall,
        thumbnail: thumbUrlSmall,
        downloadUrl: downloadUrl,
        alt: e.name,
        title: e.name,
        description: e.size ? formatDate(e.modified) : undefined,
      }
    })
  }, [imageEntries, activeConfig, breadcrumbs, userCode, userRole])

  function selectConfig(cfg) {
    setActiveConfig(cfg)
    setBrowseError('')
    clearDocumentSearch()
    const isGdrive = cfg?.type === 'gdrive'
    const rootId = isGdrive ? (cfg.remote_path || 'root') : '/'
    
    // Breadcrumbs starts with ROOT, then the Config name
    setBreadcrumbs([{ id: 'ROOT', name: 'Home' }, { id: rootId, name: cfg.name }])
    setEntries([])
    if (cfg) browseFolder(cfg.id, rootId)
  }

  const DOC_PAGE_SIZE = 240
  function browseFolder(configId, folderId, options = {}) {
    const seq = ++browseSeqRef.current
    const search = options.search ?? (options.keepSearch ? searchQuery : '')
    const sort = options.sortBy || sortBy
    if (!options.keepSearch) {
      setSearchDraft('')
      setSearchQuery('')
      setSearchOpen(false)
    }
    setLoading(true)
    setBrowseError('')
    setVisibleCount(120)
    browseStorage(configId, folderId, userCode, userRole, mineScope ? 'mine' : '', {
      limit: DOC_PAGE_SIZE, offset: 0, search, sortBy: sort,
    })
      .then(r => {
        if (browseSeqRef.current !== seq) return
        const rows = r.data?.data || []
        setEntries(rows)
        setEntriesTotal(Number(r.data?.total ?? rows.length))
        setEntriesTotalDirs(Number(r.data?.total_dirs ?? rows.filter(e => e.is_dir).length))
        setEntriesTotalFiles(Number(r.data?.total_files ?? rows.filter(e => !e.is_dir).length))
        setEntriesHasMore(Boolean(r.data?.has_more))
        const canUpload = r.data?.can_upload ?? (isAdmin || false)
        setCanUploadCurrent(canUpload)
        const canDelete = r.data?.can_delete ?? (isAdmin || false)
        setCanDeleteCurrent(canDelete)
      })
      .catch(err => {
        if (browseSeqRef.current !== seq) return
        setEntries([])
        setEntriesTotal(0)
        setEntriesTotalDirs(0)
        setEntriesTotalFiles(0)
        setEntriesHasMore(false)
        const msg = err.response?.data?.detail || err.message || 'Không thể kết nối storage'
        if (err.response?.status === 403 && /No permission to access this storage/i.test(msg)) {
          setConfigs(prev => prev.filter(c => c.id !== configId))
          setActiveConfig(null)
          setBreadcrumbs([{ id: 'ROOT', name: 'Home' }])
          setBrowseError('')
          return
        }
        setBrowseError(msg)
      })
      .finally(() => { if (browseSeqRef.current === seq) setLoading(false) })
  }

  function loadMoreEntries() {
    if (!activeConfig || loadingMoreEntries) return
    if (visibleEntries.length < filteredEntries.length) {
      setVisibleCount(c => c + 120)
      return
    }
    if (!entriesHasMore) return
    const seq = browseSeqRef.current
    setLoadingMoreEntries(true)
    browseStorage(activeConfig.id, breadcrumbs.at(-1)?.id || '/', userCode, userRole, mineScope ? 'mine' : '', {
      limit: DOC_PAGE_SIZE, offset: entries.length, search: searchQuery, sortBy,
    })
      .then(r => {
        if (browseSeqRef.current !== seq) return
        const rows = r.data?.data || []
        setEntries(prev => {
          const key = e => `${e.is_dir ? 'd' : 'f'}:${e.id || e.name}`
          const known = new Set(prev.map(key))
          return [...prev, ...rows.filter(e => !known.has(key(e)))]
        })
        setEntriesTotal(Number(r.data?.total ?? entriesTotal))
        setEntriesHasMore(Boolean(r.data?.has_more))
        setVisibleCount(c => c + DOC_PAGE_SIZE)
      })
      .catch(() => setBrowseError('Không tải thêm được tài liệu. Vui lòng thử lại.'))
      .finally(() => setLoadingMoreEntries(false))
  }

  function openFolder(entry) {
    if (!entry.is_dir || !activeConfig) return
    const isGdrive = activeConfig.type === 'gdrive'
    if (isGdrive) {
      setBreadcrumbs(prev => [...prev, { id: entry.id, name: entry.name }])
      browseFolder(activeConfig.id, entry.id)
    } else {
      const newPath = (breadcrumbs.at(-1).id === '/' ? '' : breadcrumbs.at(-1).id) + '/' + entry.name
      setBreadcrumbs(prev => [...prev, { id: newPath, name: entry.name }])
      browseFolder(activeConfig.id, newPath)
    }
  }

  function canPreviewFile(fileName) {
    const ext = fileName.split('.').pop().toLowerCase()
    const previewable = [
      'jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'bmp', 'ico',
      'pdf', 'txt', 'log', 'md', 'json', 'xml', 'csv',
      'html', 'css', 'js', 'jsx', 'ts', 'tsx', 'py', 'java', 'c', 'cpp', 'h', 'cs', 'php', 'rb', 'go', 'rs', 'sql',
      'mp4', 'webm', 'ogg', 'mp3', 'wav', 'm4a',
      'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp', 'rtf',
      'drawio',
    ]
    return previewable.includes(ext)
  }

  const officeExts = new Set(['docx','xlsx','pptx','doc','xls','ppt','odt','ods','odp','csv','txt','rtf','pdf'])
  // Craft convert được (beta): word -> PDF, sheet -> HTML. Còn lại giữ OnlyOffice.
  const craftWordExts = new Set(['doc','docx','odt','rtf'])
  const craftSheetExts = new Set(['xls','xlsx','csv'])

  function openWithCraft(entry, currentPath, cfg = activeConfig) {
    if (!cfg) return false
    const ext = (entry.name || '').split('.').pop().toLowerCase()
    if (craftWordExts.has(ext) || craftSheetExts.has(ext)) {
      setCraftEntry({ ...entry, browsePath: currentPath, configId: cfg.id, storageType: cfg.type })
      setCraftFile({
        name: entry.name,
        url: buildCraftPreviewUrl(cfg, entry, currentPath, userCode, userRole),
        kind: craftWordExts.has(ext) ? 'pdf' : 'html',
        app: craftWordExts.has(ext) ? 'WordCraft' : 'GridCraft',
        downloadUrl: buildFileDownloadUrl(cfg, entry, currentPath, userCode, userRole),
      })
      return true
    }
    if (ext === 'pdf') {
      setCraftEntry({ ...entry, browsePath: currentPath, configId: cfg.id, storageType: cfg.type })
      setCraftFile({
        name: entry.name,
        url: buildFileDownloadUrl(cfg, entry, currentPath, userCode, userRole, true),
        kind: 'pdf',
        app: 'PDF',
        downloadUrl: buildFileDownloadUrl(cfg, entry, currentPath, userCode, userRole),
      })
      return true
    }
    return false
  }

  function selectPreviewEngine(useCraft) {
    setCraftMode(useCraft)
    try { localStorage.setItem('craft_viewer', useCraft ? '1' : '0') } catch (_) {}
  }

  function isCraftOpenable(name) {
    const ext = (name || '').split('.').pop().toLowerCase()
    return craftWordExts.has(ext) || craftSheetExts.has(ext) || ext === 'pdf'
  }

  function buildCraftPreviewUrl(cfg, entry, currentPath, userCode, userRole) {
    const normalizedPath = currentPath === '/'
      ? entry.name
      : `${currentPath.replace(/\/$/, '')}/${entry.name}`
    let url = apiUrl(`/craft/preview?config_id=${cfg.id}&file_path=${encodeURIComponent(normalizedPath)}`)
    if (cfg?.type === 'gdrive' && entry.id) url += `&file_id=${encodeURIComponent(entry.id)}`
    url += `&user_code=${encodeURIComponent(userCode)}&user_role=${encodeURIComponent(userRole)}`
    return url
  }

  function isOfficeFile(name) {
    return officeExts.has(name.split('.').pop().toLowerCase())
  }

  async function handlePreviewFile(entry) {
    if (entry.is_dir) return
    const currentPath = breadcrumbs.at(-1).id

    if (isImageFile(entry.name)) {
      const idx = imageEntries.findIndex(e => e.name === entry.name)
      setLightboxIndex(idx >= 0 ? idx : 0)
      setShowLightbox(true)
      return
    }

    // PDF → craftMode: đọc bằng trình PDF của browser;
    // tắt craftMode: xem bằng các trang ảnh WebP đã convert trên server (nhanh, không cần OnlyOffice)
    const ext = entry.name.split('.').pop().toLowerCase()
    if (ext === 'pdf') {
      if (craftMode && openWithCraft(entry, currentPath)) return
      const isGdrive = activeConfig?.type === 'gdrive'
      const normalizedPath = currentPath === '/' ? entry.name : `${currentPath.replace(/\/$/, '')}/${entry.name}`
      setPdfPagesFile({
        name: entry.name,
        url: buildFileDownloadUrl(activeConfig, entry, currentPath, userCode, userRole),
        doc: {
          configId: activeConfig.id,
          filePath: normalizedPath,
          fileId: isGdrive && entry.id ? entry.id : '',
          size: entry.size || 0,
          userCode,
          userRole,
        },
      })
      return
    }

    if (isOfficeFile(entry.name)) {
      if (craftMode && openWithCraft(entry, currentPath)) return
      setOoFile({ ...entry, browsePath: currentPath, storageType: activeConfig.type })
      setOoConfigId(activeConfig.id)
      setOoOpen(true)
      return
    }

    // Draw.io files (.drawio, .xml)
    const drawioExts = ['drawio', 'xml']
    if (drawioExts.includes(ext)) {
      setDrawioFile({ ...entry, browsePath: currentPath, storageType: activeConfig.type })
      setDrawioConfigId(activeConfig.id)
      setDrawioOpen(true)
      return
    }

    const fileUrl = buildFileDownloadUrl(activeConfig, entry, currentPath, userCode, userRole)
    setViewerFile({
      name: entry.name,
      url: fileUrl,
      size: entry.size,
      type: entry.name.split('.').pop().toLowerCase()
    })
    setViewerOpen(true)
  }

  useEffect(() => {
    if (!contextMenu.visible) return
    const close = () => setContextMenu({ visible: false })
    window.addEventListener('click', close)
    return () => window.removeEventListener('click', close)
  }, [contextMenu.visible])

  function handleContextMenu(e, entry) {
    e.preventDefault()
    // Mobile: nhấn lâu mở action sheet (info tên/dung lượng/ngày + thao tác)
    if (window.innerWidth <= 767) {
      setContextMenu({ visible: true, sheet: true, x: 0, y: 0, file: entry })
      return
    }
    setContextMenu({ visible: true, x: e.clientX, y: e.clientY, file: entry })
  }

  // Nhấn lâu trên thẻ ảnh: hiện info/thao tác; chạm thường xem ảnh.
  function startCardLongPress(e, entry) {
    if (e.pointerType === 'mouse') return
    longPressFiredRef.current = false
    longPressPosRef.current = { x: e.clientX, y: e.clientY }
    clearTimeout(longPressTimerRef.current)
    longPressTimerRef.current = setTimeout(() => {
      longPressFiredRef.current = true
      try { navigator.vibrate?.(12) } catch (_) {}
      setContextMenu({ visible: true, sheet: true, x: 0, y: 0, file: entry })
    }, 500)
  }
  function moveCardLongPress(e) {
    const p = longPressPosRef.current
    if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 12) cancelCardLongPress()
  }
  function cancelCardLongPress() {
    clearTimeout(longPressTimerRef.current)
    longPressTimerRef.current = null
  }

  // Mobile: nut ⋮ tren the/dong mo action sheet duoi day (thay cum nut noi che icon)
  function openEntryActions(e, entry) {
    e.stopPropagation()
    setContextMenu({ visible: true, sheet: true, x: 0, y: 0, file: entry })
  }

  useEffect(() => {
    if (!contextMenu.visible && !configMenu) return
    const onKey = (e) => {
      if (e.key === 'Escape') { setContextMenu({ visible: false }); setConfigMenu(null) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [contextMenu.visible, configMenu])

  async function handleDownloadFile(entry) {
    if (entry.is_dir) return
    const currentPath = breadcrumbs.at(-1).id
    const fileUrl = buildFileDownloadUrl(activeConfig, entry, currentPath, userCode, userRole)

    // Trong app Android (WebView), cách tải bằng blob + thẻ <a download>
    // không chạy (WebView bỏ qua, bấm không có gì xảy ra). Mở URL bằng
    // trình duyệt hệ thống để tải thật về máy; URL đã mang
    // user_code/user_role như cơ chế xem trước/tải ảnh hiện tại.
    if (window.Capacitor?.isNativePlatform?.()) {
      window.open(fileUrl, '_system')
      setContextMenu({ visible: false })
      return
    }

    // Tải trực tiếp bằng trình duyệt (download manager của máy): có thanh
    // tiến trình, tải tiếp được nhờ Range/206 của backend. Cách cũ fetch
    // toàn bộ file vào blob trong RAM rồi mới lưu — file lớn (APK 8,5 MB
    // qua Google Drive) trên mạng di động hay đứt giữa chừng và báo
    // "Failed to fetch", không có tiến trình, không tải tiếp được.
    const triggerDirectDownload = () => {
      const link = document.createElement('a')
      link.href = fileUrl
      link.download = entry.name
      link.rel = 'noopener'
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)
    }

    // Kiểm tra nhanh bằng HEAD để báo lỗi tiếng Việt rõ ràng (hết quyền,
    // file đã bị xoá) thay vì để trình duyệt mở trang lỗi JSON. HEAD lỗi
    // mạng thì vẫn giao trình duyệt tải trực tiếp — đường tải thật có thể
    // vẫn qua được khi fetch kiểm tra chập chờn.
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 15000)
      let headRes = null
      try {
        headRes = await fetch(fileUrl, { method: 'HEAD', signal: controller.signal })
      } finally {
        clearTimeout(timer)
      }
      if (headRes && !headRes.ok) {
        if (headRes.status === 401 || headRes.status === 403) {
          alert('Không tải được file: tài khoản chưa có quyền tải file này. Anh/chị liên hệ IT để được cấp quyền.')
        } else if (headRes.status === 404) {
          alert('Không tải được file: file không còn tồn tại hoặc đã bị di chuyển.')
        } else {
          alert('Không tải được file lúc này (máy chủ báo lỗi ' + headRes.status + '). Anh/chị thử lại sau ít phút.')
        }
        setContextMenu({ visible: false })
        return
      }
    } catch (_) {
      // Bỏ qua lỗi kiểm tra, tải trực tiếp ở dưới.
    }
    triggerDirectDownload()
    setContextMenu({ visible: false })
  }

  function handleShareEntry(entry) {
    const currentPath = breadcrumbs.at(-1).id
    const isGdrive = activeConfig?.type === 'gdrive'
    const isFolder = !!entry.is_dir
    let normalizedPath
    let fileId = ''
    if (isFolder && isGdrive) {
      normalizedPath = entry.id
      fileId = entry.id
    } else {
      normalizedPath = currentPath === '/'
        ? entry.name
        : `${currentPath.replace(/\/$/, '')}/${entry.name}`
      fileId = isGdrive ? entry.id : ''
    }
    setShareFile({
      entry,
      configId: activeConfig.id,
      filePath: normalizedPath,
      fileId,
      fileName: entry.name,
      itemType: isFolder ? 'folder' : 'file',
      isDir: isFolder,
    })
    setShareOpen(true)
  }

  function browseBreadcrumb(idx) {
    const target = breadcrumbs[idx]
    if (!target) return
    
    // Nếu bấm vào HOME (ROOT)
    if (target.id === 'ROOT') {
      setActiveConfig(null)
      setBreadcrumbs([{ id: 'ROOT', name: 'Home' }])
      setEntries([])
      clearDocumentSearch()
      return
    }

    // Normal folder browse
    setBreadcrumbs(prev => prev.slice(0, idx + 1))
    browseFolder(activeConfig.id, target.id)
  }

  function goBack() {
    const idx = documentsBackIndex(breadcrumbs)
    if (idx === null) return
    browseBreadcrumb(idx)
  }

  // Nút Back điện thoại: quay ra thư mục cha từng cấp một
  // (SOFT -> GOOGLE DRIVE -> gốc Tài liệu), chỉ khi ở gốc Tài liệu
  // mới để backButton.js đưa về Dashboard. Modal/sheet/viewer đang mở
  // thì không chặn sự kiện, để lớp trên cùng đóng trước.
  const docOverlayOpen = showConfig || showPerms || viewerOpen || ooOpen || !!craftEntry || !!craftFile
    || drawioOpen || !!pdfPagesFile || shareOpen || showUpload || showCreateFolder || showLightbox
    || contextMenu.visible || !!configMenu || showSortSheet || showCreateSheet || showAiIndex || showMoreMenu
  useEffect(() => {
    const onHardwareBack = (event) => {
      if (docOverlayOpen) return
      if (documentsBackIndex(breadcrumbs) === null) return
      event.preventDefault()
      goBack()
    }
    window.addEventListener('gf:hardware-back', onHardwareBack)
    return () => window.removeEventListener('gf:hardware-back', onHardwareBack)
    // goBack/browseBreadcrumb đọc breadcrumbs + activeConfig hiện tại
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [breadcrumbs, activeConfig, docOverlayOpen])

  // ── Upload & Create Folder Functions (OPTIMIZED PROGRESS) ─────────
  async function handleUploadFiles(files) {
    if (!activeConfig || !files || files.length === 0) return
    const currentPath = breadcrumbs.at(-1).id
    const filesList = Array.from(files)
    const totalBytes = filesList.reduce((sum, f) => sum + (f.size || 0), 0)

    setUploading(true)
    setUploadError('')
    setUploadProgress(1)
    setUploadSuccess(false)
    setUploadStatusText(`Chuẩn bị tải lên ${filesList.length} file...`)
    clearTimeout(uploadCloseTimerRef.current)

    let uploadedBytes = 0
    let lastPercent = 0
    const errors = []

    // Cập nhật thanh tiến trình tổng: tăng dần (không thụt lùi),
    // chặn tối đa 99% cho tới khi server xác nhận hoàn tất.
    const applyProgress = (currentLoaded, index) => {
      let ratio
      if (totalBytes > 0) {
        ratio = (uploadedBytes + currentLoaded) / totalBytes
      } else {
        // File rỗng / không biết kích thước -> chạy theo số lượng file
        ratio = filesList.length > 0 ? (index + 1) / filesList.length : 1
      }
      const percent = Math.min(99, Math.max(1, Math.round(ratio * 100)))
      if (percent >= lastPercent) {
        lastPercent = percent
        setUploadProgress(percent)
      }
    }

    for (let index = 0; index < filesList.length; index++) {
      const file = filesList[index]
      setUploadStatusText(`Đang tải lên (${index + 1}/${filesList.length}): ${file.name}`)

      try {
        await new Promise((resolve, reject) => {
          const formData = new FormData()
          formData.append('file', file)

          const xhr = new XMLHttpRequest()
          xhr.open('POST', apiUrl(`/documents/upload?config_id=${activeConfig.id}&folder_path=${encodeURIComponent(currentPath)}&user_code=${userCode}&user_role=${userRole}`))
          xhr.setRequestHeader('Authorization', 'Bearer ' + sessionStorage.getItem('token'))

          xhr.upload.onprogress = (e) => {
            let currentLoaded
            if (e.lengthComputable && e.total > 0) {
              currentLoaded = e.loaded
            } else if (file.size > 0) {
              // Không có thông tin byte (chunked/stream) -> ước lượng giữa chừng
              // để thanh vẫn di chuyển thay vì đứng yên.
              currentLoaded = file.size * 0.5
            } else {
              currentLoaded = 0
            }
            applyProgress(currentLoaded, index)
          }

          xhr.onload = () => {
            if (xhr.status >= 200 && xhr.status < 300) {
              resolve()
              return
            }
            let errorMsg = `HTTP ${xhr.status}`
            try {
              const errData = JSON.parse(xhr.responseText || '{}')
              if (errData.detail) errorMsg = errData.detail
            } catch (_) {}
            if (activeConfig.type === 'gdrive' && (errorMsg.includes('quota') || errorMsg.includes('dung lượng'))) {
              errorMsg = "Google Drive không đủ dung lượng. Vui lòng dùng Shared Drive hoặc liên hệ admin."
            }
            reject(new Error(errorMsg))
          }

          xhr.onerror = () => reject(new Error('Lỗi mạng, không thể tải file lên'))
          xhr.onabort = () => reject(new Error('Upload bị hủy'))
          xhr.send(formData)
        })

        uploadedBytes += file.size || 0
        applyProgress(file.size || 0, index)
      } catch (err) {
        errors.push(`${file.name}: ${err.message}`)
        uploadedBytes += file.size || 0
        applyProgress(file.size || 0, index)
      }
    }

    setUploading(false)

    if (errors.length > 0) {
      setUploadError(errors.join('\n'))
      return
    }

    // Hoàn tất tải file -> đặt tiến trình 100% và hiện thành công
    setUploadProgress(100)
    setUploadStatusText('Tải lên hoàn tất!')
    setUploadSuccess(true)

    uploadCloseTimerRef.current = setTimeout(() => {
      setShowUpload(false)
      setUploadProgress(0)
      setUploadStatusText('')
      setUploadSuccess(false)
      browseFolder(activeConfig.id, currentPath, { keepSearch: true })
    }, 1200)
  }

  function closeUploadPanel() {
    clearTimeout(uploadCloseTimerRef.current)
    setShowUpload(false)
    setUploadError('')
    setUploadProgress(0)
    setUploadStatusText('')
    setUploadSuccess(false)
  }

  function handleDragOver(e) { e.preventDefault(); e.stopPropagation() }
  function handleDrop(e) {
    e.preventDefault(); e.stopPropagation()
    const files = Array.from(e.dataTransfer.files)
    if (files.length > 0) handleUploadFiles(files)
  }
  function handleFileSelect(e) {
    const files = Array.from(e.target.files)
    if (files.length > 0) handleUploadFiles(files)
    e.target.value = ''
  }

  async function handleCreateFolder() {
    if (!newFolderName.trim() || !activeConfig) return
    const currentPath = breadcrumbs.at(-1).id
    setUploading(true)
    setUploadError('')
    try {
      const response = await fetch(
        apiUrl(`/documents/create-folder?config_id=${activeConfig.id}&parent_path=${encodeURIComponent(currentPath)}&user_code=${userCode}&user_role=${userRole}`),
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer ' + sessionStorage.getItem('token')
          },
          body: JSON.stringify({ folder_name: newFolderName.trim() })
        }
      )
      
      if (!response.ok) {
        const errData = await response.json().catch(() => ({}))
        throw new Error(errData.detail || `HTTP ${response.status}`)
      }
      
      setShowCreateFolder(false)
      setNewFolderName('')
      browseFolder(activeConfig.id, currentPath, { keepSearch: true })
    } catch (err) {
      setUploadError(err.message)
    } finally {
      setUploading(false)
    }
  }

  async function handleDeleteEntry(entry) {
    if (!activeConfig || !confirm(`Xóa ${entry.is_dir ? 'thư mục' : 'file'} "${entry.name}"?`)) return
    const currentPath = breadcrumbs.at(-1).id
    const fullPath = entry.is_dir 
      ? (currentPath === '/' ? entry.name : `${currentPath}/${entry.name}`)
      : (currentPath === '/' ? entry.name : `${currentPath}/${entry.name}`)
    
    setUploading(true)
    setUploadError('')
    try {
      let file_id = ''
      if (activeConfig.type === 'gdrive' && !entry.is_dir) {
        file_id = entry.id || ''
      }
      const response = await fetch(
        apiUrl(`/documents/delete?config_id=${activeConfig.id}&item_path=${encodeURIComponent(fullPath)}&is_dir=${entry.is_dir}&file_id=${encodeURIComponent(file_id)}&user_code=${userCode}&user_role=${userRole}`),
        {
          method: 'DELETE',
          headers: { 'Authorization': 'Bearer ' + sessionStorage.getItem('token') }
        }
      )
      if (!response.ok) {
        const errData = await response.json().catch(() => ({}))
        throw new Error(errData.detail || `HTTP ${response.status}`)
      }
      browseFolder(activeConfig.id, currentPath, { keepSearch: true })
    } catch (err) {
      setUploadError(err.message)
    } finally {
      setUploading(false)
    }
  }

  // ── Config Functions ─────────────────────────────────────────────
  function openConfigForm(cfg) {
    setTestMsg('')
    setTestOk(false)
    setShareScan({ loading: false, shares: [], msg: '', ok: false, key: '' })
    setSubFolders({})
    setSuggestOpen(false)
    setParseNote('')
    if (cfg) {
      setEditingConfig(cfg)
      setConfigForm({ name: cfg.name, type: cfg.type, host: cfg.host || '', port: cfg.port || 0, username: cfg.username || '', password: '', remote_path: cfg.remote_path || '', domain: cfg.domain || '' })
    } else {
      setEditingConfig(null)
      setConfigForm({ ...INITIAL_CONFIG })
    }
    setShowConfig(true)
  }

  function normalizedConfigForm(form = configForm) {
    if (form.type !== 'smb') return { ...form }
    const parsed = parseSmbInput(form.remote_path, form.host)
    const host = parsed.host || form.host.trim()
    const remote_path = parsed.share ? parsed.share + (parsed.sub ? '/' + parsed.sub : '') : form.remote_path.trim()
    return { ...form, host, remote_path }
  }

  async function saveConfig() {
    const form = normalizedConfigForm()
    if (form.host !== configForm.host || form.remote_path !== configForm.remote_path) setConfigForm(form)
    if (!form.name.trim()) { alert('Vui lòng nhập Tên'); return }
    if (form.type !== 'gdrive' && !form.host.trim()) { alert('Vui lòng nhập Host'); return }
    if (form.type === 'smb' && !form.remote_path.trim()) { alert('Vui lòng nhập hoặc chọn Share (bấm Quét Share)'); return }
    if (form.type === 'gdrive' && !form.remote_path.trim()) { alert('Vui lòng nhập Folder ID'); return }
    try {
      const payload = { ...form }
      if (form.type === 'ftp' && !payload.remote_path.trim()) payload.remote_path = '/'
      if (editingConfig) { await updateStorageConfig(editingConfig.id, payload) }
      else { await createStorageConfig(payload) }
      setShowConfig(false)
      loadConfigs()
    } catch (e) { alert('Lưu thất bại') }
  }

  async function removeConfig(id) {
    if (!confirm('Xóa cấu hình storage này?')) return
    try {
      await deleteStorageConfig(id)
      if (activeConfig?.id === id) {
        setActiveConfig(null)
        setBreadcrumbs([{ id: 'ROOT', name: 'Home' }])
      }
      loadConfigs()
    } catch (e) { alert('Xóa thất bại') }
  }

  async function testConn() {
    setTestMsg('Đang kiểm tra…'); setTestOk(false)
    try {
      const form = normalizedConfigForm()
      setConfigForm(form)
      const r = await testStorageConnectionDirect({ ...form, config_id: editingConfig?.id || undefined })
      const data = r.data || {}
      setTestMsg(data.message || (data.success ? 'OK' : 'Failed'))
      setTestOk(!!data.success)
    } catch (e) { setTestMsg(e.response?.data?.detail || 'Lỗi kết nối'); setTestOk(false) }
  }

  // Quét share SMB trên NAS (debounce, cache theo host+username)
  async function runShareScan(force = false) {
    const form = configForm
    if (form.type !== 'smb' || !form.host.trim() || !form.username.trim()) {
      if (force) setShareScan({ loading: false, shares: [], ok: false, key: '', msg: 'Nhập Host + Username trước rồi quét' })
      return
    }
    const key = [form.host.trim(), form.username.trim(), form.domain || '', editingConfig?.id || ''].join('|')
    if (!force && shareScan.key === key && (shareScan.shares.length || shareScan.msg)) return
    setShareScan(prev => ({ ...prev, loading: true, msg: 'Đang quét share…' }))
    try {
      const r = await scanStorageShares({ ...form, config_id: editingConfig?.id || undefined })
      const data = r.data || {}
      setShareScan({ loading: false, shares: data.shares || [], msg: data.message || '', ok: !!data.success, key })
      if (data.success) setSuggestOpen(true)
    } catch (e) {
      setShareScan({ loading: false, shares: [], ok: false, key, msg: e.response?.data?.detail || 'Quét share thất bại' })
    }
  }

  function scheduleShareScan() {
    clearTimeout(scanTimerRef.current)
    scanTimerRef.current = setTimeout(() => runShareScan(false), 600)
  }

  async function loadSubFolders(share) {
    if (!share || subFolders[share]) return
    try {
      const r = await scanStorageFolders({ ...configForm, remote_path: share, config_id: editingConfig?.id || undefined })
      const data = r.data || {}
      if (data.success) setSubFolders(prev => ({ ...prev, [share]: data.folders || [] }))
    } catch (_) { /* gợi ý thư mục con là phụ, im lặng khi lỗi */ }
  }

  function scheduleSubFolders(share) {
    clearTimeout(folderTimerRef.current)
    folderTimerRef.current = setTimeout(() => loadSubFolders(share), 400)
  }

  function applyRemoteValue(raw, fromPaste = false) {
    const parsed = parseSmbInput(raw, configForm.host)
    const isFullPath = /^smb:\/\//i.test(raw.trim()) || raw.trim().startsWith('\\\\') || raw.trim().startsWith('//')
    if (isFullPath && parsed.share) {
      const remote_path = parsed.share + (parsed.sub ? '/' + parsed.sub : '')
      setConfigForm(prev => ({
        ...prev,
        host: parsed.host || prev.host,
        remote_path,
        name: prev.name.trim() ? prev.name : parsed.share,
      }))
      setParseNote(`Đã tách: Host ${parsed.host || configForm.host} · Share ${parsed.share}` + (parsed.sub ? ` · Thư mục ${parsed.sub}` : '') + ' — kiểm tra rồi bấm Lưu')
      setSuggestOpen(false)
      return
    }
    setConfigForm(prev => ({ ...prev, remote_path: raw }))
    setParseNote('')
    setSuggestOpen(true)
    setSuggestIdx(0)
    scheduleShareScan()
    const slash = raw.replace(/\\/g, '/')
    if (slash.includes('/')) scheduleSubFolders(slash.split('/').filter(Boolean)[0])
  }

  function pickSuggestion(value) {
    setConfigForm(prev => ({ ...prev, remote_path: value, name: prev.name.trim() ? prev.name : value.split('/')[0] }))
    setSuggestOpen(false)
    setParseNote('')
    if (!value.includes('/')) scheduleSubFolders(value)
  }

  const remoteSuggestions = (() => {
    if (configForm.type !== 'smb') return []
    const raw = (configForm.remote_path || '').replace(/\\/g, '/')
    const parts = raw.split('/').filter(Boolean)
    const hasSlash = raw.includes('/')
    if (hasSlash && parts.length >= 1) {
      const share = parts[0]
      const subQuery = stripVi(parts.slice(1).join('/'))
      const folders = subFolders[share] || []
      return folders
        .filter(f => !subQuery || stripVi(f).includes(subQuery))
        .slice(0, 8)
        .map(f => ({ value: `${share}/${f}`, label: f, kind: 'Thư mục' }))
    }
    const q = stripVi(raw.trim())
    return shareScan.shares
      .filter(sh => !q || stripVi(sh).includes(q))
      .slice(0, 8)
      .map(sh => ({ value: sh, label: sh, kind: 'Share' }))
  })()

  function onRemoteKeyDown(e) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      setSuggestOpen(true)
      setSuggestIdx(i => {
        const n = remoteSuggestions.length
        if (!n) return 0
        return e.key === 'ArrowDown' ? (i + 1) % n : (i - 1 + n) % n
      })
    } else if (e.key === 'Enter' && suggestOpen && remoteSuggestions.length) {
      e.preventDefault()
      pickSuggestion(remoteSuggestions[Math.min(suggestIdx, remoteSuggestions.length - 1)].value)
    } else if (e.key === 'Escape') {
      setSuggestOpen(false)
    }
  }

  // Placeholder hiệu ứng gõ ví dụ đường dẫn (dừng khi focus/gõ, tôn trọng reduced-motion)
  useEffect(() => {
    if (!showConfig || configForm.type !== 'smb' || configForm.remote_path || remoteFocused) {
      setTypedPlaceholder('')
      return
    }
    const host = configForm.host.trim() || '10.0.0.90'
    const examples = ['HOSO', `\\\\${host}\\HOSO`, `smb://${host}/HOSO`]
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setTypedPlaceholder('VD: HOSO hoặc ' + examples[1])
      return
    }
    let ex = 0, ch = 0, deleting = false, timer
    const tick = () => {
      const full = examples[ex]
      if (!deleting) {
        ch += 1
        setTypedPlaceholder(full.slice(0, ch))
        if (ch >= full.length) { deleting = true; timer = setTimeout(tick, 1400); return }
        timer = setTimeout(tick, 70)
      } else {
        ch -= 1
        setTypedPlaceholder(full.slice(0, Math.max(ch, 0)))
        if (ch <= 0) { deleting = false; ex = (ex + 1) % examples.length; timer = setTimeout(tick, 350); return }
        timer = setTimeout(tick, 35)
      }
    }
    timer = setTimeout(tick, 300)
    return () => clearTimeout(timer)
  }, [showConfig, configForm.type, configForm.remote_path, configForm.host, remoteFocused])

  function loadPerms(storageId) {
    setLoadingFolders(true)
    Promise.all([
      fetch(apiUrl(`/documents/folders?config_id=${storageId}&user_code=${userCode}&user_role=${userRole}`)).then(r => r.json()),
      getStoragePermissions(storageId)
    ]).then(([foldersRes, permsRes]) => {
      setFoldersList(foldersRes.data?.data || [])
      setPerms(permsRes.data?.data || [])
      setShowPerms(true)
    }).catch(() => {
      setFoldersList([])
      setPerms([])
      setShowPerms(true)
    }).finally(() => setLoadingFolders(false))
  }

  async function exportConfigToFile() {
    let payload = { ...configForm }
    if (editingConfig) {
      try {
        const r = await exportStorageConfig(editingConfig.id)
        const d = r.data?.data
        if (d) {
          payload = {
            name: d.name || '',
            type: d.type || '',
            host: d.host || '',
            port: d.port || 0,
            username: d.username || '',
            password: d.password || '',
            remote_path: d.remote_path || '',
            domain: d.domain || '',
          }
        }
      } catch (err) {
        console.warn('Không tải được cấu hình đầy đủ, xuất theo form hiện tại:', err)
      }
    }
    const json = JSON.stringify(payload, null, 2)
    const blob = new Blob([json], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    const safeName = (payload.name || 'storage_config').replace(/[^a-zA-Z0-9_\-]/g, '_')
    link.href = url
    link.download = `storage_config_${safeName}.json`
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    setTimeout(() => URL.revokeObjectURL(url), 2000)
  }

  function importConfigFromFile(e) {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = (ev) => {
      try {
        const data = JSON.parse(ev.target.result)
        setConfigForm({ ...INITIAL_CONFIG, ...data })
        setTestMsg(''); setTestOk(false)
      } catch { alert('File JSON không hợp lệ') }
    }
    reader.readAsText(file)
    e.target.value = ''
  }

  async function addPerm() {
    if (!permForm.folder_path.trim()) return
    if (!permForm.role && !permForm.employee_code && !permForm.department) { alert('Chọn ít nhất Role, Mã NV hoặc Bộ phận'); return }
    try {
      const body = { ...permForm, storage_id: activeConfig.id }
      if (body.department === '__all__') body.department = ''
      await createStoragePermission(body)
      setPermForm({ folder_path: '/', role: '', employee_code: '', department: '', permission: 'read', can_upload: false })
      loadPerms(activeConfig.id)
    } catch (e) { alert('Thêm phân quyền thất bại') }
  }

  async function removePerm(id) {
    try { await deleteStoragePermission(id); loadPerms(activeConfig.id) }
    catch (e) { alert('Xóa thất bại') }
  }


  const breadcrumbEl = (
    <>
      <button type="button" className="doc-breadcrumb-home" onClick={() => browseBreadcrumb(0)} title="Home" aria-label="Về trang chủ tài liệu">
        <Home size={16} />
      </button>
      {breadcrumbs.map((b, i) => {
        if (i === 0) return null
        return (
          <React.Fragment key={b.id + i}>
            <ChevronRight size={11} className="doc-bc-sep" />
            <button type="button"
              className={`doc-bc-item${i === breadcrumbs.length - 1 ? ' active' : ''}`}
              onClick={() => browseBreadcrumb(i)}
              aria-current={i === breadcrumbs.length - 1 ? 'page' : undefined}
            >
              {b.name}
            </button>
          </React.Fragment>
        )
      })}
    </>
  )

  // ── Render ───────────────────────────────────────────────────────
  return (
    <div className={`doc-wrap${activeConfig ? ' in-drive' : ''}${isImageFolder ? ' image-folder' : ''}`}>
      {/* ─── Sticky top: tieu de + toolbar dung yen, chi luoi file cuon ─── */}
      <div className="doc-sticky-top">
      {/* ─── Header ───────────────────────────────────────────── */}
      <div className="doc-header">
        <div className="doc-header-left">
          <Folder size={22} className="doc-title-icon" />
          <h2>{mineScope ? 'Tài liệu của tôi' : 'Tài liệu'}</h2>
          <div className="doc-breadcrumb doc-breadcrumb-inline">{breadcrumbEl}</div>
        </div>
        <div className="doc-header-right">
          {isAdmin && (
            <>
              <button className="doc-btn doc-btn-secondary" onClick={() => setShowAiIndex(v => !v)} aria-expanded={showAiIndex}>
                <Search size={15} /> <span>Chỉ mục Trợ lý AI</span>
              </button>
              <button className="doc-btn doc-btn-secondary" onClick={() => openConfigForm(null)} aria-label="Thêm ổ đĩa storage" title="Thêm ổ đĩa storage">
                <Plus size={15} /> <span>Thêm Storage (Ổ đĩa)</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* ─── Toolbar ──────────────────────────────────────────── */}
      <div className={`doc-toolbar${searchOpen ? ' doc-search-is-open' : ''}`}>
        <div className="doc-breadcrumb doc-breadcrumb-desktop">{breadcrumbEl}</div>
        
        <div className="doc-toolbar-actions">
          {/* Các nút này chỉ hiện khi đã chui vào 1 ổ đĩa (activeConfig != null) */}
          {activeConfig && (
            <>
              <div className={`doc-search-expand${searchOpen ? ' is-open' : ''}${searchQuery ? ' has-query' : ''}`}>
                {!searchOpen ? (
                  <button
                    ref={searchButtonRef}
                    type="button"
                    className="doc-search-open-btn"
                    onClick={openDocumentSearch}
                    aria-label="Tìm file trong thư mục"
                    aria-expanded="false"
                    title="Tìm file"
                  >
                    <Search size={18} />
                    <span>Tìm file</span>
                  </button>
                ) : (
                  <form
                    className="doc-search-form"
                    role="search"
                    onSubmit={e => { e.preventDefault(); submitDocumentSearch() }}
                  >
                    <Search size={18} className="doc-search-mini-icon" aria-hidden="true" />
                    <input
                      ref={searchInputRef}
                      type="search"
                      className="doc-search-mini-input"
                      aria-label="Tìm file trong thư mục"
                      aria-expanded="true"
                      placeholder="Tìm trong thư mục này…"
                      autoComplete="off"
                      enterKeyHint="search"
                      value={searchDraft}
                      onChange={e => setSearchDraft(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === 'Escape') {
                          e.preventDefault()
                          clearDocumentSearch()
                          window.requestAnimationFrame(() => searchButtonRef.current?.focus())
                        }
                      }}
                    />
                    {searchQuery && searchDraft.trim() === searchQuery && (
                      <span className="doc-search-count" aria-live="polite">
                        {entriesTotal} kết quả
                      </span>
                    )}
                    <button
                      type="button"
                      className="doc-search-mini-clear"
                      onClick={() => {
                        clearDocumentSearch()
                        window.requestAnimationFrame(() => searchButtonRef.current?.focus())
                      }}
                      aria-label="Xoá tìm kiếm và đóng"
                      title="Xoá và đóng"
                    >
                      <X size={17} />
                    </button>
                  </form>
                )}
              </div>
              <button type="button" className="doc-mobile-sort-btn" onClick={() => setShowSortSheet(true)} aria-label="Sắp xếp tài liệu">
                <ArrowUpDown size={14} />
                <span className="doc-mobile-sort-label">{currentSort.short}</span>
                {!loading && filteredEntries.length > 0 && (
                  <span className="doc-mobile-count">· {entriesTotal}</span>
                )}
              </button>
              <button
                type="button"
                className="doc-mobile-view-btn"
                onClick={() => selectViewMode(viewMode === 'grid' ? 'list' : 'grid')}
                aria-label={viewMode === 'grid' ? 'Chuyển sang dạng danh sách' : 'Chuyển sang dạng lưới'}
                title={viewMode === 'grid' ? 'Dạng danh sách' : 'Dạng lưới'}
              >
                {viewMode === 'grid' ? <List size={19} /> : <LayoutGrid size={19} />}
              </button>
              {(isAdmin || canUploadCurrent) && (
                <div className="doc-upload-actions-inline" style={{ display: 'flex', gap: '0.5rem' }}>
                  <button className="doc-btn doc-btn-primary" onClick={() => setShowUpload(true)} title="Tải file lên" aria-label="Tải file lên">
                    <UploadCloud size={15} /> <span>Upload</span>
                  </button>
                  <button className="doc-btn doc-btn-secondary" onClick={() => setShowCreateFolder(true)} title="Tạo thư mục" aria-label="Tạo thư mục">
                    <FolderPlus size={15} /> <span>Thư mục</span>
                  </button>
                </div>
              )}
              {isAdmin && (
                <button className="doc-btn doc-btn-ghost doc-hide-mobile" onClick={() => loadPerms(activeConfig.id)} title="Phân quyền ổ đĩa">
                  <Shield size={15} />
                </button>
              )}
            </>
          )}
          
          <div className="doc-view-toggle">
            <button type="button" className={`doc-view-btn${viewMode === 'list' ? ' active' : ''}`}
              onClick={() => selectViewMode('list')} title="Xem dạng danh sách" aria-label="Xem dạng danh sách" aria-pressed={viewMode === 'list'}>
              <List size={15} />
            </button>
            <button type="button" className={`doc-view-btn${viewMode === 'grid' ? ' active' : ''}`}
              onClick={() => selectViewMode('grid')} title="Xem dạng lưới" aria-label="Xem dạng lưới" aria-pressed={viewMode === 'grid'}>
              <LayoutGrid size={15} />
            </button>
          </div>
          <div className="doc-view-toggle" role="group" aria-label="Trình xem tài liệu mặc định">
            <button type="button" className={`doc-btn${!craftMode ? ' doc-btn-primary' : ' doc-btn-ghost'}`}
              aria-pressed={!craftMode} onClick={() => selectPreviewEngine(false)}>
              OnlyOffice
            </button>
            <button type="button" className={`doc-btn${craftMode ? ' doc-btn-primary' : ' doc-btn-ghost'}`}
              aria-pressed={craftMode} onClick={() => selectPreviewEngine(true)}
              title="Word và Excel dùng Craft; định dạng chưa hỗ trợ tiếp tục dùng OnlyOffice">
              <FileCog size={15} /> Craft<span className="craft-beta">&nbsp;(beta)</span>
            </button>
          </div>
          <button className="doc-btn doc-btn-ghost doc-btn-icon doc-hide-mobile" onClick={() => {
            if (activeConfig) browseFolder(activeConfig.id, breadcrumbs.at(-1).id, { keepSearch: true })
            else loadConfigs()
          }} title="Làm mới">
            <RefreshCw size={15} />
          </button>
          <div className="doc-more-wrap">
            <button type="button" className="doc-btn doc-btn-ghost doc-btn-icon" onClick={() => setShowMoreMenu(v => !v)} title="Thêm" aria-label="Thêm tùy chọn" aria-haspopup="menu" aria-expanded={showMoreMenu}>
              <MoreVertical size={16} />
            </button>
            {showMoreMenu && (
              <>
                <div className="doc-more-backdrop" onClick={() => setShowMoreMenu(false)} />
                <div className="doc-more-menu">
                  {isAdmin && activeConfig && (
                    <button onClick={() => { setShowMoreMenu(false); loadPerms(activeConfig.id) }}>
                      <Shield size={15} /> Phân quyền ổ đĩa
                    </button>
                  )}
                  <button onClick={() => {
                    setShowMoreMenu(false)
                    if (activeConfig) browseFolder(activeConfig.id, breadcrumbs.at(-1).id, { keepSearch: true })
                    else loadConfigs()
                  }}>
                    <RefreshCw size={15} /> Làm mới
                  </button>
                  {activeConfig && !isImageFolder && (
                    <div className="doc-more-engine-group">
                      <div className="doc-more-divider" />
                      <div className="doc-more-section-label">Trình xem tài liệu</div>
                      <button onClick={() => { selectPreviewEngine(false); setShowMoreMenu(false) }}>
                        <Eye size={15} /> OnlyOffice {!craftMode && <Check size={14} className="doc-more-check" />}
                      </button>
                      <button onClick={() => { selectPreviewEngine(true); setShowMoreMenu(false) }}>
                        <FileCog size={15} /> Craft (beta) {craftMode && <Check size={14} className="doc-more-check" />}
                      </button>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      </div>{/* /doc-sticky-top */}

      {isAdmin && showAiIndex && (
        <DocAiIndexPanel onClose={() => setShowAiIndex(false)}
          onOpenPerms={(row) => loadPerms(row.id)} />
      )}

      {/* ─── ROOT VIEW: Xem danh sách Storage như thư mục gốc ───── */}
      {!activeConfig && (
        <div className="doc-root-view" style={{ flex: 1, overflow: 'auto' }}>
          {configs.length === 0 ? (
            <div className="doc-grid-state doc-grid-empty">
              <Server size={48} />
              <p>Chưa có ổ đĩa lưu trữ nào được cấu hình.</p>
            </div>
          ) : viewMode === 'grid' ? (
            <div className="doc-card-grid">
              {configs.map(cfg => {
                const IconComp = cfg.type === 'gdrive' ? Cloud : (cfg.type === 'smb' ? Server : Wifi)
                return (
                  <div key={cfg.id} className="doc-card doc-card-dir" role="button" tabIndex={0}
                    onClick={() => selectConfig(cfg)} onKeyDown={cardKey(() => selectConfig(cfg))} aria-label={`Mở ổ đĩa ${cfg.name}`}>
                    <div className="doc-card-icon">
                      <IconComp size={40} color="#3b82f6" />
                    </div>
                    <div className="doc-card-foot">
                      <span className="doc-card-foot-icon" style={{ color: '#0a5b35' }}><IconComp size={20} /></span>
                      <span className="doc-card-foot-main">
                        <span className="doc-card-name" title={cfg.name}>{cfg.name}</span>
                        <span className="doc-card-meta">{cfg.type.toUpperCase()}</span>
                      </span>
                      {isAdmin ? (
                        <button type="button" className="doc-card-more" aria-label={`Tùy chọn ổ đĩa ${cfg.name}`} aria-haspopup="menu"
                          onClick={(e) => { e.stopPropagation(); setConfigMenu(cfg) }}>
                          <MoreVertical size={20} />
                        </button>
                      ) : <span className="doc-card-more-spacer" />}
                    </div>
                    {isAdmin && (
                      <>
                        <button className="doc-card-preview" style={{right: '2.5rem'}}
                          onClick={(e) => { e.stopPropagation(); openConfigForm(cfg); }} title="Cài đặt">
                          <Settings size={14} />
                        </button>
                        <button className="doc-card-share" style={{right: '0.5rem', color: '#dc2626'}}
                          onClick={(e) => { e.stopPropagation(); removeConfig(cfg.id); }} title="Xóa ổ đĩa">
                          <Trash2 size={14} />
                        </button>
                      </>
                    )}
                  </div>
                )
              })}
            </div>
          ) : (
            <div className="doc-grid">
              <div className="doc-grid-header">
                <span className="doc-col-name">Tên Ổ đĩa</span>
                <span className="doc-col-size">Loại Storage</span>
                <span className="doc-col-date"></span>
                <span className="doc-col-actions"></span>
              </div>
              <div className="doc-grid-body">
                {configs.map(cfg => {
                  const IconComp = cfg.type === 'gdrive' ? Cloud : (cfg.type === 'smb' ? Server : Wifi)
                  return (
                    <div key={cfg.id} className="doc-grid-row" onClick={() => selectConfig(cfg)} style={{ cursor: 'pointer' }}>
                      <div className="doc-col-name">
                        <span className="doc-list-icon-slot"><IconComp size={26} style={{ color: '#0a5b35', flexShrink: 0 }} /></span>
                        <span className="doc-entry-main">
                          <span className="doc-entry-name" style={{ fontWeight: 600 }}>{cfg.name}</span>
                          <span className="doc-entry-meta">{cfg.type.toUpperCase()}</span>
                        </span>
                      </div>
                      <div className="doc-col-size">{cfg.type.toUpperCase()}</div>
                      <div className="doc-col-date"></div>
                      <div className="doc-col-actions">
                        {isAdmin && (
                          <button type="button" className="doc-row-more" aria-label={`Tùy chọn ổ đĩa ${cfg.name}`} aria-haspopup="menu"
                            onClick={(e) => { e.stopPropagation(); setConfigMenu(cfg) }}>
                            <MoreVertical size={20} />
                          </button>
                        )}
                        {isAdmin && (
                          <>
                            <button className="doc-row-action" title="Cài đặt" onClick={(e) => { e.stopPropagation(); openConfigForm(cfg) }}>
                              <Settings size={14} />
                            </button>
                            <button className="doc-row-action" title="Xóa" style={{color: '#dc2626'}} onClick={(e) => { e.stopPropagation(); removeConfig(cfg.id) }}>
                              <Trash2 size={14} />
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ─── FILE BROWSER VIEW ──────────────────────────────────── */}
      {activeConfig && (
        <>
          {browseError && !loading && (
            <div className="doc-grid-state doc-grid-error">
              <Folder size={40} />
              <p>{browseError}</p>
              <button className="doc-btn doc-btn-secondary" onClick={() => browseFolder(activeConfig.id, breadcrumbs.at(-1).id, { keepSearch: true })}>Thử lại</button>
            </div>
          )}

          {!loading && !browseError && filteredEntries.length === 0 && (
            <div className="doc-grid-state doc-grid-empty">
              <FolderOpen size={48} />
              <p>{searchQuery ? 'Không tìm thấy file nào' : 'Thư mục này đang trống'}</p>
            </div>
          )}

          {loading && (
            viewMode === 'grid' ? <SkeletonCards count={8} /> : (
              <div className="doc-grid">
                <div className="doc-grid-header">
                  <span className="doc-col-name">Tên</span>
                  <span className="doc-col-size">Kích thước</span>
                  <span className="doc-col-date">Cập nhật</span>
                  {isAdmin && <span className="doc-col-actions" />}
                </div>
                <SkeletonRows count={6} />
              </div>
            )
          )}

          {/* Grid View */}
          {!loading && !browseError && viewMode === 'grid' && filteredEntries.length > 0 && (() => {
            const renderGridCard = (e, i) => {
              const { icon: IconComp, color: iconColor } = getFileIcon(e.name, e.is_dir)
              const currentPath = breadcrumbs.at(-1).id
              const isImg = !e.is_dir && isImageFile(e.name)
              const thumbUrl = isImg ? buildThumbnailUrl(activeConfig, e, currentPath, userCode, userRole) : null
              const extBadge = !e.is_dir && !isImg ? fileExtLabel(e.name) : ''
              return (
                <div key={`${e.is_dir ? 'd' : 'f'}-${e.id || e.name}-${i}`} className={`doc-card${e.is_dir ? ' doc-card-dir' : ' doc-card-file'}${isImg ? ' doc-card-image' : ''}`}
                  role="button" tabIndex={0}
                  onClick={() => {
                    if (longPressFiredRef.current) { longPressFiredRef.current = false; return }
                    e.is_dir ? openFolder(e) : handlePreviewFile(e)
                  }}
                  onKeyDown={cardKey(() => e.is_dir ? openFolder(e) : handlePreviewFile(e))}
                  onContextMenu={(ev) => handleContextMenu(ev, e)}
                  onPointerDown={isImg ? (ev) => startCardLongPress(ev, e) : undefined}
                  onPointerMove={isImg ? moveCardLongPress : undefined}
                  onPointerUp={isImg ? cancelCardLongPress : undefined}
                  onPointerLeave={isImg ? cancelCardLongPress : undefined}
                  onPointerCancel={isImg ? cancelCardLongPress : undefined}
                  aria-label={`${e.is_dir ? 'Mở thư mục' : 'Mở'} ${e.name}`}
                  title={e.name}>
                  <div className="doc-card-icon">
                    {isImg && thumbUrl ? (
                      <img src={thumbUrl} alt={e.name} loading="lazy" decoding="async" draggable={false} className="doc-card-thumb" referrerPolicy="no-referrer"
                        onError={(ev) => {
                          ev.currentTarget.style.display = 'none'
                          ev.currentTarget.nextSibling.style.display = 'flex'
                        }}
                      />
                    ) : null}
                    <span className="doc-card-icon-fallback" style={{ display: isImg && thumbUrl ? 'none' : 'flex', color: iconColor }}>
                      {e.is_dir
                        ? <PhosphorDuotoneIcon name="documents" size={48} />
                        : <IconComp size={44} style={{ color: iconColor }} />}
                    </span>
                    {extBadge && <span className="doc-card-ext-badge" style={{ color: iconColor }}>{extBadge}</span>}
                  </div>

                  {isImg ? (
                    /* Thẻ ảnh: chỉ hiện ảnh, giữ ⋮ nhỏ phủ góc để thao tác */
                    <button type="button" className="doc-card-more doc-card-more-overlay" aria-label={`Tùy chọn ${e.name}`} aria-haspopup="menu"
                      onClick={(ev) => openEntryActions(ev, e)}>
                      <MoreVertical size={16} />
                    </button>
                  ) : (
                    <div className="doc-card-foot">
                      <span className="doc-card-foot-icon" style={{ color: iconColor }}>
                        {e.is_dir ? <PhosphorDuotoneIcon name="documents" size={22} /> : <IconComp size={18} />}
                      </span>
                      <span className="doc-card-foot-main">
                        <span className="doc-card-name">{e.name}</span>
                        <span className="doc-card-meta">{entryMeta(e)}</span>
                      </span>
                      <button type="button" className="doc-card-more" aria-label={`Tùy chọn ${e.name}`} aria-haspopup="menu"
                        onClick={(ev) => openEntryActions(ev, e)}>
                        <MoreVertical size={18} />
                      </button>
                    </div>
                  )}

                  {!isImg && !e.is_dir && canPreviewFile(e.name) && (
                    <button className="doc-card-preview" onClick={(ev) => { ev.stopPropagation(); handlePreviewFile(e) }} title="Xem trước">
                      <Eye size={14} />
                    </button>
                  )}
                  {!isImg && !e.is_dir && isCraftOpenable(e.name) && (
                    <button className="doc-card-preview" style={{ right: '6.4rem' }} onClick={(ev) => { ev.stopPropagation(); openWithCraft(e, currentPath) }} title="Mở bằng Craft (Word/Grid/Pdf, không cần OnlyOffice)">
                      <FileCog size={14} />
                    </button>
                  )}
                  {!isImg && (<>
                  <button className="doc-card-share" onClick={(ev) => { ev.stopPropagation(); handleShareEntry(e) }} title={e.is_dir ? 'Chia sẻ thư mục' : 'Chia sẻ'}>
                    <Share2 size={14} />
                  </button>
                  {!e.is_dir && (
                    <button className="doc-card-download" onClick={(ev) => { ev.stopPropagation(); handleDownloadFile(e) }} title="Tải xuống">
                      <Download size={14} />
                    </button>
                  )}
                  {canDeleteCurrent && (
                    <button className="doc-card-delete" onClick={(ev) => { ev.stopPropagation(); handleDeleteEntry(e) }} title="Xóa">
                      <Trash2 size={14} />
                    </button>
                  )}
                  </>)}
                </div>
              )
            }
            const hasBoth = visibleDirs.length > 0 && visibleFiles.length > 0
            return (
              <div className="doc-drive-sections">
                {visibleDirs.length > 0 && (
                  <>
                    {hasBoth && <div className="doc-section-label">Thư mục ({entriesTotalDirs || visibleDirs.length})</div>}
                    <div className="doc-card-grid doc-card-grid-dirs">
                      {breadcrumbs.length > 2 && (
                        <div className="doc-card doc-card-dir doc-card-back" role="button" tabIndex={0} onClick={goBack} onKeyDown={cardKey(goBack)} aria-label="Quay lại thư mục trước">
                          <div className="doc-card-icon"><FolderOpen size={40} color="#94a3b8" /></div>
                          <div className="doc-card-foot">
                            <span className="doc-card-foot-icon" style={{ color: '#64748b' }}><FolderOpen size={20} /></span>
                            <span className="doc-card-foot-main"><span className="doc-card-name">.. / Quay lại</span></span>
                            <span className="doc-card-more-spacer" />
                          </div>
                        </div>
                      )}
                      {visibleDirs.map((e, i) => renderGridCard(e, i))}
                    </div>
                  </>
                )}
                {visibleFiles.length > 0 && (
                  <>
                    {hasBoth && <div className="doc-section-label">Tệp ({entriesTotalFiles || visibleFiles.length})</div>}
                    <div className="doc-card-grid doc-card-grid-files">
                      {visibleDirs.length === 0 && breadcrumbs.length > 2 && (
                        <div className="doc-card doc-card-dir doc-card-back" role="button" tabIndex={0} onClick={goBack} onKeyDown={cardKey(goBack)} aria-label="Quay lại thư mục trước">
                          <div className="doc-card-icon"><FolderOpen size={40} color="#94a3b8" /></div>
                          <div className="doc-card-foot">
                            <span className="doc-card-foot-icon" style={{ color: '#64748b' }}><FolderOpen size={20} /></span>
                            <span className="doc-card-foot-main"><span className="doc-card-name">.. / Quay lại</span></span>
                            <span className="doc-card-more-spacer" />
                          </div>
                        </div>
                      )}
                      {visibleFiles.map((e, i) => renderGridCard(e, i))}
                    </div>
                  </>
                )}
              </div>
            )
          })()}

          {/* List View */}
          {!loading && !browseError && viewMode === 'list' && filteredEntries.length > 0 && (
            <div className="doc-grid">
              <div className="doc-grid-header">
                <span className="doc-col-name">Tên</span>
                <span className="doc-col-size">Kích thước</span>
                <span className="doc-col-date">Cập nhật</span>
                <span className="doc-col-actions" />
              </div>
              <div className="doc-grid-body">
                {breadcrumbs.length > 2 && (
                  <div className="doc-grid-row doc-back-row" onClick={goBack} style={{ cursor: 'pointer' }}>
                    <div className="doc-col-name"><span className="doc-list-icon-slot"><FolderOpen size={26} color="#64748b" /></span><span className="doc-entry-main"><span className="doc-back-link">.. / Quay lại</span></span></div>
                    <div className="doc-col-size" />
                    <div className="doc-col-date" />
                    <div className="doc-col-actions" />
                  </div>
                )}
                {visibleEntries.map((e, i) => {
                  const { icon: IconComp, color: iconColor } = getFileIcon(e.name, e.is_dir)
                  const currentPath = breadcrumbs.at(-1).id
                  const isImg = !e.is_dir && isImageFile(e.name)
                  const thumbUrl = isImg ? buildThumbnailUrl(activeConfig, e, currentPath, userCode, userRole) : null
                  return (
                    <div key={i} className="doc-grid-row"
                      onClick={() => e.is_dir ? openFolder(e) : handlePreviewFile(e)}
                      onContextMenu={(ev) => handleContextMenu(ev, e)}
                      style={{ cursor: 'pointer' }}>
                      <div className="doc-col-name">
                        {isImg && thumbUrl ? (
                          <div className="doc-list-thumb-wrap">
                            <img src={thumbUrl} alt={e.name} loading="lazy" decoding="async" className="doc-list-thumb" referrerPolicy="no-referrer"
                              onError={(ev) => {
                                ev.currentTarget.style.display = 'none'
                                ev.currentTarget.parentElement.nextSibling?.removeAttribute('style')
                                const fallback = ev.currentTarget.closest('.doc-col-name')?.querySelector('.doc-list-icon-fallback')
                                if (fallback) fallback.style.display = 'flex'
                              }}
                            />
                          </div>
                        ) : e.is_dir ? (
                          <span className="doc-list-icon-slot doc-list-folder-icon" style={{ color: iconColor }}><PhosphorDuotoneIcon name="documents" size={30} /></span>
                        ) : (
                          <span className="doc-list-icon-slot"><IconComp size={26} style={{ color: iconColor, flexShrink: 0 }} /></span>
                        )}
                        {isImg && thumbUrl && (
                          <IconComp size={18} className="doc-list-icon-fallback" style={{ color: iconColor, flexShrink: 0, display: 'none' }} />
                        )}
                        <span className="doc-entry-main">
                          <span className="doc-entry-name">{e.name}</span>
                          <span className="doc-entry-meta">{entryMeta(e)}</span>
                        </span>
                      </div>
                      <div className="doc-col-size">{e.is_dir ? '' : formatSize(e.size)}</div>
                      <div className="doc-col-date">{formatDate(e.modified)}</div>
                      <div className="doc-col-actions">
                        <button type="button" className="doc-row-more" aria-label={`Tùy chọn ${e.name}`} aria-haspopup="menu"
                          onClick={(ev) => openEntryActions(ev, e)}>
                          <MoreVertical size={20} />
                        </button>
                        {!e.is_dir && canPreviewFile(e.name) && (
                          <button className="doc-row-action" title="Xem trước" onClick={(ev) => { ev.stopPropagation(); handlePreviewFile(e); }}>
                            <Eye size={14} />
                          </button>
                        )}
                        {!isImg && !e.is_dir && isCraftOpenable(e.name) && (
                          <button className="doc-row-action" title="Mở bằng Craft (Word/Grid/Pdf, không cần OnlyOffice)" onClick={(ev) => { ev.stopPropagation(); openWithCraft(e, breadcrumbs.at(-1).id); }}>
                            <FileCog size={14} />
                          </button>
                        )}
                        <button className="doc-row-action" title={e.is_dir ? 'Chia sẻ thư mục' : 'Chia sẻ'} onClick={(ev) => { ev.stopPropagation(); handleShareEntry(e); }}>
                          <Share2 size={14} />
                        </button>
                        {!e.is_dir && (
                          <button className="doc-row-action" title="Tải xuống" onClick={(ev) => { ev.stopPropagation(); handleDownloadFile(e); }}>
                            <Download size={14} />
                          </button>
                        )}
                        {canDeleteCurrent && (
                          <button className="doc-row-action" title="Xóa" style={{ color: '#dc2626' }} onClick={(ev) => { ev.stopPropagation(); handleDeleteEntry(e); }}>
                            <Trash2 size={14} />
                          </button>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          )}
        </>
      )}

      {activeConfig && !loading && !browseError && (filteredEntries.length > visibleEntries.length || entriesHasMore) && (
        <div style={{ textAlign: 'center', padding: '12px 0 20px' }}>
          <button className="doc-btn doc-btn-secondary" onClick={loadMoreEntries} disabled={loadingMoreEntries}>
            {loadingMoreEntries ? 'Đang tải thêm…' : `Hiện thêm (${Math.max(0, entriesTotal - visibleEntries.length)} mục còn lại)`}
          </button>
        </div>
      )}

      {/* ─── Config Panel ────────────────────────────────────── */}
      {showConfig && <div className="panel-overlay open" onClick={() => setShowConfig(false)} />}
      {showConfig && (
        <div className="side-panel open panel-config">
          <div className="panel-body">
            <h3>{editingConfig ? 'Sửa cấu hình' : 'Thêm Ổ đĩa Storage'}</h3>
            <p className="panel-subtitle">Cấu hình kết nối tới máy chủ file qua SMB, FTP, hoặc Google Drive.</p>

            <div className="btn-import-export">
              <button className="btn-ie" onClick={() => fileInputRef.current?.click()}><Upload size={13} /> Import JSON</button>
              <button className="btn-ie" onClick={exportConfigToFile}><Download size={13} /> Export JSON</button>
            </div>
            <input ref={fileInputRef} type="file" accept=".json" style={{ display: 'none' }} onChange={importConfigFromFile} />

            <div className="form-group">
              <label className="doc-label">Tên</label>
              <input className="salary-pwd-input" value={configForm.name} onChange={e => setConfigForm({ ...configForm, name: e.target.value })} placeholder="VD: File Server Sản xuất" />
            </div>
            <div className="form-group">
              <label className="doc-label">Loại Storage</label>
              <select className="salary-pwd-input" value={configForm.type}
                onChange={e => {
                  const t = e.target.value
                  setConfigForm({ ...configForm, type: t, port: t === 'smb' ? 445 : (t === 'ftp' ? 21 : 0), host: t === 'gdrive' ? '' : configForm.host, remote_path: t === 'gdrive' ? '' : (t === 'smb' ? '' : '/'), username: '', password: '', domain: '' })
                }}>
                <option value="smb">SMB (Windows Share)</option>
                <option value="ftp">FTP</option>
                <option value="gdrive">Google Drive</option>
              </select>
            </div>

            {configForm.type !== 'gdrive' ? (
              <>
                <div className="form-group">
                  <label className="doc-label">Host</label>
                  <input className="salary-pwd-input" value={configForm.host} onChange={e => setConfigForm({ ...configForm, host: e.target.value })} placeholder="10.0.0.1" />
                </div>
                <div className="form-row">
                  <div>
                    <label className="doc-label">Port</label>
                    <input className="salary-pwd-input" type="number" value={configForm.port} onChange={e => setConfigForm({ ...configForm, port: parseInt(e.target.value) || (configForm.type === 'smb' ? 445 : 21) })} />
                  </div>
                  <div>
                    <label className="doc-label">Username</label>
                    <input className="salary-pwd-input" value={configForm.username} onChange={e => setConfigForm({ ...configForm, username: e.target.value })} placeholder={configForm.type === 'smb' ? 'goldenfarm\\user' : 'anonymous'} />
                  </div>
                </div>
                <div className="form-group">
                  <label className="doc-label">Password</label>
                  <input className="salary-pwd-input" type="password" value={configForm.password} onChange={e => setConfigForm({ ...configForm, password: e.target.value })} placeholder={editingConfig ? "Để trống = dùng mật khẩu đã lưu" : "********"} />
                </div>
                <div className="form-group">
                  <label className="doc-label">Remote Path / Share</label>
                  {configForm.type === 'smb' ? (
                    <div className="doc-share-field">
                      <div className="doc-share-row">
                        <input className="salary-pwd-input" value={configForm.remote_path}
                          onChange={e => applyRemoteValue(e.target.value)}
                          onPaste={e => { const t = e.clipboardData.getData('text'); if (t && (/^smb:\/\//i.test(t.trim()) || t.trim().startsWith('\\\\') || t.trim().startsWith('//'))) { e.preventDefault(); applyRemoteValue(t, true) } }}
                          onFocus={() => { setRemoteFocused(true); setSuggestOpen(true); scheduleShareScan() }}
                          onBlur={() => { setRemoteFocused(false); setTimeout(() => setSuggestOpen(false), 180) }}
                          onKeyDown={onRemoteKeyDown}
                          placeholder={typedPlaceholder || 'Gõ để tìm share, VD: HOSO'}
                          autoComplete="off" role="combobox" aria-expanded={suggestOpen} aria-label="Remote Path / Share" />
                        <button type="button" className="salary-btn salary-btn-secondary doc-scan-btn" onClick={() => runShareScan(true)} disabled={shareScan.loading}>
                          {shareScan.loading ? 'Đang quét…' : 'Quét Share'}
                        </button>
                      </div>
                      {suggestOpen && (shareScan.loading || remoteSuggestions.length > 0 || shareScan.msg) && (
                        <div className="doc-suggest" role="listbox">
                          {shareScan.loading && <div className="doc-suggest-status">Đang quét share trên {configForm.host || 'NAS'}…</div>}
                          {!shareScan.loading && remoteSuggestions.map((it, i) => (
                            <button type="button" key={it.value} role="option" aria-selected={i === suggestIdx}
                              className={`doc-suggest-item${i === suggestIdx ? ' active' : ''}`}
                              onMouseDown={e => { e.preventDefault(); pickSuggestion(it.value) }}
                              onMouseEnter={() => setSuggestIdx(i)}>
                              <span>{it.label}</span><small>{it.kind}</small>
                            </button>
                          ))}
                          {!shareScan.loading && remoteSuggestions.length === 0 && (
                            <div className="doc-suggest-status">{shareScan.msg || 'Không có gợi ý khớp — kiểm tra Host/Username/Password rồi Quét Share'}</div>
                          )}
                        </div>
                      )}
                      {parseNote && <div className="doc-parse-note">{parseNote}</div>}
                      {!parseNote && shareScan.msg && !suggestOpen && (
                        <div className={`doc-scan-msg ${shareScan.ok ? 'ok' : 'err'}`}>{shareScan.msg}</div>
                      )}
                      <div className="doc-field-hint">Gõ “ho” để hiện HOSO, hoặc dán \\10.0.0.90\HOSO — tự tách Host/Share.</div>
                    </div>
                  ) : (
                    <input className="salary-pwd-input" value={configForm.remote_path} onChange={e => setConfigForm({ ...configForm, remote_path: e.target.value })} placeholder="/" />
                  )}
                </div>
                {configForm.type === 'smb' && (
                  <div className="form-group">
                    <label className="doc-label">Domain (tùy chọn)</label>
                    <input className="salary-pwd-input" value={configForm.domain} onChange={e => setConfigForm({ ...configForm, domain: e.target.value })} placeholder="WORKGROUP" />
                  </div>
                )}
              </>
            ) : (
              <>
                <div className="form-group">
                  <label className="doc-label">Service Account Email</label>
                  <input className="salary-pwd-input" value={configForm.username} onChange={e => setConfigForm({ ...configForm, username: e.target.value })} placeholder="ict-service@goldenfarm.iam.gserviceaccount.com" />
                </div>
                <div className="form-group">
                  <label className="doc-label">Service Account JSON</label>
                  <textarea className="salary-pwd-input" style={{ minHeight: 120, resize: 'vertical' }} value={configForm.password} onChange={e => setConfigForm({ ...configForm, password: e.target.value })} placeholder='{ "type": "service_account", "project_id": "...", "private_key": "..." }' />
                </div>
                <div className="form-group">
                  <label className="doc-label">Folder ID (Thư mục gốc)</label>
                  <input className="salary-pwd-input" value={configForm.remote_path} onChange={e => setConfigForm({ ...configForm, remote_path: e.target.value })} placeholder="1A2B3C4D5E6F7G8H9I0J" />
                </div>
              </>
            )}
            {testMsg && <div className={`doc-test-msg ${testOk ? 'ok' : 'err'}`}>{testMsg}</div>}
            <div className="form-actions">
              <button className="salary-btn salary-btn-secondary" onClick={testConn}>Test Connection</button>
              <button className="salary-btn salary-btn-primary" onClick={saveConfig}>Lưu</button>
              <button className="salary-btn salary-btn-secondary" onClick={() => setShowConfig(false)}>Hủy</button>
            </div>
          </div>
        </div>
      )}

      {/* ─── Permissions Panel ───────────────────────────────── */}
      {showPerms && activeConfig && <div className="panel-overlay open" onClick={() => setShowPerms(false)} />}
      {showPerms && activeConfig && (
        <div className="side-panel open panel-perms">
          <div className="panel-body">
            <h3 style={{ marginBottom: '0.5rem' }}>Phân quyền thư mục</h3>
            <p style={{ fontSize: '0.8rem', color: '#64748b', marginBottom: '1rem' }}>Cấu hình ai có quyền truy cập thư mục nào.</p>

            <div className="perm-form-row">
              <select className="salary-pwd-input" value={permForm.folder_path} onChange={e => setPermForm({ ...permForm, folder_path: e.target.value })}>
                <option value="/">Root (/)</option>
                {foldersList.map(f => (
                  <option key={f.path || f.full_path} value={f.full_path || f.path}>
                    {f.full_path || f.path} {f.name && f.name !== f.full_path ? `(${f.name})` : ''}
                  </option>
                ))}
              </select>
              <select className="salary-pwd-input" value={permForm.role} onChange={e => setPermForm({ ...permForm, role: e.target.value })}>
                <option value="">-- Role --</option>
                <option value="admin">Admin</option>
                <option value="head">Trưởng phòng</option>
                <option value="user">User</option>
              </select>
              <input className="salary-pwd-input" value={permForm.employee_code} onChange={e => setPermForm({ ...permForm, employee_code: e.target.value })} placeholder="Mã NV" />
              <select className="salary-pwd-input" value={permForm.department} onChange={e => setPermForm({ ...permForm, department: e.target.value })}>
                <option value="">-- Bộ phận --</option>
                <option value="__all__">Tất cả user</option>
                {departments.map(d => <option key={d.id} value={d.name}>{d.name}</option>)}
              </select>
              <select className="salary-pwd-input" value={permForm.permission} onChange={e => setPermForm({ ...permForm, permission: e.target.value })}>
                <option value="read">Chỉ xem</option>
                <option value="write">Đọc/Ghi</option>
              </select>
              <label style={{ display: 'flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap', fontSize: '0.8rem' }}>
                <input type="checkbox" checked={permForm.can_upload || false} onChange={e => setPermForm({ ...permForm, can_upload: e.target.checked })} />
                Upload
              </label>
              <button className="salary-btn salary-btn-primary" onClick={addPerm}><Plus size={15} /></button>
            </div>

            <table className="tbl" style={{ fontSize: '0.8rem' }}>
              <thead>
                <tr>
                  <th>Thư mục</th>
                  <th>Role</th>
                  <th>Mã NV</th>
                  <th>Bộ phận</th>
                  <th>Quyền</th>
                  <th>Upload</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {perms.map(p => (
                  <tr key={p.id}>
                    <td>{p.folder_path}</td>
                    <td>{p.role || '--'}</td>
                    <td>{p.employee_code || '--'}</td>
                    <td>{!p.department && !p.role && !p.employee_code ? 'Tất cả' : p.department || '--'}</td>
                    <td>{p.permission === 'write' ? 'Đọc/Ghi' : 'Chỉ xem'}</td>
                    <td>{p.can_upload ? '✓' : '-'}</td>
                    <td><button className="salary-btn" style={{ padding: '2px 6px', fontSize: '0.7rem', color: '#dc2626' }} onClick={() => removePerm(p.id)}><Trash2 size={12} /></button></td>
                  </tr>
                ))}
                {perms.length === 0 && <tr><td colSpan={7} style={{ textAlign: 'center', padding: '1rem', color: '#94a3b8' }}>Chưa có phân quyền (mặc định tất cả được truy cập)</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Context Menu / mobile action sheet */}
      {contextMenu.visible && contextMenu.sheet && (
        <div className="doc-sheet-backdrop" onClick={() => setContextMenu({ visible: false })} />
      )}
      {contextMenu.visible && (
        <div className={`doc-context-menu${contextMenu.sheet ? ' doc-action-sheet' : ''}`}
          style={contextMenu.sheet ? undefined : { left: contextMenu.x, top: contextMenu.y }}
          role="menu" aria-label={`Tùy chọn ${contextMenu.file?.name || ''}`}>
          {contextMenu.sheet && (
            <>
              <div className="doc-sheet-handle" aria-hidden="true" />
              <div className="doc-sheet-head">
              <span className="doc-sheet-icon">
                {contextMenu.file?.is_dir
                  ? <PhosphorDuotoneIcon name="documents" size={28} />
                  : (() => { const { icon: SheetIcon, color } = getFileIcon(contextMenu.file?.name || '', false); return <SheetIcon size={26} style={{ color }} /> })()}
              </span>
              <span className="doc-sheet-head-main">
                <span className="doc-sheet-title">{contextMenu.file?.name}</span>
                <span className="doc-sheet-meta">{contextMenu.file ? entryMeta(contextMenu.file) : ''}</span>
              </span>
              <button type="button" className="doc-sheet-close" aria-label="Đóng tùy chọn"
                onClick={() => setContextMenu({ visible: false })}>
                <X size={20} />
              </button>
            </div>
            </>
          )}
          {!contextMenu.file.is_dir && (
            <button type="button" className="doc-context-menu-item" onClick={() => { handlePreviewFile(contextMenu.file); setContextMenu({ visible: false }) }}>
              <Eye size={15} /> Xem trước
            </button>
          )}
          {!contextMenu.file.is_dir && isCraftOpenable(contextMenu.file.name) && (
            <button type="button" className="doc-context-menu-item" onClick={() => {
              openWithCraft(contextMenu.file, breadcrumbs.at(-1).id)
              setContextMenu({ visible: false })
            }}>
              <FileCog size={15} /> Mở bằng Craft
            </button>
          )}
          <button type="button" className="doc-context-menu-item" onClick={() => { handleShareEntry(contextMenu.file); setContextMenu({ visible: false }) }}>
            <Share2 size={15} /> {contextMenu.file.is_dir ? 'Chia sẻ thư mục' : 'Chia sẻ'}
          </button>
          {!contextMenu.file.is_dir && (
            <button type="button" className="doc-context-menu-item" onClick={() => handleDownloadFile(contextMenu.file)}>
              <Download size={15} /> Tải xuống
            </button>
          )}
          {canDeleteCurrent && (
            <button type="button" className="doc-context-menu-item doc-context-menu-danger" onClick={() => { handleDeleteEntry(contextMenu.file); setContextMenu({ visible: false }) }}>
              <Trash2 size={15} /> Xóa
            </button>
          )}
        </div>
      )}

      {configMenu && (
        <>
          <div className="doc-sheet-backdrop" onClick={() => setConfigMenu(null)} />
          <div className="doc-context-menu doc-action-sheet" role="menu" aria-label={`Tùy chọn ổ đĩa ${configMenu.name}`}>
            <div className="doc-sheet-handle" aria-hidden="true" />
            <div className="doc-sheet-head">
              <span className="doc-sheet-icon" style={{ color: '#0a5b35' }}>
                {configMenu.type === 'gdrive' ? <Cloud size={26} /> : (configMenu.type === 'smb' ? <Server size={26} /> : <Wifi size={26} />)}
              </span>
              <span className="doc-sheet-head-main">
                <span className="doc-sheet-title">{configMenu.name}</span>
                <span className="doc-sheet-meta">{configMenu.type.toUpperCase()}</span>
              </span>
              <button type="button" className="doc-sheet-close" aria-label="Đóng tùy chọn"
                onClick={() => setConfigMenu(null)}>
                <X size={20} />
              </button>
            </div>
            <button type="button" className="doc-context-menu-item" onClick={() => { const cfg = configMenu; setConfigMenu(null); openConfigForm(cfg) }}>
              <Settings size={18} /> Cài đặt ổ đĩa
            </button>
            <button type="button" className="doc-context-menu-item doc-context-menu-danger" onClick={() => { const cfg = configMenu; setConfigMenu(null); removeConfig(cfg.id) }}>
              <Trash2 size={18} /> Xóa ổ đĩa
            </button>
          </div>
        </>
      )}

      {/* Mobile Google Drive FAB (+) — Tạo thư mục / Tải tệp lên / Thêm ổ đĩa */}
      {((activeConfig && (isAdmin || canUploadCurrent)) || (!activeConfig && isAdmin)) && (
        <button
          type="button"
          className="doc-mobile-fab"
          onClick={() => setShowCreateSheet(true)}
          aria-label="Tạo mới hoặc tải lên"
          title="Tạo mới"
        >
          <Plus size={26} strokeWidth={2.4} />
        </button>
      )}

      {/* Mobile Bottom Sheet: Tạo mới (Google Drive style) */}
      {showCreateSheet && (
        <>
          <div className="doc-sheet-backdrop" onClick={() => setShowCreateSheet(false)} />
          <div className="doc-context-menu doc-action-sheet doc-create-sheet" role="dialog" aria-label="Tạo mới">
            <div className="doc-sheet-handle" aria-hidden="true" />
            <div className="doc-create-sheet-title">Tạo mới</div>
            <div className="doc-create-grid">
              {activeConfig && (isAdmin || canUploadCurrent) && (
                <>
                  <button type="button" className="doc-create-tile" onClick={() => { setShowCreateSheet(false); setShowCreateFolder(true) }}>
                    <span className="doc-create-tile-icon folder"><FolderPlus size={24} /></span>
                    <span>Thư mục mới</span>
                  </button>
                  <button type="button" className="doc-create-tile" onClick={() => { setShowCreateSheet(false); setShowUpload(true) }}>
                    <span className="doc-create-tile-icon upload"><UploadCloud size={24} /></span>
                    <span>Tải tệp lên</span>
                  </button>
                </>
              )}
              {!activeConfig && isAdmin && (
                <button type="button" className="doc-create-tile" onClick={() => { setShowCreateSheet(false); openConfigForm(null) }}>
                  <span className="doc-create-tile-icon storage"><Plus size={24} /></span>
                  <span>Thêm ổ đĩa</span>
                </button>
              )}
            </div>
          </div>
        </>
      )}

      {/* Mobile Bottom Sheet: Sắp xếp (Google Drive style) */}
      {showSortSheet && (
        <>
          <div className="doc-sheet-backdrop" onClick={() => setShowSortSheet(false)} />
          <div className="doc-context-menu doc-action-sheet" role="menu" aria-label="Sắp xếp theo">
            <div className="doc-sheet-handle" aria-hidden="true" />
            <div className="doc-create-sheet-title">Sắp xếp theo</div>
            {SORT_OPTIONS.map(opt => (
              <button
                key={opt.key}
                type="button"
                className={`doc-context-menu-item${sortBy === opt.key ? ' is-selected' : ''}`}
                onClick={() => {
                  setSortBy(opt.key)
                  setShowSortSheet(false)
                  if (activeConfig) browseFolder(activeConfig.id, breadcrumbs.at(-1)?.id || '/', { sortBy: opt.key, keepSearch: true })
                }}
              >
                <ArrowUpDown size={16} />
                <span style={{ flex: 1 }}>{opt.label}</span>
                {sortBy === opt.key && <Check size={18} color="#0a5b35" />}
              </button>
            ))}
          </div>
        </>
      )}

      {/* Upload Modal & Tối ưu Thanh Tiến Trình (Progress Bar) */}
      {showUpload && (
        <>
          <div className="panel-overlay open" onClick={() => !uploading && closeUploadPanel()} />
          <div className="side-panel open panel-upload">
            <div className="panel-body">
              <h3 style={{ marginBottom: '0.5rem' }}>Upload File</h3>
              <p style={{ fontSize: '0.8rem', color: '#64748b', marginBottom: '1rem' }}>Thư mục đích: {breadcrumbs.at(-1)?.name || '/'}</p>

              <div className="upload-dropzone" onDragOver={handleDragOver} onDrop={handleDrop} onClick={() => !uploading && document.getElementById('file-input-upload')?.click()}
                style={{ border: '2px dashed #cbd5e1', borderRadius: 12, padding: '2rem', textAlign: 'center', cursor: uploading ? 'not-allowed' : 'pointer', background: '#f8fafc', transition: 'all 0.2s', opacity: uploading ? 0.6 : 1 }}>
                <UploadCloud size={48} style={{ color: '#94a3b8', marginBottom: '0.5rem' }} />
                <p style={{ color: '#64748b', marginBottom: '0.5rem' }}>{uploading ? 'Đang upload...' : 'Kéo thả file vào đây hoặc click để chọn'}</p>
              </div>
              <input id="file-input-upload" type="file" multiple style={{ display: 'none' }} onChange={handleFileSelect} disabled={uploading} />

              {/* Progress Bar UI được tinh chỉnh hiển thị mượt mà hơn */}
              {(uploading || uploadProgress > 0) && (
                <div style={{ marginTop: '1.25rem' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.8rem', color: '#475569', marginBottom: '0.4rem', fontWeight: 500 }}>
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '80%' }}>
                      {uploadStatusText || 'Đang tiến hành upload...'}
                    </span>
                    <span>{uploadProgress}%</span>
                  </div>
                  <div style={{ height: 10, background: '#e2e8f0', borderRadius: 5, overflow: 'hidden' }}>
                    <div style={{
                      height: '100%',
                      width: `${uploadProgress}%`,
                      background: uploadSuccess ? '#16a34a' : 'linear-gradient(90deg, #3b82f6, #8b5cf6)',
                      transition: 'width 0.2s ease-in-out'
                    }} />
                  </div>
                </div>
              )}

              {uploadSuccess && !uploading && (
                <div className="doc-upload-success" style={{ marginTop: '1rem', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.5rem', padding: '0.75rem 0' }}>
                  <CheckCircle2 size={48} color="#16a34a" />
                  <p style={{ margin: 0, color: '#16a34a', fontSize: '0.95rem', fontWeight: 600 }}>Upload thành công!</p>
                </div>
              )}

              {uploadError && <div style={{ marginTop: '1rem', padding: '0.75rem', background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 8, color: '#dc2626', fontSize: '0.8rem', whiteSpace: 'pre-wrap' }}>{uploadError}</div>}

              <div style={{ marginTop: '1.5rem', display: 'flex', gap: '0.5rem', justifyContent: 'flex-end' }}>
                <button className="salary-btn salary-btn-secondary" onClick={closeUploadPanel} disabled={uploading}>Đóng</button>
              </div>
            </div>
          </div>
        </>
      )}

      {/* Create Folder */}
      {showCreateFolder && (
        <>
          <div className="panel-overlay open" onClick={() => !uploading && setShowCreateFolder(false)} />
          <div className="side-panel open panel-create-folder">
            <div className="panel-body">
              <h3 style={{ marginBottom: '0.5rem' }}>Tạo thư mục mới</h3>
              <p style={{ fontSize: '0.8rem', color: '#64748b', marginBottom: '1rem' }}>
                Thư mục đích: {breadcrumbs.at(-1)?.name || '/'}
              </p>

              <div className="form-group">
                <label className="doc-label">Tên thư mục</label>
                <input
                  className="salary-pwd-input"
                  value={newFolderName}
                  onChange={e => setNewFolderName(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') handleCreateFolder() }}
                  placeholder="VD: Hợp đồng 2026"
                  autoFocus
                  disabled={uploading}
                />
              </div>

              {uploadError && (
                <div style={{ marginBottom: '1rem', padding: '0.75rem', background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 8, color: '#dc2626', fontSize: '0.8rem', whiteSpace: 'pre-wrap' }}>
                  {uploadError}
                </div>
              )}

              <div style={{ marginTop: '1.5rem', display: 'flex', gap: '0.5rem', justifyContent: 'flex-end' }}>
                <button
                  className="salary-btn salary-btn-secondary"
                  onClick={() => { setShowCreateFolder(false); setNewFolderName(''); setUploadError(''); }}
                  disabled={uploading}
                >
                  Hủy
                </button>
                <button
                  className="salary-btn salary-btn-primary"
                  onClick={handleCreateFolder}
                  disabled={uploading || !newFolderName.trim()}
                >
                  Tạo thư mục
                </button>
              </div>
            </div>
          </div>
        </>
      )}

      <FileViewer file={viewerFile} isOpen={viewerOpen} onClose={() => { setViewerOpen(false); setViewerFile(null) }} />
      <PdfPagesViewer file={pdfPagesFile} isOpen={!!pdfPagesFile} onClose={() => setPdfPagesFile(null)} />
      <OnlyOfficeViewer file={ooFile} configId={ooConfigId} isOpen={ooOpen}
        onSwitchCraft={ooFile && isCraftOpenable(ooFile.name) ? () => {
          if (openWithCraft(ooFile, ooFile.browsePath || '/', { id: ooConfigId, type: ooFile.storageType })) {
            setOoOpen(false); setOoFile(null); setOoConfigId(null)
          }
        } : undefined}
        onClose={() => { setOoOpen(false); setOoFile(null); setOoConfigId(null) }} />
      <CraftPreview file={craftFile} isOpen={!!craftFile} onClose={() => { setCraftFile(null); setCraftEntry(null) }}
        onSwitchOffice={() => {
          if (craftEntry) {
            setOoFile(craftEntry)
            setOoConfigId(craftEntry.configId)
            setOoOpen(true)
          }
          setCraftFile(null); setCraftEntry(null)
        }} />
      <DrawioViewer file={drawioFile} configId={drawioConfigId} isOpen={drawioOpen} onClose={() => { setDrawioOpen(false); setDrawioFile(null); setDrawioConfigId(null) }} />
      <ShareDocument file={shareFile} isOpen={shareOpen} onClose={() => { setShareOpen(false); setShareFile(null) }} />
      <ImageLightbox open={showLightbox} onClose={() => setShowLightbox(false)} slides={lightboxSlides} index={lightboxIndex} />
    </div>
  )
}
