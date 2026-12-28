import { reportTask } from '../packages/core/task-protocol.ts'
import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { claim, command, manualClaim, report, tick } from '../packages/core/domain.ts'
import { emptyTender, tradeSite, type Notice } from '../packages/core/tenders.ts'
import { openStore } from '../apps/server/store.ts'
import { makeServer } from '../apps/server/api.ts'
import { scanNext } from '../apps/server/tender-scan.ts'
import { dshAnswer } from '../apps/client/dsh.ts'
import { researchNotices, reviewGoal } from '../packages/runtime/tender-research.ts'
import { Agent, defaults } from '../apps/client/agent.ts'

const version = '1.0.25-wintest', deviceId = 'pc', model = 'example/model'
const notice: Notice = { kind: 'notice', title: '校园设备采购公告', region: '广东', published: '2026-12-16',
  url: tradeSite + '/information/deal/html/a/440000/0201/20261216/sample.html' }
const award: Notice = { ...notice, kind: 'award', title: '校园设备中标结果公告', url: notice.url.replace('0201/', '0202/') }
const unrelated: Notice = { ...notice, kind: 'candidate', url: notice.url.replace('sample', 'candidate') }
const sample = (rows: Notice[]) => async () => ({ rows, scanned: rows.length, hasMore: false })
const signal = new AbortController().signal

function setup(t: TestContext) {
  const folder = mkdtempSync(join(tmpdir(), 'beacon-tender-test-'))
  const db = openStore(folder, true)
  t.after(() => { db.close(); rmSync(folder, { recursive: true, force: true }) })
  const { projectId, taskId } = db.tx(({ state: s }) => {
    command(s, { op: 'project', project: { purpose: 'acquisition', name: '隔离学校', description: '教室设备',
      audience: '学校', xhsReplies: ['其他业务话术'], xhsKeywords: ['获客拓展词'], keywords: ['教学集成'] } })
    const projectId = s.projects[0].id
    s.devices.push({ taskProtocol:2,
      id: deviceId, name: '测试电脑', os: 'Windows', version, lastSeen: Date.now(), paused: false, group: '',
      autoUpdate: true, component: version, env: {}, bots: [], profiles: [], canWorkspace: true, canDeliver: true,
      windowsTest: true, dshAgent: true, tenderAccess: { projects: [projectId], model },
    })
    s.components.push({ taskProtocol:2, version, files: [], active: false, windowsTest: true, published: Date.now(), dshAgent: true,
      taskWorkspace: true, dshAuto: true })
    command(s, { op: 'task', task: { projectId, kind: 'tender_research', mode: 'dsh', name: '测试公告', limit: 3,
      params: { keywords: ['设备'], province: '440000', industry: '校园' } } })
    return { projectId, taskId: s.tasks[0].id }
  })
  const run = { op: 'run', taskId, deviceId }
  const start = () => db.tx(({ state }) => command(state, run)[0])
  const pick = () => db.tx(({ state }) => claim(state, deviceId))
  const state = () => db.data.state
  const send = (payload: object) => db.tx(({ state }) => report(state, deviceId, payload))
  return { folder, db, projectId, taskId, run, start, pick, state, send }
}

