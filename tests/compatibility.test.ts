import {test} from 'node:test'
import assert from 'node:assert/strict'
import {recordProfileSample,reportTask,taskIntent,taskStatus} from '../packages/core/task-protocol.ts'
import {Agent,defaults,readProfiles} from '../apps/client/agent.ts'
import {ActionFailure,renderScreeningScript} from '../packages/runtime/ego.ts'
import {claim,command,forDevice,report,manualClaim,tick} from '../packages/core/domain.ts'
import {emptyState,isSocialTask,requiresWrite,templates,orderConflicts,type Kind,type Task} from '../packages/core/model.ts'
import {composePolicy} from '../packages/core/policy.ts'
import {upgrade} from '../packages/core/migration.ts'
import {ManualDesk} from '../apps/client/manual.ts'
import {saveDelivery,manualPrompt} from '../apps/client/delivery.ts'
import {prepareRun} from '../apps/client/workspace.ts'
import {existsSync,mkdtempSync,mkdirSync,realpathSync,rmSync,readFileSync,writeFileSync} from 'node:fs'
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
  return {s,task,device,run:(write=requiresWrite(kind),accountIds=['userA'])=>command(s,{op:'run',taskId:task.id,accountIds,write})}
}
test('日指标只留中台，派单和补发均剥离管理字段，领取仍按协议二签发单渠道规范',()=>{
  const {s,task,device}=setup('dy_comment',{dyChannels:'comment_dm',dmLimit:8})
  const version='2.0.49-wintest'
  Object.assign(device,{windowsTest:true,version,component:version})
  Object.assign(s.components[0],{windowsTest:true,version})
  const daily={enabled:true,schedule:'daily',accountTargets:[
    {account:'userA',channel:'dm',target:12},{account:'userB',channel:'dm',target:99}]}
  command(s,{op:'setTaskDaily',taskId:task.id,daily})
  const [o]=command(s,{op:'runLimited',taskId:task.id,write:true,accountIds:['userA'],channel:'dm',limit:4,
    dailyGoalId:s.dailyGoals![0].id,dailyGoalRevision:1,taskVersion:task.version})
  assert.ok(o.dailyGoalId)
  assert.equal(o.task.limit,4)
  for(const key of ['daily','archived','archivedAt','canonicalTaskId']) assert.ok(!(key in o.task))
  const received=claim(s,device.id)!
  const attempt=received.attempts[0].id
  report(s,device.id,{id:o.id,attempt,seq:1,step:0,status:'waiting',message:'收单'})
  const claimed=manualClaim(s,device.id,{id:o.id,attempt,agent:'DSH',owner:'b'.repeat(64)})
  assert.deepEqual(claimed.policy,composePolicy(s,o.task,true,o.id))
  for(const order of [received,claimed,forDevice(s,o,device)!]) {
    assert.equal(order.component,version)
    assert.equal(order.protocol,2)
    assert.deepEqual(order.task.accountIds,['userA'])
    assert.doesNotMatch(JSON.stringify(order),/accountTargets|dailyGoalId|dailyLimited|dailyKind|dailyHistory|dailyChannel|businessDay|canonicalTaskId|userB/)
  }
})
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
    assert.deepEqual(Object.keys(actionCatalog(order)),['check','inspect_inbox','inspect_replies'])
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
    assert.deepEqual(await tools.execute('check',{}),{ok:true,identity:event.account})
    assert.equal(taskStatus(s,device.id,binding).seq,0)
    assert.deepEqual(await tools.execute('inspect_inbox',{}),{ok:true,conversations:event.rows.length,unread:empty?0:1,unknownUnread:empty?0:1})
    assert.equal(send(event).stats.read,undefined)
    assert.throws(()=>send(event,2),/回执/)
    assert.throws(()=>send(end,2),/inspect_replies/)
    assert.deepEqual(await tools.execute('inspect_replies',{}),{ok:true,replyNotices:empty?0:1})
    await tools.execute('check',{})
    for(const op of ['inspect_inbox','inspect_replies'])await assert.rejects(tools.execute(op,{}))
    assert.equal(taskStatus(s,device.id,binding).seq,2)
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
  const sample={profiles:device.profiles,profileProbe:'ok' as const,profileSample:crypto.randomUUID()}
  recordProfileSample(s,device,sample)
  Object.assign(device,sample)
  device.lastSeen=Date.now()-46000
  assert.equal(round.send({type:'end',cause:'finish',message:'交接'}).status,'done')
  assert.ok(s.devices[0].lastTaskAt!>device.lastSeen)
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
function fourAccounts(kind:'dy_mutual'|'xhs_mutual'){
  const f=setup(kind,direct)
  const {s,task,device}=f
  const profiles=['A','B','C','D']
  for(const profile of profiles.slice(2))
    s.projects[0].accounts.push({...s.projects[0].accounts[0],account:'user'+profile,profile})
  device.profiles=profiles
  task.accountIds=profiles.map(p=>'user'+p)
  return {...f,profiles,accounts:task.accountIds}
}
for(const kind of ['dy_mutual','xhs_mutual'] as const) {
  for(const agent of ['DSH','Hermes'])test(kind+' '+agent+' 领取按实际设备版本跳过，首信按用户关联，普通候选不留记录',async t=>{
    const {s,device,run}=setup(kind,direct)
    const version='2.0.47-wintest'
    s.components[0].windowsTest=s.devices[0].windowsTest=true
    s.components[0].version=device.version=device.component=version
    run(true)
    const folder=realpathSync.native(mkdtempSync(join(tmpdir(),'beacon-skip-')))
    t.after(()=>rmSync(folder,{recursive:true,force:true}))
    const d=claim(s,device.id)!,attempt=d.attempts.at(-1)!.id
    report(s,device.id,{id:d.id,attempt,seq:1,step:0,status:'waiting',message:'收单'})
    const cwd=join(folder,d.workDir!)
    mkdirSync(cwd,{recursive:true})
    const item=saveDelivery(d,prepareRun({cwd,orderId:d.id,taskId:d.task.id},attempt),cwd,version)
    const desk=new ManualDesk({folder,version,config:{},state:{inbox:[item],outbox:[]},save(){},log(){},ensure:async()=>'',
      request:async(path:string,input:any)=>{
        if(path==='device/task/claim')return structuredClone(manualClaim(s,device.id,input))
        if(path==='device/task/report')return reportTask(s,device.id,input).result
        if(path==='device/task/status')return taskStatus(s,device.id,input)
        if(path==='device/task/intent')return taskIntent(s,device.id,input)
        if(path==='device/task/times'||path==='device/task/incidents')return {}
        throw Error('意外请求 '+path)
      }} as any)
    const target='someone'
    desk.makeTool=async o=>async(op,args={})=>{
      const step=args.step||op
      if(step==='check')return {ok:true,self_user_id:o.account.account,identity:o.account.account}
      if(step==='open_home')return {ok:true,target,label:'p2',relation:'unfollowed',nickname:'测试'}
      if(step==='follow_home'||step==='follow')return {ok:true,target,after:'followed'}
      throw Error('意外动作 '+String(step))
    }
    desk.recover()
    const invoke=(name:string,data={})=>desk.call('beacon_task_'+name,{orderId:d.id,attemptId:attempt,...data},{session:'isolate',agent,cwd}) as Promise<any>
    await invoke('claim')
    assert.equal(s.orders[0].attempts.at(-1)?.executorVersion,version)
    await invoke('ego',{op:'check'})
    const skip=(fields:object)=>invoke('record',{event:{type:'skip',reason:'当前目标无可用入口',...fields}})
    assert.equal((await skip({target:'ordinary'})).result.recorded,false)
    assert.equal(s.operations?.length||0,0)
    await invoke('ego',{op:'open_home',args:{target,source:'指定名单'}})
    const follow=await invoke('ego',{op:'follow',args:{target,reason:'行业相关'}})
    assert.equal(follow.stats.followed,1)
    await assert.rejects(()=>skip({target,followId:crypto.randomUUID()}),/不符/)
    assert.equal((await skip(agent==='DSH'?{target}:{followId:target})).result.recorded,true)
    assert.equal((await skip({target})).result.recorded,false)
    assert.equal(s.operations!.length,2)
    assert.equal(s.operations![1].linked,s.operations![0].id)
    assert.equal(s.orders[0].stats.skippedMessages,1)
  })
  for(const auto of [false,true])for(const conflict of ['queue','skip'])test(kind+' 计划缺项不禁用、不误判资源冲突、不追补过期单 '+conflict+' 自动匹配 '+auto,()=>{
    const {s,profiles,accounts,task,device}=fourAccounts(kind)
    // 保证次日过期 31 分钟时尚未跨到第三个排期日。
    s.now=device.lastSeen=Date.parse('2026-12-28T10:00:00+08:00')
    if(auto){
      s.components[0].windowsTest=true
      s.devices[0].windowsTest=true
      for(const account of s.projects[0].accounts)delete account.deviceId
    }
    const start=s.now+1000
    command(s,{op:'plan',plan:{taskId:task.id,start,repeat:'daily',accountIds:accounts,minutes:30,conflict,write:true}},s.now)
    device.profiles=['D']
    tick(s,start)
    assert.equal(s.orders.length,4)
    assert.equal(claim(s,'pc',start)?.account.profile,'D')
    assert.equal(claim(s,'pc',start),undefined)
    assert.equal(s.orders.filter(o=>o.status==='queued').length,3)
    device.profiles=profiles
    assert.ok(claim(s,'pc',start+5000))
    tick(s,start+5000)
    assert.equal(s.orders.length,4)
    assert.ok(s.plans[0].enabled && !s.plans[0].migrationHold)
    tick(s,start+86400000+31*60000)
    assert.equal(s.orders.length,4)
    device.profiles=['A','B','C']
    tick(s,start+2*86400000)
    assert.equal(s.orders.length,8)
    assert.ok(s.plans[0].enabled && !s.plans[0].migrationHold)
    s.plans[0].enabled=false
    tick(s,start+3*86400000)
    assert.equal(s.orders.length,8)
  })
  test(kind+' 原会话恢复期间保留同账号资源，恢复窗过后释放',()=>{
    const {s,run,device}=setup(kind,direct)
    run(true)
    const o=claim(s,'pc')!,attempt=o.attempts[0].id,b={id:o.id,attempt,owner:'c'.repeat(64)}
    report(s,'pc',{id:o.id,attempt,seq:1,step:0,status:'waiting',message:'收单'})
    manualClaim(s,'pc',{...b,agent:'DSH'})
    const ack=reportTask(s,'pc',{...b,seq:1,event:{type:'end',cause:'temporary',message:'技术中断'}}).result
    assert.ok(ack.nextAttempt)
    run(true)
    assert.equal(claim(s,'pc'),undefined)
    const later=Date.now()+91000
    device.lastSeen=later
    assert.ok(claim(s,'pc',later))
    assert.throws(()=>manualClaim(s,'pc',{...b,attempt:ack.nextAttempt,agent:'DSH',automatic:true},later))
  })
  for(const mode of ['directory','heartbeat','protocol','lostEnd','lostEndTwice','lostClaim','lostReply','lostDrain','lostStatus','lostGateway','race','reconnect','executor','executorOnce','executorDirectory','executorFinal','identityPending'])
    test(kind+' 四单同机 DSH/Hermes 安全接续 '+mode,async t=>{
      const {s,profiles,accounts,run}=fourAccounts(kind)
      run(true,accounts)
      const device=s.devices[0]
      const folder=realpathSync.native(mkdtempSync(join(tmpdir(),'beacon-four-')))
      t.after(()=>rmSync(folder,{recursive:true,force:true}))
      const inbox=profiles.map(()=>{
        const d=claim(s,'pc')!,attempt=d.attempts.at(-1)!.id
        report(s,'pc',{id:d.id,attempt,seq:1,step:0,status:'waiting',message:'收单'})
        const cwd=join(folder,d.workDir!)
        mkdirSync(cwd,{recursive:true})
        return saveDelivery(d,prepareRun({cwd,orderId:d.id,taskId:d.task.id},attempt),cwd,'2.0.34-wintest')
      })
      const lost=new Map<string,number>()
      if(mode==='lostGateway') t.mock.method(globalThis,'fetch',async()=>{
        const status=[502,503,504,502][lost.size-1]
        return new Response(status===502?'<html>502</html>':status===503?'{"error":"服务暂不可用"}':'',{status})
      })
      let releaseUpload:(()=>void)|undefined
      let blockUpload:Promise<void>|undefined
      const outbox:any[]=[]
      const desk=new ManualDesk({folder,version:'2.0.34-wintest',config:{},state:{inbox,outbox},
        save(){},log(){},ensure:async()=>'',request:async(path:string,input:any)=>{
          if(path==='device/task/claim'){
            if(mode==='race' && input.automatic && !lost.has(input.attempt)){
              lost.set(input.attempt,1)
              device.lastSeen=Date.now()-46000
              try{return manualClaim(s,'pc',input)}finally{device.lastSeen=Date.now()}
            }
            const value=structuredClone(manualClaim(s,'pc',input))
            if(mode==='lostClaim' && input.automatic)throw Error('领取回包丢失')
            return value
          }
          if(path==='device/task/report'){
            if(blockUpload)await blockUpload
            const r=reportTask(s,'pc',input).result
            if((mode.startsWith('lostEnd') || mode==='lostDrain') && input.event.type==='end' && (lost.get(input.attempt)||0)<(mode==='lostEnd'?1:2)){
              lost.set(input.attempt,(lost.get(input.attempt)||0)+1)
              throw Error('模拟响应丢失')
            }
            return r
          }
          if(path==='device/task/status'){
            const r=taskStatus(s,'pc',input)
            if(['lostStatus','lostGateway'].includes(mode) && r.status==='recovering' && !lost.has(input.attempt)){
              lost.set(input.attempt,1)
              if(mode==='lostGateway')return Agent.prototype.request.call({config:{url:'https://test.invalid'}} as Agent,path,input)
              throw Error('ECONNRESET')
            }
            return r
          }
          if(path==='device/task/times'||path==='device/task/incidents')return {}
          throw Error('不允许的请求 '+path)
        }} as any)
      let calls=0
      desk.makeTool=async(o)=>{
        let tries=0
        return async(op:string)=>{
          calls++
          assert.ok(['mutual_user','check'].includes(op))
          if(mode==='identityPending'){
            if(++tries===1)throw new ActionFailure('identityUncertain')
            if(tries===2)throw new ActionFailure('technicalTimeout')
            return {ok:true,self_user_id:o.account.account,identity:o.account.account}
          }
          if(mode==='executorOnce' && tries++ || mode==='executorFinal' && ++tries!==2)
            return {ok:true,self_user_id:o.account.account,identity:o.account.account}
          if(mode==='executorDirectory' && calls===8)update([])
          throw new ActionFailure(mode==='executorOnce'?'technicalTimeout':'executorError')
        }
      }
      desk.recover()
      const refs=inbox.map((item,i)=>({ctx:{agent:i%2?'Hermes':'DSH',session:'s'+i,cwd:item.projectDir},
        ref:{orderId:item.workspace.orderId,attemptId:item.workspace.attemptId},profile:item.profile}))
      const all=(name:string,args={})=>Promise.all(refs.map(({ctx,ref})=>desk.call('beacon_task_'+name,{...ref,...args},ctx))) as Promise<any[]>
      await all('claim')
      const status=()=>all('status')
      const update=(items:unknown)=>{
        const sample={...readProfiles(items),profileSample:crypto.randomUUID()}
        recordProfileSample(s,device,sample)
        Object.assign(device,sample)
      }
      if(mode==='directory')update(['D'])
      if(mode==='heartbeat')device.lastSeen=Date.now()-46000
      if(mode==='protocol')device.taskProtocol=undefined
      let waits=0
      desk.profileDelay=async()=>{
        waits++
        if(waits>32)throw Error('无界等待')
        if(mode==='directory' && waits===3)update(profiles)
        if(mode==='executorDirectory' && waits===2)update(profiles)
        if(waits===13){update(profiles);device.lastSeen=Date.now();device.taskProtocol=2}
      }
      const interrupt=()=>all('interrupt',{cause:'temporary',message:'关注前网络异常，未点击，申请临时恢复'})
      if(mode==='identityPending'){
        for(const {ctx,ref} of refs)
          await assert.rejects(desk.call('beacon_task_ego',{...ref,op:'check',args:{}},ctx),/identityUncertain/)
        assert.ok((await interrupt()).every(a=>a.identityReview && !a.allowed.length && !a.stopped))
        device.lastSeen=Date.now()-46000
        const frozen=await status()
        assert.ok(frozen.every(a=>a.identityReview && !a.allowed.length && !a.stopped && !a.continued))
        device.lastSeen=Date.now()
        const verified=await all('ego',{op:'check',args:{final:true}})
        assert.ok(verified.every(a=>!a.identityReview && a.allowed.includes('follow') && !a.stopped))
        assert.ok(s.orders.every(o=>o.attempts.length===1 && !o.hold && !o.attempts[0].identityReview))
        assert.equal(calls,12)
        return
      }
      if(mode==='reconnect'){
        const fresh=new ManualDesk((desk as any).agent)
        fresh.recover()
        for(const {ref,ctx} of refs){
          const res:any=await fresh.call('beacon_task_status',ref,ctx)
          assert.ok(res.reconnectRequired && !res.allowed.length)
          await fresh.call('beacon_task_claim',ref,ctx)
        }
        assert.ok(s.orders.every(o=>o.attempts.length===1))
        return
      }
      if(mode==='lostEndTwice'||mode==='lostDrain'){
        const results=await Promise.allSettled(refs.map(({ctx,ref})=>desk.call('beacon_task_interrupt',{...ref,cause:'temporary',message:'网络中断'},ctx)))
        assert.ok(results.every(r=>r.status==='rejected'))
        assert.equal(outbox.length,4)
        if(mode==='lostEndTwice'){
          blockUpload=new Promise<void>(resolve=>{releaseUpload=resolve})
          const flushing=desk.flush()
          try {
            const uploading=await status()
            assert.ok(uploading.every(r=>r.uploading && r.queued && !r.allowed.length && r.paused && r.recovering && r.control==='pause' && !r.stopped))
            await assert.rejects(desk.call('beacon_task_status',refs[0].ref,{...refs[0].ctx,session:'other'}))
            await assert.rejects(desk.call('beacon_task_ego',{...refs[0].ref,op:'check',args:{}},refs[0].ctx),/尚未返回/)
          } finally {
            releaseUpload?.()
            await flushing
          }
          assert.equal(outbox.length,0)
          desk.sync([],[])
          assert.ok(inbox.every(i=>i.nextAttempt))
        }
        assert.ok(s.orders.every(o=>o.status==='recovering' && o.attempts.length===1))
        await assert.rejects(desk.call('beacon_task_status',refs[0].ref,{...refs[0].ctx,session:'other'}))
      }
      if(mode==='lostClaim'){
        const failures=await Promise.allSettled(refs.map(({ctx,ref})=>desk.call('beacon_task_interrupt',{...ref,cause:'temporary',message:'网络中断'},ctx)))
        assert.ok(failures.every(f=>f.status==='rejected'))
        desk.sync([],[])
        for(const cause of ['heartbeat','profile','protocol']){
          waits=0
          if(cause==='profile')update([])
          if(cause==='heartbeat')device.lastSeen=Date.now()-46000
          if(cause==='protocol')device.taskProtocol=undefined
          const paused=await status()
          assert.ok(paused.every(r=>r.successorWait && !r.allowed.length && r.control==='pause' && r.paused && !r.stopped && !r.continued))
          update(profiles)
          device.lastSeen=Date.now()
          device.taskProtocol=2
        }
      }
      if(mode==='lostReply')await interrupt()
      if(mode==='executorFinal')await all('ego',{op:'check',args:{}})
      const results=await (mode.startsWith('executor')?all('ego',{op:'check',args:{final:mode==='executorFinal'}}):
        ['lostEnd','protocol','lostStatus','lostGateway','race'].includes(mode)?interrupt():status())
      if(mode==='lostGateway')assert.equal(lost.size,4)
      assert.equal(results.length,4)
      assert.ok(results.every(r=>!r.stopped && r.status==='running' && r.allowed.includes('follow')))
      assert.ok(s.orders.every(o=>!o.hold && o.attempts.length===(['directory','executorOnce','executorFinal'].includes(mode)?1:2)))
      assert.equal(calls,mode==='executorFinal'?12:mode.startsWith('executor')?8:0)
      assert.equal(s.operations?.length||0,0)
      if(mode.startsWith('lost')){
        const again=await status()
        assert.ok(again.every((a,i)=>a.continued && results[i].continued && a.attemptId===results[i].attemptId && !a.stopped))
        assert.ok(s.orders.every(o=>o.attempts.length===2 && o.recoveries===1))
        const {ref,ctx}=refs[0]
        await assert.rejects(desk.call('beacon_task_status',ref,{...ctx,session:'other'}))
        await desk.call('beacon_task_progress',{...ref,attemptId:again[0].attemptId,message:'已开始核对'},ctx)
        assert.ok(!(await status())[0].continued)
      }
      await desk.timings.flush()
    })
}
test('坏回执保留原件和防重锁，独立回执正常对账，失去归属时禁止新写入',t=>{
  const folder=mkdtempSync(join(tmpdir(),'beacon-bad-row-'))
  t.after(()=>rmSync(folder,{recursive:true,force:true}))
  const journal=new OperationJournal(folder)
  const {s,run,accounts}=fourAccounts('dy_mutual')
  run(true,accounts)
  const [a,b,c]=[1,2,3].map(()=>{
    const o=claim(s,'pc')!,binding={id:o.id,attempt:o.attempts[0].id,owner:'e'.repeat(64)}
    const intent={operationId:crypto.randomUUID(),target:'target',action:'follow' as const,reason:'隔离测试',
      account:o.account.account,profile:o.account.profile}
    return {o,intent,binding}
  })
  journal.begin(a.o,a.binding,a.intent)
  journal.begin(b.o,b.binding,b.intent)
  const path=join(folder,'receipts','operations',a.intent.operationId+'.json')
  writeFileSync(path,'{')
  assert.deepEqual(journal.pending().map(r=>r.intent.operationId),[b.intent.operationId])
  journal.acknowledge(b.intent.operationId,'absent')
  assert.equal(journal.pending().length,0)
  assert.equal(journal.protection(a.o,'target').follow,'protected')
  assert.throws(()=>journal.begin(a.o,a.binding,{...a.intent,target:'other',operationId:crypto.randomUUID()}),/回执/)
  const index=join(folder,'receipts','operations','owners',a.intent.operationId+'.json')
  const owner=JSON.parse(readFileSync(index,'utf8'))
  assert.deepEqual(owner,{operationId:a.intent.operationId,orderId:a.o.id,profile:a.intent.profile,account:a.intent.account})
  const restarted=new OperationJournal(folder)
  assert.ok(restarted.blocked(c.o.id,c.intent.profile,a.intent.account))
  assert.ok(restarted.blocked(c.o.id,a.intent.profile,c.intent.account))
  assert.ok(restarted.blocked(a.o.id,c.intent.profile,c.intent.account))
  restarted.begin(c.o,c.binding,c.intent)
  const cIndex=join(folder,'receipts','operations','owners',c.intent.operationId+'.json')
  const original=readFileSync(cIndex,'utf8')
  writeFileSync(cIndex,JSON.stringify({...JSON.parse(original),account:'other'}))
  const global=()=>assert.ok(new OperationJournal(folder).blocked(b.o.id,b.intent.profile,b.intent.account))
  global()
  rmSync(cIndex)
  assert.equal(new OperationJournal(folder).pending().length,1)
  assert.equal(readFileSync(cIndex,'utf8'),original)
  for(const bad of ['{',JSON.stringify({...owner,extra:true}),original]) {
    writeFileSync(index,bad)
    global()
  }
  rmSync(index)
  global()
  assert.ok(journal.protection(a.o,'target').follow)
  assert.equal(readFileSync(path,'utf8'),'{')
})
test('小红书只读身份探针明确的 CDP 超时可重查，普通异常不误判为网络故障',async()=>{
  const {previewMutual}=await import(new URL('../components/ego/xhs-actions.js',import.meta.url).href)
  const cfg={op:'check',date:new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'}).format()}
  const {checkTransportFailure}=await import(new URL('../components/ego/platform-evidence.js',import.meta.url).href)
  assert.ok(checkTransportFailure(Error('page.goto: Timeout 45000ms exceeded')))
  for(const reason of ['CONNECTION_RESET','CONNECTION_TIMED_OUT','CONNECTION_CLOSED','CONNECTION_REFUSED','CONNECTION_ABORTED','ADDRESS_UNREACHABLE'])
    assert.ok(checkTransportFailure(Error('net::ERR_'+reason)))
  for(const code of ['accountMismatch','spaceUnavailable','siteChanged','EXECUTOR_ERROR'])
    assert.ok(!checkTransportFailure(Error(code)))
  const probe=(message:string)=>previewMutual({url:async()=>'https://www.xiaohongshu.com/',title:async()=>'',evaluate:async()=>{throw Error(message)}},cfg,
    {stopped:async()=>false,human:{profiles:{browse:{}}}})
  assert.equal((await probe('CDP request timed out')).code,'technicalTimeout')
  assert.equal((await probe('unknown structure')).code,'EXECUTOR_ERROR')
})
for(const op of ['check','mutual_user'])test(op+' 允许无关的无名用户空间，原编号接管和不明目录仍拦截',async t=>{
  const {mutualSpace}=await import(new URL('../components/ego/step-clock.js',import.meta.url).href)
  const cfg={op,step:'check',accountId:'a',spaceName:'Beacon abc',profileId:'p'}
  const users=[0,2].map(id=>({id,name:'',ownership:'user',createdBy:'user'}))
  const owned={id:3,name:cfg.spaceName,ownership:'agent',profileId:'p'}
  let rows:unknown[]=users
  const opens:(string|number)[]=[]
  const api={list:async()=>rows,open:async(ref:string|number)=>{opens.push(ref);return {spaceId:3}}}
  const run=(spaceId?:number)=>mutualSpace(api,{...cfg,spaceId},{},async()=>{})
  await run()
  rows=[...users,owned]
  await run(3)
  await assert.rejects(run(2),/spaceUnavailable/)
  await assert.rejects(run(),/spaceUnverified/)
  for(const bad of [{ownership:'agent'},{createdBy:'unknown'},{id:undefined},{id:-1},{name:undefined}]){
    rows=[{...users[0],...bad}]
    await assert.rejects(run(),/spaceUnverified/)
  }
  assert.deepEqual(opens,[cfg.spaceName,3])
})
for(const op of ['check','mutual_user'])test(op+' 只重查空间目录，丢首次回包依绑定恢复，禁止按同名接管',async t=>{
  const folder=mkdtempSync(join(tmpdir(),'beacon-space-'))
  t.after(()=>rmSync(folder,{recursive:true,force:true}))
  const {mutualSpace}=await import(new URL('../components/ego/step-clock.js',import.meta.url).href)
  const cfg={op,step:'check',accountId:'a',spaceName:'session',profileId:'p',mutualBindingFile:join(folder,'binding.json')}
  const entry={id:'original',name:'session',profileId:'p',ownership:'agent'}
  let list:any[]=[],reads=0
  const opens:string[]=[]
  const api={list:async()=>{reads++;return list},open:async(name:string)=>{opens.push(name);return {spaceId:'original'}}}
  await mutualSpace(api,cfg)
  const noWait=async()=>{}
  await mutualSpace(api,cfg,{},async()=>{list=[entry]})
  const live={...cfg,spaceId:entry.id}
  list=[]
  await mutualSpace(api,live,{},async()=>{list=[entry]})
  for(const bad of [{id:'other'},{profileId:'wrong'},{ownership:'human'},{name:'other'}]){
    list=[{...entry,...bad}]
    await assert.rejects(mutualSpace(api,live,{},noWait),/spaceUnavailable/)
  }
  list=[entry]
  await assert.rejects(mutualSpace(api,{...cfg,mutualBindingFile:join(folder,'lost.json')},{},noWait),/spaceUnverified/)
  await assert.rejects(mutualSpace(api,{...cfg,accountId:'other'},{},noWait),/spaceUnavailable/)
  list=[]
  reads=0
  await assert.rejects(mutualSpace(api,live,{},noWait),/spaceUnverified/)
  assert.equal(reads,3)
  assert.deepEqual(opens,['session','original','original'])
  for(const mode of ['technical','empty','invalid','unbound','takeover']){
    let tries=0
    const flaky={list:async()=>{
      if(++tries===2){
        if(mode==='empty')return []
        if(mode==='invalid')throw Error('directory unavailable')
        if(mode==='takeover')throw Error('ownership changed')
      }
      throw Error('CDP request timed out')
    },open:async()=>assert.fail('不得创建或打开')}
    await assert.rejects(mutualSpace(flaky,mode==='unbound'?{...cfg,mutualBindingFile:undefined}:live,{},noWait),
      mode==='technical'?/technicalTimeout/:mode==='takeover'?/spaceUnavailable/:/spaceUnverified/)
    assert.equal(tries,mode==='takeover'?2:3)
  }
  for(const mode of ['recover','timeout','takeover','other','stop']){
    let n=0,opened=0,deadline=Date.now()+60000
    const retry={list:async()=>{n++;return [n===1?entry:mode==='takeover'?{...entry,ownership:'human'}:mode==='other'?{...entry,id:'other'}:entry]},
      open:async(id:string)=>{assert.equal(id,'original');opened++;if(opened===1||mode==='timeout')throw Error('CDP request timed out')
        return {spaceId:id}}}
    const run=()=>mutualSpace(retry,{...live,get deadline(){return deadline}},{},async()=>{if(mode==='stop')deadline=1})
    if(mode==='recover')assert.equal((await run()).spaceId,entry.id)
    else await assert.rejects(run(),mode==='timeout'?/technicalTimeout/:mode==='stop'?/stopped/:/spaceUnavailable/)
    assert.equal(opened,mode==='timeout'?3:mode==='recover'?2:1)
    assert.equal(n,mode==='timeout'?3:mode==='stop'?1:2)
  }
})
for(const op of ['check','mutual_user'])test(op+' 绑定空间目录与重连交错通信故障按轮核实，不重放创建',async t=>{
  const folder=mkdtempSync(join(tmpdir(),'beacon-space-io-'))
  t.after(()=>rmSync(folder,{recursive:true,force:true}))
  const {mutualSpace}=await import(new URL('../components/ego/step-clock.js',import.meta.url).href)
  const cfg={op,step:'check',accountId:'a',spaceName:'session',profileId:'p',mutualBindingFile:join(folder,'binding.json')}
  const entry={id:'original',name:'session',profileId:'p',ownership:'agent'}
  const live={...cfg,spaceId:entry.id}
  const noWait=async()=>{}
  const refused=()=>Object.assign(Error('connect ECONNREFUSED 127.0.0.1'),{code:'ECONNREFUSED'})
  for(const sequence of ['OLL','LOL','LLO','OOL','OLO','LOO','LLL','OOO','ELO','OEL','LOE','LIO','LTO']){
    let reads=0,opens=0
    const api={list:async()=>{
      const step=sequence[reads++]
      if(step==='L')throw reads===2?refused():Error('CDP request timed out')
      if(step==='E')return []
      if(step==='I')throw Error('invalid response')
      if(step==='T')return [{...entry,ownership:'human'}]
      return [entry]
    },open:async(id:string)=>{
      assert.equal(id,entry.id)
      opens++
      if(reads<=3)throw reads===2?refused():Error('CDP request timed out')
      return {spaceId:id}
    }}
    const run=()=>mutualSpace(api,live,{},noWait)
    const technical=/^[OL]+$/.test(sequence)
    await assert.rejects(run(),technical?/technicalTimeout/:sequence.includes('T')?/spaceUnavailable/:/spaceUnverified/,sequence)
    assert.equal(reads,sequence.includes('T')?2:3)
    assert.equal(opens,sequence.includes('T')?0:sequence.split('O').length-1)
    if(technical)assert.equal((await run()).spaceId,entry.id)
  }
  let creates=0,reads=0
  const api={list:async()=>{reads++;throw refused()},open:async()=>{creates++;throw Error('technicalTimeout')}}
  await assert.rejects(mutualSpace(api,cfg,{},noWait),/technicalTimeout/)
  assert.equal(creates,0)
  assert.equal(reads,3)
  assert.ok(!existsSync(cfg.mutualBindingFile+'.creating'))
  const create={...api,list:async()=>[]}
  await assert.rejects(mutualSpace(create,cfg,{},noWait),/spaceUnverified/)
  assert.ok(existsSync(cfg.mutualBindingFile+'.creating'))
  await assert.rejects(mutualSpace(create,cfg,{},noWait),/spaceUnverified/)
  await assert.rejects(mutualSpace(api,cfg,{},noWait),/spaceUnverified/)
  assert.equal(creates,1)
  assert.equal(reads,3)
})
test('混合、重复或截断的目录不能证明真缺失',()=>{
  for(const items of [['A',null],['A','A'],Array.from({length:101},(_,i)=>String(i))]){
    assert.equal(readProfiles(items).profileProbe,'invalid')
  }
})
test('慢回执不阻止心跳，多个心跳只执行一次补传',{timeout:5000},async t=>{
  const folder=mkdtempSync(join(tmpdir(),'beacon-heartbeat-'))
  t.after(()=>rmSync(folder,{recursive:true,force:true}))
  const agent=new Agent(folder,{...defaults,pair:{id:'pc',token:'test',code:'123456',expires:Date.now()+60000},
    approved:true},'test',()=>{},()=>{})
  agent.lastProbe=Date.now()
  let release!:()=>void,flushes=0,polls=0
  const slow=new Promise<void>(resolve=>{release=resolve})
  agent.manual.flush=async()=>{flushes++;await slow;return ''}
  agent.request=async(path:string)=>{
    assert.equal(path,'device/poll')
    polls++
    return {controls:[],name:'test',paused:false}
  }
  try {
    await agent.cycle()
    await agent.cycle()
    assert.equal(polls,2)
    assert.equal(flushes,1)
  } finally {release();await agent.flush()}
  agent.manual.flush=async()=>{throw Error('回执暂不可读')}
  await agent.cycle()
  assert.equal(polls,3)
})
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
  assert.equal(rounds[1].status().controlReason,'profileProbeUnavailable')
  const sample={profiles:device.profiles,profileProbe:'ok' as const,profileSample:crypto.randomUUID()}
  for(let i=0;i<5;i++)recordProfileSample(s,s.devices[0],sample)
  assert.equal(rounds[1].status().controlReason,'profileProbeUnavailable')
  for(let i=0;i<2;i++)recordProfileSample(s,s.devices[0],{...sample,profileSample:crypto.randomUUID()})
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
    const desk=new ManualDesk({folder,version:'2.0.27-wintest',config:{},state:{inbox:[item],outbox:[]},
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
      if(mode==='missing') recordProfileSample(s,device,{...device,profileSample:crypto.randomUUID()})
      if(waits>30) throw Error('无界重试')
    }
    if(mode!=='temporary'){
      device.profiles=mode==='missing'?['B']:[]
      device.profileProbe=mode==='legacy'?undefined:mode==='missing'?'ok':'timeout'
      if(mode==='missing') recordProfileSample(s,device,{...device,profileSample:crypto.randomUUID()})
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
      assert.equal(waits,mode==='brief'?1:mode==='persistent'?30:mode==='missing'?2:0)
      assert.equal(ack.stopped,!['brief','persistent','pause'].includes(mode))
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
for(const kind of ['xhs_mutual','dy_mutual'] as const)for(const agent of ['DSH','Hermes'] as const)
for(const mode of ['follow','message','review','legacy','old'])test(kind+' '+agent+' 连续无成果上限按本轮验收重算 '+mode,()=>{
  const {s,device,run}=setup(kind,direct)
  run(true)
  const d=claim(s,device.id)!,b={id:d.id,attempt:d.attempts.at(-1)!.id,owner:'a'.repeat(64)}
  report(s,device.id,{id:b.id,attempt:b.attempt,seq:1,step:0,status:'waiting',message:'收单'})
  manualClaim(s,device.id,{...b,agent})
  const o=s.orders[0],deadline=o.deadline
  let seq=0
  const send=(event:object)=>reportTask(s,device.id,{...b,seq:++seq,event}).result
  const status=()=>taskStatus(s,device.id,b)
  const recover=()=>{
    const r=send({type:'end',cause:'temporary',message:'技术中断'})
    assert.equal(r.status,'recovering')
    b.attempt=r.nextAttempt!
    const params={...b,agent,automatic:true}
    manualClaim(s,device.id,params)
    manualClaim(s,device.id,params)
    seq=0
  }
  const follow={action:'follow',target:'someone',account:o.account.account,profile:o.account.profile,
    source:'指定名单',recipient:'测试',relation:'unfollowed',operationId:crypto.randomUUID(),reason:'同行'}
  const message={...follow,action:'message',relation:'followed',text:'一起交流行业信息',operationId:crypto.randomUUID()}
  const reserve=(intent:typeof follow)=>taskIntent(s,device.id,{...b,intent})
  const event=(msg:boolean,result='confirmed')=>({type:'proof',proof:{eventId:crypto.randomUUID(),
    operationId:(msg?message:follow).operationId,account:o.account.account,target:follow.target,detail:'隔离核实',at:Date.now(),result,
    ...(msg?{outgoing:true,text:message.text,...(result==='confirmed'&&{receiptId:kind==='xhs_mutual'?o.account.account+'.someone.abc':'123'})}:
      {relation:'followed'})}})
  if(mode==='message'||mode==='old'){
    reserve(follow)
    send(event(false))
    if(mode==='old'){reserve(message);send(event(true,'unknown'))}
  }
  for(let n=1;n<=3;n++){
    recover()
    send({type:'progress',message:'只读进度'})
    assert.equal(status().recoveryStreak,n)
  }
  assert.equal(status().recoveries,3)
  const msg=mode==='message'||mode==='old'||mode==='review'
  if(mode==='review'){
    // 测试同轮关注待核后按原操作确认。
    reserve(follow)
    send({type:'proof',proof:{...event(false,'unknown').proof,relation:undefined,code:'followUnverified'}})
    assert.equal(status().recoveryStreak,3)
  }else if(mode!=='old')reserve(msg?message:follow)
  const confirmed=event(mode==='message'||mode==='old')
  send(confirmed)
  if(mode==='old'){
    assert.equal(status().recoveryStreak,3)
    assert.equal(send({type:'end',cause:'temporary',message:'继续中断'}).status,'waiting')
    return
  }
  if(mode==='legacy'){
    delete o.recoveryStreak
    tick(s)
  }
  assert.equal(status().recoveryStreak,0)
  assert.equal(status().recoveries,3)
  for(let n=1;n<=3;n++){
    recover()
    send(confirmed)
    assert.equal(status().recoveryStreak,n)
    assert.equal(status().recoveries,3+n)
  }
  assert.equal(send({type:'end',cause:'temporary',message:'连续无成果'}).status,'waiting')
  assert.equal(o.deadline,deadline)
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
  test(kind+' 单次下发和启用计划都要求明确授权',()=>{
    const {s,task,run}=setup(kind,kind.endsWith('mutual')?direct:{},['关键词'])
    assert.throws(()=>run(false),/授权真实提交/)
    const request={taskId:task.id,accountIds:['userA']}
    assert.throws(()=>command(s,{op:'run',...request}),/授权真实提交/)
    assert.throws(()=>command(s,{op:'plan',plan:{...request,repeat:'daily'}}),/授权真实提交/)
    assert.equal(s.orders.length+s.plans.length,0)
    assert.deepEqual(composePolicy(s,task,false).allowed,[])
  })
test('未授权旧计划停用，旧单不交付、不续领、不自动授权，已完成单据保留原记录',()=>{
  const {s,task,device,run}=setup('xhs_leads',{},['词'])
  const [order]=run(true)
  const delivery=claim(s,device.id)!
  const attempt=delivery.attempts[0].id
  report(s,device.id,{id:order.id,attempt,seq:1,step:0,status:'waiting',message:'收单'})
  order.write=false
  const history={...structuredClone(order),id:'past',status:'done' as const,stats:{read:5}}
  const original=structuredClone(history)
  const queued={...structuredClone(order),id:'queued',status:'queued' as const,attempts:[]}
  s.orders.push(history,queued)
  command(s,{op:'plan',plan:{taskId:task.id,start:s.now+86400000,enabled:false}})
  const plan=s.plans[0]
  plan.enabled=true
  assert.throws(()=>manualClaim(s,device.id,{id:order.id,attempt,owner:'a'.repeat(64),agent:'DSH'}),/授权真实提交/)
  assert.equal(forDevice(s,order,device),undefined)
  assert.equal(claim(s,device.id),undefined)
  assert.equal(plan.enabled,false)
  assert.match(plan.migrationHold!,/授权真实提交/)
  assert.ok(!plan.write && !order.write && !queued.write)
  assert.equal(order.status,'stopped')
  assert.equal(queued.status,'stopped')
  assert.throws(()=>command(s,{op:'control',id:queued.id,action:'retry'}),/授权真实提交/)
  tick(s,plan.start)
  assert.equal(s.orders.length,3)
  assert.deepEqual(history,original)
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

test('十种社媒模板遇异常目录均冻结，缺失只计独立完整样本，任务通信不延长采样',()=>{
  const kinds=(Object.keys(templates) as Kind[]).filter(isSocialTask)
  assert.equal(kinds.length,10)
  for(const kind of kinds){
    const {s,run}=setup(kind,kind.endsWith('mutual')?direct:{},['词'])
    s.components[0].files.push('dy-inbox.js','dy-notices.js','unfollow-flow.js')
    run()
    const d=s.devices[0],o=claim(s,d.id)!,attempt=o.attempts[0].id
    const b={id:o.id,attempt,owner:'a'.repeat(64)}
    report(s,d.id,{id:o.id,attempt,seq:1,step:0,status:'waiting',message:'收单'})
    manualClaim(s,d.id,{...b,agent:'DSH'})
    const now=Date.now(),status=(at=now)=>taskStatus(s,d.id,b,at)
    const sample=(profiles:string[],profileProbe:typeof d.profileProbe,profileSample=crypto.randomUUID())=>{
      const env={profiles,profileProbe,profileSample}
      recordProfileSample(s,d,env,now)
      Object.assign(d,env)
    }
    for(const fault of ['empty','invalid','timeout','unavailable'] as const){
      sample(['A'],fault)
      assert.equal(status().control,'pause',kind)
      assert.equal(status().controlReason,'profileProbeUnavailable')
      assert.deepEqual(status().allowed,[])
    }
    sample(['B','B'],'ok')
    assert.equal(d.profileMisses,undefined)
    const id=crypto.randomUUID()
    for(let n=0;n<4;n++)sample(['B'],'ok',id)
    assert.equal(status().control,'pause')
    sample(['B'],'ok')
    assert.equal(status().control,'pause')
    sample(['B'],'ok')
    assert.equal(status().control,'stop')
    assert.equal(status().controlReason,'profileMissing')
    sample(['A'],'ok')
    d.lastSeen=now-46000
    assert.equal(status().control,undefined)
    assert.throws(()=>taskStatus(s,d.id,{...b,owner:'f'.repeat(64)},now+10000))
    assert.equal(d.lastTaskAt,now)
    assert.equal(status(now+90001).control,'pause')
    assert.equal(d.profileSampleAt,now)
    s.projects[0].accounts[0].profile='changed'
    assert.equal(status().controlReason,'bindingChanged')
  }
})

test('只有明确的业务拒收码才让 proof 退出自动重发',async t=>{
  let status=400,code:string|undefined
  t.mock.method(globalThis,'fetch',async()=>new Response(JSON.stringify({error:'回执异常',code}),{status}))
  const request=()=>Agent.prototype.request.call({config:{url:'https://test.invalid'}} as Agent,'device/task/report',{})
  await assert.rejects(request(),{proofRejected:false})
  code='PROOF_REJECTED'
  await assert.rejects(request(),{proofRejected:true})
  status=503
  await assert.rejects(request(),{proofRejected:false})
})

for(const kind of ['dy_comment','dy_comment_dm','dy_leads','dy_inbox'])test(kind+' 严格按轮次绑定重连，丢创建响应拒绝再次创建',async t=>{
  const folder=mkdtempSync(join(tmpdir(),'beacon-dy-bound-'))
  t.after(()=>rmSync(folder,{recursive:true,force:true}))
  const {mutualSpace}=await import(new URL('../components/ego/step-clock.js',import.meta.url).href)
  const entry={id:'s',name:'Beacon r1',ownership:'agent',profileId:'P'}
  for(const op of kind==='dy_inbox'?['check','inspect_inbox','inspect_replies']:['check']) {
    const dyBindingFile=join(folder,op+'.json')
    const cfg={op,inbox:kind==='dy_inbox',dyBindingFile,spaceName:entry.name,profileId:'P',attemptId:'r1',accountId:'a'}
    let list=[entry],creates=0
    const api={list:async()=>list,open:async(id:string)=>{if(id===entry.name)creates++;return {spaceId:'s'}}}
    const run=(extra={})=>mutualSpace(api,{...cfg,...extra},{},async()=>{})
    await assert.rejects(run(),/spaceUnverified/)
    list=[]
    await run()
    const record=JSON.parse(readFileSync(dyBindingFile,'utf8'))
    assert.deepEqual(record,{...entry,accountId:'a',attemptId:'r1'})
    list=[entry]
    assert.equal((await run()).spaceId,'s')
    for(const extra of [{accountId:'other'},{attemptId:'r2'},{spaceId:'other'},{profileId:'other'}])
      await assert.rejects(run(extra),/space/)
    for(list of [[entry,entry],[{...entry,ownership:'user'}],[{...entry,profileId:''}],[{...entry,id:'different'}]])
      await assert.rejects(run(),/spaceUnavailable/)
    list=[entry]
    writeFileSync(dyBindingFile,'{')
    await assert.rejects(run(),/spaceUnverified/)
    list=[]
    const lost={...cfg,dyBindingFile:dyBindingFile+'.lost'}
    const invoke=()=>mutualSpace({...api,open:async()=>{creates++;throw Error('CDP request timed out')}},lost)
    await assert.rejects(invoke(),/spaceUnverified/)
    await assert.rejects(invoke(),/spaceUnverified/)
    assert.equal(creates,2)
  }
})

test('抖音重连保留 p1 和输入现场，每次重新比对账号，错号或跨站拒绝继续',async()=>{
  const {douyinComments}=await import(new URL('../components/ego/dy-comments.js',import.meta.url).href)
  let mismatch=false, origin='https://www.douyin.com',checks=0
  const page={label:'p1',spaceId:'s',openedBy:'agent',url:async()=>origin+'/search/test',
    goto:()=>assert.fail('禁止重载'),waitForFunction:async()=>{},
    evaluate:async(_fn:Function,args:any)=>{
      assert.ok(!args.cfg.reuseIdentity)
      checks++
      return mismatch?{code:'accountMismatch'}:{self_user_id:'me'}
    }}
  const space={page:()=>page,spaceId:'s',pages:async()=>[page]}
  const run=()=>douyinComments(space,{op:'check',reviewIdentity:true,reconnected:true,accountId:'me',stopFile:'',deadline:Date.now()+60000})
  assert.equal((await run()).identity,'me')
  assert.ok(checks>=2)
  mismatch=true
  await assert.rejects(run(),/accountMismatch/)
  origin='https://example.org'
  await assert.rejects(run(),/wrongSite/)
})

test('抖音通用观察同样检查持久绑定，不使用仅有的内存编号接管页面',async t=>{
  const folder=mkdtempSync(join(tmpdir(),'beacon-basic-binding-'))
  t.after(()=>rmSync(folder,{recursive:true,force:true}))
  const dyBindingFile=join(folder,'dy-space.json')
  const cfg={dyBindingFile,op:'observe',spaceId:'s',spaceName:'Beacon attempt',attemptId:'attempt',profileId:'P',accountId:'me',label:'p1'}
  const entry={id:'s',name:cfg.spaceName,profileId:'P',ownership:'agent'}
  const source=readFileSync('components/ego/basic-flow.js','utf8').replaceAll('await import(','await load(')
  const AsyncFunction=Object.getPrototypeOf(async()=>{}).constructor
  const run=new AsyncFunction('listTaskSpaces','taskSpace','console','load',renderScreeningScript(source,'',cfg,'components/ego',''))
  let result:any,opens=0
  const invoke=()=>run(async()=>[entry],async()=>{opens++;return {spaceId:'s',pages:async()=>[]}},
    {log:(s:string)=>{result=JSON.parse(s)}},async(path:string)=>path.endsWith('step-clock.js')?
      import(new URL('../components/ego/step-clock.js',import.meta.url).href):{})
  await invoke()
  assert.equal(result.code,'spaceUnverified')
  writeFileSync(dyBindingFile,'{')
  await invoke()
  assert.equal(result.code,'spaceUnverified')
  assert.equal(opens,0)
  writeFileSync(dyBindingFile,JSON.stringify({...entry,attemptId:'attempt',accountId:'me'}))
  await invoke()
  assert.ok(result.ok && result.missing)
  assert.equal(opens,1)
})
