import { useState } from 'react'
import { ChevronRight, ClipboardPaste, Clock3, Folder, Layers, MapPin, Plus, Search } from 'lucide-react'
import type { Project } from '../../packages/core/model'
import {
  followStates, periods, provinces, tenderGaps, tenderKinds, tradeLink,
  type Notice, type TenderLead, type TenderQuery, type TenderResults,
} from '../../packages/core/tenders'
import { api } from './api'
import { DataTabs } from './contacts'
import { day, Empty, External, Field, go, Heading, useApp } from './ui'
import { loadTenderEntry, TenderEditor, type TenderEntry } from './tender-editor'
import { TenderReports } from './tender-reports'
import { MiningNav, MiningWorkspace } from './tender-mining'
import { Intake } from './tender-intake'
import { Daily } from './tender-daily'
import { miningTabs } from '../../packages/core/tender-mining'
import './tenders.css'

export function ProvinceOptions() {
  return <><option value="">全国</option>
    {Object.entries(provinces).map(([id, name]) => <option key={id} value={id}>{name}</option>)}</>
}

function initialQuery(project: Project): TenderQuery {
  return {
    sector: '02', stage: 'all', province: project.tenderProvince || '', industry: project.tenderIndustry || '',
    keyword: project.keywords[0] || '', period: '03', page: 1,
  }
}

