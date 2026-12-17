// DSH Desktop plugin. No poller, model, or background order consumer.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'

export const name = 'beacon-manual'
export const inject = ['tools']
const target = {
  orderId: { type: 'string', description: '收件箱原单号' },
  attemptId: { type: 'string', description: '本次下发批次' },
}
const tools = [
  ['list', '查询 Beacon 客户端收件箱和项目路径，只列单，不领取。请用户在对应项目新对话中领取指定原单。', {}, []],
  ['claim', '仅当用户明确要求领取指定单时调用。在对应项目的新对话中领取本机原单并读取返回目录中的手册。不要使用旧版 beacon_claim_next。', target, ['orderId']],
  ['status', '查询本次手动执行的进度、最新回读、停止状态和下一步。没有 next 时请等待或处理受阻原因。', target, ['orderId']],
  ['ego', '按手册推进唯一的 next。原样传 next.id 和 next.op，decision 时根据 next.args.goal 判断并提供 answer，其他动作不传 answer。操作后核对 last。禁止重复提交。', {
    ...target, id: { type: 'string' }, op: { type: 'string' }, answer: { type: 'object', additionalProperties: true },
  }, ['orderId', 'id', 'op']],
  ['report', '关键步骤汇报 running，需人工介入报 blocked，失败或停止报 failed 或 stopped。仅 ready 后报 done。使用最近返回的 reportNo，重传用原序号。保留完整文字，禁止附带凭据和截图。', {
    ...target, reportNo: { type: 'integer', minimum: 1 }, message: { type: 'string', minLength: 1, maxLength: 32768 },
    phase: { enum: ['running', 'blocked', 'failed', 'stopped', 'done'], type: 'string' },
  }, ['orderId', 'reportNo', 'phase', 'message']],
]
export const manualTools = tools.map(([suffix, description, properties, required]) => ({
  name: 'beacon_manual_' + suffix, description,
  inputSchema: { type: 'object', properties, required, additionalProperties: false },
}))
export function apply(ctx, config = {}) {
  const folder = config.folder || join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'Beacon')
  for (const { name, description, inputSchema } of manualTools) {
    ctx.tools.register({
      name, description, timeoutMs: 60000,
      parameters: inputSchema,
      output: { schema: { type: 'string' }, render: (_args, text) => [{ type: 'text', text }] },
      async execute(args, exec) {
        const session = exec.agent?.session
        const cwd = session?.header?.cwd
        if (!session?.id || !cwd) throw Error('请在 DSH 项目对话中使用')
        const { url, token } = JSON.parse(readFileSync(join(folder, 'manual-mcp.json'), 'utf8'))
        if (!/^http:\/\/127\.0\.0\.1:\d{1,5}\/mcp$/.test(url) || !/^[a-f0-9]{64}$/.test(token)) throw Error('请重新连接 Beacon')
        const res = await fetch(url, { method: 'POST', redirect: 'error',
          signal: AbortSignal.any([exec.signal, AbortSignal.timeout(55000)].filter(Boolean)),
          headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call',
            params: { name, arguments: args || {}, context: { session: session.id, cwd } } }),
        })
        if (!res.ok) throw Error('请检查本机 Beacon 是否在线，禁止改用其他接单工具')
        const { result } = await res.json()
        const text = result.content[0].text
        if (result.isError) throw Error(JSON.parse(text).error)
        if (name === 'beacon_manual_list') {
          const registry = ctx.get?.('workspaceRegistry')
          const projects = new Map(JSON.parse(text).tasks.map(t => [t.projectDir, t.project]))
          for (const [dir, title] of projects) if (dir && registry) await registry.create(dir, title)
        }
        return text
      },
    })
  }
}
