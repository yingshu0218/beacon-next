import { goalMetric, requiresWrite, isUnfollow, templates, type ArchivedResult, type DailyChannel, type DailyGoal, type Kind, type Order,
  type State, type Status, type Task } from './model.ts'

export const dayKey = (ms:number) => new Date(ms + 8 * 3600_000).toISOString().slice(0,10)
export const canSupplement = (kind:Kind) => !isUnfollow(kind) && kind!=='dy_inbox' && kind!=='tender_research'
type GoalKey = Pick<DailyGoal,'day'|'projectId'|'canonicalTaskId'|'channel'|'account'>
export function dailyGoalKey({day,projectId,canonicalTaskId,channel,account}:GoalKey) {
  return JSON.stringify([day,projectId,canonicalTaskId,channel,account])
}

export function dailyScheduled(t:Task,day:string) {
  return !t.archived && !!t.daily?.enabled && (t.daily.schedule==='daily' || ![0,6].includes(new Date(day).getUTCDay()))
}

function activeSource(t:Task,g:DailyGoal) {
  return dailyScheduled(t,g.day) && t.version===g.taskVersion && (t.canonicalTaskId??t.id)===g.canonicalTaskId &&
    t.daily?.accountTargets.some(a=>a.account===g.account && a.channel===g.channel && a.target===g.target)
}

// 停用、移除账号或改归属后仍保留历史快照，但不再允许据此新增补量。
export function currentGoal(s:Pick<State,'tasks'|'dailyGoals'>,t:Task,day:string,account:string,channel:DailyChannel) {
  if(t.archived) return
  const key=dailyGoalKey({projectId:t.projectId,canonicalTaskId:t.canonicalTaskId??t.id,day,account,channel})
  const goal=s.dailyGoals?.find(g=>g.day===day && dailyGoalKey(g)===key)
  const source=goal && s.tasks.find(x=>x.id===goal.taskId)
  if(goal && source && source.kind===t.kind && source.projectId===t.projectId && activeSource(source,goal)) return goal
}

// 渠道取执行阶段，不能从双渠道模板的默认顺序推断。
export const dailyChannel = (kind:Kind):DailyChannel =>
  kind==='dy_comment'?'comment':kind==='dy_comment_dm'?'dm':'primary'
export const inFlight = (status:Status) =>
  ['scheduled','queued','running','recovering','waiting','paused'].includes(status)

export function allocatable(target:number,confirmed:number,pending:number,outstanding:number) {
  return Math.max(0,target-confirmed-pending-outstanding)
}

export function dailyProgress(target:number,completed:number,pendingQuota=0,outstanding=0) {
  return {target,completed,pendingQuota,outstanding,met:target>0 && completed>=target,
    percent:target>0 ? completed*100/target : 0,
    gap:Math.max(0,target-completed),excess:Math.max(0,completed-target),
    allocatable:allocatable(target,completed,pendingQuota,outstanding)}
}

export function summarizeDailyGoals(rows:ReadonlyArray<ReturnType<typeof dailyProgress>>) {
  let target=0, completed=0, pendingQuota=0, outstanding=0, metCount=0, sumGap=0, sumExcess=0, sumAllocatable=0
  for(const row of rows) {
    target+=row.target
    completed+=row.completed
    pendingQuota+=row.pendingQuota
    outstanding+=row.outstanding
    metCount+=Number(row.met)
    sumGap+=row.gap
    sumExcess+=row.excess
    sumAllocatable+=row.allocatable
  }
  return {target,completed,pendingQuota,outstanding,metCount,count:rows.length,sumGap,sumExcess,sumAllocatable,
    percent:dailyProgress(target,completed).percent}
}

export function resultOf(o:Order,task?:Task):ArchivedResult {
  return {id:o.id,projectId:o.project.id,account:o.account.account,platform:o.account.platform,
    taskId:o.task.id,taskName:o.task.name,kind:o.task.kind,stats:o.stats,created:o.created,write:o.write,
    start:o.start,limit:o.task.limit,status:o.status,channel:o.dailyChannel??dailyChannel(o.task.kind),
    dailyGoalId:o.dailyGoalId,dailyKind:o.dailyKind,dailyHistory:o.dailyHistory,canonicalTaskId:task?.canonicalTaskId??o.task.id,
    businessDay:o.businessDay??dayKey(o.start)}
}

