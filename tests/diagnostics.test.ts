import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as sleep } from 'node:timers/promises'
import { makeServer } from '../apps/server/api.ts'
import { diagnose, diagnosticPoll } from '../apps/server/diagnostics.ts'
import { command, tick, claim } from '../packages/core/domain.ts'
import { emptyState, profileLabel, type Device } from '../packages/core/model.ts'
import { Agent, readProfiles } from '../apps/client/agent.ts'
import { install } from '../apps/client/updates.ts'
import { appVersion } from '../apps/client/version.ts'
import { runDiagnostic } from '../apps/client/diagnostics.ts'
import { renderScreeningScript } from '../packages/runtime/ego.ts'

test('Profile 名称只作展示，同名保留编号，兼容旧格式，不带出其他字段', () => {
  const dir = readProfiles([
    { id: 'Profile 1', name: ' 示例名称 ', email: 'neverUpload' },
    { id: 'Profile 2', name: '示例名称' },
    { id: 'Profile 1', name: '重复 ID' },
    { id: 'Profile 3', name: ' ' },
    'Default',
    null,
    { name: '无编号' },
  ])
  assert.deepEqual(dir.profiles, ['Profile 1', 'Profile 2', 'Profile 3', 'Default'])
  assert.deepEqual(dir.profileNames, { 'Profile 1': '示例名称', 'Profile 2': '示例名称' })
  assert.equal(profileLabel(dir, 'Profile 1'), '示例名称（Profile 1）')
  assert.equal(profileLabel(dir, 'Profile 2'), '示例名称（Profile 2）')
  assert.equal(profileLabel(dir, 'Profile 3'), 'Profile 3')
  assert.equal(profileLabel(undefined, 'Default'), 'Default')
})

function setup() {
  const s = emptyState()
  const device: Device = {
    id: 'pc',
    name: 'pc',
    version: '1.0.4',
    os: 'Windows',
    profiles: ['A'],
    lastSeen: s.now,
    env: {},
    group: '',
    component: '1.0.4',
    autoUpdate: true,
    paused: false,
    bots: [],
    canDiagnose: true,
  }
  s.devices.push(device)
  s.components.push({ active: true, version: device.version, files: [], published: s.now })
  command(
    s,
    {
      op: 'project',
      project: {
        name: '测试',
        accounts: [{ deviceId: 'pc', account: 'self', platform: '小红书', profile: 'A' }],
      },
    },
    s.now,
  )
  const env = { op: 'diagnose', id: 'pc', kind: 'environment' }
  const login = { ...env, kind: 'account', platform: '小红书', projectId: s.projects[0].id }
  const browser = { ...env, kind: 'browser', profile: 'A' }
  return { s, device, env, login, browser }
}

test('公开模式只接受白名单请求，拒绝站点、账号、任意脚本和无效 Profile', () => {
  const { s, device, env, login, browser } = setup()
  for (const request of [
    login,
    { ...env, url: 'https://example.com' },
    { ...browser, script: 'x' },
    { ...browser, profile: 'B' },
    { ...env, kind: 'shell' },
  ]) {
    assert.throws(() => diagnose(s, request, true))
  }
  device.canDiagnose = false
  assert.throws(() => diagnose(s, env, false), /更新/)
  device.canDiagnose = true
  device.paused = true
  assert.throws(() => diagnose(s, env, true), /恢复/)
  device.paused = false
  device.lastSeen -= 46000
  assert.throws(() => diagnose(s, env, true), /离线/)
  assert.equal(device.diagnostics, undefined)
})

test('已认证账号核验只引用同机绑定，重新绑定、切换公开站均中止在途核验', () => {
  const { s, device, login } = setup()
  assert.throws(() => diagnose(s, { ...login, platform: '抖音' }, false))
  diagnose(s, login, false)
  assert.equal(diagnosticPoll(s, device, false, false, true)?.expected, 'self')
  assert.ok(!JSON.stringify(device.diagnostics).includes('self'))
  assert.equal(diagnosticPoll(s, device, true, false, true), undefined)
  assert.equal(device.diagnostics?.[0].error, 'changed')
  diagnose(s, login, false)
  command(s, { op: 'project', project: s.projects[0] }, s.now)
  assert.equal(device.diagnostics?.[0].status, 'failed')
})

