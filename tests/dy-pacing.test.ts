import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const pacing = await import(new URL('../components/ego/dy-pacing.js', import.meta.url).href) as {
  DY_MUTUAL_PACING: Record<string, { id: string; label: string; minSec: number; maxSec: number }>
  drawPacingSeconds: (key: string, previous?: number, random?: () => number) => number
  createDyPacer: (options?: {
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
  profile_open: ['B8', 8, 16],
  profile_expand: ['B9', 4, 8],
  follow: ['B10', 12, 24],
  message_open: ['B11', 12, 24],
  message_focus: ['B12', 4, 8],
  message_input: ['B13', 4, 10],
  message_send: ['B14', 6, 12],
  profile_close: ['B15', 6, 12],
  note_open: ['C16', 8, 16],
  comments_reveal: ['C17', 6, 12],
  commenter_open: ['C18', 8, 16],
  note_close: ['C19', 6, 12],
}

test('dy_mutual 每个页面动作都有翻倍后的默认随机区间，且不是固定值', () => {
  assert.equal(Object.keys(pacing.DY_MUTUAL_PACING).length, Object.keys(expected).length)
  for (const [key, [id, minSec, maxSec]] of Object.entries(expected)) {
    const rule = pacing.DY_MUTUAL_PACING[key]
    assert.ok(rule, '缺少动作 ' + key)
    assert.equal(rule.id, id)
    assert.equal(rule.minSec, minSec)
    assert.equal(rule.maxSec, maxSec)
    assert.ok(rule.minSec > 0 && rule.maxSec > rule.minSec, key + ' 必须有正数随机区间')
  }
})

test('随机抽取覆盖区间边界，并与同一动作上一次的值不同', () => {
  assert.equal(pacing.drawPacingSeconds('follow', undefined, () => 0), 12)
  assert.equal(pacing.drawPacingSeconds('follow', undefined, () => 0.999999999), 24)
  assert.equal(pacing.drawPacingSeconds('follow', 12, () => 0), 13)
  assert.notEqual(pacing.drawPacingSeconds('follow', 24, () => 0.999999999), 24)
  assert.notEqual(pacing.drawPacingSeconds('account_check', 2, () => 0), 2)
  assert.throws(() => pacing.drawPacingSeconds('no_such_action', undefined, () => 0), /unknownPacingAction/)
})

test('每次等待现场抽取；上次值写入状态文件，下一次不沿用同一个值', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'beacon-dy-pacing-'))
  const stateFile = join(dir, 'dy-pacing-last.json')
  const sleeps: number[] = []
  const sleep = async (ms: number) => { sleeps.push(ms) }
  const first = pacing.createDyPacer({ stateFile, random: () => 0, sleep })
  const a = await first.wait('follow')
  assert.equal(a.seconds, 12)
  const second = pacing.createDyPacer({ stateFile, random: () => 0, sleep })
  const b = await second.wait('follow')
  assert.equal(b.seconds, 13)
  assert.deepEqual(sleeps, [12000, 13000])
  assert.equal(JSON.parse(readFileSync(stateFile, 'utf8')).follow, 13)
})

test('dy_mutual 和共享抖音搜索脚本都调用对应动作的随机等待', () => {
  const source = readFileSync(new URL('../components/ego/dy-mutual.js', import.meta.url), 'utf8') +
    readFileSync(new URL('../components/ego/dy-search.js', import.meta.url), 'utf8')
  for (const key of Object.keys(expected)) {
    assert.ok(source.includes(`pace('${key}')`), '没有接入随机等待：' + key)
  }
  assert.ok(source.includes("searchDouyinKeyword(home, String(cfg.keyword || ''), { tab: cfg.tab || 'general', pace })"))
  assert.ok(source.includes("await pace('message_input')"))
})
