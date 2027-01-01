import { receive } from './protocol.ts'
import { reportTask, taskIntent } from '../packages/core/task-protocol.ts'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { makeServer } from '../apps/server/api.ts'
import { diagnose, diagnosticPoll } from '../apps/server/diagnostics.ts'
import { openStore } from '../apps/server/store.ts'
import { claim, command, tick } from '../packages/core/domain.ts'
import { emptyState, type Account, type AccountSelection } from '../packages/core/model.ts'
import { createTool, digest } from '../packages/runtime/ego.ts'

const now = Date.parse('2026-12-16T09:00:00+08:00')
const day = 86400000
const binding = (n: number, deviceId = 'pc'): Account => ({
  platform: '诚猎通',
  account: 'user' + n,
  profile: 'Profile ' + n,
  deviceId,
  companies: Object.fromEntries(
    Array.from({ length: n === 8 ? 21 : 11 }, (_, i) => ['岗位 ' + i + '·重庆', '企业' + n]),
  ),
})
const names = ['user8', 'user4']
function fixture(accounts = [binding(8), binding(4)], accountIds?: AccountSelection) {
  const s = emptyState()
  s.components.push({ taskProtocol:2, version: '1', active: true, files: ['xhs-comments.js'], published: now })
  for (const id of ['pc', 'mac']) {
    s.devices.push({ taskProtocol:2, canWorkspace:true, canDeliver:true,
      id, name: id, os: id, lastSeen: now, version: '1', component: '1',
      group: id, env: {}, profiles: ['Profile 8', 'Profile 4', 'Profile 3'], paused: false,
      canDiagnose: true, autoUpdate: true, bots: ['default'],
    })
  }
  command(s, { op: 'project', project: { name: '招聘', accounts } }, now)
  const project = s.projects[0]
  command(s, {
    op: 'task',
    task: { projectId: project.id, name: '筛选', kind: 'screen', accountIds, limit: 20, params: { criteria: '研发' } },
  }, now)
  const task = s.tasks[0]
  const run = (options = {}) => command(s, { op: 'run', taskId: task.id, start: now, write: true, ...options }, now)
  return { s, project, task, run }
}

test('项目允许超过三个绑定，账号按平台唯一，同平台的设备与 Profile 不能重复', () => {
  const a = binding(8)
  const { s, project } = fixture([a, binding(4), binding(3), { ...binding(9, 'mac'), profile: a.profile }])
  assert.equal(project.accounts.length, 4)
  const add = (b: Account) => command(s, { op: 'project', project: { ...project, accounts: [...project.accounts, b] } }, now)
  assert.throws(() => add({ ...a, account: ' user8 ', profile: 'other' }), /重复绑定/)
  assert.throws(() => add({ ...a, account: 'other' }), /Profile/)
  assert.throws(() => command(s, { op: 'project', project: { name: '重复', accounts: [a] } }, now), /其他项目/)
  add({ ...a, platform: '抖音', companies: undefined })
  assert.equal(project.accounts.length, 5)
  assert.throws(() => add({ ...binding(5), companies: { '岗位 A': '甲', 岗位A: '乙' } }), /岗位名称/)
})

test('未选择时不默认第一个，任务与运行范围均不能包含重复、跨平台或越权账号', () => {
  const { s, project, task, run } = fixture([binding(8), binding(4), {
    platform: '抖音', account: 'dy', profile: 'Profile 8',
  }])
  assert.throws(() => run(), /多个同平台/)
  for (const accountIds of [[], ['user4', 'user4'], ['user4', 'dy'], ['unknown']]) {
    assert.throws(() => run({ accountIds }))
    assert.throws(() => command(s, { op: 'task', task: { ...task, accountIds } }, now))
  }
  assert.equal(s.orders.length, 0)
  assert.deepEqual(run({ accountIds: 'all' }).map((o) => o.account.account), names)
  command(s, { op: 'task', task: { ...task, accountIds: ['user4'] } }, now)
  assert.equal(run()[0].account.profile, 'Profile 4')
  assert.throws(() => run({ accountIds: ['user8'] }), /任务范围/)
  command(s, { op: 'project', project: { ...project, accounts: [binding(8)] } }, now)
  assert.throws(() => run(), /未绑定/)
})

