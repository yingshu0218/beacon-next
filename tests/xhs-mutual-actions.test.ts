import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import * as actions from '../components/ego/xhs-actions.js';

const runInPage = (fn: Function, arg: unknown, globals: Record<string, unknown>) =>
  runInNewContext('(' + fn + ')(arg)', { ...globals, arg });

const TARGET = 'a'.repeat(24);
const TRACK = '师傅您好，看到您分享的卡车生活，希望能互相关注下，以后多交流';
const SELF = 'b'.repeat(24);

function chatWorld(opts: { messages?: string[]; draft?: string; mine?: boolean } = {}) {
  const msgs = opts.messages ?? [];
  const editor: any = {
    innerText: opts.draft ?? '',
    getAttribute: (name: string) => name === 'contenteditable' ? 'true' : null,
    getBoundingClientRect: () => ({ width: 600, height: 40, top: 900, bottom: 940, left: 200, right: 800 }),
    contains: (x: unknown) => x === editor,
  };
  const list: any = {
    getBoundingClientRect: () => ({ width: 800, height: 600, top: 100, bottom: 700, left: 300, right: 1100 }),
    querySelectorAll(sel: string) {
      if (sel !== '.chat-item') return [];
      return msgs.map((text, i) => ({
        getAttribute: (name: string) => name === 'data-message-id' ? 'message-' + i : null,
        querySelectorAll: (s: string) => s === '.xhs-im-bubble__text' ? [{ innerText: text }] : [],
        querySelector: (s: string) => s.includes('chat-item__bubble--me') || s.includes('chat-item__content--right')
          ? (opts.mine !== false ? {} : null) : null,
      }));
    },
  };
  const root: any = {
    querySelector(sel: string) {
      if (sel === '.xhs-im-chat-window__header-name') return { innerText: '模拟用户～甲' };
      if (sel === '.xhs-im-msg-list') return list;
      if (sel === '.xhs-im-input-bar-editor') return editor;
      return null;
    },
    getBoundingClientRect: () => ({ width: 1000, height: 800, top: 0, bottom: 800, left: 0, right: 1000 }),
  };
  const activeConv: any = {
    getAttribute: (name: string) => name === 'data-conv-id' ? TARGET : null,
    getBoundingClientRect: () => ({ width: 300, height: 70, top: 200, bottom: 270, left: 0, right: 300 }),
  };
  const document: any = {
    activeElement: null,
    querySelectorAll(sel: string) {
      if (sel === '.xhs-im-chat-window') return [root];
      if (sel === '.xhs-im-conv-item--active[data-conv-id]') return [activeConv];
      if (sel === '.xhs-im-chat-window .xhs-im-input-bar-editor') return [editor];
      return [];
    },
    elementFromPoint: () => editor,
  };
  const world = {
    document,
    location: { origin: 'https://www.xiaohongshu.com', href: 'https://www.xiaohongshu.com/chat?openUid=' + TARGET },
    URL,
    innerWidth: 1920, innerHeight: 956,
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
  };
  return { world, editor, document };
}

test('readMutualChat 必须绑定 openUid，且仅从当前聊天窗读取', () => {
  const { world } = chatWorld();
  assert.equal((runInPage(actions.readMutualChat, { target: 'someone-else', action: 'editor' }, world) as any).skip, 'unverified');
  const editor = runInPage(actions.readMutualChat, { target: TARGET, action: 'editor' }, world) as any;
  assert.equal(editor.loc?.value, '.xhs-im-chat-window .xhs-im-input-bar-editor');
  assert.equal(editor.loc?.kind, 'css');
  assert.equal(editor.peer, '模拟用户～甲');
  const routed = chatWorld();
  routed.world.location.href = 'https://www.xiaohongshu.com/chat/' + TARGET;
  assert.equal((runInPage(actions.readMutualChat, { target: TARGET, action: 'editor' }, routed.world) as any).loc?.kind, 'css');
  routed.world.location.href = 'https://www.xiaohongshu.com/chat/someone-else';
  assert.equal((runInPage(actions.readMutualChat, { target: TARGET, action: 'editor' }, routed.world) as any).skip, 'unverified');
});

test('readMutualChat 空会话才给编辑器；已有消息给 history skip', () => {
  const empty = chatWorld();
  assert.equal((runInPage(actions.readMutualChat, { target: TARGET, action: 'editor' }, empty.world) as any).skip, undefined);
  const history = chatWorld({ messages: ['旧消息'] });
  assert.equal((runInPage(actions.readMutualChat, { target: TARGET, action: 'editor' }, history.world) as any).skip, 'history');
  const draft = chatWorld({ draft: '草稿' });
  assert.equal((runInPage(actions.readMutualChat, { target: TARGET, action: 'editor' }, draft.world) as any).skip, 'draft');
});

test('readMutualChat 发送回执只认自己的且内容完全一致的一条消息', () => {
  const composed = chatWorld({ draft: TRACK });
  composed.document.activeElement = composed.editor;
  assert.equal((runInPage(actions.readMutualChat, { target: TARGET, action: 'draft', track: TRACK }, composed.world) as any).exact, true);
  const good = chatWorld({ messages: [TRACK], mine: true });
  assert.equal((runInPage(actions.readMutualChat, { target: TARGET, action: 'receipt', track: TRACK }, good.world) as any).confirmed, true);
  const wrong = chatWorld({ messages: ['别的话'], mine: true });
  assert.equal((runInPage(actions.readMutualChat, { target: TARGET, action: 'receipt', track: TRACK }, wrong.world) as any).skip, 'unverified');
  const incoming = chatWorld({ messages: [TRACK], mine: false });
  assert.equal((runInPage(actions.readMutualChat, { target: TARGET, action: 'receipt', track: TRACK }, incoming.world) as any).skip, 'unverified');
});

