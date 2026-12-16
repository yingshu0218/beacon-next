import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { command, claim } from '../packages/core/domain.ts'
import { dshOptions, emptyState, type Device } from '../packages/core/model.ts'
import { normalizeWorkDir } from '../packages/core/workspace.ts'
import { dshProjectFolder, ensureRoot, prepareWorkspace, selectRoot, rootStatus } from '../apps/client/workspace.ts'
import { createTool } from '../packages/runtime/ego.ts'
import { hermes } from '../packages/runtime/hermes.ts'
import { WorkBuddy } from '../apps/client/workbuddy.ts'
import { folderDecide, writeProgress } from '../apps/client/folder-agent.ts'
import { setTimeout as pause } from 'node:timers/promises'

function fixture(workDir = '团队/线索 整理') {
  const s = emptyState()
  const device: Device = {
    id: 'pc', os: 'Windows', name: 'pc', profiles: ['A'], lastSeen: s.now,
    version: '1.0.6', component: '1.0.6', capacity: 2, env: {}, group: '', paused: false,
    canWorkspace: true, autoUpdate: true, bots: [],
  }
  s.devices.push(device)
  s.components.push({ active: true, version: '1.0.6', published: s.now, files: [], taskWorkspace: true })
  command(s, { op: 'project', project: {
    name: '目录验收', accounts: [{ platform: '抖音', profile: 'A', account: 'test' }],
  } })
  const input = { projectId: s.projects[0].id, kind: 'dy_leads', name: '整理', mode: 'script', workDir }
  command(s, { op: 'task', task: input })
  const run = { op: 'run', taskId: s.tasks[0].id }
  command(s, run)
  return { s, input, run, device }
}

test('Windows 和 Mac 的相对目录规则一致，拒绝逃逸、设备名和冲突的目录', () => {
  assert.equal(normalizeWorkDir('客户\\第二组'), '客户/第二组')
  for (const dir of ['/etc', '\\\\share\\a', 'D:\\abc', '../x', 'a/../x', 'a//b', 'a/.', 'a.', 'A/NUL.txt',
    'a/con ', 'a/COM1', 'a:stream', 'a\0b', '.hidden', 'C:rel', 'a/'.repeat(60)]) {
    assert.throws(() => normalizeWorkDir(dir), /相对路径/)
  }
  const { s, input } = fixture('Team/一组')
  for (const workDir of ['team/一组', 'Team', 'team/一组/x', 'tasks/a']) {
    assert.throws(() => command(s, { op: 'task', task: { ...input, workDir } }), /目录/)
  }
  command(s, { op: 'task', task: { ...input, workDir: 'Team/二组' } })
})

test('已下发、排期和重试使用执行单目录，新任务可恢复默认，旧设备不能悄悄改用旧目录', () => {
  const { s, device, run } = fixture()
  const task = s.tasks[0]
  device.canWorkspace = false
  assert.equal(claim(s, 'pc'), undefined)
  device.canWorkspace = true
  const o = claim(s, 'pc')!
  assert.equal(o.workDir, '团队/线索 整理')
  command(s, { op: 'task', task: { ...task, name: '新任务名', workDir: '改后' } })
  o.status = 'waiting'
  command(s, { op: 'control', id: o.id, action: 'retry' })
  assert.equal(claim(s, 'pc')?.workDir, '团队/线索 整理')
  command(s, { ...run, start: Date.now() + 60000 })
  assert.equal(s.orders[0].workDir, '改后')
  s.components[0].taskWorkspace = false
  assert.throws(() => command(s, run), /不支持指定运行目录/)
  command(s, { op: 'task', task: { ...task, workDir: '' } })
  s.components[0].taskWorkspace = true
  command(s, run)
  assert.equal(s.orders[0].workDir, 'tasks/' + task.id)
})

test('同一份执行单在两台电脑使用各自的本机根目录，中台只保存通用子目录', () => {
  const { s } = fixture('运营/小红书')
  const order = claim(s, 'pc')!
  const roots = ['mac-', 'pc-'].map(prefix => realpathSync(mkdtempSync(join(tmpdir(), prefix))))
  const paths = roots.map(root => {
    const home = join(root, 'device')
    mkdirSync(home)
    const { cwd } = prepareWorkspace(home, root, order)
    assert.equal(cwd, join(root, 'BeaconWork', '运营', '小红书'))
    assert.ok(!JSON.stringify(s).includes(JSON.stringify(root).slice(1, -1)))
    return cwd
  })
  assert.notEqual(paths[0], paths[1])
  assert.equal(order.workDir, '运营/小红书')
})

