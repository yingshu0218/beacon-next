import { xhsIntentKeys } from '../core/xhs-work.ts'
import { isDeepStrictEqual } from 'node:util'
import { commitFile } from './atomic.ts'
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs'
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
const ownerSchema=z.strictObject({
  operationId:z.uuid(),orderId:taskBinding.shape.id,
  profile:intentSchema.shape.profile.regex(/\S/),account:intentSchema.shape.account.regex(/\S/),
})
type Owner=z.infer<typeof ownerSchema>
function ownership(row:Row):Owner {
  const {operationId,profile,account}=row.intent
  return {operationId,orderId:row.binding.id,profile,account}
}
function sameOwner(a:Owner,b:Owner) {
  return a.operationId===b.operationId && a.orderId===b.orderId && a.profile===b.profile && a.account===b.account
}
function readJson(path:string) {
  requireFact(lstatSync(path).isFile(),'回执文件异常')
  return JSON.parse(readFileSync(path,'utf8'))
}
function replace(path:string,row:Row) {
  const tmp=path+'.'+crypto.randomUUID()+'.tmp'
  writeFileSync(tmp,JSON.stringify(row),{flag:'wx',mode:0o600,flush:true})
  commitFile(tmp,path)
}

/** 本机只允许从新建的独占意图开始写入。崩溃后只允许查询和补传，绝不重新执行。 */
export class OperationJournal {
  private owners=new Map<string,Owner>()
  private index:string
  private dir:string
  private locks:string
  constructor(private folder:string) {
    this.dir=join(folder,'receipts','operations')
    this.locks=join(this.dir,'locks')
    this.index=join(this.dir,'owners')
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
    const row:Row={intent,binding:taskBinding.parse(binding),keys:protectionKeys(o,intent),stage:'local'}
    const path=this.path(id)
    writeFileSync(path,JSON.stringify(row),{flag:'wx',mode:0o600,flush:true})
    this.register(id+'.json',ownership(row))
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
        this.assertCurrent(row)
        row.stage='armed'
        replace(path,row)
      },
      result:(input:Proof)=>{
        const proof=proofSchema.parse(input)
        requireFact(proof.operationId===id && proof.target===intent.target && proof.account===intent.account &&
          (row.stage==='armed' || (row.stage==='registering' && proof.result==='notSubmitted')),'操作结果与本机意图不一致')
        this.assertCurrent(row)
        row.stage='result'
        row.proof=proof
        replace(path,row)
      },
    }
  }
  private register(file:string,owner:Owner) {
    mkdirSync(this.index,{recursive:true,mode:0o700})
    requireFact(lstatSync(this.index).isDirectory(),'回执归属目录异常')
    writeFileSync(join(this.index,file),JSON.stringify(ownerSchema.parse(owner)),{flag:'wx',mode:0o600,flush:true})
    this.owners.set(file,owner)
  }
  private assertCurrent(row:Row) {
    const file=row.intent.operationId+'.json'
    const raw=readJson(join(this.dir,file))
    this.verified(file,this.readOwner(file),raw)
    requireFact(isDeepStrictEqual(raw,JSON.parse(JSON.stringify(row))),'本机回执已变化')
  }
  private remove(id:string) {
    unlinkSync(this.path(id))
    unlinkSync(join(this.index,id+'.json'))
    this.owners.delete(id+'.json')
  }
  private release(row:Row) {
    this.verified(row.intent.operationId+'.json')
    for(const key of row.keys) {
      const lock=join(this.locks,key)
      if(existsSync(lock) && readFileSync(lock,'utf8')===row.intent.operationId) unlinkSync(lock)
    }
    this.remove(row.intent.operationId)
  }
  acknowledge(operationId:string,accepted:string) {
    const path=this.path(operationId)
    if(!existsSync(path)) return
    if(!this.owners.has(operationId+'.json'))this.scan()
    const row=this.verified(operationId+'.json')
    // 只有双方都能证明未提交才解除本机占用。已提交失败、待核实和已确认均永久保护。
    if((accepted==='absent' && ['local','registering'].includes(row.stage)) ||
      (accepted==='notSubmitted' && (row.stage==='registering' || row.proof?.result==='notSubmitted'))) this.release(row)
    else if(!['pending','absent'].includes(accepted)) {
      this.remove(operationId)
    }
  }
  private readOwner(file:string) {
    requireFact(lstatSync(this.index).isDirectory(),'回执归属目录异常')
    const owner=ownerSchema.parse(readJson(join(this.index,file)))
    const cached=this.owners.get(file)
    requireFact(owner.operationId+'.json'===file && (!cached || sameOwner(cached,owner)),'本机归属索引冲突')
    this.owners.set(file,owner)
    return owner
  }
  private verified(file:string,owner=this.readOwner(file),raw=readJson(join(this.dir,file))) {
    const row=journalRow.parse(raw)
    const {intent,proof}=row
    requireFact(file===intent.operationId+'.json' && (row.stage==='result')===!!proof &&
      (!proof || (proof.operationId===intent.operationId && proof.account===intent.account && proof.target===intent.target)) &&
      sameOwner(owner,ownership(row)),'本机回执归属异常')
    return row
  }
  scan(){
    const rows:Row[]=[],faults:(Owner|undefined)[]=[]
    try {
      const files=readdirSync(this.dir)
      const indexed=new Set<string>()
      if(files.includes('owners')) {
        requireFact(lstatSync(this.index).isDirectory(),'回执归属目录异常')
        for(const file of readdirSync(this.index)) indexed.add(file)
      }
      for(const file of files)if(/\.json$/i.test(file)){
        try {
          const owner=indexed.delete(file)?this.readOwner(file):undefined
          let raw
          try {raw=readJson(join(this.dir,file))}
          catch {faults.push(owner);continue}
          // 即使主记录其余部分已损坏，也不能忽略仍能读出的归属冲突。
          if(owner) {
            const {intent,binding,proof}=raw??{}
            const agrees=(value:unknown,expected:string)=>value===undefined || value===expected
            requireFact(agrees(intent?.operationId,owner.operationId) && agrees(binding?.id,owner.orderId) &&
              agrees(intent?.profile,owner.profile) && agrees(intent?.account,owner.account) &&
              agrees(proof?.operationId,owner.operationId) && agrees(proof?.account,owner.account) &&
              (!intent?.target || agrees(proof?.target,intent.target)),'回执与索引冲突')
          }
          if(!owner) {
            const legacy=this.verified(file,ownership(journalRow.parse(raw)),raw)
            requireFact(!this.owners.has(file),'归属索引丢失')
            this.register(file,ownership(legacy))
            rows.push(legacy)
          } else {
            try {rows.push(this.verified(file,owner,raw))}
            catch {faults.push(owner)}
          }
        } catch {faults.push(undefined)}
      }
      if(indexed.size) faults.push(undefined)
    } catch {faults.push(undefined)}
    return {rows,faults}
  }
  blocked(id:string,profile:string,account?:string,faults=this.scan().faults) {
    return faults.some(o=>!o || !account || o.orderId===id || o.profile===profile || o.account===account)
  }
  pending(){return this.scan().rows}
}
