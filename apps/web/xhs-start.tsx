import { useState, type ReactNode } from 'react'
import { Check, ChevronLeft } from 'lucide-react'
import { online, profileLabel } from '../../packages/core/model'
import { inspectXhs, previewCommand, xhsAccounts } from './xhs-preparation'
import { Confirm, dateTime, Field, go, Heading, modeNames, ProjectSelect, statuses, useApp } from './ui'
import './xhs-start.css'

function Item({
  number,
  title,
  done,
  children,
  action,
}: {
  number: number
  title: string
  done: boolean
  children: ReactNode
  action?: ReactNode
}) {
  return (
    <li className={done ? 'complete' : ''}>
      <span className="step-number" aria-label={done ? '已完成' : '待准备'}>
        {done ? <Check /> : number}
      </span>
      <div className="grow">
        <h3>{title}</h3>
        <div className="step-content">{children}</div>
      </div>
      <div className="tools">{action}</div>
    </li>
  )
}

export function XhsStart() {
  const { s, route, edit, scope, command, busy, problem } = useApp()
  const project = s.projects.find((p) => p.id === route.id)
  const [tid, pickTask] = useState('')
  const [uid, pickAccount] = useState('')
  const [did, pickDevice] = useState('')
  const tasks = s.tasks.filter((t) => t.kind === 'xhs_leads' && t.projectId === project?.id)
  const task = tasks.find((t) => t.id === tid) ?? (tasks.length === 1 && !tid ? tasks[0] : undefined)
  const accounts = xhsAccounts(project, task)
  const account =
    accounts.find((a) => a.account === uid) ?? (accounts.length === 1 && !uid ? accounts[0] : undefined)
  const devices = s.devices.filter((d) =>
    account?.deviceId ? d.id === account.deviceId : !account || d.profiles.includes(account.profile),
  )
  const available = devices.filter((d) => online(d, s.now) && !d.paused)
  const device =
    devices.find((d) => d.id === (account?.deviceId || did)) ??
    (did ? undefined : available.length === 1 ? available[0] : devices.length === 1 ? devices[0] : undefined)
  const r = inspectXhs(s, project, task, account, device)
  const env = r.environment
  const ready = !!device && !r.issue && env?.status === 'done' && !problem
  const canPreview = r.canPreview && !problem
  const docs = r.docCount ? ' · ' + r.docCount + ' 份补充资料' : ''
  const configured = [
    r.brief || !!r.docCount,
    !!r.keywords.size,
    !!r.replies.length,
    r.bound,
    !!task && task.mode !== 'script',
    r.selected,
  ]
  const editProject = (focus: 'name' | 'description' | 'keywords' | 'xhsReplies' | 'accounts') =>
    edit({ type: 'project', id: project?.id, kind: 'xhs_leads', prepare: project ? focus : 'name' })
  const editTask = () =>
    edit({ type: 'task', kind: 'xhs_leads', id: task?.id, projectId: project?.id, prepare: 'task' })
  const editLink = (title: string, action: () => void) => (
    <button className="link" onClick={action}>
      {title}
    </button>
  )
  const last = r.last
  const previewStatus = last
    ? r.pending
      ? statuses[last.status][0]
      : r.stale
        ? '配置已变化，需重新预演'
        : r.selected
          ? '已为目标评论选中预设话术，未发送'
          : last.status === 'done'
            ? '预演结束，未选中话术。可调整搜索词或检查目标笔记。'
            : statuses[last.status][0] + ' · ' + last.message
    : ''
  return (
    <div className="xhs-start">
      <Heading title="小红书启动准备" sub="补齐项目资料，检查执行环境，再用一个账号预演留言。">
        <button className="btn" onClick={() => go('projects', project?.id)}>
          <ChevronLeft />
          返回项目
        </button>
      </Heading>
      <div className="launch-grid">
        <section className="box launch-steps">
          <div className="bar pad">
            <h2>{project?.name || '新项目'}</h2>
            <small>{configured.filter(Boolean).length} / 6 项完成</small>
          </div>
          <ol>
            <Item
              number={1}
              title="项目资料"
              done={configured[0]}
              action={
                <button className={project ? 'link' : 'primary'} onClick={() => editProject('description')}>
                  {project ? '编辑资料' : '填写项目'}
                </button>
              }
            >
              {project
                ? [
                    project.description.trim() ? '已填业务简介' : '缺业务简介',
                    project.audience.trim() ? '已填目标用户' : '缺目标用户',
                  ].join(' · ') + docs
                : '写清提供什么服务、服务地区、目标用户和常见咨询。资料可以分次保存。'}
              <details>
                <summary>查看资料提纲</summary>
                <p>业务与地区 · 服务内容、适用城市、线上或线下。</p>
                <p>目标用户 · 谁会问、会怎么问、哪些明显不相关。</p>
                <p>笔记来源 · 同行名称、行业常用词、咨询或求助的常见表达。</p>
                <p>回复口径 · 哪些服务可以提供，哪些价格、结果或时效不能承诺。</p>
              </details>
              {project && (
                <p>
                  <a href={'#projects/' + project.id + '/docs'}>查看项目资料</a>
                </p>
              )}
            </Item>
            <Item
              number={2}
              title="搜索词与笔记来源"
              done={configured[1]}
              action={project && editLink('编辑搜索词', () => editProject('keywords'))}
            >
              {r.keywords.size ? (
                <p>
                  {[...r.keywords].slice(0, 4).join('、')} · 共 {r.keywords.size} 个词
                </p>
              ) : (
                '从地区、业务名称、同行称呼和客户常用问法中选词。'
              )}
              <p>先看综合排序，优先同行笔记和求助帖，合适的笔记不足时切换排序。</p>
            </Item>
            <Item
              number={3}
              title="项目回复话术"
              done={configured[2]}
              action={project && editLink('维护话术', () => editProject('xhsReplies'))}
            >
              {r.replies.length ? (
                <details>
                  <summary>查看 {r.replies.length} 条预设话术</summary>
                  {r.replies.map((t, i) => (
                    <p key={i}>
                      {i + 1}. {t}
                    </p>
                  ))}
                </details>
              ) : (
                '针对询价、咨询和同求分别准备邀请私信的回复，每行一条。'
              )}
              <p>模型只选编号，按原文回复。</p>
            </Item>
            <Item
              number={4}
              title="小红书账号与浏览器"
              done={configured[3]}
              action={project && editLink('配置账号', () => editProject('accounts'))}
            >
              {accounts.length > 1 && (
                <select
                  aria-label="预演账号"
                  value={account?.account || ''}
                  onChange={(e) => {
                    pickAccount(e.target.value)
                    pickDevice('')
                  }}
                >
                  <option value="">选择一个账号</option>
                  {accounts.map((a) => (
                    <option key={a.account}>{a.account}</option>
                  ))}
                </select>
              )}
              {account ? (
                <p>
                  {account.account} · {profileLabel(device, account.profile)} ·{' '}
                  {r.bound ? '绑定匹配，登录在预演时核对' : '请确认设备和 Profile'}
                </p>
              ) : accounts.length ? (
                '选择本次预演使用的账号。'
              ) : (
                '在目标电脑选择 Ego Profile，并填写小红书个人主页链接中的用户 ID。'
              )}
              {r.browser && (
                <p>
                  隔离页验收 · {r.browser.status === 'done' ? '通过' : '未通过或待完成'} ·{' '}
                  {dateTime(r.browser.updated)}
                </p>
              )}
            </Item>
            <Item
              number={5}
              title="留言任务"
              done={configured[4]}
              action={project && editLink(task ? '编辑任务' : '新建任务', editTask)}
            >
              {tasks.length > 1 && (
                <select
                  aria-label="留言任务"
                  value={task?.id || ''}
                  onChange={(e) => {
                    pickTask(e.target.value)
                    pickAccount('')
                    pickDevice('')
                  }}
                >
                  <option value="">选择留言任务</option>
                  {tasks.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              )}
              {task ? (
                <p>
                  {task.name} · {modeNames[task.mode]} · 每账号目标 {task.limit} 条 · 每篇最多{' '}
                  {Number(task.params.perNoteLimit ?? 50)} 条
                </p>
              ) : (
                '按确认发送数计量。默认每账号目标 100 条，每篇最多 50 条。'
              )}
              <p>仅回复已有评论。同一用户在每篇笔记最多回复一次，跳过已处理笔记。</p>
            </Item>
            <Item
              number={6}
              title="单账号预演"
              done={configured[5]}
              action={
                <Confirm
                  key={[project?.id, task?.id, task?.version, account?.account, device?.id].join('/')}
                  title="下发预演"
                  disabled={!canPreview || busy}
                  action={async () =>
                    canPreview &&
                    task &&
                    device &&
                    account &&
                    command(previewCommand(task, device, account), '已下发单账号预演')
                  }
                >
                  将在 {device?.name} 使用账号 {account?.account} 打开小红书，按任务「{task?.name}
                  」检查登录、搜索和话术选择。不会输入或发送评论。
                </Confirm>
              }
            >
              {last && (
                <p role="status">
                  <a href={'#orders/' + last.id}>查看预演记录</a> · {previewStatus}
                </p>
              )}
              <p>预演不发送评论、不写入已处理笔记。实发需另建执行单并授权。</p>
              {!canPreview && !r.pending && (
                <p className="warn">
                  {!project
                    ? '请先填写项目。'
                    : !task
                      ? '请先创建或选择留言任务。'
                      : !r.keywords.size
                        ? '请补充搜索词。'
                        : !r.replies.length
                          ? '请补充预设话术。'
                          : !r.bound
                            ? '请选择匹配的账号、设备和 Profile。'
                            : problem || r.issue}
                </p>
              )}
            </Item>
          </ol>
        </section>
        <aside className="stack">
          <section className="box pad stack">
            <h3>当前项目</h3>
            <ProjectSelect
              value={project?.id || ''}
              all="准备新项目"
              set={(id) => {
                scope('')
                go('projects', id || 'new', 'prepare')
              }}
            />
            {s.publicDebug && (
              <small>公开测试站。只填写可公开的资料，请勿上传密码、客户名单或内部文件。</small>
            )}
          </section>
          <section className="box pad stack" aria-live="polite">
            <div className="bar">
              <h3>执行环境</h3>
              <b className={ready ? 'check-pass' : 'warn'}>{ready ? '检测通过' : '待检查'}</b>
            </div>
            <Field label="执行电脑">
              <select
                value={device?.id || ''}
                disabled={!!account?.deviceId}
                onChange={(e) => pickDevice(e.target.value)}
              >
                <option value="">选择设备</option>
                {devices.map((d) => (
                  <option value={d.id} key={d.id}>
                    {d.name} · {d.os}
                  </option>
                ))}
              </select>
            </Field>
            {device && (
              <>
                <dl>
                  <dt>客户端</dt>
                  <dd>
                    v{device.version} · {online(device, s.now) ? '在线' : '离线'}
                  </dd>
                  <dt>Ego 浏览器</dt>
                  <dd>{device.profiles.length} 个环境</dd>
                  <dt>Hermes</dt>
                  <dd>{device.env.Hermes || '未检测'}</dd>
                  <dt>WorkBuddy</dt>
                  <dd>{device.env['WorkBuddy 接单'] || '未检测'}</dd>
                  <dt>环境检测</dt>
                  <dd>
                    {env
                      ? (env.status === 'done' ? '通过' : env.status === 'failed' ? '未通过' : '检测中') +
                        ' · ' +
                        dateTime(env.updated)
                      : '暂无记录'}
                  </dd>
                </dl>
                <small>运行根目录由客户端设置。环境检测不核验小红书登录和模型推理。</small>
              </>
            )}
            {(problem || r.issue) && <p className="warn">{problem || r.issue}</p>}
            <button className="btn" onClick={() => go('devices', device?.id)}>
              查看设备与诊断
            </button>
          </section>
        </aside>
      </div>
    </div>
  )
}
