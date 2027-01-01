// EGO 每次调用独享进程。只在受管空间的对应站点截取视口，不读取用户自有标签页。
import { xhsRestriction } from './xhs-restriction.js'
import { cleanPage } from './comment-pages.js'
let active

// 只读检查和复核页回收可重新核验明确的通信中断、导航切换。一般执行错误保留原码。
export function checkTransportFailure(error) {
  return /^(ETIMEDOUT|ECONNRESET|ECONNREFUSED)$/.test(error?.code) ||
    /Execution context was destroyed|Cannot find context with specified id|Execution context is not available in detached frame/i.test(error?.message) &&
      !/accountMismatch|ownership|takeover|spaceUnavailable|user.?control|closed by user|target closed/i.test(error?.message) ||
    /(?:page\.goto|navigation|cdp|protocol(?: error)?|request).{0,90}timed? ?out|net::ERR_(?:TIMED_OUT|CONNECTION_(?:RESET|TIMED_OUT|CLOSED|REFUSED|ABORTED)|ADDRESS_UNREACHABLE|NETWORK_CHANGED|INTERNET_DISCONNECTED|NAME_NOT_RESOLVED)\b/i.test(error?.message)
}

export function transientPageRead(error) {
  return checkTransportFailure(error) || /^(?:technicalTimeout|timeout|NETWORK_ERROR|ETIMEDOUT|ECONNRESET)$/.test(error?.message)
}

function owned(page) {
  return active && page && page.spaceId===active.space.spaceId && page.openedBy!=='unknown' && /^p\d+$/.test(page.label)
}
async function inspect(page) {
  if(!owned(page)) return
  const view=await page.evaluate(xhsRestriction,{inspect:true,origin:active.origin})
  if(!view?.route) return
  return {...view,label:page.label,at:Date.now()}
}

async function capture(page,view) {
  if(!view || !owned(page)) return
  const {width,height,left=0,top=0,path,...snapshot}=view
  const result={...snapshot}
  try {
    // 不截浏览器外壳或长页面。导航时丢弃跨站、跨页面截图。
    const url=await page.url()
    if(new URL(url).origin!==active.origin || new URL(url).pathname!==path) return {...snapshot,missing:'navigation'}
    const clip={x:left,y:top,width,height,scale:Math.min(1,1440/width,1000/height)}
    const take=quality=>page.cdp('Page.captureScreenshot',{format:'jpeg',quality,clip,captureBeyondViewport:false},{timeout:3000})
    let shot=await take(72)
    if(shot?.data?.length>300000 && await page.url()===url) {
      clip.scale*=0.65
      shot=await take(55)
    }
    if(await page.url()!==url) return {...snapshot,missing:'navigation'}
    if(shot?.data?.startsWith('/9j/') && shot.data.length<=300000) result.image=shot.data
    else result.missing='size'
  } catch { result.missing='capture' }
  active.paths.set(result,path)
  return result
}

function alertOf(view) {
  const notice=active?.extended && ({verification:'platformVerification',rate:'rateLimit',login:'platformLogin',greetingLimit:'greetingLimit'})[view?.notice]
  return notice || view?.restriction
}
// 用户入口按子步骤分发，综合搜索和作品入口则直接按 op 分发。不能用 step 覆盖写操作。
function xhsMutualRead(cfg) {
  if(!cfg.mutual)return false
  if(cfg.op==='mutual_user')return ['read_chat','verify_follow','leave_home','close_chat','open_home',
    'open_chat','search_batch','scan','scroll_results'].includes(cfg.step)
  return cfg.step==null && ['search','list_notes','scroll_results','open_note','read_comments',
    'scroll_comments','expand_replies','close_note'].includes(cfg.op)
}
export async function beginEvidence(cfg,space) {
  active=undefined
  if(!cfg.evidence || cfg.op==='end') return
  const label=cfg.chatLabel || cfg.reviewLabel || cfg.label || cfg.detailLabel || 'p1'
  const site=cfg.evidenceSite || (cfg.mutual?'xhs':'dy')
  const origin={xhs:'https://www.xiaohongshu.com',dy:'https://www.douyin.com',liepin:'https://h.liepin.com'}[site]
  active={space,paths:new WeakMap(),origin,label,
    readOnlyReview:xhsMutualRead(cfg),requiredLabels:new Set(['p1',label,cfg.label,cfg.detailLabel,cfg.reviewLabel].filter(Boolean)),
    extended:!!cfg.monitorKind || !!cfg.mutual || !!cfg.mutualPreview,
    mutual:!!cfg.mutual || !!cfg.mutualPreview || cfg.monitorKind?.endsWith('_mutual'),
    commentDM:cfg.monitorKind==='xhs_comment_dm'||cfg.monitorKind==='xhs_leads'}
  const page=(await space.pages().catch(()=>[])).find(p=>p.label===label)
  if(!owned(page)) return
  active.page=page
  // 新建空间的空白页可能不允许脚本访问，原登录检查仍须继续。
  const view=await inspect(page).catch(()=>undefined)
  active.before=await capture(page,view)
  if(alertOf(view)) {
    active.trigger=active.before
    return alertOf(view)
  }
}

