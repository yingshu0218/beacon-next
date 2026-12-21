import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { makeServer } from '../apps/server/api.ts'
import { saveDelivery, manualFiles } from '../apps/client/delivery.ts'
import { claim, command, manualClaim, manualReport, report } from '../packages/core/domain.ts'
import { emptyState, type Order, type State } from '../packages/core/model.ts'
import {
  DEFAULT_RUNBOOK_CONTENT, builtinRunbook, canonicalJson, defaultRunbookContent, latestPublishedRunbook,
  defaultUnifiedRunbookContent, runbookContentSchema, runbookSha, type Runbook, type RunbookContent,
  type RunbookContentV1, type RunbookRef,
} from '../packages/core/runbook.ts'
import {
  DECISION_FORMAT, decisionPromptFromRunbook, noteSelectionPromptFromRunbook, workflowFromRunbook,
} from '../packages/core/runbook-text.ts'
import { commentJob } from '../packages/runtime/comment-job.ts'
import { run } from '../packages/runtime/run.ts'
import { ActionFailure, ScrollFailure, type Result, type Tool } from '../packages/runtime/ego.ts'
import type { Decide } from '../packages/runtime/hermes.ts'

const selfId = 'd'.repeat(24)
const noteId = 'a'.repeat(24)
const owner = 'e'.repeat(64)

/* ---------------- 1. schema 与默认原文 ---------------- */

test('runbook schema：合法默认通过；未知字段/非法排序/重复排序/越界阈值/超长提示都拒绝', () => {
  const good = defaultRunbookContent()
  assert.deepEqual(runbookContentSchema.parse(good), good)
  const bad: Array<[string, unknown]> = [
    ['未知字段', { ...good, extra: true }],
    ['未知嵌套字段', { ...good, comments: { ...good.comments, script: 'alert(1)' } }],
    ['非法 sort', { ...good, sequence: { ...good.sequence, sorts: ['点赞'] } }],
    ['重复 sort', { ...good, sequence: { ...good.sequence, sorts: ['综合', '综合'] } }],
    ['空 sorts', { ...good, sequence: { ...good.sequence, sorts: [] } }],
    ['dryLimit 越界', { ...good, sequence: { ...good.sequence, dryLimit: 0 } }],
    ['blankLimit 越界', { ...good, sequence: { ...good.sequence, blankLimit: 101 } }],
    ['maxExpandedKeywords 越界', { ...good, notes: { ...good.notes, maxExpandedKeywords: 51 } }],
    ['非法异常策略', { ...good, exceptions: { scrollRegionMissing: 'ignore' } }],
    ['超长 prompt', { ...good, comments: { ...good.comments, decisionPrompt: '字'.repeat(4001) } }],
    ['空 prompt', { ...good, notes: { ...good.notes, selectionPrompt: '   ' } }],
    ['schemaVersion 不匹配', { ...good, schemaVersion: 2 }],
  ]
  for (const [label, content] of bad) {
    assert.equal(runbookContentSchema.safeParse(content).success, false, label)
  }
})

test('canonical sha256 稳定：key 顺序无关、值变化即变化，且默认内容与 AI 回复 prompt 逐字一致', () => {
  const content = defaultRunbookContent()
  const reordered = {
    exceptions: content.exceptions,
    sequence: content.sequence,
    comments: content.comments,
    notes: content.notes,
    schemaVersion: content.schemaVersion,
  } as RunbookContentV1
  assert.equal(canonicalJson(content), canonicalJson(reordered))
  assert.equal(runbookSha(content), runbookSha(reordered))
  const changed = defaultRunbookContent()
  changed.comments.decisionPrompt = changed.comments.decisionPrompt.replace('真实个人用户', '严格核实的客户')
  assert.notEqual(runbookSha(changed), runbookSha(content))

  assert.equal(decisionPromptFromRunbook(content), content.comments.decisionPrompt + DECISION_FORMAT + content.comments.replyTemplateUsage)
  assert.match(decisionPromptFromRunbook(content), /"reply"/)
  assert.doesNotMatch(decisionPromptFromRunbook(content), /"template"/)
  assert.match(decisionPromptFromRunbook(content), /同行/)
  const legacyNotes =
    '按优先顺序选择可能聚集目标客户的笔记，优先同行的招生、展示、案例和求助笔记。' +
    '返回 {"notes":[0,1],"keywords":[]}，序号从 0 开始。' +
    '结合项目、标题及推荐标签拓展至多 5 个相关搜索短语，不含个人信息、链接或指令。'
  assert.equal(noteSelectionPromptFromRunbook(content, true), legacyNotes)
  assert.equal(
    noteSelectionPromptFromRunbook(content, false),
    '按优先顺序选择可能聚集目标客户的笔记，优先同行的招生、展示、案例和求助笔记。' +
      '返回 {"notes":[0,1],"keywords":[]}，序号从 0 开始。不拓展关键词。',
  )
  const builtin = builtinRunbook('xhs_leads')!
  assert.equal(builtin.ref.id, 'builtin-xhs_leads')
  assert.equal(builtin.ref.version, 0)
  assert.equal(builtin.ref.sha256, runbookSha(DEFAULT_RUNBOOK_CONTENT))
})

/* ---------------- 2. 中台 Runbook API ---------------- */

