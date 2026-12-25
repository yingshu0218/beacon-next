import assert from 'node:assert/strict'
import { once } from 'node:events'
import { execFileSync, spawn } from 'node:child_process'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test, { type TestContext } from 'node:test'
import { parse } from 'yaml'
import { Agent, defaults } from '../apps/client/agent.ts'
import { manualPrompt, tenderConnector } from '../apps/client/delivery.ts'
import { apply } from '../apps/client/dsh-manual.mjs'
import { configureManual } from '../apps/client/dsh-setup.ts'
import { startLocal } from '../apps/client/local.ts'
import { makeServer } from '../apps/server/api.ts'
import { manualClaim } from '../packages/core/domain.ts'
import { allTenderKinds, type TenderReport } from '../packages/core/tenders.ts'
import { isCommentTask, templates, type Kind, type State } from '../packages/core/model.ts'
import type { Result } from '../packages/runtime/ego.ts'

const version = '1.0.20-wintest', origin = 'https://manual.test'
const account = 'd'.repeat(24), note_id = 'b'.repeat(24)
const job = { id: 'J1', company: '测试企业', title: '测试工程师', province: '广东', city: '广州', cityLabel: '广州市',
  salaryMin: 8, salaryMax: 12, salaryMonths: 12, yearsMin: 1, yearsMax: 3, edu: '本科', desc: '模拟职位' }
const params: Record<string, unknown> = { criteria: '研发', companies: { 岗位: '测试企业' }, reply: '跟进话术',
  job, message: '测试', target: 'visitor', followLimit: 3, messageLimit: 3 }
function answer({ input }: Result) {
  if (input.choices) return { count: 1 }
  if (input.candidate) return { accept: true, reason: '符合业务方向', message: '希望能互相关注下，以后多交流' }
  if (input.cards && input.job) return { indexes: [0] }
  if (input.cards) return { notes: [0], keywords: [] }
  if (input.comments && input.comments[0]?.index === 0)
    return { decisions: [{ index: 0, ...(input.templates ? { template: 1 } : { reply: 'AI 现场生成的回复' }), expand: false }] }
  if (input.comments) return { indexes: [0] }
  return input.job ? { ready: true } : { send: true }
}
async function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'beacon-manual-')), folder = join(dir, 'local')
  for (const name of ['components', 'windows-test']) mkdirSync(join(dir, name))
  writeFileSync(join(dir, 'windows-test', version + '.json'), JSON.stringify({
    version, published: 1, files: ['runner.cjs', 'dy-comments.js'], taskWorkspace: true, dshAgent: true, dshAuto: true, folderAgent: true,
  }))
  const app = makeServer({ folder: dir, release: dir, origin, publicDebugOrigin: origin, password: '', deliveryOnly: true })
  t.after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }) })
  const headers = { host: 'manual.test', origin, 'x-forwarded-proto': 'https' }
  const post = (path: string, payload: object, token = '') => app.inject({ method: 'POST', url: '/api/' + path,
    headers: { ...headers, authorization: 'Bearer ' + token }, payload })
  const state = async () => (await app.inject({ url: '/api/state', headers })).json<State>()
  const pair = (await post('pair', { os: 'Windows', name: '模拟电脑' })).json()
  await post('pair/status', {}, pair.token)
  const cmd = async (payload: object) => {
    const res = await post('command', payload)
    assert.equal(res.statusCode, 200, res.body.slice(0, 160))
    return res.json<State>()
  }
  const ops: string[] = []
  let offline = false
  function client() {
    const agent = new Agent(folder, { ...defaults, pair, approved: true }, version, () => {}, () => {}, { version, verify: () => dir })
    agent.env = { profiles: ['p'], bots: [], env: {} }
    agent.lastProbe = Date.now()
    agent.state.deliveryOnly = true
    agent.execute = async () => assert.fail('禁止自动调用')
    agent.request = async (path, payload) => {
      if (offline) throw Error('离线')
      const data = path === 'device/poll' ? { ...payload as object, os: 'Windows', canDiagnose: false } : payload as object
      const res = await post(path, data, pair.token)
      if (res.statusCode !== 200) throw Error(res.body.slice(0, 160))
      return res.json()
    }
    agent.manual.makeTool = async order => async (op, args): Promise<Result> => {
      ops.push(op)
      const work = order.task.kind === 'dy_comment' || order.task.kind === 'dy_comment_dm' ? '7321000000000000001' : note_id
      switch (op) {
        case 'check': return { identity: account, self_user_id: account }
        case 'mutual_user': {
          const step = (args as Result)?.step
          if (step === 'check') return { ok: true, self_user_id: account, identity: account }
          if (step === 'search_batch') return { ok: true }
          if (step === 'scan') return { ok: true, candidates: ['visitor'], end: true }
          if (step === 'open_home') return { ok: true, target: args?.target, label: 'home-visitor', relation: 'unfollowed',
            entrance: true, nickname: '甲', info: '简介', notes: ['近期笔记'] }
          if (step === 'follow_home') return { ok: true, target: args?.target, after: 'followed' }
          if (step === 'message') return { ok: true, target: args?.target, sent: true, message_id: 'mock-mutual',
            message_text: args?.track }
          return { ok: true, target: args?.target }
        }
        case 'search': return { notes: [{ href: 'https://www.douyin.com/video/1234' }] }
        case 'list_notes': return { notes: [{ note_id: work, title: '模拟' }], end: true }
        case 'open_note': return { note_id: work, author_id: 'author', title: '来源标题', desc: '笔记内容\n保留换行' }
        case 'read_comments': return { note_id: work, comments: [{ text: '想报名', nickname: '甲', user_id: 'visitor', comment_id: 'abc' }] }
        case 'reply_comment': return { note_id: work, self_user_id: account, reply_to: 'abc', posted: true, target: { comment_id: 'abc', user_id: 'visitor' },
          reply_text: args?.text, our_comment_id: 'mock' }
        case 'dm_comment_user': return { ok: true, code: 'ok', sent: true, message_id: 'mock', message_text: args?.text,
          note_id: work, note_title: '来源标题', posted_at: new Date().toISOString(),
          target: { comment_id: args?.comment_id, user_id: args?.expectedUserId } }
        case 'scan': return { candidates: ['visitor'], job: '岗位', quota: 2, cards: [{ name: '甲', expect: '研发', resId: '1' }] }
        case 'greetById': return { greeted: true, quotaAfter: 1 }
        case 'publish': return { code: order.write ? 'SUBMITTED' : 'DRY_RUN_OK' }
        case 'list': return { unread: [{ imid: '1', name: '甲', jobTitle: '岗位' }] }
        case 'open': return { conversation: { name: '甲' } }
        default: return { ok: true, relation: 'unfollowed', target: 'visitor', after: 'followed', sent: true }
      }
    }
    return agent
  }
  const agent = client()
  await agent.cycle()
  const projectId = (await cmd({ op: 'project', project: { name: '隔离项目', purpose: 'acquisition', keywords: ['音乐'], xhsReplies: ['测试回复'], dyReplies: ['抖音回复'],
    accounts: ['小红书', '抖音', '诚猎通'].map(platform => ({ platform, account, profile: 'p', deviceId: pair.id })) } })).projects[0].id
  async function deliver(kind: Kind, write = kind !== 'dy_leads', limit = 1, project = projectId) {
    const taskId = (await cmd({ op: 'task', task: { projectId: project, kind, limit, name: templates[kind].name,
      mode: isCommentTask(kind) ? 'hybrid' : 'script',
      params: isCommentTask(kind) ? (kind === 'xhs_mutual' ? { criteria: '研发', message: '测试' } : {}) : params } })).tasks[0].id
    const order = (await cmd({ op: 'run', taskId, write })).orders[0]
    await agent.cycle()
    await agent.cycle()
    const item = agent.state.inbox?.[0]
    assert.ok(item, agent.message + ' ' + agent.state.logs.join(' / '))
    assert.equal(item.workspace.orderId, order.id, agent.message)
    const ctx = { session: 's-' + order.id, cwd: item.projectDir! }
    const payload = { orderId: order.id, attemptId: item.workspace.attemptId }
    const call = async (suffix: string, data = {}, source = ctx): Promise<any> =>
      agent.manual.call('beacon_manual_' + suffix, { ...payload, ...data }, source)
    return { item, ctx, payload, call, taskId }
  }
  return { agent, cmd, post, state, deliver, pair, ops, client, folder, dir, app, headers, disconnect(value: boolean) { offline = value } }
}

