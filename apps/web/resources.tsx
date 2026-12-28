import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { BookOpen, Check, Copy, Download, Monitor, Plus, RefreshCw, ShieldCheck } from 'lucide-react'
import { online, type Asset, type Device, type Doc } from '../../packages/core/model'
import { accountLabel } from './bindings'
import { Diagnostics } from './diagnostics'
import { api } from './api'
import { Confirm, dateTime, Empty, Field, go, Heading, ProjectSelect, Sheet, Submit, time, useApp } from './ui'

function optionalEnvironment(d: Device, name: string, value: string) {
  if (['Hermes','模型接口','DSH 自动调用','招投标研判','WorkBuddy 接单'].includes(name) &&
      /^(仅收单，未调用|未调用|未开启|未接入)$/.test(value)) return true
  if (!['未检测到','已安装 · 未运行'].includes(value)) return false
  return (name==='WorkBuddy' && !d.workbuddy) ||
    ((name==='DSH' || name==='DSH 命令行') && !d.tenderAccess && !d.dshAgent)
}

export function DeviceEnvironment({device}: {device:Device}) {
  const visible:ReactNode[] = [], optional:ReactNode[] = []
  for (const [name,value] of Object.entries(device.env)) {
    const inactive = optionalEnvironment(device,name,value)
    const warn = !inactive && /失败|断开|异常|过期|等待|不可用|未授权|未连接|未启动|未检测到|未运行|未登录|未就绪|未找到|未通过|未绑定|未配对|未知|失效|拒绝|缺失/.test(value)
    const rows = inactive ? optional : visible
    rows.push(<div className="kv-item" key={name}><dt>{name}</dt><dd className={warn?'warn':''}>{value}</dd></div>)
  }
  return <>
    {visible.length>0 && <dl className="kv">{visible}</dl>}
    {optional.length>0 && <details><summary>未使用的可选功能（{optional.length}）</summary><dl className="kv">{optional}</dl></details>}
    {!visible.length && !optional.length && <p>尚未收到环境检查结果</p>}
  </>
}

function CopyValue({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="copy">
      <code>{text}</code>
      <button
        className="icon"
        type="button"
        title="复制"
        aria-label="复制"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text)
            setCopied(true)
            setTimeout(() => setCopied(false), 2000)
          } catch {
            window.prompt('请手动复制', text)
          }
        }}
      >
        {copied ? <Check /> : <Copy />}
      </button>
    </div>
  )
}

