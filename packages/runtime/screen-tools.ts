import {z} from 'zod'
import {action,type ActionContext,type Actions} from './task-tools.ts'
import {requireFact} from '../core/operations.ts'
import {screenCriteria} from '../core/accounts.ts'
import {reason} from './lead-tools.ts'
import {secondSentence} from '../core/recruitment.ts'

const resId=z.string().regex(/^[\w.:-]{1,256}$/)
function candidate(ctx:ActionContext,id:string) {
  const card=ctx.memory.get('card:'+id)
  requireFact(card?.name && card.job,'本轮未核实该候选人及岗位')
  return {resId:id,name:card.name,job:card.job,detailLabel:card.label}
}
export const screen:Actions={
  quota:action('核实账号和当前主动沟通额度',{},async ctx=>{
    const r=await ctx.read('quota')
    ctx.memory.set('quota',r.quota)
    return r
  }),
  scan:action('读取指定映射岗位的候选人卡片和额度',{job:z.string().min(1).max(300).optional(),limit:z.int().min(1).max(100)},async(ctx,{job,limit})=>{
    const p=ctx.order.task.params
    const {title}=screenCriteria(p)
    requireFact(!job || (Object.hasOwn(p.companies as object,job) && (!title || title===job)),'指定岗位超出本单范围')
    const result=await ctx.read('scan',{job:job||title||undefined,limit,onlyNew:true})
    requireFact(Object.hasOwn(p.companies as object,result.job) && (!title || title===result.job) && (!job || job===result.job),
      '岗位与账号映射不一致')
    ctx.memory.set('quota',result.quota)
    for(const row of result.cards) if(row.resId && row.name) ctx.memory.set('card:'+row.resId,{name:row.name,job:result.job})
    return {...result,criteria:p.criteria}
  }),
  resume:action('按候选人编号核实并读取简历',{resId},async(ctx,{resId})=>{
    const args=candidate(ctx,resId)
    const card=ctx.memory.get('card:'+resId)
    if(!card.label) card.label=(await ctx.read('open',args)).label
    const r=await ctx.read('read',{...args,detailLabel:card.label})
    requireFact(r.resume?.name?.replace(/\s+/g,'')===card.name.replace(/\s+/g,''),'简历姓名不符')
    await ctx.report({type:'read',key:resId,summary:'核实候选人和简历'})
    return r
  }),
  close:action('关闭授权候选人的详情页',{resId},async(ctx,{resId})=>{
    const args=candidate(ctx,resId)
    requireFact(args.detailLabel,'无已核实的简历页')
    const r=await ctx.read('close',args)
    delete ctx.memory.get('card:'+resId).label
    return r
  }),
  greet:action('核对主动额度，按匹配依据首次开聊，不含第二句',{resId,reason},async(ctx,{resId,reason})=>{
    const args=candidate(ctx,resId)
    const quota=ctx.memory.get('quota')
    requireFact(Number.isSafeInteger(quota) && quota>0,'主动沟通额度不足或未知')
    const r=await ctx.write({action:'greet',target:resId,job:args.job,quota,recipient:args.name,reason},
      'greetById',args,r=>r.greeted && r.resId===resId && r.job===args.job && /继续沟通|已沟通/.test(r.buttonAfter)?
        {result:'confirmed',job:args.job,observed:'greeted',detail:'已核实首次开聊及按钮变化',
          quotaAfter:Number.isSafeInteger(r.quotaAfter)&&r.quotaAfter>=0?r.quotaAfter:undefined}:
        {result:'unknown',detail:'无法核实开聊结果'})
    if(r.result==='confirmed') {
      ctx.memory.get('card:'+resId).label=r.receipt.label
      ctx.memory.set('quota',r.receipt.quotaAfter)
    }
    return r
  }),
  followUp:action('仅对本单核实的新开聊对象发送另行授权的固定第二句',{resId,reason},async(ctx,{resId,reason})=>{
    const args=candidate(ctx,resId)
    requireFact(args.detailLabel,'原会话详情已关闭')
    const text=secondSentence(ctx.order.task.params,args.job)
    return ctx.write({action:'followUp',target:resId,job:args.job,recipient:args.name,text,reason},
      'followUp',{...args,text},r=>r.sent && r.resId===resId && r.job===args.job?
        {result:'confirmed',job:args.job,outgoing:true,observed:'persisted',text,detail:'同一会话核实本方第二句'}:
        {result:'unknown',detail:'后续消息待核实'})
  }),
}
