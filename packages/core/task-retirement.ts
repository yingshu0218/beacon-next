import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { dailyChannel, dailyProgressIndex, dayKey, deviceDailyGoals, inFlight } from './daily-goals.ts'
import { command } from './domain.ts'
import { templates, type State, type Task } from './model.ts'
import { composeTaskPreview } from './policy.ts'
import { syncDailyGoals } from './task-governance.ts'

// 固定迁移清单。项目名只用于新任务命名，绝不按名称或模糊匹配扩大删除范围。
const lyt = { projectId: '5fedfc74-8172-4c9b-a650-be950b9bf9a7', name: '路永泰', profile: 'Profile 3' }
const xll = { projectId: '66d68fd9-b694-4204-a7c9-13dcc8bd628e', name: '新联利', profile: 'Profile 1' }
const taiji = { projectId: '8b92799c-73c6-4f12-bd9a-165d52fbf527', name: '太极课程', profile: 'Profile 7' }
const yigong = { projectId: '3236f413-90d8-4c31-adcd-8fb5d0853d8b', name: '福建易工', profile: 'Profile 11' }
const lumi = { projectId: '47072a36-86a3-4b9c-b5a5-6914e909e8c7', name: '鹭米音乐', profile: 'Profile 9' }
const projects = [lyt, xll, taiji, yigong, lumi]
const scope = new Set(projects.map((p) => p.projectId))
type Spec = {
  projectId: string
  name: string
  profile: string
  account: string
  kind: 'dy_mutual' | 'dy_comment' | 'xhs_mutual' | 'xhs_leads'
  limit: number
  prefix?: string
  params?: Task['params']
}

const dyLimits = { dyChannels: 'comment', dmLimit: 10, dmPerNoteLimit: 10, perNoteLimit: 3 }
function douyin(project: typeof lyt, account: string, mutual: string, comment: Task['params'] | string): Spec[] {
  const name = project.name + ' · ' + (project === yigong ? '易工企业号 ' : '') + '抖音'
  return [
    { ...project, account, name: name + '私信互关 · 每日', kind: 'dy_mutual', limit: 50, prefix: mutual },
    {
      ...project,
      account,
      name: name + '评论区留言 · 每日',
      kind: 'dy_comment',
      limit: 10,
      ...(typeof comment === 'string' ? { prefix: comment } : { params: { ...dyLimits, ...comment } }),
    },
  ]
}
function xhs(
  project: typeof lyt,
  account: string,
  mutual: string,
  comment: { keyword: string } | { prefix: string },
): Spec[] {
  const name = project.name + ' · 小红书'
  return [
    { ...project, account, name: name + '私信互关 · 每日', kind: 'xhs_mutual', limit: 10, prefix: mutual },
    {
      ...project,
      account,
      name: name + '评论区留言 · 每日',
      kind: 'xhs_leads',
      limit: 5,
      ...('prefix' in comment ? comment : { params: { ...comment, perNoteLimit: 3, expandKeywords: true } }),
    },
  ]
}

