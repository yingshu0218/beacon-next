import { test } from 'node:test'
import assert from 'node:assert/strict'
import { claim, command } from '../packages/core/domain.ts'
import { emptyState, type Device } from '../packages/core/model.ts'
import { acquisitionSetup, inspectXhs, xhsAccounts, xhsProfileId } from '../packages/core/acquisition.ts'

function setup() {
  const s = emptyState()
  const d: Device = {
    id: 'win',
    name: 'test',
    os: 'Windows',
    version: 'test',
    lastSeen: s.now,
    canWorkspace: true, canDeliver:true, taskProtocol:2,
    profiles: ['A', 'B'],
    paused: false,
    env: { 'Ego Browser': '已就绪' },
    group: '',
    component: 'test',
    autoUpdate: true,
    bots: ['default'],
  }
  s.devices.push(d)
  s.components.push({ taskProtocol:2,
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
  assert.equal(inspect().steps.replies, true)
  p.xhsReplies = ['回复']
  p.keywords = []
  assert.equal(inspect().steps.keywords, true)
  t.params.strictKeywords = true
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

test('小红书留言的未授权计划只能停用保存，不能执行', () => {
  const { s, t } = setup()
  assert.throws(() => command(s, { op: 'run', taskId: t.id, write: false }), /授权真实提交/)
  const plan = { taskId: t.id, write: false, repeat: 'daily', start: s.now }
  command(s, { op: 'plan', plan: { ...plan, enabled: false } })
  assert.throws(() => command(s, { op: 'plan', plan: { ...s.plans[0], enabled: true } }), /授权真实提交/)
  assert.equal(s.plans[0].enabled, false)
  assert.equal(s.orders.length, 0)
  assert.equal(command(s, { op: 'run', taskId: t.id, write: true })[0].write, true)
})

test('只从小红书网页版个人主页提取用户 ID，不保留分享参数或接受短链和其他站点', () => {
  const id = 'abc123'.repeat(4)
  for (const value of [
    ' ' + id + ' ',
    'https://www.xiaohongshu.com/user/profile/' + id + '?xsec_token=' + 'x'.repeat(150) + '#home',
    'https://xiaohongshu.com/user/profile/' + id + '/',
  ]) assert.equal(xhsProfileId(value), id)
  for (const value of [
    '', '昵称', 'Profile 7', 'self', 'a'.repeat(121), 'https://xhslink.com/a/123',
    'https://www.xiaohongshu.com/explore/' + id,
    'https://www.xiaohongshu.com/user/profile/self',
    'https://www.xiaohongshu.com/user/profile/' + id + '/other',
    'https://www.xiaohongshu.com@wrong.example/user/profile/' + id,
    'https://www.xiaohongshu.com.wrong.example/user/profile/' + id,
  ]) assert.equal(xhsProfileId(value), undefined, value)
})

test('新增获客绑定核对主页 ID 和设备上报的 Profile，存量异常允许编辑资料但不能派单', () => {
  const { s, p, t, a, d, inspect } = setup()
  const update = (changes: Partial<typeof a>) =>
    command(s, { op: 'project', project: { ...p, accounts: [{ ...a, ...changes }] } })
  assert.throws(() => update({ account: '中文昵称' }), /用户 ID/)
  assert.throws(() => update({ account: 'https://www.xiaohongshu.com/user/profile/userA' }), /用户 ID/)
  assert.throws(() => update({ profile: '已删除' }), /Profile/)
  assert.equal(p.accounts.length, 2)
  const run = () => command(s, { op: 'run', taskId: t.id, write: true })
  d.profiles = ['B']
  assert.equal(inspect().steps.account, false)
  assert.throws(run, /Profile/)
  d.profiles.push('A')
  a.account = '旧昵称'
  t.accountIds = [a.account]
  assert.equal(inspect().steps.account, false)
  command(s, { op: 'project', project: { ...p, description: '补充资料' } })
  assert.throws(run, /用户 ID/)
  assert.deepEqual(s.orders, [])
})

test('换绑后原任务提示重选，不擅自改用其他账号，重新选择后才恢复匹配', () => {
  const { s, p, t } = setup()
  command(s, { op: 'project', project: { ...p, accounts: [p.accounts[1]] } })
  const stale = acquisitionSetup(s, p)
  assert.equal(stale.staleTask, true)
  assert.equal(stale.steps.task, false)
  assert.equal(stale.account, undefined)
  assert.deepEqual(t.accountIds, ['userA'])
  command(s, { op: 'task', task: { ...t, accountIds: ['userB'] } })
  const fixed = acquisitionSetup(s, p)
  assert.equal(fixed.account?.account, 'userB')
  assert.ok(fixed.steps.account && fixed.steps.task)
  assert.deepEqual(s.orders, [])
  assert.deepEqual(s.plans, [])
})

test('派单后设备不再上报 Profile 时不领取，恢复原环境后才能领取', () => {
  const { s, t, d } = setup()
  const [order] = command(s, { op: 'run', taskId: t.id, write: true })
  d.profiles = []
  assert.equal(claim(s, d.id), undefined)
  d.profiles = ['A']
  assert.equal(claim(s, d.id)?.id, order.id)
})
