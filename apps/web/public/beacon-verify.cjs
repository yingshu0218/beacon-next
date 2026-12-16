'use strict'
// Windows Agent 自检。只读取 Beacon 当前签名组件。所有回执和用户都是测试数据。
// 运行时注入隔离的动作接口，不访问外部网络、客户资料、配置、密钥或真实业务队列。
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const crypto = require('node:crypto')
const assert = require('node:assert/strict')
const key = '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEADZJmgWNWvOOsMbMl+32/nTM1DVfx8cYavUa/Vd7hAGI=\n-----END PUBLIC KEY-----\n'
const baselines = {
  '1.0.1': '4b4d04705d2d7212c703a6dc17557dffb223660cfb4c9c86da717ba384a1958f',
  '1.0.2': 'dca4fdecd7ec9134cfb26c479dc2aff6c17053d9f243b54938988a987989393d',
  '1.0.3': '6fec31f35f83216f72cd1d403a5034b7411f5ebea374920b436aef8907911943',
  '1.0.4': '4f7cb859b41690f2dea65f3cbd6c92321425818562bcd184a2a17118e9078bf2',
  '1.0.5': 'ed4f27558ac61df420a6dee4d42c7e614c53808adb36deb8505751ba701d936b',
  '1.0.6': 'a1d94cfeb7540842ccbc1c16c1f4a62e389847c5fe1ab1730b6cca0849ed9f79',
  '1.0.7': '225b2d9fbbbe621fc28503cac0d5aee85b9865a538d183b2dc328f01503dd5bf',
  '1.0.8': 'ab0dd566b965b5d5da92402c33511cfcc38e0e333d92f120adc64036086e7de9',
  '1.0.9': 'aaf9bc44442f1210a294b037d61069d5a9599f5b4fa2d498ec82fb8f1198b085',
  '1.0.10': 'f6edd0298cfa19cfc182066c8d8b7eba097df2e26e248facf63c736a3d7d004d',
  '1.0.11': 'ec8b23c57a5c16ca591d618d67d088fb3dac1cdd05b40054fe44676410704e8a',
  '1.0.12': '83a166e22b3cfd8c4fdc0edfeeb015510963ce80f02c03127c6e7c8209778944',
  '1.0.13': 'd23f4ec65b2ce17828dc5003442488393e3dcc37b54404524e07449686783e89',
}
const report = { platform: process.platform, scope: '安装文件和隔离执行器，不含真实站点', checks: [] }
let stage = '查找 Beacon 数据目录'
const load = (file) => JSON.parse(fs.readFileSync(file, 'utf8'))
function inspect(root) {
  stage = '读取 active.json'
  const version = load(path.join(root, 'active.json'))
  assert.match(version, /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9]+)?$/)
  report.version = version
  const dir = path.join(root, 'versions', version)
  stage = '核对 manifest.json 和 Ed25519 签名'
  const { payload, signature } = load(path.join(dir, 'manifest.json'))
  assert.ok(crypto.verify(null, Buffer.from(payload), key, Buffer.from(signature, 'base64')))
  const pack = JSON.parse(payload)
  assert.equal(pack.version, version)
  report.signed = true
  report.sha256 = crypto.createHash('sha256').update(payload).digest('hex')
  stage = '确认组件与当前版本的验收基准一致，不执行未登记的版本'
  assert.equal(report.sha256, baselines[version])
  const files = Object.entries(pack.files)
  for (const [name, base64] of files) {
    stage = '核对 ' + name
    assert.match(name, /^[a-zA-Z][\w.-]+$/)
    assert.ok(fs.readFileSync(path.join(dir, name)).equals(Buffer.from(base64, 'base64')))
  }
  report.commentReplies = Boolean(pack.files['xhs-comments.js'])
  report.files = files.length
  report.guides = files.map(([name]) => name).filter((name) => name.endsWith('.md'))
  assert.equal(report.guides.length, 3)
  stage = '核对动作目录、判据和步骤引用'
  const actions = JSON.parse(Buffer.from(pack.files['actions.json'], 'base64'))
  report.scenarios = {}
  for (const site of ['xiaohongshu', 'douyin']) {
    for (const kind of ['leads', 'mutual_follow']) {
      const id = site + '_' + kind
      stage = '核对动作目录 ' + id
      const { actions: ops, steps, rules, status } = actions[id]
      const names = new Set(ops.map((x) => x.id))
      assert.ok(names.size === ops.length && names.size && steps.length && rules.length)
      assert.ok(ops.every((op) => op.id && op.method && op.check && op.stop))
      assert.ok(steps.every((s) => s.decision && s.readback && s.skip && s.stop &&
        s.ops.length && s.ops.every((op) => names.has(op))))
      report.scenarios[id] = { status, actions: names.size, steps: steps.length }
    }
  }
  return Buffer.from(pack.files['runner.cjs'], 'base64')
}

