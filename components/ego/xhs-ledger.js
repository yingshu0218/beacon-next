// 本机只累计搜索和打开笔记的用量，历史回复记录保留。联系去重与授权由任务协议处理。
export const DEFAULT_LIMITS = {
  searchesPerDay: null, // null = 不设限
  noteOpensPerDay: null, // null = 不设限
};

export function newLedger() {
  return { version: 1, updatedAt: null, accounts: {} };
}

export function dayKey(now) {
  const value = typeof now === 'string' ? Date.parse(now) : Number(now);
  return new Date(Number.isFinite(value) ? value : Date.now()).toISOString().slice(0, 10);
}

function accountOf(ledger, accountId) {
  const key = accountId || 'local';
  ledger.accounts = ledger.accounts || {};
  const account = ledger.accounts[key] = ledger.accounts[key] || { replies: {}, users: {}, daily: {} };
  account.replies = account.replies || {};
  account.users = account.users || {};
  account.daily = account.daily || {};
  return account;
}

function limitsOf(input) {
  return { ...DEFAULT_LIMITS, ...(input && input.limits ? input.limits : {}) };
}

function dailyOf(account, now) {
  const day = dayKey(now);
  const row = account.daily[day] = account.daily[day] || { searches: 0, noteOpens: 0, replies: 0 };
  return { day, row };
}

/** 搜索/开笔记这类只读动作的每日用量闸门。 */
export function usageGate(ledger, input = {}) {
  const account = accountOf(ledger, input.accountId);
  const limits = limitsOf(input);
  const { day, row } = dailyOf(account, input.now);
  const field = input.field === 'noteOpens' ? 'noteOpens' : 'searches';
  const limit = field === 'noteOpens' ? limits.noteOpensPerDay : limits.searchesPerDay;
  // null 表示该维度的每日额度不设限；仍累计用量，便于观察，但不阻断。
  if (limit !== null && row[field] >= limit) {
    return { ok: false, code: 'dailyLimit', detail: { day, field, used: row[field], limit } };
  }
  return { ok: true, day, field, used: row[field], limit };
}

export function bumpUsage(ledger, input = {}) {
  const account = accountOf(ledger, input.accountId);
  const { day, row } = dailyOf(account, input.now);
  const field = input.field === 'noteOpens' ? 'noteOpens' : 'searches';
  row[field] = (row[field] ?? 0) + 1;
  ledger.updatedAt = new Date(Number(input.now) || Date.now()).toISOString();
  return { day, field, used: row[field] };
}
