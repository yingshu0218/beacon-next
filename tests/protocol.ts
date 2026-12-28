import type { State, Order } from '../packages/core/model.ts'
import { manualClaim, report } from '../packages/core/domain.ts'

export function receive(s: State, o: Order, now: number) {
  const ref = { id: o.id, attempt: o.attempts.at(-1)!.id }
  const binding = { ...ref, owner: 'b'.repeat(64) }
  const deviceId = o.attempts.at(-1)!.deviceId
  report(s, deviceId, { ...ref, seq: 1, status: 'waiting', step: 0, message: '已收件' }, now)
  manualClaim(s, deviceId, { ...binding, agent: 'DSH' }, now)
  return binding
}
