import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync,rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { emptyState, nextManualAttempt, monitoredKind, orderConflicts, type Order, type State } from '../packages/core/model.ts'
import { command, manualClaim } from '../packages/core/domain.ts'
import { composePolicy, policyHash } from '../packages/core/policy.ts'
import { taskProject } from '../apps/client/delivery.ts'
import { greetingBudget } from '../packages/core/mutual.ts'
import { taskIntent, taskStatus, reportTask, type TaskEventBody, type WorkQuery } from '../packages/core/task-protocol.ts'
import { xhsReadKey, xhsSource } from '../packages/core/xhs-work.ts'
import { type Intent, type Proof } from '../packages/core/operations.ts'
import { actionCatalog, TaskTools, type Port } from '../packages/runtime/task-tools.ts'
import { OperationJournal } from '../packages/runtime/operation-journal.ts'
import { ActionFailure } from '../packages/runtime/ego.ts'

const note='a'.repeat(24), self='b'.repeat(24), user='c'.repeat(24), author='d'.repeat(24)
const dm='xhs_comment_dm', reply='xhs_leads', channels=[dm,reply] as const
const text='我们做货运挂车，想了解适合车队的车型吗？', keyword='新挂车'
const review={need:'想换一批',offer:'货运挂车',next:'想了解适合车队的车型吗？'}
const messageId=self+'.'+user+'.123'
const context={nickname:'模拟车队',noteTitle:'选车',commentText:'想换一批，有现货吗'}
function make(kind:typeof channels[number], limit=4, s:State=emptyState(), accountId=self, write=true, version='2.0.28-wintest') {
  const now=Date.now(), profile=accountId===self?'P':'Q'
  const account={account:accountId,profile,platform:'小红书',deviceId:'pc'} as const
  const b={id:randomUUID(),attempt:randomUUID(),owner:'b'.repeat(64)}
  const a={id:b.attempt,start:now-1,status:'running',deviceId:'pc',receipts:[],logs:[],executorVersion:version,
    manual:{agent:'DSH',phase:'running',owner:b.owner,number:1,claimed:now,updated:now}}
  const o={protocol:2,id:b.id,task:{kind,id:randomUUID(),name:'模拟',projectId:'p',params:{perNoteLimit:3},version:1,limit},
    project:s.projects[0]??{accounts:[account],id:'p',name:'测试',description:'我们供应货运挂车',keywords:[keyword]},attempts:[a],account,write,status:'running',start:now-2,
    deadline:now+3600000,stats:{},deviceId:'pc',group:'',component:version} as unknown as Order
  if(!s.projects.length) {
    s.projects.push(o.project)
    s.devices.push({id:'pc',taskProtocol:2,profiles:['P','Q'],lastSeen:now} as State['devices'][number])
  } else if(!o.project.accounts.some(a=>a.account===accountId))o.project.accounts.push(account)
  s.orders.push(o)
  s.tasks.push(o.task)
  o.policy=composePolicy(s,o.task,write)
  const event=(event:TaskEventBody)=>reportTask(s,'pc',{...b,seq:a.receipts.length+1,event}).result
  const status=(work?:WorkQuery)=>taskStatus(s,'pc',{...b,work})
  const reserve=(intent:Intent)=>taskIntent(s,'pc',{...b,intent})
  const intent=(action:Intent['action'],more:Partial<Intent>={}):Intent=>({action,account:accountId,profile,operationId:randomUUID(),
    target:user,recipient:context.nickname,reason:'车队换购',noteId:note,keyword,commentId:'abc',context,
    review,...(action==='follow'?{relation:'unfollowed' as const,draft:text}:{text}),...(action==='message'?{relation:'followed' as const}:{}),...more})
  const read=(i=intent('comment'))=>event({type:'read',key:i.noteId!,summary:'已读',
    xhs:[{key:xhsReadKey(o.id,i.noteId!,i.commentId!),source:xhsSource(o.id,i)}]})
  const prove=(i:Intent,extra:Partial<Proof>={},correction?:string)=>event({type:'proof',correction,proof:{
    operationId:i.operationId,eventId:randomUUID(),account:accountId,target:i.target,at:Date.now(),detail:'模拟页面',
    result:'confirmed',...(i.action==='follow'?{relation:'followed' as const}:{outgoing:true,text:i.text,noteId:i.noteId,
      commentId:i.commentId,receiptId:i.action==='message'?accountId+'.'+i.target+'.123':randomUUID()}),...extra}})
  const follow=(more:Partial<Intent>={})=>{const i=intent('follow',more);read(i);reserve(i);prove(i);return i}
  const end=(roundOnly?:boolean)=>event({type:'end',cause:'finish',message:'如实结束',roundOnly})
  const tools=(t:TestContext,tool:Port['tool'])=>{
    const folder=mkdtempSync(join(tmpdir(),'beacon-xhs-v2-'))
    t.after(()=>rmSync(folder,{recursive:true,force:true}))
    const journal=new OperationJournal(folder)
    return new TaskTools({order:o,signal:new AbortController().signal,binding:b,check:async work=>status(work),
      report:async e=>{
        const ack=event(e)
        if(e.type==='proof' && ack.accepted)journal.acknowledge(e.proof.operationId,ack.accepted)
        return ack
      },tool,local(){},reserve:async i=>reserve(i),journal})
  }
  return {s,o,b,intent,status,reserve,read,prove,follow,end,event,tools}
}

