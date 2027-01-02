import { z } from 'zod'
import { taskAccounts } from './accounts.ts'
import { needsReview, openOrderIds, unsettled } from './history.ts'
import { currentGoal, dailyChannel, dailyGoalKey, dailyProgressIndex, dailyScheduled, dayKey, inFlight } from './daily-goals.ts'
import { dyChannels, isDyCommentTask, openOperation, templates, type DailyChannel, type DailyGoal, type Kind, type Order,
  type Project, type State, type Task } from './model.ts'

export const dailyChannelSchema=z.enum(['primary','comment','dm'])
export const dailySchema=z.strictObject({
  enabled:z.boolean(),schedule:z.enum(['daily','weekdays']),
  accountTargets:z.array(z.strictObject({
    account:z.string().trim().min(1).max(120),channel:dailyChannelSchema,target:z.int().positive(),
  })),
})

export function executionTask({daily,archived,archivedAt,canonicalTaskId,...task}:Task):Task {
  return task
}

export function validateDaily(project:Project,t:Task) {
  if(!t.daily) return
  const {accountTargets,enabled}=t.daily
  if(enabled && !accountTargets.length) throw Error('请至少设置一个账号的日指标')
  const allowed=new Set(taskAccounts(project,t).map(a=>a.account))
  const channels=isDyCommentTask(t.kind)?dyChannels(t).split('_'):['primary']
  const seen=new Set<string>()
  for(const {account,channel} of accountTargets) {
    if(account==='all' || !allowed.has(account)) throw Error('日指标须明确指定本项目、平台和任务范围内的账号')
    if(!channels.includes(channel)) throw Error('日指标渠道超出任务范围')
    const key=JSON.stringify([account,channel])
    if(seen.has(key)) throw Error('同一账号的日指标渠道不能重复')
    seen.add(key)
  }
}

const family=(kind:Kind)=>isDyCommentTask(kind)?'dy_comment':kind

export function validateGovernance(s:State,t:Task,restoring=false) {
  const children=s.tasks.filter(x=>x.canonicalTaskId===t.id)
  if(t.canonicalTaskId) {
    const root=s.tasks.find(x=>x.id===t.canonicalTaskId)
    if(!root || root.id===t.id || root.archived || root.canonicalTaskId || children.length ||
      root.projectId!==t.projectId || root.kind!==t.kind)
      throw Error('归属必须是同项目同类型的未归档主模板，禁止循环或多层映射')
  }
  if(children.some(x=>x.projectId!==t.projectId || x.kind!==t.kind || t.archived))
    throw Error('仍有任务归属此主模板，请先调整映射')
  if(!t.daily) return
  const project=s.projects.find(p=>p.id===t.projectId)
  if(!project) throw Error('日指标所属项目不存在')
  validateDaily(project,t)
  if(t.archived || !t.daily.enabled) return
  // 平时核对同一主模板，恢复时还要核对同类业务的其他主模板。
  for(const other of s.tasks) {
    if(other.id===t.id || other.archived || !other.daily?.enabled || other.projectId!==t.projectId ||
      family(other.kind)!==family(t.kind) ||
      !restoring && (other.canonicalTaskId??other.id)!==(t.canonicalTaskId??t.id)) continue
    if(other.daily.accountTargets.some(a=>t.daily!.accountTargets.some(b=>a.account===b.account && a.channel===b.channel)))
      throw Error('项目已有相同账号和渠道的日指标，请先核定目标')
  }
}

function busy(o:Order,open:ReadonlySet<string>) {
  return inFlight(o.status) || needsReview(o,open)
}