type TaskCall = (name: string, data?: object) => Promise<any>
function taskCall(agent: Agent, ctx: object, payload: object): TaskCall {
  return (name, data) => agent.manual.call('beacon_task_' + name, { ...payload, ...data }, ctx)
}
async function drive(call: TaskCall, until = Infinity) {
  let result = await call('start')
  for (let n = 0; result.next && n < 120 && result.added < until; n++) {
    const { id, op, args } = result.next
    const comments = args?.input?.comments
    const decision = op === 'decision' && (comments?.[0]?.canReply !== undefined
      ? { decisions: comments.filter((c: Result) => c.canReply).map((c: Result) => ({
          index: c.index, ...(args?.input?.templates ? { template: 1 } : { reply: 'AI 现场生成的回复' }), expand: false,
        })) }
      : answer(args))
    result = await call('ego', { id, op, ...(decision && { answer: decision }) })
  }
  return result
}
function simulatedReplies(agent: Agent, failure: 'before' | 'unknown' | 'none', written: string[]) {
  agent.manual.makeTool = async order => async (op, args = {}): Promise<Result> => {
    const key = order.project.id
    if (op === 'check') return { self_user_id: order.account.account }
    if (op === 'list_notes') return { notes: [{ note_id }], end: true }
    if (op === 'open_note') return { note_id, author_id: 'author' }
    if (op === 'read_comments') return { note_id, comments: Array.from({ length: 55 }, (_, i) =>
      ({ comment_id: 'c' + i, user_id: 'u' + i, nickname: '用户', text: '测试' })) }
    if (op === 'reply_comment') {
      if (order.account.account === account && order.attempts.length === 1) {
        if (failure === 'before' && args.comment_id === 'c2') return { beforeSubmit: true, posted: false, code: 'simulated' }
        if (failure === 'unknown') throw Error('提交回执丢失')
      }
      written.push(key + args.comment_id)
      return { note_id, posted: true, target: { comment_id: args.comment_id, user_id: args.expectedUserId },
        reply_text: args.text, our_comment_id: 'r' + args.comment_id }
    }
    return { ok: true }
  }
}

test('手动执行只允许 Agent 明确重试一次，原步骤失效，同一条只记一次，安全跳过不占额度', async t => {
  const { agent, deliver, state } = await fixture(t)
  const { ctx, payload } = await deliver('xhs_leads', true, 3)
  const call = taskCall(agent, ctx, payload)
  const tried: string[] = []
  const decisions: string[] = []
  agent.manual.makeTool = async order => async (op, p = {}) => {
    if (op === 'check') return { self_user_id: order.account.account }
    if (op === 'list_notes') return { notes: [{ note_id }], end: true }
    if (op === 'open_note') return { note_id, author_id: 'author' }
    if (op === 'read_comments') return { note_id, comments: Array.from({ length: 5 }, (_, i) =>
      ({ comment_id: 'c' + i, user_id: 'u' + i, nickname: '用户', text: '测试' })) }
    if (op !== 'reply_comment') return { ok: true }
    const id = String(p.comment_id)
    tried.push(id)
    assert.equal(p.expectedUserId, id.replace('c', 'u'))
    assert.equal(p.text, 'AI 现场生成的回复')
    if (id === 'c0' || id === 'c1' || (id === 'c2' && tried.filter(v => v === id).length === 1))
      return { beforeSubmit: true, posted: false, code: 'valueNotStuck', reason: 'focusLost',
        canceled: true, skipTarget: true }
    return { note_id, posted: true, target: { comment_id: id, user_id: p.expectedUserId },
      reply_text: p.text, our_comment_id: 'r' + id }
  }
  const claim = await call('claim')
  let result = await call('start'), prior: Result | undefined
  for (let n = 0; result.next && n < 30; n++) {
    const { id, op, args } = result.next
    const input = args?.input
    let choice: Result | undefined
    if (op === 'decision' && input.kind === 'retry') {
      decisions.push(input.commentId)
      assert.equal(result.phase, 'running')
      assert.equal(result.requiresReview, false)
      assert.equal(input.remainingRetries, 1)
      assert.equal(input.canceled, true)
      assert.equal(input.beforeSubmit, true)
      choice = { action: input.commentId === 'c0' ? 'skip' : 'retry' }
      await assert.rejects(call('ego', prior), /步骤已变化/)
    } else if (op === 'decision') {
      choice = input.comments ? { decisions: input.comments.map((c: Result) => ({
        index: c.index, ...(input.templates ? { template: 1 } : { reply: 'AI 现场生成的回复' }), expand: false,
      })) } : answer(args)
    }
    if (op === 'reply_comment') {
      assert.notEqual(id, prior?.id)
      prior = { id, op }
    }
    result = await call('ego', { id, op, ...(choice && { answer: choice }) })
  }
  assert.deepEqual(decisions, ['c0', 'c1', 'c2'])
  assert.deepEqual(tried, ['c0', 'c1', 'c1', 'c2', 'c2', 'c3', 'c4'])
  assert.equal(result.phase, 'ready')
  assert.equal(result.added, 3)
  await call('finish', { reportNo: result.reportNo, message: '已核验三条', added: 3 })
  await agent.cycle()
  const s = await state()
  assert.equal(s.orders[0].stats.uncertain, 0)
  const local: Result[] = JSON.parse(readFileSync(join(claim.directory, 'contacts.json'), 'utf8'))
  assert.deepEqual(local.map(c => c.commentId).sort(), ['c2', 'c3', 'c4'])
  assert.deepEqual(s.contacts.map(c => c.id).sort(), local.map(c => c.id).sort())
  assert.equal(new Set(s.contacts.map(c => c.commentId)).size, 3)
})

