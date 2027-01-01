import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Agent, defaults } from '../apps/client/agent.ts'
import { handbookView, manualPrompt } from '../apps/client/delivery.ts'
import { makeServer } from '../apps/server/api.ts'
import { claim, command, forDevice, report, tick } from '../packages/core/domain.ts'
import { emptyState, type State } from '../packages/core/model.ts'

test('仅下发保留旧单、定时、授权及绑定，旧客户端不领取，补发不转为自动执行', () => {
  const s = emptyState(), start = s.now + 60000
  const v = '1.0.17-wintest'
  s.components.push({ taskProtocol:2, version: v, published: 1, windowsTest: true, active: false, files: [],
    taskWorkspace: true, dshAgent: true, dshAuto: true })
  s.devices.push({ taskProtocol:2, id: 'pc', os: 'Windows', version: v, component: v, autoUpdate: true, windowsTest: true,
    lastSeen: start, name: '模拟电脑', group: '', paused: false, canWorkspace: true, dshAgent: true,
    dshModels: ['test/model'], env: {}, profiles: ['A'], bots: [] })
  const device = s.devices[0]
  command(s, { op: 'project', project: { name: '模拟项目',
    accounts: [{ deviceId: 'pc', profile: 'A', account: 'a', platform: '抖音' }] } })
  command(s, { op: 'task', task: { projectId: s.projects[0].id, name: '旧单', kind: 'dy_leads',
    mode: 'dsh', dshModel: 'test/model' } })
  command(s, { op: 'run', taskId: s.tasks[0].id, start })
  const original = structuredClone(s.orders)
  s.deliveryOnly = true
  device.dshModels = []
  device.dshAgent = false
  const upgraded = '1.0.18-wintest'
  s.components.push({ ...s.components[0], dshAuto: false, version: upgraded })
  device.version = device.component = upgraded
  tick(s, start - 1)
  assert.deepEqual(s.orders, original)
  tick(s, start)
  assert.equal(claim(s, 'pc', start), undefined)
  device.canDeliver = true
  device.profiles = ['B']
  assert.equal(claim(s, 'pc', start), undefined)
  device.profiles = ['A']
  const received = claim(s, 'pc', start)!
  assert.equal(received.component, upgraded)
  assert.equal(s.orders[0].component, v)
  assert.deepEqual(received.task, original[0].task)
  assert.equal(received.attempts[0].deliveryOnly, true)
  assert.equal(received.write, false)
  assert.equal(forDevice(s, received, { ...device, canDeliver: false }), undefined)
  s.deliveryOnly = false
  assert.equal(forDevice(s, received, { ...device, canDeliver: false }), undefined)
  const event = { id: received.id, attempt: received.attempts[0].id, seq: 1, step: 0, message: '收单' }
  assert.throws(() => report(s, 'pc', { ...event, status: 'done' }), /只能确认收单/)
  assert.throws(() => report(s, 'pc', { ...event, status: 'waiting', stats: { sent: 1 } }), /只能确认收单/)
  for(const action of ['pause','stop']) {
    const copy=structuredClone(s)
    command(copy,{op:'control',id:event.id,action},start)
    report(copy,'pc',{...event,status:'waiting'},start)
    const o=copy.orders[0]
    assert.equal(o.status,action==='pause'?'paused':'stopped')
    assert.equal(o.attempts[0].status,'waiting')
    if(action==='pause'){
      command(copy,{op:'control',id:event.id,action:'resume'},start)
      assert.equal(o.status,'waiting')
      assert.equal(claim(copy,'pc',start),undefined)
      assert.equal(o.attempts.length,1)
    }
  }
  report(s, 'pc', { ...event, status: 'waiting' })
  assert.equal(s.orders[0].status, 'waiting')
  assert.equal(s.orders[0].attempts.length, 1)
})

