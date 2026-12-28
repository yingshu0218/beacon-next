import { useState, type FormEvent } from 'react'
import { Copy } from 'lucide-react'
import { extractNotice } from '../../packages/core/tender-extract'
import {
  emptyTender, followStates, hasDeadline, safeTenderLink, sameTender, tenderGaps, tenderKinds, tenderSignal,
  type Notice, type TenderDraft, type TenderLead, type TenderResults,
} from '../../packages/core/tenders'
import type { Project } from '../../packages/core/model'
import { External, Field, Sheet, Submit, Tabs, useApp } from './ui'
import { parseResearch, relatedQuery, researchPrompt, sources } from './tender-research'
import { api } from './api'

export type TenderEntry = {
  lead?: TenderLead; notice?: Notice; text?: string; truncated?: boolean; error?: string; compare?: TenderDraft
}

export async function loadTenderEntry(projectId: string, notice: Notice): Promise<TenderEntry> {
  try {
    const data = await api<{ text: string; truncated: boolean }>('tenders/detail', { url: notice.url, projectId })
    return { notice, ...data }
  } catch (e) {
    return { notice, error: (e as Error).message }
  }
}

function initial(entry: TenderEntry, fields: Partial<TenderDraft>): TenderDraft {
  if (entry.lead) {
    const { id, projectId, updated, version, orderId, found, reportCount, sourceTasks, ...data } = entry.lead
    return data
  }
  return { ...emptyTender, ...fields, ...entry.notice }
}