function files() {
  const { s, device, input } = fixture()
  s.orders = []
  command(s, { op: 'task', task: { ...input, id: s.tasks[0].id, mode: 'folder' } })
  const run = { op: 'run', taskId: s.tasks[0].id }
  assert.throws(() => command(s, run), /不支持本地 Agent/)
  s.components[0].folderAgent = true
  command(s, run)
  assert.equal(claim(s, 'pc'), undefined)
  device.folderAgent = true
  const order = claim(s, 'pc')!
  const home = mkdtempSync(join(tmpdir(), 'file-agent-'))
  const workspace = prepareWorkspace(home, undefined, order)
  const ctrl = new AbortController()
  const request = join(workspace.runDir, 'request.json')
  const read = () => JSON.parse(readFileSync(request, 'utf8'))
  const ask = folderDecide(order, ctrl.signal, workspace)
  return { order, home, workspace, ctrl, request, read, ask }
}

test('目录接入无需模型，按执行尝试隔离。只消费本步回执，保留进度并清理临时资料', async () => {
  const { order, workspace, request, read, ask } = files()
  const a = ask('返回 {"count":1}', { choices: ['课程'] })
  const first = read()
  assert.equal(first.context.workspace.cwd, workspace.cwd)
  assert.deepEqual(first.input.choices, ['课程'])
  writeFileSync(join(workspace.runDir, first.replyFile), '{"count":1}')
  assert.deepEqual(await a, { count: 1 })
  assert.equal(existsSync(request), false)
  assert.equal(existsSync(join(workspace.runDir, first.replyFile)), false)
  const b = ask('返回 {"indexes":[0]}', { comments: ['敏感样例'] })
  const second = read()
  assert.notEqual(second.replyFile, first.replyFile)
  writeFileSync(join(workspace.runDir, first.replyFile), '{"indexes":[999]}')
  await pause(320)
  writeFileSync(join(workspace.runDir, second.replyFile), '\uFEFF{"indexes":[0]}')
  assert.deepEqual(await b, { indexes: [0] })
  writeProgress(workspace, order, 'done', 4, { selected: 1 })
  const progress = readFileSync(join(workspace.runDir, 'progress.json'), 'utf8')
  assert.equal(JSON.parse(progress).status, 'done')
  assert.doesNotMatch(progress, /敏感样例|choices|workspace/)
})

test('目录接入拒绝额外命令、错误结构、过大文件、非法 JSON 与跨目录链接', async () => {
  const { workspace, request, ask, read } = files()
  for (const [response, error] of [
    ['{"count":1,"command":"untrusted"}', /answer/],
    ['{"send":true}', /指定字段/],
    ['{"stop":true}', /人工/],
    [' '.repeat(65537), /64 KB/],
    ['{', /有效的 JSON/],
  ] as const) {
    const pending = ask('返回 {"count":1}', {})
    writeFileSync(join(workspace.runDir, read().replyFile), response)
    await assert.rejects(pending, error)
    assert.equal(existsSync(request), false)
  }
  if (process.platform !== 'win32') {
    const pending = ask('返回 {"count":1}', {})
    symlinkSync(join(workspace.runDir, 'run.json'), join(workspace.runDir, read().replyFile))
    await assert.rejects(pending, /普通 JSON/)
  }
})

test('超时和停止只撤销本次等待，同任务另一张执行单的目录继续可用', async () => {
  const { order, home, workspace, ctrl, request, ask } = files()
  order.deadline = Date.now() + 70
  await assert.rejects(ask('返回 {"count":1}', {}), /超时/)
  assert.equal(existsSync(request), false)
  order.deadline = Date.now() + 5000
  const pending = ask('返回 {"count":1}', {})
  const other = { ...order, id: 'other', attempts: [{ ...order.attempts[0], id: 'other-attempt' }] }
  const peer = prepareWorkspace(home, undefined, other)
  assert.equal(peer.cwd, workspace.cwd)
  const concurrent = folderDecide(other, AbortSignal.timeout(3000), peer)('返回 {"count":1}', {})
  ctrl.abort()
  await assert.rejects(pending, /abort/i)
  assert.deepEqual(readdirSync(workspace.runDir), ['run.json'])
  const item = JSON.parse(readFileSync(join(peer.runDir, 'request.json'), 'utf8'))
  writeFileSync(join(peer.runDir, item.replyFile), '{"count":1}')
  assert.deepEqual(await concurrent, { count: 1 })
})