async function verify(run, tmp) {
  async function check(name, fn) {
    stage = name
    const item = { name, pass: false }
    report.checks.push(item)
    try {
      await fn()
      item.pass = true
    } catch (error) {
      item.error = error.code || 'UNEXPECTED_RESULT'
    }
  }
  const replies = report.commentReplies
  function job(kind, params = {}, write = false) {
    const comments = replies && kind === 'xhs_leads'
    const folder = fs.mkdtempSync(path.join(tmp, 'case-'))
    const events = [], calls = []
    const order = {
      task: { kind, mode: comments ? 'hybrid' : 'script', params, limit: comments ? 1 : 4, nodes: [{ type: 'run' }] },
      account: { account: 'self', platform: kind.startsWith('xhs') ? '小红书' : kind.startsWith('dy') ? '抖音' : '诚猎通' },
      project: { id: 'fixture', keywords: ['验收'], xhsReplies: ['测试话术'] }, start: Date.now() - 1000, deadline: Date.now() + 60000, write,
    }
    const execute = (reply, connected = true) => run({
      folder, scripts: folder, order, signal: AbortSignal.timeout(5000), connected: () => connected,
      progress: async (event) => { events.push(event) },
      decide: comments ? async (_, data) => data.cards ? { notes: [0] }
        : { decisions: data.comments.map(({ index }) => ({ index, template: 1, expand: false })) } : undefined,
      tool: async (op, args) => {
        calls.push(op)
        return reply(op, args)
      },
    })
    return { execute, events, calls }
  }
  for (const site of ['xhs', 'dy']) {
    const label = site === 'xhs' ? '小红书' : '抖音'
    const kind = site + '_leads'
    await check(label + ' · 身份不匹配时停止', async () => {
      const test = job(kind)
      await assert.rejects(test.execute(() => ({ identity: 'other' })), /账号与项目绑定不符/)
      assert.deepEqual(test.calls, ['check', 'end'])
    })
    if (site === 'xhs' && replies) {
      await check('小红书 · 预演只选话术，既不提交也不保存线索', async () => {
        const test = job(kind)
        const id = 'a'.repeat(24)
        const comments = [{ text: '想报名', nickname: '访客', user_id: 'visitor', comment_id: 'c1' }]
        const stats = await test.execute(() => ({
          self_user_id: 'self', notes: [{ note_id: id }], note_id: id, author_id: 'author', comments,
        }))
        assert.equal(stats.sent, 0)
        assert.ok(test.events.some((e) => e.message.includes('预演选用话术')))
        assert.ok(test.events.every((e) => !e.leads && !e.xhs))
        assert.deepEqual(test.calls, ['check', 'search', 'list_notes', 'open_note', 'read_comments', 'close_note', 'end'])
      })
    } else await check(label + ' · 同一人三条意向，丢弃无关内容，不触发写动作', async () => {
      const test = job(kind, { intent: ['报名'] })
      const href = 'https://example.invalid/sample'
      const comments = ['想报名', '无关文字', '报名时间', '怎么报名'].map((text, i) => ({
        text, nickname: '同一用户', comment_id: 'c' + i,
      }))
      const stats = await test.execute(() => ({ identity: 'self', notes: [{ href }], url: href, comments }))
      assert.equal(stats.discarded, 1)
      assert.deepEqual(test.events.flatMap((e) => e.leads || []).map((x) => x.commentId), ['c0', 'c2', 'c3'])
      assert.ok(!JSON.stringify(test.events).includes('无关文字'))
      const steps = site === 'xhs' ? ['list_notes', 'open_note'] : []
      assert.deepEqual(test.calls, ['check', 'search', ...steps, 'read_comments', 'end'])
    })
    const mutual = site + '_mutual'
    const params = { target: 'target', message: '测试', followLimit: 3, messageLimit: 3 }
    const follow = site === 'xhs' ? 'follow_home' : 'follow'
    const reply = () => ({ identity: 'self', candidates: ['target'], target: 'target', relation: 'unfollowed',
      after: 'followed', sent: true, visited: 1 })
    await check(label + ' · 只读互关任务不触发关注或私信', async () => {
      const test = job(mutual, params)
      const stats = await test.execute(reply)
      assert.equal(stats.read, 1)
      assert.ok(!test.calls.some((op) => [follow, 'message'].includes(op)))
    })
    await check(label + ' · 关注确认后才发信，重复执行时不重发', async () => {
      const test = job(mutual, params, true)
      await test.execute(reply)
      await test.execute(reply)
      assert.deepEqual(test.calls.filter((op) => [follow, 'message'].includes(op)), [follow, 'message'])
    })
    await check(label + ' · 关注回执不明时停止，重试不重复关注', async () => {
      const test = job(mutual, params, true)
      await assert.rejects(test.execute((op) => op === follow ? {} : reply()), /未核实/)
      await assert.rejects(test.execute(reply), /上次操作/)
      assert.deepEqual(test.calls.filter((op) => [follow, 'message'].includes(op)), [follow])
    })
  }
  await check('在线单断线后不触发动作', async () => {
    const test = job('xhs_leads')
    await assert.rejects(test.execute(() => ({}), false), /中台已断开/)
    assert.equal(test.calls.length, 0)
  })
  await check('岗位提交回执不明时禁止重复发布', async () => {
    const sample = { id: 'J1', company: '测试公司', title: '测试职位', province: '广东', city: '广州',
      cityLabel: '广州市', salaryMin: 8, salaryMax: 12, salaryMonths: 12, yearsMin: 1, yearsMax: 3, edu: '本科', desc: '测试' }
    const test = job('post', { job: sample }, true)
    await assert.rejects(test.execute(() => ({})), /未核实/)
    await assert.rejects(test.execute(() => ({})), /上次操作/)
    assert.deepEqual(test.calls, ['publish'])
  })
  await check('简历筛选仅向匹配的候选人开聊', async () => {
    const test = job('screen', { criteria: '运营', companies: { 岗位: '测试' } }, true)
    const selected = []
    await test.execute((op, args) => {
      if (op === 'scan') return { quota: 2, job: '岗位', cards: [
        { resId: '1', name: '甲', expect: '运营' }, { resId: '2', name: '乙', expect: '设计' },
      ] }
      if (op === 'greetById') selected.push(args.resId)
      return { greeted: true, quotaAfter: 1 }
    })
    assert.deepEqual(selected, ['1'])
  })
  await check('聊天跟进不重复发送同一条话术', async () => {
    const test = job('chat', { reply: '测试话术' }, true)
    const reply = () => ({ unread: [{ imid: '1', name: '甲', jobTitle: '岗位' }], conversation: { name: '甲' }, ok: true })
    await test.execute(reply)
    await test.execute(reply)
    assert.equal(test.calls.filter((op) => op === 'send').length, 1)
  })
}

async function main() {
  const root = process.argv[2] || path.join(process.env.APPDATA || path.join(os.homedir(), 'Library', 'Application Support'), 'Beacon')
  const bytes = inspect(root)
  stage = '准备隔离测试目录'
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'beacon-verify-'))
  try {
    const entry = path.join(scratch, 'runner.cjs')
    fs.writeFileSync(entry, bytes, { flag: 'wx', mode: 0o600 })
    await verify(require(entry).run, scratch)
    report.passed = report.checks.filter((c) => c.pass).length
    if (report.passed !== report.checks.length) process.exitCode = 1
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true })
  }
}
main().catch((e) => {
  report.stopped = stage
  report.error = e.code || 'INVALID'
  process.exitCode = 1
}).finally(() => console.log(JSON.stringify(report, null, 2)))
