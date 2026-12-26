import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { join, relative } from 'node:path'
import { z } from 'zod'
import { manualEvent, type ManualEvent } from '../../packages/core/domain.ts'
import { agentTenders, reportedSources, type AgentTenders } from '../../packages/core/tender-task.ts'
import { agentNames, manualLabels, orderGoal, templates, type AgentName, type ManualPhase, type Order, type Status } from '../../packages/core/model.ts'
import { ActionFailure, createTool, digest, type Result } from '../../packages/runtime/ego.ts'
import { run, type Progress } from '../../packages/runtime/run.ts'
import type { Agent } from './agent.ts'
import { deliveryDirectory, manualFiles, saveDelivery, type Delivery } from './delivery.ts'
import { prepareRun } from './workspace.ts'
import { saveText } from './handbook.ts'
import { localIdentity } from './liepin.ts'
import { atomic, read } from './updates.ts'

export type ManualRecord = {
  owner: string; phase: ManualPhase; seq: number; step: number; stats: Record<string, number>
  message: string; updated: number; reportNo: number; lastReport?: string
  agent?: AgentName; base?: number; orderStatus?: Status
}
type Bound = Delivery & { manual: ManualRecord }
export function ongoing(item: Delivery): item is Bound {
  return !!item.manual && ['claimed', 'running', 'blocked', 'ready'].includes(item.manual.phase)
}
const target = z.object({ orderId: z.string().min(1), attemptId: z.string().min(1).optional() })
const context = z.object({ session: z.string().min(1).max(200), cwd: z.string().min(1), agent: z.enum(agentNames).default('DSH'),
  tenderTask: z.strictObject({ projectId: z.string().min(1), taskId: z.string().min(1) }).optional() })
const submit = target.extend({
  reportNo: z.int().positive(), phase: z.enum(['running', 'blocked', 'failed', 'finished', 'stopped', 'done']),
  message: manualEvent.shape.message, added: z.int().nonnegative().optional(),
  tenders: agentTenders.optional(), blocked: z.boolean().optional(),
}).strict()
const move = target.extend({ id: z.string(), op: z.string(), answer: z.record(z.string(), z.unknown()).optional() })
const binding = (item: Delivery, owner: string) => ({ id: item.workspace.orderId, attempt: item.workspace.attemptId, owner })

// 每次只暴露流程已经选定的一个动作，参数来自执行单和前一步回读。DSH 不能注入脚本或改写目标。
class Stepper {
  ctrl = new AbortController()
  started = false
  next?: { id: string; op: string; args: unknown }
  last?: { op: string; result: Result }
  private release?: (answer: Result) => void
  private notify?: () => void
  constructor(public order: Order, public scripts: string) {}
  async ask(op: string, args: unknown) {
    const { signal } = this.ctrl
    signal.throwIfAborted()
    this.next = { id: randomUUID(), op, args }
    return new Promise<Result>((resolve, reject) => {
      const abort = () => { this.next = this.release = undefined; reject(signal.reason) }
      signal.addEventListener('abort', abort, { once: true })
      this.release = answer => {
        signal.removeEventListener('abort', abort)
        this.next = this.release = undefined
        resolve(answer)
      }
      this.wake()
    })
  }
  advance(request: z.infer<typeof move>) {
    if (!this.next || this.next.id !== request.id || this.next.op !== request.op || !this.release)
      throw Error('步骤已变化，请查询最新状态，禁止重复操作')
    if ((request.op === 'decision') !== !!request.answer) throw Error('只有 decision 步骤需要 answer')
    this.last = undefined
    this.release(request.answer || {})
  }
  wake() { this.notify?.() }
  async wait() {
    if (this.next || this.ctrl.signal.aborted) return
    await new Promise<void>(resolve => {
      const timer = setTimeout(() => done(), 8000)
      const done = () => { clearTimeout(timer); this.notify = undefined; resolve() }
      this.notify = done
    })
  }
}

