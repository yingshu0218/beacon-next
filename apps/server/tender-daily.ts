import {createHash,randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import {z} from 'zod'
import type {State} from '../../packages/core/model.ts'
import {tenderProject} from '../../packages/core/tender-save.ts'
import {allTenderKinds,safeTenderLink,tenderKinds} from '../../packages/core/tenders.ts'
import {tenderRoles} from '../../packages/core/tender-intake.ts'
import {companyKey,contactParty,type MiningGraph} from '../../packages/core/tender-mining.ts'
import {zoneCN,localDay,feedbackKinds,priorities,outcomes,dailyGuide,dailyFormat,dailyFocus,
  type DailyJob,type DailyView,type DailyFocus,type DailyContact,type DailyUnits,type ContactSource,type Feedback,type Advice} from '../../packages/core/tender-daily.ts'
import type {openIntake} from './tender-intake.ts'
import type {openMining} from './tender-mining.ts'

const id=z.string().trim().min(1).max(120)
const text=z.string().trim().min(1).max(800)
const date=z.iso.date()
const zone=id.transform((v,ctx)=>{
  try{return new Intl.DateTimeFormat('en',{timeZone:v}).resolvedOptions().timeZone}
  catch{ctx.addIssue({code:'custom',message:'无效时区'});return z.NEVER}
}).default(zoneCN)
const project=z.strictObject({projectId:id})
const query=project.extend({date:date.optional(),zone})
const role=tenderRoles.daily
const start=query.extend({token:z.string().regex(/^[a-f0-9]{64}$/),profile:z.literal(role.profile),
  miningId:id.optional(),leadIds:z.array(id).min(1).max(300).optional(),limit:z.int().min(1).max(50).default(5),
  scope:text.default('优先推荐发生变化、进入供货或安装窗口、需要复查的项目。')})
const follow=project.extend({jobId:id,leadId:id,key:id,kind:z.enum(Object.keys(feedbackKinds) as (keyof typeof feedbackKinds)[]),note:text,nextDate:date.optional()})
const advice=z.strictObject({
  leadId:id,priority:z.enum(['now','next','watch']),stage:z.enum(allTenderKinds),change:text,whyToday:text,
  target:text,angle:text,next:text,timing:text,unknowns:text,
  rawIds:z.array(z.int().positive()).max(30).default([]),
  links:z.array(z.string().max(2000).refine(safeTenderLink)).max(12).default([])
})
const report=z.strictObject({outcome:z.enum(['recommended','none','unavailable']),summary:text,
  checked:z.array(id).max(300),items:z.array(advice).max(300)})
const packet=z.discriminatedUnion('action',[
  z.strictObject({action:z.literal('claim'),id}),z.strictObject({action:z.literal('status'),id}),
  z.strictObject({action:z.literal('report'),id,report})])
const hash=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex')
const blocked=(s:string)=>/(?:^|\D)1[3-9]\d[ -]?\d{4}[ -]?\d{4}(?!\d)|(?:我方|路永泰|本公司).{0,10}(?:资质|业绩|资格|胜率|赢率|投入产出)/.test(s)
function unpack(row:Record<string,unknown>){
  const job:DailyJob=JSON.parse(String(row.info))
  if(!job.ended&&Date.now()-job.created>=48*3600000)job.state='expired'
  return job
}
type Input={id:string;group:string;code:string;lot:string;links:string[];rawIds:number[];stamp:string;revision:number
  stages:string[];proof:{title:string;detail:string;links:string[];level:string;related:boolean}[]}
const active=(j:DailyJob)=>j.state==='running'||j.state==='waiting'
function validate(data:z.infer<typeof report>,job:DailyJob,rows:Input[]){
  const {outcome,items,checked}=data
  const index=new Map(rows.map(t=>[t.id,t]))
  if(new Set(checked).size!==checked.length||checked.some(n=>!index.has(n)))throw Error('核查范围不符')
  if(outcome!=='unavailable'&&(!rows.length||checked.length!==rows.length))throw Error('未完整核查，不能认定有无推荐')
  const actions=items.filter(a=>a.priority!=='watch').length
  if((outcome==='recommended')!==!!actions||actions>job.limit||(outcome==='unavailable'&&items.length))
    throw Error('建议数量与结果状态或上限不符')
  const used=new Set<string>()
  return {...data,items:items.map((a):Advice=>{
    const row=index.get(a.leadId)
    if(!row||!checked.includes(a.leadId))throw Error('推荐超出已核查范围')
    const {group,code,lot}=row
    const key=JSON.stringify([group,code,lot])
    if(used.has(key))throw Error('同工程同采购事项同标包请合并')
    used.add(key)
    if(!(a.rawIds.length+a.links.length)||a.rawIds.some(n=>!row.rawIds.includes(n))||a.links.some(u=>!row.links.includes(u)))
      throw Error('每条建议必须引用本事件原报或证据')
    if(!row.stages.includes(a.stage)){
      const titles=row.proof.filter(p=>!p.related&&['verified','cross'].includes(p.level)&&p.links.some(l=>a.links.includes(l))).map(p=>p.title)
      const evidence=titles.some(v=>a.stage==='award'?/中标结果|成交结果|结果公告|成交公告/.test(v)&&!/候选|废标|终止/.test(v):
        a.stage==='contract'?/合同公告|合同公示/.test(v):a.stage==='candidate'?/候选/.test(v):
        a.stage==='notice'?/招标公告|采购公告|磋商公告|谈判公告/.test(v):false)
      if(!evidence)throw Error('最新阶段须有对应公告佐证')
    }
    return {...a,group,code,lot}
  }).sort((a,b)=>Object.keys(priorities).indexOf(a.priority)-Object.keys(priorities).indexOf(b.priority))}
}

// 推荐可能合并同一标包的多个公告。仅使用核查范围内的证据，不从同名企业或外延工程借用联系人。
type ContactRow={id:string;ids?:string[];buyer?:string;supplier?:string;agency?:string}
export function dailyDirectory(job:DailyJob,graph:MiningGraph,rows:ContactRow[]=[],source?:ContactSource){
  const snapshot=new Map(rows.map(r=>[r.id,r]))
  const batch=source?.miningId||job.miningId
  const ids=(id:string)=>snapshot.get(id)?.ids || [id]
  const checked=new Set(job.result?.checked.flatMap(ids))
  const groups=new Map<string,DailyContact[]>()
  const companies=new Map<string,DailyUnits>()
  for(const w of graph.works){
    if(w.relatedTo)continue
    for(const p of w.purchases){
      const leads=new Set(p.notices.map(n=>n.id).filter(id=>checked.has(id)))
      if(!leads.size)continue
      const contacts=new Map<string,DailyContact>()
      const roles=new Map<string,{company:string;roles:Set<string>}>()
      for(const a of graph.associations){
        const {work,contact,evidence,company,role,party,person,position,department,channel,mobile,address,projectPhones}=a
        if(work!==w.id||!leads.has(evidence.lead)||!evidence.links.length||
          !['verified','cross'].includes(evidence.level)||evidence.at>(source?.at??job.created)||
          (batch&&evidence.job!==batch))continue
        const org=JSON.stringify([evidence.lead,companyKey(company)])
        if(!roles.has(org))roles.set(org,{company,roles:new Set()})
        roles.get(org)!.roles.add(contactParty([role]))
        if(!contact)continue
        const key=JSON.stringify([company,role,party,person,position,department,channel,mobile,address,projectPhones])
        const links=[...new Set([...(contacts.get(key)?.links||[]),...evidence.links])]
        contacts.set(key,{company,role,party,person,position,department,channel,mobile,address,projectPhones,links})
      }
      const all=[...contacts.values()]
      const list=all.filter(c=>c.person||c.address||c.projectPhones||!c.channel||
        !all.some(n=>n.person&&n.company===c.company&&n.channel===c.channel))
      // 合并公示可能同时列为供应商和候选人，不能用标题或“找谁”的措辞认定中标。
      const firms=[...roles.values()]
      const winners=[...new Set(firms.filter(f=>f.roles.has('winner')&&!f.roles.has('candidate')&&
        !f.roles.has('agency')&&!f.roles.has('buyer')).map(f=>f.company))]
      const units:DailyUnits={
        buyer:firms.find(f=>f.roles.has('buyer')&&!f.roles.has('agency'))?.company,
        winner:winners.length===1?winners[0]:undefined,
        disputed:!winners.length&&firms.some(f=>f.roles.has('candidate')),
      }
      for(const id of leads){groups.set(id,list);companies.set(id,units)}
    }
  }
  const contacts:Record<string,DailyContact[]>={},focus:Record<string,DailyFocus>={}
  for(const {leadId,stage} of job.result?.items||[]){
    const keys=ids(leadId),row=snapshot.get(leadId)
    const units=keys.map(k=>companies.get(k)).find(u=>u!==undefined)
    const list=[...new Set(keys.flatMap(id=>groups.get(id)||[]))]
    const fallback=(company?:string)=>company&&companyKey(company)!==companyKey(row?.agency||'')&&
      !list.some(c=>c.party==='agency'&&companyKey(c.company)===companyKey(company))?company:undefined
    contacts[leadId]=list
    focus[leadId]=dailyFocus(stage,list,{
      buyer:units?.buyer||fallback(row?.buyer),winner:units?.winner||fallback(row?.supplier),disputed:units?.disputed,
    })
  }
  return {contacts,focus}
}

export function openDaily(db:DatabaseSync,intake:ReturnType<typeof openIntake>,mining:ReturnType<typeof openMining>){
  db.exec(`CREATE TABLE IF NOT EXISTS tender_daily(
    id TEXT PRIMARY KEY,project TEXT NOT NULL,day TEXT NOT NULL,zone TEXT NOT NULL,token TEXT UNIQUE NOT NULL,
    request TEXT NOT NULL,info TEXT NOT NULL,snapshot TEXT NOT NULL,digest TEXT);
    CREATE INDEX IF NOT EXISTS daily_day ON tender_daily(project,zone,day);
    CREATE TABLE IF NOT EXISTS tender_follow(project TEXT NOT NULL,nonce TEXT NOT NULL,info TEXT NOT NULL,PRIMARY KEY(project,nonce));
    CREATE TABLE IF NOT EXISTS tender_daily_contacts(
      daily TEXT NOT NULL,miningId TEXT NOT NULL,version INTEGER NOT NULL,at INTEGER NOT NULL,PRIMARY KEY(daily,miningId,version));`)
  const lastSource=db.prepare('SELECT miningId,version,at FROM tender_daily_contacts WHERE daily=? ORDER BY rowid DESC LIMIT 1')
  const rowsFor=(jobId:string)=>{
    const row=db.prepare('SELECT snapshot FROM tender_daily WHERE id=?').get(jobId)!
    return (JSON.parse(String(row.snapshot)) as {rows:ContactRow[]}).rows
  }
  const byToken=db.prepare('SELECT id,info,request,digest,snapshot FROM tender_daily WHERE token=?')
  const jobs=(pid:string,d:string,z:string)=>db.prepare('SELECT info FROM tender_daily WHERE project=? AND zone=? AND day=? ORDER BY rowid DESC').all(pid,z,d).map(unpack)
  const log=(pid:string)=>db.prepare('SELECT info FROM tender_follow WHERE project=? ORDER BY rowid DESC').all(pid)
    .map(r=>JSON.parse(String(r.info)) as Feedback)
  const save=(j:DailyJob,digest:string|null=null)=>{
    db.prepare('UPDATE tender_daily SET info=?,digest=? WHERE id=?').run(JSON.stringify(j),digest,j.id)
    return j
  }
  return {
    read(s:State,input:unknown):DailyView{
      const {projectId,zone,date=localDay(zone)}=query.parse(input)
      tenderProject(s,projectId)
      const list=jobs(projectId,date,zone)
      const leads=new Set(list.flatMap(j=>j.result?.items.map(a=>a.leadId)||[]))
      const graph=mining.read(s,{projectId})
      const batches=graph.jobs.filter(j=>j.state==='done').map(({id,name,count})=>({id,name,count}))
      const contactSources:Record<string,ContactSource>={}
      const focus:Record<string,Record<string,DailyFocus>>={}
      const contacts=Object.fromEntries(list.filter(j=>j.result?.items.length).map(j=>{
        const source=lastSource.get(j.id) as ContactSource|undefined
        if(source)contactSources[j.id]=source
        const data=source?mining.reviewedGraph(s,projectId,source.miningId,source.version):
          j.miningId?mining.read(s,{projectId,jobId:j.miningId}):graph
        const directory=dailyDirectory(j,data,rowsFor(j.id),source)
        focus[j.id]=directory.focus
        return [j.id,directory.contacts]
      }))
      return {date,zone,jobs:list,contacts,focus,contactSources,feedback:log(projectId).filter(f=>leads.has(f.leadId)),batches}
    },
    // 仅更新联系方式的来源，不改推荐原文和快照。其他批次及后续复核不会自动替换。
    contacts(s:State,input:unknown){
      const {projectId,jobId,miningId,version}=project.extend({jobId:id,miningId:id,version:z.int().positive()}).parse(input)
      tenderProject(s,projectId)
      const row=db.prepare('SELECT info FROM tender_daily WHERE id=? AND project=?').get(jobId,projectId)
      const j=row&&unpack(row)
      if(!j||j.state!=='done'||!j.result?.items.length)throw Error('请选择本项目已有建议的每日推荐')
      const last=lastSource.get(jobId) as ContactSource|undefined
      if(last?.miningId===miningId&&last.version===version)return last
      const data=mining.read(s,{projectId,jobId:miningId}),m=data.jobs[0]
      if(!m||m.state!=='done'||m.review?.version!==version||m.created<j.created||m.review.at<=(last?.at||0))
        throw Error('请指定同项目新完成的复挖及最新复核版本')
      const rows=rowsFor(jobId),aliases=new Map(rows.map(r=>[r.id,r.ids||[r.id]]))
      const scope=new Set(data.works.flatMap(w=>w.purchases.flatMap(p=>p.notices.map(n=>n.id))))
      if(scope.size!==j.result.checked.length||j.result.checked.some(k=>!(aliases.get(k)||[k]).some(i=>scope.delete(i))))
        throw Error('复挖范围与原推荐核查范围不一致')
      const source={miningId,version,at:Date.now()}
      if(!Object.values(dailyDirectory(j,data,rows,source).contacts).some(v=>v.length))
        throw Error('复挖没有可展示的联系方式')
      db.prepare('INSERT INTO tender_daily_contacts VALUES(?,?,?,?)').run(jobId,miningId,version,source.at)
      return source
    },
    start(s:State,input:unknown){
      const req=start.parse(input)
      const {projectId,token,zone,date=localDay(zone),limit,miningId,scope,profile,leadIds}=req
      const p=tenderProject(s,projectId)
      const old=byToken.get(hash(token))
      if(old){
        if(old.request!==hash(req))throw Error('凭据已用于其他请求')
        return unpack(old)
      }
      if(jobs(projectId,date,zone).some(j=>active(j)||(j.state==='done'&&j.result?.outcome!=='unavailable')))
        throw Error('当天已有推荐任务或有效结果，请刷新查看')
      const graph=mining.read(s,{projectId,jobId:miningId})
      if(miningId&&graph.jobs[0]?.state!=='done')throw Error('请选择本项目已完成的挖掘任务')
      const ids=new Set(graph.works.flatMap(w=>w.purchases.flatMap(p=>p.notices.map(n=>n.id))))
      const selected=intake.effective(s,projectId).filter(({file:f})=>
        (!leadIds||leadIds.includes(f.id))&&(!miningId||f.ids.some(id=>ids.has(id))))
      if(leadIds&&selected.length!==leadIds.length)throw Error('指定事件重复、无效或超出挖掘范围')
      if(selected.length>300)throw Error('超过 300 项，请限定挖掘批次或指定事件')
      const rows=selected.map(({file:f,originals})=>{
        const t=f.data
        const proof=graph.works.flatMap(w=>w.notes.filter(n=>f.ids.includes(n.lead)).map(n=>({...n,work:w.name,related:!!w.relatedTo})))
        const parties=graph.associations.filter(a=>f.ids.includes(a.evidence.lead)).map(({work,company,role,party,person,position,department,evidence})=>
          ({company,role,party,person,position,department,work:graph.works.find(w=>w.id===work)?.name,links:evidence.links,level:evidence.level}))
        const links=[...new Set([t.url,t.evidence,...t.references||[],...originals.map(r=>r.data.url),
          ...proof.flatMap(n=>n.links),...parties.flatMap(a=>a.links)].filter(Boolean))]
        const lead=s.tenders?.find(l=>l.id===f.id)
        return {id:f.id,ids:f.ids,stamp:f.stamp,group:f.verdict!.group,revision:f.verdict!.revision,value:f.verdict!.value,reason:f.verdict!.reason,
          title:t.title,code:t.code,lot:t.lot,stages:f.stages,published:t.published,region:t.region,buyer:t.buyer,
          supplier:t.supplier,agency:t.agency,candidates:t.candidates,deadline:t.deadline,scope:t.scope,summary:t.summary,amount:t.amount,
          status:lead?.status,nextStep:lead?.nextStep,opportunity:lead?.opportunity,conflicts:f.conflicts,
          rawIds:originals.map(r=>r.serial),proof,parties,links}
      })
      const inScope=(a:{leadId:string})=>rows.some(r=>r.id===a.leadId)
      const history=db.prepare('SELECT info FROM tender_daily WHERE project=? AND zone=? AND day<? ORDER BY day DESC,rowid DESC')
        .all(projectId,zone,date).map(unpack).filter(j=>j.result&&j.result.outcome!=='unavailable')
      const previous=history.filter(j=>j.result!.checked.some(leadId=>inScope({leadId})))
        .map(j=>({date:j.date,outcome:j.result!.outcome,items:j.result!.items.filter(inScope)}))[0]
      const lastAdvice=new Map<string,{date:string;item:Advice}>()
      for(const j of history)for(const a of j.result!.items)
        if(inScope(a)&&!lastAdvice.has(a.leadId))lastAdvice.set(a.leadId,{date:j.date,item:a})
      const job:DailyJob={id:randomUUID(),stage:'daily',projectId,agent:role.agent,executor:'Hermes',profile,state:'waiting',
        created:Date.now(),date,zone,scope,limit,miningId,count:rows.length}
      const snapshot={project:{name:p.name,keywords:p.keywords},rows,feedback:log(projectId).filter(inScope),previous,lastAdvice:[...lastAdvice.values()],
        guide:dailyGuide,reportFormat:dailyFormat,stages:tenderKinds,outcomes}
      db.prepare('INSERT INTO tender_daily VALUES(?,?,?,?,?,?,?,?,NULL)').run(job.id,projectId,date,zone,hash(token),hash(req),
        JSON.stringify(job),JSON.stringify(snapshot))
      return job
    },
    stop(s:State,input:unknown){
      const {projectId,id:jobId}=project.extend({id}).parse(input)
      tenderProject(s,projectId)
      const row=db.prepare('SELECT info FROM tender_daily WHERE project=? AND id=?').get(projectId,jobId)
      if(!row||!active(unpack(row)))throw Error('任务不可停止')
      return save({...unpack(row),state:'stopped',ended:Date.now()})
    },
    feedback(s:State,input:unknown){
      const {key,projectId,...data}=follow.parse(input)
      tenderProject(s,projectId)
      const row=db.prepare('SELECT info FROM tender_daily WHERE project=? AND id=?').get(projectId,data.jobId)
      if(!row||!unpack(row).result?.items.some(a=>a.leadId===data.leadId))throw Error('未找到对应建议')
      if(blocked(data.note)||(!data.nextDate&&data.kind==='later'))throw Error('请核对复查日期，勿提交私人联系方式或我方评估')
      const old=db.prepare('SELECT info FROM tender_follow WHERE project=? AND nonce=?').get(projectId,key)
      if(old){
        const {at,...prior}=JSON.parse(String(old.info))
        if(hash(prior)!==hash(data))throw Error('跟进编号已使用')
        return {...prior,at}
      }
      const entry={...data,at:Date.now()}
      db.prepare('INSERT INTO tender_follow VALUES(?,?,?)').run(projectId,key,JSON.stringify(entry))
      return entry
    },
    agent(s:State,token:string,input:unknown){
      const req=packet.parse(input),row=byToken.get(hash(token))
      if(!row||row.id!==req.id)throw Object.assign(Error('任务凭据无效'),{statusCode:403})
      const job=unpack(row)
      tenderProject(s,job.projectId)
      if(req.action==='status')return job
      if(req.action==='report'&&row.digest){
        if(row.digest!==hash(req.report))throw Error('本任务已有不同回执')
        return job
      }
      if(!active(job))throw Error('任务已结束或过期')
      const snapshot=JSON.parse(String(row.snapshot))
      if(req.action==='claim')return {job:save({...job,state:'running'}),...snapshot}
      if(job.state!=='running')throw Error('请先领取')
      if(JSON.stringify(req.report).includes(token)||blocked(JSON.stringify(req.report)))throw Error('请移除凭据、私人号码或我方评估')
      const result=validate(req.report,job,snapshot.rows)
      if(result.outcome!=='unavailable'){
        const live=intake.effective(s,job.projectId)
        if(snapshot.rows.some((r:Input)=>!live.some(({file:f})=>f.id===r.id&&f.stamp===r.stamp&&f.verdict?.revision===r.revision)))
          throw Error('整理范围已变化，请停止后重新创建')
        const feedback=log(job.projectId)
        for(const a of result.items){
          const last=feedback.find(e=>e.leadId===a.leadId)
          if(last?.kind==='closed'||(last?.kind==='later'&&last.nextDate&&last.nextDate>job.date&&a.priority!=='watch'))
            throw Error('请遵守最近的关闭或暂缓记录，复查日前只能列入观察')
        }
      }
      return save({...job,result,state:'done',ended:Date.now()},hash(req.report))
    }
  }
}
