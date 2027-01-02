import {PolicyDetails,actions} from './policy-preview'
import { currentOrder, openOrderIds } from '../../packages/core/history'
import { isMutual } from '../../packages/core/mutual'
import { PlatformIncidents } from './platform-incidents'
import { PlatformTimes } from './platform-times'
import { MutualRecords } from './mutual-records'
import { useState } from 'react'
import { ArrowLeft, ChevronRight, Download, Plus, RefreshCw } from 'lucide-react'
import { AttainmentBar, CompletionReadout, orderAttainment } from './attainment'
import { missingWrite, monitoredKind, externalTender, isCommentOutreach, isCommentTask, isDyCommentTask, manualLabels, nextManualAttempt, orderGoal, pendingDyHandoff, recoveryCount, recoveryLimit, socialProgress, templates, online, type Order, type Lead } from '../../packages/core/model'
import {
  Confirm,
  dateTime,
  day,
  Empty,
  External,
  go,
  Heading,
  isLeads,
  executorLabel,
  platforms,
  quantity,
  statuses,
  StatusTag,
  Tabs,
  time,
  metricDisplay,
  useApp,
} from './ui'
import { Metrics, Steps } from './calendar'
import { BindingStatus, verificationPath } from './accounts'
import { accountLabel, isLocal, orderBinding, originalSelection } from './bindings'
import { orderGroup } from './overview-data'
import { Contacts, DataTabs, NoteLink, OrderContacts } from './contacts'
import { attemptIssues, issueMeaning } from './order-issues'
import { TenderData } from './tenders'
import { TenderFields, tenderSummary } from './tender-task'
import { TenderReports } from './tender-reports'
import { tenderKinds, type TenderKind } from '../../packages/core/tenders'

const stopReasonLabels = new Map([
  ['greetingLimit', '打招呼已达上限'],
  ['user', '人工停止'],
  ['followRollback', '关注回退'],
  ['identity', '身份不符'],
  ['workspace', '空间异常'],
  ['platform', '平台限制'],
  ['login', '登录失效'],
  ['captcha', '安全验证'],
  ['takeover', '人工接管'],
])

function OrderMarks({ o }: { o: Order }) {
  return (
    <>
      {o.dailyLimited && <span className="plat-chip">{o.dailyKind==='initial'?'日指标首单':o.dailyKind==='supplement'?'补量单':'日指标派单'}</span>}
      {o.stopReason && <span className="plat-chip">{stopReasonLabels.get(o.stopReason) ?? '其他停因'}</span>}
    </>
  )
}

