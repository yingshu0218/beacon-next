import { z } from 'zod'
import { safeTenderLink, sourceKey, tenderKinds, type TenderLead } from '../../packages/core/tenders.ts'
import { companyKey, contactParty, type Association, type EngineeringWork, type Evidence, type MiningGraph, type MiningJob,
  type MiningSeed, type Procurement } from '../../packages/core/tender-mining.ts'

const text = z.string().trim().min(1).max(400)
const level = z.enum(['verified', 'cross', 'pending', 'conflict']).default('pending')
const ref = z.int().positive()
const link = z.string().trim().max(2000).refine(safeTenderLink, '需要完整公开来源网址')
const mobile = /(?:^|\D)(?:\+?86[ -]?)?1[3-9]\d[ -]?\d{4}[ -]?\d{4}(?!\d)/
const field = z.string().trim().max(240).default('')
const reportSchema = z.strictObject({
  summary: z.string().trim().min(1).max(4000),
  omitSeedContacts: z.array(ref).max(100).optional(),
  works: z.array(z.strictObject({
    name: text, refs: z.array(ref).min(1).max(100), note: z.string().trim().min(1).max(1600), level,
  })).min(1).max(100),
  findings: z.array(z.strictObject({
    ref, company: field, role: field, related: z.string().trim().max(400).default(''), person: field,
    companyOnly: z.boolean().optional(), publicBusiness: z.boolean().optional(),
    position: z.string().trim().max(80).optional(), address: z.string().trim().max(240).optional(),
    mobile: z.string().trim().regex(/^(?:1[3-9]\d{9})?$/).optional(),
    projectPhones: z.array(z.string().regex(/^1[3-9]\d{9}$/)).max(6).optional(),
    department: field, channel: field, title: text, date: z.union([z.iso.date(), z.literal('')]).optional(),
    links: z.array(link).min(1).max(6), detail: z.string().trim().min(1).max(1600), level,
  })).max(300),
})
export type MiningReport = z.infer<typeof reportSchema>
export type MiningRecord = { job: MiningJob; seeds: MiningSeed[]; report?: MiningReport }

