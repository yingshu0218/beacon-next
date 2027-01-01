import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore, hash } from '../apps/server/store.ts'
import { makeServer } from '../apps/server/api.ts'
import { sealEvidence, screenshotKey } from '../apps/client/evidence.ts'
import { UploadQueue } from '../apps/client/timing-queue.ts'
import { compareViews, openPhotos } from '../apps/web/platform-incidents.tsx'
import { evidenceUpload, localEvidence, type EvidenceUpload } from '../packages/core/platform-evidence.ts'

const ego=(file:string)=>new URL('../components/ego/'+file+'.js',import.meta.url).href
const {beginEvidence,beforeWrite,finishEvidence,pageRestriction,checkRestrictions}=await import(ego('platform-evidence'))
const {xhsRestriction}=await import(ego('xhs-restriction'))
const folder=()=>mkdtempSync(join(tmpdir(),'beacon-images-'))
const info=()=>({id:crypto.randomUUID(),attempt:crypto.randomUUID(),call:crypto.randomUUID(),op:'follow',at:Date.now()})
const screenshot='/9j/QUJD/9k='
test('抖音五个独立页面读取器均区分反诈提醒、对方限制、本人验证和限频',async()=>{
  const {readDouyin,readDouyinChat,readDouyinProfile}=await import(ego('dy-comments'))
  const {readDouyinSearchPage}=await import(ego('dy-search'))
  const {readDyMutualProfile}=await import(ego('dy-mutual'))
  const location=new URL('https://www.douyin.com/user/uid')
  const box={innerText:'',hidden:false,closest:()=>null,getBoundingClientRect:()=>({left:1,top:1,right:21,bottom:21,width:20,height:20})}
  const document={body:{innerText:''},querySelectorAll:(s:string)=>s.includes('alertdialog')?[box]:[]}
  const input={cfg:{expectedUserId:'uid'},target:'uid',view:'risk'}
  const world={document,location,input,URL,innerWidth:300,innerHeight:300,getComputedStyle:()=>({opacity:'1',visibility:'visible'})}
  for(const fn of [readDouyin,readDouyinChat,readDouyinProfile,readDouyinSearchPage,readDyMutualProfile]){
    const risk=(text:string,hidden=false)=>{
      Object.assign(box,{innerText:text,hidden})
      return runInNewContext('('+fn+')(input)',world)?.code==='loginOrVerification'
    }
    for(const text of ['不要把验证码告诉别人','请勿向陌生人提供验证码','防诈提醒，请勿输入验证码','对方操作频繁，暂时无法接收消息']){
      assert.equal(risk(text),false,fn.name+text)
      assert.ok(risk(text+'。请输入验证码'),fn.name+text)
      assert.ok(risk(text+'。操作频繁'),fn.name+text)
    }
    assert.ok(!risk('安全验证',true))
  }
})
test('小红书互关身份入口区分技术故障、目标限制和真实平台告警',async()=>{
  const {ACTIONS}=await import(ego('xhs-actions'))
  const page={url:async()=>'https://www.xiaohongshu.com/explore',title:async()=>''}
  for(const [toast,code] of [['加载失败，请稍后再试','NETWORK_ERROR'],['系统繁忙，请稍后再试','NETWORK_ERROR'],
    ['对方暂时无法接收消息，请稍后再试','restrictedTarget'],['该用户已将你拉黑，请稍后再试','restrictedTarget'],
    ['该用户已将你拉黑，请稍后再试。操作频繁','RATE_LIMITED'],['系统繁忙，操作频繁','RATE_LIMITED'],
    ['对方暂时无法接收消息，请稍后再试。请输入验证码','RISK_CONTROL']]){
    const res=await ACTIONS.mutual_user({...page,evaluate:async()=>({toast,bodyText:'',readyState:'complete'})},
      {step:'check'},{human:{profiles:{browse:{}}},stopped:async()=>false})
    assert.equal(res.code,code,toast)
  }
})
test('双平台目标页为空白或浏览器错误只读回查，真实跨站和接管仍阻断',async()=>{
  const {ACTIONS}=await import(ego('xhs-actions'))
  const {douyinMutual}=await import(ego('dy-mutual'))
  await Promise.all([false,true].map(async xhs=>{
    const origin=xhs?'https://www.xiaohongshu.com':'https://www.douyin.com'
    const main={label:'p1',openedBy:'agent',spaceId:'s',url:async()=>origin+'/'}
    let url='',reads=0
    const home={...main,label:'p2',url:async()=>{reads++;return url},title:async()=>'',evaluate:async()=>({})}
    const task={spaceId:'s',page:()=>main,pages:async()=>[main,home]}
    for(const op of ['leave_home','verify_follow']){
      const args={label:'p2',target:'uid',keyword:'test'}
      const read=async()=>xhs?(await ACTIONS.mutual_user(main,{step:op,...args},{task,selfUserId:'me',human:{profiles:{browse:{}}},stopped:async()=>false})).code:
        douyinMutual(task,{op,...args}).catch((e:Error)=>e.message)
      for(url of ['about:blank','chrome-error://chromewebdata/']){
        reads=0
        assert.equal(await read(),'targetPageMissing')
        assert.equal(reads,3)
      }
      url='https://example.org/'
      assert.equal(await read(),'wrongSite')
      home.openedBy='unknown'
      assert.match(await read(),/space_?unavailable/i)
      home.openedBy='agent'
    }
  }))
})
const title='账号封禁说明\n因违反社区公约，目前账号处于封禁状态，请使用小红书 APP 进行申诉。'
function site(xhs:boolean) {
  const origin=xhs?'https://www.xiaohongshu.com':'https://www.douyin.com'
  const location={origin,pathname:'/user/profile/private'}
  const state={popup:false,text:title,body:'',covered:false,opacity:'1',offscreen:false,article:false,fail:false,shots:0}
  const box:any={closest:()=>state.article?{}:null,contains:()=>false,getAttribute:()=>null,matches:()=>false,
    getBoundingClientRect:()=>({left:10,top:20,right:300,bottom:200,...(state.offscreen?{left:1000,right:1500}:{})}),
    querySelectorAll:()=>[],get childNodes(){return [{nodeType:3,textContent:state.text}]}}
  const document={body:{get innerText(){return state.body}},elementFromPoint:()=>state.covered?{}:box,
    querySelectorAll:(q:string)=>state.popup && q.includes('alertdialog')?[box]:[]}
  const evaluate=async(fn:Function,input:unknown)=>runInNewContext('('+fn+')(input)',{
    location,document,input,innerWidth:900,innerHeight:600,window:{scrollX:0,scrollY:0},
    getComputedStyle:()=>({display:'block',opacity:state.opacity,visibility:'visible'})})
  const page={spaceId:'s',label:'p2',openedBy:'agent',evaluate,url:async()=>origin+location.pathname,
    cdp:async(method:string)=>{assert.equal(method,'Page.captureScreenshot');state.shots++;if(state.fail)throw Error('unavailable');return {data:screenshot}}}
  return {page,state,location,space:{spaceId:'s',pages:async()=>[page]},cfg:{mutual:xhs,op:'follow',label:'p2',evidence:true},
    inspect:()=>evaluate(xhsRestriction,{inspect:true,origin})}
}
test('小红书互关从页面目录获取有归属的主标签，快捷引用缺字段不代替目录核验',async()=>{
  const {managedPrimary,primaryNavigationIssue}=await import(ego('platform-evidence'))
  const shortcut={label:'p1',spaceId:82},owned={...shortcut,openedBy:'agent',url:async()=>'https://www.xiaohongshu.com/'}
  let pages=[owned]
  const task={spaceId:82,page:()=>shortcut,pages:async()=>pages}
  const page=await managedPrimary(task)
  assert.equal(page,owned)
  assert.equal(await primaryNavigationIssue(task,page),undefined)
  for(pages of [[],[owned,owned],[{...owned,spaceId:83}],[{...owned,openedBy:'unknown'}],[{...owned,openedBy:'user'}]]){
    assert.equal(await managedPrimary(task),undefined)
    assert.equal(await primaryNavigationIssue(task,page),'spaceUnavailable')
  }
})
test('小红书旧标签读失败有限复查，保留只读补证、写入保护及后续标签验证',async()=>{
  const {primaryNavigationIssue}=await import(ego('platform-evidence'))
  const cur=site(true),risk=site(true),p1={...cur.page,label:'p1'}
  risk.page.label='p4'
  let calls=0
  const old={...cur.page,label:'p3',evaluate:async()=>{throw Error(++calls%2?'Execution context was destroyed':'Protocol timeout')}}
  const task={spaceId:'s',pages:async()=>[p1,cur.page,old,risk.page]}
  for(const step of ['read_chat','verify_follow','leave_home','open_chat','open_home','search_batch','message','follow_home']){
    calls=0
    risk.state.popup=false
    await beginEvidence({...cur.cfg,op:'mutual_user',step},task)
    assert.equal(await checkRestrictions(task),['message','follow_home'].includes(step)?'NETWORK_ERROR':undefined,step)
    assert.equal(calls,2)
    risk.state.popup=true
    risk.state.text='请输入验证码'
    assert.equal(await checkRestrictions(task),'platformVerification')
    await finishEvidence({ok:false})
  }
  assert.equal(await primaryNavigationIssue(task,p1),undefined)
  for(const url of ['about:blank','chrome-error://chromewebdata/','https://example.org/']){
    p1.url=async()=>url
    assert.equal(await primaryNavigationIssue(task,p1),url.startsWith('https')?'wrongSite':'NETWORK_ERROR')
  }
  p1.openedBy='unknown'
  assert.equal(await primaryNavigationIssue(task,p1),'spaceUnavailable')
})
test('小红书综合搜索和作品八个只读入口按实际 op 隔离旧页，不绕过当前页、主标签、接管和写前风险',async()=>{
  const p1=site(true),cur=site(true),old=site(true)
  p1.page.label='p1'
  old.page.label='p3'
  const task={spaceId:'s',pages:async()=>[p1.page,cur.page,old.page]}
  const probe=async(opts:Record<string,string>)=>{
    await beginEvidence({...cur.cfg,...opts},task)
    try{return await checkRestrictions(task)}finally{await finishEvidence({ok:false})}
  }
  for(const reason of ['Execution context was destroyed','Protocol timeout']){
    let calls=0
    old.page.evaluate=async()=>{calls++;throw Error(reason)}
    old.page.url=async()=>{throw Error(reason)}
    for(const op of ['search','list_notes','scroll_results','open_note','read_comments','scroll_comments','expand_replies','close_note']){
      calls=0
      assert.equal(await probe({op,label:'p1'}),undefined,op)
      assert.equal(calls,2)
    }
    for(const op of ['message','follow_home','reply_comment','unknown'])assert.equal(await probe({op,step:'scan'}),'NETWORK_ERROR')
    assert.equal(await probe({op:'open_note',label:'p3'}),'NETWORK_ERROR')
    assert.equal(await probe({op:'mutual_user',step:'read_chat',label:'p3',chatLabel:'p2'}),'NETWORK_ERROR')
    const original=p1.page.evaluate
    p1.page.evaluate=old.page.evaluate
    assert.equal(await probe({op:'read_comments'}),'NETWORK_ERROR')
    p1.page.evaluate=original
  }
  cur.page.openedBy='unknown'
  assert.equal(await probe({op:'read_comments'}),'spaceUnavailable')
})
test('抖音收件人隐私拒收不进异常队列，同时出现验证时仍上报',async()=>{
  const {page,state,space,cfg}=site(false)
  const result={ok:true,rejected:true,code:'recipientRejected',skip:'对方仅接收其关注用户的私信'}
  await beginEvidence({...cfg,mutualPreview:true,op:'message'},space)
  assert.equal((await finishEvidence({...result})).__evidence,undefined)
  await beginEvidence({...cfg,mutualPreview:true,op:'message'},space)
  state.popup=true
  state.text='请输入验证码'
  assert.equal(await pageRestriction(page),'platformVerification')
  assert.equal((await finishEvidence({...result})).__evidence.code,'platformVerification')
})
for(const xhs of [true,false]){
  const platform=xhs?'小红书':'抖音'
  test(platform+' 旧标签中的反诈提醒或对方限制不阻断新用户，实际验证和混合告警仍拦截',async()=>{
    const cur=site(xhs),old=site(xhs)
    cur.page.label='p1'
    const task={spaceId:'s',pages:async()=>[cur.page,old.page]}
    const cfg={...cur.cfg,label:'p1',mutualPreview:!xhs}
    old.state.popup=true
    for(const [text,expected] of [
      ['谨防诈骗，请勿向任何人泄露验证码',undefined],
      ['请勿向陌生人提供验证码',undefined],
      ['不要把验证码告诉别人',undefined],
      ['平台提醒：任何索要验证码的都是诈骗',undefined],
      ['防诈提醒，请勿输入验证码',undefined],
      ['请勿向陌生人提供验证码。请输入短信验证码','platformVerification'],
      ['不要把验证码告诉别人，操作频繁','rateLimit'],
      ['对方账号已被封禁，您暂时无法向其发送消息',undefined],
      ['该用户已被禁言，您暂时无法与其互动',undefined],
      ['对方操作频繁，暂时无法接收消息',undefined],
      ['对方暂时无法接收消息，请稍后再试',undefined],
      ['请输入验证码','platformVerification'],
      ['该用户已被禁言，您的账号已被封禁','restrictedUnknown'],
      ['对方操作频繁，暂时无法接收消息。操作频繁','restrictedUnknown'],
      ['一天最多可以和10个未关注自己的人打招呼哦～','greetingLimit']
    ] as const) {
      old.state.text=text
      await beginEvidence(cfg,task)
      assert.equal(await checkRestrictions(task),expected,text)
      const out=await finishEvidence({ok:true,verified:true})
      assert.equal(out.platformAlert,expected,text)
    }
  })
  test(platform+' 正文、完全透明、屏外、遮挡和文章内的内容均不能判为限制',async()=>{
    const {state,inspect}=site(xhs)
    state.body=title
    assert.equal((await inspect()).hint,true)
    for(const change of [{opacity:'0'},{offscreen:true},{covered:true},{article:true}]){
      Object.assign(state,{popup:true,opacity:'1',offscreen:false,covered:false,article:false},change)
      const v=await inspect()
      assert.equal(v.restriction,undefined)
      assert.equal(v.popup,'none')
    }
    state.article=false
    assert.equal((await inspect()).restriction,'restrictedUnknown')
    state.text='您的账号已被处罚，请申诉'
    assert.equal((await inspect()).restriction,'restrictedSelf')
    state.text='该用户已被封禁'
    assert.equal((await inspect()).restriction,'restrictedTarget')
  })
  test(platform+' 同页写入前后对比，瞬时弹窗留证，已确认回执不得被覆盖',async()=>{
    const {page,state,space,cfg}=site(xhs)
    await beginEvidence(cfg,space)
    await beforeWrite(page)
    state.popup=true
    assert.equal(await pageRestriction(page),'restrictedUnknown')
    state.popup=false
    const result=await finishEvidence({ok:true,after:'followed'})
    assert.equal(result.platformAlert,'restrictedUnknown')
    assert.equal(result.ok,true)
    const data=localEvidence.parse(result.__evidence)
    assert.equal(data.before?.popup,'none')
    assert.equal(data.after?.popup,'dialog')
    assert.equal(data.samePage,true)
    assert.doesNotMatch(JSON.stringify(data),/private|申诉/)
    const root=folder(),row=sealEvidence(root,info(),data)
    assert.match(compareViews(row),/新增/)
    assert.deepEqual(row.images,['before','after'])
    assert.ok(!JSON.stringify(row).includes(screenshot))
    const key=screenshotKey(root,row.id).toString('base64')
    assert.deepEqual(await openPhotos(row,row.sealed!,key),{before:screenshot,after:screenshot})
    await assert.rejects(openPhotos({...row,call:crypto.randomUUID()},row.sealed!,key))
    await assert.rejects(openPhotos(row,row.sealed!,Buffer.alloc(32).toString('base64')))
  })
}
test('正常操作释放基线，已有提示只保存一次，跨页不直接归因，拍摄失败仍保留记录',async()=>{
  const {cfg,state,space,location,page}=site(true)
  await beginEvidence(cfg,space)
  assert.deepEqual(await finishEvidence({ok:true}),{ok:true})
  state.popup=true
  assert.equal(await beginEvidence(cfg,space),'restrictedUnknown')
  const prior=(await finishEvidence({ok:false})).__evidence
  assert.equal(prior.stage,'before')
  assert.equal(prior.after,undefined)
  state.popup=false
  await beginEvidence(cfg,space)
  state.fail=true
  location.pathname='/user/profile/other'
  const data=localEvidence.parse((await finishEvidence({ok:false,code:'followReverted'})).__evidence)
  assert.equal(data.after?.missing,'capture')
  assert.equal(data.samePage,false)
  assert.match(compareViews(sealEvidence(folder(),info(),data)),/不能直接归因/)
  const shots=state.shots
  page.openedBy='unknown'
  await beginEvidence(cfg,space)
  await finishEvidence({ok:false})
  assert.equal(state.shots,shots)
})
test('已确认的留言、开聊和上架遇到操作频繁提示时保留回执并附带告警',async()=>{
  for(const result of [{posted:true},{greeted:true},{verified:true},{code:'SUBMITTED'}]){
    const {cfg,state,space,page}=site(false)
    await beginEvidence({...cfg,monitorKind:'dy_comment'},space)
    await beforeWrite(page)
    state.popup=true
    state.text='操作频繁'
    const final=await finishEvidence({ok:true,...result})
    assert.equal(final.platformAlert,'rateLimit')
    assert.equal(final.ok,true)
    assert.ok(localEvidence.parse(final.__evidence).after?.image)
  }
})
test('断网重传加密包，按原轮次与设备核实，列表不含截图，重复上传幂等',async t=>{
  const root=folder(),db=openStore(root,true),meta=info(),token=crypto.randomUUID()
  const {cfg,space}=site(false)
  await beginEvidence(cfg,space)
  const packet=sealEvidence(root,meta,localEvidence.parse((await finishEvidence({ok:false,code:'followReverted'})).__evidence))
  const offline=new UploadQueue<EvidenceUpload>(()=>root,async()=>{throw Error('offline')},()=>{},'photos',evidenceUpload,b=>b.call,'截图')
  offline.add(packet)
  await offline.flush()
  assert.ok(!readFileSync(join(root,'photos',readdirSync(join(root,'photos'))[0]),'utf8').includes(screenshot))
  const templates=['dy_leads','dy_comment','xhs_leads','post','screen','chat','tender_research'].map(kind=>({...info(),kind}))
  db.tx(s=>{
    s.credentials[hash(token)]='local'
    s.credentials[hash('other')]='foreign'
    for (const {id,attempt,kind} of templates)
      s.state.orders.push({id,protocol:2,status:'done',stats:{},task:{kind},attempts:[{id:attempt,deviceId:'local',manual:{phase:'done'}}]} as any)
    s.state.orders.push({id:meta.id,protocol:2,status:'done',stats:{},task:{kind:'dy_mutual'},attempts:[{id:meta.attempt,deviceId:'local',manual:{phase:'done'}}]} as any)
  })
  db.close()
  const password=crypto.randomUUID(),server=makeServer({folder:root,release:root,password,deliveryOnly:true})
  t.after(()=>server.close())
  const post=(path:string,payload:object,credential:string=token,cookie='')=>server.inject({method:'POST',url:'/api/'+path,
    headers:{authorization:'Bearer '+credential,cookie},payload})
  const upload='device/task/incidents'
  assert.equal((await post(upload,packet,'other')).statusCode,400)
  assert.equal((await post(upload,{...packet,attempt:crypto.randomUUID()})).statusCode,400)
  assert.equal((await post(upload,{...packet,untrusted:'text'})).statusCode,400)
  const retry=new UploadQueue<EvidenceUpload>(()=>root,async b=>{assert.equal((await post(upload,b)).statusCode,200)},()=>{},'photos',evidenceUpload,b=>b.call,'截图')
  await retry.flush()
  assert.equal(readdirSync(join(root,'photos')).length,0)
  assert.equal((await post(upload,packet)).statusCode,200)
  const {id,attempt,call}=meta
  const cookie=String((await post('login',{password})).headers['set-cookie']).split(';')[0]
  assert.equal((await post('orders/incident-photos',{id,attempt,call})).statusCode,401)
  for(const {kind,id,attempt,call} of templates){
    const op=kind==='tender_research'?'tender.read':'observe'
    const batch={id,attempt,call,op,part:0,start:10,end:11,status:'error',steps:[]}
    assert.equal((await post('device/task/times',batch)).statusCode,200)
    assert.deepEqual((await post('orders/times',{id},'',cookie)).json().rows,[batch])
    const shot=sealEvidence(root,{id,attempt,call,op,at:12},{code:'platformError',stage:'before',
      before:{...packet.before!,image:screenshot}})
    if(kind==='tender_research') {
      assert.equal((await post(upload,shot)).statusCode,400)
      assert.equal((await post(upload,{id,attempt,call,op,at:12,code:'tenderFailed',stage:'unavailable',images:[]})).statusCode,200)
    } else {
      assert.equal((await post(upload,shot)).statusCode,200)
      assert.equal((await post('orders/incident-photos',{id,attempt,call},'',cookie)).json().sealed,shot.sealed)
    }
    assert.equal((await post('orders/incidents',{id},'',cookie)).json().rows[0].call,call)
  }
  const list=await post('orders/incidents',{id},'',cookie)
  assert.equal(list.json().rows.length,1)
  assert.ok(!list.body.includes('sealed'))
  assert.equal((await post('orders/incident-photos',{id,attempt,call},'',cookie)).json().sealed,packet.sealed)
  assert.equal((await post('orders/incident-photos',{id,attempt,call:crypto.randomUUID()},'',cookie)).statusCode,404)
})