test('同机跨项目并行，2 条后异常只结算本轮，另一项目达标，换 Agent 仅续领剩余 1 条', async t => {
  const { cmd, deliver, state, agent, pair, client } = await fixture(t)
  agent.env.profiles.push('p2')
  await agent.cycle()
  const project = (await cmd({ op: 'project', project: { name: '第二项目', keywords: ['示例'], xhsReplies: ['模拟'],
    accounts: [{ account: 'f'.repeat(24), profile: 'p2', deviceId: pair.id, platform: '小红书' }] } })).projects[0]
  const a = await deliver('xhs_leads', true, 3), b = await deliver('xhs_leads', true, 3, project.id)
  const written: string[] = []
  simulatedReplies(agent, 'before', written)
  const first = taskCall(agent, a.ctx, a.payload), other = taskCall(agent, b.ctx, b.payload)
  const [claimA, claimB] = await Promise.all([first('claim'), other('claim')])
  assert.equal(claimA.goal.remaining, 3)
  assert.notEqual(claimA.directory, claimB.directory)
  const [broken, ready] = await Promise.all([drive(first), drive(other)])
  assert.equal(broken.phase, 'failed')
  assert.equal(broken.added, 2)
  assert.equal(broken.requiresReview, false)
  assert.equal(ready.phase, 'ready')
  const final = { reportNo: ready.reportNo, message: '乙完成', added: 3 }
  await other('finish', final)
  await other('finish', final)
  for (let i = 0; i < 3; i++) await agent.cycle()
  const snapshot = await state()
  const before = snapshot.orders.find(o => o.id === a.payload.orderId)!
  assert.equal(before.status, 'waiting')
  assert.equal(before.attempts.length, 1)
  assert.equal(before.stats.sent, 2)
  assert.equal(snapshot.orders.find(o => o.id === b.payload.orderId)?.status, 'done')
  assert.equal(snapshot.contacts.length, 5)
  assert.equal(snapshot.orders.length, 2)
  assert.match(manualPrompt(a.item), /禁止.*自动续领/)
  await assert.rejects(first('claim'), /已领取或结束/)
  const reboot = client()
  simulatedReplies(reboot, 'none', written)
  const ctx = { ...a.ctx, agent: 'Codex', session: 'new-session' }
  const list = await taskCall(reboot, ctx, {})('list')
  assert.equal(list.tasks.length, 1)
  const { goal, orderId, attemptId, round } = list.tasks[0]
  assert.equal(goal.remaining, 1)
  assert.equal(round, 2)
  assert.notEqual(attemptId, a.payload.attemptId)
  const second = taskCall(reboot, ctx, { orderId, attemptId })
  const next = await second('claim')
  assert.equal(next.goal.completed, 2)
  assert.notEqual(next.directory, claimA.directory)
  assert.equal(JSON.parse(readFileSync(join(next.directory, 'task.json'), 'utf8')).history[0].completed, 2)
  await assert.rejects(taskCall(reboot, a.ctx, { orderId, attemptId })('claim'))
  const result = await drive(second)
  assert.equal(result.goal.remaining, 0)
  assert.equal(result.added, 1)
  await assert.rejects(second('finish', { ...final, added: 3 }), /核验/)
  await second('finish', { ...final, message: '甲完成', added: 1 })
  await reboot.cycle()
  const after = await state(), o = after.orders.find(o => o.id === orderId)!
  assert.equal(o.status, 'done')
  assert.equal(o.deadline, before.deadline)
  assert.deepEqual(o.attempts.map(a => [a.manual?.agent, a.manual?.base, a.manual?.total]),
    [['DSH', 0, 2], ['Codex', 2, 3]])
  assert.equal(after.orders.length, 2)
  assert.equal(after.contacts.length, 6)
  assert.equal(new Set(written).size, written.length)
  assert.equal(written.length, 6)
  assert.equal((await second('list')).tasks.length, 0)
})

test('空结果、主动结束、同对话复领、暂停与停止不重新派单', async t => {
  const { agent, deliver, cmd, state } = await fixture(t)
  const { payload, ctx } = await deliver('xhs_leads', true, 2)
  agent.manual.makeTool = async () => async op => op === 'check' ? { self_user_id: account } : { empty: true }
  const call = taskCall(agent, ctx, payload)
  await call('claim')
  await assert.rejects(call('finish', { message: '尚未开始', reportNo: 1 }), /开始/)
  const empty = await drive(call)
  assert.equal(empty.phase, 'ready')
  await agent.manual.call('beacon_manual_report', { ...payload, message: '本轮空', phase: 'done', reportNo: 1 }, ctx)
  assert.equal((await state()).orders[0].status, 'waiting')
  const control = (action: string) => cmd({ op: 'control', id: payload.orderId, action })
  const offer = (await call('list')).tasks[0]
  assert.equal(offer.goal.remaining, 2)
  await control('pause')
  assert.equal((await call('list')).tasks.length, 0)
  await control('resume')
  const next = (await call('list')).tasks[0]
  assert.equal(offer.attemptId, next.attemptId)
  const run = taskCall(agent, ctx, { orderId: next.orderId, attemptId: next.attemptId })
  simulatedReplies(agent, 'none', [])
  await run('claim')
  const partial = await drive(run, 1)
  assert.equal(partial.added, 1)
  await run('progress', { reportNo: 1, message: '已核实', added: 1 })
  await run('finish', { reportNo: 2, message: '先到这里', added: 1 })
  assert.equal((await call('list')).tasks[0].goal.remaining, 1)
  await control('stop')
  assert.equal((await call('list')).tasks.length, 0)
  const o = (await state()).orders[0]
  assert.equal(o.status, 'stopped')
  assert.equal(o.attempts.length, 2)
})

