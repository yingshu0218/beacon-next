import {
  dailyChannel,
  dailyGoalKey,
  dailyProgress,
  dailyProgressIndex,
  dailyScheduled,
  dayKey,
  resultOf,
  summarizeDailyGoals,
} from '../../packages/core/daily-goals'
import {
  goalMetric,
  missingWrite,
  requiresWrite,
  templates,
  type ArchivedResult,
  type DailyGoal,
  type Order,
  type State,
} from '../../packages/core/model'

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
      r.status === 'failed' ||
      !!(r.stats.unresolved || r.stats.uncertain || r.stats.pendingQuota),
  )
  return { id, day, projectId, taskName, account, platform, records, progress, goal, running, blocked }
}

// 一次匹配供看板、项目和趋势共用。没有日快照的临时单保留单批分母。
export function metricRows(s: State, date?: string) {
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
