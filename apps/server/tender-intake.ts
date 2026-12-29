import type { DatabaseSync } from 'node:sqlite'
import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { State } from '../../packages/core/model.ts'
import { tenderProject } from '../../packages/core/tender-save.ts'
import { agentTenders, acceptAgentTenders } from '../../packages/core/tender-task.ts'
import { allTenderKinds, collectionFields, type TenderReport } from '../../packages/core/tenders.ts'
import { checkRole, sortingGuide, type IntakeJob, type IntakeView, type RawEntry, type Revision, type FileEntry } from '../../packages/core/tender-intake.ts'
import { activeFile, eligibleFile, prepareFiles } from './tender-files.ts'

const id=z.string().trim().min(1).max(120)
const project=z.strictObject({projectId:id})
const target=project.extend({id})
const worker=z.strictObject({agent:id,profile:id.optional(),executor:id,scope:z.string().trim().min(1).max(1000),token:z.string().regex(/^[a-f0-9]{64}$/)})
const start=project.extend({stage:z.enum(['collect','sort']),name:id,workers:z.array(worker).min(1).max(20),
  fields:z.array(z.string().trim().min(1).max(40)).max(20).default([]),source:id.optional(),leadIds:z.array(id).min(1).max(100).optional(),retryOf:id.optional()})
const verdict=z.strictObject({id,group:z.string().trim().min(1).max(400),reason:z.string().trim().min(1).max(800),
  value:z.enum(['high','watch','normal']),relevant:z.boolean()})
