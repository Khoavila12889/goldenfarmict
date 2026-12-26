const {test}=require('node:test'),assert=require('node:assert/strict'),S=require('./static/schedule.js');
const stamp=(h,m,d=26)=>new Date(2026,11,d,h,m,0).toISOString();
const add=(r,h,m,score=.8,code='QA-1',d=26)=>S.observe(r,{code,at:stamp(h,m,d),score});
test('earliest morning event retained, duplicates produce one daily row',()=>{const r=new Map();add(r,7,35);add(r,7,40);add(r,7,30);assert.equal(r.size,1);assert.equal([...r.values()][0].inAt,stamp(7,30));assert.equal([...r.values()][0].observations,3)});
test('latest afternoon event retained and may update',()=>{const r=new Map();add(r,7,0);add(r,16,30);add(r,17,10);add(r,17,0);let p=[...r.values()][0];assert.equal(p.outAt,stamp(17,10));assert.deepEqual(p.exceptions,[])});
test('weak match and midday never create an event',()=>{const r=new Map();add(r,7,0,.4);add(r,11,0);assert.equal(r.size,0)});
test('checkout without check-in marked exception, late-arriving morning evidence resolves it',()=>{const r=new Map();add(r,17,0);assert.deepEqual([...r.values()][0].exceptions,['Thiếu Check-in; cần đối chiếu']);add(r,7,0);assert.deepEqual([...r.values()][0].exceptions,[])});
test('boundaries and day isolation',()=>{const r=new Map();for(const [h,m] of [[6,29],[6,30],[9,0],[9,1],[16,29],[16,30],[19,0],[19,1]])add(r,h,m);let p=[...r.values()][0];assert.equal(p.observations,4);assert.equal(p.inAt,stamp(6,30));assert.equal(p.outAt,stamp(19,0));add(r,7,0,.8,'QA-1',27);add(r,7,0,.8,'QA-2',27);assert.equal(r.size,3)});
test('invalid and overlapping windows rejected',()=>{assert.throws(()=>S.validate({inStart:'06:30',inEnd:'18:00',outStart:'16:30',outEnd:'19:00'}));assert.throws(()=>S.validate({inStart:'99:00',inEnd:'09:00',outStart:'16:30',outEnd:'19:00'}))});
