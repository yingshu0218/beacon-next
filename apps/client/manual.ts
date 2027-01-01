import { ToolTimes, pluginClock } from './tool-times.ts'
import { isMutual, mutualAgent, canRecoverSession, mutualRiskRule, inferredMutualStop } from '../../packages/core/mutual.ts'
import { completeDirectory, isSocialTask, isUnfollow, mutualSkip, profileSampleLifetime } from '../../packages/core/model.ts'
import type { TimingBatch } from '../../packages/core/step-times.ts'
import { evidenceUpload, type EvidenceUpload } from '../../packages/core/platform-evidence.ts'
import { sealEvidence } from './evidence.ts'
import { TimingQueue, UploadQueue } from './timing-queue.ts'
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { realpathSync } from 'node:fs'
import { join, relative } from 'node:path'
import { z } from 'zod'
import type { ManualEvent } from '../../packages/core/domain.ts'
import { monitoredKind, agentNames, handlesOnWork, isDyCommentTask, manualLabels, type AgentName, type ManualPhase, type Order, type Status } from '../../packages/core/model.ts'
import { type TaskEvent, type TaskEventBody, taskEvent, type taskStatus, type WorkQuery } from '../../packages/core/task-protocol.ts'
import { digestKey, proofSchema, requireFact } from '../../packages/core/operations.ts'
import { ActionFailure, createTool, digest } from '../../packages/runtime/ego.ts'
import { OperationJournal } from '../../packages/runtime/operation-journal.ts'
import { actionCatalog, TaskTools } from '../../packages/runtime/task-tools.ts'
import type { Agent } from './agent.ts'
import { deliveryAccount, deliveryDirectory, manualFiles, saveDelivery, taskProject, cleanDelivery, type Delivery } from './delivery.ts'
import { dshProjectFolder, prepareRun } from './workspace.ts'
import { saveText } from './handbook.ts'
import { localIdentity } from './liepin.ts'
import { atomic } from './updates.ts'

type Ack=ReturnType<typeof taskStatus> & {accepted?:string;workQuota?:{noteId:string;confirmed:number;pending:number}}
type Session={order:Order;ctrl:AbortController;tools?:TaskTools;clock?:ToolTimes}
const temporaryControl=(reason:Ack['controlReason'])=>reason==='profileProbeUnavailable' ||
  reason==='heartbeatStale' || reason==='protocolUnavailable'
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
const context = z.object({ clock:pluginClock,mutualOnly:z.literal(true).optional(),session: z.string().min(1).max(200), cwd: z.string().min(1), agent: z.enum(agentNames).default('DSH'),
  tenderTask: z.strictObject({ projectId: z.string().min(1), taskId: z.string().min(1) }).optional() })

const binding = (item: Bound) => ({ id:item.workspace.orderId,attempt:item.workspace.attemptId,owner:item.manual.owner })
function mutualControl(state:Ack,uploading=false){
  const recovering=state.status==='recovering'
  const manual=state.status==='waiting' && !!state.nextAttempt
  const stopped=state.status==='stopped'||state.status==='expired'||state.status==='running' && state.control==='stop'
  const paused=!stopped && (recovering || manual || state.status==='paused' || state.control==='pause' || uploading)
  return {paused,stopped,recovering,...(paused && {control:'pause',allowed:[]}),
    ...(state.status==='done' && {completed:true,control:undefined,allowed:[]}),
    ...(manual && {manualContinuation:true,advice:'本轮结束，等待明确安排后人工续领，不自动领取。'}),
    ...(recovering && {advice:'保持冻结，仅在原会话查询状态，禁止重放动作。'})}
}
export class ManualDesk {
  private sessions=new Map<string,Session>()
  private journal!:OperationJournal
  private ending=new Map<string,'pause'|'stop'>()
  private pending = new Set<string>()
  private uploading = new Set<string>()
  private delivered?: Set<string>
  readonly timings=new TimingQueue(()=>this.agent.folder,b=>this.agent.request('device/task/times',b),m=>this.agent.log(m))
  readonly evidence=new UploadQueue<EvidenceUpload>(()=>this.agent.folder,b=>this.agent.request('device/task/incidents',b),
    m=>this.agent.log(m),'evidence-outbox',evidenceUpload,b=>b.at+'-'+b.call,'异常截图与记录')
  makeTool = createTool
  profileDelay=(ms:number)=>sleep(ms)
  constructor(private agent: Agent) {}
  get active() { return (this.agent.state.inbox || []).filter(ongoing) }
  get busy() { return !!(this.active.length || this.pending.size || this.agent.state.outbox.length || this.agent.state.receiptReview?.length) }
  private account(item:Delivery) {
    return this.sessions.get(item.workspace.attemptId)?.order.account.account ?? deliveryAccount(item)
  }
  sync(ids?: string[], continuations: { previous: string; next: string; recovering?:boolean }[] = [], cleared?: string[],upgraded:{id:string;attempt:string;profile:string;start:number;deadline:number;write:boolean}[]=[],pollStarted?:number) {
    this.delivered = ids && new Set(ids)
    if (cleared?.length && this.agent.state.inbox?.length) {
      const ids=new Set(cleared)
      const {rows,faults}=this.journal.scan()
      const protectedIds=new Set(rows.map(r=>r.binding.id))
      const keep=this.agent.state.inbox.filter(item=>{
        const id=item.workspace.orderId
        if(faults.length && this.journal.blocked(id,item.profile,this.account(item),faults) || this.review(item) || !ids.has(id) || protectedIds.has(id) || ongoing(item) || this.pending.has(item.workspace.attemptId) ||
            this.agent.state.outbox.some(e=>e.id===id)) return true
        if(item.protocol===2 && !item.manual?.stats.unresolved && !item.manual?.stats.uncertain) {
          try { cleanDelivery(item) }
          catch { this.agent.log('已清理单据的本机过程文件未移除，请核对目录归属') }
        }
        return false
      })
      if (keep.length !== this.agent.state.inbox.length) {
        this.agent.state.inbox=keep
        this.agent.save()
      }
    }
    const inbox = this.agent.state.inbox || []
    const known = new Set(inbox.map(item => item.workspace.attemptId))
    const offers = new Map(continuations.filter(c => !known.has(c.next)).map(c => [c.previous, c]))
    for (const item of inbox) {
      if(!item.protocol&&!ongoing(item)&&item.guides&&item.projectDir&&upgraded.some(x=>
        x.id===item.workspace.orderId&&x.attempt===item.workspace.attemptId&&x.profile===item.profile&&
        x.start===item.start&&x.deadline===item.deadline&&x.write===item.write)) {
        item.protocol=2
        this.agent.save()
      }
      if (item.manual && !ongoing(item)) {
        const offer=offers.get(item.workspace.attemptId)
        if(item.nextAttempt && item.manual.orderStatus==='recovering' &&
           (this.pending.has(item.nextAttempt) || !pollStarted || item.manual.updated>=pollStarted)) continue
        item.nextAttempt=offer?.next
        if(offer && offer.recovering!==undefined)
          item.manual.orderStatus=offer.recovering?'recovering':'waiting'
      }
    }
  }
  available(item: Delivery) {
    if(item.protocol!==2 || this.review(item)) return false
    if (item.manual) return !!item.nextAttempt && !this.agent.state.outbox.some(e => e.attempt === item.workspace.attemptId)
    return this.delivered?.has(item.workspace.attemptId)
  }

