import { useState } from 'react'
import { ChevronRight } from 'lucide-react'
import type { Contact } from '../../packages/core/contacts'
import { isLegacyDm, type Order } from '../../packages/core/model'
import { day, Empty, External, go, Heading, StatusTag, Tabs, useApp } from './ui'

export function DataTabs({ contacts = false }: { contacts?: boolean }) {
  const { route } = useApp()
  return <Tabs items={{ leads: '有效线索', tenders: '招投标线索', contacts: '联系记录', mutual: '互关记录',evidence:'操作与证据' }}
    value={route.tab==='evidence'?'evidence':route.tab==='mutual' ? 'mutual' : contacts ? 'contacts' : route.tab?.startsWith('tenders') ? 'tenders' : 'leads'}
    change={tab => go('data', '', tab === 'leads' ? '' : tab)} />
}

function summary(rows: Contact[]) {
  const users = new Set(rows.map(c => c.projectId + '/' + c.platform + '/' + c.userId))
  const notes = new Set(rows.map(c => c.projectId + '/' + c.platform + '/' + c.noteId))
  const dm = rows.filter(c => c.channel === 'dm').length
  const reply = rows.length - dm
  return [dm && dm + ' 条私信', reply && reply + ' 条回复', users.size + ' 位用户', notes.size + ' 个作品'].filter(Boolean).join(' · ')
}
const isDm = (c: Contact) => c.channel === 'dm'
const action = (c: Contact) => isDm(c) ? '私信' : '回复'
const clock = (ms: number) => new Date(ms + 8 * 3600000).toISOString().slice(11, 19)
const who = (c: Contact) => c.nickname || '用户 ' + c.userId.slice(-6)
const note = (c: Contact) => c.platform + ' · ' + (c.noteTitle || (c.platform === '抖音' ? '作品 ' : '笔记 ') + c.noteId.slice(-6))
const source = (c: Contact) => c.source === 'receipt' ? '发送回执' : '旧报告补录'

export function NoteLink({ id }: { id: string }) {
  if (!/^[a-f0-9]{24}$/.test(id)) return null
  return <External href={'https://www.xiaohongshu.com/explore/' + id}>打开原笔记</External>
}

function ContactFollowUp({contact:c}:{contact:Contact}) {
  const {command}=useApp()
  const data=c.followUp
  return <form className="stack" onSubmit={event=>{
    event.preventDefault()
    const fields=new FormData(event.currentTarget)
    void command({op:'xhsFollowUp',id:c.id,previous:data?.updatedAt??0,
      replied:fields.has('replied'),handled:fields.has('handled'),converted:fields.has('converted')},'已保存跟进结果')
  }}>
    <strong>后续跟进</strong>
    <small>仅勾选已核实的结果。保存后不会发送消息或改变任务计数。</small>
    <div className="bar">
      <label className="check"><input type="checkbox" name="replied" defaultChecked={data?.replied}/>客户已回复</label>
      <label className="check"><input type="checkbox" name="handled" defaultChecked={data?.handled}/>人工已跟进</label>
      <label className="check"><input type="checkbox" name="converted" defaultChecked={data?.converted}/>已成交</label>
    </div>
    <div className="bar">
      <small>{data?'更新于 '+day(data.updatedAt)+' '+clock(data.updatedAt)+'（北京）':'尚未记录'}</small>
      <button type="submit" className="btn">保存跟进结果</button>
    </div>
  </form>
}

