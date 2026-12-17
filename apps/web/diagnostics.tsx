import { useState } from 'react'
import { Activity, CheckCircle2, Circle, CircleAlert, Clock3 } from 'lucide-react'
import { online, profileLabel, type Device, type Platform } from '../../packages/core/model'
import {
  diagnosticNames,
  diagnosticSteps,
  diagnosticErrors,
  pendingCheck,
  publicInterval,
  type Diagnostic,
} from '../../packages/core/diagnostics'
import { Confirm, dateTime, ended, Field, platforms, ProjectSelect, Sheet, useApp } from './ui'
import { BindingStatus, verificationPath } from './accounts'
import { bindingFor, bindingKey, isLocal, localAccount } from './bindings'

const labels = { queued: '等待空闲', running: '检测中', failed: '未通过', done: '通过' }

function CheckResult({ item, device, compact = false }: { item: Diagnostic; device: Device; compact?: boolean }) {
  const steps = diagnosticSteps[item.kind]
  const done = item.status === 'done'
  const Status = done ? CheckCircle2 : item.error ? CircleAlert : Clock3
  return (
    <div className="check-result">
      <div className="bar">
        <b className={done ? 'check-pass' : item.error ? 'warn' : ''}>
          <Status />
          {item.automatic ? '组件自动验收' : diagnosticNames[item.kind]} · {labels[item.status]}（
          {item.passed}/{steps.length}）
        </b>
        <small>
          v{item.version} · {dateTime(item.updated)}
        </small>
      </div>
      {item.profile && (
        <small>
          {item.platform && item.platform + ' · '}
          {profileLabel(device, item.profile)}
        </small>
      )}
      {!compact && (
        <ol className="check-steps">
          {steps.map((step, i) => {
            const current = i === item.passed
            const Icon =
              i < item.passed
                ? CheckCircle2
                : current && item.error
                  ? CircleAlert
                  : current && item.status === 'running'
                    ? Clock3
                    : Circle
            return (
              <li key={step} className={i < item.passed ? 'check-pass' : current && item.error ? 'warn' : ''}>
                <Icon />
                {step}
              </li>
            )
          })}
        </ol>
      )}
      {item.error && <p className="warn">{diagnosticErrors[item.error]}</p>}
      {!compact && done && item.kind === 'environment' && (
        <small>已检查组件完整性、执行器和 Ego。模型服务及接单状态见运行环境。</small>
      )}
    </div>
  )
}

function DeviceBindings({ device: d, bind }: { device: Device; bind: (profile: string) => void }) {
  const { s, edit, busy } = useApp()
  const saved = s.projects.flatMap(p => p.accounts
    .filter(a => a.deviceId === d.id && a.platform === '诚猎通')
    .map(a => ({ a, p })))
  const links = d.liepinProfiles || []
  const profiles = new Set([
    ...links.map(link => link.profile),
    ...saved.filter(({ a }) => isLocal(a)).map(({ a }) => a.profile),
  ])
  if (!profiles.size && !d.liepinProfiles) return null
  return (
    <section className="device-bindings">
      <div className="bar">
        <h3>猎聘账号与 Profile</h3>
        <small>上次核验结果不代表当前登录状态</small>
      </div>
      {[...profiles].map(profile => {
        const match = saved.find(({ a }) => a.profile === profile)
        const link = links.find(row => row.profile === profile)
        const account = match?.a || localAccount(d, link!)
        const binding = bindingFor(s.devices, account)!
        const related = s.orders.find(o => !ended(o) && bindingKey(o.account) === bindingKey(account))
        return (
          <div className="list-line binding-row" key={profile}>
            <div>
              <b>{profileLabel(d, profile)}</b>
              {match && <> · <a href={'#projects/' + match.p.id + '/accounts'}>{match.p.name}</a></>}
              <BindingStatus binding={binding} />
              {binding.status !== 'verified' && related && (
                <a href={'#orders/' + related.id}>{related.task.name} · 查看执行单</a>
              )}
            </div>
            {match ? (
              <button className="link" onClick={() => edit({ type: 'project', id: match.p.id, focusAccounts: true })}>
                {binding.status === 'verified' ? '配置岗位' : '复核绑定'}
              </button>
            ) : (
              <button className="btn" disabled={busy || binding.status !== 'verified'} onClick={() => bind(profile)}>
                绑定项目
              </button>
            )}
          </div>
        )
      })}
      <small>{!profiles.size && '暂无本机绑定。'}在「{verificationPath}」核验或解除。换号后请重选绑定并复核岗位与日程。</small>
    </section>
  )
}

