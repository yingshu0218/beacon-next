import { z } from 'zod'
import { unfollowActions } from './unfollow-tools.ts'
import { missingWrite, isSocialTask, mutualSkip, isUnfollow } from '../core/model.ts'
import { dyMutualActions, xhsMutualActions } from './mutual-tools.ts'
import { post } from './post-tools.ts'
import { screen } from './screen-tools.ts'
import { chat } from './chat-tools.ts'
import { leads,dyComments, legacyDyComments, xhsComments,dyCommentMessages,xhsCommentMessages,projectComments,projectMessages } from './comment-tools.ts'
import {outreachError} from '../core/xhs-outreach.ts'
import { setTimeout as delay } from 'node:timers/promises'
import { isXhsCommentTask,isCommentOutreach,dyPerWorkDefault, handlesOnWork, isDyCommentTask, type Order } from '../core/model.ts'
import { intentSchema, proofSchema, requireFact, type Intent, type Proof } from '../core/operations.ts'
import type { TaskEventBody, TaskBinding, taskStatus, WorkQuery } from '../core/task-protocol.ts'
import type { OperationJournal } from './operation-journal.ts'
import { ActionFailure, notSubmitted, type Result, type Tool } from './ego.ts'

type Status=ReturnType<typeof taskStatus> & {accepted?:string}
type Permission={operationId:string;keys:string[];deadline:number;at?:number}
type Spec=Omit<Intent,'operationId'|'account'|'profile'>
export type Observation=Omit<Proof,'eventId'|'operationId'|'account'|'target'|'at'>
export type Port={
  binding:TaskBinding
  order:Order
  journal:OperationJournal
  signal:AbortSignal
  check:(work?:WorkQuery)=>Promise<Status>
  local:()=>void
  reserve:(intent:Intent)=>Promise<Permission>
  report:(body:TaskEventBody)=>Promise<Status>
  tool:Tool
  onWait?:(start:number,end:number,planned:number)=>void
}
export type ActionContext={
  order:Order
  evidenceAt:()=>number
  memory:Map<string,any>
  preserve?:()=>void
  localHistory?:(target:string)=>boolean
  onWait?:Port['onWait']
  read:Tool
  report:Port['report']
  status:Port['check']
  write:(spec:Spec,op:string,args:Result,observe:(r:Result)=>Promise<Observation>|Observation)=>Promise<Result>
}
export type Actions=Record<string,{description:string;schema:z.ZodType;run:(ctx:ActionContext,args:any)=>Promise<Result>}>
export function action<T extends z.ZodRawShape>(description:string,shape:T,
  run:(ctx:ActionContext,args:z.infer<z.ZodObject<T>>)=>Promise<Result>) {
  return {description,schema:z.strictObject(shape),run}
}
const label=z.string().regex(/^p\d+$/).default('p1')
const point={label,x:z.int().nonnegative(),y:z.int().nonnegative()}
const generic:Actions={
  observe:action('读取本轮空间内的页面文本、视口和标签，默认 p1',{label},({read},args)=>read('observe',args)),
  hover:action('移动到已核实的视口位置并停留',point,({read},args)=>read('hover',args)),
  scroll_view:action('在视口指定位置按 EGO 参数滚动',{...point,direction:z.enum(['up','down'])},
    ({read},args)=>read('scroll_view',args)),
  wait:action('附加技术等待，不改变 EGO 强制间隔',{ms:z.int().min(100).max(30000)},async({order,onWait},{ms})=>{
    const start=Date.now(),planned=Math.min(ms,Math.max(0,order.deadline-start))
    await delay(planned)
    onWait?.(start,Date.now(),planned)
    return {waited:planned}
  }),
}
function adapters(order?:Order):Partial<Record<Order['task']['kind'],Actions>> {
  const cleanup=unfollowActions()
  const project=!order || order.policy?.xhsOutreach
  return {dy_unfollow:cleanup,xhs_unfollow:cleanup,dy_mutual:dyMutualActions,xhs_mutual:xhsMutualActions,dy_leads:leads,dy_comment:order?.task.kind==='dy_comment' && order.policy?.content==='pool'?legacyDyComments:dyComments,xhs_leads:project?projectComments:xhsComments,
    dy_inbox:{check:action('只读核实抖音登录身份，不进入巡检',{},async({read})=>{
      const result=await read('check')
      return {ok:result.ok,identity:result.identity||result.self_user_id}
    }),inspect_inbox:action('核对登录账号，读取可见私信列表并回传巡检结果',{},async({order,read,report})=>{
      requireFact(!order.write && order.stats.conversations===undefined,'本单只读且每个账号只巡检一次')
      const result=await read('inspect_inbox')
      requireFact(result.ok && result.identity===order.account.account,'巡检账号未核实')
      const ack=await report({type:'inbox',account:result.identity,empty:result.empty,rows:result.rows})
      return {ok:true,conversations:ack.stats.conversations,unread:ack.stats.unread,unknownUnread:ack.stats.unknownUnread}
    }),inspect_replies:action('核对账号，读取通知中互动消息的评论列表并回传可见回复',{},async({order,read,report})=>{
      requireFact(!order.write && order.task.params.includeReplies && order.stats.replyNotices===undefined,'评论回复巡检未授权或已完成')
      const result=await read('inspect_replies')
      requireFact(result.ok && result.identity===order.account.account,'巡检账号未核实')
      const ack=await report({type:'replyNotices',account:result.identity,empty:result.empty,rows:result.rows})
      return {ok:true,replyNotices:ack.stats.replyNotices}
    })},
    dy_comment_dm:dyCommentMessages,xhs_comment_dm:project?projectMessages:xhsCommentMessages,post,screen,chat}
}
export function toolInventory() {
  return Object.fromEntries(Object.entries(adapters()).map(([kind,tools])=>[kind,Object.fromEntries(
    Object.entries(kind.endsWith('_unfollow')||kind==='dy_inbox'?tools:{...generic,...tools}).map(([name,t])=>[name,{description:t.description,input:z.toJSONSchema(t.schema,{io:'input'})}])
  )]))
}
export function actionCatalog(order:Order) {
  const actions=adapters(order)[order.task.kind]
  if(!actions) return {}
  return Object.fromEntries(Object.entries(isUnfollow(order.task.kind)?actions:{...generic,...actions}).filter(([name])=>permitted(order,name)).map(([key,value])=>
    [key,{description:value.description,input:z.toJSONSchema(value.schema,{io:'input'})}]))
}
function permitted(order:Order,name:string) {
  if(missingWrite(order)) return false
  if(order.task.kind==='dy_inbox') return !order.write && (name==='check' || name==='inspect_inbox' || name==='inspect_replies' && order.task.params.includeReplies===true)
  if(isUnfollow(order.task.kind)) return name==='check'||name==='inspect_home'||
    (order.write && order.policy?.allowed.includes('unfollow') && ['unfollow','reconcile'].includes(name))
  if(name==='processed') return order.write
  const guarded:Record<string,Intent['action']>={follow:'follow',message:'message',open_chat:'message',dismiss_inbox:'message',
    comment:'comment',greet:'greet',followUp:'followUp',company:'company',publish:'publish',send:'send'}
  return !Object.hasOwn(guarded,name) || !!(order.write && order.policy?.allowed.includes(guarded[name]))
}

