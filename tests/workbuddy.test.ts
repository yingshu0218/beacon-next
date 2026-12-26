import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as pause } from 'node:timers/promises'
import { Agent } from '../apps/client/agent.ts'
import { startLocal } from '../apps/client/local.ts'
import { checkPack } from '../apps/client/updates.ts'
import { appVersion } from '../apps/client/version.ts'
import { configureDesktop, workBuddyPrompt } from '../apps/client/workbuddy.ts'
import { probeWorkBuddy, workBuddyLocations } from '../apps/client/workbuddy-probe.ts'
import { makeServer } from '../apps/server/api.ts'
import type { Order, State } from '../packages/core/model.ts'

test('WorkBuddy 探测区分双端安装、运行、缺失和检测失败', async () => {
  const mac = workBuddyLocations('darwin', '/Users/person', {})
  assert.ok(mac.includes('/Applications/WorkBuddy.app/Contents/MacOS/Electron'))
  assert.ok(mac.includes('/Users/person/Applications/WorkBuddy AI.app/Contents/MacOS/Electron'))
  const win = workBuddyLocations('win32', 'C:\\Users\\张三', { ProgramFiles: 'D:\\Apps' })
  assert.ok(win.includes('C:\\Users\\张三\\AppData\\Local\\Programs\\WorkBuddy\\WorkBuddy.exe'))
  assert.ok(win.includes('D:\\Apps\\WorkBuddy AI\\WorkBuddy AI.exe'))
  for (const platform of ['darwin', 'win32'] as const) {
    const detect = (status: string, installed = false) =>
      probeWorkBuddy(
        platform,
        async () => {
          if (!status) throw Error()
          return status
        },
        () => installed,
      )
    assert.equal(await detect('running'), '已运行')
    assert.equal(await detect('installed'), '已安装 · 未运行')
    assert.equal(await detect('absent', true), '已安装 · 未运行')
    assert.equal(await detect('absent'), '未检测到')
    assert.equal(await detect('', true), '已安装 · 运行状态未知')
    assert.equal(await detect(''), '检测失败')
  }
})

test('WorkBuddy 接入和移除保留原 MCP 配置，拒绝覆盖坏文件和同名连接器', () => {
  const folder = mkdtempSync(join(tmpdir(), '接入 测试-'))
  const file = join(folder, 'mcp.json')
  const config = { mcpServers: { other: { command: 'original' } }, theme: 'blue' }
  writeFileSync(file, '\uFEFF' + JSON.stringify(config))
  const set = (enabled: boolean) => configureDesktop(enabled, join(folder, 'workbuddy-mcp.cjs'), folder, file)
  const read = () => JSON.parse(readFileSync(file, 'utf8'))
  set(true)
  set(true)
  assert.equal(read().mcpServers['beacon-local'].args[1], folder)
  assert.equal(read().mcpServers['beacon-local'].env.ELECTRON_RUN_AS_NODE, '1')
  set(false)
  assert.deepEqual(read(), config)
  for (const source of ['{', '{"mcpServers":{"beacon-local":{"command":"user"}}}']) {
    writeFileSync(file, source)
    assert.throws(() => set(true))
    assert.throws(() => set(false))
    assert.equal(readFileSync(file, 'utf8'), source)
  }
})

test('WorkBuddy 使用受限通用连接器，保留原有配置路径',()=>{
  assert.match(workBuddyPrompt,/beacon_task_list/)
  assert.doesNotMatch(workBuddyPrompt,/beacon_workbuddy_(next|reply)/)
  const bridge=readFileSync('apps/client/workbuddy-mcp.cjs','utf8')
  assert.match(bridge,/beacon-task-mcp/)
  assert.match(bridge,/WorkBuddy/)
})
test('Windows 检测兼容进程别名、产品名和安装目录，仅回传枚举依据', async () => {
  const { desktopStatus } = await import('../apps/client/workbuddy-probe.ts')
  for (const match of ['name','variant','path','install','product','window']) {
    const status = desktopStatus(match,false)
    assert.equal(status.state,'已运行')
    assert.ok(status.source)
  }
  assert.equal(desktopStatus('installed',false).state,'已安装 · 未发现运行进程')
  assert.equal(desktopStatus('absent',false).state,'未检测到')
  assert.equal(desktopStatus('C:/敏感目录',true).state,'已安装 · 运行状态未知')
})
