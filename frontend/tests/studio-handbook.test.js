import test from 'node:test'
import assert from 'node:assert/strict'
import { cases, screens, newRun, reportCsv } from '../src/utils/studioHandbook.js'

test('8 màn hình, 6 nhóm nghiệp vụ và 7 tình huống giao việc', () => {
  assert.equal(screens.length,8)
  assert.equal(new Set(cases.map(c => c.id)).size,37)
  for (const prefix of ['CEO','CRM','BUY','ORD','INV','REV','AT']) {
    const matching = cases.filter(c => c.id.startsWith(prefix + '-'))
    assert.equal(matching.length,prefix === 'AT' ? 7 : 5)
    assert.ok(matching.every(c => c.title && c.source && c.steps && c.expected && c.setup))
  }
})

test('đợt mới giữ nguyên dữ liệu cũ, CSV đủ 37 ca và chống công thức trong ghi chú', () => {
  const old = newRun()
  old.results['INV-01'] = { status:'fail', note:'=1+1,"kiểm tra"' }
  const output = reportCsv(old)
  assert.equal(output.split('\r\n').length,38)
  assert.ok(output.includes('"Không đạt","\'=1+1,""kiểm tra"""'))
  assert.equal(reportCsv(newRun()).split('"Chưa thử"').length,38)
  assert.equal(reportCsv(old),output)
})
