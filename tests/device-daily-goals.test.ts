import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { Agent, defaults } from '../apps/client/agent.ts'
import { startLocal } from '../apps/client/local.ts'
import { appVersion } from '../apps/client/version.ts'
import { makeServer } from '../apps/server/api.ts'
import { hash, openStore } from '../apps/server/store.ts'
import { dailyChannel, dayKey, deviceDailyGoals, type DeviceDailyGoal } from '../packages/core/daily-goals.ts'
import { goalMetric, type ArchivedResult } from '../packages/core/model.ts'
import { prepareDailyTasks } from '../packages/core/task-retirement.ts'
import { legacyState } from './retirement-fixture.ts'

function migrated() {
  const s = legacyState()
  const { next, report } = prepareDailyTasks(s, s.now)
  assert.deepEqual(report.errors, [])
  return next
}

test('设备只读指标按当天账号和渠道累计，含归档成果、未决、超额和所有状态', () => {
  const s = migrated()
  const goals = deviceDailyGoals(s, 'pc', s.now)
  const row = (i: number, status: ArchivedResult['status'], completed: number, pendingQuota = 0): ArchivedResult => {
    const { id, taskId, kind, taskName, projectId, platform, account, day } = goals[i]
    const metric = goalMetric({ task: { kind }, write: true })
    return {
      id: 'archived' + i,
      projectId,
      account,
      platform,
      taskId,
      taskName,
      kind,
      status,
      write: true,
      created: s.now,
      stats: { [metric]: completed, pendingQuota },
      businessDay: day,
      dailyGoalId: id,
      channel: dailyChannel(kind),
    }
  }
  s.archivedResults!.push(
    row(0, 'done', 52),
    row(1, 'partial', 2),
    row(2, 'review', 1, 2),
    { ...row(0, 'done', 100), businessDay: dayKey(s.now - 86400000) },
    { ...row(0, 'done', 100), account: 'other' },
    { ...row(0, 'done', 100), write: false },
  )
  for (const [i, status] of [
    [3, 'running'],
    [4, 'queued'],
  ] as const) {
    const task = s.tasks[i],
      project = s.projects.find((p) => p.id === task.projectId)!
    const account = project.accounts.find((a) => a.account === goals[i].account)!
    s.orders.push({
      ...s.orders[0],
      id: 'live' + i,
      task,
      account,
      project,
      status,
      businessDay: goals[i].day,
      dailyGoalId: goals[i].id,
      stats: { sent: 2 },
      write: true,
    })
  }
  const snapshot = structuredClone(s)
  const rows = deviceDailyGoals(s, 'pc', s.now)
  assert.deepEqual(s, snapshot)
  assert.deepEqual(
    rows.slice(0, 6).map((g) => g.status),
    ['已达标', '可补余量', '待核对', '执行中', '已派单待领', '待派单'],
  )
  assert.deepEqual(
    rows.slice(0, 6).map((g) => g.orders),
    [1, 1, 1, 1, 1, 0],
  )
  assert.deepEqual([rows[0].completed, rows[0].excess, rows[0].pct, rows[0].met], [52, 2, 104, true])
  assert.deepEqual([rows[2].gap, rows[2].pendingQuota, rows[2].pct], [9, 2, 10])
  assert.deepEqual(deviceDailyGoals(s, 'pc', s.now + 86400000), [])
  assert.deepEqual(deviceDailyGoals(s, '', s.now), [])
  assert.deepEqual(deviceDailyGoals(s, 'unknown', s.now), [])
  s.projects[0].accounts[0].deviceId = 'other'
  assert.equal(deviceDailyGoals(s, 'pc', s.now).length, 14)
  s.projects[0].accounts[0].deviceId = undefined
  assert.ok(!deviceDailyGoals(s, 'other', s.now).some((g) => g.taskId === rows[0].taskId))
  s.tasks[2].version++
  s.tasks[3].daily!.enabled = false
  assert.equal(deviceDailyGoals(s, 'pc', s.now).length, 12)
})

