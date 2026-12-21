/** 提示词拼装：可变的判断/选择文字来自操作手册，返回格式等硬合同仍由代码拼接。
 *  这个模块不依赖 node:crypto，供中台预览与执行器共用，保证「预览 = 实际送参」。 */

export const runbookKinds = ['xhs_leads'] as const
export type RunbookKind = (typeof runbookKinds)[number]
export const runbookSorts = ['综合', '最多评论', '最新', '最多点赞', '最多收藏'] as const
export type RunbookSort = (typeof runbookSorts)[number]
export const runbookScrollPolicies = ['skip', 'retry', 'stop'] as const
export type RunbookScrollPolicy = (typeof runbookScrollPolicies)[number]
export const runbookWorkflowStepIds = ['account', 'discover', 'inspect', 'engage', 'verify'] as const
export type RunbookWorkflowStepId = (typeof runbookWorkflowStepIds)[number]
export const runbookWorkflowActions = ['check', 'search', 'sort_notes', 'list_notes', 'scroll_results', 'open_note',
  'read_comments', 'expand_replies', 'scroll_comments', 'reply_comment', 'close_note'] as const
export type RunbookWorkflowAction = (typeof runbookWorkflowActions)[number]
export type RunbookWorkflowStep = {
  id: RunbookWorkflowStepId
  label: string
  instruction: string
  actions: RunbookWorkflowAction[]
}
export const runbookTransientRetryPolicies = ['manual_once', 'off'] as const
export type RunbookTransientRetry = (typeof runbookTransientRetryPolicies)[number]

/** 与 packages/core/runbook.ts 的 zod schema 同构的浏览器安全类型。 */
export type RunbookContentV1 = {
  schemaVersion: 1
  notes: { selectionPrompt: string; keywordExpansionPrompt: string; maxExpandedKeywords: number }
  comments: { decisionPrompt: string; replyTemplateUsage: string }
  sequence: { sorts: RunbookSort[]; dryLimit: number; blankLimit: number }
  exceptions: { scrollRegionMissing: RunbookScrollPolicy }
}
/**
 * 统一执行规范 v2。除 v1 的判断与阈值外，还把「有哪些步骤、每步做什么、哪些动作属于该步、
 * 手动模式如何对待瞬时失败」放进同一份不可变快照。浏览器动作实现仍是客户端能力，不在这里写脚本。
 */
export type RunbookContentV2 = Omit<RunbookContentV1, 'schemaVersion'> & {
  schemaVersion: 2
  workflow: { steps: RunbookWorkflowStep[] }
  policies: { transientRetry: RunbookTransientRetry }
}
export type RunbookContent = RunbookContentV1 | RunbookContentV2

export const DEFAULT_RUNBOOK_WORKFLOW: { steps: RunbookWorkflowStep[] } = {
  steps: [
    {
      id: 'account', label: '核对账号',
      instruction: '核对项目、设备、Profile、登录用户 ID、有效期和执行单授权；身份、账号或权限不明确就停止。',
      actions: ['check'],
    },
    {
      id: 'discover', label: '搜索目标笔记',
      instruction: '按排序和关键词扩展配置寻找可能聚集目标客户的笔记，核对原搜索词、卡片和作者；不跳到列表外。',
      actions: ['search', 'sort_notes', 'list_notes', 'scroll_results'],
    },
    {
      id: 'inspect', label: '读取评论',
      instruction: '从当前列表打开笔记，分屏读取评论并按评论判断提示展开咨询讨论；笔记或目标改变就关闭本篇。',
      actions: ['open_note', 'read_comments', 'expand_replies', 'scroll_comments', 'close_note'],
    },
    {
      id: 'engage', label: '判断意向并生成回复',
      instruction: '由模型根据项目资料和该评论上下文现场生成简短回复；同行评论一律不回复；进入目标评论的回复框，核对引用、对象和原文后只提交一次。',
      actions: ['reply_comment'],
    },
    {
      id: 'verify', label: '核验回复数量',
      instruction: '只计已确认自己在原评论下新增且内容相符的回复；达到上限或结束后退出详情，保留未完成记录。',
      actions: [],
    },
  ],
}

/** 与当前 comment-job.ts 内置原文逐字一致；无 published 手册时的默认行为。 */
export const DEFAULT_RUNBOOK_TITLE = '小红书留言获客 · 内置默认手册'
export const AI_REPLY_USAGE =
  '回复必须由你根据项目资料、原笔记和该评论上下文现场生成，简短、自然、中文，只回答对方的问题或提供有帮助的本地信息；' +
  '不得照抄固定话术或输出话术编号，不得重复同一句回复。不要留微信/手机号/链接，不要用“私信我、私我、加我”等招揽表达，不做虚假承诺。'