test('招投标只接受授权项目与指定客户端，普通任务仍走收件箱，不需要公告账号', async t => {
  const { db, state, projectId, run, pick } = setup(t)
  assert.deepEqual(state().projects[0].accounts, [])
  assert.throws(() => command(state(), { ...run, write: true }), /只读/)
  assert.throws(() => command(state(), { ...run, offline: true }), /在线/)
  assert.throws(() => command(state(), { ...run, deviceId: '' }), /指定/)
  assert.throws(() => command(state(), { op: 'task', task: {
    projectId, kind: 'tender_research', name: '缺词', params: {} } }), /关键词/)
  state().devices[0].tenderAccess!.projects = ['other']
  assert.throws(() => command(state(), run), /授权/)
  state().devices[0].tenderAccess!.projects = [projectId]
  db.tx(({ state }) => command(state, { ...run, conflict: 'skip' }))
  assert.equal(pick(), undefined)
  assert.equal(state().orders[0].status, 'queued')
  await scanNext(db, signal, sample([notice]))
  const order = pick()!
  assert.equal(order.account.platform, '公开公告')
  assert.equal(order.project.id, projectId)
  assert.equal(order.project.purpose, 'acquisition')
  assert.equal(order.project.audience, '学校')
  assert.deepEqual(order.project.keywords, ['设备'])
  assert.equal(order.project.xhsReplies, undefined)
  assert.equal(order.project.xhsKeywords, undefined)
  assert.deepEqual(state().projects[0].keywords, ['教学集成'])
  assert.equal(order.attempts[0].deliveryOnly, undefined)
  assert.equal(state().deliveryOnly, true)
  const ordinary = db.tx(({ state: s }) => {
    const d = s.devices[0]
    d.profiles = ['p']
    command(s, { op: 'project', project: { ...s.projects[0], accounts: [{ profile: 'p', platform: '抖音', account: 'a' }] } })
    command(s, { op: 'task', task: { name: '评论', projectId: s.projects[0].id, kind: 'dy_leads' } })
    command(s, { ...run, taskId: s.tasks[0].id })
    return claim(s, d.id)
  })
  assert.equal(ordinary?.attempts[0].deliveryOnly, true)
  assert.equal(ordinary?.project.id, projectId)
  assert.equal(ordinary?.account.account, 'a')
  assert.equal(state().projects.length, 1)
  assert.equal(state().tasks.length, 2)
})

test('客户项目可同时保留获客任务和多条招投标收集任务，编辑筛选互不影响', t => {
  const { state, projectId, taskId } = setup(t)
  const s = state()
  command(s, { op: 'project', project: { ...s.projects[0], accounts: [
    { profile: 'profileA', platform: '抖音', account: '客户号' },
  ] } })
  command(s, { op: 'task', task: { projectId, name: '抖音获客', kind: 'dy_leads', params: { keyword: '集成' } } })
  const original = structuredClone({ projects: s.projects, tasks: s.tasks })
  command(s, { op: 'task', task: { projectId, kind: 'tender_research', mode: 'dsh', name: '北京中标方',
    params: { province: '110000', keywords: ['录播'], stage: 'award' } } })
  command(s, { op: 'task', task: { ...s.tasks[0], params: { ...s.tasks[0].params, keywords: ['音响'] } } })
  assert.deepEqual(s.projects, original.projects)
  assert.deepEqual(s.tasks.slice(1), original.tasks)
  assert.equal(s.tasks.find(t => t.id === taskId)?.params.province, '440000')
  assert.deepEqual(s.tasks[0].params.keywords, ['音响'])
  const [o] = command(s, { op: 'run', taskId: s.tasks[0].id, deviceId })
  assert.deepEqual(o.project.accounts, [])
  assert.equal(o.project.id, projectId)
  assert.equal(o.task.params.stage, 'award')
  assert.equal(s.plans.length, 0)
  assert.equal(s.projects[0].accounts.length, 1)
})

test('所有现有客户分类及未分类均可建收集任务，旧版检索默认值仍保留', t => {
  const { state } = setup(t)
  const s = state()
  for (const purpose of [undefined, 'other', 'research', 'talent', 'acquisition', 'tender']) {
    command(s, { op: 'project', project: { name: '客户', purpose, tenderProvince: '440000', tenderIndustry: '教育' } })
    const project = s.projects[0]
    assert.equal(project.purpose, purpose === 'tender' ? undefined : purpose)
    assert.equal(project.tenderIndustry, '教育')
    command(s, { op: 'task', task: { projectId: project.id, name: '收集', kind: 'tender_research',
      params: { industry: '交通', province: '110000' } } })
    command(s, { op: 'project', project: { ...project, purpose: 'research' } })
    assert.equal(s.tasks[0].projectId, project.id)
    assert.equal(s.tasks[0].params.industry, '交通')
    assert.equal(s.projects[0].tenderProvince, '440000')
  }
  assert.equal(s.orders.length, 0)
})

