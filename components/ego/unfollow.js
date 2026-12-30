import { existsSync } from 'node:fs'
import { humanClick } from './human.js'
import { readDouyin } from './dy-comments.js'
import { readDyMutualProfile } from './dy-mutual.js'
import { mutualLogin, readMutualHome } from './xhs-actions.js'
import { beforeWrite, pageRestriction } from './platform-evidence.js'
import { sleep } from './step-clock.js'

// 只接受本人资料区的精确整数，屏蔽“万”等缩略值及直播人数。
export function readFollowingCount(isDy) {
  const nodes = [...document.querySelectorAll(isDy
    ? '[data-e2e="user-detail"] [data-e2e="user-info-follow"]'
    : '.user-interactions > .clickable')].filter(el=>el.getClientRects().length &&
      getComputedStyle(el).visibility==='visible' && el.innerText.includes('关注'))
  if(nodes.length!==1) return null
  const lines=nodes[0].innerText.trim().split(/\n/).map(t=>t.trim()).filter(Boolean)
  const text=lines.slice(0,2).join('').replace(/\s/g,'')
  const match=/^(?:关注([\d,]+)|([\d,]+)关注)$/.exec(text)
  const number=match?.[1]||match?.[2]
  if(!number || !/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(number)) return null
  const count=Number(number.replaceAll(',',''))
  return Number.isSafeInteger(count)?count:null
}

export function readUnfollowButton({isDy,target,point}) {
  const root=document.querySelector(isDy?'[data-e2e="user-detail"]':'.user-page-header,.user-info,.user-page .user')
  const path=(isDy?'/user/':'/user/profile/')+target
  if(location.origin!==(isDy?'https://www.douyin.com':'https://www.xiaohongshu.com') ||
    location.pathname.replace(/\/$/,'')!==path || !root) return null
  const visible=el=>{
    const r=el.getBoundingClientRect(),s=getComputedStyle(el)
    return r.width>4 && r.height>4 && r.bottom<=innerHeight && r.top>=0 && r.left>=0 &&
      r.right<=innerWidth && s.visibility==='visible' && s.display!=='none' && s.opacity!=='0'
  }
  const buttons=[...root.querySelectorAll('button,[role="button"]')].filter(el=>
    visible(el) && /^(已关注|相互关注|互相关注|朋友|已请求|回关|[+＋]?关注|取消关注)$/.test(el.innerText.trim()))
  const button=buttons[0]
  const selector=isDy?'button[data-e2e="user-info-follow-btn"]':'.xhs-user-follow-area button.follow-button'
  if(buttons.length!==1 || !button.matches(selector) || button.matches(':disabled,[aria-disabled="true"]')) return null
  const r=button.getBoundingClientRect()
  const hit=point??{x:r.x+r.width/2,y:r.y+r.height/2}
  if(!button.contains(document.elementFromPoint(hit.x,hit.y))) return null
  return {label:button.innerText.trim(),point:hit}
}

