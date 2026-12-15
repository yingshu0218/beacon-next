// 校验顶部账号入口。只在当前 Profile 指定的猎聘站点读取显示名或账号 ID。
export async function verifyAccount(page, account) {
  const ok = await page.evaluate((expected) => {
    if (location.hostname !== 'h.liepin.com') return false
    const names = [
      '.user-info',
      '.user-name',
      '.username',
      '.account-name',
      '.header-user',
      '.header-name',
      '.nav-user',
      '.user-center',
      '[class*="userName"]',
      '[class*="user-name"]',
      '[data-user-id]',
    ]
    const nodes = document.querySelectorAll(
      'header, nav, .header, #header, .common-header, .header-container, [class*="header-wrapper"], .liepin-header',
    )
    const same = (text) => text?.trim().replace(/\s+/g, '') === expected.trim().replace(/\s+/g, '')
    for (const nav of nodes)
      for (const el of nav.querySelectorAll(names.join(','))) {
        if (!el.getClientRects().length || el.closest('.im-ui-pro-chat-header')) continue
        if ([el.innerText, el.title, el.dataset.userId, ...Array.from(el.children, (c) => c.innerText)].some(same))
          return true
      }
    return false
  }, account)
  if (!ok) throw Error('accountMismatch')
}
