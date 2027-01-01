import { existsSync } from 'node:fs'
import { douyinComments, readDouyin } from './dy-comments.js'
import { humanClick } from './human.js'
import { sleep } from './step-clock.js'

export async function checkInbox(space,cfg) {
  if(!cfg.dryRun || cfg.armed) throw Error('notAuthorized')
  const checked=await douyinComments(space,{...cfg,op:'check',reviewIdentity:true,commentMessage:false})
  if(checked.identity && checked.identity!==cfg.accountId)throw Error('accountMismatch')
  if(!checked.ok || !checked.identity)throw Error(checked.code||'identityUncertain')
  return checked
}

export async function inspectInbox(space,cfg) {
  const checked=await checkInbox(space,cfg)
  const page=space.page('p1')
  const read=async point=>{
    if(Date.now()>=cfg.deadline || existsSync(cfg.stopFile)) throw Error('stopped')
    const state=await page.evaluate(readDouyin,{view:'inbox',point,cfg:{
      accountId:cfg.accountId,reviewIdentity:true,checkedAvatar:checked.profileProof?.avatar,
    }})
    if(state.code) throw Error(state.code)
    return state
  }
  let entry=await read()
  for(let attempt=0;!entry.opened&&!entry.point&&attempt<30;attempt++) {
    await sleep(300)
    entry=await read()
  }
  if(!entry.opened) {
    if(!entry.point) throw Error('inboxEntryUnavailable')
    const result=await humanClick(page,entry.point,{beforePress:async point=>!!(await read(point)).point})
    if(!result.ok) throw Error('inboxEntryChanged')
  }
  // 等待列表稳定，避免将加载中的空面板当作空收件箱。
  let previous
  for(let attempt=0;attempt<20;attempt++) {
    await sleep(300)
    const state=await read()
    if(state.rows && previous===JSON.stringify(state.rows))
      return {ok:true,identity:checked.identity,rows:state.rows,empty:state.empty}
    previous=state.rows && JSON.stringify(state.rows)
  }
  throw Error('inboxUnavailable')
}
