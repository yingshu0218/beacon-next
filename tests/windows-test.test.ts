import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Agent, defaults } from '../apps/client/agent.ts'
import { checkPack, unpack } from '../apps/client/updates.ts'
import { windowsBundle } from '../apps/client/windows-bundle.ts'
import { makeServer } from '../apps/server/api.ts'
import { claim, command } from '../packages/core/domain.ts'
import { componentFor, dshOptions, emptyState, type State } from '../packages/core/model.ts'

const version = '1.0.14-wintest'
const model = 'test/flash'
const temp = () => mkdtempSync(join(tmpdir(), 'beacon-win-test-'))

test('Windows 测试安装包只加载本机固定文件，拒绝篡改和网络替换，常规组件要求原签名', async t => {
  const dir = temp()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const hashes: Record<string, string> = {}
  for (const name of ['client.cjs', 'runner.cjs', 'ui.js']) {
    writeFileSync(join(dir, name), name)
    hashes[name] = createHash('sha256').update(name).digest('hex')
  }
  const local = windowsBundle(dir, { version, hashes })
  assert.equal(checkPack('unused', version, local), dir)
  assert.throws(() => checkPack('unused', version), /签名/)
  assert.throws(() => checkPack('unused', '1.0.13', local), /签名/)
  assert.throws(() => unpack({ payload: JSON.stringify({ version, files: hashes }), signature: '' }, version), /签名/)
  const client = new Agent(dir, { ...defaults, approved: true, pair: { token: 'fake', code: '', id: 'test', expires: 1 } },
    version, () => {}, () => assert.fail('不能切换远端组件'), local)
  client.lastProbe = Date.now()
  const requests: string[] = []
  client.request = async (path, data) => {
    requests.push(path)
    assert.equal((data as { windowsTest: boolean }).windowsTest, true)
    return { version: '1.0.13', controls: [] }
  }
  await client.cycle()
  assert.equal(await client.ensure(version), dir)
  await assert.rejects(client.ensure('1.0.15-wintest'), /安装/)
  assert.deepEqual(requests, ['device/poll'])
  writeFileSync(join(dir, 'runner.cjs'), 'changed')
  await assert.rejects(client.ensure(version), /不完整/)
  assert.throws(() => windowsBundle(dir, { version: '1.0.13', hashes }), /清单/)
})

test('Windows 整包升级不改排期单，到点用新版领取，禁止降级、越过锁定或缺失 DSH 能力', () => {
  const s = emptyState(), start = s.now + 2 * 86400_000
  const next = '1.0.100-wintest', prev = '1.0.99-wintest'
  for (const v of [prev, next, '1.0.9-wintest'])
    s.components.push({ taskProtocol:2, version: v, published: 1, active: false, files: [], windowsTest: true,
      taskWorkspace: true, dshAgent: true, dshAuto: true })
  s.devices.push({ taskProtocol:2, id: 'pc', os: 'Windows', name: 'pc', profiles: ['A'], lastSeen: s.now,
    version: prev, component: prev, env: {}, group: '', paused: false, bots: [],
    autoUpdate: true, windowsTest: true, canWorkspace: true, canDeliver:true, dshAgent: true, dshModels: [model] })
  command(s, { op: 'project', project: {
    name: '模拟项目', accounts: [{ profile: 'A', account: 'a', platform: '抖音', deviceId: 'pc' }],
  } })
  command(s, { op: 'task', task: {
    projectId: s.projects[0].id, name: '模拟任务', kind: 'dy_leads', mode: 'dsh', dshModel: model,
  } })
  command(s, { op: 'run', taskId: s.tasks[0].id, start })
  const original = structuredClone(s.orders)
  assert.equal(original[0].component, prev)
  const d = s.devices[0]
  d.version = next
  d.lastSeen = start - 1
  assert.equal(claim(s, d.id, start - 1), undefined)
  assert.deepEqual(s.orders, original)
  d.autoUpdate = false
  assert.equal(claim(s, d.id, start), undefined)
  d.autoUpdate = true
  d.version = '1.0.9-wintest'
  assert.equal(claim(s, d.id, start), undefined)
  d.version = next
  s.components[1].dshAuto = false
  assert.equal(claim(s, d.id, start), undefined)
  s.components[1].dshAuto = true
  const delivered = claim(s, d.id, start)!
  assert.equal(delivered.component, next)
  assert.equal(s.orders[0].component, prev)
  assert.equal(s.orders[0].id, original[0].id)
  assert.equal(s.orders[0].attempts.length, 1)
  assert.deepEqual(delivered, { ...s.orders[0], component: next })
  assert.deepEqual(delivered.task, original[0].task)
  assert.equal(delivered.start, start)
  assert.equal(delivered.deadline, original[0].deadline)
})