for(const k of channels) {
  test(k+' 旧单拒绝执行，授权、原评与实际阅读绑定，调查与阅读分开，未联系者只存摘要',()=>{
    const f=make(k), action=k===dm?'follow':'comment', i=f.intent(action)
    assert.ok(monitoredKind(k))
    assert.throws(()=>f.reserve(i),/未核实/)
    f.read(i)
    f.read(i)
    assert.equal(f.o.stats.read,1)
    assert.equal(f.o.stats.readComments,1)
    assert.equal(f.o.stats.unreported,1)
    assert.ok(!JSON.stringify(f.o.attempts[0].xhsReads).includes(user))
    for(const delta of [{context:undefined},{commentId:'other'},{target:'other'},{keyword:'其他'},
      {context:{...context,parentCommentId:'root'}},{context:{...context,commentText:'改写'}}])
      assert.throws(()=>f.reserve({...i,...delta}),/原评论|上文/)
    assert.throws(()=>f.event({type:'candidate',target:user,noteId:note,commentId:'abc',reason:'模拟'}),/不暂存/)
    const survey={type:'processed' as const,reason:'已看',noteId:note}
    assert.throws(()=>f.event(survey),/明确/)
    assert.throws(()=>f.event({...survey,state:'done',excluded:{remaining:1}}),/待处理/)
    assert.throws(()=>f.event({...survey,state:'empty',comments:2}),/超过/)
    f.event({...survey,state:'partial',comments:1})
    assert.equal(f.o.stats.unreported,0)
    assert.equal(f.o.stats.surveyedComments,1)
    assert.throws(()=>f.reserve({...i,draft:undefined,text:'规格是20厘米',action:k===dm?'message':'comment'}),/参数/)
    const legacy=make(k,4,undefined,self,false)
    assert.throws(()=>legacy.read(),/仅可收尾或补证/)
    assert.deepEqual(legacy.status().allowed,[])
    assert.equal(legacy.status().control,'stop')
    assert.deepEqual(actionCatalog(legacy.o),{})
    assert.throws(()=>legacy.reserve(legacy.intent(action)))
    legacy.end()
    assert.equal(legacy.o.status,'stopped')
    assert.ok(orderConflicts(f.o,{...f.o.account,account:author,profile:'Q'},'pc','p'))
  })
  test(k+' 换词可恢复，真正的平台风险强停，区别交班与按实结束',async t=>{
    const f=make(k)
    let failure='searchDetailOpen'
    const tools=f.tools(t,async op=>{
      if(op==='check')return {ok:true,self_user_id:self}
      throw new ActionFailure(failure)
    })
    await tools.execute('check',{})
    const result=await tools.execute('search',{keyword})
    assert.equal(result.code,'searchDetailOpen')
    assert.equal(result.continueNext,true)
    assert.equal(f.o.status,'running')
    for(let n=0;n<3;n++) f.event({type:'incident',kind:'author',key:'n'+n,message:'无法读取作者'})
    assert.equal(f.o.status,'running')
    failure='platformBlocked'
    await assert.rejects(tools.execute('search',{keyword}))
    assert.equal(f.o.status,'stopped')
    assert.ok(f.o.hold)
    const g=make(k)
    g.end()
    assert.equal(g.o.status,'waiting')
    assert.ok(nextManualAttempt(g.o,Date.now()))
    const h=make(k)
    h.end(false)
    assert.equal(h.o.status,'partial')
    assert.ok(!nextManualAttempt(h.o,Date.now()))
  })
}