const specs: Spec[] = [
  ...douyin(lyt, 'MS4wLjABAAAAd2DS0DHb_bYTpF4ucmdfrPLZGz1f5kyPojsJTBKBvz8', 'd5dd93ad', {
    criteria:
      '目标是为福建路永泰寻找福建省内有波形护栏安装工程或单独供料需求的潜在客户。按项目资料判断，优先近期在公路工程、波形护栏、防撞护栏施工或供料视频下询问安装队、包工/包工包料、护栏供货、报价或求联系的原评论。跳过明确在外省、纯同行推销及已联系者。仅做公开定向回复，不做互关、不发私信。',
    replyHint:
      '结合原作品与评论内容，简短自然回应对方问题，表明我们在福建省内自有施工队和打桩设备，可承接波形护栏安装（包工/包工包料）及单独供料，邀请有需要可私信交流。不报价、不留站外联系方式、不套固定话术。',
  }),
  ...xhs(lyt, '6354e6fe000000001901f931', '3c415eb0', { keyword: '波形护栏' }),
  ...douyin(xll, 'MS4wLjABAAAAcPgFO4Ruk3DH4dvgOUI10j_1bhKwETnxqg-MoehwYMQ', '77ed0986', {
    keyword: '厦门 租办公室',
    criteria:
      '目标是为厦门集美区同集南路新联利智创产业园寻找在厦门找固定办公室、工作室、搬迁或扩租的潜在求租者。按项目资料判断，优先关注求租、询问位置/租金/面积/通勤/注册/看房或同求的原评论；优先集美及接受岛外或未限定片区者。跳过明确只看岛内拒绝集美、只租住宅、纯办证挂靠、只按小时租棚、同行中介及已联系者。仅做公开定向回复，不做互关、不发私信。',
    replyHint:
      '以集美同集南路新联利园区出租方身份，先接住对方原评论最关心的一点（位置/租金/看房等），自然说明自家有办公室/工作室出租并邀请私聊了解详情。首联不报具体价格、不反问预算/人数、不留站外联系方式、不照抄固定话术。',
  }),
  ...xhs(xll, '5f583b80000000000100a699', 'f1804325', { prefix: 'ffc56437' }),
  ...douyin(taiji, 'MS4wLjABAAAA3kzfHjsDCMmaSrhpjEXCnNK8Bpi41C9EPVFEI-jNWI7YpIXSuauiG6NrizjYtHZw', 'e6a561b9', 'e46a2bf2'),
  ...xhs(taiji, '61414287000000000201f1a2', '297b45ef', { keyword: '厦门太极' }),
  ...douyin(yigong, 'MS4wLjABAAAAjkeFnQS0L_e8tSxAAEBrd1tSRwCxjpOdV27944bbYKoreLA1nvIRiLYLYPqbA1MG', 'f9a0f504', {
    criteria:
      '结合项目资料选择有全新半挂车购车、换新挂或车队增购需求的评论者，优先福建、浙江及近期明确询问新车选型、购车、找厂家或报价的原评论。排除只买卖二手车、收车估价、租车、找货源、求职、买配件、同行推销及已联系者。仅做公开定向回复，不做互关、不发私信。',
    replyHint:
      '结合原作品与评论，简短自然接住对方的选型或购车疑问，表明我们是福建半挂车生产厂家（直供全新自卸/栏板/厢式/平板等半挂车），欢迎私信进一步了解。首联不报价、不承诺、不留站外联系方式。',
  }),
  ...xhs(lumi, '610ac3f8000000000101dab3', '7c857a94', { keyword: '厦门尤克里里培训' }),
]

const requiredText = z.string().refine((s) => !!s.trim(), '缺少必填内容')
const mutualFields = z.object({
  keyword: requiredText.optional(),
  expandKeywords: z.boolean().default(true),
  criteria: requiredText,
  message: requiredText,
})
const xhsFields = z.object({ keyword: requiredText, perNoteLimit: z.int().min(1).max(3), expandKeywords: z.boolean() })
const oldCriteria = '本单仅在5名不同潜在学员的原评论下各定向回复一次'
const newCriteria = '在本单限额内针对不同潜在学员的原评论各定向回复一次'

function extract(spec: Spec, source: Task, applied = false) {
  if (
    source.projectId !== spec.projectId ||
    source.kind !== spec.kind ||
    (Array.isArray(source.accountIds) && !source.accountIds.includes(spec.account))
  )
    throw Error('参考模板的项目、类型或账号不符')
  // 普通 z.object 只输出白名单键，避免沿用旧授权、定向名单、话术池和目录。
  if (spec.kind === 'xhs_leads') return xhsFields.parse(source.params)
  if (spec.kind !== 'dy_comment') return mutualFields.parse(source.params)
  const { criteria, replyHint } = z.object({ criteria: requiredText, replyHint: requiredText }).parse(source.params)
  if (!criteria.includes(applied ? newCriteria : oldCriteria)) throw Error('太极课程原限额文案不匹配')
  return { ...dyLimits, criteria: criteria.replaceAll(oldCriteria, newCriteria), replyHint }
}

function definition({ projectId, name, account, kind, limit }: Spec, params: Task['params']) {
  return {
    projectId,
    name,
    kind,
    limit,
    params,
    mode: 'dsh',
    bot: 'default',
    workDir: '',
    accountIds: [account],
    nodes: [],
    daily: { enabled: true, schedule: 'daily', accountTargets: [{ account, channel: dailyChannel(kind), target: limit }] },
  }
}

