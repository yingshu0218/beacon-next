// DSH Desktop plugin. No poller, model, or background order consumer.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'

export const name = 'beacon-manual'
export const inject = ['tools']
const target = {
  orderId: { type: 'string', description: '收件箱原单号' },
  attemptId: { type: 'string', description: '本轮编号，续领必须使用最新查单结果中的 attemptId' },
}
const tools = [
  ['list', '查询本机待领取、待续领和进行中的任务，包含项目路径、累计进度和剩余量。查单不会领取。', {}, []],
  ['claim', '仅在用户明确要求时领取指定单的一轮。使用最新 attemptId，在对应项目对话中读取返回目录中的手册。续领可用原对话或新对话。仅当客户端在临时故障后自动返回同单新 attemptId 时，核对剩余量并按新编号继续，禁止另领。', target, ['orderId', 'attemptId']],
  ['status', '查询本次手动执行的进度、最新回读、停止状态和下一步。没有 next 时请等待或处理受阻原因。', target, ['orderId']],
  ['ego', '按手册推进唯一的 next。原样传 next.id 和 next.op，decision 时根据 next.args.goal 判断并提供 answer，其他动作不传 answer。操作后核对 last。禁止重复提交。', {
    ...target, id: { type: 'string' }, op: { type: 'string' }, answer: { type: 'object', additionalProperties: true },
  }, ['orderId', 'id', 'op']],
  ['report', '进度报 running。正常收尾 ready 后报 done。主动结束本轮用 finished，异常中断用 failed。blocked 仅临时等待并保持占用。使用最新 reportNo，重传用原序号。数量按已核验数据累计，禁止附带凭据和截图。轮次结束后等用户指示。', {
    ...target, reportNo: { type: 'integer', minimum: 1 }, message: { type: 'string', minLength: 1, maxLength: 32768 },
    phase: { enum: ['running', 'blocked', 'failed', 'finished', 'stopped', 'done'], type: 'string' },
    added: { type: 'integer', minimum: 0, description: '本轮新增的核对值，不能手填增加进度' },
  }, ['orderId', 'reportNo', 'phase', 'message']],
]
export const manualTools = tools.map(([suffix, description, properties, required]) => ({
  name: 'beacon_manual_' + suffix, description,
  inputSchema: { type: 'object', properties, required, additionalProperties: false },
}))
const { phase: _phase, ...reportFields } = tools[4][2]
const rowsOf = (names, maxItems, required = []) => ({
  type: 'array', maxItems, items: { type: 'object', additionalProperties: false, required,
    properties: Object.fromEntries(names.map(name => [name, { type: 'string' }])) },
})
const tenders = {
  type: 'array',
  description: '仅限招投标采集。以领取时 collection.resultFields 为准，旧单仍要求原文链接、采购方和正式结果的中标方。每公告每标包一条，只报本批发现，无新增传 []。禁止凭据、私人联系方式和非公开资料。',
  items: { type: 'object', additionalProperties: false, required: ['title'],
    properties: {
    kind: { type: 'string', enum: ['approval','intent','plan','notice','change','candidate','award','contract',
      'progress','subcontract','acceptance','failed','other'], description: '按 resultFields.kinds 选择。候选人填 candidate，正式中标结果填 award。' },
    title: { type: 'string', minLength: 1, maxLength: 400, description: '公告标题或可辨认的线索名称' },
    url: { type: 'string', description: '公告原文链接' },
    buyer: { type: 'string', description: '采购方' },
    supplier: { type: 'string', description: '仅限正式中标或成交方' },
    parties: rowsOf(['name','role'], 50), contacts: rowsOf(['name','company','role','channel'], 50),
    extras: rowsOf(['name','value'], 20, ['name','value']),
    ...Object.fromEntries(['code','lot','region','amount','published','deadline','scope',
      'source','projectName','agency','candidates','expected','summary',
      'qualification','buyerInfo','supplierInfo','channel','opportunity','nextStep','evidence'].map(key => [key, { type: 'string' }])),
    references: { type: 'array', maxItems: 6, items: { type: 'string' } },
  } },
}
const rounds = [
  ['list', tools[0][1], {}, []],
  ['claim', '在授权范围内领取指定单。招投标收集读取返回的 collection，自行搜索并回报公开事实，全程只读。其他任务使用项目目录内的执行手册。', target],
  ['status', '查询进度、停止状态和最新 reportNo。招投标由 Agent 自主执行，其他任务按 next 推进。', target],
  ['start', '招投标领取即开始，无需调用。其他任务领取后声明开始一次，按 next 推进。', target],
  ['ego', tools[3][1], tools[3][2], ['orderId','attemptId','id','op']],
  ...[['progress','报告进度，招投标可分批回传线索'], ['finish','正常结束。外部招投标不定额，须提交 tenders 数组，没有新增传 []。其他任务未达标时等待人工续领'], ['interrupt','异常中断本轮并说明原因']]
    .map(([name, label]) => [name, label + '。用当前 reportNo，重复提交沿用原序号。只计入已核验数据，勿附带凭据或截图。',
      { ...reportFields, ...(name !== 'interrupt' && { tenders }),
        ...(name === 'progress' && { blocked: { type: 'boolean', description: '仅限外部招投标，临时受阻时传 true，保留占用' } }) },
      ['orderId','attemptId','reportNo','message']]),
]
export const taskTools = rounds.map(([suffix, description, properties, required]) => ({
  name: 'beacon_task_' + suffix, description,
  inputSchema: { type: 'object', properties, required: required || ['orderId','attemptId'], additionalProperties: false },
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
