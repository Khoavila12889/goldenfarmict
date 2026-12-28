import test from 'node:test'
import assert from 'node:assert/strict'
import { businessDate, readStudioDay, summarizeDay } from '../src/utils/studioDay.js'

const day = '2026-12-24'
const rows = Array.from({length: 601}, (_, i) => ({
  so_ct: String(i), ngay_ct: i < 300 ? '2026-12-25' : i < 400 ? day : '2026-12-22',
  tong_tien_sau_thue: i % 2, da_xuat: i % 4 === 0,
}))
const fetchPage = ({page}) => ({ success: true, page, total: rows.length, orders: rows.slice((page-1)*50, page*50) })

test('Ngày chứng từ theo giờ Việt Nam', () => {
  assert.equal(businessDate(new Date('2026-12-24T17:00:00Z')), '2026-12-25')
})
test('đọc đủ ngày nằm giữa nhiều trang, đúng ranh giới', async () => {
  const data = await readStudioDay(day, fetchPage)
  assert.equal(data.length, 100)
  assert.deepEqual(summarizeDay(data), {revenue: 50, zero: 50, pending: 75})
  assert.equal((await readStudioDay('2026-12-22',fetchPage)).length,201)
  assert.equal((await readStudioDay('2026-12-23',fetchPage)).length,0)
})
test('thiếu dữ liệu không tính bằng 0', () => {
  assert.deepEqual(summarizeDay([{}]), {revenue:null,zero:null,pending:null})
})
test('dừng nếu dữ liệu trùng, thiếu trang hoặc tổng thay đổi', async () => {
  for (const mutate of [p => p.orders.pop(), p => { p.orders[1] = p.orders[0] }, p => p.total++]) {
    await assert.rejects(readStudioDay(day, params => {
      const p = fetchPage(params)
      if (p.page === 7) mutate(p)
      return p
    }))
  }
})
