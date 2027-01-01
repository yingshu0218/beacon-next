import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ActionFailure, mutualBudget, type Result } from '../packages/runtime/ego.ts'
import { TaskTools, type Port } from '../packages/runtime/task-tools.ts'
import { reviewedNotices } from '../packages/runtime/mutual-tools.ts'
const {hasDyHistory}=await import(new URL('../components/ego/dy-mutual.js',import.meta.url).href)

const target='test_user'
const text='您好，也在关注运输行业，方便彼此关注一下吗？'
const pair=[
  {id:'1',text:'你们已互相关注对方',system:true},
  {id:'2',text:'我们已互相关注，可以开始聊天了',system:false}
]
test('抖音互关提示组合只允许没有明确发送者的头像样式，原文、顺序和证据须持续匹配',()=>{
  const rows=[{...pair[1],id:'112',sender:true,avatarOnly:true,bubble:true,fromMe:false},{...pair[0],id:'111'}]
  const reviewed=reviewedNotices(rows,['111','112'])
  assert.equal(hasDyHistory(rows,reviewed),false)
  for(const change of [{avatarOnly:false},{bubble:false},{fromMe:true},{text:'你好'}]) {
    const altered=[{...rows[0],...change},rows[1]]
    assert.throws(()=>reviewedNotices(altered,['111','112']))
    assert.equal(hasDyHistory(altered,reviewed),true)
  }
  assert.throws(()=>reviewedNotices([...rows,{id:'3',system:true,text:'其它'}],['111','112','3']))
  assert.equal(hasDyHistory([...rows].reverse(),reviewed),true)
})
test('抖音纯互关提示复核生效，仅限本次会话证据',()=>{
  assert.equal(hasDyHistory(pair),true)
  const approved=reviewedNotices(pair,['1','2'])
  assert.equal(hasDyHistory(pair,approved),false)
  for(const change of [{fromMe:true},{sender:true},{rejected:true},{text:'有现货吗？'}]){
    const changed=[pair[0],{...pair[1],...change}]
    assert.throws(()=>reviewedNotices(changed,['1','2']))
    assert.equal(hasDyHistory(changed,approved),true)
  }
  assert.throws(()=>reviewedNotices(pair,['2']))
  assert.throws(()=>reviewedNotices(pair,['2','2']))
  assert.throws(()=>reviewedNotices([pair[1]],['2']))
  assert.equal(hasDyHistory([...pair,{id:'3',text:'你好'}],approved),true)
})
test('拟人等待不占技术时间，仍受授权和外层时限约束',()=>{
  assert.equal(mutualBudget(300000,'300000\n21000\n',300000,660000),321000)
  assert.equal(mutualBudget(300000,'300000\n300000\n',400000,660000),260000)
  assert.equal(mutualBudget(300000,'300000\n',20000,20000),0)
  assert.equal(mutualBudget(300000,'NaN\n-1\n1e8\n',300000,660000),0)
})
test('账号、归属不明及明确额度限制立即停止，保留现场与归属说明',async()=>{
  for(const code of ['restrictedUnknown','restrictedSelf','greetingLimit']){
    const {open,follow,tools,mock,events,calls}=setup(code.startsWith('restricted')?'xhs_mutual':'dy_mutual')
    await open()
    mock.fault=code
    await follow()
    assert.equal(events.at(-1)?.kind,'platform')
    assert.match(events.at(-1)?.message,/冻结写入|当日打招呼/)
    if(code==='restrictedUnknown')assert.match(events.at(-1)?.message,/归属不明确/)
    await assert.rejects(follow(),/暂停或结束/)
    await tools.close()
    assert.equal(calls.length,3)
  }
})
function setup(kind:string) {
  const events:Result[]=[], calls:Result[]=[]
  const mock={fault:'',draft:'',messages:[] as Result[],after:'followed',clicked:false}
  const allowed=['follow','message']
  const state={allowed,status:'running',stats:{},pending:[] as Result[],diagnostics:[] as string[],invitations:[{target,operationId:'f'}]}
  const port={
    signal:new AbortController().signal,
    order:{account:{account:'me',profile:'p'},write:true,policy:{allowed,limits:{targets:[target]}},
      task:{kind,params:{}},attempts:[],deadline:Date.now()+60000},
    check:async()=>state,local:()=>{},journal:{begin:()=>({arm(){},result(){}})},reserve:async()=>({}),
    report:async(e:Result)=>{events.push(e);return {...state,accepted:e.proof?.result}},
    tool:async(op:string,args:Result={})=>{
      const step=args.step||op
      calls.push({step,args})
      if(mock.clicked && ['follow','follow_home','verify_follow'].includes(step))throw new ActionFailure(mock.fault,mock.fault,step==='verify_follow')
      if(step==='verify_follow') return {ok:true,target,after:mock.after}
      if(mock.fault) throw new ActionFailure(mock.fault,mock.fault,!['technicalTimeout','followReverted','followUnverified'].includes(mock.fault))
      if(step==='check') return {ok:true,self_user_id:'me'}
      if(step==='open_home') return {ok:true,target,label:'p2',relation:state.pending.length?'followed':'unfollowed',nickname:'测试'}
      if(step==='open_chat') return {ok:true,opened:true,target,chatLabel:'p3'}
      if(step==='read_chat') return {ok:true,matched:true,identityVerified:true,target,draft:mock.draft,messages:mock.messages}
      if(step==='message') return {ok:true,target,sent:true,message_id:'123',message_text:text}
      return {ok:true,target,after:'followed'}
    }
  } as unknown as Port
  const tools=new TaskTools(port)
  const run=(name:string,args:Result={})=>tools.execute(name,args)
  const open=async()=>{await run('check');await run('open_home',{target,source:'指定名单'})}
  const follow=()=>run('follow',{target,reason:'行业相关'})
  return {tools,run,open,follow,mock,events,calls,state,port}
}
for(const kind of ['dy_mutual','xhs_mutual'])test(kind+' 历史目标打开前跳过，不发起主页操作或登记多余事件',async()=>{
  const {port,run,calls}=setup(kind)
  port.order.attempts=[{executorVersion:'2.0.47-wintest'} as typeof port.order.attempts[number]]
  port.journal.protection=()=>({follow:'legacy'})
  await run('check')
  for(let i=0;i<2;i++)assert.equal((await run('open_home',{target,source:'指定名单'})).skipTarget,true)
  assert.equal(calls.filter(x=>x.step==='open_home').length,0)
})
for(const kind of ['dy_mutual','xhs_mutual'])test(kind+' 已结清的跳过目标立即释放主页，不再要求模型关闭',async()=>{
  const {port,open,follow,state,calls,mock}=setup(kind)
  port.order.attempts=[{executorVersion:'2.0.47-wintest'} as typeof port.order.attempts[number]]
  port.journal.protection=()=>({})
  state.invitations=[]
  const report=port.report
  port.report=async event=>({...await report(event),...(event.type==='proof' && {accepted:'skipped'})})
  await open()
  mock.after='unknown'
  const tool=port.tool
  port.tool=async(op,args)=>{
    if(['follow','follow_home'].includes(String(args?.step||op)))return {ok:true,target,after:'unknown'}
    return tool(op,args)
  }
  const result=await follow()
  assert.equal(result.skipTarget,true)
  assert.equal(result.homeClosed,true)
  assert.equal(calls.filter(x=>x.step==='leave_home').length,1)
})
for(const kind of ['dy_mutual','xhs_mutual'])test(kind+' 7 个目标连续跳过并释放页面，保留第 8 个草稿现场',async()=>{
  const {port,run,state}=setup(kind)
  port.order.attempts=[{executorVersion:'2.0.47-wintest'} as typeof port.order.attempts[number]]
  port.journal.protection=()=>({})
  const targets=Array.from({length:8},(_,i)=>'test_user_'+i)
  port.order.policy!.limits.targets=targets
  state.invitations=[]
  const labels=new Set(['p1','probe'])
  let clicks=0
  port.report=async event=>({...state,accepted:event.type==='proof'?'skipped':undefined}) as any
  port.tool=async(op,args={})=>{
    const step=String(args.step||op)
    if(step==='check')return {ok:true,self_user_id:'me'}
    const target=String(args.target)
    if(step==='open_home'){
      assert.ok(labels.size<5)
      const label='p'+(targets.indexOf(target)+2)
      labels.add(label)
      return {ok:true,target,label,relation:'unfollowed',nickname:'测试'}
    }
    if(step==='leave_home'){
      assert.equal(args.retire,true)
      if(target===targets.at(-1))return {ok:true,target,closed:false,skip:'draft'}
      assert.ok(labels.delete(String(args.label)))
      return {ok:true,target,closed:true}
    }
    if(['follow','follow_home'].includes(step))clicks++
    return {ok:true,target,after:'unknown'}
  }
  await run('check')
  for(const target of targets){
    await run('open_home',{target,source:'指定名单'})
    const result=await run('follow',{target,reason:'行业相关'})
    assert.equal(result.skipTarget,true)
    assert.equal(!!result.homeClosed,target!==targets.at(-1))
    assert.equal((await run('follow',{target,reason:'行业相关'})).code,'alreadySkipped')
  }
  assert.equal(clicks,8)
  assert.deepEqual([...labels],['p1','probe','p9'])
})
test('复核页已满需指定已有标签，只报容量不足，不改变已核实的登录身份',async()=>{
  const {open,run,mock,tools,events}=setup('dy_mutual')
  await open()
  mock.fault='followProbeCapacity'
  await assert.rejects(run('check',{final:true}),/label/)
  assert.ok(!tools.needsIdentityReview && !events.some(e=>e.type==='incident'))
  mock.fault=''
  await run('check',{label:'p2'})
})
test('抖音未能预留复核页不提交、不触发二次复核或账号事件，点击后缺页则保留未决',async()=>{
  for(const clicked of [false,true]) {
    const {open,follow,mock,events,calls}=setup('dy_mutual')
    await open()
    Object.assign(mock,{clicked,fault:clicked?'followProbeMissing':'followProbeCapacity'})
    const r=await follow()
    assert.equal(r.result,clicked?'unknown':'notSubmitted')
    assert.ok(r.skipTarget)
    assert.equal(calls.filter(c=>c.step==='verify_follow').length,Number(clicked))
    assert.equal(events.some(e=>e.type==='incident'),false)
    if(clicked) assert.equal(events.find(e=>e.proof)?.proof.code,'followUnverified')
  }
})
test('连续切换主页只回收本轮已处理页，未决、待发、草稿与当前目标不自动关闭',async()=>{
  const targets=['pending','pendingInvite','draft','sent','recent','next','last']
  const closed:string[]=[]
  const read=async(op:string,args:Result={})=>{
    if(op==='check')return {ok:true,self_user_id:'me'}
    if(op==='open_home')return {ok:true,target:args.target,label:'p'+(targets.indexOf(args.target)+2),nickname:'测试',relation:'followed'}
    assert.equal(op,'leave_home')
    closed.push(args.target)
    return {ok:true,closed:args.target!=='draft'}
  }
  const tools=new TaskTools({signal:new AbortController().signal,
    order:{account:{account:'me',profile:'p'},write:true,policy:{allowed:['follow','message'],limits:{targets}},
      task:{kind:'dy_mutual',params:{}},attempts:[],deadline:Date.now()+60000},
    check:async()=>({allowed:['follow','message'],status:'running',stats:{},pending:[{target:'pending'}],invitations:[{target:'pendingInvite'}]}),
    local:()=>{},report:async()=>({}),tool:read} as unknown as Port)
  await tools.execute('check',{})
  for(const target of targets) await tools.execute('open_home',{target,source:'指定名单'})
  assert.deepEqual(closed,['draft','sent','recent'])
})
test('回退和刷新故障仅只读复核一次，明确对方受限不影响全单',async()=>{
  for(const [fault,after,outcome] of [['followReverted','unfollowed','failed'],['followUnverified','followed','confirmed'],
    ['followUnverified','unknown','unknown'],['restrictedTarget','unknown','notSubmitted']]){
    const {open,follow,mock,events,calls}=setup('dy_mutual')
    await open()
    Object.assign(mock,{fault,after})
    assert.equal((await follow()).result,outcome)
    assert.equal(calls.filter(c=>c.step==='follow').length,1)
    assert.equal(calls.filter(c=>c.step==='verify_follow').length,Number(fault!=='restrictedTarget'))
    assert.ok(!events.some(e=>e.kind==='platform'))
    if(fault==='restrictedTarget')await assert.rejects(follow(),/对方受限/)
  }
})
for(const kind of ['dy_mutual','xhs_mutual']) test(kind+' 提交与复核持续对方限制或标签消失时保留未决，复核的提交前标志不释放原点击',async()=>{
  for(const fault of ['restrictedTarget','targetPageMissing'])for(const clicked of [false,true]){
    const {open,follow,mock,events,calls}=setup(kind)
    await open()
    Object.assign(mock,{fault,clicked})
    const result=await follow()
    assert.equal(result.result,clicked?'unknown':'notSubmitted')
    assert.ok(result.skipTarget)
    if(clicked)assert.equal(events.find(e=>e.proof)?.proof.code,fault)
    assert.equal(calls.filter(c=>c.step==='verify_follow').length,Number(clicked))
    assert.equal(events.some(e=>e.kind==='platform'||e.kind==='workspace'),false)
  }
})
for(const kind of ['dy_mutual','xhs_mutual'])test(kind+' 点击后身份资料暂缺仅允许原轮只读复核，不补点',async()=>{
  const {open,follow,mock,events,calls,run,tools}=setup(kind)
  await open()
  Object.assign(mock,{fault:'identityUncertain',clicked:true})
  assert.equal((await follow()).result,'unknown')
  assert.equal(events.find(e=>e.proof)?.proof.code,'followIdentityPending')
  assert.ok(tools.needsIdentityReview)
  await assert.rejects(follow(),/冻结写入/)
  Object.assign(mock,{fault:'',clicked:false})
  await run('check',{label:'p2'})
  assert.ok(!tools.needsIdentityReview)
  await assert.rejects(follow())
  assert.equal(calls.filter(c=>['follow','follow_home'].includes(c.step)).length,1)
})
for(const kind of ['dy_mutual','xhs_mutual'])test(kind+' 关注复核不明仅跳过当前人，续领可只读补证，成功重置主页失败计数',async()=>{
  const first=setup(kind)
  await first.open()
  Object.assign(first.mock,{fault:'followUnverified',after:'unknown'})
  const result=await first.follow()
  assert.ok(result.skipTarget)
  assert.equal(first.events.find(e=>e.proof)?.proof.code,'followUnverified')
  assert.equal(first.calls.filter(c=>c.step==='verify_follow').length,1)
  await assert.rejects(first.follow())
  assert.equal(first.calls.filter(c=>['follow','follow_home'].includes(c.step)).length,1)
  const {state,run,mock,calls,events}=setup(kind)
  await run('check')
  state.invitations=[]
  state.allowed=[]
  const operationId=result.operationId
  state.pending=[{operationId,target,action:'follow',status:'unknown',targetHold:'followUnverified'}]
  await assert.rejects(run('review_follow',{operationId:crypto.randomUUID()}))
  for(const after of ['unknown','unfollowed','followed']) {
    mock.after=after
    const r=await run('review_follow',{operationId})
    assert.equal(r.result,after==='followed'?'confirmed':'unknown')
  }
  assert.equal(events.filter(e=>e.proof).length,1)
  assert.equal(events.at(-1)?.proof.operationId,operationId)
  assert.ok(events.some(e=>e.type==='verified'&&e.kind==='home'))
  assert.ok(!calls.some(c=>['follow','follow_home','message','open_chat'].includes(c.step)))
})
for(const kind of ['dy_mutual','xhs_mutual'])test(kind+' 续领成功恢复主页后重置连续失败',async()=>{
  const {open,run,events,state}=setup(kind)
  await open()
  state.pending=[{target:'other'}]
  events.length=0
  await run('resume_home',{target})
  assert.ok(events.some(e=>e.type==='verified' && e.kind==='home'))
})
test('小红书技术预算仅结束当前轮次，不计账号风险或清理现场',async()=>{
  for(const fault of ['opsLimit','writesLimit','budgetExceeded']) {
    const {open,follow,mock,events,tools,calls}=setup('xhs_mutual')
    await open()
    mock.fault=fault
    assert.equal((await follow()).result,'notSubmitted')
    assert.equal(events.at(-1)?.cause,'limit')
    assert.ok(!events.some(e=>e.type==='incident'))
    await tools.close()
    assert.ok(!calls.some(c=>c.step==='end'))
  }
})
for(const kind of ['dy_mutual','xhs_mutual']) {
  test(kind+' 延迟回读只有同目标本方同文明确拒收才补记失败，红标单独保留',async()=>{
    const {run,mock,state,events,calls}=setup(kind)
    await run('check')
    const operationId=crypto.randomUUID()
    state.pending=[{operationId,target,action:'message',status:'unknown',text}]
    const rejected=kind==='dy_mutual'?'对方仅接收互关用户的私信':'recipientRejected'
    for(const delta of [{text:'其他消息'},{mine:false,fromMe:false},{rejected:true},{rejected:'平台提示发送失败'},{}]){
      mock.messages=[{mine:true,fromMe:true,bubble:true,system:true,notice:true,text,rejected,...delta}]
      const out=await run('review_message',{operationId})
      assert.equal(out.result,Object.keys(delta).length?'unknown':'failed')
    }
    assert.equal(events.filter(e=>e.proof).length,1)
    assert.equal(events.at(-1)?.proof.observed,'rejected')
    assert.ok(!calls.some(c=>c.step==='message'))
  })
  test(kind+' 补证遇缺页按原对象清引用，重新核实后可处置合法首信',async()=>{
    const {run,open,follow,state,mock,calls}=setup(kind)
    await open()
    Object.assign(mock,{fault:'followUnverified',after:'unknown'})
    const {operationId}=await follow()
    state.pending=[{operationId,target,action:'follow',status:'unknown',targetHold:'followUnverified'}]
    Object.assign(mock,{fault:'targetPageMissing',clicked:true})
    assert.equal((await run('review_follow',{operationId})).result,'unknown')
    Object.assign(mock,{fault:'',clicked:false,after:'followed'})
    const recovered=await run('review_follow',{operationId})
    assert.ok(recovered.resumeHome)
    assert.equal(calls.filter(c=>c.step==='open_home').length,2)
    await run('resume_home',{target})
    await run('message',{target,text})
    assert.equal(calls.filter(c=>c.step==='message').length,1)
  })
  test(kind+' 草稿与关注关系不明不误计私信收件人和控件故障',async()=>{
    for(const fault of ['draftMismatch','followUnverified','chatUnavailable']) {
      const {open,run,mock,events}=setup(kind)
      await open()
      await run('verify_follow',{target})
      mock.fault=fault
      if(fault==='followUnverified') await run('open_chat',{target})
      else await run('message',{target,text})
      assert.deepEqual(events.filter(e=>e.type==='diagnostic').map(e=>e.kind),fault==='chatUnavailable'?['chat']:[])
    }
  })
  test(kind+' 未开会话不累计开聊故障，目标主页变化清空引用，不能继续写入',async()=>{
    const {open,run,mock,events,follow}=setup(kind)
    await open()
    mock.fault='chatUnavailable'
    await assert.rejects(run('read_chat',{target}))
    mock.fault='targetHomeChanged'
    assert.ok((await run('open_chat',{target})).skipTarget)
    mock.fault=''
    await assert.rejects(follow())
    assert.ok(!events.some(e=>e.type==='diagnostic'||e.type==='incident'))
  })
  test(kind+' 进入编辑或发送阶段清除上游故障，编辑框与发送控件分开计数',async()=>{
    for(const [fault,expected] of [['editorChanged',['chat','recipient']],['editorUnavailable',['chat','recipient','!editor']],
      ['sendButtonMissing',['chat','recipient','editor','!control']]] as const) {
      const {open,run,mock,events,state}=setup(kind)
      await open()
      await run('verify_follow',{target})
      state.diagnostics=['chat','recipient','editor','control']
      mock.fault=fault
      await run('message',{target,text})
      assert.deepEqual(events.filter(e=>e.type==='diagnostic').map(e=>(e.verified?'':'!')+e.kind),expected)
    }
  })
}
for(const kind of ['dy_mutual','xhs_mutual'])test(kind+' 复核索引复用、草稿保护、临时清理失败与只读重开',async()=>{
  const pages=new Set<string>(),ops:string[]=[],closed:string[]=[]
  let homeCount=0,chatCount=0,notOpen=true
  const pending=Array.from({length:4},(_,i)=>({operationId:crypto.randomUUID(),target:'u'+i,text,action:'message',status:'unknown'}))
  const tools=new TaskTools({signal:new AbortController().signal,
    order:{account:{account:'me',profile:'p'},write:true,policy:{allowed:['follow','message'],limits:{}},
      task:{kind,params:{}},attempts:[],deadline:Date.now()+60000},
    check:async()=>({status:'running',stats:{},pending,invitations:[],allowed:[]}),local:()=>{},
    report:async(e:Result)=>{
      if(e.proof)pending.splice(pending.findIndex(p=>p.operationId===e.proof.operationId),1)
      return {accepted:e.proof?.result}
    },
    tool:async(op:string,args:Result={})=>{
      const step=args.step||op,target=args.target
      ops.push(step)
      if(step==='check')return {ok:true,self_user_id:'me'}
      if(step==='open_home'){
        const label='p'+(++homeCount+1)
        pages.add(label)
        return {ok:true,label,target,relation:'unknown'}
      }
      if(step==='verify_follow')return {ok:true,target,after:'followed'}
      if(step==='open_chat')return {ok:true,target,opened:true,chatLabel:'chat'+(++chatCount)}
      if(step==='read_chat'){
        if(notOpen){notOpen=false;return {ok:true,target,skip:'chatNotOpen'}}
        return {ok:true,target,matched:true,identityVerified:true,messages:[{mine:true,fromMe:true,bubble:true,text,id:kind==='dy_mutual'?'123':'me.'+target+'.abc'}]}
      }
      if(step==='close_chat'||step==='leave_home'){
        closed.push(step+target)
        if(target==='u0')throw new ActionFailure('technicalTimeout')
        if(target==='u1')return {ok:true,closed:false,skip:'draft'}
        if(step==='leave_home')pages.delete(args.label)
        return {ok:true,closed:true}
      }
      throw Error('禁止写入 '+step)
    }} as unknown as Port)
  await tools.execute('check',{})
  const review=()=>tools.execute('review_message',{operationId:pending[0].operationId})
  assert.equal((await review()).result,'unknown')
  await assert.rejects(tools.execute('message',{target:'u0',text}),/先打开/)
  for(let i=0;i<4;i++)assert.equal((await review()).result,'confirmed')
  assert.equal(homeCount,4)
  assert.equal(chatCount,5)
  assert.equal(closed.filter(s=>s.endsWith('u0')).length,2)
  assert.equal(closed.filter(s=>s.endsWith('u1')).length,1)
  assert.equal(pages.size,3)
  assert.equal(ops.filter(s=>s==='message').length,0)
})
test('临时清理超时仅在容量紧张时复查，交替故障不占满后续空间',async()=>{
  const targets=Array.from({length:7},(_,i)=>'u'+(i+1)),pages=new Set<string>(),attempts=new Map<string,number>()
  const tools=new TaskTools({signal:new AbortController().signal,
    order:{account:{account:'me',profile:'p'},write:true,policy:{allowed:['follow','message'],limits:{targets}},
      task:{kind:'dy_mutual',params:{}},attempts:[],deadline:Date.now()+60000},
    check:async()=>({allowed:['follow','message'],status:'running',stats:{},pending:[],invitations:[]}),
    local:()=>{},report:async()=>({}),tool:async(op:string,args:Result={})=>{
      if(op==='check')return {ok:true,self_user_id:'me'}
      const target=args.target
      if(op==='open_home'){
        assert.ok(pages.size<3)
        pages.add(target)
        return {ok:true,target,label:'p'+(targets.indexOf(target)+2),relation:'followed'}
      }
      assert.equal(op,'leave_home')
      const n=(attempts.get(target)||0)+1
      attempts.set(target,n)
      if(n===1 && ['u1','u3','u5'].includes(target))throw new ActionFailure('technicalTimeout')
      assert.ok(pages.delete(target))
      return {ok:true,closed:true}
    }} as unknown as Port)
  await tools.execute('check',{})
  for(const target of targets) await tools.execute('open_home',{target,source:'指定名单'})
  assert.deepEqual([...pages],['u5','u6','u7'])
  assert.equal(attempts.get('u1'),2)
  assert.equal(attempts.get('u3'),2)
})
for(const mode of ['success','draft','takeover','uncertain','pending','stillFull'])test('抖音主标签、作品、核验页和两主页满页时仅受控回收一次 '+mode,async()=>{
  const targets=Array.from({length:7},(_,i)=>'u'+(i+1)),pages=new Set<string>(),closes:string[]=[],opens:string[]=[]
  let full=0
  const tools=new TaskTools({signal:new AbortController().signal,
    order:{account:{account:'me',profile:'p'},write:true,policy:{allowed:['follow','message'],limits:{targets}},
      task:{kind:'dy_mutual',params:{}},attempts:[],deadline:Date.now()+60000},
    check:async()=>({allowed:['follow','message'],status:'running',stats:{},invitations:[],
      pending:mode==='pending' && full?[{target:'u1'}]:[]}),
    local:()=>{},report:async()=>({}),tool:async(op:string,args:Result={})=>{
      if(op==='check')return {ok:true,self_user_id:'me'}
      const target=args.target
      if(op==='open_home'){
        if(pages.size>=2 || mode==='stillFull' && full){
          full++
          throw new ActionFailure('followProbeCapacity','满页',mode!=='uncertain')
        }
        assert.ok(!pages.has(target))
        pages.add(target)
        opens.push(target)
        return {ok:true,target,label:'p'+(targets.indexOf(target)+4),relation:'followed'}
      }
      assert.equal(op,'leave_home')
      assert.ok(args.retire && pages.has(target))
      closes.push(target)
      if(['u1','u2'].includes(target) && closes.indexOf(target)===closes.length-1)throw new ActionFailure('technicalTimeout')
      if(mode==='takeover')throw new ActionFailure('spaceUnavailable')
      if(mode==='draft')return {ok:true,closed:false,skip:'draft'}
      pages.delete(target)
      return {ok:true,closed:true}
    }} as unknown as Port)
  await tools.execute('check',{})
  const visit=(target:string)=>tools.execute('open_home',{target,source:'指定名单'})
  for(const target of targets.slice(0,2))await visit(target)
  if(mode==='success'){
    for(const target of targets.slice(2))await visit(target)
    assert.deepEqual(opens,targets)
    assert.deepEqual(closes,['u1','u1','u2','u2','u3','u4','u5'])
    assert.equal(full,2)
  }else{
    await assert.rejects(visit('u3'),mode==='takeover'?/spaceUnavailable/:/满页/)
    assert.deepEqual(opens,targets.slice(0,2))
    assert.equal(full,mode==='stillFull'?2:1)
    assert.equal(closes.length,['pending','uncertain'].includes(mode)?1:2)
  }
})
for(const kind of ['dy_mutual','xhs_mutual']){
  test(kind+' 主页两次通信失败后仅暂缓，原轮恢复和续领后允许只读重查',async()=>{
    for(const code of ['technicalTimeout','NETWORK_ERROR'])for(const renew of [false,true]){
      const events:Result[]=[],visited:string[]=[]
      const port={signal:new AbortController().signal,
        order:{account:{account:'me',profile:'p'},write:true,policy:{allowed:['follow'],limits:{targets:['u1','u2']}},
          task:{kind,params:{}},attempts:[],deadline:Date.now()+60000},
        check:async()=>({allowed:['follow'],status:'running',stats:{},pending:[],invitations:[]}),
        local:()=>{},report:async(e:Result)=>{events.push(e);return {}},tool:async(op:string,args:Result={})=>{
          const step=args.step||op
          if(step==='check')return {ok:true,self_user_id:'me'}
          assert.equal(step,'open_home')
          visited.push(args.target)
          if(visited.length<=2)throw new ActionFailure(code)
          return {ok:true,target:args.target,label:'p'+visited.length,relation:'unfollowed'}
        }} as unknown as Port
      let tools=new TaskTools(port)
      const visit=(target:string)=>tools.execute('open_home',{target,source:'指定名单'})
      await tools.execute('check',{})
      assert.ok((await visit('u1')).deferred)
      assert.ok((await visit('u1')).continueNext)
      if(renew){tools=new TaskTools(port);await tools.execute('check',{})}
      else await visit('u2')
      assert.equal((await visit('u1')).target,'u1')
      assert.deepEqual(visited,renew?['u1','u1','u1']:['u1','u1','u2','u1'])
      assert.ok(!events.some(e=>e.type==='incident'))
    }
  })
  test(kind+' 缺作者的残留详情只有关闭权限，关闭失败保留原引用',async()=>{
    const noteId='123456789012345678901234',keyword='行业',label=kind==='dy_mutual'?'p2':'p1'
    let closes=0
    const tools=new TaskTools({signal:new AbortController().signal,
      order:{account:{account:'me',profile:'p'},write:true,policy:{allowed:['follow'],limits:{}},
        task:{kind,params:{}},attempts:[],deadline:Date.now()+60000},
      check:async()=>({allowed:['follow'],status:'running',stats:{},pending:[],invitations:[]}),
      local:()=>{},report:async()=>({}),tool:async(op:string,args:Result={})=>{
        const step=args.step||op
        if(step==='check')return {ok:true,self_user_id:'me'}
        if(step==='search'||step==='scan'||step==='list_notes')return {ok:true,notes:[{note_id:noteId}]}
        if(step==='open_note')throw Object.assign(new ActionFailure('closeFailed'),{retainedNote:{id:noteId,label}})
        assert.equal(step,'close_note')
        assert.equal(args.expectedNoteId,noteId)
        assert.ok(args.closeOnly && args.keyword===keyword)
        if(++closes===1)throw new ActionFailure('noteClosePending')
        return {ok:true,closed:true}
      }} as unknown as Port)
    await tools.execute('check',{})
    await tools.execute('search',{keyword,tab:'general'})
    await tools.execute('scan',{})
    await assert.rejects(tools.execute('open_note',{noteId}),/close_note/)
    await assert.rejects(tools.execute('open_home',{target:'u1',source:'作品作者'}),/核实当前作品/)
    await assert.rejects(tools.execute('close_note',{}),/noteClosePending/)
    assert.ok((await tools.execute('close_note',{})).closed)
    await assert.rejects(tools.execute('close_note',{}),/核实当前作品/)
    assert.equal(closes,2)
  })
}
for(const kind of ['dy_mutual','xhs_mutual']){
  test(kind+' 重复打开同一主页只复核一次原引用，空间超时不累计聊天故障',async()=>{
    const visits:string[]=[],events:Result[]=[]
    const targets=['u1','u2','u3']
    const tools=new TaskTools({signal:new AbortController().signal,
      order:{account:{account:'me',profile:'p'},write:true,policy:{allowed:['follow','message'],limits:{targets}},
        task:{kind,params:{}},attempts:[],deadline:Date.now()+60000},
      check:async()=>({allowed:['follow','message'],status:'running',stats:{},pending:[],invitations:targets.map(target=>({target}))}),
      local:()=>{},report:async(e:Result)=>{events.push(e);return {}},tool:async(op:string,args:Result={})=>{
        const step=args.step||op,target=args.target
        if(step==='check')return {ok:true,self_user_id:'me'}
        if(step==='open_home'){visits.push(target);return {ok:true,target,label:'p'+(visits.length+1),relation:'followed'}}
        if(step==='verify_follow')return {ok:true,target,after:'followed'}
        assert.equal(step,'open_chat')
        throw new ActionFailure('spaceConnectionTimeout','连接超时',true)
      }} as unknown as Port)
    await tools.execute('check',{})
    for(const target of targets){
      for(let i=0;i<4;i++)await tools.execute('open_home',{target,source:'指定名单'})
      for(let i=0;i<4;i++)assert.ok((await tools.execute('resume_home',{target})).reused)
      await assert.rejects(tools.execute('open_chat',{target}),/连接超时/)
    }
    assert.deepEqual(visits,targets)
    assert.ok(!events.some(e=>e.type==='diagnostic'||e.type==='incident'))
  })
  test(kind+' 打开中断时只保留关闭权限，确认已关闭才可开新页',async()=>{
    const steps:string[]=[]
    let recovered=false
    const tools=new TaskTools({signal:new AbortController().signal,
      order:{account:{account:'me',profile:'p'},write:true,policy:{allowed:['follow'],limits:{targets:[target]}},
        task:{kind,params:{}},attempts:[],deadline:Date.now()+60000},
      check:async()=>({allowed:['follow'],status:'running',stats:{},pending:[],invitations:[]}),
      local:()=>{},report:async()=>({}),tool:async(op:string,args:Result={})=>{
        const step=args.step||op
        if(step==='check')return {ok:true,self_user_id:'me'}
        steps.push(step)
        if(step==='leave_home'){
          assert.ok(args.interruptedOpening && args.label==='p2')
          if(!recovered)throw new ActionFailure('technicalTimeout')
          return {ok:true,closed:true}
        }
        assert.equal(step,'open_home')
        if(!recovered)throw Object.assign(new ActionFailure('technicalTimeout'),{retainedHome:{target,label:'p2'}})
        return {ok:true,target,label:'p3',relation:'followed'}
      }} as unknown as Port)
    await tools.execute('check',{})
    const visit=()=>tools.execute('open_home',{target,source:'指定名单'})
    assert.ok((await visit()).deferred)
    await assert.rejects(tools.execute('verify_follow',{target}),/打开/)
    recovered=true
    await tools.execute('check',{})
    assert.equal((await visit()).label,'p3')
    assert.deepEqual(steps,['open_home','leave_home','leave_home','open_home'])
  })
}
for(const action of ['message','follow'])test('抖音七人未决只读复核可回收纯复核页，保留原操作 '+action,async()=>{
  const pending=Array.from({length:7},(_,i)=>({target:'u'+i,operationId:crypto.randomUUID(),status:'unknown',action,text,targetHold:'followUnverified'}))
  const pages=new Set<string>(),events:Result[]=[]
  const tools=new TaskTools({signal:new AbortController().signal,
    order:{account:{account:'me',profile:'p'},write:true,policy:{allowed:[],limits:{}},
      task:{kind:'dy_mutual',params:{}},attempts:[],deadline:Date.now()+60000},
    check:async()=>({allowed:[],status:'running',stats:{},pending,invitations:[]}),
    local:()=>{},report:async(e:Result)=>{events.push(e);return {}},tool:async(op:string,args:Result={})=>{
      const target=args.target
      if(op==='check')return {ok:true,self_user_id:'me'}
      if(op==='open_home'){
        if(pages.size>=3)throw new ActionFailure('followProbeCapacity','已满',true)
        pages.add(target)
        return {ok:true,target,label:'p'+(Number(target.slice(1))+2),relation:'followed'}
      }
      if(op==='verify_follow')return {ok:true,target,after:'unknown'}
      if(op==='open_chat')return {ok:true,target,opened:true}
      if(op==='read_chat')return {ok:true,target,identityVerified:true,messages:[]}
      assert.equal(op,'leave_home')
      assert.ok(args.reviewOnly && args.retire)
      if(action==='message')assert.ok(events.some(e=>e.message?.includes(args.reviewSnapshot)))
      assert.ok(pages.delete(target))
      return {ok:true,closed:true}
    }} as unknown as Port)
  await tools.execute('check',{})
  for(const {operationId} of pending)assert.equal((await tools.execute('review_'+action,{operationId})).result,'unknown')
  assert.equal(pending.length,7)
  assert.ok(pages.size<=3)
  assert.ok(!events.some(e=>e.type==='proof'))
})
test('续领后仅凭本单未决操作只读复核，不创建发送授权',async()=>{
  const {state,run,mock,calls,events}=setup('xhs_mutual')
  await run('check')
  const operationId=crypto.randomUUID()
  state.invitations=[]
  state.allowed=[]
  state.pending=[{operationId,target,action:'message',status:'unknown',text,noteId:'note'}]
  await assert.rejects(run('review_message',{operationId:crypto.randomUUID()}))
  for(const change of [{id:'1798505321868-abcdefgh'},{mine:false},{text:'别的正文'},{rejected:true},{id:'a.b.abc'},{}]) {
    mock.messages=[{id:'me.'+target+'.abc',mine:true,bubble:true,text,...change}]
    const res=await run('review_message',{operationId})
    assert.equal(res.result,Object.keys(change).length?'unknown':'confirmed')
  }
  assert.ok(!calls.some(c=>['follow_home','message'].includes(c.step)))
  assert.equal(events.filter(e=>e.proof).length,1)
  assert.equal(events.at(-1)?.proof.noteId,'note')
})
for(const kind of ['dy_mutual','xhs_mutual']){
  test(kind+' 身份疑点后最终复核遇通信错误仍保留只读核实，不能提交',async()=>{
    const {run,mock,tools,calls,events,open,follow}=setup(kind)
    await open()
    mock.fault='identityUncertain'
    await assert.rejects(run('check'))
    mock.fault='technicalTimeout'
    const n=calls.length
    await assert.rejects(run('check',{final:true}))
    assert.equal(calls.length,n+2)
    assert.ok(tools.needsIdentityReview && !tools.technicalCheck)
    await assert.rejects(follow(),/冻结写入/)
    assert.ok(!events.some(e=>e.type==='incident'))
    mock.fault=''
    await run('check',{label:'p2'})
    assert.ok(!tools.needsIdentityReview)
  })
  test(kind+' 会话身份证据不足单独跳过，不登记通道故障',async()=>{
    const {run,mock,events,open,follow}=setup(kind)
    await open()
    await follow()
    mock.fault='chatIdentityUnknown'
    await run('read_chat',{target}).catch(e=>assert.equal(e.code,'chatIdentityUnknown'))
    assert.ok(!events.some(e=>e.type==='diagnostic' && !e.verified))
  })
  test(kind+' 身份不足保留原轮，复核后只接续已明确未提交的动作',async()=>{
    const {open,run,follow,tools,mock,events,calls}=setup(kind)
    await open()
    mock.fault='identityUncertain'
    assert.equal((await follow()).result,'notSubmitted')
    assert.equal(tools.needsIdentityReview,true)
    await assert.rejects(follow(),/冻结写入/)
    await assert.rejects(run('leave_home',{target}),/冻结写入/)
    mock.fault=''
    await run('check',{label:'p2'})
    assert.equal(calls.at(-1)?.args.reviewLabel,'p2')
    assert.equal((await follow()).result,'confirmed')
    assert.equal((await run('message',{target,text:'你好，互关后加我微信'})).regenerate,true)
    mock.fault='identityUncertain'
    assert.equal((await run('message',{target,text})).result,'notSubmitted')
    mock.fault=''
    await run('check')
    mock.draft=text
    mock.messages=kind==='dy_mutual'?pair:[{id:'x',text:'互关提示',notice:true}]
    await run('read_chat',{target})
    const message={target,text,systemIds:mock.messages.map(m=>m.id)}
    await assert.rejects(run('message',message),/判断理由/)
    assert.equal((await run('message',{...message,reviewReason:'只有系统提示'})).result,'confirmed')
    assert.equal(calls.at(-1)?.args.resumeDraft,true)
    assert.equal(calls.at(-1)?.args.reviewed.length,mock.messages.length)
    assert.equal(events.some(e=>e.type==='incident'),false)
    assert.deepEqual(events.filter(e=>e.proof).map(e=>e.proof.result),['notSubmitted','confirmed','notSubmitted','confirmed'])
  })
  test(kind+' 最终无法核实、明确切号和风险立即停，保留现场',async()=>{
    for(const code of ['identityUncertain','accountMismatch','loginOrVerification','spaceUnavailable']){
      const {run,tools,mock,events,calls}=setup(kind)
      mock.fault='identityUncertain'
      await assert.rejects(run('check'))
      mock.fault=code
      await assert.rejects(run('check',{final:code==='identityUncertain'}))
      assert.equal(events.at(-1)?.type,'incident')
      if(code==='accountMismatch') assert.match(events.at(-1)?.message,/确认登录身份不符/)
      await assert.rejects(run('check'))
      await tools.close()
      assert.equal(calls.length,2)
    }
  })
  test(kind+' 私信超时保留未决，不再提交',async()=>{
    const {open,run,follow,mock,calls}=setup(kind)
    await open()
    await follow()
    mock.fault='technicalTimeout'
    assert.equal((await run('message',{target,text})).result,'unknown')
    assert.equal(calls.filter(c=>c.step==='message').length,1)
  })
}

