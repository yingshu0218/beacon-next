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

// 仅用于工作台展示。任务名、回执原文和悬停提示也可能带有账号或单号。
export function displayText(text = '') {
  return text
    .replace(/[（(]?\bProfile\s*(?:\d+|X)\b[）)]?/gi, '')
    .replace(/\bID\b\s*[:：]?\s*[\w.…-]+|MS4w[\w.…-]*|\blp_[\w-]+/gi, '')
    .replace(/[a-f0-9]{20,}|[a-f0-9]{4,8}…[a-f0-9]{3,}/gi, '')
    .replace(/\b[a-f0-9]{8}(?:(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})?\b/gi, '')
    .replace(/^[\s·-]+|[\s·-]+$/g, '')
}

export function humanAccountName(devices: Device[], account: Account): string {
  if (account.platform === '公开公告') return '招投标研判'
  const { profile, deviceId } = account
  const device = (deviceId ? devices.find(d => d.id === deviceId) : undefined)
    ?? devices.find(d => d.profileNames?.[profile]?.trim())
  const name = displayText(device?.profileNames?.[profile])
  return name && name !== profile ? name : displayText(profile) || '未命名账号'
}

export function cleanTaskTitle(taskName: string, projectName?: string, accountDisplay?: string): string {
  let title = displayText(taskName).replace(/(?:\s*·\s*(?:每日|工作日|每天))+$/, '').trim()
  const prefixes = [projectName, accountDisplay].filter((p): p is string => !!p).sort((a, b) => b.length - a.length)
  while (title) {
    const prefix = prefixes.find(p => title.startsWith(p) && /^[\s·-]/.test(title.slice(p.length)))
    if (!prefix) break
    const rest = title.slice(prefix.length).replace(/^[\s·-]+/, '')
    if (!rest || /^(抖音|小红书|诚猎通|公开公告)$/.test(rest)) break
    title = rest
  }
  return title || '临时任务'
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