test('P8 与 P4 共用流程和项目资料，分别下发 21 和 11 条岗位、独立账号目录与回执', async () => {
  const { s, run, project, task } = fixture(undefined, 'all')
  command(s, { op: 'doc', doc: { projectId: project.id, title: '说明', body: '通用规则' } }, now)
  assert.throws(() => run({ write: true }), /明确确认/)
  const [a, b] = run({ accountIds: names, write: true })
  assert.ok(a.batchId && a.batchId === b.batchId && a.id !== b.id)
  const folder = mkdtempSync(join(tmpdir(), 'beacon-accounts-'))
  const first = claim(s, 'pc', now)!
  const second = claim(s, 'pc', now)!
  assert.notEqual(first.account.account, second.account.account)
  for (const [o, count] of [[a, 21], [b, 11]] as const) {
    assert.equal(o.task.limit, 20)
    assert.deepEqual(o.project.accounts, [o.account])
    assert.deepEqual(o.task.accountIds, [o.account.account])
    assert.equal(o.documents?.[0].body, '通用规则')
    assert.equal(Object.keys(o.task.params.companies as object).length, count)
    // 只创建隔离目录和映射文件，不调用 Ego。
    await createTool(o, folder, 'components/ego', AbortSignal.timeout(5000))
    const path = join(folder, 'accounts', digest('诚猎通:' + o.account.account), 'content/screening.job-companies.json')
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')).jobs, o.account.companies)
  }
  project.accounts[0].companies = {}
  task.params.criteria = '改后'
  assert.equal(a.account.companies?.['岗位0·重庆'], '企业8')
  assert.equal(b.account.companies?.['岗位0·重庆'], '企业4')
  assert.equal(a.task.params.criteria, '研发')
  greet(s,a,receive(s,a,now),1,30)
  assert.equal(b.status, 'running')
  assert.deepEqual(b.stats, {})
  assert.equal(a.stats.quota, 30)
})

test('多选可缩小范围，跨设备按绑定路由，任一账号不满足约束则整批不入队', () => {
  const { s, task, run } = fixture([binding(8), binding(4, 'mac'), binding(3)], names)
  for (const options of [{ deviceId: 'pc' }, { group: 'pc' }, { accountIds: ['user3'] }])
    assert.throws(() => run(options))
  assert.equal(s.orders.length, 0)
  assert.deepEqual(run({ offline: true, accountIds: names }).map((o) => o.deviceId), ['pc', 'mac'])
  assert.equal(claim(s, 'mac', now)?.account.account, 'user4')
  assert.equal(claim(s, 'pc', now)?.account.account, 'user8')
  assert.equal(run({ accountIds: ['user8'] }).length, 1)
  assert.equal(claim(s, 'pc', now), undefined)
  assert.equal(task.accountIds?.length, 2)
})

test('多台设备有相同 Profile 编号时，自动分配跳过已绑定其他同平台账号的设备', () => {
  const unbound = { ...binding(4, ''), profile: 'Profile 8' }
  const { s, run } = fixture([binding(8), unbound], ['user4'])
  assert.throws(() => command(s, {
    op: 'project', project: { name: '另一个项目', accounts: [{ ...binding(8), account: 'other' }] },
  }, now), /Profile/)
  assert.throws(() => run({ deviceId: 'pc' }), /Profile/)
  const [o] = run()
  assert.equal(claim(s, 'pc', now), undefined)
  assert.equal(claim(s, 'mac', now)?.id, o.id)
})

test('指定岗位必须对每个目标账号都有效，修改模板不能转移已有提交授权', () => {
  const { s, task, run } = fixture(undefined, 'all')
  command(s, { op: 'task', task: { ...task, params: { criteria: '研发', jobTitle: '岗位 20·重庆' } } }, now)
  assert.throws(() => run({ accountIds: names }), /指定岗位/)
  assert.equal(s.orders.length, 0)
  command(s, { op: 'plan', plan: {
    taskId: task.id, start: now, accountIds: ['user8'], write: true, repeat: 'daily',
  } }, now)
  command(s, { op: 'task', task: { ...task, kind: 'chat', params:{contentMode:'context'} } }, now)
  assert.equal(s.plans[0].enabled, false)
  assert.equal(s.orders[0].task.kind, 'screen')
  assert.equal(s.orders[0].account.account, 'user8')
})

test('全选计划按账号固定授权，一天一批，新增绑定不扩权，原绑定移除后不换号', () => {
  const { s, task, project } = fixture(undefined, 'all')
  command(s, { op: 'plan', plan: { taskId: task.id, repeat: 'daily', start: now, accountIds: 'all', write: true } }, now)
  const plan = s.plans[0]
  assert.deepEqual(plan.accountIds, names)
  command(s, { op: 'project', project: { ...project, accounts: [binding(3), binding(4), binding(8)] } }, now)
  tick(s, now + day)
  tick(s, now + day + 500)
  assert.equal(s.orders.length, 4)
  assert.equal(new Set(s.orders.map((o) => o.batchId)).size, 2)
  assert.ok(s.orders.every((o) => o.planId === plan.id && names.includes(o.account.account)))
  command(s, { op: 'project', project: { ...project, accounts: [binding(8), binding(3)] } }, now + day + 600)
  tick(s, now + 2 * day)
  assert.equal(plan.enabled, false)
  assert.equal(s.orders.length, 4)
})

