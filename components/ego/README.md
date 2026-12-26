# Ego 业务组件

本目录提供平台动作，由协议 2 的本机工具服务在业务授权、意图和去重保护内调用。普通组件验签，Windows 测试整包核对内置摘要。

| 文件 | 用途 |
| --- | --- |
| ops.js、ops.json、publish-flow.js、events.mjs | 诚猎通岗位上架的动作词汇、填表读回、提交前标记和回执 |
| human.js、locate.js | 拟人移动、真实鼠标与键盘输入、目标定位和遮挡判断 |
| screen-flow.js | 岗位核对、简历去重、额度与冷却、开聊及跟进回执 |
| chat-flow.js | 未读会话、收件人与职位核对、话术及发送读回 |
| liepin-account.js | 诚猎通登录身份核验 |
| xhs-comments.js、xhs-actions.js、xhs-actions.json、xhs-human.json、xhs-ledger.js、xhs-flow.js | 小红书动作、站点节奏、台账、评论区留言/私信与私信互关入口 |
| dy-flow.js、dy-comments.js、dy-mutual.js | 抖音只读采集、独立的[定向留言流程](../../docs/operations/douyin-comments.md)、[评论区私信流程](../../docs/operations/douyin-comment-dm.md)和指定对象关注及私信 |

工具目录由 [task-tools.ts](../../packages/runtime/task-tools.ts) 和各业务适配器生成。实际授权以领取返回的 tools 为准。[运行时](../../packages/runtime/ego.ts)检查白名单、工作空间和业务前提。禁止直接执行文件或传入任意脚本。基础观察、悬停、滚动与业务快捷动作均须遵守[操作规范](../../docs/operations/ego-operation-guide.md)。

互关、评论获客、只读采集的目标与权限分别见[运行架构](../../docs/Beacon2运行架构.md)。抖音评论工具共用主页身份和作品归属核验，只有获批模板才能写入。小红书私信巡检属于未启用的预研。
