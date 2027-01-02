import {
  canSupplement,
  currentGoal,
  dailyChannel,
  dailyGoalKey,
  dailyProgress,
  dailyProgressIndex,
  dailyScheduled,
  dayKey,
  inFlight,
  resultOf,
  summarizeDailyGoals,
} from '../../packages/core/daily-goals'
import {
  dyStages,
  goalMetric,
  missingWrite,
  nextManualAttempt,
  requiresWrite,
  templates,
  type ArchivedResult,
  type DailyGoal,
  type Order,
  type State,
} from '../../packages/core/model'
import { supplementGuard } from '../../packages/core/task-governance'
import { unsettled } from '../../packages/core/history'
import { bindingBlocked } from './bindings'
import type { WebState } from './ui'

export const channelNames = { primary: '主指标', comment: '留言', dm: '私信' }
export const recordDay = (r: ArchivedResult) => r.businessDay ?? dayKey(r.start ?? r.created)
export const recordDone = (r: ArchivedResult) => r.stats[goalMetric({ task: r, write: r.write })] ?? 0
type Progress = ReturnType<typeof dailyProgress>
export type MetricRow = {
  id: string
  day: string
  projectId: string
  taskName: string
  account: string
  platform: string
  goal?: DailyGoal
  records: ArchivedResult[]
  progress: Progress
  blocked: boolean
  running: boolean
  dispatch?: ReturnType<typeof supplementOptions>
}

type DispatchState = State & Pick<WebState, 'greetingBudgets' | 'dailyGuards'>

function blockingStatus(o: Order | undefined, now: number) {
  if (!o) return '历史未决待核'
  const prior = (o.businessDay ?? dayKey(o.start)) < dayKey(now)
  if (o.control || o.hold || o.attempts.at(-1)?.identityReview) return prior ? '历史未决待核' : '原单待核对'
  if (nextManualAttempt(o, now)) return '可续领原单'
  if (prior && inFlight(o.status)) return '跨日执行中'
  if (o.status === 'running' || o.status === 'recovering') return '执行中'
  if (o.status === 'paused') return '原单已暂停'
  if (['scheduled', 'queued', 'waiting'].includes(o.status)) return '已派单待领'
  return prior ? '历史未决待核' : '原单未决待核'
}

export function supplementOptions(s: DispatchState, row: Pick<MetricRow, 'goal' | 'progress' | 'records'>) {
  const g = row.goal
  if (!g || g.day !== dayKey(s.now) || !canSupplement(g.kind)) return
  const task = s.tasks.find((t) => t.id === g.taskId)
  if (!task || task.archived || !task.daily?.enabled) return
  const stage = dyStages(task).find((t) => dailyChannel(t.kind) === g.channel)
  if (!stage) return
  const account = s.projects.find((p) => p.id === g.projectId)
    ?.accounts.find((a) => a.account === g.account && a.platform === g.platform)
  const greetings = g.kind === 'xhs_comment_dm' || g.kind === 'xhs_mutual'
  const budget = greetings ? s.greetingBudgets?.[g.account] : undefined
  const cap = Math.min(stage.limit, row.progress.allocatable, g.kind === 'xhs_comment_dm' ? budget?.remaining ?? 0 : Infinity)
  const guard = s.dailyGuards ? s.dailyGuards[g.id] : supplementGuard(s, task, g.account, g.channel)
  const blockedBy = guard?.blockedBy
  const original = blockedBy ? s.orders.find((o) => o.id === blockedBy) : undefined
  const history = guard?.history ?? []
  let reason = task.migrationHold || ''
  if (blockedBy) reason = blockingStatus(original, s.now)
  else if (row.progress.met) return
  else if (!g.revision || currentGoal(s, task, g.day, g.account, g.channel)?.id !== g.id)
    reason = '指标尚未生效或已撤销，请刷新'
  else if (!account || bindingBlocked(s.devices, account)) reason = '请核对账号绑定'
  else if (greetings && (!budget || budget.day !== g.day || !Number.isSafeInteger(budget.remaining)))
    reason = '打招呼余量待核实，请刷新'
  else if (budget && (budget.reached || budget.remaining <= 0)) reason = budget.reached ? '今日额度用尽' : '今日打招呼额度已被占用'
  else if (!cap) reason = '暂无可分配余量'
  const status = reason || (row.records.length ? '可补余量' : '待派单')
  // 正常排队和执行会占用授权，但无需人工排障。
  const alert = !!reason && status !== '已派单待领' && status !== '执行中'
  return { task, stage, cap, budget, reason, account, blockedBy, original, status, history, alert }
}

