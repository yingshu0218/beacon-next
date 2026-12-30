import { existsSync } from 'node:fs'
import { douyinComments,readDouyin } from './dy-comments.js'
import { humanClick,humanMove } from './human.js'
import { sleep } from './step-clock.js'

// 只操作通知入口和筛选菜单。通知行、作品链接和回复控件均不点击。
export async function inspectReplies(space,cfg) {
  if(!cfg.dryRun || cfg.armed) throw Error('notAuthorized')
  const checked=await douyinComments(space,{...cfg,op:'check',reviewIdentity:true})
  if(!checked.ok || checked.identity!==cfg.accountId) throw Error('accountMismatch')
  const page=space.page('p1')
  const read=async point=>{
    if(Date.now()>=cfg.deadline || existsSync(cfg.stopFile)) throw Error('stopped')
    const state=await page.evaluate(readDouyin,{view:'notices',point,cfg:{
      accountId:cfg.accountId,checkedAvatar:checked.profileProof?.avatar,
    }})
    if(state.code) throw Error(state.code)
    return state
  }
  let entry=await read()
  for(let attempt=0;entry.stage==='entry'&&!entry.point&&attempt<30;attempt++) {
    await sleep(300)
    entry=await read()
  }
  if(entry.stage==='entry') {
    if(!entry.point || !(await humanMove(page,entry.point)).ok) throw Error('noticeEntryUnavailable')
    await sleep(1000)
  }
  const click=async (state,stage)=>{
    if(state.stage!==stage||!state.point)throw Error('noticeFilterUnavailable')
    const result=await humanClick(page,state.point,{beforePress:async point=>{
      const fresh=await read(point)
      return fresh.stage===stage&&!!fresh.point
    }})
    if(!result.ok) {
      // 部分页面在悬停筛选器时已经展开菜单，跳过多余的点击。
      if(stage==='filter' && result.code==='targetChanged' && (await read()).stage==='choice')return
      throw Error('noticeFilterChanged')
    }
    await sleep(700)
  }
  const filter=await read()
  if(filter.stage==='filter')await click(filter,'filter')
  const choice=await read()
  if(choice.stage==='choice')await click(choice,'choice')
  // 只在已加载的列表内滚动。按行位置保留重复通知，重叠行变化时停止。
  let previous
  const rows=[]
  let total
  for(let attempt=0;attempt<20;attempt++) {
    await sleep(300)
    const state=await read()
    if(state.rows&&previous===JSON.stringify(state.rows)) {
      if(state.empty && !rows.length)return {ok:true,identity:checked.identity,rows:[],empty:true}
      total??=state.total
      if(state.total!==total)throw Error('noticeListChanged')
      for(const {index,...row} of state.rows) {
        if(index>rows.length || rows[index] && JSON.stringify(rows[index])!==JSON.stringify(row))throw Error('noticeListChanged')
        rows[index]=row
      }
      if(rows.length===total)return {ok:true,identity:checked.identity,rows,empty:false}
      if(!state.point||!state.height||!(await humanMove(page,state.point)).ok)throw Error('noticeScrollUnavailable')
      // Ego 的滚轮使用 mouse.move 记录的页内位置。
      await page.mouse.move(state.point.x,state.point.y)
      const fresh=await read(state.point)
      if(fresh.stage!=='list'||!fresh.point||fresh.total!==total)throw Error('noticeListChanged')
      await page.mouse.wheel(0,Math.floor(state.height/2),{label:'查看已加载的评论通知'})
      await sleep(500)
      previous=undefined
      continue
    }
    previous=state.rows&&JSON.stringify(state.rows)
  }
  throw Error('noticeListUnavailable')
}
