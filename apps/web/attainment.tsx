import { Fragment, useState } from 'react'
import { ChevronRight, Search } from 'lucide-react'
import { externalTender, missingWrite, type Device, type Order, type State } from '../../packages/core/model'
import { dailyProgress, dayKey, summarizeDailyGoals } from '../../packages/core/daily-goals'
import { cleanTaskTitle, displayText, humanAccountName } from './bindings'
import { stopReasonLabel } from './order-issues'
import { metricDisplay, statuses, StatusTag, time, unit, useApp } from './ui'
import { channelNames, orderProgress, recordDone, summarizeMetrics, type MetricRow } from './goal-data'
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

export function orderAccountShort(devices: Device[], o: Order) {
  return humanAccountName(devices, o.account)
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

function ProgressBar({ barPct, heldPct, held, tier, compact }: {
  barPct: number
  heldPct: number
  held: number
  tier: AttainmentTier
  compact?: boolean
}) {
  return (
    <div className={'att-bar' + (compact ? ' sm' : '')}>
      <span className={'att-seg-done t-' + tier} style={{ width: barPct + '%' }} />
      {!!heldPct && <span className="att-seg-held" style={{ width: heldPct + '%' }} title={'待核 ' + held} />}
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
      <ProgressBar barPct={barPct} heldPct={heldPct} held={p.pendingQuota} tier={tier} compact={compact} />
    </div>
  )
}

export function AttainmentBar({ o, compact = false }: { o: Order; compact?: boolean }) {
  if (missingWrite(o)) return <span className="muted">不计入达成率</span>
  const a = orderAttainment(o)
  return <Meter p={a} tier={a.tier} compact={compact} unlimited={a.unlimited} />
}

export type GoalFilter = 'all' | 'unmet' | 'blocked' | 'met' | 'running' | 'initial' | 'supplement' | 'attention'
type GoalView = 'project' | 'gap' | 'pct'

function windowLabel(start: number, end?: number) {
  if (!end || end <= start) return time(start)
  return time(start) + '–' + (dayKey(start) !== dayKey(end) ? '次日 ' : '') + time(end)
}

function sceneText(message: string, order?: Order) {
  const detail = message.replace(/^(?:(?:(?:EGO 已)?强制停止|结束本轮|[a-zA-Z_]+)\s*·\s*)+/, '').replace(/\s+/g, ' ').trim()
  if (order?.stopReason === 'followRollback') {
    const count = order.followRollbacks?.consecutive || detail.match(/连续\s*(\d+)\s*次关注/)?.[1]
    if (count) return '连续 ' + count + ' 次关注回退停单'
  }
  return detail
}

function rowStatus(row: MetricRow, status: Order['status'] | undefined, stopLabel?: string) {
  if (row.progress.met && !row.blocked) return '已达标'
  if (status === 'stopped') return stopLabel ?? '已停单'
  if (status === 'failed') return stopLabel ?? '执行失败'
  if (row.dispatch) return displayText(row.dispatch.status)
  if (row.blocked) return '待核对'
  if (row.running) return '执行中'
  if (status === 'scheduled' || status === 'queued') return '已派单待领'
  return status ? statuses[status][0] : row.records.length ? '已归档' : '待派单'
}

// 现场提醒独立于派单保护。失败单仍可补余量，归档成果没有原单的停因和截止时间。
export function rowInsight(s: State, row: MetricRow, orders = new Map(s.orders.map(o => [o.id, o]))) {
  const batches = row.records.map(record => {
    const order = orders.get(record.id)
    const start = order?.start ?? record.start ?? record.created
    const end = order?.deadline ?? (order?.minutes ? start + order.minutes * 60000 : undefined)
    const attempt = order?.attempts.at(-1)
    const log = attempt?.logs.at(-1)
    const updated = Math.max(log?.at ?? 0, attempt?.end ?? 0, attempt?.manual?.updated ?? 0, attempt?.start ?? 0)
      || order?.created || record.created || start
    return { record, order, start, end, log, updated }
  })
  let latest: typeof batches[number] | undefined
  let first = Infinity, last = 0
  for (const batch of batches) {
    first = Math.min(first, batch.start)
    last = Math.max(last, batch.end ?? batch.start)
    if (latest?.order && !batch.order) continue
    if (!latest || (batch.order && !latest.order) || batch.updated > latest.updated ||
      (batch.updated === latest.updated && batch.start > latest.start)) latest = batch
  }
  const latestOrder = latest?.order
  const latestRecord = latest?.record
  const status = latestOrder?.status ?? latestRecord?.status
  const abnormal = row.blocked || (!row.progress.met && (status === 'stopped' || status === 'failed'))
  const stopLabel = stopReasonLabel(latestOrder?.stopReason)
  const statusLabel = rowStatus(row, status, stopLabel)
  const message = displayText(latestOrder?.message || latest?.log?.message || '')
  const unresolved = (latestOrder ?? latestRecord)?.stats.unresolved ?? 0
  let detail = sceneText(message, latestOrder)
  if (!detail) {
    if (statusLabel === '已派单待领') detail = '已下发，待本机领取'
    else if (row.progress.met) detail = '已完成今日目标'
    else if (!latest) detail = row.dispatch?.original ? '请先核对原单' : '尚未派单'
    else if (!latestOrder) detail = '成果已归档'
    else if (row.running) detail = '正在执行任务'
    else detail = statusLabel === '可补余量' ? '本批已结束，目标未达标' : statusLabel
  }
  if (unresolved && !detail.includes('未决')) detail += ' · 含 ' + unresolved + ' 条未决'
  const headline = (latest ? time(latest.updated) + ' ' : '') + detail
  const windowText = batches.length ? windowLabel(first, last) : ''
  return { row, batches, latestOrder, latestRecord, abnormal, stopLabel, statusLabel, headline, message, windowText }
}

function rowNames(s: State, row: MetricRow, order?: Order) {
  const project = s.projects.find(p => p.id === row.projectId) ?? order?.project
  const account = row.dispatch?.account ?? project?.accounts.find(a => a.platform === row.platform && a.account === row.account)
    ?? order?.account
  const projectName = displayText(project?.name ?? '') || '未命名项目'
  const accountName = account ? humanAccountName(s.devices, account) : '未命名账号'
  const taskTitle = cleanTaskTitle(row.taskName, projectName, accountName)
  return { projectName, accountName, taskTitle, profile: account?.profile }
}

export function boardRows(s: State, metrics: MetricRow[]) {
  const orders = new Map(s.orders.map(o => [o.id, o]))
  return metrics.map(row => {
    const insight = rowInsight(s, row, orders)
    return { ...insight, ...rowNames(s, row, insight.latestOrder) }
  })
}

type BoardRow = ReturnType<typeof boardRows>[number]

function DetailRows({ item, onSelect }: { item: BoardRow; onSelect: (id: string) => void }) {
  return (
    <div className="daily-children">
      {item.batches.map(({ record: r, order, start, end }) => (
        <div key={r.id} className="daily-child">
          <span className="num">{windowLabel(start, end)}</span>
          <span>{r.dailyKind === 'supplement' ? '补量单' : order?.planId ? '计划派单' : '手动派单'}</span>
          <span>已确认 {recordDone(r)} / {r.limit || '不限额'}（待核 {r.stats.pendingQuota ?? 0}）</span>
          <span>
            {order ? <StatusTag order={order} /> : r.status && statuses[r.status][0]}
            {order?.stopReason && <> · {stopReasonLabel(order.stopReason)}</>}
          </span>
          {order ? (
            <div className="tools">
              <button type="button" className="link" onClick={() => onSelect(r.id)}>定位</button>
              <a href={'#orders/' + r.id}>查看详情</a>
            </div>
          ) : <small>已归档成果，无原单详情</small>}
        </div>
      ))}
    </div>
  )
}

function MetricLine({ item, grouped, onSelect, selectedId }: {
  item: BoardRow
  grouped: boolean
  onSelect: (id: string) => void
  selectedId?: string
}) {
  const [open, toggle] = useState(false)
  const { row, accountName, projectName, taskTitle, latestOrder, latestRecord, abnormal, statusLabel } = item
  const { goal, progress: p, records } = row
  const channel = goal?.channel ?? latestRecord?.channel
  const kind = goal?.kind ?? latestRecord?.kind
  const tier: AttainmentTier = abnormal ? 'waiting' : p.met ? 'done' : p.pendingQuota ? 'waiting'
    : row.running || p.completed ? 'running' : 'scheduled'
  const { pct, barPct, heldPct } = percentages(p)
  const chosen = records.some(r => r.id === selectedId)
  const select = () => toggle(value => !value)
  const dispatch = displayText(row.dispatch?.status ?? '')
  return (
    <>
      <tr
        className={['metric-line', records.length ? 'clickable' : '', chosen ? 'chosen' : '', abnormal ? 'row-alert' : ''].join(' ')}
        onClick={records.length ? select : undefined}
      >
        <td>
          <div className="goal-title">
            <strong>{accountName}</strong>
            <span className="plat-chip">{row.platform}</span>
            {channel && channel !== 'primary' && <span className="plat-chip">{channelNames[channel]}</span>}
          </div>
          <div className="goal-sub">
            {!grouped && projectName !== accountName && projectName + ' · '}{taskTitle}
          </div>
        </td>
        <td>
          <div className="goal-progress num">
            <strong>{p.completed} / {p.target ? p.target + ' ' + (kind ? unit(kind) : '') : '不限额'}</strong>
            {!!p.target && <span className={'att-pct t-' + tier}>{pct}%</span>}
            <Badges p={p} />
          </div>
          {!!p.target && <ProgressBar barPct={barPct} heldPct={heldPct} held={p.pendingQuota} tier={tier} />}
        </td>
        <td>
          <div className="goal-title">
            <span className={'scene-status t-' + tier}>{statusLabel}</span>
            {item.stopLabel && item.stopLabel !== statusLabel && <span className="plat-chip">{item.stopLabel}</span>}
            {dispatch && dispatch !== statusLabel && <span className="plat-chip">{dispatch}</span>}
          </div>
          <small className="scene-summary" title={item.message || item.headline}>{item.headline}</small>
        </td>
        <td>
          {records.length ? (
            <>
              <button type="button" className="link" aria-expanded={open} onClick={e => {
                e.stopPropagation()
                select()
              }}>
                <ChevronRight />含 {records.length} 单
              </button>
              <small className="num">{item.windowText}</small>
            </>
          ) : <span className="plat-chip">未派单</span>}
        </td>
        <td className="col-num" onClick={e => e.stopPropagation()}>
          {goal && <Supplement row={row} />}
          {!row.dispatch && latestOrder && <a href={'#orders/' + latestOrder.id}>查看详情</a>}
          {!latestOrder && records.length > 0 && !row.dispatch && <small>无原单详情</small>}
        </td>
      </tr>
      {open && records.length > 0 && (
        <tr className="daily-detail">
          <td colSpan={5}><DetailRows item={item} onSelect={onSelect} /></td>
        </tr>
      )}
    </>
  )
}

const filters: [GoalFilter, string, (item: BoardRow) => boolean][] = [
  ['all', '全部', () => true],
  ['initial', '待派单', ({ row }) => row.dispatch?.status === '待派单'],
  ['supplement', '可补量', ({ row }) => row.dispatch?.status === '可补余量'],
  ['unmet', '未达标', ({ row }) => !row.progress.met],
  ['running', '推进中', ({ row }) => row.running],
  ['blocked', '受阻预警', ({ row }) => row.blocked],
  ['met', '已达标', ({ row }) => row.progress.met],
  ['attention', '需关注', item => item.abnormal],
]
const views = [['project', '按项目'], ['gap', '缺口优先'], ['pct', '达成率']] as const
const natural = new Intl.Collator('zh-CN', { numeric: true }).compare

function projectGroups(items: BoardRow[]) {
  const grouped = new Map<string, BoardRow[]>()
  for (const item of items) {
    const id = item.row.projectId
    const group = grouped.get(id)
    if (group) group.push(item)
    else grouped.set(id, [item])
  }
  return Array.from(grouped, ([id, rows]) => {
    const sum = summarizeMetrics(rows.map(item => item.row))
    const alerts = rows.filter(item => item.abnormal).length
    const priority = alerts ? 2 : rows.some(item => item.row.running) ? 1 : 0
    rows.sort((a, b) => natural(a.row.platform, b.row.platform) ||
      Number(b.taskTitle.includes('互关')) - Number(a.taskTitle.includes('互关')) ||
      natural(a.taskTitle, b.taskTitle) || natural(a.accountName, b.accountName))
    return { id, name: rows[0].projectName, sum, alerts, priority, rows }
  }).sort((a, b) => b.priority - a.priority || natural(a.name, b.name))
}

export function AccountGoalBoard({ items, date, selectedId, onSelect, filter, onFilterChange }: {
  items: BoardRow[]
  date: string
  selectedId?: string
  onSelect: (id: string) => void
  filter: GoalFilter
  onFilterChange: (f: GoalFilter) => void
}) {
  const { s } = useApp()
  const [view, setView] = useState<GoalView>('project')
  const [query, setQuery] = useState('')
  const daily = items.filter(item => item.row.goal)
  const q = query.trim().toLowerCase()
  const matches = filters.find(([key]) => key === filter)![2]
  const visible = items.filter(matches).filter(({ row, projectName, accountName, taskTitle, profile, batches }) =>
    !q || [projectName, accountName, taskTitle, row.taskName, row.account, row.platform, profile,
      ...batches.flatMap(({ record, order }) => [record.id, record.taskName, order?.account.profile]),
    ].some(value => value?.toLowerCase().includes(q)),
  )
  const title = date === dayKey(s.now) ? '今日账号指标达成看板' : date + ' 账号指标达成看板'
  const line = (item: BoardRow) => (
    <MetricLine key={item.row.id} item={item} grouped={view === 'project'} onSelect={onSelect} selectedId={selectedId} />
  )
  return (
    <section className="box goal-board" aria-label={title}>
      <div className="card-head">
        <h2>{title} <small>已派 {daily.filter(item => item.row.records.length).length} / {daily.length} 项日指标</small></h2>
        <div className="segmented" role="group" aria-label="排序方式">
          {views.map(([key, label]) => (
            <button key={key} type="button" aria-pressed={view === key} onClick={() => setView(key)}>{label}</button>
          ))}
        </div>
      </div>
      <div className="filter-bar">
        <div className="search-wrap">
          <Search />
          <input type="search" aria-label="搜索账号或指标" value={query} onChange={e => setQuery(e.target.value)}
            placeholder="搜索账号、任务或项目" />
        </div>
        <div className="chip-filters" role="group" aria-label="指标筛选">
          {filters.map(([key, label, test]) => (
            <button key={key} type="button" className="filter-chip" aria-pressed={filter === key}
              onClick={() => onFilterChange(key)}>
              {label} ({items.filter(test).length})
            </button>
          ))}
        </div>
      </div>
      <div className="goal-table-wrap">
        <table className="goal-table">
          <thead>
            <tr>
              <th>账号与任务</th>
              <th>完成进度</th>
              <th>状态与最新现场</th>
              <th>今日批次</th>
              <th className="col-num">操作</th>
            </tr>
          </thead>
          <tbody>
            {[true, false].map(isDaily => {
              const rows = visible.filter(item => !!item.row.goal === isDaily)
              if (!rows.length) return null
              return (
                <Fragment key={String(isDaily)}>
                  {!isDaily && (
                    <tr className="daily-divider">
                      <td colSpan={5}>未纳入日指标的执行单 · {rows.length} 单</td>
                    </tr>
                  )}
                  {view === 'project' ? projectGroups(rows).map(({ id, name, sum, alerts, rows }) => (
                    <Fragment key={id}>
                      <tr className="project-group-row">
                        <td colSpan={5}>
                          <div className="project-summary num">
                            <strong>{name}</strong>
                            <span>达标 {sum.metCount} / {sum.totalMetrics}</span>
                            <span>{sum.sumDone} / {sum.sumTarget}</span>
                            <b>{sum.sumTarget ? sum.rate + '%' : '—'}</b>
                            {!!alerts && <span className="scene-status t-waiting">{alerts} 项需关注</span>}
                          </div>
                        </td>
                      </tr>
                      {rows.map(line)}
                    </Fragment>
                  )) : rows.sort((a, b) => view === 'gap'
                    ? b.row.progress.gap - a.row.progress.gap
                    : b.row.progress.percent - a.row.progress.percent).map(line)}
                </Fragment>
              )
            })}
            {!visible.length && (
              <tr>
                <td colSpan={5} className="goal-empty">
                  {items.length ? '当前筛选条件下没有账号指标' : '当天暂无指标或执行单'}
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
        {boardRows(s, rows).map(({ row, accountName, taskTitle, latestOrder }) => (
          <div
            key={row.id}
            className={'proj-goal-card ' + (row.progress.met ? 'is-done' : row.blocked ? 'is-blocked' : '')}
          >
            <strong>
              {accountName} · {row.platform}
            </strong>
            <div className="goal-card-sub">
              {taskTitle} {row.goal && channelNames[row.goal.channel]}
            </div>
            <Meter p={row.progress} compact unlimited={!row.progress.target}
              tier={row.progress.met ? 'done' : row.blocked ? 'waiting' : row.running ? 'running' : 'scheduled'} />
            <div className="bar goal-card-foot">
              <span>
                {row.progress.completed} / {row.progress.target || '不限额'}
              </span>
              {row.records.length ? (
                <>
                  <a href={row.records.length === 1 && latestOrder ? '#orders/' + latestOrder.id : '#today'}>
                    含 {row.records.length} 单
                  </a>
                  {row.dispatch?.reason && <span>{displayText(row.dispatch.reason)}</span>}
                </>
              ) : (
                <span>{displayText(row.dispatch?.status ?? '未派单')}</span>
              )}
              <Supplement row={row} />
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