test('目录在重试时复用，尝试文件隔离，本机根目录和目录联接受限', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'workspace-')))
  const home = join(root, 'device')
  mkdirSync(home)
  const { s } = fixture()
  const o = claim(s, 'pc')!
  const a = prepareWorkspace(home, root, o)
  assert.equal(a.cwd, join(root, 'BeaconWork', '团队', '线索 整理'))
  assert.deepEqual(prepareWorkspace(home, root, o), a)
  writeFileSync(join(a.cwd, 'shared.txt'), 'handoff')
  o.attempts.push({ ...o.attempts[0], id: 'new' })
  const b = prepareWorkspace(home, root, o)
  assert.equal(b.cwd, a.cwd)
  assert.equal(readFileSync(join(b.cwd, 'shared.txt'), 'utf8'), 'handoff')
  assert.notEqual(b.runDir, a.runDir)
  assert.throws(() => ensureRoot(home, home))
  const base = ensureRoot(home)
  symlinkSync(root, join(base, '团队'), process.platform === 'win32' ? 'junction' : 'dir')
  assert.throws(() => prepareWorkspace(home, undefined, o), /无法准备/)
  o.workDir = o.task.workDir = '..\\other'
  assert.throws(() => prepareWorkspace(home, root, o))
})

test('DSH 同项目跨任务和重试复用首次指定的目录，跨项目或切换本机根目录不混用', () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'dsh-workspace-')))
  const { s } = fixture('团队/指定项目/任务甲')
  const order = claim(s, 'pc')!
  const first = prepareWorkspace(home, undefined, order)
  const project = dshProjectFolder(home, order, first)
  assert.equal(project, join(home, 'workspaces', '团队', '指定项目'))
  order.attempts.push({ ...order.attempts[0], id: 'retry' })
  assert.throws(() => dshProjectFolder(home, order, first), /不一致/)
  const retry = prepareWorkspace(home, undefined, order)
  assert.notEqual(retry.runDir, first.runDir)
  assert.equal(dshProjectFolder(home, order, retry), project)
  order.task.id = 'another'
  order.task.workDir = order.workDir = '其他/任务乙'
  order.project.name = '改过的项目名'
  assert.equal(dshProjectFolder(home, order, prepareWorkspace(home, undefined, order)), project)
  order.project.id = order.task.projectId = 'different'
  order.task.workDir = order.workDir = '团队/指定项目/任务丙'
  assert.notEqual(dshProjectFolder(home, order, prepareWorkspace(home, undefined, order)), project)
  const otherRoot = realpathSync(mkdtempSync(join(tmpdir(), 'dsh-other-')))
  assert.equal(dshProjectFolder(home, order, prepareWorkspace(home, otherRoot, order, true)),
    join(otherRoot, '团队', '指定项目'))
  const legacy = claim(fixture('').s, 'pc')!
  legacy.workDir = 'tasks/' + legacy.task.id
  legacy.task.workDir = legacy.task.autoWorkDir = undefined
  assert.equal(dshProjectFolder(home, legacy, prepareWorkspace(home, undefined, legacy)),
    join(home, 'workspaces', legacy.project.name))
})

test('Ego 子进程、Hermes 和 WorkBuddy 取得同一个本机目录，并发执行不改变父进程 cwd',
  { skip: process.platform === 'win32' }, async (t) => {
    const folder = mkdtempSync(join(tmpdir(), 'agent-dir-'))
    const initial = process.cwd()
    const { s } = fixture()
    const o = claim(s, 'pc')!
    const workspace = prepareWorkspace(folder, undefined, o)
    const script = join(folder, 'ego-browser')
    writeFileSync(script, [
      '#!/usr/bin/env node',
      "let src=''; for await(const part of process.stdin) src+=part",
      "const cfg=JSON.parse(src.split('const cfg = ')[1].split('\\n')[0])",
      'console.log(JSON.stringify({ok:true,cwd:process.cwd(),workspace:cfg.workspace}))',
    ].join('\n'), { mode: 0o700 })
    const signal = new AbortController().signal
    const tool = await createTool(o, folder, resolve('components/ego'), signal, script, workspace)
    const buddy = new WorkBuddy()
    const answer = buddy.decide(o, signal, workspace)('返回 {"send":true}', {})
    const decision = await buddy.next(0)
    assert.equal(decision.state, 'decision')
    assert.deepEqual((decision.context as any).workspace, workspace)
    buddy.reply(decision.id, { send: true })
    await answer
    t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
      const envelope = JSON.parse(String(init.body))
      assert.deepEqual(JSON.parse(envelope.messages[1].content).workspace, workspace)
      return Response.json({ choices: [{ message: { content: '{"indexes":[]}' } }] })
    })
    const model = hermes(o, { url: 'http://127.0.0.1:8642' }, signal, workspace)
    const [ego] = await Promise.all([tool('check'), model('测试', {})])
    assert.deepEqual(ego.workspace, workspace)
    assert.equal(ego.cwd, workspace.cwd)
    assert.equal(process.cwd(), initial)
  })

