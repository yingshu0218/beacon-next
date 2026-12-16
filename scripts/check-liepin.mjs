// 运维侧限时授权。只传当前站点、设备和 Profile，客户端不接受网址、脚本或选择器。
import { sign, randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { checkPermit, receipt } from '../packages/core/profile-check.ts'

const [deviceId, profile, name, output] = process.argv.slice(2)
const origin = new URL(process.env.BEACON_ORIGIN || 'https://test.fpigeon.fun').origin
if (!origin.startsWith('https://') || !deviceId || !profile || !name)
  throw Error('请提供 HTTPS 站点、设备 ID、Profile ID 和已核对的 Profile 名称')
async function get(path, body) {
  const r = await fetch(origin + '/api/' + path, { redirect:'error', signal: AbortSignal.timeout(15000),
    ...(body && {method:'POST', headers:{origin, 'content-type':'application/json'},body:JSON.stringify(body)}) })
  if (!r.ok) throw Error('核验请求未通过，HTTP ' + r.status)
  return r.json()
}
const s = await get('state'), device = s.devices.find(row => row.id === deviceId)
if (!device || device.paused || s.now - device.lastSeen > 30000 || !device.liepinProfiles ||
    !device.profiles.includes(profile) || device.profileNames?.[profile] !== name ||
    s.orders.some(o=>o.deviceId === device.id && ['running','queued','scheduled','paused'].includes(o.status)))
  throw Error('请确认在线设备、Profile 名称、客户端版本和队列状态')
const id = randomUUID()
const payload = JSON.stringify({op:'beacon.liepin.profile.v1',id,origin,deviceId,profile,name,
  version:device.version,issued:Date.now()})
const key = readFileSync(process.env.BEACON_SIGNING_KEY || '.local/updates.key')
const permit = {payload, signature:sign(null,Buffer.from(payload),key).toString('base64')}
checkPermit(permit, origin)
for(let i=0;i<47;i++) {
  const result = await get('profile-check',permit)
  if (result.pending) { await sleep(3000); continue }
  const value = receipt.parse(result)
  if (value.error) console.log('页面结构',value.markers,value.counts,'已识别岗位数',value.observed)
  if (value.id !== id || value.error || !value.account || !value.titles?.length)
    throw Error('核验未完成 · ' + (value.error || '未获取到有效岗位'))
  if (output) writeFileSync(output,JSON.stringify({deviceId,profile,name,...value}),{mode:0o600,flag:'wx'})
  console.log(profile, '核验通过，依据',value.kind === 'id' ? '平台编号' : '页头显示名', '岗位',value.titles.length)
  process.exit(0)
}
throw Error('本机核验超时')
