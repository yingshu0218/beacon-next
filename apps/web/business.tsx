import { normalizeWorkDir } from '../../packages/core/workspace'
import { XhsStart } from './xhs-start'
import { Workflow } from './workflow'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowDown, ArrowUp, ChevronRight, Folder, History, Pencil, Plus, Trash2 } from 'lucide-react'
import {
  profileLabel,
  templates,
  type Account,
  type AccountSelection,
  type Project,
  type Kind,
  type Mode,
  type NodeSpec,
  type Task,
} from '../../packages/core/model'
import { api, localKey } from './api'
import { AccountPicker, accountSummary, formatCompanies, parseCompanies } from './accounts'
import {
  Empty,
  Field,
  go,
  Heading,
  isLeads,
  kinds,
  modeNames,
  platforms,
  ProjectSelect,
  Sheet,
  splitList,
  Submit,
  Tabs,
  unit,
  useApp,
  type Editor,
  dateTime,
  StatusTag,
} from './ui'

export function Projects() {
  const { s, projectId, edit, route } = useApp()
  const [query, setQuery] = useState('')
  const list = s.projects.filter((p) => (!projectId || p.id === projectId) && p.name.includes(query.trim()))
  const p = list.find((x) => x.id === route.id) || list[0]
  const tasks = s.tasks.filter((t) => t.projectId === p?.id)
  const orders = s.orders.filter((o) => o.project.id === p?.id)
  const tab = route.tab || 'overview'
  if (tab === 'prepare') return <XhsStart key={route.id} />
  const hasXhs = p && (p.accounts.some(a=>a.platform === '小红书') || p.xhsReplies?.length || tasks.some(t => t.kind === 'xhs_leads'))
  return (
    <>
      <Heading title="项目" sub="管理业务资料、平台账号和项目任务">
        <button className="btn" onClick={() => go('projects', hasXhs || route.id || projectId ? p?.id : 'new', 'prepare')}>
          小红书启动准备
        </button>
        <button className="primary" onClick={() => edit({ type: 'project' })}>
          <Plus />
          新建项目
        </button>
      </Heading>
      <div className="split">
        <section className="panel-list">
          <input
            type="search"
            aria-label="搜索项目"
            placeholder="搜索项目"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {list.map((x) => (
            <button key={x.id} aria-pressed={x.id === p?.id} onClick={() => go('projects', x.id)}>
              <Folder />
              <div>
                <b>{x.name}</b>
                <small>
                  {x.accounts.length} 个账号 · {s.tasks.filter((t) => t.projectId === x.id).length} 项任务
                </small>
              </div>
            </button>
          ))}
        </section>
        {!p ? (
          <Empty>{query ? '没有匹配的项目' : '创建项目后可绑定平台账号。'}</Empty>
        ) : (
          <section className="box pad stack">
            <div className="bar">
              <h2>{p.name}</h2>
              <button className="btn" onClick={() => edit({ type: 'project', id: p.id })}>
                <Pencil />
                编辑项目
              </button>
            </div>
            <p>{p.description || '暂无业务简介'}</p>
            <Tabs
              items={{ overview: '概览', accounts: '平台与账号', docs: '项目资料', orders: '执行历史' }}
              value={tab}
              change={(v) => go('projects', p.id, v)}
            />
            {tab === 'overview' && (
              <>
                <div className="bar">
                  <h3>项目任务</h3>
                  <button className="link" onClick={() => edit({ type: 'task', projectId: p.id })}>
                    <Plus />
                    从模板添加任务
                  </button>
                </div>
                {tasks.map((t) => (
                  <div className="list-line" key={t.id}>
                    <div>
                      <b>{t.name}</b>
                      <small>
                        {templates[t.kind].platform} · {accountSummary(p, t)} · {modeNames[t.mode]} · 每账号 {t.limit} {unit(t.kind)}
                      </small>
                    </div>
                    <div className="tools">
                      <button className="link" onClick={() => edit({ type: 'task', id: t.id })}>
                        编辑
                      </button>
                      <button className="btn" onClick={() => edit({ type: 'order', taskId: t.id })}>
                        新建执行单
                      </button>
                    </div>
                  </div>
                ))}
                {!tasks.length && <p>尚未添加任务</p>}
                <hr />
                <h3>目标用户</h3>
                <p>{p.audience || '未填写'}</p>
                <h3>关键词</h3>
                <p>{p.keywords.join('、') || '未填写'}</p>
                {!!p.xhsKeywords?.length && <><h3>小红书拓展词</h3><p>{p.xhsKeywords.join('、')}</p></>}
                {!!p.xhsReplies?.length && <><h3>小红书评论回复话术</h3>
                  {p.xhsReplies.map((line, i) => <p key={i}>{i + 1}. {line}</p>)}</>}
              </>
            )}
            {tab === 'accounts' && (
              <>
                {p.accounts.map((a) => (
                  <div key={JSON.stringify([a.platform, a.account])} className="list-line">
                    <div>
                      <b>
                        {a.platform} · {a.account.startsWith('lp_') ?
                          (s.devices.find(d => d.id === a.deviceId)?.liepinProfiles?.some(row =>
                            row.account === a.account && row.profile === a.profile && row.status === 'verified') ?
                            '本机已核验' : '绑定待核验') : a.account}
                      </b>
                      <small>Profile {profileLabel(s.devices.find((d) => d.id === a.deviceId), a.profile)}</small>
                      {a.companies && <small>{Object.keys(a.companies).length} 项独立岗位映射</small>}
                    </div>
                    {s.devices.find((x) => x.id === a.deviceId)?.name || '自动分配'}
                  </div>
                ))}
                <button className="btn" onClick={() => edit({ type: 'project', id: p.id })}>
                  配置平台账号
                </button>
              </>
            )}
            {tab === 'docs' && (
              <>
                {s.documents
                  .filter((d, i) => d.projectId === p.id && s.documents.findIndex((x) => x.id === d.id) === i)
                  .map((d) => (
                    <a className="list-line" key={d.id} href={'#knowledge/' + d.id + '/' + p.id}>
                      {d.title} · v{d.version}
                      <ChevronRight />
                    </a>
                  ))}
                <a href={'#knowledge//' + p.id}>
                  管理项目资料
                  <ChevronRight />
                </a>
              </>
            )}
            {tab === 'orders' &&
              (orders.length ? (
                orders.map((o) => (
                  <a className="list-line" key={o.id} href={'#orders/' + o.id}>
                    {o.task.name} · {o.account.account} · {dateTime(o.start)}
                    <StatusTag order={o} />
                  </a>
                ))
              ) : (
                <Empty>暂无执行记录</Empty>
              ))}
          </section>
        )}
      </div>
    </>
  )
}
type FormProps = { editor: Editor; close: () => void }
const accountDraft = (account: Account) => ({ ...account, key: localKey(), mapping: formatCompanies(account.companies) })
export function ProjectForm({ editor: e, close }: FormProps) {
  const { s, command, notify, scope } = useApp()
  const [base] = useState(() => s.projects.find((p) => p.id === e.id))
  const [accounts, set] = useState(() => {
    const rows = (base?.accounts || []).map(accountDraft)
    if (e.platform && e.profile && e.deviceId &&
        !rows.some((a) => a.platform === e.platform && a.profile === e.profile && a.deviceId === e.deviceId))
      rows.push(accountDraft({ deviceId: e.deviceId, profile: e.profile, platform: e.platform, account: '' }))
    return rows
  })
  const prepForm = useRef<HTMLFormElement>(null)
  useEffect(() => {
    const el = e.prepare === 'accounts' ? prepForm.current?.querySelector('button[data-add-account]') :
      e.prepare && prepForm.current?.elements.namedItem(e.prepare)
    if (el instanceof HTMLElement) {
      el.focus()
      el.scrollIntoView({ block: 'center' })
    }
  }, [e.prepare])
  const lastAccount = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const input = lastAccount.current
    if (input && !input.value && (base || !e.profile || accounts.length > 1)) {
      input.focus()
      input.scrollIntoView({ block: 'center' })
    }
  }, [accounts.length, base, e.profile])
  const update = (i: number, change: Partial<(typeof accounts)[number]>) =>
    set(accounts.map((a, j) => (j === i ? { ...a, ...change } : a)))
  async function save(ev: FormEvent<HTMLFormElement>) {
    ev.preventDefault()
    const data = new FormData(ev.currentTarget)
    const val = (k: string) => String(data.get(k) || '').trim()
    if (!val('name')) return notify('请填写项目名称')
    const bindings: Account[] = []
    const others = s.projects.filter((p) => p.id !== base?.id).flatMap((p) => p.accounts)
    for (const row of accounts) {
      const { platform, deviceId } = row
      const account = row.account.trim(), profile = row.profile.trim()
      if (!profile || !account) return notify('请填写平台账号和 Profile ID')
      const sameAccount = (x: Account) => x.platform === platform && x.account === account
      const sameProfile = (x: Account) => x.platform === platform && (x.deviceId || '') === (deviceId || '') && x.profile === profile
      if (bindings.some(sameAccount)) return notify(platform + '账号「' + account + '」重复绑定')
      if (others.some(sameAccount)) return notify('账号「' + account + '」已绑定其他项目')
      if (bindings.some(sameProfile) || (deviceId && others.some(sameProfile)))
        return notify('该设备的 Profile「' + profile + '」已绑定一个' + platform + '账号')
      try {
        const companies = platform === '诚猎通' ? parseCompanies(row.mapping) : undefined
        bindings.push({ platform, deviceId, profile, account, companies })
      } catch (err) {
        return notify(account + ' · ' + (err as Error).message)
      }
    }
    const project: Project = {
      id: base?.id || '',
      name: val('name'),
      description: val('description'),
      audience: val('audience'),
      keywords: splitList(val('keywords')),
      xhsKeywords: splitList(val('xhsKeywords')),
      xhsReplies: val('xhsReplies').split(/\r?\n/).map(x => x.trim()).filter(Boolean),
      accounts: bindings,
    }
    const next = await command({ op: 'project', project }, '项目已保存')
    if (next) {
      close()
      if (!base) scope('')
      go('projects', base?.id || next.projects[0].id, e.prepare ? 'prepare' : '')
    }
  }
  return (
    <Sheet title={base ? '编辑项目' : e.prepare ? '新建小红书项目' : '新建项目'} close={close}>
      <form ref={prepForm} onSubmit={save}>
        <div className="pad stack">
          {e.prepare && <p className="banner info">先保存项目名称，资料、搜索词、话术和账号可分次补齐。保存后返回启动检查。</p>}
          <Field label="项目名称">
            <input autoFocus={!base || !e.profile} required maxLength={120} name="name" defaultValue={base?.name} placeholder="如 鹭米音乐" />
          </Field>
          <Field label="业务简介">
            <textarea name="description" defaultValue={base?.description} placeholder={e.prepare ? '服务内容、服务地区、适用人群和常见问题' : '简述产品、服务和业务目标'} />
          </Field>
          <Field label="目标用户">
            <input name="audience" defaultValue={base?.audience} />
          </Field>
          <Field label="关键词">
            <input name="keywords" defaultValue={base?.keywords.join('、')} placeholder="多个关键词用逗号分隔" />
          </Field>
          <Field label="小红书拓展词" hint="实发任务可将 AI 拓展的搜索词保存到这里，多个词用逗号分隔。">
            <input name="xhsKeywords" defaultValue={base?.xhsKeywords?.join('、')} />
          </Field>
          <Field label="小红书评论回复话术" hint="每行一条。AI 只能选择编号，脚本按原文回复。">
            <textarea name="xhsReplies" rows={4} defaultValue={base?.xhsReplies?.join('\n')} placeholder="填写已批准的回复内容" />
          </Field>
          <hr />
          <div className="bar">
            <h3>平台与账号</h3>
            <button
              className="link"
              type="button"
              data-add-account
              onClick={() =>
                set([
                  ...accounts,
                  accountDraft({
                    platform: e.prepare ? '小红书' : accounts.at(-1)?.platform || platforms[0],
                    account: '',
                    profile: '',
                  }),
                ])
              }
            >
              <Plus />
              添加账号
            </button>
          </div>
          <small>同一平台可绑定多个账号。同一台设备上，每个 Profile 在同一平台只能绑定一个账号。诚猎通优先选择客户端已核验的绑定，小红书和抖音填写主页地址中的用户 ID。</small>
          {accounts.map((a, i) => (
            <div className="box pad stack" key={a.key}>
              <div className="bar">
                <select
                  aria-label="平台"
                  value={a.platform}
                  onChange={(e) => update(i, { platform: e.target.value as Account['platform'] })}
                >
                  {platforms.map((p) => (
                    <option key={p}>{p}</option>
                  ))}
                </select>
                <button type="button" className="link red" onClick={() => set(accounts.filter((_, j) => i !== j))}>
                  移除绑定
                </button>
              </div>
              {a.platform === '诚猎通' && (
                <Field label="客户端猎聘绑定" hint="在对应电脑的 Beacon 运行环境中管理猎聘账号。换号后请重新选择并核对岗位。">
                  <select value={a.account.startsWith('lp_') ? a.account : ''}
                    onChange={(event) => {
                      const key = event.target.value
                      const device = s.devices.find(d => d.liepinProfiles?.some(row => row.account === key))
                      const link = device?.liepinProfiles?.find(row => row.account === key)
                      if (link && device) update(i, { deviceId:device.id, profile:link.profile, account:key,
                        mapping:a.account !== key ? '' : a.mapping })
                      else update(i, { deviceId:'', profile:'', account:'', mapping:'' })
                    }}>
                    <option value="">选择已核验的绑定，或使用旧版手填方式</option>
                    {s.devices.flatMap(d => (d.liepinProfiles || []).map(row =>
                      <option key={row.account} value={row.account} disabled={row.status !== 'verified'}>
                        {d.name} · {profileLabel(d,row.profile)} · {row.status === 'verified' ? row.jobs + ' 岗' : '待核验'}
                      </option>))}
                  </select>
                  {a.account.startsWith('lp_') && !s.devices.some(d => d.id === a.deviceId && d.liepinProfiles?.some(
                    row => row.account === a.account && row.profile === a.profile && row.status === 'verified')) &&
                    <small role="alert">原绑定已失效，请在客户端核验后重新选择。</small>}
                </Field>
              )}
              {!(a.platform === '诚猎通' && a.account.startsWith('lp_')) && <>
              <Field label="账号标识">
                <input
                  ref={i === accounts.length - 1 ? lastAccount : undefined}
                  required
                  maxLength={120}
                  value={a.account}
                  onChange={(e) => update(i, { account: e.target.value })}
                />
              </Field>
              <div className="cols">
                <Field label="设备">
                  <select
                    value={a.deviceId || ''}
                    onChange={(e) =>
                      update(i, {
                        deviceId: e.target.value,
                        profile:
                          e.target.value &&
                          !s.devices.find((d) => d.id === e.target.value)?.profiles.includes(a.profile)
                            ? ''
                            : a.profile,
                      })
                    }
                  >
                    <option value="">不限定设备</option>
                    {s.devices.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Ego Profile ID">
                  <input
                    required
                    aria-label="Ego Profile ID"
                    maxLength={120}
                    list={'profiles' + i}
                    value={a.profile}
                    onChange={(e) => update(i, { profile: e.target.value })}
                  />
                  <datalist id={'profiles' + i}>
                    {[
                      ...new Set(
                        s.devices.filter((d) => !a.deviceId || d.id === a.deviceId).flatMap((d) => d.profiles),
                      ),
                    ].map((v) => (
                      <option key={v} value={v}>
                        {profileLabel(s.devices.find((d) => d.id === a.deviceId), v)}
                      </option>
                    ))}
                  </datalist>
                </Field>
              </div>
              </>}
              {a.platform === '诚猎通' && (
                <Field label="账号岗位与企业" hint="每行填写 岗位·城市=企业。填写后，此账号筛选简历时将整表替代任务的共用映射。留空沿用任务设置。">
                  <textarea
                    value={a.mapping}
                    onChange={(event) => update(i, { mapping: event.target.value })}
                    placeholder="产品经理·广州=示例科技"
                  />
                </Field>
              )}
            </div>
          ))}
        </div>
        <Submit cancel={close}>保存项目</Submit>
      </form>
    </Sheet>
  )
}

