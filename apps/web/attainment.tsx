import { useMemo, useState } from 'react'
import { ChevronRight, Search } from 'lucide-react'
import { missingWrite, externalTender, type Order } from '../../packages/core/model'
import { accountLabel, isLocal } from './bindings'
import { metricDisplay, quantity, StatusTag, time, useApp } from './ui'

export type AttainmentTier = 'done' | 'running' | 'waiting' | 'failed' | 'scheduled'

export type OrderAttainment = {
  label: string
  unit: string
  target: number
  unlimited: boolean
  completed: number
  held: number
  remaining: number
  pct: number
  heldPct: number
  met: boolean
  blocked: boolean
  tier: AttainmentTier
}

export type AttainmentSummary = {
  totalMetrics: number
  metCount: number
  blockedCount: number
  runningCount: number
  sumDone: number
  sumTarget: number
  sumHeld: number
  weightedPct: number
}

export function orderAttainment(o: Order): OrderAttainment {
  const isExt = externalTender(o.task)
  const metric = isExt ? { label: '回传公告', unit: '份' } : metricDisplay(o)
  const fixedLimit = o.tenderNotices?.length ?? o.task.limit
  const unlimited = isExt && !fixedLimit
  const target = unlimited ? 0 : Math.max(0, fixedLimit || 0)
  // 仅计已确认成果，待核实占位 pendingQuota 绝不混入已完成
  const completed = Math.max(0, (isExt ? o.stats.read : quantity(o)) ?? 0)
  const held = Math.max(0, o.stats.pendingQuota ?? 0)
  const remaining = target > 0 ? Math.max(0, target - completed) : 0
  const pct = target > 0 ? Math.min(100, Math.round((completed / target) * 100)) : o.status === 'done' ? 100 : 0
  const heldPct = target > 0 ? Math.min(100 - pct, Math.round((held / target) * 100)) : 0
  const met = target > 0 ? completed >= target : o.status === 'done'
  const blocked = o.status === 'waiting' || o.status === 'review' || o.status === 'failed'
  const tier: AttainmentTier = met
    ? 'done'
    : o.status === 'failed'
      ? 'failed'
      : o.status === 'waiting' || o.status === 'review'
        ? 'waiting'
        : o.status === 'running' || o.status === 'recovering'
          ? 'running'
          : 'scheduled'
  return {
    label: metric.label,
    unit: metric.unit,
    target,
    unlimited,
    completed,
    held,
    remaining,
    pct,
    heldPct,
    met,
    blocked,
    tier,
  }
}

export function summarizeAttainment(orders: Order[]): AttainmentSummary {
  let totalMetrics = 0
  let metCount = 0
  let blockedCount = 0
  let runningCount = 0
  let sumDone = 0
  let sumTarget = 0
  let sumHeld = 0
  for (const o of orders) {
    if (missingWrite(o)) continue
    totalMetrics++
    const a = orderAttainment(o)
    if (a.met) metCount++
    if (a.blocked) blockedCount++
    if (o.status === 'running' || o.status === 'recovering') runningCount++
    sumHeld += a.held
    if (a.target > 0) {
      sumDone += Math.min(a.completed, a.target)
      sumTarget += a.target
    }
  }
  return {
    totalMetrics,
    metCount,
    blockedCount,
    runningCount,
    sumDone,
    sumTarget,
    sumHeld,
    weightedPct: sumTarget > 0 ? Math.round((sumDone / sumTarget) * 100) : 0,
  }
}

export function orderAccountShort(devices: Parameters<typeof accountLabel>[0], o: Order) {
  if (externalTender(o.task)) return '外部 Agent'
  if (isLocal(o.account)) return o.account.profile
  const full = accountLabel(devices, o.account)
  return full.length > 14 ? full.slice(0, 5) + '…' + full.slice(-4) : full
}

export function CompletionReadout({ o }: { o: Order }) {
  if (missingWrite(o)) return <span className="muted">历史只读 · 未授权提交</span>
  const a = orderAttainment(o)
  if (a.unlimited) {
    return (
      <div className="comp-cell">
        <div className="num">
          <strong>{a.completed}</strong> <span className="muted">{a.unit} · 不限额</span>
        </div>
        {a.met && (
          <div className="comp-pills">
            <span className="gap-pill gap-ok">✓ 已完成</span>
          </div>
        )}
      </div>
    )
  }
  return (
    <div className="comp-cell">
      <div className="num">
        <strong>{a.completed}</strong>{' '}
        <span className="muted">
          / {a.target} {a.unit}
        </span>
      </div>
      <div className="comp-pills">
        {a.remaining === 0 && a.target > 0 ? (
          <span className="gap-pill gap-ok">✓ 已达标</span>
        ) : a.target > 0 ? (
          <span className="gap-pill gap-remain">差 {a.remaining}</span>
        ) : null}
        {a.held > 0 && (
          <span className="gap-pill gap-held" title="待核实占位，不计入已完成">
            待核 {a.held}
          </span>
        )}
      </div>
    </div>
  )
}

