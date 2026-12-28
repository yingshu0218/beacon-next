import { useState } from 'react'
import type { Order } from '../../packages/core/model'
import type { TimingBatch, TimePage } from '../../packages/core/step-times'
import { api } from './api'

const labels:Record<string,string>={
  check:'身份核验',account_check:'核对账号',search:'搜索',search_batch:'搜索用户',search_open:'打开搜索',
  search_focus:'聚焦搜索框',search_input:'输入关键词',search_submit:'提交搜索',search_tab:'切换标签',
  scan:'读取结果',list_notes:'读取作品',scroll_results:'滚动结果',results_scroll:'滚动结果',sort_switch:'切换排序',
  profile_open:'打开主页',open_home:'打开主页',profile_expand:'展开简介',profile_close:'关闭主页',leave_home:'离开主页',
  follow:'关注',follow_home:'主页关注',verify_follow:'复核关注',message_open:'打开私信',open_chat:'打开会话',
  message_focus:'聚焦编辑框',message_input:'输入首信',message_send:'发送首信',message_close:'关闭私信',
  read_chat:'核对会话',message:'私信',note_open:'打开作品',note_close:'关闭作品',comments_reveal:'展开评论',
  comments_scroll:'滚动评论',commenter_open:'打开评论者主页',end:'关闭空间',wait:'动作等待',
  'page.evaluate':'读取页面','page.goto':'导航加载','page.waitForFunction':'等待页面条件','page.waitForEvent':'等待事件',
  'page.close':'关页','page.click':'点击','keyboard.type':'键入','keyboard.press':'按键','mouse.click':'鼠标点击',
  'mouse.move':'鼠标移动','mouse.wheel':'滚轮','space.newPage':'新建页面','space.pages':'检查页面',
  ok:'完成',error:'异常',interrupted:'中断',skipped:'跳过',
}
const label=(s:string)=>labels[s]||s
const at=(n:number)=>new Date(n+28800000).toISOString().slice(0,23).replace('T',' ')
const ms=(n:number)=>Math.max(0,n).toLocaleString('zh-CN')+' ms'
function exportTimes(order:Order,list:TimingBatch[]){
  const rows=[['执行单','平台','轮次','调用编号','操作','调用开始北京时间','调用结束北京时间','调用耗时ms','调用状态','错误码','步骤','动作','方法','开始北京时间','结束北京时间','耗时ms','抽取等待ms','状态','距上次调用结束ms','距上一步结束ms（负值表示重叠）']]
  let last=0,attempt=''
  for(const b of [...list].reverse()){
    const base=[order.id,order.account.platform,b.attempt,b.call,b.op,at(b.start),at(b.end),String(b.end-b.start),b.status,b.code||'']
    const gap=last && b.attempt===attempt?String(b.start-last):''
    if(!b.steps.length)rows.push([...base,'','','','','','','','',gap,''])
    for(const [i,t] of b.steps.entries())rows.push([...base,String(t.seq),t.phase,t.method,at(t.start),at(t.end),String(t.end-t.start),String(t.planned??''),t.status,t.seq===1?gap:'',i?String(t.start-b.steps[i-1].end):''])
    last=b.end
    attempt=b.attempt
  }
  const file=URL.createObjectURL(new Blob(['\ufeff'+rows.map(r=>r.join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'}))
  const a=document.createElement('a')
  a.download='平台计时-'+order.id+'.csv'
  a.href=file
  a.click()
  setTimeout(()=>URL.revokeObjectURL(file),1000)
}
export function PlatformTimes({order}:{order:Order}){
  const [all,set]=useState<TimingBatch[]>(),[busy,working]=useState(false),[error,fail]=useState('')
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
          if(prior)prior.steps.push(...b.steps)
          else calls.set(b.call,b)
        }
        before=data.before
      }while(before)
      for(const item of calls.values())item.steps.sort((a,b)=>a.seq-b.seq)
      set([...calls.values()].sort((a,b)=>b.start-a.start))
      go(0)
    }catch(e){fail((e as Error).message)}
    finally{working(false)}
  }
  const rows=all?.filter(b=>(!round||b.attempt===round)&&(!op||b.op===op))??[]
  const totals=rows.map(b=>b.end-b.start).sort((a,b)=>a-b)
  const percentile=(q:number)=>ms(totals[Math.ceil(q*totals.length)-1])
  const number=(id:string)=>order.attempts.find(a=>a.id===id)?.manual?.number??'–'
  return <section className="box pad stack">
    <div className="bar"><h2>平台步骤计时</h2>
      <button disabled={busy} onClick={load}>{busy?'读取中…':all?'刷新计时':'查看计时'}</button>
    </div>
    {error&&<p className="warn">{error}</p>}
    {all && !all.length && <small>暂无计时回传。旧版执行单不补算耗时。</small>}
    {!!all?.length && <>
      <div className="bar">
        <select aria-label="筛选轮次" value={round} onChange={e=>{pick(e.target.value);go(0)}}>
          <option value="">全部轮次</option>{order.attempts.filter(a=>a.manual).map(a=><option key={a.id} value={a.id}>第 {number(a.id)} 轮</option>)}
        </select>
        <select aria-label="筛选操作" value={op} onChange={e=>{select(e.target.value);go(0)}}>
          <option value="">全部操作</option>{[...new Set(all.map(b=>b.op))].map(k=><option key={k} value={k}>{label(k)}</option>)}
        </select>
        <button disabled={!rows.length} onClick={()=>exportTimes(order,rows)}>导出明细 CSV</button>
      </div>
      <small>{rows.length} 次调用 · {rows.reduce((n,b)=>n+b.steps.length,0)} 步 · 异常或中断 {rows.filter(b=>['error','interrupted'].includes(b.status)).length} 次
        {!!rows.length && <> · 调用耗时 P50 {percentile(.5)} · P95 {percentile(.95)}</>}</small>
      <small>北京时间，耗时包含动作等待。负间隔表示步骤重叠。调用间隔含模型、网络和调度时间。关注和私信结果以操作证据为准。</small>
      {rows.slice(page*15,page*15+15).map(b=>{
        const prev=all[all.indexOf(b)+1]
        const wait=b.steps.filter(t=>t.method==='wait').reduce((n,t)=>n+t.end-t.start,0)
        return <details key={b.call}>
          <summary>第 {number(b.attempt)} 轮 · {at(b.start)} · {label(b.op)} · {label(b.status)} {b.code} · {ms(b.end-b.start)} · 等待 {ms(wait)}</summary>
          <small>结束 {at(b.end)} · {b.op} · {b.steps.length} 步 {prev?.attempt===b.attempt&&<> · 距上次调用结束 {ms(b.start-prev.end)}</>}</small>
          <div className="table-wrap"><table><thead><tr>{['序号','动作','方法','开始','结束','间隔 ms','抽取等待','耗时','状态'].map(t=><th key={t}>{t}</th>)}</tr></thead>
            <tbody>{b.steps.map((t,i)=><tr key={t.seq}><td>{t.seq}</td><td>{label(t.phase||b.op)}</td><td title={t.method}>{label(t.method)}</td>
              <td>{at(t.start).slice(11)}</td><td>{at(t.end).slice(11)}</td><td>{i?t.start-b.steps[i-1].end:'–'}</td><td>{t.planned===undefined?'–':ms(t.planned)}</td>
              <td>{ms(t.end-t.start)}</td><td>{label(t.status)}</td></tr>)}</tbody></table></div>
        </details>
      })}
      {rows.length>15&&<div className="bar"><button disabled={!page} onClick={()=>go(page-1)}>上一页</button>
        {page+1} / {Math.ceil(rows.length/15)}<button disabled={(page+1)*15>=rows.length} onClick={()=>go(page+1)}>下一页</button></div>}
    </>}
  </section>
}