export function Downloads() {
  const state = useApp()?.s
  const publicDebug = state?.publicDebug
  const activeComponent = state?.components.find((c) => c.active)
  const [assets, set] = useState<Asset[] | null>(null)
  const [failed, fail] = useState(false),
    [reload, retry] = useState(0)
  useEffect(() => {
    let active = true
    fail(false)
    set(null)
    api<Asset[]>('downloads')
      .then((data) => {
        if (active) set(data)
      })
      .catch(() => {
        if (active) fail(true)
      })
    return () => {
      active = false
    }
  }, [reload])
  return (
    <>
      <Heading title="下载中心" sub="在执行电脑上安装 Beacon 客户端">
        <button className="btn" onClick={() => retry((v) => v + 1)}>
          <RefreshCw />
          刷新清单
        </button>
      </Heading>
      <div className="stack">
        <div className="box pad stack">
          <h2>客户端与运行依赖</h2>
          <p>Windows 请安装 Beacon 和 Ego。根据执行方式选择 DSH、WorkBuddy 或 Hermes。</p>
          {assets?.some(a => a.version.endsWith('-wintest')) && (
            <p>Windows 测试版内置执行组件。升级前请等待队列清空，再从托盘退出 Beacon，安装新版后保留原配对和设置。</p>
          )}
          {activeComponent && <p>使用签名更新的客户端默认组件为 {activeComponent.version}，空闲时自动更新。</p>}
          {assets?.some((a) => a.url.endsWith('-test-mac-arm64.zip')) && (
            <p>Mac 测试版使用独立目录，不需要系统钥匙串。首次使用需连接一次，Hermes 密钥仅在本次启动期间有效。</p>
          )}
          {failed ? (
            <p className="red">无法读取中台下载清单，请稍后刷新。</p>
          ) : !assets ? (
            <p>正在获取可用版本…</p>
          ) : assets.length ? (
            assets.map((a) => (
              <div className="list-line download" key={a.url}>
                <Monitor />
                <div className="grow">
                  <h3>{a.name}</h3>
                  <small>
                    {a.platform} · {a.version} · {a.size > 1073741824 ? (a.size / 1073741824).toFixed(2) + ' GB' : (a.size / 1048576).toFixed(1) + ' MB'}
                  </small>
                  <details>
                    <summary>SHA-256 校验值</summary>
                    <CopyValue text={a.sha256} />
                  </details>
                </div>
                {/^\/[^/]/.test(a.url) && (
                  <a className="primary" href={a.url} download>
                    <Download />
                    下载
                  </a>
                )}
              </div>
            ))
          ) : (
            <p>中台尚未发布安装包。</p>
          )}
        </div>
        <div className="box pad stack">
          <h2>接入一台新设备</h2>
          <div className="instruction">
            <b>1</b>
            <div>
              <h3>在执行电脑上启动客户端</h3>
              <p>复制下面的中台地址，粘贴到客户端并连接。</p>
              <CopyValue text={location.origin} />
              {['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname) && (
                <small>当前为本机地址。其他电脑请使用可访问的中台地址。</small>
              )}
            </div>
          </div>
          <div className="instruction">
            <b>2</b>
            <div>
              <h3>{publicDebug ? '查看已连接的电脑' : '核对设备短码'}</h3>
              <p>
                {publicDebug
                  ? '点击客户端的「申请连接」，等待几秒即可在「设备」中查看这台电脑。测试站自动接入，无需核对短码。'
                  : '打开中台「设备」，核对电脑名称和客户端显示的六位短码，再确认授权。'}
              </p>
            </div>
          </div>
          <div className="instruction">
            <b>3</b>
            <div>
              <h3>在 Ego 中登录业务账号</h3>
              <p>完成 ego lite 首次引导，在指定 Profile 登录平台。在客户端点击「重新检测」。猎聘账号请在「运行环境 → 管理猎聘账号与 Profile」核验，再到中台项目选择「客户端猎聘绑定」。其他平台按项目提示填写账号。</p>
            </div>
          </div>
          <div className="instruction">
            <b>4</b>
            <div>
              <h3>选择执行方式</h3>
              <p>在支持 2.0 的客户端核对设备、项目目录和智能体连接器。</p>
              <p><b>招投标线索收集</b>　使用支持不定额回传的 Windows 测试版，在收件箱复制本任务 MCP 配置。外部 Agent 领取后自主调查，按表单回传公开资料。无需 Ego、DSH 或平台账号。</p>
              <p><b>WorkBuddy 桌面版</b>　在客户端「运行设置」点「接入 WorkBuddy」，再刷新 WorkBuddy 的 MCP 连接器或重启应用。点「复制接单指令」，发给 WorkBuddy 新会话。在对应项目目录使用通用工具领取已下发任务。</p>
              <p><b>Hermes</b>　在 Hermes 选择模型、开启 API Server 并启动网关。在客户端「运行设置」填写本机 API 地址、API_SERVER_KEY 和 Bot 名称。默认 Bot 为 default，多个名称用逗号分开。</p>
              <CopyValue text="http://127.0.0.1:8642" />
            </div>
          </div>
          <div className="instruction">
            <b>5</b>
            <div>
              <h3>配置项目和任务</h3>
              <p>在「任务与模板」选择项目和模板，再从「今日」新建执行单。抖音和小红书留言需单独授权。</p>
            </div>
          </div>
          <div className="tools">
            <a href="#devices" className="btn">
              前往设备管理
            </a>
          </div>
        </div>
      </div>
    </>
  )
}

