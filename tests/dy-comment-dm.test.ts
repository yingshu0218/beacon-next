import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { claim, command, report } from '../packages/core/domain.ts'
import { acquisitionSetup } from '../packages/core/acquisition.ts'
import { emptyState, isCommentDmTask, isCommentTask, isDyCommentTask, templates } from '../packages/core/model.ts'
import { publicContacts } from '../apps/server/contact-view.ts'
import { ActionFailure, type Result, type Tool } from '../packages/runtime/ego.ts'
import type { Decide } from '../packages/runtime/hermes.ts'
import { run, type Progress } from '../packages/runtime/run.ts'
import { standardFor } from '../packages/runtime/standard.ts'

const ids = ['7200000000000000001', '7200000000000000002', '7200000000000000003']
const selfId = 'MS4wLjAB_self'
const row = (comment_id: string, user_id: string, extra = {}) => ({
  comment_id,
  user_id,
  nickname: '目标用户',
  text: '想了解重卡充电',
  ...extra,
})

function fixture(write = true, limit = 3, perNoteLimit = 3) {
  const s = emptyState()
  s.components.push({
    version: 'test', active: true, files: ['dy-comments.js', 'workbuddy-mcp.cjs'], published: s.now,
  })
  s.devices.push({
    id: 'pc', name: '测试', version: 'test', component: 'test', autoUpdate: true, lastSeen: s.now,
    os: 'win32', group: '', paused: false, bots: ['default'], env: {}, profiles: ['p'],
  })
  command(s, {
    op: 'project',
    project: {
      purpose: 'acquisition', name: '抖音评论区私信测试', keywords: ['重卡充电'],
      dyReplies: ['一条固定旧话术，不应作为私信使用'],
      accounts: [{ platform: '抖音', profile: 'p', account: selfId }],
    },
  })
  command(s, {
    op: 'task',
    task: { kind: 'dy_comment_dm', projectId: s.projects[0].id, name: '评论区私信', limit, params: { perNoteLimit } },
  })
  command(s, { op: 'run', taskId: s.tasks[0].id, write })
  const order = claim(s, 'pc')!
  const folder = mkdtempSync(join(tmpdir(), 'beacon-dy-comment-dm-'))
  const events: Progress[] = []
  const actions: Result[] = []
  const noteRows: Result[][] = [
    [row('author', 'author'), row('mine', selfId), row('c1', 'one'), row('c2', 'one'), row('c3', 'two')],
    [row('c4', 'one'), row('c5', 'three')],
    [row('c6', 'four')],
  ]
  const tool: Tool = async (op, p = {}) => {
    actions.push({ op, ...p })
    switch (op) {
      case 'check':
        return { self_user_id: selfId }
      case 'list_notes':
        return { notes: ids.map((note_id) => ({ note_id })), end: true }
      case 'open_note':
        return { note_id: p.note_id, author_id: 'author', title: '来源标题' }
      case 'read_comments':
        return { note_id: p.expectedNoteId, comments: noteRows[ids.indexOf(String(p.expectedNoteId))] }
      case 'dm_comment_user':
        return {
          ok: true, code: 'ok', sent: true, message_id: 'message.' + p.comment_id, message_text: p.text,
          note_id: p.expectedNoteId, note_title: '来源标题', posted_at: new Date().toISOString(),
          target: { comment_id: p.comment_id, user_id: p.expectedUserId },
        }
      case 'scroll_comments':
        return { end: true }
      case 'close_note':
      case 'search':
        return { ok: true }
      default:
        throw Error('非授权动作 ' + op)
    }
  }
  const decide: Decide = async (_goal, data) => {
    const d = data as Result
    if (d.cards) return { notes: d.cards.map((_: unknown, index: number) => index), keywords: [] }
    assert.ok(d.project)
    return {
      decisions: d.comments.filter((r: Result) => r.canReply).map((r: Result) => ({
        index: r.index, reply: 'AI 私信 ' + r.index, expand: false,
      })),
    }
  }
  const execute = (action: Tool = tool, model: Decide = decide,
    beforeAction?: (op: string, args: Result) => Promise<void>) => run({
    order, folder, tool: action, decide: model, scripts: folder, signal: AbortSignal.timeout(5000), model: { url: '' },
    progress: async (event) => { events.push(event) }, beforeAction,
  })
  return { s, order, folder, events, actions, noteRows, tool, decide, execute }
}

