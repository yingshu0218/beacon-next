# Web 对接协议

从 `packages/core/model.ts` 导入类型、templates 和 emptyState。网页使用同源 JSON，每 5 秒读取 GET /api/state。GET /api/downloads 公开返回 Asset[]，url 为相对站点根目录的路径。错误返回 HTTP 4xx {error:string}。

公开测试站无需会话，访问网页、调用 /mcp 和接入设备均无需人工校验。GET /api/state 与 POST /api/command 在真实 State 上附加 publicDebug 布尔值。客户端 POST /api/pair 后携带返回的 token 轮询 /api/pair/status，测试站首次轮询即接入，不产生待审批记录。凭据仅用于对应设备，不会写入 Web 状态。

关闭公开测试时，管理访问使用 POST /api/login {password}、POST /api/logout {} 和 HttpOnly 会话。设备走短码审批，管理 MCP 验证 Bearer 密钥。

POST /api/command 直接返回最新 State。请求如下，保存对象没 id 就创建。仅任务、文档保存时版本号自动递增，文档同 id 的各版本都在 documents；tasks 只列最新版本。空 projectId 表示全局资料。时间为 epoch ms。

- {op:'project',project:Project} 账号 account 填平台账号标识，profile 填 Ego Profile ID，deviceId 可空
- {op:'task',task:Task} 新任务 nodes 默认 [{type:'run',label:'运行业务流程'}]，可前后加等待 min/max 秒、循环 count 次和 if 分支 children，最多 3 层。params 可高级 JSON 编辑，常用 keyword、intent 字符串数组（keyword 为单字符串）、message、target、job（岗位对象）、companies（职位名到公司名的映射）、criteria（筛选要求）、reply（聊天话术）。bot 默认 default。mode 默认为 hybrid。
- {op:'run',taskId,deviceId,start,minutes,write,offline,group,conflict,dependsOn} 除 taskId 均可省略，deviceId 空串自动分配，start 默认立即，minutes 默认 60；write 默认 false 必须显式确认，每单真实外部提交权限；评论采集永远只读；dependsOn 为前置执行单 id。header Idempotency-Key 可选。
- {op:'plan',plan:Plan} 保存周期计划或单次计划，启用自动生成当天执行单。编辑影响未下发的后续实例。{op:'move',id,start} 仅改一次，限未被领取的单。
- {op:'control',id,action:'pause'|'resume'|'stop'|'retry'} 作用于执行单
- {op:'approve',id} 或 {op:'reject',id} 对应 pending 注册，提示用户先比对客户端上的 code。{op:'device',id,name?,capacity?,group?,paused?,autoUpdate?,component?} 指定组件版本、暂停接新任务等
- {op:'doc',doc:Doc} 文档保存。{op:'component',version} 选中已签名版本作默认
- {op:'sync',target:'飞书'|'腾讯文档'|'' ,url:string} 设置业务表单接收地址（HTTPS）。{op:'retrySync',id?} 指定 lead.id 或全部未同步
- GET /api/export.csv 下载线索。POST /api/key {} 返回 {token}，仅显示一次。公开测试站的密钥用于发布签名组件，与正式站密钥独立。
- stats 常用键 read（已读笔记/视频/简历等）、comments、duplicates、discarded、leads、sent、posted。step 从 0 开始，对应 templates[kind].steps 的下标。设备 env 形如 {"Ego Browser":"已就绪","Hermes":"已连接"}。
- 页面只展示中台真实数据。初始请求失败时显示重试入口，不回退到样例数据。
