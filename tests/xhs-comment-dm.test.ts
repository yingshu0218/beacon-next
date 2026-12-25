import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { claim, command, report } from '../packages/core/domain.ts'
import { acquisitionSetup } from '../packages/core/acquisition.ts'
import { emptyState, isCommentTask, isXhsCommentTask, templates, type Kind } from '../packages/core/model.ts'
import { publicContacts } from '../apps/server/contact-view.ts'
import { ActionFailure, type Result, type Tool } from '../packages/runtime/ego.ts'
import type { Decide } from '../packages/runtime/hermes.ts'
import { run, type Progress } from '../packages/runtime/run.ts'
import { standardFor } from '../packages/runtime/standard.ts'

const ids = ['a', 'b', 'c'].map((c) => c.repeat(24))
const selfId = 'd'.repeat(24)
const row = (comment_id: string, user_id: string, extra = {}) => ({
  comment_id,
  user_id,
  nickname: '目标用户',
  text: '想了解重卡充电',
  ...extra,
})

function fixture(
  write = true, limit = 3, perNoteLimit = 3, kind: Kind = 'xhs_comment_dm',
  extraParams: Record<string, unknown> = {},
) {
  const s = emptyState()
  s.components.push({
    version: 'test', active: true, files: ['xhs-comments.js', 'workbuddy-mcp.cjs'], published: s.now,
  })
  s.devices.push({
    id: 'pc', name: '测试', version: 'test', component: 'test', autoUpdate: true, lastSeen: s.now,
    os: 'win32', group: '', paused: false, bots: ['default'], env: {}, profiles: ['p'],
  })
  command(s, {
    op: 'project',
    project: {
      purpose: 'acquisition', name: '评论区私信测试', keywords: ['重卡充电'],
      xhsReplies: ['一条固定旧话术，不应作为私信使用'],
      accounts: [{ platform: '小红书', profile: 'p', account: selfId }],
    },
  })
  command(s, {
    op: 'task',
    task: { kind, projectId: s.projects[0].id, name: '评论区私信', limit, params: { perNoteLimit, ...extraParams } },
  })
  command(s, { op: 'run', taskId: s.tasks[0].id, write })
  const order = claim(s, 'pc')!
  const folder = mkdtempSync(join(tmpdir(), 'beacon-xhs-comment-dm-'))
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
        return { note_id: p.note_id, author_id: 'author', title: '来源标题', desc: '笔记正文' }
      case 'read_comments':
        return { note_id: p.expectedNoteId, comments: noteRows[ids.indexOf(String(p.expectedNoteId))] }
      case 'dm_comment_user':
        return {
          ok: true, code: 'ok', sent: true, followed: true, message_id: 'mock.message.' + p.comment_id, message_text: p.text,
          note_id: p.expectedNoteId, note_title: '来源标题', posted_at: new Date().toISOString(),
          target: { comment_id: p.comment_id, user_id: p.expectedUserId },
        }
      case 'scroll_comments':
        return { end: true }
      case 'sort_notes':
        return { unavailable: true }
      case 'close_note':
      case 'end':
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
  const execute = (action: Tool = tool, model: Decide = decide) => run({
    order, folder, tool: action, decide: model, scripts: folder, signal: AbortSignal.timeout(5000), model: { url: '' },
    progress: async (event) => { events.push(event) },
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

test('评论私信模板沿用评论搜索判断，只调用私信动作并在联系记录标记私信', async () => {
  assert.equal(templates.xhs_comment_dm.name, '小红书评论区私信获客')
  assert.equal(isCommentTask('xhs_comment_dm'), true)
  assert.equal(isXhsCommentTask('xhs_comment_dm'), true)
  const f = fixture(true, 3, 2)
  assert.equal(f.order.project.xhsReplies?.length, 1, '测试夹具故意保留旧话术，确认不会使用它')
  assert.deepEqual(await f.execute(), { sent: 3, uncertain: 0 })
  const sent = f.actions.filter(a => a.op === 'dm_comment_user')
  assert.deepEqual(sent.map(a => a.comment_id), ['c1', 'c3', 'c5'])
  assert.equal(f.actions.some(a => a.op === 'reply_comment'), false)
  assert.ok(sent.every(a => /^AI 私信 /.test(String(a.text))))
  assert.equal(sent.some(a => String(a.text).includes('固定旧话术')), false)
  assert.ok(f.events.some(e => e.xhs?.contact?.replyId === 'mock.message.c1'))
  assert.ok(f.events.some(e => /^AI 私信 \d+$/.test(String(e.xhs?.contact?.replyText))))
  assert.ok(f.events.some(e => e.message.includes('发送前已先关注')))

  const done = sendEvents(f.s, f.order, f.events)
  assert.equal(f.s.contacts.length, 3)
  assert.ok(f.s.contacts.every(c => c.channel === 'dm' && c.replyId.startsWith('mock.message.')))
  assert.equal(f.s.xhsDmHistory?.[f.order.project.id]?.length, 2)
  assert.equal(f.s.xhsHistory, undefined)
  assert.equal(publicContacts(f.s).xhsDmHistory, undefined)
  done()
  assert.equal(f.s.orders[0].status, 'done')
  assert.equal(f.s.orders[0].stats.sent, 3)
  command(f.s, { op: 'task', task: {
    kind: 'xhs_comment_dm', projectId: f.order.project.id, name: '第二单', limit: 2, params: {},
  } })
  command(f.s, { op: 'run', taskId: f.s.tasks[1].id, write: true })
  const next = claim(f.s, 'pc')!
  assert.deepEqual(next.processedNotes, ids.slice(0, 2))
  assert.deepEqual(new Set(next.xhsAnswered), new Set(['one', 'two', 'three']))
})

test('已有会话或草稿的未发送结果不计数，继续下一位；提交未知也跳过且不重发', async () => {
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
  assert.ok(skipped.events.every(e => e.xhs?.contact?.commentId !== 'c1' && e.xhs?.contact?.commentId !== 'c3'))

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

test('动作层因已关注跳过当前用户时，不计数且继续下一位', async () => {
  const f = fixture(true, 1, 3)
  let first = true
  const stats = await f.execute(async (op, p = {}) => {
    if (op === 'dm_comment_user' && first) {
      first = false
      return { ok: true, sent: false, beforeSubmit: true, skip: 'alreadyFollowed', code: 'alreadyFollowed' }
    }
    return f.tool(op, p)
  })
  assert.deepEqual(stats, { sent: 1, uncertain: 0 })
  assert.ok(f.events.some(e => e.message.includes('未发送私信（alreadyFollowed）')))
  assert.ok(f.events.some(e => e.xhs?.contact?.commentId === 'c3'))
})

test('只读预演不调用私信动作，模板不要求旧固定话术，独立规范不混入评论动作', async () => {
  const f = fixture(false, 1, 3)
  assert.deepEqual(await f.execute(), { sent: 0, uncertain: 0 })
  assert.equal(f.actions.some(a => a.op === 'dm_comment_user'), false)
  assert.ok(f.events.every(e => !e.xhs?.contact))

  // 夹具没有为 xhs_comment_dm 填写 xhsReplies 时也能建单运行；旧模板的固定话术要求不迁移到新模板。
  const noLegacy = emptyState()
  noLegacy.components.push({ version: 'test', active: true, files: ['xhs-comments.js'], published: noLegacy.now })
  noLegacy.devices.push({
    id: 'pc', name: '测试', version: 'test', component: 'test', autoUpdate: true, lastSeen: noLegacy.now,
    os: 'win32', group: '', paused: false, bots: ['default'], env: {}, profiles: ['p'],
  })
  command(noLegacy, { op: 'project', project: {
    purpose: 'acquisition', name: '无旧话术', keywords: ['重卡充电'],
    accounts: [{ platform: '小红书', profile: 'p', account: selfId }],
  } })
  assert.doesNotThrow(() => command(noLegacy, { op: 'task', task: {
    kind: 'xhs_comment_dm', projectId: noLegacy.projects[0].id, name: '私信', limit: 1, params: {},
  } }))
  assert.doesNotThrow(() => command(noLegacy, { op: 'run', taskId: noLegacy.tasks[0].id, write: true }))
  const setup = acquisitionSetup(noLegacy, noLegacy.projects[0], noLegacy.tasks[0].id, selfId, 'pc', 'xhs_comment_dm')
  assert.equal(setup.task?.kind, 'xhs_comment_dm')
  assert.equal(setup.accounts.length, 1)
  assert.equal(setup.steps.replies, true)
  assert.equal(setup.steps.task, true)

  const guide = standardFor('xiaohongshu_comment_dm')!
  assert.equal(guide.name, '小红书评论区私信获客')
  assert.match(guide.steps.map(s => s.decision).join(''), /点击.*头像|点击用户/)
  assert.match(guide.steps.map(s => s.decision).join(''), /已关注.*跳过/)
  assert.match(guide.steps.map(s => s.decision).join(''), /未关注.*关注.*回读/)
  assert.match(guide.steps.map(s => s.stop).join(''), /禁止重发/)
})

test('小红书私信互关缺少筛选要求或私信语义参考时在动作前拒绝', async () => {
  for (const params of [
    { criteria: '  ', message: '语义参考' },
    { criteria: '符合条件的评论者', message: '  ' },
  ]) {
    assert.throws(() => {
      const s = emptyState()
      s.components.push({ version: 'test', active: true, files: ['xhs-comments.js'], published: s.now })
      s.devices.push({
        id: 'pc', name: '测试', version: 'test', component: 'test', autoUpdate: true, lastSeen: s.now,
        os: 'win32', group: '', paused: false, bots: ['default'], env: {}, profiles: ['p'],
      })
      command(s, { op: 'project', project: {
        purpose: 'acquisition', name: '缺参数', keywords: ['重卡充电'],
        accounts: [{ platform: '小红书', profile: 'p', account: selfId }],
      } })
      command(s, { op: 'task', task: {
        kind: 'xhs_mutual', projectId: s.projects[0].id, name: '互关', limit: 1, params,
      } })
      command(s, { op: 'run', taskId: s.tasks[0].id, write: true })
    }, /请填写业务相关筛选要求|请填写私信语义参考/)
  }
})
