import test from 'node:test'
import assert from 'node:assert/strict'
import { officeFlow, rooms, seats, handoffRoute } from '../src/utils/officeFlow.js'

test('twelve unique desks across five rooms, every handoff has valid coordinates', () => {
  assert.deepEqual(rooms.map(r => r.ids.length), [3,4,1,2,2])
  const points = Object.values(seats)
  assert.equal(new Set(points.map(p => p.x + ',' + p.y)).size, 12)
  for (const a of points) for (const b of points) {
    const route = handoffRoute(a,b)
    const path = route?.path || ''
    assert.equal(!!path,a !== b)
    if (route) {
      assert.ok(path.startsWith(`M${route.start.x} ${route.start.y} `))
      assert.ok(path.endsWith(` ${route.end.x} ${route.end.y}`))
    }
    assert.doesNotMatch(path,/NaN|undefined/)
  }
})

test('input, handoff, returning agent, approval and result', () => {
  const steps = [{},{agentId:'a'},{agentId:'b'},{agentId:'a'},{},{}]
  const at = i => officeFlow(steps,i)
  assert.equal(at(0).states.get('a'),'queued')
  assert.equal(at(1).states.get('a'),'working')
  assert.equal(at(2).from,'a')
  assert.equal(at(2).states.get('a'),'done')
  assert.equal(at(3).states.get('a'),'working')
  assert.equal(at(3).from,'b')
  assert.deepEqual(at(4).visits,['a','b','a'])
  assert.deepEqual(at(1).visits,['a'])
  assert.deepEqual(at(0).visits,[])
  assert.equal(at(4).current,undefined)
  assert.deepEqual([...at(5).states.values()],['done','done'])
  assert.equal(officeFlow([{agentId:'a'},{agentId:'a'}],1).from,undefined)
})
