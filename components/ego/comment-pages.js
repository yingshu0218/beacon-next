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
  return page.evaluate(()=>{
    if(location.href==='about:blank') return true
    if(!['https://www.douyin.com','https://www.xiaohongshu.com'].includes(location.origin)) return false
    if(/短信验证|输入验证码|安全验证|请完成验证|验证后继续|请先登录|登录后继续|请求频繁|访问频繁|操作频繁|禁止评论|已被禁言|扫码验证身份/.test(document.body.innerText) ||
       document.querySelectorAll('[data-e2e="login-mask"],[id*="captcha"],iframe[src*="captcha"],.login-modal,.login-container,.captcha').length) return false
    return ![...document.querySelectorAll('textarea,[contenteditable=true]')].some(el=>(el.value||el.innerText||'').trim())
  })
}
