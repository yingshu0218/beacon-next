import {test,type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {copyFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {execFileSync} from 'node:child_process'
import {configureHermes,hermesProfile} from '../apps/client/hermes-profile.ts'
import {ToolTimes} from '../apps/client/tool-times.ts'
import {timingBatch} from '../packages/core/step-times.ts'

function fixture(t:TestContext){
  const root=mkdtempSync(join(tmpdir(),'beacon hermes-'))
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:3}))
  const home=join(root,'profiles',hermesProfile)
  const plugin=join(home,'plugins','beacon-execution')
  const source=readFileSync('apps/client/hermes-plugin.py','utf8')
  writeFileSync(join(root,'hermes-plugin.json'),JSON.stringify({source}))
  copyFileSync('apps/client/beacon-task-mcp.cjs',join(root,'beacon-task-mcp.cjs'))
  return {root,home,plugin,source}
}

test('Hermes 仅显式创建独立配置，更新保留模型和默认配置',t=>{
  const {root,home,plugin,source}=fixture(t)
  writeFileSync(join(root,'config.yaml'),'untouched')
  assert.equal(configureHermes(root,root,root),false)
  assert.ok(!existsSync(home))
  assert.ok(configureHermes(root,root,root,true))
  assert.match(readFileSync(join(home,'config.yaml'),'utf8'),/tool_search:\s+enabled: "off"/)
  const settings=JSON.parse(readFileSync(join(plugin,'beacon.json'),'utf8'))
  assert.equal(settings.tools.length,11)
  assert.equal(readFileSync(join(plugin,'__init__.py'),'utf8'),source)
  writeFileSync(join(home,'config.yaml'),'model: custom')
  assert.ok(configureHermes(root,root,root))
  assert.equal(readFileSync(join(home,'config.yaml'),'utf8'),'model: custom')
  assert.equal(readFileSync(join(root,'config.yaml'),'utf8'),'untouched')
  assert.ok(!existsSync(join(root,'manual-mcp.json')))
})

test('同名未托管 Hermes 配置保留',t=>{
  const {root,home,plugin}=fixture(t)
  mkdirSync(home,{recursive:true})
  assert.throws(()=>configureHermes(root,root,root,true),/占用/)
  assert.ok(!existsSync(plugin))
})

test('Hermes 原生工具发现、请求时钟和隔离本机桥', {
  skip:!process.env.BEACON_HERMES_SRC||!process.env.BEACON_HERMES_PYTHON
},t=>{
  const {root,home}=fixture(t)
  configureHermes(root,root,root,true)
  execFileSync(process.env.BEACON_HERMES_PYTHON!,['-I','-B',resolve('tests/hermes-native.py'),home],{
    cwd:root,env:{...process.env,HERMES_HOME:home},timeout:60000
  })
})

for(const agent of ['Hermes','DSH'])test(agent+' 模型、调度、动作间隔和技术等待互斥，缺测不补零',()=>{
  const id=crypto.randomUUID(),attempt=crypto.randomUUID()
  const tool=new ToolTimes('follow',1000,{entered:950,model:{start:100,end:900}},agent)
  const browser=tool.browser({id,attempt,call:crypto.randomUUID(),part:0,op:'follow_home',status:'ok',start:1100,end:1800,
    steps:[{seq:1,method:'wait',reason:'actionInterval',phase:'follow_home',start:1100,end:1700,status:'ok',planned:600},
      {seq:2,method:'mouse.click',reason:'operation',phase:'follow_home',start:1700,end:1800,status:'ok'}]})
  tool.wait(1850,1950,100)
  const outer=timingBatch.parse(tool.finish(id,attempt,2000,'ok'))
  assert.equal(timingBatch.parse(browser).parent,outer.call)
  const all=[...outer.steps,...browser.steps]
  assert.equal(all.reduce((n,t)=>n+t.end-t.start,0),1900)
  assert.equal(all.filter(t=>t.reason==='actionInterval').length,1)
  assert.equal(all.filter(t=>t.reason==='model').length,1)
  for(const clock of [undefined,{entered:950,model:{start:900,end:980}},{entered:1,model:{start:0,end:1}}]){
    const t=new ToolTimes('message',100000,clock,agent)
    assert.ok(!t.finish(id,attempt,100020,'error').steps.some(t=>t.reason==='model'))
  }
})
