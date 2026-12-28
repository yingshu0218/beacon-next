import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import type { ZodType } from 'zod'
import { timingBatch, type TimingBatch } from '../../packages/core/step-times.ts'
import { atomic } from './updates.ts'

// 独立于业务回执。按调用编号分片幂等重传，网络中断不触发浏览器重试。
export class UploadQueue<T> {
  private busy=false
  constructor(private root:()=>string,private send:(batch:T)=>Promise<unknown>,private warn:(message:string)=>void,
    private name:string,private schema:ZodType<T>,private filename:(batch:T)=>string,private label:string){}
  private dir(){return join(this.root(),this.name)}
  add(batch:T) {
    const dir=this.dir()
    mkdirSync(dir,{recursive:true})
    const safe=this.schema.parse(batch)
    atomic(join(dir,this.filename(safe)+'.json'),safe)
  }
  async flush(){
    if(this.busy) return
    this.busy=true
    try {
      const dir=this.dir()
      if(!existsSync(dir))return
      for(const name of readdirSync(dir).filter(n=>n.endsWith('.json')).sort().slice(0,32)){
        const path=join(dir,name)
        try {
          const batch=this.schema.parse(JSON.parse(readFileSync(path,'utf8')))
          await this.send(batch)
          unlinkSync(path)
        } catch(error) {
          if(!(error as {rejected?:boolean}).rejected) throw error
          this.warn(this.label+'被拒收，请检查本机 '+this.name)
        }
      }
    } catch { this.warn(this.label+'待传，将自动重试') }
    finally {this.busy=false}
  }
}
export class TimingQueue extends UploadQueue<TimingBatch> {
  constructor(root:()=>string,send:(batch:TimingBatch)=>Promise<unknown>,warn:(message:string)=>void) {
    super(root,send,warn,'timing-outbox',timingBatch,b=>b.start+'-'+b.call+'-'+b.part,'步骤计时')
  }
}
