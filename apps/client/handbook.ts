import { commitFile } from '../../packages/runtime/atomic.ts'
import { policyHash } from '../../packages/core/policy.ts'
import { canonicalJson } from '../../packages/core/runbook.ts'
import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { externalTender, isDyCommentTask, orderGoal, templates, type Order } from '../../packages/core/model.ts'

// 生产版随 client.cjs 一起校验。开发和测试直接读取仓库中同一份规范。
declare const BEACON_GUIDES: Record<string, string>
declare const BEACON_EXECUTION_SKILL:string
const guide = (name: string) => typeof BEACON_GUIDES !== 'undefined'
  ? BEACON_GUIDES[name] : readFileSync(join('docs', 'operations', name), 'utf8')
const digest = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')
export function saveText(dir: string, name: string, text: string) {
  const path = join(dir, name), temp = path + '.' + randomUUID() + '.tmp'
  writeFileSync(temp, text, { mode: 0o600, flag: 'wx', flush: true })
  commitFile(temp, path)
}
export function checkedText(dir: string, name: string, expected: string) {
  const path = join(dir, name), stat = lstatSync(path)
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 16 * 1024 * 1024) throw Error('任务资料已变化')
  const bytes = readFileSync(path)
  if (digest(bytes) !== expected) throw Error('任务资料已变化，请核对原始文件')
  return bytes.toString('utf8')
}

/** 只提取适用的操作规范。历史版流程和任务判断提示不追加到新手册。 */
function section(file:string,from:string,to:string) {
  const raw=guide(file)
  const i=raw.indexOf(from), j=raw.indexOf(to,i+from.length)
  if(i<0 || j<=i) throw Error('缺少 EGO 操作规范，请核对组件版本')
  return raw.slice(i,j).trim()
}

