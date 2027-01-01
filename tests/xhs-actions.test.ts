import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { ACTIONS, waitReplyEditor } from '../components/ego/xhs-actions.js';

test('小红书未授权的留言在打开编辑器前拒绝', async () => {
  for (const flags of [{}, {armed:false}, {armed:true,dryRun:true}]) {
    const result = await ACTIONS.reply_comment(null,{...flags,comment_id:'c1',text:'测试'},{});
    assert.equal(result.code, 'notAuthorized');
  }
});

test('只读当前回复框，等正文连续匹配两次，拒绝焦点丢失、草稿与换人', async () => {
  const expected = { label: '回复对象', quoted: '问课', text: '预设' };
  const values = ['', '预设', '预', '预设', '预设'];
  const field = { innerText: '', contains: () => false };
  const bar = { querySelector: (sel: string) => sel === '#content-textarea' ? field :
    { innerText: sel.endsWith('.reply') ? expected.label : expected.quoted } };
  const document = { activeElement: field as unknown, querySelectorAll: () => [bar] };
  const page = { evaluate(fn: Function, arg: unknown) {
    field.innerText = values.shift() ?? '已有草稿';
    return runInNewContext('(' + fn + ')(arg)', { document, arg });
  } };
  assert.equal(await waitReplyEditor(page, expected), 'match');
  assert.equal(values.length, 0);
  assert.equal(await waitReplyEditor(page, { ...expected, text: '' }), 'draft');
  assert.equal(await waitReplyEditor(page, { ...expected, label: '别人' }), 'changed');
  document.activeElement = null;
  assert.equal(await waitReplyEditor(page, expected), 'focusLost');
});

/* 小红书站点动作目录与实现。
 * 盯住四件事：
 *  - 目录声明和实现一一对应，参数/成功判据不能缺；
 *  - 回复图标和回复数字不能混（数字只是展开，图标才是回复）；
 *  - 回复目标核对要能挡住「点错人」和「引用错评论」；
 *  - 风控分类顺序正确：验证码优先于登录，频控不靠刷新解决。 */

interface CatalogAction {
  id: string;
  group: string;
  summary: string;
  params: string[];
  pass: string;
  impl: string;
}

interface Catalog {
  name: string;
  version: number;
  host: string;
  actions: CatalogAction[];
}

const root = new URL('../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');

const catalog = JSON.parse(read('components/ego/xhs-actions.json')) as Catalog;
const actionsSource = read('components/ego/xhs-actions.js');
const flowSource = read('components/ego/xhs-flow.js');

const actions = await import('../components/ego/xhs-actions.js') as {
  ACTIONS: Record<string, unknown>;
  buildReplyLocators: (id: string) => {
    comment: string;
    icon: { kind: string; value: string };
    count: { kind: string; value: string };
    bar: string;
    editor: string;
    submit: string;
    cancel: string;
  };
  replyTargetMatches: (label: string, quoted: string, nickname: string, text: string) => boolean;
  classifyRisk: (input?: Record<string, unknown>) => string | null;
  budgetGate: (input?: Record<string, unknown>) => { ok: boolean; code?: string; reason?: string };
  budgetSnapshot: (input?: Record<string, unknown>) => Record<string, number | null>;
};

test('动作目录与实现一一对应', () => {
  assert.equal(catalog.name, 'xhs-actions');
  assert.equal(catalog.host, 'www.xiaohongshu.com');

  const declared = new Set(catalog.actions.map((action) => action.impl));
  const implemented = new Set(Object.keys(actions.ACTIONS));
  assert.deepEqual([...declared].sort(), [...implemented].sort(), '目录声明与实现不一致');
  assert.ok(declared.size >= 13, '动作数量不足：' + declared.size);
});

test('每个动作都写了参数和成功判据', () => {
  for (const action of catalog.actions) {
    assert.ok(action.id && action.group && action.summary, `动作缺字段: ${JSON.stringify(action)}`);
    assert.ok(Array.isArray(action.params), `动作缺参数说明: ${action.id}`);
    assert.ok(action.pass && action.pass.length > 4, `动作缺成功判据: ${action.id}`);
    assert.equal(typeof actions.ACTIONS[action.impl], 'function', `动作没实现: ${action.impl}`);
  }
});

