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

test('手册作为历史来源导入规范，不复用编排动作',async()=>{
  const {composePolicy}=await import('../packages/core/policy.ts')
  const {s}=domainFixture()
  command(s,{op:'task',task:{kind:'xhs_leads',name:'历史手册',projectId:s.projects[0].id}})
  const t=s.tasks[0]
  const content=defaultUnifiedRunbookContent()
  addRunbook(s,content,4,'published')
  const preview=composePolicy(s,t,true)
  assert.equal(preview.sources[0].version,4)
  assert.ok(preview.guide.includes(content.comments.decisionPrompt))
  assert.ok(!Object.hasOwn(preview,'workflow'))
})
