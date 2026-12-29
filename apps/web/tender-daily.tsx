import {useEffect,useState,type FormEvent} from 'react'
import {CalendarCheck,Plus,RefreshCw} from 'lucide-react'
import {intakeStates,tenderRoles} from '../../packages/core/tender-intake'
import {tenderKinds} from '../../packages/core/tenders'
import {localDay,zoneCN,priorities,outcomes,feedbackKinds,type Advice,type DailyJob,type DailyView,type Feedback} from '../../packages/core/tender-daily'
import {api,localKey} from './api'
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

function Card({item:a,entries,record}:{item:Advice;entries:Feedback[];record:()=>void}){
  return <article className="daily-card">
    <div className="mining-tags"><span className={'mining-level '+(a.priority==='now'?'conflict':a.priority==='watch'?'pending':'cross')}>{priorities[a.priority]}</span>
      <span>{tenderKinds[a.stage]}</span>{a.code&&<span>{a.code}</span>}{a.lot&&<span>{a.lot}</span>}</div>
    <h3>{a.group}</h3>
    <p>{a.whyToday}</p>
    <dl>{[['找谁',a.target],['谈什么',a.angle],['下一步',a.next],['关键时间',a.timing]].map(([key,value])=>
      <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl>
    <details><summary>变化、依据及跟进记录 · {entries.length}</summary>
      <p>最新变化　{a.change}</p><p>待核实　{a.unknowns}</p>
      <div className="tools">{a.links.map((l,i)=><External key={l} href={l}>证据 {i+1}</External>)}
        {a.rawIds.map(n=><small key={n}>原报 #{n}</small>)}</div>
      {entries.map((e,i)=><p key={i}>{day(e.at)} {time(e.at)}　{feedbackKinds[e.kind]} · {e.note}{e.nextDate&&' · 复查 '+e.nextDate}</p>)}
    </details>
    <div className="bar"><small>{entries[0]&&[feedbackKinds[entries[0].kind],entries[0].nextDate&&'复查 '+entries[0].nextDate].filter(Boolean).join(' · ')}</small>
      <button className="btn" onClick={record}>记录跟进</button></div>
  </article>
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
        <button className="btn" onClick={()=>refresh(v=>v+1)}><RefreshCw/>刷新</button>
        {canCreate&&<button className="primary" onClick={()=>launch('new')}><Plus/>新建推荐任务</button>}
      </div>
    </div>
    {error&&!form&&<p className="warn" role="alert">{error}</p>}
    {!view&&!error&&<small>{date?'读取推荐记录…':'请选择推荐日期'}</small>}
    {view&&!job&&<Empty><CalendarCheck/> 当天尚未创建任务。可选择已完成的挖掘批次，生成当天的跟进清单。</Empty>}
    {job&&<section className="mining-source stack">
      <b>{result?outcomes[result.outcome]:intakeStates[job.state]} · {job.agent}</b>
      <small>{job.date} · {job.zone} · 已核查 {result?.checked.length||0} / {job.count} 项 · 资料截至 {new Date(job.created).toLocaleString('zh-CN',{timeZone:job.zone})}</small>
      {job.miningId&&<small>挖掘批次　{view?.batches.find(b=>b.id===job.miningId)?.name||job.miningId}</small>}
      {active&&<><Connection job={job} secret={ticket?.id===job.id?ticket.secret:''}/>
        <button className="link" disabled={busy} onClick={async()=>{
          if(!confirm('停止本次推荐任务？停止后将无法继续回传。'))return
          wait(true)
          try{await call('stop',{projectId,id:job.id});refresh(v=>v+1)}catch(e){fail((e as Error).message)}finally{wait(false)}
        }}>停止推荐任务</button></>}
      {result&&<p>{result.summary}</p>}
    </section>}
    {result&&result.items.length>0&&<div className="daily-cards">
      {result.items.map(item=><Card key={job!.id+item.leadId} item={item} entries={view!.feedback.filter(e=>e.leadId===item.leadId)} record={()=>launch(item)}/>)}
    </div>}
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
