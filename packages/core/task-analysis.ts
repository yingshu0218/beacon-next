import { taskAccounts } from './accounts.ts'
import { checkArchive } from './task-governance.ts'
import { dailyChannel, dailyGoalKey, dayKey, resultOf } from './daily-goals.ts'
import { dyStages, missingWrite, requiresWrite, type ArchivedResult, type DailyChannel, type State, type Task } from './model.ts'

const supplement=/补量|补单|追加|补跑|加量/
const dated=/(?:20\d{2}[-./年]?)?(?:0?[1-9]|1[0-2])[-./月](?:0?[1-9]|[12]\d|3[01])日?|(?:^|\D)(?:20\d{2})?(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])(?:\D|$)/

export function longTermName(name:string) {
  return name.replace(/[\s·_\-（(【[]+(?:20\d{2}[-./年]?)?(?:(?:0?[1-9]|1[0-2])[-./月](?:0?[1-9]|[12]\d|3[01])|(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01]))日?[）)】\]]?\s*$/,'').trim() || name
}

function sorted(value:unknown):unknown {
  if(Array.isArray(value)) return value.map(sorted)
  if(!value || typeof value!=='object') return value
  return Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,sorted(v)]))
}

function signature(s:State,t:Task) {
  const project=s.projects.find(p=>p.id===t.projectId)
  if(!project) return
  // 限额差异单列待核定，账号失效时不凭名称推断归属。
  const {dmLimit,...params}=t.params
  try {
    const accounts=taskAccounts(project,t).map(a=>a.account).sort()
    if(accounts.length) return JSON.stringify([t.projectId,t.kind,accounts,sorted(params),t.mode,t.bot,
      t.dshModel,t.runbookId,t.policyIds,t.nodes])
  } catch { return }
}

type HistoricalTarget = {
  day:string; account:string; channel:DailyChannel; orderIds:string[]
  suggestedTarget?:number; review?:'multipleMain'|'targetMismatch'|'missingMain'
}
function historicalTargets(rows:ArchivedResult[],canonicalTaskId:string) {
  const days=new Map<string,ArchivedResult[]>()
  for(const row of rows) {
    const key=dailyGoalKey({day:row.businessDay??dayKey(row.start??row.created),projectId:row.projectId,
      canonicalTaskId,account:row.account,channel:row.channel??dailyChannel(row.kind)})
    const group=days.get(key)??[]
    group.push(row)
    days.set(key,group)
  }
  const targets:HistoricalTarget[]=[]
  for(const group of days.values()) {
    const first=group[0]
    const main=group.filter(r=>!supplement.test(r.taskName))
    const target:HistoricalTarget={day:first.businessDay??dayKey(first.start??first.created),
      account:first.account,channel:first.channel??dailyChannel(first.kind),orderIds:group.map(r=>r.id)}
    if(new Set(main.map(r=>r.limit)).size>1) target.review='targetMismatch'
    else if(main.length>1) target.review='multipleMain'
    else if(!main[0]?.limit) target.review='missingMain'
    else target.suggestedTarget=main[0].limit
    targets.push(target)
  }
  return targets
}

/** 只产生复核建议。补量单不加分母，缺少原始限额的旧索引也不套用今天的模板。 */
export function analyzeTaskHistory(s:State) {
  const groups=new Map<string,Task[]>()
  for(const t of s.tasks) {
    const key=signature(s,t)
    if(!key) continue
    const group=groups.get(key)??[]
    group.push(t)
    groups.set(key,group)
  }
  const rows=[...s.orders.filter(o=>!missingWrite(o)).map(o=>resultOf(o)),
    ...(s.archivedResults??[]).filter(r=>r.write || !requiresWrite(r.kind))]
  const recent=new Map<string,number>()
  for(const r of rows) recent.set(r.taskId,Math.max(recent.get(r.taskId)??0,r.created||r.start||0))
  return [...groups.values()].filter(tasks=>tasks.length>1).map(tasks=>{
    const ids=new Set(tasks.map(t=>t.id))
    const mains=tasks.filter(t=>!t.archived && !t.canonicalTaskId && !supplement.test(t.name) && !dated.test(t.name))
    const copies=tasks.filter(t=>supplement.test(t.name) || dated.test(t.name))
    const roots=tasks.filter(t=>!t.archived && !t.canonicalTaskId)
    const regular=roots.filter(t=>!supplement.test(t.name))
    const candidates=mains.length?mains:regular.length?regular:roots
    // 相同活跃时间沿用模板列表的新建顺序。候选不表示历史目标已经核定。
    const suggestedMainId=candidates.sort((a,b)=>(recent.get(b.id)??0)-(recent.get(a.id)??0))[0]?.id
    const limits=new Set(tasks.filter(t=>!supplement.test(t.name)).map(t=>JSON.stringify(dyStages(t).map(stage=>stage.limit))))
    const targets=historicalTargets(rows.filter(r=>!r.dailyGoalId && ids.has(r.taskId) && r.projectId===tasks[0].projectId),
      mains[0]?.id??tasks[0].id)
    const review=limits.size>1?'targetMismatch':!mains.length?'missingMain':mains.length!==1 || !copies.length?'multipleMain':
      targets.find(t=>t.review)?.review
    return {taskIds:[...ids],copyIds:copies.map(t=>t.id),suggestedMainId,confidence:review?'review':'high',
      canonicalTaskId:review?undefined:mains[0].id,review,targets}
  })
}

export function isolatedHistoryTasks(s:State,groups=analyzeTaskHistory(s)) {
  const grouped=new Set(groups.flatMap(g=>g.taskIds))
  return s.tasks.filter(t=>{
    if(t.archived || grouped.has(t.id) || s.tasks.some(x=>x.canonicalTaskId===t.id) ||
      !(dated.test(t.name) || supplement.test(t.name) || /测试|试跑|临时|test\b/i.test(t.name))) return false
    try { checkArchive(s,t); return true } catch { return false }
  })
}
