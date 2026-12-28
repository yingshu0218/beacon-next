// 诚猎通会话工具。只提供查阅与授权文本回复。
const fs = await import("node:fs/promises");
const path = await import("node:path");
const crypto = await import("node:crypto");
const ROOT = "__BEACON_WORKSPACE__";
/* 拟人动作层随插件发布：这里指向插件包的 vendor 目录 */
const SCRIPTS = "__BEACON_SCRIPTS_URL__";
/* 插件状态目录：台账放这里，由插件统一托管 */
const STATE = "__BEACON_STATE__";
const { humanClick, humanDelay } = await import(`${SCRIPTS}/human.js`);

const cfg = __BEACON_OP__;
const OP = cfg.op;
const clock=cfg.trace && await import(SCRIPTS+'/step-clock.js')
const evidence=cfg.evidence && await import(SCRIPTS+'/platform-evidence.js')
const rawApi={list:()=>listTaskSpaces(),open:(...args)=>taskSpace(...args)}
const api=clock?clock.clockApi(cfg,rawApi.list,rawApi.open):rawApi
const settle=(page,ms,key)=>clock?clock.interval(ms,key):page.waitForTimeout(ms)
const report=result=>{throw Object.assign(Error('report'),{output:{op:OP,...result}})}
async function execute() {
/* 运营数据由中台下发、插件缓存到状态目录 */
const CONTENT = `${STATE}/content`;
const DATA = `${ROOT}/data/chat`;
const spaceFile = `${DATA}/space.json`;
const ledgerFile = `${STATE}/ledger/liepin_chat_followup.json`;
const IM_URL = "https://h.liepin.com/im/showmsgnewpage";
const JOBS_FILE = `${CONTENT}/chat.jobs.json`;
const TEMPLATES_FILE = `${CONTENT}/chat.reply-templates.json`;

await fs.mkdir(DATA, { recursive: true }).catch(() => {});

let spaceId = cfg.spaceId;
if (!spaceId) {
  try { spaceId = JSON.parse(await fs.readFile(spaceFile, "utf8")).spaceId; } catch {}
}
if (OP === "end" && !spaceId) {
  report({ op: "end", ok: true, closed: false, error: "noSpace" })
}
let task;
if (cfg.spaceName) {
  const matches = (await api.list()).filter(space => space.name === cfg.spaceName);
  const [entry] = matches;
  if (matches.length > 1 || (entry && (entry.id !== spaceId || entry.ownership !== "agent"
      || (entry.profileId && entry.profileId !== cfg.profileId))) || (spaceId && !entry)) {
    report({ op: OP, ok: false, code: "SPACE_UNAVAILABLE" })
  }
  task = entry ? await api.open(entry.id) : await api.open(cfg.spaceName, { profileId: cfg.profileId });
} else {
  const name = "猎聘聊天跟进-" + new Date().toISOString().slice(0, 10);
  try { task = await api.open(spaceId || name); }
  catch { task = await api.open(name); }
}
if (task.spaceId !== spaceId) {
  await fs.writeFile(spaceFile, JSON.stringify({ spaceId: task.spaceId, updatedAt: new Date().toISOString() }), "utf8").catch(() => {});
}

const prior=evidence && await evidence.beginEvidence(cfg,task)
if(prior) report({ok:false,code:prior,beforeSubmit:true})
const pages = await task.pages().catch(() => []);
let home = pages.find(p=>p.label==="p1") ?? pages[0] ?? (await task.newPage());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (a, b) => Math.round(a + Math.random() * (b - a));
let out = { op: OP, ok: false,spaceId:task.spaceId };
let pressed=false;

/* ---------------- 台账 ---------------- */

/* 取当前会话的 imid：优先用入参，否则按会话头姓名+岗位回查列表条目，
 * 避免调用方漏传时把数据写到 "current" 这种假键上。 */
async function resolveImid(conv) {
  const name = (conv?.name || "").replace(/\s+/g, "");
  if (!name) return null;
  const jobTitle = String(cfg.jobTitle || "").replace(/\s+/g, "");
  return home.evaluate(({ name, jobTitle }) => {
    const items = [...document.querySelectorAll(".im-ui-contact-list-item")];
    const hits = items.filter((it) => {
      const n = (it.querySelector(".im-ui-contact-title-main")?.innerText || "").replace(/\s+/g, "");
      const j = (it.querySelector(".im-ui-contact-title-sub")?.innerText || "").replace(/\s+/g, "");
      return n === name && (!jobTitle || j.includes(jobTitle) || jobTitle.includes(j));
    });
    if (hits.length!==1) return null;
    const hit=hits[0];
    try { return JSON.parse(decodeURIComponent(hit.getAttribute("data-tlg-ext") || "")).to_imid || null; }
    catch { return null; }
  }, { name, jobTitle }).catch(() => null);
}

async function jobInfoFor(job, templates) {
  const [jobsRaw, tplRaw] = await Promise.all([
    fs.readFile(JOBS_FILE, "utf8").catch(() => null),
    templates ? fs.readFile(TEMPLATES_FILE, "utf8").catch(() => null) : Promise.resolve(null),
  ]);
  /* 运营数据由中台下发，缺了就别猜：直接报出缺哪一份 */
  if (jobsRaw === null && job) {
    report({ok:false,code:'contentUnavailable'})
  }
  if (templates && tplRaw === null) {
    report({ok:false,code:'contentUnavailable'})
  }
  const jobs = JSON.parse(jobsRaw || "{}").jobs || {};
  const name = String(job || "").trim();
  const hit = jobs[name] || Object.entries(jobs).find(([k]) => name && (name.startsWith(k) || k.startsWith(name)))?.[1] || null;
  const out = hit ? { company: hit.company || null, city: hit.city || null, salary: hit.salary || null, hjobId: hit.hjobId || null } : null;
  if (templates && out) {
    const t = JSON.parse(tplRaw || "{}");
    out.templates = t.templates || {};
    out.deny_keywords = t.deny_keywords || [];
    out.complex_keywords = t.complex_keywords || [];
  }
  return out;
}

async function loadLedger() {
  try { return JSON.parse(await fs.readFile(ledgerFile, "utf8")); }
  catch { return { updatedAt: null, people: {} }; }
}
async function saveLedger(ledger) {
  await fs.mkdir(`${STATE}/ledger`, { recursive: true });
  ledger.updatedAt = new Date().toISOString();
  await fs.writeFile(ledgerFile, JSON.stringify(ledger, null, 2), "utf8");
}
function personOf(ledger, imid) {
  ledger.people = ledger.people || {};
  const today = new Date().toISOString().slice(0, 10);
  const p = ledger.people[imid] = ledger.people[imid] || { imid, firstSeen: today };
  p.lastSeen = today;
  p.messages = p.messages || [];
  p.requests = p.requests || {};
  return p;
}

/* ---------------- 页面 ---------------- */

async function ensureIm() {
  const url = await home.url().catch(() => "");
  if (/\/im\/showmsgnewpage/.test(url)) {
    const hasList = await home.evaluate(() => !!document.querySelector(".im-ui-contact-list-item")).catch(() => false);
    if (hasList) return { reused: true };
  }
  await home.goto(IM_URL, { timeout: 60000 });
  await home.waitForSelector(".im-ui-contact-list-item", { state: "visible", timeout: 30000 });
  await settle(home,rand(900, 1600),'chat.open');
  return { reused: false };
}

async function blocked() {
  return home.evaluate(() => /captchaPage|blankpage|intercept/i.test(location.href)
    || /账号行为异常|暂时禁止访问|验证码/.test((document.title || "") + (document.body?.innerText || "").slice(0, 800)));
}

const listInfo = () => home.evaluate(() => {
  const norm = (s) => (s || "").replace(/\s+/g, " ").trim();
  const items = [...document.querySelectorAll(".im-ui-contact-list-item")];
  return items.map((it, i) => {
    let ext = {};
    try { ext = JSON.parse(decodeURIComponent(it.getAttribute("data-tlg-ext") || "")); } catch {}
    const badge = it.querySelector(".ant-im-badge-count");
    return {
      idx: i,
      imid: ext.to_imid || null,
      name: norm(it.querySelector(".im-ui-contact-title-main")?.innerText),
      jobTitle: norm(it.querySelector(".im-ui-contact-title-sub")?.innerText),
      time: norm(it.querySelector(".contact-time")?.innerText),
      preview: norm(it.querySelector(".im-ui-contact-item-message")?.innerText),
      unread: ext.unread === true || (badge ? (Number((badge.textContent || "").trim()) || 0) > 0 : false),
      extUnread: ext.unread === true,
      unreadCount: badge ? Number((badge.textContent || "").trim()) || 0 : 0,
      visible: it.getBoundingClientRect().height > 0,
      selected: /im-ui-contact-list-item-selected|contact-item-active/.test(it.className)
        || it.getAttribute("aria-selected") === "true",
    };
  });
});

async function listScrollPoint() {
  return home.evaluate(() => {
    const wrap = document.querySelector(".im-ui-contacts-wrap");
    const it = document.querySelector(".im-ui-contact-list-item");
    const r = (wrap || it)?.getBoundingClientRect();
    if (!r) return null;
    return { x: r.x + Math.min(150, r.width / 2), y: Math.min(r.y + r.height / 2, window.innerHeight - 120) };
  });
}

async function scrollListOnce(dir = 1) {
  const pt = await listScrollPoint();
  if (!pt) return 0;
  await home.mouse.move(pt.x, pt.y);
  await home.mouse.wheel(0, dir * rand(700, 900));
  await settle(home,rand(700, 1100),'chat.scroll');
  return home.evaluate(() => document.querySelectorAll(".im-ui-contact-list-item").length);
}

/* 列表是懒加载窗口：滚动会换出一批新会话。这里从顶滚到底，按 imid 去重汇总。 */
async function collectList(maxScrolls = 30) {
  const byId = new Map();
  const push = (arr) => { for (const c of arr) if (c.imid) byId.set(c.imid, { ...c, seenVisible: byId.get(c.imid)?.seenVisible || c.visible }); };
  push(await listInfo());
  const pt = await listScrollPoint();
  if (!pt) return { conversations: [...byId.values()], windows: 0 };
  await home.mouse.move(pt.x, pt.y);
  await home.mouse.wheel(0, -3000);
  await settle(home,700,'chat.top');
  let windows = 0, stable = 0;
  for (let i = 0; i < maxScrolls; i++) {
    const before = byId.size;
    const pt2 = await listScrollPoint();
    if (!pt2) break;
    await home.mouse.move(pt2.x, pt2.y);
    await home.mouse.wheel(0, rand(700, 900));
    await settle(home,rand(650, 950),'chat.scroll');
    push(await listInfo());
    windows++;
    if (byId.size === before) { stable++; if (stable >= 3) break; } else stable = 0;
  }
  return { conversations: [...byId.values()], windows };
}

async function filterState() {
  return home.evaluate(() => {
    const sel = [...document.querySelectorAll(".ant-im-segmented-item")].find((x) => /ant-im-segmented-item-selected/.test(x.className));
    const cb = [...document.querySelectorAll(".ant-im-checkbox-wrapper")].find((x) => /未读/.test(x.innerText));
    return { tab: sel ? (sel.innerText || "").trim() : null, unreadOnly: !!cb?.querySelector("input")?.checked };
  }).catch(() => ({ tab: null, unreadOnly: null }));
}

async function resetFilters({ tab = "全部", unread = false } = {}) {
  let st = await filterState();
  if (tab && st.tab !== tab) {
    const pt=await home.evaluate(t=>{
      const node=[...document.querySelectorAll('.ant-im-segmented-item-label')].find(d=>d.textContent.trim()===t)
      const r=node?.getBoundingClientRect()
      return r?.height?{x:r.x+r.width/2,y:r.y+r.height/2}:null
    },tab)
    if(pt && (await humanClick(home,pt)).ok) {
      await settle(home,rand(1200,1800),'chat.tab');
      st = await filterState()
    }
  }
  if(st.unreadOnly!==unread) {
    const pt=await home.evaluate(()=>{
      const el=[...document.querySelectorAll('.ant-im-checkbox-wrapper')].find(x=>/未读/.test(x.innerText))
      const r=el?.getBoundingClientRect()
      return r?.height?{x:r.x+r.width/2,y:r.y+r.height/2}:null
    })
    if(pt && (await humanClick(home,pt)).ok) {
      await settle(home,rand(900,1400),'chat.filter');
    }
  }
  return filterState()
}

const selectedName = () => home.evaluate(() =>
  (document.querySelector(".im-ui-pro-chat-header-name")?.innerText || "").replace(/\s+/g, "").trim());

async function findItem(imid) {
  for (let i = 0; i < 6; i++) {
    const pt = await home.evaluate(({ imid }) => {
      const it = [...document.querySelectorAll(".im-ui-contact-list-item")].find((x) =>
        (x.getAttribute("data-tlg-ext") || "").includes(imid));
      if (!it) return null;
      const r = it.getBoundingClientRect();
      if (!r.height || r.top<0 || r.bottom>innerHeight) return null;
      return { x: r.x + Math.min(140, r.width / 2), y: r.y + r.height / 2 };
    }, { imid });
    if (pt && (pt.x || pt.domClick)) return pt;
    await scrollListOnce(1);
  }
  return null;
}

async function openConversation(imid, name, preview, jobTitle) {
  const point=await findItem(imid)
  const found=point && (await humanClick(home,point,{beforePress:at=>home.evaluate(({at,id})=>{
    const item=document.elementFromPoint(at.x,at.y)?.closest('.im-ui-contact-list-item')
    try {return JSON.parse(decodeURIComponent(item.dataset.tlgExt)).to_imid===id} catch{return false}
  },{at,id:imid})})).ok
  if (!found) return { ok: false, code: "notInList" };
  await settle(home,rand(700, 1400),'chat.select');
  const deadline = Date.now() + 15000;
  let loaded = false;
  while (Date.now() < deadline) {
    const cur = await selectedName();
    const n = await home.evaluate(() => document.querySelectorAll(".im-ui-message-item").length).catch(() => 0);
    if (cur && (!name || cur === name.replace(/\s+/g, "")) && n > 0) { loaded = true; break; }
    await home.waitForTimeout(rand(400, 700));
  }
  if (!loaded) {
    const cur = await selectedName().catch(() => "");
    return { ok: false, code: "loadTimeout", selected: cur, want: name };
  }
  {
    const conv = await readConversation();
    const head = (conv.headerText || "").replace(/\s+/g, "");
    const jobOk = jobTitle ? head.includes(String(jobTitle).replace(/\s+/g, "")) : null;
    const want = (preview || "").replace(/^\[(已读|未读|手机号|微信)\]\s*/, "").replace(/\s+/g, "");
    const hay = conv.messages.map((m) => (m.text || "") + (m.card ? (m.card.items || []).join("") : "") + (m.systemCard ? m.systemCard.content || "" : "")).join(" ").replace(/\s+/g, "");
    const previewOk = want ? hay.includes(want.slice(0, 12)) : null;
    if (jobOk === false && previewOk === false) {
      return { ok: false, code: "threadMismatch", selected: conv.name, job: jobTitle, preview: want.slice(0, 40) };
    }
  }
  return { ok: true };
}

/* ---------------- 读会话 ---------------- */

const readConversation = () => home.evaluate(() => {
  const norm = (s) => (s || "").replace(/\s+/g, " ").trim();
  const headerEl = document.querySelector(".im-ui-pro-chat-header");
  const headerText = norm(headerEl?.innerText || "");
  const name = norm(document.querySelector(".im-ui-pro-chat-header-name")?.innerText);

  const messages = [...document.querySelectorAll(".im-ui-message-item")].map((it, idx) => {
    const send = !!it.querySelector(".im-ui-message-item-send");
    const recv = !!it.querySelector(".im-ui-message-item-receive");
    const time = norm(it.querySelector(".im-ui-system-tip.format-time")?.innerText);
    const txt = norm(it.querySelector(".im-ui-txt .text")?.innerText);
    const cardEl = it.querySelector(".im-ui-send-attachment-card");
    const common = it.querySelector(".im-ui-common-message-card");
    const phoneText = cardEl ? "" : (it.innerText.match(/1[3-9]\d{9}/) || [""])[0];
    const extra = norm(it.querySelector(".im-ui-message-item-extra-info")?.innerText);
    let type = "text";
    if (cardEl) type = "resumeCard";
    else if (common) type = "systemCard";
    else if (!txt) type = send || recv ? "other" : "systemTip";
    const card = cardEl ? {
      title: norm(cardEl.querySelector(".im-ui-send-attachment-card-info-title")?.innerText),
      items: [...cardEl.querySelectorAll(".im-ui-send-attachment-card-info-item-content")].map((p) => norm(p.innerText)),
    } : null;
    const sysCard = common ? {
      header: norm(common.querySelector(".im-ui-common-message-card-header")?.innerText),
      content: norm(common.querySelector(".im-ui-common-message-card-content")?.innerText),
    } : null;
    const jobLink = it.querySelector('a[data-tlg-elem-id="h_pc_im_link_btn"]');
    return {
      idx, dir: send ? "out" : recv ? "in" : "sys", type, time,
      text: txt || (card ? "" : norm(it.innerText)),
      card, systemCard: sysCard,
      phone: phoneText || null,
      job: jobLink ? norm(jobLink.innerText) : null,
      read: /已读/.test(extra) ? true : /未读/.test(extra) ? false : null,
      extra: extra || null,
    };
  });

  const job = (messages.find((m) => m.job) || {}).job || null;
  const lastInIdx = messages.reduce((acc, m, i) => (m.dir === "in" ? i : acc), -1);
  const lastOutIdx = messages.reduce((acc, m, i) => (m.dir === "out" ? i : acc), -1);
  const incoming = messages.filter((m) => m.dir === "in");
  const outgoing = messages.filter((m) => m.dir === "out");
  const resumeCards = messages.filter((m) => m.type === "resumeCard");
  const phoneCards = messages.filter((m) => m.type === "systemCard" && /手机号/.test(m.systemCard.header));
  const phoneFromCard = phoneCards.length
    ? (phoneCards[phoneCards.length - 1].systemCard.content.match(/1[3-9]\d{9}/) || [null])[0]
    : null;

  const btn = (sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    return {
      text: norm(el.innerText),
      hasCheck: !!el.querySelector(".anticon-check-circle"),
    };
  };
  const r = btn(".action-resume");
  const p = btn(".action-phone");
  const w = btn(".action-wechat");

  return {
    name,
    headerText,
    headerLines: headerText.split(" ").filter(Boolean).slice(0, 12),
    job,
    messages,
    counts: { total: messages.length, incoming: incoming.length, outgoing: outgoing.length },
    lastIncoming: incoming.length ? incoming[incoming.length - 1].text : null,
    /* awaitingThem：我们最后说话，对方没回；needsReply：对方最后说话，等我们回 */
    threadState: lastOutIdx > lastInIdx ? "awaitingThem" : "needsReply",
    lastOutgoing: outgoing.length ? outgoing[outgoing.length - 1] : null,
    resumeCard: resumeCards.length ? resumeCards[resumeCards.length - 1].card : null,
    resumeCardCount: resumeCards.length,
    phone: phoneFromCard,
    buttons: {
      resume: r, phone: p, wechat: w,
      resumeIsRequest: r ? /索要/.test(r.text) : null,
      phoneIsRequest: p ? /索要/.test(p.text) : null,
    },
  };
});

/* ---------------- 动作 ---------------- */

async function clickBtn(sel, label) {
  const pt = await home.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }, sel);
  if (!pt) return false;
  return (await humanClick(home,pt)).ok;
}

