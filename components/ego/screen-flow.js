/* 猎聘 · 人才筛选执行器（随 @beacon/dsh-plugin 发布）
 * 由插件模块 liepin_screening 以 op 为单位调用：每次一个动作，结果返回会话。
 * 最后一次调用 op=end 收尾：关掉 ego space，下次运行重开。
 */
const fs = await import("node:fs/promises");
const { randomUUID } = await import("node:crypto");
const ROOT = "__BEACON_WORKSPACE__";
/* 拟人动作层随插件发布：这里指向插件包的 vendor 目录 */
const SCRIPTS = "__BEACON_SCRIPTS_URL__";
/* 插件状态目录：台账放这里 */
const STATE = "__BEACON_STATE__";
const { humanClick, humanClickLocator, humanDelay } = await import(`${SCRIPTS}/human.js`);
const { resolve } = await import(`${SCRIPTS}/locate.js`);

const cfg = __BEACON_OP__;
const OP = cfg.op;
const report = result => { console.log(JSON.stringify({ op: OP, ...result })); process.exit(0); };
const CONTENT = `${STATE}/content`;
const COMPANIES = OP === "end" ? {} : await fs.readFile(`${CONTENT}/screening.job-companies.json`, "utf8")
  .then((raw) => JSON.parse(raw).jobs ?? {})
  .catch(() => report({ ok: false, code: "contentUnavailable" }));
if (OP !== "end" && !Object.keys(COMPANIES).length) report({ ok: false, code: "contentUnavailable" });