test('业务容器正文不参与浮层归因，内部独立限制、验证、登录、限频优先于单人提示',async()=>{
  const {page,space,cfg}=site(true)
  for(const business of ['#noteContainer','[data-e2e="video-detail"]','[data-e2e="im-dialog"]','.search-result-card','[data-e2e="user-info"]']){
    let nodes:any[]=[]
    const box=(text:string,kind:string,parentElement?:any)=>{
      const x=10+nodes.length*100
      const el:any={parentElement,childNodes:[{nodeType:3,textContent:text}],getAttribute:()=>null,
        matches:(q:string)=>q.includes(kind),closest:(q:string)=>el.matches(q)?el:parentElement?.closest(q),
        contains:(other:any)=>other===el||other?.parentElement===el,
        getBoundingClientRect:()=>({left:x,right:x+60,top:10,bottom:50}),
        querySelectorAll:()=>nodes.filter(n=>n.parentElement===el)}
      nodes.push(el)
      return el
    }
    const doc={body:{innerText:'账号封禁说明'},querySelectorAll:(s:string)=>s.includes('alertdialog')?nodes:[],
      elementFromPoint:(x:number)=>nodes.find(n=>n.getBoundingClientRect().left===x-30)}
    page.evaluate=async(fn:Function,input:unknown)=>runInNewContext('('+fn+')(input)',{input,document:doc,innerWidth:800,innerHeight:600,
      location:new URL('https://www.xiaohongshu.com/user/profile/private'),window:{},getComputedStyle:()=>({opacity:'1'})})
    const root=box('请输入验证码',business)
    const run=async()=>{
      const result=await beginEvidence(cfg,space)
      await finishEvidence({ok:false})
      return result
    }
    assert.equal(await run(),undefined)
    const target=box('对方账号已被封禁','[role="dialog"]',root)
    assert.equal(await run(),'restrictedTarget')
    for(const [message,code] of [['您的账号已被封禁','restrictedSelf'],['请先登录','platformLogin'],
      ['操作频繁','rateLimit'],['请输入验证码','platformVerification']]){
      nodes=[root,target]
      box(message,'[role="alert"]',target)
      assert.equal(await run(),code)
    }
  }
})
