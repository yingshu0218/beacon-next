import test from 'node:test'
import assert from 'node:assert/strict'
import { command, tick } from '../packages/core/domain.ts'
import { allocatable, dailyGoalKey, dailyGoalProgress, dailyProgress, dayKey, summarizeDailyGoals } from '../packages/core/daily-goals.ts'
import { analyzeTaskHistory, isolatedHistoryTasks, longTermName } from '../packages/core/task-analysis.ts'
import { clearOrders } from '../packages/core/history.ts'
import { emptyState, requiresWrite, templates, type DailyChannel, type Kind, type Status, type TaskDaily } from '../packages/core/model.ts'
import { publicContacts } from '../apps/server/contact-view.ts'

const friday=Date.parse('2027-01-08T23:59:00+08:00'), day=86400000
const target=(account='alice',channel:DailyChannel='primary',target=50)=>({account,channel,target})
const daily=(...accountTargets:TaskDaily['accountTargets']):TaskDaily=>({enabled:true,schedule:'daily',accountTargets})
function setup(kind:Kind='dy_leads',config:TaskDaily=daily(target())) {
  const s=emptyState(), version='2.0.49-wintest'
  s.deliveryOnly=true
  s.schemaVersion=2
  s.components.push({version,active:true,taskProtocol:2,taskWorkspace:true,published:friday,
    files:['dy-comments.js','dy-reply.js','xhs-comments.js']})
  s.devices.push({id:'pc',name:'test',os:'Windows',version,taskProtocol:2,canDeliver:true,canWorkspace:true,
    lastSeen:friday,profiles:['A','B'],bots:['default'],paused:false,env:{},group:'',component:version,autoUpdate:true})
  const platform=templates[kind].platform
  const send=(body:object,now=friday)=>command(s,body,now)
  send({op:'project',project:{name:'示例',purpose:'acquisition',keywords:['车队'],accounts:[
    {platform,account:'alice',profile:'A',deviceId:'pc'},{platform,account:'bob',profile:'B',deviceId:'pc'},
  ]}})
  const params=kind==='dy_comment'?{dyChannels:'comment_dm',dmLimit:6}:
    kind.endsWith('_mutual')?{criteria:'同行',message:'交流行业信息'}:{}
  const base={projectId:s.projects[0].id,name:'车队',kind,accountIds:['alice','bob'],params,limit:20}
  send({op:'task',task:{...base,daily:config}})
  const t=s.tasks[0], taskId=t.id
  const run={op:'run',taskId,write:requiresWrite(kind),accountIds:['alice']}
  const limited=(overrides:object={})=>({op:'runLimited',taskId,write:run.write,account:'alice',
    channel:s.dailyGoals![0].channel,limit:5,taskVersion:t.version,dailyGoalId:s.dailyGoals![0].id,
    dailyGoalRevision:s.dailyGoals![0].revision,...overrides})
  return {s,t,send,base,taskId,run,limited}
}

test('上海自然日和无歧义主键，超额不抵扣其他账号缺口，零目标不算达标',()=>{
  assert.equal(dayKey(friday+59999),'2027-01-08')
  assert.equal(dayKey(friday+60000),'2027-01-09')
  const key={day:dayKey(friday),projectId:'a:b',canonicalTaskId:'c',...target()}
  assert.notEqual(dailyGoalKey(key),dailyGoalKey({...key,projectId:'a',canonicalTaskId:'b:c'}))
  const over=dailyProgress(10,15), short=dailyProgress(10,5,2,1)
  assert.equal(over.percent,150)
  assert.ok(over.met && !short.met && !dailyProgress(0,0).met)
  assert.equal(short.allocatable,2)
  assert.equal(allocatable(1,2,1,2),0)
  const total=summarizeDailyGoals([over,short])
  assert.deepEqual([total.percent,total.sumGap,total.sumExcess,total.sumAllocatable,total.metCount],[100,5,5,2,1])
})