export function TenderEditor({ project, entry, close }: {
  project: Project; entry: TenderEntry; close: () => void
}) {
  const { s, command, notify } = useApp()
  const { lead } = entry
  const [tab, show] = useState('facts')
  const [extracted] = useState(() => extractNotice(entry.text || '', entry.notice?.kind))
  const [t, set] = useState(() => initial(entry, extracted.fields))
  const [raw, paste] = useState(entry.text || '')
  const [expanded, expand] = useState(!entry.text && !lead)
  const [awards, setAwards] = useState(extracted.awards)
  const [compare, setCompare] = useState<TenderEntry>()
  const [query, setQuery] = useState(() => relatedQuery(t))
  const [matches, setMatches] = useState<Notice[]>()
  const [tracking, track] = useState(false)
  const [loading, setLoading] = useState('')
  const [answer, setAnswer] = useState('')
  const [error, fail] = useState('')
  const related = (s.tenders || []).filter(r => r.projectId === project.id && r.id !== lead?.id && sameTender(t, r))
  const signal = tenderSignal(t, s.now, related)
  const gaps = lead ? tenderGaps(t) : []
  const change = (patch: Partial<TenderDraft>) => { set(prev => ({ ...prev, ...patch })); fail('') }
  type TextField = Exclude<keyof TenderDraft, 'contacts' | 'parties' | 'extras' | 'references'>
  const field = (name: TextField, label: string, placeholder = '', type = 'text') =>
    <Field label={label}>
      <input name={name} value={t[name] ?? ''} type={type} placeholder={placeholder} maxLength={type === 'url' ? 2000 : name === 'title' ? 400 : 240}
        onChange={e => change({ [name]: e.target.value })} />
    </Field>
  const notes = (name: TextField, label: string, placeholder: string) =>
    <Field label={label}>
      <textarea name={name} value={t[name] ?? ''} placeholder={placeholder} maxLength={1600}
        onChange={e => change({ [name]: e.target.value })} />
    </Field>
  function extract() {
    const { fields, awards } = extractNotice(raw, t.kind)
    const missing = Object.fromEntries(Object.entries(fields).filter(([key]) =>
      key === 'kind' ? t.kind === 'other' : !t[key as keyof TenderDraft]))
    change(missing)
    setAwards(awards)
    expand(false)
    notify('已补充可识别的空白字段，请核对公告原文')
  }
  async function findRelated() {
    if (!query.keyword.trim() || loading) return
    setLoading('search')
    fail('')
    try {
      const results = await api<TenderResults>('tenders/search', { ...query, projectId: project.id })
      setMatches(results.rows.filter(row => row.url !== t.url))
    } catch (e) { fail((e as Error).message) }
    finally { setLoading('') }
  }
  async function compareNotice(notice: Notice) {
    if (loading) return
    setLoading(notice.url)
    setCompare({ ...await loadTenderEntry(project.id, notice), compare: t })
    setLoading('')
  }
  async function copy() {
    const prompt = researchPrompt(project, t, signal)
    try {
      await navigator.clipboard.writeText(prompt)
      notify('已复制到剪贴板，请交给可联网的 AI 核实')
    } catch { window.prompt('复制深挖指令', prompt) }
  }
  function applyAnswer() {
    try {
      change(parseResearch(answer))
      setAnswer('')
      notify('已填入研判草稿，请核实来源后保存')
    } catch {
      fail('请粘贴深挖回复末尾的 JSON，佐证链接须为完整的公开网址')
    }
  }
  async function save(e: FormEvent) {
    e.preventDefault()
    if (!t.title.trim()) { show('facts'); return fail('请填写公告标题') }
    if (t.extras?.some(f => !f.name.trim())) { show('facts'); return fail('请填写补充字段名称，或移除空行') }
    if (t.url && !safeTenderLink(t.url.trim())) { show('facts'); return fail('请核对公告原文链接') }
    if (t.evidence && !safeTenderLink(t.evidence.trim())) { show('research'); return fail('请核对佐证链接') }
    if (await command({
      op: 'tender', projectId: project.id, id: lead?.id, version: lead?.version, tender: t,
    }, '已保存到「' + project.name + '」的线索库')) close()
  }
  if (compare) return <TenderEditor project={project} entry={compare} close={() => setCompare(undefined)} />
  return (
    <Sheet title={entry.compare ? '对照关联公告' : lead ? '线索详情' : entry.notice ? '提取线索' : '粘贴公告'} close={close}>
      <form onSubmit={save} noValidate onKeyDown={e => {
        if (e.key === 'Enter' && e.target instanceof HTMLInputElement && !e.nativeEvent.isComposing) {
          e.preventDefault()
          if (e.target.name === 'relatedTerm') void findRelated()
        }
      }}>
        <div className="pad stack tender-editor">
          <div className="bar"><b>{signal}</b>{safeTenderLink(t.url) && <External href={t.url}>核对原文</External>}</div>
          {entry.compare && <div className="banner">
            <b>{sameTender(t, entry.compare) && t.lot ? '编号、采购人和标包一致，请核实原文' : '请核对编号、采购人和标包，名称相似不代表同一项目'}</b>
            <p>原线索　{[entry.compare.title, entry.compare.code, entry.compare.buyer, entry.compare.lot].filter(Boolean).join(' · ')}</p>
            <small>保存将新增一条线索，原线索保持不变。</small>
          </div>}
          <Tabs items={{ facts: '公告信息', research: '深挖与跟进' }} value={tab} change={value => {
            if (value === 'research') { setQuery(relatedQuery(t)); setMatches(undefined) }
            show(value)
          }} />
          {tab === 'facts' ? <>
            {!!gaps.length && <small className="warn">待补充　{gaps.join('、')}</small>}
            {entry.error && <div className="banner warn">{entry.error}</div>}
            <details open={expanded} onToggle={e => expand(e.currentTarget.open)}>
              <summary>{entry.text ? '查看提取依据' : '粘贴公开公告正文'}</summary>
              <div className="stack">
                <textarea aria-label="公告正文" rows={7} maxLength={50000} value={raw}
                  placeholder="可含标题、项目编号、采购人、预算、截止时间或中标结果。原文只用于本次提取。"
                  onChange={e => paste(e.target.value)} />
                <div className="bar">
                  <small>{entry.truncated ? '已截取前 5 万字，请核对原文。' : '不保存整篇正文。'}</small>
                  <button type="button" className="btn" disabled={!raw.trim()} onClick={extract}>提取空白字段</button>
                </div>
              </div>
            </details>
            <div className="cols">
              <Field label="公告类型">
                <select value={t.kind} onChange={e => {
                  const kind = e.target.value as TenderDraft['kind']
                  change({ kind, supplier: kind === 'award' ? t.supplier : '', deadline: hasDeadline(kind) ? t.deadline : '' })
                }}>
                  {Object.entries(tenderKinds).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
                </select>
              </Field>
              {field('published', '发布日期', '', 'date')}
            </div>
            {field('title', '公告标题', '必填，保留原公告名称')}
            {field('url', '公告原文链接', 'https://', 'url')}
            {!t.url && <small>缺少来源时请先核实原文，再据此跟进。</small>}
            {awards.length > 1 && t.kind === 'award' && <Field label="识别到多个中标条目，每次保存一个标包">
              <select value="" onChange={e => change(awards[Number(e.target.value)])}>
                <option disabled value="">选择本次要跟进的标包</option>
                {awards.map((v, i) => <option key={i} value={i}>{[v.lot, v.supplier, v.amount].filter(Boolean).join(' · ')}</option>)}
              </select>
            </Field>}
            <div className="cols">
              {field('source', '来源平台')}
              {field('projectName', '工程 / 采购项目名称')}
              {field('code', '项目编号')}
              {field('lot', '标段 / 标包', '多标包请分别保存')}
              {field('region', '项目地区')}
              {field('amount', t.kind === 'award' ? '中标金额' : t.kind === 'notice' ? '预算 / 最高限价' : '公告金额', '含单位，如 120 万元')}
            </div>
            {field('buyer', '采购人 / 招标人', '采购单位全称，不填代理机构')}
            {field('agency', '代理机构')}
            {(t.kind === 'candidate' || t.candidates) && notes('candidates', '候选单位', '保留排名，候选公示不能当作中标结果')}
            {t.kind === 'award' && field('supplier', '中标 / 成交单位', '正式结果中的企业全称')}
            {hasDeadline(t.kind) && field('deadline', '投标 / 响应截止时间（北京时间）', '', 'datetime-local')}
            {field('expected', '预计采购时间 / 工期 / 履约期限')}
            {notes('scope', t.kind === 'award' ? '中标方承接内容' : '采购需求与范围', '标的、交付内容和服务周期')}
            {notes('qualification', '资格与合作限制', '资质条件、联合体和分包限制，未核实可留空')}
            {notes('summary', '公告摘要', '原文披露的事实及待核实事项')}
            {field('channel', '公开商务渠道', '公司官网、供应商登记入口等，不填私人信息')}
            {t.references?.map((url, i) => <External key={i} href={url}>公告或附件 {i + 1}</External>)}
            <small>只记录公告公开的工作信息，请勿填写私人联系方式。</small>
            <DetailRows label="其他参与单位" rows={t.parties} fields={{ name: '单位名称', role: '参与角色' }}
              update={parties => change({ parties })} />
            <DetailRows label="公开工作联系人" rows={t.contacts} fields={{ name: '姓名', company: '所属单位', role: '项目角色', channel: '公开工作渠道' }}
              update={contacts => change({ contacts })} />
            <DetailRows label="补充字段" rows={t.extras} fields={{ name: '字段名称', value: '原文内容' }}
              update={extras => change({ extras })} />
          </> : <>
            <div className="stack tender-brief">
              <h3>{t.title || '请先填写公告信息'}{t.lot && ' · ' + t.lot}</h3>
              <p>{[t.code, t.buyer, t.supplier, t.amount, t.deadline && t.deadline.replace('T', ' ') + ' 截止'].filter(Boolean).join(' · ')}</p>
              {t.scope && <p>{t.scope}</p>}
              {t.qualification && <p>{t.qualification}</p>}
              {lead?.orderId && <small>由客户端 Agent 回传，请核对原文后跟进。{s.orders.some(o => o.id === lead.orderId)
                ? <a href={'#orders/' + lead.orderId} onClick={close}>查看执行单</a> : '执行记录已清理。'}</small>}
              {t.references?.map((url, i) => <External key={url} href={url}>关联公告 {i + 1}</External>)}
              {related.map(r => <div key={r.id}>
                同编号与标包 · {tenderKinds[r.kind]}　{r.supplier || r.title} {r.url && <External href={r.url}>原文</External>}
              </div>)}
            </div>
            {(lead?.orderId || t.buyerInfo) && notes('buyerInfo', '采购方研判', '采购需求、历史记录与待核实事项')}
            {t.kind === 'award' && (lead?.orderId || t.supplierInfo) && notes('supplierInfo', '中标方研判', '交付范围、历史业绩与合作可能')}
            <p>{t.kind === 'award'
              ? '核实中标方全称、交付范围和商务入口，再判断能提供哪些配套服务。'
              : t.kind === 'notice' ? '核对更正公告、报名期限和资格条件。已截止的项目可继续查中标方。'
              : '优先查正式结果与变更记录，候选单位仍需核实。'}</p>
            <div className="tools">{sources(t).map(([name, href]) => <External href={href} key={name}>{name}</External>)}</div>
            {!entry.compare && <details open={tracking} onToggle={e => track(e.currentTarget.open)}>
              <summary>追查同项目公告</summary>
              <div className="stack">
                <small>按项目名称查全国公共资源交易平台近三个月的首屏结果，可缩短关键词。请对照原文确认标包。</small>
                <div className="tools">
                  <select aria-label="追查业务类型" disabled={!!loading} value={query.sector}
                    onChange={e => { setQuery({ ...query, sector: e.target.value as '01' | '02' }); setMatches(undefined) }}>
                    <option value="02">政府采购</option><option value="01">工程建设</option>
                  </select>
                  <input className="grow" name="relatedTerm" aria-label="追查关键词" disabled={!!loading} maxLength={120} value={query.keyword}
                    onChange={e => { setQuery({ ...query, keyword: e.target.value }); setMatches(undefined) }} />
                  <button type="button" className="btn" disabled={!!loading || !query.keyword.trim()} onClick={findRelated}>
                    {loading === 'search' ? '查询中…' : '查关联公告'}
                  </button>
                </div>
                {matches?.length === 0 && <p>未找到其他公告，可换用项目简称。</p>}
                {matches?.map(row => <div className="list-line" key={row.url}>
                  <div className="grow">{row.title}<small>{[row.region, row.published, tenderKinds[row.kind]].filter(Boolean).join(' · ')}</small></div>
                  <button type="button" className="link" disabled={!!loading} onClick={() => compareNotice(row)}>
                    {loading === row.url ? '读取中…' : '提取对照'}
                  </button>
                </div>)}
              </div>
            </details>}
            <details>
              <summary>用 AI 深挖公开资料</summary>
              <div className="stack">
                <small>将项目资料和这条线索的指令交给可信的联网 AI，再粘贴回复末尾的 JSON。只预填下方研判字段，保存前请核实。</small>
                <button type="button" className="btn" disabled={!t.title.trim()} onClick={copy}><Copy />复制 AI 深挖指令</button>
                <textarea aria-label="AI 深挖结果" placeholder="粘贴 JSON" maxLength={10000} value={answer} onChange={e => setAnswer(e.target.value)} />
                <button type="button" className="btn" disabled={!answer.trim()} onClick={applyAnswer}>填入研判草稿</button>
              </div>
            </details>
            {notes('opportunity', t.kind === 'award' ? '合作切入点与依据' : '匹配依据与缺口', '结合我方服务，区分公告事实与待验证的判断')}
            {field('channel', '公开商务渠道', '公司官网、供应商登记入口等，不填私人信息')}
            {field('evidence', '佐证链接', '企业官网或其他公开来源', 'url')}
            {safeTenderLink(t.evidence) && <External href={t.evidence}>核对佐证</External>}
            {notes('nextStep', '下一步', '待核实的条件、拟洽谈内容或后续查证计划')}
            <Field label="跟进状态">
              <select value={t.status} onChange={e => change({ status: e.target.value as TenderDraft['status'] })}>
                {Object.entries(followStates).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
              </select>
            </Field>
          </>}
          {s.publicDebug && <small>测试站公开，请勿保存私人联系方式或内部资料。保存不会联系任何人。</small>}
        </div>
        {error && <div role="alert" className="banner warn tender-error">{error}</div>}
        <Submit cancel={close} disabled={!!loading}>{lead ? '保存修改' : '保存线索'}</Submit>
      </form>
    </Sheet>
  )
}

function DetailRows<T extends Record<string, string | undefined>>({ label, rows = [], fields, update }: {
  label: string; rows?: T[]; fields: Record<keyof T, string>; update: (rows: T[]) => void
}) {
  const keys = Object.keys(fields) as (keyof T)[]
  const extra = 'value' in fields
  return <div className="stack">
    <div className="bar"><b>{label}</b>
      <button type="button" className="link" disabled={rows.length >= (extra ? 20 : 50)}
        onClick={() => update([...rows, Object.fromEntries(keys.map(k => [k, ''])) as T])}>添加{label}</button>
    </div>
    {rows.map((row, i) => <div className="tender-party" key={i}>
      {keys.map(k => <Field key={String(k)} label={fields[k]}>
        <input value={row[k] ?? ''} maxLength={extra ? k === 'name' ? 40 : 1600 : 240}
          onChange={e => update(rows.map((v, j) => j === i ? { ...v, [k]: e.target.value } : v))} />
      </Field>)}
      <div className="bar"><button className="link" type="button" onClick={() => update(rows.filter((_, j) => j !== i))}>移除此行</button></div>
    </div>)}
  </div>
}
