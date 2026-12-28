// 每次 EGO 调用独享进程。仅写方法名、规范动作与时间，不读取参数、正文或页面内容。
import { appendFileSync } from 'node:fs'
let file, phase = '', serial = 0
function emit(row) {
  try { appendFileSync(file, JSON.stringify(row)+'\n', {mode:0o600}) } catch { /* 计时故障不能改变提交结果 */ }
}
export async function measure(method, fn, planned, key) {
  if (!file) return fn()
  if (key) phase = key
  const seq = ++serial
  emit({seq,method,phase,planned,start:Date.now()})
  try {
    const result = await fn()
    emit({seq,end:Date.now(),status:'ok'})
    return result
  } catch (error) {
    emit({seq,end:Date.now(),status:'error'})
    throw error
  }
}

// EGO 的方法依赖原始 this。保持同步 page() 和输入设备属性的访问方式。
export function clockSpace(space, path) {
  file = path
  serial = 0
  phase = ''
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
        const result = await measure(type+'.'+key,()=>prop.apply(value,args))
        if (key==='pages') return result.map(p=>wrap(p,'page'))
        if (key==='tabs') return result.map(tab=>({...tab,page:wrap(tab.page,'page')}))
        if (key==='newPage' || (key==='waitForEvent' && args[0]==='popup')) return wrap(result,'page')
        return result
      }
    }})
    cache.set(value,proxy)
    return proxy
  }
  return wrap(space,'space')
}
