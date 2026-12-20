// 仅用于 dy_comment。页面函数只读取 DOM，所有输入和点按均在 Ego 侧执行。
import { existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { humanClick, humanMove } from './human.js'

const base = 'https://www.douyin.com'
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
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
  if (location.origin !== 'https://www.douyin.com') return { code: 'wrongSite' }
  if (/短信验证|输入验证码|安全验证|请完成验证|验证后继续|请先登录|登录后继续|请求频繁|访问频繁|操作频繁|禁止评论|已被禁言/.test(document.body.innerText) ||
      all(document, '[data-e2e="login-mask"],[id*="captcha"],iframe[src*="captcha"]').some(visible))
    return { code: 'loginOrVerification' }
  // 作品页的 user-info 是作者。只用导航区识别登录者，/user/self 必须另行核对两个主页。
  const mine = all(document, 'header a[href*="/user/"],nav a[href*="/user/"],a[data-e2e="user-avatar"][href*="/user/"]')
    .filter(a => visible(a) && !a.closest('[data-e2e="comment-item"],.search-result-card,[data-e2e="video-detail"]'))
  const direct = mine.filter(a => uid(a) && uid(a) !== 'self')
  const pictures = mine.filter(a => uid(a) === 'self' && a.closest('header'))
    .flatMap(a => all(a, 'img')).filter(img => visible(img) && img.complete && img.naturalWidth && img.src && new URL(img.src).protocol === 'https:')
    .map(img => new URL(img.src).pathname)
  const avatar = one([...new Set(pictures)])
  if (view === 'boundProfile' || view === 'ownProfile') {
    const id = view === 'boundProfile' ? cfg.accountId : 'self'
    const info = one(all(document, '[data-e2e="user-detail"] [data-e2e="user-info"]').filter(visible))
    const handle = /^抖音号[：:]\s*([\w.-]+)(?=\s|$)/m.exec(text(info))?.[1]
    const tabs = all(document, '[data-e2e="user-detail"] [role="tab"]').filter(visible).map(text)
    if (location.pathname !== '/user/' + id || direct.length || !avatar || !handle ||
        !tabs.includes('观看历史') || !tabs.includes('稍后再看'))
      return { code: 'accountMismatch' }
    return { avatar, handle }
  }
  if (view === 'account' && !direct.length && avatar) return { needsProfile: true }
  const self = direct.length ? uniqueId(direct) :
    avatar && avatar === cfg.checkedAvatar ? cfg.accountId : null
  if (!self || self !== cfg.accountId) return { code: 'accountMismatch' }
  if (view === 'account') return { self_user_id: self }
  if (view === 'searchForm') {
    const input = one(all(document, 'header input[data-e2e="searchbar-input"]').filter(visible))
    const submit = one(all(document, 'header button[data-e2e="searchbar-button"]').filter(visible))
    if (!input || !submit || (control === 'submitSearch' && input.value !== cfg.keyword)) return { code: 'searchChanged' }
    return { focused: document.activeElement === input, point: locate(control === 'submitSearch' ? submit : input) }
  }
  if (view === 'search') {
    const term = /^\/(?:jingxuan\/)?search\/([^/]+)\/?$/.exec(location.pathname)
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
      cards.set(id, { note_id: id, path: '/' + (paths[0]?.[1] || 'note') + '/' + id, title: text(card).slice(0, 200) })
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
  const common = { note_id: id, author_id: author, title: title.slice(0, 500), self_user_id: self }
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
    const thread = el.dataset.parentCommentId || cid(el.parentElement?.closest(item))
    const parent = el.dataset.replyToCommentId || thread
    const is_sub = !!parent || !!el.querySelector('[data-e2e="comment-level-2"]') && !owned(el, '[data-e2e="comment-level-1"]').length
    return {
      comment_id: cid(el), user_id, nickname: text(links.find(a => text(a))), text: text(content),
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
  const result = { ...common, comments: rows, end: empty || !!panel && /暂时没有更多|没有更多评论/.test(text(panel)) }
  if (control === 'scroll') {
    const region = panel || nodes.at(-1)
    const r = region?.getBoundingClientRect()
    const center = r && { x: (Math.max(0, r.left) + Math.min(innerWidth, r.right)) / 2,
      y: (Math.max(0, r.top) + Math.min(innerHeight, r.bottom)) / 2 }
    return { ...result, point: locate(region) || (!point && center && region.contains(document.elementFromPoint(center.x, center.y)) ? center : null) }
  }
  if (control === 'expand') return { ...result, point: el && locate(button(el, 'expand')) }
  if (view !== 'reply') return result

  if (!target || target.user_id !== cfg.expectedUserId || target.text !== cfg.expectedText ||
      target.nickname !== cfg.nickname || target.parent_comment_id !== cfg.expectedParent ||
      target.user_id === author || target.user_id === self || !target.text || !target.user_id ||
      (target.is_sub && !target.parent_comment_id)) return { code: 'targetChanged' }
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

export async function douyinComments(space, cfg) {
  const home = space.page('p1')
  const limits = () => {
    need(Date.now() < cfg.deadline && !existsSync(cfg.stopFile), 'stopped')
    need(cfg.op === 'check' || cfg.identity === cfg.accountId, 'accountMismatch')
  }
  async function read(page, view, control, point) {
    limits()
    const { accountId, expectedNoteId, note_id, expectedAuthor, keyword, comment_id, expectedUserId,
      expectedText, nickname, expectedParent, text } = cfg
    const state = await page.evaluate(readDouyin, {
      cfg: { accountId, expectedNoteId, note_id, expectedAuthor, keyword, comment_id, checkedAvatar: cfg.profileProof?.avatar,
        expectedUserId, expectedText, nickname, expectedParent, text }, view, control, point,
    })
    if (state.code) throw Error(state.code)
    return state
  }
  async function open(page, path) {
    limits()
    await page.goto(base + path, { timeout: 45000, waitUntil: 'load' })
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
  async function verifyProfile(bound) {
    const page = await space.newPage()
    const proof = bound || await readProfile(page, true)
    const self = await readProfile(page, false)
    need(self.digest === proof.digest && self.avatar === proof.avatar, 'accountMismatch')
    await page.close()
    return proof
  }
  let pressed = false
  async function click(page, view, control, before) {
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
    await sleep(500)
  }
  async function wheelTarget(page, target) {
    need(target && (await humanMove(page, target)).ok, 'scrollTargetUnknown')
    // Ego 滚轮使用 mouse.move 记录的页内位置。仅移动 CDP 光标不会更新该位置。
    await page.mouse.move(target.x, target.y)
  }
  async function scroll(page, view) {
    const start = await read(page, view, 'scroll')
    if (start.end) return { ok: true, end: true }
    const target = view === 'search' ? await page.evaluate(() => ({ x: innerWidth / 2, y: innerHeight / 2 })) : start.point
    await wheelTarget(page, target)
    const check = await read(page, view, 'scroll', target)
    if (view !== 'search') need(check.point, 'scrollTargetChanged')
    await page.mouse.wheel(0, 460, { label: view === 'search' ? '浏览下一屏搜索结果' : '阅读下一屏评论' })
    await sleep(1000)
    const after = await read(page, view, 'scroll')
    const keys = s => (s.notes || s.comments).map(r => r.note_id || r.comment_id).join('|')
    return { ok: true, end: keys(start) === keys(after) }
  }
  if (cfg.op === 'check') {
    await open(home, '/')
    await home.waitForFunction(() => !document.querySelector('header a[href*="/user/self"]') ||
      document.querySelector('header a[href*="/user/self"] img')?.naturalWidth, undefined, { timeout: 5000 }).catch(() => {})
    const state = await read(home, 'account')
    if (state.needsProfile) {
      need(/^[\w-]{1,120}$/.test(cfg.accountId) && cfg.accountId !== 'self', 'accountMismatch')
      cfg.profileProof = await verifyProfile()
      // 原窗口也必须与两次主页核对一致。
      await read(home, 'searchForm')
      return { self_user_id: cfg.accountId, ok: true, identity: cfg.accountId,
        profileProof: cfg.profileProof, spaceId: space.spaceId }
    }
    return { ...state, ok: true, identity: state.self_user_id, spaceId: space.spaceId }
  }
  if (cfg.op === 'search') {
    if (cfg.profileProof) {
      await click(home, 'searchForm', 'searchInput')
      need((await read(home, 'searchForm')).focused, 'searchFocusUnknown')
      await home.keyboard.press('ControlOrMeta+a')
      need((await read(home, 'searchForm')).focused, 'searchFocusUnknown')
      await home.keyboard.insertText(cfg.keyword)
      await click(home, 'searchForm', 'submitSearch')
      await home.waitForFunction(term => decodeURIComponent(location.pathname).endsWith('/search/' + term) &&
        (document.querySelector('.search-result-card,[data-modal-id]') || /暂无相关|未找到相关|没有搜索结果/.test(document.body.innerText)),
      cfg.keyword, { timeout: 12000 }).catch(() => {})
    } else await open(home, '/search/' + encodeURIComponent(cfg.keyword))
    const state = await read(home, 'search')
    need(state.notes.length || state.empty, 'searchUnavailable')
    return { ok: true, empty: state.empty }
  }
  if (cfg.op === 'list_notes') return { ok: true, ...await read(home, 'search') }
  if (cfg.op === 'scroll_results') return scroll(home, 'search')
  if (cfg.op === 'open_note') {
    const card = need((await read(home, 'search')).notes.find(c => c.note_id === cfg.note_id), 'cardChanged')
    const page = await space.newPage()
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
      await sleep(1000)
    } else if (!detail.ready) {
      try {
        await click(page, 'detail', 'comments')
        await sleep(1000)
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
  const page = need((await space.pages()).find(p => p.label === cfg.detailLabel &&
    p.label !== home.label && p.openedBy !== 'unknown'), 'detailUnavailable')
  if (cfg.op === 'close_note') {
    await read(page, 'close')
    await page.close()
    await read(home, 'search')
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
  need(cfg.op === 'reply_comment' && cfg.armed && !cfg.dryRun && cfg.selfUserId === cfg.accountId &&
    cfg.expectedAuthor && cfg.text && cfg.template > 0 && cfg.maxReplies > 0 && cfg.perNoteLimit > 0, 'notAuthorized')
  let editing = false
  try {
    if (cfg.profileProof) await verifyProfile(cfg.profileProof)
    const before = await read(page, 'reply', 'reply')
    const known = new Set(before.existing)
    await click(page, 'reply', 'reply')
    editing = true
    if (!(await read(page, 'reply', 'editor')).focused) await click(page, 'reply', 'editor')
    need((await read(page, 'reply', 'editor')).focused, 'focusUnknown')
    await page.keyboard.insertText(cfg.text)
    await sleep(450)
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
      await sleep(1400)
    }
    throw Error('submitUnconfirmed')
  } catch (error) {
    if (pressed) throw Error('submitUnconfirmed')
    const code = /^[\w]+$/.test(error.message) ? error.message : 'siteChanged'
    return { ok: false, beforeSubmit: true, code, skipTarget: !editing && ['targetChanged', 'alreadyAnswered'].includes(code) }
  }
}
