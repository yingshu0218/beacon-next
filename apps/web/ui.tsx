import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { dayKey } from '../../packages/core/daily-goals'
import {
  CalendarDays,
  Check,
  CircleAlert,
  CircleDashed,
  CirclePause,
  Clock3,
  ExternalLink,
  Pause,
  Play,
  Square,
  X,
} from 'lucide-react'
import { goalMetric, isCommentTask, isCommentOutreach, manualLabels, nextManualAttempt, templates, type State, type Status, type Order, type Kind, type Mode } from '../../packages/core/model'

export type Page =
  | 'overview'
  | 'today'
  | 'schedule'
  | 'orders'
  | 'projects'
  | 'tasks'
  | 'runbooks'
  | 'data'
  | 'devices'
  | 'components'
  | 'knowledge'
  | 'settings'
  | 'downloads'
export type Route = { page: Page; id?: string; tab?: string }
export type Command = { op: string; [key: string]: unknown }
export type WebState = State & { publicDebug: boolean; orderIds?: string[]
  dailyGuards?: Record<string,import('../../packages/core/task-governance').DailyGuard>
  greetingBudgets?: Record<string,ReturnType<typeof import('../../packages/core/mutual').greetingBudgetForAccount>> }
export type Editor = {
  prepare?: 'name' | 'description' | 'keywords' | 'xhsReplies' | 'dyReplies' | 'accounts' | 'task'
  type: 'order' | 'plan' | 'task' | 'project'
  id?: string
  taskId?: string
  accountIds?: string[]
  projectId?: string
  kind?: Kind
  date?: string
  time?: string
  profile?: string
  bindingAccount?: string
  focusAccounts?: boolean
  platform?: import('../../packages/core/model').Platform
  deviceId?: string
}
export type AppContext = {
  s: WebState
  problem: string
  busy: boolean
  projectId: string
  route: Route
  scope: (id: string) => void
  edit: (e: Editor | null) => void
  notify: (message: string) => void
  command: (c: Command, msg?: string) => Promise<WebState | null>
  refresh: () => void
}
export const Context = createContext<AppContext | null>(null)
export const useApp = () => useContext(Context)!
export function go(page: Page, id = '', tab = '') {
  location.hash = [page, id, tab].map(encodeURIComponent).join('/').replace(/\/+$/, '')
}
const dayMs = 86400000
export const day = dayKey
export const time = (n: number) => new Date(n + 8 * 3600000).toISOString().slice(11, 16)
export const stamp = (date: string, clock = '00:00') => Date.parse(date + 'T' + clock + ':00+08:00')
export const offsetDay = (date: string, days: number) => day(stamp(date) + days * dayMs)
export const dateLabel = (date: string) => Number(date.slice(5, 7)) + ' 月 ' + Number(date.slice(-2)) + ' 日'
export const weekday = (date: string) => '周' + '日一二三四五六'[new Date(date).getUTCDay()]
export const dateTime = (n: number) => (n ? day(n).slice(5) + ' ' + time(n) : '尚未回报')
export const unit = (k: Kind) =>
  ({ xhs_leads: '条', xhs_comment_dm: '条', dy_comment: '条', dy_comment_dm: '条', dy_leads: '条',dy_inbox:'次', post: '个', chat: '人', screen: '人', xhs_mutual: '人', dy_mutual: '人', xhs_unfollow:'人',dy_unfollow:'人',tender_research: '份' })[k]
export const modeNames: Record<Mode, string> = {
  script: '固定脚本',
  hybrid: '脚本与 Hermes 协作',
  hermes: 'Hermes 自主执行',
  workbuddy: 'WorkBuddy 桌面版',
  dsh: 'DeepSeek Harness（DSH）',
  folder: '本地 Agent（文件）',
  external: '外部 Agent 采集',
}
export function executorLabel(task: { mode: Mode; dshModel?: string; kind?: Kind }) {
  if (task.kind === 'tender_research') return task.mode === 'external' ? modeNames.external : 'DSH 自动研判'
  return task.mode === 'dsh' ? 'DSH · ' + (task.dshModel || '手动文件') : modeNames[task.mode]
}
export const kinds = Object.keys(templates) as Kind[]
export const platforms = [...new Set(Object.values(templates).map((t) => t.platform))]
export const splitList = (v: string) =>
  v
    .split(/[,，、\n]/)
    .map((x) => x.trim())
    .filter(Boolean)