function matches(spec: Spec, t: Task) {
  try {
    const { id, version, autoWorkDir, ...actual } = t
    return (
      !!autoWorkDir &&
      version === 1 &&
      z.uuid().safeParse(id).success &&
      isDeepStrictEqual(actual, definition(spec, spec.params ?? extract(spec, t, true)))
    )
  } catch {
    return false
  }
}

function inspectHistory(s: State, old: Map<string, string>, now: number, errors: string[]) {
  const taskOwners = new Map(s.tasks.map((t) => [t.id, t.projectId]))
  const goalOwners = new Map(s.dailyGoals?.map((g) => [g.id, g.projectId]))
  const owners = new Map([
    ...s.orders.map((o) => [o.id, o.project.id] as const),
    ...(s.archivedResults ?? []).map((r) => [r.id, r.projectId] as const),
  ])
  function crossProject(projectId: string, owner?: string) {
    return owner !== undefined && projectId !== owner && (scope.has(projectId) || scope.has(owner))
  }
  const unknown = new Map<string, number>()
  for (const op of s.operations ?? []) {
    if (!scope.has(op.projectId) && !old.has(op.taskId) && !scope.has(owners.get(op.orderId) ?? '')) continue
    if (crossProject(op.projectId, taskOwners.get(op.taskId)) || crossProject(op.projectId, owners.get(op.orderId)))
      errors.push('跨项目操作 ' + op.id)
    if (op.status === 'pending' || op.status === 'submitted') errors.push('活跃操作 ' + op.status + ' ' + op.id)
    if (op.status === 'unknown') unknown.set(op.orderId, (unknown.get(op.orderId) ?? 0) + 1)
  }
  for (const plan of s.plans) {
    if (plan.enabled || old.has(plan.taskId) || (plan.dependsOn && scope.has(owners.get(plan.dependsOn) ?? '')))
      errors.push('启用或关联计划 ' + plan.id)
  }
  for (const t of s.tasks) {
    if (t.canonicalTaskId && (old.has(t.id) || old.has(t.canonicalTaskId)) && old.get(t.canonicalTaskId) !== t.projectId)
      errors.push('跨项目模板归属 ' + t.id)
  }
  for (const g of s.dailyGoals ?? []) {
    if ([g.taskId, g.canonicalTaskId].some((id) => crossProject(g.projectId, taskOwners.get(id))))
      errors.push('跨项目指标 ' + g.id)
  }
  const history = []
  for (const o of s.orders) {
    const projectId = o.project.id,
      related = scope.has(projectId) || old.has(o.task.id)
    if (o.dependsOn && (related || scope.has(owners.get(o.dependsOn) ?? '')) && owners.get(o.dependsOn) !== projectId)
      errors.push('跨项目或失联的执行单依赖 ' + o.id)
    if (
      crossProject(projectId, taskOwners.get(o.task.id)) ||
      (o.dailyGoalId && crossProject(projectId, goalOwners.get(o.dailyGoalId)))
    )
      errors.push('跨项目执行单 ' + o.id)
    if (!related) continue
    if (inFlight(o.status)) errors.push('在途执行单 ' + o.id)
    if (!Number.isFinite(o.deadline) || o.deadline > now) errors.push('未过窗或截止时间不明 ' + o.id)
    if (o.control) errors.push('活跃控制 ' + o.id)
    if (
      o.attempts.some(
        (a) =>
          a.status === 'running' ||
          !a.end ||
          a.end > now ||
          (a.manual && ['claimed', 'running', 'blocked', 'ready'].includes(a.manual.phase)),
      )
    )
      errors.push('运行中或未收尾轮次 ' + o.id)
    if (unknown.has(o.id) || o.status === 'review')
      history.push({
        id: o.id,
        projectId,
        taskId: o.task.id,
        status: o.status,
        deadline: o.deadline,
        unknown: unknown.get(o.id) ?? 0,
      })
  }
  for (const r of s.archivedResults ?? []) {
    if (
      [r.taskId, r.canonicalTaskId].some((id) => id && crossProject(r.projectId, taskOwners.get(id))) ||
      (r.dailyGoalId && crossProject(r.projectId, goalOwners.get(r.dailyGoalId)))
    )
      errors.push('跨项目历史成果 ' + r.id)
    if (!scope.has(r.projectId)) continue
    if (r.status && inFlight(r.status)) errors.push('在途历史成果 ' + r.id)
    if (unknown.has(r.id) || r.status === 'review')
      history.push({
        id: r.id,
        projectId: r.projectId,
        taskId: r.taskId,
        status: r.status,
        archived: true,
        unknown: unknown.get(r.id) ?? 0,
      })
  }
  return history
}

