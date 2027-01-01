import { z } from 'zod'
import { dayKey } from './daily-goals.ts'
import type { Order, State } from './model.ts'

export const isMutual = (kind: string) => kind === 'xhs_mutual' || kind === 'dy_mutual'
// 仅协议二的双平台互关开放 Hermes 自动接续。存量 DSH 任务保留原范围。
export const mutualAgent = (agent?:string) => agent==='DSH'||agent==='Hermes'
// 旧单没有连续计数时，只采信当前运行轮次自己提交并验收的原始成果。绝不追溯重启已结算的轮次。
export function hasCurrentRecoveryResult(s:State,o:Order,now:number) {
  const a=o.attempts.at(-1)
  return o.recoveryStreak===undefined && !!o.recoveries && isMutual(o.task.kind) && o.status==='running' &&
    !o.control && !o.hold && now>=o.start && now<o.deadline && a?.status==='running' && mutualAgent(a.manual?.agent) &&
    s.operations?.some(r=>r.orderId===o.id && r.attemptId===a.id && r.agent===a.manual?.agent && r.deviceId===a.deviceId &&
      r.account===o.account.account && r.kind===o.task.kind && (r.intent.action==='message'||r.intent.action==='follow') &&
      r.status==='confirmed' && r.at>=a.start && r.evidence.some(e=>e.orderId===o.id && e.attemptId===a.id &&
        e.operationId===r.id && e.deviceId===a.deviceId && e.agent===r.agent && e.recorded>=r.at && e.recorded<=now &&
        e.accepted==='confirmed' && !e.correction))
}
export const canRecoverSession = (o:Order,agent?:string) =>
  agent==='DSH'||(agent==='Hermes' && o.protocol===2 && isMutual(o.task.kind))
export const followRollbackLimit=3
export const mutualRiskRule='关注回退或结果不明不能推断账号受限，不补点、不发信。2.0.48 起由中台按本单关注操作计数，连续 '+followRollbackLimit+' 次回退（含复核后原页已关注而独立页仍未关注）只结束当前账号本单。新关注确认后连续次数清零。收到 followRollbacks.ended 时原样报告 message 和次数，禁止续领。未达到时按 allowed 继续，不自行上报 platform 或据此结束。平台限制由 EGO 根据可见提示上报。'
// 工具与中台共用。人工停止、接管、登录与身份等独立保护不受关注结果影响。
export function inferredMutualStop(message:string) {
  return /followReverted|followUnverified|复核仍未关注|关注[^，。；\n]{0,14}(回退|不明|无效|不成功|未生效|未确认|受限|限制|频繁)|关注(?:操作|结果|回读|复核|验证|点击|连续|多次|一直|均|仍|都|已|了|\s|\d+次){0,6}(失败|异常)|掉关|账号.{0,10}(限制|受限|被封|风控)|限频|rate.?limit|restrictedSelf/i.test(message)
}
export const greetingLimit=10
export const greetingDay=dayKey
export function xhsMessageId(id:string,account:string,target:string) {
  const [a,b,key,...rest]=id.split('.')
  return !!key && !/^(?:-|0+$|\d{13}-)/.test(key) && !/\s/.test(key) && !rest.length && account!==target && ((a===account && b===target)||(b===account && a===target))
}
// 按原操作日统计，不因补证、换项目、换设备或清理执行单重置。仅执行组件在发送时核实的互关关系可豁免。
export function greetingBudget(s:State,o:Order,now:number) {
  if(!['xhs_mutual','xhs_comment_dm'].includes(o.task.kind) || !o.write) return
  return greetingBudgetForAccount(s,o.account.account,now)
}
export function greetingBudgetForAccount(s:State,account:string,now:number) {
  const day=greetingDay(now)
  const used=new Set<string>(),held=new Set<string>(),pending=new Set<string>()
  for(const r of s.operations??[]) {
    if(!['xhs_mutual','xhs_comment_dm'].includes(r.kind) || r.account!==account || r.intent.action!=='message' || greetingDay(r.at)!==day)continue
    if(r.evidence[0]?.peerFollows===true)continue
    if(r.status==='confirmed') used.add(r.intent.target)
    else if(r.status==='pending') pending.add(r.intent.target)
    // 目标跳过不占任务额度，但可能已经送达的首信仍计入账号当天的安全上限。
    else if(r.status==='unknown'||r.status==='submitted'||r.status==='skipped' &&
      r.evidence[0]?.result==='unknown') held.add(r.intent.target)
  }
  const platform=s.xhsGreetingStops?.[account]===day
  const occupied=new Set([...used,...held])
  // 未决和在途只占用席位，仍可只读核实。仅平台明确提示或已确认人数达标才结束。
  const reached=platform || used.size>=greetingLimit
  const remaining=reached?0:Math.max(0,greetingLimit-new Set([...occupied,...pending]).size)
  return {day,limit:greetingLimit,confirmed:used.size,held:held.size,pending:pending.size,remaining,reached,platform}
}
export const greetingStop='小红书当日未关注本账号的打招呼人数已达 10 人或额度已被未决私信占用，停止关注和私信'
// 旧任务显式授权少于现行目标时，不得静默扩大范围。保存、迁移和下发使用相同检查。
export function mutualParams(params: Record<string,unknown>, limit:number) {
  const {followLimit,messageLimit,perNoteLimit: _unused,...current}=params
  for (const cap of [followLimit,messageLimit]) {
    if (cap!==undefined && (!Number.isSafeInteger(Number(cap)) || Number(cap)<limit))
      throw Error('原关注或私信授权无效或低于任务指标，须先核对限额')
  }
  return current
}