test('readMutualHome 用 title=发消息 的图标按钮也能识别为私信入口', () => {
  const follow: any = {
    innerText: '已关注',
    getAttribute: () => null,
    getBoundingClientRect: () => ({ width: 80, height: 32, top: 300, bottom: 332, left: 500, right: 580 }),
    contains: () => false,
  };
  const message: any = {
    innerText: '',
    getAttribute: (name: string) => name === 'title' ? '发消息' : null,
    getBoundingClientRect: () => ({ width: 32, height: 32, top: 300, bottom: 332, left: 600, right: 632 }),
    contains: () => false,
    disabled: false,
  };
  const document: any = {
    querySelectorAll: (sel: string) => sel.includes('button') ? [follow, message] : [],
    querySelector: () => null,
  };
  const world = {
    document,
    location: { origin: 'https://www.xiaohongshu.com', pathname: '/user/profile/' + TARGET, href: 'https://www.xiaohongshu.com/user/profile/' + TARGET },
    getComputedStyle: () => ({ visibility: 'visible', display: 'block', opacity: '1' }),
    innerWidth: 1920, innerHeight: 956,
  };
  const state = runInPage(actions.readMutualHome, { target: TARGET, action: 'chat' }, world) as any;
  assert.equal(state.ok, true);
  assert.equal(state.relation, 'followed');
  assert.equal(state.entrance, true);
  assert.ok(state.loc);
  const commentDm = runInPage(actions.readMutualHome, { target: TARGET, action: 'comment_dm' }, world) as any;
  assert.equal(commentDm.relation, 'followed');
  assert.equal(actions.commentDmFollowPolicy(commentDm), 'alreadyFollowed');
});

test('评论区私信的 message 入口不依赖已关注，未关注主页也能定位唯一的发消息按钮', () => {
  const follow: any = {
    innerText: '关注',
    getAttribute: () => null,
    getBoundingClientRect: () => ({ width: 80, height: 32, top: 300, bottom: 332, left: 500, right: 580 }),
    contains: () => false,
  };
  const message: any = {
    innerText: '',
    getAttribute: (name: string) => name === 'title' ? '发消息' : null,
    matches: (selector: string) => selector === '.xhs-user-im-btn',
    getBoundingClientRect: () => ({ width: 32, height: 32, top: 300, bottom: 332, left: 600, right: 632 }),
    contains: () => false,
    disabled: false,
  };
  const document: any = {
    querySelectorAll: (sel: string) => sel.includes('button') ? [follow, message] : [],
    querySelector: () => null,
  };
  const world = {
    document,
    location: { origin: 'https://www.xiaohongshu.com', pathname: '/user/profile/' + TARGET,
      href: 'https://www.xiaohongshu.com/user/profile/' + TARGET },
    getComputedStyle: () => ({ visibility: 'visible', display: 'block', opacity: '1' }),
    innerWidth: 1920, innerHeight: 956,
  };
  const state = runInPage(actions.readMutualHome, { target: TARGET, action: 'comment_dm' }, world) as any;
  assert.equal(state.ok, true);
  assert.equal(state.relation, 'unfollowed');
  assert.equal(state.entrance, true);
  assert.ok(state.loc);
  assert.equal(actions.commentDmFollowPolicy(state), 'follow');
  // 原互关 chat 动作仍然只允许已关注的主页。
  assert.equal((runInPage(actions.readMutualHome, { target: TARGET, action: 'chat' }, world) as any).loc, undefined);
});

test('评论区私信先看关注状态：已关注跳过，未关注须关注并回读确认后才允许发送', () => {
  const base = {
    ok: true,
    relation: 'unfollowed',
    entrance: true,
    loc: { kind: 'css', value: 'follow-or-message', nth: 0 },
  };
  assert.equal(actions.commentDmFollowPolicy(base), 'follow');
  assert.equal(actions.commentDmFollowPolicy({ ...base, relation: 'followed' }), 'alreadyFollowed');
  assert.equal(actions.commentDmFollowPolicy({ ...base, relation: 'unknown' }), 'followStateUnknown');
  assert.equal(actions.commentDmFollowPolicy({ ...base, entrance: false, loc: undefined }), 'no_entry');
  assert.equal(actions.commentDmFollowPolicy({ ...base, loc: undefined }), 'unverified');
  assert.equal(actions.commentDmFollowPolicy({ ...base, ok: false }), 'siteChanged');

  assert.equal(actions.commentDmAfterFollowPolicy({ ...base, relation: 'followed' }), 'send');
  assert.equal(actions.commentDmAfterFollowPolicy(base), 'followUnconfirmed');
  assert.equal(actions.commentDmAfterFollowPolicy({ ...base, relation: 'unknown' }), 'followUnconfirmed');
  assert.equal(actions.commentDmAfterFollowPolicy({ ...base, relation: 'followed', loc: undefined }), 'unverified');
});

test('资料页侧栏账号链接延迟渲染时等待，不把加载中误判为 accountMismatch', async () => {
  let reads = 0;
  const late = { evaluate: async () => { reads++; return reads >= 3; } };
  assert.equal(await actions.waitForSameAccount(late, SELF, { attempts: 6, intervalMs: 1 }), true);
  assert.equal(reads, 3);

  let failedReads = 0;
  const reader = { evaluate: async () => { failedReads++; if (failedReads === 1) throw Error('navigation'); return false; } };
  assert.equal(await actions.waitForSameAccount(reader, SELF, { attempts: 2, intervalMs: 1 }), false);
  assert.equal(failedReads, 2);
});