for(const kind of ['dy_mutual','xhs_mutual'])test(kind+' 回退证据只来自同目标复核，收到中台结束回执不再提示下一人',async()=>{
  for(const mode of ['rollback','timeout','unknown','success']){
    const {port,open,follow,events,calls,mock}=setup(kind)
    port.order.attempts=[{executorVersion:'2.0.48-wintest'} as typeof port.order.attempts[number]]
    port.journal.protection=()=>({})
    const original=port.tool
    port.tool=async(op,args)=>{
      if((args?.step||op)==='verify_follow'){
        if(mode==='success')return {ok:true,target,after:'followed'}
        if(mode==='unknown')return {ok:true,target,after:'unknown'}
        if(mode==='timeout')return {ok:true,target,after:'unfollowed'}
        return kind==='dy_mutual'?{ok:true,target,after:'unknown',source:'followed',independent:'unfollowed'}:
          {ok:true,target,previous:'followed',after:'unfollowed'}
      }
      return original(op,args)
    }
    const report=port.report
    port.report=async e=>({...await report(e),...(e.type==='proof' && e.proof.followRollback &&
      {status:'stopped',accepted:kind==='dy_mutual'?'skipped':'failed',message:'连续 3 次关注回退',
        followRollbacks:{consecutive:3,total:3,divergent:0,limit:3,ended:true as const}})})
    await open()
    mock.fault=mode==='timeout'?'technicalTimeout':kind==='dy_mutual'?'followUnverified':'followReverted'
    const result=await follow()
    const proof=events.find(e=>e.proof)?.proof
    if(mode!=='rollback'){assert.equal(proof.followRollback,undefined);continue}
    assert.equal(proof.followRollback,kind==='dy_mutual'?'divergent':'reverted')
    assert.equal(result.continueNext,false)
    assert.equal(result.stopped,true)
    assert.match(result.advice,/3 次关注回退/)
    assert.equal(calls.some(c=>c.step==='leave_home'),false)
  }
})
