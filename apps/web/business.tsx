import { ProjectGoalCards } from './attainment'
import { metricRows, summarizeMetrics } from './goal-data'
import { needsReview, openOrderIds, unsettled } from '../../packages/core/history'
import { DailyFields, DailySettings, dailySelection } from './daily-settings'
import { TaskOrganization } from './task-organization'
import { isMutual } from '../../packages/core/mutual'
import { normalizeWorkDir } from '../../packages/core/workspace'
import { dyProfileId, xhsProfileId } from '../../packages/core/acquisition'
import { AcquisitionStart } from './acquisition-start'
import { GuideLinks, OperationGuide, type GuideAction } from './operation-guide'
import dyGuide from '../../docs/operations/douyin-comments.md?raw'
import { TenderWorkspace } from './tenders'
import { TenderTaskForm, tenderSummary } from './tender-task'
import { usePolicyPreview } from './policy-preview'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ChevronRight, Folder, History, Pencil, Plus } from 'lucide-react'
import {
  profileLabel,
  dshOptions,
  defaultTaskLimit,
  isCommentOutreach,
  isCommentTask,
  isDyCommentTask,
  isUnfollow,
  dyPerWorkDefault, dyDmPerWorkDefault, dyChannels, dyChannelNames, dySummary, type DyChannels,
  projectPurposes,
  templates,
  type Account,
  type AccountSelection,
  type Project,
  type Kind,
  type Mode,
  type Task,
} from '../../packages/core/model'
import { api, localKey } from './api'
import { AccountPicker, accountSummary, BindingStatus, ClientBindingSelect, formatCompanies, parseCompanies, verificationPath, CommentBindingFields } from './accounts'
import { accountLabel, bindingBlocked, bindingFor, bindingKey, isLocal } from './bindings'
import {
  Confirm,
  day,
  Empty,
  Field,
  go,
  Heading,
  isLeads,
  kinds,
  modeNames,
  executorLabel,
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

declare const BEACON_DY_ACTIONS: GuideAction[]
const guide = { source: dyGuide, actions: BEACON_DY_ACTIONS }

export function Projects() {
  const { s, projectId, edit, route, scope } = useApp()
  const [query, setQuery] = useState('')
  const list = s.projects.filter((p) => (!projectId || p.id === projectId) && p.name.includes(query.trim()))
  const p = list.find((x) => x.id === route.id) || list[0]
  const tasks = s.tasks.filter((t) => !t.archived && t.projectId === p?.id)
  const todayRows = metricRows(s,day(s.now))
  const orders = s.orders.filter((o) => o.project.id === p?.id)
  const tab = route.tab || 'overview'
  const counts = new Map<string, number>()
  for (const row of s.tenders || []) counts.set(row.projectId, (counts.get(row.projectId) || 0) + 1)
  if (tab === 'guide-dy') return <OperationGuide {...guide} projectId={route.id} />
  if (tab === 'prepare' || tab === 'prepare-dy' || tab === 'prepare-dy-dm' || tab === 'prepare-dm')
    return <AcquisitionStart key={route.id + '/' + tab} />
  return (
    <>
      <Heading title="项目" sub="管理业务资料、平台账号和项目任务">
        <button className="btn" onClick={() => { scope(''); go('projects', 'new', 'prepare') }}>
          AI 引导创建获客项目
        </button>
        <button className="primary" onClick={() => { setQuery(''); edit({ type: 'project' }) }}>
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
          {list.map((x) => {
            const xs = summarizeMetrics(todayRows.filter(row=>row.projectId===x.id))
            const tier = xs.metCount === xs.totalMetrics && xs.totalMetrics > 0 ? 'done' : xs.blockedCount ? 'waiting' : 'running'
            return (
              <button key={x.id} aria-pressed={x.id === p?.id} onClick={() => go('projects', x.id)}>
                <Folder />
                <div>
                  <b>
                    {x.name}
                    {xs.sumTarget > 0 && <span className={'proj-rail-pct t-' + tier} title={'今日缺口 '+xs.sumGap+' · 超额 '+xs.sumExcess}>{xs.rate}%</span>}
                  </b>
                  <small>
                    {x.purpose ? projectPurposes[x.purpose] + ' · ' : ''}
                    {x.accounts.length} 个账号 · {s.tasks.filter((t) => !t.archived && t.projectId === x.id).length} 项任务
                  </small>
                </div>
              </button>
            )
          })}
        </section>
        {!p ? (
          <Empty>{query ? '没有匹配的项目' : '创建项目后可绑定平台账号。'}</Empty>
        ) : (
          <section className="box pad stack">
            <div className="bar">
              <div><h2>{p.name}</h2><small>{p.purpose ? projectPurposes[p.purpose] : '未分类'}</small></div>
              {p.purpose === 'acquisition' && (
                <>
                  <button className="btn" onClick={() => go('projects', p.id, 'prepare')}>小红书获客配置</button>
                  <button className="btn" onClick={() => go('projects', p.id, 'prepare-dm')}>小红书评论私信</button>
                  <button className="btn" onClick={() => go('projects', p.id, 'prepare-dy')}>抖音获客配置</button>
                </>
              )}
              <button className="btn" onClick={() => edit({ type: 'project', id: p.id })}>
                <Pencil />
                编辑项目
              </button>
            </div>
            <p>{p.description || '暂无业务简介'}</p>
            <Tabs
              items={{ overview: '概览', accounts: '平台与账号', docs: '项目资料',
                tenders: '招投标线索' + (counts.has(p.id) ? ' · ' + counts.get(p.id) : ''), orders: '执行历史' }}
              value={tab === 'search' || tab.startsWith('tenders-') ? 'tenders' : tab}
              change={(v) => go('projects', p.id, v)}
            />
            {(tab === 'search' || tab === 'tenders' || tab.startsWith('tenders-')) && (
              <TenderWorkspace key={JSON.stringify([p.id, p.tenderIndustry, p.tenderProvince, p.keywords])} project={p} saved={tab !== 'search'} />
            )}
            {tab === 'overview' && (
              <>
                <ProjectGoalCards rows={todayRows.filter(row=>row.projectId===p.id)} />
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
                      <b>{t.name}</b>{t.migrationHold&&<small className="warn">{t.migrationHold}</small>}
                      <small>
                        {t.kind === 'tender_research' ? <>{t.name !== templates[t.kind].name && '招投标线索收集 · '}{tenderSummary(t)}</> : <>
                          {templates[t.kind].platform} · {accountSummary(s.devices, p, t)} · {s.deliveryOnly ? '仅下发' : executorLabel(t)} · 每账号 {isDyCommentTask(t.kind)?dySummary(t):t.limit+' '+unit(t.kind)}
                        </>}
                      </small>
                      {t.kind === 'tender_research' && <small>
                        {s.plans.some(a => a.enabled && a.taskId === t.id) ? <a href="#schedule//plans">查看已启用的计划</a> : '尚未启用计划'}
                        {' · '}<a href={'#projects/' + p.id + '/tenders'}>查看招投标线索</a>
                      </small>}
                    </div>
                    <div className="tools">
                      <button className="link" onClick={() => edit({ type: 'task', id: t.id })}>
                        编辑
                      </button>
                      {t.kind === 'tender_research' && <button className="btn" onClick={() => edit({ type: 'plan', taskId: t.id })}>
                        新建计划
                      </button>}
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
                {p.purpose === 'acquisition' && !!p.xhsKeywords?.length && <><h3>小红书拓展词</h3><p>{p.xhsKeywords.join('、')}</p></>}
                {p.purpose === 'acquisition' && !!p.xhsReplies?.length && <><h3>小红书获客参考话术</h3>
                  {p.xhsReplies.map((line, i) => <p key={i}>{i + 1}. {line}</p>)}</>}
                {p.purpose === 'acquisition' && !!p.dyReplies?.length && <><h3>抖音历史回复（仅备查）</h3>
                  {p.dyReplies.map((line, i) => <p key={i}>{i + 1}. {line}</p>)}</>}
              </>
            )}
            {tab === 'accounts' && (
              <>
                <div className="bar">
                  <h3>已绑定 {p.accounts.length} 个账号</h3>
                  <button className="btn" onClick={() => edit({ type: 'project', id: p.id, focusAccounts: true })}>
                    <Pencil />配置平台账号
                  </button>
                </div>
                {(!p.accounts.length || p.accounts.some(a => a.platform === '诚猎通')) &&
                  <small>猎聘账号请先在「{verificationPath}」中核验。上次核验结果不代表持续在线。</small>}
                {p.accounts.map((a) => {
                  const device = s.devices.find(d => d.id === a.deviceId)
                  const binding = bindingFor(s.devices, a)
                  const count = Object.keys(a.companies || {}).length
                  return (
                    <div key={bindingKey(a)} className="list-line binding-row">
                      <div>
                        <b>{a.platform} · {isLocal(a) ? profileLabel(device, a.profile) : a.account}</b>
                        {!isLocal(a) && <small>Profile {profileLabel(device, a.profile)}</small>}
                        {binding && <BindingStatus binding={binding} />}
                      </div>
                      {a.platform === '诚猎通' && <small>{count ? count + ' 项独立岗位映射' : '沿用任务映射'}</small>}
                      {device ? <a href={'#devices/' + device.id}>{device.name}<ChevronRight /></a> :
                        a.deviceId ? '设备已移除' : '自动分配'}
                    </div>
                  )
                })}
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
                    {o.task.name} · {accountLabel(s.devices, o.account)} · {dateTime(o.start)}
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
const accountDraft = (account: Account) => ({
  ...account,
  original: account,
  key: localKey(),
  manual: account.platform === '诚猎通' && !!account.account && !isLocal(account),
  mapping: formatCompanies(account.companies),
})
export function ProjectForm({ editor: e, close }: FormProps) {
  const { s, command, notify, scope } = useApp()
  const [base] = useState(() => s.projects.find((p) => p.id === e.id))
  const [purpose, setPurpose] = useState<Project['purpose']>(e.prepare ? 'acquisition' : base?.purpose)
  const acquisition = purpose === 'acquisition'
  const site = isDyCommentTask(e.kind) ? '抖音' : '小红书'
  const siteOnly = !!base && e.prepare === 'accounts'
  const accountOnly = !!base && (siteOnly || e.focusAccounts || !!e.profile)
  const [accounts, set] = useState(() => {
    const rows = (base?.accounts || []).map(accountDraft)
    if (siteOnly && !rows.some(a => a.platform === site))
      rows.push(accountDraft({ platform: site, profile: '', account: '' }))
    if (e.platform && e.profile && e.deviceId &&
        !rows.some((a) => a.platform === e.platform && a.profile === e.profile && a.deviceId === e.deviceId))
      rows.push(accountDraft({ deviceId: e.deviceId, profile: e.profile, platform: e.platform, account: e.bindingAccount || '' }))
    return rows
  })
  const prepForm = useRef<HTMLFormElement>(null)
  useEffect(() => {
    const el = e.bindingAccount ? prepForm.current?.querySelector('[data-account-row]:last-child textarea') :
      e.prepare === 'accounts' || e.focusAccounts ? prepForm.current?.querySelector('button[data-add-account]') :
      e.prepare && prepForm.current?.elements.namedItem(e.prepare)
    if (el instanceof HTMLElement) {
      el.focus()
      el.scrollIntoView({ block: 'center' })
    }
  }, [e.prepare, e.focusAccounts, e.bindingAccount])
  const lastAccount = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const input = lastAccount.current || prepForm.current?.querySelector<HTMLSelectElement>(
      '[data-account-row]:last-child select[aria-label="客户端猎聘绑定"], [data-account-row]:last-child select[data-comment-profile]',
    )
    if (input && !input.value && (base || !e.profile || accounts.length > 1)) {
      input.focus()
      input.scrollIntoView({ block: 'center' })
    }
  }, [accounts.length, base, e.profile])
  const update = (i: number, change: Partial<(typeof accounts)[number]>) =>
    set(accounts.map((a, j) => (j === i ? { ...a, ...change } : a)))
  const otherAccounts = s.projects.filter(p => p.id !== base?.id).flatMap(p => p.accounts)
  const removed = base?.accounts.filter(previous => (siteOnly ? previous.platform === site : isLocal(previous)) &&
    !accounts.some(row => bindingKey(row) === bindingKey(previous)))
  async function save(ev: FormEvent<HTMLFormElement>) {
    ev.preventDefault()
    const data = new FormData(ev.currentTarget)
    const val = (k: string) => String(data.get(k) || '').trim()
    if (!accountOnly && !val('name')) return notify('请填写项目名称')
    const bindings: Account[] = []
    for (const row of accounts) {
      const { platform, deviceId } = row
      if (siteOnly && platform !== site) {
        bindings.push(row.original)
        continue
      }
      const unchanged = base?.accounts.some(a => bindingKey(a) === bindingKey(row))
      const checkXhs = acquisition && platform === '小红书' && (!unchanged || siteOnly)
      const checkDy = acquisition && platform === '抖音' && (!unchanged || siteOnly)
      const account = checkXhs ? xhsProfileId(row.account) : checkDy ? dyProfileId(row.account) : row.account.trim()
      const profile = row.profile.trim()
      if (checkXhs && !account) return notify('请核对小红书个人主页链接或用户 ID')
      if (checkDy && !account) return notify('请核对抖音个人主页链接或用户 ID')
      if ((checkXhs || checkDy) && (deviceId || siteOnly && !unchanged) &&
          !s.devices.some(d => d.id === deviceId && d.profiles.includes(profile)))
        return notify('请重新选择' + platform + '账号的执行电脑与 Ego Profile')
      if (!profile || !account) return notify('请填写平台账号和 Profile ID')
      const display = accountLabel(s.devices, { ...row, account })
      if (row.manual && account.startsWith('lp_')) return notify('客户端绑定请直接从已核验列表选择')
      if (!unchanged && bindingBlocked(s.devices, row)) return notify('绑定已变化，请在客户端核验后重新选择')
      const sameAccount = (x: Account) => x.platform === platform && x.account === account
      const sameProfile = (x: Account) => x.platform === platform && (x.deviceId || '') === (deviceId || '') && x.profile === profile
      if (bindings.some(sameAccount)) return notify(platform + '账号「' + display + '」重复绑定')
      if (otherAccounts.some(sameAccount)) return notify('账号「' + display + '」已绑定其他项目')
      if (bindings.some(sameProfile) || (deviceId && otherAccounts.some(sameProfile)))
        return notify('该设备的 Profile「' + profile + '」已绑定一个' + platform + '账号')
      try {
        const companies = platform === '诚猎通' ? parseCompanies(row.mapping) : undefined
        bindings.push({ platform, deviceId, profile, account, companies })
      } catch (err) {
        return notify(display + ' · ' + (err as Error).message)
      }
    }
    const latest = s.projects.find(p => p.id === base?.id)
    if (base && (!latest || JSON.stringify(latest.accounts) !== JSON.stringify(base.accounts)))
      return notify('项目账号已在其他窗口变更，请重新打开后核对')
    if (siteOnly && latest?.purpose !== 'acquisition') return notify('项目用途已变化，请重新核对')
    if (base && !accountOnly && JSON.stringify(latest) !== JSON.stringify(base))
      return notify('项目资料已更新，请重新打开后核对')
    const project: Project = accountOnly && latest ? { ...latest, accounts: bindings } : {
      id: base?.id || '',
      purpose,
      name: val('name'),
      description: val('description'),
      audience: val('audience'),
      keywords: splitList(val('keywords')),
      tenderProvince: base?.tenderProvince,
      tenderIndustry: base?.tenderIndustry,
      xhsKeywords: acquisition ? splitList(val('xhsKeywords')) : base?.xhsKeywords,
      xhsReplies: acquisition ? val('xhsReplies').split(/\r?\n/).map(x => x.trim()).filter(Boolean) : base?.xhsReplies,
      dyReplies: base?.dyReplies,
      accounts: bindings,
    }
    const next = await command({ op: 'project', project }, siteOnly ? site + '账号已保存，未下发任务' : '项目已保存')
    if (next) {
      close()
      if (!base) scope('')
      go('projects', base?.id || next.projects[0].id,
        e.prepare ? (e.kind === 'dy_comment_dm' ? 'prepare-dy-dm' : e.kind === 'xhs_comment_dm' ? 'prepare-dm'
          : site === '抖音' ? 'prepare-dy' : 'prepare') : e.focusAccounts || e.profile ? 'accounts' : '')
    }
  }
  return (
    <Sheet title={siteOnly ? '配置' + site + '账号' : accountOnly ? '配置平台账号' : base ? '编辑项目' : e.prepare ? '新建获客项目' : '新建项目'} close={close}>
      <form ref={prepForm} onSubmit={save}>
        <div className="pad stack">
          {!accountOnly && <>
            {e.prepare && <p className="banner info">先保存项目名称，资料、搜索词、话术和账号可分次补齐。保存后返回获客配置。</p>}
            <Field label="项目类型">
              <select name="purpose" value={purpose || ''} disabled={!!e.prepare}
                onChange={event => setPurpose(event.target.value as Project['purpose'])}>
                <option value="" disabled={!!purpose}>未分类</option>
                {Object.entries(projectPurposes).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
              </select>
            </Field>
            <Field label="项目名称">
              <input autoFocus={!base || !e.profile} required maxLength={120} name="name" defaultValue={base?.name} placeholder="如 音乐示例项目" />
            </Field>
            <Field label="业务简介">
              <textarea name="description" defaultValue={base?.description} placeholder={acquisition ? '写清我们实际提供的业务、可公开的区域和卖点。参考话术里的说法不能单独证明事实。' : '简述产品、服务和业务目标'} />
            </Field>
            <Field label="目标用户">
              <input name="audience" defaultValue={base?.audience} placeholder={acquisition ? "没有明确限制可填「不限」" : undefined} />
            </Field>
            <Field label="关键词">
              <input name="keywords" defaultValue={base?.keywords.join('、')} placeholder="多个关键词用逗号分隔" />
            </Field>
            <div className={acquisition ? 'stack' : undefined} hidden={!acquisition}>
              <div className={e.prepare && site === '抖音' ? undefined : 'stack'} hidden={!!e.prepare && site === '抖音'}>
                <Field label="小红书拓展词" hint="实发任务可将 AI 拓展的搜索词保存到这里，多个词用逗号分隔。">
                  <input name="xhsKeywords" defaultValue={base?.xhsKeywords?.join('、')} />
                </Field>
                <Field label="小红书获客参考话术" hint="留言和私信共用，每行一条。仅参考卖点和语气，按原评论改写。实际供给以业务资料为准。">
                  <textarea name="xhsReplies" rows={4} defaultValue={base?.xhsReplies?.join('\n')} placeholder="按需求写下希望介绍的本方业务和站内沟通方式" />
                </Field>
              </div>
              <div hidden={!!e.prepare && site === '小红书'}>
                <p>抖音评论区留言由 Agent 结合项目资料、作品和原评论现场生成。请在业务资料里写明服务范围与要求。</p>
              </div>
            </div>
            <hr />
          </>}
          <div className="bar">
            <h3>{accountOnly ? base?.name : '平台与账号'}</h3>
            <button
              className="link"
              type="button"
              data-add-account
              onClick={() =>
                set([
                  ...accounts,
                  accountDraft({
                    platform: e.prepare ? site : accounts.at(-1)?.platform || platforms[0],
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
          {siteOnly ? (
            <small>
              {s.publicDebug && '公开测试站会显示用户 ID 和浏览器环境。'}
              仅保存用户 ID，链接参数会自动去除。执行时将核对实际登录账号。
            </small>
          ) : accounts.some(a => a.platform === '诚猎通') ? (
            <div className="banner info binding-guide">
              <b>{verificationPath}</b>
              <small>完整身份仅保存在本机。改名保留绑定，换号或换机前请先解除。</small>
            </div>
          ) : <small>同一平台可绑定多个账号。每台设备的每个 Profile 在同一平台只绑定一个账号。</small>}
          {!!removed?.length && (
            <div className="banner warn" role="alert">
              已更换或移除 {removed.length} 个原绑定。请复核{siteOnly ? '' : '各账号的岗位表、'}任务范围和日程。旧单不会自动改派。
            </div>
          )}
          {accounts.map((a, i) => siteOnly && a.platform !== site ? null : (
            <div className="box pad stack account-draft" data-account-row key={a.key}>
              <div className="bar">
                {siteOnly ? <b>{site}</b> : <select
                  aria-label="平台"
                  value={a.platform}
                  onChange={(e) => update(i, {
                    platform: e.target.value as Account['platform'], account: '', manual: false,
                    mapping: '', profile: '', deviceId: '',
                  })}
                >
                  {platforms.filter(p => p !== '公开公告').map((p) => (
                    <option key={p}>{p}</option>
                  ))}
                </select>}
                <button type="button" className="link red" onClick={() => set(accounts.filter((_, j) => i !== j))}>
                  移除绑定
                </button>
              </div>
              {a.platform === '诚猎通' && (
                <ClientBindingSelect
                  row={a}
                  manual={a.manual}
                  others={[...otherAccounts, ...accounts.filter(x => x.key !== a.key)]}
                  change={(next, manual) => update(i, {
                    ...next, manual, mapping: bindingKey(next) === bindingKey(a) ? a.mapping : '',
                  })}
                />
              )}
              {siteOnly ? (
                <CommentBindingFields
                  row={a}
                  others={[...otherAccounts, ...accounts.filter(x => x.key !== a.key)]}
                  change={fields => update(i, fields)}
                />
              ) : (a.platform !== '诚猎通' || a.manual) && <>
              <Field label="账号标识" hint={a.platform === '小红书' && acquisition
                ? '粘贴小红书网页版个人主页链接或用户 ID。保存时会去除链接参数。'
                : a.platform === '抖音' && acquisition ? '粘贴抖音个人主页链接或 /user/ 后的用户 ID（sec_uid）。不可填昵称或 /user/self。'
                : a.platform === '诚猎通' ? '适用于旧版手填账号' : '填写主页地址中的用户 ID'}>
                <input
                  ref={i === accounts.length - 1 ? lastAccount : undefined}
                  required
                  maxLength={a.platform !== '诚猎通' && acquisition ? undefined : 120}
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
                <Field label="账号岗位与企业" hint="每行填写「岗位·城市=企业」。整表优先，留空沿用任务映射。">
                  <textarea
                    value={a.mapping}
                    onChange={(event) => update(i, { mapping: event.target.value })}
                    placeholder="示例岗位·示例城=示例企业甲"
                  />
                </Field>
              )}
            </div>
          ))}
        </div>
        <Submit cancel={close}>{siteOnly ? '保存账号' : '保存项目'}</Submit>
      </form>
    </Sheet>
  )
}

function TaskActions({ task: t, onDaily }: { task: Task; onDaily: (t: Task) => void }) {
  const { edit, command, busy } = useApp()
  return (
    <div className="tools">
      {t.archived ? (
        <button
          className="btn"
          disabled={busy}
          onClick={() => command({ op: 'restoreTask', taskId: t.id, taskVersion: t.version }, '模板已恢复')}
        >
          恢复模板
        </button>
      ) : (
        <>
          <button className="link" onClick={() => onDaily(t)}>
            日指标
          </button>
          <button className="link" onClick={() => edit({ type: 'task', id: t.id })}>
            编辑任务
          </button>
          <button className="link" onClick={() => edit({ type: 'plan', taskId: t.id })}>
            计划
          </button>
          <button className="btn" onClick={() => edit({ type: 'order', taskId: t.id })}>
            新建执行单
          </button>
          <Confirm
            title="归档模板"
            label="归档"
            action={() => command({ op: 'archiveTask', taskId: t.id, taskVersion: t.version }, '模板已归档')}
          >
            归档「{t.name}」后停止派单和生成新日指标。已执行的记录保留，可恢复模板。
          </Confirm>
        </>
      )}
      {t.canonicalTaskId && (
        <Confirm
          title="解除归属"
          action={() =>
            command(
              { op: 'setCanonicalTask', taskId: t.id, taskVersion: t.version, canonicalTaskId: null },
              '已解除归属',
            )
          }
        >
          「{t.name}」将独立统计。已绑定快照的历史成果不变。
        </Confirm>
      )}
    </div>
  )
}

export function Tasks() {
  const { s, edit, route, projectId } = useApp()
  const [dailyTask,setDailyTask] = useState<Task>()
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
  const scoped = s.tasks.filter(
    (t) => (!projectId || t.projectId === projectId) && (!filter || templates[t.kind].platform === filter),
  )
  if (route.tab === 'guide' && route.id === 'dy_comment') return <OperationGuide {...guide} />
  const isCatalog = route.tab === 'catalog'
  const archived = route.tab === 'archived'
  const tasks = scoped.filter(t=>!!t.archived===archived)
  const pending = new Map<string,number>()
  if (archived) {
    const open = openOrderIds(s)
    const count = (id:string) => pending.set(id,(pending.get(id)??0)+1)
    for (const o of s.orders) if (needsReview(o,open)) count(o.task.id)
    for (const r of s.archivedResults??[]) if (r.status==='review' || unsettled(r.stats) || open.has(r.id)) count(r.taskId)
  }
  return (
    <>
      <Heading title="任务与模板" sub="按项目配置可重复执行的工作">
        <button className="primary" onClick={() => edit({ type: 'task' })}>
          <Plus />
          新建任务
        </button>
      </Heading>
      <Tabs
        items={{ tasks:'活跃模板', archived:'已归档（'+scoped.filter(t=>t.archived).length+'）', organize:'存量任务整理', catalog:'模板目录' }}
        value={isCatalog ? 'catalog' : archived?'archived':route.tab==='organize'?'organize':'tasks'}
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
        {route.tab==='organize'?<TaskOrganization tasks={scoped}/>:isCatalog ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>平台</th>
                  <th>任务模板</th>
                  <th>验收依据</th>
                  <th>执行范围</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {kinds
                  .filter((k) => k!=='dy_comment_dm' && (!filter || templates[k].platform === filter))
                  .map((k) => (
                    <tr key={k}>
                      <td>{templates[k].platform}</td>
                      <td>
                        <b>{templates[k].name}</b>
                        {k === 'dy_comment' && <small><GuideLinks /></small>}
                      </td>
                      <td>{k==='dy_inbox'?'每账号回传私信列表和评论回复':isUnfollow(k) ? '逐人回读，整批核对关注总数' : k === 'tender_research' ? '领取后自主采集，按表单回传线索' : '按已核实的' + unit(k) + '数计算'}</td>
                      <td>
                        <span className={'plat-chip ' + (k === 'tender_research' || k === 'dy_inbox' || isLeads(k) ? 'done' : 'waiting')}>
                          {k === 'tender_research' ? '外部 Agent 只读采集' : k === 'dy_inbox' ? '只读巡检' : isLeads(k) ? '只读采集' : '提交需授权'}
                        </span>
                      </td>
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
                  <th>执行目标</th>
                  <th>版本</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {tasks.map((t) => (
                  <tr key={t.id}>
                    <td>
                      <b>{t.name}</b>{t.migrationHold&&<small className="warn">{t.migrationHold}</small>}
                      <small>{s.projects.find((p) => p.id === t.projectId)?.name}</small>
                      {t.workDir && <small className="work-path">任务子目录　{t.workDir}</small>}
                      {t.archivedAt && <small>归档于 {dateTime(t.archivedAt)}</small>}
                      {t.canonicalTaskId && <small>归属 · {s.tasks.find(x=>x.id===t.canonicalTaskId)?.name}</small>}
                      {t.archived ? <small>已归档 · 日指标已停止 · 历史未决 {pending.get(t.id)??0} 单</small> :
                        t.daily?.enabled && <small>{t.daily.schedule==='daily'?'每天':'工作日'} · {t.daily.accountTargets.length} 项日指标</small>}
                    </td>
                    <td>
                      {templates[t.kind].platform}
                      <small>{accountSummary(s.devices, s.projects.find((p) => p.id === t.projectId), t)}</small>
                    </td>
                    <td>{s.deliveryOnly && t.kind !== 'tender_research' ? '仅下发到客户端' : executorLabel(t)}</td>
                    <td>
                      {isUnfollow(t.kind)?'超过 '+Number(t.params.days??14)+' 天 · 每账号最多 '+t.limit+' 人':
                        isDyCommentTask(t.kind)?dySummary(t):t.mode === 'external' ? (t.params.maxReports ? '最多 '+t.params.maxReports+' 条' : '不定额') : <>{t.kind === 'tender_research' ? '每轮最多 ' : '每账号 '}{t.limit} {unit(t.kind)}</>}
                    </td>
                    <td>
                      <button className="link" onClick={() => setHistory(t)}>
                        <History /> v{t.version}
                      </button>
                    </td>
                    <td>
                      <TaskActions task={t} onDaily={setDailyTask} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!tasks.length && <Empty action={<a href="#tasks//catalog">选择任务模板</a>}>还没有匹配的项目任务</Empty>}
          </div>
        )}
      </div>
      {dailyTask && <DailySettings task={dailyTask} close={()=>setDailyTask(undefined)}/>}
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
const paramNames: Record<string, string> = {
  keyword: '搜索关键词',
  intent: '意向词（逗号分隔）',
  target: '指定用户 ID（可选 · 仅指定名单时填）',
  jobTitle: '指定岗位',
  message: '首条私信原文',
  reply: '回复话术',
  criteria: '筛选要求',
}
const paramsFor = (k: Kind) =>
  isUnfollow(k) || k==='dy_inbox' ? [] :
  isMutual(k) ? ['keyword', 'criteria', 'target', 'message'] :
    isDyCommentTask(k) ? ['keyword','criteria','replyHint','message'] :
    isCommentTask(k) ? ['keyword','criteria',k==='xhs_leads'?'replyHint':'message'] : isLeads(k)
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
  const [daily,setDaily] = useState(initial?.daily)
  const [projectId, project] = useState(initial?.projectId || e.projectId || scope || s.projects[0]?.id || '')
  const target = s.projects.find(p => p.id === projectId)
  const priorKind=initial?.kind || e.kind || 'xhs_leads'
  const [kind, setKind] = useState<Kind>(priorKind==='dy_comment_dm'?'dy_comment':priorKind)
  const [channels,setChannels]=useState<DyChannels>(initial?dyChannels(initial):priorKind==='dy_comment_dm'?'dm':'comment')
  const legacyDm=initial?.kind==='dy_comment_dm'
  const [hints,setHints]=useState<Record<string,string>>({})
  const canUseReplies = target?.purpose === 'acquisition'
  const mutual = isMutual(kind)
  const cleanup = isUnfollow(kind)
  const comment = isCommentTask(kind)
  const dy = isDyCommentTask(kind)
  const dyReply = kind === 'dy_comment'
  const dm = isCommentOutreach(kind)
  const needsTemplate = (comment || mutual) && !canUseReplies
  const [name, rename] = useState(initial?.name || templates[kind].name)
  const [mode, setMode] = useState<Mode>(initial?.mode === 'script' ? 'hybrid' : initial?.mode || 'hybrid')
  const preview=usePolicyPreview(kind,projectId,initial)
  const [content,setContent]=useState(String(initial?.params.contentMode||'fixed'))
  const t = templates[kind]
  const accountsFor = (id: string, k: Kind) =>
    s.projects.find((p) => p.id === id)?.accounts.filter((a) => a.platform === templates[k].platform) || []
  const defaultIds = (id: string, k: Kind) => {
    const matches = accountsFor(id, k)
    return matches.length === 1 ? [matches[0].account] : []
  }
  const [selection, choose] = useState<AccountSelection>(() => initial?.accountIds || e.accountIds || defaultIds(projectId, kind))
  const options = accountsFor(projectId, kind)
  const ids = selection === 'all' ? options.map((a) => a.account) : selection
  const selected = options.filter((a) => ids.includes(a.account))
  const dsh = dshOptions(s, selected)
  const [dshModel, selectDsh] = useState(initial?.mode === 'dsh' ? initial.dshModel || 'manual' : '')
  const staleDsh = !!dshModel && dshModel !== 'manual' && !dsh.models.includes(dshModel)
  const needsCommon = !selected.length || selected.some((a) => !Object.keys(a.companies || {}).length)
  const fields = paramsFor(kind)
  const [error, setError] = useState('')
  const extra = Object.fromEntries(
    Object.entries(initial?.params || {}).filter(
      ([k]) => !comment && !['followLimit','messageLimit','perNoteLimit','strictKeywords','expandKeywords','allowNewCompany','allowFollowUp','contentMode','replies'].includes(k) && !fields.includes(k) && !(kind === 'screen' && k === 'companies') && !(kind === 'post' && k === 'job'),
    ),
  )
  async function save(ev: FormEvent<HTMLFormElement>) {
    ev.preventDefault()
    if (needsTemplate) return notify('请选择适合当前项目的任务模板')
    if (ids.length !== selected.length) return notify('账号范围已变化，请重新选择任务账号')
    if (options.length && !selected.length) return notify('请选择一个或多个任务账号')
    if (!s.deliveryOnly && mode === 'dsh' && (!dshModel || staleDsh)) return notify('请重新选择可用的 DSH 模型或手动文件模式')
    const fd = new FormData(ev.currentTarget)
    const val = (k: string) => String(fd.get(k) || '').trim()
    let params: Record<string, unknown>
    try {
      params = JSON.parse(val('params') || '{}')
      if (!params || typeof params !== 'object' || Array.isArray(params)) throw Error()
    } catch {
      return setError('高级参数需要填写有效的 JSON 对象。')
    }
    setError('')
    if(cleanup) {
      params.days=Number(val('days'))
      const protectedUsers=[...new Set(splitList(val('protectedUsers')))]
      if(protectedUsers.some(id=>!/^[\w-]{1,200}$/.test(id)))
        return setError('保护名单请填写主页用户 ID，每行一个。')
      params.protectedUsers=protectedUsers
    }
    if(kind==='chat') {
      params.contentMode=content
      if(content==='pool') params.replies=val('replies').split(/\r?\n/).map(t=>t.trim()).filter(Boolean)
    }
    if(kind==='screen') params.allowFollowUp=fd.has('allowFollowUp')
    if(kind==='post') params.allowNewCompany=fd.has('allowNewCompany')
    if(mutual||comment||kind==='dy_leads') {
      params.strictKeywords=fd.has('strictKeywords')
      params.expandKeywords=!params.strictKeywords
      if(comment && dy) delete params.expandKeywords
    }
    for (const k of fields) if (val(k)) params[k] = k === 'intent' ? splitList(val(k)) : val(k)
    if (comment) params.perNoteLimit = Number(val('perNoteLimit')||dyPerWorkDefault)
    if(dy) {
      params.dyChannels=channels
      const saved=initial && isDyCommentTask(initial.kind)?initial:undefined
      if(channels==='dm') {
        params.perNoteLimit=legacyDm?dyPerWorkDefault:saved?.params.perNoteLimit??dyPerWorkDefault
        const hint=hints.replyHint?.trim()??saved?.params.replyHint
        if(hint) params.replyHint=hint
      }
      if(channels==='comment') {
        const hint=hints.message?.trim()??saved?.params.message
        if(hint) params.message=hint
      }
      params.dmLimit=Number(val('dmLimit')||(legacyDm?saved?.limit:saved?.params.dmLimit) || 10)
      params.dmPerNoteLimit=Number(val('dmPerNoteLimit')||(legacyDm?saved?.params.perNoteLimit:saved?.params.dmPerNoteLimit) || dyDmPerWorkDefault)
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
        if (missing) return notify('账号「' + accountLabel(s.devices, missing) + '」的映射中没有指定岗位「' + title + '」')
      } catch (err) {
        return notify((err as Error).message)
      }
    }
    let workDir = ''
    try {
      workDir = normalizeWorkDir(val('workDir'))
    } catch (err) {
      return setError((err as Error).message)
    }
    const value=dailySelection(daily,selected,kind,channels)
    if(value?.enabled && !value.accountTargets.length) return notify('请至少勾选一项每日目标。')
    const task: Task = {
      daily:value,
      workDir,
      accountIds: options.length ? selection : undefined,
      id: initial?.id || '',
      projectId,
      name,
      kind,
      ...(kind === 'xhs_leads' && initial?.runbookId ? { runbookId:initial.runbookId } : {}),
      nodes:[],policyIds:preview.ids,
      params,
      mode,
      dshModel: mode === 'dsh' && dshModel !== 'manual' ? dshModel : undefined,
      bot: s.deliveryOnly ? initial?.bot || 'default' : val('bot') || 'default',
      limit: kind==='dy_inbox'?1:Number(val('limit')||(dy?(legacyDm?10:initial?.limit??10):0)),
      version: initial?.version || 0,
    }
    if(await preview.request(ev,task)) return
    if (await command({ op: 'task', task,previewHash:preview.hash }, '任务已保存')) {
      close()
      if (e.prepare && comment) go('projects', task.projectId, dyReply ? 'prepare-dy'
        : kind === 'dy_comment_dm' ? 'prepare-dy-dm' : dm ? 'prepare-dm' : 'prepare')
      else go('tasks')
    }
  }
  const selectors = <>
    <Field label="所属项目">
      {e.prepare ? <b>{target?.name}</b> :
        <ProjectSelect value={projectId} set={id => {
          project(id)
          choose(defaultIds(id, kind))
          if(daily) setDaily({...daily,accountTargets:[]})
        }} required />}
    </Field>
    <Field label="任务模板">
      <select value={needsTemplate ? '' : kind} required disabled={!!initial || !!e.prepare}
        onChange={event => {
          const k = event.target.value as Kind
          if(templates[k].platform!==t.platform) setHints({})
          setKind(k)
          setDaily(undefined)
          choose(defaultIds(projectId, k))
          if ((isCommentTask(k) || isMutual(k)) && mode === 'script') setMode('hybrid')
          rename(templates[k].name)
        }}>
        {needsTemplate && <option value="" disabled>选择任务模板</option>}
        {kinds.filter(k => k!=='dy_comment_dm' && (!(isCommentTask(k) || isMutual(k)) || canUseReplies)).map(k =>
          <option key={k} value={k}>{templates[k].name}</option>)}
      </select>
    </Field>
  </>
  if (kind === 'tender_research')
    return <TenderTaskForm project={target} original={initial} selectors={selectors} close={close} />
  return (
    <Sheet title={initial ? '编辑任务' : '新建任务'} close={close}>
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
            {selectors}
            {needsTemplate && (isCommentTask(e.kind) || initial) && (
              <p className="banner info">{t.platform}评论区任务仅适用于获客项目，请选择获客项目或在「编辑项目」中核对项目类型。</p>
            )}
            {!needsTemplate && <>
            <small>{t.platform} · {t.name} · 按实际成果验收</small>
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
                <button type="button" className="link" onClick={() => edit({ type: 'project', id: projectId, focusAccounts: true })}>配置账号</button>。
              </div>
            )}
            <Field
              label="任务子目录（可选）"
              hint="根目录在执行电脑的 Beacon 运行设置中指定。新任务留空默认创建「项目名 / 任务名」，也可填写相对路径。"
            >
              <input
                name="workDir"
                aria-label="任务子目录"
                defaultValue={initial?.workDir || ''}
                maxLength={100}
                placeholder={initial?.autoWorkDir || (initial ? "tasks/" + initial.id : "默认按项目名和任务名创建")}
                spellCheck={false}
              />
            </Field>
            <div className="cols">
              <Field label="执行方式">
                {s.deliveryOnly ? <input readOnly value="仅下发到客户端" /> : <select name="mode" value={mode} onChange={(event) => {
                  const next = event.target.value as Mode
                  setMode(next)
                  if (next === 'dsh' && !dshModel && dsh.preferred) selectDsh(dsh.preferred)
                }}>
                  {Object.entries(modeNames).filter(([k]) => k !== 'external' && k !== 'script').map(([k, name]) => (
                    <option key={k} value={k}>
                      {name}
                    </option>
                  ))}
                </select>}
              </Field>
              {kind==='dy_inbox'?<Field label="巡检范围"><input readOnly value="私信列表和评论回复" /></Field>:dy ? <Field label="执行渠道与默认顺序">
                <select value={channels} onChange={event=>setChannels(event.target.value as DyChannels)}>
                  {Object.entries(dyChannelNames).map(([key,title])=><option key={key} value={key}>{title}</option>)}
                </select>
              </Field> : <Field label={cleanup ? '每账号取消上限（人）' : mutual ? '每账号互关目标人数' : comment ? (dm ? '每账号目标私信量（条）' : '每账号目标留言量（条）') : '每账号目标量（' + unit(kind) + '）'}>
                <input
                  key={kind}
                  name="limit"
                  type="number"
                  onWheel={cleanup?event=>event.currentTarget.blur():undefined}
                  required
                  min={1}
                  max={500}
                  defaultValue={initial?.limit || (kind === 'post' ? 1 : defaultTaskLimit(kind))}
                />
              </Field>}
            </div>
            <DailyFields daily={daily} change={setDaily} accounts={selected} kind={kind} channels={channels}/>
            {kind==='dy_inbox'?<div className="banner info">可手动下单或按计划下发。Agent 在线领取后，保存可见私信预览及未读标记，并检查「通知 → 互动消息 → 评论」中已加载的评论和回复。</div>:
              s.deliveryOnly && <div className="banner info">客户端收到任务后，由你选择 Agent。原有调度设置保留，不自动调用模型。</div>}
            {!s.deliveryOnly && mode === 'dsh' && (
              <Field label="DSH 模型" hint={dshModel === 'manual'
                ? '从客户端复制领单指令到 DSH 会话。'
                : '在已授权的会话中使用选定模型。'}>
                <select name="dshModel" aria-label="DSH 模型" required value={dshModel} onChange={e => selectDsh(e.target.value)}>
                  <option value="" disabled>选择服务商 / 模型</option>
                  {staleDsh && <option value={dshModel} disabled>{dshModel}（不可用）</option>}
                  {dsh.models.map(id => <option key={id} value={id}>{id}{id === dsh.preferred ? '（客户端默认）' : ''}</option>)}
                  <option value="manual">手动文件 · 复制任务指令</option>
                </select>
                {(staleDsh || !dsh.models.length) && (
                  <small className="warn">{staleDsh ? '原模型当前不可用。' : selected.length > 1 ? '所选账号暂无共同模型。' : '暂无可选模型。'}
                    请更新执行电脑的 Beacon，在「运行设置」开启 DSH 自动调用并重新检测。</small>
                )}
              </Field>
            )}
            {cleanup && <>
              <Field label="关注超过多少天" hint="从首次确认关注起算，刚满期限时保留。">
                <input type="number" name="days" min={1} max={3650} required defaultValue={Number(initial?.params.days??14)}
                  onWheel={event=>event.currentTarget.blur()} />
              </Field>
              <Field label="保护名单（可选）" hint="每行一个主页用户 ID。">
                <textarea name="protectedUsers" rows={3} defaultValue={Array.isArray(initial?.params.protectedUsers)?initial.params.protectedUsers.join('\n'):''} />
              </Field>
              <div className="banner info">仅处理本项目同账号的私信互关记录。保留已互关和曾核实互关的用户。取消前核对主页，点击一次后回读按钮，整批结束核对关注总数。需使用支持取消关注的客户端。</div>
            </>}
            {mutual && <div className="banner info">每确认新增关注一人，进度增加一人。用户、作品作者和评论者共用一个目标。私信由 AI 结合主页资料生成，失败或未确认不重发，不影响关注进度。</div>}
            {dy && <>
              <div hidden={channels==='dm'}>
                <Field label="留言 · 每账号目标人数"><input type="number" name="limit" min={1} max={500} required disabled={channels==='dm'} defaultValue={legacyDm?10:initial?.limit??10}/></Field>
                <Field label="留言 · 单作品人数上限"><input type="number" name="perNoteLimit" min={1} max={500} required disabled={channels==='dm'} defaultValue={legacyDm?dyPerWorkDefault:Number(initial?.params.perNoteLimit??dyPerWorkDefault)}/></Field>
              </div>
              <div hidden={channels==='comment'}>
                <Field label="私信 · 每账号目标人数"><input type="number" name="dmLimit" min={1} max={500} required disabled={channels==='comment'} defaultValue={legacyDm?initial?.limit:Number(initial?.params.dmLimit??10)}/></Field>
                <Field label="私信 · 单作品人数上限"><input type="number" name="dmPerNoteLimit" min={1} max={500} required disabled={channels==='comment'} defaultValue={Number((legacyDm?initial?.params.perNoteLimit:initial?.params.dmPerNoteLimit)??dyDmPerWorkDefault)}/></Field>
              </div>
              <div className="banner info">同项目不同账号可并行，按渠道共享单作品额度。每人跨作品可留言一次、私信一次。下发时可选已配置的渠道及先后顺序。
                <p>Agent 根据项目资料和评论上下文判断目标客户并现场生成内容。企业身份可作为潜在需求依据，排除纯推广。具体介绍范围以项目授权为准。</p>
                {legacyDm && <p>保存后转入统一模板，原私信计划会停用，已派发的单据保持原样。</p>}
                <GuideLinks editing />
              </div>
            </>}
            {comment && !dy && <>
              <Field label={dm?'每篇笔记私信上限（条）':'每篇笔记留言上限（条）'}>
                <input key={kind} required type="number" min={1} max={3} name="perNoteLimit" defaultValue={Number(initial?.params.perNoteLimit??3)} />
              </Field>
              <div className="banner info">按项目要求和评论上下文判断需求，企业买方也可入选。排除纯推广和明确拒绝。
                <p>{dm?'先确认本单新增关注，再发首信。新增关注上限与目标人数相同，同一项目跨笔记、跨账号每人只私信一次。与互关共用账号每日 10 人打招呼保护，已核实互关除外。':'仅定向回复已有评论。同一项目跨账号、跨执行单保护同一原评和同篇同一用户。'}每篇最多 3 条，按确认发送数计量。</p>
                <p>按原评需求说明本方已核实的业务和一个相关卖点。{dm?'关注前预审首信，邀请对方直接回复。':'可邀请对方在评论区继续问或私信。'}不替原作者答疑，无法匹配就跳过。</p>
              </div>
            </>}
            {!s.deliveryOnly && mode === 'folder' && (
              <div className="banner">
                任务开始后，在执行电脑的 Beacon 队列点「复制任务指令」，交给能读写该目录的 Agent。
                每步最多等 5 分钟。请求文件可能含业务资料，处理后自动清理。
              </div>
            )}
            {!s.deliveryOnly && mode === 'workbuddy' && (
              <div className="banner info">
                WorkBuddy 判断业务内容，Beacon 调用 Ego 并核对回执。
                <a href="#downloads" target="_blank" rel="noreferrer">查看接入步骤</a>
              </div>
            )}
            {!s.deliveryOnly && (mode === 'hybrid' || mode === 'hermes') && (
              <Field label="Hermes 实例">
                <input name="bot" list="bots" pattern="[A-Za-z0-9_\-]{1,80}" defaultValue={initial?.bot || 'default'} />
                <datalist id="bots">
                  {[...new Set(s.devices.flatMap((d) => d.bots))].map((b) => (
                    <option key={b}>{b}</option>
                  ))}
                </datalist>
              </Field>
            )}
            {(mutual||comment||kind==='dy_leads')&&<label className="check">
              <input type="checkbox" name="strictKeywords" defaultChecked={initial?.params.strictKeywords===true||initial?.params.expandKeywords===false}/>
              仅限指定关键词，留空时限项目关键词{mutual && '。指定用户名单时不搜索'}
            </label>}
            {kind==='post'&&<label className="check"><input type="checkbox" name="allowNewCompany" defaultChecked={initial?.params.allowNewCompany===true}/>授权新建资料中指定的企业</label>}
            {kind==='screen'&&<label className="check"><input type="checkbox" name="allowFollowUp" defaultChecked={initial?.params.allowFollowUp===true}/>允许开聊成功后按岗位映射发送第二句，说明用人企业并询问简历及联系方式</label>}
            {kind==='chat'&&<>
              <Field label="回复模式"><select value={content} onChange={e=>setContent(e.target.value)}>
                <option value="fixed">固定原文</option><option value="pool">获批话术池</option><option value="context">结合上下文生成</option>
              </select></Field>
              {content==='pool'&&<Field label="获批原文，每行一条"><textarea required name="replies" defaultValue={Array.isArray(initial?.params.replies)?initial.params.replies.join('\n'):''}/></Field>}
            </>}
            {fields.filter(k=>(k!=='reply'||content==='fixed') && !(dy && (channels==='dm' && k==='replyHint' || channels==='comment' && k==='message'))).map((k) => (
              <Field key={kind + k} label={
                comment && k==='criteria' ? '本任务筛选要求（可选）'
                  : comment && k==='replyHint' ? '留言语义参考（可选）' : comment && k==='message' ? '私信语义参考（可选）'
                  : k === 'criteria' && mutual ? '业务相关筛选要求'
                  : k === 'message' && mutual ? '私信语义参考（非固定原文）'
                  : paramNames[k]
              }>
                {comment && (k==='criteria'||k==='message'||k==='replyHint') ? <textarea
                  name={k} rows={3} maxLength={k==='criteria'?3000:1000}
                  defaultValue={hints[k]??String(initial?.params[k]||'')}
                  onChange={event=>setHints({...hints,[k]:event.currentTarget.value})}
                  placeholder={k==='criteria'?'留空时由 Agent 结合项目资料判断。可说明服务范围、意向和排除条件。':dy?'可说明希望如何打招呼，由 Agent 结合评论现场生成。':'可填想突出的卖点和下一步。请把可核实的事实写入项目业务资料。'}
                /> : <input
                  name={k}
                  required={k === 'criteria' || (k === 'message' && mutual)}
                  defaultValue={String(initial?.params[k] || '')}
                  placeholder={k === 'keyword' ? comment ? '未限定时由 Agent 结合项目选择搜索词' : '留空时使用项目关键词'
                    : k === 'criteria' && kind === 'xhs_mutual'
                      ? '如：尤克里里爱好者、老师、培训机构、乐器厂家及相关博主'
                      : k === 'message' && kind === 'xhs_mutual'
                        ? '如：看到你在分享曲谱，希望能互相关注下，以后多交流；AI 会结合主页或评论改写，不照抄'
                        : k === 'criteria' && kind === 'dy_mutual'
                          ? '如：重卡司机、车队、同行、上下游供应商及行业博主'
                          : k === 'message' && kind === 'dy_mutual'
                            ? '如：看到您分享的卡车行业内容，想互相关注以后交流；不报价、不引流'
                            : k === 'target' && mutual
                              ? '留空则按搜索与筛选要求找人；仅指定名单时填'
                        : ''}
                />}
              </Field>
            ))}
            {kind === 'post' && <JobFields params={initial?.params || {}} />}
            {kind === 'screen' && (
              <Field label="共用岗位与企业" hint={needsCommon ? '未设置独立映射的账号需要此表。每行填写 岗位·城市=企业。' : '所选账号都有独立映射，可留空。账号映射整表优先。'}>
                <textarea
                  name="companies"
                  required={needsCommon}
                  placeholder="示例岗位·示例城=示例企业甲"
                  defaultValue={formatCompanies(initial?.params.companies)}
                />
              </Field>
            )}
            <details className="advanced" hidden={comment||cleanup||kind==='dy_inbox'}>
              <summary>高级参数（JSON）</summary>
              <small>仅填写表单未包含的附加参数。请勿写入密码或密钥。</small>
              <textarea aria-label="高级参数" name="params" defaultValue={JSON.stringify(extra, null, 2)} />
            </details>
            <hr />
            {preview.fields}
            {error && (
              <p role="alert" className="red">
                {error}
              </p>
            )}
            </>}
          </div>
          <Submit cancel={close} disabled={needsTemplate}>保存任务</Submit>
        </form>
      )}
    </Sheet>
  )
}
