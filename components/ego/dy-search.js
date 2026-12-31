// 抖音公共搜索动作：输入关键词、切换结果标签、读取用户卡片和作品卡片。
// 页面读取函数可直接传给 page.evaluate；它们不能引用外部闭包。
import { humanClick } from './human.js'

const BASE = 'https://www.douyin.com'
import { sleep, setPhase } from './step-clock.js'

export function readDouyinSearchPage(keyword) {
  if (location.origin !== 'https://www.douyin.com') return { code: 'wrongSite' }
  const visible = el => {
    if (!el) return false
    const r = el.getBoundingClientRect(), s = getComputedStyle(el)
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' &&
      r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight
  }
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
  const match = /^(?:\/user\/[^/]+)?\/(?:jingxuan\/)?search\/([^/]+)\/?$/.exec(location.pathname)
  let found = ''
  if (match) {
    try { found = decodeURIComponent(match[1]) } catch { found = '' }
  }
  const type = new URL(location.href).searchParams.get('type') || ''
  const tab = type === 'user' ? 'user' : type === 'video' ? 'video' : 'general'
  const cards = [...document.querySelectorAll('.search-result-card')].filter(visible).length
  return {
    ok: true,
    isSearch: !!match,
    keyword: found,
    keywordMatch: !!found && found === keyword,
    tab,
    cards,
    empty: !cards && /暂无相关|未找到相关|没有搜索结果|暂无搜索结果/.test(body),
    end: /没有更多结果|暂时没有更多了|已经到底了/.test(body),
  }
}

export function readDouyinSearchUsers() {
  if (location.origin !== 'https://www.douyin.com') return { code: 'wrongSite' }
  const visible = el => {
    if (!el) return false
    const r = el.getBoundingClientRect(), s = getComputedStyle(el)
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' &&
      r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight
  }
  const text = el => (el?.innerText || '').replace(/\s+/g, ' ').trim()
  const seen = new Set()
  const rows = []
  for (const a of document.querySelectorAll('a[href*="/user/"]')) {
    const r = a.getBoundingClientRect()
    if (!visible(a) || r.width <= 100 || r.height <= 80) continue
    let url
    try { url = new URL(a.href, location.origin) } catch { continue }
    if (url.origin !== location.origin) continue
    const id = /^\/user\/([A-Za-z0-9_-]{6,200})\/?$/.exec(url.pathname)?.[1]
    if (!id || id === 'self' || seen.has(id)) continue
    const cardText = text(a)
    const button = [...a.querySelectorAll('button')].find(visible)
    const label = text(button)
    let relation = 'unknown'
    if (/(^|[^相])(已关注|互相关注|相互关注|朋友)/.test(label)) relation = 'followed'
    else if (/(^|[^已互])关注$|^回关$/.test(label)) relation = 'unfollowed'
    else if (/私密账号/.test(cardText)) relation = 'private'
    const avatar = a.querySelector('[data-e2e="live-avatar"]')
    const target = avatar && visible(avatar) ? avatar : a.querySelector('p')
    const tr = (target || a).getBoundingClientRect()
    const point = { x: Math.round(tr.left + tr.width / 2), y: Math.round(tr.top + tr.height / 2) }
    seen.add(id)
    rows.push({
      id,
      nickname: text(a.querySelector('p')).slice(0, 80),
      relation,
      cardText: cardText.slice(0, 500),
      point,
    })
  }
  const body = document.body?.innerText || ''
  return {
    ok: true,
    candidates: rows,
    empty: !rows.length && /暂无相关|未找到相关|没有搜索结果|暂无搜索结果/.test(body),
    end: /没有更多结果|暂时没有更多了|已经到底了/.test(body),
  }
}

export function readDouyinSearchNotes() {
  if (location.origin !== 'https://www.douyin.com') return { code: 'wrongSite' }
  const visible = el => {
    if (!el) return false
    const r = el.getBoundingClientRect(), s = getComputedStyle(el)
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' &&
      r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight
  }
  const text = el => (el?.innerText || '').replace(/\s+/g, ' ').trim()
  const cards = new Map()
  for (const el of document.querySelectorAll('.search-result-card,[data-modal-id],a[href*="/video/"],a[href*="/note/"]')) {
    if (!visible(el)) continue
    const card = el.closest('.search-result-card,[data-modal-id]') || el
    const links = card.matches('a') ? [card] : [...card.querySelectorAll('a[href]')]
    const paths = links.filter(a => a.origin === location.origin)
      .map(a => /^\/(video|note)\/(\d{1,22})\/?$/.exec(a.pathname)).filter(Boolean)
    const waterfall = card.matches('.search-result-card') && /^waterfall_item_(\d{1,22})$/.exec(card.parentElement?.id)?.[1]
    const ids = [...new Set([card.getAttribute('data-modal-id'), waterfall, ...paths.map(m => m[2])].filter(Boolean))]
    if (ids.length !== 1 || !/^\d{1,22}$/.test(ids[0])) continue
    const id = ids[0]
    if (!cards.has(id)) cards.set(id, {
      note_id: id,
      path: '/' + (paths[0]?.[1] || 'note') + '/' + id,
      title: text(card).slice(0, 300),
    })
  }
  const notes = [...cards.values()].slice(0, 50)
  const body = document.body?.innerText || ''
  return {
    ok: true,
    notes,
    empty: !notes.length && /暂无相关|未找到相关|没有搜索结果|暂无搜索结果/.test(body),
    end: /没有更多结果|暂时没有更多了|已经到底了/.test(body),
  }
}

