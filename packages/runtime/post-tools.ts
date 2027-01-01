import {z} from 'zod'
import {action,type ActionContext,type Actions} from './task-tools.ts'
import {requireFact} from '../core/operations.ts'
import type {Result} from './ego.ts'
import {reason} from './lead-tools.ts'

const fields=['company','title','category','city','salary','years','edu','desc','agreement'] as const
function job(ctx:ActionContext) {
  const data=ctx.order.task.params.job as Result
  requireFact(data && /^[\w-]{1,80}$/.test(data.id),'岗位编号无效')
  for(const k of ['company','title','province','city','cityLabel','salaryMin','salaryMax','salaryMonths',
    'yearsMin','yearsMax','edu','desc']) requireFact(String(data[k]??'').trim(),'缺少授权字段 '+k)
  return data
}
function form(ctx:ActionContext) {
  requireFact(ctx.memory.has('prior'),'请先核实岗位表单和原有职位')
  return {job:job(ctx),category:ctx.memory.get('category')}
}
function publication(ctx:ActionContext) {
  const args=form(ctx)
  requireFact(fields.every(k=>ctx.memory.has(k)),'请先核对所有必填字段')
  return args
}
export const post:Actions={
  open_form:action('打开本轮授权岗位表单并核对现有岗位',{},async ctx=>{
    const r=await ctx.read('open_form',{job:job(ctx)})
    ctx.memory.clear()
    ctx.memory.set('prior',r.previous)
    return r
  }),
  fill:action('按授权原值填写指定字段，可自选顺序。未指定职类时可选择平台对应名称',
    {field:z.enum(fields),category:z.string().trim().min(1).max(100).optional()},async(ctx,{field,category})=>{
      const args=form(ctx)
      requireFact(!category || (field==='category' && !args.job.categoryTitle),'职类已指定或参数不符')
      ctx.memory.delete(field)
      const r=await ctx.read('fill',{...args,field,category})
      ctx.memory.set(field,field==='category'?(args.job.categoryTitle||category||args.job.title):true)
      return r
    }),
  verify_form:action('逐项核实待提交内容，不触发发布',{},async ctx=>{
    const args=publication(ctx)
    const r=await ctx.read('verify_form',args)
    await ctx.report({type:'read',key:args.job.id,summary:'岗位表单回读通过'})
    return r
  }),
  company:action('仅在另行授权且企业不存在时新增代招企业',{reason},async(ctx,{reason})=>{
    const args=form(ctx),j=args.job
    const r=await ctx.write({action:'company',target:j.id,job:j.title,recipient:j.company,reason},
      'company',{...args,allowNewCompany:true},r=>r.companyMode==='created' && r.readback?.company?
        {result:'confirmed',observed:'created',job:j.title,detail:'已新增并核对企业'}:
        {result:'unknown',detail:'企业创建待核实'})
    if(r.result==='confirmed') ctx.memory.set('company',true)
    return r
  }),
  publish:action('再次核对授权字段并发布。只提交一次，另查实际展示状态',{reason},async(ctx,{reason})=>{
    const args=publication(ctx),j=args.job
    const r=await ctx.write({action:'publish',target:j.id,job:j.title,recipient:j.company,reason},
      'publish',args,r=>r.code==='REJECTED'?{result:'failed',observed:'rejected',job:j.title,detail:'平台拒绝发布'}:
        {result:'submitted',observed:r.code==='REVIEWING'?'postReview':'received',job:j.title,
          detail:r.code==='REVIEWING'?'平台审核中':'平台已接收，尚未核实上架'})
    ctx.memory.set('published',r.operationId)
    return r
  }),
  listing:action('查职位列表。唯一新增且企业、职位和城市吻合时补充本轮展示状态',{},async ctx=>{
    const j=job(ctx)
    const r=await ctx.read('listing',{job:j})
    const previous=ctx.memory.get('prior')
    const operationId=ctx.memory.get('published')
    const matches=r.previous.filter((p:Result)=>!previous?.some((old:Result)=>p.id===old.id))
    if(operationId && previous && matches.length===1 && ['listed','rejected','postReview'].includes(matches[0].state)) {
      const {state,id}=matches[0]
      await ctx.report({type:'proof',proof:{account:ctx.order.account.account,operationId,eventId:crypto.randomUUID(),
        target:j.id,at:ctx.evidenceAt(),receiptId:id,job:j.title,observed:state,detail:'职位列表已回读 · '+state,
        result:state==='listed'?'confirmed':state==='rejected'?'failed':'submitted'}})
    }
    return r
  }),
}
