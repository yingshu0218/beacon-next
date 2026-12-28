// 可直接在页面内执行。只回传明确的提示归属，不依据当前 URL 猜测被处罚者。
export function xhsRestriction(input) {
  const dom = input == null
  if(dom && location.origin!=='https://www.xiaohongshu.com') return null
  const warning = dom ? [...document.querySelectorAll(
    '[role="dialog"],[role="alert"],.reds-toast,[class*="toast"],[class*="punish"],[class*="ban-notice"],[class*="modal"]'
  )].filter(el=>{
    const r=el.getBoundingClientRect(),s=getComputedStyle(el)
    return r.width && r.height && s.display!=='none' && s.visibility!=='hidden' && s.opacity!=='0'
  }).map(el=>el.innerText).join('\n') : input.toast || ''
  const body=dom ? document.body?.innerText : input.bodyText
  const lines=[warning,dom ? document.title : input.title,body].join('\n').split(/[\n\r]+/).map(s=>s.replace(/\s/g,'').replaceAll('帐号','账号'))
  const heading=/^账号(?:封禁|处罚|限制|禁言)(?:说明|通知|详情)$/
  const subject=/^(?:因(?:违反|违规).{0,32}[，,。])?(?:目前|当前)?(?:你|您|本人|对方|该用户|此用户|该|此|本)?的?(?:账号|账户|用户|私信功能|关注功能)/
  const penalty=/^(?:因.{0,30})?(?:目前|当前|已经|已|正|暂时|被平台|被|处于|受到|永久|暂被|存在|功能|遭到|无法正常|使用|部分|予以){0,6}(?:封禁|封停|禁言|处罚|冻结|限制使用|限制关注|限制私信|受限|限制|禁止关注|禁止私信|无法关注|无法发送私信)(?:状态|中|[，,。！!：:]|$)/
  const direct=/^(?:你|您)?(?:已被|暂时被|因违规被)(?:禁言|限制关注|限制发送私信|禁止发送私信|禁止关注)/
  const alerts=lines.filter(t=>heading.test(t) || direct.test(t) ||
    (subject.test(t) && penalty.test(t.replace(subject,''))))
  if(!alerts.length && !/(?:封禁|处罚|禁言|冻结|限制(?:关注|私信|使用)|禁止(?:关注|私信))/.test(warning)) return null
  const self=alerts.some(t=>/^(?:您|你|本人|当前账号|本账号)|[，,](?:您|你)的账号/.test(t))
  const target=alerts.some(t=>/^(?:对方|该用户|此用户)/.test(t))
  return self===target?'restrictedUnknown':self?'restrictedSelf':'restrictedTarget'
}

export async function checkRestrictions(task) {
  for(const page of await task.pages()){
    if(page.spaceId!==task.spaceId || page.openedBy==='unknown') continue
    const code=await page.evaluate(xhsRestriction)
    if(code) return code
  }
}
