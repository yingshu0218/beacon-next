import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as pause } from 'node:timers/promises'
import { Agent } from '../apps/client/agent.ts'
import { startLocal } from '../apps/client/local.ts'
import { checkPack } from '../apps/client/updates.ts'
import { appVersion } from '../apps/client/version.ts'
import { configureDesktop, WorkBuddy } from '../apps/client/workbuddy.ts'
import { probeWorkBuddy, workBuddyLocations } from '../apps/client/workbuddy-probe.ts'
import { makeServer } from '../apps/server/api.ts'
import type { Order, State } from '../packages/core/model.ts'

test('WorkBuddy 探测区分双端安装、运行、缺失和检测失败', async () => {
  const mac = workBuddyLocations('darwin', '/Users/person', {})
  assert.ok(mac.includes('/Applications/WorkBuddy.app/Contents/MacOS/Electron'))
  assert.ok(mac.includes('/Users/person/Applications/WorkBuddy AI.app/Contents/MacOS/Electron'))
  const win = workBuddyLocations('win32', 'C:\\Users\\张三', { ProgramFiles: 'D:\\Apps' })
  assert.ok(win.includes('C:\\Users\\张三\\AppData\\Local\\Programs\\WorkBuddy\\WorkBuddy.exe'))
  assert.ok(win.includes('D:\\Apps\\WorkBuddy AI\\WorkBuddy AI.exe'))
  for (const platform of ['darwin', 'win32'] as const) {
    const detect = (status: string, installed = false) =>
      probeWorkBuddy(
        platform,
        async () => {
          if (!status) throw Error()
          return status
        },
        () => installed,
      )
    assert.equal(await detect('running'), '已运行')
    assert.equal(await detect('installed'), '已安装 · 未运行')
    assert.equal(await detect('absent', true), '已安装 · 未运行')
    assert.equal(await detect('absent'), '未检测到')
    assert.equal(await detect('', true), '已安装 · 运行状态未知')
    assert.equal(await detect(''), '检测失败')
  }
})

test('WorkBuddy 接入和移除保留原 MCP 配置，拒绝覆盖坏文件和同名连接器', () => {
  const folder = mkdtempSync(join(tmpdir(), '接入 测试-'))
  const file = join(folder, 'mcp.json')
  const config = { mcpServers: { other: { command: 'original' } }, theme: 'blue' }
  writeFileSync(file, '\uFEFF' + JSON.stringify(config))
  const set = (enabled: boolean) => configureDesktop(enabled, join(folder, 'workbuddy-mcp.cjs'), folder, file)
  const read = () => JSON.parse(readFileSync(file, 'utf8'))
  set(true)
  set(true)
  assert.equal(read().mcpServers['beacon-local'].args[1], folder)
  assert.equal(read().mcpServers['beacon-local'].env.ELECTRON_RUN_AS_NODE, '1')
  set(false)
  assert.deepEqual(read(), config)
  for (const source of ['{', '{"mcpServers":{"beacon-local":{"command":"user"}}}']) {
    writeFileSync(file, source)
    assert.throws(() => set(true))
    assert.throws(() => set(false))
    assert.equal(readFileSync(file, 'utf8'), source)
  }
})

test('只有领到的判断可答复一次，超时、停止和撤销均释放等待', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
  const buddy = new WorkBuddy()
  const ctrl = new AbortController()
  const order = { project: { description: '', audience: '' }, task: {}, deadline: Date.now() + 600000 } as Order
  const decide = buddy.decide(order, ctrl.signal)
  assert.equal(buddy.ready, false)
  const pending = buddy.next()
  await assert.rejects(buddy.next(), /已有/)
  const result = decide('返回 {"send":true}', {})
  const first = await pending
  assert.equal(first.state, 'decision')
  assert.ok(first.id)
  assert.throws(() => buddy.reply(first.id!, { count: 1 }), /指定字段/)
  assert.throws(() => buddy.reply(first.id!, { send: true, execute: true }), /JSON/)
  buddy.reply(first.id, { send: false })
  assert.deepEqual(await result, { send: false })
  assert.throws(() => buddy.reply(first.id!, { send: true }), /失效/)
  assert.equal(buddy.ready, true)
  t.mock.timers.tick(61000)
  assert.equal(buddy.ready, false)
  const expired = assert.rejects(decide('返回 {"count":1}', {}), /超时/)
  t.mock.timers.tick(120001)
  await expired
  const stopped = assert.rejects(decide('', {}), /人工接手/)
  const escalation = await buddy.next()
  assert.equal(escalation.state, 'decision')
  buddy.reply(escalation.id, { stop: true })
  await stopped
  const cancelled = assert.rejects(decide('', {}), /取消/)
  ctrl.abort()
  await cancelled
  assert.equal(buddy.size, 0)
  const waiting = buddy.next()
  buddy.disconnect()
  assert.equal((await waiting).state, 'stopped')
  assert.equal(buddy.ready, false)
})

