import type { Task } from './model.ts'
export function secondSentence(params:Task['params'],job:string) {
  const company=(params.companies as Record<string,string>)[job]
  if(!company || params.allowFollowUp!==true) throw Error('缺少企业映射或第二句授权')
  return '这个岗位服务的是'+company+'，如果可以的话，提供一下简历和联系方式，我这边同步给实际用人部门。'
}
export function chatReply(params:Task['params'],input:{text?:string;template?:number}) {
  const mode=params.contentMode
  if(mode==='pool') {
    const text=Array.isArray(params.replies) && input.template && params.replies[input.template-1]
    if(typeof text!=='string' || !text.trim()) throw Error('无此获批话术')
    return text.trim()
  }
  if(mode==='context') {
    const text=input.text?.trim()
    if(!text || text.length>1000 || /微信|手机号|电话|联系方式|附件|发.{0,6}简历|保证录用|保证入职|承诺|https?:|\d{7,}/i.test(text))
      throw Error('跟进内容违反限制')
    return text
  }
  if(typeof params.reply!=='string' || !params.reply.trim()) throw Error('缺少原批准话术')
  return params.reply.trim()
}
