import {z} from 'zod'
import {digestKey,requireFact} from '../core/operations.ts'
import {isDyCommentTask,replyPool} from '../core/model.ts'
import {action,type ActionContext,type Actions,type Observation} from './task-tools.ts'
import {card,check,reason,ref,search,verified,retain} from './lead-tools.ts'
import type {Result} from './ego.ts'
import {followProof} from './mutual-tools.ts'

function current(ctx:ActionContext) {
  verified(ctx)
  const n=ctx.memory.get('current')
  requireFact(n?.note_id && n.author_id,'请核实作品和作者')
  return n
}
function term(ctx:ActionContext) {
  verified(ctx)
  const keyword=ctx.memory.get('keyword')
  requireFact(keyword,'请先确定检索范围')
  return keyword
}
function detail(n:Result) {
  return {expectedNoteId:n.note_id,expectedAuthor:n.author_id,keyword:n.keyword}
}
function target(ctx:ActionContext,commentId:string) {
  const n=current(ctx),o=ctx.order
  const r=n.comments.get(commentId)
  const id=ref.parse(r?.user_id)
  requireFact(id!==o.account.account && id!==n.author_id && !r.is_author && !r.unconfirmed &&
    r.replyable!==false && r.nickname?.trim() && r.text?.trim(),'无法核实可联系的原评论及对象')
  if(isDyCommentTask(o.task.kind) && r.is_sub)
    requireFact(r.parent_comment_id && n.comments.has(r.parent_comment_id),'请先核实上级评论')
  const key=digestKey(n.note_id+'|'+id)
  requireFact(!o.dyAnswered?.[n.note_id]?.some(v=>v===key || v===id) && !o.xhsAnswered?.includes(id) &&
    !o.dyDmAnswered?.includes(id),'已有历史联系')
  const intent={noteId:n.note_id,commentId,target:id,recipient:r.nickname.slice(0,200),keyword:n.keyword}
  const params={...detail(n),expectedUserId:id,expectedText:r.text,nickname:r.nickname,
    expectedParent:r.parent_comment_id||null,selfUserId:o.account.account,comment_id:commentId}
  const desc=String(n.desc||'').trim()
  const comment={noteTitle:String(n.title||'').slice(0,500),nickname:String(r.nickname).slice(0,200),
    commentText:String(r.text).slice(0,4000),...(desc && {noteText:desc.slice(0,32768)}),
    ...(desc.length>32768 && {noteTextTruncated:true as const}),
    ...(r.parent_comment_id && {parentCommentId:ref.parse(r.parent_comment_id)})}
  return {params,intent,comment}
}

