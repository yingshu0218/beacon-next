import test from 'node:test'
import assert from 'node:assert/strict'
import { templates } from '../packages/core/model.ts'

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