const amend=project.extend({item:verdict,stamp:id,revision:z.int().nonnegative()})
const decision=verdict.extend({
  rawIds:z.array(z.int().positive()).optional(), primary:z.int().positive().optional(),
  links:z.array(z.string().max(2000)).max(20).optional(), issues:z.array(id).max(30).optional(),
  investigate:z.string().trim().min(1).max(800).optional()
})
const packet=z.discriminatedUnion('action',[
  z.strictObject({action:z.literal('claim'),id}),
  z.strictObject({action:z.literal('status'),id}),
  z.strictObject({action:z.literal('collect'),id,seq:z.int().positive(),done:z.boolean(),rows:agentTenders.max(100)}),
  z.strictObject({action:z.literal('sort'),id,items:z.array(decision).min(1).max(100)}),
])
type Job=IntakeJob & {input?:{id:string;stamp:string;revision:number}[];source?:string}
type Commit=(state:State,reports:TenderReport[],extra:()=>void)=>void
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex')
const publicJob=({input,...j}:Job):IntakeJob=>j
const unpack=(info:unknown):Job=>{
  const j:Job=JSON.parse(String(info))
  if(!j.ended && Date.now()-j.created>=48*3600000) j.state='expired'
  return j
}
export function openIntake(db:DatabaseSync,commit:Commit){
  db.exec(`CREATE TABLE IF NOT EXISTS tender_intake(
    id TEXT PRIMARY KEY, project TEXT NOT NULL, token TEXT UNIQUE NOT NULL, request TEXT NOT NULL, info TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS intake_project ON tender_intake(project);
    CREATE TABLE IF NOT EXISTS tender_intake_receipts(job TEXT,seq INTEGER,digest TEXT NOT NULL,PRIMARY KEY(job,seq));
    CREATE TABLE IF NOT EXISTS tender_verdicts(project TEXT,lead TEXT,revision INTEGER,info TEXT NOT NULL,PRIMARY KEY(project,lead,revision));
    CREATE INDEX IF NOT EXISTS tender_pool ON tender_reports(project,id);`)
  const lookup=db.prepare('SELECT info,request FROM tender_intake WHERE token=?')
  const save=(j:Job)=>db.prepare('UPDATE tender_intake SET info=? WHERE id=?').run(JSON.stringify(j),j.id)
  function jobs(pid:string){return db.prepare('SELECT info FROM tender_intake WHERE project=? ORDER BY rowid DESC').all(pid).map(r=>unpack(r.info))}
  function atomic<T>(action:()=>T){
    db.exec('BEGIN IMMEDIATE')
    try { const result=action();db.exec('COMMIT');return result }
    catch(e){db.exec('ROLLBACK');throw e}
  }
  function provenance(s:State,pid:string){
    const orders=new Map(s.orders.filter(o=>o.project.id===pid).map(o=>[o.id,o]))
    return (r:Record<string,unknown>):RawEntry=>{
      const t:TenderReport=JSON.parse(String(r.data))
      const o=orders.get(t.orderId),a=o?.attempts.find(a=>a.id===t.attemptId)
      const agent=t.agent||a?.manual?.agent||(o?.task.mode==='dsh'?'DSH':'历史采集')
      const executor=t.executor||s.devices.find(d=>d.id===a?.deviceId)?.name||a?.deviceId||'未记录'
      const batch=t.batch||o?.batchId||t.orderId
      return {...t,agent,executor,batch,serial:Number(r.id)}
    }
  }
  function pool(s:State,pid:string){
    const p=tenderProject(s,pid)
    const tasks=jobs(pid)
    const format=provenance(s,pid)
    const history=new Map<string,Revision>()
    for(const r of db.prepare('SELECT lead,info FROM tender_verdicts WHERE project=? ORDER BY revision').all(pid))
      history.set(String(r.lead),JSON.parse(String(r.info)))
    const raw=new Map<string,RawEntry[]>(), sources=new Map<string,{id:string;name:string;count:number}>()
    const reports=db.prepare('SELECT id,data FROM tender_reports WHERE project=? ORDER BY id DESC').all(pid)
    for(const r of reports){
      const t=format(r)
      if(!raw.has(t.leadId)) raw.set(t.leadId,[])
      raw.get(t.leadId)!.push(t)
      if(!sources.has(t.orderId)) sources.set(t.orderId,{id:t.orderId,name:t.taskName+' · '+t.agent,count:0})
      sources.get(t.orderId)!.count++
    }
    const entries=prepareFiles((s.tenders||[]).filter(t=>t.projectId===pid),raw,history,p.keywords)
    const active=entries.filter(activeFile)
    const view:IntakeView={jobs:tasks.map(publicJob),entries,sources:[...sources.values()],counts:{
      raw:reports.length, notices:new Set(entries.map(t=>t.key)).size,works:new Set(active.map(t=>t.verdict!.group)).size,
      valuable:active.filter(eligibleFile).length,pending:entries.filter(t=>t.pending).length,
      effective:active.length,excluded:entries.filter(t=>!t.pending&&!t.verdict?.relevant).length}}
    const rawFor=(f:FileEntry)=>f.ids.flatMap(id=>raw.get(id)||[])
    return {view,rawFor,raw,tasks,entries}
  }
  function write(pid:string,f:FileEntry,item:z.infer<typeof decision>,by:string,job?:string){
    const {id,...decision}=item
    if(!decision.relevant&&decision.value==='high') throw Error('无关公告不能标为有价值')
    const revision=(f.verdict?.revision||0)+1
    const value:Revision={...decision,revision,by,at:Date.now(),stamp:f.stamp,manual:!job,job}
    db.prepare('INSERT INTO tender_verdicts VALUES(?,?,?,?)').run(pid,id,revision,JSON.stringify(value))
    return value
  }
  return {
    effective(s:State,pid:string){
      const {entries,rawFor}=pool(s,pid)
      return entries.filter(activeFile).map(f=>({file:f,originals:rawFor(f)}))
    },
    eligible(s:State,pid:string){
      const leads=new Map(s.tenders?.filter(t=>t.projectId===pid).map(t=>[t.id,t]))
      return pool(s,pid).entries.filter(eligibleFile).map(f=>({...leads.get(f.id)!,...f.data,
        triage:{group:f.verdict!.group,reason:f.verdict!.reason,investigate:f.verdict!.investigate,
          rawIds:f.verdict!.rawIds,primary:f.verdict!.primary,issues:f.verdict!.issues,links:f.verdict!.links}}))
    },
    read(s:State,input:unknown){
      return pool(s,project.parse(input).projectId).view
    },
    raw(s:State,input:unknown){
      const {projectId,source,offset,lead}=project.extend({source:id.optional(),lead:id.optional(),offset:z.int().min(0).default(0)}).parse(input)
      tenderProject(s,projectId)
      const clause=' FROM tender_reports WHERE project=?'+(source?' AND source_order=?':'')+(lead?' AND lead=?':'')
      const args=[projectId,...source?[source]:[],...lead?[lead]:[]]
      const total=Number(db.prepare('SELECT COUNT(*) AS n'+clause).get(...args)!.n)
      const rows=db.prepare('SELECT id,data'+clause+' ORDER BY id DESC LIMIT 30 OFFSET ?').all(...args,offset)
      return {total,rows:rows.map(provenance(s,projectId))}
    },
    history(s:State,input:unknown){
      const {projectId,id}=target.parse(input)
      tenderProject(s,projectId)
      return db.prepare('SELECT info FROM tender_verdicts WHERE project=? AND lead=? ORDER BY revision DESC')
        .all(projectId,id).map(r=>JSON.parse(String(r.info)) as Revision)
    },
    edit(s:State,input:unknown){
      const {projectId,item,stamp,revision}=amend.parse(input)
      const {entries,rawFor}=pool(s,projectId)
      const f=entries.find(e=>e.id===item.id)
      if(!f||stamp!==f.stamp||revision!==(f.verdict?.revision||0)) throw Error('资料已有更新，请刷新后再调整')
      const rawIds=rawFor(f).map(r=>r.serial)
      return write(projectId,f,{...item,rawIds,primary:f.verdict?.primary||rawIds[0],
        links:f.verdict?.links,issues:f.verdict?.issues,investigate:item.value==='high'?f.verdict?.investigate:undefined},'人工修正')
    },
    stop(s:State,input:unknown){
      const {projectId,id}=target.parse(input)
      tenderProject(s,projectId)
      const j=jobs(projectId).find(j=>j.id===id)
      if(!j||j.ended||j.state==='expired') throw Error('任务不可停止')
      j.state='stopped';j.ended=Date.now();save(j)
      return publicJob(j)
    },
    start(s:State,input:unknown){
      const req=start.parse(input), {workers,stage,projectId,source,retryOf}=req
      tenderProject(s,projectId)
      if(new Set(workers.map(w=>w.token)).size!==workers.length) throw Error('连接凭据不可共用')
      const request=hash(req), existing=workers.map(w=>lookup.get(hash(w.token)))
      if(existing.some(Boolean)){
        if(!existing.every(r=>r?.request===request)) throw Error('凭据已使用')
        return existing.map(r=>publicJob(unpack(r!.info)))
      }
      const batch=randomUUID()
      if(retryOf){
        const prev=jobs(projectId).find(j=>j.id===retryOf)
        if(!prev||prev.stage!==stage||workers.length!==1||!['expired','stopped'].includes(prev.state)) throw Error('只能重试已停止或到期的同类任务')
      }
      if(stage==='collect'&&(source||req.leadIds))throw Error('采集任务不接受整理范围')
      let frozen:Job['input']
      if(stage==='sort'){
        if(workers.length!==1) throw Error('每次整理只交给一个智能体')
        const {tasks,entries,rawFor}=pool(s,projectId)
        if(tasks.some(j=>j.stage==='sort'&&['running','waiting'].includes(j.state))) throw Error('本项目已有整理任务进行中')
        const rows=entries.filter(f=>f.pending&&(!req.leadIds||req.leadIds.includes(f.id))&&
          (!source||rawFor(f).some(r=>r.orderId===source))).slice(0,100)
        if(req.leadIds&&rows.length!==req.leadIds.length) throw Error('所选事件有重复或超出待整理范围')
        if(!rows.length) throw Error('该范围没有待整理线索')
        frozen=rows.map(f=>({id:f.id,stamp:f.stamp,revision:f.verdict?.revision||0}))
      }
      return atomic(()=>workers.map(({token,...w})=>{
        checkRole(stage,w.agent,w.profile)
        if(w.profile&&w.executor!=='Hermes')throw Error('仅 Hermes 使用 profile')
        const job:Job={...w,stage,projectId,name:req.name,fields:[...new Set(req.fields)],id:randomUUID(),batch,source,retryOf,
          state:'waiting',created:Date.now(),input:frozen,seq:0,count:frozen?.length||0}
        db.prepare('INSERT INTO tender_intake VALUES(?,?,?,?,?)').run(job.id,projectId,hash(token),request,JSON.stringify(job))
        return publicJob(job)
      }))
    },


    agent(s:State,token:string,input:unknown){
      const req=packet.parse(input)
      const row=lookup.get(hash(token))
      if(!row||unpack(row.info).id!==req.id) throw Object.assign(Error('任务凭据无效'),{statusCode:403})
      const job=unpack(row.info),pid=job.projectId
      const p=tenderProject(s,pid)
      if(req.action==='status')return publicJob(job)
      const seq=req.action==='collect'?req.seq:1
      if(req.action!=='claim'){
        if(req.action!==job.stage) throw Error('任务阶段不符')
        if(JSON.stringify(req).includes(token))throw Error('不得回传任务凭据')
        const receipt=db.prepare('SELECT digest FROM tender_intake_receipts WHERE job=? AND seq=?').get(job.id,seq)
        if(receipt){
          if(receipt.digest!==hash(req)) throw Error('该序号已接收其他内容')
          return publicJob(job)
        }
      }
      if(job.ended||job.state==='expired') throw Error('任务已结束或到期')
      function selection(){
        const {entries,rawFor}=pool(s,pid)
        const rows=job.input!.map(i=>{
          const t=entries.find(t=>t.id===i.id)
          if(!t||t.stamp!==i.stamp||(t.verdict?.revision||0)!==i.revision)
            throw Error('本批资料已变化，请停止后重试整理')
          return t
        })
        return {rows,entries,rawFor}
      }
      if(req.action==='claim'){
        const common={project:{name:p.name,keywords:p.keywords},scope:job.scope}
        const data=()=>{
          if(job.stage==='collect') return {...common,template:collectionFields(allTenderKinds,job.fields),
            guide:'尽量覆盖所有阶段，不筛价值，不因其他来源已收录而跳过。仅公开资料，不联系、不报名、不投标。每次提交 {"seq":1,"done":true,"rows":[]}，序号逐次加一，重传保持内容与序号不变。'}
          const {rows,entries,rawFor}=selection()
          const history=entries.filter(e=>e.verdict&&!e.pending&&rows.some(t=>t.suggested.group===e.suggested.group||t.suggested.group===e.verdict?.group||
            (t.data.buyer&&t.data.buyer===e.data.buyer&&t.data.region===e.data.region)||
            (t.data.code&&t.data.code===e.data.code&&t.data.buyer===e.data.buyer)))
          return {...common,guide:sortingGuide,items:rows.map(f=>({...f,originals:rawFor(f)})),
            history:history.map(t=>({id:t.id,title:t.data.title,group:t.verdict!.group,stages:t.stages,code:t.data.code,lot:t.data.lot,
              buyer:t.data.buyer,region:t.data.region,published:t.data.published,url:t.data.url,verdict:t.verdict,
              conflicts:t.conflicts,rawIds:rawFor(t).map(r=>r.serial)}))}
        }
        const result=data()
        job.state='running';save(job)
        return {job:publicJob(job),...result}
      }
      if(job.state!=='running'||seq!==job.seq+1) throw Error('请先领取并按连续序号回传')
      const finish=()=>{
        db.prepare('INSERT INTO tender_intake_receipts VALUES(?,?,?)').run(job.id,seq,hash(req))
        job.seq=seq
        if(req.action==='sort'||req.done){job.state='done';job.ended=Date.now()}
        save(job)
      }
      if(req.action==='collect'){
        if(!req.done&&!req.rows.length) throw Error('空批次只能用于结束')
        const state={...s,tenders:structuredClone(s.tenders||[])}
        const reports=acceptAgentTenders(state,{id:job.id,stats:{},project:p,attempts:[{id:job.id}],
          task:{name:job.name,id:job.id,limit:0,params:{stages:allTenderKinds,extraFields:job.fields}}},req.rows,Date.now(),seq)
        job.count+=reports.length
        commit(state,reports.map(r=>({...r,agent:job.agent,executor:job.executor,batch:job.batch})),finish)
      }else{
        const {rows,rawFor}=selection()
        const answers=new Map(req.items.map(a=>[a.id,a]))
        if(answers.size!==rows.length||req.items.length!==rows.length||rows.some(r=>!answers.has(r.id)))
          throw Error('整理结果须覆盖且仅覆盖本批全部公告，每项一次')
        atomic(()=>{
          const groups=new Set<string>()
          const stats=job.receipt={raw:0,duplicates:0,events:rows.length,groups:0,excluded:0,watch:0,manual:0,high:[] as string[]}
          for(const f of rows){
            const prior=f.verdict, a=answers.get(f.id)!, sources=rawFor(f)
            const rawIds=sources.map(r=>r.serial)
            const urls=new Set([f.data,...sources.map(r=>r.data)].flatMap(t=>[t.url,t.evidence,...t.references||[]]).filter(Boolean))
            if((job.profile&&!a.rawIds)||(a.rawIds&&(a.rawIds.length!==rawIds.length||rawIds.some(n=>!a.rawIds!.includes(n))))||
              (a.primary&&!rawIds.includes(a.primary))||a.links?.some(u=>!urls.has(u))) throw Error('原报编号、主记录或引用与事件不符')
            if(job.profile&&((rawIds.length&&!a.primary)||(a.value==='high'&&!a.investigate)))
              throw Error('请选择主原报，有价值的线索请写明待深挖范围')
            const v=prior?.manual?{...a,group:prior.group,value:prior.value,reason:prior.reason,relevant:prior.relevant,
              investigate:prior.investigate,primary:prior.primary||a.primary}:a
            const result=write(pid,f,{...v,rawIds,primary:v.primary||rawIds[0],
              issues:[...new Set([...f.conflicts,...(prior?.manual?prior.issues||[]:[]),...a.issues||[]])]},
              prior?.manual?prior.by:job.agent,prior?.manual?undefined:job.id)
            stats.raw+=rawIds.length
            stats.duplicates+=Math.max(0,rawIds.length-1)
            if(result.manual)stats.manual++
            if(!result.relevant)stats.excluded++
            else {
              groups.add(result.group)
              if(result.value==='high')stats.high.push(f.id)
              if(result.value==='watch')stats.watch++
            }
          }
          stats.groups=groups.size
          finish()
        })
      }
      return publicJob(job)
    },
  }
}
