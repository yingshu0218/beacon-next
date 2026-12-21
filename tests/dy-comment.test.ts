import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { publicContacts } from '../apps/server/contact-view.ts'
import { dyProfileId } from '../packages/core/acquisition.ts'
import { command, claim, forDevice, report } from '../packages/core/domain.ts'
import { emptyState, templates } from '../packages/core/model.ts'
import { xhsComments } from '../packages/core/xhs.ts'
import { createTool, digest, type Result, type Tool } from '../packages/runtime/ego.ts'
import { run, type Progress } from '../packages/runtime/run.ts'
import { standardFor } from '../packages/runtime/standard.ts'

const first = '7100000000000000001', second = '7100000000000000002'
const account = 'MS4wLjAB_qa', platform = '抖音', keyword = '成人课程'
const reply = '可以私信说下方便的时间'
const row = (comment_id: string, user_id: string, text = '周末有空位吗', more = {}) =>
  ({ comment_id, user_id, text, nickname: '同名', ...more })

test('评论决策省略 expand 时按 false 解析，全 0 未选话术不报格式错误', () => {
  const parsed = xhsComments.safeParse({
    decisions: [{ index: 0, template: 0 }, { index: 1, template: 0 }],
  })
  assert.equal(parsed.success, true)
  if (parsed.success) assert.deepEqual(parsed.data.decisions.map(row => row.expand), [false, false])
})

