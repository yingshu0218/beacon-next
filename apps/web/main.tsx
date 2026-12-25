import { api, HttpError, localKey } from './api'
import { useState, useRef, useEffect, useLayoutEffect } from 'react'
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
  X,
} from 'lucide-react'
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
import './styles.css'
import './calendar.css'
import './pages.css'
import './overview.css'
import './accounts.css'
import './operation-guide.css'
import './runbooks.css'

const pages = {
  overview: ['运行', '总览', LayoutDashboard, Overview],
  today: ['运行', '今日', Calendar, Today],
  schedule: ['运行', '日程', CalendarDays, Schedule],
  orders: ['运行', '执行中心', Play, Orders],
  projects: ['业务', '项目', Folder, Projects],
  tasks: ['业务', '任务与模板', Layers, Tasks],
  runbooks: ['业务', '操作手册', NotebookPen, Runbooks],
  data: ['业务', '数据中心', ChartNoAxesColumn, Data],
  devices: ['资源', '设备', Monitor, Devices],
  components: ['资源', '组件库', LayoutGrid, Components],
  knowledge: ['资源', '知识库', BookOpen, Knowledge],
  downloads: ['资源', '下载中心', Download, Downloads],
  settings: ['系统', '设置', Settings, Preferences],
} as const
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
  return { page: Object.hasOwn(pages, page) ? (page as Page) : 'overview', id, tab }
}
function Notice({ message }: { message: string }) {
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
  const [msg, flash] = useState('')
  const reading = useRef(false),
    seq = useRef(0),
    timer = useRef<number>(0),
    lock = useRef(false)
  const lastRun = useRef<{ body: string; key: string } | null>(null)
  const [group, title, , View] = pages[route.page]
  const guide = (route.page === 'tasks' && route.id === 'dy_comment' && route.tab === 'guide') ||
    (route.page === 'projects' && route.tab === 'guide-dy')
  function notify(text: string) {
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
    document.title = (guide ? '抖音评论区留言获客操作规范' : title) + ' · Beacon'
  }, [guide, title])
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
      if (cmd.op === 'run' || cmd.op === 'diagnose') {
        const body = JSON.stringify(cmd)
        if (lastRun.current?.body !== body) lastRun.current = { body, key: localKey() }
        key = lastRun.current.key
      }
      const next = await api<WebState>('command', cmd, key)
      if (seq.current !== token) return null
      lastRun.current = null
      setState(next)
      notify(success)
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
  const nav = (k: Page) => {
    const [, name, Icon] = pages[k]
    return (
      <a
        key={k}
        href={'#' + k}
        title={name}
        aria-label={name}
        aria-current={k === route.page ? 'page' : undefined}
        onClick={() => openMenu(false)}
      >
        <Icon />
        <span>{name}</span>
      </a>
    )
  }
  const close = () => edit(null)

  return (
    <Context.Provider value={ctx}>
      <div className={'shell' + (collapsed ? ' collapsed' : '') + (menu ? ' expanded' : '')}>
        {menu && <button className="veil" aria-label="关闭导航" onClick={() => openMenu(false)} />}
        <aside className="sidebar">
          <a className="brand" href="#overview">
            <img src="/mark.svg" alt="" />
            <b>Beacon</b>
          </a>
          <nav>
            {['运行', '业务', '资源'].map((g) => (
              <div className="nav-group" key={g}>
                <small>{g}</small>
                {(Object.keys(pages) as Page[]).filter((k) => pages[k][0] === g).map(nav)}
              </div>
            ))}
          </nav>
          <nav className="settings">{nav('settings')}</nav>
        </aside>
        <main>
          <div className="topbar">
            <button
              className="icon"
              aria-label="切换导航"
              onClick={() => (matchMedia('(max-width: 820px)').matches ? openMenu(!menu) : toggle(!collapsed))}
            >
              {menu ? <X /> : <Menu />}
            </button>
            <div className="crumb">
              <span>{group}</span>
              <i>/</i>
              {title}
            </div>
            {guide ? <span className="guide-crumb">操作规范</span> : route.page !== 'overview' && (
              <div className="scope">
                <Folder />
                <ProjectSelect
                  value={projectId}
                  set={(id) => {
                    scope(id)
                    const dataTab = route.tab?.startsWith('tenders') ? 'tenders' : route.tab?.startsWith('contacts') ? 'contacts' : route.tab === 'mutual' ? 'mutual' : ''
                    go(route.page, '', route.page === 'data' ? dataTab : '')
                  }}
                />
                <ChevronDown />
              </div>
            )}
            <div className="connection">
              <span className={problem ? 'red' : 'online'} role="status">
                <i />
                {problem ? '刷新失败' : s.deliveryOnly ? (s.publicDebug ? '公开测试 · 常规仅下发' : '中台已连接 · 常规仅下发') : s.publicDebug ? '公开测试 · 已连接' : '中台已连接'}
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
            </div>
          </div>
          <section className="page">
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
