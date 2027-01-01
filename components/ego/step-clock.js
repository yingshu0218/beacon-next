// 每次 EGO 调用独享进程。仅写方法名、规范动作与时间，不读取参数、正文或页面内容。
import { trackPage, closingPage, transientPageRead } from './platform-evidence.js'
import { appendFileSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { AsyncLocalStorage } from 'node:async_hooks'
const reasonScope=new AsyncLocalStorage()
export function feedback(fn,reason='resultPoll') {
  return file ? reasonScope.run(reason,fn) : fn()
}
let file, phase = '', serial = 0
// 仅同一 EGO 调用内、同一动作尚未实际执行时共享等待。页面读取和截图不算新动作。
let actionSerial=0
export function oncePerAction(wait) {
  let last
  return key=>{
    if(last?.key===key && last.serial===actionSerial)return last.pending
    const current={key,serial:actionSerial}
    last=current
    current.pending=Promise.resolve().then(()=>wait(key)).catch(e=>{
      if(last===current)last=undefined
      throw e
    })
    return current.pending
  }
}
export function setPhase(key) { phase=key }
export function interval(ms,key) {
  return measure('wait',()=>new Promise(resolve=>setTimeout(resolve,ms)),Math.round(ms),key)
}
function emit(row) {
  try { appendFileSync(file, JSON.stringify(row)+'\n', {mode:0o600}) } catch { /* 计时故障不能改变提交结果 */ }
}
// 原因从固定枚举选择，绝不写入选择器、网址、消息、模型内容。
export function sleep(ms, reason='resultPoll') {
  return measure('sleep',()=>new Promise(resolve=>setTimeout(resolve,ms)),Math.round(ms),undefined,reason)
}
export function motionDelay(ms) { return sleep(ms,'motion') }
function classify(method) {
  if(method==='wait') return 'actionInterval'
  if(/\.(goto|reload|waitForURL|waitForEvent|waitForSelector|waitForLoadState|newPage)$/.test(method)) return 'pageLoad'
  if (method==='page.evaluate' && reasonScope.getStore()) return reasonScope.getStore()
  if(method==='page.waitForFunction') return 'resultPoll'
  return 'operation'
}
export async function measure(method, fn, planned, key, reason=classify(method)) {
  if (!file) return fn()
  if (key) phase = key
  const seq = ++serial
  emit({seq,method,phase,reason,planned,start:Date.now()})
  try {
    const result = await fn()
    emit({seq,end:Date.now(),status:'ok'})
    return result
  } catch (error) {
    emit({seq,end:Date.now(),status:'error'})
    throw error
  }
}

// 重连仅限已绑定且重新核实的原 id。不重试创建、业务操作或关闭动作。
export async function mutualSpace(api,cfg,state={},delay=sleep) {
  const {spaceName:name,profileId,accountId,unfollowBindingFile,attemptId}=cfg
  const strict=unfollowBindingFile || cfg.dyBindingFile
  const path=strict || cfg.mutualBindingFile
  const checking=cfg.dyBindingFile && cfg.inbox && ['inspect_inbox','inspect_replies'].includes(cfg.op) || cfg.op==='check'||(cfg.op==='mutual_user' && cfg.step==='check')
  const conflict=()=>{throw Error('spaceUnavailable')}
  const unverified=()=>{throw Error('spaceUnverified')}
  if(!name || !profileId || !accountId || (state.spaceId && state.profileId!==profileId)) conflict()
  let saved
  if(path)try {saved=JSON.parse(readFileSync(path,'utf8'))}
  catch(e){if(e.code!=='ENOENT')unverified()}
  if(cfg.dyBindingFile && saved!==undefined && (typeof saved?.id!=='string' || !saved.id.trim() ||
    Object.keys(saved).sort().join(',')!=='accountId,attemptId,id,name,ownership,profileId'))unverified()
  if(strict && (!attemptId || name!=='Beacon '+attemptId ||
    saved && (saved.attemptId!==attemptId || saved.ownership!=='agent') || cfg.spaceId && !saved))unverified()
  const id=cfg.spaceId || state.spaceId || saved?.id
  if((state.spaceId && state.spaceId!==id) || (saved!==undefined && (!saved?.id || saved.id!==id ||
    saved.name!==name || saved.profileId!==profileId || saved.accountId!==accountId)))conflict()
  if(!id && (!checking || path && existsSync(path+'.creating')))unverified()
  if(!cfg.spaceId && !state.spaceId && id && !checking)unverified()
  const checkLive=()=>{
    if(cfg.op!=='end' && (Date.now()>=cfg.deadline || cfg.stopFile && existsSync(cfg.stopFile)))throw Error('stopped')
  }
  // 同一轮最多有一个通信失败。只有三轮均为通信故障时才移交上层只读复核。
  const transport=error=>{
    if(/ownership|takeover|accountMismatch|user.?control|spaceUnavailable/i.test(error?.message))conflict()
    if(error?.message==='stopped')throw error
    return transientPageRead(error) || [error?.code,error?.cause?.code].includes('ECONNREFUSED') ||
      /^connect ECONNREFUSED(?:\s|$)/.test(error?.message)
  }
  let communicationFailures=0
  for(let i=0;i<3;i++){
    checkLive()
    let list
    try {list=await api.list()} catch(error){
      if(transport(error))communicationFailures++
    }
    checkLive()
    // EGO 的默认用户空间可为 {id:0,name:''}。仅接受明确由用户创建、归用户所有的
    // 无名目录项，仍参与下方原 ID 冲突检查，绝不作为可接管的空间。
    if(Array.isArray(list) && list.every(x=>x && (x.id && x.name ||
      x.createdBy==='user' && x.ownership==='user' && x.name==='' && Number.isSafeInteger(x.id) && x.id>=0))){
      const entries=list.filter(x=>x.id===id || x.name===name)
      if(!id){
        if(entries.length)unverified()
        if(path)try{writeFileSync(path+'.creating','1',{flag:'wx',mode:0o600,flush:true})}catch{unverified()}
        // 创建请求已经发出，丢回包不能按普通连接中断再次创建。
        let created
        try{created=await api.open(name,{profileId})}catch(error){
          if(transport(error))unverified()
          throw error
        }
        if(!created?.spaceId)unverified()
        if(strict && (created.ownership && created.ownership!=='agent' ||
          created.profileId && created.profileId!==profileId || created.name && created.name!==name))conflict()
        if(path)try{
          writeFileSync(path,JSON.stringify({id:created.spaceId,name,profileId,accountId,
            ...(strict && {attemptId,ownership:'agent'})}),{flag:'wx',mode:0o600,flush:true})
        }catch{unverified()}
        return created
      }
      if(entries.length){
        const [entry]=entries
        if(entries.length!==1 || entry.id!==id || entry.name!==name || entry.ownership!=='agent' ||
          ((strict || entry.profileId) && entry.profileId!==profileId))conflict()
        if(entry.profileId===profileId || (!i && (cfg.spaceId || state.spaceId))){
          try {
            const task=await api.open(id)
            if(task.spaceId!==id || cfg.dyBindingFile && (task.profileId && task.profileId!==profileId ||
              task.name && task.name!==name || task.ownership && task.ownership!=='agent'))conflict()
            if(cfg.dyBindingFile) cfg.reconnected=true
            return task
          }catch(error){
            if(!transport(error) || entry.profileId!==profileId)unverified()
            communicationFailures++
          }
        }
      }
    }
    if(i<2)await delay(300*(i+1))
  }
  checkLive()
  const beforeCreation=!id && checking && path && !existsSync(path) && !existsSync(path+'.creating')
  if((id || beforeCreation) && communicationFailures===3)throw Error('technicalTimeout')
  unverified()
}

// 只读回查已有目标标签，不刷新、不关闭，也不在恢复后继续先前的写操作。
export async function targetPageIssue(space,page,url,origin) {
  const blank=value=>value==='about:blank'||value==='chrome-error://chromewebdata/'
  if(!blank(url) || !page.label || page.label==='p1')return
  let owner
  for(let i=0;i<2;i++){
    await sleep(250,'pageLoad')
    const pages=await space.pages()
    const primary=pages.find(p=>p.label==='p1'),target=pages.find(p=>p.label===page.label)
    if(!primary || primary.spaceId!==space.spaceId || !primary.openedBy || primary.openedBy==='unknown' ||
      owner && primary.openedBy!==owner ||
      target && (target.spaceId!==space.spaceId || target.openedBy==='unknown' || target.openedBy!==page.openedBy))return 'spaceUnavailable'
    owner=primary.openedBy
    const main=await primary.url()
    if(!blank(main) && new URL(main).origin!==origin)return 'wrongSite'
    const current=target && await target.url()
    if(target && !blank(current) && new URL(current).origin!==origin)return 'wrongSite'
    if(blank(main)){
      if(i===1)return 'primaryNavigationPending'
      continue
    }
    if(!target)return 'targetPageMissing'
    if(!blank(current))return 'targetPageMissing'
  }
  return 'targetPageMissing'
}

export function clockApi(cfg,list,open) {
  file=cfg.trace
  serial=0
  phase=cfg.op==='mutual_user'?cfg.step:cfg.op
  return {
    list:()=>measure('space.list',()=>list()),
    open:async(...args)=>clockSpace(await measure('space.open',()=>open(...args)),file,phase,true),
  }
}

// EGO 的方法依赖原始 this。保持同步 page() 和输入设备属性的访问方式。
export function clockSpace(space, path, op='operation', started=false) {
  if(!started) { file=path; serial=0; phase=op }
  const cache = new WeakMap()
  function wrap(value, type) {
    if (!value || typeof value !== 'object') return value
    if (cache.has(value)) return cache.get(value)
    const proxy = new Proxy({}, {get(_, key) {
      const prop = Reflect.get(value,key,value)
      if (key==='keyboard' || key==='mouse') return wrap(prop,key)
      if (typeof prop!=='function' || typeof key!=='string') return prop
      if (key==='page' || key==='userPage') return (...args)=>wrap(prop.apply(value,args),'page')
      if (key==='then') return prop.bind(value)
      return async (...args)=>{
        if(type==='page' && ['goto','reload','click','waitForURL','waitForSelector'].includes(key)) trackPage(proxy)
        if(type==='page' && key==='close') await closingPage(proxy).catch(()=>{})
        const event=key==='cdp' && ['Page.captureScreenshot','Input.dispatchMouseEvent','Input.dispatchKeyEvent','Input.insertText'].includes(args[0]) ? args[0] : key
        if(type==='keyboard' || type==='mouse' && key!=='move' ||
           ['goto','reload','click','close','newPage','press','type','fill','scroll','Input.dispatchKeyEvent','Input.insertText'].includes(event) ||
           event==='Input.dispatchMouseEvent' && args[1]?.type!=='mouseMoved')actionSerial++
        const result = key==='waitForTimeout'
          ? await measure('sleep',()=>prop.apply(value,args),Math.round(args[0]),undefined,'resultPoll')
          : await measure(type+'.'+event,()=>prop.apply(value,args))
        if (key==='pages') return result.map(p=>wrap(p,'page'))
        if (key==='tabs') return result.map(tab=>({...tab,page:wrap(tab.page,'page')}))
        if (key==='adopt' || key==='newPage' || (key==='waitForEvent' && args[0]==='popup')) {
          const page=wrap(result,'page')
          trackPage(page)
          return page
        }
        return result
      }
    }})
    cache.set(value,proxy)
    return proxy
  }
  return wrap(space,'space')
}
