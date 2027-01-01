import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {runInNewContext} from 'node:vm'
import {readFileSync} from 'node:fs'
import {mutualBudget,renderScreeningScript} from '../packages/runtime/ego.ts'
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

test('双平台评论私信通用滚动完整等待，300 秒 EGO 间隔不占技术时间且不延长授权',async()=>{
  const source=readFileSync('components/ego/basic-flow.js','utf8').replaceAll('await import(','await load(')
  const AsyncFunction=Object.getPrototypeOf(async()=>{}).constructor
  for(const origin of ['https://www.douyin.com','https://www.xiaohongshu.com']) {
    const events:string[]=[]
    const data={spaceName:'unit',spaceId:'s',origins:[origin],op:'scroll_view',x:30,y:100,
      direction:'down',label:'p2',reviewIdentity:true,waitFile:'wait'}
    const run=new AsyncFunction('listTaskSpaces','taskSpace','console','load',renderScreeningScript(source,'',data,'components/ego',''))
    const page={...base,label:'p2',evaluate:async(_:Function,args:Row)=>args?{top:events.length}:
      {origin,path:'/test',width:900,height:720}}
    let result:Row={}
    await run(async()=>[{name:'unit',id:'s',ownership:'agent'}],async()=>({spaceId:'s',pages:async()=>[page]}),
      {log:(s:string)=>{result=JSON.parse(s)}},async()=>({
        humanMove:async()=>{},scroll:async()=>events.push('wheel'),
        humanDelay:async(_:unknown,opts:Row)=>{assert.ok(opts.noWait);return 300000},
        mutualWait:(file:string)=>async(ms:number)=>events.push(file+ms),
      }))
    assert.deepEqual(events,['wheel','wait300000'])
    assert.equal(result.before.top,0)
    assert.equal(result.after.top,1)
    assert.equal(mutualBudget(300000,String(result.waitMs),300100,660000),299900)
    assert.equal(mutualBudget(300000,String(result.waitMs),300100,300100),0)
  }
})

test('抖音评论私信按真实草稿、可见风险和作品归属关页，忽略隐藏 iframe 和零宽空白',async()=>{
  let closed=0, draft='\u200b', captcha=false
  const location=new URL('https://www.douyin.com/video/123')
  const box=(width:number)=>({width,height:20,left:0,top:0,right:width,bottom:20})
  const document={body:{innerText:''},title:'作品',querySelector:()=>null,querySelectorAll:(s:string)=>
    s.includes('captcha')?[{getBoundingClientRect:()=>box(captcha?100:0)}]:
    s.startsWith('[data-e2e="comment-input"]')?[{innerText:draft,getBoundingClientRect:()=>box(50)}]:[]}
  const page={...base,label:'p2',close:async()=>{closed++},
    evaluate:(fn:Function,arg:Row)=>runInNewContext('('+fn+')(arg)',{arg,location,document,URL,
      getComputedStyle:()=>({visibility:'visible',opacity:'1'}),innerHeight:720,innerWidth:1280})}
  const space={spaceId:'s',page:()=>({label:'p1'}),pages:async()=>[page]}
  const run=()=>douyinComments(space,{...cfg,op:'close_note',expectedNoteId:'123',detailLabel:'p2'})
  draft='保留'
  await assert.rejects(run(),/existingDraft/)
  draft='\u200b'
  captcha=true
  await assert.rejects(run(),/loginOrVerification/)
  captcha=false
  location.pathname='/video/456'
  await assert.rejects(run(),/wrongWork/)
  location.pathname='/video/123'
  assert.ok((await run()).ok)
  assert.equal(closed,1)
})

test('抖音评论私信有暂时没有更多提示仍按请求滚动一次并回读，不推断调查完成',async()=>{
  let top=0, wheels=0
  const page={...base,label:'p2',mouse:{move:async()=>{},wheel:async(_:number,d:number)=>{top+=d;wheels++}},
    evaluate:async()=>({point:{x:40,y:50},end:true,commentHint:'暂时没有更多评论',
      position:{top},comments:[{comment_id:top?'new':'old'}]})}
  const space={spaceId:'s',page:()=>({label:'p1'}),pages:async()=>[page]}
  const r=await douyinComments(space,{...cfg,op:'scroll_comments',detailLabel:'p2'})
  assert.equal(wheels,1)
  assert.equal('end' in r,false)
  assert.equal(r.after.position.top,460)
  assert.deepEqual(r.before.visible,['old'])
  assert.deepEqual(r.after.visible,['new'])
  const back=await douyinComments(space,{...cfg,op:'scroll_comments',detailLabel:'p2',direction:'up'})
  assert.equal(wheels,2)
  assert.equal(back.wheelDelta,-460)
  assert.equal(back.after.position.top,0)
  assert.deepEqual(back.after.visible,['old'])
  assert.equal('end' in back,false)
})

