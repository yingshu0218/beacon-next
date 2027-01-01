import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

const { readDouyin, readDouyinChat, douyinComments } = await import(new URL('../components/ego/dy-comments.js', import.meta.url).href)
const origin = 'https://www.douyin.com'
const accountId = 'MS4wLj_test'
const keyword = '集美 办公室'
const bounds = () => ({ width: 30, height: 30, top: 2, bottom: 32, left: 5, right: 35 })

function fixture() {
  const img = { src: 'https://img.example/test-id?signature=test', complete: true, naturalWidth: 32, getBoundingClientRect: bounds }
  const anchor = { origin, pathname: '/user/self', getBoundingClientRect: bounds,
    closest: (s: string) => s === 'header', querySelectorAll: () => [img] }
  const location = new URL(origin + '/')
  const info = { innerText: '账号\n抖音号：demo_1', getBoundingClientRect: bounds }
  const tabs = ['观看历史', '稍后再看']
  const card = {
    innerText: '办公场地', getBoundingClientRect: bounds, parentElement: { id: 'waterfall_item_7100000000000000001' },
    closest: () => card, getAttribute: () => '', matches: (s: string) => s === '.search-result-card',
    querySelectorAll: () => [] as URL[],
  }
  const document = {
    body: { innerText: '' },
    querySelectorAll(s: string) {
      if (s.startsWith('header a')) return [anchor]
      if (s.startsWith('.search-result-card,')) return [card]
      if (s.endsWith('[role="tab"]')) return tabs.map(innerText => ({ innerText, getBoundingClientRect: bounds }))
      if (s.endsWith('[data-e2e="user-info"]')) return [info]
      return []
    },
  }
  const evaluate = (fn: Function, args: unknown) => runInNewContext('(' + fn + ')(args)', {
    args, document, URL, location, innerHeight: 900, innerWidth: 1500, getComputedStyle: () => ({ visibility: 'visible' }),
  })
  const read = (view: string, cfg = {}) => evaluate(readDouyin, { view, cfg: { accountId, keyword, ...cfg } })
  return { location, info, img, anchor, card, tabs, document, evaluate, read }
}

test('评论通知只在评论筛选生效后读取，保留相同通知，排除通知中的其他用户主页',()=>{
  const f=fixture()
  const box={getBoundingClientRect:bounds,querySelectorAll:()=>[],matches:()=>false,contains:()=>true}
  const filter={...box,innerText:'全部消息'}
  const label=(innerText:string)=>({...box,innerText})
  const row={...box,querySelectorAll:(s:string)=>s.includes('name-card')?[label('访客')]:s.includes('pre')?[label('想看房')]:[label('回复了你的评论'),label('今天')]}
  const items=[row,row]
  const list={...box,clientHeight:300,innerText:'',querySelectorAll:()=>items}
  const panel={...box,firstElementChild:label('互动消息'),lastElementChild:list,querySelectorAll:(s:string)=>s.includes('cur-filter')?[filter]:[]}
  const select=f.document.querySelectorAll
  const other={...f.anchor,pathname:'/user/other',closest:(s:string)=>s.includes('listDlgTest-container')}
  Object.assign(f.document,{elementFromPoint:()=>null,querySelectorAll:(s:string)=>s.includes('listDlgTest-container')?[panel]:s.startsWith('header a')?[f.anchor,other]:select(s)})
  const read=()=>f.read('notices',{checkedAvatar:'/test-id'})
  assert.equal(read().stage,'filter')
  filter.innerText='评论'
  assert.equal(read().rows.length,2)
  assert.equal(read().rows[0].preview,'想看房')
  assert.equal(read().rows[0].meta,'回复了你的评论 · 今天')
  items.length=0
  assert.equal(read().rows,undefined)
  list.innerText='暂无评论'
  assert.equal(read().empty,true)
  f.img.src='https://img.example/changed'
  assert.equal(read().code,'accountMismatch')
})

