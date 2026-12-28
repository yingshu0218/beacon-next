import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  cpSync,
  copyFileSync,
  readFileSync,
  writeFileSync,
  renameSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  readdirSync,
  existsSync,
} from 'node:fs'
import { resolve, join } from 'node:path'
import { homedir, tmpdir } from 'node:os'
const downloads = resolve('release/downloads')
const winTest = process.argv.includes('--win-test')
const app = resolve(winTest ? 'dist/app-windows-test' : 'dist/app')
if (winTest && (process.argv.includes('--mac') || process.argv.includes('--mac-test')))
  throw Error('Windows 测试安装包不能和 Mac 一起打包')
const macTest = process.argv.includes('--mac-test')
if (macTest && (process.platform !== 'darwin' || process.argv.includes('--win')))
  throw Error('--mac-test 仅适用于 macOS 测试包')
const version = winTest ? JSON.parse(readFileSync(join(app, 'package.json'), 'utf8')).version
  : JSON.parse(JSON.parse(readFileSync(join(app, 'builtin.json'), 'utf8')).payload).version
if (winTest && !/^\d+\.\d+\.\d+-wintest$/.test(version)) throw Error('请先构建 Windows 测试组件')
// Keep intermediate .app bundles out of the project and Spotlight's application results.
const build = mkdtempSync(join(tmpdir(), 'beacon-pack-'))
const sh = (cmd, args, cwd = build, env = {}) =>
  execFileSync(cmd, args, { cwd, stdio: 'inherit', env: { ...process.env, ...env } })
const sha = (f) => createHash('sha256').update(readFileSync(f)).digest('hex')
const entries = []
function asset(name, platform, file) {
  const path = join(downloads, file)
  entries.push({
    name,
    platform,
    version,
    url: '/downloads/' + file,
    sha256: sha(path),
    size: readFileSync(path).length,
  })
}
function check(path, expected) {
  if (sha(path) !== expected) throw Error('Electron 40.10.2 校验不通过')
}
function windows() {
  const archive = resolve(process.env.ELECTRON_WINDOWS || '.local/cache/win.zip')
  check(archive, '25ea6cfdc06deba58dafa6a3fc1fbd6dcda9e06a14035150ee1d9f73bca2e651')
  const dir = join(build, 'win')
  const native = process.platform === 'win32'
  if (native) sh('7z.exe', ['x', '-bso0', '-bsp0', '-o' + dir, archive])
  else sh('unzip', ['-q', archive, '-d', dir])
  renameSync(join(dir, 'electron.exe'), join(dir, 'Beacon.exe'))
  const packaged = join(dir, 'resources/app')
  cpSync(app, packaged, { recursive: true })
  if (winTest) {
    const manifest = JSON.parse(readFileSync('release/windows-test/' + version + '.json', 'utf8'))
    assert.equal(manifest.version, version)
    assert.deepEqual(readdirSync(packaged).sort(), ['component', 'main.cjs', 'package.json'])
    assert.deepEqual(readdirSync(join(packaged,'component')).sort(), manifest.files.sort(), '安装包文件与组件清单不符')
  }
  if (native) sh('7z.exe', ['a', '-bso0', '-bsp0', '-tzip', '-mx=3', join(build, 'client.zip'), '.'], dir)
  else sh('zip', ['-q', '-r', '-3', join(build, 'client.zip'), '.'], dir)
  copyFileSync('scripts/windows/main.go', join(build, 'main.go'))
  const name = 'Beacon-Setup-' + version + '-x64.exe'
  sh('go', ['build', '-trimpath', '-ldflags=-s -w -H=windowsgui', '-o', join(downloads, name), 'main.go'], build, {
    CGO_ENABLED: '0',
    GOOS: 'windows',
    GOARCH: 'amd64',
    GOCACHE: resolve('.local/go-cache'),
    GOPROXY: 'off',
  })
  asset(winTest ? 'Beacon Windows 测试客户端' : 'Beacon 客户端', 'Windows x64', name)
}
function mac() {
  const cache = join(homedir(), 'Library/Caches/electron')
  const zip =
    process.env.ELECTRON_MAC ||
    readdirSync(cache)
      .map((d) => join(cache, d, 'electron-v40.10.2-darwin-arm64.zip'))
      .find((f) => existsSync(f))
  if (!zip) throw Error('请配置 ELECTRON_MAC 指向 macOS arm64 运行时')
  check(zip, 'e889b35e399f374f5dca932195287b373c4b43f8bf242e50c35f88a751511a13')
  sh('ditto', ['-x', '-k', resolve(zip), build])
  const bundle = join(build, 'Beacon.app')
  renameSync(join(build, 'Electron.app'), bundle)
  const contents = join(bundle, 'Contents'),
    rs = join(contents, 'Resources')
  cpSync(app, join(rs, 'app'), { recursive: true })
  if (macTest) writeFileSync(join(rs, 'app', 'mac-test.json'), '{"test":true}')
  for (const f of ['LICENSE', 'LICENSES.chromium.html'])
    if (existsSync(join(build, f))) copyFileSync(join(build, f), join(rs, f))
  for (const [k, v] of Object.entries({
    CFBundleIdentifier: 'fun.fpigeon.beacon',
    CFBundleName: 'Beacon',
    CFBundleDisplayName: 'Beacon',
    CFBundleShortVersionString: version,
    CFBundleVersion: version,
  })) {
    sh('plutil', ['-replace', k, '-string', v, join(contents, 'Info.plist')])
  }
  const png = readFileSync('dist/component/mark.png'),
    header = Buffer.alloc(16)
  header.write('icns')
  header.writeUInt32BE(16 + png.length, 4)
  header.write('ic07', 8)
  header.writeUInt32BE(8 + png.length, 12)
  writeFileSync(join(rs, 'electron.icns'), Buffer.concat([header, png]))
  sh('codesign', ['--force', '--deep', '--sign', '-', '--timestamp=none', bundle])
  sh('codesign', ['--verify', '--deep', '--strict', bundle])
  const name = 'Beacon-' + version + (macTest ? '-test' : '') + '-mac-arm64.zip'
  sh('ditto', ['-c', '-k', '--keepParent', bundle, join(downloads, name)])
  asset(macTest ? 'Beacon 测试客户端（无需钥匙串）' : 'Beacon 客户端', 'macOS · Apple 芯片', name)
}
try {
  if (macTest && existsSync('release/downloads.json'))
    entries.push(
      ...JSON.parse(readFileSync('release/downloads.json', 'utf8')).filter((a) => !a.platform.startsWith('macOS')),
    )
  if (!process.argv.includes('--mac') && !macTest) windows()
  if (winTest && existsSync('release/downloads.json')) {
    entries.push(...JSON.parse(readFileSync('release/downloads.json', 'utf8')).filter(a =>
      !/^\/downloads\/Beacon-Setup-.*-x64\.exe$/.test(a.url)))
  }
  if (!winTest && process.platform === 'darwin' && !process.argv.includes('--win')) mac()
  writeFileSync('release/downloads.json', JSON.stringify(entries, null, 2))
  console.log(entries.map((a) => a.url))
} finally {
  rmSync(build, { recursive: true, force: true })
}
