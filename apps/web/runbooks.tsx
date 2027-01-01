import {useEffect,useState,type FormEvent} from 'react'
import {Plus} from 'lucide-react'
import {api} from './api'
import {dateTime,Field,Heading,Sheet,useApp} from './ui'
import {templates,type Kind} from '../../packages/core/model'
import type {Policy,Experience,policyCatalog} from '../../packages/core/policy'
import {actions,limitNames,natureNames} from './policy-preview'

const tabs={global:'通用规范',ego:'EGO 操作规范',platform:'平台规范',template:'任务规范',content:'内容规范',exception:'异常与验收',experience:'执行经验库',versions:'版本管理'}
const layers={global:'全局',ego:'EGO',platform:'平台',template:'任务模板',project:'项目',order:'执行单'}
const categories={general:'基础要求',content:'内容规范',exception:'异常处理',acceptance:'成果验收'}
const statuses={draft:'草稿',published:'已发布',archived:'已归档'}
const experienceStatus={pending:'待审核',rejected:'已驳回',reference:'参考经验',recommendation:'推荐策略'}
const kinds=Object.keys(templates) as Kind[]
const sites=[...new Set(kinds.map(k=>templates[k].platform))]
type Tab=keyof typeof tabs
type Edit={row?:Policy;proposal?:Experience}
type Impact={affected:string[];orders:string[]}
type Change=(obj:object)=>Promise<void>
function options(obj:Record<string,string>){return Object.entries(obj).map(([k,v])=><option key={k} value={k}>{v}</option>)}
function section(p:Policy):Tab {
  if(p.category==='content')return 'content'
  if(p.category!=='general')return 'exception'
  const l=p.scope.layer
  return l==='project'||l==='order'?'template':l
}
function Definition({v}:{v:Policy}) {
  return <article className="policy-details">
    <strong>{v.title} · {v.version?'v'+v.version:'草稿'}</strong>
    <p>{natureNames[v.nature]} · {categories[v.category]} · {v.change}</p>
    {v.body}
    {v.limits&&<p>{Object.entries(v.limits).map(([k,x])=>limitNames[k as keyof typeof limitNames]+' '+x).join('　')}</p>}
    <small>{v.publisher||'建稿'}　{dateTime(v.published||v.created)}　{v.hash?.slice(0,12)}</small>
  </article>
}
export function Runbooks(){
  const {s,notify,refresh}=useApp()
  const [tab,select]=useState<Tab>('global')
  const [catalog,setCatalog]=useState<typeof policyCatalog>()
  const [edit,open]=useState<Edit>()
  const [inspect,view]=useState('')
  const [impact,show]=useState<Impact>()
  const [other,compare]=useState('')
  const [busy,lock]=useState(false)
  const rows=s.policies||[]
  const v=rows.find(x=>x.id===inspect)
  const past=rows.filter(x=>x.family===v?.family&&x.id!==inspect)
  const published=past.filter(x=>x.status==='published').sort((a,b)=>b.version-a.version)
  const base=past.find(x=>x.id===other)||published[0]||past[0]
  const entries=rows.filter(x=>tab==='versions'||section(x)===tab)
  useEffect(()=>{api<typeof policyCatalog>('policies/catalog').then(setCatalog).catch(e=>notify(e.message))},[])
  useEffect(()=>{
    show(undefined);compare('')
    if(!v)return
    let stale=false
    api<Impact>('policies/preview',{draft:v.id,write:false}).then(data=>{if(!stale)show(data)}).catch(e=>notify(e.message))
    return ()=>{stale=true}
  },[v?.id,v?.revision])
  async function change(obj:object) {
    if(busy)return
    lock(true)
    try {
      await api('policies',obj)
      open(undefined);view('');refresh();notify('规范中心已更新')
      if('op' in obj && obj.op!=='review') select('versions')
    } catch(err){notify((err as Error).message)} finally{lock(false)}
  }
  function submit(op:string,emergency=false){
    if(!v)return
    const note=op==='rollback'?window.prompt('说明回滚原因，将创建新版本'):undefined
    if(op==='rollback'&&!note?.trim())return
    if(op!=='duplicate'&&!window.confirm(emergency?'紧急停止引用此版本的活动执行单并停用规范？':op==='archive'?'归档此版本？固定引用的任务可能暂停。':'确认将此版本用于后续领取？'))return
    void change({op,id:v.id,revision:v.revision,...(note?{change:note}:{}),...(emergency?{emergency}: {})})
  }
  function scope(x:Policy){
    const a=x.scope
    return [layers[a.layer],a.platform,a.kind&&templates[a.kind].name,s.projects.find(p=>p.id===a.projectId)?.name,a.orderId].filter(Boolean).join(' · ')
  }
  const refs=s.orders.filter(o=>o.policy?.sources.some(x=>x.id===inspect))
  const pendingExp=(s.experiences||[]).filter(x=>x.status==='pending').length
  return <div className="stack policy-center">
    <Heading title="运行规范" sub="分层管理内置基线、补充规范与经验审核，首次领取时固定版本。">
      <button className="primary" onClick={()=>open({})}><Plus/>新建规范</button>
    </Heading>
    <div className="policy-layout">
      <aside className="policy-rail" aria-label="规范分层目录">
        {(Object.entries(tabs) as [Tab,string][]).map(([k,label])=><button key={k} type="button" aria-pressed={tab===k} onClick={()=>select(k)}>
          <span>{label}</span>
          {k==='experience'&&pendingExp>0&&<span className="pill-count pill-waiting">{pendingExp}</span>}
        </button>)}
      </aside>
      <div className="stack">
    {catalog&&tab!=='versions'&&tab!=='experience'&&<section className="box pad stack">
      <h3>{tabs[tab]} · 内置基线</h3>
      {tab==='global'&&<p>{catalog.general}</p>}
      {tab==='ego'&&<><p>全部平台按客户端签名组件的原有移动、点击、输入、滚动及等待参数执行。智能体可选择基础工具和业务快捷动作。</p>
        <small>执行 Skill 2.0　当前组件 {s.devices.map(d=>d.version).filter(Boolean).join('、')||'暂无上报'}　实际版本以轮次为准。</small></>}
      {tab==='platform'&&sites.map(site=><div key={site}><b>{site}</b>　{kinds.filter(k=>templates[k].platform===site).map(k=>templates[k].name).join('、')}
        <p>{site==='公开公告'?'仅公开来源和授权清单，核实原文和标包。':'核实设备、账号、Profile、工作空间和目标归属。凭平台真实回执验收。'}</p></div>)}
      {tab==='template'&&kinds.map(k=><details key={k}><summary>{templates[k].name.startsWith(templates[k].platform)?templates[k].name:templates[k].platform+' · '+templates[k].name}</summary>
        <p>{catalog.defaults[k]}</p><small>可授权动作　{catalog.writes[k].map(a=>actions[a]).join('、')||'只读'}</small></details>)}
      {tab==='content'&&<><p>{catalog.mutual}</p><small>抖音定向留言由 Agent 根据项目资料和评论上下文现场生成。招聘跟进按授权采用固定原文、话术池或上下文生成。</small></>}
      {tab==='exception'&&<><p>{catalog.acceptance}</p><p>仅在原授权窗口内按本单上限自动续领。抖音和小红书互关的 DSH、Hermes 连续无成果最多自动续领三次。本轮新增关注或私信通过验收即重新计数，重复回执和旧轮补证不计。其他任务沿用累计上限。</p></>}
    </section>}
    {tab==='experience'?<section className="box pad stack">
      <h3>执行经验 · {(s.experiences||[]).filter(x=>x.status==='pending').length} 条待审核</h3>
      {!s.experiences?.length&&<p>暂无提交。审核后可纳入同类任务的参考或推荐策略。</p>}
      {s.experiences?.map(e=><article key={e.id} className="policy-details">
        <strong>{e.phenomenon} · {experienceStatus[e.status]}</strong>
        <small>{templates[e.kind].name} · {e.source} · {dateTime(e.at)}　{e.reviewer}</small>
        <p>适用场景与限制　{e.scope}</p><p>原因　{e.reason}</p><p>核实依据　{e.evidence}</p>
        <p>建议　{e.advice}</p><p>结果　{e.result}</p>
        <div className="tools">
          {e.status==='pending'&&(['reference','recommendation'] as const).map(status=><button key={status} className="btn" disabled={busy}
            onClick={()=>change({op:'review',id:e.id,status})}>纳入{experienceStatus[status]}</button>)}
          {e.status!=='rejected'&&<><button className="btn" onClick={()=>open({proposal:e})}>提议正式规范</button>
            <button className="link" onClick={()=>change({op:'review',id:e.id,status:'rejected'})}>驳回</button></>}
        </div>
      </article>)}
    </section>:<section className="box">
      <div className="pad"><h3>{tab==='versions'?'全部版本':'补充规范'} · {entries.length}</h3></div>
      {!entries.length?<div className="pad"><small>暂无补充规范。新建后先保存草稿，再核对影响范围并发布。</small></div>:
        <div className="table-wrap"><table><thead><tr><th>规范</th><th>适用范围</th><th>约束类型</th><th>状态</th><th>版本</th><th>操作</th></tr></thead>
        <tbody>{entries.map(x=><tr key={x.id}><td>{x.title}</td><td>{scope(x)}</td><td>{natureNames[x.nature]}</td>
          <td>{statuses[x.status]}</td><td>{x.version?'v'+x.version:'草稿 '+x.revision}</td>
          <td><button className="link" onClick={()=>view(x.id)}>详情与发布</button></td></tr>)}</tbody></table></div>}
    </section>}
    {tab==='versions'&&!!s.runbooks?.length&&<section className="box pad stack"><h3>历史手册 · 只读</h3>
      {s.runbooks.map(b=><details key={b.id}><summary>{b.title} · v{b.version} · {b.sha256.slice(0,10)}</summary>
      <pre>{JSON.stringify(b.content,null,2)}</pre></details>)}</section>}
      </div>
    </div>
    {v&&<Sheet title={scope(v)} close={()=>view('')}>
      <div className="pad stack"><Definition v={v}/>
        {base&&<><Field label="对照版本"><select value={base.id} onChange={e=>compare(e.target.value)}>
          {past.map(x=><option key={x.id} value={x.id}>{x.title} · {x.version?'v'+x.version:'草稿 '+x.revision}</option>)}
        </select></Field><Definition v={base}/></>}
        <details open><summary>覆盖范围 · 已固定引用 {refs.length} 单</summary>
          {impact?<p>匹配 {impact.affected.length} 项任务，{impact.orders.length} 张未固定规范的单据。固定版本优先。<br/>
            {s.tasks.filter(t=>impact.affected.includes(t.id)).map(t=>t.name).join('、')}</p>:<p>正在核对适用范围，出现冲突时请先修改草稿。</p>}
          {refs.map(o=><p key={o.id}>{o.task.name} · {o.id} · {o.attempts.length} 轮</p>)}
        </details>
        <div className="tools">
          {v.status==='draft'&&<><button className="btn" onClick={()=>{open({row:v});view('')}}>编辑草稿</button>
            <button disabled={!impact||busy} className="primary" onClick={()=>submit('publish')}>发布</button></>}
          {!!v.version&&<button className="btn" onClick={()=>submit('duplicate')}>复制为新版草稿</button>}
          {!!v.version&&<button disabled={!impact||busy} className="btn" onClick={()=>submit('rollback')}>回滚到此版本</button>}
          {v.status!=='archived'&&<button className="btn" onClick={()=>submit('archive')}>归档</button>}
          {!!v.version&&<button className="link red" onClick={()=>submit('archive',true)}>紧急停用</button>}
        </div>
      </div>
    </Sheet>}
    {edit&&<Editor tab={tab} {...edit} close={()=>open(undefined)} change={change} busy={busy}/>}
  </div>
}