test('抖音列表巡检只读取可见会话，区分未读、未知、加载中和明确空列表',()=>{
  const f=fixture()
  const box={getBoundingClientRect:bounds,querySelectorAll:()=>[],parentElement:{closest:()=>null},
    matches:()=>false,contains:()=>true,getAttribute:()=>null}
  const unread={...box,innerText:'3'}
  const liveRow={...box,innerText:'客户\n10:30\n要3\n3',querySelectorAll:(s:string)=>{
    if(s.includes('.ConversationItemUnReadCountim-saas-unreadCountBadge')) return [unread]
    if(s.includes('.ConversationItemHinttextBox')) return [{...box,innerText:'要3'}]
    if(s.includes('.conversationConversationItemtitle')) return [{...box,innerText:'客户'}]
    return []
  }}
  const items=[
    liveRow,
    {...box,innerText:'同名\n10:30\n3\n你好',querySelectorAll:(s:string)=>s.includes('unread-count')?[unread]:[]},
    {...box,innerText:'同名\n昨天\n收到'},
    {...box,innerText:'屏幕外',getBoundingClientRect:()=>({...bounds,top:1000,bottom:1030})},
  ]
  const dialog={...box,innerText:'私信',querySelectorAll:(s:string)=>s.includes('conversation-item')?items:[]}
  const select=f.document.querySelectorAll
  Object.assign(f.document,{elementFromPoint:()=>null,querySelectorAll:(s:string)=>s==='[data-e2e="im-dialog"]'?[dialog]:select(s)})
  const read=()=>f.read('inbox',{checkedAvatar:'/test-id'})
  assert.deepEqual(JSON.parse(JSON.stringify(read().rows)),[
    {name:'客户',time:'10:30',preview:'要3',unread:true,badge:'3'},
    {name:'同名',time:'10:30',preview:'你好',unread:true,badge:'3'},
    {name:'同名',time:'昨天',preview:'收到',unread:null},
  ])
  f.img.src='https://img.example/changed'
  assert.equal(read().code,'accountMismatch')
  f.img.src='https://img.example/test-id'
  items.length=0
  assert.equal(read().rows,undefined)
  dialog.innerText='私信\n暂无消息'
  assert.equal(read().empty,true)
  dialog.querySelectorAll=(s:string)=>s.includes('chat-header')?[unread]:[]
  assert.equal(read().code,'conversationOpened')
})