export function AttainmentBar({ o, compact = false }: { o: Order; compact?: boolean }) {
  if (missingWrite(o)) return <span className="muted">不计入达成率</span>
  const a = orderAttainment(o)
  const sub = a.unlimited
    ? a.met
      ? '已完成'
      : '采集回传'
    : a.remaining === 0 && a.target > 0
      ? '已达标'
      : a.target > 0
        ? `差 ${a.remaining} ${a.unit}${a.held ? ` · 待核 ${a.held}` : ''}`
        : '—'
  return (
    <div className={'att-cell' + (compact ? ' is-compact' : '')}>
      <div className="att-top">
        <span className={'att-pct t-' + a.tier}>{a.unlimited ? (a.met ? '完成' : '—') : a.pct + '%'}</span>
        <span className="att-sub">{sub}</span>
      </div>
      <div className={'att-bar' + (compact ? ' sm' : '')}>
        <span className={'att-seg-done t-' + a.tier} style={{ width: (a.unlimited ? (a.met ? 100 : 0) : a.pct) + '%' }} />
        {a.heldPct > 0 && (
          <span
            className="att-seg-held"
            style={{ width: a.heldPct + '%' }}
            title={`待核实占位 ${a.held} ${a.unit}（不计入已完成）`}
          />
        )}
      </div>
    </div>
  )
}

type GoalFilter = 'all' | 'unmet' | 'blocked' | 'met'

