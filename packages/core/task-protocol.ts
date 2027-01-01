import { z } from 'zod'
import { missingWrite, completeDirectory, directoryReady, profileSampleLifetime, isSocialTask, isUnfollow, recoveryCount, recoveryLimit } from './model.ts'
import { availableUnfollows, summarizeUnfollows } from './unfollow.ts'
import {isXhsCommentTask,xhsCommentReview} from './model.ts'
import {xhsCoverage,xhsFirstContactKey,xhsMessageKey,xhsProtections,xhsReplyKeys} from './xhs-work.ts'
import { taskAccounts } from './accounts.ts'
import { applyProof } from './evidence.ts'
import { componentFor, externalTender, handlesOnWork, faultBlocks, mutualSkip, mutualReview, isCommentOutreach, isCommentTask, isDyCommentTask, online, orderGoal, pendingDyHandoff, nextManualAttempt, socialProgress, type Order, type State } from './model.ts'
import { mutualRollbackEnabled } from './model.ts'
import { followRollbackLimit, greetingBudget, greetingDay, greetingStop, hasCurrentRecoveryResult, isMutual, mutualAgent, inferredMutualStop, mutualRiskRule } from './mutual.ts'
import { commentQuota, dyWorkAccess, digestKey, intentSchema, openOperation, proofSchema, protectionKeys, requireFact, reserveOperation, skipInvitation,
  businessOutcome, protectedActions, unfinishedInvitations } from './operations.ts'
import { afterEvidence, endRound, handleIncident, settleGreetings, stopReasons } from './settlement.ts'
import { acceptAgentTenders, acceptTender, agentTenders,tenderReceipt } from './tender-task.ts'
import type { TenderReport } from './tenders.ts'
import { proposeExperience } from './policy.ts'