test('回复图标与回复数字是两套定位，不能混用', () => {
  for (const id of ['abc', 'comment-abc']) {
    const loc = actions.buildReplyLocators(id);
    assert.equal(loc.comment, '#comment-abc');
    assert.equal(loc.icon.value, '#comment-abc .reply .reply-icon');
    assert.equal(loc.count.value, '#comment-abc .reply .count');
    assert.notEqual(loc.icon.value, loc.count.value);
    assert.match(loc.submit, /btn\.submit/);
    assert.match(loc.cancel, /btn\.cancel/);
    assert.equal(loc.editor, '#content-textarea');
  }
});

test('回复目标核对能挡住点错人和引用错评论', () => {
  const target = '你好，怎么联系呀';
  assert.equal(actions.replyTargetMatches('回复 小柚子💋', target, '小柚子💋', target), true);
  assert.equal(actions.replyTargetMatches('回复 别人', target, '小柚子💋', target), false);
  assert.equal(actions.replyTargetMatches('回复 小柚子同学', target, '小柚子', target), false);
  assert.equal(actions.replyTargetMatches('回复 小柚子：', target, '小柚子', target), true);
  assert.equal(actions.replyTargetMatches('回复 小柚子💋', '完全不同的评论', '小柚子💋', target), false);
  assert.equal(actions.replyTargetMatches('回复 小柚子💋', target, '', target), false);
  // 引用区被截断时按前缀通过
  assert.equal(actions.replyTargetMatches('回复 小柚子💋', '你好，怎么联', '小柚子💋', target), true);
  // 没有原文时只看昵称
  assert.equal(actions.replyTargetMatches('回复 小柚子💋', '', '小柚子💋', ''), true);
});

test('风控分类顺序正确', () => {
  const base = { href: 'https://www.xiaohongshu.com/explore', bodyText: '正常内容', hasProfileLink: true };
  assert.equal(actions.classifyRisk({ ...base, hasCaptcha: true, bodyText: '请完成安全验证' }), 'captcha');
  assert.equal(actions.classifyRisk({ ...base, href: 'https://www.xiaohongshu.com/website-login' }), 'login');
  assert.equal(actions.classifyRisk({ ...base, hasLoginContainer: true }), 'login');
  assert.equal(actions.classifyRisk({ ...base, bodyText: '操作频繁，请稍后再试' }), 'rate');
  assert.equal(actions.classifyRisk({ ...base, bodyText: '当前笔记暂时无法浏览' }), 'noteUnavailable');
  assert.equal(actions.classifyRisk({ href: 'https://example.com/', bodyText: '' }), 'network');
  assert.equal(actions.classifyRisk(base), null);
});

test('停止闸门覆盖时间、动作数、留言数和人工 STOP', () => {
  const config = { maxDurationMs: 600_000, maxOps: 10, maxWrites: 3 };
  assert.deepEqual(actions.budgetGate({ now: 1000, startedAt: 1000, config }), { ok: true });
  assert.equal(actions.budgetGate({ now: 601_001, startedAt: 1000, config }).code, 'budgetExceeded');
  assert.equal(actions.budgetGate({ now: 1000, startedAt: 1000, ops: 10, config }).code, 'opsLimit');
  assert.equal(actions.budgetGate({ now: 1000, startedAt: 1000, writes: 3, config }).code, 'writesLimit');
  assert.deepEqual(actions.budgetGate({ now:1000, startedAt:1000, failures:3, config }),{ok:true});
  assert.equal(actions.budgetGate({ stopped: true, config }).code, 'stopped');

  const snapshot = actions.budgetSnapshot({ now: 31_000, startedAt: 1000, ops: 2, writes: 1, config });
  assert.equal(snapshot.elapsedMs, 30_000);
  assert.equal(snapshot.remainingMs, 570_000);
});

test('写动作先核对再输入、发送后回读，dry-run 不点发送', () => {
  for (const text of ['armed !== true', 'targetMismatch', 'valueNotStuck', 'btn.submit', 'btn.cancel',
    'submitUnconfirmed']) {
    assert.ok(actionsSource.includes(text), `回复动作缺少：${text}`);
  }
  assert.match(actionsSource, /humanClickLocator/, '必须走拟人点击');
  assert.match(actionsSource, /keyboard\.type/, '必须逐字输入');
  assert.match(actionsSource, /replyTargetMatches/, '发送前必须核对目标');
  assert.match(actionsSource, /ourReply/, '发送后必须回读');
  assert.match(actionsSource, /badUrl/, '只允许小红书域名');
  assert.match(actionsSource, /submitUnconfirmed/, '回读不到要返回待核对');
});

