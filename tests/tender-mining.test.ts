import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeServer } from '../apps/server/api.ts'
import { checkReport, miningGraph, snapshot } from '../apps/server/mining-graph.ts'
import { dailyDirectory } from '../apps/server/tender-daily.ts'
import type { DailyJob } from '../packages/core/tender-daily.ts'
import { emptyTender, type TenderLead } from '../packages/core/tenders.ts'
import {contactParty, type MiningJob} from '../packages/core/tender-mining.ts'

const lead: TenderLead = { ...emptyTender, projectId:'p', id:'a', version:1, updated:4, title:'护栏材料采购公告', code:'S-1',
  projectName:'安全工程', url:'https://example.org/notice', buyer:'养护公司', published:'2026-11-01', kind:'notice',
  contacts:[{ company:'养护公司',role:'采购人',channel:'0591-12345678' }] }
const seeds = [
  snapshot(lead,1),
  snapshot({...lead, id:'b', kind:'candidate',title:'材料候选人公示',candidates:'第一名：山海建设有限公司（报价）',
    agency:'代理中心',published:'2026-11-02',url:'https://example.org/candidate'},2),
  snapshot({...lead, id:'c', code:'S-2',title:'施工协作中标结果', kind:'award', supplier:'施工单位',contacts:[]},3),
  snapshot({...lead, id:'d', code:'S-2',lot:'采购包2',kind:'contract', parties:[{role:'合同乙方',name:'施工单位'}],
    contacts:[{company:'代理中心',role:'代理机构',name:'示例同名',channel:'工作总机'}]},4),
]
const work = { name:'安全工程', refs:[1,2,3,4], note:'施工与材料独立采购，施工标段另见合同。' }
const finding = { ref:1, company:'养护公司', role:'采购人', related:'历史工程', title:'另一份招标公告',
  links:['https://example.org/history'], detail:'另一次采购', level:'verified' }
