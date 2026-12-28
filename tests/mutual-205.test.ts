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
test('平台限制和关系回退立即冻结后续写入，保留现场与归属说明',async()=>{
  for(const code of ['restrictedUnknown','restrictedSelf','restrictedTarget','followReverted','followUnverified']){
    const {open,follow,tools,mock,events,calls}=setup(code.startsWith('restricted')?'xhs_mutual':'dy_mutual')
    await open()
    mock.fault=code
    await follow()
    assert.equal(events.at(-1)?.kind,'platform')
    assert.match(events.at(-1)?.message,/冻结写入/)
    if(code==='restrictedUnknown')assert.match(events.at(-1)?.message,/归属不明确/)
    await assert.rejects(follow(),/暂停或结束/)
    await tools.close()
    assert.equal(calls.length,3)
  }
})
function setup(kind:string) {
  const events:Result[]=[], calls:Result[]=[]
  const mock={fault:'',draft:'',messages:[] as Result[]}
  const allowed=['follow','message']
  const state={allowed,status:'running',stats:{},pending:[],invitations:[{target,operationId:'f'}]}
  const port={
    signal:new AbortController().signal,
    order:{account:{account:'me',profile:'p'},write:true,policy:{allowed,limits:{targets:[target]}},
      task:{kind,params:{}},attempts:[],deadline:Date.now()+60000},
    check:async()=>state,local:()=>{},journal:{begin:()=>({arm(){},result(){}})},reserve:async()=>({}),
    report:async(e:Result)=>{events.push(e);return {...state,accepted:e.proof?.result}},
    tool:async(op:string,args:Result={})=>{
      const step=args.step||op
      calls.push({step,args})
      if(mock.fault) throw new ActionFailure(mock.fault,mock.fault,mock.fault!=='technicalTimeout')
      if(step==='check') return {ok:true,self_user_id:'me'}
      if(step==='open_home') return {ok:true,target,label:'p2',relation:'unfollowed',nickname:'测试'}
      if(step==='read_chat') return {ok:true,matched:true,target,draft:mock.draft,messages:mock.messages}
      if(step==='message') return {ok:true,target,sent:true,message_id:'123',message_text:text}
      return {ok:true,target,after:'followed'}
    }
  } as unknown as Port
  const tools=new TaskTools(port)
  const run=(name:string,args:Result={})=>tools.execute(name,args)
  const open=async()=>{await run('check');await run('open_home',{target,source:'指定名单'})}
  const follow=()=>run('follow',{target,reason:'行业相关'})
  return {tools,run,open,follow,mock,events,calls}
}
for(const kind of ['dy_mutual','xhs_mutual']){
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
