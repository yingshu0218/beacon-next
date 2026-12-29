import { createHash } from 'node:crypto'
import { companyKey } from '../../packages/core/tender-mining.ts'
import { names, type FileEntry, type RawEntry, type Revision } from '../../packages/core/tender-intake.ts'
import { noticeKind, sourceKey, type TenderDraft, type TenderLead } from '../../packages/core/tenders.ts'
import { snapshot } from './mining-graph.ts'

const norm = (s='') => companyKey(s)
const usable = (s='') => !/^(?:无|未知|未披露|待核实|暂无|[-—/]+|[（(]?(?:公告|原文)?未(?:列|提供|明确|披露|载明).*)$/.test(s.trim()) && s.trim()
const lot = (s:string) => norm(s)==='全标段' ? '' : norm(s)
const pair = (k:string) => k==='candidate' || k==='award'
const digest = (v:unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex')
function differs(field:string,a:string,b:string){
  if(!usable(a)||!usable(b))return false
  const left=norm(a),right=norm(b)
  if(left===right)return false
  if(field==='region'||field.includes('地点'))return !left.startsWith(right)&&!right.startsWith(left)
  if(field==='amount'){
    // 同一份结果公示可能只摘出限价，也可能同时给出成交价。
    const amounts=(s:string):string[]=>s.replaceAll(',','').match(/(?:最高限价|控制价|成交价|中标价|预算)?\d+(?:\.\d+)?万?元/g)||[]
    const x=amounts(left),y=amounts(right)
    if(x.length&&y.length&&(x.every(v=>y.includes(v))||y.every(v=>x.includes(v))))return false
  }
  return true
}

// 只合并同包同日的重复公告。合并公示保留两种法律阶段；同一采购的后续公告进入时间线。
function matches(a:TenderLead,b:TenderLead) {
  if (a.kind==='change' && norm(a.title)!==norm(b.title)) return false
  if (lot(a.lot)!==lot(b.lot) || (a.published && b.published && a.published!==b.published)) return false
  if (usable(a.code) && usable(b.code) && norm(a.code)!==norm(b.code)) return false
  if (a.url && b.url && sourceKey(a.url)===sourceKey(b.url)) {
    if (a.projectName && b.projectName && norm(a.projectName)!==norm(b.projectName) && norm(a.title)!==norm(b.title)) return false
    return a.kind===b.kind || (pair(a.kind)&&pair(b.kind))
  }
  return a.kind===b.kind && norm(a.title)===norm(b.title) && !!a.published && a.published===b.published &&
    !!usable(a.buyer) && norm(a.buyer)===norm(b.buyer) && !!usable(a.code) && norm(a.code)===norm(b.code)
}
export function baseName(t:TenderDraft) {
  const original = (usable(t.projectName) || t.title).trim()
  const name = original.replace(/(?:主要材料采购项目|施工协作队伍选择|采购公告|中标候选人公示|中标结果公告|合同公告|采购意向|招标公告|变更公告|更正公告|补遗书\d*)$/,'')
  return name.length>=6 ? name : original
}

export function prepareFiles(leads:TenderLead[], raw:Map<string,RawEntry[]>, revisions:Map<string,Revision>, keywords:string[]) {
  const buckets:TenderLead[][]=[]
  const index=new Map<string,TenderLead[][]>()
  for(const t of leads.slice().sort((a,b)=>(a.found||a.updated)-(b.found||b.updated)||a.id.localeCompare(b.id))){
    const keys=[...(t.url ? ['u'+sourceKey(t.url)+lot(t.lot)] : []),
      ...(usable(t.code) ? ['t'+JSON.stringify([norm(t.title),norm(t.code),norm(t.buyer),lot(t.lot),t.published])] : [])]
    let group=keys.flatMap(k=>index.get(k)||[]).find(rows=>rows.every(v=>matches(v,t)))
    if(!group){group=[];buckets.push(group)}
    group.push(t)
    for(const k of keys) {
      if(!index.has(k)) index.set(k,[])
      if(!index.get(k)!.includes(group)) index.get(k)!.push(group)
    }
  }
  const purchases=new Map<string,string>()
  return buckets.map((items):FileEntry=>{
    const first=items[0],ids=items.map(t=>t.id)
    const sources=ids.flatMap(id=>raw.get(id)||[])
    const main=items.find(t=>t.kind==='award')||first
    const {id,version,ref,...facts}=snapshot(main,1)
    const data:TenderDraft={...facts,status:'new',channel:main.channel,opportunity:'',nextStep:'',evidence:main.evidence}
    const enriched=new Set<string>(),conflicts=new Set<string>()
    const rows=[...items,...sources.map(r=>r.data)]
    const object=data as unknown as Record<string,unknown>
    for(const key of Object.keys(names)) {
      if(['contacts','parties','extras','references'].includes(key)) continue
      const choices=new Map<string,string>()
      for(const r of rows){
        const v=r[key as keyof typeof r]
        if(typeof v!=='string'||!usable(v)) continue
        if(key==='supplier' && (r.kind!=='award'||noticeKind(r.title)==='candidate')) continue
        choices.set(key==='lot'?lot(v):norm(v),v)
      }
      if(!usable(String(object[key]||'')) && choices.size){
        object[key]=[...choices.values()][0]
        enriched.add(key)
      }
      if(choices.size>1 && !['title','scope','summary','qualification','expected'].includes(key) &&
        [...choices.values()].some(v=>differs(key,String(object[key]),v))) conflicts.add(key)
    }
    for(const key of ['contacts','parties','extras','references'] as const){
      const before=data[key]?.length||0
      const union=new Map<string,unknown>()
      for(const r of rows) for(const item of r[key]||[]) union.set(JSON.stringify(item),item)
      if(union.size) object[key]=[...union.values()]
      if(union.size>before) enriched.add(key)
    }
    const fields=new Map<string,string>()
    for(const f of data.extras||[]){
      if(!usable(f.value)||/依据|备注|摘要/.test(f.name))continue
      if(fields.has(f.name)&&differs(f.name,fields.get(f.name)!,f.value)) conflicts.add('补充字段 · '+f.name)
      fields.set(f.name,f.value)
    }
    if(data.buyer && data.agency===data.buyer) conflicts.add('采购方与代理同名')
    const stamp=digest([items.map(t=>[t.id,t.version]),sources.map(r=>r.serial)])
    const verdict=ids.map(i=>revisions.get(i)).filter((v):v is Revision=>!!v)
      .sort((a,b)=>Number(b.manual)-Number(a.manual)||b.at-a.at)[0]
    const key=data.url ? sourceKey(data.url) : first.id
    const text=rows.map(t=>[t.title,t.projectName,t.scope,...t.extras?.map(v=>v.value)||[]].join(' ')).join('\n')
    const word=keywords.find(k=>k.trim()&&norm(text).includes(norm(k)))
    const high=!!word&&!conflicts.size&&!['failed','other'].includes(main.kind)
    const units=[data.buyer,data.agency,data.supplier,...data.parties?.map(p=>p.name)||[],...data.contacts?.map(c=>c.company)||[]]
      .filter((s):s is string=>!!s&&!!usable(s))
    const purchase=usable(data.code)&&usable(data.buyer)?JSON.stringify([norm(data.code),norm(data.buyer)]):''
    const group=(!data.projectName&&purchase&&purchases.get(purchase))||baseName(data)
    if(purchase)purchases.set(purchase,verdict?.group||group)
    return { id:first.id,ids,data,stamp,key,stages:[...new Set(items.map(t=>t.kind))],
      suggested:{group,value:high?'high':'watch', relevant:true,
        reason:word?'公告或采购内容命中「'+word+'」'+(conflicts.size?'，字段存在分歧':''):'需结合工程范围核实相关性'},
      verdict,pending:!verdict||verdict.stamp!==stamp,raw:sources.length,origins:[...new Set(sources.map(r=>r.agent))],
      units:[...new Set(units)],conflicts:[...conflicts],enriched:[...enriched] }
  })
}

export const activeFile=(f:FileEntry)=>!f.pending&&!!f.verdict?.relevant
export const eligibleFile=(f:FileEntry)=>activeFile(f)&&f.verdict?.value==='high'
