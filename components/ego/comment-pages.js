import { xhsRestriction } from './xhs-restriction.js'

export async function cleanPrimary(page) {
  const risk=await page.evaluate(xhsRestriction,{clean:true})
  if(risk!==null && risk!==true)return false
  return await page.evaluate(()=>{
    if(location.href==='about:blank')return true
    if(!['https://www.douyin.com','https://www.xiaohongshu.com'].includes(location.origin))return false
    return ![...document.querySelectorAll('textarea,[contenteditable=true],.engage-bar #content-textarea,.xhs-im-input-bar-editor')].some(el=>{
      if(!(el.value||el.innerText||el.textContent||'').replace(/\u200b/g,'').trim())return false
      if(el.closest('.engage-bar,.xhs-im-chat-window,.xhs-im-input-bar-editor,[data-e2e="im-dialog"],[data-e2e="comment-input"],[class*="reply" i]'))return true
      if(el.matches('[role="searchbox"],#search-input,#search-input-ai,#search-input-in-feeds') ||
        el.closest('[role="search"],.search-bar,.search-input,.search-box,[class*="search-input" i],[data-e2e="searchbar-input"]'))return false
      return el.getClientRects().length && el.checkVisibility?.({opacityProperty:true,visibilityProperty:true})!==false
    })
  })===true
}

// EGO 同时最多五页。只报告容量，不替智能体决定释放哪个现场。
export async function checkPageRoom(space) {
  const count=(await space.pages()).length
  if(count>=5) throw Object.assign(Error('pageLimit'),{pageCount:count})
}

export async function pageFailure(space,stage,error) {
  const message=String(error?.message||'')
  let count=error?.pageCount
  if(count===undefined) {
    try { count=(await space.pages()).length } catch { count='?' }
  }
  const cause=/timeout|timed out/i.test(message)?'timeout':/closed|detached/i.test(message)?'closed':
    /limit|maximum/i.test(message)?'limit':/navigation|net::/i.test(message)?'navigation':error?.name||'Error'
  const code=/^[a-zA-Z_]{2,64}$/.test(message)?message:
    stage.endsWith('Open')?'pageOpenFailed':'pageAccessFailed'
  return {code,detail:stage+' · '+cause+' · pages='+count,identityDetail:error?.identityDetail}
}

// 仅供工具自己新建的临时页和已核实归属的页面使用。无法排除草稿、风险时保留。
export async function cleanPage(page,space) {
  if(!page || page.label==='p1' || page.spaceId!==space.spaceId || page.openedBy==='unknown') return false
  return cleanPrimary(page)
}
