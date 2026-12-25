import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { run, type Progress } from '../packages/runtime/run.ts'
import { renderScreeningScript, type Tool } from '../packages/runtime/ego.ts'
import { emptyState, type Kind, type Order } from '../packages/core/model.ts'
import { command, eventSchema } from '../packages/core/domain.ts'
function harness(kind: Kind, params: Record<string, unknown>, write = false) {
  const s = emptyState(),
    now = Date.now()
  s.components.push({ version: '1.0.0', files: [], published: now, active: true })
  command(s, {
    op: 'project',
    project: {
      name: '测试',
      keywords: ['音乐'],
      accounts: ['小红书', '抖音', '诚猎通'].map((platform) => ({ platform, profile: 'p', account: 'abc' })),
    },
  })
  command(s, { op: 'task', task: { name: '任务', kind, mode: 'script', projectId: s.projects[0].id, params } })
  command(s, { op: 'run', taskId: s.tasks[0].id, write })
  const events: Progress[] = []
  const folder = mkdtempSync(join(tmpdir(), 'beacon-run-'))
  return {
    events,
    order: s.orders[0],
    exec: (tool: Tool) =>
      run({
        order: s.orders[0],
        signal: AbortSignal.timeout(20000),
        folder,
        scripts: folder,
        model: { url: '' },
        progress: async (e) => {
          events.push(e)
        },
        tool,
      }),
  }
}
test('脚本占位符一次渲染，输入不能改变程序结构', () => {
  const op = { note: '__BEACON_OP__ $& ";global.bad=true; //' }
  const code = renderScreeningScript('const cfg=__BEACON_OP__;return cfg', '/tmp', op, '/tmp', '/tmp')
  assert.deepEqual(new Function(code)(), op)
})
test('抖音丢弃无意向原文，不调用写动作', async () => {
    const kind = 'dy_leads'
    const { exec, events } = harness(kind, { intent: ['报名'] })
    const href = 'https://www.douyin.com/video/1234'
    const tool: Tool = async (op) => {
      assert.ok(['check', 'search', 'read_comments', 'end'].includes(op))
      if (op === 'check') return { identity: 'abc' }
      if (op === 'search') return { notes: [{ href }] }
      return {
        url: href,
        comments: ['我想报名', '无效内容不得落库', '可以报名吗', '报名时间'].map((text, i) => ({
          comment_id: 'c' + i,
          text,
          nickname: '同一个人',
        })),
      }
    }
    const stats = await exec(tool)
    assert.equal(stats.comments, 4)
    assert.equal(stats.discarded, 1)
    assert.equal(events.at(-1)?.leads?.length, 3)
    assert.ok(!JSON.stringify(events).includes('无效内容'))
  })
const job = {
  id: 'J1',
  company: '演示企业',
  title: '测试工程师',
  province: '广东',
  city: '广州',
  cityLabel: '广州市',
  salaryMin: 8,
  salaryMax: 12,
  salaryMonths: 12,
  yearsMin: 1,
  yearsMax: 3,
  edu: '本科',
  desc: '岗位演示',
}
test('上架结果不明后不能重复发布', async () => {
  const { exec } = harness('post', { job }, true)
  let clicks = 0
  const tool: Tool = async () => {
    clicks++
    return { ok: false }
  }
  await assert.rejects(exec(tool), /未核实/)
  await assert.rejects(exec(tool), /上次操作/)
  assert.equal(clicks, 1)
})
test('每日简历筛选只对满足条件且有授权的候选人开聊', async () => {
  const { exec } = harness('screen', { criteria: '运营', companies: { 岗位: '测试企业' } }, true)
  const calls: string[] = []
  const stats = await exec(async (op, args) => {
    if (op === 'scan')
      return {
        quota: 5,
        job: '岗位',
        cards: [
          { resId: '1', name: '甲', expect: '运营' },
          { resId: '2', name: '乙', expect: '产品' },
        ],
      }
    if (op === 'greetById') calls.push(String(args?.resId))
    return { greeted: true, quotaAfter: 4 }
  })
  assert.deepEqual(calls, ['1'])
  assert.equal(stats.sent, 1)
})
test('聊天跟进核对未读与回执，重复执行不能重发', async () => {
  const { exec } = harness('chat', { reply: '测试话术' }, true)
  const sent: string[] = []
  const tool: Tool = async (op, params) => {
    if (op === 'list') return { unread: [{ imid: '100', name: '示例', jobTitle: '测试职位' }] }
    if (op === 'open') return { conversation: { name: '示例' } }
    if (op === 'send') sent.push(String(params?.text))
    return { ok: true }
  }
  await exec(tool)
  await exec(tool)
  assert.deepEqual(sent, ['测试话术'])
})
test('dy_mutual 指定用户走新标签页：确认关注后发送，回执未知阻止重发', async () => {
  const { exec } = harness('dy_mutual', { message: '测试互关邀请', target: 'target001', followLimit: 3, messageLimit: 3 }, true)
  const calls: string[] = []
  const tool: Tool = async (op, args) => {
    calls.push(op)
    const a = args ?? {}
    if (op === 'check') return { identity: 'abc' }
    if (op === 'open_home') return { ok: true, target: a.target, label: 'p2', relation: 'unfollowed' }
    if (op === 'follow') return { ok: true, target: a.target, after: 'followed' }
    if (op === 'message') return { ok: true, target: a.target, sent: true, message_id: 'm1' }
    if (op === 'leave_home') return { ok: true }
    return { ok: true }
  }
  const r = await exec(tool)
  assert.equal(r.sent, 1)
  assert.equal(r.followed, 1)
  assert.ok(calls.indexOf('open_home') > -1)
  assert.ok(calls.indexOf('message') > calls.indexOf('follow'))
  assert.ok(calls.indexOf('leave_home') > calls.indexOf('message'))
  await exec(tool)
  assert.equal(calls.filter((x) => x === 'message').length, 1)
})