test('诊断等待设备空闲，不与业务并发，过期可恢复派单，迟到回执不覆盖', () => {
  const { s, device, env } = setup()
  Object.assign(device,{taskProtocol:2,canDeliver:true,canWorkspace:true,bots:['default']})
  s.projects[0].accounts.push({ deviceId: 'pc', account: 'a'.repeat(24), platform: '抖音', profile: 'A' })
  command(
    s,
    { op: 'task', task: { name: '互关', kind: 'dy_mutual', mode: 'hybrid', projectId: s.projects[0].id,
      params: { target: 'target-user', criteria:'相关行业', message: '诊断用测试' } } },
    s.now,
  )
  command(s, { op: 'run', write: true, taskId: s.tasks[0].id }, s.now)
  diagnose(s, env, false)
  assert.equal(diagnosticPoll(s, device, false, false, false), undefined)
  const check = diagnosticPoll(s, device, false, false, true)!
  assert.equal(claim(s, device.id, s.now), undefined)
  tick(s, s.now + 120001)
  device.lastSeen = s.now
  assert.equal(device.diagnostics?.[0].error, 'expired')
  assert.equal(diagnosticPoll(s, device, false, false, true, { id: check.id, passed: 4 }), undefined)
  assert.equal(device.diagnostics?.[0].error, 'expired')
  assert.ok(claim(s, device.id, s.now))
  diagnose(s, env, false)
  assert.equal(diagnosticPoll(s, device, false, false, true), undefined)
})

test('中台心跳按设备隔离，自动验收只触发一次，幂等、重启、限频和脱敏回传', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'diagnostic-api-'))
  const origin = 'https://test.example'
  const cfg = { origin, publicDebugOrigin: origin, password: '', folder, release: folder }
  let server = makeServer(cfg)
  t.after(() => server.close())
  const headers = { host: 'test.example', 'x-forwarded-proto': 'https' }
  const post = (path: string, payload: object, token = '', key = '') =>
    server.inject({
      method: 'POST',
      url: '/api/' + path,
      headers: { ...headers, authorization: 'Bearer ' + token, 'idempotency-key': key },
      payload,
    })
  const state = async () => (await server.inject({ url: '/api/state', headers })).json()
  const info = { os: 'Windows', name: '验收' }
  async function pair() {
    const p = (await post('pair', info)).json()
    await post('pair/status', {}, p.token)
    return p
  }
  const a = await pair(),
    b = await pair()
  const poll = (token: string, more: object = {}) =>
    post(
      'device/poll',
      {
        ...info,
        version: appVersion,
        component: appVersion,
        env: {},
        profiles: ['A'],
        bots: [],
        known: [],
        accept: true,
        canDiagnose: true,
        diagnosticReady: true,
        ...more,
      },
      token,
    )
  const auto = (await poll(a.token, { profileNames: { A: '名称', B: '未上报编号' } })).json().diagnostic
  assert.deepEqual((await state()).devices[0].profileNames, { A: '名称' })
  assert.equal(auto.kind, 'environment')
  await poll(a.token, { profileNames: { A: '已更名' } })
  assert.deepEqual((await state()).devices[0].profileNames, { A: '已更名' })
  assert.equal((await poll(a.token)).json().diagnostic.id, auto.id)
  assert.equal((await state()).devices[0].profileNames, undefined)
  const receipt = { id: auto.id, passed: 4 }
  await poll(b.token, { diagnosticReceipt: receipt })
  assert.equal((await state()).devices[0].diagnostics[0].passed, 0)
  assert.equal(
    (await poll(a.token, { diagnosticReceipt: { ...receipt, raw: 'not allowed' } })).statusCode,
    400,
  )
  assert.equal(
    (await poll(a.token, { diagnosticReceipt: { ...receipt, error: 'credentials' } })).statusCode,
    400,
  )
  assert.equal((await poll(a.token, { diagnosticReceipt: receipt })).json().diagnostic, undefined)
  const cmd = { op: 'diagnose', id: a.id, kind: 'browser', profile: 'A' }
  assert.equal(
    (await post('command', { op: 'diagnose', id: a.id, kind: 'account', projectId: 'X', platform: '小红书' }))
      .statusCode,
    400,
  )
  for (let i = 0; i < 2; i++) assert.equal((await post('command', cmd, '', 'same')).statusCode, 200)
  assert.equal((await post('command', cmd)).statusCode, 400)
  const next = (await poll(a.token)).json().diagnostic
  assert.equal(next.kind, 'browser')
  assert.equal(next.expected, undefined)
  assert.equal((await poll(a.token, { diagnosticReceipt: { id: next.id, passed: 3 } })).statusCode, 200)
  assert.equal((await poll(a.token, { diagnosticReceipt: { id: next.id, passed: 2 } })).statusCode, 400)
  await server.close()
  server = makeServer(cfg)
  assert.equal((await poll(a.token)).json().diagnostic.id, next.id)
  await poll(a.token, { diagnosticReceipt: { id: next.id, passed: 4, error: 'readback' } })
  assert.match((await post('command', cmd)).body, /每分钟/)
  const result = await state()
  assert.deepEqual(
    result.devices[0].diagnostics.map((c: any) => c.status),
    ['failed', 'done'],
  )
  assert.equal(result.orders.length, 0)
  const upgrade = (await poll(a.token, { version: '2.0.0-qa' })).json().diagnostic
  assert.equal(upgrade.version, '2.0.0-qa')
  assert.equal(upgrade.kind, 'environment')
})

