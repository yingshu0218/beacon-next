import { unfollowCandidates, summarizeUnfollows } from './unfollow.ts'
import { isSocialTask, isUnfollow } from './model.ts'
import { z } from 'zod'
import {isXhsCommentTask,xhsCommentReview} from './model.ts'
import {xhsFirstContactKey,xhsIntentKeys,xhsProtections,xhsReadKey,xhsSource} from './xhs-work.ts'
import { createHash } from 'node:crypto'
import { contactReceipt } from './contacts.ts'
import { outreachError, outreachReview, firstDraft, repeatedOutreach } from './xhs-outreach.ts'
import {chatReply,secondSentence} from './recruitment.ts'
import { greetingBudget, greetingStop, isMutual, mutualHistory, mutualReceipt } from './mutual.ts'
import { dyPerWorkDefault, handlesOnWork, faultBlocks, goalMetric, isCommentTask, isDyCommentTask, orderGoal, replyPool,
  type AgentName, type Kind, type Order, type Platform, type State } from './model.ts'

export const writes = {
  dy_unfollow: ['unfollow'], xhs_unfollow: ['unfollow'],
  dy_mutual: ['follow','message'], xhs_mutual: ['follow','message'],
  dy_comment: ['comment'], xhs_leads: ['comment'],
  dy_comment_dm: ['message'], xhs_comment_dm: ['follow','message'],
  dy_leads: [], dy_inbox: [], tender_research: [],
  screen: ['greet','followUp'], chat: ['send'], post: ['publish','company'],
} as const satisfies Record<Kind,readonly string[]>
export type Action = (typeof writes)[Kind][number]
const ref = z.string().trim().min(1).max(256).regex(/^[\w.:-]+$/)
const plain = z.string().trim().min(1).max(400).refine(s => !/data:image\//i.test(s))
const source = mutualReceipt.shape.source
const commentInfo = contactReceipt.pick({noteTitle:true,nickname:true,commentText:true,noteText:true,
  noteTextTruncated:true,parentCommentId:true,parentText:true,dateText:true,path:true,tags:true})
export const intentSchema = z.strictObject({
  review:outreachReview.optional(), draft:firstDraft.optional(),
  operationId:z.uuid(), action:z.enum(['unfollow','follow','message','comment','greet','followUp','send','publish','company']),
  target:ref, account:z.string().min(1).max(200), profile:z.string().min(1).max(200),
  context:commentInfo.optional(),reason:plain, keyword:z.string().max(120).optional(), source:source.optional(),
  noteId:ref.optional(), commentId:ref.optional(), template:z.int().positive().optional(),
  text:z.string().trim().min(1).max(4000).optional(), job:plain.optional(), quota:z.int().nonnegative().optional(),
  followId:ref.optional(), followLabel:z.literal('已关注').optional(),
  recipient:plain.optional(), relation:z.enum(['followed','unfollowed']).optional(),
})
export type Intent = z.infer<typeof intentSchema>
export const proofSchema = z.strictObject({
  eventId:z.uuid(), operationId:z.uuid(), account:z.string().min(1).max(200), target:ref,
  result:z.enum(['confirmed','failed','unknown','requested','submitted','notSubmitted']),
  detail:plain, at:z.int().positive(), code:ref.optional(),
  followRollback:z.enum(['reverted','divergent']).optional(),
  receiptId:ref.optional(), text:z.string().max(4000).optional(), outgoing:z.boolean().optional(),
  peerFollows:z.literal(true).optional(),
  followLabel:z.enum(['关注','+关注','回关']).optional(),
  noteId:ref.optional(), commentId:ref.optional(), comment:commentInfo.optional(),
  relation:z.enum(['followed','unfollowed','requested']).optional(),
  job:plain.optional(), quotaAfter:z.int().nonnegative().optional(),
  observed:z.enum(['listed','created','greeted','rejected','persisted','postReview','received','unchanged']).optional(),
  // 仅在已发生的动作上保留业务资料
  profile:z.string().max(1000).optional(), region:z.string().max(128).optional(),
})
export type Proof = z.infer<typeof proofSchema>
export type Outcome = Proof['result'] | 'pending' | 'skipped'
type Evidence = Proof & {
  recorded:number; deviceId:string; orderId:string; attemptId:string; agent:AgentName
  accepted:Outcome; correction?:string; effectiveAt?:number
}
export type Operation = {
  legacyRecord?:string
  id:string; orderId:string; taskId:string; taskName:string; attemptId:string; deviceId:string; agent:AgentName
  kind:Kind; projectId:string; platform:Platform; account:string; at:number; deadline:number
  intent:Intent; keys:string[]; status:Outcome; evidence:Evidence[]
  metric?:string; primary:boolean; linked?:string; policy?:string
  rejectedDrafts?:number
  targetHold?:'restrictedTarget'|'targetPageMissing'|'followUnverified'
}
export const digestKey = (value:string) => createHash('sha256').update(value).digest('hex')
export class BusinessRuleError extends Error {}
export function requireFact(ok:unknown, message:string):asserts ok {
  if (!ok) throw new BusinessRuleError(message)
}
export function openOperation(op:Operation) {
  return ['pending','unknown','submitted'].includes(op.status)
}
// 保留实际提交且被平台拒收的底层回执用于去重。互关业务按收件人设置正常跳过。
export function businessOutcome(op:Operation):Outcome {
  const proof=op.evidence.at(-1)
  return op.kind==='dy_mutual' && op.intent.action==='message' && op.status==='failed' &&
    proof?.observed==='rejected' && proof.code==='recipientRejected'?'skipped':op.status
}
export function blocksOrder(op:Operation) {
  if(op.intent.action==='unfollow') return op.status==='pending'
  if(op.targetHold && op.status==='unknown' && op.intent.action==='follow' && (isMutual(op.kind)||op.kind==='xhs_comment_dm')) return false
  if(isCommentTask(op.kind) && !isMutual(op.kind) && op.intent.commentId && op.intent.target &&
    op.status==='unknown' && op.intent.action!=='follow') return false
  return openOperation(op) && (op.status==='pending' || op.primary || op.intent.action==='follow' || op.intent.action==='company')
}
export function outcomeMetric(action:Action) {
  if (action==='unfollow') return 'unfollowReadback'
  if (action==='follow') return 'followed'
  if (action==='publish') return 'posted'
  if (action==='company') return 'companies'
  if (action==='followUp') return 'followUps'
  return 'sent'
}

// 互关按执行账号永久去重。项目获客的作品、用户和渠道另有作用域。
export function protectionKeys(o:Order,i:Intent,legacy=false) {
  const {action,target,noteId,commentId,text}=i
  const platform=o.account.platform
  const user=[platform,o.account.account]
  const project=[platform,o.project.id]
  const keys:unknown[][]=[]
  if (action==='follow' || (action==='message' && isMutual(o.task.kind))) keys.push([...user,action,target])
  else if (action==='message') keys.push([...project,'dm',target],[...user,action,target])
  else if (action==='send') keys.push([...user,action,target,text])
  else if (action!=='comment') keys.push([...user,action,action==='company'?i.recipient:target])
  if (!isMutual(o.task.kind) && isCommentTask(o.task.kind) && action!=='follow') {
    if(isDyCommentTask(o.task.kind) && legacy) {
      keys.push([...project,'user',noteId,target],[...project,'reply',commentId])
    } else if(isDyCommentTask(o.task.kind)) {
      keys.push([...project,action,'contact',target],[...project,action,'reply',commentId])
    } else keys.push([...project,o.id,'user',noteId,target],[...project,o.id,'reply',commentId])
  }
  const result=keys.map(k=>digestKey(JSON.stringify(k)))
  // 旧执行端保持原键握手，中台对所有版本另查项目历史。首信沿用自身的私信键。
  if(xhsCommentReview(o)) {
    if(action==='comment') result.push(...xhsIntentKeys(o,i))
    if(action==='follow') result.push(xhsFirstContactKey(o.project.id,target))
  }
  return result
}
// 保护和计数分离。已纠正的成功不再计量，但仍参与目标去重。
export function commentQuota(s:State,o:Order,noteId:string,preFollow=false) {
  const project=o.project.id,kind=o.task.kind,dm=kind==='dy_comment_dm'||kind==='xhs_comment_dm'
  const confirmed=s.contacts.filter(c=>c.projectId===project && c.platform===o.account.platform && !c.corrected &&
    c.noteId===noteId && (c.channel??'comment')===(dm?'dm':'comment')).length
  const pending=s.operations?.filter(r=>r.projectId===project && r.kind===kind && r.intent.noteId===noteId &&
    r.intent.action===(dm?'message':'comment') && openOperation(r)).length??0
  // 前置关注也必须有可用首信余量。已获许可而未发信的用户只占一次。
  if(preFollow && kind==='xhs_comment_dm') {
    const rows=(s.operations??[]).filter(r=>r.projectId===project && r.kind===kind && r.intent.noteId===noteId)
    const held=rows.filter(r=>r.intent.action==='follow' && openOperation(r)).length
    return {noteId,confirmed,pending:pending+held+unfinishedInvitations(rows).length}
  }
  return {noteId,confirmed,pending}
}
// 新版抖音调查历史供 Agent 参考。旧版未决若没有对象编号，仍需保护整篇作品。
export function dyWorkAccess(s:State,o:Order,noteId:string) {
  const project=o.project.id,dm=o.task.kind==='dy_comment_dm'
  const processed=!!(dm?s.dyDmHistory:s.dyHistory)?.[project]?.includes(noteId)
  const unresolved=!dm && (s.orders.some(x=>x.project.id===project && x.dyPending===noteId) ||
    !!s.protectedOrders?.some(x=>x.projectId===project && x.noteId===noteId))
  return {processed,locked:unresolved || (!o.dyGenerated && processed)}
}
function checkLegacy(o:Order,s:State,i:Intent) {
  const {action,target,noteId,commentId}=i
  const kind=o.task.kind
  const platform=o.account.platform
  if (isMutual(kind) || action==='follow') {
    const history=mutualHistory(s,o)
    const key=digestKey(action+'|'+target)
    requireFact(!history.receipts?.includes(key) &&
      !(action==='follow'?history.follow:history.message).includes(target),'目标已有历史或未决操作')
    if (action==='message') requireFact(!s.operations?.some(r=>r.account===i.account && r.platform===platform &&
      r.intent.action==='message' && r.intent.target===target && !['skipped','notSubmitted'].includes(r.status)),
      '当前执行账号已有私信历史')
    if (isMutual(kind)) {
      if(action==='follow') requireFact(!protectedActions(s,o,target).message.blocked,'该账号已存在私信历史或保护')
      return
    }
  }
  if (!isCommentTask(kind)) return
  if(action==='message'||action==='follow')
    requireFact(!protectedActions(s,o,target).message.blocked,'执行账号已有私信历史或保护')
  requireFact(noteId && commentId,'缺少目标作品或原评论')
  const p=o.project.id, dy=isDyCommentTask(kind), dm=action!=='comment'
  if(isXhsCommentTask(kind)) {
    const protections=xhsProtections(s,o)
    requireFact(!xhsIntentKeys(o,i).some(key=>protections.has(key)),'项目已有原评、同篇用户、前置关注或私信保护')
  }
  if(dy) requireFact(!dyWorkAccess(s,o,noteId).locked,'作品存在历史未决操作或原授权限制')
  else requireFact(!(dm?s.xhsDmHistory:s.xhsHistory)?.[p]?.includes(noteId),'该作品已经处理')
  const contacts=s.contacts.filter(c=>c.projectId===p && c.platform===platform)
  if(dy) {
    // 旧记录的锁按作品建立，必须直接比对原渠道与用户。历史锁、已纠正和未决操作均不改写。
    requireFact(!contacts.some(c=>(c.channel==='dm')===dm && (c.userId===target || c.commentId===commentId)) &&
      !s.operations?.some(op=>op.projectId===p && op.kind===kind && op.status!=='notSubmitted' && op.status!=='skipped' &&
        (op.intent.target===target || op.intent.commentId===commentId)),'本项目该渠道已联系或占用此用户')
  } else requireFact(!contacts.some(c=>(dm && c.channel==='dm' && c.userId===target) ||
    (c.orderId===o.id && (c.commentId===commentId || (c.noteId===noteId && c.userId===target)))),'评论或用户已联系')
  const {confirmed:count,pending:held}=commentQuota(s,o,noteId,action==='follow')
  const cap=Number(o.policy?.limits.maxPerWork??o.task.params.perNoteLimit??(dy?(dm?10:dyPerWorkDefault):3))
  requireFact(Number.isSafeInteger(cap) && count+held<(dy?cap:Math.min(cap,3)),'已达单篇上限或仍有未决占用')
}
function validateIntent(o:Order,i:Intent) {
  const k=o.task.kind,p=o.task.params
  const policy=o.policy
  requireFact(policy && policy.allowed.includes(i.action),'规范未授权当前动作')
  if(i.draft!==undefined || i.review!==undefined)
    requireFact(policy.xhsOutreach && isXhsCommentTask(k) && (i.draft===undefined || i.action==='follow'),
      '首信草稿仅用于新规范下的前置关注，正文仅按本渠道授权审核')
  if(isSocialTask(k)) requireFact(!o.attempts.at(-1)?.identityReview,'登录身份待复核，暂停写入')
  const limits=policy.limits
  requireFact(!limits.denyTargets?.includes(i.target) && (!limits.targets || limits.targets.includes(i.target)),
    '目标超出名单或受到保护')
  if(limits.keywords && !limits.targets) requireFact(i.keyword && limits.keywords.includes(i.keyword),'仅允许使用限定关键词')
  if(i.text) requireFact(i.text.length<=(limits.maxLength??4000) && !limits.prohibited?.some(word=>i.text!.includes(word)),
    '内容超长或存在禁止信息')
  requireFact(o.write && (writes[k] as readonly Action[]).includes(i.action),'本单没有此业务写入权限')
  requireFact(o.account.account===i.account && o.account.profile===i.profile && i.target!==i.account,'账号、Profile 或目标不符')
  if (i.action==='unfollow') {
    requireFact(i.followId && i.followLabel==='已关注' && i.relation==='followed' &&
      /^[\w-]{1,200}$/.test(i.target),'缺少单向关注依据')
  }
  if (isMutual(k) || isCommentTask(k)) {
    requireFact(/^[\w-]{1,200}$/.test(i.target),'目标用户编号无效')
    const targets=Array.isArray(p.targets)&&p.targets.length?p.targets:p.target?[p.target]:[]
    if (targets.length) requireFact(targets.includes(i.target),'目标不在授权名单')
    if (isMutual(k)) requireFact(i.source && i.recipient,'缺少互关来源或对象')
    else requireFact(i.noteId && i.commentId && /^[\w-]{1,128}$/.test(i.commentId) && i.target.length<=128 &&
      (isDyCommentTask(k)?/^\d{1,22}$/:/^[a-f0-9]{24}$/).test(i.noteId),'作品标识无效')
    if (isDyCommentTask(k)) {
      requireFact(o.attempts.at(-1)?.readKeys?.includes(digestKey(o.id+'|'+i.noteId)),'本轮未核实该作品评论')
      requireFact(i.context && i.context.commentText.trim() && i.context.nickname===i.recipient,'缺少原评论或收件人依据')
      if(i.context.parentCommentId) requireFact(i.context.parentCommentId!==i.commentId && i.context.parentText?.trim(),'缺少上级评论依据')
    }
    if(isXhsCommentTask(k)) {
      const a=o.attempts.at(-1)!, c=i.context
      requireFact(i.noteId && i.commentId && a.readKeys?.includes(digestKey(o.id+'|'+i.noteId)),'本轮未核实此笔记和原评论')
      if(xhsCommentReview(o)) {
        requireFact(c?.commentText.trim() && c.nickname.trim() && c.nickname===i.recipient && !c.path &&
          (!c.parentCommentId || c.parentCommentId!==i.commentId && c.parentText?.trim()),'原评论、上文或来源对象不完整')
        const key=xhsReadKey(o.id,i.noteId,i.commentId)
        requireFact(a.xhsReads?.[i.noteId]?.[key]===xhsSource(o.id,i),'原评论、作者、检索词或上文与本轮阅读不一致')
      }
      const issue=outreachError(o,i)
      if(issue) throw Error('未提交，获客文案审核未通过。'+issue)
    }
    if (i.action==='follow') requireFact(i.relation==='unfollowed','未核实目标原先未关注')
    if (i.action==='message' || i.action==='comment') {
      requireFact(i.text && !/[\r\n]/.test(i.text),'正文为空或不是单行')
      if(!isDyCommentTask(k) || policy.content==='pool') requireFact(!/(?:承诺|保证|包)(?:成交|中标|盈利|回本)|(?:价格|报价|单价|费用)\s*[为是约]?\s*\d|\d+(?:\.\d+)?\s*(?:毫米|厘米|千瓦|吨位|mm\b|cm\b|kw\b|元\/)/i.test(i.text),'自动获客禁止具体参数、价格和商业承诺')
      if(k==='dy_comment' && policy.content==='pool') requireFact(i.template && replyPool(o.project,k)[i.template-1]===i.text,'须使用获批话术原文')
      else requireFact(!i.template && i.text.length<=300,'请选择符合本单要求的生成内容')
      if (isMutual(k)) requireFact(i.text!==String(p.message).trim() &&
        !/https?:|www\.|微信|电话|手机号|加微|二维码|报价|折扣|优惠价|保收益|[0-9][\d -]{6,}|[¥￥]|私聊购买|加我|下单|QQ|vx\b|[a-z0-9-]+\.(com|cn|net|org|io)\b/i.test(i.text),'互关内容违反客观限制')
    }
  }
  if (k==='post') {
    const job=p.job as {id?:string;title?:string;company?:string}
    requireFact(job?.id===i.target && job.title===i.job && job.company===i.recipient,'企业或岗位与快照不符')
    if (i.action==='company') requireFact(p.allowNewCompany===true,'未授权新增企业')
  }
  if (k==='screen') {
    requireFact(i.job && p.companies && Object.hasOwn(p.companies,i.job) && (!p.jobTitle || i.job===String(p.jobTitle).replace(/\s+/g,'')) && i.recipient,'岗位或候选人不符')
    if (i.action==='greet') requireFact(i.quota && i.quota>0,'主动沟通额度未知或耗尽')
    if(i.action==='followUp') requireFact(i.text && i.text===secondSentence(p,i.job),'未授权后续消息')
  }
  if (k==='chat') requireFact(i.job && i.recipient && i.text && i.text===chatReply(p,i) &&
    (!p.jobs || !Object.keys(p.jobs).length || Object.hasOwn(p.jobs,i.job)),'会话或跟进话术不符')
}

// 只能在 Store.tx 内调用。意图与证据共用全局编号，外部工具不获得重复执行许可。
export function reserveOperation(s:State,o:Order,i:Intent,now:number) {
  const a=o.attempts.at(-1), m=a?.manual
  requireFact(a && m?.agent && o.status==='running' && a.status==='running' && !o.control && !o.hold &&
    now>=o.start && now<o.deadline,'当前轮次不可写入')
  validateIntent(o,i)
  requireFact(greetingBudget(s,o,now)?.remaining!==0,greetingStop)
  const rows=s.operations??=[]
  requireFact(!rows.some(r=>r.id===i.operationId),'操作编号已登记，只能查询原操作')
  const mine=rows.filter(r=>r.orderId===o.id)
  requireFact(!mine.some(blocksOrder) && !o.stats.uncertain && !o.dyPending,'存在未决操作，先核实')
  const faults=o.attempts.at(-1)?.faults
  if(faults && Object.values(faults).some(ids=>ids.length>=3)) {
    const affected=Object.entries(faults).some(([name,ids])=>ids.length>=3 && faultBlocks(o,name,i.action))
    requireFact(!affected,'连续异常，须先只读复核受影响的操作')
  }
  const keySet=protectionKeys(o,i)
  requireFact(!rows.some(r=>r.status!=='notSubmitted' && (r.status!=='skipped'||r.evidence.length>0) && r.keys.some(k=>keySet.includes(k))),
    '操作已经占用、提交或尚待核实')
  checkLegacy(o,s,i)
  if(o.policy?.xhsOutreach && isXhsCommentTask(o.task.kind)) {
    const copy=i.action==='follow'?i.draft:i.text
    requireFact(copy && !mine.some(r=>r.intent.target!==i.target && r.intent.text &&
      (r.status==='confirmed'||openOperation(r)) && repeatedOutreach(r.intent.text,copy)),
      '未提交，正文与本单其他对象的已发或未决内容相同，请结合原评重新拟稿')
  }
  if (i.action==='unfollow') {
    const batch=a.unfollowBatch
    const current=batch?.checked.at(-1)
    requireFact(batch && batch.after===undefined && current?.target===i.target && current.label==='已关注',
      '先核实本轮关注总数与目标主页')
    // 核验时允许本轮刚检查的目标，排除跨轮或跨单已占用对象。
    const eligible=unfollowCandidates(s,o,now).some(r=>r.target===i.target && r.followId===i.followId)
    requireFact(eligible && o.unfollowTargets?.some(r=>r.target===i.target && r.followId===i.followId),'对象已受保护或超出本单范围')
    requireFact((o.stats.unfollowAttempts??0)<o.task.limit && !mine.some(r=>r.intent.target===i.target),'已达取消上限或目标已处理')
  }
  const metric=outcomeMetric(i.action)
  const primary=i.action==='unfollow'||metric===goalMetric(o)
  if(kFollowLimit(o,i.action)) {
    requireFact(followSlots(o,mine)>0,'前置关注人数已达本单上限')
    const greetings=greetingBudget(s,o,now)
    if(greetings) requireFact(greetings.remaining>unfinishedInvitations(mine).length+(o.stats.pendingFollows||0),
      '当天剩余私信名额已为原操作预留，先处理首信或未决')
  }
  const parent=i.action==='followUp'?'greet':
    i.action==='message' && (isMutual(o.task.kind)||o.task.kind==='xhs_comment_dm')?'follow':undefined
  const linked=parent ? mine.find(r=>r.intent.action===parent && r.intent.target===i.target && r.status==='confirmed' &&
    (parent==='greet'?r.intent.job===i.job:isMutual(o.task.kind) ||
      (r.intent.noteId===i.noteId && r.intent.commentId===i.commentId))) : undefined
  if(parent) {
    requireFact(linked && !mine.some(r=>r.linked===linked.id && r.status!=='notSubmitted'),'缺少本单已核实的前置操作或已经处理')
    if(parent==='follow') requireFact(i.relation==='followed','需要重新核对当前关注关系')
    if(o.task.kind==='xhs_comment_dm' && linked.intent.context && xhsCommentReview(o))
      requireFact(linked.intent.context.commentText===i.context?.commentText &&
        linked.intent.context.parentCommentId===i.context?.parentCommentId && linked.intent.context.parentText===i.context?.parentText &&
        linked.intent.context.nickname===i.context?.nickname,'原评论已变化，禁止接续私信')
  }
  if(primary || !parent) requireFact(orderGoal(o).remaining>mine.filter(r=>r.primary && openOperation(r)).length,
    '目标已达成或剩余额度由未决操作占用')
  if (o.task.kind==='screen' && i.action==='greet') requireFact(!o.stats.quotaUnknown && o.stats.quota!==0,'沟通额度耗尽或待核实')
  if(i.context?.path) requireFact(i.context.path.split('/').at(-1)===i.noteId,'来源作品与链接不一致')
  const op:Operation={id:i.operationId,orderId:o.id,taskId:o.task.id,taskName:o.task.name,kind:o.task.kind,
    projectId:o.project.id,attemptId:a.id,agent:m.agent,deviceId:a.deviceId,platform:o.account.platform,account:i.account,
    at:now,deadline:o.deadline,intent:i,keys:keySet,status:'pending',evidence:[],metric,primary,linked:linked?.id,policy:o.policy?.hash}
  rows.push(op)
  recalculate(s,o)
  return op
}
export function protectedActions(s:State,o:Order,target:string) {
  const account=o.account.account, platform=o.account.platform
  const same=(r:{account:string;platform:string})=>r.account===account && r.platform===platform
  const rows=(s.operations??[]).filter(r=>same(r)&&r.intent.target===target)
  const legacy=s.legacyMutualReceipts?.[platform+'|'+account]??[]
  const results=(action:'follow'|'message')=>{
    const r=rows.findLast(x=>x.intent.action===action && x.status!=='notSubmitted' && (x.status!=='skipped'||x.evidence.length>0))
    if(r) return {blocked:true,status:businessOutcome(r),sameOrder:r.orderId===o.id}
    if(legacy.includes(digestKey(action+'|'+target))) return {blocked:true,status:'legacy'}
    const history=mutualHistory(s,o)
    if(history[action].includes(target)) return {blocked:true,status:'history'}
    return {blocked:false}
  }
  return {follow:results('follow'),message:results('message')}
}
export function kFollowLimit(o:Order,action:Action) {
  return o.task.kind==='xhs_comment_dm' && action==='follow'
}
export function followSlots(o:Order,rows:Operation[]) {
  const used=new Set(rows.filter(r=>r.intent.action==='follow' && (r.status==='confirmed'||openOperation(r))).map(r=>r.intent.target))
  return Math.max(0,o.task.limit-(o.carried?.followed||0)-used.size)
}
export function unfinishedInvitations(rows:Operation[]) {
  return rows.filter(r=>!r.legacyRecord && (isMutual(r.kind)||r.kind==='xhs_comment_dm') && r.intent.action==='follow' && r.status==='confirmed' &&
    !rows.some(x=>x.linked===r.id && x.status!=='notSubmitted'))
}
export function skipInvitation(s:State,o:Order,id:string,reason:string,now:number) {
  const a=o.attempts.at(-1)!
  const parent=unfinishedInvitations((s.operations||[]).filter(r=>r.orderId===o.id)).find(r=>r.id===id)
  requireFact(parent && a.manual?.agent,'本单没有待处置的首信')
  const operationId=crypto.randomUUID()
  const op:Operation={...parent,id:operationId,at:now,primary:false,keys:[],linked:parent.id,
    agent:a.manual.agent,attemptId:a.id,deviceId:a.deviceId,status:'skipped',metric:'sent',evidence:[],
    intent:{...parent.intent,operationId,action:'message',reason}}
  s.operations!.push(op)
  const row=s.mutualRecords?.find(r=>r.id===parent.id)
  if(row) Object.assign(row,{message:'skipped',messageDetail:reason,messageAt:now})
  recalculate(s,o)
}
export function recalculate(s:State,o:Order) {
  if (isUnfollow(o.task.kind)) return summarizeUnfollows(s,o)
  const rows=(s.operations||[]).filter(r=>r.orderId===o.id)
  const carried=o.carried??={}
  for(const k of ['sent','followed','posted','companies','followUps']) {
    o.stats[k]=(carried[k]||0)+rows.filter(r=>r.metric===k && r.status==='confirmed').length
  }
  if(o.task.kind==='xhs_comment_dm') o.stats.followSlots=followSlots(o,rows)
  if(isCommentTask(o.task.kind)||isMutual(o.task.kind)) {
    o.stats.notSubmitted=rows.filter(r=>r.status==='notSubmitted').length
    o.stats.unknownMessages=rows.filter(r=>r.intent.action==='message' && openOperation(r)).length
    o.stats.failedFollows=rows.filter(r=>r.intent.action==='follow' && r.status==='failed').length
    if(isMutual(o.task.kind)) o.stats.skippedFollows=rows.filter(r=>r.intent.action==='follow' && r.status==='skipped').length
    o.stats.pendingFollows=rows.filter(r=>r.intent.action==='follow' && openOperation(r)).length
  }
  o.stats.pendingQuota=rows.filter(r=>r.primary && openOperation(r)).length
  o.stats.uncertain=Number(rows.some(blocksOrder) ||
    // 支持只读补证的评论单中，已知对象的未决只占额度。即使占满也要允许在原窗口续领只读补证。
    (!isMutual(o.task.kind) && !isDyCommentTask(o.task.kind) && !xhsCommentReview(o) && o.stats.pendingQuota>0 && o.stats.pendingQuota>=orderGoal(o).remaining))
  o.stats.unresolved=rows.filter(openOperation).length
  o.stats.skippedMessages=rows.filter(r=>r.intent.action==='message'&&businessOutcome(r)==='skipped').length
  o.stats.failedMessages=rows.filter(r=>r.intent.action==='message'&&businessOutcome(r)==='failed').length
  o.stats.invitations=unfinishedInvitations(rows).length
  for(const a of o.attempts) if(a.manual) {
    a.accepted=rows.filter(r=>r.attemptId===a.id && r.primary && r.status==='confirmed').length
  }
  const current=o.attempts.at(-1)?.manual
  if(current) current.total=orderGoal(o).completed
}
