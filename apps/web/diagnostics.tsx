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
import { Confirm, dateTime, Field, platforms, ProjectSelect, Sheet, useApp } from './ui'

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
        <small>已检查签名、执行器和 Ego。模型服务及接单状态见运行环境。</small>
      )}
    </div>
  )
}

export function Diagnostics({ device: d }: { device: Device }) {
  const { s, busy, command, edit, projectId } = useApp()
  const [choice, choose] = useState(
    () => d.diagnostics?.find((c) => c.profile && d.profiles.includes(c.profile))?.profile || d.profiles[0] || '',
  )
  const [binding, bind] = useState(false)
  const [pid, selectProject] = useState(projectId)
  const [platform, selectPlatform] = useState<Platform>('小红书')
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
  const available = platforms.filter((platform) => !matches.some(({ a }) => a.platform === platform))
  const selected = available.includes(platform) ? platform : available[0]
  return (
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
            onClick={() => {
              choose(profile)
              bind(true)
            }}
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
      {matches.map(({ p, a }) => (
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
        <Sheet compact title="绑定项目" close={() => bind(false)}>
          <div className="pad stack">
            <p>
              {d.name} · {profileLabel(d, choice)}
            </p>
            <Field label="目标项目">
              <ProjectSelect value={pid} set={selectProject} all="新建项目" />
            </Field>
            {selected ? (
              <Field label="平台">
                <select value={selected} onChange={(e) => selectPlatform(e.target.value as Platform)}>
                  {available.map((x) => (
                    <option key={x}>{x}</option>
                  ))}
                </select>
              </Field>
            ) : (
              <p>此设备的这个 Profile 已绑定全部平台，请选择其他 Profile。</p>
            )}
            <small>下一步填写账号标识，保存后生效。不会覆盖已有绑定。</small>
          </div>
          <footer className="actions">
            <button className="btn" onClick={() => bind(false)}>
              取消
            </button>
            <button
              className="primary"
              disabled={!selected || !d.profiles.includes(choice)}
              onClick={() => {
                bind(false)
                edit({ type: 'project', id: pid, deviceId: d.id, profile: choice, platform: selected })
              }}
            >
              填写账号
            </button>
          </footer>
        </Sheet>
      )}
    </section>
  )
}