test('提交结果不明禁止续领及重试', async t => {
  const { agent, deliver, cmd, state } = await fixture(t)
  const { payload, ctx } = await deliver('xhs_leads', true, 3)
  simulatedReplies(agent, 'unknown', [])
  const call = taskCall(agent, ctx, payload)
  await call('claim')
  const pending = await drive(call)
  assert.equal(pending.requiresReview, true)
  assert.equal((await call('list')).tasks.length, 0)
  const order = (await state()).orders[0]
  assert.equal(order.stats.uncertain, 1)
  assert.equal(order.attempts[0].manual?.nextAttempt, undefined)
  await assert.rejects(cmd({ op: 'control', id: order.id, action: 'retry' }), /结果不明/)
})

test('通用 Agent 连接器只提供手动工具，显式开始、主动中断、领取回包丢失后原编号重取', async t => {
  const { agent, deliver, state, folder } = await fixture(t)
  const { payload, ctx, item } = await deliver('screen', false, 2)
  const local = startLocal(agent, folder, 0)
  t.after(() => { local.close() })
  await once(local, 'listening')
  const path = resolve('apps/client/beacon-task-mcp.cjs')
  const prompt = manualPrompt(item, { path, folder })
  assert.ok(prompt.includes(path) && !prompt.includes('manual-mcp.json'))
  async function invoke(command: object) {
    const child = spawn(process.execPath, [path, folder, 'Hermes', 'simulated'], {
      cwd: ctx.cwd, windowsHide: true, timeout: 12000,
    })
    let out = ''
    child.stdout.on('data', bytes => { out += bytes })
    child.stdin.end(JSON.stringify(command) + '\n')
    const [code] = await once(child, 'close')
    assert.equal(code, 0)
    return JSON.parse(out)
  }
  const schema = await invoke({ method: 'tools/list', id: 1 })
  assert.equal(schema.result.tools.length, 8)
  assert.ok(schema.result.tools.every((t: Result) => t.name.startsWith('beacon_task_')))
  const call = (action: string, data = {}) => invoke({ name: 'beacon_task_' + action, arguments: { ...payload, ...data } })
  assert.equal((await call('claim')).phase, 'claimed')
  assert.match((await call('progress', { reportNo: 1, message: '越过开始' })).error, /开始/)
  assert.equal((await call('start')).phase, 'running')
  await call('progress', { reportNo: 1, message: '模拟' })
  assert.equal((await call('interrupt', { reportNo: 2, message: '主动中断' })).orderStatus, 'waiting')
  const next = (await call('list')).tasks[0]
  assert.equal(next.round, 2)
  const request = agent.request
  agent.request = async (path, body) => {
    const response = await request(path, body)
    if (path === 'device/manual/claim') throw Error('回包丢失')
    return response
  }
  assert.match((await call('claim', { attemptId: next.attemptId })).error, /回包丢失/)
  agent.request = request
  assert.equal((await call('list')).tasks[0].attemptId, next.attemptId)
  const claimed = await call('claim', { attemptId: next.attemptId })
  assert.equal(claimed.round, 2)
  assert.equal(claimed.phase, 'claimed')
  assert.equal((await state()).orders[0].attempts.length, 2)
  agent.manual.endRound(next.attemptId)
  await agent.cycle()
  assert.equal((await state()).orders[0].status, 'waiting')
})

test('跨轮只读按对象去重，执行预算和计数延续，过期续领及历史轮次无权动作', async t => {
  const { agent, deliver, state, pair, post } = await fixture(t)
  const { payload, ctx } = await deliver('dy_leads', false, 2)
  const reads: string[] = []
  agent.manual.makeTool = async () => async (op, args = {}) => {
    if (op === 'check') return { identity: account }
    if (op === 'search') return { notes: [1, 2].map(i => ({ href: 'https://www.douyin.com/video/' + i })) }
    if (op === 'read_comments') {
      reads.push(String(args.href))
      return { comments: [] }
    }
    return {}
  }
  const first = taskCall(agent, ctx, payload)
  await first('claim')
  const firstResult = await drive(first)
  assert.equal(firstResult.stats.read, 1)
  await first('finish', { reportNo: 1, message: '本轮完成' })
  const next = (await first('list')).tasks[0]
  const snapshot = await state(), order = snapshot.orders[0]
  assert.throws(() => manualClaim(snapshot, pair.id, {
    id: order.id, attempt: next.attemptId, owner: 'a'.repeat(64), agent: 'Codex',
  }, order.deadline), /窗口|最新收单批次/)
  assert.equal(order.attempts.length, 1)
  const second = taskCall(agent, ctx, { ...payload, attemptId: next.attemptId })
  await second('claim')
  await assert.rejects(first('start'))
  const old = (await state()).orders[0].attempts[0]
  assert.notEqual((await post('device/manual/status', { id: payload.orderId, attempt: old.id,
    owner: old.manual?.owner }, pair.token)).statusCode, 200)
  const start = await second('start')
  assert.equal(start.next.args.input.maximum, 1)
  let current = start
  while (current.next) {
    const { id, op, args } = current.next
    current = await second('ego', { id, op, ...(op === 'decision' && { answer: answer(args) }) })
  }
  assert.equal(current.phase, 'ready')
  assert.equal(current.added, 1)
  await second('finish', { message: '完成', reportNo: 1 })
  const done = (await state()).orders[0]
  assert.equal(done.stats.read, 2)
  assert.equal(done.status, 'done', agent.message)
  assert.deepEqual(reads, ['https://www.douyin.com/video/1', 'https://www.douyin.com/video/2'])
})

test('一单回执持续被拒仍能上传另一单、轮询并保留本单顺序', async t => {
  const { agent, deliver, state } = await fixture(t)
  const a = await deliver('screen', false), b = await deliver('dy_leads', false)
  await a.call('claim')
  await b.call('claim')
  const request = agent.request, seen: string[] = []
  agent.request = async (path, payload) => {
    seen.push(path)
    if (path === 'device/manual/report' && (payload as Result).id === a.payload.orderId) throw Error('拒收')
    return request(path, payload)
  }
  await a.call('ego', { id: 'start', op: 'start' })
  await a.call('report', { reportNo: 1, phase: 'failed', message: '中断' })
  await b.call('report', { reportNo: 1, phase: 'failed', message: '退出' })
  await agent.cycle()
  assert.ok(seen.includes('device/poll'))
  assert.deepEqual(agent.state.outbox.map(e => e.seq), [3,4])
  assert.equal((await state()).orders.find(o => o.id === b.payload.orderId)?.status, 'waiting')
  agent.request = request
  await agent.cycle()
  assert.equal(agent.state.outbox.length, 0)
  assert.equal((await state()).orders.find(o => o.id === a.payload.orderId)?.status, 'waiting')
})