test('旧项目重启后保留收集任务。新版仅取得客户名称与编号，授权不扩展到其他客户或旧设备', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'beacon-tender-upgrade-'))
  const db = openStore(folder, true)
  const { projectId, taskId } = db.tx(({ state: s }) => {
    command(s, { op: 'project', project: { name: '旧客户', tenderProvince: '440000' } })
    const projectId = s.projects[0].id
    Object.assign(s.projects[0], { purpose: 'tender' })
    command(s, { op: 'task', task: { projectId, kind: 'tender_research', name: '设备采购', params: { keywords: ['设备'] } } })
    command(s, { op: 'project', project: { name: '另一客户', purpose: 'acquisition', description: '不随授权列表下发' } })
    return { projectId, taskId: s.tasks[0].id }
  })
  db.close()
  const origin = 'http://localhost'
  const app = makeServer({ folder, release: folder, origin, publicDebugOrigin: origin, password: '', deliveryOnly: true })
  t.after(async () => { await app.close(); rmSync(folder, { recursive: true, force: true }) })
  const headers = { host: 'localhost', origin }
  const state = async () => (await app.inject({ url: '/api/state', headers })).json()
  const post = async (path: string, payload: object, token = '') => {
    const res = await app.inject({ method: 'POST', url: '/api/' + path, headers: { ...headers, authorization: 'Bearer ' + token }, payload })
    assert.equal(res.statusCode, 200)
    return res.json()
  }
  const initial = await state()
  assert.equal(initial.projects[1].purpose, undefined)
  assert.equal(initial.projects[1].tenderProvince, '440000')
  assert.equal(initial.tasks[0].id, taskId)
  assert.equal(initial.tasks[0].projectId, projectId)
  const client = { name: '隔离电脑', os: 'Windows' }
  const { token } = await post('pair', client)
  assert.ok((await post('pair/status', {}, token)).approved)
  const poll = (capability: object) => post('device/poll', {
    ...client, version, component: version, env: {}, bots: [], profiles: [], canWorkspace: true, dshAgent: true,
    accept: false, tenderAccess: { model, projects: [projectId] }, ...capability,
  }, token)
  assert.equal((await poll({ canResearch: true })).tenderProjects, undefined)
  assert.equal((await state()).devices[0].tenderAccess, undefined)
  assert.deepEqual((await poll({ canCollectTenders: true })).tenderProjects, [
    { id: initial.projects[0].id, name: '另一客户' }, { id: projectId, name: '旧客户' },
  ])
  assert.deepEqual((await state()).devices[0].tenderAccess.projects, [projectId])
  assert.equal((await state()).orders.length, 0)
})

