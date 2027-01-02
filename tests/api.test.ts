import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeServer } from '../apps/server/api.ts'

function testWorkspace() {
  const folder = mkdtempSync(join(tmpdir(), 'beacon-api-'))
  mkdirSync(join(folder, 'components'))
  const payload = JSON.stringify({ version: '1', taskProtocol:2, canDeliver:true, canWorkspace:true, published: Date.now(), files: {} })
  writeFileSync(join(folder, 'components/1.json'), JSON.stringify({ payload }))
  return folder
}

test('日指标命令走同一事务与幂等键，归档状态对网页、MCP 和设备一致',async t=>{
  const folder=testWorkspace(), origin='https://test.example'
  const server=makeServer({folder,release:folder,origin,publicDebugOrigin:origin,password:''})
  t.after(()=>server.close())
  const headers={origin,host:'test.example','x-forwarded-proto':'https'}
  const post=(url:string,payload:object,key='',token='')=>server.inject({method:'POST',url,payload,
    headers:{...headers,'idempotency-key':key,authorization:'Bearer '+token}})
  const cmd=async(payload:object,key='')=>{
    const res=await post('/api/command',payload,key)
    assert.equal(res.statusCode,200,res.body.slice(0,200))
    return res.json()
  }
  const device=(await post('/api/pair',{name:'模拟',os:'Windows'})).json()
  await post('/api/pair/status',{},'',device.token)
  await post('/api/device/poll',{name:'模拟',os:'Windows',accept:false,profiles:['A'],bots:['default'],env:{},
    taskProtocol:2,version:'1',canDeliver:true,canWorkspace:true,component:'1'},'',device.token)
  const accounts=[{platform:'抖音',profile:'A',account:'alice',deviceId:device.id}]
  const projectId=(await cmd({op:'project',project:{name:'测试',accounts}})).projects[0].id
  const taskId=(await cmd({op:'task',task:{projectId,name:'采集',kind:'dy_leads'}})).tasks[0].id
  const daily={enabled:true,schedule:'daily',accountTargets:[{account:'alice',channel:'primary',target:20}]}
  const data=await cmd({op:'setTaskDaily',taskId,daily},'save')
  assert.equal((await cmd({op:'setTaskDaily',taskId,daily},'save')).tasks[0].version,2)
  const request={op:'runLimited',taskId,account:'alice',limit:3,channel:'primary',taskVersion:data.tasks[0].version,
    dailyGoalId:data.dailyGoals[0].id,dailyGoalRevision:data.dailyGoals[0].revision,expectedDeviceId:device.id,expectedProfile:'A'}
  const stale=await post('/api/command',{...request,expectedProfile:'B'},'stale')
  assert.equal(stale.statusCode,400)
  assert.match(stale.body,/账号绑定已变化/)
  const [first,repeat]=await Promise.all([cmd(request,'same'),cmd(request,'same')])
  assert.deepEqual(first.orderIds,repeat.orderIds)
  assert.equal(repeat.orders.length,1)
  assert.equal(first.dailyGuards[request.dailyGoalId].blockedBy,first.orderIds[0])
  assert.equal(first.orders[0].dailyKind,'initial')
  assert.equal((await post('/api/command',request,'another')).statusCode,400)
  await cmd({op:'control',action:'stop',id:first.orderIds[0]})
  await cmd({op:'clearOrders',ids:first.orderIds})
  const assigned=async()=> (await server.inject({url:'/api/device/tasks',
    headers:{...headers,authorization:'Bearer '+device.token}})).json()
  assert.equal((await assigned())[0].id,taskId)
  await cmd({op:'archiveTask',taskId})
  assert.deepEqual(await assigned(),[])
  const state=(await server.inject({url:'/api/state',headers})).json()
  assert.equal(state.archivedResults[0].limit,3)
  assert.equal(state.archivedResults[0].dailyGoalId,state.dailyGoals[0].id)
  const call=async(name:string)=>(await post('/mcp',{id:1,method:'tools/call',params:{name,arguments:{taskId}}})).json().result
  assert.equal(JSON.parse((await call('beacon_status')).content[0].text).tasks[0].archived,true)
  assert.equal((await call('beacon_dispatch')).isError,true)
  await cmd({op:'restoreTask',taskId})
  assert.equal((await assigned())[0].id,taskId)
  const versions=(await server.inject({url:'/api/tasks/'+taskId+'/versions',headers})).json()
  assert.deepEqual(versions.map((row:{version:number})=>row.version),[4,3,2,1])
  const copy=(await cmd({op:'task',task:{projectId,name:'采集 · 0101',kind:'dy_leads'}})).tasks[0]
  const batch={op:'organizeTasks',main:{id:taskId,version:4,name:'长期采集'},copies:[{id:copy.id,version:1}]}
  const organized=await cmd(batch,'organize')
  assert.deepEqual((await cmd(batch,'organize')).tasks,organized.tasks)
  assert.equal(organized.tasks[0].archived,true)
  assert.equal(organized.tasks[0].canonicalTaskId,taskId)
  const history=async(id:string)=>(await server.inject({url:'/api/tasks/'+id+'/versions',headers})).json()
  assert.equal((await history(taskId))[0].name,'长期采集')
  assert.equal((await history(copy.id))[0].version,2)
  assert.equal((await post('/api/command',batch,'changed')).statusCode,400)
  const xhs=await cmd({op:'project',project:{name:'小红书',purpose:'acquisition',
    accounts:[{platform:'小红书',profile:'A',account:'alice',deviceId:device.id}]}})
  const mutual=await cmd({op:'task',task:{projectId:xhs.projects[0].id,kind:'xhs_mutual',name:'互关',
    params:{criteria:'同行',message:'交流经验'},daily}})
  assert.equal(mutual.greetingBudgets.alice.remaining,10)
  assert.equal(mutual.greetingBudgets.alice.reached,false)
})