test('旧版单账号计划从 SQLite 恢复后固定原账号，任务映射可继续使用', () => {
  const { s, project, task } = fixture([{ ...binding(8), companies: undefined }])
  task.params.companies = { '研发·重庆': '企业8' }
  const future = Date.now() + day
  command(s, { op: 'plan', plan: { taskId: task.id, start: future, repeat: 'daily', write: true } }, future - day)
  assert.equal(s.orders.length, 0)
  delete s.plans[0].accountIds
  const folder = mkdtempSync(join(tmpdir(), 'beacon-old-plan-'))
  const old = openStore(folder)
  old.tx((data) => { data.state = s })
  old.close()
  const db = openStore(folder)
  try {
    const state = db.data.state
    assert.deepEqual(state.plans[0].accountIds, ['user8'])
    command(state, { op: 'project', project: { ...project, accounts: [binding(4), ...project.accounts] } }, future)
    assert.equal(state.orders[0].account.account, 'user8')
    assert.deepEqual(state.orders[0].task.params.companies, task.params.companies)
  } finally {
    db.close()
  }
})

test('同机同平台核验须指定 Profile，不能取首个绑定或由请求提供身份', () => {
  const { s, project } = fixture()
  const request = { op: 'diagnose', id: 'pc', kind: 'account', projectId: project.id, platform: '诚猎通' }
  assert.throws(() => diagnose(s, request, false))
  assert.throws(() => diagnose(s, { ...request, profile: 'Profile 4', account: 'user8' }, false))
  diagnose(s, { ...request, profile: 'Profile 4' }, false)
  assert.equal(diagnosticPoll(s, s.devices[0], false, false, true)?.expected, 'user4')
})

test('同项目多账号实发小红书留言时，后一个账号拿到最新的已处理笔记', () => {
  const { s, project } = fixture()
  command(s, { op: 'project', project: {
    ...project, keywords: ['运营'], xhsReplies: ['已批准'],
    accounts: project.accounts.map((a) => ({ ...a, platform: '小红书', companies: undefined })),
  } }, now)
  command(s, { op: 'task', task: { kind: 'xhs_leads', projectId: project.id, name: '留言', accountIds: 'all' } }, now)
  command(s, { op: 'run', start: now, write: true, taskId: s.tasks[0].id, accountIds: names }, now)
  const a = claim(s, 'pc', now)!
  assert.equal(claim(s, 'pc', now), undefined)
  const completed = 'a'.repeat(24)
  const ref=receive(s,a,now)
  reportTask(s,'pc',{...ref,seq:1,event:{type:'read',key:completed,summary:'已调查'}},now)
  reportTask(s,'pc',{...ref,seq:2,event:{type:'processed',noteId:completed,state:'done',reason:'已核验'}},now)
  reportTask(s,'pc',{...ref,seq:3,event:{type:'end',cause:'finish',message:'完成'}},now)
  const b = claim(s, 'pc', now)!
  assert.notEqual(a.account.account, b.account.account)
  assert.deepEqual(b.processedNotes, [completed])
})