const job: MiningJob={id:'j',projectId:'p',name:'试验',region:'福建',agent:'挖掘',months:24,created:1,ended:5,state:'done',count:4}
test('工程归组保留采购、标包和阶段，匿名渠道按单位合并，候选人与正式结果分开，外延工程有来源', () => {
  const report=checkReport({summary:'完成',works:[work],findings:[finding]},seeds)
  const a={job,seeds,report}
  const graph=miningGraph([a,{...a,job:{...job,id:'older'}}])
  assert.equal(graph.works.length,2)
  assert.equal(graph.works[0].purchases.length,3)
  assert.deepEqual(graph.works[0].purchases[0].notices.map(n=>n.kind),['notice','candidate'])
  assert.equal(graph.works[1].relatedTo,graph.works[0].id)
  assert.equal(graph.works[1].notes.length,1)
  const buyer=graph.associations.filter(e=>e.company==='养护公司'&&e.contact)
  assert.equal(buyer.length,2)
  assert.equal(new Set(buyer.map(a=>a.contact)).size,1)
  assert.equal(buyer[0].person,'')
  assert.deepEqual(graph.associations.filter(e=>e.company==='山海建设有限公司').map(e=>e.role),['候选人'])
  assert.deepEqual(graph.associations.filter(e=>e.company==='施工单位').map(e=>e.role),['中标方','合同乙方'])
  assert.equal(graph.associations.filter(e=>e.contact&&e.person).length,1)
})
test('按同一公告的参与单位区分客户、代理、候选与中标，职务和其他标包不决定身份',()=>{
  const rows=seeds.map((t,i)=>i===1?{...t,candidates:'第一名：施工单位有限公司'}:
    i===2?{...t,supplier:'施工单位有限公司'}:t)
  const party=(ref:number,company:string,person:string)=>({...finding,ref,company,person,role:'项目经理',related:'',links:[rows[ref-1].url]})
  const report=checkReport({summary:'测试',works:[work],findings:[
    party(1,'养护公司','甲'),party(2,'代理中心','乙'),party(2,'施工单位有限公司','丙'),
    party(3,'施工单位有限公司','丁'),party(4,'施工单位有限公司','戊'),
    {...party(3,'施工单位有限公司','己'),level:'pending'},
    {...party(1,'养护公司','庚'),companyOnly:true},
  ]},rows)
  const g=miningGraph([{job,seeds:rows,report}])
  assert.deepEqual([...'甲乙丙丁戊己庚'].map(name=>g.associations.find(a=>a.person===name)?.party),
    ['buyer','agency','candidate','winner','unknown','unknown','general'])
  assert.equal(contactParty(['采购代理机构项目负责人']),'agency')
  assert.equal(contactParty(['投标人','采购包1成交供应商']),'winner')
  assert.equal(contactParty(['第一中标候选人','投标人']),'candidate')
  assert.equal(contactParty(['采购方','招标代理机构']),'unknown')
  assert.equal(contactParty(['中标方','成交候选人']),'unknown')
  assert.equal(contactParty(['未中标单位','项目经理']),'unknown')
})
test('合并公示保留两个阶段，单位通用渠道及无关案例不进入本工程参与名单',()=>{
  const rows=[seeds[0],{...seeds[1],lot:'全标段',url:seeds[0].url},seeds[2],seeds[3]]
  const report=checkReport({summary:'完成',works:[work],findings:[
    {...finding,related:'',company:'无关单位',role:'采购方'},
    {...finding,related:'',companyOnly:true,role:'入库咨询',person:'示例联系人'},
    {...finding,related:'',company:'实际代理',role:'代理机构',links:[lead.url]},
  ]},rows)
  const g=miningGraph([{job,seeds:rows,report}])
  assert.equal(g.works[0].purchases.length,3)
  assert.equal(g.works[0].purchases[0].notices.length,2)
  assert.equal(g.works[0].purchases[0].lot,'全标段')
  assert.equal(g.associations.find(e=>e.person==='示例联系人')?.work,'')
  assert.ok(g.associations.some(e=>e.company==='实际代理'&&e.work))
  assert.ok(!g.associations.some(e=>e.company==='无关单位'))
  assert.ok(g.works[0].notes.some(n=>n.level==='pending'&&n.detail.includes('未核实与本工程')))
  const patch={...report,omitSeedContacts:[1,2]}
  assert.throws(()=>checkReport(patch,rows))
  assert.throws(()=>checkReport({...patch,omitSeedContacts:[5]},rows,true))
  const inspected=miningGraph([{job,seeds:rows,report:checkReport(patch,rows,true)}])
  assert.ok(!inspected.associations.some(e=>e.company==='养护公司'&&e.channel))
  assert.ok(inspected.associations.some(e=>e.company==='养护公司'&&e.person==='示例联系人'))
  assert.ok(rows[0].contacts?.[0].channel)
})
test('挖掘报告拒绝范围错位、候选冒充中标、跨单位扩展、重复证据、私人手机和未知写指令',()=>{
  for (const refs of [[1],[1,2,2,4],[1,2,3,5]]) assert.throws(()=>checkReport({summary:'测试',works:[{...work,refs}],findings:[]},seeds))
  for (const patch of [{ref:7},{company:'无关公司'}, {role:'中标方',title:'候选人公示'}, {level:'cross',links:[...finding.links,...finding.links]},
    {companyOnly:true},{companyOnly:true,related:'',company:'无关公司'},
    {channel:'13800000000'},{links:['javascript:alert(1)']},{op:'task'}])
    assert.throws(()=>checkReport({summary:'测试',works:[work],findings:[{...finding,...patch}]},seeds))
  assert.equal(snapshot({...lead,contacts:[{channel:'13800000000'}]},1).contacts![0].channel,'')
})
test('公开业务手机和办公地址须关联有据的联系人或单位，手机不得放进摘要或渠道',()=>{
  const contact={...finding,related:'',person:'测试员',mobile:'13000000000',address:'示例路一号',publicBusiness:true}
  const check=(patch:object)=>checkReport({summary:'核实',works:[work],findings:[{...contact,...patch}]},seeds)
  assert.equal(check({}).findings[0].mobile,contact.mobile)
  const group={projectPhones:[contact.mobile],person:'',mobile:''}
  assert.deepEqual(check(group).findings[0].projectPhones,group.projectPhones)
  for(const patch of [{person:'甲'},{companyOnly:true},{publicBusiness:false},{level:'pending'},
    {projectPhones:[contact.mobile,contact.mobile]}])assert.throws(()=>check({...group,...patch}))
  for(const patch of [{publicBusiness:false},{level:'pending'},{level:'conflict'},{company:''},{person:''},{mobile:'0591-00000000'},
    {address:'家庭住址'},{detail:contact.mobile},{channel:contact.mobile},{mobile:'',publicBusiness:false}])assert.throws(()=>check(patch))
})

