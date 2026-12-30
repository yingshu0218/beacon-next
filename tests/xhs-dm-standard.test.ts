import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { templates } from '../packages/core/model.ts'

test('小红书提供三种获客模板与独立取消关注模板，私信巡检不开放派单', () => {
  assert.deepEqual(Object.keys(templates).filter(k=>k.startsWith('xhs_')).sort(),['xhs_comment_dm','xhs_leads','xhs_mutual','xhs_unfollow'])
  const doc=readFileSync('docs/operations/xiaohongshu-human-ops.md','utf8')
  assert.match(doc,/留言只回复现有评论/)
  assert.match(doc,/仅在本单有已验收新增关注且待处理首信时允许接续/)
  assert.match(doc,/互关按执行账号永久去重/)
})
