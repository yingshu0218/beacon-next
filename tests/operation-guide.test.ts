import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { GuideLinks, OperationGuide } from '../apps/web/operation-guide.tsx'
import { standardFor } from '../packages/runtime/standard.ts'

test('抖音规范按原文展示章节、判断示例、步骤表和本模板动作', () => {
  const source = readFileSync('docs/operations/douyin-comments.md', 'utf8')
  const { actions } = standardFor('douyin_comment')!
  const html = renderToStaticMarkup(createElement(OperationGuide, { source, actions }))
  for (const [, title] of source.matchAll(/^## (.+)$/gm)) assert.ok(html.includes(title))
  assert.equal(html.match(/<table /g)?.length, 2)
  assert.equal(html.match(/<section /g)?.length, 5)
  assert.match(html, /话术 1/)
  assert.match(html, /跳过（0）/)
  assert.match(html, /<code>runs\/&lt;尝试 ID&gt;\/contacts.json<\/code>/)
  assert.match(html, /href="#tasks\/\/catalog"/)
  assert.match(html, /href="\/douyin-comments.md" download/)
  assert.equal(html.match(/<details>/g)?.length, actions.length)
  for (const a of actions) {
    assert.ok(html.includes('<code>' + a.id + '</code>'))
    assert.ok(html.includes(a.method) && html.includes(a.check) && html.includes(a.stop))
  }
  const appendix = decodeURIComponent(html.match(/data:text\/markdown;charset=utf-8,([^"]+)/)![1])
  assert.equal(appendix.match(/^## /gm)?.length, actions.length)
  assert.match(appendix, /提交后只读核对/)
})

test('查看入口保留项目来源和任务编辑窗口，正文不执行 HTML', () => {
  const editor = renderToStaticMarkup(createElement(GuideLinks, { editing: true }))
  assert.match(editor, /href="#tasks\/dy_comment\/guide" target="_blank" rel="noopener"/)
  const projectId = 'qa-id'
  const project = renderToStaticMarkup(createElement(GuideLinks, { projectId }))
  assert.match(project, /href="#projects\/qa-id\/guide-dy"/)
  const source = '# 规范\r\n\r\n## 章节\r\n\r\n**检查** <script>未授权</script>'
  const html = renderToStaticMarkup(createElement(OperationGuide, { source, projectId, actions: [] }))
  assert.match(html, /href="#projects\/qa-id\/prepare-dy"/)
  assert.match(html, /<strong>检查<\/strong> &lt;script&gt;/)
  assert.doesNotMatch(html, /<script>/)
})
