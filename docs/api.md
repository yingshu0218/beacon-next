# Web 对接协议

## 2.0 任务协议

设备上报 `taskProtocol: 2` 和安装版本，领单权由中台复核。收件箱确认保存资料只产生送达回执。普通单需在任务目录手动领取，详见[运行架构](Beacon2运行架构.md)。

设备请求使用原有设备凭据，下面的相对路径都使用 POST，前缀为 `/api/device/task/`。

| 路径 | 输入和效果 |
| --- | --- |
| claim | 原单 id、attempt、owner、agent、protocol 2。核验设备和窗口后固定规范，同轮由同一会话接续 |
| status | 绑定三元组 id、attempt、owner。返回目标、已核实、剩余、控制状态、允许动作与待核实操作 |
| history | 按授权范围查询历史及可核实记录 |
| intent | 三元组加 intent。事务登记成功后，本机核对键及截止时间才可执行 |
| lookup | 核实操作是否登记。断线只对账 |
| report | 三元组加递增 seq、event。重复序号必须内容相同。以 task-protocol.ts 的 eventBody 为准 |

中台 `GET /api/policies/catalog` 返回基线。POST 到 `/api/policies/preview` 可传候选任务、任务或单号、草稿编号及 write，在内存副本预览。POST 到 `/api/policies` 管理草稿、发布、归档、紧急停用、回滚及经验审核。已发布版本不可改写。旧 runbooks 接口只保留 GET。

## 同平台多账号

- `Project.accounts[]` 按平台和 `account` 唯一，同一平台账号仅归属一个项目。同一设备的同一 Profile 每个平台只能绑定一个账号。不同设备可使用相同 Profile ID。自动分配时会跳过该 Profile 已绑定其他同平台账号的设备。
- `Task.accountIds`、`run.accountIds` 和 `plan.accountIds` 取值为非空且无重复的账号标识数组（例如 `["user8","user4"]`），或字符串 `"all"`。标识取自平台账号 `account`，平台由任务模板决定。任务选择项目中的账号，运行和计划只能在任务范围内再选。省略时沿用任务的选择。两处都省略且平台有多个账号时，须明确选择。多账号真实提交还需在 run 或 plan 中显式传入 accountIds，页面应提交用户核对过的具体数组。
- 诚猎通账号可配置 companies，键为完整岗位名，值为企业名。生成筛选单时逐账号核对映射、筛选条件及指定岗位。已确认开聊但无法读取剩余额度时保留成功明细并停止新增开聊。
- 选择多个账号会生成多张单，整批验证后一次入队。每张单的 `task.limit` 都是该账号的目标量，设备、Profile、组件、回执和重试相互独立。多单共享 `batchId`，快照的 `project.accounts` 和 `task.accountIds` 只含本单账号。跨设备下发时不要指定统一的 deviceId。run 响应在 State 上附加 `orderIds: string[]`，重放同一幂等键仍返回原单号。
- 启用计划时将账号选择固定为数组。新增绑定不扩展已启用计划。账号移除或移出任务范围后，下次无法生成完整批次时计划停用。变更任务所属项目或模板也会停用关联计划。已生成的单保留原快照。
- 管理 MCP 的 `beacon_dispatch` 支持 accountIds，返回首个 id 和完整 orderIds。设备端 `beacon_tasks` 仅列出任务中本机可用的账号。默认仅下发模式不开放 `beacon_request`。启用设备申请时，多账号必须提供 accountIds，all 仅表示本机范围，返回首单 id、status 和完整 orders。两个入口仅支持各自适用的只读业务。管理 MCP 不能授权写入，设备申请不提供需提交的任务。
- `run` 和启用的 `plan` 仅在抖音评论线索采集、私信与评论回复巡检、招投标任务中接受 `write:false`。其他任务必须明确传 `write:true`，省略或传 `false` 均拒绝。停用计划可保存配置，重新启用须确认授权。

## 任务运行目录

`task.workDir` 是可选相对路径，接受斜杠和反斜杠，规范化后最多 100 个字符。保存任务时省略此字段会沿用旧值，显式传空字符串恢复默认路径。新任务留空时中台固定 `autoWorkDir` 为安全的「项目名/任务名」，同名加序号，重命名不移动目录。旧任务保留 `tasks/<任务 ID>` 或指定路径。自定义路径不允许绝对地址、盘符、空段、隐藏目录、上级路径、Windows 保留名或占用自动目录 `tasks`。不同任务的路径不能相同或互相包含。