test('按账号和阶段校验日目标，排除重复、全选、越界账号和未启用的渠道',()=>{
  const a=target('alice','comment'),b=target('alice','dm')
  const {s,t,send,base}=setup('dy_comment',daily(a,b,target('bob','dm')))
  assert.equal(s.dailyGoals?.length,3)
  const save=(targets:unknown[],extra={})=>send({op:'task',task:{...base,id:t.id,...extra,
    daily:{enabled:true,schedule:'daily',accountTargets:targets}}})
  for(const invalid of [[],[a,a],[target()],[{...a,channel:'post'}],[target('all','dm')],
    [target('nobody','dm')],[{...a,target:0}],[{...a,target:-1}],[{...a,target:2.5}]])
    assert.throws(()=>save(invalid))
  assert.throws(()=>save([a],{accountIds:['bob']}),/账号/)
  assert.throws(()=>save([b],{params:{dyChannels:'comment'}}),/渠道/)
  assert.throws(()=>setup('xhs_comment_dm',daily(b)),/渠道/)
  assert.equal(t.version,1)
  assert.deepEqual(t.daily?.accountTargets,[a,b,target('bob','dm')])
})

test('tick 幂等，按工作日生成，今日修订不改昨天，停用和归档不清历史',()=>{
  const {s,t,send,taskId}=setup()
  const old=structuredClone(s.dailyGoals![0])
  tick(s,friday+1000)
  assert.deepEqual(s.dailyGoals,[old])
  tick(s,friday+60000)
  const next=s.dailyGoals![1]
  assert.equal(next.day,'2027-01-09')
  send({op:'setTaskDaily',taskId,taskVersion:1,daily:daily(target('alice','primary',70))},friday+61000)
  tick(s,friday+62000)
  assert.deepEqual([next.revision,next.taskVersion,next.target,next.updated],[2,2,70,friday+61000])
  assert.deepEqual(s.dailyGoals![0],old)
  send({op:'setTaskDaily',taskId,daily:{...t.daily,schedule:'weekdays'}},friday+63000)
  tick(s,friday+2*day)
  assert.equal(s.dailyGoals?.length,1)
  tick(s,friday+3*day)
  assert.equal(s.dailyGoals![1].day,'2027-01-11')
  send({op:'setTaskDaily',taskId,daily:{...t.daily,enabled:false}},friday+3*day)
  tick(s,friday+4*day)
  send({op:'archiveTask',taskId},friday+4*day)
  tick(s,friday+5*day)
  assert.equal(s.dailyGoals?.length,1)
  assert.deepEqual(s.dailyGoals![0],old)
})

test('撤销当日空目标保留有单及清理后的快照，跨日目标按各自主键清理',()=>{
  const {s,send,taskId,run}=setup('dy_leads',daily(target(),target('bob')))
  const [o]=send(run)
  o.status='stopped'
  send({op:'setTaskDaily',taskId,daily:daily(target())})
  assert.deepEqual(s.dailyGoals?.map(g=>g.account),['alice'])
  clearOrders(s,new Set([o.id]))
  send({op:'archiveTask',taskId})
  assert.equal(s.dailyGoals![0].id,o.dailyGoalId)
  const empty=setup()
  empty.send({op:'archiveTask',taskId:empty.taskId})
  assert.deepEqual(empty.s.dailyGoals,[])
})

test('取消关注、巡检和招投标在生成快照前拒绝差额补量',()=>{
  const {t,send,limited,s}=setup()
  for(const kind of ['dy_unfollow','xhs_unfollow','dy_inbox','tender_research'] as const) {
    t.kind=kind
    assert.throws(()=>send(limited()),/不支持差额补量/)
  }
  assert.equal(s.orders.length,0)
})

test('全日期组优先建议最近活跃非补量模板，孤立测试单过滤在途任务',()=>{
  const {s,send,t,base,run}=setup()
  t.name='路永泰 · 抖音私信互关50人 · 0101'
  send({op:'task',task:{...base,name:'路永泰 · 抖音私信互关50人 · 1231'}})
  send(run)
  send({op:'task',task:{...base,name:'补量',limit:1}})
  send({op:'task',task:{...base,name:'测试',params:{keyword:'隔离'}}})
  const [group]=analyzeTaskHistory(s)
  assert.equal(group.review,'missingMain')
  assert.equal(group.suggestedMainId,t.id)
  assert.equal(longTermName(t.name),'路永泰 · 抖音私信互关50人')
  assert.deepEqual(isolatedHistoryTasks(s),[s.tasks[0]])
  send({...run,taskId:s.tasks[0].id})
  assert.deepEqual(isolatedHistoryTasks(s),[])
})

