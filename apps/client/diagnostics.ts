import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  diagnosticErrors,
  diagnosticSteps,
  type DiagnosticRequest,
  type DiagnosticError,
} from '../../packages/core/diagnostics.ts'
import { invokeEgo, renderScreeningScript } from '../../packages/runtime/ego.ts'
import { checkPack, type WindowsBundle } from './updates.ts'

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
      signal.throwIfAborted()
      const service=createRequire(join(dir,'package.json'))(join(dir,'runner.cjs'))
      if(typeof service.TaskTools!=='function'||typeof service.actionCatalog!=='function'||service.run) return 'runner'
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
