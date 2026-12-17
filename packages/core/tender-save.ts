import { z } from 'zod'
import { duplicateTender, followStates, noticeKind, provinces, safeTenderLink, tenderKinds, type TenderDraft } from './tenders.ts'
import type { State } from './model.ts'

export const province = z.string().refine(p => !p || Object.hasOwn(provinces, p), '请选择有效的省份')
export function tenderProject(s: State, id: string) {
  const p = s.projects.find(p => p.id === id)
  if (p?.purpose !== 'tender') throw Error('请先选择招投标线索项目')
  return p
}

const line = z.string().trim().max(240).default('')
const note = z.string().trim().max(1600).default('')
const link = z.string().trim().max(2000).refine(safeTenderLink, '请填写完整的公开网页链接')
export const tenderSchema = z.strictObject({
  kind: z.enum(Object.keys(tenderKinds) as [keyof typeof tenderKinds]),
  title: z.string().trim().min(1, '请填写公告标题').max(400),
  url: z.union([z.literal(''), link]).default(''), code: line, lot: line, buyer: line, supplier: line, region: line, amount: line,
  published: z.union([z.literal(''), z.iso.date()]).default(''),
  deadline: z.union([z.literal(''), z.iso.datetime({ local: true, precision: -1 }).refine(v => v.length === 16)]).default(''),
  scope: note, qualification: note, channel: line, opportunity: note, nextStep: note,
  buyerInfo: note.optional(), supplierInfo: note.optional(), references: z.array(link).max(6).optional(),
  evidence: z.union([z.literal(''), link]).default(''),
  status: z.enum(Object.keys(followStates) as [keyof typeof followStates]).default('new'),
})
const command = z.strictObject({
  op: z.literal('tender'), projectId: z.string().min(1), id: z.string().default(''),
  version: z.int().positive().optional(), tender: tenderSchema,
})

export function saveTender(s: State, input: unknown, now: number) {
  const { projectId, id, version, tender } = command.parse(input)
  tenderProject(s, projectId)
  const rows = s.tenders ?? []
  const current = rows.find(r => r.id === id && r.projectId === projectId)
  if (id && (!current || current.version !== version)) throw Error('线索已变更，请重新打开后核对')
  if (!id && version) throw Error('更新线索需要原记录编号')
  if (tender.kind === 'award' && noticeKind(tender.title) === 'candidate')
    throw Error('候选人公示不能作为中标结果，请另存正式结果公告')
  if (rows.some(r => r.projectId === projectId && r.id !== id && duplicateTender(r, tender)))
    throw Error('这个标包的公告已收录，请打开原线索补充，或填写不同标包')
  // 采购截止时间和正式中标方只适用于各自阶段。
  const draft: TenderDraft = { ...tender, supplier: tender.kind === 'award' ? tender.supplier : '',
    deadline: tender.kind === 'notice' ? tender.deadline : '' }
  const saved = { ...draft, ...(current?.orderId && { orderId: current.orderId }), id: id || crypto.randomUUID(),
    version: (current?.version ?? 0) + 1, projectId, found: current?.found ?? current?.updated ?? now, updated: now }
  s.tenders = [saved, ...rows.filter(r => r.id !== id)]
}
