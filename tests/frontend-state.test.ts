import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { DeviceEnvironment } from '../apps/web/resources.tsx'
import { registerHooks } from 'node:module'
import { Context, type AppContext } from '../apps/web/ui.tsx'
import { emptyState } from '../packages/core/model.ts'
import { composePolicy } from '../packages/core/policy.ts'
import { metricDisplay, quantity } from '../apps/web/ui.tsx'
import { recoveryLimit, type Device, type Order } from '../packages/core/model.ts'

test('执行详情分别显示互关连续次数、授权上限和历史累计',async t=>{
  const css=registerHooks({load:(url,ctx,next)=>url.endsWith('.css')?{format:'module',shortCircuit:true,source:''}:next(url,ctx)})
  t.after(()=>css.deregister())
  const {Orders}=await import('../apps/web/results.tsx')
  for(const kind of ['dy_mutual','xhs_mutual']){
    const s=emptyState()
    const o={id:'test',protocol:2,project:{id:'p',name:'测试',accounts:[]},task:{id:'task',kind,name:'互关',params:{},version:1,limit:10},
      account:{platform:kind==='dy_mutual'?'抖音':'小红书',account:'self',profile:'p'},start:s.now,deadline:s.now+90000,
      status:'recovering',recoveries:6,recoveryStreak:0,write:true,stats:{followed:2,sent:1},
      attempts:[{id:'round',start:s.now,deviceId:'pc',status:'failed',logs:[],manual:{phase:'failed',agent:'DSH',number:7}}]} as unknown as Order
    s.orders.push(o)
    s.projects.push(o.project)
    o.policy=composePolicy(s,o.task,true)
    const value={s,route:{id:o.id},projectId:''} as unknown as AppContext
    const render=()=>renderToStaticMarkup(createElement(Context.Provider,{value},createElement(Orders)))
    assert.match(render(),/连续无成果自动续领 0 \/ 3 次 · 累计 6 次/)
    o.recoveryStreak=2
    o.policy.limits.maxRecoveries=2
    assert.match(render(),/连续无成果自动续领 2 \/ 2 次 · 累计 6 次/)
  }
})

test('历史只读单保留已读作品计数，实发按确认发送，互关按主页与关注分别计量', () => {
  for (const kind of ['dy_comment','xhs_leads','dy_comment_dm','xhs_comment_dm','xhs_mutual','dy_mutual']) {
    const o={task:{kind},write:false,stats:{read:5,sent:2,followed:3}} as unknown as Order
    const mutual=kind.endsWith('_mutual')
    assert.equal(quantity(o),5)
    assert.deepEqual(metricDisplay(o),{label:mutual?'已读主页':'已读作品',unit:'个'})
    o.write=true
    assert.equal(quantity(o),mutual?3:2)
    assert.deepEqual(metricDisplay(o),{label:mutual?'新增关注':kind.endsWith('_dm')?'成功私信':'成功留言',unit:mutual?'人':'条'})
  }
  assert.equal(recoveryLimit({}),3)
  for(const maxRecoveries of [0,1,2]) assert.equal(recoveryLimit({policy:{limits:{maxRecoveries}}} as Order),maxRecoveries)
})

test('设备可选服务不误报，授权、断开、失效和工作目录异常保持可见',()=>{
  const device={env:{Hermes:'仅收单，未调用','模型接口':'未调用','招投标研判':'未开启','WorkBuddy 接单':'未接入',
    'Ego Browser':'未检测到 Profile',授权:'未授权',本机:'连接已断开',登录:'已过期',工作根目录:'不可用，请检查目录和权限',
    'DSH 自动调用':'默认模型不可用',账号:'执行时核对'}} as unknown as Device
  const html=renderToStaticMarkup(createElement(DeviceEnvironment,{device}))
  const [visible,optional]=html.split('<details>')
  assert.equal(visible.match(/class="warn"/g)?.length,6)
  assert.match(optional,/仅收单，未调用/)
  assert.match(optional,/可选功能（4）/)
  assert.doesNotMatch(optional,/class="warn"/)
})

test('客户端区分授权窗口、执行阶段、待核实与历史，进度只展示一次轮次',()=>{
  const view=runInNewContext(readFileSync('apps/client/ui.js','utf8')+'\n;({inboxState,progressText})',{
    document:{getElementById:()=>({}),querySelectorAll:()=>[]},
    window:{beacon:()=>new Promise(()=>{})},setInterval:()=>{},
  })
  const base={name:'测试',workspace:{orderId:'a'},protocol:2,guides:{},round:2,start:1,deadline:Date.now()+60000,
    available:true,goal:{completed:2,remaining:3,target:5}}
  const state=(changes:object)=>view.inboxState({...base,...changes})
  assert.equal(state({}).claimable,true)
  assert.equal(state({available:false}).claimable,false)
  assert.equal(state({start:Date.now()+1000}).claimable,false)
  assert.equal(state({manual:{phase:'running'}}).claimable,false)
  for(const row of [{deadline:1},{manual:{phase:'finished',orderStatus:'done'}},{protocol:undefined}]){
    assert.equal(state(row).archive,true)
    assert.equal(state(row).claimable,false)
  }
  const manual={phase:'failed',orderStatus:'review',stats:{sent:2,invitations:1,pendingQuota:1,unresolved:1}}
  assert.equal(state({manual}).text,'待核实')
  assert.equal(state({manual}).archive,false)
  assert.match(state({manual:{...manual,stats:{uncertain:1}}}).text,/提交待核对.*请勿重复提交/)
  const progress=view.progressText({...base,manual})
  assert.equal(progress.match(/第 2 轮/g)?.length,1)
  assert.match(progress,/已发送 2.*待处置首信 1.*未决占用 1/)
  assert.doesNotMatch(progress,/sent|invitations|pendingQuota|undefined|NaN/)
  assert.equal(state({manual:{phase:'finished',orderStatus:'waiting'},nextAttempt:'next'}).claimable,true)
})

