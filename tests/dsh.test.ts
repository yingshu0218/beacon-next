import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { AddressInfo } from 'node:net'
import { dshAnswer, dshCatalog, dshCli, dshDecide, dshRoutes } from '../apps/client/dsh.ts'
import { validDshModel, type Order } from '../packages/core/model.ts'
import { run } from '../packages/runtime/run.ts'
import { Agent, defaults } from '../apps/client/agent.ts'

const order = {
  task: { name: '隔离任务', mode: 'dsh', dshModel: 'beacon-mock/flash', kind: 'xhs_leads' },
  project: { name: '隔离项目', description: '仅用于测试', audience: '', accounts: [{ account: 'private-account' }] },
  workDir: 'private-directory',
} as Order
const goal = '选择笔记并返回 {"notes":[0]}'
const spec = {
  api: 'openai-completions', apiKeyEnv: 'BEACON_MOCK_DSH_KEY',
  models: [{ id: 'flash', name: 'Mock', contextWindow: 128000, maxTokens: 4000, input: ['text'] }],
}
function profile(baseURL: string) {
  return [
    { id: 'agent-default-model', config: { provider: 'second', model: 'flash' } },
    { id: 'llm-pi-ai', config: { providers: { 'beacon-mock': { ...spec, baseURL }, second: { ...spec, baseURL } } } },
  ]
}
const final = (answer: unknown, kind = 'completed') => JSON.stringify({ type: 'final', reason: { kind }, text: JSON.stringify(answer) })

test('DSH 仅从本机配置提取服务商/模型，区分同名模型并限制覆盖字段', async () => {
  const { routes, preferred } = dshRoutes([profile('https://example.org/v1'), [
    { id: 'llm-deepseek', config: { models: [{ id: 'deepseek-flash', secret: 'private' }], token: 'private' } },
    { id: 'llm-pi-ai', config: { providers: {
      private: { ...spec, apiKey: 'private' }, url: { ...spec, baseURL: 'https://example.org/?key=private' },
    } } },
  ]])
  assert.equal(preferred, 'second/flash')
  assert.deepEqual([...routes.keys()], ['beacon-mock/flash', 'second/flash', 'deepseek-official/deepseek-flash'])
  assert.doesNotMatch(JSON.stringify([...routes.values()]), /private/)
  for (const key of ['--bad/key', 'a/b --arg', 'a/c\nignored', 'a/../b', 'a/file\\name', 'constructor/foo', 'x/' + 'a'.repeat(201)])
    assert.equal(validDshModel(key), false)
  assert.equal(validDshModel('vendor/org/model:2026'), true)
  await assert.rejects(dshDecide(order, new AbortController().signal, undefined, () => false), /启用/)
})

test('仅接受单个已完成的 DSH JSON 结果，不信任中间输出、错误信息和模型给出的任意话术', () => {
  const ok = final({ notes: [0] })
  assert.deepEqual(dshAnswer(goal, '{"type":"text","text":"private"}\n' + ok), { notes: [0], keywords: [] })
  for (const result of [final({ send: true }), final({ notes: [0] }, 'aborted'), final({ notes: [], text: 'private' }),
    final({ notes: [], command: 'private' }), '{"type":"tool_call"}\n' + ok, ok + '\n' + ok, 'private', '{"type":"text"}']) {
    assert.throws(() => dshAnswer(goal, result), /未返回本步骤所需的完整 JSON/)
  }
  assert.throws(() => dshAnswer(goal, final({ stop: true })), /人工接手/)
  assert.deepEqual(dshAnswer('返回 {"decisions":[]}', final({ decisions: [{ index: 2, template: 1, expand: false }] })),
    { decisions: [{ index: 2, template: 1, expand: false }] })
})

