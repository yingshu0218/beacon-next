import { join } from 'node:path'
import { appVersion } from './version.ts'
import { Agent, defaults, type Settings } from './agent.ts'
import { atomic, read } from './updates.ts'
import { endpoint } from '../../packages/runtime/hermes.ts'
import { startLocal } from './local.ts'
const { app, BrowserWindow, Tray, Menu, ipcMain, safeStorage, shell, nativeImage, dialog } = require('electron')
export function start(folder: string, version: string, ready: () => void) {
  let win: any,
    tray: any,
    quitting = false
  const show = () => {
    win?.show()
    win?.focus()
  }
  app.on('second-instance', show)
  app.on('activate', show)
  app.on('before-quit', () => {
    quitting = true
  })
  void app
    .whenReady()
    .then(async () => {
      const file = join(folder, 'settings.json')
      const config = structuredClone(defaults)
      const saved = read(file, { encrypted: '' })
      if (saved.encrypted)
        Object.assign(config, JSON.parse(safeStorage.decryptString(Buffer.from(saved.encrypted, 'base64'))))
      const persist = () => {
        if (!safeStorage.isEncryptionAvailable()) throw Error('本机凭据存储不可用')
        atomic(file, { encrypted: safeStorage.encryptString(JSON.stringify(config)).toString('base64') })
      }
      const agent = new Agent(folder, config, version, persist, (target) => {
        atomic(join(folder, 'active.json'), target)
        app.relaunch()
        app.quit()
      })
      const icon = nativeImage.createFromPath(join(__dirname, 'mark.png'))
      tray = new Tray(icon.resize({ width: 18, height: 18 }))
      tray.setToolTip('Beacon · 执行客户端')
      tray.setContextMenu(
        Menu.buildFromTemplate([
          { label: '打开 Beacon', click: show },
          {
            label: '暂停接单 / 继续',
            click: () => {
              config.pause = !config.pause
              persist()
            },
          },
          { label: '紧急停止', click: () => agent.stop() },
          { type: 'separator' },
          { label: '退出', click: () => app.quit() },
        ]),
      )
      tray.on('click', show)
      win = new BrowserWindow({
        width: 900,
        height: 640,
        minWidth: 720,
        minHeight: 520,
        title: 'Beacon',
        icon,
        show: false,
        autoHideMenuBar: true,
        backgroundColor: '#f6f7fa',
        webPreferences: {
          preload: join(__dirname, 'preload.cjs'),
          contextIsolation: true,
          sandbox: true,
          nodeIntegration: false,
        },
      })
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      win.webContents.on('will-navigate', (ev: any) => ev.preventDefault())
      win.on('close', (ev: any) => {
        if (!quitting) {
          ev.preventDefault()
          win.hide()
        }
      })
      ipcMain.handle('beacon', async (e: any, action: string, body: any) => {
        if (e.sender !== win.webContents || e.senderFrame !== win.webContents.mainFrame) throw Error('未知窗口')
        if (action === 'connect') await agent.connect(String(body))
        if (action === 'open')
          await shell.openExternal(config.url + (body === 'downloads' ? '#downloads' : '#devices'))
        if (action === 'pause') {
          config.pause = !config.pause
          persist()
        }
        if (action === 'stop') agent.stop()
        if (action === 'refresh') {
          agent.lastProbe = 0
          await agent.cycle()
        }
        if (action === 'logs') await shell.openPath(folder)
        if (action === 'save') {
          const bots: string[] = String(body.bots || 'default')
            .split(/[,，\s]+/)
            .filter(Boolean)
          const model = {
            url: String(body.url),
            model: String(body.model),
            key: body.clear ? '' : String(body.key || config.model.key || ''),
            bots,
          }
          if (!bots.length || bots.length > 20) throw Error('请填写 1 至 20 个 Bot')
          for (const bot of bots) endpoint(model, bot)
          if (body.ego && !/[/\\]ego-browser(?:\.exe)?$/i.test(body.ego))
            throw Error('请指定 ego-browser 可执行文件')
          config.ego = String(body.ego)
          config.model = model
          config.startup = !!body.startup
          app.setLoginItemSettings({ openAtLogin: config.startup })
          persist()
          agent.lastProbe = 0
        }
        return { ...agent.view(), shell: appVersion }
      })
      await win.loadFile(join(__dirname, 'index.html'))
      show()
      ready()
      startLocal(agent, folder)
      setInterval(() => void agent.cycle(), 3500)
      setInterval(() => agent.dispatch(), 1000)
      void agent.cycle()
    })
    .catch((e: Error) => {
      dialog.showErrorBox('Beacon', e.message)
      app.quit()
    })
}
