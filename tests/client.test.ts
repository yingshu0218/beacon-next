import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as pause } from 'node:timers/promises'
import { makeServer } from '../apps/server/api.ts'
import { Agent, origin } from '../apps/client/agent.ts'
import { checkPack, unpack } from '../apps/client/updates.ts'
import { appVersion } from '../apps/client/version.ts'
import type { State } from '../packages/core/model.ts'

test('设备拒绝不安全的中台地址和伪造更新', () => {
  assert.throws(() => origin('http://example.org'))
  assert.equal(origin('test.fpigeon.fun'), 'https://test.fpigeon.fun')
  assert.throws(() => unpack({ payload: '{}', signature: 'bad' }, '1.0.0'), /签名/)
})
test(
  '签名组件 → 真实 HTTP 派单 → 本地 Hermes 和 Ego 桩 → 断网暂存 → 重连补报',
  {
    skip: !process.env.BEACON_E2E || !existsSync('dist/app/builtin.json') || process.platform === 'win32',
  },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'beacon-e2e-')),
      password = crypto.randomUUID()
    const server = makeServer({ folder: dir, release: resolve('release'), password })
    let calls = 0
    server.get('/p/research/v1/models', async () => ({ data: [{ id: 'test' }] }))
    server.post('/p/research/v1/chat/completions', async (r) => {
      calls++
      assert.match(JSON.stringify(r.body), /第一个测试评论/)
      return { choices: [{ message: { content: JSON.stringify({ indexes: [0, 1, 2] }) } }] }
    })
    const url = await server.listen({ host: '127.0.0.1', port: 0 })
    t.after(() => server.close())
    const script = join(dir, 'ego-browser')
    writeFileSync(
      script,
      `#!/usr/bin/env node
let source=''
for await(const chunk of process.stdin)source+=chunk
if(source.includes('await profiles()')){console.error(JSON.stringify({items:['Default']}));process.exit()}
const args=JSON.parse(source.match(/^const cfg = (.+);$/m)[1])
const href='https://www.xiaohongshu.com/explore/abc'
if(!['check','search','list_notes','open_note','read_comments','end'].includes(args.op)||args.armed||!args.dryRun)process.exit(2)
console.log(JSON.stringify({ok:true,self_user_id:'abc',notes:[{note_id:'abc',href}],note_id:'abc',url:href,
comments:['第一个测试评论','我有意向','怎么报名','未保留的原文'].map((text,i)=>({comment_id:String(i),nickname:'同人',text}))}))
`,
      { mode: 0o700 },
    )
    const config = { url, model: { url, bots: ['research'] }, ego: script }
    const agent = new Agent(
      join(dir, 'device'),
      config,
      appVersion,
      () => {},
      () => {},
    )
    const auth = await server.inject({ method: 'POST', url: '/api/login', payload: { password } })
    const cookie = String(auth.headers['set-cookie']).split(';')[0]
    const cmd = async (data: object) => {
      const r = await server.inject({ method: 'POST', url: '/api/command', headers: { cookie }, payload: data })
      assert.equal(r.statusCode, 200, r.body.slice(0, 160))
      return r.json<State>()
    }
    await agent.connect(url)
    await cmd({ op: 'approve', id: agent.config.pair!.id })
    const p = await cmd({
      op: 'project',
      project: {
        name: '客户端联调',
        keywords: ['示例'],
        accounts: [{ platform: '小红书', account: 'abc', profile: 'Default' }],
      },
    })
    const task = await cmd({
      op: 'task',
      task: { kind: 'xhs_leads', mode: 'hybrid', bot: 'research', name: '测试', projectId: p.projects[0].id },
    })
    await cmd({ op: 'run', taskId: task.tasks[0].id })
    await agent.cycle()
    assert.equal(agent.view().jobs.length, 1, agent.message)
    for (let n = 0; n < 100 && agent.state.jobs[0].state !== 'terminal'; n++) await pause(60)
    assert.equal(agent.state.outbox.at(-1)?.status, 'done', JSON.stringify(agent.state.logs))
    assert.equal(calls, 1)
    assert.ok(!readFileSync(join(dir, 'device/queue.json'), 'utf8').includes('未保留的原文'))
    const recovered = new Agent(
      agent.folder,
      config,
      appVersion,
      () => {},
      () => {},
    )
    await recovered.cycle()
    assert.equal(recovered.state.outbox.length, 0)
    const result = await server.inject({ url: '/api/state', headers: { cookie } })
    assert.equal(result.json().leads.length, 3)
    assert.equal(result.json().orders[0].status, 'done')
    const root = join(dir, 'device/versions')
    const installed = checkPack(root, appVersion)
    writeFileSync(join(installed, 'human.js'), 'corrupt')
    assert.throws(() => checkPack(root, appVersion), /完整性/)
  },
)