test('轮询到 Windows 收件箱及本地 MCP 同步 16 项，隔离其他设备及历史快照，兼容旧中台', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'beacon-device-goals-'))
  const version = appVersion + '-wintest',
    origin = 'https://isolated.example'
  mkdirSync(join(folder, 'windows-test'))
  writeFileSync(
    join(folder, 'windows-test', version + '.json'),
    JSON.stringify({
      version,
      taskProtocol: 2,
      published: 1,
      taskWorkspace: true,
      folderAgent: true,
      dshAgent: true,
      dshAuto: true,
      files: [],
    }),
  )
  const s = migrated()
  s.devices = ['pc', 'other'].map((id) => ({
    id,
    name: id,
    version,
    os: 'Windows',
    profiles: [],
    env: {},
    group: '',
    bots: [],
    lastSeen: s.now,
    autoUpdate: true,
    component: version,
    paused: false,
  }))
  // 已删和已归档模板均保留当日成果，不能凭历史快照下发指标。
  const removed = s.dailyGoals![2]
  const archived = { ...s.tasks[4], id: 'archived', name: '不能下发', archived: true }
  s.tasks.push(archived)
  const day = dayKey(s.now)
  removed.day = day
  s.dailyGoals!.push({ ...removed, id: 'retired', taskId: archived.id, canonicalTaskId: archived.id })
  s.archivedResults!.push({ ...s.archivedResults![0], id: 'old', dailyGoalId: 'retired', taskId: archived.id })
  const store = openStore(folder, true)
  store.tx((data) => {
    data.state = s
    data.credentials = { [hash('first')]: 'pc', [hash('second')]: 'other' }
  })
  store.close()
  const api = makeServer({ folder, release: folder, origin, publicDebugOrigin: origin, password: '', deliveryOnly: true })
  const agent = new Agent(
    join(folder, 'pc'),
    { ...defaults, url: origin, pair: { id: 'pc', token: 'first', code: '', expires: 0 }, approved: true, pause: true },
    version,
    () => {},
    () => assert.fail(),
    { version, verify: () => '' },
  )
  const local = startLocal(agent, agent.folder, 0)
  t.after(async () => {
    await new Promise<void>((resolve) => local.close(() => resolve()))
    await api.close()
    rmSync(folder, { recursive: true, force: true })
  })
  await once(local, 'listening')
  const poll = async (token: string, payload: object) => {
    const r = await api.inject({
      method: 'POST',
      url: '/api/device/poll',
      payload,
      headers: { host: 'isolated.example', 'x-forwarded-proto': 'https', authorization: 'Bearer ' + token },
    })
    assert.equal(r.statusCode, 200, r.body.slice(0, 200))
    const result = r.json()
    assert.equal(result.deliveryOnly, true)
    assert.equal(result.order, undefined)
    return result
  }
  let received: DeviceDailyGoal[] = []
  let calls = 0
  agent.request = async (path, payload) => {
    assert.equal(path, 'device/poll')
    calls++
    const data = await poll('first', { ...(payload as object), os: 'Windows' })
    received = data.dailyGoals
    return data
  }
  agent.lastProbe = Date.now()
  await agent.cycle()
  const view = agent.view()
  assert.equal(received.length, 16, agent.message)
  assert.deepEqual(view.dailyGoals, received)
  assert.deepEqual(view.dailySummary, { day, count: 16, metCount: 0, totalTarget: 300, totalCompleted: 0 })
  assert.equal(view.deliveryOnly, true)
  assert.deepEqual(view.inbox, [])
  assert.deepEqual(view.jobs, [])
  assert.deepEqual(
    Object.keys(received[0]).sort(),
    [
      'id',
      'day',
      'projectId',
      'projectName',
      'taskId',
      'taskName',
      'kind',
      'platform',
      'account',
      'profile',
      'channel',
      'target',
      'completed',
      'pendingQuota',
      'gap',
      'excess',
      'pct',
      'met',
      'status',
      'orders',
    ].sort(),
  )
  assert.doesNotMatch(JSON.stringify(received), /不能下发|旧模板|private-token|历史凭据|永久保护|操作|other/)
  const second = await poll('second', {
    accept: false,
    name: 'other',
    os: 'Windows',
    version,
    env: {},
    profiles: [],
    bots: [],
    component: version,
    deviceId: 'pc',
  })
  assert.equal(second.dailyGoals.length, 1)
  assert.equal(second.dailyGoals[0].account, 'other')
  assert.ok(second.dailyGoals.every((g: DeviceDailyGoal) => !received.some((r) => r.id === g.id)))
  agent.save()
  assert.doesNotMatch(readFileSync(join(agent.folder, 'queue.json'), 'utf8'), /dailyGoals|dailySummary|每日/)

  async function rpc(manual: boolean, name?: string) {
    const cfg = JSON.parse(readFileSync(join(agent.folder, manual ? 'manual-mcp.json' : 'local-mcp.json'), 'utf8'))
    const response = await fetch(cfg.url, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + cfg.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 1,
        jsonrpc: '2.0',
        method: name ? 'tools/call' : 'tools/list',
        params: { name, arguments: {} },
      }),
    })
    assert.equal(response.status, 200)
    return (await response.json()).result
  }
  const available = (await rpc(false)).tools.map((t: { name: string }) => t.name)
  assert.ok(available.includes('beacon_daily_goals') && !available.includes('beacon_request'))
  const manual = (await rpc(true)).tools
  assert.equal(manual.length, 11)
  assert.ok(manual.every((t: { name: string }) => t.name.startsWith('beacon_task_')))
  assert.equal((await rpc(true, 'beacon_daily_goals')).isError, true)
  const query = async (name: string) => JSON.parse((await rpc(false, name)).content[0].text)
  assert.deepEqual(await query('beacon_daily_goals'), { ...view.dailySummary, goals: received })
  const queue = await query('beacon_queue')
  assert.deepEqual(queue.dailySummary, view.dailySummary)
  assert.deepEqual(queue.dailyGoals, received)
  assert.deepEqual(queue.jobs, [])
  assert.equal(calls, 1)
  agent.dailyGoals = [
    { ...received[0], met: true, completed: 50 },
    { ...received[1], day: dayKey(s.now - 86400000) },
  ]
  assert.deepEqual(agent.view().dailySummary, { day, count: 1, metCount: 1, totalTarget: 50, totalCompleted: 50 })
  agent.lastProbe = Date.now()
  agent.request = async () => ({ name: 'pc', controls: [], deliveryOnly: true })
  await agent.cycle()
  assert.deepEqual((await query('beacon_daily_goals')).goals, [])
  assert.equal(agent.view().dailySummary.count, 0)
})

