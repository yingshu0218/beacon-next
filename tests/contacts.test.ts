import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { makeServer } from '../apps/server/api.ts'
import { openStore } from '../apps/server/store.ts'
import { publicContacts } from '../apps/server/contact-view.ts'
import { attemptIssues, issueMeaning } from '../apps/web/order-issues.ts'
import { legacyContacts } from '../packages/core/contacts.ts'
import { emptyState, type Order } from '../packages/core/model.ts'

const now = Date.now(), note = 'a'.repeat(24)
function example(): Order {
  const message = '已核验回复\n1. 笔记 ' + note + '《测试笔记》｜目标评论 original（用户 person / 小明，原文：咨询） ' +
    '｜话术 1「欢迎咨询」｜新增回复 ID reply｜回读已确认发表于 ' + new Date(now).toISOString() + '。'
  const account = { platform: '小红书', account: 'me', profile: 'p' } as const
  return {
    id: 'demo', task: { id: 't', name: '模拟留言', projectId: 'p', mode: 'dsh', kind: 'xhs_leads',
      limit: 3, bot: 'default', params: {}, version: 1, nodes: [] },
    project: { id: 'p', name: '测试项目', description: '', audience: '', xhsReplies: ['欢迎咨询'],
      keywords: ['课程'], accounts: [account] },
    account, status: 'done', stats: { sent: 1, uncertain: 0 }, message, write: true, deviceId: 'pc',
    start: now - 60000, deadline: now + 60000, minutes: 2, step: 4, created: now - 60000, component: '1.0.20-wintest',
    group: '', conflict: 'queue', offline: false,
    attempts: [{ id: 'a', deviceId: 'pc', status: 'done', start: now - 30000, end: now, deliveryOnly: true,
      manual: { owner: 'local', phase: 'done', claimed: now - 20000, updated: now },
      logs: [
        { step: 1, message: '搜索「课程」', at: now - 15000, phase: 'running' },
        { step: 3, message: '已选话术 1，核对回复对象和发送回执', at: now - 10000, phase: 'running' },
        { step: 4, message: '已确认留言 1 / 3 条', at: now - 2000, phase: 'running' },
        { step: 4, message, at: now, phase: 'done' },
      ] }],
  }
}

test('旧报告需逐条匹配回执、原话术、数量和时间，不能凭完成状态生成明细', () => {
  const o = example()
  const [row] = legacyContacts(o)
  assert.equal(row.source, 'report')
  assert.equal(row.keyword, '课程')
  assert.equal(row.ordinal, 1)
  assert.equal(row.confirmedAt, now)
  assert.equal(row.receivedAt, now - 2000)
  assert.equal(row.commentId, 'original')
  assert.equal(row.replyId, 'reply')
  for (const modify of [
    (v: Order) => { v.stats.sent = 2 }, (v: Order) => { v.stats.uncertain = 1 },
    (v: Order) => { v.write = false }, (v: Order) => { v.project.xhsReplies = ['变更'] },
    (v: Order) => { v.attempts[0].logs[2].at -= 600000 },
    (v: Order) => { v.attempts[0].logs[2].phase = 'blocked' },
    (v: Order) => { const logs = v.attempts[0].logs; logs.splice(1, 2, logs[2], logs[1]) },
    (v: Order) => { v.attempts[0].logs.splice(1, 1) },
  ]) {
    const changed = structuredClone(o)
    modify(changed)
    assert.deepEqual(legacyContacts(changed), [])
  }
})

test('旧执行单保留中断原因与已恢复的过程异常，同一次失败的两段回执只展示一项', () => {
  const a = example().attempts[0]
  a.status = 'failed'
  a.logs = [
    { at: 1, step: 2, phase: 'running', message: 'scrollRegionMissing，按操作手册跳过本篇，保留未完成记录' },
    { at: 2, step: 3, phase: 'running', message: '未提交，已确认取消（valueNotStuck / focusLost），等待选择重试或跳过' },
    { at: 3, step: 3, phase: 'running', message: '发送前检查未通过，未提交' },
    { at: 4, step: 3, phase: 'failed', message: '未提交留言，请检查页面状态（targetMismatch）' },
  ]
  const entries = attemptIssues(a)
  assert.deepEqual(entries.map(e => e.failed), [false, false, true])
  assert.equal(entries[2].ending, a.logs[3].message)
  assert.match(issueMeaning(entries[2].log, entries[2].ending)!, /回复对象/)
  a.logs = [
    { at: 1, step: 1, phase: 'running', message: 'search · exception', issue: { op: 'search', code: 'exception', detail: '读取超时' } },
    { at: 2, step: 1, phase: 'running', message: 'exception，等待选择重试或跳过' },
    { at: 3, step: 1, phase: 'running', message: '按 Agent 选择重试一次 search' },
    { at: 4, step: 1, phase: 'failed', message: 'sortUnavailable，请人工核对' },
  ]
  assert.deepEqual(attemptIssues(a).map(e => [e.index, e.failed]), [[0, false], [3, true]])
})

test('旧库启动只补录一次。测试站网页、命令和 MCP 均返回完整回执，正式站仍需登录', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'beacon-contacts-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const s = emptyState()
  const o = example()
  s.orders.push(o)
  s.projects.push(o.project)
  s.tasks.push(o.task)
  Reflect.deleteProperty(s, 'contacts')
  const db = openStore(dir)
  db.tx(data => { data.state = s })
  db.close()
  const origin = 'http://localhost', options = { folder: dir, release: dir, origin, password: crypto.randomUUID() }
  const app = makeServer({ ...options, publicDebugOrigin: origin })
  const headers = { host: 'localhost', origin }
  const exposed = (await app.inject({ url: '/api/state', headers })).json()
  const command = await app.inject({ method: 'POST', url: '/api/command', headers, payload: {
    op: 'doc', doc: { title: '隔离资料', body: '' },
  } })
  const mcp = await app.inject({ method: 'POST', url: '/mcp', headers, payload: {
    id: 1, method: 'tools/call', params: { name: 'beacon_order', arguments: { id: o.id } },
  } })
  await app.close()
  assert.equal(command.statusCode, 200)
  assert.equal(exposed.contacts.length, 1)
  assert.equal(exposed.contacts[0].noteTitle, '测试笔记')
  assert.equal(exposed.contacts[0].noteId, note)
  assert.equal(exposed.contacts[0].commentText, '咨询')
  assert.equal(exposed.contacts[0].userId, 'person')
  assert.equal(exposed.contacts[0].noteText, undefined)
  assert.deepEqual(command.json().contacts, exposed.contacts)
  const result = JSON.parse(mcp.json().result.content[0].text)
  assert.deepEqual(result.contacts, exposed.contacts)
  assert.equal(result.order.attempts[0].logs.at(-1).message, o.message)
  assert.equal(command.json().orders[0].message, o.message)
  const copy = openStore(dir)
  const restored = copy.data.state
  assert.deepEqual(publicContacts(restored).contacts, exposed.contacts)
  assert.equal(restored.contacts[0].nickname, '小明')
  copy.close()
  const secured = makeServer(options)
  assert.equal((await secured.inject({ url: '/api/state', headers })).statusCode, 401)
  const login = await secured.inject({ method: 'POST', url: '/api/login', headers, payload: { password: options.password } })
  const cookie = String(login.headers['set-cookie']).split(';')[0]
  const res = await secured.inject({ url: '/api/state', headers: { ...headers, cookie } })
  await secured.close()
  assert.equal(res.statusCode, 200)
  assert.deepEqual(res.json().contacts, restored.contacts)
  assert.equal(res.json().orders[0].message, o.message)
})
