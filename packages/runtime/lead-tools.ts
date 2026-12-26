import {z} from 'zod'
import {requireFact} from '../core/operations.ts'
import {action,type ActionContext,type Actions} from './task-tools.ts'
import {searchScope} from './mutual-tools.ts'
import type {Result} from './ego.ts'

export const ref=z.string().regex(/^[\w-]{1,128}$/)
export const reason=z.string().trim().min(1).max(400)
export function verified(ctx:ActionContext) {
  requireFact(ctx.memory.get('identity')===ctx.order.account.account,'请先核实登录账号')
}
export const check=action('核实当前登录身份及空间',{},async ctx=>{
  const r=await ctx.read('check')
  const account=ctx.order.account.account
  if(![r.self_user_id,r.identity,...(ctx.order.task.kind==='dy_leads'?[r.selfName]:[])].includes(account)) {
    await ctx.report({type:'incident',kind:'identity',message:'登录身份与绑定不一致'})
    throw Error('登录身份不符')
  }
  ctx.memory.set('identity',account)
  return r
})
export const search=action('搜索授权范围内的作品',{keyword:z.string().trim().min(1).max(120)},async(ctx,{keyword})=>{
  verified(ctx)
  searchScope(ctx.order,keyword)
  ctx.memory.delete('results')
  ctx.memory.delete('keyword')
  const r=await ctx.read('search',{keyword})
  ctx.memory.set('keyword',keyword)
  ctx.memory.set('results',r.notes)
  return r
})
export function card(ctx:ActionContext,noteId:string) {
  verified(ctx)
  const n=ctx.memory.get('results')?.find((r:Result)=>r.note_id===noteId)
  requireFact(n,'请先核对当前搜索结果')
  return n
}
export const leads:Actions={
  check,search,
  read_comments:action('只读核实作品、评论及来源，按作品去重',{noteId:ref},async(ctx,{noteId})=>{
    const n=card(ctx,noteId)
    requireFact(n.href==='https://www.douyin.com/video/'+noteId,'非本次搜索中的视频')
    const r=await ctx.read('read_comments',{href:n.href,max:100})
    requireFact(r.comments?.some((c:Result)=>c.comment_id && c.text),'无可核实评论')
    const keyword=ctx.memory.get('keyword')
    await ctx.report({type:'read',key:n.href,summary:'已读取评论 · '+r.comments.length})
    ctx.memory.set('video:'+noteId,{...n,keyword,comments:r.comments})
    return r
  }),
  retain:action('根据真实需求选择已读评论，按原文和来源回传线索',{noteId:ref,
    selections:z.array(z.strictObject({commentId:ref,reason})).min(1).max(100)},async(ctx,{noteId,selections})=>{
    const n=ctx.memory.get('video:'+noteId)
    requireFact(n,'缺少本轮已核实的作品和评论')
    const rows=selections.map(({commentId,reason})=>{
      const c=n.comments.find((r:Result)=>r.comment_id===commentId)
      requireFact(c?.text && c.user_id!==ctx.order.account.account,'评论未核实或来自本人')
      return {commentId,reason,keyword:n.keyword,url:n.href,text:String(c.text).slice(0,4000),
        context:String(n.title||'').slice(0,500),nickname:String(c.nickname||'访客').slice(0,200)}
    })
    const ack=await ctx.report({type:'read',key:n.href,summary:'核实意向评论 '+rows.length+' 条',leads:rows})
    return {leads:ack.stats.leads||0,duplicates:ack.stats.duplicates||0}
  }),
}
