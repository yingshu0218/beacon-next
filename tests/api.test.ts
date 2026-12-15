import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeServer } from '../apps/server/api.ts'

test('登录、审批、客户端领单、消息重放、管理工具和数据库重启', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'beacon-api-'))
  mkdirSync(join(folder, 'components'))
  const payload = JSON.stringify({ version: '1', published: Date.now(), files: {} })
  writeFileSync(join(folder, 'components/1.json'), JSON.stringify({ payload }))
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
  const poll = () =>
    post(
      '/api/device/poll',
      {
        version: '1',
        component: '1',
        os: 'Windows',
        name: 'sample',
        env: {},
        bots: ['default'],
        profiles: ['a'],
        accept: true,
      },
      p.token,
    )
  assert.equal((await poll()).statusCode, 401)
  assert.equal((await state()).pending[0].code, p.code)
  await cmd({ op: 'approve', id: p.id })
  assert.ok((await post('/api/pair/status', {}, p.token)).json().approved)
  const projectId = (
    await cmd({
      op: 'project',
      project: { name: '测试', accounts: [{ profile: 'a', account: 'A', platform: '小红书' }] },
    })
  ).projects[0].id
  const taskId = (await cmd({ op: 'task', task: { projectId, name: '采集', kind: 'xhs_leads' } })).tasks[0].id
  for (let i = 0; i < 2; i++) await cmd({ op: 'run', taskId }, 'req1')
  assert.equal((await state()).orders.length, 1)
  const order = (await poll()).json().order
  assert.equal(order.deviceId, p.id)
  assert.equal((await poll()).json().order, undefined)
  const evt = {
    id: order.id,
    attempt: order.attempts[0].id,
    seq: 1,
    status: 'done',
    message: '完成',
    step: 4,
    leads: [{ commentId: '1', nickname: 'test', text: '我要报名', url: 'https://www.xiaohongshu.com/explore/aa' }],
  }
  for (let i = 0; i < 2; i++) assert.equal((await post('/api/device/report', evt, p.token)).statusCode, 200)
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
