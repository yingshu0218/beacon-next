import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  ChevronDown,
  ChevronRight,
  Maximize,
  Minimize,
} from 'lucide-react'
import { dateLabel, day, Empty, go, statuses, time, useApp, weekday } from './ui'
import { summarize, type Summary } from './overview-data'
import { Trend } from './trend'

const count = (value: number) => value.toLocaleString('zh-CN')
const groups = ['done', 'running', 'waiting', 'failed', 'other'] as const
// 100% 统一五态语义色（修复原版 done=靛蓝、running=青绿 的语义倒置）
const groupColors = { done: '#10B981', running: '#2563EB', waiting: '#F59E0B', failed: '#EF4444', other: '#94A3B8' }
const groupLabels = { done: '已达标', running: '推进中', waiting: '受阻待核', failed: '中断失败', other: '其他' }

function Totals({ data }: { data: Summary }) {
  const { s } = useApp()
  const { current, history, onlineCount, waiting } = data
  const yesterday = history.at(-2)!
  const rateDelta = current.rate - yesterday.rate
  const leadDelta = current.leads - yesterday.leads
  const {metCount:todayMet,totalMetrics:todayMetrics}=current
  return (
    <div className="overview-totals kpi-strip kpi-5">
      <a className="kpi-card hero overview-total-link" href="#today">
        <div className="kpi-top">
          <span style={{ color: 'var(--accent-hover)', fontWeight: 600 }}>今日综合达成率</span>
          {current.target > 0 && rateDelta !== 0 && (
            <span className={rateDelta > 0 ? 'gap-pill gap-ok' : 'gap-pill gap-remain'}>
              {rateDelta > 0 ? '↑' : '↓'} {Math.abs(rateDelta)}%
            </span>
          )}
        </div>
        <div className="kpi-val">{current.target > 0 ? current.rate + '%' : '—'}</div>
        <div className="att-bar sm">
          <span className="att-seg-done" style={{ width: Math.min(100,current.rate) + '%', background: 'var(--accent)' }} />
        </div>
        <div className="kpi-foot">
          {current.target > 0 ? `已确认 ${count(current.done)} / ${count(current.target)}` : '今日暂无定额指标'}
        </div>
      </a>

      <a className="kpi-card overview-total-link" href="#today" title="查看今日账号日指标">
        <div className="kpi-top">
          <span>已达标指标</span>
          <span className="kpi-dot ok" />
        </div>
        <div className="kpi-val">
          {count(todayMet)}
          <span className="denom">/ {count(todayMetrics)}</span>
        </div>
        <div className="kpi-foot">
          {!todayMetrics?'暂无定额指标':current.sumGap?'缺口 '+count(current.sumGap):'无缺口'}
          {!!current.sumExcess && <span className="gap-pill gap-excess">超 +{current.sumExcess}</span>}
        </div>
      </a>

      <a className="kpi-card attention overview-total-link" href="#orders//waiting" title="查看所有待人工处理的执行单，含往日未处理项">
        <div className="kpi-top">
          <span style={{ color: 'var(--status-waiting-fg)', fontWeight: 600 }}>待人工</span>
          <span className="kpi-dot warn" />
        </div>
        <div className="kpi-val">{count(waiting)}</div>
        <div className="kpi-foot">
          今日 {count(data.distribution.failed)} 单失败
          <span className="kpi-cta">处理 →</span>
        </div>
      </a>

      <a className="kpi-card overview-total-link" href={'#data//' + current.date}>
        <div className="kpi-top">
          <span>今日新增线索</span>
          {leadDelta !== 0 && (
            <span className={leadDelta > 0 ? 'gap-pill gap-ok' : 'gap-pill gap-remain'}>
              {leadDelta > 0 ? '↑' : '↓'} {count(Math.abs(leadDelta))}
            </span>
          )}
        </div>
        <div className="kpi-val">{count(current.leads)}</div>
        <div className="kpi-foot">含评论与招投标线索</div>
      </a>

      <a className="kpi-card overview-total-link" href="#devices">
        <div className="kpi-top">
          <span>在线设备</span>
          <span className={'kpi-dot ' + (s.devices.length && onlineCount === s.devices.length ? 'ok' : onlineCount ? 'warn' : '')} />
        </div>
        <div className="kpi-val">
          {onlineCount}
          <span className="denom">/ {s.devices.length}</span>
        </div>
        <div className="kpi-foot">
          {s.devices.length ? s.devices.length - onlineCount + ' 台离线' : '暂无接入设备'}
        </div>
      </a>
    </div>
  )
}

