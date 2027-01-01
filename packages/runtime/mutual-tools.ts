import { z } from 'zod'
import { digestKey, requireFact } from '../core/operations.ts'
import { mutualRollbackEnabled, mutualSkip, type Order } from '../core/model.ts'
import { ActionFailure, type Result } from './ego.ts'
import { action, type Actions, type ActionContext, type Observation } from './task-tools.ts'

const uid=z.string().regex(/^[\w-]{1,200}$/)
const keyword=z.string().trim().min(1).max(120)
const reason=z.string().trim().min(1).max(400)
const clean=(v:unknown,n=200)=>String(v??'').replace(/\s+/g,' ').trim().slice(0,n)
const homeKey=(target:string)=>'home:'+target
function trackChatNavigation(h:Result,r?:Result){
  if(!r || r.target!==h.target || !h.chatLabel || h.chatLabel!==r.chatLabel)return
  if(r.skip==='chatNavigationPending'){
    h.chatNavigationPending=true
    delete h.prepared
    delete h.inspection
    delete h.checkedDraft
  }else if(r.matched && !r.draft && !r.platformAlert)delete h.chatNavigationPending
}
function forgetMissingChat(h:Result){
  if(h.ownDraft || h.checkedDraft || h.draft)h.lostDraft=true
  for(const key of ['chatLabel','prepared','readOnly','inspection','checkedDraft','reviewChatId','resolvedChatLabel'])delete h[key]
}
const reviewKey=(target:string)=>'review:'+target
const unavailable=(o:Order,kind:'home'|'author',key:string)=>
  o.attempts.some(a=>a.unavailable?.includes(digestKey(a.id+'|'+kind+'|'+key)))
async function skipUnavailable(ctx:ActionContext,kind:'home'|'author',key:string,code:string) {
  const reason=(kind==='home'?'主页恢复后仍无法核实':'作品作者重读后仍不明')+' · '+clean(code,90)
  ctx.memory.set((kind==='home'?'failed:':'unavailable:')+key,true)
  const ack=await ctx.report({type:'incident',kind,key,message:reason})
  const count=ack.targetFailures?.[kind]||0
  return {skipped:true,scope:'target',code,reason,continueNext:true,
    ...(kind==='home'?{target:key,skipTarget:true}:{noteId:key,skipWork:true}),
    ...(count>=3 && {suggestion:'可换搜索词或来源，继续其他对象，无需中断或续领'})}
}
const identity=({order,memory}:ActionContext)=>{
  requireFact(memory.get('self')===order.account.account,'请先核实本轮登录身份')
}
export function searchScope(o:Order,word:string) {
  const limits=o.policy!.limits
  requireFact(!limits.targets && (!limits.keywords || limits.keywords.includes(word)),'不在本单搜索范围')
}
// 仅允许复核本次回读中有平台依据的提示。防止以文本或任意 ID 豁免真实聊天。
export function reviewedNotices(messages:Result[], ids:string[]) {
  const unique=new Set(ids)
  requireFact(ids.length>0 && unique.size===ids.length && messages.length===ids.length &&
    new Set(messages.map(m=>m.id)).size===ids.length,'复核范围不一致，请重新 read_chat')
  for(const m of messages) {
    const pairedAvatar=m.avatarOnly===true && m.bubble===true && m.system===false && m.fromMe===false &&
      messages.length===2 && messages.every(x=>/^[1-9]\d+$/.test(x.id)) &&
      m.text==='我们已互相关注，可以开始聊天了' && messages.some(x=>x.system && !x.bubble && !x.sender && x.text==='你们已互相关注对方')
    requireFact(m.id && unique.has(m.id) && m.text && !m.mine && !m.fromMe && (!m.sender || pairedAvatar) && !m.rejected &&
      (m.system || m.notice || (m.text==='我们已互相关注，可以开始聊天了' &&
        messages.some(other=>other.system && other.text==='你们已互相关注对方'))),
      '存在历史沟通或提示依据不足，不可发送')
  }
  return messages.map(({id,text,system,notice,bubble,sender,avatarOnly})=>({id,text,system,notice,bubble,sender,avatarOnly}))
}
const closed=(e:unknown)=>e instanceof ActionFailure &&
  /SPACE_?UNAVAILABLE|SESSION_UNAVAILABLE|accountMismatch|identityUncertain|login|captcha|risk|rate_?limit|platformBlocked|restricted|followReverted|followUnverified|stopped|expired|wrongSite|verification/i.test(e.code)

