import { z } from 'zod'
import type { Order, State } from './model.ts'

export const isMutual = (kind: string) => kind === 'xhs_mutual' || kind === 'dy_mutual'
// 旧任务显式授权少于现行目标时，不得静默扩大范围。保存、迁移和下发使用相同检查。
export function mutualParams(params: Record<string,unknown>, limit:number) {
  const {followLimit,messageLimit,perNoteLimit: _unused,...current}=params
  for (const cap of [followLimit,messageLimit]) {
    if (cap!==undefined && (!Number.isSafeInteger(Number(cap)) || Number(cap)<limit))
      throw Error('原关注或私信授权无效或低于任务指标，须先核对限额')
  }
  return current
}

export const mutualReceipt = z.strictObject({
  userId: z.string().regex(/^[a-zA-Z0-9_-]{1,200}$/),
  nickname: z.string().max(200),
  profile: z.string().max(1000).optional(),
  region: z.string().max(100).optional(),
  source: z.enum(['用户搜索', '指定名单', '作品作者', '作品评论']),
  keyword: z.string().max(120),
  noteId: z.string().max(128).optional(),
  reason: z.string().max(400),
  action: z.enum(['follow', 'message']),
  result: z.enum(['pending', 'confirmed', 'failed', 'unknown', 'skipped', 'requested']),
  detail: z.string().max(240),
  text: z.string().max(300).optional(),
  messageId: z.string().max(256).optional(),
  at: z.int().positive(),
})
export type MutualReceipt = z.infer<typeof mutualReceipt>
export type MutualRecord = Omit<MutualReceipt, 'action' | 'result' | 'detail'> & {
  id: string; projectId: string; taskId: string; taskName: string; orderId: string; attemptId: string
  account: string; platform: string
  follow: MutualReceipt['result']; followDetail: string; followAt: number
  message?: MutualReceipt['result']; messageDetail?: string; messageAt?: number
  reciprocal?: 'pending' | 'yes' | 'no' | 'lost' | 'unknown' | 'invalid'
  firstReciprocalAt?: number; checkedAt?: number
}

export function mutualHistory(s: State, o: Order) {
  const follow = new Set<string>(), message = new Set<string>()
  for (const c of s.contacts)
    if (c.platform === o.account.platform && c.account === o.account.account && c.channel === 'dm') {
      message.add(c.userId)
      if (c.platform === '小红书' && s.orders.some(t => t.id === c.orderId && t.task.kind === 'xhs_mutual')) follow.add(c.userId)
    }
  for (const r of s.mutualRecords ?? []) {
    if (r.platform !== o.account.platform || r.account !== o.account.account) continue
    follow.add(r.userId)
    if (r.message && ['confirmed','unknown','pending','failed'].includes(r.message)) message.add(r.userId)
  }
  return { follow: [...follow], message: [...message], receipts:s.legacyMutualReceipts?.[o.account.platform+'|'+o.account.account] }
}

export function acceptMutual(s: State, o: Order, attempt: string, r: MutualReceipt, stats: Record<string, number>) {
  if (!o.write || !isMutual(o.task.kind) || r.userId === o.account.account) throw Error('互关回执与任务不符')
  if (r.result === 'requested' && (o.task.kind !== 'dy_mutual' || r.action !== 'follow' || stats.uncertain !== 0))
    throw Error('仅抖音互关可回传已核实的关注申请')
  const rows = s.mutualRecords ??= []
  const id = attempt + '-' + r.userId
  const row = rows.find(x => x.id === id)
  const { action, result, detail, at, ...profile } = r
  const inc = Number(result === 'confirmed')
  if (action === 'follow') {
    if (stats.followed !== (o.stats.followed || 0) + inc || stats.followed > o.task.limit ||
      result === 'skipped' || (result === 'pending' ? row : row?.follow !== 'pending')) throw Error('关注回执顺序或数量不符')
    if (!row) {
      rows.unshift({ ...profile, id, projectId: o.project.id, taskId: o.task.id, taskName: o.task.name,
        orderId: o.id, attemptId: attempt, account: o.account.account, platform: o.account.platform,
        follow: result, followDetail: detail, followAt: at, at, reciprocal: 'pending' })
    } else Object.assign(row, { follow: result, followAt: at, followDetail: detail })
  } else {
    if (!row || row.follow !== 'confirmed' || stats.sent !== (o.stats.sent || 0) + inc ||
        (result === 'pending' || result === 'skipped' ? !!row.message : row.message !== 'pending'))
      throw Error('私信回执顺序或数量不符')
    Object.assign(row, { message: result, messageDetail: detail, messageAt: at, text: r.text, messageId: r.messageId })
  }
}
