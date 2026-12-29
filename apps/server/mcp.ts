import type { State } from '../../packages/core/model.ts'
import { templates } from '../../packages/core/model.ts'
import { mcpAccountIds } from '../../packages/core/accounts.ts'
import { z } from 'zod'
import { acquisitionTools } from './acquisition.ts'
const string = { type: 'string' }
const tools = [
  { name: 'beacon_status', description: '查看在线设备、项目、任务版本和最近执行单', properties: {} },
  {
    name: 'beacon_dispatch',
    description: '请求 Beacon 下发已有任务。管理 Agent 只可提交只读任务，站点写入需在中台明确授权。',
    properties: { taskId: string, dyChannels:{type:'string',enum:['comment','dm','comment_dm','dm_comment']}, deviceId: string, accountIds: mcpAccountIds, start: { type: 'integer' } },
    required: ['taskId'],
  },
  { name: 'beacon_order', description: '查询执行单进度、统计、线索和已确认的联系记录', properties: { id: string }, required: ['id'] },
  { name: 'beacon_stop', description: '请求停止指定执行单', properties: { id: string }, required: ['id'] },
  {
    name: 'beacon_knowledge',
    description: '按项目与关键词查找已发布资料',
    properties: { projectId: string, query: string },
  },
  {
    name: 'beacon_update',
    description: '为指定设备选择已签名组件版本，运行中的单保持原版本',
    properties: { id: string, component: string },
    required: ['id', 'component'],
  },
]
export function rpc(body: unknown, s: State, exec: (cmd: unknown) => State & { orderIds?: string[] }) {
  const msg = z
    .object({ id: z.union([z.string(), z.number()]).optional(), method: z.string(), params: z.any().optional() })
    .parse(body)
  const meta = { jsonrpc: '2.0', id: msg.id ?? null }
  if (msg.method.startsWith('notifications/')) return null
  if (msg.method === 'initialize')
    return {
      ...meta,
      result: {
        protocolVersion: ['2025-03-26', '2025-06-18', '2025-11-25'].includes(msg.params?.protocolVersion)
          ? msg.params.protocolVersion
          : '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'beacon', version: '1.0.0' },
      },
    }
  if (msg.method === 'ping') return { ...meta, result: {} }
  if (msg.method === 'tools/list')
    return {
      ...meta,
      result: {
        tools: [
          ...tools.map(({ name, description, properties, required }) => ({
            name,
            description,
            inputSchema: { type: 'object', properties, required: required || [], additionalProperties: false },
          })),
          ...acquisitionTools.map(t => t.definition),
        ],
      },
    }
  if (msg.method !== 'tools/call') return { ...meta, error: { code: -32601, message: '未知方法' } }
  const a = msg.params?.arguments ?? {}
  const output = (value: unknown, isError = false) => ({
    ...meta,
    result: { content: [{ type: 'text', text: JSON.stringify(value) }], isError },
  })
  try {
    const acquisition = acquisitionTools.find(t => t.definition.name === msg.params?.name)
    if (acquisition) return output(acquisition.call(s, a, exec))
    switch (msg.params?.name) {
      case 'beacon_status':
        return output({
          deliveryOnly: s.deliveryOnly,
          templates:Object.fromEntries(Object.entries(templates).map(([id,{platform,name}])=>[id,{platform,name}])) ,
          projects: s.projects.map(({ id, name, purpose, accounts }) => ({
            id, name, purpose, accounts: accounts.map(({ platform, account, profile, deviceId }) => ({ platform, account, profile, deviceId })),
          })),
          devices: s.devices,
          tasks: s.tasks.map(({ id, kind, name, version, projectId, accountIds, mode, dshModel }) =>
            ({ id, kind, name, version, projectId, accountIds, mode, dshModel })),
          orders: s.orders.slice(0, 30).map(({ id, batchId, account, status, message, stats }) => ({
            id, batchId, account: account.account, status, message, stats,
          })),
          components: s.components,
        })
      case 'beacon_dispatch': {
        const { orderIds } = exec({
          op: 'run', taskId: a.taskId, dyChannels:a.dyChannels, deviceId: a.deviceId, accountIds: a.accountIds, start: a.start, write: false,
        })
        if (!orderIds?.length) throw Error('未找到本次下发的执行单，请核对幂等键')
        return output({ id: orderIds[0], orderIds })
      }
      case 'beacon_order':
        return output({
          order: s.orders.find((o) => o.id === a.id),
          leads: s.leads.filter((l) => l.orderId === a.id),
          contacts: s.contacts.filter((c) => c.orderId === a.id),
        })
      case 'beacon_stop':
        exec({ op: 'control', action: 'stop', id: a.id })
        return output({ ok: true })
      case 'beacon_update':
        exec({ op: 'device', id: a.id, component: z.string().min(1).parse(a.component), autoUpdate: false })
        return output({ ok: true })
      case 'beacon_knowledge':
        return output(
          s.documents
            .filter(
              (d) => (!d.projectId || d.projectId === a.projectId) && (d.title + d.body).includes(a.query || ''),
            )
            .slice(0, 8),
        )
      default:
        return output('未知工具', true)
    }
  } catch (e) {
    return output((e as Error).message, true)
  }
}
