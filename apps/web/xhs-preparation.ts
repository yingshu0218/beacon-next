import {
  hasExecutor,
  online,
  type Account,
  type Device,
  type Order,
  type Project,
  type State,
  type Task,
} from '../../packages/core/model.ts'
import { taskAccounts } from '../../packages/core/accounts.ts'

export function xhsAccounts(project: Project | undefined, task?: Task) {
  if (!project) return []
  if (!task) return project.accounts.filter((a) => a.platform === '小红书')
  if (task.kind !== 'xhs_leads' || task.projectId !== project.id) return []
  try {
    return taskAccounts(project, task)
  } catch {
    return []
  }
}

export function previewCommand(task: Task, device: Device, account: Account) {
  return {
    op: 'run',
    taskId: task.id,
    deviceId: device.id,
    accountIds: [account.account],
    write: false,
    offline: false,
  } as const
}

// 用当前项目和本次选中的账号判断，旧任务、其他设备或旧版话术的预演不代表本次通过。
function sameInputs(s: State, o: Order, p: Project, t: Task) {
  const previous = o.project
  const docs = s.documents.filter(
    (doc, i) =>
      (!doc.projectId || doc.projectId === p.id) && s.documents.findIndex((d) => d.id === doc.id) === i,
  )
  return (
    t.version === o.task.version &&
    p.name === previous.name &&
    p.description === previous.description &&
    p.audience === previous.audience &&
    JSON.stringify([p.keywords, p.xhsKeywords ?? [], p.xhsReplies]) ===
      JSON.stringify([previous.keywords, previous.xhsKeywords ?? [], previous.xhsReplies]) &&
    docs.length === (o.documents?.length ?? 0) &&
    docs.every((doc) => o.documents?.some((d) => d.id === doc.id && d.version === doc.version))
  )
}

export function inspectXhs(s: State, project?: Project, task?: Task, account?: Account, device?: Device) {
  const docCount = project
    ? new Set(s.documents.filter((d) => d.projectId === project.id && d.body.trim()).map((d) => d.id)).size
    : 0
  const brief = !!(project?.description.trim() && project.audience.trim())
  const keywords = new Set(
    [...(project?.keywords || []), ...(project?.xhsKeywords || []), String(task?.params.keyword || '')]
      .map((k) => k.trim())
      .filter(Boolean),
  )
  const replies = (project?.xhsReplies || []).filter((t) => !!t.trim())
  const version =
    device && !device.autoUpdate && device.component
      ? device.component
      : s.components.find((c) => c.active)?.version
  const release = s.components.find((c) => c.version === version)
  const bound = !!(
    account &&
    device &&
    (!account.deviceId || account.deviceId === device.id) &&
    xhsAccounts(project, task).some((a) => a.account === account.account && a.profile === account.profile) &&
    device.profiles.includes(account.profile) &&
    !s.projects.some(
      (p) =>
        p.id !== project?.id &&
        p.accounts.some(
          (other) =>
            other.platform === '小红书' && other.deviceId === device.id && other.profile === account.profile,
        ),
    )
  )
  const checks = device?.diagnostics?.filter((c) => c.version === device.version) || []
  const environment = checks.find((c) => c.kind === 'environment')
  const browser = checks.find((c) => c.kind === 'browser' && c.profile === account?.profile)
  let issue = ''
  if (!device) issue = '选择执行电脑'
  else if (!online(device, s.now)) issue = '设备离线'
  else if (device.paused) issue = '设备已暂停接单'
  else if (!release?.files.includes('xhs-comments.js')) issue = '执行组件不支持留言，请升级'
  else if ((release.taskWorkspace || task?.workDir) && !device.canWorkspace)
    issue = '客户端需要更新才能使用运行目录'
  else if (device.env['Ego Browser'] !== '已就绪') issue = 'Ego Browser 未就绪'
  else if (task?.workDir && !release.taskWorkspace) issue = '当前组件不支持指定运行目录'
  else if (task?.mode === 'script') issue = '请选择支持判断意向的执行方式'
  else if (task?.mode === 'workbuddy' && !release.files.includes('workbuddy-mcp.cjs'))
    issue = '执行组件不支持 WorkBuddy'
  else if (task?.mode === 'folder' && !release.folderAgent) issue = '执行组件不支持本地 Agent'
  else if (task && !hasExecutor(device, task))
    issue =
      task.mode === 'workbuddy'
        ? 'WorkBuddy 未接单'
        : task.mode === 'folder'
          ? '本地 Agent 未就绪'
          : 'Hermes 实例未连接'
  const last =
    bound && task && project && account && device
      ? s.orders.find(
          (o) =>
            !o.write &&
            o.task.id === task.id &&
            o.project.id === project.id &&
            o.deviceId === device.id &&
            o.account.profile === account.profile &&
            o.account.account === account.account &&
            o.task.kind === 'xhs_leads',
        )
      : undefined
  const stale = !!(
    last &&
    task &&
    project &&
    (last.component !== version || !sameInputs(s, last, project, task))
  )
  const pending = !!last && ['queued', 'scheduled', 'running', 'paused'].includes(last.status)
  const selected =
    !stale &&
    last?.status === 'done' &&
    !!last.attempts.at(-1)?.logs.some((l) => l.message.includes('预演选用话术'))
  const canPreview = !!task && bound && !issue && !!keywords.size && !!replies.length && !pending
  return {
    docCount,
    brief,
    keywords,
    replies,
    issue,
    bound,
    environment,
    browser,
    last,
    selected,
    pending,
    stale,
    canPreview,
  }
}
