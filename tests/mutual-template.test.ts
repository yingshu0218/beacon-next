import test from 'node:test'
import assert from 'node:assert/strict'
import { emptyState, templates, type Task } from '../packages/core/model.ts'
import { composePolicy } from '../packages/core/policy.ts'

test('双平台互关模板与新执行手册使用同一版本名称', () => {
  for (const kind of ['xhs_mutual', 'dy_mutual'] as const) {
    const name = templates[kind].platform + '私信互关 v2.0'
    assert.equal(templates[kind].name, name)
    const task: Task = {
      kind, name: '项目自定义任务', id: 'task', version: 1, projectId: 'project',
      mode: 'dsh', bot: 'default', limit: 30, params: {}, nodes: [],
    }
    const policy = composePolicy(emptyState(), task, true)
    assert.equal(policy.guide.split('\n')[0], '# ' + name)
    assert.equal(policy.taskVersion, 1)
  }
})

test('小红书私信互关：用户页优先，笔记评论区回退，关注后私信邀请互关', () => {
  const steps = templates.xhs_mutual.steps.join(' → ')
  assert.match(steps, /搜索目标用户/)
  assert.match(steps, /核实主页与近期笔记/)
  assert.match(steps, /笔记评论区回退/)
  assert.match(steps, /关注并私信邀请互关/)
  assert.doesNotMatch(steps, /私信并回读|刷新/)
})

test('抖音私信互关：用户页优先，综合评论区回退，关注后私信不再要求回读', () => {
  const steps = templates.dy_mutual.steps.join(' → ')
  assert.match(steps, /搜索用户/)
  assert.match(steps, /核实主页与作品/)
  assert.match(steps, /综合页评论区回退/)
  assert.match(steps, /关注并私信邀请互关/)
  assert.doesNotMatch(steps, /搜业务相关用户|关注并回读|私信并回读/)
})
