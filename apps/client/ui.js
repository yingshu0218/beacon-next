const get = (id) => document.getElementById(id)
const label = (id, text) => (get(id).textContent = text)
const el = (tag, text, cls = '') => {
  const item = document.createElement(tag)
  item.textContent = text
  item.className = cls
  return item
}
let current
function render(d) {
  if (!current) get('url').value = d.url
  current = d
  label('name', d.name)
  label('version', 'v' + d.version)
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
    return div
  })
  if (!jobs.length) {
    const empty = el('div', '', 'empty')
    empty.append(el('div', '✓'), el('b', '当前没有任务'), el('p', '中台下发的执行单会显示在这里。'))
    jobs.push(empty)
  }
  get('jobs').replaceChildren(...jobs)
  const env = { ...d.env.env, Profile: d.env.profiles.join('、') || '未检测到', 执行组件: d.version }
  get('env').replaceChildren(
    ...Object.entries(env).map(([name, value]) => {
      const div = el('div', name, 'item')
      div.append(el('span', value, /已就绪|已连接/.test(value) ? 'ok' : ''))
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
  f.ego.value = current.ego || ''
  f.url.value = current.model.url
  f.key.value = ''
  f.bots.value = current.model.bots.join(', ')
  f.model.value = current.model.model || ''
  f.clear.checked = false
  f.startup.checked = !!current.startup
  f.key.placeholder = current.model.keySet ? '已保存，留空保持不变' : '填写本机 API_SERVER_KEY'
  label('formError', '')
  get('settings').showModal()
}
get('options').onsubmit = async (e) => {
  e.preventDefault()
  if (await act('save', Object.fromEntries(new FormData(e.target)))) get('settings').close()
}
get('logs').onclick = () => get('history').showModal()
get('folder').onclick = () => act('logs')
for (const name of ['pause', 'refresh', 'stop']) get(name).onclick = () => act(name)
document.querySelectorAll('[data-close]').forEach((b) => (b.onclick = () => b.closest('dialog').close()))
document.querySelectorAll('[data-go]').forEach((b) => (b.onclick = () => act('open', b.dataset.go)))
act('view')
setInterval(() => act('view'), 2000)
