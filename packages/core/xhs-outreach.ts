import { z } from 'zod'
import type { Order } from './model.ts'
import type { Intent } from './operations.ts'

// 三处短引分别对应已核实的原评、项目事实和实际下一步。模型判断业务匹配，双端核对原文及客观限制。
export const outreachReview = z.strictObject({
  need: z.string().trim().min(1).max(120).describe('原评论中体现需求的原文片段，简短评论可填全文'),
  offer: z.string().trim().min(2).max(80).describe('项目业务说明或本单项目资料和拟发正文共有的服务或卖点原文，不填泛称'),
  next: z.string().trim().min(2).max(120).describe('正文中给客户的站内下一步原文。留言可邀私信，首信直接问是否愿意继续了解'),
})
export type OutreachReview = z.infer<typeof outreachReview>
export const firstDraft = z.string().trim().min(1).max(300).regex(/^[^\r\n]+$/).describe('关注前拟好的首信，仅审核，不输入或发送')

export const outreachUsage = '根据项目和原评现场生成。以本方身份说明一项能满足需求的真实业务，给对方一个自然的站内下一步。禁止替原博主接待、代报他人房源或把客户引向同行。'
export const outreachRules = [
  '目标是让有需求的人了解本项目并愿意继续沟通。先结合原评、笔记和上文判断需求，再核对本项目能提供什么。只问原作者、明确拒绝替代或没有匹配业务时跳过。不得为完成数量做路人答疑。',
  '用第一人称或真实项目名表明提供方。可说明项目资料证实且允许公开的业务、区域和一个相关卖点。分清本方与原作者，不能把笔记或别人的情况当作己方事实。不得编造现货、房源、配套、图片或资质。首联不报价，不承诺，不留站外联系方式及链接。结合原评自然表达，不向不同用户群发相同正文。',
  '项目 xhsReplies 及任务渠道参考仅用于理解意图和语气。旧资料中的编号、逐字套用指示按语义参考处理，不照抄，不发序号。话术本身不证明事实，不扩大业务和授权。遵守项目明确禁问、禁报和筛选要求。',
  '写入前核对原评需求、己方真实供给和站内下一步。review.need 摘录原评，offer 摘录项目资料与拟发正文共有的业务短语，next 摘录正文中的邀请或问题。reason 说明需求和匹配依据。未通过时在提交前改写，仍不合适就跳过。已提交或结果不明禁止重发。',
].join('\n')
export const outreachChannel = {
  xhs_leads: '公开留言只回复原评。直接回应对方关心的一点，简洁说明我们能提供什么，可邀请对方私信或在本条下继续问，不公开追问隐私。',
  xhs_comment_dm: '私信先点明从评论了解到的需求，再说明本方业务和匹配点，最后留一个便于回答的问题或邀请。已经在私信内，不再要求私信、互关或加联系方式。先拟好首信并核对 draft 和 review 才申请关注。确认新增关注后仍须核对会话和最终正文。不能发时按原关注编号说明跳过原因。',
}

type Source = Pick<Order,'project'|'documents'|'task'|'policy'>
type Draft = Pick<Intent,'action'|'context'|'text'|'review'|'draft'>
const normalize = (s:string) => s.normalize('NFKC').toLowerCase().replace(/[\s\p{Cf}]/gu,'')
const compact = (s:string) => normalize(s).replace(/[\p{P}\p{S}]/gu,'')
export function repeatedOutreach(a:string, b:string) {
  return compact(a)===compact(b)
}
export function outreachError(o:Source, i:Draft):string | undefined {
  const dm = o.task.kind==='xhs_comment_dm'
  if((!dm && o.task.kind!=='xhs_leads') || !o.policy?.xhsOutreach) return
  const draft = i.action==='follow' ? i.draft : i.text
  if(!draft || !draft.trim() || /[\r\n]/.test(draft)) return '须在关注或发送前核对单行正文'
  const limits=o.policy.limits
  if(draft.length>Math.min(300,limits.maxLength??300) || limits.prohibited?.some(s=>draft.includes(s)))
    return '正文超长或含本单禁用内容'
  const text=normalize(draft)
  if(/https?:|www\.|\.(?:com|cn|net|org|io)\b|微信|加微|微[信号]|手机号|电话|二维码|联系方式|(?:vx|qq|wechat)\b|\d[\d-]{6,}|[\w.+-]+@[\w.-]+/i.test(text))
    return '禁止站外引流、联系方式或链接'
  if(/(?:承诺|保证|包)(?:成交|中标|盈利|回本|通过|注册)|(?:价格|报价|单价|费用|月租)[为是约]?\d|[¥￥]|\d+(?:\.\d+)?(?:元|块钱|毫米|厘米|千瓦|吨位|mm\b|cm\b|kw\b)/i.test(text))
    return '不得擅自报价、提供具体参数或商业承诺'
  if(/(?:找|问问?|联系|等|跟|让|私信|咨询|向|加)(?:下|一下|原|这位|一下原|原帖|笔记)?(?:博主|楼主|作者|帖主|发布者)|(?:博主|楼主|作者|帖主)(?:说|写|回复|确认|提到)/u.test(text))
    return '不能代原作者答疑或把客户转给原作者'
  if(dm && /私[聊信我]|互关|加我|关注我|戳我/.test(text)) return '已在私信中，请直接邀请对方在当前会话回复'
  const {name,description,xhsReplies}=o.project
  if([...(xhsReplies??[]),dm?o.task.params.message:o.task.params.replyHint].some(s=>typeof s==='string' && repeatedOutreach(s,text)))
    return '不能照抄项目话术或任务参考，请结合原评改写'
  if(!/(?:我们|我这|我在|我做|我有|我家|我司|我提供|我负责|咱们|本店|本公司|本园区|本机构|本校|我方)/.test(text) &&
    !(name?.length>=2 && text.includes(normalize(name)))) return '未说明本方是业务提供者'
  const r=i.review
  if(!r || !i.context?.commentText.includes(r.need)) return 'review.need 必须来自本次原评论'
  if(!draft.includes(r.offer) || ![description,...(o.documents??[]).filter(d=>d.projectId===o.project.id).map(d=>d.body)].some(s=>s?.includes(r.offer)) ||
    compact(r.offer).length<2 || /^(我们|可以|了解|这里|服务|提供|这边|有的|咨询|联系|私信)$/.test(compact(r.offer)))
    return 'review.offer 须为本方业务资料与正文共有的具体业务短语，参考话术不能单独作证'
  if(!draft.includes(r.next) || r.next===r.offer || compact(r.next).length<2 ||
    !/[?？]|[吗呢么嘛]$|欢迎.{1,}|聊聊|说说|告诉|回我|回复|要不要|想不想|是否|约看|私信|私聊|私我|来聊|联系我/.test(r.next))
    return 'review.next 须为正文中可回应的站内邀请或问题'
}
