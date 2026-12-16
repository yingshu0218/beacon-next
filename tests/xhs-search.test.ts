import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { ACTIONS, readSearchControl } from '../components/ego/xhs-actions.js'

const origin = 'https://www.xiaohongshu.com'
const keyword = '集美 办公室'
const encoded = encodeURIComponent(keyword)

// 发现页同时挂着隐藏的旧框、隐藏的顶栏、测高副本和真正可输入的 textarea。
function fixture() {
  const field = (id: string, width: number, top = 79) => ({
    tagName: id === 'search-input' ? 'INPUT' : 'TEXTAREA',
    id, width, top, type: 'text', value: '', disabled: false, readOnly: false,
    getBoundingClientRect() { return { width: this.width, height: 24, top: this.top, left: 300 } },
    closest: (selector: string) => selector.includes('[class*="search"') ? {} : null,
    matches: (selector: string) => !!id && selector.includes('textarea#' + id),
    contains(hit: unknown) { return hit === this },
  })
  const old = field('search-input', 0, 12)
  const header = field('search-input-ai', 0, 42)
  const copy = field('', 752)
  const feed = field('search-input-in-feeds', 752)
  const fields = [old, header, copy, feed]
  const location = new URL(origin + '/explore')
  const document = {
    activeElement: null as typeof feed | null,
    blocked: false,
    covered: false,
    querySelector(selector: string) {
      return this.blocked && selector.includes('#noteContainer') ? {} : null
    },
    querySelectorAll(selector: string) {
      if (selector.startsWith('input#search-input')) return fields
      if (selector.startsWith('#search-input,')) return [old, header, feed]
      return []
    },
    elementFromPoint(_x: number, y: number) {
      if (this.covered) return null
      return fields.find(el => el !== copy && el.width && y >= el.top && y < el.top + 24)
    },
  }
  const evaluate = (fn: Function, args?: unknown) => runInNewContext('(' + fn + ')(args)', {
    args, URL, location, document, innerHeight: 956, innerWidth: 1920, getComputedStyle: () => ({}),
  })
  const control = (params = {}) => evaluate(readSearchControl, { comments: true, ...params })
  return { old, header, copy, feed, fields, location, document, evaluate, control }
}

test('留言和互关选择唯一可点击的搜索框，兼容发现页、顶栏和旧版', () => {
  const { control, feed, header, old, document, location } = fixture()
  assert.equal(control().nth, 3)
  assert.equal(control({ comments: false }).nth, 3)
  assert.equal(control({ point: { x: 600, y: 130 } }).kind, undefined)
  old.width = 320
  assert.equal(control().stage, 'search_multiple')
  feed.width = 0
  assert.equal(control().nth, 0)
  old.width = 0
  header.width = 320
  assert.equal(control().nth, 1)
  header.readOnly = true
  assert.equal(control().kind, undefined)
  header.readOnly = false
  document.covered = true
  assert.equal(control().stage, 'search_covered')
  document.covered = false
  document.blocked = true
  assert.equal(control().stage, 'search_blocked')
  document.blocked = false
  location.pathname = '/chat'
  assert.equal(control().kind, undefined)
})

test('真实搜索动作在聚焦后能切换到顶栏，回读失败不按回车', async () => {
  for (const loseFocus of [false, true]) {
    const { header, feed, document, evaluate, location } = fixture()
    const presses: string[] = []
    const page = {
      url: async () => location.href,
      evaluate,
      keyboard: {
        press: async (key: string) => {
          presses.push(key)
          if (key === 'Enter') location.href = origin + '/search_result_ai?keyword=' + encodeURIComponent(encoded)
        },
        type: async (text: string) => {
          assert.equal(document.activeElement, header)
          header.value = text
          if (loseFocus) document.activeElement = null
        },
      },
      waitForURL: async (re: RegExp) => assert.match(location.href, re),
      waitForSelector: async (selector: string) => assert.equal(selector, 'section.note-item >> nth=0'),
    }
    const result = await ACTIONS.search(page, { keyword }, {
      comments: true,
      human: { profiles: { browse: { delayMinMs: 1, delayMaxMs: 1, delayTailChance: 0 } } },
      previewClick: async (_selector: string, nth: number) => {
        assert.equal(nth, 3)
        feed.width = 0
        header.width = 752
        document.activeElement = header
        return { ok: true }
      },
    })
    assert.equal(result.ok, !loseFocus)
    assert.equal(presses.filter(k => k === 'Enter').length, loseFocus ? 0 : 1)
    if (loseFocus) assert.equal(result.code, 'valueNotStuck')
  }
})

test('结果页只接受原词和一至两次编码，拒绝错词、错误站点、详情层和可见输入冲突', async () => {
  const { location, evaluate, feed, old, document } = fixture()
  const valid = async (path: string) => {
    location.href = new URL(path, origin).href
    return (await ACTIONS.list_notes({ evaluate }, { keyword }, {})).ok
  }
  old.value = '隐藏旧值'
  assert.equal(await valid('/search_result?keyword=' + encoded), true)
  const path = '/search_result_ai?keyword=' + encodeURIComponent(encoded)
  assert.equal(await valid(path), true)
  assert.equal(await valid('/search_result_ai?keyword=' + encodeURIComponent(encodeURIComponent(encoded))), false)
  assert.equal(await valid('/search_result_ai?keyword=%ZZ'), false)
  assert.equal(await valid(path + '&keyword=other'), false)
  assert.equal(await valid('https://example.org' + path), false)
  assert.equal(await valid('/explore?keyword=' + encoded), false)
  feed.value = '其他词'
  assert.equal(await valid(path), false)
  feed.value = keyword
  assert.equal(await valid('/search_result_ai?keyword=other'), false)
  document.blocked = true
  assert.equal(await valid(path), false)
})
