import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { run, type Progress } from '../packages/runtime/run.ts'
import type { Result, Tool } from '../packages/runtime/ego.ts'
import type { Decide } from '../packages/runtime/hermes.ts'
import { emptyState } from '../packages/core/model.ts'
import { command } from '../packages/core/domain.ts'

function fixture(params: Record<string, unknown>, limit = 2, write = true) {
  const s = emptyState()
  s.components.push({ version: 'test', active: true, files: ['dy-mutual.js', 'dy-search.js', 'dy-comments.js', 'human.js'], published: s.now })
  command(s, {
    op: 'project',
    project: {
      name: '重卡充电场站', description: '重卡充电场站', audience: '重卡司机、物流车队', keywords: ['重卡司机'],
      accounts: [{ platform: '抖音', profile: 'p', account: 'self001' }],
    },
  })
  command(s, { op: 'task', task: { kind: 'dy_mutual', projectId: s.projects[0].id, name: '互相关注', limit, params } })
  command(s, { op: 'run', taskId: s.tasks[0].id, write })
  const folder = mkdtempSync(join(tmpdir(), 'beacon-dy-mutual-'))
  const events: Progress[] = []
  const actions: Result[] = []
  const exec = (tool: Tool, decide: Decide) => run({
    order: s.orders[0], folder, tool, decide, beforeAction: async () => {}, signal: AbortSignal.timeout(5000),
    scripts: folder, model: { url: '' }, progress: async (event) => { events.push(event) },
  })
  return { s, order: s.orders[0], events, actions, exec }
}

const profile = {
  ok: true, label: 'p2', relation: 'unfollowed', nickname: '重卡物流王师傅', handle: 'wang123', ip: '河北',
  infoText: '重卡物流王师傅 简介 长期跑干线物流，分享卡车生活', works: ['跑长途的一天', '重卡保养记录'],
  hasMessage: true, followPoint: { x: 100, y: 200 }, messagePoint: { x: 180, y: 200 },
}

test('dy_mutual 自动搜用户优先：AI 过滤后逐个新标签页关注并发送；用户页够了就不进综合页', async () => {
  const f = fixture({ keyword: '重卡司机', criteria: '重卡物流行业相关用户', message: '看到您分享的卡车行业内容，想互相关注以后交流。', followLimit: 5, messageLimit: 5 }, 2, true)
  const candidates = [
    { id: 'followed001', nickname: '已关注账号', relation: 'followed', cardText: '已关注', point: { x: 100, y: 150 } },
    { id: 'truck0001', nickname: '重卡物流王师傅', relation: 'unfollowed', cardText: '卡车物流', point: { x: 100, y: 250 } },
    { id: 'truck0002', nickname: '干线司机老李', relation: 'unfollowed', cardText: '干线运输', point: { x: 100, y: 350 } },
  ]
  const tool: Tool = async (op, args = {}) => {
    f.actions.push({ op, ...args })
    if (op === 'check') return { identity: 'self001' }
    if (op === 'search') return { ok: true, keyword: args.keyword, tab: args.tab, empty: false }
    if (op === 'scan') return { ok: true, tab: args.tab, candidates: args.tab === 'user' ? candidates : [], notes: [], end: true }
    if (op === 'open_home') return { ...profile, target: args.target, nickname: candidates.find(c => c.id === args.target)?.nickname || profile.nickname }
    if (op === 'follow') return { ok: true, target: args.target, after: 'followed' }
    if (op === 'message') return { ok: true, target: args.target, sent: true, message_id: 'm-' + args.target }
    if (op === 'leave_home') return { ok: true, target: args.target }
    if (op === 'end') return { ok: true }
    throw Error('unexpected op ' + op)
  }
  const decide: Decide = async (goal, raw) => {
    const data = raw as Result
    if (goal.includes('决定本轮执行量')) return { count: 2, keyword: '重卡司机' }
    if (goal.includes('判断这个抖音用户')) return { accept: true, reason: data.candidate?.id === 'truck0001' || data.candidate?.id === 'truck0002' }
    throw Error('unexpected decide: ' + goal)
  }
  const stats = await f.exec(tool, decide)
  assert.deepEqual({ read: stats.read, followed: stats.followed, sent: stats.sent, uncertain: stats.uncertain },
    { read: 2, followed: 2, sent: 2, uncertain: 0 })
  assert.deepEqual(f.actions.filter(a => a.op === 'search').map(a => a.tab), ['user'])
  assert.equal(f.actions.some(a => a.op === 'open_note' || a.op === 'open_comment_home'), false)
  const opened = f.actions.filter(a => a.op === 'open_home').map(a => a.target)
  assert.deepEqual(opened, ['truck0001', 'truck0002'])
  for (const id of opened) {
    const own = f.actions.map((a, i) => ({ op: a.op, target: a.target, i })).filter(a => a.target === id)
    const fi = own.find(a => a.op === 'follow')!.i
    const mi = own.find(a => a.op === 'message')!.i
    const li = own.find(a => a.op === 'leave_home')!.i
    assert.ok(fi < mi && mi < li, '关注 → 同标签页私信 → 关闭新标签页')
  }
  assert.equal(f.actions.some(a => a.op === 'follow' && a.target === 'followed001'), false)
  assert.equal(f.actions.some(a => a.op === 'message' && a.target === 'followed001'), false)
})