export async function runUnfollow(space,cfg,pace,click=humanClick) {
  const {isDy,op,accountId,target}=cfg
  const origin=isDy?'https://www.douyin.com':'https://www.xiaohongshu.com'
  const profile=origin+(isDy?'/user/':'/user/profile/')
  const live=()=>{
    if(Date.now()>=cfg.deadline) throw Error('expired')
    if(existsSync(cfg.stopFile)) throw Error('stopped')
  }
  const owned=async page=>{
    live()
    const pages=await space.pages()
    if(!page || !pages.some(p=>p.label===page.label && p.spaceId===space.spaceId && p.openedBy!=='unknown'))
      throw Error('spaceUnavailable')
  }
  const guard=async page=>{
    await owned(page)
    const issue=await pageRestriction(page)
    if(issue) throw Error(issue)
  }
  const navigate=async (page,id,key)=>{
    await pace(key)
    await owned(page)
    await page.goto(profile+id,{waitUntil:'domcontentloaded',timeout:24000})
    await page.waitForFunction(({isDy,self})=>{
      const el=document.querySelector(isDy?(self?'[data-e2e="user-info-follow"]':'[data-e2e="user-info-follow-btn"]'):
        (self?'.user-interactions > .clickable':'.xhs-user-follow-area .follow-button'))
      const ready=isDy ? document.querySelector('header a[href*="/user/self"] img')?.naturalWidth &&
        document.querySelector('[data-e2e="user-info"] h1')?.innerText.trim() &&
        (!self || document.querySelector('[data-e2e="user-detail"]')?.innerText.includes('稍后再看')) :
        !!document.querySelector('a[href^="/user/profile/"]')
      return !!el?.innerText.trim() && !!ready
    },{isDy,self:id==='self'||id===accountId},{timeout:7000}).catch(()=>{})
    await guard(page)
  }
  const owner=space.page('p1')
  const identity=async page=>{
    await guard(page)
    const result=isDy?await page.evaluate(readDouyin,{view:'identity',cfg:{
      accountId,mutual:true,checkedAvatar:cfg.profileProof?.avatar}}):await page.evaluate(mutualLogin,accountId)
    if(result.code) throw Error(result.code)
    if(isDy?result.self_user_id!==accountId:result.count!==1) throw Error('identityUncertain')
  }
  const ownProfile=async view=>{
    await guard(owner)
    const result=await owner.evaluate(readDouyin,{view,cfg:{accountId,mutual:true}})
    if(result.code) throw Error(result.code)
    return result
  }
  const assertOwner=async()=>{
    if(isDy) {
      const current=await ownProfile('boundProfile')
      if(current.handle!==cfg.profileProof?.handle || current.avatar!==cfg.profileProof?.avatar)
        throw Error('accountMismatch')
    } else {
      await identity(owner)
      if(new URL(await owner.url()).pathname!=='/user/profile/'+accountId) throw Error('accountMismatch')
    }
  }
  if(op==='check'||op==='reconcile') {
    if(op==='check' && isDy) {
      await navigate(owner,'self','account_check')
      cfg.profileProof=await ownProfile('ownProfile')
    }
    if(op==='reconcile') await assertOwner()
    await navigate(owner,accountId,'account_check')
    await assertOwner()
    const count=await owner.evaluate(readFollowingCount,isDy)
    if(!Number.isSafeInteger(count)) throw Error('followingCountUnavailable')
    return {ok:true,identity:accountId,count,spaceId:space.spaceId,profileProof:cfg.profileProof}
  }
  if(!/^[\w-]{1,120}$/.test(target)||target===accountId||target==='self') throw Error('targetHomeChanged')
  await assertOwner()
  let page=(await space.pages()).find(p=>p.label==='p2')
  if(op==='inspect_home') {
    page??=await space.newPage()
    if(page.label!=='p2') throw Error('spaceUnavailable')
    await navigate(page,target,'profile_open')
  } else if(op!=='unfollow' || cfg.dryRun || !cfg.armed || cfg.label!=='p2') throw Error('notAuthorized')
  if(!page) throw Error('targetPageMissing')
  const read=async point=>{
    await identity(page)
    const home=await page.evaluate(isDy?readDyMutualProfile:readMutualHome,{target})
    if(home.code==='targetMismatch'||home.code==='targetHomeChanged') throw Error('targetHomeChanged')
    if(home.code) throw Error(home.code)
    const button=await page.evaluate(readUnfollowButton,{isDy,target,point})
    if(!home.ok || !button || button.label!==home.followLabel) return null
    return {...button,relation:home.relation}
  }
  const current=await read()
  if(op==='inspect_home') return {ok:true,target,label:page.label,followLabel:current?.label??'未知'}
  const skipped={ok:true,target,beforeSubmit:true,skipTarget:true,code:'relationChanged'}
  if(current?.label!=='已关注'||current.relation!=='followed') return skipped
  await pace('unfollow')
  await assertOwner()
  const fresh=await read()
  if(fresh?.label!=='已关注'||fresh.relation!=='followed') return skipped
  let submitting=false
  const tap=await click(page,fresh.point,{beforePress:async point=>{
    const issue=await beforeWrite(page)
    if(issue) throw Error(issue)
    await assertOwner()
    const last=await read(point)
    live()
    submitting=last?.label==='已关注' && last.relation==='followed'
    return submitting
  }})
  if(!submitting) return skipped
  const result={ok:true,target,before:'已关注',after:'unknown',uncertain:true}
  if(!tap.ok) return result
  const end=Date.now()+3000
  do {
    const after=await read()
    if(after?.relation==='unfollowed' && ['关注','+关注','回关'].includes(after.label))
      return {...result,after:'unfollowed',followLabel:after.label,uncertain:false}
    if(after && after.label!=='已关注') break
    await sleep(250,'relationStable')
  } while(Date.now()<end)
  return result
}
