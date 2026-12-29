import {companyKey} from '../../packages/core/tender-mining.ts'
import type {DailyContact} from '../../packages/core/tender-daily.ts'

// 只取原文中的短语供列表速览。展开后仍使用完整的智能体回报。
export function contactPreview(target:string){
  let depth=0, first=target.trim()
  for(let i=0;i<first.length;i++){
    const c=first[i]
    if(c==='（'||c==='(')depth++
    else if(c==='）'||c===')')depth=Math.max(0,depth-1)
    else if(!depth&&'；;。\n'.includes(c)){first=first.slice(0,i).trim();break}
  }
  const parts=first.match(/^(.+)[（(]([^（）()]+)[）)]$/)
  if(!parts||!/(?:岗位|岗|联系|采购|候选|中标|成交|经办|项目经理|项目总工|负责人|待查|待核)/.test(parts[2]))
    return {name:first||target,role:''}
  const clauses=parts[2].split(/[，,；;。\n]/).map(v=>v.trim())
  const status=clauses.find(v=>/候选/.test(v))
  const person=clauses.find(v=>/联系人|项目经理|负责人|采购岗|经办人/.test(v)&&!/(?:未核|待|未知|不详|未明)/.test(v))
  const role=[...new Set([status,person].filter(Boolean))].join(' · ')||clauses[0]
  return {name:parts[1].trim(),role}
}

export function contactSummary(target:string,contacts:DailyContact[]){
  const {name,role}=contactPreview(target)
  const matches=contacts.filter(c=>companyKey(c.company)===companyKey(name))
  const named=matches.filter(c=>c.person&&role.includes(c.person))
  const pool=named.length?named:matches
  const primary=pool.find(c=>c.mobile)||pool.find(c=>c.person)||pool[0]
  if(!primary?.person||!named.length)return {name,role,primary}
  const status=role.split(' · ').filter(v=>!v.includes(primary.person!)||/候选/.test(v))
  if(!status.length&&role.startsWith('采购联系人'))status.push('采购联系人')
  const more=new Set(matches.map(c=>c.person).filter(p=>p&&p!==primary.person))
  if(more.size)status.push('另有'+more.size+'位联系人')
  return {name,role:status.join(' · '),primary}
}

export function topicPreview(text:string){
  const first=text.trim().split(/[；;。\n]/)[0].trim()
  // 已有前置核实事项时，优先展示“围绕…”中明确的业务内容。
  const topic=text.match(/(?:^|[，,；;])\s*围绕([^；;。，,\n]+)/)?.[1]
  if(!topic)return first||text
  return topic.replace(/(?:沟通|对接)$/,'').replace(/(\d)m(?=[\u4e00-\u9fff])/g,'$1 米')||first
}