test('留言在同项目按原评和同篇用户保护，旧回执不改写，换篇可处理其他原评',()=>{
  for(const result of ['confirmed','unknown','notSubmitted'] as const){
    const f=make(reply,4,undefined,self,true,'2.0.22-wintest')
    const i=f.intent('comment')
    f.event({type:'read',key:note,summary:'旧版已读'})
    f.reserve(i)
    f.prove(i,result==='confirmed'?{}:{result,outgoing:undefined,receiptId:undefined})
    f.end()
    const before=structuredClone(f.s.operations)
    const g=make(reply,4,f.s,author)
    const j=g.intent('comment',{commentId:'different'})
    g.read(j)
    assert.equal(g.status({noteId:note,users:[user],commentIds:[j.commentId!]}).work?.blocked.length,result==='notSubmitted'?0:1)
    if(result==='notSubmitted') {g.reserve(j);continue}
    assert.throws(()=>g.reserve(j),/保护|占用/)
    const swapped=g.intent('comment',{target:'other'})
    g.read(swapped)
    assert.throws(()=>g.reserve(swapped),/保护|占用/)
    assert.deepEqual(g.s.operations,before)
    const fresh=g.intent('comment',{noteId:'e'.repeat(24),commentId:'new'})
    g.read(fresh)
    assert.ok(g.reserve(fresh).operationId)
  }
})

test('评论私信在前置关注时即拦截同项目异账号的未决、确认和已纠正对象',()=>{
  for(const result of ['confirmed','unknown','corrected'] as const) {
    const f=make(dm)
    f.follow()
    const i=f.intent('message')
    f.reserve(i)
    f.prove(i,result==='unknown'?{result,receiptId:undefined,outgoing:undefined}:{})
    if(result==='corrected') {
      f.prove(i,{result:'failed',observed:'rejected'},'原操作明确拒收')
      assert.equal(f.o.stats.sent,0)
      assert.ok(f.s.contacts[0].corrected)
    }
    f.end()
    const g=make(dm,4,f.s,author), j=g.intent('follow',{noteId:'e'.repeat(24),commentId:'next'})
    g.read(j)
    assert.throws(()=>g.reserve(j),/保护|占用|已有/)
    assert.equal(g.status().invitations.length,0)
    const other=make(reply,4,f.s,author)
    other.read()
    assert.ok(other.reserve(other.intent('comment')).operationId)
  }
})

test('评论私信计量核实原操作和收件人，缺证占额、补证幂等、错误编号和错误上下文不放行',()=>{
  const f=make(dm,1)
  f.follow()
  assert.equal(f.o.stats.sent,0)
  const swapped=f.intent('message',{commentId:'different'})
  f.read(swapped)
  assert.throws(()=>f.reserve(swapped),/前置操作/)
  const i=f.intent('message')
  f.reserve(i)
  for(const receiptId of ['1798505321868-abcdefgh',author+'.'+user+'.99',self+'.'+author+'.99']){
    assert.equal(f.prove(i,{receiptId}).accepted,'unknown')
    assert.equal(f.s.contacts.length,0)
    assert.deepEqual(f.status().allowed,[])
    assert.equal(f.status().greetings?.held,1)
  }
  const eventId=randomUUID(),at=Date.now()
  for(let j=0;j<2;j++) f.prove(i,{eventId,at})
  assert.equal(f.s.contacts.length,1)
  assert.equal(f.o.stats.sent,1)
  f.end()
  assert.equal(f.o.status,'done')
})