export function checkArchive(s:State,t:Task) {
  const mine=s.orders.filter(o=>o.task.id===t.id)
  const archived=s.archivedResults?.filter(r=>r.taskId===t.id)??[]
  const ids=new Set([...mine,...archived].map(o=>o.id))
  const open=openOrderIds(s)
  if(s.plans.some(p=>p.enabled && (p.taskId===t.id || p.dependsOn && ids.has(p.dependsOn))))
    throw Error('请先停用关联计划再归档')
  if(mine.some(o=>busy(o,open)) || s.operations?.some(r=>r.taskId===t.id && openOperation(r)) ||
    archived.some(r=>r.status==='review' || unsettled(r.stats) || open.has(r.id)))
    throw Error('仍有在途或待核实的执行单，不能归档')
  if(s.orders.some(o=>o.dependsOn && ids.has(o.dependsOn) && busy(o,open)) ||
    mine.some(o=>o.dependsOn && !s.orders.some(p=>p.id===o.dependsOn && !busy(p,open))))
    throw Error('执行单仍有未完成的依赖，不能归档')
}

export type DailyGuard={blockedBy?:string;history:NonNullable<Order['dailyHistory']>}
// 只有服务端完整操作账本能核定对象保护。没有核定结果的视图一律按未决处理。
export function supplementGuard(s:State,t:Task,account:string,channel:DailyChannel,exceptId?:string,
  verified=new Map<string,DailyGuard['history'][number]>(),open=openOrderIds(s)):DailyGuard {
  const root=t.canonicalTaskId??t.id
  const ids=new Set(s.tasks.filter(x=>(x.canonicalTaskId??x.id)===root).map(x=>x.id))
  const goals=new Set(s.dailyGoals?.filter(g=>g.canonicalTaskId===root && g.account===account && g.channel===channel).map(g=>g.id))
  const same=(taskId:string,owner:string,c:DailyChannel,goalId?:string)=>
    owner===account && c===channel && (ids.has(taskId) || !!goalId && goals.has(goalId))
  const related=s.orders.filter(o=>o.id!==exceptId && same(o.task.id,o.account.account,o.dailyChannel??dailyChannel(o.task.kind),o.dailyGoalId))
  const history:DailyGuard['history']=[]
  for(const o of related) {
    const proof=verified.get(o.id)
    if(proof) history.push(proof)
    else if(busy(o,open)) return {blockedBy:o.id,history}
  }
  const archived=s.archivedResults?.find(r=>same(r.taskId,r.account,r.channel??dailyChannel(r.kind),r.dailyGoalId) &&
    (r.status==='review' || unsettled(r.stats) || open.has(r.id)))
  const orphan=s.operations?.find(r=>r.orderId!==exceptId && openOperation(r) && !verified.has(r.orderId) &&
    same(r.taskId,r.account,dailyChannel(r.kind)))
  const kind=channel==='dm'?'dy_comment_dm':t.kind
  // 已归档的抖音留言由领取和授权环节继续锁定原作品。缺少归档结果时，单凭作品锁无法核实整单已结清。
  const legacy=s.protectedOrders?.find(r=>r.projectId===t.projectId && r.kind===kind && r.account===account &&
    !s.archivedResults?.some(x=>x.id===r.id))
  return {blockedBy:archived?.id??orphan?.orderId??legacy?.id,history}
}

const versioned=z.strictObject({id:z.string().min(1),version:z.int().positive()})
const organizeSchema=z.strictObject({
  op:z.literal('organizeTasks'),main:versioned.extend({name:z.string().trim().min(1).max(120)}).optional(),
  copies:z.array(versioned).min(1).max(500),
})

// 所有副本先核验再一起写入。只变更名称、归属与归档状态，不重存执行参数或迁移锁。
export function organizeTasks(s:State,body:unknown,now:number) {
  const {main,copies}=organizeSchema.parse(body)
  const seen=new Set<string>()
  function resolve(ref:z.infer<typeof versioned>) {
    const t=s.tasks.find(x=>x.id===ref.id)
    if(!t || t.version!==ref.version || t.archived || seen.has(t.id)) throw Error('模板已变化或重复，请刷新后重新选择')
    seen.add(t.id)
    return t
  }
  const root=main && resolve(main)
  if(root?.canonicalTaskId) throw Error('请选择没有上级归属的主模板')
  const changes=copies.map(ref=>{
    const t=resolve(ref)
    const next={...t,archived:true,archivedAt:now,version:t.version+1,canonicalTaskId:root?.id??t.canonicalTaskId}
    try {
      checkArchive(s,t)
      validateGovernance(s,next)
    } catch(error) { throw Error(t.name+' · '+(error as Error).message) }
    return {t,next}
  })
  if(root && main && root.name!==main.name) {
    root.name=main.name
    root.version++
  }
  for(const {t,next} of changes) Object.assign(t,next)
}