// 外部招投标走独立的结构化回传，不进入 Ego 操作流程。
test('外部收集单无需 Profile 或 DSH，限定 MCP 可连续领取原任务，回传多标包、进度和空结果', async t => {
  const { agent, cmd, state, pair, folder, ops } = await fixture(t)
  agent.env.profiles = []
  await agent.cycle()
  const projectId = (await state()).projects[0].id
  const make = async (name: string) => (await cmd({ op: 'task', task: {
    projectId, name, kind: 'tender_research', params: { keywords: ['设备'], province: '440000', requirements: '关注集成合作' },
  } })).tasks[0]
  const task = await make('公告采集')
  assert.equal(task.mode, 'external')
  const dispatch = async (taskId: string) => {
    const order = (await cmd({ op: 'run', taskId, deviceId: pair.id })).orders[0]
    await agent.cycle()
    await agent.cycle()
    assert.equal((await state()).orders[0].status, 'waiting')
    const item = agent.state.inbox![0]
    assert.equal(item.workspace.orderId, order.id)
    return { orderId: order.id, attemptId: item.workspace.attemptId }
  }
  const payload = await dispatch(task.id)
  const item = agent.state.inbox![0]
  assert.ok(item.collection)
  assert.equal(item.goal, undefined)
  const file = JSON.parse(readFileSync(join(item.workspace.runDir, 'task.json'), 'utf8'))
  assert.doesNotMatch(JSON.stringify(file), /"(goal|limit|pages|nodes|steps|target|remaining)":/)
  assert.doesNotMatch(readFileSync(join(item.workspace.runDir, '执行手册.md'), 'utf8'), /beacon_task_start|数量上限|20 条/)
  assert.ok(!item.guides?.['ego-operation-guide.md'])
  assert.deepEqual((await state()).orders[0].project.accounts, [])
  const local = startLocal(agent, folder, 0)
  t.after(() => { local.close() })
  await once(local, 'listening')
  const config = tenderConnector(item, resolve('apps/client/beacon-task-mcp.cjs'), folder)
  assert(!config.includes(pair.token))
  const [server] = Object.values(JSON.parse(config).mcpServers) as { args: string[] }[]
  async function invoke(command: object) {
    const child = spawn(process.execPath, server.args, { cwd: folder, windowsHide: true, timeout: 12000 })
    let out = ''
    child.stdout.setEncoding('utf8').on('data', text => { out += text })
    child.stdin.end(JSON.stringify(command) + '\n')
    const [code] = await once(child, 'close')
    assert.equal(code, 0)
    return JSON.parse(out)
  }
  const call = (action: string, args: object = {}) =>
    invoke({ name: 'beacon_task_' + action, arguments: action === 'list' ? {} : { ...payload, ...args } })
  const schema = (await invoke({ method: 'tools/list', id: 1 })).result.tools
  const fields = schema.find((v: Result) => v.name === 'beacon_task_finish').inputSchema.properties.tenders
  assert.equal(fields.maxItems, undefined)
  assert.deepEqual(fields.items.required, ['title'])
  assert.deepEqual(fields.items.properties.kind.enum, allTenderKinds)
  assert.ok(fields.items.properties.contacts.items.properties.company)
  assert.ok(!schema.some((v: Result) => ['beacon_task_ego', 'beacon_task_start'].includes(v.name)))
  const other = await dispatch((await make('另一区域')).id)
  assert.deepEqual((await call('list')).tasks.map((v: Result) => v.orderId), [payload.orderId])
  assert.match((await call('claim', other)).error, /范围/)
  const claim = await call('claim')
  assert.equal(claim.collection.province, '广东')
  assert.equal(claim.collection.requirements, '关注集成合作')
  assert.equal(claim.collection.resultFields.required.buyer, '采购方')
  assert.ok(claim.collection.resultFields.requiredForAward.supplier)
  assert.equal(claim.phase, 'running')
  assert.doesNotMatch(JSON.stringify(claim), /"(goal|step|next|limit|pages|added)":/)
  assert.deepEqual(claim.collection.keywords, ['设备'])
  assert.equal((await call('start')).phase, 'running')
  assert.equal((await call('progress', { reportNo: 1, message: '暂时受阻', blocked: true })).phase, 'blocked')
  const award = { kind: 'award', title: '设备中标结果公告', url: 'https://example.org/award', buyer: '学校', supplier: '设备公司' }
  const data = { reportNo: 2, message: '标包核对完毕', tenders: [{ ...award, lot: 'A' }, { ...award, lot: 'B' }] }
  assert.equal((await call('progress', data)).stats.leads, 2)
  assert.equal((await call('progress', data)).stats.leads, 2)
  const done = { reportNo: 3, message: '已完成', tenders: [
    { ...award, lot: 'A', url: award.url + '?utm_source=share' },
    { kind: 'notice', title: '设备采购公告', url: 'https://example.org/notice', buyer: '学院', buyerInfo: '核实需求' },
  ] }
  const result = await call('finish', done)
  assert.equal(result.orderStatus, 'done')
  assert.deepEqual(result.stats, { read: 2, leads: 3, duplicates: 1 })
  assert.equal((await call('finish', done)).orderStatus, 'done')
  const s = await state()
  assert.equal(s.tenders?.length, 3)
  assert.ok(s.tenders?.every(v => v.projectId === projectId && v.orderId === payload.orderId))
  const next = await dispatch(task.id)
  assert.equal((await call('claim', next)).phase, 'running')
  assert.equal((await call('finish', { ...next, reportNo: 1, message: '本次没有匹配', tenders: [] })).orderStatus, 'done')
  assert.equal((await state()).tenders?.length, 3)
  const more = await dispatch(task.id)
  await call('claim', more)
  const many = Array.from({ length: 31 }, (_, i) => ({ ...award, title: '设备' + i + '中标结果公告',
    url: award.url + i, buyerInfo: '需要核实公开采购需求'.repeat(120) }))
  const large = await call('finish', { ...more, reportNo: 1, message: '超大报告', tenders: Array(8).fill(many).flat() })
  assert.match(large.error, /分批回传/)
  const first = await call('progress', { ...more, reportNo: 1, message: '首批', tenders: many })
  assert.equal(first.stats.leads, 31)
  assert.ok((await state()).tenders!.slice(0, 31).every(row => row.buyerInfo === many[0].buyerInfo))
  const final = await call('finish', { ...more, reportNo: 2, message: '采集完成', tenders: [
    ...many, { ...award, title: '追加设备中标结果公告', url: award.url + '-extra' },
  ] })
  assert.deepEqual(final.stats, { read: 32, leads: 32, duplicates: 31 })
  assert.equal(final.orderStatus, 'done')
  assert.equal((await state()).tenders?.length, 35)
  assert.deepEqual(ops, [])
})

