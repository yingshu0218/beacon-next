import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import * as actions from '../components/ego/xhs-actions.js';

const runInPage = (fn: Function, arg: unknown, globals: Record<string, unknown>) =>
  runInNewContext('(' + fn + ')(arg)', { ...globals, arg });

const TARGET = 'a'.repeat(24);
const TRACK = '师傅您好，看到您分享的卡车生活，希望能互相关注下，以后多交流';
const SELF = 'b'.repeat(24);

function chatWorld(opts: { failure?:string; time?:string; id?:string; messages?: string[]; draft?: string; mine?: boolean; notice?:boolean; plain?:boolean; sender?:boolean } = {}) {
  const msgs = opts.messages ?? [];
  const editor: any = {
    innerText: opts.draft ?? '',
    getAttribute: (name: string) => name === 'contenteditable' ? 'true' : null,
    getBoundingClientRect: () => ({ width: 600, height: 40, top: 900, bottom: 940, left: 200, right: 800 }),
    contains: (x: unknown) => x === editor,
  };
  const list: any = {
    getBoundingClientRect: () => ({ width: 800, height: 600, top: 100, bottom: 700, left: 300, right: 1100 }),
    querySelectorAll(sel: string) {
      if (sel !== '.chat-item') return [];
      return msgs.map((text, i) => ({
        getBoundingClientRect:list.getBoundingClientRect,
        innerText:text,
        matches: (selector:string) => selector.includes('chat-item--system') && opts.notice,
        getAttribute: (name: string) => name==='data-time'?opts.time:name === 'data-message-id' ? opts.id||'message-' + i : name==='data-sender-id' && opts.sender?'peer':null,
        querySelectorAll: (s: string) => s === '.xhs-im-bubble__text' && !opts.plain ? [{ innerText: text }] : [],
        querySelector: (s: string) => opts.failure && s.includes('.xhs-im-send-failed')?
          {innerText:opts.failure,getBoundingClientRect:list.getBoundingClientRect}:
          s.includes('chat-item__bubble--me') || s.includes('chat-item__content--right')
          ? (opts.mine !== false ? {} : null) : null,
      }));
    },
  };
  const root: any = {
    querySelector(sel: string) {
      if (sel === '.xhs-im-chat-window__header-name') return { innerText: '模拟用户～甲' };
      if (sel === '.xhs-im-msg-list') return list;
      if (sel === '.xhs-im-input-bar-editor') return editor;
      return null;
    },
    getBoundingClientRect: () => ({ width: 1000, height: 800, top: 0, bottom: 800, left: 0, right: 1000 }),
  };
  const activeConv: any = {
    getAttribute: (name: string) => name === 'data-conv-id' ? TARGET : null,
    getBoundingClientRect: () => ({ width: 300, height: 70, top: 200, bottom: 270, left: 0, right: 300 }),
  };
  const document: any = {
    activeElement: null,
    querySelectorAll(sel: string) {
      if (sel === '.xhs-im-chat-window') return [root];
      if (sel === '.xhs-im-conv-item--active[data-conv-id]') return [activeConv];
      if (sel === '.xhs-im-chat-window .xhs-im-input-bar-editor') return [editor];
      return [];
    },
    elementFromPoint: () => editor,
  };
  const world = {
    document,
    location: { origin: 'https://www.xiaohongshu.com', href: 'https://www.xiaohongshu.com/chat?openUid=' + TARGET },
    URL,
    innerWidth: 1920, innerHeight: 956,
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
  };
  return { world, editor, document };
}

test('小红书搜索只补充卡片可见事实，已关注者仍可自主打开，冲突时不猜关系',()=>{
  const rect=()=>({width:50,height:40,top:100,bottom:140,left:60,right:110})
  const labels=['已关注']
  const location=new URL('https://www.xiaohongshu.com/search_result?keyword=abc')
  const avatar={getBoundingClientRect:rect,contains:()=>true}
  const link={href:location.origin+'/user/profile/'+TARGET,target:'_blank',contains:()=>true,
    getAttribute:()=>'/user/profile/'+TARGET,querySelector:(s:string)=>s==='.avatar-container'?avatar:{}}
  const card={querySelector:()=>link,innerText:'账号甲 运输行业 已关注',
    querySelectorAll:()=>labels.map(innerText=>({innerText,getBoundingClientRect:rect}))}
  const document={title:'abc',body:{innerText:''},scrollingElement:{scrollHeight:1500},elementFromPoint:()=>avatar,
    querySelector:(s:string)=>s==='#channel-container #user.active'?{}:null,
    querySelectorAll:(s:string)=>s==='.user-list-item'?[card]:s.endsWith('.avatar-container')?[avatar]:[]}
  const scan=()=>(runInPage(actions.readMutualList,{tab:'user',keyword:'abc',self:SELF},
    {URL,location,document,innerWidth:1200,innerHeight:900,scrollY:0,getComputedStyle:()=>({})}) as any).candidates
  assert.equal(scan()[0].id,TARGET)
  assert.equal(scan()[0].text,card.innerText)
  assert.equal(scan()[0].followLabel,'已关注')
  labels.push('回关')
  assert.equal(scan()[0].followLabel,undefined)
})

