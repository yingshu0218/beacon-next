import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeServer } from '../apps/server/api.ts'
import { prepareFiles } from '../apps/server/tender-files.ts'
import { emptyTender, type TenderLead } from '../packages/core/tenders.ts'

const common={title:'沿海交安工程采购公告',kind:'notice',projectName:'沿海交安工程',code:'HW01',buyer:'建设中心',url:'https://example.org/doc',published:'2026-12-01'} as const
test('按公告、标包及采购编号区分，合并公示保留阶段，项目名称和日期不兼容时不误并',()=>{
  const row=(i:number,change:Partial<TenderLead>):TenderLead=>({...emptyTender,...common,id:String(i),projectId:'p',updated:i,version:1,...change})
  const entries=prepareFiles([row(1,{kind:'award'}),row(2,{kind:'candidate',lot:'全标段'}),row(3,{lot:'包1'}),
    row(4,{lot:'包2'}),row(5,{code:'HW02'}),row(6,{published:'2026-12-03'}),row(7,{title:'其他公告',projectName:'其他项目'})],new Map(),new Map(),[])
  assert.equal(entries.length,6)
  assert.deepEqual(entries[0].stages,['award','candidate'])
  assert.equal(entries[0].ids.length,2)
})
test('独立采集、并发重叠与增量整理，过期版本、错项目及越权回传均拒绝，保留原报、人工结论和历史',async t=>{
  const folder=mkdtempSync(join(tmpdir(),'beacon-intake-test-'))
  const opts={folder,release:folder,password:crypto.randomUUID(),deliveryOnly:true}
  let app=makeServer(opts)
  t.after(()=>app.close())
  let cookie=''
  const post=(path:string,payload:object,token='')=>app.inject({method:'POST',url:'/api/'+path,payload,
    headers:token?{authorization:'Bearer '+token}:{cookie}})
  const login=async()=>{cookie=String((await post('login',{password:opts.password})).headers['set-cookie']).split(';')[0]}
  const call=(path:string,payload:object,token='')=>post('tenders/intake/'+path,payload,token)
  assert.equal((await call('read',{projectId:'x'})).statusCode,401)
  await login()
  const create=async(name:string)=>(await post('command',{op:'project',project:{name,keywords:['交安']}})).json().projects[0].id
  const projectId=await create('沿海'),another=await create('其他')
  const read=async()=>(await call('read',{projectId})).json()
  const worker=(n:string,agent='整理岗')=>({token:n.repeat(64),agent,executor:n==='b'?'DSH':'Hermes',scope:'沿海'})
  const team=[worker('a','采集甲'),worker('b','采集乙')]
  const req={projectId,stage:'collect',name:'广泛采集',fields:['材质'],workers:team}
  const jobs=(await call('start',req)).json()
  assert.equal(jobs.length,2)
  assert.deepEqual((await call('start',req)).json(),jobs)
  assert.equal(jobs[0].batch,jobs[1].batch)
  const send=(id:string,k:string,body:object)=>call('agent',{id,...body},k.repeat(64))
  const claim=(id:string,k:string)=>send(id,k,{action:'claim'})
  const [a,b]=jobs.map((j:{id:string})=>j.id)
  assert.equal((await claim(a,'b')).statusCode,403)
  const first=(await claim(a,'a')).json(),second=(await claim(b,'b')).json()
  assert.deepEqual(first.template,second.template)
  assert.deepEqual(first.template.extraFields,['材质'])
  const submit=(seq:number,rows:object[],done=true)=>({action:'collect',seq,rows,done})
  const one=submit(1,[{...common,amount:'20万',source:'平台甲'}])
  const two=submit(1,[{...common,url:common.url+'?utm_source=bb',amount:'30万',source:'平台乙',agency:'乙代理',extras:[{name:'材质',value:'合金'}]}],false)
  assert.equal((await send(a,'a',submit(2,[]))).statusCode,400)
  const answers=await Promise.all([send(a,'a',one),send(b,'b',two)])
  assert.ok(answers.every(r=>r.statusCode===200))
  assert.equal((await send(a,'a',one)).json().count,1)
  assert.equal((await send(a,'a',submit(1,[]))).statusCode,400)
  const raw=(await call('raw',{projectId})).json()
  assert.equal(raw.total,2)
  assert.deepEqual(raw.rows.map((r:{agent:string})=>r.agent).sort(),['采集乙','采集甲'])
  assert.equal((await call('raw',{projectId:another,source:a})).json().total,0)
  const initial=await read()
  assert.equal(initial.counts.raw,2)
  assert.equal(initial.counts.notices,1)
  assert.equal(initial.entries.length,1)
  assert.ok(initial.entries[0].conflicts.includes('amount'))
  assert.equal(initial.entries[0].data.agency,'乙代理')
  assert.equal(initial.entries[0].data.extras[0].value,'合金')
  assert.equal(JSON.stringify(initial).includes(team[0].token),false)
  const sort=(k:string)=>call('start',{projectId,stage:'sort',name:'整理',workers:[worker(k)]})
  const j=(await sort('c')).json()[0]
  assert.equal((await sort('d')).statusCode,400)
  const input=(await claim(j.id,'c')).json()
  assert.equal(input.items.length,1)
  assert.equal(input.items[0].originals.length,2)
  assert.equal((await send(j.id,'c',one)).statusCode,400)
  const item={...input.items[0].suggested,id:input.items[0].id,value:'high',reason:'工种明确'}
  const report={action:'sort',items:[item]}
  assert.equal((await send(j.id,'c',{action:'sort',items:[item,item]})).statusCode,400)
  assert.equal((await send(j.id,'c',report)).json().state,'done')
  assert.equal((await send(j.id,'c',report)).json().state,'done')
  assert.equal((await read()).counts.valuable,1)
  assert.equal((await sort('d')).statusCode,400)
  const revision={projectId,item:{...item,value:'normal',relevant:false,reason:'人工排除'},revision:1,stamp:initial.entries[0].stamp}
  assert.equal((await call('edit',revision,'a'.repeat(64))).statusCode,401)
  assert.equal((await call('edit',revision)).statusCode,200)
  assert.equal((await call('edit',revision)).statusCode,400)
  assert.equal((await read()).counts.excluded,1)
  assert.equal((await send(b,'b',submit(2,[common],false))).statusCode,200)
  const more=(await sort('d')).json()[0]
  await claim(more.id,'d')
  assert.equal((await send(b,'b',submit(3,[common]))).statusCode,200)
  assert.equal((await send(more.id,'d',report)).statusCode,400)
  assert.equal((await call('stop',{projectId:another,id:more.id})).statusCode,400)
  assert.equal((await call('stop',{projectId,id:more.id})).statusCode,200)
  assert.equal((await claim(more.id,'d')).statusCode,400)
  const next=(await sort('e')).json()[0]
  await claim(next.id,'e')
  assert.equal((await send(next.id,'e',report)).statusCode,200)
  await app.close()
  app=makeServer(opts)
  await login()
  const final=await read()
  assert.equal(final.counts.excluded,1)
  assert.equal(final.counts.valuable,0)
  assert.equal(final.entries[0].verdict.reason,'人工排除')
  assert.equal(final.counts.raw,4)
  assert.equal((await send(b,'b',submit(3,[common]))).json().count,3)
  const state=(await app.inject({url:'/api/state',headers:{cookie}})).json()
  assert.equal(state.orders.length,0)
  assert.equal(state.plans.length,0)
  assert.equal(state.tenders.length,1)
  assert.equal(state.tenders[0].reportCount,4)
})