export function OrderContacts({ order }: { order: Order }) {
  const { s } = useApp()
  const rows = (s.contacts || []).filter(c => !c.corrected && c.orderId === order.id).sort((a, b) => a.ordinal - b.ordinal)
  if (!rows.length && !order.stats.sent) return null
  return (
    <section className="box pad stack">
      <div className="bar">
        <h2>联系记录</h2>
        <a href={'#data//contacts-' + order.id}>查看全部明细 <ChevronRight /></a>
      </div>
      {rows.length > 0 && <small>{summary(rows)} · 北京时间</small>}
      {order.account.platform==='小红书' && rows.length>0 && <p>人工记录 {rows.filter(c=>c.followUp).length} / {rows.length} 条
        · 客户回复 {rows.filter(c=>c.followUp?.replied).length} 条 · 已跟进 {rows.filter(c=>c.followUp?.handled).length} 条
        · 成交 {rows.filter(c=>c.followUp?.converted).length} 条</p>}
      {rows.length < order.stats.sent && <p className="warn">另有 {order.stats.sent - rows.length} 条已确认的{isLegacyDm(order.task.kind) ? '私信' : '回复'}缺少逐条明细。</p>}
      {rows.slice(-5).map(c => (
        <div key={c.id} className="contact-line">
          <time>{clock(c.confirmedAt)}</time>
          <div>
            <a href={'#data/' + encodeURIComponent(c.id) + '/contacts-' + order.id}>{who(c)} <ChevronRight /></a>
            <small>{note(c)}</small>
            {c.commentText && <p className="contact-quote">{c.commentText}</p>}
          </div>
          <div>{c.replyText}<small>{c.template ? '话术 ' + c.template : 'AI 生成'} · {source(c)}</small></div>
        </div>
      ))}
    </section>
  )
}

