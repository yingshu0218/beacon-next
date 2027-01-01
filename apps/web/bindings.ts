import { taskAccounts } from '../../packages/core/accounts'
import { profileLabel, type Account, type Device, type Order, type State } from '../../packages/core/model'
import type { ProfileLink } from '../../packages/core/profile-check'

export const bindingLabels = {
  verified: '本机已核验',
  changed: '账号已变化',
  unavailable: '暂不可用',
  missing: '绑定待核验',
  removed: '设备已移除',
  replaced: '原绑定已失效',
}

export type Binding = {
  status: keyof typeof bindingLabels
  link?: ProfileLink
}

export const isLocal = (a: Account) => a.platform === '诚猎通' && a.account.startsWith('lp_')
export const bindingKey = (a: Account) => JSON.stringify([a.platform, a.deviceId, a.profile, a.account])
export const localAccount = (device: Device, link: ProfileLink): Account => ({
  platform: '诚猎通', deviceId: device.id, profile: link.profile, account: link.account,
})

// Never attribute another login's timestamps or job counts to the previous project binding.
// A legacy manual account can also be superseded by a local binding on its Profile.
export function bindingFor(devices: Device[], a: Account, fallbackDevice?: string): Binding | undefined {
  if (a.platform !== '诚猎通') return
  const device = devices.find(d => d.id === (a.deviceId || fallbackDevice))
  const link = device?.liepinProfiles?.find(row => row.profile === a.profile)
  if (!link && !isLocal(a)) return
  if (!device || !a.deviceId) return { status: device ? 'replaced' : 'removed' }
  if (!link) return { status: 'missing' }
  if (link.account !== a.account) return { status: 'replaced' }
  return { status: device.profiles.includes(a.profile) ? link.status : 'unavailable', link }
}

export function bindingBlocked(devices: Device[], a: Account, fallbackDevice?: string) {
  const binding = bindingFor(devices, a, fallbackDevice)
  return !!binding && binding.status !== 'verified'
}

export function accountLabel(devices: Device[], a: Account) {
  if (a.platform === '公开公告') return '招投标研判'
  if (!isLocal(a)) return a.account
  const d = devices.find(d => d.id === a.deviceId)
  return (d?.name || '设备已移除') + ' · ' + profileLabel(d, a.profile)
}

type OrderContext = Pick<State, 'projects' | 'tasks' | 'devices'>

export function orderBinding(s: OrderContext, o: Order) {
  const binding = bindingFor(s.devices, o.account, o.deviceId)
  if (!binding) return
  const project = s.projects.find(p => p.id === o.project.id)
  if (binding.status === 'verified' && !project?.accounts.some(a => bindingKey(a) === bindingKey(o.account)))
    return { status: 'replaced' as const }
  return binding
}

export function originalSelection(s: OrderContext, o: Order): string[] {
  const task = s.tasks.find(t => !t.archived && t.id === o.task.id && t.projectId === o.project.id && t.kind === o.task.kind)
  const project = s.projects.find(p => p.id === o.project.id)
  if (!task || !project || bindingBlocked(s.devices, o.account, o.deviceId)) return []
  try {
    return taskAccounts(project, task).some(a => bindingKey(a) === bindingKey(o.account)) ? [o.account.account] : []
  } catch {
    return []
  }
}
