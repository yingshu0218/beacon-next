import {z} from 'zod'
import {ActionFailure} from './ego.ts'
import {digestKey,requireFact} from '../core/operations.ts'
import {isCommentOutreach,isDyCommentTask,replyPool} from '../core/model.ts'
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
function works(ctx:ActionContext):Map<string,Result> {
  if(!ctx.memory.has('works')) ctx.memory.set('works',new Map())
  return ctx.memory.get('works')
}
function detail(n:Result) {
  return {expectedNoteId:n.note_id,expectedAuthor:n.author_id,keyword:n.keyword,...(n.managedLabel && {detailLabel:n.managedLabel})}
}
function target(ctx:ActionContext,commentId:string,existing=false) {
  verified(ctx)
  const binding=ctx.memory.get('session:'+commentId)
  const n=existing && binding ? binding.note : current(ctx),o=ctx.order
  if(binding) requireFact(binding.note.note_id===n.note_id && binding.user===n.comments.get(commentId)?.user_id,'会话来源不符')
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
  const params={...detail(n),homeLabel:binding?.label,expectedUserId:id,expectedText:r.text,nickname:r.nickname,
    expectedParent:r.parent_comment_id||null,selfUserId:o.account.account,comment_id:commentId}
  const desc=String(n.desc||'').trim()
  const comment={noteTitle:String(n.title||'').slice(0,500),nickname:String(r.nickname).slice(0,200),
    commentText:String(r.text).slice(0,4000),...(desc && {noteText:desc.slice(0,32768)}),
    ...(desc.length>32768 && {noteTextTruncated:true as const}),
    dateText:String(r.date||'').trim().slice(0,100)||undefined,
    path:isDyCommentTask(o.task.kind)&&n.path?.replace(/\/$/,'')?.endsWith('/'+n.note_id)?n.path.replace(/\/$/,''):undefined,
    ...(r.parent_comment_id && {parentCommentId:ref.parse(r.parent_comment_id),
      parentText:n.comments.get(r.parent_comment_id)?.text?.slice(0,1500)})}
  return {params,intent,comment}
}

