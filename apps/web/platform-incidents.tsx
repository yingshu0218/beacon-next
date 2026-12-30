import { useRef, useState } from 'react'
import type { Order } from '../../packages/core/model'
import { evidenceBinding, type Incident, type EvidencePage } from '../../packages/core/platform-evidence'
import { api } from './api'

const labels:Record<string,string>={
  open_note:'打开作品',read_comments:'读取评论',expand_replies:'展开回复',reply_comment:'回复评论',scroll_comments:'滚动评论',close_note:'关闭作品',sort_notes:'排序',
  open_form:'打开岗位表单',listing:'岗位列表',fill:'填写字段',verify_form:'核对岗位',publish:'发布岗位',company:'新增企业',
  quota:'查询额度',open:'打开详情',greetById:'开聊',followUp:'补充沟通',close:'关闭详情',list:'会话列表',more:'加载会话',read:'读取会话',send:'发送回复',
  'tender.search':'中台检索','tender.interval':'检索间隔','tender.reference':'读取关联原文',
  'tender.setup':'准备研判','tender.decide':'模型研判','tender.cached':'读取原文缓存','tender.read':'读取公告','tender.related':'关联公告',
  'tender.validate':'核验依据','tender.assemble':'整理线索','tender.report':'提交结果','tender.claim':'领取公告','tender.status':'查询进度',
  'tender.progress':'回传进度','tender.interrupt':'中断研判','tender.finish':'结束研判',
  platformVerification:'安全验证',platformLogin:'登录提示',rateLimit:'操作频繁',popupFailed:'弹窗关闭失败',
  REJECTED:'审核未通过',unknownSubmission:'提交状态待核对',tenderIncomplete:'关联资料不完整',tenderFailed:'公告处理失败',
  tenderInterrupted:'公告处理中断',toolInterrupted:'工具调用中断',actionFailed:'操作失败',
  restrictedSelf:'提示指向当前账号，需官方核实',restrictedTarget:'提示指向对方',restrictedUnknown:'限制提示归属待核实',
  greetingLimit:'当日打招呼人数已达上限',recipientRejected:'本条私信未送达',
  targetPageMissing:'单个目标标签已消失',
  profileLoadFailed:'新目标主页未加载',
  unverifiedText:'仅有文字线索，未确认限制',followReverted:'关注关系回退',followUnverified:'关注关系未核实',
  submitUnconfirmed:'提交结果待核实',captureUnavailable:'无法采集现场',interrupted:'执行中断',
  unfollow:'取消关注',inspect_home:'核实主页',reconcile:'核对关注总数',
  check:'身份核验',follow:'关注',follow_home:'关注',message:'首信',open_chat:'打开会话',read_chat:'回读会话',
  open_home:'打开主页',observe:'观察',verify_follow:'关注复核',profile:'主页',search:'搜索',chat:'会话',detail:'作品',other:'其他页面',
  dialog:'弹窗',toast:'浮层提示',none:'无',restriction:'账号限制',verification:'验证',login:'登录',rate:'频率限制',
  followed:'已关注',unfollowed:'未关注',unknown:'关系未知',navigation:'页面已切换',capture:'截图失败',size:'图片超限',encryption:'加密失败',
}
const label=(key:string)=>Object.hasOwn(labels,key)?labels[key]:key
const time=(n:number)=>new Date(n+28800000).toISOString().slice(0,23).replace('T',' ')
type Photos=Partial<Record<'before'|'after',string>>

