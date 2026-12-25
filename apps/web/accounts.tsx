import { taskAccounts } from '../../packages/core/accounts'
import { dyProfileId, xhsProfileId } from '../../packages/core/acquisition'
import { online, profileLabel, type Account, type AccountSelection, type Device, type Project, type Task } from '../../packages/core/model'
import { accountLabel, bindingFor, bindingKey, bindingLabels, isLocal, localAccount, type Binding } from './bindings'
import { dateTime, Field, useApp } from './ui'

export const verificationPath = 'Windows Beacon → 运行环境 → 管理猎聘账号与 Profile'

export function CommentBindingFields({ row, others, change }: {
  row: Account
  others: Account[]
  change: (fields: Partial<Account>) => void
}) {
  const { s } = useApp()
  const dy = row.platform === '抖音'
  const id = (dy ? dyProfileId : xhsProfileId)(row.account)
  const key = (deviceId: string, profile: string) => JSON.stringify([deviceId, profile])
  const value = row.profile ? key(row.deviceId || '', row.profile) : ''
  const choices = s.devices.flatMap(d => d.profiles.map(profile => ({
    value: key(d.id, profile),
    device: d,
    profile,
    taken: others.some(a => a.platform === row.platform && a.deviceId === d.id && a.profile === profile),
  })))
  const selected = choices.find(option => option.value === value)
  const invalid = row.account.trim() && !id
  return (
    <>
      <Field label="执行电脑与 Ego Profile">
        <select
          data-comment-profile
          required
          value={value}
          onChange={event => {
            const option = choices.find(c => c.value === event.target.value)
            if (option && !option.taken) change({ deviceId: option.device.id, profile: option.profile })
          }}
        >
          <option value="" disabled>{choices.length ? '选择登录了本账号的浏览器环境' : '暂无环境，请在客户端重新检测'}</option>
          {value && !selected && (
            <option value={value} disabled>{row.profile} · {row.deviceId ? '原环境已失效' : '原绑定未限定设备'}</option>
          )}
          {choices.map(({ device, profile, value, taken }) => (
            <option key={value} value={value} disabled={taken}>
              {device.name} · {profileLabel(device, profile)}
              {taken ? ' · 已占用' : !online(device, s.now) ? ' · 离线' : device.paused ? ' · 已暂停' : ''}
            </option>
          ))}
        </select>
      </Field>
      <Field label={row.platform + '个人主页链接或用户 ID'}>
        <input
          placeholder={dy ? 'https://www.douyin.com/user/…' : 'https://www.xiaohongshu.com/user/profile/…'}
          required
          autoComplete="off"
          spellCheck={false}
          aria-invalid={!!invalid}
          value={row.account}
          onChange={event => change({ account: event.target.value })}
        />
      </Field>
      <small aria-live="polite" className={invalid ? 'warn' : id ? 'good' : ''}>
        {invalid ? '请粘贴网页版个人主页链接或路径中的用户 ID。昵称、作品链接和分享短链无法用于绑定。'
          : id ? '将保存用户 ID　' + id
          : dy ? '填写个人主页链接中 /user/ 后的用户 ID（sec_uid）。不可填抖音号或 /user/self。'
          : '在所选环境打开小红书网页版，点击「我」，复制浏览器地址栏中的链接。'}
      </small>
    </>
  )
}

function checkedInfo({ link }: Binding) {
  return link ? '上次核验 ' + dateTime(link.checkedAt) + ' · ' + link.jobs + ' 岗' : ''
}

export function BindingStatus({ binding }: { binding: Binding }) {
  return (
    <small className="binding-status">
      <span className={binding.status === 'verified' ? 'check-pass' : 'warn'}>
        {bindingLabels[binding.status]}
      </span>
      {checkedInfo(binding)}
    </small>
  )
}

