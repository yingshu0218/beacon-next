import { contactFor, contactReceipt, dyContactReceipt } from './contacts.ts'
import { isDyCommentTask, mutualReview, mutualSkip, type Order, type State } from './model.ts'
import { isMutual, xhsMessageId } from './mutual.ts'
import { businessOutcome, openOperation, pendingStats, recalculate, requireFact, type Operation, type Outcome, type Proof } from './operations.ts'

/** 对不完整的成功声明一律保留未决，不能让异常回执重新开放写入。 */
function verdict(s:State,r:Operation,p:Proof):Outcome {
  const i=r.intent
  if(p.target!==i.target || p.account!==r.account) return 'unknown'
  if(p.result==='notSubmitted') return r.status==='pending' && !p.receiptId && !p.outgoing ? 'notSubmitted':'unknown'
  if(p.code==='recipientRejected' && r.kind==='dy_mutual') {
    return i.action==='message' && p.result==='failed' && p.observed==='rejected' && p.outgoing &&
      p.text===i.text && p.noteId===i.noteId && p.commentId===i.commentId?'failed':'unknown'
  }
  if(p.observed==='rejected') return 'failed'
  if(p.result==='failed') return (p.relation==='unfollowed' && i.action==='follow')?'failed':'unknown'
  if(i.action==='unfollow') {
    return p.result==='confirmed' && p.relation==='unfollowed' && p.followLabel ? 'confirmed' : 'unknown'
  }
  if(i.action==='follow') {
    if(p.result==='requested' && p.relation==='requested' && r.platform==='抖音') return 'requested'
    return p.result==='confirmed' && p.relation==='followed'?'confirmed':'unknown'
  }
  if(i.job && i.job!==p.job) return 'unknown'
  if(i.action==='publish' && (p.observed==='postReview' || p.observed==='received')) return 'submitted'
  if(p.result!=='confirmed') return 'unknown'
  if(i.action==='publish') return p.observed==='listed' && p.receiptId?'confirmed':'unknown'
  if(i.action==='company') return p.observed==='created'?'confirmed':'unknown'
  if(i.action==='greet') return p.observed==='greeted'?'confirmed':'unknown'
  if(!p.outgoing || p.text!==i.text || p.noteId!==i.noteId || p.commentId!==i.commentId) return 'unknown'
  if(!p.receiptId) {
    if(!['send','followUp'].includes(i.action) || p.observed!=='persisted') return 'unknown'
  } else {
    if((r.kind==='xhs_mutual'||r.kind==='xhs_comment_dm') && i.action==='message' && !xhsMessageId(p.receiptId,r.account,i.target)) return 'unknown'
    if(/^(-|0+$)/.test(p.receiptId) || p.receiptId===i.commentId ||
      (r.platform==='抖音' && i.action==='message' && !/^[1-9]\d*$/.test(p.receiptId))) return 'unknown'
    if(s.operations?.some(x=>x.id!==r.id && x.platform===r.platform && x.account===r.account &&
      x.evidence.some(ev=>ev.accepted==='confirmed' && ev.receiptId===p.receiptId)) ||
      s.contacts.some(c=>c.platform===r.platform && c.account===r.account && c.id!==r.id && c.replyId===p.receiptId)) return 'unknown'
  }
  if(!isMutual(r.kind) && ['message','comment'].includes(i.action) && !p.comment && !i.context) return 'unknown'
  return 'confirmed'
}

function updateMutual(s:State,r:Operation,p:Proof) {
  const i=r.intent, id=r.legacyRecord??r.linked??r.id
  const rows=s.mutualRecords??=[]
  const row=rows.find(x=>x.id===id)
  if(r.status==='notSubmitted') return
  const result=r.status==='submitted'?'unknown':r.status
  if(i.action==='message') {
    const privacySkip=businessOutcome(r)==='skipped'
    if(row) Object.assign(row,{message:privacySkip?'skipped':result,privacySkip:privacySkip||undefined,
      messageDetail:p.detail,messageAt:p.at,text:i.text,messageId:p.receiptId})
    return
  }
  if(row) {
    Object.assign(row,{follow:result,followDetail:p.detail})
    if(result!=='confirmed') delete row.reciprocal
    else row.reciprocal??='pending'
  }
  else rows.unshift({id,projectId:r.projectId,taskId:r.taskId,taskName:r.taskName,orderId:r.orderId,
    attemptId:r.attemptId,account:r.account,platform:r.platform,userId:i.target,nickname:i.recipient!,
    profile:p.profile,region:p.region,source:i.source!,keyword:i.keyword||'',noteId:i.noteId,reason:i.reason,
    at:p.at,followAt:p.at,follow:result,followDetail:p.detail,reciprocal:result==='confirmed'?'pending':undefined})
}