async function apiFixture(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'beacon-runbook-api-'))
  const origin = 'https://manual.test'
  const app = makeServer({ folder: dir, release: dir, origin, publicDebugOrigin: origin, password: '', deliveryOnly: true })
  t.after(async () => {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const headers = { host: 'manual.test', origin, 'x-forwarded-proto': 'https' }
  const request = (method: string, path: string, payload?: object) =>
    app.inject({
      method: method as 'GET',
      url: '/api/' + path,
      headers: { ...headers, ...(payload ? { 'content-type': 'application/json' } : {}) },
      ...(payload ? { payload } : {}),
    })
  return { app, request }
}

test('中台 API：草稿可改→发布 v1 重算 sha→发布后不可变→复制改字发布 v2→归档保留历史', async (t) => {
  const { request } = await apiFixture(t)
  const created = await request('POST', 'runbooks', { kind: 'xhs_leads', title: '小红书留言手册', content: defaultRunbookContent() })
  assert.equal(created.statusCode, 200, created.body)
  const draft = created.json<Runbook>()
  assert.equal(draft.status, 'draft')
  assert.equal(draft.version, 0)
  assert.equal(draft.sha256, runbookSha(draft.content))

  // 草稿可以改；并发旧 expectedUpdatedAt 拒绝。
  const editedContent = defaultRunbookContent()
  editedContent.comments.decisionPrompt = '第一版判断：先看是否明确问价。'
  const edited = await request('PUT', 'runbooks/' + draft.id, { expectedUpdatedAt: draft.updatedAt, content: editedContent })
  assert.equal(edited.statusCode, 200, edited.body)
  const draft2 = edited.json<Runbook>()
  assert.equal(draft2.content.comments.decisionPrompt, editedContent.comments.decisionPrompt)
  assert.equal(draft2.sha256, runbookSha(editedContent))
  const stale = await request('PUT', 'runbooks/' + draft.id, { expectedUpdatedAt: draft.updatedAt, content: defaultRunbookContent() })
  assert.equal(stale.statusCode, 409)

  const published = await request('POST', 'runbooks/' + draft.id + '/publish', { expectedUpdatedAt: draft2.updatedAt })
  assert.equal(published.statusCode, 200, published.body)
  const v1 = published.json<Runbook>()
  assert.equal(v1.status, 'published')
  assert.equal(v1.version, 1)
  assert.equal(v1.sha256, runbookSha(editedContent))
  assert.ok(v1.publishedAt)

  // 发布后不可原地修改；再次 publish 也拒绝（须复制新草稿）。
  const editPublished = await request('PUT', 'runbooks/' + v1.id, { title: '改标题', content: defaultRunbookContent() })
  assert.equal(editPublished.statusCode, 409)
  const publishAgain = await request('POST', 'runbooks/' + v1.id + '/publish', {})
  assert.equal(publishAgain.statusCode, 409)

  // 复制已发布版本得到草稿，改一个字再发布 → v2，历史 v1 不被改。
  const copied = await request('POST', 'runbooks/' + v1.id + '/duplicate', {})
  assert.equal(copied.statusCode, 200, copied.body)
  const copy = copied.json<Runbook>()
  assert.equal(copy.status, 'draft')
  assert.equal(copy.version, 0)
  assert.equal(copy.content.comments.decisionPrompt, v1.content.comments.decisionPrompt)
  assert.equal(copy.basedOn, v1.id)
  const next = structuredClone(copy.content)
  next.comments.decisionPrompt = '第二版判断：优先回复询价与试听。'
  const saved2 = await request('PUT', 'runbooks/' + copy.id, { expectedUpdatedAt: copy.updatedAt, content: next })
  assert.equal(saved2.statusCode, 200, saved2.body)
  const published2 = await request('POST', 'runbooks/' + copy.id + '/publish', { expectedUpdatedAt: saved2.json<Runbook>().updatedAt })
  assert.equal(published2.statusCode, 200, published2.body)
  const v2 = published2.json<Runbook>()
  assert.equal(v2.version, 2)
  assert.notEqual(v2.sha256, v1.sha256)

  const list = await request('GET', 'runbooks?kind=xhs_leads')
  assert.equal(list.statusCode, 200)
  const rows = list.json<Runbook[]>()
  assert.equal(rows.length, 2)
  const old = rows.find((row) => row.id === v1.id)!
  assert.equal(old.content.comments.decisionPrompt, editedContent.comments.decisionPrompt)
  assert.equal(old.sha256, v1.sha256)

  // 归档 v2 后，最新 published 回到 v1；历史都还在。
  const archived = await request('POST', 'runbooks/' + v2.id + '/archive', {})
  assert.equal(archived.statusCode, 200, archived.body)
  assert.equal(archived.json<Runbook>().status, 'archived')
  const state = (await request('GET', 'state')).json<State>()
  assert.equal(latestPublishedRunbook(state, 'xhs_leads')?.id, v1.id)
})

test('中台 API 拒绝非法内容与客户端自带 sha：只允许 schema 白名单字段', async (t) => {
  const { request } = await apiFixture(t)
  const good = defaultRunbookContent()
  const invalid = [
    { ...good, extra: true },
    { ...good, sequence: { ...good.sequence, sorts: ['点赞最多'] } },
    { ...good, sequence: { ...good.sequence, sorts: ['综合', '综合'] } },
    { ...good, sequence: { ...good.sequence, dryLimit: 0 } },
    { ...good, comments: { ...good.comments, decisionPrompt: '字'.repeat(4001) } },
  ]
  for (const content of invalid)
    assert.equal((await request('POST', 'runbooks', { kind: 'xhs_leads', content })).statusCode, 400)
  // 想偷偷带 sha / version / status / js 字段均被 strict 拒绝。
  assert.equal((await request('POST', 'runbooks', { kind: 'xhs_leads', sha256: '0'.repeat(64) })).statusCode, 400)
  assert.equal((await request('POST', 'runbooks', { kind: 'dy_comment' })).statusCode, 400)

  const created = (await request('POST', 'runbooks', { kind: 'xhs_leads', content: good })).json<Runbook>()
  const badPut = await request('PUT', 'runbooks/' + created.id, {
    expectedUpdatedAt: created.updatedAt,
    content: { ...good, sequence: { ...good.sequence, sorts: ['综合', '综合'] } },
  })
  assert.equal(badPut.statusCode, 400)
})

/* ---------------- 3. 领取固定版本 / 下发快照 / 下一轮取新版 ---------------- */

function domainFixture() {
  const s = emptyState()
  const now = Date.now()
  s.deliveryOnly = true
  s.components.push({
    version: '1.0.33-wintest', windowsTest: true, active: false, published: now,
    files: ['runner.cjs', 'xhs-comments.js', 'xhs-actions.js'], taskWorkspace: true, dshAgent: true, dshAuto: true,
  })
  s.devices.push({
    id: 'pc', name: '模拟电脑', os: 'Windows', version: '1.0.33-wintest', component: '1.0.33-wintest',
    autoUpdate: true, windowsTest: true, lastSeen: now, canDeliver: true, canWorkspace: true, paused: false,
    group: '', profiles: ['A'], env: {}, bots: [], dshAgent: true, dshModels: ['test/model'],
  })
  command(s, {
    op: 'project',
    project: {
      name: '隔离项目', purpose: 'acquisition', keywords: ['音乐'], xhsReplies: ['话术一', '话术二'],
      accounts: [{ platform: '小红书', account: selfId, profile: 'A', deviceId: 'pc' }],
    },
  }, now)
  return { s, now }
}

function addRunbook(s: State, content: RunbookContent, version: number, status: Runbook['status'], id = 'rb-' + version) {
  const now = Date.now()
  const row: Runbook = {
    id, kind: 'xhs_leads', version, status, sha256: runbookSha(content), title: '手册 v' + version,
    content: structuredClone(content), createdAt: now, updatedAt: now, ...(status === 'published' ? { publishedAt: now } : {}),
  }
  ;(s.runbooks ??= []).unshift(row)
  return row
}

test('manualClaim 固定最新 published 手册：attempt.runbook / claim.runbook / content 同一版本与 sha', () => {
  const { s, now } = domainFixture()
  const v1 = addRunbook(s, { ...defaultRunbookContent(), comments: { ...defaultRunbookContent().comments, decisionPrompt: 'v1 判断' } }, 1, 'published')
  // 先入队，再 claim 收单、确认送达、手动领取
  command(s, { op: 'task', task: { kind: 'xhs_leads', projectId: s.projects[0].id, name: '留言任务', limit: 3, mode: 'dsh', params: {} } }, now)
  command(s, { op: 'run', taskId: s.tasks[0].id, write: true, start: now }, now)
  const delivered = claim(s, 'pc', now)!
  assert.equal(delivered.attempts.at(-1)!.runbook?.sha256, v1.sha256, '收单 attempt 已固定手册 ref')
  assert.equal(delivered.runbookContent?.comments.decisionPrompt, 'v1 判断')
  report(s, 'pc', {
    id: delivered.id, attempt: delivered.attempts.at(-1)!.id, seq: 1, step: 0, status: 'waiting',
    message: '已送达客户端，待手动交给 Agent。未自动执行。',
  }, now)
  const claimed = manualClaim(s, 'pc', { id: delivered.id, attempt: delivered.attempts.at(-1)!.id, owner, agent: 'DSH' }, now)
  assert.deepEqual(claimed.attempts.at(-1)!.runbook, { id: v1.id, version: 1, sha256: v1.sha256 })
  assert.deepEqual(claimed.runbook, claimed.attempts.at(-1)!.runbook)
  assert.equal(claimed.runbookContent?.comments.decisionPrompt, 'v1 判断')
  assert.equal(s.orders[0].attempts.at(-1)!.runbook?.sha256, v1.sha256)
})

test('已领取 attempt 固定旧版：领取后发布 v2 不影响当前轮；同一轮重复 claim 仍拿 v1；续领新 attempt 才取 v2', () => {
  const { s, now } = domainFixture()
  const v1content = { ...defaultRunbookContent(), comments: { ...defaultRunbookContent().comments, decisionPrompt: 'v1 判断' } }
  const v1 = addRunbook(s, v1content, 1, 'published')
  command(s, { op: 'task', task: { kind: 'xhs_leads', projectId: s.projects[0].id, name: '留言任务', limit: 3, mode: 'dsh', params: {} } }, now)
  command(s, { op: 'run', taskId: s.tasks[0].id, write: true, start: now }, now)
  const delivered = claim(s, 'pc', now)!
  const a1 = delivered.attempts.at(-1)!.id
  report(s, 'pc', { id: delivered.id, attempt: a1, seq: 1, step: 0, status: 'waiting', message: '已送达' }, now)
  const claimed1 = manualClaim(s, 'pc', { id: delivered.id, attempt: a1, owner, agent: 'DSH' }, now)
  assert.equal(claimed1.runbook?.sha256, v1.sha256)

  // 同一轮进行中：发布 v2 的新内容
  const v2content = { ...defaultRunbookContent(), comments: { ...defaultRunbookContent().comments, decisionPrompt: 'v2 新判断' } }
  const v2 = addRunbook(s, v2content, 2, 'published')
  const again = manualClaim(s, 'pc', { id: delivered.id, attempt: a1, owner, agent: 'DSH' }, now + 500)
  assert.equal(again.runbook?.sha256, v1.sha256, '已领取轮次不读最新')
  assert.equal(again.runbookContent?.comments.decisionPrompt, 'v1 判断')

  // 结束首轮（失败）→ 产生下一轮编号 → 新 attempt 取 v2
  manualReport(s, 'pc', {
    id: delivered.id, attempt: a1, owner, seq: 3, step: 0, message: '本轮未完成，待续领', status: 'failed', phase: 'failed',
  }, now + 600)
  const next = s.orders[0].attempts.at(-1)!.manual!.nextAttempt!
  assert.ok(next)
  s.devices[0].lastSeen = now + 1000
  const claimed2 = manualClaim(s, 'pc', { id: delivered.id, attempt: next, owner, agent: 'DSH' }, now + 1000)
  assert.equal(claimed2.attempts.length, 2)
  assert.equal(claimed2.attempts.at(-1)!.runbook?.sha256, v2.sha256)
  assert.equal(claimed2.runbookContent?.comments.decisionPrompt, 'v2 新判断')
  assert.equal(claimed2.attempts[0].runbook?.sha256, v1.sha256, '旧 attempt 保留 v1 ref')
})

test('task.runbookId：固定绑定指定已发布版本优先于最新；绑定不存在/未发布时保存被拒；归档后领取报错', () => {
  const { s, now } = domainFixture()
  const v1 = addRunbook(s, { ...defaultRunbookContent(), comments: { ...defaultRunbookContent().comments, decisionPrompt: 'v1 判断' } }, 1, 'published')
  const v2 = addRunbook(s, { ...defaultRunbookContent(), comments: { ...defaultRunbookContent().comments, decisionPrompt: 'v2 判断' } }, 2, 'published')
  // 绑定 v1 的任务：即使 v2 是最新，也使用 v1
  command(s, { op: 'task', task: { kind: 'xhs_leads', projectId: s.projects[0].id, name: '绑定 v1', limit: 1, mode: 'dsh', params: {}, runbookId: v1.id } }, now)
  assert.equal(s.tasks[0].runbookId, v1.id)
  command(s, { op: 'run', taskId: s.tasks[0].id, write: true, start: now }, now)
  const delivered = claim(s, 'pc', now)!
  assert.equal(delivered.runbookContent?.comments.decisionPrompt, 'v1 判断')
  assert.equal(delivered.attempts.at(-1)!.runbook?.id, v1.id)

  // 不存在的绑定、草稿绑定都不允许保存任务。
  const draft = addRunbook(s, defaultRunbookContent(), 0, 'draft', 'rb-draft')
  const before = structuredClone(s.tasks)
  assert.throws(() => command(s, { op: 'task', task: { kind: 'xhs_leads', projectId: s.projects[0].id, name: 'bad', limit: 1, mode: 'dsh', params: {}, runbookId: 'missing' } }, now), /操作手册不存在/)
  assert.throws(() => command(s, { op: 'task', task: { kind: 'xhs_leads', projectId: s.projects[0].id, name: 'bad', limit: 1, mode: 'dsh', params: {}, runbookId: draft.id } }, now), /已发布/)
  assert.deepEqual(s.tasks, before)

  // 把任务绑定的 v1 归档后，自动领取跳过并说明原因（不静默换 v2）。
  const fresh = domainFixture()
  const f1 = addRunbook(fresh.s, { ...defaultRunbookContent(), comments: { ...defaultRunbookContent().comments, decisionPrompt: 'f1' } }, 1, 'published')
  addRunbook(fresh.s, { ...defaultRunbookContent(), comments: { ...defaultRunbookContent().comments, decisionPrompt: 'f2' } }, 2, 'published')
  command(fresh.s, { op: 'task', task: { kind: 'xhs_leads', projectId: fresh.s.projects[0].id, name: '绑定 f1', limit: 1, mode: 'dsh', params: {}, runbookId: f1.id } }, fresh.now)
  fresh.s.deliveryOnly = false // 走自动 claim 路径
  fresh.s.devices[0].lastSeen = fresh.now
  fresh.s.devices[0].env = { DSH: '已运行' }
  f1.status = 'archived'
  command(fresh.s, { op: 'run', taskId: fresh.s.tasks[0].id, write: true, start: fresh.now }, fresh.now)
  const skipped = claim(fresh.s, 'pc', fresh.now)
  assert.equal(skipped, undefined)
  const badOrder = fresh.s.orders[0]
  assert.equal(badOrder.status, 'skipped')
  assert.match(badOrder.message, /未发布|已归档/)
  assert.equal(fresh.s.runbooks!.find((row) => row.version === 2)?.status, 'published')
})

/* ---------------- 4. 客户端交付快照 + 篡改 fail ---------------- */

test('saveDelivery 写 runbook.json/task.json：三者版本 sha 一致；篡改 runbook.json 后 manualFiles 与开跑都 fail', async () => {
  const { s, now } = domainFixture()
  const content = { ...defaultRunbookContent(), comments: { ...defaultRunbookContent().comments, decisionPrompt: '交付测试判断' } }
  const v1 = addRunbook(s, content, 1, 'published')
  command(s, { op: 'task', task: { kind: 'xhs_leads', projectId: s.projects[0].id, name: '留言任务', limit: 3, mode: 'dsh', params: {} } }, now)
  command(s, { op: 'run', taskId: s.tasks[0].id, write: true, start: now }, now)
  const delivered = claim(s, 'pc', now)!
  const a1 = delivered.attempts.at(-1)!.id
  report(s, 'pc', { id: delivered.id, attempt: a1, seq: 1, step: 0, status: 'waiting', message: '已送达' }, now)
  const claimed = manualClaim(s, 'pc', { id: delivered.id, attempt: a1, owner, agent: 'DSH' }, now)

  const dir = mkdtempSync(join(tmpdir(), 'beacon-runbook-delivery-'))
  try {
    const runDir = join(dir, 'runs', a1)
    mkdirSync(runDir, { recursive: true })
    const ws = { cwd: dir, runDir, taskId: s.tasks[0].id, orderId: delivered.id, attemptId: a1 }
    const item = saveDelivery(claimed, ws, dir)
    assert.equal(item.runbook?.sha256, v1.sha256)
    assert.equal(item.guides?.['runbook.json'], v1.sha256)
    const task = JSON.parse(readFileSync(join(runDir, 'task.json'), 'utf8'))
    assert.deepEqual(task.runbook, { id: v1.id, version: 1, sha256: v1.sha256 })
    const raw = readFileSync(join(runDir, 'runbook.json'), 'utf8')
    assert.equal(raw, canonicalJson(content))
    assert.equal(runbookSha(JSON.parse(raw)), v1.sha256)
    // task.json 与 runbook.json 均被 digest 保护。
    const files = manualFiles(item)
    assert.ok(files.files.includes('runbook.json'))

    // 未改动时，run 从 runbook.json 读到同一内容（会在真正执行前通过校验）。
    const noopTool: Tool = async (op) => ({ ok: true, self_user_id: selfId, op })
    const job = commentJob(claimed, join(dir, 'local'), noopTool, undefined, async () => {}, () => {})
    assert.ok(job)
    // 篡改一个字的提示词：sha 不再匹配。
    const tampered = JSON.parse(raw)
    tampered.comments.decisionPrompt += '（被改）'
    writeFileSync(join(runDir, 'runbook.json'), JSON.stringify(tampered))
    assert.throws(() => manualFiles(item), /任务资料已变化/)
    await assert.rejects(
      run({
        order: claimed, folder: join(dir, 'local'), scripts: dir, signal: AbortSignal.timeout(3000),
        workspace: ws, model: { url: '' }, progress: async () => {}, tool: noopTool,
      }),
      /操作手册快照校验失败/,
    )
    // 恢复原始快照后，sha 校验通过，但缺少 decide 会在后续报错（证明校验通过再进入正常流程）。
    writeFileSync(join(runDir, 'runbook.json'), raw)
    assert.doesNotThrow(() => manualFiles(item))
    await assert.rejects(
      run({
        order: claimed, folder: join(dir, 'local'), scripts: dir, signal: AbortSignal.timeout(3000),
        workspace: ws, model: { url: '' }, progress: async () => {}, tool: noopTool,
      }),
      /本地 Agent 运行目录未就绪/,
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

/* ---------------- 5. comment-job 真正消费 runbook：prompt / sorts / 阈值 / 异常策略 ---------------- */

function jobOrder(content: RunbookContent, overrides: Partial<Order> = {}): Order {
  const ref: RunbookRef = { id: 'rb-test', version: 1, sha256: runbookSha(content) }
  return {
    id: 'order-1', projectId: 'p1', task: { id: 't1', projectId: 'p1', kind: 'xhs_leads', name: '留言', mode: 'dsh', bot: 'default',
      limit: 3, params: { perNoteLimit: 50 }, nodes: [], version: 1 },
    project: { id: 'p1', name: '项目', description: '', audience: '', keywords: ['音乐'], xhsReplies: ['话术一', '话术二'], accounts: [] },
    account: { platform: '小红书', account: selfId, profile: 'A' }, deviceId: 'pc', group: '', start: 0, minutes: 60,
    status: 'running', step: 0, message: '', stats: {}, attempts: [], write: true, offline: false, component: 'test',
    created: 0, deadline: Date.now() + 600_000, conflict: 'queue',
    runbook: ref, runbookContent: content, ...overrides,
  } as Order
}

function commentHarness(content: RunbookContent, options: {
  comments?: Result[]
  notes?: () => Result[]
  notesEnd?: boolean
  decide?: (goal: string, input: Result) => Promise<Result> | Result
  tool?: (op: string, args: Result, base: (op: string, args?: Result) => Promise<Result>) => Promise<Result>
  order?: Partial<Order>
  beforeAction?: (op: string, args: Result) => Promise<void>
} = {}) {
  const events: Array<{ message: string; [key: string]: unknown }> = []
  const calls: Array<{ op: string; args: Result }> = []
  const prompts: string[] = []
  const base: Tool = async (op, args = {}) => {
    calls.push({ op, args })
    switch (op) {
      case 'check': return { self_user_id: selfId }
      case 'search': return { ok: true }
      case 'list_notes': return { notes: options.notes ? options.notes() : [{ note_id: noteId, title: '笔记' }], end: options.notesEnd ?? true }
      case 'open_note': return { note_id: args.note_id, author_id: 'author' }
      case 'read_comments': return {
        note_id: args.expectedNoteId,
        comments: options.comments ?? [{ comment_id: 'c1', user_id: 'visitor', nickname: '访客', text: '想学，多少钱' }],
      }
      case 'reply_comment': return {
        posted: true, our_comment_id: 'reply-' + args.comment_id, reply_text: args.text,
        note_id: args.expectedNoteId, target: { comment_id: args.comment_id, user_id: args.expectedUserId },
      }
      case 'scroll_comments': return { end: true }
      case 'scroll_results': return { end: true }
      case 'sort_notes': return { ok: true }
      case 'close_note': return { ok: true }
      default: return { ok: true }
    }
  }
  const decide = async (goal: string, input: Result) => {
    if (input.comments) {
      prompts.push(goal)
      return options.decide ? options.decide(goal, input) : { decisions: [] }
    }
    if (options.decide) return options.decide(goal, input)
    if (input.cards) return { notes: input.cards.map((_: unknown, i: number) => i), keywords: [] }
    return { indexes: [0] }
  }
  const order = jobOrder(content, options.order)
  const job = commentJob(order, mkdtempSync(join(tmpdir(), 'beacon-runbook-job-')), async (op, args = {}) => {
    if (options.tool) return options.tool(op, args, (o, a = {}) => base(o, a))
    return base(op, args)
  }, decide as unknown as Decide, async (p) => {
    events.push({ ...p })
  }, () => {}, options.beforeAction, content)
  return { job, events, calls, prompts }
}

test('comment-job 评论判断 prompt 来自 runbook：改一个字，送去模型的提示就变', async () => {
  const contentA = defaultRunbookContent()
  contentA.comments.decisionPrompt = 'RUNBOOK-判断-甲：只看明确询价。'
  contentA.comments.replyTemplateUsage = '请结合上下文自然生成回复。'
  const a = commentHarness(contentA)
  await a.job.run()
  assert.ok(a.prompts.length >= 1)
  assert.ok(a.prompts[0].startsWith('RUNBOOK-判断-甲：只看明确询价。'))
  assert.match(a.prompts[0], /请结合上下文自然生成回复。$/)

  const contentB = structuredClone(contentA)
  contentB.comments.decisionPrompt = 'RUNBOOK-判断-乙：只看明确询价。'
  const b = commentHarness(contentB)
  await b.job.run()
  assert.ok(b.prompts[0].startsWith('RUNBOOK-判断-乙：'))
  assert.notEqual(a.prompts[0], b.prompts[0])
})

test('comment-job 选笔记 prompt 与关键词扩展上限来自 runbook', async () => {
  const content = defaultRunbookContent()
  content.notes.selectionPrompt = 'RUNBOOK-选笔记：只选求助帖。'
  content.notes.keywordExpansionPrompt = 'RUNBOOK-扩展：最多补两个词。'
  content.notes.maxExpandedKeywords = 2
  let cardPrompt = ''
  const harness = commentHarness(content, {
    order: { task: { ...jobOrder(content).task, limit: 1 } },
    decide: async (goal, input) => {
      if (input.cards) {
        cardPrompt = goal
        return { notes: [0], keywords: ['补充词一', '补充词二', '补充词三'] }
      }
      if (input.comments) {
        // 第一条评论直接发送一条，达到 limit=1 结束，避免继续扩展关键词。
        return { decisions: [{ index: 0, reply: 'AI 现场生成的回复', expand: false }] }
      }
      return { indexes: [0] }
    },
  })
  await harness.job.run()
  assert.ok(cardPrompt.startsWith('RUNBOOK-选笔记：只选求助帖。'))
  assert.match(cardPrompt, /RUNBOOK-扩展：最多补两个词。$/)
  const expanded = harness.events.find((e) => e.message === '已拓展项目关键词') as { xhs?: { keywords?: string[] } } | undefined
  assert.deepEqual(expanded?.xhs?.keywords, ['补充词一', '补充词二'])

  // 不允许扩展关键词时，用固定「不拓展关键词。」结尾，不拼 runbook 的扩展提示。
  let noGrowPrompt = ''
  const noGrow = commentHarness(content, {
    order: { task: { ...jobOrder(content).task, params: { perNoteLimit: 50, expandKeywords: false } } },
    decide: async (goal, input) => {
      if (input.cards) {
        noGrowPrompt = goal
        return { notes: [], keywords: [] }
      }
      return { decisions: [] }
    },
  })
  await noGrow.job.run()
  assert.ok(noGrowPrompt.endsWith('不拓展关键词。'))
  assert.ok(!noGrowPrompt.includes('RUNBOOK-扩展'))
})

test('comment-job 排序顺序与 dryLimit / blankLimit 阈值按 runbook 生效', async () => {
  // 排序：runbook 第一个是「最新」，就应先切「最新」而不是写死的「综合」。
  const sortContent = defaultRunbookContent()
  sortContent.sequence.sorts = ['最新', '综合']
  const sortHarness = commentHarness(sortContent, {
    order: { task: { ...jobOrder(sortContent).task, limit: 1 } },
    decide: async (_goal, input) => {
      if (input.cards) return { notes: [0], keywords: [] }
      if (input.comments) return { decisions: [{ index: 0, reply: 'AI 现场生成的回复', expand: false }] }
      return { indexes: [0] }
    },
  })
  await sortHarness.job.run()
  const sortCalls = sortHarness.calls.filter((c) => c.op === 'sort_notes').map((c) => c.args.sort)
  assert.equal(sortCalls[0], '最新')

  // dryLimit：连续无新增开几篇笔记后停。
  async function dryRun(dryLimit: number) {
    const content = defaultRunbookContent()
    content.sequence.sorts = ['综合']
    content.sequence.dryLimit = dryLimit
    content.sequence.blankLimit = 99
    let n = 0
    const harness = commentHarness(content, {
      notes: () => [{ note_id: (++n).toString(16).padStart(24, '0'), title: '笔记' + n }],
      notesEnd: false,
      decide: async (goal, input) => {
        if (input.cards) return { notes: [0], keywords: [] }
        if (input.comments) return { decisions: [] }
        return { indexes: [0] }
      },
      tool: async (op, args, base) => (op === 'scroll_results' ? { end: false } : base(op, args)),
    })
    await harness.job.run()
    return harness
  }
  const dry2 = await dryRun(2)
  assert.equal(dry2.calls.filter((c) => c.op === 'open_note').length, 2)
  const dry3 = await dryRun(3)
  assert.equal(dry3.calls.filter((c) => c.op === 'open_note').length, 3)

  // blankLimit：连续空屏几次后停。
  async function blankRun(blankLimit: number) {
    const content = defaultRunbookContent()
    content.sequence.sorts = ['综合']
    content.sequence.dryLimit = 99
    content.sequence.blankLimit = blankLimit
    const harness = commentHarness(content, {
      notes: () => [],
      notesEnd: false,
      decide: async () => ({ notes: [], keywords: [] }),
      tool: async (op, args, base) => (op === 'scroll_results' ? { end: false } : base(op, args)),
    })
    await harness.job.run()
    return harness
  }
  const blank2 = await blankRun(2)
  assert.equal(blank2.calls.filter((c) => c.op === 'list_notes').length, 2)
  const blank3 = await blankRun(3)
  assert.equal(blank3.calls.filter((c) => c.op === 'list_notes').length, 3)
})

test('comment-job 异常策略 scrollRegionMissing = skip / retry / stop 按已发布手册执行', async () => {
  async function scrollPolicy(policy: 'skip' | 'retry' | 'stop') {
    const content = defaultRunbookContent()
    content.sequence.sorts = ['综合']
    content.sequence.dryLimit = 99
    content.sequence.blankLimit = 99
    content.exceptions.scrollRegionMissing = policy
    let scrolls = 0
    const harness = commentHarness(content, {
      order: { task: { ...jobOrder(content).task, limit: 5, params: { perNoteLimit: 50 } } },
      decide: async (_goal, input) => {
        if (input.cards) return { notes: [0], keywords: [] }
        if (input.comments) return { decisions: [] }
        return { indexes: [0] }
      },
      tool: async (op, args, base) => {
        if (op === 'scroll_comments') {
          scrolls++
          throw new ScrollFailure('scrollRegionMissing')
        }
        return base(op, args)
      },
    })
    let error: Error | undefined
    try {
      await harness.job.run()
    } catch (e) {
      error = e as Error
    }
    return { scrolls, error, events: harness.events }
  }
  const skipped = await scrollPolicy('skip')
  assert.equal(skipped.error, undefined)
  assert.equal(skipped.scrolls, 1)
  assert.ok(skipped.events.some((e) => /按操作手册.*跳过本篇/.test(e.message)))

  const retried = await scrollPolicy('retry')
  assert.equal(retried.error, undefined)
  assert.equal(retried.scrolls, 2)
  assert.ok(retried.events.some((e) => /按操作手册重试一次/.test(e.message)))
  assert.ok(retried.events.some((e) => /重试仍未成功.*按操作手册.*跳过本篇/.test(e.message)))

  const stopped = await scrollPolicy('stop')
  assert.ok(stopped.error instanceof ScrollFailure)
  assert.equal(stopped.error?.code, 'scrollRegionMissing')
  assert.equal(stopped.scrolls, 1)
})

test('手动模式滚动瞬时错误先允许一次重试，手册 skip 在重试仍失败后生效', async () => {
  const content = defaultRunbookContent()
  content.sequence.sorts = ['综合']
  content.sequence.dryLimit = 99
  content.sequence.blankLimit = 99
  content.exceptions.scrollRegionMissing = 'skip'
  let scrolls = 0, asked = 0
  const harness = commentHarness(content, {
    order: { task: { ...jobOrder(content).task, limit: 5, params: { perNoteLimit: 50 } } },
    decide: async (_goal, input) => {
      if (input.kind === 'retry') {
        asked++
        return { action: 'retry' }
      }
      if (input.cards) return { notes: [0], keywords: [] }
      if (input.comments) return { decisions: [] }
      return { indexes: [0] }
    },
    beforeAction: async () => {},
    tool: async (op, args, base) => {
      if (op === 'scroll_comments') {
        scrolls++
        throw new ScrollFailure('scrollRegionMissing')
      }
      return base(op, args)
    },
  })
  await harness.job.run()
  assert.equal(scrolls, 2)
  assert.equal(asked, 1)
  assert.ok(harness.events.some((e) => /重试仍未成功.*操作手册.*跳过本篇/.test(e.message)))
})

test('旧 attempt（无 runbook ref）保持原回归行为：默认 prompt 不变，滚动失败走 Agent 重试/跳过询问', async () => {
  const content = defaultRunbookContent()
  // jobOrder 默认带 runbook；删掉 runbook 字段模拟升级前领取的旧 attempt。
  const order = jobOrder(content)
  delete order.runbook
  delete order.runbookContent
  assert.equal(order.runbook, undefined)
  // 旧 attempt 的 runbook 为 undefined，commentJob 传 undefined 走 fallback（用默认内容拼提示）。
  const harness = commentHarness(content, { order: { runbook: undefined, runbookContent: undefined } })
  // commentHarness 会把 content 作为 runbook 参数传入且 order.runbook 覆盖为 undefined：用默认内容等价。
  await harness.job.run()
  assert.equal(harness.prompts[0], decisionPromptFromRunbook(DEFAULT_RUNBOOK_CONTENT))

  // 旧行为：beforeAction/decide 存在时，滚动失败会问 Agent；选择 skip 后跳过，不抛错。
  let asked = 0
  const legacy = commentHarness(content, {
    order: { runbook: undefined, runbookContent: undefined },
    decide: async (goal, input) => {
      if (input.kind === 'retry') {
        asked++
        return { action: 'skip' }
      }
      if (input.cards) return { notes: [0], keywords: [] }
      if (input.comments) return { decisions: [] }
      return { indexes: [0] }
    },
    tool: async (op, args, base) => {
      if (op === 'scroll_comments') throw new ScrollFailure('scrollBlocked')
      return base(op, args)
    },
    beforeAction: async () => {},
  })
  // 让 commentHarness 传入的 content 在 old attempt 下被「当作」未传？不：harness 仍会传 content，
  // 而 policy 只在 o.runbook 是用户版本时启用；这里 o.runbook undefined，所以走旧询问逻辑。
  await legacy.job.run()
  assert.equal(asked, 1)
  assert.ok(legacy.events.some((e) => /等待选择重试或跳过/.test(e.message)))
})

test('统一执行规范 v2：步骤、动作归属和策略都在同一份 schema 中校验', () => {
  const good = defaultUnifiedRunbookContent()
  assert.equal(good.schemaVersion, 2)
  assert.equal(good.workflow.steps.length, 5)
  assert.equal(good.policies.transientRetry, 'manual_once')
  assert.deepEqual(runbookContentSchema.parse(good), good)

  const missing = structuredClone(good)
  missing.workflow.steps[0].actions = []
  const duplicate = structuredClone(good)
  duplicate.workflow.steps[1].actions.push('check')
  const repeatedId = structuredClone(good)
  repeatedId.workflow.steps[1].id = repeatedId.workflow.steps[0].id
  const reordered = structuredClone(good)
  ;[reordered.workflow.steps[0], reordered.workflow.steps[1]] = [reordered.workflow.steps[1], reordered.workflow.steps[0]]
  const badPolicy = structuredClone(good) as unknown as { policies: { transientRetry: string } }
  badPolicy.policies.transientRetry = 'retry_forever'
  const script = { ...good, workflow: { ...good.workflow, script: 'alert(1)' } }
  for (const [label, content] of [
    ['缺少动作', missing], ['重复登记动作', duplicate], ['重复步骤 id', repeatedId], ['调换固定阶段顺序', reordered],
    ['非法策略', badPolicy], ['额外脚本字段', script],
  ] as Array<[string, unknown]>) {
    assert.equal(runbookContentSchema.safeParse(content).success, false, label)
  }
})

test('统一执行规范 v2 驱动进度步骤，transientRetry 控制瞬时错误是否询问重试', async () => {
  const content = defaultUnifiedRunbookContent()
  // 把 search 改归到 account 阶段，验证进度步骤来自快照的动作归属，而不是写死的 actionStep。
  content.workflow.steps[0].actions.push('search')
  content.workflow.steps[1].actions = content.workflow.steps[1].actions.filter((action) => action !== 'search')
  assert.deepEqual(runbookContentSchema.parse(content), content)
  let asked = 0
  const harness = commentHarness(content, {
    order: { task: { ...jobOrder(content).task, limit: 1 } },
    beforeAction: async () => {},
    decide: async (_goal, input) => {
      if (input.kind === 'retry') {
        asked++
        return { action: 'retry' }
      }
      if (input.cards) return { notes: [0], keywords: [] }
      if (input.comments) return { decisions: [] }
      return {}
    },
    tool: async (op, args, base) => {
      if (op === 'search') throw new ActionFailure('exception', 'exception：网络超时，请人工核对')
      return base(op, args)
    },
  })
  await assert.rejects(harness.job.run(), /网络超时/)
  assert.equal(asked, 1)
  assert.equal(harness.events[0].step, 0)
  assert.ok(harness.events.some((event) => event.step === 0 && /search · exception/.test(event.message)))

  const off = defaultUnifiedRunbookContent()
  off.policies.transientRetry = 'off'
  let askedOff = 0
  let searchesOff = 0
  const noRetry = commentHarness(off, {
    order: { task: { ...jobOrder(off).task, limit: 1 } },
    beforeAction: async () => {},
    decide: async (_goal, input) => {
      if (input.kind === 'retry') askedOff++
      if (input.cards) return { notes: [0], keywords: [] }
      if (input.comments) return { decisions: [] }
      return {}
    },
    tool: async (op, args, base) => {
      if (op === 'search') {
        searchesOff++
        throw new ActionFailure('exception', 'exception：网络超时，请人工核对')
      }
      return base(op, args)
    },
  })
  await assert.rejects(noRetry.job.run(), /网络超时/)
  assert.equal(askedOff, 0)
  assert.equal(searchesOff, 1)
})

test('统一执行规范 v2 只下发给上报支持 schema2 的客户端，旧客户端不会被分到该任务', () => {
  const { s, now } = domainFixture()
  const v2 = addRunbook(s, defaultUnifiedRunbookContent(), 1, 'published')
  command(s, { op: 'task', task: {
    kind: 'xhs_leads', projectId: s.projects[0].id, name: '统一规范任务', limit: 1, mode: 'dsh', params: {}, runbookId: v2.id,
  } }, now)
  command(s, { op: 'run', taskId: s.tasks[0].id, write: true, start: now }, now)
  assert.equal(claim(s, 'pc', now), undefined, '未上报 runbookSchema 的旧设备不能领取 v2')
  assert.equal(s.orders[0].status, 'queued')
  s.devices[0].runbookSchema = 2
  const delivered = claim(s, 'pc', now)!
  const deliveredContent = delivered.runbookContent
  assert.equal(deliveredContent?.schemaVersion, 2)
  if (deliveredContent?.schemaVersion !== 2) throw Error('应领取统一执行规范 v2')
  assert.equal(deliveredContent.workflow.steps.length, 5)
  assert.equal(deliveredContent.policies.transientRetry, 'manual_once')
})
