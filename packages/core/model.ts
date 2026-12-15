/** 中台、桌面端、管理工具共享的协议。所有时间均为毫秒时间戳，业务日使用上海时区。 */
export const templates = {
  xhs_leads: {
    platform: '小红书',
    name: '小红书评论线索采集',
    steps: ['检查登录状态', '搜索关键词', '读取笔记评论', '筛选意向', '保存线索'],
  },
  xhs_mutual: {
    platform: '小红书',
    name: '小红书私信互关',
    steps: ['检查登录状态', '核对目标', '关注与私信', '核对回执'],
  },
  dy_leads: {
    platform: '抖音',
    name: '抖音评论线索采集',
    steps: ['检查登录状态', '搜索视频', '读取评论', '筛选意向', '保存线索'],
  },
  dy_mutual: {
    platform: '抖音',
    name: '抖音私信互关',
    steps: ['检查登录状态', '核对目标', '关注与私信', '核对回执'],
  },
  post: {
    platform: '诚猎通',
    name: '诚猎通岗位上架',
    steps: ['检查岗位资料', '填写职位', '核对表单', '确认上架'],
  },
  screen: {
    platform: '诚猎通',
    name: '每日简历筛选与开聊',
    steps: ['检查主动沟通额度', '筛选简历', '核对候选人', '确认开聊'],
  },
  chat: {
    platform: '诚猎通',
    name: '诚猎通聊天跟进',
    steps: ['检查登录状态', '读取未读会话', '核对会话', '确认回复'],
  },
} as const
export type Kind = keyof typeof templates
export type Platform = (typeof templates)[Kind]['platform']
export type Mode = 'script' | 'hybrid' | 'hermes' | 'workbuddy'
export type Status =
  | 'scheduled'
  | 'queued'
  | 'running'
  | 'paused'
  | 'waiting'
  | 'done'
  | 'failed'
  | 'stopped'
  | 'skipped'
export type Account = { platform: Platform; account: string; profile: string; deviceId?: string }
export type Project = {
  id: string
  name: string
  description: string
  audience: string
  keywords: string[]
  accounts: Account[]
}
export type Device = {
  id: string
  name: string
  os: string
  version: string
  lastSeen: number
  capacity: number
  paused: boolean
  group: string
  autoUpdate: boolean
  component: string
  env: Record<string, string>
  bots: string[]
  workbuddy?: 'desktop'
  profiles: string[]
}
export type NodeSpec = {
  type: 'run' | 'wait' | 'repeat' | 'if'
  label: string
  min?: number
  max?: number
  count?: number
  condition?: 'empty' | 'results'
  children?: NodeSpec[]
}
export type Task = {
  id: string
  projectId: string
  kind: Kind
  name: string
  mode: Mode
  bot: string
  limit: number
  params: Record<string, unknown>
  nodes: NodeSpec[]
  version: number
}
export type Plan = {
  id: string
  taskId: string
  deviceId: string
  group: string
  start: number
  minutes: number
  repeat: 'once' | 'daily' | 'weekdays'
  enabled: boolean
  conflict: 'queue' | 'skip'
  dependsOn?: string
  offline: boolean
  write: boolean
}
export type Log = { at: number; step: number; message: string }
export type Attempt = { id: string; start: number; end?: number; logs: Log[]; status: Status; deviceId: string }
export type Order = {
  id: string
  planId?: string
  task: Task
  project: Project
  account: Account
  deviceId: string
  group: string
  start: number
  minutes: number
  status: Status
  step: number
  message: string
  stats: Record<string, number>
  attempts: Attempt[]
  write: boolean
  offline: boolean
  component: string
  created: number
  deadline: number
  control?: 'pause' | 'stop'
  conflict: 'queue' | 'skip'
  dependsOn?: string
  documents?: Doc[]
}
export type Lead = {
  id: string
  projectId: string
  orderId: string
  platform: Platform
  commentId: string
  nickname: string
  text: string
  url: string
  keyword: string
  reason: string
  found: number
  sync: 'pending' | 'synced' | 'failed'
  context?: string
}
export type Doc = { id: string; projectId: string; title: string; body: string; version: number; updated: number }
export type Pending = { id: string; code: string; name: string; os: string; expires: number }
export type Asset = { name: string; platform: string; version: string; size: number; url: string; sha256: string }
export type Component = { version: string; published: number; files: string[]; active: boolean }
export type State = {
  projects: Project[]
  tasks: Task[]
  plans: Plan[]
  orders: Order[]
  devices: Device[]
  pending: Pending[]
  leads: Lead[]
  documents: Doc[]
  components: Component[]
  syncTarget: string
  now: number
}
export function emptyState(): State {
  return {
    projects: [],
    tasks: [],
    plans: [],
    orders: [],
    devices: [],
    pending: [],
    leads: [],
    documents: [],
    components: [],
    syncTarget: '',
    now: Date.now(),
  }
}
export const online = (d: Device, now = Date.now()) => now - d.lastSeen < 45000
export function hasExecutor(device: Device, task: Pick<Task, 'mode' | 'bot'>) {
  if (task.mode === 'script') return true
  if (task.mode === 'workbuddy') return !!device.workbuddy
  return device.bots.includes(task.bot)
}
