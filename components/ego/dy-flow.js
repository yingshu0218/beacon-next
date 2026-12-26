/* 抖音单步执行入口。只接受 Beacon 已校验的动作，在本执行单的独立空间运行。 */
const cfg = __BEACON_OP__
const SCRIPTS = '__BEACON_SCRIPTS_URL__'
const { humanClickLocator } = await import(SCRIPTS + '/human.js')
const { type } = await import(SCRIPTS + '/ops.js')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const need = (x, code) => {
  if (!x) throw Error(code)
  return x
}
const base = 'https://www.douyin.com'
async function action() {
  const spaces = (await listTaskSpaces()).filter((s) => s.name === cfg.spaceName)
  if (cfg.op === 'end' && !spaces.length) return { ok: true }
  const existing = spaces[0]
  if (cfg.op === 'check' && !cfg.spaceId) need(!existing, 'spaceBusy')
  else
    need(
      spaces.length === 1 &&
        existing.id === cfg.spaceId &&
        existing.ownership === 'agent' &&
        (!existing.profileId || existing.profileId === cfg.profileId),
      'spaceUnavailable',
    )
  const space = existing
    ? await taskSpace(existing.id)
    : await taskSpace(cfg.spaceName, { profileId: cfg.profileId })
  if (cfg.op === 'end') {
    await space.finish({ keep: [] })
    return { ok: true }
  }
  if (cfg.comments) {
    const { douyinComments } = await import(SCRIPTS + '/dy-comments.js')
    return douyinComments(space, cfg)
  }
  if (cfg.mutualPreview === true) {
    const { douyinMutual } = await import(SCRIPTS + '/dy-mutual.js')
    return {...await douyinMutual(space, cfg),spaceId:space.spaceId}
  }
  const page = space.page('p1')
  const inspect = async () => {
    const state = await page.evaluate(() => {
      const root = document.querySelector('[data-e2e="user-info"],[data-e2e="navigation-index"],header,nav')
      const me =
        root?.querySelector('a[href*="/user/"]') ||
        document.querySelector('a[data-e2e="user-avatar"][href*="/user/"]')
      const stop = /请完成验证|请先登录|登录后继续|访问频繁|操作频繁|安全验证/.test(document.body.innerText)
      return {
        origin: location.origin,
        stop,
        id: me?.pathname?.split('/user/')[1]?.split('/')[0],
        name: me?.innerText.trim(),
        path: location.pathname,
      }
    })
    need(state.origin === base && !state.stop, 'loginOrVerification')
    need(state.id && [state.id, state.name].includes(cfg.accountId), 'accountMismatch')
    return state
  }
  const open = async (url) => {
    need(new URL(url).origin === base, 'wrongSite')
    await page.goto(url, { timeout: 45000, waitUntil: 'domcontentloaded' })
    await sleep(2500)
    return inspect()
  }
  const single = async (css) =>
    need(await page.evaluate((c) => document.querySelectorAll(c).length === 1, css), 'ambiguousControl')
  async function click(css, text) {
    await single(css)
    const verify = async () =>
      await page.evaluate(
        ({ css, text }) => {
          const els = document.querySelectorAll(css)
          return (
            els.length === 1 &&
            (!text || els[0].innerText.trim() === text) &&
            els[0].getBoundingClientRect().width > 0
          )
        },
        { css, text },
      )
    need(await verify(), 'wrongControl')
    const result = await humanClickLocator(
      page,
      { kind: 'css', value: css },
      {
        beforePress: async () => {
          await inspect()
          return verify()
        },
      },
    )
    need(result.ok, 'clickFailed')
    await sleep(1600)
  }
  if (cfg.op === 'check') {
    const me = await open(base + '/')
    return { ok: true, identity: me.id, selfName: me.name, spaceId: space.spaceId }
  }
  if (cfg.op === 'search') {
    const { searchDouyinKeyword, readDouyinSearchNotes } = await import(SCRIPTS + '/dy-search.js')
    await searchDouyinKeyword(page, cfg.keyword, { tab: 'video' })
    const found = await page.evaluate(readDouyinSearchNotes)
    need(found && !found.code, (found && found.code) || 'searchUnavailable')
    const notes = (found.notes || []).map((n) => ({
      href: n.path ? base + n.path : '',
      url: n.path ? base + n.path : '',
      title: n.title || '',
      note_id: n.note_id,
    })).filter((n) => n.href)
    return { ok: true, notes }
  }
  if (cfg.op === 'read_comments') {
    const path = new URL(cfg.href).pathname
    need(/^\/video\/\d+$/.test(path) && (await open(cfg.href)).path === path, 'wrongVideo')
    const visible = () => page.evaluate(() => !!document.querySelector('[data-e2e="comment-item"]'))
    if (!(await visible())) await click('[data-e2e="feed-comment-icon"]')
    need((await inspect()).path === path && (await visible()), 'commentUnavailable')
    const comments = await page.evaluate(() =>
      [...document.querySelectorAll('[data-e2e="comment-item"]')].slice(0, 100).map((el) => {
        const author = el.querySelector('a[href*="/user/"]')
        const text = el
          .querySelector('[data-e2e="comment-level-1"],[data-e2e="comment-content"],[data-e2e="comment-level-2"]')
          ?.innerText?.trim()
        return {
          comment_id:
            el.getAttribute('data-comment-id') || el.getAttribute('data-cid') || el.id?.replace(/^comment-/, ''),
          nickname: author?.innerText?.trim(),
          user_id: author?.pathname?.split('/user/')[1],
          text,
        }
      }),
    )
    need(
      comments.some((c) => c.comment_id && c.text),
      'commentIdUnavailable',
    )
    return { ok: true, comments }
  }
  need(/^[\w-]{3,180}$/.test(cfg.target) && cfg.target !== cfg.identity, 'invalidTarget')
  const path = '/user/' + cfg.target
  const follow = '[data-e2e="user-info-follow-btn"],[data-e2e="user-follow-btn"]'
  const relation = async () => {
    await single(follow)
    const label = await page.evaluate((css) => document.querySelector(css).innerText.trim(), follow)
    if (['已关注', '互相关注', '朋友'].includes(label)) return 'followed'
    need(label === '关注', 'unknownRelation')
    return 'unfollowed'
  }
  if (cfg.op === 'profile') {
    need((await open(base + path)).path === path, 'wrongTarget')
    return { ok: true, target: cfg.target, relation: await relation() }
  }
  need(!cfg.dryRun && (await inspect()).path === path, 'targetChanged')
  if (cfg.op === 'follow') {
    need((await relation()) === 'unfollowed', 'alreadyFollowed')
    await click(follow, '关注')
    need((await inspect()).path === path && (await relation()) === 'followed', 'unknownSubmission')
    return { ok: true, target: cfg.target, after: 'followed' }
  }
  need(cfg.op === 'message' && cfg.track && (await relation()) === 'followed', 'messageNotAllowed')
  await click('[data-e2e="user-info-message-btn"],[data-e2e="user-message-btn"]', '私信')
  const recipient = async () =>
    page.evaluate((id) => {
      const current = document.querySelector('[data-e2e="chat-header"] a[href*="/user/"]')
      return current?.pathname === '/user/' + id
    }, cfg.target)
  need(await recipient(), 'recipientUnknown')
  const editor = '[data-e2e="chat-input"] [contenteditable="true"]'
  const blank = async () =>
    page.evaluate(
      (css) =>
        document.querySelector('[data-e2e="chat-empty"]') &&
        !document.querySelector('[data-e2e="chat-message"]') &&
        document.querySelector(css)?.innerText.trim() === '',
      editor,
    )
  await single(editor)
  if (!(await blank())) return { ok: true, skip: 'historyOrDraft', target: cfg.target }
  need((await type(page, editor, cfg.track, { clear: false })).ok && (await recipient()), 'inputMismatch')
  need(
    await page.evaluate(
      ({ editor, track }) =>
        document.querySelector(editor)?.innerText.trim() === track &&
        !document.querySelector('[data-e2e="chat-message"]'),
      { editor, track: cfg.track },
    ),
    'draftMismatch',
  )
  await click('[data-e2e="chat-send"]', '发送')
  need(
    (await recipient()) &&
      (await page.evaluate(
        (track) =>
          [...document.querySelectorAll('[data-e2e="chat-message"][data-self="true"][data-status="sent"]')].some(
            (el) => el.innerText.trim() === track,
          ),
        cfg.track,
      )),
    'unknownSubmission',
  )
  return { ok: true, target: cfg.target, sent: true }
}
try {
  console.log(JSON.stringify(await action()))
} catch (error) {
  const fallback = cfg.mutualPreview && cfg.op === 'open_note' ? 'noteSetupFailed' : 'siteChanged'
  console.log(JSON.stringify({ ok: false, code: /^[\w]+$/.test(error.message) ? error.message : fallback }))
}
