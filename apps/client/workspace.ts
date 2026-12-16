import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { Order } from '../../packages/core/model.ts'
import { normalizeWorkDir, taskDirectory, type Workspace } from '../../packages/core/workspace.ts'

export function workspaceRoot(folder: string, parent?: string) {
  return parent ? join(parent, 'BeaconWork') : join(folder, 'workspaces')
}

// 逐级创建。已存在的链接、Windows 目录联接、文件均不能当作工作目录使用。
function child(parent: string, name: string) {
  const path = join(parent, name)
  try {
    mkdirSync(path, { mode: 0o700 })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
  const stat = lstatSync(path)
  if (!stat.isDirectory() || stat.isSymbolicLink() || relative(path, realpathSync.native(path)))
    throw Error('目录不可用')
  return path
}

function inside(parent: string, path: string) {
  const tail = relative(parent, path)
  return !isAbsolute(tail) && tail !== '..' && !tail.startsWith('..' + sep)
}

export function ensureRoot(folder: string, parent?: string) {
  try {
    const home = realpathSync.native(folder)
    if (!parent) return child(home, 'workspaces')
    const base = realpathSync.native(parent)
    if (!isAbsolute(parent) || relative(resolve(parent), base) || inside(home, base) ||
        inside(workspaceRoot(home, base), home)) throw Error()
    return child(base, 'BeaconWork')
  } catch {
    throw Error('请在 Beacon 数据目录之外选择可写的本机文件夹')
  }
}

export function prepareWorkspace(folder: string, parent: string | undefined, order: Order): Workspace {
  const taskId = order.task.id
  const orderId = order.id
  const attemptId = order.attempts.at(-1)?.id
  if (
    !attemptId ||
    ![taskId, orderId, attemptId].every((id) => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(id)) ||
    !order.workDir ||
    order.workDir !== normalizeWorkDir(order.workDir) ||
    order.workDir !== taskDirectory(order.task)
  ) throw Error('执行单运行目录无效，请重新下发')
  try {
    const root = ensureRoot(folder, parent)
    const cwd = order.workDir.split('/').reduce(child, root)
    const runDir = child(child(cwd, 'runs'), attemptId)
    const info = { taskId, orderId, attemptId }
    // 每次尝试独立留档，不写入凭据、业务资料或模型原文。
    const file = join(runDir, 'run.json')
    const meta = JSON.stringify(info)
    try {
      writeFileSync(file, meta, { mode: 0o600, flag: 'wx' })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      const stat = lstatSync(file)
      if (!stat.isFile() || stat.size !== meta.length || readFileSync(file, 'utf8') !== meta) throw error
    }
    return Object.freeze({ ...info, cwd, runDir })
  } catch {
    throw Error('无法准备运行目录，请在客户端检查磁盘、权限、目录联接及同名文件')
  }
}
