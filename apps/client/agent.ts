import { checkPermit, type Permit, type ProfileReceipt } from '../../packages/core/profile-check.ts'
import { links, localIdentity, inspectProfile, publishedLinks, type LocalLink } from './liepin.ts'
import { dshProjectFolder, prepareWorkspace, rootStatus, workspaceRoot } from './workspace.ts'
import { writeProgress } from './folder-agent.ts'
import { saveDelivery, type Delivery } from './delivery.ts'
import type { Workspace } from '../../packages/core/workspace.ts'
import { hostname } from 'node:os'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { externalTender, type Order } from '../../packages/core/model.ts'
import { dayKey, type DeviceDailyGoal } from '../../packages/core/daily-goals.ts'
import type { ManualEvent, Report } from '../../packages/core/domain.ts'
import { ManualDesk, ongoing } from './manual.ts'
import { taskEvent,type TaskEvent } from '../../packages/core/task-protocol.ts'
import type { Progress } from '../../packages/runtime/tender-research.ts'
import { invokeEgo } from '../../packages/runtime/ego.ts'
import { auth, endpoint, type ModelSettings } from '../../packages/runtime/hermes.ts'
import { atomic, read, install, checkPack, versionPattern, type WindowsBundle } from './updates.ts'
import {
  diagnosticNames,
  diagnosticSteps,
  type DiagnosticRequest,
  type DiagnosticReceipt,
} from '../../packages/core/diagnostics.ts'
import { checkXhsSession, runDiagnostic } from './diagnostics.ts'
import { desktopEnvironment } from './desktop-probe.ts'
import { dshCatalog, dshCli, dshDecide, type DshCatalog } from './dsh.ts'
import { researchNotices } from '../../packages/runtime/tender-research.ts'
import type { Device } from '../../packages/core/model.ts'

export const os = process.platform === 'win32' ? 'Windows' : process.platform === 'darwin' ? 'macOS' : 'Linux'
export function origin(address: string) {
  const url = new URL(address.includes('://') ? address : 'https://' + address)
  if (
    url.username ||
    url.password ||
    !(
      url.protocol === 'https:' ||
      (url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname))
    )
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
  dshDefault?: string
  tenderAccess?: Device['tenderAccess']
  workspaceParent?: string
  workspaceDirect?: boolean
  liepin?: LocalLink[]
  lastProfileCheck?: number
  pause?: boolean
  startup?: boolean
}
type Job = {
  order: Order
  deliveryOnly?: boolean
  state: 'queued' | 'started' | 'terminal'
  seq: number
  step: number
  stats: Record<string, number>
  message: string
  scripts?: string
  workspace?: Workspace
  dshTitle?: string
}
type Queue = {
  deliveryOnly?: boolean
  inbox?: Delivery[]
  diagnostic?: DiagnosticReceipt
  checking?: boolean
  jobs: Job[]
  outbox: (Report | ManualEvent | (TaskEvent & {status?:never}))[]
  receiptReview?:{packet:TaskEvent;reason:string}[]
  logs: string[]
}
type Probe = {
  profileProbe?: 'ok'|'empty'|'timeout'|'unavailable'|'invalid'
  profileSample?:string
  sampledAt?:number
  profiles: string[]
  profileNames?: Record<string, string>
  bots: string[]
  env: Record<string, string>
}

export function readProfiles(items: unknown) {
  const entries = new Map<string, string>()
  for (const item of Array.isArray(items) ? items : []) {
    const id = typeof item === 'string' ? item : item?.id
    if (typeof id !== 'string' || !id.trim() || id.length > 100 || entries.has(id)) continue
    const name = typeof item?.name === 'string' ? item.name.trim() : ''
    entries.set(id, name.length <= 120 ? name : '')
    if (entries.size === 100) break
  }
  return {
    profiles: [...entries.keys()],
    profileProbe: (!Array.isArray(items) || items.length!==entries.size || entries.size>=100 ||
      [...entries.keys()].some(id=>id.trim()!==id) ? 'invalid' : entries.size?'ok':'empty') as Probe['profileProbe'],
    profileNames: Object.fromEntries([...entries].filter(([, name]) => name)),
  }
}

