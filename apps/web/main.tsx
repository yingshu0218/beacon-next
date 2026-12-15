import { api, HttpError, localKey } from './api'
import { useState, useRef, useEffect, useLayoutEffect, type FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import { createPortal } from 'react-dom'
import {
  Calendar,
  CalendarDays,
  Layers,
  Folder,
  BookOpen,
  Play,
  ChartNoAxesColumn,
  Monitor,
  LayoutGrid,
  Settings,
  RefreshCw,
  Menu,
  LogIn,
  Download,
  ChevronDown,
  X,
  LogOut,
} from 'lucide-react'
import type { State } from '../../packages/core/model'
import {
  Context,
  type AppContext,
  type Page,
  type Route,
  type Command,
  type Editor,
  time,
  Sheet,
  Field,
  go,
  ProjectSelect,
} from './ui'
import { example, simulate } from './demo'
import { Today, Schedule, RunForm } from './calendar'
import { Orders, Data } from './results'
import { Tasks, Projects, ProjectForm, TaskForm } from './business'
import { Devices, Components, Knowledge, Downloads, Preferences } from './resources'
import './styles.css'
import './calendar.css'
import './pages.css'

const pages = {
  today: ['运行', '今日', Calendar, Today],
  schedule: ['运行', '日程', CalendarDays, Schedule],
  orders: ['运行', '执行中心', Play, Orders],
  projects: ['业务', '项目', Folder, Projects],
  tasks: ['业务', '任务与模板', Layers, Tasks],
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
  return { page: Object.hasOwn(pages, page) ? (page as Page) : 'today', id, tab }
}
function Login({ close, complete }: { close: () => void; complete: (s: State) => void }) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  async function login(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const password = new FormData(e.currentTarget).get('password')
    setBusy(true)
    setError('')
    try {
      await api('login', { password })
      complete(await api<State>('state'))
    } catch (err) {
      setError(err instanceof HttpError ? err.message : '中台暂时无法连接，请稍后重试')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Sheet compact title="登录 Beacon 中台" close={() => !busy && close()}>
      <form onSubmit={login}>
        <div className="pad stack">
          <p>登录后将切换到真实工作台，演示中的更改不会上传。</p>
          <Field label="管理密码">
            <input name="password" autoComplete="current-password" type="password" autoFocus required />
          </Field>
          {error && (
            <p className="red" role="alert">
              {error}
            </p>
          )}
        </div>
        <footer className="actions">
          <button disabled={busy} type="button" onClick={close} className="btn">
            继续演示
          </button>
          <button className="primary" disabled={busy}>
            {busy ? '正在登录…' : '登录中台'}
          </button>
        </footer>
      </form>
    </Sheet>
  )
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
  const [s, setState] = useState<State | null>(null),
    [demo, setDemo] = useState(true),
    [connected, setConnected] = useState(false)
  const [route, setRoute] = useState(readRoute),
    [projectId, scope] = useState(''),
    [editor, edit] = useState<Editor | null>(null)
  const [busy, setBusy] = useState(false),
    [fetching, setFetching] = useState(false),
    [login, setLogin] = useState(false)
  const [collapsed, toggle] = useState(false),
    [menu, openMenu] = useState(false)
  const [msg, flash] = useState(''),
    [epoch, restart] = useState(0)
  const reading = useRef(false),
    seq = useRef(0),
    timer = useRef<number>(0),
    lock = useRef(false)
  const lastRun = useRef<{ body: string; key: string } | null>(null)
  const [group, title, , View] = pages[route.page]
  function notify(text: string) {
    window.clearTimeout(timer.current)
    flash(text)
    timer.current = window.setTimeout(() => flash(''), 4200)
  }
  function enter(real: State | null, home = true) {
    ++seq.current
    lastRun.current = null
    setDemo(!real)
    setConnected(!!real)
    setState(real || example())
    edit(null)
    scope('')
    flash('')
    setFetching(false)
    restart((n) => n + 1)
    setLogin(false)
    openMenu(false)
    if (home) go(real && ['devices', 'downloads'].includes(route.page) ? route.page : 'today')
  }
  function expired() {
    enter(null)
    setLogin(true)
  }
  async function refresh(initial = false, quiet = false) {
    if (lock.current || reading.current) return
    if (!initial && demo) {
      notify('本地演示使用固定时间，登录后可读取实时数据')
      return
    }
    const token = ++seq.current
    reading.current = true
    if (!quiet) setFetching(true)
    try {
      const data = await api<State>('state')
      if (token !== seq.current) return
      if (initial) enter(data, false)
      else {
        setState(data)
        setConnected(true)
      }
    } catch (error) {
      if (token !== seq.current) return
      if (initial) enter(null, false)
      else if (error instanceof HttpError && error.code === 401) expired()
      else setConnected(false)
    } finally {
      reading.current = false
      if (token === seq.current) setFetching(false)
    }
  }
  useEffect(() => {
    void refresh(true)
    function routeChanged() {
      setRoute(readRoute())
      openMenu(false)
      edit(null)
      window.scrollTo(0, 0)
    }
    window.addEventListener('hashchange', routeChanged)
    return () => window.removeEventListener('hashchange', routeChanged)
  }, [])
  useEffect(() => {
    document.title = title + ' · Beacon'
  }, [title])
  useEffect(() => {
    if (demo) return
    function sync() {
      if (!document.hidden && !fetching) void refresh(false, true)
    }
    const id = setInterval(sync, 5000)
    document.addEventListener('visibilitychange', sync)
    return () => {
      clearInterval(id)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [demo, fetching])
  async function command(cmd: Command, success = '已保存') {
    if (!s || lock.current) return null
    lock.current = true
    setBusy(true)
    setFetching(false)
    const token = ++seq.current
    try {
      let key: string | undefined
      if (!demo && cmd.op === 'run') {
        const body = JSON.stringify(cmd)
        if (lastRun.current?.body !== body) lastRun.current = { body, key: localKey() }
        key = lastRun.current.key
      }
      const next = demo ? simulate(s, cmd) : await api<State>('command', cmd, key)
      if (seq.current !== token) return null
      lastRun.current = null
      setState(next)
      setConnected(!demo)
      notify((demo ? '本地演示 · ' : '') + success)
      return next
    } catch (e) {
      if (e instanceof HttpError && e.code === 401) expired()
      else notify(e instanceof HttpError ? e.message : '操作结果未确认，请刷新后核对')
      return null
    } finally {
      setBusy(false)
      lock.current = false
    }
  }
  async function logout() {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    ++seq.current
    try {
      await api('logout', {})
      enter(null)
    } catch {
      notify('退出失败，请检查连接后重试')
    } finally {
      setBusy(false)
      lock.current = false
    }
  }
  if (!s)
    return (
      <div className="splash">
        <img src="/mark.svg" alt="" width="38" />
        正在连接 Beacon…
      </div>
    )
  const ctx: AppContext = {
    s,
    demo,
    busy,
    route,
    projectId,
    scope,
    edit,
    notify,
    command,
    login: () => setLogin(true),
    logout,
    refresh: () => refresh(),
    reset: () => enter(null),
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
      <div key={epoch} className={'shell' + (collapsed ? ' collapsed' : '') + (menu ? ' expanded' : '')}>
        {menu && <button className="veil" aria-label="关闭导航" onClick={() => openMenu(false)} />}
        <aside className="sidebar">
          <a className="brand" href="#today">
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
            <div className="scope">
              <Folder />
              <ProjectSelect
                value={projectId}
                set={(id) => {
                  scope(id)
                  go(route.page)
                }}
              />
              <ChevronDown />
            </div>
            <div className="connection">
              {demo ? (
                <>
                  <span className="sample">
                    <i />
                    本地演示
                  </span>
                  <button className="link" onClick={ctx.login}>
                    <LogIn />
                    登录中台
                  </button>
                </>
              ) : (
                <>
                  <span className={connected ? 'online' : 'red'}>
                    <i />
                    {connected ? '中台已连接' : '刷新失败'}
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
                  <button className="icon exit" title="退出登录" aria-label="退出登录" disabled={busy} onClick={logout}>
                    <LogOut />
                  </button>
                </>
              )}
            </div>
          </div>
          <section className="page">
            <View key={route.page + ':' + projectId} />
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
        {login && <Login close={() => setLogin(false)} complete={(data) => enter(data)} />}
        {msg && <Notice message={msg} />}
      </div>
    </Context.Provider>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
