import { useState, type ReactNode } from 'react'
import { Check, ChevronLeft } from 'lucide-react'
import { online, profileLabel, dyPerWorkDefault } from '../../packages/core/model'
import { acquisitionSetup } from '../../packages/core/acquisition'
import { AcquisitionGuide } from './acquisition-guide'
import { GuideLinks } from './operation-guide'
import { Field, go, Heading, executorLabel, useApp } from './ui'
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

export function AcquisitionStart() {
  const { s, route, edit, scope, problem } = useApp()
  const dyDm = route.tab === 'prepare-dy-dm'
  const dy = route.tab === 'prepare-dy' || dyDm
  const dm = route.tab === 'prepare-dm' || dyDm
  const site = dy ? '抖音' : '小红书'
  const kind = dyDm ? 'dy_comment_dm' : dy ? 'dy_comment' : dm ? 'xhs_comment_dm' : 'xhs_leads'
  const projects = s.projects.filter((p) => p.purpose === 'acquisition')
  const project = projects.find((p) => p.id === route.id)
  const [tid, pickTask] = useState('')
  const [uid, pickAccount] = useState('')
  const [did, pickDevice] = useState('')
  const r = acquisitionSetup(s, project, tid, uid, did, kind)
  const { tasks, task, accounts, account, devices, device, steps } = r
  const ready = !!device && !r.issue && !problem
  const docs = r.docCount ? ' · ' + r.docCount + ' 份补充资料' : ''
  const editProject = (focus: 'name' | 'description' | 'keywords' | 'dyReplies' | 'accounts') =>
    edit({ type: 'project', id: project?.id, kind, prepare: project ? focus : 'name' })
  const editTask = () =>
    edit({
      type: 'task', kind, id: task?.id, projectId: project?.id, prepare: 'task',
      accountIds: !task && account ? [account.account] : undefined,
    })
  const editLink = (title: string, action: () => void) => (
    <button className="link" onClick={action}>
      {title}
    </button>
  )
  if (route.id && route.id !== 'new' && !project)
    return (
      <div className="box pad stack">
        <h2>此引导仅适用于获客项目</h2>
        <p>请在项目里确认类型。信息检索、人才沟通等项目沿用各自的配置。</p>
        <div>
          <button className="btn" onClick={() => go('projects', route.id)}>
            返回项目
          </button>
        </div>
      </div>
    )
  return (
    <div className="xhs-start">
      <Heading
        title={project ? '获客项目配置' : 'AI 引导创建获客项目'}
        sub={site + (dm ? '评论区私信' : '评论区留言') + ' · 可用 AI 引导或手动填写。保存任务后不会自动发送。'}
      >
        <select aria-label="获客任务类型" value={route.tab}
          onChange={e => go('projects', project?.id || 'new', e.target.value)}>
          <option value="prepare">小红书</option>
          <option value="prepare-dm">小红书 · 评论区私信</option>
          <option value="prepare-dy">抖音</option>
          <option value="prepare-dy-dm">抖音 · 评论区私信</option>
        </select>
        <button className="btn" onClick={() => go('projects', project?.id)}>
          <ChevronLeft />
          返回项目
        </button>
      </Heading>
      <div className="launch-grid">
        <section className="box launch-steps">
          <div className="bar pad">
            <h2>{project?.name || '新项目'}</h2>
            <small>{Object.values(steps).filter(Boolean).length} / 5 项完成</small>
          </div>
          <ol>
            <Item
              number={1}
              title="项目资料"
              done={steps.brief}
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
                : '写明业务和服务地区。没有人群限制可填「不限」，资料可以分次保存。'}
              <details>
                <summary>查看资料提纲</summary>
                <p>业务与地区 · 服务内容、适用城市、线上或线下。</p>
                <p>目标用户 · {dy ? '可服务的人群，以及需要跳过的需求。' : '包括相关兴趣、相邻需求和代人咨询的人群。'}</p>
                <p>内容来源 · 同行名称、行业常用词、咨询或求助的常见表达。</p>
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
              title={dy ? '搜索词与作品来源' : '搜索词与笔记来源'}
              done={steps.keywords}
              action={project && editLink('编辑搜索词', () => editProject('keywords'))}
            >
              {r.keywords.size ? (
                <p>
                  {[...r.keywords].slice(0, 4).join('、')} · 共 {r.keywords.size} 个词
                </p>
              ) : (
                '从地区、业务名称、同行称呼和客户常用问法中选词。'
              )}
              <p>{dy ? '在相关视频、图文和同行作品下查找明确需求。任务搜索词为起点，明确限定时仅查指定范围。'
                : '先看综合排序，优先同行笔记和求助帖，合适的笔记不足时切换排序。'}</p>
            </Item>
            {kind === 'dy_comment' ? (
              <Item
                number={3}
                title={site + '回复话术'}
                done={steps.replies}
                action={project && editLink('维护话术', () => editProject('dyReplies'))}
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
                  '按常见需求准备已确认的抖音短回复，每行一条。'
                )}
                <p>模型只选编号，按原文回复。</p>
              </Item>
            ) : (
              <Item number={3} title={dm ? 'AI 现场生成私信' : 'AI 现场生成回复'} done={steps.replies}>
                <p>AI 根据项目资料、笔记和评论上下文现场生成{dm ? '私信' : '回复'}，不再使用固定话术模板。</p>
                <p>{dm ? '同行评论不发私信；' + (dy ? '每个作品最多 ' + dyPerWorkDefault + ' 条' : '每篇最多 3 条') + '，同一用户只私信一次。'
                  : '同行评论不回复；每篇最多 3 条，同一用户每篇最多回复一次。'}</p>
              </Item>
            )}
            <Item
              number={4}
              title={site + '账号与浏览器'}
              done={steps.account}
              action={project && editLink('配置账号', () => editProject('accounts'))}
            >
              {(accounts.length > 1 || (accounts.length === 1 && !account)) && (
                <select
                  aria-label={site + '账号'}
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
                  {steps.account ? '配置匹配，执行时核对登录身份' : '请核对主页用户 ID、设备和 Profile'}
                </p>
              ) : accounts.length ? (
                '选择要核对的账号。'
              ) : r.staleTask && project?.accounts.some(a => a.platform === site) ? (
                '项目已有' + site + '账号，请在留言任务中重新选择。'
              ) : (
                '选择已登录的 Ego Profile，粘贴' + site + '个人主页链接或用户 ID。'
              )}
            </Item>
            <Item
              number={5}
              title={dm ? '私信任务' : '留言任务'}
              done={steps.task}
              action={project && editLink(task ? '编辑任务' : '新建任务', editTask)}
            >
              {(tasks.length > 1 || (tasks.length === 1 && !task)) && (
                <select
                  aria-label={dm ? '私信任务' : '留言任务'}
                  value={task?.id || ''}
                  onChange={(e) => {
                    pickTask(e.target.value)
                    pickAccount('')
                    pickDevice('')
                  }}
                >
                  <option value="">{dm ? '选择私信任务' : '选择留言任务'}</option>
                  {tasks.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              )}
              {task ? (
                <p>
                  {task.name} · {s.deliveryOnly ? '仅下发到客户端' : executorLabel(task)} · 每账号目标 {task.limit} 条 · {dy ? '每个作品' : '每篇'}最多{' '}
                  {dy ? Number(task.params.perNoteLimit ?? dyPerWorkDefault) : Math.min(3, Number(task.params.perNoteLimit ?? 3))} 条
                </p>
              ) : (
                dy ? '按确认发送数计量。默认每账号目标 10 条，每个作品最多 ' + dyPerWorkDefault + ' 条。'
                  : dm
                    ? '按确认发送数计量。默认每账号目标 100 条，每篇最多 3 条；私信由 AI 现场生成，同行评论不发。'
                    : '按确认发送数计量。默认每账号目标 100 条，每篇最多 3 条；回复由 AI 现场生成，同行评论不回复。'
              )}
              {r.staleTask && <p className="warn">原任务账号已移除或更名，请编辑任务重新选择。</p>}
              {kind === 'dy_comment' ? <p>只回复需求明确的已有评论，同一作品下每人最多一次。不发一级评论或私信。
                <GuideLinks projectId={project?.id || 'new'} /></p>
                : dm
                  ? dy
                    ? <p>点击评论区目标用户头像进入主页后发送私信，不发评论、不关注；同一用户只私信一次，跳过已处理作品。</p>
                    : <p>点击评论区目标用户头像进入主页后先核对关注状态：已关注仅接续本单已确认新增关注的待发首信，其他跳过。未关注先关注并回读确认后再发送私信；不发评论，同一用户只私信一次，跳过已处理笔记。</p>
                  : <p>仅回复已有评论。同一用户在每篇笔记最多回复一次，跳过已处理笔记。</p>}
            </Item>
          </ol>
        </section>
        <aside className="stack">
          <section className="box pad stack">
            <h3>获客项目</h3>
            <select
              aria-label="获客项目"
              value={project?.id || ''}
              onChange={(e) => {
                scope('')
                go('projects', e.target.value || 'new', route.tab)
              }}
            >
              <option value="">新建获客项目</option>
              {projects.map((p) => (
                <option value={p.id} key={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <AcquisitionGuide projectId={project?.id} dy={dy} dm={dm} />
            {s.publicDebug && (
              <small>公开测试站。只填写可公开的资料，请勿上传密码、客户名单或内部文件。</small>
            )}
          </section>
          <section className="box pad stack" aria-live="polite">
            <div className="bar">
              <h3>执行环境</h3>
              <b className={ready ? 'check-pass' : 'warn'}>{ready ? '设备可用' : device ? '暂不可用' : '未选择'}</b>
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
                  <dt>DSH</dt>
                  <dd>{device.env.DSH || '未检测'}</dd>
                  {device.env['DSH 命令行'] && <><dt>DSH 命令行</dt><dd>{device.env['DSH 命令行']}</dd></>}
                  {device.env['DSH 自动调用'] && <><dt>DSH 自动调用</dt><dd>
                    {device.dshModels?.length ? device.dshModels.length + ' 个模型' + (device.dshDefault ? ' · 默认 ' + device.dshDefault : '') : device.env['DSH 自动调用']}
                  </dd></>}
                  <dt>WorkBuddy</dt>
                  <dd>{device.env.WorkBuddy || '未检测'}</dd>
                  <dt>WorkBuddy 接单</dt>
                  <dd>{device.env['WorkBuddy 接单'] || '未检测'}</dd>
                  <dt>工作根目录</dt>
                  <dd>{device.env['工作根目录'] || '未检测'}</dd>
                </dl>
                <small>运行根目录由客户端设置。此处仅显示设备上报的状态。</small>
              </>
            )}
            {(problem || r.issue) && <p className="warn">{problem || r.issue}</p>}
            <button className="btn" onClick={() => go('devices', device?.id)}>
              查看设备
            </button>
          </section>
        </aside>
      </div>
    </div>
  )
}