const common:Actions={
  check,search,
  list_notes:action('读取当前作品和建议词',{},async ctx=>{
    const r=await ctx.read('list_notes',{keyword:term(ctx),max:50})
    ctx.memory.set('results',r.notes)
    return {...r,notes:r.notes.map((n:Result)=>({...n,processed:ctx.order.processedNotes?.includes(n.note_id)}))}
  }),
  scroll_results:action('滚动当前结果',{},ctx=>ctx.read('scroll_results',{keyword:term(ctx)})),
  open_note:action('核实作者和作品归属',{noteId:ref},async(ctx,{noteId})=>{
    card(ctx,noteId)
    const keyword=term(ctx)
    const n=await ctx.read('open_note',{keyword,note_id:noteId})
    requireFact(n.note_id===noteId && ref.safeParse(n.author_id).success,'无法核实作者或作品')
    ctx.memory.set('current',{...n,keyword,comments:new Map()})
    return n
  }),
  read_comments:action('读取评论并保留本轮上下文',{max:z.int().min(1).max(100).optional()},async(ctx,{max})=>{
    const n=current(ctx)
    const r=await ctx.read('read_comments',{...detail(n),max:max??100})
    requireFact(r.note_id===n.note_id && Array.isArray(r.comments),'评论与作品归属不符')
    for(const c of r.comments) if(c.comment_id) n.comments.set(c.comment_id,c)
    if(ctx.order.task.kind==='dy_leads') {
      requireFact(/^\/(video|note)\/(\d{1,22})\/?$/.exec(n.path)?.[2]===n.note_id && r.path===n.path &&
        r.author_id===n.author_id,'采集来源页不一致')
      if(![...n.comments.values()].some(c=>c.comment_id && c.text)) return {...r,credited:false}
      n.href='https://www.douyin.com'+n.path.replace(/\/$/,'')
      await ctx.report({type:'read',key:n.href,summary:'核实作品及评论来源'})
      ctx.memory.set('video:'+n.note_id,n)
    } else await ctx.report({type:'read',key:n.note_id,summary:'核实作品及评论区'})
    n.read=true
    if(ctx.order.write) ctx.memory.set('inspected:'+n.note_id,n)
    return r
  }),
  expand_replies:action('展开当前作品已读取的评论',{commentId:ref},(ctx,{commentId})=>{
    const n=current(ctx)
    requireFact(n.comments.has(commentId),'请先核对原评论')
    return ctx.read('expand_replies',{...detail(n),comment_id:commentId})
  }),
  scroll_comments:action('滚动当前作品评论区',{},ctx=>ctx.read('scroll_comments',detail(current(ctx)))),
  close_note:action('关闭当前作品，已处理完毕可另用 processed 登记',{},async ctx=>{
    const r=await ctx.read('close_note',detail(current(ctx)))
    ctx.memory.delete('current')
    return r
  }),
  processed:action('登记已处理的作品。关闭后须指定本轮已读的 noteId，未完成或预演不得登记',{reason,noteId:ref.optional()},async(ctx,{reason,noteId})=>{
    verified(ctx)
    const n=noteId?ctx.memory.get('inspected:'+noteId):current(ctx)
    requireFact(n,'本轮没有此作品的核实记录')
    requireFact(ctx.order.write && n.read,'仅允许登记已阅读的实发作品')
    await ctx.report({type:'processed',noteId:n.note_id,reason})
    ctx.memory.delete('inspected:'+n.note_id)
    return {processed:n.note_id}
  }),
}
// 采集复用同一账号、作品和评论归属核验。仅导出只读动作。
const {processed:markProcessed,...browse}=common
export const leads:Actions={...browse,retain}
const sort=action('选择笔记排序',{sort:z.enum(['综合','最多评论','最新','最多点赞','最多收藏'])},async(ctx,{sort})=>{
  ctx.memory.delete('results')
  return ctx.read('sort_notes',{sort,keyword:term(ctx)})
})
async function contact(ctx:ActionContext,commentId:string,reason:string,text:string,dm:boolean,template?:number) {
  const {intent,params,comment}=target(ctx,commentId)
  const dy=isDyCommentTask(ctx.order.task.kind)
  const action=dm?'message':'comment'
  const relation=dm && !dy?'followed' as const:undefined
  const {target:id,noteId}=intent
  return ctx.write({...intent,action,text,reason,template,relation},dm?'dm_comment_user':'reply_comment',
    {...params,text,template,...(dm && !dy && {mode:'send'})},(r):Observation=>{
      if(r.rejected) return {result:'failed',observed:'rejected',detail:'平台拒收'}
      const valid=r.note_id===noteId && r.target?.comment_id===commentId && r.target?.user_id===id &&
        !r.uncertain && !r.needs_check && !r.beforeSubmit && r.code!=='submitUnconfirmed'
      const receipt=dm?r.message_id:r.our_comment_id
      const matched=dm?r.sent===true && r.message_text===text:
        r.posted===true && r.reply_text===text && (!dy || (r.self_user_id===ctx.order.account.account && r.reply_to===commentId))
      if(!valid || !matched || !receipt || receipt===commentId)
        return {result:'unknown',detail:'联系回执无法确认，保护原评论和用户'}
      return {result:'confirmed',detail:dm?'核实新增私信及接收人':'核实定向回复及原评论',
        outgoing:true,receiptId:String(receipt),noteId,commentId,comment,text}
    })
}
const generated={commentId:ref,reason,text:z.string().trim().min(1).max(300).regex(/^[^\r\n]+$/)}
export const dyComments:Actions={...common,
  comment:action('选择获批话术编号，定向回复原评论',{commentId:ref,reason,template:z.int().min(1).max(100)},(ctx,args)=>{
    const text=replyPool(ctx.order.project,'dy_comment')[args.template-1]
    requireFact(text,'话术不在本单批准范围')
    return contact(ctx,args.commentId,args.reason,text,false,args.template)
  }),
}
export const xhsComments:Actions={...common,sort,
  comment:action('按笔记及真实需求现场生成定向回复',generated,(ctx,r)=>contact(ctx,r.commentId,r.reason,r.text,false)),
}
const message=action('核实评论上下文后发送 AI 生成私信，保护历史会话和草稿',generated,
  (ctx,r)=>contact(ctx,r.commentId,r.reason,r.text,true))
export const dyCommentMessages:Actions={...common,message}
export const xhsCommentMessages:Actions={...common,sort,message,
  inspect_comment_user:action('只读核实原评论用户和当前关注状态',{commentId:ref},(ctx,{commentId})=>
    ctx.read('inspect_comment_user',target(ctx,commentId).params)),
  follow:action('仅关注未关注的原评论用户并核实，不发送私信',{commentId:ref,reason},async(ctx,{commentId,reason})=>{
    const {intent,params}=target(ctx,commentId)
    const verify=()=>ctx.read('inspect_comment_user',params)
    const r=await verify()
    if(r.policy!=='follow' || r.target!==intent.target || r.after!=='unfollowed')
      return {skipped:true,reason:r.policy||r.skip||'用户状态不符'}
    return ctx.write({...intent,action:'follow',reason,relation:'unfollowed'},'dm_comment_user',
      {...params,mode:'follow'},r=>followProof(intent.target,r,verify))
  }),
}