const manifest = 'release/components/' + appVersion + '.json'
test('签名组件自测、Profile 消失和文件变更均有确定的诊断结果', { skip: !existsSync(manifest) }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'diagnostic-pack-'))
  const dir = join(root, 'versions')
  install(dir, appVersion, JSON.parse(readFileSync(manifest, 'utf8')))
  const c = { id: 'check', kind: 'environment' as const, version: appVersion, remaining: 30000 }
  const run = (profiles: string[]) =>
    runDiagnostic(
      c,
      root,
      undefined,
      AbortSignal.timeout(5000),
      async () => profiles,
      () => {},
    )
  assert.equal(await run(['A']), undefined)
  assert.equal(await run([]), 'profile')
  writeFileSync(join(dir, appVersion, 'runner.cjs'), 'bad')
  assert.equal(await run(['A']), 'package')
})

test(
  '真实 HTTP 设备自动自测、浏览器脚本回执补报、回滚到 1.0.3',
  {
    skip:
      !process.env.BEACON_E2E ||
      process.platform === 'win32' ||
      !existsSync(manifest) ||
      !existsSync('release/components/1.0.3.json'),
  },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'diagnostic-qa-'))
    const password = crypto.randomUUID()
    const server = makeServer({ folder: root, release: resolve('release'), password })
    const url = await server.listen({ host: '127.0.0.1', port: 0 })
    t.after(() => server.close())
    const login = await server.inject({ method: 'POST', url: '/api/login', payload: { password } })
    const headers = { cookie: String(login.headers['set-cookie']).split(';')[0] }
    const cmd = async (payload: object) => {
      const res = await server.inject({ method: 'POST', url: '/api/command', headers, payload })
      assert.equal(res.statusCode, 200, res.body.slice(0, 100))
      return res.json()
    }
    const script = join(root, 'ego-browser')
    writeFileSync(
      script,
      `#!/usr/bin/env node
let input='';for await(const s of process.stdin)input+=s
if(input.includes('items:(await profiles())')) console.log(JSON.stringify({items:[{id:'A',name:'模拟名称',extra:'neverUpload'}]}))
else if(input.includes('"kind":"browser"')&&input.includes('Beacon验收42'))console.log(JSON.stringify({passed:6,debug:'neverUpload'}))
else process.exit(2)`,
      { mode: 0o700 },
    )
    const dir = join(root, 'device')
    const config = { url, model: { url, bots: [] }, ego: script }
    let switched = ''
    const make = () =>
      new Agent(
        dir,
        config,
        appVersion,
        () => {},
        (v) => {
          switched = v
        },
      )
    const agent = make()
    await agent.connect(url)
    const id = agent.config.pair!.id
    await cmd({ op: 'approve', id })
    await cmd({ op: 'component', version: appVersion })
    install(join(dir, 'versions'), appVersion, JSON.parse(readFileSync(manifest, 'utf8')))
    const finish = async () => {
      await agent.cycle()
      for (let i = 0; i < 150 && agent.state.checking; i++) await sleep(30)
      assert.equal(agent.state.checking, false)
      assert.equal(agent.state.diagnostic?.error, undefined)
    }
    await finish()
    assert.equal(agent.state.diagnostic?.passed, 4)
    await agent.cycle()
    await cmd({ op: 'diagnose', id, kind: 'browser', profile: 'A' })
    await finish()
    assert.equal(agent.state.diagnostic?.passed, 6)
    const recovered = make()
    await recovered.cycle()
    const updated = await cmd({ op: 'device', id, autoUpdate: false, component: '1.0.3' })
    assert.equal(updated.devices[0].diagnostics[0].status, 'done')
    assert.deepEqual(updated.devices[0].profileNames, { A: '模拟名称' })
    assert.ok(!JSON.stringify(updated).includes('neverUpload'))
    assert.equal(updated.orders.length, 0)
    await recovered.cycle()
    assert.equal(switched, '1.0.3')
  },
)

