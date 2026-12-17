import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  ArrowDown,
  ArrowUp,
  Calendar,
  ChevronDown,
  ChevronRight,
  CodeXml,
  Folder,
  Layers,
  Maximize,
  Minimize,
  Monitor,
  Plug,
  RefreshCw,
  Target,
  TriangleAlert,
} from 'lucide-react'
import { dateLabel, day, Empty, go, statuses, time, useApp, weekday } from './ui'
import { summarize, type Summary } from './overview-data'
import { Trend } from './trend'

const count = (value: number) => value.toLocaleString('zh-CN')
const groups = ['done', 'running', 'waiting', 'failed', 'other'] as const
const groupColors = { done: '#5154f4', running: '#2dc68e', waiting: '#ffb83e', failed: '#f6605e', other: '#c7cdda' }

function Totals({ data }: { data: Summary }) {
  const { s } = useApp()
  const { current, distribution, history, accounts, onlineCount, waiting } = data
  const change = current.leads - history.at(-2)!.leads
  return (
    <div className="overview-totals box">
      <a href="#projects">
        <Folder />
        项目总数
        <strong>{count(s.projects.length)}</strong>
        <small>
          {count(accounts)} 个账号 · {count(s.tasks.length)} 项任务
        </small>
      </a>
      <a href={'#orders//' + current.date} title="按执行单计划开始日期统计">
        <Calendar />
        今日执行单
        <strong>{count(current.orders)}</strong>
        <small>
          {count(distribution.done)} 已完成 · {count(distribution.running)} 执行中
        </small>
      </a>
      <a href={'#data//' + current.date}>
        <Target />
        今日新增线索
        <strong>{count(current.leads)}</strong>
        <small>
          较昨日{' '}
          {change === 0 ? (
            '持平'
          ) : (
            <span className={change > 0 ? 'good' : 'muted'}>
              {change > 0 ? <ArrowUp aria-label="增加" /> : <ArrowDown aria-label="减少" />} {count(Math.abs(change))}
            </span>
          )}
        </small>
      </a>
      <a href="#orders//waiting" title="查看所有待人工处理的执行单，含往日未处理项">
        <TriangleAlert />
        待人工
        <strong>{count(waiting)}</strong>
        <small>今日 {count(distribution.failed)} 单执行失败</small>
      </a>
      <a href="#devices">
        <Monitor />
        在线设备
        <strong>
          {onlineCount} <span>/ {s.devices.length}</span>
        </strong>
        <small>{s.devices.length ? s.devices.length - onlineCount + ' 台离线' : '暂无接入设备'}</small>
      </a>
    </div>
  )
}

function Distribution({ data }: { data: Summary }) {
  const { distribution, current } = data
  const total = current.orders
  const visible = groups.filter((key) => distribution[key])
  // A short separator between nonempty slices keeps small groups visible.
  let angle = 0
  const slices = visible.map((key) => {
    const start = angle
    const arc = (distribution[key] / total) * 360
    angle += arc
    const end = angle - (visible.length > 1 ? Math.min(0.8, arc / 5) : 0)
    return groupColors[key] + ' ' + start + 'deg ' + end + 'deg, white ' + end + 'deg ' + angle + 'deg'
  })
  return (
    <section className="box overview-distribution">
      <header>
        <h2>今日执行分布</h2>
        <a href={'#orders//' + current.date}>
          执行中心 <ChevronRight />
        </a>
      </header>
      <div className="distribution-body">
        <div
          className="distribution-ring"
          style={{ background: total ? 'conic-gradient(' + slices.join(', ') + ')' : 'var(--rule)' }}
        >
          <div>
            <strong>{count(total)}</strong>
            <small>总单数</small>
          </div>
        </div>
        <div className="distribution-key">
          {groups.map((key) => (
            <a
              key={key}
              href={'#orders//' + current.date + '~' + key}
              title={key === 'other' ? '已安排、排队中、已暂停、已停止、已跳过' : undefined}
            >
              <i style={{ background: groupColors[key] }} />
              {key === 'other' ? '其他' : statuses[key][0]}
              <b>{count(distribution[key])}</b>
            </a>
          ))}
        </div>
      </div>
    </section>
  )
}

function Meter({ value, total }: { value: number; total: number }) {
  return (
    <span className="overview-meter" aria-hidden="true">
      <i style={{ width: (total ? Math.min(100, (value * 100) / total) : 0) + '%' }} />
    </span>
  )
}

