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
      const { input } = JSON.parse((r.body as any).messages[1].content)
      if (input.cards) return { choices: [{ message: { content: '{"notes":[0],"keywords":[]}' } }] }
      if (input.templates) return { choices: [{ message: { content: '{"decisions":[{"index":0,"template":1,"expand":false}]}' } }] }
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
const args=JSON.parse(source.match(/^const cfg = (.+?);?$/m)[1])
if(args.op==='scan') {
  if(!args.dryRun || args.armed || !args.onlyNew) process.exit(2)
  const second=args.previewJobs?.length===1
  if(second && (args.previewJobs[0]!=='研发·重庆'||args.previewIds[0]!=='fake1'))process.exit(3)
  console.log(JSON.stringify({ok:true,quota:20,job:second?'研发·上海':'研发·重庆',
    discoveredJobs:21,mappedJobs:2,remaining_jobs:second?[]:['研发·上海'],
    cards:[{name:'测试简历',resId:second?'fake2':'fake1',expect:'开发'}]}))
  process.exit()
}
if(args.comments) {
  const note_id='a'.repeat(24)
  const target={comment_id:'c1',user_id:'reader'}
  const replies={
    check:{self_user_id:'abc'},search:{},list_notes:{notes:[{note_id}],end:true},
    open_note:{note_id,author_id:'author'},read_comments:{note_id,comments:[{...target,nickname:'读者',text:'在哪里上课'}]},
    reply_comment:{posted:true,target,note_id,reply_text:args.text,our_comment_id:'new'},close_note:{},end:{}
  }
  if(!replies[args.op]||args.dryRun||args.armed!==(args.op==='reply_comment'))process.exit(2)
  if(args.armed && (args.text!=='测试预设' || args.expectedUserId!==target.user_id ||
     args.comment_id!==target.comment_id || args.expectedNoteId!==note_id || args.perNoteLimit!==50))process.exit(3)
  console.log(JSON.stringify({ok:true,...replies[args.op]}))
  process.exit()
}
const href='https://www.douyin.com/video/1234'
if(!['check','search','read_comments','end'].includes(args.op)||args.armed||!args.dryRun)process.exit(2)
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
        accounts: [{ platform: '抖音', account: 'abc', profile: 'Default' }],
      },
    })
    const task = await cmd({
      op: 'task',
      task: { kind: 'dy_leads', mode: 'hybrid', bot: 'research', name: '测试', projectId: p.projects[0].id },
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
    await t.test('指定目录内的本地 Agent 连续回写计划和筛选结果，不调用 Hermes 或上传目录', async () => {
      const modelCalls = calls
      const created = await cmd({ op: 'task', task: {
        projectId: p.projects[0].id, name: '按文件处理', kind: 'dy_leads', mode: 'folder',
        workDir: '业务/评论', limit: 1,
      } })
      await cmd({ op: 'run', taskId: created.tasks[0].id })
      for (let i = 0; i < 80 && !recovered.state.jobs.length; i++) {
        await recovered.cycle()
        if (!recovered.state.jobs.length) await pause(60)
      }
      const job = recovered.state.jobs[0]
      assert.ok(job?.workspace)
      const { cwd, runDir } = job.workspace
      const path = join(runDir, 'request.json')
      const answered = new Set<string>()
      for (let i = 0; i < 200 && job.state !== 'terminal'; i++) {
        if (existsSync(path)) {
          const item = JSON.parse(readFileSync(path, 'utf8'))
          assert.equal(item.context.workspace.cwd, cwd)
          if (!answered.has(item.id)) {
            const answer = item.input.choices ? { count: 1 } : { indexes: [] }
            writeFileSync(join(runDir, item.replyFile), JSON.stringify(answer), { flag: 'wx' })
            answered.add(item.id)
          }
        }
        await pause(40)
      }
      assert.equal(answered.size, 2)
      assert.equal(calls, modelCalls)
      assert.equal(existsSync(path), false)
      assert.equal(JSON.parse(readFileSync(join(runDir, 'progress.json'), 'utf8')).status, 'done')
      assert.ok(!JSON.stringify(recovered.state.outbox).includes(cwd))
      await recovered.cycle()
      const final = (await server.inject({ url: '/api/state', headers: { cookie } })).json()
      assert.equal(final.orders[0].status, 'done')
      assert.equal(final.orders[0].stats.read, 1)
    })
    await t.test('新版签名组件只向原评论发送预设，重连补报只增加留言量', {
      skip: !existsSync(join(installed, 'xhs-comments.js')),
    }, async () => {
      const project = await cmd({ op: 'project', project: {
        name: '留言联调', keywords: ['课程'], xhsReplies: ['测试预设'],
        accounts: [{ platform: '小红书', account: 'abc', profile: 'Default' }],
      } })
      const projectId = project.projects[0].id
      const created = await cmd({ op: 'task', task: {
        kind: 'xhs_leads', name: '留言', projectId, mode: 'hybrid', bot: 'research',
        limit: 1, workDir: '运营/小红书',
      } })
      await cmd({ op: 'run', taskId: created.tasks[0].id, write: true })
      // 首次安装组件后，设备会先完成本机只读诊断。
      for (let i = 0; i < 60 && !recovered.state.jobs.length; i++) {
        await recovered.cycle()
        if (!recovered.state.jobs.length) await pause(80)
      }
      assert.equal(recovered.view().jobs.length, 1, recovered.message)
      for (let i = 0; i < 150 && recovered.state.jobs[0].state !== 'terminal'; i++) await pause(60)
      assert.equal(recovered.state.outbox.at(-1)?.status, 'done', JSON.stringify(recovered.state.logs))
      assert.doesNotMatch(JSON.stringify(recovered.state.outbox), /在哪里上课|测试预设|读者/)
      await recovered.cycle()
      const final = (await server.inject({ url: '/api/state', headers: { cookie } })).json()
      assert.equal(final.orders[0].stats.sent, 1)
      assert.equal(final.orders[0].status, 'done')
      assert.equal(final.leads.length, 3)
      assert.equal(calls, 3)
    })
    await t.test('签名筛选组件按只读执行单轮换岗位，回传数量和实际步骤，不传候选人', async () => {
      const project = await cmd({ op: 'project', project: {
        name: '筛选联调', accounts: [{ platform:'诚猎通', account:'test', profile:'Default',
          companies: { '研发·重庆':'公司甲', '研发·上海':'公司乙' } }],
      } })
      const created = await cmd({ op:'task', task: {
        kind:'screen', name:'联调', projectId:project.projects[0].id, mode:'script',
        params:{ criteria:'开发' }, limit:10,
        nodes:[{ type:'repeat', label:'轮换', count:3, children:[{ type:'run', label:'筛选' }] }],
      } })
      await cmd({ op:'run', taskId:created.tasks[0].id })
      for (let i = 0; i < 60 && !recovered.state.jobs.length; i++) {
        await recovered.cycle()
        if (!recovered.state.jobs.length) await pause(80)
      }
      assert.equal(recovered.view().jobs.length, 1)
      for (let i = 0; i < 100 && recovered.state.jobs[0].state !== 'terminal'; i++) await pause(60)
      assert.equal(recovered.state.outbox.at(-1)?.status, 'done', JSON.stringify(recovered.state.logs))
      assert.doesNotMatch(JSON.stringify(recovered.state.outbox), /测试简历|fake1|fake2/)
      await recovered.cycle()
      assert.equal(recovered.state.outbox.length, 0)
      const { orders } = (await server.inject({ url:'/api/state', headers:{ cookie } })).json<State>()
      const o = orders[0]
      assert.equal(o.status, 'done')
      assert.equal(o.step, 2)
      assert.equal(o.stats.read, 2)
      assert.equal(o.stats.selected, 2)
      assert.equal(o.stats.discoveredJobs, 21)
      assert.equal(o.stats.mappedJobs, 2)
      assert.equal(o.stats.remainingJobs, 0)
      assert.equal(o.stats.sent, 0)
    })
    writeFileSync(join(installed, 'human.js'), 'corrupt')
    assert.throws(() => checkPack(root, appVersion), /完整性/)
  },
)
