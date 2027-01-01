import {test} from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {ToolTimes} from '../apps/client/tool-times.ts'
import {TaskTools,type Port} from '../packages/runtime/task-tools.ts'
import {ActionFailure} from '../packages/runtime/ego.ts'
import {timingBatch} from '../packages/core/step-times.ts'
import {streamClock} from '../apps/client/dsh-manual.mjs'

const ego=(name:string)=>new URL('../components/ego/'+name+'.js',import.meta.url).href
// 替身只替换物理输入与时间源，保留实际的授权前复读、分支和凭据判断。
const hooks=registerHooks({load(url,ctx,next){
  const source=url===ego('human')?`
    export const humanDelay=async()=>{throw Error('extra browse delay')},humanMove=async()=>({ok:true})
    export async function humanClick(page,point,options) {
      const ok=await options.beforePress(point)
      if(ok) page.press?.(point)
      return {ok}
    }
    export const humanClickLocator=humanClick`:
    url===ego('mutual-wait')?'export const mutualWait=file=>async(ms,key)=>file.push(key)':
    url===ego('step-clock')?'export const clock={sleep:async()=>{}};export const sleep=(...args)=>clock.sleep(...args);export const motionDelay=sleep,interval=sleep,setPhase=()=>{};export const feedback=fn=>fn();export {targetPageIssue,oncePerAction} from "./step-clock.js?real"':null
  return source?{format:'module',shortCircuit:true,source}:next(url,ctx)
}})
const {douyinMutual}=await import(ego('dy-mutual'))
const {clock}=await import(ego('step-clock'))
const {ACTIONS,classifyRisk,settleXhsReceipt}=await import(ego('xhs-actions'))
hooks.deregister()
const base={openedBy:'agent',spaceId:'s',label:'p2'}
type Row=Record<string,any>
function dy(){
  const waits:string[]=[],pressed:string[]=[]
  const state={relation:'followed',open:false,focused:false,text:'',sent:false,rollback:false,reloads:0,received:null as Row[]|null}
  const page={...base,url:async()=>'https://www.douyin.com/user/target',
    reload:async()=>{throw Error('不得刷新提交页')},
    loadProbe:async()=>{state.reloads++;if(state.rollback)state.relation='unfollowed'},
    press:(point:string)=>{
      pressed.push(point)
      if(point==='open')state.open=true
      if(point==='editor')state.focused=true
      if(point==='send')state.sent=true
      if(point==='follow')state.relation='followed'
    },
    keyboard:{insertText:async(text:string)=>{state.text=text}},
    evaluate:async(fn:Function):Promise<Row>=>{
      if(fn.name==='readDouyin')return {self_user_id:'self'}
      if(fn.name==='readDyMutualProfile')return {ok:true,nickname:'target',relation:state.relation,hit:true,followPoint:'follow',messagePoint:'open'}
      if(fn.name==='readDouyinChat')return state.open?{ok:true,nickname:'target',hit:true,editorPoint:'editor',sendPoint:'send',
        editor:{text:state.text,focused:state.focused},messages:state.sent?(state.received??[{fromMe:true,text:state.text,id:'51'}]):[]}:{code:'chatUnavailable'}
      throw Error(fn.name)
    }}
  const probes:Row[]=[]
  const space={page:()=>page,spaceId:'s',pages:async()=>[page,...probes],newPage:async()=>{
    const probe:Row={...base,label:'p3',url:page.url,evaluate:page.evaluate,
      goto:async(url:string)=>{assert.equal(url,'https://www.douyin.com/user/target');await page.loadProbe()},
      close:async()=>{probes.splice(probes.indexOf(probe),1)}}
    probes.push(probe)
    return probe
  }}
  const run=(op:string)=>douyinMutual(space,{op,target:'target',label:'p2',track:'hello',prepared:true,accountId:'self',waitFile:waits})
  return {waits,pressed,state,run,page,space,probes}
}
test('抖音未开会话、同站目标主页变化、唯一编号匹配但昵称冲突分别处理，均不写入',async()=>{
  const {run,pressed,page}=dy()
  assert.equal((await run('read_chat')).skip,'chatNotOpen')
  const original=page.evaluate
  page.evaluate=async(fn:Function)=>fn.name==='readDouyinChat'?
    {ok:true,linked:true,nickname:'different',messages:[]}:original(fn)
  assert.equal((await run('read_chat')).skip,'chatNicknameConflict')
  page.url=async()=>'https://www.douyin.com/user/changed'
  assert.equal((await run('open_chat')).code,'targetHomeChanged')
  page.url=async()=>'https://example.com/'
  assert.equal((await run('open_chat')).code,'wrongSite')
  assert.equal(pressed.length,0)
})
test('抖音已核实的只读历史会话无编辑器时只跳过本人，不累计控件异常',async t=>{
  let now=1000
  t.mock.method(Date,'now',()=>now+=500)
  const {run,pressed,page}=dy()
  const original=page.evaluate
  page.evaluate=async(fn:Function)=>fn.name==='readDouyinChat'?
    {ok:true,linked:true,nickname:'target',editor:null,messages:[{text:'旧消息',fromMe:false}]}:original(fn)
  const opened=await run('open_chat')
  assert.ok(opened.history && opened.readOnly && !opened.sendVisible)
  assert.ok((await run('read_chat')).readOnly)
  assert.equal((await run('message')).skip,'history')
  assert.equal(pressed.length,0)
})
test('抖音已准备的会话不重复抽取入口等待，缺失抽屉不盲点，发送前关系回退拦截',async t=>{
  let time=1000
  t.mock.method(Date,'now',()=>time+=500)
  const {waits,pressed,state,run}=dy()
  assert.equal((await run('open_chat')).opened,true)
  assert.equal((await run('message')).sent,true)
  assert.deepEqual(waits,['message_open','message_focus','message_input','message_send'])
  assert.deepEqual(pressed,['open','editor','send'])
  state.open=false
  assert.equal((await run('message')).skip,'preparedChatMissing')
  state.relation='unfollowed'
  assert.equal((await run('open_chat')).code,'followReverted')
  assert.equal(waits.length,4)
})
test('抖音同一目标回执排除同时收到的对方消息，无服务端编号的本条明确拒收不进入未决',async t=>{
  let time=1000
  t.mock.method(Date,'now',()=>time+=500)
  for(const failed of [false,true]){
    const {state,run,pressed}=dy()
    state.received=[{fromMe:false,text:'hello',id:'54'},
      {fromMe:true,text:'hello',...(failed?{id:null,bubble:true,system:true,rejected:'对方仅接收互关用户的私信'}:{id:'51'})}]
    await run('open_chat')
    const r=await run('message')
    assert.equal(r.sent,!failed)
    if(failed)assert.equal(r.rejected,true)
    assert.equal(pressed.filter(p=>p==='send').length,1)
  }
})
test('小红书回读处理重绘和换号，保留两次原因，稳定等待只一次，明确上限不继续试探',async()=>{
  const reads:Row[]=[{reason:'临时编号'},{confirmed:true,messageId:'a'},{reason:'会话未核实'},
    {confirmed:true,messageId:'b'},{confirmed:true,messageId:'c'},{confirmed:true,messageId:'c'}]
  const delays:number[]=[]
  const res=await settleXhsReceipt(async()=>reads.shift(),async()=>null,Infinity,async(ms:number)=>delays.push(ms))
  assert.equal(res.messageId,'c')
  assert.match(res.receiptDetail,/临时编号.*正式编号.*编号变更/)
  assert.equal(delays.filter(ms=>ms>=800).length,1)
  const stop=await settleXhsReceipt(async()=>({platformAlert:'greetingLimit'}),async()=>null,Infinity,assert.fail)
  assert.ok(stop.uncertain && stop.platformAlert==='greetingLimit')
})
test('抖音独立加载和只读复核前各等 2.5 秒，关系延迟 3.5 秒仍能确认',async t=>{
  let time=1000
  t.mock.method(Date,'now',()=>time)
  const delays:string[]=[]
  t.mock.method(clock,'sleep',async(ms:number,reason:string)=>{
    if(ms===2500)delays.push(reason)
    time+=ms
  })
  for(const lag of [0,3500,Infinity]){
    delays.length=0
    const {state,run,pressed,waits,page}=dy()
    state.relation='unfollowed'
    const start=time
    let loaded=0
    page.loadProbe=async()=>{state.reloads++;loaded=time}
    const original=page.evaluate
    page.evaluate=async fn=>{
      if(loaded)state.relation=time-loaded>=lag?'followed':'unfollowed'
      return original(fn)
    }
    if(lag===Infinity)await assert.rejects(run('follow'),/followReverted/)
    else assert.equal((await run('follow')).after,'followed')
    assert.equal(loaded-start,4500)
    assert.deepEqual(delays,['relationStable'])
    if(lag===Infinity){
      assert.ok(time-loaded>=4500)
      const review=time
      assert.equal((await run('verify_follow')).after,'unfollowed')
      assert.equal(loaded-review,2500)
      assert.ok(time-loaded>=4500)
      assert.deepEqual(delays,['relationStable','relationStable'])
    }else if(!lag)assert.equal(time-loaded,2000)
    assert.deepEqual(pressed,['follow'])
    assert.deepEqual(waits,['follow'])
  }
})
test('独立核验页先于实际关注预留，19 人只分配一次，原页不刷新',async t=>{
  let time=1000
  t.mock.method(Date,'now',()=>time)
  t.mock.method(clock,'sleep',async(ms:number)=>{time+=ms})
  const {page,space,state,pressed,probes,waits}=dy()
  const p1={...base,label:'p1'}
  space.pages=async()=>[p1,page,...probes]
  const create=space.newPage
  let created=0
  space.newPage=async()=>{
    assert.deepEqual(pressed,[])
    created++
    let url='about:blank'
    const p=await create()
    p.url=async()=>url
    p.goto=async(dest:string)=>{url=dest;await page.loadProbe()}
    return p
  }
  let ref:unknown=null
  for(let i=0;i<19;i++) {
    const target='person'+i
    page.url=async()=>'https://www.douyin.com/user/'+target
    state.relation='unfollowed'
    const cfg:Row={op:'follow',label:'p2',target,accountId:'self',waitFile:waits,reuseProbe:true,relationProbe:ref}
    assert.equal((await douyinMutual(space,cfg)).after,'followed')
    ref=cfg.relationProbe
    assert.deepEqual(ref,{label:'p3',target})
  }
  assert.equal(pressed.length,19)
  assert.equal(created,1)
  assert.equal(state.reloads,19)
  assert.equal(waits.filter(w=>w==='follow').length,19)
  probes[0].openedBy='unknown'
  state.relation='unfollowed'
  const result=await douyinMutual(space,{op:'follow',label:'p2',target:'person18',accountId:'self',waitFile:waits,reuseProbe:true,relationProbe:ref})
  assert.ok(result.beforeSubmit && result.code==='spaceUnavailable')
  assert.equal(pressed.length,19)
})
test('旧核验页失效或有草稿时保留旧页，预留新页再点击，跨站不继续',async t=>{
  let time=1000
  t.mock.method(Date,'now',()=>time)
  t.mock.method(clock,'sleep',async(ms:number)=>{time+=ms})
  const {beginEvidence,finishEvidence}=await import(ego('platform-evidence'))
  for(const mode of ['changed','draft','error','other','full','target','timeout','urlTimeout','captcha','self','mismatch','same']){
    const {page,space,state,pressed,probes,waits}=dy()
    state.relation='unfollowed'
    const baseUrl='https://www.douyin.com'
    const evaluate=page.evaluate
    page.evaluate=async(fn:Function)=>fn.name==='xhsRestriction'?{route:'profile',path:'/user/target',notice:'none'}:evaluate(fn)
    const prior=mode==='same'?'target':'old'
    const old={...base,label:'p4',url:async()=>mode==='other'?'https://example.org/':mode==='error'?'chrome-error://chromewebdata/':
      baseUrl+'/user/'+(['changed','full'].includes(mode)?'changed':prior),evaluate:async(fn:Function)=>{
        if(fn.name==='xhsRestriction')return {route:'profile',path:'/user/'+prior,notice:mode==='captcha'?'verification':'none',
          restriction:mode==='self'?'restrictedSelf':['target','same','mismatch'].includes(mode)?'restrictedTarget':undefined}
        if(fn.name==='readDouyin' && mode==='mismatch')return {self_user_id:'other'}
        if(fn.name==='readDouyin' && mode==='timeout')throw Error('CDP request timed out')
        return fn.name==='readDouyinChat'?{ok:true,editor:{text:'保留草稿'}}:page.evaluate(fn)
      }}
    let reads=0
    if(mode==='urlTimeout')old.url=async()=>{reads++;throw Error('Protocol error (Page.getNavigationHistory): timed out')}
    space.pages=async()=>[{...base,label:'p1',url:async()=>baseUrl},page,old,...probes,...(mode==='full'?[{...base,label:'p5'},{...base,label:'p6'}]:[])]
    const create=space.newPage
    space.newPage=async()=>{
      const p=await create()
      let url='about:blank'
      p.url=async()=>url
      p.goto=async(dest:string)=>{url=dest;await page.loadProbe()}
      return p
    }
    const cfg:Row={op:'follow',label:'p2',target:'target',accountId:'self',waitFile:waits,reuseProbe:true,relationProbe:{label:'p4',target:prior},evidence:true,mutualPreview:true}
    await beginEvidence(cfg,space)
    const out=await finishEvidence(await douyinMutual(space,cfg))
    if(mode==='urlTimeout')assert.equal(reads,2)
    const block:Row={other:'wrongSite',full:'followProbeCapacity',captcha:'platformVerification',self:'restrictedSelf',mismatch:'accountMismatch',same:'restrictedTarget'}
    if(block[mode]){
      assert.equal(out.code,block[mode],mode)
      assert.deepEqual(pressed,[])
      if(mode==='full')assert.equal(cfg.relationProbe,null)
    }else{
      assert.equal(out.after,'followed',mode)
      assert.equal(out.platformAlert,undefined,mode)
      assert.equal(out.__evidence,undefined,mode)
      assert.deepEqual(cfg.relationProbe,{label:'p3',target:'target'})
      assert.deepEqual(pressed,['follow'])
      assert.deepEqual(waits,['follow'])
    }
  }
})
test('抖音只读复核导航中断仅回收独占空白页，保留站点现场及接管页',async()=>{
  for(const url of ['about:blank','chrome-error://chromewebdata/','https://www.douyin.com/','takeover']){
    const {space,waits}=dy()
    let closed=0
    const tmp={...base,label:'p15',url:async()=>url,goto:async()=>{throw Error('net::ERR_CONNECTION_CLOSED')},close:async()=>closed++}
    space.newPage=async()=>tmp
    space.pages=async()=>[{...base,label:'p1'},{...tmp,openedBy:url==='takeover'?'unknown':'agent'}]
    await assert.rejects(douyinMutual(space,{op:'check',deadline:Date.now()+60000,stopFile:'',recheck:true,reuseProbe:true,accountId:'self',waitFile:waits}),
      url==='takeover'?/spaceUnavailable/:/ERR_CONNECTION_CLOSED/)
    assert.equal(closed,url.startsWith('https')||url==='takeover'?0:1)
  }
})
test('抖音作品页导航中断回收受管空页，关闭超时按实际列表确认，保留草稿和接管现场',async()=>{
  const {page,space,waits}=dy()
  let url='about:blank',present=false,closes=0,mode='ok'
  const tmp={...base,url:async()=>url,goto:async()=>{throw Error('net::ERR_CONNECTION_TIMED_OUT')},
    evaluate:async(fn:Function)=>fn.name==='readDouyin'?{}:mode!=='draft',
    close:async()=>{closes++;if(mode!=='pending')present=false;if(mode!=='ok')throw Error('Protocol timeout')}}
  page.evaluate=async()=>({keywordMatch:true})
  space.pages=async()=>[{...page,label:'p1'},...(present?[tmp]:[])]
  space.newPage=async()=>{assert.ok(!present);present=true;return tmp}
  const open=()=>douyinMutual(space,{op:'open_note',note_id:'123',keyword:'行业',waitFile:waits,reuseProbe:true})
  const close=()=>douyinMutual(space,{op:'close_note',expectedNoteId:'123',label:'p2',waitFile:waits})
  for(let i=0;i<4;i++)assert.equal((await open()).code,'noteReadInterrupted')
  assert.equal(closes,4)
  mode='pending'
  url='https://www.douyin.com/video/123'
  assert.deepEqual((await open()).retainedNote,{id:'123',label:'p2'})
  await assert.rejects(close(),/noteClosePending/)
  mode='draft'
  await assert.rejects(close(),/reviewRequired/)
  tmp.openedBy='unknown'
  await assert.rejects(close(),/spaceUnavailable/)
  tmp.openedBy='agent'
  url='https://www.douyin.com/video/999'
  await assert.rejects(close(),/noteUnavailable/)
  assert.equal(closes,6)
  url='https://www.douyin.com/video/123'
  mode='lostReply'
  assert.ok((await close()).closed)
  assert.ok((await close()).alreadyClosed)
  assert.equal(closes,7)
})
test('小红书两读缺作者后首次退出失败，恢复仅可关闭原笔记，无草稿且未接管才操作',async()=>{
  const id='123456789012345678901234',keyword='行业'
  let esc=0,draft=false,authorReads=0
  const ctx:Row={mutual:true,state:{},task:{spaceId:'s'},human:{profiles:{browse:{}}},stopped:async()=>false}
  const page={...base,label:'p1',keyboard:{press:async()=>{esc++}},
    waitForSelector:async(_sel:string,opts:Row)=>{if(opts.state==='hidden' && esc===1)throw Error('timeout')},
    evaluate:async(fn:Function)=>{
      if(fn.name==='readResults')return {nth:0,top:10}
      const src=String(fn)
      if(src.includes('author_id:')){authorReads++;return {note_id:id}}
      if(src.includes('const bar ='))return draft?'保留文本':null
      if(src.includes('note-detail-mask'))return null
      return true
    }}
  const result=await ACTIONS.open_note(page,{note_id:id,keyword},ctx)
  assert.equal(authorReads,2)
  assert.equal(result.code,'closeFailed')
  assert.deepEqual(result.retainedNote,{id,label:'p1'})
  const close=(word=keyword)=>ACTIONS.close_note(page,{expectedNoteId:id,keyword:word,closeOnly:true},ctx)
  assert.equal((await close('其他')).code,'noteChanged')
  page.openedBy='unknown'
  assert.equal((await close()).code,'reviewRequired')
  page.openedBy='agent'
  draft=true
  assert.equal((await close()).code,'draftPresent')
  draft=false
  assert.equal(esc,1)
  assert.ok((await close()).ok)
  assert.equal(esc,2)
  assert.equal(ctx.state.opened,undefined)
})
test('抖音三种开页遇到五页守卫时明确标记动作未开始',async()=>{
  const {space,page,waits,pressed}=dy()
  space.pages=async()=>[page,...[1,3,4,5].map(i=>({...base,label:'p'+i}))]
  for(const op of ['open_home','open_comment_home','open_note']){
    assert.deepEqual(await douyinMutual(space,{op,waitFile:waits,reuseProbe:true}),
      {ok:false,code:'followProbeCapacity',beforeSubmit:true})
  }
  assert.deepEqual(pressed,[])
  assert.deepEqual(waits,[])
})
test('独立页无法打开、额度耗尽、空间失效都在提交前返回具体原因',async()=>{
  for(const [message,code] of [['cannot create page','followProbeUnavailable'],['page limit','followProbeCapacity'],
    ['full','followProbeCapacity'],['ownership changed','spaceUnavailable']]) {
    const {page,space,state,pressed,waits}=dy()
    space.pages=async()=>[{...base,label:'p1'},page,...(message==='full'?[3,4,5].map(i=>({...base,label:'p'+i})):[])]
    space.newPage=async()=>{throw Error(message==='full'?'不得开新页':message)}
    state.relation='unfollowed'
    const r=await douyinMutual(space,{op:'follow',target:'target',label:'p2',accountId:'self',waitFile:waits,reuseProbe:true})
    assert.equal(r.code,code)
    assert.equal(r.beforeSubmit,true)
    assert.deepEqual(pressed,[])
    assert.deepEqual(waits,[])
  }
})
test('原页乐观状态不构成成功，独立页首次读旧值，复核一致才确认，原页绝不重载',async t=>{
  let time=1000
  t.mock.method(Date,'now',()=>time)
  t.mock.method(clock,'sleep',async(ms:number)=>{time+=ms})
  const {page,run,state,pressed,space,probes}=dy()
  state.relation='unfollowed'
  const create=space.newPage
  let fresh='unfollowed'
  space.newPage=async()=>{
    const p=await create()
    p.evaluate=async(fn:Function)=>fn.name==='readDyMutualProfile'?{ok:true,relation:fresh}:page.evaluate(fn)
    return p
  }
  await assert.rejects(run('follow'),/followUnverified/)
  assert.equal(probes.length,0)
  const conflict=await run('verify_follow')
  assert.deepEqual([conflict.source,conflict.independent,conflict.after],['followed','unfollowed','unknown'])
  fresh='followed'
  assert.equal((await run('verify_follow')).after,'followed')
  assert.equal(probes.length,0)
  assert.deepEqual(pressed,['follow'])
})
test('独立页不能代替原页授权，跨账号、跨空间与目标改变均禁止确认',async t=>{
  let time=1000
  t.mock.method(Date,'now',()=>time)
  t.mock.method(clock,'sleep',async(ms:number)=>{time+=ms})
  for(const code of ['accountMismatch','spaceUnavailable','targetHomeChanged','loginOrVerification']){
    const {run,page,space,pressed}=dy()
    const create=space.newPage
    space.newPage=async()=>{
      const p=await create()
      if(code==='spaceUnavailable')p.spaceId='elsewhere'
      if(code==='targetHomeChanged')p.url=async()=>'https://www.douyin.com/user/other'
      if(code==='accountMismatch')p.evaluate=async(fn:Function)=>fn.name==='readDouyin'?{self_user_id:'other'}:page.evaluate(fn)
      if(code==='loginOrVerification')p.evaluate=async()=>({code})
      return p
    }
    await assert.rejects(run('verify_follow'),new RegExp(code))
    assert.deepEqual(pressed,[])
  }
})
test('抖音等待中目标页变化，禁止导航其它主页',async t=>{
  const {page,run,state,pressed}=dy()
  t.mock.method(clock,'sleep',async()=>{page.url=async()=>'https://www.douyin.com/user/another'})
  await assert.rejects(run('verify_follow'),/targetHomeChanged/)
  assert.equal(state.reloads,0)
  assert.deepEqual(pressed,[])
})
test('抖音关注只点击一次，两页稳定回退不得确认',async t=>{
  let time=1000
  t.mock.method(Date,'now',()=>time+=500)
  for(const rollback of [false,true]){
    const {waits,pressed,state,run}=dy()
    state.relation='unfollowed'
    state.rollback=rollback
    if(rollback)await assert.rejects(run('follow'),/followReverted/)
    else assert.equal((await run('follow')).after,'followed')
    assert.equal(state.reloads,1)
    assert.deepEqual(waits,['follow'])
    assert.deepEqual(pressed,['follow'])
  }
})
test('双平台仅受管新目标页导航失败可按主页恢复，真实跨域仍停止',async()=>{
  for(const url of ['about:blank','chrome-error://chromewebdata/','https://example.org/']){
    const newPage=async()=>({...base,goto:async()=>{throw Error('network')},url:async()=>url,close:async()=>{}})
    const p1={...base,label:'p1',title:async()=>'',url:async()=>'https://www.xiaohongshu.com/explore',
      evaluate:async(fn:Function)=>fn.name==='xhsRestriction'?null:{readyState:'complete'}}
    const space={spaceId:'s',page:()=>p1,newPage,pages:async()=>[p1]}
    const code=url.startsWith('https')?'wrongSite':'profileLoadFailed'
    const cfg={op:'open_home',step:'open_home',from:'direct',direct:true,keyword:'test',target:'target',waitFile:[]}
    await assert.rejects(douyinMutual(space,cfg),new RegExp(code))
    const ctx={mutual:true,task:space,expectedAccount:'me',selfUserId:'me',human:{profiles:{browse:{}}},stopped:async()=>false}
    const r=await ACTIONS.mutual_user(p1,cfg,ctx)
    assert.equal(r.code,code)
  }
})
test('双平台主页连接、地址或资料读取中断按技术延后，无法确认安全时保留关闭引用',async()=>{
  for(const xhs of [false,true])for(const mode of ['connect','url','profile','draft','takeover','foreign']){
    const origin=xhs?'https://www.xiaohongshu.com':'https://www.douyin.com'
    const href=origin+(xhs?'/user/profile/':'/user/')+'target'
    let opened=false,restored=false,closes=0
    const p1={...base,label:'p1',title:async()=>'',url:async()=>origin,
      evaluate:async(fn:Function)=>fn.name==='xhsRestriction'?null:{readyState:'complete'}}
    const p2={...base,title:async()=>'',url:async()=>{
      if(!restored && mode==='url')throw Error('CDP request timed out')
      return mode==='connect'?'chrome-error://chromewebdata/':mode==='foreign'?'https://example.org':href
    },goto:async()=>{if(['connect','url','foreign'].includes(mode))throw Error('net::ERR_CONNECTION_TIMED_OUT')},
      close:async()=>{closes++;opened=false},
      evaluate:async(fn:Function)=>{
        if(fn.name==='xhsRestriction')return null
        if(['readDyMutualProfile','readMutualHome'].includes(fn.name))throw Error('Protocol error (Runtime.callFunctionOn): timed out')
        if(String(fn).includes('contenteditable=true'))return restored || mode!=='draft'
        return {readyState:'complete'}
      }}
    const task={spaceId:'s',page:()=>p1,newPage:async()=>{opened=true;return p2},
      pages:async()=>opened?[p1,mode==='takeover'?{...p2,openedBy:'unknown'}:p2]:[p1]}
    const ctx={mutual:true,task,expectedAccount:'me',selfUserId:'me',human:{profiles:{browse:{}}},stopped:async()=>false}
    const run=(step:string,extra={})=>{
      const cfg={op:step,step,from:'direct',direct:true,keyword:'test',target:'target',waitFile:[],...extra}
      return xhs?ACTIONS.mutual_user(p1,cfg,ctx):douyinMutual(task,cfg)
    }
    const out=await run('open_home')
    const keep=mode==='url'||mode==='draft'
    assert.equal(out.code,mode==='takeover'?'spaceUnavailable':mode==='foreign'?'wrongSite':'technicalTimeout',mode)
    assert.equal(closes,mode==='connect'||mode==='profile'?1:0,mode)
    if(keep){
      assert.deepEqual(out.retainedHome,{target:'target',label:'p2'})
      restored=true
      assert.ok((await run('leave_home',{label:'p2',interruptedOpening:true})).closed)
      assert.equal(closes,1)
    }
  }
})
test('小红书收起详情后卡片位置改变或丢回包只复核原列表，不重复发 Esc',async()=>{
  const id='123456789012345678901234',keyword='行业'
  let esc=0,account='me',search=true
  const ctx:Row={mutual:true,state:{opened:{id,keyword,top:1,author:'u1'}},task:{spaceId:'s'},expectedAccount:'me',
    mutualLogin:function login(){},stopped:async()=>false}
  const page={...base,label:'p1',keyboard:{press:async()=>{esc++}},waitForSelector:async()=>{},
    evaluate:async(fn:Function,arg:Row)=>{
      if(fn.name==='readResults')return arg.checkOnly?{ok:search}:{top:121}
      if(fn.name==='login')return {count:1,code:account==='me'?undefined:'accountMismatch'}
      return String(fn).includes('const bar =')?null:true
    }}
  const run=(confirmReturned=false)=>ACTIONS.close_note(page,{expectedNoteId:id,keyword,confirmReturned},ctx)
  assert.ok((await run()).rescanRequired)
  assert.equal(ctx.state.opened,undefined)
  assert.ok((await run(true)).closed)
  account='other'
  assert.equal((await run(true)).code,'accountMismatch')
  account='me';search=false
  assert.equal((await run(true)).ok,false)
  assert.equal(esc,1)
})
test('双平台主标签临时导航只读重查，持续失败冻结写入，跨站及接管不放行',async()=>{
  const {targetPageIssue}=await import(ego('step-clock'))
  const {checkTransportFailure}=await import(ego('platform-evidence'))
  assert.ok(checkTransportFailure(Error('Execution context was destroyed, most likely because of a navigation')))
  assert.ok(checkTransportFailure(Error('Protocol error (Runtime.callFunctionOn): Cannot find context with specified id')))
  assert.ok(checkTransportFailure(Error('Execution context is not available in detached frame')))
  assert.ok(!checkTransportFailure(Error('Protocol error (Runtime.callFunctionOn): target closed')))
  assert.ok(!checkTransportFailure(Error('siteChanged')))
  for(const kind of ['dy_mutual','xhs_mutual']){
    const origin=kind==='dy_mutual'?'https://www.douyin.com':'https://www.xiaohongshu.com'
    const page={...base,url:async()=>'about:blank'}
    for(const mode of ['about:blank','chrome-error://chromewebdata/','persistent','foreign','takeover']){
      let reads=0
      const space={spaceId:'s',pages:async()=>[page,{...base,label:'p1',openedBy:mode==='takeover'?'unknown':'agent',
        url:async()=>mode==='foreign'?'https://example.org/':mode==='persistent'?'about:blank':reads++?origin:mode}]}
      const code=await targetPageIssue(space,page,'about:blank',origin)
      assert.equal(code,mode==='takeover'?'spaceUnavailable':mode==='foreign'?'wrongSite':mode==='persistent'?'primaryNavigationPending':'targetPageMissing')
    }
    let checks=0
    const tools=new TaskTools({signal:new AbortController().signal,
      order:{account:{account:'me',profile:'p'},write:true,policy:{allowed:[],limits:{}},task:{kind,params:{}},attempts:[],deadline:Date.now()+60000},
      check:async()=>({status:'running',allowed:[],stats:{},pending:[],invitations:[]}),local:()=>{},
      report:async(e:Row)=>{assert.notEqual(e.type,'incident');return {}},
      tool:async(op:string,args:Row={})=>{
        if((args.step||op)==='check'){
          if(++checks===1)throw new ActionFailure('primaryNavigationPending')
          return {ok:true,self_user_id:'me'}
        }
        throw Error('不可重放其他动作')
      }} as unknown as Port)
    await tools.execute('check',{final:true})
    assert.equal(checks,2)
    assert.equal(tools.needsIdentityReview,false)
  }
})
test('抖音聊天前的主页读失败只重核一次，不计聊天故障，不重放输入',async()=>{
  for(const reason of ['Execution context was destroyed','Protocol error (Runtime.callFunctionOn): timed out']){
    for(const recover of [true,false]){
      const {page,run,pressed,state}=dy(),original=page.evaluate
      let attempts=0,chats=0
      state.open=true
      page.evaluate=async(fn:Function)=>{
        if(fn.name==='readDouyin' && (++attempts===1 || !recover))throw Error(reason)
        if(fn.name==='readDouyinChat')chats++
        return original(fn)
      }
      const result=await run('read_chat')
      assert.equal(attempts,2)
      assert.equal(chats,recover?1:0)
      assert.equal(recover?result.identityVerified:result.code,recover?true:'profileReadInterrupted')
      assert.deepEqual(pressed,[])
    }
  }
})
test('小红书主页消失与实际空间失效分开处理',async()=>{
  const page={...base,label:'p1'}
  for(const step of ['verify_follow','follow_home','open_chat','read_chat','close_chat','message']){
    for(const lost of [true,false]){
      const ctx={mutual:true,mutualWrite:true,task:{spaceId:'s',pages:async()=>lost?[]:[page]},
        expectedAccount:'me',selfUserId:'me',human:{profiles:{browse:{}}},stopped:async()=>false}
      const r=await ACTIONS.mutual_user(page,{step,target:'target',keyword:'test',label:'p2',track:'hello',chatLabel:'p3'},ctx)
      assert.equal(r.code,lost?'SPACE_UNAVAILABLE':'targetPageMissing',step)
    }
  }
})
test('小红书普通聊天页自行消失不丢主页或待办，不自动重开或重发',async()=>{
  for(const step of ['open_chat','read_chat','close_chat']){
    const page={...base,label:'p1',url:async()=>'https://www.xiaohongshu.com/'}
    const home={...base,url:async()=>'https://www.xiaohongshu.com/user/profile/target',title:async()=>'',
      evaluate:async(fn:Function)=>fn.name==='xhsRestriction'?null:fn.name==='readMutualHome'?{ok:true,relation:'followed'}:{readyState:'complete'}}
    const ctx={mutual:true,task:{spaceId:'s',pages:async()=>[page,home]},expectedAccount:'me',selfUserId:'me',
      human:{profiles:{browse:{}}},stopped:async()=>false}
    let opened=0,homes=0
    const tools=new TaskTools({signal:new AbortController().signal,
      order:{account:{account:'me',profile:'p'},write:true,policy:{allowed:['message'],limits:{}},task:{kind:'xhs_mutual',params:{}},attempts:[],deadline:Date.now()+60000},
      check:async()=>({status:'running',allowed:['message'],stats:{},pending:[],invitations:[{target:'target',operationId:'id'}]}),
      local:()=>{},report:async(e:Row)=>{assert.equal(e.type,'verified');return {}},
      tool:async(op:string,args:Row={})=>{
        if(args.step==='check')return {ok:true,self_user_id:'me'}
        if(args.step==='open_home'){homes++;return {ok:true,label:'p2',target:'target',relation:'followed'}}
        if(args.step==='open_chat'&&!args.chatLabel){opened++;return {ok:true,target:'target',opened:true,chatLabel:'p3',draft:'保留'}}
        assert.ok(['open_chat','close_chat','read_chat'].includes(args.step))
        const r=await ACTIONS.mutual_user(page,args,ctx)
        if(!r.ok)throw new ActionFailure(r.code)
        return r
      }} as unknown as Port)
    const run=(name:string)=>tools.execute(name,{target:'target'})
    await tools.execute('check',{})
    await run('resume_home')
    await run('open_chat')
    assert.ok((await run(step)).alreadyClosed)
    assert.equal((await run('read_chat')).skip,'chatNotOpen')
    await assert.rejects(tools.execute('message',{target:'target',text:'禁止发送'}),/草稿/)
    assert.equal(homes,1)
    assert.equal(opened,1)
  }
})
for(const url of ['about:blank','chrome-error://chromewebdata/'])test('小红书三人原会话导航中断只限制各自目标 '+url,async()=>{
  const site='https://www.xiaohongshu.com'
  const page={...base,label:'p1',url:async()=>site+'/'}
  const events:Row[]=[],pages:Row[]=[page],invitations=Array.from({length:4},(_,i)=>({target:'user'+i,operationId:crypto.randomUUID()}))
  const ctx={mutual:true,task:{spaceId:'s',pages:async()=>pages},expectedAccount:'me',selfUserId:'me',
    human:{profiles:{browse:{}}},stopped:async()=>false}
  let opens=0,inspects=0,restored=false,draft='',reads=0
  const tools=new TaskTools({signal:new AbortController().signal,
    order:{account:{account:'me',profile:'p'},write:true,policy:{allowed:['message'],limits:{}},task:{kind:'xhs_mutual',params:{}},attempts:[],deadline:Date.now()+60000},
    check:async()=>({status:'running',allowed:['message'],stats:{},pending:[],invitations}),
    local:()=>{},report:async(e:Row)=>{events.push(e);return {}},
    tool:async(op:string,args:Row={})=>{
      const {target,step}=args
      if(step==='check')return {ok:true,self_user_id:'me'}
      const chat=step==='open_chat'
      if(step==='open_home'||chat && !args.chatLabel){
        if(chat)opens++
        const label='p'+(pages.length+1)
        pages.push({...base,label,title:async()=>'',
          url:async()=>!chat?site+'/user/profile/'+target:(++reads,restored?site+'/chat/'+target:url),
          evaluate:async(fn:Function)=>{
            if(fn.name==='xhsRestriction')return null
            if(fn.name==='readMutualHome')return {ok:true,relation:'followed'}
            if(fn.name==='readMutualChat'){inspects++;return {matched:true,draft,messages:[]}}
            return {readyState:'complete'}
          }})
        return chat?{ok:true,target,opened:true,chatLabel:label}:{ok:true,target,label,relation:'followed'}
      }
      assert.ok(['open_chat','read_chat','close_chat'].includes(step))
      const r=await ACTIONS.mutual_user(page,args,ctx)
      if(!r.ok)throw new ActionFailure(r.code)
      return r
    }} as unknown as Port)
  await tools.execute('check',{})
  for(const [i,{target}] of invitations.entries()){
    await tools.execute('resume_home',{target})
    await tools.execute('open_chat',{target})
    if(i===3)break
    const r=await tools.execute('open_chat',{target})
    assert.equal(r.skip,'chatNavigationPending')
    await assert.rejects(tools.execute('message',{target,text:'不发送'}),/导航中断/)
  }
  assert.equal(inspects,0)
  assert.equal(opens,4)
  assert.ok(reads<=12)
  assert.ok(!events.some(e=>['diagnostic','incident','proof'].includes(e.type)))
  restored=true
  draft='旧草稿'
  assert.equal((await tools.execute('read_chat',{target:'user0'})).draft,draft)
  await assert.rejects(tools.execute('message',{target:'user0',text:'不发送'}),/导航中断/)
  draft=''
  for(const {target} of invitations)assert.ok((await tools.execute('read_chat',{target})).matched)
  assert.equal(opens,4)
  assert.equal(inspects,5)
})
for(const slots of [4,2])test('抖音旧聊天快照变化后须重新取证，七人复核不覆盖未决或关闭草稿 '+slots,async()=>{
  const pending=Array.from({length:7},(_,i)=>({target:'target'+i,operationId:crypto.randomUUID(),status:'unknown',action:'message',text:'原消息'}))
  const pages=new Map<string,Row>(),closed:string[]=[],messages=new Map<string,Row[]>(),events:Row[]=[]
  let serial=1,draft='',timeout=slots===2
  const reserved=slots===2?[{...base,label:'p9'},{...base,label:'p10'}]:[]
  const space={spaceId:'s',page:()=>({}),pages:async()=>[{...base,label:'p1'},...reserved,...pages.values()]}
  const tools=new TaskTools({signal:new AbortController().signal,
    order:{account:{account:'me',profile:'p'},write:true,policy:{allowed:[],limits:{}},task:{kind:'dy_mutual',params:{}},attempts:[],deadline:Date.now()+60000},
    check:async()=>({status:'running',allowed:[],stats:{},pending,invitations:[]}),local:()=>{},
    report:async(e:Row)=>{events.push(e);return {}},tool:async(op:string,args:Row={})=>{
      const target=args.target
      if(op==='check')return {ok:true,self_user_id:'me'}
      if(op==='open_home'){
        if(pages.size>=slots)throw new ActionFailure('followProbeCapacity','满页',true)
        const label='p'+(++serial)
        pages.set(target,{...base,label,url:async()=>'https://www.douyin.com/user/'+target,
          close:async()=>{closed.push(target);pages.delete(target)},
          evaluate:async(fn:Function)=>{
            if(fn.name==='readDyMutualProfile')return {ok:true,nickname:target}
            if(fn.name==='readDouyinChat')return {ok:true,nickname:target,linked:true,messages:messages.get(target)||[],
              editor:{text:target===draft?'未发送草稿':''}}
            if(fn.name==='readDouyin')return {self_user_id:'me'}
            return true
          }})
        return {ok:true,target,label,relation:'followed'}
      }
      if(op==='open_chat')return {ok:true,target,opened:true}
      if(op==='read_chat')return {ok:true,target,identityVerified:true,messages:messages.get(target)||[]}
      assert.equal(op,'leave_home')
      assert.ok(args.reviewOnly && events.some(e=>e.message?.includes(args.reviewSnapshot)))
      if(timeout){timeout=false;throw new ActionFailure('technicalTimeout')}
      return douyinMutual(space,{...args,op,waitFile:[]})
    }} as unknown as Port)
  await tools.execute('check',{})
  const review=(n:number)=>tools.execute('review_message',{operationId:pending[n].operationId})
  for(let i=0;i<4;i++){
    assert.equal((await review(i)).result,'unknown')
    messages.set(pending[i].target,[i===1?{text:'原消息',fromMe:true,id:'1234567'}:{text:'新到消息',id:'1'}])
  }
  draft=pending[slots===4?0:3].target
  // 关前新增消息即使与本方原文完全相符也只更新快照，不能借回收自动结算。
  for(let i=4;i<7;i++)assert.equal((await review(i)).result,'unknown')
  assert.ok(pages.has(draft))
  assert.ok(closed.length>=3)
  assert.ok(closed.includes(pending[1].target))
  assert.equal(pending.length,7)
  assert.ok(events.filter(e=>e.message?.includes(pending[1].operationId) && e.message.includes('会话快照')).length>=2)
  assert.equal(events.filter(e=>e.type==='proof').length,0)
})
for(const slots of [4,2])for(const mode of ['settled','ambiguous','temporary','closed','no_entry','chatNotStable','interrupted','identityLoading','drawerGone'])test('抖音七人只读复核快照与验收分离 '+mode+' 可用页数 '+slots,async()=>{
  const records=Array.from({length:7},(_,i)=>({target:'target'+i,operationId:crypto.randomUUID(),status:'unknown',action:'message',text:'本方原文'}))
  const pending=[...records],pages=new Map<string,Row>(),proofs=new Set<string>()
  let serial=1,reads=0,timeout=slots===2 && !['identityLoading','interrupted','no_entry','chatNotStable'].includes(mode)
  const opened=new Set<string>(),seen=new Set<string>()
  const reserved=slots===2?[{...base,label:'p9'},{...base,label:'p10'}]:[]
  const space={spaceId:'s',page:()=>({}),pages:async()=>[{...base,label:'p1'},...reserved,...pages.values()]}
  const tools=new TaskTools({signal:new AbortController().signal,
    order:{account:{account:'me',profile:'p'},write:true,policy:{allowed:[],limits:{}},task:{kind:'dy_mutual',params:{}},attempts:[],deadline:Date.now()+60000},
    check:async()=>({status:'running',allowed:[],stats:{},pending,invitations:[]}),local:()=>{},
    report:async(e:Row)=>{
      if(e.type!=='proof')return {}
      const id=e.proof.operationId
      assert.ok(!proofs.has(id))
      proofs.add(id)
      pending.splice(pending.findIndex(p=>p.operationId===id),1)
      return {accepted:'confirmed'}
    },tool:async(op:string,args:Row={})=>{
      const target=args.target
      if(op==='check')return {ok:true,self_user_id:'me'}
      if(op==='open_home'){
        if(pages.size>=slots)throw new ActionFailure('followProbeCapacity','满页',true)
        const label='p'+(++serial)
        const msg={id:mode==='temporary'?'temp':'123',fromMe:true,text:'本方原文'}
        let first=true
        const messages=mode==='ambiguous'?[msg,{...msg,id:'234'}]:[msg]
        pages.set(target,{...base,label,messages,url:async()=>'https://www.douyin.com/user/'+target,
          close:async()=>pages.delete(target),evaluate:async(fn:Function)=>{
            if(fn.name==='readDyMutualProfile')return {ok:true,nickname:target}
            if(fn.name==='readDouyinChat' && mode==='identityLoading' && first){first=false;return {code:'chatIdentityUnknown'}}
            if(fn.name==='readDouyinChat')return mode==='drawerGone'||mode==='closed'||mode==='no_entry' && Number(target.slice(6))<4?{code:'chatUnavailable'}:{ok:true,nickname:target,linked:true,messages,editor:{text:''}}
            if(fn.name==='readDouyin')return {self_user_id:'me'}
            return true
          }})
        return {ok:true,target,label,relation:'followed'}
      }
      const early=Number(target.slice(6))<4
      if(op==='open_chat'){
        assert.ok(!opened.has(target));opened.add(target)
        if(early && ['no_entry','chatNotStable'].includes(mode))return {ok:true,target,skip:mode}
        return {ok:true,target,opened:true}
      }
      if(op==='read_chat'){
        reads++
        if(mode==='drawerGone'){if(seen.has(target))return {ok:true,target,skip:'chatNotOpen'};seen.add(target)}
        if(early && mode==='interrupted' && !seen.has(target)){seen.add(target);throw new ActionFailure('technicalTimeout')}
        return mode==='closed'||mode==='no_entry' && early?{ok:true,target,skip:'chatNotOpen'}:{ok:true,target,identityVerified:true,messages:pages.get(target)!.messages}
      }
      assert.equal(op,'leave_home')
      if(timeout){timeout=false;throw new ActionFailure('technicalTimeout')}
      return douyinMutual(space,{...args,op,waitFile:[]})
    }} as unknown as Port)
  await tools.execute('check',{})
  for(const {operationId,target} of records){
    const review=tools.execute('review_message',{operationId})
    if(mode==='interrupted' && Number(target.slice(6))<4)await assert.rejects(review,/technicalTimeout/)
    else assert.equal((await review).result,['settled','identityLoading','drawerGone'].includes(mode) ||
      ['no_entry','chatNotStable','interrupted'].includes(mode) && Number(target.slice(6))>=4?'confirmed':'unknown')
    if(mode==='settled')pages.get(target)!.messages.push({id:'234',text:'收到'})
  }
  assert.equal(opened.size,7)
  assert.equal(proofs.size,['settled','identityLoading','drawerGone'].includes(mode)?7:['no_entry','chatNotStable','interrupted'].includes(mode)?3:0)
  assert.equal(pending.length,7-proofs.size)
  assert.equal(timeout,false)
  assert.ok(pages.size<=slots)
  if(mode==='settled')assert.ok(reads>7)
})
for(const mode of ['editorUnavailable','chatIdentityUnknown','missing','readonly','draft','urlTimeout','closeTimeout','lostReply','identityLoading','homeUrl','homeClose'])test('小红书复核聊天标签只读重用与回收 '+mode,async()=>{
  const records=Array.from({length:7},(_,i)=>({target:'target'+i,operationId:crypto.randomUUID(),status:'unknown',action:'message',text:'本方原文'}))
  const pending=[...records],pages=new Map<string,Row>(),proofs=new Set<string>()
  let serial=1,opens=0,ready=false,closes=0,timeout=mode==='missing'
  const ctx={mutual:true,task:{spaceId:'s',pages:async()=>[...pages.values()]},expectedAccount:'me',selfUserId:'me',
    human:{profiles:{browse:{}}},stopped:async()=>false}
  const interrupted=new Set<string>()
  const first=(label:string)=>!interrupted.has(label) && interrupted.add(label)
  const make=(label:string,target:string,chat=false)=>({...base,label,title:async()=>'',
    url:async()=>{
      if((chat && mode==='urlTimeout' || !chat && mode==='homeUrl' && !pages.has('p'+(Number(label.slice(1))+1))) && first(label))throw Error('CDP request timed out')
      return 'https://www.xiaohongshu.com/'+(chat?'chat/':'user/profile/')+target
    },
    close:async()=>{
      if((chat && mode==='closeTimeout' || !chat && mode==='homeClose') && first(label))throw Error('Protocol error (Target.closeTarget): timed out')
      assert.ok(pages.delete(label));closes++
      if(chat && mode==='lostReply')throw Error('CDP request timed out')
    },
    evaluate:async(fn:Function)=>{
      if(fn.name==='xhsRestriction')return null
      if(fn.name==='readMutualHome')return {ok:true,relation:'followed'}
      if(fn.name==='readMutualChat')return {matched:!(mode==='identityLoading' && first(label)),readOnly:true,messages:[]}
      if(String(fn).includes('contenteditable=true'))return !(mode==='draft' && target==='target0' && String(fn).includes('data-attachment'))
      return {readyState:'complete'}
    }})
  const p1=make('p1','me')
  pages.set('p1',p1)
  const tools=new TaskTools({signal:new AbortController().signal,
    order:{account:{account:'me',profile:'p'},write:true,policy:{allowed:[],limits:{}},task:{kind:'xhs_mutual',params:{}},attempts:[],deadline:Date.now()+60000},
    check:async()=>({status:'running',allowed:[],stats:{},pending,invitations:[]}),local:()=>{},
    report:async(e:Row)=>{
      if(e.type!=='proof')return {}
      const id=e.proof.operationId
      assert.ok(!proofs.has(id))
      proofs.add(id)
      pending.splice(pending.findIndex(p=>p.operationId===id),1)
      return {accepted:'confirmed'}
    },tool:async(op:string,args:Row={})=>{
      const {target,step}=args
      if(step==='check')return {ok:true,self_user_id:'me'}
      if(step==='open_home'){
        const label='p'+(++serial)
        pages.set(label,make(label,target))
        return {ok:true,target,label,relation:'followed'}
      }
      if(step==='open_chat'){
        opens++
        const chatLabel='p'+(++serial)
        pages.set(chatLabel,make(chatLabel,target,true))
        if(!ready)return {ok:true,target,skip:mode,chatLabel}
        return {ok:true,target,opened:true,chatLabel}
      }
      if(step==='read_chat'){
        assert.ok(pages.has(args.chatLabel))
        if(!ready)return {ok:true,target,skip:'chatIdentityUnknown',chatLabel:args.chatLabel}
        if(mode==='missing')pages.delete(args.chatLabel)
        return {ok:true,target,chatLabel:args.chatLabel,matched:true,readOnly:true,messages:[{mine:true,bubble:true,text:'本方原文',id:'me.'+target+'.abc'}]}
      }
      assert.ok(['close_chat','leave_home'].includes(step))
      if(timeout){timeout=false;throw new ActionFailure('technicalTimeout')}
      const r=await ACTIONS.mutual_user(p1,args,ctx)
      if(!r.ok)throw new ActionFailure(r.code)
      return r
    }} as unknown as Port)
  await tools.execute('check',{})
  if(['editorUnavailable','chatIdentityUnknown'].includes(mode)){
    for(let i=0;i<4;i++)assert.equal((await tools.execute('review_message',{operationId:records[0].operationId})).result,'unknown')
    assert.equal(opens,1)
    assert.equal(serial,3)
    assert.equal(proofs.size,0)
    await assert.rejects(tools.execute('message',{target:records[0].target,text:'禁止重发'}))
    assert.equal((await tools.execute('close_chat',{target:records[0].target})).skip,'chatReadOnly')
  }
  ready=true
  for(const {operationId} of records)assert.equal((await tools.execute('review_message',{operationId})).result,'confirmed')
  assert.equal(opens,7)
  assert.equal(pending.length,0)
  assert.equal(proofs.size,7)
  const delayed=['urlTimeout','closeTimeout','lostReply','identityLoading'].includes(mode)
  if(mode==='homeUrl'||mode==='homeClose'){
    assert.equal(closes,11)
    assert.equal(pages.size,4)
  }else if(delayed){
    // 最后一张旧页刚遇到首次异常，下一次切换才会复查。
    assert.equal(closes,mode==='lostReply'?11:10)
    assert.equal(pages.size,mode==='lostReply'?4:5)
    for(const p of pages.values())assert.ok(p.label==='p1'||Number(p.label.slice(1))>=12)
  }else{
    assert.equal(closes,mode==='missing'?6:mode==='draft'?10:12)
    assert.equal(pages.size,mode==='missing'?2:mode==='draft'?5:3)
  }
})
test('抖音等待末尾才出现正确会话，未满一秒不记过时的编辑器或身份故障',async t=>{
  let now=10000
  t.mock.method(Date,'now',()=>now)
  t.mock.method(clock,'sleep',async(ms:number)=>{now+=ms})
  for(const mode of ['wrongName','editor','stable','mismatch']){
    const {page,run,pressed}=dy(),initial=now,original=page.evaluate
    page.evaluate=async(fn:Function)=>{
      if(fn.name!=='readDouyinChat')return original(fn)
      const ready=mode==='stable'||now-initial>=2500
      return {ok:true,nickname:mode==='mismatch'||mode==='wrongName'&&!ready?'other':'target',
        editor:mode==='editor'&&!ready?null:{text:''},messages:[]}
    }
    const r=await run('open_chat')
    if(mode==='stable')assert.ok(r.opened)
    else if(mode==='mismatch')assert.equal(r.skip,'targetMismatch')
    else assert.ok(r.skip==='chatNotStable' && r.reviewOnly && !r.opened && !r.sent)
    assert.equal(pressed.length,0)
  }
})
test('小红书等待超时按最新会话检查判断编辑器，已匹配仍须再查且只点一次',async()=>{
  for(const mode of ['late','missing','unmatched','changed']){
    let presses=0,reads=0
    const newPage=(label:string)=>({...base,label,title:async()=>'',url:async()=>'https://www.xiaohongshu.com/explore',
      waitForSelector:async()=>{throw Error('timeout')},press:()=>presses++,
      evaluate:async(fn:Function)=>{
        if(fn.name==='xhsRestriction')return null
        if(fn.name==='readMutualHome')return {ok:true,relation:'followed',loc:{value:'chat'}}
        if(fn.name==='readMutualChat'){
          reads++
          return {matched:mode!=='unmatched' && (mode!=='changed'||reads===1),editorVisible:mode!=='missing'}
        }
        return {readyState:'complete'}
      }})
    const chat=newPage('p3'),home={...newPage('p2'),waitForEvent:async()=>chat}
    const ctx={mutual:true,task:{spaceId:'s',pages:async()=>[home,chat]},expectedAccount:'me',selfUserId:'me',
      human:{profiles:{browse:{}}},stopped:async()=>false}
    const r=await ACTIONS.mutual_user(home,{step:'open_chat',keyword:'test',target:'target',label:'p2'},ctx)
    assert.equal(presses,1)
    assert.equal(r.chatLabel,'p3')
    if(mode==='late')assert.ok(r.opened && reads===2)
    else assert.equal(r.skip,mode==='missing'?'editorUnavailable':'chatIdentityUnknown')
  }
})
test('小红书互关打开、读取、发送的唯一动作等待，限制提示在发送前强停',async()=>{
  for(const block of [false,true]){
    const waits:string[]=[]
    let sent=false,focused=false,draft='',risk:string|undefined
    const make=(label:string)=>({...base,label,url:async()=>'https://www.xiaohongshu.com/explore',title:async()=>'',
      waitForSelector:async()=>{},press:(p:Row)=>{if(p.value==='editor')focused=true},
      keyboard:{type:async(t:string)=>{draft=t},press:async()=>{sent=true;draft=''}},
      evaluate:async(fn:Function,arg:Row)=>{
        if(fn.name==='xhsRestriction')return label==='p2'?risk:null
        if(fn.name==='mutualLogin')return {count:1}
        if(fn.name==='readMutualHome')return {ok:true,relation:'followed',loc:{value:'chat'}}
        if(fn.name==='readMutualChat')return {matched:true,loc:{value:'editor'},focused,draft,exact:draft===arg.track,confirmed:sent,messageId:'51'}
        return {readyState:'complete'}
      }})
    const chat=make('p3'),home={...make('p2'),waitForEvent:async()=>chat}
    const ctx={mutual:true,mutualWrite:true,task:{spaceId:'s',pages:async()=>[home,chat]},expectedAccount:'me',selfUserId:'me',
      human:{profiles:{browse:{}},dwellMs:{afterSend:[3000,10000]}},stopped:async()=>false,
      pace:async(key:string)=>{waits.push(key);if(block && key==='message_send')risk='restrictedUnknown'}}
    const run=(step:string)=>ACTIONS.mutual_user(home,{step,keyword:'test',target:'target',label:'p2',track:'hello',
      chatLabel:step==='open_chat'?undefined:'p3'},ctx)
    assert.equal((await run('open_chat')).opened,true)
    assert.equal((await run('read_chat')).matched,true)
    const result=await run('message')
    assert.equal(sent,!block)
    if(block){assert.equal(result.code,'restrictedUnknown');assert.equal(result.beforeSubmit,true)}
    else assert.equal(result.sent,true)
    assert.deepEqual(waits,['message_open','message_focus','message_input','message_send'])
  }
})
test('小红书已就绪的用户标签不补点，未选中只等待一次，不等无关笔记卡片',async()=>{
  for(const active of [true,false]){
    const waits:string[]=[]
    const page={url:async()=>'https://www.xiaohongshu.com/explore',keyboard:{press:async()=>{},type:async()=>{}},
      waitForURL:async()=>{},waitForFunction:async()=>{},evaluate:async(fn:Function)=>
        fn.name==='readSearchControl'?{kind:'input',value:'box',nth:0,focused:true,matches:true}:active}
    const ctx={mutual:true,comments:false,pace:async(key:string)=>waits.push(key),previewClick:async()=>({ok:true})}
    const result=await ACTIONS.search(page,{keyword:'test',tab:'user'},ctx)
    assert.ok(result.ok)
    assert.deepEqual(waits,['search_focus','search_input','search_submit',...(active?[]:['search_tab'])])
  }
})

