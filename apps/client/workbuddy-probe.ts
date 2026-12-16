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
  const { wb } = await windowsDesktop()
  if (desktopStatus(wb, false).source) return 'running'
  if (wb === 'installed' || wb === 'absent') return wb
  throw Error('检测未返回有效状态')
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

// 仅在本机匹配两个目标应用。进程、窗口、安装路径和其他软件清单都不离开本机。
export const desktopScript = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
$apps = @(Get-Process -ErrorAction Stop)
$keys = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*','HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*','HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*'
$installed = @(Get-ItemProperty $keys | Where-Object { $_.DisplayName -match 'Work[ _-]*Buddy|DeepSeek[ _-]*Harness' })
function Get-DesktopStatus([string]$pattern) {
  $entries = @($installed | Where-Object { $_.DisplayName -match $pattern })
  $paths = @($entries | ForEach-Object { if ($_.InstallLocation) { $_.InstallLocation.TrimEnd('\') + '\' } })
  $current = @($apps | Where-Object { $_.ProcessName -match $pattern -and $_.ProcessName -notmatch 'updat|unins|crashpad|setup|helper' })
  if ($current.Count -gt 0) {
    if ($current.ProcessName -match '^(WorkBuddy|WorkBuddy AI|WorkBuddyAI|WorkBuddy-AI)$') { return 'name' }
    return 'variant'
  }
  foreach ($proc in $apps) {
    if ($proc.ProcessName -match '^(chrome|msedge|firefox|brave|opera|iexplore|explorer|powershell|pwsh|cmd|WindowsTerminal|ApplicationFrameHost)$|updat|unins|crashpad|setup|helper') { continue }
    $path = $proc.Path
    if ($path -and $path -match ('\\[^\\]*' + $pattern + '[^\\]*\\[^\\]+\.exe$')) { return 'path' }
    foreach ($dir in $paths) {
      if ($path -and $dir.Length -gt 5 -and $dir -match $pattern -and $path.StartsWith($dir,[StringComparison]::OrdinalIgnoreCase)) { return 'install' }
    }
    if ($proc.MainWindowHandle -ne 0 -or $proc.ProcessName -match 'buddy|electron|deepseek|harness|tencent') {
      $info = $proc.MainModule.FileVersionInfo
      if ($info.ProductName -match $pattern -or $info.FileDescription -match $pattern) { return 'product' }
      if ($proc.MainWindowTitle -match ('^' + $pattern + '( AI)?($| [-|])') -and $proc.ProcessName -match 'buddy|electron|deepseek|harness|tencent') { return 'window' }
    }
  }
  if ($entries.Count -gt 0) { return 'installed' }
  return 'absent'
}
$wb = Get-DesktopStatus 'Work[ _-]*Buddy'
$dsh = Get-DesktopStatus 'DeepSeek[ _-]*Harness'
$cli = [bool](Get-Command dsh.exe,dsh.cmd,dsh.bat -CommandType Application -ErrorAction SilentlyContinue)
$dshRoot = $null
foreach ($app in $apps | Where-Object { $_.ProcessName -match 'DeepSeek[ _-]*Harness' }) {
  if ($app.Path) {
    $bin = Join-Path (Split-Path $app.Path) 'resources\runtime\cli\bin'
    if (Test-Path (Join-Path $bin 'dsh*')) { $cli = $true; $dshRoot = Split-Path $app.Path }
  }
}
if (!$dshRoot) {
  $dshRoot = $installed | Where-Object { $_.DisplayName -match 'DeepSeek[ _-]*Harness' } | Select-Object -First 1 -ExpandProperty InstallLocation
}
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
[PSCustomObject]@{ wb=$wb; dsh=$dsh; cli=$cli; dshRoot=$dshRoot } | ConvertTo-Json -Compress
`

const evidence: Record<string, string> = {
  name: '标准进程名',
  variant: '其他进程名',
  path: '程序路径',
  install: '安装目录',
  product: '产品信息',
  window: '应用窗口',
}
export function desktopStatus(value: unknown, installed: boolean) {
  if (typeof value === 'string' && Object.hasOwn(evidence, value))
    return { state: '已运行', source: evidence[value] }
  if (value === 'absent' || value === 'installed')
    return { state: installed || value === 'installed' ? '已安装 · 未发现运行进程' : '未检测到' }
  return { state: installed ? '已安装 · 运行状态未知' : '检测失败' }
}

export async function windowsDesktop() {
  const powershell = win32.join(
    process.env.SystemRoot || 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  )
  const { stdout } = await exec(powershell, ['-NoProfile', '-NonInteractive', '-Command', desktopScript], {
    windowsHide: true,
    timeout: 9000,
    maxBuffer: 4096,
    encoding: 'utf8',
  })
  const { wb, dsh, cli, dshRoot } = JSON.parse(stdout.trim())
  return { wb, dsh, cli: cli === true, dshRoot: typeof dshRoot === 'string' ? dshRoot : undefined }
}
