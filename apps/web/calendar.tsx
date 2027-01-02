import { dyStages, missingWrite, orderGoal, requiresWrite } from '../../packages/core/model'
import { dailyChannel } from '../../packages/core/daily-goals'
import { useState, type FormEvent } from 'react'
import { AccountGoalBoard, orderAccountShort, orderAttainment, type GoalFilter } from './attainment'
import { channelNames, metricRows, summarizeMetrics } from './goal-data'
import {
  AlertTriangle,
  Calendar,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Monitor,
  Plus,
  Pause,
} from 'lucide-react'
import { dyChannels, dyChannelNames, dyChoices, dySummary, type DyChannels, externalTender, isCommentOutreach, isCommentTask, isDyCommentTask, hasExecutor, online, orderConflicts, templates, type Order, type Plan, type Device } from '../../packages/core/model'
import { accountLabel, bindingBlocked, isLocal } from './bindings'
import { AccountPicker, accountSummary, allowedAccounts, initialAccounts } from './accounts'
import { tenderSummary } from './tender-task'
import {
  active,
  dateLabel,
  dateTime,
  day,
  Empty,
  ended,
  Field,
  go,
  Heading,
  isLeads,
  occupying,
  offsetDay,
  progress,
  quantity,
  ProjectSelect,
  Sheet,
  stamp,
  StatusTag,
  Submit,
  Tabs,
  time,
  metricDisplay,
  useApp,
  weekday,
  type Editor,
} from './ui'
const minute = 60000
const end = (o: Order) => o.start + o.minutes * minute
function blockName(o: Order) {
  if (o.task.kind === 'tender_research') return o.project.name + ' · ' + o.task.name
  const { platform } = o.account
  const account = isLocal(o.account) ? o.account.profile : o.account.account
  const short = account.length > 12 ? account.slice(0, 4) + '…' + account.slice(-4) : account
  const att = orderAttainment(o)
  return short + ' · ' + platform + ' · ' + o.task.name.replace(platform, '').trim() + (att.unlimited ? '' : ' · ' + att.pct + '%')
}
const pct = (o: Order) => orderAttainment(o).pct
const canMove = (o: Order) => ['scheduled', 'queued'].includes(o.status) && !o.attempts.length
const repeats = { once: '仅一次', daily: '每天', weekdays: '工作日' }

