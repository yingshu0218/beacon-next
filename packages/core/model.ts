import type { ProfileLink } from './profile-check.ts'
import type { Diagnostic } from './diagnostics.ts'
import type { Contact } from './contacts.ts'
import type { Notice, TenderLead } from './tenders.ts'
import type { Runbook, RunbookContent, RunbookRef } from './runbook.ts'
/** 中台、桌面端、管理工具共享的协议。所有时间均为毫秒时间戳，业务日使用上海时区。 */
export const templates = {
  xhs_leads: {
    platform: '小红书',
    name: '小红书评论区留言获客 v2.0',
    steps: ['核对账号', '搜索目标笔记', '读取评论', '判断意向并生成回复', '核验回复数量'],
  },
  xhs_comment_dm: {
    platform: '小红书',
    name: '小红书评论区私信获客 v2.0',
    steps: ['核对账号', '搜索目标笔记', '读取评论', '判断意向并核实新增关注', '生成首信并核验回执'],
  },
  xhs_unfollow: {
    platform: '小红书',
    name: '小红书取消关注 v2.0',
    steps: ['核对账号和关注总数', '核实到期用户', '取消单向关注', '逐人回读', '核对关注总数'],
  },
  xhs_mutual: {
    platform: '小红书',
    name: '小红书私信互关 v2.0',
    steps: ['核对账号', '搜索目标用户', '核实主页与近期笔记', '笔记评论区回退', '关注并私信邀请互关'],
  },
  dy_leads: {
    platform: '抖音',
    name: '抖音评论线索采集',
    steps: ['检查登录状态', '搜索视频', '读取评论', '筛选意向', '保存线索'],
  },
  dy_comment: {
    platform: '抖音',
    name: '抖音评论区获客 v2.0',
    steps: ['核对账号与授权', '搜索作品', '读取评论', '结合项目与评论生成回复', '核验定向回复'],
  },
  dy_comment_dm: {
    platform: '抖音',
    name: '抖音评论区私信获客 v2.0',
    steps: ['核对账号与授权', '搜索作品', '读取评论', '判断意向并生成私信', '核验私信'],
  },
  dy_unfollow: {
    platform: '抖音',
    name: '抖音取消关注 v2.0',
    steps: ['核对账号和关注总数', '核实到期用户', '取消单向关注', '逐人回读', '核对关注总数'],
  },
  dy_inbox: {
    platform: '抖音',
    name: '抖音私信与评论回复巡检',
    steps: ['核对登录账号', '读取私信列表', '读取互动消息中的评论回复'],
  },
  dy_mutual: {
    platform: '抖音',
    name: '抖音私信互关 v2.0',
    steps: ['核对账号', '搜索用户', '核实主页与作品', '综合页评论区回退', '关注并私信邀请互关'],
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
  tender_research: {
    platform: '公开公告',
    name: '招投标线索收集',
    steps: ['搜索公开公告', '读取匹配公告', '核实采购方与中标方', '回传项目线索'],
  },
} as const
export const compatibleNodes = (nodes: unknown[]) => nodes.length === 0 || (nodes.length === 1 &&
  !!nodes[0] && typeof nodes[0] === 'object' && 'type' in nodes[0] && nodes[0].type === 'run' &&
  Object.keys(nodes[0]).every(k => k === 'type' || k === 'label'))
export type Kind = keyof typeof templates
export const writes = {
  dy_unfollow: ['unfollow'], xhs_unfollow: ['unfollow'],
  dy_mutual: ['follow','message'], xhs_mutual: ['follow','message'],
  dy_comment: ['comment'], xhs_leads: ['comment'],
  dy_comment_dm: ['message'], xhs_comment_dm: ['follow','message'],
  dy_leads: [], dy_inbox: [], tender_research: [],
  screen: ['greet','followUp'], chat: ['send'], post: ['publish','company'],
} as const satisfies Record<Kind,readonly string[]>
export const requiresWrite = (kind:Kind) => writes[kind]?.length !== 0
export const missingWrite = (o:Pick<Order,'task'|'write'>) => requiresWrite(o.task.kind) && o.write !== true
export const openOperation = (op:Pick<import('./operations.ts').Operation,'status'>) =>
  ['pending','unknown','submitted'].includes(op.status)
export const isSocialTask=(kind?:Kind)=>!!kind && (kind.startsWith('dy_') || kind.startsWith('xhs_')) && Object.hasOwn(templates,kind)
// 小红书两个评论渠道共用异常取证和分步计时。
export const monitoredKind=(kind:Kind)=>Object.hasOwn(templates,kind) && kind!=='dy_comment_dm'
export const isUnfollow = (kind?: Kind) => kind === 'dy_unfollow' || kind === 'xhs_unfollow'
export const isXhsCommentTask = (kind?: Kind) =>
  kind === 'xhs_leads' || kind === 'xhs_comment_dm'
export const defaultTaskLimit = (kind: Kind) => kind==='dy_inbox' ? 1 : isXhsCommentTask(kind) ? 100 : 10
export const usesXhsFlow = (kind?: Kind) => isXhsCommentTask(kind) || kind === 'xhs_mutual'
export const isDyCommentTask = (kind?: Kind) => kind === 'dy_comment' || kind === 'dy_comment_dm'
export const isCommentOutreach = (kind?: Kind) => kind === 'xhs_comment_dm' || kind === 'dy_comment_dm'
// 在原作品核对并处理，不暂存待联系对象。
export const handlesOnWork = (kind?: Kind) => isDyCommentTask(kind) || isXhsCommentTask(kind)
// 历史回执中小红书互关曾与评论私信共用渠道。
export const isLegacyDm = (kind?: Kind) => isCommentOutreach(kind) || kind === 'xhs_mutual'
export const isCommentTask = (kind?: Kind) => isXhsCommentTask(kind) || isDyCommentTask(kind)
export const replyPool = (project: Pick<Project,'dyReplies'|'xhsReplies'>, kind: Kind) =>
  (kind === 'dy_comment' ? project.dyReplies : kind === 'xhs_leads' ? project.xhsReplies : undefined) ?? []
export const dyPerWorkDefault = 3
export const dyDmPerWorkDefault = 10
export const dyChannelNames = {
  comment:'仅留言', dm:'仅私信', comment_dm:'先留言后私信', dm_comment:'先私信后留言',
} as const
export type DyChannels=keyof typeof dyChannelNames
export function dyChannels(t:Pick<Task,'kind'|'params'>):DyChannels {
  if(t.kind==='dy_comment_dm') return 'dm'
  const mode=t.params.dyChannels
  return typeof mode==='string' && Object.hasOwn(dyChannelNames,mode)?mode as DyChannels:'comment'
}
export function dyChoices(t:Pick<Task,'kind'|'params'>) {
  const mode=dyChannels(t)
  return (Object.keys(dyChannelNames) as DyChannels[]).filter(k=>mode.includes('_') || mode===k)
}
// 一个业务模板，按所选顺序生成独立的渠道快照。执行器只获得当前渠道的正文参考和额度。
export function dyStages(t:Task,mode:DyChannels=dyChannels(t)):Task[] {
  if(!isDyCommentTask(t.kind)) return [t]
  if(!dyChoices(t).includes(mode)) throw Error('执行范围超出任务已配置的抖音渠道')
  const {dyChannels:_,dmLimit,dmPerNoteLimit,replyHint,message,perNoteLimit,...shared}=t.params
  return mode.split('_').map((channel):Task=>{
    const dm=channel==='dm',legacy=t.kind==='dy_comment_dm'
    const limit=dm && !legacy?Number(dmLimit??(mode==='dm'?t.limit:10)):t.limit
    const cap=Number(dm?(legacy?perNoteLimit:dmPerNoteLimit)??dyDmPerWorkDefault:perNoteLimit??dyPerWorkDefault)
    return {...t,kind:dm?'dy_comment_dm':'dy_comment',limit,
      params:{...shared,perNoteLimit:cap,...((dm?message:replyHint)?{message:dm?message:replyHint}:{})}}
  })
}
export function dySummary(t:Task,mode=dyChannels(t)) {
  return dyStages(t,mode).map(stage=>(stage.kind==='dy_comment'?'留言':'私信')+' '+stage.limit+' 人，单作品 '+stage.params.perNoteLimit+' 人').join(' → ')
}
export type Platform = (typeof templates)[Kind]['platform']
export type Mode = 'script' | 'hybrid' | 'hermes' | 'workbuddy' | 'folder' | 'dsh' | 'external'
export const externalTender = (task?: Pick<Task, 'kind' | 'mode'>) =>
  task?.kind === 'tender_research' && task.mode === 'external'
// 只传递模型标识。路由、凭据和命令行参数都由本机决定。
export const dshModelPattern = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}\/[a-zA-Z0-9][a-zA-Z0-9._:-]*(?:\/[a-zA-Z0-9][a-zA-Z0-9._:-]*)*$/
export function validDshModel(value: string) {
  return value.length <= 200 && dshModelPattern.test(value) && !Object.hasOwn(Object.prototype, value.split('/')[0])
}
export type Status =
  | 'partial' | 'expired' | 'review' | 'recovering'
  | 'scheduled'
  | 'queued'
  | 'running'
  | 'paused'
  | 'waiting'
  | 'done'
  | 'failed'
  | 'stopped'
  | 'skipped'