const platformStops:Record<string,string>={
  platformVerification:'出现安全验证，请在官方客户端核实',
  platformLogin:'出现登录提示，请核实账号状态',
  rateLimit:'平台提示操作频繁，已暂停写入',
  greetingLimit:'小红书明确提示当日打招呼人数已达上限，停止本轮，禁止重发',
  followReverted:'抖音关注关系回退，已冻结写入。复核关注及对应首信，禁止补点或重发',
  followUnverified:'抖音无法复核已关注关系，已冻结写入，请核对目标主页',
  restrictedSelf:'可见限制提示指向当前账号，已冻结写入，请在官方客户端核实',
  restrictedTarget:'可见限制提示指向对方，已冻结写入，请复核目标与登录账号',
  restrictedUnknown:'可见限制提示归属不明确，已冻结写入，请分别核实登录账号和目标主页',
}
function stopKind(result:Result) {
  const code=String(result.code||'')
  if(/spaceBusy|spaceUnavailable|spaceUnverified|spaceMismatch|profileMismatch|wrongSpace|wrongSite|ownership/i.test(code.replaceAll('_',''))) return 'workspace'
  if(/accountMismatch|wrongAccount|identityMismatch|accountChanged|identityChanged|SESSION_UNAVAILABLE/i.test(code)) return 'identity'
  if(/captcha|verification/i.test(code)) return 'captcha'
  if(/login|loggedOut/i.test(code)) return 'login'
  if(Object.hasOwn(platformStops,code) || result.risk || result.stop || /risk_?control|rate_?limit|platformBlocked|^blocked$|^stopped$|takeover/i.test(code)) return 'platform'
}
const reason=(e:unknown)=>String(e instanceof Error?e.message:e).slice(0,300)||'技术异常'
const blockedRead=new Set(['unfollow','end','publish','company','send','greetById','followUp','follow','message','reply_comment','dm_comment_user'])

