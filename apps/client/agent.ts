import { hostname } from 'node:os'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { templates, type Order } from '../../packages/core/model.ts'
import type { Report } from '../../packages/core/domain.ts'
import type { RunOptions, Progress } from '../../packages/runtime/run.ts'
import { invokeEgo } from '../../packages/runtime/ego.ts'
import { auth, endpoint, type ModelSettings } from '../../packages/runtime/hermes.ts'
import { atomic, read, install, checkPack, versionPattern } from './updates.ts'
import { WorkBuddy } from './workbuddy.ts'
import { probeWorkBuddy } from './workbuddy-probe.ts'

export const os = process.platform === 'win32' ? 'Windows' : process.platform === 'darwin' ? 'macOS' : 'Linux'
export function origin(address: string) {
  const url = new URL(address.includes('://') ? address : 'https://' + address)
  if (
    url.username ||
    url.password ||
    !(url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname)))
  )
    throw Error('请输入 HTTPS 中台地址')
  return url.origin
}
type Pair = { token: string; id: string; code: string; expires: number }
export type Settings = {
  url: string
  pair?: Pair
  approved?: boolean
  ego?: string
  model: ModelSettings
  workbuddy?: boolean
  pause?: boolean
  startup?: boolean
}
type Job = {
  order: Order
  state: 'queued' | 'started' | 'terminal'
  seq: number
  step: number
  stats: Record<string, number>
  message: string
  scripts?: string
}
type Queue = { jobs: Job[]; outbox: Report[]; logs: string[] }
type Probe = { profiles: string[]; bots: string[]; env: Record<string, string> }
export const defaults: Settings = {
  url: 'https://test.fpigeon.fun',
  model: { url: 'http://127.0.0.1:8642', bots: ['default'] },
}
export async function probe(folder: string, config: Settings): Promise<Probe> {
  const env: Record<string, string> = {}
  let profiles: string[] = [],
    bots: string[] = []
  const model = config.model
  const checks = (model.bots?.length ? model.bots : ['default']).map(async (bot) => {
    try {
      const response = await fetch(endpoint(model, bot) + '/models', {
        redirect: 'error',
        signal: AbortSignal.timeout(3500),
        headers: auth(model),
      })
      if (response.ok && Array.isArray(((await response.json()) as any).data)) bots.push(bot)
    } catch {}
  })
  checks.push(
    probeWorkBuddy().then((status) => {
      env.WorkBuddy = status
    }),
    (async () => {
      try {
        const res = await invokeEgo(
          'console.log(JSON.stringify({items:(await profiles()).map(p=>p.id)}))',
          folder,
          AbortSignal.timeout(8000),
          config.ego,
        )
        profiles = res.items.filter((s: unknown) => typeof s === 'string' && s.length > 0)
      } catch {}
    })(),
  )
  await Promise.all(checks)
  env['Ego Browser'] = profiles.length ? '已就绪' : '未检测到 Profile'
  env.Hermes = bots.length ? '已连接' : '未连接'
  env['模型接口'] = bots.length ? '可访问，运行时核验' : '未连接'
  env['账号登录'] = '执行时核对'
  return { profiles, bots, env }
}
export class Agent {
  state: Queue
  name = hostname()
  env: Probe = { profiles: [], bots: [], env: {} }
  capacity = 1
  lastSeen = 0
  lastProbe = 0
  message = '等待连接'
  paused = false
  localMcp = false
  readonly buddy = new WorkBuddy()
  busy = false
  private active = new Map<string, AbortController>()
  private queueFile: string
  private versions: string
  constructor(
    public folder: string,
    public config: Settings,
    public version: string,
    private persist: () => void,
    private switchVersion: (version: string) => void,
  ) {
    mkdirSync(folder, { recursive: true, mode: 0o700 })
    this.queueFile = join(folder, 'queue.json')
    this.versions = join(folder, 'versions')
    this.state = read<Queue>(this.queueFile, { jobs: [], outbox: [], logs: [] })
    for (const job of this.state.jobs)
      if (job.state === 'started') {
        if (job.order.write) job.stats.uncertain = 1
        this.push(job, 'waiting', '客户端意外中断，请核对上次结果')
      }
  }
  save() {
    atomic(this.queueFile, this.state)
  }
  log(text: string) {
    this.state.logs.unshift(new Date().toLocaleString('zh-CN') + '  ' + text)
    this.state.logs.length = Math.min(120, this.state.logs.length)
    this.save()
  }
  async request(path: string, data?: unknown) {
    const token = this.config.pair?.token
    const res = await fetch(origin(this.config.url) + '/api/' + path, {
      method: data === undefined ? 'GET' : 'POST',
      signal: AbortSignal.timeout(15000),
      redirect: 'error',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: data === undefined ? undefined : JSON.stringify(data),
    })
    const body: any = await res.json()
    if (!res.ok) throw Error(body.error || '中台返回 ' + res.status)
    return body
  }
  async connect(url: string) {
    if (this.state.jobs.length || this.state.outbox.length) throw Error('请先完成队列回传')
    if (this.config.approved) throw Error('已授权的设备不能直接更换中台')
    this.config.url = origin(url.trim())
    this.config.approved = false
    this.config.pair = undefined
    this.config.pair = await this.request('pair', { name: hostname(), os })
    this.persist()
    this.message = '请在中台「设备」核对短码'
  }
  async ensure(version: string) {
    if (!versionPattern.test(version)) throw Error('组件版本不合法')
    if (!existsSync(join(this.versions, version))) {
      const pack = await this.request('components/' + version)
      install(this.versions, version, pack)
      this.log('签名验证通过，已安装 ' + version)
    }
    return checkPack(this.versions, version)
  }
  push(job: Job, status: Report['status'], message: string, data?: Progress) {
    if (job.state === 'terminal') return
    const o = job.order
    if (data) {
      job.stats = data.stats
      job.step = data.step
    }
    job.message = message
    this.state.outbox.push({
      id: o.id,
      attempt: o.attempts.at(-1)!.id,
      seq: ++job.seq,
      step: job.step,
      message: message.slice(0, 500),
      status,
      stats: { ...job.stats },
      leads: data?.leads || [],
    })
    if (status !== 'running') job.state = 'terminal'
    this.log(o.task.name + ' · ' + message)
  }
  async flush() {
    while (this.state.outbox.length) {
      const event = this.state.outbox[0]
      await this.request('device/report', event)
      this.state.outbox.shift()
      if (event.status !== 'running')
        this.state.jobs = this.state.jobs.filter((j) => j.order.attempts.at(-1)!.id !== event.attempt)
      this.save()
    }
  }
  stop(id?: string, action = 'stop') {
    if (!id) {
      this.config.pause = true
      this.persist()
    }
    for (const j of this.state.jobs) {
      if (id && id !== j.order.id) continue
      const ctrl = this.active.get(j.order.id)
      if (ctrl) ctrl.abort(action)
      else this.push(j, action === 'pause' ? 'paused' : 'stopped', action === 'pause' ? '已暂停' : '已停止')
    }
  }
  async execute(job: Job) {
    const order = job.order
    const ctrl = new AbortController()
    this.active.set(order.id, ctrl)
    job.state = 'started'
    this.save()
    const timer = setTimeout(() => ctrl.abort('expired'), Math.max(0, order.deadline - Date.now()))
    try {
      const scripts = checkPack(this.versions, order.component)
      if (order.task.mode === 'workbuddy' && !this.config.workbuddy)
        throw Error('请在本机运行设置中接入 WorkBuddy')
      const lib = createRequire(join(scripts, 'package.json'))(join(scripts, 'runner.cjs'))
      this.push(job, 'running', '开始执行 · v' + order.component)
      const options: RunOptions = {
        order,
        scripts,
        signal: ctrl.signal,
        folder: this.folder,
        model: this.config.model,
        decide: order.task.mode === 'workbuddy' ? this.buddy.decide(order, ctrl.signal) : undefined,
        ego: this.config.ego,
        connected: () => Date.now() - this.lastSeen < 30000,
        progress: async (p) => {
          this.push(job, 'running', p.message, p)
        },
      }
      const stats = await lib.run(options)
      ctrl.signal.throwIfAborted()
      job.stats = stats
      job.step = templates[order.task.kind].steps.length - 1
      this.push(
        job,
        'done',
        order.write || order.task.kind.endsWith('leads') ? '执行完成' : '只读检查完成，未对外提交',
      )
    } catch (e) {
      const reason = ctrl.signal.reason
      this.push(
        job,
        reason === 'pause' ? 'paused' : reason === 'stop' ? 'stopped' : 'waiting',
        reason === 'pause'
          ? '已暂停'
          : reason === 'stop'
            ? '已停止'
            : reason
              ? '执行窗口结束'
              : (e as Error).message.slice(0, 200),
      )
    } finally {
      clearTimeout(timer)
      this.active.delete(order.id)
    }
  }
  dispatch() {
    const now = Date.now()
    for (const j of this.state.jobs) {
      if (j.state !== 'queued' || !j.scripts) continue
      if (now >= j.order.deadline) {
        this.push(j, 'stopped', '超出授权时间')
        continue
      }
      if (j.order.start > now || this.config.pause || this.active.size >= this.capacity) continue
      if (!j.order.offline && now - this.lastSeen >= 30000) continue
      void this.execute(j)
    }
  }
  buddyStatus() {
    if (!this.config.workbuddy) return '未接入'
    if (!this.localMcp) return '本机 MCP 未启动'
    if (this.buddy.size) return '等待判断 · ' + this.buddy.size
    return this.buddy.ready ? '接单中' : '已配置 · 等待会话'
  }
  async cycle() {
    if (this.busy) return
    this.busy = true
    try {
      if (!this.config.pair) {
        if (Date.now() - this.lastProbe > 60000) {
          this.lastProbe = Date.now()
          this.env.env.WorkBuddy = await probeWorkBuddy()
        }
        return
      }
      if (!this.config.approved) {
        const state = await this.request('pair/status', {})
        if (!state.approved) return
        this.config.approved = true
        this.lastProbe = 0
        this.persist()
        this.log('设备已授权')
      }
      if (Date.now() - this.lastProbe > 60000) {
        this.lastProbe = Date.now()
        this.env = await probe(this.folder, this.config)
      }
      this.env.env['本地 MCP'] = this.localMcp ? '已就绪' : '未启动'
      this.env.env['WorkBuddy 接单'] = this.buddyStatus()
      await this.flush()
      const known = this.state.jobs.map((j) => j.order.attempts.at(-1)!.id)
      const result = await this.request('device/poll', {
        name: hostname(),
        os,
        version: this.version,
        component: this.version,
        ...this.env,
        workbuddy: this.config.workbuddy && this.localMcp && this.buddy.ready ? 'desktop' : undefined,
        known,
        accept: !this.config.pause && this.env.profiles.length > 0 && known.length < 100,
      })
      this.lastSeen = Date.now()
      this.capacity = result.capacity
      this.name = result.name
      this.paused = result.paused
      this.message = this.paused || this.config.pause ? '暂停接单' : '中台已连接'
      if (result.order) {
        const o: Order = result.order
        const job: Job = {
          order: o,
          state: 'queued',
          step: 0,
          stats: {},
          seq: o.attempts.at(-1)!.logs.length,
          message: '正在准备组件',
        }
        this.state.jobs.push(job)
        this.save()
        if (job.seq) {
          if (o.write) job.stats.uncertain = 1
          this.push(job, 'waiting', '上次执行记录缺失，请核对结果')
        } else {
          try {
            job.scripts = await this.ensure(o.component)
            this.push(job, 'running', o.start > Date.now() ? '已准备，等待开始时间' : '组件已就绪')
          } catch {
            this.push(job, 'waiting', '组件校验或下载失败，请检查中台版本')
          }
        }
      }
      for (const item of result.controls) this.stop(item.id, item.action)
      for (const job of this.state.jobs)
        if (job.state === 'queued' && !job.scripts) job.scripts = await this.ensure(job.order.component)
      if (!this.state.jobs.length && result.version && result.version !== this.version) {
        await this.ensure(result.version)
        this.switchVersion(result.version)
      }
    } catch (e) {
      const error = (e as Error).message
      if (error.includes('申请已失效') || error.includes('设备尚未授权')) {
        this.config.pair = undefined
        this.config.approved = false
        this.persist()
      }
      if (error !== this.message) this.log(error)
      this.message = error
    } finally {
      this.busy = false
      this.dispatch()
    }
  }
  view() {
    const { pair, approved, model, url, ego, pause, startup } = this.config
    return {
      url,
      name: this.name,
      code: approved ? undefined : pair?.code,
      approved,
      workbuddy: !!this.config.workbuddy,
      buddyStatus: this.buddyStatus(),
      ego,
      pause,
      startup,
      model: { ...model, key: undefined, keySet: !!model.key },
      env: this.env,
      logs: this.state.logs,
      capacity: this.capacity,
      paused: this.paused,
      lastSeen: this.lastSeen,
      version: this.version,
      message: this.message,
      pending: this.state.outbox.length,
      jobs: this.state.jobs.map((j) => ({
        name: j.order.task.name,
        project: j.order.project.name,
        step: j.message,
        status: j.state,
      })),
    }
  }
}