test('多阶段回报全量存档，断线重传幂等，缺项不丢批次，跨任务重复不覆盖人工修改', async t => {
  const { agent, state, cmd, pair, disconnect, post, ops, dir } = await fixture(t)
  const projectId = (await state()).projects[0].id
  const dispatch = async (name: string, stages: string[]) => {
    const task = (await cmd({ op: 'task', task: { projectId, kind: 'tender_research', name,
      params: { stages, keywords: ['护栏'], extraFields: ['护栏长度'] } } })).tasks[0]
    const order = (await cmd({ op: 'run', taskId: task.id, deviceId: pair.id })).orders[0]
    await agent.cycle()
    await agent.cycle()
    const item = agent.state.inbox![0]
    const call = taskCall(agent, { cwd: item.projectDir!, agent: 'Agent', session: name },
      { orderId: order.id, attemptId: item.workspace.attemptId })
    const { collection } = await call('claim')
    assert.deepEqual(collection.stages, stages)
    assert.deepEqual(collection.resultFields.extraFields, ['护栏长度'])
    assert.equal(collection.resultFields.required.buyer, undefined)
    assert.equal(collection.resultFields.kinds.award, '中标 / 成交结果')
    return { orderId: order.id, call, task }
  }
  const get = async (query: object) => (await post('tenders/reports', { projectId, ...query }))
    .json<{ rows: TenderReport[]; before?: number }>()
  const { orderId, call, task } = await dispatch('多阶段', allTenderKinds)
  const award = { title: '护栏中标公告', kind: 'award', url: 'https://example.org/bids/1', buyer: '业主',
    supplier: '甲路桥', published: '2026-12-25', lot: 'A', extras: [{ name: '护栏长度', value: '1公里' }],
    contacts: [{ name: '示例', role: '项目联系人', company: '甲路桥' }], parties: [{ name: '乙', role: '设计单位' }] }
  const report = { reportNo: 1, message: '分批回报', tenders: [
    award, { ...award, lot: 'B' }, { ...award, title: '护栏中标候选人公示' },
    { title: '交通采购意向', kind: 'intent', published: '2027年1月', expected: '明年3月' },
    { title: '仅标题' }, { title: '公路成交公告', kind: 'award' },
  ] }
  for (const extra of [{ projectId: 'elsewhere' }, { status: 'follow' }, { url: 'javascript:void(0)' },
    { contacts: [{ name: pair.token }] }, { extras: [{ name: '字段', value: 'password=SECRET' }] }])
    await assert.rejects(call('progress', { ...report, tenders: [{ ...award, ...extra }] }))
  disconnect(true)
  assert.equal((await call('progress', report)).pending, 1)
  disconnect(false)
  await agent.cycle()
  await call('progress', report)
  const done = { reportNo: 2, message: '完成', tenders: [{ ...award, summary: '同一公告再次发现' }] }
  assert.equal((await call('finish', done)).orderStatus, 'done')
  await call('finish', done)
  const s = await state()
  assert.equal(s.tenders!.length, 6)
  assert.equal(s.orders[0].stats.duplicates, 1)
  assert.equal(s.orders[0].stats.incomplete, 4)
  assert.equal(s.tenders!.find(v => v.kind === 'intent')?.published, '')
  const candidate = s.tenders!.find(v => v.kind === 'candidate')!
  assert.equal(candidate.candidates, '甲路桥')
  assert.equal(candidate.supplier, '')
  const raw = await get({ orderId })
  assert.equal(raw.rows.length, 7)
  assert.equal(raw.rows.filter(v => v.duplicate).length, 1)
  assert.equal(raw.rows.find(v => v.data.kind === 'intent')!.data.published, '2027年1月')
  const lead = s.tenders!.find(t => t.kind === 'award' && t.lot === 'A')!
  assert.deepEqual(lead.contacts, award.contacts)
  assert.deepEqual(lead.extras, award.extras)
  await cmd({ op: 'tender', projectId, id: lead.id, version: lead.version,
    tender: { ...award, nextStep: '人工记录', status: 'follow' } })
  const second = await dispatch('仅中标', ['award'])
  const batch = Array.from({ length: 31 }, (_, i) => ({ ...award, summary: '第' + i + '条' }))
  await second.call('finish', { reportNo: 1, message: '补充', tenders: batch })
  const after = (await state()).tenders!.find(t => t.id === lead.id)!
  assert.equal(after.nextStep, '人工记录')
  assert.equal(after.status, 'follow')
  assert.equal(after.reportCount, 33)
  assert.deepEqual(after.sourceTasks, [task.id, second.task.id])
  const { rows, before } = await get({ leadId: lead.id })
  assert.equal(rows.length, 30)
  const rest = await get({ leadId: lead.id, before })
  assert.equal(rest.rows.length, 3)
  assert.equal(rest.rows.at(-1)?.data.nextStep, '')
  const other = (await cmd({ op: 'project', project: { name: '其他客户' } })).projects[0].id
  assert.equal((await get({ projectId: other, leadId: lead.id })).rows.length, 0)
  const cleaned = await cmd({ op: 'clearOrders', ids: [orderId, second.orderId] })
  assert.ok(!cleaned.orders.some(o => o.id === orderId))
  assert.deepEqual(cleaned.tenders!.find(t => t.id === lead.id)?.sourceTasks, [task.id, second.task.id])
  assert.deepEqual((await get({ orderId })).rows, raw.rows)
  const { openStore } = await import('../apps/server/store.ts')
  const persisted = openStore(dir, true)
  try {
    const fromDisk = persisted.tenderReports({ projectId, orderId })
    assert.deepEqual(fromDisk.rows, raw.rows)
    assert.throws(() => persisted.tx(({ state }, archive) => {
      state.tenders = []
      archive([raw.rows[0]])
    }), /UNIQUE/)
    assert.equal(persisted.data.state.tenders?.length, 6)
  } finally { persisted.close() }
  assert.deepEqual(ops, [])
})

