import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import type { Store } from '../apps/server/store.ts'
import type { State } from '../packages/core/model.ts'
import { prepareDailyTasks, verifyDailyTasks } from '../packages/core/task-retirement.ts'

// 在预演任何命令之前记录基线，避免用共享对象和自身比较。
function preservedData({ tasks, dailyGoals, ...other }: State) {
  return createHash('sha256').update(JSON.stringify(other)).digest('hex')
}

// 应用时中台须已停机。openStore 持有内存快照，不能与离线工具交替写同一个 workspace。
function run() {
  const { values } = parseArgs({
    options: {
      'dry-run': { type: 'boolean' },
      apply: { type: 'boolean' },
      db: { type: 'string' },
      out: { type: 'string' },
    },
  })
  const apply = !!values.apply
  if (!values.db || apply === !!values['dry-run'] || (apply ? !values.out : values.out !== undefined))
    throw Error('请指定 --dry-run --db <sqlitePath> 或 --apply --db <sqlitePath> --out <auditDir>')
  if (!statSync(values.db).isFile()) throw Error('未找到 SQLite 文件')
  const db = new DatabaseSync(values.db, { readOnly: !apply })
  const mode = apply ? 'apply' : 'dry-run'
  try {
    if (apply) db.exec('BEGIN IMMEDIATE')
    const select = db.prepare('SELECT data FROM workspace WHERE id=1')
    const read = (): Store => {
      const data = select.get()?.data
      if (typeof data !== 'string') throw Error('未找到工作区')
      return JSON.parse(data)
    }
    const store = read(),
      now = Date.now()
    const baseline = apply && preservedData(store.state)
    const { report, next, oldTasks, removedGoals, tasks } = prepareDailyTasks(store.state, now)
    // 版本接口也持有旧 Task 的完整副本。只移出同一 ID、同一项目的版本链，随审计一起离线保存。
    const versions = { ...store.versions }
    const oldVersions: Store['versions'] = {}
    if (report.alreadyApplied && tasks.some((t) => versions[t.id]?.[0] && !isDeepStrictEqual(versions[t.id][0], t))) {
      report.alreadyApplied = false
      report.errors.push('已存在的模板与创建时的版本不一致')
    }
    for (const t of oldTasks) {
      if (!Object.hasOwn(versions, t.id)) continue
      if (versions[t.id].some((v) => v.id !== t.id || v.projectId !== t.projectId))
        report.errors.push('模板版本链存在跨项目或模板依赖 ' + t.id)
      oldVersions[t.id] = versions[t.id]
      delete versions[t.id]
    }
    report.ok = !report.errors.length
    if (!apply || report.alreadyApplied || !report.ok) return { mode, ...report }
    for (const t of tasks) {
      if (Object.hasOwn(store.versions ?? {}, t.id) || store.state.tasks.some((old) => old.id === t.id))
        throw Error('新模板 ID 冲突')
      versions[t.id] = [t]
    }

    const out = values.out!
    mkdirSync(out, { recursive: true, mode: 0o700 })
    const auditFile = join(out, 'daily-tasks-' + now + '-' + randomUUID() + '.json')
    // 不复制凭据、配对令牌或无关项目资料。下列为全部被替换的定义、版本和空快照。
    writeFileSync(auditFile, JSON.stringify({ now, report, oldTasks, oldVersions, removedGoals }, null, 2), {
      flag: 'wx',
      mode: 0o600,
      flush: true,
    })
    const encoded = JSON.stringify({ ...store, state: next, versions })
    if (db.prepare('UPDATE workspace SET data=? WHERE id=1').run(encoded).changes !== 1) throw Error('工作区写入失败')
    const saved = read()
    if (JSON.stringify(saved) !== encoded) throw Error('写后回读不一致')
    const { tasks: beforeTasks, dailyGoals: beforeGoals } = store.state
    const { tasks: afterTasks, dailyGoals: afterGoals } = saved.state
    const deleted = new Set(oldTasks.map((t) => t.id)),
      created = new Set(tasks.map((t) => t.id))
    const removed = new Set(removedGoals.map((g) => g.id))
    if (
      baseline !== preservedData(saved.state) ||
      JSON.stringify(beforeTasks.filter((t) => !deleted.has(t.id))) !==
        JSON.stringify(afterTasks.filter((t) => !created.has(t.id))) ||
      JSON.stringify((beforeGoals ?? []).filter((g) => !removed.has(g.id))) !==
        JSON.stringify(afterGoals?.filter((g) => !created.has(g.taskId)))
    )
      throw Error('保留数据不一致，取消迁移')
    verifyDailyTasks(saved.state, now)
    db.exec('COMMIT')
    return { mode, ...report, auditFile }
  } finally {
    if (db.isTransaction) db.exec('ROLLBACK')
    db.close()
  }
}

try {
  const result = run()
  console.log(JSON.stringify(result))
  if (!result.ok) process.exitCode = 1
} catch (error) {
  console.log(JSON.stringify({ ok: false, errors: [(error as Error).message] }))
  process.exitCode = 1
}
