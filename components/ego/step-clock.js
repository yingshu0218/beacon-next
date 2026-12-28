// 每次 EGO 调用独享进程。仅写方法名、规范动作与时间，不读取参数、正文或页面内容。
import { trackPage, closingPage } from './platform-evidence.js'
import { appendFileSync } from 'node:fs'
import { AsyncLocalStorage } from 'node:async_hooks'
const reasonScope=new AsyncLocalStorage()
export function feedback(fn,reason='resultPoll') {
  return file ? reasonScope.run(reason,fn) : fn()
}
let file, phase = '', serial = 0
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
