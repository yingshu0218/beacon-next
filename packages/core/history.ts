import { openOperation, orderGoal, type Order, type State } from './model.ts'
import { isMutual } from './mutual.ts'
import { settleWindow } from './settlement.ts'
import { dayKey, resultOf } from './daily-goals.ts'
export { dayKey } from './daily-goals.ts'

export const closed = (o:Order) => ['done','stopped','failed','expired','partial','skipped'].includes(o.status)
export function openOrderIds(s:State) {
  const ids=new Set<string>()
  for(const rows of [s.operations,s.businessRecords]) for(const r of rows??[]) if(openOperation(r)) ids.add(r.orderId)
  return ids
}
export function unsettled(stats:Order['stats']) {
  return !!(stats.uncertain || stats.unresolved || stats.pendingQuota || stats.pending || stats.pendingFollows ||
    stats.unknownMessages || stats.invitations)
}
export function needsReview(o:Order & {hasPendingAction?:boolean},open?:ReadonlySet<string>) {
  return o.status==='review' || unsettled(o.stats) || !!o.dyPending || !!o.hasPendingAction || !!o.hold ||
    !!o.control || o.attempts.some(a=>a.identityReview || a.status==='running') || !!open?.has(o.id)
}
export const currentOrder = (o:Order,open?:ReadonlySet<string>) => !closed(o) || needsReview(o,open)
export const completedAt = (o:Order) => ['expired','partial'].includes(o.status) ? o.deadline :
  o.attempts.at(-1)?.end || o.created

// 只清理过程数据。每张历史单保留最小成果索引，联系、互关、线索和去重数据独立保存。
export function clearOrders(s:State, ids:Set<string>) {
  const selected=s.orders.filter(o=>ids.has(o.id))
  const open=openOrderIds(s)
  const blocked=new Set([...s.plans.map(p=>p.dependsOn),...s.orders.filter(o=>!ids.has(o.id)).map(o=>o.dependsOn)])
  if (selected.length!==ids.size || selected.some(o=>blocked.has(o.id) || currentOrder(o,open)))
    throw Error('仅可清理已结束、没有待核实操作和前置依赖的执行单')
  for (const o of selected) {
    for (const device of new Set(o.attempts.filter(a=>a.deliveryOnly).map(a=>a.deviceId))) {
      const removed=(s.clearedDeliveries ??= {})
      ;(removed[device] ??= []).push(o.id)
    }
    if (o.planId) (s.archivedPlans ??= {})[o.planId]=[s.archivedPlans?.[o.planId] || '',dayKey(o.start)].sort().at(-1)!
    if (o.task.limit>0 || o.dailyGoalId || Object.values(o.stats).some(Boolean) || s.operations?.some(r=>r.orderId===o.id) ||
        s.contacts.some(c=>c.orderId===o.id) || s.tenders?.some(t=>t.orderId===o.id)) {
      const row=resultOf(o,s.tasks.find(t=>t.id===o.task.id))
      const goal=o.dailyGoalId && s.dailyGoals?.find(g=>g.id===o.dailyGoalId)
      if(goal) row.canonicalTaskId=goal.canonicalTaskId
      ;(s.archivedResults ??= []).push(row)
    }
    if (isMutual(o.task.kind)) for (const c of s.contacts) {
      if (c.orderId!==o.id || c.channel!=='dm' || s.mutualRecords?.some(r=>r.orderId===o.id && r.userId===c.userId)) continue
      // 仅已验证先关注再发送的评论来源回执可补录。时间未知时不猜测关注时间。
      if (o.task.kind==='xhs_mutual' && o.stats.followed >= o.stats.sent)
        (s.mutualRecords ??= []).push({id:c.attemptId+'-'+c.userId,projectId:c.projectId,taskId:c.taskId,taskName:o.task.name,
          orderId:o.id,attemptId:c.attemptId,account:c.account,platform:c.platform,userId:c.userId,nickname:c.nickname,
          source:'作品评论',keyword:c.keyword,noteId:c.noteId,reason:'历史评论来源回执',at:c.confirmedAt,
          follow:'confirmed',followAt:0,followDetail:'历史回执，关注时间未知',message:'confirmed',messageAt:c.confirmedAt,
          messageDetail:'已确认',messageId:c.replyId,text:c.replyText,reciprocal:'pending'})
    }
  }
  // 只有原客户端明确证明未提交的社交动作才随过程释放，保留脱敏总数和真实动作。
  if(s.operations) s.operations=s.operations.filter(r=>!(ids.has(r.orderId) &&
    ['抖音','小红书'].includes(r.platform) && r.status==='notSubmitted' &&
    r.evidence.some(p=>p.accepted==='notSubmitted') && !r.evidence.some(p=>p.outgoing || p.receiptId)))
  s.orders=s.orders.filter(o=>!ids.has(o.id))
}

export function expireOrders(s:State,now:number) {
  const days=s.retentionDays ?? 30
  const referenced=new Set([...s.plans.map(p=>p.dependsOn),...s.orders.map(o=>o.dependsOn)])
  const remove=new Set<string>()
  const open=days?openOrderIds(s):undefined
  for (const o of s.orders) {
    if (o.protocol===2) settleWindow(o,now)
    else if (o.status==='recovering' && (o.recoverUntil ?? 0)<=now) o.status='waiting'
    if (o.protocol!==2 && o.status!=='running' && o.stats.uncertain && o.status!=='stopped') o.status='review'
    if (o.protocol!==2 && ['waiting','paused','scheduled','queued','recovering'].includes(o.status) && now>=o.deadline) {
      const goal=orderGoal(o)
      o.status=goal.completed ? (goal.remaining?'partial':'done') : 'expired'
      o.message='执行窗口已结束，保留已有成果'
    }
    if (days && !currentOrder(o,open) && !referenced.has(o.id) && completedAt(o)<=now-days*86400000) remove.add(o.id)
  }
  if (remove.size) clearOrders(s,remove)
}
