import { test } from 'node:test'
import assert from 'node:assert/strict'
import { emptyState,templates,requiresWrite,type Kind,type Order,orderGoal,nextManualAttempt } from '../packages/core/model.ts'
import { composePolicy,editPolicy } from '../packages/core/policy.ts'
import { actionCatalog,TaskTools,type Port } from '../packages/runtime/task-tools.ts'
import {ActionFailure,type Result} from '../packages/runtime/ego.ts'
import {taskTools} from '../apps/client/dsh-manual.mjs'
import {afterEvidence,endRound,handleIncident} from '../packages/core/settlement.ts'
import {resultOf} from '../packages/core/daily-goals.ts'
import {applyProof} from '../packages/core/evidence.ts'
import {lookupIntent,taskEvent,taskIntent,reportTask,taskStatus,taskHistory} from '../packages/core/task-protocol.ts'
import {protectionKeys,type Intent,digestKey,reserveOperation} from '../packages/core/operations.ts'
import {greetingBudget,greetingDay} from '../packages/core/mutual.ts'
import {reconcileXhs} from '../packages/core/xhs-reconcile.ts'
import {openStore} from '../apps/server/store.ts'
import {OperationJournal} from '../packages/runtime/operation-journal.ts'
import {ManualDesk} from '../apps/client/manual.ts'
import {saveDelivery} from '../apps/client/delivery.ts'
import {prepareRun} from '../apps/client/workspace.ts'
import {claim,command,manualClaim,report,tick} from '../packages/core/domain.ts'
import {realpathSync,mkdirSync,mkdtempSync,writeFileSync,readFileSync,readdirSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'

function prepare(kind:Kind='dy_mutual',write=true) {
  const s=emptyState()
  const account={account:'self',profile:'P',platform:templates[kind].platform,deviceId:'pc'}
  const b={id:'order',attempt:'attempt',owner:'b'.repeat(64)}
  const a={id:b.attempt,start:1,status:'running',deviceId:'pc',receipts:[],logs:[],
    manual:{agent:'DSH',phase:'running',owner:b.owner,number:1,claimed:1,updated:1}}
  const o={protocol:2,id:b.id,task:{kind,id:'task',name:'task',projectId:'p',params:{},version:1,limit:1},
    project:{accounts:[account],id:'p',name:'p'},attempts:[a],account,write,status:'running',start:1,
    deadline:600000,stats:{},deviceId:'pc',group:''} as unknown as Order
  s.orders.push(o);s.projects.push(o.project);s.tasks.push(o.task)
  s.devices.push({id:'pc',taskProtocol:2,profiles:['P'],lastSeen:1} as typeof s.devices[number])
  o.policy=composePolicy(s,o.task,write)
  const intent:Intent={action:'follow',account:'self',operationId:crypto.randomUUID(),target:'u',recipient:'人',
    source:'用户搜索',reason:'符合行业',profile:'P',relation:'unfollowed'}
  return {s,o,b,intent}
}
test('互关连续八次回退仍可继续，DSH 和 Hermes 不能通过推断或结束事件强停整单',()=>{
  for(const kind of ['dy_mutual','xhs_mutual'] as const)for(const agent of ['Hermes','DSH'] as const){
    const {s,o,b}=prepare(kind)
    o.attempts[0].manual!.agent=agent
    o.task.limit=60
    o.stats={failedFollows:8,followed:9,sent:9}
    const message='连续8个目标 followReverted，复核仍未关注，疑似执行账号受限'
    for(const event of [{type:'incident',kind:'platform',message},{type:'incident',kind:'platform',message:'账号受限'},
      ...['stop','pause','finish','review','failure','temporary'].map(cause=>({type:'end',cause,message}))]){
      assert.throws(()=>reportTask(s,'pc',{...b,seq:1,event},10),/不能推断账号受限/)
      assert.equal(o.status,'running')
      assert.ok(taskStatus(s,'pc',b,11).allowed.includes('follow'))
      assert.equal(o.hold,undefined)
    }
    reportTask(s,'pc',{...b,seq:1,event:{type:'incident',kind:'platform',origin:'ego',message:'可见提示指向本人'}},12)
    assert.equal(o.status,'stopped')
  }
})
test('互关兼容旧组件真实告警、人工停止和验证事件',()=>{
  const local=prepare()
  reportTask(local.s,'pc',{...local.b,seq:1,event:{type:'end',cause:'stop',message:'任务已停止'}},10)
  assert.equal(local.o.status,'stopped')
  for(const agent of ['Hermes','DSH'] as const)for(const [kind,message] of [['platform','EGO 已强制停止 · 平台提示操作频繁，已暂停写入'],['user','用户要求停止'],['captcha','安全验证']]){
    const {s,o,b}=prepare()
    o.attempts[0].manual!.agent=agent
    reportTask(s,'pc',{...b,seq:1,event:{type:'incident',kind,message}},10)
    assert.equal(o.status,'stopped')
  }
})
function parallelComments() {
  const {s,o,b}=prepare('dy_comment')
  const other=structuredClone(o)
  const second={...b,id:'order2',attempt:'attempt2'}
  other.id=second.id
  other.attempts[0].id=second.attempt
  other.account.account='second'
  other.account.profile='Q'
  s.projects[0].accounts.push(other.account)
  s.devices[0].profiles.push('Q')
  s.orders.push(other)
  const noteId='1234'
  for(const binding of [b,second]) reportTask(s,'pc',{...binding,seq:1,event:{type:'read',key:noteId,summary:'已读评论'}},2)
  return {s,o,b,second,other,noteId}
}
test('抖音留言只向老授权提供编号工具，已有话术不改变新单正文模式',()=>{
  const {s,o}=prepare('dy_comment')
  o.project.dyReplies=['历史内容']
  o.dyGenerated=true
  o.policy=composePolicy(s,o.task,true,o.id)
  assert.ok(actionCatalog(o).comment.input.required?.includes('text'))
  delete o.dyGenerated
  delete o.policy
  o.policy=composePolicy(s,o.task,true,o.id)
  assert.ok(actionCatalog(o).comment.input.required?.includes('template'))
})
test('同项目并行留言共享未决额度，重复目标与满额作品均不再获准提交',()=>{
  const {s,o,b,second,other,noteId}=parallelComments()
  for(const order of [o,other]) order.policy!.limits.maxPerWork=1
  const intent={operationId:crypto.randomUUID(),action:'comment',account:'self',profile:'P',noteId,
    commentId:'12',target:'visitor',recipient:'访客',text:'您打算什么时候开始学习？',reason:'本人正在咨询',
    context:{noteTitle:'吉他入门',nickname:'访客',commentText:'想学吉他，怎么入门？'}}
  taskIntent(s,'pc',{...b,intent},3)
  const work=taskStatus(s,'pc',{...second,work:{noteId,users:['visitor','other']}},4).work!
  assert.equal(work.pending,1)
  assert.deepEqual(work.blocked,['visitor'])
  const next={...intent,operationId:crypto.randomUUID(),account:'second',profile:'Q'}
  assert.throws(()=>taskIntent(s,'pc',{...second,intent:next},5),/占用/)
  assert.throws(()=>taskIntent(s,'pc',{...second,intent:{...next,target:'other',commentId:'13'}},5),/单篇上限/)
})
for(const kind of ['dy_comment','dy_comment_dm'] as const) {
  test(kind+' 新单可按剩余额度联系已调查作品中的新用户，旧授权仍尊重完成历史',()=>{
    const {s,o,b}=prepare(kind)
    const noteId='321'
    const history=kind==='dy_comment'?(s.dyHistory??={}):(s.dyDmHistory??={})
    history[o.project.id]=[noteId]
    const query={...b,work:{noteId,users:['newUser']}}
    reportTask(s,'pc',{...b,seq:1,event:{type:'read',key:noteId,summary:'核对新增评论'}},2)
    const intent={operationId:crypto.randomUUID(),action:kind==='dy_comment'?'comment':'message',
      account:'self',profile:'P',noteId,commentId:'89',target:'newUser',recipient:'访客',
      text:'平时主要跑哪些路线？',reason:'经营车队',context:{noteTitle:'运输',nickname:'访客',commentText:'我有40台挂车'}}
    assert.ok(taskStatus(s,'pc',query,3).work?.locked)
    assert.throws(()=>taskIntent(s,'pc',{...b,intent},3),/原授权限制/)
    o.dyGenerated=true
    const work=taskStatus(s,'pc',query,4).work!
    assert.ok(work.processed && !work.locked)
    assert.ok(taskIntent(s,'pc',{...b,intent},5))
    assert.deepEqual(taskStatus(s,'pc',query,6).work?.blocked,['newUser'])
  })
}
test('同项目并行调查的迟到部分进度不覆盖已完成结论',()=>{
  const {s,b,second,noteId}=parallelComments()
  reportTask(s,'pc',{...b,seq:2,event:{type:'processed',noteId,state:'done',comments:5,reason:'调查完毕'}},3)
  reportTask(s,'pc',{...second,seq:2,event:{type:'processed',noteId,state:'partial',comments:3,reason:'部分调查'}},4)
  const work=taskStatus(s,'pc',{...second,work:{noteId,users:[]}},5).work!
  assert.ok(work.processed)
  assert.equal(work.survey?.state,'done')
  assert.equal(work.survey?.comments,5)
})
test('留言与私信分别跨作品保护，不因另一渠道已有联系而拦截',()=>{
  const {s,o,b,other,second,noteId}=parallelComments()
  const intent={operationId:crypto.randomUUID(),action:'comment',account:o.account.account,profile:'P',noteId,
    commentId:'12',target:'visitor',recipient:'访客',text:'您平时主要跑哪些路线？',reason:'目标客户经营车队',
    context:{noteTitle:'车队经营',nickname:'访客',commentText:'我有40台挂车'}}
  taskIntent(s,'pc',{...b,intent},3)
  const next={...intent,operationId:crypto.randomUUID(),account:'second',profile:'Q'}
  reportTask(s,'pc',{...second,seq:2,event:{type:'read',key:'876',summary:'读取另一作品'}},4)
  assert.throws(()=>taskIntent(s,'pc',{...second,intent:{...next,noteId:'876',commentId:'13'}},5),/占用|已联系/)
  other.task.kind='dy_comment_dm'
  other.policy=composePolicy(s,other.task,true)
  assert.deepEqual(taskStatus(s,'pc',{...second,work:{noteId,users:['visitor']}},5).work?.blocked,[])
  assert.ok(taskIntent(s,'pc',{...second,intent:{...next,action:'message'}},6))
})
test('仅阅读作品也能回查，未能读取不计数，调查统计不保存排除者资料',()=>{
  const {s,b,o}=prepare('dy_comment')
  const reading={title:'车队讨论',keyword:'车队',comments:0}
  reportTask(s,'pc',{...b,seq:1,event:{type:'dySearch',keyword:'车队',results:2,fresh:1}},2)
  reportTask(s,'pc',{...b,seq:2,event:{type:'dyUnavailable',key:'321',reading}},3)
  assert.ok(o.dyReads?.['321'].unloaded)
  assert.equal(o.stats.read??0,0)
  reportTask(s,'pc',{...b,seq:3,event:{type:'read',key:'321',summary:'已读',reading:{...reading,comments:4}}},4)
  assert.equal(o.dyReads?.['321'].comments,4)
  assert.equal(o.surveys?.['321'],undefined)
  reportTask(s,'pc',{...b,seq:4,event:{type:'processed',noteId:'321',state:'partial',reason:'还有目标未处理',comments:4,excluded:{promotion:1,remaining:3}}},5)
  assert.deepEqual(o.dyExclusions?.['321'],{promotion:1,remaining:3})
  assert.ok(!s.dyHistory?.[o.project.id]?.includes('321'))
})
function dailyFixture() {
  const {s,o,b,intent}=prepare('xhs_mutual')
  b.id=o.id=crypto.randomUUID()
  b.attempt=o.attempts[0].id=crypto.randomUUID()
  o.task.limit=50
  let seq=0
  const invite=(target:string,extra:object={})=>{
    const send=(i:Intent,fields:object)=>reportTask(s,'pc',{...b,seq:++seq,event:{type:'proof',proof:{
      eventId:crypto.randomUUID(),operationId:i.operationId,target,account:'self',result:'confirmed',detail:'核验',at:20,...fields}}},21)
    const reserve=(i:Intent)=>taskIntent(s,'pc',{...b,intent:i},20)
    const follow={...intent,target,operationId:crypto.randomUUID()}
    reserve(follow)
    send(follow,{relation:'followed'})
    const message:Intent={...follow,action:'message',relation:'followed',operationId:crypto.randomUUID(),text:'一起交流行业信息'}
    reserve(message)
    const status=taskStatus(s,'pc',b,20)
    assert.ok(!status.control)
    if(status.greetings?.remaining===0) {
      assert.deepEqual(status.allowed,[])
      assert.throws(()=>reserveOperation(s,o,{...intent,target:'extra'},20),/打招呼/)
    }
    send(message,{text:message.text,outgoing:true,receiptId:'self.'+target+'.abc',...extra})
    return s.operations!.find(x=>x.id===message.operationId)!
  }
  return {s,o,b,intent,invite}
}
test('小红书十人按账号跨单，互关豁免，最后一席在途锁定，达限同时停关注和私信',()=>{
  const {s,o,b,intent,invite}=dailyFixture()
  invite('mutual',{peerFollows:true})
  for(let i=0;i<10;i++)invite('u'+i)
  const status=taskStatus(s,'pc',b,22)
  assert.equal(status.greetings?.confirmed,10)
  assert.equal(status.status,'stopped')
  assert.equal(o.stats.sent,11)
  assert.deepEqual(status.allowed,[])
  const next=prepare('xhs_mutual').o
  assert.throws(()=>reserveOperation(s,next,intent,22),/打招呼/)
  assert.throws(()=>reserveOperation(s,next,{...intent,action:'message',relation:'followed',text:'一起交流行业信息'},22),/打招呼/)
  assert.equal(greetingBudget(s,next,16*3600000-1)?.remaining,0)
  assert.equal(greetingBudget(s,next,16*3600000)?.remaining,10)
  assert.equal(greetingBudget(s,{...next,account:{...o.account,account:'other'}},22)?.remaining,10)
  assert.equal(greetingBudget(s,prepare().o,22),undefined)
})
test('新版第十封私信可能送达时跳过本目标，不占任务未决队列，仍保护跨单当日上限',()=>{
  const {s,o,b,invite}=dailyFixture()
  o.attempts[0].executorVersion='2.0.47-wintest'
  for(let i=0;i<9;i++)invite('u'+i)
  invite('last',{result:'unknown',code:'messageUnverified',outgoing:undefined,text:undefined,receiptId:undefined})
  const status=taskStatus(s,'pc',b,22)
  assert.equal(status.stats.followed,10)
  assert.equal(status.stats.sent,9)
  assert.equal(status.stats.skippedMessages,1)
  assert.equal(status.stats.pendingQuota,0)
  assert.deepEqual(status.pending,[])
  assert.deepEqual(status.invitations,[])
  assert.deepEqual(status.allowed,[])
  assert.equal(status.greetings?.confirmed,9)
  assert.equal(status.greetings?.remaining,0)
  assert.equal(greetingBudget(s,prepare('xhs_comment_dm').o,22)?.remaining,0)
  assert.equal(greetingBudget(s,o,16*3600000)?.remaining,10)
})
test('未提交不计人数，第十人只有临时编号也停止后续写入，保留待核实',()=>{
  const {s,o,b,invite}=dailyFixture()
  invite('draft',{result:'notSubmitted',outgoing:undefined,receiptId:undefined})
  assert.equal(greetingBudget(s,o,22)?.remaining,10)
  for(let i=0;i<9;i++)invite('u'+i)
  const pending=invite('unknown',{receiptId:'0000000000020-12345678'})
  assert.equal(o.stats.sent,9)
  assert.equal(o.stats.unknownMessages,1)
  assert.equal(o.status,'running')
  assert.deepEqual(taskStatus(s,'pc',b,22).allowed,[])
  assert.equal(greetingBudget(s,o,22)?.remaining,0)
  assert.equal(greetingBudget(s,o,22)?.reached,false)
  reportTask(s,'pc',{...b,seq:23,event:{type:'proof',proof:{operationId:pending.id,eventId:crypto.randomUUID(),
    target:'unknown',account:'self',at:23,result:'failed',observed:'rejected',code:'recipientRejected',
    detail:'原气泡明确对方拒收',outgoing:true,text:pending.intent.text}}},23)
  assert.equal(greetingBudget(s,o,23)?.remaining,1)
  assert.ok(taskStatus(s,'pc',b,23).allowed.includes('follow'))
  assert.throws(()=>reserveOperation(s,o,{...pending.intent,operationId:crypto.randomUUID()},23))
})
test('互关目标与打招呼上限同时完成按完成结算',()=>{
  const {o,invite}=dailyFixture()
  o.task.limit=10
  for(let i=0;i<10;i++)invite('u'+i)
  assert.equal(o.stats.sent,10)
  assert.equal(o.status,'done')
  assert.equal(o.stopReason,'greetingLimit')
})
test('仅打招呼达限的等待单、运行单收尾和后续补证一致，人工或风控停止不翻案',()=>{
  for(const kind of ['xhs_mutual','xhs_comment_dm'] as const) {
    const {s,o,b}=prepare(kind)
    o.task.limit=10
    o.stats={followed:10,sent:10}
    s.xhsGreetingStops={self:greetingDay(22)}
    const waiting={...structuredClone(o),id:'waiting',status:'waiting' as const}
    s.orders.push(waiting)
    tick(s,22)
    assert.deepEqual([waiting.status,waiting.stopReason],['done','greetingLimit'])
    assert.deepEqual([o.status,o.control,o.stopReason],['running','stop','greetingLimit'])
    reportTask(s,'pc',{...b,seq:1,event:{type:'end',cause:'stop',message:'收到停止'}},23)
    assert.equal(o.status,'done')
    assert.equal(o.attempts[0].status,'done')
    for(const flag of ['uncertain','unresolved','invitations','pendingQuota','pendingFollows']) {
      const pending={...o,stats:{...o.stats,[flag]:1}}
      afterEvidence(pending,24)
      const review=['uncertain','unresolved'].includes(flag) || kind==='xhs_comment_dm' && flag!=='invitations'
      assert.equal(pending.status,review?'review':'stopped')
      pending.stats[flag]=0
      afterEvidence(pending,25)
      assert.equal(pending.status,'done')
    }
    const disputed:Order={...o,status:'review',dyPending:'待核实'}
    afterEvidence(disputed,25)
    assert.equal(disputed.status,'review')
    for(const extra of [{stopReason:'user'},{stopReason:undefined},{hold:'账号待核实'}]) {
      const stopped:Order={...o,status:'stopped',...extra}
      afterEvidence(stopped,26)
      assert.equal(stopped.status,'stopped')
    }
    const risk=prepare(kind)
    risk.o.stats={followed:1,sent:1}
    risk.s.xhsGreetingStops={self:greetingDay(22)}
    tick(risk.s,22)
    handleIncident(risk.o,'login','登录已失效',23)
    afterEvidence(risk.o,24)
    assert.deepEqual([risk.o.status,risk.o.stopReason],['stopped','login'])
  }
})
test('历史单清理后原操作补证释放未决占额，重放不重复计数',()=>{
  const {s,o,intent}=prepare('dy_mutual')
  const op=reserveOperation(s,o,intent,10)
  const proof={operationId:op.id,eventId:crypto.randomUUID(),account:'self',target:intent.target,
    result:'confirmed' as const,relation:'followed' as const,detail:'已核实关注',at:12}
  endRound(o,'review','待核对',11)
  // 模拟旧版已清理的快照。当前版本禁止清理未决单。
  s.archivedResults=[resultOf(o)]
  s.orders=[]
  const row=s.archivedResults![0]
  assert.equal(row.stats.pendingQuota,1)
  const source=prepare('dy_mutual').o
  for(let i=0;i<2;i++) applyProof(s,source,proof,13)
  assert.deepEqual([row.stats.followed,row.stats.pendingQuota,row.stats.unresolved,row.stats.uncertain],[1,0,0,0])
  assert.equal(row.limit,1)
})
test('直接发送成功清除开聊和收件人异常，历史补证只清本条回执异常',()=>{
  const {o,s,b,invite}=dailyFixture()
  const a=o.attempts[0]
  a.executorVersion='2.0.19-wintest'
  for(const target of ['b','d']) {
    a.faults={chat:['a','c'],recipient:['a','c'],control:['a','c']}
    invite(target)
    assert.deepEqual(a.faults,{chat:[],recipient:[],control:[],receipt:[]})
  }
  const pending=invite('u',{result:'unknown',receiptId:undefined})
  a.faults={chat:['e'],recipient:['c'],control:['a'],receipt:['u','v','w']}
  reportTask(s,'pc',{...b,seq:7,event:{type:'proof',proof:{operationId:pending.id,eventId:crypto.randomUUID(),
    target:'u',account:'self',at:23,result:'confirmed',detail:'原会话补证',outgoing:true,text:pending.intent.text,receiptId:'self.u.abc'}}},23)
  assert.deepEqual(a.faults,{chat:['e'],recipient:['c'],control:['a'],receipt:['v','w']})
})
test('既有客户端的临时编号不计成功，未决占位，平台明确达限即停',()=>{
  const {s,o,b,invite}=dailyFixture()
  invite('u',{receiptId:'0000000000020-abcdefgh'})
  assert.equal(o.stats.sent,0)
  assert.equal(greetingBudget(s,o,22)?.held,1)
  reportTask(s,'pc',{...b,seq:3,event:{type:'incident',kind:'platform',message:'打招呼已达上限',greetingLimit:true}},23)
  assert.equal(greetingBudget(s,o,24)?.remaining,0)
  assert.equal(greetingBudget(s,o,16*3600000)?.remaining,10)
})
test('历史私信纠正只改已结束单的指定操作，保留原证据、关注与去重，重复清单无副作用',()=>{
  const {s,o,invite}=dailyFixture()
  const old=invite('u'),missing=invite('v',{result:'unknown',receiptId:undefined})
  const temp='0000000000020-abcdefgh'
  old.evidence[0].receiptId=temp
  s.mutualRecords!.find(m=>m.id===old.linked)!.messageId=temp
  const manifest=[old,missing].map((r,index)=>({orderId:o.id,operationId:r.id,attemptId:r.attemptId,day:greetingDay(r.at),
    fingerprint:digestKey(JSON.stringify([o.id,r.id,r.attemptId,r.account,r.intent.target,r.intent.text])),
    type:index?'restore':'withdraw',receiptId:index?'self.v.abc':temp}))
  assert.throws(()=>reconcileXhs(s,manifest))
  endRound(o,'stop','核对',22)
  assert.throws(()=>reconcileXhs(s,[{...manifest[1],receiptId:'self.other.abc'}]))
  const dir=mkdtempSync(join(tmpdir(),'beacon-xhs-'))
  try {
    const db=openStore(dir)
    db.tx(t=>{t.state=structuredClone(s)})
    db.close()
    for(let n=0;n<2;n++) {
      writeFileSync(join(dir,'xhs-reconcile.json'),JSON.stringify(manifest))
      const copy=openStore(dir)
      try {
        const state=copy.data.state
        assert.equal(state.orders[0].stats.unknownMessages,1)
        assert.equal(state.operations!.find(r=>r.id===missing.id)!.evidence.length,2)
        assert.equal(state.operations!.find(r=>r.id===old.id)!.status,'unknown')
      } finally { copy.close() }
    }
    const backups=readdirSync(dir).filter(x=>x.endsWith('.before'))
    assert.equal(backups.length,1)
    assert.equal(readdirSync(dir).filter(x=>x.endsWith('.applied')).length,2)
    assert.deepEqual(JSON.parse(readFileSync(join(dir,backups[0]),'utf8')).state.operations,JSON.parse(JSON.stringify(s.operations)))
  } finally {rmSync(dir,{recursive:true,force:true})}
  const before=structuredClone(old)
  assert.deepEqual(reconcileXhs(s,manifest,23)[o.id],{withdraw:1,restore:1,before:1,after:1,unknown:1})
  assert.equal(o.stats.followed,2)
  assert.equal(o.status,'stopped')
  assert.equal(old.status,'unknown')
  assert.equal(missing.status,'confirmed')
  assert.deepEqual(old.evidence[0],before.evidence[0])
  assert.deepEqual(old.keys,before.keys)
  assert.deepEqual(reconcileXhs(s,manifest,24),{})
})
test('所有接入端使用相同任务协议，拒绝旧推进指令和客户端数量',()=>{
  const names=taskTools.map((t:{name:string})=>t.name)
  assert.ok(names.includes('beacon_task_evidence'))
  assert.equal(names.some((n:string)=>/ready|decision|_next|_start/.test(n)),false)
  const {b}=prepare()
  assert.throws(()=>taskEvent.parse({...b,seq:1,event:{type:'progress',message:'完成',stats:{followed:99}}}))
})
for(const kind of Object.keys(templates) as Kind[])test(kind+' 只读工具禁写，目录能序列化',()=>{
  const {o}=prepare(kind,false)
  const entries=actionCatalog(o)
  assert.doesNotThrow(()=>JSON.stringify(entries))
  for(const op of ['follow','message','comment','publish','company','send','greet','followUp','processed'])
    assert.equal(Object.hasOwn(entries,op),false)
  if(requiresWrite(kind)||kind==='tender_research')assert.deepEqual(entries,{})
  else assert.ok(Object.keys(entries).length)
})
for(const kind of ['dy_comment_dm','xhs_comment_dm'] as const)test(kind+' 身份待复核与恢复同步更新实际权限和当前状态',()=>{
  const {s,b,o}=prepare(kind)
  const status=()=>taskStatus(s,'pc',b,4)
  const initial=status().allowed
  assert.ok(initial.length)
  const change=(seq:number,identityReview:boolean,message:string)=>
    reportTask(s,'pc',{...b,seq,event:{type:'progress',identityReview,message}},4)
  change(1,true,'暂停写入，身份不明')
  assert.equal(status().identityReview,true)
  assert.equal(status().progress?.canWrite,false)
  assert.equal(status().progress?.newTargets,0)
  assert.deepEqual(status().allowed,[])
  change(2,false,'登录身份复核一致')
  assert.equal(status().identityReview,false)
  assert.equal(status().message,'登录身份复核一致')
  assert.deepEqual(status().allowed,initial)
  assert.equal(status().progress?.canWrite,true)
  assert.equal(o.attempts[0].logs[0].message,'暂停写入，身份不明')
})
for(const kind of ['dy_comment_dm','xhs_comment_dm'] as const) {
  test(kind+' 不暂存或恢复未联系候选，按渠道保留操作和首信',()=>{
    const {s,o,b,intent}=prepare(kind)
    const now=Date.now()
    o.deadline=now+60000
    s.devices[0].lastSeen=now
    const rules=o.policy!.rules.filter(r=>r.nature==='required').map(r=>r.body).join(' ')
    if(kind==='xhs_comment_dm') assert.match(rules,/潜在业务意向.*不做二次筛选.*不暂存候选.*立即在原作品/)
    else {
      assert.match(rules,/不暂存候选/)
      assert.doesNotMatch(rules,/不做二次筛选|立即在原作品|跳过已处理作品/)
    }
    const processed=actionCatalog(o).processed
    assert.match(processed.description,/done.*empty.*partial.*technical/)
    assert.ok(processed.input.required?.includes('state'))
    const row={target:'old',reason:'历史候选'}
    assert.throws(()=>reportTask(s,'pc',{...b,seq:1,event:{type:'candidate',...row}},now),/不暂存候选/)
    assert.equal(o.candidates,undefined)
    assert.equal(o.attempts[0].receipts!.length,0)
    o.candidates=[row]
    s.operations=[{id:intent.operationId,kind,projectId:o.project.id,orderId:o.id,taskId:o.task.id,
      taskName:o.task.name,attemptId:b.attempt,deviceId:'pc',agent:'DSH',at:now,deadline:o.deadline,
      platform:o.account.platform,account:o.account.account,intent:{...intent,action:'message',commentId:'c'},
      keys:[],status:'notSubmitted',evidence:[],primary:true}]
    const history=taskHistory(s,'pc',b)
    assert.deepEqual(history.candidates,[])
    assert.deepEqual(taskHistory(s,'pc',{...b,target:intent.target}).candidates,[])
    assert.equal(history.operations[0].status,'notSubmitted')
    if(kind==='xhs_comment_dm') {
      s.operations.push({...s.operations[0],id:crypto.randomUUID(),intent:{...intent,commentId:'c'},status:'confirmed',primary:false})
      assert.equal(taskStatus(s,'pc',b,now).invitations[0].commentId,'c')
    }
  })
  test(kind+' 未完成和技术中断不写入已处理作品',()=>{
    const {s,o,b}=prepare(kind)
    const noteId=kind==='dy_comment_dm'?'1234':'a'.repeat(24)
    const done=()=> (kind==='dy_comment_dm'?s.dyDmHistory:s.xhsDmHistory)?.[o.project.id]??[]
    reportTask(s,'pc',{...b,seq:1,event:{type:'read',key:noteId,summary:'读取原评论'}},2)
    for(const [index,state] of ['partial','technical','done'].entries()) {
      reportTask(s,'pc',{...b,seq:index+2,event:{type:'processed',noteId,state,reason:'调查进度'}},3+index)
      assert.equal(done().includes(noteId),state==='done')
    }
  })
}
for(const kind of ['dy_mutual','xhs_mutual'] as const)test(kind+' 保留本单候选暂存与查询',()=>{
  const {s,o,b}=prepare(kind)
  s.devices[0].lastSeen=Date.now()
  o.deadline=Date.now()+60000
  const row={target:'user',reason:'相关行业'}
  reportTask(s,'pc',{...b,seq:1,event:{type:'candidate',...row}})
  assert.deepEqual(taskHistory(s,'pc',b).candidates,[row])
})
test('抖音只接受关注或互关用户的会话正常跳过，多人连续拒收仍可继续且不能重发',()=>{
  const {s,o,b,intent}=prepare()
  o.task.limit=10
  let seq=0
  const prove=(i:Intent,fields:object)=>reportTask(s,'pc',{...b,seq:++seq,event:{type:'proof',proof:{
    operationId:i.operationId,eventId:crypto.randomUUID(),target:i.target,account:'self',at:20+seq,
    detail:'对方不接收陌生人私信，已跳过',...fields}}},20+seq).result
  for(let n=0;n<4;n++) {
    const follow={...intent,target:'u'+n,operationId:crypto.randomUUID()}
    taskIntent(s,'pc',{...b,intent:follow},20+seq)
    prove(follow,{result:'confirmed',relation:'followed'})
    const dm:Intent={...follow,action:'message',text:'一起交流行业信息',relation:'followed',operationId:crypto.randomUUID()}
    taskIntent(s,'pc',{...b,intent:dm},20+seq)
    if(n%2) prove(dm,{result:'unknown'})
    const ack=prove(dm,{result:'failed',observed:'rejected',code:'recipientRejected',text:dm.text,outgoing:true})
    assert.equal(ack.accepted,'skipped')
    assert.equal(s.mutualRecords![0].message,'skipped')
    assert.equal(ack.stats.skippedMessages,n+1)
    assert.equal(ack.stats.failedMessages,0)
    assert.equal(ack.stats.followed,n+1)
    assert.equal(ack.stats.invitations,0)
    assert.equal(ack.stats.sent,0)
    assert.equal(ack.stats.unresolved,0)
    assert.equal(ack.progress?.newTargets,9-n)
    assert.ok(!ack.control && !o.hold)
    assert.throws(()=>taskIntent(s,'pc',{...b,intent:{...dm,operationId:crypto.randomUUID()}},21+seq))
  }
})
for(const kind of ['dy_mutual','xhs_mutual'] as const)test(kind+' 同一关注不重复计量，受保护的私信单独结算',()=>{
  const {s,o,b,intent}=prepare(kind)
  assert.throws(()=>taskIntent(s,'pc',{...b,owner:'c'.repeat(64),intent},2))
  taskIntent(s,'pc',{...b,intent},2)
  assert.throws(()=>taskIntent(s,'pc',{...b,intent:{...intent,operationId:crypto.randomUUID()}},2))
  function result(i:Intent,seq:number){
    const follow=i.action==='follow'
    return {...b,seq,event:{type:'proof',proof:{operationId:i.operationId,eventId:crypto.randomUUID(),
      target:'u',account:'self',at:3+seq,detail:'回执',result:follow?'confirmed':'unknown',...(follow?{relation:'followed'}:{})}}}
  }
  const first=result(intent,1)
  reportTask(s,'pc',first,4);reportTask(s,'pc',first,4)
  assert.equal(orderGoal(o).completed,1)
  assert.equal(o.stats.invitations,1)
  const dm:Intent={...intent,action:'message',text:'一起交流行业信息',relation:'followed',operationId:crypto.randomUUID()}
  assert.notDeepEqual(protectionKeys(o,dm),protectionKeys(o,intent))
  taskIntent(s,'pc',{...b,intent:dm},5)
  reportTask(s,'pc',result(dm,2),6)
  assert.equal(o.stats.sent,0)
  assert.equal(o.stats.unresolved,1)
  assert.equal(o.stats.invitations,0)
  assert.throws(()=>taskIntent(s,'pc',{...b,intent:{...dm,operationId:crypto.randomUUID()}},7))
  endRound(o,'finish','结束',8)
  assert.equal(o.status,'done')
})
for(const kind of ['dy_mutual','xhs_mutual'] as const) {
  test(kind+' 仅实际新版原轮有效授权下的目标证据跳过，旧轮、错号、缺回执和暂停保留',()=>{
    for(const scenario of ['legacy','missingVersion','missingProof','wrongIdentity','paused','late','verification','review','oldProof','valid']){
      const {s,o,b,intent}=prepare(kind)
      const a=o.attempts[0]
      o.component=scenario==='valid'?'2.0.46-wintest':'2.0.47-wintest'
      if(scenario!=='missingVersion')a.executorVersion=scenario==='legacy'?'2.0.46-wintest':'2.0.47-wintest'
      taskIntent(s,'pc',{...b,intent},10)
      if(scenario==='paused')o.control='pause'
      if(scenario==='late')o.deadline=11
      if(scenario==='review')a.identityReview=true
      if(scenario==='oldProof')o.status='waiting'
      const code=scenario==='missingProof'?undefined:scenario==='verification'?'captcha':
        scenario==='wrongIdentity'?'accountMismatch':'followUnverified'
      const event={type:'proof',proof:{eventId:crypto.randomUUID(),operationId:intent.operationId,target:intent.target,
        account:'self',at:11,detail:'测试回执',result:'unknown',code}}
      reportTask(s,'pc',{...b,seq:1,event},12)
      const valid=scenario==='valid'
      assert.equal(s.operations![0].status,valid?'skipped':'unknown',scenario)
      assert.equal(o.stats.pendingQuota,valid?0:1,scenario)
      assert.equal(o.stats.followed,0)
    }
  })
  test(kind+' 未获本次消息回执时保留原操作，不能靠版本切换释放',()=>{
    const {s,o,b,intent}=prepare(kind)
    o.attempts[0].executorVersion='2.0.47-wintest'
    taskIntent(s,'pc',{...b,intent},10)
    const proof=(i:Intent,seq:number,extra:object)=>reportTask(s,'pc',{...b,seq,event:{type:'proof',proof:{
      eventId:crypto.randomUUID(),operationId:i.operationId,target:i.target,account:i.account,at:10+seq,detail:'隔离',...extra}}},15+seq)
    proof(intent,1,{result:'confirmed',relation:'followed'})
    const msg:Intent={...intent,operationId:crypto.randomUUID(),action:'message',relation:'followed',text:'一起交流行业信息'}
    taskIntent(s,'pc',{...b,intent:msg},16)
    proof(msg,2,{result:'unknown'})
    assert.equal(o.stats.unknownMessages,1)
    assert.equal(taskStatus(s,'pc',b,17).pending.length,1)
    proof(msg,3,{result:'unknown',code:'messageUnverified'})
    assert.equal(o.stats.unknownMessages,1)
    assert.equal(o.stats.sent,0)
  })
  test(kind+' 2.0.47 连续十个结果不明释放额度，去重仍有效，私信异常不跨目标累计',()=>{
    for(const agent of ['DSH','Hermes'] as const){
      const {s,o,b,intent}=prepare(kind)
      o.attempts[0].executorVersion='2.0.47-wintest'
      o.attempts[0].manual!.agent=agent
      let seq=0
      const reserve=(i:Intent)=>taskIntent(s,'pc',{...b,intent:i},10+seq)
      const send=(event:object)=>reportTask(s,'pc',{...b,seq:++seq,event},10+seq)
      const proof=(i:Intent,fields:object)=>send({type:'proof',proof:{eventId:crypto.randomUUID(),
        operationId:i.operationId,target:i.target,account:'self',detail:'隔离测试',at:11+seq,...fields}})
      const status=()=>taskStatus(s,'pc',b,10+seq)
      for(let n=0;n<10;n++){
        const candidate={...intent,target:'user'+n,operationId:crypto.randomUUID()}
        reserve(candidate)
        assert.equal(status().stats.pendingQuota,1)
        proof(candidate,{result:'unknown',code:'followUnverified'})
        assert.equal(status().stats.pendingQuota,0)
        assert.equal(status().progress?.newTargets,1)
        assert.deepEqual(status().pending,[])
        assert.throws(()=>reserve({...candidate,operationId:crypto.randomUUID()}))
        send({type:'diagnostic',kind:'chat',target:candidate.target,verified:false})
      }
      assert.equal(status().stats.skippedFollows,10)
      reserve(intent)
      proof(intent,{result:'confirmed',relation:'followed'})
      assert.deepEqual(status().allowed,['message'])
      const msg:Intent={...intent,action:'message',relation:'followed',text:'一起交流行业信息',operationId:crypto.randomUUID()}
      reserve(msg)
      proof(msg,{result:'unknown',code:'messageUnverified'})
      if(kind==='xhs_mutual')assert.equal(status().greetings?.remaining,9)
      assert.equal(status().stats.skippedMessages,1)
      assert.equal(status().stats.sent,0)
      assert.equal(status().stats.followed,1)
      assert.deepEqual(status().pending,[])
      assert.deepEqual(status().invitations,[])
      assert.throws(()=>reserve({...msg,operationId:crypto.randomUUID()}))
    }
  })
  test(kind+' 单目标复核不明只占一格，禁止重复关注及私信，允许续领',()=>{
    for(const agent of ['DSH','Hermes'] as const)for(const code of ['restrictedTarget','targetPageMissing','followUnverified','followReverted',undefined]) {
      const {s,o,b,intent}=prepare(kind)
      o.attempts[0].manual!.agent=agent
      o.task.limit=50
      const rules=o.policy!.rules.map(r=>r.body).join('')
      assert.match(rules,/review_follow/)
      assert.doesNotMatch(rules,/仍不明停本轮|无法恢复则停止本轮/)
      taskIntent(s,'pc',{...b,intent},2)
      reportTask(s,'pc',{...b,seq:1,event:{type:'proof',proof:{operationId:intent.operationId,eventId:crypto.randomUUID(),
        account:'self',target:'u',at:3,result:'unknown',detail:'复核未明',code}}},3)
      const r=taskStatus(s,'pc',b,4)
      assert.equal(r.progress?.newTargets,49)
      assert.equal(r.stats.pendingQuota,1)
      assert.equal(r.pending.length,1)
      assert.equal(r.invitations.length,0)
      assert.deepEqual(r.allowed,['follow'])
      const next={...intent,operationId:crypto.randomUUID()}
      assert.throws(()=>reserveOperation(s,o,next,5))
      assert.throws(()=>reserveOperation(s,o,{...next,action:'message',relation:'followed',text:'一起交流行业信息'},5))
      endRound(o,'temporary','技术中断',6)
      assert.equal(o.status,'recovering')
      assert.ok(nextManualAttempt(o,7))
    }
  })
  test(kind+' 最后一格未决只禁止新增，已确认对象仍可发首信，原操作补证只重算一次',()=>{
    for(const ok of [true,false]) {
      const {s,o,b,intent}=prepare(kind)
      o.task.limit=2
      let seq=0
      const reserve=(i:Intent)=>taskIntent(s,'pc',{...b,intent:i},10+seq)
      const proof=(i:Intent,fields:object)=>reportTask(s,'pc',{...b,seq:++seq,event:{type:'proof',proof:{
        eventId:crypto.randomUUID(),operationId:i.operationId,target:i.target,account:'self',detail:'隔离测试',at:10+seq,...fields}}},10+seq)
      const good={result:'confirmed',relation:'followed'}
      const pending={...intent,target:'v',operationId:crypto.randomUUID()}
      reserve(intent)
      proof(intent,good)
      reserve(pending)
      proof(pending,{result:'unknown',code:'followUnverified'})
      const status=()=>taskStatus(s,'pc',b,20)
      assert.deepEqual(status().allowed,['message'])
      assert.equal(status().progress?.newTargets,0)
      assert.throws(()=>reserve({...intent,target:'w',operationId:crypto.randomUUID()}))
      const msg:Intent={...intent,action:'message',relation:'followed',text:'一起交流行业信息',operationId:crypto.randomUUID()}
      reserve(msg)
      proof(msg,{result:'confirmed',text:msg.text,outgoing:true,receiptId:kind==='dy_mutual'?'123':'self.u.abc'})
      assert.equal(o.stats.sent,1)
      assert.deepEqual(status().allowed,[])
      proof(pending,ok?good:{result:'failed',relation:'unfollowed'})
      assert.equal(o.stats.pendingQuota,0)
      assert.equal(o.stats.followed,ok?2:1)
      assert.equal(status().progress?.newTargets,ok?0:1)
      assert.deepEqual(status().allowed,ok?['message']:['follow'])
      assert.throws(()=>reserve({...pending,operationId:crypto.randomUUID()}))
    }
  })
}
for(const kind of ['dy_comment','dy_comment_dm'] as const) {
  test(kind+' 页面故障次数只作提示，真实身份与平台风险仍能停写',()=>{
    const {s,b,o}=prepare(kind)
    const action=kind==='dy_comment'?'comment':'message'
    const fault=kind==='dy_comment'?'reply':'chat'
    for(let i=1;i<=4;i++) reportTask(s,'pc',{...b,seq:i,event:{type:'diagnostic',kind:fault,target:'u'+i,verified:false}},i+1)
    const state=taskStatus(s,'pc',b,7)
    assert.deepEqual(state.allowed,[action])
    assert.ok(state.progress?.advisories?.includes(fault))
    assert.equal(state.progress?.canWrite,true)
    assert.equal(o.status,'running')
    handleIncident(o,'platform','本方账号受限',8)
    assert.equal(o.status,'stopped')
    assert.deepEqual(taskStatus(s,'pc',b,9).allowed,[])
  })
  test(kind+' 新单未达标默认保留续领，主动结束渠道必须明确表达',()=>{
    for(const roundOnly of [undefined,true,false]) {
      const {s,o,b}=prepare(kind)
      o.dyGenerated=true
      o.dyStage={index:0,mode:kind==='dy_comment'?'comment_dm':'dm_comment'}
      const {result}=reportTask(s,'pc',{...b,seq:1,event:{type:'end',cause:'finish',message:'本轮结束',roundOnly}},3)
      assert.equal(result.status,roundOnly===false?'partial':'waiting')
      assert.equal(!!result.nextAttempt,roundOnly!==false)
      assert.equal(o.dyStage.completed,roundOnly===false)
      assert.equal(result.roundEnded,true)
      assert.equal(result.control,undefined)
      assert.deepEqual(result.allowed,[])
    }
  })
  test(kind+' 达标后中断允许恢复交接，恢复不增加可发送人数',()=>{
    const {s,o,b}=prepare(kind)
    o.dyGenerated=true
    o.dyStage={index:0,mode:kind==='dy_comment'?'comment_dm':'dm_comment'}
    o.stats.sent=o.task.limit
    endRound(o,'temporary','技术中断',3)
    const state=taskStatus(s,'pc',b,4)
    assert.equal(state.status,'recovering')
    assert.ok(state.nextAttempt)
    assert.equal(state.channel?.awaitingHandoff,true)
    assert.equal(state.channel?.available,0)
    assert.equal(o.dyStage.completed,false)
  })
  test(kind+' 主动结束渠道、结束本轮与临时中断分别结算',()=>{
    const stage=()=>{
      const {o}=prepare(kind)
      o.dyStage={index:0,mode:kind==='dy_comment'?'comment_dm':'dm_comment'}
      return o
    }
    const done=stage()
    endRound(done,'finish','未发现其他合适客户',3)
    assert.equal(done.status,'partial')
    assert.equal(done.dyStage?.completed,true)
    const more=stage()
    endRound(more,'finish','只结束本轮',3,true)
    assert.equal(more.status,'waiting')
    assert.ok(nextManualAttempt(more,4))
    assert.equal(more.dyStage?.completed,false)
    for(const cause of ['temporary','failure','pause','review','stop'] as const) {
      const order=stage()
      order.stats.sent=order.task.limit
      endRound(order,cause,'非正常交接',3)
      assert.equal(order.dyStage?.completed,false)
    }
    const identity=stage()
    identity.attempts[0].identityReview=true
    endRound(identity,'finish','暂时未读到身份',3)
    assert.equal(identity.status,'paused')
    assert.equal(identity.dyStage?.completed,false)
    const pending=stage()
    pending.stats.pendingQuota=pending.stats.unresolved=1
    endRound(pending,'finish','尚未核实',3)
    assert.equal(pending.status,'review')
    assert.equal(pending.dyStage?.completed,false)
  })
}
test('抖音未决占满额度后只读补证，不能继续新增或自动交接',()=>{
  const {s,b,o,noteId}=parallelComments()
  const operationId=crypto.randomUUID()
  taskIntent(s,'pc',{...b,intent:{operationId,action:'comment',account:'self',profile:'P',noteId,commentId:'c',
    target:'visitor',recipient:'访客',text:'请问您主要跑哪条线路？',reason:'经营车队',
    context:{noteTitle:'运输',nickname:'访客',commentText:'有40台挂车'}}},3)
  reportTask(s,'pc',{...b,seq:2,event:{type:'proof',proof:{operationId,eventId:crypto.randomUUID(),account:'self',
    target:'visitor',at:4,result:'unknown',detail:'平台未显示正式编号'}}},5)
  const state=taskStatus(s,'pc',b,6)
  assert.equal(o.stats.uncertain,0)
  assert.equal(state.progress?.available,0)
  assert.equal(state.pending.length,1)
  assert.deepEqual(state.allowed,[])
  assert.equal(o.status,'running')
})
test('双平台会话、收件人、入口及回执诊断只限制私信，不扩大授权',()=>{
  for(const kind of ['dy_mutual','xhs_mutual'] as const)for(const agent of ['DSH','Hermes'] as const)for(const key of ['chat','recipient','control','receipt']){
    const {s,o,b}=prepare(kind)
    o.attempts[0].manual!.agent=agent
    o.attempts[0].executorVersion='2.0.16-wintest'
    o.attempts[0].faults={[key]:['u','v','w']}
    assert.deepEqual(taskStatus(s,'pc',b,3).allowed,['follow'])
    o.hold='风险'
    assert.deepEqual(taskStatus(s,'pc',b,3).allowed,[])
  }
})
for(const kind of ['dy_mutual','xhs_mutual'] as const)for(const agent of ['DSH','Hermes'] as const)
test(kind+' '+agent+' 原轮乱序补证按原操作解除继承的回执故障',()=>{
  const {s,o,b,intent}=prepare(kind)
  const first=o.attempts[0]
  first.manual!.agent=agent
  first.executorVersion='2.0.36-wintest'
  o.task.limit=4
  let seq=0
  const send=(event:unknown)=>reportTask(s,'pc',{...b,seq:++seq,event},20+seq)
  const proof=(i:Intent,fields:object)=>send({type:'proof',proof:{eventId:crypto.randomUUID(),operationId:i.operationId,
    target:i.target,account:'self',detail:'隔离回执',at:20+seq,...fields}})
  const messages:Intent[]=[]
  for(const target of ['u','v','w','next']){
    const f={...intent,operationId:crypto.randomUUID(),target}
    taskIntent(s,'pc',{...b,intent:f},20+seq)
    proof(f,{result:'confirmed',relation:'followed'})
    if(target==='next')break
    const m:Intent={...f,action:'message',operationId:crypto.randomUUID(),relation:'followed',text:'一起交流行业信息'}
    taskIntent(s,'pc',{...b,intent:m},20+seq)
    proof(m,{result:'unknown',text:m.text})
    messages.push(m)
    send({type:'diagnostic',target,kind:'receipt',verified:false})
  }
  const next={...b,attempt:crypto.randomUUID()}
  const current={...structuredClone(first),id:next.attempt,receipts:[]}
  first.status='failed'
  first.manual!.phase='failed'
  first.manual!.nextAttempt=next.attempt
  o.attempts.push(current)
  assert.deepEqual(taskStatus(s,'pc',next,50).allowed,[])
  const confirmed=(m:Intent)=>({result:'confirmed',outgoing:true,text:m.text,receiptId:kind==='dy_mutual'?String(10000+m.target.charCodeAt(0)):'self.'+m.target+'.abc'})
  proof(messages[2],confirmed(messages[2]))
  assert.deepEqual(current.faults?.receipt,['u','v'])
  proof(messages[1],{result:'failed',observed:'rejected',code:'recipientRejected',outgoing:true,text:messages[1].text})
  assert.deepEqual(current.faults?.receipt,['u'])
  proof(messages[0],{result:'unknown',text:messages[0].text})
  assert.deepEqual(current.faults?.receipt,['u'])
  if(kind==='dy_mutual'){
    proof(messages[0],confirmed(messages[2]))
    assert.deepEqual(current.faults?.receipt,['u'])
  }
  proof(messages[0],confirmed(messages[0]))
  assert.deepEqual(current.faults?.receipt,[])
  assert.equal(o.stats.unknownMessages,0)
  assert.deepEqual(taskStatus(s,'pc',next,60).allowed,['message'])
})
for(const kind of ['dy_mutual','xhs_mutual'] as const)test(kind+' 关注后登录资料待复核冻结本单，原轮核实后仍保留占额',()=>{
  const {s,o,b,intent}=prepare(kind)
  o.task.limit=50
  taskIntent(s,'pc',{...b,intent},20)
  const r=reportTask(s,'pc',{...b,seq:1,event:{type:'proof',proof:{eventId:crypto.randomUUID(),
    operationId:intent.operationId,account:'self',target:'u',at:21,detail:'身份待核',result:'unknown',code:'followIdentityPending'}}},21).result
  assert.equal(r.status,'running')
  assert.ok(r.identityReview && !r.allowed.length)
  assert.throws(()=>taskIntent(s,'pc',{...b,intent:{...intent,target:'v',operationId:crypto.randomUUID()}},22))
  const restored=reportTask(s,'pc',{...b,seq:2,event:{type:'progress',identityReview:false,message:'原账号核实一致'}},23).result
  assert.equal(restored.stats.pendingQuota,1)
  assert.equal(restored.progress?.newTargets,49)
  assert.deepEqual(restored.allowed,['follow'])
  assert.throws(()=>taskIntent(s,'pc',{...b,intent:{...intent,operationId:crypto.randomUUID()}},24))
})
test('互关三笔回执异常仅暂停首信，服务端核对原操作关联和正式编号后恢复',()=>{
  const {s,o,b,intent}=prepare('xhs_mutual')
  const a=o.attempts[0]
  a.executorVersion='2.0.16-wintest'
  o.task.limit=5
  let seq=0
  const send=(event:unknown)=>reportTask(s,'pc',{...b,seq:++seq,event},20+seq)
  const proof=(i:Intent,fields:object)=>send({type:'proof',proof:{eventId:crypto.randomUUID(),
    operationId:i.operationId,target:i.target,account:'self',detail:'测试回执',at:20+seq,...fields}})
  const reserve=(i:Intent)=>taskIntent(s,'pc',{...b,intent:i},20+seq)
  const status=()=>taskStatus(s,'pc',b,20+seq)
  const follow={...intent,noteId:'note',commentId:'c'}
  reserve(follow)
  proof(follow,{result:'confirmed',relation:'followed'})
  const message:Intent={...follow,action:'message',relation:'followed',operationId:crypto.randomUUID(),text:'一起交流行业信息'}
  reserve(message)
  proof(message,{result:'unknown'})
  for(const target of ['u','v','w'])send({type:'diagnostic',target,kind:'receipt',verified:false})
  assert.deepEqual(status().allowed,['follow'])
  a.executorVersion='2.0.15-wintest'
  assert.deepEqual(status().allowed,['follow'])
  a.executorVersion='2.0.16-wintest'
  const next={...intent,target:'new',operationId:crypto.randomUUID()}
  reserve(next)
  proof(next,{result:'confirmed',relation:'followed'})
  assert.throws(()=>reserve({...message,target:'new',operationId:crypto.randomUUID()}),/连续异常/)
  const ok={result:'confirmed',outgoing:true,text:message.text,receiptId:'self.u.abc'}
  for(const bad of [{receiptId:'1798505321868-abcdefgh'},{receiptId:'self.v.abc'},{noteId:'other'},{text:'另一条'},{outgoing:false}]){
    proof(message,{...ok,...bad})
    assert.equal(o.stats.sent,0)
    assert.deepEqual(status().allowed,['follow'])
  }
  proof(message,ok)
  assert.equal(o.stats.sent,1)
  assert.ok(status().allowed.includes('message'))
  assert.equal(s.operations?.find(r=>r.id===message.operationId)?.evidence.at(-1)?.commentId,'c')
  assert.throws(()=>reserve({...message,operationId:crypto.randomUUID()}))
})
test('Hermes 仅互关临时故障可自动接续，临近过期、保护及其他模板不能接续',()=>{
  for(const kind of ['dy_mutual','xhs_mutual','dy_comment','xhs_comment_dm'] as const){
    for(const flag of ['deadline','quotaUnknown','hold','cap','normal']){
      const {o}=prepare(kind)
      o.attempts[0].manual!.agent='Hermes'
      if(flag==='quotaUnknown')o.stats.quotaUnknown=1
      if(flag==='hold')o.hold='用户暂停'
      if(flag==='cap')o.policy!.limits.maxRecoveries=0
      endRound(o,'temporary','网络故障',flag==='deadline'?o.deadline-1000:5)
      assert.equal(o.status==='recovering',kind.endsWith('mutual') && flag==='normal')
    }
  }
})
test('DSH 最多自动续领三次，身份异常停止，互关主页或作者失败持续跳过',()=>{
  for(const n of [0,1,2,3]) {
    const {o}=prepare()
    o.recoveries=n
    endRound(o,'temporary','技术异常',2)
    assert.equal(o.status,n===3?'waiting':'recovering')
  }
  for(const maxRecoveries of [0,1,2]) {
    const {o}=prepare()
    o.policy!.limits.maxRecoveries=maxRecoveries
    o.recoveries=maxRecoveries
    endRound(o,'temporary','已到本单上限',2)
    assert.equal(o.status,'waiting')
    assert.match(o.message,/自动续领已达上限/)
  }
  for(const k of ['author','home'] as const){
    const {o}=prepare()
    for(let i=0;i<2;i++)handleIncident(o,k,'异常',2)
    assert.equal(o.status,'running')
    handleIncident(o,k,'异常',3)
    assert.equal(o.status,'running')
    assert.equal(o.failures?.[k],3)
  }
  const {o}=prepare()
  handleIncident(o,'identity','身份变化',2)
  assert.equal(o.status,'stopped')
})
for(const kind of ['dy_mutual','xhs_mutual'] as const) {
  test(kind+' 连续六个主页及六个作者失败，重复对象不重试，第七人仍可关注',async()=>{
    const {s,o,b}=prepare(kind)
    o.task.limit=50
    o.deadline=Date.now()+60000
    o.attempts[0].executorVersion='2.0.19-wintest'
    const notes=Array.from({length:6},(_,i)=>({note_id:'note'+i}))
    const candidates=Array.from({length:7},(_,i)=>({id:'user'+i}))
    let seq=0,homes=0,authors=0
    const now=Date.now()
    o.start=now-1
    s.devices[0].lastSeen=now
    const port:Port={binding:b,order:o,signal:new AbortController().signal,local:()=>{},
      check:async()=>taskStatus(s,'pc',b),journal:{begin:()=>({arm(){},result(){}})} as unknown as Port['journal'],
      report:async event=>reportTask(s,'pc',{...b,seq:++seq,event}).result,
      reserve:async intent=>taskIntent(s,'pc',{...b,intent}),
      tool:async(op:string,args:Result={})=>{
        const step=args.step||op
        if(step==='check')return {ok:true,self_user_id:'self'}
        if(step==='open_note'){authors++;throw new ActionFailure('authorUnknown')}
        if(step==='open_home') {
          homes++
          if(args.target!=='user6')throw new ActionFailure('profileLoadFailed')
          return {ok:true,target:args.target,label:'p2',nickname:'同行',relation:'unfollowed'}
        }
        if(step==='follow_home'||step==='follow')return {ok:true,target:args.target,after:'followed'}
        return {ok:true,notes,candidates}
      }}
    const tools=new TaskTools(port)
    await tools.execute('check',{})
    await tools.execute('search',{keyword:'行业',tab:'general'})
    await tools.execute('scan',{})
    for(const {note_id:noteId} of notes) assert.ok((await tools.execute('open_note',{noteId})).skipWork)
    await assert.rejects(tools.execute('open_note',{noteId:'note0'}))
    assert.equal(authors,6)
    await tools.execute('search',{keyword:'行业',tab:'user'})
    await tools.execute('scan',{})
    const open=(target:string)=>tools.execute('open_home',{target,source:'用户搜索'})
    for(let n=0;n<6;n++) {
      const res=await open('user'+n)
      assert.ok(res.skipTarget && res.continueNext)
      if(n>=2)assert.ok(res.suggestion)
    }
    await assert.rejects(open('user0'))
    assert.equal(homes,12)
    assert.deepEqual(o.failures,{home:6,author:6})
    assert.equal(o.attempts[0].unavailable?.length,12)
    assert.equal((await port.check()).progress?.newTargets,50)
    await open('user6')
    await tools.execute('follow',{target:'user6',reason:'行业相关'})
    assert.equal(o.stats.followed,1)
    assert.equal(o.status,'running')
    assert.equal(o.failures?.home,0)
    assert.equal(o.attempts.length,1)
  })
}
test('发布后不可修改，不改变在途快照，归档后停止固定引用',()=>{
  const {s,o}=prepare()
  const definition={title:'单条限制',category:'content',scope:{layer:'template',kind:o.task.kind},
    nature:'enforced',limits:{maxLength:50},body:'单条不超过五十字',change:'初版'}
  const p=editPolicy(s,{op:'save',definition},'管理')
  const id=p.id
  assert.equal(composePolicy(s,o.task,true).limits.maxLength,300)
  editPolicy(s,{op:'publish',id,revision:1},'管理')
  assert.equal(composePolicy(s,o.task,true).limits.maxLength,50)
  assert.equal(o.policy?.limits.maxLength,300)
  assert.throws(()=>editPolicy(s,{op:'save',id,revision:2,definition},'管理'))
  editPolicy(s,{op:'archive',id,revision:2},'管理')
  assert.throws(()=>composePolicy(s,{...o.task,policyIds:[id]},true))
})

for (const finish of ['skip','message']) test('小红书评论私信待办阻止提前完成，接续 '+finish+' 后可完成',()=>{
  const {s,o,b,intent}=prepare('xhs_comment_dm')
  o.project.description='企业办公空间租赁'
  const context={noteTitle:'作品',nickname:'作者',commentText:'想了解'}
  const first='我们有办公空间出租，想了解吗？'
  const review={need:'想了解',offer:'办公空间',next:'想了解吗？'}
  const noteId='a'.repeat(24),follow={...intent,noteId,commentId:'abc',context,review,draft:first}
  const send=(seq:number,event:object)=>reportTask(s,'pc',{...b,seq,event},seq+4)
  send(1,{type:'read',key:noteId,summary:'已阅读'})
  taskIntent(s,'pc',{...b,intent:follow},5)
  send(2,{type:'proof',proof:{operationId:follow.operationId,eventId:crypto.randomUUID(),target:'u',account:'self',at:6,detail:'已确认',result:'confirmed',relation:'followed'}})
  const process=(seq:number,state?:string)=>send(seq,{type:'processed',noteId,state,reason:'核实进度',comments:1})
  for(const state of ['done','empty',undefined]) assert.throws(()=>process(3,state),/待发首信|明确作品/)
  process(3,'partial')
  assert.equal(o.surveys?.[noteId].state,'partial')
  assert.equal(s.xhsDmHistory?.p?.includes(noteId)??false,false)
  assert.ok(taskStatus(s,'pc',b,8).allowed.includes('message'))
  if(finish==='skip') send(4,{type:'skip',followId:follow.operationId,reason:'用户明确拒绝'})
  else {
    const message={...follow,draft:undefined,action:'message',relation:'followed',text:first,operationId:crypto.randomUUID()}
    taskIntent(s,'pc',{...b,intent:message},8)
    send(4,{type:'proof',proof:{operationId:message.operationId,eventId:crypto.randomUUID(),target:'u',account:'self',at:8,detail:'已发送',result:'confirmed',outgoing:true,receiptId:'self.u.receipt-1',text:message.text,noteId,commentId:follow.commentId,
      comment:{noteTitle:'作品',nickname:'作者',commentText:'想了解'}}})
    assert.equal(o.stats.sent,1)
  }
  process(5,'done')
  process(5,'done')
  assert.throws(()=>process(6,'technical'),/不能降为未完成/)
  assert.deepEqual(s.xhsDmHistory?.p,[noteId])
  assert.equal(taskStatus(s,'pc',b,10).invitations.length,0)
})

test('短时钟偏差只校正业务时间，原包和指纹可重放，越界时间留在待核实',()=>{
  for(const offset of [-5000,5000,60001,-60001]){
    const {s,b,intent}=prepare()
    const now=100000
    s.devices[0].lastSeen=now
    taskIntent(s,'pc',{...b,intent},now)
    const proof={eventId:crypto.randomUUID(),operationId:intent.operationId,account:'self',target:'u',
      result:'confirmed',relation:'followed',detail:'现场核实',at:now+offset}
    const packet={...b,seq:1,event:{type:'proof',proof}}
    const op=s.operations![0]
    if(Math.abs(offset)>60000){
      assert.throws(()=>reportTask(s,'pc',packet,now),/证据时间/)
      assert.equal(op.status,'pending')
      assert.equal(taskStatus(s,'pc',b,now).seq,0)
      continue
    }
    reportTask(s,'pc',packet,now)
    reportTask(s,'pc',packet,now+10000)
    assert.equal(op.evidence.length,1)
    assert.equal(op.evidence[0].at,now+offset)
    assert.equal(op.evidence[0].effectiveAt,now)
    assert.equal(s.mutualRecords![0].followAt,now)
    const relation={type:'relation',target:'u',state:'yes',at:now+800}
    reportTask(s,'pc',{...b,seq:2,event:relation},now+200)
    assert.equal(s.mutualRecords![0].checkedAt,now+200)
    assert.throws(()=>reportTask(s,'pc',{...b,seq:3,event:{...relation,at:now+70000}},now+200),/采集时间/)
    assert.throws(()=>reportTask(s,'pc',{...packet,event:{type:'proof',proof:{...proof,at:now}}},now),/序号/)
  }
})

for(const mode of ['跨轮复核','跨单补证','纠正'])test(mode+'保留原始证据时间，只在 60 秒内夹紧业务时间',()=>{
  for(const offset of [-60001,-60000,-500,500,60000,60001]){
    const {s,o,b,intent}=prepare()
    const start=100000,now=start+1000
    s.devices[0].lastSeen=start
    taskIntent(s,'pc',{...b,intent},start)
    const base={operationId:intent.operationId,account:'self',target:'u'}
    reportTask(s,'pc',{...b,seq:1,event:{type:'proof',proof:{...base,eventId:crypto.randomUUID(),
      at:start,result:'unknown',detail:'关注待核实'}}},start)
    const op=s.operations![0]
    const binding={...b,seq:2}
    if(mode!=='纠正'){
      const next=prepare().o
      binding.attempt=next.attempts[0].id=crypto.randomUUID()
      binding.seq=1
      o.attempts[0].status='failed'
      if(mode==='跨轮复核')o.attempts.push(next.attempts[0])
      else {
        binding.id=next.id='other'
        s.orders.push(next)
      }
    }
    const rawAt=(offset<0?start:now)+offset
    const event={type:'proof',correction:mode==='纠正'?'核实原关注结果':undefined,proof:{...base,
      eventId:crypto.randomUUID(),at:rawAt,result:'confirmed',relation:'followed',detail:'已确认关注'}}
    const packet={...binding,event}
    if(Math.abs(offset)>60000){
      assert.throws(()=>reportTask(s,'pc',packet,now),/证据时间异常/)
      assert.equal(op.evidence.length,1)
      assert.equal(op.status,'unknown')
      continue
    }
    assert.throws(()=>reportTask(s,'pc',packet,start-1),/证据时间异常/)
    assert.equal(reportTask(s,'pc',packet,now).result.accepted,'confirmed')
    assert.equal(op.evidence.length,2)
    assert.equal(op.evidence[1].at,rawAt)
    assert.equal(op.evidence[1].effectiveAt,offset<0?start:now)
  }
})

for(const mode of ['stop','accepted','retry','crash','splice','rejectSplice'])
  test('回执对账保留原包与防重锁 · '+mode,async t=>{
    const folder=realpathSync.native(mkdtempSync(join(tmpdir(),'beacon-review-')))
    t.after(()=>rmSync(folder,{recursive:true,force:true}))
    const {s,b,intent,o}=prepare()
    const now=Date.now(),ctx={agent:'DSH',session:'original',cwd:folder}
    b.owner=o.attempts[0].manual!.owner=digestKey(JSON.stringify(['DSH','original',null,null,null]))
    o.deadline=now+600000
    s.devices[0].lastSeen=now
    const journal=new OperationJournal(folder)
    const row=journal.begin(o,b,intent)
    row.arm(taskIntent(s,'pc',{...b,intent},now))
    const proof={operationId:intent.operationId,eventId:crypto.randomUUID(),account:'self',target:'u',
      result:'confirmed' as const,relation:'followed' as const,at:now,detail:'目标已关注'}
    const packet=taskEvent.parse({...b,seq:1,event:{type:'proof',proof}})
    if(mode!=='crash')row.result(proof)
    const other={id:'other',attempt:'other'}
    const state:any={inbox:[{protocol:2,manual:{owner:b.owner,agent:'DSH',phase:'running',seq:0,stats:{}},
      workspace:{orderId:b.id,attemptId:b.attempt},profile:'P',projectDir:folder,mutual:true,deadline:o.deadline}],
      outbox:mode==='crash'?[]:[packet,other]}
    let saved='',lookups=0
    const reports:any[]=[]
    const agent:any={folder,state,log(){},save(){saved=JSON.stringify(agent.state)},
      request:async(path:string,input:any)=>{
        if(path.endsWith('/lookup')){lookups++;return lookupIntent(s,'pc',input,now+20)}
        if(path.endsWith('/status'))return taskStatus(s,'pc',input,now+30)
        assert.ok(path.endsWith('/report'),path)
        reports.push(structuredClone(input))
        if(mode==='splice'||mode==='rejectSplice')agent.state.outbox.shift()
        if(mode==='retry' && reports.length<4){
          if(reports.length===1)throw Error('网络超时')
          if(reports.length===2)throw Object.assign(Error('未知错误'),{status:400,rejected:true})
          reportTask(s,'pc',input,now+40)
          throw Object.assign(Error('响应丢失'),{status:503})
        }
        if(['stop','accepted','rejectSplice'].includes(mode) && input.event.type==='proof')
          throw Object.assign(Error('确定拒收'),{status:400,rejected:true,proofRejected:true})
        return reportTask(s,'pc',input,now+40).result
      }}
    let desk=new ManualDesk(agent)
    desk.recover()
    await desk.flush()
    if(mode==='crash'){
      assert.equal(reports[0].event.proof.at,now+20)
      assert.equal(reports[0].event.proof.result,'unknown')
      assert.equal(journal.pending().length,0)
      return
    }
    if(mode==='retry'){
      for(let n=0;n<3;n++)await desk.flush()
      assert.deepEqual(reports,[packet,packet,packet,packet])
      assert.equal(s.operations![0].evidence.length,1)
      assert.equal(journal.pending().length,0)
    }
    assert.deepEqual(agent.state.outbox,[other])
    if(['splice','retry'].includes(mode))return
    assert.deepEqual(agent.state.receiptReview[0].packet,packet)
    agent.state=JSON.parse(saved)
    desk=new ManualDesk(agent)
    desk.recover()
    await desk.flush()
    await desk.flush()
    assert.equal(reports.length,1)
    assert.equal(lookups,0)
    assert.equal(journal.pending().length,1)
    const ref={orderId:b.id,attemptId:b.attempt}
    const status=()=>desk.call('beacon_task_status',ref,ctx) as Promise<any>
    const frozen=await status()
    assert.ok(frozen.receiptReview && !frozen.allowed.length && !frozen.continued)
    await assert.rejects(desk.call('beacon_task_ego',{...ref,op:'follow'},ctx),/拒收/)
    await assert.rejects(desk.call('beacon_task_interrupt',{...ref,cause:'temporary'},ctx),/拒收/)
    if(mode==='stop'){
      desk.stop(b.id,'pause')
      await new Promise(resolve=>setImmediate(resolve))
      for(let i=0;i<2;i++)assert.equal(await desk.flush(),'证据被拒收，请在原轮对账')
      assert.deepEqual(reports,[packet])
      assert.deepEqual(agent.state.outbox,[other])
    }
    if(mode==='accepted'){
      reportTask(s,'pc',packet,now+40)
      assert.equal((await status()).receiptReview,false)
      assert.equal(journal.pending().length,0)
      assert.equal(agent.state.receiptReview.length,0)
    }else{
      reportTask(s,'pc',{...b,seq:1,event:{type:'progress',message:'原轮有新状态'}},now+41)
      agent.state.inbox[0].manual.seq=99
      await desk.call('beacon_task_interrupt',{...ref,cause:'stop'},ctx)
      assert.equal(reports.at(-1).seq,2)
      assert.equal(reports.at(-1).event.cause,'stop')
      assert.equal(o.status,'stopped')
      assert.equal(s.operations![0].status,'pending')
      assert.deepEqual(agent.state.receiptReview[0].packet,packet)
      assert.equal(journal.pending().length,1)
    }
    assert.equal(journal.protection(o,intent.target).follow,'protected')
  })

test('非互关原轮快速复查残留 Profile，纯通信超时收尾不产生身份事故',async t=>{
  const folder=realpathSync.native(mkdtempSync(join(tmpdir(),'beacon-probe-')))
  t.after(()=>rmSync(folder,{recursive:true,force:true}))
  const s=emptyState()
  s.deliveryOnly=true
  const version='test'
  s.components.push({version,active:true,taskProtocol:2,taskWorkspace:true,published:s.now,files:['dy-inbox.js','dy-notices.js']})
  s.devices.push({id:'pc',version,component:version,canDeliver:true,canWorkspace:true,taskProtocol:2,lastSeen:s.now,
    profiles:['A'],profileProbe:'ok',paused:false,autoUpdate:true,bots:[],env:{},name:'pc',os:'Windows',group:''})
  command(s,{op:'project',project:{name:'客户',purpose:'acquisition',accounts:[{platform:'抖音',profile:'A',account:'selfA',deviceId:'pc'}]}})
  command(s,{op:'task',task:{kind:'dy_inbox',name:'只读',projectId:s.projects[0].id,params:{}}})
  command(s,{op:'run',taskId:s.tasks[0].id})
  const d=claim(s,'pc')!,attempt=d.attempts[0].id
  report(s,'pc',{id:d.id,attempt,seq:1,step:0,status:'waiting',message:'收单'})
  const cwd=join(folder,d.workDir!)
  mkdirSync(cwd,{recursive:true})
  const item=saveDelivery(d,prepareRun({cwd,orderId:d.id,taskId:d.task.id},attempt),cwd,version)
  const agent:any={folder,version,config:{},state:{inbox:[item],outbox:[]},save(){},log(){},ensure:async()=>'',
    request:async(path:string,input:any)=>{
      if(path.endsWith('/claim'))return structuredClone(manualClaim(s,'pc',input))
      if(path.endsWith('/status'))return taskStatus(s,'pc',input)
      if(path.endsWith('/report'))return reportTask(s,'pc',input).result
      return {}
    }}
  const desk=new ManualDesk(agent)
  desk.recover()
  let calls=0,waits=0
  desk.makeTool=async()=>async op=>{
    assert.equal(op,'check')
    calls++
    throw new ActionFailure('technicalTimeout')
  }
  const call=(action:string,args={})=>desk.call('beacon_task_'+action,{orderId:d.id,attemptId:attempt,...args},
    {agent:'Hermes',session:'session',cwd}) as Promise<any>
  await call('claim')
  // 本机的失败探测先于中台收到的心跳，同样应冻结。
  agent.env={profiles:['A'],profileProbe:'invalid'}
  desk.profileDelay=async()=>{waits++;assert.equal(agent.lastProbe,0);agent.env.profileProbe='ok'}
  const failed=await call('ego',{op:'check'})
  assert.equal(failed.interruption,'checkTransport')
  assert.equal(waits,1)
  assert.equal(calls,2)
  assert.ok(!failed.identityReview && !failed.allowed.length)
  await call('finish',{message:'通信失败'})
  assert.ok(!s.orders[0].hold && !s.orders[0].attempts[0].identityReview)
  assert.equal(s.orders[0].attempts.length,1)
  assert.equal(s.orders[0].status,'paused')
  await desk.timings.flush()
})

test('重启后清理按有摘要的收单账号隔离坏回执，摘要异常保留原目录',t=>{
  const folder=realpathSync.native(mkdtempSync(join(tmpdir(),'beacon-owner-')))
  t.after(()=>rmSync(folder,{recursive:true,force:true}))
  const {o,b,intent}=prepare()
  new OperationJournal(folder).begin(o,b,intent)
  const path=join(folder,'receipts','operations',intent.operationId+'.json')
  writeFileSync(path,'{')
  const inbox=['same','different','tampered'].map(id=>{
    const w=prepareRun({taskId:o.task.id,orderId:id,cwd:folder},id)
    const order={...o,id,policy:undefined,account:{...o.account,profile:'Q',account:id==='same'?intent.account:id}}
    const item=saveDelivery(order,w,folder,'test')
    if(id==='tampered')writeFileSync(join(w.runDir,'task.json'),'{}')
    return item
  })
  const state={inbox,outbox:[]}
  const desk=new ManualDesk({folder,state,save(){},log(){}} as any)
  desk.recover()
  desk.sync([],[],inbox.map(item=>item.workspace.orderId))
  assert.deepEqual(state.inbox.map(item=>item.workspace.orderId),['same','tampered'])
  assert.equal(readFileSync(path,'utf8'),'{')
})

for(const kind of ['dy_mutual','xhs_mutual'] as const)for(const agent of ['DSH','Hermes'] as const){
  test(kind+' '+agent+' 回退按原操作计数，成功清零、重复不计，第三次只结束当前单',()=>{
    const {s,o,b,intent}=prepare(kind)
    const a=o.attempts[0]
    a.executorVersion='2.0.48-wintest'
    a.manual!.agent=agent
    o.task.limit=50
    const other=structuredClone(o)
    other.id='other'
    other.account.account='other'
    s.orders.push(other)
    let seq=0
    const submit=(proof:object)=>{
      const i={...intent,operationId:crypto.randomUUID(),target:'user'+seq}
      taskIntent(s,'pc',{...b,intent:i},10+seq)
      const event={type:'proof',proof:{eventId:crypto.randomUUID(),operationId:i.operationId,
        target:i.target,account:i.account,at:11+seq,detail:'隔离验证',...proof}}
      const body={...b,seq:++seq,event}
      const result=reportTask(s,'pc',body,10+seq).result
      assert.deepEqual(reportTask(s,'pc',body,10+seq).result.followRollbacks,result.followRollbacks)
      return result
    }
    const rollback=kind==='dy_mutual'?{result:'unknown',code:'followUnverified',followRollback:'divergent'}:
      {result:'failed',relation:'unfollowed',followRollback:'reverted'}
    a.executorVersion='2.0.47-wintest'
    assert.equal(submit(rollback).followRollbacks,undefined)
    a.executorVersion='2.0.48-wintest'
    assert.equal(submit(rollback).followRollbacks?.consecutive,1)
    assert.equal(submit({result:'confirmed',relation:'followed'}).followRollbacks?.consecutive,0)
    assert.equal(submit(rollback).followRollbacks?.consecutive,1)
    for(const code of ['followUnverified','targetPageMissing','restrictedTarget']){
      assert.equal(submit({result:'unknown',code,detail:'followReverted 关注回退'}).followRollbacks?.total,2)
    }
    assert.ok(submit(rollback).allowed.includes('follow'))
    const end=submit(rollback)
    assert.equal(end.status,'stopped')
    assert.match(end.message,/连续 3 次关注操作出现回退，本单累计 4 次/)
    assert.equal(end.followRollbacks?.divergent,kind==='dy_mutual'?4:0)
    assert.ok(end.followRollbacks?.ended)
    assert.deepEqual(end.allowed,[])
    assert.equal(end.nextAttempt,undefined)
    assert.equal(end.stats.followed,1)
    assert.equal(end.stats.pendingQuota,0)
    assert.equal(o.hold,undefined)
    assert.equal(other.status,'running')
    assert.throws(()=>taskIntent(s,'pc',{...b,intent},50))
  })
}
