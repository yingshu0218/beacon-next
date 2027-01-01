// 抖音采集、留言、私信及互关共用核验。页面函数只读取 DOM，所有输入和点按均在 Ego 侧执行。
import { authorizedReply } from './dy-reply.js'
import { checkPageRoom, pageFailure } from './comment-pages.js'
import { existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { humanClick, humanMove } from './human.js'
import { searchDouyinKeyword } from './dy-search.js'

const base = 'https://www.douyin.com'
import { beforeWrite, trackPage, checkTransportFailure } from './platform-evidence.js'
import { sleep, interval, setPhase } from './step-clock.js'
const need = (value, code) => {
  if (!value) throw Error(code)
  return value
}

// 由 page.evaluate 序列化，不能引用外部闭包。按稳定标识重新定位，绝不沿用旧坐标。
export function readDouyin({ cfg, view, control, point }) {
  const all = (root, css) => [...root.querySelectorAll(css)]
  const visible = el => {
    if (!el) return false
    const r = el.getBoundingClientRect(), s = getComputedStyle(el)
    return r.width > 0 && r.height > 0 && s.visibility === 'visible' && s.opacity !== '0' &&
      r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight
  }
  const one = els => els.length === 1 ? els[0] : null
  const text = el => el?.innerText?.trim() || ''
  const uid = a => a?.origin === location.origin && /^\/user\/([\w-]{1,120})\/?$/.exec(a.pathname)?.[1]
  const uniqueId = links => one([...new Set(links.map(uid).filter(Boolean))])
  function locate(el) {
    if (!visible(el) || el.matches(':disabled,[aria-disabled="true"]')) return null
    const r = el.getBoundingClientRect()
    const p = point || { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 }
    return el.contains(document.elementFromPoint(p.x, p.y)) ? p : null
  }
  if (view==='temporary' && location.href==='about:blank') return {ok:true}
  if (location.origin !== 'https://www.douyin.com') return { code: 'wrongSite' }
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
  // 作品页的 user-info 是作者。只用导航区识别登录者，/user/self 必须另行核对两个主页。
  if (cfg.reviewIdentity && (view==='close' || view==='temporary')) {
    const editors=all(document,'[data-e2e="comment-input"][contenteditable=true],.public-DraftEditor-content[contenteditable=true],[data-e2e="comment-input-container"] textarea,[data-e2e="im-dialog"] [contenteditable=true],[data-e2e="im-dialog"] textarea').filter(visible)
    if (editors.some(el=>(el.value || text(el)).replace(/[\u200b-\u200d\ufeff]/g,'').trim()))
      return {code:'existingDraft'}
    if(view==='temporary') return {ok:true}
  }
  if (view==='risk') return {ok:true}
  const mine = cfg.reuseIdentity ? [] : all(document, 'header a[href*="/user/"],nav a[href*="/user/"],a[data-e2e="user-avatar"][href*="/user/"]')
    .filter(a => visible(a) && !a.closest('[data-e2e="comment-item"],.search-result-card,[data-e2e="video-detail"],[data-e2e="listDlgTest-container"]'))
  const direct = mine.filter(a => uid(a) && uid(a) !== 'self')
  const pictures = mine.filter(a => uid(a) === 'self' && a.closest('header'))
    .flatMap(a => all(a, 'img')).filter(img => visible(img) && img.complete && img.naturalWidth && img.src && new URL(img.src).protocol === 'https:')
    .map(img => new URL(img.src).pathname)
  const avatar = one([...new Set(pictures)])
  const incomplete = cfg.mutual || cfg.reviewIdentity ? 'identityUncertain' : 'accountMismatch'
  const evidence = {ids:new Set(direct.map(uid)).size,avatars:new Set(pictures).size}
  if (view === 'boundProfile' || view === 'ownProfile') {
    const id = view === 'boundProfile' ? cfg.accountId : 'self'
    const info = one(all(document, '[data-e2e="user-detail"] [data-e2e="user-info"]').filter(visible))
    const handle = /^抖音号[：:]\s*([\w.-]+)(?=\s|$)/m.exec(text(info))?.[1]
    const tabs = all(document, '[data-e2e="user-detail"] [role="tab"]').filter(visible).map(text)
    if (location.pathname !== '/user/' + id || direct.length || !avatar || !handle ||
        !tabs.includes('观看历史') || !tabs.includes('稍后再看'))
      return { code: incomplete, evidence }
    return { avatar, handle }
  }
  if (view === 'account' && !direct.length && avatar) return { needsProfile: true }
  // 未渲染、头像未加载与已读到不同账号分别处理。只有完全没有身份信息时允许短暂等待读取。
  if (view === 'identity' && !direct.length && !pictures.length) return { code: 'identityNotReady' }
  const self = cfg.reuseIdentity ? cfg.accountId : direct.length ? uniqueId(direct) :
    avatar && avatar === cfg.checkedAvatar ? cfg.accountId : null
  if (!self) return cfg.mutual || cfg.reviewIdentity ? {code:incomplete,evidence} : {code:incomplete}
  if (self !== cfg.accountId) return cfg.mutual || cfg.reviewIdentity ? {code:'accountMismatch',evidence} : {code:'accountMismatch'}
  if (view === 'account' || view === 'identity') return { self_user_id: self }
  if (view === 'notices') {
    const panels=all(document,'header [data-e2e="listDlgTest-container"]').filter(visible)
    if (panels.length>1) return {code:'noticeAmbiguous'}
    const panel=panels[0]
    if(!panel) {
      const entry=one(all(document,'header [data-e2e="something-button"]').filter(el=>visible(el)&&/^通知(?:\s*\d+\+?)?$/.test(text(el))))
      return {stage:'entry',point:locate(entry)}
    }
    if(!text(panel.firstElementChild).includes('互动消息')) return {code:'noticeChanged'}
    const filter=one(all(panel,'[data-e2e="cur-filter"]').filter(visible))
    const choice=one(all(panel,'.zO7imT_G').filter(el=>visible(el)&&text(el)==='评论'))
    if(choice) return {stage:'choice',point:locate(choice)}
    if(text(filter)!=='评论') return {stage:'filter',point:locate(filter)}
    const list=panel.lastElementChild
    const items=all(list,':scope > .v4ybwR9T')
    if(!items.length) {
      const empty=/^(暂无评论|暂无消息|暂无互动消息|还没有评论|暂无评论消息|暂无评论和回复)$/.test(text(list))
      return {stage:'list',...(empty && {empty:true,rows:[]})}
    }
    const rows=items.slice(0,100).flatMap((el,index)=>{
      if(!visible(el)||!locate(el))return []
      const name=text(one(all(el,'[data-e2e="user-name-card"]').filter(visible)))
      const preview=text(one(all(el,'.EowGh8HD pre').filter(visible)))
      const meta=all(el,'.Q9Ls5TTX span').filter(visible).map(text)
      return [{index,name:name.slice(0,100),preview:preview.slice(0,500),meta:meta.join(' · ').slice(0,100)}]
    })
    if(!rows.length||rows.some(row=>!row.name||!row.preview||!row.meta||!/评论|回复/.test(row.meta)))return {stage:'list'}
    return {stage:'list',empty:false,rows,total:Math.min(items.length,100),point:locate(items[rows[0].index]),height:list.clientHeight}
  }
  if (view === 'inbox') {
    const dialogs=all(document,'[data-e2e="im-dialog"]').filter(visible)
    if(dialogs.length>1) return {code:'inboxAmbiguous'}
    if(dialogs.length) {
      const dialog=dialogs[0]
      if(all(dialog,'[data-e2e="chat-header"],[data-e2e="im-chat-header"],[class*="ChatHeader" i],[contenteditable="true"],textarea,[data-message-server-id]').some(visible))
        return {code:'conversationOpened'}
      const candidates=all(dialog,'[data-e2e="conversation-item"]')
      const items=candidates.filter(el=>visible(el) &&
        !el.parentElement.closest('[data-e2e="conversation-item"]') && locate(el))
      if(!items.length) {
        const empty=!candidates.length && /^(暂无私信|暂无消息|暂无会话|还没有消息)$/.test(text(dialog).split('\n').at(-1)?.trim())
        return {opened:true,...(empty && {empty:true,rows:[]})}
      }
      const rows=items.slice(0,100).map(el=>{
        const field=selector=>text(one(all(el,selector).filter(visible)))
        const lines=text(el).split('\n').map(line=>line.trim()).filter(Boolean)
        const marker=one(all(el,'[data-e2e="unread-count"],[data-e2e="unread-badge"],[aria-label*="未读"],.ConversationItemUnReadCountim-saas-unreadCountBadge').filter(visible))
        const count=el.getAttribute('data-unread-count')||text(marker)
        const unread=count==='0'||el.getAttribute('data-unread')==='false'?false:
          marker || el.getAttribute('data-unread')==='true' || /^[1-9]\d*\+?$/.test(count)?true:null
        const time=field('time,[data-e2e="conversation-time"],.ConversationItemTagNextToTitletimeStr')||lines.find(line=>/^(?:今天|昨天|前天|星期[一二三四五六日]|\d{1,2}:\d{2}|\d{1,2}月\d{1,2}日)$/.test(line))||''
        const content=lines.filter(line=>line!==time && !(marker && line===count))
        const name=field('[data-e2e="nickname"],[data-e2e="conversation-name"],.conversationConversationItemtitle')||content[0]||''
        const preview=field('[data-e2e="conversation-preview"],[data-e2e="last-message"],.ConversationItemHinttextBox')||content.slice(1).join(' ')
        return {name:name.slice(0,100),time:time.slice(0,40),preview:preview.slice(0,180),unread,
          ...(unread && /^[1-9]\d{0,4}\+?$/.test(count) && {badge:count})}
      })
      return {opened:true,empty:false,rows}
    }
    const entries=all(document,'header button,header [role="button"],nav button,nav [role="button"],[data-e2e="im-icon"],[data-e2e="im-entry"]')
      .filter(el=>visible(el) && /^(私信|消息)(?:\s*\d+\+?)?$/.test(el.getAttribute('aria-label')||el.title||text(el)))
    const entry=one(entries.filter(el=>!entries.some(other=>other!==el && other.contains(el))))
    return {point:locate(entry)}
  }
  if (view === 'searchForm') {
    const input = one(all(document, 'header input[data-e2e="searchbar-input"]').filter(visible))
    const submit = one(all(document, 'header button[data-e2e="searchbar-button"]').filter(visible))
    if (!input || !submit || (control === 'submitSearch' && input.value !== cfg.keyword)) return { code: 'searchChanged' }
    return { focused: document.activeElement === input, point: locate(control === 'submitSearch' ? submit : input) }
  }
  if (view === 'search') {
    const term = /^(?:\/user\/[^/]+)?\/(?:jingxuan\/)?search\/([^/]+)\/?$/.exec(location.pathname)
    if (!term || decodeURIComponent(term[1]) !== cfg.keyword || new URL(location.href).searchParams.has('modal_id'))
      return { code: 'searchChanged' }
    const cards = new Map()
    for (const el of all(document, '.search-result-card,[data-modal-id],a[href*="/video/"],a[href*="/note/"]')) {
      if (!visible(el)) continue
      const card = el.closest('.search-result-card,[data-modal-id]') || el
      const links = card.matches('a') ? [card] : all(card, 'a[href]')
      const paths = links.filter(a => a.origin === location.origin).map(a => /^\/(video|note)\/(\d{1,22})\/?$/.exec(a.pathname)).filter(Boolean)
      const waterfall = card.matches('.search-result-card') && /^waterfall_item_(\d{1,22})$/.exec(card.parentElement?.id)?.[1]
      const id = one([...new Set([card.getAttribute('data-modal-id'), waterfall, ...paths.map(m => m[2])].filter(Boolean))])
      if (!id || !/^\d{1,22}$/.test(id)) continue
      const title = text(card).slice(0, 200)
      // 生成回答和相关搜索也有瀑布流编号，不能单凭该编号把导航卡当作品。
      if (waterfall && !paths.length && !card.getAttribute('data-modal-id') &&
          /^(?:生成回答|相关搜索)(?:\s|$)/.test(title)) continue
      cards.set(id, { note_id: id, path: '/' + (paths[0]?.[1] || 'note') + '/' + id, title })
    }
    const notes = [...cards.values()].slice(0, 50)
    return { notes, empty: !notes.length && /暂无相关|未找到相关|没有搜索结果/.test(document.body.innerText),
      end: /没有更多结果|暂时没有更多了/.test(document.body.innerText) }
  }

  const id = cfg.expectedNoteId || cfg.note_id
  const pathId = /^\/(?:video|note)\/(\d{1,22})\/?$/.exec(location.pathname)?.[1]
  const modalId = new URL(location.href).searchParams.get('modal_id')
  const works = all(document, '[data-e2e="feed-active-video"],[data-e2e="aweme-detail"],[data-e2e="video-detail"]').filter(visible)
  const active = works.map(el => el.dataset.awemeId || el.dataset.videoId || el.dataset.modalId).filter(Boolean)
  if (!id || pathId !== id || (modalId && modalId !== id) || active.some(v => v !== id)) return { code: 'wrongWork' }
  const authorLinks = all(document, '[data-e2e="video-author"] a[href],a[data-e2e="video-author"],[data-e2e="author-info"] a[href],a[data-e2e="video-author-name"],[data-e2e="detail-video-info"] a[href*="/user/"],[data-e2e="feed-active-video"] a[href*="/user/"],[data-e2e="video-detail"] [data-e2e="related-video"] > [data-e2e="user-info"] a[href*="/user/"],[data-e2e="note-detail"] [data-e2e="user-info"] a[href*="/user/"],[data-e2e="note-container"] [data-e2e="user-info"] a[href*="/user/"],main [data-e2e="user-info"] a[href*="/user/"]')
    .filter(a => !a.closest('[data-e2e="comment-item"]') && (visible(a) || a.getBoundingClientRect().width && cfg.expectedAuthor))
  const detectedAuthor = uniqueId(authorLinks)
  if (cfg.expectedAuthor) {
    // 打开作品时已核实唯一作者；后续滚动/评论懒加载可能短暂重绘作者区，沿用已核实作者继续读评论。
    if (detectedAuthor && detectedAuthor !== cfg.expectedAuthor) return { code: 'authorUnknown' }
  } else if (!detectedAuthor) return { code: 'authorUnknown' }
  const author = cfg.expectedAuthor || detectedAuthor
  const title = text(document.querySelector('[data-e2e="video-desc"],[data-e2e="detail-video-desc"]')) || document.title
  const common = { note_id: id, path: location.pathname, author_id: author, title: title.slice(0, 500), self_user_id: self }
  if (view === 'close' && cfg.reviewIdentity) return common
  const item = '[data-e2e="comment-item"],.comment-item'
  const lists = all(document, '[data-e2e="comment-list"],[data-e2e="comment-container"],.comment-list')
  const panels = lists.filter(visible)
  const panel = one(panels.filter(el => !panels.some(other => el !== other && el.contains(other))))
  if (panels.length && !panel) return { code: 'ambiguousComments' }
  const root = panel || document
  if (panel && [panel.dataset.awemeId, panel.dataset.videoId, panel.dataset.modalId].some(v => v && v !== id))
    return { code: 'wrongWork' }
  const nodes = all(root, item).filter(visible)
  const empty = !!panel && /暂无评论|还没有评论|暂无更多评论/.test(text(panel))
  if (view === 'detail') {
    const below = one(lists.filter(el => el.getBoundingClientRect().top >= innerHeight && el.getBoundingClientRect().width))
    const r = below?.getBoundingClientRect()
    return {
      ...common, ready: !!nodes.length || empty,
      point: locate(one(all(document, '[data-e2e="feed-comment-icon"],[data-e2e="detail-comment-icon"]').filter(visible))),
      below: r && { x: r.left + r.width / 2, y: innerHeight - 44 },
    }
  }
  if (view === 'close') return common
  if (!nodes.length && !empty) return { code: 'commentUnavailable' }
  const cid = el => {
    if (!el) return
    const tooltip = all(el, '[data-e2e="video-comment-more"] [id^="tooltip_"]').filter(e => e.closest(item) === el)
    const ids = [el.dataset.commentId, el.dataset.cid, /^comment-([\w-]+)$/.exec(el.id)?.[1],
      ...tooltip.map(e => /^tooltip_(\d{18,20})$/.exec(e.id)?.[1])].filter(Boolean)
    return one([...new Set(ids)])
  }
  const owned = (el, css) => all(el, css).filter(e => e.closest(item) === el && visible(e))
  function button(el, role) {
    const matches = owned(el, 'button,[role="button"],span,div,[data-e2e="comment-reply"]')
      .filter(e => role === 'reply' ? text(e) === '回复' : /^(展开|查看)(更多|\s*\d+\s*条)回复/.test(text(e)))
    return one(matches.filter(e => !matches.some(child => child !== e && e.contains(child))))
  }
  let bodies = 0
  const rows = nodes.map(el => {
    const links = owned(el, 'a[href*="/user/"]').filter(a => !a.closest('[data-e2e="reply-to"]'))
    const user_id = uniqueId(links)
    // video-comment-more 是“…”菜单，其 ID 对应评论，正文是用户名行相邻的内容行。
    const body = owned(el, '[data-e2e="comment-content"],[data-e2e="comment-level-1"],[data-e2e="comment-level-2"],.comment-item-info-wrap:has([data-e2e="video-comment-more"] [id^="tooltip_"]) + div:has(> span)')
    const content = one(body.filter(e => !body.some(child => child !== e && e.contains(child))))
    if (content) bodies++
    const authorLink=links.find(a=>text(a)) || links.find(a=>a.querySelector('img[alt]') && !a.querySelector('img:not([alt])'))
    let nickname=text(authorLink)
    if(authorLink?.querySelector('img[alt]')) {
      const copy=authorLink.cloneNode(true)
      for(const img of copy.querySelectorAll('img[alt]')) img.replaceWith(img.alt)
      nickname=copy.textContent.trim()||nickname
    }
    const thread = el.dataset.parentCommentId || cid(el.parentElement?.closest(item))
    const parent = el.dataset.replyToCommentId || thread
    const is_sub = !!parent || !!el.querySelector('[data-e2e="comment-level-2"]') && !owned(el, '[data-e2e="comment-level-1"]').length
    return {
      comment_id: cid(el), user_id, nickname, text: text(content),
      date: text(owned(el,'[data-e2e="comment-time"], time')[0]).slice(0,100) || undefined,
      is_author: user_id === author, is_sub, parent_comment_id: parent || null,
      can_expand: !is_sub && !!button(el, 'expand'), replyable: !!button(el, 'reply') && (!is_sub || !!parent),
      unconfirmed: /发送中|发布中|审核中|仅自己可见|发送失败|发布失败|重新发送/.test(text(el)),
    }
  })
  if (rows.length && (!bodies || !rows.some(r => r.comment_id && r.user_id))) return { code: 'commentIdUnavailable' }
  const ids = rows.map(r => r.comment_id).filter(Boolean)
  if (ids.length !== new Set(ids).size) return { code: 'ambiguousComment' }
  for (const row of rows) row.has_our_reply = rows.some(r => r.user_id === self && r.parent_comment_id === row.comment_id)
  const i = rows.findIndex(r => r.comment_id === cfg.comment_id)
  const target = rows[i], el = nodes[i]
  const result = { ...common, comments: rows }
  if(cfg.reviewIdentity) {
    result.commentHint = text(panel).match(/暂时没有更多评论|暂时没有更多|没有更多评论|暂无更多评论|暂无评论|还没有评论/)?.[0] || null
  } else result.end = empty || !!panel && /暂时没有更多|没有更多评论/.test(text(panel))
  if (control === 'scroll') {
    const region = panel || nodes.at(-1)
    if(cfg.reviewIdentity) {
      let el=nodes.at(-1) || region
      while(el && el!==document.body && !(/auto|scroll/.test(getComputedStyle(el).overflowY) && el.clientHeight)) el=el.parentElement
      if(!el || el===document.body) el=document.scrollingElement
      result.position=el ? {top:el.scrollTop,height:el.scrollHeight,viewport:el.clientHeight} : null
    }
    const r = region?.getBoundingClientRect()
    const center = r && { x: (Math.max(0, r.left) + Math.min(innerWidth, r.right)) / 2,
      y: (Math.max(0, r.top) + Math.min(innerHeight, r.bottom)) / 2 }
    return { ...result, point: locate(region) || (!point && center && region.contains(document.elementFromPoint(center.x, center.y)) ? center : null) }
  }
  if (control === 'expand') return { ...result, point: el && locate(button(el, 'expand')) }
  if (view !== 'reply' && view !== 'dm') return result

  if (!target || target.user_id !== cfg.expectedUserId || target.text !== cfg.expectedText ||
      target.nickname !== cfg.nickname || target.parent_comment_id !== cfg.expectedParent ||
      target.user_id === author || target.user_id === self || !target.text || !target.user_id ||
      (target.is_sub && !target.parent_comment_id)) return { code: 'targetChanged' }
  if (view === 'dm') {
    // 已公开回复不代表已经私信。私信仍核实本人、目标及既有会话。
    const avatar = owned(el, 'a[href*="/user/"]').find(a => uid(a) === cfg.expectedUserId && a.querySelector('img'))
    if (!avatar) return { code: 'profileLinkMissing' }
    return { ...result, point: locate(avatar) }
  }
  if (control === 'receipt') return result
  if (rows.some(row => row.user_id === target.user_id && row.has_our_reply)) return { code: 'alreadyAnswered' }
  result.existing = all(root, item).map(cid).filter(Boolean)
  const editors = all(document, '.public-DraftEditor-content[contenteditable="true"],[data-e2e="comment-input"][contenteditable="true"]').filter(visible)
  if (control === 'reply') {
    if (editors.some(e => text(e))) return { code: 'existingDraft' }
    return { ...result, point: locate(button(el, 'reply')) }
  }
  const editor = one(editors)
  const box = editor?.closest('[data-e2e="comment-input-container"],.comment-input-inner-container,[data-reply-to-comment-id]')
  if (!box) return { code: 'editorUnknown' }
  const bound = box.dataset.replyToCommentId || editor.dataset.replyToCommentId || cid(box.closest(item))
  const referenced = text(box.querySelector('[data-e2e="reply-to"],[data-e2e="comment-reply-target"],.public-DraftEditorPlaceholder-inner'))
  const label = referenced.replace(/^回复\s*@?/, '').replace(/[：:]\s*$/, '').trim()
  const exactLabel = /^回复/.test(referenced) && label === cfg.nickname
  if (bound !== cfg.comment_id || (box.dataset.replyToUserId && box.dataset.replyToUserId !== target.user_id) ||
      (referenced && !exactLabel))
    return { code: 'replyTargetUnknown' }
  const focused = editor === document.activeElement || editor.contains(document.activeElement)
  if (control === 'send' && (!focused || text(editor) !== cfg.text)) return { code: 'inputMismatch' }
  if (control !== 'send' && text(editor)) return { code: 'existingDraft' }
  const send = one(all(box, '[data-e2e="comment-send"],.commentInput-right-ct .wchsYBpK,span.wchsYBpK').filter(visible))
  return { ...result, focused, point: locate(control === 'send' ? send : editor) }
}

// 从评论头像打开的个人主页：只认 URL 中的稳定用户 ID 和唯一的「私信」按钮。
export function readDouyinProfile({ cfg, point }) {
  const all = (root, css) => [...root.querySelectorAll(css)]
  const visible = el => {
    if (!el) return false
    const r = el.getBoundingClientRect(), s = getComputedStyle(el)
    return r.width > 0 && r.height > 0 && s.visibility === 'visible' && s.opacity !== '0' &&
      r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight
  }
  const one = els => els.length === 1 ? els[0] : null
  const text = el => el?.innerText?.trim() || ''
  if (location.origin !== 'https://www.douyin.com') return { code: 'wrongSite' }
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
  if (path !== '/user/' + cfg.expectedUserId) return { code: 'targetMismatch' }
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
  if (cfg.profileOnly) return {ok:true,nickname}
  const detail = all(document, '[data-e2e="user-detail"]').filter(visible)[0] || document
  const buttons = all(detail, 'button,[role="button"]').filter(e => visible(e) && text(e) === '私信')
  const button = one(buttons)
  if (!button) return { code: buttons.length > 1 ? 'ambiguousEntry' : 'no_entry' }
  const r = button.getBoundingClientRect()
  const left = Math.max(0, r.left), right = Math.min(innerWidth, document.documentElement.clientWidth, r.right)
  const top = Math.max(0, r.top), bottom = Math.min(innerHeight, document.documentElement.clientHeight, r.bottom)
  if (right - left < 6 || bottom - top < 6) return { code: 'messageEntryObstructed' }
  const center = { x: (left + right) / 2, y: (top + bottom) / 2 }
  const hit = point ? button.contains(document.elementFromPoint(point.x, point.y)) : true
  return { ok: true, nickname, point: center, ...(point && { hit }) }
}

// 右侧私信面板：收件人昵称、可见消息、唯一编辑器与发送按钮。message server id 是私信回执。
export function readDouyinChat({ cfg, control, point }) {
  const all = (root, css) => [...root.querySelectorAll(css)]
  const visible = el => {
    if (!el) return false
    const r = el.getBoundingClientRect(), s = getComputedStyle(el)
    return r.width > 0 && r.height > 0 && s.visibility === 'visible' && s.opacity !== '0' &&
      r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight
  }
  const one = els => els.length === 1 ? els[0] : null
  const text = el => el?.innerText?.trim() || ''
  const clean = v => String(v || '').replace(/[\u200b\u200c\u200d\ufeff]/g, '').trim()
  if (location.origin !== 'https://www.douyin.com') return { code: 'wrongSite' }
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
  const dialogs=all(document,'[data-e2e="im-dialog"]').filter(visible)
  const dialog=one(dialogs)
  if (!dialog) return { code: dialogs.length?'chatIdentityUnknown':'chatUnavailable' }
  const headers = all(dialog, '[class*="ChatHeader" i], [data-e2e="chat-header"], [data-e2e="im-chat-header"]').filter(visible)
  const titles = all(dialog, '.StackLayoutStackChatHeadertitle,[class*="ChatHeader" i] [class*="title" i],[data-e2e="chat-header-title"],[data-e2e="im-chat-header"] [data-e2e="nickname"]').filter(visible)
  // 主页可能只弹出全局消息列表。列表中其他人的昵称、消息都不是目标身份凭据。
  if (!titles.length && !headers.length && !dialog.querySelector('[contenteditable="true"],textarea,[data-message-server-id]') &&
      all(dialog,'[data-e2e="conversation-item"]').some(visible)) {
    const controls=all(dialog,'svg.StackLayoutStackTitleBarcloseImPage').filter(visible)
    const close=one(controls)
    const r=close?.getBoundingClientRect()
    const center=r?{x:r.left+r.width/2,y:r.top+r.height/2}:null
    const hit=p=>!!(close && p && close.contains(document.elementFromPoint(p.x,p.y)))
    return {code:'inboxOnly',dismiss:hit(center)?center:null,hit:control==='dismiss' && hit(point),
      controls:controls.length,obstructed:!!center && !hit(center)}
  }
  const names = [...new Set(titles.map(el => {
    if (!el.querySelector('img[alt]')) return clean(text(el))
    const copy=el.cloneNode(true)
    for (const img of copy.querySelectorAll('img[alt]')) img.replaceWith(img.alt)
    return clean(copy.textContent)
  }).filter(Boolean))]
  const ids=[...new Set(headers.flatMap(h=>all(h,'a[href*="/user/"]').filter(visible)).map(a=>{
    const url=new URL(a.href)
    return url.origin===location.origin && url.pathname.match(/^\/user\/([\w-]+)\/?$/)?.[1]
  }).filter(Boolean))]
  const linked=ids.length===1 && ids[0]===cfg.expectedUserId
  const nickname=one(names) || (!names.length && linked && cfg.expectedNickname)
  if (!nickname || (cfg.expectedUserId && ids.length && !linked))
    return {code:'chatIdentityUnknown',titleCount:names.length,profileLinks:ids.length,linked:!!linked}
  const rows=all(dialog,'[data-message-server-id]').filter(visible)
  const includeFailures=cfg.mutual || cfg.commentReceipt
  // 拒收气泡可能没有服务端编号。仅接受本方消息内的可见失败控件，
  // 不从会话全文、对方气泡或引用中推断失败。
  const retrySelector='.ContentSideSendStatusretry,[class*="SendStatusretry"],[class*="SendStatus"][class*="fail" i],[class*="SendStatus"] [aria-label="重试"]'
  if(includeFailures) for(const retry of all(dialog,retrySelector).filter(visible)) {
    if(rows.some(row=>row.contains(retry))) continue
    let row=retry.closest('[data-message-id],.im-ui-message-item,[class*="isFromMe"]')
    // 本地失败行有时把重试按钮与正文放在同一个容器的两个子节点，且没有服务端 ID。
    for(let n=retry.parentElement,i=0;(!row || !row.querySelector('.MessageItemTextbubbleTextContent')) &&
        n && n!==dialog && i<5;n=n.parentElement,i++) {
      const bodies=all(n,'.MessageItemTextbubbleTextContent')
      if(bodies.length>1 || n.querySelector('[data-message-server-id]')) break
      if(bodies.length===1 && n.querySelector('.messageMessageBoxisFromMe')?.contains(bodies[0])) {row=n;break}
    }
    if(row && dialog.contains(row) && visible(row) && !rows.includes(row)) rows.push(row)
  }
  const messages = rows.map(el => {
    const c = typeof el.className === 'string' ? el.className : ''
    // 消息容器还包含“刚刚/几分钟前”的时间标签；正文只在内部消息项里，回执比对必须先去掉时间。
    const content = el.querySelector('[data-e2e="msg-item-content"],.messageMessageBoxmessageBody')
    const body = one(all(el, '.MessageItemTextbubbleTextContent'))
    const rejected=all(el,retrySelector).some(r=>visible(r) &&
      !r.closest('.MessageItemTextbubbleTextContent,[class*="quote" i]'))
    const setting=/^对方(?:设置了仅(?:和(?:他|她|其|TA)互关|(?:他|她|其|TA)关注)的人可发消息|仅(?:接收|接受)互关(?:用户|好友|人)的?私信)(?:[，,。]由于你不在范围内[，,]暂无法给对方发送消息)?[。！!]?$/i
    const exclude='.MessageItemTextbubbleTextContent,[class*="quote" i],[class*="forward" i]'
    const nearby=[el]
    if(rejected && body) {
      for(let n=el,i=0;n && n!==dialog && i<4;i++,n=n.parentElement) {
        if(n!==el && all(n,'.MessageItemTextbubbleTextContent').length!==1) break
        if(n.nextElementSibling) nearby.push(n.nextElementSibling)
      }
    }
    const refusal=rejected && body && nearby.filter(n=>dialog.contains(n) && visible(n) &&
      (n===el || !n.querySelector(exclude)))
      .flatMap(n=>[n,...all(n,'.SystemNormalSystemcontainer,[class*="SystemMessage"],[class*="SendStatus"],[role="status"]')])
      .find(n=>visible(n) && !n.closest(exclude) && !n.querySelector(exclude) &&
        (cfg.mutual || text(n).includes('互关')) && setting.test(clean(text(n)).replace(/\s/g,'')))
    const explicitSender=includeFailures && (el.hasAttribute?.('data-sender-id') || !!el.querySelector('[data-sender-id]'))
    const avatar=includeFailures && !!el.querySelector('a[href*="/user/"],[class*="Avatar"]')
    return {
      id: el.getAttribute('data-message-server-id'),
      system: /isFullRowCenterMessage/.test(c) || !!el.querySelector('.SystemNormalSystemcontainer'),
      ...(includeFailures && {sender:!!(explicitSender || avatar),bubble:!!body}),
      ...(cfg.mutual && avatar && !explicitSender && body && visible(body) &&
        clean(text(body))==='我们已互相关注，可以开始聊天了' &&
        !el.querySelector('[class*="quote" i],[class*="forward" i],video,audio,[class*="sticker" i]') &&
        !body.querySelector('img,a') && {avatarOnly:true}),
      fromMe: !!el.querySelector('.messageMessageBoxisFromMe') || /isFromMe/.test(c),
      text: clean((body || content || el).innerText),
      ...(rejected && {rejected:refusal ? cfg.mutual && !text(refusal).includes('互关')
        ? '对方仅接收其关注用户的私信':'对方仅接收互关用户的私信' : '平台提示发送失败'}),
    }
  }).filter(m => m.id || (includeFailures && m.fromMe && m.rejected && m.bubble))
  const editor = one(all(dialog, '.messageEditorinputArea[contenteditable="true"]').filter(visible))
  const sendButtons = all(dialog, 'svg.e2e-send-msg-btn')
  const send = one(sendButtons.filter(visible))
  const sendRect = one(sendButtons)?.getBoundingClientRect()
  const center = el => {
    const r = el.getBoundingClientRect()
    return { x: (Math.max(0, r.left) + Math.min(innerWidth, document.documentElement.clientWidth, r.right)) / 2,
      y: (Math.max(0, r.top) + Math.min(innerHeight, document.documentElement.clientHeight, r.bottom)) / 2 }
  }
  const hit = !point || !control ? null : control === 'editor' ? !!editor && editor.contains(document.elementFromPoint(point.x, point.y))
    : control === 'send' ? !!send && send.contains(document.elementFromPoint(point.x, point.y)) : null
  return {
    ok: true,
    nickname,
    linked:!!linked,
    messages,
    editor: editor ? {
      text: clean(editor.innerText),
      focused: document.activeElement === editor || editor.contains(document.activeElement),
      placeholder: editor.getAttribute('data-placeholder') || '',
    } : null,
    editorPoint: editor ? center(editor) : null,
    sendPoint: send ? center(send) : null,
    sendOffscreen: !!sendRect && sendRect.width > 0 && (sendRect.left >= innerWidth || sendRect.top >= innerHeight),
    ...(point && control && { hit }),
  }
}

export async function prepareChatWindow(home,space,checkLive) {
    // 详情页最小宽度为 1024。仅在本轮账号通过核验后调整普通窗口，新建主页才能显示完整的发送按钮。
    if (home.spaceId === space.spaceId && home.openedBy !== 'unknown' && home.cdp) {
      const view = await home.evaluate(() => ({ width: innerWidth, available: screen.availWidth, left: screen.availLeft || 0 }))
      if (view.width < 1024 && view.available >= 1100) {
        const current = await home.cdp('Browser.getWindowForTarget', { targetId: home.targetId }).catch(() => null)
        const b = current?.bounds, width = Math.min(1270, view.available)
        if (b?.windowState === 'normal' && b.width < width && b.left >= view.left) {
          checkLive()
          await home.cdp('Browser.setWindowBounds', { windowId: current.windowId,
            bounds: { width, left: Math.min(b.left, view.left + view.available - width) } }).catch(() => {})
        }
      }
    }
}

export async function douyinComments(space, cfg) {
  const home = cfg.checkPage || space.page('p1')
  const limits = () => {
    need(Date.now() < cfg.deadline && !existsSync(cfg.stopFile), 'stopped')
    need(cfg.op === 'check' || cfg.identity === cfg.accountId, cfg.reviewIdentity && !cfg.identity?'identityUncertain':'accountMismatch')
  }
  async function read(page, view, control, point) {
    limits()
    const { accountId, expectedNoteId, note_id, expectedAuthor, keyword, comment_id, expectedUserId,
      expectedText, nickname, expectedParent, text } = cfg
    const state = await Promise.resolve(page.evaluate(readDouyin, {
      cfg: { accountId, reuseIdentity:cfg.reviewIdentity && cfg.op!=='check' && view!=='identity' && !(cfg.op==='reply_comment' && control==='send' && point) && cfg.identity===accountId,
        mutual:cfg.mutualPreview, reviewIdentity:cfg.reviewIdentity, expectedNoteId, note_id, expectedAuthor, keyword, comment_id, checkedAvatar: cfg.profileProof?.avatar,
        expectedUserId, expectedText, nickname, expectedParent, text }, view, control, point,
    })).catch(error=>{
      if(!cfg.reviewIdentity || view!=='identity' || /stopped|accountMismatch|spaceUnavailable|wrongSite|loginOrVerification|takeover|blocked/i.test(error.message)) throw error
      if(cfg.op==='check' && checkTransportFailure(error)) throw Error('technicalTimeout')
      throw Object.assign(Error('identityUncertain'),{identityDetail:'导航身份未能读取'})
    })
    if (state.code) {
      if(cfg.reviewIdentity && cfg.op==='check' && state.code==='identityNotReady')throw Error('primaryNavigationPending')
      if(cfg.reviewIdentity && state.code==='identityNotReady')
        throw Object.assign(Error('identityUncertain'),{identityDetail:view+' · 导航未就绪'})
      if((cfg.mutualPreview || cfg.reviewIdentity) && state.evidence) throw Object.assign(Error(state.code),
        {identityDetail:view+' · 导航账号数 '+state.evidence.ids+' · 头像数 '+state.evidence.avatars})
      throw Error(state.code)
    }
    return state
  }
  async function open(page, path) {
    limits()
    // 巡检只依赖导航和账号资料。首页视频资源可能一直未触发 load。
    await page.goto(base + path, { timeout: 45000, waitUntil: cfg.inbox?'domcontentloaded':'load' })
    await page.waitForFunction(() => !!document.querySelector('header a[href*="/user/"]:not([href*="/user/self"]),header a[href*="/user/self"] img,nav a[href*="/user/"]:not([href*="/user/self"]),a[data-e2e="user-avatar"],[data-e2e="login-mask"]'),
      undefined, { timeout: 10000 }).catch(() => {})
  }
  async function readProfile(page, bound) {
    await open(page, '/user/' + (bound ? cfg.accountId : 'self'))
    await page.waitForFunction(() => document.querySelector('[data-e2e="user-info"]')?.innerText.includes('抖音号') &&
      document.querySelector('[data-e2e="user-detail"]')?.innerText.includes('稍后再看') && document.querySelector('header a[href*="/user/self"] img')?.naturalWidth,
    undefined, { timeout: 8000 }).catch(() => {})
    const { handle, avatar } = await read(page, bound ? 'boundProfile' : 'ownProfile')
    return { avatar, digest: createHash('sha256').update(handle).digest('hex') }
  }
  async function releaseTemporary(page) {
    if(!page || page.label==='p1' || page.spaceId!==space.spaceId || page.openedBy==='unknown') return
    await read(page,'temporary')
    await page.close()
  }
  async function withPage(stage,run,temporary=false) {
    let page,retain=false
    try {
      if(cfg.reviewIdentity) await checkPageRoom(space)
      page=await space.newPage()
      if(cfg.reviewIdentity) need(page.spaceId===space.spaceId && page.openedBy!=='unknown','spaceUnavailable')
      const result=await run(page)
      retain=!temporary
      return result
    } catch(error) {
      if(!cfg.reviewIdentity) throw error
      retain=/stopped|expired|accountMismatch|spaceUnavailable|wrongSite|loginOrVerification|takeover|blocked/.test(error.message)
      const fault=await pageFailure(space,stage,error)
      throw Object.assign(Error(fault.code),fault)
    } finally {
      if(!retain && cfg.reviewIdentity) await releaseTemporary(page).catch(()=>{})
    }
  }
  async function profileProof(page,bound) {
    const proof = bound || await readProfile(page, true)
    const self = await readProfile(page, false)
    if(cfg.reviewIdentity && self.digest!==proof.digest)
      throw Object.assign(Error('accountMismatch'),{identityDetail:'本人主页 · 已核实的抖音号与绑定不符'})
    need(self.digest === proof.digest, 'accountMismatch')
    if(cfg.reviewIdentity && self.avatar!==proof.avatar)
      throw Object.assign(Error('identityUncertain'),{identityDetail:'本人主页 · 抖音号一致，头像路径变化'})
    need(self.avatar === proof.avatar, cfg.mutualPreview ? 'identityUncertain':'accountMismatch')
    if(!cfg.reviewIdentity) await page.close()
    return proof
  }
  const verifyProfile=bound=>withPage('identityOpen',page=>profileProof(page,bound),true)
  let pressed = false
  async function click(page, view, control, before) {
    trackPage(page)
    setPhase('comment.'+control)
    if(control==='send') {
      const issue=await beforeWrite(page)
      if(issue) throw Error(issue)
    }
    const target = need((await read(page, view, control)).point, 'controlUnavailable')
    const result = await humanClick(page, target, {
      beforePress: async point => {
        const state = await read(page, view, control, point)
        need(state.point, 'controlChanged')
        if (before) before(state)
        limits()
        if (control === 'send') pressed = true
        return true
      },
    })
    need(result.ok, 'clickFailed')
    await interval(control==='comments'?1000:500)
  }
  async function wheelTarget(page, target) {
    need(target && (await humanMove(page, target)).ok, 'scrollTargetUnknown')
    // Ego 滚轮使用 mouse.move 记录的页内位置。仅移动 CDP 光标不会更新该位置。
    await page.mouse.move(target.x, target.y)
  }
  async function scroll(page, view) {
    const start = await read(page, view, 'scroll')
    const reportScroll = cfg.reviewIdentity && view==='comments'
    if (!reportScroll && start.end) return { ok: true, end: true }
    const target = view === 'search' ? await page.evaluate(() => ({ x: innerWidth / 2, y: innerHeight / 2 })) : start.point
    await wheelTarget(page, target)
    const check = await read(page, view, 'scroll', target)
    if (view !== 'search') need(check.point, 'scrollTargetChanged')
    const up = reportScroll && cfg.direction === 'up'
    const wheelDelta = up ? -460 : 460
    await page.mouse.wheel(0, wheelDelta, { label: view === 'search' ? '浏览下一屏搜索结果' : up ? '回看上一屏评论' : '阅读下一屏评论' })
    await interval(1000,'comment.scroll')
    const after = await read(page, view, 'scroll')
    if(reportScroll) {
      const facts=s=>({position:s.position,visible:s.comments.map(c=>c.comment_id),hint:s.commentHint})
      return {ok:true,wheelDelta,before:facts(check),after:facts(after)}
    }
    const keys = s => (s.notes || s.comments).map(r => r.note_id || r.comment_id).join('|')
    return { ok: true, end: keys(start) === keys(after) }
  }
  if (cfg.op === 'check') {
    if(cfg.reviewIdentity && cfg.recheck && cfg.identity===cfg.accountId) {
      const page=(await space.pages()).find(p=>p.label===(cfg.reviewLabel||'p1'))
      if(cfg.reviewLabel) need(page,'identityUncertain')
      if(page) {
        need(page.spaceId===space.spaceId && page.openedBy!=='unknown','spaceUnavailable')
        try {
          const state=await read(page,'identity')
          return {ok:true,...state,reusedPage:page.label,identity:state.self_user_id,spaceId:space.spaceId}
        } catch(error) {
          if(cfg.reviewLabel || error.message!=='identityUncertain') throw error
        }
      }
      return withPage('identityOpen',p=>douyinComments(space,{...cfg,recheck:false,checkPage:p,
        commentMessage:false,profileProof:undefined}),true)
    }
    // 恢复绑定只证明空间归属。原页仍须核实账号，头像路径不足时另开临时页比对主页。
    let navigate=true
    if(cfg.reconnected && !cfg.checkPage) {
      const primary=(await space.pages()).filter(p=>p.label==='p1')
      need(primary.length===1 && primary[0].spaceId===space.spaceId && primary[0].openedBy!=='unknown','spaceUnavailable')
      const url=await home.url()
      navigate=url==='about:blank'
      if(!navigate) need(new URL(url).origin===base,'wrongSite')
    }
    if(navigate) await open(home, '/')
    if(cfg.inbox) await home.waitForFunction(() => !!document.querySelector('header a[href*="/user/self"] img')?.naturalWidth ||
      !!document.querySelector('header a[href*="/user/"]:not([href*="/user/self"]),nav a[href*="/user/"]:not([href*="/user/self"]),[data-e2e="login-mask"]'),
      undefined,{timeout:15000}).catch(()=>{})
    if(!cfg.inbox)await home.waitForFunction(() => !document.querySelector('header a[href*="/user/self"]') ||
      document.querySelector('header a[href*="/user/self"] img')?.naturalWidth, undefined, { timeout: 5000 }).catch(() => {})
    // 空导航栏没有提供可核实的身份，等待渲染。已出现的身份仍走原有严格比对。
    if (cfg.op === 'check') {
      const end = Date.now() + 6000
      let loading=false
      while (Date.now() < end) {
        limits()
        const ready = await home.evaluate(readDouyin, { cfg: { accountId: cfg.accountId }, view: 'identity' })
        loading=ready.code==='identityNotReady'
        if (!loading) break
        await sleep(250)
      }
      if(loading && cfg.reviewIdentity)throw Error('primaryNavigationPending')
    }
    const state = await read(home, 'account')
    if (state.needsProfile) {
      need(/^[\w-]{1,120}$/.test(cfg.accountId) && cfg.accountId !== 'self', 'accountMismatch')
      cfg.profileProof = await verifyProfile()
      // 原窗口也必须与两次主页核对一致。
      await read(home, 'searchForm')
      if(cfg.commentMessage) await prepareChatWindow(home,space,limits)
      return { self_user_id: cfg.accountId, ok: true, identity: cfg.accountId,
        profileProof: cfg.profileProof, spaceId: space.spaceId }
    }
    if(cfg.commentMessage) await prepareChatWindow(home,space,limits)
    return { ...state, ok: true, identity: state.self_user_id, spaceId: space.spaceId }
  }
  if (cfg.op === 'search') {
    await searchDouyinKeyword(home, cfg.keyword, { tab: 'general' })
    const state = await read(home, 'search')
    need(state.notes.length || state.empty, 'searchUnavailable')
    return { ok: true, empty: state.empty, ...(cfg.reviewIdentity && {notes:state.notes}) }
  }
  if (cfg.op === 'list_notes') return { ok: true, ...await read(home, 'search') }
  if (cfg.op === 'scroll_results') return scroll(home, 'search')
  if (cfg.op === 'open_note' && !(cfg.reviewIdentity && cfg.reuseNote)) {
    const card = need((await read(home, 'search')).notes.find(c => c.note_id === cfg.note_id), 'cardChanged')
    return withPage('noteOpen',page=>openNote(page,card))
  }
  async function openNote(page,card) {
    await open(page, card.path)
    await page.waitForFunction(() => !!document.querySelector('[data-e2e="comment-list"],[data-e2e="comment-item"],[data-e2e="feed-comment-icon"],[data-e2e="detail-comment-icon"],.comment-item'),
      undefined, { timeout: 9000 }).catch(() => {})
    // 作品详情是分块渲染的：评论骨架有时先于右上角作者卡出现，直接读会把加载中误判成 authorUnknown。
    // 只对这一种可恢复的页面加载状态短暂重读；其它错误仍然立即抛出。
    let detail = null
    for (let attempt = 0; attempt < 10 && !detail; attempt++) {
      try { detail = await read(page, 'detail') } catch (error) {
        if (attempt === 9 || !(error instanceof Error) || error.message !== 'authorUnknown') throw error
        await sleep(500)
      }
    }
    need(detail, 'authorUnknown')
    // 向下滚到评论时作者卡会离开视区。提前固定已确认的作者，后续回读才不会被当成作者不明。
    cfg.expectedAuthor = detail.author_id
    if (!detail.ready && !detail.point && detail.below) {
      await wheelTarget(page, detail.below)
      need((await read(page, 'detail')).author_id === detail.author_id, 'authorUnknown')
      await page.mouse.wheel(0, 520, { label: '向下阅读作品评论' })
      await interval(1000,'comment.scroll')
    } else if (!detail.ready) {
      try {
        await click(page, 'detail', 'comments')
      } catch (error) {
        // 评论可能在这瞬间由懒加载自动出现，原评论按钮随 ready=true 消失；若评论区已就绪则不算失败。
        let settled = await read(page, 'detail')
        for (let wait = 0; wait < 6 && !settled.ready; wait++) {
          await sleep(500)
          settled = await read(page, 'detail')
        }
        if (!settled.ready) throw error
      }
    }
    const state = await read(page, 'detail')
    need(state.ready && state.author_id === detail.author_id, 'commentUnavailable')
    return { ...state, ok: true, detailLabel: page.label }
  }
  const existing=cfg.reviewIdentity && cfg.op==='inspect_comment_user' && cfg.homeLabel && ['review','release','dismiss'].includes(cfg.view)
  const page = existing?null:need((await space.pages()).find(p => p.label === cfg.detailLabel &&
    p.label !== home.label && p.openedBy !== 'unknown'), 'detailUnavailable')
  if(cfg.reviewIdentity && page) need(page.spaceId===space.spaceId,'spaceUnavailable')
  if(cfg.reviewIdentity && cfg.op==='open_note') return {...await read(page,'close'),ok:true,detailLabel:page.label}
  if (cfg.op === 'close_note') {
    await read(page, 'close')
    await page.close()
    if(!cfg.reviewIdentity) await read(home, 'search')
    return { ok: true }
  }
  if (cfg.op === 'read_comments') return { ok: true, ...await read(page, 'comments') }
  if (cfg.op === 'scroll_comments') return scroll(page, 'comments')
  if (cfg.op === 'expand_replies') {
    const state = await read(page, 'comments', 'expand')
    if (!state.point) return { ok: true, expanded: false }
    await click(page, 'comments', 'expand')
    const after = await read(page, 'comments')
    return { ok: true, expanded: after.comments.some(r => r.parent_comment_id === cfg.comment_id) }
  }
  if (cfg.op === 'dm_comment_user' || cfg.op==='inspect_comment_user') {
    const op=cfg.op, inspect=op==='inspect_comment_user'
    const text = String(cfg.text ?? '')
    const targetUser = String(cfg.expectedUserId ?? '')
    const commentId = String(cfg.comment_id ?? '')
    need(cfg.selfUserId===cfg.accountId && targetUser && targetUser!==cfg.accountId && commentId && cfg.expectedAuthor &&
      (inspect || (cfg.armed===true && !cfg.dryRun && text && text.trim()===text && text.length<=300 && !/[\r\n]/.test(text))), 'notAuthorized')
    const skip = (reason, extra = {}) => ({ op, ok: true, sent: false, skip: reason, code: reason, beforeSubmit: true, ...extra })
    const norm = s => String(s || '').replace(/[\u200b\u200c\u200d\ufeff]/g, '').replace(/\s+/g, ' ').trim()
    const stopped = () => Date.now() >= cfg.deadline || existsSync(cfg.stopFile)
    const checkLive = () => { limits(); if (stopped()) throw Error(Date.now() >= cfg.deadline ? 'expired' : 'stopped') }
    const beforeSkip = new Set(['targetChanged', 'commentUnavailable', 'authorUnknown', 'wrongWork',
      'ambiguousComments', 'commentIdUnavailable', 'ambiguousComment', 'profileLinkMissing', 'alreadyAnswered'])
    let home = null, pressed = false, stage='commentRead', created=false, sessionReady=false
    try {
      checkLive()
      let before
      try { if(!existing) before = await read(page, 'dm', 'avatar') } catch (error) {
        const code = error instanceof Error ? error.message : ''
        if (beforeSkip.has(code)) return skip(code)
        throw error
      }
      stage='profileOpen'
      if (cfg.homeLabel) {
        home=(await space.pages()).find(p=>p.label===cfg.homeLabel && p.label!=='p1' && p.label!==cfg.detailLabel)
        need(home,'pageMissing')
        need(home.spaceId===space.spaceId && home.openedBy!=='unknown','spaceUnavailable')
      } else {
      if(inspect && ['review','release','dismiss'].includes(cfg.view)) return skip('noSession')
      need(before?.point, 'avatarNotVisible')

      if(cfg.reviewIdentity) await checkPageRoom(space)
      const popup = page.waitForEvent('popup', { timeout: 12000 }).catch(() => null)
      const avatarTap = await humanClick(page, before.point, { beforePress: async point => {
        if (stopped()) return false
        try { return !!(await read(page, 'dm', 'avatar', point)).point } catch(error) {
          if(cfg.reviewIdentity && !beforeSkip.has(error.message)) throw error
          return false
        }
      } })
      home = await popup
      created=!!home
      if (!avatarTap.ok) {
        checkLive()
        return skip('profileOpenFailed', { detail: avatarTap.code })
      }
      if (!home) throw Error('profileOpenFailed')
      if (home.spaceId !== space.spaceId || home.openedBy==='unknown') {
        throw Error('spaceUnavailable')
      }

      }
      stage='profileRead'
      let profile = null, profileIssue='profileUnavailable'
      for (let i = 0; i < 40 && !profile; i++) {
        if (i) await sleep(250)
        const p = await home.evaluate(readDouyinProfile, { cfg: { expectedUserId: targetUser, profileOnly:!!existing } })
        if (p.code === 'loginOrVerification' || p.code === 'wrongSite') throw Error(p.code)
        if (p.ok) profile = p
        else profileIssue=p.code||'profileUnavailable'
      }
      if (!profile) throw Error(profileIssue)
      if (norm(profile.nickname) !== norm(cfg.nickname)) throw Error('profileNicknameMismatch')

      stage='chatRead'
      const chatCfg={commentReceipt:true,expectedUserId:targetUser,expectedNickname:profile.nickname}
      const inspectChat=async(control,point)=>{
        checkLive()
        const state=await home.evaluate(readDouyinChat,{cfg:chatCfg,control,point})
        if(state.code==='loginOrVerification'||state.code==='wrongSite') throw Error(state.code)
        return state
      }
      if(inspect && cfg.view==='dismiss') {
        // 只允许在原主页收起列表。出现真实会话、草稿或面板变化时不点。
        const panel=await inspectChat()
        if(panel.code!=='inboxOnly'||!panel.dismiss) return skip('notDismissible')
        const tap=await humanClick(home,panel.dismiss,{beforePress:async point=>{
          const fresh=await inspectChat('dismiss',point)
          checkLive()
          return fresh.code==='inboxOnly' && fresh.hit
        }})
        if(!tap.ok) return skip('dismissNotConfirmed')
        for(let i=0;i<12;i++) {
          await sleep(200)
          const now=await inspectChat()
          if(now.code==='chatUnavailable') return {ok:true,dismissed:true,target:targetUser,label:home.label}
          if(now.code!=='inboxOnly') break
        }
        return skip('panelChanged')
      }
      if(inspect && cfg.view==='release') {
        const drawer=await home.evaluate(readDouyinChat,{cfg:chatCfg})
        if(drawer.code==='loginOrVerification'||drawer.code==='wrongSite') throw Error(drawer.code)
        if(drawer.code!=='chatUnavailable' && (!drawer.ok||norm(drawer.editor?.text)||norm(drawer.nickname)!==norm(profile.nickname))) return skip('reviewRequired')
        await home.close()
        return {ok:true,target:targetUser,closed:true}
      }
      let headerMismatch = false
      async function waitChat(ms) {
        const end = Date.now() + ms
        let matchedSince=0,readOnly=null
        for (;;) {
          checkLive()
          const cur = await home.evaluate(readDouyinChat, { cfg:chatCfg })
          // 会话加载时标题可能仍显示上一位，等收件人稳定后才能进入输入阶段。
          if (cur.ok && cur.editor && norm(cur.nickname)===norm(profile.nickname)) {
            if(!matchedSince) matchedSince=Date.now()
            if(Date.now()-matchedSince>=1000) return cur
          } else {
            matchedSince=0
            readOnly=cur.ok && !cur.editor && norm(cur.nickname)===norm(profile.nickname)?cur:null
            if(cur.ok && !readOnly) headerMismatch=true
          }
          if (cur.code === 'loginOrVerification' || cur.code === 'wrongSite') throw Error(cur.code)
          if (Date.now() >= end) return readOnly
          await sleep(250)
        }
      }
      async function openChat() {
        for (let attempt = 0; attempt < 2; attempt++) {
          checkLive()
          const drawer=await home.evaluate(readDouyinChat,{cfg:chatCfg})
          if(drawer.code==='loginOrVerification'||drawer.code==='wrongSite') throw Error(drawer.code)
          if(drawer.code==='inboxOnly') throw Error('inboxOnly')
          if(drawer.ok || drawer.code==='chatIdentityUnknown') {
            const ready=await waitChat(5000)
            if(ready) return ready
            break
          }
          const p = await home.evaluate(readDouyinProfile, { cfg: { expectedUserId: targetUser } })
          if (!p.ok || norm(p.nickname)!==norm(profile.nickname)) throw Error(p.code || 'targetMismatch')
          const tap = await humanClick(home, p.point, { beforePress: async point => {
            if (stopped()) return false
            const now = await home.evaluate(readDouyinProfile, { cfg: { expectedUserId: targetUser }, point })
            return !!(now.ok && now.hit)
          } })
          if (!tap.ok) {
            const state = await waitChat(2000)
            if (state) return state
            continue
          }
          const state = await waitChat(attempt === 0 ? 10000 : 7000)
          if (state) return state
        }
        throw Error(headerMismatch ? 'targetMismatch' : 'chatUnavailable')
      }

      sessionReady=true
      let chat
      try { chat = inspect && cfg.view==='review'?await waitChat(3000):await openChat() } catch (error) {
        if (['targetMismatch','chatUnavailable','inboxOnly'].includes(error.message)) return skip(error.message,{label:home.label})
        if (error instanceof Error && error.message === 'targetMismatch') return skip('targetMismatch')
        throw error
      }
      if(!chat) return skip(headerMismatch?'targetMismatch':'chatUnavailable',{label:home.label})
      if(norm(chat.nickname)!==norm(profile.nickname)) return skip('targetMismatch',{label:home.label})
      if (inspect) return {ok:true,opened:true,matched:true,target:targetUser,label:home.label,
        readOnly:!chat.editor,editorVisible:!!chat.editor,history:chat.messages.some(m=>!m.system||m.fromMe||m.sender||m.rejected),
        messages:chat.messages,draft:chat.editor?.text,sendVisible:!!chat.sendPoint}
      if(!chat.editor) return skip('chatReadOnly')
      if (chat.messages.some(m => !m.system || m.fromMe || m.sender || m.rejected)) return skip('history')
      if (!chat.sendPoint && chat.sendOffscreen) return skip('sendButtonOutsideViewport')
      if (chat.editor.placeholder !== '发送消息') throw Error('editorUnknown')
      if (chat.editor.text) return skip('draft')

      const focus = await humanClick(home, chat.editorPoint, { beforePress: async point => {
        if (stopped()) return false
        const now = await home.evaluate(readDouyinChat, { cfg:chatCfg, control: 'editor', point })
        return !!(now.ok && now.hit && now.editor && !now.editor.text && now.nickname === chat.nickname)
      } })
      if (!focus.ok) return skip('editorFocusFailed')
      await sleep(300 + Math.floor(Math.random() * 250))
      let state = await home.evaluate(readDouyinChat, { cfg:chatCfg })
      if (!state.ok || !state.editor?.focused || state.editor.text) return skip('editorFocusFailed')

      stage='draft'
      await home.keyboard.insertText(text)
      await sleep(450)
      state = await home.evaluate(readDouyinChat, { cfg:chatCfg })
      if (!state.ok) throw Error(state.code || 'pageAccessFailed')
      if (norm(state.nickname) !== norm(chat.nickname)) throw Error('targetMismatch')
      if (!state.editor?.focused) throw Error('focusLost')
      if (state.editor.text !== text) throw Error('draftMismatch')
      if (state.messages.some(m => !m.system || m.fromMe || m.sender || m.rejected)) return skip('history')
      need(state.sendPoint, 'sendButtonMissing')
      const known = new Set(state.messages.map(m => m.id).filter(Boolean))
      const beforeSend = state

      stage='send'
      const issue=await beforeWrite(home)
      if(issue) throw Error(issue)
      const sendTap = await humanClick(home, state.sendPoint, { beforePress: async point => {
        if (stopped()) return false
        if(cfg.reviewIdentity) {
          await read(home,'identity')
          checkLive()
        }
        const now = await home.evaluate(readDouyinChat, { cfg:chatCfg, control: 'send', point })
        if (!now.ok || !now.hit || !now.editor || now.editor.text !== text || !now.editor.focused ||
            now.nickname !== beforeSend.nickname || now.messages.some(m => !m.system || m.fromMe || m.sender || m.rejected)) return false
        pressed = true
        return true
      } })
      if (!sendTap.ok) {
        if (pressed) throw Error('submitUnconfirmed')
        return skip('sendNotPressed')
      }

      let fresh = null
      for (let i = 0; i < 30 && !fresh; i++) {
        await sleep(500)
        const cur = await home.evaluate(readDouyinChat, { cfg:chatCfg })
        if (cur.code==='loginOrVerification' || cur.code==='wrongSite') throw Error(cur.code)
        if (!cur.ok) continue
        if(norm(cur.nickname)!==norm(profile.nickname)) break
        // 同时收到对方消息不影响本方回执。失败图标本身不能证明拒收。
        const matches=cur.messages.filter(m=>(m.id||m.rejected) && !known.has(m.id) && m.fromMe &&
          norm(m.text)===norm(text) && (!m.system || m.bubble && m.rejected==='对方仅接收互关用户的私信'))
        if(matches.length>1) break
        const msg=matches[0]
        if(!msg) continue
        if(msg.rejected==='对方仅接收互关用户的私信') return {ok:true,code:'recipientRejected',rejected:true,
          note_id:before.note_id,target:{comment_id:commentId,user_id:targetUser},message_text:text}
        if(msg.rejected) break
        if(/^[1-9]\d*$/.test(msg.id)) fresh=msg
      }
      if (!fresh) throw Error('submitUnconfirmed')

      await sleep(900)
      const stable=await inspectChat()
      const same=stable.messages?.filter(m=>m.fromMe && !m.system && !known.has(m.id) && norm(m.text)===norm(text))
      if(!stable.ok || norm(stable.nickname)!==norm(profile.nickname) || same?.length!==1 ||
         same[0].id!==fresh.id || same[0].rejected) throw Error(stable.code||'submitUnconfirmed')
      return {
        op, ok: true, code: 'ok', sent: true, message_id: fresh.id, message_text: text,
        posted_at: new Date().toISOString(), note_id: before.note_id, note_title: before.title || '',
        target: { comment_id: commentId, user_id: targetUser },
      }
    } catch(error) {
      if(/loginOrVerification|wrongSite|stopped|expired|accountMismatch|spaceUnavailable/.test(error.message)) created=false
      return {ok:false,...await pageFailure(space,stage,error),beforeSubmit:!pressed,mayHaveSubmitted:pressed,
        ...(sessionReady && {homeLabel:home.label})}
    } finally {
      if(created && !sessionReady) await releaseTemporary(home).catch(()=>{})
    }
  }
  need(authorizedReply(cfg),'notAuthorized')
  let editing = false
  try {
    if (cfg.profileProof && !cfg.reviewIdentity) await verifyProfile(cfg.profileProof)
    const before = await read(page, 'reply', 'reply')
    const known = new Set(before.existing)
    await click(page, 'reply', 'reply')
    editing = true
    if (!(await read(page, 'reply', 'editor')).focused) await click(page, 'reply', 'editor')
    need((await read(page, 'reply', 'editor')).focused, 'focusUnknown')
    await page.keyboard.insertText(cfg.text)
    await interval(450,'comment.input')
    await click(page, 'reply', 'send', state => {
      for (const id of state.existing) known.add(id)
    })
    // 点击后只读。必须看到同一目标下唯一新增且来自本人、正文逐字一致的记录。
    for (let n = 0; n < 6; n++) {
      const after = await read(page, 'reply', 'receipt')
      const replies = after.comments.filter(r => r.parent_comment_id === cfg.comment_id &&
        r.user_id === cfg.accountId && r.text === cfg.text && r.comment_id && !known.has(r.comment_id))
      if (replies.length > 1) break
      if (replies.length === 1 && !replies[0].unconfirmed) return {
        ok: true, posted: true, note_id: after.note_id, note_title: after.title, self_user_id: after.self_user_id,
        target: { comment_id: cfg.comment_id, user_id: cfg.expectedUserId }, reply_to: replies[0].parent_comment_id,
        our_comment_id: replies[0].comment_id, reply_text: replies[0].text, posted_at: new Date().toISOString(),
      }
      if(n<5) await sleep(1400,'receiptPoll')
    }
    throw Error('submitUnconfirmed')
  } catch (error) {
    // 已按下按钮后不能把风险信号覆盖成普通超时。原操作仍未决，不能把异常当未提交。
    const code = /^[\w]+$/.test(error.message) ? error.message : 'siteChanged'
    if(pressed) return {ok:false,code:/^(loginOrVerification|wrongSite|accountMismatch|identityUncertain|spaceUnavailable|stopped|expired|takeover|platformVerification|rateLimit|restrictedSelf|restrictedUnknown)$/.test(code)?code:'submitUnconfirmed',
      mayHaveSubmitted:true,uncertain:true}
    return { ok: false, beforeSubmit: true, code, preserveDraft:editing, skipTarget: !editing && ['targetChanged', 'alreadyAnswered'].includes(code) }
  }
}