// 所有参数都从已编译的单项动作生成。协议不提供任意脚本、任意点击、文件名或空间选择。
export class TaskTools {
  private memory=new Map<string,any>()
  private stopDetail=''
  private stopping?:ReturnType<typeof stopKind>
  private closed=false
  private retained=false
  private budgetStop=''
  private identityIssue=''
  private checkTransport=false
  private identityPending=false
  get technicalCheck(){return this.checkTransport && !!this.identityIssue && !this.identityPending}
  private mismatchDetail=''
  get unfollowVerified(){return this.memory.get('owner')===this.port.order.account.account && !this.identityIssue}
  get needsIdentityReview(){return !!this.identityIssue}
  preserve() { this.retained=true }
  // record 只标记已结清的首信。下一次 EGO 切换目标时再核实页面并回收。
  markSkipped(target:string) {
    if(mutualSkip(this.port.order))this.memory.set('failed:'+target,true)
  }
  updateWorkQuota({noteId,confirmed,pending}:{noteId:string;confirmed:number;pending:number}) {
    const key='work:'+noteId
    this.memory.set(key,{...this.memory.get(key),quota:{confirmed,pending}})
  }
  constructor(private port:Port){}
  private targetIssue(code:string) {
    const kind=this.port.order.task.kind
    if(isUnfollow(kind)) return ['restrictedTarget','targetPageMissing','targetHomeChanged'].includes(code)
    if(handlesOnWork(kind)) return ['restrictedTarget','targetPageMissing','targetHomeChanged'].includes(code)
    return (kind==='dy_mutual'||kind==='xhs_mutual') &&
      ['followReverted','followUnverified','restrictedTarget','targetPageMissing','targetHomeChanged'].includes(code)
  }
  // 从响应到达时开始计时，不把网络往返或本机时钟跳变计入现场经过时间。
  private evidenceAt=Date.now
  private async guard(work?:WorkQuery) {
    const {check,local,signal,order}=this.port
    signal.throwIfAborted()
    const status=await check(work)
    requireFact(!status.control && status.status==='running' && !this.stopping && !this.budgetStop && !this.closed,'本轮已暂停或结束')
    if(Number.isSafeInteger(status.serverAt)) {
      const start=performance.now()
      this.evidenceAt=()=>status.serverAt+Math.floor(performance.now()-start)
    }
    order.stats=status.stats
    if(status.channel) this.memory.set('channelAvailable',status.channel.available)
    local()
    return status
  }
  private async invoke(op:string,args:Result={}) {
    const social=isSocialTask(this.port.order.task.kind)
    const checking=social && (op==='check'||op==='mutual_user' && args.step==='check')
    if(checking)this.checkTransport=false
    try {
      const result=await this.port.tool(op,args)
      if(checking && (result.stop || result.risk || Object.hasOwn(platformStops,result.platformAlert))) {
        this.stopping=stopKind(result)??'platform'
        throw new ActionFailure(result.platformAlert||result.code||'platformBlocked')
      }
      if(result.code==='primaryNavigationPending' && !result.stop && !result.risk && !result.platformAlert)
        throw new ActionFailure(result.code,'主标签加载中，请先只读 check 核实原账号',notSubmitted(result))
      if((this.port.order.task.kind==='xhs_mutual'||isXhsCommentTask(this.port.order.task.kind)) && ['opsLimit','writesLimit','budgetExceeded'].includes(result.code) &&
        !result.stop && !result.risk) throw new ActionFailure(result.code,result.code,true)
      if(checking && !result.ok && result.code && !result.risk && !result.stop && !result.platformAlert)
        throw new ActionFailure(result.code,result.identityDetail||result.code,notSubmitted(result))
      if(result.code==='identityUncertain' && !result.stop && !result.risk && !result.platformAlert) throw new ActionFailure('identityUncertain',result.identityDetail||'登录身份待核实',notSubmitted(result))
      if(!stopKind(result) && checking){
        const self=result.self_user_id||result.identity
        if(!result.ok || !self || (result.self_user_id && result.identity && result.self_user_id!==result.identity))
          throw new ActionFailure('identityUncertain')
        if(self!==this.port.order.account.account) throw new ActionFailure('accountMismatch')
      }
      // 已取得业务回执时保留验收证据，同时冻结后续动作。
      if(Object.hasOwn(platformStops,result.platformAlert) && !this.targetIssue(result.platformAlert)) {
        this.stopping='platform'
        this.stopDetail=platformStops[result.platformAlert]
      }
      if(this.targetIssue(result.code) && !result.risk && !result.stop && !result.sent && !result.posted)
        throw new ActionFailure(result.code,result.code,notSubmitted(result))
      if(!this.targetIssue(result.code) || result.stop || result.risk) this.stopping??=stopKind(result)
      if(Object.hasOwn(platformStops,result.code) && (!this.targetIssue(result.code) || result.stop || result.risk)) {
        this.stopDetail=platformStops[result.code]
        throw new ActionFailure(result.code,this.stopDetail,notSubmitted(result))
      }
      return result
    } catch(e) {
      if(e instanceof ActionFailure) {
        if(checking && e.code==='followProbeCapacity' && this.port.order.task.kind==='dy_mutual')
          throw new ActionFailure(e.code,'复核页已满，使用 check 指定本轮已知页面 label 核实，不关闭未决页面',true)
        if((this.port.order.task.kind==='xhs_mutual'||isXhsCommentTask(this.port.order.task.kind)) && ['opsLimit','writesLimit','budgetExceeded'].includes(e.code)) {
          this.preserve()
          this.budgetStop=e.code
          throw e
        }
        if(this.targetIssue(e.code) && !this.stopping) throw e
        this.stopping??=stopKind({code:e.code})
        if(e.code==='spaceUnverified')this.stopDetail='无法核实原空间归属，保留现场待人工核查'
        if(Object.hasOwn(platformStops,e.code)) this.stopDetail=platformStops[e.code]
        if(this.stopping==='identity') {
          this.identityIssue=''
          if(e.code==='accountMismatch') this.mismatchDetail=reason(e)
        }
        const primaryPending=e.code==='primaryNavigationPending'
        if(!this.stopping && (primaryPending||e.code==='identityUncertain'||checking)){
          this.checkTransport=social && (checking || primaryPending) &&
            /^(primaryNavigationPending|executorError|technicalTimeout|spaceConnectionTimeout|network_?error|network|timeout|ECONNRESET|ETIMEDOUT|ECONNREFUSED|pageNotReady|pageLoadTimeout|pageAccessFailed|pageOpenFailed|identityNotReady)$/i.test(e.code)
          if(social && !this.checkTransport)this.identityPending=true
          if(!this.checkTransport || !this.identityIssue)this.identityIssue=e.message
          if(args.finalCheck && !this.checkTransport && (!handlesOnWork(this.port.order.task.kind) || e.code==='identityUncertain')) this.stopping='identity'
        }
      }
      throw e
    }
  }
  private read:Tool=async(op,args={})=>{
    requireFact(!blockedRead.has(op) && (op!=='mutual_user'||['check','search_batch','scan','scroll_results','open_home','verify_follow','leave_home','open_chat','read_chat','close_chat'].includes(String(args.step))),'读取工具不能写入')
    await this.guard()
    try {return await this.invoke(op,args)}
    catch(error) {
      // 仅自动重读通信失败的身份检查。再次请求授权，绝不重放写动作或普通业务工具。
      if(this.stopping || !this.checkTransport || !(error instanceof ActionFailure) || error.code==='followProbeCapacity' ||
        !(op==='check' || op==='mutual_user' && args.step==='check')) throw error
      await this.guard()
      return this.invoke(op,args)
    }
  }
  private write:ActionContext['write']=async(spec,op,args,observe)=>{
    const {binding,order,journal,reserve,report,local}=this.port
    const query=handlesOnWork(order.task.kind) && spec.noteId ? {noteId:spec.noteId,users:[spec.target],
      ...(isXhsCommentTask(order.task.kind) && {commentIds:[spec.commentId!],preFollow:spec.action==='follow'})} : undefined
    const status=await this.guard(query)
    requireFact(!this.identityIssue,'登录身份待核实，禁止写入')
    requireFact(status.allowed.includes(spec.action),'本轮没有当前写入权限')
    requireFact(!this.memory.has('restricted:'+spec.target),'对方受限，本轮跳过该对象')
    const intent=intentSchema.parse({...spec,account:order.account.account,profile:order.account.profile,operationId:crypto.randomUUID()})
    const rejection=outreachError(order,intent)
    if(rejection) throw Error('未提交，获客文案审核未通过。'+rejection)
    const skip=(detail:string)=>({result:'notSubmitted',skipped:true,skipTarget:true,continueNext:true,detail})
    const conflict=(work:Status['work'])=>{
      if(!work) return
      this.updateWorkQuota(work)
      const limit=Number(order.policy?.limits.maxPerWork??order.task.params.perNoteLimit??(order.task.kind==='dy_comment_dm'?10:dyPerWorkDefault))
      if(work.locked || work.confirmed+work.pending>=limit)
        return {...skip('该作品受保护或额度已占用，请换作品'),skipWork:true}
      if(work.blocked.includes(intent.target)) return skip('该对象已有联系或未决操作，请继续下一位')
    }
    const unavailable=conflict(status.work)
    if(unavailable) return unavailable
    let row:ReturnType<OperationJournal['begin']>,permit:Permission
    try {
      row=journal.begin(order,binding,intent)
      permit=await reserve(intent)
    } catch(e) {
      // 同机独占或异机登记可能先一步成功。只有提交前明确冲突才跳过，网络异常仍由日志对账。
      if(mutualSkip(order) && e instanceof Error && (/本机已有私信或保护|本机存在历史或未决操作/.test(e.message) ||
        (e.cause as {code?:string}|undefined)?.code==='EEXIST')) return skip('此目标已有历史，跳过并继续下一位')
      if(isXhsCommentTask(order.task.kind) && e instanceof Error && /本机或项目已有|本机已有私信或保护|本机存在历史或未决操作/.test(e.message)) return skip(e.message)
      if(query && e instanceof Error) {
        if((e.cause as {code?:string}|undefined)?.code==='EEXIST') return skip('本机已占用该对象，请继续下一位')
        if('rejected' in e && e.rejected) {
          const raced=conflict((await this.guard(query)).work)
          if(raced) return raced
        }
      }
      throw e
    }
    const registered=performance.now()
    const base={operationId:intent.operationId,target:intent.target,account:intent.account,eventId:crypto.randomUUID()}
    let observation:Observation={result:'unknown',detail:'提交后未能取得足够证据'}
    let invoked=false, observing=false, raw:Result={}
    try {
      await this.guard()
      row.arm(permit)
      local()
      invoked=true
      try { raw=await this.invoke(op,args) }
      catch(e) {
        if(spec.action!=='follow' || this.stopping || (e instanceof ActionFailure && e.beforeSubmit)) throw e
        raw={code:e instanceof ActionFailure?e.code:reason(e),target:intent.target}
        if(raw.code==='restrictedTarget') this.memory.set('restricted:'+intent.target,true)
      }
      observing=true
      observation=notSubmitted(raw)?{result:'notSubmitted',detail:reason(raw.diagnostic||raw.code||'提交前取消')}:
        await observe(raw)
    } catch(e) {
      if(e instanceof ActionFailure && e.code==='ownershipMismatch') this.stopping='workspace'
      if(e instanceof ActionFailure && handlesOnWork(order.task.kind)) {
        raw={code:e.code,beforeSubmit:e.beforeSubmit,chatLabel:e.chatLabel}
        // 编辑后出现技术问题，无法证明草稿已清理。保留现场，不把它升级为整单停止。
        if(/draft|editor|focus|button|sendNotPressed|controlChanged/i.test(e.code)) this.preserve()
      }
      if(e instanceof ActionFailure && e.code==='identityUncertain') raw={code:e.code,beforeSubmit:e.beforeSubmit,chatLabel:e.chatLabel}
      if(e instanceof ActionFailure && /^followProbe/.test(e.code) && spec.action==='follow')
        raw={code:e.code,beforeSubmit:!observing && e.beforeSubmit}
      if(e instanceof ActionFailure && this.targetIssue(e.code)) raw={code:e.code,beforeSubmit:!observing && e.beforeSubmit}
      // 只读复核的 beforeSubmit 不能证明此前的实际点击没有发生。
      observation={result:!invoked || (!observing && e instanceof ActionFailure && e.beforeSubmit)?'notSubmitted':'unknown',detail:reason(e)}
    }
    const issue=raw.platformAlert||raw.code
    if(spec.action==='unfollow' && observation.result==='unknown') this.preserve()
    if(handlesOnWork(order.task.kind) && (raw.entered || raw.draft || raw.preserveDraft || raw.canceled===false))
      this.preserve()
    if(['restrictedTarget','targetPageMissing','targetHomeChanged'].includes(issue) && this.targetIssue(issue) && !this.stopping) {
      if(issue==='restrictedTarget') this.memory.set('restricted:'+intent.target,true)
      else this.memory.delete('home:'+intent.target)
      if(observation.result==='unknown' && spec.action==='follow') observation.code=issue==='targetHomeChanged'?'followUnverified':issue
      observation.detail=(issue==='restrictedTarget'?'限制明确指向对方':issue==='targetHomeChanged'?'目标主页已变化':'单个目标标签已消失')+
        '，跳过该对象，不重试 · '+observation.detail
    }
    if(spec.action==='follow' && observation.result==='unknown' && !observation.code &&
        (order.task.kind==='dy_mutual'||order.task.kind==='xhs_mutual'||order.task.kind==='xhs_comment_dm')) {
      const home=this.memory.get('home:'+intent.target)
      if(issue==='identityUncertain' && this.identityPending && ['dy_mutual','xhs_mutual'].includes(order.task.kind) && !this.stopping && observing && !this.port.signal.aborted &&
        this.memory.get('self')===intent.account && home?.target===intent.target && home.label && home.label===args.label){
        observation.code='followIdentityPending'
        observation.detail+=' · 登录资料待核实，冻结写入。只读 check 后复核原关注，禁止补点'
      } else if(this.stopping || this.identityIssue || !observing || this.port.signal.aborted || mutualSkip(order) && raw.target && raw.target!==intent.target) observation.code='followContextLost'
      else {
        observation.code='followUnverified'
        observation.detail+=mutualSkip(order)?' · 跳过该目标，不补点、不发信':' · 该目标关注未决占一格，禁止补点和发私信，继续其他目标'
      }
    }
    if(mutualSkip(order) && spec.action==='message' && observation.result==='unknown'){
      if(this.stopping || this.identityIssue || this.port.signal.aborted || !observing || raw.target!==intent.target)
        observation.code='messageContextLost'
      else if(!observation.code){
        observation.code='messageUnverified'
        observation.detail=observation.detail.replace('保留未决','跳过该目标')
      }
    }
    const at=permit.at===undefined?this.evidenceAt():permit.at+Math.floor(performance.now()-registered)
    const parsed=proofSchema.safeParse({...observation,...base,at})
    const proof:Proof=parsed.success?parsed.data:{...base,at,result:'unknown',detail:'现场证据格式异常，保留未决保护'}
    row.result(proof)
    const ack=await report({type:'proof',proof})
    if(ack.channel) this.memory.set('channelAvailable',ack.channel.available)
    if(spec.action==='follow' && ack.followRollbacks?.ended && ack.status==='stopped')
      return {operationId:proof.operationId,result:ack.accepted,receipt:raw,detail:proof.detail,
        followRollbacks:ack.followRollbacks,scope:'order',stopped:true,continueNext:false,advice:ack.message}
    return {operationId:proof.operationId,result:ack.accepted,detail:proof.detail,receipt:raw,
      ...(ack.accepted==='skipped' && {skipped:true,...(mutualSkip(order)&&{skipTarget:true}),continueNext:!this.stopping&&!this.identityIssue}),
      ...(spec.action==='unfollow' && ack.accepted!=='confirmed' && {skipTarget:true,continueNext:!this.stopping&&!this.identityIssue}),
      ...((raw.skipTarget && proof.result==='notSubmitted' || this.memory.has('restricted:'+intent.target) || issue==='targetPageMissing' || issue==='targetHomeChanged' || proof.observed==='rejected' ||
        proof.code==='followUnverified' && ack.accepted==='unknown') && {skipTarget:true})}
  }
  async execute(name:string,input:unknown) {
    const {order,report}=this.port
    const reviewable=handlesOnWork(order.task.kind)
    const actions:Actions={...generic,...adapters(order)[order.task.kind]}
    requireFact(Object.hasOwn(actions,name) && permitted(order,name),'本单没有此工具')
    if(this.identityIssue) requireFact(['check','observe','wait','read_chat','list_pages'].includes(name),
      '身份暂未确认，已冻结写入。只读复核后使用 check，一致才可继续，最终无法核实使用 check({final:true}) 或停止')
    if(isXhsCommentTask(order.task.kind) && this.memory.has('closeOnly'))
      requireFact(['check','observe','wait','list_pages','close_note'].includes(name),'作者未核实，仅允许确认关闭原笔记')
    const tool=actions[name]
    const data=tool.schema.parse(input)
    const status=await this.guard()
    if(status.identityReview && isSocialTask(order.task.kind)) {
      this.identityPending=true
      requireFact(['check','observe','wait','read_chat','list_pages'].includes(name),'身份待复核，已冻结写入')
    }
    const args=data as Result
    const review=name==='review_follow'||name==='review_message'||name==='review_comment'
    const target=review?status.pending.find(p=>p.operationId===args.operationId)?.target:
      args.target||(reviewable && this.memory.get('session:'+args.commentId)?.user)||this.memory.get('current')?.comments?.get(args.commentId)?.user_id
    const diagnostic=async(kind:'recipient'|'chat'|'editor'|'control'|'receipt'|'reply',verified:boolean)=>{
      if(!target || this.stopping || this.closed || (verified && !status.diagnostics?.includes(kind))) return
      await report({type:'diagnostic',target,kind,verified})
    }
    const classify=async(issue:string)=>{
      if(reviewable && (this.identityIssue || /^(page|profileOpen|contactInterrupted|timeout|site_?changed)/i.test(issue))) return
      if(name==='comment') {
        if(order.task.kind==='xhs_leads' && !/^(replyIconMissing|replyBarMissing|editorMissing|submitFailed|controlUnavailable)$/.test(issue)) return
        if(order.task.kind==='dy_comment' && !/^(?:editorMissing|controlUnavailable|clickFailed|replyControlMissing|sendButtonMissing)$/i.test(issue)) return
        return diagnostic('reply',false)
      }
      if(!['open_chat','read_chat','message'].includes(name) && !(name==='inspect_comment_user' && args.diagnostic)) return
      if(isCommentOutreach(order.task.kind) && (name==='read_chat'||issue==='inboxOnly'||issue==='targetMismatch')) return
      if(order.task.kind==='dy_mutual'||order.task.kind==='xhs_mutual'||isCommentOutreach(order.task.kind)) {
        if(name==='read_chat' && issue==='chatUnavailable') return
        if(!isCommentOutreach(order.task.kind) && /^(chatIdentityUnknown|recipientUnknown)$/i.test(issue)) return
        if(/^(chatIdentityUnknown|recipientMismatch|targetMismatch|chatMismatch|recipientUnknown)$/i.test(issue))
          return diagnostic('recipient',false)
        const editor=/^editor(?:Missing|Unavailable|Obstructed|Disabled|NotFound)$/i.test(issue)
        const send=/^(?:button|control|sendButton)(?:Missing|Unavailable|Failed|Obstructed|Disabled|NotFound)$/i.test(issue)
        if(editor || send || /^(editorChanged|editorFocusFailed|sendButtonOutsideViewport)$/i.test(issue)) {
          await diagnostic('chat',true)
          await diagnostic('recipient',true)
          if(send || issue==='sendButtonOutsideViewport') await diagnostic('editor',true)
          if(send) return diagnostic('control',false)
          if(editor || order.task.kind==='xhs_comment_dm' && /^(editorChanged|editorFocusFailed)$/.test(issue))
            return diagnostic('editor',false)
          return
        }
        if(order.task.kind==='xhs_comment_dm' && issue==='chatOpenFailed' ||
          /^(chatUnavailable|chatTimeout|technicalTimeout|timeout|SITE_CHANGED)$/i.test(issue) ||
          (issue==='inboxOnly' && order.task.kind!=='dy_mutual')) return diagnostic('chat',false)
        return
      }
      if(/IdentityUnknown|Mismatch/i.test(issue)) await diagnostic('recipient',false)
      else if(/editor|button|click|control|obstructed|unverified/i.test(issue)) await diagnostic('control',false)
      else if(/chatUnavailable|inboxOnly|timeout|SITE_CHANGED/i.test(issue)) await diagnostic('chat',false)
    }
    try {
      const r=await tool.run({order,preserve:()=>this.preserve(),localHistory:target=>{
        const flags=this.port.journal.protection(order,target)
        return !!(flags.follow||flags.message)
      },evidenceAt:()=>this.evidenceAt(),onWait:this.port.onWait,memory:this.memory,read:this.read,write:this.write,report,status:this.port.check},data)
      if((reviewable || mutualSkip(order)) && (r.draft || r.skip==='draft' || r.skip==='draftMismatch' || r.receipt?.entered && !r.receipt?.canceled ||
        ['draft','draftMismatch','historyAfterInput'].includes(r.receipt?.skip))) this.preserve()
      if(name==='check' && r.ok && (r.self_user_id||r.identity)===order.account.account) {
        if(this.identityPending || status.identityReview) await report({type:'progress',identityReview:false,message:'登录身份复核一致，已解除身份暂停'})
        this.identityPending=false
        this.identityIssue=''
        this.checkTransport=false
      }
      if(name==='message' && ((order.task.kind==='dy_mutual'||order.task.kind==='xhs_mutual') && r.receipt?.target===target ||
        isCommentOutreach(order.task.kind) && target && (r.receipt?.target?.user_id===target||r.receipt?.target===target))) {
        const refusal=r.receipt.code==='recipientRejected' && r.receipt.rejected && ['failed','skipped'].includes(r.result)
        const stage=r.receipt.skip||r.receipt.code
        if(refusal || ['history','draft','draftMismatch','chatReadOnly'].includes(stage)) {
          await diagnostic('chat',true)
          await diagnostic('recipient',true)
          if(refusal || stage==='draft' || stage==='draftMismatch') await diagnostic('editor',true)
          if(refusal) await diagnostic('control',true)
        }
      }
      if(r.result==='unknown' && !r.skipTarget && ['message','comment'].includes(name))
        await diagnostic('receipt',false)
      else if(name==='dismiss_inbox' && r.dismissed) await diagnostic('chat',true)
      else if(order.task.kind==='xhs_comment_dm' && (['open_chat','read_chat'].includes(name) ||
        name==='inspect_comment_user' && args.diagnostic) && r.target===target && r.matched && r.chatLabel) {
        await diagnostic('chat',true)
        await diagnostic('recipient',true)
        if(!r.readOnly && r.editorVisible) {
          await diagnostic('editor',true)
          if(r.enterReady && !r.draft) await diagnostic('control',true)
        }
      } else if(order.task.kind!=='xhs_comment_dm' && ['open_chat','read_chat'].includes(name) && (r.opened||r.matched||r.identityVerified)) {
        await diagnostic('chat',true)
        await diagnostic('recipient',true)
        if(!r.readOnly && (r.editorVisible || r.sendVisible || r.opened && order.task.kind==='dy_mutual'))
          await diagnostic('editor',true)
        if(!r.readOnly && (r.sendVisible||r.enterReady)) await diagnostic('control',true)
      } else if(name==='read_comments' && r.comments?.some((x:Result)=>x.user_id && x.replyable===true)) {
        const c=r.comments.find((x:Result)=>x.user_id && x.replyable===true)
        if(status.diagnostics?.includes('reply')) await report({type:'diagnostic',target:c.user_id,kind:'reply',verified:true})
      } else if(!r.skipTarget && (r.result==='notSubmitted' || r.skip)) {
        const issue=String(r.receipt?.skip||r.receipt?.code||r.skip||r.code||r.detail||'')
        if(!/history|draft$|no_entry|alreadyAnswered|commentClosed/i.test(issue)) await classify(issue)
      }
      return r
    } catch(e) {
      if(e instanceof ActionFailure && this.targetIssue(e.code) && !target && isXhsCommentTask(order.task.kind) && !this.stopping) {
        return {code:e.code,scope:'page',skipped:true,continueNext:true,detail:'当前对象不可用，核对页面后选择其他对象'}
      }
      if(e instanceof ActionFailure && this.targetIssue(e.code) && !target && isDyCommentTask(order.task.kind) && !this.stopping) {
        return {code:e.code,scope:'page',skipped:true,continueNext:true,detail:'当前页面的对象不可用，可切换作品或重新核对页面'}
      }
      if(e instanceof ActionFailure && this.targetIssue(e.code) && target && !this.stopping) {
        if(e.code==='restrictedTarget') this.memory.set('restricted:'+target,true)
        if(e.code==='targetPageMissing'||e.code==='targetHomeChanged'){
          this.memory.delete('home:'+target)
          this.memory.delete('review:'+target)
        }
        await report({type:'progress',message:'对象单独处理 · '+e.code+' · 不补点、不重发'})
        return {target,code:e.code,skipTarget:true,reviewOnly:true,scope:'target',continueNext:true,
          ...(review && {operationId:args.operationId,result:'unknown'})}
      }
      if(e instanceof ActionFailure) {
        await classify(e.code)
        // 仅按动作是否只读区分。风险与身份问题已在 invoke 中单独处理。
        if(reviewable && !this.stopping && !this.identityIssue &&
          ['open_note','read_comments','scroll_comments','scroll_results','expand_replies','list_notes','search','open_chat','read_chat','list_pages','observe'].includes(name)) {
          const page=e.code==='pageLimit'
          return {ok:false,code:e.code,scope:page?'workspace':target?'target':'page',continueNext:true,
            detail:e.message,advice:e.code==='searchDetailOpen'?isXhsCommentTask(order.task.kind)?
              '在途、草稿、风险、身份存疑或无法定位原评时保留。来源可复核的未知结果可 close_note 后重读，未决不重发':
              '先核对当前详情。无未决、草稿时可用 close_note 收起，重读结果后换词':page?'用 list_pages 查看现场，自主释放已处理且无草稿和未决的页面':
              '本次读取未完成，可重新观察、切换作品或更换方向，不据此登记空作品'}
        }
      }
      throw e
    } finally {
      if(this.stopping && !this.closed) await report({type:'incident',kind:this.stopping,
        ...(this.stopping==='platform' && ['dy_mutual','xhs_mutual'].includes(this.port.order.task.kind) && {origin:'ego' as const}),
        ...(this.stopDetail===platformStops.greetingLimit && {greetingLimit:true as const}),message:'EGO 已强制停止 · '+
        (this.stopDetail || (this.stopping==='identity'?(this.identityIssue?'最终无法核实登录身份 · '+this.identityIssue:
          '确认登录身份不符'+(this.mismatchDetail?' · '+this.mismatchDetail:'')):this.stopping))})
      else if(this.budgetStop && !this.closed) await report({type:'end',cause:'limit',message:'执行技术预算已用尽，保留现场 · '+this.budgetStop})
      else if(this.identityIssue && !this.closed && !['wait','observe'].includes(name))
        await report({type:'progress',...(this.identityPending && {identityReview:true}),message:'暂停写入，等待只读复核 · '+this.identityIssue})
    }
  }
  async close() {
    if(this.closed) return
    this.closed=true
    if(!this.retained && !this.stopping && !this.identityIssue) await this.port.tool('end')
  }
}
