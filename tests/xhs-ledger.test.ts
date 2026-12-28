import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  DEFAULT_LIMITS, bumpUsage, dayKey, newLedger, usageGate,
} from '../components/ego/xhs-ledger.js';

const at = (day: number, hour = 2) => Date.UTC(2026, 11, day, hour, 0, 0);
const limits = DEFAULT_LIMITS;
const seed = newLedger;

test('统计只读用量时保留原账号的历史联系和当日回复数', () => {
  const ledger=seed();
  const replies={c:{userId:'u',noteId:'n',text:'原文',at:'历史',status:'confirmed'}};
  const users={u:{lastAt:'历史',noteId:'n',commentId:'c'}};
  ledger.accounts.a={replies,users,daily:{'2026-12-11':{replies:3,searches:1,noteOpens:2}}};
  const original=structuredClone(ledger.accounts.a);
  bumpUsage(ledger,{accountId:'a',field:'searches',now:at(11)});
  original.daily['2026-12-11'].searches++;
  assert.deepEqual(ledger.accounts.a,original);
});

test('搜索和开笔记的每日用量独立记账', () => {
  const ledger = seed();
  const searchLimits = { ...limits, searchesPerDay: 2, noteOpensPerDay: 1 };

  assert.equal(usageGate(ledger, { accountId: 'acc_a', field: 'searches', now: at(11), limits: searchLimits }).ok, true);
  bumpUsage(ledger, { accountId: 'acc_a', field: 'searches', now: at(11) });
  bumpUsage(ledger, { accountId: 'acc_a', field: 'searches', now: at(11) });
  assert.equal(usageGate(ledger, { accountId: 'acc_a', field: 'searches', now: at(11), limits: searchLimits }).code, 'dailyLimit');

  assert.equal(usageGate(ledger, { accountId: 'acc_a', field: 'noteOpens', now: at(11), limits: searchLimits }).ok, true);
  bumpUsage(ledger, { accountId: 'acc_a', field: 'noteOpens', now: at(11) });
  assert.equal(usageGate(ledger, { accountId: 'acc_a', field: 'noteOpens', now: at(11), limits: searchLimits }).code, 'dailyLimit');
});

test('每日搜索和开笔记用量设为 null 时不设限，但仍累计用量', () => {
  assert.equal(DEFAULT_LIMITS.noteOpensPerDay, null);
  assert.equal(DEFAULT_LIMITS.searchesPerDay, null);
  for (const [field, key] of [['searches', 'searchesPerDay'], ['noteOpens', 'noteOpensPerDay']] as const) {
    const ledger = seed();
    const unlimited = { ...limits, [key]: null };
    for (let i = 0; i < 200; i += 1) {
      assert.equal(usageGate(ledger, { accountId: 'acc_a', field, now: at(11), limits: unlimited }).ok, true);
      bumpUsage(ledger, { accountId: 'acc_a', field, now: at(11) });
    }
    assert.equal(ledger.accounts.acc_a!.daily['2026-12-11']![field], 200);
    assert.equal(usageGate(ledger, { accountId: 'acc_a', field, now: at(11), limits: unlimited }).ok, true);
  }
});

test('台账按 UTC 日期分桶', () => {
  assert.equal(dayKey(Date.UTC(2026, 11, 11, 23, 59)), '2026-12-11');
  assert.equal(dayKey(Date.UTC(2026, 11, 12, 0, 1)), '2026-12-12');
});
