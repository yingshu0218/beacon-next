// WorkBuddy launches this signed stdio connector using Beacon's own Electron runtime.
const { readFileSync } = require('node:fs')
const { createHmac } = require('node:crypto')
const { join } = require('node:path')
const { createInterface } = require('node:readline')
const allowed = new Set(['beacon_workbuddy_status', 'beacon_workbuddy_next', 'beacon_workbuddy_reply'])
const send = (value) => process.stdout.write(JSON.stringify(value) + '\n')
async function receive(line) {
  let id = null
  try {
    const message = JSON.parse(line)
    id = message.id ?? null
    if (message.method.startsWith('notifications/')) return
    if (
      !['initialize', 'ping', 'tools/list', 'tools/call'].includes(message.method) ||
      (message.method === 'tools/call' && !allowed.has(message.params?.name))
    ) {
      send({ jsonrpc: '2.0', id, error: { code: -32601, message: '仅支持 Beacon 的 WorkBuddy 工具' } })
      return
    }
    const { token, url } = JSON.parse(readFileSync(join(process.argv[2], 'local-mcp.json'), 'utf8'))
    if (!/^[a-f0-9]{64}$/.test(token) || !/^http:\/\/127\.0\.0\.1:\d{1,5}\/mcp$/.test(url)) throw Error()
    const scoped = createHmac('sha256', token).update('beacon-workbuddy-v1').digest('hex')
    const response = await fetch(url, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + scoped, 'Content-Type': 'application/json' },
      body: line,
      signal: AbortSignal.timeout(26000),
      redirect: 'error',
    })
    if (!response.ok) throw Error()
    const out = await response.json()
    if (message.method === 'tools/list') out.result.tools = out.result.tools.filter((t) => allowed.has(t.name))
    send(out)
  } catch {
    send({ jsonrpc: '2.0', id, error: { code: -32000, message: '请检查本机 Beacon 客户端和 WorkBuddy 接入设置' } })
  }
}
createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', (line) => void receive(line))
