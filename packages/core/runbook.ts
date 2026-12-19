import { createHash } from 'node:crypto'
import { z } from 'zod'
import {
  DEFAULT_RUNBOOK_CONTENT, DEFAULT_RUNBOOK_TITLE, defaultRunbookContent, defaultUnifiedRunbookContent,
  runbookTransientRetryPolicies, runbookWorkflowActions, runbookWorkflowStepIds,
  runbookKinds, runbookSorts, runbookScrollPolicies,
  type RunbookContent, type RunbookContentV1, type RunbookContentV2, type RunbookKind, type RunbookSort,
  type RunbookScrollPolicy,
} from './runbook-text.ts'

export {
  runbookKinds, runbookSorts, runbookScrollPolicies, DEFAULT_RUNBOOK_CONTENT, DEFAULT_RUNBOOK_TITLE, defaultRunbookContent,
  defaultUnifiedRunbookContent,
  runbookWorkflowStepIds, runbookWorkflowActions, runbookTransientRetryPolicies,
}
export type { RunbookContent, RunbookContentV1, RunbookContentV2, RunbookKind, RunbookSort, RunbookScrollPolicy }

/** 「员工操作手册」：中台维护「做什么、按什么标准判断、异常怎么办」，客户端维护 DOM 原语。
 *  本期只开放小红书留言获客（xhs_leads）。手册只允许固定 schema 的白名单字段，
 *  不接受任意 JS、选择器或步骤脚本。 */

const prompt = (max: number) => z.string().trim().min(1).max(max)
const sort = z.enum(runbookSorts)
const baseContent = {
  notes: z.strictObject({
    selectionPrompt: prompt(4000),
    keywordExpansionPrompt: prompt(4000),
    maxExpandedKeywords: z.int().min(0).max(50),
  }),
  comments: z.strictObject({
    decisionPrompt: prompt(4000),
    replyTemplateUsage: prompt(1000),
  }),
  sequence: z.strictObject({
    sorts: z
      .array(sort)
      .min(1)
      .max(runbookSorts.length)
      .refine((list) => new Set(list).size === list.length, '排序项不能重复'),
    dryLimit: z.int().min(1).max(100),
    blankLimit: z.int().min(1).max(100),
  }),
  exceptions: z.strictObject({
    scrollRegionMissing: z.enum(runbookScrollPolicies),
  }),
}

/** 1.0.35 及以前发布的旧内容继续按 schemaVersion 1 原样解析。 */
export const runbookContentV1Schema = z.strictObject({
  schemaVersion: z.literal(1),
  ...baseContent,
})

const workflowStepSchema = z.strictObject({
  id: z.enum(runbookWorkflowStepIds),
  label: prompt(100),
  instruction: prompt(1000),
  actions: z.array(z.enum(runbookWorkflowActions)).max(runbookWorkflowActions.length),
})
const workflowSchema = z.strictObject({
  steps: z.array(workflowStepSchema).length(runbookWorkflowStepIds.length),
}).superRefine((value, ctx) => {
  const ids = value.steps.map((step) => step.id)
  if (new Set(ids).size !== ids.length)
    ctx.addIssue({ code: 'custom', message: '执行步骤不能重复', path: ['steps'] })
  for (const id of runbookWorkflowStepIds)
    if (!ids.includes(id))
      ctx.addIssue({ code: 'custom', message: '执行规范缺少步骤 ' + id, path: ['steps'] })
  if (ids.some((id, index) => id !== runbookWorkflowStepIds[index]))
    ctx.addIssue({
      code: 'custom', path: ['steps'],
      message: '执行步骤顺序由执行器固定：' + runbookWorkflowStepIds.join(' → '),
    })
  const actions = value.steps.flatMap((step) => step.actions)
  if (new Set(actions).size !== actions.length)
    ctx.addIssue({ code: 'custom', message: '同一动作不能登记在多个步骤', path: ['steps'] })
  for (const action of runbookWorkflowActions)
    if (!actions.includes(action))
      ctx.addIssue({ code: 'custom', message: '执行规范未登记动作 ' + action, path: ['steps'] })
})

/** 统一执行规范 v2：步骤、动作归属、每步说明与瞬时错误策略和提示词同快照同哈希。 */
export const runbookContentV2Schema = z.strictObject({
  schemaVersion: z.literal(2),
  ...baseContent,
  workflow: workflowSchema,
  policies: z.strictObject({ transientRetry: z.enum(runbookTransientRetryPolicies) }),
})

