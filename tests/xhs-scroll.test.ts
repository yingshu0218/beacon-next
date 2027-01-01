import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { ACTIONS } from '../components/ego/xhs-actions.js'

const note = 'a'.repeat(24)
const browse = { minDuration: 1, maxDuration: 2, steps: [3, 3], overshoot: 0, microPause: 0, settle: [0, 0] }

function fixture(op = 'scroll_comments') {
  const comments = op === 'scroll_comments'
  const location = new URL('https://www.xiaohongshu.com/search_result' + (comments ? '/' + note : '?keyword=test'))
  const state = { covered: false, blocked: false,login:false, onHover() {} }
  const scroller = {
    scrollTop: 0, clientHeight: 600, scrollHeight: 1600,
    getBoundingClientRect: () => ({ left: 900, top: 40, width: 400, height: 600 }),
    contains: (hit: unknown): boolean => hit === root,
  }
  const root = { parentElement: scroller, innerText:'没有更多了', querySelectorAll:()=>[] }
  const document = {
    body: {},
    querySelector: (sel: string) =>
      sel === (comments ? '#noteContainer .comments-container' : 'section.note-item') ? root : null,
    querySelectorAll: (sel:string) => sel.includes('captcha')?[{
      getBoundingClientRect:()=>({left:1080,top:390,right:1120,bottom:410,width:40,height:20}),
      closest:()=>null,checkVisibility:()=>state.login,contains:(el:unknown)=>el===root,
    }]:[],
    elementFromPoint: (x: number, y: number) => !state.covered && x === 1100 && y === 400 ? root : null,
  }
  const getComputedStyle = (el: unknown) => ({ overflowY: el === scroller ? 'auto' : 'visible' })
  // 每个 EGO 动作独立启动。CDP 的移动不会更新 page.mouse 用于滚轮的坐标。
  let mouse = [0, 0]
  const wheels: number[][] = []
  const cdp: number[][] = []
  const page = {
    evaluate: (fn: Function, arg: unknown) =>
      runInNewContext('(' + fn + ')(arg)', { URL, document, location, getComputedStyle, arg,innerWidth:1280,innerHeight:800 }),
    cdp: (_: string, p: { x: number; y: number }) => { cdp.push([p.x, p.y]) },
    mouse: {
      move(x: number, y: number) {
        mouse = [x, y]
        state.onHover()
      },
      wheel(_: number, dy: number) {
        wheels.push(mouse)
        if (!state.blocked && document.elementFromPoint(mouse[0], mouse[1]))
          scroller.scrollTop = Math.min(scroller.scrollHeight - scroller.clientHeight, scroller.scrollTop + dy)
      },
    },
  }
  const run = (reviewIdentity=false) => ACTIONS[op](page, { op, expectedNoteId: note, keyword: 'test' },
    { reviewIdentity,human: { profiles: { browse } },pace:async()=>({seconds:8}) })
  return { scroller, location, state, cdp, wheels, run }
}

test('评论私信的滚动只报告位置和提示，无位移不判结束，找不到容器不滚动', async()=>{
  const fixed=fixture(), moved=fixture(), missing=fixture()
  fixed.scroller.scrollTop=1000
  missing.scroller.clientHeight=0
  const [a,b,c]=await Promise.all([fixed.run(true),moved.run(true),missing.run(true)])
  const facts=(v:unknown)=>v as {position:{top:number},hint:string}
  assert.deepEqual(c,{ok:false,code:'scrollRegionMissing'})
  assert.equal(missing.wheels.length,0)
  for(const r of [a,b]) {
    assert.equal(r.ok,true)
    assert.equal('end' in r,false)
    assert.equal(facts(r.after).hint,'没有更多了')
    assert.equal(r.waitMs,8000)
  }
  assert.equal(facts(a.after).position.top,facts(a.before).position.top)
  assert.equal(facts(b.after).position.top,384)
  assert.equal(fixed.wheels.length,1)
})

for (const op of ['scroll_comments', 'scroll_results']) {
  test(op + ' moves the EGO wheel to the CDP endpoint in a fresh action', async () => {
    const f = fixture(op)
    assert.deepEqual(await f.run(), { ok: true, end: false })
    assert.ok(f.cdp.length)
    assert.deepEqual(f.wheels, [[1100, 400]])
    assert.equal(f.scroller.scrollTop, 384)
  })
}

test('a stationary wheel only means end at the bottom and is never retried', async () => {
  const blocked = fixture(), bottom = fixture()
  blocked.state.blocked = true
  bottom.scroller.scrollTop = 1000
  assert.deepEqual(await Promise.all([blocked.run(), bottom.run()]), [
    { ok: false, code: 'scrollBlocked' }, { ok: true, end: true },
  ])
  assert.equal(blocked.wheels.length, 1)
  assert.equal(bottom.wheels.length, 1)
})

test('a hover overlay or a change of note stops the wheel before dispatch', async () => {
  const covered = fixture(), changed = fixture()
  covered.state.onHover = () => { covered.state.covered = true }
  changed.state.onHover = () => { changed.location.pathname = '/explore/' + 'b'.repeat(24) }
  assert.deepEqual(await covered.run(), { ok: false, code: 'scrollRegionChanged' })
  assert.deepEqual(await changed.run(), { ok: false, code: 'noteChanged' })
  assert.deepEqual(covered.wheels, [])
  assert.deepEqual(changed.wheels, [])
})

test('评论滚动忽略隐藏登录容器，可见验证时不移动滚轮',async()=>{
  const f=fixture()
  f.state.login=true
  assert.equal((await f.run(true)).code,'blocked')
  assert.equal(f.wheels.length,0)
})