test('新收集任务排期仅下发条件。中台不搜公告，不调用模型，拒收伪造进度和越权线索', async t => {
  const { db, projectId, state, pick, send } = setup(t)
  const now = Date.now()
  db.tx(({ state: s }) => {
    const d = s.devices[0]
    delete d.tenderAccess
    delete d.dshAgent
    command(s, { op: 'task', task: { projectId, kind: 'tender_research', name: '外部 Agent',
      params: { stage: 'award', requirements: '关注设备供应商的合作机会', pages: 3 }, limit: 30 } })
    const taskId = s.tasks[0].id
    assert.equal(s.tasks[0].mode, 'external')
    assert.equal(s.tasks[0].limit, 0)
    assert.equal(s.tasks[0].params.pages, undefined)
    assert.equal(s.tasks[0].params.period, '')
    assert.equal(s.tasks[0].params.sector, '')
    assert.deepEqual(s.tasks[0].nodes, [])
    assert.throws(() => command(s, { op: 'run', taskId, deviceId }), /外部 Agent/)
    d.canReportTenders = true
    assert.throws(() => command(s, { op: 'run', taskId, deviceId }), /不定额/)
    d.canReportUnlimitedTenders = true
    assert.throws(() => command(s, { op: 'run', taskId, deviceId, write: true }), /只读/)
    command(s, { op: 'plan', plan: { start: now, taskId, deviceId, repeat: 'daily' } }, now)
    tick(s, now)
    tick(s, now)
  })
  let searches = 0
  await scanNext(db, signal, async () => { searches++; return sample([award])() })
  assert.equal(searches, 0)
  assert.equal(state().orders.length, 1)
  const o = pick()!
  assert.equal(o.tenderNotices, undefined)
  assert.equal(o.task.dshModel, undefined)
  assert.equal(o.attempts[0].deliveryOnly, true)
  const ref = { id: o.id, attempt: o.attempts[0].id }
  send({ ...ref, seq: 1, status: 'waiting', message: '已收件', step: 0 })
  const owner = 'b'.repeat(64)
  db.tx(({ state: s }) => manualClaim(s, deviceId, { ...ref, owner, agent: 'Agent' }))
  const base={...ref,owner,seq:1}
  const submit=(data:object)=>db.tx(({state})=>reportTask(state,deviceId,data))
  assert.equal(state().orders[0].attempts[0].manual?.phase,'running')
  const batch=(row:object)=>({...base,event:{type:'tenders',rows:[row]}})
  const finish=batch({...award,buyer:'学校',supplier:'设备公司'})
  assert.throws(()=>submit(batch(award)),/采购方/)
  assert.throws(()=>submit(batch({...award,buyer:'学校'})),/中标/)
  assert.throws(()=>submit({...finish,owner:'d'.repeat(64)}),/对话|接管|会话/)
  assert.throws(()=>submit({...finish,stats:{leads:50}}))
  assert.throws(()=>submit(batch(notice)),/阶段/)
  assert.throws(()=>submit(batch({...award,projectId:'其他客户'})))
  assert.equal(state().tenders?.length,0)
  submit(finish)
  submit(finish)
  submit({...base,seq:2,event:{type:'end',cause:'finish',message:'结束',coverage:'覆盖全部公告'}})
  assert.equal(state().orders[0].status, 'done')
  assert.equal(state().tenders?.length, 1)
  assert.equal(state().tenders![0].orderId, o.id)
})

test('多阶段仅派给支持新版表单的客户端，旧任务和已下发单的模板保持不变', t => {
  const { projectId, state, pick } = setup(t)
  const s = state(), d = s.devices[0]
  d.canReportTenders = d.canReportUnlimitedTenders = true
  const task = { name: '护栏收集', kind: 'tender_research', projectId }
  const params = { keywords: ['护栏'], stages: ['intent','candidate','award'], extraFields: ['规格','长度'] }
  for (const stages of [[], ['unknown']])
    assert.throws(() => command(s, { op: 'task', task: { ...task, params: { ...params, stages } } }))
  command(s, { op: 'task', task: { ...task, params: { keywords: ['护栏'], stage: 'all' } } })
  const original = s.tasks[0]
  const run = { op: 'run', taskId: original.id, deviceId }
  const [old] = command(s, run)
  command(s, { op: 'task', task: { ...original, params } })
  assert.equal(old.task.params.stages, undefined)
  assert.equal(old.task.params.stage, 'all')
  assert.throws(() => command(s, run), /多阶段/)
  d.canReportTenderStages = true
  const [latest] = command(s, run)
  assert.deepEqual(latest.task.params.stages, params.stages)
  assert.deepEqual(latest.task.params.extraFields, params.extraFields)
  d.canReportTenderStages = false
  assert.equal(pick()!.id, old.id)
  assert.equal(pick(), undefined)
})

test('每天只生成一次，窗口内离线可等候，自动过滤公示、历史来源和重复公告，空结果不派单', async t => {
  const { db, taskId, projectId, state, pick } = setup(t)
  const now = Date.now()
  db.tx(({ state: s }) => {
    command(s, { op: 'tender', projectId, tender: { ...emptyTender, ...award, url: award.url.replace('/html/a/', '/html/b/') } })
    command(s, { op: 'plan', plan: { start: now, taskId, deviceId, repeat: 'daily' } }, now)
    tick(s, now)
    s.devices[0].lastSeen = 1
  })
  assert.equal(state().orders.length, 1)
  await scanNext(db, signal, async query => {
    assert.equal(query.keyword, '设备')
    assert.equal(query.province, '440000')
    assert.equal(query.industry, '校园')
    return sample([award, notice, notice, unrelated])()
  })
  assert.equal(pick(), undefined)
  assert.deepEqual(state().orders[0].tenderNotices, [notice])
  db.tx(({ state: s }) => {
    s.devices[0].lastSeen = Date.now()
    const order = claim(s, deviceId)!
    const base = {id:order.id,attempt:order.attempts[0].id,owner:order.attempts[0].manual!.owner}
    reportTask(s,deviceId,{...base,seq:1,event:{type:'notice',packet:{url:notice.url,leads:[]},message:'核验'}})
    reportTask(s,deviceId,{...base,seq:2,event:{type:'end',cause:'finish',message:'完成'}})
    tick(s, now + 86400000)
    tick(s, now + 86400000)
  })
  assert.equal(state().orders.length, 2)
  await scanNext(db, signal, sample([award, notice, unrelated]))
  assert.equal(state().orders[0].status, 'done')
  assert.equal(state().orders[0].attempts.length, 0)
  assert.equal(state().orders[0].stats.matched, 0)
  assert.equal(pick(), undefined)
})

