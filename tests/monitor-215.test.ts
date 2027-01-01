import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,writeFileSync,mkdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {execFileSync} from 'node:child_process'
import {renderScreeningScript} from '../packages/runtime/ego.ts'
import {parseSteps,timingBatch} from '../packages/core/step-times.ts'
import {localEvidence} from '../packages/core/platform-evidence.ts'
import {ManualDesk} from '../apps/client/manual.ts'

const folder=()=>mkdtempSync(join(tmpdir(),'beacon-215-'))
const scripts=resolve('components/ego')
const cases=[
  ['dy_leads','dy','check','www.douyin.com'],['dy_comment','dy','check','www.douyin.com'],
  ['xhs_leads','xhs','check','www.xiaohongshu.com'],['screen','screen','quota','h.liepin.com'],
  ['post','publish','open_form','h.liepin.com'],['chat','chat','list','h.liepin.com'],
]
for(const [kind,file,op,host] of cases) test(kind+' 受管页可见验证拦截、时间线和单帧现场',()=>{
  const root=folder(),trace=join(root,'trace')
  mkdirSync(join(root,'content'))
  writeFileSync(join(root,'content/screening.job-companies.json'),JSON.stringify({jobs:{job:'company'}}))
  const cfg={op,monitorKind:kind,trace,evidence:true,evidenceSite:host==='h.liepin.com'?'liepin':file,
    accountId:'private',spaceName:'Beacon unit',...(file==='dy' && {attemptId:'unit',dyBindingFile:join(root,'dy-space.json')}),profileId:'local',deadline:Date.now()+60000,comments:true,projectSpace:true}
  const source=renderScreeningScript(readFileSync(join(scripts,file+'-flow.js'),'utf8'),root,cfg,scripts,root)
  writeFileSync(join(root,'run.mjs'),`
    const sample={spaceId:'s',label:'p1',openedBy:'agent',url:async()=>'https://${host}/private',
      evaluate:async(_fn,input)=>input?.origin==='https://${host}'?{route:'other',path:'/private',width:100,height:100,
        hint:false,editor:false,relation:'unknown',popup:'dialog',notice:'verification'}:null,
      cdp:async()=>({data:'/9j/QUJD/9k='})}
    const listTaskSpaces=async()=>[], taskSpace=async()=>({spaceId:'s',page:()=>sample,pages:async()=>[sample]})
  `+source)
  const output=JSON.parse(execFileSync(process.execPath,[join(root,'run.mjs')],{encoding:'utf8'}))
  assert.equal(output.code,'platformVerification')
  assert.equal(output.ok,false)
  const event=localEvidence.parse(output.__evidence)
  assert.equal(event.stage,'before')
  assert.ok(event.before?.image)
  assert.equal(event.after,undefined)
  const raw=readFileSync(trace,'utf8')
  assert.doesNotMatch(raw,/private|QUJD|https:/)
  const rows=parseSteps(raw,Date.now())
  assert.equal(rows.filter(s=>s.method==='page.Page.captureScreenshot').length,1)
  assert.equal(rows.filter(s=>s.method==='wait').length,0)
  assert.ok(rows.every(s=>s.status==='ok' && s.end>=s.start))
})
test('小红书输入后的两次稳定匹配共用原有动作间隔，立即就绪不追加轮询',async()=>{
  const file=join(folder(),'trace')
  const {clockSpace}=await import(new URL('../components/ego/step-clock.js',import.meta.url).href)
  const {waitReplyEditor}=await import(new URL('../components/ego/xhs-actions.js',import.meta.url).href)
  const p=clockSpace({page:()=>({evaluate:async()=>'match'})},file).page('p1')
  assert.equal(await waitReplyEditor(p,{}, {ms:300,phase:'comment.editor'}),'match')
  const steps=parseSteps(readFileSync(file,'utf8'),Date.now())
  assert.deepEqual(steps.map(s=>s.method),['page.evaluate','wait','page.evaluate'])
  assert.equal(steps[1].planned,300)
})
test('岗位点击和滚动只计一次动作间隔，时间区间不变',async()=>{
  const file=join(folder(),'trace')
  const {clockSpace}=await import(new URL('../components/ego/step-clock.js',import.meta.url).href)
  const {click,scroll}=await import(new URL('../components/ego/ops.js',import.meta.url).href)
  let clicks=0
  const p=clockSpace({page:()=>({mouse:{move:async()=>{},click:async()=>clicks++,wheel:async()=>{}},
    evaluate:async()=>0})},file).page('p1')
  await click(p,{x:10,y:15})
  await scroll(p,{at:{x:10,y:15}},{steps:1})
  const steps=parseSteps(readFileSync(file,'utf8'),Date.now())
  const waits=steps.filter(s=>s.reason==='actionInterval')
  assert.equal(clicks,1)
  assert.equal(waits.length,2)
  assert.ok(waits[0].planned!>=250 && waits[0].planned!<=900)
  assert.equal(waits[1].planned,260)
})
test('公告请求异常仅记录脱敏原因与调用编号，无页面时不制造截图',async()=>{
  const rows:any[]=[]
  const desk=new ManualDesk({folder:folder(),log:()=>{},request:async(_path:string,row:unknown)=>{rows.push(row)}} as any)
  const run=desk.tenderMonitor({id:crypto.randomUUID(),attempts:[{id:crypto.randomUUID()}]} as any,new AbortController().signal)
  await assert.rejects(run('tender.read','sourceLoad',async()=>{throw Error('private')}))
  await desk.timings.flush()
  await desk.evidence.flush()
  const batch=timingBatch.parse(rows.find(b=>b.steps)),incident=rows.find(b=>b.stage)
  assert.equal(batch.status,'error')
  assert.equal(batch.call,incident.call)
  assert.equal(incident.stage,'unavailable')
  assert.deepEqual(incident.images,[])
  assert.doesNotMatch(JSON.stringify(rows),/private/)
})
