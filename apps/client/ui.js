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
const orderStates = {review:'待核实',paused:'已暂停',stopped:'已停止',partial:'部分完成',expired:'已过期',
  skipped:'已跳过',recovering:'自动恢复中',failed:'异常中断',waiting:'待人工处理'}
const statNames = {
  unfollowed:'整批计入',unfollowAttempts:'已占用取消名额',unfollowReadback:'回读确认',
  sent:'已发送', followed:'新增关注', invitations:'待处置首信', pendingQuota:'未决占用', unresolved:'待核实操作',
  uncertain:'提交待核对', read:'已读', comments:'读取评论', posted:'已上架', leads:'新增线索', duplicates:'重复',
  incomplete:'回报待核实', selected:'已筛选', quota:'剩余额度', quotaUnknown:'额度待核对', scanned:'已检索公告',
  matched:'待研判', filtered:'未匹配', discarded:'无意向', discoveredJobs:'发现岗位',mappedJobs:'已映射岗位',
  remainingJobs:'剩余岗位',explicitIntent:'明确意向',potentialIntent:'潜在意向',surveyedComments:'已调查评论',
  survey_partial:'部分调查',survey_done:'调查完成',survey_empty:'无有效目标',survey_technical:'调查异常',
}
function inboxState(item, now = Date.now()) {
  const m = item.manual
  const expired = now >= item.deadline
  const active = !!m && ['claimed','running','blocked','ready'].includes(m.phase)
  const legacy = item.protocol !== 2 || !item.guides
  const review = m?.orderStatus === 'review' || !!m?.stats?.uncertain || (!active && !!m?.stats?.unresolved)
  const done = m?.orderStatus === 'done'
  const terminal = done || ['partial','stopped','skipped','expired'].includes(m?.orderStatus)
  const offer = !legacy && !active && !terminal && !!item.available && (!m || !!item.nextAttempt)
  const claimable = !!offer && !expired && now >= item.start
  let text = legacy ? '旧版历史' : done ? (item.collection ? '已完成' : '已达标') :
    orderStates[m?.orderStatus] || phases[m?.phase] || (now < item.start ? '等待开始' :
      !item.available ? '等待中台确认或批次已变更' : '已送达 · 待领取')
  if (review) text = (active ? text + ' · ' : '') + '待核实' + (m?.stats?.uncertain ? ' · 提交待核对，请勿重复提交' : '')
  else if (expired && !terminal && !active && !legacy) text = '已过期'
  if (claimable && m) {
    if(m.orderStatus==='recovering')text='原 '+(m.agent||'执行')+' 对话恢复中'
    else if(item.dyComment && !review) text=item.dyStage?.index===0 && item.dyStage.mode.includes('_') && item.goal?.remaining===0
      ? '已达标 · 待续领核对交接' : '待续领'
    else text += ' · 待续领'
  }
  const archive = !review && !active && !claimable && (legacy || expired || terminal)
  return {text, active, claimable, archive, attention: review || (!archive && ['blocked','failed'].includes(m?.phase))}
}
function progressText(item) {
  const m = item.manual
  const stats = Object.entries(m?.stats || {}).filter(([key,value]) => statNames[key] && Number.isFinite(value) &&
    (value !== 0 || key === 'quota') && !(item.collection && ['read','leads','duplicates','incomplete'].includes(key)))
  return [item.name, goalText(item), inboxState(item).text, '单号 ' + item.workspace.orderId,
    item.projectDir && '项目目录 ' + item.projectDir, m?.updated && new Date(m.updated).toLocaleString('zh-CN'),
    m?.message, stats.map(([key,value]) => statNames[key] + ' ' + value).join('　')].filter(Boolean).join('\n\n')
}
function goalText(item) {
  const { goal, manual: m } = item
  if (item.dyInbox) return m?.stats?.read
    ? '已巡检 · 可见会话 '+m.stats.conversations+' 个 · 未读 '+m.stats.unread+' 个 · 状态未知 '+m.stats.unknownUnread+' 个'+(m.stats.replyNotices===undefined?'':' · 评论回复 '+m.stats.replyNotices+' 条')
    : '只读巡检 · 私信及本单授权的评论回复'
  const round = item.round ? '第 ' + item.round + ' 轮' : ''
  if (item.collection) return (round ? round + ' · ' : '') + (m?.agent ? m.agent + ' · ' : '') + '回传 ' + (m?.stats?.read || 0) +
    ' 份来源 · 新增 ' + (m?.stats?.leads || 0) + ' 条 · 重复发现 ' + (m?.stats?.duplicates || 0) +
    ' 条 · 待核实 ' + (m?.stats?.incomplete || 0) + ' 条'
  if (!goal) return round
  return [round, m?.agent, m && '本轮新增 ' + (goal.completed - (m.base ?? 0)),
    '累计 ' + goal.completed + '/' + goal.target, '剩余 ' + goal.remaining].filter(Boolean).join(' · ')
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
  const authorized = d.tenderAccess?.projects?.length || 0
  label('tenderTitle', '指定公告清单 · DSH 自动研判' + (authorized ? ' · 已授权 ' + authorized + ' 个项目' : ' · 未开启'))
  if (reset) get('tenderSettings').open = !!authorized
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
let dailyKey
function renderDaily({ dailySummary, dailyGoals }) {
  const key = JSON.stringify([dailySummary, dailyGoals])
  if (key === dailyKey) return
  const { day, count, metCount, totalTarget, totalCompleted } = dailySummary
  label('dailyDay', day + ' · 北京时间')
  label('dailyMet', metCount + ' / ' + count)
  label('dailyTotal', totalCompleted + ' / ' + totalTarget)
  const rows = dailyGoals.map(g => {
    const row = el('div', '', 'dailyRow')
    row.setAttribute('role', 'listitem')
    const prefix = g.projectName + ' · '
    const name = el('div', g.taskName.startsWith(prefix) ? g.taskName.slice(prefix.length) : g.taskName)
    name.prepend(el('b', prefix))
    const channel = g.channel === 'primary' ? '' : g.channel === 'dm' ? ' · 私信' : ' · 留言'
    const info = el('small', g.platform + ' · ' + g.profile + channel)
    const state = el('span', g.status, 'dailyStatus')
    state.dataset.status = g.status
    row.append(name, info, el('b', g.completed + ' / ' + g.target), el('small', Math.round(g.pct * 10) / 10 + '%'), state)
    return row
  })
  get('dailyRows').replaceChildren(...(count ? rows : [el('p', '本机暂未收到今日指标。')]))
  dailyKey = key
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
  get('dshSettings').hidden = d.deliveryOnly
  get('buddySettings').hidden = false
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
  renderDaily(d)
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
    return div
  })
  const archived = []
  for (const item of latest.values()) {
    const div = el('div', '', 'item')
    const id = item.workspace.attemptId
    const when = t => new Date(t).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
    div.append(el('b', item.name), el('p', item.project + ' · ' + (item.collection ? '外部 Agent 采集' : item.platform + ' · ' + item.profile)),
      el('p', (item.write ? '按原单授权提交' : '只读') + ' · ' + when(item.start) + ' – ' + when(item.deadline)))
    const m = item.manual
    const { text, active, claimable, archive, attention } = inboxState(item)
    div.append(el('p', text + ' · ' + item.workspace.orderId, 'manual-state' + (attention ? ' attention' : '')))
    if (item.goal || item.collection) div.append(el('p', goalText(item)))
    if (m?.message) div.append(el('p', m.message.slice(0, 140)))
    if (progressId === id && get('manualDialog').open) label('manualText', progressText(item))
    const buttons = el('div', '', 'bar')
    const open = el('button', '打开任务目录')
    open.onclick = () => act('delivery-dir', id)
    if (item.guides) {
      if (item.collection && item.protocol === 2 && !archive) {
        const connect = el('button', '复制本任务 MCP 配置', 'primary')
        connect.onclick = async () => {
          if (await act('tender-connector', id)) label('manualHint', '配置已复制。接入后由外部 Agent 定期查单并回传。')
        }
        buttons.append(connect)
      }
      const guide = el('button', '查看执行手册')
      guide.onclick = async () => {
        try {
          const {body, sections} = await window.beacon('manual-guide', id)
          progressId = undefined
          label('manualTitle', '执行手册')
          label('manualText', body)
          get('manualSections').replaceChildren(...sections.map(([name, content]) => {
            const details = el('details', '')
            const titles = {'policy.json':'规范配置','SKILL.md':'执行协议','ego-operation-guide.md':'EGO 操作说明','runbook.json':'历史手册快照'}
            details.append(el('summary', titles[name] || name), el('pre', content))
            return details
          }))
          get('manualDialog').showModal()
        } catch (err) { label('error', err.message) }
      }
      const progress = el('button', '查看执行进度')
      progress.onclick = () => {
        get('manualSections').replaceChildren()
        progressId = id
        label('manualTitle', '执行进度')
        label('manualText', progressText(item))
        get('manualDialog').showModal()
      }
      if (claimable) {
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
        const recovering = m?.orderStatus === 'recovering'
        if (!item.collection && (!recovering || m.agent === 'DSH')) buttons.append(manual)
        if ((item.mutual || item.goal?.metric === 'followed') && (!recovering || m.agent === 'Hermes') && navigator.userAgent.includes('Windows')) {
          const hermes = el('button', copiedAttempt === 'hermes-' + id ? '已复制' : '复制 Hermes ' + (m ? '续领' : '领取') + '指令')
          hermes.title = recovering ? '仅在原 Hermes 项目会话中接续' : '准备独立配置，在本项目目录用 hermes -p beacon-worker 启动新会话。复制不会领取任务。'
          hermes.onclick = async () => {
            if (await act('hermes-prompt', id)) {
              copiedAttempt = 'hermes-' + id
              render(current)
              setTimeout(() => { if (copiedAttempt === 'hermes-' + id) { copiedAttempt = undefined; render(current) } }, 1800)
            }
          }
          buttons.append(hermes)
        }
        if (!recovering) buttons.append(generic)
      } else if (active) {
        const end = el('button', '结束本轮')
        end.onclick = () => {
          if (confirm('结束本轮并保留已核验进度？未达标时需要手动续领。若已达标，已授权的后续执行单可能进入待领取状态。')) act('manual-end', id)
        }
        buttons.append(end)
      }
      buttons.append(guide, progress)
    }
    buttons.append(open)
    div.append(buttons)
    if (archive) archived.push(div)
    else jobs.push(div)
  }
  get('archives').hidden = !archived.length
  label('archiveTitle', '已完成、过期及历史记录（' + archived.length + '）')
  get('pastJobs').replaceChildren(...archived)
  if (!jobs.length && !archived.length) {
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
get('copyEvidence').onclick = async () => {
  try {
    await window.beacon('copy-evidence-key',get('evidenceOrder').value)
    label('evidenceStatus','已复制，90 秒后清除剪贴板中的查看码')
  } catch { label('evidenceStatus','本机未找到查看码，请检查执行单编号及执行设备') }
}
for (const name of ['pause', 'refresh', 'stop']) get(name).onclick = () => act(name)
document.querySelectorAll('[data-close]').forEach((b) => (b.onclick = () => b.closest('dialog').close()))
document.querySelectorAll('[data-go]').forEach((b) => (b.onclick = () => act('open', b.dataset.go)))
act('view')
setInterval(() => act('view'), 2000)
