import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WorkBuddy } from '../apps/client/workbuddy.ts'
import { claim, command, report } from '../packages/core/domain.ts'
import { emptyState } from '../packages/core/model.ts'
import { ActionFailure, createTool, notSubmitted, ScrollFailure, type Result, type Tool } from '../packages/runtime/ego.ts'
import type { Decide } from '../packages/runtime/hermes.ts'
import { run, type Progress } from '../packages/runtime/run.ts'

const ids = ['a', 'b', 'c'].map((c) => c.repeat(24))
const selfId = 'd'.repeat(24)
const row = (comment_id: string, user_id: string, extra = {}) => ({
  comment_id,
  user_id,
  nickname: '同名',
  text: '询价原文',
  ...extra,
})

function fixture(write = true, limit = 3, perNoteLimit?: number) {
  const s = emptyState()
  s.components.push({
    version: 'test',
    active: true,
    files: ['xhs-comments.js', 'workbuddy-mcp.cjs'],
    published: s.now,
  })
  s.devices.push({
    id: 'pc',
    name: '测试',
    version: 'test',
    component: 'test',
    autoUpdate: true,
    lastSeen: s.now,
    os: 'win32',
    group: '',
    paused: false,
    bots: ['default'],
    env: {},
    profiles: ['p'],
  })
  command(s, {
    op: 'project',
    project: {
      name: '测试',
      keywords: ['音乐'],
      xhsReplies: ['话术一', '话术二，原样发送'],
      accounts: [{ platform: '小红书', profile: 'p', account: selfId }],
    },
  })
  command(s, {
    op: 'task',
    task: { kind: 'xhs_leads', projectId: s.projects[0].id, name: '留言', limit, params: { perNoteLimit } },
  })
  const dispatch = () => {
    command(s, { op: 'run', taskId: s.tasks[0].id, write: true })
    const order = claim(s, 'pc')!
    // 仅在本地模拟执行器中覆盖授权，项目不提供试运行入口。
    order.write = write
    return order
  }
  const o = dispatch()
  const folder = mkdtempSync(join(tmpdir(), 'beacon-xhs-'))
  const events: Progress[] = []
  const actions: Result[] = []
  const noteRows = [
    [
      row('author', 'author'),
      row('mine', selfId),
      row('old', 'answered', { has_our_reply: true }),
      row('again', 'answered'),
      row('c1', 'one', { can_expand: true }),
      row('c2', 'one'),
      row('missing', ''),
    ],
    [row('c3', 'one'), row('c4', 'two')],
    [row('c5', 'three')],
  ]
  const tool: Tool = async (op, p = {}) => {
    actions.push({ op, ...p })
    switch (op) {
      case 'check':
        return { self_user_id: selfId }
      case 'list_notes':
        return { notes: ids.map((note_id) => ({ note_id })), end: true }
      case 'open_note':
        return { note_id: p.note_id, author_id: 'author' }
      case 'read_comments':
        return { note_id: p.expectedNoteId, comments: noteRows[ids.indexOf(String(p.expectedNoteId))] }
      case 'expand_replies':
        noteRows[0].push(row('sub', 'two', { is_sub: true, parent_comment_id: 'c1' }))
        return { expanded: true }
      case 'scroll_comments':
        return { end: true }
      case 'reply_comment':
        return {
          posted: true,
          our_comment_id: 'posted-' + p.comment_id,
          reply_text: p.text,
          note_id: p.expectedNoteId,
          target: { comment_id: p.comment_id, user_id: p.expectedUserId },
        }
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
    if (d.cards) return { notes: d.cards.map((_: unknown, index: number) => index), keywords: ['声乐'] }
    assert.equal(d.templates, undefined)
    assert.ok(d.project)
    assert.match(_goal, /同行/)
    assert.ok(d.comments.every((r: Result) => typeof r.nickname === 'string'))
    return {
      decisions: d.comments.map((r: Result) => ({ index: r.index, reply: 'AI 生成回复 ' + r.index, expand: r.canExpand })),
    }
  }
  const execute = (action = tool, model = decide, beforeAction?: (op: string, args: Result) => Promise<void>) =>
    run({
      order: o,
      folder,
      tool: action,
      beforeAction,
      decide: model,
      scripts: folder,
      signal: AbortSignal.timeout(5000),
      model: { url: '' },
      progress: async (e) => {
        events.push(e)
      },
    })
  return { s, o, folder, dispatch, events, actions, noteRows, execute, tool, decide }
}

test('同篇同用户只回复一次、同名不同人及跨篇同用户允许，按 AI 生成文本发送，不回传线索', async () => {
  const { s, o, events, actions, execute, dispatch } = fixture(true, 3, 2)
  assert.deepEqual(await execute(), { sent: 3, uncertain: 0 })
  const replies = actions.filter((a) => a.op === 'reply_comment')
  assert.deepEqual(
    replies.map((a) => a.comment_id),
    ['c1', 'sub', 'c3'],
  )
  assert.ok(replies.every((a) => /^AI 生成回复 \d+$/.test(String(a.text))))
  assert.equal(actions.filter((a) => a.op === 'close_note').length, 2)
  assert.doesNotMatch(JSON.stringify(events.map(e => e.message)), /询价原文|同名|话术二/)
  assert.ok(events.every(e => !e.leads && !JSON.stringify(e.xhs || {}).includes('话术二')))
  const send = (data: object, seq: number, status = 'running') =>
    report(s, 'pc', {
      id: o.id,
      attempt: o.attempts[0].id,
      seq,
      status,
      step: 4,
      message: '完成',
      ...data,
    })
  events.forEach((event, i) => send(event, i + 1))
  const confirmation = events.findIndex(e => !!e.xhs?.contact)
  send(events[confirmation], confirmation + 1)
  assert.equal(s.contacts.length, 3)
  assert.deepEqual(s.contacts.map(c => [c.ordinal, c.commentId, c.userId, c.parentCommentId]), [
    [3, 'c3', 'one', undefined], [2, 'sub', 'two', 'c1'], [1, 'c1', 'one', undefined],
  ])
  assert.ok(s.contacts.every(c => c.orderId === o.id && c.attemptId === o.attempts[0].id &&
    c.source === 'receipt' && c.commentText === '询价原文' && /^AI 生成回复 \d+$/.test(c.replyText) &&
    c.keyword === '音乐' && c.replyId === 'posted-' + c.commentId && c.nickname === '同名'))
  assert.throws(
    () =>
      send(
        { leads: [{ commentId: 'c', text: '数据', url: 'https://www.xiaohongshu.com/' }] },
        events.length + 1,
      ),
    /不接受线索/,
  )
  send({}, events.length + 1, 'done')
  assert.equal(s.leads.length, 0)
  assert.equal(s.orders[0].stats.sent, 3)
  assert.deepEqual(s.projects[0].xhsKeywords, ['声乐'])
  assert.deepEqual(dispatch().processedNotes, ids.slice(0, 2))
})

test('仅新增成功回执能写入联系记录，保留失败前的明细，旧版累计统计仍可回传', async () => {
  const { s, o, execute, events } = fixture()
  await execute()
  const e = events.find(r => r.xhs?.contact)!
  const c = e.xhs!.contact!
  const push = (data: object, seq = 1) => report(s, 'pc', {
    ...e, id: o.id, attempt: o.attempts[0].id, seq, status: 'running', ...data,
  })
  for (const invalid of [
    { stats: { sent: 1, uncertain: 1 } }, { stats: { sent: 0, uncertain: 0 } },
    { xhs: { contact: { ...c, template: 99 } } }, { xhs: { contact: { ...c, userId: selfId } } },
    { xhs: { contact: { ...c, replyText: undefined } } }, { xhs: { contact: { ...c, replyText: 'x'.repeat(301) } } },
    { step: 2 }, { status: 'failed' },
  ]) assert.throws(() => push(invalid))
  assert.equal(s.contacts.length, 0)
  push({})
  assert.throws(() => push({ stats: { sent: 2, uncertain: 0 } }, 2), /重复/)
  push({ xhs: undefined, stats: { sent: 2, uncertain: 0 }, status: 'waiting' }, 2)
  assert.equal(s.contacts.length, 1)
  assert.equal(s.orders[0].stats.sent, 2)
  assert.equal(s.orders[0].status, 'waiting')
})

test('默认每篇最多 3 条，换篇继续，达到总目标立即收尾', async () => {
  const { o, noteRows, execute, actions } = fixture(true, 7)
  assert.equal(o.task.params.perNoteLimit, 3)
  noteRows[0] = Array.from({ length: 10 }, (_, i) => row('r' + i, 'u' + i))
  noteRows[1] = Array.from({ length: 10 }, (_, i) => row('s' + i, 'v' + i))
  noteRows[2] = [row('t0', 'w0')]
  assert.equal((await execute()).sent, 7)
  assert.deepEqual(ids.map(id => actions.filter((a) => a.op === 'reply_comment' && a.expectedNoteId === id).length), [3, 3, 1])
  assert.equal(actions.at(-1)?.op, 'end')
})

test('空评论笔记立即关闭跳过不触发滚动，之后仍能跑满 3 条额度', async () => {
  const { o, noteRows, execute, actions, events } = fixture(true, 3, 3)
  noteRows[0] = []
  noteRows[1] = Array.from({ length: 60 }, (_, i) => row('z' + i, 'v' + i))
  assert.deepEqual(await execute(), { sent: 3, uncertain: 0 })
  assert.ok(events.some(e => e.message.includes('本篇无评论') && e.xhs?.completed === ids[0]))
  assert.equal(actions.filter(a => a.op === 'close_note' && a.expectedNoteId === ids[0]).length, 1)
  assert.equal(actions.filter(a => a.op === 'scroll_comments' && a.expectedNoteId === ids[0]).length, 0)
  assert.equal(actions.filter(a => a.op === 'reply_comment' && a.expectedNoteId === ids[1]).length, 3)
})

test('预演只读，不写已处理记录，动作白名单和话术快照独立拦截越权', async () => {
  const { o, events, execute, actions, folder } = fixture(false, 1)
  assert.equal((await execute()).sent, 0)
  assert.ok(!actions.some((a) => a.op === 'reply_comment'))
  assert.ok(events.every((e) => !e.leads && !e.xhs))
  const create = () => createTool(o, folder, join(process.cwd(), 'components/ego'), AbortSignal.timeout(1000))
  const preview = await create()
  await assert.rejects(preview('reply_comment', { armed: true }), /未在执行单中授权/)
  o.write = true
  const actual = await create()
  await assert.rejects(actual('reply_comment', { template: 1, text: '生成内容', selfUserId: selfId }), /话术/)
  await assert.rejects(actual('message'), /未在执行单中授权/)
})

test('拒绝越界、空、超长、换行或照抄固定话术的生成回复，校验整批后才允许操作', async () => {
  for (const bad of [{ reply: '' }, { reply: '字'.repeat(301) },
    { reply: '第一行\n第二行' }, { reply: '话术二，原样发送' }, { template: 1 }, { index: 100 }]) {
    const { execute, actions, tool, decide } = fixture()
    await assert.rejects(
      execute(tool, async (g, d) =>
        (d as Result).cards
          ? decide(g, d)
          : { decisions: [{ index: 3, reply: 'AI 合法回复', expand: false }, { index: 4, ...bad, expand: false }] },
      ),
      /格式|编号|话术/,
    )
    assert.ok(!actions.some((a) => a.op === 'reply_comment'))
  }
  const { execute, tool, actions } = fixture()
  await assert.rejects(
    execute((op, p) =>
      op === 'read_comments' ? Promise.resolve({ note_id: ids[1], comments: [] }) : tool(op, p),
    ),
    /归属/,
  )
  assert.ok(!actions.some((a) => a.op === 'reply_comment'))
})

test('未核实回执直接跳过，不阻止后续机会；预先处理过的笔记直接跳过', async () => {
  const { o, execute, events, actions, tool } = fixture(true, 1)
  o.processedNotes = [ids[0]]
  const stats = await execute((op, p) =>
    op === 'reply_comment' ? Promise.resolve({ posted: true }) : tool(op, p),
  )
  assert.deepEqual(stats, { sent: 0, uncertain: 0 })
  assert.equal(events.at(-1)?.stats.uncertain, 0)
  assert.ok(events.some(e => e.message.includes('已忽略并跳过本条') && e.issue?.code === 'submitUnconfirmed'))
  assert.ok(!actions.some(a => a.op === 'open_note' && a.note_id === ids[0]))
  assert.ok(actions.some(a => a.op === 'close_note' && a.expectedNoteId === ids[1]))
})

test('WorkBuddy 能接收选卡和 AI 回复正文，无法在判断中夹带额外字段', async () => {
  const { o } = fixture()
  const buddy = new WorkBuddy()
  const ask = buddy.decide(o, AbortSignal.timeout(3000))
  for (const result of [
    { notes: [1], keywords: ['吉他'] },
    { decisions: [{ index: 0, reply: 'AI 定制回复', expand: false }] },
  ]) {
    const promise = ask(JSON.stringify(result), {})
    const q = await buddy.next(0)
    assert.equal(q.state, 'decision')
    assert.throws(() => buddy.reply(q.id, { ...result, text: '改写' }))
    buddy.reply(q.id, result)
    assert.deepEqual(await promise, result)
  }
})

test('原评论消失仅跳过本条，编辑器异常可安全重试，均不记为未决发送', async () => {
  const { execute, tool, actions, events } = fixture(true, 1)
  await assert.rejects(
    execute((op, p) =>
      op === 'reply_comment' ? Promise.resolve({ beforeSubmit: true, code: 'editorMissing' }) : tool(op, p),
    ),
    /未提交留言/,
  )
  assert.deepEqual(events.at(-1)?.stats, { sent: 0, uncertain: 0 })
  const stats = await execute((op, p) =>
    op === 'reply_comment' && p?.comment_id === 'c1'
      ? Promise.resolve({ beforeSubmit: true, skipTarget: true, code: 'notFound' })
      : tool(op, p),
  )
  assert.deepEqual(stats, { sent: 1, uncertain: 0 })
  assert.deepEqual(
    actions.filter((a) => a.op === 'reply_comment').map((a) => a.comment_id),
    ['c2'],
  )
})

test('小红书输入未稳定且已确认取消时跳过一条，继续下一条并只记录已核实回复', async () => {
  const { o, execute, events, tool } = fixture(true, 4)
  o.stats = { sent: 3, uncertain: 0 }
  const tried: unknown[] = []
  const stats = await execute(async (op, p) => {
    if (op === 'reply_comment') {
      tried.push(p?.comment_id)
      if (p?.comment_id === 'c1') return { beforeSubmit: true, skipTarget: true, canceled: true,
        code: 'valueNotStuck', reason: 'empty' }
    }
    return tool(op, p)
  })
  assert.deepEqual(tried, ['c1', 'c2'])
  assert.deepEqual(stats, { sent: 4, uncertain: 0 })
  assert.ok(events.some(e => e.message.includes('valueNotStuck') && e.stats.uncertain === 0))
  assert.equal(events.filter(e => e.xhs?.contact).length, 1)
})

test('取消未核实不继续，提交回执矛盾不解锁重发', async () => {
  const { execute, tool, events } = fixture(true, 1)
  let tried = 0
  await assert.rejects(execute(async (op, args) => {
    if (op !== 'reply_comment') return tool(op, args)
    tried++
    return { beforeSubmit: true, code: 'valueNotStuck', skipTarget: true, canceled: false }
  }), /未提交留言/)
  assert.equal(tried, 1)
  assert.equal(events.at(-1)?.stats.uncertain, 0)
})

test('提交回执未确认直接跳过本条并继续其它机会，不计额度也不算失败', async () => {
  const { execute, tool, events, actions } = fixture(true, 1)
  const tried: string[] = []
  const stats = await execute(async (op, args: Result = {}) => {
    if (op !== 'reply_comment') return tool(op, args)
    tried.push(args.comment_id)
    if (args.comment_id === 'c1') return { code: 'submitUnconfirmed', needs_check: true }
    return tool(op, args)
  })
  assert.deepEqual(stats, { sent: 1, uncertain: 0 })
  assert.deepEqual(tried, ['c1', 'c3'])
  assert.ok(events.some(e => e.issue?.code === 'submitUnconfirmed' && e.issue.commentId === 'c1'))
  const contacts = events.filter(e => e.xhs?.contact)
  assert.equal(contacts.length, 1)
  assert.equal(contacts[0].xhs?.contact?.commentId, 'c3')
  assert.ok(actions.some(a => a.op === 'close_note'))
})

test('createTool 抛出的 submitUnconfirmed 同样跳过并继续，不阻塞后续机会', async () => {
  const { execute, tool, events } = fixture(true, 1)
  const stats = await execute(async (op, args: Result = {}) => {
    if (op === 'reply_comment' && args.comment_id === 'c1')
      throw new ActionFailure('submitUnconfirmed', 'submitUnconfirmed，请人工核对')
    return tool(op, args)
  })
  assert.deepEqual(stats, { sent: 1, uncertain: 0 })
  assert.ok(events.some(e => e.issue?.code === 'submitUnconfirmed'))
  assert.equal(events.filter(e => e.xhs?.contact).length, 1)
})

test('上次未确认的 uncertain 标记按忽略处理并可以继续', async () => {
  const { o, execute } = fixture(true, 1)
  o.stats = { sent: 0, uncertain: 1 }
  const stats = await execute()
  assert.deepEqual(stats, { sent: 1, uncertain: 0 })
})

test('未决证据优先于 beforeSubmit，目标变化、账号风险和未清草稿均不给重试', async () => {
  for (const evidence of [
    { posted: true }, { our_comment_id: 'r1' }, { uncertain: 1 }, { needs_check: true },
    { mayHaveSubmitted: true }, { code: 'submitUnconfirmed' }, { followUp: { code: 'unconfirmed' } },
  ]) assert.equal(notSubmitted({ beforeSubmit: true, ...evidence }), false)
  for (const evidence of [{ reason: 'draft' }, { reason: 'changed' }, { stop: true }, { risk: 'rate' },
    { canceled: false }, { code: 'accountMismatch' }]) {
    const { execute, tool, decide } = fixture(true, 1)
    let writes = 0
    await assert.rejects(execute(async (op, args) => {
      if (op !== 'reply_comment') return tool(op, args)
      writes++
      return { beforeSubmit: true, code: 'valueNotStuck', skipTarget: true, canceled: true, ...evidence }
    }, (goal, input) => {
      assert.notEqual((input as Result).kind, 'retry')
      return decide(goal, input)
    }, async () => {}), /未提交留言/)
    assert.equal(writes, 1)
  }
})

test('滚动失败时只允许显式重试一次，未读完的笔记不记完成', async () => {
  for (const choice of ['skip', 'retry', 'retryThenSkip']) {
    const { execute, tool, events, decide, actions } = fixture(true, 2)
    let attempts = 0, asked = 0
    await execute(async (op, args) => {
      if (op === 'scroll_comments' && args?.expectedNoteId === ids[0]) {
        attempts++
        if (attempts === 1 || choice === 'retryThenSkip') throw new ScrollFailure('scrollBlocked')
      }
      return tool(op, args)
    }, (goal, input) => {
      const d = input as Result
      if (d.kind === 'retry') {
        asked++
        assert.equal(d.op, 'scroll_comments')
        return Promise.resolve({ action: choice === 'skip' ? 'skip' : 'retry' })
      }
      if (d.comments && attempts === 0) return Promise.resolve({ decisions: [] })
      return decide(goal, input)
    }, async () => {})
    assert.equal(attempts, choice === 'skip' ? 1 : 2)
    assert.equal(asked, 1)
    assert.equal(events.some(e => e.xhs?.completed === ids[0]), choice === 'retry')
    assert.equal(actions.filter(a => a.op === 'close_note' && a.expectedNoteId === ids[0]).length, 1)
  }
})

test('手动模式允许所有未提交的瞬时动作失败重试一次，永久错误不询问', async () => {
  const transient = fixture(true, 1)
  let searches = 0
  const asks: string[][] = []
  const stats = await transient.execute(async (op, args = {}) => {
    if (op === 'search' && ++searches === 1)
      throw new ActionFailure('exception', 'exception：网络超时，请人工核对')
    return transient.tool(op, args)
  }, async (goal, input) => {
    const d = input as Result
    if (d.kind === 'retry') {
      asks.push([d.op, d.code, String(d.transient), String(d.remainingRetries)])
      return { action: 'retry' }
    }
    return transient.decide(goal, input)
  }, async () => {})
  assert.equal(searches, 2)
  assert.deepEqual(transient.events.filter(e => e.issue).map(e => e.issue), [
    { op: 'search', code: 'exception', detail: 'exception：网络超时，请人工核对' },
  ])
  assert.deepEqual(asks, [['search', 'exception', 'true', '1']])
  assert.equal(stats.sent, 1)
  assert.ok(transient.events.some((e) => /等待选择重试或跳过/.test(e.message)))

  const blocked = fixture(true, 1)
  let searchCalls = 0
  await assert.rejects(blocked.execute(async (op, args = {}) => {
    if (op === 'search') {
      searchCalls++
      throw new ActionFailure('blocked', 'blocked，请人工核对')
    }
    return blocked.tool(op, args)
  }, async (goal, input) => {
    if ((input as Result).kind === 'retry') throw Error('永久错误不应询问重试')
    return blocked.decide(goal, input)
  }, async () => {}), /blocked/)
  assert.equal(searchCalls, 1)
})

test('回复未提交的目标校验/回复图标瞬时错误可重试一次，取消未确认仍不重试', async () => {
  for (const code of ['targetMismatch', 'replyIconMissing']) {
    const { execute, tool, decide } = fixture(true, 1)
    let hits = 0
    const asks: string[][] = []
    const stats = await execute(async (op, args = {}) => {
      if (op === 'reply_comment' && args.comment_id === 'c1' && ++hits === 1)
        return { beforeSubmit: true, skipTarget: false, canceled: true, code }
      return tool(op, args)
    }, async (goal, input) => {
      const d = input as Result
      if (d.kind === 'retry') {
        asks.push([d.op, d.code, String(d.canceled)])
        return { action: 'retry' }
      }
      return decide(goal, input)
    }, async () => {})
    assert.equal(stats.sent, 1)
    assert.equal(hits, 2)
    assert.deepEqual(asks, [['reply_comment', code, 'true']])
  }

  const thrown = fixture(true, 1)
  let thrownHits = 0
  const thrownStats = await thrown.execute(async (op, args = {}) => {
    if (op === 'reply_comment' && args.comment_id === 'c1' && ++thrownHits === 1)
      return { beforeSubmit: true, code: 'exception', message: 'Timeout' }
    return thrown.tool(op, args)
  }, async (goal, input) => {
    const d = input as Result
    if (d.kind === 'retry') return { action: 'retry' }
    return thrown.decide(goal, input)
  }, async () => {})
  assert.equal(thrownStats.sent, 1)
  assert.equal(thrownHits, 2)
  assert.deepEqual(thrown.events.find(e => e.issue)?.issue, {
    op: 'reply_comment', commentId: 'c1', noteId: ids[0], code: 'exception', detail: 'message=Timeout',
  })

  const unsafe = fixture(true, 1)
  let hits = 0
  await assert.rejects(unsafe.execute(async (op, args = {}) => {
    if (op === 'reply_comment' && args.comment_id === 'c1') {
      hits++
      return { beforeSubmit: true, skipTarget: false, canceled: false, code: 'replyIconMissing' }
    }
    return unsafe.tool(op, args)
  }, async (goal, input) => {
    if ((input as Result).kind === 'retry') throw Error('取消未确认不应询问重试')
    return unsafe.decide(goal, input)
  }, async () => {}), /未提交留言/)
  assert.equal(hits, 1)
})

test('小红书留言回执保留正文换行与动作错误，重传不增加回执、异常和计数', async () => {
  const { s, o, execute, tool, events } = fixture(true, 1)
  const body = '第一段\n第二段 ' + '正文'.repeat(1300)
  await execute(async (op, args) => {
    if (op === 'open_note') return { ...await tool(op, args), desc: body }
    if (op === 'reply_comment' && args?.comment_id === 'c1')
      return { beforeSubmit: true, code: 'targetMismatch', skipTarget: true, detail: '原评论文字已变化' }
    return tool(op, args)
  })
  for (const [i, e] of events.entries()) {
    const event = { ...e, seq: i + 1, id: o.id, attempt: o.attempts[0].id, status: 'running' }
    report(s, 'pc', event)
    report(s, 'pc', event)
  }
  const logs = s.orders[0].attempts[0].logs
  assert.equal(logs.filter(l => l.issue).length, 1)
  assert.equal(logs.find(l => l.issue)?.issue?.detail, 'detail=原评论文字已变化')
  assert.equal(s.contacts.length, 1)
  assert.equal(s.contacts[0].noteText, body)
  assert.equal(s.orders[0].stats.sent, 1)
})

test('综合连续三屏无新笔记才切换排序，切词后先恢复综合', async () => {
  const { execute, tool, o } = fixture(true, 1)
  o.project.keywords.push('声乐')
  const seen: string[] = []
  let sort = '综合'
  const result = await execute(async (op, p = {}) => {
    if (op === 'sort_notes') {
      sort = String(p.sort)
      return { ok: true }
    }
    if (op === 'list_notes') {
      seen.push(p.keyword + ' ' + sort)
      if (p.keyword === '音乐') return { notes: [], end: sort !== '综合' }
    }
    if (op === 'scroll_results') return { end: false }
    return tool(op, p)
  })
  assert.deepEqual(seen, [
    '音乐 综合',
    '音乐 综合',
    '音乐 综合',
    '音乐 最多评论',
    '音乐 最新',
    '音乐 最多点赞',
    '音乐 最多收藏',
    '声乐 综合',
  ])
  assert.equal(result.sent, 1)
})
