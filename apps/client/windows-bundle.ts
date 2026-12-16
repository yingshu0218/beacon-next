import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { WindowsBundle } from './updates.ts'

export type WindowsBuild = { version: string; hashes: Record<string, string> }

// 哈希由构建机写进测试启动器。只检查本安装包中的文件，不读取中台下发的摘要。
export function windowsBundle(dir: string, { version, hashes }: WindowsBuild): WindowsBundle {
  if (!/^\d+\.\d+\.\d+-wintest$/.test(version) || !hashes['client.cjs'] || !hashes['runner.cjs'])
    throw Error('Windows 测试包版本或文件清单无效')
  return {
    version,
    verify() {
      for (const [name, hash] of Object.entries(hashes)) {
        if (!/^[a-zA-Z][\w.-]+$/.test(name) ||
            createHash('sha256').update(readFileSync(join(dir, name))).digest('hex') !== hash)
          throw Error('Windows 测试包文件不完整，请重新安装')
      }
      return dir
    },
  }
}
