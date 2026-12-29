import type { DatabaseSync } from 'node:sqlite'
import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { State } from '../../packages/core/model.ts'
import { checkRole } from '../../packages/core/tender-intake.ts'
import { tenderProject } from '../../packages/core/tender-save.ts'
import { miningGuide, reportFormat, type MiningJob, type MiningSeed } from '../../packages/core/tender-mining.ts'
import { checkReport, miningGraph, snapshot, type MiningRecord, type MiningReport } from './mining-graph.ts'

const id = z.string().trim().min(1).max(100)
const scope = z.strictObject({ projectId: id, jobId: id.optional() })
const review = scope.required().extend({ version: z.int().nonnegative(), reason: z.string().trim().min(1).max(1400), report: z.unknown() })
const start = z.strictObject({
  projectId: id, leadIds: z.array(id).min(1).max(100), name: z.string().trim().min(1).max(160),
  region: id, months: z.int().min(1).max(60), agent: id, profile: id.optional(), token: z.string().regex(/^[a-f0-9]{64}$/),
})
const packet = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('claim'), id }),
  z.strictObject({ action: z.literal('lookup'), id, query: id }),
  z.strictObject({ action: z.literal('report'), id, report: z.unknown() }),
])
const digest = (s: string) => createHash('sha256').update(s).digest('hex')
type Entry = { info: string; seeds: string; report: string | null }
const unpack = (r: Entry): MiningRecord => ({
  job: JSON.parse(r.info), seeds: JSON.parse(r.seeds), report: r.report ? JSON.parse(r.report) : undefined,
})
const expired = (job: MiningJob) => !job.ended && Date.now() - job.created > 48 * 3600000

