import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { claim, command, report } from '../packages/core/domain.ts'
import { emptyState, type Kind } from '../packages/core/model.ts'
import { ActionFailure, type Result, type Tool } from '../packages/runtime/ego.ts'
import type { Decide } from '../packages/runtime/hermes.ts'
import { run, type Progress } from '../packages/runtime/run.ts'
import { hasMutualFollowInvite } from '../packages/runtime/xhs-mutual-text.ts'

const selfId = 'd'.repeat(24)
const noteId = 'a'.repeat(24)
const row = (comment_id: string, user_id: string, text = '想了解重卡充电') => ({
  comment_id, user_id, nickname: '评论者' + comment_id, text,
})

type Options = {
  limit?: number
  userRelation?: Record<string, string>
  messageSkip?: boolean
  messageFailureBeforeSubmit?: boolean
  userDecisionMessage?: string
  userCandidates?: string[]
  comments?: Result[]
  decideUser?: Decide
}

function fixture(options: Options = {}) {
  const limit = options.limit ?? 1
  const s = emptyState()
  s.components.push({ version: 'test', active: true, files: ['xhs-comments.js'], published: s.now })
  s.devices.push({
    id: 'pc', name: '测试', version: 'test', component: 'test', autoUpdate: true, lastSeen: s.now,
    os: 'win32', group: '', paused: false, bots: ['default'], env: {}, profiles: ['p'],
  })
  command(s, { op: 'project', project: {
    purpose: 'acquisition', name: '互关测试', keywords: ['重卡司机'], description: '重卡充电站',
    audience: '重卡司机', accounts: [{ platform: '小红书', profile: 'p', account: selfId }],
  } })
  command(s, { op: 'task', task: {
    kind: 'xhs_mutual', projectId: s.projects[0].id, name: '小红书互关', limit,
    params: { keyword: '重卡司机', criteria: '重卡司机或车主', message: '看到你在聊重卡，想关注交流' },
  } })
  command(s, { op: 'run', taskId: s.tasks[0].id, write: true })
  const order = claim(s, 'pc')!
  const folder = mkdtempSync(join(tmpdir(), 'beacon-xhs-mutual-'))
  const actions: Result[] = []
  const events: Progress[] = []
  const relations = options.userRelation ?? {}
  const userCandidates = options.userCandidates ?? ['u1']
  let scans = 0
  let homeLabel = ''
  const tool: Tool = async (op, p = {}) => {
    actions.push({ op, ...p })
    if (op === 'mutual_user') {
      switch (p.step) {
        case 'check': return { ok: true, self_user_id: selfId, identity: selfId }
        case 'search_batch': return { ok: true }
        case 'scan': return { ok: true, candidates: scans++ ? [] : userCandidates, end: true }
        case 'scroll_results': return { ok: true, moved: false }
        case 'open_home': {
          const target = String(p.target)
          homeLabel = 'home-' + target
          return {
            ok: true, target, label: homeLabel, relation: relations[target] ?? 'unfollowed', entrance: true,
            nickname: '候选' + target, info: '这是候选的主页简介 ' + target, notes: ['近期笔记 ' + target],
          }
        }
        case 'leave_home': return { ok: true, target: p.target }
        case 'follow_home': return { ok: true, target: p.target, after: 'followed' }
        case 'message':
          if (options.messageFailureBeforeSubmit)
            throw new ActionFailure('SPACE_UNAVAILABLE', 'message popup openedBy unknown', true)
          if (options.messageSkip) return { ok: true, target: p.target, sent: false, skip: 'history' }
          return { ok: true, target: p.target, sent: true, message_id: 'm-' + p.target, message_text: p.track }
        default: throw Error('未知 mutual_user 步骤 ' + String(p.step))
      }
    }
    switch (op) {
      case 'check': return { self_user_id: selfId }
      case 'search': return { ok: true }
      case 'sort_notes': return { unavailable: true }
      case 'list_notes': return { notes: [{ note_id: noteId }], end: true }
      case 'open_note': return { ok: true, note_id: noteId, author_id: 'author', title: '来源笔记', desc: '笔记正文' }
      case 'read_comments': return { note_id: noteId, comments: options.comments ?? [row('c1', 'c1user')] }
      case 'scroll_comments': return { end: true }
      case 'dm_comment_user':
        return {
          ok: true, code: 'ok', sent: true, followed: true, message_id: 'm-' + p.comment_id, message_text: p.text,
          note_id: p.expectedNoteId, note_title: '来源笔记', posted_at: new Date().toISOString(),
          target: { comment_id: p.comment_id, user_id: p.expectedUserId },
        }
      case 'close_note':
      case 'end':
        return { ok: true }
      default:
        throw Error('非授权动作 ' + op)
    }
  }
  const decide: Decide = options.decideUser ?? (async (_goal, input) => {
    const d = input as Result
    if (d.candidate) {
      return d.candidate.id === (userCandidates[0] ?? '')
        ? { accept: true, reason: '重卡相关', message: options.userDecisionMessage ?? '希望能互相关注下，以后多交流～' }
        : { accept: false, reason: '不相关' }
    }
    if (d.cards) return { notes: [0], keywords: [] }
    if (d.comments) {
      return { decisions: (d.comments as Result[]).map((r) => ({
        index: r.index, reply: '希望能互相关注下，以后多交流～' + r.index, expand: false,
      })) }
    }
    throw Error('unexpected decision input')
  })
  const execute = (model: Decide = decide) => run({
    order, folder, tool, decide: model, scripts: folder, signal: AbortSignal.timeout(5000), model: { url: '' },
    progress: async (event) => { events.push(event) },
  })
  return { s, order, folder, actions, events, execute, decide }
}

