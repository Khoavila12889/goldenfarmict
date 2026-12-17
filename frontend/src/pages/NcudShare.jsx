import React, { useEffect, useState } from 'react'
import { formatVnDatesInText } from '../utils/date'
import { useParams } from 'react-router-dom'
import { FileDown, Loader2 } from 'lucide-react'
import api from '../services/api'
import { MenuPaper, PurchasePaper, WarehousePaper } from './Ncud'
import './Ncud.css'

/* Trang xem link chia sẻ NCUD (route công khai /share/ncud/:token):
   - Có phiên đăng nhập -> thử cổng nội bộ /ncud/shared/:token (mọi user).
   - Không có / cổng nội bộ từ chối -> thử cổng công khai /ncud/public/:token
     (chỉ link public cho khách hàng mới mở được).
   "Người đề nghị" trên phiếu là người tạo link (server đã chốt trong
   preview trả về), trang này chỉ hiển thị. */

function shareAuthHeaders() {
  return {
    'X-User-Code': sessionStorage.getItem('user_code') || '',
    'X-User-Role': sessionStorage.getItem('user_role') || '',
    'X-User-Dept': sessionStorage.getItem('user_department') || '',
    'X-User-Token': sessionStorage.getItem('token') || '',
  }
}

const KIND_LABEL = { menu: 'Menu', thumua: 'Phiếu mua hàng', xuatkho: 'Phiếu xuất kho' }
const FILE_NAME = { menu: 'Menu.docx', thumua: 'PhieuMuaHang.docx', xuatkho: 'PhieuXuatKho.xlsx' }

export default function NcudShare() {
  const { token } = useParams()
  const [data, setData] = useState(null)
  const [mode, setMode] = useState('')
  const [logoUrl, setLogoUrl] = useState('')
  const [error, setError] = useState('')
  const [fileBusy, setFileBusy] = useState(false)
  const [fileError, setFileError] = useState('')

  useEffect(() => {
    let cancelled = false
    async function loadLogo(url, headers) {
      try {
        const lg = await api.get(url, { headers, responseType: 'blob' })
        if (!cancelled) setLogoUrl(URL.createObjectURL(lg.data))
      } catch { /* thiếu logo thì phiếu tự in chữ GOLDEN FARM */ }
    }
    async function load() {
      const hasSession = !!sessionStorage.getItem('token')
      if (hasSession) {
        try {
          const r = await api.get(`/ncud/shared/${token}`, { headers: shareAuthHeaders() })
          if (cancelled) return
          setData(r.data); setMode('internal')
          loadLogo('/ncud/logo', shareAuthHeaders())
          return
        } catch { /* rơi xuống cổng công khai */ }
      }
      try {
        const r = await api.get(`/ncud/public/${token}`)
        if (cancelled) return
        setData(r.data); setMode('public')
        loadLogo(`/ncud/public/${token}/logo`, undefined)
      } catch {
        if (!cancelled) {
          setError(hasSession
            ? 'Link chia sẻ không tồn tại, đã hết hạn hoặc đã bị thu hồi.'
            : 'Link không mở được. Nếu đây là link nội bộ, hãy đăng nhập web nội bộ rồi mở lại link này.')
        }
      }
    }
    load()
    return () => { cancelled = true }
  }, [token])

  async function doFile() {
    if (!data) return
    setFileBusy(true); setFileError('')
    try {
      const r = mode === 'internal'
        ? await api.get(`/ncud/shared/${token}/file`,
            { headers: shareAuthHeaders(), responseType: 'blob' })
        : await api.get(`/ncud/public/${token}/file`, { responseType: 'blob' })
      let filename = FILE_NAME[data.kind] || 'Phieu.docx'
      const cd = r.headers?.['content-disposition'] || ''
      const m = /filename="?([^";]+)"?/i.exec(cd)
      if (m) filename = m[1]
      const url = URL.createObjectURL(r.data)
      const a = document.createElement('a')
      a.href = url; a.download = filename; a.click()
      setTimeout(() => URL.revokeObjectURL(url), 4000)
    } catch {
      setFileError('Không tải được file lúc này — thử lại sau ít phút.')
    } finally { setFileBusy(false) }
  }

  const shell = {
    minHeight: '100vh', background: '#e8edea', padding: '0 0 2rem',
    fontFamily: 'system-ui, -apple-system, Segoe UI, Roboto, sans-serif',
  }
  const bar = {
    background: '#1e7a3c', color: '#fff', padding: '.7rem 1rem',
    display: 'flex', alignItems: 'center', gap: '.8rem', flexWrap: 'wrap',
  }

  if (error) {
    return (
      <div style={shell}>
        <div style={bar}><b style={{ letterSpacing: '.08em' }}>GOLDEN FARM</b></div>
        <div style={{ maxWidth: 560, margin: '3rem auto', background: '#fff', borderRadius: 12, padding: '1.4rem', textAlign: 'center' }}>
          <p style={{ fontSize: '1.05rem', margin: '0 0 1rem' }}>{error}</p>
          <a href="/login" style={{ color: '#1e7a3c', fontWeight: 600 }}>Đăng nhập web nội bộ</a>
        </div>
      </div>
    )
  }
  if (!data) {
    return (
      <div style={shell}>
        <div style={bar}><b style={{ letterSpacing: '.08em' }}>GOLDEN FARM</b></div>
        <p style={{ textAlign: 'center', marginTop: '3rem', color: '#475569' }}>
          <Loader2 size={20} className="ncud-spin" /> Đang tải tài liệu…
        </p>
      </div>
    )
  }

  const st = data.preview?.structured
  return (
    <div style={shell}>
      <div style={bar}>
        <b style={{ letterSpacing: '.08em' }}>GOLDEN FARM</b>
        <span style={{ opacity: .92, fontSize: '.9rem' }}>
          {KIND_LABEL[data.kind] || 'Tài liệu'} — chia sẻ bởi {data.created_by_name || 'Nghiên cứu ứng dụng'}
          {data.created_at ? ` • ${formatVnDatesInText(data.created_at)}` : ''}
        </span>
        <span style={{ flex: 1 }} />
        <button onClick={doFile} disabled={fileBusy}
          style={{ background: '#fff', color: '#14532d', border: 0, borderRadius: 8, padding: '.45rem .8rem', fontWeight: 600, cursor: 'pointer', display: 'inline-flex', gap: '.35rem', alignItems: 'center' }}>
          {fileBusy ? <><Loader2 size={16} className="ncud-spin" /> Đang tải…</> : <><FileDown size={16} /> {data.kind === 'xuatkho' ? 'Tải file Excel' : 'Tải file Word'}</>}
        </button>
      </div>
      {fileError && <p style={{ textAlign: 'center', color: '#b91c1c', margin: '.8rem 1rem 0' }}>{fileError}</p>}
      <div style={{ maxWidth: 900, margin: '1rem auto 0', padding: '0 .5rem' }}>
        {st ? (
          data.kind === 'menu' ? (
            <div className="ncud-paper-wrap"><MenuPaper data={st.menu} logoUrl={logoUrl} /></div>
          ) : data.kind === 'thumua' ? (
            <div className="ncud-paper-wrap"><PurchasePaper data={st.thumua} logoUrl={logoUrl} /></div>
          ) : (
            <div className="ncud-paper-wrap ncud-paper-stack"><WarehousePaper data={st.xuatkho} logoUrl={logoUrl} /></div>
          )
        ) : (
          <pre className="ncud-preview">{data.preview?.[data.kind] || ''}</pre>
        )}
      </div>
    </div>
  )
}