test('互关仅复用同一批经复核的系统提示，真实气泡和草稿仍受保护',()=>{
  const opts={messages:['已互相关注'],mine:false,notice:true}
  const args={target:TARGET,mutual:true}
  const {world}=chatWorld(opts)
  const inspect=runInPage(actions.readMutualChat,{...args,action:'inspect'},world) as any
  const enter={...args,action:'editor',reviewed:inspect.messages}
  assert.equal((runInPage(actions.readMutualChat,enter,world) as any).loc.kind,'css')
  for(const change of [{mine:true},{notice:false},{messages:['你好']},{messages:['已互相关注','你好']}]) {
    const changed=chatWorld({...opts,...change})
    assert.equal((runInPage(actions.readMutualChat,enter,changed.world) as any).skip,'history')
    assert.equal((runInPage(actions.readMutualChat,{...enter,action:'draft'},changed.world) as any).skip,'history')
  }
  assert.equal((runInPage(actions.readMutualChat,enter,chatWorld({...opts,draft:'旧草稿'}).world) as any).skip,'draft')
})

test('小红书无发送者的固定提示可复核，冒充提示的气泡、头像和新消息仍拦截',()=>{
  const args={target:TARGET,mutual:true}
  for(const text of ['对方关注或回复你之前，只能发送1条消息','对方关注或回复你之前，24小时内最多只能发1条文字消息','我们已相互关注，开始聊天吧']){
    const opts={mine:false,plain:true,messages:[text]}
    const {world}=chatWorld(opts)
    const view=runInPage(actions.readMutualChat,{...args,action:'inspect'},world) as any
    assert.equal(view.messages[0].notice,true)
    const enter={...args,action:'editor',reviewed:view.messages}
    assert.equal((runInPage(actions.readMutualChat,enter,world) as any).loc.kind,'css')
    for(const delta of [{sender:true},{plain:false},{mine:true},{messages:[text,'你好']},{messages:['你好']}]){
      assert.equal((runInPage(actions.readMutualChat,enter,chatWorld({...opts,...delta}).world) as any).skip,'history')
    }
  }
})

test('评论首信只在空会话编辑，输入前后复核，非文本历史和失败气泡不能算成功',()=>{
  const run=(opts:Parameters<typeof chatWorld>[0],action:string,readOnly=false)=>{
    const {world,editor,document}=chatWorld(opts)
    if(readOnly)editor.getAttribute=()=> 'false'
    document.activeElement=editor
    return runInPage(actions.readMutualChat,{target:TARGET,account:SELF,track:TRACK,action},world)
  }
  const id=SELF+'.'+TARGET+'.1'
  assert.equal(run({},'inspect',true).readOnly,true)
  assert.equal(run({messages:['图片'],plain:true,id},'editor').skip,'history')
  assert.equal(run({draft:TRACK,messages:['新消息'],mine:false},'draft').skip,'history')
  assert.ok(run({draft:TRACK},'draft').exact)
  assert.equal(run({messages:['平台提醒'],mine:false,plain:true,notice:true},'editor').loc.kind,'css')
  for(const invalid of ['1798505321868-abcdefgh','other.'+TARGET+'.123',SELF+'.other.123'])
    assert.ok(!run({messages:[TRACK],id:invalid},'receipt').confirmed)
  assert.ok(!run({messages:[TRACK],failure:'发送失败',id},'receipt').confirmed)
  assert.equal(run({messages:[TRACK],failure:'对方接收私信数量已达到上限',id},'receipt').code,'recipientRejected')
  assert.ok(run({messages:[TRACK],id},'receipt').confirmed)
})