test('登录、审批、客户端领单、消息重放、管理工具和数据库重启', async (t) => {
  const folder = testWorkspace()
  const options = { folder, password: crypto.randomUUID(), release: folder }
  let server = makeServer(options)
  t.after(async () => server.close())
  const post = (path: string, data: any = {}, token = '', cookie = '', key = '') =>
    server.inject({
      method: 'POST',
      url: path,
      headers: { authorization: 'Bearer ' + token, cookie, 'idempotency-key': key },
      payload: data,
    })
  const login = async () => {
    const res = await post('/api/login', { password: options.password })
    return String(res.headers['set-cookie']).split(';')[0]
  }
  let cookie = await login()
  const cmd = async (data: any, key = '') => {
    const res = await post('/api/command', data, '', cookie, key)
    assert.equal(res.statusCode, 200, res.body.slice(0, 300))
    return res.json()
  }
  const state = async () => (await server.inject({ url: '/api/state', headers: { cookie } })).json()
  assert.equal((await server.inject({ url: '/api/state' })).statusCode, 401)
  const p = (await post('/api/pair', { name: 'sample', os: 'Windows' })).json()
  const poll = (extra: object = {}) =>
    post(
      '/api/device/poll',
      {
        version: '1', taskProtocol:2, canDeliver:true, canWorkspace:true,
        component: '1',
        os: 'Windows',
        name: 'sample',
        env: {},
        bots: ['default'],
        profiles: ['a'],
        accept: true,
        ...extra,
      },
      p.token,
    )
  assert.equal((await poll()).statusCode, 401)
  assert.equal((await state()).pending[0].code, p.code)
  await cmd({ op: 'approve', id: p.id })
  assert.ok((await post('/api/pair/status', {}, p.token)).json().approved)
  const choice = 'demo/flash'
  assert.equal((await poll({ dshAgent: true, dshModels: ['--bad'] })).statusCode, 400)
  assert.equal((await poll({ dshAgent: true, dshModels: [choice, choice], dshDefault: choice })).statusCode, 200)
  const dsh = (await state()).devices[0]
  assert.deepEqual(dsh.dshModels, [choice])
  assert.equal(dsh.dshDefault, choice)
  await poll()
  assert.equal((await state()).devices[0].dshModels, undefined)
  assert.equal((await state()).devices[0].dshDefault, undefined)
  const projectId = (
    await cmd({
      op: 'project',
      project: { name: '测试', accounts: [{ profile: 'a', account: 'A', platform: '抖音' }] },
    })
  ).projects[0].id
  const taskId = (await cmd({ op: 'task', task: { projectId, name: '采集', kind: 'dy_leads', limit:1 } })).tasks[0].id
  for (let i = 0; i < 2; i++) await cmd({ op: 'run', taskId }, 'req1')
  assert.equal((await state()).orders.length, 1)
  const order = (await poll()).json().order
  assert.equal(order.deviceId, p.id)
  assert.equal((await poll()).json().order, undefined)
  const ref={id:order.id,attempt:order.attempts[0].id}
  const binding={...ref,owner:'b'.repeat(64)}
  async function devicePost(path:string,body:object){
    const response=await post('/api/device/'+path,body,p.token)
    assert.equal(response.statusCode,200,response.body)
  }
  await devicePost('report',{...ref,seq:1,status:'waiting',step:0,message:'已收件'})
  await devicePost('task/claim',{...binding,protocol:2,agent:'DSH'})
  const rejected=await post('/api/device/task/report',{...binding,seq:1,event:{type:'proof',proof:{
    operationId:crypto.randomUUID(),eventId:crypto.randomUUID(),target:'x',account:'A',result:'unknown',at:Date.now(),detail:'无登记'}}},p.token)
  assert.equal(rejected.statusCode,400)
  assert.equal(rejected.json().code,'PROOF_REJECTED')
  const badRequest=await post('/api/device/task/report',{...binding,seq:0,event:{type:'progress'}},p.token)
  assert.equal(badRequest.statusCode,400)
  assert.equal(badRequest.json().code,undefined)
  const sample={profileProbe:'ok',profileSample:crypto.randomUUID(),accept:false}
  await poll(sample)
  const clock=(await state()).devices[0].profileSampleAt
  await poll(sample)
  const active=await post('/api/device/task/status',binding,p.token)
  assert.equal(active.statusCode,200)
  const device=(await state()).devices[0]
  assert.equal(device.profileSampleAt,clock)
  assert.ok(device.lastTaskAt>=clock)
  const url='https://www.douyin.com/video/1234'
  const event={type:'read',key:url,summary:'调查完成',survey:{state:'done',comments:1,author:'作者'},
    leads:[{commentId:'1',nickname:'test',text:'我要报名',url,keyword:'报名',reason:'明确报名'}]}
  for(let i=0;i<2;i++) await devicePost('task/report',{...binding,seq:1,event})
  await devicePost('task/report',{...binding,seq:2,event:{type:'end',cause:'finish',message:'完成'}})
  const { token } = (await post('/api/key', {}, '', cookie)).json()
  const rpc = await post(
    '/mcp',
    { id: 1, jsonrpc: '2.0', method: 'tools/call', params: { name: 'beacon_status' } },
    token,
  )
  assert.equal(JSON.parse(rpc.json().result.content[0].text).orders[0].status, 'done')
  assert.equal((await post('/mcp', {}, p.token)).statusCode, 401)
  await server.close()
  server = makeServer(options)
  cookie = await login()
  assert.equal((await state()).leads.length, 1)
  assert.equal((await poll()).statusCode, 200)
})

