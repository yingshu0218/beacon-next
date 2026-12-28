import { z } from 'zod'

const name=z.string().regex(/^[a-zA-Z][a-zA-Z0-9_.]{0,63}$/)
const stamp=z.int().nonnegative()
export const stepTime=z.strictObject({
  reason:name.optional(),seq:z.int().positive(),method:name,phase:name.or(z.literal('')),
  start:stamp,end:stamp,planned:z.int().nonnegative().optional(),
  status:z.enum(['ok','error','interrupted']),
})
export type StepTime=z.infer<typeof stepTime>
export const timingBatch=z.strictObject({
  id:z.uuid(),attempt:z.uuid(),call:z.uuid(),part:z.int().nonnegative(),
  op:name,start:stamp,end:stamp,status:z.enum(['ok','error','interrupted','skipped']),
  layer:z.enum(['tool','browser']).optional(), parent:z.uuid().optional(), operationId:z.uuid().optional(),
  code:name.optional(),steps:z.array(stepTime).max(250),
})
export type TimingBatch=z.infer<typeof timingBatch>
export type TimePage={rows:TimingBatch[];before?:number}

// 起点单独落盘。超时或被停止时，不把缺失的终点算成成功。
export function parseSteps(raw:string,end:number) {
  const steps=new Map<number,StepTime>()
  for (const line of raw.split('\n')) {
    if(!line) continue
    try {
      const row=JSON.parse(line)
      if(row.start!==undefined) {
        const step=stepTime.parse({...row,end,status:'interrupted'})
        steps.set(step.seq,step)
      } else {
        const step=steps.get(row.seq)
        if(step) steps.set(row.seq,stepTime.parse({...step,end:row.end,status:row.status}))
      }
    } catch { /* 忽略进程中断时未写完的末行 */ }
  }
  return [...steps.values()]
}