test('中台至收件箱覆盖六种任务模式，断网重启只补回执，正式领取指令和手册均校验原始文件', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'beacon-delivery-'))
  const origin = 'https://test.example', version = '1.0.18-wintest'
  mkdirSync(join(dir, 'components'))
  mkdirSync(join(dir, 'windows-test'))
  writeFileSync(join(dir, 'windows-test', version + '.json'), JSON.stringify({
    taskProtocol:2, version, published: 1, files: ['runner.cjs'], taskWorkspace: true, dshAgent: false, dshAuto: false, folderAgent: false,
  }))
  const app = makeServer({ folder: dir, release: dir, origin, publicDebugOrigin: origin, password: '', deliveryOnly: true })
  t.after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }) })
  const headers = { host: 'test.example', origin, 'x-forwarded-proto': 'https' }
  const post = (path: string, payload: object, token = '') => app.inject({
    method: 'POST', url: '/api/' + path, headers: { ...headers, authorization: 'Bearer ' + token }, payload,
  })
  const state = async () => (await app.inject({ url: '/api/state', headers })).json<State>()
  const pair = (await post('pair', { os: 'Windows', name: '模拟电脑' })).json()
  await post('pair/status', {}, pair.token)
  const cmd = async (payload: object) => {
    const response = await post('command', payload)
    assert.equal(response.statusCode, 200, response.body.slice(0, 200))
    return response.json<State>()
  }
  const projectId = (await cmd({ op: 'project', project: { name: '对比项目',
    accounts: [{ deviceId: pair.id, profile: 'A', account: 'demo', platform: '抖音' }] } })).projects[0].id
  await cmd({ op: 'doc', doc: { projectId, title: '说明', body: '同一份测试资料' } })
  let disconnect = false, executions = 0, downloads = 0
  const client = () => {
    const agent = new Agent(join(dir, 'local'), { ...defaults, model: { ...defaults.model, key: 'local-secret' },
      pair, approved: true, dshDefault: 'test/model', workbuddy: true }, version, () => {}, () => {},
      { version, verify: () => { downloads++; throw Error('禁止运行组件') } })
    agent.env = { profiles: ['A'], bots: [], env: {} }
    agent.execute = async () => { executions++ }
    agent.request = async (path, payload) => {
      if (disconnect && path === 'device/report') throw Error('模拟断网')
      const data = path === 'device/poll' ? { ...payload as object, os: 'Windows', canDiagnose: false } : payload as object
      const response = await post(path, data, pair.token)
      if (response.statusCode !== 200) throw Error(response.body.slice(0, 200))
      return response.json()
    }
    return agent
  }
  let agent = client()
  async function cycle() {
    agent.lastProbe = Date.now()
    await agent.cycle()
    agent.dispatch()
  }
  await cycle()
  assert.equal((await state()).deliveryOnly, true)
  const modes = ['script', 'hybrid', 'hermes', 'workbuddy', 'folder', 'dsh']
  for (const mode of modes) {
    const task = (await cmd({ op: 'task', task: { projectId, mode, name: mode, kind: 'dy_leads',
      dshModel: mode === 'dsh' ? 'test/model' : undefined } })).tasks[0]
    assert.equal((await post('device/request', { taskId: task.id }, pair.token)).statusCode, 403)
    const original = (await cmd({ op: 'run', taskId: task.id })).orders[0]
    await cycle()
    const item = agent.view().inbox[0]
    assert.ok(item, agent.message)
    assert.equal(item.workspace.orderId, original.id)
    const file = join(item.workspace.runDir, 'task.json')
    const bytes = readFileSync(file, 'utf8')
    assert.equal(JSON.parse(bytes).task.mode, mode)
    assert.equal(JSON.parse(bytes).documents[0].title, '说明')
    assert.ok(!bytes.includes('同一份测试资料'))
    assert.ok(!bytes.includes(pair.token) && !bytes.includes('local-secret'))
    assert.match(handbookView(item).body,/尚未领取/)
    assert.throws(()=>manualPrompt({...item,protocol:undefined}),/历史/)
    for (const bridge of [undefined,{path:'connector.cjs',folder:dir}]) {
      const prompt=manualPrompt(item,bridge)
      assert.match(prompt,/beacon_task_claim/)
      assert.ok(prompt.includes(item.workspace.attemptId) && !prompt.includes(pair.token))
    }
    assert.equal(readFileSync(file, 'utf8'), bytes)
    assert.deepEqual(readdirSync(item.workspace.runDir).sort(), [
      'progress.json', 'run.json', 'task.json', '执行手册.md',
    ].sort())
    if (mode === 'script') {
      disconnect = true
      await cycle()
      assert.equal(agent.view().pending, 1)
      agent = client()
      disconnect = false
    }
    await cycle()
    assert.equal(agent.view().pending, 0, agent.message)
    assert.equal(agent.state.jobs.length, 0)
    const saved = (await state()).orders[0]
    assert.equal(saved.status, 'waiting')
    assert.equal(saved.attempts.length, 1)
    assert.equal(saved.attempts[0].logs.length, 1)
    assert.deepEqual(saved.stats, {})
    assert.match(saved.message, /已送达/)
  }
  assert.equal(agent.view().inbox.length, modes.length)
  assert.equal(executions, 0)
  assert.equal(downloads, 0)
  const last = agent.view().inbox[0]
  writeFileSync(join(last.workspace.runDir, 'task.json'), '{}')
  assert.throws(() => manualPrompt(last), /已变化/)
  assert.throws(() => handbookView(last), /已变化/)
})