async function guardConversation() {
  const conv = await readConversation();
  if (!conv.name) return { ok: false, code: "noConversation" };
  if (cfg.name && conv.name.replace(/\s+/g, "") !== String(cfg.name).replace(/\s+/g, "")) {
    return { ok: false, code: "wrongConversation", open: conv.name, want: cfg.name };
  }
  if (cfg.jobTitle && !(conv.headerText || "").includes(String(cfg.jobTitle))) {
    return { ok: false, code: "wrongConversationThread", open: conv.name, wantJob: cfg.jobTitle, header: (conv.headerText || "").slice(0, 80) };
  }
  return { ok: true, name: conv.name, jobTitle: cfg.jobTitle || null };
}

async function headerName() {
  return home.evaluate(() => (document.querySelector(".im-ui-pro-chat-header-name")?.innerText || "").replace(/\s+/g, "").trim()).catch(() => "");
}

async function sendText(text, expectedName, expectedJob) {
  const before=await readConversation()
  if(before.threadState!=='needsReply' || !before.lastIncoming || await resolveImid(before)!==cfg.imid ||
    before.messages.some(m=>m.dir==='out' && m.text===text))return {ok:false,code:'existingMessage'}
  const box = ".im-ui-textarea";
  if (await home.evaluate(sel=>!!document.querySelector(sel)?.value,box)) return {ok:false,code:"existingDraft"};
  if(!await clickBtn(box, "聚焦输入框")) return {ok:false,code:"editorMissing"};
  await settle(home,rand(200, 400),'chat.focus');
  await home.fill(box, text);
  await settle(home,rand(350, 700),'chat.input');
  const typed = await home.evaluate((sel) => document.querySelector(sel)?.value ?? "", box);
  if (!typed || typed !== text) {
    return { ok: false, code: "textNotStuck", typed: (typed || "").slice(0, 60) };
  }
  const pre = await headerName();
  if (expectedName && pre !== String(expectedName).replace(/\s+/g, "")) {
    return { ok: false, code: "conversationChanged", expected: expectedName, header: pre };
  }
  if (expectedJob) {
    const head = await home.evaluate(() => (document.querySelector(".im-ui-pro-chat-header")?.innerText || "").replace(/\s+/g, ""));
    if (!head.includes(String(expectedJob))) return { ok: false, code: "conversationChanged", expectedJob, header: head.slice(0, 60) };
  }
  const send=await home.evaluate(()=>{
    const el=document.querySelector('.im-ui-basic-send-btn')
    const r=el?.getBoundingClientRect()
    return r?.height?{x:r.x+r.width/2,y:r.y+r.height/2}:null
  })
  const issue=evidence && await evidence.beforeWrite(home)
  if(issue) return {ok:false,code:issue}
  if(send) await humanClick(home,send,{beforePress:async point=>{
    if(Date.now()>=cfg.deadline || await fs.access(cfg.stopFile).then(()=>true,e=>e.code!=='ENOENT')) return false
    await (await import(SCRIPTS+'/liepin-account.js')).verifyAccount(home,cfg.accountId)
    const conv=await readConversation()
    if(await resolveImid(conv)!==cfg.imid || conv.counts.total!==before.counts.total || conv.lastIncoming!==before.lastIncoming ||
      conv.threadState!=='needsReply' || !(await guardConversation()).ok)return false
    pressed=await home.evaluate(({point,box,text})=>document.querySelector(box)?.value===text &&
      !!document.elementFromPoint(point.x,point.y)?.closest('.im-ui-basic-send-btn'),{point,box,text})
    return pressed
  }})
  if(!pressed)return {ok:false,code:'conversationChanged'}
  await settle(home,600,'chat.send');
  const post = await headerName();
  if (expectedName && post && post !== pre) {
    return { ok: false, code: "conversationChangedAfterSend", expected: expectedName, header: post };
  }
  const deadline = Date.now() + 8000;
  let verified = false;
  while (Date.now() < deadline) {
    const conv = await readConversation();
    const lastOut = conv.lastOutgoing;
    if (lastOut && lastOut.text.trim() === text.trim()) { verified = true; break; }
    await home.waitForTimeout(400);
  }
  const conv = await readConversation();
  verified=verified && conv.counts.outgoing===before.counts.outgoing+1 && conv.lastOutgoing?.text===text &&
    await resolveImid(conv)===cfg.imid && (await guardConversation()).ok
  return {ok:verified,verified,text,sent:conv.lastOutgoing,imid:cfg.imid,jobTitle:cfg.jobTitle,code:verified?'ok':'submitUnconfirmed'}
}