test('直接使用已选根目录或创建指定目录，新任务自动按项目和任务分层，不搬动旧目录', () => {
  const {s,input} = fixture('')
  const base = realpathSync(mkdtempSync(join(tmpdir(),'beacon-root-')))
  const home=join(base,'app'), chosen=join(base,'使用已有目录')
  mkdirSync(home)
  mkdirSync(chosen)
  assert.equal(selectRoot(home,chosen),chosen)
  assert.equal(rootStatus(home,chosen,true),'自定义目录可用')
  assert.equal(selectRoot(home,base,'运行'),join(base,'运行'))
  assert.throws(()=>selectRoot(home,base,'运行'),/已存在/)
  for (const leaf of ['', '../nested', '深/层','NUL','C:\\bad']) assert.throws(()=>selectRoot(home,base,leaf))
  const o = claim(s,'pc')!
  assert.equal(o.workDir,'目录验收/整理')
  const workspace=prepareWorkspace(home,chosen,o,true)
  assert.equal(workspace.cwd,join(chosen,'目录验收','整理'))
  assert.ok(existsSync(join(workspace.runDir,'run.json')))
  assert.equal(existsSync(join(chosen,'BeaconWork')),false)
  command(s,{op:'task',task:{...s.tasks[0],name:'改名'}})
  assert.equal(s.tasks[0].autoWorkDir,'目录验收/整理')
  command(s,{op:'task',task:input})
  assert.equal(s.tasks[0].autoWorkDir,'目录验收/整理 (2)')
  command(s,{op:'task',task:{...input,name:'NUL'}})
  assert.equal(s.tasks[0].autoWorkDir,'目录验收/_NUL')
  command(s,{op:'project',project:{name:'目录验收'}})
  command(s,{op:'task',task:{...input,projectId:s.projects[0].id}})
  assert.equal(s.tasks[0].autoWorkDir,'目录验收 (2)/整理')
  assert.throws(()=>command(s,{op:'task',task:{...input,workDir:'目录验收/整理'}}), /目录/)
})

test('DSH 需专用组件和本机已运行状态，不能由 Hermes 或其他文件接入冒领',()=>{
  const {s,device,input}=fixture('')
  s.orders=[]
  command(s,{op:'task',task:{...input,id:s.tasks[0].id,mode:'dsh'}})
  const run={op:'run',taskId:s.tasks[0].id}
  assert.throws(()=>command(s,run),/DSH/)
  s.components[0].dshAgent=true
  command(s,run)
  device.bots=['default']
  device.folderAgent=true
  device.env.DSH='已运行'
  assert.equal(claim(s,'pc'),undefined)
  device.dshAgent=true
  device.env.DSH='已安装 · 未发现运行进程'
  assert.equal(claim(s,'pc'),undefined)
  device.env.DSH='已运行'
  assert.equal(claim(s,'pc')?.task.mode,'dsh')
})

test('DSH 自动单冻结服务商和模型，锁定老组件、未授权及同名模型不能接手', () => {
  const { s, device, input, run } = fixture('')
  s.orders = []
  const task = { ...input, id: s.tasks[0].id, mode: 'dsh', dshModel: 'a/flash' }
  command(s, { op: 'task', task })
  device.dshAgent = s.components[0].dshAgent = true
  device.dshModels = ['a/flash', 'b/flash']
  device.dshDefault = 'a/flash'
  const devices = s.devices
  s.components[0].active = false
  s.components.push({ ...s.components[0], active: true, version: 'test', dshAuto: true })
  device.autoUpdate = false
  assert.throws(() => command(s, { ...run, deviceId: 'pc' }), /锁定版本/)
  assert.throws(() => command(s, run), /未开放/)
  device.autoUpdate = true
  assert.deepEqual(dshOptions(s, []), { models: ['a/flash', 'b/flash'], preferred: 'a/flash' })
  devices.push({ ...device, id: 'other', profiles: ['B'], dshModels: ['b/flash'], dshDefault: 'b/flash' })
  const a = s.projects[0].accounts[0]
  assert.deepEqual(dshOptions(s, [a, { ...a, account: 'other', profile: 'B' }]).models, ['b/flash'])
  command(s, run)
  command(s, { op: 'task', task: { ...task, dshModel: 'b/flash' } })
  device.env.DSH = '已运行'
  device.dshModels = ['b/flash']
  assert.equal(claim(s, 'pc'), undefined)
  device.dshModels = []
  assert.throws(() => command(s, run), /未开放/)
  device.env.DSH = '未运行'
  device.dshModels = ['a/flash']
  assert.equal(claim(s, 'pc')?.task.dshModel, 'a/flash')
  command(s, { op: 'task', task: { ...task, mode: 'folder' } })
  assert.equal(s.tasks[0].dshModel, undefined)
  assert.throws(() => command(s, { op: 'task', task: { ...task, dshModel: '../bad' } }))
})
