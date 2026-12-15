import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'
import { promisify } from 'node:util'

const exec = promisify(execFile)

export function workBuddyLocations(platform: NodeJS.Platform, home: string, env: NodeJS.ProcessEnv) {
  const names = ['WorkBuddy', 'WorkBuddy AI', 'WorkBuddyAI']
  if (platform === 'darwin') {
    return ['/Applications', posix.join(home, 'Applications')].flatMap((dir) =>
      names.flatMap((name) =>
        ['Electron', name].map((exe) => posix.join(dir, name + '.app', 'Contents', 'MacOS', exe)),
      ),
    )
  }
  if (platform !== 'win32') return []
  const local = env.LOCALAPPDATA || win32.join(home, 'AppData', 'Local')
  return [win32.join(local, 'Programs'), local, env.ProgramFiles, env['ProgramFiles(x86)']]
    .filter((p): p is string => !!p)
    .flatMap((dir) => names.flatMap((folder) => names.map((name) => win32.join(dir, folder, name + '.exe'))))
}

// 只取匹配状态。进程列表、路径和其他已安装程序不回传。
async function detect(platform: NodeJS.Platform) {
  const options = { windowsHide: true, timeout: 4500, maxBuffer: 4096, encoding: 'utf8' as const }
  if (platform === 'darwin') {
    try {
      await exec(
        '/usr/bin/pgrep',
        ['-if', '/WorkBuddy( ?AI)?[.]app/Contents/MacOS/(Electron|WorkBuddy( ?AI)?)([[:space:]]|$)'],
        options,
      )
      return 'running'
    } catch (e) {
      if ((e as { code?: number }).code === 1) return 'absent'
      throw e
    }
  }
  const powershell = win32.join(
    process.env.SystemRoot || 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  )
  const code = [
    "$ErrorActionPreference='SilentlyContinue'",
    "if(Get-Process -Name 'WorkBuddy','WorkBuddy AI','WorkBuddyAI','WorkBuddy-AI'){'running';exit}",
    "$keys='HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'",
    "if(Get-ItemProperty $keys | Where-Object { $_.DisplayName -match '^WorkBuddy( ?AI)?( |$)' } | Select-Object -First 1){'installed'}else{'absent'}",
  ].join(';')
  const { stdout } = await exec(powershell, ['-NoProfile', '-NonInteractive', '-Command', code], options)
  const state = stdout.trim()
  if (!['running', 'installed', 'absent'].includes(state)) throw Error('检测未返回有效状态')
  return state
}

export async function probeWorkBuddy(
  platform = process.platform,
  inspect = detect,
  exists: (file: string) => boolean = existsSync,
) {
  if (platform !== 'darwin' && platform !== 'win32') return '暂不支持'
  const installed = workBuddyLocations(platform, homedir(), process.env).some(exists)
  try {
    const state = await inspect(platform)
    if (state === 'running') return '已运行'
    return state === 'installed' || installed ? '已安装 · 未运行' : '未检测到'
  } catch {
    return installed ? '已安装 · 运行状态未知' : '检测失败'
  }
}
