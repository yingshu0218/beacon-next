// 小红书私信互关（xhs_mutual）页面动作的默认随机等待。
// 正式动作表：docs/operations/action-tables/xhs_mutual.md（2026-12-25）。
// 每次执行动作前现场抽一个随机整数秒；连续同一动作不落在同一个值。
import { readFileSync, writeFileSync } from 'node:fs'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

export const XHS_MUTUAL_PACING = Object.freeze({
  account_check: Object.freeze({ id: 'A1', label: '核对账号与任务空间', minSec: 2, maxSec: 6 }),
  search_open: Object.freeze({ id: 'A2', label: '打开搜索入口', minSec: 4, maxSec: 8 }),
  search_focus: Object.freeze({ id: 'A3', label: '点击搜索框', minSec: 4, maxSec: 8 }),
  search_input: Object.freeze({ id: 'A4', label: '输入搜索关键词', minSec: 4, maxSec: 10 }),
  search_submit: Object.freeze({ id: 'A5', label: '提交搜索', minSec: 2, maxSec: 6 }),
  search_tab: Object.freeze({ id: 'A6', label: '切换「用户 / 笔记」标签', minSec: 4, maxSec: 8 }),
  results_scroll: Object.freeze({ id: 'A7', label: '滚动结果列表', minSec: 6, maxSec: 12 }),
  sort_switch: Object.freeze({ id: 'A8', label: '切换笔记排序或筛选', minSec: 4, maxSec: 8 }),
  profile_open: Object.freeze({ id: 'B9', label: '打开候选用户主页', minSec: 8, maxSec: 16 }),
  follow: Object.freeze({ id: 'B10', label: '点击关注', minSec: 12, maxSec: 24 }),
  message_open: Object.freeze({ id: 'B11', label: '点击私信入口', minSec: 12, maxSec: 24 }),
  message_focus: Object.freeze({ id: 'B12', label: '聚焦私信输入框', minSec: 4, maxSec: 8 }),
  message_input: Object.freeze({ id: 'B13', label: '输入互关邀请私信', minSec: 4, maxSec: 10 }),
  message_send: Object.freeze({ id: 'B14', label: '发送私信', minSec: 6, maxSec: 12 }),
  message_close: Object.freeze({ id: 'B15', label: '关闭私信标签页', minSec: 6, maxSec: 12 }),
  profile_close: Object.freeze({ id: 'B16', label: '关闭用户主页标签页', minSec: 6, maxSec: 12 }),
  note_open: Object.freeze({ id: 'C17', label: '打开笔记详情', minSec: 8, maxSec: 16 }),
  comments_scroll: Object.freeze({ id: 'C18', label: '滚动评论区', minSec: 6, maxSec: 12 }),
  commenter_open: Object.freeze({ id: 'C19', label: '点击评论者头像', minSec: 8, maxSec: 16 }),
  note_close: Object.freeze({ id: 'C20', label: '关闭笔记详情', minSec: 6, maxSec: 12 }),
})

function unit(random) {
  const n = Number(random())
  return Number.isFinite(n) ? Math.min(0.999999999999, Math.max(0, n)) : 0
}

// 闭区间 [minSec, maxSec] 的整数秒。给 previous 时，如果不是区间内唯一可选值，保证不等于 previous。
export function drawPacingSeconds(key, previous, random = Math.random) {
  const rule = XHS_MUTUAL_PACING[key]
  if (!rule) throw Error('unknownPacingAction:' + key)
  const span = rule.maxSec - rule.minSec
  let offset = Math.floor(unit(random) * (span + 1))
  if (span > 0 && previous === rule.minSec + offset) {
    offset = (offset + 1 + Math.floor(unit(random) * span)) % (span + 1)
  }
  return rule.minSec + offset
}

function readLast(stateFile) {
  if (!stateFile) return {}
  try {
    const value = JSON.parse(readFileSync(stateFile, 'utf8'))
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  } catch {
    return {}
  }
}

function saveLast(stateFile, last) {
  if (!stateFile) return
  try { writeFileSync(stateFile, JSON.stringify(last)) } catch { /* 取状态不影响本次等待 */ }
}

export function createXhsPacer(options = {}) {
  const { stateFile = '', random = Math.random, sleep: nap = sleep } = options
  const last = readLast(stateFile)
  return {
    state: () => ({ ...last }),
    async wait(key) {
      const rule = XHS_MUTUAL_PACING[key]
      if (!rule) throw Error('unknownPacingAction:' + key)
      const seconds = drawPacingSeconds(key, last[key], random)
      last[key] = seconds
      saveLast(stateFile, last)
      await nap(seconds * 1000, key)
      return { ...rule, seconds }
    },
  }
}
