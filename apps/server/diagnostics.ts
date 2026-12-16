import { z } from 'zod'
import { online, type Device, type State } from '../../packages/core/model.ts'
import {
  diagnosticErrors,
  diagnosticSteps,
  pendingCheck,
  publicInterval,
  type Diagnostic,
  type DiagnosticRequest,
} from '../../packages/core/diagnostics.ts'

const key = z.string().trim().min(1).max(120)
const base = { op: z.literal('diagnose'), id: key }
const request = z.discriminatedUnion('kind', [
  z.strictObject({ ...base, kind: z.literal('environment') }),
  z.strictObject({ ...base, kind: z.literal('browser'), profile: key }),
  z.strictObject({
    ...base,
    kind: z.literal('account'),
    projectId: key,
    platform: z.enum(['小红书', '抖音', '诚猎通']),
    profile: key.optional(),
  }),
])
export const feedback = z.strictObject({
  id: z.uuid(),
  passed: z.int().min(0).max(6),
  error: z.enum(Object.keys(diagnosticErrors) as [keyof typeof diagnosticErrors]).optional(),
})

function binding(s: State, device: Device, c: Pick<Diagnostic, 'projectId' | 'platform' | 'profile'>) {
  const matches = s.projects
    .find((p) => p.id === c.projectId)
    ?.accounts.filter((a) =>
      a.deviceId === device.id && a.platform === c.platform && (!c.profile || a.profile === c.profile),
    )
  return matches?.length === 1 ? matches[0] : undefined
}

function enqueue(d: Device, kind: Diagnostic['kind'], now: number, automatic: boolean) {
  const check: Diagnostic = {
    id: crypto.randomUUID(),
    kind,
    automatic,
    version: d.version,
    created: now,
    updated: now,
    deadline: now + 120000,
    status: 'queued',
    passed: 0,
  }
  d.diagnostics = [check, ...(d.diagnostics ?? [])].slice(0, 10)
  return check
}

export function diagnose(s: State, body: unknown, isPublic: boolean) {
  const input = request.parse(body)
  if (isPublic && input.kind === 'account') throw Error('公开测试站不允许核验平台账号')
  const d = s.devices.find((x) => x.id === input.id)
  if (!d || !online(d, s.now)) throw Error('设备离线，请先启动客户端')
  if (!d.canDiagnose) throw Error('请将设备更新到支持诊断的版本')
  if (d.paused) throw Error('请先恢复接单')
  const last = d.diagnostics?.[0]
  if (last && pendingCheck(last)) throw Error('已有检测正在进行')
  if (isPublic && d.diagnostics?.some((c) => !c.automatic && s.now - c.created < publicInterval))
    throw Error('公开测试站每台设备每分钟可检测一次')
  const account = input.kind === 'account' ? binding(s, d, input) : undefined
  const profile = input.kind === 'browser' ? input.profile : account?.profile
  if (input.kind !== 'environment' && (!profile || !d.profiles.includes(profile)))
    throw Error('请选择此设备上有效的 Profile 和绑定')
  const c = enqueue(d, input.kind, s.now, false)
  if (profile) c.profile = profile
  if (input.kind === 'account') {
    c.projectId = input.projectId
    c.platform = input.platform
  }
}

// 同一设备最多一项在途检测。只在空闲轮询领取，回执丢失时补发同一个 ID。
export function diagnosticPoll(
  s: State,
  d: Device,
  isPublic: boolean,
  changed: boolean,
  ready: boolean,
  receipt?: z.infer<typeof feedback>,
): DiagnosticRequest | undefined {
  let c = d.diagnostics?.[0]
  const account = c?.kind === 'account' ? binding(s, d, c) : undefined
  if (c && pendingCheck(c)) {
    const invalid =
      !d.canDiagnose ||
      changed ||
      c.version !== d.version ||
      (c.kind === 'account' && (isPublic || !account || account.profile !== c.profile))
    if (invalid || (d.paused && c.status === 'running'))
      Object.assign(c, { status: 'failed', error: invalid ? 'changed' : 'interrupted', updated: s.now })
    else if (c.status === 'running' && receipt?.id === c.id) {
      const count = diagnosticSteps[c.kind].length
      if (receipt.passed > count || receipt.passed < c.passed || (receipt.error && receipt.passed === count))
        throw Error('检测进度无效')
      if (c.passed !== receipt.passed || receipt.error) c.updated = s.now
      c.passed = receipt.passed
      if (receipt.error) {
        c.error = receipt.error
        c.status = 'failed'
      } else if (c.passed === count) c.status = 'done'
    }
  }
  if (changed && d.canDiagnose) c = enqueue(d, 'environment', s.now, true)
  if (!c || !pendingCheck(c) || d.paused) return
  if (c.status === 'queued') {
    if (!ready || s.orders.some((o) => o.deviceId === d.id && o.status === 'running')) return
    c.status = 'running'
    c.updated = s.now
  }
  return {
    id: c.id,
    kind: c.kind,
    version: c.version,
    profile: c.profile,
    platform: c.platform,
    expected: c.kind === 'account' ? account?.account : undefined,
    remaining: c.deadline - s.now,
  }
}