function setup(t: import('node:test').TestContext, baseURL = 'http://127.0.0.1:1/v1') {
  const dir = mkdtempSync(join(tmpdir(), 'beacon-dsh-test-'))
  const orig = { ...process.env }
  process.env.DSH_HOME = dir
  process.env.BEACON_MOCK_DSH_KEY = 'mock'
  process.env.NO_PROXY = 'localhost,127.0.0.1'
  const desktop = join(dir, 'profiles', 'desktop')
  mkdirSync(desktop, { recursive: true })
  const file = join(desktop, 'cordis.patch.yml')
  writeFileSync(file, JSON.stringify(profile(baseURL)))
  t.after(() => {
    for (const name of ['DSH_HOME', 'BEACON_MOCK_DSH_KEY', 'NO_PROXY']) {
      if (orig[name] === undefined) delete process.env[name]
      else process.env[name] = orig[name]
    }
    rmSync(dir, { recursive: true, force: true })
  })
  return { file, dir }
}

test('接单后移除模型、关闭接入或取消判断时停止执行，命令行报错脱敏', async t => {
  const { file, dir } = setup(t)
  const script = join(dir, 'stub.cjs')
  const cli = { command: process.execPath, args: [script] }
  writeFileSync(script, 'console.error("private-string"); process.exit(1)')
  const ctrl = new AbortController()
  let enabled = true
  const prepare = () => dshDecide(order, ctrl.signal, cli, () => enabled)
  await assert.rejects(prepare(), /DSH 调用失败/)
  const plugins = ['agent-default-model', 'headless-runner', 'llm-pi-ai'].map(id =>
    ({ id, name: '@deepseek-ai/dsh-' + id, config: { provider: 'beacon-mock', model: 'flash' } }))
  writeFileSync(script, 'console.log(JSON.stringify(' + JSON.stringify([...plugins, { id: 'extra', name: 'mock-mcp' }]) + '))')
  await assert.rejects(prepare(), /额外插件/)
  writeFileSync(script, 'console.log(JSON.stringify(' + JSON.stringify(plugins) + '))')
  const decide = await prepare()
  enabled = false
  await assert.rejects(decide(goal, {}), /已关闭/)
  enabled = true
  writeFileSync(script, 'console.log("[]")')
  writeFileSync(file, '[]')
  await assert.rejects(decide(goal, {}), /不可用/)
  await assert.rejects(prepare(), /不可用/)
  writeFileSync(file, JSON.stringify(profile('http://127.0.0.1:1/v1')))
  writeFileSync(script, 'setInterval(()=>{},1000)')
  const pending = decide(goal, {})
  setTimeout(() => ctrl.abort(), 120)
  await assert.rejects(pending, /已取消/)
})

test('未授权、关闭或默认模型丢失时心跳不发布本机 DSH 模型', async t => {
  const { dir } = setup(t)
  const agent = new Agent(join(dir, 'client'), {
    ...defaults, approved: true, pair: { token: 'mock', id: 'test', code: '', expires: 1 },
  }, 'test', () => {}, () => {})
  agent.lastProbe = Date.now()
  agent.dsh = dshCatalog({ command: 'mock', args: [] })
  let body: any
  agent.request = async (_path, data) => {
    body = JSON.parse(JSON.stringify(data))
    return { controls: [], capacity: 1, name: 'demo', paused: false }
  }
  await agent.cycle()
  assert.equal(agent.view().dsh.models.length, 2)
  assert.doesNotMatch(JSON.stringify(body), /beacon-mock|second\/flash|BEACON_MOCK_DSH_KEY/)
  agent.config.dshDefault = 'second/flash'
  await agent.cycle()
  assert.deepEqual(body.dshModels, ['beacon-mock/flash', 'second/flash'])
  assert.equal(body.dshDefault, 'second/flash')
  assert.doesNotMatch(JSON.stringify(body), /127\.0\.0\.1|apiKeyEnv|DSH_HOME/)
  agent.dsh.models = ['beacon-mock/flash']
  await agent.cycle()
  assert.equal(body.dshModels, undefined)
  assert.equal(body.env['DSH 自动调用'], '默认模型不可用')
  delete agent.config.dshDefault
  await agent.cycle()
  assert.equal(body.dshModels, undefined)
  assert.equal(body.env['DSH 自动调用'], '未开启')
})

