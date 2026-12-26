import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { z } from 'zod'
import { atomic } from './updates.ts'

export const workBuddyPrompt = '请用 beacon_task_list 查看已下发任务，在指定项目工作目录中领取我明确指定的执行单。阅读随单 Skill 与规范，所有真实操作只使用授权的 beacon_task_ego，提交客观证据，未决不重发。'

export function configureDesktop(
  enabled: boolean,
  bridge: string,
  folder: string,
  file = join(homedir(), '.workbuddy', 'mcp.json'),
  command = process.execPath,
) {
  if (!enabled && !existsSync(file)) return
  let config
  try {
    const raw = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) : {}
    config = z.looseObject({ mcpServers: z.record(z.string(), z.unknown()).optional() }).parse(raw)
  } catch {
    throw Error('无法解析 WorkBuddy 的 mcp.json，已保留原文件。请先核对 JSON 格式')
  }
  const servers = (config.mcpServers ??= {})
  if (Object.hasOwn(servers, 'beacon-local')) {
    const entry = servers['beacon-local'] as { args?: string[] } | null
    if (
      !Array.isArray(entry?.args) ||
      entry.args[1] !== folder ||
      basename(String(entry.args[0])) !== 'workbuddy-mcp.cjs'
    )
      throw Error('WorkBuddy 已有同名连接器 beacon-local，未覆盖原配置')
  } else if (!enabled) return
  if (enabled) {
    servers['beacon-local'] = {
      command,
      args: [bridge, folder],
      env: { ELECTRON_RUN_AS_NODE: '1' },
    }
  } else delete servers['beacon-local']
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  atomic(file, config)
}
