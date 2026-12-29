import {z} from 'zod'
import {requireFact} from '../core/operations.ts'
import {action,type ActionContext} from './task-tools.ts'
import {searchScope} from './mutual-tools.ts'
import {ActionFailure,type Result} from './ego.ts'

export const ref=z.string().regex(/^[\w-]{1,128}$/)
export const reason=z.string().trim().min(1).max(400)
export function verified(ctx:ActionContext) {
  requireFact(ctx.memory.get('identity')===ctx.order.account.account,'请先核实登录账号')
}
export const check=action('核实当前登录身份及空间',{},async ctx=>{
  const r=await ctx.read('check')
  const account=ctx.order.account.account
  if(![r.self_user_id,r.identity].includes(account)) {
    await ctx.report({type:'incident',kind:'identity',message:'登录身份与绑定不一致'})
    throw Error('登录身份不符')
  }
  ctx.memory.set('identity',account)
  return r
})
export const search=action('搜索授权范围内的作品',{keyword:z.string().trim().min(1).max(120)},async(ctx,{keyword})=>{
  verified(ctx)
  searchScope(ctx.order,keyword)
  const previous=ctx.memory.get('keyword')
  ctx.memory.delete('results')
  ctx.memory.delete('keyword')
  const r=await ctx.read('search',{keyword}).catch(error=>{
    // 详情层仍在时，允许收起后按原词重新读取卡片，不复用旧坐标或结果。
    if((ctx.order.task.kind==='xhs_comment_dm'||ctx.order.task.kind==='xhs_leads') && previous && error instanceof ActionFailure && error.code==='searchDetailOpen')
      ctx.memory.set('keyword',previous)
    throw error
  })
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
export const retain=action('根据真实需求选择已读评论，按原文和来源回传线索',{noteId:ref,
    selections:z.array(z.strictObject({commentId:ref,reason,intent:z.enum(['明确意向','潜在意向']),
      tags:z.array(z.string().trim().min(1).max(32)).max(11).optional()})).min(1).max(100)},async(ctx,{noteId,selections})=>{
    const n=ctx.memory.get('video:'+noteId)
    requireFact(n,'缺少本轮已核实的作品和评论')
    requireFact(new Set(selections.map(r=>r.commentId)).size===selections.length,'请合并同一评论的判断')
    const rows=selections.map(({commentId,reason,intent,tags=[]})=>{
      const c=n.comments.get(commentId)
      requireFact(c?.text && c.user_id && !c.is_author && c.user_id!==n.author_id && c.user_id!==ctx.order.account.account,'评论未核实或来自本人')
      return {commentId,reason,userId:c.user_id,dateText:c.date||undefined,
        parentText:n.comments.get(c.parent_comment_id)?.text?.slice(0,1500),
        tags:[...new Set([intent,...tags.filter(x=>!['明确意向','潜在意向'].includes(x))])],keyword:n.keyword,url:n.href,text:String(c.text).slice(0,4000),
        context:String(n.title||'').slice(0,500),nickname:String(c.nickname||'访客').slice(0,200)}
    })
    const ack=await ctx.report({type:'read',key:n.href,summary:'核实意向评论 '+rows.length+' 条',leads:rows,
      survey:{state:'done',author:n.author_id,comments:n.comments.size}})
    return {leads:ack.stats.leads||0,duplicates:ack.stats.duplicates||0}
  })