test('Ego 在标准错误流输出多行岗位回执或追加空间提示时仍能解析', async () => {
  const { resultFrom } = await import('../packages/runtime/ego.ts')
  const reply = { ok: true, code: 'SUBMITTED', steps: [{ message: '已提交' }] }
  assert.deepEqual(
    resultFrom('', '提示\n' + JSON.stringify(reply, null, 1) + '\n[ego-browser:notice] 结束'),
    reply,
  )
  assert.deepEqual(resultFrom('', '{"items":["Default"]}\n\n'), { items: ['Default'] })
  assert.equal(resultFrom('无有效输出', '错误'), undefined)
})

test('所有平台入口仅替换预设参数，支持 Windows 路径和可解析 ES 模块', async () => {
  const { transform } = await import('esbuild')
  for (const name of ['publish', 'screen', 'chat', 'xhs', 'dy']) {
    const source = readFileSync('components/ego/' + name + '-flow.js', 'utf8')
    const rendered = renderScreeningScript(source, 'C:\\Beacon 工作区', { op: 'check' }, 'components/ego', '.local/test')
    assert.doesNotMatch(rendered, /__BEACON_(WORKSPACE|SCRIPTS_URL|STATE|OP|SPEC)__/)
    await transform(rendered, { format: 'esm' })
  }
})

const screenParams = { criteria: '研发', companies: { '研发·重庆':'甲', '研发·上海':'乙' } }

test('旧执行单缺少筛选参数或只有分隔符时在打开页面前被拒绝', async () => {
  for (const params of [{ companies: {} }, { criteria:' ，, ' }, { criteria:undefined }]) {
    const { order, exec } = harness('screen', screenParams)
    order.task.params = { ...screenParams, ...params }
    let calls = 0
    await assert.rejects(exec(async () => { calls++; return {} }), /companies|criteria/)
    assert.equal(calls, 0)
  }
})

test('指定岗位不允许改选，模板循环也不重复筛选；只读回执带有岗位数量', async () => {
  const params = { ...screenParams, jobTitle: '研发 ·重庆' }
  const { order, exec, events } = harness('screen', params)
  order.task.nodes = [{ type:'repeat', label:'重复', count:3, children:order.task.nodes }]
  const calls: string[] = []
  const stats = await exec(async (op) => {
    calls.push(op)
    return { job:'研发·重庆', cards:[], quota:3, discoveredJobs:21, mappedJobs:2, remaining_jobs:['研发·上海'] }
  })
  assert.deepEqual(calls, ['scan', 'end'])
  assert.equal(stats.discoveredJobs, 21)
  assert.equal(stats.mappedJobs, 2)
  assert.equal(stats.remainingJobs, 1)
  assert.equal(events.at(-1)?.step, 2)
  await assert.rejects(exec(async () => ({ job:'研发·上海', cards:[], quota:3 })), /实际岗位/)
})

test('已确认开聊后额度为空，停止下一位并保证所有事件可以依次上报', async () => {
  const { exec, events } = harness('screen', screenParams, true)
  let greetings = 0
  await assert.rejects(exec(async (op) => {
    if (op === 'scan') return { job:'研发·重庆', quota:5, cards:[
      { resId:'1', name:'甲', expect:'研发' }, { resId:'2', name:'乙', expect:'研发' },
    ] }
    if (op === 'greetById') greetings++
    return { greeted:true, quotaAfter:null }
  }), /剩余额度未知/)
  assert.equal(greetings, 1)
  const stats = events.at(-1)!.stats
  assert.equal(stats.sent, 1)
  assert.equal(stats.uncertain, 0)
  assert.equal(stats.quotaUnknown, 1)
  assert.equal(stats.quota, undefined)
  events.forEach((event, i) => eventSchema.parse({ ...event, id:'a', attempt:'b', seq:i+1, status:'running' }))
})
