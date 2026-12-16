const get = (id) => document.getElementById(id)
const label = (id, text) => (get(id).textContent = text)
const el = (tag, text, cls = '') => {
  const item = document.createElement(tag)
  item.textContent = text
  item.className = cls
  return item
}
let current, copiedAttempt
function render(d) {
  if (!current) get('url').value = d.url
  current = d
  label('name', d.name)
  label('version', 'v' + d.version)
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
  label(
    'count',
    '运行 ' +
      d.jobs.filter((j) => j.status === 'started').length +
      ' / ' +
      d.capacity +
      '　·　待回传 ' +
      d.pending +
      ' 条',
  )
  label('logText', d.logs.join('\n') || '尚无运行日志')
  const jobs = d.jobs.map((j) => {
    const div = el('div', '', 'item')
    div.append(el('b', j.name), el('p', j.project + ' · ' + j.step))
    if (j.workspace) div.append(el('p', j.workspace.cwd))
    if (j.mode === 'folder' && j.status === 'started' && j.workspace) {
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
  if (!jobs.length) {
    const empty = el('div', '', 'empty')
    empty.append(el('div', '✓'), el('b', '当前没有任务'), el('p', '中台下发的执行单会显示在这里。'))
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
    label(get('settings').open ? 'formError' : 'error', err.message)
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
  f.directoryMode.value = ''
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
get('chooseWorkspace').onclick = async () => {
  try {
    const path = await window.beacon('choose-workspace')
    if (!path) return
    get('options').elements.directoryMode.value = 'selected'
    label('workspacePath', path)
  } catch (err) {
    label('formError', err.message)
  }
}
get('defaultWorkspace').onclick = () => {
  get('options').elements.directoryMode.value = 'default'
  label('workspacePath', current.defaultWorkspaceRoot)
}
get('options').onsubmit = async (e) => {
  e.preventDefault()
  if (await act('save', Object.fromEntries(new FormData(e.target)))) get('settings').close()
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
