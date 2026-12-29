// 只在已绑定的任务空间观察、移动和滚动。点击、输入由有目标约束的单项工具提供。
const cfg=__BEACON_OP__
const scripts='__BEACON_SCRIPTS_URL__'
const {humanMove,humanDelay}=await import(scripts+'/human.js')
const {scroll}=await import(scripts+'/ops.js')
const evidence=cfg.evidence && await import(scripts+'/platform-evidence.js')
async function basic() {
  const api=cfg.trace ? (await import(scripts+'/step-clock.js')).clockApi(cfg,listTaskSpaces,taskSpace) : {list:listTaskSpaces,open:taskSpace}
  const matches=(await api.list()).filter(s=>s.name===cfg.spaceName)
  const entry=matches[0]
  if(matches.length!==1 || entry.ownership!=='agent' || entry.id!==cfg.spaceId ||
    (entry.profileId && entry.profileId!==cfg.profileId)) return {ok:false,code:'spaceUnavailable'}
  let space=await api.open(entry.id)

  const pages=await space.pages()
  const page=pages.find(p=>p.label===cfg.label)
  if(!page) return {ok:true,pages:pages.map(p=>p.label),missing:true}
  if(page.spaceId!==space.spaceId || page.openedBy==='unknown') return {ok:false,code:'spaceUnavailable'}
  if(evidence) {
    const issue=await evidence.beginEvidence(cfg,space)
    if(issue) return {ok:false,code:issue}
  }
  const restrictions=cfg.mutual ? (await import(scripts+'/platform-evidence.js')).checkRestrictions : null
  const issue=restrictions && await restrictions(space)
  if(issue) return {ok:false,code:issue}
  const inspect=()=>page.evaluate(()=>{
    const text=document.body?.innerText||''
    const visible=el=>el.getClientRects().length && el.checkVisibility?.({opacityProperty:true,visibilityProperty:true})!==false &&
      !el.closest('article,.note-item,.comment-item,.chat-item,[data-e2e="im-dialog"],[contenteditable=true]')
    const notices=[...document.querySelectorAll('[role="alert"],[role="alertdialog"],[class*="toast" i],.login-modal,[class*="verify" i]')]
      .filter(visible).map(el=>el.innerText).join(' ')
    return {origin:location.origin,path:location.pathname,title:document.title,width:innerWidth,height:innerHeight,
      risk:/扫码验证身份|请进行身份验证|请完成验证|请先登录|登录后继续|访问频繁|操作频繁|安全验证/.test(notices) || [...document.querySelectorAll('[id*="captcha"],iframe[src*="captcha"],[data-e2e="login-mask"]')].some(visible),
      text:text.slice(0,12000)}
  })
  const state=await inspect()
  if(!cfg.origins.includes(state.origin)) return {ok:false,code:'wrongSite'}
  if(state.risk) return {ok:false,code:'loginOrVerification'}
  if(cfg.op==='observe') return {ok:true,pages:pages.map(p=>p.label),...state}
  const {x,y}=cfg
  if(x>=state.width || y>=state.height) return {ok:false,code:'outsideViewport'}
  const reportScroll=cfg.reviewIdentity && cfg.op==='scroll_view'
  const position=()=>page.evaluate(({x,y})=>{
    let el=document.elementFromPoint(x,y)
    while(el && el!==document.body && !(/auto|scroll/.test(getComputedStyle(el).overflowY) && el.clientHeight)) el=el.parentElement
    if(!el || el===document.body) el=document.scrollingElement
    return el ? {top:el.scrollTop,height:el.scrollHeight,viewport:el.clientHeight} : null
  },{x,y})
  await humanMove(page,{x,y})
  if(cfg.waitFile && cfg.op==='scroll_view') {
    const fresh=await inspect()
    if(!cfg.origins.includes(fresh.origin)) return {ok:false,code:'wrongSite'}
    if(fresh.risk) return {ok:false,code:'loginOrVerification'}
    if(fresh.path!==state.path || x>=fresh.width || y>=fresh.height) return {ok:false,code:'pageChanged'}
  }
  const before=reportScroll ? await position() : undefined
  if(cfg.op==='scroll_view') await scroll(page,{by:cfg.direction==='up'?-1:1,at:{x,y}},{externalWait:true})
  // 页面重绘导致读数丢失，也必须完成这次滚轮操作的 EGO 间隔。
  const after=reportScroll ? await Promise.resolve().then(position).catch(()=>null) : undefined
  if(restrictions) {
    const code=await restrictions(space)
    if(code) return {ok:false,code}
  }
  if (cfg.waitFile) {
    const {mutualWait}=await import(scripts+'/mutual-wait.js')
    const waitMs=await humanDelay(undefined,{noWait:true})
    await mutualWait(cfg.waitFile)(waitMs,cfg.op)
    if(reportScroll) return {ok:true,direction:cfg.direction,before,after,waitMs}
  } else await humanDelay()
  return {ok:true}
}
const output=await basic().catch(error=>{
  if(!evidence) throw error
  return {ok:false,code:'pageUnavailable'}
})
if(evidence) await evidence.finishEvidence(output)
console.log(JSON.stringify(output))