test('抖音本方失败气泡无编号可判拒收，引用和普通对话不触发拒收，作品级提示不算账号风险',()=>{
  const f=fixture()
  const box={getBoundingClientRect:bounds,querySelector:()=>null,querySelectorAll:()=>[],closest:()=>null}
  const alert={...box,innerText:'当前作品禁止评论'}
  const node={...box,innerText:'对方设置了仅和他互关的人可发消息，由于你不在范围内，暂无法给对方发送消息'}
  const body={...box,innerText:'原文'}
  const retry={...box,closest:(s:string):unknown=>s.includes('isFromMe')?row:null}
  const row={...box,className:'isFromMe',getAttribute:()=>null,nextElementSibling:node,
    querySelectorAll:(s:string)=>s.includes('retry')?[retry]:s.includes('bubbleText')?[body]:[]}
  const title={...box,innerText:'目标'}
  const dialog={...box,contains:()=>true,querySelectorAll:(s:string)=>s.includes('retry')?[retry]:s.includes('ChatHeadertitle')?[title]:[]}
  f.document.querySelectorAll=((s:string)=>s.includes('role="alert"')?[alert]:s==='[data-e2e="im-dialog"]'?[dialog]:[]) as any
  const read=()=>f.evaluate(readDouyinChat,{cfg:{mutual:true,expectedUserId:'u',expectedNickname:'目标'}})
  assert.equal(read().messages[0].rejected,'对方仅接收互关用户的私信')
  node.innerText='对方设置了仅他关注的人可发消息，由于你不在范围内，暂\n无法给对方发送消息'
  assert.equal(read().messages[0].rejected,'对方仅接收其关注用户的私信')
  node.innerText='网络异常'
  assert.equal(read().messages[0].rejected,'平台提示发送失败')
  node.innerText='对方设置了仅和他互关的人可发消息，由于你不在范围内，暂无法给对方发送消息'
  Object.assign(node,{closest:()=>body})
  assert.equal(read().messages[0].rejected,'平台提示发送失败')
  Object.assign(node,{closest:()=>null})
  alert.innerText='该用户已被禁言'
  assert.equal(f.read('risk').ok,true)
  retry.closest=()=>null
  body.innerText=node.innerText
  assert.equal(read().messages.length,0)
  alert.innerText='安全验证'
  assert.equal(read().code,'loginOrVerification')
})
for (const mode of [{mutual:true},{reviewIdentity:true}]) test('抖音登录识别三态及独立风险检测 '+Object.keys(mode)[0],()=>{
  const f=fixture()
  const cfg={...mode,checkedAvatar:'/test-id'}
  assert.equal(f.read('identity',cfg).self_user_id,accountId)
  f.img.src='https://img.example/changed'
  assert.equal(f.read('identity',cfg).code,'identityUncertain')
  f.anchor.pathname='/user/other'
  assert.equal(f.read('identity',cfg).code,'accountMismatch')
  const original=f.document.querySelectorAll
  f.document.querySelectorAll=(s:string)=>s.startsWith('header a')?
    [f.anchor,{...f.anchor,pathname:'/user/'+accountId}]:original(s)
  assert.equal(f.read('identity',cfg).code,'identityUncertain')
  assert.equal(f.read('risk',cfg).ok,true)
  for(const title of ['教程：如何开启安全验证','禁止评论的设置方法']){
    f.document.body.innerText=title
    assert.equal(f.read('risk',cfg).ok,true)
  }
  f.document.body.innerText='安全验证'
  assert.equal(f.read('risk',cfg).code,'loginOrVerification')
  assert.equal(f.read('identity',cfg).code,'loginOrVerification')
})

test('评论私信复核使用独立页面，保留原会话，明确账号冲突不放行',async()=>{
  const f=fixture()
  f.anchor.pathname='/user/'+accountId
  let closed=0
  const page={spaceId:'space',label:'p3',openedBy:'agent',evaluate:f.evaluate,
    waitForFunction:async()=>{},goto:async(url:string)=>{f.location.href=url},close:async()=>{closed++}}
  const space={spaceId:'space',page:()=>({}),pages:async()=>[page],newPage:async()=>page}
  const cfg={op:'check',reviewIdentity:true,recheck:true,identity:accountId,accountId,deadline:Date.now()+15000,stopFile:''}
  assert.equal((await douyinComments(space,cfg)).identity,accountId)
  assert.equal(closed,1)
  const label={...cfg,reviewLabel:'p3'}
  assert.equal((await douyinComments(space,label)).identity,accountId)
  f.anchor.pathname='/user/self'
  await assert.rejects(douyinComments(space,label),/identityUncertain/)
  f.anchor.pathname='/user/another'
  await assert.rejects(douyinComments(space,label),/accountMismatch/)
  page.spaceId='other'
  await assert.rejects(douyinComments(space,label),/spaceUnavailable/)
  assert.equal(closed,1)
})

test('抖音 /user/self 不作为账号。绑定主页必须有本人标签，两个主页抖音号不同时禁止继续', async () => {
  const f = fixture()
  assert.equal(f.read('account').needsProfile, true)
  assert.equal(f.read('search').code, 'accountMismatch')
  f.location.pathname = '/user/' + accountId
  assert.equal(f.read('boundProfile').handle, 'demo_1')
  f.tabs.pop()
  assert.equal(f.read('boundProfile').code, 'accountMismatch')
  f.tabs.push('稍后再看')
  const page = {
    evaluate: f.evaluate, waitForFunction: async () => {},
    goto: async (url: string) => {
      f.location.href = url
      if (f.location.pathname === '/user/self') f.info.innerText = '抖音号：different'
    },
  }
  await assert.rejects(douyinComments({ page: () => page, newPage: async () => page },
    { op: 'check', accountId, deadline: Date.now() + 9000, stopFile: '' }), /accountMismatch/)
})

