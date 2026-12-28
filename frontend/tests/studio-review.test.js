import test from 'node:test'
import assert from 'node:assert/strict'
import { countLabel, reviewCases } from '../src/utils/studioReview.js'

test('phân nhóm đủ sáu loại việc, giữ dữ kiện gốc', () => {
  const ids = ['crm-001','dormant-real','unshipped-001','low-stock-real','zero-revenue-real','ceo-report-real']
  const items = ids.map(id => ({ id, real: true, facts: ['ITG'] }))
  const rows = reviewCases(items)
  assert.equal(new Set(rows.map(r => r.group)).size, 6)
  assert.deepEqual(rows.map(r => r.id), ids)
  assert.deepEqual(rows[0].facts, ['ITG'])
})

test('không đưa mô phỏng hoặc nguồn không xác định vào danh sách thực', () => {
  assert.deepEqual(reviewCases([null, { id: 'crm-1', real: false }, { id: 'crm-2' },
    { id: 'unknown', real: true }, { id: 'ceo-report-real', real: 'true' }]), [])
  assert.deepEqual(reviewCases(null), [])
})

test('phân biệt số đếm bằng 0 và thiếu dữ liệu', () => {
  assert.equal(countLabel(0), '0')
  assert.equal(countLabel(1234), '1.234')
  for (const invalid of [null, undefined, NaN, -1, '', false]) {
    assert.equal(countLabel(invalid), 'Chưa có dữ liệu')
  }
})
