import { useState, useCallback } from 'react'
import api, { apiUrl } from '../services/api'

export default function useSalarySlip() {
  const [selectedMonth, setSelectedMonth] = useState(() => {
    const d = new Date()
    d.setMonth(d.getMonth() - 1)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
  })
  const [salaryData, setSalaryData] = useState(null)
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState(null)
  const [faceOnly, setFaceOnly] = useState(false)
  const [needPassword, setNeedPassword] = useState(false)
  const [availableMonths, setAvailableMonths] = useState([])
  const [monthsLoading, setMonthsLoading] = useState(false)
  const [pdfExporting, setPdfExporting] = useState(false)
  const [pdfEnabled, setPdfEnabled] = useState(false)
  const [uploadDate, setUploadDate] = useState('')
  const [paymentDate, setPaymentDate] = useState('')

  const fetchSalarySlip = useCallback(async (month, password, proof = null) => {
    if (!proof) setIsLoading(true)
    setError(null)
    if (!proof) setNeedPassword(false)
    setSalaryData(null)
    setPdfEnabled(false)
    setUploadDate('')
    setPaymentDate('')

    const userCode = sessionStorage.getItem('user_code')
    const token = sessionStorage.getItem('token') || ''
    const role = sessionStorage.getItem('user_role') || 'user'

    try {
      const res = await api.post('/salary/verify-and-view', {
        employee_code: userCode,
        month,
        ...proof,
        password: password || '',
        token,
        role
      })
      if (res.data.status === 'success') {
        setNeedPassword(false)
        setSalaryData(res.data.data)
        setPdfEnabled(res.data.pdf_enabled === true)
        setUploadDate(res.data.upload_date || '')
        setPaymentDate(res.data.payment_date || '')
      }
    } catch (err) {
      if (proof) throw err
      if (err.response?.status === 401) {
        setFaceOnly(err.response.headers?.['x-salary-auth'] === 'face')
        setNeedPassword(true)
        setError(err.response?.data?.detail || (proof || password ? 'Xác thực chưa thành công. Vui lòng thử lại.' : null))
      } else {
        setError(err.response?.status === 404
          ? null
          : (err.response?.data?.message || 'Lỗi kết nối máy chủ'))
      }
    } finally {
      setIsLoading(false)
    }
  }, [])

  const fetchAvailableMonths = useCallback(async () => {
    const userCode = sessionStorage.getItem('user_code')
    const token = sessionStorage.getItem('token') || ''
    const role = sessionStorage.getItem('user_role') || 'user'
    setMonthsLoading(true)
    try {
      const res = await api.get('/salary/available-months', { params: { employee_code: userCode, token, role } })
      setAvailableMonths(res.data?.data || [])
    } catch (_) {} finally {
      setMonthsLoading(false)
    }
  }, [])

  const downloadPdf = useCallback(async (month, password, faceImage = '') => {
    const userCode = sessionStorage.getItem('user_code')
    const token = sessionStorage.getItem('token') || ''
    const role = sessionStorage.getItem('user_role') || 'user'
    setPdfExporting(true)
    try {
      const res = await fetch(apiUrl('/salary/export-pdf'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          employee_code: userCode,
          month,
          face_image: faceImage,
          password: password || '',
          token,
          role
        })
      })
      if (!res.ok) {
        const err = await res.json()
        throw new Error(err.detail || 'Lỗi xuất PDF')
      }
      const blob = await res.blob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `luong_${userCode}_${month}.pdf`
      a.click()
      URL.revokeObjectURL(url)
    } catch (err) {
      throw err
    } finally {
      setPdfExporting(false)
    }
  }, [])

  const changeMonth = useCallback((month) => {
    setSelectedMonth(month)
    setSalaryData(null)
    setError(null)
    setNeedPassword(false)
  }, [])

  return {
    selectedMonth,
    salaryData,
    isLoading,
    error,
    needPassword, faceOnly,
    availableMonths,
    monthsLoading,
    pdfExporting,
    pdfEnabled,
    uploadDate,
    paymentDate,
    fetchSalarySlip,
    fetchAvailableMonths,
    downloadPdf,
    changeMonth,
  }
}