test('未处置首信与未决关注都占用单篇名额，全部处置但无新名额时按实结束',()=>{
  const f=make(dm)
  const pending=f.intent('follow')
  f.read(pending)
  f.reserve(pending)
  f.prove(pending,{result:'unknown',relation:undefined,code:'followUnverified'})
  assert.equal(f.o.status,'running')
  assert.equal(f.o.stats.pendingFollows,1)
  assert.equal(f.status().progress?.newTargets,3)
  for(let n=1;n<=2;n++)f.follow({commentId:'c'+n,target:'person'+n})
  const extra=f.intent('follow',{target:'extra',commentId:'extra'})
  f.read(extra)
  assert.throws(()=>f.reserve(extra),/单篇上限/)
  const g=make(dm,1)
  const fol=g.follow()
  assert.throws(()=>g.end(),/首信/)
  g.event({type:'skip',followId:fol.operationId,reason:'已有会话'})
  g.end()
  assert.equal(g.o.status,'partial')
  assert.ok(!nextManualAttempt(g.o,Date.now()))
  assert.match(g.o.message??'',/前置关注名额/)
})

test('平台打招呼达限后仅原单补证能结清最后一席，人工停止保留停因',()=>{
  for(const manual of [false,true]) {
    const f=make(dm,1)
    f.follow()
    const msg=f.intent('message')
    f.reserve(msg)
    f.prove(msg,{result:'unknown',receiptId:undefined})
    assert.equal(f.o.stats.unresolved,1)
    f.event(manual?{type:'incident',kind:'user',message:'手动停止'}:
      {type:'incident',kind:'platform',greetingLimit:true,message:'当日已达打招呼上限'})
    assert.equal(f.o.status,'stopped')
    f.prove(msg)
    assert.equal(f.o.stats.sent,1)
    assert.equal(f.o.stats.unresolved,0)
    assert.deepEqual([f.o.status,f.o.stopReason],manual?['stopped','user']:['done','greetingLimit'])
    assert.deepEqual(f.status().allowed,[])
  }
})
test('同账号跨小红书首信任务共享当日打招呼保护，最后一人达标优先结算完成',()=>{
  const f=make(dm,10)
  for(let n=0;n<10;n++){
    const more={target:'client'+n,commentId:'c'+n,noteId:String(Math.floor(n/3)).repeat(24)}
    f.follow(more)
    const msg=f.intent('message',{...more,text:'第'+n+'批，'+text})
    f.reserve(msg)
    f.prove(msg)
  }
  assert.equal(f.o.stats.sent,10)
  assert.equal(f.o.status,'done')
  assert.equal(f.o.stopReason,'greetingLimit')
  const g=make(dm,1,f.s)
  assert.equal(g.status().greetings?.remaining,0)
  assert.deepEqual(g.status().allowed,[])
  const mutual={...g.o,task:{...g.o.task,kind:'xhs_mutual' as const}}
  assert.equal(greetingBudget(f.s,mutual,Date.now())?.confirmed,10)
})

async function enter(tools:TaskTools) {
  await tools.execute('check',{})
  await tools.execute('search',{keyword})
  await tools.execute('open_note',{noteId:note})
  const page=await tools.execute('read_comments',{})
  assert.equal(page.coverage.order,5)
}
const comment={comment_id:'abc',user_id:user,text:context.commentText,nickname:context.nickname,replyable:true}
test('同单不同对象不能照搬已确认的正文，改标点不能绕过，前置关注也要先核对',()=>{
  for(const kind of channels){
    const f=make(kind)
    if(kind===dm) f.follow()
    const i=f.intent(kind===reply?'comment':'message')
    f.read(i)
    f.reserve(i)
    f.prove(i)
    const another=f.intent(kind===reply?'comment':'follow',{target:'second',commentId:'next',
      ...(kind===reply?{text:text+'！'}:{draft:text+'！'})})
    f.read(another)
    assert.throws(()=>f.reserve(another),/重新拟稿/)
    assert.equal(f.status().goal.completed,1)
    assert.equal(f.status().pending.length,0)
  }
})

