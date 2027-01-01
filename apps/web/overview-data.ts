import { missingWrite, online, type State, type Status } from '../../packages/core/model'
import { orderAttainment } from './attainment'
import { day, occupying, offsetDay, stamp } from './ui'

export function orderGroup(status: Status) {
  return status === 'done' || status === 'running' || status === 'waiting' || status === 'failed' ? status : 'other'
}

export function summarize(s: State) {
  // Match the execution center's scheduled date and the data center's discovery date, in Shanghai time.
  const today = day(s.now)
  const first = stamp(offsetDay(today, -29))
  const history = Array.from({ length: 30 }, (_, i) => ({
    date: offsetDay(today, i - 29),
    orders: 0,
    leads: 0,
    done: 0,
    target: 0,
    rate: 0,
  }))
  const bucket = (time: number) => history[Math.floor((time - first) / 86400000)]
  const current = history.at(-1)!
  const distribution = { done: 0, running: 0, waiting: 0, failed: 0, other: 0 }
  const counters = () => ({ orders: 0, done: 0, leads: 0, sumDone: 0, sumTarget: 0, met: 0, metrics: 0, rate: 0 })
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
    if (missingWrite(o)) continue
    const row = byId.get(o.project.id)
    const att = orderAttainment(o)
    // Outstanding handoffs can predate midnight. Pre-downloaded orders can start tomorrow.
    if (o.status === 'waiting' || o.status === 'review') {
      waiting++
      if (row) row.waiting++
    }
    if (occupying(o, s.now) && deviceIds.has(o.deviceId)) occupied++
    if (row) {
      row.all.orders++
      row.all.metrics++
      if (aMet(o.status, att.met)) row.all.met++
      if (o.status === 'done') row.all.done++
      if (att.target > 0) {
        row.all.sumDone += Math.min(att.completed, att.target)
        row.all.sumTarget += att.target
      }
    }
    const point = bucket(o.start)
    if (!point) continue
    point.orders++
    if (att.target > 0) {
      point.done += Math.min(att.completed, att.target)
      point.target += att.target
    }
    if (point !== current) continue
    distribution[orderGroup(o.status)]++
    if (row) {
      row.today.orders++
      row.today.metrics++
      if (aMet(o.status, att.met)) row.today.met++
      if (o.status === 'done') row.today.done++
      if (att.target > 0) {
        row.today.sumDone += Math.min(att.completed, att.target)
        row.today.sumTarget += att.target
      }
    }
  }
  for (const h of history) {
    h.rate = h.target > 0 ? Math.round((h.done / h.target) * 100) : 0
  }
  for (const row of rows) {
    row.today.rate = row.today.sumTarget > 0 ? Math.round((row.today.sumDone / row.today.sumTarget) * 100) : 0
    row.all.rate = row.all.sumTarget > 0 ? Math.round((row.all.sumDone / row.all.sumTarget) * 100) : 0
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

function aMet(status: Status, met: boolean) {
  return met || status === 'done'
}

export type Summary = ReturnType<typeof summarize>