test('每日推荐仅补全同一批次、同标包已核查的业务联系人，兼容旧版称谓、职务和地址',()=>{
  const contact={...finding,related:'',ref:2,role:'候选单位拟派项目经理',person:'测试员',detail:'公告列养护公司，地址示例市测试路一号，项目联系人测试员'}
  const report=checkReport({summary:'测试',works:[work],findings:[contact,{...contact,ref:3,person:'其他包'},
    {...contact,related:'历史工程',person:'外延'},{...contact,person:'通用',companyOnly:true},
    {...contact,person:'疑点',level:'conflict'}]},seeds)
  const graph=miningGraph([{job,seeds,report}])
  const daily={miningId:job.id,created:6,result:{checked:['alias','b','c'],items:[{leadId:'alias'}]}} as DailyJob
  const read=()=>dailyDirectory(daily,graph,[{id:'alias',ids:['a']}]).contacts.alias.filter(c=>c.person)
  assert.deepEqual(read().map(c=>[c.person,c.position,c.address]),[['测试员','拟派项目经理','示例市测试路一号']])
  daily.result!.checked=['alias','c']
  assert.deepEqual(read(),[])
  daily.result!.checked.push('b')
  daily.miningId='other'
  assert.deepEqual(read(),[])
})

test('同一标包候选公示之后有独立中标结果时取中标方，合并公告中身份冲突时取采购人',()=>{
  const rows=[{...seeds[0],kind:'candidate' as const,candidates:'第一名：山海建设有限公司'},
    {...seeds[1],kind:'award' as const,candidates:'',supplier:'山海建设有限公司'}]
  const report=checkReport({summary:'核对',works:[{...work,refs:[1,2]}],findings:[]},rows)
  const daily={miningId:job.id,created:6,result:{checked:['a','b'],items:[{leadId:'b',stage:'award'}]}} as DailyJob
  const focus=()=>dailyDirectory(daily,miningGraph([{job,seeds:rows,report}])).focus.b
  assert.deepEqual(focus(),{party:'winner',company:'山海建设有限公司',primaryIndex:null,disputed:false})
  rows[1].candidates=rows[0].candidates
  assert.equal(focus().party,'buyer')
  assert.equal(focus().disputed,true)
})

