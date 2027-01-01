/* 小红书站点动作（ego 侧）
 *
 * 一个动作 = 一个可独立调用、可回读的页面操作。动作只描述「做什么」和「做到什么算成功」，
 * 像人怎么点、怎么输入、停多久，全部复用猎聘的 vendor/human.js + vendor/locate.js：
 *   - humanClickLocator：贝塞尔轨迹 + Fitts 时长 + 过冲回修 + 按住/悬停停顿；
 *   - humanDelay：对数正态间隔（browse / act 两套 profile 来自 xhs-human.json）；
 *   - locate.resolve：css / text / xpath 定位，失败码 noMatch / multiMatch / notVisible / covered。
 *
 * 约束（与 docs/xiaohongshu-human-ops.md 一致）：
 *   - 只走 CDP 鼠标/键盘，不用 el.click()、fill()、setValue、dispatchEvent、scrollTo；
 *   - 写动作（回复留言）先核对目标，再输入，发送后必须回读；
 *   - 失败即返回结构化失败码，由调用方决定跳过还是停，动作本身不猜、不重试。
 */

import { checkPageRoom, cleanPage, pageFailure } from './comment-pages.js';
import { xhsRestriction } from './xhs-restriction.js';
import { beforeWrite, checkRestrictions, pageRestriction, checkTransportFailure, transientPageRead, interruptedHome } from './platform-evidence.js';
import { navigation, readResults } from './xhs-comments.js';

const SCRIPTS = new URL('.', import.meta.url).href;
const { humanClickLocator, humanDelay, humanMove } = await import(`${SCRIPTS}human.js`);
const { resolve } = await import(`${SCRIPTS}locate.js`);

import { sleep, feedback, interval, setPhase, targetPageIssue } from './step-clock.js';
const rnd = (min, max) => min + Math.random() * (max - min);
const rint = (min, max) => Math.round(rnd(min, max));
const norm = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();

const ORIGIN = 'https://www.xiaohongshu.com';
const REPLY_ICON = '.reply .reply-icon';
const REPLY_BAR = '.engage-bar.active';
const REPLY_TEXT = '#content-textarea';

const profileOf = (ctx, name) => ctx?.human?.profiles?.[name];

async function pause(ctx, name = 'browse') {
  // 互关统一由动作表计时，读取、进入页面后的复核不再叠加浏览间隔。
  if (ctx?.mutual) return;
  if (ctx?.mutualNap) await ctx.mutualNap(await humanDelay(profileOf(ctx,name),{noWait:true}),ctx.waitKey);
  else await humanDelay(profileOf(ctx, name));
}

function fail(op, code, extra = {}) {
  return { op, ok: false, code, ...extra };
}

async function visible(page, selector) {
  return page.evaluate((value) => {
    const el = document.querySelector(value);
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
  }, selector);
}

async function waitVisible(page, selector, timeoutMs = 10_000) {
  try {
    await page.waitForSelector(selector, { state: 'visible', timeout: timeoutMs });
    return true;
  } catch {
    return false;
  }
}

async function waitGone(page, selector, timeoutMs = 8_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!(await visible(page, selector))) return true;
    await sleep(rint(500, 1000),'receiptPoll');
  }
  return false;
}

async function readText(page, selector) {
  const value = await page.evaluate((sel) => document.querySelector(sel)?.innerText ?? null, selector);
  return value == null ? null : norm(value);
}

/* ---------------- 纯函数（可单测） ---------------- */

/** 回复图标和数字是两个不同入口：图标进入回复，数字只展开子评论。 */
export function buildReplyLocators(commentId) {
  const id = 'comment-' + String(commentId || '').replace(/^comment-/, '');
  return {
    comment: `#${id}`,
    icon: { kind: 'css', value: `#${id} ${REPLY_ICON}` },
    count: { kind: 'css', value: `#${id} .reply .count` },
    bar: REPLY_BAR,
    editor: REPLY_TEXT,
    submit: `${REPLY_BAR} .btn.submit`,
    cancel: `${REPLY_BAR} .btn.cancel`,
  };
}

/** 回复条写的「回复 昵称」和引用的原文，必须和我们要回的那条一致。 */
export function replyTargetMatches(label, quoted, nickname, text) {
  const wantName = norm(nickname);
  const gotLabel = norm(label).replace(/^回复\s*/, '');
  if (!wantName || (gotLabel !== wantName && gotLabel.replace(/\s*[:：]$/, '') !== wantName)) return false;

  const wantText = norm(text);
  const gotText = norm(quoted);
  if (!wantText) return true;
  if (!gotText) return false;
  if (gotText === wantText) return true;
  // 引用区可能被截断：短文本按前缀比，长文本至少比前 20 个字
  const head = wantText.slice(0, Math.min(20, wantText.length));
  return gotText.startsWith(head) || wantText.startsWith(gotText);
}

