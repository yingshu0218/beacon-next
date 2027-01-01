// 只操作当前标签页。详情层和结果页共享页面，不能用 URL 导航模拟开关。
import { cleanPrimary } from './comment-pages.js';
import { humanClickLocator, humanMove } from './human.js';

const fail = (code) => ({ ok: false, code });
import { sleep as delay, interval } from './step-clock.js';
const validId = (id) => /^[a-f0-9]{24}$/.test(id);

export function readResults({ keyword, id, checkOnly = false, reportReason = false }) {
  const url = new URL(location.href);
  // 只回传固定原因。评论私信需要区分结果页状态和单张卡片失效。
  const reject = (code) => id && !reportReason ? null : { ok: false, code };
  if (url.origin !== 'https://www.xiaohongshu.com') return reject('searchSiteChanged');
  if ([...document.querySelectorAll('#captcha,.captcha,iframe[src*="captcha"],.login-modal,.login-container')].some(el=>{
      const r=el.getBoundingClientRect(),s=getComputedStyle(el);
      return r.width>0 && r.height>0 && r.bottom>0 && r.right>0 && r.top<innerHeight && r.left<innerWidth &&
        s.display!=='none' && s.visibility!=='hidden' && s.opacity!=='0' && !el.closest('[hidden],[aria-hidden="true"],[inert]') &&
        el.checkVisibility?.({opacityProperty:true,visibilityProperty:true})!==false &&
        el.contains(document.elementFromPoint((Math.max(0,r.left)+Math.min(innerWidth,r.right))/2,
          (Math.max(0,r.top)+Math.min(innerHeight,r.bottom))/2));
    }))
    return reject('blocked');
  if (document.querySelector('#noteContainer')) return reject('searchDetailOpen');
  if (/^\/explore\/?$/.test(url.pathname)) return reject('searchStillOnExplore');
  if (!/^\/search_result(?:_ai)?\/?$/.test(url.pathname)) return reject('searchRouteChanged');
  if (document.querySelector('#channel-container #user.active')) return reject('searchUserTab');
  // URLSearchParams 已解码一层。部分 UI 搜索会再编码一层，仅在原值不匹配时多解一次。
  const words = url.searchParams.getAll('keyword');
  if (!keyword || words.length > 1) return reject('searchKeywordInvalid');
  if (words.length && words[0] !== keyword) {
    try { if (decodeURIComponent(words[0]) !== keyword) return reject('searchKeywordMismatch'); }
    catch { return reject('searchKeywordInvalid'); }
  }
  const fields = [...document.querySelectorAll('#search-input, #search-input-ai, #search-input-in-feeds')]
    .filter(el => {
      const r = el.getBoundingClientRect(), style = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && style.visibility !== 'hidden' &&
        style.display !== 'none' && style.opacity !== '0' && !el.closest('[aria-hidden="true"]');
    })
    .map(el => el.value).filter(Boolean);
  if (!words.length && !fields.length) return reject('searchKeywordMissing');
  if (fields.some(value => value !== keyword)) return reject('searchFieldMismatch');
  if (checkOnly) return { ok: true };
  const visible = (el) => {
    const r = el.getBoundingClientRect(),
      x = r.left + r.width / 2,
      y = r.top + r.height / 2;
    return r.width > 0 && r.height > 0 && el.contains(document.elementFromPoint(x, y));
  };
  const notes = [];
  const covers = [...document.querySelectorAll('section.note-item a.cover')];
  for (const [nth, cover] of covers.entries()) {
    const card = cover.closest('section.note-item');
    const note_id =
      card.getAttribute('data-note-id') ||
      cover.getAttribute('href')?.match(/\/(?:search_result(?:_ai)?|explore)\/([a-f0-9]{24})(?:[/?#]|$)/)?.[1];
    if (!note_id || !visible(cover)) continue;
    const box = cover.getBoundingClientRect();
    notes.push({
      note_id,
      nth,
      top: box.top,
      title: card.querySelector('.footer .title')?.innerText || '',
      author: card.querySelector('.footer .author .name')?.innerText || '',
    });
  }
  if (id) {
    const matches = notes.filter((n) => n.note_id === id);
    return matches.length === 1 ? matches[0] : null;
  }
  const suggestions = [
    ...document.querySelectorAll('.suggestion-list .item, .search-recommend .item, .related-search-item, .query-item'),
  ]
    .filter(visible)
    .map((el) => el.innerText.trim())
    .filter(Boolean)
    .slice(0, 15);
  return { ok: true, notes: notes.slice(0, 50), suggestions };
}

async function list_notes(page, cfg) {
  return page.evaluate(readResults, { keyword: cfg.keyword });
}

async function open_note(page, cfg, ctx) {
  if (!validId(cfg.note_id)) return fail('badParams');
  if(ctx.reviewIdentity && cfg.reuseNote) {
    const author=await page.evaluate(()=>{
      const a=document.querySelector('#noteContainer .author-wrapper a.name');
      return a?.getAttribute('data-user-id') || a?.getAttribute('href')?.match(/^\/user\/profile\/([\w-]+)/)?.[1];
    });
    if(!author || author!==cfg.expectedAuthor || author!==ctx.state.opened?.author ||
        ctx.state.opened.id!==cfg.note_id) return fail('noteChanged');
    return {ok:true,note_id:cfg.note_id,author_id:author};
  }
  const lookup = () => page.evaluate(readResults, { keyword: cfg.keyword, id: cfg.note_id, reportReason:!!(ctx.reviewIdentity || ctx.comments) });
  const card = await lookup();
  if (card?.code) return fail(card.code);
  if (!card) return fail('cardChanged');
  await ctx?.pace?.('note_open');
  let changed;
  const click = await humanClickLocator(
    page,
    { kind: 'css', value: 'section.note-item a.cover', nth: card.nth, preventScroll: true },
    {
      ...ctx.human.profiles.browse,
      beforePress: async (point) => {
        const fresh=await lookup();
        if (fresh?.nth !== card.nth) {
          if(ctx.reviewIdentity) changed=fresh?.code || 'cardChanged';
          return false;
        }
        return page.evaluate(
          ({ nth, point }) => {
            const link = document.querySelectorAll('section.note-item a.cover')[nth];
            return !!link && link.target !== '_blank' && link.contains(document.elementFromPoint(point.x, point.y));
          },
          { nth: card.nth, point },
        );
      },
    },
  );
  if (!click.ok) return fail(changed || click.code);
  await page.waitForSelector('#noteContainer', { state: 'visible', timeout: 15000 });
  await page.waitForSelector('#noteContainer .author-wrapper a.name', { state: 'visible', timeout: 8000 })
    .catch(error=>{ if (!ctx.mutual && !ctx.reviewIdentity) throw error; });
  const readDetail = () => page.evaluate(() => {
    const root = document.querySelector('#noteContainer');
    const author = root?.querySelector('.author-wrapper a.name');
    if (!root) return {};
    return {
      note_id: location.pathname.match(/^\/(?:explore|search_result(?:_ai)?)\/([a-f0-9]{24})\/?$/)?.[1],
      author_id:
        author?.getAttribute('data-user-id') || author?.getAttribute('href')?.match(/^\/user\/profile\/([\w-]+)/)?.[1],
      title: root.querySelector('.title')?.innerText,
      desc: root.querySelector('.desc')?.innerText,
    };
  });
  let detail = await readDetail();
  if ((ctx.mutual || ctx.reviewIdentity) && !detail.author_id) {
    await delay(1200);
    detail = await readDetail();
    if (!detail.author_id && detail.note_id === cfg.note_id) {
      const retainedNote={id:cfg.note_id,label:'p1'};
      if(ctx.reviewIdentity) {
        delete ctx.state.opened;
        ctx.state.closeOnly={...retainedNote,keyword:cfg.keyword};
        await ctx.saveState?.();
      } else ctx.state.opened = {id:cfg.note_id,keyword:cfg.keyword,top:card.top,sent:0};
      const closed=await close_note(page,{expectedNoteId:cfg.note_id,keyword:cfg.keyword,closeOnly:ctx.reviewIdentity},ctx)
        .catch(error=>{
          if(!ctx.reviewIdentity || !/timed? ?out|timeout/i.test(error.message)) throw error;
          return fail('closeFailed');
        });
      if(!closed.ok && (ctx.reviewIdentity || closed.code==='closeFailed'))
        return {...closed,retainedNote};
      return closed.ok ? fail('authorUnknown') : closed;
    }
  }
  if (detail.note_id !== cfg.note_id || !detail.author_id) return fail('noteChanged');
  ctx.state.opened = { id: cfg.note_id, keyword: cfg.keyword, top: card.top, author: detail.author_id, sent: 0 };
  return { ok: true, ...detail };
}

async function close_note(page, cfg, ctx) {
  const managed=ctx.mutual || ctx.reviewIdentity;
  const confirming=managed && cfg.confirmReturned;
  const old = ctx.state.closeOnly || ctx.state.opened || (confirming && ctx.state.lastClosed);
  if(ctx.state.closeOnly && (!cfg.closeOnly || ctx.state.closeOnly.label!=='p1'))return fail('reviewRequired');
  if (!old || old.id !== cfg.expectedNoteId || old.keyword !== cfg.keyword) return fail('noteChanged');
  const finish=changed=>{
    if(managed)ctx.state.lastClosed={id:old.id,keyword:old.keyword};
    delete ctx.state.closeOnly;
    delete ctx.state.opened;
    return changed?{ok:true,closed:true,rescanRequired:true}:{ok:true};
  };
  const returned=async()=>{
    if(page.label!=='p1'||page.spaceId!==ctx.task.spaceId||page.openedBy==='unknown')return fail('SPACE_UNAVAILABLE');
    if(await ctx.stopped())return fail('stopped');
    const proof=await page.evaluate(ctx.mutualLogin,ctx.expectedAccount);
    if(!proof || proof.code || proof.count!==1)return fail(proof?.code||'identityUncertain');
    const search=await page.evaluate(readResults,{keyword:old.keyword,checkOnly:true});
    return search?.ok?finish(true):fail(search?.code||'searchPositionChanged');
  };
  if(cfg.closeOnly && (!managed || old.author || page.label!=='p1' || page.spaceId!==ctx.task.spaceId ||
    page.openedBy==='unknown'))return fail('reviewRequired');
  if(confirming)return returned();
  if(ctx.reviewIdentity && (!cfg.closeOnly && (!old.author || old.author!==cfg.expectedAuthor) ||
    page.label!=='p1' || page.spaceId!==ctx.task.spaceId || page.openedBy==='unknown'))return fail('reviewRequired');
  const activeEditor = await page.evaluate(() => {
    const bar = document.querySelector('.engage-bar.active');
    if (!bar) return null;
    return (bar.querySelector('#content-textarea')?.innerText || '').trim();
  });
  if (activeEditor) return fail('draftPresent');
  if (activeEditor === '') {
    // 空编辑栏不是草稿（expand_replies 误点回复数字时会留下空编辑栏）。
    // 取消它并确认关闭后，继续按 Escape 关闭笔记。
    const canceled = await humanClickLocator(
      page,
      { kind: 'css', value: '.engage-bar.active .btn.cancel' },
      ctx.human?.profiles?.act,
    );
    if (!canceled.ok) return fail('draftPresent');
    await delay(500);
    const still = await page.evaluate(() =>
      !!document.querySelector('.engage-bar.active') ||
      [...document.querySelectorAll('.engage-bar #content-textarea')].some((el) => el.innerText.trim()));
    if (still) return fail('draftPresent');
  }
  await ctx?.pace?.('note_close');
  const safeToClose=async()=>{
    if(await ctx.stopped())return false;
    if(ctx.reviewIdentity) {
      if(!await cleanPrimary(page))return false;
      if(cfg.closeOnly || cfg.origins?.length) {
        const proof=await page.evaluate(ctx.mutualLogin,ctx.expectedAccount);
        if(proof?.code || proof?.count!==1) throw Error(proof?.code||'identityUncertain');
        const pages=cfg.origins?.length?await ctx.task.pages():[];
        for(const source of cfg.origins||[]) {
          const session=ctx.state.commentSessions?.[[old.id,source.commentId,source.target].join(':')];
          if(session?.chat) {
            const chat=pages.find(p=>p.label===session.chat);
            if(chat) {
              if(chat.spaceId!==ctx.task.spaceId || chat.openedBy==='unknown')throw Error('SPACE_UNAVAILABLE');
              if(new URL(await chat.url()).origin!=='https://www.xiaohongshu.com')throw Error('wrongSite');
              if(!await cleanPrimary(chat))return false;
              const view=await chat.evaluate(ctx.readMutualChat,{target:source.target,action:'inspect'});
              if(!view.matched || view.draft)return false;
            }
          }
          const row=await page.evaluate(ctx.readReplySnapshot,{commentId:source.commentId,selfUserId:ctx.expectedAccount});
          const c=row?.target;
          if(row?.note_id!==old.id || !c || c.user_id!==source.target || c.comment_text!==source.commentText ||
            c.nickname!==source.nickname || (c.parent_comment_id||null)!==(source.parentCommentId||null) ||
            source.parentCommentId && c.parent_text?.slice(0,1500)!==source.parentText)return false;
        }
      }
    }
    return page.evaluate(({id,author})=>{
      const root=document.querySelector('#noteContainer');
      const a=root?.querySelector('.author-wrapper a.name');
      const uid=a?.getAttribute('data-user-id') || a?.getAttribute('href')?.match(/^\/user\/profile\/([\w-]+)/)?.[1];
      return location.origin==='https://www.xiaohongshu.com' && location.pathname.split('/').filter(Boolean).at(-1)===id &&
        !!root && (!author || author===uid) &&
        ![...document.querySelectorAll('.engage-bar #content-textarea')].some(el=>el.innerText.trim());
    },{id:old.id,author:cfg.origins?.length?old.author:undefined});
  };
  if((ctx.reviewIdentity || ctx.mutual) && !await safeToClose())return fail('reviewRequired');
  await page.keyboard.press('Escape');
  try {
    await page.waitForSelector('#noteContainer', { state: 'hidden', timeout: 2000 });
  } catch {
    const blank = await page.evaluate(() => {
      const root = document.querySelector('#noteContainer');
      const layer = root?.closest('.note-detail-mask, .note-mask, .note-detail-overlay');
      if (!layer) return null;
      const x = root.getBoundingClientRect().left / 2,
        y = innerHeight / 2;
      return x > 5 && document.elementFromPoint(x, y) === layer ? { x, y } : null;
    });
    if (!blank) return fail('closeFailed');
    if(managed && !await safeToClose())return fail('reviewRequired');
    await page.mouse.click(blank.x, blank.y);
    await page.waitForSelector('#noteContainer', { state: 'hidden', timeout: 3000 });
  }
  if(ctx.reviewIdentity) return returned();
  for (let i = 0; i < 10; i++) {
    const card = await page.evaluate(readResults, { keyword: old.keyword, id: old.id });
    if (card && Math.abs(card.top - old.top) < 12) {
      return finish(false);
    }
    if(ctx.mutual && card)return returned();
    if(i<9) await delay(200);
  }
  return ctx.mutual?returned():fail('searchPositionChanged');
}

// 只在「排序依据」这一组内匹配，避免点击同名推荐词或卡片文字。
export function filterTarget(label) {
  const all = [...document.querySelectorAll('button,div,span,li')];
  const text = (el) => el.innerText?.trim();
  const shown = (el) => el.getBoundingClientRect().width > 0;
  const match = (el, word) =>
    shown(el) && text(el) === word && ![...el.children].some((child) => shown(child) && text(child) === word);
  const headings = all.filter((el) => match(el, '排序依据'));
  let scope = headings[0]?.parentElement;
  while (scope && scope !== document.body && !(scope.innerText || '').includes('最多评论')) scope = scope.parentElement;
  if (label === '收起') {
    while (scope && scope !== document.body && !(scope.innerText || '').includes(label)) scope = scope.parentElement;
  }
  const panel = headings.length === 1 && scope && scope !== document.body;
  const hits = all.filter((el) => match(el, label) && (label === '筛选' || (panel && scope.contains(el))));
  // 搜索结果页会把同一个排序词渲染成两个可点击的重复节点（同为 .tags 内）。
  // 原先要求恰好 1 个命中，导致「最多评论」永远 sortUnavailable；同组重复时取第一个即可。
  if (!hits.length) return null;
  // 重复节点上下叠着，取能被 elementFromPoint 命中的那个（最上层）。
  const el = hits.find((candidate) => {
    const r = candidate.getBoundingClientRect();
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !!top && (top === candidate || candidate.contains(top));
  }) || hits[0];
  return {
    nth: all.indexOf(el),
    active: !!el.closest('.active,.selected,[aria-checked="true"],[aria-selected="true"]'),
  };
}

async function sort_notes(page, cfg, ctx) {
  if (!['综合', '最多评论', '最新', '最多点赞', '最多收藏'].includes(cfg.sort)) return fail('badParams');
  const state = await page.evaluate(readResults, { keyword: cfg.keyword, checkOnly: true });
  if (!state.ok) return state;
  const click = async (target) => {
    await ctx?.pace?.('sort_switch');
    return humanClickLocator(
      page,
      { kind: 'css', value: 'button,div,span,li', nth: target.nth, preventScroll: true },
      ctx.human.profiles.browse,
    );
  };
  let target = await page.evaluate(filterTarget, cfg.sort);
  if (!target) {
    const toggle = await page.evaluate(filterTarget, '筛选');
    if (!toggle) return { ok: true, unavailable: true };
    if (!(await click(toggle)).ok) return fail('filterUnavailable');
    await interval(450,'sort_open');
    target = await page.evaluate(filterTarget, cfg.sort);
    if (!target) {
      // AI 搜索结果页的「筛选」文字是内层 span：点击它返回 ok，但面板不展开。
      // 面板未开时改点外层的筛选容器，再等排序词出现。
      // 不同账号/灰度页面的外层 class 可能是 .filter，也可能是 .filter.ai-chat-filter：
      // 旧版硬点 .ai-chat-filter 在本号（只有 .filter）会超时抛异常终止整轮，这里按可见外层容器定位。
      const opened = await page.evaluate(() => document.body.innerText.includes('排序依据'));
      if (!opened) {
        try {
          const nth = await page.evaluate(() => {
            const all = [...document.querySelectorAll('div.filter, div.ai-chat-filter')];
            const shown = (el) => {
              const r = el.getBoundingClientRect();
              return r.width > 0 && r.height > 0;
            };
            const outer = all.find((el) => shown(el) && (el.innerText || '').trim() === '筛选');
            return outer ? all.indexOf(outer) : -1;
          });
          if (nth >= 0) {
            await ctx?.pace?.('sort_switch');
            const hit = await humanClickLocator(
              page,
              { kind: 'css', value: 'div.filter, div.ai-chat-filter', nth, preventScroll: true },
              ctx.human.profiles.browse,
            );
            if (hit.ok) {
              await interval(600,'sort_open');
              target = await page.evaluate(filterTarget, cfg.sort);
            }
          }
        } catch {
          target = null;
        }
      }
    }
    if (!target) return { ...fail('sortUnavailable'), detail: '筛选面板未显示排序项「' + cfg.sort + '」' };
  }
  if (!target || (!target.active && !(await click(target)).ok))
    return { ...fail('sortUnavailable'), detail: '未能点击排序项「' + cfg.sort + '」' };
  if(!target.active) await interval(900,'sort_switch');
  const after = await page.evaluate(filterTarget, cfg.sort);
  if (after) {
    if (!after.active) return fail('sortUnconfirmed');
    const close = (await page.evaluate(filterTarget, '收起')) || (await page.evaluate(filterTarget, '筛选'));
    if (!close || !(await click(close)).ok) return fail('filterCloseFailed');
    await interval(350,'sort_close');
  }
  if (await page.evaluate(filterTarget, cfg.sort)) return fail('filterCloseFailed');
  return { ok: true };
}

function scrollRegion({ comments, expectedNoteId, reportScroll }) {
  if (reportScroll) {
    if (location.origin!=='https://www.xiaohongshu.com') return {code:'wrongSite'};
    if ([...document.querySelectorAll('#captcha,.captcha,iframe[src*="captcha"],.login-modal,.login-container')].some(el=>{
      const r=el.getBoundingClientRect(),s=getComputedStyle(el);
      return r.width>0 && r.height>0 && r.bottom>0 && r.right>0 && r.top<innerHeight && r.left<innerWidth &&
        s.display!=='none' && s.visibility!=='hidden' && s.opacity!=='0' && !el.closest('[hidden],[aria-hidden="true"],[inert]') &&
        el.checkVisibility?.({opacityProperty:true,visibilityProperty:true})!==false &&
        el.contains(document.elementFromPoint((Math.max(0,r.left)+Math.min(innerWidth,r.right))/2,
          (Math.max(0,r.top)+Math.min(innerHeight,r.bottom))/2));
    })) return {code:'blocked'};
  }
  if (comments && expectedNoteId && location.pathname.split('/')[2] !== expectedNoteId)
    return { code: 'noteChanged' };
  const root = comments
    ? document.querySelector('#noteContainer .comments-container')
    : document.querySelector('section.note-item');
  if (!root) return null;
  let el = root;
  while (el && el !== document.body && !(/auto|scroll/.test(getComputedStyle(el).overflowY) && el.clientHeight))
    el = el.parentElement;
  if (!el || el === document.body) {
    if (comments) return reportScroll ? {code:'scrollRegionMissing'} : { end: true };
    el = document.scrollingElement;
  }
  const r =
    el === document.scrollingElement
      ? { left: 0, top: 0, width: innerWidth, height: innerHeight }
      : el.getBoundingClientRect();
  const x = r.left + r.width / 2,
    y = r.top + r.height * 0.6;
  if (!el.contains(document.elementFromPoint(x, y))) return null;
  const position={top:el.scrollTop,height:el.scrollHeight,viewport:el.clientHeight};
  const facts=reportScroll ? {
    position,
    hint:root.innerText?.match(/没有更多评论|没有更多了|暂无评论|已到底|到底了/)?.[0] || null,
    visible:[...root.querySelectorAll('.comment-item')].filter(item=>{
      const b=item.getBoundingClientRect();
      return item.contains(document.elementFromPoint(b.left+b.width/2,b.top+b.height/2));
    }).map(item=>item.id?.replace(/^comment-/,'') || null),
  } : undefined;
  return {
    x,
    y,
    facts,
    top: el.scrollTop,
    height: el.scrollHeight,
    distance: Math.max(100, Math.floor(r.height * 0.64)),
    bottom: !reportScroll && el.scrollTop + el.clientHeight >= el.scrollHeight - 2,
  };
}

async function move(page, cfg, ctx) {
  const comments = cfg.op === 'scroll_comments';
  if (!comments) {
    const state = await page.evaluate(readResults, { keyword: cfg.keyword, checkOnly: true });
    if (!state.ok) return state;
  }
  const target = { comments, expectedNoteId: cfg.expectedNoteId, reportScroll:comments && !!ctx?.reviewIdentity };
  const before = await page.evaluate(scrollRegion, target);
  if (!before) return fail('scrollRegionMissing');
  if (before.code) return fail(before.code);
  if (before.end) return { ok: true, end: true };
  const { x, y } = before;
  const pacing=await ctx?.pace?.(comments ? 'comments_scroll' : 'results_scroll');
  const moved = await humanMove(page, { x, y }, ctx.human.profiles.browse);
  if (!moved.ok) return fail('scrollMoveFailed');
  // humanMove 用 CDP 移动时，EGO 本轮的 page.mouse 仍可能停在 (0, 0)。
  // 用滚轮所属的鼠标接口同步终点，悬停后再确认落点没有被遮挡。
  if (moved.mode === 'cdp') await page.mouse.move(x, y, { steps: 1 });
  const current = await page.evaluate(scrollRegion, target);
  if (current?.code) return fail(current.code);
  if (!current || current.x !== x || current.y !== y) return fail('scrollRegionChanged');
  await page.mouse.wheel(0, current.distance, { label: comments ? '阅读下一屏评论' : '浏览下一屏笔记' });
  await interval(1100,comments?'comments_scroll':'results_scroll');
  const after = await page.evaluate(scrollRegion, target);
  if (!after) return fail('scrollRegionMissing');
  if (after.code) return fail(after.code);
  if (target.reportScroll) return {ok:true,wheelDelta:current.distance,before:current.facts,after:after.facts,
    ...(pacing && {waitMs:pacing.seconds*1000})};
  const stopped = current.top === after.top && current.height === after.height;
  if (stopped && !after.bottom) return fail('scrollBlocked');
  return { ok: true, end: stopped };
}

export const navigation = {
  list_notes,
  open_note,
  close_note,
  sort_notes,
  scroll_results: move,
  scroll_comments: move,
};
