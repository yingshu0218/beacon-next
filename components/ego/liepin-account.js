// 只读取猎聘导航、个人菜单和账号入口。Profile 别名只用于消歧，执行时核对完整身份。
export async function readHeader(page, hint = '') {
  return page.evaluate(prefix => {
    if (location.origin !== 'https://h.liepin.com') return { identity: null, markers: [] }
    const nav = 'header,nav,#header,[class*="header" i],[class*="navbar" i],[class*="top-bar"],[class*="topbar" i],[class*="top-nav"]'
    const user = '[class*="user" i],[class*="account" i],[class*="hunter" i],[class*="avatar" i],[class*="profile" i],[data-user-id],[class*="nickname" i]'
    const reject = '[class*="resume" i],[class*="chat" i],[class*="candidate" i],[class*="card" i],[class*="message" i],.job-filter-list'
    const norm = t => t?.trim().replace(/\s+/g,'') || ''
    const looksLikeName = t => /^[\u4e00-\u9fff·]{2,5}$/.test(t) &&
      !/登录|退出|账户|账号|个人|设置|管理|中心|我的|简历|职位|企业|猎头|认证|权益|消息|推荐|人才|切换|招聘|服务|首页|工作台|会员|帮助|更多|顾问|公司|订单|搜索|导航|用户|头像|聊天|积分|升级|立即|绑定|续费|余额|通知|反馈|钱包|套餐|团队|客户|收藏|工具|沟通|在线|动态|安全|创建|发布|刷新|下载|客服|合作|开通|猎聘|全部|数据|推广|看板|业务|邀请|打招呼|欢迎|您好|你好/.test(t)
    const ids = new Set(), names = new Set(), matches = new Set(), markers = new Set()
    const trigger = []
    const width = window.innerWidth
    const full = prefix.startsWith('lpname:') ? prefix.slice(7) : ''
    const surname = full ? full[0] : prefix.match(/[-_·]([\u4e00-\u9fff])$/)?.[1]
    const nodes = document.querySelectorAll('a,span,div,p,b,strong,img,em,i,li,button,[data-user-id]')
    for (const e of nodes) {
      if (e.closest(reject) || !e.getClientRects().length) continue
      const r = e.getBoundingClientRect()
      if (r.top < -5 || r.width < 2 || r.height < 2 || r.left >= width || r.right <= 0) continue
      const account = !!e.closest(user)
      const top = r.bottom < 122 && (r.left > width * 0.48 || !!e.closest(nav))
      const inMenu = account && (r.bottom < 220 || !!e.closest(nav) || !!e.closest('[role="menu"],[class*="dropdown" i],[class*="popover" i]'))
      if (!(top || inMenu) || r.width > 500 || r.height > 150) continue
      if (getComputedStyle(e).visibility !== 'visible') continue
      const x = r.left + r.width / 2, y = r.top + r.height / 2
      if (!e.contains(document.elementFromPoint(x,y))) continue
      if (inMenu && e.dataset.userId && /^[A-Za-z0-9_-]{3,100}$/.test(e.dataset.userId)) ids.add(e.dataset.userId)
      if (top && r.left > width * 0.5 && (e.tagName === 'IMG' || /avatar|photo|user-pic/i.test(e.className)) &&
          r.width >= 20 && r.width <= 75 && r.height >= 20 && r.height <= 75)
        trigger.push({x,y,score: (account ? 2 : 0) + x/width})
      // 调试只包含菜单控件的类别，不包含姓名、ID、地址或页面文案。
      if (top && r.left > width * 0.5) {
        for (const token of e.classList) {
          if (/^[a-zA-Z_-]{3,36}$/.test(token) && /user|head|nav|info|name|account|menu|avatar|photo|top|login|profile|hunter/i.test(token)) markers.add(token)
        }
      }
      if (e.childElementCount > 3 || r.width > 260) continue
      for (const text of [e.innerText,e.title,e.alt]) {
        const label = norm(text).replace(/^(欢迎您?|您好|你好)[,，!！:：]?/,'')
        if (!looksLikeName(label)) continue
        if (inMenu) names.add(label)
        if (surname && label.startsWith(surname) && (inMenu || top)) matches.add(label)
      }
    }
    let identity = null
    if (ids.size === 1) identity = 'lpuid:' + [...ids][0]
    else if (!ids.size) {
      if (matches.size === 1) identity = 'lpname:' + [...matches][0]
      else if (!surname && names.size === 1) identity = 'lpname:' + [...names][0]
    }
    const tip = trigger.sort((a,b)=>b.score-a.score)[0]
    return { identity, tip, markers: [...markers].slice(0,24),
      counts: [ids.size,names.size,matches.size,trigger.length] }
  },hint)
}

export async function identifyAccount(page, hint = '') {
  return (await readHeader(page, hint)).identity
}

// 部分版本只有在移入头像后才显示本人的账号菜单。
export async function inspectHeader(page, hint) {
  let header = await readHeader(page, hint)
  if (header.identity || !header.tip) return header
  await page.mouse.move(header.tip.x,header.tip.y,{ label:'查看当前猎聘身份' })
  await page.waitForTimeout(850)
  header = await readHeader(page, hint)
  await page.mouse.move(320,260,{ label:'离开账号菜单' })
  await page.waitForTimeout(300)
  return header
}

// 校验顶部账号入口。只在当前 Profile 指定的猎聘站点读取显示名或账号 ID。
export async function verifyAccount(page, account) {
  if (/^lp(uid|name):/.test(account)) {
    if ((await inspectHeader(page,account)).identity !== account) throw Error('accountMismatch')
    return
  }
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
