import { receive } from './protocol.ts'
import { reportTask } from '../packages/core/task-protocol.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { claim, command, report, tick } from '../packages/core/domain.ts'
import { emptyState, requiresWrite, type Kind } from '../packages/core/model.ts'

export function fixture() {
  const s = emptyState(),
    now = Date.now()
  s.components.push({ taskProtocol:2, version: '1', active: true, files: ['xhs-comments.js'], published: now })
  s.devices.push({ taskProtocol:2, canWorkspace:true, canDeliver:true,
    id: 'win',
    name: 'Windows',
    os: 'win32',
    version: '1',
    lastSeen: now,
    bots: ['default'],
    profiles: ['A'],
    env: {},
    autoUpdate: true,
    component: '1',
    paused: false,
    group: '',
  })
  const accounts = ['小红书', '抖音', '诚猎通'].map((platform) => ({ platform, account: 'abc', profile: 'A' }))
  command(s, { op: 'project', project: { name: 'test', accounts, xhsReplies: ['已批准'], keywords: ['音乐'] } })
  const create = (kind: Kind = 'xhs_leads') => {
    const params = kind === 'screen' ? { criteria: '运营', companies: { 岗位: '企业' } } : {}
    command(s, { op: 'task', task: { projectId: s.projects[0].id, kind, name: kind, params } })
    return s.tasks[0].id
  }
  const run = (kind: Kind = 'xhs_leads', opts = {}) => {
    command(s, { op: 'run', start: now, taskId: create(kind), write: requiresWrite(kind), ...opts }, now)
    return s.orders[0]
  }
  return { s, now, run, create }
}
test('立即下发留言单沿用本次请求的时间，首个回执直接进入队列', () => {
  const { s, now, create } = fixture()
  const instant = now - 1000
  const [order] = command(s, { op: 'run', taskId: create(), write: true }, instant)
  assert.equal(order.task.limit, 100)
  assert.equal(order.start, instant)
  assert.equal(order.status, 'queued')
})
test('WorkBuddy 要求兼容组件和接单会话，不能由已连接的 Hermes 代领', () => {
  const { s, now, create } = fixture()
  const taskId = create()
  s.tasks[0].mode = 'workbuddy'
  assert.throws(() => command(s, { op: 'run', taskId, start: now, write: true }, now), /不支持 WorkBuddy/)
  s.components[0].files.push('workbuddy-mcp.cjs')
  command(s, { op: 'run', taskId, start: now, write: true }, now)
  assert.equal(claim(s, 'win', now), undefined)
  s.devices[0].workbuddy = 'desktop'
  s.devices[0].bots = []
  assert.equal(claim(s, 'win', now)?.task.mode, 'workbuddy')
})
test('同 Profile 跨平台并行，账号互斥，领取只发生一次', () => {
  const { s, now, run } = fixture()
  const a = run(),
    b = run(),
    c = run('dy_leads')
  assert.equal(claim(s, 'win', now)?.id, a.id)
  assert.equal(claim(s, 'win', now)?.id, c.id)
  assert.equal(claim(s, 'win', now), undefined)
  assert.equal(b.status, 'queued')
  assert.throws(
    () => command(s, { op: 'project', project: { name: '冲突', accounts: s.projects[0].accounts } }),
    /其他项目/,
  )
})
test('一人三条意向，重传和重读的同一条不重复累计', () => {
  const { s, now, run } = fixture()
  const o = run('dy_leads')
  claim(s, 'win', now)
  const leads = ['a', 'b', 'c', 'b'].map((commentId) => ({
    commentId,
    nickname: '同一人',
    text: '怎么报名',
    url: 'https://www.douyin.com/video/1234',
  }))
  const evt = { ...receive(s,o,now), seq: 1, event: { type:'read', key:leads[0].url, summary:'调查完成',
    survey:{state:'done',comments:4,author:'作者'}, leads:leads.map(l=>({...l,keyword:'报名',reason:'询问报名'})) } }
  assert.throws(() => reportTask(s, 'mac', evt,now))
  reportTask(s, 'win', evt,now)
  const count=o.attempts[0].logs.length
  reportTask(s, 'win', evt,now)
  assert.equal(s.leads.length, 3)
  assert.equal(o.stats.duplicates, 1)
  assert.equal(o.attempts[0].logs.length, count)
})
test('执行单冻结模板，离线只允许指定设备，超时不重新派发', () => {
  const { s, now, run } = fixture()
  assert.throws(() => run('dy_leads', { write: true }))
  assert.throws(() => run('screen', { offline: true }))
  const o = run('screen', { offline: true, deviceId: 'win', start: now + 10000 })
  s.tasks[0].version++
  assert.equal(claim(s, 'win', now)!.task.version, 1)
  tick(s, o.deadline + 1)
  assert.equal(o.control, 'stop')
  assert.equal(o.status, 'running')
})
test('周期计划幂等，暂停须设备确认后才能恢复', () => {
  const { s, now, create } = fixture()
  command(s, { op: 'plan', plan: { start: now, taskId: create(), repeat: 'daily', write: true } }, now)
  tick(s, now + 1)
  assert.equal(s.orders.length, 1)
  const o = claim(s, 'win', now)!
  command(s, { op: 'control', action: 'pause', id: o.id })
  assert.equal(o.status, 'running')
  assert.throws(() => command(s, { op: 'control', action: 'resume', id: o.id }))
  report(s, 'win', { id: o.id, attempt: o.attempts[0].id, seq: 1, status: 'paused', step: 0, message: '暂停' })
  command(s, { op: 'control', action: 'resume', id: o.id })
  assert.equal(claim(s, 'win', now)?.attempts.length, 2)
  tick(s, now + 86400000)
  assert.equal(s.orders.length, 2)
})

