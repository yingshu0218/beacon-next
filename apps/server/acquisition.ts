import { createHash } from 'node:crypto'
import { z } from 'zod'
import { acquisitionSetup } from '../../packages/core/acquisition.ts'
import { projectSchema } from '../../packages/core/domain.ts'
import { isDyCommentTask, templates, type Kind, type Project, type State } from '../../packages/core/model.ts'

type Save = (command: unknown) => State
const id = z.string().trim().min(1).max(200)
const selected = { projectId: id }
const revision = (p: Project) => createHash('sha256').update(JSON.stringify(p)).digest('hex')
const edit = { ...selected, revision: id.describe('最近一次读取项目返回的 revision') }
const fields = projectSchema.shape
const commentKind = z.enum(['xhs_leads', 'xhs_comment_dm', 'dy_comment', 'dy_comment_dm'])
const acquisitionCommentKind = (kind: Kind | undefined) =>
  kind === 'xhs_leads' || kind === 'xhs_comment_dm' || kind === 'dy_comment' || kind === 'dy_comment_dm'
// 局部更新不使用项目整表保存时的默认值，未提供的字段必须原样保留。
const content = {
  name: fields.name,
  description: fields.description.removeDefault().optional(),
  audience: fields.audience.removeDefault().optional(),
  keywords: fields.keywords.removeDefault().optional(),
  xhsKeywords: fields.xhsKeywords.unwrap().removeDefault().optional(),
  xhsReplies: fields.xhsReplies.describe('小红书留言和首信共享的语义参考，须结合原评改写。业务事实请填 description'),
  dyReplies: fields.dyReplies.describe('仅供旧单备查。新留言由 Agent 根据项目资料与评论上下文生成'),
}
const count = z.int().min(1).max(500)
function project(s: State, projectId: string, expected?: string) {
  const p = s.projects.find((p) => p.id === projectId)
  if (p?.purpose !== 'acquisition') throw Error('仅支持已标记为获客的项目，请先在中台核对项目类型')
  if (expected && revision(p) !== expected) throw Error('项目已变更，请重新读取并核对修改')
  return p
}
function describe(s: State, p: Project) {
  const first=s.tasks.find(t=>!t.archived && t.projectId===p.id && acquisitionCommentKind(t.kind))
  const dy=first?isDyCommentTask(first.kind):p.accounts.some(a=>a.platform==='抖音') && !p.accounts.some(a=>a.platform==='小红书')
  return {
    project: { ...p, accounts: p.accounts.filter((a) => a.platform === '小红书' || a.platform === '抖音') },
    revision: revision(p),
    tasks: s.tasks
      .filter((t) => !t.archived && t.projectId === p.id && acquisitionCommentKind(t.kind))
      .map(({ id, name, kind, version, accountIds, mode, limit, params }) => ({
        id,
        kind,
        name,
        version,
        accountIds,
        mode,
        limit,
        params,
      })),
    path: '/#projects/' + p.id + (dy ? first?.kind==='dy_comment_dm'?'/prepare-dy-dm':'/prepare-dy' : first?.kind==='xhs_comment_dm'?'/prepare-dm':'/prepare'),
  }
}
function saveProject(s: State, save: Save, input: Partial<Project> & { name: string }) {
  if (s.projects.some((p) => p.id !== input.id && p.name.trim() === input.name))
    throw Error('已存在同名项目，请核对后继续配置或使用其他名称')
  const next = save({ op: 'project', project: input })
  const saved = next.projects.find((p) => (input.id ? p.id === input.id : p.name === input.name))
  if (
    !saved ||
    saved.purpose !== 'acquisition' ||
    Object.entries(input).some(([k, v]) => JSON.stringify(saved[k as keyof Project]) !== JSON.stringify(v))
  )
    throw Error('未确认项目保存结果，请重新读取并检查幂等键')
  return describe(next, saved)
}

