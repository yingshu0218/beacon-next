import assert from 'node:assert/strict'
import {test} from 'node:test'
import {ActionFailure,type Result} from '../packages/runtime/ego.ts'
import {TaskTools,type Port} from '../packages/runtime/task-tools.ts'

const noteId='1234567890123456',commentId='123',target='buyer'
function fixture(kind:string,write=true,available=1) {
  const events:Result[]=[], calls:Result[]=[]
  const state={channel:{available},allowed:write?(kind==='xhs_leads'?['comment']:['message','follow']):[],status:'running',stats:{},pending:[],invitations:[{target,commentId}]}
  const mock={fault:'',self:'me',submitted:false}
  const port={
    signal:new AbortController().signal,
    order:{account:{account:'me',profile:'p'},write,policy:{allowed:state.allowed,limits:{}},task:{kind,params:{}}},
    check:async()=>state,local:()=>{},journal:{begin:()=>({arm(){},result(){}})},reserve:async()=>({}),
    report:async(e:Result)=>{events.push(e);return {...state,accepted:e.proof?.result}},
    tool:async(op:string,args:Result={})=>{
      calls.push({op,...args})
      if(mock.fault) throw new ActionFailure(mock.fault,mock.fault,!mock.submitted)
      if(op==='check') return {ok:true,self_user_id:mock.self}
      if(op==='search' || op==='list_notes') return {notes:[{note_id:noteId},{note_id:'2345'}]}
      if(op==='open_note') return {note_id:args.note_id,author_id:'author',title:'作品',detailLabel:args.note_id===noteId?'p2':'p4'}
      if(op==='observe') return {pages:['p1','p2','p3','p4']}
      if(op==='read_comments') return {note_id:noteId,comments:[{comment_id:commentId,user_id:target,nickname:'用户',text:'咨询'}]}
      if(op==='inspect_comment_user') return {ok:true,opened:true,matched:true,target,label:'p3'}
      if(op==='close_note')return {ok:true,closed:true}
      return {ok:true,note_id:noteId,target:{comment_id:commentId,user_id:target},sent:true,message_id:kind==='xhs_comment_dm'?'me.buyer.456':'456',message_text:args.text}
    },
  } as unknown as Port
  const tools=new TaskTools(port)
  const run=(op:string,args:Result={})=>tools.execute(op,args)
  const open=async()=>{
    await run('check')
    await run('search',{keyword:'业务'})
    await run('open_note',{noteId})
    await run('read_comments')
    await run('open_chat',{commentId})
  }
  const send=()=>run('message',{commentId,reason:'真实需求',text:'你好，方便交流吗？'})
  return {run,open,send,tools,events,calls,mock,port}
}
test('小红书仍在详情时换词失败，允许关详情后按原词重读卡片',async()=>{
  const {run,calls,events,mock}=fixture('xhs_comment_dm')
  await run('check')
  await run('search',{keyword:'原词'})
  await run('open_note',{noteId})
  mock.fault='searchDetailOpen'
  const issue=await run('search',{keyword:'新词'})
  assert.equal(issue.code,'searchDetailOpen')
  assert.equal(issue.continueNext,true)
  assert.match(issue.advice,/close_note/)
  mock.fault=''
  await run('close_note')
  await assert.rejects(run('open_note',{noteId:'2345'}),/当前搜索结果/)
  await run('list_notes')
  assert.equal(calls.at(-1)?.keyword,'原词')
  await run('open_note',{noteId:'2345'})
  assert.equal(events.some(e=>e.type==='incident'),false)
})
for(const kind of ['dy_comment','dy_comment_dm']) test(kind+' 原作品内下翻和回看都保留页面归属',async()=>{
  const {run,calls}=fixture(kind)
  await run('check')
  await run('search',{keyword:'测试'})
  await run('open_note',{noteId})
  await run('scroll_comments')
  await run('scroll_comments',{direction:'up'})
  assert.deepEqual(calls.filter(c=>c.op==='scroll_comments').map(c=>[c.detailLabel,c.direction]),[['p2','down'],['p2','up']])
})
for(const kind of ['dy_comment','dy_comment_dm']) test(kind+' 未授权时拒绝浏览，单篇剩余额度不能放大整单权限',async()=>{
  for(const [write,available] of [[false,0],[true,1],[true,0]] as const){
    const {run}=fixture(kind,write,available)
    if (!write) {
      await assert.rejects(run('check'),/没有此工具/)
      await assert.rejects(run('search',{keyword:'测试'}),/没有此工具/)
      continue
    }
    await run('check')
    const result=await run('search',{keyword:'测试'})
    assert.equal(result.notes[0].progress.available,available)
    await run('open_note',{noteId})
    const {progress}=await run('read_comments')
    assert.equal(progress.available,available)
    assert.equal(progress.workRemaining,kind==='dy_comment'?3:10)
  }
})
for(const kind of ['dy_comment_dm','xhs_comment_dm']){
  test(kind+' 打开会话后复核证据不足，保留现场并在原轮恢复',async()=>{
    const {run,open,send,tools,events,calls,mock}=fixture(kind)
    await open()
    mock.fault='identityUncertain'
    await assert.rejects(run('read_chat',{commentId}),/identityUncertain/)
    assert.ok(tools.needsIdentityReview)
    assert.equal(events.at(-1)?.type,'progress')
    await assert.rejects(send(),/冻结写入/)
    await assert.rejects(run('close_chat',{commentId}),/冻结写入/)
    mock.fault=''
    await run('read_chat',{commentId})
    assert.ok(tools.needsIdentityReview)
    await run('check',{label:'p3'})
    assert.equal(calls.at(-1)?.reviewLabel,'p3')
    assert.equal(tools.needsIdentityReview,false)
    assert.equal(events.at(-1)?.identityReview,false)
    assert.match(events.at(-1)?.message,/复核一致/)
    assert.equal((await send()).result,'confirmed')
    assert.equal(calls.filter(t=>t.op==='dm_comment_user').length,1)
    assert.equal(events.some(e=>e.type==='incident'),false)
  })
  test(kind+' 在原会话复核或关闭时无需重新打开已释放作品',async()=>{
    const {open,run,calls,events,mock}=fixture(kind)
    await open()
    assert.equal((await run('open_note',{noteId})).reused,true)
    if(kind==='dy_comment_dm') await run('open_note',{noteId:'2345'})
    const list=await run('list_pages')
    assert.equal(list.chats[0].commentId,commentId)
    await run('close_note',{noteId})
    assert.equal(calls.at(-1)?.detailLabel,'p2')
    if(kind==='dy_comment_dm') assert.equal((await run('list_pages')).notes[0].current,true)
    mock.fault='pageOpenFailed'
    {
      const failed=await run('read_chat',{commentId})
      assert.equal(failed.code,'pageOpenFailed')
      assert.equal(failed.continueNext,true)
      assert.equal(failed.scope,'target')
      assert.equal(failed.ok,false)
    }
    assert.ok(!events.some(e=>e.type==='diagnostic'))
    mock.fault=''
    await run('read_chat',{commentId})
    await run('close_chat',{commentId})
    assert.equal(calls.at(-1)?.homeLabel,'p3')
    assert.equal(calls.filter(c=>c.op==='check').length,1)
  })
  test(kind+' 初次无身份、重新核实、提交前后未决保护',async()=>{
    const {run,open,send,tools,mock,events}=fixture(kind)
    mock.self=''
    await assert.rejects(run('check'),/identityUncertain/)
    mock.self='me'
    await open()
    mock.fault='identityUncertain'
    assert.equal((await send()).result,'notSubmitted')
    mock.fault=''
    await run('check')
    mock.submitted=true
    mock.fault='identityUncertain'
    assert.equal((await send()).result,'unknown')
    assert.ok(tools.needsIdentityReview)
    await assert.rejects(send(),/冻结写入/)
    assert.deepEqual(events.filter(e=>e.proof).map(e=>e.proof.result),['notSubmitted','unknown'])
  })
  test(kind+' 确认不符、最终不明及风险均强停',async()=>{
    for(const code of ['accountMismatch','identityUncertain','spaceUnavailable','loginOrVerification','platformBlocked']){
      const {run,open,tools,mock,events,calls}=fixture(kind)
      await open()
      mock.fault=code
      await assert.rejects(run('check',{final:code==='identityUncertain'}))
      assert.equal(events.at(-1)?.type,'incident')
      if(code==='identityUncertain') assert.match(events.at(-1)?.message,/最终无法核实/)
      if(code==='accountMismatch') assert.match(events.at(-1)?.message,/确认登录身份不符/)
      await assert.rejects(run('check'))
      await tools.close()
      assert.ok(!calls.some(t=>t.op==='end'))
    }
  })
}

