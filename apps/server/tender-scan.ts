import { setTimeout as wait } from 'node:timers/promises'
import { externalTender, type Order, type State } from '../../packages/core/model.ts'
import { tenderFilters } from '../../packages/core/tender-task.ts'
import { sourceKey, type Notice } from '../../packages/core/tenders.ts'
import { searchTenders } from '../../packages/runtime/tender-search.ts'
import type { Workspace } from './store.ts'

function pending(s: State, o: Order) {
  return o.task.kind === 'tender_research' && !externalTender(o.task) && o.status === 'queued' && !o.tenderNotices &&
    (!o.dependsOn || s.orders.some(a => a.id === o.dependsOn && a.status === 'done'))
}

function seenFor(state: State, order: Order) {
  const keys = new Set((state.tenders || []).filter(t => t.projectId === order.project.id && t.url).map(t => sourceKey(t.url)))
  for (const other of state.orders) {
    if (other.id === order.id || other.project.id !== order.project.id) continue
    if (other.status === 'running' || other.status === 'queued')
      for (const n of other.tenderNotices || []) keys.add(sourceKey(n.url))
    // 已判为不匹配的公告仅对同一版任务去重，调整筛选条件后可再次研判。
    if (other.task.id === order.task.id && other.task.version === order.task.version)
      for (const url of other.tenderProcessed || []) keys.add(sourceKey(url))
  }
  return keys
}

// 单进程每次只扫描一张到期单。查询期间不占用事务，重启后未冻结候选的单据仍可重新搜索。
export async function scanNext(db: Workspace, shutdown: AbortSignal, search = searchTenders) {
  const state = db.data.state
  const order = state.orders.findLast(o => pending(state, o))
  if (!order) return
  const current = (s: State) => s.orders.find(o => o.id === order.id && o.start === order.start && pending(s, o))
  db.tx(({ state }) => {
    const o = current(state)
    if (o) o.message = '中台正在搜索全国公共资源交易平台'
  })
  const candidates = new Map<string, Notice>()
  let scanned = 0, requests = 0
  const signal = AbortSignal.any([shutdown, AbortSignal.timeout(Math.max(1, order.deadline - Date.now()))])
  try {
    const { keywords, pages, ...filters } = tenderFilters.parse(order.task.params)
    const terms = new Set(keywords.length ? keywords : [''])
    for (let page = 1; page <= pages && terms.size; page++) {
      for (const keyword of terms) {
        if (requests++) await wait(600, undefined, { signal })
        if (!current(db.data.state) || signal.aborted) return
        const result = await search({ ...filters, keyword, page }, (url, init) => fetch(url, {
          ...init, signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal,
        }))
        scanned += result.scanned
        if (!result.hasMore) terms.delete(keyword)
        for (const row of result.rows) {
          if (row.kind !== 'notice' && row.kind !== 'award') continue
          if (filters.stage !== 'all' && filters.stage !== row.kind) continue
          candidates.set(sourceKey(row.url), row)
        }
      }
    }
  } catch {
    if (!signal.aborted) db.tx(({ state }) => {
      const o = current(state)
      if (o) {
        o.status = 'failed'
        o.message = '交易平台查询未完成，可能需要验证或已限流。请稍后重试或缩小搜索范围。'
      }
    })
    return
  }
  if (signal.aborted) return
  db.tx(({ state }) => {
    const o = current(state)
    if (!o) return
    const seen = seenFor(state, o)
    const fresh = [...candidates].filter(([key]) => !seen.has(key)).map(([, n]) => n)
      .sort((a, b) => b.published.localeCompare(a.published))
    o.tenderNotices = fresh.slice(0, o.task.limit)
    const matched = o.tenderNotices.length
    o.stats = { scanned, matched, duplicates: candidates.size - fresh.length, read: 0, leads: 0 }
    if (!matched) {
      o.status = 'done'
      o.step = 3
      o.message = '已检索 ' + scanned + ' 条，去重后没有新匹配，未调用客户端 Agent'
    } else {
      o.step = 1
      o.message = '匹配 ' + matched + ' 份新公告，等待已授权的客户端研判'
    }
  })
}
