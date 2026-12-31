import {test} from 'node:test'
import assert from 'node:assert/strict'
import {reportTask,taskIntent,taskStatus} from '../packages/core/task-protocol.ts'
import {claim,command,report,manualClaim,tick} from '../packages/core/domain.ts'
import {emptyState,templates,orderConflicts,type Kind,type Task} from '../packages/core/model.ts'
import {composePolicy} from '../packages/core/policy.ts'
import {upgrade} from '../packages/core/migration.ts'
import {ManualDesk} from '../apps/client/manual.ts'
import {saveDelivery,manualPrompt} from '../apps/client/delivery.ts'
import {prepareRun} from '../apps/client/workspace.ts'
import {mkdtempSync,mkdirSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {timingBatch,type TimingBatch} from '../packages/core/step-times.ts'
import {actionCatalog,TaskTools} from '../packages/runtime/task-tools.ts'
import {OperationJournal} from '../packages/runtime/operation-journal.ts'

function setup(kind:Kind,params:Record<string,unknown>={},keywords:string[]=[]) {
  const s=emptyState()
  s.deliveryOnly=true
  s.schemaVersion=2
  const platform=templates[kind].platform
  const device={id:'pc',name:'test',os:'Windows',version:'test',lastSeen:s.now,canWorkspace:true,canDeliver:true,
    profiles:['A','B'],paused:false,env:{'Ego Browser':'已就绪'},group:'',component:'test',autoUpdate:true,bots:['default'],taskProtocol:2 as const}
  s.devices.push(device)
  s.components.push({version:'test',active:true,taskProtocol:2,taskWorkspace:true,published:s.now,files:['xhs-comments.js','dy-comments.js','dy-reply.js']})
  command(s,{op:'project',project:{name:'项目',purpose:'acquisition',keywords,dyReplies:['测试'],
    accounts:device.profiles.map(profile=>({platform,account:'user'+profile,profile,deviceId:device.id}))}})
  command(s,{op:'task',task:{name:'任务',kind,projectId:s.projects[0].id,accountIds:['userA','userB'],params}})
  const task=s.tasks[0]
  return {s,task,device,run:(write=false,accountIds=['userA'])=>command(s,{op:'run',taskId:task.id,accountIds,write})}
}
test('抖音私信巡检按计划每账号只下发一次，旧版客户端等待升级',()=>{
  const {s,task,device}=setup('dy_inbox')
  const files=s.components[0].files
  files.push('dy-inbox.js','dy-notices.js')
  const start=s.now+1000
  const plan={taskId:task.id,start,repeat:'daily',accountIds:['userA','userB'],conflict:'skip'}
  assert.throws(()=>command(s,{op:'plan',plan:{...plan,write:true}},s.now),/只读/)
  command(s,{op:'plan',plan},s.now)
  tick(s,start)
  tick(s,start)
  assert.equal(s.orders.length,2)
  assert.ok(s.orders.every(o=>!o.write && !o.offline && o.planId===s.plans[0].id))
  files.pop()
  assert.equal(claim(s,device.id,start),undefined)
  assert.ok(s.orders.every(o=>o.status==='queued'))
  files.push('dy-notices.js')
  assert.ok(claim(s,device.id,start)?.attempts[0].deliveryOnly)
})
test('抖音私信巡检只允许绑定账号在线读取，空列表也需明确证据，重复回执不重复计数',async t=>{
  const {s,run,device,task}=setup('dy_inbox')
  const folder=mkdtempSync(join(tmpdir(),'beacon-inbox-'))
  t.after(()=>rmSync(folder,{recursive:true,force:true}))
  assert.equal(task.limit,1)
  assert.throws(()=>run(),/支持抖音私信巡检/)
  s.components[0].files.push('dy-inbox.js')
  assert.throws(()=>run(),/支持抖音评论回复巡检/)
  s.components[0].files.push('dy-notices.js')
  assert.throws(()=>run(true),/只读/)
  assert.throws(()=>command(s,{op:'run',taskId:task.id,offline:true,accountIds:['userA']}),/在线/)
  run(false,['userA','userB'])
  for(const empty of [false,true]) {
    const d=claim(s,device.id)!
    const attempt=d.attempts[0].id
    const binding={id:d.id,attempt,owner:crypto.randomUUID().replaceAll('-','').repeat(2)}
    report(s,device.id,{id:d.id,attempt,seq:1,step:0,status:'waiting',message:'收单'})
    const order=manualClaim(s,device.id,{...binding,agent:'DSH'})
    assert.deepEqual(Object.keys(actionCatalog(order)),['inspect_inbox','inspect_replies'])
    const send=(event:unknown,seq=1)=>reportTask(s,device.id,{...binding,event,seq}).result
    const end={type:'end',cause:'finish',message:'完成'}
    assert.throws(()=>send(end),/inspect_inbox/)
    const event={type:'inbox',account:order.account.account,empty,rows:empty?[]:[
      {name:'同名',time:'12:03',preview:'来信',unread:true,badge:'2'},
      {name:'同名',time:'昨天',preview:'预览',unread:null},
    ]}
    assert.throws(()=>send({...event,account:'other'}),/账号/)
    assert.throws(()=>send({...event,empty:!empty}),/证据/)
    const tools=new TaskTools({order,binding,signal:new AbortController().signal,local:()=>{},
      journal:new OperationJournal(folder),reserve:async()=>{throw Error('巡检不能申请写入')},
      check:async()=>taskStatus(s,device.id,binding,Date.now()),report:async body=>send(body,body.type==='replyNotices'?2:1),
      tool:async op=>({ok:true,identity:event.account,empty,rows:op==='inspect_inbox'?event.rows:empty?[]:[
        {name:'同名',preview:'请问地址',meta:'回复了你的评论 · 12-30'},
      ]}),
    })
    await assert.rejects(tools.execute('hover',{x:1,y:1}),/没有此工具/)
    assert.deepEqual(await tools.execute('inspect_inbox',{}),{ok:true,conversations:event.rows.length,unread:empty?0:1,unknownUnread:empty?0:1})
    assert.equal(send(event).stats.read,undefined)
    assert.throws(()=>send(event,2),/回执/)
    assert.throws(()=>send(end,2),/inspect_replies/)
    assert.deepEqual(await tools.execute('inspect_replies',{}),{ok:true,replyNotices:empty?0:1})
    assert.equal(send(end,3).status,'done')
    assert.deepEqual(s.orders.find(o=>o.id===d.id)?.inbox?.rows,event.rows)
  }
})
for(const kind of ['dy_comment','dy_comment_dm'] as const) test(kind+' 同项目独立账号可并行，无需配置话术',()=>{
  const {s,task,run}=setup(kind,{},['关键词'])
  delete s.projects[0].dyReplies
  if(kind==='dy_comment') assert.equal(composePolicy(s,task,true).content,'generated')
  run(true,['userA','userB'])
  const a=claim(s,'pc')!,b=claim(s,'pc')!
  assert.notEqual(a.account.account,b.account.account)
  assert.ok(orderConflicts(a,a.account,'pc'))
  assert.ok(orderConflicts(a,{...b.account,profile:a.account.profile},'pc'))
})
test('统一模板按账号顺序拆分渠道并隔离授权和额度',()=>{
  const {s,task}=setup('dy_comment',{dyChannels:'comment_dm',dmLimit:18,replyHint:'回应问题',message:'询问需求'})
  const orders=command(s,{op:'run',taskId:task.id,write:true,accountIds:['userA','userB'],dyChannels:'dm_comment'})
  assert.equal(orders.length,4)
  for(const account of ['userA','userB']) {
    const [dm,reply]=orders.filter(o=>o.account.account===account)
    assert.equal(reply.dependsOn,dm.id)
    assert.equal(reply.batchId,dm.batchId)
    assert.deepEqual([dm.task.kind,dm.task.limit,dm.task.params.perNoteLimit,dm.task.params.message],['dy_comment_dm',18,10,'询问需求'])
    assert.deepEqual([reply.task.kind,reply.task.limit,reply.task.params.perNoteLimit,reply.task.params.message],['dy_comment',10,3,'回应问题'])
    assert.deepEqual(composePolicy(s,dm.task,true).allowed,['message'])
    assert.deepEqual(composePolicy(s,reply.task,true).allowed,['comment'])
  }
  const a=claim(s,'pc')!,b=claim(s,'pc')!
  assert.notEqual(a.account.account,b.account.account)
  assert.equal(a.task.kind,'dy_comment_dm')
  assert.equal(b.task.kind,'dy_comment_dm')
  assert.equal(claim(s,'pc'),undefined)
  const predecessor=s.orders.find(o=>o.id===a.id)!
  predecessor.status='done'
  assert.equal(claim(s,'pc'),undefined)
  predecessor.dyStage!.completed=true
  const next=claim(s,'pc')!
  assert.equal(next.dependsOn,a.id)
  assert.equal(next.account.account,a.account.account)
})
test('仅留言任务不能通过下发参数追加私信',()=>{
  const {s,task}=setup('dy_comment')
  assert.throws(()=>command(s,{op:'run',taskId:task.id,write:true,accountIds:['userA'],dyChannels:'dm'}),/超出任务/)
})
test('抖音同账号双渠道在暂停、续领和临时中断后保留额度，已达标恢复只交接',()=>{
  const {s,task,device}=setup('dy_comment',{dyChannels:'comment_dm',dmLimit:2})
  task.limit=2
  const [one,two]=command(s,{op:'run',taskId:task.id,accountIds:['userA'],write:true})
  const owner='a'.repeat(64)
  const deliver=(id:string)=>{
    const d=claim(s,device.id)!
    assert.equal(d.id,id)
    const attempt=d.attempts.at(-1)!.id
    report(s,device.id,{id,attempt,seq:1,step:0,status:'waiting',message:'收单'})
    return attempt
  }
  const start=(id:string,attempt:string)=>{
    const b={id,attempt,owner}
    const o=manualClaim(s,device.id,{...b,agent:'DSH'})
    let seq=0
    const send=(event:object)=>reportTask(s,device.id,{...b,seq:++seq,event}).result
    const status=()=>taskStatus(s,device.id,b)
    const submit=(user:string,receiptId:string)=>{
      const noteId='101',commentId=user,operationId=crypto.randomUUID(),target='u'+user
      send({type:'read',key:noteId,summary:'读取作品'})
      const action=o.task.kind==='dy_comment'?'comment':'message'
      const intent={action,operationId,noteId,commentId,target,account:o.account.account,profile:o.account.profile,
        recipient:'测试',reason:'隔离流程',text:'模拟正文',keyword:'模拟',context:{noteTitle:'模拟作品',nickname:'测试',commentText:'模拟评论'}}
      taskIntent(s,device.id,{...b,intent})
      return send({type:'proof',proof:{operationId,eventId:crypto.randomUUID(),account:intent.account,target,
        result:'confirmed',text:intent.text,noteId,commentId,outgoing:true,receiptId,detail:'替身确认',at:Date.now()}})
    }
    return {send,status,submit}
  }
  let round=start(one.id,deliver(one.id))
  assert.equal(round.submit('11','701').goal.remaining,1)
  command(s,{op:'control',id:one.id,action:'pause'})
  assert.equal(round.status().control,'pause')
  assert.equal(round.send({type:'end',cause:'finish',message:'暂停先到'}).status,'paused')
  assert.equal(claim(s,device.id),undefined)
  command(s,{op:'control',id:one.id,action:'resume'})
  round=start(one.id,round.status().nextAttempt!)
  assert.equal(round.status().channel?.available,1)
  const retry=round.send({type:'end',cause:'temporary',message:'网络中断'})
  assert.equal(retry.status,'recovering')
  round=start(one.id,retry.nextAttempt!)
  assert.equal(round.status().recoveries,1)
  assert.equal(round.submit('12','702').goal.remaining,0)
  const paused=round.send({type:'end',cause:'pause',message:'交接前暂停'})
  assert.equal(paused.status,'paused')
  assert.equal(claim(s,device.id),undefined)
  command(s,{op:'control',id:one.id,action:'resume'})
  round=start(one.id,round.status().nextAttempt!)
  assert.deepEqual(round.status().allowed,[])
  assert.equal(round.send({type:'end',cause:'finish',message:'交接'}).status,'done')
  round=start(two.id,deliver(two.id))
  assert.equal(round.status().channel?.available,2)
  assert.equal(round.submit('11','703').goal.remaining,1)
  const more=round.send({type:'end',cause:'finish',message:'待接续'})
  assert.equal(more.status,'waiting')
  round=start(two.id,more.nextAttempt!)
  assert.equal(round.submit('12','704').goal.remaining,0)
  assert.equal(round.send({type:'end',cause:'finish',message:'结束'}).status,'done')
  assert.equal(s.contacts.length,4)
})
const direct={criteria:'行业相关',message:'相互关注',target:'someone',strictKeywords:true}
test('同设备四个 DSH 原会话遇目录整体探测失败均暂停写入，单个账号缺失和人工停止独立处理',()=>{
  const {s,device,run,task}=setup('dy_mutual',direct)
  const profiles=['A','B','C','D']
  for(const profile of profiles.slice(2)) {
    s.projects[0].accounts.push({...s.projects[0].accounts[0],account:'user'+profile,profile})
  }
  device.profiles=profiles
  task.accountIds=profiles.map(p=>'user'+p)
  run(true,task.accountIds)
  const rounds=profiles.map((_,i)=>{
    const d=claim(s,'pc')!
    const attempt=d.attempts.at(-1)!.id
    report(s,'pc',{id:d.id,attempt,seq:1,step:0,status:'waiting',message:'收单'})
    const ref={id:d.id,attempt,owner:String(i+1).repeat(64)}
    manualClaim(s,'pc',{...ref,agent:'DSH'})
    return {...ref,profile:d.account.profile,status:()=>taskStatus(s,'pc',ref)}
  })
  assert.equal(new Set(rounds.map(r=>r.profile)).size,4)
  device.profiles=[]
  assert.ok(rounds.every(r=>r.status().control==='stop')) // 旧版无探测诊断时可复现
  for(const failure of ['timeout','invalid','empty','unavailable'] as const) {
    s.devices[0].profileProbe=failure
    for(const r of rounds) {
      const status=r.status()
      assert.equal(status.control,'pause')
      assert.equal(status.controlReason,'profileProbeUnavailable')
      assert.deepEqual(status.allowed,[])
      assert.equal(status.progress?.newTargets,0)
    }
  }
  command(s,{op:'control',id:rounds[0].id,action:'stop'})
  assert.equal(rounds[0].status().controlReason,undefined)
  assert.equal(rounds[0].status().control,'stop')
  s.devices[0].profileProbe='ok'
  device.profiles=profiles.filter(p=>p!==rounds[1].profile)
  assert.equal(rounds[1].status().controlReason,'profileMissing')
  assert.ok(rounds.slice(2).every(r=>r.status().allowed.includes('follow')))
  assert.ok(s.orders.every(o=>o.attempts.length===1))
})
for(const kind of ['dy_mutual','xhs_mutual'] as const)for(const agent of ['DSH','Hermes'] as const)
 for(const mode of ['temporary','brief','timeout','missing','user','pause','persistent','legacy','binding'])
  test(kind+' '+agent+' 客户端续领、探测与停止边界 '+mode,async t=>{
    const {s,run}=setup(kind,direct)
    run(true)
    const d=claim(s,'pc')!,attempt=d.attempts.at(-1)!.id
    report(s,'pc',{id:d.id,attempt,seq:1,step:0,status:'waiting',message:'收单'})
    const folder=realpathSync.native(mkdtempSync(join(tmpdir(),'beacon-session-')))
    t.after(()=>rmSync(folder,{recursive:true,force:true}))
    const cwd=join(folder,d.workDir!)
    mkdirSync(cwd,{recursive:true})
    const w=prepareRun({cwd,orderId:d.id,taskId:d.task.id},attempt)
    const item=saveDelivery(d,w,cwd,'2.0.27-wintest')
    assert.match(manualPrompt(item,undefined,true),/Hermes/)
    let dropped=false
    const times:TimingBatch[]=[]
    const device=s.devices[0]
    const desk=new ManualDesk({folder,version:'2.0.27-wintest',config:{},state:{inbox:[item],outbox:[]},publishedProfiles:device,
      save(){},log(){},request:async(path:string,input:any)=>{
        if(path==='device/task/claim'){
          const response=manualClaim(s,'pc',input)
          if(input.attempt!==attempt&&!dropped){dropped=true;throw Error('响应丢失')}
          return structuredClone(response)
        }
        if(path==='device/task/report')return reportTask(s,'pc',input).result
        if(path==='device/task/status')return taskStatus(s,'pc',input)
        if(path==='device/task/times'){times.push(timingBatch.parse(input));return {}}
        throw Error('未安排的调用 '+path)
      }} as any)
    desk.recover()
    const ref={orderId:d.id,attemptId:attempt}
    const context={agent,session:'one',cwd}
    const entered=Date.now()
    await desk.call('beacon_task_claim',ref,{...context,clock:{entered,model:{start:entered-400,end:entered-50}}})
    await assert.rejects(desk.call('beacon_task_record',{...ref,event:{type:'incident',kind:'platform',origin:'ego',message:'连续回退'}},context),/不能推断/)
    const before=device.profiles
    const restore=()=>{device.profiles=before;device.profileProbe='ok'}
    let waits=0
    desk.profileDelay=async()=>{
      waits++
      if(waits===1 && mode==='brief' || waits===4 && mode==='timeout') restore()
      if(waits===4 && mode==='persistent') device.profileProbe='ok'
      if(waits>4) throw Error('无界重试')
    }
    if(mode!=='temporary'){
      device.profiles=mode==='missing'?['B']:[]
      device.profileProbe=mode==='legacy'?undefined:mode==='missing'?'ok':'timeout'
      if(mode==='binding') s.projects[0].accounts[0].profile='B'
      if(mode==='pause') command(s,{op:'control',id:d.id,action:'pause'})
    }
    const ack=await (mode==='temporary'?desk.call('beacon_task_interrupt',{...ref,cause:'temporary',message:'连接超时'},context):
      mode==='user'?desk.call('beacon_task_record',{...ref,event:{type:'incident',kind:'user',message:'用户停止'}},context):
      desk.call(mode==='timeout'?'beacon_task_ego':'beacon_task_status',{...ref,op:'follow'},context)) as any
    assert.equal(s.orders[0].deadline,d.deadline)
    assert.equal(s.operations?.length||0,0)
    if(mode!=='temporary' && mode!=='timeout') {
      assert.equal(s.orders[0].attempts.length,1)
      assert.equal(waits,mode==='brief'?1:mode==='persistent'?4:0)
      assert.equal(ack.stopped,mode!=='brief')
      if(mode==='brief') assert.ok(ack.allowed.includes('follow'))
      else assert.deepEqual(ack.allowed,[])
      if(mode==='missing'||mode==='binding') {
        assert.equal(ack.interruption,mode==='missing'?'profileMissing':'bindingChanged')
        assert.ok(s.orders[0].hold)
      }
      if(mode==='pause') assert.equal(ack.control,'pause')
      if(mode==='user') assert.equal(ack.status,'stopped')
      if(mode==='legacy') assert.equal(ack.control,'stop')
      if(mode==='persistent') assert.equal(ack.status,'recovering')
      await desk.timings.flush()
      return
    }
    if(mode==='timeout') {
      assert.equal(ack.actionSkipped,true)
      assert.equal(ack.interruption,'profileProbeUnavailable')
      assert.equal(waits,4)
    }
    assert.ok(dropped && ack.continued && !ack.stopped)
    assert.notEqual(ack.attemptId,attempt)
    assert.equal(ack.orderId,d.id)
    assert.equal(ack.recoveries,1)
    assert.equal(s.orders[0].attempts.length,2)
    assert.equal(ack.goal.remaining,10)
    await desk.timings.flush()
    const steps=times.flatMap(t=>t.steps).filter(t=>t.reason==='model')
    assert.equal(steps.length,1)
    assert.equal(steps[0].method,agent==='Hermes'?'hermes.request':'dsh.stream')
    assert.equal(steps[0].end-steps[0].start,350)
    assert.ok(times.every(t=>t.attempt===attempt))
  })
for(const kind of ['xhs_mutual','dy_mutual'] as const)for(const agent of ['DSH','Hermes'] as const)
  test(kind+' '+agent+' 原会话临时中断自动续领，幂等且不能换执行器或重置额度',()=>{
    const {s,device,run}=setup(kind,direct)
    run(true)
    const d=claim(s,device.id)!
    const owner='c'.repeat(64),b={id:d.id,attempt:d.attempts.at(-1)!.id,owner}
    report(s,device.id,{id:b.id,attempt:b.attempt,seq:1,step:0,status:'waiting',message:'收单'})
    const o=manualClaim(s,device.id,{...b,agent})
    const deadline=o.deadline
    for(let n=0;n<=3;n++){
      const event={...b,seq:1,event:{type:'end',cause:'temporary',message:'技术异常'}}
      const result=reportTask(s,device.id,event).result
      assert.equal(result.status,n<3?'recovering':'waiting')
      assert.equal(result.nextAttempt,reportTask(s,device.id,event).result.nextAttempt)
      if(n===3)break
      b.attempt=result.nextAttempt!
      assert.throws(()=>manualClaim(s,device.id,{...b,agent:agent==='DSH'?'Hermes':'DSH'}))
      assert.throws(()=>manualClaim(s,device.id,{...b,owner:'d'.repeat(64),agent}))
      assert.throws(()=>manualClaim(s,device.id,{...b,agent},deadline+1))
      for(let retry=0;retry<2;retry++){
        const next=manualClaim(s,device.id,{...b,agent})
        assert.equal(next.attempts.length,n+2)
        assert.equal(next.recoveries,n+1)
        assert.equal(next.deadline,deadline)
        assert.equal(next.attempts.at(-1)!.manual!.agent,agent)
        assert.equal(taskStatus(s,device.id,b).goal.remaining,10)
      }
    }
  })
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