function sendEvents(s: ReturnType<typeof fixture>['s'], order: ReturnType<typeof fixture>['order'], events: Progress[]) {
  const send = (data: object, seq: number, status = 'running') => report(s, 'pc', {
    id: order.id, attempt: order.attempts[0].id, seq, status, step: 4, message: '完成', ...data,
  })
  events.forEach((event, index) => send(event, index + 1))
  return (data: object = {}) => send(data, events.length + 1, 'done')
}

test('抖音评论区私信模板沿用作品与评论筛选，只调用私信动作并标记 dm 联系记录', async () => {
  assert.equal(templates.dy_comment_dm.name, '抖音评论区私信获客')
  assert.equal(isCommentTask('dy_comment_dm'), true)
  assert.equal(isDyCommentTask('dy_comment_dm'), true)
  assert.equal(isCommentDmTask('dy_comment_dm'), true)
  const f = fixture(true, 3, 2)
  assert.equal(f.order.project.dyReplies?.length, 1, '测试夹具故意保留旧话术，确认不会使用它')
  assert.deepEqual(await f.execute(), { sent: 3, uncertain: 0 })
  const sent = f.actions.filter(a => a.op === 'dm_comment_user')
  assert.deepEqual(sent.map(a => a.comment_id), ['c1', 'c3', 'c5'])
  assert.equal(f.actions.some(a => a.op === 'reply_comment'), false)
  assert.ok(sent.every(a => /^AI 私信 /.test(String(a.text))))
  assert.equal(sent.some(a => String(a.text).includes('固定旧话术')), false)
  assert.ok(f.events.some(e => e.dy?.contact?.replyId === 'message.c1'))
  assert.ok(f.events.some(e => /^AI 私信 \d+$/.test(String(e.dy?.contact?.replyText))))
  assert.ok(f.events.every(e => !e.xhs))

  const done = sendEvents(f.s, f.order, f.events)
  assert.equal(f.s.contacts.length, 3)
  assert.ok(f.s.contacts.every(c => c.channel === 'dm' && c.platform === '抖音' && c.replyId.startsWith('message.')))
  assert.equal(f.s.dyDmHistory?.[f.order.project.id]?.length, 2)
  assert.equal(f.s.dyHistory, undefined)
  assert.equal(publicContacts(f.s).dyDmHistory, undefined)
  done()
  assert.equal(f.s.orders[0].status, 'done')
  assert.equal(f.s.orders[0].stats.sent, 3)
  command(f.s, { op: 'task', task: {
    kind: 'dy_comment_dm', projectId: f.order.project.id, name: '第二单', limit: 2, params: {},
  } })
  command(f.s, { op: 'run', taskId: f.s.tasks[1].id, write: true })
  const next = claim(f.s, 'pc')!
  assert.deepEqual(next.processedNotes, ids.slice(0, 2))
  assert.deepEqual(new Set(next.dyDmAnswered), new Set(['one', 'two', 'three']))
})

