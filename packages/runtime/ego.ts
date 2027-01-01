import { localEvidence, type LocalEvidence, type Incident } from '../core/platform-evidence.ts'
import { parseSteps, type TimingBatch } from '../core/step-times.ts'
import { spawn } from 'node:child_process'
import { mkdir, readFile, writeFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import { assertRunnableCommand, egoLaunchEnv, resolveEgoCommand } from './paths.ts'
import type { Workspace } from '../core/workspace.ts'
import { monitoredKind, handlesOnWork, isCommentOutreach, isCommentTask, isDyCommentTask, usesXhsFlow, replyPool, dyPerWorkDefault, type Order } from '../core/model.ts'
export const digest = (s: string) => createHash('sha256').update(s).digest('hex')

// 只有明确标记为提交前且无相反证据，才解除未决保护。
export function notSubmitted(r: Result) {
  return r.beforeSubmit === true && !r.posted && !r.our_comment_id && !r.sent && !r.message_id && !r.uncertain && !r.needs_check &&
    !r.mayHaveSubmitted && r.followUp?.code !== 'unconfirmed' && r.code !== 'submitUnconfirmed'
}

export class ScrollFailure extends Error {
  constructor(readonly code: string, detail = '') {
    super(code + (detail ? ' · ' + detail : '') + '，请人工核对')
  }
}

// 动作本身没有完成，但结果不会把它当作一次成功的业务提交。调用方可以按错误码决定是否
// 让手动 Agent 重试；账号、风控、授权或提交未确认等不可逆状态不在此列。
export class ActionFailure extends Error {
  retainedNote?:{id:string,label:string}
  retainedHome?:{target:string,label:string}
  constructor(readonly code: string, message = code + '，请人工核对', readonly beforeSubmit = false, readonly chatLabel?:string) {
    super(message)
    this.name = 'ActionFailure'
  }
}
export function renderScreeningScript(
  source: string,
  workspace: string,
  op: object,
  scripts: string,
  state: string,
) {
  const vars: Record<string, unknown> = {
    WORKSPACE: workspace,
    STATE: state,
    SCRIPTS_URL: pathToFileURL(scripts).href,
    OP: op,
    SPEC: op,
  }
  // 每处替换只发生一次，职位正文和用户数据中的占位符始终是纯数据。
  return source.replace(/["']__BEACON_(WORKSPACE|STATE|SCRIPTS_URL)__["']|__BEACON_(OP|SPEC)__/g, (_, a, b) =>
    JSON.stringify(vars[a || b]),
  )
}
export type Result = Record<string, any>
export type Tool = (op: string, params?: Record<string, unknown>) => Promise<Result>
// 只取动作明确返回的错误字段，不把执行器进程输出、连接参数和浏览器会话一起上传。
export function actionErrorDetail(result: Result) {
  const parts: string[] = []
  for (const key of ['message', 'reason', 'detail', 'risk', 'toast'] as const) {
    const value = result[key]
    if (typeof value === 'string' && value.trim()) parts.push(key + '=' + value)
  }
  if (typeof result.canceled === 'boolean') parts.push(result.canceled ? '已确认取消' : '取消未确认')
  if (result.stop) parts.push('已触发停止条件')
  return parts.join(' · ').slice(0, 4096)
}
// 部分 ego lite 版本将 console.log 路由到 stderr，尾部还可能追加版本或空间提示。
// 只接受完整的顶层 JSON 对象，不把诊断输出、网页原文或其他进程日志传回中台。
export function resultFrom(stdout: string, stderr: string): Result | undefined {
  for (const stream of [stdout, stderr]) {
    const lines = stream.trim().split(/\r?\n/)
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i].startsWith('{')) continue
      let next = i
      while (next < lines.length && !lines[next].endsWith('}')) next++
      for (let j = next; j < lines.length; j++) {
        if (j > i && !lines[j].startsWith('}')) continue
        try {
          const value = JSON.parse(lines.slice(i, j + 1).join('\n'))
          if (value && typeof value === 'object' && !Array.isArray(value)) return value
        } catch {}
      }
    }
  }
}
// 互关和评论私信共用。技术开销与组件报告的拟人等待分别计时，不能延长授权、外层调用或取消信号。
export function mutualBudget(technicalMs:number, waits:string, elapsed:number, hardLimit:number) {
  const pacing=waits.split('\n').reduce((sum,value)=>{
    const ms=Number(value)
    return sum+(Number.isInteger(ms)&&ms>0&&ms<=300000?ms:0)
  },0)
  return Math.min(hardLimit,technicalMs+pacing)-elapsed
}

