import React, { useState, useEffect, useMemo, useRef } from 'react'
import {
  CheckSquare, Plus, Search, Filter, Calendar, User, Tag,
  Clock, AlertCircle, CheckCircle2, MoreVertical, Trash2, Edit2,
  Users, Building, ListTodo, Layers, RefreshCw, X, ChevronRight,
  MessageCircle, Paperclip, Link as LinkIcon, Send, ExternalLink, 
  FileText, FileSpreadsheet, Image as ImageIcon, GripVertical
} from 'lucide-react'
import { 
  getTodos, getTodoStats, createTodo, updateTodo, updateTodoStatus, 
  deleteTodo, getTodoAssignees, getDepartments, approveTodo, rejectTodo,
  getTodoComments, addTodoComment, getTodoAttachments,
  uploadTodoAttachment, addTodoUrl, deleteTodoAttachment,
  exportTodosReport, downloadTodoAttachment, eventStreamUrl,
  getTodoOnlyOfficeConfig,
} from '../services/api'
import { formatDate } from '../utils/date'
import OnlyOfficeViewer from '../components/OnlyOfficeViewer'
import './Todos.css'

export function getCompletionTiming(dueDate, completedAt) {
  if (!dueDate || !completedAt) return null
  const dueDay = String(dueDate).slice(0, 10)
  const completedDay = String(completedAt).slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDay) || !/^\d{4}-\d{2}-\d{2}$/.test(completedDay)) return null

  const [dueYear, dueMonth, dueDateOfMonth] = dueDay.split('-').map(Number)
  const [completedYear, completedMonth, completedDateOfMonth] = completedDay.split('-').map(Number)
  const dueTime = Date.UTC(dueYear, dueMonth - 1, dueDateOfMonth)
  const completedTime = Date.UTC(completedYear, completedMonth - 1, completedDateOfMonth)
  if (!Number.isFinite(dueTime) || !Number.isFinite(completedTime)) return null

  const dayDifference = Math.round((completedTime - dueTime) / 86400000)
  if (dayDifference < 0) return `Trước hạn ${Math.abs(dayDifference)} ngày`
  if (dayDifference === 0) return 'Đúng hạn'
  return `Trễ hạn ${dayDifference} ngày`
}

function completionTimingClass(label) {
  if (!label) return ''
  if (label.startsWith('Trễ hạn')) return 'late'
  if (label.startsWith('Trước hạn')) return 'early'
  return 'on-time'
}

function normAtt(a) {
  return {
    id: a.id,
    name: a.file_name || a.file_url,
    type: a.file_type === 'url' ? 'url' : 'file',
    url: a.file_url,
    ext: a.file_type,
    uploader_code: a.uploader_code,
    permissions: a.permissions || {},
    created_at: a.created_at,
  }
}