function goalFields(t:Task,day:string) {
  return {day,projectId:t.projectId,canonicalTaskId:t.canonicalTaskId??t.id,taskId:t.id,
    taskVersion:t.version,kind:t.kind,platform:templates[t.kind].platform}
}

// tick 只生成今天的目标。跨日排期按需提前建立对应账号的快照，不补造过去的目标。
export function syncDailyGoals(s:State,now:number,day=dayKey(now),only?:string) {
  const active:DailyGoal[]=[]
  if(day<dayKey(now)) return active
  const existing=new Map(s.dailyGoals?.filter(g=>g.day===day).map(g=>[dailyGoalKey(g),g]))
  for(const t of s.tasks) {
    if(!dailyScheduled(t,day)) continue
    for(const target of t.daily!.accountTargets) {
      const fields={...goalFields(t,day),...target}
      const key=dailyGoalKey(fields)
      if(only && key!==only) continue
      let goal=existing.get(key)
      if(!goal) {
        goal={...fields,id:crypto.randomUUID(),created:now,updated:now,revision:1}
        ;(s.dailyGoals??=[]).push(goal)
        existing.set(key,goal)
      } else if(goal.taskId!==t.id || goal.taskVersion!==t.version || goal.target!==target.target) {
        Object.assign(goal,fields,{updated:now,revision:goal.revision+1})
        delete goal.allocatableAtRevision
      }
      active.push(goal)
      existing.delete(key)
    }
  }
  // 单个跨日排期只核对指定主键。撤销配置时保留已有成果、空单和过去的快照。
  const stale=new Set([...existing.values()].filter(g=>!only || dailyGoalKey(g)===only))
  if(!only && day===dayKey(now)) {
    for(const g of s.dailyGoals??[]) {
      if(g.day<=day) continue
      const t=s.tasks.find(t=>t.id===g.taskId)
      if(!t || !dailyScheduled(t,g.day) || (t.canonicalTaskId??t.id)!==g.canonicalTaskId ||
        !t.daily?.accountTargets.some(a=>a.account===g.account && a.channel===g.channel)) stale.add(g)
    }
  }
  if(stale.size) {
    const linked=new Set([...s.orders.map(o=>o.dailyGoalId),...(s.archivedResults??[]).map(r=>r.dailyGoalId)])
    for(const g of stale) if(linked.has(g.id)) stale.delete(g)
    if(stale.size) dailyProgressIndex(s,[...stale],undefined,g=>stale.delete(g))
    if(stale.size) s.dailyGoals=s.dailyGoals?.filter(g=>!stale.has(g))
  }
  return active
}

// 余量变化也使旧确认窗口失效，即使原先申请的少量仍然放得下。
export function syncAvailability(s:State,active:DailyGoal[],now:number) {
  if(!active.length) return
  const index=dailyProgressIndex(s,active)
  for(const goal of active) {
    const {allocatable}=index.get(goal.id)!
    if(goal.allocatableAtRevision!==undefined && goal.allocatableAtRevision!==allocatable) {
      goal.revision++
      goal.updated=now
    }
    goal.allocatableAtRevision=allocatable
  }
}

export function orderBinding(s:State,t:Task,o:Order,start:number,now:number) {
  const businessDay=dayKey(start), dailyChannelId=dailyChannel(o.task.kind), account=o.account.account
  if(businessDay>dayKey(now)) syncDailyGoals(s,now,businessDay,
    dailyGoalKey({...goalFields(t,businessDay),account,channel:dailyChannelId}))
  const goal=currentGoal(s,t,businessDay,account,dailyChannelId)
  return {businessDay,dailyChannel:dailyChannelId,dailyGoalId:goal?.id}
}