const spaceFile = `${ROOT}/data/screening/space.json`;
let task;
if (cfg.profileId && cfg.spaceName) {
  try {
    const entries = (await listTaskSpaces()).filter(space => space.name === cfg.spaceName);
    const [entry] = entries;
    if (entries.length > 1 || (entry && (entry.ownership !== "agent" ||
        (entry.profileId && entry.profileId !== cfg.profileId)))) {
      report({ ok: false, code: "spaceUnavailable" });
    }
    if (cfg.projectSpace && entry) {
      const owned = await fs.readFile(spaceFile, "utf8").then(JSON.parse).catch(() => null);
      if (owned?.spaceId !== entry.id) report({ ok: false, code: "spaceUnavailable" });
    }
    if (OP === "end") {
      if (entry) await (await taskSpace(entry.id)).finish({ keep: [] });
      report({ ok: true, closed: true, spaceId: entry?.id });
    }
    if (!entry && !["scan", "quota", "preview"].includes(OP)) report({ ok: false, code: "spaceUnavailable" });
    task = entry ? await taskSpace(entry.id) : await taskSpace(cfg.spaceName, { profileId: cfg.profileId });
    if (cfg.projectSpace && !entry) {
      await fs.mkdir(`${ROOT}/data/screening`, { recursive: true });
      await fs.writeFile(spaceFile, JSON.stringify({ spaceId: task.spaceId }));
    }
  } catch {
    report({ ok: false, code: "spaceUnavailable" });
  }
} else {
  if (cfg.guarded || OP === "preview") report({ ok: false, code: "spaceUnavailable" });
  let spaceId;
  try { spaceId = JSON.parse(await fs.readFile(spaceFile, "utf8")).spaceId; } catch {}
  if (OP === "end" && !spaceId) report({ ok: true, closed: false, error: "noSpace" });
  try {
    task = spaceId ? await taskSpace(spaceId) : await taskSpace("猎聘每日筛选-" + Date.now());
  } catch {
    task = await taskSpace("猎聘每日筛选-" + Date.now());
  }
  if (task.spaceId !== spaceId) await fs.writeFile(spaceFile, JSON.stringify({ spaceId: task.spaceId, updatedAt: new Date().toISOString() }), "utf8").catch(() => {});
}
const home = task.page("p1") ?? (await task.pages())[0];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (a, b) => a + Math.random() * (b - a);
const businessDay = (date = new Date()) => new Date(+date + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
let out = { op: OP, ok: false };

/* ---------------- 读页面 ---------------- */

const quotaOf = () => home.evaluate(() => {
  const item = [...document.querySelectorAll(".data-rights-item")].find((el) => /主动沟通/.test(el.innerText));
  const m = item && item.innerText.match(/(\d+)\s*主动沟通/);
  return m ? Number(m[1]) : null;
});

const cardsOf = excluded => home.evaluate(ids => {
  const skip = new Set(ids);
  const norm = (s) => (s || "").replace(/\s+/g, " ").trim();
  return [...document.querySelectorAll("div.tlog-common-resume-card")].map((c, idx) => {
    let ext = null;
    try { ext = JSON.parse(decodeURIComponent(c.dataset.tlgExt || "")); } catch {}
    if (!ext?.res_id_encode || skip.has(ext.res_id_encode)) return null;
    skip.add(ext.res_id_encode);
    const blocks = [...c.querySelectorAll("div._40231WW8us")];
    const rows = (b) => b ? [...b.querySelectorAll("p")].map((p) => {
      const t = norm(p.innerText);
      const m = t.match(/^(.*?)\s+(\d{4}\.\d{2}-.*)$/);
      return { text: m ? norm(m[1]) : t, period: m ? norm(m[2]) : "" };
    }) : [];
    const detail = [...c.querySelectorAll(".new-resume-personal-detail span")].map((s) => norm(s.textContent));
    return {
      idx, resId: ext?.res_id_encode ?? null,
      name: norm(c.querySelector(".new-resume-personal-name em")?.textContent),
      age: detail[0] || "", years: detail[1] || "", eduLevel: detail[2] || "", city: detail[3] || "",
      expect: norm(c.querySelector(".personal-expect-content")?.innerText),
      work: rows(blocks[0]), edu: rows(blocks[1]),
      buttonText: norm([...c.querySelectorAll("button")].find((b) => /立即沟通|继续沟通|已沟通|沟通中/.test(b.innerText))?.innerText),
    };
  }).filter(Boolean);
}, excluded);

const filterText = () => home.evaluate(() => document.querySelector(".job-filter-wrapper")?.innerText.replace(/\s+/g, " ").trim() ?? "");
const firstResId = () => home.evaluate(() => {
  const c = document.querySelector("div.tlog-common-resume-card");
  try { return JSON.parse(decodeURIComponent(c.dataset.tlgExt)).res_id_encode; } catch { return null; }
});

async function gotoHome(force = false) {
  const url = await home.url();
  const onHome = /^https:\/\/h\.liepin\.com\/?(\?.*)?$/.test(url);
  const cards = await home.evaluate(() => document.querySelectorAll("div.tlog-common-resume-card").length).catch(() => 0);
  if (!force && onHome && cards > 0) return;
  await home.goto("https://h.liepin.com/", { timeout: 60000 });
  await home.waitForSelector("div.tlog-common-resume-card", { state: "visible", timeout: 30000 }).catch(error => {
    if (!cfg.guarded && OP !== "preview") throw error;
  });
  await home.waitForTimeout(1200);
}

async function pageIssue(page = home) {
  return page.evaluate(() => {
    const url = new URL(location.href);
    const text = document.title + (document.body?.innerText ?? "").slice(0, 800);
    if (/captchaPage|blankpage|intercept/i.test(url.href) || /账号行为异常|暂时禁止访问|安全中心-验证码/.test(text)) return "BLOCKED";
    if (url.hostname !== "h.liepin.com" || /\/(?:login|signin|passport)(?:\/|\.|$)/i.test(url.pathname) ||
        /登录已失效|请先登录|请重新登录/.test(text)) return "LOGIN_REQUIRED";
    return null;
  });
}

async function dropdownJobs() {
  return home.evaluate(() => {
    const list = document.querySelector(".job-filter-list");
    if (!list) return null;
    return [...list.querySelectorAll(".job-filter-list-item")].map(li => li.innerText.replace(/\s+/g, ""));
  });
}

// 复用本机当天的扫描记录。一次执行提前收尾后，下一单接着筛其余岗位。
async function scannedToday() {
  const dir = cfg.scanDir || `${ROOT}/data/screening`;
  const start = new Date();
  if (cfg.guarded) start.setTime(Date.parse(businessDay(start) + "T00:00:00+08:00"));
  else start.setHours(0, 0, 0, 0);
  const since = start.toISOString().replace(/\D/g, "").slice(0, 12);
  const seen = new Set();
  const excluded = new Set();
  for (const name of await fs.readdir(dir)) {
    if (!/^scan-\d{12,17}\.json$/.test(name) || name.slice(5, 17) < since) continue;
    const row = JSON.parse(await fs.readFile(`${dir}/${name}`, "utf8"));
    if (!(new Date(row.scannedAt) >= start)) continue;
    if (!cfg.onlyNew || row.onlyNew) seen.add(String(row.job || row.filter).replace(/\s+/g, ""));
    if (cfg.onlyNew) for (const card of row.cards || []) if (card.resId) excluded.add(card.resId);
  }
  return { seen, excluded };
}

/* 切岗位：点开下拉 → 按全等名定位 → 按坐标点 → 回读筛选器文字确认。
 * 回读不一致就 Esc 关掉重试一次；两次都不行就报错，绝不闷头读旧列表。 */
async function selectJob(job, seen) {
  let want = String(job || "").replace(/\s+/g, "").trim();
  const current = async () => (await filterText()).replace(/\s+/g, "");
  if (!seen && want && (await current()) === want) return { ok: true, filter: await filterText(), jobs: null, switched: false };

  let jobs = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    await home.click(".job-filter-wrapper").catch(() => {});
    await home.waitForTimeout(700);
    jobs = await dropdownJobs();
    if (!jobs) {
      await home.keyboard.press("Escape");
      await home.waitForTimeout(400);
      if (attempt === 1) { await gotoHome(true); }
      continue;
    }
    const available = jobs.filter(name => !seen?.has(name) && COMPANIES[name]);
    if (seen && !available.includes(want)) want = available[0];
    if (!want) {
      await home.keyboard.press("Escape");
      return { ok: false, code: "jobsExhausted", jobs: [] };
    }
    if (!jobs.includes(want)) return { ok: false, code: "unknownJob", jobs, filter: await filterText() };
    // 下拉菜单本身可滚动，最后一项的原坐标可能落在菜单外。
    const target = await home.evaluate(name => {
      const options = [...document.querySelectorAll(".job-filter-list .job-filter-list-item")]
        .filter(li => li.innerText.replace(/\s+/g, "") === name);
      if (options.length !== 1) return null;
      const li = options[0];
      li.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
      const r = li.getBoundingClientRect();
      const x = r.x + r.width / 2, y = r.y + r.height / 2;
      return li.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
    }, want);
    if (!target) return { ok: false, code: "switchFailed", jobs, filter: await filterText() };
    const oldFirst = await firstResId();
    await home.mouse.click(target.x, target.y, { label: "切换到 " + want });
    await home.waitForTimeout(2600);
    for (let i = 0; i < 8; i++) {
      if ((await current()) === want) break;
      await home.waitForTimeout(500);
    }
    if ((await current()) === want) {
      for (let i = 0; i < 6; i++) { if ((await firstResId()) !== oldFirst) break; await home.waitForTimeout(600); }
      await home.evaluate(() => window.scrollTo(0, 0));
      await home.waitForTimeout(500);
      return { ok: true, job: want, filter: await filterText(), jobs: available, switched: true };
    }
    await home.keyboard.press("Escape");
    await home.waitForTimeout(500);
  }
  return { ok: false, code: "switchFailed", filter: await filterText(), jobs };
}