for(const kind of ['dy_comment','dy_comment_dm','xhs_leads','xhs_comment_dm','dy_leads','dy_inbox','dy_unfollow','xhs_unfollow']){
  test(kind+' 只读 check 通信中断只重查一次，超时不清除真实身份疑点',async()=>{
    const {mock,tools,run,calls,events}=fixture(kind,kind!=='dy_inbox' && kind!=='dy_leads')
    mock.fault='technicalTimeout'
    await assert.rejects(run('check'))
    assert.equal(calls.length,2)
    assert.ok(tools.technicalCheck && !events.some(e=>e.identityReview || e.type==='incident'))
    mock.fault='identityUncertain'
    await assert.rejects(run('check'))
    assert.equal(calls.length,3)
    assert.equal(events.at(-1)?.identityReview,true)
    mock.fault='timeout'
    await assert.rejects(run('check'))
    assert.equal(calls.length,5)
    assert.ok(!tools.technicalCheck && tools.needsIdentityReview && events.at(-1)?.identityReview)
    mock.fault='accountMismatch'
    await assert.rejects(run('check'))
    assert.equal(calls.length,6)
    assert.equal(events.at(-1)?.type,'incident')
  })
}

test('首次提交证据使用登记时钟，通信重查不改变业务提交次数',async()=>{
  const {port,open,send,calls,events}=fixture('dy_comment_dm')
  const at=Date.now()-3600000
  port.reserve=async intent=>({operationId:intent.operationId,deadline:Date.now()+60000,keys:[],at})
  await open()
  await send()
  const proofs=events.filter(e=>e.type==='proof')
  assert.equal(proofs.length,1)
  assert.ok(proofs[0].proof.at>=at && proofs[0].proof.at<at+30000)
  assert.equal(calls.filter(c=>c.op==='dm_comment_user').length,1)
})