export function Tasks() {
  const { s, edit, route, projectId } = useApp()
  const [filter, setFilter] = useState('')
  const [versionList, setVersions] = useState<Task[] | null>(null)
  const [history, setHistory] = useState<Task | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!history) return
    let active = true
    setFailed(false)
    setVersions(null)
    api<Task[]>('tasks/' + history.id + '/versions')
      .then((v) => {
        if (active) setVersions(v)
      })
      .catch(() => {
        if (active) setFailed(true)
      })
    return () => {
      active = false
    }
  }, [history])
  const tasks = s.tasks.filter(
    (t) => (!projectId || t.projectId === projectId) && (!filter || templates[t.kind].platform === filter),
  )
  const workflow = tasks.find((t) => t.id === route.id)
  if (route.tab === 'flow' && workflow) return <Workflow key={workflow.id} task={workflow} />
  const isCatalog = route.tab === 'catalog'
  return (
    <>
      <Heading title="任务与模板" sub="按项目配置可重复执行的工作">
        <button className="primary" onClick={() => edit({ type: 'task' })}>
          <Plus />
          新建任务
        </button>
      </Heading>
      <Tabs
        items={{ tasks: '项目任务', catalog: '任务模板' }}
        value={isCatalog ? 'catalog' : 'tasks'}
        change={(v) => go('tasks', '', v)}
      />
      <div className="stack">
        <div className="tools">
          <select aria-label="平台" value={filter} onChange={(e) => setFilter(e.target.value)}>
            <option value="">全部平台</option>
            {platforms.map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
        </div>
        {isCatalog ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>平台</th>
                  <th>任务模板</th>
                  <th>核心步骤</th>
                  <th>执行范围</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {kinds
                  .filter((k) => !filter || templates[k].platform === filter)
                  .map((k) => (
                    <tr key={k}>
                      <td>{templates[k].platform}</td>
                      <td>
                        <b>{templates[k].name}</b>
                      </td>
                      <td>{templates[k].steps.join(' → ')}</td>
                      <td>{isLeads(k) ? '只读采集' : '提交需授权'}</td>
                      <td>
                        <button className="link" onClick={() => edit({ type: 'task', kind: k })}>
                          用此模板创建任务
                        </button>
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>任务 / 项目</th>
                  <th>平台 / 账号</th>
                  <th>执行方式</th>
                  <th>每账号目标</th>
                  <th>版本</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {tasks.map((t) => (
                  <tr key={t.id}>
                    <td>
                      <b>{t.name}</b>
                      <small>{s.projects.find((p) => p.id === t.projectId)?.name}</small>
                      {t.workDir && <small className="work-path">任务子目录　{t.workDir}</small>}
                    </td>
                    <td>
                      {templates[t.kind].platform}
                      <small>{accountSummary(s.projects.find((p) => p.id === t.projectId), t)}</small>
                    </td>
                    <td>{modeNames[t.mode]}</td>
                    <td>
                      {t.limit} {unit(t.kind)}
                    </td>
                    <td>
                      <button className="link" onClick={() => setHistory(t)}>
                        <History /> v{t.version}
                      </button>
                    </td>
                    <td>
                      <div className="tools">
                        <button className="link" onClick={() => edit({ type: 'task', id: t.id })}>
                          编辑任务
                        </button>
                        <a href={'#tasks/' + t.id + '/flow'}>流程编排</a>
                        <button className="link" onClick={() => edit({ type: 'plan', taskId: t.id })}>
                          计划
                        </button>
                        <button className="btn" onClick={() => edit({ type: 'order', taskId: t.id })}>
                          新建执行单
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!tasks.length && <Empty action={<a href="#tasks//catalog">选择任务模板</a>}>还没有匹配的项目任务</Empty>}
          </div>
        )}
      </div>
      {history && (
        <Sheet title={history.name + ' · 历史版本'} close={() => setHistory(null)}>
          <div className="pad stack">
            {failed
              ? '无法获取版本记录'
              : versionList
                ? versionList.map((t) => (
                    <details key={t.version} className="advanced">
                      <summary>
                        v{t.version}　{t.name}
                      </summary>
                      <pre>{JSON.stringify(t, null, 2)}</pre>
                    </details>
                  ))
                : '读取中…'}
          </div>
        </Sheet>
      )}
    </>
  )
}
const nodeNames = { run: '运行业务流程', wait: '等待', repeat: '循环', if: '条件分支' }
function Nodes({ list, set, depth = 1 }: { list: NodeSpec[]; set: (v: NodeSpec[]) => void; depth?: number }) {
  function add(type: NodeSpec['type']) {
    const node: NodeSpec = { type, label: nodeNames[type] }
    if (type === 'wait') {
      node.min = 3
      node.max = 5
    }
    if (type === 'repeat') node.count = 2
    if (type === 'if') node.condition = 'results'
    if (type === 'repeat' || type === 'if') node.children = [{ type: 'wait', label: '等待', min: 3, max: 5 }]
    set([...list, node])
  }
  const move = (i: number, j: number) => {
    if (!Number.isInteger(i) || i < 0 || i >= list.length || j < 0 || j >= list.length) return
    const next = [...list]
    next.splice(j, 0, ...next.splice(i, 1))
    set(next)
  }
  return (
    <div className="nodes">
      {list.map((n, i) => {
        const patch = (v: Partial<NodeSpec>) => set(list.map((m, j) => (i === j ? { ...m, ...v } : m)))
        return (
          <div
            key={i}
            className="node"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.stopPropagation()
              const id = e.dataTransfer.getData('text/plain')
              if (id.startsWith('node-' + depth + '-')) move(Number(id.split('-')[2]), i)
            }}
          >
            <div className="bar">
              <b draggable onDragStart={(e) => e.dataTransfer.setData('text/plain', 'node-' + depth + '-' + i)}>
                {i + 1}　{nodeNames[n.type]}
              </b>
              <div className="row">
                <button type="button" className="icon" aria-label="上移" disabled={!i} onClick={() => move(i, i - 1)}>
                  <ArrowUp />
                </button>
                <button
                  type="button"
                  className="icon"
                  aria-label="下移"
                  disabled={i === list.length - 1}
                  onClick={() => move(i, i + 1)}
                >
                  <ArrowDown />
                </button>
                <button
                  type="button"
                  className="icon"
                  aria-label="删除节点"
                  onClick={() => set(list.filter((_, j) => i !== j))}
                >
                  <Trash2 />
                </button>
              </div>
            </div>
            <input aria-label="节点名称" value={n.label} required onChange={(e) => patch({ label: e.target.value })} />
            {n.type === 'wait' && (
              <div className="cols">
                {(['min', 'max'] as const).map((k) => (
                  <Field key={k} label={k === 'min' ? '最少秒数' : '最多秒数'}>
                    <input
                      type="number"
                      required
                      min={k === 'min' ? 0 : n.min}
                      max={86400}
                      value={n[k] ?? 0}
                      onChange={(e) => patch({ [k]: Number(e.target.value) })}
                    />
                  </Field>
                ))}
              </div>
            )}
            {n.type === 'repeat' && (
              <Field label="次数">
                <input
                  type="number"
                  required
                  min={1}
                  max={50}
                  value={n.count || ''}
                  onChange={(e) => patch({ count: Number(e.target.value) })}
                />
              </Field>
            )}
            {n.type === 'if' && (
              <select
                aria-label="分支条件"
                value={n.condition}
                onChange={(e) => patch({ condition: e.target.value as NodeSpec['condition'] })}
              >
                <option value="results">有结果时执行</option>
                <option value="empty">结果为空时执行</option>
              </select>
            )}
            {n.children && <Nodes list={n.children} set={(children) => patch({ children })} depth={depth + 1} />}
          </div>
        )
      })}
      <div className="tools">
        {(Object.keys(nodeNames) as NodeSpec['type'][])
          .filter((t) => depth < 3 || t === 'run' || t === 'wait')
          .map((t) => (
            <button key={t} type="button" disabled={list.length >= 25} className="link" onClick={() => add(t)}>
              <Plus />
              {nodeNames[t]}
            </button>
          ))}
      </div>
    </div>
  )
}
const paramNames: Record<string, string> = {
  keyword: '搜索关键词',
  intent: '意向词（逗号分隔）',
  target: '获准联系的用户 ID',
  jobTitle: '指定岗位',
  message: '私信内容',
  reply: '回复话术',
  criteria: '筛选要求',
}
const paramsFor = (k: Kind) =>
  k === 'xhs_leads' ? ['keyword'] : isLeads(k)
    ? ['keyword', 'intent']
    : k === 'post'
      ? []
      : k === 'chat'
        ? ['reply']
        : k === 'screen'
          ? ['jobTitle', 'criteria']
          : ['keyword', 'target', 'message']
const jobFields = {
  id: '岗位 ID',
  company: '公司',
  title: '职位名称',
  province: '省份',
  city: '城市',
  cityLabel: '城市选项名称',
  salaryMin: '薪资下限',
  salaryMax: '薪资上限',
  salaryMonths: '发薪月数',
  yearsMin: '经验下限（年）',
  yearsMax: '经验上限（年）',
  edu: '学历',
  desc: '岗位描述',
}
function JobFields({ params }: { params: Record<string, unknown> }) {
  const job = (params.job || {}) as Record<string, unknown>
  return (
    <>
      <h3>岗位资料</h3>
      <small>岗位 ID 请使用固定的英文、数字、短横线或下划线。薪资单位和城市选项按平台填写。</small>
      <div className="cols">
        {Object.entries(jobFields)
          .filter(([key]) => key !== 'desc')
          .map(([key, label]) => (
            <Field key={key} label={label}>
              <input
                name={'job.' + key}
                required
                pattern={key === 'id' ? '[a-zA-Z0-9_\\-]{1,80}' : undefined}
                defaultValue={String(job[key] ?? '')}
              />
            </Field>
          ))}
      </div>
      <Field label="岗位描述">
        <textarea name="job.desc" required defaultValue={String(job.desc ?? '')} />
      </Field>
    </>
  )
}
export function TaskForm({ editor: e, close }: FormProps) {
  const { s, command, edit, notify, projectId: scope } = useApp()
  const [initial] = useState(() => s.tasks.find((t) => t.id === e.id))
  const [projectId, project] = useState(initial?.projectId || e.projectId || scope || s.projects[0]?.id || '')
  const [kind, setKind] = useState<Kind>(initial?.kind || e.kind || 'xhs_leads')
  const [name, rename] = useState(initial?.name || templates[kind].name)
  const [mode, setMode] = useState<Mode>(kind === 'xhs_leads' && initial?.mode === 'script' ? 'hybrid' : initial?.mode || 'hybrid')
  const [nodes, setNodes] = useState<NodeSpec[]>(initial?.nodes || [{ type: 'run', label: nodeNames.run }])
  const t = templates[kind]
  const accountsFor = (id: string, k: Kind) =>
    s.projects.find((p) => p.id === id)?.accounts.filter((a) => a.platform === templates[k].platform) || []
  const defaultIds = (id: string, k: Kind) => {
    const matches = accountsFor(id, k)
    return matches.length === 1 ? [matches[0].account] : []
  }
  const [selection, choose] = useState<AccountSelection>(() => initial?.accountIds || defaultIds(projectId, kind))
  const options = accountsFor(projectId, kind)
  const ids = selection === 'all' ? options.map((a) => a.account) : selection
  const selected = options.filter((a) => ids.includes(a.account))
  const needsCommon = !selected.length || selected.some((a) => !Object.keys(a.companies || {}).length)
  const fields = paramsFor(kind)
  const [error, setError] = useState('')
  const extra = Object.fromEntries(
    Object.entries(initial?.params || {}).filter(
      ([k]) => kind !== 'xhs_leads' && !fields.includes(k) && !(kind === 'screen' && k === 'companies') && !(kind === 'post' && k === 'job'),
    ),
  )
  async function save(ev: FormEvent<HTMLFormElement>) {
    ev.preventDefault()
    if (ids.length !== selected.length) return notify('账号范围已变化，请重新选择任务账号')
    if (options.length && !selected.length) return notify('请选择一个或多个任务账号')
    const fd = new FormData(ev.currentTarget)
    const val = (k: string) => String(fd.get(k) || '').trim()
    let params: Record<string, unknown>
    try {
      params = JSON.parse(val('params') || '{}')
      if (!params || typeof params !== 'object' || Array.isArray(params)) throw Error()
    } catch {
      return setError('高级参数需要填写有效的 JSON 对象。')
    }
    for (const k of fields) if (val(k)) params[k] = k === 'intent' ? splitList(val(k)) : val(k)
    if (kind === 'xhs_leads') {
      params.perNoteLimit = Number(val('perNoteLimit'))
      params.expandKeywords = fd.has('expandKeywords')
    }
    if (kind === 'post') {
      const base = (initial?.params.job || {}) as Record<string, unknown>
      params.job = { ...base, ...Object.fromEntries(Object.keys(jobFields).map((k) => [k, val('job.' + k)])) }
    }
    if (kind === 'screen') {
      if (!val('criteria')) return notify('请填写筛选要求')
      try {
        const common = parseCompanies(val('companies'))
        if (!common && needsCommon) return notify('请为未配置独立映射的账号填写共用岗位映射')
        if (common) params.companies = common
        else delete params.companies
        const title = val('jobTitle').replace(/\s+/g, '')
        const missing = title && selected.find((a) => {
          const mapping = a.companies && Object.keys(a.companies).length ? a.companies : common
          return !Object.hasOwn(mapping || {}, title)
        })
        if (missing) return notify('账号「' + missing.account + '」的映射中没有指定岗位「' + title + '」')
      } catch (err) {
        return notify((err as Error).message)
      }
    }
    if (!JSON.stringify(nodes).includes('"type":"run"')) return setError('流程至少需要一个运行业务节点')
    let workDir = ''
    try {
      workDir = normalizeWorkDir(val('workDir'))
    } catch (err) {
      return setError((err as Error).message)
    }
    const task: Task = {
      workDir,
      accountIds: options.length ? selection : undefined,
      id: initial?.id || '',
      projectId,
      name,
      kind,
      nodes,
      params,
      mode: val('mode') as Mode,
      bot: val('bot') || 'default',
      limit: Number(val('limit')),
      version: initial?.version || 0,
    }
    if (await command({ op: 'task', task }, '任务已保存')) {
      close()
      if (e.prepare && task.kind === 'xhs_leads') go('projects', task.projectId, 'prepare')
      else go('tasks')
    }
  }
  return (
    <Sheet title={initial ? '编辑任务与流程' : '新建任务'} close={close}>
      {!s.projects.length ? (
        <Empty
          action={
            <button className="primary" onClick={() => edit({ type: 'project' })}>
              新建项目
            </button>
          }
        >
          添加任务前请先建立项目。
        </Empty>
      ) : (
        <form onSubmit={save}>
          <div className="pad stack">
            <Field label="所属项目">
              <ProjectSelect value={projectId} set={(id) => { project(id); choose(defaultIds(id, kind)) }} required />
            </Field>
            <Field label="任务模板">
              <select
                value={kind}
                disabled={!!initial}
                onChange={(e) => {
                  const k = e.target.value as Kind
                  setKind(k)
                  choose(defaultIds(projectId, k))
                  if (k === 'xhs_leads' && mode === 'script') setMode('hybrid')
                  rename(templates[k].name)
                }}
              >
                {kinds.map((k) => (
                  <option key={k} value={k}>
                    {templates[k].name}
                  </option>
                ))}
              </select>
            </Field>
            <small>{t.steps.join(' → ')}</small>
            <Field label="任务名称">
              <input value={name} required maxLength={120} onChange={(e) => rename(e.target.value)} />
            </Field>
            {options.length ? (
              <AccountPicker
                options={options}
                ids={ids}
                change={choose}
                dynamic={{ value: selection === 'all', change: (all) => choose(all ? 'all' : ids) }}
                screen={kind === 'screen'}
              />
            ) : (
              <div className="banner warn">
                尚未绑定{t.platform}账号。下发前请先
                <button type="button" className="link" onClick={() => edit({ type: 'project', id: projectId })}>配置账号</button>。
              </div>
            )}
            <Field
              label="任务子目录（可选）"
              hint="每台电脑在 Beacon 客户端设置运行根目录。这里只填相对子目录，留空按任务 ID 自动创建。"
            >
              <input
                name="workDir"
                aria-label="任务子目录"
                defaultValue={initial?.workDir || ''}
                maxLength={100}
                placeholder="例如 运营/小红书"
                spellCheck={false}
              />
            </Field>
            <div className="cols">
              <Field label="执行方式">
                <select name="mode" value={mode} onChange={(event) => setMode(event.target.value as Mode)}>
                  {Object.entries(modeNames).filter(([k]) => kind !== 'xhs_leads' || k !== 'script').map(([k, name]) => (
                    <option key={k} value={k}>
                      {name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label={kind === 'xhs_leads' ? '每账号目标留言量（条）' : '每账号目标量（' + unit(kind) + '）'}>
                <input
                  key={kind}
                  name="limit"
                  type="number"
                  required
                  min={1}
                  max={500}
                  defaultValue={initial?.limit || (kind === 'post' ? 1 : kind === 'xhs_leads' ? 100 : 10)}
                />
              </Field>
            </div>
            {kind === 'xhs_leads' && (
              <>
                <Field label="每篇笔记留言上限（条）">
                  <input required type="number" min={1} max={500} name="perNoteLimit"
                    defaultValue={Number(initial?.params.perNoteLimit ?? 50)} />
                </Field>
                <label className="check">
                  <input type="checkbox" name="expandKeywords" defaultChecked={initial?.params.expandKeywords !== false} />
                  允许 AI 拓展项目关键词
                </label>
                <div className="banner info">
                  项目已配置 {s.projects.find(p => p.id === projectId)?.xhsReplies?.length || 0} 条回复话术。
                  仅回复已有评论，每篇对同一用户最多回复一次。按确认发送数计量。
                </div>
              </>
            )}
            {mode === 'folder' && (
              <div className="banner">
                任务开始后，在执行电脑的 Beacon 队列点「复制任务指令」，交给能读写该目录的 Agent。
                每步最多等 5 分钟。请求文件可能含业务资料，处理后自动清理。
              </div>
            )}
            {mode === 'workbuddy' && (
              <div className="banner info">
                WorkBuddy 判断业务内容，Beacon 调用 Ego 并核对回执。
                <a href="#downloads" target="_blank" rel="noreferrer">查看接入步骤</a>
              </div>
            )}
            {(mode === 'hybrid' || mode === 'hermes') && (
              <Field label="Hermes 实例">
                <input name="bot" list="bots" pattern="[A-Za-z0-9_\-]{1,80}" defaultValue={initial?.bot || 'default'} />
                <datalist id="bots">
                  {[...new Set(s.devices.flatMap((d) => d.bots))].map((b) => (
                    <option key={b}>{b}</option>
                  ))}
                </datalist>
              </Field>
            )}
            {fields.map((k) => (
              <Field key={kind + k} label={paramNames[k]}>
                <input
                  name={k}
                  required={k === 'criteria'}
                  defaultValue={String(initial?.params[k] || '')}
                  placeholder={k === 'keyword' ? '留空时使用项目关键词' : ''}
                />
              </Field>
            ))}
            {kind === 'post' && <JobFields params={initial?.params || {}} />}
            {kind === 'screen' && (
              <Field label="共用岗位与企业" hint={needsCommon ? '未设置独立映射的账号需要此表。每行填写 岗位·城市=企业。' : '所选账号都有独立映射，可留空。账号映射整表优先。'}>
                <textarea
                  name="companies"
                  required={needsCommon}
                  placeholder="产品经理·广州=示例科技"
                  defaultValue={formatCompanies(initial?.params.companies)}
                />
              </Field>
            )}
            <details className="advanced" hidden={kind === 'xhs_leads'}>
              <summary>高级参数（JSON）</summary>
              <small>仅填写表单未包含的附加参数。请勿写入密码或密钥。</small>
              <textarea aria-label="高级参数" name="params" defaultValue={JSON.stringify(extra, null, 2)} />
            </details>
            <hr />
            <h3>流程编排</h3>
            <small>从上到下执行，拖动名称或用箭头排序。条件和循环支持嵌套，最多三层。</small>
            <Nodes list={nodes} set={setNodes} />
            {error && (
              <p role="alert" className="red">
                {error}
              </p>
            )}
          </div>
          <Submit cancel={close}>保存任务</Submit>
        </form>
      )}
    </Sheet>
  )
}