type DailyState = Pick<State,'tasks'|'orders'|'archivedResults'|'dailyGoals'>
// 已绑定的成果随原快照，未绑定的历史单可由操作员明确归并。清理前后都只读主指标累计值。
export function dailyProgressIndex(s:DailyState,goals:DailyGoal[]=s.dailyGoals??[],exceptId?:string,
  onMatch?:(goal:DailyGoal,row:ArchivedResult)=>void) {
  const tasks=new Map(s.tasks.map(t=>[t.id,t.canonicalTaskId??t.id]))
  const keys=new Map(goals.map(g=>[dailyGoalKey(g),g.id]))
  const days=new Set(goals.map(g=>g.day))
  const totals=new Map(goals.map(goal=>[goal.id,{goal,confirmed:0,pending:0,outstanding:0}]))
  function add(row:ArchivedResult) {
    if(row.id===exceptId || row.businessDay && !days.has(row.businessDay)) return
    const channel=row.channel??dailyChannel(row.kind)
    const id=row.dailyGoalId??keys.get(dailyGoalKey({projectId:row.projectId,account:row.account,channel,
      canonicalTaskId:tasks.get(row.taskId)??row.canonicalTaskId??row.taskId,
      day:row.businessDay??dayKey(row.start??row.created)}))
    const total=id && totals.get(id)
    if(!total) return
    const {goal}=total
    if(row.projectId!==goal.projectId || row.account!==goal.account || row.platform!==goal.platform || channel!==goal.channel ||
      (!row.write && requiresWrite(goal.kind)) ||
      (row.kind!==goal.kind && !(goal.kind==='dy_comment' && row.kind==='dy_comment_dm'))) return
    onMatch?.(goal,row)
    const done=row.stats[goalMetric({task:row,write:row.write})]??0
    const held=row.stats.pendingQuota??0
    total.confirmed+=done
    total.pending+=held
    // 未决已占用本单名额。只将尚未使用的授权计入在途余量。
    if(row.status && inFlight(row.status)) total.outstanding+=allocatable(row.limit??0,done,held,0)
  }
  for(const o of s.orders) add(resultOf(o))
  for(const row of s.archivedResults??[]) add(row)
  const index=new Map<string,ReturnType<typeof dailyProgress>>()
  for(const {goal,confirmed,pending,outstanding} of totals.values())
    index.set(goal.id,dailyProgress(goal.target,confirmed,pending,outstanding))
  return index
}

export function dailyGoalProgress(s:DailyState,goal:DailyGoal,exceptId?:string) {
  return dailyProgressIndex(s,[goal],exceptId).get(goal.id)!
}

export type DeviceDailyGoal = Pick<DailyGoal,'id'|'day'|'projectId'|'taskId'|'kind'|'platform'|'account'|'channel'> &
  Pick<ReturnType<typeof dailyProgress>,'target'|'completed'|'pendingQuota'|'gap'|'excess'|'met'> & {
    projectName:string; taskName:string; profile:string; pct:number; orders:number
    status:'已达标'|'执行中'|'已派单待领'|'待核对'|'可补余量'|'待派单'
  }

// 当前绑定决定可见性。保留用于对账的历史快照不等于仍在执行的指标。
export function deviceDailyGoals(s:State,deviceId:string,now:number):DeviceDailyGoal[] {
  const day=dayKey(now)
  const today=s.dailyGoals?.filter(g=>g.day===day)??[]
  if(!deviceId || !today.length) return []
  const tasks=new Map(s.tasks.map(t=>[t.id,t]))
  const projects=new Map(s.projects.map(p=>[p.id,p]))
  const visible=today.flatMap(g=>{
    const task=tasks.get(g.taskId), project=projects.get(g.projectId)
    if(!task || !project || task.projectId!==g.projectId || task.kind!==g.kind || templates[task.kind].platform!==g.platform ||
      !activeSource(task,g) || Array.isArray(task.accountIds) && !task.accountIds.includes(g.account)) return []
    const bindings=project.accounts.filter(a=>a.platform===g.platform && a.account===g.account)
    if(bindings.length!==1 || bindings[0].deviceId!==deviceId) return []
    return [{goal:g,profile:bindings[0].profile,projectName:project.name,taskName:task.name,
      orders:0,running:false,queued:false,review:false}]
  })
  if(!visible.length) return []
  const rows=new Map(visible.map(row=>[row.goal.id,row]))
  const progress=dailyProgressIndex(s,visible.map(row=>row.goal),undefined,(goal,r)=>{
    const row=rows.get(goal.id)!
    row.orders++
    row.running ||= r.status==='running' || r.status==='recovering'
    row.queued ||= r.status==='scheduled' || r.status==='queued' || r.status==='waiting'
    row.review ||= r.status==='review' || r.status==='paused' || !!(r.stats.uncertain || r.stats.unresolved ||
      r.stats.pending || r.stats.pendingFollows || r.stats.unknownMessages || r.stats.invitations)
  })
  return visible.map(({goal,projectName,taskName,profile,orders,running,queued,review})=>{
    const {id,projectId,taskId,kind,platform,account,channel}=goal
    const {target,completed,pendingQuota,gap,excess,percent,met}=progress.get(id)!
    const status=met?'已达标':running?'执行中':queued?'已派单待领':review || pendingQuota?'待核对':orders?'可补余量':'待派单'
    return {id,day,projectId,projectName,taskId,taskName,kind,platform,account,profile,channel,
      target,completed,pendingQuota,gap,excess,pct:percent,met,status,orders}
  })
}