function tool<T extends z.ZodRawShape>(
  name: string,
  description: string,
  shape: T,
  run: (s: State, args: z.infer<z.ZodObject<T>>, save: Save) => unknown,
) {
  const schema = z.strictObject(shape)
  const inputSchema = z.toJSONSchema(schema, { target: 'draft-7' })
  return {
    definition: { name, description, inputSchema },
    call: (s: State, args: unknown, save: Save) => run(s, schema.parse(args), save),
  }
}

export const acquisitionTools = [
  tool(
    'beacon_project_get',
    '仅列出获客项目。传 projectId 读取项目资料、抖音和小红书绑定、留言任务及版本。',
    {
      projectId: id.optional(),
    },
    (s, { projectId }) =>
      projectId
        ? describe(s, project(s, projectId))
        : {
            projects: s.projects
              .filter((p) => p.purpose === 'acquisition')
              .map(({ id, name }) => ({ id, name })),
          },
  ),
  tool(
    'beacon_project_create',
    '按用户确认的内容新建获客项目，可只保存名称。其他类型请使用中台表单。',
    {
      purpose: z.literal('acquisition'),
      ...content,
    },
    (s, args, save) => saveProject(s, save, args),
  ),
  tool(
    'beacon_project_update',
    '仅修改已确认的获客资料。数组整体替换，省略的字段和已有绑定不变。',
    {
      ...edit,
      ...content,
      name: fields.name.optional(),
    },
    (s, { projectId, revision, ...changes }, save) => {
      const p = project(s, projectId, revision)
      if (!Object.keys(changes).length) throw Error('请提供要修改的字段')
      return saveProject(s, save, { ...p, ...changes })
    },
  ),
  tool(
    'beacon_project_check',
    '核对获客配置和设备已上报状态。不会访问平台、调用设备或下发任务。',
    {
      ...selected,
      kind: commentKind.optional(),
      taskId: id.optional(),
      account: id.optional(),
      deviceId: id.optional(),
    },
    (s, { projectId, kind, taskId, account, deviceId }) => {
      const p = project(s, projectId)
      const requested = s.tasks.find(t => t.id === taskId)
      const selected = kind ?? (requested && acquisitionCommentKind(requested.kind) ? requested.kind : 'xhs_leads')
      const platform = templates[selected].platform
      const r = acquisitionSetup(s, p, taskId, account, deviceId, selected)
      if ((taskId && !r.task) || (account && !r.account) || (deviceId && r.device?.id !== deviceId))
        throw Error('所选留言任务、账号或设备与项目范围不符')
      const steps = r.steps
      const missing = [
        !steps.brief && '补充业务、地区和适用人群（可填不限）或项目资料',
        !steps.keywords && '补充搜索词',
        !steps.account && !(r.staleTask && p.accounts.some(a => a.platform === platform)) &&
          (r.accounts.length > 1 && !r.account
            ? '指定要核对的' + platform + '账号'
            : '在中台核对' + platform + '账号、电脑和 Ego Profile 绑定'),
        !steps.task && (r.staleTask ? '原任务账号已移除或更名，请编辑留言任务重新选择账号'
          : r.tasks.length ? '选择留言任务' : '保存留言任务配置'),
      ].filter(Boolean)
      return {
        projectId,
        steps,
        missing,
        deviceIssue: r.issue || null,
        keywordCount: r.keywords.size,
        replyCount: r.replies.length, contentMode:'generated',
        taskId: r.task?.id,
        revision: revision(p),
      }
    },
  ),
  tool(
    'beacon_task_create',
    '仅保存评论区获客任务，不下发、不排期。抖音统一使用 dy_comment，dyChannels 决定只留言、只私信或先后顺序。每账号每渠道目标默认 10 人，单作品默认留言 3 人、私信 10 人。不同账号并行，同项目每人各渠道一次。Agent 自主筛选及生成。dy_comment_dm 兼容旧任务。小红书 xhs_leads 默认每账号 100 条、每篇最多 3 条，按上下文生成定向回复。小红书 xhs_comment_dm 同区间与上限，须确认本单新增关注后才可发首信，不发评论。区分企业买家和同行招揽。',
    {
      ...edit,
      kind: commentKind,
      name: fields.name,
      accountIds: z.array(id).min(1).optional(),
      mode: z.enum(['hybrid', 'hermes', 'workbuddy', 'folder', 'dsh']).optional(),
      bot: id.optional(),
      dshModel: z.string().max(200).optional().describe('保留模型偏好，实际由项目会话领取'),
      limit: count.optional(),
      perNoteLimit: count.optional(),
      dyChannels:z.enum(['comment','dm','comment_dm','dm_comment']).optional().describe('抖音渠道及顺序，默认仅留言'),
      dmLimit:count.optional().describe('统一模板的每账号私信目标人数'),
      dmPerNoteLimit:count.optional().describe('统一模板的单作品私信人数上限'),
      replyHint:z.string().trim().max(1000).optional().describe('留言语义参考，按评论现场生成'),
      criteria:z.string().trim().max(3000).optional().describe('评论区客户范围、优先顺序及明确排除，留空沿用项目资料'),
      message:z.string().trim().max(1000).optional().describe('评论私信语义参考，现场生成正文'),
      keyword: z.string().trim().min(1).max(120).optional(),
      expandKeywords: z.boolean().optional(),
      strictKeywords:z.boolean().optional().describe('为 true 时只查 keyword，未传 keyword 则限定项目关键词'),
      policyIds:z.array(z.uuid()).max(100).optional().describe('固定适用的已发布规范版本'),
    },
    (s, { revision, keyword, perNoteLimit, dyChannels, dmLimit, dmPerNoteLimit, replyHint, expandKeywords, strictKeywords, criteria, message, ...task }, save) => {
      const p = project(s, task.projectId, revision)
      if (s.tasks.some((t) => t.projectId === p.id && t.name.trim() === task.name))
        throw Error('项目已有同名任务，请先核对现有配置')
      const platform = templates[task.kind].platform
      if (p.accounts.some((a) => a.platform === platform) && !task.accountIds)
        throw Error('请明确选择任务使用的已绑定' + platform + '账号')
      const dy = isDyCommentTask(task.kind)
      if (dy && expandKeywords !== undefined) throw Error('抖音任务不接受 expandKeywords')
      if(task.kind==='xhs_comment_dm' && replyHint || task.kind==='dy_comment_dm' && replyHint) throw Error('请只填写本渠道语义参考')
      if(task.kind!=='dy_comment' && [dyChannels,dmLimit,dmPerNoteLimit].some(x=>x!==undefined)) throw Error('请使用抖音评论区获客统一模板')
      if(task.kind==='xhs_leads' && message) throw Error('请使用留言语义参考 replyHint')
      const params = { ...(keyword && { keyword }), perNoteLimit,strictKeywords, ...(!dy && { expandKeywords }),
        ...(criteria && {criteria}), ...(message && {message}), ...(task.kind==='xhs_leads' && replyHint && {replyHint}), ...(task.kind==='dy_comment' && {dyChannels,dmLimit,dmPerNoteLimit,replyHint}) }
      const next = save({ op: 'task', task: { ...task, params } })
      const saved = next.tasks.find(
        (t) => t.projectId === p.id && t.name === task.name && t.kind === task.kind,
      )
      if (!saved) throw Error('未确认任务保存结果，请重新读取并检查幂等键')
      return { task: saved, path: '/#projects/' + p.id + (task.kind === 'dy_comment' ? '/prepare-dy'
        : task.kind === 'dy_comment_dm' ? '/prepare-dy-dm' : task.kind === 'xhs_comment_dm' ? '/prepare-dm' : '/prepare') }
    },
  ),
]