test(
  '空闲升级并保留配对，桌面连接器仅接收 WorkBuddy 判断，按只读回执上报',
  {
    skip:
      !process.env.BEACON_E2E ||
      !existsSync('release/components/' + appVersion + '.json') ||
      process.platform === 'win32',
    timeout: 25000,
  },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'beacon-workbuddy-'))
    const password = crypto.randomUUID()
    const api = makeServer({ folder: root, release: resolve('release'), password })
    const url = await api.listen({ host: '127.0.0.1', port: 0 })
    t.after(() => api.close())
    const login = await api.inject({ method: 'POST', url: '/api/login', payload: { password } })
    const headers = { cookie: String(login.headers['set-cookie']).split(';')[0] }
    const cmd = async (payload: object) => {
      const response = await api.inject({ url: '/api/command', method: 'POST', headers, payload })
      assert.equal(response.statusCode, 200, response.body.slice(0, 120))
      return response.json<State>()
    }
    const script = join(root, 'ego-browser')
    writeFileSync(
      script,
      [
        '#!/usr/bin/env node',
        "let source=''; for await(const data of process.stdin) source+=data",
        "if(source.includes('await profiles()')){console.log(JSON.stringify({items:['A']}));process.exit()}",
        'if(source.includes(\'"armed":true\'))process.exit(1)',
        "console.log(JSON.stringify({ok:true,self_user_id:'demo',notes:[{href:'https://www.douyin.com/video/123'}],comments:[{comment_id:'100',nickname:'demo1',text:'怎么报名'}]}))",
      ].join('\n'),
      { mode: 0o700 },
    )
    const dir = join(root, 'device')
    let target = ''
    const before = new Agent(
      dir,
      { url, model: { url, bots: [] }, ego: script },
      '1.0.1',
      () => {},
      (v) => {
        target = v
      },
    )
    await before.connect(url)
    await cmd({ op: 'approve', id: before.config.pair!.id })
    await cmd({ op: 'component', version: appVersion })
    await before.cycle()
    assert.equal(target, appVersion, before.message)
    const folder = checkPack(join(dir, 'versions'), target)
    const agent = new Agent(
      dir,
      structuredClone(before.config),
      target,
      () => {},
      () => {},
    )
    const local = startLocal(agent, dir, 0)
    await once(local, 'listening')
    t.after(() => {
      local.close()
      local.closeAllConnections()
      agent.buddy.disconnect()
    })
    const file = join(root, 'mcp.json')
    configureDesktop(
      true,
      join(folder, 'workbuddy-mcp.cjs'),
      dir,
      file,
      process.env.BEACON_TEST_RUNTIME || process.execPath,
    )
    const spec = JSON.parse(readFileSync(file, 'utf8')).mcpServers['beacon-local']
    const child = spawn(spec.command, spec.args, { env: { ...process.env, ...spec.env } })
    child.stderr.on('data', (d) => t.diagnostic(String(d).slice(0, 200)))
    t.after(() => {
      child.kill()
    })
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
    let id = 0
    const rpc = async (method: string, params: object = {}) => {
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n')
      const data = await lines.next()
      assert.ok(data.value)
      const response = JSON.parse(data.value)
      assert.equal(response.id, id)
      return response
    }
    const call = async (name: string, args: object = {}) => {
      const response = await rpc('tools/call', { name: 'beacon_workbuddy_' + name, arguments: args })
      assert.ok(response.result, JSON.stringify(response.error))
      assert.equal(response.result.isError, false, JSON.stringify(response.result.content))
      return JSON.parse(response.result.content[0].text)
    }
    assert.equal(
      (await rpc('initialize', { protocolVersion: '2025-06-18' })).result.serverInfo.version,
      appVersion,
    )
    assert.deepEqual((await rpc('tools/list')).result.tools, [])
    agent.config.workbuddy = true
    assert.deepEqual(
      (await rpc('tools/list')).result.tools.map((tool: { name: string }) => tool.name),
      ['beacon_workbuddy_status', 'beacon_workbuddy_next', 'beacon_workbuddy_reply'],
    )
    assert.equal((await rpc('tools/call', { name: 'beacon_emergency_stop' })).error.code, -32601)
    assert.equal((await call('status')).workbuddy, '已配置 · 等待会话')
    const project = await cmd({
      op: 'project',
      project: {
        name: '隔离项目',
        keywords: ['测试'],
        accounts: [{ platform: '抖音', account: 'demo', profile: 'A', deviceId: agent.config.pair!.id }],
      },
    })
    const task = await cmd({
      op: 'task',
      task: { projectId: project.projects[0].id, name: '测试', kind: 'dy_leads', mode: 'workbuddy', workDir: '测试/协作' },
    })
    await cmd({ op: 'run', taskId: task.tasks[0].id })
    await agent.cycle()
    assert.equal(agent.state.jobs.length, 0)
    for (let i = 0; i < 120 && agent.state.checking; i++) await pause(30)
    assert.equal(agent.state.diagnostic?.passed, 4, '升级后自动完成组件验收')
    assert.deepEqual(await agent.request('device/tasks'), [])
    const waiting = call('next')
    for (let i = 0; i < 60 && !agent.buddy.ready; i++) await pause(25)
    await agent.cycle()
    assert.equal(agent.state.jobs.length, 1, agent.message)
    const plan = await waiting
    assert.equal(plan.state, 'decision')
    assert.equal(plan.input.write, false)
    const workspace = plan.context.workspace
    assert.equal(workspace.cwd, join(realpathSync(dir), 'workspaces', '测试', '协作'))
    assert.deepEqual(agent.view().jobs[0].workspace, workspace)
    assert.equal(JSON.parse(readFileSync(join(workspace.runDir, 'run.json'), 'utf8')).taskId, task.tasks[0].id)
    assert.ok((await call('reply', { id: plan.id, answer: { count: 1 } })).accepted)
    const question = await call('next')
    assert.equal(question.input.comments[0][1], '怎么报名')
    assert.deepEqual(question.context.workspace, workspace)
    assert.ok((await call('reply', { id: question.id, answer: { indexes: [0] } })).accepted)
    for (let i = 0; i < 100 && agent.state.jobs[0].state !== 'terminal'; i++) await pause(30)
    assert.equal(agent.state.outbox.at(-1)?.status, 'done', JSON.stringify(agent.state.logs))
    agent.buddy.disconnect()
    await agent.cycle()
    const state = (await api.inject({ url: '/api/state', headers })).json<State>()
    assert.equal(state.devices[0].version, appVersion)
    assert.equal(state.devices[0].workbuddy, undefined)
    assert.ok(state.devices[0].env.WorkBuddy)
    assert.equal(state.orders[0].status, 'done')
    assert.equal(state.leads.length, 1)
    assert.match(state.leads[0].reason, /WorkBuddy/)
  },
)

test('Windows 检测兼容进程别名、产品名和安装目录，仅回传枚举依据', async () => {
  const { desktopStatus } = await import('../apps/client/workbuddy-probe.ts')
  for (const match of ['name','variant','path','install','product','window']) {
    const status = desktopStatus(match,false)
    assert.equal(status.state,'已运行')
    assert.ok(status.source)
  }
  assert.equal(desktopStatus('installed',false).state,'已安装 · 未发现运行进程')
  assert.equal(desktopStatus('absent',false).state,'未检测到')
  assert.equal(desktopStatus('C:/敏感目录',true).state,'已安装 · 运行状态未知')
})