export function Devices() {
  const { s, route, command, busy, refresh } = useApp()
  const [editing, set] = useState<Device | null>(null)
  const [q, query] = useState('')
  const list = s.devices.filter((d) => (d.name + d.group + d.os).toLowerCase().includes(q.trim().toLowerCase()))
  const d = list.find((d) => d.id === route.id) || list[0]
  const pending = s.pending.filter((p) => p.expires > s.now)
  const work = s.orders.filter((o) => o.deviceId === d?.id && ['running', 'waiting', 'paused'].includes(o.status))
  return (
    <>
      <Heading
        title="设备"
        sub={
          s.devices.filter((x) => online(x, s.now)).length +
          ' / ' +
          s.devices.length +
          ' 台在线 · ' +
          (s.publicDebug ? '新设备自动接入' : pending.length + ' 台待授权')
        }
      >
        <button className="btn" disabled={busy} onClick={refresh}>
          <RefreshCw />
          刷新
        </button>
        <button className="primary" onClick={() => go('downloads')}>
          <Download />
          下载客户端
        </button>
      </Heading>
      <div className="stack">
        {!s.publicDebug && !!pending.length && (
          <div className="box pad stack">
            <h3>待授权设备</h3>
            {pending.map((p) => (
              <div className="bar" key={p.id}>
                <div>
                  <b>
                    {p.name} · {p.os}
                  </b>
                  <p>请核对客户端短码，{time(p.expires)} 前有效</p>
                </div>
                <code className="pair-code">{p.code}</code>
                <div className="tools">
                  <button
                    className="btn"
                    disabled={busy}
                    onClick={() => command({ op: 'reject', id: p.id }, '已拒绝设备接入')}
                  >
                    拒绝
                  </button>
                  <Confirm
                    title="授权接入"
                    label="核对短码"
                    action={() => command({ op: 'approve', id: p.id }, '已授权，等待客户端连接')}
                  >
                    <div className="stack">
                      <p>
                        {p.name} · {p.os}
                      </p>
                      <code className="pair-code">{p.code}</code>
                      <p>仅当你正在连接此电脑，且客户端显示相同的六位短码时确认。接入后，该设备可按配置领取工作。</p>
                    </div>
                  </Confirm>
                </div>
              </div>
            ))}
          </div>
        )}
        <div className="split">
          <div className="panel-list">
            <input
              type="search"
              value={q}
              onChange={(e) => query(e.target.value)}
              placeholder="搜索设备、系统或分组"
              aria-label="搜索设备"
            />
            {list.map((x) => (
              <button key={x.id} aria-pressed={x.id === d?.id} onClick={() => go('devices', x.id)}>
                <Monitor />
                <div>
                  <b>{x.name}</b>
                  <small>
                    <i className={'pilot ' + (online(x, s.now) ? 'on' : '')} />{' '}
                    {online(x, s.now) ? '在线' : !x.lastSeen ? '等待连接' : '离线'} · {x.os}
                  </small>
                </div>
              </button>
            ))}
          </div>
          {!d ? (
            <Empty action={!q && <a href="#downloads">查看接入步骤</a>}>
              {q ? '没有匹配的设备' : '请在执行电脑上连接中台，设备会显示在这里。'}
            </Empty>
          ) : (
            <div className="box pad stack">
              <div className="bar">
                <div>
                  <h2>{d.name}</h2>
                  <p>
                    {d.os} · {d.version} · {d.taskProtocol===2?"支持 2.0 领单":"仅兼容连接，升级后可领单"} · {d.lastSeen ? dateTime(d.lastSeen) + ' 上报' : '等待首次上报'}
                  </p>
                </div>
                <div className="tools">
                  <button
                    className="btn"
                    disabled={busy}
                    onClick={() =>
                      command({ op: 'device', id: d.id, paused: !d.paused }, d.paused ? '已恢复接单' : '已暂停接收新单')
                    }
                  >
                    {d.paused ? '恢复接单' : '暂停接新单'}
                  </button>
                  <button className="btn" onClick={() => set(d)}>
                    编辑设备
                  </button>
                </div>
              </div>
              <hr />
              <Diagnostics key={d.id} device={d} />
              <hr />
              <h3>设备配置</h3>
              <dl className="kv">
                <dt>分组</dt>
                <dd>{d.group || '未分组'}</dd>
                <dt>正在执行</dt>
                <dd>
                  {work.filter((o) => o.status === 'running').length} 单
                  {d.paused ? ' · 已暂停接单' : ''}
                </dd>
                <dt>组件</dt>
                <dd>
                  {d.component || '未指定'} · {d.autoUpdate ? d.windowsTest ? '随安装包更新' : '自动更新' : '锁定版本'}
                </dd>
                <dt>Hermes 实例</dt>
                <dd>{d.bots.join('、') || '未报告'}</dd>
                <dt>Profile 数量</dt>
                <dd>{d.profiles.length}</dd>
              </dl>
              <hr />
              <h3>运行环境</h3>
              <DeviceEnvironment device={d} />
              {d.env.WorkBuddy && !d.workbuddy && <p><a href="#downloads">查看 WorkBuddy 接入步骤</a></p>}
              <h3>当前执行单</h3>
              {work.map((o) => (
                <div key={o.id}>
                  <a href={'#orders/' + o.id}>
                    {o.project.name} · {o.task.name} · {accountLabel(s.devices, o.account)}
                  </a>
                  <p>{o.message}</p>
                </div>
              ))}
              {!work.length && <p>暂无执行单</p>}
            </div>
          )}
        </div>
      </div>
      {editing && <DeviceForm d={editing} close={() => set(null)} />}
    </>
  )
}
function DeviceForm({ d, close }: { d: Device; close: () => void }) {
  const { s, command } = useApp()
  const [auto, set] = useState(d.autoUpdate)
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const fd = new FormData(e.currentTarget)
    if (
      await command({
        op: 'device',
        id: d.id,
        name: fd.get('name'),
        group: fd.get('group'),
        autoUpdate: auto,
        component: auto ? undefined : fd.get('component'),
      })
    )
      close()
  }
  return (
    <Sheet title="编辑设备" close={close}>
      <form onSubmit={submit}>
        <div className="pad stack">
          <Field label="设备名称">
            <input name="name" defaultValue={d.name} required maxLength={120} />
          </Field>
          <Field label="分组">
            <input name="group" defaultValue={d.group} maxLength={60} />
          </Field>
          <label className="check">
            <input type="checkbox" checked={auto} onChange={(e) => set(e.target.checked)} />
            {d.windowsTest ? '使用 Windows 测试版内置组件' : '自动跟随默认组件版本'}
          </label>
          {!auto && (
            <Field label="锁定组件版本">
              <select name="component" required defaultValue={d.component}>
                <option value="">选择版本</option>
                {s.components.filter(c => !c.windowsTest || (d.windowsTest && c.version === d.version)).map((c) => (
                  <option key={c.version}>{c.version}</option>
                ))}
              </select>
            </Field>
          )}
        </div>
        <Submit cancel={close}>保存设备</Submit>
      </form>
    </Sheet>
  )
}

