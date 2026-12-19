import { z } from 'zod'
import type { Order, State } from './model.ts'
import { province, saveTender, tenderSchema } from './tender-save.ts'
import { duplicateTender, isOtherNotice, noticeKind, sourceKey, tradeSite, type TenderDraft } from './tenders.ts'

export const tenderFilters = z.strictObject({
  sector: z.enum(['01', '02']).default('02'),
  stage: z.enum(['notice', 'award', 'all']).default('all'),
  province: province.default(''),
  industry: z.string().trim().max(60).default(''),
  keywords: z.array(z.string().trim().min(1).max(120)).max(8).default([]).transform(words => [...new Set(words)]),
  period: z.enum(['02', '03', '04', '05']).default('03'),
  pages: z.int().min(1).max(3).default(1),
}).refine(q => q.keywords.length || q.industry, '至少填写一个关键词或行业')

export const collectionBrief = z.strictObject({
  stage: tenderFilters.shape.stage, province: tenderFilters.shape.province, industry: tenderFilters.shape.industry,
  sector: z.enum(['', '01', '02']).default(''),
  period: z.enum(['', '02', '03', '04', '05']).default(''),
  keywords: z.array(z.string().trim().min(1).max(120)).max(200).default([]).transform(words => [...new Set(words)]),
  requirements: z.string().trim().max(1600).default(''),
  pages: z.unknown().optional(), // 兼容旧表单，保存和下发时去掉检索页数。
}).refine(q => q.keywords.length || q.industry || q.requirements, '请填写行业、关键词或收集需求')
  .transform(({ pages, ...brief }) => brief)

export const tenderAccess = z.strictObject({
  model: z.string().min(1).max(200), projects: z.array(z.string().min(1).max(120)).min(1).max(100),
})

export function noticePath(url: string) {
  const path = url.startsWith(tradeSite) ? url.slice(tradeSite.length) : url
  return /^\/information\/deal\/html\/[ab]\/\d{6}\/(?:01|02)\d{2}\/\d{8}\/[\w-]{1,100}\.html$/.test(path) ? path : ''
}

const official = z.string().refine(u => u.startsWith(tradeSite) && !!noticePath(u))
export const tenderReceipt = z.strictObject({
  url: official,
  leads: z.array(tenderSchema.extend({
    url: official, kind: z.enum(['notice', 'award']), status: z.literal('new'),
    evidence: z.union([z.literal(''), official]), references: z.array(official).max(6).optional(),
  })).max(20),
})

// 外部 Agent 自行找公告。项目、执行单、版本和跟进状态由中台决定。
export const agentTenders = z.array(tenderSchema.omit({ status: true }).extend({
  kind: z.enum(['notice', 'award']),
  url: tenderSchema.shape.url.unwrap().refine(Boolean, '缺少公告原文链接'),
}).refine(row => !isOtherNotice(row.title) && ['other', row.kind].includes(noticeKind(row.title)),
  '请核对公告类型，排除候选人公示、更正和终止公告'))
export type AgentTenders = z.infer<typeof agentTenders>

export function reportedSources(previous: string[], rows: AgentTenders, stage: unknown, requireParties: boolean) {
  const keys = new Set(previous)
  for (const row of rows) {
    if (stage !== 'all' && stage !== row.kind) throw Error('公告阶段与本单不符')
    if (requireParties && !row.buyer) throw Error('请填写采购方 buyer')
    if (requireParties && row.kind === 'award' && !row.supplier) throw Error('请填写正式中标或成交方 supplier')
    keys.add(sourceKey(row.url))
  }
  return [...keys]
}

function insertLead(s: State, o: Order, row: TenderDraft, now: number) {
  if (s.tenders?.some(t => t.projectId === o.project.id && duplicateTender(t, row))) {
    o.stats.duplicates = (o.stats.duplicates || 0) + 1
    return
  }
  saveTender(s, { op: 'tender', projectId: o.project.id, tender: row }, now)
  s.tenders![0].orderId = o.id
  o.stats.leads = (o.stats.leads || 0) + 1
}

export function acceptAgentTenders(s: State, o: Order, rows: AgentTenders, now: number) {
  // 旧单可能已有按原字段格式保存的离线回执。
  const sources = reportedSources(o.tenderProcessed || [], rows, o.task.params.stage, o.task.limit === 0)
  for (const row of rows) insertLead(s, o, { ...row, status: 'new' }, now)
  o.tenderProcessed = sources
  o.stats.read = sources.length
  o.stats.leads ??= 0
}

// 每条公告的全部标包一次提交。以中台冻结的公告和项目为准，已人工处理的记录不覆盖。
export function acceptTender(s: State, o: Order, packet: z.infer<typeof tenderReceipt>, now: number) {
  const notice = o.tenderNotices?.find(n => n.url === packet.url)
  if (!notice || o.tenderProcessed?.includes(packet.url)) throw Error('公告不在本次待研判范围')
  for (const row of packet.leads) {
    if (row.url !== notice.url || row.kind !== notice.kind || row.title !== notice.title ||
      row.published !== notice.published || row.region !== notice.region) throw Error('公告与任务不匹配')
    insertLead(s, o, row, now)
  }
  if (!packet.leads.length) o.stats.filtered = (o.stats.filtered || 0) + 1
  o.tenderProcessed = [...(o.tenderProcessed || []), packet.url]
  o.stats.read = o.tenderProcessed.length
}
