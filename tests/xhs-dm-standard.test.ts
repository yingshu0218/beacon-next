import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { templates } from '../packages/core/model.ts'
import { scenarios, standardFor } from '../packages/runtime/standard.ts'

const id = 'xiaohongshu_dm_reply'
const guide = standardFor(id)!

test('私信巡检是独立的规范草案，不增加可派单模板，不改变评论和互关的边界', () => {
  assert.ok(scenarios.includes(id))
  assert.equal(guide.status, 'draft')
  assert.equal(guide.name, '小红书私信巡检与回复')
  const doc = readFileSync('docs/operations/xiaohongshu-dm.md', 'utf8')
  assert.ok(doc.includes(id) && doc.includes(guide.name))
  assert.ok(!Object.values(templates).some(t => t.name === guide.name))
  assert.doesNotMatch(guide.rules.join(''), /每篇|单篇|新增关注人数/)
  assert.match(standardFor('xiaohongshu_leads')!.steps.map(s => s.skip).join(''), /禁止一级留言和私信/)
  assert.match(standardFor('xiaohongshu_mutual_follow')!.steps.map(s => s.skip).join(''), /有历史消息就退出/)
})

test('巡检步骤只引用有回读和停止条件的已有动作，核验与发送分开', () => {
  const ids = guide.actions.map(a => a.id)
  const known = new Set(standardFor('xiaohongshu_leads')!.actions.map(a => a.id))
  assert.ok(ids.every(op => known.has(op)))
  assert.equal(new Set(ids).size, ids.length)
  assert.deepEqual(new Set(guide.steps.flatMap(s => s.ops)), new Set(ids))
  for (const a of guide.actions) assert.ok(a.basis && a.method && a.check && a.stop)
  for (const s of guide.steps) assert.ok(s.label && s.decision && s.ops.length && s.readback && s.skip && s.stop)

  const edit = guide.steps.findIndex(s => s.ops.includes('type'))
  assert.ok(edit > 0)
  const patrol = guide.steps.slice(0, edit)
  assert.ok(patrol.every(s => !s.ops.some(op => ['focus', 'paste', 'press', 'clear', 'cancel'].includes(op))))
  assert.match(patrol.map(s => s.skip).join(''), /不聚焦、不输入、不发送/)
  assert.match(patrol.map(s => s.stop).join(''), /未决发送/)
  const [input, check, send, receipt, ...rest] = guide.steps.slice(edit)
  assert.ok(input.ops.includes('focus') && input.ops.includes('composition'))
  assert.ok(check.ops.includes('dedupe') && !check.ops.includes('click'))
  assert.match(check.readback, /待核对/)
  assert.deepEqual(send.ops, ['move', 'click'])
  assert.deepEqual(receipt.ops, ['wait', 'read', 'reconcile'])
  assert.equal(guide.actions.find(a => a.id === 'reconcile')!.check, receipt.readback)
  assert.match(receipt.stop, /结果未知.*禁止重发/)
  assert.ok(rest.every(s => !s.ops.some(op => ['type', 'click', 'press'].includes(op))))
})
