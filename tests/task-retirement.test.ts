import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { buildSync } from 'esbuild'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { openStore, type Store } from '../apps/server/store.ts'
import { Context, type AppContext } from '../apps/web/ui.tsx'
import { deviceDailyGoals } from '../packages/core/daily-goals.ts'
import { command } from '../packages/core/domain.ts'
import type { Plan, State, Task } from '../packages/core/model.ts'
import { composeTaskPreview, editPolicy } from '../packages/core/policy.ts'
import { prepareDailyTasks } from '../packages/core/task-retirement.ts'
import { bindings, legacyState } from './retirement-fixture.ts'

const script = 'scripts/prepare-daily-tasks.ts'
function database(t: TestContext, s = legacyState()) {
  const dir = mkdtempSync(join(tmpdir(), 'beacon-retire-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const dbPath = join(dir, 'beacon.sqlite'),
    out = join(dir, 'audit')
  const workspace = openStore(dir, true)
  workspace.tx((data) => {
    data.state = s
    data.credentials = { 'private-token': 'pc' }
    data.versions = Object.fromEntries(s.tasks.map((task) => [task.id, [task]]))
  })
  workspace.close()
  function read(): Store {
    const db = new DatabaseSync(dbPath, { readOnly: true })
    try {
      return JSON.parse(String(db.prepare('SELECT data FROM workspace WHERE id=1').get()!.data))
    } finally {
      db.close()
    }
  }
  function cli(apply: boolean, entry = script, expected = 0) {
    const result = spawnSync(
      process.execPath,
      [entry, apply ? '--apply' : '--dry-run', '--db', dbPath, ...(apply ? ['--out', out] : [])],
      { encoding: 'utf8' },
    )
    const json = JSON.parse(result.stdout)
    assert.equal(result.status, expected, result.stderr + JSON.stringify(json.errors))
    assert.equal(json.ok, expected === 0)
    return json
  }
  return { dir, dbPath, out, read, cli }
}

test('只读预演、单文件 CJS 迁移及幂等重跑，完整保留历史与另外两个项目', (t) => {
  const { dir, dbPath, out, read, cli } = database(t)
  const before = read(),
    bytes = readFileSync(dbPath)
  const dry = cli(false)
  assert.deepEqual(readFileSync(dbPath), bytes)
  assert.deepEqual(read(), before)
  assert.equal(existsSync(out), false)
  assert.equal(dry.deleteCount, 127)
  assert.equal(dry.historyCount, 30)
  assert.equal(dry.removeGoalCount, 1)
  assert.equal(dry.totalTarget, 300)
  assert.deepEqual(dry.targets, { mutual: 240, dy_comment: 40, xhs_leads: 20 })
  assert.deepEqual(dry.devices, [{ deviceId: 'pc', count: 16, totalTarget: 300 }])
  assert.equal(dry.previews.length, 16)
  assert.ok(dry.previews.every((r: { ok: boolean; write: boolean }) => r.ok && r.write))
  assert.equal(dry.previews.filter((r: { xhsOutreach?: string }) => r.xhsOutreach === 'project-v1').length, 4)
  assert.equal(dry.references.filter((r: Task) => r.kind.endsWith('_mutual')).length, 8)
  assert.doesNotMatch(JSON.stringify(dry), /private-token|旧名单|历史凭据|勿复制/)
  const single = join(dir, 'prepare.cjs')
  buildSync({ entryPoints: [script], platform: 'node', bundle: true, format: 'cjs', target: 'node24', outfile: single })
  const applied = cli(true, single)
  assert.equal(applied.alreadyApplied, false)
  const audit = JSON.parse(readFileSync(applied.auditFile, 'utf8'))
  assert.deepEqual(audit.oldTasks, before.state.tasks.slice(0, 127))
  assert.deepEqual(audit.removedGoals, [before.state.dailyGoals![3]])
  assert.equal(audit.report.comparison.length, 5)
  assert.equal(audit.report.counts.orders, 30)
  assert.doesNotMatch(JSON.stringify(audit), /private-token/)
  const after = read()
  const { tasks: old, dailyGoals: past, ...original } = before.state
  const { tasks, dailyGoals, ...preserved } = after.state
  assert.deepEqual(preserved, original)
  assert.deepEqual(after.credentials, before.credentials)
  assert.deepEqual(tasks.slice(16), old.slice(127))
  assert.deepEqual(
    dailyGoals!.slice(0, 4),
    past!.filter((_, i) => i !== 3),
  )
  assert.equal(dailyGoals!.length, 20)
  for (const task of old.slice(0, 127)) {
    assert.ok(!tasks.some((t) => t.id === task.id))
    assert.deepEqual(audit.oldVersions[task.id], before.versions[task.id])
    assert.equal(after.versions[task.id], undefined)
  }
  for (const t of old.slice(127)) assert.deepEqual(after.versions[t.id], before.versions[t.id])
  const goals = deviceDailyGoals(after.state, 'pc', Date.now())
  assert.equal(goals.length, 16)
  assert.equal(
    goals.reduce((n, g) => n + g.target, 0),
    300,
  )
  assert.ok(goals.every((g) => g.orders === 0 && g.status === '待派单' && g.account !== '易工获客'))
  assert.equal(new Set(tasks.map((t) => t.autoWorkDir).slice(0, 16)).size, 16)
  for (const t of tasks.slice(0, 16)) {
    assert.match(t.id, /^[a-f0-9-]{36}$/)
    assert.deepEqual(after.versions[t.id], [t])
    assert.ok(t.autoWorkDir && t.workDir === '' && !t.canonicalTaskId && !t.runbookId)
    assert.ok(t.mode === 'dsh' && t.bot === 'default' && t.daily?.enabled && t.daily.schedule === 'daily')
    const [, name, profile, dy, dyRef, xhs, xhsRef] = bindings.find(([id]) => id === t.projectId)!
    const douyin = t.kind.startsWith('dy_'),
      mutual = t.kind.endsWith('_mutual')
    const account = douyin ? dy : xhs
    const target = mutual ? (douyin ? 50 : 10) : douyin ? 10 : 5
    assert.equal(
      t.name,
      name +
        ' · ' +
        (name === '福建易工' ? '易工企业号 ' : '') +
        (douyin ? '抖音' : '小红书') +
        (mutual ? '私信互关' : '评论区留言') +
        ' · 每日',
    )
    assert.equal(goals.find((g) => g.taskId === t.id)?.profile, profile)
    assert.deepEqual(t.accountIds, [account])
    assert.equal(t.limit, target)
    assert.deepEqual(t.daily.accountTargets, [{ account, channel: t.kind === 'dy_comment' ? 'comment' : 'primary', target }])
    const preview = composeTaskPreview(after.state, t, true)
    if (mutual) {
      const prefix = douyin ? dyRef : xhsRef
      assert.deepEqual(t.params, {
        keyword: prefix,
        criteria: '筛选 ' + prefix,
        message: '邀请 ' + prefix,
        expandKeywords: douyin,
      })
    } else if (douyin) {
      assert.deepEqual(preview.allowed, ['comment'])
      assert.equal(t.params.dyChannels, 'comment')
      assert.deepEqual([t.params.perNoteLimit, t.params.dmLimit, t.params.dmPerNoteLimit], [3, 10, 10])
      assert.ok(t.params.replyHint && !t.params.message)
      if (name === '太极课程') assert.equal(t.params.criteria, '说明。在本单限额内针对不同潜在学员的原评论各定向回复一次。')
      if (name === '新联利') assert.equal(t.params.keyword, '厦门 租办公室')
    } else {
      assert.equal(preview.xhsOutreach, 'project-v1')
      const keywords: Record<string, string> = {
        路永泰: '波形护栏',
        新联利: '厦门办公室',
        太极课程: '厦门太极',
        鹭米音乐: '厦门尤克里里培训',
      }
      assert.deepEqual(t.params, {
        keyword: keywords[name],
        perNoteLimit: name === '新联利' ? 2 : 3,
        expandKeywords: name !== '新联利',
      })
    }
  }
  assert.equal(cli(true).alreadyApplied, true)
  assert.equal(readdirSync(out).length, 1)
  assert.deepEqual(read(), after)
  tasks[0].limit--
  const changed = prepareDailyTasks(after.state, Date.now())
  assert.equal(changed.report.alreadyApplied, false)
  assert.equal(changed.report.ok, false)
})

test('预检逐项阻断在途、窗口、控制、轮次、关联计划、活跃操作和跨项目依赖', () => {
  const checks: [RegExp, (s: State) => void][] = [
    ...(['scheduled', 'queued', 'running', 'recovering', 'waiting', 'paused'] as const).map(
      (status) =>
        [
          /在途执行单/,
          (s: State) => {
            s.orders[0].status = status
          },
        ] as [RegExp, (s: State) => void],
    ),
    [
      /未过窗/,
      (s) => {
        s.orders[1].deadline = s.now + 1
      },
    ],
    [
      /活跃控制/,
      (s) => {
        s.orders[1].control = 'stop'
      },
    ],
    [
      /轮次/,
      (s) => {
        s.orders[1].attempts[0].status = 'running'
      },
    ],
    [
      /pending/,
      (s) => {
        s.operations![0].status = 'pending'
      },
    ],
    [
      /submitted/,
      (s) => {
        s.operations![0].status = 'submitted'
      },
    ],
    [
      /计划/,
      (s) => {
        s.plans.push({ id: 'plan', enabled: true, taskId: s.tasks[0].id } as Plan)
      },
    ],
    [
      /计划/,
      (s) => {
        s.plans.push({ id: 'plan', enabled: false, taskId: s.tasks[0].id } as Plan)
      },
    ],
    [
      /计划/,
      (s) => {
        s.plans.push({ id: 'plan', dependsOn: s.orders[0].id, taskId: s.tasks.at(-1)!.id } as Plan)
      },
    ],
    [
      /跨项目/,
      (s) => {
        s.tasks.at(-1)!.canonicalTaskId = s.tasks[0].id
      },
    ],
    [
      /跨项目历史成果/,
      (s) => {
        s.archivedResults![0].dailyGoalId = s.dailyGoals![0].id
      },
    ],
    [
      /跨项目操作/,
      (s) => {
        s.operations![0].projectId = s.projects.at(-1)!.id
      },
    ],
    [
      /跨项目/,
      (s) => {
        s.orders.push({
          ...s.orders[0],
          id: 'other',
          task: s.tasks.at(-1)!,
          project: s.projects.at(-1)!,
          dependsOn: 'order0',
        })
      },
    ],
    [
      /跨项目/,
      (s) => {
        s.orders[0].dependsOn = 'other'
        s.orders.push({ ...s.orders[1], id: 'other', task: s.tasks.at(-1)!, project: s.projects.at(-1)! })
      },
    ],
    [
      /不唯一/,
      (s) => {
        s.tasks.push({ ...s.tasks[0], id: 'd5dd93ad-duplicate' })
      },
    ],
    [
      /参考模板缺失/,
      (s) => {
        s.tasks.shift()
      },
    ],
    [
      /绑定不符/,
      (s) => {
        s.projects[3].accounts[0].profile = 'Profile 8'
      },
    ],
    [
      /缺少必填/,
      (s) => {
        s.tasks[0].params.criteria = ' '
      },
    ],
  ]
  for (const [reason, change] of checks) {
    const s = legacyState()
    change(s)
    const before = structuredClone(s)
    const { report } = prepareDailyTasks(s, s.now)
    assert.equal(report.ok, false, String(reason))
    assert.match(report.errors.join(' '), reason)
    assert.deepEqual(s, before)
  }
  assert.throws(() => command(legacyState(), { op: 'run' }, Date.now(), 'offline-task'), /只允许新建模板/)
})

test('真实写入规范冲突导致预演和应用均拒绝，未创建审计或写入数据库', (t) => {
  const s = legacyState()
  for (const kind of ['xhs_leads', 'dy_comment']) {
    const id = editPolicy(
      s,
      {
        op: 'save',
        definition: {
          title: '只读',
          scope: { layer: 'template', kind },
          category: 'general',
          nature: 'enforced',
          body: '禁止提交',
          limits: { readOnly: true },
          change: '测试',
        },
      },
      'test',
    ).id
    editPolicy(s, { op: 'publish', id, revision: 1 }, 'test')
  }
  const { cli, read, out } = database(t, s)
  const before = read()
  for (const apply of [false, true]) {
    const report = cli(apply, script, 1)
    assert.equal(report.previews.filter((p: { ok: boolean }) => !p.ok).length, 8)
    assert.match(report.errors.join(' '), /只允许读取/)
    assert.deepEqual(read(), before)
    assert.equal(existsSync(out), false)
  }
})

test('应用必须显式给出唯一模式和审计目录，备份无法落盘时不写库', (t) => {
  const { dbPath, cli, read, out } = database(t)
  const before = read()
  for (const args of [['--apply'], ['--dry-run', '--apply', '--out', out], []]) {
    const result = spawnSync(process.execPath, [script, '--db', dbPath, ...args], { encoding: 'utf8' })
    assert.equal(result.status, 1)
    assert.equal(JSON.parse(result.stdout).ok, false)
  }
  writeFileSync(out, '不能覆盖的文件', { flag: 'wx' })
  cli(true, script, 1)
  assert.equal(readFileSync(out, 'utf8'), '不能覆盖的文件')
  assert.deepEqual(read(), before)
})

test('写后回读被篡改时回滚整个事务，保留落盘的迁移前备份', (t) => {
  const { dbPath, cli, read, out } = database(t)
  const before = read()
  const db = new DatabaseSync(dbPath)
  db.exec(
    "CREATE TRIGGER tamper AFTER UPDATE ON workspace BEGIN UPDATE workspace SET data=json_set(data,'$.state.orders',json('[]')) WHERE id=1; END",
  )
  db.close()
  assert.match(cli(true, script, 1).errors[0], /回读不一致/)
  assert.deepEqual(read(), before)
  assert.equal(readdirSync(out).length, 1)
})

test('原模板移除和归档均不能重派或恢复，详情保留证据并区分提示', async (t) => {
  const css = registerHooks({
    load: (url, ctx, next) => (url.endsWith('.css') ? { format: 'module', shortCircuit: true, source: '' } : next(url, ctx)),
  })
  t.after(() => css.deregister())
  const { Orders } = await import('../apps/web/results.tsx')
  const s = legacyState(),
    o = s.orders[0]
  o.deadline = s.now + 60000
  o.protocol = 2
  o.policy = composeTaskPreview(s, o.task, true)
  const value = { s, route: { id: o.id }, projectId: '' } as unknown as AppContext
  const render = () => renderToStaticMarkup(createElement(Context.Provider, { value }, createElement(Orders)))
  assert.match(render(), /恢复原单/)
  for (const archived of [true, false]) {
    if (archived) s.tasks[0] = { ...o.task, archived: true }
    else s.tasks.shift()
    o.status = 'failed'
    const html = render()
    assert.ok(html.includes((archived ? '模板已归档' : '原模板已移除') + '，无法恢复原单或重派。历史成果和证据保留。'))
    assert.match(html, /disabled="">新建执行单/)
    assert.doesNotMatch(html, />恢复原单</)
    assert.throws(() => command(s, { op: 'control', action: 'retry', id: o.id }), /原模板已归档或移除/)
    o.status = 'paused'
    assert.match(render(), /disabled="">恢复执行/)
    assert.throws(() => command(s, { op: 'control', action: 'resume', id: o.id }), /原模板已归档或移除/)
  }
})