test('小红书限制按明确主语归属，文章讨论不自动判罚',()=>{
  const href='https://www.xiaohongshu.com/user/profile/target'
  const risk=(toast:string)=>classifyRisk({href,toast})
  assert.equal(classifyRisk({href,bodyText:'账号封禁说明'}),null)
  for(const bodyText of ['教程：如何开启安全验证','系统繁忙，稍后再试是怎么回事','如何拖动滑块'])assert.equal(classifyRisk({href,bodyText}),null)
  assert.equal(risk('账号封禁说明\n因违反社区公约，目前账号处于封禁状态，请使用小红书APP申诉'),'restrictedUnknown')
  assert.equal(risk('您的账号已被处罚，无法关注'),'restrictedSelf')
  assert.equal(risk('该用户已被封禁'),'restrictedTarget')
  assert.equal(risk('因违反社区规定，该用户已被禁言'),'restrictedTarget')
  assert.equal(risk('因违规，对方账号已被封禁'),'restrictedTarget')
  assert.equal(risk('因违规，对方账号已被封禁\n您的账号已被禁言'),'restrictedUnknown')
  assert.equal(classifyRisk({href,toast:'用户主页加载失败，请稍后再试'}),'network')
  assert.equal(classifyRisk({href,toast:'笔记已删除，请稍后再试'}),'noteUnavailable')
  assert.equal(classifyRisk({href,toast:'笔记已删除，操作频繁，请稍后再试'}),'rate')
  assert.equal(risk('如何了解平台的账号封禁机制'),null)
})
test('DSH 请求单次归属，时间分片不重复计入调度，旧插件缺事件不推算',()=>{
  let listener:(e:Row)=>void=()=>{}
  const take=streamClock({on:(key:string,fn:typeof listener)=>{assert.equal(key,'agent/assistant-stream');listener=fn}})
  const session={},agent={session}
  listener({agent,frame:{type:'start',attemptId:'a'}})
  listener({agent,frame:{type:'end',attemptId:'a',outcome:{kind:'committed',eventType:'assistant/message'}}})
  assert.ok(take(session)?.end)
  assert.equal(take(session),undefined)
  const clock=new ToolTimes('message',115,{entered:110,model:{start:1,end:101}})
  const id=crypto.randomUUID(),attempt=crypto.randomUUID(),call=crypto.randomUUID()
  for(const part of [0,1])assert.equal(clock.browser({id,attempt,call,part,start:130,end:300,status:'ok',op:'message',steps:[]}).parent,clock.call)
  const row=timingBatch.parse(clock.finish(id,attempt,330,'ok',crypto.randomUUID()))
  assert.equal(row.steps.filter(s=>s.reason==='dispatch').reduce((n,s)=>n+s.end-s.start,0),59)
  assert.equal(row.steps[0].end-row.steps[0].start,100)
  const old=new ToolTimes('wait',10)
  old.wait(20,120,100)
  assert.deepEqual(old.finish(id,attempt,150,'ok').steps.map(s=>s.reason),['dispatch','technicalWait','dispatch'])
})