test('外部线索按原单、持有人与公告阶段校验，断线补报不重入，不允许伪造条数', async t => {
  const { agent, state, cmd, pair, disconnect, ops } = await fixture(t)
  const projectId = (await state()).projects[0].id
  const task = (await cmd({ op: 'task', task: { projectId, kind: 'tender_research', mode: 'external', name: '只收中标',
    params: { stage: 'award', industry: '教育' }, limit: 1 } })).tasks[0]
  await cmd({ op: 'run', taskId: task.id, deviceId: pair.id })
  await agent.cycle()
  await agent.cycle()
  const item = agent.state.inbox![0]
  const ctx = { cwd: item.projectDir!, agent: 'Codex', session: 'test-claim' }
  const binding = { orderId: item.workspace.orderId, attemptId: item.workspace.attemptId }
  const call = taskCall(agent, ctx, binding)
  await call('claim')
  await assert.rejects(taskCall(agent, { ...ctx, session: 'other' }, binding)('start'), /对话/)
  const report = { reportNo: 1, message: '回传' }
  const row = { title: '设备中标公告', kind: 'award', url: 'https://example.org/award', buyer: '学校', supplier: '设备公司' }
  for (const invalid of [
    { added: 1, tenders: [row] }, {}, { tenders: [{ ...row, kind: 'notice' }] },
    { tenders: [{ ...row, title: '中标候选人公示' }] }, { tenders: [{ ...row, projectId: 'elsewhere' }] },
    { tenders: [{ ...row, supplierInfo: pair.token }] }, { tenders: [{ ...row, url: 'javascript:void(0)' }] },
    { tenders: [{ ...row, supplier: ' ' }] }, { tenders: [{ ...row, buyer: '' }] },
  ]) await assert.rejects(call('finish', { ...report, ...invalid }))
  assert.equal((await call('status')).reportNo, 1)
  disconnect(true)
  assert.equal((await call('finish', { ...report, tenders: [row] })).pending, 1)
  assert.equal((await state()).tenders?.length, 0)
  disconnect(false)
  await agent.cycle()
  assert.equal((await state()).tenders?.length, 1)
  assert.equal((await state()).orders[0].status, 'done')
  assert.deepEqual(ops, [])
})

const manualKinds = (Object.keys(templates) as Kind[]).filter(k => k !== 'tender_research')
for (const kind of manualKinds) test('手动领原单、逐步操作、核实并回传 · ' + kind, async t => {
  const { agent, deliver, ops, state, disconnect, pair, post, client, app, headers } = await fixture(t)
  const { item, call, ctx } = await deliver(kind)
  const dir = item.workspace.runDir
  assert.match(readFileSync(join(dir, '执行手册.md'), 'utf8'), new RegExp(templates[kind].name))
  assert.ok(readFileSync(join(dir, '平台操作规范.md'), 'utf8').length > 80)
  assert.equal((await call('list')).tasks.length, 1)
  assert.deepEqual(ops, [])
  await assert.rejects(call('claim', {}, { ...ctx, cwd: dir }), /项目新对话/)
  let reply = await call('claim')
  assert.equal(reply.phase, 'claimed')
  assert.deepEqual(ops, [])
  await assert.rejects(call('claim', {}, { ...ctx, session: 'other' }), /已领取/)
  await assert.rejects(call('report', { phase: 'done', reportNo: 1, message: '提前完成' }), /须先/)
  const data = { id: item.workspace.orderId, attempt: item.workspace.attemptId, seq: 3, step: 0, message: '绕过', status: 'done' }
  assert.notEqual((await post('device/report', data, pair.token)).statusCode, 200)
  assert.notEqual((await post('device/manual/report', { ...data, phase: 'done', owner: '0'.repeat(64) }, pair.token)).statusCode, 200)
  for (let n = 0; reply.next && n < 30; n++) {
    const { id, op, args } = reply.next
    const action = { id, op, ...(op === 'decision' && { answer: answer(args) }) }
    reply = await call('ego', action)
    if (!n) {
      await assert.rejects(call('ego', action))
      await assert.rejects(call('report', { reportNo: 1, phase: 'running', message: pair.token }), /凭据/)
      await call('report', { reportNo: 1, phase: 'blocked', message: '等待处理' })
      await agent.cycle()
      assert.equal((await state()).orders[0].attempts[0].manual?.phase, 'blocked', agent.message)
      assert.equal(agent.state.jobs.length, 0)
    }
  }
  assert.equal(reply.phase, 'ready', reply.message)
  const message = '原文甲\n' + '完整文字'.repeat(255)
  const final = { phase: 'done', reportNo: 2, message }
  disconnect(true)
  await call('report', final)
  await call('report', final)
  assert.ok(readFileSync(join(dir, 'result.md'), 'utf8').includes(message))
  await agent.cycle()
  assert.ok(agent.state.outbox.length)
  const event = agent.state.outbox.at(-1)!
  disconnect(false)
  const reboot = client()
  await reboot.cycle()
  assert.equal(reboot.state.outbox.length, 0, reboot.message)
  await reboot.request('device/manual/report', event)
  const s = await state(), o = s.orders[0]
  assert.equal(s.orders.length, 1)
  assert.equal(o.status, 'done')
  if (isCommentTask(kind) && kind !== 'xhs_mutual') {
    const local = JSON.parse(readFileSync(join(dir, 'contacts.json'), 'utf8'))
    assert.equal(local.length, 1)
    assert.equal(local[0].userId, 'visitor')
    assert.equal(local[0].commentText, '想报名')
    assert.equal(local[0].replyId, 'mock')
    assert.equal(local[0].replyText, kind === 'dy_comment' ? '抖音回复' : 'AI 现场生成的回复')
    assert.equal(local[0].platform, templates[kind].platform)
    if (kind === 'dy_comment' || kind === 'dy_comment_dm') {
      assert.match(readFileSync(join(dir, '平台操作规范.md'), 'utf8'), kind === 'dy_comment' ? /douyin_comment/ : /douyin_comment_dm/)
      assert.equal(s.contacts[0].noteId, '7321000000000000001')
      assert.equal(s.contacts[0].noteText, undefined)
    } else {
      assert.equal(s.contacts[0].noteText, '笔记内容\n保留换行')
    }
    assert.equal(s.leads.length, 0)
    assert.equal(s.contacts.length, 1)
    assert.equal(s.contacts[0].id, local[0].id)
    assert.equal(s.contacts[0].userId, 'visitor')
    assert.equal(s.contacts[0].commentText, '想报名')
    assert.equal(s.contacts[0].noteTitle, '来源标题')
    assert.equal(s.contacts[0].source, 'receipt')
    assert.equal(o.attempts[0].logs.at(-1)?.message, message)
    for (const name of ['beacon_status', 'beacon_order']) {
      const response = await app.inject({ method: 'POST', url: '/mcp', headers, payload: {
        id: 1, method: 'tools/call', params: { name, arguments: { id: o.id } },
      } })
      const data = JSON.parse(response.json().result.content[0].text)
      if (name === 'beacon_order') assert.deepEqual(data.contacts, s.contacts)
      else assert.equal(data.orders[0].message, message)
    }
  } else {
    assert.equal(o.message, message)
    if (kind === 'xhs_mutual') {
      assert.equal(s.contacts.length, 0, '用户搜索来源不伪造笔记评论联系记录')
      assert.equal(o.stats.followed, 1)
    }
  }
  assert.equal(o.attempts.length, 1)
  assert.equal(o.attempts[0].logs.filter(l => l.phase === 'done').length, 1)
  if (kind === 'dy_leads') assert.equal(s.leads.length, 1)
  else if (kind === 'post') assert.equal(o.stats.posted, 1)
  else assert.equal(o.stats.sent, 1, ops.join(','))
})

