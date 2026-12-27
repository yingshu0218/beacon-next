/* 小红书 · 单 op 调度器（ego 侧）
 *
 * 与 chat-flow.js / screen-flow.js 同构：每次调用只做一个动作，stdout 一行 JSON。
 * 动作实现集中在 xhs-actions.js；这里只负责：
 *   - 复用/创建 ego 任务空间（space.json 存 spaceId，跨 op 保留页面）；
 *   - 读 xhs-human.json 的节奏参数；
 *   - 按 op 调动作，记录登录用户 ID 和昵称，end 时校验归属再关空间。
 *
 * 占位符由插件渲染（见 worker-dsh/native 的模块），脚本里不写死任何本机路径。
 */

const fs = await import('node:fs/promises');
const path = await import('node:path');
const ROOT = "__BEACON_WORKSPACE__";
const STATE = "__BEACON_STATE__";
const SCRIPTS = "__BEACON_SCRIPTS_URL__";
const cfg = __BEACON_OP__;
const OP = cfg && cfg.op ? String(cfg.op) : '';

const { ACTIONS, budgetGate, budgetSnapshot } = await import(`${SCRIPTS}/xhs-actions.js`);
const { usageGate, bumpUsage } = await import(`${SCRIPTS}/xhs-ledger.js`);

const SPACE_DIR = `${STATE}/xhs`;
const spaceFile = `${SPACE_DIR}/space.json`;
await fs.mkdir(SPACE_DIR, { recursive: true }).catch(() => {});
await fs.mkdir(`${ROOT}/data/xhs`, { recursive: true }).catch(() => {});