for(const k of channels){
  test(k+' 新单以项目为提供方，按原评审稿，项目参考不证明事实，历史单保留原授权',()=>{
    const f=make(k),o=f.o,policy=o.policy!
    o.project.xhsReplies=['我们有货运挂车，欢迎来聊']
    o.project.dyReplies=['其他平台']
    assert.equal(policy.xhsOutreach,'project-v1')
    assert.match(policy.guide,/本方.*业务/)
    assert.doesNotMatch(policy.guide,/只可概括业务方向|只回答对方的问题|不要用“私信我/)
    assert.deepEqual(taskProject(o).xhsReplies,o.project.xhsReplies)
    assert.equal(taskProject(o).dyReplies,undefined)
    const name=k===reply?'comment':'follow'
    assert.ok(actionCatalog(o)[name].input.required?.includes('review'))
    if(k===dm) assert.ok(actionCatalog(o).follow.input.required?.includes('draft'))
    const base=f.intent(name)
    f.read(base)
    const verify=(body:string,override:Partial<typeof review>={})=>f.reserve({...base,
      ...(k===reply?{text:body}:{draft:body}),review:{...review,...override}})
    assert.throws(()=>f.reserve({...base,review:undefined}),/原评论/)
    assert.throws(()=>verify(text,{need:'凭空想象的要求'}),/原评论/)
    assert.throws(()=>verify(text.replace('货运挂车','客车'),{offer:'客车'}),/资料/)
    assert.throws(()=>verify(o.project.xhsReplies![0]),/照抄/)
    assert.throws(()=>verify('可以问下博主有没有货运挂车'),/原作者/)
    assert.throws(()=>verify('货运挂车可以在当地比较一下。'),/提供者/)
    assert.throws(()=>verify('我们提供货运挂车。'),/邀请/)
    assert.throws(()=>verify(text+'加微信'),/站外/)
    if(k===dm) assert.throws(()=>verify(text+'私信我'),/当前会话/)
    assert.equal(f.s.operations?.length??0,0)
    assert.equal(f.status().goal.remaining,4)
    assert.deepEqual(f.status().pending,[])
    const ok=k===reply?'我们做货运挂车，如果想了解车队换车方案，欢迎私信。':text
    verify(ok,k===reply?{next:'欢迎私信'}:{})
    assert.equal(f.s.operations!.length,1)
    const old=make(k,1,undefined,self,true,'2.0.23-wintest')
    const snapshot=old.o.policy!
    delete snapshot.xhsOutreach
    snapshot.hash=policyHash(snapshot)
    assert.ok(!actionCatalog(old.o)[name].input.required?.includes('review'))
    const legacy=old.intent(name,{draft:undefined,review:undefined})
    old.read(legacy)
    assert.ok(old.reserve(legacy).operationId)
  })

  test(k+' 不合格草稿在点击、关注、登记和消耗额度前拒绝，允许改写',async t=>{
    const f=make(k)
    const tools=f.tools(t,async op=>page(op))
    await enter(tools)
    const bad='博主说可以，找博主确认吧'
    await assert.rejects(tools.execute(k===dm?'follow':'comment',{commentId:'abc',reason:'模拟需求',review,
      ...(k===dm?{draft:bad}:{text:bad})}),/原作者/)
    assert.equal(f.s.operations?.length??0,0)
    assert.equal(f.status().goal.remaining,4)
    assert.equal(f.status().invitations.length,0)
    if(k===dm){
      f.follow()
      const changed=f.intent('message',{text:'我们做货运挂车，请私信我',review:{...review,next:'请私信我'}})
      assert.throws(()=>f.reserve(changed),/当前会话/)
      assert.equal(f.status().invitations.length,1)
      assert.ok(f.reserve(f.intent('message')).operationId)
    }else assert.ok(f.reserve(f.intent('comment')).operationId)
  })
}
function page(op:string) {
  if(op==='check')return {ok:true,self_user_id:self}
  if(op==='search')return {ok:true,notes:[{note_id:note}]}
  if(op==='open_note')return {ok:true,note_id:note,author_id:author,title:context.noteTitle}
  if(op==='read_comments')return {ok:true,note_id:note,author_id:author,comments:[{...comment},
    ...['a1','a2','a3',author].map(id=>({...comment,user_id:id,comment_id:id}))]}
  throw Error('未授权的替身调用 '+op)
}

test('人工跟进仅作用于已确认的联系，拒绝并发覆盖，不改变回执、计数及后续授权',()=>{
  const f=make(reply)
  const i=f.intent('comment')
  f.read(i)
  f.reserve(i)
  const update={op:'xhsFollowUp',id:i.operationId,previous:0,replied:true,handled:true,converted:false}
  assert.throws(()=>command(f.s,update),/有效/)
  f.prove(i)
  const stats=structuredClone(f.o.stats),ops=structuredClone(f.s.operations)
  command(f.s,update)
  const row=f.s.contacts[0]
  assert.equal(row.followUp?.replied,true)
  assert.equal(row.followUp?.converted,false)
  assert.throws(()=>command(f.s,update),/刷新/)
  assert.deepEqual(f.o.stats,stats)
  assert.deepEqual(f.s.operations,ops)
  assert.throws(()=>f.reserve(f.intent('comment')))
  f.prove(i,{result:'failed',observed:'rejected'},'核实明确拒绝')
  assert.throws(()=>command(f.s,{...update,previous:row.followUp?.updatedAt}),/有效/)
})