test('停止中的检索不写回，上游异常可重试，授权撤回后无法领取', async t => {
  const { db, state, start, pick } = setup(t)
  const { id } = start()
  const control = (action: string) => db.tx(({ state }) => command(state, { op: 'control', action, id }))
  await scanNext(db, signal, async () => {
    control('stop')
    return sample([notice])()
  })
  assert.equal(state().orders[0].status, 'stopped')
  assert.equal(state().orders[0].tenderNotices, undefined)
  control('retry')
  await scanNext(db, signal, async () => { throw Error('验证码') })
  assert.equal(state().orders[0].status, 'failed')
  control('retry')
  await scanNext(db, signal, sample([notice]))
  db.tx(({ state }) => { delete state.devices[0].tenderAccess })
  assert.equal(pick(), undefined)
})

test('客户端核对关联原文和多标包并自动回传，校验来源、顺序和进度，重放不重复入库', async t => {
  const { db, state, start, pick, projectId } = setup(t)
  start()
  await scanNext(db, signal, sample([award]))
  const o = pick()!
  const base = {id:o.id,attempt:o.attempts[0].id,owner:o.attempts[0].manual!.owner}
  const submit=(data:object)=>db.tx(({state})=>reportTask(state,deviceId,data))
  assert.throws(() => submit({...base,seq:1,event:{type:'end',cause:'finish',message:'完成'}}), /未核实/)
  assert.throws(() => submit({...base,seq:1,event:{type:'notice',packet:{ url: notice.url, leads: [] },message:'核实'}}), /范围/)
  assert.throws(() => submit({...base,seq:1,event:{type:'notice',packet:{ url: award.url, leads: [{ ...emptyTender, ...notice }] },message:'核实'}}), /不匹配/)
  const requests: string[] = []
  const fetcher: typeof fetch = async (url, opts) => {
    if (opts?.body) {
      requests.push((opts.body as URLSearchParams).get('FINDTXT') || '')
      return Response.json({ code: 200, data: { current: 1, pages: 1, records: [notice] } })
    }
    assert.ok(String(url).startsWith(tradeSite + '/information/deal/html/b/'))
    return new Response('<div id="mycontent"><p>项目编号：校园-1</p><p>采购方：示例学校</p><p>联系人：个人甲</p>' +
      '<table><tr><th>包号</th><th>供应商名称</th><th>中标金额</th></tr>' +
      '<tr><td>包1</td><td>甲公司</td><td>2万元</td></tr><tr><td>包2</td><td>乙公司</td><td>3万元</td></tr></table></div>')
  }
  let seq = 0, step=0
  const phases:string[]=[]
  await researchNotices(o, async (goal, input) => {
    assert.equal(goal, reviewGoal)
    assert.doesNotMatch(JSON.stringify(input), /个人甲/)
    if(++step===1) return {op:'read',index:0}
    if(step===2) return {op:'related',index:0}
    const answer = { op:'report',index:0,reason:'逐包核实',leads: [0, 1].map(index => ({ index, supplier: '无关单位', supplierInfo: '可核实交付',
      buyerInfo: '设备采购', opportunity: '配套服务', nextStep: '核实标包', referenceIds: [1, 5] })) }
    return dshAnswer(goal, JSON.stringify({ type: 'final', reason: { kind: 'completed' }, text: JSON.stringify(answer) }))
  }, signal, p => {
    const event={...base,seq:++seq,event:p.tender?{type:'notice',packet:p.tender,message:p.message}:{type:'progress',message:p.message}}
    assert.throws(()=>submit({...event,stats:{read:200,leads:100,matched:500}}))
    submit(event)
    submit(event)
  }, fetcher,async(op,_reason,run)=>{phases.push(op);return run()})
  assert.deepEqual(phases,['tender.decide','tender.read','tender.decide','tender.validate',
    'tender.related','tender.reference','tender.related','tender.related','tender.related',
    'tender.decide','tender.validate','tender.assemble','tender.report'])
  assert.equal(db.times(o.id).rows.filter(row=>row.op==='tender.search').length,1)
  submit({...base,seq:++seq,event:{type:'end',cause:'finish',message:'完成'}})
  assert.deepEqual(requests, ['校园设备', '示例学校', '甲公司', '乙公司'])
  assert.deepEqual(state().tenders?.map(row => row.supplier), ['乙公司', '甲公司'])
  assert.equal(state().orders[0].stats.read, 1)
  assert.equal(state().orders[0].stats.matched, 1)
  assert.equal(state().orders[0].stats.leads, 2)
  const { id, version, updated, orderId, found, projectId: savedId, ...row } = state().tenders![0]
  assert.equal(savedId, projectId)
  assert.equal(orderId, o.id)
  assert.equal(row.buyerInfo, '设备采购')
  assert.deepEqual(row.references, [notice.url])
  command(state(), { op: 'tender', projectId, id, version, tender: { ...row, status: 'follow' } })
  assert.equal(state().tenders![0].orderId, o.id)
  assert.equal(state().tenders![0].found, found)
})

