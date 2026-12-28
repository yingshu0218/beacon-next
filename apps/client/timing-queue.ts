import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { timingBatch, type TimingBatch } from '../../packages/core/step-times.ts'
import { atomic } from './updates.ts'

// 独立于业务回执。按调用编号分片幂等重传，网络中断不触发浏览器重试。
export class TimingQueue {
  private busy=false
  constructor(private root:()=>string,private send:(batch:TimingBatch)=>Promise<unknown>,private warn:(message:string)=>void){}
  private dir(){return join(this.root(),'timing-outbox')}
  add(batch:TimingBatch) {
    const dir=this.dir()
    mkdirSync(dir,{recursive:true})
    atomic(join(dir,batch.start+'-'+batch.call+'-'+batch.part+'.json'),timingBatch.parse(batch))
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
          const batch=timingBatch.parse(JSON.parse(readFileSync(path,'utf8')))
          await this.send(batch)
          unlinkSync(path)
        } catch(error) {
          if(!(error as {rejected?:boolean}).rejected) throw error
          this.warn('步骤计时被拒收，请检查本机 timing-outbox')
        }
      }
    } catch { this.warn('步骤计时待传，将自动重试') }
    finally {this.busy=false}
  }
}