export function invokeEgo(
  source: string,
  work: string,
  signal: AbortSignal,
  executable?: string,
  timeout = 240000,
  budget?: {file:string;deadline:number},
): Promise<Result> {
  const command = assertRunnableCommand(resolveEgoCommand(executable))
  return new Promise((resolve, reject) => {
    let stdout = '',
      stderr = '',
      tooLarge = false
    const start=Date.now()
    const controller=new AbortController()
    const hardLimit=budget?Math.min(660000,budget.deadline-start):timeout
    let timer:ReturnType<typeof setTimeout>
    let ended=false
    const arm=(ms:number)=>{
      timer=setTimeout(async()=>{
        const waits=budget?await readFile(budget.file,'utf8').catch(()=>''):''
        if(ended) return
        const left=mutualBudget(timeout,waits,Date.now()-start,hardLimit)
        if(left>0) arm(left)
        else controller.abort()
      },Math.max(1,ms))
      timer.unref()
    }
    const child = spawn(command, ['nodejs'], {
      env: egoLaunchEnv(),
      cwd: work,
      windowsHide: true,
      signal: AbortSignal.any([signal, budget ? controller.signal : AbortSignal.timeout(timeout)]),
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    if(budget) arm(Math.min(timeout,hardLimit))
    child.once('close',()=>{ended=true;clearTimeout(timer)})
    for (const stream of [child.stdout, child.stderr])
      stream.setEncoding('utf8').on('data', (chunk) => {
        if (stream === child.stdout) stdout += chunk
        else stderr += chunk
        if (stdout.length + stderr.length > 4_000_000) {
          tooLarge = true
          child.kill()
        }
      })
    child.on('error', () => reject(budget && controller.signal.aborted ?
      new ActionFailure('technicalTimeout','EGO 技术等待或执行窗口已到，先核实现场及操作回执，禁止盲目重试') :
      new ActionFailure('executorError', 'Ego 运行中断，请检查客户端与浏览器')))
    child.stdin.on('error', () => {})
    child.stdin.end(source + '\n')
    child.on('close', (code) => {
      const output = code === 0 && !tooLarge && resultFrom(stdout, stderr)
      if (output) return resolve(output)
      reject(new ActionFailure('executorError', 'Ego 没有返回有效结果，请检查页面和运行日志'))
    })
  })
}
const xhsCommentOps = ['check', 'search', 'sort_notes', 'list_notes', 'scroll_results', 'open_note', 'read_comments',
  'expand_replies', 'scroll_comments', 'close_note', 'end']
const unfollowOps=['check','inspect_home','unfollow','reconcile','end']
const ops: Record<string, string[]> = {
  xhs_unfollow:unfollowOps, dy_unfollow:unfollowOps,
  xhs_leads: [...xhsCommentOps, 'reply_comment','review_comment'],
  xhs_comment_dm: [...xhsCommentOps, 'inspect_comment_user','dm_comment_user'],
  xhs_mutual: [...xhsCommentOps, 'mutual_user'],
  dy_comment: ['check', 'search', 'list_notes', 'scroll_results', 'open_note', 'read_comments',
    'expand_replies', 'scroll_comments', 'reply_comment', 'close_note', 'end'],
  dy_comment_dm: ['check', 'search', 'list_notes', 'scroll_results', 'open_note', 'read_comments',
    'expand_replies', 'scroll_comments', 'inspect_comment_user','dm_comment_user', 'close_note', 'end'],
  dy_leads: ['check','search','list_notes','scroll_results','open_note','read_comments','scroll_comments','expand_replies','close_note','end'],
  dy_inbox: ['check','inspect_inbox','inspect_replies','end'],
  dy_mutual: ['check', 'search', 'scan', 'scroll_results', 'open_home', 'open_note', 'open_comment_home',
    'close_note', 'leave_home', 'follow', 'verify_follow','open_chat','read_chat','dismiss_inbox', 'message', 'end'],
  post: ['open_form','fill','verify_form','company','publish','listing','end'],
  screen: ['quota', 'scan','open','read','close', 'greetById','followUp', 'end'],
  chat: ['list', 'open', 'send', 'end'],
}
export const writeOps = new Set(['unfollow','reply_comment', 'dm_comment_user', 'message', 'follow', 'greetById', 'send','publish','company','followUp'])
export async function createTool(
  o: Order,
  base: string,
  scripts: string,
  signal: AbortSignal,
  executable?: string,
  workspace?: Workspace,
  liepinIdentity?: string,
  timings?: (batch:TimingBatch)=>void,
  evidence?: (info:Pick<Incident,'id'|'attempt'|'call'|'op'|'at'>,event:LocalEvidence)=>void,
): Promise<Tool> {
  const attempt = o.attempts.at(-1)!.id
  // 浏览器中间文件按尝试隔离。所有 Agent 的工作目录和共享路径保持一致。
  const work = workspace?.runDir ?? join(base, 'work', attempt),
    state = join(base, 'accounts', digest(o.account.platform + ':' + o.account.account))
  const content = join(state, 'content')
  const kind = o.task.kind,
    p = o.task.params
  const cleanup = kind==='dy_unfollow'||kind==='xhs_unfollow'
  const file = cleanup?'unfollow':kind.startsWith('xhs') ? 'xhs' : kind.startsWith('dy') ? 'dy' : kind === 'post' ? 'publish' : kind
  const source = await readFile(join(scripts, file + '-flow.js'), 'utf8')
  await Promise.all(
    [work, content, join(state, 'ledger'), join(state, 'scans'), join(work, 'data', 'screening')].map((dir) =>
      mkdir(dir, { recursive: true, mode: 0o700 }),
    ),
  )
  if (kind === 'screen')
    await writeFile(join(content, 'screening.job-companies.json'), JSON.stringify({ jobs: p.companies || {} }))
  if (kind === 'chat') {
    await writeFile(join(content, 'chat.jobs.json'), JSON.stringify({ jobs: p.jobs || {} }))
    await writeFile(join(content, 'chat.reply-templates.json'), JSON.stringify({ templates: { reply: p.reply } }))
  }
  const ledgerFile = join(state, 'ledger', 'xiaohongshu.json')
  const runState = isCommentTask(kind) || kind === 'xhs_mutual' ? work : state
  const session: Result = {}
  return async (op, params = {}) => {
    const basic=['observe','hover','scroll_view'].includes(op)
    if(kind==='dy_inbox' && (basic || o.write)) throw Error('私信巡检仅允许读取列表')
    if(op==='inspect_replies' && !p.includeReplies)throw Error('本单未授权评论回复巡检')
    if(cleanup && (basic || op==='unfollow' && !o.policy?.allowed.includes('unfollow'))) throw Error('取消关注动作未授权')
    if ((!basic && !ops[kind].includes(op)) || (!o.write && (writeOps.has(op) || (op === 'mutual_user' && ['follow_home','message'].includes(String(params.step)))))) throw Error('动作未在执行单中授权')
    const closing = op === 'end'
    if (!closing) signal.throwIfAborted()
    const cfg: Result = {
      ...params,
      ...session,
      op,
      workspace,
      profile: o.account.profile,
      profileId: o.account.profile,
      accountId: o.account.platform === '诚猎通' && liepinIdentity ? liepinIdentity : o.account.account,
      spaceName: 'Beacon ' + attempt,
      guarded: true,
      projectSpace: true,
      ledgerFile,
      scanDir: join(state, 'scans'),
      stopFile: join(work, 'STOP'),
      deadline:o.deadline,
      dryRun: !o.write,
      armed: false,
    }
    if(kind==='dy_mutual'||kind==='xhs_mutual')cfg.mutualBindingFile=join(work,'mutual-space.json')
    if(isDyCommentTask(kind)||kind==='dy_leads'||kind==='dy_inbox') {
      cfg.dyBindingFile=join(work,'dy-space.json')
      cfg.attemptId=attempt
    }
    if(cleanup) {
      cfg.unfollowBindingFile=join(work,'unfollow-space.json')
      cfg.attemptId=attempt
      cfg.isDy=kind==='dy_unfollow'
      cfg.pacingStateFile=join(work,'unfollow-pacing.json')
      cfg.armed=op==='unfollow' && o.write && o.policy?.allowed.includes('unfollow')
    }
    if (isCommentTask(kind) || kind==='xhs_mutual' || kind==='dy_leads') {
      cfg.comments = true
      cfg.reviewIdentity = handlesOnWork(kind) || kind==='dy_leads' && op==='check'
      cfg.commentMessage = kind==='dy_comment_dm' && o.write
      cfg.deadline = o.deadline
      cfg.maxReplies = o.task.limit - (o.attempts.at(-1)?.manual?.base ?? o.stats?.sent ?? 0)
      cfg.perNoteLimit = isDyCommentTask(kind) ? Number(p.perNoteLimit ?? (kind==='dy_comment_dm'?10:dyPerWorkDefault))
        : Math.min(3, Number(p.perNoteLimit ?? 3))
      cfg.perNoteLimit=Math.min(cfg.perNoteLimit,o.policy?.limits.maxPerWork??Infinity)
      if (op === 'reply_comment') {
        const dyGenerated=kind==='dy_comment' && o.policy?.content==='generated'
        if (kind === 'xhs_leads' || dyGenerated) {
          const text = String(params.text ?? '')
          if (params.template !== undefined || !text || text.trim() !== text || text.length > 300 || /[\r\n]/.test(text) ||
              params.selfUserId !== o.account.account || !o.write || Date.now() >= o.deadline)
            throw Error('留言必须使用本单账号和授权范围内的现场生成正文')
          if(dyGenerated) cfg.generatedReply=true
        } else {
          if(kind!=='dy_comment'||o.policy?.content!=='pool') throw Error('本单没有使用旧编号话术的权限')
          const n = Number(params.template)
          const text = replyPool(o.project, kind)[n - 1]
          if (!Number.isInteger(n) || !text || text !== params.text || params.selfUserId !== o.account.account ||
              !o.write || Date.now() >= o.deadline) throw Error('留言不符合本单账号、话术或授权范围')
        }
        cfg.armed = true
      }
      if (op === 'dm_comment_user') {
        const text = String(params.text ?? '')
        const uid = String(params.expectedUserId ?? '')
        const comment = String(params.comment_id ?? '')
        const follow=kind==='xhs_comment_dm' && params.mode==='follow'
        if (!isCommentOutreach(kind) || !/^[a-zA-Z0-9_-]{1,128}$/.test(uid) ||
            !/^[a-zA-Z0-9_-]{1,128}$/.test(comment) || (!follow && !text) || text.trim() !== text || text.length > 300 ||
            /[\r\n]/.test(text) || params.selfUserId !== o.account.account || !o.write || Date.now() >= o.deadline)
          throw Error('私信不符合本单账号、目标或授权范围')
        cfg.armed = true
      }
      if (kind === 'xhs_mutual') {
        cfg.mutual = true
        cfg.mutualWrite = o.write
        cfg.pacingStateFile = join(work, 'xhs-pacing-last.json')
        // 私信互关没有单篇笔记上限；这里放开通用评论链路的单篇保护。
        cfg.perNoteLimit = Number.MAX_SAFE_INTEGER
      }
      if(kind==='xhs_comment_dm') cfg.pacingStateFile=join(work,'xhs-pacing-last.json')
    }
    if(kind==='dy_inbox') cfg.inbox=true
    if (kind === 'dy_mutual') {
      Object.assign(cfg, {
        mutualPreview: true,
        reuseProbe: true,
        relationProbe: session.relationProbe ?? null,
        mutualWrite: o.write,
        directed: true,
        date: new Date(Date.now() + 28800000).toISOString().slice(0, 10),
        deadline: o.deadline,
        pacingStateFile: join(work, 'dy-pacing-last.json'),
      })
    }
    if(kind==='post') {
      cfg.job=p.job
      cfg.allowNewCompany=op==='company' && o.write && p.allowNewCompany===true
      cfg.dryRun=!o.write || !['company','publish'].includes(op)
    }
    if(basic) {
      if(!session.spaceId) throw Error('请先在本轮建立授权页面')
      cfg.origins=kind.startsWith('dy_')?['https://www.douyin.com']:kind.startsWith('xhs_')?
        ['https://www.xiaohongshu.com']:['https://h.liepin.com']
    }
    const mutual=kind==='dy_mutual'||kind==='xhs_mutual'
    const monitor=o.protocol===2 && monitoredKind(kind)
    const waitFile=(monitor || mutual || cfg.reviewIdentity) && !closing ? join(work,'pacing-'+crypto.randomUUID()+'.ms') : undefined
    if(waitFile) cfg.waitFile=waitFile
    const call=crypto.randomUUID()
    const start=Date.now()
    const trace=monitor && timings ? join(work,'steps-'+call+'.jsonl') : undefined
    if(trace) cfg.trace=trace
    if(monitor && evidence && !closing && kind!=='dy_inbox') {
      cfg.evidence=true
      cfg.evidenceSite=kind.startsWith('xhs_')?'xhs':kind.startsWith('dy_')?'dy':'liepin'
    }
    if(monitor) cfg.monitorKind=kind
    const rendered = renderScreeningScript(basic?await readFile(join(scripts,'basic-flow.js'),'utf8'):source, work, cfg, scripts, runState)
    let raw:Result|undefined
    try {
      raw = await invokeEgo(
        rendered,
        workspace?.cwd ?? work,
        closing ? AbortSignal.timeout(15000) : signal,
        executable,
        kind === 'post' ? 600000 : 300000,
        waitFile?{file:waitFile,deadline:o.deadline}:undefined,
      )
    } finally {
      const end=Date.now()
      const opName=op==='mutual_user'?String(params.step):op
      const privateEvent=raw?.__evidence
      if(raw) delete raw.__evidence
      if(cfg.evidence && evidence) {
        try {
          const parsed=localEvidence.safeParse(privateEvent)
          if(parsed.success || !raw || !raw.ok || raw.skipped || raw.uncertain || privateEvent) {
            const code=typeof raw?.code==='string' && /^[a-zA-Z][a-zA-Z0-9_.]{0,63}$/.test(raw.code)?raw.code:
              !raw?'interrupted':'captureUnavailable'
            evidence({id:o.id,attempt,call,op:opName,at:end},parsed.data??{code,stage:'unavailable'})
          }
        } catch { console.warn('异常证据记录失败') }
      }
      if(waitFile) await unlink(waitFile).catch(()=>{})
      if(trace && timings) {
        const steps=parseSteps(await readFile(trace,'utf8').catch(()=>''),end)
        // 进程启动和收尾不归入用户动作或页面轮询。保留中断的最后一步。
        if(steps.length) {
          const first=steps[0].start,last=steps.reduce((t,s)=>Math.max(t,s.end),start)
          if(first>start) {
            for(const step of steps) step.seq++
            steps.unshift({seq:1,phase:opName,method:'ego.start',reason:'dispatch',start,end:first,status:'ok'})
          }
          if(last<end) steps.push({seq:steps.at(-1)!.seq+1,phase:opName,method:'ego.finish',
            reason:'dispatch',start:last,end,status:raw?'ok':'interrupted'})
        }
        const status=!raw?'interrupted':!raw.ok||raw.popup?.ok===false||raw.uncertain||raw.needs_check||raw.platformAlert||raw.code==='REJECTED'?'error':raw.skip||raw.skipped?'skipped':'ok'
        const reason=raw?.platformAlert||privateEvent?.code||raw?.code||raw?.skip
        const code=typeof reason==='string' && /^[a-zA-Z][a-zA-Z0-9_.]{0,63}$/.test(reason)?reason:undefined
        try {
          for(let i=0;i<Math.max(1,steps.length);i+=250)
            timings({id:o.id,attempt,call,part:i/250,op:opName,start,end,status,code,steps:steps.slice(i,i+250)})
          await unlink(trace).catch(()=>{})
        } catch { console.warn('计时未入队，原始步骤已保留') }
      }
    }
    const result = raw
    if (kind==='dy_mutual' && Object.hasOwn(result,'relationProbe')) {
      session.relationProbe=result.relationProbe
      delete result.relationProbe
    }
    if (kind === 'screen' && op === 'scan' && !o.write && result.ok) {
      session.previewJobs = [...(session.previewJobs || []), result.job]
      session.previewIds = [...(session.previewIds || []), ...result.cards.map((card: Result) => card.resId)]
    }
    if (result.spaceId) session.spaceId = result.spaceId
    if (result.identity) session.identity = result.identity
    if(cleanup && op==='check' && result.ok) {
      session.profileProof=result.profileProof
      delete result.profileProof
    }
    if (isDyCommentTask(kind) || kind === 'dy_mutual' || kind === 'dy_leads') {
      if((kind==='dy_mutual'||(isDyCommentTask(kind)&&!result.reusedPage)) && op==='check' && result.ok && !params.reviewLabel) delete session.profileProof
      if (op === 'check' && result.ok && result.profileProof) {
        session.profileProof = result.profileProof
        delete result.profileProof
      }
      if (op === 'open_note' && result.ok && !isDyCommentTask(kind)) session.detailLabel = result.detailLabel
      if (op === 'close_note') delete session.detailLabel
    }
    if (usesXhsFlow(kind) && ['scroll_comments', 'scroll_results'].includes(op) && result.ok === false &&
        !result.stop && !result.risk && ['scrollBlocked', 'scrollMoveFailed', 'scrollRegionChanged', 'scrollRegionMissing'].includes(result.code))
      throw new ScrollFailure(result.code, actionErrorDetail(result))
    if(isDyCommentTask(kind) && result.platformAlert && !result.ok && result.platformAlert!=='restrictedTarget') {
      throw new ActionFailure(result.platformAlert, String(result.platformAlert),notSubmitted(result))
    }
    if (kind==='dy_comment' && op==='reply_comment' && notSubmitted(result) && result.code==='identityUncertain')
      throw new ActionFailure('identityUncertain','回复前未能核实登录身份，保留草稿并只读复核',true)
    if (op === 'reply_comment' && notSubmitted(result)) {
      const reason = ['empty', 'mismatch', 'focusLost', 'changed', 'draft', 'unstable', 'editorMissing'].includes(result.reason)
        ? result.reason : undefined
      return { beforeSubmit: true, ...(result.preserveDraft && {preserveDraft:true}), skipTarget: result.skipTarget === true && !result.risk && !result.stop, code: result.code,
        diagnostic: actionErrorDetail(result),
        ...(result.risk && { risk: result.risk }), ...(result.stop === true && { stop: true }),
        ...(typeof result.canceled === 'boolean' && { canceled: result.canceled }),
        ...(['valueNotStuck', 'editorMissing'].includes(result.code) &&
          { reason, entered: result.entered === true }) }
    }
    if (result.ok !== true || result.skipped || result.followUp?.code === 'unconfirmed') {
      const code = String(result.code || result.followUp?.code || '页面状态异常').slice(0, 100)
      if (kind === 'screen') {
        const reasons: Record<string, string> = {
          jobListIncomplete: '岗位下拉未能完整读取，请检查列表滚动或同名岗位',
          noMappedJobs: '当前账号没有匹配的岗位，请核对岗位名称、城市与企业映射',
          unknownJob: '指定岗位未在当前账号的下拉与企业映射中同时找到',
          jobAlreadyScanned: '指定岗位今天已经筛过，未改选其他岗位',
          jobsExhausted: '今天已筛完当前账号的映射岗位',
          switchFailed: '未能确认切换到目标岗位',
        }
        if (Object.hasOwn(reasons, code)) throw Error(reasons[code])
      }
      const detail = (mutual||cfg.reviewIdentity) && result.identityDetail ? String(result.identityDetail).slice(0,180) : isCommentTask(kind) ? actionErrorDetail(result) :
        typeof result.message === 'string' ? result.message.trim().replace(/\s+/g, ' ').slice(0, 240) : ''
      if(usesXhsFlow(kind) && !result.stop && ['restrictedTarget','greetingLimit','restrictedSelf','restrictedUnknown'].includes(code) &&
        (!result.risk || result.risk===code)) throw new ActionFailure(code,code,notSubmitted(result))
      const technical=usesXhsFlow(kind) && ['noteUnavailable','network'].includes(result.risk) && !result.stop && code!=='blocked'
      if(!technical && o.protocol===2 && (result.risk || result.stop || code==='blocked')) throw new ActionFailure('platformBlocked',code,notSubmitted(result))
      const failure=new ActionFailure(code, code + (detail ? ' · ' + detail : '') + '，请核对现场',notSubmitted(result),
        mutual && code==='identityUncertain' ? result.chatLabel : cfg.reviewIdentity ? result.homeLabel : undefined)
      const ref=result.retainedNote
      const home=result.retainedHome
      if(mutual && (['open_home','open_comment_home'].includes(op) || op==='mutual_user' && params.step==='open_home') &&
        home?.target && home.target===params.target && /^p\d+$/.test(home.label) && home.label!=='p1')
        failure.retainedHome={target:home.target,label:home.label}
      if(op==='open_note' && ref?.id && ref.id===params.note_id &&
        (kind==='dy_mutual' && /^p\d+$/.test(ref.label) && ref.label!=='p1' || usesXhsFlow(kind) && ref.label==='p1'))
        failure.retainedNote={id:ref.id,label:ref.label}
      throw failure
    }
    return result
  }
}