export const defaults: Settings = {
  url: 'https://test.fpigeon.fun',
  model: { url: 'http://127.0.0.1:8642', bots: ['default'] },
}
export async function probe(folder: string, config: Settings, onDsh?: (root?: string) => void, deliveryOnly = false): Promise<Probe> {
  const env: Record<string, string> = {}
  env['工作根目录'] = rootStatus(folder, config.workspaceParent, config.workspaceDirect)
  let directory = readProfiles([])
  let sampledAt=performance.now()
  const bots: string[] = []
  const model = config.model
  const checks = (deliveryOnly ? [] : model.bots?.length ? model.bots : ['default']).map(async (bot) => {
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
    desktopEnvironment(onDsh).then(status => { Object.assign(env, status) }),
    (async () => {
      const signal=AbortSignal.timeout(8000)
      try {
        const res = await invokeEgo(
          'console.log(JSON.stringify({items:(await profiles()).map(p=>typeof p==="string"?p:({id:p?.id,name:p?.name}))}))',
          folder,
          signal,
          config.ego,
        )
        directory = readProfiles(res.items)
        sampledAt=performance.now()
      } catch(error) {
        directory.profileProbe=signal.aborted || /timeout|timed out|abort/i.test(String(error))?'timeout':'unavailable'
      }
    })(),
  )
  await Promise.all(checks)
  const {profileProbe}=directory
  env['Ego Browser'] = profileProbe==='ok' ? '已就绪' : '探测异常 · '+profileProbe
  env.Hermes = deliveryOnly ? '仅收单，未调用' : bots.length ? '已连接' : '未连接'
  env['模型接口'] = deliveryOnly ? '未调用' : bots.length ? '可访问，运行时核验' : '未连接'
  env['账号登录'] = '执行时核对'
  return { ...directory, profileProbe, profileSample:crypto.randomUUID(), sampledAt, bots, env }
}
export class Agent {
  state: Queue
  name = hostname()
  env: Probe = { profiles: [], bots: [], env: {} }
  lastSeen = 0
  lastProbe = 0
  message = '等待连接'
  paused = false
  localMcp = false
  readonly manual = new ManualDesk(this)
  get manualUnavailable() {
    return !!(this.config.pause || this.paused || this.checking || this.inspecting || !this.config.approved)
  }
  dsh: DshCatalog = { models: [], status: '正在检测' }
  private cli?: ReturnType<typeof dshCli>
  private detectDsh = (root?: string) => {
    this.cli = dshCli(root)
    this.dsh = dshCatalog(this.cli)
  }
  private get dshEnabled() {
    return !!this.config.dshDefault && this.dsh.models.includes(this.config.dshDefault)
  }
  tenderProjects: { id: string; name: string }[] = []
  dailyGoals: DeviceDailyGoal[] = []
  private get tenderAccess() {
    const access = this.config.tenderAccess
    return access?.projects.length && this.dsh.models.includes(access.model) ? access : undefined
  }
  setTenderAccess(access: Settings['tenderAccess']) {
    this.config.tenderAccess = access
    for (const job of this.state.jobs) {
      const { order } = job
      if (order.task.kind === 'tender_research' && !externalTender(order.task) && (!access?.projects.includes(order.project.id) ||
        (order.task.dshModel && access.model !== order.task.dshModel))) this.stop(order.id)
    }
  }
  busy = false
  private checking?: AbortController
  private inspecting?: AbortController
  private profileReceipt?: ProfileReceipt
  private profileStatus = ''
  private active = new Map<string, AbortController>()
  private queueFile: string
  private versions: string
  constructor(
    public folder: string,
    public config: Settings,
    public version: string,
    private persist: () => void,
    private switchVersion: (version: string) => void,
    private bundle?: WindowsBundle,
  ) {
    mkdirSync(folder, { recursive: true, mode: 0o700 })
    this.queueFile = join(folder, 'queue.json')
    this.versions = join(folder, 'versions')
    this.state = read<Queue>(this.queueFile, { jobs: [], outbox: [], logs: [] })
    this.manual.recover()
    if (this.state.checking && this.state.diagnostic) {
      this.state.diagnostic.error = 'interrupted'
      this.state.checking = false
      this.save()
    }
    for (const job of this.state.jobs)
      if (job.state === 'started') {
        if (job.order.write) job.stats.uncertain = 1
        this.push(job, 'waiting', '客户端意外中断，请核对上次结果')
      }
  }
  save() {
    atomic(this.queueFile, this.state)
  }
  get deliveryOnly() {
    return this.state.deliveryOnly ?? !!this.bundle
  }
  private isDelivery(job: Job) {
    return externalTender(job.order.task) || (this.deliveryOnly && job.order.task.kind !== 'tender_research') ||
      job.deliveryOnly || job.order.attempts.at(-1)?.deliveryOnly
  }
  private deliver(job: Job) {
    try {
      job.workspace = prepareWorkspace(this.folder, this.config.workspaceParent, job.order, this.config.workspaceDirect)
      const project = dshProjectFolder(this.folder, job.order, job.workspace)
      const item = saveDelivery(job.order, job.workspace, project, this.version)
      const inbox = this.state.inbox ??= []
      if (!inbox.some(entry => entry.workspace.attemptId === item.workspace.attemptId)) inbox.unshift(item)
    } catch {
      this.push(job, 'failed', '任务资料保存失败，请检查客户端运行目录和磁盘权限')
      return
    }
    this.push(job, 'waiting', externalTender(job.order.task) ? '已送达客户端，等待外部 Agent 领取' : '已送达客户端，待手动交给 Agent。未自动执行。')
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
    if (!res.ok) {
      const body = await res.json().catch(()=>null)
      const message=typeof body?.error==='string' && body.error || '中台返回 ' + res.status
      throw Object.assign(Error(message),{status:res.status,rejected:res.status===400,proofRejected:res.status===400 && body?.code==='PROOF_REJECTED'})
    }
    return res.json()
  }
  async connect(url: string) {
    if (this.state.jobs.length || this.state.outbox.length || this.state.receiptReview?.length) throw Error('请先完成队列回传')
    if (this.config.approved) throw Error('已授权的设备不能直接更换中台')
    const next = origin(url.trim())
    if (next !== this.config.url) {
      delete this.config.dshDefault
      delete this.config.tenderAccess
      this.tenderProjects = []
    }
    this.config.url = next
    this.dailyGoals = []
    this.config.approved = false
    this.config.pair = undefined
    this.config.pair = await this.request('pair', { name: hostname(), os })
    this.persist()
    this.message = '请在中台「设备」核对短码'
  }
  async ensure(version: string) {
    if (!versionPattern.test(version)) throw Error('组件版本不合法')
    if (this.bundle && version === this.bundle.version) return this.bundle.verify()
    if (version.endsWith('-wintest')) throw Error('请在执行电脑安装对应 Windows 测试包')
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
    const a=o.attempts.at(-1)!
    if(o.protocol===2 && o.task.kind==='tender_research' && !externalTender(o.task) && a.manual) {
      const summary=message.slice(0,500)
      const event=taskEvent.parse({id:o.id,attempt:a.id,owner:a.manual.owner,seq:job.seq+1,
        event:status==='running'?(data?.tender?{type:'notice',packet:data.tender,message:summary}:
          {type:'progress',message:summary}):{type:'end',message:summary,cause:status==='done'?'finish':
            status==='paused'?'pause':status==='stopped'?'stop':'failure'}})
      job.seq++
      this.state.outbox.push(event)
    } else this.state.outbox.push({
      id: o.id,
      attempt: o.attempts.at(-1)!.id,
      seq: ++job.seq,
      step: job.step,
      message: message.slice(0, 500),
      status,
      stats: { ...job.stats },
      leads: [],
      tender: data?.tender,
    })
    if (status !== 'running') job.state = 'terminal'
    if (job.workspace) {
      try {
        writeProgress(job.workspace, o, status, job.step, job.stats)
      } catch {
        // 目录不可用时仍须把原始站点回执送回中台，避免重复执行。
        this.log('本机进度文件未更新，请检查任务目录')
      }
    }
    this.log(o.task.name + ' · ' + message)
  }
  private receiptFlight?:Promise<string>
  private receiptProblem=''
  private uploadTimer?:ReturnType<typeof setInterval>
  startUploads() {
    if(this.uploadTimer)return
    this.uploadTimer=setInterval(()=>this.uploadReceipts(),3500)
    this.uploadTimer.unref()
    this.uploadReceipts()
  }
  private uploadReceipts(){
    if(!this.config.pair || !this.config.approved)return
    void this.manual.timings.flush().catch(()=>this.log('计时待补传'))
    void this.manual.evidence.flush().catch(()=>this.log('异常证据待补传'))
    if(!this.receiptFlight)void this.flush().then(
      problem=>{this.receiptProblem=problem},
      ()=>{this.receiptProblem='上传中断，等待补传'})
  }
  flush() {
    return this.receiptFlight??=this.flushQueue().finally(()=>{this.receiptFlight=undefined})
  }
  private async flushQueue() {
    // 同一批次严格按序，失败只保留该批次未确认的后缀。新到的事件留在下一次快照。
    const groups = new Map<string,Queue['outbox']>()
    for (const event of this.state.outbox) {
      // proof 只能由 ManualDesk 按验收结果处理，不能走通用队列的成功删除路径。
      if('event' in event && (event.event.type==='proof' || !this.state.jobs.some(j=>j.order.attempts.at(-1)?.id===event.attempt))) continue
      const events = groups.get(event.attempt) || []
      events.push(event)
      groups.set(event.attempt, events)
    }
    const failures: string[] = []
    await Promise.all(Array.from(groups.values(), async events => {
      for (const event of events) {
        try {
          if ('event' in event) await this.request('device/task/report',event)
          else if ('owner' in event) {
            const ack = await this.request('device/manual/report', event)
            this.manual.reconcile(event, ack.phase, ack.status, ack.nextAttempt, ack.tenderStats)
          } else await this.request('device/report', event)
        } catch (error) {
          failures.push((error as Error).message)
          break
        }
        const index = this.state.outbox.indexOf(event)
        if (index >= 0) this.state.outbox.splice(index, 1)
        if ('event' in event?event.event.type==='end':event.status !== 'running')
          this.state.jobs = this.state.jobs.filter((j) => j.order.attempts.at(-1)!.id !== event.attempt)
        this.save()
      }
    }))
    const problem=await this.manual.flush()
    return failures[0] || problem
  }
  stop(id?: string, action = 'stop') {
    this.manual.stop(id, action)
    if (!id) {
      this.checking?.abort()
      this.inspecting?.abort()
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
    if (this.isDelivery(job)) return
    const order = job.order
    const ctrl = new AbortController()
    this.active.set(order.id, ctrl)
    job.state = 'started'
    this.save()
    const timer = setTimeout(() => ctrl.abort('expired'), Math.max(0, order.deadline - Date.now()))
    try {
      if(order.protocol!==2||order.task.kind!=='tender_research'||externalTender(order.task)||!order.attempts.at(-1)?.manual)
        throw Error('该执行单需要通过 2.0 工具领取')
      {
        const access = this.tenderAccess
        if (!access?.projects.includes(order.project.id) || order.project.id !== order.task.projectId ||
          order.write || order.offline || order.task.mode !== 'dsh' || order.component !== this.version ||
          order.attempts.at(-1)?.model!==access.model)
          throw Error('请核对本机的客户项目授权、研判模型和版本')
        order.task.dshModel = access.model
      }
      const monitor=this.manual.tenderMonitor(order,ctrl.signal)
      const scripts = checkPack(this.versions, order.component, this.bundle)
      if (order.task.workDir && !order.workDir) throw Error('执行单缺少运行目录，请重新下发')
      const workspace = order.workDir
        ? prepareWorkspace(this.folder, this.config.workspaceParent, order, this.config.workspaceDirect)
        : undefined
      job.workspace = workspace
      let auto
      if (order.task.mode === 'dsh' && order.task.dshModel) {
        if (!workspace) throw Error('DSH 执行单缺少运行目录，请重新下发')
        this.push(job, 'running', '正在核对 DSH 模型并创建项目对话 · ' + order.task.dshModel)
        const enabled = () => !!this.tenderAccess?.projects.includes(order.project.id) &&
          this.tenderAccess.model === order.task.dshModel
        const projectDir=dshProjectFolder(this.folder,order,workspace)
        auto = await monitor('tender.setup','dispatch',()=>dshDecide(order, ctrl.signal, this.cli, enabled, {
          projectDir,runDir: workspace.runDir, scripts,
        }))
        job.dshTitle = auto.title
        this.log('DSH 已新建对话 · ' + auto.title)
      }
      ctrl.signal.throwIfAborted()
      {
        if (!auto) throw Error('未配置招投标研判模型')
        job.stats = await researchNotices(order, auto, ctrl.signal, p => this.push(job, 'running', p.message, p),fetch,monitor)
        ctrl.signal.throwIfAborted()
        job.step = 3
        this.push(job, 'done', '已研判 ' + (job.stats.read || 0) + ' 份公告，结果已回传')
        return
      }
    } catch (e) {
      const reason = ctrl.signal.reason
      this.push(
        job,
        reason === 'pause' ? 'paused' : reason === 'stop' ? 'stopped' : order.task.kind === 'tender_research' ? 'failed' : 'waiting',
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
    this.manual.expire()
    const now = Date.now()
    for (const j of this.state.jobs) {
      if (j.state !== 'queued') continue
      if (now >= j.order.deadline) {
        this.push(j, 'stopped', '超出授权时间')
        continue
      }
      if (this.config.pause || this.paused) continue
      if (this.isDelivery(j)) {
        if (j.order.offline || now - this.lastSeen < 30000) this.deliver(j)
        continue
      }
      if (!j.scripts || j.order.start > now) continue
      if (!j.order.offline && now - this.lastSeen >= 30000) continue
      void this.execute(j)
    }
  }
  buddyStatus() {
    if (!this.config.workbuddy) return '未接入'
    if (!this.localMcp) return '本机 MCP 未启动'
    return '已接入 · 通用任务工具'
  }
  private async diagnose(check: DiagnosticRequest, isPublic: boolean) {
    const ctrl = new AbortController()
    this.checking = ctrl
    const receipt: DiagnosticReceipt = { id: check.id, passed: 0 }
    this.state.diagnostic = receipt
    this.state.checking = true
    const timer = setTimeout(() => ctrl.abort(), Math.min(90000, check.remaining))
    try {
      this.save()
      if (
        check.version !== this.version ||
        check.remaining <= 0 ||
        !Object.hasOwn(diagnosticNames, check.kind) ||
        (check.kind === 'account' && (isPublic || !check.expected || !check.platform))
      ) {
        receipt.error = 'changed'
      } else if (this.config.pause || this.paused || this.state.jobs.length) {
        receipt.error = 'interrupted'
      } else {
        const pinned = check.kind === 'account' && check.platform === '诚猎通' && check.profile && check.expected
          ? localIdentity(this.config, { platform:check.platform, deviceId:this.config.pair?.id, profile:check.profile, account:check.expected })
          : undefined
        receipt.error = await runDiagnostic(
          pinned ? { ...check, expected:pinned } : check,
          this.folder,
          this.config.ego,
          ctrl.signal,
          async () => {
            this.lastProbe = Date.now()
            this.env = await probe(this.folder, this.config, this.detectDsh, this.deliveryOnly)
            return this.env.profiles
          },
          (passed) => {
            if (passed < diagnosticSteps[check.kind].length) {
              receipt.passed = passed
              this.save()
            }
          },
          this.bundle,
        )
        if (ctrl.signal.aborted) receipt.error = 'interrupted'
        if (!receipt.error) receipt.passed = diagnosticSteps[check.kind].length
      }
    } catch {
      receipt.error = 'interrupted'
    } finally {
      clearTimeout(timer)
      this.state.checking = false
      this.checking = undefined
      this.log('设备诊断 · ' + (receipt.error || '通过'))
    }
  }
  forgetProfile(profile: string) {
    if (this.inspecting || this.checking || this.state.jobs.length || this.manual.busy) throw Error('设备忙，请在空闲时解除绑定')
    const link = links(this.config).find(row => row.profile === profile)
    if (!link) throw Error('此 Profile 尚未绑定')
    this.config.liepin = this.config.liepin!.filter(row => row !== link)
    this.persist()
    this.profileStatus = '已解除本机绑定，原执行单不能继续使用该绑定'
  }
  async inspect(profile: string, permit?: Permit) {
    if (this.checking || this.inspecting || this.state.jobs.length || this.manual.busy || !this.config.approved ||
        !this.config.pair || this.config.pause || this.paused || (!permit && this.busy))
      throw Error('请在本机空闲且已连接时核验')
    const request = permit ? checkPermit(permit, origin(this.config.url)) : undefined
    const id = request?.id || crypto.randomUUID()
    if (request) {
      if (request.deviceId !== this.config.pair.id || request.version !== this.version ||
          request.profile !== profile || request.issued <= (this.config.lastProfileCheck ?? 0)) {
        this.profileReceipt = { id, error: 'expired' }
        return
      }
      this.config.lastProfileCheck = request.issued
      this.persist()
    }
    const ctrl = new AbortController()
    this.inspecting = ctrl
    this.profileStatus = '核验中 · ' + profile
    try {
      this.env = await probe(this.folder, this.config, this.detectDsh, this.deliveryOnly)
      this.lastProbe = Date.now()
      let result: ProfileReceipt
      if (ctrl.signal.aborted || !this.env.profiles.includes(profile) ||
          (request && (this.env.profileNames?.[profile] || '') !== request.name)) result = {id, error:'profile'}
      else if (request?.op === 'beacon.xhs.session.v1')
        result = await checkXhsSession(this.folder,this.config.ego,this.version,profile,request.name,id,ctrl.signal,this.bundle)
      else result = await inspectProfile(this.folder, this.config, this.version, profile, id, ctrl.signal, this.env.profileNames?.[profile] || '', this.bundle)
      this.persist()
      if (request) this.profileReceipt = result
      if (request?.op === 'beacon.xhs.session.v1') {
        this.profileStatus = result.loggedIn ? '小红书登录已核对，未绑定' : '未确认小红书登录状态'
        this.log(this.profileStatus)
        return
      }
      const reasons = {
        login:'请先在该 Profile 登录猎聘或完成页面验证', identity:'无法唯一确认猎聘登录身份',
        changed:'账号已变化，原绑定已停用', duplicate:'该账号已绑定本机其他 Profile',
        menu:'未找到岗位菜单', incomplete:'岗位列表未读全', close:'未确认关闭核验空间',
        browser:'请检查 Ego 和猎聘页面', profile:'Profile 已变化，请重新检测', busy:'设备忙', expired:'授权已过期',
      }
      this.profileStatus = profile + ' · ' + (result.error ? reasons[result.error] : '已核验 ' + result.titles!.length + ' 个岗位')
      this.log('猎聘绑定 · ' + this.profileStatus)
    } catch {
      this.profileStatus = '核验未完成，请检查本机设置'
      if (request) this.profileReceipt = { id, error: 'browser' }
    } finally {
      this.inspecting = undefined
    }
  }
  async cycle() {
    if (this.busy) return
    this.busy = true
    try {
      if (!this.config.pair) {
        if (Date.now() - this.lastProbe > 60000) {
          this.lastProbe = Date.now()
          Object.assign(this.env.env, await desktopEnvironment(this.detectDsh))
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
      const recheck=this.state.inbox?.some(i=>['抖音','小红书'].includes(i.platform) &&
        (ongoing(i) || !i.manual && i.start<=Date.now() && i.deadline>Date.now()) &&
        (this.env.profileProbe!=='ok' || !this.env.profiles.includes(i.profile)))
      if (!this.checking && !this.inspecting && Date.now() - this.lastProbe > (recheck?3500:60000)) {
        this.lastProbe = Date.now()
        const next=await probe(this.folder, this.config, this.detectDsh, this.deliveryOnly)
        if(next.profileProbe!==this.env.profileProbe && this.manual.active.length)
          this.log('EGO Profile 探测 · '+next.profileProbe+' · '+next.profiles.length+' 个')
        this.env = next
      }
      this.env.env['本地 MCP'] = this.localMcp ? '已就绪' : '未启动'
      this.env.env['WorkBuddy 接单'] = this.buddyStatus()
      if (this.cli) this.env.env['DSH 命令行'] = '已找到'
      this.env.env['DSH 自动调用'] = this.deliveryOnly ? '仅收单，未调用' : this.dshEnabled ? '已启用' : this.config.dshDefault ? '默认模型不可用' : '未开启'
      this.env.env['招投标研判'] = this.tenderAccess ? '已授权 ' + this.tenderAccess.projects.length + ' 个项目' :
        this.config.tenderAccess ? '模型不可用' : '未开启'
      // 桌面及命令行均有独立上传定时器。单次调用也不等待回执，不占用心跳周期。
      if(!this.uploadTimer)this.uploadReceipts()
      const known = this.state.jobs.map((j) => j.order.attempts.at(-1)!.id)
      known.push(...this.manual.active.map(item => item.workspace.attemptId))
      const sentReceipt = this.profileReceipt
      const pollStarted=Date.now()
      const result = await this.request('device/poll', {
        name: hostname(),
        os,
        version: this.version,
        component: this.version,
        windowsTest: !!this.bundle,
        runbookSchema: 2,
        taskProtocol: 2,
        ...this.env,
        profileAgeMs:this.env.sampledAt===undefined?undefined:Math.max(0,Math.floor(performance.now()-this.env.sampledAt)),
        liepinProfiles: publishedLinks(this.config),
        profileBusy: !!this.inspecting,
        profileReceipt: sentReceipt,
        workbuddy: this.config.workbuddy && this.localMcp ? 'desktop' : undefined,
        known,
        canWorkspace: true,
        canDeliver: true,
        folderAgent: true,
        dshAgent: true,
        canCollectTenders: true,
        canReportTenders: true,
        canReportUnlimitedTenders: true,
        canReportTenderStages: true,
        acceptTenders: this.deliveryOnly && !this.inspecting && !this.checking && !this.config.pause,
        tenderAccess: this.tenderAccess,
        dshModels: !this.deliveryOnly && this.dshEnabled ? this.dsh.models : undefined,
        dshDefault: !this.deliveryOnly && this.dshEnabled ? this.config.dshDefault : undefined,
        canCheckXhs: true,
        canDiagnose: !!this.bundle || existsSync(join(this.versions, this.version, 'manifest.json')),
        diagnosticReady: !this.inspecting && !this.config.pause && !known.length && !this.checking && !this.manual.busy,
        diagnosticReceipt: this.state.diagnostic,
        accept: !this.inspecting && !this.checking && !this.config.pause && (this.env.profiles.length > 0 || !!this.tenderAccess),
      })
      this.tenderProjects = result.tenderProjects || []
      this.dailyGoals = Array.isArray(result.dailyGoals) ? result.dailyGoals : []
      if (typeof result.deliveryOnly === 'boolean' && result.deliveryOnly !== this.state.deliveryOnly) {
        this.state.deliveryOnly = result.deliveryOnly
        this.lastProbe = 0
        this.save()
      }
      if (sentReceipt === this.profileReceipt) this.profileReceipt = undefined
      this.lastSeen = Date.now()
      this.manual.sync(result.delivered, result.continuations, result.clearedDeliveries,result.upgraded,pollStarted)
      this.name = result.name
      this.paused = result.paused
      this.message =
        this.paused || this.config.pause ? '暂停接单' : this.receiptProblem ? '部分回执待传 · ' + this.receiptProblem :
          result.diagnostic ? '正在进行只读诊断' : '中台已连接'
      if (
        this.checking &&
        (this.state.diagnostic?.id !== result.diagnostic?.id || this.config.pause || this.paused)
      )
        this.checking.abort()
      if (this.inspecting && (this.config.pause || this.paused)) this.inspecting.abort()
      if (result.profilePermit && !this.inspecting && !result.diagnostic && !result.order) {
        const request = checkPermit(result.profilePermit, origin(this.config.url))
        void this.inspect(request.profile, result.profilePermit).catch(() => { this.profileStatus = '设备忙，暂时不能核验' })
      }
      if (result.diagnostic && !this.inspecting && !this.checking && result.diagnostic.id !== this.state.diagnostic?.id) {
        void this.diagnose(result.diagnostic, result.publicDebug !== false).catch(() => {
          this.message = '诊断结果无法保存'
        })
      }
      if (!result.diagnostic && !this.checking && this.state.diagnostic) {
        delete this.state.diagnostic
        this.save()
      }
      if (result.order) {
        const o: Order = result.order
        const deliveryOnly = externalTender(o.task) || (this.deliveryOnly && o.task.kind !== 'tender_research') || !!o.attempts.at(-1)?.deliveryOnly
        const job: Job = {
          order: o,
          deliveryOnly,
          state: 'queued',
          step: 0,
          stats: deliveryOnly ? {} : { ...o.stats },
          seq: o.attempts.at(-1)!.receipts?.length??o.attempts.at(-1)!.logs.length,
          message: deliveryOnly ? '正在接收任务资料' : '正在准备组件',
        }
        this.state.jobs.push(job)
        this.save()
        if (job.seq) {
          if (o.write) job.stats.uncertain = 1
          this.push(job, 'waiting', '上次执行记录缺失，请核对结果')
        } else if (!deliveryOnly) {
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
        if (job.state === 'queued' && !this.isDelivery(job) && !job.scripts) job.scripts = await this.ensure(job.order.component)
      if (!this.bundle && !this.inspecting && !this.checking && !this.manual.busy && !this.state.jobs.length && !this.state.outbox.length && result.version && result.version !== this.version) {
        await this.ensure(result.version)
        this.switchVersion(result.version)
      }
    } catch (e) {
      const error = (e as Error).message
      if (error.includes('申请已失效') || error.includes('设备尚未授权')) {
        this.dailyGoals = []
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
    const day = dayKey(Date.now())
    const dailyGoals = approved ? this.dailyGoals.filter(g => g.day === day) : []
    const dailySummary = { day, count: dailyGoals.length, metCount: 0, totalTarget: 0, totalCompleted: 0 }
    for (const g of dailyGoals) {
      dailySummary.metCount += Number(g.met)
      dailySummary.totalTarget += g.target
      dailySummary.totalCompleted += g.completed
    }
    return {
      url,
      dailyGoals,
      dailySummary,
      name: this.name,
      code: approved ? undefined : pair?.code,
      approved,
      workbuddy: !!this.config.workbuddy,
      windowsTest: !!this.bundle,
      deliveryOnly: this.deliveryOnly,
      inbox: (this.state.inbox || []).map(item => ({ ...item, available: this.manual.available(item) })),
      dsh: this.dsh,
      dshDefault: this.config.dshDefault,
      tenderProjects: this.tenderProjects,
      tenderAccess: this.config.tenderAccess,
      localLinks: links(this.config).map(({profile, identity, checkedAt, jobs, status}) =>
        ({profile, display:identity.split(':')[1], checkedAt, jobs, status})),
      profileBusy: !!this.inspecting,
      profileStatus: this.profileStatus,
      workspaceRoot: workspaceRoot(this.folder, this.config.workspaceParent, this.config.workspaceDirect),
      defaultWorkspaceRoot: workspaceRoot(this.folder),
      buddyStatus: this.buddyStatus(),
      ego,
      pause,
      startup,
      model: { ...model, key: undefined, keySet: !!model.key },
      env: this.env,
      logs: this.state.logs,
      paused: this.paused,
      lastSeen: this.lastSeen,
      version: this.version,
      message: this.message,
      pending: this.state.outbox.length+(this.state.receiptReview?.length??0),
      jobs: this.state.jobs.map((j) => ({
        name: j.order.task.name,
        mode: j.order.task.mode,
        dshModel: j.order.task.dshModel,
        dshTitle: j.dshTitle,
        workspace: j.workspace,
        project: j.order.project.name,
        step: j.message,
        status: j.state,
      })),
    }
  }
}
