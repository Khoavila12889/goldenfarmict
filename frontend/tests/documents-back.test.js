import assert from 'node:assert/strict'
import { test } from 'node:test'
import { documentsBackIndex } from '../src/pages/documentsBack.js'

const ROOT = { id: 'ROOT', name: 'Home' }
const GD = { id: 'root', name: 'GOOGLE DRIVE' }
const SOFT = { id: 'soft-id', name: 'SOFT' }

test('at Documents root, phone Back falls through to Dashboard', () => {
  assert.equal(documentsBackIndex([ROOT]), null)
  assert.equal(documentsBackIndex([]), null)
})

test('GOOGLE DRIVE -> SOFT: Back goes to GOOGLE DRIVE first', () => {
  assert.equal(documentsBackIndex([ROOT, GD, SOFT]), 1)
})

test('at GOOGLE DRIVE root: Back goes to Documents root', () => {
  assert.equal(documentsBackIndex([ROOT, GD]), 0)
})

test('deep subfolder: Back goes up exactly one level', () => {
  const crumbs = [ROOT, GD, SOFT, { id: 'a', name: 'A' }, { id: 'b', name: 'B' }]
  assert.equal(documentsBackIndex(crumbs), 3)
})