function snapshots(s: State, date?: string) {
  const today = dayKey(s.now)
  const goals = (s.dailyGoals ?? []).filter((g) => !date || g.day === date)
  if (date && date !== today) return goals
  const known = new Set(goals.map(dailyGoalKey))
  for (const t of s.tasks) {
    if (!dailyScheduled(t, today)) continue
    for (const target of t.daily!.accountTargets) {
      const fields = { ...target, day: today, projectId: t.projectId, canonicalTaskId: t.canonicalTaskId ?? t.id }
      const key = dailyGoalKey(fields)
      if (known.has(key)) continue
      // 静态预览只读展示，不能拿本地推导的编号申请授权。
      goals.push({
        ...fields,
        id: 'preview-' + key,
        taskId: t.id,
        kind: t.kind,
        platform: templates[t.kind].platform,
        taskVersion: t.version,
        revision: 0,
        created: s.now,
        updated: s.now,
      })
      known.add(key)
    }
  }
  return goals
}

export function orderProgress(o: Order) {
  return dailyProgress(o.tenderNotices?.length ?? o.task.limit, o.stats[goalMetric(o)] ?? 0, o.stats.pendingQuota ?? 0)
}

function metric(
  id: string,
  day: string,
  projectId: string,
  taskName: string,
  records: ArchivedResult[],
  progress: Progress,
  goal?: DailyGoal,
): MetricRow {
  const { account, platform } = goal ?? records[0]
  const running = records.some((r) => r.status === 'running' || r.status === 'recovering')
  const blocked = records.some(
    (r) =>
      r.status === 'waiting' ||
      r.status === 'review' ||
      r.status === 'failed' || unsettled(r.stats),
  )
  return { id, day, projectId, taskName, account, platform, records, progress, goal, running, blocked }
}

// 一次匹配供看板、项目和趋势共用。没有日快照的临时单保留单批分母。
export function metricRows(s: DispatchState, date?: string) {
  const goals = snapshots(s, date)
  const orders = s.orders.filter((o) => !missingWrite(o) && (!date || (o.businessDay ?? dayKey(o.start)) === date))
  const archivedResults = (s.archivedResults ?? []).filter(
    (r) => (r.write || !requiresWrite(r.kind)) && (!date || recordDay(r) === date),
  )
  const members = new Map<string, ArchivedResult[]>()
  const bound = new Set<string>()
  const progress = dailyProgressIndex({ ...s, orders, archivedResults }, goals, undefined, (g, r) => {
    const list = members.get(g.id) ?? []
    list.push(r)
    members.set(g.id, list)
    bound.add(r.id)
  })
  const tasks = new Map(s.tasks.map((t) => [t.id, t]))
  const rows = goals.map((g) =>
    metric(
      g.id,
      g.day,
      g.projectId,
      tasks.get(g.taskId)?.name ?? templates[g.kind].name,
      members.get(g.id) ?? [],
      progress.get(g.id)!,
      g,
    ),
  )
  for (const row of rows) {
    const dispatch = row.dispatch = supplementOptions(s, row)
    if (!dispatch) continue
    row.blocked = dispatch.alert
    if (dispatch.original && ['running', 'recovering'].includes(dispatch.original.status)) row.running = true
  }
  function add(r: ArchivedResult, p: Progress) {
    if (!bound.has(r.id)) rows.push(metric(r.id, recordDay(r), r.projectId, r.taskName, [r], p))
  }
  for (const o of orders) add(resultOf(o), orderProgress(o))
  for (const r of archivedResults) add(r, dailyProgress(r.limit ?? 0, recordDone(r), r.stats.pendingQuota ?? 0))
  return rows
}

export function summarizeMetrics(rows: MetricRow[]) {
  const fixed = rows.filter((r) => r.progress.target > 0)
  const sum = summarizeDailyGoals(fixed.map((r) => r.progress))
  return {
    ...sum,
    rate: Math.round(sum.percent),
    metrics: sum.count,
    met: sum.metCount,
    totalMetrics: sum.count,
    sumTarget: sum.target,
    sumDone: sum.completed,
    sumHeld: sum.pendingQuota,
    blockedCount: fixed.filter((r) => r.blocked).length,
    runningCount: fixed.filter((r) => r.running).length,
  }
}

export const recordChannel = (r: ArchivedResult) => channelNames[r.channel ?? dailyChannel(r.kind)]