test('登录核验在独立空间只报告匹配、账号不符、需要验证和页面未知，不读取账号列表', async () => {
  const text = readFileSync('components/ego/diagnostic-flow.js', 'utf8')
  const source = renderScreeningScript(
    text,
    '',
    { id: 'check', kind: 'account', profile: 'A', platform: '小红书', expected: 'self' },
    '',
    '',
  )
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor
  const invoke = new AsyncFunction('listTaskSpaces', 'taskSpace', 'console', source)
  for (const [state, error] of [
    [{ id: 'self' }, undefined],
    [{ id: 'wrong' }, 'mismatch'],
    [{ error: 'login' }, 'login'],
    [{}, 'unknown'],
  ] as const) {
    let active = false,
      result: any
    const page = {
      goto: async (url: string) => assert.equal(url, 'https://www.xiaohongshu.com/explore'),
      evaluate: async () => state,
      waitForTimeout: async () => {},
    }
    await invoke(
      async () => (active ? [{ name: 'Beacon 诊断 check', id: 1, ownership: 'agent' }] : []),
      async () => {
        active = true
        return {
          spaceId: 1,
          page: () => page,
          finish: async () => {
            active = false
          },
        }
      },
      {
        log: (s: string) => {
          result = JSON.parse(s)
        },
      },
    )
    assert.equal(active, false)
    assert.equal(result.error, error)
    assert.equal(result.passed === 5, !error)
    assert.ok(!JSON.stringify(result).includes('self'))
  }
})

test('指定 Profile 的登录核对不需要项目绑定，只看首页，结果不包含本机账号', async () => {
  const src = readFileSync('components/ego/diagnostic-flow.js','utf8')
  const source = renderScreeningScript(src, '', {id:'login',kind:'xhs-session',profile:'A',alias:'太极',platform:'小红书'},'','')
  const AsyncFunction=Object.getPrototypeOf(async()=>{}).constructor
  const invoke = new AsyncFunction('profiles','listTaskSpaces','taskSpace','console',source)
  for (const [name,identity,expected] of [
    ['太极',{id:'user-secret'},undefined],
    ['太极',{error:'login'},'login'],
    ['太极',{login:true},'login'],
    ['其他',{id:'user-secret'},'profile'],
    ['太极',{},'unknown'],
  ] as const) {
    let visits=0, active=false
    let result:{error?:string;passed?:number}={}
    await invoke(async()=>[{id:'A',name}],async()=>active?[{name:'Beacon 诊断 login',id:1,ownership:'agent'}]:[],
      async (_name:string, cfg:{profileId:string})=>{
        assert.equal(cfg.profileId,'A')
        active=true
        return {spaceId:1,page:()=>({
          goto:async(url:string)=>{assert.equal(url,'https://www.xiaohongshu.com/explore'); visits++},
          evaluate:async()=>identity,waitForTimeout:async()=>{},
        }),finish:async()=>{active=false}}
      },{log:(s:string)=>{result=JSON.parse(s)}})
    assert.equal(active,false)
    assert.equal(visits,name==='太极'?1:0)
    assert.equal(result.error,expected)
    assert.equal(result.passed===5,!expected)
    assert.doesNotMatch(JSON.stringify(result),/user-secret|太极/)
  }
})
