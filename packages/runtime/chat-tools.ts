import {z} from 'zod'
import {action,type Actions} from './task-tools.ts'
import {requireFact} from '../core/operations.ts'
import {chatReply} from '../core/recruitment.ts'
import {reason} from './lead-tools.ts'

const imid=z.string().regex(/^[\w.:-]{1,256}$/)
export const chat:Actions={
  list:action('读取授权账号会话，按需筛选未读',{unread:z.boolean().default(true),maxScrolls:z.int().min(0).max(100).default(30)},
    async(ctx,args)=>{
      const r=await ctx.read('list',{...args,tab:'全部'})
      const rows=args.unread?r.unread:r.conversations
      for(const c of rows) if(c.imid && c.name && c.jobTitle)
        ctx.memory.set('row:'+c.imid,{imid:c.imid,name:c.name,jobTitle:c.jobTitle})
      return {...r,conversations:rows}
    }),
  open:action('打开并按编号、岗位、姓名核实会话',{imid},async(ctx,{imid})=>{
    const row=ctx.memory.get('row:'+imid)
    requireFact(row,'会话未在授权列表中核实')
    ctx.memory.delete('current')
    const r=await ctx.read('open',row)
    requireFact(r.imid===imid && r.target.jobTitle===row.jobTitle && r.conversation.name===row.name,'会话发生变化')
    ctx.memory.set('current',{...row,conversation:r.conversation})
    await ctx.report({type:'read',key:imid,summary:'已核实会话和岗位'})
    return r
  }),
  send:action('仅回复本轮已核实的待回复消息。按固定原文、话术编号或上下文模式操作',
    {imid,reason,template:z.int().min(1).max(100).optional(),text:z.string().max(1000).optional()},async(ctx,input)=>{
      const r=ctx.memory.get('current')
      requireFact(r && r.imid===input.imid && !r.conversation.handled && r.conversation.threadState==='needsReply' &&
        r.conversation.lastIncoming && !/不考虑|不感兴趣|不用了|不要联系|勿扰|已拒绝/.test(r.conversation.lastIncoming),
        '非当前会话、已处理、等待对方回复或已拒绝')
      const {name,jobTitle,imid}=r
      const text=chatReply(ctx.order.task.params,input)
      requireFact(!input.text || input.text.trim()===text,'不得修改已批准话术')
      const result=await ctx.write({action:'send',target:imid,job:jobTitle,recipient:name,text,template:input.template,reason:input.reason},
        'send',{imid,name,jobTitle,text},v=>v.verified && v.imid===imid && v.jobTitle===jobTitle && v.sent?.text===text?
          {result:'confirmed',outgoing:true,observed:'persisted',text,job:jobTitle,detail:'同一会话已新增本方消息'}:
          {result:'unknown',detail:'未核实新增消息，不重复发送'})
      ctx.memory.delete('current')
      return result
    }),
}