export function ClientBindingSelect({ row, manual, others, change }: {
  row: Account
  manual: boolean
  others: Account[]
  change: (account: Account, manual: boolean) => void
}) {
  const { s } = useApp()
  const choices = s.devices.flatMap(d => (d.liepinProfiles || []).map(link => {
    const account = localAccount(d, link)
    const binding = bindingFor(s.devices, account)!
    const taken = others.some(a => a.platform === '诚猎通' && (a.account === link.account ||
      (a.deviceId === d.id && a.profile === link.profile)))
    return { key: bindingKey(account), account, binding, taken }
  }))
  const key = manual ? 'manual' : isLocal(row) ? bindingKey(row) : ''
  const current = bindingFor(s.devices, row)
  const stale = current && current.status !== 'verified'
  return (
    <div className="binding-select">
      <Field label="客户端猎聘绑定">
        <select
          aria-label="客户端猎聘绑定"
          required
          value={key}
          onChange={e => {
            const choice = choices.find(item => item.key === e.target.value)
            if (choice && (choice.taken || choice.binding.status !== 'verified')) return
            change(choice?.account || { platform: '诚猎通', account: '', deviceId: '', profile: '' }, e.target.value === 'manual')
          }}
        >
          <option value="" disabled>选择已核验的设备与 Profile</option>
          {isLocal(row) && !manual && !choices.some(item => item.key === key) &&
            <option value={key} disabled>{accountLabel(s.devices, row)} · 原绑定已失效</option>}
          {choices.map(({ key: value, account, binding, taken }) => (
            <option key={value} value={value} disabled={taken || binding.status !== 'verified'}>
              {accountLabel(s.devices, account)}
              {key !== value && ' · ' + (taken ? '已绑定项目' : bindingLabels[binding.status] + ' · ' + checkedInfo(binding))}
            </option>
          ))}
          <option value="manual">旧版手填方式</option>
        </select>
      </Field>
      {current && <BindingStatus binding={current} />}
      {stale && <small role="alert" className="warn">请在原客户端核对身份，重新选择绑定。旧单不会改派。</small>}
      {!key && <small>仅可选择已核验且未被占用的绑定。</small>}
    </div>
  )
}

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

export function accountSummary(devices: Device[], project: Project | undefined, task: Task, selection = task.accountIds) {
  if (task.kind === 'tender_research') return task.mode === 'external' ? '按标包收录 · 保留重复回报' : '按项目去重 · 无需账号'
  const { options, problem } = allowedAccounts(project, task)
  if (problem) return '账号绑定已变更'
  if (Array.isArray(selection)) {
    const chosen = options.filter(a => selection.includes(a.account))
    if (chosen.length !== selection.length) return '账号范围已变更，请重新选择'
    return chosen.map(a => {
      const binding = bindingFor(devices, a)
      return accountLabel(devices, a) + (binding && binding.status !== 'verified' ? '（' + bindingLabels[binding.status] + '）' : '')
    }).join('、')
  }
  if (!options.length) return '未绑定账号'
  if (selection === 'all') return '全部 ' + options.length + ' 个账号'
  return options.length === 1 ? accountLabel(devices, options[0]) : '待选择账号'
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
  const rows = options.map(a => ({ a, binding: bindingFor(s.devices, a, deviceId) }))
  const available = rows.filter(({ binding }) => !binding || binding.status === 'verified')
  const blocked = available.length !== rows.length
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
            <button type="button" className="link" disabled={!available.length} onClick={() => change(available.map(({ a }) => a.account))}>
              {blocked ? '全选可用账号' : '全选当前账号'}
            </button>
            <button type="button" className="link" onClick={() => change([])}>
              清空
            </button>
          </div>
        )}
      </div>
      {!!missing.length && (
        <p className="warn" role="alert">
          有 {missing.length} 个账号已不在可选范围，请重新选择。
        </p>
      )}
      {!ids.length && <small>请选择一个或多个账号。</small>}
      <div className="account-options">
        {rows.map(({ a, binding }) => {
          const id = a.deviceId || deviceId
          const d = s.devices.find((x) => x.id === id)
          const checked = selected.includes(a.account)
          const jobs = Object.keys(a.companies || {}).length
          return (
            <label key={JSON.stringify([a.platform, a.account])}>
              <input
                type="checkbox"
                checked={checked}
                disabled={dynamic?.value || (!checked && !!binding && binding.status !== 'verified')}
                onChange={() =>
                  change(checked ? selected.filter((name) => name !== a.account) : [...selected, a.account])
                }
              />
              <span>
                <b>{accountLabel(s.devices, a)}</b>
                {!isLocal(a) && <small>
                  {d?.name || (id ? '设备已移除' : '自动分配')} · Profile {profileLabel(d, a.profile)}
                </small>}
                {binding && <BindingStatus binding={binding} />}
              </span>
              {screen && <small>{jobs ? '独立映射 ' + jobs + ' 项' : '共用映射'}</small>}
            </label>
          )
        })}
      </div>
      {blocked && <small className="warn">待核验的账号无法执行。请取消勾选或在客户端重新核验。</small>}
      {rows.some(row => row.binding) && <small>上次核验结果仅供参考，执行时会再次核对身份。</small>}
    </fieldset>
  )
}