test('未确认提交不计已写入，普通动作失败不会累积成平台强停', () => {
  assert.doesNotMatch(flowSource,/maxConsecutiveFailures|skipFailures/);
  assert.match(flowSource, /out\.posted === true/);
  assert.match(flowSource, /out\.ok === true &&[\s\S]{0,120}out\.sent === true/);
  assert.doesNotMatch(flowSource, /out\.posted \|\| out\.code === 'submitUnconfirmed'/);
});

test('调度器复用 ego 空间并支持 end 收尾', () => {
  assert.match(flowSource, /xhs-actions\.js/);
  assert.match(flowSource, /taskSpace/);
  assert.match(flowSource, /space\.json/);
  assert.match(flowSource, /task\.finish\(\{ keep: \[\] \}\)/);
  assert.match(flowSource, /__BEACON_OP__/);
  assert.match(flowSource, /budgetGate/);
  assert.match(flowSource, /stopFile|STOP/);
});

test('动作和调度器不写死本机绝对路径', () => {
  for (const source of [actionsSource, flowSource, JSON.stringify(catalog)]) {
    assert.doesNotMatch(source, /\/Users\/|C:\\\\Users/);
  }
});

test('只按登录用户 ID 标记我方已回复的主评论，同名访客和未展开的回复不算', async () => {
  const { runInNewContext } = await import('node:vm');
  const { ACTIONS } = await import('../components/ego/xhs-actions.js');
  function comment(id: string, uid: string, parent?: string) {
    return {
      id: 'comment-' + id,
      classList: { contains: (name: string) => name === 'comment-item-sub' && !!parent },
      // 只有子评论才在 .parent-comment 内；主评论的外层包装没有 show-more/展开入口。
      closest: () => (parent ? { querySelector: () => ({ id: 'comment-' + parent }) } : null),
      querySelector(selector: string) {
        if (selector.includes('.name')) return {
          innerText: '同名用户',
          getAttribute: (attr: string) => attr === 'data-user-id' ? uid : null,
        };
        return null;
      },
    };
  }
  const mains = [comment('1', 'a'), comment('2', 'b'), comment('3', 'c')];
  const replies = [comment('4', 'self', '1'), comment('5', 'other', '2')];
  const root = {
    querySelectorAll: (selector: string) => selector === '.comment-item-sub' ? replies : [...mains, ...replies],
  };
  const page = {
    evaluate: (fn: Function, args: unknown) => runInNewContext('(' + fn + ')(args)', {
      args, document: { querySelector: () => root },
    }),
  };
  const result = await ACTIONS.read_comments(page, { max: 3 }, { selfName: '同名用户', selfUserId: 'self' });
  assert.deepEqual(Array.from(result.comments as { has_our_reply: boolean }[], r => r.has_our_reply), [true, false, false]);
});