for(const kind of ['dy_leads','dy_inbox','dy_comment','xhs_leads','dy_unfollow','xhs_unfollow'] as const)
  test(kind+' 多账号排期保留完整窗口，目录异常不消耗 skip，资源互斥才跳过',()=>{
    const {s,now,create}=fixture()
    s.deliveryOnly=true
    s.projects[0].purpose='acquisition'
    s.components[0].files.push('dy-comments.js','dy-reply.js','dy-notices.js','dy-inbox.js','unfollow-flow.js')
    const taskId=create(kind)
    const d=s.devices[0],start=now+5000
    const platform=kind.startsWith('dy_')?'抖音':'小红书'
    const account=s.projects[0].accounts.find(a=>a.platform===platform)!
    account.deviceId=d.id
    s.projects[0].accounts.push({...account,profile:'B',account:'second'})
    d.profiles.push('B')
    const plan={taskId,write:requiresWrite(kind),accountIds:['abc','second'],start,minutes:15,repeat:'daily',conflict:'skip'}
    command(s,{op:'plan',plan},now)
    s.orders=[] // 模拟下个排期窗口首次 tick
    d.profiles=[]
    d.profileProbe='empty'
    tick(s,start)
    assert.equal(s.plans[0].enabled,true)
    assert.equal(s.orders.length,2)
    assert.equal(claim(s,d.id,start),undefined)
    d.profiles=['A','B']
    d.profileProbe='invalid'
    assert.equal(claim(s,d.id,start),undefined)
    assert.ok(s.orders.every(o=>o.status==='queued' && o.start===start && o.deadline===start+900000))
    d.profiles=['A']
    d.profileProbe='ok'
    assert.equal(claim(s,d.id,start)?.account.profile,'A')
    assert.equal(claim(s,d.id,start),undefined)
    d.profiles.push('B')
    if (kind === 'xhs_leads') {
      // 同项目小红书实发串行，资源冲突时按计划跳过。
      assert.equal(claim(s,d.id,start),undefined)
      assert.equal(s.orders.find(o=>o.account.profile==='B')?.status,'skipped')
    } else assert.equal(claim(s,d.id,start)?.account.profile,'B')
    const again=structuredClone(s.orders[0])
    Object.assign(again,{id:'another',attempts:[],status:'queued'})
    s.orders.push(again)
    assert.equal(claim(s,d.id,start),undefined)
    assert.equal(again.status,'skipped')
  })
test('设备组件暂不可用整批等待，不改变授权，硬迁移错误保持禁用',()=>{
  const {s,now,create}=fixture()
  const taskId=create('dy_leads'),start=now+6000
  command(s,{op:'plan',plan:{taskId,start,repeat:'daily'}},now)
  s.orders=[]
  s.components[0].active=false
  tick(s,start)
  assert.ok(s.plans[0].enabled && !s.orders.length)
  s.components[0].active=true
  tick(s,start+500)
  assert.equal(s.orders[0].start,start)
  s.orders=[]
  s.tasks[0].migrationHold='需要核对迁移'
  tick(s,start+600)
  assert.ok(!s.plans[0].enabled && s.plans[0].migrationHold)
})