export const runbookContentSchema = z.discriminatedUnion('schemaVersion', [
  runbookContentV1Schema, runbookContentV2Schema,
])
export type RunbookRef = { id: string; version: number; sha256: string }
export type RunbookStatus = 'draft' | 'published' | 'archived'
export type Runbook = {
  id: string
  kind: RunbookKind
  version: number
  status: RunbookStatus
  sha256: string
  title: string
  content: RunbookContent
  note?: string
  createdAt: number
  createdBy?: string
  updatedAt?: number
  publishedAt?: number
  publishedBy?: string
  /** 由哪个版本复制/派生；仅用于历史追溯。 */
  basedOn?: string
}

/** 内置默认手册的固定引用。version=0 表示未发布的默认值，与用户发布的 v1+ 区分。 */
export const BUILTIN_RUNBOOK_ID = 'builtin-xhs_leads'
export const builtinRunbookSha = createHash('sha256')
  .update(canonicalJson(DEFAULT_RUNBOOK_CONTENT))
  .digest('hex')
export function builtinRunbook(kind: RunbookKind = 'xhs_leads') {
  if (kind !== 'xhs_leads') return undefined
  const content = defaultRunbookContent()
  return {
    ref: { id: BUILTIN_RUNBOOK_ID, version: 0, sha256: builtinRunbookSha } as RunbookRef,
    title: DEFAULT_RUNBOOK_TITLE,
    content,
  }
}
export function isBuiltinRunbook(ref: Pick<RunbookRef, 'id'>) {
  return ref.id === BUILTIN_RUNBOOK_ID
}

/** 稳定序列化：对象 key 字典序、数组保序、无空白。发布 sha256 与客户端校验都用它。 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map((v) => (v === undefined ? 'null' : canonicalJson(v))).join(',') + ']'
  const row = value as Record<string, unknown>
  return (
    '{' +
    Object.keys(row)
      .filter((k) => row[k] !== undefined)
      .sort()
      .map((k) => JSON.stringify(k) + ':' + canonicalJson(row[k]))
      .join(',') +
    '}'
  )
}
export function runbookSha(content: RunbookContent): string {
  return createHash('sha256').update(canonicalJson(content)).digest('hex')
}
export function runbookSnapshotText(content: RunbookContent): string {
  return canonicalJson(content)
}
/** 严格校验（未知字段报错）并返回新对象。 */
export function parseRunbookContent(value: unknown): RunbookContent {
  return runbookContentSchema.parse(value)
}

export type RunbookPick = { ref: RunbookRef; title: string; content: RunbookContent; builtin?: boolean }
export type RunbookSource = { runbooks?: Runbook[] }

export function nextRunbookVersion(s: RunbookSource, kind: RunbookKind): number {
  let max = 0
  for (const row of s.runbooks || []) if (row.kind === kind && row.version > max) max = row.version
  return max + 1
}
export function latestPublishedRunbook(s: RunbookSource, kind: RunbookKind): Runbook | undefined {
  return (s.runbooks || [])
    .filter((row) => row.kind === kind && row.status === 'published')
    .sort((a, b) => b.version - a.version || (b.publishedAt || 0) - (a.publishedAt || 0))[0]
}
/** 按 attempt 固定的 ref 取回内容；不会读「当前最新」。 */
export function runbookByRef(s: RunbookSource, ref: RunbookRef | undefined): RunbookPick | undefined {
  if (!ref) return undefined
  if (isBuiltinRunbook(ref)) {
    const builtin = builtinRunbook()
    return builtin && builtin.ref.sha256 === ref.sha256 && builtin.ref.version === ref.version ? { ...builtin, builtin: true } : undefined
  }
  const row = (s.runbooks || []).find(
    (x) => x.id === ref.id && x.version === ref.version && x.sha256 === ref.sha256,
  )
  if (!row) return undefined
  return { ref: { id: row.id, version: row.version, sha256: row.sha256 }, title: row.title, content: row.content }
}

/** 领取时选手册：task.runbookId 指定 → 最新 published → 内置默认。
 *  task.runbookId 不存在/类型不符/未发布时抛出，不静默改用其他版本。 */
export function pickRunbookForClaim(
  s: RunbookSource,
  task: { kind: string; runbookId?: string },
): RunbookPick | undefined {
  if (task.kind !== 'xhs_leads') return undefined
  if (task.runbookId) {
    const row = (s.runbooks || []).find((x) => x.id === task.runbookId)
    if (!row) throw Error('操作手册不存在或已删除，请检查任务绑定')
    if (row.kind !== task.kind) throw Error('任务绑定的操作手册类型不符')
    if (row.status !== 'published') throw Error('任务绑定的操作手册未发布或已归档，请重新选择')
    return { ref: { id: row.id, version: row.version, sha256: row.sha256 }, title: row.title, content: row.content }
  }
  const latest = latestPublishedRunbook(s, 'xhs_leads')
  if (latest)
    return { ref: { id: latest.id, version: latest.version, sha256: latest.sha256 }, title: latest.title, content: latest.content }
  return builtinRunbook('xhs_leads')
}
