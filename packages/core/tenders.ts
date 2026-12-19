export const provinces: Record<string, string> = {
  '110000': '北京', '120000': '天津', '130000': '河北', '140000': '山西', '150000': '内蒙古',
  '210000': '辽宁', '220000': '吉林', '230000': '黑龙江', '310000': '上海', '320000': '江苏',
  '330000': '浙江', '340000': '安徽', '350000': '福建', '360000': '江西', '370000': '山东',
  '410000': '河南', '420000': '湖北', '430000': '湖南', '440000': '广东', '450000': '广西',
  '460000': '海南', '500000': '重庆', '510000': '四川', '520000': '贵州', '530000': '云南',
  '540000': '西藏', '610000': '陕西', '620000': '甘肃', '630000': '青海', '640000': '宁夏',
  '650000': '新疆', '660000': '兵团',
}
export const tenderKinds = {
  notice: '采购 / 招标公告', award: '中标 / 成交结果', candidate: '候选人公示', other: '其他 / 待核实',
}
export const followStates = { new: '待研判', follow: '重点跟进', archived: '已归档' }
export const periods = { '02': '近三天', '03': '近十天', '04': '近一月', '05': '近三月' }
export type TenderQuery = {
  sector: '01' | '02'
  stage: 'notice' | 'award' | 'all'
  province: string
  industry: string
  keyword: string
  period: keyof typeof periods
  page: number
}
export type Notice = {
  kind: keyof typeof tenderKinds
  title: string
  url: string
  region: string
  published: string
}
export type TenderResults = { rows: Notice[]; hasMore: boolean; scanned: number }
export type TenderDraft = Notice & {
  code: string
  lot: string
  buyer: string
  supplier: string
  amount: string
  deadline: string
  scope: string
  qualification: string
  channel: string
  evidence: string
  opportunity: string
  nextStep: string
  buyerInfo?: string
  supplierInfo?: string
  references?: string[]
  status: keyof typeof followStates
}
export type TenderLead = TenderDraft & {
  id: string; projectId: string; version: number; updated: number; found?: number; orderId?: string
}

// 中台预览与领取时的字段说明共用一份定义。项目归属、状态和计数由 Beacon 维护。
export function tenderResultFields(stage: string) {
  return {
    required: { kind: '公告类型', title: '公告标题', url: '公告原文链接', buyer: '采购方' },
    ...(stage !== 'notice' && { requiredForAward: { supplier: '中标 / 成交方' } }),
    optional: {
      code: '项目编号', lot: '标包', region: '地区', published: '发布日期 (YYYY-MM-DD)',
      amount: stage === 'notice' ? '预算' : stage === 'award' ? '中标金额' : '预算或中标金额',
      scope: '采购内容', buyerInfo: '采购方背景与需求',
      ...(stage !== 'award' && { deadline: '投标截止时间 (YYYY-MM-DDTHH:mm)', qualification: '资格要求' }),
      ...(stage !== 'notice' && { supplierInfo: '中标方业务与合作方向' }),
      opportunity: '合作机会', nextStep: '跟进建议', channel: '公开业务渠道',
      evidence: '佐证链接', references: '其他公开来源链接数组（最多 6 个）',
    },
  } satisfies Record<string, Partial<Record<keyof TenderDraft, string>>>
}
export const emptyTender: TenderDraft = {
  kind: 'other', title: '', url: '', region: '', published: '', code: '', lot: '', buyer: '', supplier: '',
  amount: '', deadline: '', scope: '', qualification: '', channel: '', evidence: '', opportunity: '', nextStep: '', status: 'new',
}

export const tradeSite = 'https://www.ggzy.gov.cn'
export function tradeParams(q: TenderQuery) {
  const params = new URLSearchParams({ DEAL_CLASSIFY: q.sector, DEAL_TIME: q.period })
  if (q.stage !== 'all')
    params.set('DEAL_STAGE', q.sector + (q.stage === 'notice' ? '01' : q.sector === '02' ? '02' : '04'))
  if (q.province) params.set('DEAL_PROVINCE', q.province)
  const term = q.keyword.trim() || q.industry.trim()
  if (term) params.set('FINDTXT', term)
  return params
}
export const tradeLink = (q: TenderQuery) => tradeSite + '/deal/dealList.html?' + tradeParams(q)