test('留言用真实本机日志和中台许可，单条跳过可恢复，原操作复核不发第二次',async t=>{
  const f=make(reply), writes:string[]=[]
  const tools=f.tools(t,async(op,p)=>{
    if(op==='reply_comment'){
      writes.push(String(p!.comment_id))
      return p!.comment_id==='abc'?{code:'submitUnconfirmed',needs_check:true}:
        {beforeSubmit:true,code:'targetMismatch',skipTarget:true}
    }
    if(op==='close_note'){
      assert.equal((p!.origins as any[])[0].commentId,'abc')
      return {ok:true,closed:true}
    }
    if(op==='review_comment')return {matched:true,id:'new',account:self,noteId:note,commentId:'abc',target:user,text}
    return page(op)
  })
  await enter(tools)
  await assert.rejects(tools.execute('comment',{commentId:author,text,review,reason:'作者'}),/对象/)
  for(const commentId of ['a1','a2','a3']){
    const r=await tools.execute('comment',{commentId,text,review,reason:'模拟'})
    assert.equal(r.result,'notSubmitted')
  }
  assert.ok(f.status().allowed.includes('comment'))
  assert.deepEqual(f.status().progress?.faults,[])
  const send=await tools.execute('comment',{commentId:'abc',text,review,reason:'明确需求'})
  assert.equal(send.result,'unknown')
  assert.ok(f.status().diagnostics?.includes('receipt'))
  assert.ok((await tools.execute('close_note',{})).closed)
  assert.equal(f.status().pending[0].operationId,send.operationId)
  await assert.rejects(tools.execute('review_comment',{operationId:send.operationId}),/原评论/)
  await tools.execute('open_note',{noteId:note})
  await tools.execute('read_comments',{})
  await assert.rejects(tools.execute('processed',{state:'done',reason:'还有未决'}))
  assert.equal((await tools.execute('review_comment',{operationId:send.operationId})).result,'confirmed')
  assert.ok(!f.status().diagnostics?.includes('receipt'))
  assert.equal(f.o.stats.sent,1)
  assert.equal(f.s.contacts.length,1)
  await assert.rejects(tools.execute('review_comment',{operationId:send.operationId}))
  assert.deepEqual(writes,['a1','a2','a3','abc'])
  assert.ok((await tools.execute('read_comments',{})).comments[0].protected)
  assert.equal(f.o.stats.readComments,5)
  assert.equal(f.o.xhsSearches?.[0].fresh,1)
})

test('评论私信端到端经过关注未决、原对象复核、待办、临时编号、两读补证及结束',async t=>{
  const f=make(dm,1), writes:string[]=[]
  let checked=0, reviews=0
  const tools=f.tools(t,async(op,p)=>{
    if(op==='inspect_comment_user') {
      const base={ok:true,target:user,label:'p2'}
      if(p!.view==='inspect')return ++checked===1?{...base,after:'unfollowed',policy:'follow'}:base
      if(p!.view==='relation')return {...base,after:'followed'}
      if(p!.view==='prepare'||p!.view==='review') {
        assert.equal(p!.view,'review')
        reviews++
        return {...base,matched:true,readOnly:true,chatLabel:'p3',messages:[{mine:true,bubble:true,text,id:messageId}]}
      }
    }
    if(op==='close_note')return {ok:true,closed:true}
    if(op==='dm_comment_user') {
      writes.push(String(p!.mode))
      if(p!.mode==='follow')return {target:user,after:'unknown'}
      return {sent:true,target:{user_id:user,comment_id:'abc'},note_id:note,message_text:text,message_id:'1798505321868-abcdefgh'}
    }
    return page(op)
  })
  await enter(tools)
  const follow=await tools.execute('follow',{commentId:'abc',draft:text,review,reason:'明确询价'})
  assert.equal(follow.result,'unknown')
  assert.equal(f.o.stats.pendingFollows,1)
  const confirmation=await tools.execute('review_follow',{operationId:follow.operationId})
  assert.equal(confirmation.result,'confirmed')
  assert.equal(f.o.stats.invitations,1)
  const m=await tools.execute('message',{commentId:'abc',text,review,reason:'首信'})
  assert.equal(m.result,'unknown')
  assert.equal(f.o.stats.sent,0)
  assert.equal(f.s.contacts.length,0)
  assert.equal(f.o.stats.uncertain,0)
  assert.equal(f.o.stats.pendingQuota,1)
  assert.equal(f.o.stats.unresolved,1)
  assert.equal(f.status().progress?.available,0)
  assert.equal(f.status().progress?.newTargets,0)
  assert.equal(f.status().progress?.canWrite,false)
  assert.deepEqual(f.status().allowed,[])
  assert.ok((await tools.execute('close_note',{})).closed)
  await assert.rejects(tools.execute('close_chat',{commentId:'abc'}),/未决/)
  assert.equal((await tools.execute('review_message',{operationId:m.operationId})).result,'confirmed')
  assert.equal(reviews,2)
  assert.deepEqual(writes,['follow','send'])
  assert.equal(f.o.stats.followed,1)
  assert.equal(f.s.contacts.length,1)
  assert.equal(f.s.contacts[0].replyId,messageId)
  f.end()
  assert.equal(f.o.status,'done')
})

