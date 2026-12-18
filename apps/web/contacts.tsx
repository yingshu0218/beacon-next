import { useState } from 'react'
import { ChevronRight } from 'lucide-react'
import type { Contact } from '../../packages/core/contacts'
import type { Order } from '../../packages/core/model'
import { day, Empty, go, Heading, StatusTag, Tabs, useApp } from './ui'

export function DataTabs({ contacts = false }: { contacts?: boolean }) {
  const { route } = useApp()
  return <Tabs items={{ leads: '有效线索', tenders: '招投标线索', contacts: '联系记录' }}
    value={contacts ? 'contacts' : route.tab?.startsWith('tenders') ? 'tenders' : 'leads'}
    change={tab => go('data', '', tab === 'leads' ? '' : tab)} />
}

function summary(rows: Contact[]) {
  const users = new Set(rows.map(c => c.projectId + '/' + c.platform + '/' + c.userId))
  const notes = new Set(rows.map(c => c.projectId + '/' + c.platform + '/' + c.noteId))
  return rows.length + ' 条回复 · ' + users.size + ' 位用户 · ' + notes.size + ' 个作品'
}
const clock = (ms: number) => new Date(ms + 8 * 3600000).toISOString().slice(11, 19)
const who = (c: Contact) => c.nickname || '用户 ' + c.userId.slice(-6)
const note = (c: Contact) => c.platform + ' · ' + (c.noteTitle || (c.platform === '抖音' ? '作品 ' : '笔记 ') + c.noteId.slice(-6))
const source = (c: Contact) => c.source === 'receipt' ? '发送回执' : '旧报告补录'

export function OrderContacts({ order }: { order: Order }) {
  const { s } = useApp()
  const rows = (s.contacts || []).filter(c => c.orderId === order.id).sort((a, b) => a.ordinal - b.ordinal)
  if (!rows.length && !order.stats.sent) return null
  return (
    <section className="box pad stack">
      <div className="bar">
        <h2>联系记录</h2>
        <a href={'#data//contacts-' + order.id}>查看全部明细 <ChevronRight /></a>
      </div>
      {rows.length > 0 && <small>{summary(rows)} · 北京时间</small>}
      {rows.length < order.stats.sent && <p className="warn">另有 {order.stats.sent - rows.length} 条已确认的回复缺少逐条明细。</p>}
      {rows.slice(-5).map(c => (
        <div key={c.id} className="contact-line">
          <time>{clock(c.confirmedAt)}</time>
          <div><b>{who(c)}</b><small>{note(c)}</small></div>
          <div>{c.replyText}<small>话术 {c.template} · {source(c)}</small></div>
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
  const [selected, select] = useState('')
  const order = route.tab?.startsWith('contacts-') ? route.tab.slice('contacts-'.length) : ''
  const orders = new Map(s.orders.map(o => [o.id, o]))
  const q = query.trim().toLowerCase()
  const rows = (s.contacts || []).filter(c =>
    (!projectId || c.projectId === projectId) && (!order || c.orderId === order) &&
    (!date || day(c.confirmedAt) === date) && (!origin || c.source === origin) &&
    (person ? c.projectId === person.projectId && c.platform === person.platform && c.userId === person.userId :
      !q || [who(c), c.userId, note(c), c.noteId, c.commentId, c.commentText, c.replyId,
      c.replyText, c.keyword, c.orderId, orders.get(c.orderId)?.task.name].some(v => v?.toLowerCase().includes(q)))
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
            placeholder={s.publicDebug ? '搜索用户编号、作品编号、回复或单号' : '搜索昵称、用户 ID、评论、回复或单号'}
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
        {s.publicDebug && <small>公开测试站显示匿名编号。完整用户信息和评论原文保存在执行电脑的任务目录。</small>}
        {!c ? <Empty>当前条件下没有联系记录</Empty> :
          <div className="detail-grid data-grid">
            <div className="table-wrap">
              <table>
                <thead><tr><th>联系用户 / 来源作品</th><th>已发回复</th><th>确认时间（北京）</th></tr></thead>
                <tbody>
                  {rows.map(row => (
                    <tr key={row.id} className={row.id === c.id ? 'chosen' : ''} onClick={() => select(row.id)}>
                      <td><button className="comment" aria-pressed={row.id === c.id}>{who(row)}</button><small>{note(row)}</small></td>
                      <td>{row.replyText}<small>话术 {row.template} · {source(row)}</small></td>
                      <td>{day(row.confirmedAt)}<small>{clock(row.confirmedAt)}</small></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <section className="box pad stack lead-info contact-detail">
              <div className="bar"><h2>{who(c)}</h2>
                <button className="link" onClick={() => reset(c)}>查看该用户历史</button></div>
              <dl className="kv">
                <dt>所属项目</dt><dd>{selectedOrder?.project.name || c.projectId}</dd>
                {selectedOrder && <><dt>执行单状态</dt><dd><StatusTag order={selectedOrder} /></dd></>}
                <dt>平台</dt><dd>{c.platform}</dd>
                <dt>执行账号</dt><dd>{c.account}</dd>
                <dt>用户编号</dt><dd>{c.userId}</dd>
                <dt>搜索词</dt><dd>{c.keyword || '未记录'}</dd>
                {c.noteTitle && <><dt>来源作品</dt><dd>{c.noteTitle}</dd></>}
                <dt>作品编号</dt><dd>{c.noteId}</dd>
                <dt>原评论</dt><dd>{c.masked ? '原文已隐藏' : c.commentText}</dd>
                <dt>原评论编号</dt><dd>{c.commentId}</dd>
                {c.parentCommentId && <><dt>上级评论编号</dt><dd>{c.parentCommentId}</dd></>}
                <dt>话术 {c.template}</dt><dd>{c.replyText}</dd>
                <dt>回复编号</dt><dd>{c.replyId}</dd>
                <dt>确认时间</dt><dd>{day(c.confirmedAt)} {clock(c.confirmedAt)}</dd>
                <dt>记录来源</dt><dd>{source(c)}</dd>
                <dt>单内序号</dt><dd>第 {c.ordinal} 条</dd>
              </dl>
              <a href={'#orders/' + c.orderId}>查看执行单 <ChevronRight /></a>
            </section>
          </div>}
      </div>
    </>
  )
}