function tabPoint(label) {
  if (location.origin !== 'https://www.douyin.com') return null
  const visible = el => {
    const r = el.getBoundingClientRect(), s = getComputedStyle(el)
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' &&
      r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight
  }
  const text = el => (el.innerText || '').replace(/\s+/g, ' ').trim()
  const all = [...document.querySelectorAll('*')].filter(e => e.children.length === 0 && text(e) === label && visible(e))
  const el = all.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)[0]
  if (!el) return null
  const r = el.getBoundingClientRect()
  return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }
}

function searchBoxPoint() {
  if (location.origin !== 'https://www.douyin.com') return null
  const visible = el => {
    if (!el) return false
    const r = el.getBoundingClientRect(), s = getComputedStyle(el)
    return r.width > 20 && r.height > 10 && s.visibility !== 'hidden' && s.display !== 'none' &&
      r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight
  }
  const input = [...document.querySelectorAll('header input[data-e2e="searchbar-input"],input[placeholder="搜索你感兴趣的内容"]')].find(visible)
  if (!input) return null
  const r = input.getBoundingClientRect()
  return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }
}

// 使用顶部搜索框输入关键词并提交；随后切到目标标签（综合/用户/视频）。
export async function searchDouyinKeyword(page, keyword, options = {}) {
  if (typeof keyword !== 'string' || !keyword.trim()) throw Error('searchKeywordMissing')
  const targetTab = options.tab || 'general'
  if (!['general', 'user', 'video'].includes(targetTab)) throw Error('searchTabUnknown')
  const pace = typeof options.pace === 'function' ? options.pace : async key => setPhase(key)
  let state = await page.evaluate(readDouyinSearchPage, keyword)
  if (state.code) throw Error(state.code)
  if (!state.keywordMatch) {
    // 首页 / 会异步跳到精选，搜索框焦点会在跳转中丢失；统一在稳定的 /user/self 上输入。
    await pace('search_open')
    await page.goto(BASE + '/user/self', { waitUntil: 'domcontentloaded', timeout: 45000 })
    await sleep(2200,'pageLoad')
    state = await page.evaluate(readDouyinSearchPage, keyword)
    if (state.code) throw Error(state.code)
    let box = await page.evaluate(searchBoxPoint)
    if (!box) throw Error('searchInputMissing')
    await pace('search_focus')
    const clicked = await humanClick(page, box, { beforePress: async point => {
      const now = await page.evaluate(searchBoxPoint)
      return !!(now && Math.abs(now.x - point.x) < 40 && Math.abs(now.y - point.y) < 30)
    } })
    if (!clicked.ok) throw Error('searchInputClickFailed')
    await sleep(180)
    const isFocused = await page.evaluate(() => {
      const el = document.activeElement
      return !!el && (el.getAttribute('data-e2e') === 'searchbar-input' || el.getAttribute('placeholder') === '搜索你感兴趣的内容')
    })
    if (!isFocused) {
      await pace('search_focus')
      await page.click('css=input[data-e2e="searchbar-input"],input[placeholder="搜索你感兴趣的内容"]')
      await sleep(180)
    }
    await pace('search_input')
    await page.keyboard.insertText(keyword)
    await sleep(250)
    const typed = await page.evaluate(() => document.activeElement?.value || document.querySelector('header input[data-e2e="searchbar-input"]')?.value || '')
    if (typed !== keyword) throw Error('searchInputNotFilled')
    await pace('search_submit')
    await page.keyboard.press('Enter')
    for (let i = 0; i <= 80; i++) {
      if(i) await sleep(250)
      state = await page.evaluate(readDouyinSearchPage, keyword)
      if (state.code) throw Error(state.code)
      if (state.keywordMatch) break
    }
    if (!state.keywordMatch) throw Error('searchFailed')
  }
  const switching=state.tab!==targetTab
  if (switching) {
    // 先确认当前页确为该关键词搜索结果，再点对应结果标签。
    const label = targetTab === 'user' ? '用户' : targetTab === 'video' ? '视频' : '综合'
    let point = null
    for (let i = 0; i < 40 && !point; i++) {
      if (i) await sleep(250)
      point = await page.evaluate(tabPoint, label)
    }
    if (!point) throw Error('searchTabMissing')
    await pace('search_tab')
    const clicked = await humanClick(page, point, { beforePress: async pt => {
      const now = await page.evaluate(tabPoint, label)
      return !!(now && Math.abs(now.x - pt.x) < 40 && Math.abs(now.y - pt.y) < 24)
    } })
    if (!clicked.ok) throw Error('searchTabClickFailed')
    for (let i = 0; i <= 80; i++) {
      if(i) await sleep(250)
      state = await page.evaluate(readDouyinSearchPage, keyword)
      if (state.code) throw Error(state.code)
      if (state.keywordMatch && state.tab === targetTab) break
    }
    if (!state.keywordMatch || state.tab !== targetTab) throw Error('searchTabChanged')
  }
  // 等目标标签对应的结果或明确的空状态出现；不把加载中的空列表当空结果。
  let view = null
  for (let i = 0; i < 80; i++) {
    state = await page.evaluate(readDouyinSearchPage, keyword)
    if (state.code) throw Error(state.code)
    if (state.empty) { view = { empty: true }; break }
    view = await page.evaluate(targetTab === 'user' ? readDouyinSearchUsers : readDouyinSearchNotes)
    if (view.code) throw Error(view.code)
    if ((view.candidates && view.candidates.length) || (view.notes && view.notes.length) || view.empty) break
    if(i<79) await sleep(i===0 && switching?800:250,'pageLoad')
  }
  if (!view || (!(view.candidates && view.candidates.length) && !(view.notes && view.notes.length) && !view.empty))
    throw Error('searchUnavailable')
  return { ok: true, keyword, tab: targetTab, empty: !!view.empty }
}