组件以 taskWorkspace 声明目录能力，设备轮询上报 canWorkspace。中台保存相对路径。实际 cwd 由本机校验，DSH 使用任务目录，运行资料按 runs/<attemptId> 分开。账号去重记录、意图与连接凭据由客户端独立管理。目录权限不等于业务权限。

### 本机智能体接入

本机 [工具定义](../apps/client/dsh-manual.mjs)与[通用连接器](../apps/client/beacon-task-mcp.cjs)使用相同协议。每轮绑定同一会话和工作目录。除查单外每次都传 orderId 和 attemptId。不同任务不得复用领取上下文。

| 工具后缀 | 用途 |
| --- | --- |
| list、claim、status | 查单、领取或重连、核对控制信号与未决。领取即开始 |
| context、history | 核对项目、参数、手册与历史。documentId 仅用于关联文档。guidance 包含手册和 Skill |
| ego | 只调用领取返回的 op 与 args。写入由本机和中台共同登记、验收 |
| record | 跳过待发首信、异常或经验，字段见 [eventBody](../packages/core/task-protocol.ts) 及客户端允许范围 |
| evidence | 原操作补证或附理由纠正。禁止以人工声明解除未提交保护 |
| progress、finish、interrupt | 过程说明、结束本轮或中断。技术恢复仅按返回的本单轮次号继续 |

提交任务用 POST /api/command。保存 task 可附 previewHash 核对适用规则。run 下发单次任务，plan 保存排期，control 操作原单，clearOrders 接受可清理的 ids。创建请求可带 Idempotency-Key，网络异常须先核对原单。禁止通过过程文字、客户端累计值或修改模板增加已授权额度。

## 猎聘本机绑定

- Windows 客户端在「运行环境 → 管理猎聘账号与 Profile」中核验本机选定的 Profile。只读猎聘首页的账号入口和岗位下拉，读取岗位前后核对同一个完整身份。优先使用可见平台 ID，取不到时以页头完整显示名核验。姓名不是全局唯一值，重名或识别不清时请在本机核对。
- 完整身份由客户端保存在本机设置中。公开心跳的 `liepinProfiles[]` 仅含 `profile`、不透明的 `account` 编号、`status`、`checkedAt` 和 `jobs`。状态为 `verified`、`changed` 或 `unavailable`。核验时间表示上次检查时间，不保证登录持续有效。旧版本缺少该列表时不派发需要本机绑定的新单。
- 项目从指定设备选取已核验的绑定，按账号独立维护 `companies`。保存、派单、领取和本机执行检查设备、Profile 和绑定编号。执行时客户端将实际核验身份传入签名执行器，账号变更时停止。不得把同名 Profile 当作跨设备身份。
- 改 Profile 显示名保留原绑定。换账号或换设备时，先在原客户端解除绑定，再在目标设备核验。中台重选本机绑定，核对岗位、模板账号范围和日程。旧单不会改用新身份。解除绑定不会注销 Ego 或清除平台登录。
- 公开测试站保留普通诊断的限制。需要运维协助时，签名机可通过 `scripts/check-liepin.mjs` 生成三分钟有效的只读授权。只允许指定 HTTPS 站点、设备、组件版本、Profile 编号与名称。客户端复验签名并防重放，空闲时执行。相同签名可轮询 `POST /api/profile-check` 取回岗位标题或有限错误信息。请求和回执仅暂存在服务器内存，不写入公开 State。不得向该接口传入自定义脚本、网址或业务操作。

## 设备诊断

设备轮询保留 `profiles: string[]` 编号列表，并可附带 `profileNames: Record<string, string>`。中台仅保留当前设备本次上报的编号所对应的名称，缺失时按编号展示。公开测试站的设备页、状态接口和管理 MCP 都可见这些名称。名称可重复、可更改，绑定和诊断请求仍使用设备 ID 和 Profile ID。

命令走 POST /api/command，支持 Idempotency-Key。三种命令都需要在线、未暂停且上报 canDiagnose 的设备。参数严格校验。公开站只允许前两种，每台设备每分钟限一次手动请求。

