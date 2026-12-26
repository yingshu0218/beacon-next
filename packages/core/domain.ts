import { clearOrders, expireOrders } from './history.ts'
import { acceptMutual, isMutual, mutualHistory, mutualReceipt } from './mutual.ts'
import { createHash } from 'node:crypto'
import { normalizeWorkDir, overlaps, projectTaskDirectory, taskDirectory } from './workspace.ts'
import { pendingCheck } from './diagnostics.ts'
import { resolveAccounts, screenCriteria, taskAccounts } from './accounts.ts'
import { dyProfileId, xhsProfileId } from './acquisition.ts'
import { province, saveTender } from './tender-save.ts'
import { acceptAgentTenders, acceptTender, agentTenders, collectionBrief, tenderFilters, tenderReceipt } from './tender-task.ts'
import { pickRunbookForClaim, runbookByRef, type RunbookRef } from './runbook.ts'
import { z } from 'zod'
import { contactFor, contactReceipt, dyContactReceipt, dyWorkId } from './contacts.ts'
import { currentPermit } from './task-protocol.ts'
import { bindPolicy, composePolicy } from './policy.ts'
import {
  agentNames,
  externalTender,
  isCommentDmTask,
  isCommentTask,
  isDyCommentTask,
  isXhsCommentTask,
  dyPerWorkDefault,
  orderGoal,
  nextManualAttempt,
  templates,
  projectPurposes,
  online,
  orderConflicts,
  hasExecutor,
  validDshModel,
  componentFor,
  type Account,
  type Project,
  type Task,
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
const replyLines = z.array(z.string().trim().min(1).max(500).regex(/^[^\r\n]+$/)).max(100).optional()
const platform = z.enum(['小红书', '抖音', '诚猎通'])
export const accountSelection = z.union([z.literal('all'), z.array(key).min(1)])
const companies = z.record(z.string(), key).transform((jobs, ctx) => {
  const result = new Map<string, string>()
  for (const [title, company] of Object.entries(jobs)) {
    // 与猎聘下拉项的文本处理一致，保留城市和标点。
    const name = title.replace(/\s+/g, '')
    if (!name || result.has(name)) {
      ctx.addIssue({ code: 'custom', message: '岗位名称不能为空或重复' })
      return z.NEVER
    }
    result.set(name, company)
  }
  return Object.fromEntries(result)
})
export const projectSchema = z.object({
  id: str,
  purpose: z.preprocess(value => value === 'tender' ? undefined : value,
    z.enum(Object.keys(projectPurposes) as [keyof typeof projectPurposes]).optional()),
  name: key,
  description: text,
  audience: text,
  keywords: words,
  tenderProvince: province.optional(),
  tenderIndustry: z.string().trim().max(60).optional(),
  xhsReplies: replyLines,
  dyReplies: replyLines,
  xhsKeywords: words.optional(),
  accounts: z
    .array(z.object({ platform, account: key, profile: key, deviceId: str, companies: companies.optional() }))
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
  policyIds:z.array(z.uuid()).max(100).optional(),
  workDir: z.string().max(200).optional(),
  id: str,
  projectId: key,
  accountIds: accountSelection.optional(),
  kind: z.enum(Object.keys(templates) as [keyof typeof templates]),
  runbookId: z.string().trim().min(1).max(80).optional(),
  name: key,
  mode: z.enum(['script', 'hybrid', 'hermes', 'workbuddy', 'folder', 'dsh', 'external']).default('hybrid'),
  bot: ident.default('default'),
  dshModel: z.string().refine(validDshModel, '请选择有效的 DSH 服务商和模型').optional(),
  limit: z.int().min(0).max(500).optional(),
  params: z.record(z.string(), z.unknown()).default({}),
  nodes: z
    .array(node)
    .max(25)
    .default([{ type: 'run', label: '运行业务流程' }]),
  version: z.int().optional(),
}).transform(task => ({ ...task, limit: task.limit ?? (isXhsCommentTask(task.kind) ? 100 : 10) }))
const scope = {
  taskId: key,
  accountIds: accountSelection.optional(),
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
  group: z.string().max(60).optional(),
  paused: z.boolean().optional(),
  autoUpdate: z.boolean().optional(),
  component: key.optional(),
})
const docSchema = z.object({ id: str, title: key, body: text, projectId: str, version: z.int().optional() })
export const dateKey = (time: number) => new Date(time + 8 * 3600_000).toISOString().slice(0, 10)
export const active = (o: Order) => ['running', 'queued', 'scheduled', 'paused', 'recovering'].includes(o.status)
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
type RunScope = Pick<Plan, keyof typeof scope>
function profileTaken(s: State, account: Account, deviceId: string, exceptProject?: string) {
  return s.projects.some((p) => p.id !== exceptProject && p.accounts.some((a) =>
    a.deviceId === deviceId && a.profile === account.profile &&
    a.platform === account.platform && a.account !== account.account,
  ))
}

function profileReady(a: Account, device?: Device) {
  if (a.platform !== '诚猎通') return true
  const link = device?.liepinProfiles?.find(row => row.profile === a.profile)
  if (!link && !a.account.startsWith('lp_')) return true
  return !!device && a.deviceId === device.id && device.profiles.includes(a.profile) &&
    link?.account === a.account && link.status === 'verified'
}

function snapshots(s: State, p: RunScope, now: number, planId?: string): Order[] {
  const task = find(s.tasks, p.taskId),
    project = find(s.projects, task.projectId)
  if (isCommentTask(task.kind)) {
    // write:false 是合法的只读预演（不输入、不提交，只做筛选）；真实写入仍只由 write:true 授权。
    need(project.purpose === 'acquisition' || (!project.purpose && task.kind === 'xhs_leads'), '请确认该项目属于获客类')
  }
  const accounts = resolveAccounts(project, task, p.accountIds)
  if (p.write && accounts.length > 1) need(p.accountIds, '请明确确认本次提交使用的全部账号')
  const batchId = accounts.length > 1 ? id() : undefined
  // 在整批通过设备、权限、组件等检查后才入队。
  return accounts.map((account) => snapshot(s, p, now, task, project, account, planId, batchId))
}