test('抖音已打开会话，提交前核验一次，释放不再访问本人主页',async()=>{
  let draft='',sent=false,closed=false
  const checks:string[]=[]
  const page={...base,label:'p2',evaluate:async(_fn:Function,args:Row)=>{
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
      if(fn.name==='xhsRestriction')return null
      if(fn.name==='readMutualHome')return {ok:true,entrance:true,relation:followed?'followed':'unfollowed',loc:{value:arg.action}}
      if(fn.name==='readMutualChat')return {loc:{value:'editor'},peer:'用户',matched:true,focused:true,draft,
        exact:draft==='你好',confirmed:sent,messageId:'self.buyer.567'}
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
  assert.equal((await run('send')).message_id,'self.buyer.567')
  assert.equal((await run('release')).skip,'reviewRequired')
  assert.deepEqual(events,['follow','login:p2','followed','message_focus','message_input','login:p3','message_send','login:p3','Enter','message_close'])
})

test('临时页和主标签忽略正文和搜索值，保留真正的回复、私信和可见登录现场',async()=>{
  const {cleanPage,cleanPrimary}=await import(ego('comment-pages'))
  let login=false,visible=true,selector=''
  const node={value:'请先登录，操作频繁',getClientRects:()=>visible?[{}]:[],getAttribute:()=>null,
    closest:(q:string)=>q.includes(selector)?node:null,matches:(q:string)=>q.includes(selector),
    getBoundingClientRect:()=>({left:0,right:20,top:0,bottom:20})}
  const document={body:{innerText:'操作频繁，请完成验证'},elementFromPoint:()=>node,
    querySelectorAll:(s:string)=>s.startsWith('textarea')||login && s.includes('login-mask')?[node]:[]}
  const page={...base,label:'p2',evaluate:async(fn:Function,arg:any)=>runInNewContext('('+fn+')(arg)',{
    document,arg,innerWidth:800,innerHeight:600,location:new URL('https://www.xiaohongshu.com/'),getComputedStyle:()=>({opacity:'1'})})}
  for(selector of ['#search-input','#search-input-ai','#search-input-in-feeds','[role="searchbox"]','.search-bar']){
    assert.ok(await cleanPage(page,base))
    assert.ok(await cleanPrimary(page))
  }
  login=true
  assert.equal(await cleanPrimary(page),false)
  login=false
  visible=false
  for(selector of ['.engage-bar','.xhs-im-chat-window']) assert.equal(await cleanPrimary(page),false)
})

test('小红书原会话仅在成功枚举且主标签和剩余标签归属可信时解除失效引用',async()=>{
  const url='https://www.xiaohongshu.com'
  const page={...base,label:'p1',url:async()=>url}
  const home={...base,label:'p2',url:async()=>url+'/user/profile/buyer'}
  const session={home:'p2',chat:'p3'}
  const state={spaceId:'s',commentSessions:{'work:123:buyer':session}}
  let mode='timeout'
  const task={spaceId:'s',pages:async()=>{
    if(mode==='timeout')throw Error('CDP timed out')
    return [{...page,openedBy:mode==='takeover'?'unknown':'agent'},mode==='other'?{...home,url:async()=>url+'/user/profile/other'}:home]
  }}
  const inspect=()=>ACTIONS.inspect_comment_user(page,{...cfg,view:'review',homeLabel:'p2',chatLabel:'p3'},
    {task,state,reviewIdentity:true,expectedAccount:'self',selfUserId:'self',stopped:async()=>false})
  for(mode of ['timeout','takeover','other']){
    assert.ok(!(await inspect()).sessionGone)
    assert.equal(session.chat,'p3')
  }
  mode='gone'
  assert.ok((await inspect()).sessionGone)
  assert.deepEqual(session,{home:'p2'})
})

test('纯诊断从未关注主页的唯一私信入口进入，读取后不关注、不输入、不发信',async()=>{
  const url='https://www.xiaohongshu.com'
  const state={spaceId:'s',opened:{author:'owner'},commentSessions:{'work:123:buyer':{home:'p2'}}}
  const events:string[]=[]
  const page={...base,label:'p1',url:async()=>url,evaluate:async()=>({note_id:'work',target:{
    user_id:'buyer',comment_text:'需求',nickname:'用户'}})}
  const chat={...base,label:'p3',url:async()=>url+'/chat/buyer',title:async()=>'',
    evaluate:async(fn:Function,arg:Row)=>{
      if(fn.name==='readMutualChat'){
        events.push(arg.action)
        return {matched:true,peer:'用户',editorVisible:true,enterReady:true}
      }
      return fn.name==='xhsRestriction'?null:{readyState:'complete'}
    }}
  const home={...base,label:'p2',url:async()=>url+'/user/profile/buyer',title:async()=>'',
    waitForEvent:async()=>chat,press:(p:Row)=>events.push(p.value),
    evaluate:async(fn:Function,arg:Row)=>{
      if(fn.name==='readMutualHome')return {ok:true,entrance:true,relation:'unfollowed',loc:{value:arg.action,nth:0}}
      return fn.name==='xhsRestriction'?null:{readyState:'complete'}
    }}
  const ctx={state,expectedAccount:'self',selfUserId:'self',task:{spaceId:'s',pages:async()=>[page,home]},
    human:{},reviewIdentity:true,stopped:async()=>false}
  const result=await ACTIONS.inspect_comment_user(page,{...cfg,view:'diagnostic'},ctx)
  assert.ok(result.matched && result.enterReady,JSON.stringify(result))
  assert.deepEqual(events,['comment_dm','inspect'])
})

test('评论单作者未知时独立保留 closeOnly，丢回包只确认返回原搜索页',async()=>{
  const id='a'.repeat(24),keyword='测试'
  const state:Row={}
  let esc=0
  const ctx={state,reviewIdentity:true,task:{spaceId:'s'},human:{profiles:{}},stopped:async()=>false,
    expectedAccount:'self',mutualLogin:function login(){}}
  const page={...base,label:'p1',keyboard:{press:async()=>{esc++;throw Error('CDP timed out')}},
    evaluate:async(fn:Function,arg:Row)=>{
      if(fn.name==='readResults')return arg.checkOnly?{ok:true}:{nth:0,top:10}
      if(fn.name==='login')return {count:1}
      if(fn.name==='xhsRestriction')return null
      if(String(fn).includes('author_id:'))return {note_id:id}
      if(String(fn).includes('const bar ='))return null
      return true
    }}
  const result=await ACTIONS.open_note(page,{note_id:id,keyword},ctx)
  assert.deepEqual(result.retainedNote,{id,label:'p1'})
  assert.deepEqual(state.closeOnly,{id,label:'p1',keyword})
  assert.equal(state.opened,undefined)
  const verify=(word:string)=>ACTIONS.close_note(page,{expectedNoteId:id,keyword:word,closeOnly:true,confirmReturned:true},ctx)
  assert.equal((await verify('其他')).code,'noteChanged')
  assert.ok((await verify(keyword)).closed)
  assert.ok((await verify(keyword)).closed)
  assert.equal(esc,1)
  assert.equal(state.closeOnly,undefined)
})

test('未知结果关页前回读原评和上级评论，聊天草稿或身份变化时保留两页',async()=>{
  const id='a'.repeat(24),keyword='业务'
  let draft=true,esc=0,parent='变化',user='buyer'
  const state:Row={opened:{id,keyword,author:'author'},commentSessions:{[id+':c:buyer']:{chat:'p2'}}}
  const chat={...base,label:'p2',url:async()=>'https://www.xiaohongshu.com/chat/buyer',
    evaluate:async(fn:Function)=>fn.name==='xhsRestriction'?null:fn.name==='readChat'?{matched:true,draft}:true}
  const page={...base,label:'p1',keyboard:{press:async()=>{esc++}},
    evaluate:async(fn:Function)=>{
      if(fn.name==='xhsRestriction'||String(fn).includes('const bar ='))return null
      if(fn.name==='login')return {count:1}
      if(fn.name==='readResults')return {ok:true}
      if(fn.name==='snapshot')return {note_id:id,target:{user_id:user,comment_text:'原文',nickname:'用户',parent_comment_id:'p',parent_text:parent}}
      return true
    }}
  const ctx={state,reviewIdentity:true,expectedAccount:'self',stopped:async()=>false,
    task:{spaceId:'s',pages:async()=>[page,chat]},mutualLogin:function login(){},
    readReplySnapshot:function snapshot(){},readMutualChat:function readChat(){}}
  const run=()=>ACTIONS.close_note(page,{expectedNoteId:id,keyword,expectedAuthor:'author',
    origins:[{commentId:'c',target:'buyer',nickname:'用户',commentText:'原文',parentCommentId:'p',parentText:'上文'}]},ctx)
  assert.equal((await run()).code,'reviewRequired')
  draft=false
  assert.equal((await run()).code,'reviewRequired')
  parent='上文'
  user='other'
  assert.equal((await run()).code,'reviewRequired')
  assert.equal(esc,0)
  user='buyer'
  assert.ok((await run()).closed)
  assert.equal(esc,1)
  assert.equal(state.commentSessions[id+':c:buyer'].chat,'p2')
})