const workState=z.enum(['partial','technical','done','empty'])
const common:Actions={
  check,search,
  list_notes:action('读取当前作品和建议词',{},async ctx=>{
    const r=await ctx.read('list_notes',{keyword:term(ctx),max:50})
    ctx.memory.set('results',r.notes)
    return {...r,notes:r.notes.map((n:Result)=>({...n,processed:ctx.order.processedNotes?.includes(n.note_id)}))}
  }),
  scroll_results:action('滚动当前结果',{},ctx=>ctx.read('scroll_results',{keyword:term(ctx)})),
  open_note:action('核实作者和作品归属。已调查作品再次查看须提供新依据',{noteId:ref,recheck:reason.optional()},async(ctx,{noteId,recheck})=>{
    const dm=isCommentOutreach(ctx.order.task.kind)
    if(dm) {
      verified(ctx)
      const prior=works(ctx).get(noteId)
      if(prior) {
        const r=await ctx.read('open_note',{...detail(prior),note_id:noteId,reuseNote:true})
        requireFact(r.note_id===noteId && r.author_id===prior.author_id,'作品归属不符')
        ctx.memory.set('current',prior)
        return {...r,reused:true}
      }
    }
    card(ctx,noteId)
    const keyword=term(ctx)
    if(ctx.order.processedNotes?.includes(noteId)) requireFact(recheck,'已完成作品请说明复查依据')
    requireFact(!ctx.memory.has('unavailable:'+noteId),'作者复核失败，本轮已跳过')
    let n:Result
    try {
      n=await ctx.read('open_note',{keyword,note_id:noteId})
      requireFact(n.note_id===noteId,'作品归属不符')
      if(!ref.safeParse(n.author_id).success) throw new ActionFailure('authorUnknown')
    } catch(e) {
      if(!(e instanceof ActionFailure) || e.code!=='authorUnknown') throw e
      ctx.memory.set('unavailable:'+noteId,true)
      await ctx.report({type:'incident',kind:'author',key:noteId,message:'作品作者无法核实，跳过本作品'})
      return {skipped:true,code:e.code}
    }
    await ctx.report({type:'verified',kind:'author'})
    const note={...n,keyword,comments:new Map()}
    if(dm) {
      if(!isDyCommentTask(ctx.order.task.kind)) works(ctx).clear()
      works(ctx).set(noteId,Object.assign(note,{managedLabel:n.detailLabel}))
    }
    ctx.memory.set('current',note)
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
      if(![...n.comments.values()].some(c=>c.comment_id && String(c.text||'').trim())) return {...r,credited:false}
      n.href='https://www.douyin.com'+n.path.replace(/\/$/,'')
      r.credited=false
      r.review='核实调查深度后用 survey 登记或用 retain 留存意向并登记'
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
    const note=current(ctx)
    requireFact(!(await ctx.status()).pending.some(p=>p.noteId===note.note_id && p.action==='comment'),'保留未决回复现场')
    const r=await ctx.read('close_note',detail(note))
    ctx.memory.delete('current')
    return r
  }),
  processed:action('登记调查状态。partial 或 technical 允许继续调查，done 或 empty 完成处理',{reason,noteId:ref.optional(),
      state:workState.default('done')},async(ctx,{reason,noteId,state})=>{
    verified(ctx)
    const n=noteId?ctx.memory.get('inspected:'+noteId):current(ctx)
    requireFact(n,'本轮没有此作品的核实记录')
    requireFact(ctx.order.write && n.read,'仅允许登记已阅读的实发作品')
    await ctx.report({type:'processed',noteId:n.note_id,reason,state,comments:n.comments.size})
    if(['done','empty'].includes(state)) ctx.memory.delete('inspected:'+n.note_id)
    return {noteId:n.note_id,state}
  }),
}
// 采集复用同一账号、作品和评论归属核验。仅导出只读动作。
const {processed:markProcessed,...browse}=common
export const leads:Actions={...browse,retain,
  survey:action('提交真实调查依据。done 或 empty 计入作品目标，部分调查和异常可续查',{noteId:ref,reason,
    state:z.enum(['partial','technical','done','empty'])},async(ctx,{noteId,reason,state})=>{
      const n=ctx.memory.get('video:'+noteId)
      requireFact(n?.read && n.comments.size,'缺少实际阅读的作品评论')
      const ack=await ctx.report({type:'read',key:n.href,summary:reason,
        survey:{state,author:n.author_id,comments:n.comments.size}})
      return {state,stats:ack.stats}
    }),
}
const sort=action('选择笔记排序',{sort:z.enum(['综合','最多评论','最新','最多点赞','最多收藏'])},async(ctx,{sort})=>{
  ctx.memory.delete('results')
  return ctx.read('sort_notes',{sort,keyword:term(ctx)})
})
const tags=z.array(z.string().trim().min(1).max(32)).max(12).optional()
async function session(ctx:ActionContext,commentId:string,view:'prepare'|'review'|'release'|'inspect') {
  const {params,intent}=target(ctx,commentId,view==='review'||view==='release')
  const status=await ctx.status()
  if(view==='release') requireFact(!status.pending.some(p=>p.target===intent.target),'保留未决现场')
  if(view==='prepare' && ctx.order.task.kind==='xhs_comment_dm')
    requireFact(status.invitations.some(x=>x.target===intent.target && x.commentId===commentId),'无本单待处理首信')
  const key='session:'+commentId
  const prior=ctx.memory.get(key)
  const r=await ctx.read('inspect_comment_user',{...params,view}).catch(e=>{
    if(!prior && e instanceof ActionFailure && e.chatLabel)
      ctx.memory.set(key,{note:current(ctx),user:intent.target,label:e.chatLabel})
    throw e
  })
  if(r.closed) ctx.memory.delete(key)
  else if(r.label || r.chatLabel) ctx.memory.set(key,{note:prior?.note??current(ctx),user:intent.target,
    label:r.label??prior?.label,chatLabel:r.chatLabel??prior?.chatLabel})
  return r
}
const conversation:Actions={
  processed:action('调查结束且意向用户均已处理才用 done，确无有效目标用 empty。待联系、首信待办或未决用 partial，技术中断用 technical。关页不等于完成。',
    {reason,noteId:ref.optional(),state:workState},markProcessed.run),
  list_pages:action('列出本轮页面、已打开的作品和会话。open_note 可按作品编号切回',{},async ctx=>{
    verified(ctx)
    const {pages}=await ctx.read('observe',{label:'p1'})
    const notes=[...works(ctx).values()].map(n=>({noteId:n.note_id,label:n.detailLabel||'p1',current:n===ctx.memory.get('current')}))
    const chats=[...ctx.memory].filter(([key])=>key.startsWith('session:')).map(([key,s])=>
      ({commentId:key.slice(8),noteId:s.note.note_id,label:s.label,chatLabel:s.chatLabel}))
    return {pages,notes,chats}
  }),
  close_note:action('关闭本轮指定作品，省略编号则关闭当前作品。不会关闭会话',{noteId:ref.optional()},async(ctx,{noteId})=>{
    verified(ctx)
    const n=noteId?works(ctx).get(noteId):current(ctx)
    requireFact(n,'本轮没有此已打开作品')
    requireFact(!(await ctx.status()).pending.some(p=>p.noteId===n.note_id),'保留未决现场')
    const result=await ctx.read('close_note',detail(n))
    works(ctx).delete(n.note_id)
    if(ctx.memory.get('current')===n) ctx.memory.delete('current')
    return result
  }),
  open_chat:action('从原评论准备会话，不输入或提交',{commentId:ref},(ctx,r)=>session(ctx,r.commentId,'prepare')),
  read_chat:action('复核原会话及本方消息，不发送',{commentId:ref},(ctx,r)=>session(ctx,r.commentId,'review')),
  close_chat:action('无未决、无草稿时关闭已核实的会话与主页',{commentId:ref},(ctx,r)=>session(ctx,r.commentId,'release')),
}
async function contact(ctx:ActionContext,commentId:string,reason:string,text:string,dm:boolean,template?:number,labels?:string[]) {
  const {intent,params,comment}=target(ctx,commentId)
  const dy=isDyCommentTask(ctx.order.task.kind)
  const action=dm?'message':'comment'
  const relation=dm && !dy?'followed' as const:undefined
  const {target:id,noteId}=intent
  if(dm && (await ctx.status()).pending.some(p=>p.target===id)) throw Error('未决用户只允许复核')
  if(dm && dy && !params.homeLabel) {
    const ready=await session(ctx,commentId,'prepare')
    if(!ready.matched || ready.history || ready.draft) return {...ready,skipped:true,reason:ready.skip||'历史会话或草稿，禁止提交'}
    params.homeLabel=ready.label
  }
  const context={...comment,tags:labels}
  return ctx.write({...intent,context,action,text,reason,template,relation},dm?'dm_comment_user':'reply_comment',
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
const generated={commentId:ref,reason,tags,text:z.string().trim().min(1).max(300).regex(/^[^\r\n]+$/)}
export const dyComments:Actions={...common,
  comment:action('选择获批话术编号，定向回复原评论',{commentId:ref,reason,tags,template:z.int().min(1).max(100)},(ctx,args)=>{
    const text=replyPool(ctx.order.project,'dy_comment')[args.template-1]
    requireFact(text,'话术不在本单批准范围')
    return contact(ctx,args.commentId,args.reason,text,false,args.template,args.tags)
  }),
}
export const xhsComments:Actions={...common,sort,
  comment:action('按笔记及真实需求现场生成定向回复',generated,(ctx,r)=>contact(ctx,r.commentId,r.reason,r.text,false,undefined,r.tags)),
}
const message=action('核实评论上下文后发送 AI 生成私信，保护历史会话和草稿',generated,
  (ctx,r)=>contact(ctx,r.commentId,r.reason,r.text,true,undefined,r.tags))
const checkLogin=action('首次完整核实登录。身份存疑时只读复核，可指定本轮页面 label，最终核实传 final:true',
  {label:z.string().regex(/^p\d+$/).optional(),final:z.boolean().optional()},async(ctx,{label,final})=>{
    const account=ctx.order.account.account
    const prior=ctx.memory.get('identity')===account
    const r=await ctx.read('check',{recheck:prior,reviewLabel:prior?label:undefined,finalCheck:!!final})
    requireFact(r.ok && (r.self_user_id||r.identity)===account,'未核实登录账号')
    ctx.memory.set('identity',account)
    return r
  })
export const dyCommentMessages:Actions={...common,check:checkLogin,...conversation,message}
export const xhsCommentMessages:Actions={...common,check:checkLogin,...conversation,sort,message,
  inspect_comment_user:action('只读核实对象与关注状态，不复筛意向。可直接用 follow，工具会核实关系',{commentId:ref},(ctx,{commentId})=>
    session(ctx,commentId,'inspect')),
  follow:action('核实原评论用户与关系，仅关注未关注者。确认后立即处理首信，本动作不发信',{commentId:ref,reason},async(ctx,{commentId,reason})=>{
    const {intent,params,comment}=target(ctx,commentId)
    const verify=()=>session(ctx,commentId,'inspect')
    const r=await verify()
    if(r.policy!=='follow' || r.target!==intent.target || r.after!=='unfollowed')
      return {skipped:true,reason:r.policy||r.skip||'用户状态不符'}
    return ctx.write({...intent,context:comment,action:'follow',reason,relation:'unfollowed'},'dm_comment_user',
      {...params,mode:'follow'},r=>followProof(intent.target,r,verify))
  }),
}
