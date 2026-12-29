import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { CalendarCheck, ArrowLeft, Building2, ChevronRight, ContactRound, FileStack, FolderKanban, Network, Search, Inbox, ListFilter } from 'lucide-react'
import type { IntakeView } from '../../packages/core/tender-intake'
import type { Project } from '../../packages/core/model'
import { tenderKinds, type TenderLead } from '../../packages/core/tenders'
import { companyKey, contactParties, type ContactParty, miningAgent, miningLevels, miningStates, miningTabs,
  type Association, type EngineeringWork, type Evidence, type MiningGraph, type MiningJob, type MiningTicket } from '../../packages/core/tender-mining'
import { api, localKey } from './api'
import { day, Empty, External, Field, go, Sheet, time, useApp } from './ui'
import { TenderEditor } from './tender-editor'
import { ContactFields, PartyBadge } from './tender-contact'
import './tender-mining.css'

type Tab = keyof typeof miningTabs
const icons = { tenders: FileStack, 'tenders-raw':Inbox, 'tenders-sort':ListFilter, 'tenders-works': FolderKanban, 'tenders-companies': Building2, 'tenders-people': ContactRound, 'tenders-mining': Network, 'tenders-daily': CalendarCheck }
const unique = (arr: (string | undefined)[]) => [...new Set(arr.filter(Boolean) as string[])]
const stamp = (at: number) => day(at) + ' ' + time(at)

export function MiningNav({ project }: { project: Project }) {
  const { route } = useApp()
  return <nav className="mining-nav" aria-label="招投标工作区">
    {(Object.keys(miningTabs) as Tab[]).map(k => {
      const Icon = icons[k]
      return <button type="button" key={k} aria-pressed={route.tab === k} onClick={() => go('projects', project.id, k)}>
        <Icon />{miningTabs[k]}
      </button>
    })}
  </nav>
}

