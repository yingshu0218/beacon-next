import {z} from 'zod'
import {ActionFailure} from './ego.ts'
import {dyExclusions,xhsExclusions} from '../core/task-protocol.ts'
import {digestKey,requireFact} from '../core/operations.ts'
import {dyPerWorkDefault,handlesOnWork,isDyCommentTask,replyPool} from '../core/model.ts'
import {action,type ActionContext,type Actions,type Observation} from './task-tools.ts'
import {card,check,reason,ref,search,verified,retain} from './lead-tools.ts'
import type {Result} from './ego.ts'
import {isCommentOutreach,isXhsCommentTask} from '../core/model.ts'
import {xhsReadKey,xhsSource} from '../core/xhs-work.ts'
import {xhsMessageId} from '../core/mutual.ts'
import { firstDraft, outreachReview, outreachError, type OutreachReview } from '../core/xhs-outreach.ts'
import {reviewComment,reviewMessages,forgetSession,matchesSource} from './xhs-review.ts'
import {followProof,reviewedNotices} from './mutual-tools.ts'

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
// 当轮缓存仅用于提前提示，最终以中台事务内的额度与保护判断为准。
function workProgress(ctx:ActionContext,id:string) {
  const o=ctx.order, saved=o.dyWorkProgress?.[id]
  const local=ctx.memory.get('work:'+id)??{}
  const confirmed=local.quota?.confirmed??saved?.confirmed??0
  const pending=local.quota?.pending??saved?.pending??0
  const state=local.state??saved?.state??o.surveys?.[id]?.state
  const processed=!!local.processed || !!o.processedNotes?.includes(id) || state==='done'||state==='empty'
  const locked=local.locked??saved?.locked??(!o.dyGenerated && processed)
  const limit=Number(o.policy?.limits.maxPerWork??o.task.params.perNoteLimit??(o.task.kind==='dy_comment_dm'?10:dyPerWorkDefault))
  const workRemaining=Math.max(0,limit-confirmed-pending)
  const available=!o.write || locked?0:Math.min(workRemaining,ctx.memory.get('channelAvailable')??workRemaining)
  return {state,processed,locked,confirmed,pending,limit,workRemaining,available,
    comments:Math.max(saved?.comments??0,local.comments??0,o.xhsReadNotes?.[id]?.comments??0)}
}
function updateWork(ctx:ActionContext,id:string,changes:Result) {
  const key='work:'+id
  ctx.memory.set(key,{...ctx.memory.get(key),...changes})
}
function withProgress(ctx:ActionContext,result:Result) {
  if(!Array.isArray(result.notes)) return result
  return {...result,notes:result.notes.map((n:Result)=>{
    const progress=workProgress(ctx,n.note_id)
    return {...n,processed:progress.processed,progress}
  })}
}
function protectedUser(ctx:ActionContext,note:string,id:string) {
  const o=ctx.order
  const key=digestKey(note+'|'+id)
  const shared=ctx.memory.get('shared:'+key)
  return !!((shared??(o.dyContacted?.includes(id) || o.dyAnswered?.[note]?.some(v=>v===key || v===id) || o.dyDmAnswered?.includes(id))) ||
    ctx.memory.has('channelContact:'+id) || ctx.memory.has('contact:'+key) || ctx.memory.has('dm:'+id))
}
function target(ctx:ActionContext,commentId:string,existing=false) {
  verified(ctx)
  const binding=ctx.memory.get('session:'+commentId)
  const n=existing && binding ? binding.note : current(ctx),o=ctx.order
  const lost=ctx.memory.get('lostSession:'+commentId)
  if(lost)requireFact(lost.noteId===n.note_id && matchesSource(n,commentId,lost.user,lost.source),
    '会话标签已失效，请重读原笔记及同一用户、原文和上级评论')
  if(binding) requireFact(binding.note.note_id===n.note_id && binding.user===n.comments.get(commentId)?.user_id,'会话来源不符')
  const r=n.comments.get(commentId)
  const id=ref.parse(r?.user_id)
  requireFact(id!==o.account.account && id!==n.author_id && !r.is_author && !r.unconfirmed &&
    (isCommentOutreach(o.task.kind)||r.replyable!==false) && r.nickname?.trim() && r.text?.trim(),'无法核实可联系的原评论及对象')
  if(isXhsCommentTask(o.task.kind) && r.is_sub)
    requireFact(r.parent_comment_id && (r.parent_text?.trim() || n.comments.get(r.parent_comment_id)?.text?.trim()),'请先核实上级评论')
  if(isDyCommentTask(o.task.kind) && r.is_sub)
    requireFact(r.parent_comment_id && n.comments.has(r.parent_comment_id),'请先核实上级评论')
  if(isDyCommentTask(o.task.kind) && !existing) {
    requireFact(!n.changed?.has(commentId),'评论已变化，仅可复核原会话')
    const progress=workProgress(ctx,n.note_id)
    requireFact(!progress.locked && progress.confirmed<progress.limit,'作品受保护或单篇额度已用完')
    requireFact((o.task.kind==='dy_comment_dm'||!r.has_our_reply) && !protectedUser(ctx,n.note_id,id),'已有历史联系或未决保护')
    if(r.parent_comment_id) requireFact(r.parent_comment_id!==commentId && n.comments.get(r.parent_comment_id)?.text?.trim(),'请核实上级评论原文')
  }
  if(isXhsCommentTask(o.task.kind) && !existing)
    requireFact(!r.changed && !n.changed?.has(commentId) && !o.xhsAnswered?.includes(id) &&
      (o.task.kind!=='xhs_leads'||!r.has_our_reply),'原评论已变化或已有联系，仅可复核')
  const intent={noteId:n.note_id,commentId,target:id,recipient:r.nickname.slice(0,200),keyword:n.keyword}
  const params={...detail(n),homeLabel:binding?.label,chatLabel:binding?.chatLabel,expectedUserId:id,expectedText:r.text,nickname:r.nickname,
    expectedParent:r.parent_comment_id||null,...(isXhsCommentTask(o.task.kind) && r.parent_comment_id &&
      {expectedParentText:(r.parent_text||n.comments.get(r.parent_comment_id)?.text)?.slice(0,1500)}),selfUserId:o.account.account,comment_id:commentId}
  const desc=String(n.desc||'').trim()
  const comment={noteTitle:String(n.title||'').slice(0,500),nickname:String(r.nickname).slice(0,200),
    commentText:String(r.text).slice(0,4000),...(desc && {noteText:desc.slice(0,32768)}),
    ...(desc.length>32768 && {noteTextTruncated:true as const}),
    dateText:String(r.date||'').trim().slice(0,100)||undefined,
    path:isDyCommentTask(o.task.kind)&&n.path?.replace(/\/$/,'')?.endsWith('/'+n.note_id)?n.path.replace(/\/$/,''):undefined,
    ...(r.parent_comment_id && {parentCommentId:ref.parse(r.parent_comment_id),
      parentText:(r.parent_text || n.comments.get(r.parent_comment_id)?.text)?.slice(0,1500)})}
  return {params,intent,comment}
}

