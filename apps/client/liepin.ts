import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { checkPack, type WindowsBundle } from './updates.ts'
import type { Settings } from './agent.ts'
import type { ProfileLink, ProfileReceipt } from '../../packages/core/profile-check.ts'
import { receipt } from '../../packages/core/profile-check.ts'
import { invokeEgo, renderScreeningScript } from '../../packages/runtime/ego.ts'
import type { Account } from '../../packages/core/model.ts'

export type LocalLink = ProfileLink & { deviceId: string; identity: string }

export function links(config: Settings) {
  return (config.liepin || []).filter(link => link.deviceId === config.pair?.id)
}

export function publishedLinks(config: Settings): ProfileLink[] {
  return links(config).map(({ profile, account, checkedAt, jobs, status }) =>
    ({ profile, account, checkedAt, jobs, status }))
}

export function localIdentity(config: Settings, account: Account) {
  if (account.platform !== '诚猎通') return
  const bound = links(config).find(row => row.profile === account.profile)
  if (!bound && !account.account.startsWith('lp_')) return
  if (!bound || bound.status !== 'verified' || bound.account !== account.account ||
      bound.deviceId !== account.deviceId) throw Error('猎聘绑定已失效，请在本机重新核验 Profile')
  return bound.identity
}

export function applyIdentity(config: Settings, profile: string, id: string,
  outcome: { identity?: string; titles?: string[]; error?: ProfileReceipt['error'] }): ProfileReceipt {
  const previous = links(config).find(row => row.profile === profile)
  const fail = (error: ProfileReceipt['error']) => {
    if (previous) previous.status = error === 'changed' ? 'changed' : 'unavailable'
    return { id, error }
  }
  if (outcome.error) return fail(outcome.error)
  const { identity, titles } = outcome
  if (!identity || !/^lp(uid|name):[^\s]{2,100}$/.test(identity)) return fail('identity')
  if (previous && previous.identity !== identity) return fail('changed')
  if (links(config).some(row => row !== previous && row.identity === identity)) return fail('duplicate')
  if (!titles?.length || new Set(titles).size !== titles.length) return fail('incomplete')
  const account = previous?.account || 'lp_' + crypto.randomUUID().replaceAll('-', '')
  const result = receipt.safeParse({ id, account, titles, kind: identity.startsWith('lpuid:') ? 'id' : 'name' })
  if (!result.success || !config.pair) return fail('incomplete')
  const link: LocalLink = { deviceId: config.pair.id, profile, identity, account, checkedAt: Date.now(),
    jobs: titles.length, status: 'verified' }
  config.liepin = [...(config.liepin || []).filter(row => row !== previous), link]
  return result.data
}

export async function inspectProfile(folder: string, config: Settings, version: string,
    profile: string, id: string, signal: AbortSignal, alias: string, bundle?: WindowsBundle): Promise<ProfileReceipt> {
  const expected = links(config).find(row => row.profile === profile)?.identity
  try {
    const dir = checkPack(join(folder, 'versions'), version, bundle)
    const src = readFileSync(join(dir, 'screen-flow.js'), 'utf8')
    const script = renderScreeningScript(src, folder, { op:'profile', profileId:profile, expected, alias, guarded:true,
      dryRun:true, spaceName:'Beacon 猎聘核验 ' + id }, dir, folder)
    const result = await invokeEgo(script, folder, signal, config.ego, 85000)
    signal.throwIfAborted()
    if (result.op !== 'profile' || result.code) return applyIdentity(config, profile, id, { error:'browser' })
    if (result.error) {
      const error = receipt.safeParse({ id, error:result.error })
      const failure = applyIdentity(config, profile, id, { error:error.success ? error.data.error : 'browser' })
      const meta = receipt.safeParse({ ...failure, markers:result.markers, counts:result.counts, observed:result.observed })
      return meta.success ? meta.data : failure
    }
    return applyIdentity(config, profile, id, result)
  } catch {
    return applyIdentity(config, profile, id, { error:'browser' })
  }
}
