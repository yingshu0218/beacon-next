import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { command } from '../packages/core/domain.ts'
import { emptyState } from '../packages/core/model.ts'
import { duplicateTender, emptyTender, noticeKind, tenderSignal, tradeParams, tradeSite, type TenderQuery } from '../packages/core/tenders.ts'
import { extractNotice } from '../packages/core/tender-extract.ts'
import { makeServer } from '../apps/server/api.ts'
import { readNotice, searchTenders } from '../packages/runtime/tender-search.ts'
import { parseResearch, relatedQuery, researchPrompt, sources } from '../apps/web/tender-research.ts'

const query: TenderQuery = { sector: '02', stage: 'award', province: '440000', industry: '校园', keyword: '设备', period: '03', page: 1 }
const path = '/information/deal/html/a/440000/0202/20261216/sample.html'
const notice = { ...emptyTender, title: '示例设备采购公告', code: 'GS-1', lot: '包1', buyer: '示例学校',
  kind: 'notice' as const, url: 'https://example.org/n?q=1', deadline: '2026-12-21T09:30' }
const award = { ...notice, title: '示例设备中标结果公告', kind: 'award' as const, url: tradeSite + path, supplier: '示例公司' }
const list = { code: 200, data: { pages: 3, current: 1, records: [
  { title: '校园设备中标公告', informationType: '0202', url: path, publishTime: '2026-12-16', provinceText: '广东省' },
  { title: '其他设备采购结果公告', url: path.replace('sample', 'other') },
  { title: '校园设备公告', url: 'https://example.org/not-a-result' },
] } }

test('按省份、阶段、关键词搜索公告，按行业匹配，验证码和上游错误不能伪装成空列表', async () => {
  const result = await searchTenders(query, async (url, opts) => {
    assert.equal(url, tradeSite + '/information/pubTradingInfo/getTradList')
    assert.equal(opts?.redirect, 'error')
    assert.deepEqual(Object.fromEntries(opts?.body as URLSearchParams), {
      DEAL_CLASSIFY: '02', DEAL_STAGE: '0202', DEAL_PROVINCE: '440000', DEAL_TIME: '03',
      FINDTXT: '设备', SOURCE_TYPE: '1', PAGENUMBER: '1',
    })
    return Response.json(list)
  })
  assert.deepEqual(result, { scanned: 3, hasMore: true, rows: [
    { title: '校园设备中标公告', kind: 'award', url: tradeSite + path, published: '2026-12-16', region: '广东省' },
  ] })
  assert.equal(tradeParams({ ...query, sector: '01' }).get('DEAL_STAGE'), '0104')
  assert.equal(tradeParams({ ...query, keyword: '' }).get('FINDTXT'), '校园')
  assert.equal(tradeParams({ ...query, stage: 'notice' }).get('DEAL_STAGE'), '0201')
  assert.equal(tradeParams({ ...query, sector: '01', stage: 'notice' }).get('DEAL_STAGE'), '0101')
  assert.equal(tradeParams({ ...query, stage: 'all' }).has('DEAL_STAGE'), false)
  await assert.rejects(searchTenders(query, async () => Response.json({ code: 829 })), /验证/)
  await assert.rejects(searchTenders(query, async () => new Response('no data')), /原站/)
  await assert.rejects(searchTenders(query, async () => new Response('error', { status: 500 })), /无法读取/)
})

test('只读取平台公开正文，处理转义表格，分开两个中标标包，忽略脚本和公告外内容', async () => {
  for (const link of ['http://127.0.0.1/', tradeSite + '.invalid' + path, tradeSite + path + '?redirect=x',
    tradeSite + path.replace('sample', '../other'), 'https://example.org' + path])
    await assert.rejects(readNotice(link, async () => assert.fail('不能请求外部链接')), /仅支持/)
  const table = '<div>三、采购结果</div><table><tr><th>包号</th><th>供应商名称</th><th>中标金额</th></tr>' +
    '<tr><td>包1</td><td>示例公司甲</td><td>2,000元</td></tr><tr><td>包2</td><td>示例公司乙</td><td>3万元</td></tr></table>'
  for (const html of [table, table.replaceAll('<', '&lt;').replaceAll('>', '&gt;')]) {
    const { text } = await readNotice(tradeSite + path, async (url, opts) => {
      assert.equal(url, tradeSite + path.replace('html/a', 'html/b'))
      assert.equal(opts?.redirect, 'error')
      return new Response('<h4>其他信息</h4><div id="mycontent"><script>错误</script>' + html + '</div><p>尾部</p>')
    })
    assert.doesNotMatch(text, /错误|其他信息|尾部/)
    const extracted = extractNotice(text, 'award')
    assert.equal(extracted.fields.supplier, undefined)
    assert.deepEqual(extracted.awards, [
      { supplier: '示例公司甲', amount: '2,000元', lot: '包1' },
      { supplier: '示例公司乙', amount: '3万元', lot: '包2' },
    ])
  }
})

