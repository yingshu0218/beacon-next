import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { renderScreeningScript, type Tool } from '../packages/runtime/ego.ts'
import { emptyState, type Kind, type Order } from '../packages/core/model.ts'
import { command, eventSchema } from '../packages/core/domain.ts'
test('脚本占位符一次渲染，输入不能改变程序结构', () => {
  const op = { note: '__BEACON_OP__ $& ";global.bad=true; //' }
  const code = renderScreeningScript('const cfg=__BEACON_OP__;return cfg', '/tmp', op, '/tmp', '/tmp')
  assert.deepEqual(new Function(code)(), op)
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
