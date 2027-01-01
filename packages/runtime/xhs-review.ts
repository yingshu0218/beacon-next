import {z} from 'zod'
import {xhsMessageId} from '../core/mutual.ts'
import {requireFact,type Proof} from '../core/operations.ts'
import {verified} from './lead-tools.ts'
import {action,type ActionContext} from './task-tools.ts'
import type {Result} from './ego.ts'

export function matchesSource(note:Result,commentId:string,user:string,source:Result) {
  const row=note?.comments?.get(commentId)
  const parent=row?.parent_comment_id
  return !!(row && user && row.user_id===user && !row.changed && !row.unconfirmed && !note.changed?.has(commentId) &&
    source.nickname && row.nickname===source.nickname && source.commentText && row.text===source.commentText &&
    (parent||null)===(source.parentCommentId||null) && (!parent || source.parentText &&
      (row.parent_text||note.comments.get(parent)?.text)?.slice(0,1500)===source.parentText))
}

// 只有 EGO 确认原标签已消失才丢弃引用。强制从原评论重新读取，不在本次调用中重放操作。
export function forgetSession(ctx:ActionContext,commentId:string,user:string,row:Result) {
  if(ctx.order.task.kind!=='xhs_comment_dm' || !row.sessionGone || !row.ok || row.target!==user) return false
  const key='session:'+commentId, prior=ctx.memory.get(key)
  if(prior && (prior.user!==user || prior.note.note_id!==row.noteId)) return false
  const n=ctx.memory.get('current')
  const note=prior?.note??n
  if(!note || note.note_id!==row.noteId)return false
  const original=note.comments.get(commentId)
  if(original)ctx.memory.set('lostSession:'+commentId,{noteId:row.noteId,user,source:{
    nickname:original.nickname,commentText:original.text,parentCommentId:original.parent_comment_id,
    parentText:(original.parent_text||note.comments.get(original.parent_comment_id)?.text)?.slice(0,1500),
  }})
  ctx.memory.delete(key)
  if(n?.note_id===row.noteId) n.comments.delete(commentId)
  return true
}

async function verify(ctx:ActionContext,operationId:string,kind:'message'|'follow'|'comment') {
  verified(ctx)
  const account=ctx.order.account.account
  const status=await ctx.status()
  const item=status.pending.find(p=>p.operationId===operationId && p.action===kind && p.status==='unknown')
  requireFact(item && 'source' in item && item.source && item.commentId && item.noteId,'本单没有可复核的未决操作或原始上下文')
  const {noteId,commentId,target,text,source}=item
  const unknown=(detail:string)=>({operationId,target,result:'unknown',reviewOnly:true,detail})
  const submit=async(extra:Partial<Proof>,detail:string)=>{
    const ack=await ctx.report({type:'proof',proof:{operationId,target,account,noteId,commentId,
      eventId:crypto.randomUUID(),at:ctx.evidenceAt(),result:'confirmed',detail,...extra}})
    return {operationId,target,result:ack.accepted,reviewOnly:true,detail}
  }
  const n=ctx.memory.get('current'), binding=ctx.memory.get('session:'+commentId)
  const bound=binding?.note.note_id===noteId && binding?.user===target &&
    matchesSource(binding.note,commentId,target,source)
  const current=n?.note_id===noteId && matchesSource(n,commentId,target,source)
  const params={expectedNoteId:noteId,comment_id:commentId,selfUserId:account,expectedUserId:target,
    expectedText:source.commentText,expectedParent:source.parentCommentId??null,expectedParentText:source.parentText,nickname:source.nickname,
    keyword:item.keyword,homeLabel:bound?binding.label:undefined,chatLabel:bound?binding.chatLabel:undefined}
  if(kind==='comment') {
    requireFact(current && text,'从原搜索结果打开笔记并读到原评论后再复核')
    const check=await ctx.read('review_comment',{...params,expectedReply:text})
    if(!check.matched || !check.id || check.target!==target || check.commentId!==commentId || check.noteId!==noteId ||
      check.account!==account || check.text!==text) return unknown('未找到唯一且归属清晰的本方回复，保留未决')
    return submit({text,receiptId:check.id,outgoing:true},'只读复核原评及唯一的本方定向回复')
  }
  requireFact(current || bound,'请从原笔记重读该条评论以恢复只读核对，禁止重发')
  const read=async(view:string)=>{
    const row=await ctx.read('inspect_comment_user',{...params,view})
    if(forgetSession(ctx,commentId,target,row)) return row
    if(row.label && row.target===target) ctx.memory.set('session:'+commentId,
      {note:bound?binding.note:n,user:target,label:row.label,chatLabel:row.chatLabel})
    return row
  }
  if(kind==='follow') {
    requireFact(item.targetHold,'本次关注没有可单独复核的目标证据')
    const row=await read(bound?'relation':'inspect')
    if(row.target!==target || row.after!=='followed') return unknown('原关注仍不明，保留占额，不补点、不发信')
    return submit({relation:'followed'},'只读复核原评论作者主页已关注')
  }
  requireFact(text,'未记录原私信正文')
  // 续领后只能经原评恢复页面。复核不使用写入口，不要求存在可编辑输入框。
  const match=(row:Result)=>{
    if(row.target!==target || !row.matched || row.draft || !row.chatLabel) return
    const hits=(row.messages||[]).filter((m:Result)=>m.mine && m.bubble && m.text===text && (!m.notice || m.rejected==='recipientRejected'))
    if(hits.length!==1) return
    const msg=hits[0]
    if(msg.rejected==='recipientRejected') return {label:row.chatLabel,rejected:true}
    if(!msg.rejected && msg.id && xhsMessageId(msg.id,account,target)) return {label:row.chatLabel,id:msg.id}
  }
  const first=match(await read(bound && (binding.chatLabel || !current)?'review':'prepare'))
  const second=first && match(await read('review'))
  if(!first || !second || first.label!==second.label || first.id!==second.id || first.rejected!==second.rejected)
    return unknown('原会话、方向、正文或正式编号不足，保持未决，不再发送')
  if(first.rejected) return submit({result:'failed',observed:'rejected',text,outgoing:true},'原会话两次读到本方本次消息明确拒收')
  return submit({text,outgoing:true,receiptId:first.id},'原会话两次读到同一有效编号、本方方向及原文')
}
const input={operationId:z.uuid()}
export const reviewComment=action('按本单未决 operationId 只读核实原评与新增回复。先读到原评论，不能补发',input,
  (ctx,r)=>verify(ctx,r.operationId,'comment'))
export const reviewMessages={
  review_message:action('按本单未决 operationId 只读核实首信。无原会话时先重读原评，绝不重发',input,
    (ctx,r)=>verify(ctx,r.operationId,'message')),
  review_follow:action('按原 operationId 只读核实被隔离的关注。无原主页时先重读原评，不补点',input,
    (ctx,r)=>verify(ctx,r.operationId,'follow')),
}
