import {z} from 'zod'
import type {State} from './model.ts'
import {greetingDay,xhsMessageId} from './mutual.ts'
import {digestKey,proofSchema,recalculate,requireFact} from './operations.ts'

// 运维离线核对。清单只包含操作关联、正文摘要与已核对的回执号，不接入派单或设备写入接口。
const selection=z.array(z.strictObject({
  orderId:z.uuid(),attemptId:z.uuid(),operationId:z.uuid(),day:z.iso.date(),
  fingerprint:z.string().regex(/^[a-f0-9]{64}$/),type:z.enum(['restore','withdraw']),
  receiptId:z.string().min(1).max(256)
})).min(1)

export function reconcileXhs(s:State,input:unknown,now=Date.now()) {
  const items=selection.parse(input)
  requireFact(new Set(items.map(i=>i.operationId)).size===items.length,'重复的操作编号')
  const all=s.operations??[]
  const byId=new Map(all.map(r=>[r.id,r]))
  const mutual=new Map(s.mutualRecords?.map(m=>[m.id,m]))
  const seen=new Set<string>()
  const changes=new Map<string,{withdraw:number;restore:number;before:number;after:number;unknown:number}>()
  for(const item of items) {
    const o=s.orders.find(o=>o.id===item.orderId),r=byId.get(item.operationId)
    requireFact(o && r && o.write && o.protocol===2 && ['done','stopped','partial','expired','failed'].includes(o.status) &&
      !o.control && o.attempts.every(a=>a.status!=='running') && o.task.kind==='xhs_mutual' &&
      r.orderId===o.id && r.kind===o.task.kind && r.attemptId===item.attemptId && r.platform==='小红书' &&
      r.account===o.account.account && greetingDay(r.at)===item.day && r.intent.action==='message' &&
      r.intent.text && r.metric==='sent' && !r.primary && r.linked,'操作不在指定已结束小红书互关范围内')
    const a=o.attempts.find(a=>a.id===r.attemptId),m=mutual.get(r.linked),i=r.intent
    requireFact(a && a.deviceId===r.deviceId && m && m.orderId===o.id && m.account===r.account &&
      m.userId===i.target && m.follow==='confirmed' && m.message===r.status && m.text===i.text &&
      item.fingerprint===digestKey(JSON.stringify([o.id,r.id,r.attemptId,r.account,i.target,i.text])),'原操作、正文与互关记录不一致')
    const restore=item.type==='restore'
    const actual=restore?'confirmed':'unknown'
    const code=restore?'xhsChatReadVerified':'xhsTemporaryIdWithdrawn'
    const last=r.evidence.at(-1)
    if(last?.code===code && last.correction && r.status===actual &&
        (restore?last.receiptId===item.receiptId:r.evidence.at(-2)?.receiptId===item.receiptId)) continue
    if(restore) {
      const id=item.receiptId
      requireFact(r.status==='unknown' && xhsMessageId(id,r.account,i.target) && !seen.has(id) &&
        !r.evidence.some(e=>e.observed==='rejected'||(e.receiptId && e.receiptId!==id)) &&
        !all.some(x=>x.id!==r.id && x.platform===r.platform && x.account===r.account &&
          x.evidence.some(e=>e.receiptId===id)) &&
        !s.contacts.some(c=>c.platform===r.platform && c.account===r.account && c.replyId===id),'补证编号或归属冲突')
      seen.add(id)
    } else {
      const stamp=Number(item.receiptId.split('-')[0])
      requireFact(r.status==='confirmed' && last?.accepted==='confirmed' && last.receiptId===item.receiptId &&
        last.text===i.text && last.outgoing && m.messageId===item.receiptId && stamp>=r.at && stamp<=last.recorded &&
        /^\d{13}-[a-zA-Z0-9]{8}$/.test(item.receiptId) &&
        !r.evidence.some(e=>e.receiptId && xhsMessageId(e.receiptId,r.account,i.target)),'仅允许撤销只凭临时编号的成功计数')
    }
    const detail=restore?'原会话回读核实双方编号、本方气泡、原文及正式消息编号，补记成功':
      '原回执仅有临时编号，撤销成功计数，保留待核实，禁止重发'
    const proof=proofSchema.parse({operationId:r.id,eventId:crypto.randomUUID(),target:i.target,account:r.account,
      result:actual,at:m.messageAt??r.at,detail,code,noteId:i.noteId,commentId:i.commentId,
      ...(restore && {receiptId:item.receiptId,text:i.text,outgoing:true})})
    const row=changes.get(o.id)??{withdraw:0,restore:0,before:o.stats.sent,after:0,unknown:0}
    row[item.type]++
    changes.set(o.id,row)
    r.status=actual
    r.evidence.push({...proof,recorded:now,agent:'Codex',orderId:o.id,deviceId:r.deviceId,
      attemptId:a.id,accepted:actual,correction:detail})
    m.message=actual
    m.messageDetail=detail
    if(restore) m.messageId=item.receiptId
    else delete m.messageId
  }
  for(const [id,row] of changes) {
    const o=s.orders.find(x=>x.id===id)!
    const followed=o.stats.followed
    recalculate(s,o)
    row.after=o.stats.sent
    row.unknown=o.stats.unknownMessages
    requireFact(row.after===row.before-row.withdraw+row.restore && o.stats.followed===followed,'纠正后计数不一致')
    o.attempts.at(-1)!.logs.push({at:now,step:0,message:'历史私信核对 · 撤销临时编号 '+row.withdraw+
      '，补记 '+row.restore+'，现确认 '+row.after+'，待核实 '+row.unknown+'。未执行发送。'})
  }
  return Object.fromEntries(changes)
}