// 关注或发送的最终复核之前重新取基线。截图后仍由原动作核对账号、焦点和目标。
export async function beforeWrite(page) {
  if(!owned(page)) return active?'spaceUnavailable':undefined
  const view=await inspect(page)
  if(!view) return 'wrongSite'
  active.page=page
  active.before=await capture(page,view)
  if(alertOf(view)) active.trigger=active.before
  return alertOf(view)
}

export async function pageRestriction(page,previousProbe=false) {
  if(!active) return page.evaluate(xhsRestriction)
  const view=await inspect(page)
  // 旧独立核验页的对象提示不能成为新目标的回执证据。仍须向调用处报告，禁止复用该页。
  if(previousProbe===true && active.mutual && page.label!==active.label && alertOf(view)==='restrictedTarget')
    return 'restrictedTarget'
  if(alertOf(view) && !active.trigger) active.trigger=await capture(page,view)
  return alertOf(view)
}
export async function checkRestrictions(task) {
  let local,unavailable
  for(const page of await task.pages()){
    const required=active?.requiredLabels.has(page.label) || page.label===active?.page?.label
    if(page.spaceId!==task.spaceId || page.openedBy==='unknown') {
      if(active?.mutual && required)return 'spaceUnavailable'
      continue
    }
    let issue
    try { issue=await pageRestriction(page) }
    catch(error) {
      if(!active?.mutual || !transientPageRead(error))throw error
      // 单页导航可能销毁脚本上下文。重取受管页一次，不能漏掉其余标签的真实风险。
      const retry=(await task.pages()).find(p=>p.label===page.label)
      const mustRead=required || !active.readOnlyReview
      if(!retry) {
        if(mustRead)unavailable='NETWORK_ERROR'
        continue
      }
      if(!owned(retry) || retry.openedBy!==page.openedBy)return 'spaceUnavailable'
      try { issue=await pageRestriction(retry) }
      catch(again){
        if(!transientPageRead(again))throw again
        const url=await retry.url().catch(error=>{
          if(!transientPageRead(error))throw error
          return null
        })
        if(url && !['about:blank','chrome-error://chromewebdata/'].includes(url) && new URL(url).origin!==active.origin)return 'wrongSite'
        if(mustRead)unavailable='NETWORK_ERROR'
        continue
      }
    }
    if(issue==='restrictedTarget' && (active?.mutual || active?.commentDM)) {
      // 其他标签的对方限制不归给本次对象，也不能覆盖本页账号级告警。
      if(page.label===active.label) local=issue
      else if(active.trigger?.label===page.label) active.trigger=undefined
      continue
    }
    if(issue) {
      if(active?.trigger?.restriction==='restrictedTarget') active.trigger=await capture(page,await inspect(page))
      return issue
    }
  }
  return unavailable || local
}

// 仅对进入主页时中断、本轮自建且从未交给写入工具的页面使用。引用只允许核实和关闭。
export async function interruptedHome(task,label,target,origin,live,guard,cleanup=false) {
  const ref={target,label}
  const retained={ok:false,code:'technicalTimeout',retainedHome:ref}
  const done=cleanup?{ok:true,target,closed:true}:{ok:false,code:'technicalTimeout'}
  if(!label)return done
  if(label==='p1'||!/^p\d+$/.test(label)||!target)return {ok:false,code:'spaceUnavailable'}
  const expected=(origin==='https://www.douyin.com'?'/user/':'/user/profile/')+target
  const lookup=async()=>{
    const pages=await task.pages()
    const p=pages.find(row=>row.label===label),primary=pages.find(row=>row.label==='p1')
    if(!primary || primary.spaceId!==task.spaceId || primary.openedBy==='unknown' ||
        p && (p.spaceId!==task.spaceId || p.openedBy!=='agent'))throw Error('spaceUnavailable')
    return p
  }
  try{
    await live()
    const p=await lookup()
    if(!p)return done
    const href=await p.url()
    if(!['about:blank','chrome-error://chromewebdata/'].includes(href)){
      const url=new URL(href)
      if(url.origin!==origin)return {ok:false,code:'wrongSite'}
      if(url.pathname.replace(/\/$/,'')!==expected)return retained
      const issue=await guard(p)
      if(issue)return {ok:false,code:issue,retainedHome:ref}
      if(await cleanPage(p,task)!==true)return retained
    }
    const current=await lookup()
    if(!current)return done
    if(await current.url()!==href)return retained
    await live()
    try{await current.close()}catch(e){if(!transientPageRead(e))throw e}
    return await lookup()?retained:done
  }catch(error){
    if(/ownership|takeover|spaceUnavailable|user.?control|closed by user/i.test(error.message))return {ok:false,code:'spaceUnavailable'}
    if(transientPageRead(error))return retained
    throw error
  }
}

