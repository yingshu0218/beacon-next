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
const text={type:'string',minLength:1,maxLength:600}
const object={type:'object',additionalProperties:true}
const rounds=[
  ['list','列出本机已投递及可续领任务，查单不领取。',{},[]],
  ['claim','按授权领取本轮或在原会话重连。核对账号、规范、目标余量和工具参数。外部公告按 collection 只读调查。'],
  ['status','查询进度、余量、控制信号及待办。互关普通或最终身份检查通信故障由客户端自动只读复查一次。uploading 时稍后只读重查，reconnectRequired 时仅在原会话用原编号 claim 重连并先核实身份。中断、续领或工具响应丢失或 recovering 时仅原会话用原编号查询。只可取回尚未执行的直接后继轮次。receiptReview 时冻结写入。返回 continued 后用同单新 attemptId 先 check 再核对余量和未决，不重放原动作。'],
  ['context','省略 documentId 读取授权项目和参数。手册、Skill 的正文在 guidance 内。只对 documents 返回的 ID 指定 documentId。',{documentId:text}],
  ['history','查询同一授权范围内的操作、保护与审核经验。按用户或原操作编号查询。',{target:text,operationId:text}],
  ['ego','在本轮授权范围内自主选择领取返回的 EGO 工具。严格按工具参数传 args。写入自动登记，未决只能复核。',{op:text,args:object},['op']],
  ['evidence','只在获得新证据时补充核实。proof 含全新 UUID eventId、原 operationId、account、target、at 毫秒时间、result、detail 及原操作凭据。消息需 outgoing、text、receiptId，按原操作附 noteId、commentId 及原评论资料 comment。原回执已自动记录，不重复提交。纠正另附 correction。禁止自证未提交。',{proof:object,correction:text},['proof']],
  ['record','记录 event。事件对象仅填以下字段之一。抖音和小红书的评论区留言、私信均不暂存候选。抖音自主安排处理顺序，小红书发现意向就在原作品按授权处理。其他支持暂存的任务可用 {type:"candidate",target,reason,source?,keyword?,noteId?,commentId?}。互关普通候选直接跳过，不要调用 record。互关首信跳过 {type:"skip",target,reason}，target 填用户编号。其他任务首信跳过 {type:"skip",followId,reason}。强制停止 {type:"incident",kind,message}，kind 可用 identity、workspace、platform、login、captcha、takeover、user。双平台互关的 platform 仅限 EGO 根据可见风险自动上报。2.0.48 起中台核实连续 3 次关注回退仅结束本账号本单。收到 followRollbacks.ended 后原样报告 message 和次数，不再操作或续领。其他单目标未决只跳过该人，不补点、不发信，按 allowed 继续。经验 {type:"experience",data}。操作由工具自动记账，禁止手工重复报告。',{event:object},['event']],
  ['progress','汇报过程，不手填成果。外部公告可分批回传。',{message:text,tenders},['message']],
  ['finish','小红书评论区两类任务和抖音评论区新单达标后收尾，未达标默认保留余量待续领。主动提前结束本渠道时传 roundOnly=false 并说明原因。继续执行时用 progress 汇报。其他常规任务只填 orderId、attemptId、message。外部公告必须附 coverage 调查依据及最后一批 tenders，无新增传 []。',{message:text,tenders,coverage:text,roundOnly:{type:'boolean',description:'小红书评论区两类任务和抖音评论区新单未达标时 true 保留续领，false 明确结束渠道'}},['message']],
  ['interrupt','中断本轮并说明原因。互关禁止根据关注回退或未决推断限频并中断整单。仅可恢复的临时技术异常用 temporary，DSH 及双平台互关的 Hermes 可在原会话自动续领，以返回的同单新 attemptId 为准。互关连续无成果最多自动续领三次，遵守更低上限。本轮新关注或私信验收通过后 recoveryStreak 清零，recoveries 保留累计次数。',{message:text,cause:{type:'string',enum:['temporary','pause','review','failure','stop']}},['message','cause']],
]
export const taskTools=rounds.map(([suffix,description,fields={},required=[]])=>({
  name:'beacon_task_'+suffix,description,
  inputSchema:{type:'object',properties:suffix==='list'?{}:{...target,...fields},
    required:suffix==='list'?[]:['orderId','attemptId',...required],additionalProperties:false},
}))
export const manualTools=taskTools
// DSH 流事件覆盖请求到最后一块响应（含网络）。只读取边界，绝不保存 chunk。
export function streamClock(ctx) {
  const streams=new WeakMap()
  ctx.on?.('agent/assistant-stream',({agent,frame})=>{
    if(!agent?.session || !frame || frame.type==='chunk') return
    const key=agent.session
    if(frame.type==='start') streams.set(key,{id:frame.attemptId,start:Date.now()})
    if(frame.type==='end') {
      const row=streams.get(key)
      if(!row || row.id!==frame.attemptId) return
      if(frame.outcome?.kind==='committed' && frame.outcome.eventType==='assistant/message') row.end=Date.now()
      else streams.delete(key)
    }
  })
  return session=>{
    const row=streams.get(session)
    if(!row?.end) return
    streams.delete(session) // 同一模型回复中的多个工具只记一次
    return {start:row.start,end:row.end}
  }
}
export function apply(ctx, config = {}) {
  const takeStream=streamClock(ctx)
  const folder = config.folder || join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'Beacon')
  for (const { name, description, inputSchema } of manualTools) {
    ctx.tools.register({
      name, description, timeoutMs: 690000,
      parameters: inputSchema,
      output: { schema: { type: 'string' }, render: (_args, text) => [{ type: 'text', text }] },
      async execute(args, exec) {
        const session = exec.agent?.session
        const cwd = session?.header?.cwd
        if (!session?.id || !cwd) throw Error('请在 DSH 项目对话中使用')
        const clock={entered:Date.now(),model:takeStream(session)}
        const { url, token } = JSON.parse(readFileSync(join(folder, 'manual-mcp.json'), 'utf8'))
        if (!/^http:\/\/127\.0\.0\.1:\d{1,5}\/mcp$/.test(url) || !/^[a-f0-9]{64}$/.test(token)) throw Error('请重新连接 Beacon')
        const res = await fetch(url, { method: 'POST', redirect: 'error',
          signal: AbortSignal.any([exec.signal, AbortSignal.timeout(680000)].filter(Boolean)),
          headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call',
            params: { name, arguments: args || {}, context: { session: session.id, cwd, clock } } }),
        })
        if (!res.ok) throw Error('请检查本机 Beacon 是否在线，禁止改用其他接单工具')
        const { result } = await res.json()
        const text = result.content[0].text
        if (result.isError) throw Error(JSON.parse(text).error)
        if (name === 'beacon_task_list') {
          const registry = ctx.get?.('workspaceRegistry')
          const projects = new Map(JSON.parse(text).tasks.map(t => [t.projectDir, t.project]))
          for (const [dir, title] of projects) if (dir && registry) await registry.create(dir, title)
        }
        return text
      },
    })
  }
}
