import { xhsIntentKeys } from '../core/xhs-work.ts'
import { commitFile } from './atomic.ts'
import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { digestKey, intentSchema, proofSchema, protectionKeys, requireFact, type Intent, type Proof } from '../core/operations.ts'
import { taskBinding, type TaskBinding } from '../core/task-protocol.ts'
import type { Order } from '../core/model.ts'
import { isDyCommentTask } from '../core/model.ts'
import { isMutual } from '../core/mutual.ts'

const journalRow=z.strictObject({
  binding:taskBinding,intent:intentSchema,keys:z.array(z.string().regex(/^[0-9a-f]{64}$/)),
  stage:z.enum(['local','registering','armed','result']),proof:proofSchema.optional(),
})
type Row=z.infer<typeof journalRow>
function readRow(path:string) {
  return journalRow.parse(JSON.parse(readFileSync(path,'utf8')))
}
function replace(path:string,row:Row) {
  const tmp=path+'.'+crypto.randomUUID()+'.tmp'
  writeFileSync(tmp,JSON.stringify(row),{flag:'wx',mode:0o600,flush:true})
  commitFile(tmp,path)
}

/** 本机只允许从新建的独占意图开始写入。崩溃后只允许查询和补传，绝不重新执行。 */
export class OperationJournal {
  private owners=new Map<string,{id:string;profile:string;account:string}>()
  private dir:string
  private locks:string
  constructor(private folder:string) {
    this.dir=join(folder,'receipts','operations')
    this.locks=join(this.dir,'locks')
    mkdirSync(this.locks,{recursive:true,mode:0o700})
  }
  private path(id:string) { return join(this.dir,z.uuid().parse(id)+'.json') }
  protection(o:Order,target:string) {
    const account=join(this.folder,'receipts',digestKey(o.account.platform+'|'+o.account.account))
    return Object.fromEntries((['follow','message'] as const).map(action=>{
      const legacy=existsSync(join(account,digestKey(action+'|'+target)))
      const key=digestKey(JSON.stringify([o.account.platform,o.account.account,action,target]))
      return [action,legacy?'legacy':existsSync(join(this.locks,key))?'protected':undefined]
    }))
  }
  private checkLegacy(o:Order,i:Intent) {
    const receipts=join(this.folder,'receipts')
    const account=join(receipts,digestKey(o.account.platform+'|'+o.account.account))
    const action=i.action==='greet'?'greetById':i.action
    const key=i.action==='send'?i.target+'|'+i.text:i.target
    if(['follow','message','publish','send','greetById'].includes(action))
      requireFact(!existsSync(join(account,digestKey(action+'|'+key))),'本机存在历史或未决操作')
    if(action==='follow') requireFact(!this.protection(o,i.target).message,'本机已有私信或保护')
    for(const hash of xhsIntentKeys(o,i))
      requireFact(!o.xhsProtections?.includes(hash) && !existsSync(join(this.locks,hash)),
        '本机或项目已有同一评论、同篇用户、前置关注或私信保护')
    if(i.noteId && !isMutual(o.task.kind) && o.task.kind!=='dy_comment_dm') {
      requireFact(/^[\w-]+$/.test(i.noteId),'作品标识无效')
      const file=join(receipts,isDyCommentTask(o.task.kind)?'dy':'xhs',digestKey(o.project.id),i.noteId+'.json')
      if(existsSync(file)) {
        const row=JSON.parse(readFileSync(file,'utf8'))
        const known=[...row.users,...(row.skipped??[])]
        requireFact(!row.done && !row.pending && !known.includes(i.target) &&
          !known.includes(digestKey(i.noteId+'|'+i.target)),'本机作品或评论存在历史保护')
      }
    }
  }
  begin(o:Order,binding:TaskBinding,input:Intent) {
    requireFact(!this.blocked(o.id,o.account.profile,o.account.account),'本机有无法核实的回执，暂时禁止写入')
    const intent=intentSchema.parse(input)
    const id=intent.operationId
    requireFact(o.id===binding.id && o.attempts.at(-1)?.id===binding.attempt &&
      o.account.account===intent.account && o.account.profile===intent.profile,'本机意图归属不一致')
    this.checkLegacy(o,intent)
    const row:Row={intent,binding,keys:protectionKeys(o,intent),stage:'local'}
    const path=this.path(id)
    writeFileSync(path,JSON.stringify(row),{flag:'wx',mode:0o600,flush:true})
    this.owners.set(id+'.json',{id:o.id,profile:intent.profile,account:intent.account})
    try {
      for(const key of row.keys)
        writeFileSync(join(this.locks,key),id,{flag:'wx',mode:0o600,flush:true})
      row.stage='registering'
      replace(path,row)
    } catch(e) {
      this.release(row)
      throw Error('本机操作保护冲突或登记失败，未执行写入',{cause:e})
    }
    return {
      arm:(permit:{operationId:string;keys:string[];deadline:number})=>{
        requireFact(!this.blocked(o.id,o.account.profile,o.account.account),'本机回执待核实')
        requireFact(row.stage==='registering' && permit.operationId===id &&
          JSON.stringify(permit.keys)===JSON.stringify(row.keys) && permit.deadline===o.deadline &&
          Date.now()>=o.start && Date.now()<o.deadline,'本机与中台许可不一致或授权失效')
        row.stage='armed'
        replace(path,row)
      },
      result:(input:Proof)=>{
        const proof=proofSchema.parse(input)
        requireFact(proof.operationId===id && proof.target===intent.target && proof.account===intent.account &&
          (row.stage==='armed' || (row.stage==='registering' && proof.result==='notSubmitted')),'操作结果与本机意图不一致')
        row.stage='result'
        row.proof=proof
        replace(path,row)
      },
    }
  }
  private release(row:Row) {
    for(const key of row.keys) {
      const lock=join(this.locks,key)
      if(existsSync(lock) && readFileSync(lock,'utf8')===row.intent.operationId) unlinkSync(lock)
    }
    unlinkSync(this.path(row.intent.operationId))
    this.owners.delete(row.intent.operationId+'.json')
  }
  acknowledge(operationId:string,accepted:string) {
    const path=this.path(operationId)
    if(!existsSync(path)) return
    const row=this.verified(operationId+'.json')
    // 只有双方都能证明未提交才解除本机占用。已提交失败、待核实和已确认均永久保护。
    if((accepted==='absent' && ['local','registering'].includes(row.stage)) ||
      (accepted==='notSubmitted' && (row.stage==='registering' || row.proof?.result==='notSubmitted'))) this.release(row)
    else if(!['pending','absent'].includes(accepted)) {
      unlinkSync(path)
      this.owners.delete(operationId+'.json')
    }
  }
  private verified(file:string) {
    const row=readRow(join(this.dir,file))
    const {intent,proof,binding}=row
    const owner=this.owners.get(file)
    requireFact(file===intent.operationId+'.json' && (row.stage==='result')===!!proof &&
      (!proof || (proof.operationId===intent.operationId && proof.account===intent.account && proof.target===intent.target)) &&
      (!owner || (owner.id===binding.id && owner.profile===intent.profile && owner.account===intent.account)),'本机回执归属异常')
    this.owners.set(file,{id:binding.id,profile:intent.profile,account:intent.account})
    return row
  }
  scan(){
    const rows:Row[]=[],faults:({id:string;profile:string;account:string}|undefined)[]=[]
    try {
      for(const file of readdirSync(this.dir))if(file.endsWith('.json')){
        try {rows.push(this.verified(file))}
        catch {faults.push(this.owners.get(file))}
      }
    } catch {faults.push(undefined)}
    return {rows,faults}
  }
  blocked(id:string,profile:string,account?:string) {
    return this.scan().faults.some(o=>!o || o.id===id || o.profile===profile || o.account===account)
  }
  pending(){return this.scan().rows}
}