let state = {};
try {
  state = JSON.parse(await fs.readFile(spaceFile, 'utf8'));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

let human = {};
try {
  // SCRIPTS 是 file URL，fs 读字符串会把 file:// 当普通路径；这里换成 URL 再读
  const base = SCRIPTS.endsWith('/') ? SCRIPTS : `${SCRIPTS}/`;
  human = JSON.parse(await fs.readFile(new URL('xhs-human.json', base), 'utf8'));
} catch { /* 参数缺失时用 human.js 的默认值 */ }

// 发送数、时长和单篇上限来自本次冻结的执行单。收起详情不消耗下一次提交的预算。
const budgetConfig = { ...human.runBudget,
  maxDurationMs: Math.max(1, cfg.deadline - (state.startedAt || Date.now())),
  ...(cfg.mutual && {maxConsecutiveFailures:0}),
  maxOps: Math.max(2000, cfg.maxReplies * 20),
  maxWrites: OP === 'reply_comment' || OP === 'dm_comment_user' ? cfg.maxReplies : 0,
};
const STOP_FILE = cfg.stopFile || `${SPACE_DIR}/${budgetConfig.stopFile || 'STOP'}`;
const LIMITS = human.limits || {};
const LEDGER_FILE = cfg.ledgerFile || `${STATE}/ledger/xiaohongshu_leads.json`;
const ACCOUNT = cfg.accountId || 'local';

async function loadLedger() {
  try { return JSON.parse(await fs.readFile(LEDGER_FILE, 'utf8')); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return { version: 1, updatedAt: null, accounts: {} };
  }
}
async function saveLedger(ledger) {
  await fs.mkdir(path.dirname(LEDGER_FILE), { recursive: true }).catch(() => {});
  const temporary = LEDGER_FILE + '.tmp';
  await fs.writeFile(temporary, JSON.stringify(ledger, null, 2), 'utf8');
  await fs.rename(temporary, LEDGER_FILE);
}

async function saveState() {
  await fs.writeFile(spaceFile, JSON.stringify(state, null, 2), 'utf8');
}

function emit(value) {
  console.log(JSON.stringify(value));
}

/* STOP 是人工闸门：在开空间之前就拦住，避免为了「停」反而多开一个浏览器空间 */
if (OP !== 'end' && await fs.access(STOP_FILE).then(() => true).catch(() => false)) {
  emit({
    op: OP, ok: false, code: 'stopped', stop: true, reason: 'STOP 文件存在',
    budget: budgetSnapshot({
      startedAt: state.startedAt, ops: state.ops || 0,
      writes: state.writes || 0, failures: state.failures || 0, config: budgetConfig,
    }),
  });
  process.exit(0);
}

if (OP === 'end' && !state.spaceId && !cfg.spaceId) {
  emit({ op: 'end', ok: true, closed: false, error: 'noSpace' });
  process.exit(0);
}

if (!cfg.profileId || !cfg.spaceName || !cfg.accountId) throw Error('missing account binding');
const checkOp = OP === 'check' || (OP === 'mutual_user' && cfg.step === 'check');
let task;
if (state.spaceId) {
  const entry = (await listTaskSpaces()).find(s => s.id === state.spaceId);
  if (!entry || entry.name !== cfg.spaceName || entry.ownership !== 'agent' || state.profileId !== cfg.profileId || (entry.profileId && entry.profileId !== cfg.profileId)) {
    emit({ op: OP, ok: false, code: 'spaceUnavailable' });
    process.exit(0);
  }
  task = await taskSpace(state.spaceId);
} else {
  if (!checkOp) throw Error('missing task space');
  if (cfg.projectSpace && (await listTaskSpaces()).some(space => space.name === cfg.spaceName)) {
    emit({ op: OP, ok: false, code: 'SPACE_UNAVAILABLE' });
    process.exit(0);
  }
  task = await taskSpace(cfg.spaceName, { profileId: cfg.profileId });
  state = { spaceId: task.spaceId, profileId: cfg.profileId };
  await saveState();
}

if (OP === 'end') {
  const spaces = await listTaskSpaces().catch(() => []);
  const entry = spaces.find((row) => row.id === task.spaceId);
  let closed = false;
  let error = null;
  try {
    if (entry && entry.ownership === 'agent') {
      await task.finish({ keep: [] });
      closed = true;
    } else {
      error = 'ownership:' + (entry ? entry.ownership : 'missing');
    }
  } catch (e) {
    error = String(e && e.message ? e.message : e);
  }
  if (closed) await fs.rm(spaceFile, { force: true }).catch(() => {});
  emit({ op: 'end', ok: closed, closed, spaceId: task.spaceId, error });
  process.exit(0);
}

const page = task.page('p1');
if (!cfg.comments || !Number.isFinite(cfg.deadline) || Date.now() >= cfg.deadline) {
  emit({op:OP,ok:false,code:'expired'});
  process.exit(0);
}

const now = Date.now();
if (!state.startedAt) state.startedAt = now;
const gate = budgetGate({
  now,
  startedAt: state.startedAt,
  ops: state.ops || 0,
  writes: state.writes || 0,
  failures: state.failures || 0,
  config: budgetConfig,
});

if (!gate.ok) {
  const budget = budgetSnapshot({
    now, startedAt: state.startedAt, ops: state.ops || 0,
    writes: state.writes || 0, failures: state.failures || 0, config: budgetConfig,
  });
  // 评论私信保留原会话及草稿，预算停止不能清理未决现场。
  let closed = false;
  if(!cfg.reviewIdentity) try {
    const spaces = await listTaskSpaces().catch(() => []);
    const entry = spaces.find((row) => row.id === task.spaceId);
    if (entry && entry.ownership === 'agent') {
      await task.finish({ keep: [] });
      closed = true;
      await fs.rm(spaceFile, { force: true }).catch(() => {});
    }
  } catch { /* 收尾失败不影响停止结果 */ }
  emit({ op: OP, ok: false, code: gate.code, stop: true, reason: gate.reason, budget, closed });
  process.exit(0);
}

let pacing = null, mutualNap;
if (cfg.mutual === true || cfg.pacingStateFile) {
  const { createXhsPacer } = await import(`${SCRIPTS}/xhs-pacing.js`);
  const nap=cfg.waitFile ? (await import(SCRIPTS+'/mutual-wait.js')).mutualWait(cfg.waitFile) : undefined
  pacing = createXhsPacer({ stateFile: cfg.pacingStateFile || '',sleep:nap });
  mutualNap=nap
}
const ctx = {
  task,
  page,
  human,
  comments: true,
  mutual: cfg.mutual === true,
  reviewIdentity: cfg.reviewIdentity === true,
  mutualNap,
  expectedAccount: ACCOUNT,
  mutualWrite: cfg.mutualWrite === true,
  state,
  stopped: async () => Date.now() >= cfg.deadline || fs.access(STOP_FILE).then(() => true, error => error.code !== 'ENOENT'),
  selfUserId: state.selfUserId || null,
  spaceId: task.spaceId,
};
if (pacing) {
  ctx.pace = async key => {
    if (await ctx.stopped()) throw Error('stopped');
    if (Date.now() >= cfg.deadline) throw Error('expired');
    const result = await pacing.wait(key);
    if (await ctx.stopped()) throw Error('stopped');
    if (Date.now() >= cfg.deadline) throw Error('expired');
    return result;
  };
}

state.ops = (state.ops || 0) + 1;

// 仅保留按账号累计的搜索和打开用量。用户去重和提交回执由客户端按项目、笔记维护。
const ledger = await loadLedger();
let skip = null;
if (!checkOp && state.selfUserId !== ACCOUNT) skip = {code:cfg.reviewIdentity && !state.selfUserId?'identityUncertain':'accountMismatch'};
const pageRisk=!checkOp && await page.evaluate(() => {
  const warnings = [...document.querySelectorAll('.reds-toast,[class*="toast"]')].map(n => n.innerText).join(' ');
  if (location.origin !== 'https://www.xiaohongshu.com') return 'wrongSite';
  if (/扫码验证\s*为保护账号安全[\s\S]{0,100}扫码验证身份/.test(document.body?.innerText || '') ||
      document.querySelector('#captcha,.captcha,iframe[src*="captcha"]')) return 'captcha';
  if (document.querySelector('.login-modal,.login-container')) return 'loginRequired';
  if (/请求过于频繁|操作频繁|访问频繁|操作过快|稍后再试|系统繁忙/.test(warnings)) return 'rateLimit';
});
if(pageRisk) skip={code:cfg.reviewIdentity?pageRisk:'blocked'};
const existingChat=cfg.reviewIdentity && OP==='inspect_comment_user' && ['review','release'].includes(cfg.view);
const reuseNote=cfg.reviewIdentity && OP==='open_note' && cfg.reuseNote;
if (!skip && !existingChat && (reuseNote || ['read_comments','scroll_comments','reply_comment','inspect_comment_user','dm_comment_user','expand_replies','close_note'].includes(OP))) {
  const current = new URL(await page.url()).pathname.match(/^\/(?:search_result(?:_ai)?|explore)\/([a-f0-9]{24})\/?$/)?.[1];
  if (!current || state.opened?.id !== current || cfg.expectedNoteId !== current) skip = {code:'noteChanged'};
}
if (!skip && (OP === 'reply_comment' || OP === 'dm_comment_user') && (!cfg.armed || cfg.dryRun !== false || cfg.selfUserId !== ACCOUNT ||
    !cfg.expectedUserId || cfg.expectedUserId === ACCOUNT || cfg.expectedUserId === state.opened?.author ||
    !(state.opened?.sent < cfg.perNoteLimit) || !((state.writes || 0) < cfg.maxReplies))) skip = {code:'notAllowed'};
if (!skip && !reuseNote && (OP === 'search' || OP === 'open_note')) {
  const field = OP === 'search' ? 'searches' : 'noteOpens';
  const usage = usageGate(ledger, { accountId: ACCOUNT, field, limits: LIMITS, now: Date.now() });
  if (!usage.ok) skip = { code: usage.code, detail: usage.detail };
}
if (skip) {
  const budget = budgetSnapshot({
    now: Date.now(), startedAt: state.startedAt, ops: state.ops,
    writes: state.writes || 0, failures: state.failures || 0, config: budgetConfig,
  });
  emit({ op: OP, ok: true, skipped: true, beforeSubmit: true, exhausted: skip.code === 'dailyLimit',
    code: skip.code, detail: skip.detail, budget });
  await saveState();
  process.exit(0);
}

let out;
const action = ACTIONS[OP];
if (typeof action !== 'function') {
  out = { op: OP, ok: false, code: 'unknownOp' };
} else {
  try {
    out = await action(page, cfg, ctx);
  } catch (e) {
    if(cfg.reviewIdentity) {
      const {pageFailure}=await import(SCRIPTS+'/comment-pages.js');
      out={op:OP,ok:false,...await pageFailure(task,OP,e)};
    } else out = { op: OP, ok: false, code: 'exception', message: String(e && e.message ? e.message : e).slice(0, 400) };
  }
}

// 进入编辑器后，必须核实已取消且仍在原账号和笔记上，才可跳过单条。
if (OP === 'reply_comment' && !out.ok && !ctx.mayHaveSubmitted) {
  out.beforeSubmit = true;
  out.skipTarget = (!ctx.openingEditor && ['notFound', 'targetMismatch'].includes(out.code)) ||
    (['valueNotStuck', 'editorMissing'].includes(out.code) && out.canceled === true && !out.posted && !out.risk);
}

// 目标不符/找不到属于「跳过」，不计入连续失败；真正执行失败才累计
const skipFailures = new Set(['targetMismatch', 'replyBarMissing', 'notFound', 'noResult', 'commentClosed', 'dryRun', 'submitUnconfirmed']);
if (cfg.reviewIdentity) {
  skipFailures.add('identityUncertain');
  // 卡片和详情仍处于原页面时可重新观察，不累计成平台强停。
  for (const code of ['searchDetailOpen','searchStillOnExplore','searchRouteChanged','searchUserTab','searchKeywordInvalid',
    'searchKeywordMismatch','searchKeywordMissing','searchFieldMismatch','searchInputMissing','search_multiple','search_covered',
    'cardChanged','scrollRegionMissing','scrollRegionChanged']) skipFailures.add(code);
}
if (out && out.ok) state.failures = 0;
else if (out && !skipFailures.has(out.code)) state.failures = (state.failures || 0) + 1;
if (budgetConfig.maxConsecutiveFailures && state.failures >= budgetConfig.maxConsecutiveFailures)
  out.stop = true;
if ((OP === 'reply_comment' || OP === 'dm_comment_user') && cfg.armed === true && out && out.ok === true &&
    (OP === 'reply_comment' ? out.posted === true : out.sent === true)) {
  state.writes = (state.writes || 0) + 1;
  state.opened.sent++;
}
if (checkOp && !((cfg.mutual || cfg.reviewIdentity) && out?.code==='identityUncertain')) state.selfUserId = out?.ok ? out.self_user_id || out?.identity || null : null;

/* 成功的动作才记账；失败/跳过不占额度，避免一次网络抖动把当天额度吃掉 */
let ledgerChanged = false;
if (out && (out.ok || out.code === 'submitUnconfirmed')) {
  if (OP === 'search') { bumpUsage(ledger, { accountId: ACCOUNT, field: 'searches', now: Date.now() }); ledgerChanged = true; }
  if (OP === 'open_note' && !reuseNote) { bumpUsage(ledger, { accountId: ACCOUNT, field: 'noteOpens', now: Date.now() }); ledgerChanged = true; }
}
if (ledgerChanged) await saveLedger(ledger);

out.budget = budgetSnapshot({
  now: Date.now(), startedAt: state.startedAt, ops: state.ops,
  writes: state.writes || 0, failures: state.failures || 0, config: budgetConfig,
});
await saveState();
out.spaceId=task.spaceId;
emit(out);
