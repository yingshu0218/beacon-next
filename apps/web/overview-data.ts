import { online, type State, type Status } from '../../packages/core/model'
import { day, occupying, offsetDay, stamp } from './ui'

export function orderGroup(status: Status) {
  return status === 'done' || status === 'running' || status === 'waiting' || status === 'failed' ? status : 'other'
}

export function summarize(s: State) {
  // Match the execution center's scheduled date and the data center's discovery date, in Shanghai time.
  const today = day(s.now)
  const first = stamp(offsetDay(today, -29))
  const history = Array.from({ length: 30 }, (_, i) => ({ date: offsetDay(today, i - 29), orders: 0, leads: 0 }))
  const bucket = (time: number) => history[Math.floor((time - first) / 86400000)]
  const current = history.at(-1)!
  const distribution = { done: 0, running: 0, waiting: 0, failed: 0, other: 0 }
  const counters = () => ({ orders: 0, done: 0, leads: 0 })
  const rows = s.projects.map((project) => ({ project, tasks: 0, waiting: 0, today: counters(), all: counters() }))
  const byId = new Map(rows.map((row) => [row.project.id, row]))
  for (const task of s.tasks) {
    const row = byId.get(task.projectId)
    if (row) row.tasks++
  }

  const connected = s.devices.filter((d) => online(d, s.now))
  const deviceIds = new Set(connected.map((d) => d.id))
  let occupied = 0
  let waiting = 0
  for (const o of s.orders) {
    const row = byId.get(o.project.id)
    // Outstanding handoffs can predate midnight. Pre-downloaded orders can start tomorrow.
    if (o.status === 'waiting' || o.status === 'review') {
      waiting++
      if (row) row.waiting++
    }
    if (occupying(o, s.now) && deviceIds.has(o.deviceId)) occupied++
    if (row) {
      row.all.orders++
      if (o.status === 'done') row.all.done++
    }
    const point = bucket(o.start)
    if (!point) continue
    point.orders++
    if (point !== current) continue
    distribution[orderGroup(o.status)]++
    if (row) {
      row.today.orders++
      if (o.status === 'done') row.today.done++
    }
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