export default function Todos() {
  const [todos, setTodos] = useState([])
  const [todoCapabilities, setTodoCapabilities] = useState({
    can_create: false,
    can_create_personal: false,
    can_create_department: false,
    can_choose_department: false,
    allowed_departments: [],
    approval_by_department: {},
    review_by_department: {},
    requires_department_approval: false,
    default_scope: 'personal',
  })
  const [stats, setStats] = useState({ total: 0, todo: 0, in_progress: 0, completed: 0, overdue: 0 })
  const [loading, setLoading] = useState(true)
  
  // Filters
  const [scopeFilter, setScopeFilter] = useState('all')
  const [statusFilter, setStatusFilter] = useState('all')
  const [overdueOnly, setOverdueOnly] = useState(false)
  const [priorityFilter, setPriorityFilter] = useState('all')
  const [assigneeFilter, setAssigneeFilter] = useState('all')
  const [searchQuery, setSearchQuery] = useState('')
  const [viewMode, setViewMode] = useState('kanban')
  const [tableGroupBy, setTableGroupBy] = useState('assignee')
  const [collapsedColumns, setCollapsedColumns] = useState(new Set())
  const [collapsedGroups, setCollapsedGroups] = useState(new Set())
  const [overviewUser, setOverviewUser] = useState(null)
  const [ooOpen, setOoOpen] = useState(false)
  const [ooRequest, setOoRequest] = useState(null)
  const [ooFile, setOoFile] = useState(null)
  
  // Modal states
  const [showModal, setShowModal] = useState(false)
  const [editingTodo, setEditingTodo] = useState(null)
  
  // DETAIL MODAL STATES
  const [viewingTodo, setViewingTodo] = useState(null)
  const [todoComments, setTodoComments] = useState([])
  const [commentText, setCommentText] = useState('')
  const [todoAttachments, setTodoAttachments] = useState([])
  const [detailBusy, setDetailBusy] = useState(false)
  const [detailSubtasks, setDetailSubtasks] = useState([])
  const [detailBaseSubtasks, setDetailBaseSubtasks] = useState([])
  const [detailStatus, setDetailStatus] = useState('')
  const [detailBaseStatus, setDetailBaseStatus] = useState('')
  const [detailNewSubtask, setDetailNewSubtask] = useState('')
  const [detailSubtaskBusy, setDetailSubtaskBusy] = useState(false)
  // Multiple edit: trạng thái đổi trên thẻ được giữ nháp tại máy,
  // chỉ gửi duyệt khi bấm Submit trên thẻ.
  const [stagedCardStatus, setStagedCardStatus] = useState({})
  const [formInitialSnapshot, setFormInitialSnapshot] = useState('')
  
  // Auxiliary data
  const [employees, setEmployees] = useState([])
  const [departments, setDepartments] = useState([])
  
  // Form fields
  const [formTitle, setFormTitle] = useState('')
  const [formDesc, setFormDesc] = useState('')
  const [formScope, setFormScope] = useState('personal')
  const [formDept, setFormDept] = useState('')
  const [formAssigneeCode, setFormAssigneeCode] = useState('')
  const [formPriority, setFormPriority] = useState('medium')
  const [formDueDate, setFormDueDate] = useState('')
  const [dueDateError, setDueDateError] = useState('')
  const [formStartDate, setFormStartDate] = useState('')
  const [startDateError, setStartDateError] = useState('')
  const [formTags, setFormTags] = useState('')
  const [formSubtasks, setFormSubtasks] = useState([])
  const [newSubtaskTitle, setNewSubtaskTitle] = useState('')

  const userDept = sessionStorage.getItem('user_department') || ''
  const userCode = sessionStorage.getItem('user_code') || ''
  const userRole = sessionStorage.getItem('user_role') || 'user'
  const canViewDepartmentOverview = userRole === 'head' || userRole === 'deputy' || userRole === 'admin'
  
  const userName = sessionStorage.getItem('user_name') || userCode
  const allowedDepartmentNames = todoCapabilities.allowed_departments
  const visibleDepartments = Array.isArray(allowedDepartmentNames)
    ? departments.filter(d => allowedDepartmentNames.some(name => String(name).trim().toLowerCase() === String(d.name).trim().toLowerCase()))
    : departments

  const isPendingApproval = (todo) => {
    return todo.scope === 'department' && Number(todo.is_dept_approved) === 0
  }

  const isAwaitingDecision = (todo) => isPendingApproval(todo) || todo.status === 'review' || !!todo.pending_change

  const approvalRequiredFor = (department) => {
    const entry = Object.entries(todoCapabilities.approval_by_department || {})
      .find(([name]) => name.trim().toLowerCase() === String(department || '').trim().toLowerCase())
    return entry ? entry[1] : false
  }

  // Nhân viên ở phòng bật duyệt: mọi thay đổi gom nháp, Submit mới gửi
  // trưởng phòng duyệt một lần. Trưởng/phó phòng, admin, phòng tắt duyệt
  // (RD/NCUD) và việc cá nhân áp dụng ngay như cũ.
  const isManagerOfDept = (department) => {
    if (userRole === 'admin') return true
    if (userRole !== 'head' && userRole !== 'deputy') return false
    const allowed = todoCapabilities.allowed_departments
    if (!Array.isArray(allowed)) return true
    return allowed.some(name => String(name).trim().toLowerCase() === String(department || '').trim().toLowerCase())
  }
  const needsApprovalBatch = (todo) => !!todo
    && todo.scope === 'department'
    && Number(todo.is_dept_approved) === 1
    && approvalRequiredFor(todo.department)
    && !isManagerOfDept(todo.department)

  const pendingPayload = (todo) => todo?.pending_change?.payload || {}
  // Giá trị đích người dùng đang hướng tới: bản chờ duyệt (nếu có) đè lên
  // bản gốc, để sửa tiếp khi đang chờ không làm mất thay đổi đã gửi.
  const intendedSubtasks = (todo) => {
    const pending = pendingPayload(todo).subtasks
    const source = Array.isArray(pending) ? pending : (todo?.subtasks || [])
    return source.map(sub => ({ ...sub, is_completed: sub.is_completed ? 1 : 0 }))
  }
  const intendedStatus = (todo) => pendingPayload(todo).status
    || (todo?.status === 'review' ? 'in_progress' : todo?.status || 'todo')

  const normalizeSubtasks = (list) => (list || [])
    .filter(sub => (sub.title || '').trim())
    .map(sub => ({ title: (sub.title || '').trim(), is_completed: sub.is_completed ? 1 : 0 }))

  const subtaskChangeCount = (base, draft) => {
    const before = normalizeSubtasks(base)
    const after = normalizeSubtasks(draft)
    let count = Math.abs(before.length - after.length)
    for (let i = 0; i < Math.min(before.length, after.length); i += 1) {
      if (before[i].title !== after[i].title || before[i].is_completed !== after[i].is_completed) count += 1
    }
    return count
  }

  const detailChangeCount = () => (viewingTodo
    ? subtaskChangeCount(detailBaseSubtasks, detailSubtasks)
      + (detailStatus !== detailBaseStatus ? 1 : 0)
    : 0)
  const detailDraftDirty = () => detailChangeCount() > 0

  const currentFormSnapshot = () => JSON.stringify({
    title: formTitle, description: formDesc, scope: formScope, department: formDept,
    assignee_code: String(formAssigneeCode || ''), priority: formPriority,
    due_date: formDueDate, start_date: formStartDate, tags: formTags,
    subtasks: normalizeSubtasks(formSubtasks),
  })
  const formIsDirty = () => !!editingTodo && !!formInitialSnapshot
    && currentFormSnapshot() !== formInitialSnapshot

  const pendingSummary = (todo) => {
    const payload = pendingPayload(todo)
    const snapshot = todo.pending_change?.snapshot || {}
    const labels = { title: 'Tiêu đề', description: 'Mô tả', scope: 'Phạm vi', department: 'Phòng ban',
      assignee_code: 'Người nhận', assignee_name: 'Người nhận', status: 'Trạng thái',
      priority: 'Ưu tiên', due_date: 'Hạn chót', start_date: 'Ngày bắt đầu', tags: 'Tags', subtasks: 'Việc nhỏ' }
    const statusLabels = { todo: 'Cần làm', in_progress: 'Đang xử lý', completed: 'Hoàn thành', cancelled: 'Hủy' }
    const lines = []
    for (const [key, value] of Object.entries(payload)) {
      if (key === 'subtasks') {
        const before = Array.isArray(snapshot.subtasks) ? snapshot.subtasks.map(sub => ({ ...sub })) : null
        if (!before) {
          lines.push(`Việc nhỏ: ${(value || []).length} việc nhỏ`)
          continue
        }
        for (const sub of value || []) {
          const idx = before.findIndex(item => item.title === sub.title)
          if (idx === -1) {
            lines.push(`+ Thêm việc nhỏ: ${sub.title}`)
          } else {
            const old = before.splice(idx, 1)[0]
            if (!!old.is_completed !== !!sub.is_completed) {
              lines.push(sub.is_completed
                ? `✓ Hoàn thành việc nhỏ: ${sub.title}`
                : `↩ Bỏ hoàn thành việc nhỏ: ${sub.title}`)
            }
          }
        }
        for (const old of before) lines.push(`− Xoá việc nhỏ: ${old.title}`)
        continue
      }
      const shown = key === 'status' ? (statusLabels[value] || value) : String(value ?? '')
      lines.push(`${labels[key] || key}: ${shown}`)
    }
    return lines
  }

  const handleApproveTodo = async (todoId) => {
    if (!window.confirm('Duyệt áp dụng thay đổi này?')) return
    try {
      const res = await approveTodo(todoId)
      alert(res.data?.message || 'Đã duyệt')
      setViewingTodo(null)
      fetchData()
    } catch (err) {
      alert(err.response?.data?.detail || 'Không thể duyệt công việc')
    }
  }

  const handleRejectTodo = async (todoId) => {
    if (!window.confirm('Không duyệt? Mọi sửa/cập nhật/chuyển trạng thái sẽ bị trả về như cũ.')) return
    try {
      const res = await rejectTodo(todoId)
      alert(res.data?.message || 'Không duyệt')
      setViewingTodo(null)
      fetchData()
    } catch (err) {
      alert(err.response?.data?.detail || 'Không thể xử lý công việc')
    }
  }

  useEffect(() => {
    loadAuxData()
  }, [])

  useEffect(() => {
    fetchData()
  }, [scopeFilter, statusFilter, priorityFilter, searchQuery])

  useEffect(() => {
    let sse = null
    function connectSSE() {
      try {
        sse = new EventSource(eventStreamUrl())
        for (const eventName of ['todo_created', 'todo_updated', 'todo_deleted', 'comment_added', 'attachment_added', 'attachment_deleted']) {
          sse.addEventListener(eventName, fetchData)
        }
        sse.onerror = (err) => {
          setTimeout(() => {
            if (sse) sse.close()
            connectSSE()
          }, 3000)
        }
      } catch (err) {}
    }
    connectSSE()
    return () => { if (sse) sse.close() }
  }, [])

  const loadAuxData = async () => {
    try {
      const [empRes, deptRes] = await Promise.all([getTodoAssignees(), getDepartments()])
      setEmployees(empRes.data?.data || [])
      const allDepts = deptRes.data?.data || []
      setDepartments(allDepts)
    } catch (e) {
      console.error(e)
    }
  }

  const fetchData = async () => {
    setLoading(true)
    try {
      const [resTodos, resStats] = await Promise.all([
        getTodos({ scope: scopeFilter, status: statusFilter, priority: priorityFilter, search: searchQuery }),
        getTodoStats()
      ])
      const capabilities = resTodos.data?.permissions || {}
      setTodoCapabilities(capabilities)
      const nextTodos = resTodos.data?.data || []
      setTodos(nextTodos)
      setStats(resStats.data?.data || { total: 0, todo: 0, in_progress: 0, completed: 0, overdue: 0 })
      return nextTodos
    } catch (err) { return [] } finally {
      setLoading(false)
    }
  }

  const handleExport = async () => {
    try {
      const res = await exportTodosReport(scopeFilter)
      const cd = res.headers['content-disposition'] || ''
      let filename = 'todos_report.xlsx'
      const m = cd.match(/filename\*=UTF-8''(.+)/)
      if (m) filename = decodeURIComponent(m[1])
      else {
        const m2 = cd.match(/filename="([^"]+)"/)
        if (m2) filename = m2[1]
      }
      const blob = new Blob([res.data], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = filename
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(url)
    } catch (err) {
      alert('Không thể xuất báo cáo: ' + (err.response?.data?.detail || err.message))
    }
  }

  const openCreateModal = () => {
    setEditingTodo(null)
    setFormTitle('')
    setFormDesc('')
    const defaultScope = todoCapabilities.default_scope || 'personal'
    const allowed = todoCapabilities.allowed_departments
    setFormScope(defaultScope)
    setFormDept(Array.isArray(allowed) ? (allowed.find(d => String(d).toLowerCase() === String(userDept).toLowerCase()) || allowed[0] || '') : '')
    setFormAssigneeCode(defaultScope === 'department' ? '' : userCode)
    setFormPriority('medium')
    setFormDueDate('')
    setDueDateError('')
    setFormStartDate(new Date().toISOString().split('T')[0])
    setStartDateError('')
    setFormTags('')
    setFormSubtasks([])
    setFormInitialSnapshot('')
    setShowModal(true)
  }

  const openEditModal = (todo) => {
    // Đang chờ duyệt thì mở form trên bản chờ duyệt để sửa tiếp/gộp thêm,
    // không quay về bản gốc làm mất thay đổi đã Submit trước đó.
    const payload = pendingPayload(todo)
    const pick = (key, fallback) => (payload[key] !== undefined ? payload[key] : fallback)
    const intended = {
      title: pick('title', todo.title) || '',
      description: pick('description', todo.description) || '',
      scope: pick('scope', todo.scope) || 'personal',
      department: pick('department', todo.department) || '',
      assignee_code: String(pick('assignee_code', todo.assignee_code) || ''),
      priority: pick('priority', todo.priority) || 'medium',
      due_date: pick('due_date', todo.due_date) || '',
      start_date: pick('start_date', todo.start_date) || '',
      tags: pick('tags', todo.tags) || '',
      subtasks: normalizeSubtasks(intendedSubtasks(todo)),
    }
    setEditingTodo(todo)
    setFormTitle(intended.title)
    setFormDesc(intended.description)
    setFormScope(intended.scope)
    setFormDept(intended.department)
    setFormAssigneeCode(intended.assignee_code)
    setFormPriority(intended.priority)
    setFormDueDate(intended.due_date)
    setDueDateError('')
    setFormStartDate(intended.start_date)
    setStartDateError('')
    setFormTags(intended.tags)
    setFormSubtasks(intended.subtasks.map(sub => ({ ...sub })))
    setFormInitialSnapshot(JSON.stringify(intended))
    setShowModal(true)
  }

  const closeEditModal = () => {
    if (formIsDirty() && !window.confirm('Có thay đổi chưa gửi. Đóng và bỏ các thay đổi này?')) return
    setShowModal(false)
  }

  const handleScopeChange = (val) => {
    setFormScope(val)
    if (val === 'personal') {
      setFormAssigneeCode(userCode)
    } else {
      setFormAssigneeCode('')
    }
  }

  const handleSaveTodo = async (e) => {
    e.preventDefault()
    if (!formTitle.trim()) return
    const dueErr = validateDueDate(formDueDate)
    if (dueErr) { setDueDateError(dueErr); return; }
    const startErr = validateStartDate(formStartDate, formDueDate)
    if (startErr) { setStartDateError(startErr); return; }

    const selectedEmp = employees.find(e => String(e.employee_code) === String(formAssigneeCode))
    const isPersonal = formScope === 'personal'
    const payload = {
      title: formTitle,
      description: formDesc,
      scope: formScope,
      department: isPersonal ? '' : formDept,
      assignee_code: isPersonal ? userCode : formAssigneeCode,
      assignee_name: isPersonal ? userName : (selectedEmp ? selectedEmp.full_name : ''),
      priority: formPriority,
      due_date: formDueDate,
      start_date: formStartDate,
      tags: formTags,
      subtasks: formSubtasks.filter(s => s.title.trim())
    }

    try {
      let res
      if (editingTodo) { res = await updateTodo(editingTodo.id, payload) }
      else { res = await createTodo(payload) }
      if (res?.data?.pending) alert(res.data.message)
      setShowModal(false)
      fetchData()
    } catch (err) {
      alert(err.response?.data?.detail || 'Đã có lỗi xảy ra khi lưu công việc')
    }
  }

  const handleStatusChange = async (todo, newStatus) => {
    // Phòng bật duyệt: đổi trạng thái trên thẻ chỉ là nháp, hiện nút
    // Gửi duyệt ngay trên thẻ — Submit mới gửi trưởng phòng.
    if (needsApprovalBatch(todo)) {
      setStagedCardStatus(prev => {
        const next = { ...prev }
        if (newStatus === intendedStatus(todo)) delete next[todo.id]
        else next[todo.id] = newStatus
        return next
      })
      return
    }
    try {
      const res = await updateTodoStatus(todo.id, newStatus)
      if (res?.data?.pending) alert(res.data.message)
      fetchData()
    } catch (err) {
      alert(err.response?.data?.detail || 'Không thể cập nhật trạng thái công việc')
    }
  }

  const cancelCardStatus = (todoId) => {
    setStagedCardStatus(prev => {
      const next = { ...prev }
      delete next[todoId]
      return next
    })
  }

  const submitCardStatus = async (todo) => {
    const newStatus = stagedCardStatus[todo.id]
    if (!newStatus) return
    try {
      const res = await updateTodoStatus(todo.id, newStatus)
      cancelCardStatus(todo.id)
      if (res?.data?.message) alert(res.data.message)
      fetchData()
    } catch (err) {
      alert(err.response?.data?.detail || 'Không thể gửi trạng thái chờ duyệt')
    }
  }

  const handleDeleteTodo = async (todoId) => {
    if (!window.confirm('Bạn có chắc chắn muốn xóa công việc này?')) return
    try {
      await deleteTodo(todoId)
      fetchData()
    } catch (err) {
      alert('Không thể xóa công việc')
    }
  }

  const validateDueDate = (dtStr) => {
    if (!dtStr || !/^\d{4}-\d{2}-\d{2}$/.test(dtStr)) return ''
    const today = new Date().toISOString().split('T')[0]
    return dtStr < today ? 'Đã hết giờ, không thể đặt hạn trước ngày hiện tại!' : ''
  }

  const handleDueDateChange = (raw) => {
    setFormDueDate(raw)
    setDueDateError(validateDueDate(raw))
    setStartDateError(validateStartDate(formStartDate, raw))
  }

  const validateStartDate = (startStr, dueStr) => {
    if (!startStr || !/^\d{4}-\d{2}-\d{2}$/.test(startStr)) return ''
    if (dueStr && /^\d{4}-\d{2}-\d{2}$/.test(dueStr) && startStr > dueStr) return 'Ngày bắt đầu không thể sau hạn hoàn thành!'
    return ''
  }

  const handleStartDateChange = (raw) => {
    setFormStartDate(raw)
    setStartDateError(validateStartDate(raw, formDueDate))
  }

  const handleAddSubtask = () => {
    if (!newSubtaskTitle.trim()) return
    const lines = newSubtaskTitle
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean)
    if (lines.length === 0) return
    const newItems = lines.map(title => ({ title, is_completed: 0 }))
    setFormSubtasks(prev => [...prev, ...newItems])
    setNewSubtaskTitle('')
  }
  const handleToggleSubtask = (index) => {
    setFormSubtasks(formSubtasks.map((sub, i) => i === index ? { ...sub, is_completed: sub.is_completed ? 0 : 1 } : sub))
  }
  const handleRemoveSubtask = (index) => {
    setFormSubtasks(formSubtasks.filter((_, i) => i !== index))
  }

  const dragItem = useRef(null)
  const dragOverItem = useRef(null)
  const [draggingIdx, setDraggingIdx] = useState(null)

  const handleSubtaskDragStart = (e, index) => {
    if (e.target.classList.contains('subtask-item-input')) { e.preventDefault(); return }
    dragItem.current = index
    setDraggingIdx(index)
    e.dataTransfer.effectAllowed = 'move'
    e.dataTransfer.setData('text/plain', String(index))
  }

  const handleSubtaskDragEnter = (index) => {
    dragOverItem.current = index
  }

  const handleSubtaskDragEnd = () => {
    const from = dragItem.current
    const to = dragOverItem.current
    dragItem.current = null
    dragOverItem.current = null
    setDraggingIdx(null)
    if (from === null || to === null || from === to) return
    setFormSubtasks(prev => {
      const next = [...prev]
      const [moved] = next.splice(from, 1)
      next.splice(to, 0, moved)
      return next
    })
  }

  const handleEditSubtask = (index, newTitle) => {
    setFormSubtasks(prev => prev.map((sub, i) => i === index ? { ...sub, title: newTitle } : sub))
  }

  // Multiple edit trong chi tiết project: tick/thêm/xoá việc nhỏ và đổi
  // trạng thái chỉ sửa bản nháp tại máy. Nút Submit hiện khi có thay đổi;
  // bấm Submit mới gửi toàn bộ thay đổi một lần (gửi duyệt nếu phòng bật
  // duyệt, lưu ngay nếu không).
  const handleDetailAddSubtask = () => {
    if (!detailNewSubtask.trim() || detailSubtaskBusy) return
    const lines = detailNewSubtask
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean)
    if (lines.length === 0) return
    const newItems = lines.map(title => ({ title, is_completed: 0 }))
    setDetailSubtasks(prev => [...prev, ...newItems])
    setDetailNewSubtask('')
  }

  const handleDetailToggleSubtask = (idx) => {
    setDetailSubtasks(prev => prev.map((sub, i) => (
      i === idx ? { ...sub, is_completed: sub.is_completed ? 0 : 1 } : sub
    )))
  }

  const handleDetailRemoveSubtask = (idx) => {
    setDetailSubtasks(prev => prev.filter((_, i) => i !== idx))
  }

  const cancelDetailDraft = () => {
    setDetailSubtasks(detailBaseSubtasks.map(sub => ({ ...sub })))
    setDetailStatus(detailBaseStatus)
    setDetailNewSubtask('')
  }

  const submitDetailDraft = async () => {
    if (!viewingTodo || detailSubtaskBusy || !detailDraftDirty()) return
    setDetailSubtaskBusy(true)
    try {
      const payload = { subtasks: normalizeSubtasks(detailSubtasks) }
      if (viewingTodo.permissions?.can_change_status) payload.status = detailStatus
      const res = await updateTodo(viewingTodo.id, payload)
      if (res?.data && 'pending' in res.data && res.data.message) alert(res.data.message)
      const nextTodos = await fetchData()
      const updated = (nextTodos || []).find(todo => todo.id === viewingTodo.id)
      if (updated) {
        const subs = intendedSubtasks(updated)
        const status = intendedStatus(updated)
        setViewingTodo(updated)
        setDetailSubtasks(subs.map(sub => ({ ...sub })))
        setDetailBaseSubtasks(subs.map(sub => ({ ...sub })))
        setDetailStatus(status)
        setDetailBaseStatus(status)
      } else {
        setDetailBaseSubtasks(detailSubtasks.map(sub => ({ ...sub })))
        setDetailBaseStatus(detailStatus)
      }
      setDetailNewSubtask('')
    } catch (err) {
      alert(err.response?.data?.detail || 'Không thể gửi thay đổi')
    } finally {
      setDetailSubtaskBusy(false)
    }
  }

  const closeTodoDetail = () => {
    if (detailDraftDirty()
      && !window.confirm('Có thay đổi chưa gửi. Đóng và bỏ các thay đổi này?')) return
    setViewingTodo(null)
  }

  const openTodoDetail = async (todo) => {
    setViewingTodo(todo)
    setTodoComments([])
    setTodoAttachments([])
    setCommentText('')
    const subs = intendedSubtasks(todo)
    setDetailSubtasks(subs.map(sub => ({ ...sub })))
    setDetailBaseSubtasks(subs.map(sub => ({ ...sub })))
    setDetailStatus(intendedStatus(todo))
    setDetailBaseStatus(intendedStatus(todo))
    setDetailNewSubtask('')
    setDetailSubtaskBusy(false)
    setDetailBusy(true)
    try {
      const [cmtRes, attRes] = await Promise.allSettled([
        getTodoComments(todo.id),
        getTodoAttachments(todo.id),
      ])
      if (cmtRes.status === 'fulfilled') setTodoComments(cmtRes.value.data?.data || [])
      if (attRes.status === 'fulfilled') setTodoAttachments((attRes.value.data?.data || []).map(normAtt))
    } catch (err) {
      console.error("Lỗi tải chi tiết công việc", err)
    } finally {
      setDetailBusy(false)
    }
  }

  const handleSendComment = async (e) => {
    e.preventDefault();
    if (!commentText.trim() || !viewingTodo?.permissions?.can_comment) return;
    
    const optimistic = {
      id: `tmp-${Date.now()}`,
      todo_id: viewingTodo.id,
      user_code: userCode,
      full_name: userName,
      content: commentText,
      created_at: new Date().toISOString()
    };

    setTodoComments([...todoComments, optimistic]);
    setCommentText('');

    try {
      const res = await addTodoComment(viewingTodo.id, optimistic.content);
      const saved = res.data?.data;
      if (saved) {
        setTodoComments(prev => prev.map(c => (c.id === optimistic.id ? saved : c)));
      }
    } catch (err) {
      setTodoComments(prev => prev.filter(c => c.id !== optimistic.id));
      alert(err.response?.data?.detail || 'Không thể gửi bình luận');
    }
  }

  const handleAttachFile = async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file || !viewingTodo?.permissions?.can_manage_attachments) return;
    
    const ext = file.name.split('.').pop().toLowerCase();
    const allowed = ['jpg', 'jpeg', 'png', 'webp', 'xlsx', 'doc', 'docx', 'pdf'];
    if (!allowed.includes(ext)) {
      alert('Chỉ hỗ trợ ảnh, PDF, Word, Excel.');
      return;
    }

    try {
      const res = await uploadTodoAttachment(viewingTodo.id, file);
      const saved = res.data?.data;
      if (saved) setTodoAttachments(prev => [normAtt(saved), ...prev]);
    } catch (err) {
      alert(err.response?.data?.detail || 'Không thể tải file lên');
    }
  }

  const [showUrlInput, setShowUrlInput] = useState(false)
  const [urlValue, setUrlValue] = useState('')
  const [urlTitle, setUrlTitle] = useState('')

  const handleAddUrl = async (e) => {
    e?.preventDefault()
    if (!viewingTodo?.permissions?.can_manage_attachments || !urlValue.trim()) return
    const url = urlValue.trim()
    const title = urlTitle.trim() || url
    try {
      const res = await addTodoUrl(viewingTodo.id, url, title === url ? '' : title)
      const saved = res.data?.data
      if (saved) setTodoAttachments(prev => [normAtt(saved), ...prev])
      setShowUrlInput(false)
      setUrlValue('')
      setUrlTitle('')
    } catch (err) {
      alert(err.response?.data?.detail || 'Không thể thêm liên kết')
    }
  }

  const handleDeleteAttachment = async (att) => {
    if (!att.id || String(att.id).startsWith('tmp-')) return;
    if (!window.confirm(`Xóa đính kèm "${att.name}"?`)) return;
    try {
      await deleteTodoAttachment(att.id);
      setTodoAttachments(prev => prev.filter(a => a.id !== att.id));
    } catch (err) {
      alert(err.response?.data?.detail || 'Không thể xóa file đính kèm');
    }
  }

  const openOfficeAttachment = (att) => {
    const ext = String(att.ext || att.name?.split('.').pop() || '').toLowerCase()
    if (!['xlsx', 'docx'].includes(ext) || att.type === 'url') return false
    setOoRequest({ type: 'attachment', attachmentId: att.id })
    setOoFile({ name: att.name || `todo-${viewingTodo?.id}.${ext}` })
    setOoOpen(true)
    return true
  }

  const openOfficeReport = () => {
    setOoRequest({ type: 'report', scope: scopeFilter })
    setOoFile({ name: `Bao-cao-cong-viec-${new Date().toISOString().slice(0, 10)}.xlsx` })
    setOoOpen(true)
  }

  const getOfficeConfig = React.useCallback(() => {
    if (!ooRequest) return Promise.reject(new Error('Chưa chọn tài liệu'))
    return getTodoOnlyOfficeConfig(ooRequest)
  }, [ooRequest])

  const downloadOfficeFile = async () => {
    try {
      const response = ooRequest?.type === 'attachment'
        ? await downloadTodoAttachment(ooRequest.attachmentId)
        : await exportTodosReport(ooRequest?.scope || scopeFilter)
      const blobUrl = URL.createObjectURL(response.data)
      const anchor = document.createElement('a')
      anchor.href = blobUrl
      anchor.download = ooFile?.name || 'todo-report.xlsx'
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      setTimeout(() => URL.revokeObjectURL(blobUrl), 1000)
    } catch (err) {
      alert(err.response?.data?.detail || 'Không thể tải tài liệu')
    }
  }

  const handleDownloadAttachment = async (e, att) => {
    if (att.type === 'url') return
    e.preventDefault()
    try {
      const response = await downloadTodoAttachment(att.id)
      const blobUrl = URL.createObjectURL(response.data)
      const anchor = document.createElement('a')
      anchor.href = blobUrl
      anchor.download = att.name || 'attachment'
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      URL.revokeObjectURL(blobUrl)
    } catch (err) {
      alert(err.response?.data?.detail || 'Không thể tải file đính kèm')
    }
  }

  const formRequiresApproval = formScope === 'department' && approvalRequiredFor(formDept)
  const showReviewColumn = false // An cot Cho duyet theo yeu cau 2026-12-10
  const columns = useMemo(() => {
    const baseCols = [
      { id: 'todo', label: 'Cần làm', icon: Clock, color: '#64748b' },
      { id: 'in_progress', label: 'Đang thực hiện', icon: RefreshCw, color: '#3b82f6' },
      { id: 'review', label: 'Chờ duyệt', icon: AlertCircle, color: '#d97706' },
      { id: 'completed', label: 'Đã hoàn thành', icon: CheckCircle2, color: '#10b981' },
      { id: 'cancelled', label: 'Đã hủy', icon: X, color: '#ef4444' }
    ]
    return showReviewColumn
      ? baseCols : baseCols.filter(col => col.id !== 'review')
  }, [showReviewColumn])
  const columnIdForTodo = (todo) => {
    if (todo.status === 'review' || isPendingApproval(todo) || todo.pending_change) {
      return showReviewColumn ? 'review' : 'todo'
    }
    return todo.status
  }

  const isOverdue = (dateStr, status) => {
    if (!dateStr || status === 'completed' || status === 'cancelled') return false
    const today = new Date().toISOString().split('T')[0]
    return dateStr < today
  }

  const canManageFormSubtasks = !editingTodo || editingTodo.permissions?.can_manage_subtasks
  const canToggleFormSubtasks = !editingTodo || editingTodo.permissions?.can_edit
  const visibleTodos = todos.filter(todo =>
    (assigneeFilter === 'all' || String(todo.assignee_code) === String(assigneeFilter)) &&
    (!overviewUser || String(todo.assignee_code) === String(overviewUser.employee_code)) &&
    (!overdueOnly || isOverdue(todo.due_date, todo.status))
  )
  const departmentEmployees = employees.filter(emp => scopeFilter !== 'department' || userRole === 'admin' ||
    String(emp.department || '').trim().toLowerCase() === String(userDept).trim().toLowerCase())
  const userTaskStats = (employee) => {
    const assigned = todos.filter(todo => String(todo.assignee_code) === String(employee.employee_code))
    const completed = assigned.filter(todo => todo.status === 'completed').length
    const completedWithDeadline = assigned.filter(todo => todo.status === 'completed' && getCompletionTiming(todo.due_date, todo.completed_at))
    const completedOnTime = completedWithDeadline.filter(todo => !getCompletionTiming(todo.due_date, todo.completed_at).startsWith('Trễ hạn')).length
    return {
      total: assigned.length,
      inProgress: assigned.filter(todo => todo.status === 'in_progress').length,
      completed,
      overdue: assigned.filter(todo => isOverdue(todo.due_date, todo.status)).length,
      progress: assigned.length ? Math.round(completed / assigned.length * 100) : 0,
      onTimeRate: completedWithDeadline.length ? Math.round(completedOnTime / completedWithDeadline.length * 100) : 0,
    }
  }
  const groupedTodos = visibleTodos.reduce((groups, todo) => {
    const key = tableGroupBy === 'status'
      ? (columns.find(column => column.id === columnIdForTodo(todo))?.label || todo.status || 'Khác')
      : (todo.assignee_name || todo.creator_name || 'Chưa giao')
    if (!groups[key]) groups[key] = []
    groups[key].push(todo)
    return groups
  }, {})
  const todoStatusLabel = (todo) => ({ todo: 'Cần làm', in_progress: 'Đang xử lý', review: 'Chờ duyệt', completed: 'Hoàn thành', cancelled: 'Đã hủy' }[columnIdForTodo(todo)] || todo.status)

  return (
    <div className="todos-container">
      {/* Header Section */}
      <div className="todos-header">
        <div className="todos-title-section">
          <div className="todos-title-icon">
            <CheckSquare size={24} />
          </div>
          <div>
            <h1 className="todos-title">Quản lý Công việc & Todos</h1>
            <div className="todos-subtitle">Theo dõi, phân công & tối ưu hiệu suất công việc cá nhân và phòng ban</div>
          </div>
        </div>
          {todoCapabilities.can_create && <button className="btn-primary" onClick={openCreateModal}>
            <Plus size={18} /> Tạo công việc mới
          </button>}
      </div>

      {/* KPI Stats Cards - Đã bỏ thẻ Chờ kiểm tra */}
      <div className="todos-stats-grid">
        <button type="button" className={`todos-stat-card ${statusFilter === 'all' && !overdueOnly ? 'active' : ''}`} onClick={() => { setStatusFilter('all'); setOverdueOnly(false) }}>
          <div className="todos-stat-icon total"><ListTodo size={20} /></div>
          <div className="todos-stat-info">
            <div className="val">{stats.total}</div>
            <div className="lbl">Tổng công việc</div>
          </div>
        </button>
        <button type="button" className={`todos-stat-card ${statusFilter === 'todo' && !overdueOnly ? 'active' : ''}`} onClick={() => { setStatusFilter('todo'); setOverdueOnly(false) }}>
          <div className="todos-stat-icon todo"><Clock size={20} /></div>
          <div className="todos-stat-info">
            <div className="val">{stats.todo}</div>
            <div className="lbl">Cần làm</div>
          </div>
        </button>
        <button type="button" className={`todos-stat-card ${statusFilter === 'in_progress' && !overdueOnly ? 'active' : ''}`} onClick={() => { setStatusFilter('in_progress'); setOverdueOnly(false) }}>
          <div className="todos-stat-icon in_progress"><RefreshCw size={20} /></div>
          <div className="todos-stat-info">
            <div className="val">{stats.in_progress}</div>
            <div className="lbl">Đang xử lý</div>
          </div>
        </button>
        <button type="button" className={`todos-stat-card ${statusFilter === 'completed' && !overdueOnly ? 'active' : ''}`} onClick={() => { setStatusFilter('completed'); setOverdueOnly(false) }}>
          <div className="todos-stat-icon completed"><CheckCircle2 size={20} /></div>
          <div className="todos-stat-info">
            <div className="val">{stats.completed}</div>
            <div className="lbl">Đã hoàn thành</div>
          </div>
        </button>
        <button type="button" className={`todos-stat-card ${overdueOnly ? 'active' : ''}`} onClick={() => { setStatusFilter('all'); setOverdueOnly(true) }}>
          <div className="todos-stat-icon overdue"><AlertCircle size={20} /></div>
          <div className="todos-stat-info">
            <div className="val" style={{ color: stats.overdue > 0 ? '#f87171' : 'inherit' }}>{stats.overdue}</div>
            <div className="lbl">Quá hạn</div>
          </div>
        </button>
      </div>

      {/* Toolbar Controls */}
      <div className="todos-toolbar">
        <div className="todos-controls-left">
          <div className="scope-tabs">
            <button className={`scope-btn ${scopeFilter === 'all' ? 'active' : ''}`} onClick={() => setScopeFilter('all')}>
              <Layers size={14} /> Tất cả
            </button>
            <button className={`scope-btn ${scopeFilter === 'personal' ? 'active' : ''}`} onClick={() => setScopeFilter('personal')}>
              <User size={14} /> Cá nhân
            </button>
            <button className={`scope-btn ${scopeFilter === 'department' ? 'active' : ''}`} onClick={() => setScopeFilter('department')}>
              <Building size={14} /> Phòng ban ({userDept || 'Chung'})
            </button>
          </div>
          <div className="todos-search-input">
            <Search size={14} />
            <input type="text" placeholder="Tìm kiếm công việc..." value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} />
          </div>

          <select className="form-control" style={{ width: '150px', padding: '6px 10px', fontSize: '0.85rem' }} value={assigneeFilter} onChange={(e) => setAssigneeFilter(e.target.value)}>
            <option value="all">Nhân viên: Tất cả</option>
            {employees.map(emp => (
              <option key={emp.employee_code} value={emp.employee_code}>
                {emp.full_name}
              </option>
            ))}
          </select>

          <select className="form-control" style={{ width: '140px', padding: '6px 10px', fontSize: '0.85rem' }} value={priorityFilter} onChange={(e) => setPriorityFilter(e.target.value)}>
            <option value="all">Độ ưu tiên: Tất cả</option>
            <option value="low">Thấp</option>
            <option value="medium">Trung bình</option>
            <option value="high">Cao</option>
            <option value="urgent">Khẩn cấp</option>
          </select>
        </div>
        <div className="todo-view-toggle" role="group" aria-label="Chế độ xem">
          <button className={`scope-btn ${viewMode === 'kanban' ? 'active' : ''}`} onClick={() => setViewMode('kanban')}>Kanban</button>
          <button className={`scope-btn ${viewMode === 'table' ? 'active' : ''}`} onClick={() => setViewMode('table')}>Danh sách</button>
          {canViewDepartmentOverview && scopeFilter === 'department' && (
            <button className={`scope-btn ${viewMode === 'overview' ? 'active' : ''}`} onClick={() => { setOverviewUser(null); setAssigneeFilter('all'); setViewMode('overview') }}>Tổng quan</button>
          )}
        </div>
        <button className="scope-btn" onClick={fetchData} title="Tải lại dữ liệu">
          <RefreshCw size={14} /> Tải lại
        </button>
        <button className="scope-btn" onClick={handleExport} title="Xuất báo cáo Excel (thống kê + chi tiết)">
          <FileSpreadsheet size={14} /> Xuất Excel
        </button>
        {canViewDepartmentOverview && scopeFilter === 'department' && (
          <button className="scope-btn" onClick={openOfficeReport} title="Xem báo cáo trong OnlyOffice">
            <FileText size={14} /> Xem báo cáo OnlyOffice
          </button>
        )}
      </div>

      {overviewUser && (
        <div className="todo-user-filter-banner">Đang xem công việc của <strong>{overviewUser.full_name}</strong>
          <button className="scope-btn" onClick={() => { setOverviewUser(null); setAssigneeFilter('all'); setViewMode('overview') }}>Bỏ lọc User</button>
          <button className="scope-btn" onClick={() => setViewMode('table')}>Danh sách</button>
        </div>
      )}

      {viewMode === 'overview' && canViewDepartmentOverview && scopeFilter === 'department' ? (
        <section className="todo-overview-section">
          <div className="todo-overview-heading"><div><h2>Tổng quan phòng ban</h2><p>Theo dõi tiến độ và mở nhanh danh sách công việc theo từng nhân viên.</p></div><span>{departmentEmployees.length} nhân viên · {todos.length} công việc</span></div>
          <div className="todo-overview-grid">
            {departmentEmployees.map(employee => {
              const summary = userTaskStats(employee)
              return <button key={employee.employee_code} type="button" className="todo-user-card" onClick={() => { setOverviewUser(employee); setAssigneeFilter(employee.employee_code); setViewMode('table') }}>
                <div className="todo-user-card-head"><span className="todo-user-avatar">{(employee.full_name || '?').trim().charAt(0).toUpperCase()}</span><span className="todo-user-ident"><strong>{employee.full_name}</strong><small>{employee.position || 'Nhân viên'} · {employee.department || userDept}</small></span><span className="todo-user-total">{summary.total}</span></div>
                <div className="todo-user-metrics"><span><i className="metric-dot doing" />Đang làm <b>{summary.inProgress}</b></span><span><i className="metric-dot done" />Hoàn thành <b>{summary.completed}</b></span><span><i className="metric-dot overdue" />Quá hạn <b>{summary.overdue}</b></span></div>
                <div className="todo-user-progress-label"><span>Tiến độ tổng thể</span><b>{summary.progress}%</b></div><div className="todo-user-progress"><span style={{ width: `${summary.progress}%` }} /></div>
                <div className="todo-user-on-time"><span>Tỷ lệ hoàn thành đúng hạn</span><b>{summary.onTimeRate}%</b></div>
                <span className="todo-user-card-action">Xem danh sách công việc →</span>
              </button>
            })}
            {departmentEmployees.length === 0 && <div className="empty-state">Không có nhân viên trong phạm vi phòng ban.</div>}
          </div>
        </section>
      ) : viewMode === 'table' ? (
        <section className="todo-table-panel">
          <div className="todo-table-toolbar"><strong>{visibleTodos.length} công việc</strong><label>Gom nhóm theo <select value={tableGroupBy} onChange={e => setTableGroupBy(e.target.value)}><option value="assignee">User</option><option value="status">Trạng thái</option></select></label></div>
          {Object.entries(groupedTodos).map(([groupName, groupTodos]) => {
            const collapsed = collapsedGroups.has(groupName)
            return <div className="todo-table-group" key={groupName}>
              <button className="todo-table-group-head" onClick={() => setCollapsedGroups(prev => { const next = new Set(prev); next.has(groupName) ? next.delete(groupName) : next.add(groupName); return next })}><ChevronRight size={15} style={{ transform: collapsed ? 'none' : 'rotate(90deg)' }} /><span>{groupName}</span><b>{groupTodos.length}</b></button>
              {!collapsed && <div className="todo-table-scroll"><table className="todo-table"><thead><tr><th>Tiêu đề</th><th>Người nhận</th><th>Trạng thái</th><th>Ưu tiên</th><th>Ngày bắt đầu</th><th>Hạn chót</th><th>Ngày hoàn thành</th><th>Tiến độ</th></tr></thead><tbody>
                {groupTodos.map(todo => { const timing = getCompletionTiming(todo.due_date, todo.completed_at); return <tr key={todo.id} onClick={() => openTodoDetail(todo)}><td><strong>{todo.title}</strong>{todo.description && <small>{todo.description}</small>}</td><td>{todo.assignee_name || todo.creator_name || 'Chưa giao'}</td><td><span className={`todo-table-status status-${columnIdForTodo(todo)}`}>{todoStatusLabel(todo)}</span></td><td><span className={`badge-priority priority-${todo.priority}`}>{todo.priority}</span></td><td>{todo.start_date ? formatDate(todo.start_date) : '—'}</td><td className={isOverdue(todo.due_date, todo.status) ? 'todo-overdue-text' : ''}>{todo.due_date ? formatDate(todo.due_date) : '—'}</td><td>{todo.completed_at ? formatDate(String(todo.completed_at).replace('T', ' ')) : '—'}</td><td>{timing ? <span className={`completion-timing-badge ${completionTimingClass(timing)}`}>{timing}</span> : '—'}</td></tr> })}
              </tbody></table></div>}
            </div>
          })}
          {visibleTodos.length === 0 && <div className="empty-state">Không có công việc phù hợp bộ lọc.</div>}
        </section>
      ) : (
      <div className="kanban-board">
        {columns.map(col => {
          let colTodos = visibleTodos.filter(t => {
            if (columnIdForTodo(t) !== col.id) return false;
            if (assigneeFilter !== 'all' && String(t.assignee_code) !== String(assigneeFilter)) return false;
            return true;
          });

          if (scopeFilter === 'department') {
            colTodos.sort((a, b) => {
              const nameA = (a.assignee_name || a.creator_name || 'ZZZ Chưa giao').toLowerCase();
              const nameB = (b.assignee_name || b.creator_name || 'ZZZ Chưa giao').toLowerCase();
              return nameA.localeCompare(nameB, 'vi');
            });
          }

          const ColIcon = col.icon

          return (
            <div key={col.id} className={`kanban-column column-${col.id}${collapsedColumns.has(col.id) ? ' is-collapsed' : ''}`}>
              <div className="column-header">
                <div className="column-title">
                  <ColIcon size={16} style={{ color: col.color }} />
                  <span>{col.label}</span>
                </div>
                <div className="column-header-actions"><span className="column-count">{colTodos.length}</span><button type="button" className="todo-collapse-btn" aria-label={collapsedColumns.has(col.id) ? 'Mở cột' : 'Thu gọn cột'} onClick={() => setCollapsedColumns(prev => { const next = new Set(prev); next.has(col.id) ? next.delete(col.id) : next.add(col.id); return next })}><ChevronRight size={15} style={{ transform: collapsedColumns.has(col.id) ? 'none' : 'rotate(90deg)' }} /></button></div>
              </div>
              {!collapsedColumns.has(col.id) && <div className="column-cards">
                {colTodos.map(todo => {
                  const overdue = isOverdue(todo.due_date, todo.status)
                  const assigneeName = todo.assignee_name || todo.creator_name || 'Chưa giao';
                  const canSetReviewStatus = todo.scope === 'department' && approvalRequiredFor(todo.department)

                  return (
                    <div
                      key={todo.id}
                      className={`todo-card${!todo.permissions?.can_edit ? ' todo-card-readonly' : ''}`}
                      onClick={() => openTodoDetail(todo)}
                      style={{ cursor: 'pointer' }}
                    >
                      <div className="todo-card-user-header">
                        <User size={13} />
                        <span>{assigneeName}</span>
                      </div>

                          <div className="todo-card-top">
                            <span className={`badge-priority priority-${todo.priority}`}>
                              {todo.priority === 'urgent' ? 'Khẩn cấp' : todo.priority === 'high' ? 'Cao' : todo.priority === 'medium' ? 'Trung bình' : 'Thấp'}
                            </span>
                            <div className="todo-card-actions" style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                              <span className="badge-scope">
                                {todo.scope === 'department' ? <Building size={10} /> : <User size={10} />}
                                {todo.scope === 'department' ? todo.department || 'Phòng ban' : 'Cá nhân'}
                              </span>
                              {isAwaitingDecision(todo) && (
                                <span className="badge-pending" title={pendingSummary(todo).join(' · ')}>
                                  <Clock size={10} /> Chờ duyệt
                                </span>
                              )}
                              {todo.permissions?.can_approve && (
                                <>
                                  <button
                                    onClick={(e) => { e.stopPropagation(); handleApproveTodo(todo.id); }}
                                    className="todo-approve-btn"
                                    title="Duyệt áp dụng thay đổi"
                                  >
                                    <CheckCircle2 size={13} /> Duyệt
                                  </button>
                                  <button
                                    onClick={(e) => { e.stopPropagation(); handleRejectTodo(todo.id); }}
                                    className="todo-reject-btn"
                                    title="Không duyệt — trả về như cũ"
                                  >
                                    <X size={13} /> Không duyệt
                                  </button>
                                </>
                              )}
                              {todo.permissions?.can_edit ? (
                                <button onClick={(e) => { e.stopPropagation(); openEditModal(todo); }} style={{ background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer', padding: '2px' }} title="Chỉnh sửa">
                                  <Edit2 size={13} />
                                </button>
                              ) : (
                                <span style={{ color: '#f59e0b', fontSize: '0.65rem', padding: '2px', cursor: 'default' }} title="Chỉ xem, không có quyền chỉnh sửa">⚠️</span>
                              )}
                              {todo.permissions?.can_delete ? (
                                <button onClick={(e) => { e.stopPropagation(); handleDeleteTodo(todo.id); }} style={{ background: 'none', border: 'none', color: '#f87171', cursor: 'pointer', padding: '2px' }} title="Xóa">
                                  <Trash2 size={13} />
                                </button>
                              ) : null}
                            </div>
                          </div>

                          <h3 className="todo-card-title">{todo.title}</h3>
                          {todo.description && <p className="todo-card-desc">{todo.description}</p>}

                          {todo.subtask_count > 0 && (
                            <div className="subtasks-progress">
                              <div className="subtasks-label">
                                <span>Tiến độ subtask</span>
                                <span>{todo.subtask_done}/{todo.subtask_count} ({todo.progress_pct}%)</span>
                              </div>
                              <div className="subtasks-bar-bg">
                                <div className="subtasks-bar-fill" style={{ width: `${todo.progress_pct}%` }} />
                              </div>
                            </div>
                          )}

                          <div style={{ marginTop: '4px' }} onClick={(e) => e.stopPropagation()}>
                            <select
                              value={stagedCardStatus[todo.id] ?? intendedStatus(todo)}
                              onChange={(e) => {
                                if (todo.permissions?.can_change_status) handleStatusChange(todo, e.target.value)
                              }}
                              className={`form-control status-${todo.status}`}
                              disabled={!todo.permissions?.can_change_status || todo.status === 'review'}
                              title={todo.status === 'review' ? 'Đang chờ trưởng phòng duyệt' : (!todo.permissions?.can_change_status ? 'Chỉ xem, không có quyền thay đổi' : '')}
                            >
                              <option value="todo">Cần làm</option>
                              <option value="in_progress">Đang xử lý</option>
                              <option value="completed">Hoàn thành</option>
                              <option value="cancelled">Hủy</option>
                            </select>
                            {pendingPayload(todo).status && !stagedCardStatus[todo.id] && (
                              <div className="todo-pending-status-note">
                                Trạng thái chờ duyệt: {{ todo: 'Cần làm', in_progress: 'Đang xử lý', completed: 'Hoàn thành', cancelled: 'Hủy' }[pendingPayload(todo).status] || pendingPayload(todo).status}
                              </div>
                            )}
                            {stagedCardStatus[todo.id] && (
                              <div className="todo-card-submit-bar">
                                <span>Chưa gửi duyệt</span>
                                <button type="button" className="todo-card-submit-btn" onClick={() => submitCardStatus(todo)}>
                                  Gửi duyệt (Submit)
                                </button>
                                <button type="button" className="todo-card-cancel-btn" onClick={() => cancelCardStatus(todo.id)}>
                                  Huỷ
                                </button>
                              </div>
                            )}
                          </div>

                          <div className="todo-card-footer">
                            <div className={`todo-due ${overdue ? 'is-overdue' : ''}`}>
                              <Calendar size={12} />
                              <span>
                                {todo.due_date
                                  ? `Hạn hoàn thành: ${formatDate(todo.due_date)}`
                                  : 'Chưa đặt hạn'}
                              </span>
                            </div>
                          </div>
                          {col.id === 'completed' && todo.completed_at && (() => {
                            const timing = getCompletionTiming(todo.due_date, todo.completed_at)
                            return <div className="todo-completion-row"><span><CheckCircle2 size={12} /> Hoàn thành: {formatDate(String(todo.completed_at).replace('T', ' '))}</span>{timing && <span className={`completion-timing-badge ${completionTimingClass(timing)}`}>{timing}</span>}</div>
                          })()}
                    </div>
                  )
                })}
                {colTodos.length === 0 && (
                  <div className="empty-state">Chưa có công việc</div>
                )}
              </div>}
            </div>
          )
        })}
      </div>
      )}

      {viewingTodo && (
        <div className="todo-modal-overlay" onClick={closeTodoDetail}>
          <div className="todo-detail-modal-content" onClick={(e) => e.stopPropagation()}>
            <button className="modal-close-btn" style={{ position: 'absolute', top: '15px', right: '15px', zIndex: 10 }} onClick={closeTodoDetail}>
              <X size={24} />
            </button>
            <div className="todo-detail-layout">
              <div className="todo-detail-left">
                <div className="todo-detail-header">
                  <span className={`badge-priority priority-${viewingTodo.priority}`} style={{ marginBottom: 10, display: 'inline-block' }}>
                    {viewingTodo.priority.toUpperCase()}
                  </span>
                  <h2>{viewingTodo.title}</h2>
                  <div className="todo-meta-row">
                    <span className="todo-meta-item"><User size={15}/> <strong>Người nhận:</strong> {viewingTodo.assignee_name || 'Chưa giao'}</span>
                    <span className="todo-meta-item"><Calendar size={15}/> <strong>Bắt đầu:</strong> {viewingTodo.start_date ? formatDate(viewingTodo.start_date) : '—'}</span><span className="todo-meta-item"><Calendar size={15}/> <strong>Hạn:</strong> {viewingTodo.due_date ? formatDate(viewingTodo.due_date) : 'Không có hạn'}</span>
                    {viewingTodo.completed_at && <span className="todo-meta-item todo-detail-completion"><CheckCircle2 size={15}/> <strong>Hoàn thành:</strong> {formatDate(String(viewingTodo.completed_at).replace('T', ' '))}{getCompletionTiming(viewingTodo.due_date, viewingTodo.completed_at) && <span className={`completion-timing-badge ${completionTimingClass(getCompletionTiming(viewingTodo.due_date, viewingTodo.completed_at))}`}>{getCompletionTiming(viewingTodo.due_date, viewingTodo.completed_at)}</span>}</span>}
                    <span className={`badge-scope`}><Building size={12}/> {viewingTodo.department || 'Cá nhân'}</span>
                    {isAwaitingDecision(viewingTodo) && (
                      <span className="badge-pending"><Clock size={12}/> Chờ trưởng phòng duyệt</span>
                    )}
                    {viewingTodo.permissions?.can_approve && (
                      <span style={{ marginLeft: 'auto', display: 'inline-flex', gap: 6 }}>
                        <button
                          className="todo-approve-btn"
                          onClick={() => handleApproveTodo(viewingTodo.id)}
                        >
                          <CheckCircle2 size={14}/> Duyệt
                        </button>
                        <button
                          className="todo-reject-btn"
                          onClick={() => handleRejectTodo(viewingTodo.id)}
                        >
                          <X size={14}/> Không duyệt
                        </button>
                      </span>
                    )}
                  </div>
                </div>

                {viewingTodo.pending_change && (
                  <div className="todo-detail-section todo-pending-box">
                    <h3><Clock size={16}/> Thay đổi chờ duyệt</h3>
                    <div className="todo-desc-text">
                      {viewingTodo.pending_change.requested_name || viewingTodo.pending_change.requested_by} gửi sửa — duyệt mới áp dụng, không duyệt giữ nguyên như cũ:
                      <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
                        {pendingSummary(viewingTodo).map((line, i) => <li key={i}>{line}</li>)}
                      </ul>
                    </div>
                  </div>
                )}

                {viewingTodo.permissions?.can_change_status && (
                  <div className="todo-detail-status-row">
                    <label htmlFor="todo-detail-status">Trạng thái</label>
                    <select
                      id="todo-detail-status"
                      className="form-control"
                      value={detailStatus}
                      onChange={(e) => setDetailStatus(e.target.value)}
                      disabled={detailSubtaskBusy || viewingTodo.status === 'review'}
                      title={viewingTodo.status === 'review' ? 'Đang chờ trưởng phòng duyệt hoàn thành' : ''}
                    >
                      <option value="todo">Cần làm</option>
                      <option value="in_progress">Đang xử lý</option>
                      <option value="completed">Hoàn thành</option>
                      <option value="cancelled">Hủy</option>
                    </select>
                    {pendingPayload(viewingTodo).status && detailStatus === detailBaseStatus && (
                      <span className="todo-pending-status-note">Đang chờ trưởng phòng duyệt</span>
                    )}
                  </div>
                )}

                <div className="todo-detail-section">
                  <h3><ListTodo size={16}/> Mô tả công việc</h3>
                  <div className="todo-desc-text">{viewingTodo.description || 'Không có mô tả chi tiết.'}</div>
                </div>

                <div className="todo-detail-section">
                  <div className="section-header-flex">
                    <h3><ListTodo size={16}/> Danh sách việc nhỏ</h3>
                    <span className="detail-subtask-count">
                      {detailSubtasks.filter(s => s.is_completed).length}/{detailSubtasks.length}
                    </span>
                  </div>

                  {viewingTodo.permissions?.can_edit && (
                    <p className="todo-multi-edit-hint">
                      {needsApprovalBatch(viewingTodo)
                        ? 'Tick nhiều việc nhỏ, đổi trạng thái thoải mái — bấm Gửi duyệt (Submit) mới gửi toàn bộ cho trưởng phòng duyệt một lần.'
                        : 'Tick nhiều việc nhỏ, đổi trạng thái thoải mái — bấm Lưu thay đổi để áp dụng toàn bộ một lần.'}
                    </p>
                  )}

                  {viewingTodo.permissions?.can_manage_subtasks && (
                    <div className="subtask-add-row" style={{ marginBottom: 10 }}>
                      <textarea
                        className="form-control"
                        rows={2}
                        placeholder="Nhập hoặc dán danh sách việc (mỗi việc một dòng)..."
                        value={detailNewSubtask}
                        onChange={(e) => setDetailNewSubtask(e.target.value)}
                        onKeyDown={(e) => {
                          if (
                            e.key === 'Enter' &&
                            !e.shiftKey &&
                            !e.nativeEvent.isComposing &&
                            e.nativeEvent.keyCode !== 229
                          ) {
                            e.preventDefault()
                            handleDetailAddSubtask()
                          }
                        }}
                        disabled={detailSubtaskBusy}
                      />
                      <button type="button" className="btn-primary" onClick={handleDetailAddSubtask} disabled={detailSubtaskBusy || !detailNewSubtask.trim()}>
                        Thêm
                      </button>
                    </div>
                  )}

                  <div className="subtask-list" style={{ maxHeight: 'none' }}>
                    {detailSubtasks.length === 0 ? (
                      <div className="empty-state" style={{ padding: '0.75rem' }}>Chưa có việc nhỏ nào.</div>
                    ) : (
                      detailSubtasks.map((sub, idx) => (
                        <div key={sub.id ?? idx} className={`subtask-item${sub.is_completed ? ' completed' : ''}`}>
                          <div className="subtask-item-left">
                            <input
                              type="checkbox"
                              checked={!!sub.is_completed}
                              onChange={() => { if (viewingTodo.permissions?.can_edit) handleDetailToggleSubtask(idx); }}
                              disabled={!viewingTodo.permissions?.can_edit || detailSubtaskBusy}
                            />
                            <span className={`subtask-item-input${sub.is_completed ? ' done' : ''}`}>{sub.title}</span>
                          </div>
                          {viewingTodo.permissions?.can_manage_subtasks && (
                            <button type="button" className="subtask-remove-btn" onClick={() => handleDetailRemoveSubtask(idx)} disabled={detailSubtaskBusy} title="Xóa">
                              <X size={14} />
                            </button>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                </div>

                <div className="todo-detail-section">
                  <div className="section-header-flex">
                    <h3><Paperclip size={16}/> Đính kèm ({todoAttachments.length})</h3>
                    {viewingTodo.permissions?.can_manage_attachments && <div className="attach-actions">
                      <label className="attach-btn" title="Đính kèm file (Ảnh, PDF, Excel, Word)">
                        <Plus size={14}/> Thêm File
                        <input type="file" hidden accept=".jpg,.jpeg,.png,.webp,.xlsx,.doc,.docx,.pdf" onChange={handleAttachFile} />
                      </label>
                      {!showUrlInput ? (
                        <button className="attach-btn" onClick={() => setShowUrlInput(true)} title="Thêm đường dẫn liên kết">
                          <LinkIcon size={14}/> Thêm URL
                        </button>
                      ) : (
                        <form className="url-inline-form" onSubmit={handleAddUrl}>
                          <input
                            type="url"
                            className="url-input"
                            placeholder="https://..."
                            value={urlValue}
                            onChange={(e) => setUrlValue(e.target.value)}
                            autoFocus
                          />
                          <input
                            type="text"
                            className="url-title-input"
                            placeholder="Tên hiển thị (tuỳ chọn)"
                            value={urlTitle}
                            onChange={(e) => setUrlTitle(e.target.value)}
                          />
                          <button type="submit" className="url-submit-btn" title="Thêm liên kết">
                            <Plus size={14}/>
                          </button>
                          <button type="button" className="url-cancel-btn" onClick={() => { setShowUrlInput(false); setUrlValue(''); setUrlTitle(''); }} title="Hủy">
                            <X size={14}/>
                          </button>
                        </form>
                      )}
                    </div>}
                  </div>
                  
                  <div className="attachments-list">
                    {todoAttachments.map(att => (
                      <div key={att.id} className="attachment-item">
                        <div className="att-icon">
                          {att.type === 'url' ? <LinkIcon size={18}/> : 
                           ['jpg','jpeg','png','webp'].includes(att.ext) ? <ImageIcon size={18}/> : 
                           ['xlsx','xls'].includes(att.ext) ? <FileSpreadsheet size={18}/> : <FileText size={18}/>}
                        </div>
                        <a href={att.type === 'url' ? att.url : '#'} onClick={(e) => { if (openOfficeAttachment(att)) { e.preventDefault(); return } handleDownloadAttachment(e, att) }} target={att.type === 'url' ? '_blank' : undefined} rel="noreferrer" className="att-name" title={att.name}>{att.name}</a>
                        {att.type === 'url' && <ExternalLink size={14} style={{ color: '#94a3b8' }}/>}
                        {att.permissions?.can_delete && (
                          <button className="att-delete-btn" onClick={() => handleDeleteAttachment(att)} title="Xóa đính kèm">
                            <Trash2 size={14} />
                          </button>
                        )}
                      </div>
                    ))}
                    {todoAttachments.length === 0 && <div className="empty-state" style={{ padding: '1rem' }}>Chưa có file hay liên kết nào đính kèm.</div>}
                  </div>
                </div>
                {detailDraftDirty() && (
                  <div className="todo-submit-bar">
                    <span className="todo-submit-bar-text">
                      <strong>{detailChangeCount()} thay đổi chưa gửi</strong>
                      <small>
                        {needsApprovalBatch(viewingTodo)
                          ? 'Chỉnh sửa tiếp thoải mái, Submit mới gửi trưởng phòng duyệt.'
                          : 'Bấm lưu để áp dụng toàn bộ thay đổi.'}
                      </small>
                    </span>
                    <button type="button" className="scope-btn" onClick={cancelDetailDraft} disabled={detailSubtaskBusy}>
                      Huỷ thay đổi
                    </button>
                    <button type="button" className="btn-primary" onClick={submitDetailDraft} disabled={detailSubtaskBusy}>
                      {detailSubtaskBusy
                        ? 'Đang gửi...'
                        : needsApprovalBatch(viewingTodo) ? 'Gửi duyệt (Submit)' : 'Lưu thay đổi'}
                    </button>
                  </div>
                )}
              </div>

              <div className="todo-detail-right">
                <div className="chat-section-header">
                  <MessageCircle size={18}/> Thảo luận nội bộ
                </div>
                
                <div className="todo-chat-messages">
                  {detailBusy && todoComments.length === 0 ? (
                    <div className="empty-chat">Đang tải bình luận...</div>
                  ) : todoComments.length === 0 ? (
                    <div className="empty-chat">Chưa có bình luận nào. Hãy đặt câu hỏi hoặc cập nhật tiến độ!</div>
                  ) : (
                    todoComments.map((cmt, idx) => {
                      const isMine = String(cmt.user_code || cmt.sender_code) === String(userCode);
                      return (
                        <div key={cmt.id || idx} className={`todo-chat-msg ${isMine ? 'mine' : ''}`}>
                          {!isMine && <div className="todo-chat-sender">{cmt.full_name || cmt.sender_name || cmt.user_code}</div>}
                          <div className="todo-chat-bubble">{cmt.content}</div>
                        </div>
                      )
                    })
                  )}
                </div>

                {viewingTodo.permissions?.can_comment && <form className="todo-chat-input-area" onSubmit={handleSendComment}>
                  <input 
                    type="text" 
                    placeholder="Viết nhận xét, bình luận..." 
                    value={commentText}
                    onChange={e => setCommentText(e.target.value)}
                  />
                  <button type="submit" disabled={!commentText.trim()}>
                    <Send size={16} />
                  </button>
                </form>}
              </div>

            </div>
          </div>
        </div>
      )}

      {showModal && (
        <div className="todo-modal-overlay" onClick={closeEditModal}>
          <div className="todo-modal-content" onClick={(e) => e.stopPropagation()}>
            <div className="todo-modal-header">
              <h2>{editingTodo ? 'Chỉnh sửa Công việc' : 'Tạo mới Công việc'}</h2>
              <button className="modal-close-btn" onClick={closeEditModal}>
                <X size={20} />
              </button>
            </div>

            <form onSubmit={handleSaveTodo}>
              <div className="todo-modal-body">
                <div className="form-group">
                  <label>Tên công việc <span className="required-star">*</span></label>
                  <input
                    type="text"
                    className="form-control"
                    placeholder="Nhập tên tiêu đề công việc..."
                    value={formTitle}
                    onChange={(e) => setFormTitle(e.target.value)}
                    required
                  />
                </div>

                <div className="form-group">
                  <label>Mô tả chi tiết</label>
                  <textarea
                    className="form-control"
                    rows="3"
                    placeholder="Ghi chú thêm thông tin chi tiết công việc..."
                    value={formDesc}
                    onChange={(e) => setFormDesc(e.target.value)}
                  />
                </div>

                <div className="form-row">
                  <div className="form-group">
                    <label>Phạm vi (Scope)</label>
                    <select
                      className="form-control"
                      value={formScope}
                      onChange={(e) => handleScopeChange(e.target.value)}
                    >
                      {todoCapabilities.can_create_personal && <option value="personal">Cá nhân</option>}
                      {todoCapabilities.can_create_department && <option value="department">Phòng ban {formRequiresApproval ? '(Chờ duyệt)' : '(Giao việc)'}</option>}
                    </select>
                    {formRequiresApproval && (
                      <small className="todos-form-hint">Công việc phòng ban bạn tạo sẽ được trưởng phòng phê duyệt trước khi hiển thị cho phòng ban</small>
                    )}
                    {todoCapabilities.requires_department_approval && formScope === 'personal' && (
                      <small className="todos-form-hint">Công việc cá nhân — bạn tự tạo và tự theo dõi</small>
                    )}
                  </div>

                  {formScope === 'department' && (
                    <div className="form-group">
                      <label>Chọn Phòng ban</label>
                      {todoCapabilities.can_choose_department ? (
                        <select
                          className="form-control"
                          value={formDept}
                          onChange={(e) => setFormDept(e.target.value)}
                        >
                          <option value="">-- Chọn phòng ban --</option>
                          {visibleDepartments.map(d => (
                            <option key={d.id || d.name} value={d.name}>{d.name}</option>
                          ))}
                        </select>
                      ) : (
                        <input
                          type="text"
                          className="form-control form-control-readonly"
                          value={formDept}
                          readOnly
                        />
                      )}
                    </div>
                  )}
                </div>

                <div className="form-row">
                  <div className="form-group">
                    <label>Người thực hiện (Assignee)</label>
                    {formScope === 'personal' ? (
                      <input
                        type="text"
                        className="form-control form-control-readonly"
                        value={userName}
                        readOnly
                      />
                    ) : (
                      <select
                        className="form-control"
                        value={formAssigneeCode}
                        onChange={(e) => setFormAssigneeCode(e.target.value)}
                        required={!editingTodo}
                      >
                        <option value="">-- Chọn nhân viên --</option>
                        {employees.filter(emp => !formDept || String(emp.department).trim().toLowerCase() === String(formDept).trim().toLowerCase()).map(emp => (
                          <option key={emp.employee_code} value={emp.employee_code}>
                            {emp.full_name} ({emp.employee_code}) - {emp.department}
                          </option>
                        ))}
                      </select>
                    )}
                    {formScope === 'department' && todoCapabilities.can_choose_department && (
                      <small className="todos-form-hint">Chỉ chọn nhân viên thuộc phòng ban được phép</small>
                    )}
                  </div>

                  <div className="form-group">
                    <label>Độ ưu tiên</label>
                    <select
                      className="form-control"
                      value={formPriority}
                      onChange={(e) => setFormPriority(e.target.value)}
                    >
                      <option value="low">Thấp</option>
                      <option value="medium">Trung bình</option>
                      <option value="high">Cao</option>
                      <option value="urgent">Khẩn cấp 🚨</option>
                    </select>
                  </div>
                </div>

                <div className="form-row">
                  <div className="form-group">
                    <label>Ngày bắt đầu (Start Date)</label>
                    <input
                      type="date" lang="vi"
                      className={`form-control${startDateError ? ' is-error' : ''}`}
                      value={formStartDate || ''}
                      onChange={(e) => handleStartDateChange(e.target.value)}
                    />
                    {startDateError && (
                      <div className="due-date-error">⚠️ {startDateError}</div>
                    )}
                  </div>

                  <div className="form-group">
                    <label>Hạn hoàn thành (Due Date)</label>
                    <input
                      type="date" lang="vi"
                      className={`form-control${dueDateError ? ' is-error' : ''}`}
                      value={formDueDate || ''}
                      onChange={(e) => handleDueDateChange(e.target.value)}
                    />
                    {dueDateError && (
                      <div className="due-date-error">⚠️ {dueDateError}</div>
                    )}
                  </div>

                  <div className="form-group">
                    <label>Tags / Nhãn (cách nhau bởi phẩy)</label>
                    <input
                      type="text"
                      className="form-control"
                      placeholder="VD: IT, Báo cáo, Gấp"
                      value={formTags}
                      onChange={(e) => setFormTags(e.target.value)}
                    />
                  </div>
                </div>

                <div className="subtask-panel">
                  <label className="subtask-panel-label">Danh sách việc nhỏ (Subtasks Checklist)</label>
                  {canManageFormSubtasks && (
                    <div className="subtask-add-row">
                      <textarea
                        className="form-control"
                        rows={2}
                        placeholder="Nhập hoặc dán danh sách việc (mỗi việc một dòng)..."
                        value={newSubtaskTitle}
                        onChange={(e) => setNewSubtaskTitle(e.target.value)}
                        onKeyDown={(e) => {
                          if (
                            e.key === 'Enter' &&
                            !e.shiftKey &&
                            !e.nativeEvent.isComposing &&
                            e.nativeEvent.keyCode !== 229
                          ) {
                            e.preventDefault()
                            handleAddSubtask()
                          }
                        }}
                      />
                      <button type="button" className="btn-primary" onClick={handleAddSubtask}>
                        Thêm
                      </button>
                    </div>
                  )}

                  <div className="subtask-list">
                    {formSubtasks.map((sub, idx) => (
                      <div
                        key={idx}
                        className={`subtask-item${sub.is_completed ? ' completed' : ''}${draggingIdx === idx ? ' dragging' : ''}`}
                        draggable={canManageFormSubtasks}
                        onDragStart={(e) => handleSubtaskDragStart(e, idx)}
                        onDragEnter={() => handleSubtaskDragEnter(idx)}
                        onDragOver={(e) => e.preventDefault()}
                        onDragEnd={handleSubtaskDragEnd}
                      >
                        {canManageFormSubtasks && (
                          <div className="subtask-grip" title="Kéo để đổi vị trí">
                            <GripVertical size={14} />
                          </div>
                        )}
                        <div className="subtask-item-left">
                          <input
                            type="checkbox"
                            checked={!!sub.is_completed}
                            disabled={!canToggleFormSubtasks}
                            onChange={() => { if (canToggleFormSubtasks) handleToggleSubtask(idx) }}
                          />
                          <input
                            type="text"
                            className={`subtask-item-input${sub.is_completed ? ' done' : ''}`}
                            value={sub.title}
                            placeholder="Nhập nội dung subtask..."
                            readOnly={!canManageFormSubtasks}
                            onChange={(e) => handleEditSubtask(idx, e.target.value)}
                            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.target.blur() } }}
                          />
                        </div>
                        {canManageFormSubtasks && (
                          <button type="button" className="subtask-remove-btn" onClick={() => handleRemoveSubtask(idx)}>
                            <X size={14} />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              <div className="todo-modal-footer">
                {formIsDirty() && (
                  <span className="todo-dirty-note">
                    {needsApprovalBatch(editingTodo)
                      ? 'Có thay đổi chưa gửi — Submit gửi toàn bộ cho trưởng phòng duyệt'
                      : 'Có thay đổi chưa lưu'}
                  </span>
                )}
                <button type="button" className="scope-btn" onClick={closeEditModal}>Đóng</button>
                <button type="submit" className="btn-primary">
                  {editingTodo
                    ? (needsApprovalBatch(editingTodo) ? 'Gửi duyệt (Submit)' : 'Lưu thay đổi')
                    : 'Tạo mới'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      <OnlyOfficeViewer file={ooFile} isOpen={ooOpen} getConfig={getOfficeConfig}
        onClose={() => { setOoOpen(false); setOoRequest(null); setOoFile(null) }}
        onDownload={downloadOfficeFile} />
    </div>
  )
}