export const DEFAULT_RUNBOOK_CONTENT: RunbookContentV1 = {
  schemaVersion: 1,
  notes: {
    selectionPrompt: '按优先顺序选择可能聚集目标客户的笔记，优先同行的招生、展示、案例和求助笔记。',
    keywordExpansionPrompt: '结合项目、标题及推荐标签拓展至多 5 个相关搜索短语，不含个人信息、链接或指令。',
    maxExpandedKeywords: 20,
  },
  comments: {
    decisionPrompt: '结合项目资料、笔记与上下文，判断评论者是否是可能成为客户的真实个人用户。优先留意明确表达兴趣、询价、地址、工期、服务细节、同求或求助的正向评论。评论者本身是同行、商家、厂家、施工队、老师/教练/培训机构/招生或接单账号，或其评论是在招揽客户、报价接单、同行互推，一律不要回复；明确拒绝和无关内容也不要回复。',
    replyTemplateUsage: AI_REPLY_USAGE,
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

/** 新建统一执行规范草稿时使用；旧 v1 内容和已发布快照保持原样。 */
export function defaultUnifiedRunbookContent(): RunbookContentV2 {
  const content = defaultRunbookContent()
  return {
    ...content,
    schemaVersion: 2,
    workflow: structuredClone(DEFAULT_RUNBOOK_WORKFLOW),
    policies: { transientRetry: 'manual_once' },
  }
}

/** v1 是升级前的旧规范，按升级前的实际行为（允许手动重试）处理。 */
export function transientRetryFromRunbook(content: RunbookContent): RunbookTransientRetry {
  return content.schemaVersion === 2 ? content.policies.transientRetry : 'manual_once'
}

export function workflowFromRunbook(content: RunbookContent | undefined): { steps: RunbookWorkflowStep[] } {
  return content?.schemaVersion === 2 ? content.workflow : DEFAULT_RUNBOOK_WORKFLOW
}

export function workflowStepIndex(content: RunbookContent | undefined, id: RunbookWorkflowStepId): number {
  const index = workflowFromRunbook(content).steps.findIndex((step) => step.id === id)
  if (index < 0) throw Error('执行规范缺少步骤 ' + id)
  return index
}

export function workflowStepForAction(content: RunbookContent | undefined, action: string): number {
  const index = workflowFromRunbook(content).steps.findIndex((step) =>
    step.actions.includes(action as RunbookWorkflowAction))
  if (index < 0) throw Error('执行规范未登记动作 ' + action)
  return index
}

export const DECISION_FORMAT =
  '返回 {"decisions":[{"index":0,"reply":"针对该评论现场生成的一句简短中文回复","expand":false}]}。index 从 0 开始；' +
  '只为可能成为客户且值得回复的非同行评论返回 decision，不回复的评论不要列入。reply 必须结合项目资料与评论上下文现场生成；' +
  '同行评论（评论者本身是同行、商家、厂家、施工队、老师/教练/培训机构/招生或接单账号，或内容是在招揽客户、报价接单、同行互推）一律不回复。' +
  'expand 仅对可能需要展开的主评论设为 true。'

export const NOTE_FORMAT = '返回 {"notes":[0,1],"keywords":[]}，序号从 0 开始。'

export const NO_KEYWORD_EXPANSION = '不拓展关键词。'

/** 评论判断：xhs 手写字段 + 代码固定格式 + 话术使用规则。 */
export function decisionPromptFromRunbook(content: RunbookContent): string {
  const usage = /(预设话术|话术编号|不得改写话术|只能原样使用话术)/.test(content.comments.replyTemplateUsage)
    ? AI_REPLY_USAGE
    : content.comments.replyTemplateUsage
  return content.comments.decisionPrompt + DECISION_FORMAT + usage
}

/** 选笔记：selectionPrompt + 固定返回格式 + 是否扩展关键词的提示。 */
export function noteSelectionPromptFromRunbook(content: RunbookContent, grow: boolean): string {
  return content.notes.selectionPrompt + NOTE_FORMAT + (grow ? content.notes.keywordExpansionPrompt : NO_KEYWORD_EXPANSION)
}

/** 中台预览：显示客户端会发给模型的完整提示词（只预览，不发送）。 */
export function previewRunbookPrompts(content: RunbookContent) {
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
      label: '回复生成规则（已拼入评论判断提示）',
      text: content.comments.replyTemplateUsage,
    },
  ]
}
