/* 抖音单步执行入口。只接受 Beacon 已校验的动作，在本执行单的独立空间运行。 */
const cfg = __BEACON_OP__
const SCRIPTS = '__BEACON_SCRIPTS_URL__'
const need = (x, code) => {
  if (!x) throw Error(code)
  return x
}
async function action() {
  const spaces = (await listTaskSpaces()).filter((s) => s.name === cfg.spaceName)
  if (cfg.op === 'end' && !spaces.length) return { ok: true }
  const existing = spaces[0]
  if (cfg.op === 'check' && !cfg.spaceId) need(!existing, 'spaceBusy')
  else
    need(
      spaces.length === 1 &&
        existing.id === cfg.spaceId &&
        existing.ownership === 'agent' &&
        (!existing.profileId || existing.profileId === cfg.profileId),
      'spaceUnavailable',
    )
  let space = existing
    ? await taskSpace(existing.id)
    : await taskSpace(cfg.spaceName, { profileId: cfg.profileId })
  if (cfg.trace) space=(await import(SCRIPTS+'/step-clock.js')).clockSpace(space,cfg.trace)
  if (cfg.op === 'end') {
    await space.finish({ keep: [] })
    return { ok: true }
  }
  if (cfg.comments) {
    const { douyinComments } = await import(SCRIPTS + '/dy-comments.js')
    if (!cfg.reviewIdentity) return douyinComments(space, cfg)
    try {
      return {...await douyinComments(space, cfg),spaceId:space.spaceId}
    } catch (error) {
      // 首次 check 也可能证据不足。保留原空间，否则下次会被误判为占用。
      const { pageFailure }=await import(SCRIPTS+'/comment-pages.js')
      const fault=error.detail?error:await pageFailure(space,cfg.op,error)
      return {ok:false,code:fault.code,detail:fault.detail,identityDetail:fault.identityDetail,spaceId:space.spaceId}
    }
  }
  if (cfg.mutualPreview === true) {
    const { douyinMutual } = await import(SCRIPTS + '/dy-mutual.js')
    try {
      return {...await douyinMutual(space, cfg),spaceId:space.spaceId}
    } catch (error) {
      if (cfg.op !== 'check') throw error
      const code = error.message === 'identityNotReady' ? 'identityUncertain' : error.message
      return {ok:false,code:/^\w+$/.test(code)?code:'siteChanged',identityDetail:error.identityDetail,spaceId:space.spaceId}
    }
  }
  throw Error('unsupportedTemplate')
}
try {
  console.log(JSON.stringify(await action()))
} catch (error) {
  const fallback = cfg.mutualPreview && cfg.op === 'open_note' ? 'noteSetupFailed' : 'siteChanged'
  console.log(JSON.stringify({ ok: false, code: /^[\w]+$/.test(error.message) ? error.message : fallback }))
}