test('互关只用可见导航登录证据判断三态',()=>{
  const verify=(...ids:string[])=>runInPage(actions.mutualLogin,SELF,{document:{querySelectorAll:()=>ids.map(id=>({
    pathname:'/user/profile/'+id,closest:(s:string)=>s.includes('.side-bar,'),getClientRects:()=>[{}]
  }))}}) as any
  assert.equal(verify(SELF,SELF).code,undefined)
  assert.equal(verify().code,'identityUncertain')
  assert.equal(verify(SELF,TARGET).code,'identityUncertain')
  assert.equal(verify(TARGET).code,'accountMismatch')
})

test('互关拒绝时间戳占位和其他会话编号，区分本人气泡和平台人数上限',()=>{
  const args={target:TARGET,account:SELF,track:TRACK,mutual:true}
  for(const id of ['1798505321868-abcdefgh','other.'+TARGET+'.abc',SELF+'.'+TARGET+'.abc']){
    const {world}=chatWorld({id,messages:[TRACK]})
    const r=runInPage(actions.readMutualChat,{...args,action:'receipt'},world) as any
    assert.equal(!!r.confirmed,id.startsWith(SELF))
  }
  for(const plain of [true,false]){
    for(const time of ['昨天','今天',undefined]) {
      const {world}=chatWorld({messages:['一天最多可以和10个未关注自己的人打招呼哦～'],mine:false,plain,time})
      const r=runInPage(actions.readMutualChat,{...args,action:'inspect'},world) as any
      assert.equal(r.platformAlert,plain && time==='今天'?'greetingLimit':undefined)
      const row=runInPage(actions.readMutualChat,{...args,action:'receipt',quotaBaseline:0},world) as any
      assert.equal(row.platformAlert,plain && time!=='昨天'?'greetingLimit':undefined)
    }
  }
})
test('明确指向收件人的提示不触发账号限频，混合风险仍拦截',()=>{
  const classify=(toast:string)=>actions.classifyRisk({toast,visibleProbe:true,href:'https://www.xiaohongshu.com/chat'})
  for(const text of ['对该用户发送消息次数已达到上限','对方接收私信数量已达到上限','对方设置了隐私权限，请稍后再试',
    '你与对方的消息数量已达到上限，请稍后再试','对方接收私信数量已达到上限，请稍后再试','该用户暂不可联系，请稍后再试','对方操作频繁，暂时无法接收消息']) {
    assert.equal(classify(text),'restrictedTarget')
    assert.equal(classify(text+' 操作频繁'),'rate')
    assert.equal(classify(text+' 安全验证'),'captcha')
    assert.equal(classify(text+' 一天最多可以和10个未关注自己的人打招呼哦～'),'greetingLimit')
  }
})
test('仅将同文本方消息上的明确会话拒收记为失败，单独红标或网络问题不释放未决',()=>{
  for(const failure of ['发送失败','网络异常','对方接收私信数量已达到上限']) {
    const {world}=chatWorld({failure,messages:[TRACK]})
    const view=runInPage(actions.readMutualChat,{action:'receipt',mutual:true,target:TARGET,account:SELF,track:TRACK},world) as any
    assert.equal(view.code==='recipientRejected',failure.startsWith('对方'))
    assert.ok(!view.confirmed)
  }
})
test('小红书只读会话仍能核实归属和带状态条的本人拒收气泡，不生成可写控件',()=>{
  const {world,editor}=chatWorld({failure:'对方接收消息数量已达到上限，请稍后再试',messages:[TRACK],notice:true})
  editor.getAttribute=()=> 'false'
  const read=(action:string,track=TRACK)=>runInPage(actions.readMutualChat,
    {target:TARGET,account:SELF,action,mutual:true,track},world) as any
  const view=read('inspect')
  assert.ok(view.matched && view.readOnly && !view.editorVisible)
  assert.equal(read('editor').loc,undefined)
  assert.equal(read('receipt').code,'recipientRejected')
  assert.equal(read('receipt','其他消息').rejected,undefined)
})
test('readMutualChat 必须绑定 openUid，且仅从当前聊天窗读取', () => {
  const { world } = chatWorld();
  assert.equal((runInPage(actions.readMutualChat, { target: 'someone-else', action: 'editor' }, world) as any).skip, 'unverified');
  const editor = runInPage(actions.readMutualChat, { target: TARGET, action: 'editor' }, world) as any;
  assert.equal(editor.loc?.value, '.xhs-im-chat-window .xhs-im-input-bar-editor');
  assert.equal(editor.loc?.kind, 'css');
  assert.equal(editor.peer, '模拟用户～甲');
  const routed = chatWorld();
  routed.world.location.href = 'https://www.xiaohongshu.com/chat/' + TARGET;
  assert.equal((runInPage(actions.readMutualChat, { target: TARGET, action: 'editor' }, routed.world) as any).loc?.kind, 'css');
  routed.world.location.href = 'https://www.xiaohongshu.com/chat/someone-else';
  assert.equal((runInPage(actions.readMutualChat, { target: TARGET, action: 'editor' }, routed.world) as any).skip, 'unverified');
});

