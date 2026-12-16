import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { probeWorkBuddy, desktopStatus, windowsDesktop } from './workbuddy-probe.ts'

const exec = promisify(execFile)

export async function desktopEnvironment(onDsh?: (root?: string) => void): Promise<Record<string, string>> {
  const darwin = process.platform === 'darwin'
  const win = process.platform === 'win32'
  const locations = darwin
    ? ['/Applications', join(homedir(), 'Applications')].map((root) =>
        join(root, 'DeepSeek Harness.app', 'Contents'),
      )
    : [
        process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs'),
        process.env.ProgramFiles,
        process.env.LOCALAPPDATA,
      ].flatMap((root) =>
        root ? ['DeepSeek Harness', 'DeepSeekHarness', 'deepseek-harness'].map((n) => join(root, n)) : [],
      )
  const installed = locations.some((dir) =>
    existsSync(join(dir, darwin ? 'MacOS/DeepSeek Harness' : 'DeepSeek Harness.exe')),
  )
  const cli = locations.some((dir) =>
    ['dsh', 'dsh.cmd', 'dsh.exe'].some((n) =>
      existsSync(join(dir, darwin ? 'Resources' : 'resources', 'runtime', 'cli', 'bin', n)),
    ),
  )
  const report = win ? await windowsDesktop().catch(() => undefined) : undefined
  onDsh?.(report?.dshRoot || locations.find(dir => existsSync(join(dir, 'DeepSeek Harness.exe'))))
  const buddy = await probeWorkBuddy(
    process.platform,
    win
      ? async () => {
          if (
            !report ||
            (!['absent', 'installed'].includes(report.wb) && !desktopStatus(report.wb, false).source)
          )
            throw Error()
          return desktopStatus(report.wb, false).source ? 'running' : report.wb
        }
      : undefined,
  )
  const env: Record<string, string> = { WorkBuddy: buddy }
  if (win && report) {
    const source = desktopStatus(report.wb, false).source
    if (source) env['WorkBuddy 识别依据'] = source
    if (report.wb === 'absent' || report.wb === 'installed')
      env.WorkBuddy = desktopStatus(report.wb, buddy.startsWith('已安装')).state
  }
  let state = report?.dsh
  if (darwin) {
    try {
      await exec(
        '/usr/bin/pgrep',
        ['-if', '/DeepSeek Harness[.]app/Contents/MacOS/DeepSeek Harness([[:space:]]|$)'],
        { timeout: 2500 },
      )
      state = 'name'
    } catch (e) {
      if ((e as { code?: number }).code === 1) state = 'absent'
    }
  }
  env.DSH = desktopStatus(state, installed).state
  env['DSH 命令行'] = cli || report?.cli ? '已找到' : '未检测到'
  return env
}
