import { Fragment, useState } from 'react'
import { ChevronRight, Search } from 'lucide-react'
import { externalTender, missingWrite, type Order, type State } from '../../packages/core/model'
import { dailyProgress, dayKey, summarizeDailyGoals } from '../../packages/core/daily-goals'
import { accountLabel, isLocal } from './bindings'
import { metricDisplay, statuses, StatusTag, time, unit, useApp } from './ui'
import { channelNames, orderProgress, recordChannel, recordDone, summarizeMetrics, type MetricRow } from './goal-data'
import { Supplement } from './supplement'

export type AttainmentTier = 'done' | 'running' | 'waiting' | 'failed' | 'scheduled'
type Progress = ReturnType<typeof dailyProgress>

function percentages(p: Progress, unlimitedDone = false) {
  const pct = unlimitedDone ? 100 : Math.round(p.percent)
  const barPct = Math.min(100, pct)
  const heldPct = Math.min(100 - barPct, Math.round(dailyProgress(p.target, p.pendingQuota).percent))
  return { pct, barPct, heldPct }
}

export function orderAttainment(o: Order) {
  const p = orderProgress(o)
  const metric = externalTender(o.task) ? { label: '回传公告', unit: '份' } : metricDisplay(o)
  const unlimited = externalTender(o.task) && !p.target
  const met = p.target ? p.met : o.status === 'done'
  const blocked = ['waiting', 'review', 'failed'].includes(o.status)
  const tier: AttainmentTier = met
    ? 'done'
    : o.status === 'failed'
      ? 'failed'
      : blocked
        ? 'waiting'
        : ['running', 'recovering'].includes(o.status)
          ? 'running'
          : 'scheduled'
  return {
    ...metric,
    ...p,
    ...percentages(p, unlimited && met),
    unlimited,
    held: p.pendingQuota,
    remaining: p.gap,
    met,
    blocked,
    tier,
  }
}
export type OrderAttainment = ReturnType<typeof orderAttainment>

export function summarizeAttainment(orders: Order[]) {
  const rows = orders.filter((o) => !missingWrite(o)).map(orderAttainment)
  const sum = summarizeDailyGoals(rows.filter((a) => a.target > 0))
  return {
    totalMetrics: rows.length,
    metCount: rows.filter((a) => a.met).length,
    blockedCount: rows.filter((a) => a.blocked).length,
    runningCount: orders.filter((o) => !missingWrite(o) && ['running', 'recovering'].includes(o.status)).length,
    sumDone: sum.completed,
    sumTarget: sum.target,
    sumGap: sum.sumGap,
    sumExcess: sum.sumExcess,
    sumHeld: sum.pendingQuota,
    weightedPct: Math.round(sum.percent),
  }
}
export type AttainmentSummary = ReturnType<typeof summarizeAttainment>

export function orderAccountShort(devices: Parameters<typeof accountLabel>[0], o: Order) {
  if (externalTender(o.task)) return '外部 Agent'
  if (isLocal(o.account)) return o.account.profile
  const full = accountLabel(devices, o.account)
  return full.length > 14 ? full.slice(0, 5) + '…' + full.slice(-4) : full
}

function Badges({ p }: { p: Progress }) {
  return (
    <div className="comp-pills">
      {p.met ? (
        <span className="gap-pill gap-ok">✓ 已达标</span>
      ) : p.target > 0 ? (
        <span className="gap-pill gap-remain">差 {p.gap}</span>
      ) : null}
      {!!p.excess && p.target > 0 && <span className="gap-pill gap-excess">超 +{p.excess}</span>}
      {!!p.pendingQuota && (
        <span className="gap-pill gap-held" title="待核实占位，不计入已完成">
          待核 {p.pendingQuota}
        </span>
      )}
    </div>
  )
}

