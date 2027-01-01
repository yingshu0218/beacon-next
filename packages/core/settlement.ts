import { isUnfollow, isXhsCommentTask, xhsFollowExhausted, isDyCommentTask, externalTender, orderGoal, pendingDyHandoff, recoveryCount, recoveryLimit, type Order, type Status } from './model.ts'

import { canRecoverSession, greetingStop, isMutual } from './mutual.ts'
export const stopReasons=['identity','workspace','platform','login','captcha','takeover','user'] as const
export type RoundEnd = 'finish'|'temporary'|'failure'|'pause'|'stop'|'limit'|'review'
const labels:Record<RoundEnd,string>={
  finish:'结束本轮',temporary:'临时技术异常',failure:'不可恢复的异常',pause:'暂停',stop:'强制停止',
  limit:'达到本轮恢复上限',review:'关键操作待核实',
}
export function achieved(o:Order) {
  if(externalTender(o.task)) return !!o.coverage
  if(o.task.kind==='tender_research') return !!o.tenderNotices?.length && o.tenderNotices.every(n=>o.tenderProcessed?.includes(n.url))
  return !orderGoal(o).remaining && !o.stats.invitations
}

function greetingCompleted(o:Order) {
  return o.write && (o.task.kind==='xhs_mutual' || o.task.kind==='xhs_comment_dm') &&
    o.stopReason==='greetingLimit' && !o.hold && !o.control && !o.attempts.at(-1)?.identityReview &&
    !o.followRollbacks?.ended && achieved(o) && !o.stats.unresolved && !o.stats.uncertain &&
    !o.stats.pending && !o.stats.pendingQuota && !o.stats.pendingFollows && !o.stats.unknownMessages
}
const greetingDone='本单已达标，当日打招呼名额已用完'

/** 只在 confirmed 达限或平台明确提示时调用。运行中的单仍要等客户端回执再释放资源。 */
export function settleGreetings(o:Order,now:number,acknowledged=false) {
  if(!o.hold && !o.control && !o.windowClosed && !o.attempts.at(-1)?.identityReview && !o.followRollbacks?.ended)
    o.stopReason??='greetingLimit'
  if(o.status==='running') {
    if(!acknowledged) {
      if(!o.control) {
        o.control='stop'
        o.message=greetingStop
      }
      return
    }
    if(o.stopReason==='greetingLimit' && o.control==='stop') delete o.control
    const done=greetingCompleted(o)
    endRound(o,done?'finish':'stop',done?greetingDone:greetingStop,now)
  } else if(o.stopReason==='greetingLimit') {
    const done=greetingCompleted(o)
    o.status=done?'done':'stopped'
    o.message=done?greetingDone:greetingStop
  }
}

function expired(o:Order):Status {
  const mutual=o.task.kind==='dy_mutual'||o.task.kind==='xhs_mutual'
  if(isXhsCommentTask(o.task.kind) && o.stats.unresolved) return 'review'
  if(o.stats.uncertain || (o.task.kind==='xhs_comment_dm' && o.stats.pendingFollows) || (!mutual && o.stats.pendingQuota) || o.dyPending) return 'review'
  if(achieved(o)) return 'done'
  return orderGoal(o).completed ? 'partial' : 'expired'
}

