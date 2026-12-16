import { createRequire } from 'node:module'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  diagnosticErrors,
  diagnosticSteps,
  type DiagnosticRequest,
  type DiagnosticError,
} from '../../packages/core/diagnostics.ts'
import { invokeEgo, renderScreeningScript } from '../../packages/runtime/ego.ts'
import type { Order } from '../../packages/core/model.ts'
import { prepareWorkspace } from './workspace.ts'
import { folderDecide } from './folder-agent.ts'
import { checkPack, type WindowsBundle } from './updates.ts'

// 实际加载当前执行器，只注入内存动作。与业务队列、账号台账、模型及真实浏览器隔离。
async function smoke(dir: string, signal: AbortSignal) {
  const { run } = createRequire(join(dir, 'package.json'))(join(dir, 'runner.cjs'))
  const folder = mkdtempSync(join(tmpdir(), 'beacon-self-check-'))
  try {
    const calls: string[] = []
    const probe = {
      id: 'check', task: { id: 'probe', workDir: '隔离/协作' }, workDir: '隔离/协作', attempts: [{ id: 'first' }],
    } as Order
    const workspace = prepareWorkspace(folder, undefined, probe)
    const peer = prepareWorkspace(folder, undefined, probe)
    if (workspace.cwd !== peer.cwd || workspace.runDir !== peer.runDir) return false
    const order: Order = {
      ...probe,
      task: {
        ...probe.task,
        kind: 'dy_leads',
        mode: 'folder',
        name: '隔离验收',
        limit: 1,
        params: { intent: ['报名'] },
        nodes: [{ type: 'run', label: '验收' }],
      },
      project: { id: 'project', keywords: ['验收'], name: '临时项目', description: '', audience: '', accounts: [] },
      account: { platform: '抖音', account: 'test', profile: 'test' },
      start: Date.now() - 1000,
      deadline: Date.now() + 5000,
      write: false,
    }
    const decide = folderDecide(order, signal, workspace)
    const replies = new Set<string>()
    const request = join(peer.runDir, 'request.json')
    const stats = await run({
      folder,
      workspace,
      signal,
      scripts: dir,
      order,
      decide: async (goal: string, input: unknown) => {
        const pending = decide(goal, input)
        try {
          const item = JSON.parse(readFileSync(request, 'utf8'))
          if (item.goal !== goal || !/^answer-[0-9a-f-]{36}\.json$/.test(item.replyFile)) throw Error()
          replies.add(item.replyFile)
          const response = item.input.choices ? { count: 1 } : { indexes: [0] }
          writeFileSync(join(peer.runDir, item.replyFile), JSON.stringify(response), { flag: 'wx' })
        } catch {
          await pending.catch(() => {})
          throw Error('隔离回执文件不可用')
        }
        return pending
      },
      tool: async (op: string) => {
        calls.push(op)
        return {
          identity: 'test',
          notes: [{ href: 'https://example.invalid/test' }],
          comments: [{ comment_id: '1', text: '报名' }],
        }
      },
      progress: async () => {},
    })
    return (
      replies.size === 2 &&
      !existsSync(request) &&
      stats.selected === 1 &&
      !stats.sent &&
      calls.join(',') === 'check,search,read_comments,end'
    )
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}

export async function runDiagnostic(
  request: DiagnosticRequest,
  folder: string,
  executable: string | undefined,
  signal: AbortSignal,
  refresh: () => Promise<string[]>,
  progress: (passed: number) => void,
  bundle?: WindowsBundle,
): Promise<DiagnosticError | undefined> {
  const { id, kind, profile, platform, expected, version } = request
  let failure: DiagnosticError = 'package'
  try {
    const dir = checkPack(join(folder, 'versions'), version, bundle)
    progress(1)
    if (kind === 'environment') {
      failure = 'runner'
      if (!(await smoke(dir, signal))) return 'runner'
      progress(2)
    }
    failure = 'ego'
    const profiles = await refresh()
    signal.throwIfAborted()
    if (kind === 'environment') {
      progress(3)
      if (!profiles.length) return 'profile'
      progress(4)
      return
    }
    if (!profile || !profiles.includes(profile)) return 'profile'
    progress(2)
    const source = readFileSync(join(dir, 'diagnostic-flow.js'), 'utf8')
    const result = await invokeEgo(
      renderScreeningScript(source, folder, { id, kind, profile, platform, expected }, dir, folder),
      folder,
      signal,
      executable,
      60000,
    )
    const count = diagnosticSteps[kind].length
    if (!Number.isInteger(result.passed) || result.passed < 2 || result.passed > count) return 'ego'
    if (result.passed === count && result.error) return 'ego'
    progress(result.passed)
    if (result.passed === count) return
    return typeof result.error === 'string' && Object.hasOwn(diagnosticErrors, result.error)
      ? (result.error as DiagnosticError)
      : 'ego'
  } catch {
    return signal.aborted ? 'interrupted' : failure
  }
}

// 只由设备和版本限定的签名授权调用。登录核验不配置绑定，不返回账号标识。
export async function checkXhsSession(
  folder: string, executable: string | undefined, version: string, profile: string, alias: string,
  id: string, signal: AbortSignal, bundle?: WindowsBundle,
): Promise<import('../../packages/core/profile-check.ts').ProfileReceipt> {
  try {
    const dir = checkPack(join(folder, 'versions'), version, bundle)
    const source = readFileSync(join(dir, 'diagnostic-flow.js'), 'utf8')
    const script = renderScreeningScript(source, folder,
      { id, kind:'xhs-session', platform:'小红书', profile, alias }, dir, folder)
    const result = await invokeEgo(script, folder, signal, executable, 65000)
    signal.throwIfAborted()
    if (!result.error && result.passed === 5) return { id, loggedIn:true }
    if (result.error === 'login' || result.error === 'profile' || result.error === 'close') return { id, error:result.error }
    return { id, error:result.error === 'unknown' ? 'identity' : 'browser' }
  } catch {
    return { id, error:'browser' }
  }
}
