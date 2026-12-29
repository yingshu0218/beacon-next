import { z } from 'zod'
import { dyMutualActions, xhsMutualActions } from './mutual-tools.ts'
import { post } from './post-tools.ts'
import { screen } from './screen-tools.ts'
import { chat } from './chat-tools.ts'
import { leads,dyComments, xhsComments,dyCommentMessages,xhsCommentMessages } from './comment-tools.ts'
import { setTimeout as delay } from 'node:timers/promises'
import type { Order } from '../core/model.ts'
import { intentSchema, proofSchema, requireFact, type Intent, type Proof } from '../core/operations.ts'
import type { TaskEventBody, TaskBinding, taskStatus } from '../core/task-protocol.ts'
import type { OperationJournal } from './operation-journal.ts'
import { ActionFailure, notSubmitted, type Result, type Tool } from './ego.ts'

type Status=ReturnType<typeof taskStatus> & {accepted?:string}
type Permission={operationId:string;keys:string[];deadline:number}
type Spec=Omit<Intent,'operationId'|'account'|'profile'>
export type Observation=Omit<Proof,'eventId'|'operationId'|'account'|'target'|'at'>
export type Port={
  binding:TaskBinding
  order:Order
  journal:OperationJournal
  signal:AbortSignal
  check:()=>Promise<Status>
  local:()=>void
  reserve:(intent:Intent)=>Promise<Permission>
  report:(body:TaskEventBody)=>Promise<Status>
  tool:Tool
  onWait?:(start:number,end:number,planned:number)=>void
}
export type ActionContext={
  order:Order
  memory:Map<string,any>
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
function adapters():Partial<Record<Order['task']['kind'],Actions>> {
  return {dy_mutual:dyMutualActions,xhs_mutual:xhsMutualActions,dy_leads:leads,dy_comment:dyComments,xhs_leads:xhsComments,
    dy_comment_dm:dyCommentMessages,xhs_comment_dm:xhsCommentMessages,post,screen,chat}
}
export function toolInventory() {
  return Object.fromEntries(Object.entries(adapters()).map(([kind,tools])=>[kind,Object.fromEntries(
    Object.entries({...generic,...tools}).map(([name,t])=>[name,{description:t.description,input:z.toJSONSchema(t.schema,{io:'input'})}])
  )]))
}
export function actionCatalog(order:Order) {
  const actions=adapters()[order.task.kind]
  if(!actions) return {}
  return Object.fromEntries(Object.entries({...generic,...actions}).filter(([name])=>permitted(order,name)).map(([key,value])=>
    [key,{description:value.description,input:z.toJSONSchema(value.schema,{io:'input'})}]))
}
function permitted(order:Order,name:string) {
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
  if(/spaceBusy|spaceUnavailable|spaceMismatch|profileMismatch|wrongSpace|wrongSite|ownership/i.test(code.replaceAll('_',''))) return 'workspace'
  if(/accountMismatch|wrongAccount|identityMismatch|accountChanged|identityChanged|SESSION_UNAVAILABLE/i.test(code)) return 'identity'
  if(/captcha|verification/i.test(code)) return 'captcha'
  if(/login|loggedOut/i.test(code)) return 'login'
  if(Object.hasOwn(platformStops,code) || result.risk || result.stop || /risk_?control|rate_?limit|platformBlocked|^blocked$|^stopped$|takeover/i.test(code)) return 'platform'
}
const reason=(e:unknown)=>String(e instanceof Error?e.message:e).slice(0,300)||'技术异常'
const blockedRead=new Set(['end','publish','company','send','greetById','followUp','follow','message','reply_comment','dm_comment_user'])

// 所有参数都从已编译的单项动作生成。协议不提供任意脚本、任意点击、文件名或空间选择。
export class TaskTools {
  private memory=new Map<string,any>()
  private stopDetail=''
  private stopping?:ReturnType<typeof stopKind>
  private closed=false
  private retained=false
  private budgetStop=''
  private identityIssue=''
  private mismatchDetail=''
  get needsIdentityReview(){return !!this.identityIssue}
  preserve() { this.retained=true }
  constructor(private port:Port){}
  private targetIssue(code:string) {
    const kind=this.port.order.task.kind
    return (kind==='dy_mutual'||kind==='xhs_mutual') &&
      ['followReverted','followUnverified','restrictedTarget','targetPageMissing','targetHomeChanged'].includes(code)
  }
  private async guard() {
    const {check,local,signal,order}=this.port
    signal.throwIfAborted()
    const status=await check()
    requireFact(!status.control && status.status==='running' && !this.stopping && !this.budgetStop && !this.closed,'本轮已暂停或结束')
    order.stats=status.stats
    local()
    return status
  }
  private async invoke(op:string,args:Result={}) {
    const checking=(op==='check'||args.step==='check') &&
      ['dy_mutual','xhs_mutual','dy_comment_dm','xhs_comment_dm'].includes(this.port.order.task.kind)
    try {
      const result=await this.port.tool(op,args)
      if(this.port.order.task.kind==='xhs_mutual' && ['opsLimit','writesLimit','budgetExceeded'].includes(result.code) &&
        !result.stop && !result.risk) throw new ActionFailure(result.code,result.code,true)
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
      if(this.targetIssue(result.code) && !result.risk && !result.stop)
        throw new ActionFailure(result.code,result.code,notSubmitted(result))
      this.stopping??=stopKind(result)
      if(Object.hasOwn(platformStops,result.code)) {
        this.stopDetail=platformStops[result.code]
        throw new ActionFailure(result.code,this.stopDetail,notSubmitted(result))
      }
      return result
    } catch(e) {
      if(e instanceof ActionFailure) {
        if(this.port.order.task.kind==='xhs_mutual' && ['opsLimit','writesLimit','budgetExceeded'].includes(e.code)) {
          this.preserve()
          this.budgetStop=e.code
          throw e
        }
        if(this.targetIssue(e.code)) throw e
        this.stopping??=stopKind({code:e.code})
        if(Object.hasOwn(platformStops,e.code)) this.stopDetail=platformStops[e.code]
        if(this.stopping==='identity') {
          this.identityIssue=''
          if(e.code==='accountMismatch') this.mismatchDetail=reason(e)
        }
        if(e.code==='identityUncertain'||(checking && !this.stopping)){
          this.identityIssue=e.message
          if(args.finalCheck) this.stopping='identity'
        }
      }
      throw e
    }
  }
  private read:Tool=async(op,args={})=>{
    requireFact(!blockedRead.has(op) && (op!=='mutual_user'||['check','search_batch','scan','scroll_results','open_home','verify_follow','leave_home','open_chat','read_chat','close_chat'].includes(String(args.step))),'读取工具不能写入')
    await this.guard()
    return this.invoke(op,args)
  }
  private write:ActionContext['write']=async(spec,op,args,observe)=>{
    const {binding,order,journal,reserve,report,local}=this.port
    const status=await this.guard()
    requireFact(!this.identityIssue,'登录身份待核实，禁止写入')
    requireFact(status.allowed.includes(spec.action),'本轮没有当前写入权限')
    requireFact(!this.memory.has('restricted:'+spec.target),'对方受限，本轮跳过该对象')
    const intent=intentSchema.parse({...spec,account:order.account.account,profile:order.account.profile,operationId:crypto.randomUUID()})
    const row=journal.begin(order,binding,intent)
    const permit=await reserve(intent)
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
      if(e instanceof ActionFailure && e.code==='identityUncertain') raw={code:e.code,beforeSubmit:e.beforeSubmit,chatLabel:e.chatLabel}
      if(e instanceof ActionFailure && this.targetIssue(e.code)) raw={code:e.code,beforeSubmit:!observing && e.beforeSubmit}
      // 只读复核的 beforeSubmit 不能证明此前的实际点击没有发生。
      observation={result:!invoked || (!observing && e instanceof ActionFailure && e.beforeSubmit)?'notSubmitted':'unknown',detail:reason(e)}
    }
    const issue=raw.platformAlert||raw.code
    if(['restrictedTarget','targetPageMissing','targetHomeChanged'].includes(issue) && this.targetIssue(issue) && !this.stopping) {
      if(issue==='restrictedTarget') this.memory.set('restricted:'+intent.target,true)
      else this.memory.delete('home:'+intent.target)
      if(observation.result==='unknown' && spec.action==='follow') observation.code=issue==='targetHomeChanged'?'followUnverified':issue
      observation.detail=(issue==='restrictedTarget'?'限制明确指向对方':issue==='targetHomeChanged'?'目标主页已变化':'单个目标标签已消失')+
        '，跳过该对象，不重试 · '+observation.detail
    }
    if(spec.action==='follow' && observation.result==='unknown' && !observation.code &&
        (order.task.kind==='dy_mutual'||order.task.kind==='xhs_mutual')) {
      if(this.stopping || this.identityIssue || !observing || this.port.signal.aborted) observation.code='followContextLost'
      else {
        observation.code='followUnverified'
        observation.detail+=' · 该目标关注未决占一格，禁止补点和发私信，继续其他目标'
      }
    }
    const at=Date.now()
    const parsed=proofSchema.safeParse({...observation,...base,at})
    const proof:Proof=parsed.success?parsed.data:{...base,at,result:'unknown',detail:'现场证据格式异常，保留未决保护'}
    row.result(proof)
    const ack=await report({type:'proof',proof})
    return {operationId:proof.operationId,result:ack.accepted,detail:proof.detail,receipt:raw,
      ...((this.memory.has('restricted:'+intent.target) || issue==='targetPageMissing' || issue==='targetHomeChanged' || proof.observed==='rejected' ||
        proof.code==='followUnverified' && ack.accepted==='unknown') && {skipTarget:true})}
  }
  async execute(name:string,input:unknown) {
    const {order,report}=this.port
    const dm=order.task.kind==='dy_comment_dm'||order.task.kind==='xhs_comment_dm'
    const actions:Actions={...generic,...adapters()[order.task.kind]}
    requireFact(Object.hasOwn(actions,name) && permitted(order,name),'本单没有此工具')
    if(this.identityIssue) requireFact(['check','observe','wait','read_chat','list_pages'].includes(name),
      '身份暂未确认，已冻结写入。只读复核后使用 check，一致才可继续，最终无法核实使用 check({final:true}) 或停止')
    const tool=actions[name]
    const data=tool.schema.parse(input)
    const status=await this.guard()
    const args=data as Result
    const review=name==='review_follow'||name==='review_message'
    const target=review?status.pending.find(p=>p.operationId===args.operationId)?.target:
      args.target||(dm && this.memory.get('session:'+args.commentId)?.user)||this.memory.get('current')?.comments?.get(args.commentId)?.user_id
    const diagnostic=async(kind:'recipient'|'chat'|'editor'|'control'|'receipt'|'reply',verified:boolean)=>{
      if(!target || this.stopping || this.closed || (verified && !status.diagnostics?.includes(kind))) return
      await report({type:'diagnostic',target,kind,verified})
    }
    const classify=async(issue:string)=>{
      if(dm && (this.identityIssue || /^(page|profileOpen|contactInterrupted|timeout|site_?changed)/i.test(issue))) return
      if(name==='comment') return diagnostic('reply',false)
      if(!['open_chat','read_chat','message'].includes(name)) return
      if(order.task.kind==='dy_mutual'||order.task.kind==='xhs_mutual') {
        if(name==='read_chat' && issue==='chatUnavailable') return
        if(/^(chatIdentityUnknown|recipientMismatch|targetMismatch|chatMismatch|recipientUnknown)$/i.test(issue))
          return diagnostic('recipient',false)
        const editor=/^editor(?:Missing|Unavailable|Obstructed|Disabled|NotFound)$/i.test(issue)
        const send=/^(?:button|control|sendButton)(?:Missing|Unavailable|Failed|Obstructed|Disabled|NotFound)$/i.test(issue)
        if(editor || send || /^(editorChanged|editorFocusFailed|sendButtonOutsideViewport)$/i.test(issue)) {
          await diagnostic('chat',true)
          await diagnostic('recipient',true)
          if(send || issue==='sendButtonOutsideViewport') await diagnostic('editor',true)
          if(send) return diagnostic('control',false)
          if(editor) return diagnostic('editor',false)
          return
        }
        if(/^(chatUnavailable|chatTimeout|technicalTimeout|timeout|SITE_CHANGED)$/i.test(issue) ||
          (issue==='inboxOnly' && order.task.kind!=='dy_mutual')) return diagnostic('chat',false)
        return
      }
      if(/IdentityUnknown|Mismatch/i.test(issue)) await diagnostic('recipient',false)
      else if(/editor|button|click|control|obstructed|unverified/i.test(issue)) await diagnostic('control',false)
      else if(/chatUnavailable|inboxOnly|timeout|SITE_CHANGED/i.test(issue)) await diagnostic('chat',false)
    }
    try {
      const r=await tool.run({order,onWait:this.port.onWait,memory:this.memory,read:this.read,write:this.write,report,status:this.port.check},data)
      if(name==='check' && r.ok && (r.self_user_id||r.identity)===order.account.account) {
        if(dm && this.identityIssue) await report({type:'progress',identityReview:false,message:'登录身份复核一致，已解除身份暂停'})
        this.identityIssue=''
      }
      if(name==='message' && (order.task.kind==='dy_mutual'||order.task.kind==='xhs_mutual') && r.receipt?.target===target) {
        const refusal=r.receipt.code==='recipientRejected' && r.receipt.rejected && r.result==='failed'
        const stage=r.receipt.skip||r.receipt.code
        if(refusal || ['history','draft','draftMismatch','chatReadOnly'].includes(stage)) {
          await diagnostic('chat',true)
          await diagnostic('recipient',true)
          if(refusal || stage==='draft' || stage==='draftMismatch') await diagnostic('editor',true)
          if(refusal) await diagnostic('control',true)
        }
      }
      if(r.result==='unknown' && !r.skipTarget && ['message','comment'].includes(name))
        await diagnostic(name==='message'?'receipt':'reply',false)
      else if(name==='dismiss_inbox' && r.dismissed) await diagnostic('chat',true)
      else if(['open_chat','read_chat'].includes(name) && (r.opened||r.matched||r.identityVerified)) {
        await diagnostic('chat',true)
        await diagnostic('recipient',true)
        if(!r.readOnly && (r.editorVisible || r.sendVisible || r.opened && order.task.kind==='dy_mutual'))
          await diagnostic('editor',true)
        if(!r.readOnly && (r.sendVisible||r.matched)) await diagnostic('control',true)
      } else if(name==='read_comments' && r.comments?.some((x:Result)=>x.user_id && x.replyable===true)) {
        const c=r.comments.find((x:Result)=>x.user_id && x.replyable===true)
        if(status.diagnostics?.includes('reply')) await report({type:'diagnostic',target:c.user_id,kind:'reply',verified:true})
      } else if(!r.skipTarget && (r.result==='notSubmitted' || r.skip)) {
        const issue=String(r.receipt?.skip||r.receipt?.code||r.skip||r.code||r.detail||'')
        if(!/history|draft$|no_entry|alreadyAnswered|commentClosed/i.test(issue)) await classify(issue)
      }
      return r
    } catch(e) {
      if(e instanceof ActionFailure && this.targetIssue(e.code) && target && !this.stopping) {
        if(e.code==='restrictedTarget') this.memory.set('restricted:'+target,true)
        if(e.code==='targetPageMissing'||e.code==='targetHomeChanged') this.memory.delete('home:'+target)
        await report({type:'progress',message:'对象单独处理 · '+e.code+' · 不补点、不重发'})
        return {target,code:e.code,skipTarget:true,reviewOnly:true,scope:'target',continueNext:true,
          ...(review && {operationId:args.operationId,result:'unknown'})}
      }
      if(e instanceof ActionFailure) await classify(e.code)
      throw e
    } finally {
      if(this.stopping && !this.closed) await report({type:'incident',kind:this.stopping,
        ...(this.stopDetail===platformStops.greetingLimit && {greetingLimit:true as const}),message:'EGO 已强制停止 · '+
        (this.stopDetail || (this.stopping==='identity'?(this.identityIssue?'最终无法核实登录身份 · '+this.identityIssue:
          '确认登录身份不符'+(this.mismatchDetail?' · '+this.mismatchDetail:'')):this.stopping))})
      else if(this.budgetStop && !this.closed) await report({type:'end',cause:'limit',message:'执行技术预算已用尽，保留现场 · '+this.budgetStop})
      else if(this.identityIssue && !this.closed && !['wait','observe'].includes(name))
        await report({type:'progress',...(dm && {identityReview:true}),message:'暂停写入，等待只读复核 · '+this.identityIssue})
    }
  }
  async close() {
    if(this.closed) return
    this.closed=true
    if(!this.retained && !this.stopping && !this.identityIssue) await this.port.tool('end')
  }
}