function Distribution({ data }: { data: Summary }) {
  const { distribution, current } = data
  const total = current.totalMetrics
  const visible = groups.filter((key) => distribution[key])
  let angle = 0
  const slices = visible.map((key) => {
    const start = angle
    const arc = (distribution[key] / total) * 360
    angle += arc
    const end = angle - (visible.length > 1 ? Math.min(1.2, arc / 5) : 0)
    return groupColors[key] + ' ' + start + 'deg ' + end + 'deg, white ' + end + 'deg ' + angle + 'deg'
  })
  return (
    <section className="box overview-distribution">
      <header>
        <h2>今日指标达成分布</h2>
        <a href={'#orders//' + current.date}>
          执行单 <ChevronRight />
        </a>
      </header>
      <div className="distribution-body">
        <div
          className="distribution-ring"
          style={{ background: total ? 'conic-gradient(' + slices.join(', ') + ')' : 'var(--border-default)' }}
        >
          <div>
            <strong>{count(total)}</strong>
            <small>定额指标</small>
          </div>
        </div>
        <div className="distribution-key">
          {groups.map((key) => (
            <a
              key={key}
              href="#today"
              title={key === 'other' ? '已安排、排队中、已暂停、已停止、已跳过' : statuses[key]?.[0]}
            >
              <i style={{ background: groupColors[key] }} />
              <span>{groupLabels[key]}</span>
              <span className="dist-pct">{total ? Math.round((distribution[key] / total) * 100) + '%' : '0%'}</span>
              <b>{count(distribution[key])}</b>
            </a>
          ))}
        </div>
      </div>
    </section>
  )
}

