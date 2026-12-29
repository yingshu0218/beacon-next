import type { Order, State } from './model.ts'
import { digestKey, openOperation } from './operations.ts'

// 只生成领取副本。作品完成与额度按渠道隔离，同渠道同人跨作品去重。
// 当前轮次的最终许可仍由 reserveOperation 在事务里核对。
export function douyinWorkSnapshot(s:State,o:Order) {
  const project=o.project.id, kind=o.task.kind, dm=kind==='dy_comment_dm'
  const done=new Set((dm?s.dyDmHistory:s.dyHistory)?.[project])
  const progress:NonNullable<Order['dyWorkProgress']>={}
  // 老单仍把完成记录当作作品锁。没有对应用户的旧未决在新单上也不能释放。
  if(!dm) {
    const lock=(id:string)=>{work(id).locked=true; if(!o.dyGenerated) done.add(id)}
    for(const r of s.protectedOrders??[]) if(r.projectId===project && r.noteId) lock(r.noteId)
    for(const r of s.orders) if(r.project.id===project && r.dyPending) lock(r.dyPending)
  }
  const answered:Record<string,string[]>={}
  const messaged=new Set<string>()
  function work(id:string) {
    return progress[id]??={comments:0,confirmed:0,pending:0}
  }
  function protect(id:string,user:string) {
    const users=answered[id]??=[]
    const key=digestKey(id+'|'+user)
    if(!users.includes(key)) users.push(key)
  }
  for(const [id,row] of Object.entries(s.workSurveys?.[project+'|'+kind]??{})) {
    if((o.dyGenerated || !done.has(id)) && /^\d{1,22}$/.test(id)) Object.assign(work(id),{state:row.state,comments:row.comments})
  }
  for(const c of s.contacts) {
    if(c.platform!=='抖音'||c.projectId!==project || (c.channel==='dm')!==dm) continue
    messaged.add(c.userId)
    if(!o.dyGenerated && done.has(c.noteId)) continue
    protect(c.noteId,c.userId)
    if(!c.corrected) work(c.noteId).confirmed++
  }
  for(const op of s.operations??[]) {
    const {noteId,target}=op.intent
    if(op.projectId!==project || op.kind!==kind || !noteId ||
      op.status==='notSubmitted'||op.status==='skipped') continue
    messaged.add(target)
    if(!o.dyGenerated && done.has(noteId)) continue
    protect(noteId,target)
    if(openOperation(op)) work(noteId).pending++
  }
  return {processedNotes:[...done],dyAnswered:answered,dyWorkProgress:progress,
    dyContacted:[...messaged],...(dm && {dyDmAnswered:[...messaged]})}
}
