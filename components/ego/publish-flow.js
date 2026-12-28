// 仅处理授权快照中的岗位。填表、企业创建、提交和列表核实互相独立。
const spec=__BEACON_SPEC__
const SCRIPTS="__BEACON_SCRIPTS_URL__"
const ops=await import(SCRIPTS+'/ops.js')
const {verifyAccount}=await import(SCRIPTS+'/liepin-account.js')
const {existsSync}=await import('node:fs')
const clock=spec.trace && await import(SCRIPTS+'/step-clock.js')
const evidence=spec.evidence && await import(SCRIPTS+'/platform-evidence.js')
const rawApi={list:()=>listTaskSpaces(),open:(...args)=>taskSpace(...args)}
const api=clock?clock.clockApi(spec,rawApi.list,rawApi.open):rawApi
const cfg=spec.job
const dryRun=spec.dryRun!==false
const HOME="https://h.liepin.com/"
const LIST_RE=/job\/showlistpage/
const FORM_RE=/job\/showaddpage/
const steps=[]
let page, space, submitAttempted=false
const result={ok:false,steps,readback:{}}
async function step(name, run) {
  clock?.setPhase(name)
  const at = Date.now();
  try {
    const value = await run();
    steps.push({ name, ok: true, ms: Date.now() - at, value });
    return value;
  } catch (error) {
    steps.push({ name, ok: false, ms: Date.now() - at, error: error.message, detail: error.detail ?? null });
    throw error;
  }
}

/* ---- 组合：下拉选一项 ---- */
async function pickOption(inputSelector, text, label) {
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    await openSelectByInput(inputSelector);
    const option = await findOption(text);
    if (option) {
      ops.must(await ops.click(page, { x: option.x, y: option.y }, { label: `pick ${text}` }));
      await ops.press(page, "Escape");
      await ops.pause(200);
      return text;
    }
    await ops.press(page, "Escape");
    await ops.pause(300);
  }
  throw new Error(`下拉里找不到选项：${label} / ${text}`);
}

/* ---- 组合：比较用的归一化 ----
 * 平台会对字符做规范化（连字符↔一字线、全角↔半角括号、空格），
 * 所以比对名称时先抹掉这些差异，只比可读内容。 */