function projectContact(s:State,r:Operation,p:Proof,now:number) {
  const i=r.intent
  if(!['message','comment'].includes(i.action)) return
  const previous=s.contacts.find(c=>c.id===r.id)
  if(r.status!=='confirmed') {
    if(previous) previous.corrected=true
    return
  }
  const raw={...(i.context??p.comment),noteId:i.noteId,commentId:i.commentId,keyword:i.keyword||'',userId:i.target,
    replyId:p.receiptId,...(i.template?{template:i.template}:{replyText:i.text}),confirmedAt:p.at}
  const receipt=(isDyCommentTask(r.kind)?dyContactReceipt:contactReceipt).parse(raw)
  // 已按原单快照验证过话术，补证时不能依赖可能已经改版的项目。
  const pool:string[]=[]
  if(i.template && i.text) pool[i.template-1]=i.text
  const row=contactFor({id:r.orderId,project:{id:r.projectId,dyReplies:pool},task:{id:r.taskId,kind:r.kind},
    account:{account:r.account}},r.attemptId,previous?.ordinal??1+s.contacts.filter(c=>c.orderId===r.orderId).length,
    receipt,now)
  row.id=r.id
  row.reason=i.reason
  if(previous) Object.assign(previous,row,{corrected:false})
  else s.contacts.unshift(row)
}

