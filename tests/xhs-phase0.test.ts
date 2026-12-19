import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { ACTIONS } from '../components/ego/xhs-actions.js'
import { filterTarget } from '../components/ego/xhs-comments.js'

/* 1.0.32 本机补丁回填后的回归：
 *  - 无评论的视频笔记返回 0 条，而不是 commentClosed 中断整轮；
 *  - can_expand 只认真正可见的「展开」入口，不再把回复数字当成展开；
 *  - expand_replies 不误点与回复图标同组的计数，不把空编辑栏留给 close_note；
 *  - close_note 只有非空草稿才返回 draftPresent，空编辑栏取消后继续关闭；
 *  - sort_notes 的重复节点取 elementFromPoint 命中的最上层，筛选未展开时改点 .ai-chat-filter。
 * 页面结构细节用最小 DOM 替身验证，不访问真实小红书。 */

const note = 'a'.repeat(24)
const root = new URL('../', import.meta.url)
const actionsSource = readFileSync(new URL('components/ego/xhs-actions.js', root), 'utf8')
const commentsSource = readFileSync(new URL('components/ego/xhs-comments.js', root), 'utf8')

function commentPage(hasNoComments: boolean) {
  const document = {
    querySelector: (sel: string) =>
      hasNoComments && sel === '#noteContainer .comments-el .no-comments' ? {} : null,
  }
  return {
    waitForSelector: async () => {
      throw Error('timeout')
    },
    evaluate: (fn: Function, arg: unknown) => runInNewContext('(' + fn + ')(arg)', { document, arg }),
    url: async () => 'https://www.xiaohongshu.com/explore/' + note,
  }
}

test('无评论的视频笔记 read_comments 返回 0 条，而不是 commentClosed', async () => {
  const result = await ACTIONS.read_comments(commentPage(true), { expectedNoteId: note, max: 10 }, {})
  assert.deepEqual(result, { op: 'read_comments', ok: true, note_id: note, total: 0, comments: [] })
})

test('既没有评论区也没有无评论提示时仍按 commentClosed 失败', async () => {
  const result = await ACTIONS.read_comments(commentPage(false), { expectedNoteId: note, max: 10 }, {})
  assert.equal(result.ok, false)
  assert.equal(result.code, 'commentClosed')
})

/* expand_replies 的“无需展开”路径完全不调用点击：页面替身不提供 mouse/cdp，
 * 只要进入 humanClickLocator 就会暴露。 */
function expandPage(label: string, subCount: number) {
  const wrap = { querySelectorAll: () => new Array(subCount).fill({}) }
  const countEl = { innerText: label, getBoundingClientRect: () => ({ left: 0, top: 0, width: 30, height: 16 }) }
  const document = {
    querySelector: (sel: string) => {
      if (sel.includes('show-more') || sel.includes('expand-replies')) return null
      if (sel.includes('.reply .count')) return countEl
      return null
    },
    getElementById: (id: string) => (id === 'comment-abc' ? { closest: () => wrap } : null),
  }
  return {
    evaluate: (fn: Function, arg: unknown) =>
      runInNewContext('(' + fn + ')(arg)', {
        document,
        arg,
        getComputedStyle: () => ({ visibility: 'visible', display: 'block' }),
      }),
  }
}

test('回复数字不大于已加载子评论数时 expand_replies 不点击、不误开回复框', async () => {
  const result = await ACTIONS.expand_replies(expandPage('1', 1), { comment_id: 'abc' }, {})
  assert.deepEqual(result, { op: 'expand_replies', ok: true, expanded: false, count: 1 })
  // 已经加载了 2 条但入口还显示 2：同样不需要点。
  const loaded = await ACTIONS.expand_replies(expandPage('2', 2), { comment_id: 'abc' }, {})
  assert.deepEqual(loaded, { op: 'expand_replies', ok: true, expanded: false, count: 2 })
})

