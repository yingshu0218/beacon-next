import { douyinWorkSnapshot } from './douyin-work.ts'
import { xhsProtections } from './xhs-work.ts'
import { clearOrders, expireOrders } from './history.ts'
import { canSupplement, currentGoal, dailyChannel, dailyGoalProgress, dailyProgressIndex, dayKey } from './daily-goals.ts'
import { checkSupplement } from './daily-history.ts'
import { checkArchive, dailyChannelSchema, dailySchema, executionTask,
  orderBinding, organizeTasks, syncAvailability, syncDailyGoals, validateDaily, validateGovernance } from './task-governance.ts'
import { unfollowCandidates, unfollowParams } from './unfollow.ts'
import { directoryReady, isSocialTask, isUnfollow } from './model.ts'
import { acceptMutual, canRecoverSession, greetingBudget, hasCurrentRecoveryResult, isMutual, mutualParams, mutualHistory, mutualReceipt } from './mutual.ts'
import { settleGreetings } from './settlement.ts'
import { createHash } from 'node:crypto'
import { normalizeWorkDir, overlaps, projectTaskDirectory, taskDirectory } from './workspace.ts'
import { pendingCheck } from './diagnostics.ts'
import { resolveAccounts, screenCriteria, taskAccounts } from './accounts.ts'
import { dyProfileId, xhsProfileId } from './acquisition.ts'
import { province, saveTender } from './tender-save.ts'
import { acceptAgentTenders, acceptTender, agentTenders, collectionBrief, tenderFilters, tenderReceipt } from './tender-task.ts'
import { runbookByRef } from './runbook.ts'
import { z } from 'zod'
import { contactFor, contactReceipt, dyContactReceipt, dyWorkId } from './contacts.ts'
import { currentPermit, socialIssue, unstartedSuccessor } from './task-protocol.ts'
import { bindPolicy, composePolicy, composeTaskPreview, channelTasks } from './policy.ts'
import {
  agentNames, requiresWrite, missingWrite,
  mutualReview,
  externalTender,
  isLegacyDm, legacyDyReply,
  handlesOnWork, isCommentOutreach,
  isCommentTask,
  isDyCommentTask,
  isXhsCommentTask, usesXhsFlow, compatibleNodes, defaultTaskLimit,
  dyPerWorkDefault, dyDmPerWorkDefault, dyChannels, dyStages,
  orderGoal,
  nextManualAttempt, recoveryCount, recoveryLimit, hasRoundWork, pendingDyHandoff,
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
const taskSchema = z.object({
  daily: dailySchema.optional(),
  archived: z.boolean().optional(),
  archivedAt: z.number().optional(),
  canonicalTaskId: key.optional(),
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
  nodes: z.array(z.unknown()).refine(compatibleNodes,'旧流程有额外条件或时间限制，须先人工转换为业务规则').default([]).transform(()=>[]),
  version: z.int().optional(),
}).transform(task => ({ ...task, limit: task.limit ?? defaultTaskLimit(task.kind) }))
const dyMode=z.enum(['comment','dm','comment_dm','dm_comment'])
const dyCount=z.int().min(1).max(500)
const scope = {
  dyChannels:dyMode.optional(),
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
export const dateKey = dayKey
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

class ScheduleUnavailable extends Error {}
const authorizationRequired = '此任务须在中台明确授权真实提交后才能执行'
function snapshots(s: State, p: RunScope, now: number, planId?: string): Order[] {
  const task = find(s.tasks, p.taskId),
    project = find(s.projects, task.projectId)
  need(!task.archived,'已归档任务不能派单')
  need(!requiresWrite(task.kind) || p.write === true, authorizationRequired)
  need(!task.migrationHold,task.migrationHold||'请先核对任务迁移条件')
  if (isCommentTask(task.kind)) {
    need(project.purpose === 'acquisition' || (!project.purpose && task.kind === 'xhs_leads'), '请确认该项目属于获客类')
  }
  const accounts = resolveAccounts(project, task, p.accountIds)
  if (p.write && accounts.length > 1) need(p.accountIds, '请明确确认本次提交使用的全部账号')
  if(p.dyChannels) need(isDyCommentTask(task.kind),'仅抖音评论区任务可指定渠道')
  // 未带渠道字段的既有计划只保留原模板的单一授权。
  const mode=p.dyChannels??(planId?(task.kind==='dy_comment_dm'?'dm':'comment'):dyChannels(task))
  const stages=channelTasks(s,task,mode)
  const batchId = accounts.length * stages.length > 1 ? id() : undefined
  return accounts.flatMap(account=>{
    const rows=stages.map(stage=>snapshot(s,p,now,stage,project,account,planId,batchId))
    if(isDyCommentTask(task.kind)) rows.forEach((row,index)=>{
      row.dyStage={mode,index}
      if(stages.length>1) row.task.name+=' · '+(index+1)+'/'+stages.length+' '+(row.task.kind==='dy_comment'?'留言':'私信')
      if(index) {
        row.dependsOn=rows[index-1].id
        row.message='等待本账号上一渠道完成'
      }
    })
    return rows
  })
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
  const legacyPool=task.kind==='dy_comment' && p.write && !!planId && !s.plans.find(x=>x.id===planId)?.dyGenerated
  const generated=task.kind==='dy_comment' && !legacyPool
  const unified=generated || task.kind==='dy_comment_dm' && (!planId || !!p.dyChannels)
  const deviceId = account.deviceId || p.deviceId
  const device = deviceId ? find(s.devices, deviceId) : undefined
  // 已授权计划按原账号和窗口生成快照。目录只在领取时决定可用性，不能因一次缺项禁用整个计划。
  const plannedSocial=!!planId && isSocialTask(task.kind)
  const profileMatches=(d:Device)=>plannedSocial || d.profiles.includes(account.profile)
  // 未绑定设备时优先选当前可见账号的组件，其余设备仅用于确定快照版本。
  const candidates=plannedSocial && !device ? [...s.devices].sort((a,b)=>
    Number(b.profiles.includes(account.profile))-Number(a.profiles.includes(account.profile))) : s.devices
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
    profileMatches(d) && hasExecutor(d, task)
  const testDevice = !device && isUnfollow(task.kind)
    ? candidates.find(d=>d.canDeliver && d.canWorkspace && (!p.group || d.group===p.group) &&
        profileMatches(d) && !profileTaken(s,account,d.id) &&
        componentFor(s,d)?.files.includes('unfollow-flow.js'))
    : !device && task.kind==='dy_inbox'
    ? candidates.find(d=>d.canDeliver && d.canWorkspace && (!p.group || d.group===p.group) &&
        profileMatches(d) && !profileTaken(s,account,d.id) &&
        componentFor(s,d)?.files.includes('dy-notices.js'))
    : !device && isMutual(task.kind)
    ? candidates.find(d=>d.windowsTest && d.canDeliver && (!p.group || d.group===p.group) && profileMatches(d) &&
        !profileTaken(s,account,d.id) && componentFor(s,d))
    : !device && isDyCommentTask(task.kind)
    ? candidates.find(d => (!p.group || d.group === p.group) && profileMatches(d) &&
        !profileTaken(s, account, d.id) && componentFor(s, d)?.files.includes('dy-comments.js') &&
        (!unified || !p.write || componentFor(s,d)?.files.includes('dy-reply.js')) &&
        (s.deliveryOnly ? d.canDeliver : hasExecutor(d, task)))
    : !s.deliveryOnly && !device && task.dshModel
    ? candidates.find(d => d.windowsTest && d.autoUpdate && matches(d) && componentFor(s, d)?.dshAuto)
    : undefined
  const fallback=plannedSocial && !device && !testDevice && !componentFor(s,undefined) ?
    candidates.find(d=>(!p.group || d.group===p.group) && !profileTaken(s,account,d.id) && componentFor(s,d)?.taskProtocol===2) : undefined
  const component=componentFor(s,device || testDevice || fallback)
  if(plannedSocial && !component) throw new ScheduleUnavailable('等待执行设备上报可用组件')
  const selected = need(component, '当前没有已发布的执行组件')
  const version = selected.version
  const supportsDirectory = s.deliveryOnly || selected.taskWorkspace
  need(!task.workDir || supportsDirectory, '执行组件不支持指定运行目录，请更新组件后再派单')
  if (!tender && !s.deliveryOnly && task.mode === 'dsh') {
    need(supportsDirectory && selected.dshAgent, '执行组件不支持 DSH 文件接入，请先更新组件')
    if (task.dshModel) {
      need(selected?.dshAuto, '执行组件不支持 DSH 自动调用，请更新组件或核对锁定版本')
      const candidates = device ? [device] : s.devices
      const ready=candidates.some(d => componentFor(s, d)?.version === version && matches(d))
      if(plannedSocial && !ready) throw new ScheduleUnavailable('等待设备恢复所选模型')
      need(ready,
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
  need(deadline > now, '执行窗口已经结束')
  need(!p.write || task.kind !== 'dy_leads', '抖音评论采集只允许读取')
  if(task.kind==='dy_inbox') {
    need(s.deliveryOnly && !p.write && !p.offline,'抖音私信巡检仅支持在线只读领取')
    need(dyProfileId(account.account)===account.account && (!device || profileMatches(device)),'请核对抖音个人主页用户 ID 和 Profile')
    need(selected.taskProtocol===2 && selected.files.includes('dy-inbox.js'),'请使用支持抖音私信巡检的客户端')
    need(selected.files.includes('dy-notices.js'),'请升级至支持抖音评论回复巡检的客户端')
    task={...task,params:{includeReplies:true}}
  }
  if (isDyCommentTask(task.kind)) {
    const dyDm = task.kind === 'dy_comment_dm'
    need(task.mode !== 'script', dyDm ? '评论区私信任务需要 Agent 判断意向并生成私信' : '抖音留言任务需要 Agent 根据项目资料和原评论生成回复')
    need(dyProfileId(account.account) === account.account, '请核对抖音个人主页用户 ID')
    if (device) need(profileMatches(device), '所选设备上找不到绑定的抖音 Profile')
    if(task.params.strictKeywords) need(task.params.keyword || project.keywords.length, '限定检索时请指定关键词')
    if(legacyPool) need(project.dyReplies?.length,'旧计划缺少原授权话术，请重新保存计划')
    if(unified && p.write && !planId) need(selected.files.includes('dy-reply.js'),'请升级至支持统一抖音评论区获客的客户端')
    need(selected.files.includes('dy-comments.js'), '请更新支持抖音评论区获客的客户端或选择已更新的设备')
  }
  if (isUnfollow(task.kind)) {
    need(task.mode !== 'script' && !p.offline, '取消关注需要在线 Agent 和实时授权')
    need(selected.files.includes('unfollow-flow.js') && selected.taskProtocol===2, '请使用支持取消关注的客户端')
    need(!device || profileMatches(device), '请核对执行设备和 Profile')
    const parseId=task.kind==='dy_unfollow'?dyProfileId:xhsProfileId
    need(parseId(account.account)===account.account, '请核对个人主页用户 ID')
  }
  if (isMutual(task.kind)) {
    paramsForMutual(task.params)
    task={...task,params:mutualParams(task.params,task.limit)}
    need(task.mode !== 'script' && (!device || profileMatches(device)), '请核对互关账号和执行模式')
  }
  if (usesXhsFlow(task.kind)) {
    need(task.mode !== 'script', '请为小红书获客任务选择 Hermes、DSH、WorkBuddy 或本地 Agent')
    need(xhsProfileId(account.account) === account.account, '请在项目中核对小红书个人主页用户 ID')
    if (device) need(profileMatches(device), '所选设备上找不到绑定的小红书 Profile，请核对账号配置')
    if (isXhsCommentTask(task.kind) && (task.params.strictKeywords || task.params.expandKeywords===false))
      need(task.params.keyword || project.keywords.length, '限定检索时请指定关键词')
    need(s.deliveryOnly || selected.files.includes('xhs-comments.js'),
      '该组件仍为旧版评论采集，请先更新评论区获客组件')
  }
  composePolicy(s,task,p.write)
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
    ...(unified && {dyGenerated:true as const}),
    batchId,
    task: { ...executionTask(task), accountIds: [account.account], params,
      ...(supportsDirectory && task.autoWorkDir ? {workDir:taskDirectory(task)} : {}) },
    // 只下发本次研判用到的客户资料，不携带其他平台的账号、话术或拓展词。
    project: tender ? {
      id: project.id, name: project.name, purpose: project.purpose, description: project.description, audience: project.audience,
      keywords: params.keywords as string[], accounts: [],
    } : isDyCommentTask(task.kind)
      ? { ...project, dyReplies:legacyPool?project.dyReplies:undefined, xhsReplies: undefined, xhsKeywords: undefined, accounts: [account] }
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

const limitedSchema=z.strictObject({
  ...scope,op:z.literal('runLimited'),account:key.optional(),accountIds:z.tuple([key]).optional(),
  channel:dailyChannelSchema,dyChannels:z.never().optional(),limit:z.int().positive(),
  dailyGoalId:key,taskVersion:z.int().positive(),dailyGoalRevision:z.int().positive(),
  minutes:z.int().min(10).max(1440).default(60),
  expectedDeviceId:z.string().max(200).optional(),expectedProfile:z.string().max(200).optional(),
  expectedAllocatable:z.int().nonnegative().optional(),
})
function runLimited(s:State,body:Record<string,unknown>,now:number) {
  const p=limitedSchema.parse({...body,start:body.start===undefined?now:body.start})
  const account=need(p.account??p.accountIds?.[0],'请明确指定一个补量账号')
  need(account!=='all' && !(p.account && p.accountIds),'请只指定一个补量账号')
  const t=find(s.tasks,p.taskId)
  need(canSupplement(t.kind),'取消关注、巡检和招投标任务不支持差额补量')
  need(t.version===p.taskVersion,'任务已更新，请刷新后再补量')
  need(dayKey(p.start)===dayKey(now),'仅可补当日指标，请刷新')
  need(isDyCommentTask(t.kind)===(p.channel!=='primary'),'请核对补量渠道')
  const binding=find(s.projects,t.projectId).accounts.find(a=>a.platform===templates[t.kind].platform && a.account===account)
  if(p.expectedDeviceId!==undefined || p.expectedProfile!==undefined)
    need(binding && (p.expectedDeviceId===undefined || p.expectedDeviceId===(binding.deviceId??'')) &&
      (p.expectedProfile===undefined || p.expectedProfile===binding.profile),'账号绑定已变化，请刷新后重新确认')
  // 必须完整经过原模板的迁移锁、mutualParams、设备、账号及规范检查，不能先改小 limit。
  const [o]=snapshots(s,{...p,accountIds:[account],dyChannels:p.channel==='primary'?undefined:p.channel},now)
  need(p.limit<=o.task.limit,'补量超过本渠道单批上限')
  const goal=need(currentGoal(s,t,dayKey(now),account,p.channel),'当日指标已失效，请刷新')
  const history=checkSupplement(s,t,account,p.channel,now)
  need(goal.id===p.dailyGoalId && goal.revision===p.dailyGoalRevision,'指标已变化，请刷新')
  let initial=true
  const {allocatable}=dailyProgressIndex(s,[goal],undefined,()=>{initial=false}).get(goal.id)!
  const expected=p.expectedAllocatable??goal.allocatableAtRevision
  need((expected===undefined || expected===allocatable) && p.limit<=allocatable,
    '可补量已变化，请刷新。当前剩余 '+allocatable)
  if(t.kind==='xhs_comment_dm' || t.kind==='xhs_mutual') {
    const budget=need(greetingBudget(s,o,now),'今日打招呼额度不可用，请刷新')
    need(budget.day===goal.day,'今日打招呼额度不可用，请刷新')
    if(t.kind==='xhs_mutual') need(!budget.reached && budget.remaining>0,
      budget.reached?'今日打招呼已达限':'今日打招呼额度已被占满，请先核对待核私信')
    else {
      need(p.limit<=budget.remaining,'新增关注上限等于本单私信目标，当日打招呼仅剩 '+budget.remaining+' 个名额，请刷新')
      o.stats.followSlots=p.limit
    }
  }
  o.task.limit=p.limit
  composePolicy(s,o.task,o.write)
  o.dailyLimited=true
  o.dailyKind=initial?'initial':'supplement'
  if(history.length) o.dailyHistory=history
  return o
}

function checkReallocation(s:State,t:Task,o:Order,start:number,goalId:string|undefined,now:number) {
  const channel=dailyChannel(o.task.kind)
  const goal=currentGoal(s,t,dayKey(start),o.account.account,channel)
  if(!goal || goal.id!==goalId || dayKey(start)<dayKey(now))
    throw Error('目标日没有有效指标，不能重新安排补量单')
  const history=checkSupplement(s,t,o.account.account,channel,now,o.id)
  need(o.task.limit<=dailyGoalProgress(s,goal,o.id).allocatable,'目标日剩余可补量不足，请刷新')
  if(o.task.kind==='xhs_comment_dm' && !o.attempts.length)
    need(o.task.limit<=greetingBudget(s,o,start)!.remaining,'目标日打招呼名额不足，请刷新')
  if(o.task.kind==='xhs_mutual') need(greetingBudget(s,o,Math.max(start,now))?.remaining,'目标日打招呼名额不足，请刷新')
  if(history.length) o.dailyHistory=history
}

function governTask(s:State,input:Record<string,unknown>,now:number) {
  const t=find(s.tasks,key.parse(input.taskId??input.id))
  if(input.taskVersion!==undefined) need(t.version===input.taskVersion,'任务已更新，请刷新')
  const next={...t,version:t.version+1}
  switch(input.op) {
    case 'archiveTask': {
      if(t.archived) return
      checkArchive(s,t)
      next.archived=true
      next.archivedAt=now
      break
    }
    case 'restoreTask':
      if(!t.archived) return
      next.archived=false
      next.archivedAt=undefined
      break
    case 'setCanonicalTask':
      next.canonicalTaskId=key.nullable().parse(input.canonicalTaskId)??undefined
      break
    case 'setTaskDaily':
      next.daily=dailySchema.parse(input.daily)
      break
  }
  validateGovernance(s,next,input.op==='restoreTask')
  Object.assign(t,next)
}
export function command(s: State, body: unknown, now = Date.now(), mode?: 'offline-task') {
  const input = z.looseObject({ op: key, id: str }).parse(body)
  const { op, id: ref } = input
  // 仅离线迁移可跳过调度。模式来自调用方，不读请求体。
  if (mode === 'offline-task') need(op === 'task', '离线迁移只允许新建模板')
  let created: Order[] = []
  switch (op) {
    case 'xhsFollowUp': {
      const update=z.strictObject({op:z.literal('xhsFollowUp'),id:key,previous:z.int().nonnegative(),
        replied:z.boolean(),handled:z.boolean(),converted:z.boolean()}).parse(body)
      const c=need(s.contacts.find(c=>c.id===update.id && c.platform==='小红书' && !c.corrected),'请核实有效的小红书联系记录')
      need((c.followUp?.updatedAt??0)===update.previous,'跟进记录已变化，请刷新后核实')
      c.followUp={replied:update.replied,handled:update.handled,converted:update.converted,updatedAt:Math.max(now,update.previous+1)}
      break
    }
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
      for(const t of s.tasks) if(t.projectId===project.id && !t.archived && t.daily?.enabled) validateDaily(project,t)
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
      if (mode === 'offline-task') need(!t.id, '离线迁移只允许新建模板')
      const project = find(s.projects, t.projectId)
      const old = s.tasks.find((task) => task.id === t.id)
      need(t.archived===undefined || t.archived===!!old?.archived,'请使用归档或恢复命令')
      t.archived=old?.archived
      t.archivedAt=old?.archivedAt
      t.daily??=old?.daily
      t.canonicalTaskId??=old?.canonicalTaskId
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
        } else {
          need(t.limit <= 20, '每轮最多研判 20 份公告')
          t.params = tenderFilters.parse(t.params)
        }
        t.dshModel = undefined
        t.accountIds = undefined
      }
      if(t.kind==='dy_inbox') {
        need(t.mode!=='script' && t.limit===1,'私信巡检由 Agent 领取，每账号巡检一次')
        t.params=z.strictObject({}).parse(t.params)
      }
      if (isUnfollow(t.kind)) {
        need(t.mode !== 'script', '取消关注需要 Agent 执行')
        t.params=unfollowParams.parse(t.params)
      }
      if (isMutual(t.kind)) {
        t.params=mutualParams(t.params,t.limit)
        need(t.mode !== 'script' && typeof t.params.message === 'string' && t.params.message.trim() &&
          typeof t.params.criteria === 'string' && t.params.criteria.trim(), '互关需要 AI、筛选要求和私信语义参考')
      }
      if (t.kind === 'screen' && t.params.companies !== undefined) {
        t.params.companies = companies.parse(t.params.companies)
      }
      if (isCommentTask(t.kind) || isMutual(t.kind)) {
        const dy = isDyCommentTask(t.kind)
        need(project.purpose === 'acquisition' || (!dy && !project.purpose),
          templates[t.kind].platform + '获客任务仅适用于获客类项目')
        need(t.mode !== 'script', '获客任务需要 Hermes、DSH、WorkBuddy 或本地 Agent 判断')
        const xhsCommentParams = {
          keyword:key.optional(), criteria:z.string().trim().max(3000).optional(),
          ...(t.kind==='xhs_leads'?{replyHint:z.string().trim().max(1000).optional()}:{message:z.string().trim().max(1000).optional()}),
          strictKeywords:z.boolean().optional(),
          perNoteLimit: z.int().min(1).max(3).default(3),
          expandKeywords: z.boolean().default(true),
        }
        t.params = dy ? z.strictObject({
          keyword: key.optional(),
          criteria: z.string().trim().max(3000).optional(),
          message:z.string().trim().max(1000).optional(),
          ...(t.kind==='dy_comment'?{
            dyChannels:dyMode.default('comment'),dmLimit:dyCount.default(t.params.dyChannels==='dm'?t.limit:10),
            dmPerNoteLimit:dyCount.default(dyDmPerWorkDefault),replyHint:z.string().trim().max(1000).optional(),
          }:{}),
          strictKeywords:z.boolean().optional(),
          perNoteLimit: dyCount.default(t.kind==='dy_comment_dm'?dyDmPerWorkDefault:dyPerWorkDefault),
        }).parse(t.params) : isMutual(t.kind) ? z.looseObject({
          keyword: key.optional(),
          expandKeywords: z.boolean().default(true),
          target: key.optional(),
          strictKeywords:z.boolean().optional(),
          targets: z.array(key).max(500).optional(),
          criteria: z.string().max(3000).optional(),
          message: z.string().max(1000).optional(),
        }).parse(t.params) : z.object(xhsCommentParams).parse(t.params)
      }
      if(t.kind==='chat') {
        const {contentMode:mode,reply,replies}=t.params
        if(mode==='pool') z.array(z.string().trim().min(1).max(1000)).min(1).max(100).parse(replies)
        else if(mode!=='context') need((!mode||mode==='fixed') && typeof reply==='string' && reply.trim(),'请提供已批准的回复原文')
      }
      for(const k of ['allowNewCompany','allowFollowUp','strictKeywords'])
        if(t.params[k]!==undefined) z.boolean().parse(t.params[k])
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
      const next={...t,version:prev+1}
      validateGovernance(s,next)
      const preview=composeTaskPreview(s,next,false)
      if(input.previewHash) need(input.previewHash===preview.hash,'适用规范或任务条件已变化，请重新预览差异')
      put(s.tasks, { ...t,migrationHold:undefined, dshModel: t.mode === 'dsh' ? t.dshModel : undefined,
        accountIds: t.accountIds, workDir, autoWorkDir, version: prev + 1 })
      // 不把旧项目或旧模板的计划授权转移给新目标，即便两个平台的账号标识相同。
      if (changed) {
        for (const plan of s.plans) if (plan.taskId === t.id) plan.enabled = false
      }
      break
    }
    case 'organizeTasks':
      organizeTasks(s,body,now)
      break
    case 'archiveTask':
    case 'restoreTask':
    case 'setCanonicalTask':
    case 'setTaskDaily':
      governTask(s,input,now)
      break
    case 'runLimited':
      created=[runLimited(s,body as Record<string,unknown>,now)]
      s.orders.unshift(...created)
      break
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
      const planned=find(s.tasks,p.taskId)
      need(!planned.archived,'已归档任务不能创建计划')
      if(isDyCommentTask(planned.kind)) {
        p.dyChannels??=previous?.taskId===p.taskId?(previous.dyChannels??(planned.kind==='dy_comment_dm'?'dm':'comment')):dyChannels(planned)
        dyStages(planned,p.dyChannels)
      }
      if (p.enabled) {
        const orders = snapshots(s, { ...p, start: p.repeat === 'once' ? p.start : Math.max(p.start, now) }, now)
        p.accountIds = [...new Set(orders.map((o) => o.account.account))]
      }
      const dyGenerated=s.tasks.find(t=>t.id===p.taskId)?.kind==='dy_comment'
      put(s.plans, { ...p,...(dyGenerated && {dyGenerated:true as const}),migrationHold:undefined, accountIds: p.accountIds })
      break
    }
    case 'move': {
      const o = find(s.orders, ref)
      need(!missingWrite(o), authorizationRequired)
      need(['scheduled', 'queued'].includes(o.status) && !o.attempts.length, '已领取，不能移动')
      const start = z.int().positive().parse(input.start)
      need(start + o.minutes * 60_000 > now, '这个时段已经结束')
      const t=find(s.tasks,o.task.id)
      need(!t.archived,'已归档任务不能改期')
      const binding=orderBinding(s,t,o,start,now)
      if(o.dailyLimited) checkReallocation(s,t,o,start,binding.dailyGoalId,now)
      if(binding.dailyGoalId || o.dailyGoalId || o.businessDay) Object.assign(o,binding)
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
        if(action==='stop') o.stopReason='user'
        if (o.status === 'running') {
          if(o.control==='stop' && action==='pause') break
          o.control = action
          o.message = '已请求' + (action === 'pause' ? '暂停' : '停止') + '，等待客户端确认'
        } else {
          if(isDyCommentTask(o.task.kind)) {
            delete o.recoverUntil
            const manual=o.attempts.at(-1)?.manual
            if(manual) delete manual.nextAttempt
          }
          o.status = action === 'stop' ? 'stopped' : 'paused'
          o.message = action === 'stop' ? '已停止' : '已暂停'
        }
      } else {
        const task=s.tasks.find(t=>t.id===o.task.id)
        need(task && !task.archived, '原模板已归档或移除，不能重派')
        need(!missingWrite(o), authorizationRequired)
        need(o.protocol===2 && !o.hold && now<o.deadline,'旧单、已过期或待核实的执行单不能重派')
        if(o.dailyLimited && ['failed','stopped','skipped'].includes(o.status))
          checkReallocation(s,need(task,'原模板不存在'),o,o.start,o.dailyGoalId,now)
        if (o.attempts.length) {
          need(now<o.deadline && !o.control && !o.hold && !o.stats.uncertain && !o.dyPending,
            '执行窗口已结束，或仍需核对停止原因与未决操作')
          const a=o.attempts.at(-1)!
          need(a.end && !externalTender(o.task) && hasRoundWork(o),
            '原单当前无法恢复或已经达标')
          need(action==='resume'?o.status==='paused':['review','waiting','failed'].includes(o.status),'当前状态不能接续')
          if (a.manual) {
            need(a.deliveryOnly,'公告清单的自动研判不可转为手动续领')
            a.manual.nextAttempt ??= id()
            o.status='waiting'
          } else o.status=a.status==='waiting'?'waiting':'queued'
          o.message=pendingDyHandoff(o)?'已达标，待续领确认交接，无新增额度':'原授权窗口内恢复，保留已核实成果'
          break
        }
        need(
          action === 'resume'
            ? o.status === 'paused'
            : ['waiting', 'failed', 'stopped', 'skipped'].includes(o.status),
          '当前状态不能执行这个操作',
        )
        o.control = undefined
        delete o.stopReason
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
  if (mode !== 'offline-task') tick(s, now)
  return created
}
export function tick(s: State, now = Date.now()) {
  s.now = now
  expireOrders(s,now)
  const goals=syncDailyGoals(s,now)
  for (const d of s.devices) {
    const current = d.diagnostics?.[0]
    if (current && pendingCheck(current) && now >= current.deadline)
      Object.assign(current, { status: 'failed', updated: now, error: 'expired' })
  }
  s.pending = s.pending.filter((p) => p.expires > now)
  for (const p of s.plans.filter((p) => p.enabled && !p.migrationHold)) {
    const task = s.tasks.find(t => t.id === p.taskId)
    if (task && requiresWrite(task.kind) && p.write !== true) {
      p.enabled = false
      p.migrationHold = authorizationRequired
      continue
    }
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
    } catch (error) {
      if(error instanceof ScheduleUnavailable) continue // 整批保留原授权窗口，下一次 tick 重查
      p.migrationHold=(error as Error).message
      p.enabled = false
    }
  }
  const configured=new Set(s.tasks.filter(t=>t.daily?.enabled && !t.archived).map(t=>t.canonicalTaskId??t.id))
  for (const o of s.orders) {
    if(configured.size && !o.dailyGoalId && !o.attempts.length && ['queued','scheduled'].includes(o.status)) {
      const t=s.tasks.find(t=>t.id===o.task.id)
      if(t && configured.has(t.canonicalTaskId??t.id) && dayKey(o.start)>=dateKey(now)) {
        const binding=orderBinding(s,t,o,o.start,now)
        if(binding.dailyGoalId) Object.assign(o,binding)
      }
    }
    // 旧单保留已结束的记录。未结单不再派发，运行中的客户端仍可回传收尾回执。
    if (missingWrite(o) && (active(o) || o.status === 'waiting')) {
      if (o.status === 'running') o.control = 'stop'
      else o.status = 'stopped'
      o.message = authorizationRequired
      continue
    }
    if(hasCurrentRecoveryResult(s,o,now))o.recoveryStreak=0
    if (o.status === 'running' && now >= o.deadline && !o.control) {
      o.control = 'stop'
      o.message = '执行窗口已结束，等待设备确认'
    }
    if (['scheduled', 'queued'].includes(o.status) && now >= o.deadline) {
      o.status = 'skipped'
      o.message = '超出执行窗口'
    }
    if (o.status === 'scheduled' && o.start <= now) o.status = 'queued'
    if(o.write && (o.task.kind==='xhs_mutual' || o.task.kind==='xhs_comment_dm') && o.start<=now &&
      ['running','queued','waiting','recovering'].includes(o.status) && greetingBudget(s,o,now)?.reached) {
      settleGreetings(o,now)
    }
  }
  syncAvailability(s,goals,now)
}
// Windows 测试版随整包升级。只在交给客户端的副本上使用新版，原单保留创建时的版本。
function executionComponent(s: State, o: Order, d: Device, deliveryOnly = s.deliveryOnly) {
  if(o.task.kind==='dy_inbox' && o.task.params.includeReplies && !componentFor(s,d)?.files.includes('dy-notices.js')) return
  if(o.task.kind==='dy_inbox' && !componentFor(s,d)?.files.includes('dy-inbox.js')) return
  if (isUnfollow(o.task.kind) && !componentFor(s,d)?.files.includes('unfollow-flow.js')) return
  if (isDyCommentTask(o.task.kind) && !componentFor(s, d)?.files.includes('dy-comments.js')) return
  if(o.write && (o.dyGenerated || o.task.kind==='dy_comment' && !legacyDyReply(o)) && !componentFor(s,d)?.files.includes('dy-reply.js')) return
  if (!o.component.endsWith('-wintest')) {
    const installed=componentFor(s,d)
    if(o.protocol===2 && installed?.taskProtocol===2 && d.version===installed.version &&
      (d.autoUpdate||d.version===o.component)) return installed.version
    return o.component
  }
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
  if (usesXhsFlow(o.task.kind) && !installed.files.includes('xhs-comments.js')) return
  if (isDyCommentTask(o.task.kind) && !installed.files.includes('dy-comments.js')) return
  return installed.version
}
function eligible(o: Order, d: Device, s: State, now: number, ignoreLocks=false) {
  if(o.status==='queued' && greetingBudget(s,o,now)?.remaining===0)return false
  if (o.hold || o.protocol!==2 || d.taskProtocol!==2 || (s.schemaVersion===2 && componentFor(s,d)?.taskProtocol!==2)) return false
  if (d.diagnostics?.[0]?.status === 'running') return false
  if (!online(d, now) || (!isSocialTask(o.task.kind) && now-d.lastSeen>=45000) || d.paused || (o.deviceId && o.deviceId !== d.id) || (o.group && o.group !== d.group))
    return false
  if (!profileReady(o.account, d)) return false
  if(isSocialTask(o.task.kind)) {
    const project=s.projects.find(p=>p.id===o.project.id)
    const account=project && taskAccounts(project,{kind:o.task.kind}).find(a=>a.account===o.account.account)
    if(!account || account.profile!==o.account.profile || account.deviceId && account.deviceId!==d.id ||
      !directoryReady(d,now) || !d.profiles.includes(o.account.profile)) return false
  }
  const tender = o.task.kind === 'tender_research'
  if ((!tender || externalTender(o.task)) && (!d.canDeliver || !d.canWorkspace)) return false
  if (externalTender(o.task)) {
    if (!s.deliveryOnly || !hasExecutor(d, o.task) || o.deviceId !== d.id || o.write || o.offline) return false
  } else if (tender) {
    if (!o.tenderNotices?.length || !d.tenderAccess?.projects.includes(o.project.id) ||
      componentFor(s, d)?.version !== d.version || !d.dshAgent) return false
  } else if ((d.profiles.length || d.tenderAccess) && !d.profiles.includes(o.account.profile)) return false
  if (!o.deviceId && profileTaken(s, o.account, d.id)) return false
  if (o.workDir && !d.canWorkspace) return false
  if (!executionComponent(s, o, d)) return false
  if (!s.deliveryOnly && !tender) {
    if (o.task.dshModel && !o.deviceId && !d.autoUpdate && d.component && d.component !== o.component) return false
    if (!hasExecutor(d, o.task)) return false
  }
  if(ignoreLocks) return true
  const commentProject = o.write && isCommentTask(o.task.kind) ? o.project.id : undefined
  return !s.orders.some(a => a!==o && (a.status === 'running' ||
    (a.status==='recovering' && (a.recoverUntil??0)>now && (isDyCommentTask(a.task.kind) ||
      isMutual(a.task.kind) && !!nextManualAttempt(a,now)))) &&
    a.start < o.deadline && a.deadline > o.start &&
    orderConflicts(a, o.account, d.id, commentProject))
}
function predecessorReady(s:State,o:Order) {
  if(!o.dependsOn) return true
  const prior=find(s.orders,o.dependsOn)
  if(!o.dyStage?.index) return prior.status==='done'
  return !!prior.dyStage?.completed && prior.batchId===o.batchId && prior.account.account===o.account.account &&
    (prior.status==='done'||prior.status==='partial' && prior.attempts.at(-1)?.manual?.phase==='finished') &&
    !prior.stats.uncertain && !prior.stats.pendingQuota && !prior.stats.unresolved && !prior.hold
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
    if (!predecessorReady(s,o)) {
      if(o.dyStage?.index && o.dependsOn) {
        const prior=find(s.orders,o.dependsOn)
        o.message=prior.stats.unresolved || prior.stats.pendingQuota || prior.status==='review'
          ?'上一渠道有待核实操作，补证不会自动开启新渠道'
          :['failed','stopped','expired','skipped','done','partial'].includes(prior.status)
            ?'上一渠道未正常交接，本渠道未启动':'等待本账号上一渠道正常收尾'
      }
      continue
    }
    if (onlyExternal && !externalTender(o.task)) continue
    if (o.task.kind === 'tender_research' && !externalTender(o.task) && !o.tenderNotices?.length) continue
    if(o.protocol!==2||o.hold)continue
    if(!s.devices.some(d=>(!o.deviceId||d.id===o.deviceId)&&d.taskProtocol===2&&
       (!s.schemaVersion||componentFor(s,d)?.taskProtocol===2))){
      o.message='等待支持 2.0 协议的设备，锁定旧版请先核对版本'
      continue
    }
    if (!eligible(o, device, s, now)) {
      // 只有可执行设备上的资源互斥才是排期冲突。离线、等待升级或暂不可用不消耗整单。
      if (o.conflict === 'skip' && o.start <= now && !s.devices.some((d) => eligible(o, d, s, now)) &&
          (!isSocialTask(o.task.kind) || s.devices.some(d=>eligible(o,d,s,now,true)))) {
        o.status = 'skipped'
        o.message = '执行资源冲突'
      }
      continue
    }
    try {
      if(!o.policy)composePolicy(s,o.task,o.write,o.id)
    } catch(error) {
      o.status='review'
      o.hold=o.message=(error as Error).message||'规范版本不可用，待人工核对'
      continue
    }
    o.status = 'running'
    o.deviceId = deviceId
    const deliveryOnly = (o.task.kind !== 'tender_research' || externalTender(o.task))
    o.message = deliveryOnly ? '正在下发任务资料，等待客户端确认' : o.start > now ? '已下发，等待离线窗口' : '客户端已领取'
    o.attempts.push({ id: id(), start: now, logs: [], status: 'running', deviceId,
      ...(deliveryOnly && { deliveryOnly: true }) })
    if(!deliveryOnly) {
      const a=o.attempts.at(-1)!
      need(o.task.kind==='tender_research' && !o.write && device.tenderAccess?.projects.includes(o.project.id),'未授权公告研判')
      a.manual={owner:createHash('sha256').update(id()).digest('hex'),phase:'running',agent:'DSH',
        claimed:now,started:now,updated:now,number:o.attempts.length,base:o.stats.read||0}
      a.model=need(device.tenderAccess,'本机没有公告权限').model
      a.executorVersion=device.version
      a.receipts=[]
      bindPolicy(s,o)
    }
    const delivery = forDevice(s, o, device)
    if (!delivery) throw Error('收单能力或快照不匹配，取消本次领取')
    return delivery
  }
}
export function forDevice(s: State, o: Order, device: Device) {
  if (missingWrite(o)) return
  const {dailyGoalId,dailyLimited,dailyKind,dailyHistory,businessDay,dailyChannel,stopReason,...delivery}=o
  o={...delivery,task:executionTask(o.task)}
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
  if (handlesOnWork(o.task.kind) && o.candidates) o = { ...o, candidates: undefined }
  const book = runbook ? { runbook: runbook.ref, runbookContent: runbook.content } : {}
  if (isXhsCommentTask(o.task.kind)) {
    const dm = isCommentOutreach(o.task.kind)
    const history = dm ? s.xhsDmHistory?.[o.project.id] : s.xhsHistory?.[o.project.id]
    const xhsAnswered = dm
      ? [...new Set(s.contacts.filter(c => c.projectId === o.project.id && c.platform === '小红书' && c.channel === 'dm')
          .map(c => c.userId))]
      : undefined
    return { ...o, component, processedNotes: history || [], xhsProtections:[...xhsProtections(s,o)], ...book, ...(xhsAnswered?.length ? { xhsAnswered } : {}) }
  }
  if (isDyCommentTask(o.task.kind)) return { ...o, component, ...book, ...douyinWorkSnapshot(s,o) }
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
  const { id, attempt, owner, agent, automatic,previous:priorId } = manualBinding.extend({ agent: z.enum(agentNames).optional(),automatic:z.literal(true).optional(),previous:ident.optional() }).parse(data)
  const o = find(s.orders, id), d = find(s.devices, deviceId)
  need(!missingWrite(o), authorizationRequired)
  need(o.protocol===2,'旧单已停止领取，请先迁移或核实')
  let a = need(o.attempts.at(-1), '尚未收单')
  const continuing = !!agent && attempt === nextManualAttempt(o, now)
  if(priorId) need(!continuing && !!agent && agent===a.manual?.agent &&
    attempt===unstartedSuccessor(s,o,deviceId,priorId,owner,now),'仅能取回本会话尚未执行的直接后继轮次')
  if(automatic && !continuing && isMutual(o.task.kind))need(a.receipts?.length===0,'接续轮次已经开始')
  if(automatic && continuing) need(o.status==='recovering' && !a.identityReview &&
    !s.operations?.some(op=>op.orderId===id && op.status==='pending'),'自动续领条件已变化')
  // 新单须有能在关注前审稿的执行端。已冻结旧单沿用原工具和回执。
  if(o.write && isXhsCommentTask(o.task.kind) && (!o.policy || o.policy.xhsOutreach) && d.windowsTest)
    need(d.version.localeCompare('2.0.28-wintest','en',{numeric:true})>=0,'请先升级 Windows 客户端至 2.0.28 或更新版本后领取小红书获客单')
  need(a.deliveryOnly && a.deviceId === deviceId && o.deviceId === deviceId &&
    (a.id === attempt || continuing), '非本机最新收单批次')
  need(!o.control && now >= o.start && now < o.deadline, '不在手动领取窗口')
  if(automatic && continuing && !o.hold && currentPermit(s,o,now)==='pause' &&
    ['heartbeatStale','profileProbeUnavailable','protocolUnavailable'].includes(socialIssue(s,o,now)??''))
    throw Error('同单续领等待设备复核')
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
    need(external || hasRoundWork(o), '任务已达标')
    // 同批、同任务、同账号的两段可由原对话顺序领取。仍必须显式领取第二张单。
    const prior=o.dyStage?.index===1 && o.batchId && o.dependsOn?s.orders.find(row=>row.id===o.dependsOn):undefined
    const previous=prior && prior.dyStage?.completed && prior.batchId===o.batchId && prior.task.id===o.task.id &&
      prior.project.id===o.project.id && prior.account.account===o.account.account && prior.account.profile===o.account.profile &&
      prior.deviceId===deviceId && prior.attempts.at(-1)?.manual?.owner===owner?prior:undefined
    need(!s.orders.some(row => row !== o && row!==previous && row.attempts.some(t => t.deviceId === deviceId && t.manual?.owner === owner)),
      '每单请使用独立的项目新对话')
    need(eligible(o, d, s, now) && (externalTender(o.task) || d.profiles.includes(o.account.profile)) &&
      predecessorReady(s,o), '账号、设备、前置任务或执行资源不可用')
    if (continuing) {
      if (o.status === 'recovering') {
        need(canRecoverSession(o,agent) && agent===a.manual?.agent && owner === a.manual?.owner &&
          recoveryCount(o) < recoveryLimit(o) && (o.recoverUntil || 0) > now,'自动续领仅限原执行器的原对话')
        if(isMutual(o.task.kind))o.recoveryStreak=recoveryCount(o)+1
        o.recoveries = (o.recoveries || 0) + 1
        delete o.recoverUntil
      }
      a = { id: attempt, start: now, logs: [], status: 'running', deviceId, deliveryOnly: true }
      o.attempts.push(a)
    }
    const number = 1 + o.attempts.filter(t => t.manual).length
    a.manual = { owner, phase: external ? 'running' : 'claimed', claimed: now, updated: now, ...(external && { started: now }),
      ...(agent && { agent, number, base: goal.completed, total: goal.completed }) }
    if(o.protocol===2) {
      a.manual.phase='running'
      a.manual.started=now
      a.executorVersion=d.version
      if(continuing && (mutualReview(o) || o.task.kind==='xhs_comment_dm')) {
        const prior=o.attempts.at(-2)?.faults?.receipt??[]
        const receipt=prior.filter(id=>s.operations?.some(r=>r.orderId===o.id && r.intent.action==='message' &&
          (r.status==='unknown' || r.status==='submitted') && r.intent.target===id))
        if(receipt.length) a.faults={receipt}
      }
      bindPolicy(s,o)
      if(isUnfollow(o.task.kind)) o.unfollowTargets??=unfollowCandidates(s,o,now)
      a.receipts=[]
      o.carried??={...o.stats}
      o.failures={home:0,author:0}
    }
    delete a.end
    o.step = 0
    o.status = a.status = 'running'
    o.message = (agent || 'DSH') + (external ? ' 已领取，正在自主采集' : ' 已领取第 ' + number + ' 轮，剩余 ' + goal.remaining)
    a.logs.push({ at: now, step: 0, message: o.message, phase: 'running' })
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
      if (isCommentTask(o.task.kind)) need(r.xhs?.contact || r.dy?.contact,
        isLegacyDm(o.task.kind) ? '缺少已核实的私信明细' : '缺少已核实的留言明细')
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
            recoveryCount(o) < recoveryLimit(o) && now + 15000 < o.deadline) {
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
  if ((isCommentTask(o.task.kind) || o.task.kind === 'xhs_mutual') && r.stats.sent !== undefined) {
    need(r.stats.sent >= (o.stats.sent || 0) && r.stats.sent <= (o.write ? o.task.limit : 0),
      isLegacyDm(o.task.kind) ? '私信计数异常' : '留言计数异常')
    if (isDyCommentTask(o.task.kind) && r.stats.sent !== (o.stats.sent || 0))
      need(r.dy?.contact, isLegacyDm(o.task.kind) ? '缺少已核实的私信明细' : '缺少已核实的抖音留言明细')
    if (o.task.kind === 'xhs_comment_dm' &&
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
    const dm = isLegacyDm(o.task.kind), dyReply = o.task.kind === 'dy_comment'
    need(o.write && !(r.dy && r.xhs) && (r.dy ? isDyCommentTask(o.task.kind) : usesXhsFlow(o.task.kind)),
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
          (r.dy ? (c.channel==='dm')===dm && (c.userId===contact.userId || c.commentId===contact.commentId) :
            (dm && c.channel==='dm' && c.userId===contact.userId) ||
            (c.orderId===o.id && (c.commentId===contact.commentId || c.noteId===contact.noteId && c.userId===contact.userId))))), '联系记录重复')
      if (r.dy) {
        if (dyReply) {
          need(o.dyPending === contact.noteId, '抖音留言回执与待核对作品不符')
          need(!s.dyHistory?.[o.project.id]?.includes(contact.noteId), '抖音作品已处理')
        }
        need(s.contacts.filter(c => c.projectId === o.project.id && c.platform === '抖音' &&
          (c.channel ?? 'comment') === (dm ? 'dm' : 'comment') && c.noteId === contact.noteId).length <
          Number(o.task.params.perNoteLimit ?? (dm?dyDmPerWorkDefault:dyPerWorkDefault)),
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
    // 收单确认可能晚于操作员的暂停或停止。保留真实送达记录，恢复时不重复下发。
    if(a.deliveryOnly && !a.manual && o.control) {
      o.status=o.control==='pause'?'paused':'stopped'
      o.message=o.control==='pause'?'已暂停，保留收单进度':'已停止'
    }
    if (now >= o.deadline && (expiredStop || r.status==='stopped' && !o.control)) {
      const goal=orderGoal(o)
      o.status = o.stats.uncertain ? 'review' : !goal.remaining ? 'done' : goal.completed ? 'partial' : 'expired'
    }
    o.control = undefined
  }
  return reports
}