test('原模板互关授权和迁移锁先于降额，预览过期不生成订单',()=>{
  const {s,t,send,limited}=setup('xhs_mutual')
  const original=structuredClone(t)
  for(const cap of ['messageLimit','followLimit']) {
    t.params[cap]=10
    assert.throws(()=>send(limited()),/原关注或私信授权/)
    delete t.params[cap]
  }
  t.migrationHold='迁移条件待核验'
  assert.throws(()=>send(limited()),/迁移条件待核验/)
  t.migrationHold=original.migrationHold
  for(const change of [{taskVersion:2},{dailyGoalRevision:2},{dailyGoalId:'unknown'},{expectedAllocatable:49}])
    assert.throws(()=>send(limited(change)),/刷新/)
  for(const change of [{account:'all'},{account:'bob'},{accountIds:['alice','bob']},{channel:'dm'},
    {limit:21},{limit:0},{limit:1.1},{write:false},{start:friday+day}]) assert.throws(()=>send(limited(change)))
  assert.equal(s.orders.length,0)
  const [o]=send(limited())
  assert.equal(o.task.limit,5)
  assert.deepEqual(t,original)
  assert.equal(o.dailyGoalId,s.dailyGoals![0].id)
  assert.throws(()=>send(limited()),/续领/)
})

test('双渠道只降所选阶段的额度，同日多个账号渠道独立计量',()=>{
  const {s,t,send,limited}=setup('dy_comment',daily(target('alice','dm',8),target('alice','comment'),target('bob','dm')))
  assert.throws(()=>send(limited({limit:7})),/单批上限/)
  const [dm]=send(limited())
  assert.deepEqual([dm.task.kind,dm.task.limit,dm.dailyChannel,dm.dyStage?.mode],['dy_comment_dm',5,'dm','dm'])
  assert.equal(t.params.dmLimit,6)
  assert.equal(t.limit,20)
  const [comment]=send(limited({channel:'comment',dailyGoalId:s.dailyGoals![1].id,dailyGoalRevision:s.dailyGoals![1].revision}))
  assert.equal(comment.task.kind,'dy_comment')
  send(limited({account:'bob',dailyGoalId:s.dailyGoals![2].id,dailyGoalRevision:s.dailyGoals![2].revision}))
  const goal=s.dailyGoals![0]
  dm.stats={sent:2,pendingQuota:1}
  assert.deepEqual(dailyGoalProgress(s,goal),dailyProgress(8,2,1,2))
  dm.status='partial'
  assert.throws(()=>send(limited()),/核对/)
  dm.stats={sent:4}
  assert.throws(()=>send(limited()),/当前剩余 4/)
  assert.throws(()=>send(limited({limit:1,expectedAllocatable:8})),/刷新/)
  send(limited({limit:4,expectedAllocatable:4}))
  assert.equal(dailyGoalProgress(s,goal).allocatable,0)
})

test('余量变化使旧确认失效，小额也须刷新，停止后重试不能绕过新补量单',()=>{
  const {s,send,limited}=setup()
  const [first]=send(limited())
  const stale=limited({limit:1})
  send({op:'control',action:'stop',id:first.id})
  assert.throws(()=>send(stale),/刷新/)
  send(limited({limit:1}))
  assert.throws(()=>send({op:'control',action:'retry',id:first.id}),/续领/)
  assert.equal(s.orders.length,2)
  assert.equal(first.status,'stopped')
})

test('小红书私信补量只给本单等量前置关注，打招呼安全名额单独封顶',()=>{
  const {s,send,limited}=setup('xhs_comment_dm')
  assert.throws(()=>send(limited({limit:11})),/打招呼仅剩 10/)
  s.xhsGreetingStops={alice:dayKey(friday)}
  assert.throws(()=>send(limited({limit:1})),/打招呼仅剩 0/)
  delete s.xhsGreetingStops
  const [o]=send(limited())
  assert.equal(o.stats.followSlots,5)
})

