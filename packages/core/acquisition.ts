import {
  componentFor,
  hasExecutor,
  isDyCommentTask,
  online,
  templates,
  type Account,
  type Device,
  type Project,
  type State,
  type Task,
} from './model.ts'
import { taskAccounts } from './accounts.ts'

// 主页分享链接可能带有临时参数。只取路径里的 ID，不请求短链或保存分享参数。
export function xhsProfileId(input: string) {
  const value = input.trim()
  const id = /^[\w-]{1,120}$/.test(value)
    ? value
    : /^https:\/\/(?:www\.)?xiaohongshu\.com\/user\/profile\/([\w-]{1,120})\/?(?:[?#]\S*)?$/i.exec(value)?.[1]
  return id && id !== 'self' ? id : undefined
}

// 抖音个人主页路径里的 sec_uid。昵称、主页占位符和带参数的分享链接不进入下发快照。
export function dyProfileId(input: string) {
  const value = input.trim()
  const id = /^[\w-]{1,120}$/.test(value) ? value
    : /^https:\/\/(?:www\.)?douyin\.com\/user\/([\w-]{1,120})\/?(?:[?#]\S*)?$/i.exec(value)?.[1]
  return id && id !== 'self' ? id : undefined
}

type CommentKind = 'xhs_leads' | 'xhs_comment_dm' | 'dy_comment' | 'dy_comment_dm'
function commentAccounts(project: Project | undefined, task: Task | undefined, kind: CommentKind) {
  if (!project) return []
  if (!task) return project.accounts.filter((a) => a.platform === templates[kind].platform)
  if (task.kind !== kind || task.projectId !== project.id) return []
  try {
    return taskAccounts(project, task)
  } catch {
    return []
  }
}

export function xhsAccounts(project: Project | undefined, task?: Task) {
  return commentAccounts(project, task, task?.kind === 'xhs_comment_dm' ? 'xhs_comment_dm' : 'xhs_leads')
}
export function inspectXhs(s: State, project?: Project, task?: Task, account?: Account, device?: Device) {
  return inspectComments(task?.kind === 'xhs_comment_dm' ? 'xhs_comment_dm' : 'xhs_leads', s, project, task, account, device)
}
function inspectComments(kind: CommentKind, s: State, project?: Project, task?: Task, account?: Account, device?: Device) {
  const dy = isDyCommentTask(kind)
  const docCount = project
    ? new Set(s.documents.filter((d) => d.projectId === project.id && d.body.trim()).map((d) => d.id)).size
    : 0
  const brief = !!(project?.description.trim() && project.audience.trim())
  const keywords = new Set(
    [...(task?.params.keyword && (dy || task.params.strictKeywords || task.params.expandKeywords===false) ? [] : project?.keywords || []),
      ...(dy || task?.params.strictKeywords || task?.params.expandKeywords===false ? [] : project?.xhsKeywords || []), String(task?.params.keyword || '')]
      .map((k) => k.trim())
      .filter(Boolean),
  )
  const replies:string[]=[]
  const release = componentFor(s, device)
  const scoped = commentAccounts(project, task, kind)
  const staleTask = Array.isArray(task?.accountIds) && !scoped.length
  const bound = !!(
    account &&
    account.platform === templates[kind].platform &&
    (dy ? dyProfileId : xhsProfileId)(account.account) === account.account &&
    device &&
    (!account.deviceId || account.deviceId === device.id) &&
    scoped.some((a) => a.account === account.account && a.profile === account.profile && a.deviceId === account.deviceId) &&
    device.profiles.includes(account.profile) &&
    !s.projects.some(
      (p) =>
        p.id !== project?.id &&
        p.accounts.some(
          (other) =>
            other.platform === account.platform && other.deviceId === device.id && other.profile === account.profile,
        ),
    )
  )
  let issue = ''
  if (!device) issue = '选择执行电脑'
  else if (!online(device, s.now)) issue = '设备离线'
  else if(s.schemaVersion===2 && device.taskProtocol!==2) issue='设备尚不支持 2.0 协议，请核对版本和锁定设置'
  else if (device.paused) issue = '设备已暂停接单'
  else if (dy && !release?.files.includes('dy-comments.js')) issue = '请更新支持抖音评论区获客的客户端'
  else if (s.deliveryOnly) {
    if (!device.canDeliver || !device.canWorkspace) issue = '请升级至支持仅收单的客户端'
  }
  else if (!release?.files.includes(dy ? 'dy-comments.js' : 'xhs-comments.js')) issue = '执行组件不支持评论区获客，请升级'
  else if ((release.taskWorkspace || task?.workDir) && !device.canWorkspace)
    issue = '客户端需要更新才能使用运行目录'
  else if (device.env['Ego Browser'] !== '已就绪') issue = 'Ego Browser 未就绪'
  else if (task?.workDir && !release.taskWorkspace) issue = '当前组件不支持指定运行目录'
  else if (task?.mode === 'script') issue = '请选择支持判断意向的执行方式'
  else if (task?.mode === 'workbuddy' && !release.files.includes('workbuddy-mcp.cjs'))
    issue = '执行组件不支持 WorkBuddy'
  else if (task?.mode === 'dsh' && !release.dshAgent) issue = '执行组件不支持 DSH'
  else if (task?.mode === 'dsh' && task.dshModel && !release.dshAuto) issue = '请更新支持 DSH 自动调用的执行组件'
  else if (task?.mode === 'dsh' && task.dshModel && !hasExecutor(device, task)) issue = '请在客户端运行设置中开放所选 DSH 模型并重新检测'
  else if (task?.mode === 'dsh' && !hasExecutor(device, task)) issue = '请更新客户端并在执行电脑启动 DSH'
  else if (task?.mode === 'folder' && !release.folderAgent) issue = '执行组件不支持本地 Agent'
  else if (task && !hasExecutor(device, task))
    issue =
      task.mode === 'workbuddy'
        ? 'WorkBuddy 未接单'
        : task.mode === 'folder'
          ? '本地 Agent 未就绪'
          : 'Hermes 实例未连接'
  const steps = {
    brief: brief || !!docCount,
    keywords: !!keywords.size || !!(task && !task.params.strictKeywords && task.params.expandKeywords!==false),
    replies: true,
    account: bound,
    task: !!task && task.mode !== 'script' && !staleTask,
  }
  return { docCount, keywords, replies, issue, steps, staleTask }
}

export function acquisitionSetup(s: State, project?: Project, tid = '', uid = '', did = '', kind: CommentKind = 'xhs_leads') {
  const tasks = s.tasks.filter((t) => !t.archived && (t.kind===kind || kind==='dy_comment' && t.kind==='dy_comment_dm') && t.projectId === project?.id)
  const task = tasks.find((t) => t.id === tid) ?? (tasks.length === 1 && !tid ? tasks[0] : undefined)
  const accounts = commentAccounts(project, task, kind)
  const account =
    accounts.find((a) => a.account === uid) ?? (accounts.length === 1 && !uid ? accounts[0] : undefined)
  const devices = s.devices.filter((d) =>
    account?.deviceId ? d.id === account.deviceId : !account || d.profiles.includes(account.profile),
  )
  const available = devices.filter((d) => online(d, s.now) && !d.paused)
  const device =
    devices.find((d) => d.id === (account?.deviceId || did)) ??
    (did ? undefined : available.length === 1 ? available[0] : devices.length === 1 ? devices[0] : undefined)
  const r = inspectComments(kind, s, project, task, account, device)
  return { tasks, task, accounts, account, devices, device, ...r }
}
