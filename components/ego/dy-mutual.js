// 抖音互关单项工具。来自搜索、作品或名单的目标都须核实本轮空间及主页。
// 所有页面读取都通过 page.evaluate 的纯函数完成；写入只通过 Ego 拟人化点击/键盘。
import { beforeWrite, pageRestriction, transientPageRead, interruptedHome } from './platform-evidence.js'
import { cleanPage } from './comment-pages.js'
import { existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { humanClick, humanMove } from './human.js'
import { prepareChatWindow, douyinComments, readDouyin, readDouyinChat } from './dy-comments.js'
import { mutualWait } from './mutual-wait.js'
import { createDyPacer } from './dy-pacing.js'
import { readDouyinSearchPage, readDouyinSearchUsers, readDouyinSearchNotes, searchDouyinKeyword } from './dy-search.js'

const BASE = 'https://www.douyin.com'
import { sleep, feedback, targetPageIssue, oncePerAction } from './step-clock.js'
const norm = s => String(s || '').replace(/[\u200b\u200c\u200d\ufeff]/g, '').replace(/\s+/g, ' ').trim()

// 在主页新标签里读取：目标 ID、昵称、抖音号、简介、近期作品、我方关注状态和私信入口。
// 传入 point/on 时只检查指定控件是否仍是该点下的命中对象，供 humanClick.beforePress 使用。
export function readDyMutualProfile({ target, point, on }) {
  const all = (root, sel) => [...root.querySelectorAll(sel)]
  const visible = el => {
    if (!el) return false
    const r = el.getBoundingClientRect(), s = getComputedStyle(el)
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' &&
      s.opacity !== '0' && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight
  }
  const one = xs => xs.length === 1 ? xs[0] : null
  const text = el => (el?.innerText || '').trim()
  if (location.origin !== 'https://www.douyin.com') return { code: 'wrongSite' }
  const body = document.body?.innerText || ''
  // 读取器由 EGO 单独序列化，规则与 xhsRestriction 的可见提示交叉回归。
  const prompt=value=>{
    const other=String(value||'').replace(/\s/g,'').replace(/(?:对方|该用户|此用户)操作(?:过于)?频繁[，,]?(?:暂时|暂)?无法接收(?:消息|私信)/g,'')
    const signal=other.replace(/(?:勿|不要|不可|不得|禁止)[^，,。！!；;|]{0,16}?(?:输入|填写|提交|获取|索取|发送|提供|透露|泄露|转发)(?:您的|你的)?(?:手机|短信|安全)?验证码/g,'')
    const verification=/安全验证(?!码)|滑块验证|滑动验证|拖动滑块|扫码验证|请(?:进行身份|完成)验证|验证后继续|(?:输入|填写|提交|获取|校验)(?:您的|你的)?(?:手机|短信|安全)?验证码|验证码(?:错误|已失效|已过期|不正确|已发送)|短信验证(?!码)|^验证码登录$/.test(signal)
    return verification || /请先登录|登录后继续|(?:请求|访问|操作)(?:过于|太)?频繁|操作过快|^(?:您|你|本人|本账号|当前账号).{0,18}(?:已被禁言|禁止评论)/.test(other)
  }
  const noticeVisible=el=>visible(el) && !el.hidden && el.getAttribute?.("aria-hidden")!=="true" &&
    getComputedStyle(el).opacity!=="0" && el.checkVisibility?.({opacityProperty:true,visibilityProperty:true})!==false &&
    !el.closest?.('article,[data-e2e="comment-item"],[data-e2e="im-dialog"],[contenteditable="true"]')
  const alerts=[...document.querySelectorAll('[role="alert"],[role="alertdialog"],[class*="toast" i],[class*="verify" i],.ant-message-notice')]
  if (/^(?:安全验证|请完成验证|扫码验证身份|请先登录|登录后继续)$/.test(document.body?.innerText?.trim()) ||
      alerts.some(el=>noticeVisible(el) && prompt(el.innerText)) ||
      [...document.querySelectorAll('[data-e2e="login-mask"],[id*="captcha"],iframe[src*="captcha"],input[autocomplete="one-time-code"],input[placeholder*="验证码"]')].some(noticeVisible))
    return { code: 'loginOrVerification' }
  let path = ''
  try { path = decodeURIComponent(location.pathname).replace(/\/$/, '') } catch { return { code: 'wrongSite' } }
  if (path !== '/user/' + target) return { code: 'targetMismatch' }
  const info = one(all(document, '[data-e2e="user-info"]').filter(visible))
  if (!info) return { code: 'profileUnavailable' }
  const heading = one(all(info, 'h1').filter(visible))
  let nickname = text(heading)
  // 抖音把昵称中的表情渲染成 img，私信标题仍是 Unicode。仅当完整昵称与当前个人页标题一致才采用。
  if (heading?.querySelector('img[alt]')) {
    const copy = heading.cloneNode(true)
    for (const img of copy.querySelectorAll('img[alt]')) img.replaceWith(img.alt)
    const full = copy.textContent.trim()
    if (full && document.title.replace(/的抖音\s*-\s*抖音$/, '').trim() === full) nickname = full
  }
  if (!nickname) return { code: 'profileUnavailable' }
  const detail = all(document, '[data-e2e="user-detail"]').filter(visible)[0] || document
  const buttons = all(detail, 'button,[role="button"]').filter(visible)
  let followBtn = one(buttons.filter(b => b.getAttribute('data-e2e') === 'user-info-follow-btn'))
  if (!followBtn) followBtn = one(buttons.filter(b => /^(关注|已请求|已关注|互相关注|相互关注|朋友|回关|\+关注)$/.test(text(b))))
  const chatBtn = one(buttons.filter(b => text(b) === '私信'))
  const followLabel = text(followBtn)
  const relation = ['已关注', '互相关注', '相互关注', '朋友'].includes(followLabel) ? 'followed'
    : followLabel === '已请求' ? 'requested'
    : ['关注', '回关', '+关注'].includes(followLabel) ? 'unfollowed' : 'unknown'
  const infoText = text(info).replace(/\s+/g, ' ').slice(0, 1600)
  const handle = /抖音号\s*[:：]\s*([^\s]+)/.exec(infoText)?.[1] || ''
  const ip = /IP属地\s*[:：]\s*([^\s]+)/.exec(infoText)?.[1] || ''
  const moreEl = one(all(info, '*').filter(e => e.children.length === 0 && text(e) === '更多' && visible(e)))
  const list = document.querySelector('[data-e2e="user-post-list"]')
  const works = []
  if (list) {
    const seen = new Set()
    for (const a of all(list, 'a[href*="/video/"]')) {
      const href = a.getAttribute('href') || ''
      if (!href || seen.has(href)) continue
      const img = a.querySelector('img[alt]')
      const title = (img?.getAttribute('alt') || text(a)).replace(/\s+/g, ' ').trim().slice(0, 200)
      if (!title) continue
      seen.add(href)
      works.push(title)
      if (works.length >= 12) break
    }
  }
  // 窄窗口中按钮可能只露出一部分。只在视口内、仍命中原按钮的区域选点，留出鼠标落点偏移。
  const r = el => {
    if (!el) return null
    const b = el.getBoundingClientRect()
    const left = Math.max(0, b.left), top = Math.max(0, b.top)
    const right = Math.min(innerWidth, document.documentElement.clientWidth, b.right)
    const bottom = Math.min(innerHeight, document.documentElement.clientHeight, b.bottom)
    if (right - left < 6 || bottom - top < 6) return null
    for (const u of [0.5, 0.25, 0.75]) {
      const x = Math.round(left + (right - left) * u), y = Math.round((top + bottom) / 2)
      if ([[0,0],[-2,0],[2,0],[0,-2],[0,2]].every(([dx,dy]) =>
        el.contains(document.elementFromPoint(x + dx, y + dy)))) return { x, y }
    }
    return null
  }
  const followPoint = r(followBtn), messagePoint = r(chatBtn), morePoint = r(moreEl)
  let hit = true
  if (point && on) {
    const targetBtn = on === 'follow' ? followBtn : on === 'message' ? chatBtn : on === 'more' ? moreEl : null
    hit = !!targetBtn && targetBtn.contains(document.elementFromPoint(point.x, point.y))
  }
  return {
    ok: true, target, nickname, handle, ip, infoText, works, relation,
    followLabel, followPoint, messagePoint, morePoint, hasMessageEntry: !!chatBtn,
    ...(point ? { hit } : {}),
  }
}

export function readDyCommentEntryPoint() {
  const visible = el => {
    if (!el) return false
    const r = el.getBoundingClientRect(), s = getComputedStyle(el)
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' &&
      s.opacity !== '0' && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight
  }
  if (location.origin !== 'https://www.douyin.com') return { code: 'wrongSite' }
  const icon = [...document.querySelectorAll('[data-e2e="feed-comment-icon"],[data-e2e="detail-comment-icon"]')].find(visible)
  if (!icon) return { ok: true, point: null }
  const r = icon.getBoundingClientRect()
  return { ok: true, point: { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } }
}

// 综合页作品详情中，每条评论作者头像的可点击区域。只读取选中评论的作者链接。
export function readCommentAvatar({ commentId, userId }) {
  const all = (root, sel) => [...root.querySelectorAll(sel)]
  const visible = el => {
    if (!el) return false
    const r = el.getBoundingClientRect(), s = getComputedStyle(el)
    return r.width > 0 && r.height > 0 && s.visibility === 'visible' && s.opacity !== '0' &&
      r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight
  }
  const text = el => (el?.innerText || '').trim()
  if (location.origin !== 'https://www.douyin.com') return { code: 'wrongSite' }
  const itemSelector = '[data-e2e="comment-item"],.comment-item'
  const items = all(document, itemSelector).filter(visible)
  const cidOf = el => {
    if (!el) return ''
    const tooltip = all(el, '[data-e2e="video-comment-more"] [id^="tooltip_"]')
      .filter(e => e.closest(itemSelector) === el)
    const ids = [...new Set([el.dataset.commentId, el.dataset.cid, /^comment-([\w-]+)$/.exec(el.id)?.[1],
      ...tooltip.map(e => /^tooltip_(\d{18,20})$/.exec(e.id)?.[1])].filter(Boolean))]
    return ids.length === 1 ? ids[0] : ''
  }
  for (const item of items) {
    if (cidOf(item) !== commentId) continue
    const anchors = all(item, 'a[href*="/user/"]').filter(a => visible(a) && !a.closest('[data-e2e="reply-to"]') &&
      a.closest(itemSelector) === item)
    const a = anchors.find(a => {
      if (!a.querySelector('img')) return false
      try { return new URL(a.href).pathname.replace(/\/$/, '') === '/user/' + userId } catch { return false }
    })
    if (!a) return { code: 'profileLinkMissing' }
    const r = a.getBoundingClientRect()
    return { ok: true, point: { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }, nickname: text(anchors.find(x => text(x))) }
  }
  return { code: 'commentMissing' }
}

// 详情页正文里常有 @提及，readDouyin 的作者链接集合会把 mention 也算进去；作品作者区仍由 user-info 唯一给出。
async function readNoteAuthorId(page) {
  return await page.evaluate(() => {
    const visible = el => {
      if (!el) return false
      const r = el.getBoundingClientRect(), s = getComputedStyle(el)
      return r.width > 0 && r.height > 0 && s.visibility === 'visible' && s.opacity !== '0' &&
        r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight
    }
    const info = [...document.querySelectorAll('[data-e2e="user-info"]')].find(visible)
    if (!info) return ''
    for (const a of info.querySelectorAll('a[href*="/user/"]')) {
      try {
        const id = /^\/user\/([\w-]{1,120})\/?$/.exec(new URL(a.href).pathname)?.[1]
        if (id && id !== 'self') return id
      } catch { /* ignore malformed link */ }
    }
    return ''
  })
}

async function pageFor(space, label, target, previousProbe=false) {
  if (!label) throw Error('homeLabelMissing')
  const pages = await space.pages()
  const page = pages.find(p => p.label === label && p.label !== 'p1')
  if (!page) throw Error(pages.some(p=>p.label==='p1' && p.spaceId===space.spaceId && p.openedBy!=='unknown')
    ?'targetPageMissing':'spaceUnavailable')
  if (page.spaceId !== space.spaceId || page.openedBy === 'unknown') throw Error('spaceUnavailable')
  let url
  try { url = new URL(await page.url()) }
  catch(error) {
    if(previousProbe && transientPageRead(error)) {
      if(previousProbe==='retry')throw error
      return pageFor(space,label,target,'retry')
    }
    throw Error('homeUnavailable')
  }
  if (url.origin !== BASE) throw Error(await targetPageIssue(space,page,url.href,BASE)||'wrongSite')
  if (url.pathname.replace(/\/$/, '') !== '/user/' + target) throw Error('targetHomeChanged')
  return page
}

export function hasDyHistory(messages,reviewed) {
  if (!reviewed) return messages.some(m=>!m.system || m.fromMe || m.sender || m.rejected)
  return messages.length!==reviewed.length || messages.some((m,i)=>{
    const old=reviewed[i]
    return !old || old.id!==m.id || old.text!==m.text || old.system!==m.system ||
      old.bubble!==m.bubble || !!old.sender!==!!m.sender || !!old.avatarOnly!==!!m.avatarOnly ||
      (m.sender && !m.avatarOnly) || m.fromMe || m.rejected
  })
}

export async function douyinMutual(space, cfg) {
  const home = space.page('p1')
  const stopped = () => (typeof cfg.deadline === 'number' && Date.now() >= cfg.deadline) || (cfg.stopFile && existsSync(cfg.stopFile))
  const checkLive = () => { if (stopped()) throw Error(Date.now() >= Number(cfg.deadline) ? 'expired' : 'stopped') }
  const pacer = createDyPacer({
    sleep: mutualWait(cfg.waitFile, cfg.op==='dismiss_inbox'?'dismiss_inbox':undefined),
    stateFile: cfg.pacingStateFile || (cfg.workspace?.runDir ? join(cfg.workspace.runDir, 'dy-pacing-last.json') : ''),
  })
  const waitForAction=oncePerAction(key=>pacer.wait(key))
  const pace = async key => {
    checkLive()
    await waitForAction(key)
    checkLive()
  }
  const alert=async(page,write=false)=>{
    if(!cfg.evidence) return
    const issue=write?await beforeWrite(page):await pageRestriction(page)
    if(issue) throw Error(issue)
  }
  const readProfile = async (page, target, arg = {}) => {
    const p = await page.evaluate(readDyMutualProfile, { target, ...arg })
    if (p.code === 'loginOrVerification' || p.code === 'wrongSite') throw Error(p.code)
    return p
  }
  // 常规观察只读风险，不反复扫描登录身份。最终按下前才提取本轮身份凭据。
  const guardPage = async (page,write=false,identity=write,previousProbe=false) => {
    checkLive()
    if (page.spaceId !== space.spaceId || page.openedBy === 'unknown') throw Error('spaceUnavailable')
    const prior=previousProbe && cfg.evidence ? await pageRestriction(page,true) : await alert(page,write)
    if(prior && prior!=='restrictedTarget') throw Error(prior)
    const result=await page.evaluate(readDouyin,{view:identity?'identity':'risk',
      cfg:{mutual:true,accountId:cfg.accountId,checkedAvatar:cfg.profileProof?.avatar}})
    if(identity && ['identityNotReady','identityUncertain'].includes(result.code)) {
      const evidence=result.evidence
      throw Object.assign(Error('identityUncertain'),{identityDetail:cfg.op+
        (evidence?' · 导航账号数 '+evidence.ids+' · 头像数 '+evidence.avatars:' · 身份信息未加载')})
    }
    if(result.code) throw Error(result.code)
    if(identity && result.self_user_id!==cfg.accountId) throw Error(result.self_user_id?'accountMismatch':'identityUncertain')
    if(prior) throw Error(prior)
  }
  // 只处理本轮新建并绑定到原作品的标签。关闭回包丢失时以空间实际列表为准。
  const closeWork=async(label,id,allowBlank=false)=>{
    if(!/^p\d+$/.test(label) || label==='p1' || !/^\d{1,22}$/.test(id))throw Error('noteLabelMissing')
    const ownedPage=async()=>{
      const p=(await space.pages()).find(row=>row.label===label)
      if(p && (p.spaceId!==space.spaceId || p.openedBy!=='agent'))throw Error('spaceUnavailable')
      return p
    }
    const page=await ownedPage()
    if(!page)return {ok:true,alreadyClosed:true}
    const href=await page.url()
    if(!allowBlank || !['about:blank','chrome-error://chromewebdata/'].includes(href)){
      const url=new URL(href)
      if(url.origin!==BASE)throw Error('wrongSite')
      if(!['/video/'+id,'/note/'+id].includes(url.pathname.replace(/\/$/,'')))throw Error('noteUnavailable')
      await guardPage(page)
      if(!await cleanPage(page,space))throw Error('reviewRequired')
    }
    const current=await ownedPage()
    if(!current)return {ok:true,alreadyClosed:true}
    if(await current.url()!==href)throw Error('noteUnavailable')
    checkLive()
    try{await current.close()}catch(error){
      if(/ownership|takeover|space.?unavailable|user.?control|closed by user/i.test(error.message))throw Error('spaceUnavailable')
    }
    if(await ownedPage())throw Error('noteClosePending')
    return {ok:true,closed:true}
  }
  const reloadDelay = 2500
  const stableRelation = async (page, target, confirming, refreshed = false) => {
    const end = Date.now() + (confirming ? 15000 : 9000)
    // 刷新后页面可能先显示默认的“关注”。只延后否定结论，期间继续读取真实关系。
    const earliestNegative = refreshed ? Date.now() + reloadDelay + 2000 : 0
    let previous = '', since = 0, seenFollowed = false
    while (Date.now() < end) {
      checkLive()
      await alert(page)
      const cur = await feedback(()=>readProfile(page,target),'relationStable')
      if (cur.code === 'targetMismatch') throw Error('profileChanged')
      const relation = cur.ok ? cur.relation : 'unknown'
      if (relation==='followed') seenFollowed=true
      if (confirming && seenFollowed && relation==='unfollowed') throw Error('followReverted')
      if (previous !== relation) { previous = relation; since = Date.now() }
      if ((relation === 'followed' || relation === 'requested' ||
          (!confirming && relation === 'unfollowed' && Date.now() >= earliestNegative)) &&
          Date.now() - since >= 2000) {
        await guardPage(page)
        const latest = await feedback(()=>readProfile(page,target),'relationStable')
        if (latest.ok && latest.relation === relation) return relation
        if(confirming && seenFollowed && latest.relation==='unfollowed') throw Error('followReverted')
        previous = ''
      }
      await sleep(400,'relationStable')
    }
    await guardPage(page)
    return 'unknown'
  }
  // 点击页保留原文档，不能用 reload 中断可能仍在提交的关注。
  // 每次只在同一空间新建一个只读页，按目标 ID 独立加载，不复用搜索结果或乐观按钮。
  // 每轮只借用本轮自己创建的核验页。点击前先拿到页面，禁止提交后才发现无法开页。
  const reserveProbe = async (allocate=true) => {
    checkLive()
    const pages=await space.pages()
    const ref=cfg.reuseProbe && cfg.relationProbe
    if(cfg.reuseProbe && !pages.some(p=>p.label==='p1' && p.spaceId===space.spaceId && p.openedBy!=='unknown'))
      throw Error('spaceUnavailable')
    const existing=ref && pages.find(p=>p.label===ref.label)
    if(existing) {
      if(existing.label==='p1' || existing.label===cfg.label || existing.spaceId!==space.spaceId ||
          existing.openedBy==='unknown') throw Error('spaceUnavailable')
      let previous=false
      try {
        if(ref.target) {
          previous=!!cfg.target && ref.target!==cfg.target
          await pageFor(space,ref.label,ref.target,previous)
          await guardPage(existing,false,true,previous)
          const panel=await existing.evaluate(readDouyinChat,{cfg:{mutual:true,expectedUserId:ref.target}})
          if(['loginOrVerification','wrongSite','accountMismatch','identityUncertain'].includes(panel.code))throw Error(panel.code)
          if(panel.ok || panel.code!=='chatUnavailable' || panel.editor?.text) throw Error('followProbeOccupied')
        } else if(await existing.url()!=='about:blank') throw Error('spaceUnavailable')
        return existing
      } catch(error) {
        if(!['targetHomeChanged','targetPageMissing','followProbeOccupied'].includes(error.message) &&
          !(previous && (error.message==='restrictedTarget' || transientPageRead(error))))throw error
        // 只解除旧核验引用，留下原页、会话和草稿。提交后不再临时分配核验页。
        cfg.relationProbe=null
      }
    }
    if(cfg.reuseProbe) {
      cfg.relationProbe=null
      if(!allocate) throw Error('followProbeMissing')
      if(pages.length>=5) throw Error('followProbeCapacity')
    }
    checkLive()
    let probe
    try {probe=await space.newPage()} catch(e) {
      if(/ownership|takeover|space.?unavailable|user.?control|closed by user|space.*(missing|closed|not found)/i.test(e.message)) throw Error('spaceUnavailable')
      if(/^(expired|stopped|wrongSite|accountMismatch|loginOrVerification)$/.test(e.message)) throw e
      throw Error(/quota|limit|max.*(tabs|pages)|budget/i.test(e.message)?'followProbeCapacity':'followProbeUnavailable')
    }
    if(!probe.label || pages.some(p=>p.label===probe.label) || probe.label==='p1' ||
       probe.spaceId!==space.spaceId || probe.openedBy==='unknown') throw Error('spaceUnavailable')
    if(cfg.reuseProbe) {
      if(await probe.url()!=='about:blank') throw Error('spaceUnavailable')
      cfg.relationProbe={label:probe.label}
    }
    return probe
  }
  const independentRelation = async (page,target) => {
    await guardPage(page)
    await sleep(reloadDelay,'relationStable')
    checkLive()
    await pageFor(space,cfg.label,target)
    await guardPage(page)
    const probe=await reserveProbe(cfg.op!=='follow')
    let close=false
    try {
      checkLive()
      try {
        await probe.goto(BASE+'/user/'+encodeURIComponent(target),{waitUntil:'load',timeout:30000})
      } catch (e) {
        if (/ownership|takeover|spaceUnavailable|user.?control|closed by user/i.test(e.message)) throw Error('spaceUnavailable')
        const url=await probe.url()
        if (url==='about:blank'||url==='chrome-error://chromewebdata/') {
          close=true
          throw Error('followUnverified')
        }
        await pageFor(space,probe.label,target)
        await guardPage(probe)
        close=true
        throw Error('followUnverified')
      }
      await pageFor(space,probe.label,target)
      if(cfg.reuseProbe) cfg.relationProbe={label:probe.label,target}
      await guardPage(probe)
      const fresh=await stableRelation(probe,target,false,true)
      await pageFor(space,probe.label,target)
      await guardPage(probe,false,true)
      await pageFor(space,cfg.label,target)
      await guardPage(page,false,true)
      const original=await feedback(()=>readProfile(page,target),'relationStable')
      const current=await feedback(()=>readProfile(probe,target),'relationStable')
      const source=original.ok?original.relation:'unknown'
      const independent=current.ok&&current.relation===fresh?fresh:'unknown'
      close=!cfg.reuseProbe
      return {after:source===independent?source:'unknown',source,independent}
    } finally {
      if(close && !stopped()){
        const owned=(await space.pages()).find(p=>p.label===probe.label)
        if(owned) {
          if(owned.spaceId!==space.spaceId || owned.openedBy==='unknown') throw Error('spaceUnavailable')
          const url=await owned.url()
          if(url!=='about:blank' && url!=='chrome-error://chromewebdata/') await pageFor(space,probe.label,target)
          await owned.close()
          if(cfg.reuseProbe) cfg.relationProbe=null
        }
      }
    }
  }
  const op = String(cfg.op || '')
  if(op==='leave_home' && cfg.interruptedOpening)
    return interruptedHome(space,cfg.label,cfg.target,BASE,checkLive,guardPage,true)
  if(cfg.reuseProbe && ['open_home','open_comment_home','open_note'].includes(op) && (await space.pages()).length>=5)
    return {ok:false,code:'followProbeCapacity',beforeSubmit:true}

  if (op === 'check') {
    await pace('account_check')
    if(cfg.reviewLabel && cfg.identity===cfg.accountId) {
      const page=(await space.pages()).find(p=>p.label===cfg.reviewLabel)
      if(!page) throw Error('identityUncertain')
      await guardPage(page,true)
      return {ok:true,identity:cfg.accountId,self_user_id:cfg.accountId}
    }
    // 只读复核保留原主页、草稿和会话，不能在原搜索页导航。
    if(cfg.recheck && cfg.reuseProbe && (await space.pages()).length>=5) throw Error('followProbeCapacity')
    const page=cfg.recheck?await space.newPage():home
    if(page.spaceId!==space.spaceId||page.openedBy==='unknown') throw Error('spaceUnavailable')
    let result
    try { result = await douyinComments(space, {...cfg,checkPage:page}) }
    catch(error) {
      // 仅回收本次新建、导航失败且仍为空的受管页。真实站点及登录风险现场保留。
      if(cfg.recheck && transientPageRead(error) && page.openedBy==='agent' && page.label!=='p1' && /^p\d+$/.test(page.label)) {
        const own=(await space.pages()).find(p=>p.label===page.label)
        if(own && (own.spaceId!==space.spaceId || own.openedBy!=='agent')) throw Error('spaceUnavailable')
        if(own && ['about:blank','chrome-error://chromewebdata/'].includes(await own.url())) {
          checkLive()
          await own.close()
        }
      }
      throw error
    }
    if(cfg.recheck) await page.close()
    else await prepareChatWindow(home,space,checkLive)
    return { ok: true, identity: result.identity, self_user_id: result.self_user_id,
      selfName: result.selfName, profileProof: result.profileProof, spaceId: result.spaceId }
  }
  if (op === 'search') {
    const result = await searchDouyinKeyword(home, String(cfg.keyword || ''), { tab: cfg.tab || 'general', pace })
    return { ok: true, keyword: result.keyword, tab: result.tab, empty: result.empty }
  }
  if (op === 'scan') {
    const state = await home.evaluate(readDouyinSearchPage, cfg.keyword)
    if (state.code) throw Error(state.code)
    if (!state.keywordMatch) throw Error('searchChanged')
    const tab = cfg.tab === 'user' ? 'user' : 'general'
    if (state.tab !== tab) throw Error('searchChanged')
    const view = await home.evaluate(tab === 'user' ? readDouyinSearchUsers : readDouyinSearchNotes)
    if (view.code) throw Error(view.code)
    return { ok: true, tab, candidates: view.candidates || [], notes: view.notes || [], empty: !!view.empty, end: !!view.end }
  }
  if (op === 'scroll_results') {
    checkLive()
    const tab = cfg.tab === 'user' ? 'user' : 'general'
    const read = () => home.evaluate(tab === 'user' ? readDouyinSearchUsers : readDouyinSearchNotes).then(v => {
      if (v.code) throw Error(v.code)
      return v
    })
    const before = await read()
    const beforeY = await home.evaluate(() => Math.round(scrollY))
    await pace('results_scroll')
    await guardPage(home)
    const scope=await home.evaluate(readDouyinSearchPage,cfg.keyword)
    if(!scope.keywordMatch || scope.tab!==tab) throw Error('searchChanged')
    const center = await home.evaluate(() => ({ x: Math.floor(innerWidth / 2), y: Math.floor(innerHeight / 2) }))
    await home.mouse.move(center.x, center.y)
    await sleep(180)
    await guardPage(home)
    await home.mouse.wheel(0, 800, { label: '浏览下一屏搜索结果' })
    await sleep(1200)
    const after = await read()
    const afterY = await home.evaluate(() => Math.round(scrollY))
    const sig = v => (v.candidates || v.notes || []).map(x => x.id || x.note_id).join('|')
    return { ok: true, moved: sig(before) !== sig(after) || beforeY !== afterY, end: !!after.end }
  }
  let opening
  try {
  if (op === 'open_home') {
    checkLive()
    const target = String(cfg.target || '')
    if (!/^[A-Za-z0-9_-]{6,200}$/.test(target)) throw Error('invalidTarget')
    let page = null
    if (cfg.from === 'search' && (cfg.tab || 'user') === 'user') {
      const state = await home.evaluate(readDouyinSearchPage, cfg.keyword)
      if (state.code) throw Error(state.code)
      if (!state.keywordMatch || state.tab !== 'user') throw Error('searchChanged')
      const listing = await home.evaluate(readDouyinSearchUsers)
      if (listing.code) throw Error(listing.code)
      const c = (listing.candidates || []).find(x => x.id === target)
      if (!c) throw Error('candidateMissing')
      await pace('profile_open')
      await guardPage(home)
      const refreshed = await home.evaluate(readDouyinSearchPage, cfg.keyword)
      if(!refreshed.keywordMatch || refreshed.tab!=='user') throw Error('searchChanged')
      const fresh = (await home.evaluate(readDouyinSearchUsers)).candidates?.find(x=>x.id===target)
      if(!fresh?.point) throw Error('candidateMissing')
      const popup = home.waitForEvent('popup', { timeout: 12000 }).catch(() => null)
      const tap = await humanClick(home, fresh.point, { beforePress: async point => {
        if (stopped()) return false
        await guardPage(home)
        const now = await home.evaluate(readDouyinSearchUsers)
        if (now.code) return false
        const n = (now.candidates || []).find(x => x.id === target)
        return !!(n && Math.abs(n.point.x - point.x) < 24 && Math.abs(n.point.y - point.y) < 24)
      } })
      opening=page=await popup
      if (page && (page.spaceId !== space.spaceId || page.openedBy === 'unknown')) throw Error('spaceUnavailable')
      if (!tap.ok) { if (page) await page.close().catch(() => {}); throw Error('profileOpenFailed') }
      if (!page) throw Error('profilePopupMissing')
    } else {
      await pace('profile_open')
      opening=page=await space.newPage()
      if (page.spaceId !== space.spaceId || page.openedBy === 'unknown') throw Error('spaceUnavailable')
      try {
        await page.goto(BASE + '/user/' + encodeURIComponent(target), { waitUntil: 'load', timeout: 45000 })
      } catch(error) {
        if(/ownership|takeover|spaceUnavailable|user.?control|closed by user/i.test(error.message)) throw Error('spaceUnavailable')
        await guardPage(home)
        if(page.spaceId!==space.spaceId || page.openedBy==='unknown') throw Error('spaceUnavailable')
        if(transientPageRead(error))throw error
        const url=await page.url()
        if(url==='about:blank' || url==='chrome-error://chromewebdata/') {
          await page.close().catch(()=>{})
          throw Error('profileLoadFailed')
        }
        if(new URL(url).origin!==BASE) throw Error('wrongSite')
      }
    }
    let p = null
    for (let i = 0; i < 60 && !p; i++) {
      if (i) await sleep(250)
      const cur = await readProfile(page, target)
      if (cur.code === 'targetMismatch') { await page.close().catch(() => {}); throw Error(cur.code) }
      if (cur.ok) p = cur
    }
    if (!p?.ok) { await page.close().catch(() => {}); throw Error('profileUnavailable') }
    if(cfg.expectFollowed && p.relation!=='followed') {
      const stable=await stableRelation(page,target,false)
      if(stable!=='followed') throw Error(stable==='unfollowed'?'followReverted':'followUnverified')
      p=await readProfile(page,target)
    }
    if (p.morePoint) {
      await pace('profile_expand')
      const tap = await humanClick(page, p.morePoint, { beforePress: async point => {
        if (stopped()) return false
        const now = await readProfile(page, target, { on: 'more', point })
        return !!(now.ok && now.hit)
      } })
      if (tap.ok) {
        await sleep(350)
        const again = await readProfile(page, target)
        if (again.ok) p = again
      }
    }
    if(cfg.expectFollowed && p.relation!=='followed') throw Error(p.relation==='unfollowed'?'followReverted':'followUnverified')
    return {
      ok: true, target, label: page.label, relation: p.relation, nickname: p.nickname,
      handle: p.handle, ip: p.ip, infoText: p.infoText, works: p.works, followLabel:p.followLabel,
      hasMessage: !!p.messagePoint, followPoint: p.followPoint, messagePoint: p.messagePoint,
    }
  }
  if (op === 'open_note') {
    checkLive()
    const noteId = String(cfg.note_id || '')
    const path = String(cfg.path || '/note/' + noteId)
    if (!/^\d{1,22}$/.test(noteId) || !['/video/' + noteId, '/note/' + noteId].includes(path)) throw Error('invalidNote')
    const search = await home.evaluate(readDouyinSearchPage, cfg.keyword)
    if (search.code) throw Error(search.code)
    if (!search.keywordMatch) throw Error('searchChanged')
    await pace('note_open')
    const notePage = await space.newPage()
    if (notePage.spaceId !== space.spaceId || notePage.openedBy === 'unknown') throw Error('spaceUnavailable')
    let stage = 'noteNavigation'
    try {
      await notePage.goto(BASE + path, { waitUntil: 'load', timeout: 45000 })
      const dest = new URL(await notePage.url())
      if (dest.origin !== BASE) throw Error('wrongSite')
      await guardPage(notePage)
      if (dest.pathname.replace(/\/$/, '') !== '/video/' + noteId && dest.pathname.replace(/\/$/, '') !== '/note/' + noteId)
        throw Error('wrongWork')
      stage = 'noteAuthor'
      let authorId = ''
      for (let i = 0; i < 40 && !authorId; i++) {
        if (i) await sleep(250)
        checkLive()
        authorId = await readNoteAuthorId(notePage)
      }
      await guardPage(notePage)
      if (!authorId) throw Error('authorUnknown')
      const checkedAvatar = cfg.profileProof?.avatar
      const commentCfg = { accountId: cfg.accountId, expectedNoteId: noteId, expectedAuthor: authorId,
        keyword: cfg.keyword, checkedAvatar, reuseIdentity:cfg.identity===cfg.accountId }
      stage = 'noteDetail'
      let detailState = null, reveals = 0
      for (let i = 0; i < 30; i++) {
        await sleep(i ? 350 : 500)
        checkLive()
        const s = await notePage.evaluate(readDouyin, { cfg: commentCfg, view: 'detail' })
        if (s.code === 'loginOrVerification' || s.code === 'wrongSite') throw Error(s.code)
        if (s.code === 'authorUnknown') continue
        if (s.code) throw Error(s.code)
        detailState = s
        if (s.ready || reveals >= 5) break
        if (s.below || s.point) reveals++
        if (s.below && !s.point) {
          // 评论在首屏下方：和手动阅读一样，先把评论列表滚进视区再继续。
          await pace('comments_reveal')
          const moved = await humanMove(notePage, s.below)
          if (!moved.ok) throw Error('scrollTargetUnknown')
          await guardPage(notePage)
          await notePage.mouse.move(s.below.x, s.below.y)
          await notePage.mouse.wheel(0, 520, { label: '向下阅读作品评论' })
          await sleep(1200)
        } else if (s.point) {
          await pace('comments_reveal')
          await humanClick(notePage, s.point, { beforePress: async point => {
            if (stopped()) return false
            const now = await notePage.evaluate(readDouyin, { cfg: commentCfg, view: 'detail' })
            if (now.code) throw Error(now.code)
            return !!(now.point && Math.abs(now.point.x - point.x) < 20 && Math.abs(now.point.y - point.y) < 20)
          } })
          await sleep(1000)
        }
      }
      stage = 'noteComments'
      let state = null
      let stateCode = ''
      for (let i = 0; i < 30; i++) {
        if (i) await sleep(300)
        checkLive()
        state = await notePage.evaluate(readDouyin, { cfg: commentCfg, view: 'comments' })
        if (state.comments) break
        stateCode = state.code || ''
        if (!['authorUnknown', 'commentUnavailable'].includes(stateCode)) throw Error(stateCode || 'commentUnavailable')
      }
      if (!state?.comments) {
        if (stateCode === 'authorUnknown') throw Error(stateCode)
        state = {comments:[], author_id:authorId}
      }
      return {
        ok: true, label: notePage.label, note_id: noteId,
        title: state.title || detailState?.title || await notePage.title().catch(() => ''),
        author_id: state.author_id || authorId, comments: state.comments,
      }
    } catch (error) {
      checkLive()
      const reason = String(error?.message || '')
      // 仅将作品读取阶段明确的网络或文档切换异常交给 DSH 恢复。保留账号、归属和验证类停止信号。
      if (/task.?space|spaceUnavailable|ownership|takeover|hand.?off|closed by user|user.?control/i.test(reason)) throw Error('spaceUnavailable')
      if (/login|captcha|verif|risk|accountMismatch|identityNotReady/i.test(reason)) {
        if (/^[\w]+$/.test(reason)) throw error
        throw Error('loginOrVerification')
      }
      const interrupted = transientPageRead(error) || /net::ERR_(?:CONNECTION|NETWORK)|cannot find context with specified id|frame was detached|navigation timeout|timed?\s*out|TimeoutError/i.test(reason)
      if(interrupted || ['authorUnknown','commentUnavailable','noteUnavailable'].includes(reason)){
        try{await closeWork(notePage.label,noteId,true)}
        catch(closeError){
          if(!transientPageRead(closeError) && !['noteClosePending','reviewRequired','noteUnavailable'].includes(closeError.message))throw closeError
          return {ok:false,code:'noteClosePending',message:stage,retainedNote:{id:noteId,label:notePage.label}}
        }
      }
      if(!interrupted && /^[\w]+$/.test(reason))throw error
      return { ok: false, code: interrupted ? 'noteReadInterrupted' : stage + 'Failed', message: stage }
    }
  }
  if (op === 'open_comment_home') {
    checkLive()
    const target = String(cfg.target || '')
    const noteLabel = String(cfg.label || '')
    if (!noteLabel || noteLabel === 'p1') throw Error('noteLabelMissing')
    const pages = await space.pages()
    const notePage = pages.find(p => p.label === noteLabel)
    if (!notePage) throw Error('noteUnavailable')
    await guardPage(notePage)
    const avatar = await notePage.evaluate(readCommentAvatar, { commentId: cfg.comment_id, userId: target })
    if (avatar.code === 'loginOrVerification' || avatar.code === 'wrongSite') throw Error(avatar.code)
    if (!avatar.ok) throw Error(avatar.code || 'profileLinkMissing')
    await pace('commenter_open')
    const popup = notePage.waitForEvent('popup', { timeout: 12000 }).catch(() => null)
    const tap = await humanClick(notePage, avatar.point, { beforePress: async point => {
      if (stopped()) return false
      const now = await notePage.evaluate(readCommentAvatar, { commentId: cfg.comment_id, userId: target })
      return !!(now.ok && Math.abs(now.point.x - point.x) < 24 && Math.abs(now.point.y - point.y) < 24)
    } })
    const page = opening = await popup
    if (page && (page.spaceId !== space.spaceId || page.openedBy === 'unknown')) throw Error('spaceUnavailable')
    if (!tap.ok) { if (page) await page.close().catch(() => {}); throw Error('profileOpenFailed') }
    if (!page) throw Error('profilePopupMissing')
    let p = null
    for (let i = 0; i < 60 && !p; i++) {
      if (i) await sleep(250)
      const cur = await readProfile(page, target)
      if (cur.code === 'targetMismatch') { await page.close().catch(() => {}); throw Error(cur.code) }
      if (cur.ok) p = cur
    }
    if (!p?.ok) { await page.close().catch(() => {}); throw Error('profileUnavailable') }
    if (p.morePoint) {
      await pace('profile_expand')
      const expand = await humanClick(page, p.morePoint, { beforePress: async point => {
        if (stopped()) return false
        const now = await readProfile(page, target, { on: 'more', point })
        return !!(now.ok && now.hit)
      } })
      if (expand.ok) {
        await sleep(350)
        const again = await readProfile(page, target)
        if (again.ok) p = again
      }
    }
    return {
      ok: true, target, label: page.label, relation: p.relation, nickname: p.nickname,
      handle: p.handle, ip: p.ip, infoText: p.infoText, works: p.works, followLabel:p.followLabel,
      hasMessage: !!p.messagePoint, followPoint: p.followPoint, messagePoint: p.messagePoint, from: 'comment',
    }
  }
  } catch(error) {
    if(!['open_home','open_comment_home'].includes(op) || !transientPageRead(error))throw error
    if(/ownership|takeover|spaceUnavailable|user.?control|closed by user/i.test(error.message))throw Error('spaceUnavailable')
    return interruptedHome(space,opening?.label,cfg.target,BASE,checkLive,guardPage)
  }
  if (op === 'close_note') {
    const label = String(cfg.label || '')
    if(!(await space.pages()).some(p=>p.label===label))return {ok:true,alreadyClosed:true}
    await pace('note_close')
    return closeWork(label,String(cfg.expectedNoteId||''),cfg.closeOnly===true)
  }
  if (op === 'leave_home') {
    const target = String(cfg.target || '')
    if (!cfg.label || cfg.label === 'p1') throw Error('homeLabelMissing')
    const pages = await space.pages()
    const page = pages.find(p => p.label === cfg.label)
    if (!page) return { ok: true, target, alreadyClosed: true }
    if (page.spaceId !== space.spaceId || page.openedBy === 'unknown') throw Error('spaceUnavailable')
    if(cfg.retire && page.openedBy!=='agent')return {ok:true,target,closed:false,skip:'checkChat'}
    await pageFor(space,cfg.label,target)
    const chatCfg={mutual:true,expectedUserId:target}
    if(cfg.reviewSnapshot){
      const profile=await readProfile(page,target)
      if(!profile.ok || !profile.nickname)return {ok:true,target,closed:false,skip:'checkChat'}
      chatCfg.expectedNickname=profile.nickname
    }
    const snapshotIssue=view=>{
      if(!cfg.reviewSnapshot && !cfg.reviewEmpty)return
      if(['loginOrVerification','wrongSite','accountMismatch'].includes(view.code))throw Error(view.code)
      if(cfg.reviewOnly && view.code==='chatIdentityUnknown' && !view.editor?.text && !view.draft &&
        page.openedBy==='agent')return 'chatIdentityUnknown'
      if(cfg.reviewOnly && cfg.reviewSnapshot && view.code==='chatUnavailable' && !view.editor?.text &&
        !view.draft && page.openedBy==='agent')return 'reviewSnapshotChanged'
      if(cfg.reviewEmpty){
        if(view.editor?.text || view.draft || page.openedBy!=='agent')return 'checkChat'
        return view.code==='chatUnavailable'?undefined:'reviewSnapshotChanged'
      }
      if(!view.ok || view.code || view.editor?.text || view.draft || page.openedBy!=='agent' ||
        norm(view.nickname)!==norm(chatCfg.expectedNickname) || !Array.isArray(view.messages))return 'checkChat'
      if(createHash('sha256').update(JSON.stringify(view.messages)).digest('hex')!==cfg.reviewSnapshot)
        return 'reviewSnapshotChanged'
    }
    const before=await page.evaluate(readDouyinChat,{cfg:chatCfg})
    const initial=snapshotIssue(before)
    if(initial)return {ok:true,target,closed:false,skip:initial}
    if(before.draft || before.editor?.text || before.code==='chatIdentityUnknown') return {ok:true,target,closed:false,skip:'checkChat'}
    await pace('profile_close')
    await guardPage(page)
    const closing=await pageFor(space,cfg.label,target)
    if(cfg.retire && (closing.openedBy!=='agent' || !await cleanPage(closing,space)))
      return {ok:true,target,closed:false,skip:'checkChat'}
    const panel=await closing.evaluate(readDouyinChat,{cfg:chatCfg})
    const final=snapshotIssue(panel)
    if(final)return {ok:true,target,closed:false,skip:final}
    if(cfg.reviewOnly && (page.openedBy!=='agent' || (!cfg.reviewSnapshot && panel.ok) ||
        await cleanPage(page,space)!==true))return {ok:true,target,closed:false,skip:'checkChat'}
    if(panel.draft || panel.editor?.text || panel.code==='chatIdentityUnknown') return {ok:true,target,closed:false,skip:'checkChat'}
    await closing.close()
    return { ok: true, target }
  }
  if (op === 'verify_follow') {
    const target = String(cfg.target || '')
    const page = await pageFor(space, cfg.label, target)
    return { ok:true,target,...await independentRelation(page,target) }
  }
  if (op === 'follow') {
    checkLive()
    const target = String(cfg.target || '')
    let mayHaveClicked = false
    try {
      const page = await pageFor(space, cfg.label, target)
      await guardPage(page)
      const before=await readProfile(page,target)
      if(before.code) throw Error(before.code)
      if(before.relation==='followed') throw Error('alreadyFollowed')
      if(before.relation!=='unfollowed' || !before.followPoint) throw Error('followNotSubmitted')
      if(cfg.reuseProbe) await reserveProbe()
      await pace('follow')
      await guardPage(page)
      const p = await readProfile(page, target)
      if (p.code) throw Error(p.code)
      if (p.relation === 'followed') throw Error('alreadyFollowed')
      if (p.relation !== 'unfollowed') throw Error('unknownRelation')
      if (!p.followPoint) throw Error('followButtonMissing')
      const tap = await humanClick(page, p.followPoint, { beforePress: async point => {
        if(cfg.reuseProbe) {
          await reserveProbe(false)
        }
        await guardPage(page,true)
        const now = await readProfile(page, target, { on: 'follow', point })
        if (!now.ok || now.relation !== 'unfollowed' || !now.hit) return false
        checkLive()
        mayHaveClicked = true
        return true
      } })
      if (!tap.ok && !mayHaveClicked) throw Error('followNotSubmitted')
      if (await stableRelation(page, target, true) !== 'followed') throw Error('followNotConfirmed')
      // 首屏按钮可能只反映本地乐观状态。重新加载同一目标并独立取得稳定证据。
      const check=await independentRelation(page,target)
      if(check.after==='unfollowed') throw Error('followReverted')
      if(check.after==='unknown') throw Error('followUnverified')
      return {ok:true,target,...check,relation:check.after}
    } catch (error) {
      if (mayHaveClicked) throw error
      return { ok: false, code: /^[\w]+$/.test(error.message) ? error.message : 'followNotSubmitted', identityDetail:error.identityDetail, beforeSubmit: true }
    }
  }
  if (['open_chat','read_chat','message','dismiss_inbox'].includes(op)) {
    checkLive()
    const target = String(cfg.target || '')
    const text = String(cfg.track || '')
    if (op==='message' && (!text || text.trim() !== text || /[\r\n]/.test(text))) throw Error('messageInvalid')
    let pressed = false
    try {
    // 进入会话前只重读原主页一次。尚未触碰聊天控件，不能计入聊天通道故障。
    let page,profile
    for(let attempt=0;attempt<2;attempt++){
      checkLive()
      try{
        page=await pageFor(space,cfg.label,target,'retry')
        await guardPage(page)
        profile=await readProfile(page,target)
        break
      }catch(error){
        if(!transientPageRead(error))throw error
        if(attempt)return {ok:false,target,code:'profileReadInterrupted',beforeSubmit:true}
      }
    }
    if (profile.code) return { ok: false, code: profile.code==='targetMismatch'?'targetHomeChanged':profile.code,beforeSubmit:true }
    if (profile.relation==='unfollowed' && (op!=='read_chat'||cfg.expectFollowed)) throw Error('followReverted')
    const confirmRelation=async (arg={})=>{
      const now=await readProfile(page,target,arg)
      if(now.relation==='unfollowed') throw Error('followReverted')
      if(!now.ok || now.relation!=='followed' || norm(now.nickname)!==norm(profile.nickname))
        throw Error(now.code==='targetMismatch'?'targetHomeChanged':now.code||'followUnverified')
      return now
    }
    if (profile.relation !== 'followed' && op!=='read_chat') return { ok: false, code: 'messageNotAllowed',beforeSubmit:true }

    const skip = (reason, extra = {}) => ({ ok: true, target, sent: false, skip: reason, ...extra })
    const conflict=cur=>cur.linked?'chatNicknameConflict':'targetMismatch'
    const history=messages=>hasDyHistory(messages,cfg.reviewed)
    const chat = async (point, control) => {
      const cur = await page.evaluate(readDouyinChat, { cfg: { mutual: true,expectedUserId:target,expectedNickname:profile.nickname }, control, point })
      if (cur.code === 'loginOrVerification' || cur.code === 'wrongSite') throw Error(cur.code)
      return cur
    }
    if(op==='dismiss_inbox') {
      const describe=view=>({panel:view.ok?'conversation':view.code,controls:view.controls,obstructed:view.obstructed,canDismiss:!!view.dismiss})
      const view=await chat()
      if(view.code!=='inboxOnly'||!view.dismiss) return skip('notDismissible',describe(view))
      await pace('message_open')
      const fresh=await chat()
      if(fresh.code!=='inboxOnly'||!fresh.dismiss) return skip('panelChangedBeforeClick',describe(fresh))
      const tap=await humanClick(page,fresh.dismiss,{beforePress:async point=>{
        checkLive()
        await guardPage(page)
        await confirmRelation()
        const panel=await chat(point,'dismiss')
        return panel.code==='inboxOnly' && panel.hit
      }})
      if(!tap.ok) return skip('dismissNotConfirmed',{...describe(await chat()),stage:tap.code})
      let now
      for(let i=0;i<12;i++) {
        await sleep(200)
        now=await chat()
        if(now.code==='chatUnavailable') return {ok:true,target,dismissed:true,panel:'closed'}
        if(now.code!=='inboxOnly') break
      }
      return skip('inspectPanel',describe(now))
    }
    let reason = 'chatUnavailable'
    const waitChat = async ms => {
      const end = Date.now() + ms
      let matchedSince = 0
      for (;;) {
        if (stopped()) throw Error('stopped')
        const cur = await feedback(()=>chat(),'chatReady')
        // 抽屉先挂载编辑器，异步替换上一个会话的标题。只等待，不操作未匹配的会话。
        if (cur.ok && (cur.editor || cur.linked && history(cur.messages||[])) && norm(cur.nickname) === norm(profile.nickname)) {
          reason='chatNotStable'
          if (!matchedSince) matchedSince = Date.now()
          if (Date.now() - matchedSince >= 1000) return cur
        } else {
          matchedSince = 0
          if (cur.ok) reason = norm(cur.nickname)!==norm(profile.nickname)?conflict(cur):'editorUnavailable'
          else if (['chatIdentityUnknown','inboxOnly'].includes(cur.code)) reason = cur.code
        }
        if (Date.now() >= end) return null
        await sleep(250,'chatReady')
      }
    }
    let state = null
    if(op==='read_chat') {
      const cur=await chat()
      if(cur.code==='chatUnavailable') return skip('chatNotOpen')
      if(!cur.ok || norm(cur.nickname)!==norm(profile.nickname)) return skip(cur.code||conflict(cur),
        {titleCount:cur.titleCount,profileLinks:cur.profileLinks,linked:cur.linked,
          controls:cur.controls,canDismiss:!!cur.dismiss,obstructed:cur.obstructed})
      return {ok:true,target,identityVerified:true,linked:cur.linked,messages:cur.messages,draft:cur.editor?.text,
        readOnly:!cur.editor,sendVisible:!!cur.editor && !!cur.sendPoint}
    }
    for (let attempt = 0; attempt < 2 && !state; attempt++) {
      // 在抽取入口等待前先判断会话是否已经存在。等待后再核对，避免覆盖延迟到达的抽屉。
      await guardPage(page)
      let existing = await chat()
      if(existing.code==='chatUnavailable') {
        if(cfg.prepared && op==='message') return skip('preparedChatMissing')
        const before=await confirmRelation()
        if(!before.messagePoint) return skip(before.hasMessageEntry?'messageEntryObstructed':'no_entry')
        await pace('message_open')
        await guardPage(page)
        existing=await chat()
      }
      const now=await confirmRelation()
      if (existing.code==='inboxOnly') return skip('inboxOnly',{canDismiss:!!existing.dismiss})
      if (existing.ok || existing.code === 'chatIdentityUnknown') {
        if (!attempt && !cfg.prepared && op==='message') return skip('existingChat')
        state = await waitChat(3000)
        break
      }
      if(existing.code!=='chatUnavailable') return skip(existing.code||'chatIdentityUnknown')
      if (!now.messagePoint) return skip(now.hasMessageEntry ? 'messageEntryObstructed' : 'no_entry')
      const tap = await humanClick(page, now.messagePoint, { beforePress: async point => {
        if (stopped()) return false
        await guardPage(page)
        const checked = await confirmRelation({ on: 'message', point })
        return !!(checked.ok && checked.relation === 'followed' && checked.hit &&
          norm(checked.nickname) === norm(profile.nickname))
      } })
      if (!tap.ok) {
        reason = 'messageEntryClickFailed_' + tap.code
        state = await waitChat(2500)
        if (state || reason==='chatNotStable') break
        continue
      }
      reason = 'chatUnavailable'
      state = await waitChat(attempt === 0 ? 16000 : 10000)
      if (['targetMismatch','chatNicknameConflict','inboxOnly','chatNotStable'].includes(reason)) break
    }
    await confirmRelation()
    if (!state) {
      const panel=await chat()
      if(panel.ok && panel.linked && norm(panel.nickname)===norm(profile.nickname) && !panel.editor)
        return {ok:true,target,readOnly:true,identityVerified:true,history:history(panel.messages||[]),
          ...(op==='open_chat'?{opened:true}:{skip:'chatReadOnly',sent:false})}
      if(panel.ok)reason=norm(panel.nickname)!==norm(profile.nickname)?conflict(panel):panel.editor?'chatNotStable':'editorUnavailable'
      else if(panel.code)reason=panel.code
      if(reason==='chatNotStable')return skip(reason,{reviewOnly:true,detail:'会话刚匹配，稳定时间不足，仅可只读核实'})
      return skip(reason,{panel:panel.ok?'conversation':panel.code,canDismiss:!!panel.dismiss,controls:panel.controls,obstructed:panel.obstructed})
    }
    if (norm(state.nickname) !== norm(profile.nickname)) return skip(conflict(state))
    if(op==='open_chat') return {ok:true,target,opened:true,history:history(state.messages),
      draft:state.editor?.text,readOnly:!state.editor,sendVisible:!!state.editor && !!state.sendPoint}
    if (history(state.messages)) return skip('history')
    if (!state.editor) return skip('chatReadOnly')
    if (!state.sendPoint && state.sendOffscreen) return skip('sendButtonOutsideViewport')
    const resume=cfg.resumeDraft && state.editor?.text===text
    if(!resume) {
      if (!state.editor || state.editor.text) return skip(state.editor ? 'draft' : 'editorUnavailable')

      if(!state.editorPoint) return skip('editorUnavailable')
      await pace('message_focus')
      await guardPage(page)
      state = await chat()
      if (!state.ok || !state.editorPoint || state.editor.text || norm(state.nickname) !== norm(profile.nickname) ||
          history(state.messages)) return skip('chatChangedBeforeFocus')
      const focus = await humanClick(page, state.editorPoint, { beforePress: async point => {
        if (stopped()) return false
        await guardPage(page)
        const now = await chat(point, 'editor')
        return !!(now.ok && now.hit && now.editor && !now.editor.text && !history(now.messages) && now.nickname === state.nickname)
      } })
      if (!focus.ok) return skip('editorFocusFailed')
      await sleep(300)
      state = await chat()
      if (!state.ok || !state.editor?.focused || state.editor.text) return skip('editorFocusFailed')

      await pace('message_input')
      await guardPage(page)
      state = await chat()
      if (!state.ok || !state.editor?.focused || state.editor.text || norm(state.nickname) !== norm(profile.nickname) ||
          history(state.messages)) return skip('chatChangedBeforeInput')
      checkLive()
      await confirmRelation()
      await page.keyboard.insertText(text)
      await sleep(450)
      state = await chat()
      if (!state.ok) throw Error(state.code || 'chatUnavailable')
      if (norm(state.nickname) !== norm(profile.nickname)) return skip(conflict(state))
      if (!state.editor?.focused) return skip('focusLost')
      if (state.editor.text !== text) return skip('draftMismatch')
      if (history(state.messages)) return skip('history')
    }
    if (!state.sendPoint) return skip('sendButtonMissing')

    const known = new Set(state.messages.map(m => m.id).filter(Boolean))
    const beforeSend = state
    await pace('message_send')
    await guardPage(page)
    const ready = await chat()
    if (!ready.ok || !ready.sendPoint || ready.editor?.text !== text || !ready.editor.focused ||
        ready.nickname !== beforeSend.nickname || history(ready.messages)) return skip('chatChangedBeforeSend')
    const sent = await humanClick(page, ready.sendPoint, { beforePress: async point => {
      if (stopped()) return false
      await guardPage(page,true)
      await confirmRelation()
      const now = await chat(point, 'send')
      if (!now.ok || !now.hit || !now.editor || now.editor.text !== text || !now.editor.focused ||
          now.nickname !== beforeSend.nickname || history(now.messages)) return false
      checkLive()
      pressed = true
      return true
    } })
    if (!sent.ok) {
      if (pressed) throw Error('submitUnconfirmed')
      return skip('sendNotPressed')
    }
    const refused=m=>['对方仅接收互关用户的私信','对方仅接收其关注用户的私信'].includes(m.rejected)
    let fresh = null
    for (let i = 0; i < 20 && !fresh; i++) {
      await sleep(500,'receiptPoll')
      await alert(page)
      const cur = await feedback(()=>chat(),'receiptPoll')
      if (!cur.ok) continue
      if (norm(cur.nickname) !== norm(profile.nickname)) break
      const added = cur.messages.filter(m => (m.id || m.rejected) && !known.has(m.id) &&
        (!m.system || m.bubble && m.fromMe && refused(m)))
      const matches=added.filter(m=>m.fromMe && norm(m.text)===norm(text))
      if(matches.length>1) break
      const msg = matches[0]
      if (!msg) continue
      if (msg.bubble && refused(msg)) return skip(msg.rejected, { rejected:true,code:'recipientRejected' })
      if (msg.rejected) break
      // 本地占位 ID（如 -1）不是平台回执。
      if (/^[1-9]\d+$/.test(msg.id)) fresh = msg
    }
    if (!fresh) throw Error('submitUnconfirmed')
    return {
      ok: true, target, sent: true, message_id: fresh.id, message_text: text,
      nickname: profile.nickname, at: new Date().toISOString(),
    }
    } catch(error) {
      return {ok:false,code:/^[\w]+$/.test(error.message)?error.message:'chatUnavailable',beforeSubmit:!pressed,
        identityDetail:error.identityDetail,mayHaveSubmitted:pressed}
    }
  }
  throw Error('unknownMutualOp:' + op)
}

// 综合页作品详情读取需要的导出（供测试/后续复用）。
export { readDouyinSearchNotes }
