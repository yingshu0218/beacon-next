// 通用 Agent 可以用独立 stdio 会话或一次一条的 JSON 命令。配对信息只在本机读取。
const { randomUUID } = require('node:crypto')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const { createInterface } = require('node:readline')
const [folder, agent = 'Agent', session = randomUUID()] = process.argv.slice(2)
const send = value => process.stdout.write(JSON.stringify(value) + '\n')
async function receive(line) {
  let id = null
  try {
    const request = JSON.parse(line)
    id = request.id ?? null
    const method = request.method || 'tools/call'
    if (method.startsWith('notifications/')) return
    if (!['initialize', 'ping', 'tools/list', 'tools/call'].includes(method)) throw Error()
    const params = request.params || request
    if (method === 'tools/call' && !/^beacon_task_(list|claim|start|status|ego|progress|finish|interrupt)$/.test(params.name))
      throw Error()
    const { token, url } = JSON.parse(readFileSync(join(folder, 'manual-mcp.json'), 'utf8'))
    if (!/^[a-f0-9]{64}$/.test(token) || !/^http:\/\/127\.0\.0\.1:\d{1,5}\/mcp$/.test(url)) throw Error()
    const response = await fetch(url, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(55000),
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params: method === 'tools/call'
        ? { name: params.name, arguments: params.arguments || {}, context: { agent, session, cwd: process.cwd() } }
        : params }),
    })
    if (!response.ok) throw Error()
    const out = await response.json()
    if (method === 'tools/list') out.result.tools = out.result.tools.filter(t => t.name.startsWith('beacon_task_'))
    send(request.method ? out : JSON.parse(out.result.content[0].text))
  } catch {
    send({ jsonrpc: '2.0', id, error: { code: -32000, message: '请检查本机 Beacon、项目目录和手动工具参数' } })
  }
}
createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', line => void receive(line))