test('粘贴采购公告提取截止时间与资格，区分报名时间、预算、成交金额及候选人', () => {
  const input = '示例设备采购公告\n项目编号：GS-1\n采购人：示例学校\n采购预算金额：28万元。\n' +
    '报名截止时间：2026年12月12日 10:00\n递交响应文件截止时间：2026年12月21日9时30分（北京时间）\n' +
    '资格要求：详见清单\n采购需求：教学设备\n采购代理机构：示例代理\n原文链接：https://example.org/n'
  assert.deepEqual(extractNotice(input).fields, {
    kind: 'notice', code: 'GS-1', title: notice.title, buyer: notice.buyer, url: 'https://example.org/n',
    scope: '教学设备', qualification: '详见清单', deadline: notice.deadline, amount: '28万元', agency: '示例代理',
  })
  const t = extractNotice('示例设备成交公告\n供应商名称：示例单位\n中标（成交）金额：人民币30万元\n预算：44万元')
  assert.equal(t.fields.supplier, '示例单位')
  assert.equal(t.fields.amount, '人民币30万元')
  assert.equal(extractNotice('示例项目\n中标单位：示例公司').fields.kind, 'award')
  assert.equal(extractNotice('示例项目终止公告\n原投标截止时间：2026-12-21 10:00').fields.kind, 'failed')
  assert.equal(extractNotice('示例设备项目\n四、提交投标文件截止时间、开标时间和地点\n时间：2026年12月21日9时30分').fields.deadline, notice.deadline)
  assert.equal(extractNotice('示例设备采购公告\n获取文件截止时间：2026-12-20 18:00').fields.deadline, undefined)
  assert.equal(noticeKind('甲项目中标候选人公示', '0104'), 'candidate')
  assert.equal(noticeKind('中标结果更正公告', '0202'), 'change')
  assert.equal(noticeKind('废标公告', '0202'), 'failed')
  assert.equal(tenderSignal(notice, Date.parse('2026-12-21T01:30Z')), '已截止，追踪中标结果')
  assert.equal(tenderSignal(notice, Date.parse('2026-12-21T01:29Z')), '三天内截止')
  assert.equal(tenderSignal(notice, 1, [{ ...award, lot: '包2' }]), '直接采购机会')
  assert.equal(tenderSignal(notice, 1, [award]), '已有结果，核对标包')
})

test('公开公告涵盖各阶段，候选、合同、流标单独识别，手动检索不误用中标过滤', async () => {
  const titles = ['项目立项批复','采购意向','招标计划','采购公告','中标结果更正公告','中标候选人公示','中标公告',
    '合同公告','施工动态','护栏专业分包招标','竣工验收公告','项目流标公告','其他信息']
  assert.deepEqual(titles.map(v => noticeKind(v)), ['approval','intent','plan','notice','change','candidate','award',
    'contract','progress','subcontract','acceptance','failed','other'])
  const result = await searchTenders({ ...query, stage: 'intent', industry: '' }, async (_, opts) => {
    assert.equal((opts!.body as URLSearchParams).has('DEAL_STAGE'), false)
    return Response.json({ code: 200, data: { pages: 1, current: 1, records: titles.map((title, i) => ({
      url: path.replace('sample', 'case' + i), title,
    })) } })
  })
  assert.deepEqual(result.rows.map(row => row.kind), ['intent'])
  const intent = extractNotice('示例公路采购意向\n项目名称：护栏项目\n预算金额：35万元\n预计采购时间：明年三月')
  assert.deepEqual(intent.fields, { title: '示例公路采购意向', kind: 'intent', projectName: '护栏项目',
    amount: '35万元', expected: '明年三月' })
  const candidate = extractNotice('护栏中标候选人公示\n第一中标候选人：乙公司\n中标单位：甲公司')
  assert.equal(candidate.fields.supplier, undefined)
  assert.equal(candidate.fields.candidates, '乙公司')
})

test('公告阶段、同页不同项目、不同日期和标段不误合并，缺失来源时不只凭通用标题去重', () => {
  assert.equal(duplicateTender(award, { ...award, kind: 'candidate' }), false)
  assert.equal(duplicateTender(award, { ...award, code: 'GS-2' }), false)
  assert.equal(duplicateTender({ ...award, published: '2026-12-01' }, { ...award, published: '2026-12-02' }), false)
  assert.equal(duplicateTender(award, { ...award, lot: '包2' }), false)
  assert.equal(duplicateTender(award, { ...award, url: award.url + '?from=share' }), true)
  const unknown = { ...emptyTender, title: '采购信息' }
  assert.equal(duplicateTender(unknown, { ...unknown, region: '江苏' }), false)
})

