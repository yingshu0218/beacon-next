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
const clock=cfg.trace && await import(SCRIPTS+'/step-clock.js')
const evidence=cfg.evidence && await import(SCRIPTS+'/platform-evidence.js')
const rawApi={list:()=>listTaskSpaces(),open:(...args)=>taskSpace(...args)}
const api=clock?clock.clockApi(cfg,rawApi.list,rawApi.open):rawApi
const settle=(page,ms,key)=>clock?clock.interval(ms,key):page.waitForTimeout(ms)
const report=result=>{throw Object.assign(Error('report'),{output:{op:OP,...result}})}
async function execute() {
const CONTENT = `${STATE}/content`;
const inspectProfile = OP === "profile";
const COMPANIES = OP === "end" || inspectProfile ? {} : await fs.readFile(`${CONTENT}/screening.job-companies.json`, "utf8")
  .then((raw) => JSON.parse(raw).jobs ?? {})
  .catch(() => report({ ok: false, code: "contentUnavailable" }));
if (!inspectProfile && OP !== "end" && !Object.keys(COMPANIES).length) report({ ok: false, code: "contentUnavailable" });

const spaceFile = `${ROOT}/data/screening/space.json`;
let task;
if (cfg.profileId && cfg.spaceName) {
  try {
    const entries = (await api.list()).filter(space => space.name === cfg.spaceName);
    const [entry] = entries;
    if ((inspectProfile && entry) || entries.length > 1 || (entry && (entry.ownership !== "agent" ||
        (entry.profileId && entry.profileId !== cfg.profileId)))) {
      report({ ok: false, code: "spaceUnavailable" });
    }
    if (cfg.projectSpace && entry) {
      const owned = await fs.readFile(spaceFile, "utf8").then(JSON.parse).catch(() => null);
      if (owned?.spaceId !== entry.id) report({ ok: false, code: "spaceUnavailable" });
    }
    if (OP === "end") {
      if (entry) await (await api.open(entry.id)).finish({ keep: [] });
      report({ ok: true, closed: true, spaceId: entry?.id });
    }
    if (!entry && !["scan", "quota", "preview", "profile"].includes(OP)) report({ ok: false, code: "spaceUnavailable" });
    task = entry ? await api.open(entry.id) : await api.open(cfg.spaceName, { profileId: cfg.profileId });
    if (cfg.projectSpace && !entry) {
      await fs.mkdir(`${ROOT}/data/screening`, { recursive: true });
      await fs.writeFile(spaceFile, JSON.stringify({ spaceId: task.spaceId }));
    }
  } catch (error) {
    if(error.output) throw error
    report({ ok: false, code: "spaceUnavailable" });
  }
} else {
  if (inspectProfile || cfg.guarded || OP === "preview") report({ ok: false, code: "spaceUnavailable" });
  let spaceId;
  try { spaceId = JSON.parse(await fs.readFile(spaceFile, "utf8")).spaceId; } catch {}
  if (OP === "end" && !spaceId) report({ ok: true, closed: false, error: "noSpace" });
  try {
    task = spaceId ? await api.open(spaceId) : await api.open("猎聘每日筛选-" + Date.now());
  } catch {
    task = await api.open("猎聘每日筛选-" + Date.now());
  }
  if (task.spaceId !== spaceId) await fs.writeFile(spaceFile, JSON.stringify({ spaceId: task.spaceId, updatedAt: new Date().toISOString() }), "utf8").catch(() => {});
}
const prior=evidence && await evidence.beginEvidence(cfg,task)
if(prior) report({ok:false,code:prior,beforeSubmit:true})
const home = task.page("p1") ?? (await task.pages())[0];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (a, b) => a + Math.random() * (b - a);
const businessDay = (date = new Date()) => new Date(+date + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
let out = { op: OP, ok: false,spaceId:task.spaceId };
let pressed=false;
async function currentAccount() {
  const entry=(await api.list()).find(e=>e.id===task.spaceId)
  if(!entry||entry.name!==cfg.spaceName||entry.ownership!=='agent'||(entry.profileId && entry.profileId!==cfg.profileId))
    report({ok:false,code:'spaceUnavailable',beforeSubmit:!pressed})
  const {verifyAccount}=await import(SCRIPTS+'/liepin-account.js')
  await verifyAccount(home,cfg.accountId).catch(()=>report({ok:false,code:'accountMismatch',beforeSubmit:!pressed}))
  if(Date.now()>=cfg.deadline || await fs.access(cfg.stopFile).then(()=>true,e=>e.code!=='ENOENT'))
    report({ok:false,code:'stopped',beforeSubmit:!pressed})
}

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
  await settle(home,1200,'screen.load');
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

// 虚拟列表滚动时会复用节点。每一屏重新读取名称和命中位置，不缓存 DOM 或点击坐标。
async function dropdownFrame() {
  return home.evaluate(() => {
    const list = document.querySelector(".job-filter-list");
    if (!list) return null;
    const items = [...list.querySelectorAll(".job-filter-list-item")];
    let box = list;
    let aboveList = 0;
    for (let el = items[0]?.parentElement; el && el !== document.body && el !== document.documentElement; el = el.parentElement) {
      if (el.scrollHeight > el.clientHeight + 1 && /auto|scroll|overlay/.test(getComputedStyle(el).overflowY)) {
        box = el;
        break;
      }
      // 兼容选项外的虚拟滚动容器和列表外的弹层，避免把整页当作下拉。
      if (el === list || aboveList) aboveList++;
      if (aboveList > 3) break;
    }
    const rect = box.getBoundingClientRect();
    const left = Math.max(0, rect.left), right = Math.min(window.innerWidth, rect.right);
    const top = Math.max(0, rect.top), bottom = Math.min(window.innerHeight, rect.bottom);
    if (bottom <= top || right <= left || !box.clientHeight) return null;
    const x = (left + right) / 2, y = (top + bottom) / 2;
    const rows = [];
    for (const el of items) {
      const name = el.innerText.replace(/\s+/g, "");
      const r = el.getBoundingClientRect();
      const h = Math.min(bottom, r.bottom) - Math.max(top, r.top);
      if (!name || h < 1 || r.right <= left || r.left >= right) continue;
      const px = (Math.max(left, r.left) + Math.min(right, r.right)) / 2;
      const py = Math.max(top, r.top) + h / 2;
      const hit = el.contains(document.elementFromPoint(px, py));
      rows.push({ name, h, point: hit ? { x: px, y: py } : null });
    }
    const expected = Number(items[0]?.getAttribute?.("aria-setsize")) || 0;
    return { rows, expected, x, y, height: bottom - top, offset: box.scrollTop,
      max: Math.max(0, box.scrollHeight - box.clientHeight), canScroll: box.contains(document.elementFromPoint(x, y)) };
  });
}

async function scrollMenu(frame, delta) {
  if (!frame.canScroll) return null;
  await home.mouse.move(frame.x, frame.y);
  await home.mouse.wheel(0, Math.round(delta), { label: "滚动核对猎聘岗位" });
  for (let i = 0; i <= 4; i++) {
    if(i) await home.waitForTimeout(240);
    const next = await dropdownFrame();
    if (!next) return null;
    if (next.rows.length && (next.offset - frame.offset) * Math.sign(delta) > 0) return next;
  }
  return null;
}

async function dropdownJobs() {
  let frame = await dropdownFrame();
  // 菜单可能保留上次所选岗位的位置。先回到顶部，再按有重叠的窗口向下读。
  for (let i = 0; frame && frame.offset > 1 && i < 5; i++) frame = await scrollMenu(frame, -frame.offset);
  if (!frame || frame.offset > 1) return null;
  const positions = new Map();
  let previous = new Set();
  for (let step = 0; step < 80; step++) {
    if (!frame?.rows.length) return null;
    if (frame.offset >= frame.max - 1) {
      // 等待到底后的异步渲染或增量加载。
      await home.waitForTimeout(400);
      frame = await dropdownFrame();
      if (!frame?.rows.length) return null;
    }
    const names = new Set(frame.rows.map(row => row.name));
    if (previous.size && !frame.rows.some(row => previous.has(row.name))) return null;
    if (names.size !== frame.rows.length) return null;
    for (const { name, h, point } of frame.rows) {
      const old = positions.get(name);
      if (old && !previous.has(name)) return null;
      if (!old || (point && h > old.visible)) positions.set(name, { offset: frame.offset, visible: point ? h : 0 });
    }
    if (frame.offset >= frame.max - 1) {
      if (frame.expected > positions.size) return null;
      return { positions, frame };
    }
    previous = names;
    frame = await scrollMenu(frame, Math.min(frame.max - frame.offset, Math.max(1, Math.floor(frame.height * 0.6))));
  }
  return null;
}

async function locateJob(menu, want) {
  const offset = menu.positions.get(want).offset;
  let frame = menu.frame;
  for (let i = 0; frame && i < 5 && Math.abs(offset - frame.offset) > 1; i++) {
    frame = await scrollMenu(frame, offset - frame.offset);
  }
  if (!frame) return null;
  const matches = (await dropdownFrame())?.rows.filter(row => row.name === want);
  return matches?.length === 1 ? matches[0].point : null;
}

// 复用本机当天的扫描记录。一次执行提前收尾后，下一单接着筛其余岗位。
async function scannedToday() {
  const dir = cfg.scanDir || `${ROOT}/data/screening`;
  const start = new Date();
  if (cfg.guarded) start.setTime(Date.parse(businessDay(start) + "T00:00:00+08:00"));
  else start.setHours(0, 0, 0, 0);
  const since = start.toISOString().replace(/\D/g, "").slice(0, 12);
  const seen = new Set(cfg.dryRun ? cfg.previewJobs : []);
  const excluded = new Set(cfg.dryRun ? cfg.previewIds : []);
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
  const requested = String(job || "").replace(/\s+/g, "").trim();
  const current = async () => (await filterText()).replace(/\s+/g, "");
  if (!seen && requested && (await current()) === requested) return { ok: true, filter: await filterText(), jobs: null, switched: false };

  let jobs = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const toggle=await humanClickLocator(home,{kind:'css',value:'.job-filter-wrapper'}).catch(()=>({ok:false}));
    if(toggle?.ok===false) return {ok:false,code:'jobListIncomplete'}
    await settle(home,700,'screen.menu');
    const menu = await dropdownJobs();
    if (!menu) {
      await home.keyboard.press("Escape");
      await settle(home,400,'screen.close');
      if (attempt === 1) return { ok: false, code: "jobListIncomplete" };
      continue;
    }
    jobs = [...menu.positions.keys()];
    const mapped = jobs.filter(name => Object.hasOwn(COMPANIES, name) && COMPANIES[name]);
    const available = mapped.filter(name => !seen?.has(name));
    const want = requested || available[0];
    const fail = async code => {
      await home.keyboard.press("Escape");
      return { ok: false, code, jobs: available, filter: await filterText() };
    };
    if (!want) return fail(mapped.length ? "jobsExhausted" : "noMappedJobs");
    if (!mapped.includes(want)) return fail("unknownJob");
    if (seen?.has(want)) return fail("jobAlreadyScanned");
    const oldFirst = await firstResId();
    const target = await locateJob(menu, want);
    if (!target) return fail("switchFailed");
    if((await humanClick(home,target))?.ok===false) return fail('switchFailed');
    await settle(home,2600,'screen.select');
    for (let i = 0; i < 8; i++) {
      if ((await current()) === want) break;
      await home.waitForTimeout(500);
    }
    if ((await current()) === want) {
      for (let i = 0; i < 6; i++) { if ((await firstResId()) !== oldFirst) break; await home.waitForTimeout(600); }
      const scrollY = await home.evaluate(() => window.scrollY);
      if (scrollY > 0) {
        await home.mouse.move(760, 500);
        await home.mouse.wheel(0, -Math.ceil(scrollY), { label: "回到推荐卡片顶部" });
        await settle(home,500,'screen.top');
      }
      return { ok: true, job: want, filter: await filterText(), jobs: available, discoveredJobs: jobs.length, mappedJobs: mapped.length, switched: true };
    }
    await home.keyboard.press("Escape");
    await settle(home,500,'screen.close');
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
    await settle(home,1500,'screen.scroll');
    cards = await cardsOf(excluded);
    guard++;
    if (cards.length === before) {
      await home.mouse.wheel(0, 800, { label: "再滚一次确认到底" });
      await settle(home,1200,'screen.load');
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
    await settle(home,1400,'screen.scroll');
  }
  return null;
}

async function openDetail(resId) {
  await gotoHome();
  await currentAccount()
  if (cfg.job && !(await selectJob(cfg.job)).ok) return { ok: false, code: "switchFailed" };
  const pos = await ensureCardLoaded(resId);
  if (!pos) return { ok: false, code: "noCard" };
  const popupPromise = home.waitForEvent("popup", { timeout: 20000 }).catch(() => null);
  await humanClick(home, { x: pos.x, y: pos.y });
  const popup = await popupPromise;
  if (!popup) return { ok: false, code: "noPopup" };
  const page = popup.label ? task.page(popup.label) : await task.adopt(popup.page);
  if(page.spaceId!==task.spaceId||page.openedBy==='unknown') return {ok:false,code:'spaceUnavailable'}
  await page.waitForLoadState("domcontentloaded");
  await settle(page,1800,'screen.detail');
  const url = await page.url();
  if (!/showresumedetail/.test(url)) return { ok: false, code: "wrongPage", url };
  return { ok: true, label: page.label, url };
}

async function detailPage(label = cfg.detailLabel) {
  const pages = await task.pages();
  for (const p of pages) {
    if (p.label === home.label || p.label !== label) continue;
    const url = await p.url();
    if (/^https:\/\/h\.liepin\.com\/.*showresumedetail/.test(url) && p.spaceId===task.spaceId && p.openedBy!=='unknown') return p;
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
    if((await humanClick(page, r.x))?.ok===false) return {ok:false,code:'noClose'};
    await settle(page,700,'screen.close');
    const still = await page.evaluate(() => [...document.querySelectorAll(".ant-im-modal-wrap")].some((n) => n.getBoundingClientRect().height > 50));
    if (!still) return { ok: true };
  }
  await page.keyboard.press("Escape");
  await settle(page,500,'screen.close');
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
    const issue=evidence && await evidence.beforeWrite(page)
    if(issue) return {ok:false,code:issue,beforeSubmit:true}
    ledger.pending = { resId: cfg.resId, job: cfg.job, stage: "greet", startedAt: new Date().toISOString() };
    await saveLedger(ledger);
  }
  await humanClick(page, { x: btn.x, y: btn.y },{beforePress:async point=>{
    await currentAccount()
    if((await filterText()).replace(/\s+/g,'')!==cfg.job || !(await quotaOf())) return false
    pressed=await page.evaluate(({name,point})=>{
      const button=document.querySelector('button.chat-btn')
      return !!button && button.contains(document.elementFromPoint(point.x,point.y)) && /立即沟通/.test(button.innerText)
        && document.querySelector('h4.name')?.innerText.replace(/\s+/g,'')===name.replace(/\s+/g,'')
    },{name:cfg.name,point})
    return pressed
  }});
  if(!pressed) {delete ledger.pending;await saveLedger(ledger);return {ok:false,code:'targetChanged',beforeSubmit:true}}
  // 等按钮变「继续沟通」或浮层出现
  let after = "";
  clock?.setPhase('screen.receipt')
  for (let i = 0; i <= 20; i++) {
    if(i) await page.waitForTimeout(400);
    const s = await page.evaluate(() => ({
      text: document.querySelector("button.chat-btn")?.innerText.trim() || "",
      modal: [...document.querySelectorAll(".ant-im-modal-wrap")].some((n) => n.getBoundingClientRect().height > 50),
    }));
    after = s.text;
    if (/继续沟通|已沟通/.test(s.text)) break;
  }
  if (!/继续沟通|已沟通/.test(after)) {
    if (cfg.guarded) return { ok: false, code: "unknownSubmission" };
    const shot = await page.screenshot({ path: `${ROOT}/data/shots/greet-fail-${Date.now()}.png` });
    return { ok: false, code: "noStateChange", after, shot };
  }

  // 首条沟通确认后先记账，即使随后窗口变化，也不会重复开聊。
  const quotaAfter = await quotaOf().catch(()=>null);
  const date = cfg.guarded ? businessDay() : new Date().toISOString().slice(0, 10);
  const entry = { date, job: cfg.job, name: cfg.name, quotaAfter };
  ledger.greeted[cfg.resId] = entry;
  if (cfg.guarded) {
    delete ledger.pending;
    const confirmedToday = Object.values(ledger.greeted).filter(row => row.date === date).length;
    if (confirmedToday % 5 === 0) {
      ledger.nextGreetingAt = new Date(Date.now() + rand(180000, 360000)).toISOString();
    }
  }
  await saveLedger(ledger);
  const closed = await closePopup(page).catch(()=>({ok:false}));
  return { ok:true,greeted:true,buttonAfter:after,quotaBefore,quotaAfter,popup:closed,resId:cfg.resId,job:cfg.job };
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
  if (!text || text!==cfg.text) return { ok: false, code: "noCompanyMapping" };
  const button = await page.evaluate(() => {
    const el = document.querySelector("button.chat-btn");
    if (!el || el.innerText.replace(/\s+/g, "") !== "继续沟通") return null;
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  if (!button) return { ok: false, code: "noContinue" };
  if((await humanClick(page, button))?.ok===false) return {ok:false,code:'noContinue'};
  let box;
  for (let i = 0; i <= 14 && !box; i++) {
    if(i) await page.waitForTimeout(500);
    box = await chatBoxInfo(page, text);
  }
  if (!box) return { ok: false, code: "noChatPopup" };
  if (!box.matches) return { ok: false, code: "wrongConversation" };
  if (box.sent || box.value) return { ok: false, code: "existingMessage" };
  if((await humanClick(page, box.input))?.ok===false) return {ok:false,code:'editorMissing'};
  await page.fill(".im-ui-chat-container textarea", text);
  await settle(page,400,'screen.input');
  const check = await chatBoxInfo(page, text);
  if (!check?.matches || check.sent || check.value !== text) return { ok: false, code: "inputChanged" };
  const issue=evidence && await evidence.beforeWrite(page)
  if(issue) return {ok:false,code:issue,beforeSubmit:true}
  await humanClick(page, check.send,{beforePress:async point=>{
    await currentAccount()
    const now=await chatBoxInfo(page,text)
    pressed=!!now?.matches && !now.sent && now.value===text &&
      Math.abs(now.send.x-point.x)<6 && Math.abs(now.send.y-point.y)<6
    return pressed
  }});
  if(!pressed)return {ok:false,code:'conversationChanged'}
  // 只等回执，不再次点击发送。输入框里的草稿或候选人的原文不算回执。
  for (let i = 0; i <= 16; i++) {
    if(i) await page.waitForTimeout(500);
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

// 本机绑定只读取登录入口和岗位菜单，不触及推荐卡、额度、台账或开聊操作。
async function inspectLiepin() {
  const { inspectHeader } = await import(`${SCRIPTS}/liepin-account.js`);
  await home.goto("https://h.liepin.com/", { timeout: 30000, waitUntil: "domcontentloaded" });
  await home.waitForSelector(".job-filter-wrapper", { state: "visible", timeout: 12000 }).catch(() => {});
  if (await pageIssue()) return { error: "login" };
  await settle(home,950,'screen.open');
  const { identity, markers, counts } = await inspectHeader(home, cfg.expected || cfg.alias || "");
  if (cfg.expected && cfg.expected !== identity) return { error: "changed" };
  if (await pageIssue()) return { error: "login" };
  await humanClickLocator(home,{kind:"css",value:".job-filter-wrapper"});
  await home.waitForSelector(".job-filter-list-item", { state: "visible", timeout: 5000 }).catch(() => {});
  const menu = await dropdownJobs();
  await home.keyboard.press("Escape");
  if (!identity) return { error: "identity", markers, counts, observed: menu?.positions.size ?? 0 };
  if (!menu) return { error: "incomplete", markers, counts };
  if ((await inspectHeader(home, identity)).identity !== identity) return { error: "changed" };
  return { identity, titles: [...menu.positions.keys()] };
}

if (inspectProfile) {
  let result;
  try { result = await inspectLiepin(); } catch { result = { error: "browser" }; }
  try {
    const entry = (await api.list()).find(s => s.id === task.spaceId);
    if (!entry || entry.name !== cfg.spaceName || entry.ownership !== "agent" ||
        (entry.profileId && entry.profileId !== cfg.profileId)) throw Error();
    await task.finish({ keep: [] });
  } catch { result = { error: "close" }; }
  report(result);
} else if (OP === "preview") {
  await gotoHome();
  if (cfg.accountId) await (await import(`${SCRIPTS}/liepin-account.js`)).verifyAccount(home,cfg.accountId).catch(()=>report({ok:false,code:"accountMismatch"}));
  const issue = await pageIssue();
  if (issue) report({ ok: false, code: issue });
  const quota = await quotaOf();
  if (!Number.isInteger(quota)) report({ ok: false, code: "quotaUnavailable" });
  const sw = await selectJob(undefined, new Set());
  if (!sw.ok) report({ ok: false, code: sw.code, quota });
  const cards = await readCards(1, []);
  report({ ok: true, quota, discoveredJobs: sw.discoveredJobs, mappedJobs: sw.mappedJobs, cardsObserved: cards.length });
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
    return out
  }
  const cards = await readCards(Math.min(100, cfg.limit ?? 20), [...excluded]);
  const stamp = new Date().toISOString().replace(/\D/g, "");
  const file = `${cfg.scanDir || ROOT + "/data/screening"}/scan-${stamp}.json`;
  const batch = { job: sw.job, scannedAt: new Date().toISOString(), quota, filter: sw.filter, count: cards.length, cards };
  if (cfg.onlyNew) batch.onlyNew = true;
  if (!cfg.dryRun) await fs.writeFile(file, JSON.stringify({...batch,cards:cards.map(({resId})=>({resId}))}), "utf8");
  out = { ...out, ok: true, ...batch,
    discoveredJobs: sw.discoveredJobs, mappedJobs: sw.mappedJobs, remaining_jobs: sw.jobs.filter(j => j !== sw.job) };
} else if (OP === "open") {
  const r = await openDetail(cfg.resId);
  out = { ...out, ...r };
} else if (OP === "read") {
  await currentAccount()
  const page = await detailPage();
  if (!page) out = { ...out, ok: false, code: "noDetailTab" };
  else out = { ...out, ok: true, label: page.label, resume: await readResume(page) };
} else if (OP === 'followUp') {
  await currentAccount()
  const ledger=await loadLedger(),page=await detailPage()
  const entry=ledger?.greeted[cfg.resId]
  if(cfg.dryRun || !page || !entry || entry.job!==cfg.job || entry.name!==cfg.name || entry.followUp ||
    (await page.evaluate(()=>document.querySelector('h4.name')?.innerText.replace(/\s+/g,'')))!==cfg.name.replace(/\s+/g,''))
    report({ok:false,code:'wrongCandidate',beforeSubmit:true})
  const r=await sendFollowUp(page)
  if(pressed) {
    entry.followUp={sent:!!r.sent,code:r.code}
    await saveLedger(ledger)
  }
  out={...out,...r,resId:cfg.resId,job:cfg.job}
} else if (OP === "greetById") {
  if(cfg.dryRun) report({ok:false,code:'notAuthorized',beforeSubmit:true})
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
    if (waitMs > 0) report({ ok: false, code: "cooldown", beforeSubmit:true,waitMs: Math.min(waitMs, 360000) });
    const opened = OP === "greetById" ? await openDetail(cfg.resId) : { ok: true, label: cfg.detailLabel };
    if (!opened.ok) out.code = opened.code ?? "openFailed";
    else {
      const r = await greetCurrent(ledger, opened.label);
      out = { ...out, ...r, label: opened.label };
      if (r.greeted) {
        const pause = cfg.pauseMs ?? (OP === "greetById" ? [50000, 95000] : [55000, 130000]);
        out.pauseMs = Math.round(rand(pause[0], pause[1]));
        if(cfg.waitFile) await (await import(SCRIPTS+'/mutual-wait.js')).mutualWait(cfg.waitFile)(out.pauseMs,'screen.greet')
        else await sleep(out.pauseMs);
      }
    }
  }
} else if (OP === "close") {
  const page = await detailPage();
  if (!page) out = { ...out, ok: false, code: "noDetailTab" };
  else { await page.close(); out = { ...out, ok: true }; }
} else if (OP === "end") {
  /* 任务收尾：关掉 ego space，并清掉 space.json，下次运行重新开一个干净空间 */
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

if(['greetById','followUp'].includes(OP) && !pressed) out.beforeSubmit=true
return out
}
let output
try { output=await execute() }
catch(error) { output=error.output || {op:OP,ok:false,code:'screenInterrupted'} }
if(evidence) await evidence.finishEvidence(output)
console.log(JSON.stringify(output))
