import { commitFile } from '../../packages/runtime/atomic.ts'
import { policyHash } from '../../packages/core/policy.ts'
import { canonicalJson } from '../../packages/core/runbook.ts'
import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { externalTender, orderGoal, templates, type Order } from '../../packages/core/model.ts'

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
        '　目标 '+goal.metric+'　已验收 '+goal.completed+'　剩余 '+goal.remaining,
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