// 挖掘回报与首轮线索、客户端执行单、心跳完全隔离。每次提交通过一次 SQL 同时落报告和状态。
export function openMining(db: DatabaseSync, eligible: (s:State, projectId:string)=>
    (NonNullable<State['tenders']>[number] & Pick<MiningSeed,'triage'>)[]) {
  db.exec('CREATE TABLE IF NOT EXISTS tender_mining(id TEXT PRIMARY KEY, project TEXT NOT NULL, token TEXT UNIQUE NOT NULL, ' +
    'created INTEGER NOT NULL, info TEXT NOT NULL, seeds TEXT NOT NULL, report TEXT);' +
    'CREATE INDEX IF NOT EXISTS tender_mining_project ON tender_mining(project,created);' +
    'CREATE TABLE IF NOT EXISTS tender_mining_reviews(job TEXT NOT NULL, version INTEGER NOT NULL, at INTEGER NOT NULL, ' +
    'reason TEXT NOT NULL, report TEXT NOT NULL, PRIMARY KEY(job,version))')
  const byKey = db.prepare('SELECT id,project,info,seeds,report FROM tender_mining WHERE token=?')
  const update = db.prepare('UPDATE tender_mining SET info=?,report=? WHERE id=? AND report IS NULL')
  const amend = (job: MiningJob, report?: MiningReport) => {
    if (!update.run(JSON.stringify(job), report ? JSON.stringify(report) : null, job.id).changes)
      throw Error('任务已结束')
    return job
  }
  const latest = db.prepare('SELECT version,at,reason,report FROM tender_mining_reviews WHERE job=? ORDER BY version DESC LIMIT 1')
  const reviewed = db.prepare('SELECT version,at,reason,report FROM tender_mining_reviews WHERE job=? AND version=?')
  function records(projectId: string, jobId?: string, original = false, version?: number) {
    const data = db.prepare('SELECT info,seeds,report FROM tender_mining WHERE project=? AND (? IS NULL OR id=?) ORDER BY created DESC')
      .all(projectId, jobId ?? null, jobId ?? null)
    return data.map(row => {
      const record = unpack(row as Entry)
      if (expired(record.job)) record.job.state = 'expired'
      if (record.report && !original) {
        const r = version === undefined ? latest.get(record.job.id) : reviewed.get(record.job.id, version)
        if (version !== undefined && !r) throw Error('未找到指定的挖掘复核版本')
        if (r) {
          record.report = JSON.parse(String(r.report)) as MiningReport
          record.job.review = { version: Number(r.version), at: Number(r.at), reason: String(r.reason),
            works: record.report.works.length, findings: record.report.findings.length, summary: record.report.summary }
        }
      }
      return record
    })
  }
  return {
    reviewedGraph(state:State,projectId:string,jobId:string,version:number) {
      tenderProject(state,projectId)
      return miningGraph(records(projectId,jobId,false,version))
    },
    create(state: State, input: unknown) {
      const { projectId, leadIds, name, agent, months, region, token, profile } = start.parse(input)
      tenderProject(state, projectId)
      checkRole('mine',agent,profile)
      if (new Set(leadIds).size !== leadIds.length) throw Error('请选择不同的线索')
      const hash = digest(token)
      const old = byKey.get(hash)
      if (old) {
        const { job, seeds } = unpack(old as Entry)
        if (job.projectId !== projectId || job.name !== name || job.agent !== agent || job.profile !== profile || job.months !== months ||
          job.region !== region || seeds.map(t => t.id).join() !== leadIds.join()) throw Error('任务凭据已使用')
        return job
      }
      const index = new Map(eligible(state,projectId).map(t => [t.id,t]))
      const seeds = leadIds.map((leadId, i) => {
        const row = index.get(leadId)
        if (!row) throw Error('只能深挖本项目已整理且标为有价值的有效线索')
        return {...snapshot(row, i + 1),triage:row.triage}
      })
      const job: MiningJob = { id: randomUUID(), projectId, created: Date.now(), state: 'waiting', count: seeds.length,
        name, agent, profile, region, months }
      db.prepare('INSERT INTO tender_mining(id,project,token,created,info,seeds) VALUES(?,?,?,?,?,?)')
        .run(job.id, projectId, hash, job.created, JSON.stringify(job), JSON.stringify(seeds))
      return job
    },
    read(state: State, input: unknown) {
      const { projectId, jobId, original } = scope.extend({ original: z.boolean().optional() }).parse(input)
      tenderProject(state, projectId)
      return miningGraph(records(projectId, jobId, original))
    },
    // 管理端复核只追加版本。领取令牌不能修改报告，也不派发新的执行任务。
    review(state: State, input: unknown) {
      const { projectId, jobId, version, reason, report } = review.parse(input)
      tenderProject(state, projectId)
      const record = records(projectId, jobId)[0]
      if (!record?.report || record.job.state !== 'done') throw Error('只能复核本项目已完成的挖掘报告')
      if ((record.job.review?.version || 0) !== version) throw Error('档案已有新版本，请重新核对')
      const data = checkReport(report, record.seeds, true)
      miningGraph([{ ...record, report: data }])
      db.prepare('INSERT INTO tender_mining_reviews(job,version,at,reason,report) VALUES(?,?,?,?,?)')
        .run(jobId, version + 1, Date.now(), reason, JSON.stringify(data))
      return { jobId, version: version + 1, works: data.works.length, findings: data.findings.length }
    },
    stop(state: State, input: unknown) {
      const { projectId, jobId } = scope.required().parse(input)
      tenderProject(state, projectId)
      const job = records(projectId, jobId)[0]?.job
      if (!job || job.ended || expired(job)) throw Error('该任务不可停止')
      return amend({ ...job, state: 'stopped', ended: Date.now() })
    },
    agent(state: State, token: string, input: unknown) {
      const req = packet.parse(input)
      const entry = byKey.get(digest(token))
      if (!entry || req.id !== entry.id) throw Object.assign(Error('任务凭据无效'), {statusCode: 403})
      const { job, seeds, report } = unpack(entry as Entry)
      const p = tenderProject(state, job.projectId)
      if (job.state === 'stopped' || expired(job)) throw Error('任务已停止或到期')
      if (req.action === 'report') {
        if (!job.started) throw Error('请先领取本任务')
        const data = checkReport(req.report, seeds)
        if (report) {
          if (JSON.stringify(report) === JSON.stringify(data)) return job
          throw Error('本批已完成，不能覆盖已收录的报告')
        }
        const done: MiningJob = { ...job, state: 'done', ended: Date.now(), summary: data.summary,
          works: data.works.length, findings: data.findings.length,
          sources: new Set(data.findings.flatMap(f => f.links)).size }
        miningGraph([{ job: done, seeds, report: data }])
        return amend(done, data)
      }
      if (report) throw Error('本批已完成')
      if (!job.started) {
        if (req.action !== 'claim') throw Error('请先领取本任务')
        job.started = Date.now()
        job.state = 'running'
        amend(job)
      }
      const history = records(job.projectId).filter(r => r.report)
      const backed = new Set(seeds.map(t => t.id))
      if (req.action === 'lookup') {
        const needle = req.query.toLowerCase()
        const rows = state.tenders?.filter(t => t.projectId === p.id && [t.title, t.projectName, t.code, t.region, t.buyer,
          t.supplier, t.agency, t.candidates, ...t.parties?.map(v => v.name) || []].some(v => v?.toLowerCase().includes(needle)))
        const findings = history.flatMap(r => r.report!.findings).filter(f => [f.company, f.title, f.detail, f.related]
          .some(v => v.toLowerCase().includes(needle))).slice(0, 50)
        return { notices: rows?.slice(0, 40).map(t => snapshot(t, 0)), findings }
      }
      const previous = history.flatMap(r => r.report!.findings.filter(f => backed.has(r.seeds[f.ref-1].id))).slice(0, 100)
      const raw = db.prepare('SELECT data FROM tender_reports WHERE project=? AND lead=? ORDER BY id DESC LIMIT 3')
      const originals = seeds.flatMap(t => raw.all(job.projectId, t.id).map(r => {
        const { data, at, issues } = JSON.parse(String(r.data))
        return { ref: t.ref, at, issues, original: snapshot({ ...data, id: t.id, version: t.version }, t.ref) }
      }))
      return { job, project: { name: p.name, description: p.description, keywords: p.keywords }, guide: miningGuide, seeds,
        originals, previous, reportFormat }
    },
  }
}