test('管理 MCP 与 Web 按批次返回全部单号，重放仍是同一批。设备只能查看和申请本机绑定', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'beacon-account-api-'))
  mkdirSync(join(folder, 'components'))
  const payload = JSON.stringify({ version: '1', files: {}, published: now })
  writeFileSync(join(folder, 'components/1.json'), JSON.stringify({ payload }))
  const origin = 'https://test.example'
  const server = makeServer({ folder, release: folder, origin, publicDebugOrigin: origin, password: '' })
  t.after(() => server.close())
  const send = async (url: string, payload?: object, token = '', key = '', status = 200) => {
    const res = await server.inject({
      method: payload ? 'POST' : 'GET', url, payload,
      headers: { host: 'test.example', 'x-forwarded-proto': 'https', authorization: 'Bearer ' + token,
        'idempotency-key': key },
    })
    assert.equal(res.statusCode, status, res.body.slice(0, 200))
    return res.json()
  }
  const command = (input: object, key?: string) => send('/api/command', input, '', key)
  const pair = async (name: string) => {
    const machine = { name, os: 'Windows' }
    const d = await send('/api/pair', machine)
    await send('/api/pair/status', {}, d.token)
    await send('/api/device/poll', { ...machine, component: '1', version: '1', accept: false,
      env: {}, profiles: ['Profile 8', 'Profile 4', 'Profile 3'], bots: ['default'] }, d.token)
    return d
  }
  const pc = await pair('本机')
  const remote = await pair('另一台')
  const project = (await command({ op: 'project', project: {
    name: '示例', accounts: [binding(8, pc.id), binding(4, pc.id), binding(3, remote.id)],
  } })).projects[0]
  const task = (await command({ op: 'task', task: {
    name: '筛选', kind: 'screen', projectId: project.id, accountIds: 'all', params: { criteria: '运营' },
  } })).tasks[0]
  assert.deepEqual(await send('/api/device/tasks', undefined, pc.token), [])
  await send('/api/device/request', { taskId: task.id, accountIds: 'all' }, pc.token, '', 403)
  const denied = await send('/mcp', { method: 'tools/call', id: 1, params: {
    name: 'beacon_dispatch', arguments: { taskId: task.id, accountIds: names, write: true },
  } }, '', 'denied')
  assert.equal(denied.result.isError, true)
  assert.match(denied.result.content[0].text, /授权真实提交/)
  assert.equal((await send('/api/state')).orders.length, 0)
  await command({ op: 'project', project: { ...project, accounts: project.accounts.map((a: Account) => ({
    ...a, platform: '抖音', companies: undefined,
  })) } })
  const taskId = (await command({ op: 'task', task: {
    name: '采集', kind: 'dy_leads', projectId: project.id, accountIds: 'all',
  } })).tasks[0].id
  assert.deepEqual((await send('/api/device/tasks', undefined, pc.token))[0].accountIds, names)
  assert.deepEqual((await send('/api/device/tasks', undefined, remote.token))[0].accountIds, ['user3'])
  const request = (accountIds?: AccountSelection, status = 200) =>
    send('/api/device/request', { taskId, accountIds }, pc.token, '', status)
  await request(undefined, 400)
  await request(['user4', 'user3'], 403)
  const first = await request(['user8'])
  const local = await request('all')
  assert.equal(first.id, local.id)
  assert.equal(local.orders.length, 2)
  assert.deepEqual(await request('all'), local)
  const dispatch = async () => {
    const result = await send('/mcp', { method: 'tools/call', id: 1, params: {
      name: 'beacon_dispatch', arguments: { taskId, accountIds: names, write: true },
    } }, '', 'dispatch')
    return JSON.parse(result.result.content[0].text)
  }
  const batch = await dispatch()
  assert.equal(batch.orderIds.length, 2)
  assert.equal(batch.id, batch.orderIds[0])
  const direct = { op: 'run', taskId, accountIds: 'all' }
  const { orderIds, orders } = await command(direct, 'web')
  assert.equal(orderIds.length, 3)
  assert.equal(orders.length, 7)
  assert.ok(orders.every((o: { write: boolean }) => !o.write))
  assert.deepEqual(await dispatch(), batch)
  assert.deepEqual((await command(direct, 'web')).orderIds, orderIds)
  assert.equal((await send('/api/state')).orders.length, 7)
})

test('筛选下发前逐个校验账号映射和条件，缺一项都不生成部分执行单', () => {
  const { s, task, run } = fixture([binding(8), { ...binding(4), companies: {} }], 'all')
  assert.throws(() => run({ accountIds: names }), /companies/)
  task.params.companies = { 运营: '乙' }
  for (const criteria of ['', '  ，, ', null]) {
    task.params.criteria = criteria
    assert.throws(() => run({ accountIds: names }), /criteria/)
  }
  assert.equal(s.orders.length, 0)
  task.params.criteria = '研发'
  const [a, b] = run({ accountIds: names })
  assert.deepEqual(a.task.params.companies, a.account.companies)
  assert.deepEqual(b.task.params.companies, { 运营:'乙' })
})

function greet(s:ReturnType<typeof emptyState>,o:typeof s.orders[number],ref:ReturnType<typeof receive>,seq:number,quotaAfter?:number) {
  const {account,profile}=o.account
  const job=Object.keys(o.account.companies!)[0], target='candidate'+seq, operationId=crypto.randomUUID()
  taskIntent(s,'pc',{...ref,intent:{operationId,account,profile,target,job,recipient:'候选人',quota:31,action:'greet',reason:'岗位匹配'}},now)
  reportTask(s,'pc',{...ref,seq,event:{type:'proof',proof:{operationId,eventId:crypto.randomUUID(),account,target,job,
    detail:'已开聊',at:now,result:'confirmed',observed:'greeted',quotaAfter}}},now)
}

test('已开聊但额度未读到时，保留已发计数，移除旧额度，停止新开聊', () => {
  const { s, run } = fixture(undefined, ['user8'])
  const [o]=run({ write:true })
  const ref=receive(s,claim(s,'pc',now)!,now)
  greet(s,o,ref,1,30)
  assert.equal(o.stats.quota,30)
  greet(s,o,ref,2)
  assert.equal(o.stats.quota, undefined)
  assert.equal(o.stats.sent, 2)
  assert.equal(o.stats.quotaUnknown,1)
  assert.throws(()=>greet(s,o,ref,3),/额度|暂停|当前轮次不可写入/)
})