export class ManualDesk {
  private sessions = new Map<string, Stepper>()
  private pending = new Set<string>()
  private delivered?: Set<string>
  makeTool = createTool
  constructor(private agent: Agent) {}
  get active() { return (this.agent.state.inbox || []).filter(ongoing) }
  get busy() { return !!(this.active.length || this.pending.size) }
  sync(ids?: string[], continuations: { previous: string; next: string }[] = [], cleared?: string[]) {
    this.delivered = ids && new Set(ids)
    if (cleared?.length && this.agent.state.inbox?.length) {
      const ids=new Set(cleared)
      const keep=this.agent.state.inbox.filter(item=>!ids.has(item.workspace.orderId) || ongoing(item) ||
        this.agent.state.outbox.some(e=>e.id===item.workspace.orderId))
      if (keep.length !== this.agent.state.inbox.length) {
        this.agent.state.inbox=keep
        this.agent.save()
      }
    }
    const inbox = this.agent.state.inbox || []
    const known = new Set(inbox.map(item => item.workspace.attemptId))
    const offers = new Map(continuations.filter(c => !known.has(c.next)).map(c => [c.previous, c.next]))
    for (const item of inbox) {
      if (item.manual && !ongoing(item)) item.nextAttempt = offers.get(item.workspace.attemptId)
    }
  }
  available(item: Delivery) {
    if (item.manual) return !!item.nextAttempt && !this.agent.state.outbox.some(e => e.attempt === item.workspace.attemptId)
    return this.delivered?.has(item.workspace.attemptId)
  }
  recover() {
    for (const item of this.active) {
      if (item.manual.phase === 'running' || item.manual.phase === 'blocked')
        this.emit(item, 'failed', '客户端中断，已停止执行。请先核对上次操作回执，未自动重做。')
    }
  }
  private publish(item: Bound) {
    const { owner, ...data } = item.manual
    const runbook = item.runbook
    try {
      const dir = deliveryDirectory(item)
      atomic(join(dir, 'progress.json'), { ...item.workspace, mode: data.agent || 'DSH', ...data,
        goal: item.collection ? undefined : item.goal, round: item.round, status: data.phase,
        ...(runbook && { runbook }) })
      if (!ongoing(item)) saveText(dir, 'result.md', [
        '# ' + manualLabels[data.phase], data.message, JSON.stringify(data.stats),
        ...(runbook ? ['操作手册 v' + runbook.version + ' · ' + runbook.sha256] : []),
      ].join('\n\n'))
    } catch { this.agent.log('任务进度文件无法更新，回执已保存在本机队列') }
  }
  reconcile(event: ManualEvent, phase: ManualPhase, status?: Status, nextAttempt?: string, stats?: Record<string, number>) {
    const item = this.agent.state.inbox?.find(x => x.workspace.attemptId === event.attempt)
    if (item?.manual && item.manual.seq === event.seq && phase) {
      item.manual.phase = phase
      item.manual.orderStatus = status
      if (item.collection && stats) item.manual.stats = stats
      item.nextAttempt = nextAttempt
      this.publish(item as Bound)
    }
  }
  private emit(item: Bound, phase: ManualEvent['phase'], message: string, p?: Progress, tenders?: AgentTenders) {
    if (!ongoing(item)) return
    const m = item.manual
    const event = manualEvent.parse({
      ...binding(item, m.owner), phase, seq: m.seq + 1, message, step: p?.step ?? m.step,
      stats: item.collection ? {} : p?.stats ?? m.stats, leads: p?.leads, xhs: p?.xhs, dy: p?.dy, tenders,
      status: phase === 'blocked' || phase === 'ready' ? 'running' : phase === 'finished' ? 'done' : phase,
      readKeys: p?.readKeys, issue: p?.issue, mutual: p?.mutual, recoverable: p?.recoverable,
    })
    Object.assign(m, { phase, message, step: event.step, seq: event.seq, stats: item.collection ? m.stats : event.stats, updated: Date.now() })
    if (!item.collection && item.goal) {
      const completed = event.stats[item.goal.metric] ?? item.goal.completed
      item.goal = { ...item.goal, completed, remaining: Math.max(0, item.goal.target - completed) }
    }
    this.agent.state.outbox.push(event)
    this.agent.save()
    this.publish(item)
    if (!ongoing(item)) {
      const session = this.sessions.get(event.attempt)
      this.sessions.delete(event.attempt)
      session?.ctrl.abort()
      session?.wake()
    }
  }
  stop(id?: string, action = 'stop') {
    for (const item of this.active)
      if (!id || item.workspace.orderId === id)
        this.emit(item, action === 'pause' ? 'paused' : 'stopped', action === 'pause' ? '任务已暂停' : '任务已停止')
  }
  expire() {
    for (const item of this.active)
      if (Date.now() >= item.deadline) this.emit(item, 'stopped', '执行窗口已结束')
  }
  private async execute(item: Bound, session: Stepper) {
    const { order, scripts } = session, { folder, config } = this.agent
    const signal = session.ctrl.signal
    try {
      const tool = await this.makeTool(order, folder, scripts, signal, config.ego, item.workspace, localIdentity(config, order.account))
      const stats = await run({
        order, scripts, folder, workspace: item.workspace, signal, model: { url: '' },
        decide: (goal, input) => session.ask('decision', { goal, input }),
        beforeAction: async (op, args) => { await session.ask(op, args) },
        tool: async (op, args) => {
          if (op !== 'end') signal.throwIfAborted()
          const result = await tool(op, args)
          if (op !== 'end') session.last = { op, result }
          return result
        },
        progress: async p => {
          this.emit(item, 'running', p.message, p)
          this.agent.recordContact(order, item.workspace, p)
        },
      })
      signal.throwIfAborted()
      this.emit(item, 'ready', '操作已核验，等待提交本轮报告', {
        stats, step: templates[order.task.kind].steps.length - 1, message: '',
      })
    } catch (e) {
      if (!signal.aborted) {
        session.ctrl.abort()
        const recoverable = item.manual.agent === 'DSH' && !item.manual.stats.uncertain &&
          e instanceof ActionFailure && ['profilesUnavailable','authorsUnavailable','NETWORK_ERROR','networkError',
            'scrollRegionChanged','scrollMoveFailed','browserDisconnected','pageClosed','noteReadInterrupted'].includes(e.code)
        this.emit(item, 'failed', ((e as Error).message || '操作未完成，请核对最后回执').slice(0,580),
          recoverable ? { step:item.manual.step, stats:item.manual.stats, message:'', recoverable:true } : undefined)
      }
    } finally { session.wake() }
  }
  private async claim(item: Delivery, owner: string, agent: AgentName, attemptId: string) {
    const continuation = attemptId !== item.workspace.attemptId
    if (this.pending.has(attemptId)) throw Error('正在领取')
    if (this.agent.manualUnavailable || !this.agent.deliveryOnly) throw Error('请检查设备暂停状态和手动领取模式')
    if (continuation) {
      if (!item.manual || ongoing(item) || !this.available(item) || item.nextAttempt !== attemptId)
        throw Error('请查询最新待续领轮次')
    } else if (item.manual && (!ongoing(item) || item.manual.owner !== owner)) throw Error('任务已领取或结束')
    manualFiles(item)
    this.pending.add(attemptId)
    try {
      if (this.agent.state.outbox.some(event => event.attempt === attemptId && !('owner' in event)))
        await this.agent.cycle()
      const workspace = continuation && prepareRun(item.workspace, attemptId)
      const order: Order = await this.agent.request('device/manual/claim', { ...binding(item, owner), attempt: attemptId, agent })
      const a = order.attempts.at(-1)!
      if (a.id !== attemptId || order.id !== item.workspace.orderId || a.manual?.owner !== owner) throw Error('领取批次不匹配')
      if (workspace) {
        const next = saveDelivery(order, workspace, item.projectDir, this.agent.version)
        delete item.nextAttempt
        this.agent.state.inbox!.unshift(next)
        item = next
      }
      if (item.collection) delete item.goal
      else if (!item.manual || !item.goal) item.goal = orderGoal(order)
      item.round = a.manual.number
      item.manual ??= { owner, phase: item.collection ? 'running' : 'claimed', message: order.message, updated: a.manual.claimed,
        agent, base: a.manual.base ?? item.goal?.completed ?? 0, reportNo: 0, seq: a.logs.length, step: order.step, stats: { ...order.stats } }
      this.agent.save()
      this.publish(item as Bound)
      if (!item.collection && !this.sessions.has(attemptId) && item.manual.phase === 'claimed') {
        try {
          const scripts = await this.agent.ensure(order.component)
          localIdentity(this.agent.config, order.account)
          if (ongoing(item)) this.sessions.set(attemptId, new Stepper(order, scripts))
        } catch (e) {
          this.emit(item as Bound, 'failed', (e as Error).message)
        }
      }
      return item
    } finally { this.pending.delete(attemptId) }
  }
  private async advance(item: Bound, input: unknown) {
    const request = move.parse(input)
    const m = item.manual
    if (item.collection) {
      // 旧接入指令仍可调用 start。领取已开始执行，不额外产生步骤和报告。
      if (request.id !== 'start' || request.op !== 'start' || request.answer || !ongoing(item))
        throw Error('请用进度与完成工具回传')
      const { control } = await this.agent.request('device/manual/status', binding(item, m.owner))
      if (control || Date.now() >= item.deadline) { this.stop(item.workspace.orderId, control); return }
      if (this.agent.manualUnavailable) throw Error('设备暂停或正在核验')
      if (m.phase === 'claimed') this.emit(item, 'running', (m.agent || 'Agent') + ' 开始采集')
      return
    }
    const session = this.sessions.get(item.workspace.attemptId)
    if (!session || session.ctrl.signal.aborted || !ongoing(item)) throw Error('当前无法继续，请核对回执后汇报失败或停止')
    if (this.agent.manualUnavailable) throw Error('设备暂停或正在核验')
    manualFiles(item)
    const { control } = await this.agent.request('device/manual/status', binding(item, m.owner))
    if (control || Date.now() >= item.deadline) { this.stop(item.workspace.orderId, control); return }
    if (this.agent.manualUnavailable || session.ctrl.signal.aborted) throw Error('操作已停止')
    if (!session.started && request.id === 'start' && request.op === 'start') {
      session.started = true
      this.emit(item, 'running', (m.agent || 'DSH') + ' 开始执行')
      void this.execute(item, session)
    } else {
      session.advance(request)
      if (m.phase === 'blocked') this.emit(item, 'running', '继续执行本轮')
    }
    await session.wait()
  }
  private report(item: Bound, input: unknown) {
    const r = submit.parse(input), m = item.manual
    const key = digest(JSON.stringify(r))
    if (r.reportNo === m.reportNo && m.lastReport === key) return
    if (!ongoing(item) || r.reportNo !== m.reportNo + 1) throw Error('报告序号不正确或已结束，请查询状态')
    const { config } = this.agent
    const keys = ['local-mcp.json', 'manual-mcp.json'].map(file => read(join(this.agent.folder, file), { token: '' }).token)
    const text = r.message + (r.tenders ? JSON.stringify(r.tenders) : '')
    if ([...keys, config.pair?.token, config.model.key].some(k => k && text.includes(k)) ||
        /(?:authorization\s*:\s*bearer|(?:api[_-]?key|password|access_token|cookie)\s*[:=]|data:image\/)/i.test(text))
      throw Error('请移除连接凭据或图片后汇报')
    if (item.collection) {
      const phase = r.phase === 'finished' ? 'done' : r.phase === 'running' && r.blocked ? 'blocked' : r.phase
      if (Date.now() >= item.deadline) throw Error('执行窗口已结束')
      if (r.added !== undefined) throw Error('请提交公告明细，数量由中台统计')
      if (phase === 'done' && !r.tenders) throw Error('请在 tenders 中交回线索，无新增传空数组')
      if (r.tenders && !['running', 'done'].includes(phase)) throw Error('当前状态不能回传公告')
      const scope = item.collection
      scope.sources = reportedSources(scope.sources, r.tenders || [], scope.stage, !!scope.requireParties, scope.stages)
      m.reportNo = r.reportNo
      m.lastReport = key
      this.emit(item, phase, r.message, undefined, r.tenders)
      return
    }
    if (r.tenders || r.blocked !== undefined) throw Error('此任务不接受外部公告报告')
    if (r.phase === 'done' && (m.phase !== 'ready' || m.stats.uncertain)) throw Error('须先完成流程并核对全部回执')
    const runner = this.sessions.get(item.workspace.attemptId)
    if (r.added !== undefined && r.added !== (item.goal?.completed ?? 0) - (m.base ?? 0))
      throw Error('本轮新增与已核验数据不符，请先查询进度')
    if (r.phase === 'finished' && (m.stats.uncertain || (m.phase !== 'ready' && (!runner?.started || !runner.next))))
      throw Error('请先开始本轮，并在当前动作核验后结束')
    if (['failed', 'stopped'].includes(r.phase) && runner?.started && !runner.next && m.phase !== 'ready')
      throw Error('动作尚未返回，请先查询状态或在中台停止')
    if (['running', 'blocked'].includes(r.phase) && (m.phase === 'ready' ||
      !runner?.started || runner.ctrl.signal.aborted)) throw Error('请先声明开始，当前阶段不能修改执行进度')
    m.reportNo = r.reportNo
    m.lastReport = key
    this.emit(item, r.phase === 'finished' && m.phase === 'ready' ? 'done' : r.phase, r.message)
  }
  async call(name: string, data: unknown, source: unknown) {
    const { session, cwd, agent, tenderTask } = context.parse(source)
    const allowed = (item: Delivery) => !tenderTask || (item.collection?.taskId === tenderTask.taskId &&
      item.collection.projectId === tenderTask.projectId)
    const generic = name.startsWith('beacon_task_')
    const start = name === 'beacon_task_start'
    if (tenderTask && (!generic || name === 'beacon_task_ego')) throw Error('此连接仅用于招投标线索回传')
    if (generic) {
      const action = name.slice('beacon_task_'.length)
      if (action !== 'list') target.required().parse(data)
      if (action === 'start') {
        data = { ...target.parse(data), id: 'start', op: 'start' }
        name = 'beacon_manual_ego'
      } else if (['progress', 'finish', 'interrupt'].includes(action)) {
        data = { ...data as object, phase: action === 'progress' ? 'running' : action === 'finish' ? 'finished' : 'failed' }
        name = 'beacon_manual_report'
      } else name = 'beacon_manual_' + action
    }
    if (name === 'beacon_manual_list') {
      await this.agent.cycle()
      if (this.agent.state.outbox.some(event => !('owner' in event) && event.status === 'waiting')) await this.agent.cycle()
      return { connection: this.agent.message, tasks: (this.agent.state.inbox || [])
        .filter(item => allowed(item) && (!item.collection || generic) &&
          (ongoing(item) || (item.guides && item.deadline > Date.now() && this.available(item))))
        .map(item => ({ orderId: item.workspace.orderId, attemptId: item.nextAttempt || item.workspace.attemptId, name: item.name,
          ...(item.collection && { kind: 'tender_research', taskId: item.collection.taskId, projectId: item.collection.projectId }),
          ...(!item.collection && { goal: item.goal, round: (item.round || 1) + (item.nextAttempt ? 1 : 0) }),
          previous: item.nextAttempt ? item.manual?.message : undefined,
          project: item.project, projectDir: item.projectDir, write: item.write, start: item.start, deadline: item.deadline,
          status: item.nextAttempt ? '待续领' : item.manual ? manualLabels[item.manual.phase] : item.start > Date.now() ? '未到时间' : '待领取' })) }
    }
    const { orderId, attemptId } = target.parse(data)
    const owner = digest(tenderTask ? JSON.stringify([agent, session, tenderTask.projectId, tenderTask.taskId, orderId])
      : agent === 'DSH' ? session : agent + ':' + session)
    let row = this.agent.state.inbox?.find(x => x.workspace.orderId === orderId && (!attemptId ||
      x.workspace.attemptId === attemptId || (name === 'beacon_manual_claim' && x.nextAttempt === attemptId)))
    if (!row?.projectDir || !allowed(row)) throw Error('本机没有该单或超出指定任务范围')
    if (row.collection && !generic) throw Error('请用通用 Agent 接入工具领取本单')
    if (row.collection && name === 'beacon_manual_ego' && !start) throw Error('外部收集无需调用 Ego')
    if (!tenderTask && relative(row.projectDir, realpathSync.native(cwd))) throw Error('请在该项目新对话中领取，项目目录 ' + row.projectDir)
    if (!attemptId && ((row.round || 1) > 1 || row.nextAttempt)) throw Error('请先查单并指定最新轮次 attemptId')
    if (name === 'beacon_manual_claim') row = await this.claim(row, owner, agent, attemptId || row.workspace.attemptId)
    if (row.manual?.owner !== owner) throw Error('请在领取本单的项目对话中操作')
    let item = row as Bound
    if (name === 'beacon_manual_report') {
      this.report(item, data)
      if (!ongoing(item) || item.collection) await this.agent.cycle()
    }
    else if (name === 'beacon_manual_ego') await this.advance(item, data)
    else if (name === 'beacon_manual_status' && ongoing(item)) {
      try {
        const { control } = await this.agent.request('device/manual/status', binding(item, owner))
        if (control) this.stop(orderId, control)
      } catch { /* 离线可读本机进度，动作仍逐次向中台核验。 */ }
    } else if (!['beacon_manual_claim', 'beacon_manual_status'].includes(name)) throw Error('未知工具')
    if (name === 'beacon_manual_ego' && (!ongoing(item) || item.collection)) await this.agent.cycle()
    // 只在原 DSH 对话主动推进或查询本单时接续。心跳和查单不领取，不替换正在执行的动作。
    if (!generic && agent === 'DSH' && (name === 'beacon_manual_ego' || name === 'beacon_manual_status') &&
        item.manual.phase === 'failed' && !item.manual.stats.uncertain && item.deadline > Date.now()) {
      // 心跳可能已取走本轮回执快照，此时 cycle 会直接返回。只等原对话这张可恢复的失败回执。
      const recovering = () => this.agent.state.outbox.some(e => e.attempt === item.workspace.attemptId &&
        'owner' in e && e.recoverable && e.owner === owner)
      const until = Math.min(item.deadline, Date.now() + 8000)
      while (this.agent.busy && recovering() && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 100))
      if (this.agent.state.outbox.some(e => e.attempt === item.workspace.attemptId)) await this.agent.cycle()
      if (item.manual.orderStatus === 'recovering' && item.nextAttempt && this.available(item)) {
        const resumed = await this.claim(item, owner, agent, item.nextAttempt)
        item = resumed as Bound
      }
    }
    const m = item.manual, runner = this.sessions.get(item.workspace.attemptId)
    return { orderId, attemptId: item.workspace.attemptId, project: item.project, write: item.write, deadline: item.deadline,
      ...((name === 'beacon_manual_claim' || item.workspace.attemptId !== attemptId && m.phase==='claimed') && manualFiles(item)), phase: m.phase, message: m.message, stats: m.stats,
      ...(!item.collection && { goal: item.goal, round: item.round, added: (item.goal?.completed ?? 0) - (m.base ?? 0),
        step: m.step, last: runner?.last, next: runner && !runner.started ? { id: 'start', op: 'start' } : runner?.next }),
      orderStatus: m.orderStatus, requiresReview: !!m.stats.uncertain,
      updated: m.updated, reportNo: m.reportNo + 1,
      stopped: !ongoing(item) || runner?.ctrl.signal.aborted, pending: this.agent.state.outbox.filter(e => e.attempt === item.workspace.attemptId).length }
  }
  endRound(attemptId: string) {
    const item = this.active.find(row => row.workspace.attemptId === attemptId)
    if (!item) throw Error('本轮已结束')
    const runner = this.sessions.get(attemptId)
    if (runner?.started && !runner.next && item.manual.phase !== 'ready')
      throw Error('动作尚未返回，请等待本次核验或在中台停止')
    const phase = item.manual.phase === 'ready' ? 'done' :
      runner?.started && !item.manual.stats.uncertain ? 'finished' : 'failed'
    this.emit(item, phase, '操作员在客户端结束本轮，保留已核实的进度')
  }
}
