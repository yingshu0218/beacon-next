import { useState } from 'react'
import { DataTabs } from './contacts'
import { dateTime, day, Empty, External, Heading, useApp } from './ui'
import type { MutualRecord } from '../../packages/core/mutual'

const labels = {confirmed:'成功',failed:'失败',unknown:'结果不明',pending:'待核实',skipped:'已跳过',requested:'已请求，待批准'}
const status = (s?:MutualRecord['message']) => s ? labels[s] : '未发送'
export function MutualRecords() {
  const {s,projectId,route}=useApp()
  const [platform,setPlatform]=useState('')
  const [account,setAccount]=useState('')
  const [date,setDate]=useState('')
  const [query,setQuery]=useState('')
  const [follow,setFollow]=useState('')
  const [message,setMessage]=useState('')
  const [selected,select]=useState('')
  const all=(s.mutualRecords || []).filter(r=>(!projectId || projectId===r.projectId) && (!route.id || route.id===r.orderId))
  const rows=all.filter(r=>(!platform || platform===r.platform) && (!account || account===r.account) &&
    (!date || date===day(r.at)) && (!follow || r.follow===follow) && (!message || (r.message || 'none')===message) &&
    [r.userId,r.nickname,r.keyword,r.source,r.taskName,r.account,r.noteId,r.reason].some(v=>v?.toLowerCase().includes(query.trim().toLowerCase())))
  const row=rows.find(r=>r.id===selected) || rows[0]
  const choices=Object.entries(labels).filter(([key])=>key!=='requested').map(([k,v])=><option key={k} value={k}>{v}</option>)
  const accounts=Array.from(new Set(all.filter(r=>!platform || platform===r.platform).map(r=>r.account)))
  const historical=(s.archivedResults || []).filter(r=>(!projectId || projectId===r.projectId) && (!route.id || r.id===route.id) &&
    (!platform || platform===r.platform) && (!account || account===r.account) && ['xhs_mutual','dy_mutual'].includes(r.kind))
  return <>
    <Heading title="数据中心" sub={'互关记录 '+rows.length+' 条 · 新增关注 '+rows.filter(r=>r.follow==='confirmed').length+' 人 · 已确认私信 '+rows.filter(r=>r.message==='confirmed').length+' 条 · 已回关 '+rows.filter(r=>r.follow==='confirmed' && r.reciprocal==='yes').length+' 人'} />
    <DataTabs />
    <div className="stack">
      {route.id && <a href="#data//mutual">查看全部互关记录</a>}
      <div className="tools">
        <input type="search" aria-label="查找互关记录" placeholder="昵称、用户 ID、任务或关键词" value={query} onChange={e=>setQuery(e.target.value)}/>
        <select aria-label="互关平台" value={platform} onChange={e=>{setPlatform(e.target.value);setAccount('')}}>
          <option value="">全部平台</option><option>小红书</option><option>抖音</option>
        </select>
        <select aria-label="执行账号" value={account} onChange={e=>setAccount(e.target.value)}>
          <option value="">全部账号</option>{accounts.map(a=><option key={a}>{a}</option>)}
        </select>
        <select aria-label="关注结果" value={follow} onChange={e=>setFollow(e.target.value)}><option value="">全部关注状态</option>{choices}<option value="requested">{labels.requested}</option></select>
        <select aria-label="私信结果" value={message} onChange={e=>setMessage(e.target.value)}><option value="">全部私信状态</option><option value="none">未发送</option>{choices}</select>
        <input aria-label="互关日期" type="date" value={date} onChange={e=>setDate(e.target.value)}/>
        <button className="link" onClick={()=>{setQuery('');setDate('');setFollow('');setMessage('');setPlatform('');setAccount('')}}>清除筛选</button>
      </div>
      {!!historical.length && <small>已清理执行单的历史汇总（包含已保留明细） · 关注 {historical.reduce((n,x)=>n+(x.stats.followed||0),0)} 人 · 私信 {historical.reduce((n,x)=>n+(x.stats.sent||0),0)} 条。旧版本仅有汇总的用户无法逐人还原。</small>}
      {!row ? <Empty>暂无符合条件的互关明细</Empty> : <div className="detail-grid data-grid">
        <div className="table-wrap"><table>
          <thead><tr><th>用户 / 来源</th><th>关注</th><th>私信</th><th>北京时间</th></tr></thead>
          <tbody>{rows.map(r=><tr key={r.id} className={row.id===r.id?'chosen':''} onClick={()=>select(r.id)}>
            <td><button className="comment">{r.nickname||r.userId}</button><small>{r.platform} · {r.source} · {r.keyword}</small></td>
            <td>{status(r.follow)}</td><td>{status(r.message)}</td><td>{dateTime(r.at)}</td>
          </tr>)}</tbody>
        </table></div>
        <section className="box pad stack" style={{overflowWrap:'anywhere'}}>
          <div className="bar"><h2>{row.nickname || '用户资料'}</h2>
            <External href={(row.platform==='抖音'?'https://www.douyin.com/user/':'https://www.xiaohongshu.com/user/profile/')+encodeURIComponent(row.userId)}>打开主页</External></div>
          <small>{row.platform} · {row.userId} {row.region}</small>
          {row.profile && <p>{row.profile}</p>}
          <div>项目 · {s.projects.find(p=>p.id===row.projectId)?.name || row.projectId}<small>{row.taskName} · 执行账号 {row.account}</small></div>
          <div>来源 · {row.source} {row.keyword} {row.noteId}<small>{row.reason}</small></div>
          <div>关注 · {status(row.follow)} {row.followAt?dateTime(row.followAt):''}<small>{row.followDetail}</small></div>
          <div>私信 · {status(row.message)} {row.messageAt?dateTime(row.messageAt):''}<small>{row.messageDetail}</small></div>
          <div>当前回关 · {row.follow!=='confirmed'?'不适用':row.reciprocal?{yes:'已回关',no:'未回关',pending:'待核实',lost:'已取消',invalid:'无效',unknown:'结果不明'}[row.reciprocal]:'尚未观察'}
            <small>{row.firstReciprocalAt&&'首次回关 '+dateTime(row.firstReciprocalAt)} {row.checkedAt&&'最近核实 '+dateTime(row.checkedAt)}</small></div>
          {s.businessRecords?.some(r=>r.orderId===row.orderId&&r.target===row.userId)&&<a href={'#data/'+row.orderId+'/evidence'}>查看关注与私信证据</a>}
          {row.text && <p className="contact-quote">{row.message==='confirmed'?'已发正文':'拟发正文'} · {row.text}</p>}
          {s.orders.some(o=>o.id===row.orderId) && <a href={'#orders/'+row.orderId}>查看执行单</a>}
        </section>
      </div>}
    </div>
  </>
}
