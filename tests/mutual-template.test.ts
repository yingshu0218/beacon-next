import test from 'node:test'
import assert from 'node:assert/strict'
import { templates } from '../packages/core/model.ts'

test('私信互关模板按搜索核实用户、关注回读和私信回读描述', () => {
  for (const kind of ['xhs_mutual', 'dy_mutual'] as const) {
    const steps = templates[kind].steps.join(' → ')
    assert.match(steps, /搜业务相关用户/)
    assert.match(steps, /核实主页与作品/)
    assert.match(steps, /关注并回读/)
    assert.match(steps, /私信并回读/)
    assert.doesNotMatch(steps, /核对目标|关注与私信/)
  }
})
