import { z } from 'zod'
import type { Order, State } from './model.ts'
import { province, saveTender, tenderSchema } from './tender-save.ts'
import { duplicateTender, tradeSite } from './tenders.ts'

export const tenderFilters = z.strictObject({
  sector: z.enum(['01', '02']).default('02'),
  stage: z.enum(['notice', 'award', 'all']).default('all'),
  province: province.default(''),
  industry: z.string().trim().max(60).default(''),
  keywords: z.array(z.string().trim().min(1).max(120)).max(8).default([]).transform(words => [...new Set(words)]),
  period: z.enum(['02', '03', '04', '05']).default('03'),
  pages: z.int().min(1).max(3).default(1),
}).refine(q => q.keywords.length || q.industry, '至少填写一个关键词或行业')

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

// 每条公告的全部标包一次提交。以中台冻结的公告和项目为准，已人工处理的记录不覆盖。
export function acceptTender(s: State, o: Order, packet: z.infer<typeof tenderReceipt>, now: number) {
  const notice = o.tenderNotices?.find(n => n.url === packet.url)
  if (!notice || o.tenderProcessed?.includes(packet.url)) throw Error('公告不在本次待研判范围')
  for (const row of packet.leads) {
    if (row.url !== notice.url || row.kind !== notice.kind || row.title !== notice.title ||
      row.published !== notice.published || row.region !== notice.region) throw Error('公告与任务不匹配')
    if (s.tenders?.some(t => t.projectId === o.project.id && duplicateTender(t, row))) {
      o.stats.duplicates = (o.stats.duplicates || 0) + 1
      continue
    }
    saveTender(s, { op: 'tender', projectId: o.project.id, tender: row }, now)
    s.tenders![0].orderId = o.id
    o.stats.leads = (o.stats.leads || 0) + 1
  }
  if (!packet.leads.length) o.stats.filtered = (o.stats.filtered || 0) + 1
  o.tenderProcessed = [...(o.tenderProcessed || []), packet.url]
  o.stats.read = o.tenderProcessed.length
}