test('readMutualChat 空会话才给编辑器；已有消息给 history skip', () => {
  const empty = chatWorld();
  assert.equal((runInPage(actions.readMutualChat, { target: TARGET, action: 'editor' }, empty.world) as any).skip, undefined);
  const history = chatWorld({ messages: ['旧消息'] });
  assert.equal((runInPage(actions.readMutualChat, { target: TARGET, action: 'editor' }, history.world) as any).skip, 'history');
  const draft = chatWorld({ draft: '草稿' });
  assert.equal((runInPage(actions.readMutualChat, { target: TARGET, action: 'editor' }, draft.world) as any).skip, 'draft');
});

test('readMutualChat 发送回执只认自己的且内容完全一致的一条消息', () => {
  const composed = chatWorld({ draft: TRACK });
  composed.document.activeElement = composed.editor;
  assert.equal((runInPage(actions.readMutualChat, { target: TARGET, action: 'draft', track: TRACK }, composed.world) as any).exact, true);
  const good = chatWorld({ messages: [TRACK], mine: true, id: SELF+'.'+TARGET+'.1' });
  assert.equal((runInPage(actions.readMutualChat, { target: TARGET, action: 'receipt', track: TRACK, account: SELF }, good.world) as any).confirmed, true);
  const wrong = chatWorld({ messages: ['别的话'], mine: true });
  assert.equal((runInPage(actions.readMutualChat, { target: TARGET, action: 'receipt', track: TRACK }, wrong.world) as any).skip, 'unverified');
  const incoming = chatWorld({ messages: [TRACK], mine: false });
  assert.equal((runInPage(actions.readMutualChat, { target: TARGET, action: 'receipt', track: TRACK }, incoming.world) as any).skip, 'unverified');
});

test('readMutualHome 用 title=发消息 的图标按钮也能识别为私信入口', () => {
  const follow: any = {
    innerText: '已关注',
    getAttribute: () => null,
    getBoundingClientRect: () => ({ width: 80, height: 32, top: 300, bottom: 332, left: 500, right: 580 }),
    contains: () => false,
  };
  const message: any = {
    innerText: '',
    getAttribute: (name: string) => name === 'title' ? '发消息' : null,
    getBoundingClientRect: () => ({ width: 32, height: 32, top: 300, bottom: 332, left: 600, right: 632 }),
    contains: () => false,
    disabled: false,
  };
  const document: any = {
    querySelectorAll: (sel: string) => sel.includes('button') ? [follow, message] : [],
    querySelector: () => null,
  };
  const world = {
    document,
    location: { origin: 'https://www.xiaohongshu.com', pathname: '/user/profile/' + TARGET, href: 'https://www.xiaohongshu.com/user/profile/' + TARGET },
    getComputedStyle: () => ({ visibility: 'visible', display: 'block', opacity: '1' }),
    innerWidth: 1920, innerHeight: 956,
  };
  const state = runInPage(actions.readMutualHome, { target: TARGET, action: 'chat' }, world) as any;
  assert.equal(state.ok, true);
  assert.equal(state.relation, 'followed');
  assert.equal(state.entrance, true);
  assert.ok(state.loc);
  const commentDm = runInPage(actions.readMutualHome, { target: TARGET, action: 'comment_dm' }, world) as any;
  assert.equal(commentDm.relation, 'followed');
  assert.equal(actions.commentDmFollowPolicy(commentDm), 'alreadyFollowed');
});