function Handoff({ ticket, job }: { ticket: MiningTicket; job: MiningJob }) {
  const { notify } = useApp()
  const file = 'mining-' + ticket.id + '.json'
  const prompt = (job.profile?'请使用 Hermes profile '+job.profile+' 和 beacon-tender-mining。':'')+'请执行 Beacon 专用挖掘任务 ' + job.id + '。仅在本任务独立目录使用 node beacon-mining.cjs ' + file +
    ' claim 读取 brief.json，按 guide、reportFormat 和任务区域时限查内部线索与公开网页。需要查询同项目历史时用同一命令将 claim 换为 lookup 关键词。' +
    '只写 result.json，使用同一命令将 claim 换为 report 进行一次回传。不要展示连接文件内容，不要调用收集工具，不登录、不联系、不派单、不改日报。'
  return <div className="stack">
    <h3>交给「{job.agent}」执行</h3>
    <p>将连接文件和工具放在同一个独立目录，再把指令交给该智能体。连接仅限本任务，48 小时内有效。请勿公开或转发连接文件。</p>
    <div className="tools">
      <a className="btn" href={'data:application/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(ticket))} download={file}>下载连接文件</a>
      <a className="btn" href="/beacon-mining.cjs" download>下载挖掘工具</a>
    </div>
    <textarea aria-label="挖掘执行指令" rows={6} readOnly value={prompt} />
    <button className="primary" onClick={async () => {
      try { await navigator.clipboard.writeText(prompt); notify('已复制挖掘指令') } catch { notify('请选中上方指令复制') }
    }}>复制执行指令</button>
  </div>
}

export function StartMining({ project, rows: all, refresh }: { project: Project; rows: TenderLead[]; refresh?: () => void }) {
  const [rows,setRows]=useState<TenderLead[]>([])
  const [open, show] = useState(false)
  const [selected, choose] = useState<string[]>([])
  const [job, setJob] = useState<MiningJob>()
  const [token, setToken] = useState('')
  const [error, fail] = useState('')
  const [busy, wait] = useState(false)
  const [term, search] = useState('')
  const visible = rows.filter(t => [t.title, t.buyer, t.code, t.region, t.source].join(' ').includes(term.trim()))
  const close = () => {
    if (busy) return
    show(false)
    if (job) { refresh?.(); go('projects', project.id, 'tenders-mining') }
  }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy) return
    const form = Object.fromEntries(new FormData(e.currentTarget))
    wait(true)
    fail('')
    try {
      const next = await api<MiningJob>('tenders/mining/start', {
        ...form, profile:'xiansuowajue', months: Number(form.months), token, projectId: project.id, leadIds: selected,
      })
      setJob(next)
      try { sessionStorage.setItem('mining.' + next.id, token) } catch { /* 仍可下载一次 */ }
    } catch (e) { fail((e as Error).message) }
    finally { wait(false) }
  }
  return <>
    <button className="primary" disabled={busy||!all.length} onClick={async () => {
      wait(true)
      try {
        const pool=await api<IntakeView>('tenders/intake/read',{projectId:project.id})
        const leads=new Map(all.map(t=>[t.id,t]))
        setRows(pool.entries.filter(f=>!f.pending&&f.verdict?.relevant&&f.verdict.value==='high'&&leads.has(f.id))
          .map(f=>({...leads.get(f.id)!,...f.data})))
        setJob(undefined); search(''); setToken(localKey() + localKey()); fail(''); choose([])
      } catch(e){fail((e as Error).message);setRows([])}
      finally{wait(false);show(true)}
    }}><Network />新建挖掘任务</button>
    {open && <Sheet title={job ? '任务已创建' : '新建挖掘任务'} close={close}>
      {job ? <div className="pad stack"><Handoff ticket={connection(job, token)} job={job} />
        <button className="btn" onClick={close}>查看挖掘任务</button></div> :
        <form onSubmit={submit}>
          <div className="pad stack">
            <Field label="任务名称"><input required maxLength={160} name="name" defaultValue={project.name + ' · 线索深度挖掘'} /></Field>
            <Field label="执行智能体 · xiansuowajue"><input name="agent" readOnly value={miningAgent} /></Field>
            <small>仅列出已整理且标为「有价值」的线索。<a href={'#projects/'+project.id+'/tenders-sort'} onClick={close}>查看线索整理</a></small>
            <div className="cols">
              <Field label="重点区域"><input name="region" maxLength={100} required defaultValue={rows[0]?.region.match(/^.{2,5}?[省市区]/)?.[0] || '全国'} /></Field>
              <Field label="历史追溯（月）"><input name="months" type="number" required min={1} max={60} defaultValue="24" /></Field>
            </div>
            <div className="bar"><b>已选 {selected.length} / {rows.length} 条线索</b><div className="tools">
              <button type="button" className="link" onClick={() => choose(visible.map(t => t.id))}>选择全部匹配项</button>
              <button type="button" className="link" onClick={() => choose([])}>清空</button>
            </div></div>
            <input type="search" aria-label="筛选待挖掘线索" placeholder="搜索标题、采购方、编号或地区" value={term} onChange={e => search(e.target.value)} />
            <div className="mining-choice">{visible.map(t => <label key={t.id}>
              <input type="checkbox" checked={selected.includes(t.id)} onChange={e => choose(e.target.checked ? [...selected, t.id] : selected.filter(id => id !== t.id))} />
              <span>{t.title}<small>{[tenderKinds[t.kind], t.lot, t.published].filter(Boolean).join(' · ')}</small></span>
            </label>)}</div>
            <small>每批最多 100 条。只整理所选线索，沿参与单位向外查一层。创建后手动交给智能体，原公告和日报保留。</small>
            {error && <p className="warn" role="alert">{error}</p>}
          </div>
          <footer className="actions"><button className="btn" type="button" onClick={close}>取消</button>
            <button className="primary" disabled={busy || !selected.length || selected.length > 100}>创建挖掘任务</button></footer>
        </form>}
    </Sheet>}
  </>
}
const connection = (job: MiningJob, token: string): MiningTicket => ({
  id: job.id, token, endpoint: location.origin + '/api/tenders/mining/agent',
})