test('dy_mutual 已确认的私信跳过不占当日发送额度，下一位仍可继续', async () => {
  const f = fixture({ keyword: '重卡司机', criteria: '重卡物流行业相关用户', message: '看到您分享的卡车行业内容，想互相关注以后交流。', followLimit: 5, messageLimit: 1 }, 1, true)
  const candidates = [
    { id: 'truck0001', nickname: '司机甲', relation: 'unfollowed', cardText: '卡车', point: { x: 100, y: 200 } },
    { id: 'truck0002', nickname: '司机乙', relation: 'unfollowed', cardText: '卡车', point: { x: 100, y: 300 } },
  ]
  const tool: Tool = async (op, args = {}) => {
    f.actions.push({ op, ...args })
    if (op === 'check') return { identity: 'self001' }
    if (op === 'search') return { ok: true, keyword: args.keyword, tab: args.tab, empty: false }
    if (op === 'scan') return { ok: true, tab: 'user', candidates, notes: [], end: true }
    if (op === 'open_home') return { ...profile, target: args.target }
    if (op === 'follow') return { ok: true, target: args.target, after: 'followed' }
    if (op === 'message') return args.target === 'truck0001'
      ? { ok: true, target: args.target, sent: false, skip: 'history' }
      : { ok: true, target: args.target, sent: true, message_id: 'm-' + args.target }
    if (op === 'leave_home') return { ok: true, target: args.target }
    if (op === 'end') return { ok: true }
    throw Error('unexpected op ' + op)
  }
  const decide: Decide = async (goal) => {
    if (goal.includes('决定本轮执行量')) return { count: 1, keyword: '重卡司机' }
    if (goal.includes('判断这个抖音用户')) return { accept: true, reason: '重卡司机' }
    throw Error('unexpected decide: ' + goal)
  }
  const stats = await f.exec(tool, decide)
  assert.deepEqual({ followed: stats.followed, sent: stats.sent, uncertain: stats.uncertain }, { followed: 2, sent: 1, uncertain: 0 })
  assert.deepEqual(f.actions.filter(a => a.op === 'message').map(a => a.target), ['truck0001', 'truck0002'])
})

test('dy_mutual 用户页没有可用结果时切综合页，从作品评论区选人并点头像新标签页私信，最后关作品回列表', async () => {
  const f = fixture({ keyword: '重卡司机', criteria: '重卡物流行业相关用户', message: '看到您分享的卡车行业内容，想互相关注以后交流。', followLimit: 5, messageLimit: 5 }, 1, true)
  const userCards = [{ id: 'followed002', nickname: '已关注同行', relation: 'followed', cardText: '已关注', point: { x: 100, y: 200 } }]
  const notes = [{ note_id: '7700000000000000001', path: '/note/7700000000000000001', title: '重卡干线运输记录' }]
  const comments = [
    { comment_id: 'comment001', user_id: 'author001', nickname: '作者', text: '视频正文评论', is_author: true },
    { comment_id: 'comment002', user_id: 'commenter001', nickname: '跑干线的小张', text: '我跑重卡干线八年了，这条线我熟', is_author: false },
  ]
  const commentProfile = { ...profile, target: 'commenter001', label: 'p4', nickname: '跑干线的小张', infoText: '重卡干线司机 简介 分享卡车生活', works: ['跑干线'] }
  const tool: Tool = async (op, args = {}) => {
    f.actions.push({ op, ...args })
    if (op === 'check') return { identity: 'self001' }
    if (op === 'search') return { ok: true, keyword: args.keyword, tab: args.tab, empty: false }
    if (op === 'scan') {
      if (args.tab === 'user') return { ok: true, tab: 'user', candidates: userCards, notes: [], end: true }
      return { ok: true, tab: 'general', candidates: [], notes, end: false }
    }
    if (op === 'scroll_results') return { ok: true, moved: false, end: true }
    if (op === 'open_note') return { ok: true, label: 'p3', note_id: args.note_id, title: notes[0].title, author_id: 'author001', comments }
    if (op === 'open_comment_home') return { ...commentProfile, label: 'p4' }
    if (op === 'follow') return { ok: true, target: args.target, after: 'followed' }
    if (op === 'message') return { ok: true, target: args.target, sent: true, message_id: 'm-' + args.target }
    if (op === 'leave_home') return { ok: true, target: args.target }
    if (op === 'close_note') return { ok: true }
    if (op === 'end') return { ok: true }
    throw Error('unexpected op ' + op)
  }
  const decide: Decide = async (goal) => {
    if (goal.includes('决定本轮执行量')) return { count: 1, keyword: '重卡司机' }
    if (goal.includes('从评论者中选出')) return { indexes: [0] }
    if (goal.includes('判断这个抖音用户')) return { accept: true, reason: '重卡司机' }
    throw Error('unexpected decide: ' + goal)
  }
  const stats = await f.exec(tool, decide)
  assert.equal(stats.sent, 1)
  assert.equal(stats.followed, 1)
  assert.equal(stats.uncertain, 0)
  assert.deepEqual(f.actions.filter(a => a.op === 'search').map(a => a.tab), ['user', 'general'])
  assert.equal(f.actions.find(a => a.op === 'open_comment_home')?.target, 'commenter001')
  const cs = f.actions.map((a, i) => ({ op: a.op, i }))
  const oi = cs.find(a => a.op === 'open_note')!.i
  const ci = cs.find(a => a.op === 'open_comment_home')!.i
  const fi = cs.find(a => a.op === 'follow')!.i
  const mi = cs.find(a => a.op === 'message')!.i
  const li = cs.find(a => a.op === 'leave_home')!.i
  const ni = cs.find(a => a.op === 'close_note')!.i
  assert.ok(oi < ci && ci < fi && fi < mi && mi < li && li < ni, '作品评论 → 头像新标签 → 关注 → 同页私信 → 关主页 → 关作品')
  assert.equal(f.actions.some(a => a.op === 'open_home'), false)
  assert.ok(f.events.some(e => String(e.message || JSON.stringify(e)).includes('综合页')))
})
