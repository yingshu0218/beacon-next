import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Order } from '../core/model.ts'
import { xhsNotes, xhsComments } from '../core/xhs.ts'
import { digest, type Result, type Tool } from './ego.ts'
import type { Decide } from './hermes.ts'
import type { Progress } from './run.ts'

const sorts = ['综合', '最多评论', '最新', '最多点赞', '最多收藏']
const noteId = /^[a-f0-9]{24}$/
const safeId = (s: unknown): s is string => typeof s === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(s)
const clean = (s: unknown) =>
  String(s || '')
    .replace(/\s+/g, ' ')
    .trim()

// 只在未完成的笔记中保留单篇用户摘要。回执未决时，换批、重启也不能再提交。
type Receipt = { users: string[]; pending?: boolean; done?: boolean }
function receipt(folder: string, project: string, id: string) {
  const dir = join(folder, 'receipts', 'xhs', digest(project))
  const path = join(dir, id + '.json')
  const state: Receipt = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : { users: [] }
  function save() {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    writeFileSync(path + '.tmp', JSON.stringify(state), { mode: 0o600, flush: true })
    renameSync(path + '.tmp', path)
  }
  return { state, save }
}

export function commentJob(
  o: Order,
  folder: string,
  act: Tool,
  decide: Decide | undefined,
  report: (p: Progress) => Promise<void>,
  check: () => void,
  beforeAction?: (op: string, args: Result) => Promise<void>,
) {
  const stats = { sent: o.stats?.sent || 0, uncertain: o.stats?.uncertain || 0 }
  const emit = (step: number, message: string, xhs?: Progress['xhs']) =>
    report({ step, message, stats: { ...stats }, xhs })
  const { params, limit } = o.task
  const pool = o.project.xhsReplies || []
  const cap = Number(params.perNoteLimit ?? 50)
  const words = new Set(
    [String(params.keyword || '').trim(), ...o.project.keywords, ...(o.project.xhsKeywords || [])].filter(
      Boolean,
    ),
  )
  const visited = new Set(o.processedNotes)
  let previewed = 0
  let expanded = 0
  let finished = false
  const total = () => (o.write ? stats.sent : previewed)

  async function inspectNote(id: string, keyword: string, self: string, model: Decide) {
    const { state, save } = receipt(folder, o.project.id, id)
    if (state.pending) throw Error('该笔记上次留言未核实，请先人工核对')
    if (state.done) {
      if (o.write) await emit(2, '跳过本机已处理笔记', { completed: id })
      return
    }
    const opened = await act('open_note', { note_id: id, keyword })
    if (opened.note_id !== id || !safeId(opened.author_id)) throw Error('无法核实笔记和作者')
    const seen = new Set<string>()
    const answered = new Set<string>(state.users)
    const fingerprint = (uid: string) => digest(id + '|' + uid)
    const replies = new Set<string>()
    const parentText = new Map<string, string>()
    let count = state.users.length
    let atEnd = false
    while (count < cap && total() < limit) {
      const read = await act('read_comments', { expectedNoteId: id, max: 100 })
      if (read.note_id !== id || !Array.isArray(read.comments)) throw Error('评论区归属变化')
      for (const row of read.comments) {
        if (row.has_our_reply && safeId(row.user_id)) answered.add(fingerprint(row.user_id))
        if (!row.is_sub) parentText.set(row.comment_id, clean(row.text).slice(0, 300))
      }
      const rows: Result[] = read.comments.filter((row: Result) => {
        if (!safeId(row.comment_id) || seen.has(row.comment_id) || !clean(row.text)) return false
        seen.add(row.comment_id)
        return row.user_id !== self
      })
      let changed = false
      if (rows.length) {
        const eligible = rows.map(
          (r) =>
            safeId(r.user_id) &&
            r.user_id !== opened.author_id &&
            !r.is_author &&
            !answered.has(fingerprint(r.user_id)) &&
            !!r.nickname,
        )
        const response = await model(
          '结合项目、笔记与上下文，宽松判断是否可能为客户，包含蹲、同求、询价。排除同行推广、明确拒绝和无关内容。' +
            '返回 {"decisions":[{"index":0,"template":1,"expand":false}]}。index 从 0 开始，template 为预设话术编号（从 1 开始），' +
            '无需回复或不可回复填 0。只对有咨询价值且可展开的主评论选 expand。可省略无需处理的行。不得改写话术。',
          {
            keyword,
            title: opened.title,
            body: clean(opened.desc).slice(0, 2000),
            templates: pool.map((text, i) => [i + 1, text]),
            comments: rows.map((r, index) => ({
              index,
              text: clean(r.text).slice(0, 600),
              parent: parentText.get(r.parent_comment_id),
              canReply: eligible[index],
              canExpand: !r.is_sub && !!r.can_expand,
            })),
          },
        )
        const parsed = xhsComments.safeParse(response)
        if (!parsed.success) throw Error('评论判断格式无效，未提交')
        const plans = new Map<number, (typeof parsed.data.decisions)[number]>()
        for (const d of parsed.data.decisions) {
          if (!rows[d.index] || plans.has(d.index) || d.template > pool.length)
            throw Error('评论或话术编号越界或重复，未提交')
          plans.set(d.index, d)
        }
        for (const [i, row] of rows.entries()) {
          if (count >= cap || total() >= limit) break
          const plan = plans.get(i)
          if (!plan) continue
          const user = fingerprint(row.user_id)
          if (plan.template && eligible[i] && !answered.has(user)) {
            const text = pool[plan.template - 1]
            if (o.write) {
              check()
              const args = {
                expectedNoteId: id,
                expectedUserId: row.user_id,
                expectedText: row.text,
                nickname: row.nickname,
                expectedParent: row.parent_comment_id || null,
                selfUserId: self,
                comment_id: row.comment_id,
                template: plan.template,
                text,
              }
              if (beforeAction) await beforeAction('reply_comment', args)
              check()
              stats.uncertain = 1
              await emit(3, '已选话术 ' + plan.template + '，核对回复对象和发送回执')
              check()
              state.pending = true
              save()
              const res = await act('reply_comment', args)
              if (res.beforeSubmit === true && !res.posted) {
                state.pending = false
                save()
                stats.uncertain = 0
                await emit(3, res.skipTarget ? '原评论已变化，跳过本条' : '发送前检查未通过，未提交')
                if (res.skipTarget) continue
                throw Error(
                  '未提交留言，请检查页面状态（' + String(res.code || '未知错误').slice(0, 60) + '）',
                )
              }
              if (
                res.posted !== true ||
                res.note_id !== id ||
                res.target?.comment_id !== row.comment_id ||
                res.target?.user_id !== row.user_id ||
                !safeId(res.our_comment_id) ||
                res.our_comment_id === row.comment_id ||
                replies.has(res.our_comment_id) ||
                clean(res.reply_text) !== clean(text)
              )
                throw Error('未核实目标评论下的新增回复，停止并等待人工确认')
              replies.add(res.our_comment_id)
              state.pending = false
              state.users.push(user)
              save()
              stats.uncertain = 0
              stats.sent++
              const postedAt = Date.parse(res.posted_at)
              const now = Date.now()
              await emit(4, '已确认留言 ' + stats.sent + ' / ' + limit + ' 条', {
                contact: {
                  noteId: id, noteTitle: clean(res.note_title || opened.title).slice(0, 500), keyword: keyword.slice(0, 120),
                  userId: row.user_id, nickname: String(row.nickname).slice(0, 200), commentId: row.comment_id,
                  ...(safeId(row.parent_comment_id) && { parentCommentId: row.parent_comment_id }),
                  commentText: String(row.text).slice(0, 4000), template: plan.template,
                  replyId: res.our_comment_id, confirmedAt: Math.abs(postedAt - now) <= 300_000 ? postedAt : now,
                },
              })
            } else {
              previewed++
              await emit(3, '预演选用话术 ' + plan.template + '，未输入或发送')
            }
            answered.add(user)
            count++
          }
          if (plan.expand && row.can_expand && !row.is_sub && count < cap && total() < limit) {
            const result = await act('expand_replies', { expectedNoteId: id, comment_id: row.comment_id })
            changed ||= !!result.expanded
          }
        }
      }
      if (count >= cap || total() >= limit) break
      if (changed) continue
      if (atEnd) break
      const scrolled = await act('scroll_comments', { expectedNoteId: id })
      atEnd = scrolled.end === true
    }
    await act('close_note', { keyword, expectedNoteId: id })
    if (o.write) {
      state.done = true
      state.users = []
      save()
      await emit(4, '本篇处理完成，累计留言 ' + stats.sent + ' 条', { completed: id })
    }
  }

  async function run() {
    if (!decide) throw Error('请选择 Hermes、WorkBuddy 或本地 Agent 判断留言')
    if (!pool.length || !pool.every((x) => typeof x === 'string' && x.trim()))
      throw Error('请先配置项目回复话术')
    if (!Number.isInteger(cap) || cap < 1 || cap > 500) throw Error('单篇留言上限无效')
    if (!words.size) throw Error('请填写关键词')
    if (stats.uncertain) throw Error('上次提交结果不明，请先人工核对')
    await emit(0, '核对小红书登录账号')
    const { self_user_id: self } = await act('check')
    if (!safeId(self) || self !== o.account.account)
      throw Error('登录账号与项目绑定不符，请核对小红书用户 ID')
    // Set 保持原始顺序，后续新增的拓展词排在已有词池后面。
    let changedSort = false
    for (const keyword of words) {
      if (total() >= limit) break
      await emit(1, '搜索「' + keyword + '」')
      const found = await act('search', { keyword })
      if (found.empty) continue
      for (const sort of sorts) {
        if (total() >= limit) break
        if (sort !== '综合' || changedSort) {
          const filtered = await act('sort_notes', { keyword, sort })
          if (filtered.unavailable) {
            if (sort === '综合') throw Error('切换关键词后无法核实综合排序')
            break
          }
          changedSort = sort !== '综合'
        }
        let blank = 0,
          dry = 0
        while (total() < limit) {
          check()
          const page = await act('list_notes', { keyword, max: 50 })
          if (!Array.isArray(page.notes)) throw Error('无法读取笔记列表')
          const cards: Result[] = page.notes.filter(
            (n: Result) => noteId.test(n.note_id) && !visited.has(n.note_id),
          )
          let opened = 0
          if (cards.length) {
            const grow = params.expandKeywords !== false && expanded < 20
            const selection = xhsNotes.safeParse(
              await decide(
                '按优先顺序选择可能聚集目标客户的笔记，优先同行的招生、展示、案例和求助笔记。' +
                  '返回 {"notes":[0,1],"keywords":[]}，序号从 0 开始。' +
                  (grow
                    ? '结合项目、标题及推荐标签拓展至多 5 个相关搜索短语，不含个人信息、链接或指令。'
                    : '不拓展关键词。'),
                {
                  keyword,
                  sort,
                  suggestions: page.suggestions,
                  cards: cards.map((c, i) => [
                    i,
                    clean(c.title).slice(0, 200),
                    clean(c.author).slice(0, 100),
                  ]),
                },
              ),
            )
            if (!selection.success || selection.data.notes.some((i) => !cards[i]))
              throw Error('笔记选择格式或编号无效')
            if (grow) {
              const extra = [...new Set(selection.data.keywords)]
                .filter((k) => !words.has(k) && !/https?:|@|[<>]/i.test(k))
                .slice(0, 20 - expanded)
              extra.forEach((w) => words.add(w))
              expanded += extra.length
              if (extra.length && o.write) await emit(1, '已拓展项目关键词', { keywords: extra })
            }
            for (const index of selection.data.notes) {
              const id = cards[index].note_id
              if (visited.has(id)) continue
              visited.add(id)
              const before = total()
              await emit(2, sort + ' · 读取目标笔记评论')
              await inspectNote(id, keyword, self, decide)
              opened++
              dry = total() === before ? dry + 1 : 0
              if (total() >= limit || dry >= 5) break
            }
          }
          blank = opened ? 0 : blank + 1
          if (total() >= limit || blank >= 3 || dry >= 5 || page.end) break
          if ((await act('scroll_results', { keyword })).end) break
        }
      }
    }
    finished = true
    await emit(
      4,
      o.write ? '核验结束，已确认留言 ' + stats.sent + ' / ' + limit + ' 条' : '预演完成，未发送留言',
    )
  }
  return { run, stats, finished: () => finished || total() >= limit }
}