// EGO 的 task.page('p1') 只是快捷引用，可能没有 openedBy。仅采用同空间唯一的受管主标签。
export async function managedPrimary(task) {
  const rows=(await task.pages()).filter(p=>p.label==='p1')
  if(rows.length===1 && rows[0].spaceId===task.spaceId && rows[0].openedBy==='agent')return rows[0]
}

export async function primaryNavigationIssue(task,page) {
  const primary=await managedPrimary(task)
  if(!primary || page.label!=='p1' || page.spaceId!==task.spaceId ||
    primary.openedBy!==page.openedBy)return 'spaceUnavailable'
  const url=await primary.url()
  if(['about:blank','chrome-error://chromewebdata/'].includes(url))return 'NETWORK_ERROR'
  if(new URL(url).origin!=='https://www.xiaohongshu.com')return 'wrongSite'
}

export function trackPage(page) {
  if(owned(page)) active.page=page
}
export async function closingPage(page) {
  if(!owned(page) || active.page?.label!==page.label) return
  const view=await inspect(page)
  active.closed=await capture(page,view)
}

function problem(result) {
  if(result.popup?.ok===false) return 'popupFailed'
  if(result.code==='REJECTED') return result.code
  if(result.uncertain || result.needs_check) return 'submitUnconfirmed'
  if(!result.ok || result.skipped || result.risk || result.stop || result.rejected) return result.code||result.skip||'platformError'
  if(result.skip && !/^(history|draft|no_entry|alreadyFollowed)$/.test(result.skip)) return result.skip
  if(result.after==='unknown') return 'unknownRelation'
}

// 只带出异常时的图片。正常操作结束后丢弃内存中的基线。取证失败不能改变已提交结果。
export async function finishEvidence(result) {
  if(!active) return result
  try {
    const {page,before,trigger,closed}=active
    const view=await inspect(page).catch(()=>undefined)
    const alerts=[trigger,view,closed].map(alertOf).filter(Boolean)
    const restriction=alerts.find(code=>code!=='restrictedTarget')||alerts[0]
    if(active.mutual && active.origin==='https://www.douyin.com' && result.ok && result.rejected &&
       result.code==='recipientRejected' && !restriction && !result.platformAlert && !result.risk && !result.stop &&
       !result.uncertain && !result.needs_check) return result
    const code=restriction || result.platformAlert || problem(result) ||
      (view?.notice && view.notice!=='none'?view.notice:view?.hint?'unverifiedText':undefined)
    if(!code) return result
    const stage=trigger && trigger===before?'before':'after'
    const after=stage==='before'?undefined:trigger || await capture(page,view) || closed
    const samePage=!!(before && after && before.label===after.label && active.paths.has(before) &&
      active.paths.get(before)===active.paths.get(after))
    if(restriction) {
      if(result.sent===true || result.verified || result.greeted || result.posted || result.after==='followed' ||
        result.uncertain || result.needs_check || result.code==='unknownSubmission' || result.code==='submitUnconfirmed' ||
        result.companyMode==='created' || ['SUBMITTED','REVIEWING','REJECTED'].includes(result.code)) result.platformAlert=restriction
      else if(!/^(accountMismatch|wrongSite|spaceUnavailable|expired|stopped)$/i.test(result.code||'')) {
        result.ok=false
        result.code=restriction
      }
    }
    result.__evidence={code:/^[a-zA-Z][a-zA-Z0-9_.]{0,63}$/.test(code)?code:'platformError',
      before,after,samePage,stage:!before && !after?'unavailable':closed && after===closed?'closing':stage}
    return result
  } finally { active=undefined }
}