function relationLabel(home:Result) {
  if(['互相关注','相互关注','朋友'].includes(home.followLabel)) return 'yes'
  if(home.followLabel==='已关注') return 'no'
  if(home.relation==='unfollowed') return 'lost'
}
export async function followProof(target:string,r:Result,verify:()=>Promise<Result>,track=false):Promise<Observation> {
  const clicked=track && r.target===target && !r.beforeSubmit && !r.platformAlert
  const seen=clicked && (r.code==='followReverted'||r.code==='followUnverified')
  if(r.target!==target || !['followed','requested','unfollowed'].includes(r.after)) r=await verify()
  const trace=r.target===target && r.source && r.independent?
    ' · 原页 '+clean(r.source,16)+' / 独立页 '+clean(r.independent,16):''
  if(r.target===target && r.after==='followed') return {result:'confirmed',relation:'followed',detail:'核实本次新增关注'+trace}
  if(r.target===target && r.after==='requested') return {result:'requested',relation:'requested',detail:'已申请，等待批准'}
  if(r.target===target && r.after==='unfollowed') return {result:'failed',relation:'unfollowed',detail:'复核仍未关注'+trace,
    ...(clicked && (seen || r.previous==='followed') && {followRollback:'reverted' as const})}
  if(seen && r.target===target && r.after==='unknown' && r.source==='followed' && r.independent==='unfollowed')
    return {result:'unknown',followRollback:'divergent',detail:'复核后仍无法确认关注结果'+trace}
  return {result:'unknown',detail:'复核后仍无法确认关注结果'+trace}
}
export function messageProof(r:Result,target:string,text:string):Observation {
  if(r.target!==target) return {result:'unknown',detail:'回执对象不一致'}
  if(r.rejected && r.code==='recipientRejected') {
    if(['对方仅接收互关用户的私信','对方仅接收其关注用户的私信'].includes(r.skip))
      return {result:'failed',observed:'rejected',code:'recipientRejected',outgoing:true,text,
        detail:'对方不接收陌生人私信，已跳过 · '+r.skip}
    return {result:'failed',observed:'rejected',detail:'收件人或会话拒收 · '+clean(r.skip)}
  }
  if(r.rejected) return {result:'unknown',detail:'仅见失败标记，保留未决，禁止重发'}
  if(r.skip && !r.sent && !r.uncertain && !r.mayHaveSubmitted && !r.needs_check)
    return {result:'notSubmitted',detail:'未发送 · '+clean(r.skip)}
  if(r.sent===true && !r.uncertain && !r.needs_check && r.message_text===text && (r.message_id||r.messageId))
    return {result:'confirmed',outgoing:true,text,receiptId:String(r.message_id||r.messageId),
      detail:'已核实本方新增消息和正文'+(r.receiptDetail?' · '+clean(r.receiptDetail):'')}
  return {result:'unknown',detail:'未核实真实消息回执，禁止重发'+(r.receiptDetail?' · '+clean(r.receiptDetail):'')}
}
type Advanced=(ctx:ActionContext,op:string,args:Result)=>Promise<Result>
const dyRead:Advanced=(ctx,op,args)=>ctx.read(op,args)
const dyOpen:Advanced=(ctx,op,args)=>ctx.read(op,args)
function mutual(xhs:boolean,user:Advanced,open:Advanced):Actions {
  // 回收是旧目标的可选步骤，不能把它的局部错误归到正在打开的新目标。
  function deferRetire(h:Result){
    h.retryRetire=(h.retryRetire||0)+1
    if(h.retryRetire>=(xhs?2:3))h.retireAfter=Date.now()+30000
  }
  async function retireError(ctx:ActionContext,key:string,h:Result,error:unknown){
    if(!(error instanceof ActionFailure))throw error
    if(['targetPageMissing','targetHomeChanged'].includes(error.code)){
      ctx.memory.delete(key)
      return
    }
    if(error.code==='restrictedTarget')ctx.memory.set('restricted:'+h.target,true)
    const retry=/^(technicalTimeout|spaceConnectionTimeout|timeout|network_?error|ETIMEDOUT|ECONNRESET|homeUnavailable|SITE_CHANGED)$/i.test(error.code)
    if(!retry && !/^(restrictedTarget|executor_?error|chatUnavailable|chatIdentityUnknown|editorChanged)$/i.test(error.code))throw error
    if(retry)deferRetire(h)
    else h.keepPage=true
    await ctx.report({type:'progress',message:'旧目标页面未回收，保留现场 · '+error.code})
  }
  // 异常已由中台结清后就地释放本轮页面。组件再次核对归属和草稿，不触碰独立复核页。
  async function releaseSkipped(ctx:ActionContext,h:Result,result:Result){
    if(!mutualSkip(ctx.order) || !result.skipTarget || result.continueNext===false ||
      !['skipped','failed','requested','notSubmitted'].includes(result.result))return
    const key=homeKey(h.target)
    ctx.memory.set('failed:'+h.target,true)
    result.scope='target'
    result.advice='该目标已跳过，继续下一个用户，不重试或补发'
    if(h.draft || h.ownDraft || h.checkedDraft || h.lostDraft || result.receipt?.draft ||
       result.receipt?.preserveDraft || result.receipt?.entered && !result.receipt?.canceled && !result.receipt?.sent){
      h.keepPage=true
      ctx.preserve?.()
      return
    }
    if(!h.label || h.label==='p1' || !h.args || h.args.label!==h.label || h.args.target!==h.target ||
      ctx.memory.get(key)!==h || h.keepPage || h.chatNavigationPending ||
      h.reviewChatId || h.chatLabel==='p1' || h.chatLabel===h.label ||
      ctx.memory.get('note')?.label===h.label || [...ctx.memory].some(([k,p])=>k!==key &&
        (k.startsWith('home:')||k.startsWith('review:')) &&
        (p.label===h.label || p.chatLabel===h.label || h.chatLabel && (p.label===h.chatLabel || p.chatLabel===h.chatLabel))))return
    const state=await ctx.status()
    if(state.status!=='running' || state.control || state.identityReview ||
      [...state.pending,...state.invitations].some(p=>p.target===h.target))return
    try {
      if(xhs && h.chatLabel){
        const chat=await user(ctx,'close_chat',{...h.args,chatLabel:h.chatLabel,reviewOnly:true,reviewResolved:true})
        if(!chat.closed && !chat.alreadyClosed){
          if(chat.skip==='draft')h.keepPage=true
          else deferRetire(h)
          ctx.preserve?.()
          return
        }
        forgetMissingChat(h)
      }
      const r=await user(ctx,'leave_home',{...h.args,retire:true,...(xhs && {reviewOnly:true})})
      if(r.closed!==false && !r.skip){
        ctx.memory.delete(key)
        result.homeClosed=true
      }else{
        h.keepPage=true
        ctx.preserve?.()
      }
    }catch(e){
      await retireError(ctx,key,h,e)
      if(h.keepPage)ctx.preserve?.()
    }
  }
  // 复核页按目标和原操作绑定。home() 不读取这个索引，因此不能凭补证页授权写入。
  async function reviewHome(ctx:ActionContext,target:string,operationId:string,keyword:string){
    const h=ctx.memory.get(homeKey(target))
    if(h?.target===target && h.label)return h
    const cached=ctx.memory.get(reviewKey(target))
    if(cached?.target===target && cached.operationId===operationId && cached.label)return cached
    requireFact(!cached,'该目标另有未清理的复核页，请先核实原操作')
    await trimHomes(ctx,target)
    const p=await openPage(ctx,'open_home',{target,keyword,direct:true,from:'direct',tab:'user'})
    requireFact(p.target===target && p.label && p.label!=='p1','无法核实原目标主页')
    const page={...p,operationId,reviewOnly:true,args:{target,label:p.label,keyword}}
    ctx.memory.set(reviewKey(target),page)
    return page
  }
  async function saveReviewView(ctx:ActionContext,h:Result,view:Result){
    if(xhs || !h.reviewOnly || h!==ctx.memory.get(reviewKey(h.target)) || view.target!==h.target || view.draft)return false
    const empty=view.skip==='chatNotOpen'
    if(!empty && (!view.identityVerified || !Array.isArray(view.messages)))return false
    const snapshot=empty?undefined:digestKey(JSON.stringify(view.messages))
    await ctx.report({type:'progress',message:'原首信只读复核 · '+h.operationId+' · '+(snapshot?'会话快照 '+snapshot:'聊天已关闭，仅保留主页')})
    h.reviewSnapshot=snapshot
    h.reviewEmpty=empty
    h.prepared=!empty
    delete h.snapshotChanged
    return true
  }
  async function trimReviews(ctx:ActionContext,target:string,pressure:boolean,retryOnly:boolean){
    const pages=[...ctx.memory].filter(([key,h])=>key.startsWith('review:') && h?.operationId &&
      key===reviewKey(h.target) && h.target!==target && h.args?.label===h.label && h.args.target===h.target)
    if(!pages.length)return
    const state=await ctx.status()
    for(const [key,h] of pages){
      const isolated=h.reviewOnly && !ctx.memory.has(homeKey(h.target))
      const pure=pressure && isolated
      const pendingMessage=pure && !xhs && state.pending.some(p=>p.target===h.target &&
        p.operationId===h.operationId && p.status==='unknown' && p.action==='message')
      const needsView=pendingMessage && !h.reviewSnapshot && !h.reviewEmpty && !h.snapshotChanged
      const canRetireMessage=pure && !xhs && (needsView || h.reviewSnapshot && h.prepared || h.reviewEmpty && !h.prepared)
      // 浏览器可能还有作品、核验等未计入缓存的标签。首次得知已满时就核对最新快照。
      const refresh=pendingMessage && (retryOnly || h.snapshotChanged) ||
        isolated && !xhs && h.snapshotChanged && !state.pending.some(p=>p.target===h.target||p.operationId===h.operationId)
      // 真实满页时，即使缓存只有一两张复核页，也允许首次核验并释放其中一张。
      // 小红书没有五页信号，已结案的清理超时在下一次切换目标时复查，仍受冷却限制。
      if(retryOnly && !pure && !h.retryRetire || h.keepPage || h.snapshotChanged && !refresh || h.retireAfter>Date.now() || h.retryRetire && !pressure && !xhs || h.draft || h.ownDraft || h.checkedDraft ||
        h.label===ctx.memory.get('note')?.label ||
        state.pending.some(p=>(p.target===h.target||p.operationId===h.operationId) &&
          !(pure && p.target===h.target && p.operationId===h.operationId && p.status==='unknown' &&
            (p.action==='follow' && p.targetHold && !h.prepared && !h.chatLabel || p.action==='message' && canRetireMessage))) ||
        [...ctx.memory].some(([k,p])=>k!==key && (k.startsWith('home:')||k.startsWith('review:')) &&
          (p.label===h.label || h.chatLabel && p.chatLabel===h.chatLabel)))continue
      try{
        if(refresh || needsView){
          // 页面快照只用于回收。新消息即使与原文一致，也不在这里结算未决操作。
          const current=await user(ctx,'read_chat',{...h.args,reviewOnly:true})
          if(!await saveReviewView(ctx,h,current)){
            if(current.draft)h.draft=true
            else deferRetire(h)
            continue
          }
        }
        if(xhs && h.chatLabel){
          const resolved=h.reviewOnly && h.resolvedChatLabel===h.chatLabel
          const chat=await user(ctx,'close_chat',{...h.args,chatLabel:h.chatLabel,reviewOnly:true,reviewResolved:resolved})
          if(!chat.closed){
            if(resolved && chat.target===h.target && ['chatIdentityUnknown','chatNavigationPending'].includes(chat.skip))deferRetire(h)
            else h.keepPage=true
            continue
          }
          delete h.chatLabel
          delete h.reviewChatId
          delete h.resolvedChatLabel
        }
        const r=await user(ctx,'leave_home',{...h.args,retire:true,reviewOnly:true,reviewSnapshot:h.reviewSnapshot,reviewEmpty:h.reviewEmpty})
        if(!xhs && (h.reviewSnapshot||h.reviewEmpty) && r.target===h.target && r.skip==='reviewSnapshotChanged'){
          h.snapshotChanged=true
          if(refresh && pendingMessage)deferRetire(h)
        }
        else if(!xhs && isolated && r.target===h.target && r.skip==='chatIdentityUnknown')deferRetire(h)
        else if(r.closed===false || r.skip)h.keepPage=true
        else {
          ctx.memory.delete(key)
          if(retryOnly)return true
        }
      }catch(error){await retireError(ctx,key,h,error)}
    }
  }
  // 保留最近主页。只回收本轮无待办的旧主页，组件在关闭前再次核对草稿与归属。
  async function trimHomes(ctx:ActionContext,target:string,retryOnly=false) {
    // 主标签和关系核验页之外，作品页也占一个位置。实际满页信号优先于本轮缓存的估计。
    const noteLabel=ctx.memory.get('note')?.label
    const labels=new Set([...ctx.memory].filter(([k,p])=>(k.startsWith('home:')||k.startsWith('review:')) && p?.label).map(([,p])=>p.label))
    if(!xhs && noteLabel && noteLabel!=='p1')labels.add(noteLabel)
    const pressure=retryOnly || labels.size>=3
    if(await trimReviews(ctx,target,pressure,retryOnly))return true
    if(mutualSkip(ctx.order) && !retryOnly){
      for(const [key,h] of ctx.memory){
        if(!key.startsWith('home:') || h.target===target || h.keepPage || h.retireAfter>Date.now() ||
          !ctx.memory.has('failed:'+h.target) || !xhs && h.retryRetire)continue
        await releaseSkipped(ctx,h,{result:'skipped',skipTarget:true})
      }
    }
    if(xhs)return
    const homes=[...ctx.memory].filter(([key,h])=>key.startsWith('home:') && h?.label && h.label!=='p1' &&
      h.args?.label===h.label && h.args.target===h.target && key===homeKey(h.target))
    if(homes.length<2) return
    const state=await ctx.status()
    const retain=new Set([target,...state.pending.map(p=>p.target),...state.invitations.map(p=>p.target)])
    for(const [key,h] of homes.slice(0,-1)) {
      if(retryOnly && !h.retryRetire || h.retireAfter>Date.now() || retain.has(h.target) || h.label===noteLabel || h.ownDraft || h.checkedDraft ||
         h.draft || h.keepPage || h.retryRetire && !pressure ||
         [...ctx.memory].some(([other,p])=>key!==other && (other.startsWith('home:')||other.startsWith('review:')) && p.label===h.label)) continue
      try {
        const r=await user(ctx,'leave_home',{...h.args,retire:true})
        if(r.closed===false || r.skip) h.keepPage=true
        else {
          ctx.memory.delete(key)
          if(retryOnly)return true
        }
      } catch(e) {await retireError(ctx,key,h,e)}
    }
  }
  async function recoverOpening(ctx:ActionContext,target:string){
    const key='opening:'+target,h=ctx.memory.get(key)
    if(!h)return
    requireFact(h.target===target && ![...ctx.memory].some(([k,p])=>k!==key && (p?.label===h.label || p?.chatLabel===h.label)),
      '页面引用冲突，保留现场')
    const result=await user(ctx,'leave_home',{...h,interruptedOpening:true})
    if(!result.closed)throw new ActionFailure('technicalTimeout')
    ctx.memory.delete(key)
    return result
  }
  // 仅打开页面前的五页守卫可以进入这里。只在确认腾出位置后重试一次，不包装关注或私信。
  async function openPage(ctx:ActionContext,op:'open_home'|'open_comment_home'|'open_note',args:Result){
    if(args.target)await recoverOpening(ctx,args.target)
    const read=async()=>{
      try{return await (op==='open_note'?ctx.read(op,args):open(ctx,op,args))}
      catch(e){
        if(e instanceof ActionFailure && e.retainedHome?.target===args.target && args.target)
          ctx.memory.set('opening:'+args.target,{...e.retainedHome,keyword:args.keyword})
        throw e
      }
    }
    try {return await read()}
    catch(e){
      if(xhs || !(e instanceof ActionFailure) || e.code!=='followProbeCapacity' || !e.beforeSubmit ||
        ctx.order.deadline<=Date.now())throw e
      if(!await trimHomes(ctx,args.target||'',true)){
        const old=[...ctx.memory].find(([k,p])=>k.startsWith('opening:') && p.target!==args.target && !(p.retireAfter>Date.now()))?.[1]
        if(!old)throw e
        old.retireAfter=Date.now()+30000
        try{await recoverOpening(ctx,old.target)}catch(issue){
          if(issue instanceof ActionFailure && ['technicalTimeout','restrictedTarget'].includes(issue.code))throw e
          throw issue
        }
      }
      return read()
    }
  }
  const verify=(ctx:ActionContext,h:Result)=>user(ctx,'verify_follow',{...h.args,...(!xhs && h.relation==='followed' && {expectFollowed:true})})
  async function existingHome(ctx:ActionContext,target:string,resume=false){
    const h=ctx.memory.get(homeKey(target))
    if(!h)return
    requireFact(h.target===target && h.label && h.args?.label===h.label && h.args.target===target,'原主页归属未核实')
    const check=await verify(ctx,h)
    requireFact(check.target===target && ['followed','unfollowed','requested'].includes(check.after),'原主页关系未核实，保留现场')
    h.relation=check.after
    requireFact(!resume || h.relation==='followed','原主页未确认已关注，不发首信')
    await ctx.report({type:'verified',kind:'home'})
    return {ok:true,target,label:h.label,relation:h.relation,nickname:h.nickname,info:h.info,infoText:h.infoText,reused:true}
  }
  function home(ctx:ActionContext,target:string) {
    identity(ctx)
    const h=ctx.memory.get(homeKey(target))
    requireFact(h && h.target===target && h.label,'请先打开并核对目标主页')
    requireFact(!h.reviewChatId,'该会话仅供原操作只读复核或核实关闭')
    return h
  }
  const primary=(h:Result)=>({target:h.target,recipient:clean(h.nickname),keyword:h.args.keyword,
    source:h.source,noteId:h.noteId,reason:h.reason,context:h.context,commentId:h.commentId})
  const search=(ctx:ActionContext)=>{
    identity(ctx)
    const last=ctx.memory.get('search')
    requireFact(last,'请先选择搜索方向')
    return last
  }
  const query:Advanced=(ctx,op,args)=>xhs && args.tab==='user'?
    user(ctx,op==='search'?'search_batch':op,args):xhs?
      ctx.read(op==='scan'?'list_notes':op,{keyword:args.keyword,...(op==='scan' && {max:50})}):ctx.read(op,args)
  const note=(ctx:ActionContext)=>{
    identity(ctx)
    const row=ctx.memory.get('note')
    requireFact(row,'请核实当前作品')
    return row
  }
  return {
    check:action('每轮首次完整核实。只读复核可不传参数完整重查，或指定本轮页面 label。最终核实传 final:true',
      {label:z.string().regex(/^p\d+$/).optional(),final:z.boolean().optional()},async (ctx,{label,final})=>{
      const prior=ctx.memory.get('self')===ctx.order.account.account
      const r=await user(ctx,'check',{reviewLabel:prior?label:undefined,recheck:prior,finalCheck:!!final})
      const self=r.self_user_id||r.identity
      requireFact(self===ctx.order.account.account,'账号身份未核实')
      ctx.memory.set('self',self)
      ctx.memory.delete('deferredHome')
      return r
    }),
    search:action('搜索用户或综合作品',{keyword,tab:z.enum(['user','general'])},async(ctx,args)=>{
      identity(ctx)
      searchScope(ctx.order,args.keyword)
      ctx.memory.delete('search')
      ctx.memory.delete('results')
      const r=await query(ctx,'search',args)
      ctx.memory.set('search',args)
      return r
    }),
    scan:action(xhs?'读取当前搜索结果。用户页 cards 提供可见原文和关注按钮文字，是否查历史或开主页自主决定':'读取当前搜索结果',{},async ctx=>{
      const args=search(ctx)
      const r=await query(ctx,'scan',args)
      ctx.memory.set('results',r)
      return r
    }),
    scroll_results:action('滚动当前结果页',{},ctx=>query(ctx,'scroll_results',search(ctx))),
    open_note:action('打开已观察作品，读取并复核作者',{noteId:uid},async(ctx,{noteId})=>{
      const {keyword,tab}=search(ctx)
      requireFact(!ctx.memory.has('closeOnly') && !ctx.memory.has('note'),'请先用 close_note 核实关闭上一个作品')
      const row=ctx.memory.get('results')?.notes?.find((r:Result)=>r.note_id===noteId)
      requireFact(tab==='general' && row && !ctx.memory.has('unavailable:'+noteId) &&
        !unavailable(ctx.order,'author',noteId),
        '作品不在已核实结果中或已跳过')
      await trimHomes(ctx,'')
      let r:Result
      try {
        r=await openPage(ctx,'open_note',{keyword,note_id:noteId,...(!xhs && {path:row.path})})
        requireFact(r.note_id===noteId,'作品归属发生变化')
        if(!r.author_id) throw new ActionFailure('authorUnknown')
      } catch(e) {
        if(e instanceof ActionFailure && e.retainedNote?.id===noteId){
          ctx.memory.set('closeOnly',{note_id:noteId,label:e.retainedNote.label,keyword})
          throw new ActionFailure(e.code,'仅保留本次作品的关闭入口，请先用 close_note 核实关闭 · '+e.code)
        }
        if(!(e instanceof ActionFailure) || e.code!=='authorUnknown') throw e
        return skipUnavailable(ctx,'author',noteId,e.code)
      }
      ctx.memory.set('note',{...r,keyword})
      await ctx.report({type:'verified',kind:'author'})
      return r
    }),
    close_note:action('关闭已核实的作品',{},async ctx=>{
      identity(ctx)
      const retained=ctx.memory.get('closeOnly')
      const n=retained||note(ctx)
      const r=await ctx.read('close_note',{expectedNoteId:n.note_id,keyword:n.keyword,...(!xhs && {label:n.label}),closeOnly:!!retained})
      requireFact(r.ok && !r.skip && r.closed!==false,'未能确认作品已关闭，保留原引用')
      ctx.memory.delete('closeOnly')
      ctx.memory.delete('note')
      if(r.rescanRequired)ctx.memory.delete('results')
      if(retained && xhs)await skipUnavailable(ctx,'author',n.note_id,'authorUnknown')
      return r
    }),
    resume_home:action('凭本单已验收关注恢复待处理首信的主页，不再次关注',{target:uid},async(ctx,{target})=>{
      identity(ctx)
      const item=(await ctx.status()).invitations.find(x=>x.target===target)
      requireFact(item,'本单没有对应的待处理首信')
      const existing=await existingHome(ctx,target,true)
      if(existing)return existing
      await trimHomes(ctx,target)
      const args={target,keyword:item.keyword||'本单已关注',direct:true,from:'direct',tab:'user',...(!xhs && {expectFollowed:true})}
      const cached=ctx.memory.get(reviewKey(target))
      let p
      if(cached && cached.target===target && cached.operationId===item.operationId && !cached.chatLabel && !cached.draft){
        const fresh=await verify(ctx,cached)
        requireFact(fresh.target===target && fresh.after==='followed','重用复核页前须核实原目标及已关注关系')
        p={...cached,relation:'followed'}
        ctx.memory.delete(reviewKey(target))
      }else {
        requireFact(!cached || cached.operationId!==item.operationId,'原复核页有会话或现场待核实，不重复打开')
        p=await openPage(ctx,'open_home',args)
      }
      requireFact(p.target===target && p.label,'无法确认原目标')
      await ctx.report({type:'verified',kind:'home'})
      ctx.memory.set(homeKey(target),{...p,args:{target,label:p.label,keyword:args.keyword},source:item.source,noteId:item.noteId,commentId:item.commentId})
      return p
    }),
    open_home:action('核实来源并打开主页，允许恢复一次',{target:uid,source:z.enum(['用户搜索','指定名单','作品作者','作品评论']),
      commentId:uid.optional()},async(ctx,{target,source,commentId})=>{
      identity(ctx)
      const {order:o,memory:m}=ctx
      const limits=o.policy!.limits
      if(mutualSkip(o) && m.has('failed:'+target))
        return {skipped:true,skipTarget:true,scope:'target',continueNext:true,code:'alreadySkipped'}
      requireFact(target!==o.account.account && !limits.denyTargets?.includes(target) &&
        !m.has('failed:'+target) && !unavailable(o,'home',target),
        '该用户不符合范围或已跳过')
      const direct=source==='指定名单'
      requireFact(direct?limits.targets?.includes(target):!limits.targets,'名单与来源不一致')
      const n=source.startsWith('作品')?note(ctx):undefined
      const word=direct?String(o.task.params.keyword||'指定名单'):n?.keyword??search(ctx).keyword
      if(source==='用户搜索') requireFact(search(ctx).tab==='user' && m.get('results')?.candidates?.some((r:any)=>(r.id??r)===target),'用户未在结果中核实')
      if(source==='作品作者') requireFact(n.author_id===target,'作品作者不符')
      const comment=source==='作品评论'
      if(comment) requireFact(commentId && n.comments?.some((r:Result)=>r.user_id===target && r.comment_id===commentId),'原评论与用户不符')
      const existing=await existingHome(ctx,target)
      if(existing)return existing
      if(o.write && mutualSkip(o) && ctx.localHistory?.(target)){
        m.set('failed:'+target,true)
        return {skipped:true,skipTarget:true,scope:'target',continueNext:true,code:'history',detail:'本机已有历史，跳过该用户'}
      }
      requireFact(!ctx.memory.has(reviewKey(target)),'本目标已有只读复核页，不能直接转为可写主页')
      const input=xhs?{target,direct,keyword:word,fromNote:n?.note_id}:comment?
        {target,keyword:word,note_id:n.note_id,label:n.label,comment_id:commentId}:
        {target,keyword:word,tab:'user',from:source==='用户搜索'?'search':'direct'}
      const attempt=()=>openPage(ctx,!xhs && comment?'open_comment_home':'open_home',input)
      const deferred=m.get('deferredHome')??new Map()
      const prior=deferred.get(target)
      if(prior && Date.now()<prior.until)return prior.result
      await trimHomes(ctx,target)
      let profile:Result|undefined
      for(let i=0;i<2;i++) {
        try {
          const r=await attempt()
          if(r.target!==target || !r.label) throw new ActionFailure('targetMismatch')
          profile=r
          break
        } catch(e) {
          if(e instanceof ActionFailure && ['restrictedTarget','targetPageMissing','targetHomeChanged','opsLimit','writesLimit','budgetExceeded','followProbeCapacity'].includes(e.code)) throw e
          if(closed(e) || ctx.order.deadline<=Date.now() || !(e instanceof ActionFailure)) throw e
          if(i===1){
            if(/^(technicalTimeout|spaceConnectionTimeout|timeout|NETWORK_?ERROR|ETIMEDOUT|ECONNRESET|network)$/i.test(e.code)){
              const reason='主页通信中断，先继续其他人，恢复后可只读重查 · '+e.code
              const result={skipped:true,deferred:true,continueNext:true,target,code:e.code,reason}
              deferred.set(target,{until:Date.now()+30000,result})
              m.set('deferredHome',deferred)
              await ctx.report({type:'progress',message:target+' · '+reason})
              return result
            }
            return skipUnavailable(ctx,'home',target,e.code)
          }
        }
      }
      requireFact(profile,'主页无法核实')
      m.delete('deferredHome')
      await ctx.report({type:'verified',kind:'home'})
      const state=relationLabel(profile)
      if(state && o.mutualHistory?.follow.includes(target)) await ctx.report({type:'relation',target,state,at:ctx.evidenceAt()})
      await ctx.report({type:'read',key:target,summary:'已核实目标主页'})
      const c=comment?n.comments.find((v:Result)=>v.comment_id===commentId):undefined
      const context=c?.text?{commentText:clean(c.text,4000),nickname:clean(c.nickname||profile.nickname),
        noteTitle:clean(n.title,500),dateText:clean(c.date,100)||undefined}:undefined
      m.set(homeKey(target),{...profile,commentId,context,args:{target,label:profile.label,keyword:word},source,noteId:n?.note_id})
      return profile
    }),
    leave_home:action('关闭本轮指定主页',{target:uid},async(ctx,{target})=>{
      identity(ctx)
      const recovered=await recoverOpening(ctx,target)
      if(recovered)return recovered
      const key=ctx.memory.has(homeKey(target))?homeKey(target):reviewKey(target)
      const h=ctx.memory.get(key)
      requireFact(h && h.target===target && h.label,'请先打开并核对目标主页')
      requireFact(!xhs || !h.reviewChatId && (key!==reviewKey(target) || !h.chatLabel),'先核实并关闭复核聊天页')
      requireFact(!(await ctx.status()).pending.some(p=>p.target===target),'待核实操作须保留现场')
      const r=await user(ctx,'leave_home',h.args)
      if(r.closed!==false && !r.skip) ctx.memory.delete(key)
      return r
    }),
    verify_follow:action('仅复核，不点击关注',{target:uid},async(ctx,{target})=>{
      const h=home(ctx,target)
      const r=await verify(ctx,h)
      requireFact(r.target===target,'回读归属不符')
      h.relation=r.after
      return r
    }),
    follow:action('按行业相关性自主判断后，单独新增关注并核实',{target:uid,reason},async(ctx,{target,reason})=>{
      if(mutualSkip(ctx.order) && ctx.memory.has('failed:'+target))
        return {skipped:true,skipTarget:true,scope:'target',continueNext:true,code:'alreadySkipped'}
      const h=home(ctx,target)
      const profile=clean(h.info??h.infoText,1000),region=clean(h.ip,100)
      requireFact(h.relation==='unfollowed' && !/谢绝私信|拒绝私信|请勿私信|勿扰|不互关/.test(h.nickname+profile),'非可新增关注对象')
      h.reason=reason
      const result=await ctx.write({...primary(h),relation:'unfollowed',action:'follow'},xhs?'mutual_user':'follow',
        xhs?{...h.args,step:'follow_home',tab:'user'}:h.args,async r=>{
          const proof=await followProof(target,r,async()=>{
            const check=await verify(ctx,h)
            if(check.target && check.target!==target) throw new ActionFailure('ownershipMismatch')
            return check
          },mutualRollbackEnabled(ctx.order))
          if(r.code) proof.detail=clean(r.code,80)+' · 同一主页只读复核 · '+proof.detail
          return {...proof,profile,region}
        })
      if(result.followRollbacks?.ended)return result
      if(result.result==='confirmed') h.relation='followed'
      if(result.result==='unknown') h.relation='unknown'
      if(result.result==='failed') { h.relation='failed';result.skipTarget=true }
      if(mutualSkip(ctx.order) && (['skipped','requested'].includes(result.result) ||
         result.result==='notSubmitted' && ['restrictedTarget','targetPageMissing','targetHomeChanged','followReverted','followUnverified'].includes(result.receipt?.code)))result.skipTarget=true
      if(result.result==='notSubmitted' && /^followProbe/.test(result.receipt?.code||'')) {
        result.skipTarget=true
        result.advice='未点击关注。核对独立复核页，关闭已处理且无草稿、无待办的本轮主页，保留所有未决现场。'
      }
      if(result.skipTarget && (result.result==='failed'||result.result==='unknown')) {
        result.advice='只跳过本目标，不补点、不发信。连续回退或未决不能推断账号受限，按 allowed 继续。'
      }
      await releaseSkipped(ctx,h,result)
      return result
    }),
    review_follow:action('只读核对本单 pending 的未决关注，按原 operationId 补证，绝不补点或发私信',
      {operationId:z.uuid()},async(ctx,{operationId})=>{
      identity(ctx)
      const item=(await ctx.status()).pending.find(p=>p.operationId===operationId && p.action==='follow' &&
        p.status==='unknown' && p.targetHold)
      requireFact(item,'本单没有可复核的未决关注')
      const {target}=item,keyword=item.keyword||'原关注只读复核'
      const h=ctx.memory.get(homeKey(target))
      const p=await reviewHome(ctx,target,operationId,keyword)
      requireFact(p.target===target && p.label,'无法核实原目标主页')
      const check=await user(ctx,'verify_follow',{target,label:p.label,keyword})
      requireFact(check.target===target,'回读归属不符')
      if(['followed','unfollowed','requested'].includes(check.after)) await ctx.report({type:'verified',kind:'home'})
      // 后续未关注不能证明原点击失败，不凭关系变化释放历史名额。
      if(check.after!=='followed') return {operationId,target,result:'unknown',skipTarget:true,detail:'保留原未决，禁止补点和私信'}
      const ack=await ctx.report({type:'proof',proof:{operationId,account:ctx.order.account.account,target,
        at:ctx.evidenceAt(),eventId:crypto.randomUUID(),result:'confirmed',relation:'followed',detail:'只读复核原目标主页已关注'}})
      if(ack.accepted==='confirmed' && h===p) h.relation='followed'
      return {operationId,target,result:ack.accepted,...(ack.accepted==='confirmed' && h!==p && {resumeHome:true,
        detail:'原操作已确认，处理首信前须用 resume_home 重新核实主页'})}
    }),
    review_message:action('仅复核本单 pending 中未决首信，续领可用。只读原会话，按原操作自动补证，绝不发送',
      {operationId:z.uuid()},async(ctx,{operationId})=>{
      identity(ctx)
      const pending=(await ctx.status()).pending.find(p=>p.operationId===operationId && p.action==='message' && p.status==='unknown')
      requireFact(pending && 'text' in pending && pending.text,'本单没有可复核的未决首信')
      const {target,text}=pending
      const keyword=pending.keyword||'原首信只读复核'
      // 不创建可写的 home 记录。续领无旧标签时，仅按中台绑定的对象恢复会话。
      const h=await reviewHome(ctx,target,operationId,keyword)
      requireFact(!h.reviewChatId || h.reviewChatId===operationId,'仅可用原操作复核该聊天页')
      delete h.reviewSnapshot
      delete h.reviewEmpty
      delete h.resolvedChatLabel
      if(h===ctx.memory.get(reviewKey(target))){
        if(h.relation!=='followed'){
          const relation=await verify(ctx,h)
          requireFact(relation.target===target,'原目标复核归属不符')
          h.relation=relation.after
        }
        requireFact(h.relation==='followed','无法核实原目标与关注关系')
        await ctx.report({type:'verified',kind:'home'})
      }
      const args={...h.args,chatLabel:h.chatLabel,reviewOnly:!!h.reviewOnly || !!h.reviewChatId}
      if(!h?.prepared && !args.chatLabel) {
        const view=await user(ctx,'open_chat',args)
        if(!xhs && h.reviewOnly && view.target===target && !view.opened && ['no_entry','chatNotStable'].includes(view.skip)){
          if(view.draft)h.draft=true
          return {operationId,target,result:'unknown',code:view.skip,detail:'会话暂不可核实，保留未决，禁止重发'}
        }
        if(xhs && view.target===target && !view.opened && ['editorUnavailable','chatIdentityUnknown'].includes(view.skip) &&
          /^p[1-9]\d*$/.test(view.chatLabel) && view.chatLabel!=='p1' && view.chatLabel!==h.label){
          requireFact(![...ctx.memory.values()].some(p=>p?.label===view.chatLabel || p?.chatLabel===view.chatLabel),
            '复核会话标签已被占用，保留现场')
          h.chatLabel=view.chatLabel
          h.reviewChatId=operationId
          return {operationId,target,result:'unknown',code:view.skip,detail:'保留原会话标签，仅用原操作编号只读重查，不重开或重发'}
        }
        requireFact(view.opened && view.target===target,'未能打开原会话')
        args.chatLabel=h.chatLabel=view.chatLabel
        h.prepared=true
      }
      const view=await user(ctx,'read_chat',args)
      if(xhs && view.target===target && view.skip==='chatNavigationPending'){
        trackChatNavigation(h,view)
        return {operationId,target,result:'unknown',code:view.skip,detail:'原聊天页正在恢复，保留标签和未决记录，仅可只读复核'}
      }
      if(view.skip==='chatNotOpen' && view.target===target && !view.draft && !h.draft && !h.ownDraft && !h.checkedDraft){
        delete h.prepared
        delete h.chatLabel
        delete h.reviewChatId
        await saveReviewView(ctx,h,view)
        return {operationId,target,result:'unknown',detail:'原会话已关闭，可仅用原操作编号再次只读复核，禁止重发'}
      }
      if(h===ctx.memory.get(reviewKey(target)))h.draft=!!view.draft
      if(h.reviewChatId && view.target===target && ['editorUnavailable','chatIdentityUnknown'].includes(view.skip))
        return {operationId,target,result:'unknown',code:view.skip,detail:'会话未核实，保留标签及原未决，禁止重发'}
      requireFact(!h.reviewChatId || view.chatLabel===h.chatLabel,'复核聊天页已变化，保留原未决')
      requireFact(view.target===target && (xhs?view.matched:view.identityVerified) && !view.draft,'原会话归属不符或仍有草稿')
      const refused=(m:Result)=>xhs?m.rejected==='recipientRejected':
        m.bubble===true && ['对方仅接收互关用户的私信','对方仅接收其关注用户的私信'].includes(m.rejected)
      const matches=(view.messages||[]).filter((m:Result)=>
        (xhs?m.mine===true && m.bubble===true:m.fromMe===true) && m.text===text &&
        ((!m.system && !m.notice) || m.bubble===true && refused(m)))
      const msg=matches.length===1?matches[0]:undefined
      await saveReviewView(ctx,h,view)
      const markResolved=()=>{
        if(xhs && h.reviewOnly && h===ctx.memory.get(reviewKey(target)) && h.chatLabel && h.chatLabel===view.chatLabel)
          h.resolvedChatLabel=h.chatLabel
      }
      const account=ctx.order.account.account
      if(msg && refused(msg)) {
        const ack=await ctx.report({type:'proof',proof:{operationId,account,target,at:ctx.evidenceAt(),eventId:crypto.randomUUID(),
          result:'failed',observed:'rejected',outgoing:true,text,noteId:pending.noteId,commentId:pending.commentId,
          ...(!xhs && {code:'recipientRejected'}),
          detail:xhs?'原会话唯一本方同文消息明确遭收件人或会话拒收，保留关注，不重发':'对方不接收陌生人私信，已跳过 · '+msg.rejected}})
        if(ack.accepted==='failed'||ack.accepted==='skipped')markResolved()
        return {operationId,target,result:ack.accepted,skipTarget:true,
          ...(ack.accepted==='skipped' && {skipped:true,continueNext:true,detail:'对方不接收陌生人私信，保留关注，不重发'})}
      }
      const [a,b,key,...rest]=String(msg?.id||'').split('.')
      const valid=xhs?key && !rest.length && ((a===account && b===target)||(b===account && a===target)):/^[1-9]\d*$/.test(msg?.id)
      if(!msg || msg.rejected || !valid) return {operationId,target,result:'unknown',detail:'原会话未取得唯一本方同文正式回执，保留未决，禁止重发'}
      const ack=await ctx.report({type:'proof',proof:{operationId,account,target,at:ctx.evidenceAt(),eventId:crypto.randomUUID(),
        result:'confirmed',receiptId:msg.id,outgoing:true,text,noteId:pending.noteId,commentId:pending.commentId,
        detail:'只读复核原会话、本方方向、原文及消息编号'}})
      if(ack.accepted==='confirmed')markResolved()
      return {operationId,target,result:ack.accepted}
    }),
    open_chat:action('在已关注的主页准备会话，只检查历史、草稿及编辑器',{target:uid},async(ctx,{target})=>{
      const h=home(ctx,target)
      const pending=(await ctx.status()).invitations.find(r=>r.target===target)
      requireFact(pending,'本单无待发首信')
      const r=await user(ctx,'open_chat',{...h.args,chatLabel:h.chatLabel})
      if(xhs && r.target===target && r.alreadyClosed)forgetMissingChat(h)
      if(r.target===target && r.chatLabel) h.chatLabel=r.chatLabel
      if(xhs)trackChatNavigation(h,r)
      if(mutualSkip(ctx.order) && r.target===target && !r.opened && !r.draft && !r.risk && !r.stop &&
        ['no_entry','alreadyAnswered','followReverted','followUnverified'].includes(r.skip)){
        await ctx.report({type:'skip',followId:pending.operationId,reason:'目标无可用首信入口或关系变化 · '+r.skip})
        const skipped={...r,result:'skipped',skipTarget:true,skipped:true,continueNext:true}
        await releaseSkipped(ctx,h,skipped)
        return skipped
      }
      if(r.opened && r.target===target) {
        h.prepared=true
        h.readOnly=!!r.readOnly
        if(xhs)h.draft=!!r.draft
      }
      return r
    }),
    read_chat:action('回读会话及本方消息，不触发发送',{target:uid},async(ctx,{target})=>{
      const h=home(ctx,target)
      delete h.inspection
      delete h.checkedDraft
      const result=await user(ctx,'read_chat',{...h.args,chatLabel:h.chatLabel,...(!xhs && {expectFollowed:h.relation==='followed'})})
      if(xhs)trackChatNavigation(h,result)
      if(result.target===target && (result.matched||result.identityVerified)) {
        if(xhs)h.draft=!!result.draft
        h.prepared=true
        h.readOnly=!!result.readOnly
        if(!result.draft || result.draft===h.ownDraft) {
          h.inspection=result.messages
          h.checkedDraft=result.draft
        }
      } else if(xhs && result.target===target && result.alreadyClosed)forgetMissingChat(h)
      else if(result.skip==='chatNotOpen') {
        delete h.prepared
        delete h.chatLabel
      }
      return result
    }),
    message:action('概括业务并邀请互关一下。纯系统提示须先 read_chat，再传 systemIds（本次全部消息 ID）及 reviewReason。未提交时才可复核。',{target:uid,
      systemIds:z.array(z.string().min(1).max(200)).min(1).optional(),reviewReason:reason.optional(),
      text:z.string().max(4000).optional(),rejected:reason.optional()},async(ctx,{target,text,rejected,systemIds,reviewReason})=>{
      const h=home(ctx,target)
      const pending=(await ctx.status()).invitations.find(r=>r.target===target)
      requireFact(pending && h.relation==='followed','须先核实本单新增关注和当前关系')
      requireFact(!h.lostDraft,'原聊天页已关闭且曾有草稿，仅可只读核实，禁止发送')
      requireFact(!h.chatNavigationPending,'聊天页导航中断，请只读核实原会话、目标与草稿，禁止直接发送')
      if(h.readOnly){
        const skip={target,skip:'chatReadOnly',skipTarget:true,detail:'会话仅可读取，未核实可编辑输入框，禁止发送'}
        if(!mutualSkip(ctx.order))return skip
        await ctx.report({type:'skip',followId:pending.operationId,reason:skip.detail})
        const result={...skip,result:'skipped',skipped:true,continueNext:true}
        await releaseSkipped(ctx,h,result)
        return result
      }
      const lim=ctx.order.policy!.limits
      const draft=text?.trim()
      if(rejected || !draft || draft.length>Math.min(300,lim.maxLength??300) || /[\r\n]/.test(draft) ||
        clean(draft,400)===clean(ctx.order.task.params.message,400) ||
        /https?:|www\.|微信|电话|手机号|加微|二维码|报价|折扣|优惠价|保收益|[0-9][\d -]{6,}|[¥￥]|私聊购买|加我|下单|QQ|vx\b|[a-z0-9-]+\.(com|cn|net|org|io)\b/i.test(draft) || lim.prohibited?.some(w=>draft.includes(w))) {
        await ctx.report({type:'draftRejected',followId:pending.operationId,reason:rejected||'首信未通过内容限制'})
        if(mutualSkip(ctx.order) && pending.rejectedDrafts){
          const result={result:'skipped',skipped:true,skipTarget:true,continueNext:true,regenerate:false}
          await releaseSkipped(ctx,h,result)
          return result
        }
        return {regenerate:!pending.rejectedDrafts,skipped:!!pending.rejectedDrafts}
      }
      if(systemIds) requireFact(reviewReason?.trim() && h.inspection,'需要 read_chat 现场证据及提示判断理由')
      const reviewed=systemIds?reviewedNotices(h.inspection,systemIds):undefined
      const resumeDraft=h.ownDraft===draft && h.checkedDraft===draft && !!h.inspection
      delete h.inspection
      delete h.checkedDraft
      if(reviewed) await ctx.report({type:'progress',message:'复核会话中 '+reviewed.length+' 条平台提示 · '+clean(reviewReason,160)})
      const data={...h.args,track:draft,reviewed,resumeDraft,prepared:h.prepared,chatLabel:h.chatLabel,...(xhs && {step:'message',tab:'user'})}
      const result=await ctx.write({...primary(h),reason:h.reason||'本单已验收关注的首信',action:'message',relation:'followed',text:draft},
        xhs?'mutual_user':'message',data,r=>({...messageProof(r,target,draft),noteId:h.noteId,commentId:h.commentId,
          ...(xhs && r.target===target && r.peerFollows===true && {peerFollows:true as const})}))
      if(result.receipt?.chatLabel) h.chatLabel=result.receipt.chatLabel
      if(xhs && result.result==='notSubmitted')trackChatNavigation(h,result.receipt)
      if(xhs && result.result==='notSubmitted' && result.receipt?.target===target && result.receipt.alreadyClosed)forgetMissingChat(h)
      if(result.result==='notSubmitted' && result.receipt?.code==='identityUncertain') h.ownDraft=draft
      else delete h.ownDraft
      if(mutualSkip(ctx.order) && result.result==='failed')result.skipTarget=true
      if(mutualSkip(ctx.order) && result.result==='notSubmitted' &&
          (result.skipTarget || ['history','no_entry','chatReadOnly','alreadyAnswered'].includes(result.receipt?.skip))){
        await ctx.report({type:'skip',followId:pending.operationId,reason:'当前目标不能发送首信，跳过且不重试'})
        result.skipTarget=true
        await releaseSkipped(ctx,h,result)
        return result
      }
      // 提交前拦截保留待办。只有智能体明确放弃或达到内容重写上限才登记跳过。
      if(result.result==='notSubmitted') {
        result.reviewFirst=true
        if(['followReverted','followUnverified'].includes(result.receipt?.code)) {
          const checked=await verify(ctx,h)
          requireFact(checked.target===target,'复核对象不一致')
          h.relation=checked.after
          result.relation=checked.after
          if(checked.after!=='followed') {
            if(checked.after==='unfollowed') await ctx.report({type:'relation',target,state:'lost',at:ctx.evidenceAt()})
            await ctx.report({type:'skip',followId:pending.operationId,reason:'首信提交前无法确认仍在关注，保留原关注记录，不补点'})
            result.skipTarget=true
          }
        }
      }
      await releaseSkipped(ctx,h,result)
      return result
    }),
  }
}
export const dyMutualActions:Actions={...mutual(false,dyRead,dyOpen),
  dismiss_inbox:action('只收起遮挡私信入口的纯消息列表，不操作会话。之后可重新核实入口',{target:uid},async(ctx,{target})=>{
    identity(ctx)
    const h=ctx.memory.get(homeKey(target)),status=await ctx.status()
    requireFact(h?.target===target && status.invitations.some(x=>x.target===target) &&
      !status.pending.some(x=>x.target===target),'仅限本单待办且可确认未提交的对象')
    const result=await ctx.read('dismiss_inbox',h.args)
    if(result.dismissed) {h.prepared=false;delete h.inspection}
    return result
  }),
}
const xhsUser:Advanced=(ctx,step,args)=>ctx.read('mutual_user',{...args,tab:'user',step})
export const xhsMutualActions:Actions={
  ...mutual(true,xhsUser,xhsUser),
  read_comments:action('读取已核实笔记的评论',{max:z.int().min(1).max(100).optional()},async(ctx,{max})=>{
    const n=ctx.memory.get('note')
    requireFact(n,'请先核实笔记')
    const r=await ctx.read('read_comments',{expectedNoteId:n.note_id,max:max??100})
    requireFact(r.note_id===n.note_id,'笔记已变化')
    n.comments=r.comments
    return r
  }),
  scroll_comments:action('滚动当前笔记的评论区',{},async ctx=>{
    const n=ctx.memory.get('note')
    requireFact(n,'请先核实笔记')
    return ctx.read('scroll_comments',{expectedNoteId:n.note_id})
  }),
  expand_replies:action('展开当前笔记已读取的回复',{commentId:uid},async(ctx,{commentId})=>{
    const n=ctx.memory.get('note')
    requireFact(n?.comments?.some((r:Result)=>r.comment_id===commentId),'请先核实评论')
    return ctx.read('expand_replies',{expectedNoteId:n.note_id,comment_id:commentId})
  }),
  close_chat:action('核实并关闭独立聊天页，保留主页',{target:uid},async(ctx,{target})=>{
    identity(ctx)
    const h=ctx.memory.get(homeKey(target))??ctx.memory.get(reviewKey(target))
    requireFact(h?.chatLabel,'没有可关闭的已核实聊天页')
    requireFact(!(await ctx.status()).pending.some(p=>p.target===target &&
      !(h.reviewChatId && h.reviewChatId===p.operationId && p.action==='message' && p.status==='unknown')),
      '待核实操作须保留现场')
    const resolved=h===ctx.memory.get(reviewKey(target)) && h.reviewOnly && h.resolvedChatLabel===h.chatLabel
    const r=await xhsUser(ctx,'close_chat',{...h.args,chatLabel:h.chatLabel,reviewOnly:resolved||!!h.reviewChatId,reviewResolved:resolved})
    trackChatNavigation(h,r)
    if(r.alreadyClosed && r.target===target){forgetMissingChat(h);return r}
    if(r.closed) {
      delete h.reviewChatId
      delete h.resolvedChatLabel
      delete h.chatLabel
      delete h.inspection
      delete h.ownDraft
      delete h.prepared
      delete h.readOnly
    }
    return r
  }),
}