function emptyGoals(s: State, old: Map<string, string>) {
  const linked = new Set([...s.orders.map((o) => o.dailyGoalId), ...(s.archivedResults ?? []).map((r) => r.dailyGoalId)])
  const stale = new Set(
    s.dailyGoals?.filter(
      (g) => scope.has(g.projectId) && !linked.has(g.id) && (old.has(g.taskId) || old.has(g.canonicalTaskId)),
    ),
  )
  // 有些老单只按业务日、主模板、账号与渠道关联，没有 dailyGoalId。
  if (stale.size) dailyProgressIndex(s, [...stale], undefined, (g) => stale.delete(g))
  return stale
}

function preview(s: State, t: Task) {
  const { hash, allowed, xhsOutreach } = composeTaskPreview(s, t, true)
  if (t.kind === 'xhs_leads' && xhsOutreach !== 'project-v1') throw Error('小红书项目获客规范缺失')
  if ((t.kind === 'xhs_leads' || t.kind === 'dy_comment') && (allowed.length !== 1 || allowed[0] !== 'comment'))
    throw Error('仅允许定向留言')
  return { hash, allowed, xhsOutreach }
}

export function verifyDailyTasks(s: State, now: number) {
  const selected = s.tasks.filter((t) => scope.has(t.projectId))
  const ids = new Set(selected.map((t) => t.id))
  const goals = s.dailyGoals?.filter((g) => g.day === dayKey(now) && ids.has(g.taskId)) ?? []
  if (
    selected.length !== 16 ||
    ids.size !== 16 ||
    goals.length !== 16 ||
    new Set(goals.map((g) => g.id)).size !== 16 ||
    goals.reduce((n, g) => n + g.target, 0) !== 300
  )
    throw Error('今日模板和指标必须为 16 项，合计 300')
  for (const spec of specs) {
    const t = selected.find((t) => t.name === spec.name)
    if (
      !t ||
      !matches(spec, t) ||
      !goals.some(
        (g) =>
          g.taskId === t.id &&
          g.canonicalTaskId === t.id &&
          g.taskVersion === t.version &&
          g.kind === t.kind &&
          g.platform === templates[t.kind].platform &&
          g.projectId === spec.projectId &&
          g.account === spec.account &&
          g.channel === dailyChannel(t.kind) &&
          g.target === spec.limit,
      )
    )
      throw Error('模板或今日指标不符 ' + spec.name)
    preview(s, t)
  }
}

