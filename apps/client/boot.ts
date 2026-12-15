import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { read, checkPack, install, atomic, type Envelope } from './updates.ts'
const { app, dialog } = require('electron')
app.setName('Beacon')
if (!app.requestSingleInstanceLock()) app.quit()
else {
  const folder = app.getPath('userData'),
    root = join(folder, 'versions'),
    active = join(folder, 'active.json')
  const builtin = read<Envelope>(join(__dirname, 'builtin.json'), { payload: '', signature: '' })
  const version = JSON.parse(builtin.payload).version
  if (!existsSync(join(root, version))) install(root, version, builtin)
  let current = read(active, version)
  const marker = join(folder, 'last-start.json')
  const previous = read(marker, { status: 'ok', version })
  if (previous.status === 'starting' && previous.version === current) current = version
  try {
    checkPack(root, current)
  } catch {
    current = version
  }
  try {
    const dir = checkPack(root, current)
    atomic(active, current)
    atomic(marker, { status: 'starting', version: current })
    require(join(dir, 'client.cjs')).start(folder, current, () =>
      atomic(marker, { status: 'ok', version: current }),
    )
  } catch {
    dialog.showErrorBox('Beacon', '客户端校验失败，请从中台重新安装。')
    app.quit()
  }
}
