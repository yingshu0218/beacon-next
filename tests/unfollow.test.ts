import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claim, command } from '../packages/core/domain.ts'
import { emptyState, templates } from '../packages/core/model.ts'
import { reportTask, taskIntent, taskStatus } from '../packages/core/task-protocol.ts'
import { TaskTools, actionCatalog } from '../packages/runtime/task-tools.ts'
import { OperationJournal } from '../packages/runtime/operation-journal.ts'
import { receive } from './protocol.ts'

const {readUnfollowButton, readFollowingCount, runUnfollow} = await import(new URL('../components/ego/unfollow.js',import.meta.url).href)
const day=86400000
function setup(kind:'dy_unfollow'|'xhs_unfollow',write=true) {
  const s=emptyState(),now=s.now,platform=templates[kind].platform
  s.deliveryOnly=true
  s.schemaVersion=2
  s.devices.push({id:'pc',name:'test',os:'Windows',version:'test',lastSeen:now,canWorkspace:true,canDeliver:true,
    profiles:['A'],paused:false,env:{},group:'',component:'test',autoUpdate:true,bots:[],taskProtocol:2})
  s.components.push({version:'test',active:true,taskProtocol:2,taskWorkspace:true,published:now,files:['unfollow-flow.js']})
  command(s,{op:'project',project:{name:'项目',purpose:'acquisition',accounts:[{platform,account:'owner',profile:'A',deviceId:'pc'}]}})
  const projectId=s.projects[0].id
  command(s,{op:'task',task:{kind,projectId,name:'测试',params:{protectedUsers:['safe']}}})
  const task=s.tasks[0]
  assert.equal(task.params.days,14)
  assert.equal(task.limit,10)
  task.limit=3
  s.operations=[]
  s.mutualRecords=[]
  for(const target of ['a','b','c','d','e','safe','young','boundary','late','peer','former','other','invalid']) {
    const at=now-(target==='young'?13:target==='boundary'?14:20)*day
    const id=crypto.randomUUID()
    const base={id,account:'owner',platform,projectId:target==='other'?'another':projectId,orderId:'old',attemptId:'original',
      taskName:'互关',taskId:'original',at}
    s.mutualRecords.push({...base,userId:target,follow:'confirmed',followDetail:'已确认',followAt:target==='invalid'?0:at,
      nickname:target,keyword:'',reason:'测试',source:'指定名单',reciprocal:'pending',
      ...(target==='former' && {firstReciprocalAt:at+1})})
    s.operations.push({...base,kind:kind==='dy_unfollow'?'dy_mutual':'xhs_mutual',agent:'DSH',deviceId:'pc',deadline:at+day,
      intent:{account:'owner',profile:'A',target,operationId:id,action:'follow',reason:'测试'},
      keys:[],status:'confirmed',primary:true,metric:'followed',
      evidence:[{operationId:id,target,account:'owner',eventId:crypto.randomUUID(),agent:'DSH',deviceId:'pc',
        attemptId:'original',orderId:'old',at,recorded:target==='late'?now-day:at,result:'confirmed',accepted:'confirmed',
        relation:'followed',detail:'已关注',...(target==='peer'&&{peerFollows:true})}]})
  }
  const run=()=>command(s,{op:'run',taskId:task.id,write},now)[0]
  s.components[0].files=[]
  assert.throws(run,/支持取消关注/)
  s.components[0].files=['unfollow-flow.js']
  const o=run()
  assert.equal(claim(s,'pc',now)?.id,o.id)
  const b=receive(s,o,now)
  const status=()=>taskStatus(s,'pc',b,now)
  let seq=0
  const send=(event:unknown)=>reportTask(s,'pc',{...b,seq:++seq,event},now).result
  return {s,o,b,status,send,now}
}