export function CompletionReadout({ o }: { o: Order }) {
  if (missingWrite(o)) return <span className="muted">历史只读 · 未授权提交</span>
  const a = orderAttainment(o)
  return (
    <div className="comp-cell">
      <div className="num">
        <strong>{a.completed}</strong>{' '}
        <span className="muted">{a.unlimited ? a.unit + ' · 不限额' : '/ ' + a.target + ' ' + a.unit}</span>
      </div>
      {a.unlimited ? a.met && <span className="gap-pill gap-ok">✓ 已完成</span> : <Badges p={a} />}
    </div>
  )
}

function Meter({
  p,
  tier,
  compact = false,
  unlimited = false,
}: {
  p: Progress
  tier: AttainmentTier
  compact?: boolean
  unlimited?: boolean
}) {
  const { pct, barPct, heldPct } = percentages(p, unlimited && p.met)
  return (
    <div className={'att-cell' + (compact ? ' is-compact' : '')}>
      <div className="att-top">
        <span className={'att-pct t-' + tier}>{unlimited ? (p.met ? '完成' : '—') : pct + '%'}</span>
        <span className="att-sub">
          {unlimited ? '采集回传' : p.met ? (p.excess ? '✓ 超 +' + p.excess : '✓ 已达标') : '差 ' + p.gap}
          {!!p.pendingQuota && ' · 待核 ' + p.pendingQuota}
        </span>
      </div>
      <div className={'att-bar' + (compact ? ' sm' : '')}>
        <span className={'att-seg-done t-' + tier} style={{ width: barPct + '%' }} />
        {!!heldPct && (
          <span className="att-seg-held" style={{ width: heldPct + '%' }} title={'待核 ' + p.pendingQuota} />
        )}
      </div>
    </div>
  )
}

export function AttainmentBar({ o, compact = false }: { o: Order; compact?: boolean }) {
  if (missingWrite(o)) return <span className="muted">不计入达成率</span>
  const a = orderAttainment(o)
  return <Meter p={a} tier={a.tier} compact={compact} unlimited={a.unlimited} />
}

export type GoalFilter = 'all' | 'unmet' | 'blocked' | 'met' | 'running' | 'initial' | 'supplement'
const tierOf = (r: MetricRow): AttainmentTier =>
  r.progress.met ? 'done' : r.blocked ? 'waiting' : r.running ? 'running' : 'scheduled'
function accountName(s: State, row: MetricRow) {
  const a = s.projects
    .find((p) => p.id === row.projectId)
    ?.accounts.find((a) => a.platform === row.platform && a.account === row.account)
  return a ? accountLabel(s.devices, a) : row.account
}

function DetailRows({ row, onSelect }: { row: MetricRow; onSelect: (id: string) => void }) {
  const { s } = useApp()
  return (
    <div className="daily-children">
      {row.records.map((r) => {
        const o = s.orders.find((o) => o.id === r.id)
        return (
          <div key={r.id} className="daily-child">
            <span className="mono">
              {time(r.start ?? r.created)} · {r.id.slice(0, 8)}
            </span>
            <span>
              {r.taskName}{' '}
              <span className="daily-channel">
                · {recordChannel(r)}{r.dailyKind === 'initial' ? ' · 手动派单' : r.dailyKind === 'supplement' ? ' · 补量单' : o?.dailyLimited ? ' · 日指标派单' : ''}
              </span>
            </span>
            <span>
              已确认 {recordDone(r)} / {r.limit || '—'} · 待核 {r.stats.pendingQuota ?? 0}
            </span>
            {o ? <StatusTag order={o} /> : <span>{r.status ? statuses[r.status][0] : ''} · 已清理</span>}
            {o ? (
              <div className="tools">
                <button className="link" onClick={() => onSelect(r.id)}>
                  定位
                </button>
                <a href={'#orders/' + r.id}>
                  {['waiting', 'paused', 'recovering'].includes(o.status) ? '查看续领' : '详情'}
                </a>
              </div>
            ) : (
              <small>已归档成果，无原单详情</small>
            )}
          </div>
        )
      })}
    </div>
  )
}