test('客户端脚本语法和只读指标列表，显示任务、Profile、达成率、状态和工作台入口', () => {
  execFileSync(process.execPath, ['--check', 'apps/client/ui.js'])
  class Element {
    textContent = ''
    children: Element[] = []
    dataset: Record<string, string> = {}
    setAttribute() {}
    append(...children: Element[]) {
      this.children.push(...children)
    }
    prepend(...children: Element[]) {
      this.children.unshift(...children)
    }
    replaceChildren(...children: Element[]) {
      this.children = children
    }
  }
  const nodes: Record<string, Element> = {}
  const render = runInNewContext(readFileSync('apps/client/ui.js', 'utf8') + '\n;renderDaily', {
    document: {
      getElementById: (id: string) => (nodes[id] ??= new Element()),
      createElement: () => new Element(),
      querySelectorAll: () => [],
    },
    window: { beacon: () => new Promise(() => {}) },
    setInterval: () => {},
  })
  const s = migrated(),
    dailyGoals = deviceDailyGoals(s, 'pc', s.now)
  render({ dailyGoals, dailySummary: { count: 16, metCount: 0, totalCompleted: 0, totalTarget: 300, day: dayKey(s.now) } })
  assert.equal(nodes.dailyRows.children.length, 16)
  assert.equal(nodes.dailyTotal.textContent, '0 / 300')
  assert.equal(nodes.dailyMet.textContent, '0 / 16')
  assert.match(JSON.stringify(nodes.dailyRows.children[0]), /抖音私信互关.*路永泰.*Profile 3.*0 \/ 50.*0%.*待派单/)
  assert.match(readFileSync('apps/client/index.html', 'utf8'), /data-go="today"/)
  assert.match(readFileSync('apps/client/main.ts', 'utf8'), /'#today'/)
})