const id=z.string().regex(/^[\w-]{1,80}$/)
export const taskBinding=z.strictObject({id,attempt:id,owner:z.string().regex(/^[a-f0-9]{64}$/)})
export type TaskBinding=z.infer<typeof taskBinding>
const detail=z.string().trim().min(1).max(600).refine(s=>!/data:image\//i.test(s))
const ref=z.string().trim().min(1).max(250)
const faultKind=z.enum(['recipient','chat','editor','control','receipt','reply'])
const tagList=z.array(z.string().trim().min(1).max(32)).max(12).optional()
const tally=z.int().nonnegative()
export const dyExclusions=z.strictObject({history:tally.optional(),irrelevant:tally.optional(),weak:tally.optional(),
  promotion:tally.optional(),chat:tally.optional(),technical:tally.optional(),remaining:tally.optional()})
export const xhsExclusions=dyExclusions.extend({noEntry:tally.optional(),identity:tally.optional(),excluded:tally.optional(),eligible:tally.optional()})
const dyReading=z.strictObject({keyword:z.string().max(120),title:z.string().max(500),comments:tally,hint:z.string().max(80).optional()})
const hash=z.string().regex(/^[0-9a-f]{64}$/)
const xhsPage=z.array(z.strictObject({key:hash,source:hash.optional()})).max(100)
const surveyState=z.enum(['partial','done','empty','technical'])
const readLead=z.strictObject({commentId:ref,nickname:ref,tags:tagList,userId:ref.optional(),dateText:ref.optional(),parentText:z.string().max(1500).optional(),text:z.string().min(1).max(4000),
  url:z.url({protocol:/^https$/}).max(2048),keyword:ref,reason:detail,context:z.string().max(500).optional()})

export const eventBody=z.discriminatedUnion('type',[
  z.strictObject({type:z.literal('replyNotices'),account:ref,empty:z.boolean(),rows:z.array(z.strictObject({
    name:z.string().trim().min(1).max(100),preview:z.string().trim().min(1).max(500),meta:z.string().trim().min(1).max(100),
  })).max(100)}),
  z.strictObject({type:z.literal('inbox'),account:ref,empty:z.boolean(),rows:z.array(z.strictObject({
    name:z.string().trim().max(100),preview:z.string().trim().max(180),time:z.string().trim().max(40),
    unread:z.boolean().nullable(),badge:z.string().regex(/^[1-9]\d{0,4}\+?$/).optional(),
  })).max(100)}),
  z.strictObject({type:z.literal('unfollowCount'),stage:z.enum(['before','after']),count:tally}),
  z.strictObject({type:z.literal('unfollowRead'),target:ref,label:z.enum(['已关注','互相关注','相互关注','朋友','关注','+关注','回关','已请求','未知'])}),
  z.strictObject({type:z.literal('diagnostic'),kind:faultKind,target:ref,verified:z.boolean()}),
  z.strictObject({type:z.literal('candidate'),target:ref,reason:detail,noteId:ref.optional(),commentId:ref.optional(),source:ref.optional(),keyword:ref.optional()}),
  z.strictObject({type:z.literal('summary'),message:detail}),
  z.strictObject({type:z.literal('progress'),message:detail,identityReview:z.boolean().optional()}),
  z.strictObject({type:z.literal('experience'),data:z.record(z.string(),detail)}),
  z.strictObject({type:z.literal('incident'),kind:z.enum([...stopReasons,'home','author']),message:detail,key:ref.optional(),greetingLimit:z.literal(true).optional(),origin:z.literal('ego').optional()}),
  z.strictObject({type:z.literal('draftRejected'),followId:z.uuid(),reason:detail}),
  z.strictObject({type:z.literal('relation'),target:ref,state:z.enum(['yes','no','lost']),at:z.int().positive()}),
  z.strictObject({type:z.literal('verified'),kind:z.enum(['home','author'])}),
  z.strictObject({type:z.literal('proof'),proof:proofSchema,correction:detail.optional()}),
  z.strictObject({type:z.literal('skip'),followId:z.uuid(),reason:detail}),
  z.strictObject({type:z.literal('xhsSearch'),keyword:z.string().min(1).max(120),results:tally,fresh:tally}),
  z.strictObject({type:z.literal('dySearch'),keyword:z.string().min(1).max(120),results:tally,fresh:tally}),
  z.strictObject({type:z.literal('dyUnavailable'),key:z.string().regex(/^\d{1,22}$/),reading:dyReading}),
  z.strictObject({type:z.literal('read'),key:ref,summary:detail,xhs:xhsPage.optional(),reading:dyReading.optional(),survey:z.strictObject({state:surveyState,comments:z.int().positive(),author:ref}).optional(),leads:z.array(readLead).max(100).optional()}),
  z.strictObject({type:z.literal('processed'),noteId:ref,reason:detail,excluded:xhsExclusions.optional(),state:surveyState.optional(),comments:z.int().nonnegative().optional()}),
  z.strictObject({type:z.literal('tenders'),rows:agentTenders}),
  z.strictObject({type:z.literal('notice'),packet:tenderReceipt,message:detail}),
  z.strictObject({type:z.literal('end'),roundOnly:z.boolean().optional(),cause:z.enum(['finish','temporary','failure','pause','stop','limit','review']),
    message:detail,coverage:detail.optional()}),
])
export type TaskEventBody=z.infer<typeof eventBody>
export const taskEvent=taskBinding.extend({seq:z.int().positive(),event:eventBody})
export type TaskEvent=z.infer<typeof taskEvent>
export const taskReserve=taskBinding.extend({intent:intentSchema})

function session(s:State,deviceId:string,b:TaskBinding,now=Date.now()) {
  const o=s.orders.find(x=>x.id===b.id)
  const a=o?.attempts.find(x=>x.id===b.attempt)
  const d=s.devices.find(x=>x.id===deviceId)
  requireFact(d && o?.protocol===2 && a?.manual?.owner===b.owner && a.deviceId===deviceId &&
    a.receipts,'执行单、设备或会话归属不一致')
  if(a===o.attempts.at(-1) && isSocialTask(o.task.kind) && (o.status==='running' || o.status==='recovering'))
    d.lastTaskAt=now
  return {o,a,d}
}
// 只有实际独立读取的完整目录能证明缺失。心跳重传、重读 status 都不累计次数。
type ProbeDevice=State['devices'][number]
export function recordProfileSample(s:State,d:ProbeDevice,env:Pick<ProbeDevice,'profiles'|'profileProbe'> & {profileSample?:string;profileAgeMs?:number},now=Date.now()) {
  const {profiles,profileProbe,profileSample}=env
  const sampled=now-(env.profileAgeMs??0)
  d.profileSampleAt=profileSample && d.profileSample===profileSample ? Math.min(d.profileSampleAt??sampled,sampled) : sampled
  d.profileSample=profileSample
  const reliable=completeDirectory(env) && now-d.profileSampleAt<profileSampleLifetime
  const next=new Map<string,string[]>()
  for(const o of s.orders) {
    if(o.deviceId!==d.id || !isSocialTask(o.task.kind) || !['running','recovering'].includes(o.status)) continue
    const profile=o.account.profile
    const visible=profiles.includes(profile)
    const prior=d.profileMisses?.find(m=>m.profile===profile)?.samples??[]
    const samples=!visible && reliable && profileSample?[...new Set([...prior,profileSample])].slice(0,3):[]
    if(samples.length) next.set(profile,samples)
    const a=o.attempts.at(-1)
    if(a?.manual && a.status==='running' && (visible!==d.profiles.includes(profile) ||
       d.profileProbe!==profileProbe || prior.length!==samples.length))
      a.logs.push({at:now,step:0,phase:'running',message:'EGO Profile 探测 · '+(profileProbe??'旧版')+
        ' · '+profiles.length+' 个 · 本单'+(visible?'可见':'不可见，独立有效探测 '+samples.length+'/3')})
  }
  d.profileMisses=next.size?[...next].map(([profile,samples])=>({profile,samples})):undefined
}
function socialDirectory(s:State,o:Order,now:number) {
  if(!isSocialTask(o.task.kind)) return
  const d=s.devices.find(x=>x.id===o.deviceId)
  const project=s.projects.find(x=>x.id===o.project.id)
  if(!d || !project) return
  const account=taskAccounts(project,{kind:o.task.kind}).find(x=>x.account===o.account.account)
  if(!account || account.profile!==o.account.profile || account.deviceId && account.deviceId!==d.id) return 'bindingChanged'
  if(!directoryReady(d,now))return 'profileProbeUnavailable'
  if(!d.profiles.includes(o.account.profile)) {
    if(!d.profileProbe || d.profileProbe==='ok' && d.profileMisses?.some(m=>m.profile===o.account.profile && m.samples.length>=3))
      return 'profileMissing'
    return 'profileProbeUnavailable'
  }
}
export function socialIssue(s:State,o:Order,now:number) {
  if(!isSocialTask(o.task.kind))return
  const d=s.devices.find(x=>x.id===o.deviceId)
  if(!d || d.paused || d.diagnostics?.[0]?.status==='running' || o.group && d.group!==o.group)return
  const directory=socialDirectory(s,o,now)
  if(directory==='bindingChanged') return directory
  if(!online(d,now))return 'heartbeatStale'
  if(d.taskProtocol!==2)return 'protocolUnavailable'
  return directory
}
export function currentPermit(s:State,o:Order,now:number) {
  const d=s.devices.find(x=>x.id===o.deviceId)
  const project=s.projects.find(x=>x.id===o.project.id)
  if(missingWrite(o) || o.hold || o.control==='stop' || now>=o.deadline || !project) return 'stop'
  if(greetingBudget(s,o,now)?.reached) return 'stop'
  const issue=socialIssue(s,o,now)
  if(!o.control && issue==='bindingChanged') return 'stop'
  if(o.control==='pause' || now<o.start || !d || d.taskProtocol!==2 || !online(d,now) ||
    (!isSocialTask(o.task.kind) && now-d.lastSeen>=45000) || d.paused ||
    d.diagnostics?.[0]?.status==='running' || (o.group && d.group!==o.group)) return 'pause'
  if(externalTender(o.task)) return d.canReportTenders?undefined:'stop'
  if(o.task.kind==='tender_research') return d.dshAgent && !o.write && !o.offline &&
    d.tenderAccess?.projects.includes(o.project.id) && o.attempts.at(-1)?.model===d.tenderAccess.model?undefined:'stop'
  if(issue==='profileProbeUnavailable')return 'pause'
  if(!d.profiles.includes(o.account.profile)) return 'stop'
  if(isUnfollow(o.task.kind) && !componentFor(s,d)?.files.includes('unfollow-flow.js')) return 'stop'
  if(o.task.kind==='dy_inbox' && (o.write || !componentFor(s,d)?.files.includes('dy-inbox.js'))) return 'stop'
  if(o.task.kind==='dy_inbox' && o.task.params.includeReplies && !componentFor(s,d)?.files.includes('dy-notices.js')) return 'stop'
  const account=taskAccounts(project,{kind:o.task.kind}).find(x=>x.account===o.account.account)
  if(!account || account.profile!==o.account.profile || (account.deviceId && account.deviceId!==d.id)) return 'stop'
  if(o.account.platform==='诚猎通' && o.account.account.startsWith('lp_') &&
    !d.liepinProfiles?.some(x=>x.profile===account.profile && x.account===account.account && x.status==='verified')) return 'stop'
}
const workQuery=z.strictObject({noteId:z.string().regex(/^(?:\d{1,22}|[a-f0-9]{24})$/),users:z.array(ref).max(100),
  commentIds:z.array(ref).max(100).optional(),preFollow:z.boolean().optional()})
export type WorkQuery=z.infer<typeof workQuery>
const statusQuery=taskBinding.extend({work:workQuery.optional()})
// 领取副本可能已过时。仅返回当前可见用户的保护状态，提交许可由独立事务裁决。
function currentWork(s:State,o:Order,{noteId,users,commentIds,preFollow}:WorkQuery) {
  if(isXhsCommentTask(o.task.kind)) {
    requireFact(/^[a-f0-9]{24}$/.test(noteId) && commentIds?.length===users.length,'请同时核实小红书笔记、原评与用户')
    const project=o.project.id, dm=o.task.kind==='xhs_comment_dm', history=xhsProtections(s,o)
    const processed=!!(dm?s.xhsDmHistory:s.xhsHistory)?.[project]?.includes(noteId)
    const blocked=users.filter((target,i)=>dm?history.has(xhsMessageKey(project,target)) ||
      !!preFollow && history.has(xhsFirstContactKey(project,target)):
      xhsReplyKeys(project,noteId,commentIds![i],target).some(key=>history.has(key)))
    return {...commentQuota(s,o,noteId,preFollow),processed,locked:processed,blocked,
      survey:s.workSurveys?.[project+'|'+o.task.kind]?.[noteId]}
  }
  requireFact(/^\d{1,22}$/.test(noteId) && !commentIds && !preFollow,'请核对抖音作品编号')
  const project=o.project.id,dm=o.task.kind==='dy_comment_dm'
  const wanted=new Set(users),blocked=new Set<string>()
  for(const c of s.contacts) {
    if(c.projectId===project && c.platform==='抖音' && wanted.has(c.userId) &&
       (c.channel==='dm')===dm) blocked.add(c.userId)
  }
  for(const op of s.operations??[]) {
    if(op.projectId!==project || op.kind!==o.task.kind || !wanted.has(op.intent.target) ||
       op.status==='notSubmitted'||op.status==='skipped') continue
    blocked.add(op.intent.target)
  }
  return {...commentQuota(s,o,noteId),...dyWorkAccess(s,o,noteId),blocked:[...blocked],
    survey:s.workSurveys?.[project+'|'+o.task.kind]?.[noteId]}
}
// 仅找回已存在、未开始执行的直接后继。绝不由旧轮推导第二次续领。
function boundSuccessor(s:State,o:Order,deviceId:string,previous:string,owner:string) {
  const prior=o.attempts.at(-2),current=o.attempts.at(-1)
  if(!isMutual(o.task.kind) || o.status!=='running' || current?.status!=='running' ||
     prior?.id!==previous || prior.manual?.phase!=='failed' || prior.manual.nextAttempt!==current.id ||
     prior.deviceId!==deviceId || current.deviceId!==deviceId || o.deviceId!==deviceId ||
     prior.manual.owner!==owner || current.manual?.owner!==owner || prior.manual.agent!==current.manual.agent ||
     !mutualAgent(current.manual.agent) || current.receipts?.length!==0 || current.identityReview ||
     o.stats.uncertain ||
     s.operations?.some(op=>op.orderId===o.id && op.attemptId===current.id))return
  return current.id
}
export function unstartedSuccessor(s:State,o:Order,deviceId:string,previous:string,owner:string,now:number) {
  if(!currentPermit(s,o,now))return boundSuccessor(s,o,deviceId,previous,owner)
}
export function taskStatus(s:State,deviceId:string,input:unknown,now=Date.now()) {
  const {work,...b}=statusQuery.parse(input)
  const {o,a}=session(s,deviceId,b,now)
  const live=a===o.attempts.at(-1) && o.status==='running' && a.status==='running'
  const dy=isDyCommentTask(o.task.kind), comment=dy || xhsCommentReview(o)
  // 已结算的轮次没有工具权限。续领、正常结束和暂停均不构成强停指令。
  const successor=!live && boundSuccessor(s,o,deviceId,a.id,b.owner)
  const permit=live || successor?currentPermit(s,o,now):undefined
  const successorWait=!!successor && permit==='pause' && !o.control && !o.hold &&
    ['profileProbeUnavailable','heartbeatStale','protocolUnavailable'].includes(socialIssue(s,o,now)??'')
  const control=live?permit:successorWait?'pause':a!==o.attempts.at(-1)?'stop':comment && o.status==='paused'?'pause':
    comment && !['stopped','expired'].includes(o.status) && now<o.deadline?undefined:'stop'
  const ops=(s.operations||[]).filter(x=>x.orderId===o.id)
  const summary=(r:(typeof ops)[number])=>({operationId:r.id,action:r.intent.action,target:r.intent.target,status:r.status,
    noteId:r.intent.noteId,commentId:r.intent.commentId,rejectedDrafts:r.rejectedDrafts,
    ...(r.targetHold && {targetHold:r.targetHold,keyword:r.intent.keyword})})
  const social=['抖音','小红书'].includes(o.account.platform)
  const progress=socialProgress(o,live?control:'closed')
  const greetings=greetingBudget(s,o,now)
  if(greetings?.remaining===0) {
    progress.newTargets=0
    progress.canWrite=false
    progress.reason=greetings.platform?'小红书已提示今日打招呼达上限':greetings.reached?greetingStop:
      '当日剩余打招呼名额已由在途或未决私信占用，仅限只读对账，禁止重发'
  }
  const invitations=unfinishedInvitations(ops)
  if(greetings && o.task.kind==='xhs_comment_dm')
    progress.newTargets=Math.min(progress.newTargets,Math.max(0,greetings.remaining-invitations.length-(o.stats.pendingFollows||0)))
  const reviewable=isSocialTask(o.task.kind)
  const reviewing=reviewable && !!a.identityReview && live
  const allowed=!live || reviewing || control || !o.write || o.stats.uncertain || greetings?.remaining===0?[]:(o.policy?.allowed??[]).filter(action=>{
    if(!social) return true
    if(progress.faults.some(x=>faultBlocks(o,x,action))) return false
    if(action==='follow') return progress.newTargets>0
    if(action==='message' && (isMutual(o.task.kind)||o.task.kind==='xhs_comment_dm'))
      return !!invitations.length && (isMutual(o.task.kind)||progress.available>0)
    return progress.available>0
  })
  const cleanup=isUnfollow(o.task.kind)
  const targets=cleanup && live && !reviewing && !control && a.unfollowBatch?.after===undefined && !o.stats.uncertain &&
    o.write && progress.available>0 ? availableUnfollows(s,o,now) : []
  if(cleanup && (!a.unfollowBatch || a.unfollowBatch.after!==undefined || !o.write)) {
    progress.canWrite=false
    progress.newTargets=0
  }
  const device=s.devices.find(x=>x.id===deviceId)
  const directory=live && control && !o.control && !o.hold && now<o.deadline && now>=o.start &&
    !greetings?.reached ? socialIssue(s,o,now):undefined
  const recovering=isMutual(o.task.kind) && o.status==='recovering' && a===o.attempts.at(-1)
  const recoverable=recovering && now<(o.recoverUntil||0) && nextManualAttempt(o,now) && !a.identityReview &&
    !ops.some(op=>op.status==='pending')
  return {serverAt:now,status:o.status,phase:a.manual!.phase,stats:o.stats,goal:orderGoal(o),control,
    ...(o.followRollbacks && {followRollbacks:{...o.followRollbacks,limit:followRollbackLimit}}),
    ...(successorWait && {successorWait:true}),...(successor && !permit && {successorAttempt:successor}),
    ...(recovering && {recoveryReady:!!recoverable && !currentPermit(s,o,now),
      recoveryWait:!!recoverable && ['profileProbeUnavailable','heartbeatStale','protocolUnavailable'].includes(socialIssue(s,o,now)??'')}),
    ...(directory && {controlReason:directory,profileProbe:device?.profileProbe}),
    ...(cleanup && {unfollowTargets:targets,unfollowBatch:a.unfollowBatch}),
    ...(work && live && !control && isCommentTask(o.task.kind) && {work:currentWork(s,o,work)}),
    message:reviewing?progress.reason:o.message,...(reviewable&&{identityReview:reviewing}),...(greetings&&{greetings}),
    allowed:cleanup && !progress.canWrite?[]:allowed,...(social&&{progress,diagnostics:Object.keys(a.faults??{}).filter(k=>a.faults?.[k as keyof typeof a.faults]?.length)}),
    pending:ops.filter(openOperation).map(r=>({...summary(r),...(((mutualReview(o)||o.task.kind==='dy_comment_dm') && r.intent.action==='message' || xhsCommentReview(o)) &&
      r.status==='unknown' && {text:r.intent.text,keyword:r.intent.keyword,...(isXhsCommentTask(o.task.kind) &&
        {source:r.intent.context && {nickname:r.intent.context.nickname,commentText:r.intent.context.commentText,
          parentCommentId:r.intent.context.parentCommentId,parentText:r.intent.context.parentText},recipient:r.intent.recipient})})})),
    remainingAfterPending:Math.max(0,orderGoal(o).remaining-(o.stats.pendingQuota||0)),
    invitations:invitations.map(r=>({...summary(r),source:r.intent.source,keyword:r.intent.keyword})),seq:a.receipts!.length,nextAttempt:a===o.attempts.at(-1)?nextManualAttempt(o,now):undefined,
    ...(comment && {roundEnded:!live,channel:{
      stage:o.dyStage,remaining:progress.remaining,available:allowed.length?progress.available:0,
      pending:progress.held,awaitingHandoff:pendingDyHandoff(o),finishKeepsRemainder:!!o.dyGenerated||xhsCommentReview(o),
    }}),
    ...((isMutual(o.task.kind)||isCommentTask(o.task.kind)) && o.failures && {targetFailures:{...o.failures}}),
    recoveries:o.recoveries??0,...(isMutual(o.task.kind) && {recoveryStreak:hasCurrentRecoveryResult(s,o,now)?0:recoveryCount(o),recoveryLimit:recoveryLimit(o)}),
    hold:o.hold,deadline:o.deadline}
}

export function taskIntent(s:State,deviceId:string,input:unknown,now=Date.now()) {
  const {intent,...b}=taskReserve.parse(input)
  const {o,a}=session(s,deviceId,b,now)
  requireFact(a===o.attempts.at(-1) && !currentPermit(s,o,now),'写入权限已失效或暂停')
  const op=reserveOperation(s,o,intent,now)
  // 老客户端在 arm 前逐项核对旧本机锁。中台仍按渠道保存新键，历史授权不重签。
  const device=s.devices.find(d=>d.id===deviceId)
  const files=device && componentFor(s,device)?.files
  const legacy=isDyCommentTask(o.task.kind) && !o.dyGenerated && files?.includes('dy-comments.js') && !files.includes('dy-reply.js')
  return {operationId:op.id,keys:legacy?protectionKeys(o,intent,true):op.keys,at:op.at,deadline:o.deadline}
}

// 客户端掉线后，查询登记状态不再次发放执行许可。原机持有本地意图时可对账。
export function lookupIntent(s:State,deviceId:string,input:unknown,now=Date.now()) {
  const {operationId,receipt,...b}=taskBinding.extend({operationId:z.uuid(),
    receipt:z.strictObject({eventId:z.uuid(),fingerprint:hash}).optional()}).parse(input)
  const {o,a}=session(s,deviceId,b,now)
  const row=s.operations?.find(r=>r.id===operationId)
  if (!row) return {status:'absent',serverAt:now}
  if(receipt) {
    // 跨轮补证只查本次回传。仅凭操作已终结，不能认定当前原包已验收。
    requireFact(row.projectId===o.project.id && row.platform===o.account.platform && row.account===o.account.account,'非本账号操作')
    const accepted=a.receipts!.includes(receipt.fingerprint) && row.evidence.some(e=>e.eventId===receipt.eventId)
    return {status:row.status,operationId,serverAt:now,...(accepted && {accepted:businessOutcome(row)})}
  }
  requireFact(row.orderId===o.id && row.attemptId===a.id && row.deviceId===deviceId,'非本轮操作')
  return {status:row.status,operationId:row.id,at:row.at,serverAt:now}
}

export function taskHistory(s:State,deviceId:string,input:unknown) {
  const {target,operationId,...b}=taskBinding.extend({target:ref.optional(),operationId:z.uuid().optional()}).parse(input)
  const {o,a}=session(s,deviceId,b)
  requireFact(!externalTender(o.task) && a===o.attempts.at(-1) && a.status==='running' &&
    !currentPermit(s,o,Date.now()),'当前没有项目资料读取权限')
  const ops=(s.operations||[]).filter(r=>r.projectId===o.project.id && r.account===o.account.account &&
    r.platform===o.account.platform && r.kind===o.task.kind && (!operationId || r.id===operationId) &&
    (target?r.intent.target===target:operationId || r.orderId===o.id))
  const protection=target&&(isMutual(o.task.kind)||isCommentOutreach(o.task.kind))?protectedActions(s,o,target):undefined
  const candidates=handlesOnWork(o.task.kind)?[]:[...(o.candidates??[]),...ops.filter(r=>r.orderId===o.id&&r.status==='notSubmitted').map(r=>{
    const {target,noteId,commentId,reason,source,keyword}=r.intent
    return {target,noteId,commentId,reason,source,keyword}
  })].filter(c=>(!target||c.target===target)&&!ops.some(r=>r.intent.target===c.target && r.status!=='notSubmitted'))
  return {protection,candidates:Array.from(new Map(candidates.map(c=>[c.target,c])).values()),surveys:o.surveys,workProgress:s.workSurveys?.[surveyScope(o)],operations:ops.slice(-100).map(r=>({operationId:r.id,orderId:r.orderId,at:r.at,
    action:r.intent.action,target:r.intent.target,status:businessOutcome(r),noteId:r.intent.noteId,commentId:r.intent.commentId,
    ...(operationId && {intent:r.intent,evidence:r.evidence})})),
    ...(target && {history:s.contacts.filter(c=>c.projectId===o.project.id && c.platform===o.account.platform &&
      c.userId===target).map(c=>({channel:c.channel,noteId:c.noteId,commentId:c.commentId,corrected:c.corrected})),
      mutual:s.mutualRecords?.filter(c=>c.platform===o.account.platform && c.account===o.account.account &&
        c.userId===target).map(c=>({follow:c.follow,message:c.message,reciprocal:c.reciprocal}))}),
    experiences:s.experiences?.filter(e=>e.projectId===o.project.id && e.kind===o.task.kind &&
      ['reference','recommendation'].includes(e.status)).map(({phenomenon,scope,advice,result})=>({phenomenon,scope,advice,result}))}
}

const surveyScope=(o:Order)=>o.project.id+'|'+o.task.kind
function putSurvey(s:State,o:Order,note:string,state:string,comments:number,reason:string,at:number) {
  const rows=o.surveys??={}
  if(isXhsCommentTask(o.task.kind)) comments=Math.max(comments,rows[note]?.comments??0,xhsCoverage(o,note))
  rows[note]={state,reason,comments,at}
  const index=(s.workSurveys??={})[surveyScope(o)]??={}
  const prior=index[note]
  if(!isCommentTask(o.task.kind) || !prior) index[note]={state,comments,at}
  else {
    // 每单保留自己的调查结论。跨账号迟到的部分调查不覆盖已经完成的作品。
    const terminal=(v:string)=>v==='done'||v==='empty'
    const keep=terminal(prior.state) && (!terminal(state)||prior.state==='done')
    index[note]={state:keep?prior.state:state,comments:Math.max(prior.comments,comments),at:Math.max(prior.at,at)}
  }
  if(isXhsCommentTask(o.task.kind)) o.stats.unreported=Math.max(0,(o.stats.read??0)-Object.keys(rows).length)
  const list=Object.values(rows)
  o.stats.surveyedComments=list.reduce((total,x)=>total+x.comments,0)
  for(const k of ['partial','empty','technical','done']) o.stats['survey_'+k]=list.filter(x=>x.state===k).length
}

function recordRead(s:State,o:Order,event:Extract<TaskEventBody,{type:'read'}>,now:number) {
  requireFact(o.task.kind!=='tender_research','公告必须使用专用回报')
  const a=o.attempts.at(-1)!
  const key=digestKey(o.id+'|'+event.key)
  if(isDyCommentTask(o.task.kind)) {
    requireFact(/^\d{1,22}$/.test(event.key) && !event.leads,'请按作品编号报告评论阅读，不接受采集线索')
    requireFact(!event.survey,'作品调查结论由 processed 单独登记')
    const reads=o.dyReads??={},prior=reads[event.key]
    reads[event.key]={keyword:prior?.keyword||event.reading?.keyword||'',title:event.reading?.title||prior?.title||'',
      at:now,comments:Math.max(prior?.comments??0,event.reading?.comments??0),hint:event.reading?.hint}
  }
  if(o.task.kind==='dy_leads') {
    const note=/^https:\/\/www\.douyin\.com\/(?:video|note)\/(\d{1,22})$/.exec(event.key)?.[1]
    requireFact(!o.write && note && event.survey,'须提交只读作品及调查依据')
    const {state,comments}=event.survey
    if(o.surveys?.[note] && ['empty','done'].includes(o.surveys[note].state))
      requireFact(['empty','done'].includes(state),'已验收作品不能降为未完成')
    requireFact(comments>=(event.leads?.length??0) && (state!=='empty'||!event.leads?.length),'调查与线索数量不符')
    putSurvey(s,o,note,state,comments,event.summary,now)
    if(!['done','empty'].includes(state)) {
      requireFact(!event.leads?.length,'未完成的调查不能提交为已验收')
      return
    }
  }
  if(isXhsCommentTask(o.task.kind)) requireFact(!event.survey && !event.leads && /^[a-f0-9]{24}$/.test(event.key),'请使用笔记编号和阅读摘要')
  if(event.xhs || xhsCommentReview(o)) {
    requireFact(isXhsCommentTask(o.task.kind) && /^[a-f0-9]{24}$/.test(event.key) && event.xhs,'缺少本次笔记阅读摘要')
    const keys=(a.xhsReads??={})[event.key]??={}
    for(const row of event.xhs) keys[row.key]=row.source||''
    o.stats.readComments=xhsCoverage(o)
    const reads=o.xhsReadNotes??={}, previous=reads[event.key]
    reads[event.key]={title:event.reading?.title||previous?.title||'',keyword:previous?.keyword||event.reading?.keyword||'',
      at:now,comments:xhsCoverage(o,event.key)}
  }
  if(!o.attempts.some(t=>t.readKeys?.includes(key))) {
    requireFact(o.write || orderGoal(o).remaining,'阅读目标已完成')
    o.stats.read=(o.stats.read||0)+1
    if(!o.write) a.accepted=(a.accepted||0)+1
  }
  if(!a.readKeys?.includes(key)) (a.readKeys??=[]).push(key)
  if(isXhsCommentTask(o.task.kind)) o.stats.unreported=Math.max(0,(o.stats.read??0)-Object.keys(o.surveys??{}).length)
  for(const lead of event.leads??[]) {
    const u=new URL(lead.url)
    requireFact(o.task.kind==='dy_leads' && !o.write && /(^|\.)douyin\.com$/.test(u.hostname) &&
      !u.username && !u.password && u.origin+u.pathname===event.key,'线索来源与授权阅读对象不符')
    if(s.leads.some(l=>l.platform==='抖音' && l.projectId===o.project.id && l.commentId===lead.commentId)) {
      o.stats.duplicates=(o.stats.duplicates||0)+1
      continue
    }
    s.leads.unshift({...lead,id:crypto.randomUUID(),orderId:o.id,projectId:o.project.id,platform:'抖音',found:now,sync:'pending'})
    o.stats.leads=(o.stats.leads||0)+1
    const tier=lead.tags?.includes('明确意向')?'explicitIntent':'potentialIntent'
    o.stats[tier]=(o.stats[tier]||0)+1
  }
}
function processed(s:State,o:Order,note:string) {
  const k=o.task.kind,dm=isCommentOutreach(k),dy=isDyCommentTask(k)
  requireFact(o.write && isCommentTask(k) && (dy?/^\d{1,22}$/:/^[a-f0-9]{24}$/).test(note),'本单无权登记该作品')
  requireFact(o.attempts.at(-1)?.readKeys?.includes(digestKey(o.id+'|'+note)),'本轮未核实此作品')
  requireFact(!s.operations?.some(r=>r.projectId===o.project.id && r.kind===k &&
    r.intent.noteId===note && openOperation(r)),'未决联系不能将作品标为完成')
  if (k === 'xhs_comment_dm') {
    const awaiting = unfinishedInvitations((s.operations ?? []).filter(r =>
      r.orderId === o.id && r.intent.noteId === note))
    requireFact(!awaiting.length, '本作品还有待发首信，请先在原单处理或登记跳过原因')
  }
  const index=dy?(dm?s.dyDmHistory??={}:s.dyHistory??={}):(dm?s.xhsDmHistory??={}:s.xhsHistory??={})
  const notes=index[o.project.id]??=[]
  if(!notes.includes(note)) notes.push(note)
}

export function reportTask(s:State,deviceId:string,input:unknown,now=Date.now()) {
  const {event,seq,...b}=taskEvent.parse(input)
  const {o,a}=session(s,deviceId,b,now)
  const receipts=a.receipts!
  const fingerprint=digestKey(JSON.stringify(event))
  const reports:TenderReport[]=[]
  const ack=()=>{
    const op=event.type==='proof'?s.operations?.find(x=>x.id===event.proof.operationId):undefined
    const noteId=event.type==='read'?event.key:event.type==='processed'?event.noteId:op?.intent.noteId
    return {result:{...taskStatus(s,deviceId,b,now),accepted:op && businessOutcome(op),
      ...(isCommentTask(o.task.kind) && noteId && {workQuota:commentQuota(s,o,noteId,o.task.kind==='xhs_comment_dm')})},reports}
  }
  if(seq<=receipts.length) {
    requireFact(receipts[seq-1]===fingerprint,'相同回传序号的内容不一致')
    return ack()
  }
  requireFact(seq===receipts.length+1,'回传序号不连续')
  const live=a===o.attempts.at(-1) && a.status==='running' && o.status==='running'
  requireFact(live || event.type==='proof'||event.type==='summary','本轮已经结束，只能补证')
  const log=(message:string)=>{
    o.message=message
    a.logs.push({at:now,step:0,message,phase:'running'})
  }
  if(missingWrite(o)) requireFact(['proof','summary','incident','end'].includes(event.type),'未授权的历史单仅可收尾或补证')
  if(externalTender(o.task)) requireFact(['progress','tenders','end','incident'].includes(event.type),'外部连接器只允许公告回传')
  else if(o.task.kind==='tender_research') requireFact(['progress','notice','end'].includes(event.type),'公告研判仅允许指定清单回传')
  else if(o.task.kind==='dy_inbox') requireFact(['progress','inbox','replyNotices','incident','end'].includes(event.type),'巡检仅允许回传列表和执行状态')
  switch(event.type) {
    case 'replyNotices': {
      requireFact(o.task.kind==='dy_inbox' && o.task.params.includeReplies && !currentPermit(s,o,now) &&
        event.account===o.account.account && !o.replyNotices,'评论回复巡检账号、授权或回执状态不符')
      requireFact(event.empty===!event.rows.length,'评论回复列表证据不完整')
      o.replyNotices={at:now,rows:event.rows}
      o.stats.replyNotices=event.rows.length
      if(o.inbox)o.stats.read=1
      log('已巡检 '+event.rows.length+' 条可见评论回复')
      break
    }
    case 'inbox': {
      requireFact(o.task.kind==='dy_inbox' && !currentPermit(s,o,now) && event.account===o.account.account && !o.inbox,'巡检账号、授权或回执状态不符')
      requireFact(event.empty===!event.rows.length && event.rows.every(row=>
        (row.name || row.preview || row.time) && (!row.badge || row.unread===true)),'会话列表证据不完整')
      o.inbox={at:now,rows:event.rows}
      if(!o.task.params.includeReplies || o.replyNotices)o.stats.read=1
      o.stats.conversations=event.rows.length
      o.stats.unread=event.rows.filter(row=>row.unread===true).length
      o.stats.unknownUnread=event.rows.filter(row=>row.unread===null).length
      log('已巡检 '+o.stats.conversations+' 个可见会话，未读 '+o.stats.unread+' 个，状态未知 '+o.stats.unknownUnread+' 个')
      break
    }
    case 'unfollowCount': {
      requireFact(isUnfollow(o.task.kind) && !currentPermit(s,o,now),'取消关注授权已失效')
      if(event.stage==='before') {
        requireFact(!a.unfollowBatch,'本轮已记录初始总数')
        a.unfollowBatch={before:event.count,checked:[]}
        log('开始核对 · 关注总数 '+event.count)
      } else {
        const batch=a.unfollowBatch
        requireFact(o.write && batch && batch.after===undefined && !o.stats.uncertain,'本轮无法核对总数')
        batch.after=event.count
        summarizeUnfollows(s,o)
        const decrease=batch.before-batch.after
        log('关注总数 '+batch.before+' → '+batch.after+' · 净减少 '+decrease+' · 本轮计入 '+a.accepted+' 人')
      }
      break
    }
    case 'unfollowRead': {
      const batch=a.unfollowBatch
      requireFact(isUnfollow(o.task.kind) && !currentPermit(s,o,now) && batch && batch.after===undefined &&
        !o.stats.uncertain && o.write && (o.stats.unfollowAttempts??0)<o.task.limit,
        '本轮核对已结束或达到上限')
      const candidate=availableUnfollows(s,o,now).find(r=>r.target===event.target)
      requireFact(candidate,'目标不在本单名单或已经核实')
      batch.checked.push({target:event.target,label:event.label})
      if(event.label!=='未知') {
        const follow=s.operations?.find(r=>r.id===candidate.followId)
        const row=s.mutualRecords?.find(r=>r.id===(follow?.legacyRecord??follow?.id))
        if(row) {
          row.reciprocal=event.label==='已关注'?'no':['互相关注','相互关注','朋友'].includes(event.label)?'yes':
            event.label==='已请求'?'unknown':'lost'
          if(row.reciprocal==='yes') row.firstReciprocalAt??=now
          row.checkedAt=now
        }
      }
      summarizeUnfollows(s,o)
      log('核实主页 · '+event.target+' · '+event.label)
      break
    }
    case 'xhsSearch':
      requireFact(isXhsCommentTask(o.task.kind) && event.fresh<=event.results &&
        (!o.policy?.limits.keywords || o.policy.limits.keywords.includes(event.keyword)),'无效的小红书检索记录')
      ;(o.xhsSearches??=[]).push({keyword:event.keyword,results:event.results,fresh:event.fresh,at:now})
      break
    case 'dySearch':
      requireFact(isDyCommentTask(o.task.kind) && event.fresh<=event.results,'无效的抖音搜索记录')
      ;(o.dySearches??=[]).push({keyword:event.keyword,results:event.results,fresh:event.fresh,at:now})
      break
    case 'dyUnavailable': {
      requireFact(isDyCommentTask(o.task.kind),'仅用于抖音作品读取异常')
      const reads=o.dyReads??={}
      if(!reads[event.key] || reads[event.key].unloaded) reads[event.key]={...event.reading,at:now,unloaded:true}
      break
    }
    case 'summary':
      a.summary=event.message
      break
    case 'candidate': {
      requireFact(!handlesOnWork(o.task.kind),'评论区获客不暂存候选，请在原作品处理')
      requireFact(o.write && (isMutual(o.task.kind)||isCommentTask(o.task.kind)) && event.target!==o.account.account,'仅限本单候选')
      const {type,...row}=event
      o.candidates=[...(o.candidates??[]).filter(x=>x.target!==row.target),row]
      break
    }
    case 'diagnostic': {
      requireFact(isMutual(o.task.kind)||isCommentTask(o.task.kind),'非社交任务')
      const groups=a.faults??={}
      const ids=groups[event.kind]??=[]
      if(event.verified && event.kind==='receipt' && (mutualReview(o)||isCommentTask(o.task.kind))) break // 仅由原操作补证恢复
      if(event.verified) groups[event.kind]=[]
      else if(!ids.includes(event.target)&&ids.length<3) {
        ids.push(event.target)
        if(ids.length===3) log(mutualSkip(o)?'多个目标出现同类异常，仅记录诊断，继续其他目标 · '+event.kind:isDyCommentTask(o.task.kind)?
          '多个对象出现同类现象 · '+event.kind+'。建议核实页面或调整方向，未决对象不重发，其他对象按剩余额度处理':isMutual(o.task.kind)?
          '连续三个对象私信技术异常，仅暂停私信，按授权继续关注并只读复核 · '+event.kind:
          '连续三个不同对象出现同类异常，暂停新增操作并只读诊断 · '+event.kind)
      }
      break
    }
    case 'progress':
      if(event.identityReview!==undefined && isSocialTask(o.task.kind))
        a.identityReview=event.identityReview
      log(event.message)
      break
    case 'experience': proposeExperience(s,o,event.data,now); break
    case 'proof': {
      const original=s.operations?.find(r=>r.id===event.proof.operationId)
      if(original?.intent.action==='unfollow') requireFact(original.attemptId===a.id && !event.correction &&
        (original.status==='pending'||original.evidence.some(p=>p.eventId===event.proof.eventId)),'仅接受本轮组件原始取关回执')
      requireFact(original && (a.id===original.attemptId ||
        (live && !currentPermit(s,o,now) && original.kind===o.task.kind)),'补证需要同一授权范围内的执行会话')
      const wasOpen=openOperation(original)
      const currentSubmission=original.status==='pending' && original.attemptId===a.id
      const allowTargetSkip=live && currentSubmission && mutualSkip(o,a) && !a.identityReview &&
        o.write && !currentPermit(s,o,now) && !o.hold && a.deviceId===deviceId
      const op=applyProof(s,o,event.proof,now,event.correction,allowTargetSkip)
      // 在原写入首次结算时计数，同单续领沿用。补证、纠正、旧轮及重传均不产生新的关注动作。
      let rollbackStop=''
      if(allowTargetSkip && !event.correction && mutualRollbackEnabled(o,a) && op.orderId===o.id &&
        op.intent.action==='follow' && op.intent.relation==='unfollowed'){
        const proof=event.proof
        const divergent=o.task.kind==='dy_mutual' && op.status==='skipped' && proof.code==='followUnverified' &&
          proof.followRollback==='divergent'
        const reverted=op.status==='failed' && proof.result==='failed' && proof.relation==='unfollowed' &&
          proof.followRollback==='reverted'
        if(op.status==='confirmed' && o.followRollbacks) o.followRollbacks.consecutive=0
        if(divergent || reverted){
          const count=o.followRollbacks??={consecutive:0,total:0,divergent:0}
          count.total++
          if(divergent)count.divergent++
          if(++count.consecutive>=followRollbackLimit){
            count.ended=true
            rollbackStop='当前账号连续 '+count.consecutive+' 次关注操作出现回退，本单累计 '+count.total+
              ' 次（其中 '+count.divergent+' 次原页已关注、独立页复核仍未关注）。已结束本单，不自动续领。'
          }
        }
      }
      if(live && currentSubmission && op.orderId===o.id && isMutual(o.task.kind) && op.intent.action==='follow' &&
        event.proof.code==='followIdentityPending' && op.status==='unknown' && op.targetHold)a.identityReview=true
      // 只看原操作从未决到验收的转换。旧轮补证、历史纠正和重传不能扩大自动恢复空间。
      if(live && isMutual(o.task.kind) && mutualAgent(a.manual!.agent) && recoveryCount(o)>0 &&
        op.orderId===o.id && op.attemptId===a.id && wasOpen && !event.correction && op.status==='confirmed' &&
        (op.intent.action==='follow'||op.intent.action==='message')){
        const count=recoveryCount(o)
        o.recoveryStreak=0
        log('本轮新增'+(op.intent.action==='follow'?'关注':'私信')+'已确认，连续自动续领次数从 '+count+' 清零，累计 '+o.recoveries+' 次')
      }
      const origin=s.orders.find(x=>x.id===op.orderId)
      if(origin) afterEvidence(origin,now)
      if(live && op.status==='confirmed' && a.faults && op.orderId===o.id) {
        if(op.intent.action==='message' && (!(mutualReview(o)||isXhsCommentTask(o.task.kind)) || wasOpen)) {
          if((isMutual(o.task.kind)||isCommentTask(o.task.kind)) && !currentSubmission) {
            if(!isMutual(o.task.kind) && o.task.kind!=='xhs_comment_dm' && a.faults.receipt) a.faults.receipt=a.faults.receipt.filter(id=>id!==op.intent.target)
          } else {
            if(o.task.kind!=='xhs_comment_dm') a.faults.receipt=[]
            a.faults.control=[]
            if(isMutual(o.task.kind)||isCommentOutreach(o.task.kind)) {
              if(a.faults.editor) a.faults.editor=[]
              a.faults.chat=[]
              a.faults.recipient=[]
            }
          }
        }
        if(op.intent.action==='comment') {
          a.faults.reply=[]
          if((o.task.kind==='dy_comment'||o.task.kind==='xhs_leads') && a.faults.receipt)
            a.faults.receipt=currentSubmission?[]:a.faults.receipt.filter(id=>id!==op.intent.target)
        }
      }
      if(live) {
        if(wasOpen && op.orderId===o.id && isDyCommentTask(o.task.kind) && op.intent.action==='message' &&
          op.status==='failed' && a.faults?.receipt)
          a.faults.receipt=a.faults.receipt.filter(id=>id!==op.intent.target)
        log(op.intent.action+' · '+businessOutcome(op)+' · '+event.proof.detail)
        if(rollbackStop) {
          o.stopReason='followRollback'
          endRound(o,'stop',rollbackStop,now)
        }
        else if(op.attemptId===a.id && op.status==='unknown' && op.intent.action==='follow' && !op.targetHold)
          endRound(o,'review','关注重新核实后结果仍不明',now)
        else if(!isDyCommentTask(o.task.kind) && o.stats.quotaUnknown) endRound(o,'review','已开聊，剩余额度待核实',now)
        else if(greetingBudget(s,o,now)?.reached) settleGreetings(o,now,true)
      }
      break
    }
    case 'skip':
      skipInvitation(s,o,event.followId,event.reason,now)
      log('首信跳过 · '+event.reason)
      break
    case 'draftRejected': {
      const parent=unfinishedInvitations((s.operations||[]).filter(r=>r.orderId===o.id)).find(r=>r.id===event.followId)
      requireFact(parent,'没有相应首信')
      parent.rejectedDrafts=(parent.rejectedDrafts??0)+1
      if(parent.rejectedDrafts>=2) skipInvitation(s,o,parent.id,'两次生成不合格 · '+event.reason,now)
      log('首信内容未通过 · '+event.reason)
      break
    }
    case 'relation': {
      requireFact(isMutual(o.task.kind) && now>=a.start && event.at>=a.start-60000 && event.at<=now+60000,'无法核实关系采集时间')
      const observed=Math.min(now,Math.max(a.start,event.at))
      for(const row of s.mutualRecords??[]) {
        if(row.account!==o.account.account || row.platform!==o.account.platform || row.userId!==event.target ||
          (row.checkedAt??row.followAt)>observed) continue
        if(event.state==='yes') row.firstReciprocalAt??=observed
        row.reciprocal=event.state
        row.checkedAt=observed
      }
      break
    }
    case 'incident':
      if(isMutual(o.task.kind) && mutualAgent(a.manual!.agent) && event.kind==='platform') {
        // 旧版组件的工具自动告警有固定前缀。手工 record 不允许指定自动来源。
        const legacy=event.message.startsWith('EGO 已强制停止 · ') && !/followReverted|followUnverified|关注关系回退|无法复核已关注/.test(event.message)
        requireFact(event.origin==='ego' || legacy || (o.task.kind==='xhs_mutual' && event.greetingLimit===true),mutualRiskRule)
      }
      if(event.greetingLimit && (o.task.kind==='xhs_mutual'||o.task.kind==='xhs_comment_dm') && event.kind==='platform') {
        (s.xhsGreetingStops??={})[o.account.account]=greetingDay(now)
        log(event.message)
        settleGreetings(o,now,true)
        break
      }
      if((event.kind==='home' || event.kind==='author') && event.key) {
        const digest=digestKey(a.id+'|'+event.kind+'|'+event.key)
        if(a.unavailable?.includes(digest) || (isMutual(o.task.kind)||isXhsCommentTask(o.task.kind)) &&
          o.attempts.some(t=>t!==a && t.unavailable?.includes(digestKey(t.id+'|'+event.kind+'|'+event.key)))) break
        ;(a.unavailable??=[]).push(digest)
      }
      if((isMutual(o.task.kind)||isCommentTask(o.task.kind)) && (event.kind==='home'||event.kind==='author')) {
        const count=(o.failures?.[event.kind]??0)+1
        const scope=isDyCommentTask(o.task.kind)?' · 仅影响当前对象，可重读或换目标':' · 仅跳过该对象，继续下一位'
        log(event.message+scope+(count>=3?'，可换搜索方向':''))
      } else log(event.message)
      handleIncident(o,event.kind,event.message,now)
      break
    case 'verified':
      if(o.failures) o.failures[event.kind]=0
      break
    case 'processed':
      requireFact(o.write && isCommentTask(o.task.kind),'非实发作品')
      requireFact(a.readKeys?.includes(digestKey(o.id+'|'+event.noteId)),'本轮未核实此作品')
      if (handlesOnWork(o.task.kind)) requireFact(event.state, '必须明确作品调查状态')
      if(isDyCommentTask(o.task.kind)) {
        const note=event.noteId, dm=o.task.kind==='dy_comment_dm'
        requireFact(/^\d{1,22}$/.test(note),'无效抖音作品')
        if(event.excluded) (o.dyExclusions??={})[note]=dyExclusions.parse(event.excluded)
        const was=o.surveys?.[note]?.state
        if(!o.dyGenerated && (was==='done'||was==='empty')) requireFact(event.state===was,'本单已验收作品不能覆盖')
        if(event.state==='empty') requireFact(!s.contacts.some(c=>!c.corrected && c.projectId===o.project.id &&
          c.platform==='抖音' && c.noteId===note && (c.channel==='dm')===dm),'该作品已有确认联系，不能标为无有效目标')
      }
      if(isXhsCommentTask(o.task.kind)) {
        const covered=xhsCoverage(o,event.noteId)
        if(xhsCommentReview(o)) requireFact((event.comments??0)<=covered,'调查数超过本单可核对的评论数')
        if(event.state==='empty' && !o.stats.invitations) requireFact(!s.operations?.some(r=>r.orderId===o.id && r.intent.noteId===event.noteId &&
          r.status==='confirmed'),'已有确认联系或关注，不能标为无有效目标')
        if(event.excluded) {
          requireFact(Object.values(event.excluded).reduce<number>((sum,n)=>sum+(n??0),0)<=covered,'分类数量超过本单已读评论数')
          requireFact(event.state!=='empty'||!event.excluded.eligible,'已有可联系意向，不能登记为空')
          requireFact(!event.excluded.remaining || !['done','empty'].includes(event.state!),'仍有待处理对象，只能报告部分或技术中断')
          ;(o.xhsExclusions??={})[event.noteId]=event.excluded
        }
      }
      if(!event.state||['done','empty'].includes(event.state)) processed(s,o,event.noteId)
      else if(!o.dyGenerated) requireFact(!['done','empty'].includes(o.surveys?.[event.noteId]?.state??''),'已验收作品不能降为未完成')
      putSurvey(s,o,event.noteId,event.state||'done',Math.max(o.surveys?.[event.noteId]?.comments??0,
        event.comments??0,isXhsCommentTask(o.task.kind)?xhsCoverage(o,event.noteId):0),event.reason,now)
      log(event.reason)
      break
    case 'read':
      requireFact(!isUnfollow(o.task.kind),'取消关注仅接受组件主页核实')
      recordRead(s,o,event,now)
      log(event.summary)
      break
    case 'notice':
      requireFact(o.task.kind==='tender_research' && !a.deliveryOnly && !o.write,'非清单研判')
      reports.push(...acceptTender(s,o,event.packet,now,seq))
      log(event.message)
      break
    case 'tenders':
      requireFact(externalTender(o.task) && !o.write,'不接受外部公告')
      reports.push(...acceptAgentTenders(s,o,event.rows,now,seq))
      log('本批公告回报 '+event.rows.length+' 条')
      break
    case 'end':
      if(hasCurrentRecoveryResult(s,o,now))o.recoveryStreak=0
      if(o.task.kind==='dy_inbox' && event.cause==='finish' && !o.control && now<o.deadline)
        requireFact(o.inbox && (!o.task.params.includeReplies || o.replyNotices),'请先调用 inspect_inbox 和本单授权的 inspect_replies 取得巡检回执')
      if(isUnfollow(o.task.kind) && event.cause==='finish' && !o.control && now<o.deadline) {
        requireFact(a.unfollowBatch && a.unfollowBatch.after!==undefined,'请先 check，正式执行结束时用 reconcile 核对关注总数')
      }
      // 本机急停也走 end/stop，不能用智能体收尾限制挡住操作员急停。
      if(isMutual(o.task.kind) && mutualAgent(a.manual!.agent) && !o.control && now<o.deadline &&
          taskStatus(s,deviceId,b,now).allowed.length && event.cause!=='limit') {
        requireFact(!inferredMutualStop(event.message) && (event.cause!=='stop'||event.message==='任务已停止'),
          mutualRiskRule+' 用户明确要求停止请用 incident/user。')
      }
      if(externalTender(o.task) && event.cause==='finish') {
        requireFact(event.coverage && o.tenderProcessed,'请提交公告明细（无新增传空数组）及调查覆盖依据')
        o.coverage=event.coverage
      } else if(o.task.kind==='tender_research' && event.cause==='finish') {
        requireFact(o.tenderNotices?.length && o.tenderNotices.every(n=>o.tenderProcessed?.includes(n.url)),'公告清单存在未核实项')
        o.coverage='服务端指定清单已逐份核实 · '+o.tenderNotices.length
      }
      // 已失去执行条件时不借结束回报解锁下一阶段。
      if(o.stopReason==='greetingLimit' || event.cause==='finish' && greetingBudget(s,o,now)?.reached) {
        settleGreetings(o,now,true)
        break
      }
      const control=missingWrite(o)?'stop':isCommentTask(o.task.kind) && event.cause==='finish' && now<o.deadline ? currentPermit(s,o,now):undefined
      endRound(o,control??event.cause,event.message,now,event.roundOnly)
      break
  }
  receipts.push(fingerprint)
  a.manual!.updated=now
  return ack()
}
