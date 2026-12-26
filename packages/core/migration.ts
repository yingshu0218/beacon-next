import { randomUUID } from 'node:crypto'
import { externalTender, orderGoal, type Order, type State, type Task } from './model.ts'
import { isMutual } from './mutual.ts'
import { composePolicy } from './policy.ts'
import { outcomeMetric, protectionKeys, type Intent, type Operation } from './operations.ts'

function compatible(task:Task) {
  const nodes=task.nodes||[]
  return nodes.length===0||nodes.length===1 && nodes[0].type==='run' &&
    Object.keys(nodes[0]).every(k=>k==='label'||k==='type')
}
function normalize(t:Task) {
  if(!compatible(t))throw Error('旧流程有额外条件或时间限制，须先人工转换为业务规则')
  if(isMutual(t.kind)) {
    if([t.params.followLimit,t.params.messageLimit].some(x=>x!==undefined&&Number(x)<t.limit))
      throw Error('原关注或私信授权低于任务指标，须先核对限额')
    delete t.params.followLimit
    delete t.params.messageLimit
    delete t.params.perNoteLimit
  }
  t.nodes=[]
  if(t.mode==='script') t.mode='hybrid'
}
function history(s:State,o:Order) {
  const rows=s.mutualRecords?.filter(r=>r.orderId===o.id)??[]
  const verified=(action:'follow'|'message')=>rows.filter(r=>r[action]==='confirmed').length
  if(verified('follow')!==(o.stats.followed||0)||verified('message')!==(o.stats.sent||0)) return false
  const operations:Operation[]=[]
  for(const row of rows) {
    const a=o.attempts.find(a=>a.id===row.attemptId)
    if(!a?.manual?.agent || row.account!==o.account.account || row.platform!==o.account.platform ||
       row.projectId!==o.project.id || !row.followAt) return false
    const followId=randomUUID()
    for(const action of ['follow','message'] as const) {
      const status=row[action]
      if(!status)continue
      const message=action==='message',at=message?row.messageAt:row.followAt
      if(!at)return false
      const id=message?randomUUID():followId
      const intent:Intent={operationId:id,action,account:row.account,profile:o.account.profile,target:row.userId,
        source:row.source,recipient:row.nickname,noteId:row.noteId,keyword:row.keyword,reason:row.reason,
        ...(message&&{text:row.text})}
      const detail=message?row.messageDetail:row.followDetail
      const op:Operation={id,orderId:o.id,taskId:row.taskId,taskName:row.taskName,attemptId:a.id,deviceId:a.deviceId,
        agent:a.manual.agent,kind:o.task.kind,projectId:o.project.id,platform:o.account.platform,account:row.account,
        at,deadline:o.deadline,intent,status,legacyRecord:row.id,keys:protectionKeys(o,intent),primary:!message,
        metric:outcomeMetric(o.task.kind,action),linked:message?followId:undefined,evidence:[]}
      // 旧版仅有汇总结论或跳过原因时保留原记录，不能编造发送凭据。
      if(detail&&status!=='pending'&&status!=='skipped') op.evidence.push({
        eventId:randomUUID(),operationId:id,account:row.account,target:row.userId,at,recorded:at,
        attemptId:a.id,orderId:o.id,deviceId:a.deviceId,agent:a.manual.agent,accepted:status,result:status,
        detail:'历史记录 · '+detail,...(message&&{text:row.text,receiptId:row.messageId})})
      operations.push(op)
    }
  }
  ;(s.operations??=[]).push(...operations)
  return true
}

// 在首个事务调度前执行。状态、历史映射和迁移标记随同一 SQLite 写入一起生效。
export function upgrade(s:State,versions:Record<string,Task[]>,now:number) {
  // 已归档的 1.x 订单只有累计值。对仍存在的旧单单独补充未决数量，防止清理时遗漏。
  const markLegacyPending=()=>{
    const counts=new Map<string,number>()
    for(const r of s.operations??[]) if(r.legacyRecord && ['unknown','pending'].includes(r.status))
      counts.set(r.orderId,(counts.get(r.orderId)||0)+1)
    for(const o of s.orders) if(!o.protocol && counts.has(o.id)) o.stats.unresolved=counts.get(o.id)!
  }
  if(s.schemaVersion===2)return markLegacyPending()
  if(s.orders.some(o=>!o.protocol && (['running','recovering'].includes(o.status)||o.attempts.at(-1)?.status==='running')))
    throw Error('仍有旧单在执行或恢复，须等原设备对账完成')
  for(const t of s.tasks){
    const list=versions[t.id]??=[]
    if(!list.some(v=>v.version===t.version)) list.unshift(structuredClone(t))
    try {
      normalize(t)
      composePolicy(s,t,false)
    } catch(e) { t.migrationHold=(e as Error).message }
  }
  for(const p of s.plans){
    const t=s.tasks.find(x=>x.id===p.taskId)
    if(!t||t.migrationHold||p.dependsOn&&!s.orders.some(o=>o.id===p.dependsOn))
      p.migrationHold=t?.migrationHold||'原任务或依赖缺失，暂停派发'
  }
  for(const o of s.orders){
    if(o.protocol===2)continue
    const mutual=isMutual(o.task.kind)
    const reconciled=!mutual||history(s,o)
    if(!['queued','scheduled','paused','waiting'].includes(o.status))continue
    try {
      const a=o.attempts.at(-1)
      if(o.stats.uncertain||o.dyPending||o.control||!reconciled||s.operations?.some(r=>r.orderId===o.id&&
        r.primary&&['pending','unknown'].includes(r.status)))throw Error('切换前尚有未决操作或累计成果待核对')
      if(!s.projects.some(p=>p.id===o.project.id)||o.dependsOn&&!s.orders.some(x=>x.id===o.dependsOn))
        throw Error('原项目或依赖缺失')
      if(a && (!a.deliveryOnly||!a.end||a.deviceId!==o.deviceId||a.manual&&!a.manual.nextAttempt))
        throw Error('原收件设备、续领凭据或回执需要核对')
      if(o.status==='waiting'&&!a)throw Error('缺少原收件凭据')
      if(a?.manual && !mutual && o.write && orderGoal(o).completed &&
        s.contacts.filter(c=>c.orderId===o.id&&!c.corrected).length!==orderGoal(o).completed)
        throw Error('原单写入数量缺少足够的明细')
      const task=structuredClone(o.task)
      normalize(task)
      if(a?.runbook && a.runbook.version>0) task.runbookId=a.runbook.id
      const preview=composePolicy(s,task,o.write,o.id)
      if(a?.runbook && !preview.sources.some(x=>x.hash===a.runbook!.sha256))
        throw Error('原手册版本无法可靠转换')
      o.task=task
      o.protocol=2
      if(a?.manual)o.policy=preview
      o.carried=mutual?{...o.stats,followed:0,sent:0}:{...o.stats}
      if(a?.manual&&!externalTender(task)&&!orderGoal(o).remaining)o.status='done'
    } catch(e) {
      o.status='review'
      o.hold=o.message='迁移待核实 · '+(e as Error).message
    }
  }
  markLegacyPending()
  s.schemaVersion=2
  s.migratedAt=now
}
