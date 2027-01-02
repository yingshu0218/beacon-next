import type { Attempt, Log } from '../../packages/core/model'

const stopReasonLabels = new Map([
  ['greetingLimit', '打招呼已达上限'],
  ['user', '人工停止'],
  ['followRollback', '关注回退'],
  ['identity', '身份不符'],
  ['workspace', '空间异常'],
  ['platform', '平台限制'],
  ['login', '登录失效'],
  ['captcha', '安全验证'],
  ['takeover', '人工接管'],
])

export function stopReasonLabel(reason?: string): string | undefined {
  return reason ? stopReasonLabels.get(reason) ?? '其他停因' : undefined
}

// 老客户端只上报文字。只识别执行器已有的固定消息，避免在用户评论或 DSH 终稿里猜测异常。
const retryPrompt = /^(?:未提交.*等待选择重试或跳过|[\w-]+，(?:等待选择重试或跳过|按操作手册重试一次|重试仍未成功|按操作手册跳过|按操作手册结束|跳过本篇|结束当前排序))/
const skipped = /^(?:输入未稳定，已取消并跳过本条|原评论已变化，跳过本条|发送前检查未通过，未提交)/

const meanings: Record<string, string> = {
  targetMismatch: '回复对象或引用内容与目标不一致',
  replyIconMissing: '未能点击目标评论的回复按钮',
  replyBarMissing: '没有出现回复编辑栏',
  sortUnavailable: '未能打开筛选或切换排序',
  scrollRegionMissing: '未找到可滚动区域',
  scrollRegionChanged: '滚动区域发生变化',
  scrollBlocked: '滚动后位置没有变化',
  valueNotStuck: '输入内容未通过回读检查',
  draftPresent: '编辑栏仍有草稿或未确认关闭',
  submitUnconfirmed: '提交结果待核对',
  profileLinkMissing: '未找到目标评论作者的唯一主页链接',
  no_entry: '目标主页没有可用的发消息入口',
  alreadyFollowed: '该用户已经关注，按规则跳过当前用户',
  followStateUnknown: '无法确认关注状态，未关注也未发送',
  followButtonMissing: '目标主页没有可用的关注按钮，未关注也未发送',
  followFailed: '点击关注未成功，未发送私信',
  followUnconfirmed: '点击关注后未确认是否成功，未发送私信',
  history: '已有私信会话记录，未发送',
  draft: '私信输入框已有草稿，未发送',
  editorFocusFailed: '私信输入框未取得焦点，未发送',
  draftMismatch: '私信输入内容回读不一致，未发送',
  accountMismatch: '当前登录账号与本单不符',
  profileOpenFailed: '未能打开目标评论作者的抖音主页',
  profileUnavailable: '抖音主页尚未加载出可核实的用户资料',
  ambiguousEntry: '抖音主页存在多个私信入口',
  chatUnavailable: '抖音私信面板未打开',
  chatIdentityUnknown: '无法核实抖音私信会话收件人',
  editorUnknown: '未找到抖音私信输入框',
  sendNotPressed: '发送按钮在按下前发生变化，未发送',
}

export function issueMeaning(log: Log, ending?: string) {
  const code = log.issue?.code || (ending || log.message).match(/(?:^|（)([a-zA-Z][\w-]+)(?:[，） ]|$)/)?.[1]
  return code && Object.hasOwn(meanings, code) ? meanings[code] : undefined
}

export function attemptIssues(attempt: Attempt) {
  const entries: { log: Log; index: number; failed: boolean; ending?: string }[] = []
  const { logs } = attempt
  for (const [index, log] of logs.entries()) {
    const failed = log.phase === 'failed' || (!log.phase && index === logs.length - 1 && attempt.status === 'failed')
    const previous = entries.at(-1)
    // 一个动作会先报失败、再报本轮结束，二者合并展示，保留两段原文。
    if (failed && previous && previous.index === index - 1 && previous.log.step === log.step &&
        (previous.log.issue || previous.log.message === '发送前检查未通过，未提交')) {
      previous.failed = true
      if (log.message !== previous.log.issue?.detail && log.message !== previous.log.message) previous.ending = log.message
      continue
    }
    if (log.issue || failed || log.phase === 'blocked') {
      entries.push({ log, index, failed })
      continue
    }
    if (attempt.deliveryOnly && log.phase !== 'running') continue
    if (logs[index - 1]?.issue || (!retryPrompt.test(log.message) && !skipped.test(log.message))) continue
    entries.push({ log, index, failed: false })
  }
  return entries
}
