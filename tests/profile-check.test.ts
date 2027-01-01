import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, sign, randomUUID } from 'node:crypto'
import { applyIdentity, localIdentity, publishedLinks } from '../apps/client/liepin.ts'
import { type Settings } from '../apps/client/agent.ts'
import { profileChecks } from '../apps/server/profile-check.ts'
import { checkPermit, receipt } from '../packages/core/profile-check.ts'
import { command, claim } from '../packages/core/domain.ts'
import { emptyState, type Account } from '../packages/core/model.ts'

const fixture = (): Settings => ({
  url:'https://example.invalid', model:{url:''}, pair:{id:randomUUID(),token:'mock',code:'',expires:0}
})
const sample = { identity:'lpuid:example', titles:['工程师·重庆','工程师·上海'] }

test('只有指定设备和 Profile 可使用本机账号，改名不换号，平台身份不会进入普通心跳', () => {
  const c = fixture(), id = randomUUID()
  const {account} = applyIdentity(c, 'Profile 8', id, sample)
  const a: Account = { platform:'诚猎通', account:account!, profile:'Profile 8', deviceId:c.pair!.id }
  assert.equal(localIdentity(c,a), sample.identity)
  assert.throws(()=>localIdentity(c,{...a, deviceId:'other'}))
  assert.throws(()=>localIdentity(c,{...a, profile:'Profile 4'}))
  assert.throws(()=>localIdentity(c,{...a, account:'手填'}))
  assert.equal(applyIdentity(c, a.profile, id, sample).account, account)
  assert.equal(applyIdentity(c, 'Profile 4', id, sample).error,'duplicate')
  assert.doesNotMatch(JSON.stringify(publishedLinks(c)),/example|重庆|上海/)
  assert.equal(applyIdentity(c, a.profile, id, {...sample, identity:'lpuid:other'}).error,'changed')
  assert.throws(()=>localIdentity(c,a))
  assert.equal(c.liepin![0].identity,sample.identity)
  assert.equal(applyIdentity(c, a.profile, id, sample).account, account)
  c.pair!.id = randomUUID()
  assert.deepEqual(publishedLinks(c),[])
  assert.throws(()=>localIdentity(c,a))
})

test('伪造签名和私有字段不可进入核验通道', () => {
  const {privateKey} = generateKeyPairSync('ed25519')
  const payload = JSON.stringify({op:'beacon.liepin.profile.v1', issued:Date.now()})
  const forged = {payload, signature:sign(null,Buffer.from(payload),privateKey).toString('base64')}
  assert.throws(()=>checkPermit(forged,'https://example.invalid'), /签名/)
  assert.throws(()=>profileChecks().submit(forged,'https://example.invalid',[]), /签名/)
  assert.throws(()=>receipt.parse({id:randomUUID(),...sample}))
  assert.throws(()=>receipt.parse({id:randomUUID(),titles:sample.titles,cards:[]}))
})

test('快照和领取均检查本机绑定，Profile 改名不影响，失效或撤销后不能用旧单', () => {
  const c=fixture(), s=emptyState(), now=Date.now(), id=c.pair!.id
  const account=applyIdentity(c,'Profile 8',randomUUID(),sample).account!
  s.components.push({ taskProtocol:2,version:'1',active:true,published:now,files:[]})
  s.devices.push({ taskProtocol:2, canWorkspace:true, canDeliver:true,id, name:'PC',version:'1',component:'1',os:'Windows',group:'',bots:['default'],env:{},
    paused:false,autoUpdate:true,lastSeen:now,profiles:['Profile 8'],liepinProfiles:publishedLinks(c)})
  const a = {platform:'诚猎通',account,profile:'Profile 8',deviceId:id,companies:{'工程师·重庆':'甲'}}
  const bind = (value:object) => command(s,{op:'project',project:{name:'测试',accounts:[value]}})
  assert.throws(()=>bind({...a,deviceId:''}))
  assert.throws(()=>bind({...a,profile:'Profile 4'}))
  bind(a)
  command(s,{op:'task',task:{kind:'screen',mode:'script',projectId:s.projects[0].id,name:'筛选',params:{criteria:'技术'}}})
  const run=()=>command(s,{op:'run',write:true,taskId:s.tasks[0].id,start:now},now)
  run()
  s.devices[0].liepinProfiles![0].status='changed'
  assert.throws(run,/核验/)
  assert.equal(claim(s,id,now),undefined)
  s.devices[0].liepinProfiles=publishedLinks(c)
  s.devices[0].profiles=[]
  assert.throws(run,/核验/)
  s.devices[0].profiles=['Profile 8']
  s.devices[0].profileNames={'Profile 8':'新名称'}
  assert.equal(claim(s,id,now)?.account.account,account)
})

test('用户菜单消歧只接受可见姓名，复核须全名相同，不能用姓氏、别名或卡片替代', async () => {
  const { readFileSync } = await import('node:fs')
  const source = readFileSync('components/ego/liepin-account.js','utf8')
  const { inspectHeader, verifyAccount } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'))
  let label = '程小明'
  const node = (text: string, card = false) => ({
    innerText:text, dataset:{}, getClientRects:()=>[1], contains:()=>true, classList:[], childElementCount:0,
    getBoundingClientRect:()=>({top:20,bottom:40,height:20,width:80,left:920,right:1000}),
    closest:(selector:string)=>selector.includes('resume')?card:true,
  })
  const page = {evaluate:(fn:Function,hint:string)=>new Function('document','window','location','getComputedStyle','hint',
    'return ('+fn.toString()+')(hint)')({querySelectorAll:()=>[node(label),node('程晓东',true),node('职位管理')],
    elementFromPoint:()=>({})},{innerWidth:1200},{origin:'https://h.liepin.com'},()=>({visibility:'visible'}),hint)}
  const header = await inspectHeader(page,'猎头-程')
  assert.equal(header.identity,'lpname:程小明')
  await verifyAccount(page,header.identity)
  label='程晓东'
  await assert.rejects(verifyAccount(page,header.identity),/accountMismatch/)
  label='陈晓东'
  assert.equal((await inspectHeader(page,'猎头-程')).identity,null)
})