async function readCards(limit, excluded) {
  let cards = await cardsOf(excluded);
  let guard = 0;
  while (cards.length < limit && guard < 6) {
    const before = cards.length;
    await home.mouse.move(760, 700);
    await home.mouse.wheel(0, 1100, { label: "向下加载推荐卡片" });
    await home.waitForTimeout(1500);
    cards = await cardsOf(excluded);
    guard++;
    if (cards.length === before) {
      await home.mouse.wheel(0, 800, { label: "再滚一次确认到底" });
      await home.waitForTimeout(1200);
      cards = await cardsOf(excluded);
      if (cards.length === before) break;
    }
  }
  return cards.slice(0, limit);
}

/* ---------------- 打开详情 ---------------- */

async function ensureCardLoaded(resId) {
  for (let round = 0; round < 8; round++) {
    const found = await home.evaluate((id) => {
      const card = [...document.querySelectorAll("div.tlog-common-resume-card")].find((c) => {
        try { return JSON.parse(decodeURIComponent(c.dataset.tlgExt || "")).res_id_encode === id; } catch { return false; }
      });
      if (!card) return null;
      card.scrollIntoView({ block: "center" });
      const el = card.querySelector(".new-resume-personal-expect") || card.querySelector("div._40231aNtdM");
      const r = (el || card).getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }, resId);
    if (found) return found;
    await home.mouse.move(760, 700);
    await home.mouse.wheel(0, 1000, { label: "继续加载找目标卡" });
    await home.waitForTimeout(1400);
  }
  return null;
}

