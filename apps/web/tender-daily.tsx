import {useEffect,useState,type FormEvent} from 'react'
import {CalendarCheck,ChevronDown,Plus,RefreshCw} from 'lucide-react'
import {intakeStates,tenderRoles} from '../../packages/core/tender-intake'
import {tenderKinds} from '../../packages/core/tenders'
import {localDay,zoneCN,priorities,outcomes,feedbackKinds,type Advice,type DailyJob,type DailyView,type Feedback} from '../../packages/core/tender-daily'
import {api,localKey} from './api'
import {contactSummary,topicPreview} from './daily-preview'
import type {DailyContact} from '../../packages/core/tender-daily'
import {contactParty} from '../../packages/core/tender-mining'
import {ContactFields,PartyBadge} from './tender-contact'
import {Empty,External,Field,Sheet,day,time} from './ui'
import './tender-daily.css'

const call=<T,>(action:string,body:object)=>api<T>('tenders/daily/'+action,body)
const role=tenderRoles.daily

function Connection({job,secret}:{job:DailyJob;secret:string}){
  const file='daily-'+job.id+'.json'
  const ticket={id:job.id,token:secret,endpoint:location.origin+'/api/tenders/daily/agent'}
  const cmd='node beacon-intake.cjs '+file
  return <div className="stack">
    <b>{job.agent} · {job.profile}</b>
    <small>{job.date} · {job.zone} · {job.count} 项有效线索 · 48 小时内领取及回传</small>
    {secret?<><div className="tools">
      <a className="btn" download={file} href={'data:application/json;charset=utf-8,'+encodeURIComponent(JSON.stringify(ticket))}>下载连接文件</a>
      <a className="btn" download href="/beacon-intake.cjs">下载执行工具</a>
    </div><textarea readOnly aria-label="推荐执行指令" rows={5} value={'使用 Hermes profile '+job.profile+' 和 '+role.skill+'。在独立目录执行 '+cmd+
      ' claim，按 brief.json 的日期、范围、guide 和 reportFormat 生成 result.json，执行 '+cmd+
      ' report 回传。回执不明用 '+cmd+' status 核对。保密连接文件，不派单、不联系、不改日报。'}/></>:
      <small>请在创建任务的浏览器会话中下载连接文件。</small>}
  </div>
}