export function Diagnostics({ device: d }: { device: Device }) {
  const { s, busy, command, edit, projectId } = useApp()
  const [choice, choose] = useState(
    () => d.diagnostics?.find((c) => c.profile && d.profiles.includes(c.profile))?.profile || d.profiles[0] || '',
  )
  const [binding, bind] = useState<{ platform?: Platform; account?: string } | null>(null)
  const [pid, selectProject] = useState(projectId)
  const profile = d.profiles.includes(choice) ? choice : ''
  const matches = s.projects.flatMap((p) =>
    p.accounts.filter((a) => a.deviceId === d.id && a.profile === profile).map((a) => ({ p, a })),
  )
  const [latest, ...previous] = d.diagnostics ?? []
  const recent = d.diagnostics?.find((c) => !c.automatic)
  const wait = recent && s.publicDebug ? Math.ceil((publicInterval - s.now + recent.created) / 1000) : 0
  const reason = !online(d, s.now)
    ? '设备离线，请先启动客户端。'
    : !d.canDiagnose
      ? '请更新至 1.0.4 或更高版本以启用诊断。'
      : d.paused
        ? '设备已暂停，请先恢复接单。'
        : latest && pendingCheck(latest)
          ? '设备空闲后执行，结果自动刷新。'
          : wait > 0
            ? '公开测试每分钟限一次，约 ' + wait + ' 秒后可再次检测。'
            : ''
  const available = platforms.filter((platform) => platform !== '公开公告' && !matches.some(({ a }) => a.platform === platform))
  const selected = binding?.platform
  const local = d.liepinProfiles?.find(link => link.profile === profile)
  const liepin = selected === '诚猎通'
  const stale = !profile || (selected && !available.includes(selected)) ||
    (liepin && binding?.account !== local?.account)
  function openBinding(id: string, platform = available[0]) {
    choose(id)
    bind({ platform, account: d.liepinProfiles?.find(row => row.profile === id)?.account })
  }
  return (
    <>
    <DeviceBindings device={d} bind={id => openBinding(id, '诚猎通')} />
    <section className="stack diagnostic">
      <div className="bar">
        <h3>只读诊断</h3>
        <button
          className="btn"
          disabled={busy || !!reason}
          onClick={() => command({ op: 'diagnose', id: d.id, kind: 'environment' }, '已请求环境检测')}
        >
          <Activity />
          检测环境
        </button>
      </div>
      {reason && <p>{reason}</p>}
      {latest && (
        <div aria-live="polite" className="latest-check">
          <CheckResult item={latest} device={d} />
        </div>
      )}
      {previous.length > 0 && (
        <details>
          <summary>历史检测（{previous.length}）</summary>
          {previous.map((item) => (
            <CheckResult item={item} device={d} compact key={item.id} />
          ))}
        </details>
      )}
      <div className="bar">
        <label className="row">
          <b>Ego Profile</b>
          <select
            aria-label="选择 Ego Profile"
            disabled={!d.profiles.length}
            value={profile}
            onChange={(e) => choose(e.target.value)}
          >
            {!profile && <option value="">{d.profiles.length ? '请选择' : '未检测到'}</option>}
            {d.profiles.map((id) => (
              <option key={id} value={id}>{profileLabel(d, id)}</option>
            ))}
          </select>
        </label>
        <div className="tools">
          <button
            className="btn"
            disabled={!profile || busy}
            onClick={() => openBinding(profile)}
          >
            绑定项目
          </button>
          <Confirm
            title="浏览器验收"
            disabled={!!reason || !profile}
            action={() => command({ op: 'diagnose', id: d.id, kind: 'browser', profile }, '已请求浏览器验收')}
          >
            在 {d.name} 的 {profileLabel(d, profile)}{' '}
            中打开独立测试页，输入并清空「Beacon验收42」，核对后关闭。不会访问业务站点或提交表单。
          </Confirm>
        </div>
      </div>
      {matches.filter(({ a }) => !bindingFor(s.devices, a)).map(({ p, a }) => (
        <div className="bar" key={JSON.stringify([p.id, a.platform, a.account, profile])}>
          <a href={'#projects/' + p.id + '/accounts'}>
            {p.name} · {a.platform} · {a.account}
          </a>
          {!s.publicDebug && (
            <Confirm
              title="核验登录"
              disabled={!!reason}
              action={() =>
                command(
                  { op: 'diagnose', id: d.id, kind: 'account', projectId: p.id, platform: a.platform, profile },
                  '已请求核验登录',
                )
              }
            >
              将在 {profileLabel(d, profile)} 打开{a.platform}首页，核对当前身份是否为「{a.account}」。仅回传核验结果。
            </Confirm>
          )}
        </div>
      ))}
      <small>
        {profile && !matches.length && '此 Profile 尚未绑定项目。'}
        {s.publicDebug
          ? '公开测试仅支持环境检测和隔离页验收，不开放平台登录核验。'
          : '账号核验只适用于已绑定此设备的项目。'}
      </small>
      {binding && (
        <Sheet compact title="绑定项目" close={() => bind(null)}>
          <div className="pad stack">
            <p>
              {d.name} · {profileLabel(d, choice)}
            </p>
            <Field label="目标项目">
              <ProjectSelect value={pid} set={selectProject} all="新建项目" />
            </Field>
            {stale ? (
              <p className="warn" role="alert">此 Profile 的绑定已变化，请关闭后重新选择。</p>
            ) : selected ? (
              <Field label="平台">
                <select value={selected} onChange={(e) => openBinding(profile, e.target.value as Platform)}>
                  {available.map((x) => (
                    <option key={x}>{x}</option>
                  ))}
                </select>
              </Field>
            ) : (
              <p>此设备的这个 Profile 已绑定全部平台，请选择其他 Profile。</p>
            )}
            {!stale && selected && (liepin ? local?.status === 'verified'
              ? <><BindingStatus binding={{ status: local.status, link: local }} />
                <small>下一步核对账号岗位与企业，保存项目后生效。</small></>
              : <small className="warn">请先在「{verificationPath}」核验此 Profile。</small>
            : <small>下一步填写账号标识，保存后生效。不会覆盖已有绑定。</small>)}
          </div>
          <footer className="actions">
            <button className="btn" onClick={() => bind(null)}>
              取消
            </button>
            <button
              className="primary"
              disabled={!selected || stale || (liepin && local?.status !== 'verified')}
              onClick={() => {
                bind(null)
                edit({ type: 'project', id: pid, deviceId: d.id, profile, platform: selected,
                  bindingAccount: liepin ? binding.account : undefined })
              }}
            >
              {liepin ? '核对岗位' : '填写账号'}
            </button>
          </footer>
        </Sheet>
      )}
    </section>
    </>
  )
}