for(const kind of ['dy_unfollow','xhs_unfollow'] as const) {
  test(kind+' 点击前重新核实，单次提交后只回读原页',async()=>{
    const isDy=kind==='dy_unfollow'
    let state='已关注',taps=0,opens=0
    const makePage=(label:string)=>({
      label,spaceId:1,openedBy:'agent',
      url:async()=> 'https://www.xiaohongshu.com/user/profile/owner',
      goto:async()=>{opens++},waitForFunction:async()=>true,
      evaluate:async(fn:Function,arg:any)=>{
        if(fn.name==='xhsRestriction') return null
        if(fn.name==='readDouyin') return {handle:'owner',avatar:'avatar',self_user_id:'owner'}
        if(fn.name==='mutualLogin') return {count:1}
        if(fn.name==='readFollowingCount') return 15
        if(fn.name==='readUnfollowButton') return {label:state,point:arg.point??{x:14,y:8}}
        return {ok:true,followLabel:state,relation:state==='关注'?'unfollowed':'followed'}
      }
    })
    const pages=[makePage('p1'),makePage('p2')]
    const space={spaceId:1,page:()=>pages[0],pages:async()=>pages}
    const cfg={isDy,accountId:'owner',deadline:Date.now()+30000,stopFile:'',target:'a',armed:true,label:'p2'}
    const pace=async()=>{}
    const check=await runUnfollow(space,{...cfg,op:'check'},pace)
    assert.equal(check.count,15)
    const settings={...cfg,profileProof:check.profileProof}
    await runUnfollow(space,{...settings,op:'inspect_home'},pace)
    const before=opens
    const submit=(change:boolean)=>runUnfollow(space,{...settings,op:'unfollow'},pace,
      async(_:unknown,p:unknown,options:{beforePress:(p:unknown)=>Promise<boolean>})=>{
        if(change) state='相互关注'
        if(!await options.beforePress(p))return {ok:false}
        taps++
        state='关注'
        return {ok:true}
      })
    assert.equal((await submit(true)).beforeSubmit,true)
    assert.equal(taps,0)
    state='已关注'
    assert.equal((await submit(false)).after,'unfollowed')
    assert.equal(taps,1)
    assert.equal(opens,before)
    await runUnfollow(space,{...settings,op:'reconcile'},pace)
    assert.equal(opens,before+1)
  })
  test(kind+' 到期名单、单次点击、未知跳过及整批净减少结算',async()=>{
    const {s,o,b,status,send,now}=setup(kind)
    const dir=mkdtempSync(join(tmpdir(),'beacon-unfollow-'))
    const calls:string[]=[]
    try {
      assert.deepEqual(status().unfollowTargets?.map(r=>r.target),['a','b','c','d','e'])
      assert.deepEqual(status().allowed,[])
      const tools=new TaskTools({binding:b,order:o,journal:new OperationJournal(dir),signal:new AbortController().signal,
        local:()=>{},check:async()=>status(),reserve:async intent=>taskIntent(s,'pc',{...b,intent},now),
        report:async event=>send(event),tool:async(op,args)=>{
          calls.push(op)
          if(op==='check'||op==='reconcile')return {ok:true,identity:'owner',count:op==='check'?50:49}
          if(op==='inspect_home') return {ok:true,target:args?.target,label:'p2',followLabel:args?.target==='a'?'互相关注':'已关注'}
          return {ok:true,target:args?.target,before:'已关注',after:args?.target==='c'?'unknown':'unfollowed',followLabel:'关注'}
        }})
      const exec=(op:string,target?:string)=>tools.execute(op,target?{target}:{})
      await exec('check')
      assert.equal((await exec('inspect_home','a')).skipTarget,true)
      await assert.rejects(exec('unfollow','a'))
      await assert.rejects(exec('inspect_home','safe'))
      for(const id of ['b','c','d']) {
        await exec('inspect_home',id)
        const result=await exec('unfollow',id)
        assert.equal(result.result,id==='c'?'unknown':'confirmed')
        await assert.rejects(exec('unfollow',id))
      }
      assert.equal(status().stats.unfollowReadback,2)
      assert.equal(status().stats.unresolved,1)
      assert.deepEqual(status().allowed,[])
      await assert.rejects(exec('inspect_home','e'))
      await exec('reconcile')
      await exec('reconcile')
      assert.equal(calls.filter(op=>op==='unfollow').length,3)
      assert.equal(calls.filter(op=>op==='reconcile').length,1)
      assert.equal(status().stats.unfollowed,1)
      assert.equal(s.mutualRecords?.find(r=>r.userId==='a')?.reciprocal,'yes')
      assert.equal(s.mutualRecords?.find(r=>r.userId==='b')?.reciprocal,'lost')
      assert.equal(s.mutualRecords?.find(r=>r.userId==='b')?.follow,'confirmed')
      send({type:'end',cause:'finish',message:'完成'})
      assert.equal(o.status,'partial')
    } finally {
      rmSync(dir,{recursive:true,force:true})
    }
  })

  test(kind+' 只读预演仅开放主页核实',()=>{
    const {o,send,status}=setup(kind,false)
    assert.deepEqual(Object.keys(actionCatalog(o)),['check','inspect_home'])
    send({type:'unfollowCount',stage:'before',count:2})
    send({type:'unfollowRead',target:'a',label:'已关注'})
    assert.equal(status().goal.completed,1)
    assert.deepEqual(status().allowed,[])
  })

  test(kind+' 识别精确总数和唯一按钮，拦截关系变化与遮挡',()=>{
    const isDy=kind==='dy_unfollow'
    const box={x:20,y:30,width:80,height:30,left:20,top:30,bottom:60,right:100}
    const button={innerText:'已关注',getBoundingClientRect:()=>box,matches:(s:string)=>s.startsWith(isDy?'button[data-e2e':'.xhs-user-follow-area'),contains:(e:unknown)=>e===button}
    const total={innerText:isDy?'关注\n189\n1人正在直播':'189\n关注',getClientRects:()=>[box]}
    const buttons=[button]
    const document={querySelector:()=>({querySelectorAll:()=>buttons}),querySelectorAll:()=>[total],elementFromPoint:()=>button}
    const location=new URL(isDy?'https://www.douyin.com/user/u':'https://www.xiaohongshu.com/user/profile/u')
    const read=(f:Function,args:unknown)=>runInNewContext('('+f+')(args)',{args,document,location,
      innerHeight:720,innerWidth:1080,getComputedStyle:()=>({visibility:'visible',opacity:'1',display:'block'})})
    assert.equal(read(readFollowingCount,isDy),189)
    total.innerText='关注 1.2万'
    assert.equal(read(readFollowingCount,isDy),null)
    const lookup=()=>read(readUnfollowButton,{isDy,target:'u'})
    assert.equal(lookup().label,'已关注')
    buttons.push({...button,innerText:'相互关注'})
    assert.equal(lookup(),null)
    buttons.pop()
    document.elementFromPoint=()=>({...button})
    assert.equal(lookup(),null)
  })
}

