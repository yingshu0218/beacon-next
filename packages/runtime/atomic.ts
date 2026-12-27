import { renameSync } from 'node:fs'

export function commitFile(tmp:string,file:string) {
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
