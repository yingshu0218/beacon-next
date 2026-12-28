import { z } from 'zod'
import type { Order, State } from './model.ts'
import { province, tenderFacts, tenderProject, tenderSchema } from './tender-save.ts'
import { allTenderKinds, duplicateTender, isOtherNotice, noticeKind, sourceKey, tenderGaps, tenderLookupKeys, tradeSite,
  type TenderDraft, type TenderKind, type TenderLead, type TenderReport } from './tenders.ts'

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
  maxReports: z.int().min(1).max(500).optional(),
  stage: tenderFilters.shape.stage, province: tenderFilters.shape.province, industry: tenderFilters.shape.industry,
  // stages 存在即使用多阶段表单。旧任务的 stage=all 始终只表示采购和正式结果。
  stages: z.array(z.enum(allTenderKinds)).min(1).max(allTenderKinds.length).transform(values => [...new Set(values)]).optional(),
  extraFields: z.array(z.string().trim().min(1).max(40)).max(20).transform(values => [...new Set(values)]).optional(),
  sector: z.enum(['', '01', '02']).default(''),
  period: z.enum(['', '02', '03', '04', '05']).default(''),
  keywords: z.array(z.string().trim().min(1).max(120)).max(200).default([]).transform(words => [...new Set(words)]),
  requirements: z.string().trim().max(1600).default(''),
  pages: z.unknown().optional(), // 兼容旧表单，保存和下发时去掉检索页数。
}).refine(q => q.keywords.length || q.industry || q.requirements, '请填写行业、关键词或收集需求')
  .refine(q => !q.extraFields?.length || q.stages, '请为补充字段选择收集阶段')
  .refine(q => !q.stages || q.stage === 'all', '多阶段任务只需指定 stages')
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
  kind: tenderSchema.shape.kind.default('other'),
  // 公开资料里的日期可能只有月份，保留原值，线索库只使用可确定的日期。
  published: z.string().trim().max(80).default(''), deadline: z.string().trim().max(80).default(''),
}))
export type AgentTenders = z.infer<typeof agentTenders>

export function reportedSources(previous: string[], rows: AgentTenders, stage: unknown, requireParties: boolean,
  stages?: TenderKind[]) {
  const keys = new Set(previous)
  for (const row of rows) {
    if (!stages) {
      if (!['notice', 'award'].includes(row.kind) || (stage !== 'all' && stage !== row.kind)) throw Error('公告阶段与本单不符')
      if (!row.url) throw Error('缺少公告原文链接')
      if (isOtherNotice(row.title) || !['other', row.kind, ...(row.kind === 'notice' ? ['subcontract'] : [])].includes(noticeKind(row.title)))
        throw Error('请核对公告类型，排除候选人公示、更正和终止公告')
      if (requireParties && !row.buyer) throw Error('请填写采购方 buyer')
      if (requireParties && row.kind === 'award' && !row.supplier) throw Error('请填写正式中标或成交方 supplier')
      tenderSchema.shape.published.parse(row.published)
      tenderSchema.shape.deadline.parse(row.deadline)
    }
    keys.add(row.url ? sourceKey(row.url) : JSON.stringify([row.kind, row.title, row.code, row.source, row.published]))
  }
  return [...keys]
}

// 一批只索引一次已有线索。后续标包也能匹配刚刚收录的行。
type CollectionRun = Pick<Order, 'id'|'stats'|'tenderProcessed'> & {
  task: Pick<Order['task'],'id'|'name'|'params'|'limit'>
  project: Pick<Order['project'],'id'>
  attempts: {id:string}[]
}
function tenderBatch(s: State, o: CollectionRun, now: number) {
  const projectId = tenderProject(s, o.project.id).id
  const index = new Map<string, TenderLead[]>()
  const added: TenderLead[] = []
  function remember(lead: TenderLead) {
    for (const key of tenderLookupKeys(lead)) {
      if (!index.has(key)) index.set(key, [])
      index.get(key)!.push(lead)
    }
  }
  for (const lead of s.tenders || []) if (lead.projectId === projectId) remember(lead)
  return {
    insert(row: TenderDraft) {
      for (const key of tenderLookupKeys(row)) {
        const existing = index.get(key)?.find(lead => duplicateTender(lead, row))
        if (existing) {
          o.stats.duplicates = (o.stats.duplicates || 0) + 1
          return { lead: existing, duplicate: true }
        }
      }
      const lead: TenderLead = { ...tenderFacts(row), id: crypto.randomUUID(), version: 1, updated: now,
        found: now, projectId, orderId: o.id }
      remember(lead)
      added.push(lead)
      o.stats.leads = (o.stats.leads || 0) + 1
      return { lead, duplicate: false }
    },
    commit() {
      if (added.length) s.tenders = [...added.reverse(), ...s.tenders || []]
    },
  }
}