export const mutualReceipt = z.strictObject({
  userId: z.string().regex(/^[a-zA-Z0-9_-]{1,200}$/),
  nickname: z.string().max(200),
  profile: z.string().max(1000).optional(),
  region: z.string().max(100).optional(),
  source: z.enum(['用户搜索', '指定名单', '作品作者', '作品评论']),
  keyword: z.string().max(120),
  noteId: z.string().max(128).optional(),
  reason: z.string().max(400),
  action: z.enum(['follow', 'message']),
  result: z.enum(['pending', 'confirmed', 'failed', 'unknown', 'skipped', 'requested']),
  detail: z.string().max(240),
  text: z.string().max(300).optional(),
  messageId: z.string().max(256).optional(),
  at: z.int().positive(),
})
export type MutualReceipt = z.infer<typeof mutualReceipt>
export type MutualRecord = Omit<MutualReceipt, 'action' | 'result' | 'detail'> & {
  id: string; projectId: string; taskId: string; taskName: string; orderId: string; attemptId: string
  account: string; platform: string
  follow: MutualReceipt['result']; followDetail: string; followAt: number
  message?: MutualReceipt['result']; messageDetail?: string; messageAt?: number
  privacySkip?:boolean
  reciprocal?: 'pending' | 'yes' | 'no' | 'lost' | 'unknown' | 'invalid'
  firstReciprocalAt?: number; checkedAt?: number
}

export function mutualHistory(s: State, o: Order) {
  const follow = new Set<string>(), message = new Set<string>()
  for (const c of s.contacts)
    if (c.platform === o.account.platform && c.account === o.account.account && c.channel === 'dm') {
      message.add(c.userId)
      if (c.platform === '小红书' && s.orders.some(t => t.id === c.orderId && t.task.kind === 'xhs_mutual')) follow.add(c.userId)
    }
  for (const r of s.mutualRecords ?? []) {
    if (r.platform !== o.account.platform || r.account !== o.account.account) continue
    follow.add(r.userId)
    if (r.privacySkip || r.message && ['confirmed','unknown','pending','failed'].includes(r.message)) message.add(r.userId)
  }
  return { follow: [...follow], message: [...message], receipts:s.legacyMutualReceipts?.[o.account.platform+'|'+o.account.account] }
}

export function acceptMutual(s: State, o: Order, attempt: string, r: MutualReceipt, stats: Record<string, number>) {
  if (!o.write || !isMutual(o.task.kind) || r.userId === o.account.account) throw Error('互关回执与任务不符')
  if (r.result === 'requested' && (o.task.kind !== 'dy_mutual' || r.action !== 'follow' || stats.uncertain !== 0))
    throw Error('仅抖音互关可回传已核实的关注申请')
  const rows = s.mutualRecords ??= []
  const id = attempt + '-' + r.userId
  const row = rows.find(x => x.id === id)
  const { action, result, detail, at, ...profile } = r
  const inc = Number(result === 'confirmed')
  if (action === 'follow') {
    if (stats.followed !== (o.stats.followed || 0) + inc || stats.followed > o.task.limit ||
      result === 'skipped' || (result === 'pending' ? row : row?.follow !== 'pending')) throw Error('关注回执顺序或数量不符')
    if (!row) {
      rows.unshift({ ...profile, id, projectId: o.project.id, taskId: o.task.id, taskName: o.task.name,
        orderId: o.id, attemptId: attempt, account: o.account.account, platform: o.account.platform,
        follow: result, followDetail: detail, followAt: at, at, reciprocal: 'pending' })
    } else Object.assign(row, { follow: result, followAt: at, followDetail: detail })
  } else {
    if (!row || row.follow !== 'confirmed' || stats.sent !== (o.stats.sent || 0) + inc ||
        (result === 'pending' || result === 'skipped' ? !!row.message : row.message !== 'pending'))
      throw Error('私信回执顺序或数量不符')
    Object.assign(row, { message: result, messageDetail: detail, messageAt: at, text: r.text, messageId: r.messageId })
  }
}
