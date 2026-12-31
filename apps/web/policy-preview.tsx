import {useState,type FormEvent} from 'react'
import {templates,type Kind,type Task} from '../../packages/core/model'
import type {PolicySnapshot} from '../../packages/core/policy'
import {api} from './api'
import {useApp} from './ui'

export const natureNames={enforced:'系统强制',required:'业务要求',recommendation:'推荐策略',reference:'参考经验'}
export const limitNames={maxLength:'单条字数',maxPerWork:'单篇上限',keywords:'限定关键词',targets:'限定目标',denyTargets:'排除目标',prohibited:'禁用内容',maxRecoveries:'恢复上限',readOnly:'只读'}
export const actions={unfollow:'取消关注',follow:'关注',message:'私信',comment:'定向回复',publish:'发布岗位',company:'新增企业',greet:'开聊',followUp:'第二句',send:'聊天回复'}
const modes={pool:'获批话术池',fixed:'固定原文',generated:'现场生成',context:'上下文生成',none:'无'}
type Preview={snapshot:PolicySnapshot;available:PolicySnapshot['allowed']}
export function PolicyDetails({snapshot:v,available}:Partial<Preview>) {
  if(!v)return null
  return <section className="policy-details">
    <strong>规范 2.0 · {v.hash.slice(0,12)} · 任务 v{v.taskVersion}</strong>
    <p>{available?'可申请动作':'本单授权'}　{(available||v.allowed).map(a=>actions[a]).join('、')||'只读'}　内容模式　{modes[v.content]}</p>
    <small>继承自内置规范{v.sources.map(x=>' · '+x.title+' v'+x.version+' / '+x.hash.slice(0,8)).join('')}</small>
    <p>{Object.entries(v.limits).map(([k,x])=>(k==='maxRecoveries' && ['dy_mutual','xhs_mutual'].includes(v.kind)?'连续无成果续领上限':limitNames[k as keyof typeof limitNames])+' '+(x===true?'是':Array.isArray(x)?x.join('、'):x)).join('　')}</p>
    {v.rules.map((rule,i)=><div key={i}><b>{natureNames[rule.nature]} · {rule.title}</b><p>{rule.body}</p></div>)}
  </section>
}
export function usePolicyPreview(kind:Kind,projectId:string,t?:Task) {
  const {s,notify}=useApp()
  const [ids,set]=useState(t?.policyIds||[])
  const [value,show]=useState<Preview>()
  const [previous,compare]=useState<Preview>()
  const options=(s.policies||[]).filter(v=>ids.includes(v.id)||v.status==='published' &&
    !v.scope.orderId && (!v.scope.projectId||v.scope.projectId===projectId) && (!v.scope.kind||v.scope.kind===kind) &&
    (!v.scope.platform||v.scope.platform===templates[kind].platform))
  async function request(e:FormEvent<HTMLFormElement>,candidate:object) {
    if((e.nativeEvent as SubmitEvent).submitter?.getAttribute('name')!=='preview')return false
    try {
      const next=await api<Preview>('policies/preview',{candidate,write:false})
      compare(value);show(next)
    } catch(err){notify((err as Error).message)}
    return true
  }
  return {ids,request,hash:value?.snapshot.hash,fields:<section className="stack">
    <h3>适用规范与成果验收</h3>
    <small>默认继承领取时最新发布版本。勾选可固定指定版本，同一规范限选一个。实际写入需执行单授权。</small>
    {options.map(v=><label key={v.id} className="check"><input type="checkbox" checked={ids.includes(v.id)}
      onChange={e=>set(e.target.checked?[...ids.filter(id=>!options.some(x=>x.id===id&&x.family===v.family)),v.id]:ids.filter(id=>id!==v.id))}/>
      {v.title} · v{v.version}{v.status!=='published'&&' · 已停用，请解除绑定'}</label>)}
    <div><button className="btn" type="submit" name="preview">预览规范与验收</button></div>
    {previous&&previous.snapshot.hash!==value?.snapshot.hash&&<details><summary>预览已变化，展开对照上次条件</summary><PolicyDetails {...previous}/></details>}
    {value&&<PolicyDetails {...value}/>}
  </section>}
}