test('补丁源码保留了关键防线：可见展开入口、误开回复框取消、空编辑栏不判草稿、筛选回退', () => {
  // can_expand 只由真正可见的 show-more/expand-replies 计算，不再用 reply_count>0 代替。
  assert.match(actionsSource, /const moreEl = !isSub \? el\.closest\('\.parent-comment'\)\?\.querySelector\('\.show-more, \.expand-replies'\) : null/)
  assert.match(actionsSource, /const canExpand = !!moreRect && moreRect\.width > 0 && moreRect\.height > 0/)
  assert.match(actionsSource, /moreStyle\.visibility !== 'hidden' && moreStyle\.display !== 'none'/)
  assert.doesNotMatch(actionsSource, /can_expand: !isSub && \(Number\(replyLabel\) > 0/)
  // 误点数字打开回复框时立即取消并返回 expanded:false。
  assert.match(actionsSource, /if \(Number\(label\) <= beforeCount\)/)
  assert.match(actionsSource, /code: 'expandOpenedReply'/)
  assert.match(actionsSource, /await cancelReply\(page, ctx\)/)
  // close_note 只把非空编辑栏视为草稿，空编辑栏取消后继续 Escape。
  assert.match(commentsSource, /const activeEditor = await page\.evaluate\(\(\) => \{/)
  assert.match(commentsSource, /if \(activeEditor\) return fail\('draftPresent'\)/)
  assert.match(commentsSource, /if \(activeEditor === ''\) \{/)
  assert.match(commentsSource, /\.engage-bar\.active \.btn\.cancel/)
  // 视频笔记作者选择器与无评论提示。
  assert.match(commentsSource, /#noteContainer \.author-wrapper a\.name/)
  assert.match(actionsSource, /#noteContainer \.comments-el \.no-comments/)
  // 排序：重复节点取最上层、筛选未展开时 fallback。
  assert.match(commentsSource, /document\.elementFromPoint\(r\.left \+ r\.width \/ 2, r\.top \+ r\.height \/ 2\)/)
  // 外层筛选容器在部分账号只有 .filter（没有 .ai-chat-filter）；不能硬点 .ai-chat-filter 抛异常。
  assert.match(commentsSource, /div\.filter, div\.ai-chat-filter/)
  assert.doesNotMatch(commentsSource, /await page\.click\('\.ai-chat-filter'\)/)
  assert.doesNotMatch(commentsSource, /!scope\.innerText\.includes/)
})

/* filterTarget 行为：两个叠放的「最多评论」节点中只有下层能被命中时，应选下层，
 * 而不是因为命中数不是 1 返回 null。 */
type El = {
  innerText: string
  children: El[]
  parentElement: unknown
  getBoundingClientRect: () => { left: number; top: number; width: number; height: number }
  contains: (other: unknown) => boolean
  closest: () => null
}
function element(text: string, top: number): El {
  const el: El = {
    innerText: text,
    children: [],
    parentElement: null,
    getBoundingClientRect: () => ({ left: 0, top, width: 100, height: 20 }),
    contains: (other: unknown) => other === el,
    closest: () => null,
  }
  return el
}

test('sort 重复节点取 elementFromPoint 命中的最上层节点，不再因重复返回 null', () => {
  const heading = element('排序依据', 0)
  const covered = element('最多评论', 10)
  const top = element('最多评论', 40)
  const overlay = element('遮罩', 10)
  const body = { innerText: '', parentElement: null }
  const scope: {
    innerText: string
    parentElement: unknown
    contains: (el: unknown) => boolean
  } = { innerText: '排序依据 综合 最多评论 最新', parentElement: body, contains: (el) => el === covered || el === top }
  heading.parentElement = scope
  const all = [heading, covered, top]
  const document = {
    body,
    querySelectorAll: () => all,
    elementFromPoint: (x: number, y: number) => (x === 50 && y === 20 ? overlay : x === 50 && y === 50 ? top : null),
  }
  // filterTarget 在页面里由 page.evaluate 注入执行；这里用 VM 提供页面 document。
  const result = runInNewContext('(' + filterTarget.toString() + ')("最多评论")', { document })
  assert.deepEqual(JSON.parse(JSON.stringify(result)), { nth: 2, active: false })
})

test('sort 目标缺失或不展示时 filterTarget 返回 null', () => {
  const heading = element('排序依据', 0)
  const hidden = element('最多评论', 10)
  hidden.getBoundingClientRect = () => ({ left: 0, top: 10, width: 0, height: 0 })
  const body = { innerText: '', parentElement: null }
  const scope = { innerText: '排序依据 最多评论', parentElement: body, contains: (el: unknown) => el === hidden }
  heading.parentElement = scope
  const document = {
    body,
    querySelectorAll: () => [heading, hidden],
    elementFromPoint: () => null,
  }
  const fromVm = runInNewContext('(' + filterTarget.toString() + ')("最多评论")', { document })
  assert.equal(fromVm, null)
})
