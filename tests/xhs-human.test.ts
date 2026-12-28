import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

/* 小红书拟人操作指令与参数。
 *
 * 这两份文件是动作层和后续任务会话的共同口径：
 *  - docs/operations/xiaohongshu-human-ops.md 写「遇到什么、先做什么、什么时候停」；
 *  - components/ego/xhs-human.json 写节奏、停留和恢复预算。
 * 这里盯住三件容易漂移的事：参数区间合法、文档把五类异常说全、恢复策略与文档一致。 */

interface HumanProfile {
  delayMedianMs: number;
  delaySigma: number;
  delayMinMs: number;
  delayMaxMs: number;
  delayTailChance: number;
  delayTailFactor: [number, number];
  delayTailCapMs: number;
}

interface HumanConfig {
  name: string;
  version: number;
  basedOn: string;
  profiles: Record<string, HumanProfile>;
  dwellMs: Record<string, [number, number]>;
  runBudget: { stopFile:string };
  limits: { searchesPerDay:number|null; noteOpensPerDay:number|null };
}

const root = new URL('../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');

const config = JSON.parse(read('components/ego/xhs-human.json')) as HumanConfig;
const doc = read('docs/operations/xiaohongshu-human-ops.md');
const humanSource = read('components/ego/human.js');

const delayKeys: (keyof HumanProfile)[] = [
  'delayMedianMs', 'delaySigma', 'delayMinMs', 'delayMaxMs',
  'delayTailChance', 'delayTailFactor', 'delayTailCapMs',
];

test('拟人参数只覆盖 human.js 认识的间隔字段，且区间合法', () => {
  assert.equal(config.name, 'xhs-human');
  assert.equal(config.basedOn, 'human.js');

  for (const name of ['browse', 'act']) {
    const profile = config.profiles[name];
    assert.ok(profile, `缺少 ${name} profile`);
    for (const key of delayKeys) {
      assert.ok(profile[key] !== undefined, `${name} 缺少 ${key}`);
      assert.match(humanSource, new RegExp(`\\b${key}\\b`), `human.js 不认识 ${key}`);
    }
    assert.ok(profile.delayMinMs < profile.delayMedianMs, `${name} 下限必须小于中位数`);
    assert.ok(profile.delayMedianMs < profile.delayMaxMs, `${name} 中位数必须小于上限`);
    assert.ok(profile.delaySigma > 0 && profile.delaySigma < 1, `${name} sigma 必须在 (0,1)`);
    assert.ok(profile.delayTailFactor[0] >= 1 && profile.delayTailFactor[1] >= profile.delayTailFactor[0],
      `${name} 长尾倍数非法`);
    assert.ok(profile.delayTailCapMs > profile.delayMaxMs, `${name} 长尾封顶必须大于常规上限`);
  }

  assert.equal(config.profiles.browse?.delayMedianMs, 5000);
  assert.equal(config.profiles.act?.delayMedianMs, 20000);
});

test('停留时间都是合法区间，读完一篇笔记明显长于翻卡片', () => {
  for (const [name, range] of Object.entries(config.dwellMs)) {
    assert.ok(Array.isArray(range) && range.length === 2, `${name} 必须是 [min,max]`);
    assert.ok(range[0] >= 0 && range[1] >= range[0], `${name} 区间非法`);
  }
  assert.ok(config.dwellMs.note![0] >= config.dwellMs.card![1], '读笔记停留应长于卡片浏览');
  assert.ok(config.dwellMs.beforeSend![1] >= 1000, '发送前至少留 1 秒确认');
});

test('本机保留 STOP，预算从任务计算，无自动刷新或固定回复配额', () => {
  assert.deepEqual(config.runBudget,{stopFile:'STOP'});
  assert.equal('recovery' in config,false);
  assert.deepEqual(Object.keys(config.limits).sort(),['noteOpensPerDay','searchesPerDay']);
});

test('每日搜索和开笔记额度可设为不设限', () => {
  assert.equal(config.limits.searchesPerDay, null);
  assert.equal(config.limits.noteOpensPerDay, null);
});

test('文档把五类异常逐条说清楚', () => {
  for (const heading of ['### 1.1', '### 1.2', '### 1.3', '### 1.4', '### 1.5']) {
    assert.ok(doc.includes(heading), `缺少小节 ${heading}`);
  }
  for (const text of [
    '回复条没出现', '昵称不符', '引用不符',
    '输入回读不一致', '读不到自己的子评论',
    '同类异常', '关键选择器缺失',
  ]) {
    assert.ok(doc.includes(text), `文档没有解释：${text}`);
  }
});

test('平台风险立即停止，禁止自动过验证和刷新重试', () => {
  assert.match(doc,/验证码、登录失效或频控.*立即停止.*不刷新.*不自动过验证/);
  assert.match(doc, /发送结果未知[\s\S]{0,80}不盲重发|先核对[\s\S]{0,40}是否已经发出去/,
    '发送结果未知要先核对再决定');
});

test('文档覆盖动作层需要的失败码和核对要求', () => {
  for (const code of ['NETWORK_ERROR', 'RISK_CONTROL', 'LOGIN_EXPIRED', 'RATE_LIMITED',
    'EXECUTOR_ERROR', 'SUBMIT_NOT_CONFIRMED', 'SITE_CHANGED']) {
    assert.ok(doc.includes(code), `文档缺少失败码 ${code}`);
  }
  assert.match(doc,/未提交/);
});

test('指令文件不写死本机绝对路径', () => {
  assert.doesNotMatch(doc, /\/Users\/|C:\\\\Users/);
  assert.doesNotMatch(JSON.stringify(config), /\/Users\/|C:\\\\Users/);
});
