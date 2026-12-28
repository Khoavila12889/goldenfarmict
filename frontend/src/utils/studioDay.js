const vn = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' })
export const businessDate = (date = new Date()) => vn.format(date)
const size = 50
const changed = 'Dữ liệu ITG thay đổi hoặc thiếu trang. Vui lòng tải lại.'

// ITG returns documents newest first. Locate the first page ending on or before
// the selected date, then read through the next date boundary.
export async function readStudioDay(day, getPage) {
  const cache = new Map()
  let total
  async function page(n) {
    if (cache.has(n)) return cache.get(n)
    const result = await getPage({ status: 'all', page: n, page_size: size })
    const count = result?.total
    if (!result?.success || !Number.isSafeInteger(count) || count < 0 ||
        Number(result.page) !== n || (total !== undefined && total !== count) ||
        !Array.isArray(result.orders) || result.orders.length !== Math.min(size, count - (n-1)*size)) {
      throw new Error(changed)
    }
    total = count
    const rows = result.orders.map(r => {
      if (!r.ngay_ct || !r.so_ct || !Number.isFinite(Date.parse(r.ngay_ct))) throw new Error(changed)
      return { date: businessDate(new Date(r.ngay_ct)), code: r.so_ct, amount: r.tong_tien_sau_thue, shipped: r.da_xuat }
    })
    if (rows.some((r,i) => i && r.date > rows[i-1].date)) throw new Error(changed)
    cache.set(n, rows)
    return rows
  }
  const first = await page(1)
  if (!first.length || day > first[0].date) return []
  const last = Math.ceil(total / size)
  let lo = 1, hi = last
  if (first.at(-1).date > day) {
    lo = 2
    // Recent dates are usually in the first few pages. Avoid searching far back.
    while (lo < hi && lo <= 6) {
      if ((await page(lo)).at(-1).date <= day) { hi = lo; break }
      lo++
    }
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2)
      if ((await page(mid)).at(-1).date > day) lo = mid + 1
      else hi = mid
    }
  }
  const matches = []
  let previous = lo > 1 ? (await page(lo - 1)).at(-1).date : null
  if (previous && previous <= day) throw new Error(changed)
  for (let n = lo; n <= last; n++) {
    const rows = await page(n)
    if (previous && rows[0].date > previous) throw new Error(changed)
    matches.push(...rows.filter(r => r.date === day))
    previous = rows.at(-1).date
    if (previous < day) break
  }
  if (new Set(matches.map(r => r.code)).size !== matches.length) throw new Error(changed)
  return matches
}

export function summarizeDay(rows) {
  const validMoney = rows.every(r => Number.isFinite(r.amount))
  return {
    revenue: validMoney ? rows.reduce((sum,r) => sum + r.amount, 0) : null,
    zero: validMoney ? rows.filter(r => r.amount === 0).length : null,
    pending: rows.every(r => typeof r.shipped === 'boolean') ? rows.filter(r => !r.shipped).length : null,
  }
}