test('未领取排期跨日改绑，补量单不能移到无指标日或占满的日期',()=>{
  const {s,t,send,limited,taskId,run}=setup()
  const [o]=send(limited({start:friday+1000}))
  const move=(start:number)=>send({op:'move',id:o.id,start})
  move(friday+day)
  assert.equal(o.businessDay,'2027-01-09')
  assert.equal(o.dailyGoalId,s.dailyGoals![1].id)
  assert.equal(dailyGoalProgress(s,s.dailyGoals![0]).allocatable,50)
  assert.equal(dailyGoalProgress(s,s.dailyGoals![1]).allocatable,45)
  const [other]=send({...run,start:friday})
  other.status='done'
  other.stats.read=49
  assert.throws(()=>move(friday+2000),/剩余可补量/)
  send({op:'setTaskDaily',taskId,daily:{...t.daily,schedule:'weekdays'}})
  assert.throws(()=>move(friday+2*day),/没有有效指标/)
  assert.equal(o.start,friday+day)
  const [normal]=send({...run,start:friday+1000})
  send({op:'move',id:normal.id,start:friday+2*day})
  assert.equal(normal.businessDay,'2027-01-10')
  assert.equal(normal.dailyGoalId,undefined)
})

test('清理保留零成果分母，日目标与迟到补证沿原业务日、渠道和主指标汇总',()=>{
  const {s,send,t,run}=setup()
  const [o]=send(run)
  o.status='stopped'
  const goal=structuredClone(s.dailyGoals![0])
  clearOrders(s,new Set([o.id]))
  const row=s.archivedResults![0]
  assert.deepEqual([row.start,row.status,row.channel,row.canonicalTaskId,row.businessDay,row.dailyGoalId,row.limit],
    [friday,'stopped','primary',t.id,goal.day,goal.id,20])
  assert.deepEqual(s.dailyGoals,[goal])
  assert.equal(dailyGoalProgress(s,goal).gap,50)
  row.stats={read:7,sent:2}
  const view=publicContacts(s)
  assert.deepEqual(dailyGoalProgress(view,view.dailyGoals![0]),dailyProgress(50,7))
  assert.equal(view.archivedResults![0].limit,20)
})

test('归档与补量共同阻断在途、未决、控制中和待复核单，归档另查依赖与计划',()=>{
  const {s,send,taskId,run,limited,t}=setup()
  const archive=()=>send({op:'archiveTask',id:taskId})
  const [o]=send(run)
  function blocked() {
    assert.throws(archive,/待核实/)
    assert.throws(()=>send(limited()),/续领/)
    assert.ok(!t.archived)
  }
  for(const status of ['queued','scheduled','paused','waiting','recovering','running','review'] as Status[]) {
    o.status=status
    blocked()
  }
  o.status='partial'
  for(const flag of ['uncertain','unresolved','pendingQuota','pending','pendingFollows','invitations']) {
    o.stats={[flag]:1}
    blocked()
  }
  o.stats={}
  o.control='stop'
  blocked()
  delete o.control
  o.dyPending='work'
  blocked()
  delete o.dyPending
  s.operations=[{taskId,orderId:o.id,kind:t.kind,account:'alice',status:'pending'} as NonNullable<typeof s.operations>[number]]
  blocked()
  s.operations=[]
  s.orders.push({...o,id:'other',task:{...o.task,id:'other'},dependsOn:o.id,status:'waiting'})
  assert.throws(archive,/依赖/)
  s.orders.pop()
  const plan={taskId,start:friday+day,accountIds:['alice'],repeat:'daily'}
  send({op:'plan',plan})
  assert.throws(archive,/计划/)
  s.plans[0].enabled=false
  archive()
  assert.equal(t.archivedAt,friday)
  assert.throws(()=>send(run),/归档/)
  assert.throws(()=>send(limited()),/归档/)
  assert.throws(()=>send({op:'plan',plan:{...plan,enabled:false}}),/归档/)
  assert.throws(()=>send({op:'control',action:'retry',id:o.id}),/归档/)
  assert.throws(()=>send({op:'task',task:{...t,archived:false}}),/归档/)
  tick(s,friday+day)
  assert.equal(s.dailyGoals?.length,1)
  send({op:'restoreTask',taskId},friday+day)
  assert.equal(t.archivedAt,undefined)
  assert.equal(s.dailyGoals?.length,2)
  assert.equal(send(run,friday+day).length,1)
})

