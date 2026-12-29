import assert from 'node:assert/strict'
import { test } from 'node:test'
import { detectPaperQuad, canAutoCapture } from '../src/pages/scanDetect.js'

function detect(draw) {
  const width = 240, height = 360, data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = 4 * (y * width + x)
    data.fill(draw(x,y), i, i+3)
    data[i+3] = 255
  }
  return detectPaperQuad({width,height,data})
}
for (const [paper, desk] of [[238,35],[235,182],[109,35]]) {
  test('slanted sheet on desk ' + [paper,desk], () => {
    const q = detect((x,y) => y>=42 && y<=310 && x>=54-y/10 && x<=185+y/20 ? paper : desk)
    assert(q && canAutoCapture(q))
    const expected = [[50,42],[187,42],[200,310],[23,310]]
    q.forEach(({x,y},i) => assert(Math.hypot(x*240-expected[i][0],y*360-expected[i][1])<4))
  })
}
test('ignore clipped desk and small highlight', () => {
  assert.equal(detect((x,y) => y < 200 ? 240 : 40), null)
  const small = detect((x,y) => x>80 && x<160 && y>120 && y<215 ? 227 : 30)
  assert(!small || !canAutoCapture(small))
})
test('diamond has four unique corners', () => {
  const q = detect((x,y) => Math.abs(x-120)+Math.abs(y-180)<106 ? 240 : 30)
  assert(q && canAutoCapture(q))
  assert.equal(new Set(q.map(p=>JSON.stringify(p))).size,4)
})

import { moveScanHandle } from '../src/pages/scanPreview.js'
const full = [{x:0,y:0},{x:1,y:0},{x:1,y:1},{x:0,y:1}]
test('manual edge drag shifts both endpoints and preserves the other edge', () => {
  const q = moveScanHandle(full,4,0.1,0.2)
  assert.deepEqual(q,[{x:0,y:0.2},{x:1,y:0.2},full[2],full[3]])
  assert.deepEqual(moveScanHandle(q,4,0,-2),full)
})
test('manual corner drag changes exactly one corner and clamps to image', () => {
  assert.deepEqual(moveScanHandle(full,1,-0.3,-0.4),[full[0],{x:0.7,y:0},full[2],full[3]])
})

import { a4Frame } from '../src/pages/scanPreview.js'
test('fixed guide and JPEG use the same centered A4 crop in both orientations', () => {
  for (const [vw,vh,w,h] of [[1080,1920,360,530],[1920,1080,680,390],[1080,1920,640,360],[1920,1080,320,400]]) {
    const r = a4Frame(vw,vh,w,h,w>h)
    const scale = Math.max(w/vw,h/vh)
    assert.ok(Math.abs(r.sw/r.sh - (w>h ? 297/210 : 210/297)) < 1e-8)
    assert.ok(Math.abs(r.sx*scale + (w-vw*scale)/2 - (w-r.w)/2) < 1e-8)
    assert.ok(Math.abs(r.sy*scale + (h-vh*scale)/2 - (h-r.h)/2) < 1e-8)
    assert.ok(r.sx>=0 && r.sy>=0 && r.sw+r.sx<=vw && r.sh+r.sy<=vh)
  }
  assert.equal(a4Frame(0,0,360,740,false),null)
})

import { drawScanPreview } from '../src/pages/scanPreview.js'
test('a skewed A4 scan maps each corner to the correct pixel after rotation', () => {
  const original = globalThis.document
  const data = new Uint8ClampedArray(9 * 13 * 4)
  const corners = [[1,0],[7,1],[8,12],[0,11]].map(([x,y],i) => {
    data[(9*y+x)*4] = 50*(i+1)
    return {x:x/8,y:y/12}
  })
  let output
  const ctx = {
    drawImage() {}, getImageData: () => ({data}),
    createImageData: (w,h) => ({data:new Uint8ClampedArray(w*h*4)}),
    putImageData(image) { output = image.data },
  }
  globalThis.document = {createElement: () => ({getContext: () => ctx})}
  try {
    for (const rotation of [0,90,180,270]) {
      const canvas = document.createElement('canvas')
      drawScanPreview({width:9,height:13}, canvas, corners, {rotation})
      const {width:w,height:h} = canvas
      const indices = [0,w-1,w*h-1,w*(h-1)]
      indices.forEach((_,i) => assert.equal(output[4*indices[(i+rotation/90)%4]],50*(i+1)))
    }
  } finally {
    if (original === undefined) delete globalThis.document
    else globalThis.document = original
  }
})

import { bindPreviewZoom } from '../src/pages/scanPreview.js'
test('pinch hands off to one finger without jumping and batches redraws', t => {
  const area = new EventTarget()
  area.getBoundingClientRect = () => ({left:0, top:0, width:300, height:400})
  area.setPointerCapture = () => {}
  const canvas = {parentElement:area,width:300,height:400,style:{}}
  let redraw = null
  for (const [key,value] of Object.entries({
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: fn => { assert.equal(redraw,null); redraw=fn; return 1 },
    cancelAnimationFrame: () => { redraw=null },
  })) {
    const old = globalThis[key]
    globalThis[key]=value
    t.after(() => { if (old === undefined) delete globalThis[key]; else globalThis[key]=old })
  }
  const clean = bindPreviewZoom(canvas)
  const send = (type,id,x) => area.dispatchEvent(Object.assign(new Event('pointer'+type),
    {pointerId:id,button:0,clientX:x,clientY:200}))
  send('down',1,100)
  send('down',2,200)
  send('move',1,50)
  send('move',2,250)
  send('up',2,250)
  send('move',1,70)
  redraw()
  assert.equal(canvas.style.transform,'translate3d(20px,0px,0) scale(2)')
  clean()
  assert.equal(canvas.style.transform,'')
})