function Editor({tab,row:v,proposal,close,change,busy}:Edit&{tab:Tab;close:()=>void;change:Change;busy:boolean}){
  const {s}=useApp()
  const [layer,set]=useState<keyof typeof layers>(v?.scope.layer||(proposal?'template':tab in layers?tab as keyof typeof layers:'global'))
  const [nature,choose]=useState<Policy['nature']>(v?.nature||'required')
  function save(e:FormEvent<HTMLFormElement>){
    e.preventDefault()
    const data=new FormData(e.currentTarget)
    const val=(k:string)=>String(data.get(k)||'').trim()
    const scope={layer,...Object.fromEntries(['platform','kind','orderId','projectId'].filter(k=>val(k)).map(k=>[k,val(k)]))}
    const limits=nature==='enforced'?Object.fromEntries(Object.keys(limitNames).filter(k=>val(k)).map(k=>[
      k,k==='readOnly'?true:k.startsWith('max')?Number(val(k)):val(k).split(/[,，\n]+/).map(v=>v.trim()).filter(Boolean)
    ])):undefined
    void change({op:'save',id:v?.id,revision:v?.revision,definition:{scope,title:val('title'),body:val('body'),change:val('change'),nature,category:val('category'),limits}})
  }
  return <Sheet title={v?'编辑草稿':'新建规范'} close={close}>
    <form onSubmit={save} className="pad stack">
      <Field label="标题"><input name="title" maxLength={120} required defaultValue={v?.title||proposal?.phenomenon}/></Field>
      <div className="cols">
        <Field label="适用层次"><select value={layer} onChange={e=>set(e.target.value as keyof typeof layers)} disabled={!!v?.basedOn}>{options(layers)}</select></Field>
        <Field label="分类"><select name="category" defaultValue={v?.category||(['content','exception'].includes(tab)?tab:'general')}>{options(categories)}</select></Field>
      </div>
      {layer==='platform'&&<Field label="平台"><select name="platform" defaultValue={v?.scope.platform}>{sites.map(site=><option key={site}>{site}</option>)}</select></Field>}
      {layer==='project'&&<Field label="项目"><select name="projectId" required defaultValue={v?.scope.projectId}>
        {s.projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>}
      {(layer==='template'||layer==='project')&&<Field label="任务模板"><select name="kind" defaultValue={v?.scope.kind||proposal?.kind}>
        {layer==='project'&&<option value="">全部模板</option>}{kinds.map(k=><option key={k} value={k}>{templates[k].platform} · {templates[k].name}</option>)}</select></Field>}
      {layer==='order'&&<Field label="未固定版本的执行单"><select name="orderId" required defaultValue={v?.scope.orderId}>
        <option value="">请选择执行单</option>{s.orders.filter(o=>o.protocol===2&&!o.policy).map(o=><option key={o.id} value={o.id}>{o.task.name} · {o.id}</option>)}</select></Field>}
      <Field label="约束类型"><select value={nature} onChange={e=>choose(e.target.value as Policy['nature'])}>{options(natureNames)}</select></Field>
      {nature==='enforced'&&<div className="cols">{Object.entries(limitNames).map(([key,label])=>{
        const x=v?.limits?.[key as keyof typeof limitNames]
        return key==='readOnly'?<label className="check" key={key}><input type="checkbox" name={key} defaultChecked={x===true}/>仅允许读取</label>:
          <Field key={key} label={label}>{key.startsWith('max')?<input name={key} type="number" min={key==='maxRecoveries'?0:1} max={key==='maxRecoveries'?3:key==='maxPerWork'?500:4000} defaultValue={typeof x==='number'?x:''}/>:
            <textarea name={key} placeholder="多项用逗号分隔" defaultValue={Array.isArray(x)?x.join('，'):''}/>}</Field>
      })}</div>}
      <Field label="规范正文"><textarea name="body" required maxLength={4000} defaultValue={v?.body||(proposal&&proposal.advice+'\n适用限制 '+proposal.scope)}/></Field>
      <Field label="变更说明"><input name="change" required maxLength={120} defaultValue={v?.change||(proposal&&'提议自经验 '+proposal.id)}/></Field>
      <div className="tools"><button className="primary" disabled={busy}>保存草稿</button><button type="button" className="btn" onClick={close}>取消</button></div>
    </form>
  </Sheet>
}
