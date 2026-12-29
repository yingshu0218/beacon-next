import type { TimingBatch } from '../../packages/core/step-times.ts'
import type { Incident, EvidenceUpload } from '../../packages/core/platform-evidence.ts'
import {upgrade} from '../../packages/core/migration.ts'
import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { reconcileXhs } from '../../packages/core/xhs-reconcile.ts'
import { join } from 'node:path'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { emptyState, type State } from '../../packages/core/model.ts'
import type { TenderReport } from '../../packages/core/tenders.ts'
import { taskAccounts } from '../../packages/core/accounts.ts'
import { tick } from '../../packages/core/domain.ts'
import { legacyContacts } from '../../packages/core/contacts.ts'
import { openMining } from './tender-mining.ts'
import { openDaily } from './tender-daily.ts'
import { openIntake } from './tender-intake.ts'
export const hash = (s: string) => createHash('sha256').update(s).digest('hex')
export const secret = () => randomBytes(32).toString('hex')
export const same = (a: string, b: string) => timingSafeEqual(Buffer.from(hash(a)), Buffer.from(hash(b)))

export type Store = {
  state: State
  credentials: Record<string, string>
  management?: string
  debugManagement?: string
  sink?: string
  pairs: Record<string, { id: string; expires: number; approved: boolean; auto?: { name: string; os: string } }>
  seen: Record<string, number | { at: number; orderIds: string[] }>
  versions: Record<string, State['tasks']>
}
/** 单进程中台。同步事务内不允许跨网络等待，防止并发设备覆盖对方的状态。 */
export function openStore(folder: string, deliveryOnly = false) {
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(join(folder, 'beacon.sqlite'))
  db.exec(
    'PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS workspace(id INTEGER PRIMARY KEY, data TEXT NOT NULL)',
  )
  const save = db.prepare('INSERT OR REPLACE INTO workspace VALUES(1,?)')
  // 原始回报按需分页读取，避免每次心跳克隆、序列化全部历史。
  db.exec(`CREATE TABLE IF NOT EXISTS tender_reports(
    id INTEGER PRIMARY KEY, project TEXT NOT NULL, lead TEXT NOT NULL, source_order TEXT NOT NULL,
    attempt TEXT NOT NULL, seq INTEGER NOT NULL, item INTEGER NOT NULL, data TEXT NOT NULL,
    UNIQUE(source_order,attempt,seq,item));
    CREATE INDEX IF NOT EXISTS tender_by_lead ON tender_reports(project,lead,id);
    CREATE INDEX IF NOT EXISTS tender_by_order ON tender_reports(project,source_order,id);`)
  const insertReport = db.prepare('INSERT INTO tender_reports(project,lead,source_order,attempt,seq,item,data) VALUES(?,?,?,?,?,?,?)')
  function tenderReports(query: { projectId: string; leadId?: string; orderId?: string; before?: number }) {
    const rows = db.prepare(`SELECT id,data FROM tender_reports WHERE project=? AND ${query.leadId ? 'lead' : 'source_order'}=?
      AND id < ? ORDER BY id DESC LIMIT 31`).all(query.projectId, query.leadId || query.orderId!, query.before || Number.MAX_SAFE_INTEGER)
    return { rows: rows.slice(0, 30).map(r => JSON.parse(String(r.data)) as TenderReport),
      before: rows.length > 30 ? Number(rows[29].id) : undefined }
  }
  db.exec(`CREATE TABLE IF NOT EXISTS platform_times(
    n INTEGER PRIMARY KEY, source_order TEXT NOT NULL, attempt TEXT NOT NULL,
    call TEXT NOT NULL, part INTEGER NOT NULL, data TEXT NOT NULL,
    UNIQUE(source_order,attempt,call,part));
    CREATE INDEX IF NOT EXISTS times_order ON platform_times(source_order,n);`)
  const insertTime=db.prepare('INSERT OR IGNORE INTO platform_times(source_order,attempt,call,part,data) VALUES(?,?,?,?,?)')
  function saveTime(batch:TimingBatch) {
    insertTime.run(batch.id,batch.attempt,batch.call,batch.part,JSON.stringify(batch))
  }
  function times(id:string,before=Number.MAX_SAFE_INTEGER) {
    const rows=db.prepare('SELECT n,data FROM platform_times WHERE source_order=? AND n<? ORDER BY n DESC LIMIT 41').all(id,before)
    return {rows:rows.slice(0,40).map(row=>JSON.parse(String(row.data)) as TimingBatch),
      before:rows.length>40?Number(rows[39].n):undefined}
  }
  // 证据独立存放，列表查询不加载截图，重传不覆盖原始证据。
  db.exec(`CREATE TABLE IF NOT EXISTS platform_incidents(
    n INTEGER PRIMARY KEY, source_order TEXT NOT NULL,attempt TEXT NOT NULL, call TEXT NOT NULL,
    summary TEXT NOT NULL, sealed TEXT, UNIQUE(source_order,attempt,call));
    CREATE INDEX IF NOT EXISTS incidents_by_order ON platform_incidents(source_order,n);`)
  const insertEvidence=db.prepare('INSERT OR IGNORE INTO platform_incidents(source_order,attempt,call,summary,sealed) VALUES(?,?,?,?,?)')
  function saveIncident(packet:EvidenceUpload) {
    const {sealed,...row}=packet
    insertEvidence.run(row.id,row.attempt,row.call,JSON.stringify(row),sealed??null)
  }
  function incidents(id:string,before=Number.MAX_SAFE_INTEGER) {
    const rows=db.prepare('SELECT n,summary FROM platform_incidents WHERE source_order=? AND n<? ORDER BY n DESC LIMIT 21').all(id,before)
    return {rows:rows.slice(0,20).map(row=>JSON.parse(String(row.summary)) as Incident),
      before:rows.length>20?Number(rows[19].n):undefined}
  }
  function incidentPhotos(id:string,attempt:string,call:string) {
    const row=db.prepare('SELECT sealed FROM platform_incidents WHERE source_order=? AND attempt=? AND call=?').get(id,attempt,call)
    return typeof row?.sealed==='string'?row.sealed:undefined
  }
  const row = db.prepare('SELECT data FROM workspace WHERE id=1').get()
  let live: Store = row
    ? JSON.parse(row.data as string)
    : { state: emptyState(), credentials: {}, pairs: {}, seen: {}, versions: {} }
  // 由部署配置决定，在首次 tick 生成计划单之前就生效。
  live.state.deliveryOnly = deliveryOnly
  // 旧版把任务模板当成项目类型。只去掉已停用的分类，保留客户编号、检索默认值和历史执行单。
  for (const p of live.state.projects) if (String(p.purpose) === 'tender') delete p.purpose
  for (const device of live.state.devices) {
    if ('capacity' in device) delete device.capacity
  }
  // 旧库没有操作手册；空数组表示未发布过，领取时使用内置默认手册。
  live.state.runbooks ??= []
  // 仅旧版库缺少 contacts。升级时一次性补录，不再从新报告推断实际发送结果。
  live.state.contacts ??= live.state.orders.flatMap(legacyContacts)
  // 旧版启用中的计划只授权了当时唯一的账号。必须在项目首次增加绑定前固定它。
  for (const plan of live.state.plans) {
    if (!plan.enabled || plan.accountIds) continue
    const task = live.state.tasks.find((t) => t.id === plan.taskId)
    const project = live.state.projects.find((p) => p.id === task?.projectId)
    const matches = task && project ? taskAccounts(project, { kind: task.kind }) : []
    if (matches.length === 1) plan.accountIds = [matches[0].account]
    else plan.enabled = false
  }
  upgrade(live.state,live.versions,Date.now())
  function tx<T>(fn: (s: Store, archive: (reports?: TenderReport[]) => void) => T): T {
    const next = structuredClone(live)
    const now = Date.now()
    tick(next.state, now)
    for (const [k, v] of Object.entries(next.pairs)) if (v.expires <= now) delete next.pairs[k]
    for (const [k, v] of Object.entries(next.seen))
      if ((typeof v === 'number' ? v : v.at) < now - 86400000) delete next.seen[k]
    const reports: TenderReport[] = []
    const result = fn(next, batch => { if (batch) reports.push(...batch) })
    if (result instanceof Promise) throw Error('异步操作不允许占用数据库事务')
    persist(next,reports)
    return result
  }
  function persist(next:Store,reports:TenderReport[],extra?:()=>void) {
    if (!reports.length && !extra) save.run(JSON.stringify(next))
    else {
      db.exec('BEGIN IMMEDIATE')
      try {
        for (const r of reports) {
          const o=!r.agent && next.state.orders.find(o=>o.id===r.orderId)
          if(o){
            const a=o.attempts.find(a=>a.id===r.attemptId)
            r.agent=a?.manual?.agent||(o.task.mode==='dsh'?'DSH':'外部 Agent')
            r.executor=next.state.devices.find(d=>d.id===a?.deviceId)?.name||a?.deviceId
            r.batch=o.batchId||o.id
          }
          insertReport.run(r.projectId, r.leadId, r.orderId, r.attemptId, r.seq, r.row, JSON.stringify(r))
        }
        extra?.()
        save.run(JSON.stringify(next))
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    }
    live = next
  }
  // 只从中台私有数据目录导入运维清单。沿用工作区原子提交，不开放在线纠正接口。
  const manifest=join(folder,'xhs-reconcile.json')
  if(row && existsSync(manifest)) {
    const batch=join(folder,'xhs-reconcile-'+crypto.randomUUID())
    try {
      const next=structuredClone(live)
      const changes=reconcileXhs(next.state,JSON.parse(readFileSync(manifest,'utf8')))
      if(Object.keys(changes).length) {
        writeFileSync(batch+'.before',row.data as string,{mode:0o600,flag:'wx',flush:true})
        persist(next,[])
      }
      renameSync(manifest,batch+'.applied')
      console.info('小红书互关历史核对完成，变更执行单数',Object.keys(changes).length)
    } catch {
      console.error('小红书互关历史核对清单处理异常，请检查备份与导入结果')
    }
  }
  const intake=openIntake(db,(state,reports,extra)=>persist({...live,state},reports,extra))
  const mining=openMining(db,intake.eligible)
  return {
    tx, tenderReports, intake, mining, daily:openDaily(db,intake,mining), saveTime, times, saveIncident, incidents, incidentPhotos,
    get data() {
      return live
    },
    close: () => db.close(),
  }
}
export type Workspace = ReturnType<typeof openStore>
