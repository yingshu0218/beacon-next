import { taskAccounts } from '../../packages/core/accounts'
import { profileLabel, type Account, type AccountSelection, type Project, type Task } from '../../packages/core/model'
import { useApp } from './ui'

export function formatCompanies(value: unknown) {
  return Object.entries(value || {})
    .map(([job, company]) => job + '=' + company)
    .join('\n')
}

export function parseCompanies(text: string) {
  const jobs = new Map<string, string>()
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue
    const pair = line.split('=')
    if (pair.length !== 2) throw Error('岗位映射请每行填写一组「岗位·城市=企业」。')
    const job = pair[0].replace(/\s+/g, '')
    const company = pair[1].trim()
    if (!job || !company) throw Error('请补全岗位和企业，或删除该行。')
    if (jobs.has(job) && jobs.get(job) !== company) throw Error('「' + job + '」对应多家企业，请仅保留一家。')
    jobs.set(job, company)
  }
  return jobs.size ? Object.fromEntries(jobs) : undefined
}

export function allowedAccounts(project?: Project, task?: Task) {
  if (!project || !task) return { options: [], problem: '' }
  try {
    return { options: taskAccounts(project, task), problem: '' }
  } catch {
    return { options: [], problem: '任务指定的账号已移除或更名，请编辑任务重新选择。' }
  }
}

// Freeze the visible account set when opening a run or plan. A later poll must never expand it.
export function initialAccounts(project?: Project, task?: Task, selection?: AccountSelection): string[] {
  const { options } = allowedAccounts(project, task)
  if (Array.isArray(selection)) return selection
  if (!selection && !task?.accountIds && options.length !== 1) return []
  return options.map((a) => a.account)
}

export function accountSummary(project: Project | undefined, task: Task, selection = task.accountIds) {
  const { options, problem } = allowedAccounts(project, task)
  if (problem) return '账号绑定已变更'
  if (Array.isArray(selection)) {
    return selection.some((id) => !options.some((a) => a.account === id))
      ? '账号范围已变更，请重新选择'
      : selection.join('、')
  }
  if (!options.length) return '未绑定账号'
  if (selection === 'all') return '全部 ' + options.length + ' 个账号'
  return options.length === 1 ? options[0].account : '待选择账号'
}

export function AccountPicker({
  options,
  ids,
  change,
  dynamic,
  screen,
  deviceId,
}: {
  options: Account[]
  ids: string[]
  change: (ids: string[]) => void
  dynamic?: { value: boolean; change: (value: boolean) => void }
  screen: boolean
  deviceId?: string
}) {
  const { s } = useApp()
  const selected = options.filter((a) => ids.includes(a.account)).map((a) => a.account)
  const missing = ids.filter((id) => !selected.includes(id))
  return (
    <fieldset className="account-picker">
      <legend>
        {options[0].platform} · {dynamic ? '任务账号' : '执行账号'} · 已选 {selected.length} / {options.length}
      </legend>
      <div className="bar">
        {dynamic && (
          <label className="check">
            <input type="checkbox" checked={dynamic.value} onChange={(e) => dynamic.change(e.target.checked)} />
            跟随全部账号，含以后新增
          </label>
        )}
        {!dynamic?.value && (
          <div className="tools">
            <button type="button" className="link" onClick={() => change(options.map((a) => a.account))}>
              全选当前账号
            </button>
            <button type="button" className="link" onClick={() => change([])}>
              清空
            </button>
          </div>
        )}
      </div>
      {!!missing.length && (
        <p className="warn" role="alert">
          「{missing.join('、')}」已不在可选范围，请重新选择。
        </p>
      )}
      {!ids.length && <small>请选择一个或多个账号。</small>}
      <div className="account-options">
        {options.map((a) => {
          const id = a.deviceId || deviceId
          const d = s.devices.find((x) => x.id === id)
          const checked = selected.includes(a.account)
          const jobs = Object.keys(a.companies || {}).length
          return (
            <label key={JSON.stringify([a.platform, a.account])}>
              <input
                type="checkbox"
                checked={checked}
                disabled={dynamic?.value}
                onChange={() =>
                  change(checked ? selected.filter((name) => name !== a.account) : [...selected, a.account])
                }
              />
              <span>
                <b>{a.platform === '诚猎通' && a.account.startsWith('lp_')
                  ? (d?.liepinProfiles?.some(link => link.account === a.account && link.status === 'verified') ? '本机已核验' : '需在客户端核验')
                  : a.account}</b>
                <small>
                  {d?.name || (id ? '设备已移除' : '自动分配')} · Profile {profileLabel(d, a.profile)}
                </small>
              </span>
              {screen && <small>{jobs ? '独立映射 ' + jobs + ' 项' : '共用映射'}</small>}
            </label>
          )
        })}
      </div>
    </fieldset>
  )
}
