import { readFileSync } from 'node:fs'
import { versionPattern, unpack } from '../apps/client/updates.ts'
const version = process.argv[2]
const host = new URL(process.env.BEACON_ORIGIN || 'https://test.fpigeon.fun')
const key = process.env.BEACON_ADMIN_TOKEN
if (!key || host.protocol !== 'https:' || !versionPattern.test(version))
  throw Error('需要 HTTPS 中台地址、管理令牌与签名版本号')
const box = JSON.parse(readFileSync('release/components/' + version + '.json', 'utf8'))
unpack(box, version)
const r = await fetch(new URL('/api/releases', host), {
  method: 'POST',
  headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
  redirect: 'error',
  body: JSON.stringify(box),
})
if (!r.ok) throw Error('中台拒绝发布 ' + r.status + ' ' + (await r.json()).error)
console.log('组件 ' + version + ' 已发布。在组件库或管理 MCP 中为指定设备启用。')
