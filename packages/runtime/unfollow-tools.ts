import { z } from 'zod'
import { requireFact } from '../core/operations.ts'
import { ActionFailure } from './ego.ts'
import { action, type Actions } from './task-tools.ts'

const target = z.string().regex(/^[\w-]{1,120}$/)
const label = z.enum(['已关注','互相关注','相互关注','朋友','关注','+关注','回关','已请求','未知'])

export function unfollowActions(): Actions {
  return {
    check: action('核对本轮账号、主页和关注总数，返回到期名单。', {}, async ctx => {
      ctx.memory.delete('owner')
      ctx.memory.delete('target')
      const result=await ctx.read('check')
      requireFact(result.ok && result.identity===ctx.order.account.account,'未核实取关账号')
      const count=z.int().nonnegative().parse(result.count)
      const status=await ctx.status()
      requireFact(!status.control && status.status==='running','本轮已暂停或结束')
      const ack=status.unfollowBatch?status:await ctx.report({type:'unfollowCount',stage:'before',count})
      ctx.memory.set('owner',result.identity)
      return {ok:true,identity:result.identity,count,batch:ack.unfollowBatch,targets:ack.unfollowTargets,
        limit:ctx.order.task.limit,write:ctx.order.write}
    }),
    inspect_home: action('从本单到期名单选择一个用户 ID，核实主页关系。', {target}, async (ctx,args) => {
      const status = await ctx.status()
      const candidate = status.unfollowTargets?.find(r=>r.target===args.target)
      requireFact(ctx.memory.get('owner')===ctx.order.account.account && candidate && status.unfollowBatch &&
        status.unfollowBatch.after===undefined,'请先 check 并按本轮到期名单核实')
      requireFact(ctx.order.write ? status.allowed.includes('unfollow') : status.goal.remaining>0,'已达本轮上限')
      ctx.memory.delete('target')
      let value:z.infer<typeof label>='未知'
      let page:string|undefined
      try {
        const profile=await ctx.read('inspect_home',args)
        if(profile.target===args.target && profile.label) {
          value=label.safeParse(profile.followLabel).data??'未知'
          page=profile.label
        }
      } catch(e) {
        if(!(e instanceof ActionFailure) || !['targetHomeChanged','targetPageMissing','restrictedTarget','profileUnavailable'].includes(e.code)) throw e
      }
      await ctx.report({type:'unfollowRead',target:args.target,label:value})
      const eligible=value==='已关注'
      if(eligible && ctx.order.write) ctx.memory.set('target',{...candidate,page})
      return {target:args.target,followLabel:value,eligible,skipTarget:!eligible,followedAt:candidate.followedAt}
    }),
    unfollow: action('只对刚核实的单向关注点击一次，回读当前按钮。结果不明跳过该人。', {target}, async (ctx,args) => {
      const candidate=ctx.memory.get('target')
      requireFact(candidate?.target===args.target && candidate.page,'请先核实本轮当前目标的单向关注')
      ctx.memory.delete('target')
      return ctx.write({target:args.target,action:'unfollow',followId:candidate.followId,relation:'followed',
        followLabel:'已关注',reason:'到期单向关注'},'unfollow',{target:args.target,label:candidate.page}, raw=>{
        if(raw.target===args.target && raw.before==='已关注' && raw.after==='unfollowed' &&
          ['关注','+关注','回关'].includes(raw.followLabel)) {
          return {result:'confirmed',relation:'unfollowed',followLabel:raw.followLabel,
            detail:'主页按钮 已关注 → '+raw.followLabel}
        }
        return {result:'unknown',detail:'点击后关系未确认，跳过并保留保护'}
      })
    }),
    reconcile: action('结束本轮操作，重新读取本人关注总数。finish 时自动执行一次。', {}, async ctx => {
      const status=await ctx.status()
      const batch=status.unfollowBatch
      requireFact(ctx.memory.get('owner')===ctx.order.account.account && batch && !status.stats.uncertain,'请先核对账号和在途操作')
      if(batch.after!==undefined) return {before:batch.before,after:batch.after,stats:status.stats}
      ctx.memory.delete('target')
      const result=await ctx.read('reconcile')
      const count=z.int().nonnegative().parse(result.count)
      const ack=await ctx.report({type:'unfollowCount',stage:'after',count})
      return {before:batch.before,after:count,netDecrease:batch.before-count,stats:ack.stats}
    }),
  }
}
