import { missingWrite, online, type State, type Status } from '../../packages/core/model'
import { metricRows, summarizeMetrics, type MetricRow } from './goal-data'
import { day, occupying, offsetDay, stamp } from './ui'

export function orderGroup(status: Status) {
  return status === 'done' || status === 'running' || status === 'waiting' || status === 'failed' ? status : 'other'
}

export function summarize(s: State) {
  // Match the execution center's scheduled date and the data center's discovery date, in Shanghai time.
  const today = day(s.now)
  const first = stamp(offsetDay(today, -29))
  const metrics = metricRows(s)
  function groupBy(key: (r: MetricRow) => string) {
    const groups = new Map<string, MetricRow[]>()
    for (const row of metrics) {
      const k = key(row),
        list = groups.get(k) ?? []
      list.push(row)
      groups.set(k, list)
    }
    return groups
  }
  const days = groupBy((r) => r.day),
    projects = groupBy((r) => r.projectId)
  function counters(list: MetricRow[]) {
    const records = list.flatMap((r) => r.records)
    return {
      ...summarizeMetrics(list),
      orders: records.length,
      leads: 0,
      done: records.filter((r) => r.status === 'done').length,
    }
  }
  const history = Array.from({ length: 30 }, (_, i) => {
    const date = offsetDay(today, i - 29)
    const summary = counters(days.get(date) ?? [])
    return { ...summary, date, done: summary.completed }
  })
  const bucket = (time: number) => history[Math.floor((time - first) / 86400000)]
  const current = history.at(-1)!
  const distribution = { done: 0, running: 0, waiting: 0, failed: 0, other: 0 }
  for (const row of days.get(today) ?? []) {
    if (!row.progress.target) continue
    if (row.progress.met) distribution.done++
    else if (row.running) distribution.running++
    else if (row.records.some((r) => r.status === 'failed')) distribution.failed++
    else if (row.blocked) distribution.waiting++
    else distribution.other++
  }
  const rows = s.projects.map((project) => {
    const list = projects.get(project.id) ?? []
    return {
      project,
      tasks: s.tasks.filter((t) => !t.archived && t.projectId === project.id).length,
      waiting: 0,
      today: counters(list.filter((r) => r.day === today)),
      all: counters(list),
    }
  })
  const byId = new Map(rows.map((row) => [row.project.id, row]))
  const connected = s.devices.filter((d) => online(d, s.now))
  const deviceIds = new Set(connected.map((d) => d.id))
  let occupied = 0
  let waiting = 0
  for (const o of s.orders) {
    if (missingWrite(o)) continue
    const row = byId.get(o.project.id)
    // Outstanding handoffs can predate midnight. Pre-downloaded orders can start tomorrow.
    if (o.status === 'waiting' || o.status === 'review') {
      waiting++
      if (row) row.waiting++
    }
    if (occupying(o, s.now) && deviceIds.has(o.deviceId)) occupied++
  }
  let pending = 0
  let failed = 0
  function countLead(lead: { projectId: string; found?: number; updated?: number }) {
    const row = byId.get(lead.projectId)
    if (row) row.all.leads++
    const point = bucket(lead.found ?? lead.updated ?? 0)
    if (!point) return
    point.leads++
    if (point === current && row) row.today.leads++
  }
  for (const lead of s.leads) {
    if (lead.sync === 'pending') pending++
    if (lead.sync === 'failed') failed++
    countLead(lead)
  }
  for (const lead of s.tenders || []) countLead(lead)
  return {
    current,
    history,
    distribution,
    rows,
    accounts: s.projects.reduce((sum, p) => sum + p.accounts.length, 0),
    waiting,
    onlineCount: connected.length,
    paused: connected.filter((d) => d.paused).length,
    occupied,
    approvals: s.pending.filter((p) => p.expires > s.now).length,
    pending,
    failed,
    version: s.components.find((c) => c.active)?.version,
  }
}

export type Summary = ReturnType<typeof summarize>
