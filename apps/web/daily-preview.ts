import {companyKey} from '../../packages/core/tender-mining.ts'
import type {DailyContact,DailyFocus} from '../../packages/core/tender-daily.ts'

export function contactSummary({party,company,primaryIndex}:DailyFocus,contacts:DailyContact[]){
  const sameParty=(c:DailyContact)=>c.party===party&&companyKey(c.company)===companyKey(company)
  const selected=primaryIndex===null?undefined:contacts[primaryIndex]
  const primary=selected&&sameParty(selected)?selected:undefined
  const matches=contacts.filter(sameParty)
  const shared=[...new Set(matches.flatMap(c=>c.projectPhones||[]))]
  const more=new Set(matches.map(c=>c.person).filter(p=>p&&p!==primary?.person)).size
  const rank=(c:DailyContact)=>c===primary?0:sameParty(c)?1:c.party===party?2:c.party==='agency'?4:3
  return {primary,shared,more,ordered:[...contacts].sort((a,b)=>rank(a)-rank(b))}
}

export function topicPreview(text:string){
  const first=text.trim().split(/[；;。\n]/)[0].trim()
  // 已有前置核实事项时，优先展示“围绕…”中明确的业务内容。
  const topic=text.match(/(?:^|[，,；;])\s*围绕([^；;。，,\n]+)/)?.[1]
  if(!topic)return first||text
  return topic.replace(/(?:沟通|对接)$/,'').replace(/(\d)m(?=[\u4e00-\u9fff])/g,'$1 米')||first
}
