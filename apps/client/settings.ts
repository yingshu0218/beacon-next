import { join } from 'node:path'
import { origin, type Settings } from './agent.ts'
import { atomic, read } from './updates.ts'

type Vault = {
  isEncryptionAvailable(): boolean
  encryptString(text: string): Buffer
  decryptString(data: Buffer): string
}

export function testEndpoint(raw: string) {
  const url = origin(raw.trim())
  if (url !== 'https://test.fpigeon.fun' && !['localhost', '127.0.0.1'].includes(new URL(url).hostname))
    throw Error('此 Mac 测试版仅连接 test.fpigeon.fun 或本机测试服务')
  return url
}

export function openSettings(folder: string, defaults: Settings, macTest: boolean, getVault: () => Vault) {
  const config = structuredClone(defaults)
  if (macTest) {
    const file = join(folder, 'settings.test.json')
    Object.assign(config, read(file, {}))
    config.url = testEndpoint(config.url)
    delete config.model.key
    const persist = () => {
      testEndpoint(config.url)
      // Test pairing survives restarts. API keys never leave this process.
      atomic(file, { ...config, model: { ...config.model, key: undefined } })
    }
    return { config, persist }
  }
  const file = join(folder, 'settings.json')
  const saved = read(file, { encrypted: '' })
  const vault = getVault()
  if (saved.encrypted)
    Object.assign(config, JSON.parse(vault.decryptString(Buffer.from(saved.encrypted, 'base64'))))
  const persist = () => {
    if (!vault.isEncryptionAvailable()) throw Error('本机凭据存储不可用')
    atomic(file, { encrypted: vault.encryptString(JSON.stringify(config)).toString('base64') })
  }
  return { config, persist }
}