test('真实 DSH headless + 隔离的本机模型服务，无工具调用并覆盖桌面默认模型', {
  skip: process.env.BEACON_DSH_E2E !== '1', timeout: 45000,
}, async t => {
  const requests: Record<string, any>[] = []
  const server = createServer(async (req, res) => {
    let text = ''
    req.setEncoding('utf8')
    for await (const chunk of req) text += chunk
    requests.push(JSON.parse(text))
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    for (const end of [false, true]) {
      const content = requests.length === 1 ? '{"notes":[1]}' : '{"decisions":[{"index":0,"template":2,"expand":false}]}'
      const delta = end ? {} : { role: 'assistant', content }
      const chunk = { id: 'chatcmpl-test', object: 'chat.completion.chunk', created: 123456,
        model: 'flash', choices: [{ index: 0, delta, finish_reason: end ? 'stop' : null }] }
      res.write('data: ' + JSON.stringify(chunk) + '\n\n')
    }
    res.end('data: [DONE]\n\n')
  })
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  t.after(() => { server.close() })
  const { port } = server.address() as AddressInfo
  const { dir } = setup(t, 'http://127.0.0.1:' + port + '/v1')
  const cli = dshCli()
  assert.ok(cli)
  const catalog = dshCatalog(cli)
  assert.equal(catalog.preferred, 'second/flash')
  assert.equal(catalog.models.length, 2)
  // 默认服务商指向另一个端口，以确认同名模型的路由选择生效。
  const config = profile('http://127.0.0.1:' + port + '/v1')
  config[1].config.providers!.second.baseURL = 'http://127.0.0.1:1/v1'
  writeFileSync(join(dir, 'profiles', 'desktop', 'cordis.patch.yml'), JSON.stringify(config))
  const decide = await dshDecide(order, AbortSignal.timeout(30000), cli, () => true)
  assert.equal(requests.length, 0)
  const note_id = 'b'.repeat(24), self = 'd'.repeat(24)
  const target = { comment_id: 'c1', user_id: 'visitor' }
  const calls: string[] = []
  const result = await run({
    order: {
      ...order, id: 'fake', start: Date.now() - 100, deadline: Date.now() + 30000, write: true,
      account: { account: self, platform: '小红书', profile: 'fake' },
      project: { ...order.project, id: 'demo', keywords: ['兴趣班'], xhsReplies: ['测试模板一', '测试模板二'] },
      task: { ...order.task, limit: 1, params: {}, nodes: [{ type: 'run', label: '模拟' }] },
    },
    workspace: { cwd: dir, runDir: dir, attemptId: 'a', taskId: 'b', orderId: 'fake' },
    folder: dir, scripts: dir, signal: AbortSignal.timeout(30000), decide, model: { url: '' },
    progress: async () => {},
    tool: async (op, args) => {
      calls.push(op)
      switch (op) {
        case 'check': return { self_user_id: self }
        case 'list_notes': return { notes: [{ note_id: 'a'.repeat(24), title: '测试A' }, { note_id, title: '测试B' }], end: true }
        case 'open_note': assert.equal(args?.note_id, note_id); return { note_id, author_id: 'author' }
        case 'read_comments': return { note_id, comments: [{ ...target, text: '测试留言', nickname: '示例' }] }
        case 'reply_comment':
          assert.equal(args?.text, '测试模板二')
          return { note_id, posted: true, target, reply_text: args?.text, our_comment_id: 'mock' }
        case 'search': case 'close_note': case 'end': return {}
        default: throw Error('意外动作 ' + op)
      }
    },
  })
  assert.equal(result.sent, 1)
  assert.equal(calls.filter(x => x === 'reply_comment').length, 1)
  assert.equal(requests.length, 2)
  assert.ok(requests.every(request => request.model === 'flash' && !request.tools?.length))
  const sent = JSON.stringify(requests.map(request => request.messages))
  assert.match(sent, /测试B/)
  assert.match(sent, /测试留言/)
  assert.doesNotMatch(sent, /private-account|private-directory/)
})
