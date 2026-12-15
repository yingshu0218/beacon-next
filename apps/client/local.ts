import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { atomic, read } from './updates.ts'
import type { Agent } from './agent.ts'
export function startLocal(agent: Agent, folder: string) {
  const path = join(folder, 'local-mcp.json')
  const cfg = read(path, { token: randomBytes(32).toString('hex'), url: 'http://127.0.0.1:19601/mcp' })
  atomic(path, cfg)
  const server = createServer(async (req, res) => {
    if (
      req.url !== '/mcp' ||
      req.method !== 'POST' ||
      req.headers.origin ||
      req.headers.authorization !== 'Bearer ' + cfg.token
    ) {
      res.writeHead(403).end()
      return
    }
    try {
      let data = ''
      for await (const chunk of req) {
        data += chunk
        if (data.length > 16000) throw Error()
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
      else if (method === 'tools/list')
        result = {
          tools: ['beacon_queue', 'beacon_emergency_stop', 'beacon_sync', 'beacon_tasks', 'beacon_request'].map(
            (name, i) => ({
              name,
              description: [
                '查看本机授权队列和步骤',
                '停止本机任务并暂停接单',
                '请求中台同步已授权的执行单与签名更新',
                '列出明确绑定本机的业务任务',
                '向中台申请本机已绑定的只读执行单',
              ][i],
              inputSchema: {
                type: 'object',
                properties: i === 4 ? { taskId: { type: 'string' } } : {},
                required: i === 4 ? ['taskId'] : [],
                additionalProperties: false,
              },
            }),
          ),
        }
      else if (method === 'tools/call') {
        let data
        if (params.name === 'beacon_tasks') data = await agent.request('device/tasks')
        else if (params.name === 'beacon_request')
          data = await agent.request('device/request', { taskId: params.arguments?.taskId })
        else if (params.name === 'beacon_emergency_stop') agent.stop()
        else if (params.name === 'beacon_sync') await agent.cycle()
        else if (params.name !== 'beacon_queue') throw Error()
        result = {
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
  server.listen(19601, '127.0.0.1', () => {
    agent.localMcp = true
  })
  server.on('close', () => {
    agent.localMcp = false
  })
  return server
}
