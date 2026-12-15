import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defaults } from '../apps/client/agent.ts'
import { openSettings, testEndpoint } from '../apps/client/settings.ts'
import { supportsMacTest } from '../apps/client/updates.ts'

test('Mac 测试配置读写和重启均不访问系统凭据，保留配对且不落盘 Hermes 密钥', () => {
  const folder = mkdtempSync(join(tmpdir(), 'beacon-settings-'))
  const original = join(folder, 'settings.json')
  writeFileSync(original, 'untouched')
  const open = () => openSettings(folder, defaults, true, () => assert.fail('不应打开钥匙串'))
  const { config, persist } = open()
  config.model.key = 'memory-only'
  config.workbuddy = true
  config.pair = { id: 'device', token: 'test-token', code: '123456', expires: 10 }
  config.approved = true
  persist()
  const file = join(folder, 'settings.test.json')
  assert.equal(readFileSync(original, 'utf8'), 'untouched')
  assert.ok(!readFileSync(file, 'utf8').includes('memory-only'))
  assert.equal(config.model.key, 'memory-only')
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600)
  const again = open()
  assert.equal(again.config.model.key, undefined)
  assert.equal(again.config.approved, true)
  assert.equal(again.config.workbuddy, true)
  assert.deepEqual(again.config.pair, config.pair)
  assert.equal(testEndpoint('test.fpigeon.fun'), 'https://test.fpigeon.fun')
  assert.equal(testEndpoint('http://127.0.0.1:9601'), 'http://127.0.0.1:9601')
  assert.throws(() => testEndpoint('https://test.fpigeon.fun.example.org'), /仅连接/)
  config.url = 'https://other.example.org'
  assert.throws(persist, /仅连接/)
})

test('Mac 测试版仅加载声明兼容的组件，正常客户端仍使用加密存储', () => {
  const folder = mkdtempSync(join(tmpdir(), 'beacon-client-'))
  const meta = join(folder, 'package.json')
  writeFileSync(meta, '{"type":"module"}')
  assert.equal(supportsMacTest(folder), false)
  writeFileSync(meta, '{"type":"module","beaconMacTest":true}')
  assert.equal(supportsMacTest(folder), true)
  const open = () =>
    openSettings(folder, defaults, false, () => ({
      isEncryptionAvailable: () => true,
      encryptString: (x) => Buffer.from(x),
      decryptString: (x) => x.toString(),
    }))
  const settings = open()
  settings.config.model.key = 'test-key'
  settings.persist()
  assert.ok(JSON.parse(readFileSync(join(folder, 'settings.json'), 'utf8')).encrypted)
  assert.equal(open().config.model.key, 'test-key')
})