test('测试站按安装包匹配 DSH，普通客户端不领测试单，保留旧单和锁定版，测试组件不能被发布或设成全局默认', async t => {
  const dir = temp(), origin = 'https://test.example'
  const base = { taskProtocol:2, published: 1, taskWorkspace: true, folderAgent: true, dshAgent: true }
  mkdirSync(join(dir, 'components'))
  mkdirSync(join(dir, 'windows-test'))
  writeFileSync(join(dir, 'components/1.0.13.json'), JSON.stringify({
    payload: JSON.stringify({ ...base, version: '1.0.13', files: { 'runner.cjs': '' } }),
  }))
  const upgraded = '1.0.15-wintest'
  for (const v of [version, upgraded])
    writeFileSync(join(dir, 'windows-test', v + '.json'), JSON.stringify({
      ...base, version: v, dshAuto: true, files: ['runner.cjs', 'xhs-comments.js'],
    }))
  const config = { folder: dir, release: dir, password: crypto.randomUUID(), origin }
  let app = makeServer({ ...config, publicDebugOrigin: origin })
  t.after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }) })
  const host = { host: 'test.example', 'x-forwarded-proto': 'https' }
  const post = (url: string, payload: object, token = '') => app.inject({
    method: 'POST', url, headers: { ...host, origin, authorization: 'Bearer ' + token }, payload,
  })
  const read = async () => (await app.inject({ url: '/api/state', headers: host })).json<State>()
  const cmd = async (payload: object) => {
    const response = await post('/api/command', payload)
    assert.equal(response.statusCode, 200, response.body.slice(0, 150))
    return response.json<State>()
  }
  const pair = (await post('/api/pair', { os: 'Windows', name: '模拟设备' })).json()
  await post('/api/pair/status', {}, pair.token)
  const poll = async (windowsTest: boolean, accept = false, v = windowsTest ? version : '1.0.13', known?: string[]) => {
    const reply = await post('/api/device/poll', {
      taskProtocol:2, os: 'Windows', name: '模拟设备', component: v, version: v, windowsTest,
      dshModels: [model], dshDefault: model, canWorkspace: true, canDeliver:true, dshAgent: true,
      bots: ['default'], profiles: ['A'], env: {}, accept, known,
    }, pair.token)
    assert.equal(reply.statusCode, 200)
    return reply.json()
  }
  assert.equal((await poll(false)).version, '1.0.13')
  const projectId = (await cmd({ op: 'project', project: {
    name: '模拟项目', accounts: [{ profile: 'A', account: 'a', platform: '抖音', deviceId: pair.id }],
  } })).projects[0].id
  const task = (await cmd({ op: 'task', task: { projectId, name: '模拟任务', kind: 'dy_leads' } })).tasks[0]
  const old = (await cmd({ op: 'run', taskId: task.id, start: Date.now() + 3600000 })).orders[0]
  assert.equal(old.component, '1.0.13')
  assert.equal((await poll(true)).version, version)
  const s = await read()
  assert.equal(componentFor(s, s.devices[0])?.version, version)
  assert.equal(componentFor(s)?.version, '1.0.13')
  assert.deepEqual(dshOptions(s, s.projects[0].accounts).models, [model])
  assert.equal((await post('/api/command', { op: 'component', version })).statusCode, 400)
  assert.equal((await app.inject({ url: '/api/components/' + version, headers: { ...host, authorization: 'Bearer ' + pair.token } })).statusCode, 404)
  const key = (await post('/api/key', {})).json().token
  assert.equal((await post('/api/releases', { payload: JSON.stringify({ version }), signature: '' }, key)).statusCode, 400)
  await cmd({ op: 'task', task: { ...task, mode: 'dsh', dshModel: model } })
  const current = await cmd({ op: 'run', taskId: task.id })
  assert.equal(current.orders[0].component, version)
  assert.equal(current.orders.find(o => o.id === old.id)?.component, '1.0.13')
  assert.equal((await poll(false, true)).order, undefined)
  const delivered = (await poll(true, true, upgraded)).order
  assert.equal(delivered.component, upgraded)
  assert.equal(delivered.id, current.orders[0].id)
  assert.deepEqual((await poll(true, false, upgraded, [])).order, delivered)
  const after = await read()
  assert.equal(after.orders[0].component, version)
  assert.equal(after.orders[0].attempts.length, 1)
  assert.deepEqual(after.orders[1], old)
  assert.equal((await cmd({ op: 'run', taskId: task.id, start: Date.now() + 7200000 })).orders[0].component, upgraded)
  await cmd({ op: 'device', id: pair.id, autoUpdate: false, component: '1.0.13' })
  await poll(true)
  const pinned = await read()
  assert.equal(componentFor(pinned, pinned.devices[0])?.version, '1.0.13')
  assert.deepEqual(dshOptions(pinned, pinned.projects[0].accounts).models, [])
  await app.close()
  app = makeServer(config)
  const cookie = String((await post('/api/login', { password: config.password })).headers['set-cookie']).split(';')[0]
  const normal = (await app.inject({ url: '/api/state', headers: { ...host, cookie } })).json<State>()
  assert.deepEqual(normal.components.map(c => c.version), ['1.0.13'])
})
