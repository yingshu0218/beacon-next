import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { run, type Progress } from '../packages/runtime/run.ts'
import { renderScreeningScript, type Tool } from '../packages/runtime/ego.ts'
import { emptyState, type Kind, type Order } from '../packages/core/model.ts'
import { command } from '../packages/core/domain.ts'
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
for (const kind of ['xhs_leads', 'dy_leads'] as const)
  test(kind + ' 丢弃无意向原文，不调用写动作', async () => {
    const { exec, events } = harness(kind, { intent: ['报名'] })
    const href =
      kind === 'xhs_leads' ? 'https://www.xiaohongshu.com/explore/abc' : 'https://www.douyin.com/video/1234'
    const tool: Tool = async (op) => {
      assert.ok(['check', 'search', 'list_notes', 'open_note', 'read_comments', 'end'].includes(op))
      if (op === 'check') return { identity: 'abc' }
      if (op === 'search' || op === 'list_notes') return { notes: [{ href }] }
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
for (const kind of ['xhs_mutual', 'dy_mutual'] as const)
  test(kind + ' 只对指定用户确认关注后发送，回执未知阻止重发', async () => {
    const { exec } = harness(kind, { message: '测试', target: 't1', followLimit: 3, messageLimit: 3 }, true)
    const calls: string[] = []
    const tool: Tool = async (op) => {
      calls.push(op)
      return {
        identity: 'abc',
        candidates: ['t1'],
        relation: 'unfollowed',
        target: 't1',
        after: 'followed',
        sent: true,
      }
    }
    const r = await exec(tool)
    assert.equal(r.sent, 1)
    assert.equal(r.followed, 1)
    assert.ok(calls.indexOf('message') > calls.indexOf(kind === 'xhs_mutual' ? 'follow_home' : 'follow'))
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
