import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { promisify } from 'node:util';
import { secondSentence } from '../packages/core/recruitment.ts'
import { renderScreeningScript } from '../packages/runtime/ego.ts';

// 只在临时目录运行打包前的真实入口。假页面没有网络、浏览器或真实候选人。
async function fixture(t: TestContext, names = ['A','B','C'], jobs = { A:'甲', B:'乙', C:'丙' } as Record<string,string>) {
  const dir = await mkdtemp(join(tmpdir(), 'beacon-screen-flow-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const scans = join(dir, 'data', 'screening');
  await mkdir(scans, { recursive: true });
  await mkdir(join(dir, 'content'));
  await writeFile(join(dir, 'content/screening.job-companies.json'), JSON.stringify({ jobs }));
  await writeFile(join(dir, 'human.js'), 'export const humanClick = async (page, point, options) => { if (!options?.beforePress || await options.beforePress(point)) await page.mouse.click(point.x,point.y) }, humanClickLocator = (page,loc) => page.click(loc.value);');
  await writeFile(join(dir, 'locate.js'), 'export const resolve = null;');
  await writeFile(join(dir, 'liepin-account.js'), 'export const verifyAccount = async (_,account) => {if(account!=="lpname:测试")throw Error()}, inspectHeader = async () => ({identity:"lpname:测试"});');
  const source = await readFile(new URL('../components/ego/screen-flow.js', import.meta.url), 'utf8');
  const run = async (op: object, variant = '') => {
    const entry = join(dir, 'run.mjs');
    await writeFile(entry, `const names=${JSON.stringify(names)}, variant=${JSON.stringify(variant)};\n` + browser + '\n' +
      renderScreeningScript(source, dir, { ...op, pauseMs: [0, 0] }, dir, dir));
    const { stdout } = await promisify(execFile)(process.execPath, [entry], { cwd: dir });
    return JSON.parse(stdout.trim().split('\n').at(-1)!);
  };
  return { scans, run };
}

test('按当日扫描记录轮换在招岗位，重复指定首岗不会重复筛选，遍历后停止', async t => {
  const { scans, run } = await fixture(t);
  const scannedAt = new Date().toISOString();
  const stamp = scannedAt.replace(/\D/g,'').slice(0,12);
  await writeFile(join(scans, 'scan-' + stamp + '.json'), JSON.stringify({ job:'A', scannedAt, count:20 }));
  assert.equal((await run({ op:'scan', job:'A', limit:1 })).code, 'jobAlreadyScanned');
  const b = await run({ op:'scan', limit:1 });
  assert.equal(b.job, 'B');
  assert.deepEqual(b.remaining_jobs, ['C']);
  const c = await run({ op:'scan', limit:1 });
  assert.equal(c.job, 'C');
  assert.deepEqual(c.remaining_jobs, []);
  assert.equal((await run({ op:'scan', limit:1 })).code, 'jobsExhausted');
});

test('最后一项在菜单内部被裁剪时先滚动再定位，仍被遮挡则不点击', async t => {
  const { run } = await fixture(t);
  const covered = await run({ op:'scan', job:'C', limit:1 }, 'covered');
  assert.equal(covered.code, 'switchFailed');
  const last = await run({ op:'scan', job:'C', limit:1 }, 'clipped');
  assert.equal(last.job, 'C');
  assert.equal(last.filter, 'C');
});

test('补筛只返回当天未见且从未开聊的新卡，同一岗位本轮最多一次', async t => {
  const { scans, run } = await fixture(t);
  const scannedAt = new Date().toISOString();
  const stamp = scannedAt.replace(/\D/g,'').slice(0,12);
  await writeFile(join(scans, 'scan-' + stamp + '.json'), JSON.stringify({ job:'B', scannedAt, cards:[{resId:'card1'}] }));
  const dir = join(scans,'../../ledger');
  await mkdir(dir);
  await writeFile(join(dir,'liepin_screening.json'),JSON.stringify({greeted:{card2:{}}}));
  const args = { op:'scan', job:'B', limit:1, onlyNew:true };
  const first = await run(args, 'extra');
  assert.equal(first.job,'B');
  assert.equal(first.count,1);
  assert.equal(first.cards[0].resId,'card3');
  assert.equal((await run(args, 'extra')).code, 'jobAlreadyScanned');
  const second = await run({ ...args, job: undefined }, 'extra');
  assert.equal(second.job,'A');
  assert.equal(second.count,0);
  assert.deepEqual(second.remaining_jobs,['C']);
});

for (const count of [21, 11]) test('猎聘每屏 6 项，完整读取 ' + count + ' 岗并回滚选择首、中、末岗', async t => {
  const names = Array.from({ length: count }, (_, i) => '研发 ' + (i + 1) + '·重庆');
  const keys = names.map(name => name.replace(/\s/g, ''));
  const { run, scans } = await fixture(t, names, Object.fromEntries(keys.map(name => [name, '企业'])));
  const preview = await run({ op:'preview', spaceName:'preview-space', profileId:'account-profile' }, 'scrolled');
  assert.equal(preview.discoveredJobs, count);
  assert.equal(preview.mappedJobs, count);
  const args = { op:'scan', limit:1, dryRun:true, guarded:true, profileId:'account-profile', spaceName:'claim-space' };
  for (const pos of [0, 6, count - 1]) {
    const result = await run({ ...args, job:names[pos] }, 'scrolled');
    assert.equal(result.job, keys[pos]);
    assert.equal(result.file, undefined);
    assert.deepEqual(result.remaining_jobs, keys.filter(k => k !== keys[pos]));
  }
  assert.deepEqual(await readdir(scans), []);
  const formal = await run({ ...args, dryRun:false, job:names[0] });
  assert.equal(formal.job, keys[0]);
  assert.equal(formal.file,undefined);
  assert.ok((await readdir(scans)).length>0);
  const next = await run({ ...args, previewJobs:[keys[1]] });
  assert.equal(next.job, keys[2]);
  assert.equal(next.remaining_jobs.length, count - 3);
});

test('虚拟菜单区分页面岗位与映射岗位，缺岗、错城市、滚动卡住或跳页时不换岗', async t => {
  const names = Array.from({ length: 21 }, (_, i) => '岗' + i + '·重庆');
  const { run, scans } = await fixture(t, names, { [names[17]]:'甲', [names[20]]:'乙', '岗17·上海':'丙' });
  const args = { op:'scan', limit:1, dryRun:true, guarded:true, profileId:'account-profile', spaceName:'claim-space' };
  const scan = await run(args);
  assert.equal(scan.job, names[17]);
  assert.equal(scan.discoveredJobs, 21);
  assert.equal(scan.mappedJobs, 2);
  assert.deepEqual(scan.remaining_jobs, [names[20]]);
  assert.equal((await run({ ...args, job:'岗17·上海' })).code, 'unknownJob');
  assert.equal((await run({ ...args, job:names[0] })).code, 'unknownJob');
  for (const variant of ['stuck', 'jump', 'short']) assert.equal((await run(args, variant)).code, 'jobListIncomplete');
  assert.deepEqual(await readdir(scans), []);
});

test('本机核验读取岗位而不选岗，不写扫描文件，换号时停止', async t => {
  const { run, scans } = await fixture(t)
  const args = { op:'profile', spaceName:'new-space', profileId:'account-profile', guarded:true, dryRun:true }
  assert.deepEqual(await run(args), { op:'profile', identity:'lpname:测试', titles:['A','B','C'] })
  assert.equal((await run({ ...args, expected:'lpname:他人' })).error, 'changed')
  assert.equal((await run({ ...args, spaceName:'claim-space' })).code, 'spaceUnavailable')
  assert.deepEqual(await readdir(scans), [])
})

const greet = { op:'greetById', guarded:true, spaceName:'claim-space', profileId:'account-profile', accountId:'lpname:测试', deadline:Date.now()+120000, stopFile:'STOP', resId:'card1', name:'测试候选', job:'B', detailLabel:'p2' };
const claimed = greet
const follow = { ...greet, op:'followUp', text:secondSentence({companies:{B:'乙'},allowFollowUp:true},'B') }

test('拒绝其他 Profile，第二句独立核验且未确认时禁止重发', async t => {
  const { scans, run } = await fixture(t);
  const file = join(scans, '../../ledger/liepin_screening.json');
  assert.equal((await run(claimed, 'otherProfile')).code, 'spaceUnavailable');
  await assert.rejects(readFile(file), { code: 'ENOENT' });
  assert.equal((await run(claimed)).greeted, true)
  const uncertain = await run(follow, 'follow-unconfirmed')
  assert.equal(uncertain.code, 'unconfirmed')
  const ledger = JSON.parse(await readFile(file, 'utf8'))
  assert.equal(ledger.greeted.card1.followUp.sent, false)
  assert.equal((await run(follow, 'follow')).ok, false)
});

test('v3 第五次确认后将冷却记录入台账，新领取也必须等待', async t => {
  const { scans, run } = await fixture(t);
  const directory = join(scans, '../../ledger');
  await mkdir(directory);
  const date = new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const previous = Object.fromEntries(['a', 'b', 'c', 'd'].map(id => [id, { date }]));
  await writeFile(join(directory, 'liepin_screening.json'), JSON.stringify({ greeted: previous }));
  assert.equal((await run(claimed)).greeted, true);
  assert.equal((await run(claimed)).code, 'alreadyGreeted');
  const next = await run({ ...claimed, resId: 'card2' });
  assert.equal(next.code, 'cooldown');
  assert.ok(next.waitMs > 170_000 && next.waitMs <= 360_000);
});

test('首句点按后页面没有确认时保留待核对标记，第二次领取不能继续发送', async t => {
  const { scans, run } = await fixture(t);
  assert.equal((await run(claimed, 'firstUnconfirmed')).code, 'unknownSubmission');
  const ledger = JSON.parse(await readFile(join(scans, '../../ledger/liepin_screening.json'), 'utf8'));
  assert.deepEqual(ledger.greeted, {});
  assert.equal(ledger.pending.stage, 'greet');
  assert.equal((await run(claimed)).code, 'unknownSubmission');
});

test('只读验收只回传岗位、卡片数和额度，流程不写入扫描或开聊台账', async t => {
  const { scans, run } = await fixture(t);
  assert.deepEqual(await run({ op: 'preview', spaceName: 'preview-space', profileId: 'account-profile' }),
    { op: 'preview', ok: true, quota: 41, discoveredJobs: 3, mappedJobs: 3, cardsObserved: 1 });
  await assert.rejects(readFile(join(scans, 'space.json')), { code: 'ENOENT' });
  await assert.rejects(readFile(join(scans, '../../ledger/liepin_screening.json')), { code: 'ENOENT' });
});

test('同一详情中确认开聊后补发一次，凭我方新消息回读确认，台账阻止二次开聊', async t => {
  const { run } = await fixture(t);
  const first = await run(greet);
  assert.equal(first.greeted, true);
  assert.equal(first.followUp, undefined)
  assert.equal((await run(follow,'follow')).sent, true)
  assert.equal((await run(follow,'follow')).ok, false)
  assert.equal((await run(greet)).code, 'alreadyGreeted');
});

test('窗口对象不匹配或没有发送回执时，保留开聊计数，禁止补发', async t => {
  const { run } = await fixture(t);
  assert.equal((await run(greet)).greeted,true)
  assert.equal((await run(follow,'follow-wrong')).code,'wrongConversation')
  assert.equal((await run(follow,'follow-unconfirmed')).sent,false)
  assert.equal((await run(greet)).code,'alreadyGreeted')
});

test('从卡片打开的详情也只在该页沟通，不重载列表，不在不同姓名的详情里发送', async t => {
  const { run } = await fixture(t);
  const card = { ...greet, op:'greetById', detailLabel:undefined };
  assert.equal((await run(card, 'different')).code, 'wrongCandidate');
  const success = await run(card);
  assert.equal(success.greeted,true)
  assert.equal(success.followUp,undefined)
  assert.equal((await run(card)).code, 'alreadyGreeted');
});

test('台账损坏时禁止开聊，保留原始文件', async t => {
  const { scans, run } = await fixture(t);
  const path = join(scans, '../../ledger');
  await mkdir(path);
  await writeFile(join(path, 'liepin_screening.json'), '{');
  assert.equal((await run(greet)).code, 'ledgerUnavailable');
  assert.equal(await readFile(join(path, 'liepin_screening.json'), 'utf8'), '{');
});

const browser = `
let job = 'B', opened = false, greeted = variant.startsWith('follow'), chat = false, sends = 0;
const rect = x => ({x:x-5, y:0, width:10, height:20});
const elem = (innerText, x) => ({contains:el=>el?.innerText===innerText,innerText, textContent:innerText, getBoundingClientRect:()=>rect(x),offsetWidth:10,offsetHeight:20});
const input = {...elem('',30),value:''};
const reply = elem('',40);
const send = elem('发送',50);
const name = variant==='follow-wrong' ? '其他人' : '测试候选';
const box = {
  ...elem(name,25),
  querySelector(sel) {
    if (sel.includes('textarea')) return input;
    if (sel.includes('header') && !sel.includes('close')) return elem(name,20);
    if (sel.includes('send-btn')) return send;
    return null;
  },
  querySelectorAll(sel) {
    if (sel.includes('button')) return [send];
    if (sel.includes('message-item') && reply.innerText) return [reply];
    return [];
  }
};
const tile = {...elem('',60),scrollIntoView(){},dataset:{tlgExt:encodeURIComponent(JSON.stringify({res_id_encode:'card1'}))},querySelector:()=>null,querySelectorAll:()=>[]};
const visible = variant==='clipped'?2:Math.min(6,names.length);
const getComputedStyle = () => ({overflowY:'auto'});
const menu = {
  clientHeight:visible*20, scrollHeight:(variant==='short'?visible:names.length)*20, scrollTop:variant==='scrolled'?100:0,
  getBoundingClientRect(){return {left:100,right:200,top:0,bottom:visible*20};},
  contains(el){return !!el && el.parentElement===this;},
  querySelectorAll(){return options;}
};
let options;
function renderMenu(){
  const start = menu.scrollTop/20;
  options = names.slice(start,start+visible).map((j,i)=>({
    ...elem(j,150),parentElement:menu,getAttribute:()=>String(names.length),
    getBoundingClientRect(){return {left:100,right:200,top:i*20,bottom:i*20+20};},
    contains(el){return el===this;}
  }));
}
renderMenu();
const document = {
  title:'', body:{innerText:''},
  elementFromPoint(x,y){if(!opened && x===10)return document.querySelector('button.chat-btn');return variant==='covered'?null:options[Math.floor(y/20)];},
  querySelector(sel) {
    if (sel === '.job-filter-wrapper') return elem(job,0);
    if (sel === '.job-filter-list' && opened) return menu;
    if (sel.includes('tlog-common-resume-card')) return tile;
    if (sel === 'button.chat-btn') return elem(greeted?'继续沟通':'立即沟通',greeted?20:10);
    if (sel === 'h4.name') return elem(variant==='different'?'其他人':'测试候选',10);
    if (chat && (sel.includes('chat-modal') || sel.includes('chat-container'))) return box;
    return chat ? box.querySelector(sel) : null;
  },
  querySelectorAll(sel) {
    if (sel.includes('job-filter-list-item') && opened) return options;
    if (sel === '.data-rights-item') return [elem('41 主动沟通',0)];
    if (sel.includes('tlog-common-resume-card')) return variant==='extra'
      ? ['card1','card2','card3'].map(id=>({...tile,dataset:{tlgExt:encodeURIComponent(JSON.stringify({res_id_encode:id}))}})) : [tile];
    if (sel.includes('chat-container') && chat) return [box];
    return chat ? box.querySelectorAll(sel) : [];
  }
};
const location = {href:'https://h.liepin.com/'}, window = {innerWidth:1280, innerHeight:800, scrollTo(){}};
const click = x => {

  if(x===10 && variant!=='firstUnconfirmed') greeted=true;
  if(x===20) chat=true;
  if(x===50) {
    if(++sends>1 || variant==='wrong' || !input.value.includes('乙')) throw Error('unexpected send');
    if(variant!=='follow-unconfirmed')reply.innerText=input.value;
    input.value='';
  }
};
const shared = {evaluate:async(fn,arg)=>fn(arg), waitForTimeout:async()=>{}, screenshot:async()=>null, close:async()=>{},
  mouse:{click:async (x,y)=>{
    if (opened) {job=document.elementFromPoint(x,y).innerText; opened=false;}
    else click(x);
  },move:async()=>{},wheel:async(_,dy)=>{
    if (!opened || variant==='stuck') return;
    const delta = variant==='jump'?200:Math.round(dy/20)*20;
    menu.scrollTop=Math.max(0,Math.min(menu.scrollHeight-menu.clientHeight,menu.scrollTop+delta));
    renderMenu();
  }}, keyboard:{press:async()=>{opened=false}}, fill:async(_,txt)=>{input.value=txt}};
const list = {...shared,label:'p1',url:async()=>location.href,goto:async()=>{},waitForSelector:async()=>{}, click:async()=>{opened=!opened}, waitForEvent:async()=>detail};
const detail = {...shared,spaceId:1,openedBy:'agent',label:'p2',url:async()=>location.href+'showresumedetail/',waitForLoadState:async()=>{}};
let spaceName = 'claim-space';
const listTaskSpaces = async()=>[{id:1,name:spaceName,ownership:'agent',
  profileId:variant==='otherProfile'?'wrong-profile':'account-profile'}];
const taskSpace = async(name,options)=>{
  if(name==='preview-space' && options?.profileId!=='account-profile') throw Error('wrong preview profile');
  if(name==='new-space') spaceName=name;
  return {spaceId:1,page:label=>label==='p2'?detail:list,pages:async()=>[list,detail],finish:async()=>{}};
};
`;
