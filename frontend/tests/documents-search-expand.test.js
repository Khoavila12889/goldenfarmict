import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const jsx = readFileSync(new URL('../src/pages/Documents.jsx', import.meta.url), 'utf8')
const css = readFileSync(new URL('../src/pages/Documents.css', import.meta.url), 'utf8')

test('Documents search/sort/view/more share one compact row; Enter applies, X closes', () => {
  assert.match(jsx, /doc-search-open-btn/)
  assert.match(jsx, /onSubmit=\{e => \{ e\.preventDefault\(\); submitDocumentSearch\(\) \}\}/)
  assert.match(jsx, /setSearchQuery\(searchDraft\.trim\(\)\)/)
  assert.match(jsx, /aria-label="Xoá tìm kiếm và đóng"/)
  assert.match(jsx, /e\.key === 'Escape'/)
  assert.match(css, /\.doc-toolbar\.doc-search-is-open \.doc-search-expand\.is-open \{[^}]*flex: 1 1 auto;[^}]*max-width: none;/s)
  assert.match(css, /\.doc-toolbar\.doc-search-is-open \.doc-more-wrap \{[^}]*flex: 0 0 44px;/s)
  assert.match(css, /\.doc-search-open-btn,\n\.doc-search-form \{[^}]*height: 44px;[^}]*min-height: 44px;[^}]*max-height: 44px;/s)
})

test('mobile sort and view controls live in toolbar, not a separate subbar', () => {
  assert.doesNotMatch(jsx, /doc-mobile-subbar/)
  assert.ok(jsx.indexOf('doc-search-expand') < jsx.indexOf('doc-mobile-sort-btn'))
  assert.ok(jsx.indexOf('doc-mobile-sort-btn') < jsx.indexOf('doc-mobile-view-btn'))
  assert.ok(jsx.indexOf('doc-mobile-view-btn') < jsx.indexOf('doc-more-wrap'))
  assert.match(css, /Một hàng chung mobile: Tìm file \+ Tên/)
  assert.match(css, /\.doc-toolbar-actions \{[^}]*flex-wrap: nowrap !important;/s)
})

test('toolbar flex-break cannot squeeze search or overlap sort count', () => {
  assert.match(css, /Fix vỡ hàng công cụ Tài liệu/)
  assert.match(css, /\.doc-toolbar-actions::after \{[^}]*display: none !important;/s)
  assert.match(css, /\.doc-search-open-btn span \{[^}]*white-space: nowrap;/s)
  assert.match(css, /\.doc-mobile-sort-btn \{[^}]*flex: 0 0 auto !important;[^}]*min-width: max-content;/s)
})
