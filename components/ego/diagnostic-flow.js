// 由签名组件提供的只读入口。中台不能指定网址、选择器、文本或动作序列。
const cfg = __BEACON_OP__
const scripts = '__BEACON_SCRIPTS_URL__'
const sample =
  'data:text/html;charset=utf-8,' +
  encodeURIComponent(
    '<!doctype html><meta charset="utf-8"><title>Beacon · 输入验收</title><label>Beacon 验收 <input autocomplete="off" id="beacon-check"></label>',
  )
const sites = {
  小红书: 'https://www.xiaohongshu.com/explore',
  抖音: 'https://www.douyin.com/',
  诚猎通: 'https://h.liepin.com/',
}

async function browser(page, result) {
  await page.goto(sample, { timeout: 15000 })
  const check = (value, focused) =>
    page.evaluate(
      ({ sample, value, focused }) => {
        const inputs = document.querySelectorAll('#beacon-check')
        const el = inputs[0]
        return (
          location.href === sample &&
          inputs.length === 1 &&
          el instanceof HTMLInputElement &&
          el.value === value &&
          (!focused || el === document.activeElement)
        )
      },
      { sample, value, focused },
    )
  if (!(await check('', false))) return 'page'
  result.passed = 3
  await page.click('loc=css:#beacon-check', { label: '定位测试输入框', timeout: 5000 })
  if (!(await check('', true))) return 'input'
  await page.keyboard.insertText('Beacon验收42')
  result.passed = 4
  if (!(await check('Beacon验收42', true))) return 'readback'
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.press('Backspace')
  if (!(await check('', true))) return 'readback'
  result.passed = 5
}

async function account(page, result) {
  const site = sites[cfg.platform]
  const sessionOnly = cfg.kind === 'xhs-session' && cfg.platform === '小红书'
  if (!Object.hasOwn(sites, cfg.platform) || (!sessionOnly && !cfg.expected)) return 'changed'
  await page.goto(site, { timeout: 30000, waitUntil: 'domcontentloaded' })
  const origin = new URL(site).origin
  const probe = async () =>
    page.evaluate(
      ({ origin, platform }) => {
        if (location.origin !== origin) return { error: 'page' }
        const text = document.body?.innerText || ''
        if (
          /请完成验证|安全验证|请先登录|登录后继续|请重新登录|登录已失效|访问频繁|操作频繁/.test(text) ||
          /\/(login|passport|signin)(\/|\.|$)/i.test(location.pathname)
        )
          return { error: 'login' }
        if (platform === '诚猎通') return {}
        const xhs = platform === '小红书'
        const selector = xhs
          ? '.side-bar a[href^="/user/profile/"],.sidebar a[href^="/user/profile/"],nav a[href^="/user/profile/"],.user.side-bar-component a[href^="/user/profile/"]'
          : '[data-e2e="user-info"] a[href*="/user/"],a[data-e2e="user-avatar"][href*="/user/"],nav a[href*="/user/"]'
        const ids = new Set(
          [...document.querySelectorAll(selector)]
            .filter((a) => a.origin === origin && a.getClientRects().length)
            .map(
              (a) =>
                a.pathname.match(
                  xhs ? /^\/user\/profile\/([a-zA-Z0-9_-]+)\/?$/ : /^\/user\/([a-zA-Z0-9_-]+)\/?$/,
                )?.[1],
            )
            .filter((id) => id && id !== 'self'),
        )
        return {
          id: ids.size === 1 ? [...ids][0] : null,
          login: /扫码登录|登录注册|登录后查看更多/.test(text),
        }
      },
      { origin, platform: cfg.platform },
    )
  const verify =
    cfg.platform === '诚猎通' ? (await import(scripts + '/liepin-account.js')).verifyAccount : undefined
  for (let i = 0; i < 12; i++) {
    const state = await probe()
    if (state.error) return state.error
    result.passed = 3
    if (sessionOnly && state.id && !state.login) {
      result.passed = 4
      return
    }
    if (sessionOnly && state.login) return 'login'
    if (
      verify
        ? await verify(page, cfg.expected).then(
            () => true,
            () => false,
          )
        : !!cfg.expected && state.id === cfg.expected
    ) {
      result.passed = 4
      return
    }
    if (state.id) return 'mismatch'
    if (state.login) return 'login'
    await page.waitForTimeout(500)
  }
  return 'unknown'
}

async function runCheck() {
  const result = { passed: 2 }
  const name = 'Beacon 诊断 ' + cfg.id
  if ((await listTaskSpaces()).some((s) => s.name === name)) return { ...result, error: 'ego' }
  if (cfg.kind === 'xhs-session') {
    const matches = (await profiles()).filter(item => String(item.id) === cfg.profile && item.name?.trim() === cfg.alias)
    if (matches.length !== 1) return { ...result, error: 'profile' }
  }
  const space = await taskSpace(name, { profileId: cfg.profile })
  try {
    const page = space.page('p1')
    result.error = cfg.kind === 'browser' ? await browser(page, result) : await account(page, result)
  } catch {
    result.error =
      result.passed === 2
        ? 'page'
        : cfg.kind === 'account'
          ? 'unknown'
          : result.passed === 3
            ? 'input'
            : 'readback'
  } finally {
    try {
      const entry = (await listTaskSpaces()).find((s) => s.id === space.spaceId)
      if (!entry || entry.ownership !== 'agent' || entry.name !== name) throw Error()
      await space.finish({ keep: [] })
      if (!result.error) result.passed++
    } catch {
      result.error ||= 'close'
    }
  }
  return result
}
console.log(JSON.stringify(await runCheck()))
