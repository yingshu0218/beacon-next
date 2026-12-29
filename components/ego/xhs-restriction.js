// 在页面内独立运行。双平台只依据当前视口中可见、未被遮挡的平台控件归类。
// 站内正文只给出待核实线索。不会把正文、昵称、路径、私信或输入值写入摘要。
export function xhsRestriction(input) {
  const dom=input==null || input.inspect
  if(dom && location.origin!==(input?.origin||'https://www.xiaohongshu.com')) return null
  const normalize=s=>String(s||'').replace(/\s/g,'').replaceAll('帐号','账号')
  const heading=/^账号(?:封禁|处罚|限制|禁言)(?:说明|通知|详情)$/
  const subject=/^(?:因(?:违反|违规).{0,32}[，,。])?(?:目前|当前)?(?:你|您|本人|对方|该用户|此用户|该|此|本)?的?(?:账号|账户|用户|私信功能|关注功能)/
  const penalty=/^(?:因.{0,30})?(?:目前|当前|已经|已|正|暂时|被平台|被|处于|受到|永久|暂被|存在|功能|遭到|无法正常|使用|部分|予以){0,6}(?:封禁|封停|禁言|处罚|冻结|限制使用|限制关注|限制私信|受限|限制|禁止关注|禁止私信|无法关注|无法发送私信)(?:状态|中|[，,。！!：:]|$)/
  const direct=/^(?:你|您)?(?:已被|暂时被|因违规被)(?:禁言|限制关注|限制发送私信|禁止发送私信|禁止关注)/
  function classify(text) {
    const lines=String(text||'').split(/[\r\n]+/).map(normalize)
    const alerts=lines.filter(t=>heading.test(t) || direct.test(t) ||
      (subject.test(t) && penalty.test(t.replace(subject,''))))
    if(!alerts.length) return
    const subjects=alerts.filter(t=>!heading.test(t)).map(t=>t.replace(/^因(?:违反|违规)[^，,。]{0,32}[，,。]/,''))
    const self=subjects.some(t=>/^(?:您|你|本人|当前账号|本账号)/.test(t) ||
      /[，,。；;](?:您|你|本人|当前账号|本账号)(?!暂时无法(?:向其|与其|向对方|与对方)).{0,18}(?:封禁|封停|禁言|限制|处罚|冻结|禁止|无法关注|无法发送)/.test(t))
    const target=subjects.some(t=>/^(?:目前|当前)?(?:对方|该用户|此用户)/.test(t))
    if(self) return target?'restrictedUnknown':'restrictedSelf'
    return target && subjects.every(t=>/^(?:目前|当前)?(?:对方|该用户|此用户)/.test(t))
      ?'restrictedTarget':'restrictedUnknown'
  }
  if(!dom) return classify(input.toast)||null
  function shown(el) {
    for(let node=el;node;node=node.parentElement) {
      const s=getComputedStyle(node)
      if(node.hidden || node.inert || node.getAttribute('aria-hidden')==='true' || s.display==='none' ||
        s.visibility==='hidden' || s.visibility==='collapse' || Number(s.opacity)===0 || s.contentVisibility==='hidden') return false
    }
    const r=el.getBoundingClientRect()
    const l=Math.max(0,r.left),t=Math.max(0,r.top),w=Math.min(innerWidth,r.right)-l,h=Math.min(innerHeight,r.bottom)-t
    if(w<2 || h<2) return false
    return [0.5,0.25,0.75].some(f=>{
      const hit=document.elementFromPoint(l+w/2,t+f*h)
      return !!hit && (hit===el || el.contains(hit))
    })
  }
  const all=selector=>[...document.querySelectorAll(selector)]
  const selectors='[role="alert"],[role="alertdialog"],[role="dialog"],[aria-modal="true"],dialog[open],.ant-message-notice,.ant-notification-notice,.ant-im-message-notice,.reds-toast,[class*="toast" i],[class*="modal" i],[class*="dialog" i],[class*="punish" i],[class*="ban-notice"],[data-e2e*="toast"]'
  const content='.im-ui-message-item,.chat-item,.xhs-im-msg-list,[data-message-id],article,.comment-item,.note-item,[data-e2e="comment-item"],[contenteditable="true"]'
  let popup='none',restriction,notice='none',warning
  const boxes=new Set(all(selectors))
  // 无语义类名的申诉浮层必须同时具备申诉按钮、定位容器与可见告警，不能凭正文判断。
  for(const button of all('button,[role="button"]')){
    if(!/^(我要申诉|去申诉|立即申诉)$/.test(normalize(button.innerText)) || !shown(button)) continue
    for(let p=button.parentElement;p && p!==document.body;p=p.parentElement){
      if(getComputedStyle(p).position==='fixed'){boxes.add(p);break}
    }
  }
  for(const box of boxes){
    if(box.closest(content) || !shown(box)) continue
    const kind=box.matches('[role="alert"],[class*="toast" i]')?'toast':'dialog'
    if(popup==='none') popup=kind
    // 单独核对承载文案的子节点，避免显示的容器包含透明或折叠的旧提示。
    const text=[box,...box.querySelectorAll('*')].filter(el=>!el.closest(content) &&
      [...el.childNodes].some(n=>n.nodeType===3 && n.textContent.trim()) && shown(el))
      .map(el=>[...el.childNodes].filter(n=>n.nodeType===3).map(n=>n.textContent).join('')).join('\n')
    const normalized=normalize(text)
    const other=normalized.replace(/(?:对方|该用户|此用户)操作频繁[，,]暂时无法接收(?:消息|私信)/g,'')
    const value=classify(text) || (other!==normalized?'restrictedTarget':undefined)
    const signal=other.replace(/(?:请勿|不要|切勿|请不要|不可|不得)(?:向任何人|向他人|向对方)?(?:泄露|透露|提供|转发|告知)(?:您的|你的|短信)?验证码/g,'')
    if(/安全验证|验证码|滑块验证|扫码验证|请完成验证/.test(signal)) warning='verification'
    else if(/一天最多可以和\d+个未关注自己的人打招呼/.test(signal)) warning='greetingLimit'
    else if(!warning && /操作频繁|请求过于频繁|操作过快|访问频繁/.test(signal)) warning='rate'
    else if(!warning && /请先登录|登录后继续/.test(signal)) warning='login'
    if(value){
      popup=kind
      if(restriction && restriction!==value) restriction='restrictedUnknown'
      else restriction=value
      notice='restriction'
    }
  }
  if(warning && restriction==='restrictedTarget') restriction='restrictedUnknown'
  if(warning && !restriction) notice=warning
  if(!input?.inspect) return restriction||null
  const route=/^\/user\//.test(location.pathname)?'profile':/^\/(chat|im|message)/.test(location.pathname)?'chat':
    /^\/search/.test(location.pathname)?'search':/^\/(video|note|explore)\//.test(location.pathname)?'detail':'other'
  const buttons=all('[data-e2e="user-info-follow-btn"],.user-page-header button,.user-info button,.user-page .follow-button,.user-page .follow-btn').filter(shown)
  const relations=new Set(buttons.map(el=>normalize(el.innerText)).map(t=>
    /^(已关注|互相关注|相互关注|朋友)$/.test(t)?'followed':/^(回关|[+＋]?关注)$/.test(t)?'unfollowed':undefined).filter(Boolean))
  const relation=relations.size===1?[...relations][0]:'unknown'
  return {route,popup,notice,restriction,relation,width:innerWidth,height:innerHeight,path:location.pathname,
    left:window.scrollX,top:window.scrollY,
    hint:!restriction && !!classify(document.body?.innerText),
    editor:all('textarea,input:not([type=hidden]),.xhs-im-input-bar-editor,[contenteditable="true"]').some(shown)}
}
