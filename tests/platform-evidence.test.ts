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
      ['对方账号已被封禁，您暂时无法向其发送消息',undefined],
      ['该用户已被禁言，您暂时无法与其互动',undefined],
      ['对方操作频繁，暂时无法接收消息',undefined],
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