test('中台独立领取、项目隔离、只读快照、停止、结果幂等和跨重启留存，不影响第一轮', async t=>{
  const folder=mkdtempSync(join(tmpdir(),'beacon-mining-test-'))
  const opts={folder,release:folder,password:crypto.randomUUID(),deliveryOnly:true}
  let app=makeServer(opts)
  t.after(()=>app.close())
  let cookie=''
  const post=(path:string,body:object,token='')=>app.inject({method:'POST',url:'/api/'+path,
    headers:token ? {authorization:'Bearer '+token}:{cookie},payload:body})
  const login=async()=>{cookie=String((await post('login',{password:opts.password})).headers['set-cookie']).split(';')[0]}
  const mine=(action:string,data:object,token='')=>post('tenders/mining/'+action,data,token)
  assert.equal((await mine('read',{projectId:'x'})).statusCode,401)
  await login()
  const create=async(name:string)=>(await post('command',{op:'project',project:{name,keywords:['护栏']}})).json().projects[0].id
  const projectId=await create('甲方'), other=await create('乙方')
  const tender={...emptyTender,title:lead.title,url:lead.url,kind:'notice',buyer:lead.buyer,nextStep:'不传输跟进备注'}
  const data=(await post('command',{op:'tender',projectId,tender})).json()
  const seed=data.tenders[0]
  const token='a'.repeat(64)
  const start={projectId,leadIds:[seed.id],name:'首轮',agent:'深度挖掘',months:24,region:'福建',token}
  assert.equal((await mine('start',{...start,projectId:other})).statusCode,400)
  for (const agent of ['招标线索','@xiansuo-zhaobiao'])
    assert.equal((await mine('start',{...start,agent})).statusCode,400)
  assert.equal((await mine('start',start)).statusCode,400)
  const entry=(await post('tenders/intake/read',{projectId})).json().entries[0]
  const approve={projectId,item:{...entry.suggested,id:seed.id,value:'high'},stamp:entry.stamp,revision:0}
  assert.equal((await post('tenders/intake/edit',approve)).statusCode,200)
  const j=(await mine('start',start)).json()
  assert.equal(j.state,'waiting')
  assert.equal((await mine('start',start)).json().id,j.id)
  const agent=(action:string,patch:object={})=>mine('agent',{id:j.id,action,...patch},token)
  assert.equal((await mine('agent',{id:j.id,action:'claim'},'b'.repeat(64))).statusCode,403)
  assert.equal((await agent('report',{report:{}})).statusCode,400)
  assert.equal((await post('command',{op:'tender',projectId,id:seed.id,version:1,tender:{...tender,buyer:'修改后的采购人'}})).statusCode,200)
  const brief=(await agent('claim')).json()
  assert.equal(brief.seeds[0].buyer,'养护公司')
  assert.equal(brief.seeds[0].nextStep,undefined)
  assert.equal(brief.project.accounts,undefined)
  assert.equal((await agent('lookup',{query:'护栏'})).json().notices.length,1)
  const report={summary:'完成',works:[{...work,refs:[1]}],findings:[finding]}
  assert.equal((await agent('report',{report})).json().state,'done')
  assert.equal((await agent('report',{report})).json().state,'done')
  assert.equal((await agent('report',{report:{...report,summary:'覆盖'}})).statusCode,400)
  assert.equal((await agent('claim')).statusCode,400)
  assert.equal((await mine('read',{projectId:other})).json().works.length,0)
  await app.close()
  app=makeServer(opts)
  await login()
  const stored=(await mine('read',{projectId})).json()
  assert.equal(stored.works.length,2)
  assert.equal(JSON.stringify(stored).includes(token),false)
  const scope={projectId,jobId:j.id}
  const review={...scope,version:0,reason:'复核入库公告，仅关联到单位',report:{...report,summary:'复核完成',
    findings:[{...finding,related:'',companyOnly:true,person:'示例称呼',role:'入库咨询'}]}}
  assert.equal((await mine('review',review,token)).statusCode,401)
  assert.equal((await mine('review',{...review,projectId:other})).statusCode,400)
  assert.equal((await mine('review',{...review,report:{...report,works:[work]}})).statusCode,400)
  assert.equal((await mine('review',review)).json().version,1)
  assert.equal((await mine('review',review)).statusCode,400)
  assert.equal((await agent('report',{report})).json().state,'done')
  await app.close()
  app=makeServer(opts)
  await login()
  const reviewed=(await mine('read',scope)).json()
  assert.equal(reviewed.jobs[0].review.version,1)
  assert.equal(reviewed.jobs[0].review.summary,'复核完成')
  assert.equal(reviewed.works.length,1)
  assert.equal(reviewed.associations.filter((e:{work:string})=>!e.work).length,1)
  assert.deepEqual((await mine('read',{...scope,original:true})).json(),stored)
  const t2='b'.repeat(64)
  const changed=(await post('tenders/intake/read',{projectId})).json().entries[0]
  assert.equal(changed.pending,true)
  assert.equal((await mine('start',{...start,token:t2})).statusCode,400)
  assert.equal((await post('tenders/intake/edit',{...approve,revision:1,stamp:changed.stamp})).statusCode,200)
  const next=(await mine('start',{...start,token:t2})).json()
  assert.equal((await mine('stop',{projectId,jobId:next.id})).json().state,'stopped')
  assert.equal((await mine('agent',{id:next.id,action:'claim'},t2)).statusCode,400)
  const state=(await app.inject({url:'/api/state',headers:{cookie}})).json()
  assert.equal(state.tenders[0].buyer,'修改后的采购人')
  assert.equal(state.tenders.length,1)
  assert.equal(state.orders.length,0)
  assert.equal(state.plans.length,0)
})
