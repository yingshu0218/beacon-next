import { useState } from 'react'
import { tenderKinds, type TenderReport } from '../../packages/core/tenders'
import { api } from './api'
import { day, External, Sheet, time, useApp } from './ui'

type Page = { rows: TenderReport[]; before?: number }

// 只在打开时读快照。后续手工编辑、相同公告的再次发现都不会改变原回报。
export function TenderReports({ projectId, leadId, orderId, count }: {
  projectId: string; leadId?: string; orderId?: string; count?: number
}) {
  const { s } = useApp()
  const [open, show] = useState(false)
  const available = open && !orderId ? new Set(s.orders.map(o => o.id)) : undefined
  const [page, setPage] = useState<Page>()
  const [error, fail] = useState('')
  const [busy, setBusy] = useState(false)
  async function load(before?: number) {
    if (busy) return
    setBusy(true)
    fail('')
    show(true)
    if (!before) setPage(undefined)
    try {
      const next = await api<Page>('tenders/reports', { projectId, leadId, orderId, before })
      setPage(prev => before && prev ? { ...next, rows: [...prev.rows, ...next.rows] } : next)
    } catch (e) { fail((e as Error).message) }
    finally { setBusy(false) }
  }
  return <>
    <button type="button" className="link" disabled={busy} onClick={() => void load()}>
      原始回报{count ? ' · ' + count : ''}
    </button>
    {open && <Sheet title="原始回报" close={() => show(false)}>
      <div className="pad">
        {page && !page.rows.length && <p>没有原始回报。旧版历史记录可在执行单查看已收录线索。</p>}
        {page?.rows.map(({ data: t, at, attemptId, seq, row, taskName, orderId: source, duplicate, issues }) =>
          <article key={attemptId + '-' + seq + '-' + row} className="tender-report">
            <small>{day(at)} {time(at)} · {taskName} · {duplicate ? '重复发现' : '首次收录'}</small>
            <h3>{t.title}{t.lot && ' · ' + t.lot}</h3>
            <p>{[tenderKinds[t.kind], t.source, t.region, t.published, t.buyer, t.candidates, t.supplier, t.amount].filter(Boolean).join(' · ')}</p>
            {t.summary && <p>{t.summary}</p>}
            {t.extras?.map((f, i) => <p key={i}>{f.name}　{f.value}</p>)}
            {!!issues.length && <small className="warn">{issues.join(' · ')}</small>}
            <div className="tools">
              {t.url && <External href={t.url}>原文</External>}
              {!orderId && (available?.has(source)
                ? <a href={'#orders/' + source} onClick={() => show(false)}>查看执行单</a>
                : <small>执行记录已清理</small>)}
            </div>
            <details><summary>全部回报字段</summary><pre>{JSON.stringify(t, null, 2)}</pre></details>
          </article>)}
        {busy && <p>读取中…</p>}
        {error && <p role="alert" className="warn">{error}</p>}
        {(page?.before || error) && <button type="button" className="btn" disabled={busy}
          onClick={() => void load(page?.before)}>{error ? '重试' : '加载更早的回报'}</button>}
      </div>
    </Sheet>}
  </>
}