for(const kind of ['xhs_leads','xhs_comment_dm'])test(kind+' 作者未知的保留页只能核实关闭，超时重试仍绑定原词和 p1',async()=>{
  const {run,port,calls}=fixture(kind)
  const tool=port.tool
  let closes=0
  port.tool=async(op,args)=>{
    if(op==='open_note')throw Object.assign(new ActionFailure('closeFailed'),{retainedNote:{id:noteId,label:'p1'}})
    if(op==='close_note') {
      assert.deepEqual(args,{expectedNoteId:noteId,keyword:'业务',detailLabel:'p1',closeOnly:true})
      if(!closes++)throw new ActionFailure('technicalTimeout')
      return {ok:true,closed:true}
    }
    return tool(op,args)
  }
  await run('check')
  await run('search',{keyword:'业务'})
  assert.ok((await run('open_note',{noteId})).closeOnly)
  assert.deepEqual((await run('list_pages')).notes,[])
  for(const name of ['read_comments','open_note','search',kind==='xhs_leads'?'comment':'follow'])
    await assert.rejects(run(name),/作者未核实/)
  await assert.rejects(run('close_note',{noteId:'other'}))
  await assert.rejects(run('close_note'),/technicalTimeout/)
  assert.ok((await run('close_note')).closed)
  assert.equal(closes,2)
  assert.ok(!calls.some(c=>c.op==='dm_comment_user'||c.op==='reply_comment'))
})

test('评论私信失联保留双层引用，确认消失才要求重新读取原评论',async()=>{
  const {run,open,port}=fixture('xhs_comment_dm')
  await open()
  const tool=port.tool
  let mode='timeout'
  port.tool=async(op,args)=>{
    if(op==='inspect_comment_user' && mode!=='restored'){
      if(mode==='timeout')throw new ActionFailure('technicalTimeout')
      return {ok:true,sessionGone:true,noteId,target,skip:'pageMissing'}
    }
    return tool(op,args)
  }
  await run('read_chat',{commentId})
  assert.equal((await run('list_pages')).chats.length,1)
  mode='gone'
  await run('read_chat',{commentId})
  assert.equal((await run('list_pages')).chats.length,0)
  await assert.rejects(run('open_chat',{commentId}))
  mode='restored'
  await run('read_comments')
  assert.ok((await run('open_chat',{commentId})).matched)
})

test('仅可重定位的未知结果允许关闭原笔记，保留会话及禁止关聊天页',async()=>{
  const {run,open,port}=fixture('xhs_comment_dm')
  await open()
  const p:any={status:'pending',action:'message',text:'问候',target,commentId,noteId,keyword:'业务'}
  const state:any=await port.check()
  state.pending.push(p)
  await assert.rejects(run('close_note'),/在途/)
  p.status='unknown'
  await assert.rejects(run('close_note'),/定位/)
  p.source={nickname:'用户',commentText:'已变化'}
  await assert.rejects(run('close_note'),/定位/)
  p.source.commentText='咨询'
  await run('close_note')
  assert.equal((await run('list_pages')).chats.length,1)
  await assert.rejects(run('close_chat',{commentId}),/未决/)
  assert.ok((await run('read_chat',{commentId})).matched)
})