export function Orders() {
  const { s, projectId, route, edit, command } = useApp()
  const batch = route.tab?.startsWith('batch-') ? route.tab.slice(6) : ''
  const [filter, status] = (batch ? '' : route.tab || '').split('~')
  const initialDate = /^\d{4}-\d\d-\d\d$/.test(filter) ? filter : ''
  const [state, setState] = useState(initialDate ? status || '' : filter)
  const [device, setDevice] = useState('')
  const [date, setDate] = useState(initialDate)
  const [q, search] = useState('')
  const [today,showToday]=useState(!batch && !route.tab)
  const [manage,setManage]=useState(false)
  const [chosen,choose]=useState<string[]>([])
  const [days,changeDays]=useState(s.retentionDays ?? 30)
  const open = openOrderIds(s)
  const list = s.orders.filter(
    (o) =>
      (!today || day(o.start) === day(s.now) || currentOrder(o,open)) &&
      (!projectId || o.project.id === projectId) &&
      (!batch || o.batchId === batch) &&
      (!date || day(o.start) === date) &&
      (!device || o.deviceId === device) &&
      (!state || (state === 'unmet' ? !missingWrite(o) && !orderAttainment(o).met : state === o.status) || (state==='waiting' && o.status==='review') || (state === 'other' && orderGroup(o.status) === 'other') ||
        (state === 'resume' && nextManualAttempt(o, s.now))) &&
      [o.task.name, o.project.name, o.id, accountLabel(s.devices, o.account), o.batchId].some((v) => v?.includes(q.trim())),
  )
  const referenced = new Set([...s.plans.map(p=>p.dependsOn), ...s.orders.map(o=>o.dependsOn)])
  const removable = list.filter(o=>!currentOrder(o,open) && !referenced.has(o.id)).map(o=>o.id)
  const selected = removable.filter(id=>chosen.includes(id))
  const order = s.orders.find((o) => o.id === route.id)
  if (order) return <OrderDetail key={order.id} o={order} />
  return (
    <>
      <Heading title="执行单" sub={'共 ' + list.length + ' 张执行单 · 按账号指标达成率实时追踪'}>
        <button onClick={()=>{setManage(!manage);choose([])}}>{manage?'退出管理':'清理记录'}</button>
        <button className="primary" onClick={() => edit({ type: 'order' })}>
          <Plus />
          新建执行单
        </button>
      </Heading>
      <div className="stack">
        {manage && <section className="box pad stack">
          <div className="tools">
            <button onClick={()=>choose(removable)}>全选符合条件的历史单（{removable.length}）</button>
            <button className="link" onClick={()=>choose([])}>取消选择</button>
            <Confirm title={'清理所选 '+selected.length+' 张执行单'} danger disabled={!selected.length}
              action={async()=>{if(await command({op:'clearOrders',ids:selected},'执行记录已清理')) choose([])}}>
              只删除所选执行单及过程日志，保留联系记录、互关记录、线索、成果统计和去重依据。清理后无法在中台恢复。
            </Confirm>
          </div>
          <div className="tools">
            <label>全站历史记录保留期限 </label>
            <select aria-label="历史记录保留期限" value={days} onChange={e=>changeDays(Number(e.target.value))}>
              {[7,15,30,90,0].map(n=><option value={n} key={n}>{n?n+' 天':'永久保留'}</option>)}
            </select>
            <Confirm title="保存保留期限" disabled={days===(s.retentionDays??30)}
              action={()=>command({op:'retention',days},'记录保留期限已更新')}>
              {days?'将清理全站已结束超过 '+days+' 天的执行过程记录，业务成果保留。':'关闭全站自动清理。'}
            </Confirm>
          </div>
          <small>进行中、待领取、待核实及被其他任务依赖的单据不会清理。可先选择全部日期，再按项目、日期和状态筛选。</small>
        </section>}
        {batch && (
          <div className="bar banner info">
            <span>同批执行单 · <code>{batch.slice(0, 8)}</code> · 每个账号独立执行</span>
            <a href="#orders">查看全部执行单</a>
          </div>
        )}
        <div className="box" style={{ overflow: 'hidden' }}>
        <div className="filter-bar">
          <select aria-label="执行单范围" value={today?'today':'all'} onChange={e=>{showToday(e.target.value==='today'); setDate('')}}>
            <option value="today">今天及仍需处理</option><option value="all">全部日期</option>
          </select>
          <input
            type="search"
            aria-label="搜索执行单"
            value={q}
            onChange={(e) => search(e.target.value)}
            placeholder="任务、项目、账号或单号"
          />
          <div className="chip-filters" role="group" aria-label="快捷状态筛选">
            {([['','全部'],['unmet','未达标'],['running','执行中'],['waiting','待人工'],['done','已完成'],['failed','失败'],['resume','待续领']] as const).map(([k,label])=>(
              <button type="button" key={k||'all'} className="filter-chip" aria-pressed={state===k} onClick={()=>setState(k)}>{label}</button>
            ))}
          </div>
          <select aria-label="设备" value={device} onChange={(e) => setDevice(e.target.value)}>
            <option value="">全部设备</option>
            {s.devices.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
          <input type="date" aria-label="执行日期" value={date} onChange={(e) => {setDate(e.target.value);showToday(false)}} />
          <button
            className="link"
            onClick={() => {
              showToday(true)
              setDate('')
              setState('')
              setDevice('')
              search('')
              go('orders')
            }}
          >
            清除
          </button>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                {manage && <th>选择</th>}
                <th>账号 / 任务 / 项目</th>
                <th>设备</th>
                <th>计划时间</th>
                <th>完成情况</th>
                <th style={{ minWidth: '170px' }}>达成率</th>
                <th>状态</th>
                <th className="col-num">操作</th>
              </tr>
            </thead>
            <tbody>
              {list.map((o) => (
                <tr key={o.id} className={o.status==='failed'?'row-fail':(o.status==='waiting'||o.status==='review')?'row-alert':''}>
                  {manage && <td><input type="checkbox" aria-label={'选择 '+o.task.name} disabled={!removable.includes(o.id)}
                    checked={selected.includes(o.id)} onChange={e=>choose(e.target.checked?[...chosen,o.id]:chosen.filter(id=>id!==o.id))}/></td>}
                  <td>
                    <a href={'#orders/' + o.id}><strong>{o.task.name}</strong></a>
                    <OrderMarks o={o}/>
                    <small>{o.project.name} · {o.account.platform}{!externalTender(o.task) && ' · ' + accountLabel(s.devices, o.account)}</small>
                    {o.message && <small className="order-message">{o.message}</small>}
                    {o.batchId && !batch && <a href={'#orders//batch-' + o.batchId}>查看同批执行单</a>}
                  </td>
                  <td>{s.devices.find((d) => d.id === o.deviceId)?.name || o.group || '自动分配'}</td>
                  <td className="mono">{dateTime(o.start)}</td>
                  <td>
                    <CompletionReadout o={o} />
                    {!externalTender(o.task) && o.attempts.at(-1)?.manual?.number && <small>第 {o.attempts.at(-1)?.manual?.number} 轮</small>}
                  </td>
                  <td>
                    <AttainmentBar o={o} />
                  </td>
                  <td>
                    <StatusTag order={o} />
                  </td>
                  <td className="col-num">
                    <a href={'#orders/' + o.id}>
                      详情
                      <ChevronRight />
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!list.length && <Empty>没有符合条件的执行单</Empty>}
        </div>
        </div>
      </div>
    </>
  )
}
const exclusionNames:Record<string,string>={history:'历史去重',irrelevant:'非目标',weak:'意向不足',promotion:'推广',chat:'已有会话',technical:'技术不可达',remaining:'未处理',eligible:'可联系',identity:'身份待核',noEntry:'无入口',excluded:'明确排除'}
const surveyLabels:Record<string,string>={partial:'部分调查',technical:'技术中断',empty:'无有效目标',done:'调查完成'}
function CommentWorkResults({order}:{order:Order}) {
  const {s}=useApp()
  const xhs=order.account.platform==='小红书'
  const reads=xhs?order.xhsReadNotes:order.dyReads
  const exclusions=xhs?order.xhsExclusions:order.dyExclusions
  const [unfinished,setUnfinished]=useState(false)
  const rows=new Map<string,{title:string;confirmed:number;pending:number;survey?:NonNullable<Order['surveys']>[string]}>()
  function work(id:string) {
    let row=rows.get(id)
    if(!row) {
      row={title:'',confirmed:0,pending:0,survey:order.surveys?.[id]}
      rows.set(id,row)
    }
    return row
  }
  const words=new Map<string,{searches:number;empty:number;repeat:number;read:number;effective:number;sent:number}>()
  function word(k:string) {
    if(!words.has(k)) words.set(k,{searches:0,empty:0,repeat:0,read:0,effective:0,sent:0})
    return words.get(k)!
  }
  for(const x of (xhs?order.xhsSearches:order.dySearches)??[]) {
    const row=word(x.keyword)
    row.searches++
    if(!x.results) row.empty++
    else if(!x.fresh) row.repeat++
  }
  for(const [id,x] of Object.entries(reads??{})) {
    work(id).title=x.title
    if(!x.unloaded) word(x.keyword).read++
  }
  const converted=new Map<string,Set<string>>()
  for(const id of Object.keys(order.surveys??{})) work(id)
  for(const c of s.contacts) {
    if(c.orderId!==order.id || c.corrected) continue
    const row=work(c.noteId)
    const byWord=word(c.keyword)
    byWord.sent++
    if(!converted.has(c.keyword)) converted.set(c.keyword,new Set())
    converted.get(c.keyword)!.add(c.noteId)
    byWord.effective=converted.get(c.keyword)!.size
    row.title ||= c.noteTitle
    row.confirmed++
  }
  for(const op of s.businessRecords??[]) {
    if(op.orderId===order.id && op.noteId && ['pending','unknown','submitted'].includes(op.status)) work(op.noteId).pending++
  }
  if(!rows.size && !words.size) return null
  const open=({survey,pending}:{survey?:{state:string};pending:number})=>
    !survey || pending>0 || survey?.state==='partial' || survey?.state==='technical'
  const sorted=[...rows].sort(([,a],[,b])=>b.pending-a.pending || Number(open(b))-Number(open(a)) ||
    (b.survey?.at??0)-(a.survey?.at??0))
  const categories=new Map<string,number>()
  if(xhs) for(const row of Object.values(exclusions??{})) for(const [key,n] of Object.entries(row))
    if(n) categories.set(key,(categories.get(key)??0)+n)
  const outstanding=sorted.filter(([,row])=>open(row))
  const visible=unfinished?outstanding:sorted
  return <section className="box pad stack">
    <div className="bar">
      <h2>作品调查 · {rows.size} 篇</h2>
      <label><input type="checkbox" checked={unfinished} onChange={e=>setUnfinished(e.target.checked)}/> 未完成或待核实（{outstanding.length}）</label>
    </div>
    {!!words.size && <details open><summary>检索效果 · {words.size} 个词</summary>
      <div style={{overflowX:'auto'}}><table><thead><tr>{['关键词','搜索','首屏空','首屏全重复','已读作品','有联系作品','确认联系'].map(h=><th key={h}>{h}</th>)}</tr></thead>
        <tbody>{[...words].map(([k,x])=><tr key={k}><td>{k||'未记录'}</td><td>{x.searches||'—'}</td><td>{x.searches?x.empty:'—'}</td><td>{x.searches?x.repeat:'—'}</td><td>{x.read}</td><td>{x.effective}</td><td>{x.sent}</td></tr>)}</tbody>
      </table></div><small>重复按本轮此前搜索首屏计算。已读归首次阅读词，联系归实际提交词。旧单缺失的搜索记录不补算。</small>
    </details>}
    {xhs && <div className="banner info">
      本单已读 {order.stats.read??0} 篇 · 去重评论 {order.stats.readComments??'未记录'} 条 · 已调查 {order.stats.surveyedComments??0} 条 · 已读未登记 {order.stats.unreported??'未记录'} 篇
      {!!categories.size && <p>Agent 分类（按评论）　{[...categories].map(([k,n])=>(exclusionNames[k]||k)+' '+n).join(' · ')}</p>}
      {order.write && <p>确认{isCommentOutreach(order.task.kind)?'私信':'留言'} {order.stats.sent??0} 条 · 未决操作 {order.stats.unresolved??0} 次。
        确认数仅表示已核实提交。客户回复与成交需另行跟进。</p>}
      {order.xhsGreetings && <p>今日账号打招呼余量 {order.xhsGreetings.remaining} 人 · 确认 {order.xhsGreetings.confirmed} 人 · 未决占用 {order.xhsGreetings.held} 人</p>}
      {order.write && order.task.kind==='xhs_comment_dm' && <p>已关注 {order.stats.followed??0} 人 · 关注待核实 {order.stats.pendingFollows??0} 人 · 首信待办 {order.stats.invitations??0} 人 · 前置关注余量 {socialProgress(order).followRemaining} 人</p>}
    </div>}
    <small>按本单作品合并各轮记录。调查状态与{isCommentOutreach(order.task.kind)?'私信':'留言'}确认数分别统计。</small>
    {visible.map(([id,{survey,title,confirmed,pending}])=><details key={id} style={{overflowWrap:'anywhere'}}>
      <summary>{survey?surveyLabels[survey.state]??survey.state:reads?.[id]?.unloaded?'评论未能读取':reads?.[id]?'已读未登记':'未登记调查状态'} · {title||'作品 '+id}
        {survey && <> · 调查 {survey.comments} 条评论</>} · 确认 {confirmed} 条
        {pending>0 && <strong className="warn"> · 待核实 {pending} 条</strong>}
      </summary>
      <small>作品 {id}{survey && <> · {dateTime(survey.at)}</>}</small>
      {reads?.[id] && <p>检索词 {reads[id].keyword||'未记录'} · 读取 {reads[id].comments} 条 · {reads[id].hint||'未见结束提示'}</p>}
      {survey && <p>{survey.reason}</p>}
      {exclusions?.[id] && <p>Agent 分类汇总　{Object.entries(exclusions[id]).map(([k,n])=>(exclusionNames[k]||k)+' '+n).join(' · ')}</p>}
      {pending>0 && <a href={'#data/'+order.id+'/evidence'}>查看本单操作与证据</a>}
    </details>)}
    {!visible.length && <p>没有未完成或待核实的作品。</p>}
  </section>
}

function OrderDetail({ o }: { o: Order }) {
  const { s, command, busy, edit } = useApp()
  const binding = orderBinding(s, o)
  const blocked = binding && binding.status !== 'verified'
  const [selected, pick] = useState('')
  const attempt = o.attempts.find((a) => a.id === selected) || o.attempts.at(-1)
  const d = s.devices.find((x) => x.id === (o.deviceId || o.account.deviceId))
  const uncertain = o.write && o.stats.uncertain === 1
  const latest = o.attempts.at(-1)
  const external = externalTender(o.task)
  const goal=orderGoal(o)
  const metric=metricDisplay(o)
  const quota=['抖音','小红书'].includes(o.account.platform) && o.write ? socialProgress(o) : undefined
  const template = s.tasks.find(t=>t.id===o.task.id)
  const unavailable = !template || !!template.archived
  const resume = !unavailable && nextManualAttempt(o, s.now)
  const waiting = o.status === 'waiting' && latest?.deliveryOnly && o.deadline > s.now
  const canStop = waiting || o.status==='recovering' || ['running', 'paused', 'scheduled', 'queued'].includes(o.status)
  const handoff=!unavailable && pendingDyHandoff(o) && !o.hold && o.deadline>s.now
  const retry = !unavailable && !missingWrite(o) && o.protocol===2 && s.now<o.deadline && !o.hold && !resume && !external && (!!goal.remaining || handoff) && ['failed','review'].includes(o.status) && o.task.kind!=='tender_research'
  const rounds = o.attempts.filter(a => a.manual?.number)
  const issues = o.attempts.flatMap((a, i) => attemptIssues(a).map(entry => ({
    ...entry, attemptId: a.id, round: a.manual?.number ? '第 ' + a.manual.number + ' 轮' : '第 ' + (i + 1) + ' 次',
  })))
  const failures = issues.filter(item => item.failed)
  const [issueView, viewIssues] = useState<'failed' | 'other'>()
  const showFailed = failures.length > 0 && (issueView !== 'other' || failures.length === issues.length)
  const change = (action: string) => command({ op: 'control', id: o.id, action }, '已提交操作，请核对最新状态')
  const counts: Record<string, string> = {
    comments: '读取评论',
    duplicates: '重复',
    incomplete: '回报待核实',
    scanned: '已检索公告',
    matched: '待研判总数',
    filtered: '研判后不匹配',
    discarded: '无意向',
    leads: external ? '新增线索' : '有效线索',
    sent: isMutual(o.task.kind) || isCommentOutreach(o.task.kind) ? '成功私信' : isCommentTask(o.task.kind) ? '成功留言' : '已发送',
    posted: '已上架',
    read: external ? '回传公告' : goal.metric==='read' ? metric.label : '已读',
    conversations:'可见会话',unread:'未读会话',unknownUnread:'未读状态未知',replyNotices:'评论回复',
    followed: '已关注',
    unfollowAttempts:'已占用取消名额',unfollowReadback:'回读确认',unfollowed:'整批计入',
    selected: '已筛选',
    quota: '剩余额度',
    quotaUnknown: '额度待核对',
    discoveredJobs: '下拉岗位',
    mappedJobs: '已映射岗位',
    remainingJobs: '剩余岗位',
    uncertain: '需核实', unresolved:'未决操作',pendingQuota:'占用主目标额度', invitations:'待处置首信',
    skippedFollows:'关注跳过',failedFollows:'关注失败',pendingFollows:'关注待核实',failedMessages:'私信失败',unknownMessages:'私信待核实',
    notSubmitted:'明确未提交',skippedMessages:'跳过首信',followSlots:'前置关注剩余额度',
    explicitIntent:'明确意向',potentialIntent:'潜在意向',surveyedComments:'已调查评论',readComments:'去重已读评论',unreported:'已读未登记笔记',
    survey_partial:'部分调查',survey_done:'调查完成',survey_empty:'无有效目标',survey_technical:'调查异常',
  }
  return (
    <div className="stack">
      <div>
        <a href="#orders">
          <ArrowLeft />
          执行中心
        </a>
      </div>
      <Heading
        title={o.task.name}
        sub={
          <>
            {o.project.name} · {external ? '招投标线索收集' : accountLabel(s.devices, o.account)} · <code>{o.id}</code>
            <OrderMarks o={o}/>
            {o.batchId && <> · <a href={'#orders//batch-' + o.batchId}>查看同批执行单</a></>}
          </>
        }
      >
        {canStop && !o.control && (
          <>
            {o.status === 'paused' ? (
              <button className="btn" disabled={unavailable || busy || uncertain || blocked} onClick={() => change('resume')}>
                {handoff?'恢复交接':'恢复执行'}
              </button>
            ) : (
              <button className="btn" disabled={busy} onClick={() => change('pause')}>
                暂停
              </button>
            )}
            <Confirm danger title="停止本单" action={() => change('stop')}>
              只停止当前执行单。已完成的操作不能撤销，周期计划将保留。设备离线时可能无法立即停止。
            </Confirm>
          </>
        )}
        {retry && !uncertain && (
          <Confirm title={handoff?"恢复交接":"恢复原单"} disabled={blocked} action={() => change('retry')}>
            {isDyCommentTask(o.task.kind) && !!o.stats.pendingQuota && <p>未决操作继续占用额度。占满时只能复核，不能重发。补证后按实际余量执行。</p>}
            {handoff?'本渠道已达标。恢复后仅核对结果并结束渠道，无新增联系额度。':<>仅允许在原窗口内接续剩余目标。{o.write ? '本单包含对外提交权限，请先确认已完成的操作。' : '保留此前的执行记录。'}</>}
          </Confirm>
        )}
        <button
          className="btn"
          disabled={unavailable}
          onClick={() => edit({ type: 'order', taskId: o.task.id, accountIds: originalSelection(s, o) })}
        >
          新建执行单
        </button>
      </Heading>
      {unavailable && <div className="banner">{template ? '模板已归档' : '原模板已移除'}，无法恢复原单或重派。历史成果和证据保留。</div>}
      {!!o.dailyHistory?.length && <details className="banner">
        <summary>派单时已过窗，保留对象保护的历史单（{o.dailyHistory.length}）</summary>
        {o.dailyHistory.map(r=><div key={r.orderId}>
          {s.orders.some(x=>x.id===r.orderId) ? <a href={'#orders/'+r.orderId}>{r.orderId.slice(0,8)}</a> : '已归档成果'}
          {' · 结果不明 '+r.unknown+' · 待处置首信 '+r.invitations}
        </div>)}
      </details>}
      {blocked && <div className="banner warn" role="alert">
        原猎聘绑定已不可用，旧单不会改派。请在「{verificationPath}」核对原账号。
        换号或换机后请<a href={'#projects/' + o.project.id + '/accounts'}>复核项目绑定</a>、岗位和日程。
      </div>}
      <div className="detail-grid">
        <div className="stack">
          <div className="box pad">
            <div className="bar">
              <StatusTag order={o} />
              <span>
                {dateTime(o.start)} – {time(o.deadline)} · 北京时间
              </span>
            </div>
            {!missingWrite(o) && <AttainmentBar o={o}/>}
            {missingWrite(o) ? <p>历史只读记录，未授权对外提交。阅读量不计入业务达成率。</p> : o.attempts.at(-1)?.deliveryOnly && !o.attempts.at(-1)?.manual
              ? <p>{o.deadline <= s.now ? '本次授权时间已结束。' : external ?
                '首次接入时，在客户端收件箱复制本任务 MCP 配置。外部 Agent 通过 beacon_task_list 查单后领取。' :
                '在客户端收件箱复制领取指令，交给对应项目的 Agent。'}</p>
              : <><Metrics o={o} />{o.tenderNotices?.length !== 0 && <Steps o={o} />}</>}
          </div>
          <div className={'banner ' + (o.status === 'waiting' || uncertain || o.control ? 'warn' : '')}>
            {uncertain ? '尚未确认提交结果。请先核对原记录，避免重复发送。' :
              handoff && ['paused','failed','review','waiting'].includes(o.status) ? <>本渠道已达标，待{resume?'在客户端续领':'恢复原单'}核对交接。不会增加额度或自动领取下一单。</> :
              o.status==='recovering' ? <>原 {o.attempts.at(-1)?.manual?.agent || '执行'} 对话正在恢复。{!isMutual(o.task.kind) && <>已自动续领 {recoveryCount(o)} / {recoveryLimit(o)} 次。</>}</> : resume ? <>已核实 {goal.completed} / {goal.target}，剩余 {goal.remaining}。在客户端复制续领指令，交给原对话或另一位 Agent。不会自动续跑。</> :
              o.status === 'waiting' && o.deadline <= s.now ? external ? '授权已到期。' : <>授权已到期，保留累计进度 {goal.completed} / {goal.target}。</> :
              latest?.manual && latest.end && isMutual(o.task.kind) ? <>{metric.label} {goal.completed} / {goal.target} {metric.unit}{o.write && <> · 私信成功 {o.stats.sent || 0} 条</>}</> :
              latest?.manual && latest.end && isCommentTask(o.task.kind)
                ? <>累计{metric.label} {goal.completed} / {goal.target} {metric.unit} · 各轮详情见执行记录</>
                : o.message || '等待回报'}
            {isMutual(o.task.kind) && <p>连续无成果自动续领 {recoveryCount(o)} / {recoveryLimit(o)} 次 · 累计 {o.recoveries??0} 次。本轮新关注或新私信通过验收后连续次数清零。</p>}
            {isDyCommentTask(o.task.kind) && <>
              {(o.status==='paused'||o.status==='failed'||o.status==='stopped'||o.status==='review'||o.status==='partial') && <p>{o.message}</p>}
              {!!quota?.advisories?.length && <p>多个对象出现相同现象（{quota.advisories.join('、')}），仅供排查，不会因此停单。</p>}
              {!!o.stats.pendingQuota && <p>待核实占用 {o.stats.pendingQuota} 人，剩余可新增 {quota?.available??0} 人。原操作只读复核，不重发。</p>}
              {latest?.end && <p>{o.message}</p>}
              {o.dyStage?.index===1 && o.dependsOn && <p><a href={'#orders/'+o.dependsOn}>查看同账号上一渠道的结算</a></p>}
            </>}
            {d && !online(d, s.now) && (
              <p>
                设备离线，最后于 {dateTime(d.lastSeen)} 回报。{o.control ? '设备可能仍在执行，请在本机确认。' : ''}
              </p>
            )}
          </div>
          {o.inbox && <section className="box pad stack">
            <div className="bar"><h2>私信巡检 · {o.account.account}</h2><small>{dateTime(o.inbox.at)}</small></div>
            {o.inbox.rows.length ? <div className="table-wrap">
              <table>
                <thead><tr><th>会话</th><th>未读状态</th><th>最新预览</th><th>列表时间</th></tr></thead>
                <tbody>{o.inbox.rows.map((row,index)=><tr key={index}>
                  <td>{row.name||'未识别'}</td>
                  <td>{row.unread===null?'未知':row.unread?'未读'+(row.badge?' · '+row.badge:''):'已读'}</td>
                  <td style={{whiteSpace:'normal',overflowWrap:'anywhere'}}>{row.preview||'无预览'}</td>
                  <td>{row.time||'—'}</td>
                </tr>)}</tbody>
              </table>
            </div>:<p>列表显示暂无会话。</p>}
          </section>}
          {o.task.params.includeReplies===true && o.task.kind==='dy_inbox' && <section className="box pad stack">
            <div className="bar"><h2>评论回复</h2><small>{o.replyNotices?dateTime(o.replyNotices.at):'尚未回传'}</small></div>
            {o.replyNotices && (o.replyNotices.rows.length?<div className="table-wrap"><table>
              <thead><tr><th>用户</th><th>评论或回复</th><th>互动与时间</th></tr></thead>
              <tbody>{o.replyNotices.rows.map((row,index)=><tr key={index}>
                <td>{row.name}</td><td style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{row.preview}</td><td>{row.meta}</td>
              </tr>)}</tbody>
            </table></div>:<p>评论列表为空。</p>)}
          </section>}
          {issues.length > 0 && <section className="box pad stack order-issues" aria-label="异常记录">
            <div className="bar"><h2>异常记录 · {issues.length}</h2><small>全部轮次 · 北京时间</small></div>
            {failures.length > 0 && failures.length < issues.length &&
              <Tabs items={{ failed: '执行中断 ' + failures.length, other: '过程异常 ' + (issues.length - failures.length) }}
                value={showFailed ? 'failed' : 'other'} change={viewIssues} />}
            {issues.filter(row => row.failed === showFailed).map(({ log, index, attemptId, round, ending }) => (
              <article key={attemptId + '/' + index}>
                <div className="bar">
                  <strong>{round} · {external||o.protocol===2 ? 'Agent 回报' : templates[o.task.kind].steps[log.step] || '执行回报'}</strong>
                  <small>{new Date(log.at + 8 * 3600000).toISOString().slice(5, 19).replace('T', ' ')}</small>
                </div>
                <div className="row">
                  <b>{issueMeaning(log, ending) || (log.phase === 'blocked' ? '等待处理' : showFailed ? '执行中断' : '动作异常')}</b>
                  {log.issue && <code>{log.issue.op} · {log.issue.code}</code>}
                </div>
                {(!log.issue || log.message !== log.issue.op + ' · ' + log.issue.code) && <p>{log.message}</p>}
                {log.issue?.detail && <p>{log.issue.detail}</p>}
                {ending && <p>{ending}</p>}
                {log.issue?.noteId && <small>作品 {log.issue.noteId}
                  {log.issue.commentId && ' · 评论 ' + log.issue.commentId}</small>}
                <div className="row">
                  <button type="button" className="link" onClick={() => {
                    pick(attemptId)
                    requestAnimationFrame(() => {
                      const row = document.getElementById('receipt-' + index)
                      const list = row?.closest('details')
                      if (list) list.open = true
                      row?.focus()
                    })
                  }}>查看前后过程 <ChevronRight /></button>
                  {(o.task.kind === 'xhs_leads' || o.task.kind === 'xhs_comment_dm') && log.issue?.noteId && <NoteLink id={log.issue.noteId} />}
                </div>
              </article>
            ))}
          </section>}
          {external && <section className="box pad stack">
            <div className="bar"><h2>Agent 回传线索</h2><a href={'#projects/' + o.project.id + '/tenders'}>项目线索库</a></div>
            <div className="bar">
              <small>新增 {o.stats.leads || 0} 条 · 重复发现 {o.stats.duplicates || 0} 条 · 待核实 {o.stats.incomplete || 0} 条</small>
              {!!(o.stats.leads || o.stats.duplicates) && <TenderReports key={o.id} projectId={o.project.id} orderId={o.id} />}
            </div>
            {o.status === 'done' && !o.stats.leads && <p>{o.stats.duplicates ? '本次均为重复发现，可查看原始回报。' : '本次采集已完成，没有新增线索。'}</p>}
            {(s.tenders || []).filter(t => t.orderId === o.id).map(t => <div key={t.id}>
              {t.url ? <a href={t.url} target="_blank" rel="noopener noreferrer">{t.title}</a> : <b>{t.title}</b>}
              <p>{[tenderKinds[t.kind], t.lot, t.buyer && '采购方 ' + t.buyer, t.candidates && '候选 ' + t.candidates,
                t.supplier && '中标方 ' + t.supplier, t.amount].filter(Boolean).join(' · ')}</p>
              {t.opportunity && <small>{t.opportunity}</small>}
            </div>)}
          </section>}
          {o.task.kind === 'tender_research' && !external && <section className="box pad stack">
            <div className="bar"><h2>本次研判</h2><a href={'#projects/' + o.project.id + '/tenders'}>项目线索库</a></div>
            <small>已去重 {o.stats.duplicates || 0} 条 · 研判后不匹配 {o.stats.filtered || 0} 份</small>
            {o.tenderNotices?.map(n => <div key={n.url}>
              <a href={n.url} target="_blank" rel="noopener noreferrer">{n.title}</a>
              <small>　{o.tenderProcessed?.includes(n.url) ? '已研判' : '待研判'}</small>
              {(s.tenders || []).filter(t => t.orderId === o.id && t.url === n.url).map(t =>
                <p key={t.id}>{[t.lot, t.buyer, t.supplier, t.opportunity].filter(Boolean).join(' · ')}</p>)}
            </div>)}
          </section>}
          {o.protocol===2&&<section className="box pad stack">
            <h3>授权与验收</h3>
            {o.hold&&<p className="warn">{o.hold}</p>}
            {o.coverage&&<p>覆盖依据　{o.coverage}</p>}
            {o.policy?<details><summary>规范快照 · {o.policy.hash.slice(0,12)}</summary><PolicyDetails snapshot={o.policy}/></details>:<small>首次领取时固定版本</small>}
            <a href={'#data/'+o.id+'/evidence'}>查看业务操作与证据</a>
          </section>}
          {o.protocol===2 && monitoredKind(o.task.kind) && <PlatformIncidents key={'incident-'+o.id} order={o}/>}
          {o.protocol===2 && monitoredKind(o.task.kind) && <PlatformTimes key={o.id} order={o}/>}
          {rounds.length > 0 && <section className="box pad stack">
            <div className="bar"><h2>领取记录</h2><small>{external ? '回传 ' + goal.completed + ' 份公告' :
              <>累计 {goal.completed} / {goal.target} · 剩余 {goal.remaining}</>}</small></div>
            <div className="rounds">
              {rounds.map(a => {
                const m = a.manual!
                return <button type="button" key={a.id} aria-pressed={attempt?.id === a.id}
                  onClick={() => pick(a.id)}>
                  <span><b>第 {m.number} 轮 · {m.agent}</b><small>{dateTime(m.started || m.claimed)}{a.end && ' – ' + time(a.end)}</small></span>
                  {external ? <span>回传 {(m.total ?? 0) - (m.base ?? 0)} 份公告</span> :
                    <span>新增 {(m.total ?? 0) - (m.base ?? 0)}<small>累计 {m.total} / {goal.target}</small></span>}
                  <span>{manualLabels[m.phase]}<ChevronRight /></span>
                </button>
              })}
            </div>
          </section>}
          <section className="box pad stack">
            <div className="bar">
              <h2>执行记录</h2>
              {attempt && (
                <select value={attempt.id} onChange={(e) => pick(e.target.value)} aria-label="切换执行记录">
                  {o.attempts.map((a, i) => (
                    <option key={a.id} value={a.id}>
                      {a.manual?.number ? '第 ' + a.manual.number + ' 轮' : '第 ' + (i + 1) + ' 次'} · {dateTime(a.manual?.claimed || a.start)}
                    </option>
                  ))}
                </select>
              )}
            </div>
            {attempt ? (
              <>
                <p>
                  {s.devices.find((d) => d.id === attempt.deviceId)?.name} · {attempt.manual ? manualLabels[attempt.manual.phase] : statuses[attempt.status][0]} ·{' '}
                  {time(attempt.manual?.claimed || attempt.start)} {attempt.end ? '– ' + time(attempt.end) : ''}
                </p>
                {attempt.policyHash&&<small>规范 {attempt.policyHash.slice(0,12)} · Skill {attempt.skillVersion} · EGO {attempt.egoVersion||'未使用'} · {attempt.model||attempt.manual?.agent}</small>}
                {attempt.manual && attempt.end && <p className="round-summary">{attempt.logs.at(-1)?.message}</p>}
                {attempt.summary && <p className="round-summary">补充说明 · {attempt.summary}</p>}
                <details key={attempt.id} open={attempt.logs.length <= 10 || !attempt.end}>
                  <summary>{external ? '状态与回执' : '过程与回执'}（{attempt.logs.length}）</summary>
                  <div className="stack">
                    {attempt.logs.map((l, i) => (
                      <div className="log" key={i} id={'receipt-' + i} tabIndex={-1}>
                        <time>{time(l.at)}</time>
                        <div>
                          <b>{o.protocol===2?l.phase?manualLabels[l.phase]:"执行回报":external ? !l.phase ? '客户端收单' : l.phase === 'claimed' ? 'Agent 已领取' : manualLabels[l.phase]
                            : l.phase ? manualLabels[l.phase] + ' · ' + templates[o.task.kind].steps[l.step]
                            : attempt.deliveryOnly ? '客户端收单' : templates[o.task.kind].steps[l.step] || '执行回报'}</b>
                          <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{l.message}</p>
                          {l.issue && <p className="round-summary warn">{l.issue.op} · {l.issue.code}{l.issue.detail && ' · ' + l.issue.detail}</p>}
                        </div>
                      </div>
                    ))}
                    {!attempt.logs.length && <p>等待设备回传过程记录</p>}
                  </div>
                </details>
              </>
            ) : (
              <p>尚未开始执行</p>
            )}
          </section>
          {o.task.kind.endsWith('_unfollow') && <section className="box pad stack">
            <h3>取消关注</h3>
            <small>关注超过 {Number(o.task.params.days??14)} 天 · 每账号上限 {o.task.limit} 人 · 到期名单 {o.unfollowTargets?.length??0} 人</small>
            {rounds.map(a=>{
              const batch=a.unfollowBatch
              if(!batch) return null
              const rows=(s.businessRecords??[]).filter(r=>r.attemptId===a.id && r.action==='unfollow')
              const confirmed=rows.filter(r=>r.status==='confirmed').length
              return <div key={a.id} className="stack">
                <b>第 {a.manual?.number} 轮 · 已核实 {batch.checked.length} 人</b>
                {o.write && <p>关注总数 {batch.before} → {batch.after??'待核对'} · 回读确认 {confirmed} 人
                  {batch.after!==undefined && <> · 净减少 {batch.before-batch.after} · 计入 {a.accepted??0} 人
                    {confirmed!==batch.before-batch.after && ' · 数量有差异'}</>}</p>}
                <details><summary>查看逐人核实结果</summary>
                  {batch.checked.map(r=>{
                    const op=rows.find(x=>x.target===r.target)
                    return <p key={r.target}>{r.target} · {r.label} · {op?.evidence.at(-1)?.detail??(op?'待回执':r.label==='已关注'?'单向关注':'跳过')}</p>
                  })}
                </details>
              </div>
            })}
            <a href={'#data/'+o.id+'/evidence'}>查看取消关注操作与证据</a>
          </section>}
          {isCommentTask(o.task.kind) && <CommentWorkResults key={'work-'+o.id} order={o} />}
          {isMutual(o.task.kind) ? <a href={'#data/'+o.id+'/mutual'}>查看互关记录 · 关注 {o.stats.followed || 0} 人，私信 {o.stats.sent || 0} 条</a> :
            isCommentTask(o.task.kind) && <OrderContacts order={o} />}
        </div>
        <aside className="stack">
          <div className="box pad stack">
            <h3>执行环境</h3>
            <dl className="kv">
              <dt>执行设备</dt>
              <dd>{d ? <a href={'#devices/' + d.id}>{d.name}</a> : o.deviceId || o.account.deviceId ? '设备已移除' : o.group || '自动分配'}</dd>
              {o.task.kind !== 'tender_research' && <><dt>账号</dt>
              <dd>
                {o.account.platform} · {isLocal(o.account) ? '客户端绑定' : o.account.account}
                {binding && <BindingStatus binding={binding} />}
              </dd>
              <dt>Profile</dt>
              <dd>{o.account.profile}</dd></>}
              <dt>执行方式</dt>
              <dd>{o.task.kind === 'tender_research' ? executorLabel(o.task) : attempt?.manual ? (attempt.manual.agent || 'DSH') + ' 手动领取' : attempt?.deliveryOnly || (!attempt && s.deliveryOnly) ? '仅下发到客户端' : executorLabel(o.task)}</dd>
              <dt>任务版本</dt>
              <dd>v{o.task.version}</dd>
              <dt>任务子目录</dt>
              <dd className="work-path">{o.workDir || '旧版按执行尝试分配'}</dd>
              <dt>组件版本</dt>
              <dd>{o.component || '未记录'}</dd>
              <dt>权限</dt>
              <dd>
                {o.write ? '允许对外提交' : '只读'} · {o.offline ? '允许离线' : '仅在线'}
              </dd>
              {o.dependsOn && (
                <>
                  <dt>前置单</dt>
                  <dd>
                    <a href={'#orders/' + o.dependsOn}>查看前置执行单</a>
                  </dd>
                </>
              )}
            </dl>
            {external ? <>
              <h3>收集需求</h3>
              <p>{tenderSummary(o.task)}</p>
              {!!o.task.params.requirements && <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{String(o.task.params.requirements)}</p>}
              <TenderFields stage={String(o.task.params.stage)} stages={o.task.params.stages as TenderKind[] | undefined}
                extraFields={o.task.params.extraFields as string[] | undefined} />
            </> : <details className="advanced">
              <summary>任务输入</summary>
              <pre>
                {JSON.stringify(
                  {
                    历史流程: o.protocol===2?undefined:o.task.nodes,
                    参数: o.task.params,
                    资料: o.documents?.map((d) => d.title + ' v' + d.version),
                  },
                  null,
                  2,
                )}
              </pre>
            </details>}
          </div>
          <div className="box pad stack">
            <h3>业务结果</h3>
            {quota && <>
              <div className="bar">{o.task.kind.endsWith('_unfollow')?'整批计入 / 上限':'主目标完成'}<b>{goal.completed} / {goal.target}</b></div>
              <div className="bar">{o.task.kind.endsWith('_unfollow')?'剩余取消名额':'可新增对象'}<b>{quota.newTargets}</b></div>
              {quota.reason && <small>{quota.reason}</small>}
              {!!o.stats.invitations && <small>原单内仍有待处理首信，处置无需再次关注。</small>}
            </>}
            {Object.entries(o.stats)
              .filter(([k, v]) => quota ? !['uncertain','quota'].includes(k) && (v>0 || k==='sent' || (k==='followed' && (isMutual(o.task.kind)||o.task.kind==='xhs_comment_dm')) || k==='followSlots') : !(['sent', 'posted', 'followed', 'uncertain'].includes(k) && !v))
              .map(([k, n]) => (
                <div className="bar" key={k}>
                  {counts[k] || k}
                  <b>{n}</b>
                </div>
              ))}
            {isLeads(o.task.kind) && (
              <a href={'#data//order-' + o.id}>
                查看 {s.leads.filter((l) => l.orderId === o.id).length} 条线索 <ChevronRight />
              </a>
            )}
            {!Object.keys(o.stats).length && <p>暂无数量回报</p>}
          </div>
        </aside>
      </div>
    </div>
  )
}
const syncNames = { pending: '待同步', synced: '已同步', failed: '同步失败' }
export function Data() {
  const { route } = useApp()
  if (route.tab?.startsWith('tenders')) return <TenderData />
  if(route.tab==='evidence')return <Evidence/>
  if (route.tab === 'mutual') return <MutualRecords />
  return route.tab === 'contacts' || route.tab?.startsWith('contacts-') ? <Contacts key={route.id} /> : <Leads />
}
function Leads() {
  const { s, route, projectId, busy, command } = useApp()
  const [date, setDate] = useState(route.tab?.match(/^\d{4}-\d\d-\d\d$/)?.[0] || '')
  const [order, byOrder] = useState(route.tab?.startsWith('order-') ? route.tab.slice(6) : '')
  const [platform, choose] = useState(''),
    [sync, filter] = useState(''),
    [query, search] = useState('')
  const rows = s.leads
    .filter(
      (l) =>
        (!projectId || l.projectId === projectId) &&
        (!date || day(l.found) === date) &&
        (!order || l.orderId === order) &&
        (!platform || l.platform === platform) &&
        (!sync || l.sync === sync) &&
        (!query || [l.text,l.nickname,l.keyword,l.reason,l.parentText,...l.tags||[]].join(' ').includes(query)),
    )
    .sort((a, b) => b.found - a.found)
  const lead = rows.find((l) => l.id === route.id) || rows[0]
  const tenders = (s.tenders || []).filter(t => (!projectId || projectId === t.projectId) && (!date || day(t.found ?? t.updated) === date))
  const count = (v: Lead['sync']) => rows.filter((l) => l.sync === v).length
  return (
    <>
      <Heading
        title="数据中心"
        sub={
          rows.length +
          ' 条有效线索 · 已同步 ' +
          count('synced') +
          ' 条 · 待同步 ' +
          count('pending') +
          ' 条 · 失败 ' +
          count('failed') +
          ' 条'
        }
      >
        <a href="#settings">同步设置</a>
        <a className="btn" href="/api/export.csv" download>
          <Download />
          导出全部线索
        </a>
      </Heading>
      <DataTabs />
      {!order && !!tenders.length && <a href={'#data//tenders' + (date ? '-' + date : '')}>
        查看{date ? '当日新增的' : ''} {tenders.length} 条招投标线索
      </a>}
      <div className="stack">
        <div className="tools">
          <input
            aria-label="搜索线索"
            placeholder="搜索评论、昵称、关键词"
            type="search"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          <select aria-label="平台" value={platform} onChange={(e) => choose(e.target.value)}>
            <option value="">全部平台</option>
            {platforms.slice(0, 2).map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
          <select aria-label="同步状态" value={sync} onChange={(e) => filter(e.target.value)}>
            <option value="">全部同步状态</option>
            {Object.entries(syncNames).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
          <input aria-label="发现日期" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          <button
            className="link"
            onClick={() => {
              byOrder('')
              setDate('')
              filter('')
              choose('')
              search('')
              go('data')
            }}
          >
            清除筛选
          </button>
        </div>
        {order && (
          <p>
            来自执行单　<a href={'#orders/' + order}>{order}</a>
          </p>
        )}
        {!lead ? (
          <Empty>当前条件下没有线索</Empty>
        ) : (
          <div className="detail-grid data-grid">
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>评论原文</th>
                    <th>昵称</th>
                    <th>发现时间</th>
                    <th>同步状态</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((l) => (
                    <tr
                      key={l.id}
                      className={lead.id === l.id ? 'chosen' : ''}
                      onClick={() => go('data', l.id, route.tab)}
                    >
                      <td>
                        <button className="comment">{l.text}</button>
                        <small>
                          {l.platform} · {l.keyword}
                        </small>
                      </td>
                      <td>{l.nickname}</td>
                      <td>{dateTime(l.found)}</td>
                      <td className={l.sync === 'synced' ? 'good' : l.sync === 'failed' ? 'red' : 'warn'}>
                        {syncNames[l.sync]}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="box pad stack lead-info">
              <div className="bar">
                <h3>{lead.nickname}</h3>
                <small>{dateTime(lead.found)}</small>
              </div>
              <h2>“{lead.text}”</h2>
              {lead.dateText && <small>原评论时间 · {lead.dateText}</small>}
              {lead.parentText && <p>上级评论 · {lead.parentText}</p>}
              {!!lead.tags?.length && <p>{lead.tags.join(' · ')}</p>}
              <p>{lead.context}</p>
              <hr />
              <dl className="kv">
                <dt>所属项目</dt>
                <dd>{s.projects.find((p) => p.id === lead.projectId)?.name}</dd>
                <dt>平台</dt>
                <dd>{lead.platform}</dd>
                <dt>关键词</dt>
                <dd>{lead.keyword}</dd>
                <dt>初筛依据</dt>
                <dd>{lead.reason || '未记录'}</dd>
                <dt>同步目标</dt>
                <dd>{s.syncTarget || '未设置'}</dd>
                <dt>同步状态</dt>
                <dd>{syncNames[lead.sync]}</dd>
              </dl>
              <div className="tools">
                {lead.url ? (
                  <External href={lead.url}>查看原文</External>
                ) : (
                  <small>原文链接未记录</small>
                )}
                <a href={'#orders/' + lead.orderId}>返回执行单</a>
              </div>
              {lead.sync === 'failed' && s.syncTarget && (
                <button
                  className="btn"
                  disabled={busy}
                  onClick={() => command({ op: 'retrySync', id: lead.id }, '已重新排队')}
                >
                  <RefreshCw />
                  重试同步
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </>
  )
}

function Evidence(){
  const {s,projectId,route}=useApp()
  const [q,search]=useState('')
  const [status,set]=useState('')
  const labels={pending:'待回执',confirmed:'已确认',unknown:'待核实',failed:'已失败',submitted:'待审核',requested:'待批准',notSubmitted:'未提交',skipped:'跳过'}
  const rows=(s.businessRecords||[]).filter(r=>(!route.id||r.orderId===route.id||r.evidence.some(e=>e.orderId===route.id)) &&
    (!projectId||r.projectId===projectId)&&(!status||r.status===status)&&
    [r.target,r.account,r.taskName,r.orderId,r.id].some(v=>v.includes(q.trim())))
  return <><Heading title="数据中心" sub={'业务操作 '+rows.length+' 条 · 纠正记录保留原始证据'}/><DataTabs/>
    <section className="box pad stack">
      {route.id&&<a href="#data//evidence">查看全部操作</a>}
      <div className="tools"><input type="search" aria-label="搜索业务操作" placeholder="任务、账号、目标或编号" value={q} onChange={e=>search(e.target.value)}/>
        <select aria-label="验收状态" value={status} onChange={e=>set(e.target.value)}><option value="">全部状态</option>
        {Object.entries(labels).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></div>
      {!rows.length&&<p>暂无符合条件的 2.0 操作。旧版成果可在联系记录和互关记录中查询。</p>}
      {rows.map(r=><details key={r.id} style={{overflowWrap:'anywhere'}}>
        <summary>{dateTime(r.at)} · {r.platform} · {r.account} · {actions[r.action]} · {labels[r.status]} · {r.target}</summary>
        <p>{r.taskName} · {r.agent} · 操作 {r.id} · 轮次 {r.attemptId} · 规范 {r.policy?.slice(0,12)}</p>
        <p>操作依据　{r.reason}</p>
        {r.evidence.map(e=><div className="policy-details" key={e.eventId}><b>{dateTime(e.recorded)} · {e.agent} · {labels[e.accepted]}</b>
          {e.detail}{e.correction&&<p>纠正依据　{e.correction}</p>}
          <small>来源单 {e.orderId} · 轮次 {e.attemptId} · {e.receiptId||e.eventId}</small></div>)}
        {s.orders.some(o=>o.id===r.orderId)&&<a href={'#orders/'+r.orderId}>查看原执行单</a>}
      </details>)}
    </section></>
}