// 可见评论按真实编号去重。无原文、无上文、作者本人或身份异常只能计入阅读。
function xhsRead(ctx:ActionContext,n:Result,c:Result) {
  const key=xhsReadKey(ctx.order.id,n.note_id,c.comment_id)
  if(c.changed || c.user_id===ctx.order.account.account || c.user_id===n.author_id || c.is_author || c.unconfirmed ||
    !c.user_id || !c.nickname?.trim() || !c.text?.trim() ||
    ctx.order.task.kind==='xhs_leads' && (c.has_our_reply || c.replyable===false)) return {key}
  const parent=c.parent_comment_id, parentText=(c.parent_text||n.comments.get(parent)?.text)?.slice(0,1500)
  if(c.is_sub && (!parent || !parentText?.trim())) return {key}
  const source=xhsSource(ctx.order.id,{noteId:n.note_id,keyword:n.keyword,commentId:c.comment_id,target:c.user_id,
    context:{nickname:c.nickname.slice(0,200),noteTitle:n.title||'',commentText:c.text.slice(0,4000),
      parentCommentId:parent||undefined,parentText:parent?parentText:undefined}})
  return {key,source}
}

const workState=z.enum(['partial','technical','done','empty'])
const common:Actions={
  check,search,
  list_notes:action('读取当前作品和建议词',{},async ctx=>{
    const r=await ctx.read('list_notes',{keyword:term(ctx),max:50})
    ctx.memory.set('results',r.notes)
    if(isDyCommentTask(ctx.order.task.kind)) return withProgress(ctx,r)
    if(isXhsCommentTask(ctx.order.task.kind)) return withProgress(ctx,r)
    return {...r,notes:r.notes.map((n:Result)=>({...n,processed:ctx.order.processedNotes?.includes(n.note_id)}))}
  }),
  scroll_results:action('滚动当前结果',{},ctx=>ctx.read('scroll_results',{keyword:term(ctx)})),
  open_note:action('核实作者和作品归属。抖音新单可回看已有调查记录的作品，以当前保护和额度为准。其他平台按本单要求提供复查依据',{noteId:ref,recheck:reason.optional()},async(ctx,{noteId,recheck})=>{
    const managed=handlesOnWork(ctx.order.task.kind)
    if(managed) {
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
    if(!isDyCommentTask(ctx.order.task.kind) && ctx.order.processedNotes?.includes(noteId)) requireFact(recheck,'已完成作品请说明复查依据')
    if(!isDyCommentTask(ctx.order.task.kind)) requireFact(!ctx.memory.has('unavailable:'+noteId),'作者复核失败，本轮已跳过')
    let n:Result
    try {
      n=await ctx.read('open_note',{keyword,note_id:noteId})
      requireFact(n.note_id===noteId,'作品归属不符')
      if(!ref.safeParse(n.author_id).success) throw new ActionFailure('authorUnknown')
    } catch(e) {
      if(isXhsCommentTask(ctx.order.task.kind) && e instanceof ActionFailure &&
        e.retainedNote?.id===noteId && e.retainedNote.label==='p1') {
        ctx.memory.delete('current')
        works(ctx).clear()
        ctx.memory.set('closeOnly',{noteId,keyword,label:'p1'})
        return {skipped:true,code:e.code,closeOnly:true,noteId,advice:'作者未核实，仅可用 close_note 确认返回原搜索页'}
      }
      if(!(e instanceof ActionFailure) || e.code!=='authorUnknown') throw e
      if(isDyCommentTask(ctx.order.task.kind)) {
        await ctx.report({type:'incident',kind:'author',key:noteId,message:'当前未能核实作品作者'})
        return {skipped:true,scope:'page',noteId,code:e.code,continueNext:true,skipWork:true}
      }
      ctx.memory.set('unavailable:'+noteId,true)
      await ctx.report({type:'incident',kind:'author',key:noteId,message:'作品作者无法核实，跳过本作品'})
      return {skipped:true,scope:'page',noteId,code:e.code,continueNext:true,skipWork:true}
    }
    ctx.memory.delete('unavailable:'+noteId)
    await ctx.report({type:'verified',kind:'author'})
    const note={...n,keyword,comments:new Map()}
    if(managed) {
      if(!isDyCommentTask(ctx.order.task.kind)) works(ctx).clear()
      works(ctx).set(noteId,Object.assign(note,{managedLabel:n.detailLabel}))
    }
    ctx.memory.set('current',note)
    return n
  }),
  read_comments:action('读取评论并保留本轮上下文',{max:z.int().min(1).max(100).optional()},async(ctx,{max})=>{
    const n=current(ctx)
    const reading=(hint?:string)=>({keyword:String(n.keyword||'').slice(0,120),title:String(n.title||'').slice(0,500),
      comments:n.comments.size,hint:hint?String(hint).slice(0,80):undefined})
    const r=await ctx.read('read_comments',{...detail(n),max:max??100}).catch(async error=>{
      if(isDyCommentTask(ctx.order.task.kind) && error instanceof ActionFailure &&
        ['commentUnavailable','commentIdUnavailable','ambiguousComment'].includes(error.code))
        await ctx.report({type:'dyUnavailable',key:n.note_id,reading:reading(error.code)})
      throw error
    })
    requireFact(r.note_id===n.note_id && Array.isArray(r.comments),'评论与作品归属不符')
    const dy=isDyCommentTask(ctx.order.task.kind)
    if(isXhsCommentTask(ctx.order.task.kind)) requireFact(!r.author_id||r.author_id===n.author_id,'笔记作者发生变化')
    if(dy) requireFact((!r.author_id||r.author_id===n.author_id) && (!n.path||!r.path||n.path===r.path),'作品作者或来源发生变化')
    for(const c of r.comments) if(c.comment_id) {
      const prior=n.comments.get(c.comment_id)
      // 页面局部重绘只影响变化的评论，保留已绑定会话供只读复核。
      if((dy||isXhsCommentTask(ctx.order.task.kind)) && prior && (prior.user_id!==c.user_id || prior.text!==c.text ||
          prior.parent_comment_id!==c.parent_comment_id || !dy && (prior.parent_text!==c.parent_text || prior.nickname!==c.nickname))) {
        c.changed=true
        if(ctx.memory.has('session:'+c.comment_id)) {
          c.protected=true
          n.changed??=new Set()
          n.changed.add(c.comment_id)
          continue
        }
      }
      if(n.changed?.has(c.comment_id)) c.protected=true
      n.comments.set(c.comment_id,c)
    }
    if(ctx.order.task.kind==='dy_leads') {
      requireFact(/^\/(video|note)\/(\d{1,22})\/?$/.exec(n.path)?.[2]===n.note_id && r.path===n.path &&
        r.author_id===n.author_id,'采集来源页不一致')
      if(![...n.comments.values()].some(c=>c.comment_id && String(c.text||'').trim())) return {...r,credited:false}
      n.href='https://www.douyin.com'+n.path.replace(/\/$/,'')
      r.credited=false
      r.review='核实调查深度后用 survey 登记或用 retain 留存意向并登记'
      ctx.memory.set('video:'+n.note_id,n)
    } else if(dy) {
      // 阅读只报告本轮实际读过的作品，调查状态由 Agent 按需明确提交。
      if(!n.read || n.reportedCount!==n.comments.size || n.reportedHint!==r.commentHint) {
        await ctx.report({type:'read',key:n.note_id,summary:'核实作品及评论区',reading:reading(r.commentHint)})
        n.reportedCount=n.comments.size
        n.reportedHint=r.commentHint
      }
      const users=[...new Set<string>(r.comments.map((c:Result)=>c.user_id).filter((id:unknown)=>ref.safeParse(id).success))].slice(0,100)
      const {work,channel}=await ctx.status({noteId:n.note_id,users})
      if(channel) ctx.memory.set('channelAvailable',channel.available)
      if(work) {
        const blocked=new Set(work.blocked)
        for(const id of users) ctx.memory.set('shared:'+digestKey(n.note_id+'|'+id),blocked.has(id))
        updateWork(ctx,n.note_id,{quota:work,processed:work.processed,locked:work.locked,state:work.survey?.state,
          comments:Math.max(work.survey?.comments??0,n.comments.size)})
      } else updateWork(ctx,n.note_id,{comments:n.comments.size})
      r.progress=workProgress(ctx,n.note_id)
      r.comments=r.comments.map((c:Result)=>({...c,protected:!!c.protected || (ctx.order.task.kind==='dy_comment' && !!c.has_our_reply) ||
        !!c.user_id && protectedUser(ctx,n.note_id,c.user_id)}))
    } else if(isXhsCommentTask(ctx.order.task.kind)) {
      const xhs=r.comments.filter((c:Result)=>c.comment_id).map((c:Result)=>xhsRead(ctx,n,c))
      const ack=await ctx.report({type:'read',key:n.note_id,summary:'核实笔记及评论区',xhs,reading:reading()})
      r.coverage={note:n.comments.size,order:ack.stats.readComments,unreported:ack.stats.unreported}
      const visible=r.comments.filter((c:Result)=>c.comment_id && c.user_id)
      const work=(await ctx.status({noteId:n.note_id,users:visible.map((c:Result)=>c.user_id),
        commentIds:visible.map((c:Result)=>c.comment_id),preFollow:ctx.order.task.kind==='xhs_comment_dm'})).work
      if(work) {
        updateWork(ctx,n.note_id,{quota:work,processed:work.processed,locked:work.locked,state:work.survey?.state,comments:n.comments.size})
        r.progress=workProgress(ctx,n.note_id)
        r.comments=r.comments.map((c:Result)=>({...c,protected:c.protected || work.blocked.includes(c.user_id),
          invitation:ack.invitations?.some(i=>i.target===c.user_id && i.commentId===c.comment_id && i.noteId===n.note_id)}))
      }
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
      state:workState.default('done'),excluded:dyExclusions.optional()},async(ctx,{reason,noteId,state,excluded})=>{
    verified(ctx)
    const n=noteId?ctx.memory.get('inspected:'+noteId):current(ctx)
    requireFact(n,'本轮没有此作品的核实记录')
    requireFact(ctx.order.write && n.read,'仅允许登记已阅读的实发作品')
    const dy=isDyCommentTask(ctx.order.task.kind)
    if(dy) {
      const progress=workProgress(ctx,n.note_id)
      if(!ctx.order.dyGenerated) requireFact(!progress.processed,'已验收作品不能重新登记')
      if(state==='empty') requireFact(!progress.confirmed,'已有确认联系，不能登记为空')
      if(state==='done'||state==='empty') requireFact(!(await ctx.status()).pending.some(p=>p.noteId===n.note_id),'未决联系只能登记 partial 或 technical')
    }
    await ctx.report({type:'processed',noteId:n.note_id,reason,state,comments:n.comments.size,...(excluded && {excluded})})
    if(handlesOnWork(ctx.order.task.kind)) updateWork(ctx,n.note_id,{state,comments:n.comments.size,...(['done','empty'].includes(state) && {processed:true})})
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
async function session(ctx:ActionContext,commentId:string,view:'prepare'|'review'|'release'|'inspect'|'dismiss'|'revisit'|'diagnostic') {
  const {params,intent}=target(ctx,commentId,view==='review'||view==='release'||view==='dismiss'||view==='revisit')
  const status=await ctx.status()
  if(view==='release'||view==='dismiss') requireFact(!status.pending.some(p=>p.target===intent.target),'保留未决现场')
  if(view==='prepare' && ctx.order.task.kind==='xhs_comment_dm')
    requireFact(status.invitations.some(x=>x.target===intent.target && x.commentId===commentId),'无本单待处理首信')
  const key='session:'+commentId
  const prior=ctx.memory.get(key)
  if(view==='dismiss') requireFact(prior?.label,'仅允许收起本轮已核实主页上的消息列表')
  const r:Result=await ctx.read('inspect_comment_user',{...params,view}).catch(e=>{
    if(!prior && e instanceof ActionFailure && e.chatLabel)
      ctx.memory.set(key,{note:current(ctx),user:intent.target,label:e.chatLabel})
    if(ctx.order.task.kind==='dy_comment_dm' && view==='prepare' && e instanceof ActionFailure && e.beforeSubmit &&
      ['avatarNotVisible','profileOpenFailed','profileUnavailable','profileNicknameMismatch','no_entry',
       'ambiguousEntry','messageEntryObstructed','pageMissing'].includes(e.code)) {
      return {skipped:true,skipTarget:true,scope:'target',continueNext:true,skip:e.code,code:e.code,
        target:intent.target,reason:'未提交，可复核原评论、恢复主页或继续其他对象'}
    }
    throw e
  })
  if(forgetSession(ctx,commentId,intent.target,r)) return r
  if(r.label && r.target===intent.target && !r.skip)ctx.memory.delete('lostSession:'+commentId)
  if(r.closed) {
    if(prior?.note?.changed?.delete(commentId)) prior.note.comments.delete(commentId)
    ctx.memory.delete(key)
  }
  else if(r.label || r.chatLabel) ctx.memory.set(key,{note:prior?.note??current(ctx),user:intent.target,
    label:r.label??prior?.label,chatLabel:r.chatLabel??prior?.chatLabel})
  return r
}
const managedWorks:Actions={
  processed:action('调查结束且意向用户均已处理才用 done，确无有效目标用 empty。待联系、首信待办或未决用 partial，技术中断用 technical。关页不等于完成。',
    {reason,noteId:ref.optional(),state:workState,excluded:dyExclusions.optional().describe('可选，按本作品累计填历史去重 history、非目标 irrelevant、意向不足 weak、推广 promotion、已有会话 chat、技术不可达 technical、未处理 remaining 的数量，不记录个人资料')},markProcessed.run),
  list_pages:action('列出本轮页面、已打开的作品和会话。open_note 可按作品编号切回',{},async ctx=>{
    if(!isDyCommentTask(ctx.order.task.kind)) verified(ctx)
    const {pages}=await ctx.read('observe',{label:'p1'})
    const notes=[...works(ctx).values()].map(n=>({noteId:n.note_id,label:n.detailLabel||'p1',current:n===ctx.memory.get('current')}))
    const chats=[...ctx.memory].filter(([key])=>key.startsWith('session:')).map(([key,s])=>
      ({commentId:key.slice(8),noteId:s.note.note_id,label:s.label,chatLabel:s.chatLabel}))
    const closeOnly=ctx.memory.get('closeOnly')
    return {pages,notes,chats,...(closeOnly && {closeOnly})}
  }),
  close_note:action('关闭本轮指定作品，省略编号则关闭当前作品。不会关闭会话',{noteId:ref.optional()},async(ctx,{noteId})=>{
    verified(ctx)
    const xhs=isXhsCommentTask(ctx.order.task.kind)
    const status=await ctx.status()
    const only=ctx.memory.get('closeOnly')
    if(xhs) requireFact(!status.identityReview && !status.pending.some(p=>p.status!=='unknown' || !p.noteId),
      '身份存疑、提交在途或未决来源缺失，保留现场')
    if(xhs && only) {
      requireFact((!noteId || noteId===only.noteId) && only.label==='p1' &&
        !status.pending.some(p=>p.noteId===only.noteId),'仅允许关闭原保留页，无从复核未决时保留现场')
      const result=await ctx.read('close_note',{expectedNoteId:only.noteId,keyword:only.keyword,detailLabel:'p1',closeOnly:true})
      requireFact(result.ok && result.closed,'未确认已返回搜索页')
      ctx.memory.delete('closeOnly')
      ctx.memory.set('unavailable:'+only.noteId,true)
      return result
    }
    const n=noteId?works(ctx).get(noteId):current(ctx)
    requireFact(n,'本轮没有此已打开作品')
    const pending=status.pending.filter(p=>p.noteId===n.note_id)
    if(!xhs)requireFact(!pending.length,'保留未决现场')
    const origins=pending.map(p=>{
      requireFact(xhs && 'source' in p && p.source && p.keyword===n.keyword && p.commentId &&
        matchesSource(n,p.commentId,p.target,p.source) && (p.action==='follow'?p.targetHold:!!p.text),
        '未决操作无法重新定位，保留现场')
      return {commentId:p.commentId,target:p.target,...p.source}
    })
    const result=await ctx.read('close_note',{...detail(n),...(origins.length && {origins})})
    if(xhs)requireFact(result.ok && !result.skipped && !result.draft && (!origins.length || result.closed),'未确认关闭，保留现场')
    works(ctx).delete(n.note_id)
    if(ctx.memory.get('current')===n) ctx.memory.delete('current')
    return result
  }),
}
const conversation:Actions={
  open_chat:action('从原评论准备会话，不输入或提交',{commentId:ref},(ctx,r)=>session(ctx,r.commentId,'prepare')),
  read_chat:action('复核原会话及本方消息，不发送',{commentId:ref},(ctx,r)=>session(ctx,r.commentId,'review')),
  close_chat:action('无未决、无草稿时关闭已核实的会话与主页',{commentId:ref},(ctx,r)=>session(ctx,r.commentId,'release')),
}
async function contact(ctx:ActionContext,commentId:string,reason:string,text:string,dm:boolean,template?:number,labels?:string[],reviewed?:Result[],review?:OutreachReview) {
  const {intent,params,comment}=target(ctx,commentId)
  const dy=isDyCommentTask(ctx.order.task.kind)
  const action=dm?'message':'comment'
  const relation=dm && !dy?'followed' as const:undefined
  const {target:id,noteId}=intent
  if(dm && (await ctx.status()).pending.some(p=>p.target===id)) throw Error('未决用户只允许复核')
  if(dm && dy && !params.homeLabel) {
    const ready=await session(ctx,commentId,'prepare')
    if(!ready.matched || ready.readOnly || ready.history || ready.draft) return {...ready,skipped:true,reason:ready.skip||(ready.readOnly?'会话只读，未提交':'历史会话或草稿，禁止提交')}
    params.homeLabel=ready.label
  }
  const context={...comment,tags:labels}
  const outcome=await ctx.write({...intent,context,action,text,reason,template,relation,...(review && {review})},dm?'dm_comment_user':'reply_comment',
    {...params,text,template,...(dm && !dy && {mode:'send',reviewed})},(r):Observation=>{
      if(r.rejected) {
        if(!(dm && r.code==='recipientRejected' && r.note_id===noteId &&
          r.target?.comment_id===commentId && r.target?.user_id===id && r.message_text===text))
          return {result:'unknown',detail:'仅见失败标记，保留原操作供只读复核'}
        return {result:'failed',observed:'rejected',outgoing:true,text,noteId,commentId,detail:'当前会话明确拒收，禁止重发'}
      }
      const valid=r.note_id===noteId && r.target?.comment_id===commentId && r.target?.user_id===id &&
        !r.uncertain && !r.needs_check && !r.beforeSubmit && r.code!=='submitUnconfirmed'
      const receipt=dm?r.message_id:r.our_comment_id
      const matched=dm?r.sent===true && r.message_text===text:
        r.posted===true && r.reply_text===text && (!dy || (r.self_user_id===ctx.order.account.account && r.reply_to===commentId))
      if(!valid || !matched || !receipt || receipt===commentId ||
        (!dy && dm && !xhsMessageId(String(receipt),ctx.order.account.account,id)) ||
        (!dy && !dm && ((r.reply_to && r.reply_to!==commentId) || r.self_user_id!==ctx.order.account.account)))
        return {result:'unknown',detail:'联系回执无法确认，保护原评论和用户'}
      return {result:'confirmed',detail:dm?'核实新增私信及接收人':'核实定向回复及原评论',
        outgoing:true,receiptId:String(receipt),noteId,commentId,comment,text,...(!dy && dm && r.peerFollows===true && {peerFollows:true as const})}
    })
  if(dy && ['confirmed','unknown','failed','submitted'].includes(outcome.result)) {
    ctx.memory.set('channelContact:'+id,true)
    if(dm) ctx.memory.set('dm:'+id,true)
    return {...outcome,progress:workProgress(ctx,noteId)}
  }
  return outcome
}
const generated={commentId:ref,reason,tags,text:z.string().trim().min(1).max(300).regex(/^[^\r\n]+$/)}
const commentSearch=action('搜索授权范围内的作品并查看调查进度与本渠道单篇额度',{keyword:z.string().trim().min(1).max(120)},
  async(ctx,args)=>{
    const result=await search.run(ctx,args)
    const seen:Set<string>=ctx.memory.get('seenResults')??new Set()
    const ids=new Set<string>((result.notes??[]).map((row:Result)=>row.note_id).filter(Boolean))
    const fresh=[...ids].filter(id=>!seen.has(id)).length
    await ctx.report({type:isXhsCommentTask(ctx.order.task.kind)?'xhsSearch':'dySearch',keyword:args.keyword,results:ids.size,fresh})
    for(const id of ids) seen.add(id)
    ctx.memory.set('seenResults',seen)
    return {...withProgress(ctx,result),newOnFirstPage:fresh}
  })
const archivedReply:Actions={
  comment:action('仅限原授权冻结为话术池的历史单，按原编号回复',{commentId:ref,reason,tags,template:z.int().min(1).max(100)},(ctx,args)=>{
    const text=replyPool(ctx.order.project,'dy_comment')[args.template-1]
    requireFact(text,'话术不在本单批准范围')
    return contact(ctx,args.commentId,args.reason,text,false,args.template,args.tags)
  }),
}
const message=action('核实评论上下文后发送 AI 生成私信，保护历史会话和草稿',generated,
  (ctx,r)=>contact(ctx,r.commentId,r.reason,r.text,true,undefined,r.tags))
const messageFields={...generated,systemIds:z.array(ref).min(1).max(30).optional(),reviewReason:reason.optional()}
const xhsMessage=action('仅向本单已确认新增关注的对象发首信。纯系统提示可在 read_chat 后传全部 systemIds 和 reviewReason，真实消息、媒体或草稿绝不发送。',
  messageFields,async(ctx,r:Result)=>{
    let reviewed:Result[]|undefined
    if(r.systemIds || r.reviewReason) {
      requireFact(r.systemIds && r.reviewReason,'请同时提供系统提示编号与复核理由')
      const view=await session(ctx,r.commentId,'review')
      requireFact(view.matched && !view.draft && !view.readOnly && Array.isArray(view.messages) &&
        view.messages.every((m:Result)=>m.notice && !m.media && !m.quota),'不能确认仅含系统提示的可写会话')
      reviewed=reviewedNotices(view.messages,r.systemIds)
      await ctx.report({type:'progress',message:'复核平台提示 '+reviewed.length+' 条 · '+r.reviewReason.slice(0,160)})
    }
    return contact(ctx,r.commentId,r.reason,r.text,true,undefined,r.tags,reviewed,r.review)
  })
const checkLogin=action('首次完整核实登录。身份存疑时只读复核，可指定本轮页面 label，最终核实传 final:true',
  {label:z.string().regex(/^p\d+$/).optional(),final:z.boolean().optional()},async(ctx,{label,final})=>{
    const account=ctx.order.account.account
    const prior=ctx.memory.get('identity')===account
    const r=await ctx.read('check',{recheck:prior,reviewLabel:prior?label:undefined,finalCheck:!!final})
    requireFact(r.ok && (r.self_user_id||r.identity)===account,'未核实登录账号')
    if(isXhsCommentTask(ctx.order.task.kind) && r.closeOnly) {
      const {id,keyword,label}=r.closeOnly
      requireFact(ref.safeParse(id).success && label==='p1' && typeof keyword==='string' && keyword,'保留页归属异常')
      ctx.memory.delete('current')
      works(ctx).clear()
      ctx.memory.set('closeOnly',{noteId:id,keyword,label})
    }
    ctx.memory.set('identity',account)
    return r
  })
// 续领后仅可从重新核实的同一条评论进入。补证从不经过 ctx.write。
const reviewCommentMessage=action('凭本单未决操作编号只读复核原私信。跨轮需先打开原作品并读到原评论，不发送、不清草稿。',
  {operationId:z.uuid()},async(ctx,{operationId})=>{
    const pending=(await ctx.status()).pending.find(p=>p.operationId===operationId && p.status==='unknown' && p.action==='message')
    requireFact(pending && 'text' in pending && pending.text && pending.noteId && pending.commentId,'本单没有相应的待核实私信')
    const {commentId,noteId,target:user,text}=pending
    const {intent}=target(ctx,commentId,true)
    requireFact(intent.target===user && intent.noteId===noteId,'请先回到原作品核对评论和对象')
    const result={operationId,target:user,result:'unknown',reviewOnly:true,detail:'未取得唯一有效回执，保留原操作，禁止重发'}
    const read=async()=>{
      const view=await session(ctx,commentId,ctx.memory.has('session:'+commentId)?'review':'revisit')
      if(!view.matched || view.target!==user || view.draft || !Array.isArray(view.messages)) return
      const matches=view.messages.filter((m:Result)=>m.fromMe && m.text===text &&
        (!m.system || m.bubble && m.rejected==='对方仅接收互关用户的私信'))
      if(matches.length!==1) return
      const msg=matches[0]
      if(msg.rejected==='对方仅接收互关用户的私信') return {rejected:true,id:msg.id}
      if(!msg.rejected && /^[1-9]\d*$/.test(msg.id)) return {rejected:false,id:String(msg.id)}
    }
    const first=await read()
    if(!first) return result
    const stable=await read()
    if(!stable || first.id!==stable.id || first.rejected!==stable.rejected) return result
    const ack=await ctx.report({type:'proof',proof:{operationId,eventId:crypto.randomUUID(),account:ctx.order.account.account,
      target:user,noteId,commentId,text,at:ctx.evidenceAt(),outgoing:true,...(stable.rejected?
        {result:'failed' as const,observed:'rejected' as const,detail:'复核原会话，唯一本方同文消息明确被收件人拒收'}:
        {result:'confirmed' as const,receiptId:stable.id,detail:'两次只读核实原会话、唯一本方同文消息和正式编号'})}})
    return {operationId,target:user,result:ack.accepted,reviewOnly:true}
  })
const xhsWorks:Actions={...managedWorks,
  processed:action('报告本篇明确状态。调查结束且意向用户都已处理用 done，确无有效目标用 empty。有待办、未决或待处理用户用 partial，技术中断用 technical。关页不等于完成。',{
    reason,noteId:ref.optional(),state:workState,excluded:xhsExclusions.optional().describe('可选，按本篇去重评论累计分类，每条仅归一类。eligible 可联系、history 历史去重、excluded 明确排除、irrelevant 非目标、weak 意向不足、promotion 推广、chat 已有会话、noEntry 无入口、identity 身份待核、technical 技术不可达、remaining 待处理。仅填数量。')
  },markProcessed.run),
}
export const xhsComments:Actions={...common,sort,check:checkLogin,...xhsWorks,search:commentSearch,
  review_comment:reviewComment,
  comment:action('按笔记及真实需求现场生成定向回复',generated,(ctx,r)=>contact(ctx,r.commentId,r.reason,r.text,false,undefined,r.tags)),
}
const dyWork:Actions={...common,...managedWorks,check:checkLogin,search:commentSearch,
  scroll_comments:action('在当前作品评论区滚动一屏，默认向下，up 回看上一屏。按需用 read_comments 重新核实原评论。',
    {direction:z.enum(['up','down']).default('down')},
    (ctx,{direction})=>ctx.read('scroll_comments',{...detail(current(ctx)),direction})),
  processed:{...managedWorks.processed,description:'按需记录本次调查结论。done 已完成，empty 无有效目标，partial 未完成或有未决，technical 技术中断。阅读或关页不自动登记。'},
}
export const legacyDyComments:Actions={...dyWork,...archivedReply}
export const dyComments:Actions={...dyWork,
  comment:action('根据项目资料、作品、原评论和讨论上文自主生成回复。text 填本次实际发送的单行正文，reason 简述判断依据。仅定向回复原评论。',
    generated,(ctx,r)=>contact(ctx,r.commentId,r.reason,r.text,false,undefined,r.tags)),
}
export const dyCommentMessages:Actions={...dyWork,...conversation,message,review_message:reviewCommentMessage,
  dismiss_inbox:action('仅收起原评论用户主页的消息列表，不操作会话或发送消息',{commentId:ref},
    (ctx,r)=>session(ctx,r.commentId,'dismiss')),
}
export const xhsCommentMessages:Actions={...common,check:checkLogin,...xhsWorks,...conversation,...reviewMessages,sort,search:commentSearch,message:xhsMessage,
  inspect_comment_user:action('只读核实对象与关注状态。diagnostic=true 从原评核实会话、编辑器和 Enter 路径，无需待发首信，不输入、不发送',{commentId:ref,diagnostic:z.boolean().optional()},(ctx,{commentId,diagnostic})=>
    session(ctx,commentId,diagnostic?'diagnostic':'inspect')),
  follow:action('核实原评论用户与关系，仅关注未关注者。确认后立即处理首信，本动作不发信',{commentId:ref,reason},async(ctx,{commentId,reason,draft,review}:Result)=>{
    const {intent,params,comment}=target(ctx,commentId)
    const issue=outreachError(ctx.order,{action:'follow',context:comment,draft,review})
    if(issue) throw Error('未关注，首信预审未通过。'+issue)
    const verify=()=>session(ctx,commentId,'inspect')
    const r=await verify()
    if(r.policy!=='follow' || r.target!==intent.target || r.after!=='unfollowed')
      return {skipped:true,reason:r.policy||r.skip||'用户状态不符'}
    return ctx.write({...intent,context:comment,action:'follow',reason,relation:'unfollowed',...(review && {draft,review})},'dm_comment_user',
      {...params,mode:'follow'},r=>followProof(intent.target,r,verify))
  }),
}

// 未启用项目审核的历史快照继续使用原工具签名。审核不在浏览器中预填或试发。
export const projectComments:Actions={...xhsComments,
  comment:action('定向回复原评，说明己方业务和一个站内下一步。review 核对原评、项目事实、邀请语。',{...generated,review:outreachReview},
    (ctx,r)=>contact(ctx,r.commentId,r.reason,r.text,false,undefined,r.tags,undefined,r.review)),
}
export const projectMessages:Actions={...xhsCommentMessages,
  follow:action('先预审 draft 首信及 review，通过后才可关注原评用户。核实新增关注后另行处理首信，本动作不发信。',
    {commentId:ref,reason,draft:firstDraft,review:outreachReview},xhsCommentMessages.follow.run),
  message:action('结合需求说明己方业务，直接邀请对话，不再索要私信。核对最终正文及 review。'+xhsMessage.description,
    {...messageFields,review:outreachReview},xhsMessage.run),
}
