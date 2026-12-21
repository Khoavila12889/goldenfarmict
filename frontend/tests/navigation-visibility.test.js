import test from 'node:test'
import assert from 'node:assert/strict'
import { canShowNavigation as visible } from '../src/utils/navigationVisibility.js'

test('explicit module permissions control navigation shortcuts', () => {
  const options = { role: 'user', permissions: {
    todos: { can_view: false }, tickets: { can_view: true }, approvals: { can_view: false },
  } }
  assert.equal(visible('/todos', options), false)
  assert.equal(visible('/tickets', options), true)
  assert.equal(visible('/approvals', options), false)
  assert.equal(visible('/bookings', options), false)
  for (const path of ['/', '/chat', '/bot-demo', '/profile']) assert.equal(visible(path, options), true)
})

test('fallback roles are used only before dynamic permissions arrive', () => {
  const options = { role: 'manager', fallbackRoles: ['head', 'manager', 'admin'] }
  assert.equal(visible('/reports', options), true)
  assert.equal(visible('/reports', { ...options, permissions: {} }), false)
  assert.equal(visible('/reports', { ...options, permissions: { reports: { can_view: true } } }), true)
})

test('GPS still requires a supported platform, including for admins', () => {
  assert.equal(visible('/cham-cong-gps', { role: 'admin', gpsAllowed: false }), false)
  assert.equal(visible('/cham-cong-gps', { role: 'admin', gpsAllowed: true }), true)
  assert.equal(visible('/cham-cong-gps', { role: 'user', gpsAllowed: true, permissions: { 'gps-attendance': { can_view: false } } }), false)
})

test('department routes and explicit grants retain their navigation rules', () => {
  for (const path of ['/ncud', '/ncud/bao-cao']) {
    assert.equal(visible(path, { role: 'user', department: 'Nghiên cứu ứng dụng' }), true)
    assert.equal(visible(path, { role: 'user', department: 'ICT' }), false)
  }
  assert.equal(visible('/tools/drawio', { role: 'user', fallbackRoles: ['user'] }), false)
  assert.equal(visible('/tools/drawio', { role: 'user', permissions: { drawio: { can_view: true } } }), true)
  assert.equal(visible('/employees', { role: 'user', permissions: { 'password-reset': { can_edit: true } } }), true)
  assert.equal(visible('/admin/settings', { role: 'user', permissions: { attendance: { can_edit: true } } }), true)
})