type Focus = { type: 'work' | 'company' | 'contact' | 'job'; id: string }
function byKey(edges: Association[], key: (a: Association) => string | undefined) {
  const groups = new Map<string, Association[]>()
  for (const a of edges) {
    const k = key(a)
    if (!k) continue
    if (!groups.has(k)) groups.set(k, [])
    groups.get(k)!.push(a)
  }
  return groups
}
const personLabel = (a: Association) => a.person || a.department || a.company + ' · 单位渠道'
const roleLabel = (a: Association) => ['pending','conflict'].includes(a.evidence.level)
  ? a.role + '（' + miningLevels[a.evidence.level] + '）' : a.role
const contactHint = (a: Association) => a.mobile || (a.channel ? /^https?:\/\//.test(a.channel) ? '公开入口' : a.channel
  : a.evidence.date ? a.evidence.date + ' 公告' : '见来源')
function indexGraph(data: MiningGraph) {
  return { works: new Map(data.works.map(w => [w.id, w])), jobs: new Map(data.jobs.map(j => [j.id, j])),
    orgs: byKey(data.associations, a => companyKey(a.company)), people: byKey(data.associations, a => a.contact),
    roles: byKey(data.associations, a => a.work) }
}
type Index = ReturnType<typeof indexGraph>
type Row = { focus: Focus; name: string; tags: string[]; parties?: ContactParty[]; extra: string; search: string; count: number }
const partiesFor = (group: Association[]) => [...new Set(group.map(a => a.party || 'unknown'))]
const categories = (row: Row) => [...(row.parties || []).map(p => contactParties[p]), ...row.tags]
function directory(index: Index, tab: Tab): Row[] {
  if (tab === 'tenders-mining') return [...index.jobs.values()].map(j => ({
    focus: { type: 'job', id: j.id }, name: j.name, tags: [miningStates[j.state], j.agent, j.region, j.count + ' 条原始线索'],
    extra: stamp(j.created), search: [j.summary, j.review?.summary].join(' '), count: j.created,
  }))
  if (tab === 'tenders-works') return [...index.works.values()].map(w => {
    const notices = w.purchases.flatMap(p => p.notices)
    const edges = index.roles.get(w.id) || []
    return { focus: { type: 'work', id: w.id }, name: w.name,
      tags: unique([w.relatedTo ? '延伸工程' : w.region, ...notices.map(n => tenderKinds[n.kind]),
        ...w.notes.filter(n => n.level === 'pending' || n.level === 'conflict').map(n => miningLevels[n.level])]),
      extra: unique(edges.map(a => a.company)).length + ' 家单位 · ' + (notices.length ? notices.length + ' 条线索' : w.notes.length + ' 条证据'),
      search: [...edges.flatMap(a => [a.company, a.person, a.role]), ...w.purchases.flatMap(p => [p.code, p.lot]),
        ...notices.map(n => n.title), ...w.notes.flatMap(n => [n.title, n.detail])].join(' '),
      count: notices.length } satisfies Row
  }).sort((a,b) => b.count - a.count)
  const isPerson = tab === 'tenders-people'
  return [...(isPerson ? index.people : index.orgs)].map(([id, group]): Row => {
    const a = group[0], works = unique(group.map(r => r.work))
    const channels = unique(group.map(r => r.contact))
    return { focus: { type: isPerson ? 'contact' : 'company', id }, name: isPerson ? personLabel(a) : a.company,
      parties: isPerson ? partiesFor(group) : undefined,
      tags: unique([...(isPerson && a.person ? [a.company] : []), ...group.map(roleLabel)]),
      extra: (works.length ? works.length + ' 项工程' : '单位通用') + ' · ' + (isPerson ? contactHint(a) : channels.length + ' 个联系入口'),
      search: [a.company, ...works.map(k => index.works.get(k)?.name), ...group.flatMap(e => [e.person, e.position, e.channel, e.mobile, e.address])].join(' '),
      count: works.length }
  }).sort((a,b) => b.count - a.count)
}

function Source({ item }: { item: Evidence }) {
  return <div className="mining-source">
    <div className="tools"><span className={'mining-level ' + item.level}>{miningLevels[item.level]}</span>
      <small>{item.origin === 'review' ? '来源复核' : item.origin === 'web' ? '联网挖掘' : '库内资料'}{item.date && ' · ' + item.date}　{day(item.at)} 收录</small>
    </div>
    <p>{item.detail}</p>
    {item.links.map((url,i) => <External key={url} href={url}>{i ? '来源 ' + (i + 1) : item.title}</External>)}
  </div>
}

