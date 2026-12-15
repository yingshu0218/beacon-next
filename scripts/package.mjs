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
  readdirSync,
  existsSync,
} from 'node:fs'
import { resolve, join } from 'node:path'
import { homedir } from 'node:os'
const build = mkdtempSync(resolve('dist/pack-'))
const downloads = resolve('release/downloads')
const app = resolve('dist/app')
const version = JSON.parse(JSON.parse(readFileSync(join(app, 'builtin.json'), 'utf8')).payload).version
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
  sh('unzip', ['-q', archive, '-d', dir])
  renameSync(join(dir, 'electron.exe'), join(dir, 'Beacon.exe'))
  cpSync(app, join(dir, 'resources/app'), { recursive: true })
  sh('zip', ['-q', '-r', '-3', join(build, 'client.zip'), '.'], dir)
  copyFileSync('scripts/windows/main.go', join(build, 'main.go'))
  const name = 'Beacon-Setup-' + version + '-x64.exe'
  sh('go', ['build', '-trimpath', '-ldflags=-s -w -H=windowsgui', '-o', join(downloads, name), 'main.go'], build, {
    CGO_ENABLED: '0',
    GOOS: 'windows',
    GOARCH: 'amd64',
    GOCACHE: resolve('.local/go-cache'),
    GOPROXY: 'off',
  })
  asset('Beacon 客户端', 'Windows x64', name)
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
  const name = 'Beacon-' + version + '-mac-arm64.zip'
  sh('ditto', ['-c', '-k', '--keepParent', bundle, join(downloads, name)])
  asset('Beacon 客户端', 'macOS · Apple 芯片', name)
}
if (!process.argv.includes('--mac')) windows()
if (process.platform === 'darwin' && !process.argv.includes('--win')) mac()
writeFileSync('release/downloads.json', JSON.stringify(entries, null, 2))
writeFileSync('dist/latest-build', build)
console.log(entries.map((a) => a.url))