export function Components() {
  const { s, command } = useApp()
  const [current, set] = useState('')
  const c = s.components.find((c) => c.version === current) || s.components.find((c) => c.active) || s.components[0]
  const devices = s.devices.filter(d => d.autoUpdate && (c?.windowsTest
    ? d.windowsTest && d.version === c.version : !d.windowsTest))
  return (
    <>
      <Heading title="组件库" sub="Windows 测试版随安装包更新。其他客户端使用签名组件，已下发的执行单保留原版本">
        <a className="btn" href="/beacon-agent.txt" target="_blank" rel="noreferrer">
          <ShieldCheck />
          签名版验证指令
        </a>
      </Heading>
      {!c ? (
        <Empty>还没有可用的组件版本。发布组件后刷新查看。</Empty>
      ) : (
        <div className="split">
          <div className="panel-list">
            {s.components.map((x) => (
              <button key={x.version} aria-pressed={x.version === c.version} onClick={() => set(x.version)}>
                <ShieldCheck />
                <div>
                  <b>
                    v{x.version} {x.windowsTest ? ' · Windows 内置' : x.active ? ' · 默认' : ''}
                  </b>
                  <small>{dateTime(x.published)} 发布</small>
                </div>
              </button>
            ))}
          </div>
          <div className="box pad stack">
            <div className="bar">
              <h2>组件包 v{c.version}</h2>
              {!c.active && !c.windowsTest && (
                <Confirm
                  title="切换默认版本"
                  action={() => command({ op: 'component', version: c.version }, '已切换默认版本')}
                >
                  新执行单将使用 v{c.version}，影响 {devices.length} 台自动更新的设备。锁定版本的设备保持不变。
                </Confirm>
              )}
            </div>
            {c.windowsTest && <p>仅随 Windows 测试安装包提供。<a href="#downloads">前往下载中心</a></p>}
            <h3>{c.windowsTest ? '使用此安装包的设备' : '自动更新设备'}</h3>
            <div className="tools">
              {devices.map((d) => (
                <a key={d.id} href={'#devices/' + d.id}>
                  {d.name}
                </a>
              ))}
              {!devices.length && <p>暂无关联设备</p>}
            </div>
            <h3>文件清单 · {c.files.length}</h3>
            <div className="file-list">
              {c.files.map((f) => (
                <code key={f}>{f}</code>
              ))}
            </div>
          </div>
        </div>
      )}
    </>
  )
}

