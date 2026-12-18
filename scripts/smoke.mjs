import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
const url = process.env.BEACON_ORIGIN || 'https://test.fpigeon.fun'
const publicDebug = url === (process.env.BEACON_PUBLIC_DEBUG_ORIGIN ?? 'https://test.fpigeon.fun')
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
const initial = await request('/api/state')
assert.equal(initial.status, publicDebug ? 200 : 401)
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
if (publicDebug) {
  for (const [path, mime, expected] of [
    ['/douyin-comments.md', 'text/markdown', '抖音评论区留言获客操作规范'],
    ['/skills/beacon-acquisition/SKILL.md', 'text/markdown', '获客类项目'],
    ['/beacon-agent.txt', 'text/plain', '操作规范验收'],
  ]) {
    const doc = await request(path)
    assert.equal(doc.status, 200, path)
    const type = doc.headers.get('content-type') || ''
    assert.equal(type.split(';')[0].trim(), mime, path)
    assert.match(type, /;\s*charset=utf-8\b/i, path)
    const text = new TextDecoder('utf-8', { fatal: true }).decode(await doc.arrayBuffer())
    assert.ok(text.includes(expected), path)
    console.log(path, type, 'OK')
  }
  const state = await initial.json()
  assert.equal(state.publicDebug, true)
  assert.ok(state.components.some((c) => c.active && c.files.includes('runner.cjs')))
  assert.equal((await request('/api/export.csv')).status, 200)
  const tools = await (await request('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' })).json()
  assert.ok(tools.result.tools.some((t) => t.name === 'beacon_status'))
  console.log('TLS, downloads, public workspace, export, MCP catalog OK')
  process.exit(0)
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