test('达成率计算区分已确认与待核占位，无定额外部招投标单不产生 NaN', async (t) => {
  const css = registerHooks({ load: (url, ctx, next) => (url.endsWith('.css') ? { format: 'module', shortCircuit: true, source: '' } : next(url, ctx)) })
  t.after(() => css.deregister())
  const { orderAttainment, summarizeAttainment } = await import('../apps/web/attainment.tsx')
  const { Today } = await import('../apps/web/calendar.tsx')
  const { Overview } = await import('../apps/web/overview.tsx')

  const base = emptyState()
  const o1 = {
    id: 'o1', protocol: 2, project: { id: 'p1', name: '木兰设计', accounts: [] },
    task: { id: 't1', kind: 'dy_mutual', name: '抖音私信互关', mode: 'dsh', params: {}, version: 1, limit: 50 },
    account: { platform: '抖音', account: 'mulan', profile: 'P-05' },
    start: base.now, deadline: base.now + 3600000, minutes: 60, deviceId: 'd1',
    status: 'running', write: true, step: 1, attempts: [], stats: { followed: 38, pendingQuota: 2 },
  } as unknown as Order
  const o2 = {
    ...o1, id: 'o2', status: 'done', stats: { followed: 50 },
  } as unknown as Order
  const ext = {
    id: 'o3', protocol: 2, project: { id: 'p2', name: '智联智造', accounts: [] },
    task: { id: 't2', kind: 'tender_research', name: '招投标线索收集', mode: 'external', params: {}, version: 1, limit: 0 },
    account: { platform: '公开公告', account: 'ext', profile: '' },
    start: base.now, deadline: base.now + 3600000, minutes: 60, deviceId: 'd1',
    status: 'running', write: false, step: 0, attempts: [], stats: { read: 6 },
  } as unknown as Order

  const a1 = orderAttainment(o1)
  assert.equal(a1.completed, 38)
  assert.equal(a1.held, 2)
  assert.equal(a1.remaining, 12)
  assert.equal(a1.pct, 76)
  assert.equal(a1.heldPct, 4)
  assert.equal(a1.met, false)
  assert.equal(a1.tier, 'running')

  const a2 = orderAttainment(o2)
  assert.equal(a2.pct, 100)
  assert.equal(a2.met, true)
  assert.equal(a2.tier, 'done')

  const a3 = orderAttainment(ext)
  assert.equal(a3.unlimited, true)
  assert.equal(Number.isNaN(a3.pct), false)

  const historical = { ...o2, write:false, stats:{read:50} }
  assert.deepEqual(summarizeAttainment([o1, historical]), summarizeAttainment([o1]))
  const sum = summarizeAttainment([o1, o2, ext])
  assert.equal(sum.totalMetrics, 3)
  assert.equal(sum.metCount, 1)
  assert.equal(sum.sumDone, 88)
  assert.equal(sum.sumTarget, 100)
  assert.equal(sum.sumHeld, 2)
  assert.equal(sum.weightedPct, 88)

  base.projects.push(o1.project, ext.project)
  base.orders.push(o1, o2, ext)
  const ctx = {
    s: { ...base, publicDebug: true },
    problem: '',
    busy: false,
    projectId: '',
    route: { page: 'today' as const },
    scope: () => {},
    edit: () => {},
    notify: () => {},
    command: async () => null,
    refresh: () => {},
  } as unknown as AppContext
  const todayHtml = renderToStaticMarkup(createElement(Context.Provider, { value: ctx }, createElement(Today)))
  assert.match(todayHtml, /今日账号指标达成看板/)
  assert.match(todayHtml, /抖音私信互关/)
  assert.match(todayHtml, /76%/)
  assert.match(todayHtml, /待核 2/)

  const ovHtml = renderToStaticMarkup(createElement(Context.Provider, { value: ctx }, createElement(Overview)))
  assert.match(ovHtml, /今日综合达成率/)
  assert.match(ovHtml, /88%/)
  assert.match(ovHtml, /今日指标达成分布/)
  assert.match(ovHtml, /项目指标达成一览/)
})