async function openDetail(resId) {
  await gotoHome();
  if (cfg.job && !(await selectJob(cfg.job)).ok) return { ok: false, code: "switchFailed" };
  const pos = await ensureCardLoaded(resId);
  if (!pos) return { ok: false, code: "noCard" };
  const popupPromise = home.waitForEvent("popup", { timeout: 20000 }).catch(() => null);
  await humanClick(home, { x: pos.x, y: pos.y });
  const popup = await popupPromise;
  if (!popup) return { ok: false, code: "noPopup" };
  const page = popup.label ? task.page(popup.label) : await task.adopt(popup.page);
  await page.waitForLoadState("domcontentloaded");
  await page.waitForTimeout(1800);
  const url = await page.url();
  if (!/showresumedetail/.test(url)) return { ok: false, code: "wrongPage", url };
  return { ok: true, label: page.label, url };
}

async function detailPage(label = cfg.detailLabel) {
  const pages = await task.pages();
  for (const p of pages) {
    if (p.label === home.label || p.label !== label) continue;
    const url = await p.url();
    if (/showresumedetail/.test(url)) return p;
  }
  return null;
}

async function readResume(page) {
  return page.evaluate(() => {
    const norm = (s) => (s || "").replace(/\s+/g, " ").trim();
    const secText = (heading) => {
      const h = [...document.querySelectorAll("h3")].find((x) => norm(x.innerText) === heading);
      return h ? norm(h.parentElement.innerText).slice(0, 800) : "";
    };
    const work = [...document.querySelectorAll("#resume-detail-work-info .rd-work-item-cont")].map((item) => ({
      company: norm(item.querySelector("h5")?.getAttribute("title") || item.querySelector("h5")?.innerText),
      title: norm(item.querySelector("h6.job-name")?.innerText),
      period: norm(item.querySelector(".rd-work-time")?.innerText),
    }));
    const edu = [...document.querySelectorAll("#resume-detail-edu-info .rd-edu-info-item")].map((item) => ({
      school: norm(item.querySelector(".school-name")?.getAttribute("title") || item.querySelector(".school-name")?.innerText),
      major: norm(item.querySelector(".school-special")?.getAttribute("title") || item.querySelector(".school-special")?.innerText),
      degree: norm(item.querySelector(".school-degree")?.innerText),
      time: norm(item.querySelector(".school-time")?.innerText),
      tags: [...item.querySelectorAll(".edu-school-tags .tag-item")].map((t) => norm(t.innerText)),
    }));
    const body = document.body.innerText;
    return {
      name: norm(document.querySelector("h4.name")?.innerText),
      basic: norm(document.querySelector(".name-box")?.innerText).slice(0, 60),
      intent: secText("求职意向"),
      work,
      edu,
      has211: edu.some((e) => e.tags.includes("211")),
      hasDoubleFirst: edu.some((e) => e.tags.includes("双一流")),
      selfEvaluation: secText("自我评价"),
      hasAttachment: /附件简历/.test(body),
      source: "detail",
    };
  });
}