export function Knowledge() {
  const { s, projectId, route, command } = useApp()
  const area = route.tab === 'global' ? '' : route.tab || projectId || ''
  const [q, search] = useState('')
  const [version, pick] = useState<number>()
  const list = s.documents.filter(
    (v, i) =>
      s.documents.findIndex((d) => d.id === v.id) === i && v.projectId === area && (v.title + v.body).includes(q),
  )
  const latest = list.find((d) => d.id === route.id) || list[0]
  const versions = s.documents.filter((d) => d.id === latest?.id)
  const doc = versions.find((d) => d.version === version) || latest
  const [editing, edit] = useState<Doc | null>(null)
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const fd = new FormData(e.currentTarget)
    const next = await command(
      { op: 'doc', doc: { ...editing, title: fd.get('title'), body: fd.get('body') } },
      '新版本已保存',
    )
    if (next) {
      edit(null)
      pick(undefined)
      search('')
      go('knowledge', next.documents[0].id, area || 'global')
    }
  }
  return (
    <>
      <Heading title="知识库" sub="全局资料与项目资料分开维护，编辑会保留历史版本">
        <button
          className="primary"
          onClick={() => edit({ id: '', title: '', body: '', projectId: area, version: 0, updated: 0 })}
        >
          <Plus />
          新建文档
        </button>
      </Heading>
      <div className="split">
        <div className="panel-list">
          <ProjectSelect
            all="全局知识库"
            value={area}
            set={(id) => {
              pick(undefined)
              go('knowledge', '', id || 'global')
            }}
          />
          <input
            aria-label="搜索资料"
            placeholder="按标题或正文搜索"
            value={q}
            onChange={(e) => search(e.target.value)}
          />
          {list.map((d) => (
            <button
              key={d.id}
              aria-pressed={d.id === doc?.id}
              onClick={() => {
                pick(undefined)
                go('knowledge', d.id, area || 'global')
              }}
            >
              <BookOpen />
              <div>
                <b>{d.title}</b>
                <small>
                  v{d.version} · {dateTime(d.updated)}
                </small>
              </div>
            </button>
          ))}
        </div>
        {doc ? (
          <article className="box pad stack">
            <div className="bar">
              <h2>{doc.title}</h2>
              <div className="tools">
                <select aria-label="历史版本" value={doc.version} onChange={(e) => pick(Number(e.target.value))}>
                  {versions.map((v) => (
                    <option key={v.version} value={v.version}>
                      v{v.version} · {dateTime(v.updated)}
                    </option>
                  ))}
                </select>
                <button className="btn" onClick={() => edit(doc)}>
                  {doc === latest ? '编辑' : '以此版本编辑'}
                </button>
              </div>
            </div>
            <hr />
            <pre>{doc.body}</pre>
          </article>
        ) : (
          <Empty>{q ? '没有匹配的资料' : '新建文档，保存业务介绍、操作规范或项目资料。'}</Empty>
        )}
      </div>
      {editing && (
        <Sheet title={editing.id ? '编辑文档' : '新建文档'} close={() => edit(null)}>
          <form onSubmit={submit}>
            <div className="pad stack">
              <p>保存至 {s.projects.find((p) => p.id === editing.projectId)?.name || '全局知识库'}</p>
              <Field label="标题">
                <input name="title" required maxLength={120} defaultValue={editing.title} />
              </Field>
              <Field label="正文（Markdown）">
                <textarea name="body" rows={18} required maxLength={100000} defaultValue={editing.body} />
              </Field>
            </div>
            <Submit cancel={() => edit(null)}>保存文档</Submit>
          </form>
        </Sheet>
      )}
    </>
  )
}

