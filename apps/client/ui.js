const get = (id) => document.getElementById(id)
const label = (id, text) => (get(id).textContent = text)
const el = (tag, text, cls = '') => {
  const item = document.createElement(tag)
  item.textContent = text
  item.className = cls
  return item
}
let current, copiedAttempt, profileKey, profileAction
const phases = { claimed:'已领取 · 待开始', running:'执行中', blocked:'等待处理', ready:'待提交报告',
  done:'本轮完成', finished:'主动结束', failed:'异常中断', paused:'已暂停', stopped:'已停止' }
let progressId
get('manualSetup').onclick = async () => {
  if (await act('manual-setup')) label('manualHint', '已接入，重新打开 DSH 后生效')
}
function progressText(item) {
  const m = item.manual
  return [item.name, goalText(item), '单号 ' + item.workspace.orderId, '项目目录 ' + item.projectDir,
    ...(m ? [phases[m.phase] + (item.collection ? '' : ' · 第 ' + (m.step + 1) + ' 步') + ' · ' + new Date(m.updated).toLocaleString('zh-CN'),
      m.message, Object.entries(m.stats).map(([k, v]) => k + ' ' + v).join('　')] : ['已送达，等待项目对话领取'])].join('\n\n')
}
function goalText(item) {
  const { goal, manual: m } = item
  if (item.collection) return (m ? m.agent + ' · ' : '') + '回传 ' + (m?.stats.read || 0) +
    ' 份来源 · 新增 ' + (m?.stats.leads || 0) + ' 条 · 重复发现 ' + (m?.stats.duplicates || 0) +
    ' 条 · 待核实 ' + (m?.stats.incomplete || 0) + ' 条'
  if (!goal) return ''
  return '第 ' + item.round + ' 轮' + (m ? ' · ' + (m.agent || 'DSH') + ' · 本轮新增 ' + (goal.completed - m.base) : '') +
    ' · 累计 ' + goal.completed + '/' + goal.target + ' · 剩余 ' + goal.remaining
}
get('manageProfiles').onclick = () => get('profilesDialog').showModal()
async function manageProfile(action, id) {
  if (profileAction || current.profileBusy) return
  profileAction = action
  for (const button of get('profileRows').querySelectorAll('button')) button.disabled = true
  if (action === 'profile-check') label('profileState', '正在核验 ' + id + '…')
  const ok = await act(action, id)
  const error = ok ? '' : get('profileState').textContent
  profileAction = undefined
  profileKey = undefined
  profileRows(current)
  if (error) label('profileState', error)
}
function profileRows(d) {
  const key = JSON.stringify([d.env.profiles, d.env.profileNames, d.localLinks, d.profileBusy, d.profileStatus])
  if (key === profileKey) return
  profileKey = key
  const rows = [...new Set([...d.env.profiles, ...d.localLinks.map(row => row.profile)])]
  label('profileState', d.profileStatus || (rows.length ? '' : '未检测到 Profile，请启动 Ego 后重新检测。'))
  const busy = !!profileAction || d.profileBusy
  get('profileRows').replaceChildren(...rows.map(id => {
    const saved = d.localLinks.find(row => row.profile === id)
    const found = d.env.profiles.includes(id)
    const row = el('div', '', 'item')
    const bar = el('div', '', 'bar')
    const name = d.env.profileNames?.[id]
    const title = name && name !== id ? name + '（' + id + '）' : id
    const status = !found ? 'unavailable' : saved?.status || 'new'
    const statuses = { verified: '已核验', changed: '账号已变化', unavailable: '暂不可用', new: '未绑定' }
    row.setAttribute('role', 'group')
    row.setAttribute('aria-label', title)
    bar.append(el('b', title), el('span', statuses[status], 'profile-status ' + status), el('span', '', 'grow'))
    const check = el('button', saved ? '重新核验' : '核验并绑定', saved ? 'text' : '')
    check.disabled = !found || busy
    check.onclick = () => manageProfile('profile-check', id)
    bar.append(check)
    if (saved) {
      const remove = el('button', '解除', 'text unbind')
      remove.disabled = busy
      remove.onclick = () => manageProfile('profile-remove', id)
      bar.append(remove)
    }
    row.append(bar)
    if (saved) {
      const when = saved.checkedAt ? new Date(saved.checkedAt).toLocaleString('zh-CN', {
        month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
      }) : '尚未回报'
      row.append(el('p', (status === 'verified' ? '本机绑定 · ' : '原绑定 · ') + saved.display + '　上次核验 ' + when + ' · ' + saved.jobs + ' 岗'))
    }
    if (!found) row.append(el('p', 'Ego 未报告此 Profile，已停用。请重新检测运行环境。', 'profile-warning'))
    else if (status === 'changed') row.append(el('p', '原绑定已停用。请核对登录身份，换号时先解除原绑定。', 'profile-warning'))
    else if (status === 'unavailable') row.append(el('p', '请检查本机登录状态后重新核验。', 'profile-warning'))
    return row
  }))
}
function renderDsh(d, reset = false) {
  const f = get('options').elements
  const { models, preferred, status } = d.dsh
  const projects = d.tenderProjects || []
  const list = get('tenderProjects')
  const projectKey = JSON.stringify(projects)
  if (reset || list.dataset.key !== projectKey) {
    const saved = reset ? d.tenderAccess?.projects || [] : [...list.querySelectorAll(':checked')].map(n => n.value)
    list.dataset.key = projectKey
    list.replaceChildren(...projects.map(p => {
      const row = el('label', ' ' + p.name + ' · ' + p.id.slice(0, 8))
      const input = el('input', '')
      input.type = 'checkbox'
      input.name = 'tenderProject'
      input.value = p.id
      input.checked = saved.includes(p.id)
      row.prepend(input)
      return row
    }))
    if (!projects.length) list.append(el('p', '连接中台后，可在这里选择已有客户项目。'))
  }
  const tender = (!reset && f.tenderModel.value) || d.tenderAccess?.model || preferred || models[0] || ''
  const tenderKey = JSON.stringify([tender, models])
  if (reset || f.tenderModel.dataset.key !== tenderKey) {
    f.tenderModel.dataset.key = tenderKey
    const options = models.map(id => new Option(id, id))
    if (tender && !models.includes(tender)) options.unshift(new Option(tender + '（不可用）', tender))
    if (!options.length) options.push(new Option('暂无可选模型', ''))
    f.tenderModel.replaceChildren(...options)
    f.tenderModel.value = tender
  }
  label('tenderState', status)
  if (reset) f.dshAuto.checked = !!d.dshDefault
  const value = (!reset && f.dshModel.value) || d.dshDefault || preferred || models[0] || ''
  const stale = value && !models.includes(value)
  const key = JSON.stringify([models, value, preferred])
  if (reset || f.dshModel.dataset.key !== key) {
    f.dshModel.dataset.key = key
    const options = models.map(id => new Option(id + (id === preferred ? '（DSH 默认）' : ''), id))
    if (stale) options.unshift(new Option(value + '（不可用）', value))
    if (!options.length) options.push(new Option('暂无可选模型', ''))
    f.dshModel.replaceChildren(...options)
    f.dshModel.value = value
  }
  label('dshState', status + (stale ? ' · 原模型已不可用，请重新选择' : ''))
  f.dshAuto.disabled = !models.length && !f.dshAuto.checked
  f.dshModel.disabled = !models.length && !value
}
function render(d) {
  if (!current) get('url').value = d.url
  current = d
  if (get('settings').open) renderDsh(d)
  profileRows(d)
  label('name', d.name)
  label('queueTitle', d.deliveryOnly ? '任务收件箱' : '本机队列')
  label('jobTitle', d.deliveryOnly ? '中台下发的任务' : '执行任务')
  get('deliveryHelp').hidden = get('deliverySettings').hidden = !d.deliveryOnly
  get('manualSetup').hidden = !d.windowsTest || d.manualLinked
  if (d.manualLinked && !get('manualHint').textContent) label('manualHint', 'DSH 已配置 · 在 DSH 中说“查看 Beacon 待领取任务”')
  get('dshSettings').hidden = get('buddySettings').hidden = d.deliveryOnly
  label('version', (d.windowsTest ? 'Windows 测试版 · ' : '') + 'v' + d.version)
  get('macTest').hidden = !d.macTest
  label('buddyState', (d.env.env.WorkBuddy || '正在检测') + ' · ' + d.buddyStatus)
  label('buddyToggle', d.workbuddy ? '断开接入' : '接入 WorkBuddy')
  get('buddyCopy').hidden = !d.workbuddy
  label(
    'buddyGuide',
    d.workbuddy
      ? '请在 WorkBuddy 中刷新连接器或重启应用，再把接单指令发给新会话。接单期间会收到任务相关的业务数据。'
      : '接入时仅向本机 WorkBuddy 的 mcp.json 添加 beacon-local 连接器。',
  )
  const online = d.lastSeen && Date.now() - d.lastSeen < 30000
  label('sync', d.message + (online ? ' · ' + new Date(d.lastSeen).toLocaleTimeString('zh-CN') : ''))
  get('sync').className = online ? 'online' : ''
  get('desk').hidden = !d.approved
  get('pair').hidden = !!d.approved
  get('codeArea').hidden = !d.code
  label('code', d.code || '')
  label('pause', d.pause ? '恢复接单' : '暂停接单')
  const latest = new Map()
  for (const item of d.inbox) if (!latest.has(item.workspace.orderId)) latest.set(item.workspace.orderId, item)
  label(
    'count',
    d.deliveryOnly ? '已接收 ' + (latest.size + d.jobs.filter(j => j.status !== 'terminal').length) + ' 单　·　待回传 ' + d.pending + ' 条' : '运行 ' +
      d.jobs.filter((j) => j.status === 'started').length +
      ' 单　·　待回传 ' +
      d.pending +
      ' 条',
  )
  label('logText', d.logs.join('\n') || '尚无运行日志')
  const jobs = d.jobs.filter(j => !d.deliveryOnly || j.status !== 'terminal').map((j) => {
    const div = el('div', '', 'item')
    div.append(el('b', j.name), el('p', j.project + ' · ' + j.step))
    if (j.workspace) div.append(el('p', j.workspace.cwd))
    if (j.mode === 'dsh' && j.dshModel) div.append(el('p', 'DSH · ' + j.dshModel))
    if (j.dshTitle) div.append(el('p', 'DSH 对话 · ' + j.dshTitle))
    if ((j.mode === 'folder' || (j.mode === 'dsh' && !j.dshModel)) && j.status === 'started' && j.workspace) {
      const id = j.workspace.attemptId
      const copy = el('button', copiedAttempt === id ? '已复制' : '复制任务指令', 'text')
      copy.onclick = async () => {
        if (await act('folder-prompt', id)) {
          copiedAttempt = id
          render(current)
          setTimeout(() => { if (copiedAttempt === id) copiedAttempt = undefined }, 2500)
        }
      }
      div.append(copy)
    }
    return div
  })
  for (const item of latest.values()) {
    const div = el('div', '', 'item')
    const id = item.workspace.attemptId
    const when = t => new Date(t).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
    div.append(el('b', item.name), el('p', item.project + ' · ' + (item.collection ? '外部 Agent 采集' : item.platform + ' · ' + item.profile)),
      el('p', (item.write ? '按原单授权提交' : '只读') + ' · ' + when(item.start) + ' – ' + when(item.deadline)))
    const m = item.manual
    const expired = Date.now() >= item.deadline
    const active = m && ['claimed','running','blocked','ready'].includes(m.phase)
    const state = m?.stats.uncertain && !active ? '提交待核对' : m?.orderStatus === 'done' ? (item.collection ? '已完成' : '已达标') :
      item.nextAttempt && !expired && item.available ? phases[m.phase] + ' · 待续领' :
      m ? phases[m.phase] + (expired && item.goal?.remaining && m.orderStatus === 'waiting' ? ' · 已过期' : '') : expired ? '已过期' : !item.guides ? '对比资料' :
      item.available === false ? '等待中台确认或批次已变更' : Date.now() < item.start ? '等待开始' : '已送达 · 待领取'
    div.append(el('p', state + ' · ' + item.workspace.orderId,
      'manual-state' + (m && ['blocked','failed'].includes(m.phase) ? ' attention' : '')))
    if (item.goal || item.collection) div.append(el('p', goalText(item)))
    if (m) div.append(el('p', m.message.slice(0, 140)))
    if (progressId === id && get('manualDialog').open) label('manualText', progressText(item))
    const buttons = el('div', '', 'bar')
    const open = el('button', '打开任务目录')
    open.onclick = () => act('delivery-dir', id)
    if (item.guides) {
      if (item.collection) {
        const connect = el('button', '复制本任务 MCP 配置', 'primary')
        connect.onclick = async () => {
          if (await act('tender-connector', id)) label('manualHint', '配置已复制。接入后由外部 Agent 定期查单并回传。')
        }
        buttons.append(connect)
      }
      const guide = el('button', '查看执行手册')
      guide.onclick = async () => {
        try {
          const text = await window.beacon('manual-guide', id)
          progressId = undefined
          label('manualTitle', '执行手册')
          label('manualText', text)
          get('manualDialog').showModal()
        } catch (err) { label('error', err.message) }
      }
      const progress = el('button', '查看执行进度')
      progress.onclick = () => {
        progressId = id
        label('manualTitle', '执行进度')
        label('manualText', progressText(item))
        get('manualDialog').showModal()
      }
      if (!expired && Date.now() >= item.start && item.available) {
        const manual = el('button', copiedAttempt === 'dsh-' + id ? '已复制' : '复制 DSH ' + (m ? '续领' : '领取') + '指令', 'primary')
        manual.onclick = async () => {
          if (await act('manual-prompt', id)) {
            copiedAttempt = 'dsh-' + id
            render(current)
            setTimeout(() => { if (copiedAttempt === 'dsh-' + id) { copiedAttempt = undefined; render(current) } }, 1800)
          }
        }
        const generic = el('button', copiedAttempt === 'agent-' + id ? '已复制' : '复制通用 Agent ' + (m ? '续领' : '领取') + '指令')
        generic.onclick = async () => {
          if (await act('agent-prompt', id)) {
            copiedAttempt = 'agent-' + id
            render(current)
            setTimeout(() => { if (copiedAttempt === 'agent-' + id) { copiedAttempt = undefined; render(current) } }, 1800)
          }
        }
        if (!item.collection) buttons.append(manual)
        buttons.append(generic)
      } else if (active) {
        const end = el('button', '结束本轮')
        end.onclick = () => {
          if (confirm('结束本轮并保留已核验进度？未达标时需要手动续领。')) act('manual-end', id)
        }
        buttons.append(end)
      }
      buttons.append(guide, progress)
    }
    const copy = el('button', copiedAttempt === id ? '已复制' : '复制对比指令')
    copy.onclick = async () => {
      if (await act('delivery-prompt', id)) {
        copiedAttempt = id
        render(current)
        setTimeout(() => {
          if (copiedAttempt === id) { copiedAttempt = undefined; render(current) }
        }, 1800)
      }
    }
    if (!item.collection) buttons.append(copy)
    buttons.append(open)
    div.append(buttons)
    jobs.push(div)
  }
  if (!jobs.length) {
    const empty = el('div', '', 'empty')
    empty.append(el('div', '✓'), el('b', d.deliveryOnly ? '等待中台下发' : '当前没有任务'),
      el('p', d.deliveryOnly ? '收到后可复制指令或打开本次任务目录。' : '中台下发的执行单会显示在这里。'))
    jobs.push(empty)
  }
  get('jobs').replaceChildren(...jobs)
  const env = {
    ...d.env.env,
    'WorkBuddy 接单': d.buddyStatus,
    Profile: d.env.profiles.map((id) => {
      const name = d.env.profileNames?.[id]
      return typeof name === 'string' && name && name !== id ? name + '（' + id + '）' : id
    }).join('、') || '未检测到',
    执行组件: d.version,
  }
  get('env').replaceChildren(
    ...Object.entries(env).map(([name, value]) => {
      const div = el('div', name, 'item')
      div.append(el('span', value, /已就绪|已连接|已运行|接单中/.test(value) ? 'ok' : ''))
      return div
    }),
  )
}
async function act(action, body) {
  try {
    if (action !== 'view') label('error', '')
    render(await window.beacon(action, body))
    return true
  } catch (err) {
    label(get('profilesDialog').open ? 'profileState' : get('settings').open ? 'formError' : 'error', err.message)
    return false
  }
}
get('connect').onsubmit = async (e) => {
  e.preventDefault()
  const b = e.submitter
  b.disabled = true
  await act('connect', get('url').value)
  b.disabled = false
}
get('setup').onclick = () => {
  const f = get('options').elements
  renderDsh(current, true)
  f.directoryMode.value = ''
  get('newDirectoryRow').hidden = true
  f.newDirectory.value = 'BeaconWork'
  label('workspacePath', current.workspaceRoot)
  f.ego.value = current.ego || ''
  f.url.value = current.model.url
  f.key.value = ''
  f.bots.value = current.model.bots.join(', ')
  f.model.value = current.model.model || ''
  f.clear.checked = false
  f.startup.checked = !!current.startup
  f.key.placeholder = current.model.keySet ? '已设置，留空保持不变' : '填写本机 API_SERVER_KEY'
  label('formError', '')
  get('settings').showModal()
}
get('openWorkspace').onclick = () => act('open-workspace')
get('dshRefresh').onclick = async () => {
  get('dshRefresh').disabled = true
  await act('refresh')
  get('dshRefresh').disabled = false
}
get('tenderRefresh').onclick = () => act('refresh')
get('chooseWorkspace').onclick = () => chooseWorkspace('selected')
get('createWorkspace').onclick = () => chooseWorkspace('create')
async function chooseWorkspace(mode) {
  try {
    const path = await window.beacon('choose-workspace', mode)
    if (!path) return
    get('options').elements.directoryMode.value = mode
    get('newDirectoryRow').hidden = mode !== 'create'
    label('workspacePath', mode === 'create' ? '父目录 · ' + path : path)
    if (mode === 'create') get('options').elements.newDirectory.select()
  } catch (err) {
    label('formError', err.message)
  }
}
get('defaultWorkspace').onclick = () => {
  get('newDirectoryRow').hidden = true
  get('options').elements.directoryMode.value = 'default'
  label('workspacePath', current.defaultWorkspaceRoot)
}
get('options').onsubmit = async (e) => {
  e.preventDefault()
  const form = new FormData(e.target)
  if (await act('save', { ...Object.fromEntries(form), tenderProjects: form.getAll('tenderProject') })) get('settings').close()
}
get('logs').onclick = () => get('history').showModal()
get('buddyToggle').onclick = async () => {
  get('buddyToggle').disabled = true
  await act(current.workbuddy ? 'buddy-disable' : 'buddy-enable')
  get('buddyToggle').disabled = false
}
get('buddyCopy').onclick = async () => {
  if (await act('buddy-prompt')) {
    label('buddyCopy', '已复制')
    setTimeout(() => label('buddyCopy', '复制接单指令'), 2200)
  }
}
get('folder').onclick = () => act('logs')
for (const name of ['pause', 'refresh', 'stop']) get(name).onclick = () => act(name)
document.querySelectorAll('[data-close]').forEach((b) => (b.onclick = () => b.closest('dialog').close()))
document.querySelectorAll('[data-go]').forEach((b) => (b.onclick = () => act('open', b.dataset.go)))
act('view')
setInterval(() => act('view'), 2000)