export async function openPhotos(row:Incident,sealed:string,code:string):Promise<Photos>{
  const bytes=(s:string)=>Uint8Array.from(atob(s),c=>c.charCodeAt(0))
  const data=bytes(sealed)
  const key=await crypto.subtle.importKey('raw',bytes(code.trim()),'AES-GCM',false,['decrypt'])
  const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:data.slice(0,12),
    additionalData:new TextEncoder().encode(evidenceBinding(row))},key,data.slice(12))
  const photos=JSON.parse(new TextDecoder().decode(plain))
  for(const side of row.images) if(typeof photos[side]!=='string' || !photos[side].startsWith('/9j/')) throw Error('图片不可用')
  return photos
}
export function compareViews(row:Incident) {
  const {before:a,after:b}=row
  if(row.stage==='unavailable') return '未取得受管页面现场，仅有异常记录'
  if(row.stage==='before') return '操作前已出现，已拦截'
  if(!a || !b) return '对比证据不完整'
  if(!row.samePage || a.label!==b.label || a.route!==b.route) return '页面已变化，不能直接归因'
  const changes=[]
  if(a.restriction!==b.restriction) changes.push(b.restriction?'新增或变化的限制提示':'限制提示消失')
  if(a.notice!==b.notice && !a.restriction && !b.restriction) changes.push('提示 '+label(a.notice)+' → '+label(b.notice))
  if(a.popup!==b.popup) changes.push(label(a.popup)+' → '+label(b.popup))
  if(a.relation!==b.relation) changes.push(label(a.relation)+' → '+label(b.relation))
  if(a.editor!==b.editor) changes.push(b.editor?'编辑框出现':'编辑框消失')
  if(a.hint!==b.hint) changes.push(b.hint?'出现文字线索':'文字线索消失')
  return changes.join(' · ') || '已记录的页面状态未变化'
}
export function PlatformIncidents({order}:{order:Order}) {
  const [rows,set]=useState<Incident[]>(),[before,more]=useState<number>()
  const [busy,working]=useState(false),[error,fail]=useState('')
  const [opened,show]=useState<{call:string,photos:Photos}>()
  const secret=useRef<HTMLInputElement>(null)
  async function load(cursor?:number) {
    working(true)
    fail('')
    try {
      const data:EvidencePage=await api('orders/incidents',{id:order.id,before:cursor})
      set(old=>cursor?[...(old||[]),...data.rows]:data.rows)
      more(data.before)
      if(!cursor)show(undefined)
    }catch(e){fail((e as Error).message)}
    finally{working(false)}
  }
  async function unlock(row:Incident) {
    const key=secret.current?.value
    if(!key){secret.current?.focus();fail('请先粘贴该执行设备上的查看码');return}
    working(true)
    fail('')
    try{
      const {sealed}=await api<{sealed:string}>('orders/incident-photos',{id:order.id,attempt:row.attempt,call:row.call})
      show({call:row.call,photos:await openPhotos(row,sealed,key)})
    }catch{fail('无法打开截图，请核对执行设备、执行单和查看码')}
    finally{working(false)}
  }
  return <section className="box pad stack">
    <div className="bar"><h2>平台异常与截图</h2>
      <button disabled={busy} onClick={()=>load()}>{busy?'读取中…':rows?'刷新异常':'查看异常'}</button></div>
    {order.task.kind==='tender_research' && <small>公告研判没有受管浏览器页面，异常仅记录时间、步骤和原因。</small>}
    {error && <p role="alert" className="warn">{error}</p>}
    {rows && !rows.length && <small>暂无异常证据回传。旧版执行单无法补拍。</small>}
    {!!rows?.length && <>
      {rows.some(row=>row.images.length>0) && <><small>北京时间。提示归属仅供复核，不能据此认定账号封禁。截图仅在此页面解密。</small>
      <details><summary>获取截图查看码</summary><p>在执行电脑的 Beacon 客户端打开「本机日志 → 异常截图查看码」，输入执行单编号 <code>{order.id}</code> 并复制查看码。</p></details>
      <div className="bar"><input ref={secret} type="password" autoComplete="off" placeholder="粘贴截图查看码" aria-label="截图查看码"/>
        <button disabled={busy} onClick={()=>{show(undefined);fail('');if(secret.current)secret.current.value=''}}>清除查看码并锁定</button></div></>}
      {rows.map(row=><details key={row.attempt+row.call}>
        <summary>{time(row.at)} · {label(row.op)} · {label(row.code)} · {row.images.length} 张截图</summary>
        <p>{compareViews(row)}</p>
        <small>{row.attempt===order.id?'中台检索':'第 '+(order.attempts.find(a=>a.id===row.attempt)?.manual?.number??'–')+' 轮'} · 调用 {row.call} · {row.code}</small>
        {row.images.length>0 && opened?.call!==row.call && <p><button disabled={busy} onClick={()=>unlock(row)}>解锁本次截图</button></p>}
        {row.stage!=='unavailable' && <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,260px),1fr))',gap:12}}>
          {(['before','after'] as const).map(side=>{
            if(side==='after' && row.stage==='before')return null
            const view=row[side],photo=opened?.call===row.call && opened.photos[side]
            const title=side==='before'?'操作前':row.stage==='closing'?'关页前':'操作后'
            return <section className="stack" key={side}><strong>{title}</strong>
              {view?<><small>{time(view.at)} · {view.label} · {label(view.route)}{order.task.kind.endsWith('_mutual')?' · '+label(view.relation):''}</small>
                <small>可见弹窗 {label(view.popup)} · 提示 {label(view.notice)} · 编辑框{view.editor?'可见':'不可见'}</small>
                {view.hint&&<small>有正文线索，未核实可见限制弹窗</small>}
                {photo?<a href={'data:image/jpeg;base64,'+photo} download={row.call+'-'+side+'.jpg'}>
                  <img style={{width:'100%'}} alt={title+'截图，点击保存'} src={'data:image/jpeg;base64,'+photo}/></a>:
                  <small>{view.missing?label(view.missing):row.images.includes(side)?'截图已加密':'无截图'}</small>}</>:<small>未取得页面证据</small>}
            </section>
          })}
        </div>}
      </details>)}
      {before && <button disabled={busy} onClick={()=>load(before)}>加载更早的异常</button>}
    </>}
  </section>
}
