import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { parseSteps, timingBatch } from '../packages/core/step-times.ts'
import { TimingQueue } from '../apps/client/timing-queue.ts'
import { openStore } from '../apps/server/store.ts'
import { refreshWorker } from '../apps/client/dsh-setup.ts'

const dir=()=>mkdtempSync(join(tmpdir(),'beacon-times-'))
const batch=()=>({id:crypto.randomUUID(),attempt:crypto.randomUUID(),call:crypto.randomUUID(),part:0,
  op:'follow',start:10,end:16,status:'ok' as const,steps:[]})
test('同一步重复请求只等待一次，下一次真实点击仍有独立等待',async()=>{
  const {clockSpace,oncePerAction}=await import(new URL('../components/ego/step-clock.js',import.meta.url).href)
  const p=clockSpace({page:()=>({evaluate:async()=>true,click:async()=>true})}).page('p1')
  let count=0
  const wait=oncePerAction(async()=>++count)
  await Promise.all([wait('message_open'),wait('message_open')])
  await p.evaluate()
  await wait('message_open')
  assert.equal(count,1)
  await p.click()
  await wait('message_open')
  await wait('message_focus')
  assert.equal(count,3)
})
test('有无计时文件都按实际操作分隔等待，鼠标移动与截图不额外计次',async t=>{
  const {clockApi,oncePerAction}=await import(new URL('../components/ego/step-clock.js',import.meta.url).href)
  const root=dir()
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  for(const trace of [join(root,'events'),undefined]){
    const raw={pages:async()=>[{mouse:{wheel:async()=>{},move:async()=>{}},cdp:async()=>{}}]}
    const api=clockApi({op:'mutual_user',step:'scroll_results',trace},async()=>[],async()=>raw)
    const [page]=await (await api.open()).pages()
    let count=0
    const wait=oncePerAction(async()=>++count)
    for(let n=0;n<3;n++){
      await wait('scroll')
      await page.mouse.move()
      await page.cdp('Page.captureScreenshot')
      await wait('scroll')
      await page.mouse.wheel()
    }
    await wait('scroll')
    await page.cdp('Input.dispatchMouseEvent',{type:'mousePressed'})
    await wait('scroll')
    assert.equal(count,5)
  }
})
test('双平台计时保留原始对象、弹窗、等待与异常，排除输入内容',async()=>{
  const root=dir()
  const {clockSpace,measure}=await import(new URL('../components/ego/step-clock.js',import.meta.url).href)
  for(const platform of ['dy','xhs']){
    const file=join(root,platform)
    const page={label:'p1',keyboard:{async type(){throw Error('sensitive')}},async evaluate(){return this.label},async waitForEvent(){return page}}
    const space=clockSpace({page:()=>page,pages:async()=>[page]},file)
    const p=space.page('p1')
    assert.equal((await space.pages())[0],p)
    assert.equal(await p.evaluate(),'p1')
    const {createDyPacer,createXhsPacer}=await import(new URL('../components/ego/'+platform+'-pacing.js',import.meta.url).href)
    const pace=(createDyPacer||createXhsPacer)({sleep:(ms:number,key:string)=>measure('wait',async()=>{},ms,key)})
    await pace.wait('message_input')
    const popup=await p.waitForEvent('popup')
    await assert.rejects(popup.keyboard.type('sensitive'))
    const raw=readFileSync(file,'utf8')
    assert.ok(!raw.includes('sensitive'))
    const rows=parseSteps(raw+'{"seq":6,"start":1,"phase":"","method":"wait"}\n{',Date.now())
    assert.equal(rows[2].phase,'message_input')
    assert.ok(rows[2].planned!>=4000)
    assert.equal(rows[4].status,'error')
    assert.equal(rows[5].status,'interrupted')
    timingBatch.parse({...batch(),steps:rows})
  }
})
test('空间、页面加载、技术轮询和动作等待按原因分开，轮询不污染之后的页面读取',async()=>{
  const file=join(dir(),'steps')
  const {clockApi,feedback,sleep}=await import(new URL('../components/ego/step-clock.js',import.meta.url).href)
  const raw={page:()=>({evaluate:async()=>true,reload:async()=>{}})}
  const api=clockApi({op:'verify_follow',trace:file},async()=>[],async()=>raw)
  await api.list()
  const page=(await api.open()).page('p1')
  await page.reload()
  await feedback(()=>page.evaluate(),'relationStable')
  await sleep(1,'receiptPoll')
  await page.evaluate()
  const rows=parseSteps(readFileSync(file,'utf8'),Date.now())
  assert.deepEqual(rows.map(r=>r.reason),['operation','operation','pageLoad','relationStable','receiptPoll','operation'])
  assert.ok(rows.every((r,i)=>r.phase==='verify_follow' && r.seq===i+1))
})
test('断网保留计时，重启重传去重，分片分页，不进入心跳快照',async()=>{
  const folder=dir(), data=batch()
  assert.throws(()=>timingBatch.parse({...data,text:'private'}))
  const first=new TimingQueue(()=>folder,async()=>{throw Error('offline')},()=>{})
  first.add(data)
  await first.flush()
  assert.equal(readdirSync(join(folder,'timing-outbox')).length,1)
  const db=openStore(folder)
  const retry=new TimingQueue(()=>folder,async b=>db.saveTime(b),()=>{})
  await retry.flush()
  assert.equal(readdirSync(join(folder,'timing-outbox')).length,0)
  for(let i=0;i<41;i++)db.saveTime({...data,part:i})
  assert.ok(!JSON.stringify(db.data).includes(data.call))
  db.close()
  const read=openStore(folder)
  const pg=read.times(data.id)
  assert.equal(pg.rows.length,40)
  assert.deepEqual(read.times(data.id,pg.before).rows,[data])
  assert.deepEqual(read.times(crypto.randomUUID()).rows,[])
  read.close()
})
test('DSH 独立插件仅更新已关联的同目录接入，保留模型和其他配置',()=>{
  const root=dir(),worker=join(root,'worker')
  mkdirSync(worker)
  writeFileSync(join(worker,'package.json'),'{}')
  const path=join(worker,'cordis.patch.yml')
  const entry=join(worker,'dsh-manual.mjs')
  writeFileSync(entry,'old')
  assert.equal(refreshWorker('apps/client',root,worker),false)
  const config=JSON.stringify([{id:'agent-default-model',config:{model:'keep'}},{insert:[{id:'beacon-manual',name:'./dsh-manual.mjs',config:{folder:root}}]}])
  writeFileSync(path,config)
  assert.throws(()=>refreshWorker('apps/client','other',worker))
  assert.equal(readFileSync(entry,'utf8'),'old')
  assert.ok(refreshWorker('apps/client',root,worker))
  assert.equal(readFileSync(path,'utf8'),config)
  assert.equal(readFileSync(entry,'utf8'),readFileSync('apps/client/dsh-manual.mjs','utf8'))
})
