import { checkPermit, envelope, type Permit, type ProfileReceipt } from '../../packages/core/profile-check.ts'
import type { Device } from '../../packages/core/model.ts'

// 仅留在进程内，公开的 State、日志、历史记录和普通诊断都拿不到核验授权与岗位清单。
type Request = { permit: Permit; expires: number; result?: ProfileReceipt; device: string }
export function profileChecks() {
  const pending = new Map<string, Request>()
  function prune() {
    for (const [id, check] of pending) if (check.expires <= Date.now()) pending.delete(id)
  }
  return {
    submit(input: unknown, origin: string, devices: Device[]) {
      prune()
      const permit = envelope.parse(input)
      const scope = checkPermit(permit, origin)
      const existing = pending.get(scope.id)
      if (existing) {
        if (existing.permit.signature !== permit.signature) throw Error('授权冲突')
        return existing.result ?? { pending: true }
      }
      const d = devices.find(row => row.id === scope.deviceId)
      if (!d || d.paused || Date.now() - d.lastSeen > 30000 || d.version !== scope.version ||
          (scope.op === 'beacon.xhs.session.v1' ? !d.canCheckXhs : !d.liepinProfiles) ||
          !d.profiles.includes(scope.profile) ||
          (d.profileNames?.[scope.profile] || '') !== scope.name) throw Error('设备或 Profile 已变化')
      if ([...pending.values()].some(q => !q.result && q.device === d.id)) throw Error('请先完成本机正在进行的核验')
      pending.set(scope.id, { permit, device: d.id, expires: scope.issued + 180000 })
      return { pending: true }
    },
    poll(d: Device, ready: boolean, result?: ProfileReceipt) {
      prune()
      if (result) {
        const entry = pending.get(result.id)
        if (entry && entry.device === d.id && !entry.result) entry.result = result
      }
      if (ready && !d.paused) return [...pending.values()].find(q => !q.result && q.device === d.id)?.permit
    },
  }
}