test('评论区私信的 message 入口不依赖已关注，未关注主页也能定位唯一的发消息按钮', () => {
  const follow: any = {
    innerText: '关注',
    getAttribute: () => null,
    getBoundingClientRect: () => ({ width: 80, height: 32, top: 300, bottom: 332, left: 500, right: 580 }),
    contains: () => false,
  };
  const message: any = {
    innerText: '',
    getAttribute: (name: string) => name === 'title' ? '发消息' : null,
    matches: (selector: string) => selector === '.xhs-user-im-btn',
    getBoundingClientRect: () => ({ width: 32, height: 32, top: 300, bottom: 332, left: 600, right: 632 }),
    contains: () => false,
    disabled: false,
  };
  const document: any = {
    querySelectorAll: (sel: string) => sel.includes('button') ? [follow, message] : [],
    querySelector: () => null,
  };
  const world = {
    document,
    location: { origin: 'https://www.xiaohongshu.com', pathname: '/user/profile/' + TARGET,
      href: 'https://www.xiaohongshu.com/user/profile/' + TARGET },
    getComputedStyle: () => ({ visibility: 'visible', display: 'block', opacity: '1' }),
    innerWidth: 1920, innerHeight: 956,
  };
  const state = runInPage(actions.readMutualHome, { target: TARGET, action: 'comment_dm' }, world) as any;
  assert.equal(state.ok, true);
  assert.equal(state.relation, 'unfollowed');
  assert.equal(state.entrance, true);
  assert.ok(state.loc);
  assert.equal(actions.commentDmFollowPolicy(state), 'follow');
  // 原互关 chat 动作仍然只允许已关注的主页。
  assert.equal((runInPage(actions.readMutualHome, { target: TARGET, action: 'chat' }, world) as any).loc, undefined);
});

test('评论区私信先看关注状态：已关注跳过，未关注须关注并回读确认后才允许发送', () => {
  const base = {
    ok: true,
    relation: 'unfollowed',
    entrance: true,
    loc: { kind: 'css', value: 'follow-or-message', nth: 0 },
  };
  assert.equal(actions.commentDmFollowPolicy(base), 'follow');
  assert.equal(actions.commentDmFollowPolicy({ ...base, relation: 'followed' }), 'alreadyFollowed');
  assert.equal(actions.commentDmFollowPolicy({ ...base, relation: 'unknown' }), 'followStateUnknown');
  assert.equal(actions.commentDmFollowPolicy({ ...base, entrance: false, loc: undefined }), 'no_entry');
  assert.equal(actions.commentDmFollowPolicy({ ...base, loc: undefined }), 'unverified');
  assert.equal(actions.commentDmFollowPolicy({ ...base, ok: false }), 'siteChanged');

  assert.equal(actions.commentDmAfterFollowPolicy({ ...base, relation: 'followed' }), 'send');
  assert.equal(actions.commentDmAfterFollowPolicy(base), 'followUnconfirmed');
  assert.equal(actions.commentDmAfterFollowPolicy({ ...base, relation: 'unknown' }), 'followUnconfirmed');
  assert.equal(actions.commentDmAfterFollowPolicy({ ...base, relation: 'followed', loc: undefined }), 'unverified');
});

test('评论私信只等待身份暂不明确，确认不符、验证码和归属变化立即返回',async()=>{
  const ctx={task:{spaceId:'s'},stopped:async()=>false}
  let reads=0,code:string|undefined='identityUncertain',captcha=false
  const page={spaceId:'s',openedBy:'agent',title:async()=>'',url:async()=>'https://www.xiaohongshu.com/explore',
    evaluate:async(fn:Function)=>fn===actions.mutualLogin?{code:++reads===3?undefined:code,count:1}:{hasCaptcha:captcha}}
  const probe=()=>actions.commentLogin(page,SELF,ctx,3,1)
  assert.equal((await probe()).code,undefined)
  assert.equal(reads,3)
  assert.equal((await probe()).code,'identityUncertain')
  code='accountMismatch'
  assert.equal((await probe()).code,'accountMismatch')
  assert.equal(reads,7)
  captcha=true
  assert.equal((await probe()).code,'blocked')
  page.spaceId='foreign'
  assert.equal((await probe()).code,'SPACE_UNAVAILABLE')
  assert.equal(reads,7)
})

test('资料页侧栏账号链接延迟渲染时等待，不把加载中误判为 accountMismatch', async () => {
  let reads = 0;
  const late = { evaluate: async () => { reads++; return reads >= 3; } };
  assert.equal(await actions.waitForSameAccount(late, SELF, { attempts: 6, intervalMs: 1 }), true);
  assert.equal(reads, 3);

  let failedReads = 0;
  const reader = { evaluate: async () => { failedReads++; if (failedReads === 1) throw Error('navigation'); return false; } };
  assert.equal(await actions.waitForSameAccount(reader, SELF, { attempts: 2, intervalMs: 1 }), false);
  assert.equal(failedReads, 2);
});
