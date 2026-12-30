import { build } from 'esbuild'
import { build as vite } from 'vite'
import { mkdirSync, rmSync, readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs'
import { deflateSync, crc32 } from 'node:zlib'
import { createHash, sign, verify } from 'node:crypto'
import { publicKey } from '../packages/core/trust.ts'
import { createRequire } from 'node:module'
import { appVersion } from '../apps/client/version.ts'

for (const dir of ['dist/app', 'dist/component', 'release/components', 'release/downloads'])
  mkdirSync(dir, { recursive: true })
const winTest = process.argv.includes('--win-test')
const pack = (entry, out, define = {}) =>
  build({
    define,
    entryPoints: [entry],
    outfile: out,
    platform: 'node',
    format: 'cjs',
    target: 'node24',
    bundle: true,
    external: ['electron'],
    logLevel: 'warning',
  })
await Promise.all([
  pack('apps/server/main.ts', 'dist/server.cjs'),
  pack('apps/client/main.ts', 'dist/component/client.cjs', {
    BEACON_EXECUTION_SKILL: JSON.stringify(readFileSync('apps/web/public/skills/beacon-execution/SKILL.md','utf8')),
    BEACON_GUIDES: JSON.stringify(Object.fromEntries(['ego-operation-guide.md', 'xiaohongshu-human-ops.md']
      .map(name => [name, readFileSync('docs/operations/' + name, 'utf8')]))),
  }),
  pack('apps/client/boot.ts', 'dist/app/main.cjs'),
  pack('packages/runtime/task-tools.ts', 'dist/component/runner.cjs'),
])
if (!process.argv.includes('--client-only')) {
  await vite({ root: 'apps/web', logLevel: 'warn' })
  writeFileSync('dist/web/douyin-comments.md', readFileSync('docs/operations/douyin-comments.md'))
  writeFileSync('dist/web/douyin-comment-dm.md', readFileSync('docs/operations/douyin-comment-dm.md'))
}
const writeJSON = (file, data) => writeFileSync(file, JSON.stringify(data))
writeJSON('dist/app/package.json', {
  name: 'beacon',
  productName: 'Beacon',
  version: appVersion,
  main: 'main.cjs',
})
// Render the Beacon mark to a small portable tray icon without any native dependencies.
function icon(size) {
  const png = [Buffer.from('89504e470d0a1a0a', 'hex')]
  const int = (n) => {
    const b = Buffer.alloc(4)
    b.writeUInt32BE(n)
    return b
  }
  function chunk(type, data) {
    const bytes = Buffer.concat([Buffer.from(type), data])
    png.push(int(data.length), bytes, int(crc32(bytes)))
  }
  chunk('IHDR', Buffer.concat([int(size), int(size), Buffer.from([8, 6, 0, 0, 0])]))
  const pixels = []
  for (let j = 0; j < size; j++) {
    pixels.push(0)
    for (let i = 0; i < size; i++) {
      const x = ((i + 0.5) / size) * 40,
        y = ((j + 0.5) / size) * 40
      const points = [
        [7.5, 26.5],
        [16.6, 16.9],
        [22.7, 22.9],
        [32.7, 11.9],
      ]
      const white = points.slice(1).some(([a, b], k) => {
        const [u, v] = points[k],
          dx = a - u,
          dy = b - v,
          t = Math.max(0, Math.min(1, ((x - u) * dx + (y - v) * dy) / (dx ** 2 + dy ** 2)))
        return Math.hypot(x - u - t * dx, y - v - t * dy) < 2
      })
      pixels.push(
        ...(white
          ? [255, 255, 255, 255]
          : [
              73,
              64,
              218,
              Math.hypot(Math.max(0, Math.abs(x - 20) - 10), Math.max(0, Math.abs(y - 20) - 10)) > 10 ? 0 : 255,
            ]),
      )
    }
  }
  chunk('IDAT', deflateSync(Buffer.from(pixels)))
  chunk('IEND', Buffer.alloc(0))
  return Buffer.concat(png)
}
writeFileSync('dist/component/mark.png', icon(128))
const files = {}
files['hermes-plugin.json']=Buffer.from(JSON.stringify({source:readFileSync('apps/client/hermes-plugin.py','utf8')})).toString('base64')
for (const folder of ['components/ego', 'docs/operations', 'dist/component', 'apps/client']) {
  for (const name of folder === 'dist/component' ? ['client.cjs','runner.cjs','mark.png'] : readdirSync(folder)) {
    if (!/\.(?:cjs|js|json|mjs|html|css|md|png)$/.test(name) || ['README.md', 'package.json'].includes(name))
      continue
    if(folder==='docs/operations' && !['ego-operation-guide.md','ego-executor-instructions.md','xiaohongshu-human-ops.md','douyin-comments.md','douyin-comment-dm.md'].includes(name))continue
    const data = readFileSync(folder + '/' + name)
    files[name] = folder==='docs/operations'
      ? Buffer.from(data.toString('utf8').replaceAll('](action-tables/', '](')).toString('base64')
      : data.toString('base64')
  }
}
for (const name of ['dy_mutual.md','xhs_mutual.md'])
  files[name] = readFileSync('docs/operations/action-tables/' + name, 'base64')
// 安装包只允许平铺文件。打包时校验最终链接，避免仅在仓库中可打开。
for (const [name, data] of Object.entries(files)) {
  if (!name.endsWith('.md')) continue
  const text = Buffer.from(data, 'base64').toString('utf8')
  for (const [, link] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
    if (/^(?:#|\/|[a-z]+:)/i.test(link)) continue
    const target = decodeURIComponent(link.split('#')[0]).replace(/^\.\//, '')
    if (!Object.hasOwn(files,target)) throw Error('组件文档链接失效 '+name+' → '+target)
  }
}
files['package.json'] = Buffer.from('{"type":"module","beaconMacTest":true}').toString('base64')
files['actions.json'] = Buffer.from(
  JSON.stringify({protocol:2,tools:createRequire(import.meta.url)('../dist/component/runner.cjs').toolInventory(),
    tender_research:['collection','notice'],authorization:'工具以领取时实际授权为准'}),
).toString('base64')
const version = process.env.BEACON_VERSION || (winTest ? appVersion + '-wintest' : appVersion)
if (!/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9]+)?$/.test(version)) throw Error('版本格式无效')
const payload = JSON.stringify({ version, taskProtocol:2, published: Date.now(), taskWorkspace: true, folderAgent: true, dshAgent: true, dshAuto: true, files })
const privatePath = process.env.BEACON_SIGNING_KEY || '.local/updates.key'
if (winTest) {
  if (!/^\d+\.\d+\.\d+-wintest$/.test(version) || process.argv.includes('--prepare-signing'))
    throw Error('Windows 测试包需使用独立的 x.y.z-wintest 版本')
  const root = 'dist/app-windows-test'
  const hashes = {}
  // 每次重新生成独立测试包，不能把上版已删除的文件带进安装器。
  rmSync(root, {recursive:true, force:true})
  mkdirSync(root + '/component', { recursive: true })
  for (const [name, value] of Object.entries(files)) {
    const bytes = Buffer.from(value, 'base64')
    hashes[name] = createHash('sha256').update(bytes).digest('hex')
    writeFileSync(root + '/component/' + name, bytes)
  }
  await pack('apps/client/windows-boot.ts', root + '/main.cjs', { WINDOWS_BUILD: JSON.stringify({version, hashes}) })
  writeJSON(root + '/package.json', { name: 'beacon', productName: 'Beacon', version, main: 'main.cjs' })
  // 中台只登记安装包的能力和文件名，不提供可下载的独立测试组件。
  mkdirSync('release/windows-test', { recursive: true })
  writeJSON('release/windows-test/' + version + '.json', { ...JSON.parse(payload), files: Object.keys(files) })
  console.log('已构建 Windows 测试版 ' + version + '，使用安装包内置组件')
} else if (process.argv.includes('--prepare-signing')) {
  const target = 'dist/component-' + version + '.payload.json'
  writeFileSync(target, payload)
  console.log('已生成待签名文件 ' + target + '，不可直接发布。')
} else if (!existsSync(privatePath)) {
  console.log('完成源代码构建。未配置签名私钥，跳过发行包。')
} else {
  const signature = sign(null, Buffer.from(payload), readFileSync(privatePath)).toString('base64')
  if (!verify(null, Buffer.from(payload), publicKey, Buffer.from(signature, 'base64')))
    throw Error('发行私钥不匹配')
  writeJSON('dist/app/builtin.json', { payload, signature })
  writeJSON('release/components/' + version + '.json', { payload, signature })
  console.log('已构建并签名 ' + version + '，共 ' + Object.keys(files).length + ' 个文件')
}