export function AccountGoalBoard({
  orders,
  selectedId,
  onSelect,
  filter: controlledFilter,
  onFilterChange,
}: {
  orders: Order[]
  selectedId?: string
  onSelect: (id: string) => void
  filter?: GoalFilter
  onFilterChange?: (f: GoalFilter) => void
}) {
  const { s } = useApp()
  const [innerFilter, setInnerFilter] = useState<GoalFilter>('all')
  const [sort, setSort] = useState<'gap' | 'pct'>('gap')
  const [query, setQuery] = useState('')
  const filter = controlledFilter ?? innerFilter
  const setFilter = onFilterChange ?? setInnerFilter

  const counts = useMemo(() => {
    const sum = summarizeAttainment(orders)
    return {
      all: orders.length,
      unmet: orders.filter((o) => !orderAttainment(o).met).length,
      blocked: sum.blockedCount,
      met: sum.metCount,
    }
  }, [orders])

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase()
    const filtered = orders.filter((o) => {
      const a = orderAttainment(o)
      if (filter === 'unmet' && a.met) return false
      if (filter === 'blocked' && !a.blocked) return false
      if (filter === 'met' && !a.met) return false
      if (!q) return true
      return [
        o.id,
        o.project.name,
        o.task.name,
        o.account.platform,
        accountLabel(s.devices, o.account),
        s.devices.find((d) => d.id === o.deviceId)?.name || '',
      ].some((v) => v.toLowerCase().includes(q))
    })
    return [...filtered].sort((x, y) => {
      const a = orderAttainment(x)
      const b = orderAttainment(y)
      if (sort === 'gap') return Number(b.blocked) - Number(a.blocked) || b.remaining - a.remaining
      return b.pct - a.pct || b.completed - a.completed
    })
  }, [orders, filter, sort, query, s.devices])

  return (
    <section className="box goal-board" aria-label="今日账号指标达成看板">
      <div className="card-head">
        <h2>
          今日账号指标达成看板 <span className="pill-count pill-neutral">{orders.length} 项</span>
        </h2>
        <div className="att-legend">
          <span>
            <i className="att-lg-done" />
            已确认
          </span>
          <span>
            <i className="att-lg-held" />
            待核占用（不计完成）
          </span>
        </div>
      </div>
      <div className="filter-bar">
        <div className="search-wrap">
          <Search />
          <input
            type="search"
            aria-label="搜索账号或指标"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索账号、平台或指标项…"
          />
        </div>
        <div className="chip-filters" role="group" aria-label="指标筛选">
          {(
            [
              ['all', `全部 (${counts.all})`],
              ['unmet', `未达标 (${counts.unmet})`],
              ['blocked', `受阻预警 (${counts.blocked})`],
              ['met', `已达标 (${counts.met})`],
            ] as const
          ).map(([k, label]) => (
            <button key={k} type="button" className="filter-chip" aria-pressed={filter === k} onClick={() => setFilter(k)}>
              {label}
            </button>
          ))}
        </div>
        <div className="segmented" style={{ marginLeft: 'auto' }} role="group" aria-label="排序方式">
          <button type="button" aria-pressed={sort === 'gap'} onClick={() => setSort('gap')}>
            缺口优先
          </button>
          <button type="button" aria-pressed={sort === 'pct'} onClick={() => setSort('pct')}>
            达成率降序
          </button>
        </div>
      </div>
      <div className="goal-table-wrap">
        <table className="goal-table">
          <thead>
            <tr>
              <th>账号 · 平台 · 指标项</th>
              <th className="col-num">目标指标</th>
              <th>完成情况</th>
              <th style={{ minWidth: '176px' }}>达成率</th>
              <th>状态 / 设备</th>
              <th className="col-num">操作</th>
            </tr>
          </thead>
          <tbody>
            {rows.length ? (
              rows.map((o) => {
                const a = orderAttainment(o)
                const deviceName = s.devices.find((d) => d.id === o.deviceId)?.name || o.group || '自动分配'
                const rowClass = [
                  'clickable',
                  o.id === selectedId ? 'chosen' : '',
                  o.status === 'failed' ? 'row-fail' : o.status === 'waiting' || o.status === 'review' ? 'row-alert' : '',
                ]
                  .filter(Boolean)
                  .join(' ')
                return (
                  <tr key={o.id} className={rowClass} onClick={() => onSelect(o.id)}>
                    <td>
                      <div className="goal-title">
                        <strong>{orderAccountShort(s.devices, o)}</strong>
                        <span className="plat-chip">{o.account.platform}</span>
                        <span className="goal-metric-name">{o.task.name}</span>
                      </div>
                      <div className="goal-sub">
                        {o.project.name} · <span className="mono">{time(o.start)}</span> ·{' '}
                        <span className="mono">{o.id.slice(0, 8)}</span>
                      </div>
                    </td>
                    <td className="col-num mono goal-target">
                      {a.unlimited ? '不限额' : `${a.target} ${a.unit}`}
                    </td>
                    <td>
                      <CompletionReadout o={o} />
                    </td>
                    <td>
                      <AttainmentBar o={o} />
                    </td>
                    <td>
                      <StatusTag order={o} />
                      <small className="goal-device">{deviceName}</small>
                    </td>
                    <td className="col-num" onClick={(e) => e.stopPropagation()}>
                      <a className="link" href={'#orders/' + o.id}>
                        详情 <ChevronRight />
                      </a>
                    </td>
                  </tr>
                )
              })
            ) : (
              <tr>
                <td colSpan={6} className="goal-empty">
                  {orders.length ? '当前筛选条件下没有账号指标' : '当天还没有排期中的账号指标'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  )
}

export function ProjectGoalCards({ orders: all }: { orders: Order[] }) {
  const { s } = useApp()
  const orders = all.filter(o => !missingWrite(o))
  if (!orders.length) return null
  const sum = summarizeAttainment(orders)
  return (
    <div className="stack" style={{ gap: '0.7rem' }}>
      <div className="bar">
        <h3>
          账号指标达成 · 综合 <span className="mono">{sum.weightedPct}%</span>（{sum.metCount} / {sum.totalMetrics}{' '}
          达标）
        </h3>
        <small>
          已确认 {sum.sumDone} / {sum.sumTarget}
          {sum.sumHeld > 0 ? ` · 待核 ${sum.sumHeld}` : ''}
        </small>
      </div>
      <div className="proj-goal-grid">
        {orders.slice(0, 8).map((o) => {
          const a = orderAttainment(o)
          const cls = a.met
            ? 'is-done'
            : o.status === 'failed'
              ? 'is-failed'
              : o.status === 'waiting' || o.status === 'review'
                ? 'is-blocked'
                : ''
          return (
            <a key={o.id} href={'#orders/' + o.id} className={'proj-goal-card ' + cls}>
              <div className="bar" style={{ gap: '0.4rem' }}>
                <strong>
                  {orderAccountShort(s.devices, o)} · {o.account.platform}
                </strong>
                <span className={'att-pct t-' + a.tier}>{a.unlimited ? (a.met ? '完成' : '—') : a.pct + '%'}</span>
              </div>
              <div className="goal-card-sub">
                {o.task.name} · {a.unlimited ? '不限额' : `指标 ${a.target} ${a.unit}`}
              </div>
              <div className="att-bar sm">
                <span className={'att-seg-done t-' + a.tier} style={{ width: (a.unlimited ? (a.met ? 100 : 0) : a.pct) + '%' }} />
                {a.heldPct > 0 && <span className="att-seg-held" style={{ width: a.heldPct + '%' }} />}
              </div>
              <div className="bar goal-card-foot">
                <span>
                  已确认 {a.completed}
                  {a.unlimited ? ` ${a.unit}` : ` / ${a.target} ${a.unit}`}
                </span>
                <span>
                  {a.met ? '✓ 已达标' : a.unlimited ? '进行中' : `差 ${a.remaining}${a.held ? ` · 待核 ${a.held}` : ''}`}
                </span>
              </div>
            </a>
          )
        })}
      </div>
    </div>
  )
}