test('DSH 插件仅能在所属对话操作，中台停止阻止后续动作，旧单不重复创建', async t => {
  const { agent, deliver, cmd, folder, ops, state } = await fixture(t)
  const { item, payload, ctx } = await deliver('screen', false)
  const server = startLocal(agent, folder, 0)
  t.after(() => { server.close() })
  await once(server, 'listening')
  const tools = new Map<string, any>()
  apply({ tools: { register: tool => tools.set(tool.name, tool) } }, { folder })
  assert.equal(tools.size, 5)
  const invoke = async (suffix: string, args = {}, session = ctx.session) =>
    JSON.parse(await tools.get('beacon_manual_' + suffix).execute({ ...payload, ...args },
      { agent: { session: { id: session, header: { cwd: ctx.cwd } } } }))
  assert.equal((await invoke('list')).tasks.length, 1)
  assert.equal((await invoke('claim')).phase, 'claimed')
  await assert.rejects(invoke('status', {}, 'foreign'), /领取本单/)
  await cmd({ op: 'control', id: item.workspace.orderId, action: 'stop' })
  assert.equal((await invoke('ego', { op: 'start', id: 'start' })).phase, 'stopped')
  await agent.cycle()
  assert.deepEqual(ops, [])
  assert.equal((await state()).orders[0].status, 'stopped')
})

test('手册篡改、同账号争用、对话复用与重启中断', async t => {
  const { agent, deliver, client, state } = await fixture(t)
  const a = await deliver('screen'), b = await deliver('chat')
  const path = join(b.item.workspace.runDir, '执行手册.md'), bytes = readFileSync(path)
  writeFileSync(path, '改写')
  await assert.rejects(b.call('claim'), /变化/)
  writeFileSync(path, bytes)
  await a.call('claim')
  await assert.rejects(b.call('claim'), /资源/)
  await a.call('ego', { id: 'start', op: 'start' })
  const reboot = client()
  await reboot.cycle()
  const recovered = (await state()).orders.find(o => o.id === a.payload.orderId)!
  assert.equal(recovered.status, 'waiting')
  assert.equal(recovered.attempts[0].status, 'failed')
  assert.ok(recovered.attempts[0].manual?.nextAttempt)
  await assert.rejects(b.call('claim', {}, a.ctx), /独立/)
  assert.equal(agent.state.jobs.length, 0)
})

test('DSH 桌面接入保留已有插件，重复安装幂等', () => {
  const dir = mkdtempSync(join(tmpdir(), 'manual-config-'))
  try {
    const path = join(dir, 'cordis.patch.yml')
    writeFileSync(join(dir, 'package.json'), '{}')
    writeFileSync(path, '# 保留\n- id: custom\n  disabled: true\n')
    for (let i = 0; i < 2; i++) configureManual(resolve('apps/client'), dir, dir)
    const raw = readFileSync(path, 'utf8')
    assert.ok(raw.startsWith('# 保留'))
    assert.equal(parse(raw).length, 2)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('真实 DSH 在隔离项目内调用五个本机工具，全部使用模拟服务', {
  skip: process.env.BEACON_DSH_E2E !== '1', timeout: 90000,
}, async t => {
  const { agent, deliver, folder, dir, ops } = await fixture(t)
  const { item, payload, ctx } = await deliver('screen', false)
  const local = startLocal(agent, folder, 0)
  await once(local, 'listening')
  const requests: Result[] = []
  const model = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = JSON.parse(raw)
    const n = body.tools?.length ? requests.push(body) : 0
    const action = ['list', 'claim', 'status', 'ego', 'report'][n - 1]
    const args = n === 1 ? {} : n === 4 ? { ...payload, op: 'start', id: 'start' } :
      n === 5 ? { ...payload, phase: 'blocked', message: '隔离测试等待处理', reportNo: 1 } : payload
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const delta = action ? { role: 'assistant', tool_calls: [{ index: 0, id: 'call_' + n, type: 'function',
      function: { name: 'beacon_manual_' + action, arguments: JSON.stringify(args) } }] }
      : { role: 'assistant', content: 'ok' }
    for (const end of [false, true]) res.write('data: ' + JSON.stringify({
      id: 'chatcmpl-test-' + n, object: 'chat.completion.chunk', created: 123456, model: 'flash',
      choices: [{ index: 0, delta: end ? {} : delta, finish_reason: end ? action ? 'tool_calls' : 'stop' : null }],
    }) + '\n\n')
    res.end('data: [DONE]\n\n')
  })
  model.listen(0, '127.0.0.1')
  await once(model, 'listening')
  t.after(() => { model.close(); local.close() })
  const home = join(dir, 'isolated'), profile = join(home, 'profiles', 'headless')
  execFileSync('dsh', ['--profile', 'headless', '--dump-config'], {
    env: { ...process.env, DSH_HOME: home }, cwd: dir, windowsHide: true, stdio: 'ignore',
  })
  const provider = { api: 'openai-completions', apiKeyEnv: 'BEACON_MOCK_DSH_KEY',
    baseURL: 'http://127.0.0.1:' + (model.address() as AddressInfo).port + '/v1',
    models: [{ id: 'flash', name: 'Mock', contextWindow: 128000, maxTokens: 4000, input: ['text'] }] }
  writeFileSync(join(profile, 'cordis.patch.yml'), [
    { id: 'agent-default-model', config: { provider: 'beacon-mock', model: 'flash' } },
    { id: 'llm-pi-ai', config: { providers: { 'beacon-mock': provider } } },
  ].map(x => '- ' + JSON.stringify(x)).join('\n'))
  configureManual(resolve('apps/client'), folder, profile)
  const child = spawn('dsh', ['--profile', 'headless', '--json', '-'], {
    cwd: ctx.cwd, windowsHide: true, timeout: 70000,
    env: { ...process.env, DSH_HOME: home, BEACON_MOCK_DSH_KEY: 'isolated' },
  })
  let output = ''
  child.stdout.on('data', data => { output += data })
  child.stderr.on('data', data => { output += data })
  child.stdin.end('查单并领取本项目指定的模拟任务，查询状态、启动模拟步骤并报告等待处理。')
  const [code] = await once(child, 'close')
  assert.equal(code, 0, output.slice(-1400))
  assert.ok(requests.length, output.slice(-1400))
  assert.equal(requests[0].tools.filter((x: Result) => x.function.name.startsWith('beacon_manual_')).length, 5)
  assert.equal(item.manual?.phase, 'blocked', output.slice(-1800))
  assert.equal(item.manual?.message, '隔离测试等待处理')
  assert.equal(requests.length, 6)
  assert.doesNotMatch(output, /"status":"error"/)
  assert.deepEqual(ops, [])
})
