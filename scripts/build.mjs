import { build } from 'esbuild'
import { build as vite } from 'vite'
import { mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs'
import { deflateSync, crc32 } from 'node:zlib'
import { sign, verify } from 'node:crypto'
import { publicKey } from '../packages/core/trust.ts'
import { standardFor, scenarios } from '../packages/runtime/standard.ts'
import { appVersion } from '../apps/client/version.ts'

for (const dir of ['dist/app', 'dist/component', 'release/components', 'release/downloads'])
  mkdirSync(dir, { recursive: true })
const pack = (entry, out) =>
  build({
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
  pack('apps/client/main.ts', 'dist/component/client.cjs'),
  pack('apps/client/boot.ts', 'dist/app/main.cjs'),
  pack('packages/runtime/run.ts', 'dist/component/runner.cjs'),
])
if (!process.argv.includes('--client-only')) await vite({ root: 'apps/web', logLevel: 'warn' })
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
for (const folder of ['components/ego', 'docs/operations', 'dist/component', 'apps/client']) {
  for (const name of readdirSync(folder)) {
    if (!/\.(?:cjs|js|json|mjs|html|css|md|png)$/.test(name) || ['README.md', 'package.json'].includes(name))
      continue
    files[name] = readFileSync(folder + '/' + name, 'base64')
  }
}
files['package.json'] = Buffer.from('{"type":"module","beaconMacTest":true}').toString('base64')
files['actions.json'] = Buffer.from(
  JSON.stringify(Object.fromEntries(scenarios.map((s) => [s, standardFor(s)]))),
).toString('base64')
const version = process.env.BEACON_VERSION || appVersion
if (!/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9]+)?$/.test(version)) throw Error('版本格式无效')
const payload = JSON.stringify({ version, published: Date.now(), taskWorkspace: true, folderAgent: true, dshAgent: true, dshAuto: true, files })
const privatePath = process.env.BEACON_SIGNING_KEY || '.local/updates.key'
if (process.argv.includes('--prepare-signing')) {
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