export function acceptAgentTenders(s: State, o: CollectionRun, rows: AgentTenders, now: number, seq: number) {
  const cap = o.task.params.maxReports
  if (typeof cap === 'number' && (o.stats.leads || 0) + (o.stats.duplicates || 0) + rows.length > cap)
    throw Error('本单累计公告明细超过上限，请核对已回报条数')
  const stages = o.task.params.stages as TenderKind[] | undefined
  const sources = reportedSources(o.tenderProcessed || [], rows, o.task.params.stage, o.task.limit === 0, stages)
  const reports: TenderReport[] = []
  const batch = rows.length ? tenderBatch(s, o, now) : undefined
  for (const [index, data] of rows.entries()) {
    const row: TenderDraft = { ...data, status: 'new' }
    const issues: string[] = []
    if (stages) {
      const inferred = noticeKind(data.title)
      if (row.kind === 'other' && inferred !== 'award') row.kind = inferred
      if (inferred !== 'other' && inferred !== row.kind &&
        (row.kind === 'award' || ['candidate', 'failed', 'change'].includes(inferred))) {
        row.kind = inferred
        issues.push('标题与回报类型不符，已按标题归类')
      }
      if (!stages.includes(row.kind)) issues.push('不在指定阶段内')
      const fields = o.task.params.extraFields as string[] | undefined
      if (row.extras?.some(f => !fields?.includes(f.name))) issues.push('含模板外的补充字段')
      if (row.kind !== 'award' && row.supplier) {
        if (row.kind === 'candidate') row.candidates ||= row.supplier
        row.supplier = ''
        issues.push('非正式结果，未认定中标方')
      }
      if (!tenderSchema.shape.published.safeParse(row.published).success) {
        row.published = ''
        issues.push('发布日期格式待核实')
      }
      if (!tenderSchema.shape.deadline.safeParse(row.deadline).success) {
        row.deadline = ''
        issues.push('截止时间格式待核实')
      }
      const gaps = tenderGaps(row)
      if (gaps.length) issues.push('待补充' + gaps.join('、'))
    }
    const { lead, duplicate } = batch!.insert(row)
    lead.reportCount = (lead.reportCount || 0) + 1
    lead.sourceTasks = [...new Set([...(lead.sourceTasks || []), o.task.id])]
    reports.push({ projectId: o.project.id, taskId: o.task.id, taskName: o.task.name, orderId: o.id,
      attemptId: o.attempts.at(-1)!.id, seq, row: index + 1, at: now, leadId: lead.id, duplicate, issues, data })
    if (issues.length) o.stats.incomplete = (o.stats.incomplete || 0) + 1
  }
  batch?.commit()
  o.tenderProcessed = sources
  o.stats.read = sources.length
  o.stats.leads ??= 0
  return reports
}

// 每条公告的全部标包一次提交。以中台冻结的公告和项目为准，已人工处理的记录不覆盖。
export function acceptTender(s: State, o: Order, packet: z.infer<typeof tenderReceipt>, now: number,seq=0) {
  const notice = o.tenderNotices?.find(n => n.url === packet.url)
  if (!notice || o.tenderProcessed?.includes(packet.url)) throw Error('公告不在本次待研判范围')
  const batch = packet.leads.length ? tenderBatch(s, o, now) : undefined
  const reports:TenderReport[]=[]
  for (const [index,row] of packet.leads.entries()) {
    if (row.url !== notice.url || row.kind !== notice.kind || row.title !== notice.title ||
      row.published !== notice.published || row.region !== notice.region) throw Error('公告与任务不匹配')
    if (row.kind === 'award' && noticeKind(row.title) === 'candidate') throw Error('候选人公示不能作为中标结果')
    if(row.kind!=='award' && row.supplier) throw Error('采购公告不能认定中标方')
    const {lead,duplicate}=batch!.insert(row)
    const {status,...data}=row
    reports.push({projectId:o.project.id,taskId:o.task.id,taskName:o.task.name,orderId:o.id,
      attemptId:o.attempts.at(-1)!.id,seq,row:index+1,at:now,leadId:lead.id,duplicate,issues:tenderGaps(row),data})
  }
  batch?.commit()
  if (!packet.leads.length) o.stats.filtered = (o.stats.filtered || 0) + 1
  o.tenderProcessed = [...(o.tenderProcessed || []), packet.url]
  o.stats.read = o.tenderProcessed.length
  return reports
}
