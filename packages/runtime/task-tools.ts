import { z } from 'zod'
import { setTimeout as delay } from 'node:timers/promises'
import type { Order } from '../core/model.ts'
import { intentSchema, proofSchema, requireFact, type Intent, type Proof } from '../core/operations.ts'
import type { TaskEventBody, TaskBinding, taskStatus } from '../core/task-protocol.ts'
import type { OperationJournal } from './operation-journal.ts'
import { ActionFailure, notSubmitted, type Result, type Tool } from './ego.ts'

type Status=ReturnType<typeof taskStatus> & {accepted?:string}
type Permission={operationId:string;keys:string[];deadline:number}
type Spec=Omit<Intent,'operationId'|'account'|'profile'>
type Observation=Omit<Proof,'eventId'|'operationId'|'account'|'target'|'at'>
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
}
export type ActionContext={
  order:Order
  memory:Map<string,any>
  read:Tool
  report:Port['report']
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
  wait:action('附加技术等待，不改变 EGO 强制间隔',{ms:z.int().min(100).max(30000)},async({order},{ms})=>{
    await delay(Math.min(ms,Math.max(0,order.deadline-Date.now())))
    return {waited:ms}
  }),
}
const adapters:Partial<Record<Order['task']['kind'],Actions>>={}
export function actionCatalog(order:Order) {
  const actions=adapters[order.task.kind]
  if(!actions) return {}
  return Object.fromEntries(Object.entries({...generic,...actions}).map(([key,value])=>
    [key,{description:value.description,input:z.toJSONSchema(value.schema,{io:'input'})}]))
}

function stopKind(result:Result) {
  const code=String(result.code||'')
  if(/spaceBusy|spaceUnavailable|spaceMismatch|profileMismatch|wrongSpace|wrongSite|ownership/i.test(code.replaceAll('_',''))) return 'workspace'
  if(/accountMismatch|wrongAccount|identityMismatch|accountChanged|identityChanged/i.test(code)) return 'identity'
  if(/captcha|verification/i.test(code)) return 'captcha'
  if(/login|loggedOut/i.test(code)) return 'login'
  if(result.risk || result.stop || /riskControl|rateLimit|platformBlocked/i.test(code)) return 'platform'
}
const reason=(e:unknown)=>String(e instanceof Error?e.message:e).slice(0,300)||'技术异常'
const blockedRead=new Set(['end','publish','company','send','greetById','followUp','follow','message','reply_comment','dm_comment_user'])

// 所有参数都从已编译的单项动作生成。协议不提供任意脚本、任意点击、文件名或空间选择。
export class TaskTools {
  private memory=new Map<string,any>()
  private stopping?:ReturnType<typeof stopKind>
  private closed=false
  constructor(private port:Port){}
  private async guard() {
    const {check,local,signal,order}=this.port
    signal.throwIfAborted()
    const status=await check()
    requireFact(!status.control && status.status==='running' && !this.stopping && !this.closed,'本轮已暂停或结束')
    order.stats=status.stats
    local()
    return status
  }
  private async invoke(op:string,args:Result={}) {
    try {
      const result=await this.port.tool(op,args)
      this.stopping??=stopKind(result)
      return result
    } catch(e) {
      if(e instanceof ActionFailure) this.stopping??=stopKind({code:e.code})
      throw e
    }
  }
  private read:Tool=async(op,args={})=>{
    requireFact(!blockedRead.has(op) && (op!=='mutual_user'||['open_home','verify_follow','leave_home','profile','inspect'].includes(String(args.step))),'读取工具不能写入')
    await this.guard()
    return this.invoke(op,args)
  }
  private write:ActionContext['write']=async(spec,op,args,observe)=>{
    const {binding,order,journal,reserve,report,local}=this.port
    const status=await this.guard()
    requireFact(status.allowed.includes(spec.action),'本轮没有当前写入权限')
    const intent=intentSchema.parse({...spec,account:order.account.account,profile:order.account.profile,operationId:crypto.randomUUID()})
    const row=journal.begin(order,binding,intent)
    const permit=await reserve(intent)
    const base={operationId:intent.operationId,target:intent.target,account:intent.account,eventId:crypto.randomUUID()}
    let observation:Observation={result:'unknown',detail:'提交后未能取得足够证据'}
    let invoked=false, raw:Result={}
    try {
      await this.guard()
      row.arm(permit)
      local()
      invoked=true
      raw=await this.invoke(op,args)
      observation=notSubmitted(raw)?{result:'notSubmitted',detail:reason(raw.diagnostic||raw.code||'提交前取消')}:
        await observe(raw)
    } catch(e) {
      observation={result:!invoked || (e instanceof ActionFailure && e.beforeSubmit)?'notSubmitted':'unknown',detail:reason(e)}
    }
    const at=Date.now()
    const parsed=proofSchema.safeParse({...observation,...base,at})
    const proof:Proof=parsed.success?parsed.data:{...base,at,result:'unknown',detail:'现场证据格式异常，保留未决保护'}
    row.result(proof)
    const ack=await report({type:'proof',proof})
    return {operationId:proof.operationId,result:ack.accepted,detail:proof.detail,receipt:raw}
  }
  async execute(name:string,input:unknown) {
    const {order,report}=this.port
    const actions:Actions={...generic,...adapters[order.task.kind]}
    requireFact(Object.hasOwn(actions,name),'本单没有此工具')
    const tool=actions[name]
    const data=tool.schema.parse(input)
    await this.guard()
    try {
      return await tool.run({order,memory:this.memory,read:this.read,write:this.write,report},data)
    } finally {
      if(this.stopping && !this.closed) await report({type:'incident',kind:this.stopping,message:'EGO 已强制停止 · '+this.stopping})
    }
  }
  async close() {
    if(this.closed) return
    this.closed=true
    await this.port.tool('end')
  }
}
