import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import 'tsx'
import { registerHooks } from 'node:module'
import type { AppContext } from '../apps/web/ui.tsx'
import { emptyState } from '../packages/core/model.ts'
import { composePolicy } from '../packages/core/policy.ts'
import { recoveryLimit, type Device, type Order } from '../packages/core/model.ts'

// 直接用 node --test 运行时，等 tsx 注册后再加载前端组件。
const { Context, metricDisplay, quantity } = await import('../apps/web/ui.tsx')
const { DeviceEnvironment } = await import('../apps/web/resources.tsx')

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

function goalScene() {
  const s: AppContext['s'] = { ...emptyState(), now: Date.parse('2027-01-08T10:00:00+08:00'), publicDebug: false }
  const accounts = ['alice', 'bob'].map((account) => ({
    account,
    profile: account,
    platform: '抖音' as const,
    deviceId: 'pc',
  }))
  const project = {
    id: 'proj',
    name: '示例项目',
    accounts,
    description: '',
    audience: '',
    keywords: [],
    purpose: 'acquisition' as const,
  }
  const task = {
    id: 'active',
    projectId: project.id,
    kind: 'dy_mutual',
    name: '长期互关',
    version: 3,
    limit: 10,
    mode: 'dsh',
    bot: 'default',
    params: {},
    nodes: [],
    accountIds: ['alice', 'bob'],
    daily: {
      enabled: true,
      schedule: 'daily',
      accountTargets: accounts.map(({ account }) => ({ account, channel: 'primary', target: 10 })),
    },
  } as Order['task']
  s.projects.push(project)
  s.tasks.push(task)
  function order(id: string, completed: number, index = 0) {
    return {
      id,
      task: { ...task, daily: undefined },
      project,
      account: accounts[index],
      created: s.now,
      start: s.now,
      minutes: 60,
      deadline: s.now + 3600000,
      deviceId: 'pc',
      attempts: [],
      status: 'done',
      write: true,
      stats: { followed: completed },
    } as unknown as Order
  }
  function render(element: React.ReactElement, tab?: string, id?: string) {
    const ctx = { s, route: { page: 'tasks', tab, id }, projectId: '', busy: false, problem: '' } as AppContext
    return renderToStaticMarkup(createElement(Context.Provider, { value: ctx }, element))
  }
  return { s, project, task, order, render }
}