test('映射只允许同项目同类型的一级主模板，旧表单不抹去归档、归属与日指标',()=>{
  const {s,t,send,taskId,base,limited}=setup()
  const copy=(name:string,extra={})=>{
    send({op:'task',task:{...base,name,...extra}})
    return s.tasks[0]
  }
  const a=copy('补量'), b=copy('副本'), c=copy('不同类型',{kind:'dy_comment'})
  send({op:'project',project:{name:'另一项目'}})
  const d=copy('其他项目',{projectId:s.projects[0].id,accountIds:undefined})
  const map=(id:string,canonicalTaskId:string|null)=>send({op:'setCanonicalTask',taskId:id,canonicalTaskId})
  for(const id of [a.id,c.id,d.id,'unknown']) assert.throws(()=>map(a.id,id),/主模板/)
  map(a.id,taskId)
  assert.throws(()=>map(taskId,a.id),/映射/)
  assert.throws(()=>map(taskId,b.id),/映射/)
  assert.throws(()=>map(b.id,a.id),/映射/)
  assert.throws(()=>send({op:'archiveTask',taskId}),/主模板/)
  assert.throws(()=>send({op:'setTaskDaily',taskId:a.id,daily:t.daily}),/核定/)
  const [order]=send({op:'run',taskId:a.id,accountIds:['alice']})
  assert.equal(order.dailyGoalId,s.dailyGoals![0].id)
  assert.throws(()=>send(limited()),/续领/)
  order.status='done'
  order.stats.read=3
  assert.equal(dailyGoalProgress(s,s.dailyGoals![0]).completed,3)
  send({op:'archiveTask',taskId:a.id})
  send({op:'task',task:{...base,id:a.id,name:'历史补量'}})
  assert.deepEqual([a.archived,a.archivedAt,a.canonicalTaskId],[true,friday,t.id])
  send({op:'task',task:{...base,id:t.id,name:'主单'}})
  assert.deepEqual(t.daily,daily(target()))
  map(a.id,null)
  assert.equal(a.canonicalTaskId,undefined)
  assert.throws(()=>map(b.id,a.id),/主模板/)
})

test('历史治理只建议归属和主单日目标，配置差异分组，目标冲突和多主单须人工核定',()=>{
  const {s,t,send,base,run}=setup('dy_leads',{...daily(),enabled:false})
  const copy=(name:string,params={})=>{
    send({op:'task',task:{...base,name,params}})
    return s.tasks[0]
  }
  const date=copy('车队 2027-01-08'), extra=copy('车队 补量')
  copy('车队 补量2',{keyword:'其他行业'})
  extra.limit=2
  const [first]=send({...run,taskId:date.id})
  first.status='done'
  clearOrders(s,new Set([first.id]))
  send({...run,taskId:extra.id})
  const before=structuredClone(s)
  const [suggestion]=analyzeTaskHistory(s)
  assert.deepEqual(s,before)
  assert.equal(suggestion.confidence,'high')
  assert.equal(suggestion.canonicalTaskId,t.id)
  assert.deepEqual(suggestion.copyIds.sort(),[date.id,extra.id].sort())
  assert.equal(suggestion.targets[0].suggestedTarget,20)
  date.limit=15
  assert.equal(analyzeTaskHistory(s)[0].review,'targetMismatch')
  date.limit=20
  send(run)
  const [conflict]=analyzeTaskHistory(s)
  assert.equal(conflict.review,'multipleMain')
  assert.equal(conflict.targets[0].suggestedTarget,undefined)
  assert.equal(conflict.canonicalTaskId,undefined)
})