function MetricLine({
  row,
  onSelect,
  selectedId,
}: {
  row: MetricRow
  onSelect: (id: string) => void
  selectedId?: string
}) {
  const { s } = useApp()
  const [open, toggle] = useState(false)
  const { goal: g, progress: p, records } = row
  const order = s.orders.find((o) => records.some((r) => r.id === o.id))
  const project = s.projects.find((x) => x.id === row.projectId)
  const select = () => {
    if (order) onSelect(order.id)
    if (records.length && g) toggle(!open)
  }
  const chosen = records.some((r) => r.id === selectedId)
  return (
    <>
      <tr className={['clickable', chosen ? 'chosen' : '', row.blocked ? 'row-alert' : ''].join(' ')} onClick={select}>
        <td>
          <div className="goal-title">
            <strong>{accountName(s, row)}</strong>
            <span className="plat-chip">{row.platform}</span>
            {g && g.channel !== 'primary' && <span className="plat-chip">{channelNames[g.channel]}</span>}
          </div>
          <div className="goal-sub">
            {project?.name} · {row.taskName}
          </div>
        </td>
        <td className="mono goal-target">
          <span>
            {p.target ? p.completed + ' / ' + p.target : p.completed + ' · 不限额'}
            {g && <small>{unit(g.kind)}</small>}
          </span>
        </td>
        <td>{p.target ? <Badges p={p} /> : <span>不限额</span>}</td>
        <td>
          <Meter p={p} tier={tierOf(row)} unlimited={!p.target} />
        </td>
        <td>
          {!records.length ? (
            <span className="plat-chip">{row.dispatch?.status ?? '未派单'}</span>
          ) : g ? (
            <button
              className="link"
              aria-expanded={open}
              onClick={(e) => {
                e.stopPropagation()
                select()
              }}
            >
              <ChevronRight size={14} />含 {records.length} 单
            </button>
          ) : order ? (
            <StatusTag order={order} />
          ) : (
            <small>已清理 · 保留成果</small>
          )}
          {g && !!records.length && (
            <small>
              {row.dispatch?.status ?? (row.running ? '执行中' : row.blocked ? '待核对' : p.outstanding ? '在途 ' + p.outstanding : '已结算')}
            </small>
          )}
        </td>
        <td className="col-num">
          {g ? <Supplement row={row} /> : order ? <a href={'#orders/' + order.id}>详情</a> : null}
        </td>
      </tr>
      {open && (
        <tr className="daily-detail">
          <td colSpan={6}>
            <DetailRows row={row} onSelect={onSelect} />
          </td>
        </tr>
      )}
    </>
  )
}

