import { generateKeyPairSync } from 'node:crypto'
import { mkdirSync, writeFileSync, existsSync } from 'node:fs'
if (existsSync('.local/updates.key') || existsSync('release/components')) {
  throw Error('本地已有签名密钥或发行目录。请使用已有密钥，不要重置已发行客户端的信任。')
}
const { publicKey, privateKey } = generateKeyPairSync('ed25519')
mkdirSync('.local', { recursive: true, mode: 0o700 })
writeFileSync('.local/updates.key', privateKey.export({ type: 'pkcs8', format: 'pem' }), { flag: 'wx', mode: 0o600 })
const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString()
writeFileSync('packages/core/trust.ts', 'export const publicKey = ' + JSON.stringify(pem) + '\n')
console.log('已初始化新环境的签名密钥，公钥写入 packages/core/trust.ts。')