function WorkDetail({ w, index, visit, view }: { w: EngineeringWork; index: Index; visit: (f: Focus) => void; view: (id: string) => void }) {
  const group = index.roles.get(w.id) || []
  const orgs = byKey(group, a => companyKey(a.company))
  const contacts = byKey(group, a => a.contact)
  return <>
    {w.relatedTo && <button className="link" onClick={() => visit({type:'work',id:w.relatedTo!})}>关联自 {index.works.get(w.relatedTo)?.name}</button>}
    {w.notes.slice(0,1).map(n => <Source item={n} key={n.lead} />)}
    <h3>参与单位 · {orgs.size}</h3>
    {[...orgs].map(([id, edges]) => <button className="mining-related" key={id} onClick={() => visit({type:'company', id})}>
      <span>{edges[0].company}<small>{unique(edges.map(roleLabel)).join(' · ')}</small></span><ChevronRight /></button>)}
    {!!contacts.size && <><h3>联系人与渠道 · {contacts.size}</h3>
      {[...contacts].map(([id,[a]]) => <button className="mining-related" key={id} onClick={() => visit({type:'contact',id})}>
        <span><PartyBadge party={a.party}/>{personLabel(a)}<small>{a.person && a.company+' · '}{roleLabel(a)}　{contactHint(a)}</small></span><ChevronRight /></button>)}</>}
    {w.purchases.map((p,i) => <section className="mining-purchase" key={i}>
      <h3>{[p.code || '采购事项 ' + (i+1), p.lot].filter(Boolean).join(' · ')}</h3>
      {p.buyer && <p>{p.buyer}</p>}
      {p.notices.map(n => <div className="mining-event" key={n.id}>
        <small>{n.published || '日期待核实'}　{tenderKinds[n.kind]}</small>
        <button className="link" onClick={() => view(n.id)}>{n.title}</button>
        {n.amount && <p>{n.amount}</p>}
        {n.scope && <p>{n.scope}</p>}
        {n.url && <External href={n.url}>公告原文</External>}
      </div>)}
    </section>)}
    {w.notes.slice(1).map((n,i) => <Source key={i} item={n} />)}
    {w.notes[0] && <button className="link" onClick={() => visit({type:'job', id:w.notes[0].job})}>查看本轮挖掘报告</button>}
  </>
}


function ProfileDetail({ group, index, isPerson, visit }: {
  group: Association[]; index: Index; isPerson: boolean; visit: (f: Focus) => void
}) {
  const org = group[0]
  const contacts = byKey(group, e => e.contact)
  const works = byKey(group, e => e.work)
  const proof = new Map(group.map(a => [a.evidence.lead + a.evidence.detail + a.evidence.links.join(), a.evidence]))
  return <>
    {isPerson && <div className="stack">
      <div>{partiesFor(group).map(p=><PartyBadge key={p} party={p}/>)}</div>
      <button className="link" onClick={() => visit({ type:'company',id:companyKey(org.company) })}>{org.company}<ChevronRight /></button>
      <p>{[org.department, roleLabel(org), org.channel].filter(Boolean).join(' · ')}</p>
      <ContactFields contact={org}/>
      {!org.person && <small>公开单位渠道，未指认具体个人。</small>}
    </div>}
    {works.size ? <h3>关联工程 · {works.size}</h3> : <small>仅用于该单位的公开业务咨询，未指定具体工程。</small>}
    {[...works].map(([id, edges]) => <button key={id} className="mining-related" onClick={() => visit({type:'work', id})}>
      <span>{isPerson&&partiesFor(edges).map(p=><PartyBadge key={p} party={p}/>)}{index.works.get(id)?.name}<small>{unique(edges.map(roleLabel)).join(' · ')}</small></span><ChevronRight /></button>)}
    {!isPerson && !!contacts.size && <><h3>联系人与渠道 · {contacts.size}</h3>
      {[...contacts].map(([id,edges]) => <button className="mining-related" key={id} onClick={() => visit({type:'contact', id})}>
        <span>{partiesFor(edges).map(p=><PartyBadge key={p} party={p}/>)}{personLabel(edges[0])}<small>{roleLabel(edges[0])}　{contactHint(edges[0])}</small></span><ChevronRight /></button>)}</>}
    <h3>关联依据 · {proof.size}</h3>
    {[...proof.values()].sort((a,b) => b.origin.localeCompare(a.origin)).map((v,i) => <Source item={v} key={i} />)}
  </>
}