export function writeHandbook(dir:string, order:Order, version:string) {
  const {task,account,policy}=order
  const a=order.attempts.at(-1)!
  const files:Record<string,string>={}
  if(!policy) {
    // 初次投递只表示收单。领取会重新生成并校验全部资料。
    files['执行手册.md']='# '+task.name+'\n\n尚未领取。请领取后核对本轮执行规范和授权资料，当前不得操作。'
  } else {
    if(policyHash(policy)!==policy.hash || a.policyHash!==policy.hash ||
       policy.kind!==task.kind || policy.taskVersion!==task.version || policy.projectId!==order.project.id)
      throw Error('本轮规范校验失败')
    const goal=orderGoal(order)
    files['policy.json']=canonicalJson(policy)
    files['SKILL.md']=typeof BEACON_EXECUTION_SKILL!=='undefined'?BEACON_EXECUTION_SKILL:
      readFileSync('apps/web/public/skills/beacon-execution/SKILL.md','utf8')
    files['执行手册.md']=[
      policy.guide,
      '## 本轮范围',
      order.project.name+'　'+templates[task.kind].name+'　'+order.id+' / '+a.id,
      externalTender(task)?'仅调查公开资料，按指定范围回传公告明细及覆盖依据。':
        account.platform+'　'+account.account+'　Profile '+account.profile+
        '　目标 '+(task.kind==='dy_inbox'?'巡检一次':goal.metric)+'　已验收 '+goal.completed+'　剩余 '+goal.remaining,
      ...(task.kind==='xhs_leads'||task.kind==='xhs_comment_dm'?[
        '## 小红书评论区获客 v2.0',
        ...(policy.xhsOutreach ? ['从 task.json 或 beacon_task_context 核对本方业务资料与 xhsReplies。参考话术不作事实凭证。'+
          (!order.write?'仅预演，不实发。':(task.kind==='xhs_leads'?'comment 传 text 和 review。':'follow 先传 draft 和 review，message 再传最终 text 和 review。')+
          'review 包含 need（原评片段）、offer（项目业务资料和正文共有的业务短语）、next（正文中的站内邀请）。不适合就跳过。')] : []),
        '以冻结规范与明确筛选要求为准。区分具有采购、使用需求的企业买家与同行招揽。搜索词未限定时自主选择，按上下文判断意向和调查深度，不暂存候选。页面变化可重读或调整方向。详情未关时返回 searchDetailOpen，安全时 close_note 后重读卡片。',
        !order.write?'只读预演。按实际阅读笔记计量，不输入、不提交、不登记实发处理状态。':
          (task.kind==='xhs_leads'?'仅在原评论下现场生成回复。保护同项目原评及同篇同一用户。review_comment 按原操作只读核实。':
            '只向本单确认新增关注的同一评论作者发送首信。未决用 review_follow 或 review_message 按原 operationId 核实，不再提交。已有历史或草稿时跳过并说明理由。')+
          '单篇上限 '+(policy.limits.maxPerWork??3)+'。仅按确认联系计入人数。按需用 processed 明确 done、empty、partial 或 technical，可用 excluded 填本篇累计分类数。保留未决、草稿和风险现场。用 progress 汇报，未达标 finish 默认只交班，主动按实结束用 roundOnly=false。'
      ]:[]),
      ...(isDyCommentTask(task.kind)?[
        '## 抖音评论区获客 v2.0',
        !order.write?'只读预演。阅读作品计量，不登记实发作品或保存联系对象。':
          (task.kind==='dy_comment'?(policy.content==='pool'?'仅本历史单沿用原授权编号。':'定向留言。结合项目资料、作品和评论上下文现场生成，comment 传 text，禁止私信。'):'评论私信。按原评论上下文生成首信，禁止公开回复。')+
          '不关注。每个作品本渠道最多 '+(policy.limits.maxPerWork??task.params.perNoteLimit??(task.kind==='dy_comment_dm'?10:3))+' 条，待核实占用额度。',
        'Agent 决定检索方向、调查深度、客户匹配与何时收尾。重复页面异常只提示排查，不按次数终止。对方账号限制只跳过对象。本方或归属不明的风险、验证、接管、停单指令和授权过期须停写。',
        '有可用额度时自主调整策略继续，过程用 progress。达标后 finish。未达标结束本轮用 roundOnly=true，明确提前结束渠道才用 roundOnly=false。仅正常收尾、无未决且原授权仍有效时才交接下一渠道。临时技术中断用 interrupt 的 temporary，恢复后核对身份、未决和余量。',
        '当前单只执行本渠道。同一项目跨账号和作品每人可留言、私信各一次。企业买方身份可作为潜在需求依据，按项目资料及获准范围自主沟通。不要编造事实或作未授权承诺。',
        'search 或 list_notes 查看作品进度。read_comments 核实评论上下文和保护标记。用 list_pages 查看现场，open_note 切回原作品。'+
          (order.write?'按需用 processed 报告 done、empty、partial 或 technical。可用 excluded 报告作品累计排除分类人数，不暂存候选。未决保留现场，不重发。':'不使用 processed。')
      ]:[]),
      '授权窗口 '+new Date(order.start).toISOString()+' 至 '+new Date(order.deadline).toISOString(),
      '组件 '+version+'　快照 '+policy.hash,
      ...policy.sources.map(row=>row.title+' v'+row.version+'　'+row.hash),
      '本轮仅使用已授权的工具和资料。进度由中台按验收明细计算，结束一轮不会自动扩展授权或重发。'
    ].join('\n\n')
    if(task.kind!=='tender_research') {
      files['ego-operation-guide.md']=[
        section('ego-operation-guide.md','## 通用动作与回读','提交结果不明时'),
        '所有操作遵守本机 EGO 标准组件规定的动作间隔。发生技术异常时先核实是否已提交。只能补传结果，禁止重复提交。',
        section('ego-operation-guide.md','## 停止与交接','## 站点与实现参考'),
        ...(account.platform==='小红书'?[section('xiaohongshu-human-ops.md','## 节奏与输入参考','## 参数和调用位置')]:[])
      ].join('\n\n')
    }
  }
  return Object.fromEntries(Object.entries(files).map(([name,value])=>{
    saveText(dir,name,value)
    return [name,digest(value)]
  }))
}