export const isLeads = (k: Kind) => k === 'dy_leads'
export const active = (o: Order) => ['running', 'waiting', 'paused', 'recovering'].includes(o.status)
export const occupying = (o: Order, now: number) => o.status === 'running' && o.start <= now && now < o.deadline
export const ended = (o: Order) => ['done', 'skipped', 'failed', 'stopped', 'partial', 'expired', 'review'].includes(o.status)
export function metricDisplay(o: Pick<Order,'task'|'write'>) {
  const kind=o.task.kind, metric=goalMetric(o)
  if(kind==='dy_inbox') return {label:'已巡检',unit:'次'}
  if(kind.endsWith('_unfollow')) return {label:o.write?'已取消关注':'已核实主页',unit:'人'}
  if (metric==='read') {
    if (kind.endsWith('_mutual')) return {label:'已读主页',unit:'个'}
    if (isCommentTask(kind) || isLeads(kind)) return {label:'已读作品',unit:'个'}
  }
  const label=metric==='followed'?'新增关注':metric==='posted'?'已上架':metric==='read'?'已读':
    isCommentOutreach(kind)?'成功私信':isCommentTask(kind)?'成功留言':'已发送'
  return {label,unit:unit(kind)}
}
export const quantity = (o: Order) => o.stats[goalMetric(o)]
export const progress = (o: Order) => quantity(o) ?? 0
export const statuses: Record<Status, [string, typeof Check]> = {
  partial: ['部分完成', CirclePause],
  expired: ['已过期', Clock3],
  recovering: ['自动恢复中', Clock3],
  review: ['待核实', CircleAlert],
  scheduled: ['已安排', CalendarDays],
  queued: ['排队中', Clock3],
  running: ['执行中', Play],
  paused: ['已暂停', CirclePause],
  waiting: ['待人工', Pause],
  done: ['已完成', Check],
  failed: ['失败', CircleAlert],
  stopped: ['已停止', Square],
  skipped: ['已跳过', CircleDashed],
}
export function StatusTag({ order: o }: { order: Order }) {
  const { s } = useApp()
  const [name, Icon] = statuses[o.status]
  const delivery = o.attempts.at(-1)?.deliveryOnly
  const manual = o.attempts.at(-1)?.manual
  const text = o.control ? (o.control === 'stop' ? '停止' : '暂停') + '请求待送达'
    : ['partial','expired','review','recovering'].includes(o.status) ? name
    : manual && o.status === 'done' && o.task.mode !== 'external' && progress(o) >= o.task.limit ? '已达标'
    : manual && o.stats.uncertain && o.status !== 'running' ? '提交待核对'
    : delivery && s.now >= o.deadline && ['waiting', 'skipped'].includes(o.status) ? '已过期'
    : nextManualAttempt(o, s.now) ? progress(o) ? '部分完成 · 待续领' : '待续领'
    : manual && o.status === 'running' ? manualLabels[manual.phase]
    : delivery && o.status === 'running' ? '下发中' : delivery && o.status === 'waiting' ? '已送达 · 待领取' : name
  return (
    <span className={'status ' + (o.control || manual?.phase === 'blocked' ? 'waiting' : o.status)}>
      <span>
        <Icon size={13} fill={Icon === Play || Icon === Pause ? 'currentColor' : 'none'} />
      </span>
      {text}
    </span>
  )
}
export function Heading({ title, sub, children }: { title: ReactNode; sub?: ReactNode; children?: ReactNode }) {
  return (
    <header className="heading">
      <div>
        <h1>{title}</h1>
        {sub && <div className="subtitle">{sub}</div>}
      </div>
      <div className="tools">{children}</div>
    </header>
  )
}
export function Tabs<T extends string>({
  items,
  value,
  change,
}: {
  items: Record<T, string>
  value: T
  change: (id: T) => void
}) {
  return (
    <nav className="tabs">
      {(Object.keys(items) as T[]).map((k) => (
        <button type="button" key={k} aria-pressed={k === value} onClick={() => change(k)}>
          {items[k]}
        </button>
      ))}
    </nav>
  )
}
export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="field">
      {label}
      {children}
      {hint && <small>{hint}</small>}
    </label>
  )
}
export function Empty({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      {children}
      {action}
    </div>
  )
}
export function External({ href, children }: { href: string; children: ReactNode }) {
  if (!/^https?:\/\//i.test(href)) return <span className="muted">暂无链接</span>
  return (
    <a href={href} target="_blank" rel="noreferrer">
      {children}
      <ExternalLink size={14} />
    </a>
  )
}
export function ProjectSelect({
  value,
  set,
  all = '',
  required = false,
}: {
  value: string
  set: (id: string) => void
  all?: string
  required?: boolean
}) {
  const { s } = useApp()
  return (
    <select aria-label="项目" required={required} value={value} onChange={(e) => set(e.target.value)}>
      <option value="">{all || (required ? '选择项目' : '全部项目')}</option>
      {s.projects.map((p) => (
        <option key={p.id} value={p.id}>
          {p.name}
        </option>
      ))}
    </select>
  )
}
export function Sheet({
  title,
  children,
  close,
  compact = false,
}: {
  title: string
  children: ReactNode
  close: () => void
  compact?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = ref.current!
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-label={title}
      className={compact ? 'modal' : 'drawer'}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
    >
      <div className="sheet-title">
        <h2>{title}</h2>
        <button className="icon" type="button" aria-label="关闭" onClick={close}>
          <X />
        </button>
      </div>
      {children}
    </dialog>
  )
}
export function Submit({ children, cancel, disabled = false }: { children: ReactNode; cancel: () => void; disabled?: boolean }) {
  const { busy } = useApp()
  return (
    <footer className="actions">
      <button type="button" className="btn" onClick={cancel}>
        取消
      </button>
      <button type="submit" className="primary" disabled={busy || disabled}>
        {busy ? '正在保存…' : children}
      </button>
    </footer>
  )
}
export function Confirm({
  title,
  children,
  action,
  danger = false,
  disabled = false,
  label = title,
}: {
  title: string
  children: ReactNode
  action: () => Promise<unknown>
  danger?: boolean
  disabled?: boolean
  label?: string
}) {
  const [open, setOpen] = useState(false)
  const { busy } = useApp()
  return (
    <>
      <button className={danger ? 'btn red' : 'btn'} disabled={busy || disabled} onClick={() => setOpen(true)}>
        {label}
      </button>
      {open && (
        <Sheet compact title={title} close={() => setOpen(false)}>
          <div className="pad">{children}</div>
          <footer className="actions">
            <button className="btn" onClick={() => setOpen(false)}>
              取消
            </button>
            <button
              disabled={busy || disabled}
              className={danger ? 'primary danger' : 'primary'}
              onClick={async () => {
                if (await action()) setOpen(false)
              }}
            >
              确认{title}
            </button>
          </footer>
        </Sheet>
      )}
    </>
  )
}