- `{op:'diagnose', id:deviceId, kind:'environment'}` 检查组件、隔离执行器并刷新服务和 Profile。
- `{op:'diagnose', id:deviceId, kind:'browser', profile}` 只允许该设备报告的 Profile。测试页、输入内容和动作都在签名包中固定。
- `{op:'diagnose', id:deviceId, kind:'account', projectId, platform, profile}` 仅受保护的中台。同机同项目同平台仅有一个绑定时可省略 profile。预期身份由服务端从项目绑定读取，不接受客户端传入的账号、网址或脚本。

状态保存在 `devices[].diagnostics`，最新在前，最多 10 项。支持的设备首次接入或组件版本变化时自动产生一次环境检查。两分钟内按 queued、running、done 或 failed 更新。每次检查的 passed 是已完成的连续步骤数，步骤和错误建议见 packages/core/diagnostics.ts。检查与业务单互斥，不占用业务统计。

客户端 POST /api/device/poll 增加 canDiagnose、diagnosticReady 以及可选的 diagnosticReceipt（仅含 id、passed 和可选 error 枚举）。中台按持有设备凭据的原设备下发 diagnostic。领取响应丢失时重发原 ID，客户端持久化进度，收不到确认时补报。诊断中重启转 interrupted，过期、切换组件或变更相关项目时终止，终态保持不变。旧客户端无需提交这些字段。

只检查小红书登录可通过与猎聘核验相同的短时签名协议提交 `beacon.xhs.session.v1`。要求设备声明 `canCheckXhs`，Profile 编号、名称和版本必须匹配。核验只打开小红书首页并关闭独立空间，回执仅含请求编号和登录成功标志或错误码。不会绑定账号。

## 抖音和小红书取消关注

任务类型 `dy_unfollow`、`xhs_unfollow`。在线协议 2，默认 `params.days=14`、`params.protectedUsers=[]`、`limit=10`。执行仅授权 `unfollow`，核实主页不计入取消人数。

通过 `beacon_task_ego` 调用 `check` 获取本人关注总数与到期名单。status 返回 `unfollowTargets`，含 target、followId 和 followedAt。用 `inspect_home` 传 target 核实主页，只有单向关注且获准写入时才调用 `unfollow` 传同一 target。工具在本机与中台登记原关注操作引用并执行一次点击。回读不明继续下一人，未决保留。

`reconcile` 结束本轮写入并核对总数，正常 finish 自动补做。组件回传 `unfollowCount` 的 before、after 和 `unfollowRead` 的目标、按钮原文。批次见 `unfollowBatch`，统计字段 `unfollowAttempts` 表示占用名额，`unfollowReadback` 表示按钮回读确认，`unfollowed` 表示整批计入人数。

## 招投标线索

任何客户项目都可以通过 `POST /api/command` 保存 `op: "task"`、`task.kind: "tender_research"` 的收集任务。`task.projectId` 指向已有客户。`task.params` 中的 `industry`、`keywords`、`requirements` 至少填一项，另可填 `sector, stage, province, period`，见 [collectionBrief](../packages/core/tender-task.ts)。项目的 `description` 和 `audience` 提供背景，项目关键词只用于预填。外部任务无需传目标数、检索页数或执行节点。外部任务的 limit 为 0，按调查范围验收。params.maxReports 可设为 1 至 500 的整数，限定每单跨批次累计回传行数，含重复发现。留空不限。

新任务默认使用 `mode: "external"`。在仅下发模式指定声明 `canReportUnlimitedTenders, canReportTenders, canWorkspace, canDeliver` 的收件设备。排期到点只下发任务。外部 Agent 使用客户端「复制本任务 MCP 配置」提供的本地 stdio 连接器，按模板采集公开事实。配置按 `projectId, taskId` 限定，只交给受信 Agent。显式 `mode: "dsh"` 保留中台筛选和设备授权流程。

新版网页创建的任务使用 `params.stages`，客户端还要声明 `canReportTenderStages`。API 创建时传非空数组，例如 `{"keywords":["护栏"],"stages":["intent","notice","award"],"extraFields":["长度","材质"]}`。支持最多 20 个补充字段名，每个最多 40 字。全选时传下表全部类型。未指定 `stages` 的旧表单仍按 `stage` 执行，旧版 `all` 只表示采购公告和正式中标结果。