test('抖音私信已有历史或草稿未发送时不计数，提交未知也跳过且不重发', async () => {
  const skipped = fixture(true, 2, 3)
  const tried: string[] = []
  const stats = await skipped.execute(async (op, p = {}) => {
    if (op !== 'dm_comment_user') return skipped.tool(op, p)
    tried.push(String(p.comment_id))
    if (p.comment_id === 'c1') return { ok: true, sent: false, beforeSubmit: true, code: 'history', skip: 'history' }
    if (p.comment_id === 'c3') return { ok: true, sent: false, beforeSubmit: true, code: 'draft', skip: 'draft' }
    return skipped.tool(op, p)
  })
  assert.deepEqual(stats, { sent: 2, uncertain: 0 })
  assert.deepEqual(tried, ['c1', 'c3', 'c5', 'c6'])
  assert.ok(skipped.events.some(e => e.message.includes('未发送私信（history）')))
  assert.ok(skipped.events.every(e => e.dy?.contact?.commentId !== 'c1' && e.dy?.contact?.commentId !== 'c3'))

  const unknown = fixture(true, 1, 3)
  let attempts = 0
  const unknownTried: string[] = []
  const uncertain = await unknown.execute(async (op, p = {}) => {
    if (op !== 'dm_comment_user') return unknown.tool(op, p)
    unknownTried.push(String(p.comment_id))
    if (p.comment_id === 'c1') {
      attempts++
      throw new ActionFailure('submitUnconfirmed', 'submitUnconfirmed，请人工核对')
    }
    return unknown.tool(op, p)
  })
  assert.deepEqual(uncertain, { sent: 1, uncertain: 0 })
  assert.equal(attempts, 1)
  assert.deepEqual(unknownTried, ['c1', 'c3'])
  assert.equal(unknown.actions.filter(a => a.op === 'dm_comment_user').length, 1)
  assert.ok(unknown.events.some(e => e.message.includes('新增私信未核实')))
})

test('只读预演不调用私信动作，模板不要求旧固定话术，独立规范包含私信路径', async () => {
  const f = fixture(false, 1, 3)
  assert.deepEqual(await f.execute(), { sent: 0, uncertain: 0 })
  assert.equal(f.actions.some(a => a.op === 'dm_comment_user'), false)
  assert.ok(f.events.every(e => !e.dy?.contact && !e.xhs?.contact))

  const noLegacy = emptyState()
  noLegacy.components.push({ version: 'test', active: true, files: ['dy-comments.js'], published: noLegacy.now })
  noLegacy.devices.push({
    id: 'pc', name: '测试', version: 'test', component: 'test', autoUpdate: true, lastSeen: noLegacy.now,
    os: 'win32', group: '', paused: false, bots: ['default'], env: {}, profiles: ['p'],
  })
  command(noLegacy, { op: 'project', project: {
    purpose: 'acquisition', name: '无旧话术', keywords: ['重卡充电'],
    accounts: [{ platform: '抖音', profile: 'p', account: selfId }],
  } })
  assert.doesNotThrow(() => command(noLegacy, { op: 'task', task: {
    kind: 'dy_comment_dm', projectId: noLegacy.projects[0].id, name: '私信', limit: 1, params: {},
  } }))
  assert.doesNotThrow(() => command(noLegacy, { op: 'run', taskId: noLegacy.tasks[0].id, write: true }))
  const setup = acquisitionSetup(noLegacy, noLegacy.projects[0], noLegacy.tasks[0].id, selfId, 'pc', 'dy_comment_dm')
  assert.equal(setup.task?.kind, 'dy_comment_dm')
  assert.deepEqual(setup.task?.params, { perNoteLimit: 5 })
  assert.equal(setup.accounts.length, 1)
  assert.equal(setup.steps.replies, true)
  assert.equal(setup.steps.task, true)

  const guide = standardFor('douyin_comment_dm')!
  assert.equal(guide.name, '抖音评论区私信获客')
  assert.match(guide.steps.map(s => s.decision).join(''), /点击.*头像|点击.*用户/)
  assert.match(guide.steps.map(s => s.stop).join(''), /禁止重发/)
  assert.ok(guide.steps.some(s => s.ops.includes('click') && /私信/.test(s.label)))
  assert.ok(guide.rules.some(rule => /私信/.test(rule) && /AI/.test(rule)))
})

test('手动私信步骤只确认一次，不再由通用写入路径重复请求授权', async () => {
  const f = fixture(true, 1, 1)
  const calls: string[] = []
  assert.deepEqual(await f.execute(f.tool, f.decide, async (op) => { calls.push(op) }), { sent: 1, uncertain: 0 })
  assert.equal(calls.filter(op => op === 'dm_comment_user').length, 1)
})