export function TenderWorkspace({ project, saved }: { project: Project; saved: boolean }) {
  const { s, edit, route } = useApp()
  const [q, setQuery] = useState(() => initialQuery(project))
  const [results, setResults] = useState<TenderResults>()
  const [entry, open] = useState<TenderEntry>()
  const [loading, setLoading] = useState('')
  const [error, setError] = useState('')
  const rows = (s.tenders || []).filter(t => t.projectId === project.id)
  const tasks = s.tasks.filter(t => !t.archived && t.projectId === project.id && t.kind === 'tender_research')
  function change(patch: Partial<TenderQuery>) {
    setQuery({ ...q, ...patch, page: 1 })
    setResults(undefined)
    setError('')
  }
  async function search(page: number) {
    if (loading) return
    const query = { ...q, page }
    setLoading('search')
    setError('')
    try {
      const data = await api<TenderResults>('tenders/search', { ...query, projectId: project.id })
      setResults(data)
      setQuery(query)
    } catch (e) {
      setError((e as Error).message)
    } finally { setLoading('') }
  }
  async function read(notice: Notice) {
    if (loading) return
    setLoading(notice.url)
    open(await loadTenderEntry(project.id, notice))
    setLoading('')
  }
  const paste = <button className="btn" disabled={!!loading} onClick={() => open({})}><ClipboardPaste />粘贴公告</button>
  const tab = route.tab || ''
  if(saved&&tab==='tenders-daily') return <section className="stack tenders">
    <MiningNav project={project}/><Daily key={project.id} projectId={project.id}/>
  </section>
  if(saved&&(tab==='tenders-raw'||tab==='tenders-sort')) return <section className="stack tenders">
    <MiningNav project={project}/><Intake key={project.id+tab} project={project} rows={rows} raw={tab==='tenders-raw'}/>
  </section>
  if (saved && tab !== 'tenders' && Object.hasOwn(miningTabs, tab))
    return <MiningWorkspace project={project} rows={rows} tab={tab as keyof typeof miningTabs} />
  return (
    <section className="stack tenders">
      {saved && <MiningNav project={project} />}
      <div className="bar">
        <h3>{saved ? '招投标线索 · ' + rows.length : '全国公共资源交易平台'}</h3>
        <div className="tools">
          <button className="btn" onClick={() => go('projects', project.id, saved ? 'search' : 'tenders')}>
            {saved ? '搜索公告' : '返回线索库'}
          </button>
          {saved ? <button className="btn" onClick={() => edit({ type: 'task', kind: 'tender_research', projectId: project.id })}>
            <Plus />新建收集任务
          </button> : paste}
          {saved && <button className="primary" onClick={()=>go('projects',project.id,'tenders-raw')}>多来源采集</button>}
        </div>
      </div>
      {saved ? (
        <>
          {!!tasks.length && <small>本项目有 {tasks.length} 个招投标线索收集任务。<a href={'#projects/' + project.id + '/overview'}>管理项目任务</a></small>}
          <TenderList rows={rows} project={project} />
        </>
      ) : <>
        <form onSubmit={e => { e.preventDefault(); void search(1) }}>
          <fieldset className="tender-query" disabled={!!loading}>
            <Field label="业务类型">
              <select value={q.sector} onChange={e => change({ sector: e.target.value as TenderQuery['sector'] })}>
                <option value="02">政府采购</option><option value="01">工程建设</option>
              </select>
            </Field>
            <Field label="公告阶段">
              <select value={q.stage} onChange={e => change({ stage: e.target.value as TenderQuery['stage'] })}>
                <option value="all">全部阶段</option>
                {Object.entries(tenderKinds).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
              </select>
            </Field>
            <Field label="发布时间">
              <select value={q.period} onChange={e => change({ period: e.target.value as TenderQuery['period'] })}>
                {Object.entries(periods).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
              </select>
            </Field>
            <Field label="行业">
              <input placeholder="如 医疗" maxLength={60} value={q.industry} onChange={e => change({ industry: e.target.value })} />
            </Field>
            <Field label="地区">
              <select value={q.province} onChange={e => change({ province: e.target.value })}><ProvinceOptions /></select>
            </Field>
            <Field label="关键词">
              <input type="search" placeholder="如 设备维保" maxLength={120} value={q.keyword}
                onChange={e => change({ keyword: e.target.value })} />
            </Field>
            <div className="bar">
              <div className="tools">
                {project.keywords.slice(0, 5).map((word, i) =>
                  <button type="button" key={i} className="link" onClick={() => change({ keyword: word })}>{word}</button>)}
                <button type="button" className="muted" onClick={() => change(initialQuery(project))}>重置</button>
              </div>
              <button className="primary" type="submit"><Search />{loading === 'search' ? '正在搜索…' : '搜索公告'}</button>
            </div>
          </fieldset>
        </form>
        <div className="bar tender-hint">
          <small>已填关键词时，行业在当页匹配。采购公告和中标结果由平台筛选，其他阶段按本页标题识别。可翻页或粘贴其他来源的公告。</small>
          <External href={tradeLink(q)}>前往原站</External>
        </div>
        {error && <p className="banner warn" role="alert">{error}</p>}
        {results && <>
          <div className="bar">
            <h3>本页匹配 {results.rows.length} / {results.scanned} 条</h3>
            <small>第 {q.page} 页</small>
          </div>
          {!results.rows.length && <Empty>{results.scanned ? '本页没有匹配条件的公告，可放宽条件或翻页。' :
            '没有找到相关公告，可放宽地区或发布时间。'}</Empty>}
          <div>
            {results.rows.map(notice => {
              const stored = rows.filter(t => t.url === notice.url)
              return (
                <article className="list-line" key={notice.url}>
                  <div className="grow">
                    <b>{notice.title}</b>
                    <small>{[tenderKinds[notice.kind], notice.region, notice.published, stored.length ? '已收录 ' + stored.length + ' 条' : '']
                      .filter(Boolean).join(' · ')}</small>
                  </div>
                  <div className="tools">
                    <External href={notice.url}>原文</External>
                    <button className="btn" disabled={!!loading} onClick={() => void read(notice)}>
                      {loading === notice.url ? '读取中…' : stored.length ? '查看其他标包' : '提取线索'}
                    </button>
                  </div>
                </article>
              )
            })}
          </div>
          <div className="tools tender-pages">
            <button className="btn" disabled={!!loading || q.page === 1} onClick={() => void search(q.page - 1)}>上一页</button>
            第 {q.page} 页
            <button className="btn" disabled={!!loading || !results.hasMore} onClick={() => void search(q.page + 1)}>下一页</button>
          </div>
        </>}
        {!error && !results && !loading && <div className="tender-intro">
          <div><h3>找直接采购机会</h3><p>看采购范围、预算、资格要求和响应截止时间。</p></div>
          <div><h3>找中标方合作</h3><p>按标包核实中标单位，再查业务范围和公开合作渠道。</p></div>
        </div>}
      </>}
      {!saved && entry && <TenderEditor project={project} entry={entry} close={() => open(undefined)} />}
    </section>
  )
}

export function TenderData() {
  const { s, projectId, route } = useApp()
  const date = route.tab?.match(/^tenders-(\d{4}-\d\d-\d\d)$/)?.[1]
  const rows = (s.tenders || []).filter(t => (!projectId || t.projectId === projectId) && (!date || day(t.found ?? t.updated) === date))
  return <>
    <Heading title="数据中心" sub={rows.length + ' 条招投标线索'}>
      <button className="btn" onClick={() => go('projects', projectId)}>前往项目</button>
    </Heading>
    <DataTabs />
    {date && <div className="bar">{date} 新增 <a href="#data//tenders">查看全部招投标线索</a></div>}
    <TenderList key={projectId} rows={rows} />
  </>
}

function TenderList({ rows, project }: { rows: TenderLead[]; project?: Project }) {
  const { s } = useApp()
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState('')
  const [status, setStatus] = useState('')
  const [lead, select] = useState<TenderLead>()
  const [taskId, byTask] = useState('')
  const byOrder = new Map<string,{id:string;name:string}>(s.orders.filter(o => o.task.kind === 'tender_research').map(o => [o.id, o.task]))
  for (const r of s.archivedResults || []) if (r.kind==='tender_research') byOrder.set(r.id,{id:r.taskId,name:r.taskName})
  const projects = new Map(s.projects.map(p => [p.id, p]))
  const sources = new Map<string, string>()
  const byId = new Map(s.tasks.map(t => [t.id, t]))
  for (const row of rows) {
    const original = row.orderId && byOrder.get(row.orderId)
    const customer = projects.get(row.projectId)
    for (const taskId of [...(row.sourceTasks || []), ...(original ? [original.id] : [])]) {
      if (sources.has(taskId)) continue
      const name = byId.get(taskId)?.name || (original && original.id === taskId && original.name) || '历史任务'
      sources.set(taskId, !project && customer ? customer.name + ' · ' + name : name)
    }
  }
  const selected = lead && projects.get(lead.projectId)
  const term = query.trim().toLowerCase()
  const matches = rows.filter(t => (!kind || t.kind === kind) && (!status || t.status === status ||
    (status === 'incomplete' && tenderGaps(t).length > 0) || (status === 'repeat' && (t.reportCount || 0) > 1)) &&
    (!taskId || (taskId === 'manual' ? !t.orderId : t.sourceTasks?.includes(taskId) || t.orderId && byOrder.get(t.orderId)?.id === taskId)) &&
    (!term || [t.title, t.code, t.region, t.buyer, t.supplier, t.buyerInfo, t.supplierInfo, t.lot, t.scope, t.opportunity, projects.get(t.projectId)?.name,
      t.source, t.projectName, t.agency, t.candidates, t.summary, t.amount, t.expected, t.nextStep,
      ...[...t.parties || [], ...t.contacts || [], ...t.extras || []].flatMap(v => Object.values(v))]
      .some(v => v?.toLowerCase().includes(term))))
  return <div className="stack tenders tender-list">
    <div className="tender-filters">
      <input type="search" aria-label="搜索招投标线索" placeholder="搜标题、编号、地区或单位"
        value={query} onChange={e => setQuery(e.target.value)} />
      {!!sources.size && <select className="tender-source" aria-label="收集任务筛选" value={taskId} onChange={e => byTask(e.target.value)}>
        <option value="">全部来源</option>
        {[...sources].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        <option value="manual">手动收录</option>
      </select>}
      <select aria-label="线索类型" value={kind} onChange={e => setKind(e.target.value)}>
        <option value="">全部类型</option>
        {Object.entries(tenderKinds).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
      </select>
      <select aria-label="跟进状态筛选" value={status} onChange={e => setStatus(e.target.value)}>
        <option value="">全部状态</option>
        <option value="incomplete">待补充</option>
        <option value="repeat">多次回报</option>
        {Object.entries(followStates).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
      </select>
    </div>
    {!!rows.length && (term || taskId || kind || status) && <small role="status">匹配 {matches.length} / {rows.length} 条线索</small>}
    {!matches.length && <Empty>{rows.length ? '没有匹配的线索' : '收集任务回传的线索会显示在这里。也可以搜索公开公告或粘贴已有公告。'}
    </Empty>}
    <div className="tender-results">
      {matches.map(t => {
        const p = projects.get(t.projectId)
        const gaps = tenderGaps(t)
        const origin = t.orderId ? 'Agent 回传' : '手动收录'
        const task = t.orderId && byOrder.get(t.orderId)
        const deadline = t.deadline && t.deadline.replace('T', ' ') + ' 截止'
        const expired = t.deadline && Date.parse(t.deadline + ':00+08:00') <= s.now
        return <article className="list-line tender-lead" key={t.id}>
          <h3>{p ? <button type="button" title={t.title} onClick={() => select(t)}>{t.title}</button> : t.title}</h3>
          {t.published && <time className="tender-date" dateTime={t.published}>{t.published}<span> 发布</span></time>}
          <div className="tender-tags">
            <span data-kind={t.kind}>{tenderKinds[t.kind]}</span>
            <span data-status={t.status}>{followStates[t.status]}</span>
            {!project && p && <span className="tender-project" title={p.name}><Folder />{p.name}</span>}
            {t.region && <span className="tender-region" title={t.region}><MapPin />{t.region}</span>}
            {t.lot && !t.title.includes(t.lot) && <span className="tender-lot" title={t.lot}><Layers />{t.lot}</span>}
            <span title={[t.source, task ? task.name : origin].filter(Boolean).join(' · ')}>{t.source || origin}</span>
            {deadline && <span className={expired ? undefined : 'tender-deadline'} title={deadline + '（北京时间）'}>
              <Clock3 />{expired ? '已截止' : deadline}
            </span>}
            {!!gaps.length && <span className="tender-missing" title={gaps.join('、')}>待补充 · {gaps.length}</span>}
          </div>
          <div className="tender-actions">
            {t.url && <External href={t.url}>原文</External>}
            {!!t.reportCount && <TenderReports projectId={t.projectId} leadId={t.id} count={t.reportCount} />}
            {p ? <button className="link" type="button" onClick={() => select(t)}>查看线索<ChevronRight /></button> : <small>原项目已移除</small>}
          </div>
        </article>
      })}
    </div>
    {lead && selected && <TenderEditor project={selected} entry={{ lead }} close={() => select(undefined)} />}
  </div>
}