test('抖音站内搜索只认原词和唯一作品 ID，账号或验证状态变化即停', () => {
  const f = fixture()
  f.location.pathname = '/jingxuan/search/' + keyword
  const search = () => f.read('search', { checkedAvatar: '/test-id' })
  assert.equal(search().notes[0].note_id, '7100000000000000001')
  for (const title of ['生成回答','相关搜索\n\n新挂车多少钱']) {
    f.card.innerText = title
    assert.equal(search().notes.length, 0)
    assert.equal(search().empty, false)
  }
  f.card.querySelectorAll = () => [new URL(origin + '/video/7100000000000000001')]
  assert.equal(search().notes[0].path,'/video/7100000000000000001')
  f.card.querySelectorAll = () => [new URL(origin + '/video/7100000000000000002')]
  assert.equal(search().notes.length, 0)
  f.location.pathname += '其他'
  assert.equal(search().code, 'searchChanged')
  f.img.src = 'https://img.example/another'
  assert.equal(search().code, 'accountMismatch')
  f.anchor.pathname = '/user/different'
  assert.equal(search().code, 'accountMismatch')
  f.document.body.innerText = '请完成验证'
  assert.equal(search().code, 'loginOrVerification')
})

test('抖音图文 note-detail 能从详情 user-info 识别作者', () => {
  const id = '7100000000000000001', authorId = 'MS4wLjAB_note_author'
  const bounds = () => ({ width: 30, height: 30, top: 2, bottom: 32, left: 5, right: 35 })
  const img = { src: 'https://img.example/test-id?signature=test', complete: true, naturalWidth: 32, getBoundingClientRect: bounds }
  const header = { origin, pathname: '/user/self', getBoundingClientRect: bounds,
    closest: (s: string) => s === 'header' ? header : null, querySelectorAll: () => [img] }
  const author = { origin, pathname: '/user/' + authorId, getBoundingClientRect: bounds, closest: () => null }
  const emptyList = { innerText: '暂无评论', dataset: {}, getBoundingClientRect: bounds, querySelectorAll: () => [] }
  const document = {
    title: '图文办公', body: { innerText: '' }, querySelector: () => null,
    querySelectorAll(s: string) {
      if (s.startsWith('header a')) return [header]
      if (s.includes('[data-e2e="note-detail"] [data-e2e="user-info"]')) return [author]
      if (s.includes('[data-e2e="comment-list"]')) return [emptyList]
      return []
    },
  }
  const location = new URL(origin + '/note/' + id)
  const read = runInNewContext('(' + readDouyin + ')(args)', {
    args: { view: 'detail', cfg: { accountId, keyword, expectedNoteId: id, checkedAvatar: '/test-id' } },
    document, URL, location, innerHeight: 900, innerWidth: 1500,
    getComputedStyle: () => ({ visibility: 'visible', opacity: '1' }),
  })
  assert.equal(read.code, undefined)
  assert.equal(read.author_id, authorId)
  assert.equal(read.ready, true)
})

