import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const pacing = await import(new URL('../components/ego/xhs-pacing.js', import.meta.url).href) as {
  XHS_MUTUAL_PACING: Record<string, { id: string; minSec: number; maxSec: number }>
  drawPacingSeconds: (key: string, previous?: number, random?: () => number) => number
  createXhsPacer: (options?: {
    stateFile?: string
    random?: () => number
    sleep?: (ms: number) => Promise<void>
  }) => { state: () => Record<string, number>; wait: (key: string) => Promise<{ seconds: number }> }
}

const expected: Record<string, [string, number, number]> = {
  account_check: ['A1', 2, 6],
  search_open: ['A2', 4, 8],
  search_focus: ['A3', 4, 8],
  search_input: ['A4', 4, 10],
  search_submit: ['A5', 2, 6],
  search_tab: ['A6', 4, 8],
  results_scroll: ['A7', 6, 12],
  sort_switch: ['A8', 4, 8],
  profile_open: ['B9', 8, 16],
  follow: ['B10', 12, 24],
  message_open: ['B11', 12, 24],
  message_focus: ['B12', 4, 8],
  message_input: ['B13', 4, 10],
  message_send: ['B14', 6, 12],
  message_close: ['B15', 6, 12],
  profile_close: ['B16', 6, 12],
  note_open: ['C17', 8, 16],
  comments_scroll: ['C18', 6, 12],
  commenter_open: ['C19', 8, 16],
  note_close: ['C20', 6, 12],
}

test('xhs_mutual 每个页面动作都有默认随机区间，且不是固定值', () => {
  assert.equal(Object.keys(pacing.XHS_MUTUAL_PACING).length, Object.keys(expected).length)
  for (const [key, [id, minSec, maxSec]] of Object.entries(expected)) {
    const rule = pacing.XHS_MUTUAL_PACING[key]
    assert.ok(rule, '缺少动作 ' + key)
    assert.equal(rule.id, id)
    assert.equal(rule.minSec, minSec)
    assert.equal(rule.maxSec, maxSec)
    assert.ok(rule.minSec > 0 && rule.maxSec > rule.minSec, key + ' 必须有正数随机区间')
  }
})

test('全局边界覆盖；同一动作不连续落在同一个值', () => {
  assert.equal(pacing.drawPacingSeconds('follow', undefined, () => 0), 12)
  assert.equal(pacing.drawPacingSeconds('follow', undefined, () => 0.999999999), 24)
  assert.equal(pacing.drawPacingSeconds('follow', 12, () => 0), 13)
  assert.notEqual(pacing.drawPacingSeconds('follow', 24, () => 0.999999999), 24)
  assert.notEqual(pacing.drawPacingSeconds('account_check', 2, () => 0), 2)
  assert.throws(() => pacing.drawPacingSeconds('no_such_action', undefined, () => 0), /unknownPacingAction/)
})

test('每次现场抽取并写入本次尝试状态；重新开始也不沿用相同值', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'beacon-xhs-pacing-'))
  const stateFile = join(dir, 'xhs-pacing-last.json')
  const sleeps: number[] = []
  const sleep = async (ms: number) => { sleeps.push(ms) }
  const first = pacing.createXhsPacer({ stateFile, random: () => 0, sleep })
  const a = await first.wait('follow')
  assert.equal(a.seconds, 12)
  const second = pacing.createXhsPacer({ stateFile, random: () => 0, sleep })
  const b = await second.wait('follow')
  assert.equal(b.seconds, 13)
  assert.deepEqual(sleeps, [12000, 13000])
  assert.equal(JSON.parse(readFileSync(stateFile, 'utf8')).follow, 13)
})

test('xhs_mutual 用户页、主页、私信和笔记回退动作都接入了随机等待', () => {
  const source = readFileSync(new URL('../components/ego/xhs-actions.js', import.meta.url), 'utf8') +
    readFileSync(new URL('../components/ego/xhs-comments.js', import.meta.url), 'utf8')
  for (const key of Object.keys(expected)) {
    if (key === 'comments_scroll') {
      assert.ok(source.includes("'comments_scroll'"))
      continue
    }
    assert.ok(source.includes(`pace?.('${key}')`), '没有接入随机等待：' + key)
  }
})

test('随机等待必须发生在登记 popup 监听之前，不能把 12 秒监听提前耗掉', () => {
  const source = readFileSync(new URL('../components/ego/xhs-actions.js', import.meta.url), 'utf8')
  const dm = source.slice(source.indexOf('async function dm_comment_user'), source.indexOf('export const ACTIONS'))
  const preview = source.slice(source.indexOf('export async function previewMutual'))
  for (const [section, pace, waiter] of [
    [dm, "pace?.('commenter_open')", "const profilePopup = page.waitForEvent('popup'"],
    [dm, "pace?.('message_open')", "const chatPopup = home.waitForEvent('popup'"],
    [preview, "pace?.('profile_open')", "const popup=page.waitForEvent('popup'"],
    [preview, "pace?.('message_open')", "const popup=home.waitForEvent('popup'"],
  ] as const) {
    assert.ok(section.indexOf(pace) >= 0, '缺少等待：' + pace)
    assert.ok(section.indexOf(pace) < section.indexOf(waiter), pace + ' 必须在 ' + waiter + ' 之前')
  }
})