/** 站点异常分类。顺序很重要：验证码优先于登录，频控不能靠刷新解决。 */
export function classifyRisk(input = {}) {
  const href = String(input.href || '');
  const body=norm(input.bodyText||'');
  const text=norm(input.toast||'')||(/^(?:操作频繁，请稍后再试|安全验证|请完成验证|扫码验证身份)$/.test(body)?body:'');
  const onXhs = /xiaohongshu\.com/.test(href);
  const restriction=onXhs && !input.visibleProbe && xhsRestriction(input);
  const signal=xhsRestriction({signals:true,toast:text});
  if(restriction && restriction!=='restrictedTarget') return restriction;

  if (onXhs && (input.hasCaptcha || /\/captcha(?:[/?#]|$)/i.test(href.split('?')[0]) || signal.notice==='verification')) {
    return 'captcha';
  }
  if (input.hasLoginContainer || signal.notice==='login' || /website-login|\/login(?:[/?#]|$)/.test(href)) return 'login';
  if (signal.notice==='greetingLimit') return 'greetingLimit';
  if (signal.notice==='rate' || /达到上限/.test(signal.other)) return 'rate';
  if (restriction || signal.target) return 'restrictedTarget';
  if (/笔记不存在|暂时无法浏览|笔记已删除|当前笔记无法/.test(text)) return 'noteUnavailable';
  if (/网络异常|网络连接失败|加载失败|稍后再试|系统繁忙/.test(text)) return 'network';
  if (/笔记不存在|暂时无法浏览|笔记已删除|当前笔记无法/.test(body+' '+text)) return 'noteUnavailable';
  if (!onXhs) return 'network';
  if (input.readyState && input.readyState !== 'complete' && norm(input.bodyText || '').length < 20) return 'network';
  return null;
}

export function riskCode(risk) {
  if(risk?.startsWith('restricted') || risk==='greetingLimit') return risk;
  if (risk === 'login') return 'loginRequired';
  if (risk === 'captcha' || risk === 'rate') return 'blocked';
  if (risk === 'noteUnavailable') return 'notFound';
  if (risk === 'network') return 'networkError';
  return null;
}


/** 本次执行的停止闸门：时间、动作数、留言数、连续失败、人工 STOP 文件。 */
export function budgetGate(input = {}) {
  const config = input.config || {};
  const now = Number(input.now) || Date.now();
  const startedAt = Number(input.startedAt) || 0;
  const ops = Number(input.ops) || 0;
  const writes = Number(input.writes) || 0;

  if (input.stopped) return { ok: false, code: 'stopped', reason: 'STOP 文件存在' };
  if (startedAt && config.maxDurationMs && now - startedAt >= config.maxDurationMs) {
    return { ok: false, code: 'budgetExceeded', reason: '本次执行超过时间预算' };
  }
  if (config.maxOps && ops >= config.maxOps) return { ok: false, code: 'opsLimit', reason: '动作数达到上限' };
  if (config.maxWrites && writes >= config.maxWrites) return { ok: false, code: 'writesLimit', reason: '留言数达到上限' };
  return { ok: true };
}

export function budgetSnapshot(input = {}) {
  const config = input.config || {};
  const now = Number(input.now) || Date.now();
  const startedAt = Number(input.startedAt) || 0;
  const elapsedMs = startedAt ? Math.max(0, now - startedAt) : 0;
  return {
    elapsedMs,
    remainingMs: config.maxDurationMs ? Math.max(0, config.maxDurationMs - elapsedMs) : null,
    ops: Number(input.ops) || 0,
    maxOps: config.maxOps ?? null,
    writes: Number(input.writes) || 0,
    maxWrites: config.maxWrites ?? null,
  };
}

/* ---------------- 页面观察 ---------------- */

async function probe(page, riskOnly=false) {
  const href = await page.url();
  const title = await page.title();
  const dom = await page.evaluate(riskOnly => {
    const bodyText = (document.body?.innerText || '').slice(0,1600);
    const visible=el=>el.checkVisibility?.({opacityProperty:true,visibilityProperty:true})!==false &&
      el.getClientRects().length && !el.closest('article,.note-item,.comment-item,.chat-item,[contenteditable=true]');

    return {
      readyState: document.readyState,
      bodyText,
      business:!!document.querySelectorAll('#noteContainer,[data-e2e="im-dialog"],.search-result-card,.chat-item,.comment-item').length,
      hasProfileLink: !riskOnly && Boolean(document.querySelector('a[href^="/user/profile/"]')),
      hasLoginContainer: [...document.querySelectorAll('#login-btn')].some(visible),
    };
  },riskOnly);
  // 可见告警逐层分类，不能拼接不同弹窗的主体和正文。
  const view=await page.evaluate(xhsRestriction,{inspect:true,probe:true});
  const primary=classifyRisk({href,title,...dom,bodyText:dom.business?'':dom.bodyText,visibleProbe:true});
  const warnings=(view?.toasts||[]).map(toast=>classifyRisk({href,toast,visibleProbe:true}));
  const risk=({verification:'captcha',login:'login',rate:'rate',greetingLimit:'greetingLimit'})[view?.notice] ||
    (view?.restriction!=='restrictedTarget' && view?.restriction) ||
    [primary,...warnings].find(r=>['captcha','login','rate','greetingLimit'].includes(r)) ||
    view?.restriction || warnings.find(Boolean) || primary;
  return { href, title, ...dom, risk };
}

async function readSelf(page, ctx) {
  const href = await page.evaluate(() => {
    const links = [...document.querySelectorAll('a[href^="/user/profile/"]')];
    const self = links.find(a => a.closest('.side-bar, .sidebar, nav, .user.side-bar-component'))
      || links.find(a => a.innerText?.trim() === '我' && !a.closest('.note-item, .comment-item, #noteContainer'));
    return self?.getAttribute('href') || null;
  });
  if (!href) return null;
  if (ctx.comments) {
    const id = href.match(/^\/user\/profile\/([\w-]+)\/?(?:[?#]|$)/)?.[1];
    return id ? { id } : null;
  }
  const own = await ctx.task.newPage();
  try {
    await own.goto(ORIGIN + href, { timeout: 30_000 });
    await own.waitForTimeout(rint(800, 1500));
    const name = await own.evaluate(() => (document.querySelector('.user-name, .user-nickname')?.innerText || '').trim() || null);
    const id = new URL(await own.url()).pathname.match(/^\/user\/profile\/([a-zA-Z0-9_-]+)\/?$/)?.[1];
    return name && id ? { name, id } : null;
  } finally {
    await own.close().catch(() => {});
  }
}

/* ---------------- 动作 ---------------- */

async function open(page, params) {
  const url = String(params.url || '');
  if (!/^https?:\/\//.test(url)) return fail('open', 'badParams', { url });
  let host = '';
  try { host = new URL(url).hostname; } catch { return fail('open', 'badParams', { url }); }
  if (!/(^|\.)xiaohongshu\.com$/.test(host)) return fail('open', 'badUrl', { url });
  await page.goto(url, { timeout: 30_000, waitUntil: 'domcontentloaded' });
  await sleep(rint(700, 1400));
  return { op: 'open', ok: true, url: await page.url(), title: await page.title() };
}

async function reload(page, params, ctx) {
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 30_000 });
  await pause(ctx, 'browse');
  return { op: 'reload', ok: true, url: await page.url() };
}

async function recover(page, params, ctx) {
  const attempts = Math.max(1, Math.min(2, Number(params.attempts) || 2));
  let last = await probe(page);
  for (let i = 0; i < attempts; i += 1) {
    if (!/xiaohongshu\.com/.test(last.href)) {
      await page.goto(`${ORIGIN}/explore`, { timeout: 30_000, waitUntil: 'domcontentloaded' }).catch(() => {});
    } else {
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(() => {});
    }
    await pause(ctx, 'browse');
    last = await probe(page);
    if (!last.risk && last.hasProfileLink) {
      return { op: 'recover', ok: true, attempts: i + 1, url: last.href, risk: null };
    }
    if (i < attempts - 1) await sleep(rint(5000, 15000));
  }
  return fail('recover', riskCode(last.risk) || 'recoverFailed', {
    attempts, risk: last.risk, href: last.href, toast: last.toast,
  });
}

// 留言和互关共用搜索入口。旧输入框可能隐藏，新版 textarea 还会有同尺寸的测高副本。
// 在页面内判定能实际点到的唯一控件，只返回定位信息和核对结果。
export function readSearchControl({keyword,point,comments=false,commentDM=false}={}) {
  const missing = {stage:'search_missing'};
  if (location.origin !== 'https://www.xiaohongshu.com') return comments || commentDM ? {stage:'wrongSite'} : missing;
  if (comments || commentDM) {
    const visible=el=>el.getClientRects().length && el.checkVisibility?.({opacityProperty:true,visibilityProperty:true})!==false;
    if ([...document.querySelectorAll('.login-container,.login-modal,#captcha,.captcha,iframe[src*="captcha"]')].some(visible))
      return {stage:'search_blocked'};
    if (document.querySelector('#noteContainer')) return {stage:'searchDetailOpen'};
    if (!/^\/(?:explore|search_result(?:_ai)?)\/?$/.test(location.pathname)) return {stage:'searchRouteChanged'};
  }
  const searchArea='[class*="search" i],[role="search"],#search-input,#search-input-in-feeds,#search-input-ai,textarea[placeholder="搜索小红书"]';
  const value = [
    'input#search-input','input.search-input','input[type="search"]','input[role="searchbox"]',
    'input[placeholder*="搜索"]','input[aria-label*="搜索"]','header .input-box input',
    '[class*="search" i] input','input[class*="search" i]','[role="search"] input',
    'textarea','[contenteditable]:not([contenteditable="false"])',
  ].join(', ');
  const nodes = [...document.querySelectorAll(value)];
  const visible = nodes.filter(el=>{
    if (el.disabled || el.readOnly ||
        el.closest('[role="dialog"],.chat-container,.message-list,#noteContainer,.comment-item,.note-item,[aria-hidden="true"]')) return false;
    const r=el.getBoundingClientRect(), style=getComputedStyle(el);
    const editor=el.tagName==='TEXTAREA'||el.isContentEditable;
    if (comments && editor && !el.matches('textarea#search-input-in-feeds,textarea#search-input-ai,textarea#search-input,textarea[placeholder="搜索小红书"]')) return false;
    if (editor ? (!el.closest(searchArea) || r.width<100 || el.closest('button,a,[role="button"]'))
      : !['text','search'].includes(el.type)) return false;
    const x=r.left+r.width/2,y=r.top+r.height/2;
    return r.width>=32 && r.height>=10 && y>=0 && y<Math.min(190,innerHeight) && x>=0 && x<innerWidth
      && style.visibility!=='hidden' && style.display!=='none' && style.opacity!=='0' && style.pointerEvents!=='none';
  });
  if (!visible.length) {
    if (comments) return missing;
    const expand='header button.min-width-search-icon, header .search-trigger, header button[aria-label="搜索"], header [role="button"][title="搜索"], .top-bar .search-trigger';
    const all=[...document.querySelectorAll(expand)];
    const triggers=all.filter(el=>{
      const r=el.getBoundingClientRect(), style=getComputedStyle(el);
      return !el.disabled && !el.closest('form,[role="dialog"]') && r.width>=12 && r.height>=12
        && r.top>=0 && r.bottom<=innerHeight && r.left>=0 && r.right<=innerWidth
        && style.visibility!=='hidden' && style.display!=='none' && style.opacity!=='0'
        && el.contains(document.elementFromPoint(point?.x??r.left+r.width/2,point?.y??r.top+r.height/2));
    });
    if (triggers.length===1) return {kind:'expand',value:expand,nth:all.indexOf(triggers[0])};
    return triggers.length ? {stage:'search_multiple'} : missing;
  }
  const reachable=visible.filter(el=>{
    const r=el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
  });
  if (reachable.length!==1) return {stage:reachable.length?'search_multiple':'search_covered'};
  const el=reachable[0];
  if (point && !el.contains(document.elementFromPoint(point.x,point.y))) return {stage:'search_covered'};
  return {kind:'input',value,nth:nodes.indexOf(el),focused:document.activeElement===el,
    matches:(el.isContentEditable?el.innerText:el.value)===keyword && typeof keyword==='string'};
}

export { readSearchControl as readMutualSearch };

// 已经就绪时不睡眠。每次只重读指定的条件，不重做触发该条件的动作。
async function pollReady(read,ready,limit,reason='resultPoll') {
  const end=Date.now()+limit;
  let state=await feedback(read,reason);
  while(!ready(state) && Date.now()<end) {
    await sleep(150,reason);
    state=await feedback(read,reason);
  }
  return state;
}

async function search(page, params, ctx) {
  const keyword = String(params.keyword || '').trim();
  if (!keyword) return fail('search', 'badParams');

  const before = await page.url();
  if (!ctx?.comments && (!/xiaohongshu\.com\/explore/.test(before) || /search_result/.test(before))) {
    await ctx?.pace?.('search_open');
    await page.goto(`${ORIGIN}/explore`, { timeout: 30_000 });
    if(!ctx?.mutual) await sleep(rint(700, 1400),'pageLoad');
  }
  const comments=!!ctx?.comments;
  const control = (options={}) => page.evaluate(readSearchControl, {comments,commentDM:!!ctx?.reviewIdentity,...options});
  const click = ctx?.previewClick || ((value,nth) => humanClickLocator(page, {kind:'css',value,nth,preventScroll:true}, {
    ...profileOf(ctx,'browse'),
    beforePress:async point=>{
      const box=await control({point});
      return box.kind==='input' && box.value===value && box.nth===nth;
    },
  }));
  const measured = ctx?.measured || ((_name, fn) => fn());
  const until=Date.now()+(ctx?.mutual ? 2500 : 10_000);
  let box=await control();
  while (box.stage==='search_missing' && Date.now()<until) {
    await sleep(250);
    box=await control();
  }
  if (box.kind!=='input') {
    const p = await probe(page);
    if (comments && !ctx?.mutual && box.stage!=='search_blocked' && !p.risk)
      return fail('search',box.stage==='search_missing' ? 'searchInputMissing' : box.stage);
    if (p.risk || box.stage==='search_blocked')
      return fail('search',riskCode(p.risk) || 'blocked',{risk:p.risk});
    if (ctx?.mutual && box.kind==='expand') {
      await ctx.pace?.('search_open');
      const expanded=await measured('expand',()=>click(box.value,box.nth));
      if (!expanded.ok) return fail('search','searchInputMissing',{stage:'expand'});
      box=await pollReady(control,b=>b.kind==='input',2500,'pageLoad');
    }
    if (box.kind!=='input') return fail('search','searchInputMissing',{stage:box.stage});
  }

  await ctx.pace?.('search_focus');
  const focus = await measured('focus', () => click(box.value,box.nth));
  if (!focus.ok) return fail('search', focus.code || 'searchFocusFailed');
  if(!ctx?.mutual) await interval(rint(900, 1500),'search_focus');

  // 聚焦时页面可能把首页输入框切换为顶部输入框，只允许当前唯一搜索框接收键盘操作。
  const focused=ctx?.mutual?await pollReady(control,b=>b.focused,1500):await control();
  if (!focused.focused) return fail('search', 'searchFocusFailed');
  await ctx.pace?.('search_input');
  const typedInSearch = await measured('type', async () => {
    if((comments || ctx?.mutual) && !(await control()).focused) return false;
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A');
    if(!ctx?.mutual) await interval(rint(250, 450),'search_select');
    if (!(await control()).focused) return false;
    await page.keyboard.type(keyword, { delay: rint(90, 150) });
    return true;
  });
  if (!typedInSearch) return fail('search', 'searchFocusFailed');

  if(!ctx?.mutual) await interval(rint(1200, 1800),'search_input');
  const typed=ctx?.mutual?await pollReady(()=>control({keyword}),b=>b.matches||!b.focused,1800):await control({keyword});
  if (!typed.focused || !typed.matches) return fail('search', 'valueNotStuck');
  await ctx.pace?.('search_submit');
  if(comments || ctx?.mutual) {
    const final=await control({keyword});
    if(!final.focused || !final.matches) return fail('search','valueNotStuck');
  }
  await measured('enter', () => page.keyboard.press('Enter'));
  const resultsRoute = /^https:\/\/www\.xiaohongshu\.com\/search_result(?:_ai)?\/?(?:[?#]|$)/;
  const arrived = await page.waitForURL(resultsRoute, { timeout: 20_000 }).then(() => true, () => false);
  if (comments) {
    // 发现页也有 section.note-item。先等搜索结果切换并确认原词，再等待卡片，超时不重复提交。
    if (arrived) await pause({...ctx,waitKey:'search_submit'}, 'browse');
    const state = await page.evaluate(readResults, { keyword, checkOnly: true });
    if (!state.ok) {
      const { risk } = await probe(page);
      return fail('search', riskCode(risk) || state.code);
    }
  }
  const loaded=ctx?.mutual && params.tab==='user'
    ? await page.waitForFunction(()=>/^\/search_result(?:_ai)?\/?$/.test(location.pathname) &&
      !!document.querySelector('#channel-container #user'),undefined,{timeout:20_000}).then(()=>true,()=>false)
    : await waitVisible(page,'section.note-item >> nth=0',20_000);
  if (!loaded) {
    const p = await probe(page);
    if (ctx?.comments && !p.risk && /暂无相关|没有找到|没有相关/.test(p.bodyText))
      return { op:'search', ok:true, empty:true };
    return fail('search', riskCode(p.risk) || 'noResult', { risk: p.risk, href: p.href });
  }

  if (params.tab && ['all', 'image', 'video', 'user'].includes(params.tab)) {
    if (ctx?.mutual && params.tab==='user' && await page.evaluate(()=>!!document.querySelector('#channel-container #user.active,#channel-container #user .channel-content.active')))
      return {op:'search',ok:true,keyword,url:await page.url()};
    await ctx.pace?.('search_tab');
    const tab = await measured('tab', () => click(`#channel-container #${params.tab}`));
    if (ctx?.previewClick && !tab.ok) return fail('search', 'tabMissing');
    if (tab.ok && !ctx?.mutual) await sleep(rint(1200, 2000),'pageLoad');
  }

  if (!comments) await pause(ctx, 'browse');
  else {
    const state = await page.evaluate(readResults, { keyword, checkOnly: true });
    if (!state.ok) return fail('search', state.code);
  }
  const count = await page.evaluate(() => document.querySelectorAll('section.note-item[data-note-id]').length);
  return { op: 'search', ok: true, keyword, url: await page.url(), count };
}

async function read_note(page) {
  const note = await page.evaluate(() => {
    const root = document.querySelector('#noteContainer');
    if (!root) return null;
    const normText = (value) => (value || '').replace(/\s+/g, ' ').trim();
    const q = (selector) => root.querySelector(selector);
    const author = q('.author-wrapper .author a.name');
    return {
      title: normText(q('.title')?.innerText),
      desc: normText(q('.desc')?.innerText),
      tags: [...root.querySelectorAll('.desc a.tag')].map((a) => normText(a.innerText)).filter(Boolean),
      author: normText(author?.innerText),
      author_id: author?.getAttribute('data-user-id') || null,
      author_href: author?.getAttribute('href') || null,
      date: normText(q('.date')?.innerText),
      likes: normText(q('.interact-container .like-wrapper .count')?.innerText),
      collects: normText(q('.interact-container .collect-wrapper .count')?.innerText),
      comment_count: normText(q('.interact-container .chat-wrapper .count')?.innerText),
    };
  });
  if (!note) return fail('read_note', 'notOnNote', { url: await page.url() });
  return { op: 'read_note', ok: true, note, url: await page.url() };
}

async function read_comments(page, params, ctx) {
  const max = Math.max(1, Math.min(100, Number(params.max) || 50));
  if (params.expectedNoteId && !(await waitVisible(page, '#noteContainer .comments-container', 8000))) {
    // 视频等无评论笔记没有 .comments-container，只有 .comments-el.no-comments。
    // 这种笔记按 0 条评论处理，不能当成笔记已关闭（commentClosed）中断整轮。
    const none = await page.evaluate(() => !!document.querySelector('#noteContainer .comments-el .no-comments'));
    if (none) return { op: 'read_comments', ok: true, note_id: params.expectedNoteId, total: 0, comments: [] };
    return fail('read_comments', 'commentClosed');
  }
  const data = await page.evaluate(({ limit, selfUserId, expectedNoteId }) => {
    const root = document.querySelector(expectedNoteId ? '#noteContainer .comments-container' : '.comments-container');
    if (expectedNoteId && location.pathname.split('/')[2] !== expectedNoteId) return null;
    if (!root) return null;
    const normText = (value) => (value || '').replace(/\s+/g, ' ').trim();
    // 子评论在 .parent-comment > .reply-container 里，不是父评论的 DOM 子节点
    const mainOf = (el) => {
      if (!el.classList.contains('comment-item-sub')) return null;
      const wrapper = el.closest('.parent-comment');
      const main = wrapper?.querySelector('.comment-item:not(.comment-item-sub)');
      return main && main !== el ? main : null;
    };

    const authorOf = (el) => el.querySelector('.author-wrapper .author a.name') || el.querySelector('.author .name');
    const userIdOf = (author) => author?.getAttribute('data-user-id')
      || author?.getAttribute('href')?.match(/^\/user\/profile\/([a-zA-Z0-9_-]+)\/?(?:[?#]|$)/)?.[1] || null;
    const ours = new Set();
    if (selfUserId) {
      root.querySelectorAll('.comment-item-sub').forEach((sub) => {
        if (userIdOf(authorOf(sub)) === selfUserId) {
          const main = mainOf(sub);
          if (main?.id) ours.add(main.id);
        }
      });
    }

    const items = [...root.querySelectorAll('.comment-item')].filter(el => {
      if (!expectedNoteId) return true;
      const r = (el.querySelector('.reply .reply-icon') || el).getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      return r.height && el.contains(document.elementFromPoint(x, y));
    }).slice(0, limit);
    return {
      total: root.querySelectorAll('.comment-item').length,
      comments: items.map((el) => {
        const nameEl = authorOf(el);
        const dayEl = el.querySelector('.info .date');
        const spans = dayEl ? [...dayEl.querySelectorAll('span')].map((s) => normText(s.innerText)).filter(Boolean) : [];
        const isSub = el.classList.contains('comment-item-sub');
        const parent = mainOf(el);
        const replyLabel = normText(el.querySelector('.reply .count')?.innerText);
        const moreEl = !isSub ? el.closest('.parent-comment')?.querySelector('.show-more, .expand-replies') : null;
        const moreStyle = moreEl ? getComputedStyle(moreEl) : null;
        const moreRect = moreEl?.getBoundingClientRect();
        const canExpand = !!moreRect && moreRect.width > 0 && moreRect.height > 0 &&
          moreStyle.visibility !== 'hidden' && moreStyle.display !== 'none';
        return {
          comment_id: (el.id || '').replace(/^comment-/, ''),
          is_sub: isSub,
          parent_text: parent ? normText(parent.querySelector('.content .note-text')?.innerText) : undefined,
          replyable: !!el.querySelector('.reply .reply-icon') && !ours.has(el.id),
          parent_comment_id: (parent?.id || '').replace(/^comment-/, '') || null,
          user_id: userIdOf(nameEl),
          nickname: normText(nameEl?.innerText),
          author_href: nameEl?.getAttribute('href') || null,
          text: normText(el.querySelector('.content .note-text')?.innerText),
          date: spans[0] || null,
          location: spans[1] || null,
          likes: normText(el.querySelector('.info .interactions .like-wrapper .count')?.innerText),
          can_expand: canExpand,
          reply_count: /^\d+$/.test(replyLabel || '') ? Number(replyLabel) : 0,
          is_author: /作者/.test(el.querySelector('.author-wrapper')?.innerText || ''),
          has_our_reply: ours.has(el.id),
        };
      }),
    };
  }, { limit: max, selfUserId: ctx?.selfUserId || null, expectedNoteId: params.expectedNoteId });

  if (!data) return fail('read_comments', 'commentClosed', { url: await page.url() });
  return { op: 'read_comments', ok: true, note_id: params.expectedNoteId, total: data.total, comments: data.comments };
}

async function expand_replies(page, params, ctx) {
  const commentId = String(params.comment_id || '').replace(/^comment-/, '');
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(commentId)) return fail('expand_replies', 'badParams');
  const loc = buildReplyLocators(commentId);
  const more = '.parent-comment:has(#comment-' + commentId + ') :is(.show-more,.expand-replies)';
  const subCount = () => page.evaluate((id) => {
    const main = document.getElementById('comment-' + id);
    const wrap = main?.closest('.parent-comment');
    return wrap ? wrap.querySelectorAll('.reply-container .comment-item-sub').length : 0;
  }, commentId);
  const beforeCount = await subCount();
  if (await visible(page, more)) {
    const hit = await humanClickLocator(page, {kind:'css',value:more}, profileOf(ctx, 'browse'));
    if (!hit.ok) return fail('expand_replies',hit.code);
    await interval(950,'comment.expand');
    const afterCount = await subCount();
    return { op:'expand_replies',ok:true,expanded: afterCount > beforeCount, count: afterCount };
  }
  const label = await readText(page, loc.count.value);
  if (!/^\d+$/.test(label || '')) return { op: 'expand_replies', ok: true, expanded: false, count: beforeCount };
  // 没有「展开N条回复」链接时，这个数字和回复图标同属 .reply.icon-container，
  // 点它会打开回复编辑器而不是展开子评论。只有确实还有未加载的子评论才允许点。
  if (Number(label) <= beforeCount) {
    return { op: 'expand_replies', ok: true, expanded: false, count: beforeCount };
  }

  const clicked = await humanClickLocator(page, loc.count, profileOf(ctx, 'browse'));
  if (!clicked.ok) return fail('expand_replies', clicked.code || 'clickFailed');
  // 子评论在 .parent-comment > .reply-container 里，不是评论元素的子节点
  let count = beforeCount;
  const deadline = Date.now() + 6_000;
  while (Date.now() < deadline) {
    if (await visible(page, REPLY_BAR)) {
      // 数字入口误开了回复编辑器：立即取消，不能把空编辑栏留给 close_note。
      await cancelReply(page, ctx);
      return { op: 'expand_replies', ok: true, expanded: false, count: beforeCount, code: 'expandOpenedReply' };
    }
    count = await subCount();
    if (count > beforeCount) break;
    await sleep(300);
  }
  if (count <= beforeCount && await visible(page, REPLY_BAR)) {
    await cancelReply(page, ctx);
    return { op: 'expand_replies', ok: true, expanded: false, count: beforeCount, code: 'expandOpenedReply' };
  }
  return { op: 'expand_replies', ok: true, expanded: count > beforeCount, count };
}

async function cancelReply(page, ctx) {
  if (!(await visible(page, REPLY_BAR))) return true;
  const clicked = await humanClickLocator(page, { kind: 'css', value: `${REPLY_BAR} .btn.cancel` }, profileOf(ctx, 'act'));
  if (!clicked.ok) return false;
  await interval(rint(300, 700),'comment.cancel');
  return !(await visible(page, REPLY_BAR));
}

// 只读当前回复条。不可用全页第一个同名输入框，也不能清空来源不明的草稿。
function replyEditorState({ label, quoted, text }) {
  const bars = document.querySelectorAll('.engage-bar.active');
  const root = bars[0];
  const field = root?.querySelector('#content-textarea');
  if (bars.length !== 1 || !field ||
      root.querySelector('.reply-content .reply')?.innerText !== label ||
      root.querySelector('.reply-content .content')?.innerText !== quoted) return 'changed';
  const value = field.innerText;
  if (text === '' && value !== '' && value !== '\n') return 'draft';
  if (document.activeElement !== field && !field.contains(document.activeElement)) return 'focusLost';
  if (text === '') return 'match';
  return value === text ? 'match' : !value || value === '\n' ? 'empty' : 'mismatch';
}

// 等待渲染，不重输。连续两次严格匹配后才允许进入下一步。
export async function waitReplyEditor(page, expected, dwell) {
  let last = 'empty';
  for (let i = 0; i < 12; i++) {
    const state = await page.evaluate(replyEditorState, expected);
    if (state === 'changed' || state === 'draft') return state;
    if (state === 'match' && last === 'match') return 'match';
    last = state;
    if (i===0 && dwell) await interval(dwell.ms,dwell.phase);
    else if (i < 11) await sleep(150);
  }
  return last === 'match' ? 'unstable' : last;
}

async function inputFailure(page, ctx, params, bar, reason, entered) {
  const code = reason === 'editorMissing' ? 'editorMissing' : 'valueNotStuck';
  const failure = () => fail('reply_comment', code, { reason, entered });
  if (reason === 'changed' || reason === 'draft' || ctx.mayHaveSubmitted) return failure();
  // 只有在同一账号、同一笔记上，且本次编辑器已确认退出时才允许下一条。
  const samePage = async () => {
    if (Date.now() >= params.deadline || await ctx.stopped() || (await probe(page)).risk) return false;
    return await page.evaluate(({ note, self }) => {
      const own = document.querySelector('.side-bar a[href^="/user/profile/"], .sidebar a[href^="/user/profile/"], nav a[href^="/user/profile/"], a.user.side-bar-component');
      return location.origin === 'https://www.xiaohongshu.com' && location.pathname.split('/')[2] === note &&
        own?.pathname.split('/')[3] === self;
    }, { note: params.expectedNoteId, self: params.selfUserId });
  };
  if (!await samePage()) return failure();
  const state = await page.evaluate(replyEditorState, { ...bar, text: entered ? params.text : '' });
  if (state === 'changed' || state === 'draft' || !await visible(page, REPLY_BAR) ||
      !await cancelReply(page, ctx) || !await samePage()) return failure();
  const closed = await page.evaluate(() => !document.querySelector('.engage-bar.active') &&
    ![...document.querySelectorAll('.engage-bar #content-textarea')].some(el => el.innerText.trim()));
  return { ...failure(), canceled: closed };
}

// 整个函数传给浏览器。只取选中的评论及当前账号的回复，原文与核对用的规范化文本分开。
export function readReplySnapshot({ commentId, selfUserId }) {
  const node = document.getElementById('comment-' + commentId);
  const note_id = location.pathname.match(/^\/(?:explore|search_result(?:_ai)?)\/([0-9a-f]{24})\/?$/)?.[1];
  if (!node || !note_id) return null;
  const textOf = el => {
    const content = el.querySelector('.content .note-text');
    if (!content) return '';
    if (!content.querySelector('img[alt], br')) {
      return content.querySelector('div, p') ? content.innerText : content.textContent ?? '';
    }
    const copy = content.cloneNode(true);
    for (const img of copy.querySelectorAll('img[alt]')) img.replaceWith(img.alt);
    for (const br of copy.querySelectorAll('br')) br.replaceWith('\n');
    return copy.textContent ?? '';
  };
  const uid = el => el?.getAttribute('data-user-id') || el?.getAttribute('href')?.match(/^\/user\/profile\/([\w-]+)\/?(?:[?#]|$)/)?.[1];
  const author = node.querySelector('.author .name');
  const group = node.closest('.parent-comment') || node;
  const main = node.classList.contains('comment-item-sub') ? group.querySelector('.comment-item:not(.comment-item-sub)') : null;
  const replies = [];
  for (const sub of group.querySelectorAll('.reply-container .comment-item-sub')) {
    if (!selfUserId || uid(sub.querySelector('.author .name')) !== selfUserId) continue;
    const id = sub.id?.replace(/^comment-/, '');
    const reference=sub.querySelector('[data-reply-to-comment-id],[data-target-comment-id]');
    const reply_to=(sub.getAttribute?.('data-reply-to-comment-id') || sub.getAttribute?.('data-target-comment-id') ||
      reference?.getAttribute?.('data-reply-to-comment-id') || reference?.getAttribute?.('data-target-comment-id'))?.replace(/^comment-/, '');
    if (id) replies.push({ comment_id: id, text: textOf(sub), ...(reply_to && {reply_to}) });
  }
  return {
    note_id, note_title: document.querySelector('#noteContainer .title')?.innerText ?? '',
    target: {
      comment_id: commentId, user_id: uid(author) || null, nickname: author?.innerText?.trim() || '',
      parent_comment_id: main?.id?.replace(/^comment-/, '') || null, comment_text: textOf(node),
      parent_text: main?.querySelector?.('.content .note-text')?.innerText,
      comment_date_text: node.querySelector('.info .date span')?.innerText?.trim() || null,
    },
    replies,
  };
}

export function newReply(before, after, text) {
  if (!after || after.note_id !== before.note_id || after.target.comment_id !== before.target.comment_id
      || after.target.parent_comment_id !== before.target.parent_comment_id
      || after.target.user_id !== before.target.user_id || after.target.comment_text !== before.target.comment_text) return null;
  const old = new Set(before.replies.map(r => r.comment_id));
  const matches = after.replies.filter(r => !old.has(r.comment_id) && norm(r.text) === norm(text));
  if (matches.length !== 1) return null;
  const hit=matches[0];
  // 子评论仅靠同一讨论串无法区别兄弟楼层。
  if (hit.reply_to) return hit.reply_to===before.target.comment_id ? hit : null;
  return before.target.parent_comment_id ? null : hit;
}

async function reply_comment(page, params, ctx) {
  const commentId = String(params.comment_id || '').replace(/^comment-/, '');
  const text = String(params.text || '').trim();
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(commentId) || !text || /[\r\n]/.test(text))
    return fail('reply_comment', 'badParams');

  const loc = buildReplyLocators(commentId);
  const target = await resolve(page, { kind: 'css', value: loc.comment });
  if (target.code !== 'ok') return fail('reply_comment', 'notFound', { detail: target.code });
  if (params.armed && ctx.comments) {
    const proof=await page.evaluate(mutualLogin,params.selfUserId);
    if(proof.code) return fail('reply_comment',proof.code);
  }
  const snapshot = () => page.evaluate(readReplySnapshot, { commentId, selfUserId: params.selfUserId });
  const before = await snapshot();
  const mismatch = detail => fail('reply_comment', 'targetMismatch', { detail });
  if (!before) return mismatch('打开编辑器前无法读取原评论');
  if (params.armed) {
    if (!params.selfUserId || before.note_id !== params.expectedNoteId) return mismatch('当前账号标识缺失或笔记已变化');
    if (!before.target.user_id || before.target.user_id === params.selfUserId) return mismatch('评论用户缺失或为本人');
    if (before.target.user_id !== params.expectedUserId) return mismatch('评论用户与选定用户不一致');
    if (before.target.parent_comment_id !== params.expectedParent ||
        params.expectedParent && norm(before.target.parent_text).slice(0,1500)!==norm(params.expectedParentText)) return mismatch('原评论的上级评论已变化');
    if (norm(before.target.comment_text) !== norm(params.expectedText)) return mismatch('原评论文字已变化');
    if (before.target.user_id === ctx.state?.opened?.author) return mismatch('评论用户为笔记作者');
    if (before.replies.some(r=>!before.target.parent_comment_id || r.reply_to===commentId)) return mismatch('该主评论下已有本账号的回复');
  }
  const targetText = before.target.comment_text;
  if (!targetText.trim()) return fail('reply_comment', 'notFound', { reason: 'emptyComment' });

  const nickname = before.target.nickname;
  if (!nickname || (params.nickname && norm(params.nickname) !== norm(nickname))) return mismatch('目标昵称缺失或已变化');

  // 像人一样先看一眼这条评论，再移到回复图标
  await humanMove(page, { x: target.rect.x, y: target.rect.y }, profileOf(ctx, 'act'));
  await interval(rint(200, 500),'comment.view');

  ctx.openingEditor = true;
  const icon = await humanClickLocator(page, loc.icon, profileOf(ctx, 'act'));
  if (!icon.ok) {
    const canceled = await cancelReply(page, ctx);
    return fail('reply_comment', 'replyIconMissing', { detail: icon.code, canceled });
  }
  if (!(await waitVisible(page, REPLY_BAR, 6_000))) {
    const p = await probe(page);
    const canceled = p.risk ? false : await cancelReply(page, ctx);
    return fail('reply_comment', riskCode(p.risk) || 'replyBarMissing', { risk: p.risk, toast: p.toast, canceled });
  }

  const bar = await page.evaluate((selector) => {
    const root = document.querySelector(selector);
    if (!root) return null;
    return {
      label: root.querySelector('.reply-content .reply')?.innerText || '',
      quoted: root.querySelector('.reply-content .content')?.innerText || '',
    };
  }, REPLY_BAR);

  if (!bar || !replyTargetMatches(bar.label, bar.quoted, nickname, targetText)) {
    const canceled = await cancelReply(page, ctx);
    return fail('reply_comment', 'targetMismatch', {
      expected: { nickname, text: targetText }, got: bar, canceled,
      detail: bar ? '编辑器显示的回复昵称或引用原文不匹配' : '回复栏已消失',
    });
  }

  const editor = await humanClickLocator(page, { kind: 'css', value: `${REPLY_BAR} ${REPLY_TEXT}` }, profileOf(ctx, 'act'));
  if (!editor.ok) return inputFailure(page, ctx, params, bar, 'editorMissing', false);
  const empty = await waitReplyEditor(page, { ...bar, text: '' },{ms:rint(300,600),phase:'comment.editor'});
  if (empty !== 'match') return inputFailure(page, ctx, params, bar, empty, false);
  if (text.length > 120) await page.keyboard.insertText(text);
  else await page.keyboard.type(text, { delay: rint(50, 110) });

  const typed = await waitReplyEditor(page, { ...bar, text },params.armed===true?{ms:rint(1000,3000),phase:'comment.input'}:undefined);
  if (typed !== 'match') return inputFailure(page, ctx, params, bar, typed, true);

  if (params.armed !== true) {
    const canceled = await cancelReply(page, ctx);
    return {
      op: 'reply_comment', ok: true, code: 'dryRun', prepared: true, canceled,
      armed: false, target: { comment_id: commentId, nickname, text: targetText }, reply_text: text,
    };
  }

  const baseline = await snapshot();
  if (!baseline || baseline.note_id !== before.note_id || baseline.target.user_id !== before.target.user_id
      || baseline.target.comment_text !== targetText || baseline.target.nickname !== nickname) {
    const canceled = await cancelReply(page, ctx);
    return fail('reply_comment', 'targetMismatch', { canceled, detail: '输入后复核时笔记、用户、原文或昵称发生变化' });
  }
  setPhase('comment.send')
  const issue=await beforeWrite(page)
  if(issue) return fail('reply_comment',issue)
  let identityFailure;
  const confirmTarget = async point => {
    if (Date.now() >= params.deadline || await ctx.stopped()) return false;
    const current = await snapshot();
    if (!current || current.note_id !== before.note_id || current.target.user_id !== params.expectedUserId ||
        current.target.parent_comment_id !== params.expectedParent || current.target.comment_text !== targetText ||
        current.target.parent_text !== before.target.parent_text ||
        current.target.nickname !== nickname || current.replies.length !== before.replies.length) return false;
    if(ctx.comments) {
      identityFailure=(await page.evaluate(mutualLogin,params.selfUserId)).code;
      if(identityFailure || await ctx.stopped()) return false;
    }
    const ready = await page.evaluate(({ point, text, bar, self }) => {
      const active = document.querySelector('.engage-bar.active');
      const button = active?.querySelector('.btn.submit');
      const own = document.querySelector('.side-bar a[href^="/user/profile/"], .sidebar a[href^="/user/profile/"], nav a[href^="/user/profile/"], a.user.side-bar-component');
      return location.origin === 'https://www.xiaohongshu.com' && own?.pathname.split('/')[3] === self &&
        !!button?.contains(document.elementFromPoint(point.x, point.y)) &&
        active.querySelector('#content-textarea')?.innerText === text &&
        active.querySelector('.reply-content .reply')?.innerText === bar.label &&
        active.querySelector('.reply-content .content')?.innerText === bar.quoted;
    }, {point, text, bar, self:params.selfUserId});
    if (ready) ctx.mayHaveSubmitted = true;
    return ready;
  };
  const submit = await humanClickLocator(page, { kind: 'css', value: '.engage-bar.active .btn.submit' },
    {...profileOf(ctx, 'act'), beforePress: confirmTarget});
  if (!submit.ok) {
    if(ctx.mayHaveSubmitted) return fail('reply_comment','submitUnconfirmed',{needs_check:true});
    if(identityFailure) return fail('reply_comment',identityFailure,{entered:true});
    const canceled = await cancelReply(page, ctx);
    return fail('reply_comment', 'submitFailed', { detail: submit.code, canceled });
  }

  if (!(await waitGone(page, REPLY_BAR, 8_000))) {
    const p = await probe(page);
    return fail('reply_comment', 'submitUnconfirmed', { risk: p.risk, toast: p.toast, sentText: text });
  }

  // 发送后回读：先直接找，找不到再展开一次子评论，仍找不到就停止，等待人工核对
  const ourReply = async () => newReply(baseline, await snapshot().catch(() => null), text);
  let found = null;
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline && !found) {
    found = await ourReply();
    if (found) break;
    await sleep(800,'receiptPoll');
  }
  if (!found) {
    const blocked=await probe(page);
    if(blocked.risk) return fail('reply_comment','submitUnconfirmed',{risk:blocked.risk,needs_check:true});
    const countLoc = loc.count;
    const expanded=await humanClickLocator(page, countLoc, profileOf(ctx, 'browse')).catch(() => null);
    if(expanded?.ok) await interval(rint(800, 1200),'comment.expand');
    found = await ourReply();
  }
  if (!found) return fail('reply_comment', 'submitUnconfirmed', { needs_check: true });

  const posted_at = new Date().toISOString();
  const wait_after_ms = await humanDelay(profileOf(ctx, 'act'),{noWait:true});
  await (ctx.mutualNap || interval)(wait_after_ms,'comment.confirmed');
  return {
    op: 'reply_comment', ok: true, code: 'ok', posted: true,
    our_comment_id: found.comment_id, reply_to:found.reply_to, self_user_id:params.selfUserId, reply_text: found.text, posted_at, wait_after_ms,
    note_id: baseline.note_id, note_title: baseline.note_title, target: baseline.target,
  };
}

async function cancel_reply(page, params, ctx) {
  const canceled = await cancelReply(page, ctx);
  return { op: 'cancel_reply', ok: canceled, canceled, code: canceled ? 'ok' : 'cancelFailed' };
}

async function scroll(page, params, ctx) {
  const size = await page.evaluate(() => ({ w: innerWidth, h: innerHeight }));
  const by = Number(params.by) || 700;
  const steps = Math.max(1, Math.min(10, Number(params.steps) || 3));
  // 先把指针用拟人轨迹移到视口中心，再发滚轮
  await humanMove(page, { x: size.w / 2, y: size.h / 2 }, profileOf(ctx, 'browse'));
  const positions = [];
  for (let i = 0; i < steps; i += 1) {
    await page.mouse.wheel(0, by);
    await sleep(rint(250, 400));
    positions.push(await page.evaluate(() => window.scrollY));
  }
  return { op: 'scroll', ok: true, by, steps, positions };
}

async function screenshot(page, params) {
  const path = String(params.path || '');
  if (!path) return fail('screenshot', 'badParams');
  await page.screenshot({ path, ...(params.fullPage ? { fullPage: true } : {}) });
  return { op: 'screenshot', ok: true, path };
}

async function check(page, params, ctx) {
  await ctx.pace?.('account_check');
  if(ctx.reviewIdentity && params.reviewLabel && params.recheck) {
    page=(await ctx.task.pages()).find(p=>p.label===params.reviewLabel);
    if(!page) return fail('check','identityUncertain',{identityDetail:'复核页面不存在'});
    if(page.spaceId!==ctx.task.spaceId || page.openedBy==='unknown') return fail('check','SPACE_UNAVAILABLE');
  }
  let p = await probe(page);
  if(ctx.reviewIdentity && params.recheck && new URL(p.href).origin!==ORIGIN) return fail('check','wrongSite');
  // 新空间默认停在 chrome://new-tab-page，先落到发现页再判断登录/风控
  if (!/xiaohongshu\.com/.test(p.href)) {
    await page.goto(`${ORIGIN}/explore`, { timeout: 30_000, waitUntil: 'domcontentloaded' });
    await sleep(rint(800, 1500),'pageLoad');
    p = await probe(page);
  }
  if (p.risk) {
    return fail('check', riskCode(p.risk) || 'blocked', {
      risk: p.risk, href: p.href, toast: p.toast, title: p.title,
    });
  }
  if(ctx.reviewIdentity || ctx.comments && !ctx.mutual && ctx.expectedAccount) {
    if(new URL(p.href).origin!==ORIGIN) return fail('check','wrongSite');
    const proof=await page.evaluate(mutualLogin,ctx.expectedAccount);
    if(proof.code) return fail('check',proof.code,{identityDetail:'check · 导航账号数 '+proof.count});
    return {op:'check',ok:true,loggedIn:true,self_user_id:ctx.expectedAccount,risk:null,href:p.href};
  }
  if (ctx.mutual && !p.hasProfileLink) return fail('check','identityUncertain');
  if (!p.hasProfileLink) {
    return fail('check', 'loginRequired', { href: p.href, title: p.title });
  }
  const self = await readSelf(page, ctx);
  const selfName = self?.name ?? null;
  if (selfName) ctx.selfName = selfName;
  return { op: 'check', ok: true, loggedIn: true, selfName, self_user_id: self?.id ?? null, risk: null, href: p.href };
}

// 从评论作者头像进入主页；已关注仅接续本单已确认新增关注的待发首信，其他跳过。未关注先关注并回读确认，再从「发消息」入口打开一对一会话。
// 不发评论，也不清理任何既有草稿。提交后必须同时回读到新增消息与刷新后的持久回执。
// 主页标题可能先于登录身份出现，等待侧边栏加载后再核对账号。
export async function waitForSameAccount(target, self, { attempts = 48, intervalMs = 250 } = {}) {
  for (let i = 0; i < attempts; i++) {
    try {
      if (await target.evaluate((id) => {
        const links = [...document.querySelectorAll('a[href^="/user/profile/"]')];
        const me = links.find(a => a.closest('.side-bar,.sidebar,nav,.user.side-bar-component'))
          || links.find(a => a.innerText?.trim() === '我' && !a.closest('.note-item,.comment-item,#noteContainer'));
        return me?.pathname?.replace(/\/$/, '') === '/user/profile/' + id;
      }, self)) return true;
    } catch { /* the document can be between navigations while the profile loads */ }
    if (i + 1 < attempts) await sleep(intervalMs);
  }
  return false;
}

// 只等待证据不足的情况，明确不符、工作空间变化或平台风险不能用后续成功覆盖。
export async function commentLogin(target, self, ctx, attempts=48, intervalMs=250) {
  if(target.spaceId!==ctx.task.spaceId || target.openedBy==='unknown') return {code:'SPACE_UNAVAILABLE'};
  let proof;
  for(let i=0;i<attempts;i++) {
    if(await ctx.stopped()) return {code:'stopped'};
    try {
      const view=await probe(target,true);
      if(new URL(view.href).origin!==ORIGIN) return {code:'wrongSite'};
      if(view.risk && view.risk!=='network') return {code:riskCode(view.risk)||'blocked',risk:view.risk};
      proof=view.risk ? undefined : await target.evaluate(mutualLogin,self);
      if(proof && proof.code!=='identityUncertain') return proof;
    } catch { proof=undefined; }
    if(i+1<attempts) await sleep(intervalMs);
  }
  return {code:'identityUncertain',count:proof?.count};
}

async function dm_comment_user(page, params, ctx) {
  const op = 'dm_comment_user';
  const mode=params.mode;
  const readonly=['inspect','diagnostic','prepare','review','release','relation'].includes(mode);
  if(!readonly && !['follow','send'].includes(mode)) return fail(op,'badParams');
  const commentId = String(params.comment_id || '').replace(/^comment-/, '');
  const text = String(params.text || '').trim();
  const expectedUser = String(params.expectedUserId || '');
  const self = String(params.selfUserId || '');
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(commentId) || !/^[a-zA-Z0-9_-]{1,128}$/.test(expectedUser) ||
      !/^[a-zA-Z0-9_-]{1,128}$/.test(self) || (mode==='send' && (!text || text.length > 300 || /[\r\n]/.test(text))) ||
      (!readonly && params.armed !== true) || !params.expectedNoteId ||
      typeof params.expectedText !== 'string' || typeof params.nickname !== 'string')
    return fail(op, 'badParams');

  let home = null, chat = null, submitted = false;
  const skip = (reason, extra = {}) => ({ op, ok: true, target:expectedUser, sent: false, skip: reason, code: reason, beforeSubmit: true, ...extra });
  const failure = (code, extra = {}) => fail(op, code, {beforeSubmit:!submitted,mayHaveSubmitted:submitted,...extra});
  const sameTarget = now => now && now.note_id === params.expectedNoteId &&
    now.target.user_id === expectedUser && now.target.user_id !== self &&
    now.target.user_id !== ctx.state?.opened?.author &&
    (params.expectedParent == null
      ? now.target.parent_comment_id == null
      : now.target.parent_comment_id === params.expectedParent && (!params.expectedParentText ||
        norm(now.target.parent_text).slice(0,1500)===norm(params.expectedParentText))) &&
    norm(now.target.comment_text) === norm(params.expectedText) &&
    norm(now.target.nickname) === norm(params.nickname);
  let stage='commentRead';
  const sameAccount = async (target,press=false) => {
    if(!ctx.reviewIdentity) return waitForSameAccount(target,self);
    if(target.spaceId!==ctx.task.spaceId || target.openedBy==='unknown') throw Error('SPACE_UNAVAILABLE');
    if(!ctx.selfUserId) throw Error('identityUncertain');
    if(ctx.selfUserId!==self || self!==ctx.expectedAccount) throw Error('accountMismatch');
    if(!press) {
      const view=await probe(target,true);
      if(new URL(view.href).origin!==ORIGIN) throw Error('wrongSite');
      if(view.risk) throw Error(riskCode(view.risk)||'blocked');
      return true;
    }
    const proof=await commentLogin(target,self,ctx);
    if(proof.code) throw Object.assign(Error(proof.code),{loginProof:proof});
    return true;
  };
  try {
    if (await ctx.stopped()) return failure('stopped', { stop: true });
    if (Date.now() >= params.deadline) return failure('expired');
    let before;
    if(!ctx.reviewIdentity || !['review','release','relation'].includes(mode)) {
      before = await page.evaluate(readReplySnapshot, { commentId, selfUserId: self });
      if (!before) return skip('commentMissing');
      if (!sameTarget(before)) return skip('targetChanged');
    }
    stage='profileOpen';

    // 仅复用本轮、同笔记与原评论的页面，不按昵称或当前活动标签找人。
    const key=[params.expectedNoteId,commentId,expectedUser].join(':');
    const sessions=ctx.state.commentSessions??={};
    const session=sessions[key]??={};
    if(ctx.reviewIdentity && (session.home || session.chat || params.homeLabel || params.chatLabel)) {
      const pages=await ctx.task.pages();
      const trusted=p=>p && p.spaceId===ctx.task.spaceId && p.openedBy!=='unknown' && /^p\d+$/.test(p.label);
      const byLabel=new Map(pages.map(p=>[p.label,p]));
      const primary=byLabel.get('p1');
      if(!pages.every(trusted) || byLabel.size!==pages.length || !primary || page.label!=='p1' || !trusted(page) ||
         ctx.state.spaceId && ctx.state.spaceId!==ctx.task.spaceId) return failure('SPACE_UNAVAILABLE');
      const labels=[session.home || params.homeLabel,session.chat || params.chatLabel].filter(Boolean);
      if(labels.some(label=>label==='p1'||!/^p\d+$/.test(label)) || new Set(labels).size!==labels.length ||
         session.home && params.homeLabel && session.home!==params.homeLabel ||
         session.chat && params.chatLabel && session.chat!==params.chatLabel) return failure('SPACE_UNAVAILABLE');
      if(labels.some(label=>!byLabel.has(label))) {
        if(!readonly) return skip('pageMissing');
        if(!ctx.state.spaceId || !primary.openedBy || primary.openedBy!==page.openedBy ||
          page.targetId && primary.targetId!==page.targetId)return failure('SPACE_UNAVAILABLE');
        if(new URL(await primary.url()).origin!==ORIGIN) return failure('wrongSite');
        // 同一组的其余标签必须仍指向原用户，不能把换人或接管误作丢页。
        const h=byLabel.get(session.home||params.homeLabel),c=byLabel.get(session.chat||params.chatLabel);
        if(h) {
          const u=new URL(await h.url());
          if(u.origin!==ORIGIN)return failure('wrongSite');
          if(u.pathname.replace(/\/$/,'')!=='/user/profile/'+expectedUser)return failure('targetMismatch');
        }
        if(c) {
          if(new URL(await c.url()).origin!==ORIGIN)return failure('wrongSite');
          if(!(await c.evaluate(readMutualChat,{target:expectedUser,action:'inspect'})).matched)return failure('targetMismatch');
        }
        if(!h) delete session.home;
        if(!c) delete session.chat;
        if(!h && !c) delete sessions[key];
        return skip('pageMissing',{sessionGone:true,noteId:params.expectedNoteId});
      }
      if(params.homeLabel && !session.home || params.chatLabel && !session.chat)return failure('SPACE_UNAVAILABLE');
    }
    const owned=async label=>{
      const p=(await ctx.task.pages()).find(p=>p.label===label);
      if (!p) throw Error('pageMissing');
      if (p.label==='p1' || p.spaceId!==ctx.task.spaceId || p.openedBy==='unknown') return null;
      return p;
    };
    if (session.home) {
      home=await owned(session.home);
      if (!home) return failure('SPACE_UNAVAILABLE');
    } else {
    if (mode==='review'||mode==='release'||mode==='relation') return skip('noSession');
    const anchor = await page.evaluate(({ commentId, expectedUser }) => {
      const root = document.getElementById('comment-' + commentId);
      const links = [...(root?.querySelectorAll('.avatar a[href*="/user/profile/"]') || [])];
      if (links.length !== 1) return null;
      const link = links[0];
      let url;
      try { url = new URL(link.href); } catch { return null; }
      return url.origin === 'https://www.xiaohongshu.com' &&
        url.pathname.replace(/\/$/, '') === '/user/profile/' + expectedUser &&
        link.getAttribute('data-user-id') === expectedUser && link.target === '_blank'
        ? { href: link.href } : null;
    }, { commentId, expectedUser });
    if (!anchor) return skip('profileLinkMissing');

    if(ctx.reviewIdentity) await checkPageRoom(ctx.task);
    await ctx.pace?.('commenter_open');
    const profilePopup = page.waitForEvent('popup', { timeout: 12_000 }).catch(() => null);
    const clicked = await humanClickLocator(page, {
      kind: 'css', value: `#comment-${commentId} .avatar a[href*="/user/profile/"]`,
    }, {
      ...profileOf(ctx, 'browse'),
      beforePress: async point => {
        if (await ctx.stopped()) return false;
        const now = await page.evaluate(readReplySnapshot, { commentId, selfUserId: self });
        if (!sameTarget(now)) return false;
        return page.evaluate(({ point, commentId, expectedUser }) => {
          if (location.origin !== 'https://www.xiaohongshu.com') return false;
          const root = document.getElementById('comment-' + commentId);
          const link = root?.querySelector('.avatar a[href*="/user/profile/"]');
          if (!link) return false;
          let url;
          try { url = new URL(link.href); } catch { return false; }
          if (url.pathname.replace(/\/$/, '') !== '/user/profile/' + expectedUser) return false;
          const hit = document.elementFromPoint(point.x, point.y);
          return !!hit && (link.contains(hit) || link.closest('.avatar')?.contains(hit));
        }, { point, commentId, expectedUser });
      },
    });
    if (!clicked.ok) {
      const unused=await profilePopup;
      if(await cleanPage(unused,ctx.task).catch(()=>false)) await unused.close().catch(()=>{});
      return skip(clicked.code === 'targetChanged' ? 'targetChanged' : 'profileLinkMissing', { detail: clicked.code });
    }
    home = await profilePopup;
    if (!home) throw Error('profileOpenFailed');
    if (home.spaceId !== ctx.task.spaceId || home.openedBy === 'unknown') return failure('SPACE_UNAVAILABLE');
    session.home=home.label;
    }
    stage='profileRead';
    await home.waitForURL(new RegExp('/user/profile/' + expectedUser + '/?(?:[?#]|$)'), { timeout: 12_000 }).catch(() => {});
    let homeUrl;
    try { homeUrl = new URL(await home.url()); } catch { homeUrl = null; }
    if(homeUrl && homeUrl.origin!==ORIGIN)return failure('wrongSite');
    if (!homeUrl || homeUrl.pathname.replace(/\/$/, '') !== '/user/profile/' + expectedUser)
      return failure('targetMismatch');
    await home.waitForSelector('.user-page-header, .user-info', { state: 'visible', timeout: 12_000 }).catch(() => {});
    let blocked = await probe(home);
    if (blocked.risk) return failure(riskCode(blocked.risk) || 'blocked', { risk: blocked.risk, toast: blocked.toast });
    if (!(await sameAccount(home))) return failure('accountMismatch');
    let profile = await home.evaluate(readMutualHome, { target: expectedUser, action: 'comment_dm' });
    if (!profile.ok) return failure('SITE_CHANGED');
    const followPolicy = commentDmFollowPolicy(profile);
    if (session.chat) {
      chat=await owned(session.chat);
      if (!chat || chat.label===home.label) return failure('SPACE_UNAVAILABLE');
      if(new URL(await chat.url()).origin!==ORIGIN)return failure('wrongSite');
    }
    if(mode==='inspect'||mode==='relation') return {ok:true,target:expectedUser,after:profile.relation,policy:followPolicy,
      label:home.label,chatLabel:chat?.label};
    if(mode==='release') {
      if(chat) {
        const view=await chat.evaluate(readMutualChat,{target:expectedUser,action:'inspect'});
        if(!view.matched || view.draft || !(await sameAccount(chat))) return skip('reviewRequired');
        await ctx.pace?.('message_close');
        if(await ctx.stopped()) return failure('stopped',{stop:true});
        const last=await chat.evaluate(readMutualChat,{target:expectedUser,action:'inspect'});
        if(!last.matched || last.draft || !(await sameAccount(chat))) return skip('reviewRequired');
        await chat.close();
        delete session.chat;
      }
      await ctx.pace?.('profile_close');
      if(await ctx.stopped()) return failure('stopped',{stop:true});
      if(!await sameAccount(home) || !(await home.evaluate(readMutualHome,{target:expectedUser})).ok ||
          !await cleanPage(home,ctx.task)) return skip('reviewRequired');
      await home.close();
      delete sessions[key];
      return {ok:true,target:expectedUser,closed:true};
    }
    if(mode==='follow') {
    if (followPolicy === 'siteChanged') return failure('SITE_CHANGED');
    if (followPolicy !== 'follow') return skip(followPolicy);
    if (await ctx.stopped()) return failure('stopped', { stop: true });

    const follow = await home.evaluate(readMutualHome, { target: expectedUser, action: 'follow' });
    if (!follow.ok) return failure('SITE_CHANGED');
    if (follow.relation === 'followed') return skip('alreadyFollowed');
    if (follow.relation !== 'unfollowed') return skip('followStateUnknown');
    if (!follow.loc) return skip('followButtonMissing');
    await ctx.pace?.('follow');
    const followed = await humanClickLocator(home, follow.loc, {
      ...profileOf(ctx, 'browse'),
      beforePress: async point => {
        const issue=await beforeWrite(home);
        if(issue) throw Error(issue);
        if (await ctx.stopped() || !(await sameAccount(home,true))) return false;
        const now = await home.evaluate(readMutualHome, { target: expectedUser, action: 'follow', point });
        submitted=!!now.loc && now.loc.value === follow.loc.value && now.loc.nth === follow.loc.nth;
        return submitted;
      },
    });
    if (!followed.ok) return failure('followFailed', { detail: followed.code });
    let followedState = null;
    for (let i = 0; i < 20; i++) {
      if (await ctx.stopped()) return failure('stopped', { stop: true });
      followedState = await home.evaluate(readMutualHome, { target: expectedUser });
      if (followedState.relation === 'followed') break;
      await sleep(300);
    }
    if (!followedState?.ok) return failure('SITE_CHANGED');
    if (followedState.relation !== 'followed') return failure('followUnconfirmed');
    blocked = await probe(home);
    if (blocked.risk) return failure(riskCode(blocked.risk) || 'blocked', { risk: blocked.risk, toast: blocked.toast });
    if (!(await sameAccount(home))) return failure('accountMismatch');
    return {ok:true,target:expectedUser,after:'followed'};
    }
    if(mode==='review' && !chat) return skip('noSession');
    if(mode==='send' && profile.relation!=='followed') return skip('relationChanged');
    if(mode==='send' && !profile.loc) return skip('no_entry');
    if(!chat) {
    profile = await home.evaluate(readMutualHome, { target: expectedUser, action: 'comment_dm' });
    const afterFollow = commentDmAfterFollowPolicy(profile);
    if (afterFollow === 'siteChanged') return failure('SITE_CHANGED');
    if(mode==='diagnostic') {
      if(commentDmFollowPolicy(profile)!=='follow' && afterFollow!=='send') return skip('no_entry');
    } else if (afterFollow !== 'send') return skip(afterFollow, { followed: true });

    stage='chatOpen';
    if(ctx.reviewIdentity) await checkPageRoom(ctx.task);
    await ctx.pace?.('message_open');
    const chatPopup = home.waitForEvent('popup', { timeout: 12_000 }).catch(() => null);
    const opened = await humanClickLocator(home, profile.loc, {
      ...profileOf(ctx, 'browse'),
      beforePress: async point => {
        if (await ctx.stopped() || !(await sameAccount(home))) return false;
        const now = await home.evaluate(readMutualHome, { target: expectedUser, action: 'comment_dm', point });
        return !!now.loc && now.loc.value === profile.loc.value && now.loc.nth === profile.loc.nth;
      },
    });
    if (!opened.ok) {
      const unused=await chatPopup;
      if(await cleanPage(unused,ctx.task).catch(()=>false)) await unused.close().catch(()=>{});
      return skip('entryChanged', { detail: opened.code, followed: true });
    }
    chat = await chatPopup;
    if (!chat) throw Error('chatOpenFailed');
    if (chat.spaceId !== ctx.task.spaceId || chat.openedBy === 'unknown') return failure('SPACE_UNAVAILABLE');
    session.chat=chat.label;
    }
    stage='chatRead';
    await chat.waitForURL(/\/chat(?:\?openUid=|\/)/, { timeout: 12_000 }).catch(() => {});
    if (!(await waitVisible(chat, '.xhs-im-chat-window .xhs-im-msg-list', 12_000))) {
      const p = await probe(chat);
      return failure(riskCode(p.risk) || 'chatUnavailable', {homeLabel:home.label,...(p.risk && {risk:p.risk,toast:p.toast})});
    }
    await pause(ctx);
    blocked = await probe(chat);
    if (blocked.risk) return failure(riskCode(blocked.risk) || 'blocked', { risk: blocked.risk, toast: blocked.toast });
    if (!(await sameAccount(chat))) return failure('accountMismatch');

    const args = action => ({ target: expectedUser, account:self, track: text, action, reviewed:params.reviewed });
    const read = async action => {
      const row=await chat.evaluate(readMutualChat,args(action));
      if(row.platformAlert) throw Object.assign(Error(row.platformAlert),{code:row.platformAlert});
      return row;
    };
    if(mode==='prepare'||mode==='review'||mode==='diagnostic'){
      const view=await read('inspect');
      if(!view.matched) return skip('chatIdentityUnknown',{chatLabel:chat.label});
      if(view.peer && norm(view.peer)!==norm(params.nickname)) return skip('recipientMismatch');
      return {ok:true,target:expectedUser,opened:true,label:home.label,chatLabel:chat.label,...view};
    }
    if(mode!=='send') return failure('badParams');
    const visibleEditor=await waitVisible(chat,'.xhs-im-chat-window .xhs-im-input-bar-editor',3500);
    if(!visibleEditor) {
      const view=await read('inspect');
      return skip(view.matched?'chatReadOnly':'chatIdentityUnknown');
    }
    const editor = await read('editor');
    if (!editor.loc) return skip(editor.skip === 'history' || editor.skip === 'draft' ? editor.skip : 'unverified', { followed: true });
    if (params.nickname && norm(editor.peer) !== norm(params.nickname)) return failure('targetMismatch');
    await ctx.pace?.('message_focus');
    const focus = await humanClickLocator(chat, editor.loc, {
      ...profileOf(ctx, 'act'),
      beforePress: async point => {
        if (await ctx.stopped() || !(await sameAccount(chat))) return false;
        const now = await chat.evaluate(readMutualChat, { ...args('editor'), point });
        return !!now.loc && now.loc.value === editor.loc.value && now.loc.nth === editor.loc.nth;
      },
    });
    if (!focus.ok) return skip('editorFocusFailed', { detail: focus.code, followed: true });
    await sleep(rint(300, 600));
    const blank = await read('editor');
    if (!blank.loc || !blank.focused) return skip(blank.skip || 'editorFocusFailed', { followed: true });

    await ctx.pace?.('message_input');
    if(await ctx.stopped() || !(await sameAccount(chat,true))) return failure('stopped',{stop:true});
    const empty=await read('editor');
    if(!empty.loc || !empty.focused || empty.peer!==editor.peer) return skip(empty.skip||'editorChanged');
    await chat.keyboard.type(text, { delay: rint(50, 110) });
    await sleep(rint(...ctx.human.dwellMs.beforeSend));
    if (await ctx.stopped()) return failure('stopped', { stop: true });
    if (!(await sameAccount(chat))) return failure('accountMismatch');
    const draft = await read('draft');
    if (!draft.exact || !draft.focused) return skip(draft.skip==='history'?'historyAfterInput':'draftMismatch',{entered:true});

    await ctx.pace?.('message_send');
    if(await ctx.stopped()) return failure('stopped',{stop:true});
    stage='send';
    const blockedWrite=await beforeWrite(chat);
    if(blockedWrite) return failure(blockedWrite);
    if(!(await sameAccount(chat,true))) return failure('accountMismatch');
    const relation=await home.evaluate(readMutualHome,{target:expectedUser,action:'comment_dm'});
    if(!relation.ok || !relation.loc || relation.relation!=='followed') return skip('relationChanged',{entered:true});
    const origin=await page.evaluate(readReplySnapshot,{commentId,selfUserId:self});
    if(!sameTarget(origin)) return skip('targetChanged',{entered:true});
    const ready=await read('draft');
    if(!ready.exact || !ready.focused) return skip(ready.skip==='history'?'historyAfterInput':'draftMismatch',{entered:true});
    if(await ctx.stopped()) return failure('stopped',{stop:true});
    submitted=true;
    await chat.keyboard.press('Enter');
    await sleep(rint(...ctx.human.dwellMs.afterSend));
    const receipt=await settleXhsReceipt(
      ()=>chat.evaluate(readMutualChat,{...args('receipt'),quotaBaseline:ready.quotaBaseline}),
      async()=>await ctx.stopped()?'stopped':await pageRestriction(chat),
      Math.min(params.deadline,Date.now()+8800));
    if(receipt.blocked) return failure(receipt.blocked,{needs_check:true});
    const result={op,ok:true,followed:true,platformAlert:receipt.platformAlert,detail:receipt.receiptDetail,
      target:{comment_id:commentId,user_id:expectedUser},note_id:before.note_id,chatLabel:chat.label};
    if(receipt.rejected) return {...result,code:'recipientRejected',rejected:true,message_text:text};
    if(!receipt.confirmed) return {...result,code:'submitUnconfirmed',needs_check:true,uncertain:true};
    return {
      ...result,code:'ok',sent:true,message_id:receipt.messageId,message_text:text,
      peerFollows:['互相关注','相互关注'].includes(relation.followLabel),
      posted_at:new Date().toISOString(),note_title:before.note_title,
    };
  } catch(error) {
    if(error.loginProof) return failure(error.loginProof.code,{risk:error.loginProof.risk,
      identityDetail:mode+' · 导航账号数 '+(error.loginProof.count??'未取得')});
    if(error.code?.startsWith?.('restricted') || error.code==='greetingLimit') return failure(error.code);
    const fault=await pageFailure(ctx.task,stage,error);
    return failure(fault.code,{...fault,homeLabel:home?.label});
  }
}

async function review_comment(page,p,ctx) {
  const {comment_id:commentId,selfUserId:account,expectedUserId:target,expectedNoteId:noteId}=p;
  if(p.armed || account!==ctx.expectedAccount || account!==ctx.selfUserId) return fail('review_comment','accountMismatch');
  const read=async()=>{
    const row=await page.evaluate(readReplySnapshot,{commentId,selfUserId:account});
    if(row?.note_id!==noteId || row.target.user_id!==target || row.target.parent_comment_id!==p.expectedParent ||
      p.expectedParent && norm(row.target.parent_text).slice(0,1500)!==norm(p.expectedParentText) ||
      norm(row.target.comment_text)!==norm(p.expectedText) || norm(row.target.nickname)!==norm(p.nickname)) return;
    const hits=row.replies.filter(r=>r.text===p.expectedReply && r.comment_id!==commentId);
    if(hits.length!==1 || (hits[0].reply_to || p.expectedParent) && hits[0].reply_to!==commentId) return;
    return hits[0].comment_id;
  };
  const proof=await commentLogin(page,account,ctx);
  if(proof.code) return fail('review_comment',proof.code);
  const id=await read();
  if(!id) return {ok:true,matched:false};
  await sleep(800,'receiptStable');
  const issue=await pageRestriction(page);
  if(issue) return fail('review_comment',issue);
  if(await ctx.stopped()) return fail('review_comment','stopped');
  if(await read()!==id) return {ok:true,matched:false};
  return {ok:true,matched:true,account,noteId,commentId,target,id,text:p.expectedReply};
}

export const ACTIONS = {
  review_comment,
  inspect_comment_user:(page,params,ctx)=>dm_comment_user(page,{...params,mode:['diagnostic','prepare','review','release','relation'].includes(params.view)?params.view:'inspect',armed:false},ctx),
  open, reload, recover, search, ...navigation, read_note, read_comments,
  expand_replies, reply_comment, cancel_reply, scroll, screenshot, check, dm_comment_user, mutual_user,
};

// 导航证据不完整时冻结写入，不能从任意一个用户链接推断账号切换。
export function mutualLogin(expected) {
  const links=[...document.querySelectorAll('a[href^="/user/profile/"]')].filter(a=>
    (a.closest('.side-bar,.sidebar,nav,.user.side-bar-component') || a.innerText?.trim()==='我') &&
    !a.closest('.note-item,.comment-item,#noteContainer,.user-list-item') && a.getClientRects().length)
  const ids=new Set(links.map(a=>a.pathname.match(/^\/user\/profile\/([\w-]+)\/?$/)?.[1]).filter(Boolean))
  if(ids.size!==1) return {code:'identityUncertain',count:ids.size}
  return {code:ids.has(expected)?undefined:'accountMismatch',count:ids.size}
}

export function readMutualHome(input) {
  const {target,action,point}=typeof input==='string'?{target:input}:input;
  if (location.origin !== 'https://www.xiaohongshu.com') return {ok:false,code:'wrongSite'};
  if (location.pathname.replace(/\/$/,'') !== '/user/profile/' + target) return {ok:false,code:'targetHomeChanged'};
  const value = '.user-page-header button, .user-page-header [role="button"], .user-info button, .user-info [role="button"], '
    + '.user-info .follow-button, .user-info .follow-btn, .user-info .message-btn, .user-info .chat-btn, '
    + '.xhs-user-im-btn, '
    + '.user-page .interaction button, .user-page .interaction .follow-button, .user-page .interaction .follow-btn, '
    + '.user-page .user .interaction-container button, .user-page .user .interaction-container .follow-button, '
    + '.user-page .user .follow-btn, .user-page .user .follow-button, .user-page .user .chat-btn, '
    + '.user-page .user .interaction-container [role="button"], .user-page .user .message-btn, '
    + '.user-page .user .follow-container button, .user-page .user .follow-container .follow-button, '
    + '.user-page .user-actions button, .user-page .user-actions [role="button"]';
  const controls = [...document.querySelectorAll(value)];
  const buttons = controls.filter(el => {
    if ([...controls].some(other => other !== el && el.contains?.(other))) return false;
    const r = el.getBoundingClientRect(), style = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth
      && style.visibility !== 'hidden' && style.display !== 'none' && style.opacity!=='0';
  });
  const name=el=>(el.innerText||el.getAttribute?.('aria-label')||el.getAttribute?.('title')||'').replace(/\s+/g,'');
  const states = buttons.filter(el => /^(?:[+＋]?关注|已关注|互相关注|相互关注|回关)$/.test(name(el)));
  const relation = states.length !== 1 ? 'unknown' :
    /^(?:[+＋]?关注|回关)$/.test(name(states[0])) ? 'unfollowed' : 'followed';
  const chats=buttons.filter(el=>el.matches?.('.xhs-user-im-btn') || /^(私信|发私信|发消息)$/.test(name(el)));
  const result={ok:true,relation,followLabel:states.length===1?name(states[0]):'',entrance:chats.length===1};
  if (!action) return result;
  const bio=document.querySelector('.user-page-header .desc,.user-info .user-desc,.user-page .user .user-desc')?.innerText;
  if (/谢绝私信|请勿私信|勿扰/.test(bio||'')) return result;
  const el=action==='follow' && relation==='unfollowed'?states[0]:
    action==='chat' && relation==='followed' && chats.length===1?chats[0]:
    action==='comment_dm' && chats.length===1?chats[0]:null;
  if (!el || el.disabled || el.getAttribute?.('aria-disabled')==='true'
      || (point && !el.contains(document.elementFromPoint(point.x,point.y)))) return result;
  return {...result,loc:{kind:'css',value,nth:controls.indexOf(el),preventScroll:true}};
}

// 评论区私信只联系尚未关注的人；已关注（含互相关注）或无法确认状态时都不能先发私信。
export function commentDmFollowPolicy(profile) {
  if (!profile?.ok) return 'siteChanged';
  if (profile.relation === 'followed') return 'alreadyFollowed';
  if (profile.relation !== 'unfollowed') return 'followStateUnknown';
  if (!profile.entrance || !profile.loc) return profile.entrance ? 'unverified' : 'no_entry';
  return 'follow';
}

// 点击关注后必须回读为已关注；随后才允许重新读取发消息入口继续。
export function commentDmAfterFollowPolicy(profile) {
  if (!profile?.ok) return 'siteChanged';
  if (profile.relation !== 'followed') return 'followUnconfirmed';
  if (!profile.entrance || !profile.loc) return profile.entrance ? 'unverified' : 'no_entry';
  return 'send';
}

// Current XHS opens a private chat in its own tab (/chat?openUid=<uid>).
// Read only that tab, pin the URL to the target and require a clean composer.
// Return no message text or identifiers.
// 只复读原会话。一次稳定等待后若仍在换号或重绘，使用原反馈窗口的余量。
export async function settleXhsReceipt(read,check,deadline,delay=sleep) {
  let last='', stable=false, count=0, alert;
  const trace=[];
  do {
    const blocked=await check();
    if(blocked) return {blocked};
    const phase=stable?'receiptStable':'receiptPoll';
    const row=await feedback(read,phase);
    count++;
    alert ||= row.platformAlert;
    const id=row.confirmed && row.messageId;
    const reason=id ? (!last?'正式编号':last===id?'编号一致':'正式编号变更') : row.reason||'会话未核实';
    if(trace.length<2 || trace.at(-1)!==reason) trace.push(reason);
    const detail=()=>('回读'+count+'次 · '+(trace.length>5?[...trace.slice(0,2),'…',...trace.slice(-2)]:trace).join(' → '));
    if(row.code==='recipientRejected' && row.rejected) return {...row,platformAlert:alert,receiptDetail:detail()};
    if(id && id===last) return {...row,platformAlert:alert,receiptDetail:detail()};
    if(alert && !id || count>=60 || Date.now()>=deadline)
      return {uncertain:true,platformAlert:alert,receiptDetail:detail()};
    last=id||'';
    const first=!!id&&!stable;
    stable ||= first;
    await delay(first?rint(800,1300):300,stable?'receiptStable':'receiptPoll');
  } while(true);
}

export function readMutualChat({target,action,point,track,reviewed,account,quotaBaseline}) {
  const unknown={skip:'unverified'};
  if (location.origin!=='https://www.xiaohongshu.com') return unknown;
  let url;
  try { url=new URL(location.href); } catch { return unknown; }
  const path=url.pathname.replace(/\/$/,'');
  const openById=path==='/chat' && url.searchParams.get('openUid')===target;
  const openByPath=path.startsWith('/chat/') && path.slice('/chat/'.length)===target;
  if (!openById && !openByPath) return unknown;
  const shown=el=>{
    if (!el) return false;
    const r=el.getBoundingClientRect(), style=getComputedStyle(el);
    return r.width>0 && r.height>0 && r.bottom>0 && r.top<innerHeight && r.right>0 && r.left<innerWidth
      && style.display!=='none' && style.visibility!=='hidden' && style.opacity!=='0';
  };
  const roots=[...document.querySelectorAll('.xhs-im-chat-window')].filter(shown);
  if (roots.length!==1) return unknown;
  const root=roots[0];
  const activeConvs=[...document.querySelectorAll('.xhs-im-conv-item--active[data-conv-id]')].filter(shown);
  if (activeConvs.length!==1 || activeConvs[0].getAttribute('data-conv-id')!==target) return unknown;
  const peer=(root.querySelector('.xhs-im-chat-window__header-name')?.innerText||'').replace(/\s+/g,' ').trim();
  // 本页 URL 与唯一活动会话必须同时指向同一用户，昵称仅作展示和冲突检查。
  if (!peer && action!=='inspect') return unknown;
  const list=root.querySelector('.xhs-im-msg-list');
  if (!shown(list)) return unknown;
  const clean=s=>String(s??'').replace(/\u200b/g,'').replace(/\s+/g,' ').trim();
  const quotaAge=el=>{
    const time=el.querySelector('time,.chat-item__time,.xhs-im-msg-time');
    const stamp=el.getAttribute('data-timestamp')||el.getAttribute('data-time')||time?.getAttribute?.('datetime')||clean(time?.innerText);
    const day=ms=>new Date(ms+28800000).toISOString().slice(0,10);
    if(/^\d{10}(?:\d{3})?$/.test(stamp)) return day(Number(stamp)*(stamp.length===10?1000:1))===day(Date.now())?'today':'other';
    if(/^\d{4}-\d\d-\d\d/.test(stamp)) return stamp.slice(0,10)===day(Date.now())?'today':'other';
    return /^今天/.test(stamp)?'today':/^(昨天|前天)/.test(stamp)?'other':'unknown';
  };
  const messages=[...list.querySelectorAll('.chat-item')].map(el=>{
    const text=[...el.querySelectorAll('.xhs-im-bubble__text')].map(x=>clean(x.innerText)).join('\n').trim();
    const explicit=!!el.matches?.('[data-message-type="system"],.chat-item--system,.chat-item--notice') ||
      !!el.querySelector('.xhs-im-system-message,.chat-item__notice,[data-message-type="system"]');
    const sender=!!el.getAttribute('data-sender-id') || !!el.querySelector('.chat-item__avatar,a[href*="/user/profile/"]');
    const content=text||clean(el.innerText);
    const bubble=!!text || !!el.querySelector('.xhs-im-bubble,.chat-item__bubble,.chat-item__content--left,.chat-item__content--right,img,video,audio');
    const tip=!sender && !bubble && /^(?:对方关注或回复你之前[，,](?:只能发送1条消息|24小时内最多只能发(?:送)?1条文字消息)|我们已相互关注，开始聊天吧)[。！]?$/.test(content);
    const quota=!sender && !bubble && /^一天最多可以和\d+个未关注自己的人打招呼(?:哦)?[～~。！!]*$/.test(content) && shown(el);
    const media=!!el.querySelector('img,video,audio,[data-message-type="image"],[data-message-type="voice"]');
    const notice=!sender && !media && (explicit || tip);
    const failed='.chat-item--failed,.xhs-im-send-failed,[data-send-status="failed"]';
    const failure=el.matches?.(failed)?el:el.querySelector(failed);
    const status=failure && el.querySelector('.xhs-im-send-failed,.chat-item__send-status,[data-send-status="failed"],[role="status"]');
    const refusal=status && shown(el) && shown(failure) && shown(status) && !status.closest?.('.xhs-im-bubble__text,blockquote,[class*="quote" i]') &&
      !status.querySelector?.('.xhs-im-bubble__text,blockquote,[class*="quote" i]') &&
      /^(?:对方仅接收互关(?:用户|好友)的私信|对方拒收(?:了)?(?:你的|您的|该)?消息|(?:对方接收|[你您]与对方的|对(?:该用户|此用户|对方)发送)(?:消息|私信)(?:次数|数量)已?达到上限)(?:[，,]\s*请稍后再试)?[。！!]*$/.test(clean(status.innerText));
    return {id:el.getAttribute('data-message-id')||'', text:content,
      notice,sender,bubble,...(media && {media}),...(quota && {quota:true,age:quotaAge(el)}),
      ...(failure && {rejected:refusal?'recipientRejected':true}),
      mine:Boolean(el.querySelector('.chat-item__bubble--me, .chat-item__content--right'))};
  });
  const quotas=messages.filter(m=>m.quota && !m.mine);
  // 仅认当天的提示，或按下发送前没有、回执阶段才出现的提示。历史行不锁账号。
  const platformAlert=quotas.some(m=>m.age==='today' || (m.age==='unknown' && action==='receipt' && quotaBaseline===0))?'greetingLimit':undefined;
  if(platformAlert && action!=='receipt' && action!=='inspect') return {skip:platformAlert,platformAlert};
  if(action!=='receipt' && action!=='inspect' && quotas.length) return {skip:'history'};
  const history=reviewed ? messages.length!==reviewed.length || messages.some((m,i)=>{
    const old=reviewed[i];
    return !m.notice||m.sender||m.mine||m.media||m.rejected||!old||m.notice!==old.notice||m.id!==old.id||m.text!==old.text||m.bubble!==old.bubble;
  }) : messages.some(m=>!m.notice || m.sender || m.bubble || m.mine || m.rejected);
  const editor=root.querySelector('.xhs-im-input-bar-editor');
  if(action==='receipt') {
    const same=messages.filter(m=>m.mine && m.bubble && m.text && m.text===clean(track) && !reviewed?.some(old=>old.id===m.id));
    if(same.length===1 && same[0].rejected==='recipientRejected')
      return {matched:true,outgoing:true,code:'recipientRejected',rejected:true,skip:'对方拒收或本会话已达限',platformAlert};
    if(same.length>1) return {...unknown,platformAlert,reason:'本方同文多条'};
  }
  if (!shown(editor) || editor.getAttribute('contenteditable')!=='true' || editor.disabled || editor.readOnly ||
      editor.closest?.('[inert],[aria-disabled="true"],[aria-readonly="true"]') ||
      editor.checkVisibility?.({opacityProperty:true,visibilityProperty:true})===false) {
    if(action==='inspect') return {matched:true,peer,history,messages,platformAlert,readOnly:true,
      identitySource:'url+activeConversation',editorVisible:false,reason:'会话仅可读取，未核实可编辑输入框'};
    return {...unknown,platformAlert,reason:'编辑器未就绪'};
  }
  const text=clean(editor.innerText);
  if (action==='inspect') {
    const rect=editor.getBoundingClientRect();
    const enterReady=!!peer && !text && !history && !quotas.length &&
      root.querySelectorAll?.('.xhs-im-input-bar-editor')?.length===1 &&
      !!editor.contains?.(document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2));
    return {matched:true,peer,history,draft:text,messages,platformAlert,identitySource:'url+activeConversation',editorVisible:true,enterReady};
  }
  if (action==='editor') {
    if (history) return {skip:'history'};
    if (text) return {skip:'draft'};
    const value='.xhs-im-chat-window .xhs-im-input-bar-editor';
    const nth=[...document.querySelectorAll(value)].indexOf(editor);
    if (nth<0) return unknown;
    if (point && !editor.contains(document.elementFromPoint(point.x,point.y))) return unknown;
    return {loc:{kind:'css',value,nth,preventScroll:true},focused:document.activeElement===editor,peer,count:messages.length};
  }
  if (action==='draft') {
    if (history) return {skip:'history'};
    return {text, exact:clean(track)!=='' && text===clean(track), focused:document.activeElement===editor,quotaBaseline:quotas.length};
  }
  if (action==='receipt') {
    const miss=reason=>({...unknown,reason,platformAlert});
    if (text) return miss('输入框未清空');
    const own=messages.filter(m=>m.mine && !m.notice && !reviewed?.some(old=>old.id===m.id));
    const hits=own.filter(m=>m.bubble && m.text && m.text===clean(track));
    if(!hits.length) return miss(own.length?'本方正文不符':'无本方新增消息');
    if(hits.length!==1) return miss('本方同文多条');
    const {id,rejected}=hits[0];
    if(rejected) return miss('消息有失败标记');
    if(!id || /^(-|0+$)/.test(id)) return miss('无有效编号');
    if(/^\d{13}-/.test(id)) return miss('临时编号');
    const [a,b,key,...rest]=id.split('.');
    if(!key || /^(?:-|0+$|\d{13}-)/.test(key) || /\s/.test(key) || rest.length || !account || !((a===account && b===target)||(b===account && a===target)))
      return miss('编号未绑定双方');
    return {confirmed:true,matched:true,outgoing:true,messageId:id,platformAlert};
  }
  return unknown;
}

// Only retain the first route segment when it looks like a static page name.
// Ignore query values, fragments and the rest of the route.
export function readMutualPage(keyword) {
  const site=location.origin==='https://www.xiaohongshu.com';
  const parts=location.pathname.split('/').filter(Boolean);
  const first=parts[0]??'';
  const staticName=/^[a-z][a-z_-]{0,27}$/.test(first) && !/^[a-f]{16,}$/.test(first);
  const route=site&&staticName?first:'~';
  const param=new URL(location.href).searchParams.get('keyword');
  let matches=typeof keyword==='string' && param===keyword;
  if (param && keyword && !matches) {
    try { matches=decodeURIComponent(param)===keyword; } catch { /* malformed query */ }
  }
  const tabs=document.querySelector('#channel-container');
  const userTab=document.querySelector('#channel-container #user');
  const userActive=Boolean(document.querySelector('#channel-container #user.active'))
    || Boolean(userTab?.classList?.contains('active'))
    || Boolean(userTab?.querySelector?.('.channel-content.active'));
  return {site,route,depth:Math.min(parts.length,32),
    notes:document.querySelectorAll('section.note-item').length, users:document.querySelectorAll('.user-list-item').length,
    tab:!tabs?'none':userActive?'user':'note',
    keyword:!param?'absent':matches?'matched':'mismatch'};
}

// These page functions are self-contained. Candidate keys stay inside EGO.
export function readMutualProfile(target) {
  if (location.origin !== 'https://www.xiaohongshu.com') return {ok:false};
  if (location.pathname.replace(/\/$/,'') !== '/user/profile/' + target) return {ok:false};
  const clean = value => String(value || '').replace(/\s+/g,' ').trim();
  const root = document.querySelector('.user-info') || document.querySelector('.user-page-header') || document.querySelector('.user-page');
  const info = clean(root?.innerText).slice(0,2000);
  let nickname = clean((document.title || '').split(/\s*[-–—]\s*小红书/)[0]).slice(0,80);
  if (!nickname) nickname = clean(root?.querySelector?.('.name,.user-name,.user-nickname')?.innerText).slice(0,80);
  const notes = [...document.querySelectorAll('section.note-item')].slice(0,8)
    .map(el => clean(el.innerText).slice(0,240)).filter(Boolean);
  return {ok:true, nickname, info, notes};
}

export function readMutualList({ tab, keyword, self, confirmedEditor=false }) {
  const users = tab === 'user';
  if (location.origin !== 'https://www.xiaohongshu.com') return {ok:false,stage:'list_route'};
  const fieldSelector='input.search-input, input[placeholder*="搜索"], input[aria-label*="搜索"], header input[type="search"], input[role="searchbox"]';
  const fields=[...document.querySelectorAll('input#search-input, textarea#search-input-ai, textarea#search-input-in-feeds, '+fieldSelector)];
  if (!fields.length) fields.push(document.querySelector('#search-input') || document.querySelector(fieldSelector));
  const values=fields.filter(el=>el && (!el.getBoundingClientRect || el.getBoundingClientRect().width>0)
    && !el.closest?.('[role="dialog"],.chat-container,.message-list')).map(el=>el.value).filter(Boolean);
  const param=new URL(location.href).searchParams.get('keyword');
  let urlMatch=param===keyword;
  if (param && !urlMatch) {
    try { urlMatch=decodeURIComponent(param)===keyword; } catch { /* malformed query */ }
  }
  const path=location.pathname.replace(/\/$/,'');
  const channel=document.querySelector('#channel-container');
  // An alternate same-site address must still show the actual results surface
  // and carry the exact submitted keyword. The discovery feed never qualifies.
  const alternate=path!=='/explore' && !!channel && urlMatch && !document.querySelector('#noteContainer');
  if (path!=='/search_result' && !alternate) return {ok:false,stage:'list_route'};
  // XHS can render a collapsed field. Only a matching query AND title can replace an empty field.
  if ((param && !urlMatch) || (values.length ? !values.every(v=>v===keyword)
    : !(confirmedEditor || (urlMatch && document.title?.includes(keyword)))))
    return {ok:false,stage:'list_keyword'};
  const userTab=document.querySelector('#channel-container #user');
  const userActive=Boolean(document.querySelector('#channel-container #user.active'))
    || Boolean(userTab?.classList?.contains('active'))
    || Boolean(userTab?.querySelector?.('.channel-content.active'));
  if (userActive !== users) return {ok:false,stage:'list_tab'};
  const scope = users ? '.user-list-item' : 'section.note-item';
  const selector = users ? 'a[href*="/user/profile/"]' : 'a.author[href*="/user/profile/"]';
  const top = channel?.getBoundingClientRect()?.bottom || 0;
  const clean = s => (s || '').replace(/\s+/g,'').toLowerCase();
  const cards = [...document.querySelectorAll(scope)];
  const candidates = [];
  const seen = new Set(), skipped = [];
  for (const card of cards) {
    const a = card.querySelector(selector);
    if (!a || a.target !== '_blank') continue;
    // On the user tab the entire row is an anchor, including the follow button.
    // Restrict both the locator and the final pointer check to the avatar.
    const nested=!!a.querySelector('button,[role="button"],.follow-button,.follow-btn');
    const suffix=users && nested?' .avatar-container':'';
    const region=suffix?a.querySelector('.avatar-container'):a;
    if (!region || (nested && !suffix) || region.closest?.('button,[role="button"],.follow-button,.follow-btn')) continue;
    const rect = region.getBoundingClientRect();
    if (rect.width < 5 || rect.height < 5 || rect.left < 0 || rect.right > innerWidth
      || rect.top < top || rect.bottom > innerHeight) continue;
    const hit = document.elementFromPoint(rect.left + rect.width/2, rect.top + rect.height/2);
    if (!hit || !region.contains(hit) || !a.contains(hit) || hit.closest?.('button,[role="button"],.follow-button,.follow-btn')) continue;
    const url = new URL(a.href);
    const id = url.pathname.match(/^\/user\/profile\/([a-zA-Z0-9_-]+)\/?$/)?.[1];
    if (url.origin !== location.origin || !id || seen.has(id)) continue;
    seen.add(id);
    const visible = clean(card.innerText);
    if (id === self || /谢绝私信|请勿私信|勿扰/.test(visible)) {
      skipped.push(id);
      continue;
    }
    // A card can be virtualized between observing it and moving the pointer.
    // nth disambiguates two notes by the same author. Recheck the href at mouse-down.
    const href = a.getAttribute('href');
    const value = scope + ' ' + selector + '[href=' + JSON.stringify(href) + ']'+suffix;
    const nth = [...document.querySelectorAll(value)].indexOf(region);
    // 仅返回卡片可见原文。关注关系最终仍在目标主页核实。
    const text=(card.innerText||'').trim().slice(0,400);
    const labels=users?[...new Set([...card.querySelectorAll('button,[role="button"],.follow-button,.follow-btn')]
      .filter(el=>{
        const r=el.getBoundingClientRect(),s=getComputedStyle(el);
        return r.width>0 && r.height>0 && r.top>=top && r.bottom<=innerHeight && r.left>=0 && r.right<=innerWidth &&
          s.display!=='none' && s.visibility!=='hidden' && s.opacity!=='0';
      }).map(el=>(el.innerText||'').trim()).filter(s=>/^(?:[+＋]?\s*关注|已关注|互相关注|相互关注|回关)$/.test(s)))]:[];
    candidates.push({id,value,nth,text,followLabel:labels.length===1?labels[0]:undefined});
  }
  const end = /没有更多|已经到底|到底了|暂无相关|没有找到相关|(?:^|\n)\s*-?\s*THE END\s*-?\s*(?:$|\n)/i.test(document.body.innerText.slice(-250));
  const bottom = scrollY + innerHeight >= document.scrollingElement.scrollHeight - 2;
  if (!cards.length && !end) return {ok:false,stage:'list_cards'};
  return { ok:cards.length > 0 || end, candidates, skipped, end:end && bottom, y:scrollY };
}

// Mutual actions stay outside ACTIONS, the comment op table.
export async function previewMutual(page, cfg, ctx) {
  const timing = [];
  const stats = { visited:0, eligible:0, followed:0, unknown:0, entrances:0, skipped:0 };
  let stage = 'login', last = performance.now();
  const measured = async (action, fn) => {
    const start = performance.now();
    try { return await fn(); }
    finally {
      const end = performance.now();
      timing.push({action, gap:Math.round(start-last), duration:Math.round(end-start),endedAt:Date.now()});
      last = end;
    }
  };
  let pageEvidence;
  const capturePage=async()=>{
    const view=await page.evaluate(readMutualPage,cfg.keyword).catch(()=>null);
    if (!view?.route) return;
    const control=await page.evaluate(readSearchControl).catch(()=>null);
    pageEvidence={...view,search:control?.kind??control?.stage};
  };
  let identityDetail, maySubmit=false, opening;
  const stop = (code, detail) => ({
    ok:false, code, stage, timing,...stats,identityDetail,
    ...(['message','follow_home'].includes(cfg.op) && !maySubmit ? {beforeSubmit:true} : {}),
    ...(detail ? {detail} : {}),
    ...(pageEvidence?{page:pageEvidence}:{}),
  });
  const risk = value => value?.startsWith('restricted') || value==='greetingLimit' ? value : ({login:'LOGIN_EXPIRED',captcha:'RISK_CONTROL',rate:'RATE_LIMITED',
    network:'NETWORK_ERROR'})[value] || 'SITE_CHANGED';
  const day = new Intl.DateTimeFormat('sv-SE', { timeZone:'Asia/Shanghai' });
  const current = async () => {
    if (day.format() !== cfg.date) throw Error('day');
    if (await ctx.stopped()) throw Error('stopped');
  };
  const verify = async (p,login=false) => {
    await current();
    if(p.spaceId!==ctx.task.spaceId||p.openedBy==='unknown') return 'SPACE_UNAVAILABLE';
    if(ctx.mutual && !login) {
      const restriction=await pageRestriction(p);
      if(restriction) return restriction;
    }
    if(login && ctx.mutual) {
      const restriction=await checkRestrictions(ctx.task);
      if(restriction) return restriction;
    }
    const view = await probe(p,true);
    if (new URL(view.href).origin !== ORIGIN) return await targetPageIssue(ctx.task,p,view.href,ORIGIN)||'wrongSite';
    if (view.risk) return risk(view.risk);
    if(login) {
      const proof=await p.evaluate(mutualLogin,ctx.expectedAccount);
      identityDetail=stage+' · 导航账号数 '+proof.count;
      return proof.code;
    }
  };
  try {
    await current();
    if (!ctx.human?.profiles?.browse) return stop('EXECUTOR_ERROR');
    if (cfg.op === 'check') {
      if(cfg.reviewLabel && cfg.identity===ctx.expectedAccount) {
        const p=(await ctx.task.pages()).find(p=>p.label===cfg.reviewLabel);
        if(!p) return stop('identityUncertain');
        await ctx.pace?.('account_check');
        const code=await verify(p,true);
        return code?stop(code):{ok:true,identity:ctx.expectedAccount,spaceId:ctx.task.spaceId,timing};
      }
      const result = await measured('check', () => check(page,{},ctx));
      if (!result.ok) return stop(result.code==='identityUncertain'?'identityUncertain':
        result.code === 'loginRequired' ? 'LOGIN_EXPIRED' : risk(result.risk));
      if (!result.self_user_id || !result.selfName) return stop('identityUncertain');
      const mismatch=await verify(page,true);
      if(mismatch) return stop(mismatch);
      if(result.self_user_id!==ctx.expectedAccount) return stop('identityUncertain');
      return {ok:true,spaceId:ctx.task.spaceId,identity:result.self_user_id,timing};
    }
    const directed=cfg.directed===true;
    const live=cfg.mutualWrite===true && ['message','follow_home'].includes(cfg.op);
    if (!cfg.identity || !directed || (cfg.op!=='observe' && !cfg.keyword)) return stop('EXECUTOR_ERROR');
    const guardedClick=async (p,read,input,loc) => {
      const beforePress=async point=>{
        const writing=cfg.op==='follow_home' && input.action==='follow';
        const code=(writing && await beforeWrite(p)) || await verify(p,writing);
        if (code) throw Object.assign(Error('interrupted'),{code});
        const checked=await p.evaluate(read,{...input,point});
        if(!checked.loc || checked.loc.value!==loc.value || checked.loc.nth!==loc.nth) return false;
        await current();
        if(writing) maySubmit=true;
        return true;
      };
      return humanClickLocator(p,loc,{...ctx.human.profiles.browse,beforePress});
    };
    const ownedHome=async label=>{
      if (!label || label==='p1') return;
      const pages=await ctx.task.pages();
      const home=pages.find(p=>p.label===label);
      if (home && home.spaceId===ctx.task.spaceId && home.openedBy!=='unknown') {
        const issue=await targetPageIssue(ctx.task,home,await home.url(),ORIGIN);
        if(issue)throw Object.assign(Error('interrupted'),{code:issue});
        return home;
      }
      if(!home && pages.some(p=>p.label==='p1' && p.spaceId===ctx.task.spaceId && p.openedBy!=='unknown')) {
        if(cfg.op==='leave_home') return;
        throw Object.assign(Error('interrupted'),{code:'targetPageMissing'});
      }
      throw Object.assign(Error('interrupted'),{code:'SPACE_UNAVAILABLE'});
    };
    // 页面就绪立即返回，只有骨架屏才轮询。遇到限制保留原页。
    const loadHome=async(home,target)=>{
      const end=Date.now()+8000;
      for(;;){
        const issue=await verify(home);
        if(issue) throw Object.assign(Error('interrupted'),{code:issue});
        const state=await feedback(()=>home.evaluate(readMutualHome,{target,action:'follow'}),'pageLoad');
        if((state.ok && state.relation!=='unknown') || Date.now()>=end) return state;
        await sleep(250,'pageLoad');
      }
    };
    const followConfirmed=async(home,choice,state)=>{
      stage='follow';
      await ctx.pace?.('follow');
      const fresh=await home.evaluate(readMutualHome,choice);
      if(!fresh.loc || fresh.relation!=='unfollowed') return stop('followNotSubmitted');
      const pressed=await measured('follow',()=>guardedClick(home,readMutualHome,choice,fresh.loc));
      if (!pressed.ok) return stop('followNotSubmitted');
      stage='follow_receipt';
      const end=Date.now()+ctx.human.dwellMs.card[1];
      do {
        const blocked=await verify(home);
        if (blocked) return stop(blocked);
        const after=await feedback(()=>home.evaluate(readMutualHome,choice.target),'relationStable');
        if(after.ok && after.relation==='followed')
          return {ok:true,target:choice.target,before:state.relation,after:after.relation,timing};
        await sleep(250,'relationStable');
      } while(Date.now()<end);
      return stop('followNotConfirmed');
    };
    if(directed && cfg.op==='leave_home' && cfg.interruptedOpening)
      return await interruptedHome(ctx.task,cfg.label,cfg.target,ORIGIN,current,verify,true);
    if (directed && cfg.op==='open_home' && (cfg.fromNote || cfg.direct)) {
      if ((!cfg.direct && ctx.state.opened?.id!==cfg.fromNote) || !/^[a-zA-Z0-9_-]{1,128}$/.test(cfg.target)) return stop('noteChanged');
      const profileLink=async()=>cfg.direct ? ORIGIN+'/user/profile/'+cfg.target : await page.evaluate(({target,note})=>{
        if (!location.pathname.endsWith('/'+note)) return null;
        const links=[...document.querySelectorAll('#noteContainer a[href*="/user/profile/"]')];
        return links.find(a=>a.origin===location.origin && a.pathname.replace(/\/$/,'')==='/user/profile/'+target)?.href;
      },{target:cfg.target,note:cfg.fromNote});
      const href=await profileLink();
      if (!href) return stop('profileLinkMissing');
      await ctx.pace?.('profile_open');
      const issue=await verify(page);
      if(issue) return stop(issue);
      if((await profileLink())!==href) return stop('profileLinkMissing');
      const home=opening=await ctx.task.newPage();
      if (!home || home.spaceId!==ctx.task.spaceId || home.openedBy==='unknown' || !home.label || home.label==='p1') return stop('SPACE_UNAVAILABLE');
      try {
        await home.goto(href,{waitUntil:'domcontentloaded',timeout:30000});
      } catch(error) {
        if(/ownership|takeover|spaceUnavailable|user.?control|closed by user/i.test(error.message)) return stop('SPACE_UNAVAILABLE');
        const issue=await verify(page);
        if(issue) return stop(issue);
        if(home.spaceId!==ctx.task.spaceId || home.openedBy==='unknown') return stop('SPACE_UNAVAILABLE');
        if(transientPageRead(error))throw error;
        const url=await home.url();
        if(url==='about:blank' || url==='chrome-error://chromewebdata/') {
          await home.close().catch(()=>{});
          return stop('profileLoadFailed');
        }
        if(new URL(url).origin!==ORIGIN) return stop('wrongSite');
      }
      const blocked=await verify(home);
      if (blocked) return stop(blocked);
      const state=await loadHome(home,cfg.target);
      if (!state.ok) { await home.close(); return stop('profileUnavailable'); }
      const profile=await home.evaluate(readMutualProfile,cfg.target);
      return {ok:true,target:cfg.target,label:home.label,relation:state.relation,followLabel:state.followLabel,
        nickname:profile?.nickname||'',info:profile?.info||'',notes:profile?.notes||[],timing};
    }
    if (directed && ['follow_home','leave_home','verify_follow'].includes(cfg.op)) {
      stage='profile';
      if (!cfg.target || cfg.target===cfg.identity || (cfg.op==='follow_home'&&!live)) return stop('EXECUTOR_ERROR');
      const home=await ownedHome(cfg.label);
      if (!home && cfg.op==='leave_home' && !(await ctx.task.pages()).some(p=>p.label===cfg.label)) return {ok:true,target:cfg.target};
      if (!home) return stop('SPACE_UNAVAILABLE');
      const blocked=await verify(home);
      if (blocked) return stop(blocked);
      const choice={target:cfg.target,action:'follow'};
      const state=await home.evaluate(readMutualHome,choice);
      if (!state.ok) return stop(state.code||'targetHomeChanged');
      if (cfg.op==='verify_follow') { await sleep(1200,'relationStable'); const issue=await verify(home); if (issue) return stop(issue); }
      if (cfg.op==='verify_follow') {
        const again=await home.evaluate(readMutualHome,choice);
        if(!again.ok && again.code) return stop(again.code);
        return {ok:true,target:cfg.target,previous:state.relation,after:again.ok?again.relation:'unknown'};
      }
      if (cfg.op==='leave_home') {
        stage='return';
        await ctx.pace?.('profile_close');
        const risk=await verify(home);
        if(risk) return stop(risk);
        if(!(await home.evaluate(readMutualHome,choice)).ok) return stop('SITE_CHANGED');
        const closing=cfg.reviewOnly?await ownedHome(cfg.label):home;
        if(cfg.reviewOnly && (!closing || closing.openedBy!=='agent' || !await cleanPage(closing,ctx.task) ||
          !(await closing.evaluate(readMutualHome,choice)).ok))return {ok:true,target:cfg.target,closed:false,skip:'reviewRequired'};
        await measured('back',()=>closing.close());
        return {ok:true,target:cfg.target,timing};
      }
      if (state.relation!=='unfollowed' || !state.loc) return stop('SITE_CHANGED');
      return await followConfirmed(home,choice,state);
    }
    if ((live && cfg.op==='message') || ['open_chat','read_chat','close_chat'].includes(cfg.op)) {
      const {target,label,track}=cfg;
      stage='chat';
      if (!target || target===cfg.identity || !label || label==='p1' || (live && (!track || /[\r\n]/.test(track))))
        return stop('EXECUTOR_ERROR');
      const home=await ownedHome(label);
      if (!home) return stop('SPACE_UNAVAILABLE', 'message home missing: ' + label);
      let chat=null;
      const skip=async reason=>({ok:true,target,sent:false,skip:reason,timing,chatLabel:chat?.label});
      if (cfg.chatLabel) {
        try {chat=await ownedHome(cfg.chatLabel)}
        catch(error){
          if(error.code!=='targetPageMissing' || !['open_chat','close_chat','read_chat','message'].includes(cfg.op))throw error;
          const pages=await ctx.task.pages();
          const primary=pages.find(p=>p.label==='p1'),original=pages.find(p=>p.label===label);
          if(!primary || primary.spaceId!==ctx.task.spaceId || primary.openedBy==='unknown' || primary.openedBy!==page.openedBy)return stop('SPACE_UNAVAILABLE');
          if(!original)throw error;
          if(original.spaceId!==ctx.task.spaceId || original.openedBy!==home.openedBy)return stop('SPACE_UNAVAILABLE');
          const rootUrl=await primary.url();
          if(['about:blank','chrome-error://chromewebdata/'].includes(rootUrl))return stop('primaryNavigationPending');
          if(new URL(rootUrl).origin!==ORIGIN)return stop('wrongSite');
          const issue=await verify(original);
          if(issue)return stop(issue);
          const state=await original.evaluate(readMutualHome,{target,action:'chat'});
          if(!state.ok)return stop(state.code||'targetHomeChanged');
          const retained=pages.filter(p=>p.label===cfg.chatLabel);
          if(!retained.length)return cfg.op==='close_chat'?{ok:true,target,closed:true,alreadyClosed:true}:
            {...await skip('chatNotOpen'),alreadyClosed:true,beforeSubmit:true};
          // targetPageIssue 已重新列页并有限重读。仍在的标签只能重新核对会话，不能继续之前的写入或关页。
          chat=retained[0];
          if(retained.length!==1 || chat.spaceId!==ctx.task.spaceId || chat.openedBy!=='agent' ||
            chat.label===label || chat.label==='p1')return stop('SPACE_UNAVAILABLE');
          const url=await chat.url();
          const loading=['about:blank','chrome-error://chromewebdata/'].includes(url);
          if(!loading && new URL(url).origin!==ORIGIN)return stop('wrongSite');
          if(loading || !['read_chat','open_chat'].includes(cfg.op))
            return {...await skip('chatNavigationPending'),beforeSubmit:true,reviewOnly:true};
        }
        if(!chat || chat.label===label) return stop('SPACE_UNAVAILABLE');
        const issue=await verify(chat);
        if(issue) return stop(issue);
        const view=await chat.evaluate(readMutualChat,{target,action:'inspect',mutual:true});
        if(view.platformAlert && cfg.op!=='read_chat') return stop(view.platformAlert);
        if (!view.matched) return skip('chatIdentityUnknown');
        const closingReview=cfg.op==='close_chat' && cfg.reviewOnly===true && cfg.reviewResolved===true;
        if(view.readOnly && !closingReview && !['read_chat','open_chat'].includes(cfg.op)) return skip('chatReadOnly');
        if (cfg.op==='close_chat') {
          if(cfg.reviewOnly && chat.openedBy!=='agent')return stop('SPACE_UNAVAILABLE');
          const initialUrl=cfg.reviewOnly && await chat.url();
          if(view.draft) return skip('draft');
          await ctx.pace?.('message_close');
          const risk=await verify(chat);
          if(risk) return stop(risk);
          const again=await chat.evaluate(readMutualChat,{target,action:'inspect',mutual:true});
          if(again.platformAlert)return stop(again.platformAlert);
          if(again.readOnly && !closingReview) return skip('chatReadOnly');
          if(!again.matched || again.draft) return skip(again.draft?'draft':'chatIdentityUnknown');
          if(cfg.reviewOnly){
            const current=await ownedHome(cfg.chatLabel);
            if(!current || current.openedBy!=='agent')return stop('SPACE_UNAVAILABLE');
            if(await current.url()!==initialUrl || await cleanPage(current,ctx.task)!==true)return skip('reviewRequired');
            // 只读、隐藏或不可编辑并不代表编辑器没有草稿。
            if(await current.evaluate(()=>[...document.querySelectorAll('.xhs-im-input-bar-editor,textarea,[contenteditable=true]')]
              .every(el=>!(el.value||el.textContent||el.innerText||'').replace(/[\u200b\u200c\u200d\ufeff]/g,'').trim() &&
                !el.querySelector('img,video,audio,[data-attachment]')))!==true)return skip('draft');
            if(await ctx.stopped())return stop('STOPPED');
            const final=await current.evaluate(readMutualChat,{target,action:'inspect',mutual:true});
            if(final.platformAlert)return stop(final.platformAlert);
            if(closingReview && !final.matched && !final.draft && await current.url()===initialUrl)return skip('chatIdentityUnknown');
            if(!final.matched || final.draft || final.readOnly && !closingReview || await current.url()!==initialUrl)return skip('reviewRequired');
            chat=current;
          }
          await chat.close();
          return {ok:true,target,closed:true};
        }
        if (['read_chat','open_chat'].includes(cfg.op)) return {ok:true,target,opened:true,chatLabel:chat.label,...view};
      } else if (['read_chat','close_chat'].includes(cfg.op)) return skip('chatNotOpen');
      let blocked=await verify(home);
      if (blocked) return stop(blocked);
      const choice={target,action:'chat'};
      const state=await home.evaluate(readMutualHome,choice);
      if (!state.ok) return stop(state.code||'targetHomeChanged');
      if (state.relation!=='followed') return stop(state.relation==='unfollowed'?'followReverted':'followUnverified');
      if (!chat) {
        if (!state.loc) return await skip(state.entrance?'unverified':'no_entry');
        // Current XHS opens the chat in a fresh tab. Start listening before the
        // click so the popup cannot be missed between the click and our read.
        await ctx.pace?.('message_open');
        const fresh=await home.evaluate(readMutualHome,choice);
        if(!fresh.ok && fresh.code) return stop(fresh.code);
        if(fresh.ok && fresh.relation!=='followed') return stop(fresh.relation==='unfollowed'?'followReverted':'followUnverified');
        if(!fresh.loc||fresh.relation!=='followed') return skip('entryChanged');
        const popup=home.waitForEvent('popup',{timeout:12_000}).catch(()=>null);
        const open=await measured('chat',()=>guardedClick(home,readMutualHome,choice,fresh.loc));
        if (!open.ok) return stop('SITE_CHANGED');
        chat=await popup;
        if (!chat) return await skip('chatUnavailable');
        if (chat.spaceId!==ctx.task.spaceId) return stop('SPACE_UNAVAILABLE', 'message popup spaceId mismatch');
        if (chat.openedBy==='unknown') return stop('SPACE_UNAVAILABLE', 'message popup openedBy unknown');
      }
      if (!cfg.chatLabel && !(await waitVisible(chat,'.xhs-im-chat-window .xhs-im-input-bar-editor',12_000))) {
        const risk=await verify(chat);
        if(risk) return stop(risk);
        const view=await chat.evaluate(readMutualChat,{target,action:'inspect',mutual:true});
        if(view.platformAlert) return stop(view.platformAlert);
        if(!view.matched)return skip('chatIdentityUnknown');
        if(view.readOnly) return cfg.op==='open_chat'?
          {ok:true,opened:true,target,chatLabel:chat.label,...view}:skip('chatReadOnly');
        if(!view.editorVisible)return skip('editorUnavailable');
        // 等待结束时输入框刚渲染，继续原会话的风险、身份和控件复核，不再点击入口。
      }
      blocked=await verify(home);
      if (blocked) return stop(blocked);
      const chatRisk=await verify(chat);
      if(chatRisk) return stop(chatRisk);
      const chatArg=action=>({target,track,action,mutual:true,account:ctx.expectedAccount,reviewed:cfg.reviewed});
      const read=async action=>{
        const row=await chat.evaluate(readMutualChat,chatArg(action));
        if(row.platformAlert && action!=='receipt') throw Object.assign(Error('interrupted'),{code:row.platformAlert});
        return row;
      };
      if (cfg.op==='open_chat') {
        const view=await read('inspect');
        if(!view.matched) return skip('chatIdentityUnknown');
        return {ok:true,opened:true,target,chatLabel:chat.label,...view};
      }
      stage='editor';
      if(!cfg.resumeDraft) {
        const editor=await read('editor');
        if (!editor.loc) return await skip(editor.skip||'unverified');
        await ctx.pace?.('message_focus');
        const currentEditor=await read('editor');
        if(!currentEditor.loc) return skip(currentEditor.skip||'unverified');
        const focus=await measured('editor',()=>guardedClick(chat,readMutualChat,chatArg('editor'),currentEditor.loc));
        if (!focus.ok) return stop('SITE_CHANGED');
        blocked=await verify(chat);
        if (blocked) return stop(blocked);
        const blank=await pollReady(()=>read('editor'),v=>v.focused||!v.loc,600);
        if (!blank.loc || !blank.focused) return await skip(blank.skip||'unverified');
        stage='compose';
        await ctx.pace?.('message_input');
        blocked=await verify(chat);
        if(blocked) return stop(blocked);
        const readyEditor=await read('editor');
        if(!readyEditor.loc || !readyEditor.focused) return skip(readyEditor.skip||'editorChanged');
        await measured('compose',()=>chat.keyboard.type(track,{delay:rint(50,110)}));
        // 发送前的唯一动作间隔由 message_send 提供。
        blocked=await verify(chat);
        if (blocked) return stop(blocked);
        const draft=await pollReady(()=>read('draft'),v=>v.exact||!v.focused,1500);
        if (!draft.exact || !draft.focused) return skip(draft.skip||'draftMismatch');
      }
      stage='send';
      await ctx.pace?.('message_send');
      blocked=await beforeWrite(chat) || await verify(chat,true);
      if (blocked) return {...stop(blocked),chatLabel:chat.label};
      const relation=await home.evaluate(readMutualHome,choice);
      if(!relation.ok && relation.code) return stop(relation.code);
      if(!relation.ok || relation.relation!=='followed') return skip('followUnverified');
      const peerFollows=['互相关注','相互关注'].includes(relation.followLabel);
      const finalDraft=await read('draft');
      if (!finalDraft.exact || !finalDraft.focused) return await skip(finalDraft.skip||'draftMismatch');
      await current();
      maySubmit=true;
      await measured('send',()=>chat.keyboard.press('Enter'));
      stage='send_receipt';
      const receipt=await settleXhsReceipt(()=>chat.evaluate(readMutualChat,{...chatArg('receipt'),quotaBaseline:finalDraft.quotaBaseline}),()=>verify(chat),
        Date.now()+7500+ctx.human.dwellMs.afterSend[1]);
      if(receipt.blocked) return {...stop(receipt.blocked),chatLabel:chat.label};
      return {ok:true,target,chatLabel:chat.label,...receipt,timing,peerFollows,
        ...(receipt.confirmed && {sent:true,message_text:track})};
    }
    if (!['note','user'].includes(cfg.tab)) return stop('EXECUTOR_ERROR');
    const click = async (value, nth) => {
      await current();
      const loc = {kind:'css',value,nth,preventScroll:true};
      const beforePress = async point => {
        const issue=await verify(page);
        if(issue) throw Object.assign(Error('interrupted'),{code:issue});
        if (value.includes('header .input-box input') || value.includes('min-width-search-icon')) {
          const current=await page.evaluate(readSearchControl,{point});
          return current?.value===value && current.nth===nth;
        }
        return page.evaluate(({point,loc,target}) => {
          if (location.origin !== 'https://www.xiaohongshu.com') return false;
          const nodes = document.querySelectorAll(loc.value);
          const el = loc.nth == null ? nodes.length === 1 && nodes[0] : nodes[loc.nth];
          const hit = document.elementFromPoint(point.x,point.y);
          if (!el || !hit || !el.contains(hit)) return false;
          if (el.tagName==='INPUT') return ['search','text'].includes(el.type) && !el.disabled && !el.readOnly &&
            el.matches('input#search-input, input.search-input, input[placeholder*="搜索"], input[aria-label*="搜索"], header input[type="search"], input[role="searchbox"]');
          if (el.id === 'user') return el.innerText.trim() === '用户' && !!el.closest('#channel-container');
          if (loc.value.includes('.search-trigger')) return !el.disabled && !el.closest('form,[role="dialog"]');
          const link=el.tagName==='A'?el:el.matches('.avatar-container')?el.closest('.user-list-item a[href*="/user/profile/"]'):null;
          return !!link && (!target || link.pathname.replace(/\/$/,'')==='/user/profile/'+target) && link.target === '_blank' && link.origin === location.origin
            && /^\/user\/profile\/[a-zA-Z0-9_-]+\/?$/.test(link.pathname)
            && !hit.closest('button,[role="button"],.follow-button,.follow-btn');
        }, {point,loc,target:cfg.target});
      };
      return humanClickLocator(page,loc,{ ...ctx.human.profiles.browse,beforePress });
    };
    if (directed && cfg.op==='observe') {
      stage='identity';
      const blocked=await verify(page);
      if (blocked) return stop(blocked);
      const view=await measured('observe',async()=>{
        await capturePage();
        const search=await page.evaluate(readSearchControl);
        const layout=await page.evaluate(()=>({
          page:location.pathname==='/explore'?'explore':/^\/search_result(?:_ai)?\/?$/.test(location.pathname)?'results':'other',
          ready:document.readyState==='complete',
          width:innerWidth,height:innerHeight,
          cards:document.querySelectorAll('section.note-item').length,
          users:document.querySelectorAll('.user-list-item').length,
        }));
        return {...layout,search:search?.kind||search?.stage};
      });
      return {ok:true,view,timing,page:pageEvidence};
    }
    const openCandidate=async next=>{
      stage='link';
      if (next.nth<0) return {issue:stop('SITE_CHANGED')};
      await ctx.pace?.('profile_open');
      const issue=await verify(page);
      if(issue) return {issue:stop(issue)};
      const list=await readList();
      const fresh=list.ok && list.candidates.find(c=>c.id===next.id);
      if(!fresh || fresh.nth<0) return {issue:stop('SITE_CHANGED')};
      const popup=page.waitForEvent('popup',{timeout:12_000}).catch(()=>null);
      const pressed=await measured('profile',()=>click(fresh.value,fresh.nth));
      if (!pressed.ok) return {issue:stop('SITE_CHANGED')};
      const home=opening=await popup;
      if (!home) return {issue:stop('profilePopupMissing')};
      if (home.spaceId!==ctx.task.spaceId || home.openedBy==='unknown') return {issue:stop('SPACE_UNAVAILABLE')};
      stage='profile';
      await home.waitForURL(/\/user\/profile\//,{timeout:12_000}).catch(()=>{});
      const blocked=await verify(home);
      if (blocked) return {issue:stop(blocked)};
      return {home};
    };
    stage = 'identity';
    let problem = await verify(page);
    if (problem) return stop(problem);
    stage = 'search';
    const found = cfg.op!=='search_batch' ? {ok:true} : await search(page,{keyword:cfg.keyword, tab:cfg.tab === 'user' ? 'user' : undefined},
      {...ctx,mutual:true,previewClick:click,measured});
    if (!found.ok) {
      if (directed && !found.risk && found.code==='noResult') return {ok:true,empty:true};
      if (directed) await capturePage();
      if (found.code === 'tabMissing') stage = 'tab';
      else if (found.stage) stage = found.stage;
      else if (found.code === 'valueNotStuck') stage = 'input';
      else if (found.code === 'noResult') stage = 'results';
      else if (!found.risk) stage = 'focus';
      return stop(risk(found.risk));
    }
    const args = { keyword:cfg.keyword, tab:cfg.tab, self:cfg.identity };
    const readList=async()=>{
      const current=await page.evaluate(readSearchControl,{keyword:cfg.keyword});
      return page.evaluate(readMutualList,{...args,confirmedEditor:current?.matches===true});
    };
    if (directed) {
      stage='list_site';
      await capturePage();
      const frame=cfg.op==='search_batch'?await pollReady(readList,v=>v.ok,5000,'pageLoad'):await readList();
      if (!frame.ok) { stage=frame.stage||'list';return stop('SITE_CHANGED'); }
      if (cfg.op==='search_batch') return {ok:true,timing,page:pageEvidence};
      if (cfg.op==='scan') {
        const cards=frame.candidates.filter(c=>c.nth>=0).map(({id,text,followLabel})=>({id,text,followLabel}));
        return {ok:true,candidates:cards.map(c=>c.id),cards,end:frame.end,timing,page:pageEvidence};
      }
      if (cfg.op==='scroll_results') {
        stage='scroll';
        await ctx.pace?.('results_scroll');
        const risk=await verify(page);
        if(risk) return stop(risk);
        if(!(await readList()).ok) return stop('SITE_CHANGED');
        await measured('scroll',()=>scroll(page,{steps:1},ctx));
        await capturePage();
        const after=await readList();
        if (!after.ok) { stage=after.stage||'list'; return stop('SITE_CHANGED'); }
        return {ok:true,moved:after.y!==frame.y,timing,page:pageEvidence};
      }
      if (cfg.op!=='open_home') return stop('EXECUTOR_ERROR');
      const next=frame.candidates.find(c=>c.id===cfg.target);
      if (!next) return stop('SITE_CHANGED');
      const opened=await openCandidate(next);
      if (opened.issue) return opened.issue;
      const home=opened.home;
      if (!home.label || home.label==='p1') return stop('SPACE_UNAVAILABLE');
      const state=await loadHome(home,next.id);
      if (!state.ok) { await home.close(); return stop('profileUnavailable'); }
      const profile=await home.evaluate(readMutualProfile,next.id);
      return {ok:true,target:next.id,label:home.label,relation:state.relation,followLabel:state.followLabel,entrance:state.entrance,
        nickname:profile?.nickname||'',info:profile?.info||'',notes:profile?.notes||[],timing};
    }
    return stop('EXECUTOR_ERROR');
  } catch (error) {
    if(cfg.op==='open_home' && transientPageRead(error)){
      if(/ownership|takeover|spaceUnavailable|user.?control|closed by user/i.test(error.message))return stop('SPACE_UNAVAILABLE');
      const result=await interruptedHome(ctx.task,opening?.label,cfg.target,ORIGIN,current,verify);
      return {...stop(result.code),...result};
    }
    if (error?.message==='interrupted') return stop(error.code);
    if ((cfg.op==='check' || cfg.reviewOnly && (cfg.op==='leave_home' || cfg.op==='close_chat' && cfg.reviewResolved)) &&
        checkTransportFailure(error)) return stop('technicalTimeout');
    return stop(error?.message === 'stopped' ? 'STOPPED' : 'EXECUTOR_ERROR');
  }
}

// 小红书私信互关：用户页优先阶段复用已实测的互关页面动作。
// 只接收经本机工具核验的独立动作。
async function mutual_user(page, params, ctx) {
  const step = String(params.step || '');
  if (!['check','search_batch','scan','scroll_results','open_home','leave_home','follow_home','verify_follow','message','open_chat','read_chat','close_chat'].includes(step))
    return fail('mutual_user', 'badParams');
  const { step: _step, ...rest } = params;
  const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
  const result = await previewMutual(page, {
    ...rest,
    op: step,
    directed: true,
    mutualWrite: ctx.mutualWrite === true,
    identity: ctx.selfUserId,
    date,
  }, { ...ctx, comments: false });
  if (step === 'check' && result?.ok) return { ...result, self_user_id: result.identity };
  return result;
}