export function applyProof(s:State,source:Order,p:Proof,now:number,correction?:string,allowTargetSkip=false) {
  const r=s.operations?.find(x=>x.id===p.operationId)
  const a=source.attempts.at(-1)
  requireFact(r && a?.manual?.agent && r.projectId===source.project.id && r.platform===source.account.platform &&
    r.account===source.account.account && p.account===r.account && p.target===r.intent.target,'无法核实证据归属')
  const duplicate=r.evidence.find(x=>x.eventId===p.eventId)
  if(duplicate) {
    requireFact(Object.entries(p).every(([key,value])=>JSON.stringify(duplicate[key as keyof Proof])===JSON.stringify(value)) &&
      duplicate.correction===correction,'同一证据编号内容不同')
    return r
  }
  requireFact(r.status!=='skipped' && r.status!=='notSubmitted','已跳过或没有实际提交的操作不能补记成功')
  const origin=s.orders.find(x=>x.id===r.orderId)
  if((r.kind==='xhs_mutual' || (origin && mutualReview(origin,origin.attempts.find(a=>a.id===r.attemptId)))) &&
    r.intent.action==='message' && r.status==='unknown') {
    // 来源由原操作绑定，显式冲突仍交给 verdict 拒绝。
    p={...p,noteId:p.noteId??r.intent.noteId,commentId:p.commentId??r.intent.commentId}
  }
  // 归属已核实的证据统一容许 60 秒偏差，只校正业务时间，保留原始 at 和指纹。
  const rawAt=p.at
  const effectiveAt=Math.min(now,Math.max(r.at,rawAt))
  requireFact(now>=r.at && Math.abs(rawAt-effectiveAt)<=60000,'证据时间异常')
  if(rawAt!==effectiveAt)p={...p,at:effectiveAt}
  const archived=s.archivedResults?.find(x=>x.id===r.orderId)
  requireFact(origin || archived,'找不到原成果索引')
  const prior=r.status
  if(p.peerFollows) requireFact((r.kind==='xhs_mutual'||r.kind==='xhs_comment_dm') && r.intent.action==='message' && prior==='pending' &&
    r.attemptId===a.id && r.deviceId===a.deviceId && r.orderId===source.id,'仅原操作首次回执可记录双方关系')
  // 只结清实际收到的原轮目标异常。缺回执、身份异常和授权冲突不能据此推定已跳过。
  const verdictResult=verdict(s,r,p)
  const skip=allowTargetSkip && prior==='pending' && !correction && source===origin && r.attemptId===a.id &&
    r.deviceId===a.deviceId && mutualSkip(source,a) && p.result==='unknown' && verdictResult==='unknown' &&
    !p.receiptId && !p.observed && !p.relation && !p.outgoing &&
    (r.intent.action==='message' ? p.code==='messageUnverified' && p.noteId===r.intent.noteId && p.commentId===r.intent.commentId :
      r.intent.action==='follow' && ['followUnverified','followReverted','restrictedTarget','targetPageMissing'].includes(p.code??''))
  const decision=skip?'skipped':verdictResult
  if(correction) {
    requireFact(r.status!=='pending' && decision!=='notSubmitted' && decision!=='unknown','纠正需要明确证据')
    if(prior==='confirmed' && decision!=='confirmed')
      requireFact(p.observed==='rejected','后续关系变化不能推翻历史成果，需原操作错误的明确证据')
  } else if(!openOperation(r)) {
    requireFact(decision===prior,'原操作已验收。变更历史结果须提供纠正理由和证据')
  }
  if(p.result==='notSubmitted') requireFact(a.id===r.attemptId && a.deviceId===r.deviceId && !correction,'仅原执行端可证明未提交')
  if(decision!=='unknown') delete r.targetHold
  else if(prior==='pending' && p.result==='unknown' && r.intent.action==='follow' && source===origin &&
    a.id===r.attemptId && a.deviceId===r.deviceId && (isMutual(r.kind)||r.kind==='xhs_comment_dm' && !!p.code)) {
    // 只隔离原执行轮次已回报的单目标结果。在途授权、冲突证据与独立安全事件不在此放行。
    if(p.code==='restrictedTarget'||p.code==='targetPageMissing') r.targetHold=p.code
    else if(!p.code || p.code==='followReverted' || p.code==='followUnverified' ||
      isMutual(r.kind) && p.code==='followIdentityPending' && prior==='pending') r.targetHold='followUnverified'
  }
  r.status=decision
  r.evidence.push({...p,at:rawAt,...(rawAt!==effectiveAt && {effectiveAt}),recorded:now,deviceId:a.deviceId,orderId:source.id,attemptId:a.id,
    agent:a.manual.agent,accepted:decision,correction})
  if (r.intent.action==='unfollow') {
    const original=s.operations?.find(op=>op.id===r.intent.followId)
    const row=s.mutualRecords?.find(x=>x.id===(original?.legacyRecord??original?.id))
    if(row && decision==='confirmed' && (row.checkedAt??0)<=p.at) {
      row.reciprocal='lost'
      row.checkedAt=p.at
    }
  } else if(isMutual(r.kind)) updateMutual(s,r,p)
  else projectContact(s,r,p,now)
  if(origin) {
    // 补证可以来自旧轮。按原单、原操作消除继承的回执故障，不清除同一目标的其他未决。
    if((isMutual(r.kind)||r.kind==='xhs_comment_dm') && r.intent.action==='message' && (prior==='unknown'||prior==='submitted') &&
      (decision==='confirmed'||decision==='failed') && !s.operations?.some(x=>x.id!==r.id &&
        x.orderId===r.orderId && x.intent.action==='message' && x.intent.target===r.intent.target && openOperation(x))){
      const faults=origin.attempts.at(-1)?.faults
      if(faults?.receipt)faults.receipt=faults.receipt.filter(target=>target!==r.intent.target)
    }
    if(r.intent.action==='greet' && prior!=='confirmed' && decision==='confirmed') {
      if(p.quotaAfter===undefined) {
        delete origin.stats.quota
        origin.stats.quotaUnknown=1
      } else origin.stats.quota=p.quotaAfter
    }
    recalculate(s,origin)
  } else if(archived) {
    if(r.metric) archived.stats[r.metric]=Math.max(0,(archived.stats[r.metric]||0)+Number(decision==='confirmed')-Number(prior==='confirmed'))
    const counts=pendingStats(s.operations!.filter(op=>op.orderId===r.orderId))
    Object.assign(archived.stats,counts)
    if(!counts.unresolved) archived.stats.uncertain=0
  }
  return r
}
