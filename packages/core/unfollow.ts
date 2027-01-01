import { z } from 'zod'
import type { Order, State } from './model.ts'
import { isMutual } from './mutual.ts'

export const unfollowParams = z.strictObject({
  days: z.int().min(1).max(3650).default(14),
  protectedUsers: z.array(z.string().trim().regex(/^[\w-]{1,200}$/)).max(500).default([]),
})

export type UnfollowCandidate = { target: string; followId: string; followedAt: number }
export type UnfollowBatch = {
  before: number
  after?: number
  checked: { target: string; label: string }[]
}

export function unfollowCandidates(s: State, order: Order, now: number): UnfollowCandidate[] {
  const { days, protectedUsers } = unfollowParams.parse(order.task.params)
  const limits = order.policy?.limits
  const excluded = new Set([...protectedUsers, ...(limits?.denyTargets ?? []), order.account.account, 'self'])
  const sameAccount = (r: { account: string; platform: string }) =>
    r.account === order.account.account && r.platform === order.account.platform
  const operations = (s.operations ?? []).filter(sameAccount)
  const followed = new Set<string>()
  for (const op of operations) {
    if(op.intent.action==='follow' && op.status==='confirmed') {
      if(followed.has(op.intent.target)) excluded.add(op.intent.target)
      followed.add(op.intent.target)
    }
    if (op.intent.action === 'unfollow' && op.status !== 'notSubmitted' ||
        op.evidence.some(p => p.peerFollows) ||
        ['pending','unknown','submitted'].includes(op.status)) excluded.add(op.intent.target)
  }
  const rows = (s.mutualRecords ?? []).filter(sameAccount)
  const byTarget = new Map<string, typeof rows>()
  for (const row of rows) {
    const group = byTarget.get(row.userId) ?? []
    group.push(row)
    byTarget.set(row.userId, group)
  }
  const follows = new Map(operations.filter(op => op.intent.action === 'follow' && isMutual(op.kind))
    .map(op => [op.legacyRecord ?? op.id, op]))
  const candidates: UnfollowCandidate[] = []
  for (const [target, group] of byTarget) {
    if (group.length !== 1 || excluded.has(target) || !/^[\w-]{1,120}$/.test(target) ||
        limits?.targets && !limits.targets.includes(target)) continue
    const row = group[0]
    if (row.projectId !== order.project.id || row.follow !== 'confirmed' || !row.followAt ||
        row.firstReciprocalAt || ['yes','lost','invalid'].includes(row.reciprocal ?? '')) continue
    const follow = follows.get(row.id)
    if (!follow || follow.status !== 'confirmed' || follow.intent.target !== target ||
        follow.projectId !== row.projectId || follow.orderId !== row.orderId) continue
    // 首次未决后补证时，按首次确认时间起算。旧汇总、缺失时间和无有效回执的记录跳过。
    const accepted = follow.evidence.find(p => p.accepted === 'confirmed' && p.target === target &&
      p.account === row.account && p.relation === 'followed')
    if (!accepted || !accepted.at || !accepted.recorded || !follow.at) continue
    const followedAt = Math.max(row.followAt, follow.at, accepted.effectiveAt??accepted.at, accepted.recorded)
    if (now - followedAt > days * 86400000) candidates.push({ target, followId: follow.id, followedAt })
  }
  return candidates.sort((a, b) => a.followedAt - b.followedAt)
}

export function availableUnfollows(s: State, order: Order, now: number) {
  const snapshot = new Map(order.unfollowTargets?.map(r => [r.target, r.followId]))
  const checked = new Set(order.attempts.flatMap(a => a.unfollowBatch?.checked.map(r => r.target) ?? []))
  return unfollowCandidates(s, order, now).filter(r => snapshot.get(r.target) === r.followId && !checked.has(r.target))
}

export function summarizeUnfollows(s: State, order: Order) {
  const ops = (s.operations ?? []).filter(op => op.orderId === order.id && op.status !== 'notSubmitted')
  const batches = order.attempts.filter(a => a.unfollowBatch)
  const stats = order.stats
  stats.read = batches.reduce((sum, a) => sum + a.unfollowBatch!.checked.length, 0)
  stats.unfollowAttempts = ops.length
  stats.unfollowReadback = ops.filter(op => op.status === 'confirmed').length
  stats.unfollowed = 0
  stats.pendingQuota = ops.filter(op => op.status === 'unknown' || op.status === 'pending').length
  stats.unresolved = stats.pendingQuota
  stats.uncertain = Number(ops.some(op => op.status === 'pending'))
  for (const a of batches) {
    const batch = a.unfollowBatch!
    const submitted = ops.filter(op => op.attemptId === a.id)
    const confirmed = submitted.filter(op => op.status === 'confirmed').length
    // 总数只能说明净变化。按两种证据的较小值结算，差额保留在本轮，禁止按差额补点。
    const settled = batch.after === undefined ? 0 : Math.min(confirmed, Math.max(0, batch.before - batch.after))
    a.accepted = settled
    stats.unfollowed += settled
  }
  const current = order.attempts.at(-1)
  if (current?.manual) current.manual.total = order.write ? stats.unfollowed : stats.read
}
