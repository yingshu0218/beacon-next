import {test} from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {ToolTimes} from '../apps/client/tool-times.ts'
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
    url===ego('step-clock')?'export const sleep=async()=>{};export const motionDelay=sleep,interval=sleep,setPhase=()=>{};export const feedback=fn=>fn()':null
  return source?{format:'module',shortCircuit:true,source}:next(url,ctx)
}})
const {douyinMutual}=await import(ego('dy-mutual'))
const {ACTIONS,classifyRisk}=await import(ego('xhs-actions'))
hooks.deregister()
const base={openedBy:'agent',spaceId:'s',label:'p2'}
type Row=Record<string,any>
function dy(){
  const waits:string[]=[],pressed:string[]=[]
  const state={relation:'followed',open:false,focused:false,text:'',sent:false,rollback:false,reloads:0}
  const page={...base,url:async()=>'https://www.douyin.com/user/target',
    reload:async()=>{state.reloads++;if(state.rollback)state.relation='unfollowed'},
    press:(point:string)=>{
      pressed.push(point)
      if(point==='open')state.open=true
      if(point==='editor')state.focused=true
      if(point==='send')state.sent=true
      if(point==='follow')state.relation='followed'
    },
    keyboard:{insertText:async(text:string)=>{state.text=text}},
    evaluate:async(fn:Function)=>{
      if(fn.name==='readDouyin')return {self_user_id:'self'}
      if(fn.name==='readDyMutualProfile')return {ok:true,nickname:'target',relation:state.relation,hit:true,followPoint:'follow',messagePoint:'open'}
      if(fn.name==='readDouyinChat')return state.open?{ok:true,nickname:'target',hit:true,editorPoint:'editor',sendPoint:'send',
        editor:{text:state.text,focused:state.focused},messages:state.sent?[{fromMe:true,text:state.text,id:'51'}]:[]}:{code:'chatUnavailable'}
      throw Error(fn.name)
    }}
  const space={page:()=>page,spaceId:'s',pages:async()=>[page]}
  const run=(op:string)=>douyinMutual(space,{op,target:'target',label:'p2',track:'hello',prepared:true,accountId:'self',waitFile:waits})
  return {waits,pressed,state,run}
}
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
test('抖音关注只点击一次，刷新后稳定回退不得确认',async t=>{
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
  assert.equal(risk('账号封禁说明\n因违反社区公约，目前账号处于封禁状态，请使用小红书APP申诉'),'restrictedUnknown')
  assert.equal(risk('您的账号已被处罚，无法关注'),'restrictedSelf')
  assert.equal(risk('该用户已被封禁'),'restrictedTarget')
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
