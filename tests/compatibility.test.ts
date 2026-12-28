import {test} from 'node:test'
import assert from 'node:assert/strict'
import {claim,command} from '../packages/core/domain.ts'
import {emptyState,templates,orderConflicts,type Kind,type Task} from '../packages/core/model.ts'
import {composePolicy} from '../packages/core/policy.ts'
import {upgrade} from '../packages/core/migration.ts'

function setup(kind:Kind,params:Record<string,unknown>={},keywords:string[]=[]) {
  const s=emptyState()
  s.deliveryOnly=true
  s.schemaVersion=2
  const platform=templates[kind].platform
  const device={id:'pc',name:'test',os:'Windows',version:'test',lastSeen:s.now,canWorkspace:true,canDeliver:true,
    profiles:['A','B'],paused:false,env:{'Ego Browser':'已就绪'},group:'',component:'test',autoUpdate:true,bots:['default'],taskProtocol:2 as const}
  s.devices.push(device)
  s.components.push({version:'test',active:true,taskProtocol:2,taskWorkspace:true,published:s.now,files:['xhs-comments.js','dy-comments.js']})
  command(s,{op:'project',project:{name:'项目',purpose:'acquisition',keywords,dyReplies:['测试'],
    accounts:device.profiles.map(profile=>({platform,account:'user'+profile,profile,deviceId:device.id}))}})
  command(s,{op:'task',task:{name:'任务',kind,projectId:s.projects[0].id,accountIds:['userA','userB'],params}})
  const task=s.tasks[0]
  return {s,task,device,run:(write=false,accountIds=['userA'])=>command(s,{op:'run',taskId:task.id,accountIds,write})}
}
const direct={criteria:'行业相关',message:'相互关注',target:'someone',strictKeywords:true}
for(const kind of ['xhs_mutual','dy_mutual'] as const) test(kind+' 指定名单无需关键词，独立账号可并行，同账号和同 Profile 仍互斥',()=>{
  const {s,task,run}=setup(kind,direct)
  assert.equal(task.limit,10)
  assert.deepEqual(composePolicy(s,task,true).limits.targets,['someone'])
  run(true,['userA','userB'])
  const a=claim(s,'pc')!,b=claim(s,'pc')!
  assert.notEqual(a.account.account,b.account.account)
  assert.ok(orderConflicts(a,a.account,'pc'))
  assert.ok(orderConflicts(a,{...b.account,profile:a.account.profile},'pc'))
})
for (const kind of ['xhs_leads','xhs_comment_dm','dy_comment','dy_comment_dm','xhs_mutual','dy_mutual'] as const)
  test(kind+' 只读预演无写权限',()=>{
    const {s,task,run}=setup(kind,kind.endsWith('mutual')?direct:{},['关键词'])
    run()
    assert.equal(claim(s,'pc')!.write,false)
    assert.deepEqual(composePolicy(s,task,false).allowed,[])
  })
test('旧自动配置下交付能力不足不消耗轮次，补齐后仅下发',()=>{
  const {s,device,run}=setup('xhs_leads',{},['词'])
  s.deliveryOnly=false
  device.canDeliver=false
  const [o]=run()
  assert.equal(claim(s,'pc'),undefined)
  assert.equal(o.status,'queued')
  assert.equal(o.attempts.length,0)
  device.canDeliver=true
  assert.equal(claim(s,'pc')!.attempts[0].deliveryOnly,true)
})
test('保存和迁移均只归一化纯占位节点，额外条件须先转换',()=>{
  const {s,task}=setup('xhs_leads',{},['词'])
  const node={type:'run',label:'旧节点'},restricted={...node,min:5,max:9}
  assert.throws(()=>command(s,{op:'task',task:{...task,nodes:[restricted]}}),/人工转换/)
  command(s,{op:'task',task:{...task,nodes:[node]}})
  assert.deepEqual(s.tasks[0].nodes,[])
  const old=emptyState()
  old.projects=s.projects
  old.tasks=[{...task,nodes:[restricted]} as Task]
  upgrade(old,{},s.now)
  assert.match(old.tasks[0].migrationHold!,/人工转换/)
})

test('历史互关授权低于目标时保存与迁移均禁止直接扩大',()=>{
  const {s,task}=setup('dy_mutual',direct)
  const legacy={...task,params:{...task.params,messageLimit:1}}
  assert.throws(()=>command(s,{op:'task',task:legacy}),/核对限额/)
  const old=emptyState()
  old.projects=s.projects
  old.tasks=[legacy]
  upgrade(old,{},s.now)
  assert.match(old.tasks[0].migrationHold!,/核对限额/)
})
