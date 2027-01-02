import { api, HttpError, localKey } from './api'
import { useState, useRef, useEffect, useLayoutEffect, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { createPortal } from 'react-dom'
import {
  Calendar,
  CalendarDays,
  Layers,
  Folder,
  BookOpen,
  NotebookPen,
  Play,
  ChartNoAxesColumn,
  Monitor,
  LayoutDashboard,
  LayoutGrid,
  Settings,
  RefreshCw,
  Menu,
  Download,
  ChevronDown,
  Plus,
  X,
} from 'lucide-react'
import { online } from '../../packages/core/model'
import {
  Context,
  type AppContext,
  type WebState,
  type Page,
  type Route,
  type Command,
  type Editor,
  time,
  go,
  ProjectSelect,
} from './ui'
import { Today, Schedule, RunForm } from './calendar'
import { Overview } from './overview'
import { Orders, Data } from './results'
import { Tasks, Projects, ProjectForm, TaskForm } from './business'
import { Devices, Components, Knowledge, Downloads, Preferences } from './resources'
import { Runbooks } from './runbooks'
import './tokens.css'
import './styles.css'
import './calendar.css'
import './pages.css'
import './overview.css'
import './accounts.css'
import './operation-guide.css'
import './runbooks.css'

const pages = {
  overview: ['调度运行', '工作台', LayoutDashboard, Overview],
  today: ['调度运行', '工作台', Calendar, Today],
  schedule: ['调度运行', '排期与执行', CalendarDays, Schedule],
  orders: ['调度运行', '排期与执行', Play, Orders],
  projects: ['业务与成果', '项目', Folder, Projects],
  data: ['业务与成果', '成果中心', ChartNoAxesColumn, Data],
  tasks: ['策略与规范', '策略与规范', Layers, Tasks],
  runbooks: ['策略与规范', '策略与规范', NotebookPen, Runbooks],
  knowledge: ['策略与规范', '策略与规范', BookOpen, Knowledge],
  devices: ['策略与资源', '设备与部署', Monitor, Devices],
  components: ['策略与资源', '设备与部署', LayoutGrid, Components],
  downloads: ['策略与资源', '设备与部署', Download, Downloads],
  settings: ['系统', '系统设置', Settings, Preferences],
} as const

type NavItem = {
  key: string
  group: '调度运行' | '业务与成果' | '策略与资源' | '系统'
  label: string
  href: string
  icon: typeof LayoutDashboard
  match: Page[]
}

const navItems: NavItem[] = [
  { key: 'workspace', group: '调度运行', label: '工作台', href: '#today', icon: LayoutDashboard, match: ['today', 'overview'] },
  { key: 'execution', group: '调度运行', label: '排期与执行', href: '#orders', icon: Play, match: ['orders', 'schedule'] },
  { key: 'projects', group: '业务与成果', label: '项目', href: '#projects', icon: Folder, match: ['projects'] },
  { key: 'outcomes', group: '业务与成果', label: '成果中心', href: '#data', icon: ChartNoAxesColumn, match: ['data'] },
  { key: 'strategy', group: '策略与资源', label: '策略与规范', href: '#tasks', icon: NotebookPen, match: ['tasks', 'runbooks', 'knowledge'] },
  { key: 'fleet', group: '策略与资源', label: '设备与部署', href: '#devices', icon: Monitor, match: ['devices', 'components', 'downloads'] },
  { key: 'settings', group: '系统', label: '系统设置', href: '#settings', icon: Settings, match: ['settings'] },
]

type SubTab = { label: string; href: string; active: (route: Route) => boolean; badge?: 'waiting' }
const domainSubTabs: Partial<Record<Page, SubTab[]>> = {
  today: [
    { label: '今日现场', href: '#today', active: (r) => r.page === 'today' },
    { label: '全局总览', href: '#overview', active: (r) => r.page === 'overview' },
  ],
  overview: [
    { label: '今日现场', href: '#today', active: (r) => r.page === 'today' },
    { label: '全局总览', href: '#overview', active: (r) => r.page === 'overview' },
  ],
  orders: [
    { label: '执行单', href: '#orders', active: (r) => r.page === 'orders', badge: 'waiting' },
    { label: '排期时间轴', href: '#schedule', active: (r) => r.page === 'schedule' && r.tab !== 'plans' },
    { label: '周期计划', href: '#schedule//plans', active: (r) => r.page === 'schedule' && r.tab === 'plans' },
  ],
  schedule: [
    { label: '执行单', href: '#orders', active: (r) => r.page === 'orders', badge: 'waiting' },
    { label: '排期时间轴', href: '#schedule', active: (r) => r.page === 'schedule' && r.tab !== 'plans' },
    { label: '周期计划', href: '#schedule//plans', active: (r) => r.page === 'schedule' && r.tab === 'plans' },
  ],
  tasks: [
    { label: '任务与模板', href: '#tasks', active: (r) => r.page === 'tasks' },
    { label: '运行规范', href: '#runbooks', active: (r) => r.page === 'runbooks' },
    { label: '知识文档', href: '#knowledge', active: (r) => r.page === 'knowledge' },
  ],
  runbooks: [
    { label: '任务与模板', href: '#tasks', active: (r) => r.page === 'tasks' },
    { label: '运行规范', href: '#runbooks', active: (r) => r.page === 'runbooks' },
    { label: '知识文档', href: '#knowledge', active: (r) => r.page === 'knowledge' },
  ],
  knowledge: [
    { label: '任务与模板', href: '#tasks', active: (r) => r.page === 'tasks' },
    { label: '运行规范', href: '#runbooks', active: (r) => r.page === 'runbooks' },
    { label: '知识文档', href: '#knowledge', active: (r) => r.page === 'knowledge' },
  ],
  devices: [
    { label: '执行设备', href: '#devices', active: (r) => r.page === 'devices' },
    { label: '组件版本', href: '#components', active: (r) => r.page === 'components' },
    { label: '接入与下载', href: '#downloads', active: (r) => r.page === 'downloads' },
  ],
  components: [
    { label: '执行设备', href: '#devices', active: (r) => r.page === 'devices' },
    { label: '组件版本', href: '#components', active: (r) => r.page === 'components' },
    { label: '接入与下载', href: '#downloads', active: (r) => r.page === 'downloads' },
  ],
  downloads: [
    { label: '执行设备', href: '#devices', active: (r) => r.page === 'devices' },
    { label: '组件版本', href: '#components', active: (r) => r.page === 'components' },
    { label: '接入与下载', href: '#downloads', active: (r) => r.page === 'downloads' },
  ],
}

const pageTitles: Record<Page, string> = {
  today: '今日现场',
  overview: '全局总览',
  orders: '执行单',
  schedule: '排期与计划',
  projects: '项目',
  data: '成果中心',
  tasks: '任务与模板',
  runbooks: '运行规范',
  knowledge: '知识文档',
  devices: '执行设备',
  components: '组件版本',
  downloads: '接入与下载',
  settings: '系统设置',
}

function readRoute(): Route {
  const [page, id, tab] = location.hash
    .slice(1)
    .split('/')
    .map((v) => {
      try {
        return decodeURIComponent(v)
      } catch {
        return ''
      }
    })
  return { page: Object.hasOwn(pages, page) ? (page as Page) : 'today', id, tab }
}

function Notice({ message }: { message: ReactNode }) {
  const [parent, setParent] = useState<Element>(document.body)
  useLayoutEffect(() => {
    setParent(document.querySelector('dialog[open]') || document.body)
  })
  return createPortal(
    <div role="status" className="toast">
      {message}
    </div>,
    parent,
  )
}

function App() {
  const [s, setState] = useState<WebState | null>(null),
    [problem, setProblem] = useState('')
  const [route, setRoute] = useState(readRoute),
    [projectId, scope] = useState(''),
    [editor, edit] = useState<Editor | null>(null)
  const [busy, setBusy] = useState(false),
    [fetching, setFetching] = useState(false)
  const [collapsed, toggle] = useState(false),
    [menu, openMenu] = useState(false)
  const [msg, flash] = useState<ReactNode>('')
  const reading = useRef(false),
    seq = useRef(0),
    timer = useRef<number>(0),
    lock = useRef(false)
  const lastRun = useRef<{ body: string; key: string } | null>(null)
  const [group, domainTitle, , View] = pages[route.page]
  const guide =
    (route.page === 'tasks' && route.id === 'dy_comment' && route.tab === 'guide') ||
    (route.page === 'projects' && route.tab === 'guide-dy')
  const inOrderDetail = route.page === 'orders' && !!route.id

  function notify(text: ReactNode) {
    window.clearTimeout(timer.current)
    flash(text)
    timer.current = window.setTimeout(() => flash(''), 4200)
  }
  function accessDenied(error: unknown) {
    if (!(error instanceof HttpError) || (error.code !== 401 && error.code !== 403)) return false
    setState(null)
    edit(null)
    scope('')
    openMenu(false)
    flash('')
    lastRun.current = null
    setProblem('当前访问没有中台管理权限')
    return true
  }
  async function refresh(quiet = false) {
    if (lock.current || reading.current) return
    const token = ++seq.current
    reading.current = true
    if (!quiet) setFetching(true)
    try {
      const data = await api<WebState>('state')
      if (token !== seq.current) return
      setState(data)
      setProblem('')
    } catch (error) {
      if (token === seq.current && !accessDenied(error)) setProblem('无法连接中台，请检查网络后重试')
    } finally {
      reading.current = false
      if (token === seq.current) setFetching(false)
    }
  }
  useEffect(() => {
    void refresh()
    function routeChanged() {
      const next = readRoute()
      if (next.page === 'overview') scope('')
      setRoute(next)
      openMenu(false)
      edit(null)
      window.scrollTo(0, 0)
    }
    window.addEventListener('hashchange', routeChanged)
    return () => window.removeEventListener('hashchange', routeChanged)
  }, [])
  useEffect(() => {
    document.title = (guide ? '抖音评论区留言获客操作规范' : pageTitles[route.page]) + ' · Beacon'
  }, [guide, route.page])
  useEffect(() => {
    function sync() {
      if (!document.hidden) void refresh(true)
    }
    const id = setInterval(sync, 5000)
    document.addEventListener('visibilitychange', sync)
    return () => {
      clearInterval(id)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [])
  async function command(cmd: Command, success = '已保存') {
    if (!s || lock.current) return null
    if (problem) {
      notify('中台连接中断，请刷新后再试')
      return null
    }
    lock.current = true
    setBusy(true)
    setFetching(false)
    const token = ++seq.current
    try {
      let key: string | undefined
      if (['run','runLimited','organizeTasks','setCanonicalTask','setTaskDaily','archiveTask','restoreTask','diagnose'].includes(cmd.op)) {
        const body = JSON.stringify(cmd)
        if (lastRun.current?.body !== body) lastRun.current = { body, key: localKey() }
        key = lastRun.current.key
      }
      const next = await api<WebState>('command', cmd, key)
      if (seq.current !== token) return null
      lastRun.current = null
      setState(next)
      notify(cmd.op === 'runLimited' && next.orderIds?.length
        ? <>{success} · <a href={'#orders/' + next.orderIds[0]}>查看执行单</a></>
        : success)
      return next
    } catch (e) {
      if (!accessDenied(e)) notify(e instanceof HttpError ? e.message : '操作结果未确认，请刷新后核对')
      return null
    } finally {
      setBusy(false)
      lock.current = false
    }
  }
  if (!s) {
    if (problem && route.page === 'downloads')
      return (
        <main className="page">
          <Downloads />
        </main>
      )
    return (
      <div className="splash">
        <img src="/mark.svg" alt="Beacon" width="38" />
        {problem ? (
          <>
            <p role="alert">{problem}</p>
            <button className="primary" disabled={fetching} onClick={() => refresh()}>
              <RefreshCw className={fetching ? 'spin' : ''} />
              重新连接
            </button>
            <a href="#downloads">下载客户端</a>
          </>
        ) : (
          <span role="status">正在连接 Beacon…</span>
        )}
      </div>
    )
  }

  const waitingCount = s.orders.filter((o) => ['waiting', 'review', 'failed'].includes(o.status)).length
  const onlineCount = s.devices.filter((d) => online(d, s.now)).length
  const hideScope = ['overview', 'projects', 'settings', 'downloads', 'components'].includes(route.page)
  const subTabs = !guide && !inOrderDetail ? domainSubTabs[route.page] : undefined

  const ctx: AppContext = {
    s,
    problem,
    busy,
    route,
    projectId,
    scope,
    edit,
    notify,
    command,
    refresh: () => refresh(),
  }

  const renderNavItem = (item: NavItem) => {
    const Icon = item.icon
    const isActive = item.match.includes(route.page)
    return (
      <a
        key={item.key}
        href={item.href}
        title={item.label}
        aria-label={item.label}
        aria-current={isActive ? 'page' : undefined}
        onClick={() => openMenu(false)}
      >
        <Icon />
        <span>{item.label}</span>
        {item.key === 'execution' && waitingCount > 0 && (
          <b className="pill-count pill-waiting" title={waitingCount + ' 项受阻待处理'}>
            {waitingCount}
          </b>
        )}
        {item.key === 'projects' && s.projects.length > 0 && <em className="nav-meta" style={{ fontStyle: 'normal' }}>{s.projects.length}</em>}
        {item.key === 'fleet' && s.devices.length > 0 && (
          <em className="nav-meta" style={{ fontStyle: 'normal' }}>
            {onlineCount}/{s.devices.length}
          </em>
        )}
      </a>
    )
  }
  const close = () => edit(null)

  return (
    <Context.Provider value={ctx}>
      <div className={'shell' + (collapsed ? ' collapsed' : '') + (menu ? ' expanded' : '')}>
        {menu && <button className="veil" aria-label="关闭导航" onClick={() => openMenu(false)} />}
        <aside className="sidebar" aria-label="主导航">
          <a className="brand" href="#today">
            <img src="/mark.svg" alt="" />
            <b>Beacon</b>
            <em className="brand-ver" style={{ fontStyle: 'normal' }}>2.0</em>
          </a>
          <nav>
            {(['调度运行', '业务与成果', '策略与资源'] as const).map((g) => (
              <div className="nav-group" key={g}>
                <small>{g}</small>
                {navItems.filter((item) => item.group === g).map(renderNavItem)}
              </div>
            ))}
          </nav>
          <nav className="settings">
            {navItems.filter((item) => item.group === '系统').map(renderNavItem)}
          </nav>
        </aside>
        <main>
          <div className="topbar">
            <button
              className="icon"
              aria-label="切换导航"
              onClick={() => (matchMedia('(max-width: 900px)').matches ? openMenu(!menu) : toggle(!collapsed))}
            >
              {menu ? <X /> : <Menu />}
            </button>
            <div className="crumb">
              <span>{group}</span>
              <i>/</i>
              <strong>{domainTitle}</strong>
            </div>
            {guide ? (
              <span className="guide-crumb">操作规范</span>
            ) : (
              !hideScope && (
                <div className="scope">
                  <Folder />
                  <ProjectSelect
                    value={projectId}
                    set={(id) => {
                      scope(id)
                      const dataTab = route.tab?.startsWith('tenders')
                        ? 'tenders'
                        : route.tab?.startsWith('contacts')
                          ? 'contacts'
                          : route.tab === 'mutual'
                            ? 'mutual'
                            : ''
                      go(route.page, '', route.page === 'data' ? dataTab : '')
                    }}
                  />
                  <ChevronDown />
                </div>
              )
            )}
            <div className="connection">
              <span className={'conn-pill ' + (problem ? 'red' : 'online')} role="status">
                <i />
                {problem
                  ? '刷新失败'
                  : s.deliveryOnly
                    ? s.publicDebug
                      ? '公开测试 · 仅下发'
                      : '已连接 · 仅下发'
                    : s.publicDebug
                      ? '公开测试 · 已连接'
                      : '中台已连接'}
              </span>
              <span className="updated">{time(s.now)} 更新</span>
              <button
                className="icon"
                title="刷新"
                aria-label="刷新"
                disabled={fetching || busy}
                onClick={ctx.refresh}
              >
                <RefreshCw className={fetching ? 'spin' : ''} />
              </button>
              <span className="topbar-sep" />
              <button
                className="primary btn-sm"
                aria-label="新建执行单"
                title="新建执行单"
                onClick={() => edit({ type: 'order' })}
              >
                <Plus />
                <span>新建执行单</span>
              </button>
            </div>
          </div>
          {subTabs && (
            <div className="domain-header">
              <nav className="domain-tabs" aria-label="二级导航">
                {subTabs.map((t) => (
                  <a key={t.href} href={t.href} aria-current={t.active(route) ? 'page' : undefined}>
                    {t.label}
                    {t.badge === 'waiting' && waitingCount > 0 && (
                      <span className="pill-count pill-waiting">{waitingCount}</span>
                    )}
                  </a>
                ))}
              </nav>
            </div>
          )}
          <section className={'page' + (route.page === 'settings' ? ' settings-wrap' : '')}>
            <View key={route.page + ':' + projectId + (route.page === 'orders' ? ':' + (route.tab || '') : '')} />
          </section>
        </main>
        {editor &&
          (editor.type === 'project' ? (
            <ProjectForm editor={editor} close={close} />
          ) : editor.type === 'task' ? (
            <TaskForm editor={editor} close={close} />
          ) : (
            <RunForm editor={editor} close={close} />
          ))}
        {msg && <Notice message={msg} />}
      </div>
    </Context.Provider>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
