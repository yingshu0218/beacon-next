import { createServer } from 'node:http'
import { createHmac, randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { atomic, read } from './updates.ts'
import type { Agent } from './agent.ts'
import { taskTools } from './dsh-manual.mjs'
import { mcpAccountIds } from '../../packages/core/accounts.ts'

function tool(name: string, description: string, properties: Record<string, object> = {}, required = Object.keys(properties)) {
  return {
    name,
    description,
    inputSchema: { type: 'object', properties, required, additionalProperties: false },
  }
}
const tools = [
  tool('beacon_queue', '查看本机授权队列和进度'),
  tool('beacon_daily_goals', '只读查看中台最近同步给本机的今日任务指标与达标进度'),
  tool('beacon_emergency_stop', '停止本机任务并暂停接单'),
  tool('beacon_sync', '请求中台同步已授权的执行单与签名更新'),
  tool('beacon_tasks', '列出明确绑定本机的业务任务'),
  tool('beacon_request', '申请本机已绑定的只读采集任务，多账号时请指定范围', {
    taskId: { type: 'string' }, accountIds: mcpAccountIds,
  }, ['taskId']),
]
export function startLocal(agent: Agent, folder: string, port = 19601) {
  const path = join(folder, 'local-mcp.json')
  const cfg = read(path, { token: randomBytes(32).toString('hex'), url: 'http://127.0.0.1:' + port + '/mcp' })
  const manualKey = createHmac('sha256', cfg.token).update('beacon-manual-v1').digest('hex')
  const server = createServer(async (req, res) => {
    const manual = req.headers.authorization === 'Bearer ' + manualKey
    if (
      req.url !== '/mcp' ||
      req.method !== 'POST' ||
      req.headers.origin ||
      (!manual && req.headers.authorization !== 'Bearer ' + cfg.token)
    ) {
      res.writeHead(403).end()
      return
    }
    try {
      let data = ''
      // 一份中文线索报告可能跨多个 HTTP 分块，按完整 UTF-8 字符解码。
      req.setEncoding('utf8')
      for await (const chunk of req) {
        data += chunk
        if (data.length > (manual ? 262144 : 16000)) {
          res.writeHead(413).end()
          return
        }
      }
      const { id, method, params } = JSON.parse(data)
      if (method.startsWith('notifications/')) {
        res.writeHead(202).end()
        return
      }
      let result: unknown = {}
      if (method === 'initialize')
        result = {
          protocolVersion: params.protocolVersion,
          serverInfo: { name: 'beacon-local', version: agent.version },
          capabilities: { tools: {} },
        }
      else if (method === 'tools/list') {
        const available = manual ? taskTools : tools
        result = { tools: agent.deliveryOnly
          ? available.filter(t => !['beacon_request'].includes(t.name))
          : available }
      }
      else if (method === 'tools/call') {
        let data
        let isError = false
        if (manual) {
          try {
            if (!taskTools.some(tool => tool.name === params.name)) throw Error('此连接仅允许手动执行工具')
            data = await agent.manual.call(params.name, params.arguments, params.context)
          } catch (e) {
            isError = true
            data = { error: (e as Error).message }
          }
        } else if (agent.deliveryOnly && ['beacon_request'].includes(params.name)) {
          isError = true
          data = { error: '当前仅接收中台下发的任务，不开放 Agent 接单' }
        } else if (params.name === 'beacon_daily_goals' || params.name === 'beacon_queue') {
          const { jobs, dailySummary, dailyGoals } = agent.view()
          data = params.name === 'beacon_daily_goals'
            ? { ...dailySummary, goals: dailyGoals }
            : { jobs, version: agent.version, status: agent.message, dailySummary, dailyGoals }
        } else if (params.name === 'beacon_tasks') data = await agent.request('device/tasks')
        else if (params.name === 'beacon_request')
          data = await agent.request('device/request', {
            taskId: params.arguments?.taskId, accountIds: params.arguments?.accountIds,
          })
        else if (params.name === 'beacon_emergency_stop') agent.stop()
        else if (params.name === 'beacon_sync') await agent.cycle()
        else throw Error()
        result = {
          isError,
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                data ?? { jobs: agent.view().jobs, version: agent.version, status: agent.message },
              ),
            },
          ],
        }
      } else if (method !== 'ping') throw Error()
      res
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ jsonrpc: '2.0', id, result }))
    } catch {
      res.writeHead(400).end()
    }
  })
  server.on('error', () => agent.log('本机 MCP 端口被占用'))
  server.listen(port, '127.0.0.1', () => {
    const address = server.address()
    if (!address || typeof address === 'string') return
    atomic(path, { ...cfg, url: 'http://127.0.0.1:' + address.port + '/mcp' })
    atomic(join(folder, 'manual-mcp.json'), { token: manualKey, url: 'http://127.0.0.1:' + address.port + '/mcp' })
    agent.localMcp = true
  })
  server.on('close', () => {
    agent.localMcp = false
  })
  return server
}