export function Contacts() {
  const { s, route, projectId } = useApp()
  const [query, search] = useState('')
  const [person, setPerson] = useState<Pick<Contact, 'projectId' | 'platform' | 'userId'>>()
  const [date, setDate] = useState('')
  const [origin, setOrigin] = useState('')
  const [selected, select] = useState(route.id || '')
  const order = route.tab?.startsWith('contacts-') ? route.tab.slice('contacts-'.length) : ''
  const orders = new Map(s.orders.map(o => [o.id, o]))
  const archived=new Map((s.archivedResults || []).map(r=>[r.id,r.taskName]))
  const q = query.trim().toLowerCase()
  const rows = (s.contacts || []).filter(c => !c.corrected &&
    (!projectId || c.projectId === projectId) && (!order || c.orderId === order) &&
    (!date || day(c.confirmedAt) === date) && (!origin || c.source === origin) &&
    (person ? c.projectId === person.projectId && c.platform === person.platform && c.userId === person.userId :
      !q || [who(c), c.userId, note(c), c.noteId, c.noteText, c.commentId, c.commentText, c.replyId, c.reason, c.parentText, ...(c.tags||[]),
      c.replyText, c.keyword, c.orderId, orders.get(c.orderId)?.task.name || archived.get(c.orderId)].some(v => v?.toLowerCase().includes(q)))
  ).sort((a, b) => b.confirmedAt - a.confirmedAt || b.ordinal - a.ordinal)
  const c = rows.find(row => row.id === selected) || rows[0]
  const selectedOrder = c && orders.get(c.orderId)
  function reset(contact?: Contact) {
    search(contact?.userId || '')
    setPerson(contact && { projectId: contact.projectId, platform: contact.platform, userId: contact.userId })
    setDate('')
    setOrigin('')
    select('')
    if (order) go('data', '', 'contacts')
  }
  return (
    <>
      <Heading title="数据中心" sub={summary(rows)} />
      <DataTabs contacts />
      <div className="stack">
        <div className="tools">
          <input className="contact-search" aria-label="搜索联系记录" type="search" value={query}
            placeholder="搜索笔记标题、正文、昵称、评论、私信、回复或编号"
            onChange={e => { setPerson(undefined); search(e.target.value) }} />
          <select aria-label="记录来源" value={origin} onChange={e => setOrigin(e.target.value)}>
            <option value="">全部来源</option>
            <option value="receipt">发送回执</option>
            <option value="report">旧报告补录</option>
          </select>
          <input aria-label="回复日期" type="date" value={date} onChange={e => setDate(e.target.value)} />
          <button className="link" onClick={() => reset()}>清除筛选</button>
        </div>
        {order && <div className="bar"><a href={'#orders/' + order}>来自执行单 · {orders.get(order)?.task.name || order}</a>
          <button className="link" onClick={() => go('data', '', 'contacts')}>查看所有执行单</button></div>}
        {!c ? <Empty>当前条件下没有联系记录</Empty> :
          <div className="detail-grid data-grid">
            <div className="table-wrap">
              <table>
                <thead><tr><th>用户 / 原评论 / 来源</th><th>已发私信 / 回复</th><th>确认时间（北京）</th></tr></thead>
                <tbody>
                  {rows.map(row => (
                    <tr key={row.id} className={row.id === c.id ? 'chosen' : ''} onClick={() => select(row.id)}>
                      <td>
                        <button className="comment" aria-pressed={row.id === c.id}>{who(row)}</button>
                        {row.commentText && <p className="contact-quote">{row.commentText}</p>}
                        <small>{note(row)}</small>
                      </td>
                      <td>{row.replyText}<small>{row.template ? '话术 ' + row.template : 'AI 生成'} · {source(row)}</small></td>
                      <td>{day(row.confirmedAt)}<small>{clock(row.confirmedAt)}</small></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <section className="box pad stack lead-info contact-detail">
              <div className="bar"><h2>{who(c)}</h2>
                <button className="link" onClick={() => reset(c)}>查看该用户历史</button></div>
              <div className="contact-source" key={c.id}>
                <div className="bar">
                  <strong>{c.noteTitle || note(c)}</strong>
                  {c.platform === '小红书' && <NoteLink id={c.noteId} />}
                  {c.platform==='抖音' && c.path && <External href={'https://www.douyin.com'+c.path}>打开原作品</External>}
                </div>
                {c.platform === '小红书' && (c.noteText
                  ? <><p className="note-body" tabIndex={0} aria-label="笔记原文">{c.noteText}</p>
                      {c.noteTextTruncated && <small>正文较长，仅保存前 32768 个字符。可打开原笔记查看全文。</small>}</>
                  : <small>这条回执没有保存笔记正文。</small>)}
              </div>
              {c.platform==='小红书' && <ContactFollowUp key={c.id+'-'+(c.followUp?.updatedAt??0)} contact={c}/>}
              <dl className="kv contact-copy">
                {c.dateText && <><dt>原评论时间</dt><dd>{c.dateText}</dd></>}
                {c.parentText && <><dt>上级评论</dt><dd>{c.parentText}</dd></>}
                {c.reason && <><dt>筛选依据</dt><dd>{c.reason}</dd></>}
                {!!c.tags?.length && <><dt>线索标签</dt><dd>{c.tags.join(' · ')}</dd></>}
                <dt>原评论</dt><dd>{c.commentText || '未记录'}</dd>
                <dt>{action(c)} · {c.template ? '话术 ' + c.template : 'AI 生成'}</dt><dd>{c.replyText}</dd>
              </dl>
              <hr />
              <dl className="kv">
                <dt>所属项目</dt><dd>{selectedOrder?.project.name || s.projects.find(p=>p.id===c.projectId)?.name || c.projectId}</dd>
                <dt>来源任务</dt><dd>{selectedOrder?.task.name || archived.get(c.orderId) || c.taskId}</dd>
                {selectedOrder && <><dt>执行单状态</dt><dd><StatusTag order={selectedOrder} /></dd></>}
                <dt>平台</dt><dd>{c.platform}</dd>
                <dt>执行账号</dt><dd>{c.account}</dd>
                <dt>用户编号</dt><dd>{c.userId}</dd>
                <dt>搜索词</dt><dd>{c.keyword || '未记录'}</dd>
                <dt>作品编号</dt><dd>{c.noteId}</dd>
                <dt>原评论编号</dt><dd>{c.commentId}</dd>
                {c.parentCommentId && <><dt>上级评论编号</dt><dd>{c.parentCommentId}</dd></>}
                <dt>{action(c)}编号</dt><dd>{c.replyId}</dd>
                <dt>确认时间</dt><dd>{day(c.confirmedAt)} {clock(c.confirmedAt)}</dd>
                <dt>记录来源</dt><dd>{source(c)}</dd>
                <dt>单内序号</dt><dd>第 {c.ordinal} 条</dd>
              </dl>
              {selectedOrder ? <a href={'#orders/' + c.orderId}>查看执行单 <ChevronRight /></a> : <small>执行过程已清理，联系明细已保留</small>}
            </section>
          </div>}
      </div>
    </>
  )
}
