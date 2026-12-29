import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {makeServer} from '../apps/server/api.ts'
import {localDay} from '../packages/core/tender-daily.ts'
import {duplicateTender,emptyTender} from '../packages/core/tenders.ts'
import {prepareFiles} from '../apps/server/tender-files.ts'

test('同日同地址的两版更正分别留档',()=>{
  const a={...emptyTender,kind:'change' as const,projectId:'a',id:'1',version:1,updated:1,title:'安全工程补遗书01',
    published:'2026-12-01',url:'https://example.org/change'}
  const b={...a,id:'2',title:'安全工程补遗书02'}
  assert.equal(duplicateTender(a,b),false)
  assert.equal(prepareFiles([a,b],new Map(),new Map(),[]).length,2)
})

test('采购岗位分离，原报对账，挖掘批次可追溯，按日推荐与反馈不触发派单',async t=>{
  assert.equal(localDay(undefined,Date.parse('2026-12-31T18:00Z')),'2027-01-01')
  const folder=mkdtempSync(join(tmpdir(),'beacon-daily-'))
  const opts={folder,release:folder,password:crypto.randomUUID(),deliveryOnly:true}
  let app=makeServer(opts),cookie=''
  t.after(()=>app.close())
  const call=async(path:string,payload:object,token='',code=200)=>{
    const res=await app.inject({method:'POST',url:'/api/'+(path==='command'||path==='login'?path:'tenders/'+path),
      headers:token?{authorization:'Bearer '+token}:{cookie},payload})
    assert.equal(res.statusCode,code,path+' '+res.body.slice(0,200))
    if(path==='login')cookie=String(res.headers['set-cookie']).split(';')[0]
    return res.json()
  }
  await call('daily/read',{projectId:'test'},'',401)
  await call('login',{password:opts.password})
  const project=async(name:string)=>(await call('command',{op:'project',project:{name,keywords:['护栏']}})).projects[0].id
  const projectId=await project('福建'),other=await project('其他')
  const key=(n:string)=>n.repeat(64)
  const worker={agent:'采购线索采集',executor:'Hermes',profile:'xiansuo-zhaobiao',scope:'福建',token:key('a')}
  const begin={projectId,name:'隔离采集',stage:'collect',workers:[worker]}
  const [collect]=await call('intake/start',begin)
  const send=(id:string,k:string,action:string,extra={},code=200)=>call('intake/agent',{id,action,...extra},key(k),code)
  await send(collect.id,'a','claim')
  const row={title:'滨海工程采购公告',kind:'notice',published:'2026-12-01',scope:'护栏',buyer:'建设中心',code:'QA-0001',lot:'包1',url:'https://example.org/one'}
  await send(collect.id,'a','collect',{seq:1,done:true,rows:[row,{...row,source:'第二站'},{...row,lot:'包2'}]})
  const sort={...begin,stage:'sort',source:collect.id,workers:[{...worker,profile:'caigou-zhengli',agent:'采购线索整理',token:key('b')}]}
  await call('intake/start',{...sort,workers:[{...worker,token:key('e')}]},'',400)
  const [j]=await call('intake/start',sort)
  const {items}=await send(j.id,'b','claim')
  assert.equal(items.length,2)
  const answers=items.map((f:any)=>({id:f.id,group:'滨海工程',rawIds:f.originals.map((r:any)=>r.serial),primary:f.originals[0].serial,
    links:[row.url],investigate:'查承接单位',value:'high',relevant:true,reason:'护栏工程'}))
  for(const change of [{rawIds:[]},{links:['https://example.org/unrelated']},{primary:999},{investigate:''}])
    await send(j.id,'b','sort',{items:[{...answers[0],...change},answers[1]]},400)
  const done=await send(j.id,'b','sort',{items:answers})
  assert.deepEqual(done,await send(j.id,'b','status'))
  assert.deepEqual(done,await send(j.id,'b','sort',{items:answers}))
  assert.equal(done.receipt.duplicates,1)
  assert.equal(done.receipt.raw,3)
  assert.equal(done.receipt.groups,1)
  const id=answers[0].id
  const mine={projectId,leadIds:[id],name:'隔离深挖',agent:'采购线索深度挖掘',profile:'xiansuowajue',token:key('c'),months:12,region:'福建'}
  await call('mining/start',{...mine,agent:'采购业务参谋'},'',400)
  const mining=await call('mining/start',mine)
  const mineInput=await call('mining/agent',{id:mining.id,action:'claim'},key('c'))
  assert.equal(mineInput.seeds[0].triage.investigate,'查承接单位')
  const url='https://example.org/result'
  const report={summary:'已成交',works:[{name:'滨海工程',note:'核对工程',refs:[1]}],
    findings:[{ref:1,level:'verified',company:'工程公司',role:'中标单位',title:'滨海工程 QA-0001 中标结果公告',links:[url],detail:'已中标',
      person:'测试员',position:'项目经理',address:'示例路一号项目部',mobile:'13000000000',publicBusiness:true}]}
  await call('mining/agent',{id:mining.id,action:'report',report},key('c'))
  const day={date:'2026-12-29',projectId}
  const req={...day,profile:'zhaobiaomanage',miningId:mining.id,token:key('d')}
  for(const bad of [{projectId:other},{profile:'caigou-zhengli'},{date:'2026-02-30'},{zone:'xx/no'},{leadIds:[answers[1].id]}])
    await call('daily/start',{...req,...bad},'',400)
  const job=await call('daily/start',req)
  assert.equal(job.zone,'Asia/Shanghai')
  assert.equal((await call('daily/start',req)).id,job.id)
  await call('daily/start',{...req,token:key('1')},'',400)
  const run=(action:string,report?:object,code=200)=>call('daily/agent',{id:job.id,action,report},key('d'),code)
  await call('daily/agent',{id:job.id,action:'claim'},key('c'),403)
  const brief=await run('claim')
  assert.deepEqual(brief,await run('claim'))
  assert.equal(brief.rows.length,1)
  assert.ok(brief.rows[0].links.includes(url))
  const a={leadId:id,priority:'now',change:'已中标',whyToday:'即将开工',target:'先问代理机构',angle:'护栏安装',stage:'award',
    next:'核实供应计划',timing:'工期待核实',links:[url],unknowns:'供货安排'}
  const answer={outcome:'recommended',summary:'今日重点',checked:[id],items:[a]}
  for(const invalid of [{checked:[]},{outcome:'none'},{items:[a,a]},{items:[{...a,links:[]}]},
    {items:[{...a,rawIds:[answers[1].primary]}]},{items:[{...a,links:[row.url]}]},{items:[{...a,stage:'contract'}]},
    {items:[{...a,leadId:answers[1].id}]},{items:[{...a,next:'评估我方资质'}]}])
    await run('report',{...answer,...invalid},400)
  const result=await run('report',answer)
  assert.equal(result.result.items[0].lot,items[0].data.lot)
  assert.deepEqual(result,await run('report',answer))
  await run('report',{...answer,summary:'覆盖'},400)
  assert.deepEqual(result,await run('status'))
  const follow={projectId,jobId:job.id,leadId:id,key:'feedback',kind:'later',note:'等待确认',nextDate:'2027-01-01'}
  await call('daily/feedback',{...follow,projectId:other},'',400)
  const entry=await call('daily/feedback',follow)
  assert.deepEqual(entry,await call('daily/feedback',follow))
  await app.close()
  app=makeServer(opts)
  await call('login',{password:opts.password})
  const view=await call('daily/read',day)
  assert.deepEqual(view.feedback,[entry])
  assert.deepEqual(view.jobs[0],result)
  assert.deepEqual(view.focus[job.id][id],{party:'winner',company:'工程公司',primaryIndex:0,disputed:false})
  assert.deepEqual(view.contacts[job.id][id],[{company:'工程公司',role:'中标单位',party:'winner',person:'测试员',position:'项目经理',
    mobile:'13000000000',address:'示例路一号项目部',channel:'',department:'',links:[url]}])
  assert.equal((await call('daily/read',{...day,zone:'UTC'})).jobs.length,0)
  const fresh=await call('mining/start',{...mine,token:key('2')})
  const attach={projectId,jobId:job.id,miningId:fresh.id,version:1}
  await call('daily/contacts',attach,'',400)
  await call('mining/agent',{id:fresh.id,action:'claim'},key('2'))
  await call('mining/agent',{id:fresh.id,action:'report',report},key('2'))
  await call('daily/contacts',attach,'',400)
  const shared={...report.findings[0],person:'',position:'',mobile:'',projectPhones:['13000000001','13000000002']}
  const review={projectId,jobId:fresh.id,version:0,reason:'核实共用手机',report:{...report,findings:[shared]}}
  await call('mining/review',review)
  assert.deepEqual((await call('daily/read',day)).contacts,view.contacts)
  for(const bad of [{version:2},{projectId:other},{miningId:mining.id}])await call('daily/contacts',{...attach,...bad},'',400)
  const source=await call('daily/contacts',attach)
  assert.deepEqual(await call('daily/contacts',attach),source)
  await call('mining/review',{...review,version:1,report})
  const updated=await call('daily/read',day)
  assert.deepEqual(updated.jobs,view.jobs)
  assert.deepEqual(updated.feedback,view.feedback)
  assert.deepEqual(updated.contactSources[job.id],source)
  assert.deepEqual(updated.contacts[job.id][id][0].projectPhones,shared.projectPhones)
  assert.equal(updated.contacts[job.id][id][0].mobile,'')
  const next={...req,date:'2026-12-30',token:key('e')}
  const second=await call('daily/start',next)
  const input=await call('daily/agent',{id:second.id,action:'claim'},next.token)
  assert.equal(input.previous.items[0].target,a.target)
  assert.deepEqual(input.feedback,[entry])
  await call('daily/agent',{id:second.id,action:'report',report:answer},next.token,400)
  const none={outcome:'none',summary:'已核查，暂无进展',items:[],checked:[id]}
  await call('daily/agent',{id:second.id,action:'report',report:none},next.token)
  const empty=await call('daily/start',{...req,projectId:other,miningId:undefined,token:key('f')})
  await call('daily/agent',{id:empty.id,action:'claim'},key('f'))
  const payload={id:empty.id,action:'report',report:{...none,checked:[]}}
  await call('daily/agent',payload,key('f'),400)
  const missing=await call('daily/agent',{...payload,report:{...payload.report,outcome:'unavailable',summary:'空范围'}},key('f'))
  assert.equal(missing.result.outcome,'unavailable')
  const state=(await app.inject({url:'/api/state',headers:{cookie}})).json()
  assert.equal(state.orders.length+state.plans.length,0)
})
