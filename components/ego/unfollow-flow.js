const cfg = __BEACON_OP__
const scripts = '__BEACON_SCRIPTS_URL__'
const { runUnfollow } = await import(scripts+'/unfollow.js')
const { clockApi } = await import(scripts+'/step-clock.js')
const { mutualWait } = await import(scripts+'/mutual-wait.js')
const { createDyPacer } = await import(scripts+'/dy-pacing.js')
const { createXhsPacer } = await import(scripts+'/xhs-pacing.js')
const evidence = await import(scripts+'/platform-evidence.js')
const api=clockApi(cfg,listTaskSpaces,taskSpace)
// 沿用同平台关系按钮的等待区间，计时按本次动作命名。
const wait=mutualWait(cfg.waitFile)
const pacer=(cfg.isDy?createDyPacer:createXhsPacer)({
  stateFile:cfg.pacingStateFile,
  sleep:(ms,key)=>wait(ms,key==='follow'?'unfollow':key),
})

async function action() {
  const spaces=(await api.list()).filter(s=>s.name===cfg.spaceName)
  if(cfg.op==='end' && !spaces.length) return {ok:true}
  const existing=spaces[0]
  if(existing) {
    if(spaces.length!==1 || existing.id!==cfg.spaceId || existing.ownership!=='agent' ||
      existing.profileId!==cfg.profileId) throw Error('spaceUnavailable')
  } else if(cfg.spaceId || cfg.op!=='check') throw Error('spaceUnavailable')
  const space=existing?await api.open(existing.id):await api.open(cfg.spaceName,{profileId:cfg.profileId})
  if(cfg.op==='end') {
    await space.finish({keep:[]})
    return {ok:true}
  }
  const issue=await evidence.beginEvidence({...cfg,evidence:true,
    evidenceSite:cfg.isDy?'dy':'xhs'},space)
  if(issue) return {ok:false,code:issue,beforeSubmit:true,spaceId:space.spaceId}
  try {
    return {...await runUnfollow(space,cfg,key=>pacer.wait(key==='unfollow'?'follow':key)),spaceId:space.spaceId}
  } catch(error) {
    const code=/^[\w]+$/.test(error.message)?error.message:'siteChanged'
    return {ok:false,code,spaceId:space.spaceId}
  }
}
let result
try {
  result=await action()
} catch(error) {
  result={ok:false,code:/^[\w]+$/.test(error.message)?error.message:'spaceUnavailable'}
}
await evidence.finishEvidence(result)
console.log(JSON.stringify(result))
