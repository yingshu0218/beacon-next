import { verify } from 'node:crypto'
import { z } from 'zod'
import { publicKey } from './trust.ts'

const label = z.string().trim().min(1).max(120)
export const linkSchema = z.strictObject({
  profile: label, account: z.string().regex(/^lp_[a-f0-9]{32}$/),
  checkedAt: z.int().nonnegative(), jobs: z.int().min(0).max(500),
  status: z.enum(['verified', 'changed', 'unavailable']),
})
export type ProfileLink = z.infer<typeof linkSchema>
export const envelope = z.strictObject({
  payload: z.string().max(1400), signature: z.string().length(88),
})
export type Permit = z.infer<typeof envelope>
const scope = z.strictObject({
  op: z.enum(['beacon.liepin.profile.v1','beacon.xhs.session.v1']), id: z.uuid(),
  origin: z.string().max(200), deviceId: z.uuid(), version: label, profile: label, name: z.string().max(120),
  issued: z.int().positive(),
})
export function checkPermit(input: unknown, origin: string, now = Date.now()) {
  const permit = envelope.parse(input)
  if (!verify(null, Buffer.from(permit.payload), publicKey, Buffer.from(permit.signature, 'base64')))
    throw Error('核验授权签名错误')
  const value = scope.parse(JSON.parse(permit.payload))
  if (origin !== value.origin || value.issued > now + 30_000 || value.issued + 180_000 <= now)
    throw Error('核验授权已过期或站点不符')
  return value
}

export const receipt = z.strictObject({
  id: z.uuid(),
  loggedIn: z.literal(true).optional(),
  error: z.enum(['busy','profile','login','identity','changed','duplicate','menu','incomplete','close','browser','expired']).optional(),
  // 仅授权持有人可取回。账号身份、候选人信息、页面原文均不在协议内。
  titles: z.array(label).max(500).optional(),
  markers: z.array(z.string().regex(/^[a-zA-Z_-]{3,36}$/)).max(24).optional(),
  counts: z.array(z.int().nonnegative()).length(4).optional(),
  observed: z.int().nonnegative().optional(),
  kind: z.enum(['id','name']).optional(),
  account: linkSchema.shape.account.optional(),
})
export type ProfileReceipt = z.infer<typeof receipt>