function JobDetail({ job, index, visit, stop, isolate }: { job: MiningJob; index: Index; visit: (f: Focus) => void; stop: () => void; isolate: () => void }) {
  const active = job.state === 'waiting' || job.state === 'running'
  let token: string | null = null
  try { token = sessionStorage.getItem('mining.' + job.id) } catch { /* 其他会话不显示连接凭据 */ }
  const works = [...index.works.values()].filter(w => w.notes.some(n => n.job === job.id))
  return <>
    <p>{[miningStates[job.state], job.agent, job.region, '近 ' + job.months + ' 个月'].join(' · ')}</p>
    <small>创建于 {stamp(job.created)}{job.started && '　领取于 ' + stamp(job.started)}{job.ended && '　结束于 ' + stamp(job.ended)}</small>
    {job.summary && <>
      <b>{job.count} 条线索 · {job.review?.works ?? job.works} 个工程分组 · {job.review?.findings ?? job.findings} 条查证记录</b>
      <p className="mining-summary">{job.review?.summary || job.summary}</p>
      {job.review && <>
        <div className="mining-source"><b>复核记录 · {stamp(job.review.at)}</b><p>{job.review.reason}</p></div>
        <details><summary>智能体原始报告 · 复核前</summary>
          <small>{job.works} 组 · {job.findings} 条外部资料 · {job.sources} 个来源</small>
          <p className="mining-summary">{job.summary}</p>
        </details>
      </>}
      <button className="btn" onClick={isolate}>只查看本批档案</button>
      {works.map(w => <button className="mining-related" key={w.id} onClick={() => visit({type:'work', id:w.id})}>
        <span>{w.name}</span><ChevronRight /></button>)}
    </>}
    {active && (token ? <Handoff ticket={connection(job, token)} job={job} /> : <small>连接文件仅提供给创建任务的浏览器会话。</small>)}
    {active && <button className="btn red" onClick={stop}>停止接收本任务回报</button>}
  </>
}