test('回复前后在同一笔记读取目标快照，保留原文，只认当前账号新产生的回复', async () => {
  const { runInNewContext } = await import('node:vm');
  const { readReplySnapshot, newReply } = await import('../components/ego/xhs-actions.js');
  const note = 'a'.repeat(24);
  const own = 'b'.repeat(24);
  const author = 'c'.repeat(24);
  const origin = ' 第一行  🐈\n第二行 ';
  const row = (id: string, user: string, text: string, nickname: string) => ({
    id: 'comment-' + id,
    getAttribute:(key:string)=>key==='data-reply-to-comment-id' && id==='new'?'selected':null,
    closest: () => group, classList: { contains: () => true },
    querySelector(selector: string) {
      if (selector.includes('.name')) return { innerText: nickname, getAttribute: (attr:string) => attr === 'data-user-id' ? user : null };
      if (selector.includes('.note-text')) return { innerText: text.replace(/\s+/g,' '), textContent: text, querySelector: () => null };
      if (selector.includes('.date')) return { innerText: '昨天' };
      return null;
    },
  });
  const target = row('selected',author,origin,'目标昵称');
  const replies = [target, row('old',own,'回复 内容','我'), row('duplicate','unrelated','回复 内容','我')];
  const group = {
    querySelector: () => ({ id:'comment-root' }), querySelectorAll: () => replies,
  };
  const page = {
    location:{pathname:'/search_result/'+note},
    document: { getElementById: () => target, querySelector: () => ({innerText:'笔记标题'}) },
  };
  const snapshot = () => JSON.parse(JSON.stringify(runInNewContext('(' + readReplySnapshot.toString() + ')(args)',
    {...page,args:{commentId:'selected',selfUserId:own}})));
  const before = snapshot();
  assert.equal(newReply(before,null,'回复 内容'),null);
  assert.equal(before.target.comment_text,origin);
  assert.equal(before.target.user_id,author);
  assert.equal(before.target.nickname,'目标昵称');
  assert.equal(before.target.comment_date_text,'昨天');
  assert.equal(before.target.parent_comment_id,'root');
  assert.equal(before.note_id,note);
  assert.equal(newReply(before,snapshot(),'回复 内容'),null);
  replies.push(row('new',own,'回复  \n内容','我'));
  assert.deepEqual(newReply(before,snapshot(),'回复 内容'),{comment_id:'new',text:'回复  \n内容',reply_to:'selected'});
  const sibling = snapshot();
  sibling.replies.at(-1).reply_to = 'sibling';
  assert.equal(newReply(before,sibling,'回复 内容'),null);
  delete sibling.replies.at(-1).reply_to;
  assert.equal(newReply(before,sibling,'回复 内容'),null);
  const changed = snapshot();
  changed.target.user_id = own;
  assert.equal(newReply(before,changed,'回复 内容'),null);
  page.location.pathname='/explore/'+'d'.repeat(24);
  assert.equal(newReply(before,snapshot(),'回复 内容'),null);
  page.location.pathname='/explore/'+note;
  replies.push(row('ambiguous',own,'回复 内容','我'));
  assert.equal(newReply(before,snapshot(),'回复 内容'),null);
});

test('评论区私信先关注并回读确认，已关注则跳过，随后才允许进入私信会话', () => {
  const start = actionsSource.indexOf('async function dm_comment_user');
  const end = actionsSource.indexOf('export const ACTIONS');
  assert.ok(start > 0 && end > start);
  const fn = actionsSource.slice(start, end);
  assert.match(fn, /commentDmFollowPolicy\(profile\)/);
  assert.match(fn, /alreadyFollowed/);
  assert.match(fn, /action: 'follow'/);
  assert.match(fn, /humanClickLocator\(home, follow\.loc/);
  assert.match(fn, /followedState\.relation !== 'followed'/);
  assert.match(fn, /followUnconfirmed/);
  assert.match(fn, /commentDmAfterFollowPolicy\(profile\)/);
  assert.ok(fn.indexOf('commentDmFollowPolicy(profile)') < fn.indexOf('const chatPopup'));
  assert.ok(fn.indexOf("if (afterFollow !== 'send')") < fn.indexOf('const chatPopup'));
  assert.match(fn, /if \(afterFollow !== 'send'\) return skip\(afterFollow, \{ followed: true \}\)/);
  assert.match(fn.slice(fn.indexOf('const chatPopup')), /followed: true/);
});

test('会话匹配不足以证明 Enter 可用，遮挡、禁用、已有草稿均不解除控件故障',async()=>{
  const {readMutualChat}=await import(new URL('../components/ego/xhs-actions.js',import.meta.url).href)
  const shown={getBoundingClientRect:()=>({width:80,height:30,left:10,top:10,right:90,bottom:40})}
  let covered=false
  const editor={...shown,innerText:'',disabled:false,getAttribute:()=> 'true',contains:(hit:unknown)=>hit===editor}
  const list={...shown,querySelectorAll:()=>[]}
  const root={...shown,querySelectorAll:()=>[editor],querySelector:(s:string)=>s.includes('editor')?editor:s.includes('msg-list')?list:{innerText:'用户'}}
  const active={...shown,getAttribute:()=>'buyer'}
  const document={querySelectorAll:(s:string)=>s.includes('conv-item')?[active]:[root],elementFromPoint:()=>covered?root:editor}
  const read=()=>runInNewContext('('+readMutualChat+')({target:"buyer",action:"inspect"})',{
    URL,location:new URL('https://www.xiaohongshu.com/chat/buyer'),document,innerWidth:800,innerHeight:600,getComputedStyle:()=>({})})
  assert.ok(read().enterReady)
  covered=true
  assert.ok(read().matched && !read().enterReady)
  covered=false
  editor.disabled=true
  assert.ok(!read().enterReady)
  editor.disabled=false
  editor.innerText='保留'
  assert.ok(!read().enterReady)
  assert.equal(editor.innerText,'保留')
})