function Timeline({
  date,
  setDate,
  orders,
  selected,
  select,
  full = false,
  move,
}: {
  date: string
  setDate: (v: string) => void
  orders: Order[]
  selected?: string
  select: (o: Order) => void
  full?: boolean
  move?: (o: Order, start: number) => void
}) {
  const { s, projectId } = useApp()
  const zero = stamp(date)
  const isToday = date === day(s.now)
  const now = (s.now - zero) / minute
  const points = orders
    .filter((o) => end(o) > zero && o.start < zero + 86400000)
    .flatMap((o) => [(o.start - zero) / minute, (end(o) - zero) / minute])
  if (isToday) points.push(now)
  const first = points.length ? Math.min(...points) : 540
  const last = points.length ? Math.max(...points) : 660
  let low = Math.max(0, Math.floor(first / 30) * 30 - 30)
  const high = Math.min(1440, Math.max(Math.ceil(last / 30) * 30 + 30, low + 150))
  low = Math.max(0, Math.min(low, high - 150))
  const span = high - low
  const tick = span <= 180 ? 30 : span <= 420 ? 60 : span <= 780 ? 120 : 180
  const ticks = Array.from({ length: Math.floor(span / tick) + 1 }, (_, i) => low + i * tick)
  const x = (value: number) => ((value - low) / span) * 100 + '%'
  const rows: { id: string; name: string; device?: Device }[] = s.devices.map((d) => ({
    id: d.id,
    name: d.name,
    device: d,
  }))
  if (orders.some((o) => !rows.some((d) => d.id === o.deviceId))) rows.push({ id: '', name: '待分配设备' })
  return (
    <div className="box timeline">
      <div className="time-head">
        <h2>设备时间轴</h2>
        <div className="date-control">
          <button className="icon" aria-label="前一天" onClick={() => setDate(offsetDay(date, -1))}>
            <ChevronLeft />
          </button>
          <label>
            <Calendar />
            {dateLabel(date)}（{weekday(date)}）<ChevronDown />
            <input
              type="date"
              aria-label="选择日期"
              value={date}
              onClick={(e) => {
                try {
                  e.currentTarget.showPicker()
                } catch {}
              }}
              onChange={(e) => {
                if (e.target.value) setDate(e.target.value)
              }}
            />
          </label>
          <button className="icon" aria-label="后一天" onClick={() => setDate(offsetDay(date, 1))}>
            <ChevronRight />
          </button>
          {!isToday && (
            <button className="link" onClick={() => setDate(day(s.now))}>
              今天
            </button>
          )}
        </div>
        <div className="legend">
          <span>
            <i />
            执行中
          </span>
          <span>
            <i />
            待人工
          </span>
          <span>
            <i />
            已安排
          </span>
          <span>
            <i />
            空闲
          </span>
        </div>
      </div>
      {!rows.length ? (
        <Empty
          action={
            <button className="primary" onClick={() => go('devices')}>
              接入设备
            </button>
          }
        >
          还没有执行设备，先安装客户端并核对接入短码。
        </Empty>
      ) : (
        <div className="tracks">
          <div className="gridlines">
            {ticks.map((t) => (
              <span key={t} style={{ left: x(t) }}>
                <b>{t === 1440 ? '24:00' : time(zero + t * minute)}</b>
              </span>
            ))}
            {isToday && (
              <div className="cursor" style={{ left: x(now) }}>
                <b>{time(s.now)}</b>
              </div>
            )}
          </div>
          <div className="ruler" />
          {rows.map(({ id, device: d, name }) => {
            const list = orders
              .filter((o) => o.deviceId === id || (!id && !s.devices.some((d) => d.id === o.deviceId)))
              .sort((a, b) => a.start - b.start)
            const lanes: number[] = []
            const items = list.map((o) => {
              let lane = lanes.findIndex((v) => v <= o.start)
              if (lane < 0) lane = lanes.length
              lanes[lane] = end(o)
              return { o, lane }
            })
            const used = s.orders.filter((o) => o.deviceId === id && occupying(o, s.now)).length
            return (
              <div className="track" key={id}>
                <button className="device-line" onClick={() => go(id ? 'devices' : 'orders', id)}>
                  <Monitor />
                  <span>
                    <b>
                      <i className={'pilot ' + (d && online(d, s.now) ? 'on' : '')} />
                      {name}
                    </b>
                    <small>
                      {d
                        ? online(d, s.now)
                          ? used ? '执行中 ' + used + ' 单' : '空闲'
                          : '离线'
                        : '自动分配'}
                    </small>
                  </span>
                </button>
                <div
                  className="lane"
                  style={{ minHeight: 'calc(' + Math.max(1, lanes.length) + ' * var(--lane) + var(--lane-pad))' }}
                  onDragOver={(e) => {
                    if (move) e.preventDefault()
                  }}
                  onDrop={(e) => {
                    const item = list.find((o) => o.id === e.dataTransfer.getData('text/plain'))
                    if (!move || !item || !canMove(item)) return
                    const rect = e.currentTarget.getBoundingClientRect()
                    move(
                      item,
                      zero + minute * Math.round((low + ((e.clientX - rect.left) / rect.width) * span) / 5) * 5,
                    )
                  }}
                >
                  {items.map(({ o, lane }) => {
                    const begin = Math.min(high - 2, Math.max(low, (o.start - zero) / minute))
                    const width = (Math.max(1, Math.min(high, (end(o) - zero) / minute) - begin) / span) * 100
                    return (
                      <button
                        key={o.id}
                        className={'block ' + o.status + (selected === o.id ? ' selected' : '')}
                        aria-pressed={o.id === selected}
                        title={[o.project.name, o.task.name, o.account.platform, accountLabel(s.devices, o.account), time(o.start) + ' – ' + time(end(o))].join(' · ')}
                        draggable={full && canMove(o)}
                        onDragStart={(e) => e.dataTransfer.setData('text/plain', o.id)}
                        style={{
                          left: x(begin),
                          width: width + '%',
                          top: 'calc(' + lane + ' * var(--lane) + var(--lane-pad))',
                        }}
                        onClick={() => select(o)}
                      >
                        <span>
                          <b>
                            {blockName(o)}
                          </b>
                          <small>
                            {time(o.start)} – {time(end(o))}
                            {o.status === 'waiting' && (
                              <em>
                                <Pause />
                                待人工
                              </em>
                            )}
                          </small>
                        </span>
                        {o.status === 'running' && !externalTender(o.task) && quantity(o) != null && (
                          <span className="percent">
                            {pct(o)}%
                            <i>
                        <b style={{ width: Math.min(100, pct(o)) + '%' }} />
                            </i>
                          </span>
                        )}
                      </button>
                    )
                  })}
                  {!list.length && <span className="idle">{projectId ? '该项目暂无安排' : '暂无安排'}</span>}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

export function Metrics({ o }: { o: Order }) {
  const lead = isLeads(o.task.kind)
  const metric = metricDisplay(o)
  const metrics: [string, number | undefined, string][] = o.task.kind==='dy_inbox' ? [
    ['可见会话',o.stats.conversations,'个'],['未读会话',o.stats.unread,'个'],o.task.params.includeReplies?
      ['评论回复',o.stats.replyNotices,'条']:['状态未知',o.stats.unknownUnread,'个'],
  ] : externalTender(o.task) ? [
    ['回传公告', o.stats.read || 0, '份'], ['重复线索', o.stats.duplicates || 0, '条'], ['新增线索', o.stats.leads || 0, '条'],
  ] : o.task.kind === 'tender_research' ? [
    ['研判进度', o.stats.read, '份'], ['已检索', o.stats.scanned, '条'], ['新增线索', o.stats.leads, '条'],
  ] : [
    [metric.label, quantity(o), metric.unit],
    lead ? ['已读取评论', o.stats.comments, '条'] : o.attempts.at(-1)?.manual ? ['领取轮次', o.attempts.filter(a => a.manual).length, '轮'] : ['执行记录', o.attempts.length, '次'],
    o.task.kind.endsWith('_unfollow') && o.write ? ['回读确认',o.stats.unfollowReadback??0,'人'] :
      lead ? ['有效线索', o.stats.leads ?? (o.status === 'done' ? 0 : undefined), '条'] : o.attempts.at(-1)?.manual ? ['剩余目标', Math.max(0, o.task.limit - progress(o)), metric.unit] : ['计划时长', o.minutes, '分钟'],
  ]
  return (
    <div className="metrics">
      {metrics.map(([name, n, u], i) => (
        <div key={name}>
          <small>{name}</small>
          {n == null ? (
            <p>尚未回报</p>
          ) : (
            <div>
              <strong>{n}</strong>
              {!i && !externalTender(o.task) && o.task.kind!=='dy_inbox' && <> / {o.tenderNotices?.length ?? o.task.limit}</>} <span>{u}</span>
            </div>
          )}
        </div>
      ))}
    </div>
  )
}
export function Steps({ o }: { o: Order }) {
  if (externalTender(o.task)) return null
  if(o.protocol===2){
    const g=orderGoal(o)
    return <p>已核实 {g.completed} / {g.target} · 剩余 {g.remaining} · {o.attempts.filter(a=>a.manual).length} 轮</p>
  }
  const labels = templates[o.task.kind].steps
  const current = Math.min(labels.length - 1, o.step)
  return (
    <div className="steps">
      {labels.map((name, i) => {
        const done = o.status === 'done' || i < current
        return (
          <div key={name} className={done ? 'complete' : i === current && active(o) && (!o.attempts.at(-1)?.deliveryOnly || o.attempts.at(-1)?.manual) ? 'current ' + o.status : ''}>
            <span>{done && <Check />}</span>
            {name}
          </div>
        )
      })}
    </div>
  )
}
export function Today() {
  const { s, projectId, edit } = useApp()
  const today = day(s.now)
  const [chosen, setDate] = useState(''),
    [selected, select] = useState(''),
    [goalFilter, setGoalFilter] = useState<GoalFilter>('all')
  const date = chosen || today
  const orders = s.orders.filter(
    (o) =>
      !missingWrite(o) && (!projectId || projectId === o.project.id) &&
      ((o.start < stamp(date) + 86400000 && end(o) > stamp(date)) || (date === today && active(o))),
  )
  const leads = s.leads
    .filter((l) => (!projectId || projectId === l.projectId) && day(l.found) === date)
    .sort((a, b) => b.found - a.found)
  const tenders = (s.tenders || []).filter((t) => (!projectId || projectId === t.projectId) && day(t.found ?? t.updated) === date)
  const tenderTab = 'tenders-' + date
  const waiting = orders.filter((o) => o.status === 'waiting' || o.status === 'review' || o.status === 'failed')
  const running = orders.filter((o) => o.status === 'running')
  const current = orders.find((o) => o.id === selected) || running[0] || waiting[0] || orders[0]
  const currentAtt = current ? orderAttainment(current) : null
  const metrics = metricRows(s, date).filter(row => !projectId || row.projectId === projectId)
  const sum = summarizeMetrics(metrics)
  const onlineCount = s.devices.filter((d) => online(d, s.now)).length
  const toOrder = () => edit({ type: 'order', date })
  const wait = waiting[0]
  const blocked = metrics.find(r=>r.blocked && r.progress.target)
  const underway = metrics.find(r=>r.running && r.progress.target)
  return (
    <div className="today">
      <header className="today-head">
        <div className="today-head-left">
          <h1>
            {date === today ? '今日现场' : '日程视图'}
            <span>
              {dateLabel(date)} · {weekday(date)} · 北京时间
            </span>
          </h1>
          <div className="summary">
            {onlineCount} 台在线 <i /> {running.length} 项推进中 <i /> {sum.blockedCount} 项受阻 <i /> 新增{' '}
            {leads.length + tenders.length} 条线索
          </div>
        </div>
        <button className="primary" onClick={toOrder}>
          <Plus />
          新建执行单
        </button>
      </header>

      <div className="kpi-strip kpi-4">
        <button type="button" className="kpi-card hero" onClick={() => setGoalFilter('all')}>
          <div className="kpi-top">
            <span style={{ color: 'var(--accent-hover)', fontWeight: 600 }}>{date===today?'今日':date}综合达成率</span>
            <span className="kpi-dot ok" />
          </div>
          <div className="kpi-val">{sum.sumTarget > 0 ? sum.rate + '%' : '—'}</div>
          <div className="att-bar sm">
            <span className="att-seg-done" style={{ width: Math.min(100,sum.rate) + '%', background: 'var(--accent)' }} />
          </div>
          <div className="kpi-foot">
            达标 {sum.metCount} / {sum.totalMetrics} 项
            {sum.sumTarget > 0 ? ` · ${sum.sumDone} / ${sum.sumTarget}` : ''}
            {!!sum.sumGap && ' · 差 '+sum.sumGap}
            {!!sum.sumExcess && ' · 超 +'+sum.sumExcess}
          </div>
        </button>

        <button type="button" className="kpi-card attention" onClick={() => setGoalFilter('blocked')}>
          <div className="kpi-top">
            <span style={{ color: 'var(--status-waiting-fg)', fontWeight: 600 }}>受阻 / 未达标预警</span>
            <span className="kpi-dot warn" />
          </div>
          <div className="kpi-val">
            {sum.blockedCount}
            <span className="denom">项</span>
          </div>
          <div className="kpi-foot">
            {blocked ? `${blocked.account} ${Math.round(blocked.progress.percent)}%` : '当前无受阻指标'}
            <span className="kpi-cta">筛出 →</span>
          </div>
        </button>

        <button type="button" className="kpi-card" onClick={() => setGoalFilter('running')}>
          <div className="kpi-top">
            <span>推进中指标</span>
            <span className="kpi-dot run" />
          </div>
          <div className="kpi-val">
            {sum.runningCount}
            <span className="denom">项</span>
          </div>
          <div className="kpi-foot">
            {underway
              ? `${underway.account} ${Math.round(underway.progress.percent)}%`
              : '暂无进行中任务'}
          </div>
        </button>

        <a className="kpi-card" href="#devices">
          <div className="kpi-top">
            <span>在线设备 · 今日线索</span>
            <span className={'kpi-dot ' + (s.devices.length && onlineCount === s.devices.length ? 'ok' : 'warn')} />
          </div>
          <div className="kpi-val">
            {onlineCount}
            <span className="denom">/ {s.devices.length} 台</span>
          </div>
          <div className="kpi-foot">新增线索 {leads.length + tenders.length} 条</div>
        </a>
      </div>

      <AccountGoalBoard
        metrics={metrics}
        date={date}
        selectedId={current?.id}
        onSelect={select}
        filter={goalFilter}
        onFilterChange={setGoalFilter}
      />

      <Timeline date={date} setDate={setDate} orders={orders} selected={current?.id} select={(o) => select(o.id)} />

      <div className="dashboard">
        <div className="box focus-panel">
          <div className="panel-title">
            <h2>选中指标详情</h2>
            {current && (
              <a href={'#orders/' + current.id}>
                查看完整回执 <ChevronRight />
              </a>
            )}
          </div>
          {current && currentAtt ? (
            <>
              <div className="focus-head-row">
                <div>
                  <h2 className="job-title">
                    {current.project.name} · {current.task.name}
                    {!externalTender(current.task) && ' · ' + accountLabel(s.devices, current.account)}
                  </h2>
                  <div className="job-meta">
                    <StatusTag order={current} />
                    <span>
                      ID {current.id.slice(0, 8)} · {s.devices.find((d) => d.id === current.deviceId)?.name || '待分配设备'}
                    </span>
                  </div>
                </div>
                {!currentAtt.unlimited && (
                  <span className={'att-big-badge t-' + currentAtt.tier}>
                    {currentAtt.pct}%<small>达成率</small>
                  </span>
                )}
              </div>
              <Metrics o={current} />
              {externalTender(current.task) || current.tenderNotices?.length === 0 ? (
                <p>{current.message}</p>
              ) : (
                <Steps o={current} />
              )}
            </>
          ) : (
            <Empty
              action={
                <button className="btn" onClick={!s.projects.length ? () => edit({ type: 'project' }) : toOrder}>
                  {!s.projects.length ? '新建项目' : '新建执行单'}
                </button>
              }
            >
              {!s.projects.length ? '还没有项目，先添加业务资料和平台账号。' : '当天还没有执行单'}
            </Empty>
          )}
        </div>
        <div className="right-stack">
          <div className="box waiting-panel">
            <div className="panel-title">
              <h2>
                <AlertTriangle />
                待人工 <span>{waiting.length}</span>
              </h2>
              {waiting.length > 1 && (
                <a href="#orders//waiting">
                  查看全部
                  <ChevronRight />
                </a>
              )}
            </div>
            {wait ? (
              <>
                <div className="bar">
                  <h3>
                    {wait.project.name} · {wait.task.name} · {orderAccountShort(s.devices, wait)}
                  </h3>
                  <a href={'#orders/' + wait.id}>
                    处理执行单
                    <ChevronRight />
                  </a>
                </div>
                <p>{wait.message || '等待人工处理'}</p>
              </>
            ) : (
              <p>暂无需要人工处理的执行单</p>
            )}
          </div>
          <div className="box lead-panel">
            <div className="panel-title">
              <h2>最新线索</h2>
              <a href={'#data//' + (tenders.length && !leads.length ? tenderTab : date)}>
                查看全部 {leads.length + tenders.length} 条
                <ChevronRight />
              </a>
            </div>
            {leads.slice(0, 2).map((l) => (
              <button className="lead-line" key={l.id} onClick={() => go('data', l.id, date)}>
                <span>“ {l.text} ”</span>
                <time>{time(l.found)}</time>
              </button>
            ))}
            {!!tenders.length && (
              <button className="lead-line" onClick={() => go('data', '', tenderTab)}>
                <span>招投标 · {tenders[0].title}</span>
                <time>{tenders.length} 条</time>
              </button>
            )}
            {!leads.length && !tenders.length && <p>当天还没有新增线索</p>}
          </div>
        </div>
      </div>
    </div>
  )
}

export function Schedule() {
  const { s, edit, projectId, command, route } = useApp()
  const [date, setDate] = useState(day(s.now)),
    [moving, setMove] = useState<{ id: string; start: number } | null>(null)
  const plans = s.plans.filter((p) => !projectId || s.tasks.find((t) => t.id === p.taskId)?.projectId === projectId)
  const orders = s.orders
    .filter(
      (o) => (!projectId || o.project.id === projectId) && end(o) > stamp(date) && o.start < stamp(date) + 86400000,
    )
    .sort((a, b) => a.start - b.start)
  const move = (o: Order, start = o.start) => setMove({ id: o.id, start })
  const movingOrder = s.orders.find((o) => o.id === moving?.id)
  const tab = route.tab === 'plans' ? 'plans' : 'timeline'
  return (
    <>
      <Heading title={tab === 'plans' ? '周期计划' : '排期时间轴'} sub="按北京时间安排工作 · UTC+8">
        <button className="btn" onClick={() => edit({ type: 'order', date })}>
          新建执行单
        </button>
        <button className="primary" onClick={() => edit({ type: 'plan', date })}>
          <Plus />
          新建计划
        </button>
      </Heading>
      {tab === 'timeline' ? (
        <div className="stack">
          <Timeline
            date={date}
            setDate={setDate}
            orders={orders}
            select={(o) => (canMove(o) ? move(o) : go('orders', o.id))}
            full
            move={move}
          />
          <p>拖动同一设备上尚未领取的执行单调整时间，也可以点「调整时间」。</p>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>时间</th>
                  <th>执行单 / 账号</th>
                  <th>项目</th>
                  <th>设备</th>
                  <th>状态</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {orders.map((o) => (
                  <tr key={o.id}>
                    <td>
                      {time(o.start)} – {time(end(o))}
                    </td>
                    <td>
                      <a href={'#orders/' + o.id}>{o.task.name}</a>
                      <small>{o.account.platform} · {accountLabel(s.devices, o.account)}</small>
                    </td>
                    <td>{o.project.name}</td>
                    <td>{s.devices.find((d) => d.id === o.deviceId)?.name || '自动分配'}</td>
                    <td>
                      <StatusTag order={o} />
                    </td>
                    <td>
                      {canMove(o) ? (
                        <button className="link" onClick={() => move(o)}>
                          调整时间
                        </button>
                      ) : (
                        <a href={'#orders/' + o.id}>查看详情</a>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!orders.length && <Empty>当天没有执行单</Empty>}
          </div>
        </div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>项目任务 / 账号</th>
                <th>首次执行</th>
                <th>频率</th>
                <th>设备</th>
                <th>权限</th>
                <th>状态</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {plans.map((p) => (
                <tr key={p.id}>
                  <td><PlanAccounts plan={p} /></td>
                  <td>{dateTime(p.start)}</td>
                  <td>{repeats[p.repeat]}</td>
                  <td>{s.devices.find((d) => d.id === p.deviceId)?.name || p.group || '按账号分配'}</td>
                  <td>{p.write ? '允许对外提交' : s.tasks.some(t => t.id === p.taskId && requiresWrite(t.kind)) ? '未授权' : '只读'}</td>
                  <td>{p.migrationHold?<span className="warn">待核实 · {p.migrationHold}</span>:p.enabled ? '已启用' : '已停用'}</td>
                  <td>
                    <div className="row">
                      <button className="link" onClick={() => edit({ type: 'plan', id: p.id })}>
                        编辑计划
                      </button>
                      {p.enabled ? (
                        <button
                          className="link"
                          onClick={() =>
                            command({ op: 'plan', plan: { ...p, enabled: false } }, '已停用计划，已下发的执行单保留')
                          }
                        >
                          停用
                        </button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!plans.length && <Empty>还没有执行计划</Empty>}
        </div>
      )}
      {moving && movingOrder && <MoveOrder order={movingOrder} start={moving.start} close={() => setMove(null)} />}
    </>
  )
}
function PlanAccounts({ plan }: { plan: Plan }) {
  const { s } = useApp()
  const task = s.tasks.find((t) => t.id === plan.taskId)
  if (!task) return <>任务已移除</>
  const project = s.projects.find((p) => p.id === task.projectId)
  return <>{task.name}{plan.dyChannels && <small>{dyChannelNames[plan.dyChannels]}</small>}<small>{accountSummary(s.devices, project, task, plan.accountIds)}</small></>
}

function MoveOrder({ order: o, start, close }: { order: Order; start: number; close: () => void }) {
  const { s, edit, command } = useApp()
  const [date, setDate] = useState(day(start)),
    [clock, setClock] = useState(time(start))
  const at = stamp(date, clock)
  const commentProject = o.write && isCommentTask(o.task.kind) ? o.project.id : undefined
  const collision = s.orders.filter(
    (x) =>
      x.id !== o.id &&
      orderConflicts(x, o.account, o.deviceId, commentProject) &&
      !ended(x) &&
      x.start < at + o.minutes * minute &&
      end(x) > at,
  )
  const next = Math.max(...collision.map(end)) + 5 * minute
  return (
    <Sheet compact title="调整执行时间" close={close}>
      <form
        onSubmit={async (e) => {
          e.preventDefault()
          if (await command({ op: 'move', id: o.id, start: at }, '已调整本次执行时间')) close()
        }}
      >
        <div className="pad stack">
          <h3>{o.task.name} · {accountLabel(s.devices, o.account)}</h3>
          <div className="cols">
            <Field label="日期">
              <input type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
            </Field>
            <Field label="时间（北京时间）">
              <input type="time" required value={clock} onChange={(e) => setClock(e.target.value)} />
            </Field>
          </div>
          {at < s.now && <p className="red">请选择未来的时间</p>}
          {!!collision.length && (
            <div className="banner warn">
              与「{collision[0].task.name}」时段重叠，两单需要串行执行。
              <button
                type="button"
                className="link"
                onClick={() => {
                  setDate(day(next))
                  setClock(time(next))
                }}
              >
                调整到 {dateTime(next)}
              </button>
            </div>
          )}
          {o.planId && (
            <button
              type="button"
              className="link"
              onClick={() => {
                close()
                edit({ type: 'plan', id: o.planId })
              }}
            >
              修改整个计划
            </button>
          )}
        </div>
        <footer className="actions">
          <button type="button" className="btn" onClick={close}>
            取消
          </button>
          <button className="primary" disabled={!at || at < s.now || !canMove(o)}>
            只改这一次
          </button>
        </footer>
      </form>
    </Sheet>
  )
}

export function RunForm({ editor: e, close }: { editor: Editor; close: () => void }) {
  const { s, edit, projectId: scope, scope: setScope, command, notify } = useApp()
  const plan = e.type === 'plan'
  const [existing] = useState(() => s.plans.find((p) => p.id === e.id))
  const original = s.tasks.find((t) => !t.archived && t.id === (existing?.taskId || e.taskId))
  const [projectId, pickProject] = useState(original?.projectId || e.projectId || scope || s.projects[0]?.id || '')
  const project = s.projects.find((p) => p.id === projectId)
  const tasks = s.tasks.filter((t) => !t.archived && t.projectId === projectId)
  const [taskId, pickTask] = useState(original?.id || (existing || e.taskId ? '' : tasks[0]?.id || ''))
  const task = tasks.find((t) => t.id === taskId)
  const dm = isCommentOutreach(task?.kind)
  const [requested,selectChannels]=useState<DyChannels|undefined>(existing?.dyChannels)
  const channels=task && isDyCommentTask(task.kind)?requested && dyChoices(task).includes(requested)?requested:dyChannels(task):undefined
  const orderCount=channels?.includes('_')?2:1
  const tender = task?.kind === 'tender_research'
  const external = externalTender(task)
  const authorized = s.devices.filter(d => (external ? task && s.deliveryOnly && d.canReportUnlimitedTenders && hasExecutor(d, task) : d.tenderAccess?.projects.includes(projectId)) &&
    (d.autoUpdate || d.component === d.version))
  const { options, problem } = allowedAccounts(project, task)
  const [ids, selectAccounts] = useState(() => initialAccounts(project, task, existing?.accountIds || e.accountIds))
  const accounts = options.filter((a) => ids.includes(a.account))
  const bindings = new Set(accounts.map((a) => a.deviceId || ''))
  const routed = bindings.size > 1
  const bound = !routed && accounts[0]?.deviceId
  const [device, pickDevice] = useState(existing?.deviceId || e.deviceId || '')
  const deviceId = routed ? '' : bound || device
  const deviceIds = new Set(accounts.map((a) => a.deviceId || deviceId))
  const cleanup=task?.kind.endsWith('_unfollow')
  const inbox=task?.kind==='dy_inbox'
  const canOffline = !inbox && !cleanup && !tender && accounts.length > 0 && !deviceIds.has('')
  const [group, pickGroup] = useState(existing?.group || '')
  const [date, setDate] = useState(
    existing ? day(existing.start) : e.date && e.date !== day(s.now) ? e.date : day(s.now + 10 * minute),
  )
  const [clock, setClock] = useState(
    existing
      ? time(existing.start)
      : e.time || (day(s.now + 10 * minute) === date ? time(s.now + 10 * minute) : '09:00'),
  )
  const [asap, immediate] = useState(!plan && (!e.date || e.date === day(s.now)))
  const runDay = asap ? day(s.now) : date
  const stages = task && !plan && runDay ? dyStages(task,channels) : []
  const reminders = stages.length ? metricRows(s,runDay).flatMap(({goal,progress,dispatch,blocked})=>{
    if(!goal || goal.canonicalTaskId!==(task?.canonicalTaskId??task?.id) || !ids.includes(goal.account)) return []
    const stage=stages.find(t=>dailyChannel(t.kind)===goal.channel)
    if(!stage) return []
    const risk=stage.limit>progress.allocatable || !!progress.outstanding || !!progress.pendingQuota ||
      !!dispatch?.blockedBy || !!dispatch?.history.length || blocked
    return [{goal,progress,limit:stage.limit,risk,reason:dispatch?.reason,original:dispatch?.blockedBy,history:dispatch?.history}]
  }) : []
  const [minutes, duration] = useState(existing?.minutes || 60)
  const [repeat, setRepeat] = useState<Plan['repeat']>(existing?.repeat || (tender && plan ? 'daily' : 'once'))
  const [enabled, enable] = useState(existing?.enabled ?? true)
  const [authorization, authorize] = useState('')
  const signature = JSON.stringify([taskId, channels, task?.version, deviceId, group, accounts.map((a) => [a.account, a.deviceId, a.profile])])
  const [extra, confirmExtra] = useState('')
  const risk = reminders.some(r=>r.risk)
  const extraSignature = JSON.stringify([signature, runDay, asap, clock, minutes, reminders])
  const needsExtra = risk && extra !== extraSignature
  if (extra && (!risk || needsExtra)) confirmExtra('')
  const blocked = accounts.some(a => bindingBlocked(s.devices, a, deviceId))
  const write = !blocked && authorization === signature
  if (authorization && !write) authorize('')
  const [offline, allowOffline] = useState(existing?.offline ?? false)
  function chooseAccounts(next: string[]) {
    selectAccounts(next)
    pickDevice('')
    pickGroup('')
    authorize('')
    allowOffline(false)
  }
  function changeTask(id: string) {
    selectChannels(undefined)
    const next = s.tasks.find((t) => !t.archived && t.id === id)
    pickTask(id)
    chooseAccounts(initialAccounts(s.projects.find((p) => p.id === next?.projectId), next))
  }
  const start = asap ? s.now : stamp(date, clock)
  const current = s.devices.find((d) => d.id === deviceId)
  const readonly = !task || !requiresWrite(task.kind)
  const needsAuthorization = enabled && !readonly && !write
  const commentProject = isCommentTask(task?.kind) ? projectId : undefined
  const conflict = s.orders
    .filter((o) => o.planId !== existing?.id || !existing)
    .filter(
      (o) => !ended(o) && o.start < start + minutes * minute && end(o) > start &&
        accounts.some(a => orderConflicts(o, a, a.deviceId || deviceId, commentProject)),
    )
  const needSetup = !project || !task || !accounts.length || ids.length !== accounts.length ||
    (enabled && (blocked || (tender && !authorized.some(d => d.id === deviceId))))
  const button = needsAuthorization && !needSetup ? '请先勾选授权' :
    plan ? (enabled ? '保存并启用计划' : '保存停用的计划') :
    accounts.length*orderCount > 1 ? '下发 ' + (accounts.length*orderCount) + ' 张执行单' : '下发执行单'
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fd = new FormData(event.currentTarget)
    if (!asap && start < s.now && enabled && (!existing || repeat === 'once')) return notify('请选择未来的时间')
    if (needSetup) return notify(external ? '请选择支持外部 Agent 回传的客户端' : tender ? '请选择授权研判的客户端' : blocked ? '请先核验绑定或取消选择异常账号' : '请确认任务和执行账号')
    if (needsExtra) return notify('请单独确认额外派单风险')
    if (needsAuthorization) return notify('请先确认真实提交授权')
    if (write && task.kind.endsWith('mutual') && !task.params.message)
      return notify('请先编辑任务，填写私信语义参考')
    if (write && task.kind.endsWith('mutual') && !task.params.criteria)
      return notify('请先编辑任务，填写业务相关筛选要求')
    if (write && task.kind === 'chat' && !['pool','context'].includes(String(task.params.contentMode)) && !task.params.reply) return notify('请先编辑任务，填写已批准的回复话术')
    const params = {
      taskId,
      ...(channels && {dyChannels:channels}),
      accountIds: accounts.map((a) => a.account),
      deviceId,
      group: deviceId || routed ? '' : group,
      minutes,
      conflict: fd.get('conflict'),
      dependsOn: fd.get('dependsOn') || '',
      write: !readonly && write,
      offline: canOffline && offline,
    }
    const payload = plan
      ? { op: 'plan', plan: { ...params, id: existing?.id || '', start, repeat, enabled } }
      : { op: 'run', ...params, start: asap ? undefined : start }
    const next = await command(payload, plan ? '执行计划已保存' : '执行单已创建')
    if (!next) return
    close()
    if (scope && scope !== projectId) setScope(projectId)
    if (plan) return go('schedule', '', 'plans')
    const created = next.orderIds || next.orders
      .filter((o) => o.task.id === taskId && !o.planId && !s.orders.some((x) => x.id === o.id))
      .map((o) => o.id)
    if (created.length === 1) return go('orders', created[0])
    const batch = next.orders.find((o) => o.id === created[0])?.batchId
    go('orders', '', batch ? 'batch-' + batch : '')
  }
  return (
    <Sheet title={plan ? (existing ? '编辑执行计划' : '新建执行计划') : '新建执行单'} close={close}>
      <form onSubmit={save}>
        <div className="pad stack">
          <Field label="项目">
            <ProjectSelect
              value={projectId}
              required
              set={(p) => {
                pickProject(p)
                changeTask(s.tasks.find((t) => !t.archived && t.projectId === p)?.id || '')
              }}
            />
          </Field>
          {!project ? (
            <button type="button" className="btn" onClick={() => edit({ type: 'project' })}>
              先创建项目
            </button>
          ) : (
            <>
              <Field label="项目任务">
                <select
                  required
                  value={taskId}
                  onChange={(e) => changeTask(e.target.value)}
                >
                  <option value="">选择任务</option>
                  {tasks.map((t) => (
                    <option value={t.id} key={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </Field>
              {!task ? (
                <button type="button" className="btn" onClick={() => edit({ type: 'task', projectId })}>
                  创建项目任务
                </button>
              ) : problem ? (
                <div className="banner warn">
                  {problem} <button type="button" className="link" onClick={() => edit({type:'task', id:task.id})}>编辑任务</button>
                </div>
              ) : !options.length ? (
                <div className="banner warn">
                  请先为项目绑定{templates[task.kind].platform}账号。{' '}
                  <button type="button" className="link" onClick={() => edit({ type: 'project', id: projectId, focusAccounts: true })}>
                    配置账号
                  </button>
                </div>
              ) : (
                <>
                  {tender ? <>
                    <div className="banner">{tenderSummary(task)}</div>
                    <Field label={external ? '收件客户端' : '研判客户端'} hint={external ?
                      (task.params.stages ? '请选择支持多阶段采集的 Windows 测试客户端。' : '请选择支持不定额回传的 Windows 测试客户端。') +
                      '首次收单后在收件箱复制本任务 MCP 配置。' :
                      '旧版任务请在客户端运行设置中勾选本项目并保存研判模型。'}>
                      <select value={deviceId} required={enabled} onChange={e => pickDevice(e.target.value)}>
                        <option value="">{external ? (authorized.length ? '选择收件电脑' : '暂无支持外部回传的电脑') :
                          authorized.length ? '选择已授权的电脑' : '尚无已授权的电脑'}</option>
                        {authorized.map(d => <option key={d.id} value={d.id}>
                          {d.name} · {external ? d.version : d.tenderAccess?.model} · {d.paused ? '已暂停' : online(d, s.now) ? '在线' : '离线'}
                        </option>)}
                      </select>
                    </Field>
                    <small>{external ? '到点后 Beacon 下发任务。请让外部 Agent 在执行窗口内查单、领取并采集。Beacon 不会启动 Agent。' :
                      '中台到点搜索，有新公告才使用本机模型额度。电脑需在执行窗口内在线，未领取的公告可在下一轮再次匹配。'}</small>
                  </> : <>
                  <AccountPicker options={options} ids={ids} change={chooseAccounts} screen={task.kind === 'screen'} deviceId={device} />
                  {!!reminders.length && <div className="banner warn">
                    <b>日指标不会覆盖单批上限，普通派单可能超额。</b>
                    {reminders.map(({goal,progress,limit,reason,history})=><div key={goal.id}>
                      {goal.account} · {channelNames[goal.channel]} · {runDay===day(s.now)?'今日':runDay}目标 {goal.target} · 已确认 {progress.completed} · 可分配 {progress.allocatable} · 单批上限 {limit}
                      {reason && ' · '+reason}
                      {!!history?.length && ' · 历史保护 '+history.length+' 单'}
                    </div>)}
                    只需补齐差额时，请到「今日现场」查看可分配余量。
                    {risk && <label className="check">
                      <input type="checkbox" required checked={!needsExtra} onChange={event=>confirmExtra(event.target.checked?extraSignature:'')}/>
                      我确认额外派单，了解可能超额或与在途、未决操作冲突
                    </label>}
                  </div>}
                  <div className="banner">
                    {channels?<><Field label="本次执行渠道及顺序">
                      <select value={channels} onChange={event=>selectChannels(event.target.value as DyChannels)}>
                        {dyChoices(task).map(k=><option key={k} value={k}>{dyChannelNames[k]}</option>)}
                      </select>
                    </Field><b>每账号 · {dySummary(task,channels)}</b></>:<b>{templates[task.kind].platform} · 每个账号{inbox?'巡检':cleanup?'上限':'目标'} {task.limit} {metricDisplay({task,write:!readonly}).unit}</b>}
                    {cleanup && <div>关注超过 {Number(task.params.days??14)} 天，现场核实仍为单向关注。每人点击一次并回读，结束时核对关注总数。需在线使用支持取消关注的客户端。</div>}
                    <div>每个账号生成 {orderCount} 张执行单。{orderCount===2 && '同一账号按顺序执行，共用本次时间窗口。'}{plan && '计划只使用此次选中的账号，新绑定的账号不会自动加入。'}</div>
                    <div className="work-path">任务子目录　{task.workDir || task.autoWorkDir || '按任务 ID 自动创建'}</div>
                    {task.kind.endsWith('_mutual') && <div>只按回读确认的新增关注人数计量。AI 结合用户资料和语义参考生成互关邀请，私信失败或结果不明都会记录原因并继续。</div>}
                    {isDyCommentTask(task.kind) && <>
                      <div>按确认发送人数累计。未达标时结束本轮会保留余量，临时中断可在原窗口续领。{orderCount===2 && '上一渠道达标收尾或主动提前结束且没有未决，下一渠道才可领取。'}</div>
                      <div>检索范围　{task.params.strictKeywords?'仅限定词':'允许结合项目自主选词'}</div>
                      {!!task.params.criteria && <div>筛选要求　{String(task.params.criteria)}</div>}
                      {channels!=='dm' && !!task.params.replyHint && <div>留言参考　{String(task.params.replyHint)}</div>}
                      <div>不同账号使用独立 Profile 并行，按渠道共享单作品额度。每人跨作品可留言一次、私信一次，正文由 Agent 根据项目资料和评论上下文生成。</div>
                      {channels!=='comment' && !!task.params.message && <div>私信参考　{String(task.params.message)}</div>}
                    </>}
                    {isCommentTask(task.kind) && !channels && <div>
                      每篇最多 {Math.min(3, Number(task.params.perNoteLimit ?? 3))} 条。区分企业买家和同行推广。
                      {!!task.params.criteria && <div>筛选要求　{String(task.params.criteria)}</div>}
                      {!!(dm?task.params.message:task.params.replyHint) && <div>语义参考　{String(dm?task.params.message:task.params.replyHint)}</div>}
                      {dm?'本单确认新增关注后才发送首信，不发评论，同一用户只私信一次。':'根据评论上下文现场生成定向回复。'}按确认发送的条数计量。
                    </div>}
                    {isLeads(task.kind) && (
                      <>
                        <br />
                        检索词　{String(task.params.keyword || project.keywords[0] || '未配置')}
                      </>
                    )}
                  </div>
                  <Field
                    label="执行设备"
                    hint={
                      routed
                        ? '已绑定的账号各自使用指定设备，其余账号自动分配。'
                        : bound
                        ? '所选账号已绑定执行设备'
                        : current
                          ? '指定的设备会在就绪后领取。'
                          : '中台按登录环境、执行能力及可用资源分配。'
                    }
                  >
                    <select value={deviceId} disabled={routed || !!bound} onChange={(e) => { pickDevice(e.target.value); authorize(''); allowOffline(false) }}>
                      <option value="">{routed ? '按账号分别分配' : '自动分配'}</option>
                      {s.devices.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name} ·{' '}
                          {d.paused
                            ? '已暂停接单'
                            : !online(d, s.now)
                              ? '离线'
                              : d.profiles.length && accounts.some((a) => !d.profiles.includes(a.profile))
                                ? '缺少浏览器环境'
                                : inbox && !s.components.some(c=>c.version===d.version && c.files.includes('dy-notices.js'))?'需升级客户端'
                                : cleanup && !s.components.some(c=>c.version===d.version && c.files.includes('unfollow-flow.js'))?'需升级客户端'
                                : s.deliveryOnly ? d.canDeliver && d.canWorkspace ? '可收单' : '请升级客户端'
                                : !hasExecutor(d, task)
                                  ? task.mode === 'dsh' ? (task.dshModel ? '所选 DSH 模型不可用' : '请更新客户端并打开 DSH') : task.mode === 'folder'
                                    ? '请更新本地 Agent 文件支持'
                                    : task.mode === 'workbuddy'
                                      ? 'WorkBuddy 未接单'
                                      : '缺少 Hermes 实例'
                                  : '在线'}
                        </option>
                      ))}
                    </select>
                  </Field>
                  {s.deliveryOnly && (
                    <div className="banner info">仅下发到客户端，不自动执行。在「任务收件箱」复制指令，手动交给选定的 Agent。</div>
                  )}
                  {!s.deliveryOnly && task.mode === 'dsh' && task.dshModel && (
                    <div className="banner info">DSH 自动判断 · {task.dshModel}。执行将使用该模型的额度。</div>
                  )}
                  {!s.deliveryOnly && task.mode === 'dsh' && !task.dshModel && (
                    <div className="banner info">请在 Windows 或 Mac 上打开 DSH，领取后从客户端队列复制任务指令交给 DSH。应用运行状态不能确认会话已接单。</div>
                  )}
                  {!s.deliveryOnly && task.mode === 'folder' && (
                    <div className="banner">
                      请在执行电脑上打开对应任务目录，让本机 Agent 处理本次请求。Beacon 不会自动启动外部 Agent。
                    </div>
                  )}
                  {!s.deliveryOnly && task.mode === 'workbuddy' &&
                    accounts.some((a) => !s.devices.some(
                      (d) =>
                        ((a.deviceId || deviceId) ? d.id === (a.deviceId || deviceId) : routed || !group || d.group === group) &&
                        d.profiles.includes(a.profile) && !d.paused && online(d, s.now) && hasExecutor(d, task),
                    )) && (
                      <div className="banner warn">
                        部分账号没有匹配的 WorkBuddy 会话。请核对设备和 Profile，并在执行电脑上启动接单会话。
                      </div>
                    )}
                  {!deviceId && !routed && s.devices.some((d) => d.group) && (
                    <Field label="设备组">
                      <select value={group} onChange={(e) => {pickGroup(e.target.value); authorize('')}}>
                        <option value="">全部设备</option>
                        {[...new Set(s.devices.map((d) => d.group).filter(Boolean))].map((g) => (
                          <option key={g}>{g}</option>
                        ))}
                      </select>
                    </Field>
                  )}
                  </>}
                  {!plan && (
                    <label className="check">
                      <input type="checkbox" checked={asap} onChange={(e) => immediate(e.target.checked)} />
                      {tender && !external ? '立即搜索' : s.deliveryOnly ? '立即下发' : '立即开始'}
                    </label>
                  )}
                  {!asap && (
                    <div className="cols">
                      <Field label={plan ? '起始日期' : '日期'}>
                        <input type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
                      </Field>
                      <Field label="开始时间（北京时间）">
                        <input type="time" required value={clock} onChange={(e) => setClock(e.target.value)} />
                      </Field>
                    </div>
                  )}
                  <div className="cols">
                    <Field label="执行窗口（分钟）" hint={start ? '截止 ' + dateTime(start + minutes * minute) : ''}>
                      <input
                        type="number"
                        required
                        min={1}
                        max={1440}
                        value={minutes || ''}
                        onChange={(e) => duration(Number(e.target.value))}
                      />
                    </Field>
                    {plan && (
                      <Field label="重复">
                        <select value={repeat} onChange={(e) => setRepeat(e.target.value as Plan['repeat'])}>
                          {Object.entries(repeats).map(([k, v]) => (
                            <option key={k} value={k}>
                              {v}
                            </option>
                          ))}
                        </select>
                      </Field>
                    )}
                  </div>
                  {conflict.length > 0 && (
                    <div className="banner warn">
                      此时段有 {conflict.length} 张执行单需要与本单串行执行，时间重叠时将按冲突策略处理。
                    </div>
                  )}
                  <details className="advanced">
                    <summary>{tender || inbox ? '资源冲突与前置执行单' : '资源冲突、前置执行单与离线授权'}</summary>
                    <div className="stack">
                      <Field label="资源冲突">
                        <select name="conflict" defaultValue={existing?.conflict}>
                          <option value="queue">在窗口内排队</option>
                          <option value="skip">跳过本次</option>
                        </select>
                      </Field>
                      <Field label="等待前置执行单完成">
                        <select name="dependsOn" defaultValue={existing?.dependsOn}>
                          <option value="">无</option>
                          {s.orders
                            .filter((o) => o.project.id === projectId || o.id === existing?.dependsOn)
                            .map((o) => (
                              <option key={o.id} value={o.id}>
                                {o.task.name} · {accountLabel(s.devices, o.account)} · {dateTime(o.start)} · {o.id.slice(0, 8)}
                              </option>
                            ))}
                        </select>
                      </Field>
                      {!inbox && !tender && !cleanup && <><label className="check">
                        <input
                          type="checkbox"
                          disabled={!canOffline}
                          checked={canOffline && offline}
                          onChange={(e) => allowOffline(e.target.checked)}
                        />
                        {s.deliveryOnly ? '允许指定设备提前接收任务资料' : '允许指定设备在执行窗口内离线运行'}
                      </label>
                      <small>{s.deliveryOnly ? '仅提前保存资料，授权时间不变。需指定设备。' : '离线期间无法保证立即远程叫停。需指定设备。'}</small>
                      </>}
                    </div>
                  </details>
                  {plan && (
                    <label className="check">
                      <input type="checkbox" checked={enabled} onChange={(e) => { enable(e.target.checked); authorize('') }} />
                      启用计划，按排程自动生成执行单。已下发的单据不受影响。
                    </label>
                  )}
                  {external ? (
                    <div className="banner info">只读采集。外部 Agent 上报的进度显示在执行中心，线索自动保存到本客户项目。请勿提交非公开资料。</div>
                  ) : tender ? (
                    <div className="banner info">只读自动研判。采购方、中标方及合作建议会回传项目线索库，不会对外联系。</div>
                  ) : blocked ? (
                    <div className="banner warn" role="alert">
                      已选账号有绑定失效，无法下发。请核验后重新选择并确认授权。{' '}
                      <button type="button" className="link" onClick={() => edit({ type: 'project', id: projectId, focusAccounts: true })}>
                        配置平台账号
                      </button>
                    </div>
                  ) : needSetup ? (
                    <div className="banner info">选择执行账号后可确认权限。</div>
                  ) : readonly ? (
                    <div className="banner info">{inbox?'只读巡检私信列表和评论回复，需在线领取。':s.deliveryOnly ? '任务只读，不授权对外提交。' : '只读取评论并初筛，不发送消息。'}</div>
                  ) : !enabled ? (
                    <div className="banner info">计划已停用。启用前须确认真实提交授权。</div>
                  ) : (
                    <div className="banner warn">
                      <label className="check">
                        <input type="checkbox" required checked={write} onChange={(e) => authorize(e.target.checked ? signature : '')} />
                        我确认授权{plan ? '本计划每次执行' : '本次执行'}使用「{accounts.map(a => accountLabel(s.devices, a)).join('、')}」真实提交「{templates[task.kind].name}{channels && ' · '+dyChannelNames[channels]}」
                      </label>
                      <small>
                        {existing?.write ? '修改计划后，须重新授权才能启用。' : plan ? '勾选授权后才能启用计划。' : '勾选授权后才能下发执行单。'}
                      </small>
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </div>
        <Submit cancel={close} disabled={needSetup || needsAuthorization || needsExtra}>{button}</Submit>
      </form>
    </Sheet>
  )
}
