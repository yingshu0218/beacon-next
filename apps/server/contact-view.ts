import { createHmac } from 'node:crypto'
import type { Log, Order, State } from '../../packages/core/model.ts'
import { isCommentTask, manualLabels } from '../../packages/core/model.ts'

// 测试站没有登录。公开接口仅输出进度、项目话术及项目范围内稳定的匿名编号。
// DSH 的自由文字可能包含姓名、原评论或账号，不能用黑名单替换后再公开。
function publicLog(log: Log, o: Order): Log {
  const { message, phase } = log
  if (!phase || phase === 'claimed') return log
  if (phase === 'running' && (
    /^(DSH 开始执行|DSH 继续执行|核对(抖音|小红书)登录账号|已拓展项目关键词|跳过本机已处理(笔记|作品)|原评论已变化，跳过本条|发送前检查未通过，未提交|已选话术 \d+，核对回复对象和发送回执|已确认留言 \d+ \/ \d+ 条|本(篇|作品)处理完成，累计留言 \d+ 条|核验结束，已确认留言 \d+ \/ \d+ 条|(综合|最多评论|最新|最多点赞|最多收藏) · 读取目标(笔记|作品)评论)$/.test(message) ||
    o.project.keywords.some(k => message === '搜索「' + k + '」')
  )) return log
  if (phase === 'ready') return { ...log, message: '操作已核验，等待 DSH 提交最终文字报告' }
  return { ...log, message: manualLabels[phase] + ' · 完整报告请在执行电脑查看' }
}

export function publicContacts(state: State, key: string): State {
  const alias = (c: State['contacts'][number], type: string, id: string) =>
    createHmac('sha256', key).update(JSON.stringify([c.platform === '抖音' ? 'dy:' + c.projectId : c.projectId, type, id])).digest('hex').slice(0, 12)
  return {
    ...state,
    xhsHistory: undefined,
    dyHistory: undefined,
    contacts: state.contacts.map(c => ({
      ...c, masked: true, userId: alias(c, 'user', c.userId), nickname: '', commentText: '',
      noteId: alias(c, 'note', c.noteId), noteTitle: '',
      commentId: alias(c, 'comment', c.commentId),
      ...(c.parentCommentId && { parentCommentId: alias(c, 'comment', c.parentCommentId) }),
      replyId: alias(c, 'comment', c.replyId),
    })),
    orders: state.orders.map(o => {
      if (!isCommentTask(o.task.kind)) return o
      const attempts = o.attempts.map(a => ({ ...a, logs: a.logs.map(l => publicLog(l, o)) }))
      const last = o.attempts.at(-1)?.logs.at(-1)
      return { ...o, dyPending: undefined, attempts, message: last?.phase && o.message === last.message
        ? attempts.at(-1)!.logs.at(-1)!.message : o.message }
    }),
  }
}
