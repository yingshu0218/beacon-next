/* 抖音单步执行入口。只接受 Beacon 已校验的动作，在本执行单的独立空间运行。 */
const cfg = __BEACON_OP__
const SCRIPTS = '__BEACON_SCRIPTS_URL__'
const evidence=cfg.evidence && await import(SCRIPTS+'/platform-evidence.js')
const need = (x, code) => {
  if (!x) throw Error(code)
  return x
}
async function action() {
  const api=cfg.trace ? (await import(SCRIPTS+'/step-clock.js')).clockApi(cfg,listTaskSpaces,taskSpace) : {list:listTaskSpaces,open:taskSpace}
  let space
  if(cfg.mutualPreview){
    if(cfg.op==='end' && !cfg.spaceId)return {ok:true,closed:false}
    try {space=await (await import(SCRIPTS+'/step-clock.js')).mutualSpace(api,cfg)}
    catch(error){return {ok:false,code:error.message==='technicalTimeout'?'spaceConnectionTimeout':
      ['stopped','spaceUnavailable'].includes(error.message)?error.message:'spaceUnverified',beforeSubmit:true}}
  }else{
    const spaces = (await api.list()).filter((s) => s.name === cfg.spaceName)
    if (cfg.op === 'end' && !spaces.length) return { ok: true }
    const existing = spaces[0]
    if (['check','inspect_inbox','inspect_replies'].includes(cfg.op) && !cfg.spaceId) need(!existing, 'spaceBusy')
    else
      need(
        spaces.length === 1 &&
          existing.id === cfg.spaceId &&
          existing.ownership === 'agent' &&
          (!existing.profileId || existing.profileId === cfg.profileId),
        'spaceUnavailable',
      )
    space = existing
      ? await api.open(existing.id)
      : await api.open(cfg.spaceName, { profileId: cfg.profileId })
  }

  if (cfg.op === 'end') {
    await space.finish({ keep: [] })
    return { ok: true }
  }
  if(evidence) {
    const issue=await evidence.beginEvidence(cfg,space)
    if(issue) return {ok:false,code:issue,beforeSubmit:true,...(cfg.reviewIdentity && {spaceId:space.spaceId})}
  }
  if(cfg.inbox && ['inspect_inbox','inspect_replies'].includes(cfg.op)) {
    const inspect=cfg.op==='inspect_inbox'?(await import(SCRIPTS+'/dy-inbox.js')).inspectInbox:
      (await import(SCRIPTS+'/dy-notices.js')).inspectReplies
    try {
      return {...await inspect(space,cfg),spaceId:space.spaceId}
    } catch(error) {
      return {ok:false,code:/^\w+$/.test(error.message)?error.message:'siteChanged',spaceId:space.spaceId}
    }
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
      // 仅入口定位明确失败才能证明没有点发送。超时、进程退出和点击后异常仍按未决处理。
      const beforeSubmit=['reply_comment','dm_comment_user'].includes(cfg.op) &&
        ['detailUnavailable','notAuthorized'].includes(fault.code)
      return {ok:false,code:fault.code,detail:fault.detail,identityDetail:fault.identityDetail,spaceId:space.spaceId,
        ...(beforeSubmit && {beforeSubmit:true})}
    }
  }
  if (cfg.mutualPreview === true) {
    const { douyinMutual } = await import(SCRIPTS + '/dy-mutual.js')
    try {
      return {...await douyinMutual(space, cfg),spaceId:space.spaceId}
    } catch (error) {
      if (cfg.op !== 'check') throw error
      const transport=(await import(SCRIPTS+'/platform-evidence.js')).checkTransportFailure(error)
      const code = transport?'technicalTimeout':error.message === 'identityNotReady' ? 'identityUncertain' : error.message
      return {ok:false,code:/^\w+$/.test(code)?code:'siteChanged',identityDetail:error.identityDetail,spaceId:space.spaceId}
    }
  }
  throw Error('unsupportedTemplate')
}
let output
try {
  output=await action()
} catch (error) {
  const fallback = cfg.mutualPreview && cfg.op === 'open_note' ? 'noteSetupFailed' : 'siteChanged'
  output={ok:false,code:/^[\w]+$/.test(error.message)?error.message:fallback}
}
if(evidence) await evidence.finishEvidence(output)
if(cfg.mutualPreview && cfg.reuseProbe) output.relationProbe=cfg.relationProbe??null
console.log(JSON.stringify(output))
