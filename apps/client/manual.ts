import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { join, relative } from 'node:path'
import { z } from 'zod'
import { manualEvent, type ManualEvent } from '../../packages/core/domain.ts'
import { manualLabels, templates, type ManualPhase, type Order } from '../../packages/core/model.ts'
import { createTool, digest, type Result } from '../../packages/runtime/ego.ts'
import { run, type Progress } from '../../packages/runtime/run.ts'
import type { Agent } from './agent.ts'
import { deliveryDirectory, manualFiles, type Delivery } from './delivery.ts'
import { saveText } from './handbook.ts'
import { localIdentity } from './liepin.ts'
import { atomic, read } from './updates.ts'

export type ManualRecord = {
  owner: string; phase: ManualPhase; seq: number; step: number; stats: Record<string, number>
  message: string; updated: number; reportNo: number; lastReport?: string
}
type Bound = Delivery & { manual: ManualRecord }
export function ongoing(item: Delivery): item is Bound {
  return !!item.manual && ['claimed', 'running', 'blocked', 'ready'].includes(item.manual.phase)
}
const target = z.object({ orderId: z.string().min(1), attemptId: z.string().min(1).optional() })
const context = z.object({ session: z.string().min(1).max(200), cwd: z.string().min(1) })
const submit = target.extend({
  reportNo: z.int().positive(), phase: z.enum(['running', 'blocked', 'failed', 'stopped', 'done']),
  message: manualEvent.shape.message,
})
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
  sync(ids?: string[]) { this.delivered = ids && new Set(ids) }
  available(item: Delivery) { return this.delivered?.has(item.workspace.attemptId) }
  recover() {
    for (const item of this.active) {
      if (item.manual.phase === 'running' || item.manual.phase === 'blocked')
        this.emit(item, 'failed', '客户端中断，已停止执行。请先核对上次操作回执，未自动重做。')
    }
  }
  private publish(item: Bound) {
    const { owner, ...data } = item.manual
    try {
      const dir = deliveryDirectory(item)
      atomic(join(dir, 'progress.json'), { ...item.workspace, mode: 'dsh', ...data, status: data.phase })
      if (!ongoing(item)) saveText(dir, 'result.md', [
        '# ' + manualLabels[data.phase], data.message, JSON.stringify(data.stats),
      ].join('\n\n'))
    } catch { this.agent.log('任务进度文件无法更新，回执已保存在本机队列') }
  }
  reconcile(event: ManualEvent, phase: ManualPhase) {
    const item = this.agent.state.inbox?.find(x => x.workspace.attemptId === event.attempt)
    if (item?.manual && item.manual.seq === event.seq && phase && phase !== item.manual.phase) {
      item.manual.phase = phase
      this.publish(item as Bound)
    }
  }
  private emit(item: Bound, phase: ManualEvent['phase'], message: string, p?: Progress) {
    if (!ongoing(item)) return
    const m = item.manual
    const event = manualEvent.parse({
      ...binding(item, m.owner), phase, seq: m.seq + 1, message, step: p?.step ?? m.step,
      stats: p?.stats ?? m.stats, leads: p?.leads, xhs: p?.xhs,
      status: phase === 'blocked' || phase === 'ready' ? 'running' : phase,
    })
    Object.assign(m, { phase, message, step: event.step, seq: event.seq, stats: event.stats, updated: Date.now() })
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
        this.emit(item, action === 'pause' ? 'paused' : 'stopped', action === 'pause' ? 'DSH 任务已暂停' : 'DSH 任务已停止')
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
      this.emit(item, 'ready', '操作已核验，等待 DSH 提交最终文字报告', {
        stats, step: templates[order.task.kind].steps.length - 1, message: '',
      })
    } catch (e) {
      if (!signal.aborted) {
        session.ctrl.abort()
        this.emit(item, 'blocked', (e as Error).message || '操作未完成，请核对最后回执')
      }
    } finally { session.wake() }
  }
  private async claim(item: Delivery, owner: string) {
    const { attemptId } = item.workspace
    if (this.pending.has(attemptId)) throw Error('正在领取')
    if (this.agent.manualUnavailable || !this.agent.deliveryOnly) throw Error('请检查设备暂停状态和手动领取模式')
    if (item.manual && (!ongoing(item) || item.manual.owner !== owner)) throw Error('任务已领取或结束')
    manualFiles(item)
    this.pending.add(attemptId)
    try {
      if (this.agent.state.outbox.some(event => event.attempt === attemptId && !('owner' in event)))
        await this.agent.cycle()
      const order: Order = await this.agent.request('device/manual/claim', binding(item, owner))
      const a = order.attempts.at(-1)!
      if (a.id !== attemptId || order.id !== item.workspace.orderId || a.manual?.owner !== owner) throw Error('领取批次不匹配')
      item.manual ??= { owner, phase: 'claimed', message: order.message, updated: a.manual.claimed,
        reportNo: 0, seq: a.logs.length, step: order.step, stats: order.stats }
      this.agent.save()
      this.publish(item as Bound)
      if (!this.sessions.has(attemptId) && item.manual.phase === 'claimed') {
        try {
          const scripts = await this.agent.ensure(order.component)
          localIdentity(this.agent.config, order.account)
          if (ongoing(item)) this.sessions.set(attemptId, new Stepper(order, scripts))
        } catch (e) {
          this.emit(item as Bound, 'blocked', (e as Error).message)
        }
      }
    } finally { this.pending.delete(attemptId) }
  }
  private async advance(item: Bound, input: unknown) {
    const request = move.parse(input)
    const m = item.manual
    const session = this.sessions.get(item.workspace.attemptId)
    if (!session || session.ctrl.signal.aborted || !ongoing(item)) throw Error('当前无法继续，请核对回执后汇报失败或停止')
    if (this.agent.manualUnavailable) throw Error('设备暂停或正在核验')
    manualFiles(item)
    const { control } = await this.agent.request('device/manual/status', binding(item, m.owner))
    if (control || Date.now() >= item.deadline) { this.stop(item.workspace.orderId, control); return }
    if (this.agent.manualUnavailable || session.ctrl.signal.aborted) throw Error('操作已停止')
    if (!session.started && request.id === 'start' && request.op === 'start') {
      session.started = true
      this.emit(item, 'running', 'DSH 开始执行')
      void this.execute(item, session)
    } else {
      session.advance(request)
      if (m.phase === 'blocked') this.emit(item, 'running', 'DSH 继续执行')
    }
    await session.wait()
  }
  private report(item: Bound, input: unknown) {
    const r = submit.parse(input), m = item.manual
    const key = digest(JSON.stringify(r))
    if (r.reportNo === m.reportNo && m.lastReport === key) return
    if (!ongoing(item) || r.reportNo !== m.reportNo + 1) throw Error('报告序号不正确或已结束，请查询状态')
    if (r.phase === 'done' && (m.phase !== 'ready' || m.stats.uncertain)) throw Error('须先完成流程并核对全部回执')
    const runner = this.sessions.get(item.workspace.attemptId)
    if (['running', 'blocked'].includes(r.phase) && (m.phase === 'ready' ||
      (r.phase === 'running' && (!runner || runner.ctrl.signal.aborted)))) throw Error('当前阶段不能修改执行进度')
    const { config } = this.agent
    const keys = ['local-mcp.json', 'manual-mcp.json'].map(file => read(join(this.agent.folder, file), { token: '' }).token)
    if ([...keys, config.pair?.token, config.model.key].some(key => key && r.message.includes(key)) ||
        /(?:authorization\s*:\s*bearer|(?:api[_-]?key|password|access_token|cookie)\s*[:=])/i.test(r.message))
      throw Error('请移除连接凭据后汇报')
    m.reportNo = r.reportNo
    m.lastReport = key
    this.emit(item, r.phase, r.message)
  }
  async call(name: string, data: unknown, source: unknown) {
    const { session, cwd } = context.parse(source)
    const owner = digest(session)
    if (name === 'beacon_manual_list') {
      await this.agent.cycle()
      if (this.agent.state.outbox.some(event => !('owner' in event) && event.status === 'waiting')) await this.agent.cycle()
      return { connection: this.agent.message, tasks: (this.agent.state.inbox || [])
        .filter(item => ongoing(item) || (!item.manual && item.guides && item.deadline > Date.now() &&
          this.delivered?.has(item.workspace.attemptId)))
        .map(item => ({ orderId: item.workspace.orderId, attemptId: item.workspace.attemptId, name: item.name,
          project: item.project, projectDir: item.projectDir, write: item.write, start: item.start, deadline: item.deadline,
          status: item.manual ? manualLabels[item.manual.phase] : item.start > Date.now() ? '未到时间' : '待领取' })) }
    }
    const { orderId, attemptId } = target.parse(data)
    const row = this.agent.state.inbox?.find(x => x.workspace.orderId === orderId && (!attemptId || x.workspace.attemptId === attemptId))
    if (!row?.projectDir) throw Error('本机没有该单或本单缺少手册')
    if (relative(row.projectDir, realpathSync.native(cwd))) throw Error('请在该项目新对话中领取，项目目录 ' + row.projectDir)
    if (name === 'beacon_manual_claim') await this.claim(row, owner)
    if (row.manual?.owner !== owner) throw Error('请在领取本单的项目对话中操作')
    const item = row as Bound
    if (name === 'beacon_manual_report') this.report(item, data)
    else if (name === 'beacon_manual_ego') await this.advance(item, data)
    else if (name === 'beacon_manual_status' && ongoing(item)) {
      try {
        const { control } = await this.agent.request('device/manual/status', binding(item, owner))
        if (control) this.stop(orderId, control)
      } catch { /* 离线可读本机进度，动作仍逐次向中台核验。 */ }
    } else if (!['beacon_manual_claim', 'beacon_manual_status'].includes(name)) throw Error('未知工具')
    const m = item.manual, runner = this.sessions.get(item.workspace.attemptId)
    return { orderId, attemptId: item.workspace.attemptId, project: item.project, write: item.write, deadline: item.deadline,
      ...(name === 'beacon_manual_claim' && manualFiles(item)), phase: m.phase, message: m.message, stats: m.stats,
      step: m.step, updated: m.updated, reportNo: m.reportNo + 1, last: runner?.last,
      next: runner && !runner.started ? { id: 'start', op: 'start' } : runner?.next,
      stopped: !ongoing(item) || runner?.ctrl.signal.aborted, pending: this.agent.state.outbox.filter(e => e.attempt === item.workspace.attemptId).length }
  }
}