function setup(t: TestContext) {
  const folder = mkdtempSync(join(tmpdir(), 'beacon-dy-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const s = emptyState()
  s.components.push({ version: 'test', active: true, files: ['dy-comments.js'], published: s.now })
  s.devices.push({ id: 'pc', name: '模拟', version: 'test', component: 'test', autoUpdate: true, lastSeen: s.now,
    os: 'win32', group: '', paused: false, bots: ['default'], env: {}, profiles: ['p'] })
  command(s, { op: 'project', project: { name: '测试', purpose: 'acquisition', keywords: ['吉他'],
    dyReplies: ['第一条', reply], xhsReplies: ['小红书专用'], xhsKeywords: ['小红书拓展'],
    accounts: [{ platform, profile: 'p', account, deviceId: 'pc' }] } })
  const project = s.projects[0]
  const config = { kind: 'dy_comment', projectId: project.id, name: '留言' }
  command(s, { op: 'task', task: config })
  const task = s.tasks[0], taskId = task.id
  const start = () => {
    command(s, { op: 'run', taskId, write: true })
    return claim(s, 'pc')!
  }
  const calls: Result[] = [], events: Progress[] = []
  const tool: Tool = async (op, params = {}) => {
    calls.push({ op, ...params })
    const id = params.expectedNoteId
    switch (op) {
      case 'check': return { self_user_id: account }
      case 'list_notes': return { notes: [first, second].map(note_id => ({ note_id })), end: true }
      case 'open_note': return { note_id: params.note_id, author_id: 'author' }
      case 'read_comments': return { note_id: id, comments: id === first ? [
        row('mine', account), row('author', 'author'), row('old', 'old', '有课吗', { has_our_reply: true }),
        row('weak', 'a', '蹲'), row('emoji', 'b', '👍'), row('zero', 'c', '只看看'),
        row('lost', 'd', '有课吗', { is_sub: true }), row('r1', 'one'), row('r2', 'one'), row('r3', 'two'),
      ] : [row('r4', 'one'), row('r5', 'three')] }
      case 'reply_comment': return { posted: true, note_id: id, self_user_id: account,
        target: { comment_id: params.comment_id, user_id: params.expectedUserId },
        reply_to: params.comment_id, our_comment_id: 'new-' + params.comment_id, reply_text: params.text }
      case 'scroll_comments': return { end: true }
      default: return { ok: true }
    }
  }
  const execute = (o: ReturnType<typeof start>, action = tool, invalid?: object) => run({
    folder, order: o, tool: action, scripts: folder, signal: AbortSignal.timeout(5000), model: { url: '' },
    progress: async p => { events.push(p) },
    decide: async (goal, input) => {
      const data = input as Result
      if (data.cards) return { notes: data.cards.map((_: Result, i: number) => i), keywords: ['不应拓展'] }
      assert.match(goal, /只回复明确/)
      assert.deepEqual(data.templates, [[1, '第一条'], [2, reply]])
      return { decisions: data.comments.map((c: Result) =>
        ({ index: c.index, template: c.text === '只看看' ? 0 : 2, expand: false, ...invalid })) }
    },
  })
  return { s, taskId, project, task, start, execute, calls, tool, events, config, folder }
}

test('抖音定向留言有独立动作目录、平台话术和授权，旧组件及只读采集均不可代发', async t => {
  const { s, taskId, task, project, config, start, folder } = setup(t)
  assert.equal(dyProfileId('https://www.douyin.com/user/' + account + '?share=1'), account)
  assert.equal(dyProfileId('https://www.douyin.com.evil/user/user'), undefined)
  assert.equal(dyProfileId('self'), undefined)
  const standard = standardFor('douyin_comment')!
  assert.equal(standard.name, templates.dy_comment.name)
  assert.deepEqual(new Set(standard.steps.flatMap(s => s.ops)), new Set(standard.actions.map(a => a.id)))
  assert.ok(standard.steps.every(s => s.decision && s.readback && s.skip && s.stop))
  assert.match(standardFor('douyin_leads')!.steps.map(s => s.decision).join(''), /只读采集/)
  assert.equal(task.limit, 10)
  assert.deepEqual(task.params, { perNoteLimit: 5 })
  assert.throws(() => command(s, { op: 'task', task: { ...config, mode: 'script' } }), /判断/)
  assert.throws(() => command(s, { op: 'task', task: { ...config, params: { message: '替换' } } }))
  project.dyReplies = []
  assert.throws(start, /抖音评论回复话术/)
  project.dyReplies = [reply]
  s.components[0].files = []
  assert.throws(start, /更新/)
  assert.equal(s.orders.length + s.plans.length, 0)
  s.components[0].files.push('dy-comments.js')
  const o = start()
  project.dyReplies[0] = '新项目话术'
  assert.deepEqual(o.project.dyReplies, [reply])
  assert.equal(o.project.xhsReplies, undefined)
  assert.equal(o.project.xhsKeywords, undefined)
  const create = () => createTool(o, folder, join(process.cwd(), 'components/ego'), AbortSignal.timeout(2000))
  const action = await create()
  for (const op of ['follow', 'message', 'post', 'comment']) await assert.rejects(action(op), /未在执行单中授权/)
  await assert.rejects(action('reply_comment', { selfUserId: account, template: 1, text: '新项目话术' }), /话术/)
  o.write = false
  await assert.rejects((await create())('reply_comment'), /未在执行单中授权/)
  command(s, { op: 'task', task: { ...config, kind: 'dy_leads' } })
  assert.throws(() => command(s, { op: 'run', taskId: s.tasks[0].id, write: true }), /只允许读取/)
})

test('抖音留言也允许 write:false 只读预演', (t) => {
  const { s, taskId } = setup(t)
  const preview = command(s, { op: 'run', taskId, write: false })
  assert.equal(preview.length, 1)
  assert.equal(preview[0].write, false)
  assert.equal(preview[0].task.kind, 'dy_comment')
})

test('只选有明确需求的目标，按作品去重、按编号原文发送，回执跨平台隔离', async t => {
  const { s, task, start, execute, calls, events, project } = setup(t)
  task.params = { keyword, perNoteLimit: 1 }
  const o = start()
  assert.deepEqual(await execute(o), { sent: 2, uncertain: 0 })
  assert.deepEqual(calls.filter(r => r.op === 'reply_comment').map(r => [r.comment_id, r.text]), [['r1', reply], ['r4', reply]])
  assert.deepEqual(calls.filter(r => r.op === 'search').map(r => r.keyword), [keyword])
  assert.ok(!calls.some(r => ['follow', 'message', 'sort_notes'].includes(r.op)))
  assert.ok(events.every(e => !e.xhs && !e.leads))
  const send = (event: Progress, seq: number) => report(s, 'pc', { ...event, seq, status: 'running', id: o.id, attempt: o.attempts[0].id })
  assert.throws(() => send({ stats: { sent: 1 }, step: 4, message: '假计数' }, 1), /明细/)
  for (const [i, e] of events.entries()) {
    if (e.dy?.contact) {
      const { contact } = e.dy
      assert.throws(() => send({ ...e, dy: undefined, xhs: e.dy }, i + 1))
      assert.throws(() => send({ ...e, dy: { contact: { ...contact, template: 99 } } }, i + 1), /话术/)
    }
    send(e, i + 1)
  }
  assert.equal(s.leads.length, 0)
  assert.equal(s.contacts.length, 2)
  assert.ok(s.contacts.every(c => c.platform === '抖音' && c.replyText === reply && c.template === 2))
  assert.deepEqual(s.dyHistory?.[project.id], [first, second])
  assert.equal(s.xhsHistory, undefined)
  assert.deepEqual(publicContacts(s).contacts, s.contacts)
  assert.equal(publicContacts(s).dyHistory, undefined)
})

test('同作品同人不重复，跨设备领取可读取该作品已核实的用户摘要', async t => {
  const { s, start, execute, calls, events } = setup(t)
  const o = start()
  await execute(o)
  assert.deepEqual(calls.filter(r => r.op === 'reply_comment').map(r => r.comment_id), ['r1', 'r3', 'r4', 'r5'])
  for (const [i, p] of events.entries()) {
    report(s, 'pc', { ...p, seq: i + 1, status: 'running', id: o.id, attempt: o.attempts[0].id })
    if (p.dy?.contact) break
  }
  assert.deepEqual(forDevice(s, o, s.devices[0])?.dyAnswered, { [first]: [digest(first + '|one')] })
})

test('续领沿用摘要，目标变化时不误记为未决', async t => {
  const { s, start, tool, execute, calls, events } = setup(t)
  const o = start()
  o.dyAnswered = { [first]: [digest(first + '|one')] }
  const result = await execute(o, async (op, args) => op === 'reply_comment' && args?.comment_id === 'r4'
    ? { beforeSubmit: true, skipTarget: true } : tool(op, args))
  assert.equal(result.sent, 2)
  assert.ok(events.some(p => p.dy?.cancelled === second && !p.stats.uncertain))
  assert.deepEqual(calls.filter(r => r.op === 'reply_comment').map(r => r.comment_id), ['r3', 'r5'])
  events.forEach((p, i) => report(s, 'pc', { ...p, seq: i + 1, status: 'running', id: o.id, attempt: o.attempts[0].id }))
  assert.equal(s.orders[0].dyPending, undefined)
})

test('抖音拒绝自拟文字、越界编号和错误父评论，未决作品跨轮禁止重发', async t => {
  const { s, start, execute, tool, calls, events } = setup(t)
  const o = start()
  for (const invalid of [{ text: '改写' }, { template: 99 }])
    await assert.rejects(execute(o, tool, invalid), /格式|编号/)
  assert.ok(!calls.some(r => r.op === 'reply_comment'))
  events.length = 0
  await assert.rejects(execute(o, async (op, args) => {
    const res = await tool(op, args)
    return op === 'reply_comment' ? { ...res, reply_to: 'other' } : res
  }), /人工确认/)
  assert.equal(events.at(-1)?.stats.uncertain, 1)
  assert.equal(events.at(-1)?.stats.sent, 0)
  events.forEach((p, i) => report(s, 'pc', { ...p, seq: i + 1, status: 'running', id: o.id, attempt: o.attempts[0].id }))
  assert.equal(s.orders[0].dyPending, first)
  assert.equal(publicContacts(s).orders[0].dyPending, undefined)
  assert.ok(forDevice(s, o, s.devices[0])?.processedNotes?.includes(first))
  await assert.rejects(execute(o), /人工核对/)
  assert.equal(calls.filter(r => r.op === 'reply_comment').length, 1)
})

test('抖音展开回复后仍把主评论交给模型判断，确认无旧回复后才发送', async t => {
  const { folder, task, start, tool, events } = setup(t)
  task.limit = 1
  task.params = { keyword, perNoteLimit: 1 }
  const o = start()
  const actions: Result[] = []
  let expanded = false
  const action: Tool = async (op, params = {}) => {
    actions.push({ op, ...params })
    if (op === 'read_comments') return {
      note_id: params.expectedNoteId,
      comments: expanded
        ? [row('target', 'u1', '办公室多大', { can_expand: false }),
            row('author-reply', 'author', '私', { is_sub: true, parent_comment_id: 'target' })]
        : [row('target', 'u1', '办公室多大', { can_expand: true })],
    }
    if (op === 'expand_replies') {
      expanded = true
      return { expanded: true }
    }
    return tool(op, params)
  }
  const result = await run({
    folder, order: o, tool: action, scripts: folder, signal: AbortSignal.timeout(5000),
    model: { url: '' }, progress: async p => { events.push(p) },
    decide: async (goal, input) => {
      const data = input as Result
      if (data.cards) return { notes: [0], keywords: [] }
      assert.match(goal, /作者回复/)
      if (!expanded) {
        assert.deepEqual(data.comments.map((r: Result) => r.text), ['办公室多大'])
        assert.equal(data.comments[0].canReply, true)
        return { decisions: [{ index: 0, template: 0, expand: true }] }
      }
      assert.deepEqual(data.comments.map((r: Result) => r.text), ['办公室多大', '私'])
      assert.equal(data.comments[0].canReply, true)
      assert.equal(data.comments[0].canExpand, false)
      return { decisions: [{ index: 0, template: 2, expand: false }] }
    },
  })
  assert.deepEqual(result, { sent: 1, uncertain: 0 })
  const expandedAt = actions.findIndex(r => r.op === 'expand_replies' && r.comment_id === 'target')
  const repliedAt = actions.findIndex(r => r.op === 'reply_comment' && r.comment_id === 'target')
  assert.ok(expandedAt >= 0 && repliedAt > expandedAt)
  assert.equal(actions[repliedAt].text, reply)
})

test('抖音直接选话术时也先展开目标讨论，展开后见本人旧回复就不提交', async t => {
  const { folder, task, start, tool, events } = setup(t)
  task.limit = 1
  task.params = { keyword, perNoteLimit: 1 }
  const o = start()
  const actions: Result[] = []
  let expanded = false
  let selectedCards = false
  const action: Tool = async (op, params = {}) => {
    actions.push({ op, ...params })
    if (op === 'read_comments') return {
      note_id: params.expectedNoteId,
      comments: expanded
        ? [row('target', 'u1', '办公室多大', { can_expand: false, has_our_reply: true }),
            row('our-old-reply', account, reply, { is_sub: true, parent_comment_id: 'target' })]
        : [row('target', 'u1', '办公室多大', { can_expand: true })],
    }
    if (op === 'expand_replies') {
      expanded = true
      return { expanded: true }
    }
    return tool(op, params)
  }
  const result = await run({
    folder, order: o, tool: action, scripts: folder, signal: AbortSignal.timeout(5000),
    model: { url: '' }, progress: async p => { events.push(p) },
    decide: async (_goal, input) => {
      const data = input as Result
      if (data.cards) {
        if (selectedCards) return { notes: [], keywords: [] }
        selectedCards = true
        return { notes: [0], keywords: [] }
      }
      return { decisions: [{ index: 0, template: 2, expand: false }] }
    },
  })
  assert.deepEqual(result, { sent: 0, uncertain: 0 })
  assert.ok(actions.some(r => r.op === 'expand_replies' && r.comment_id === 'target'))
  assert.ok(!actions.some(r => r.op === 'reply_comment'))
})