| 范围 | 线索类型 |
| --- | --- |
| 前期 | `approval` 立项批复、`intent` 采购意向、`plan` 招标计划 |
| 招采 | `notice` 采购招标、`change` 更正澄清、`candidate` 候选公示、`award` 正式中标成交 |
| 履约 | `contract` 合同、`progress` 施工动态、`subcontract` 二次采购或分包、`acceptance` 验收完工 |
| 其他 | `failed` 流标废标或终止、`other` 其他或待核实 |

| 工具 | 操作 |
| --- | --- |
| `beacon_task_list` | 按授权查单。选择授权窗口内的待领取任务，后续调用都传同一组 `orderId, attemptId`。 |
| `beacon_task_claim` | 领取即进入执行中。获取 `collection` 中的客户需求、条件和 `resultFields` 表单。自主选择公开来源和调查方式，只读执行，可直接完成。 |
| `beacon_task_status` | 核对停止指令、截止时间、进度和已接收明细数量 |
| `beacon_task_progress` | 传 message，可附本批 tenders。请核对回执再决定是否继续 |
| `beacon_task_finish` | 传 message、coverage 调查覆盖依据和最后一批 tenders。无新增传空数组。技术受阻未调查不能声称完成 |
| `beacon_task_interrupt` | 传 cause 和 message，保留已验收明细 |

客户端负责分配递增 seq 并重传原始事件。重新组织同一批内容再提交属于新报告，可能计入上限。

多阶段模板每份公告每个标包一条，必填 `title`（公告标题或可辨认的线索名称）。优先提供 `kind, url, source, published, projectName, code, lot, region, buyer, agency, amount, scope`。可补充 `expected`（预计采购时间或工期）、`deadline`（北京时间 YYYY-MM-DDTHH:mm）、`qualification, summary, channel, evidence, references`。候选单位填 `candidates`，仅正式结果填 `supplier`。参与单位、公告公开工作联系人、补充字段分别用 `parties, contacts, extras`。不得上传凭据、截图、私人联系方式或非公开资料。

缺项、日期不完整、发现阶段与模板不符时保留发现并提示核实，`stats.incomplete` 统计有提示的回报条数。只要授权、结构和链接安全校验通过，每次发现都在原始回报存档。同一客户下同阶段、同标包的重复发现关联到已收录线索，不覆盖人工内容。已下发的旧表单仍需 `kind, title, url, buyer`，正式结果另填 `supplier`。

以下手动操作使用中台 Web 会话并校验项目是否存在。

| 请求 | 行为 |
| --- | --- |
| `POST /api/tenders/search` | 传 `projectId, sector, stage, province, industry, keyword, period, page`。政府采购、工程建设对应 02、01。阶段为 all 或上表任意一种。notice 和 award 使用平台过滤，其他类型按当页标题识别。近三天、十天、一月、三月对应 02 至 05。页码从 1 开始。返回当页 `rows, scanned, hasMore`。同时传关键词和行业时，行业仅过滤当页标题及行业标签。 |
| `POST /api/tenders/reports` | 传 `projectId`，另传 `leadId` 或 `orderId` 其中一个。按最新入库顺序返回最多 30 条原始回报 `rows`。有下一页时将返回的 `before` 传入下一次请求。上线前未留存的历史回报不补造。 |
| `POST /api/tenders/detail` | 传 `projectId, url`。仅访问交易平台固定公告路径，返回纯文本 `text` 和截断标记 `truncated`，不保存原文。其他来源由操作者粘贴正文。 |
| `POST /api/command` | 传 `{op:"tender", projectId, tender}`，对象字段见 [TenderDraft](../packages/core/tenders.ts)。更新还需顶层 `id, version`，版本冲突后重新核对。公告类型见上表，跟进状态 new、follow、archived。截止时间用北京时间 YYYY-MM-DDTHH:mm。 |

线索保存在 `State.tenders`，旧库缺省为空。按项目和标包去重，关联时核对采购人、编号与标包。手动保存不触发派单。查询受限时转到原站核对。

## 抖音评论区获客 v2.0

抖音评论区新单以完成本渠道额度为目标。有可用额度且现场允许时，在原轮自主调整方向继续推进。用 progress 汇报进展。达标后用 beacon_task_finish 收尾。未达标时 finish 默认只结束本轮，保留原单余量。确需提前结束渠道才显式传 roundOnly=false 并说明原因。仅正常收尾、无未决且授权有效时，下一渠道才可领取。暂停、中断、到期或事后补证不会自动开启下一渠道。

