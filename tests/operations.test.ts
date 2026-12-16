import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { install } from '../apps/client/updates.ts'

const tool = 'apps/web/public/beacon-verify.cjs'
const instructions = readFileSync('apps/web/public/beacon-agent.txt', 'utf8')
const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex')

test('Windows 验证指令中的工具指纹和下载文件一致', () => {
  assert.ok(instructions.toLowerCase().includes(sha256(readFileSync(tool))))
})

for (const version of ['1.0.1', '1.0.2', '1.0.3', '1.0.4', '1.0.5', '1.0.6', '1.0.7', '1.0.8', '1.0.9', '1.0.10', '1.0.11', '1.0.12', '1.0.13'])
  test('Windows 组件 ' + version + ' 通过隔离验收，说明文件变更后停止执行', (t) => {
    const manifest = 'release/components/' + version + '.json'
    if (!existsSync(manifest)) return t.skip('没有已发布的 ' + version + ' 组件')
    const signed = JSON.parse(readFileSync(manifest, 'utf8'))
    if (!readFileSync(tool, 'utf8').includes(sha256(signed.payload)))
      return t.skip('本地重建版本不属于已发布的验收基准')
    const root = mkdtempSync(join(tmpdir(), 'Beacon 验收-'))
    writeFileSync(join(root, 'active.json'), JSON.stringify(version))
    install(join(root, 'versions'), version, signed)
    const verify = () => spawnSync(process.execPath, [tool, root], { encoding: 'utf8', timeout: 15000 })
    const clean = verify()
    assert.equal(clean.status, 0, clean.stdout || clean.stderr)
    const report = JSON.parse(clean.stdout)
    assert.ok(report.signed)
    assert.equal(report.passed, 14)
    assert.equal(Object.keys(report.scenarios).length, 4)
    writeFileSync(join(root, 'versions', version, 'ego-operation-guide.md'), 'changed')
    const changed = verify()
    assert.equal(changed.status, 1)
    assert.equal(JSON.parse(changed.stdout).checks.length, 0)
    assert.match(changed.stdout, /ego-operation-guide\.md/)
  })