// 仅供本次挖掘使用的公开公告副本。不传客户账号、内部跟进笔记或整个工作区。
export function snapshot(t: TenderLead, ref: number): MiningSeed {
  const { id, version, title, projectName, code, lot, kind, published, url, buyer, supplier, agency, region,
    amount, scope, deadline, candidates, parties, contacts, summary, qualification, expected, extras, source } = t
  return { id, ref, version, title, projectName, code, lot, kind, published, url, buyer, supplier, agency, region, amount,
    scope, deadline, candidates, parties, summary, qualification, expected, extras, source,
    contacts: contacts?.map(c => ({ ...c, channel: c.channel && !mobile.test(c.channel) ? c.channel : '' })) }
}
const valid = (v = '') => /^(?:无|[-—/]+|暂无|不详|未知|未披露|未明确|待核实|见原文|[（(]?(?:原文|公告)?未(?:列|公开|提供|载明|披露).*)$/u.test(v.trim()) ? '' : v.trim()

function participant(row: MiningSeed, company: string) {
  const known = [row.buyer, row.agency, row.supplier, ...row.parties?.map(p => p.name) || [],
    ...row.contacts?.map(c => c.company) || [], ...candidates(row)]
  return known.some(v => v && valid(v) && companyKey(v) === companyKey(company))
}

// 新增参与单位至少要有同一公告、采购编号或完整项目名的线索，不能只因同类业务就挂入本项目。
function supports(row: MiningSeed, f: MiningReport['findings'][number]) {
  if (!f.company || participant(row, f.company)) return true
  if (row.url && f.links.some(u => sourceKey(u) === sourceKey(row.url))) return true
  const proof = companyKey(f.title + ' ' + f.detail)
  return [row.code, row.projectName].some(v => v && valid(v).length >= 6 && proof.includes(companyKey(v)))
}

// 一轮回报必须覆盖且仅覆盖冻结范围。外延项目必须由本条资料中的参与单位串联。
export function checkReport(input: unknown, seeds: MiningSeed[], review = false) {
  const report = reportSchema.parse(input)
  if (report.omitSeedContacts && (!review || report.omitSeedContacts.some(i => !seeds[i-1])))
    throw Error('仅复核时可排除本批次内未核实的原始联系渠道')
  const ids = report.works.flatMap(w => w.refs)
  if (ids.length !== seeds.length || new Set(ids).size !== seeds.length || ids.some(i => !seeds[i-1]))
    throw Error('工程分组需要覆盖本任务全部线索，每个 ref 恰好一次')
  const otherFields = { ...report, findings: report.findings.map(({ mobile: _, projectPhones: __, ...rest }) => rest) }
  if (mobile.test(JSON.stringify(otherFields))) throw Error('仅可在 mobile 填写经核实的公开业务手机')
  for (const w of report.works) {
    if (w.level === 'cross') w.level = 'verified'
    if (w.level === 'verified' && w.refs.some(i => !seeds[i-1].url)) w.level = 'pending'
  }
  for (const f of report.findings) {
    const row = seeds[f.ref-1]
    if (!row) throw Error('证据引用超出任务范围')
    if ((f.channel || f.person || f.department || f.role || f.related || f.position || f.address || f.mobile) && !valid(f.company))
      throw Error('联系渠道、角色和扩展工程必须关联具体单位')
    if (f.projectPhones?.length && (!valid(f.company) || f.person || f.mobile || f.companyOnly || f.related ||
        new Set(f.projectPhones).size !== f.projectPhones.length))
      throw Error('项目共用手机需单列项目参与单位，不得关联到个人、通用渠道或其他工程')
    if ((f.mobile || f.address || f.projectPhones?.length) && (!f.publicBusiness || !['verified','cross'].includes(f.level)))
      throw Error('手机和地址需要核实官方原文并确认是公开业务联系方式')
    if ((f.mobile || f.position) && !valid(f.person)) throw Error('手机和职务须对应具体业务联系人')
    if (f.address && /住宅|家庭住址|户籍|私人地址|居住地|住家/.test(f.address)) throw Error('仅限单位办公或项目部联系地址')
    if (f.companyOnly && (!valid(f.company) || f.related)) throw Error('单位通用渠道不能同时关联其他工程')
    if ((f.related || f.companyOnly) && !participant(row, f.company))
      throw Error('扩展工程和通用渠道须以引用线索中已有的参与单位为依据，ref ' + f.ref)
    const urls = new Map(f.links.map(u => [sourceKey(u), u]))
    f.links = [...urls.values()]
    if (f.level === 'cross' && new Set(f.links.map(u => new URL(u).hostname.replace(/^www\./, ''))).size < 2)
      throw Error('交叉验证应提供来自不同站点的原文')
    if (/中标|成交|中选/.test(f.role) && !/候选/.test(f.role) &&
        (!/中标|成交|中选/.test(f.title) || /候选|废标|终止/.test(f.title) ||
         (!f.related && row.kind !== 'award' && row.url && f.links.every(u => sourceKey(u) === sourceKey(row.url)))))
      throw Error('认定中标单位须有独立的正式中标或成交结果，ref ' + f.ref)
    if (f.channel && /^(?:https?:\/\/|www\.)/i.test(f.channel) && !safeTenderLink(f.channel))
      throw Error('请使用完整的公开业务网址')
  }
  return report
}

// 旧报告的办公地址只认同一条已核实证据中紧随单位名或采购方标识的地址。
function legacyOffice(f: MiningReport['findings'][number]) {
  if (f.publicBusiness !== undefined || !['verified','cross'].includes(f.level) || !f.company) return ''
  const labels = [f.company + '，地址']
  if (/^采购[方人]/.test(f.role)) labels.push('列采购人办公地址', '列采购地址')
  for (const label of labels) {
    const at = f.detail.indexOf(label)
    if (at < 0) continue
    const value = f.detail.slice(at + label.length).match(/^[为：:\s]*([^，,。；;\n]{5,120})[，,](?:对外联系|项目联系人|联系人|电话)/)?.[1]
    if (value && /[省市区县路镇街]/.test(value) && !/住宅|住址|家庭|户籍|居住|私人|待核|不详/.test(value)) return value
  }
  return ''
}

function candidates(t: MiningSeed) {
  if (!t.candidates) return []
  // 只取明确的完整企业名，不把报价、描述和联合体拼成一个企业。
  return Array.from(t.candidates.matchAll(/(?:^|[：:、，,；;\n])\s*([^\d，,：:；;、\n]{2,90}?(?:有限公司|有限责任公司|集团公司))(?=$|[（(，,、；;\s])/g),
    m => m[1].trim())
}

export function miningGraph(records: MiningRecord[]): MiningGraph {
  const works = new Map<string, EngineeringWork>()
  const edges = new Map<string, Association>()
  const leadWorks = new Map<string, EngineeringWork>()
  const purchases = new Map<string, Procurement>()
  const key = (...parts: string[]) => JSON.stringify(parts.map(companyKey))
  function work(id: string, name: string, region: string, relatedTo?: string) {
    if (!works.has(id)) works.set(id, { id, name, region, notes: [], purchases: [], relatedTo })
    return works.get(id)!
  }
  function connect(w: EngineeringWork, evidence: Evidence, name: string | undefined, role: string,
      person = '', channel = '', department = '', details?: MiningReport['findings'][number]) {
    const company = valid(name)
    if (!company) return
    if (role === '采购人' || role === '招标人') role = '采购方'
    if (role === '招标代理机构') role = '代理机构'
    person = valid(person)
    channel = valid(channel)
    const position = valid(details?.position) || (person && role.match(/^(?:候选单位|结果公告)?(拟派项目经理|拟派项目总工|项目经理|项目总工|项目负责人)$/)?.[1]) || ''
    const address = valid(details?.address) || (details && legacyOffice(details)) || ''
    const mobile = details?.mobile || ''
    const projectPhones = details?.projectPhones?.length ? details.projectPhones : undefined
    const extra = mobile || address || position || projectPhones ? [position, mobile, address, ...projectPhones || []] : []
    const contact = person || channel || mobile || address || projectPhones ? key(company, person, department, channel || evidence.links[0] || evidence.lead,
      role, w.id ? 'project' : 'company', ...extra) : undefined
    const id = key(w.id, company, role, contact || '', evidence.lead, evidence.origin, evidence.detail, ...evidence.links)
    if (!edges.has(id)) edges.set(id, { work: w.id, company, role, person, channel, department, contact, evidence, position, mobile, address, projectPhones })
  }
  // 最新归组优先，重复挖掘不叠加同一条公告。旧版报告和佐证仍可在各自批次查阅。
  for (const { job, seeds, report } of records) {
    if (!report) continue
    const at = job.ended!
    for (const group of report.works) {
      const rows = group.refs.map(i => seeds[i-1]).filter(t => !leadWorks.has(t.id))
      if (!rows.length) continue
      const first = rows[0]
      const id = key(group.name, ...rows.map(t => t.id).sort())
      const w = work(id, group.name, first.region)
      w.notes.push({ job: job.id, at: job.review?.at || at, lead: first.id, title: '工程归组依据',
        origin: job.review ? 'review' : 'seed', level: group.level,
        detail: group.note, links: [...new Set(rows.map(t => t.url).filter(Boolean))] })
      for (const t of rows) {
        leadWorks.set(t.id, w)
        const code = valid(t.code), buyer = valid(t.buyer), lot = valid(t.lot)
        const sameSource = !lot && t.url && rows.some(r => r.url === t.url && r.lot === '全标段' && r.buyer === t.buyer && r.code === t.code)
        const packageName = sameSource ? '全标段' : lot
        const purchaseId = key(id, buyer, code || t.projectName || t.title, packageName, !code && !buyer ? t.id : '')
        if (!purchases.has(purchaseId)) {
          const item = { code, buyer, lot: packageName, notices: [] }
          w.purchases.push(item)
          purchases.set(purchaseId, item)
        }
        const { version, title, url, kind, scope, amount, deadline, published, region, projectName } = t
        purchases.get(purchaseId)!.notices.push({ id: t.id, version, title, url, kind, scope, amount, deadline, published, region, projectName })
        const e: Evidence = { job: job.id, at, lead: t.id, title, date: published, detail: [tenderKinds[kind], code, lot].filter(Boolean).join(' · '),
          origin: 'seed', level: url ? 'verified' : 'pending', links: url ? [url] : [] }
        connect(w, e, buyer, '采购方')
        if (valid(t.agency) !== buyer) connect(w, e, t.agency, '代理机构')
        if (kind === 'award') connect(w, e, t.supplier, '中标方')
        for (const c of candidates(t)) connect(w, e, c, '候选人')
        for (const p of t.parties || []) connect(w, e, p.name, p.role || '参与单位')
        // 原公告保留。复核时发现跨工程沿用的号码，不再投影为本工程联系人。
        if (report.omitSeedContacts?.includes(t.ref)) continue
        for (const c of t.contacts || []) {
          const role = c.role || '业务联系'
          const company = valid(c.company) || (/代理/.test(role) ? t.agency : /招标人|采购人/.test(role) ? buyer : '')
          connect(w, e, company, role, c.name, c.channel)
        }
      }
    }
    for (const f of report.findings) {
      const t = seeds[f.ref-1]
      const parent = leadWorks.get(t.id)!
      const w = f.related ? work(key('related', f.related, f.company), f.related, job.region, parent.id) : parent
      const evidence: Evidence = { job: job.id, at: job.review?.at || at, lead: t.id, title: f.title, date: f.date, detail: f.detail,
        origin: job.review ? 'review' : 'web', level: f.level, links: f.links }
      if (f.companyOnly) {
        connect({ ...parent, id: '' }, evidence, f.company, f.role || '单位联系', f.person, f.channel, f.department, f)
        continue
      }
      if (!supports(t, f)) {
        w.notes.push({ ...evidence, level: 'pending', detail: '未核实与本工程的关系，未纳入参与单位。' + f.detail })
        continue
      }
      if (!w.notes.some(n => n.detail === f.detail && n.lead === t.id && n.links.join() === f.links.join())) w.notes.push(evidence)
      connect(w, evidence, f.company, f.role || '相关单位', f.person, f.channel, f.department, f)
    }
  }
  for (const p of purchases.values()) p.notices.sort((a, b) => a.published.localeCompare(b.published))
  // 保持批次、工程、原公告（含标包）隔离。同一企业在另一标包可能只是候选人。
  const roles = new Map<string, string[]>()
  const identity = (a: Association) => key(a.evidence.job, a.work, a.evidence.lead, a.company)
  for (const a of edges.values()) {
    if (!a.work || !['verified','cross'].includes(a.evidence.level)) continue
    const id = identity(a)
    if (!roles.has(id)) roles.set(id, [])
    roles.get(id)!.push(a.role)
  }
  for (const a of edges.values()) {
    if (!a.contact) continue
    a.party = !a.work ? 'general' : ['pending','conflict'].includes(a.evidence.level) ? 'unknown'
      : contactParty(roles.get(identity(a)) || [])
  }
  return { works: [...works.values()], associations: [...edges.values()], jobs: records.map(r => r.job) }
}
