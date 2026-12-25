import { hasDeadline, isOtherNotice, noticeKind, safeTenderLink, type TenderDraft } from './tenders.ts'

// 只从明确标注的字段提取草稿。正文只在编辑器内显示，不把联系人段落或整篇公告存进项目。
const field = (s: string, pattern: RegExp) => s.match(pattern)?.[1]?.trim().slice(0, 240) || ''
const amount = /(?:人民币\s*)?[¥￥]?\s*[\d,.]+(?:\s*万)?\s*元/
const money = (s: string) => s.match(amount)?.[0].trim() || ''
const date = /(\d{4})[年./-]\s*(\d{1,2})[月./-]\s*(\d{1,2})日?(?:\s*[T（(]?\s*(\d{1,2})[时:：点]\s*(\d{1,2}))?/
function iso(text: string, clock = false) {
  const m = date.exec(text)
  if (!m || (clock && !m[4])) return ''
  const [, y, mo, d, h, mi] = m.map(v => v?.padStart(2, '0'))
  const day = y + '-' + mo + '-' + d
  const ms = Date.parse(day + 'T00:00:00Z')
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== day) return ''
  return !clock ? day : +h < 24 && +mi < 60 ? day + 'T' + h + ':' + mi : ''
}

type Award = Pick<TenderDraft, 'supplier' | 'amount' | 'lot'>
function tableAwards(text: string) {
  const rows = text.split('\n')
  const values: Award[] = []
  let lot = ''
  for (let i = 0; i < rows.length; i++) {
    const found = rows[i].match(/(?:合同包|采购包|标包|标段)\s*[一二三四五六七八九十A-Za-z\d]+/)
    if (found) lot = found[0]
    if (!rows[i].includes('\t')) continue
    const headers = rows[i].split('\t')
    const who = headers.findIndex(h => /供应商名称|中标人名称|成交单位|中标单位/.test(h))
    if (who < 0) continue
    const price = headers.findIndex(h => /金额|报价|中标价/.test(h))
    const section = headers.findIndex(h => /包号|包组|标段|标包/.test(h))
    for (let j = i + 1; j < rows.length && values.length < 50; j++) {
      const cells = rows[j].split('\t')
      if (cells.length !== headers.length || !cells[who]) break
      values.push({ supplier: cells[who].trim().slice(0, 240), lot: (cells[section] || lot).trim().slice(0, 240),
        amount: money(cells[price] || '') })
    }
  }
  return values
}

export function extractNotice(raw: string, hint?: TenderDraft['kind']) {
  const text = raw.slice(0, 50000).replace(/\r\n?/g, '\n').replace(/[\u3000\u00a0 ]+/g, ' ').trim()
  const title = field(text, /(?:公告标题|项目名称|项目名称及编号)\s*[:：]\s*([^\n\t。；]+)/) ||
    text.split('\n').find(line => line.length > 4 && line.length <= 240 && !line.includes('://'))?.trim() || ''
  const heading = text.split('\n', 1)[0].trim()
  const kind = noticeKind(heading)
  const inferred = kind !== 'other' ? kind : noticeKind(title)
  const awards = tableAwards(text)
  const supplier = field(text, /(?:中标(?:（成交）|\(成交\))?|成交)(?:供应商|人|单位|方)(?:名称|全称)?\s*[:：]\s*([^\n\t，,。；;]+)/) ||
    field(text, /供应商名称\s*[:：]\s*([^\n\t，,。；;]+)/)
  const buyer = field(text, /(?:采购人|采购单位|招标人|招标单位|采购方)(?:的?名称)?\s*[:：]\s*([^\n\t，,。；;]+)/) ||
    field(text, /(?:采购人|招标人)信息\s*(?:\d+[.、]\s*)?名\s*称\s*[:：]\s*([^\n\t，,。；;]+)/)
  const deadline = field(text, /(?:提交|递交)?(?:响应文件|投标文件|报价文件|投标|响应|报价)(?:的?提交|的?递交)?(?:的?截止时间|截止日期|截止)[^0-9。；]{0,30}([12]\d{3}[^\n。；]{6,45})/)
  let stage = hint && hint !== 'other' ? hint : inferred
  if (stage === 'other' && !isOtherNotice(heading) && !isOtherNotice(title)) {
    if ((supplier || awards.length) && /中标|成交|采购结果/.test(text)) stage = 'award'
    else if (deadline) stage = 'notice'
  }
  const price = stage === 'award' ? field(text, /(?:中标(?:（成交）|\(成交\))?|成交)(?:总?金额|价)\s*[:：]\s*([^\n\t。；]+)/) :
    ['notice', 'intent', 'plan', 'subcontract'].includes(stage) ? field(text, /(?:预算(?:金额|总额|价)?|最高限价)\s*[:：]\s*([^\n\t。；]+)/) : ''
  const url = text.match(/(?:原文链接|公告链接|来源网址|来源|原文|^)[ \t]*[:：]?[ \t]*(https?:\/\/[^\s，。；]{1,1990})/im)?.[1] || ''
  const values: Partial<TenderDraft> = {
    title: (kind !== 'other' || isOtherNotice(heading)) && heading.length <= 240 ? heading : title,
    kind: stage, code: field(text, /(?:项目|招标|采购)(?:编号|代码)\s*[:：]\s*([^\n\t，,。；;]+)/),
    url: safeTenderLink(url) ? url : '', buyer,
    projectName: field(text, /项目名称\s*[:：]\s*([^\n\t。；]+)/),
    agency: field(text, /(?:采购|招标)?代理机构(?:名称)?\s*[:：]\s*([^\n\t。；]+)/),
    candidates: stage === 'candidate' ? field(text, /(?:中标|成交)候选人(?:名称)?\s*[:：]\s*([^\n\t。；]+)/) : '',
    expected: field(text, /(?:预计采购时间|计划招标时间|工期|履约期限)\s*[:：]\s*([^\n\t。；]+)/),
    published: iso(field(text, /(?:发布日期|发布时间|公告日期)\s*[:：]\s*([^\n]+)/)),
    region: field(text, /(?:所属地区|项目地区|行政区域|项目所在地)\s*[:：]\s*([^\n\t；。]+)/),
    scope: field(text, /(?:采购需求|采购内容|招标范围|采购范围|服务范围|主要标的名称|项目简介)\s*[:：]\s*([^\n\t]+)/),
    qualification: field(text, /(?:特定资格要求|资格条件|资格要求|资质要求)\s*[:：]\s*([^\n\t]+)/),
    deadline: hasDeadline(stage) ? iso(deadline, true) : '',
    supplier: stage === 'award' && awards.length < 2 ? supplier : '', amount: money(price),
    lot: field(text, /(?:标段|包号|标包|分包)(?:名称|编号)?\s*[:：]\s*([^\n\t。；;]+)/),
  }
  if (stage === 'award' && awards.length === 1) Object.assign(values, awards[0])
  return { fields: Object.fromEntries(Object.entries(values).filter(([, value]) => value)) as Partial<TenderDraft>,
    awards: stage === 'award' ? awards : [] }
}
