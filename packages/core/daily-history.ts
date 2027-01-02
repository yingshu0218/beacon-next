import { dayKey, inFlight } from './daily-goals.ts'
import { needsReview, openOrderIds } from './history.ts'
import { isCommentTask, openOperation, pendingDyHandoff, writes, type DailyChannel, type Order, type State, type Task } from './model.ts'
import { isMutual } from './mutual.ts'
import { pendingStats, protectionKeys, unfinishedInvitations, type Operation } from './operations.ts'
import { supplementGuard, type DailyGuard } from './task-governance.ts'

// 仅核验原单，不结清、不解锁。必须有原轮收尾和对象回执，不能用已脱敏的看板记录推断。
function protectedObjects(o:Order,rows:Operation[],now:number) {
  const last=o.attempts.at(-1)
  if(o.protocol!==2 || !o.write || !(isMutual(o.task.kind) || isCommentTask(o.task.kind)) ||
    !Number.isFinite(o.start) || !(o.deadline>o.start && o.deadline<=now) || dayKey(o.start)>=dayKey(now) ||
    o.businessDay && o.businessDay!==dayKey(o.start) || inFlight(o.status) || o.control || o.hold || o.dyPending ||
    o.stats.pending || o.stats.quotaUnknown || o.followRollbacks?.ended || pendingDyHandoff(o) ||
    o.stopReason && !['user','greetingLimit'].includes(o.stopReason) ||
    !last?.manual || o.attempts.some(a=>!a.end || a.end>now || a.status==='running' || a.identityReview ||
      a.manual && (!a.receipts?.length || !['finished','stopped','failed','done','paused'].includes(a.manual.phase)))) return
  // 窗口结束后 nextAttempt 已不可领取。收尾序列或原操作回执缺失时仍须人工对账。
  if(rows.some(r=>!r.intent || !r.id)) return
  const open=rows.filter(openOperation)
  if(open.some(r=>r.status!=='unknown')) return
  const invitations=unfinishedInvitations(rows)
  if(!open.length && !invitations.length || o.stats.uncertain && !open.length) return
  const counts=pendingStats(rows)
  if(Object.entries(counts).some(([k,n])=>(o.stats[k]??0)!==n)) return
  for(const r of [...open,...invitations]) {
    const i=r.intent, proof=r.evidence?.at(-1)
    if(!/^[\w-]{1,200}$/.test(i.target??'') || !(writes[r.kind] as readonly string[])?.includes(i.action) ||
      !r.keys?.length || i.operationId!==r.id || i.account!==o.account.account ||
      i.profile!==o.account.profile || r.account!==i.account || r.platform!==o.account.platform ||
      r.taskId!==o.task.id || r.projectId!==o.project.id || r.kind!==o.task.kind || !(r.deadline<=now) ||
      !o.attempts.some(a=>a.id===r.attemptId && a.deviceId===r.deviceId) ||
      !proof || proof.operationId!==r.id || proof.accepted!==r.status || proof.target!==i.target || proof.account!==i.account ||
      isCommentTask(r.kind) && (!i.noteId || !i.commentId) ||
      !protectionKeys(o,i).every(k=>r.keys.includes(k))) return
  }
  return {orderId:o.id,unknown:open.length,invitations:invitations.length}
}

// 每份快照只分组一次。原单缺失、依赖未交接或另有未对账记录时，不作历史放行。
function guardIndex(s:State,now:number) {
  const indexed={...s,operations:s.operations?.filter(openOperation)}
  const open=openOrderIds(indexed)
  const verified=new Map<string,DailyGuard['history'][number]>()
  const rows=new Map<string,Operation[]>()
  const referenced=new Set([...s.orders.map(o=>o.dependsOn),...s.plans.filter(p=>p.enabled).map(p=>p.dependsOn)])
  for(const o of s.orders) if(o.deadline<=now && !o.dependsOn && !referenced.has(o.id) && needsReview(o,open))
    rows.set(o.id,[])
  if(rows.size) {
    for(const r of s.operations??[]) rows.get(r.orderId)?.push(r)
    for(const r of s.businessRecords??[]) if(openOperation(r) &&
      !rows.get(r.orderId)?.some(x=>x.id===r.id && x.status===r.status)) rows.delete(r.orderId)
    for(const o of s.orders) {
      const group=rows.get(o.id)
      const proof=group?.length && protectedObjects(o,group,now)
      if(proof) verified.set(o.id,proof)
    }
  }
  return (t:Task,account:string,channel:DailyChannel,exceptId?:string)=>
    supplementGuard(indexed,t,account,channel,exceptId,verified,open)
}

export function dailyGuards(s:State,now:number) {
  const today=dayKey(now)
  const goals=s.dailyGoals?.filter(g=>g.day===today)
  if(!goals?.length) return
  const check=guardIndex(s,now)
  const tasks=new Map(s.tasks.map(t=>[t.id,t]))
  const result:Record<string,DailyGuard>={}
  for(const g of goals) {
    const t=tasks.get(g.taskId)
    if(!t || t.archived) continue
    const guard=check(t,g.account,g.channel)
    if(guard.blockedBy || guard.history.length) result[g.id]=guard
  }
  return result
}

export function checkSupplement(s:State,t:Task,account:string,channel:DailyChannel,now:number,exceptId?:string) {
  const {blockedBy,history}=guardIndex(s,now)(t,account,channel,exceptId)
  if(blockedBy!==undefined) throw Error('同一账号和渠道仍有在途或未决操作，请先核对或续领原单，刷新后再补量')
  return history
}