test('清单自动研判失败不转为手动续领，保留已回传进度和人工结果', async t => {
  const { start, db, pick, state, projectId } = setup(t)
  start()
  await scanNext(db, signal, sample([notice, award]))
  const o = pick()!
  const base = {id:o.id,attempt:o.attempts[0].id,owner:o.attempts[0].manual!.owner}
  const submit=(data:object)=>db.tx(({state})=>reportTask(state,deviceId,data))
  db.tx(({ state }) => command(state, { op: 'tender', projectId, tender: { ...notice, opportunity: '人工' } }))
  submit({...base,seq:1,event:{type:'notice',packet:{ url: notice.url, leads: [{ ...emptyTender, ...notice }] },message:'核实'}})
  submit({...base,seq:2,event:{type:'end',cause:'failure',message:'异常'}})
  assert.throws(()=>db.tx(({state})=>command(state,{op:'control',id:o.id,action:'retry'})),/自动研判不可转为手动续领/)
  assert.deepEqual(state().orders[0].tenderProcessed,[notice.url])
  assert.equal(pick(),undefined)
  assert.equal(state().tenders!.length, 1)
  assert.equal(state().tenders![0].opportunity, '人工')
})

test('无 Profile 的客户端只在按项目授权后接收研判，不开放其他模型', async t => {
  const { folder, projectId } = setup(t)
  const agent = new Agent(join(folder, 'pc'), { ...defaults, approved: true, pair: {
    token: 'fake', id: deviceId, code: '', expires: 1 } }, version, () => {}, () => {})
  agent.state.deliveryOnly = true
  agent.dsh = { models: [model], status: '测试' }
  agent.lastProbe = Date.now()
  let poll: any
  agent.request = async (_, data) => {
    poll = data
    return { controls: [], name: 'pc', paused: false, deliveryOnly: true }
  }
  await agent.cycle()
  assert.equal(poll.accept, false)
  assert.equal(poll.canCollectTenders, true)
  assert.equal(poll.tenderAccess, undefined)
  agent.setTenderAccess({ model, projects: [projectId] })
  await agent.cycle()
  assert.equal(poll.accept, true)
  assert.equal(poll.dshModels, undefined)
  assert.deepEqual(poll.tenderAccess.projects, [projectId])
  agent.setTenderAccess(undefined)
  await agent.cycle()
  assert.equal(poll.accept, false)
})
