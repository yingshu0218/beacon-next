import { z } from 'zod'
import { isLegacyDm, isDyCommentTask, replyPool, type Order } from './model.ts'

// 只接收一次已核实的回复。项目、账号、执行批次、话术正文和记录来源均由中台补齐。
const ref = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/)
// 小红书私信消息 ID 由双方用户 ID 与消息序号组成，页面返回时带点分隔。
const messageRef = z.string().regex(/^[a-zA-Z0-9_.:-]{1,256}$/)
export const contactReceipt = z.strictObject({
  noteId: z.string().regex(/^[a-f0-9]{24}$/),
  noteTitle: z.string().max(500),
  // 仅保存页面读到的文字。旧回执没有正文，不能用标题或原评论代填。
  noteText: z.string().max(32768).optional(),
  noteTextTruncated: z.literal(true).optional(),
  keyword: z.string().max(120),
  userId: ref,
  nickname: z.string().min(1).max(200),
  commentId: ref,
  parentCommentId: ref.optional(),
  parentText:z.string().max(1500).optional(),
  dateText:z.string().max(100).optional(),
  path:z.string().regex(/^\/(video|note)\/\d{1,22}$/).optional(),
  tags:z.array(z.string().trim().min(1).max(32)).max(12).optional(),
  commentText: z.string().min(1).max(4000),
  template: z.int().min(1).max(100).optional(),
  replyText: z.string().trim().min(1).max(300).optional(),
  replyId: messageRef,
  confirmedAt: z.int().positive().max(253402271999999),
})
export const dyWorkId = /^\d{1,22}$/
export const dyContactReceipt = contactReceipt.extend({ noteId: z.string().regex(dyWorkId) })
export type ContactReceipt = z.infer<typeof contactReceipt>
export type Contact = ContactReceipt & {
  reason?:string
  corrected?: boolean
  /** 人工核对的后续结果。与外发证据、去重和执行额度完全分开。 */
  followUp?: {replied:boolean; handled:boolean; converted:boolean; updatedAt:number}
  id: string
  ordinal: number
  projectId: string
  taskId: string
  orderId: string
  attemptId: string
  platform: '小红书' | '抖音'
  account: string
  replyText: string
  receivedAt: number
  source: 'receipt' | 'report'
  /** AI 评论回复进入评论；评论区私信进入私信。旧回执缺省视为评论回复。 */
  channel?: 'comment' | 'dm'
}

type ContactSource = Pick<Order,'id'> & {
  project: Pick<Order['project'],'id'|'dyReplies'|'xhsReplies'>
  task: Pick<Order['task'],'id'|'kind'>
  account: Pick<Order['account'],'account'>
}
export function contactFor(order: ContactSource, attemptId: string, ordinal: number, receipt: ContactReceipt, receivedAt: number,
  source: Contact['source'] = 'receipt'): Contact {
  if ((receipt.template === undefined) === (receipt.replyText === undefined))
    throw Error('联系记录必须且只能包含话术编号或 AI 生成回复之一')
  const replyText = receipt.replyText ?? replyPool(order.project, order.task.kind)[receipt.template! - 1]
  if (!replyText || receipt.userId === order.account.account || receipt.commentId === receipt.replyId)
    throw Error('联系记录的目标或话术与执行单不符')
  return {
    ...receipt, id: order.id + '-' + ordinal, ordinal, projectId: order.project.id, taskId: order.task.id,
    orderId: order.id, attemptId, platform: isDyCommentTask(order.task.kind) ? '抖音' : '小红书',
    account: order.account.account, replyText, receivedAt, source,
    channel: isLegacyDm(order.task.kind) ? 'dm' : 'comment',
  }
}

// 只补录升级前完整的单次 DSH 终稿。正文必须与有序的逐条核验日志及话术快照相符，缺失或有歧义则整单跳过。
export function legacyContacts(order: Order): Contact[] {
  const a = order.attempts[0]
  const count = order.stats.sent
  if (order.task.kind !== 'xhs_leads' || !order.write || order.status !== 'done' || order.stats.uncertain ||
    !count || count > order.task.limit || order.attempts.length !== 1 || a?.manual?.phase !== 'done' ||
    a.logs.at(-1)?.message !== order.message || a.logs.at(-1)?.phase !== 'done') return []
  const lines = order.message.split(/\r?\n/).filter(line => /^\d+\.\s*笔记/.test(line))
  if (lines.length !== count) return []
  const confirmations = a.logs.filter(log => log.step === 4 && log.phase === 'running' && /^已确认留言 \d+ \/ \d+ 条$/.test(log.message))
  const templates = a.logs.filter(log => log.step === 3 && log.phase === 'running' && /^已选话术 \d+，核对回复对象和发送回执$/.test(log.message))
  if (confirmations.length !== count || templates.length !== count) return []
  const records: Contact[] = []
  let cursor = 0, keyword = ''
  for (const [i, line] of lines.entries()) {
    const parsed = /^(\d+)\. 笔记 (\w{24})《([^》]*)》｜目标评论 ([\w-]+)（用户 ([\w-]+) \/ (.*?)，原文：(.*?)）\s*｜话术 (\d+)「([^」]*)」｜新增回复 ID ([\w-]+)｜回读已确认发表于 ([\dT:Z.+-]+)。$/u.exec(line)
    if (!parsed) return []
    const [, index, noteId, noteTitle, commentId, userId, nickname, commentText, number, replyText, replyId, time] = parsed
    const template = Number(number)
    const confirmation = confirmations[i]
    let matched = false
    while (cursor < a.logs.length && a.logs[cursor] !== confirmation) {
      const log = a.logs[cursor++]
      if (log === templates[i]) matched = true
      const search = log.step === 1 && /^搜索「(.{1,120})」$/.exec(log.message)
      if (search) keyword = search[1]
    }
    const receipt = contactReceipt.safeParse({ noteId, noteTitle, commentId, userId, nickname, commentText,
      template, replyId, keyword, confirmedAt: Date.parse(time) })
    if (!matched || !receipt.success || Number(index) !== i + 1 || userId === order.account.account || commentId === replyId ||
        order.project.xhsReplies?.[template - 1] !== replyText ||
        !templates[i].message.startsWith('已选话术 ' + template + '，') ||
        confirmation.message !== '已确认留言 ' + (i + 1) + ' / ' + order.task.limit + ' 条' ||
        Math.abs(receipt.data.confirmedAt - confirmation.at) > 300_000 ||
        records.some(c => c.replyId === replyId || c.commentId === commentId ||
          (c.noteId === noteId && c.userId === userId))) return []
    records.push(contactFor(order, a.id, i + 1, receipt.data, confirmation.at, 'report'))
  }
  return records
}