/* ---------------- 分派 ---------------- */

try {
if (OP === "list" || OP === "more" || OP === "open" || OP === "read") {
  const ensured = await ensureIm();
  if(cfg.accountId)await (await import(`${SCRIPTS}/liepin-account.js`)).verifyAccount(home,cfg.accountId);
  if (await blocked()) {
    report({ op: OP, ok: false, code: "BLOCKED" })
  }
  let conversations = [];
  let windows = 0;
  if (OP === "list" || OP === "more") {
    if (cfg.tab) await resetFilters({ tab: cfg.tab, unread: cfg.unread ?? false });
    const r = await collectList(cfg.maxScrolls ?? 30);
    conversations = r.conversations;
    windows = r.windows;
  } else {
    conversations = await listInfo();
  }

  if (OP === "open") {
    let target = conversations.find((c) => c.imid === cfg.imid);
    if (!target && cfg.autoUnfilter !== false) {
      await resetFilters({ tab: "全部", unread: false });
      const r = await collectList(cfg.maxScrolls ?? 30);
      conversations = r.conversations;
      target = conversations.find((c) => c.imid === cfg.imid);
    }
    if (!target) {
      out = { ...out, ok: false, code: "notInList", imid: cfg.imid, count: conversations.length };
    } else {
      const r = await openConversation(cfg.imid, target.name, target.preview, target.jobTitle);
      if (!r.ok) out = { ...out, ...r, target };
      else {
        const conv = await readConversation();
        const ledger = await loadLedger();
        const p = personOf(ledger, cfg.imid);
        p.name = conv.name || target.name;
        p.job = conv.job || p.job;
        p.lastOpenedAt = new Date().toISOString();
        await saveLedger(ledger);
        conv.jobInfo = await jobInfoFor(conv.job, true);
        const hasAttachment = Boolean(conv.resumeCard && conv.resumeCard.items.some((t) => /附件/.test(t)));
        const hasPhone = Boolean(conv.phone || p.phone);
        /* 已收齐材料、且最后一句是我们说的：这个人本轮不用再动，避免重复索要和重复回复 */
        conv.handled = hasAttachment && hasPhone && conv.threadState === "awaitingThem";
        conv.material = { hasAttachment, hasPhone, onlineResume: Boolean(conv.resumeCard), threadState: conv.threadState };
        out = { ...out, ok: true, imid: cfg.imid, target, conversation: conv, jobInfo: conv.jobInfo };
      }
    }
  } else if (OP === "read") {
    const conv = await readConversation();
    conv.jobInfo = conv.name ? await jobInfoFor(conv.job, true) : null;
    if (conv.name) {
      const hasAttachment = Boolean(conv.resumeCard && conv.resumeCard.items.some((t) => /附件/.test(t)));
      const hasPhone = Boolean(conv.phone);
      conv.material = { hasAttachment, hasPhone, onlineResume: Boolean(conv.resumeCard), threadState: conv.threadState };
      conv.handled = hasAttachment && hasPhone && conv.threadState === "awaitingThem";
    }
    out = { ...out, ok: !!conv.name, conversation: conv, jobInfo: conv.jobInfo };
  } else if (OP === "list" || OP === "more") {
    const fstate = await filterState();
    const unread = conversations.filter((c) => c.unread);
    out = { ...out, ok: true, reused: ensured.reused, windows, filters: fstate,
      conversations, unread, unreadCount: unread.length,
      unreadTotal: unread.reduce((n, c) => n + (c.unreadCount || 1), 0),
      count: conversations.length };
  }
} else if (OP === "send" && !cfg.dryRun && cfg.imid && cfg.name && cfg.jobTitle) {
  if (await blocked()) { report({ op: OP, ok: false, code: "BLOCKED" }) }
  const g = await guardConversation();
  if(cfg.accountId)await (await import(`${SCRIPTS}/liepin-account.js`)).verifyAccount(home,cfg.accountId);
  const text = String(cfg.text || "").trim();
  const ledger0 = await loadLedger();
  const dupImid = (await resolveImid(await readConversation())) || cfg.imid || "current";
  const recent = (ledger0.people?.[dupImid]?.messages || [])
    .filter((m) => m.dir === "out" && m.text === text)
    .map((m) => m.at).pop();
  if (!g.ok) out = { ...out, ...g };
  else if (!text) out = { ...out, ok: false, code: "emptyText" };
  else if (recent && Date.now() - Date.parse(recent) < 30 * 60_000) {
    out = { ...out, ok: false, code: "duplicateSend", sentAt: recent,
      hint: "同一句话 30 分钟内已经发过，不要重复发送；换下一个人或直接 finish" };
  }
  else {
    const r = await sendText(text, g.name, cfg.jobTitle);
    if (r.ok) {
      const conv = await readConversation();
      const ledger = await loadLedger();
      const imid = (await resolveImid(conv)) || "current";
      const p = personOf(ledger, imid);
      p.name = p.name || conv.name;
      p.messages.push({ at: new Date().toISOString(), dir: "out", text });
      await saveLedger(ledger);
    }
    out = { ...out, ...r };
  }
} else if (OP === "end") {
  const entry = (await api.list()).find((s) => s.id === task.spaceId);
  let closed = false, error = null;
  try {
    if (entry && entry.ownership === "agent") {
      await task.finish({ keep: [] });
      closed = true;
    } else {
      error = "ownership:" + (entry ? entry.ownership : "missing");
    }
  } catch (e) {
    error = String(e && e.message ? e.message : e);
  }
  if (closed) await fs.rm(spaceFile, { force: true }).catch(() => {});
  out = { ...out, ok: closed, spaceId: task.spaceId, closed, error };
} else {
  out = { ...out, ok: false, code: "unknownOp" };
}

} catch(error) {
  if(error.output) throw error
  out={ok:false,code:error.message==='accountMismatch'?'accountMismatch':'conversationInterrupted'}
}
if(OP==='send' && !pressed) out.beforeSubmit=true
return out
}
let output
try { output=await execute() }
catch(error) { output=error.output || {op:OP,ok:false,code:'conversationInterrupted'} }
if(evidence) await evidence.finishEvidence(output)
console.log(JSON.stringify(output))