export function Preferences() {
  const { s, command, notify, busy } = useApp()
  const [target, choose] = useState(s.syncTarget),
    [secret, setSecret] = useState('')
  const failures = s.leads.filter((l) => l.sync === 'failed').length
  async function sync(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const el = e.currentTarget
    if (await command({ op: 'sync', target, url: new FormData(el).get('url') || '' }, '已更新同步目标')) el.reset()
  }
  return (
    <>
      <Heading title="设置" sub="配置线索同步和管理 MCP" />
      <div className="detail-grid">
        <form className="box stack pad" onSubmit={sync}>
          <h2>线索同步</h2>
          <p>
            全部项目 · 当前目标为{s.syncTarget || '未配置'} · {s.leads.filter((l) => l.sync === 'synced').length}{' '}
            条已同步 · {failures} 条失败
          </p>
          <Field label="同步目标">
            <select value={target} onChange={(e) => choose(e.target.value)}>
              <option value="">关闭同步</option>
              <option>飞书</option>
              <option>腾讯文档</option>
            </select>
          </Field>
          {target && (
            <Field label="自动化 Webhook 地址" hint="仅使用对应平台的 HTTPS 地址。保存后不回显。">
              <input type="url" name="url" required autoComplete="off" placeholder="https://" />
            </Field>
          )}
          <p>{target ? '保存后，中台将把各项目待同步的线索发送至此目标。' : '关闭后不再向外部文档发送新线索。'}</p>
          <div className="tools">
            <button className="primary" disabled={busy}>
              保存同步设置
            </button>
            {!!failures && !!s.syncTarget && (
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => command({ op: 'retrySync' }, '已重新排队')}
              >
                重试失败记录
              </button>
            )}
          </div>
        </form>
        <div className="box pad stack">
          <h2>管理 MCP</h2>
          <CopyValue text={location.origin + '/mcp'} />
          <p>
            {s.publicDebug
              ? '测试站允许 Hermes 直接连接此地址，无需密钥。发布签名组件时才需要测试密钥。'
              : '管理密钥用于授权外部 Agent 访问中台，请妥善保存。'}
          </p>
          <Confirm
            title={s.publicDebug ? '生成测试密钥' : '生成新密钥'}
            danger
            action={async () => {
              try {
                const data = await api<{ token: string }>('key', {})
                setSecret(data.token)
                return true
              } catch {
                notify('密钥生成失败，请检查中台连接和权限')
                return false
              }
            }}
          >
            旧密钥将立即失效。新密钥只会显示一次，请及时保存。
          </Confirm>
        </div>
      </div>
      {!!secret && (
        <Sheet compact title="新密钥仅显示一次" close={() => setSecret('')}>
          <div className="pad stack">
            <CopyValue text={secret} />
            <button className="btn" onClick={() => setSecret('')}>
              已保存，关闭
            </button>
          </div>
        </Sheet>
      )}
    </>
  )
}