test('评论私信只允许原会话全量核实的系统提示，真实消息不能通过人工说明放行',async t=>{
  const f=make(dm), notices=[{id:'system',notice:true,bubble:true,text:'系统提示'}]
  let writes=0, normal=true
  const tools=f.tools(t,async(op,p)=>{
    if(op==='inspect_comment_user') {
      const base={ok:true,target:user,label:'p2'}
      if(p!.view==='inspect') return {...base,after:'unfollowed',policy:'follow'}
      return {...base,matched:true,chatLabel:'p3',messages:normal?[{...notices[0],sender:true}]:notices}
    }
    if(op==='dm_comment_user'){
      if(p!.mode==='follow') return {target:user,after:'followed'}
      writes++
      assert.equal((p!.reviewed as {id:string}[])[0].id,'system')
      return {sent:true,target:{user_id:user,comment_id:'abc'},note_id:note,message_text:text,message_id:messageId}
    }
    return page(op)
  })
  await enter(tools)
  const args={commentId:'abc',reason:'询价',review}
  await tools.execute('follow',{...args,draft:text})
  await tools.execute('open_chat',{commentId:'abc'})
  const send=()=>tools.execute('message',{...args,text,systemIds:['system'],reviewReason:'只有平台提示'})
  await assert.rejects(send(),/历史沟通/)
  assert.equal(writes,0)
  normal=false
  assert.equal((await send()).result,'confirmed')
  assert.equal(writes,1)
})

test('身份暂缺仅暂停写入，核清恢复，明确不符强停；三个真实故障独立诊断',async t=>{
  const f=make(dm)
  let identity='', enterReady=false
  const tools=f.tools(t,async(op,p)=>{
    if(op==='inspect_comment_user') {
      assert.equal(p!.view,'diagnostic')
      return {ok:true,matched:true,target:user,label:'p2',chatLabel:'p3',editorVisible:true,enterReady}
    }
    if(op==='check'&&!identity)throw new ActionFailure('identityUncertain')
    if(op==='check')return {ok:true,self_user_id:identity}
    return page(op)
  })
  await assert.rejects(tools.execute('check',{}))
  assert.equal(f.status().identityReview,true)
  assert.deepEqual(f.status().allowed,[])
  identity=self
  await tools.execute('check',{})
  assert.ok(f.status().allowed.includes('follow'))
  await enter(tools)
  for(const kind of ['chat','editor','recipient','control'] as const)
    for(let n=0;n<3;n++)f.event({type:'diagnostic',kind,target:'person'+n,verified:false})
  assert.equal(f.o.status,'running')
  assert.deepEqual(f.status().allowed,[])
  assert.equal(f.status().invitations.length,0)
  await assert.rejects(tools.execute('open_chat',{commentId:'abc'}),/首信/)
  await tools.execute('inspect_comment_user',{commentId:'abc',diagnostic:true})
  assert.deepEqual(f.status().progress?.faults,['control'])
  assert.deepEqual(f.status().allowed,[])
  enterReady=true
  await tools.execute('inspect_comment_user',{commentId:'abc',diagnostic:true})
  assert.equal(f.s.operations?.length??0,0)
  assert.ok(f.status().allowed.includes('follow'))
  identity=author
  await assert.rejects(tools.execute('check',{final:true}))
  assert.equal(f.o.status,'stopped')
})

