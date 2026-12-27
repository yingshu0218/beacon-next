import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {test} from 'node:test'

// 只替换物理输入，仍运行生产代码的 beforePress、页面选择与回执核实。
const ego=(file:string)=>new URL('../components/ego/'+file+'.js',import.meta.url).href
const hooks=registerHooks({load(url,ctx,next){
  if(url!==ego('human')) return next(url,ctx)
  return {format:'module',shortCircuit:true,source:`
    export const humanDelay=async()=>0, humanMove=async()=>({ok:true})
    export async function humanClick(page,point,options) {
      const ok=await options.beforePress(point)
      if(ok) page.press?.(point)
      return {ok}
    }
    export const humanClickLocator=humanClick`}
}})
const {douyinComments}=await import(ego('dy-comments'))
const {ACTIONS}=await import(ego('xhs-actions'))
hooks.deregister()

const base={spaceId:'s',openedBy:'agent',waitForFunction:async()=>{},waitForSelector:async()=>{},waitForURL:async()=>{}}
const cfg={reviewIdentity:true,identity:'self',accountId:'self',selfUserId:'self',stopFile:'',deadline:Date.now()+120000,
  expectedNoteId:'work',expectedAuthor:'owner',expectedText:'需求',nickname:'用户',expectedUserId:'buyer',comment_id:'123'}
type Row=Record<string,any>

test('抖音已打开会话，提交前核验一次，释放不再访问本人主页',async()=>{
  let draft='',sent=false,closed=false
  const checks:string[]=[]
  const page={...base,label:'p2',evaluate:async(fn:Function,args:Row)=>{
    assert.equal(args.cfg.reuseIdentity,true)
    return {note_id:'work',author_id:'owner',point:{}}
  }}
  const home={...base,label:'p3',keyboard:{insertText:async(t:string)=>{draft=t}},
    press:(p:Row)=>{if(p.send){sent=true;draft=''}},close:async()=>{closed=true},
    evaluate:async(fn:Function,args:Row)=>{
      if(fn.name==='readDouyin'){checks.push(args.view);assert.equal(args.cfg.reuseIdentity,false);return {self_user_id:'self'}}
      if(fn.name==='readDouyinProfile')return {ok:true,nickname:'用户'}
      if(fn.name==='readDouyinChat')return {ok:true,nickname:'用户',hit:true,sendPoint:{send:true},editorPoint:{},
        messages:sent?[{id:'567',fromMe:true,text:'你好'}]:[],editor:{text:draft,focused:true,placeholder:'发送消息'}}
      return true
    }}
  const space={spaceId:'s',pages:async()=>[page,home],page:()=>({label:'p1'}),newPage:()=>assert.fail('重复打开本人页')}
  const run=(op:string,view?:string)=>douyinComments(space,{...cfg,op,view,homeLabel:'p3',detailLabel:'p2',
    profileProof:{avatar:'img'},armed:true,text:'你好'})
  assert.ok((await run('inspect_comment_user','review')).matched)
  assert.deepEqual(checks,[])
  assert.equal((await run('dm_comment_user')).message_id,'567')
  draft='未提交'
  assert.equal((await run('inspect_comment_user','release')).skip,'reviewRequired')
  assert.equal(closed,false)
  draft=''
  assert.ok((await run('inspect_comment_user','release')).closed)
  assert.deepEqual(checks,['identity'])
})

test('已有页面复核不新开页，临时核验页异常回收，风险保留，页面额度与会话异常分开',async()=>{
  const check={...cfg,op:'check',recheck:true}
  let closed=0,created=0,problem=''
  const main={...base,label:'p1',evaluate:async()=>problem?{code:'identityUncertain'}:{self_user_id:'self'}}
  const temp={...base,label:'p2',goto:async()=>{throw Error(problem)},evaluate:async()=>true,close:async()=>{closed++}}
  const space={spaceId:'s',page:()=>main,pages:async()=>[main],newPage:async()=>{created++;return temp}}
  assert.equal((await douyinComments(space,check)).reusedPage,'p1')
  assert.equal(created,0)
  problem='Navigation timed out'
  await assert.rejects(douyinComments(space,check),{message:'pageOpenFailed',detail:'identityOpen · timeout · pages=1'})
  assert.equal(closed,1)
  problem='loginOrVerification'
  await assert.rejects(douyinComments(space,check),/loginOrVerification/)
  assert.equal(closed,1)
  space.pages=async()=>Array(5).fill(main)
  await assert.rejects(douyinComments(space,check),/pageLimit/)
  assert.equal(created,2)
})

test('小红书关注和发送各一次，检查、准备、回读和关闭不重复核验，等待后出现草稿不关页',async()=>{
  const events:string[]=[]
  let followed=false,draft='',sent=false
  const page={...base,label:'p1',evaluate:async()=>({note_id:'work',target:{user_id:'buyer',nickname:'用户',comment_text:'需求'}})}
  const makePage=(label:string,path:string)=>({...base,label,url:async()=>'https://www.xiaohongshu.com'+path,title:async()=>'',
    close:async()=>{events.push('close:'+label)},
    press:(p:Row)=>{if(p.value==='follow'){followed=true;events.push('followed')}},
    keyboard:{type:async(t:string)=>{draft=t},press:async(key:string)=>{events.push(key);sent=true;draft=''}},
    evaluate:async(fn:Function,arg:Row)=>{
      if(fn.name==='mutualLogin'){events.push('login:'+label);return {ok:true}}
      if(fn.name==='readMutualHome')return {ok:true,entrance:true,relation:followed?'followed':'unfollowed',loc:{value:arg.action}}
      if(fn.name==='readMutualChat')return {loc:{value:'editor'},peer:'用户',matched:true,focused:true,draft,
        exact:draft==='你好',confirmed:sent,messageId:'567'}
      return typeof arg==='boolean'?{readyState:'complete'}:true
    }})
  const home=makePage('p2','/user/profile/buyer'),chat=makePage('p3','/chat?openUid=buyer')
  const ctx={task:{spaceId:'s',pages:async()=>[page,home,chat]},expectedAccount:'self',selfUserId:'self',
    state:{opened:{author:'owner'},commentSessions:{'work:123:buyer':{home:'p2',chat:'p3'}}},
    human:{dwellMs:{beforeSend:[0,0],afterSend:[0,0]}},reviewIdentity:true,stopped:async()=>false,
    pace:async(step:string)=>{events.push(step);if(step==='message_close')draft='保留'}}
  const run=(mode:string)=>ACTIONS.dm_comment_user(page,{...cfg,mode,armed:true,text:'你好'},ctx)
  assert.equal((await run('inspect')).policy,'follow')
  assert.equal((await run('follow')).after,'followed')
  assert.ok((await run('prepare')).opened)
  assert.ok((await run('review')).opened)
  assert.equal((await run('send')).message_id,'567')
  assert.equal((await run('release')).skip,'reviewRequired')
  assert.deepEqual(events,['follow','login:p2','followed','message_focus','message_input','message_send','login:p3','Enter','message_close'])
})