for(const kind of ['dy_unfollow','xhs_unfollow'] as const)
  test(kind+' 断线重连先核验，保留整批记录，重新 check 后旧目标不可用',async t=>{
    const {s,b,o,status,send,now}=setup(kind)
    const folder=mkdtempSync(join(tmpdir(),'beacon-unfollow-check-'))
    t.after(()=>rmSync(folder,{recursive:true,force:true}))
    let count=51,checks=0
    const connect=()=>new TaskTools({order:o,binding:b,signal:new AbortController().signal,
      journal:new OperationJournal(folder),local(){},check:async()=>status(),report:async e=>send(e),
      reserve:async intent=>taskIntent(s,'pc',{...b,intent},now),
      tool:async(op,args)=>{
        if(op==='check'){
          if(++checks===2)throw new (await import('../packages/runtime/ego.ts')).ActionFailure('identityUncertain')
          return {ok:true,identity:'owner',count:count--}
        }
        if(op==='inspect_home')return {ok:true,label:'p2',target:args?.target,followLabel:'已关注'}
        assert.equal(op,'reconcile')
        return {ok:true,identity:'owner',count:47}
      }})
    let tools=connect()
    await tools.execute('check',{})
    await tools.execute('inspect_home',{target:'a'})
    await assert.rejects(tools.execute('check',{}))
    assert.ok(tools.needsIdentityReview && status().identityReview)
    assert.deepEqual(status().allowed,[])
    const batch=structuredClone(status().unfollowBatch)
    tools=connect()
    await assert.rejects(tools.execute('reconcile',{}))
    const restored=await tools.execute('check',{})
    assert.equal(restored.identity,'owner')
    assert.ok(restored.ok && !tools.needsIdentityReview && !status().identityReview)
    assert.deepEqual(restored.batch,batch)
    assert.equal(batch?.before,51)
    await tools.execute('inspect_home',{target:'b'})
    await tools.execute('check',{})
    await assert.rejects(tools.execute('unfollow',{target:'b'}),/先核实/)
    await tools.execute('reconcile',{})
    const after=structuredClone(status().unfollowBatch)
    await connect().execute('check',{})
    assert.equal(checks,5)
    assert.equal(after?.after,47)
    assert.equal(after?.checked.length,2)
    assert.deepEqual(status().unfollowBatch,after)
  })

test('取关空间仅凭原轮持久化绑定重连，同名、接管、资料冲突和不明创建均拒绝',async t=>{
  const {mutualSpace}=await import(new URL('../components/ego/step-clock.js',import.meta.url).href)
  const folder=mkdtempSync(join(tmpdir(),'beacon-unfollow-bind-'))
  t.after(()=>rmSync(folder,{recursive:true,force:true}))
  const cfg={attemptId:'round',spaceName:'Beacon round',profileId:'p',accountId:'a',op:'check',
    unfollowBindingFile:join(folder,'binding.json'),deadline:Date.now()+60000}
  const existing={id:'bound',profileId:'p',ownership:'agent',name:cfg.spaceName}
  let rows=[existing],creates=0
  const api={list:async()=>rows,open:async(id:string)=>{
    if(id!=='bound')creates++
    return {spaceId:'bound'}
  }}
  const connect=(changes={})=>mutualSpace(api,{...cfg,...changes},{},async()=>{})
  await assert.rejects(connect(),/spaceUnverified/)
  rows=[]
  await connect()
  rows=[existing]
  assert.equal((await connect()).spaceId,'bound')
  for(const changes of [{attemptId:'new'},{accountId:'b'},{profileId:'other'},{spaceId:'other'}])
    await assert.rejects(connect(changes))
  for(const changes of [{ownership:'user'},{profileId:''},{id:'other'}]){
    rows=[{...existing,...changes}]
    await assert.rejects(connect())
  }
  rows=[]
  api.open=async()=>{creates++;throw Error('ETIMEDOUT')}
  for(let i=0;i<2;i++)await assert.rejects(connect({unfollowBindingFile:join(folder,'other.json')}))
  assert.equal(creates,2)
})