export type Account = {
  platform: Platform
  account: string
  profile: string
  deviceId?: string
  companies?: Record<string, string>
}
// 平台由模板确定，标识取自绑定的 account。设备和 Profile 可以变更，不用作账号主键。
export type AccountSelection = 'all' | string[]
export const projectPurposes = {
  acquisition: '获客',
  research: '信息检索',
  talent: '人才沟通',
  other: '其他',
} as const
export type Project = {
  id: string
  purpose?: keyof typeof projectPurposes
  name: string
  description: string
  audience: string
  keywords: string[]
  // 旧项目保留搜索默认值，新条件保存在各自任务的 params 中。
  tenderProvince?: string
  tenderIndustry?: string
  xhsReplies?: string[]
  dyReplies?: string[]
  xhsKeywords?: string[]
  accounts: Account[]
}
export type Device = {
  profileProbe?: 'ok'|'empty'|'timeout'|'unavailable'|'invalid'
  profileSample?:string
  profileSampleAt?:number
  lastTaskAt?:number
  profileMisses?:{profile:string;samples:string[]}[]
  taskProtocol?: 2
  id: string
  name: string
  os: string
  version: string
  lastSeen: number
  canDiagnose?: boolean
  canCheckXhs?: boolean
  canWorkspace?: boolean
  canDeliver?: boolean
  folderAgent?: boolean
  dshAgent?: boolean
  windowsTest?: boolean
  dshModels?: string[]
  dshDefault?: string
  /** 最高支持的统一执行规范 schemaVersion；旧版未上报按 1 处理。 */
  runbookSchema?: number
  tenderAccess?: { model: string; projects: string[] }
  canReportTenders?: boolean
  canReportUnlimitedTenders?: boolean
  canReportTenderStages?: boolean
  diagnostics?: Diagnostic[]
  paused: boolean
  group: string
  autoUpdate: boolean
  component: string
  env: Record<string, string>
  bots: string[]
  workbuddy?: 'desktop'
  profiles: string[]
  profileNames?: Record<string, string>
  liepinProfiles?: ProfileLink[]
}

