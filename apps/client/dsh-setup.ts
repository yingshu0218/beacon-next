import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parse } from 'yaml'
import { saveText } from './handbook.ts'

const id = 'beacon-manual'
const entry = 'dsh-manual.mjs'
const profile = (name:string) => join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'profiles', name)
export function refreshWorker(source:string,folder:string,dir=profile('beacon-worker')){
  // 仅维护已显式关联本机 Beacon 的专用执行配置，不新增插件或修改模型。
  return configureManual(source,folder,dir,true)
}
export function configureManual(source: string, folder: string, dir = profile('desktop'), refreshOnly = false) {
  const path = join(dir, 'cordis.patch.yml')
  if (!existsSync(join(dir, 'package.json'))) {
    if (refreshOnly) return false
    throw Error('请先在本机打开一次 DSH 桌面版')
  }
  const raw = existsSync(path) ? readFileSync(path, 'utf8') : ''
  const rows = parse(raw, { logLevel: 'silent' }) ?? []
  if (!Array.isArray(rows)) throw Error('DSH 用户配置格式异常')
  const found = rows.flatMap(r => Array.isArray(r?.insert) ? r.insert : [r]).find(r => r?.id === id)
  if (!found && refreshOnly) return false
  const plugin = { id, name: './' + entry, config: { folder } }
  if (found && (found.name !== plugin.name || found.config?.folder !== folder || found.disabled))
    throw Error('DSH 中已有其他同名接入，已保留原配置')
  const bytes = readFileSync(join(source, entry), 'utf8')
  const installed = join(dir, entry)
  const current = existsSync(installed) && readFileSync(installed, 'utf8')
  if (current && !found && current !== bytes) throw Error('DSH 接入文件名冲突')
  if (current !== bytes) saveText(dir, entry, bytes)
  if (!found) {
    const next = raw + '\n- insert: ' + JSON.stringify([plugin]) + '\n'
    if (parse(next, { logLevel: 'silent' })?.at(-1)?.insert?.[0]?.id !== id ||
        (existsSync(path) && readFileSync(path, 'utf8') !== raw)) throw Error('DSH 配置已变化，请刷新后重新接入')
    saveText(dir, 'cordis.patch.yml', next)
  }
  return true
}