/* ---------------- 开聊 ---------------- */

async function closePopup(page) {
  for (let i = 0; i < 3; i++) {
    const r = await page.evaluate(() => {
      const m = [...document.querySelectorAll(".ant-im-modal-wrap")].find((n) => n.getBoundingClientRect().height > 50);
      if (!m) return { visible: false };
      const x = m.querySelector(".ant-im-modal-close-x") || m.querySelector(".ant-im-modal-close");
      const rect = x ? x.getBoundingClientRect() : null;
      return { visible: true, x: rect ? { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 } : null };
    });
    if (!r.visible) return { ok: true };
    if (!r.x) return { ok: false, code: "noClose" };
    await humanClick(page, r.x);
    await page.waitForTimeout(700);
    const still = await page.evaluate(() => [...document.querySelectorAll(".ant-im-modal-wrap")].some((n) => n.getBoundingClientRect().height > 50));
    if (!still) return { ok: true };
  }
  await page.keyboard.press("Escape");
  await page.waitForTimeout(500);
  const still = await page.evaluate(() => [...document.querySelectorAll(".ant-im-modal-wrap")].some((n) => n.getBoundingClientRect().height > 50));
  return still ? { ok: false, code: "stillOpen" } : { ok: true, via: "escape" };
}

async function maybeSuppressPopup(page) {
  // 勾「七天内不再提示」；失败不影响主流程，浮层照旧关掉
  return page.evaluate(() => {
    const leaf = [...document.querySelectorAll(".ant-im-modal-wrap *")].find((e) => e.children.length === 0 && /七天内不再提示/.test(e.textContent));
    if (!leaf) return { found: false };
    const label = leaf.closest("label") || leaf.parentElement;
    const input = label?.querySelector("input[type=checkbox]");
    if (!input) return { found: true, input: false };
    if (input.checked) return { found: true, checked: true };
    input.click();
    return { found: true, checked: input.checked, clicked: true };
  }).catch(() => ({ found: false }));
}