function sendEvents(s: ReturnType<typeof fixture>['s'], order: ReturnType<typeof fixture>['order'], events: Progress[]) {
  const send = (data: object, seq: number, status = 'running') => report(s, 'pc', {
    id: order.id, attempt: order.attempts[0].id, seq, status, step: 4, message: '完成', ...data,
  })
  events.forEach((event, index) => send(event, index + 1))
  return (data: object = {}) => send(data, events.length + 1, 'done')
}

test('小红书私信互关先搜用户，AI 生成私信并只对未关注者关注后发送，不等评论回退', async () => {
  const f = fixture({ userCandidates: ['u1', 'u2'] })
  const decisions: { goal: string; data: Result }[] = []
  const stats = await f.execute(async (goal, data) => {
    if ((data as Result).candidate) decisions.push({ goal, data: data as Result })
    return f.decide(goal, data)
  })
  assert.deepEqual(stats, { sent: 1, uncertain: 0, followed: 1 })
  const steps = f.actions.filter((a) => a.op === 'mutual_user').map((a) => String(a.step))
  assert.deepEqual(steps.slice(0, 7), ['check', 'search_batch', 'scan', 'open_home', 'follow_home', 'message'])
  assert.equal(f.actions.some((a) => a.op === 'search'), false, '用户页已达标时不再走笔记回退')
  assert.equal(f.actions.some((a) => a.op === 'dm_comment_user'), false)
  const sent = f.actions.find((a) => a.step === 'message')!
  assert.equal(sent.track, '希望能互相关注下，以后多交流～')
  assert.notEqual(sent.track, '看到你在聊重卡，想关注交流', '语义参考不能被当成固定原文')
  assert.equal(decisions.length, 1)
  assert.match(decisions[0].goal, /近期笔记/)
  assert.match(decisions[0].goal, /私信正文/)
  assert.match(decisions[0].goal, /必须明确表达邀请互相关注/)
  assert.equal(decisions[0].data.criteria, '重卡司机或车主')
  assert.equal(decisions[0].data.candidate.nickname, '候选u1')

  const done = sendEvents(f.s, f.order, f.events)
  done()
  assert.equal(f.s.orders[0].status, 'done')
  assert.equal(f.s.orders[0].stats.sent, 1)
  assert.equal(f.s.orders[0].stats.followed, 1)
  assert.equal(f.s.contacts.length, 0, '用户搜索来源不伪造笔记或评论联系记录')
})

test('用户页没有更多合适用户后，切换笔记评论区继续；已核实过的用户不重复', async () => {
  const f = fixture({ limit: 1, userCandidates: ['u1'], userRelation: { u1: 'followed' },
    comments: [row('c-old', 'u1'), row('c1', 'c1user')] })
  const commentDecisions: Result[] = []
  const stats = await f.execute(async (goal, input) => {
    if ((input as Result).comments) commentDecisions.push(input as Result)
    return f.decide(goal, input)
  })
  assert.deepEqual(stats, { sent: 1, uncertain: 0, followed: 1 })
  const steps = f.actions.filter((a) => a.op === 'mutual_user').map((a) => String(a.step))
  assert.ok(steps.includes('leave_home'))
  assert.equal(steps.includes('follow_home'), false)
  assert.ok(steps.includes('search_batch'))
  assert.deepEqual(f.actions.filter((a) => a.op === 'mutual_user' && a.step === 'search_batch').map((a) => a.tab), ['user', 'note'])
  assert.ok(f.actions.some((a) => a.op === 'search'), '切换到笔记结果后走评论搜索链路')
  assert.ok(f.actions.some((a) => a.op === 'read_comments'))
  const dm = f.actions.find((a) => a.op === 'dm_comment_user')!
  assert.equal(dm.comment_id, 'c1', '用户页已核实的 u1 不再从评论区重复处理')
  assert.equal(dm.skipReload, true)
  assert.ok(commentDecisions[0].comments.every((x: Result) => x.userId !== 'u1'))
})