普通对象和页面异常留在本轮处理。临时技术中断用 interrupt 并传 temporary，原 DSH 对话可按授权恢复同单，新轮先核实身份、未决及余量。已达标但中断在交接前，可恢复原单核对收尾，不增加写入额度。同批同账号的第二渠道经明确安排后可在第一渠道原对话领取，须使用第二单自己的编号、授权和工具。 状态中 roundEnded 表示此轮结束，control 表示当前控制信号。channel.remaining 为距目标的差额，available 为当前获准新增量，pending 为未决占用，awaitingHandoff 表示已达标待交接。finishKeepsRemainder 为真时，省略 roundOnly 与传 true 一样保留未达标余量。状态 progress.advisories 提供重复异常提示，allowed 与 progress.available 分别表示当前授权动作和扣除未决后的可用量。

- 统一配置模板为 dy_comment。dyChannels 选择 comment（仅留言，默认）、dm（仅私信）、comment_dm（先留言）或 dm_comment（先私信）。limit 和 dmLimit 分别设置每账号留言、私信目标，默认各 10 人。perNoteLimit 和 dmPerNoteLimit 分别设置单作品人数上限，默认 3 和 10。criteria 可选填筛选要求，replyHint、message 分别是留言和私信的语义参考。
- 下发时可在已配置的渠道内选择子集或调整顺序。各账号并行，同一账号每渠道一单，在同一时间窗口内顺序执行。前一阶段达标或主动正常收尾且无未决时可进入下一阶段。实发只计确认结果。历史单沿用已冻结授权，原 dy_comment_dm 兼容单独私信。 调度和计划可传 dyChannels。同一项目跨作品、跨账号按用户分别去重，留言和私信各一次。两个渠道独立计算作品进度和额度，未决只占对应渠道。是否值得再次联系由 Agent 根据对话和明确拒绝等情况判断。
- dySearch 记录关键词、首屏结果与本轮首次见到的作品数。read.reading 记录标题、检索词、已读数及页面提示。dyUnavailable 记录未加载或无法识别，不算已读。processed.excluded 可传作品累计分类数量 history、irrelevant、weak、promotion、chat、technical、remaining，不提交候选名单。
- dy_comment 新实发单使用 generated 授权，要求组件包含 dy-reply.js。comment 接受 commentId、单行 text（1 至 300 字符）、reason 和可选 tags。旧 pool 授权沿用 template。
- 同项目不同账号可使用独立 Profile 并行执行。任务状态请求可附 work，含 noteId 和至多 100 个 users。活动会话返回该作品的实时额度、受保护用户和调查进度。最终提交仍在中台事务内按项目去重，按渠道核算已确认和未决占用。
- dy_comment_dm 的 dismiss_inbox 接受原 commentId，仅可收起已打开主页上的消息列表。review_message 接受本单未决私信的 operationId，仅回读原对象、原文与回执。跨轮先核实原作品和原评论。无法确认时保留未决，不产生第二次提交。

- dy_comment 仅允许 comment，dy_comment_dm 仅允许 message。两者均在原作品处理，不接受 candidate。新客户端用 check、list_pages、open_note、read_comments 复核现场。未授权真实提交时不能创建执行单。
- 领取时 dyWorkProgress 提供按作品汇总的未完成进度。search 和 list_notes 的作品行及 read_comments 的 progress 包含 state、processed、comments、confirmed、pending、limit、available。后四项按项目、渠道和作品计算。原评论 protected 是跳过提示，最终许可由中台和本机共同核对。
- read.key 为数字作品编号。阅读只记录已读作品，不附 survey，不修改作品处理状态。processed 明确提交 state、noteId、reason 和 comments，done 与 empty 才计入已处理历史。状态查询 work 和作品 progress 分开返回 processed 与 locked。抖音新单的 processed 表示本渠道有完成历史，locked 表示作品受保护。Agent 可回看已调查作品，核实原评论后，在剩余额度内联系本渠道尚未联系且未受保护的对象。旧单按冻结授权执行。重复回传使用原序号。read、processed 和对应 proof 的响应附 workQuota，含 noteId、confirmed 和 pending。
- 仍沿用协议 2 和原渠道执行 ID。无须改写历史单或重建数据库，保留原阅读回执格式。只在新客户端使用新增工具字段。只读采集仍用 dy_leads。

## 小红书留言和评论私信的首联审核