function snapshot(
  s: State,
  p: RunScope,
  now: number,
  task: Task,
  project: Project,
  account: Account,
  planId?: string,
  batchId?: string,
): Order {
  need(!p.deviceId || !account.deviceId || account.deviceId === p.deviceId, '这个账号绑定在另一台电脑')
  const deviceId = account.deviceId || p.deviceId
  const device = deviceId ? find(s.devices, deviceId) : undefined
  const tender = task.kind === 'tender_research'
  if (tender) {
    need(!p.write && !p.offline && device, '公告研判仅支持指定电脑在线只读执行')
    if (externalTender(task)) {
      // 只规范新快照，不改已派发的执行单。已有计划可在窗口内等待设备升级。
      task = { ...task, limit: 0, nodes: [], params: collectionBrief.parse(task.params) }
      need(s.deliveryOnly && device && (planId || hasExecutor(device, task)), task.params.stages ?
        '请选择支持外部 Agent 多阶段采集的收件客户端' : '请选择支持外部 Agent 不定额回传的收件客户端')
    } else if (!planId) need(device?.tenderAccess?.projects.includes(project.id), '请在客户端运行设置中授权本项目的招投标研判')
  }
  need(profileReady(account, device), '请在绑定的客户端重新核验猎聘 Profile')
  if (device) need(!profileTaken(s, account, device.id), '所选设备的 Profile 已绑定其他同平台账号')
  if (device && p.group) need(device.group === p.group, '所选设备不属于指定分组')
  if (p.dependsOn) find(s.orders, p.dependsOn)
  const matches = (d: Device) => (!p.group || d.group === p.group) && !profileTaken(s, account, d.id) &&
    d.profiles.includes(account.profile) && hasExecutor(d, task)
  const testDevice = !device && isMutual(task.kind)
    ? s.devices.find(d=>d.windowsTest && d.canDeliver && (!p.group || d.group===p.group) && d.profiles.includes(account.profile) && !profileTaken(s,account,d.id))
    : !device && isDyCommentTask(task.kind)
    ? s.devices.find(d => (!p.group || d.group === p.group) && d.profiles.includes(account.profile) &&
        !profileTaken(s, account, d.id) && componentFor(s, d)?.files.includes('dy-comments.js') &&
        (s.deliveryOnly ? d.canDeliver : hasExecutor(d, task)))
    : !s.deliveryOnly && !device && task.dshModel
    ? s.devices.find(d => d.windowsTest && d.autoUpdate && matches(d) && componentFor(s, d)?.dshAuto)
    : undefined
  const selected = need(componentFor(s, device || testDevice), '当前没有已发布的执行组件')
  const version = selected.version
  const supportsDirectory = s.deliveryOnly || selected.taskWorkspace
  need(!task.workDir || supportsDirectory, '执行组件不支持指定运行目录，请更新组件后再派单')
  if (!tender && !s.deliveryOnly && task.mode === 'dsh') {
    need(supportsDirectory && selected.dshAgent, '执行组件不支持 DSH 文件接入，请先更新组件')
    if (task.dshModel) {
      need(selected?.dshAuto, '执行组件不支持 DSH 自动调用，请更新组件或核对锁定版本')
      const candidates = device ? [device] : s.devices
      need(candidates.some(d => componentFor(s, d)?.version === version && matches(d)),
        '执行电脑未开放所选 DSH 模型，请检查客户端运行设置并重新检测')
    }
  }
  if (!s.deliveryOnly && task.mode === 'folder')
    need(supportsDirectory && selected.folderAgent, '执行组件不支持本地 Agent 文件接入，请先更新组件')
  if (!s.deliveryOnly && task.mode === 'workbuddy')
    need(
      s.components.find((c) => c.version === version)?.files.includes('workbuddy-mcp.cjs'),
      '执行组件不支持 WorkBuddy，请切换到支持的版本',
    )
  const deadline = p.start + p.minutes * 60_000
  composePolicy(s,task,p.write)
  need(deadline > now, '执行窗口已经结束')
  need(!p.write || task.kind !== 'dy_leads', '抖音评论采集只允许读取')
  if (isDyCommentTask(task.kind)) {
    const dyDm = task.kind === 'dy_comment_dm'
    need(task.mode !== 'script', dyDm ? '评论区私信任务需要 Agent 判断意向并生成私信' : '抖音留言任务需要 Agent 判断需求和选择话术编号')
    need(dyProfileId(account.account) === account.account, '请核对抖音个人主页用户 ID')
    if (device) need(device.profiles.includes(account.profile), '所选设备上找不到绑定的抖音 Profile')
    need(task.params.keyword || project.keywords.length, '请先填写搜索关键词')
    if (!dyDm) need(project.dyReplies?.length, '请先在项目中填写抖音评论回复话术')
    need(selected.files.includes('dy-comments.js'), '请更新支持抖音评论区获客的客户端或选择已更新的设备')
  }
  if (isMutual(task.kind)) {
    paramsForMutual(task.params)
    task={...task,params:{...task.params}}
    delete task.params.followLimit
    delete task.params.messageLimit
    delete task.params.perNoteLimit
    need(task.mode !== 'script' && (!device || device.profiles.includes(account.profile)), '请核对互关账号和执行模式')
  }
  if (isXhsCommentTask(task.kind)) {
    need(task.mode !== 'script', '请为评论区获客任务选择 Hermes、DSH、WorkBuddy 或本地 Agent')
    need(xhsProfileId(account.account) === account.account, '请在项目中核对小红书个人主页用户 ID')
    if (device) need(device.profiles.includes(account.profile), '所选设备上找不到绑定的小红书 Profile，请核对账号配置')
    need(task.params.keyword || project.keywords.length || project.xhsKeywords?.length, '请先填写搜索关键词')
    if (task.kind === 'xhs_mutual') {
      need(typeof task.params.criteria === 'string' && task.params.criteria.trim(), '请填写业务相关筛选要求')
      need(typeof task.params.message === 'string' && task.params.message.trim(), '请填写私信语义参考')
    }
    need(s.deliveryOnly || selected.files.includes('xhs-comments.js'),
      '该组件仍为旧版评论采集，请先更新评论区获客组件')
  }
  need(!p.offline || !!device, '离线任务需要指定设备')
  const documents = tender ? [] : latest(s.documents).filter((d) => !d.projectId || d.projectId === project.id)
  let params = task.params
  if (task.kind === 'screen') {
    if (account.companies && Object.keys(account.companies).length) params = { ...params, companies: account.companies }
    screenCriteria(params)
  }
  return structuredClone({
    id: id(),
    protocol: 2 as const,
    batchId,
    task: { ...task, accountIds: [account.account], params,
      ...(supportsDirectory && task.autoWorkDir ? {workDir:taskDirectory(task)} : {}) },
    // 只下发本次研判用到的客户资料，不携带其他平台的账号、话术或拓展词。
    project: tender ? {
      id: project.id, name: project.name, purpose: project.purpose, description: project.description, audience: project.audience,
      keywords: params.keywords as string[], accounts: [],
    } : isDyCommentTask(task.kind)
      ? { ...project, xhsReplies: undefined, xhsKeywords: undefined, accounts: [account] }
      : { ...project, dyReplies: undefined, accounts: [account] },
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
    workDir: supportsDirectory ? taskDirectory(task) : undefined,
    status: p.start > now ? 'scheduled' : 'queued',
    step: 0,
    stats: {},
    attempts: [],
    write: p.write,
    offline: p.offline,
    created: now,
    message: externalTender(task) ? '等待下发给外部 Agent' : tender ? '等待中台搜索公告' : '等待客户端领取',
    documents,
  })
}
function paramsForMutual(p:Record<string,unknown>) {
  need(typeof p.criteria==='string' && p.criteria.trim() && typeof p.message==='string' && p.message.trim(), '请填写业务相关筛选要求和私信语义参考')
}
export function command(s: State, body: unknown, now = Date.now()) {
  const input = z.looseObject({ op: key, id: str }).parse(body)
  const { op, id: ref } = input
  let created: Order[] = []
  switch (op) {
    case 'retention':
      s.retentionDays = z.union([z.literal(0),z.literal(7),z.literal(15),z.literal(30),z.literal(90)]).parse(input.days)
      break
    case 'clearOrders':
      clearOrders(s,new Set(z.array(ident).min(1).max(10000).parse(input.ids)))
      break
    case 'tender':
      saveTender(s, input, now)
      break
    case 'project': {
      const project = projectSchema.parse(input.project)
      const existing = s.projects.find(x => x.id === project.id)
      const accounts = new Set<string>()
      const profiles = new Set<string>()
      for (const a of project.accounts) {
        const previous = existing?.accounts.some(b =>
          b.platform === a.platform && b.deviceId === a.deviceId && b.profile === a.profile && b.account === a.account)
        const newXhs = !previous && project.purpose === 'acquisition' && a.platform === '小红书'
        if (newXhs) need(xhsProfileId(a.account) === a.account, '请填写小红书个人主页中的用户 ID')
        const identity = JSON.stringify([a.platform, a.account])
        need(!accounts.has(identity), '同一平台账号不能重复绑定')
        accounts.add(identity)
        const binding = JSON.stringify([a.platform, a.deviceId, a.profile])
        need(!profiles.has(binding), '同一设备的同一 Profile 只能绑定一个同平台账号')
        profiles.add(binding)
        if (a.companies) need(a.platform === '诚猎通', '只有诚猎通账号可配置岗位与企业映射')
        if (a.platform === '诚猎通' && a.account.startsWith('lp_')) need(a.deviceId, '本机账号必须指定设备')
        if (a.deviceId) {
          const device = find(s.devices, a.deviceId)
          if (newXhs) need(device.profiles.includes(a.profile), '所选设备未上报该小红书 Profile')
          need(previous || profileReady(a, device), '请在该客户端核验猎聘 Profile 后选择本机绑定')
          need(!profileTaken(s, a, a.deviceId, project.id), '此设备的 Profile 已绑定其他项目的同平台账号')
        }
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
      for (const d of s.devices) {
        const c = d.diagnostics?.[0]
        if (c?.kind === 'account' && c.projectId === project.id && pendingCheck(c))
          Object.assign(c, { status: 'failed', error: 'changed', updated: now })
      }
      put(s.projects, project)
      break
    }
    case 'task': {
      const t = taskSchema.parse(input.task)
      const project = find(s.projects, t.projectId)
      const old = s.tasks.find((task) => task.id === t.id)
      need(t.mode !== 'external' || t.kind === 'tender_research', '外部线索回传仅适用于招投标线索收集')
      if (t.kind === 'tender_research') t.mode = t.mode === 'dsh' ? 'dsh' : 'external'
      need(externalTender(t) || t.limit > 0, '任务目标至少为 1')
      const changed = old && (old.projectId !== project.id || old.kind !== t.kind || externalTender(old) !== externalTender(t))
      if (!changed) t.accountIds ??= old?.accountIds
      if (!changed) t.policyIds ??= old?.policyIds
      if (t.accountIds) taskAccounts(project, t)
      // 操作手册只开放给小红书留言获客。绑定必须指向已发布版本，否则保存时报错。
      if (t.runbookId) {
        need(t.kind === 'xhs_leads', '仅小红书留言获客任务可以绑定操作手册')
        const runbook = need(
          (s.runbooks || []).find((row) => row.id === t.runbookId),
          '操作手册不存在，请刷新后重新选择',
        )
        need(runbook.kind === t.kind, '任务绑定的操作手册类型不符')
        need(runbook.status === 'published', '请选择已发布的操作手册版本')
      }
      if (t.kind === 'tender_research') {
        if (externalTender(t)) {
          // 通用 Task 的 0 表示不定额。外部 Agent 不接收目标、页数或流程。
          t.limit = 0
          t.params = collectionBrief.parse(t.params)
          t.nodes = []
        } else {
          need(t.limit <= 20, '每轮最多研判 20 份公告')
          t.params = tenderFilters.parse(t.params)
          t.nodes = [{ type: 'run', label: '搜索公告并研判' }]
        }
        t.dshModel = undefined
        t.accountIds = undefined
      }
      if (isMutual(t.kind)) {
        delete t.params.followLimit
        delete t.params.messageLimit
        delete t.params.perNoteLimit
        need(t.mode !== 'script' && typeof t.params.message === 'string' && t.params.message.trim() &&
          typeof t.params.criteria === 'string' && t.params.criteria.trim(), '互关需要 AI、筛选要求和私信语义参考')
      }
      if (t.kind === 'screen' && t.params.companies !== undefined) {
        t.params.companies = companies.parse(t.params.companies)
      }
      if (isCommentTask(t.kind)) {
        const dy = isDyCommentTask(t.kind)
        need(project.purpose === 'acquisition' || (!dy && !project.purpose),
          templates[t.kind].platform + '评论区任务仅适用于获客类项目')
        need(t.mode !== 'script', '评论区任务需要 Hermes、DSH、WorkBuddy 或本地 Agent 判断')
        const xhsCommentParams = {
          keyword: key.optional(),
          perNoteLimit: z.int().min(1).max(3).default(3),
          expandKeywords: z.boolean().default(true),
        }
        t.params = dy ? z.strictObject({
          keyword: key.optional(),
          perNoteLimit: z.int().min(1).max(500).default(dyPerWorkDefault),
        }).parse(t.params) : z.object(t.kind === 'xhs_mutual' ? {
          keyword: key.optional(),
          perNoteLimit: z.int().min(1).max(3).optional(),
          expandKeywords: z.boolean().default(true),
          target: key.optional(),
          targets: z.array(key).max(500).optional(),
          criteria: z.string().max(3000).optional(),
          message: z.string().max(1000).optional(),
        } : xhsCommentParams).parse(t.params)
      }
      need(
        externalTender(t) || (cost(t.nodes) <= 200 && JSON.stringify(t.nodes).includes('"type":"run"')),
        '需包含运行业务节点，展开后不超过 200 步',
      )
      const prev = t.id ? find(s.tasks, t.id).version : 0
      if (prev && t.version !== undefined) need(t.version === prev, '任务已更新，请刷新后再保存')
      // 老客户端保存流程时可能没有该字段。只有显式清空才恢复自动目录。
      const workDir = normalizeWorkDir(t.workDir ?? old?.workDir ?? '')
      const occupied = [
        ...s.tasks.filter(other => other.id !== t.id && (other.workDir || other.autoWorkDir)).map(other => ({
          projectId:other.projectId, path:taskDirectory(other), automatic:!!other.autoWorkDir,
        })),
        ...s.orders.filter(o=>o.task.id!==t.id && o.workDir).map(o=>({
          projectId:o.project.id, path:o.workDir!, automatic:!!o.task.autoWorkDir,
        })),
      ]
      const autoWorkDir = workDir ? undefined : old && old.projectId === t.projectId
        ? old.autoWorkDir : projectTaskDirectory(project,t.name,occupied)
      if (workDir) {
        need(workDir.split('/')[0].toLowerCase() !== 'tasks', 'tasks 是自动目录，请选择其他名称')
        need(
          !occupied.some(row=>overlaps(workDir,row.path)),
          '运行目录与其他任务重叠，请改用独立的子目录',
        )
      }
      composePolicy(s,{...t,version:prev+1},false)
      put(s.tasks, { ...t, dshModel: t.mode === 'dsh' ? t.dshModel : undefined,
        accountIds: t.accountIds, workDir, autoWorkDir, version: prev + 1 })
      // 不把旧项目或旧模板的计划授权转移给新目标，即便两个平台的账号标识相同。
      if (changed) {
        for (const plan of s.plans) if (plan.taskId === t.id) plan.enabled = false
      }
      break
    }
    case 'run':
      // 立即执行使用同一时刻，避免解析跨毫秒使本次派单意外进入排期。
      created = snapshots(
        s,
        z.object(scope).parse({ ...input, start: input.start === undefined ? now : input.start }),
        now,
      )
      s.orders.unshift(...created)
      break
    case 'plan': {
      const p = planSchema.parse(input.plan)
      const previous = s.plans.find((plan) => plan.id === p.id)
      if (previous?.taskId === p.taskId) p.accountIds ??= previous.accountIds
      if (p.enabled) {
        const orders = snapshots(s, { ...p, start: p.repeat === 'once' ? p.start : Math.max(p.start, now) }, now)
        p.accountIds = orders.map((o) => o.account.account)
      }
      put(s.plans, { ...p, accountIds: p.accountIds })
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
      if (o.task.kind === 'tender_research' && !externalTender(o.task) && !o.attempts.length) {
        delete o.tenderNotices
        o.step = 0
        o.stats = {}
        o.message = '等待中台搜索公告'
      }
      break
    }
    case 'control': {
      const o = find(s.orders, ref),
        action = z.enum(['pause', 'resume', 'stop', 'retry']).parse(input.action)
      if (action === 'stop' || action === 'pause') {
        need(active(o) || (o.status === 'waiting' && o.attempts.at(-1)?.deliveryOnly), '该任务已结束')
        if (o.status === 'running') {
          o.control = action
          o.message = '已请求' + (action === 'pause' ? '暂停' : '停止') + '，等待客户端确认'
        } else {
          o.status = action === 'stop' ? 'stopped' : 'paused'
          o.message = action === 'stop' ? '已停止' : '已暂停'
        }
      } else {
        if (o.protocol===2 && o.attempts.length) {
          need(now<o.deadline && !o.control && !o.hold && !o.stats.uncertain && !o.dyPending,
            '执行窗口已结束，或仍需核对停止原因与未决操作')
          const a=o.attempts.at(-1)!
          need(a.end && !externalTender(o.task) && (orderGoal(o).remaining || o.stats.invitations),
            '原单当前无法恢复或已经达标')
          need(action==='resume'?o.status==='paused':['review','waiting','failed'].includes(o.status),'当前状态不能接续')
          if (a.manual) {
            a.manual.nextAttempt ??= id()
            o.status='waiting'
          } else o.status=a.status==='waiting'?'waiting':'queued'
          o.message='原授权窗口内恢复，保留已核实成果'
          break
        }
        need(
          action === 'resume'
            ? o.status === 'paused'
            : ['waiting', 'failed', 'stopped', 'skipped'].includes(o.status),
          '当前状态不能执行这个操作',
        )
        if (o.write && o.attempts.length) need(o.stats.uncertain !== 1, '上次提交结果不明，请人工核对后另发新单')
        if (o.attempts.at(-1)?.manual?.base !== undefined && !externalTender(o.task)) {
          need(orderGoal(o).remaining, '已达标，不能重新下发')
          need(!nextManualAttempt(o, now), '请直接在客户端人工续领原单')
          if (action === 'resume' && o.deadline > now && o.attempts.at(-1)?.manual?.nextAttempt) {
            o.status = 'waiting'
            o.message = '已恢复，待人工续领'
            break
          }
        }
        if (action === 'retry' || o.deadline <= now) {
          o.start = now
          o.deadline = now + o.minutes * 60_000
        }
        o.control = undefined
        o.status = o.start > now ? 'scheduled' : 'queued'
        o.message = externalTender(o.task) ? '等待下发给外部 Agent' :
          o.task.kind === 'tender_research' && !o.tenderNotices ? '等待中台搜索公告' : '等待客户端领取'
      }
      break
    }
    case 'device': {
      const d = find(s.devices, ref),
        changes = deviceSchema.parse(input)
      if (changes.component)
        need(
          s.components.some(c => c.version === changes.component &&
            (!c.windowsTest || (d.windowsTest && c.version === d.version))),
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
        s.components.some((c) => !c.windowsTest && c.version === input.version),
        '找不到已签名的版本',
      )
      for (const c of s.components) c.active = c.version === input.version
      break
    }
    default:
      throw Error('未知操作')
  }
  tick(s, now)
  return created
}
export function tick(s: State, now = Date.now()) {
  s.now = now
  expireOrders(s,now)
  for (const d of s.devices) {
    const current = d.diagnostics?.[0]
    if (current && pendingCheck(current) && now >= current.deadline)
      Object.assign(current, { status: 'failed', updated: now, error: 'expired' })
  }
  s.pending = s.pending.filter((p) => p.expires > now)
  for (const p of s.plans.filter((p) => p.enabled)) {
    const day = dateKey(now)
    const weekday = new Date(day).getUTCDay()
    if (p.repeat === 'weekdays' && [0, 6].includes(weekday)) continue
    const start =
      p.repeat === 'once' ? p.start : Date.parse(day + 'T00:00:00+08:00') + ((p.start + 8 * 3600_000) % 86400_000)
    if (
      (s.archivedPlans?.[p.id] && (p.repeat === 'once' || s.archivedPlans[p.id] === day)) ||
      start < p.start ||
      start + p.minutes * 60000 <= now ||
      s.orders.some(
        (o) =>
          o.planId === p.id && (p.repeat === 'once' || dateKey(o.created) === day || dateKey(o.start) === day),
      )
    )
      continue
    try {
      s.orders.unshift(...snapshots(s, { ...p, start }, now, p.id))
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
// Windows 测试版随整包升级。只在交给客户端的副本上使用新版，原单保留创建时的版本。
function executionComponent(s: State, o: Order, d: Device, deliveryOnly = s.deliveryOnly) {
  if (isDyCommentTask(o.task.kind) && !componentFor(s, d)?.files.includes('dy-comments.js')) return
  if (!o.component.endsWith('-wintest')) return o.component
  if (!d.windowsTest) return
  if (d.version === o.component) return o.component
  if (!d.autoUpdate || d.version.localeCompare(o.component, 'en', { numeric: true }) <= 0) return
  const installed = componentFor(s, d)
  if (!installed?.windowsTest) return
  if (deliveryOnly) return installed.version
  if (o.workDir && !installed.taskWorkspace) return
  if (o.task.mode === 'dsh' && (!installed.dshAgent || (o.task.dshModel && !installed.dshAuto))) return
  if (o.task.mode === 'folder' && !installed.folderAgent) return
  if (o.task.mode === 'workbuddy' && !installed.files.includes('workbuddy-mcp.cjs')) return
  if (isXhsCommentTask(o.task.kind) && !installed.files.includes('xhs-comments.js')) return
  if (isDyCommentTask(o.task.kind) && !installed.files.includes('dy-comments.js')) return
  return installed.version
}
function eligible(o: Order, d: Device, s: State, now: number) {
  if (o.hold || (o.protocol===2 && d.taskProtocol!==2)) return false
  if (d.diagnostics?.[0]?.status === 'running') return false
  if (!online(d, now) || d.paused || (o.deviceId && o.deviceId !== d.id) || (o.group && o.group !== d.group))
    return false
  if (!profileReady(o.account, d)) return false
  const tender = o.task.kind === 'tender_research'
  if (externalTender(o.task)) {
    if (!s.deliveryOnly || !hasExecutor(d, o.task) || o.deviceId !== d.id || o.write || o.offline) return false
  } else if (tender) {
    if (!o.tenderNotices?.length || !d.tenderAccess?.projects.includes(o.project.id) ||
      componentFor(s, d)?.version !== d.version || !d.dshAgent) return false
  } else if ((d.profiles.length || isCommentTask(o.task.kind) || d.tenderAccess) && !d.profiles.includes(o.account.profile)) return false
  if (!o.deviceId && profileTaken(s, o.account, d.id)) return false
  if (o.workDir && !d.canWorkspace) return false
  if (!executionComponent(s, o, d)) return false
  if (o.task.kind === 'xhs_leads' && !o.policy) {
    let needsSchema = 1
    try { needsSchema = pickRunbookForClaim(s, o.task)?.content.schemaVersion ?? 1 } catch { /* 由 claim() 给出明确阻塞原因 */ }
    if (needsSchema > 1 && (d.runbookSchema ?? 1) < needsSchema) return false
  }
  if (s.deliveryOnly) {
    if (!d.canDeliver || !d.canWorkspace) return false
  } else if (!tender) {
    if (o.task.dshModel && !o.deviceId && !d.autoUpdate && d.component && d.component !== o.component) return false
    if (!hasExecutor(d, o.task)) return false
  }
  const commentProject = o.write && isCommentTask(o.task.kind) ? o.project.id : undefined
  return !s.orders.some(a => a.status === 'running' && a.start < o.deadline && a.deadline > o.start &&
    orderConflicts(a, o.account, d.id, commentProject))
}
export function claim(s: State, deviceId: string, now = Date.now(), onlyExternal = false) {
  const device = find(s.devices, deviceId)
  if (s.deliveryOnly && (!device.canDeliver || !device.canWorkspace)) return
  tick(s, now)
  for (const o of s.orders
    .slice()
    .reverse()
    .sort((a, b) => a.start - b.start)) {
    if (o.status !== 'queued' && !(o.status === 'scheduled' && o.offline && o.start <= now + 86400_000)) continue
    if (o.dependsOn && find(s.orders, o.dependsOn).status !== 'done') continue
    if (onlyExternal && !externalTender(o.task)) continue
    if (o.task.kind === 'tender_research' && !externalTender(o.task) && !o.tenderNotices?.length) continue
    if (!eligible(o, device, s, now)) {
      if (o.conflict === 'skip' && o.start <= now && !s.devices.some((d) => eligible(o, d, s, now))) {
        o.status = 'skipped'
        o.message = '执行资源冲突'
      }
      continue
    }
    let runbook: RunbookRef | undefined
    try {
      if(o.protocol===2) {
        if(!o.policy) composePolicy(s,o.task,o.write,o.id)
      } else runbook = pickRunbookForClaim(s, o.task)?.ref
    } catch (error) {
      // 任务绑定的手册被归档/删除后不静默换版本：跳过该单并留下原因。
      o.status = 'skipped'
      o.message = (error as Error).message || '操作手册不可用'
      continue
    }
    o.status = 'running'
    o.deviceId = deviceId
    const deliveryOnly = (s.deliveryOnly || o.protocol===2) && (o.task.kind !== 'tender_research' || externalTender(o.task))
    o.message = deliveryOnly ? '正在下发任务资料，等待客户端确认' : o.start > now ? '已下发，等待离线窗口' : '客户端已领取'
    o.attempts.push({ id: id(), start: now, logs: [], status: 'running', deviceId,
      ...(deliveryOnly && { deliveryOnly: true }), ...(runbook && { runbook }) })
    if(o.protocol===2 && !deliveryOnly) {
      const a=o.attempts.at(-1)!
      need(o.task.kind==='tender_research' && !o.write && device.tenderAccess?.projects.includes(o.project.id),'未授权公告研判')
      a.manual={owner:createHash('sha256').update(id()).digest('hex'),phase:'running',agent:'DSH',
        claimed:now,started:now,updated:now,number:o.attempts.length,base:o.stats.read||0}
      a.model=need(device.tenderAccess,'本机没有公告权限').model
      a.executorVersion=device.version
      a.receipts=[]
      bindPolicy(s,o)
    }
    return forDevice(s, o, device)
  }
}
export function forDevice(s: State, o: Order, device: Device) {
  if (o.protocol===2 && device.taskProtocol!==2) return
  // 补发沿用该批次的限制。只收单时不给会自动运行的旧版客户端下发。
  const deliveryOnly = (s.deliveryOnly && (o.task.kind !== 'tender_research' || externalTender(o.task))) || o.attempts.at(-1)?.deliveryOnly
  if (deliveryOnly && (!device.canDeliver || !device.canWorkspace)) return
  if (!deliveryOnly && o.task.dshModel && !hasExecutor(device, o.task)) return
  const component = executionComponent(s, o, device, deliveryOnly)
  if (!component) return
  if (externalTender(o.task)) {
    if (!deliveryOnly || !hasExecutor(device, o.task) || device.id !== o.deviceId || o.write || o.offline) return
  } else if (o.task.kind === 'tender_research') {
    if (deliveryOnly || !o.tenderNotices || device.id !== o.deviceId || !device.tenderAccess?.projects.includes(o.project.id)) return
    return { ...o, component, tenderNotices: o.tenderNotices.filter(n => !o.tenderProcessed?.includes(n.url)) }
  }
  if (deliveryOnly && !o.workDir) o = { ...o, workDir: taskDirectory(o.task) }
  // 手册版本在领取时固定进 attempt.runbook；这里只按 ref 取回同一版本快照，不读「当前最新」。
  const runbookRef = o.attempts.at(-1)?.runbook
  const runbook = runbookByRef(s, runbookRef)
  if (runbookRef && !runbook) return
  if (isMutual(o.task.kind)) return { ...o, component, mutualHistory: mutualHistory(s, o) }
  const book = runbook ? { runbook: runbook.ref, runbookContent: runbook.content } : {}
  if (isXhsCommentTask(o.task.kind)) {
    const dm = isCommentDmTask(o.task.kind)
    const history = dm ? s.xhsDmHistory?.[o.project.id] : s.xhsHistory?.[o.project.id]
    const xhsAnswered = dm
      ? [...new Set(s.contacts.filter(c => c.projectId === o.project.id && c.platform === '小红书' && c.channel === 'dm')
          .map(c => c.userId))]
      : undefined
    return { ...o, component, processedNotes: history || [], ...book, ...(xhsAnswered?.length ? { xhsAnswered } : {}) }
  }
  if (o.task.kind === 'dy_comment') {
    const done = new Set(s.dyHistory?.[o.project.id])
    for (const r of s.protectedOrders || []) if (r.projectId===o.project.id && r.noteId) done.add(r.noteId)
    for (const previous of s.orders) {
      if (previous.project.id === o.project.id && previous.dyPending) done.add(previous.dyPending)
    }
    const dyAnswered: Record<string, string[]> = {}
    for (const c of s.contacts) {
      if (c.platform !== '抖音' || c.projectId !== o.project.id || (c.channel ?? 'comment') !== 'comment' ||
          done.has(c.noteId)) continue
      const hash = createHash('sha256').update(c.noteId + '|' + c.userId).digest('hex')
      ;(dyAnswered[c.noteId] ??= []).push(hash)
    }
    return { ...o, component, processedNotes: [...done], dyAnswered }
  }
  if (o.task.kind === 'dy_comment_dm') {
    const dyDmAnswered = [...new Set(s.contacts
      .filter(c => c.projectId === o.project.id && c.platform === '抖音' && c.channel === 'dm')
      .map(c => c.userId))]
    return { ...o, component, processedNotes: s.dyDmHistory?.[o.project.id] || [], ...book,
      ...(dyDmAnswered.length ? { dyDmAnswered } : {}) }
  }
  return component === o.component ? o : { ...o, component }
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
  issue: z.strictObject({
    op: z.string().min(1).max(80),
    code: z.string().min(1).max(100),
    detail: z.string().max(4096),
    noteId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/).optional(),
    commentId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/).optional(),
  }).optional(),
  status: z.enum(['running', 'done', 'paused', 'stopped', 'failed', 'waiting']),
  stats: z.record(z.string().regex(/^[a-zA-Z]\w{0,25}$/), z.int().nonnegative()).default({}),
  leads: z.array(leadSchema).max(100).default([]),
  mutual: mutualReceipt.optional(),
  recoverable: z.literal(true).optional(),
  tender: tenderReceipt.optional(),
  dy: z.strictObject({
    contact: dyContactReceipt.optional(),
    completed: z.string().regex(dyWorkId).optional(),
    pending: z.string().regex(dyWorkId).optional(),
    cancelled: z.string().regex(dyWorkId).optional(),
  }).optional(),
  xhs: z.strictObject({
    contact: contactReceipt.optional(),
    completed: z.string().regex(/^[a-f0-9]{24}$/).optional(),
    keywords: z.array(key).max(5).optional(),
  }).optional(),
})
export type Report = z.infer<typeof eventSchema>
const manualBinding = z.object({ id: ident, attempt: ident, owner: z.string().regex(/^[a-f0-9]{64}$/) })
function manualTarget(s: State, deviceId: string, data: unknown) {
  const { id, attempt, owner } = manualBinding.parse(data)
  const o = find(s.orders, id), a = o.attempts.at(-1)
  need(a?.deliveryOnly && a.id === attempt && o.deviceId === deviceId && a.deviceId === deviceId, '非本机最新收单批次')
  return { o, a: a!, owner, d: find(s.devices, deviceId) }
}

/** 第一次复用收件批次。只有显式领取上轮结算后的新编号才创建下一轮。 */
export function manualClaim(s: State, deviceId: string, data: unknown, now = Date.now()) {
  const { id, attempt, owner, agent } = manualBinding.extend({ agent: z.enum(agentNames).optional() }).parse(data)
  const o = find(s.orders, id), d = find(s.devices, deviceId)
  let a = need(o.attempts.at(-1), '尚未收单')
  const continuing = !!agent && attempt === nextManualAttempt(o, now)
  need(a.deliveryOnly && a.deviceId === deviceId && o.deviceId === deviceId &&
    (a.id === attempt || continuing), '非本机最新收单批次')
  need((s.deliveryOnly || o.protocol===2) && !o.control && now >= o.start && now < o.deadline, '不在手动领取窗口')
  if(o.protocol===2) {
    need(agent && !currentPermit(s,o,now) && !o.dyPending,'接入能力、账号或授权状态不符合要求')
    need(!a.manual || continuing || agent===a.manual.agent,'执行智能体与本轮归属不符')
  }
  if (a.manual && !continuing) {
    need(a.manual.owner === owner && a.status === 'running' && o.status === 'running', '该单已有执行对话或已结束')
  } else {
    need((o.status === 'waiting' || o.status === 'recovering') && (a.status === 'waiting' || continuing) && a.end && !o.stats.uncertain, '请等待收单确认或核对上次回执')
    const external = externalTender(o.task)
    const goal = orderGoal(o)
    need(external || goal.remaining || o.stats.invitations, '任务已达标')
    need(!s.orders.some(row => row !== o && row.attempts.some(t => t.deviceId === deviceId && t.manual?.owner === owner)),
      '每单请使用独立的项目新对话')
    need(eligible(o, d, s, now) && (externalTender(o.task) || d.profiles.includes(o.account.profile)) &&
      (!o.dependsOn || find(s.orders, o.dependsOn).status === 'done'), '账号、设备、前置任务或执行资源不可用')
    if (continuing) {
      if (o.status === 'recovering') {
        need(agent === 'DSH' && owner === a.manual?.owner && (o.recoveries ?? 0) < 3 && (o.recoverUntil || 0) > now,
          '自动续领仅限原 DSH 对话')
        o.recoveries = (o.recoveries || 0) + 1
        delete o.recoverUntil
      }
      a = { id: attempt, start: now, logs: [], status: 'running', deviceId, deliveryOnly: true }
      o.attempts.push(a)
    }
    // 首次领取/续领新轮时固定操作手册版本；已在执行中的旧 attempt 不改 ref。
    if (o.protocol!==2 && o.task.kind === 'xhs_leads' && !a.runbook) a.runbook = pickRunbookForClaim(s, o.task)!.ref
    const number = 1 + o.attempts.filter(t => t.manual).length
    a.manual = { owner, phase: external ? 'running' : 'claimed', claimed: now, updated: now, ...(external && { started: now }),
      ...(agent && { agent, number, base: goal.completed, total: goal.completed }) }
    if(o.protocol===2) {
      a.manual.phase='running'
      a.manual.started=now
      a.executorVersion=d.version
      bindPolicy(s,o)
      a.receipts=[]
      o.carried??={...o.stats}
      o.failures={home:0,author:0}
    }
    delete a.end
    o.step = 0
    o.status = a.status = 'running'
    o.message = (agent || 'DSH') + (external ? ' 已领取，正在自主采集' : ' 已领取第 ' + number + ' 轮，剩余 ' + goal.remaining)
    a.logs.push({ at: now, step: 0, message: o.message, phase: 'claimed' })
  }
  return need(forDevice(s, o, d), '请检查客户端版本')
}

export function manualPermit(s: State, deviceId: string, data: unknown, now = Date.now()) {
  const { o, a, owner, d } = manualTarget(s, deviceId, data)
  need(a.manual?.owner === owner && a.status === 'running' && o.status === 'running', '对话与本单不匹配或任务已结束')
  return { control: o.control || (now >= o.deadline ? 'stop' :
    d.paused || !profileReady(o.account, d) || (!externalTender(o.task) && !d.profiles.includes(o.account.profile)) ? 'pause' : undefined) }
}

export const manualEvent = eventSchema.extend({
  owner: manualBinding.shape.owner,
  tenders: agentTenders.optional(),
  readKeys: z.array(z.string().regex(/^[a-f0-9]{64}$/)).max(100).optional(),
  message: z.string().min(1).max(32768).refine(v => !/data:image\//i.test(v), '请只汇报文字'),
  phase: z.enum(['running', 'blocked', 'ready', 'done', 'finished', 'failed', 'stopped', 'paused']),
})
export type ManualEvent = z.infer<typeof manualEvent>
export function manualReport(s: State, deviceId: string, data: unknown, now = Date.now()) {
  const r = manualEvent.parse(data)
  const { o, a } = manualTarget(s, deviceId, r)
  need(!a.receipts,'本轮须按独立操作及证据协议汇报')
  const m = need(a.manual, '尚未领取')
  need(m.owner === r.owner, '对话不匹配')
  if (r.seq <= a.logs.length) return
  need(r.status === (['ready', 'blocked'].includes(r.phase) ? 'running' : r.phase === 'finished' ? 'done' : r.phase), '执行状态不一致')
  need(o.write || !(r.stats.sent || r.stats.posted || r.stats.followed), '本单只读')
  // 外部收集只记录实际回报。只有从原设备、原会话按序回传的明细才能计入。
  if (externalTender(o.task)) {
    need(!o.write && o.project.id === o.task.projectId && !r.tender && !r.readKeys && !r.leads.length &&
      !r.xhs && !r.dy && !Object.keys(r.stats).length, '请仅回传本单公告明细，数量由中台统计')
    need(r.phase !== 'ready' && r.phase !== 'finished', '外部收集请直接回报完成或中断')
    if (r.tenders) need(r.phase === 'running' || r.phase === 'done', '当前阶段不接受公告')
    if (r.phase === 'done') need(r.tenders, '完成时请提交公告明细，无新增请传空数组')
    if (o.control && r.status !== 'running') r.phase = r.status = o.control === 'pause' ? 'paused' : 'stopped'
    const reports = applyReport(s, deviceId, r, now, r.phase)
    m.started ??= m.claimed
    m.phase = r.phase
    m.updated = now
    m.total = o.stats.read || 0
    return reports
  }
  need(r.step < templates[o.task.kind].steps.length, '步骤超出本单范围')
  need(!r.tenders, '此任务不接受招投标线索')
  if (r.status === 'done') need((r.phase === 'finished' ? m.started : m.phase === 'ready') &&
    !r.stats.uncertain && !o.stats.uncertain, '流程未完成或提交结果不明')
  const goal = orderGoal(o)
  if (m.base !== undefined) {
    const count = r.stats[goal.metric] ?? goal.completed
    need(count >= goal.completed && count <= goal.target, '累计进度回退或超过目标')
    if (count !== goal.completed) {
      need(r.phase === 'running' && m.started, '只能在执行中提交新增成果')
      if (isCommentTask(o.task.kind) && o.task.kind !== 'xhs_mutual') need(r.xhs?.contact || r.dy?.contact,
        isCommentDmTask(o.task.kind) ? '缺少已核实的私信明细' : '缺少已核实的留言明细')
    }
    if (goal.metric === 'read' || r.readKeys?.length) {
      const keys = r.readKeys ?? []
      const previous = new Set(o.attempts.flatMap(t => t.readKeys || []))
      need((goal.metric !== 'read' || keys.length === count - goal.completed) && new Set(keys).size === keys.length &&
        keys.every(key => !previous.has(key)), '读取回执缺失或重复')
      if (keys.length) (a.readKeys ??= []).push(...keys)
    }
    if (r.status !== 'running' || r.phase === 'ready') {
      need(!o.stats.uncertain || r.stats.uncertain === 1, '请先核对未决提交')
    }
    if (!m.started && r.phase === 'running') m.started = now
  }
  // 停止指令和断网期间的回执可能交错。保留实际成果，停止优先于完成。
  if (o.control && r.status !== 'running') r.phase = r.status = o.control === 'pause' ? 'paused' : 'stopped'
  applyReport(s, deviceId, r, now, r.phase)
  m.phase = r.phase
  m.updated = now
  if (m.base !== undefined) {
    const { completed, remaining } = orderGoal(o)
    m.total = completed
    if (r.status === 'done' || r.status === 'failed') {
      if (o.stats.uncertain) o.status = 'review'
      else if (!remaining) o.status = 'done'
      else {
        o.status = 'waiting'
        if (now < o.deadline) m.nextAttempt = id()
        if (r.recoverable && r.phase === 'failed' && m.agent === 'DSH' && m.started && m.nextAttempt &&
            (o.recoveries ?? 0) < 3 && now + 15000 < o.deadline) {
          o.status = 'recovering'
          o.recoverUntil = Math.min(o.deadline, now + 90000)
        }
      }
    }
  }
}
export function report(s: State, deviceId: string, data: unknown, now = Date.now()) {
  applyReport(s, deviceId, eventSchema.parse(data), now)
}
function applyReport(s: State, deviceId: string, r: Report & Pick<ManualEvent, 'tenders'>, now: number, phase?: ManualEvent['phase']) {
  const o = find(s.orders, r.id),
    a = find(o.attempts, r.attempt)
  need(a.deviceId === deviceId, '无权回传')
  need(!a.receipts,'本轮须按独立操作及证据协议汇报')
  if (r.seq <= a.logs.length) return
  if (a.deliveryOnly && !phase) {
    need(!a.manual, '手动领取后请使用专用回传接口')
    need(['waiting', 'failed', 'paused', 'stopped'].includes(r.status) && !r.leads.length && !r.xhs && !r.dy &&
      !Object.keys(r.stats).length && r.step === 0, '仅下发的任务只能确认收单，不能回传执行结果')
  }
  need(
    a === o.attempts.at(-1) && a.status === 'running' && r.seq === a.logs.length + 1,
    '批次已结束或回传顺序不正确',
  )
  need(!r.leads.length || o.task.kind === 'dy_leads', '此模板不接受线索')
  const reports = r.tenders && acceptAgentTenders(s, o, r.tenders, now, r.seq)
  if (r.tender) {
    need(!a.deliveryOnly && o.task.kind === 'tender_research' && r.status === 'running', '此批次不接受公告')
    acceptTender(s, o, r.tender, now)
  }
  if (o.task.kind === 'tender_research' && !externalTender(o.task) && r.status === 'done')
    need(o.tenderNotices?.length && o.tenderProcessed?.length === o.tenderNotices.length, '还有公告未回传')
  if (isCommentTask(o.task.kind) && r.stats.sent !== undefined) {
    need(r.stats.sent >= (o.stats.sent || 0) && r.stats.sent <= (o.write ? o.task.limit : 0),
      isCommentDmTask(o.task.kind) ? '私信计数异常' : '留言计数异常')
    if (isDyCommentTask(o.task.kind) && r.stats.sent !== (o.stats.sent || 0))
      need(r.dy?.contact, isCommentDmTask(o.task.kind) ? '缺少已核实的私信明细' : '缺少已核实的抖音留言明细')
    if (o.task.kind !== 'dy_comment_dm' && o.task.kind !== 'xhs_mutual' && isCommentDmTask(o.task.kind) &&
        r.stats.sent !== (o.stats.sent || 0))
      need(r.xhs?.contact, '缺少已核实的私信明细')
  }
  if (isMutual(o.task.kind) && o.write && /-wintest$/.test(o.component) && o.component.localeCompare('1.0.69-wintest','en',{numeric:true})>=0) {
    for (const [key,action] of [['followed','follow'],['sent','message']]) {
      if (r.stats[key]!==undefined && r.stats[key] !== (o.stats[key] || 0))
        need(r.mutual?.action===action && r.mutual.result==='confirmed','互关进度缺少已核实的回执')
    }
  }
  if (r.mutual) {
    need(r.status === 'running' && (!phase || phase === 'running'), '仅执行中可提交互关明细')
    acceptMutual(s, o, a.id, r.mutual, r.stats)
  }
  if (r.xhs || r.dy) {
    const dm = isCommentDmTask(o.task.kind), dyReply = o.task.kind === 'dy_comment'
    need(o.write && !(r.dy && r.xhs) && (r.dy ? isDyCommentTask(o.task.kind) : isXhsCommentTask(o.task.kind)),
      '只有实发的评论或私信任务可更新处理记录')
    const { completed, contact } = r.dy ?? r.xhs!
    const keywords = r.xhs?.keywords
    if (r.dy?.cancelled) need(dyReply && !completed && !contact && !r.dy.pending && r.status === 'running' &&
      r.step === 3 && r.stats.uncertain === 0 && o.dyPending === r.dy.cancelled, '未提交的抖音作品不符')
    if (r.dy?.pending) {
      need(dyReply && !completed && !contact && r.status === 'running' && r.step === 3 && r.stats.uncertain === 1 &&
        !o.dyPending, '抖音留言待核对状态异常')
      o.dyPending = r.dy.pending
    }
    if (contact) {
      need(r.status === 'running' && (!phase || phase === 'running') && r.step === 4 &&
        r.stats.sent === (o.stats.sent || 0) + 1 && r.stats.uncertain === 0 &&
        !completed && !keywords, dm ? '私信记录必须对应本次新增的一条已核实私信' : '联系记录必须对应本次新增的一条已核实留言')
      need(!s.contacts.some(c => c.projectId === o.project.id && c.platform === o.account.platform &&
        (c.replyId === contact.replyId ||
          (dm && c.channel === 'dm' && c.userId === contact.userId) ||
          ((r.dy || c.orderId === o.id) && (c.commentId === contact.commentId ||
            (c.noteId === contact.noteId && c.userId === contact.userId))))), '联系记录重复')
      if (r.dy) {
        if (dyReply) {
          need(o.dyPending === contact.noteId, '抖音留言回执与待核对作品不符')
          need(!s.dyHistory?.[o.project.id]?.includes(contact.noteId), '抖音作品已处理')
        }
        need(s.contacts.filter(c => c.projectId === o.project.id && c.platform === '抖音' &&
          (c.channel ?? 'comment') === (dm ? 'dm' : 'comment') && c.noteId === contact.noteId).length <
          Number(o.task.params.perNoteLimit ?? dyPerWorkDefault),
          dm ? '超过单个作品私信上限' : '超过单个作品留言上限')
      }
      if (r.xhs && o.task.kind !== 'xhs_mutual') {
        const cap = Math.min(3, Number(o.task.params.perNoteLimit ?? 3))
        need(s.contacts.filter(c => c.projectId === o.project.id && c.platform === '小红书' &&
          (c.channel ?? 'comment') === (dm ? 'dm' : 'comment') && c.noteId === contact.noteId).length < cap,
          dm ? '超过单篇笔记私信上限' : '超过单篇笔记留言上限')
      }
      s.contacts.unshift(contactFor(o, a.id, r.stats.sent, contact, now))
    }
    if (completed) {
      if (r.dy) need(!o.dyPending && r.status === 'running' && !r.stats.uncertain, '抖音作品仍有未决提交')
      const index = dm
        ? r.dy ? (s.dyDmHistory ??= {}) : (s.xhsDmHistory ??= {})
        : r.dy ? (s.dyHistory ??= {}) : (s.xhsHistory ??= {})
      const history = (index[o.project.id] ??= [])
      if (!history.includes(completed)) history.push(completed)
    }
    if (keywords?.length && o.task.params.expandKeywords !== false) {
      const project = find(s.projects, o.project.id)
      project.xhsKeywords = [...new Set([...(project.xhsKeywords || []), ...keywords])]
        .filter(k => !project.keywords.includes(k)).slice(0, 200)
    }
  }
  if (o.dyPending && r.stats.uncertain === 0) {
    need(r.dy?.contact || r.dy?.cancelled, '请先核对未决抖音留言')
    delete o.dyPending
  }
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
  if (o.task.kind !== 'tender_research')
    for (const [k, v] of Object.entries(r.stats)) if (!['leads', 'duplicates'].includes(k)) o.stats[k] = v
  if (o.task.kind === 'screen') {
    if (r.stats.quotaUnknown === 1) delete o.stats.quota
    else if (r.stats.quota !== undefined) delete o.stats.quotaUnknown
  }
  const expiredStop = o.control === 'stop' && o.message.includes('执行窗口已结束')
  a.logs.push({ at: now, step: r.step, message: r.message, ...(phase && { phase }), ...(r.issue && { issue: r.issue }) })
  o.step = r.step
  o.message = r.message
  if (r.status !== 'running') {
    a.end = now
    o.status = a.status = r.status
    if (now >= o.deadline && (expiredStop || r.status==='stopped' && !o.control)) {
      const goal=orderGoal(o)
      o.status = o.stats.uncertain ? 'review' : !goal.remaining ? 'done' : goal.completed ? 'partial' : 'expired'
    }
    o.control = undefined
  }
  return reports
}