  recover() {
    this.journal=new OperationJournal(this.agent.folder)
    // 只有原会话能重新连接。掉线期间不启动浏览器或重新执行动作。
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

  private release(attempt:string) {
    const session=this.sessions.get(attempt)
    this.sessions.delete(attempt)
    session?.ctrl.abort()
    this.ending.delete(attempt)
    if(session?.tools) void session.tools.close().catch(()=>this.agent.log('EGO 空间未自动关闭，请核对空间归属'))
  }
  private update(item:Bound,ack:Ack) {
    Object.assign(item.manual,{seq:ack.seq,phase:ack.phase,orderStatus:ack.status,message:ack.message,
      stats:ack.stats,updated:Date.now()})
    if(!item.collection) item.goal=ack.goal
    const tools=this.sessions.get(binding(item).attempt)?.tools
    if(ack.workQuota) tools?.updateWorkQuota(ack.workQuota)
    item.nextAttempt=ack.nextAttempt
    if(!ongoing(item)) {
      const id=binding(item).attempt
      if(ack.hold||ack.stats.unresolved||ack.status==='paused'||ack.status==='review'||ack.status==='stopped')
        this.sessions.get(id)?.tools?.preserve()
      this.release(id)
    }
    this.publish(item)
    this.agent.save()
    return ack
  }
  private review(item:Delivery) {
    return this.agent.state.receiptReview?.find(r=>r.packet.id===item.workspace.orderId)
  }
  private removePacket(event:TaskEvent) {
    const queue=this.agent.state.outbox
    const index=queue.indexOf(event)
    if(index>=0) queue.splice(index,1)
  }
  private isolate(event:TaskEvent,reason:string) {
    const reviews=this.agent.state.receiptReview??=[]
    if(!reviews.some(r=>JSON.stringify(r.packet)===JSON.stringify(event)))
      reviews.push({packet:event,reason})
    this.removePacket(event)
    this.agent.save()
  }
  private async reconcileReview(item:Bound) {
    const entry=this.review(item)
    if(!entry)return
    const {packet}=entry
    const {event}=packet
    requireFact(event.type==='proof' && packet.attempt===item.workspace.attemptId && packet.owner===item.manual.owner,'请在拒收回执的原轮对账')
    const {operationId,eventId}=event.proof
    const lookup=await this.agent.request('device/task/lookup',{...binding(item),operationId,
      receipt:{eventId,fingerprint:digestKey(JSON.stringify(event))}})
    requireFact(lookup.status==='absent' || lookup.operationId===operationId &&
      ['pending','unknown','requested','submitted','confirmed','failed','skipped','notSubmitted'].includes(lookup.status),'操作状态无法核实')
    if(!lookup.accepted)return
    requireFact(lookup.operationId===operationId && lookup.status!=='pending' && lookup.status!=='absent' &&
      (lookup.accepted===lookup.status || lookup.accepted==='skipped' && lookup.status==='failed'),'无法匹配验收结果')
    this.journal.acknowledge(operationId,lookup.accepted)
    const reviews=this.agent.state.receiptReview!
    const index=reviews.indexOf(entry)
    if(index>=0)reviews.splice(index,1)
    this.agent.save()
  }
  private async stopReview(item:Bound) {
    await this.reconcileReview(item)
    const state:Ack=await this.agent.request('device/task/status',binding(item))
    requireFact(Number.isSafeInteger(state.seq) && state.seq>=0,'回执序号无法核实')
    this.update(item,state)
    if(state.status!=='running' || !ongoing(item))return state
    return this.report(item,{type:'end',cause:'stop',message:'任务已停止'})
  }
  private waiting(item:Bound) {
    return this.agent.state.outbox.find((e):e is TaskEvent=>'event' in e && e.attempt===item.workspace.attemptId)
  }
  private async send(item:Bound,event:TaskEvent):Promise<Ack> {
    let ack:Ack
    try {
      const send=()=>this.agent.request('device/task/report',event)
      ack=await send().catch(error=>{
        // 唯一序号与内容均不变，已入账时中台返回原轮状态。后台补传不发起领取。
        if(error?.rejected || event.event.type!=='end' || event.event.cause!=='temporary' ||
          !mutualAgent(item.manual.agent) || !(item.mutual || item.goal?.metric==='followed') ||
          !this.sessions.has(event.attempt) || this.ending.has(event.attempt) || this.agent.manualUnavailable ||
          Date.now()>=item.deadline)throw error
        return send()
      })
    } catch(error) {
      // 确定拒绝的普通回报可修正。网络失败保留原包和序号，提交证据永不静默丢弃。
      if(event.event.type==='proof') {
        if((error as {proofRejected?:boolean}).proofRejected)this.isolate(event,(error as Error).message)
      } else if((error as {rejected?:boolean}).rejected) {
        this.removePacket(event)
        this.agent.save()
      }
      throw error
    }
    if(event.event.type==='proof') {
      requireFact(ack.accepted && ack.accepted!=='pending','证据未确认，保留原包')
      this.journal.acknowledge(event.event.proof.operationId,ack.accepted)
    }
    this.removePacket(event)
    return this.update(item,ack)
  }
  private report(item:Bound,body:TaskEventBody) {
    requireFact(!this.review(item) || body.type==='end' && body.cause==='stop','回执被拒收，仅可查询状态或停止')
    requireFact(!this.waiting(item),'本轮仍有回执待传，请先对账')
    const event=taskEvent.parse({...binding(item),seq:item.manual.seq+1,event:body})
    this.agent.state.outbox.push(event)
    this.agent.save()
    return this.send(item,event)
  }
  private async drain(item:Bound) {
    const event=this.waiting(item)
    if(event) await this.send(item,event)
    if(this.review(item))return
    const b=binding(item)
    for(const row of this.journal.pending().filter(r=>r.binding.attempt===b.attempt)) {
      const {operationId,account,target}=row.intent
      requireFact(row.binding.owner===b.owner && row.binding.id===b.id,'待传意图归属异常')
      const lookup=await this.agent.request('device/task/lookup',{...b,operationId})
      if(lookup.status!=='pending') {
        if(row.proof) {
          // 崩溃后仅有 Journal 时，服务端状态本身不能证明原证据已经入账。
          const state:Ack=await this.agent.request('device/task/status',b)
          const packet=taskEvent.parse({...b,seq:state.seq+1,event:{type:'proof',proof:row.proof}})
          this.isolate(packet,'待核实原操作证据是否已入账')
          await this.reconcileReview(item)
          if(this.review(item))return
          continue
        }
        requireFact(lookup.status!=='absent' || ['local','registering'].includes(row.stage),'提交后缺失中台意图，保留保护')
        this.journal.acknowledge(operationId,lookup.status)
        continue
      }
      const at=lookup.serverAt??lookup.at
      requireFact(row.proof || lookup.operationId===operationId && Number.isSafeInteger(at) && at>=lookup.at,'无法核实登记时间')
      const proof=row.proof??{eventId:randomUUID(),operationId,account,target,at,
        result:row.stage==='armed'?'unknown' as const:'notSubmitted' as const,
        detail:row.stage==='armed'?'客户端在取得许可后中断，可能已提交，只允许补证':'未取得本机提交许可，确认没有提交'}
      await this.report(item,{type:'proof',proof})
    }
  }
  private async closeIfRequested(item:Bound) {
    const action=this.ending.get(item.workspace.attemptId)
    if(this.review(item)) {
      if(action==='stop' && ongoing(item)) await this.stopReview(item)
      return
    }
    if(action && ongoing(item)) await this.report(item,{type:'end',cause:action,
      message:Date.now()>=item.deadline?'执行窗口结束':action==='pause'?'任务已暂停':'任务已停止'})
  }
  async flush() {
    const {rows,faults}=this.journal.scan()
    let problem=faults.length?'本机有回执暂不可读，保留原件和防重锁':''
    const pending=new Set(rows.map(row=>row.binding.attempt))
    await Promise.all((this.agent.state.inbox??[]).map(async row=>{
      if(row.protocol!==2 || !row.manual) return
      const id=row.workspace.attemptId, item=row as Bound
      if(this.pending.has(id) || ((!pending.has(id) || this.review(item)) && !this.waiting(item) && !this.ending.has(id))) return
      this.pending.add(id)
      this.uploading.add(id)
      try {
        await this.drain(item)
        await this.closeIfRequested(item)
      } catch(e) {problem=(e as Error).message}
      finally {this.uploading.delete(id);this.pending.delete(id)}
    }))
    return problem || (this.agent.state.receiptReview?.length?'证据被拒收，请在原轮对账':'')
  }
  stop(id?:string,action='stop') {
    for(const item of this.active) if(!id || item.workspace.orderId===id) {
      const key=item.workspace.attemptId
      if(this.ending.get(key)!=='stop') this.ending.set(key,action==='pause'?'pause':'stop')
      this.sessions.get(key)?.ctrl.abort()
    }
    void this.flush().catch(()=>this.agent.log('停止回执待传'))
  }
  expire() {
    for(const item of this.active) if(Date.now()>=item.deadline) this.stop(item.workspace.orderId)
  }
  endRound(attempt:string) {
    const item=this.active.find(row=>row.workspace.attemptId===attempt)
    requireFact(item && !this.review(item) && !this.pending.has(attempt),'当前轮次已结束或动作尚未返回')
    requireFact(!item.collection && !item.manual.stats.invitations,'需要先提交调查范围或处置本轮首信')
    this.pending.add(attempt)
    const dy=item.dyComment || item.xhsComment || handlesOnWork(this.sessions.get(attempt)?.order.task.kind)
    void this.drain(item).then(async()=>{
      const live=this.sessions.get(attempt)
      if(live && isUnfollow(live.order.task.kind)) await this.finishUnfollow(item,live)
      return this.report(item,{type:'end',cause:'finish',...(dy && {roundOnly:true as const}),message:'操作员结束本轮，保留已核实的进度'})
    })
      .catch(e=>this.agent.log('本轮未确认结束 · '+e.message)).finally(()=>this.pending.delete(attempt))
  }
  private local(item:Bound,order:Order) {
    const w=item.workspace
    requireFact(!this.agent.manualUnavailable && !this.ending.has(w.attemptId) && ongoing(item) &&
      Date.now()>=item.start && Date.now()<item.deadline && item.policyHash===order.policy?.hash &&
      item.profile===order.account.profile && item.projectDir && item.workspace.attemptId===order.attempts.at(-1)?.id,
      '授权、时间窗口或设备状态异常')
    localIdentity(this.agent.config,order.account)
    manualFiles(item)
    prepareRun(w,w.attemptId)
    requireFact(!relative(item.projectDir,dshProjectFolder(this.agent.folder,order,w)),'工作空间归属异常')
  }
  private async claim(row:Delivery,owner:string,agent:AgentName,attempt:string,automatic=false,previous?:string) {
    const continuation=attempt!==row.workspace.attemptId
    requireFact(!this.review(row),'回执待核实，禁止领取')
    requireFact(row.protocol===2 && !this.agent.manualUnavailable,'请核对设备及协议版本')
    if(continuation) requireFact(!ongoing(row) && row.nextAttempt===attempt && this.available(row),'请核对接续编号')
    else if(row.manual) {
      requireFact(ongoing(row) && row.manual.owner===owner && row.manual.agent===agent,'请在原会话中操作')
      await this.drain(row)
      requireFact(!this.review(row),'回执待核实，禁止领取')
    }
    requireFact(!this.agent.state.outbox.some(e=>e.attempt===attempt),'请等待收单回执确认')
    const w=prepareRun(row.workspace,attempt)
    const request=()=>this.agent.request('device/task/claim',{id:w.orderId,attempt,owner,agent,protocol:2,
      ...(automatic && {automatic:true}),...(previous && {previous})})
    const order:Order=await request().catch(error=>{
      // 仅重取同一张单、同一轮的领取响应，绝不重试 EGO 动作或创建新轮次。
      if(error?.message==='同单续领等待设备复核' || !((agent==='DSH' && (row.dyComment||row.xhsComment)) || (mutualAgent(agent) && (row.mutual||row.goal?.metric==='followed'))) ||
          !continuation || this.agent.manualUnavailable ||
          Date.now()>=row.deadline || error?.rejected || this.ending.has(attempt)) throw error
      return request()
    })
    const a=order.attempts.at(-1)
    requireFact(order.protocol===2 && a?.id===attempt && a.manual?.owner===owner && a.manual.agent===agent &&
      order.id===w.orderId && a.receipts && order.policy && order.account.profile===row.profile &&
      row.projectDir && !relative(row.projectDir,dshProjectFolder(this.agent.folder,order,w)),'任务、项目或会话归属不符')
    const saved=saveDelivery(order,w,row.projectDir,this.agent.version)
    if(continuation) {
      delete row.nextAttempt
      this.agent.state.inbox!.unshift(saved)
      row=saved
    } else Object.assign(row,saved)
    row.manual={owner,agent,phase:a.manual.phase,message:order.message,updated:a.manual.updated,base:a.manual.base,
      orderStatus:order.status,reportNo:0,seq:a.receipts.length,step:0,stats:order.stats}
    const item=row as Bound
    this.agent.save()
    this.publish(item)
    if(!this.sessions.has(attempt)) this.sessions.set(attempt,{order,ctrl:new AbortController()})
    return item
  }
  private async check(item:Bound,work?:WorkQuery,wait=true) {
    const query=async():Promise<Ack>=>{
      const ack:Ack=await this.agent.request('device/task/status',work?{...binding(item),work}:binding(item))
      const env=this.agent.env
      // 新探测到异常而心跳尚未送达时，本机也不能沿用中台的上一次成功目录。
      if(!ack.control && ack.status==='running' && env?.profileProbe && ['抖音','小红书'].includes(item.platform) &&
        (!completeDirectory(env) || !env.profiles.includes(item.profile) ||
          env.sampledAt!==undefined && performance.now()-env.sampledAt>=profileSampleLifetime)) {
        Object.assign(ack,{control:'pause',controlReason:'profileProbeUnavailable',profileProbe:env.profileProbe,allowed:[]})
        if(ack.progress)Object.assign(ack.progress,{canWrite:false,newTargets:0})
      }
      return ack
    }
    const read=()=>query().catch(async error=>{
      const transient=error?.status!=null ? [502,503,504].includes(error.status) :
        /ECONNRESET|ETIMEDOUT|fetch failed|network|timeout|timed out|网络中断|连接中断/i.test([error?.message,error?.code,error?.cause?.code,error?.name].join(' '))
      if(error?.rejected || !mutualAgent(item.manual.agent) || !(item.mutual || item.goal?.metric==='followed') ||
          Date.now()+15000>=item.deadline || this.agent.manualUnavailable || !transient)throw error
      await this.profileDelay(300)
      if(this.agent.manualUnavailable || Date.now()>=item.deadline)throw error
      return query()
    })
    let ack=await read()
    const id=item.workspace.attemptId
    const live=this.sessions.get(id)
    if(wait && ack.successorWait && mutualAgent(item.manual.agent)){
      for(let i=0;i<3 && ack.successorWait && !this.agent.manualUnavailable && Date.now()+2500<item.deadline;i++){
        this.agent.lastProbe=0
        await this.profileDelay(2500)
        ack=await read()
      }
    }
    // 只重查授权，不重试动作。一次探测抖动可在原轮恢复，期间不使用旧 Profile 发放许可。
    if(wait && live && isSocialTask(live.order.task.kind) && temporaryControl(ack.controlReason)){
      this.agent.log('临时冻结写入 · '+ack.controlReason+' · '+id)
      const polls=ack.controlReason==='profileProbeUnavailable' && ack.profileProbe==='ok'?10:3
      for(let n=0;n<polls && temporaryControl(ack.controlReason);n++){
        if(this.ending.has(id)||this.agent.manualUnavailable||Date.now()+2500>=item.deadline)break
        if(ack.controlReason==='profileProbeUnavailable')this.agent.lastProbe=0
        const at=Date.now()
        await this.profileDelay(2500)
        live.clock?.wait(at,Date.now(),2500)
        ack=await read()
      }
      if(!ack.control && ack.status==='running')this.agent.log('原轮重新核实设备与账号授权 · '+id)
    }
    if(!this.waiting(item)) this.update(item,ack)
    if(this.review(item) || this.journal.blocked(item.workspace.orderId,item.profile,this.account(item))){
      ack.allowed=[]
      if(ack.progress)Object.assign(ack.progress,{canWrite:false,newTargets:0})
      delete ack.successorAttempt
      delete ack.recoveryReady
      delete ack.nextAttempt
      Object.assign(ack,{receiptReview:true})
    }
    return ack
  }
  private async continueRound(item:Bound,next:string,clock?:ToolTimes) {
    const {owner,agent}=item.manual
    requireFact(agent && !this.pending.has(next) && !this.journal.blocked(item.workspace.orderId,item.profile,this.account(item)),'正在恢复或回执待核实')
    this.pending.add(next)
    try {
      if(mutualAgent(agent) && (item.mutual || item.goal?.metric==='followed')){
        const until=Math.min(item.deadline-15000,Date.now()+70000)
        for(let n=0;;n++){
          if(this.agent.manualUnavailable || item.nextAttempt!==next || this.waiting(item))return item
          const ack=await this.check(item,undefined,false)
          if(ack.status!=='recovering' || ack.nextAttempt!==next || this.agent.manualUnavailable)return item
          if(ack.recoveryReady) {
            try{return await this.claim(item,owner,agent,next,true)}
            catch(error){
              if((error as Error).message!=='同单续领等待设备复核')throw error
            }
          } else if(!ack.recoveryWait)return item
          if(n>=27 || Date.now()+2500>=until)return item
          this.agent.lastProbe=0
          const at=Date.now()
          await this.profileDelay(2500)
          clock?.wait(at,Date.now(),2500)
        }
      }
      // 领取仍需中台重新核对原会话、账号绑定、控制信号、时限和余量。
      return await this.claim(item,owner,agent,next,!!item.mutual || item.goal?.metric==='followed')
    } finally {this.pending.delete(next)}
  }
  private async reconnectSuccessor(item:Bound,next:string) {
    const {owner,agent}=item.manual
    const previous=item.workspace.attemptId
    requireFact(agent && !this.pending.has(next) && !this.agent.manualUnavailable && !this.waiting(item) &&
      !this.journal.blocked(item.workspace.orderId,item.profile,this.account(item)),'接续轮次正在核实')
    this.pending.add(next)
    try {
      const saved=this.agent.state.inbox?.find(r=>r.workspace.attemptId===next)
      if(saved) {
        requireFact(saved.workspace.orderId===item.workspace.orderId && saved.manual?.owner===owner &&
          saved.manual.agent===agent && ongoing(saved) && !this.waiting(saved) && saved.manual.seq===0,'已执行或会话不一致')
        if(this.sessions.has(next))return saved
        return await this.claim(saved,owner,agent,next,false,previous)
      }
      item.nextAttempt=next
      return await this.claim(item,owner,agent,next,false,previous)
    } finally {this.pending.delete(next)}
  }
  private noPageIncident(batch:TimingBatch,code:string) {
    const {id,attempt,call,op,end:at}=batch
    this.evidence.add({id,attempt,call,op,at,code,stage:'unavailable',images:[]})
    void this.evidence.flush()
  }
  // 公告客户端只有 HTTP 和 DSH，不截取第三方浏览器或桌面。
  tenderMonitor(order:Order,signal:AbortSignal) {
    const attempt=order.attempts.at(-1)!.id
    return async <T>(op:string,reason:string,run:()=>Promise<T>):Promise<T>=>{
      const start=Date.now()
      let code:string|undefined
      try {
        const value=await run()
        if(value && typeof value==='object' && 'incomplete' in value && value.incomplete) code='tenderIncomplete'
        return value
      } catch(error) {
        code=signal.aborted?'tenderInterrupted':'tenderFailed'
        throw error
      } finally {
        const end=Date.now(),status=code?(signal.aborted?'interrupted':'error'):'ok'
        const batch:TimingBatch={id:order.id,attempt,call:randomUUID(),part:0,op,layer:'tool',start,end,status,code,
          steps:[{seq:1,method:op,phase:op,reason,start,end,status}]}
        try {
          this.timings.add(batch)
          void this.timings.flush()
          if(code) this.noPageIncident(batch,code)
        } catch { this.agent.log('公告计时或异常未入队') }
      }
    }
  }
  private async finishUnfollow(item:Bound,session:Session) {
    const tools=await this.tools(item,session)
    let ack=await this.check(item)
    if(!ack.unfollowBatch || !tools.unfollowVerified) {
      await tools.execute('check',{})
      ack=await this.check(item)
    }
    if(session.order.write && ack.unfollowBatch?.after===undefined) await tools.execute('reconcile',{})
  }
  private async tools(item:Bound,session:Session) {
    if(session.tools) return session.tools
    const {order,ctrl}=session
    this.local(item,order)
    const scripts=await this.agent.ensure(order.component)
    const {config,folder}=this.agent
    const tool=await this.makeTool(order,folder,scripts,ctrl.signal,config.ego,item.workspace,localIdentity(config,order.account),
      batch=>{ this.timings.add(session.clock?.browser(batch)??batch); void this.timings.flush() },
      (info,event)=>{
        try {
          this.evidence.add(sealEvidence(folder,info,event))
          void this.evidence.flush()
        } catch { this.agent.log('异常证据未能入队，请检查本机存储') }
      })
    session.tools=new TaskTools({onWait:(start,end,ms)=>session.clock?.wait(start,end,ms),binding:binding(item),order,journal:this.journal,signal:ctrl.signal,
      local:()=>this.local(item,order),check:work=>this.check(item,work),report:body=>this.report(item,body),
      reserve:intent=>this.agent.request('device/task/intent',{...binding(item),intent}),tool})
    return session.tools
  }
  async call(name:string,data:unknown,source:unknown) {
    const received=Date.now()
    const {session,cwd,agent,tenderTask,clock,mutualOnly}=context.parse(source)
    requireFact(name.startsWith('beacon_task_'),'请使用 2.0 任务工具')
    const action=name.slice('beacon_task_'.length)
    const allowed=(row:Delivery)=>row.protocol===2 && (!mutualOnly || row.mutual || row.goal?.metric==='followed') &&
      (!tenderTask || (row.collection?.taskId===tenderTask.taskId &&
      row.collection.projectId===tenderTask.projectId))
    if(action==='list') {
      await this.agent.cycle()
      if(this.agent.state.outbox.some(e=>!('owner' in e) && e.status==='waiting')) await this.agent.cycle()
      return {connection:this.agent.message,tasks:(this.agent.state.inbox??[]).filter(item=>allowed(item) &&
        (ongoing(item) || (item.guides && item.deadline>Date.now() && this.available(item)))).map(item=>({
        orderId:item.workspace.orderId,attemptId:item.nextAttempt||item.workspace.attemptId,name:item.name,
        ...(item.collection && {kind:'tender_research',taskId:item.collection.taskId,projectId:item.collection.projectId}),
        goal:item.goal,round:(item.round||1)+(item.nextAttempt?1:0),project:item.project,projectDir:item.projectDir,
        write:item.write,start:item.start,deadline:item.deadline,status:item.nextAttempt?'待续领':
          item.manual?manualLabels[item.manual.phase]:item.start>Date.now()?'未到时间':'待领取'}))}
    }
    const {orderId,attemptId}=target.required().parse(data)
    const args=data as Record<string,any>
    const row=this.agent.state.inbox?.find(x=>x.workspace.orderId===orderId &&
      (x.workspace.attemptId===attemptId || (action==='claim' && x.nextAttempt===attemptId)))
    requireFact(row?.projectDir && allowed(row),'本机没有此轮或超出指定范围')
    requireFact(!row.collection || ['claim','status','progress','finish','interrupt'].includes(action),'外部公告只支持只读调查和回传')
    if(!tenderTask && relative(row.projectDir,realpathSync.native(cwd))) throw Error('请在该项目对话中领取 · '+row.projectDir)
    const owner=digest(JSON.stringify([agent,session,tenderTask?.projectId,tenderTask?.taskId,tenderTask?orderId:null]))
    if(action==='status' && this.uploading.has(attemptId) && row.manual){
      requireFact(row.manual.owner===owner && row.manual.agent===agent,'请在原对话操作')
      const ack:Ack=await this.agent.request('device/task/status',binding(row as Bound))
      return {orderId,attemptId,status:ack.status,phase:ack.phase,stats:ack.stats,goal:ack.goal,control:ack.control,
        ...((row.mutual||row.goal?.metric==='followed') && mutualControl(ack,true)),
        allowed:[],receiptReview:!!this.review(row),queued:true,uploading:true,advice:'本轮回执上传中，仅可稍后重查原编号，禁止重放动作。'}
    }
    requireFact(!this.pending.has(attemptId),'本轮动作尚未返回，禁止重复提交')
    this.pending.add(attemptId)
    let timed:Session|undefined, fault:string|undefined, completed=false, operationId:string|undefined, skipped=false
    try {
      let item=action==='claim'?await this.claim(row,owner,agent,attemptId):row as Bound
      requireFact(item.manual?.owner===owner && item.manual.agent===agent,'请在原对话操作')
      if(this.review(item)) {
        const stop=action==='interrupt' && args.cause==='stop' || action==='record' && args.event?.type==='incident' && args.event.kind==='user'
        requireFact(action==='status' || stop,'回执被拒收，仅可查询状态或停止')
        if(stop) {
          await this.drain(item)
          await this.stopReview(item)
        } else await this.reconcileReview(item).catch(()=>this.agent.log('回执对账暂不可用，保留原包和防重锁'))
        const state=await this.check(item,undefined,false)
        return {orderId,attemptId,...state,receiptReview:!!this.review(item),stopped:!ongoing(item),queued:!!this.waiting(item)}
      }
      const current=this.sessions.get(attemptId)
      if(current && monitoredKind(current.order.task.kind) &&
        (action==='ego'||(isMutual(current.order.task.kind)&&mutualAgent(agent))||(item.collection && ['claim','status','progress','finish','interrupt'].includes(action)))){
        timed=current
        const op=item.collection?'tender.'+action:action!=='ego'?'task.'+action:typeof args.op==='string' && Object.hasOwn(actionCatalog(current.order),args.op)?args.op:'invalid'
        timed.clock=new ToolTimes(op,received,mutualAgent(agent)?clock:undefined,agent)
      }
      const priorIncomplete=item.manual.stats.incomplete
      let result:unknown
      let interrupted:Ack|undefined
      let checkInterrupted=false
      const reconnect=mutualAgent(agent) && (item.mutual || item.goal?.metric==='followed') &&
        (action==='status' || action==='interrupt' && args.cause==='temporary')
      if(reconnect && this.waiting(item)?.event.type==='end') await this.drain(item)
      if(action!=='status' && action!=='claim' && !(reconnect && !ongoing(item))) {
        await this.drain(item)
        requireFact(!this.review(item),'回执待核实，禁止执行')
        const safety=action==='record' && args.event?.type==='incident'
        const explicitEnd=action==='interrupt' && args.cause!=='temporary'
        const ack=await this.check(item,undefined,!safety && !explicitEnd)
        const live=this.sessions.get(attemptId)
        const protectedReport=live && ack.controlReason && (safety || explicitEnd)
        if(live && ack.controlReason && !protectedReport){
          interrupted=ack
          skipped=true
        } else if(action==='evidence') {
          requireFact(!ack.control || !ongoing(item),'本轮已暂停')
          const proof=proofSchema.parse(args.proof)
          requireFact(!proof.followLabel && !isUnfollow(live?.order.task.kind),'取消关注由本机组件直接回传')
          requireFact(!proof.peerFollows,'仅执行组件能确认发送时的互关状态')
          requireFact(proof.result!=='notSubmitted','只有本机组件可以核实未提交')
          requireFact(!proof.followRollback,'关注回退仅由组件现场核实')
          requireFact(!['restrictedTarget','targetPageMissing','recipientRejected','messageUnverified','followUnverified','followReverted'].includes(proof.code??''),'对象级保护范围仅由组件现场判定')
          result=await this.report(item,{type:'proof',proof,correction:args.correction})
        } else {
          if(!item.collection && !ongoing(item) && ['finish','interrupt','progress'].includes(action)) {
            if(args.message) await this.report(item,{type:'summary',message:args.message})
            return {orderId,attemptId,...ack,settled:true,queued:false,
              stopped:!(row.dyComment||row.xhsComment) || ['stopped','expired'].includes(ack.status),
              ...((row.dyComment||row.xhsComment) && {paused:ack.status==='paused'})}
          }
          requireFact(ongoing(item) && live && (!ack.control || protectedReport),'本轮已停止或需在原会话重新连接')
          this.local(item,live.order)
          switch(action) {
            case 'ego':
              try {result=await (await this.tools(item,live)).execute(args.op,args.args??{})}
              catch(e){
                if(!isSocialTask(live.order.task.kind) || !(e instanceof Error))throw e
                checkInterrupted=args.op==='check' && live.tools?.technicalCheck===true && e instanceof ActionFailure
                if(!checkInterrupted && e.message!=='本轮已暂停或结束')throw e
                const latest=await this.check(item)
                if(!latest.controlReason && !checkInterrupted) throw e
                interrupted=latest
              }
              if(timed && result && typeof result==='object'){
                const r=result as Record<string,unknown>
                operationId=z.uuid().safeParse(r.operationId).data
                skipped=!!(r.skip||r.skipped||r.result==='notSubmitted')
                if(r.result==='unknown'||r.result==='failed') fault=r.result==='unknown'?'submitUnconfirmed':'actionFailed'
              }
              break
            case 'history': {
              const history=await this.agent.request('device/task/history',{...binding(item),target:args.target,operationId:args.operationId})
              if(history.protection && args.target) {
                const local=this.journal.protection(live.order,args.target)
                for(const k of ['follow','message']) if(local[k]) Object.assign(history.protection[k],{blocked:true,local:local[k]})
              }
              result=history
              break
            }
            case 'context': {
              const o=live.order
              result={policy:o.policy,project:taskProject(o),params:o.task.params,
                documents:o.documents?.filter(d=>!args.documentId || args.documentId===d.id)
                  .map(d=>args.documentId?d:{id:d.id,title:d.title,version:d.version}),files:manualFiles(item)}
              break
            }
            case 'record':
              if(args.event?.type==='incident') {
                const kind=args.event.kind
                requireFact(!(mutualAgent(agent) && isMutual(live.order.task.kind) && kind==='platform'),mutualRiskRule)
                requireFact(['identity','workspace','platform','login','captcha','takeover','user'].includes(kind),'未知停止类型。普通异常请用 progress，未触发风险停止')
                live.tools?.preserve()
                await this.report(item,{type:'incident',kind,message:String(args.event.message||args.event.reason||'智能体主动停止，原因待补充').slice(0,600).replace(/data:image\//ig,'').trim()||'主动停止'})
                break
              }
              requireFact(!live.tools?.needsIdentityReview,'登录身份待核实，只允许只读复核或主动停止')
              requireFact(args.event?.type!=='candidate' || !handlesOnWork(live.order.task.kind),'评论区获客不暂存候选，请在原作品处理')
              requireFact(['skip','experience','candidate'].includes(args.event?.type),'不允许的记录类型')
              if(args.event.type==='skip' && mutualSkip(live.order)){
                const {target,followId,reason}=args.event
                requireFact((typeof target==='string' && !!target.trim() || typeof followId==='string' && !!followId.trim()) &&
                  typeof reason==='string' && !!reason.trim(),'跳过首信须指定用户和原因')
                const invitation=ack.invitations.find(p=>target!==undefined?p.target===target:
                  p.operationId===followId || p.target===followId)
                if(followId!==undefined && target!==undefined)
                  requireFact(invitation && (followId===invitation.operationId || followId===target),'首信跳过的用户和关注编号不符')
                if(!invitation){
                  // 普通候选未产生业务操作，不建首信记录，也不保存目标编号。
                  result={skipped:true,continueNext:true,recorded:false,detail:'该用户没有本单首信待办，未登记'}
                  skipped=true
                  break
                }
                await this.report(item,{type:'skip',followId:invitation.operationId,reason})
                live.tools?.markSkipped(invitation.target)
                result={skipped:true,continueNext:true,recorded:true}
                skipped=true
              }else await this.report(item,args.event)
              break
            case 'progress':
            case 'finish':
            case 'interrupt': {
              const technical=live.tools?.technicalCheck
              const transport=technical && (action==='finish' || action==='interrupt' && args.cause==='temporary')
              const identity=action!=='progress' && (!technical && live.tools?.needsIdentityReview || ack.identityReview)
              if(identity && action==='interrupt' && args.cause==='temporary' && isSocialTask(live.order.task.kind) &&
                !ack.control && !this.ending.has(attemptId)){
                result={identityReview:true,advice:'保留原轮，仅在本会话使用 check 只读核实身份，不重放中断动作。'}
                break
              }
              if(identity) {
                live.tools?.preserve()
                if(!isDyCommentTask(live.order.task.kind)) {
                  await this.report(item,{type:'incident',kind:'identity',message:'最终无法核实登录身份，已保留现场'})
                  break
                }
              }
              if(mutualAgent(agent) && isMutual(live.order.task.kind) && action!=='progress' && (ack.allowed.length || protectedReport) &&
                  (args.cause==='stop'||inferredMutualStop(args.message||''))) throw Error(mutualRiskRule+' 用户明确要求停止请用 incident/user。')
              if(action==='interrupt'&&args.cause==='stop') live.tools?.preserve()
              if(item.collection && action==='finish') requireFact(args.coverage && args.tenders,'请提交覆盖依据和公告数组')
              if(args.tenders && (item.collection || !Array.isArray(args.tenders) || args.tenders.length)) {
                requireFact(item.collection && action!=='interrupt','非公告回传')
                await this.report(item,{type:'tenders',rows:args.tenders})
              }
              if(action==='progress') await this.report(item,{type:'progress',message:args.message})
              else {
                const cause=transport && (action!=='finish' || isMutual(live.order.task.kind))?'temporary':
                  transport?'pause':action==='finish'?(identity?'pause':'finish'):z.enum(['temporary','failure','pause','review','stop']).parse(args.cause)
                const message=identity?('登录身份仍待核实，已保留现场 · '+args.message).slice(0,600):args.message
                if(cause==='finish' && isUnfollow(live.order.task.kind)) await this.finishUnfollow(item,live)
                const ended=await this.report(item,{type:'end',cause,message,coverage:args.coverage,
                  ...(action==='finish' && typeof args.roundOnly==='boolean' && handlesOnWork(live.order.task.kind) && {roundOnly:args.roundOnly})})
                const next=ended.nextAttempt
                if(cause==='temporary' && canRecoverSession(live.order,agent) && ended.status==='recovering' && next) {
                  item=await this.continueRound(item,next)
                }
              }
              break
            }
            default:throw Error('未知任务工具')
          }
        }
      }
      let state=interrupted??await this.check(item)
      if(reconnect && !this.sessions.has(attemptId) && state.successorAttempt && !this.agent.manualUnavailable && !this.waiting(item)){
        item=await this.reconnectSuccessor(item,state.successorAttempt)
        state=await this.check(item)
      }
      // end 回执曾丢失时，flush 仅补传。只有原会话在恢复窗口内主动查询才能接续。
      if(reconnect && !this.sessions.has(attemptId) && state.status==='recovering' && state.nextAttempt &&
         !this.agent.manualUnavailable && !this.waiting(item)){
        item=await this.continueRound(item,state.nextAttempt,timed?.clock)
        state=await this.check(item)
      }
      const reason=state.controlReason??(checkInterrupted && !state.control?'checkTransport':undefined)
      if(reason && ongoing(item) && current && isSocialTask(current.order.task.kind) && item.workspace.attemptId===attemptId &&
         !this.ending.has(attemptId) && !this.agent.manualUnavailable && !this.waiting(item)){
        fault=reason
        await this.drain(item)
        if((temporaryControl(reason) || reason==='checkTransport') && !(isMutual(current.order.task.kind) && mutualAgent(agent))) {
          result={paused:true,advice:'等待原轮设备与目录复查，禁止重放动作。'}
        } else if((reason==='checkTransport' || temporaryControl(reason)) && (!current.tools?.needsIdentityReview || current.tools.technicalCheck) && !state.identityReview){
          const message=reason==='checkTransport'?'只读身份复核连续两次通信中断':reason==='heartbeatStale'?'设备心跳延迟':reason==='protocolUnavailable'?'设备协议暂不可用':'EGO Profile 探测暂不可用 · '+state.profileProbe
          const ended=await this.report(item,{type:'end',cause:'temporary',message:message+'，原单待核实，不重放动作'})
          if(canRecoverSession(current.order,agent) && ended.status==='recovering' && ended.nextAttempt)
            item=await this.continueRound(item,ended.nextAttempt,timed?.clock)
          state=await this.check(item)
        } else if(temporaryControl(reason) && isMutual(current.order.task.kind)) {
          result={identityReview:true,advice:'等待连接恢复，在原轮只读核实登录身份，禁止重放动作。'}
        } else {
          current.tools?.preserve()
          state=await this.report(item,{type:'incident',kind:reason==='profileMissing'?'workspace':'identity',
            message:reason==='bindingChanged'?'账号与设备绑定已变化':reason==='profileMissing'?'有效 Profile 目录中缺少本单指定账号':'登录身份未核实，保留现场'})
        }
      }
      const id=item.workspace.attemptId
      const order=this.sessions.get(id)?.order
      const technical=this.sessions.get(id)?.tools?.technicalCheck
      const paused=!!technical || state.control==='pause'||state.status==='paused'
      const reconnectRequired=reconnect && !order && ongoing(item) && state.status==='running' && !state.control
      if(item.collection && action==='interrupt') fault='tenderInterrupted'
      if(item.collection && args.tenders?.length && (state.stats.incomplete||0)>(priorIncomplete||0)) fault='tenderIncomplete'
      completed=true
      return {orderId,attemptId:id,project:item.project,write:item.write,...state,result,
        ...(state.successorWait && {allowed:[],advice:'已确认同单后继轮次，等待设备复核。仅原会话用旧编号重查状态，不重新领取或重放动作。'}),
        ...(reconnectRequired && {reconnectRequired:true,allowed:[],progress:{...state.progress,canWrite:false,newTargets:0},
          advice:'仅在原会话使用 claim 重连本轮原编号，先 check 核实身份，禁止重放动作。'}),
        ...(this.sessions.get(id)?.tools?.needsIdentityReview && {identityReview:!!state.identityReview || !technical,
          allowed:[],progress:{...state.progress,canWrite:false,newTargets:0}}),
        ...((action==='claim'||id!==attemptId) && order && {...manualFiles(item),policy:order.policy,
          ...(!item.collection && {account:order.account,tools:actionCatalog(order)})}),
        ...(id!==attemptId && {continued:true}),
        ...(reason && {interruption:reason,actionSkipped:!!interrupted,
          advice:paused && ongoing(item)?'保留原轮，连接恢复后只读 check，禁止重放动作。':'禁止重做原动作。仅当 continued 为 true 时用新 attemptId 先 check 核实身份，再核对 pending、invitations 与剩余额度。'}),
        ...((item.dyComment||item.xhsComment) && {paused,
          continued:id!==attemptId}),
        stopped:item.dyComment||item.xhsComment?state.status==='stopped'||state.status==='expired'||(ongoing(item)&&state.control==='stop'):
          state.control==='stop' || !ongoing(item),
        ...(paused && {paused:true}),
        ...((item.mutual||item.goal?.metric==='followed') && mutualControl(state)),queued:!!this.waiting(item)}
    } finally {
      if(timed?.clock) {
        try {
          const code=!completed?'toolInterrupted':fault
          const batch=timed.clock.finish(orderId,attemptId,Date.now(),code?'error':skipped?'skipped':'ok',operationId)
          this.timings.add({...batch,code})
          void this.timings.flush()
          if(code && action==='ego' && !timed.clock.hasBrowser) this.noPageIncident(batch,code)
        } catch { this.agent.log('工具计时未入队') }
        delete timed.clock
      }
      this.pending.delete(attemptId)
      if(this.ending.has(attemptId)) void this.flush().catch(()=>this.agent.log('待传停止回执'))
    }
  }
}