function AdviceRow({item:a,entries,contacts=[],record}:{item:Advice;entries:Feedback[];contacts?:DailyContact[];record:()=>void}){
  const {name,role,primary}=contactSummary(a.target,contacts)
  const shared=[...new Set(contacts.filter(c=>c.company===primary?.company).flatMap(c=>c.projectPhones||[]))]
  const ordered=primary?[primary,...contacts.filter(c=>c!==primary&&c.company===primary.company),
    ...contacts.filter(c=>c.company!==primary.company)]:contacts
  const latest=entries[0]
  const disputed=a.stage==='award'&&/候选/.test(a.unknowns)&&/未核|未确认|待核/.test(a.unknowns)
  const party=primary?.party??(disputed?'unknown':contactParty([primary?.role||role]))
  const note=disputed?'成交待核实':role.split(' · ')
    .filter(t=>!['采购方','采购人','招标人','采购联系人','中标方','招标代理机构'].includes(t))
    .map(t=>party==='candidate'?t.replace(/^(第[一二三\d]+)(中标|成交)候选人$/,'$1名'):t).join(' · ')
  return <details className="daily-row">
    <summary className="daily-grid">
      <span className="daily-project">
        <span className="daily-labels">
          <span className={'daily-rank '+a.priority}>{priorities[a.priority]}</span>
          {latest&&<small>{feedbackKinds[latest.kind]}{latest.nextDate&&' · '+latest.nextDate+' 复查'}</small>}
        </span>
        <strong>{a.group}</strong>
      </span>
      <span className="daily-cell"><span className="daily-key">找谁</span>
        <span><span className="daily-excerpt">{name}</span>
          <span className="daily-party"><PartyBadge party={party}/>{note&&<small>{note}</small>}</span>
          <ContactFields contact={primary} compact shared={shared}/>
        </span>
      </span>
      <span className="daily-cell"><span className="daily-key">谈什么</span>
        <span className="daily-excerpt">{topicPreview(a.angle)}</span>
      </span>
      <ChevronDown aria-hidden="true"/>
    </summary>
    <div className="daily-detail">
      <div className="bar">
        <div className="mining-tags"><span>{tenderKinds[a.stage]}</span>{a.code&&<span>{a.code}</span>}{a.lot&&<span>{a.lot}</span>}</div>
        <button className="btn" onClick={record}>记录跟进</button>
      </div>
      {!!contacts.length&&<div className="daily-contacts">
        {ordered.map((c,i)=><div key={i}>
          <div className="tools"><PartyBadge party={c.party}/><b>{c.company}</b>
            <small>{[c.department,c.role].filter(Boolean).join(' · ')}</small>
            {c.links.map((l,k)=><External key={k} href={l}>来源{c.links.length>1?' '+(k+1):''}</External>)}
          </div>
          <ContactFields contact={c}/>
          {c.channel&&<span>{/^0[\d -]+$/.test(c.channel)?'办公座机':'单位渠道'}　{c.channel}</span>}
        </div>)}
      </div>}
      <dl>{[['推荐理由',a.whyToday],['找谁',a.target],['谈什么',a.angle],['下一步',a.next],['关键时间',a.timing],
        ['最新变化',a.change],['待核实',a.unknowns]].map(([label,value])=>
        <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
        <div><dt>依据</dt><dd className="tools">{a.links.map((l,i)=><External key={i} href={l}>证据 {i+1}</External>)}
          {a.rawIds.map((n,i)=><small key={i}>原报 #{n}</small>)}</dd></div>
      </dl>
      {!!entries.length&&<div className="daily-history"><b>跟进记录 · {entries.length}</b>
        {entries.map((e,i)=><p key={i}>{day(e.at)} {time(e.at)}　{feedbackKinds[e.kind]} · {e.note}{e.nextDate&&' · 复查 '+e.nextDate}</p>)}
      </div>}
    </div>
  </details>
}

function Recommendations({job,view,record}:{job:DailyJob;view:DailyView;record:(a:Advice)=>void}){
  const result=job.result!
  const source=view.contactSources?.[job.id]
  const follow=result.items.filter(a=>a.priority!=='watch')
  const watch=result.items.filter(a=>a.priority==='watch')
  function list(items:Advice[]){
    return <div className="daily-list">
      <div className="daily-grid daily-columns" aria-hidden="true"><span>项目</span><span>找谁</span><span>谈什么</span></div>
      {items.map(item=><AdviceRow key={item.leadId} item={item} contacts={view.contacts?.[job.id]?.[item.leadId]}
        entries={view.feedback.filter(e=>e.leadId===item.leadId)} record={()=>record(item)}/>)}
    </div>
  }
  return <div className="daily-results">
    <details className="daily-report" open={result.outcome==='unavailable'}>
      <summary>
        <b>{follow.length?'建议跟进 '+follow.length+' 项':outcomes[result.outcome]}</b>
        <span>任务详情 <ChevronDown aria-hidden="true"/></span>
      </summary>
      <div className="mining-source">
        <small>{job.agent} · 已核查 {result.checked.length} / {job.count} 项 · 资料截至 {new Date(job.created).toLocaleString('zh-CN',{timeZone:job.zone})}（{job.zone}）</small>
        {job.miningId&&<p>挖掘批次　{view.batches.find(b=>b.id===job.miningId)?.name||job.miningId}</p>}
        {source&&<p>联系方式更新　{view.batches.find(b=>b.id===source.miningId)?.name} · 复核版 {source.version}
          {' · '}{new Date(source.at).toLocaleString('zh-CN',{timeZone:job.zone})}</p>}
        <p>{result.summary}</p>
      </div>
    </details>
    {!!follow.length&&list(follow)}
    {!!watch.length&&<details className="daily-watch">
      <summary>持续观察 · {watch.length} 项<ChevronDown aria-hidden="true"/></summary>
      {list(watch)}
    </details>}
  </div>
}

export function Daily({projectId}:{projectId:string}){
  const [date,pick]=useState(()=>localDay())
  const [zone,selectZone]=useState(zoneCN)
  const [version,refresh]=useState(0)
  const [view,show]=useState<DailyView>()
  const [error,fail]=useState('')
  const [busy,wait]=useState(false)
  const [form,open]=useState<'new'|Advice>()
  const [key,renew]=useState('')
  const [ticket,setTicket]=useState<{id:string;secret:string}>()
  const job=view?.jobs[0], result=job?.result
  const active=job?.state==='waiting'||job?.state==='running'
  const canCreate=!!view&&!active&&(!result||result.outcome==='unavailable')
  useEffect(()=>{
    let stale=false
    if(!date)return
    fail('')
    void call<DailyView>('read',{projectId,date,zone}).then(data=>{
      if(stale)return
      show(data)
      if(data.jobs[0])try{
        const id=data.jobs[0].id,secret=sessionStorage.getItem('daily.'+id)
        if(secret)setTicket({id,secret})
      }catch{/* 使用本次下载 */}
    }).catch(e=>{if(!stale)fail(e.message)})
    return ()=>{stale=true}
  },[projectId,date,zone,version])
  function launch(a:'new'|Advice){renew(localKey()+localKey());fail('');open(a)}
  async function submit(e:FormEvent<HTMLFormElement>){
    e.preventDefault()
    if(busy||!form)return
    const data=Object.fromEntries(new FormData(e.currentTarget))
    wait(true);fail('')
    try{
      if(form==='new'){
        const next=await call<DailyJob>('start',{projectId,date,zone,profile:role.profile,token:key,limit:Number(data.limit),
          scope:data.scope,miningId:data.miningId||undefined})
        setTicket({id:next.id,secret:key})
        try{sessionStorage.setItem('daily.'+next.id,key)}catch{/* 本次会话可下载 */}
      }else{
        await call('feedback',{...data,projectId,jobId:job!.id,leadId:form.leadId,nextDate:data.nextDate||undefined,key})
      }
      open(undefined);refresh(v=>v+1)
    }catch(e){fail((e as Error).message)}finally{wait(false)}
  }
  return <>
    <div className="bar daily-head">
      <h3>每日推荐</h3><div className="tools">
        <input aria-label="推荐日期" type="date" required value={date} onChange={e=>{show(undefined);pick(e.target.value)}}/>
        <select aria-label="推荐时区" value={zone} onChange={e=>{show(undefined);selectZone(e.target.value)}}>
          <option value={zoneCN}>北京时间</option><option value="UTC">UTC</option>
          {Intl.supportedValuesOf('timeZone').filter(v=>v!==zoneCN&&v!=='UTC').map(z=><option key={z}>{z}</option>)}
        </select>
        <button className="btn daily-refresh" aria-label="刷新推荐" title="刷新推荐" onClick={()=>refresh(v=>v+1)}><RefreshCw/><span>刷新</span></button>
        {canCreate&&<button className="primary" onClick={()=>launch('new')}><Plus/>新建推荐任务</button>}
      </div>
    </div>
    {error&&!form&&<p className="warn" role="alert">{error}</p>}
    {!view&&!error&&<small>{date?'读取推荐记录…':'请选择推荐日期'}</small>}
    {view&&!job&&<Empty><CalendarCheck/> 当天尚未创建任务。可选择已完成的挖掘批次，生成当天的跟进清单。</Empty>}
    {job&&!result&&<section className="mining-source stack">
      <b>{intakeStates[job.state]} · {job.agent}</b>
      <small>{job.date} · {job.zone} · {job.count} 项 · 资料截至 {new Date(job.created).toLocaleString('zh-CN',{timeZone:job.zone})}</small>
      {job.miningId&&<small>挖掘批次　{view?.batches.find(b=>b.id===job.miningId)?.name||job.miningId}</small>}
      {active&&<><Connection job={job} secret={ticket?.id===job.id?ticket.secret:''}/>
        <button className="link" disabled={busy} onClick={async()=>{
          if(!confirm('停止本次推荐任务？停止后将无法继续回传。'))return
          wait(true)
          try{await call('stop',{projectId,id:job.id});refresh(v=>v+1)}catch(e){fail((e as Error).message)}finally{wait(false)}
        }}>停止推荐任务</button></>}
    </section>}
    {view&&job&&result&&<Recommendations key={job.id} job={job} view={view} record={launch}/>}
    {view&&view.jobs.length>1&&<details><summary>当天历史任务 · {view.jobs.length-1}</summary>
      {view.jobs.slice(1).map(j=><p key={j.id}>{time(j.created)} · {intakeStates[j.state]} · {j.result?.summary||j.scope}</p>)}</details>}
    {form&&<Sheet title={form==='new'?'新建推荐任务':'记录跟进'} close={()=>{if(!busy){open(undefined);fail('')}}}>
      <form onSubmit={submit}>
        <div className="pad stack">
          {form==='new'?<>
            <b>{date} · {zone}</b><small>Hermes · {role.agent} · {role.profile}</small>
            <Field label="分析范围"><select name="miningId"><option value="">项目全部有效线索</option>
              {view?.batches.map(b=><option key={b.id} value={b.id}>{b.name} · {b.count} 条</option>)}</select></Field>
            <Field label="跟进建议上限"><input name="limit" type="number" min={1} max={50} defaultValue={5} required/></Field>
            <Field label="业务要求"><textarea rows={4} required maxLength={800} name="scope" defaultValue="优先关注最新变化、供货与安装机会、到期需复查的项目。结合跟进记录，说明时机、对象和切入点。"/></Field>
            <small>仅创建当天任务。下载连接文件交给业务参谋执行，不启用定时派单，不变更采集日报。</small>
          </>:<>
            <b>{form.group}</b>
            <Field label="跟进状态"><select name="kind">{Object.entries(feedbackKinds).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></Field>
            <Field label="跟进情况"><textarea name="note" required maxLength={800} rows={4} placeholder="记录业务进展，不填私人联系方式"/></Field>
            <Field label="复查日期（暂缓时必填）"><input type="date" name="nextDate"/></Field>
          </>}
          {error&&<p role="alert" className="warn">{error}</p>}
        </div><footer className="actions"><button className="primary" disabled={busy}>{form==='new'?'创建推荐任务':'保存跟进'}</button></footer>
      </form>
    </Sheet>}
  </>
}