// 名称可重复、可修改。绑定和执行始终使用同一设备中的 Profile ID。
export function profileLabel(device: Pick<Device, 'profileNames'> | undefined, id: string) {
  const name = device?.profileNames?.[id]
  return typeof name === 'string' && name && name !== id ? name + '（' + id + '）' : id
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
export type DailyChannel = 'primary' | 'comment' | 'dm'
export type DailyAccountTarget = { account: string; channel: DailyChannel; target: number }
export type TaskDaily = {
  enabled: boolean
  schedule: 'daily' | 'weekdays'
  accountTargets: DailyAccountTarget[]
}
export type DailyGoal = DailyAccountTarget & {
  id: string
  day: string
  projectId: string
  taskId: string
  canonicalTaskId: string
  taskVersion: number
  kind: Kind
  platform: Platform
  created: number
  updated: number
  revision: number
  /** 仅用于识别确认期间的余量变化，授权始终重新汇总执行单。 */
  allocatableAtRevision?: number
}
export type Task = {
  daily?: TaskDaily
  archived?: boolean
  archivedAt?: number
  canonicalTaskId?: string
  migrationHold?:string
  policyIds?: string[]
  workDir?: string
  autoWorkDir?: string
  id: string
  projectId: string
  kind: Kind
  /** 可选：指定本任务固定引用哪本已发布的「操作手册」。缺省时领取取最新 published。 */
  runbookId?: string
  accountIds?: AccountSelection
  name: string
  mode: Mode
  bot: string
  dshModel?: string
  /** 单账号单批上限，日指标独立保存在 daily。 */
  limit: number
  params: Record<string, unknown>
  nodes: NodeSpec[]
  version: number
}
export type Plan = {
  dyChannels?:DyChannels
  dyGenerated?:true
  migrationHold?:string
  id: string
  taskId: string
  accountIds?: AccountSelection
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
export const manualLabels = {
  claimed: '已领取 · 待开始', running: '执行中', blocked: '等待处理', ready: '待提交报告',
  done: '本轮完成', finished: '主动结束', failed: '异常中断', paused: '已暂停', stopped: '已停止',
} as const
export type ManualPhase = keyof typeof manualLabels
export const agentNames = ['DSH', 'Codex', 'Sol', 'Hermes', 'WorkBuddy', 'Agent'] as const
export type AgentName = typeof agentNames[number]
export type ManualRound = {
  owner: string; claimed: number; updated: number; phase: ManualPhase
  agent?: AgentName; number?: number; started?: number
  base?: number; total?: number; nextAttempt?: string
}
export type ActionIssue = {
  op: string
  code: string
  detail: string
  noteId?: string
  commentId?: string
}
export type Log = { at: number; step: number; message: string; phase?: ManualPhase; issue?: ActionIssue }
export type Attempt = {
  unfollowBatch?: import('./unfollow.ts').UnfollowBatch
  policyHash?: string
  model?: string
  skillVersion?: string
  egoVersion?: string
  /** V2 业务回传序列不依赖日志数量。重传只接受相同内容。 */
  receipts?: string[]
  accepted?: number
  executorVersion?: string
  id: string; start: number; end?: number; logs: Log[]; status: Status; deviceId: string; deliveryOnly?: boolean
  manual?: ManualRound
  readKeys?: string[]
  /** 每轮仅保留按单加盐的评论和来源摘要。按笔记合并阅读，不存未联系者的原文。 */
  xhsReads?: Record<string,Record<string,string>>
  identityReview?: boolean
  faults?: Partial<Record<'recipient'|'chat'|'editor'|'control'|'receipt'|'reply',string[]>>
  summary?: string
  unavailable?: string[]
  /** 领取时固定下来的操作手册版本与 sha256；后续发布新版不影响本轮。 */
  runbook?: RunbookRef
}
export type Order = {
  dailyLimited?: true
  dailyKind?: 'initial'|'supplement'
  /** 仅供中台追溯本次核额时已过窗、仍保留对象保护的原单。 */
  dailyHistory?: {orderId:string;unknown:number;invitations:number}[]
  dailyGoalId?: string
  dailyChannel?: DailyChannel
  businessDay?: string
  stopReason?: string
  unfollowTargets?: import('./unfollow.ts').UnfollowCandidate[]
  dyStage?:{mode:DyChannels;index:number;completed?:boolean}
  dyContacted?:string[]
  dyReads?:Record<string,{keyword:string;title:string;at:number;comments:number;hint?:string;unloaded?:boolean}>
  dyExclusions?:Record<string,Partial<Record<'history'|'irrelevant'|'weak'|'promotion'|'chat'|'technical'|'remaining',number>>>
  dySearches?:{keyword:string;at:number;results:number;fresh:number}[]
  dyGenerated?:true
  policy?: import('./policy.ts').PolicySnapshot
  protocol?: 2
  /** 切换前已核实的累计数量，只初始化一次。后续仅从操作事实累计。 */
  carried?: Record<string, number>
  hold?: string
  windowClosed?: boolean
  failures?: { home: number; author: number }
  followRollbacks?: { consecutive:number; total:number; divergent:number; ended?:true }
  candidates?: {target:string;noteId?:string;commentId?:string;reason:string;source?:string;keyword?:string}[]
  surveys?: Record<string,{state:string;reason:string;comments:number;at:number}>
  coverage?: string
  inbox?: {at:number; rows:{name:string; preview:string; time:string; unread:boolean|null; badge?:string}[]}
  replyNotices?: {at:number; rows:{name:string; preview:string; meta:string}[]}
  workDir?: string
  id: string
  planId?: string
  batchId?: string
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
  /** 领取响应里带出的操作手册引用与内容快照（runbookContent 仅随响应下发，不落库）。 */
  runbook?: RunbookRef
  runbookContent?: RunbookContent
  documents?: Doc[]
  // 领取时读取项目历史，只发给本次领取的客户端。
  mutualHistory?: { follow: string[]; message: string[]; receipts?: string[] }
  /** 历史累计自动续领次数，永不因业务进展清零。 */
  recoveries?: number
  /** 双平台互关自上次本轮确认新增成果后的自动续领次数。旧单未记录时沿用累计值。 */
  recoveryStreak?: number
  recoverUntil?: number
  processedNotes?: string[]
  dyWorkProgress?: Record<string,{state?:string;comments:number;confirmed:number;pending:number;locked?:boolean}>
  dyAnswered?: Record<string, string[]>
  /** 抖音评论区私信按平台用户 ID 跨作品去重。 */
  dyDmAnswered?: string[]
  dyPending?: string
  xhsAnswered?: string[]
  xhsProtections?: string[]
  xhsSearches?:Order['dySearches']
  xhsReadNotes?:Order['dyReads']
  xhsExclusions?:Record<string,NonNullable<Order['dyExclusions']>[string] & {noEntry?:number;identity?:number;excluded?:number;eligible?:number}>
  xhsGreetings?:{remaining:number;held:number;confirmed:number;platform:boolean}
  tenderNotices?: Notice[]
  tenderProcessed?: string[]
}
export type Lead = {
  tags?:string[]
  dateText?:string
  parentText?:string
  userId?:string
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
// 与执行中心的业务进度一致。累计值只取核验回执，不相加各轮的累计快照。
export const recoveryLimit = (o: Pick<Order,'policy'>) => o.policy?.limits.maxRecoveries ?? 3
export function recoveryCount(o:Pick<Order,'task'|'recoveries'|'recoveryStreak'>) {
  const total=o.recoveries??0
  return o.task.kind==='dy_mutual'||o.task.kind==='xhs_mutual' ? o.recoveryStreak??total : total
}
export function goalMetric(o: {task: Pick<Task,'kind'>; write: boolean}) {
  if (!o.write || o.task.kind === 'dy_leads') return 'read'
  if (isUnfollow(o.task.kind)) return 'unfollowed'
  if (o.task.kind === 'xhs_mutual' || o.task.kind === 'dy_mutual') return 'followed'
  return o.task.kind === 'post' ? 'posted' : 'sent'
}
export function orderGoal(o: Pick<Order, 'task' | 'write' | 'stats'>) {
  const metric = goalMetric(o), target = o.task.limit, completed = o.stats[metric] ?? 0
  return { metric, target, completed, remaining: Math.max(0, target - completed) }
}
// 主指标的差额与当前可新增的人数不同。续领只读原单已累计的数据。
// 新轮次收到明确的单目标异常回执后直接跳过。旧端仍按原有未决协议对账。
function mutualExecutor(o:Order,attempt:Order['attempts'][number]|undefined,minPatch:number) {
  if(o.task.kind!=='dy_mutual' && o.task.kind!=='xhs_mutual')return false
  // 只信领取时记录的实际执行器。排期单的组件版本可能与锁版设备不同。
  const version=(attempt??o.attempts?.at(-1))?.executorVersion
  if(!version || !/^\d+\.\d+\.\d+(?:-wintest)?$/.test(version))return false
  const [major,minor,patch]=version.split('-')[0].split('.').map(Number)
  return major>2 || major===2 && (minor>0 || minor===0 && patch>=minPatch)
}
export const mutualSkip=(o:Order,a?:Order['attempts'][number])=>mutualExecutor(o,a,47)
export const mutualRollbackEnabled=(o:Order,a?:Order['attempts'][number])=>mutualExecutor(o,a,48)
export function mutualReview(o:Order, attempt=o.attempts.at(-1)) {
  if(o.task.kind!=='dy_mutual' && o.task.kind!=='xhs_mutual') return false
  const [major,minor,patch]=(attempt?.executorVersion||o.component||'').split('-')[0].split('.').map(Number)
  return major>2 || major===2 && (minor>0 || minor===0 && patch>=16)
}
export function xhsCommentReview(o:Order,attempt=o.attempts.at(-1)) {
  if(!isXhsCommentTask(o.task.kind)) return false
  const [major,minor,patch]=(attempt?.executorVersion||o.component||'').split('-')[0].split('.').map(Number)
  return major>2 || major===2 && (minor>0 || minor===0 && patch>=23)
}
export function xhsFollowExhausted(o:Order) {
  return o.write && o.task.kind==='xhs_comment_dm' && o.stats.followSlots===0 && !o.stats.invitations &&
    !(xhsCommentReview(o) && o.stats.unresolved) && !!orderGoal(o).remaining
}
export function faultBlocks(o:Order,kind:string,action:string) {
  // 抖音评论任务的对象故障只作诊断。真实平台风险、身份和未决额度有独立的授权判断。
  if(isDyCommentTask(o.task.kind)||mutualSkip(o)) return false
  if(kind==='reply' || kind==='receipt' && o.task.kind==='xhs_leads') return action==='comment'
  if(['receipt','chat','recipient','editor','control'].includes(kind) &&
    (o.task.kind==='dy_mutual'||o.task.kind==='xhs_mutual')) return action==='message'
  return action==='message' || action==='follow'
}
export function socialProgress(o:Order,control?:string) {
  const {remaining,target}=orderGoal(o)
  const held=o.stats.pendingQuota||0
  const cleanup=isUnfollow(o.task.kind)
  const available=cleanup ? Math.max(0,target-(o.stats.unfollowAttempts??0)) : Math.max(0,remaining-held)
  const pre=o.task.kind==='xhs_comment_dm'
  const followRemaining=pre?o.stats.followSlots??Math.max(0,target-(o.stats.followed||0)):undefined
  const repeated=Object.entries(o.attempts.at(-1)?.faults??{}).filter(([,ids])=>ids.length>=3).map(([name])=>name)
  const dy=isDyCommentTask(o.task.kind)
  const faults=dy||mutualSkip(o)?[]:repeated
  const reviewing=isSocialTask(o.task.kind) && !!o.attempts.at(-1)?.identityReview
  const reason=cleanup && !reviewing && o.write && o.status==='running' && !control && !o.control && !o.hold && !o.stats.uncertain ?
    o.attempts.at(-1)?.unfollowBatch?.after!==undefined?'本轮已核对总数':!available?'已达取消上限，请核对总数':'':o.hold?'已触发安全停止':o.status==='done'?'已达目标':xhsFollowExhausted(o)?
    (o.stats.unresolved?'前置关注额度已满，仅可复核原操作':'前置关注已用完，首信已处置，按实际人数收尾'):control||o.control||o.status!=='running'?'当前执行单不可写':
    reviewing?'登录身份待复核，暂停写入':!o.write?'只读调查':o.stats.uncertain?(held&&held>=remaining?'未决操作占满额度':'需先核实业务结果'):
    faults.length?'同类技术异常，暂停受影响操作并只读诊断':!available && held?
      dy || xhsCommentReview(o)?'待核实的联系已占满本单额度，只读复核':(o.stats.invitations?'未决关注占用剩余额度，仍可处理已确认关注的首信':'未决关注占用剩余额度，仅可只读核对'):
    !available?(o.stats.invitations?'关注已达标，仍需处理首信':'已达目标'):
    pre&&!followRemaining?(o.stats.invitations?'前置关注已达上限，可处置本单已关注对象':'前置关注额度已满，仅可复核原操作'):''
  const canWrite=(!cleanup || available>0 && o.attempts.at(-1)?.unfollowBatch?.after===undefined) &&
    (!(dy || xhsCommentReview(o)) || available>0) && !(pre && (faults.length || !followRemaining && !o.stats.invitations)) &&
    !xhsFollowExhausted(o) && !reviewing && !control && !o.control && !o.hold && o.write && o.status==='running' && !o.stats.uncertain &&
    !(held && !available && !o.stats.invitations)
  const open=canWrite && (!faults.length || (o.task.kind==='dy_mutual'||o.task.kind==='xhs_mutual') &&
    !faults.some(k=>faultBlocks(o,k,'follow')))?available:0
  const budget=pre?o.xhsGreetings:undefined
  const newTargets=Math.min(open,followRemaining??open,budget?Math.max(0,budget.remaining-(o.stats.invitations??0)-(o.stats.pendingFollows??0)):open)
  return {remaining,held,available,newTargets,followRemaining,reason,faults,canWrite,...((dy||mutualSkip(o)) && {advisories:repeated})}
}
export type OrderGoal = ReturnType<typeof orderGoal>
// 双渠道第一阶段达标后若在收尾前中断，原单还需要一次明确交接。不会增加可写额度。
export function pendingDyHandoff(o:Order) {
  return isDyCommentTask(o.task.kind) && o.dyStage?.index===0 && o.dyStage.mode.includes('_') &&
    !o.dyStage.completed && !orderGoal(o).remaining
}
export function hasRoundWork(o:Order) {
  if (missingWrite(o)) return false
  const batch=o.attempts.at(-1)?.unfollowBatch
  if (isUnfollow(o.task.kind) && o.write && batch && batch.after===undefined) return true
  if(xhsCommentReview(o) && o.stats.unresolved) return true
  return !xhsFollowExhausted(o) && !!(orderGoal(o).remaining || o.stats.invitations || pendingDyHandoff(o))
}
export function nextManualAttempt(o: Order, now: number) {
  if (externalTender(o.task) || !['waiting','recovering'].includes(o.status) || o.control || o.hold || o.stats.uncertain || now >= o.deadline ||
    now < o.start || o.dyPending || !hasRoundWork(o)) return
  return o.attempts.at(-1)?.manual?.nextAttempt
}
export type Doc = { id: string; projectId: string; title: string; body: string; version: number; updated: number }
export type Pending = { id: string; code: string; name: string; os: string; expires: number }
export type Asset = { name: string; platform: string; version: string; size: number; url: string; sha256: string }
export type Component = {
  taskProtocol?:2
  taskWorkspace?: boolean
  folderAgent?: boolean
  dshAgent?: boolean
  windowsTest?: boolean
  dshAuto?: boolean
  version: string
  published: number
  files: string[]
  active: boolean
}
type OperationView=Pick<import('./operations.ts').Operation,'id'|'orderId'|'attemptId'|'agent'|'projectId'|'account'|'platform'|'at'|'status'|'taskName'|'policy'> &
  Pick<import('./operations.ts').Intent,'target'|'action'|'reason'|'noteId'> & {
    evidence:Pick<import('./operations.ts').Operation['evidence'][number],'eventId'|'accepted'|'detail'|'agent'|'attemptId'|'orderId'|'recorded'|'correction'|'receiptId'>[]
  }
export type ArchivedResult = {
  dailyKind?: Order['dailyKind']; dailyHistory?: Order['dailyHistory']
  id: string; projectId: string; account: string; platform: Platform
  taskId: string; taskName: string; kind: Kind; stats: Record<string,number>; created: number; write: boolean
  start?: number; limit?: number; status?: Status; channel?: DailyChannel
  dailyGoalId?: string; canonicalTaskId?: string; businessDay?: string
}
export type State = {
  schemaVersion?:2
  migratedAt?:number
  businessRecords?:OperationView[]
  policies?: import('./policy.ts').Policy[]
  experiences?: import('./policy.ts').Experience[]
  operations?: import('./operations.ts').Operation[]
  xhsGreetingStops?: Record<string,string>
  deliveryOnly?: boolean
  projects: Project[]
  xhsHistory?: Record<string, string[]>
  xhsDmHistory?: Record<string, string[]>
  dyHistory?: Record<string, string[]>
  dyDmHistory?: Record<string, string[]>
  /** 员工操作手册：草稿可改，发布后不可变；每个版本一条。 */
  runbooks?: Runbook[]
  tasks: Task[]
  dailyGoals?: DailyGoal[]
  plans: Plan[]
  orders: Order[]
  devices: Device[]
  pending: Pending[]
  workSurveys?: Record<string,Record<string,{state:string;comments:number;at:number}>>
  leads: Lead[]
  tenders?: TenderLead[]
  mutualRecords?: import('./mutual.ts').MutualRecord[]
  retentionDays?: number
  legacyMutualReceipts?: Record<string,string[]>
  clearedDeliveries?: Record<string,string[]>
  archivedPlans?: Record<string,string>
  protectedOrders?: {id:string; platform:string; account:string; kind:Kind; projectId:string; noteId?:string; at:number}[]
  archivedResults?: ArchivedResult[]
  contacts: Contact[]
  documents: Doc[]
  components: Component[]
  syncTarget: string
  now: number
}
export function emptyState(): State {
  return {
    projects: [],
    runbooks: [],
    tasks: [],
    plans: [],
    orders: [],
    devices: [],
    pending: [],
    leads: [],
    tenders: [],
    contacts: [],
    documents: [],
    components: [],
    syncTarget: '',
    now: Date.now(),
  }
}
export const online = (d: Device, now = Date.now()) => now - Math.max(d.lastSeen,d.lastTaskAt??0) < 45000
export function completeDirectory(d:Pick<Device,'profiles'|'profileProbe'>) {
  return d.profileProbe==='ok' && d.profiles.length>0 && d.profiles.length<100 &&
    new Set(d.profiles).size===d.profiles.length && d.profiles.every(id=>id.length>0 && id.length<=100 && id.trim()===id)
}
// 客户端约每分钟探测一次。相同采样的心跳和任务通信均不能延长目录授权。
export const profileSampleLifetime=90000
export function directoryReady(d:Device,now:number) {
  if(!d.profileProbe) return now-d.lastSeen<45000
  return completeDirectory(d) && now-(d.profileSampleAt??d.lastSeen)<profileSampleLifetime
}
// 新单只下发生成式授权。历史实发单按冻结规范或原单自带的编号库识别。
export function legacyDyReply(o:Order) {
  return o.task.kind==='dy_comment' && o.write &&
    (o.policy ? o.policy.content==='pool' : !o.dyGenerated && !!o.project.dyReplies?.length)
}

// 抖音项目共享事务内的联系保护与单篇额度，独立执行账号和 Profile 可同时运行。
export function orderConflicts(other: Order, account: Account, deviceId: string, commentProject?: string) {
  if (commentProject && account.platform!=='抖音' && other.write && isCommentTask(other.task.kind) && other.project.id === commentProject &&
      other.account.platform === account.platform)
    return true
  return other.account.platform === account.platform &&
    (other.account.account === account.account ||
      (!!deviceId && other.deviceId === deviceId && other.account.profile === account.profile))
}

// 测试版按本机安装包确定默认组件。显式锁定的旧组件及普通客户端仍走原版本策略。
export function componentFor(s: Pick<State, 'components'>, d?: Device) {
  if (d && !d.autoUpdate && d.component)
    return s.components.find(c => c.version === d.component && (!c.windowsTest || (d.windowsTest && d.version === c.version)))
  if (d?.windowsTest) return s.components.find(c => c.windowsTest && c.version === d.version)
  return s.components.find(c => c.active && !c.windowsTest)
}
// 同一账号可由多台设备领取，跨账号的任务只展示每个账号都能用的模型。
export function dshOptions(state: Pick<State, 'devices' | 'components'>, accounts: Account[]) {
  const available = state.devices.filter(d => d.dshAgent && d.canWorkspace && d.dshModels?.length &&
    componentFor(state, d)?.dshAuto)
  const groups = accounts.length ? accounts.map(a => available.filter(d =>
    (!a.deviceId || a.deviceId === d.id) && d.profiles.includes(a.profile))) : [available]
  const models = [...new Set(groups[0].flatMap(d => d.dshModels || []))].filter(id =>
    groups.every(devices => devices.some(d => d.dshModels?.includes(id))))
  const defaults = new Set(groups.flat().map(d => d.dshDefault).filter(id => id && models.includes(id)))
  return { models, preferred: defaults.size === 1 ? [...defaults][0] : undefined }
}
export function hasExecutor(device: Device, task: Pick<Task, 'mode' | 'bot' | 'workDir' | 'dshModel'> & Partial<Pick<Task, 'limit' | 'params'>>) {
  if (task.workDir && !device.canWorkspace) return false
  if (task.mode === 'external') return !!(device.canDeliver && device.canWorkspace && device.canReportTenders &&
    (!task.params?.stages || device.canReportTenderStages) &&
    (device.canReportUnlimitedTenders || task.limit)) // 旧设备仍可领取原有定额快照。
  if (task.mode === 'dsh') return !!device.dshAgent && !!device.canWorkspace &&
    (task.dshModel ? !!device.dshModels?.includes(task.dshModel) : device.env.DSH === '已运行')
  if (task.mode === 'folder') return !!device.canWorkspace && !!device.folderAgent
  if (task.mode === 'script') return true
  if (task.mode === 'workbuddy') return !!device.workbuddy
  return device.bots.includes(task.bot)
}