test('首页看板隐藏原始账号 ID、Profile 编号和执行单号，默认按项目分组并展示中文账号名与停因提醒', async (t) => {
  const css = registerHooks({
    load: (url, ctx, next) => url.endsWith('.css') ? { format: 'module', shortCircuit: true, source: '' } : next(url, ctx),
  })
  t.after(() => css.deregister())
  const { Today, Schedule } = await import('../apps/web/calendar.tsx')
  const { s, project, task, order, render } = goalScene()
  const dy = 'MS4wLjABAAAAd2DS0DHb_bYTpF4ucmdfrPLZGz1f5kyPojsJTBKBvz8'
  const xhs = '6354e6fe000000001901f931'
  const profileNames = { 'Profile 3': '路永泰护栏', 'Profile 1': '八闽', 'Profile 11': '易工企业号' }
  s.devices.push({
    id: 'pc', name: '工作站', lastSeen: s.now, profiles: Object.keys(profileNames), profileNames,
    os: 'win32', version: 'test', paused: false, group: '', autoUpdate: false, component: '', env: {}, bots: [],
  })
  s.tasks = []
  project.accounts = []
  const running = order('abcde123-4567-4321-8777-123456789abc', 8)
  running.account = { platform: '抖音', account: dy, profile: 'Profile 3', deviceId: 'pc' }
  running.status = 'running'
  running.task.name = '示例项目 · 路永泰护栏 抖音私信互关 · 每日'
  running.message = 'follow · confirmed · 已核实目标主页'
  const done = order('2345abcd-4567-4321-8777-123456789abc', 10)
  done.account = { platform: '小红书', account: xhs, profile: 'Profile 1' }
  done.task = { ...task, kind: 'xhs_leads', name: '示例项目 - 小红书评论区留言 · 工作日' }
  done.message = '已完成 · Profile 1 · ' + xhs + ' · ID 2345abcd'
  done.stats = { sent: 10 }
  const stopped = order('deadbeef-4567-4321-8777-123456789abc', 4)
  stopped.project = { ...project, id: 'other', name: '易工企业号' }
  stopped.account = { platform: '抖音', account: 'MS4wLjABAAAAanother', profile: 'Profile 11', deviceId: 'pc' }
  stopped.task.name = '易工企业号 · 易工企业号 抖音私信互关 · 每天'
  stopped.status = 'stopped'
  stopped.stopReason = 'followRollback'
  stopped.stats.unresolved = 1
  stopped.message = '强制停止 · 当前账号连续 3 次关注操作出现回退，本单累计 3 次'
  const at = Date.parse('2027-01-08T17:24:00+08:00')
  stopped.attempts.push({ id: 'one', status: 'stopped', start: s.now, deviceId: 'pc', logs: [{ at, step: 0, message: stopped.message }] })
  s.now = at
  s.orders.push(running, done, stopped)
  const html = render(createElement(Today))
  assert.match(html, /需关注提醒.*易工企业号.*关注回退.*17:24 连续 3 次关注回退停单 · 含 1 条未决/)
  assert.ok(html.includes('title="' + stopped.message + '"'))
  assert.ok(html.includes('href="#orders/' + stopped.id + '"'))
  assert.match(html, /aria-pressed="true">按项目.*project-group-row.*易工企业号.*project-group-row.*路永泰护栏.*八闽/)
  assert.match(html, /10:00 已核实目标主页/)
  assert.match(html, /展开时间轴/)
  assert.doesNotMatch(html, /选中指标详情|最新线索|待人工|class="tracks"|易工企业号 · 易工企业号/)
  for (const page of [html, render(createElement(Schedule))]) {
    assert.doesNotMatch(page, /MS4w|6354e6fe|Profile (3|1|11)|ID (abcde123|2345abcd|deadbeef)/)
    assert.doesNotMatch(page.replace(/href="[^"]*"/g, ''), /abcde123|2345abcd|deadbeef/)
    assert.match(page, /抖音私信互关/)
    assert.match(page, /小红书评论区留言/)
  }
  s.orders.pop()
  assert.doesNotMatch(render(createElement(Today)), /attention-strip|需关注提醒/)
})

test('看板账号优先取绑定设备，缺失时隐藏机器标识，清理任务名保留业务语义', async () => {
  const { humanAccountName, cleanTaskTitle } = await import('../apps/web/bindings.ts')
  const devices = ['八闽', '太极'].map((name, i) =>
    ({ id: String(i), profileNames: { 'Profile 1': name } } as unknown as Device))
  const account = { platform: '抖音' as const, account: 'private', profile: 'Profile 1', deviceId: '1' }
  assert.equal(humanAccountName(devices, account), '太极')
  assert.equal(humanAccountName(devices, { ...account, deviceId: 'missing' }), '八闽')
  assert.equal(humanAccountName([], { ...account, platform: '公开公告' }), '招投标研判')
  for (const profile of ['', 'Profile 1', 'MS4wLjABAAAAx', '6354e6fe000000001901f931'])
    assert.equal(humanAccountName([], { ...account, profile }), '未命名账号')
  assert.equal(humanAccountName([], { ...account, profile: 'alice' }), 'alice')
  assert.equal(cleanTaskTitle('获客 - 获客 · 易工企业号 抖音私信互关 · 每日', '获客', '易工企业号'), '抖音私信互关')
  assert.equal(cleanTaskTitle('获客 易工企业号 抖音私信互关 · 工作日', '获客'), '易工企业号 抖音私信互关')
  assert.equal(cleanTaskTitle('太极 · 抖音 · 每天', '太极'), '太极 · 抖音')
  assert.equal(cleanTaskTitle('临时任务', '临时任务'), '临时任务')
})

test('现场优先采用最新原单，归档时退回记录，未达标失败可补量且需关注', async () => {
  const { metricRows } = await import('../apps/web/goal-data.ts')
  const { rowInsight } = await import('../apps/web/attainment.tsx')
  const { syncDailyGoals } = await import('../packages/core/task-governance.ts')
  const { resultOf } = await import('../packages/core/daily-goals.ts')
  const { s, order } = goalScene()
  const [goal] = syncDailyGoals(s, s.now)
  const insight = () => rowInsight(s, metricRows(s, goal.day)[0])
  assert.equal(insight().headline, '尚未派单')
  const first = order('first', 2)
  const second = order('second', 0)
  second.start += 7200000
  second.deadline += 7200000
  second.created = second.start
  second.status = 'failed'
  s.orders = [second, first]
  s.archivedResults = [{ ...resultOf(first), id: 'archive', start: second.start + 60000, created: second.start + 60000 }]
  const result = insight()
  assert.equal(result.latestOrder, second)
  assert.equal(result.windowText, '10:00–13:00')
  assert.equal(result.row.dispatch?.status, '可补余量')
  assert.equal(result.row.blocked, false)
  assert.equal(result.abnormal, true)
  second.status = 'stopped'
  second.stats.followed = 6
  assert.equal(insight().abnormal, false)
  second.stats.followed = 0
  s.archivedResults = [resultOf(first), resultOf(second)]
  s.orders = []
  assert.equal(insight().latestOrder, undefined)
  assert.equal(insight().latestRecord?.id, second.id)
  assert.equal(insight().abnormal, true)
})

test('执行单停因显示中文，未知原因和悬停提示不暴露原始代码', async (t) => {
  const css = registerHooks({
    load: (url, ctx, next) => url.endsWith('.css') ? { format: 'module', shortCircuit: true, source: '' } : next(url, ctx),
  })
  t.after(() => css.deregister())
  const { Orders } = await import('../apps/web/results.tsx')
  const { s, order, render } = goalScene()
  const reasons = {
    platform: '平台限制', login: '登录失效', captcha: '安全验证', workspace: '空间异常', identity: '身份不符',
    takeover: '人工接管', user: '人工停止', greetingLimit: '打招呼已达上限', followRollback: '关注回退',
    unknownReason: '其他停因',
  }
  for (const [stopReason, label] of Object.entries(reasons)) {
    s.orders = [{ ...order('stopped', 0), status: 'stopped', stopReason }]
    const html = render(createElement(Orders))
    assert.ok(html.includes('<span class="plat-chip">' + label + '</span>'), stopReason)
    assert.ok(!html.includes('title="' + stopReason + '"'), stopReason)
  }
  s.orders = [order('legacy', 1)]
  assert.doesNotMatch(render(createElement(Orders)), /其他停因/)
})

test('单批超额显示 110% / 150%，进度条独立截断，120% 与 80% 的缺口和超额分别统计', async () => {
  const { orderAttainment, summarizeAttainment, AttainmentBar, CompletionReadout } = await import(
    '../apps/web/attainment.tsx'
  )
  const { summarize } = await import('../apps/web/overview-data.ts')
  const { Overview } = await import('../apps/web/overview.tsx')
  const { s, order, render } = goalScene()
  for (const n of [11, 15]) {
    const o = order('over', n)
    o.stats.pendingQuota = 1
    const a = orderAttainment(o)
    assert.deepEqual([a.pct, a.barPct, a.heldPct, a.remaining, a.excess], [n * 10, 100, 0, 0, n - 10])
    assert.match(render(createElement(AttainmentBar, { o })), new RegExp(n * 10 + '%'))
    assert.match(render(createElement(CompletionReadout, { o })), /✓ 已达标.*超 \+.*待核 1/)
  }
  s.orders.push(order('excess', 12), order('gap', 8, 1))
  for (const sum of [summarizeAttainment(s.orders), summarize(s).current, summarize(s).rows[0].today]) {
    assert.deepEqual(
      [sum.sumTarget, sum.sumDone, sum.sumExcess, sum.sumGap, sum.metCount, sum.totalMetrics],
      [20, 20, 2, 2, 1, 2],
    )
  }
  const html = render(createElement(Overview))
  assert.match(html, /缺口 2/)
  assert.match(html, /超 \+2/)
  assert.doesNotMatch(html, /无缺口|全部达标/)
})

test('日指标归并主单、补量和归档成果，区分未派账号、临时单与未授权旧单，跨日按业务日统计', async () => {
  const { metricRows } = await import('../apps/web/goal-data.ts')
  const { summarize } = await import('../apps/web/overview-data.ts')
  const { Today } = await import('../apps/web/calendar.tsx')
  const { syncDailyGoals } = await import('../packages/core/task-governance.ts')
  const { dayKey, resultOf } = await import('../packages/core/daily-goals.ts')
  const { s, order, render } = goalScene()
  const date = dayKey(s.now)
  assert.deepEqual(
    metricRows(s, date).map((r) => r.progress.target),
    [10, 10],
  )
  assert.equal(s.dailyGoals, undefined)
  const [goal] = syncDailyGoals(s, s.now)
  goal.target = 12
  const main = order('main', 6),
    extra = order('extra', 3),
    temp = order('temp', 7)
  main.dailyGoalId = goal.id
  extra.dailyLimited = true
  extra.dailyGoalId = goal.id
  temp.task.id = 'once'
  temp.task.name = '临时任务'
  s.orders.push(main, extra, temp, { ...extra, id: 'missing', write: false, stats: { read: 100 } })
  const [row, empty, once] = metricRows(s, date)
  assert.deepEqual(
    row.records.map((r) => r.id),
    ['main', 'extra'],
  )
  assert.deepEqual([row.progress.completed, row.progress.target, empty.progress.completed, once.id], [9, 12, 0, 'temp'])
  const html = render(createElement(Today))
  assert.match(html, /含 2 单/)
  assert.match(html, /0 \/ 10.*0%.*待派单/)
  assert.match(html, /手动派单/)
  assert.match(html, /补余量/)
  assert.match(html, /未纳入日指标的执行单 · 1 单.*临时任务/)
  s.orders.shift()
  s.archivedResults = [resultOf(main), { ...resultOf(main), id: 'missing2', write: false }]
  const summary = summarize(s)
  assert.deepEqual([summary.current.orders, summary.current.sumDone, summary.current.sumTarget], [3, 16, 32])
  assert.equal(metricRows(s, date)[0].progress.completed, 9)
  s.now += 86400000
  assert.equal(summarize(s).history.at(-2)?.sumDone, 16)
  assert.equal(summarize(s).current.sumDone, 0)
  assert.equal(metricRows(s, date).length, 3)
})

test('近七日达成率纵轴扩至 150%，100% 达标线位于图高三分之一处', async () => {
  const { Trend } = await import('../apps/web/trend.tsx')
  const { summarize } = await import('../apps/web/overview-data.ts')
  const { s, task, order, render } = goalScene()
  task.daily!.accountTargets.pop()
  s.orders.push(order('over', 15))
  const { history } = summarize(s)
  const html = render(createElement(Trend, { history }))
  assert.match(html, /trend-axis" style="bottom:100%"><span>150%/)
  assert.match(html, /trend-target-line" style="top:33\.33[0-9]+%".*100% 达标线/)
})

test('补余量按确认时的模板、渠道、快照版本和可分配数提交，在途和未决操作前置禁用', async () => {
  const { defaultDispatchMinutes, supplementRequest, supplementOptions } = await import('../apps/web/supplement.tsx')
  assert.equal(defaultDispatchMinutes('dy_mutual'), 420)
  assert.equal(defaultDispatchMinutes('xhs_mutual'), 360)
  assert.equal(defaultDispatchMinutes('dy_comment'), 180)
  assert.equal(defaultDispatchMinutes('xhs_leads'), 180)
  for (const kind of ['dy_leads', 'dy_comment_dm', 'xhs_comment_dm', 'chat', 'screen'] as const)
    assert.equal(defaultDispatchMinutes(kind), 60)
  const { metricRows } = await import('../apps/web/goal-data.ts')
  const { syncDailyGoals } = await import('../packages/core/task-governance.ts')
  const { s, task, order } = goalScene()
  const [goal] = syncDailyGoals(s, s.now)
  const o = order('main', 7)
  s.orders.push(o)
  const current = () => metricRows(s)[0]
  assert.equal(supplementOptions(s, current())?.cap, 3)
  assert.deepEqual(supplementRequest(current(), task, 3), {
    op: 'runLimited',
    taskId: task.id,
    taskVersion: 3,
    account: 'alice',
    channel: 'primary',
    dailyGoalId: goal.id,
    dailyGoalRevision: 1,
    expectedDeviceId: 'pc',
    expectedProfile: 'alice',
    expectedAllocatable: 3,
    limit: 3,
    minutes: 420,
    write: true,
  })
  assert.equal(supplementRequest(current(), task, 3, 240).minutes, 240)
  for (const status of ['queued', 'paused', 'review', 'recovering', 'waiting'] as const) {
    o.status = status
    const row = current()
    assert.equal(row.blocked, status === 'review' || status === 'paused')
    assert.equal(row.dispatch?.blockedBy, o.id)
    assert.equal(row.dispatch?.reason, { queued: '已派单待领', paused: '原单已暂停', review: '原单未决待核', recovering: '执行中', waiting: '已派单待领' }[status])
  }
  o.status = 'done'
  o.stats.uncertain = 1
  assert.match(supplementOptions(s, current())!.reason, /待核/)
  o.stats.uncertain = 0
  o.dyPending = '不公开的作品号'
  const { publicContacts } = await import('../apps/server/contact-view.ts')
  const view = { ...publicContacts(s), publicDebug: true }
  assert.equal(view.orders[0].dyPending, undefined)
  assert.equal(supplementOptions(view, metricRows(view)[0])?.blockedBy, o.id)
  task.archived = true
  assert.equal(supplementOptions(s, current()), undefined)
})

test('活跃模板、派单与计划默认隐藏归档任务，整理页提供建议主模板、孤立单和批量归并入口', async (t) => {
  const raw = registerHooks({
    load: (url, ctx, next) =>
      url.endsWith('?raw') || url.endsWith('.css')
        ? { format: 'module', shortCircuit: true, source: 'export default ""' }
        : next(url, ctx),
  })
  Object.assign(globalThis, { BEACON_DY_ACTIONS: [] })
  t.after(() => {
    raw.deregister()
    Reflect.deleteProperty(globalThis, 'BEACON_DY_ACTIONS')
  })
  const { Tasks, Projects, TaskForm } = await import('../apps/web/business.tsx')
  const { RunForm } = await import('../apps/web/calendar.tsx')
  const { s, task, order, render } = goalScene()
  task.name = '长期互关 · 0108'
  s.tasks.push(
    { ...task, id: 'copy', name: '长期互关 · 0107', daily: undefined },
    { ...task, id: 'test', name: '历史测试', params: { criteria: '不同' }, daily: undefined },
    { ...task, id: 'archived', name: '隐藏旧模板', archived: true },
  )
  const active = render(createElement(Tasks))
  assert.match(active, /活跃模板.*已归档（1）.*存量任务整理.*模板目录/)
  assert.doesNotMatch(active, /隐藏旧模板/)
  const old = order('old', 2)
  old.task.id = 'archived'
  old.protocol = 2
  old.status = 'review'
  old.stats.invitations = 1
  old.dailyLimited = true
  old.dailyKind = 'initial'
  s.orders.push(old)
  const archived = render(createElement(Tasks), 'archived')
  assert.match(archived, /隐藏旧模板.*已归档 · 日指标已停止 · 历史未决 1 单.*恢复模板/)
  assert.doesNotMatch(archived, /每天/)
  const { Orders } = await import('../apps/web/results.tsx')
  const detail = render(createElement(Orders), '', old.id)
  assert.match(detail, /日指标首单.*disabled="">新建执行单.*模板已归档/)
  assert.doesNotMatch(detail, />恢复原单<|>重派</)
  s.orders.pop()
  const organize = render(createElement(Tasks), 'organize')
  assert.match(organize, /待核定.*长期互关 · 0108（建议）.*去掉日期后缀.*归并并归档副本/)
  assert.match(organize, /一次性任务（1）.*历史测试/)
  s.orders.push({ ...order('yesterday', 100), start: s.now - 86400000 })
  const projects = render(createElement(Projects))
  assert.match(projects, /proj-rail-pct[^>]*>0%.*今日账号指标 · 0%/)
  assert.doesNotMatch(projects, /隐藏旧模板/)
  const editor = render(createElement(TaskForm, { editor: { type: 'task', id: task.id }, close: () => {} }))
  assert.match(editor, /每日指标追踪.*alice 每日目标.*bob 每日目标/)
  for (const type of ['order', 'plan'] as const) {
    const form = render(
      createElement(RunForm, { editor: { type, taskId: task.id, accountIds: ['alice'] }, close: () => {} }),
    )
    assert.doesNotMatch(form, /隐藏旧模板/)
    if (type === 'order') assert.match(form, /日指标不会覆盖单批上限.*今日目标 10.*已确认 0.*单批上限 10/)
  }
})

test('派单表单跨行、绑定、目标修订、可派状态变化时换键，撤销指标时卸载', async () => {
  const { dispatchKey } = await import('../apps/web/supplement.tsx')
  const { metricRows } = await import('../apps/web/goal-data.ts')
  const { syncDailyGoals } = await import('../packages/core/task-governance.ts')
  const { s, task, project, order } = goalScene()
  const [goal] = syncDailyGoals(s, s.now)
  const key = (index = 0) => {
    const row = metricRows(s)[index]
    return row.dispatch && dispatchKey(row, row.dispatch)
  }
  const original = key()
  assert.ok(original)
  s.now += 5000
  assert.equal(key(), original)
  assert.notEqual(key(1), original)
  const binding = project.accounts[0]
  for (const field of ['profile', 'deviceId'] as const) {
    const saved = binding[field]
    binding[field] = 'changed'
    assert.notEqual(key(), original)
    binding[field] = saved
  }
  goal.revision++
  assert.notEqual(key(), original)
  goal.revision--
  s.orders.push({ ...order('busy', 0), status: 'queued' })
  assert.notEqual(key(), original)
  task.archived = true
  assert.equal(key(), undefined)
})

test('执行窗口按北京时间显示完整日期，午夜切日，快捷截止至少保留十分钟', async () => {
  const { dispatchWindow } = await import('../apps/web/supplement.tsx')
  const at = Date.parse('2027-01-08T23:00:00+08:00')
  assert.deepEqual(dispatchWindow(at, 420), {
    start: '2027-01-08 23:00', end: '2027-01-09 06:00', overnight: true, untilTonight: 59,
  })
  assert.equal(dispatchWindow(at, 60).overnight, true)
  assert.equal(dispatchWindow(at, 59).overnight, false)
  const seconds = at + 15000
  assert.equal(dispatchWindow(seconds, dispatchWindow(seconds, 60).untilTonight).end, '2027-01-08 23:59')
  assert.equal(dispatchWindow(at + 49*60000, 10).untilTonight, 10)
  assert.ok(dispatchWindow(at + 50*60000, 10).untilTonight < 10)
})

test('今日看板区分待派、零成果可补、续领、跨日和缺失原单，普通派单冲突须独立确认', async () => {
  const { Today, RunForm } = await import('../apps/web/calendar.tsx')
  const { metricRows } = await import('../apps/web/goal-data.ts')
  const { syncDailyGoals } = await import('../packages/core/task-governance.ts')
  const { dayKey, resultOf } = await import('../packages/core/daily-goals.ts')
  const { s, task, order, render } = goalScene()
  const [goal] = syncDailyGoals(s, s.now)
  const row = () => metricRows(s, goal.day)[0]
  const regular = () => render(createElement(RunForm, { editor: { type:'order', taskId:task.id, accountIds:['alice'] }, close() {} }))
  assert.equal(row().dispatch?.status, '待派单')
  assert.doesNotMatch(regular(), /我确认额外派单/)
  const o = order('original', 0)
  s.orders.push(o)
  o.status = 'failed'
  assert.deepEqual([row().dispatch?.status, row().blocked], ['可补余量', false])
  const html = render(createElement(Today))
  assert.match(html, /已派 1 \/ 2 项日指标.*待派单 \(1\).*可补量 \(1\)/)
  o.stats.followed = 1
  assert.match(regular(), /我确认额外派单/)
  o.stats.followed = 0
  o.status = 'waiting'
  assert.match(regular(), /已派单待领.*我确认额外派单/)
  o.attempts = [{ manual: { nextAttempt: 'next' }, status:'done', logs:[] } as unknown as Order['attempts'][number]]
  assert.equal(row().dispatch?.status, '可续领原单')
  o.status = 'running'
  o.businessDay = dayKey(s.now - 86400000)
  assert.equal(row().dispatch?.status, '跨日执行中')
  assert.match(render(createElement(Today)), /href="#orders\/original">查看原单/)
  o.status = 'review'
  assert.equal(row().dispatch?.status, '历史未决待核')
  s.archivedResults = [resultOf(o)]
  s.orders = []
  assert.match(render(createElement(Today)), /历史未决待核.*无原单详情/)
  assert.ok(row().blocked)
})

test('小红书互关展示实际打招呼余量和待核，目标不裁剪，过日、达限、占满均阻止',async()=>{
  const { metricRows } = await import('../apps/web/goal-data.ts')
  const { syncDailyGoals } = await import('../packages/core/task-governance.ts')
  const { greetingBudgetForAccount } = await import('../packages/core/mutual.ts')
  const { Today } = await import('../apps/web/calendar.tsx')
  const { s,task,render } = goalScene()
  task.kind='xhs_mutual'
  s.projects[0].accounts.forEach(a=>a.platform='小红书')
  syncDailyGoals(s,s.now)
  const row=()=>metricRows(s)[0]
  assert.ok(row().blocked)
  s.greetingBudgets={alice:greetingBudgetForAccount(s,'alice',s.now-86400000)}
  assert.match(row().dispatch!.reason,/待核实/)
  const budget=s.greetingBudgets.alice={...greetingBudgetForAccount(s,'alice',s.now),held:2,pending:1,confirmed:6,remaining:1}
  assert.deepEqual([row().blocked,row().dispatch?.cap],[false,10])
  assert.match(render(createElement(Today)),/打招呼剩余 1 · 待核 3/)
  budget.remaining=0
  assert.ok(row().blocked)
  budget.reached=true
  assert.match(render(createElement(Today)),/今日额度用尽.*已达限/)
})

test('每日配置仅提交所选账号和抖音允许的渠道，切换目标不改变单批上限', async () => {
  const { DailyFields, dailySelection } = await import('../apps/web/daily-settings.tsx')
  const { project, render, task } = goalScene()
  const daily = {
    ...task.daily!,
    accountTargets: [
      { account: 'alice', channel: 'comment' as const, target: 15 },
      { account: 'alice', channel: 'dm' as const, target: 5 },
      { account: 'bob', channel: 'dm' as const, target: 6 },
    ],
  }
  const html = render(
    createElement(DailyFields, {
      accounts: project.accounts,
      daily,
      kind: 'dy_comment',
      channels: 'comment_dm',
      change: () => {},
    }),
  )
  assert.match(html, /每日指标追踪.*工作日.*alice 留言目标.*alice 私信目标.*bob 私信目标/)
  assert.deepEqual(dailySelection(daily, [project.accounts[0]], 'dy_comment', 'dm')?.accountTargets, [
    daily.accountTargets[1],
  ])
  assert.equal(task.limit, 10)
})

test('小红书按今日打招呼余量进一步限额，跨日缓存和仅未决占满时均禁止确认', async () => {
  const { supplementOptions } = await import('../apps/web/supplement.tsx')
  const { metricRows } = await import('../apps/web/goal-data.ts')
  const { syncDailyGoals } = await import('../packages/core/task-governance.ts')
  const { greetingBudgetForAccount } = await import('../packages/core/mutual.ts')
  const { s, task } = goalScene()
  task.kind = 'xhs_comment_dm'
  s.projects[0].accounts.forEach((a) => (a.platform = '小红书'))
  syncDailyGoals(s, s.now)
  const row = metricRows(s)[0]
  const options = () => supplementOptions(s, row)!
  assert.match(options().reason, /余量待核实/)
  const budget = greetingBudgetForAccount(s, 'alice', s.now)
  s.greetingBudgets = { alice: { ...budget, remaining: 3, confirmed: 7 } }
  assert.deepEqual([options().reason, options().cap], ['', 3])
  Object.assign(s.greetingBudgets.alice, { remaining: 0, pending: 3 })
  assert.match(options().reason, /占用/)
  assert.equal(options().budget?.reached, false)
  s.greetingBudgets.alice = greetingBudgetForAccount(s, 'alice', s.now - 86400000)
  assert.match(options().reason, /余量待核实/)
})