/** 必须在收到本轮收尾（包括排队的回执）后才解除资源占用。 */
export function endRound(o:Order,requested:RoundEnd,message:string,now:number,roundOnly=!!o.dyGenerated||isXhsCommentTask(o.task.kind)) {
  const a=o.attempts.at(-1), m=a?.manual
  if(!a || !m || a.status!=='running' || o.status!=='running') throw Error('本轮已结束')
  const atDeadline=now>=o.deadline
  const dy=isDyCommentTask(o.task.kind)
  const xhs=isXhsCommentTask(o.task.kind)
  const stopAtExpiry=atDeadline && dy && !o.hold && !o.control && requested==='stop'
  const cause=(o.control==='stop' && !o.windowClosed || dy && requested==='stop')?'stop':o.control==='pause'?'pause':
    dy && a.identityReview && requested==='finish'?'pause':requested
  const summary=orderGoal(o)
  const met=achieved(o)
  if(cause==='finish' && !atDeadline && !o.control && o.stats.invitations && !o.stats.uncertain)
    throw Error('请先核对已关注对象的首信处置')
  m.phase=cause==='pause'?'paused':cause==='stop'?'stopped':cause==='finish'?'finished':'failed'
  m.total=summary.completed
  m.updated=a.end=now
  a.status=cause==='pause'?'paused':cause==='stop'?'stopped':cause==='finish'?'done':'failed'
  delete o.control
  delete m.nextAttempt
  delete o.recoverUntil
  // 只有正常结束才允许下一渠道。补证可以更正计数，不能把暂停或故障变成继续授权。
  const pending=(dy||xhs) && !!(o.stats.unresolved || o.stats.pendingQuota || o.stats.uncertain || o.dyPending)
  const closedChannel=!!o.dyStage && !atDeadline && !o.hold && !pending && cause==='finish' && (!roundOnly || met)
  if(o.dyStage) o.dyStage.completed=closedChannel
  if(cause==='stop' && !o.windowClosed && !stopAtExpiry) o.status='stopped'
  else if(o.stats.uncertain || o.dyPending || cause==='review') o.status='review'
  else if(atDeadline) o.status=expired(o)
  else if(dy && cause==='pause' && (!met || pending || pendingDyHandoff(o))) o.status='paused'
  else if(dy && cause==='failure' && (!met || pending || pendingDyHandoff(o))) o.status='failed'
  else if(pending && (met || cause==='finish' && !roundOnly)) o.status='review'
  else if(met && !pendingDyHandoff(o)) o.status='done'
  else if(isUnfollow(o.task.kind) && cause==='finish') {
    o.status=o.stats.unfollowAttempts || o.stats.read ? 'partial' : 'done'
    message='已按实际结果结算 · '+message
  }
  else if(closedChannel) o.status='partial'
  else if(xhsFollowExhausted(o)) {
    o.status=o.stats.unresolved?'review':'partial'
    message=(o.stats.unresolved?'前置关注名额已占满，保留未决等待核实':'前置关注名额已用完，首信均已处置，按实结算')+' · '+message
  }
  else if(xhs && cause==='finish' && !roundOnly) o.status='partial'
  else if(cause==='failure') o.status='failed'
  else if(o.task.kind==='tender_research') o.status=cause==='pause'?'paused':'failed'
  else {
    m.nextAttempt=crypto.randomUUID()
    o.status=cause==='pause'?'paused':'waiting'
    if(cause==='temporary' && canRecoverSession(o,m.agent) && recoveryCount(o)<recoveryLimit(o) &&
      now+15000<o.deadline && !o.hold && (dy || !o.stats.quotaUnknown)) {
      o.status='recovering'
      o.recoverUntil=Math.min(o.deadline,now+90000)
    }
  }
  const manual=cause==='temporary' && o.status==='waiting' && recoveryCount(o)>=recoveryLimit(o)
  const label=xhs && o.status==='partial'?'本单按实结束，未达目标':(dy||xhs) && atDeadline && o.status!=='stopped'?'执行窗口已结束':
    closedChannel?(met?'本渠道达标':'本渠道主动收尾，未达目标'):
    (dy||xhs) && o.status==='review'?'本轮结束，等待核实':
    (dy||xhs) && o.status==='waiting' && cause==='finish'?'本轮结束，剩余 '+summary.remaining+'，可续领':
    o.status==='recovering'?'临时中断，原 '+m.agent+' 对话可接续':
    manual?'自动续领已达上限，转人工处理':labels[cause]
  o.message=label+' · '+message
  a.logs.push({at:now,step:0,message:o.message,phase:m.phase})
}

export function settleWindow(o:Order,now:number) {
  if(o.status==='recovering' && now>=(o.recoverUntil??0)) {
    o.status='waiting'
    o.message='自动恢复窗口已结束，待人工续领'
  }
  if(now<o.deadline) return
  if(o.status==='running' && !o.control) {
    o.windowClosed=true
    o.control='stop'
    o.message='执行窗口已结束，等待设备对账'
  } else if(['scheduled','queued','paused','waiting','recovering'].includes(o.status)) {
    o.status=expired(o)
    o.message='执行窗口已结束，已保留实际成果'
  }
}

// 纠正只重新核算已有事实。不得因补证恢复写入、自动派发或延长窗口。
export function afterEvidence(o:Order,now:number) {
  if(o.stopReason==='greetingLimit' && !o.control && !o.hold && ['done','stopped','review'].includes(o.status)) {
    if(o.status!=='stopped' && (o.stats.uncertain || o.stats.unresolved || o.dyPending ||
      !isMutual(o.task.kind) && o.stats.pendingQuota || o.task.kind==='xhs_comment_dm' && o.stats.pendingFollows)) {
      o.status='review'
      o.message='打招呼已达上限，补证后仍有操作待核实'
      return
    }
    settleGreetings(o,now)
    return
  }
  if (o.status==='running' || o.status==='stopped' || o.status==='paused') return
  if(o.stats.uncertain || o.dyPending || isXhsCommentTask(o.task.kind) && o.stats.unresolved &&
    (now>=o.deadline || achieved(o) || !['waiting','recovering'].includes(o.status))) o.status='review'
  else if(xhsFollowExhausted(o)) o.status='partial'
  else if(achieved(o) && pendingDyHandoff(o) && now<o.deadline) {
    // 补证不能充当交接。已有续领保留原入口，否则由操作员显式恢复。
    if(!['waiting','recovering'].includes(o.status)) o.status='review'
    o.message='本渠道已达标，待恢复原单确认交接，不能新增联系'
  }
  else if(achieved(o)) o.status='done'
  else if(now>=o.deadline) o.status=expired(o)
  else if(['done','review'].includes(o.status)) {
    o.status='review'
    o.message='成果已核对，仍有余量，等待人工处理'
  }
}

export function handleIncident(o:Order,kind:'home'|'author'|typeof stopReasons[number],detail:string,now:number) {
  if(kind==='home' || kind==='author') {
    const counters=o.failures??={home:0,author:0}
    counters[kind]++
    // 单个对象或作品不可用不代表账号或通道不可用。
    if(isXhsCommentTask(o.task.kind)||isDyCommentTask(o.task.kind)||o.task.kind==='dy_mutual'||o.task.kind==='xhs_mutual'||counters[kind]<3) return
    endRound(o,'limit','连续 3 个'+(kind==='home'?'用户主页':'作品作者')+'核实失败 · '+detail,now)
  } else {
    o.stopReason=kind
    o.hold=detail
    endRound(o,'stop',detail,now)
  }
}
