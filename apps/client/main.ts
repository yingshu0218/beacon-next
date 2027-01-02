import { screenshotKey } from './evidence.ts'
import { realpathSync } from 'node:fs'
import { ensureRoot, selectRoot } from './workspace.ts'
import { deliveryDirectory, handbookView, manualPrompt, tenderConnector } from './delivery.ts'
import { configureHermes } from './hermes-profile.ts'
import { configureManual, refreshWorker } from './dsh-setup.ts'
import { join } from 'node:path'
import { appVersion } from './version.ts'
import { Agent, defaults } from './agent.ts'
import { atomic, supportsMacTest, type WindowsBundle } from './updates.ts'
import { openSettings, testEndpoint } from './settings.ts'
import { tenderAccess } from '../../packages/core/tender-task.ts'
import { endpoint } from '../../packages/runtime/hermes.ts'
import { startLocal } from './local.ts'
import { configureDesktop, workBuddyPrompt } from './workbuddy.ts'
const { app, BrowserWindow, Tray, Menu, ipcMain, shell, nativeImage, dialog, clipboard } = require('electron')
export function start(folder: string, version: string, ready: () => void, macTest = false, bundle?: WindowsBundle) {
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
      const { config, persist } = openSettings(folder, defaults, macTest, () => require('electron').safeStorage)
      if (bundle) config.url = testEndpoint(config.url)
      const agent = new Agent(folder, config, version, persist, (target) => {
        if (macTest && !supportsMacTest(join(folder, 'versions', target)))
          throw Error('该版本不支持 Mac 测试配置，已保留当前组件')
        atomic(join(folder, 'active.json'), target)
        app.relaunch()
        app.quit()
      }, bundle)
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
          ...(macTest ? { partition: 'beacon-local-test' } : {}),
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
      let selectedParent: string | undefined
      let manualLinked = false
      if (process.platform === 'win32') {
        if(config.workbuddy) {
          try {configureDesktop(true,join(__dirname,'workbuddy-mcp.cjs'),folder)}
          catch {agent.log('WorkBuddy 接入未更新，已保留现有配置')}
        }
        try { refreshWorker(__dirname,folder) }
        catch { agent.log('DSH 独立执行插件未更新，请核对 beacon-worker 接入') }
        try { manualLinked = configureManual(__dirname, folder, undefined, true) }
        catch { agent.log('DSH 手动接入未更新，已保留现有配置') }
        try { configureHermes(__dirname,folder) }
        catch { agent.log('Hermes 专用接入未更新，原配置保留') }
      }
      ipcMain.handle('beacon', async (e: any, action: string, body: any) => {
        if (e.sender !== win.webContents || e.senderFrame !== win.webContents.mainFrame) throw Error('未知窗口')
        if (action === 'connect') await agent.connect(macTest || bundle ? testEndpoint(String(body)) : String(body))
        if (action === 'open')
          await shell.openExternal(config.url + (body === 'today' ? '#today' : body === 'downloads' ? '#downloads' : '#devices'))
        if (action === 'pause') {
          config.pause = !config.pause
          persist()
        }
        if (action === 'stop') agent.stop()
        if (action === 'refresh') {
          agent.lastProbe = 0
          await agent.cycle()
        }
        if (action === 'profile-check') await agent.inspect(String(body))
        if (action === 'profile-remove') {
          const answer = await dialog.showMessageBox(win, {
            type:'warning', buttons:['取消','解除本机绑定'], defaultId:0, cancelId:0,
            message:'解除 ' + String(body) + ' 的猎聘绑定？',
            detail:'中台原绑定将无法派单。不会退出 Ego、清空登录状态或删除历史记录。',
          })
          if (answer.response === 1) agent.forgetProfile(String(body))
        }
        if (action === 'copy-evidence-key') {
          const id=String(body).trim()
          if(!/^[0-9a-f-]{36}$/i.test(id)) throw Error('请输入中台显示的完整执行单编号')
          const key=screenshotKey(folder,id).toString('base64')
          clipboard.writeText(key)
          setTimeout(()=>{if(clipboard.readText()===key) clipboard.clear()},90000).unref()
        }
        if (action === 'logs') await shell.openPath(folder)
        if (action === 'open-workspace') {
          const error = await shell.openPath(ensureRoot(folder, config.workspaceParent, config.workspaceDirect))
          if (error) throw Error('无法打开运行根目录')
        }
        if (action === 'choose-workspace') {
          const result = await dialog.showOpenDialog(win, {
            title: body === 'create' ? '选择新目录的存放位置' : '使用所选文件夹作为工作根目录',
            properties: ['openDirectory', 'createDirectory'],
          })
          if (result.canceled || !result.filePaths.length) return
          selectedParent = realpathSync.native(result.filePaths[0])
          return selectedParent
        }
        if (action === 'manual-setup') manualLinked = configureManual(__dirname, folder)
        if (action === 'manual-end') agent.manual.endRound(String(body))
        if (['delivery-dir', 'manual-prompt', 'hermes-prompt', 'agent-prompt', 'manual-guide', 'tender-connector'].includes(action)) {
          const item = agent.state.inbox?.find(row => row.workspace.attemptId === body)
          if (!item) throw Error('未找到本次收单记录')
          if (action === 'tender-connector') clipboard.writeText(tenderConnector(item, join(__dirname, 'beacon-task-mcp.cjs'), folder))
          else if (action === 'manual-prompt' || action === 'agent-prompt' || action==='hermes-prompt') {
            if (!agent.manual.available(item) || Date.now() >= item.deadline || Date.now() < item.start)
              throw Error('本轮暂不可领取，请刷新收件箱')
            const hermes=action==='hermes-prompt'
            if(hermes){
              if(process.platform!=='win32'||(!item.mutual&&item.goal?.metric!=='followed'))throw Error('仅限 Windows 双平台互关执行单')
              configureHermes(__dirname,folder,undefined,true)
            }
            clipboard.writeText(manualPrompt(item, action === 'agent-prompt'
              ? { path: join(__dirname, 'beacon-task-mcp.cjs'), folder } : undefined,hermes))
          }
          else if (action === 'manual-guide') {
            return handbookView(item)
          }
          else if (await shell.openPath(deliveryDirectory(item))) throw Error('无法打开本次任务目录')
        }
        if (action === 'buddy-prompt') clipboard.writeText(workBuddyPrompt)
        if (action === 'buddy-enable' || action === 'buddy-disable') {
          const enabled = action === 'buddy-enable'
          configureDesktop(enabled, join(__dirname, 'workbuddy-mcp.cjs'), folder)
          config.workbuddy = enabled
          persist()
          agent.lastProbe = 0
          void agent.cycle()
        }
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
          const dshDefault = agent.deliveryOnly ? config.dshDefault : body.dshAuto ? String(body.dshModel || '') : undefined
          const access = body.tenderProjects?.length
            ? tenderAccess.parse({ projects: body.tenderProjects, model: body.tenderModel }) : undefined
          if (access && (!agent.dsh.models.includes(access.model) ||
            access.projects.some(id => !agent.tenderProjects.some(p => p.id === id))))
            throw Error('请重新核对客户项目和本机研判模型')
          if (body.dshAuto && dshDefault !== config.dshDefault && !agent.dsh.models.includes(dshDefault!))
            throw Error('请重新检测并选择本机 DSH 默认模型')
          if (body.ego && !/[/\\]ego-browser(?:\.exe)?$/i.test(body.ego))
            throw Error('请指定 ego-browser 可执行文件')
          if (['default', 'selected', 'create'].includes(body.directoryMode)) {
            if (agent.state.jobs.length || agent.manual.busy) throw Error('队列清空后才能更改运行根目录')
            if (body.directoryMode === 'default') {
              ensureRoot(folder)
              delete config.workspaceParent
              delete config.workspaceDirect
            } else {
              if (!selectedParent) throw Error('请重新选择文件夹')
              config.workspaceParent = selectRoot(folder, selectedParent,
                body.directoryMode === 'create' ? String(body.newDirectory || '') : undefined)
              config.workspaceDirect = true
            }
            selectedParent = undefined
          }
          config.ego = String(body.ego)
          config.dshDefault = dshDefault
          agent.setTenderAccess(access)
          config.model = model
          config.startup = !!body.startup
          app.setLoginItemSettings({ openAtLogin: config.startup })
          persist()
          agent.lastProbe = 0
        }
        return { ...agent.view(), shell: bundle?.version||appVersion, macTest, manualLinked }
      })
      await win.loadFile(join(__dirname, 'index.html'))
      show()
      ready()
      startLocal(agent, folder)
      agent.startUploads()
      setInterval(() => void agent.cycle(), 3500)
      setInterval(() => agent.dispatch(), 1000)
      void agent.cycle()
    })
    .catch((e: Error) => {
      dialog.showErrorBox('Beacon', e.message)
      app.quit()
    })
}