export function MiningWorkspace({ project, rows, tab }: { project: Project; rows: TenderLead[]; tab: Tab }) {
  const [graph, setGraph] = useState<MiningGraph>()
  const [reload, bump] = useState(0)
  const [term, search] = useState('')
  const [filter, filterBy] = useState('')
  const [batch, setBatch] = useState('')
  const [trail, navigate] = useState<Focus[]>([])
  const [lead, open] = useState<TenderLead>()
  const [error, fail] = useState('')
  const { notify } = useApp()
  const latest = trail.at(-1)
  const refresh = () => bump(n => n + 1)
  const visit = (item: Focus) => navigate(old => [...old.slice(-15), item])
  const isJobs = tab === 'tenders-mining'
  const jobId = isJobs ? '' : batch
  useEffect(() => { search(''); filterBy(''); navigate([]); open(undefined) }, [tab])
  useEffect(() => {
    let cancelled = false
    let timer: number | undefined
    async function load() {
      try {
        const data = await api<MiningGraph>('tenders/mining/read', { projectId: project.id, jobId: jobId || undefined })
        if (cancelled) return
        setGraph(data); fail('')
        if (data.jobs.some(j => j.state === 'running' || j.state === 'waiting')) timer = window.setTimeout(load, 8000)
      } catch (e) { if (!cancelled) fail((e as Error).message) }
    }
    void load()
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [project.id, reload, tab, jobId])
  const index = useMemo(() => graph && indexGraph(graph), [graph])
  const list = useMemo(() => index ? directory(index, tab) : [], [index, tab])
  const matches = list.filter(r => (!filter || categories(r).includes(filter)) &&
    [r.name, r.search, r.extra, ...categories(r)].join(' ').toLowerCase().includes(term.trim().toLowerCase()))
  const work = latest?.type === 'work' && index?.works.get(latest.id)
  const group = latest && (latest.type === 'contact' ? index?.people : latest.type === 'company' ? index?.orgs : null)?.get(latest.id)
  const job = latest?.type === 'job' && index?.jobs.get(latest.id)
  const heading = work ? work.name : group ? latest?.type === 'contact' ? personLabel(group[0]) : group[0].company : job ? job.name : ''
  async function stop() {
    if (!job || !confirm('停止后已发出的任务连接将失效，确定停止接收回报？')) return
    try {
      await api('tenders/mining/stop', { projectId: project.id, jobId: job.id })
      navigate([]); refresh()
    } catch (e) { notify((e as Error).message) }
  }
  const named = [...index?.people.values() || []].filter(v => v[0].person).length
  return <section className="stack tenders">
    <MiningNav project={project} />
    <div className="bar">
      <h3>{miningTabs[tab]} · {list.length}</h3>
      <div className="tools"><button className="link" onClick={refresh}>刷新档案</button>
        <StartMining project={project} rows={rows} refresh={refresh} /></div>
    </div>
    {error && <p role="alert" className="warn">{error}</p>}
    {jobId && <div className="bar"><small>当前批次　{index?.jobs.get(jobId)?.name}</small>
      <button className="link" onClick={() => { setBatch(''); filterBy(''); search('') }}>查看全部批次</button></div>}
    {!graph && !error && <p>正在读取挖掘成果…</p>}
    {graph && !!list.length && <>
      <div className="tools mining-filter">
        <label className="grow"><Search /><input type="search" aria-label="搜索挖掘成果" value={term}
          placeholder="搜索工程、单位、角色或联系人" onChange={e => search(e.target.value)} /></label>
        <select aria-label="分类筛选" value={filter} onChange={e => filterBy(e.target.value)}>
          <option value="">全部分类</option>
          {unique(list.flatMap(categories)).map(v => <option key={v}>{v}</option>)}
        </select>
      </div>
      {tab === 'tenders-people' && <small>{named} 条有姓名或称呼的工作联系记录 · {list.length - named} 条单位渠道。同名记录须按公告核对身份。</small>}
      <div>{matches.map(r => <button className="mining-row" key={r.focus.id} onClick={() => visit(r.focus)}>
        <span className="grow">{r.parties?.map(p=><PartyBadge key={p} party={p}/>)}<b>{r.name}</b><span className="mining-tags">{r.tags.map(t => <span key={t}
          className={t === '待核实' ? 'mining-level pending' : t === '存在冲突' ? 'mining-level conflict' : undefined}>{t}</span>)}</span></span>
        <small>{r.extra}</small><ChevronRight />
      </button>)}</div>
    </>}
    {graph && !matches.length && <Empty>{list.length ? '未找到匹配的档案' : isJobs ? '选择已有线索创建首个挖掘任务。' :
      '暂无挖掘成果。智能体提交报告后，关联档案将显示在这里。'}</Empty>}
    {index && latest && heading && <Sheet title={miningTabs[latest.type === 'company' ? 'tenders-companies' :
      latest.type === 'contact' ? 'tenders-people' : latest.type === 'work' ? 'tenders-works' : 'tenders-mining']} close={() => navigate([])}>
      <div className="pad stack mining-detail" key={trail.length + latest.id}>
        {trail.length > 1 && <button className="link" onClick={() => navigate(trail.slice(0,-1))}><ArrowLeft />返回上一级</button>}
        <h2>{heading}</h2>
        {work && <WorkDetail w={work} index={index} visit={visit} view={id => {
          const row = rows.find(t => t.id === id)
          if (row) open(row)
          else notify('原线索已移除，可查阅保留的公告原文')
        }} />}
        {group && <ProfileDetail group={group} index={index} visit={visit} isPerson={latest.type === 'contact'} />}
        {job && <JobDetail job={job} index={index} visit={visit} stop={stop} isolate={() => {
          setBatch(job.id); navigate([]); filterBy(''); search(''); go('projects', project.id, 'tenders-works')
        }} />}
      </div>
    </Sheet>}
    {lead && <TenderEditor project={project} entry={{ lead }} close={() => open(undefined)} />}
  </section>
}