for(const kind of channels) test(kind+' 小目标未决保留续领补证入口，显式收尾待核实，旧版占满仍冻结',()=>{
  for(const legacy of [false,true]) {
    const f=make(kind,1,undefined,self,true,legacy?'2.0.22':'2.0.28')
    if(kind===dm) f.follow()
    const i=f.intent(kind===dm?'message':'comment')
    f.read(i)
    f.reserve(i)
    assert.equal(f.o.stats.uncertain,1)
    f.prove(i,{result:'unknown',outgoing:undefined,receiptId:undefined})
    assert.equal(f.o.stats.uncertain,Number(legacy))
    assert.equal(f.status().progress?.canWrite,false)
    assert.deepEqual(f.status().allowed,[])
    f.end()
    assert.equal(f.o.status,legacy?'review':'waiting')
    assert.equal(!!nextManualAttempt(f.o,Date.now()),!legacy)
  }
  const f=make(kind,1)
  if(kind===dm)f.follow()
  const i=f.intent(kind===dm?'message':'comment')
  f.read(i)
  f.reserve(i)
  f.prove(i,{result:'unknown',outgoing:undefined,receiptId:undefined})
  f.end(false)
  assert.equal(f.o.status,'review')
})

test('私信回执锁不能由普通诊断或其他目标的成功回执解除',()=>{
  const f=make(dm)
  f.follow()
  const i=f.intent('message')
  f.reserve(i)
  f.prove(i,{result:'unknown',outgoing:undefined,receiptId:undefined})
  const fault={type:'diagnostic' as const,kind:'receipt' as const,target:user}
  f.event({...fault,verified:false})
  f.follow({target:'buyer2',commentId:'c2',draft:'车队换购，'+text})
  const other=f.intent('message',{target:'buyer2',commentId:'c2',text:'车队换购，'+text})
  f.reserve(other)
  f.prove(other)
  f.event({...fault,verified:true})
  assert.deepEqual(f.o.attempts[0].faults?.receipt,[user])
  f.prove(i)
  assert.deepEqual(f.o.attempts[0].faults?.receipt,[])
})

test('三个对象的未决私信续领继承回执锁，原轮补证只解除对应对象',()=>{
  const f=make(dm,4,undefined,self,true,'2.0.28')
  f.s.deliveryOnly=true
  Object.assign(f.s.devices[0],{version:f.o.component,canDeliver:true,canWorkspace:true})
  f.s.components.push({version:f.o.component,active:true,taskProtocol:2,taskWorkspace:true,published:Date.now(),files:['xhs-comments.js']})
  f.o.attempts[0].deliveryOnly=true
  f.o.carried={}
  const pending:Intent[]=[]
  for(let i=0;i<3;i++) {
    const base={target:'buyer'+i,commentId:'c'+i,noteId:String(i+1).repeat(24)}
    const draft='第'+i+'批，'+text
    f.follow({...base,draft})
    const message=f.intent('message',{...base,text:draft})
    pending.push(message)
    f.reserve(message)
    f.prove(message,{result:'unknown',receiptId:undefined,outgoing:undefined})
    f.event({type:'diagnostic',kind:'receipt',target:base.target,verified:false})
  }
  assert.deepEqual(f.status().allowed,[])
  f.end()
  const next={...f.b,attempt:nextManualAttempt(f.o,Date.now())!}
  manualClaim(f.s,'pc',{...next,agent:'DSH'})
  const status=()=>taskStatus(f.s,'pc',next)
  assert.deepEqual(status().allowed,[])
  assert.deepEqual(status().progress?.faults,['receipt'])
  reportTask(f.s,'pc',{...next,seq:1,event:{type:'diagnostic',kind:'receipt',target:pending[0].target,verified:true}})
  assert.deepEqual(status().allowed,[])
  f.prove(pending[0])
  assert.deepEqual(f.o.attempts[1].faults?.receipt,['buyer1','buyer2'])
  assert.ok(status().allowed.includes('follow'))
  assert.equal(status().pending.length,2)
})