function ProjectTable({ data }: { data: Summary }) {
  const { s, scope, edit } = useApp()
  const [all, setAll] = useState(false)
  const [query, search] = useState('')
  const period = all ? 'all' : 'today'
  const date = all ? '' : data.current.date
  const withComments = new Set(s.leads.filter((l) => !date || day(l.found) === date).map((l) => l.projectId))
  const label = all ? '全部' : '今日'
  const rows = data.rows
    .filter(({ project }) => project.name.toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a, b) => b[period].orders - a[period].orders || b[period].leads - a[period].leads)
  function inspect(id: string, page: 'orders' | 'data' | 'tasks' | 'today', tab = '') {
    scope(id)
    go(page, '', tab)
  }
  return (
    <section className="box overview-projects">
      <header>
        <h2>项目指标达成一览</h2>
        <label className="overview-period">
          <select aria-label="项目统计范围" value={period} onChange={(e) => setAll(e.target.value === 'all')}>
            <option value="today">今日</option>
            <option value="all">全部日期</option>
          </select>
        </label>
        {(data.rows.length > 5 || query) && (
          <input
            type="search"
            aria-label="搜索总览项目"
            value={query}
            onChange={(e) => search(e.target.value)}
            placeholder="搜索项目"
          />
        )}
        <a href="#projects">
          全部项目 <ChevronRight />
        </a>
      </header>
      {rows.length ? (
        <div className="overview-table">
          <table aria-label={'项目' + label + '数据'}>
            <thead>
              <tr>
                <th>项目</th>
                <th className="col-num">达标项</th>
                <th className="col-num">完成 / 目标</th>
                <th style={{ minWidth: '150px' }}>综合达成率</th>
                <th className="col-num">{all ? '线索总数' : '今日线索'}</th>
                <th className="col-num" title="含往日尚未处理的执行单">
                  待人工
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ project, waiting, [period]: { leads, sumDone, sumTarget, met, metrics, rate, sumGap, sumExcess } }) => {
                const { id, name, accounts } = project
                const href = '#projects/' + encodeURIComponent(id)
                const tier = metrics > 0 && !sumGap ? 'done' : waiting > 0 ? 'waiting' : 'running'
                return (
                  <tr key={id}>
                    <td>
                      <a href={href} title={name} className="proj-mono-cell">
                        <span className="proj-avatar">{name.slice(0, 1)}</span>
                        <span>
                          {name}
                          <small>{accounts.length} 个账号</small>
                        </span>
                      </a>
                    </td>
                    <td className="col-num mono">
                      <button onClick={() => inspect(id, all?'orders':'today')} aria-label={name + label + '指标'}>
                        <strong>{met}</strong> / {metrics}
                      </button>
                    </td>
                    <td className="col-num mono">
                      {sumTarget > 0 ? `${count(sumDone)} / ${count(sumTarget)}` : '—'}
                    </td>
                    <td>
                      {sumTarget > 0 ? (
                        <div className="att-cell is-compact">
                          <div className="att-top">
                            <span className={'att-pct t-' + tier}>{rate}%</span>
                            <span className="att-sub">
                              {metrics>0 && !sumGap ? '全部达标' : `差 ${count(sumGap)}`}
                              {!!sumExcess && <span className="gap-pill gap-excess">超 +{count(sumExcess)}</span>}
                            </span>
                          </div>
                          <div className="att-bar sm">
                            <span className={'att-seg-done t-' + tier} style={{ width: Math.min(100,rate) + '%' }} />
                          </div>
                        </div>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td className="col-num mono">
                      <button
                        onClick={() =>
                          inspect(
                            id,
                            'data',
                            leads && !withComments.has(id) ? 'tenders' + (date ? '-' + date : '') : date,
                          )
                        }
                        aria-label={name + label + '线索'}
                      >
                        <strong>{count(leads)}</strong>
                      </button>
                    </td>
                    <td className="col-num">
                      <button
                        className={waiting ? 'pill-count pill-waiting' : 'muted'}
                        onClick={() => inspect(id, 'orders', 'waiting')}
                        aria-label={name + '待人工'}
                      >
                        {waiting}
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      ) : data.rows.length ? (
        <Empty
          action={
            <button className="link" onClick={() => search('')}>
              清除搜索
            </button>
          }
        >
          没有匹配的项目
        </Empty>
      ) : (
        <Empty
          action={
            <button className="link" onClick={() => edit({ type: 'project' })}>
              新建项目
            </button>
          }
        >
          创建项目后可在这里比较各项目指标达成情况
        </Empty>
      )}
    </section>
  )
}

function SystemStatus({ data }: { data: Summary }) {
  const { s, problem } = useApp()
  const { occupied, onlineCount, paused, approvals, pending, failed, version } = data
  const devices = s.devices.length
  const sync = !s.syncTarget ? '未开启' : failed ? failed + ' 条失败' : pending ? pending + ' 条待同步' : '已同步'
  function item(name: string, href: string, tone: string, value: ReactNode, title?: string) {
    return (
      <a className="sys-row" href={href} title={title}>
        <i className={problem ? '' : tone} />
        <span>{name}</span>
        <span className="sys-val">{value}</span>
      </a>
    )
  }
  return (
    <section className="box overview-system">
      <header>
        <h2>系统状态</h2>
        <span className={'status ' + (problem ? 'failed' : onlineCount ? 'done' : 'scheduled')}>
          {problem ? '连接中断' : onlineCount ? '运行正常' : '无在线设备'}
        </span>
      </header>
      {item(
        '设备在线',
        '#devices',
        !devices ? '' : onlineCount === devices && !paused ? 'ok' : onlineCount ? 'notice' : 'bad',
        <>
          {onlineCount} / {devices} 台{paused > 0 && ' · 暂停 ' + paused}
        </>,
        '在线设备中有 ' + paused + ' 台暂停接单',
      )}
      {item('正在执行', '#today', onlineCount ? 'ok' : '', occupied + ' 单', '在线设备当前执行中的单数')}
      {item('待接入设备', '#devices', approvals ? 'notice' : 'ok', approvals + ' 台')}
      {item(
        '线索同步',
        '#settings',
        !s.syncTarget ? '' : failed ? 'bad' : pending ? 'notice' : 'ok',
        sync,
        (s.syncTarget || '未开启') + ' · ' + pending + ' 条待同步 · ' + failed + ' 条失败',
      )}
      {item('默认组件', '#components', version ? 'ok' : '', version ? 'v' + version.replace(/^v/i, '') : '未配置')}
    </section>
  )
}

export function Overview() {
  const { s, problem, refresh } = useApp()
  const data = useMemo(() => summarize(s), [s])
  const board = useRef<HTMLDivElement>(null)
  const [full, setFull] = useState(false)
  const today = day(s.now)
  useEffect(() => {
    function changed() {
      setFull(document.fullscreenElement === board.current)
    }
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape' && !document.fullscreenElement && !document.querySelector('dialog[open]')) setFull(false)
    }
    document.addEventListener('fullscreenchange', changed)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('fullscreenchange', changed)
      document.removeEventListener('keydown', escape)
    }
  }, [])
  function toggleFull() {
    if (full) {
      if (document.fullscreenElement === board.current) void document.exitFullscreen()
      setFull(false)
    } else {
      setFull(true)
      board.current?.requestFullscreen?.().catch(() => {})
    }
  }
  return (
    <div ref={board} className={'overview' + (full ? ' is-full' : '')}>
      <header className="overview-header">
        <h1>全局总览</h1>
        <span>
          {dateLabel(today)} {weekday(today)} · 北京时间
        </span>
        {full && (
          <small>
            {s.publicDebug && '公开测试 · '}
            {time(s.now)} 更新
          </small>
        )}
        <button className="btn btn-sm" onClick={toggleFull}>
          {full ? <Minimize /> : <Maximize />}
          {full ? '退出大屏' : '大屏模式'}
        </button>
      </header>
      {problem && (
        <div role="alert" className="banner warn">
          连接中断，当前显示 {today} {time(s.now)} 的数据。{' '}
          <button className="link" onClick={refresh}>
            重新连接
          </button>
        </div>
      )}
      <Totals data={data} />
      <Trend history={data.history} />
      <Distribution data={data} />
      <ProjectTable data={data} />
      <SystemStatus data={data} />
    </div>
  )
}