function ProjectTable({ data }: { data: Summary }) {
  const { s, scope, edit } = useApp()
  const [all, setAll] = useState(false)
  const [query, search] = useState('')
  const period = all ? 'all' : 'today'
  const date = all ? '' : data.current.date
  const withComments = new Set(s.leads.filter(l => !date || day(l.found) === date).map(l => l.projectId))
  const label = all ? '全部' : '今日'
  const rows = data.rows
    .filter(({ project }) => project.name.toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a, b) => b[period].orders - a[period].orders || b[period].leads - a[period].leads)
  function inspect(id: string, page: 'orders' | 'data' | 'tasks', tab = '') {
    scope(id)
    go(page, '', tab)
  }
  return (
    <section className="box overview-projects">
      <header>
        <h2>项目一览</h2>
        <label className="overview-period">
          <select aria-label="项目统计范围" value={period} onChange={(e) => setAll(e.target.value === 'all')}>
            <option value="today">今日</option>
            <option value="all">全部日期</option>
          </select>
          <ChevronDown />
        </label>
        {(data.rows.length > 6 || query) && (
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
                <th>账号</th>
                <th>任务</th>
                <th>{all ? '执行单' : '今日执行'}</th>
                <th>完成进度</th>
                <th>{all ? '线索总数' : '今日线索'}</th>
                <th title="含往日尚未处理的执行单">待人工</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ project, tasks, waiting, [period]: { orders, done, leads } }) => {
                const { id, name, accounts } = project
                const href = '#projects/' + encodeURIComponent(id)
                return (
                  <tr key={id}>
                    <td>
                      <a href={href} title={name}>
                        <Folder />
                        <span>{name}</span>
                      </a>
                    </td>
                    <td data-label="账号">
                      <a href={href + '/accounts'} aria-label={name + '的账号'}>
                        {accounts.length}
                      </a>
                    </td>
                    <td data-label="任务">
                      <button onClick={() => inspect(id, 'tasks')} aria-label={name + '的任务'}>
                        {tasks}
                      </button>
                    </td>
                    <td data-label={all ? '执行单' : '今日执行'}>
                      <button onClick={() => inspect(id, 'orders', date)} aria-label={name + label + '执行单'}>
                        {count(orders)}
                      </button>
                    </td>
                    <td title={'已完成 ' + done + ' / ' + orders}>
                      <Meter value={done} total={orders} />
                      {orders ? Math.round((done * 100) / orders) + '%' : '—'}
                    </td>
                    <td data-label={all ? '线索总数' : '今日线索'}>
                      <button onClick={() => inspect(id, 'data', leads && !withComments.has(id) ?
                        'tenders' + (date ? '-' + date : '') : date)} aria-label={name + label + '线索'}>
                        {count(leads)}
                      </button>
                    </td>
                    <td data-label="待人工">
                      <button
                        className={waiting ? 'attention' : ''}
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
          创建项目后可在这里比较每日执行和线索数据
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
  function item(icon: typeof Monitor, name: string, href: string, tone: string, value: ReactNode, title?: string) {
    const Icon = icon
    return (
      <a href={href} title={title}>
        <Icon />
        <i className={problem ? '' : tone} />
        {name}
        <span>{value}</span>
        <ChevronRight />
      </a>
    )
  }
  return (
    <section className="box overview-system">
      <header>
        <h2>系统状态</h2>
      </header>
      {item(
        Monitor,
        '设备在线',
        '#devices',
        !devices ? '' : onlineCount === devices && !paused ? 'ok' : onlineCount ? 'notice' : 'bad',
        <>
          {onlineCount} / {devices} 台{paused > 0 && ' · 暂停 ' + paused + ' 台'}
        </>,
        '在线设备中有 ' + paused + ' 台暂停接单',
      )}
      {item(
        Layers,
        '正在执行',
        '#today',
        onlineCount ? 'ok' : '',
        occupied + ' 单',
        '在线设备当前执行中的单数',
      )}
      {item(Plug, '待接入设备', '#devices', approvals ? 'notice' : 'ok', approvals + ' 台')}
      {item(
        RefreshCw,
        '线索同步',
        '#settings',
        !s.syncTarget ? '' : failed ? 'bad' : pending ? 'notice' : 'ok',
        sync,
        (s.syncTarget || '未开启') + ' · ' + pending + ' 条待同步 · ' + failed + ' 条失败',
      )}
      {item(
        CodeXml,
        '默认组件',
        '#components',
        version ? 'ok' : '',
        version ? 'v' + version.replace(/^v/i, '') : '未配置',
      )}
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
      // Keep a full-window layout when native fullscreen is unavailable in an embedded browser.
      setFull(true)
      board.current?.requestFullscreen?.().catch(() => {})
    }
  }
  return (
    <div ref={board} className={'overview' + (full ? ' is-full' : '')}>
      <header className="overview-header">
        <h1>全局总览</h1>
        <span>
          {dateLabel(today)} {weekday(today)}
        </span>
        {full && (
          <small>
            {s.publicDebug && '公开测试 · '}
            {time(s.now)} 更新
          </small>
        )}
        <button className="btn" onClick={toggleFull}>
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
