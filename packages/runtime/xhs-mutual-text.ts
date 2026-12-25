const RECIPROCAL = '(?:互相关注|相互关注|彼此关注|双向关注|互关|互粉|回关)'
const ASK = '(?:希望|期待|想(?!先?关注)|想要|愿意|邀请|欢迎|求|可否|能否|能不能|可以|要不要|要不|麻烦|请|一起|不如|点个|加个|回个|方便|来)'
const END = '(?:一下|下|吗|嘛|吧|呀|哈|呗|好不好|好吗|如何|怎么样|哦|喔|～|~|！|!)'

const reciprocal = new RegExp(RECIPROCAL)
const negative = new RegExp(
  '(?:不|没|别|勿|无需|不必|不用|拒绝|谢绝)(?:想|要|用|需|必|会|是|喜欢|愿意)?' +
  '[^。！？!?\\n]{0,6}' + RECIPROCAL,
)
const invited = new RegExp(ASK + '[^。！？!?\\n]{0,16}' + RECIPROCAL)
const invitingTail = new RegExp(RECIPROCAL + END)
const invitingPunctuation = new RegExp(RECIPROCAL + '[，,。；;、]\\s*(?:以后|今后|多多|多|常|欢迎|谢谢|期待|一起|有空|保持)')
const youFollowMeIFollowYou = /(?:你|您)(?:也)?关注(?:我|我一下)[^。！？\n]{0,12}(?:我|我们)(?:也|会|就|再)?(?:关注|回关)(?:你|您)?/
const iFollowYouYouFollowMe = /(?:我|我们)(?:也|会|就|先)?(?:关注|回关)(?:你|您)[^。！？\n]{0,12}(?:你|您)(?:也|再|来|记得)?(?:关注|回关)(?:我|我一下)?/

/**
 * 小红书私信互关发出去的正文必须明确邀请互相关注，不能只说“想先关注您”。
 * 这里只做保守的语义形态校验：须出现互相关注/互关/互粉等双向词，并有邀请语气；
 * “已互相关注”“不想互关”或单方面关注不算。
 */
export function hasMutualFollowInvite(text: unknown): boolean {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (!s) return false
  if (!reciprocal.test(s)) return youFollowMeIFollowYou.test(s) || iFollowYouYouFollowMe.test(s)
  if (negative.test(s)) return false
  return invited.test(s) || invitingTail.test(s) || invitingPunctuation.test(s) ||
    youFollowMeIFollowYou.test(s) || iFollowYouYouFollowMe.test(s)
}
