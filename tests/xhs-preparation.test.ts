import { test } from 'node:test'
import assert from 'node:assert/strict'
import { command } from '../packages/core/domain.ts'
import { emptyState, type Device } from '../packages/core/model.ts'
import { acquisitionSetup, inspectXhs, xhsAccounts } from '../packages/core/acquisition.ts'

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
      purpose: 'acquisition',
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
    task: { name: '留言', kind: 'xhs_leads', projectId: p.id, accountIds: ['userA'] },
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
  assert.equal(blank.steps.account, false)
  assert.deepEqual(snapshot, s)
  assert.equal(inspect().steps.brief, false)
  assert.equal(inspect().steps.replies, true)
  p.xhsReplies = []
  assert.equal(inspect().steps.replies, false)
  p.xhsReplies = ['回复']
  p.keywords = []
  assert.equal(inspect().steps.keywords, false)
  t.params.keyword = '课程咨询'
  assert.equal(inspect().steps.keywords, true)
  d.lastSeen = 0
  assert.equal(inspect().issue, '设备离线')
})

test('仅核对配置和任务范围，不生成执行单，不需要历史单或诊断记录', () => {
  const { s, d, p, t, a } = setup()
  assert.deepEqual(xhsAccounts(p, t), [a])
  assert.equal(inspectXhs(s, p, t, p.accounts[1], d).steps.account, false)
  p.description = '厦门线下课'
  p.audience = '不限'
  const snapshot = structuredClone(s)
  const result = acquisitionSetup(s, p)
  assert.equal(result.account, a)
  assert.equal(result.device, d)
  assert.deepEqual(result.steps, { brief: true, keywords: true, replies: true, account: true, task: true })
  assert.deepEqual(s, snapshot)
  d.bots = []
  assert.equal(acquisitionSetup(s, p).issue, 'Hermes 实例未连接')
})

test('小红书留言下发或启用计划必须显式授权，未授权不生成执行单', () => {
  const { s, t } = setup()
  for (const write of [undefined, false]) {
    assert.throws(() => command(s, { op: 'run', taskId: t.id, write }), /明确授权/)
    assert.throws(
      () => command(s, { op: 'plan', plan: { taskId: t.id, write, repeat: 'daily', start: s.now } }),
      /明确授权/,
    )
  }
  assert.equal(s.orders.length, 0)
  assert.equal(s.plans.length, 0)
  assert.equal(command(s, { op: 'run', taskId: t.id, write: true })[0].write, true)
})
