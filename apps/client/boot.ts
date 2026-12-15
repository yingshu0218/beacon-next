import { join } from 'node:path'
import { existsSync, mkdirSync } from 'node:fs'
import { read, checkPack, install, atomic, supportsMacTest, type Envelope } from './updates.ts'
const { app, dialog } = require('electron')
app.setName('Beacon')
// Only the explicitly packaged test app gets a separate profile. Never read the normal user's settings.
const macTest = process.platform === 'darwin' && existsSync(join(__dirname, 'mac-test.json'))
if (macTest) {
  const dir = join(app.getPath('userData'), 'test.fpigeon.fun')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  app.setPath('userData', dir)
  app.commandLine.appendSwitch('use-mock-keychain')
}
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
    const dir = checkPack(root, current)
    if (macTest && !supportsMacTest(dir)) current = version
  } catch {
    current = version
  }
  try {
    const dir = checkPack(root, current)
    if (macTest && !supportsMacTest(dir)) throw Error('Mac 测试配置不可用')
    atomic(active, current)
    atomic(marker, { status: 'starting', version: current })
    require(join(dir, 'client.cjs')).start(
      folder,
      current,
      () => atomic(marker, { status: 'ok', version: current }),
      macTest,
    )
  } catch {
    dialog.showErrorBox('Beacon', '客户端校验失败，请从中台重新安装。')
    app.quit()
  }
}