test('抖音 main 内 note-container 布局从 user-info 识别作者', () => {
  const id = '7446692189091974435', authorId = 'MS4wLjAB_main_author'
  const bounds = () => ({ width: 30, height: 30, top: 2, bottom: 32, left: 5, right: 35 })
  const img = { src: 'https://img.example/test-id?signature=test', complete: true, naturalWidth: 32, getBoundingClientRect: bounds }
  const header = { origin, pathname: '/user/self', getBoundingClientRect: bounds,
    closest: (s: string) => s === 'header' ? header : null, querySelectorAll: () => [img] }
  const author = { origin, pathname: '/user/' + authorId, getBoundingClientRect: bounds, closest: () => null }
  const emptyList = { innerText: '暂无评论', dataset: {}, getBoundingClientRect: bounds, querySelectorAll: () => [] }
  const document = {
    title: '同科大厦办公室', body: { innerText: '' }, querySelector: () => null,
    querySelectorAll(s: string) {
      if (s.startsWith('header a')) return [header]
      if (s.includes('main [data-e2e="user-info"]')) return [author]
      if (s.includes('[data-e2e="comment-list"]')) return [emptyList]
      return []
    },
  }
  const location = new URL(origin + '/note/' + id)
  const read = runInNewContext('(' + readDouyin + ')(args)', {
    args: { view: 'detail', cfg: { accountId, keyword, expectedNoteId: id, checkedAvatar: '/test-id' } },
    document, URL, location, innerHeight: 900, innerWidth: 1500,
    getComputedStyle: () => ({ visibility: 'visible', opacity: '1' }),
  })
  assert.equal(read.code, undefined)
  assert.equal(read.author_id, authorId)
  assert.equal(read.ready, true)
})

test('抖音打开时已核实作者后，评论懒加载重绘不会丢失作者身份', () => {
  const id = '7720906464906218762', authorId = 'MS4wLjAB_verified_author'
  const bounds = () => ({ width: 30, height: 30, top: 2, bottom: 32, left: 5, right: 35 })
  const img = { src: 'https://img.example/test-id?signature=test', complete: true, naturalWidth: 32, getBoundingClientRect: bounds }
  const header = { origin, pathname: '/user/self', getBoundingClientRect: bounds,
    closest: (s: string) => s === 'header' ? header : null, querySelectorAll: () => [img] }
  const emptyList = { innerText: '暂无评论', dataset: {}, getBoundingClientRect: bounds, querySelectorAll: () => [] }
  const document = {
    title: '带图视频的评论', body: { innerText: '' }, querySelector: () => null,
    querySelectorAll(s: string) {
      if (s.startsWith('header a')) return [header]
      if (s.includes('[data-e2e="comment-list"]')) return [emptyList]
      return []
    },
  }
  const location = new URL(origin + '/video/' + id)
  const read = runInNewContext('(' + readDouyin + ')(args)', {
    args: { view: 'detail', cfg: { accountId, keyword, expectedNoteId: id, expectedAuthor: authorId, checkedAvatar: '/test-id' } },
    document, URL, location, innerHeight: 900, innerWidth: 1500,
    getComputedStyle: () => ({ visibility: 'visible', opacity: '1' }),
  })
  assert.equal(read.code, undefined)
  assert.equal(read.author_id, authorId)
  assert.equal(read.ready, true)
})

test('只读巡检 check 不读会话，列表和通知将身份缺失与错号分开',async()=>{
  const {checkInbox}=await import(new URL('../components/ego/dy-inbox.js',import.meta.url).href)
  const f=fixture(),views:string[]=[]
  const page={evaluate:(fn:Function,args:{view:string})=>{views.push(args.view);return f.evaluate(fn,args)},
    waitForFunction:async()=>{},goto:async(url:string)=>{f.location.href=url}}
  const cfg={inbox:true,dryRun:true,accountId,deadline:Date.now()+15000,stopFile:''}
  f.anchor.pathname='/user/'+accountId
  assert.equal((await checkInbox({page:()=>page},cfg)).identity,accountId)
  assert.ok(views.every(v=>v==='identity'||v==='account'))
  for(const view of ['inbox','notices']){
    f.anchor.pathname='/user/self'
    assert.equal(f.read(view,{reviewIdentity:true}).code,'identityUncertain')
    f.anchor.pathname='/user/other'
    assert.equal(f.read(view,{reviewIdentity:true}).code,'accountMismatch')
  }
  await assert.rejects(checkInbox({page:()=>page},cfg),/accountMismatch/)
})
