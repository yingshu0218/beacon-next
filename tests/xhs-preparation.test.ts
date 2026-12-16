import { test } from 'node:test'
import assert from 'node:assert/strict'
import { command } from '../packages/core/domain.ts'
import { emptyState, type Device } from '../packages/core/model.ts'
import { inspectXhs, previewCommand, xhsAccounts } from '../apps/web/xhs-preparation.ts'

function setup() {
  const s = emptyState()
  const d: Device = {
    id: 'win',
    name: 'test',
    os: 'Windows',
    version: 'test',
    lastSeen: s.now,
    canWorkspace: true,
    profiles: ['A', 'B'],
    capacity: 1,
    paused: false,
    env: { 'Ego Browser': '已就绪' },
    group: '',
    component: 'test',
    autoUpdate: true,
    bots: ['default'],
  }
  s.devices.push(d)
  s.components.push({
    version: 'test',
    active: true,
    taskWorkspace: true,
    published: s.now,
    files: ['xhs-comments.js'],
  })
  command(s, {
    op: 'project',
    project: {
      name: '项目',
      keywords: ['课程'],
      xhsReplies: ['预设'],
      accounts: d.profiles.map((profile) => ({
        platform: '小红书',
        account: 'user' + profile,
        profile,
        deviceId: d.id,
      })),
    },
  })
  const p = s.projects[0]
  command(s, {
    op: 'task',
    task: { name: '预演', kind: 'xhs_leads', projectId: p.id, accountIds: ['userA'] },
  })
  const t = s.tasks[0],
    a = p.accounts[0]
  return { s, p, t, a, d, inspect: () => inspectXhs(s, p, t, a, d) }
}

test('通用检查不写入项目，环境在线也不表示账号已就绪', () => {
  const { s, d, p, t, inspect } = setup()
  const snapshot = structuredClone(s)
  const blank = inspectXhs(s, undefined, undefined, undefined, d)
  assert.equal(blank.issue, '')
  assert.equal(blank.bound, false)
  assert.equal(blank.canPreview, false)
  assert.deepEqual(snapshot, s)
  assert.equal(inspect().brief, false)
  assert.equal(inspect().canPreview, true)
  p.xhsReplies = []
  assert.equal(inspect().canPreview, false)
  p.xhsReplies = ['回复']
  p.keywords = []
  assert.equal(inspect().canPreview, false)
  t.params.keyword = '课程咨询'
  assert.equal(inspect().canPreview, true)
  d.lastSeen = 0
  assert.equal(inspect().canPreview, false)
})

test('只允许当前任务范围内的单账号在线预演，重复下发和旧配置不能标记通过', () => {
  const { s, d, p, t, a, inspect } = setup()
  assert.deepEqual(xhsAccounts(p, t), [a])
  assert.equal(inspectXhs(s, p, t, p.accounts[1], d).canPreview, false)
  const [order] = command(s, previewCommand(t, d, a))
  assert.equal(order.write, false)
  assert.equal(order.offline, false)
  assert.equal(order.account.account, 'userA')
  assert.equal(inspect().canPreview, false)
  order.status = 'done'
  assert.equal(inspect().selected, false)
  order.attempts.push({
    id: 'one',
    deviceId: d.id,
    start: s.now,
    status: 'done',
    logs: [{ at: s.now, step: 3, message: '预演选用话术 1，未输入或发送' }],
  })
  assert.equal(inspect().selected, true)
  p.xhsReplies = ['修改后']
  assert.equal(inspect().stale, true)
  assert.equal(inspect().selected, false)
  p.xhsReplies = ['预设']
  s.documents.push({ projectId: p.id, title: '介绍', id: 'a', body: '服务资料', version: 1, updated: s.now })
  assert.equal(inspect().selected, false)
  d.bots = []
  assert.equal(inspect().canPreview, false)
})
