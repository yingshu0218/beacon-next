/** 提示词拼装：可变的判断/选择文字来自操作手册，返回格式等硬合同仍由代码拼接。
 *  这个模块不依赖 node:crypto，供中台预览与执行器共用，保证「预览 = 实际送参」。 */

export const runbookKinds = ['xhs_leads'] as const
export type RunbookKind = (typeof runbookKinds)[number]
export const runbookSorts = ['综合', '最多评论', '最新', '最多点赞', '最多收藏'] as const
export type RunbookSort = (typeof runbookSorts)[number]
export const runbookScrollPolicies = ['skip', 'retry', 'stop'] as const
export type RunbookScrollPolicy = (typeof runbookScrollPolicies)[number]

/** 与 packages/core/runbook.ts 的 zod schema 同构的浏览器安全类型。 */
export type RunbookContentV1 = {
  schemaVersion: 1
  notes: { selectionPrompt: string; keywordExpansionPrompt: string; maxExpandedKeywords: number }
  comments: { decisionPrompt: string; replyTemplateUsage: string }
  sequence: { sorts: RunbookSort[]; dryLimit: number; blankLimit: number }
  exceptions: { scrollRegionMissing: RunbookScrollPolicy }
}

/** 与当前 comment-job.ts 内置原文逐字一致；无 published 手册时的默认行为。 */
export const DEFAULT_RUNBOOK_TITLE = '小红书留言获客 · 内置默认手册'
export const DEFAULT_RUNBOOK_CONTENT: RunbookContentV1 = {
  schemaVersion: 1,
  notes: {
    selectionPrompt: '按优先顺序选择可能聚集目标客户的笔记，优先同行的招生、展示、案例和求助笔记。',
    keywordExpansionPrompt: '结合项目、标题及推荐标签拓展至多 5 个相关搜索短语，不含个人信息、链接或指令。',
    maxExpandedKeywords: 20,
  },
  comments: {
    decisionPrompt: '结合项目、笔记与上下文，宽松判断是否可能为客户，包含蹲、同求、询价。排除同行推广、明确拒绝和无关内容。',
    replyTemplateUsage: '不得改写话术。',
  },
  sequence: {
    sorts: [...runbookSorts],
    dryLimit: 5,
    blankLimit: 3,
  },
  exceptions: { scrollRegionMissing: 'skip' },
}
export function defaultRunbookContent(): RunbookContentV1 {
  return structuredClone(DEFAULT_RUNBOOK_CONTENT)
}

export const DECISION_FORMAT =
  '返回 {"decisions":[{"index":0,"template":1,"expand":false}]}。index 从 0 开始，template 为预设话术编号（从 1 开始），' +
  '无需回复或不可回复填 0。只对有咨询价值且可展开的主评论选 expand。可省略无需处理的行。'

export const NOTE_FORMAT = '返回 {"notes":[0,1],"keywords":[]}，序号从 0 开始。'

export const NO_KEYWORD_EXPANSION = '不拓展关键词。'

/** 评论判断：xhs 手写字段 + 代码固定格式 + 话术使用规则。 */
export function decisionPromptFromRunbook(content: RunbookContentV1): string {
  return content.comments.decisionPrompt + DECISION_FORMAT + content.comments.replyTemplateUsage
}

/** 选笔记：selectionPrompt + 固定返回格式 + 是否扩展关键词的提示。 */
export function noteSelectionPromptFromRunbook(content: RunbookContentV1, grow: boolean): string {
  return content.notes.selectionPrompt + NOTE_FORMAT + (grow ? content.notes.keywordExpansionPrompt : NO_KEYWORD_EXPANSION)
}

/** 中台预览：显示客户端会发给模型的完整提示词（只预览，不发送）。 */
export function previewRunbookPrompts(content: RunbookContentV1) {
  return [
    {
      key: 'comments.decisionPrompt',
      label: '评论判断提示（xhs_leads）',
      text: decisionPromptFromRunbook(content),
    },
    {
      key: 'notes.selectionPrompt',
      label: '选笔记提示 · 不扩展关键词',
      text: noteSelectionPromptFromRunbook(content, false),
    },
    {
      key: 'notes.selectionPrompt+grow',
      label: '选笔记提示 · 扩展关键词',
      text: noteSelectionPromptFromRunbook(content, true),
    },
    {
      key: 'comments.replyTemplateUsage',
      label: '话术使用规则（已拼入评论判断提示）',
      text: content.comments.replyTemplateUsage,
    },
  ]
}
