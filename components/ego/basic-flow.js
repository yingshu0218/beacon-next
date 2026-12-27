// 只在已绑定的任务空间观察、移动和滚动。点击、输入由有目标约束的单项工具提供。
const cfg=__BEACON_OP__
const scripts='__BEACON_SCRIPTS_URL__'
const {humanMove,humanDelay}=await import(scripts+'/human.js')
const {scroll}=await import(scripts+'/ops.js')
async function basic() {
  const matches=(await listTaskSpaces()).filter(s=>s.name===cfg.spaceName)
  const entry=matches[0]
  if(matches.length!==1 || entry.ownership!=='agent' || entry.id!==cfg.spaceId ||
    (entry.profileId && entry.profileId!==cfg.profileId)) return {ok:false,code:'spaceUnavailable'}
  const space=await taskSpace(entry.id)
  const pages=await space.pages()
  const page=pages.find(p=>p.label===cfg.label)
  if(!page) return {ok:true,pages:pages.map(p=>p.label),missing:true}
  if(page.spaceId!==space.spaceId || page.openedBy==='unknown') return {ok:false,code:'spaceUnavailable'}
  const inspect=()=>page.evaluate(()=>{
    const text=document.body?.innerText||''
    return {origin:location.origin,path:location.pathname,title:document.title,width:innerWidth,height:innerHeight,
      risk:/扫码验证身份|请进行身份验证|请完成验证|请先登录|登录后继续|访问频繁|操作频繁|安全验证/.test(text),
      text:text.slice(0,12000)}
  })
  const state=await inspect()
  if(!cfg.origins.includes(state.origin)) return {ok:false,code:'wrongSite'}
  if(state.risk) return {ok:false,code:'loginOrVerification'}
  if(cfg.op==='observe') return {ok:true,pages:pages.map(p=>p.label),...state}
  const {x,y}=cfg
  if(x>=state.width || y>=state.height) return {ok:false,code:'outsideViewport'}
  await humanMove(page,{x,y})
  if(cfg.waitFile && cfg.op==='scroll_view') {
    const fresh=await inspect()
    if(!cfg.origins.includes(fresh.origin)) return {ok:false,code:'wrongSite'}
    if(fresh.risk) return {ok:false,code:'loginOrVerification'}
    if(fresh.path!==state.path || x>=fresh.width || y>=fresh.height) return {ok:false,code:'pageChanged'}
  }
  if(cfg.op==='scroll_view') await scroll(page,{by:cfg.direction==='up'?-1:1,at:{x,y}})
  if (cfg.waitFile) {
    const {mutualWait}=await import(scripts+'/mutual-wait.js')
    await mutualWait(cfg.waitFile)(await humanDelay(undefined,{noWait:true}))
  } else await humanDelay()
  return {ok:true}
}
console.log(JSON.stringify(await basic()))
