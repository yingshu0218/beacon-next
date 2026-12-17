import { Parser } from 'htmlparser2'
import { z } from 'zod'
import { province } from '../../packages/core/tender-save.ts'
import { noticeKind, tradeParams, tradeSite, type Notice, type TenderQuery, type TenderResults } from '../../packages/core/tenders.ts'

const term = z.string().trim().max(120)
export const searchInput = z.strictObject({
  projectId: z.string().min(1), sector: z.enum(['01', '02']), stage: z.enum(['notice', 'award', 'all']),
  province, industry: term.max(60), keyword: term, period: z.enum(['02', '03', '04', '05']), page: z.int().min(1).max(100),
})
// 只读取交易平台固定目录里的公告。手填链接、公告内的原文地址均不由中台访问。
const article = /^\/information\/deal\/html\/[ab]\/\d{6}\/(?:01|02)\d{2}\/\d{8}\/[\w-]{1,100}\.html$/
function noticePath(url: string) {
  const path = url.startsWith(tradeSite) ? url.slice(tradeSite.length) : url
  return article.test(path) ? path : ''
}
export const detailInput = z.strictObject({
  projectId: z.string().min(1), url: z.string().max(300).refine(u => !!noticePath(u), '仅支持交易平台的公开公告'),
})

async function request(path: string, fetcher: typeof fetch, body?: URLSearchParams) {
  try {
    const response = await fetcher(tradeSite + path, {
      method: body ? 'POST' : 'GET', body, redirect: 'error', signal: AbortSignal.timeout(10000),
    })
    if (!response.ok || !response.body) throw Error()
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let bytes = 0, data = ''
    for (;;) {
      const { value, done } = await reader.read()
      if (done) return data + decoder.decode()
      if ((bytes += value.byteLength) > 2_000_000) {
        await reader.cancel()
        throw Error()
      }
      data += decoder.decode(value, { stream: true })
    }
  } catch {
    throw Error('暂时无法读取交易平台，请打开原站查看或粘贴公告')
  }
}

const result = z.object({
  code: z.literal(200), data: z.object({
    pages: z.number(), current: z.number(),
    records: z.array(z.object({
      url: z.string(), title: z.string(), publishTime: z.string().nullish(),
      provinceText: z.string().nullish(), industryTypeText: z.string().nullish(), informationType: z.string().nullish(),
    })).max(100),
  }),
})
export async function searchTenders(q: TenderQuery, fetcher = fetch): Promise<TenderResults> {
  const params = tradeParams(q)
  params.set('SOURCE_TYPE', '1')
  params.set('PAGENUMBER', String(q.page))
  const raw = await request('/information/pubTradingInfo/getTradList', fetcher, params)
  let response
  try { response = JSON.parse(raw) } catch { throw Error('交易平台未返回公告列表，请在原站查看') }
  if (response?.code === 829 || response?.code === 800) throw Error('交易平台需要验证或已限流，请转到原站查询')
  if (response?.code === 804) throw Error('请缩小地区或关键词范围后再搜')
  const parsed = result.safeParse(response)
  if (!parsed.success) throw Error('未能核实交易平台的搜索结果，请在原站查看')
  const { records, current, pages } = parsed.data.data
  const rows: Notice[] = []
  const industry = q.industry.trim().toLowerCase()
  let supported = 0
  for (const r of records) {
    const path = noticePath(r.url)
    if (!path || !r.title.trim()) continue
    supported++
    const title = r.title.trim()
    if (industry && q.keyword.trim() && !(title + ' ' + (r.industryTypeText || '')).toLowerCase().includes(industry)) continue
    const url = tradeSite + path
    if (!rows.some(row => row.url === url)) rows.push({
      title, url, kind: noticeKind(title, r.informationType ?? ''), region: r.provinceText || '',
      published: r.publishTime?.match(/^\d{4}-\d{2}-\d{2}/)?.[0] || '',
    })
  }
  if (records.length && !supported) throw Error('公告链接格式已变化，请在原站查看')
  return { rows, scanned: records.length, hasMore: current < Math.min(100, pages) }
}

// 把表格还原成一行一个标包，单元格以制表符分隔。部分省份的正文做过第二次 HTML 编码。
function plain(html: string, container: boolean) {
  const blocks = new Set(['p', 'div', 'tr', 'li', 'br', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'])
  let depth = 0, start = container ? -1 : 0, skip = -1, cell = false
  const text: string[] = []
  const separator = (name: string) => {
    if (blocks.has(name)) text.push(cell ? ' ' : '\n')
  }
  new Parser({
    onopentag(name, attrs) {
      depth++
      if (container && attrs.id === 'mycontent') start = depth
      if (start < 0 || skip >= 0) return
      if (['script', 'style', 'noscript', 'template'].includes(name)) skip = depth
      if (name === 'td' || name === 'th') cell = true
      separator(name)
    },
    ontext(value) {
      if (start >= 0 && skip < 0) text.push(value.replace(/\s+/g, ' '))
    },
    onclosetag(name) {
      if (start >= 0 && skip < 0) {
        if (name === 'td' || name === 'th') { cell = false; text.push('\t') }
        separator(name)
      }
      if (depth === skip) skip = -1
      if (depth === start) start = -1
      depth--
    },
  }).end(html)
  return text.join('').replace(/ +/g, ' ').replace(/ ?\t ?/g, '\t').replace(/[ \t]*\n[ \t]*/g, '\n').replace(/\n+/g, '\n').trim()
}

export async function readNotice(url: string, fetcher = fetch) {
  const path = noticePath(url)
  if (!path) throw Error('仅支持交易平台的公开公告')
  const html = await request(path.replace('/html/a/', '/html/b/'), fetcher)
  let text = plain(html, true)
  if (/<(?:div|table|p|style|span)\b/i.test(text)) text = plain(text, false)
  if (text.length < 20) throw Error('未读到完整的公告正文，请打开原文后粘贴')
  return { text: text.slice(0, 50000), truncated: text.length > 50000 }
}