test('分项目、分标包去重并保留阶段，兼容旧库，版本冲突不覆盖跟进，保存不派单', () => {
  const s = emptyState()
  delete s.tenders
  const add = (purpose: string) => {
    command(s, { op: 'project', project: { name: '示例', purpose } })
    return s.projects[0].id
  }
  const id = add('acquisition'), other = add('research')
  const save = (tender: object, projectId = id, extra: object = {}) => command(s, { op: 'tender', projectId, tender, ...extra })
  assert.throws(() => save(notice, 'missing'), /客户项目/)
  assert.throws(() => save({ ...award, url: 'javascript:alert(1)' }))
  assert.throws(() => save({ ...award, evidence: 'https://me:pw@example.org' }))
  assert.throws(() => save({ ...award, title: '中标候选人公示' }), /候选/)
  assert.throws(() => save({ ...notice, raw: '全文' }))
  assert.throws(() => save({ ...notice, deadline: '2026-02-31T12:30' }))
  assert.deepEqual(save(notice), [])
  assert.throws(() => save({ ...notice, title: '转载', url: notice.url + '&utm_source=ad' }), /已收录/)
  save({ ...notice, lot: '包2' })
  save(notice, other)
  save(award)
  const latest = () => structuredClone(s).tenders!
  assert.equal(latest().length, 4)
  const row = latest()[0]
  assert.equal(row.deadline, '')
  const edit = { id: row.id, version: 1 }
  assert.throws(() => save(award, other, edit), /变更/)
  save({ ...award, status: 'follow', nextStep: '核对服务范围' }, id, edit)
  assert.throws(() => save(award, id, edit), /变更/)
  assert.equal(latest()[0].version, 2)
  assert.equal(latest()[0].nextStep, '核对服务范围')
  assert.deepEqual([s.tasks, s.orders, s.plans, s.leads, s.contacts], [[], [], [], [], []])
})

test('深挖区分采购方与合作方，只接收研究字段，拒绝无效来源', () => {
  const project = { id: 'a', name: '测试', audience: '学校', description: '设备调试', keywords: [], accounts: [] }
  assert.match(researchPrompt(project, award, ''), /最终中标单位/)
  assert.match(researchPrompt(project, notice, ''), /已截止则追踪/)
  assert.equal(relatedQuery(notice).keyword, '示例设备')
  assert.equal(relatedQuery(award).keyword, '示例设备')
  assert.equal(relatedQuery({ ...award, url: award.url.replace('/0202/', '/0104/') }).sector, '01')
  assert.equal(sources(notice).some(([n]) => n.includes('中标方官网')), false)
  assert.ok(sources(award).some(([n, url]) => n.includes('中标方官网') && decodeURIComponent(url).includes('示例公司')))
  assert.deepEqual(parseResearch('{"op":"run","status":"follow","nextStep":"查交付周期"}'), { nextStep: '查交付周期' })
  assert.throws(() => parseResearch('{"evidence":"javascript:void(0)"}'))
})

test('中台校验项目和查询范围，原文不会落库，重启保留线索', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'beacon-tender-test-'))
  const options = { folder, release: folder, password: crypto.randomUUID(), deliveryOnly: true }
  let app = makeServer(options)
  t.after(() => app.close())
  let cookie = ''
  const post = (path: string, data: object) => app.inject({ method: 'POST', url: '/api/' + path, headers: { cookie }, payload: data })
  const login = async () => { cookie = String((await post('login', { password: options.password })).headers['set-cookie']).split(';')[0] }
  assert.equal((await post('tenders/search', query)).statusCode, 401)
  await login()
  const project = { name: '客户项目', purpose: 'acquisition', keywords: ['客户原有词'] }
  const saved = (await post('command', { op: 'project', project })).json()
  const projectId = saved.projects[0].id
  let hits = 0
  t.mock.method(globalThis, 'fetch', async () => { hits++; return Response.json(list) })
  assert.equal((await post('tenders/search', { ...query, projectId: 'x' })).statusCode, 400)
  assert.equal((await post('tenders/search', { ...query, projectId, province: 'bad' })).statusCode, 400)
  assert.equal((await post('tenders/detail', { projectId, url: 'http://localhost/' })).statusCode, 400)
  assert.equal(hits, 0)
  const data = await post('tenders/search', { ...query, projectId })
  assert.equal(data.json().rows.length, 1)
  assert.equal(hits, 1)
  assert.equal((await post('command', { op: 'tender', projectId, tender: notice })).statusCode, 200)
  await app.close()
  app = makeServer(options)
  await login()
  const state = (await app.inject({ url: '/api/state', headers: { cookie } })).json()
  assert.equal(state.projects[0].purpose, 'acquisition')
  assert.deepEqual(state.projects[0].keywords, ['客户原有词'])
  assert.equal(state.tenders[0].title, notice.title)
  assert.equal(state.tenders.length, 1)
  assert.equal(state.orders.length, 0)
})
