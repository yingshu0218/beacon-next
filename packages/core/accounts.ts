import { templates, type Account, type AccountSelection, type Project, type Task } from './model.ts'

type Scope = Pick<Task, 'kind' | 'accountIds'>

export const mcpAccountIds = {
  description: '平台账号标识数组，或 all 表示范围内的全部账号',
  oneOf: [{ type: 'array', items: { type: 'string' }, minItems: 1, uniqueItems: true }, { const: 'all' }],
}

// 只在任务所属平台内查找。移除、改名或越权的账号都不能回退到另一个绑定。
function select(accounts: Account[], ids?: AccountSelection) {
  if (!ids || ids === 'all') return accounts
  if (!ids.length || new Set(ids).size !== ids.length) throw Error('请选择账号，不能重复选择')
  const byId = new Map(accounts.map((a) => [a.account, a]))
  return ids.map((id) => {
    const a = byId.get(id)
    if (!a) throw Error('账号未绑定到该项目和平台，或超出任务范围，请重新选择')
    return a
  })
}

export function taskAccounts(project: Project, task: Scope) {
  // 公开公告按项目串行，复用执行单的资源标识，不向项目添加平台账号。
  if (task.kind === 'tender_research')
    return select([{ platform: '公开公告', account: project.id, profile: '' }], task.accountIds)
  return select(project.accounts.filter((a) => a.platform === templates[task.kind].platform), task.accountIds)
}

export function resolveAccounts(project: Project, task: Scope, ids?: AccountSelection) {
  const allowed = taskAccounts(project, task)
  if (!allowed.length) throw Error('请先绑定项目的' + templates[task.kind].platform + '账号与 Ego Profile')
  if (!ids && !task.accountIds && allowed.length > 1) throw Error('项目有多个同平台账号，请指定执行账号或全选')
  return select(allowed, ids)
}

// 新单在中台逐账号检查，客户端对已冻结的旧单执行同一校验。
export function screenCriteria(params: Task['params']) {
  const jobs = params.companies
  if (!jobs || typeof jobs !== 'object' || Array.isArray(jobs) || !Object.keys(jobs).length ||
      Object.entries(jobs).some(([key, value]) => !key.trim() || typeof value !== 'string' || !value.trim()))
    throw Error('请先配置岗位与企业映射 companies')
  const criteria = typeof params.criteria === 'string' ? params.criteria.trim() : ''
  const terms = criteria.split(/[,，\n]+/).map(word => word.trim()).filter(Boolean)
  if (!terms.length) throw Error('请先填写简历筛选条件 criteria')
  const title = String(params.jobTitle || '').replace(/\s+/g, '')
  if (title && !Object.hasOwn(jobs, title)) throw Error('指定岗位不在所选账号的岗位映射中')
  return { title, criteria, terms }
}