test('批量整理先校验全部版本、映射和未决单，再改名归档，保留迁移锁与单批参数',()=>{
  const {s,t,base,send,run}=setup()
  t.name='车队 · 0108'
  t.migrationHold='待迁移'
  send({op:'task',task:{...base,name:'车队 · 0106'}})
  send({op:'task',task:{...base,name:'车队 · 0107'}})
  const [a,b]=s.tasks
  const [o]=send({...run,taskId:b.id})
  const payload={op:'organizeTasks',main:{id:t.id,version:t.version,name:longTermName(t.name)},
    copies:[{id:a.id,version:a.version},{id:b.id,version:b.version}]}
  assert.throws(()=>send(payload),/0106.*在途/)
  assert.equal(t.name,'车队 · 0108')
  assert.ok(!a.archived && !b.archived && !a.canonicalTaskId)
  o.status='done'
  assert.throws(()=>send({...payload,copies:[payload.copies[0],{id:b.id,version:99}]}),/刷新/)
  assert.throws(()=>send({...payload,copies:[payload.copies[0],payload.copies[0]]}),/重复/)
  assert.ok(!a.archived)
  send(payload)
  assert.equal(t.name,'车队')
  assert.equal(t.version,payload.main.version+1)
  assert.equal(t.limit,base.limit)
  assert.equal(t.migrationHold,'待迁移')
  for(const copy of [a,b]) {
    assert.equal(copy.canonicalTaskId,t.id)
    assert.equal(copy.archivedAt,friday)
    assert.equal(copy.version,2)
    assert.ok(copy.archived)
  }
  assert.throws(()=>send(payload),/刷新/)
  assert.equal(longTermName('车队 · 12'),'车队 · 12')
})

test('孤立任务批量归档，旧表单传入或省略归档时间均不能覆盖归档记录',()=>{
  const {s,t,base,send}=setup()
  send({op:'organizeTasks',copies:[{id:t.id,version:t.version}]})
  for(const archivedAt of [123,undefined]) {
    send({op:'task',task:{...base,id:t.id,name:'历史',archivedAt}},friday+day)
    const task=s.tasks.find(x=>x.id===t.id)!
    assert.deepEqual([task.archived,task.archivedAt,task.canonicalTaskId],[true,friday,undefined])
  }
})

test('archiveTask 默认拒绝历史未决单，allowUnsettledHistory 仅放行已结束的历史未决并保留记录',()=>{
  const {s,send,taskId,run,t}=setup()
  const [o]=send(run)
  o.status='review'
  o.stats={unresolved:1}
  s.operations=[{taskId,orderId:o.id,kind:t.kind,account:'alice',status:'pending'} as NonNullable<typeof s.operations>[number]]
  assert.throws(()=>send({op:'archiveTask',taskId}),/待核实/)
  assert.ok(!t.archived)
  for(const status of ['queued','scheduled','paused','waiting','recovering','running'] as Status[]) {
    o.status=status
    assert.throws(()=>send({op:'archiveTask',taskId,allowUnsettledHistory:true}),/在途/)
    assert.ok(!t.archived)
  }
  o.status='review'
  o.control='stop'
  assert.throws(()=>send({op:'archiveTask',taskId,allowUnsettledHistory:true}),/在途/)
  delete o.control
  const plan={taskId,start:friday+day,accountIds:['alice'],repeat:'daily'}
  send({op:'plan',plan})
  assert.throws(()=>send({op:'archiveTask',taskId,allowUnsettledHistory:true}),/计划/)
  s.plans[0].enabled=false
  s.orders.push({...o,id:'dep',task:{...o.task,id:'dep'},dependsOn:o.id,status:'waiting'})
  assert.throws(()=>send({op:'archiveTask',taskId,allowUnsettledHistory:true}),/依赖/)
  s.orders.pop()
  send({op:'archiveTask',taskId,allowUnsettledHistory:true})
  assert.equal(t.archived,true)
  assert.equal(s.orders.length,1)
  assert.equal(s.operations.length,1)
})