test('关注成功后私信未确认：新增关注保留，本轮立即停止，不换人补发', async () => {
  const f = fixture({ limit: 2, userCandidates: ['u1', 'u2'], messageSkip: true })
  const stats = await f.execute()
  assert.deepEqual(stats, { sent: 0, uncertain: 0, followed: 1 })
  const opened = f.actions.filter((a) => a.step === 'open_home')
  assert.equal(opened.length, 1, '不得继续打开下一位候选人')
  assert.equal(f.actions.some((a) => a.op === 'search'), false, '不得改用笔记评论区补发')
  assert.ok(f.events.some((e) => e.message.includes('已确认关注，但私信未发送')))
})

test('关注成功但私信在输入前失败：清掉待核对，保留关注并停止本轮，不换人补发', async () => {
  const f = fixture({ limit: 2, userCandidates: ['u1', 'u2'], messageFailureBeforeSubmit: true })
  const stats = await f.execute()
  assert.deepEqual(stats, { sent: 0, uncertain: 0, followed: 1 })
  assert.equal(f.actions.filter((a) => a.step === 'open_home').length, 1)
  assert.ok(f.events.some((e) => e.message.includes('私信在提交前未完成')))
  assert.equal(f.actions.some((a) => a.step === 'message' && a.target === 'u2'), false)
})

test('用户页保存的候选和主页资料不满足时不关注、不私信，并关闭主页标签页', async () => {
  const f = fixture({ limit: 1, userCandidates: ['u1'], decideUser: async (goal, data) => {
    if ((data as Result).candidate) return { accept: false, reason: '无关' }
    const d = data as Result
    if (d.cards) return { notes: [0], keywords: [] }
    return { decisions: (d.comments as Result[]).map((r) => ({
      index: r.index, reply: '希望能互相关注下，以后多交流～' + r.index, expand: false,
    })) }
  } })
  const stats = await f.execute()
  assert.deepEqual(stats, { sent: 1, uncertain: 0, followed: 1 }, '转笔记评论区后另有一位符合条件')
  assert.equal(f.actions.some((a) => a.step === 'follow_home' || a.step === 'message'), false,
    '被 AI 拒绝的用户页候选不能被关注或私信')
  assert.ok(f.actions.some((a) => a.step === 'leave_home'))
  assert.equal(f.actions.some((a) => a.op === 'search'), true, '用户页无合适对象时转笔记回退')
})

test('私信必须带邀请互关语义：只写想先关注您会在关注前跳过，不关注也不发送', async () => {
  const f = fixture({
    limit: 1, userCandidates: ['u1'], comments: [],
    userDecisionMessage: '看到您分享的重卡内容，想先关注您，以后多交流～',
  })
  const stats = await f.execute()
  assert.deepEqual(stats, { sent: 0, uncertain: 0, followed: 0 })
  assert.equal(f.actions.some((a) => a.step === 'follow_home' || a.step === 'message'), false)
  assert.ok(f.events.some((e) => e.message.includes('未生成带邀请互关语义的可用私信')))
})

test('邀请互关语义校验支持常见自然说法并排除已互关和否定句', () => {
  for (const text of [
    '您好，希望能互相关注下，以后多交流～',
    '师傅您好，想和您互关一下，以后多交流',
    '期待我们互相关注，常联系',
    '能互相关注吗？以后多交流',
    '你好，我们互关吧～',
    '关注您了，欢迎回关～',
    '您关注我，我也关注您～',
    '互相关注，以后多交流',
  ]) assert.equal(hasMutualFollowInvite(text), true, text)
  for (const text of [
    '您好，看到您分享的重卡生活，想先关注您，以后多交流～',
    '已关注您了，以后多交流',
    '我们已互相关注。',
    '不想互关，谢谢',
    '感谢您的关注',
    '',
  ]) assert.equal(hasMutualFollowInvite(text), false, text)
})

test('笔记评论区回退路径同样拒绝不含邀请互关语义的私信，不点关注', async () => {
  const f = fixture({
    limit: 1, userCandidates: [],
    decideUser: async (_goal, input) => {
      const d = input as Result
      if (d.cards) return { notes: [0], keywords: [] }
      if (d.comments) return {
        decisions: (d.comments as Result[]).map((r) => ({
          index: r.index, reply: '看到您的分享，想先关注您，以后多交流', expand: false,
        })),
      }
      return { accept: false, reason: '不适用' }
    },
  })
  const stats = await f.execute()
  assert.deepEqual(stats, { sent: 0, uncertain: 0, followed: 0 })
  assert.equal(f.actions.some((a) => a.op === 'dm_comment_user'), false)
})
