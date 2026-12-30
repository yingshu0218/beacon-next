import { z } from 'zod'
import type { StepTime, TimingBatch } from '../../packages/core/step-times.ts'

const stamp=z.int().nonnegative()
export const pluginClock=z.object({entered:stamp,model:z.object({start:stamp,end:stamp}).optional()})
  .optional().catch(undefined)

// 一个模型请求可以被本机拦截，也可以产生多个 EGO 调用。调度耗时扣除所有子调用和显式等待。
export class ToolTimes {
  readonly call=crypto.randomUUID()
  private steps:StepTime[]=[]
  private cursor:number
  private first:number
  constructor(readonly op:string, received:number, clock?:z.infer<typeof pluginClock>,agent='DSH'){
    const entered=clock && clock.entered<=received && received-clock.entered<60000 ? clock.entered : received
    this.first=this.cursor=entered
    const model=clock?.model
    if(entered===clock?.entered && model && model.end<=entered && model.start<=model.end && entered-model.start<3600000) {
      this.first=this.cursor=model.start
      this.span(agent==='Hermes'?'hermes.request':'dsh.stream','model',model.end)
      this.span(agent==='Hermes'?'hermes.schedule':'dsh.schedule','dispatch',entered)
    }
    if(entered!==received) this.span('plugin.transport','dispatch',received)
  }
  private span(method:string,reason:string,end:number,planned?:number){
    const start=this.cursor
    this.cursor=Math.max(start,end)
    this.steps.push({seq:this.steps.length+1,method,reason,phase:this.op,start,end:this.cursor,status:'ok',planned})
  }
  hasBrowser=false
  browser(batch:TimingBatch):TimingBatch {
    this.hasBrowser=true
    if(!batch.part) {
      this.span('client.prepare','dispatch',batch.start)
      this.cursor=Math.max(this.cursor,batch.end)
    }
    return {...batch,layer:'browser',parent:this.call}
  }
  wait(start:number,end:number,planned:number) {
    this.span('client.prepare','dispatch',start)
    this.span('client.wait','technicalWait',end,planned)
  }
  finish(id:string,attempt:string,end:number,status:TimingBatch['status'],operationId?:string):TimingBatch {
    this.span(this.steps.length?'client.finish':'client.execute','dispatch',end)
    if(status==='error') this.steps.at(-1)!.status='error'
    return {id,attempt,call:this.call,op:this.op,part:0,layer:'tool',start:this.first,end:this.cursor,
      status,operationId,steps:this.steps}
  }
}