function normText(value) {
  return String(value ?? "")
    .replace(/[\s\u3000]/g, "")
    .replace(/[（）()【】\[\]{}<>《》]/g, "")
    .replace(/[·•・.。,，、;；:：'"'"'""\-—–－_/\\|]/g, "")
    .toLowerCase();
}

/** 0-1 相似度：先看包含关系，再看二元组重合 */
function similarity(a, b) {
  const x = normText(a);
  const y = normText(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  if (x.includes(y) || y.includes(x)) return 0.9;
  const grams = s => { const out = new Set(); for (let i = 0; i < s.length - 1; i += 1) out.add(s.slice(i, i + 2)); return out; };
  const ga = grams(x);
  const gb = grams(y);
  if (!ga.size || !gb.size) return 0;
  let hit = 0;
  for (const g of ga) if (gb.has(g)) hit += 1;
  return hit / Math.max(ga.size, gb.size);
}

/** 从职位名推类目搜索词：去掉通用后缀，再从前往后取二元组 */
function categoryKeywords(title, provided) {
  const generic = /(专家|资深|高级|中级|初级|工程师|主管|经理|总监|专员|主任|负责人|架构师|设计师|分析师|顾问|助理)$/;
  const base = String(title || "").replace(generic, "").replace(generic, "");
  const windows = [];
  for (let i = 0; i + 2 <= base.length; i += 1) windows.push(base.slice(i, i + 2));
  return [...new Set([provided, base, ...windows].filter(Boolean))];
}

async function openSelectByInput(inputSelector) {
  const index = await ops.evaluate(page, sel => {
    const within = document.querySelector(sel);
    const box = within?.closest(".ant-select-selector");
    return box ? [...document.querySelectorAll(".ant-select-selector")].indexOf(box) : -1;
  }, inputSelector).then(r => r.value);
  if (index < 0) throw new Error("选择器没找到：" + inputSelector);
  ops.must(await ops.click(page, { css: ".ant-select-selector", index }, { label: "open " + inputSelector }));
  await ready(()=>!!document.querySelector('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option'),650)
}

/* ---- 组合：在虚拟列表里找选项 ----
 * ant-select 的下拉是虚拟列表，靠后的选项要滚动才会渲染，所以找不到就滚一段再看。 */
const DROPDOWN = ".ant-select-dropdown:not(.ant-select-dropdown-hidden)";
async function findOption(text, { maxScrolls = 12, deltaY = 300 } = {}) {
  for (let i = 0; i < maxScrolls; i += 1) {
    const hit = await ops.locate(page, { css: `${DROPDOWN} .ant-select-item-option`, text });
    if (hit.ok && hit.visible && !hit.covered) return hit;
    const holder = await ops.locate(page, { css: `${DROPDOWN} .rc-virtual-list-holder` });
    if (!holder.ok) return null;
    await ops.scroll(page, { at: { x: holder.x, y: holder.y }, by: 120 }, { steps: 1, deltaY });
  }
  return null;
}

/* ---- 组合：读某个表单项当前显示值 ----
 * 平台的选中值有时候挂在 .ant-select-selection-item，有时候直接渲染成文本，
 * 所以统一读整个表单项的文本，再做包含判断。 */
async function readField(label) {
  const result = await ops.read(page, { css: ".ant-form-item", text: label }, { what: "text" });
  if (!result.ok) return "";
  return String(result.value).replace(/\s+/g, " ").trim();
}
function expectField(label, value, actual) {
  if (!String(actual).includes(value)) {
    throw new Error(`${label} 回读不符：期望包含「${value}」，实际「${String(actual).slice(0, 120)}」`);
  }
  return actual;
}


async function guard() {
  const match=(await api.list()).filter(s=>s.name===spec.spaceName)
  if(match.length!==1 || match[0].id!==space.spaceId || match[0].ownership!=='agent' ||
    (match[0].profileId && match[0].profileId!==spec.profileId) || page.spaceId!==space.spaceId ||
    page.openedBy==='unknown') throw Error('spaceUnavailable')
  await verifyAccount(page,spec.accountId)
  if(existsSync(spec.stopFile)||Date.now()>=spec.deadline) throw Error('stopped')
}
async function listings() {
  await guard()
  return page.evaluate(({company,title,city})=>{
    const rows=[...document.querySelectorAll('tr,[data-job-id],.job-item')].filter(el=>el.getClientRects().length)
    return rows.flatMap(el=>{
      const t=el.innerText||''
      if(![company,title,city].every(v=>t.includes(v))) return []
      const id=el.dataset.jobId||el.querySelector('[data-job-id]')?.dataset.jobId||
        el.querySelector('a[href*="jobId="]')?.href.match(/[?&]jobId=(\d+)/)?.[1]
      if(!id) return []
      const state=/审核失败|审核不通过/.test(t)?'rejected':/审核中|待审核/.test(t)?'postReview':
        /已上架|招聘中|已发布/.test(t) && !/已下架|已关闭/.test(t)?'listed':'unknown'
      return [{id,state}]
    })
  },cfg)
}
async function verifyForm() {
  await guard()
  const value=async css=>(await ops.read(page,css,{what:'value'})).value
  if(normText(await value('#customerId'))!==normText(cfg.company) ||
    await value('#hjobTitle')!==cfg.title || await value('#detailDuty')!==cfg.desc)
    throw Error('企业、岗位或职位描述已变化')
  const matches=(raw,expected)=>String(raw).replace(/\s+/g,'').includes(String(expected).replace(/\s+/g,''))
  const salary=await readField('职位薪资')
  const exact=salary.match(/\d+(?:\.\d+)?/g)||[]
  const expected=[cfg.salaryMin,cfg.salaryMax,cfg.salaryMonths].map(v=>String(v).match(/\d+(?:\.\d+)?/)?.[0])
  if(exact.length!==3 || exact.some((v,i)=>v!==expected[i])) throw Error('薪资回读不符')
  const years=await readField('工作年限')
  if(!matches(years,cfg.yearsMin+'年') || !matches(years,cfg.yearsMax) ||
     !matches(await readField('学历要求'),cfg.edu) || !matches(await readField('工作城市'),cfg.city) ||
     !matches(await readField('职位类别'),cfg.categoryTitle||spec.category||cfg.title) ||
     !await page.evaluate(()=>document.querySelector('#agreement')?.checked===true)) throw Error('岗位表单回读不完整')
  return {id:cfg.id,title:cfg.title,company:cfg.company,salary,years}
}
async function beforeSubmit() {
  const issue=evidence && await evidence.beforeWrite(page)
  if(issue) throw Error(issue)
  await guard()
}
// 控件已经出现就立即继续，超时仍由字段回读判定，绝不重放点击。
async function ready(test,ms,arg) {
  await page.waitForFunction(test,arg,{timeout:ms}).catch(()=>{})
}
async function run() {
  const matches=(await api.list()).filter(s=>s.name===spec.spaceName)
  const entry=matches[0]
  if(!entry && spec.op==='end') return {ok:true}
  if(matches.length>1 || (entry && (entry.id!==spec.spaceId || entry.ownership!=='agent' ||
    entry.profileId && entry.profileId!==spec.profileId))) throw Error('spaceUnavailable')
  const opening=['open_form','listing'].includes(spec.op)
  if(!entry && !opening) throw Error('spaceUnavailable')
  space=entry?await api.open(entry.id):await api.open(spec.spaceName,{profileId:spec.profileId})
  result.spaceId=space.spaceId
  if(spec.op==='end'){await space.finish({keep:[]});return {ok:true}}
  page=space.page('p1')
  const prior=evidence && await evidence.beginEvidence(spec,space)
  if(prior) throw Error(prior)
  if(opening) {
  await step("open.form", async () => {
    ops.must(await ops.open(page, HOME));
    if (spec.accountId) await (await import(`${SCRIPTS}/liepin-account.js`)).verifyAccount(page,spec.accountId);
    ops.must(await ops.click(page, { css: "a", text: "职位" }, { label: "首页-职位" }));
    ops.must(await ops.waitFor(page, LIST_RE));
    result.previous=await listings()
    if(spec.op==='listing') return
    ops.must(await ops.click(page, { text: "发职位" }, { label: "职位-发职位" }));
    ops.must(await ops.waitFor(page, FORM_RE));
    ops.must(await ops.waitFor(page, { css: "#hjobTitle" }));
    const url = await page.url();
    if (!FORM_RE.test(url)) {
      // 被拦截时通常停在验证页而不是发布页
      const body = await ops.read(page, { css: "body" }, { what: "text" });
      if (/验证码|安全验证|行为异常|暂时禁止/.test(String(body.value || ""))) {
        const blocked = new Error("页面出现安全验证");
        blocked.blocked = true;
        throw blocked;
      }
      throw new Error("没进发布页：" + url);
    }
    return url;
  });


    return {...result,ok:true}
  }
  await guard()
  if(!FORM_RE.test(await page.url())) throw Error('岗位表单已变化')
  const field=spec.op==='company'?'company':spec.op==='fill'?spec.field:null
  if(field==='company') result.readback.company = await step("customer.pick", async () => {
    const options = async () => ops.evaluate(page, () => [...document.querySelectorAll(
      ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option")]
      .map(el => { const r = el.getBoundingClientRect();
        return { text: el.innerText.replace(/\s+/g, " ").trim(), x: r.x + r.width / 2, y: r.y + r.height / 2 }; })
      .filter(o => o.x > 0 && o.y > 0)).then(r => r.value || []);

    ops.must(await ops.type(page, "#customerId", cfg.companyKeyword || cfg.company));
    await ready(()=>!!document.querySelector('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option,.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-empty'),1200)

    let list = await options();
    // 关键词搜不到就再放宽一次：用企业名前几个字
    if (!list.length) {
      ops.must(await ops.type(page, "#customerId", cfg.company.slice(0, 2)));
      await ready(()=>!!document.querySelector('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option,.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-empty'),1200)
      list = await options();
    }

    const scored = list
      .map(item => ({ ...item, score: similarity(item.text, cfg.company) }))
      .sort((a, b) => b.score - a.score);
    const best = scored[0];

    if (best && best.score === 1 && scored.filter(row=>row.score===1).length===1) {
      if(spec.op==='company') throw Error('已有授权企业，禁止重复新增');
      ops.must(await ops.click(page, { x: best.x, y: best.y }, { label: "选平台企业" }));
      result.companyMode = best.score === 1 ? "exact" : "fuzzy";
      result.companyPicked = best.text;
      result.companyScore = Number(best.score.toFixed(2));
    } else {
      if (dryRun || spec.op!=='company' || spec.allowNewCompany !== true || best?.score>=0.6) throw Error("没有匹配企业，当前未授权新建企业");
      // 平台确实没有这家企业：新建，对外展示名称保持平台默认
      await ops.press(page, "Escape");
      await ops.pause(400);
      ops.must(await ops.click(page, { text: "+新增代招企业" }, { label: "打开新增企业" }));
      await ready(()=>!!document.querySelector('.ant-modal input'),900)
      ops.must(await ops.type(page, { css: ".ant-modal input", index: 0 }, cfg.company, { label: "企业名称" }));
      await beforeSubmit()
      submitAttempted=true
      ops.must(await ops.click(page, { css: ".ant-modal button", text: "确认" }, { label: "确认新增" }));
      await ready(()=>!document.querySelector('.ant-modal input')?.getClientRects().length,1500)
      result.companyMode = "created";
      result.companyPicked = cfg.company;
    }

    const shown = await ops.read(page, "#customerId", { what: "value" });
    const value = String(shown.value || "");
    // 回读同样按归一化比对，不再要求字符全等
    if (!value || normText(value)!==normText(cfg.company)) {
      throw new Error("代招企业回读不符：" + JSON.stringify(value));
    }
    return value;
  });

  /* 3) 职位名称 */
  if(field==='title') result.readback.title = await step("title.fill", async () => {
    ops.must(await ops.type(page, "#hjobTitle", cfg.title));
    ops.must(await ops.press(page, "Tab"));
    return (await ops.read(page, "#hjobTitle", { what: "value" })).value;
  });

  /* 4) 职位类别 */
  if(field==='category') result.readback.category = await step("category.pick", async () => {
    const listOptions = () => ops.evaluate(page, () => [...document.querySelectorAll(".jobs-wrap li")]
      .map(el => { const title = el.querySelector(".list-title")?.innerText.replace(/\s+/g, " ").trim() || "";
        const r = el.getBoundingClientRect();
        return title ? { text: title, x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; })
      .filter(o => o && o.x > 0 && o.y > 0)).then(r => r.value || []);

    async function search(keyword) {
      ops.must(await ops.type(page, { css: "input.search-component-input" }, keyword));
      await ready(()=>!!document.querySelector('.jobs-wrap li'),1200)
      return listOptions();
    }

    const keywords = categoryKeywords(cfg.title, cfg.categorySearch);
    const tried = [];
    for (const keyword of keywords) {
      const list = await search(keyword);
      if (!list.length) { tried.push(`${keyword}: 无结果`); continue; }

      const want = cfg.categoryTitle || spec.category || cfg.title
      const chosen=list.find(o=>normText(o.text)===normText(want))
      if(!chosen) {
        tried.push(...list.map(o=>o.text))
        continue
      }
      ops.must(await ops.click(page, { x: chosen.x, y: chosen.y }, { label: "选类目" }));
      await ops.press(page, "Escape");
      await ops.pause(400);
      // 平台会弹「根据名称推荐你选择以下职类」，它会挡住下面的控件，先点空白处收掉
      await ops.click(page, { x: 700, y: 200 }, { label: "收推荐浮层" }).catch(() => {});
      const picked = await readField("职位类别");
      if (normText(picked).includes(normText(chosen.text))) {
        result.categoryPicked = chosen.text;
        result.categoryKeyword = keyword;
        result.categoryTried = tried;
        return picked;
      }
      tried.push(`${keyword}: 选中后回读不符`);
    }
    result.categoryTried = tried;
    throw new Error("类目一个都没选上：" + tried.join(" | "));
  });

  /* 5) 工作城市 */
  if(field==='city') result.readback.city = await step("city.pick", async () => {
    // 城市是 ant-select，点开后是省份菜单，再选「全<市>」
    await ops.press(page, "Escape");
    await ops.pause(300);
    ops.must(await ops.click(page, { css: ".antd-lp-city .ant-select-selector" }, { label: "打开城市" }));
    await ready(()=>!!document.querySelector('[role=menuitem]'),1100)
    ops.must(await ops.click(page, { css: "[role=menuitem]", text: cfg.province }, { label: "选省份" }));
    await ready(city=>[...document.querySelectorAll('[role=menuitem]')].some(n=>n.innerText.includes(city)),1100,cfg.city)
    const all = await ops.locate(page, { text: cfg.cityLabel });
    if (!all.ok) {
      ops.must(await ops.click(page, { text: cfg.city }, { label: "展开城市" }));
      await ready(city=>document.body.innerText.includes(city),900,cfg.cityLabel)
    }
    ops.must(await ops.click(page, { text: cfg.cityLabel }, { label: "选全市" }));
    return expectField("工作城市", cfg.city, await readField("工作城市"));
  });

  /* 6) 薪资：下限 → 上限 → 月数（三个 ant-select，逐个点开、选值、回读） */
  if(field==='salary') result.readback.salary = await step("salary.pick", async () => {
    const targets = [
      { value: cfg.salaryMin, label: "下限" },
      { value: cfg.salaryMax, label: "上限" },
      { value: cfg.salaryMonths, label: "月数" },
    ];
    const picked = [];
    for (let i = 0; i < targets.length; i += 1) {
      const index = await ops.evaluate(page, ([label, nth]) => {
        const item = [...document.querySelectorAll(".ant-form-item")].find(x => x.innerText.includes(label));
        const box = item?.querySelectorAll(".ant-select-selector")?.[nth];
        return box ? [...document.querySelectorAll(".ant-select-selector")].indexOf(box) : -1;
      }, ["职位薪资", i]).then(r => r.value);
      if (index < 0) throw new Error("薪资第 " + i + " 个选择器没找到");
      ops.must(await ops.click(page, { css: ".ant-select-selector", index }, { label: "打开薪资" + targets[i].label }));
      await ready(()=>!!document.querySelector('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option'),800)

      const raw=String(targets[i].value).trim()
      const wanted=/^\d+(?:\.\d+)?$/.test(raw)?raw+(i===2?'个月':'k'):raw
      const option = await findOption(wanted, { maxScrolls: 20, deltaY: 500 });
      if (!option) throw new Error(`薪资选项缺失：${targets[i].value}`);
      ops.must(await ops.click(page, { x: option.x, y: option.y }, { label: "选薪资" + wanted }));
      picked.push(wanted);
    }
    result.salaryPicked = picked;
    return readField("职位薪资");
  });

  /* 7) 工作年限 */
  if(field==='years') result.readback.years = await step("years.pick", async () => {
    await ops.press(page, "Escape");
    await ops.pause(300);
    await pickOption("#workYear", cfg.yearsMode === "range" ? "10年以上" : "自定义", "年限模式");
    if (cfg.yearsMode !== "range") {
      await pickOption("#minSelect", cfg.yearsMin + "年", "年限下限");
      await pickOption("#maxSelect", cfg.yearsMax, "年限上限");
    }
    return expectField("工作年限", cfg.yearsMin + "年", await readField("工作年限"));
  });

  /* 8) 学历 */
  if(field==='edu') result.readback.edu = await step("edu.pick", async () => {
    await ops.press(page, "Escape");
    await ops.pause(300);
    await pickOption("#eduLevelCode", cfg.edu, "学历");
    return expectField("学历要求", cfg.edu, await readField("学历要求"));
  });

  /* 9) 职位描述 */
  if(field==='desc') result.readback.desc = await step("desc.fill", async () => {
    ops.must(await ops.type(page, "#detailDuty", cfg.desc, { mode: "insert" }));
    const read = await ops.read(page, "#detailDuty", { what: "value" });
    if (String(read.value || "") !== cfg.desc) {
      throw new Error(`描述回读长度不符：${String(read.value || "").length} != ${cfg.desc.length}`);
    }
    return read.value.length;
  });

  /* 10) 协议 */
  if(field==='agreement') result.readback.agreement = await step("agreement.check", async () => {
    if(await page.evaluate(()=>document.querySelector('#agreement')?.checked===true)) return true
    await ops.pause([600,1200])
    ops.must(await ops.scroll(page, { to: "bottom" }, { externalWait:true }));
    // 勾选框本身很小，且外层 label 里的协议链接会偷点击，所以点 .ant-checkbox 中心
    {
      const spot = await ops.evaluate(page, () => {
        const input = document.querySelector("#agreement");
        const box = input?.closest(".ant-checkbox") ?? input;
        if (!box) return null;
        box.scrollIntoView({ block: "center" });
        const r = box.getBoundingClientRect();
        return r.width ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null;
      }).then(r => r.value);
      if (!spot) throw new Error("找不到协议勾选框");
      ops.must(await ops.click(page, spot, { label: "协议复选框" }));
      await ready(()=>document.querySelector('#agreement')?.checked===true,500)
      if ((await ops.read(page, "#agreement", { what: "checked" })).value === true) return true;
      const on = await ops.evaluate(page, () => document.querySelector("#agreement")?.checked === true);
      if (on.value === true) return true;
    }
    throw new Error("协议未勾上");
  });


  if(field) {
    if(!Object.hasOwn(result.readback,field)) throw Error('无效字段')
    return {...result,ok:true}
  }
  result.readback=await verifyForm()
  if(spec.op==='verify_form') return {...result,ok:true}
  if(spec.op!=='publish'||dryRun) throw Error('notAuthorized')
  await beforeSubmit()
  submitAttempted=true
  ops.must(await ops.click(page,{css:'button',text:'发布职位'},{label:'发布'}))
  await ready(()=>/审核失败|审核不通过|已提交|提交成功|待审核|审核中/.test(document.body.innerText),3000)
  const body=String((await ops.read(page,{css:'body'},{what:'text'})).value||'')
  if(/审核失败|审核不通过/.test(body)) return {...result,ok:true,code:'REJECTED'}
  if(!/已提交|提交成功|待审核|审核中/.test(body)) throw Error('submitUnconfirmed')
  return {...result,ok:true,code:/审核中|待审核/.test(body)?'REVIEWING':'SUBMITTED'}
}
let output
try { output=await run() }
catch(e) { output={...result,ok:false,code:e.blocked?'captcha':e.message,beforeSubmit:!submitAttempted} }
if(evidence) await evidence.finishEvidence(output)
console.log(JSON.stringify(output))
