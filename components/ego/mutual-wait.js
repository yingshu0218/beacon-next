import { appendFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'

// 每次工具调用独享。仅报告标准组件实际抽取的等待，不接受智能体传入的时间。
export function mutualWait(file) {
  if (!file) return sleep
  return async ms => {
    appendFileSync(file, String(ms)+'\n', {mode:0o600})
    await sleep(ms)
  }
}