// 预演和应用走完全相同的校验。只重建两个数组，其他业务数据由写入端逐项回读比对。
export function prepareDailyTasks(s: State, now: number) {
  const selected = s.tasks.filter((t) => scope.has(t.projectId))
  const alreadyApplied = selected.length === specs.length && specs.every((spec) => selected.some((t) => matches(spec, t)))
  const oldTasks = alreadyApplied ? [] : selected
  const old = new Map(oldTasks.map((t) => [t.id, t.projectId]))
  const errors: string[] = []
  if (new Set(s.tasks.map((t) => t.id)).size !== s.tasks.length) errors.push('模板 ID 重复')
  const history = alreadyApplied ? [] : inspectHistory(s, old, now, errors)
  const removed = emptyGoals(s, old)
  const sources = specs.map((spec) => {
    const result = { name: spec.name, kind: spec.kind, prefix: spec.prefix }
    try {
      const projects = s.projects.filter((p) => p.id === spec.projectId)
      const accounts = projects[0]?.accounts.filter(
        (a) => a.platform === templates[spec.kind].platform && a.account === spec.account,
      )
      if (projects.length !== 1 || accounts?.length !== 1 || accounts[0].profile !== spec.profile || !accounts[0].deviceId)
        throw Error('项目、账号、设备或 Profile 绑定不符')
      const deviceId = accounts[0].deviceId
      if (spec.params) return { ...result, deviceId, ok: true, params: spec.params }
      const refs = alreadyApplied
        ? selected.filter((t) => t.name === spec.name)
        : s.tasks.filter((t) => t.id.startsWith(spec.prefix!))
      if (refs.length !== 1) throw Error('参考模板缺失或前缀不唯一 ' + spec.prefix)
      return { ...result, deviceId, ok: true, sourceId: refs[0].id, params: extract(spec, refs[0], alreadyApplied) }
    } catch (e) {
      const error = (e as Error).message
      errors.push(spec.name + ' · ' + error)
      return { ...result, ok: false, error, params: undefined, deviceId: undefined }
    }
  })
  const other = s.tasks.filter((t) => !scope.has(t.projectId))
  const work: State = { ...s, tasks: [...other], dailyGoals: [] }
  const tasks: Task[] = []
  const previews = specs.map((spec, i) => {
    const result = { name: spec.name, kind: spec.kind, write: true }
    const { params } = sources[i]
    if (!params) return { ...result, ok: false, error: '缺少有效输入' }
    try {
      if (!alreadyApplied) command(work, { op: 'task', task: definition(spec, params) }, now, 'offline-task')
      const t: Task = alreadyApplied
        ? selected.find((t) => t.name === spec.name)!
        : JSON.parse(JSON.stringify(work.tasks[0]))
      tasks.push(t)
      return { ...result, ok: true, ...preview(alreadyApplied ? s : work, t) }
    } catch (e) {
      const error = (e as Error).message
      errors.push(spec.name + ' · ' + error)
      return { ...result, ok: false, error }
    }
  })
  // 不让全局同步补建、更新或清除其他项目的快照，也不改动留存的历史快照。
  const goals = alreadyApplied ? [] : syncDailyGoals({ ...work, tasks }, now)
  const next = alreadyApplied
    ? s
    : { ...s, tasks: [...tasks, ...other], dailyGoals: [...(s.dailyGoals ?? []).filter((g) => !removed.has(g)), ...goals] }
  if (!alreadyApplied && !errors.length) verifyDailyTasks(next, now)
  const counts = {
    tasks: s.tasks.length,
    orders: s.orders.length,
    plans: s.plans.length,
    archivedResults: s.archivedResults?.length ?? 0,
    operations: s.operations?.length ?? 0,
    protectedOrders: s.protectedOrders?.length ?? 0,
    contacts: s.contacts.length,
    mutualRecords: s.mutualRecords?.length ?? 0,
    dailyGoals: s.dailyGoals?.length ?? 0,
    tenders: s.tenders?.length ?? 0,
  }
  const targets = { mutual: 0, dy_comment: 0, xhs_leads: 0 }
  for (const t of tasks) targets[t.kind === 'dy_comment' || t.kind === 'xhs_leads' ? t.kind : 'mutual'] += t.limit
  const totalTarget = targets.mutual + targets.dy_comment + targets.xhs_leads
  if (tasks.length !== 16 || targets.mutual !== 240 || targets.dy_comment !== 40 || targets.xhs_leads !== 20)
    errors.push('模板数或分项目标不符')
  const comparison = projects.map(({ projectId, name }) => ({
    projectId,
    name,
    old: oldTasks.filter((t) => t.projectId === projectId).map((t) => t.id),
    next: tasks.filter((t) => t.projectId === projectId).map((t) => t.id),
  }))
  const devices = [...new Set(sources.map((r) => r.deviceId).filter((id): id is string => !!id))].map((deviceId) => {
    const rows = deviceDailyGoals(next, deviceId, now).filter((g) => scope.has(g.projectId))
    return { deviceId, count: rows.length, totalTarget: rows.reduce((n, g) => n + g.target, 0) }
  })
  if (!alreadyApplied && devices.reduce((n, d) => n + d.count, 0) !== 16) errors.push('设备可见指标未达到 16 项')
  const report = {
    ok: !errors.length,
    errors,
    alreadyApplied,
    day: dayKey(now),
    counts,
    deleteCount: oldTasks.length,
    removeGoalCount: removed.size,
    historyCount: history.length,
    history,
    references: sources.filter((r) => r.prefix),
    previews,
    comparison,
    devices,
    targets,
    totalTarget,
    tasks: tasks.map((t) => {
      const i = specs.findIndex((spec) => spec.name === t.name)
      return { ...t, profile: specs[i].profile, deviceId: sources[i].deviceId }
    }),
  }
  return { report, next, oldTasks, removedGoals: [...removed], tasks }
}
