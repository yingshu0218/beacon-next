import { join } from 'node:path'
import { windowsBundle, type WindowsBuild } from './windows-bundle.ts'

declare const WINDOWS_BUILD: WindowsBuild
const { app, dialog } = require('electron')
app.setName('Beacon')
if (process.platform !== 'win32' || !app.requestSingleInstanceLock()) app.quit()
else {
  try {
    const bundle = windowsBundle(join(__dirname, 'component'), WINDOWS_BUILD)
    const client = require(join(bundle.verify(), 'client.cjs'))
    // 与原 Windows 客户端共用加密设置和队列，保留其 active.json 及已签名版本。
    client.start(app.getPath('userData'), bundle.version, () => {}, false, bundle)
  } catch {
    dialog.showErrorBox('Beacon', 'Windows 测试包启动失败，请重新安装。')
    app.quit()
  }
}
