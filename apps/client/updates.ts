import { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync, mkdtempSync } from 'node:fs'
import { verify } from 'node:crypto'
import { join } from 'node:path'
import { publicKey } from '../../packages/core/trust.ts'
export type Envelope = { payload: string; signature: string }
export function atomic(file: string, value: unknown) {
  const tmp = file + '.' + crypto.randomUUID() + '.tmp'
  writeFileSync(tmp, JSON.stringify(value), { mode: 0o600, flush: true })
  // Windows 上读队列的进程可能短暂占用目标文件。只重试原子替换，绝不重放业务动作。
  for (const delay of [15, 35, 75, 150, 300, 0]) {
    try {
      renameSync(tmp, file)
      return
    } catch (err) {
      if (process.platform !== 'win32' || !delay ||
          !['EPERM', 'EBUSY', 'EACCES'].includes((err as NodeJS.ErrnoException).code || '')) throw err
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay)
    }
  }
}
export function read<T>(file: string, initial: T): T {
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : initial
}
export const versionPattern = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[a-zA-Z0-9]+)?$/
export function supportsMacTest(folder: string) {
  return read(join(folder, 'package.json'), { beaconMacTest: false }).beaconMacTest === true
}
export function unpack(box: Envelope, version: string) {
  if (
    !versionPattern.test(version) ||
    !verify(null, Buffer.from(box.payload), publicKey, Buffer.from(box.signature, 'base64'))
  )
    throw Error('更新签名无效')
  const pack = JSON.parse(box.payload) as { version: string; files: Record<string, string> }
  if (pack.version !== version || !pack.files['runner.cjs'] || !pack.files['client.cjs'])
    throw Error('组件版本不一致')
  for (const name of Object.keys(pack.files)) {
    if (!/^[a-zA-Z][\w.-]*\.(?:js|mjs|cjs|md|json|html|css|svg|png)$/.test(name)) throw Error('组件文件名无效')
  }
  return pack.files
}
export function install(folder: string, version: string, box: Envelope) {
  const files = unpack(box, version)
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const temp = mkdtempSync(join(folder, '.stage-'))
  for (const [name, b64] of Object.entries(files))
    writeFileSync(join(temp, name), Buffer.from(b64, 'base64'), { flag: 'wx', mode: 0o600 })
  atomic(join(temp, 'manifest.json'), box)
  renameSync(temp, join(folder, version))
}
// 仅随 Windows 测试安装包启动的进程持有该对象，网络数据不能指定目录或校验函数。
export type WindowsBundle = { version: string; verify: () => string }
export function checkPack(folder: string, version: string, bundle?: WindowsBundle) {
  if (!versionPattern.test(version)) throw Error('组件版本非法')
  if (bundle && version === bundle.version) return bundle.verify()
  const dir = join(folder, version)
  const files = unpack(read(join(dir, 'manifest.json'), { payload: '', signature: '' }), version)
  for (const [name, data] of Object.entries(files)) {
    if (readFileSync(join(dir, name), 'base64') !== data) throw Error('已安装组件完整性异常')
  }
  return dir
}
