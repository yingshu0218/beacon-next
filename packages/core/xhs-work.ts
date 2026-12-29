import {createHash} from 'node:crypto'
import type {Intent} from './operations.ts'
import type {Order, State} from './model.ts'

const digest=(...values:unknown[])=>createHash('sha256').update(JSON.stringify(values)).digest('hex')
type Source=Pick<Intent,'noteId'|'commentId'|'target'|'keyword'|'context'>

// 未联系的浏览者不落姓名、账号、正文。每次读屏只回传本单内可比较的摘要。
export function xhsReadKey(orderId:string,noteId:string,commentId:string) {
  return digest(orderId,noteId,commentId)
}
export function xhsSource(orderId:string,i:Source) {
  const c=i.context
  return digest(orderId,i.noteId,i.keyword,i.commentId,i.target,c?.nickname,c?.commentText,c?.parentCommentId,c?.parentText)
}
export function xhsCoverage(o:Order,note?:string) {
  const read=new Set<string>()
  for(const a of o.attempts) for(const [id,keys] of Object.entries(a.xhsReads??{}))
    if(!note || id===note) for(const key of Object.keys(keys)) read.add(key)
  return read.size
}
export function xhsReplyKeys(project:string,noteId:string,commentId:string,userId:string) {
  return [digest('小红书',project,'comment','reply',commentId),digest('小红书',project,'comment','user',noteId,userId)]
}
export const xhsFirstContactKey=(project:string,target:string)=>digest('小红书',project,'beforeDM',target)
export const xhsMessageKey=(project:string,target:string)=>digest('小红书',project,'dm',target)

// 老版本留言键包含单号。按原记录补算保护，不修改历史键或原回执。
// 已纠正及提交失败仍受保护，明确未提交和主动跳过均没有提交事实。
export function xhsProtections(s:State,o:Order) {
  const dm=o.task.kind==='xhs_comment_dm', project=o.project.id, keys=new Set<string>()
  for(const r of s.operations??[]) {
    if(r.projectId!==project || r.platform!=='小红书' || r.status==='notSubmitted'||r.status==='skipped') continue
    const {action,target,commentId,noteId}=r.intent
    if(dm) {
      if(action==='message' && r.kind==='xhs_comment_dm') keys.add(xhsMessageKey(project,target))
      if(action==='follow' && r.kind==='xhs_comment_dm') keys.add(xhsFirstContactKey(project,target))
    } else if(action==='comment' && noteId && commentId) {
      for(const key of xhsReplyKeys(project,noteId,commentId,target)) keys.add(key)
    }
  }
  for(const c of s.contacts) {
    if(c.projectId!==project || c.platform!=='小红书') continue
    if(dm && c.channel==='dm') keys.add(xhsMessageKey(project,c.userId))
    if(!dm && c.channel!=='dm') for(const key of xhsReplyKeys(project,c.noteId,c.commentId,c.userId)) keys.add(key)
  }
  return keys
}
export function xhsIntentKeys(o:Order,i:Intent) {
  if(o.task.kind==='xhs_leads' && i.action==='comment' && i.noteId && i.commentId)
    return xhsReplyKeys(o.project.id,i.noteId,i.commentId,i.target)
  if(o.task.kind==='xhs_comment_dm') return i.action==='follow' ?
    [xhsFirstContactKey(o.project.id,i.target),xhsMessageKey(o.project.id,i.target)] : [xhsMessageKey(o.project.id,i.target)]
  return []
}