export function AccountGoalBoard({
  metrics,
  date,
  selectedId,
  onSelect,
  filter,
  onFilterChange: setFilter,
}: {
  metrics: MetricRow[]
  date: string
  selectedId?: string
  onSelect: (id: string) => void
  filter: GoalFilter
  onFilterChange: (f: GoalFilter) => void
}) {
  const { s } = useApp()
  const [sort, setSort] = useState<'gap' | 'pct'>('gap')
  const [query, setQuery] = useState('')
  const daily = metrics.filter((r) => r.goal)
  const counts = {
    all: metrics.length,
    initial: metrics.filter((r) => r.dispatch?.status === '待派单').length,
    supplement: metrics.filter((r) => r.dispatch?.status === '可补余量').length,
    unmet: metrics.filter((r) => !r.progress.met).length,
    running: metrics.filter((r) => r.running).length,
    blocked: metrics.filter((r) => r.blocked).length,
    met: metrics.filter((r) => r.progress.met).length,
  }
  const q = query.trim().toLowerCase()
  const rows = metrics
    .filter((r) => {
      if (
        (filter === 'initial' && r.dispatch?.status !== '待派单') ||
        (filter === 'supplement' && r.dispatch?.status !== '可补余量') ||
        (filter === 'running' && !r.running) ||
        (filter === 'unmet' && r.progress.met) ||
        (filter === 'blocked' && !r.blocked) ||
        (filter === 'met' && !r.progress.met)
      )
        return false
      return (
        !q ||
        [
          r.taskName,
          r.account,
          r.platform,
          accountName(s, r),
          s.projects.find((p) => p.id === r.projectId)?.name,
          ...r.records.map((x) => x.id),
        ].some((x) => x?.toLowerCase().includes(q))
      )
    })
    .sort((x, y) =>
      sort === 'gap'
        ? Number(y.blocked) - Number(x.blocked) || y.progress.gap - x.progress.gap
        : y.progress.percent - x.progress.percent,
    )
  const title = date === dayKey(s.now) ? '今日账号指标达成看板' : date + ' 账号指标达成看板'
  return (
    <section className="box goal-board" aria-label={title}>
      <div className="card-head">
        <h2>
          {title} <span className="pill-count pill-neutral">已派 {daily.filter((r) => r.records.length).length} / {daily.length} 项日指标</span>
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
              ['initial', `待派单 (${counts.initial})`],
              ['supplement', `可补量 (${counts.supplement})`],
              ['unmet', `未达标 (${counts.unmet})`],
              ['running', `推进中 (${counts.running})`],
              ['blocked', `受阻预警 (${counts.blocked})`],
              ['met', `已达标 (${counts.met})`],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              className="filter-chip"
              aria-pressed={filter === k}
              onClick={() => setFilter(k)}
            >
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
              <th>账号 · 项目 · 模板</th>
              <th>完成 / 目标</th>
              <th>达标情况</th>
              <th>达成率</th>
              <th>执行单</th>
              <th className="col-num">操作</th>
            </tr>
          </thead>
          <tbody>
            {[true, false].map((daily) => {
              const group = rows.filter((row) => !!row.goal === daily)
              if (!group.length) return null
              return (
                <Fragment key={String(daily)}>
                  {!daily && (
                    <tr className="daily-divider">
                      <td colSpan={6}>未纳入日指标的执行单 · {group.length} 单</td>
                    </tr>
                  )}
                  {group.map((row) => (
                    <MetricLine key={row.id} row={row} onSelect={onSelect} selectedId={selectedId} />
                  ))}
                </Fragment>
              )
            })}
            {!rows.length && (
              <tr>
                <td colSpan={6} className="goal-empty">
                  {metrics.length ? '当前筛选条件下没有账号指标' : '当天暂无指标或执行单'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  )
}

export function ProjectGoalCards({ rows }: { rows: MetricRow[] }) {
  const { s } = useApp()
  const sum = summarizeMetrics(rows)
  if (!rows.length) return null
  return (
    <div className="stack">
      <div className="bar">
        <h3>
          今日账号指标 · {sum.target ? sum.rate + '%' : '—'}（{sum.metCount} / {sum.totalMetrics} 达标）
        </h3>
        <small>
          已确认 {sum.completed} / {sum.target} · 缺口 {sum.sumGap} · 超额 {sum.sumExcess} · 待核 {sum.pendingQuota}
        </small>
      </div>
      <div className="proj-goal-grid">
        {rows.map((row) => (
          <div
            key={row.id}
            className={'proj-goal-card ' + (row.progress.met ? 'is-done' : row.blocked ? 'is-blocked' : '')}
          >
            <strong>
              {accountName(s, row)} · {row.platform}
            </strong>
            <div className="goal-card-sub">
              {row.taskName} {row.goal && channelNames[row.goal.channel]}
            </div>
            <Meter p={row.progress} tier={tierOf(row)} compact unlimited={!row.progress.target} />
            <div className="bar goal-card-foot">
              <span>
                {row.progress.completed} / {row.progress.target || '不限额'}
              </span>
              {row.records.length ? (
                <>
                  <a
                    href={
                      row.records.length === 1 && s.orders.some((o) => o.id === row.records[0].id)
                        ? '#orders/' + row.records[0].id
                        : '#today'
                    }
                  >
                    含 {row.records.length} 单
                  </a>
                  {row.dispatch?.reason && <span>{row.dispatch.reason}</span>}
                </>
              ) : (
                <span>{row.dispatch?.status ?? '未派单'}</span>
              )}
              <Supplement row={row} />
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
