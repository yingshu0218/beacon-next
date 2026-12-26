import { unlinkSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { digest } from './ego.ts'
import { dateKey } from '../core/domain.ts'
import type { Result } from './ego.ts'
/** 提交前用排他创建持久化意图。进程崩溃、异常返回或收据缺失时永不自动重发。 */
export class Ledger {
  constructor(private dir: string) {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
  }
  known(action: string, key: string) {
    return existsSync(join(this.dir, digest(action + '|' + key)))
  }
  reserve(action: string, key: string) {
    const file = join(this.dir, digest(action + '|' + key))
    writeFileSync(file, 'pending', { flag: 'wx', mode: 0o600, flush: true })
    return (status: 'failed' | 'confirmed' | 'unknown' | 'requested') => {
      if (status === 'failed') unlinkSync(file)
      else writeFileSync(file, status, { flush: true })
    }
  }
  today(action: string) {
    const prefix = dateKey(Date.now()) + '-' + action + '-'
    return readdirSync(this.dir).filter((f) => f.startsWith(prefix) && f.endsWith('.ok')).length
  }
  async once(action: string, key: string, submit: () => Promise<Result>, confirm: (r: Result) => boolean,
    count: (r: Result) => boolean = () => true) {
    const identity = digest(action + '|' + key)
    const entry = join(this.dir, identity)
    if (existsSync(entry)) {
      const state = readFileSync(entry, 'utf8')
      if (state === 'confirmed') return { already: true }
      throw Error('上次操作未得到明确回执，请先人工核对')
    }
    writeFileSync(entry, 'pending', { flag: 'wx', mode: 0o600, flush: true })
    const reply = await submit()
    if (!confirm(reply)) throw Error('未核实提交结果，请人工核对')
    // 已确认的“跳过/不发送”也写入 once 防重，但只有真正确认发送才占当日发送额度。
    if (count(reply)) writeFileSync(join(this.dir, dateKey(Date.now()) + '-' + action + '-' + identity + '.ok'), '1', {
      mode: 0o600,
    })
    writeFileSync(entry, 'confirmed', { flush: true })
    return reply
  }
}
