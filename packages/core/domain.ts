import { z } from 'zod'
import {
  templates,
  online,
  hasExecutor,
  type Device,
  type NodeSpec,
  type Order,
  type State,
  type Plan,
  type Lead,
} from './model.ts'

const id = () => crypto.randomUUID()
const key = z.string().trim().min(1).max(120)
const str = z.string().trim().max(200).default('')
const text = z.string().max(100000).default('')
const ident = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/)
const words = z.array(key).max(200).default([])
const platform = z.enum(['小红书', '抖音', '诚猎通'])
const projectSchema = z.object({
  id: str,
  name: key,
  description: text,
  audience: text,
  keywords: words,
  accounts: z
    .array(z.object({ platform, account: key, profile: key, deviceId: str }))
    .max(3)
    .default([]),
})
const node: z.ZodType<NodeSpec> = z.lazy(() =>
  z.object({
    label: key,
    type: z.enum(['run', 'wait', 'if', 'repeat']),
    min: z.int().min(0).max(86400).optional(),
    max: z.int().min(0).max(86400).optional(),
    count: z.int().min(1).max(50).optional(),
    condition: z.enum(['empty', 'results']).optional(),
    children: z.array(node).max(25).optional(),
  }),
)
const taskSchema = z.object({
  id: str,
  projectId: key,
  kind: z.enum(Object.keys(templates) as [keyof typeof templates]),
  name: key,
  mode: z.enum(['script', 'hybrid', 'hermes', 'workbuddy']).default('hybrid'),
  bot: ident.default('default'),
  limit: z.int().min(1).max(500).default(10),
  params: z.record(z.string(), z.unknown()).default({}),
  nodes: z
    .array(node)
    .max(25)
    .default([{ type: 'run', label: '运行业务流程' }]),
  version: z.int().optional(),
})
const scope = {
  taskId: key,
  deviceId: str,
  group: str,
  start: z
    .int()
    .positive()
    .default(() => Date.now()),
  minutes: z.int().positive().max(1440).default(60),
  conflict: z.enum(['queue', 'skip']).default('queue'),
  dependsOn: str,
  offline: z.boolean().default(false),
  write: z.boolean().default(false),
}
const planSchema = z.object({
  ...scope,
  id: str,
  repeat: z.enum(['once', 'daily', 'weekdays']).default('once'),
  enabled: z.boolean().default(true),
})
const deviceSchema = z.object({
  name: key.optional(),
  capacity: z.int().min(1).max(12).optional(),
  group: z.string().max(60).optional(),
  paused: z.boolean().optional(),
  autoUpdate: z.boolean().optional(),
  component: key.optional(),
})
const docSchema = z.object({ id: str, title: key, body: text, projectId: str, version: z.int().optional() })
export const dateKey = (time: number) => new Date(time + 8 * 3600_000).toISOString().slice(0, 10)
export const active = (o: Order) => ['running', 'queued', 'scheduled', 'paused'].includes(o.status)
function need<T>(v: T | undefined | null | false, reason: string): T {
  if (!v) throw Error(reason)
  return v as T
}
function find<T extends { id: string }>(items: T[], id: string) {
  return need(
    items.find((x) => x.id === id),
    '记录不存在或已过期',
  )
}
function put<T extends { id: string }>(items: T[], obj: T) {
  if (obj.id) Object.assign(find(items, obj.id), obj)
  else items.unshift({ ...obj, id: id() })
}
function cost(nodes: NodeSpec[], depth = 1): number {
  need(depth <= 3, '最多允许三层节点')
  return nodes.reduce((n, s) => {
    if (s.type === 'run' || s.type === 'wait') {
      need(!s.children?.length, '动作节点不能包含子步骤')
      if (s.type === 'wait') need((s.max ?? s.min ?? 0) >= (s.min ?? 0), '等待上限小于下限')
      return n + 1
    }
    need(s.children?.length, '组合节点需要子步骤')
    return n + cost(s.children!, depth + 1) * (s.type === 'repeat' ? s.count || 1 : 1)
  }, 0)
}
export function latest<T extends { id: string }>(rows: T[]) {
  const seen = new Set<string>()
  return rows.filter((d) => !seen.has(d.id) && !!seen.add(d.id))
}
function snapshot(s: State, p: Pick<Plan, keyof typeof scope>, now: number, planId?: string): Order {
  const task = find(s.tasks, p.taskId),
    project = find(s.projects, task.projectId)
  const channel = templates[task.kind].platform
  const account = need(
    project.accounts.find((a) => a.platform === channel),
    '请先绑定项目的' + channel + '账号与 Ego Profile',
  )
  need(!p.deviceId || !account.deviceId || account.deviceId === p.deviceId, '这个账号绑定在另一台电脑')
  const deviceId = account.deviceId || p.deviceId
  const device = deviceId ? find(s.devices, deviceId) : undefined
  if (device && p.group) need(device.group === p.group, '所选设备不属于指定分组')
  if (p.dependsOn) find(s.orders, p.dependsOn)
  const component = need(
    s.components.find((c) => c.active),
    '当前没有已发布的执行组件',
  ).version
  const version = device && !device.autoUpdate ? device.component || component : component
  if (task.mode === 'workbuddy')
    need(
      s.components.find((c) => c.version === version)?.files.includes('workbuddy-mcp.cjs'),
      '执行组件不支持 WorkBuddy，请切换到支持的版本',
    )
  const deadline = p.start + p.minutes * 60_000
  need(deadline > now, '执行窗口已经结束')
  need(!p.write || !task.kind.endsWith('leads'), '评论采集只允许读取')
  need(!p.offline || !!device, '离线任务需要指定设备')
  const documents = latest(s.documents).filter((d) => !d.projectId || d.projectId === project.id)
  return structuredClone({
    id: id(),
    task,
    project,
    account,
    planId,
    deviceId,
    group: p.group,
    start: p.start,
    minutes: p.minutes,
    deadline,
    conflict: p.conflict,
    dependsOn: p.dependsOn,
    component: version,
    status: p.start > now ? 'scheduled' : 'queued',
    step: 0,
    stats: {},
    attempts: [],
    write: p.write,
    offline: p.offline,
    created: now,
    message: '等待客户端领取',
    documents,
  })
}
export function command(s: State, body: unknown, now = Date.now()) {
  const input = z.looseObject({ op: key, id: str }).parse(body)
  const { op, id: ref } = input
  switch (op) {
    case 'project': {
      const project = projectSchema.parse(input.project)
      const platforms = new Set()
      for (const a of project.accounts) {
        need(!platforms.has(a.platform), '一个项目每个平台只能绑定一个账号')
        platforms.add(a.platform)
        if (a.deviceId) find(s.devices, a.deviceId)
        need(
          !s.projects.some(
            (x) =>
              x.id !== project.id && x.accounts.some((b) => b.platform === a.platform && b.account === a.account),
          ),
          '此账号已绑定其他项目',
        )
        need(
          !s.orders.some(
            (o) =>
              active(o) &&
              o.project.id !== project.id &&
              o.account.account === a.account &&
              o.account.platform === a.platform,
          ),
          '其他项目的执行单仍在使用此账号',
        )
      }
      put(s.projects, project)
      break
    }
    case 'task': {
      const t = taskSchema.parse(input.task)
      find(s.projects, t.projectId)
      need(
        cost(t.nodes) <= 200 && JSON.stringify(t.nodes).includes('"type":"run"'),
        '需包含运行业务节点，展开后不超过 200 步',
      )
      const prev = t.id ? find(s.tasks, t.id).version : 0
      if (prev && t.version !== undefined) need(t.version === prev, '任务已更新，请刷新后再保存')
      put(s.tasks, { ...t, version: prev + 1 })
      break
    }
    case 'run':
      s.orders.unshift(snapshot(s, z.object(scope).parse(input), now))
      break
    case 'plan': {
      const p = planSchema.parse(input.plan)
      if (p.enabled) snapshot(s, { ...p, start: p.repeat === 'once' ? p.start : Math.max(p.start, now) }, now)
      put(s.plans, p)
      break
    }
    case 'move': {
      const o = find(s.orders, ref)
      need(['scheduled', 'queued'].includes(o.status), '已领取，不能移动')
      const start = z.int().positive().parse(input.start)
      need(start + o.minutes * 60_000 > now, '这个时段已经结束')
      o.start = start
      o.deadline = start + o.minutes * 60_000
      o.status = start > now ? 'scheduled' : 'queued'
      break
    }
    case 'control': {
      const o = find(s.orders, ref),
        action = z.enum(['pause', 'resume', 'stop', 'retry']).parse(input.action)
      if (action === 'stop' || action === 'pause') {
        need(active(o), '该任务已结束')
        if (o.status === 'running') {
          o.control = action
          o.message = '已请求' + (action === 'pause' ? '暂停' : '停止') + '，等待客户端确认'
        } else {
          o.status = action === 'stop' ? 'stopped' : 'paused'
          o.message = action === 'stop' ? '已停止' : '已暂停'
        }
      } else {
        need(
          action === 'resume'
            ? o.status === 'paused'
            : ['waiting', 'failed', 'stopped', 'skipped'].includes(o.status),
          '当前状态不能执行这个操作',
        )
        if (o.write && o.attempts.length) need(o.stats.uncertain !== 1, '上次提交结果不明，请人工核对后另发新单')
        if (action === 'retry' || o.deadline <= now) {
          o.start = now
          o.deadline = now + o.minutes * 60_000
        }
        o.control = undefined
        o.status = o.start > now ? 'scheduled' : 'queued'
        o.message = '等待客户端领取'
      }
      break
    }
    case 'device': {
      const d = find(s.devices, ref),
        changes = deviceSchema.parse(input)
      if (changes.component)
        need(
          s.components.some((c) => c.version === changes.component),
          '组件版本不可用',
        )
      Object.assign(d, changes)
      if (changes.component && changes.autoUpdate === undefined) d.autoUpdate = false
      break
    }
    case 'doc': {
      const doc = docSchema.parse(input.doc)
      if (doc.projectId) find(s.projects, doc.projectId)
      const prev = doc.id ? find(s.documents, doc.id).version : 0
      s.documents.unshift({ ...doc, id: doc.id || id(), version: prev + 1, updated: now })
      break
    }
    case 'component': {
      need(
        s.components.some((c) => c.version === input.version),
        '找不到已签名的版本',
      )
      for (const c of s.components) c.active = c.version === input.version
      break
    }
    default:
      throw Error('未知操作')
  }
  tick(s, now)
}
export function tick(s: State, now = Date.now()) {
  s.now = now
  s.pending = s.pending.filter((p) => p.expires > now)
  for (const p of s.plans.filter((p) => p.enabled)) {
    const day = dateKey(now)
    const weekday = new Date(day).getUTCDay()
    if (p.repeat === 'weekdays' && [0, 6].includes(weekday)) continue
    const start =
      p.repeat === 'once' ? p.start : Date.parse(day + 'T00:00:00+08:00') + ((p.start + 8 * 3600_000) % 86400_000)
    if (
      start < p.start ||
      start + p.minutes * 60000 <= now ||
      s.orders.some(
        (o) =>
          o.planId === p.id && (p.repeat === 'once' || dateKey(o.created) === day || dateKey(o.start) === day),
      )
    )
      continue
    try {
      s.orders.unshift(snapshot(s, { ...p, start }, now, p.id))
    } catch {
      p.enabled = false
    }
  }
  for (const o of s.orders) {
    if (o.status === 'running' && now >= o.deadline && !o.control) {
      o.control = 'stop'
      o.message = '执行窗口已结束，等待设备确认'
    }
    if (['scheduled', 'queued'].includes(o.status) && now >= o.deadline) {
      o.status = 'skipped'
      o.message = '超出执行窗口'
    }
    if (o.status === 'scheduled' && o.start <= now) o.status = 'queued'
  }
}
function eligible(o: Order, d: Device, all: Order[], now: number) {
  if (!online(d, now) || d.paused || (o.deviceId && o.deviceId !== d.id) || (o.group && o.group !== d.group))
    return false
  if (d.profiles.length && !d.profiles.includes(o.account.profile)) return false
  if (!hasExecutor(d, o.task)) return false
  const inUse = all.filter((a) => a.status === 'running' && a.start < o.deadline && a.deadline > o.start)
  if (
    inUse.some(
      (a) =>
        a.account.platform === o.account.platform &&
        (a.account.account === o.account.account ||
          (a.deviceId === d.id && a.account.profile === o.account.profile)),
    )
  )
    return false
  return inUse.filter((a) => a.deviceId === d.id).length < d.capacity
}
export function claim(s: State, deviceId: string, now = Date.now()) {
  const device = find(s.devices, deviceId)
  tick(s, now)
  for (const o of s.orders
    .slice()
    .reverse()
    .sort((a, b) => a.start - b.start)) {
    if (o.status !== 'queued' && !(o.status === 'scheduled' && o.offline && o.start <= now + 86400_000)) continue
    if (o.dependsOn && find(s.orders, o.dependsOn).status !== 'done') continue
    if (!eligible(o, device, s.orders, now)) {
      if (o.conflict === 'skip' && o.start <= now && !s.devices.some((d) => eligible(o, d, s.orders, now))) {
        o.status = 'skipped'
        o.message = '执行资源冲突'
      }
      continue
    }
    o.status = 'running'
    o.deviceId = deviceId
    o.message = o.start > now ? '已下发，等待离线窗口' : '客户端已领取'
    o.attempts.push({ id: id(), start: now, logs: [], status: 'running', deviceId })
    return o
  }
}
const leadSchema = z.object({
  commentId: z.string().trim().min(1).max(300),
  text: z.string().trim().min(1).max(4000),
  nickname: str,
  url: z.url({ protocol: /^https$/ }).max(2048),
  keyword: str,
  reason: str,
  context: z.string().max(500).optional(),
})
export const eventSchema = z.object({
  id: ident,
  attempt: ident,
  seq: z.int().positive(),
  step: z.int().min(0).max(30),
  message: z.string().max(600),
  status: z.enum(['running', 'done', 'paused', 'stopped', 'failed', 'waiting']),
  stats: z.record(z.string().regex(/^[a-zA-Z]\w{0,25}$/), z.int().nonnegative()).default({}),
  leads: z.array(leadSchema).max(100).default([]),
})
export type Report = z.infer<typeof eventSchema>
export function report(s: State, deviceId: string, data: unknown, now = Date.now()) {
  const r = eventSchema.parse(data),
    o = find(s.orders, r.id),
    a = find(o.attempts, r.attempt)
  need(a.deviceId === deviceId, '无权回传')
  if (r.seq <= a.logs.length) return
  need(
    a === o.attempts.at(-1) && a.status === 'running' && r.seq === a.logs.length + 1,
    '批次已结束或回传顺序不正确',
  )
  need(!r.leads.length || o.task.kind.endsWith('leads'), '此模板不接受线索')
  for (const row of r.leads) {
    const host = new URL(row.url).hostname,
      domain = o.account.platform === '小红书' ? 'xiaohongshu.com' : 'douyin.com'
    need(host === domain || host.endsWith('.' + domain), '来源链接与平台不符')
    if (
      s.leads.some(
        (l) => l.projectId === o.project.id && l.platform === o.account.platform && l.commentId === row.commentId,
      )
    ) {
      o.stats.duplicates = (o.stats.duplicates || 0) + 1
      continue
    }
    const lead: Lead = {
      ...row,
      id: id(),
      projectId: o.project.id,
      platform: o.account.platform,
      orderId: o.id,
      found: now,
      sync: 'pending',
    }
    s.leads.unshift(lead)
    o.stats.leads = (o.stats.leads || 0) + 1
  }
  for (const [k, v] of Object.entries(r.stats)) if (!['leads', 'duplicates'].includes(k)) o.stats[k] = v
  a.logs.push({ at: now, step: r.step, message: r.message })
  o.step = r.step
  o.message = r.message
  if (r.status !== 'running') {
    a.end = now
    o.status = a.status = r.status
    o.control = undefined
  }
}
