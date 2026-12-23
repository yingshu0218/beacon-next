# Ego 业务组件

本目录是随签名版本发布的真实执行脚本。旧项目的 DSH 宿主已由 Beacon 客户端替换。文件中的部分历史注释仍提到原宿主。

| 文件 | 用途 |
| --- | --- |
| ops.js、ops.json、publish-flow.js、events.mjs | 诚猎通岗位上架的动作词汇、填表读回、提交前标记和回执 |
| human.js、locate.js | 拟人移动、真实鼠标与键盘输入、目标定位和遮挡判断 |
| screen-flow.js | 每日岗位轮换、简历去重、额度与冷却、开聊及跟进回执 |
| chat-flow.js | 未读会话、收件人与职位核对、话术及发送读回 |
| liepin-account.js | 诚猎通登录身份核验 |
| xhs-comments.js、xhs-actions.js、xhs-actions.json、xhs-human.json、xhs-ledger.js、xhs-flow.js | 小红书动作、站点节奏、台账、评论区留言/私信与私信互关入口 |
| dy-flow.js、dy-comments.js | 抖音只读采集、独立的[定向留言流程](../../docs/operations/douyin-comments.md)、[评论区私信流程](../../docs/operations/douyin-comment-dm.md)和指定对象关注及私信 |

动作清单来自 [standard.ts](../../packages/runtime/standard.ts)，随组件生成 actions.json，并附[操作说明](../../docs/operations)。[小红书私信巡检与回复](../../docs/operations/xiaohongshu-dm.md)对应 `xiaohongshu_dm_reply`，仅作为规范草案，未注册执行入口。小红书评论区留言只允许在已授权的执行单中回复已有原评论；小红书评论区私信先从选定评论作者头像进入主页，核对关注状态，已关注则跳过，未关注先关注并回读确认后再发一条私信；抖音评论区私信只从选定评论作者头像进入主页发送一条私信。抖音留言只按编号回复已有评论。预设话术、目标和回执由客户端校验。浏览器脚本中的占位符由[客户端执行模块](../../packages/runtime/ego.ts)在内存中单次替换，按 JSON 转义。不能将文件直接作为普通 Node.js 程序执行。