export function relatedQuery(t: TenderDraft): TenderQuery {
  const title = t.title.replace(/(?:公开招标|招标|采购|中标|成交|结果|候选人|竞争性磋商|资格预审|（成交）)*(?:公告|公示)$/, '').trim()
  return {
    sector: /\/01\d\d\/\d{8}\/|工程建设/.test(t.url + t.title) ? '01' : '02',
    keyword: (title || t.code || t.title).slice(0, 120), province: '', industry: '', period: '05', stage: 'all', page: 1,
  }
}

export const isOtherNotice = (title: string) =>
  /终止|流标|废标|中止|取消|更正|变更|澄清|合同公告|失败|意向|招标计划|开标记录/.test(title)
export function noticeKind(title: string, stage = ''): Notice['kind'] {
  if (isOtherNotice(title)) return 'other'
  if (/候选人|候选单位|候选供应商|候选公示/.test(title)) return 'candidate'
  if (stage === '0202' || stage === '0104' || /中标|成交|中选|结果公告|结果公示/.test(title)) return 'award'
  if (stage === '0201' || stage === '0101' || /招标公告|采购公告|磋商公告|询价公告|谈判公告|资格预审公告/.test(title)) return 'notice'
  return 'other'
}

export function safeTenderLink(input: string) {
  try {
    const u = new URL(input)
    return /^https?:\/\/[^\s]+$/i.test(input) && !!u.hostname && !u.username && !u.password
  } catch { return false }
}

const normalized = (s: string) => s.normalize('NFKC').replace(/\s/g, '').toLowerCase()
export function sourceKey(value: string) {
  const u = new URL(value)
  // 同一公告的分享链接和正文链接共用一个来源。保留区分公告的查询参数和前端路由。
  for (const k of [...u.searchParams.keys()]) if (/^utm_|^(from|spm)$/i.test(k)) u.searchParams.delete(k)
  u.searchParams.sort()
  if (u.origin === tradeSite) u.pathname = u.pathname.replace('/deal/html/b/', '/deal/html/a/')
  return u.href
}
export function tenderKey(t: TenderDraft) {
  const code = normalized(t.code), buyer = normalized(t.buyer)
  return code && buyer ? JSON.stringify([code, buyer, normalized(t.lot)]) : ''
}
export function sameTender(a: TenderDraft, b: TenderDraft) {
  const key = tenderKey(a)
  return !!key && key === tenderKey(b)
}
export function duplicateTender(a: TenderDraft, b: TenderDraft) {
  if (normalized(a.lot) !== normalized(b.lot)) return false
  if (a.url && b.url && sourceKey(a.url) === sourceKey(b.url)) return true
  if (a.kind !== b.kind || normalized(a.title) !== normalized(b.title)) return false
  return sameTender(a, b) || ((!a.url || !b.url) && normalized(a.code) === normalized(b.code) &&
    normalized(a.buyer) === normalized(b.buyer))
}
export function tenderSignal(t: TenderDraft, now: number, related: TenderDraft[] = []) {
  if (t.kind === 'candidate') return '候选公示，待核实结果'
  if (t.kind === 'other') return '待核实公告性质'
  if (t.kind === 'award') return t.supplier ? '中标方合作' : '待核实中标单位'
  if (related.some(r => r.kind === 'award' && sameTender(t, r) && (!t.published || r.published >= t.published)))
    return '已有结果，核对标包'
  if (!t.deadline) return '待核实截止时间'
  const end = Date.parse(t.deadline + ':00+08:00')
  if (end <= now) return '已截止，追踪中标结果'
  return end - now <= 3 * 86400000 ? '三天内截止' : '直接采购机会'
}
