import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
const url = process.env.BEACON_ORIGIN || 'https://test.fpigeon.fun'
assert.equal(new URL(url).protocol, 'https:')
let cookie = ''
async function request(path, body, headers = {}) {
  const r = await fetch(new URL(path, url), {
    redirect: 'error',
    method: body ? 'POST' : 'GET',
    headers: {
      ...headers,
      ...(cookie ? { cookie } : {}),
      ...(body ? { 'content-type': 'application/json', origin: url } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30000),
  })
  return r
}
const health = await request('/api/health')
assert.equal(health.status, 200)
assert.equal((await request('/api/state')).status, 401)
const assets = await (await request('/api/downloads')).json()
assert.ok(assets.length >= 4)
for (const a of assets) {
  assert.ok(a.url.startsWith('/downloads/'))
  const res = await request(a.url, undefined, { Range: 'bytes=0-15' })
  assert.equal(res.status, 206)
  assert.equal(Number(res.headers.get('content-range').split('/')[1]), a.size)
  const first = Buffer.from(await res.arrayBuffer())
    .subarray(0, 2)
    .toString('ascii')
  assert.equal(first, a.url.endsWith('.exe') ? 'MZ' : 'PK')
  console.log(a.name, a.size, 'OK')
}
const password = process.env.BEACON_PASSWORD || readFileSync('.local/deploy.env', 'utf8').split('=')[1].trim()
const login = await request('/api/login', { password })
assert.equal(login.status, 200)
const header = login.headers.get('set-cookie')
assert.ok(header.includes('HttpOnly') && header.includes('Secure') && header.includes('SameSite=Strict'))
cookie = header.split(';')[0]
const state = await (await request('/api/state')).json()
assert.ok(state.components.some((c) => c.active && c.files.includes('runner.cjs')))
const pending = await (await request('/api/pair', { name: 'Beacon QA · 自动撤回', os: 'Test' })).json()
try {
  const response = await (await request('/api/state')).json()
  assert.ok(response.pending.some((p) => p.id === pending.id && p.code === pending.code))
} finally {
  assert.equal((await request('/api/command', { op: 'reject', id: pending.id })).status, 200)
}
assert.equal((await request('/api/logout', {})).status, 200)
assert.equal((await request('/api/state')).status, 401)
console.log('TLS, downloads, login, device registration, component catalog, logout OK')
