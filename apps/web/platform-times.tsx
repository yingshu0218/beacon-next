import { useState } from 'react'
import type { Order } from '../../packages/core/model'
import type { TimingBatch, TimePage } from '../../packages/core/step-times'
import { api } from './api'

const labels:Record<string,string>={
  'task.claim':'领取','task.status':'查询进度','task.context':'读取资料','task.history':'核对历史','task.record':'登记事件',
  'task.evidence':'回传证据','task.progress':'汇报进度','task.finish':'结束本轮','task.interrupt':'中断与续领',
  open_note:'打开作品',read_comments:'读取评论',expand_replies:'展开回复',reply_comment:'回复评论',scroll_comments:'滚动评论',close_note:'关闭作品',sort_notes:'排序',
  open_form:'打开岗位表单',listing:'岗位列表',fill:'填写字段',verify_form:'核对岗位',publish:'发布岗位',company:'新增企业',
  quota:'查询额度',open:'打开详情',greetById:'开聊',followUp:'补充沟通',close:'关闭详情',list:'会话列表',more:'加载会话',read:'读取会话',send:'发送回复',
  'tender.search':'中台检索','tender.interval':'检索间隔','tender.reference':'读取关联原文',
  'tender.setup':'准备研判','tender.decide':'模型研判','tender.cached':'读取原文缓存','tender.read':'读取公告','tender.related':'关联公告',
  'tender.validate':'核验依据','tender.assemble':'整理线索','tender.report':'提交结果','tender.claim':'领取公告','tender.status':'查询进度',
  'tender.progress':'回传进度','tender.interrupt':'中断研判','tender.finish':'结束研判',
  sort_open:'打开排序',sort_close:'关闭排序','comment.cancel':'取消编辑',
  sourceLoad:'公告读取',validation:'数据核验',modelCall:'模型调用',search_select:'选中关键词',
  'comment.reply':'点击回复','comment.comments':'打开评论区','comment.editor':'聚焦编辑器','comment.input':'输入回复','comment.send':'提交回复',
  'comment.scroll':'滚动列表','comment.expand':'展开评论','comment.view':'查看评论','comment.confirmed':'确认回复后间隔',
  'chat.open':'打开会话页','chat.scroll':'滚动列表','chat.top':'回到顶部','chat.tab':'切换会话分类','chat.filter':'切换筛选',
  'chat.select':'选择会话','chat.focus':'聚焦输入框','chat.input':'输入回复','chat.send':'发送回复',
  'screen.select':'切换岗位','screen.scroll':'滚动卡片','screen.menu':'展开岗位','screen.detail':'读取详情','screen.close':'关闭弹窗',
  'screen.receipt':'开聊确认','screen.greet':'开聊后间隔','screen.input':'输入内容','screen.load':'加载推荐','screen.top':'回到顶部',
  'open.form':'打开表单','customer.pick':'选择企业','title.fill':'输入标题','category.pick':'选择类别','city.pick':'选择城市',
  'salary.pick':'选择薪资','years.pick':'选择年限','edu.pick':'选择学历','desc.fill':'输入描述','agreement.check':'勾选协议',
  'page.fill':'填写文本','page.waitForLoadState':'等待页面加载','keyboard.insertText':'插入文本',
  inspect_inbox:'私信巡检',inspect_replies:'评论回复巡检',check:'身份核验',account_check:'核对账号',search:'搜索',search_batch:'搜索用户',search_open:'打开搜索',
  search_focus:'聚焦搜索框',search_input:'输入关键词',search_submit:'提交搜索',search_tab:'切换标签',
  scan:'读取结果',list_notes:'读取作品',scroll_results:'滚动结果',results_scroll:'滚动结果',sort_switch:'切换排序',
  profile_open:'打开主页',open_home:'打开主页',profile_expand:'展开简介',profile_close:'关闭主页',leave_home:'离开主页',
  unfollow:'取消关注',inspect_home:'核实主页',reconcile:'核对关注总数',
  follow:'关注',follow_home:'主页关注',verify_follow:'复核关注',message_open:'打开私信',open_chat:'打开会话',
  message_focus:'聚焦编辑框',message_input:'输入首信',message_send:'发送首信',message_close:'关闭私信',
  read_chat:'核对会话',message:'私信',note_open:'打开作品',note_close:'关闭作品',comments_reveal:'展开评论',
  comments_scroll:'滚动评论',commenter_open:'打开评论者主页',end:'关闭空间',wait:'动作等待',
  'page.evaluate':'读取页面','page.goto':'导航加载','page.waitForFunction':'等待页面条件','page.waitForEvent':'等待事件',
  'page.close':'关页','page.click':'点击','keyboard.type':'键入','keyboard.press':'按键','mouse.click':'鼠标点击',
  'mouse.move':'鼠标移动','mouse.wheel':'滚轮','space.newPage':'新建页面','space.pages':'检查页面',
  actionInterval:'动作间隔',model:'模型请求',dispatch:'工具调度',pageLoad:'页面加载',resultPoll:'结果轮询',
  motion:'指针与按键节奏',relationStable:'关注稳定性复核',chatReady:'会话就绪',receiptPoll:'回执轮询',receiptStable:'回执稳定性复核',
  technicalWait:'显式技术等待',operation:'页面操作',sleep:'技术停顿',hover:'悬停',scroll_view:'视口滚动',dismiss_inbox:'收起列表',
  'dsh.stream':'DSH 模型响应流','hermes.request':'Hermes 模型请求','hermes.schedule':'等待工具执行','dsh.schedule':'等待工具执行','plugin.transport':'本机传输','client.prepare':'调用前处理',
  'client.finish':'回执与收尾','client.execute':'本机处理','client.wait':'指定等待','page.reload':'刷新主页','page.Page.captureScreenshot':'视口截图',
  'page.waitForURL':'等待跳转','page.waitForSelector':'等待元素','page.Input.dispatchMouseEvent':'鼠标事件',
  ok:'完成',error:'异常',interrupted:'中断',skipped:'跳过',
}
const label=(s:string)=>labels[s]||s
const at=(n:number)=>new Date(n+28800000).toISOString().slice(0,23).replace('T',' ')
const ms=(n:number)=>Math.max(0,n).toLocaleString('zh-CN')+' ms'
// 同类并发区间只计一次，例如监听弹窗的同时正在点击入口。
function breakdown(rows:TimingBatch[]){
  const groups=new Map<string,{ms:number,count:number}>()
  for(const row of rows){
    const until=new Map<string,number>()
    for(const t of [...row.steps].sort((a,b)=>a.start-b.start)) {
      const reason=t.reason??(t.method==='wait'?'actionInterval':undefined)
      if(!reason)continue
      const key=['relationStable','chatReady','receiptPoll','receiptStable'].includes(reason)?'resultPoll':reason
      const item=groups.get(key)??{ms:0,count:0}
      item.ms+=Math.max(0,t.end-Math.max(t.start,until.get(key)??0))
      item.count++
      until.set(key,Math.max(t.end,until.get(key)??0))
      groups.set(key,item)
    }
  }
  return [...groups].sort((a,b)=>b[1].ms-a[1].ms)
}
// 时间只按当前筛选的浏览器层汇总。工具层包含模型、调度和浏览器，不能再加一次。
function Efficiency({rows}:{rows:TimingBatch[]}){
  const browser=rows.filter(b=>b.layer!=='tool')
  const tools=rows.filter(b=>b.layer==='tool')
  const costs=new Map<string,{time:number,count:number}>()
  let duration=0
  for(const b of browser){
    const cost=costs.get(b.op)??{time:0,count:0}
    duration+=b.end-b.start
    cost.time+=b.end-b.start
    cost.count++
    costs.set(b.op,cost)
  }
  const slow=[...costs].sort((a,b)=>b[1].time-a[1].time).slice(0,3)
  const wait=breakdown(browser).find(([key])=>key==='actionInterval')?.[1]
  const model=tools.flatMap(b=>b.steps.filter(t=>t.reason==='model' && t.status==='ok'))
  const recent=rows.reduce((n,b)=>Math.max(n,b.end),0)
  if(!rows.length)return null
  return <div className="stack" aria-label="互关效率诊断">
    <strong>执行效率诊断 · 试用</strong>
    <small>当前筛选 · 最新计时 {at(recent)}{tools.length>0 && <> · 工具跳过 {tools.filter(b=>b.status==='skipped').length} 次 · 模型实测 {model.length?ms(model.reduce((n,t)=>n+t.end-t.start,0))+'（'+model.length+' 次）':'暂无'}</>}</small>
    {!!duration && <small>浏览器累计 {ms(duration)} · 动作间隔 {wait?ms(wait.ms)+'（占 '+Math.round(100*wait.ms/duration)+'%）':'暂无记录'}</small>}
    {!!slow.length && <div className="bar">{slow.map(([op,cost])=><span key={op}>{label(op)} · {cost.count} 次 · 累计 {ms(cost.time)} · 平均 {ms(Math.round(cost.time/cost.count))}</span>)}</div>}
  </div>
}
function modelTime(b:TimingBatch){
  const hit=b.steps.find(t=>t.reason==='model' && t.status==='ok')
  return hit?'模型 '+ms(hit.end-hit.start):'模型缺测或同响应已计'
}
function exportTimes(order:Order,list:TimingBatch[]){
  const rows=[['执行单','平台','轮次','调用编号','操作','调用开始北京时间','调用结束北京时间','调用耗时ms','调用状态','错误码','步骤','动作','方法','开始北京时间','结束北京时间','耗时ms','抽取等待ms','状态','距上次调用结束ms','距上一步结束ms（负值表示重叠）','层级','工具调用编号','业务操作编号','计时原因','执行器','模型计时']]
  const last=new Map<string,number>()
  for(const b of [...list].reverse()){
    const base=[order.id,order.account.platform,b.attempt,b.call,b.op,at(b.start),at(b.end),String(b.end-b.start),b.status,b.code||'']
    const layer=b.layer==='tool'?'工具':'浏览器'
    const link=b.parent||b.call
    const extra=[layer,link,b.operationId||'']
    const info=[order.attempts.find(a=>a.id===b.attempt)?.manual?.agent||'',b.layer==='tool'?modelTime(b):'']
    const prior=last.get(b.attempt+layer)
    const gap=prior?String(b.start-prior):''
    if(!b.steps.length)rows.push([...base,'','','','','','','','',gap,'',...extra,'',...info])
    for(const [i,t] of b.steps.entries())rows.push([...base,String(t.seq),t.phase,t.method,at(t.start),at(t.end),String(t.end-t.start),String(t.planned??''),t.status,t.seq===1?gap:'',i?String(t.start-b.steps[i-1].end):'',...extra,t.reason||'',info[0],i?'':info[1]])
    last.set(b.attempt+layer,b.end)
  }
  const file=URL.createObjectURL(new Blob(['\ufeff'+rows.map(r=>r.map(s=>s.includes(',')?'"'+s+'"':s).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'}))
  const a=document.createElement('a')
  a.download='平台计时-'+order.id+'.csv'
  a.href=file
  a.click()
  setTimeout(()=>URL.revokeObjectURL(file),1000)
}
export function PlatformTimes({order}:{order:Order}){
  const [all,set]=useState<TimingBatch[]>(),[busy,working]=useState(false),[error,fail]=useState('')
  const [layer,choose]=useState('')
  const [round,pick]=useState(''),[op,select]=useState(''),[page,go]=useState(0)
  async function load(){
    working(true)
    fail('')
    try {
      const calls=new Map<string,TimingBatch>()
      let before:number|undefined
      do {
        const data:TimePage=await api('orders/times',{id:order.id,before})
        for(const b of data.rows){
          const prior=calls.get(b.call)
          if(prior){
            const seen=new Set(prior.steps.map(t=>t.seq))
            prior.steps.push(...b.steps.filter(t=>!seen.has(t.seq)))
          }
          else calls.set(b.call,b)
        }
        before=data.before
      }while(before)
      for(const item of calls.values()){
        item.steps.sort((a,b)=>a.seq-b.seq)
        if(item.parent) item.operationId=calls.get(item.parent)?.operationId
      }
      set([...calls.values()].sort((a,b)=>b.start-a.start))
      go(0)
    }catch(e){fail((e as Error).message)}
    finally{working(false)}
  }
  const linked=new Set(all?.filter(b=>b.layer==='tool' && b.op===op).map(b=>b.call))
  const rows=all?.filter(b=>(!layer||(b.layer??'browser')===layer)&&(!round||b.attempt===round)&&(!op||b.op===op||!!b.parent&&linked.has(b.parent)))??[]
  const groups=breakdown(rows)
  const toolOnly=rows.every(b=>b.layer==='tool')
  const totals=rows.filter(b=>toolOnly||b.layer!=='tool').map(b=>b.end-b.start).sort((a,b)=>a-b)
  const percentile=(q:number)=>ms(totals[Math.ceil(q*totals.length)-1])
  const number=(id:string)=>order.attempts.find(a=>a.id===id)?.manual?.number??'–'
  return <section className="box pad stack">
    <div className="bar"><h2>平台步骤计时</h2>
      <button disabled={busy} onClick={load}>{busy?'读取中…':all?'刷新计时':'查看计时'}</button>
    </div>
    {order.task.kind==='tender_research' && <small>公告统计中台检索和客户端可观测的工具、模型及资料请求。外部智能体自行浏览的耗时无法拆分。</small>}
    {error&&<p className="warn">{error}</p>}
    {all && !all.length && <small>暂无计时回传。旧版执行单不补算耗时。</small>}
    {!!all?.length && <>
      <div className="bar">
        <select aria-label="筛选轮次" value={round} onChange={e=>{pick(e.target.value);go(0)}}>
          <option value="">全部轮次</option>{all.some(b=>b.attempt===order.id) && <option value={order.id}>中台检索</option>}{order.attempts.filter(a=>a.manual).map(a=><option key={a.id} value={a.id}>第 {number(a.id)} 轮</option>)}
        </select>
        <select aria-label="计时层级" value={layer} onChange={e=>{choose(e.target.value);go(0)}}>
          <option value="">全部层级</option><option value="tool">工具请求</option><option value="browser">浏览器调用</option>
        </select>
        <select aria-label="筛选操作" value={op} onChange={e=>{select(e.target.value);go(0)}}>
          <option value="">全部操作</option>{[...new Set(all.map(b=>b.op))].map(k=><option key={k} value={k}>{label(k)}</option>)}
        </select>
        <button disabled={!rows.length} onClick={()=>exportTimes(order,rows)}>导出明细 CSV</button>
      </div>
      <small>工具请求 {rows.filter(b=>b.layer==='tool').length} 次 · 浏览器调用 {rows.filter(b=>b.layer!=='tool').length} 次 · {rows.reduce((n,b)=>n+b.steps.length,0)} 步 · 异常或中断 {rows.filter(b=>['error','interrupted'].includes(b.status)).length} 次
        {!!totals.length && <> · {toolOnly?'工具':'浏览器'}耗时 P50 {percentile(.5)} · P95 {percentile(.95)}</>}</small>
      {['dy_mutual','xhs_mutual'].includes(order.task.kind) && <Efficiency rows={rows}/>}
      {!!groups.length && <div className="bar">{groups.map(([key,v])=><span key={key}>{label(key)} {ms(v.ms)} · {v.count} 步</span>)}</div>}
      <small>北京时间。模型请求含网络，取自 DSH 响应流或 Hermes 请求事件。同一响应仅计一次，缺少事件时不估算。工具调度已扣除浏览器调用和显式等待。两层耗时及并行步骤会重叠，请勿相加。旧记录无分类。</small>
      {rows.slice(page*15,page*15+15).map(b=>{
        const prev=all.slice(all.indexOf(b)+1).find(p=>p.attempt===b.attempt && (p.layer==='tool')===(b.layer==='tool'))
        const wait=breakdown([b]).find(([key])=>key==='actionInterval')?.[1].ms??0
        return <details key={b.call}>
          <summary>{b.layer==='tool'?'工具':'浏览器'} · {b.attempt===order.id?'中台检索':'第 '+number(b.attempt)+' 轮'} · {at(b.start)} · {label(b.op)} · {label(b.status)} {b.code} · {ms(b.end-b.start)} · 动作间隔 {ms(wait)}{b.layer==='tool' && <> · {order.attempts.find(a=>a.id===b.attempt)?.manual?.agent || '执行器未知'} · {modelTime(b)}</>}</summary>
          <small>结束 {at(b.end)} · {b.op} · 调用 {b.call.slice(0,8)} · 关联 {(b.parent||b.call).slice(0,8)} · {b.steps.length} 步 {prev?.attempt===b.attempt&&<> · 距上次调用结束 {ms(b.start-prev.end)}</>}</small>
          <div className="table-wrap"><table><thead><tr>{['序号','动作','计时原因','方法','开始','结束','间隔 ms','抽取等待','耗时','状态'].map(t=><th key={t}>{t}</th>)}</tr></thead>
            <tbody>{b.steps.map((t,i)=><tr key={t.seq}><td>{t.seq}</td><td>{label(t.phase||b.op)}</td><td>{label(t.reason||'–')}</td><td title={t.method}>{label(t.method)}</td>
              <td>{at(t.start).slice(11)}</td><td>{at(t.end).slice(11)}</td><td>{i?t.start-b.steps[i-1].end:'–'}</td><td>{t.planned===undefined?'–':ms(t.planned)}</td>
              <td>{ms(t.end-t.start)}</td><td>{label(t.status)}</td></tr>)}</tbody></table></div>
        </details>
      })}
      {rows.length>15&&<div className="bar"><button disabled={!page} onClick={()=>go(page-1)}>上一页</button>
        {page+1} / {Math.ceil(rows.length/15)}<button disabled={(page+1)*15>=rows.length} onClick={()=>go(page+1)}>下一页</button></div>}
    </>}
  </section>
}