async function greetCurrent(ledger, label) {
  const page = await detailPage(label);
  if (!page) return { ok: false, code: "noDetailTab" };
  const issue = await pageIssue(page);
  if (issue) return { ok: false, code: issue };
  const btn = await page.evaluate(() => {
    const b = document.querySelector("button.chat-btn");
    if (!b) return null;
    const r = b.getBoundingClientRect();
    return { text: b.innerText.trim(), x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  if (!btn) return { ok: false, code: "noChatButton" };
  const name = await page.evaluate(() => document.querySelector("h4.name")?.innerText.replace(/\s+/g, ""));
  if (!cfg.name || name !== cfg.name.replace(/\s+/g, "")) {
    await page.close();
    return { ok: false, code: "wrongCandidate" };
  }
  if (/继续沟通|已沟通/.test(btn.text)) {
    await page.close();
    return { ok: true, already: true, code: "alreadyGreeted" };
  }
  if (!/立即沟通/.test(btn.text)) return { ok: false, code: "noChatButton" };
  const quotaBefore = await quotaOf();
  if (cfg.guarded && !Number.isInteger(quotaBefore)) return { ok: false, code: "quotaUnavailable" };
  if (quotaBefore !== null && quotaBefore <= 0) return { ok: false, code: "quotaEmpty", quota: 0 };

  if (cfg.guarded) {
    ledger.pending = { resId: cfg.resId, job: cfg.job, stage: "greet", startedAt: new Date().toISOString() };
    await saveLedger(ledger);
  }
  await humanClick(page, { x: btn.x, y: btn.y });
  // 等按钮变「继续沟通」或浮层出现
  let after = "";
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(400);
    const s = await page.evaluate(() => ({
      text: document.querySelector("button.chat-btn")?.innerText.trim() || "",
      modal: [...document.querySelectorAll(".ant-im-modal-wrap")].some((n) => n.getBoundingClientRect().height > 50),
    }));
    after = s.text;
    if (/继续沟通|已沟通/.test(s.text) || s.modal) break;
  }
  if (!/继续沟通|已沟通/.test(after)) {
    if (cfg.guarded) return { ok: false, code: "unknownSubmission" };
    const shot = await page.screenshot({ path: `${ROOT}/data/shots/greet-fail-${Date.now()}.png` });
    return { ok: false, code: "noStateChange", after, shot };
  }

  // 首条沟通确认后先记账，即使随后窗口变化，也不会重复开聊。
  const quotaAfter = await quotaOf();
  const date = cfg.guarded ? businessDay() : new Date().toISOString().slice(0, 10);
  const entry = { date, job: cfg.job, name: cfg.name, quotaAfter };
  ledger.greeted[cfg.resId] = entry;
  if (cfg.guarded) {
    ledger.pending.stage = "followUp";
    const confirmedToday = Object.values(ledger.greeted).filter(row => row.date === date).length;
    if (confirmedToday % 5 === 0) {
      ledger.nextGreetingAt = new Date(Date.now() + rand(180000, 360000)).toISOString();
    }
  }
  await saveLedger(ledger);
  const tip = await maybeSuppressPopup(page);
  const closed = await closePopup(page);
  const shot = await page.screenshot({ path: `${ROOT}/data/shots/greet-ok-${Date.now()}.png` }).catch(() => null);
  const followUp = closed.ok ? await sendFollowUp(page).catch(() => ({ ok: false, code: "unconfirmed" }))
    : { ok: false, code: "popupStillOpen" };
  entry.followUp = followUp;
  if (cfg.guarded && followUp.code !== "unconfirmed") delete ledger.pending;
  await saveLedger(ledger);
  await page.close();
  return { ok: true, greeted: true, buttonAfter: after, quotaBefore, quotaAfter, tip, popup: closed, shot, followUp };
}

/* ---------------- 继续沟通：弹窗里补发第二句 ---------------- */

function secondSentence(job) {
  const company = COMPANIES[job];
  if (!company) return null;
  return `这个岗位服务的是${company}，如果可以的话，提供一下简历和联系方式，我这边同步给实际用人部门。`;
}

// 在刚刚完成开聊的同一详情标签里继续，避免刷新推荐列表后丢失目标。
async function chatBoxInfo(page, text) {
  return page.evaluate(({ name, text }) => {
    const box = document.querySelector(".ant-im-modal.im-ui-basic-chat-modal") || document.querySelector(".im-ui-chat-container");
    if (!box || !box.getBoundingClientRect().height) return null;
    const input = box.querySelector("textarea");
    const send = box.querySelector(".im-ui-basic-send-btn") ||
      [...box.querySelectorAll("button")].find(b => /发送/.test(b.innerText));
    if (!input || !send) return null;
    const header = box.querySelector(".im-ui-pro-chat-header-name, .im-ui-basic-chat-header-name, .im-ui-basic-chat-header");
    const title = (header?.innerText || box.innerText.slice(0, 40)).replace(/\s+/g, "");
    const sent = [...box.querySelectorAll(".im-ui-message-item-send .im-ui-txt .text")]
      .some(el => el.innerText.trim() === text);
    const center = el => {
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    };
    return { matches: !!name && title.includes(name.replace(/\s+/g, "")), sent,
      value: input.value, input: center(input), send: center(send) };
  }, { name: cfg.name, text });
}

async function sendFollowUp(page) {
  const text = secondSentence(cfg.job);
  if (!text) return { ok: false, code: "noCompanyMapping" };
  const button = await page.evaluate(() => {
    const el = document.querySelector("button.chat-btn");
    if (!el || el.innerText.replace(/\s+/g, "") !== "继续沟通") return null;
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  if (!button) return { ok: false, code: "noContinue" };
  await humanClick(page, button);
  let box;
  for (let i = 0; i < 14 && !box; i++) {
    await page.waitForTimeout(500);
    box = await chatBoxInfo(page, text);
  }
  if (!box) return { ok: false, code: "noChatPopup" };
  if (!box.matches) return { ok: false, code: "wrongConversation" };
  if (box.sent || box.value) return { ok: false, code: "existingMessage" };
  await humanClick(page, box.input);
  await page.fill(".im-ui-chat-container textarea", text).catch(async () => { await page.keyboard.insertText(text); });
  await page.waitForTimeout(400);
  const check = await chatBoxInfo(page, text);
  if (!check?.matches || check.sent || check.value !== text) return { ok: false, code: "inputChanged" };
  await humanClick(page, check.send);
  // 只等回执，不再次点击发送。输入框里的草稿或候选人的原文不算回执。
  for (let i = 0; i < 16; i++) {
    await page.waitForTimeout(500);
    const after = await chatBoxInfo(page, text);
    if (after?.matches && after.sent && !after.value) return { ok: true, sent: true };
  }
  return { ok: false, sent: false, code: "unconfirmed" };
}

/* ---------------- 台账 ---------------- */

async function loadLedger() {
  try {
    const data = JSON.parse(await fs.readFile(`${STATE}/ledger/liepin_screening.json`, "utf8"));
    return data?.greeted && typeof data.greeted === "object" && !Array.isArray(data.greeted) ? data : null;
  } catch (error) {
    return error.code === "ENOENT" ? { updatedAt: null, greeted: {} } : null;
  }
}
async function saveLedger(ledger) {
  const directory = `${STATE}/ledger`;
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  ledger.updatedAt = new Date().toISOString();
  const temporary = `${directory}/.screening-${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, JSON.stringify(ledger, null, 2), { encoding: "utf8", mode: 0o600, flag: "wx" });
    await fs.rename(temporary, `${directory}/liepin_screening.json`);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

/* ---------------- 分派 ---------------- */

if (OP === "preview") {
  await gotoHome();
  if (cfg.accountId) await (await import(`${SCRIPTS}/liepin-account.js`)).verifyAccount(home,cfg.accountId).catch(()=>report({ok:false,code:"accountMismatch"}));
  const issue = await pageIssue();
  if (issue) report({ ok: false, code: issue });
  const quota = await quotaOf();
  if (!Number.isInteger(quota)) report({ ok: false, code: "quotaUnavailable" });
  const sw = await selectJob(undefined, new Set());
  if (!sw.ok) report({ ok: false, code: sw.code, quota });
  const cards = await readCards(1, []);
  report({ ok: true, quota, mappedJobs: sw.jobs.length, cardsObserved: cards.length });
} else if (OP === "scan") {
  await gotoHome();
  if (cfg.accountId) await (await import(`${SCRIPTS}/liepin-account.js`)).verifyAccount(home,cfg.accountId).catch(()=>report({ok:false,code:"accountMismatch"}));
  const issue = await pageIssue();
  if (issue) report({ ok: false, code: issue });
  const quota = await quotaOf();
  if (cfg.guarded && !Number.isInteger(quota)) report({ ok: false, code: "quotaUnavailable" });
  if (cfg.guarded && quota === 0) report({ ok: false, code: "quotaEmpty", quota });
  const { seen, excluded } = await scannedToday();
  if (cfg.onlyNew || cfg.guarded) {
    const ledger = await loadLedger();
    if (!ledger) report({ ok: false, code: "ledgerUnavailable" });
    if (ledger.pending) report({ ok: false, code: "unknownSubmission" });
    for (const id of Object.keys(ledger.greeted)) excluded.add(id);
  }
  const sw = await selectJob(cfg.job, seen);
  if (!sw.ok) {
    out = { ...out, ok: false, code: sw.code, jobs: sw.jobs ?? null, filter: sw.filter };
    console.log(JSON.stringify(out));
    process.exit(0);
  }
  const cards = await readCards(Math.min(20, cfg.limit ?? 20), [...excluded]);
  const stamp = new Date().toISOString().replace(/\D/g, "");
  const file = `${cfg.scanDir || ROOT + "/data/screening"}/scan-${stamp}.json`;
  const batch = { job: sw.job, scannedAt: new Date().toISOString(), quota, filter: sw.filter, count: cards.length, cards };
  if (cfg.onlyNew) batch.onlyNew = true;
  await fs.writeFile(file, JSON.stringify(batch, null, 2), "utf8");
  out = { ...out, ok: true, file, ...batch, remaining_jobs: sw.jobs.filter(j => j !== sw.job) };
} else if (OP === "open") {
  const r = await openDetail(cfg.resId);
  out = { ...out, ...r };
} else if (OP === "read") {
  const page = await detailPage();
  if (!page) out = { ...out, ok: false, code: "noDetailTab" };
  else out = { ...out, ok: true, label: page.label, resume: await readResume(page) };
} else if (OP === "greetById" || OP === "greet") {
  const ledger = await loadLedger();
  if (!ledger) {
    out.code = "ledgerUnavailable";
  } else if (!cfg.resId || !cfg.name || !COMPANIES[cfg.job]) {
    out.code = "missingCandidateOrJob";
  } else if (ledger.greeted[cfg.resId]) {
    if (ledger.pending) report({ ok: false, code: "unknownSubmission" });
    if (OP === "greet") await (await detailPage())?.close();
    out = { ...out, ok: true, already: true, code: "alreadyGreeted" };
  } else {
    if (ledger.pending) report({ ok: false, code: "unknownSubmission" });
    if (cfg.accountId) await (await import(`${SCRIPTS}/liepin-account.js`)).verifyAccount(home,cfg.accountId).catch(()=>report({ok:false,code:"accountMismatch"}));
  const issue = await pageIssue();
    if (issue) report({ ok: false, code: issue });
    const waitMs = Date.parse(ledger.nextGreetingAt) - Date.now();
    if (waitMs > 0) report({ ok: false, code: "cooldown", waitMs: Math.min(waitMs, 360000) });
    const opened = OP === "greetById" ? await openDetail(cfg.resId) : { ok: true, label: cfg.detailLabel };
    if (!opened.ok) out.code = opened.code ?? "openFailed";
    else {
      const r = await greetCurrent(ledger, opened.label);
      out = { ...out, ...r, label: opened.label };
      if (r.greeted && r.followUp?.code !== "unconfirmed") {
        const pause = cfg.pauseMs ?? (OP === "greetById" ? [50000, 95000] : [55000, 130000]);
        out.pauseMs = Math.round(rand(pause[0], pause[1]));
        await sleep(out.pauseMs);
      }
    }
  }
} else if (OP === "close") {
  const page = await detailPage();
  if (!page) out = { ...out, ok: false, code: "noDetailTab" };
  else { await page.close(); out = { ...out, ok: true }; }
} else if (OP === "end") {
  /* 任务收尾：关掉 ego space，并清掉 space.json，下次运行重新开一个干净空间 */
  const entry = (await listTaskSpaces()).find((s) => s.id === task.spaceId);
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
} else if (OP === "quota") {
  /* 额度只在页面加载时渲染，读之前必须强制刷新，否则拿到的是旧值 */
  await gotoHome(true);
  if (cfg.accountId) await (await import(`${SCRIPTS}/liepin-account.js`)).verifyAccount(home,cfg.accountId).catch(()=>report({ok:false,code:"accountMismatch"}));
  const issue = await pageIssue();
  if (issue) report({ ok: false, code: issue });
  out = { ...out, ok: true, quota: await quotaOf() };
} else {
  out = { ...out, ok: false, code: "unknownOp" };
}

console.log(JSON.stringify(out));