仅在领取时 `policy.xhsOutreach` 为 `project-v1` 时使用。按本渠道工具目录传入 `commentId`、`reason` 和 `review`。留言 `comment` 和首信 `message` 审核最终 `text`，私信前置 `follow` 另传 `draft` 预审首信，不输入、不发信。三个 review 字段都是逐字引用。

| 字段 | 引用内容 |
| --- | --- |
| `need` | 当前原评论中体现需求的片段，简短时可用全文 |
| `offer` | 拟发正文和项目 description 或本项目资料正文共有的业务短语。仅出现在参考话术里的内容不作依据 |
| `next` | 正文中引导站内交流的邀请或问题。私信直接邀请回答 |

审核失败不会取得写入许可。已确认关注但不能发信时，用原 followId 报告 skip。未决操作只允许复核。未启用此标记的旧单仍使用原参数，不追加权限。

## 获客项目管理 MCP

项目的 `purpose` 可选 `acquisition`（获客）、`research`（信息检索）、`talent`（人才沟通）、`other`（其他）。省略时新项目未分类，旧项目保留原类型。通过「编辑项目」明确用途，不能用获客工具给其他类别的项目改类。

[获客 Skill](../apps/web/public/skills/beacon-acquisition/SKILL.md) 使用中台 `POST /mcp` 的 `tools/list` 和 `tools/call`。五个工具仅处理获客项目，均不下发、不排期、不触发设备操作。

| 工具 | 参数与行为 |
| --- | --- |
| `beacon_project_get` | 空参数列出获客项目名称和 ID。传 `projectId` 返回项目资料、抖音和小红书绑定及评论区获客任务、`revision` 及配置页路径。 |
| `beacon_project_create` | 必填 `purpose: "acquisition"` 和 `name`，按需填写 `description`、`audience`、`keywords`、`xhsKeywords`、`xhsReplies`（小红书留言与首信的语义参考）、`dyReplies`（仅历史备查）。重名时返回错误。 |
| `beacon_project_update` | 必填 `projectId`、最新 `revision` 和至少一个修改字段。数组整体替换，省略项不变。账号绑定由表单维护。版本冲突后重新读取。 |
| `beacon_project_check` | 必填 `projectId`，可传 `kind`（`xhs_leads`、`xhs_comment_dm`、`dy_comment` 或 `dy_comment_dm`）、`taskId`、`account`、`deviceId`。只核对已存资料、绑定和设备上报状态，不能证明平台已登录。 |
| `beacon_task_create` | 必填 `projectId`、最新 `revision`、`kind`（`xhs_leads`、`xhs_comment_dm`、`dy_comment` 或 `dy_comment_dm`）和 `name`。已有该平台绑定时明确传 `accountIds` 数组。可传 `mode`、`bot`、`limit`、`keyword`、`perNoteLimit`、`strictKeywords` 和已发布的规范版本 ID 数组 `policyIds`。keyword 默认只指定起始词。strictKeywords 为 true 或 expandKeywords 为 false 时只查指定词，未填词则使用项目关键词。`expandKeywords` 仅小红书可用。小红书支持 `criteria`（最多 3000 字），留言用 `replyHint`，私信用 `message`（各最多 1000 字）。两者都是现场生成时的语义参考。未限定词时可结合项目资料自主检索。只新建配置，不接受授权或执行参数。 |

## 社交和招聘成果

- 按[运行架构](Beacon2运行架构.md)区分模板、写入权限和验收指标。查阅[互关](私信互关任务方案.md)、[抖音留言](operations/douyin-comments.md)、[抖音评论私信](operations/douyin-comment-dm.md)与[小红书](operations/xiaohongshu-human-ops.md)。
- 本机工具在写入前向中台登记 intent。按原操作追加 proof 后，[evidence](../packages/core/evidence.ts) 核验账号、对象、正文、归属和有效回执。明确拒收不计成功。结果未知保留保护，实际提交与技术异常分别记录。
- GET /api/state 返回业务摘要 businessRecords、已确认联系 contacts、独立互关记录 mutualRecords、线索和执行单。网页展示摘要，不下发本机连接凭据。公开测试站仍可查看业务资料，禁止写入密钥和非必要个人信息。
- 公告原始回报、已处理作品、已确认成果、去重与未决保护独立于过程清理。默认保留执行单 30 天，未决、仍需处理和被依赖的单据受保护。