test('指定测试站免登录，真机自动接入，业务记录和原有设备在切换后保留', async (t) => {
  const folder = testWorkspace()
  const origin = 'https://test.example'
  const config = { folder, release: folder, origin, password: crypto.randomUUID() }
  const debug = { ...config, publicDebugOrigin: origin, password: '' }
  let server = makeServer(config)
  t.after(async () => server.close())
  const host = { host: 'test.example', 'x-forwarded-proto': 'https' }
  const get = (url: string) => server.inject({ url, headers: host })
  const post = (url: string, payload: object, token = '', cookie = '') =>
    server.inject({
      method: 'POST',
      url,
      headers: { ...host, cookie, origin, authorization: 'Bearer ' + token },
      payload,
    })
  const request = { name: '设备', os: 'Windows' }
  const cookie = String((await post('/api/login', { password: config.password })).headers['set-cookie']).split(';')[0]
  const original = (await post('/api/pair', request)).json()
  assert.equal((await post('/api/command', { op: 'approve', id: original.id }, '', cookie)).statusCode, 200)
  assert.equal((await post('/api/pair/status', {}, original.token)).json().approved, true)
  const originalKey = (await post('/api/key', {}, '', cookie)).json().token
  await server.close()
  server = makeServer(debug)
  const state = async () => (await get('/api/state')).json()
  assert.equal((await state()).publicDebug, true)
  assert.equal((await state()).devices[0].id, original.id)
  assert.equal((await post('/api/login', { password: '' })).statusCode, 404)
  assert.equal((await post('/api/pair/status', {}, original.token)).json().approved, true)
  const device = (await post('/api/pair', request)).json()
  assert.equal(device.code, '')
  assert.deepEqual((await state()).pending, [])
  for (let i = 0; i < 2; i++) assert.equal((await post('/api/pair/status', {}, device.token)).json().approved, true)
  assert.equal((await state()).devices.length, 2)
  const cmd = async (command: object) => {
    const res = await post('/api/command', command)
    assert.equal(res.statusCode, 200, res.body.slice(0, 200))
    assert.equal(res.json().publicDebug, true)
    return res.json()
  }
  const project = await cmd({
    op: 'project',
    project: { name: '测试', accounts: [{ profile: 'A', account: 'a', platform: '抖音', deviceId: device.id }] },
  })
  const tasks = await cmd({ op: 'task', task: { projectId: project.projects[0].id, name: '采集', kind: 'dy_leads' } })
  const taskId = tasks.tasks[0].id
  const history = '/api/tasks/' + taskId + '/versions'
  assert.equal((await get(history)).json()[0].id, taskId)
  const order = (await cmd({ op: 'run', taskId })).orders[0]
  const details = { ...request, accept: true, version: '1', taskProtocol:2, canDeliver:true, canWorkspace:true, component: '', env: {}, bots: ['default'], profiles: ['A'] }
  const poll = (token: string) => post('/api/device/poll', details, token)
  assert.equal((await poll('')).statusCode, 401)
  assert.equal((await poll(device.token)).json().order.id, order.id)
  await cmd({ op: 'sync', target: '' })
  assert.equal((await get('/api/export.csv')).statusCode, 200)
  const rpc = { id: 1, method: 'tools/list' }
  assert.equal((await post('/mcp', rpc)).statusCode, 200)
  const debugKey = (await post('/api/key', {})).json().token
  assert.ok(debugKey)
  assert.equal((await post('/api/releases', {})).statusCode, 401)
  assert.equal((await post('/api/releases', {}, debugKey)).statusCode, 400)
  assert.equal((await server.inject({ url: '/api/state', headers: { ...host, host: 'other.example' } })).statusCode, 401)
  assert.equal((await server.inject({ url: '/api/state', headers: { host: host.host } })).statusCode, 401)
  const other = { ...host, origin: 'https://other.example' }
  assert.equal((await server.inject({ url: '/api/state', headers: other })).statusCode, 403)
  assert.equal((await server.inject({ url: '/missing.js', headers: other })).statusCode, 404)
  await server.close()
  server = makeServer({ ...config, publicDebugOrigin: 'https://other.example' })
  for (const path of ['/api/state', history, '/api/export.csv']) assert.equal((await get(path)).statusCode, 401)
  for (const path of ['/api/key', '/api/command', '/mcp']) assert.equal((await post(path, {})).statusCode, 401)
  assert.equal((await post('/mcp', rpc, debugKey)).statusCode, 401)
  assert.equal((await post('/mcp', rpc, originalKey)).statusCode, 200)
  assert.equal((await poll(device.token)).statusCode, 401)
  assert.equal((await poll(original.token)).statusCode, 200)
  const pending = (await post('/api/pair', request)).json()
  assert.match(pending.code, /^\d{6}$/)
  assert.equal((await post('/api/pair/status', {}, pending.token)).json().approved, false)
})
