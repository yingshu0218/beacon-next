# Beacon

Beacon 让一个人从 Web 中台安排 Windows 和 macOS 电脑上的自动化任务。Beacon 管理项目、账号绑定、流程、执行单和成果。客户端调用 Ego Browser 执行操作，按任务选择固定脚本、Hermes、WorkBuddy 桌面版或本地 Agent（文件）。

**测试中台** [今日](https://test.fpigeon.fun/) · [下载中心](https://test.fpigeon.fun/#downloads) · [设备](https://test.fpigeon.fun/#devices)

## 获客类项目启动

在「项目 → 新建项目」手动选择项目类型，或进入 [AI 引导创建获客项目](https://test.fpigeon.fun/#projects/new/prepare)。当前引导适用于小红书评论区留言。信息检索、人才沟通等项目使用各自的人工配置。旧项目默认未分类，可在「编辑项目」确认用途。平台、账号和历史话术均不决定项目类型。

将「复制 AI 引导指令」粘贴到 Codex、Hermes 或 WorkBuddy 的对话中。可下载 [获客 Skill](apps/web/public/skills/beacon-acquisition/SKILL.md)，使用中台 [管理 MCP](docs/api.md#获客项目管理-mcp) 保存配置。未接入时可将整理好的内容填入表单。项目可分次保存，测试站只填写可公开的资料。

先写业务、服务范围和真实限制。没有人群限制可填「不限」。重点覆盖同行笔记、用户问法和相邻需求。逐条确认邀请私信的短回复。

在「小红书获客配置 → 配置账号」选择登录账号的电脑与 Ego Profile。在该环境的小红书网页版点「我」，粘贴地址栏中的个人主页链接或用户 ID。中台只保存链接中的用户 ID，公开测试站会显示 ID 和绑定环境。执行时客户端会再次核对登录身份。换号后请在「编辑任务」重新选择账号。

可先保存留言任务配置。保存不会创建执行单。实际下发或启用计划需另行授权。

## 先使用

1. 从下载中心安装对应的客户端。Windows x64 的 Beacon 自带桌面运行时、业务执行器和首版脚本。Ego 与 Hermes 的 Windows 安装文件也在同一个页面。Mac 测试版使用独立本机目录，不访问系统钥匙串，首次使用需要连接一次。
2. 客户端填写测试中台地址，点击「申请连接」。测试站自动接入，几秒后可在「设备」查看在线状态。关闭客户端窗口后仍在托盘或菜单栏工作，退出应用会停止运行。
3. 在 Ego 完成首次引导并登录业务账号。在「项目」填写平台账号和检测到的 Profile ID。
4. 固定脚本可独立运行。用 Hermes 时，开启本地 API，把地址、Bot 名称和 API 密钥填入客户端。用 WorkBuddy 桌面版时，在客户端「运行设置」点「接入 WorkBuddy」，刷新连接器后把「复制接单指令」的内容发给 WorkBuddy 新会话。详见[接入和状态说明](docs/发布与更新.md#workbuddy-桌面版)。
5. 从「任务与模板」建立项目任务。选择「日程」设置周期或在「今日」单次下发。涉及提交的执行单需要另行勾选授权。

**测试站对公网开放。** 任何访客都能看到真实数据、接入设备、更改设置和向真机派单。Hermes 可直接连接中台的 `/mcp`。请勿在项目、任务或知识库中填写密码、密钥或私密资料。

## 从中台检查设备

进入[设备页](https://test.fpigeon.fun/#devices)，选中已更新到 1.0.4 或更高版本的电脑。先看「组件自动验收」和「运行环境」，再选择 Ego Profile。1.0.5 起公开显示名称和编号，同名时请核对编号。「浏览器验收」在独立的本地测试页上输入、回读并清空固定文字。「绑定项目」预填设备及 Profile，填写账号并保存才生效。免登录站禁止通过诊断核验真实平台账号。

[只读诊断说明](docs/09-开发路线与验收标准.md#104-设备诊断)列出了每项检查能证明的范围。

## 设置任务运行目录

在[任务与模板](https://test.fpigeon.fun/#tasks)新建或编辑任务，按需填写「任务子目录」，例如 `易行千里/线索整理`。新任务留空时默认按「项目名 / 任务名」建立目录，同名自动加序号。旧任务保留原有路径。执行电脑上的 Beacon 默认在用户数据目录下创建 `workspaces`，点击客户端底部「运行目录」可打开。在「运行设置 → 任务运行根目录」可直接使用已有目录，也可以选父目录后填写新目录名称并保存。每台电脑独立设置。已有文件不会自动搬迁。

同一台电脑上，同一任务的不同 Agent 使用同一个目录。每次尝试单独存放在 `runs/<尝试 ID>`。中台只保存相对路径，已下发的单保留原来的路径。需要跨次复用文件时，请把账号或任务固定到同一台电脑。不同电脑不会自动同步文件。

### 使用 DeepSeek Harness 自动判断

1. 从[下载中心](https://test.fpigeon.fun/#downloads)安装 Windows 测试版，升级前从托盘退出旧版。在执行电脑上配置好 DSH 模型。在支持自动调用的 Beacon 客户端「运行设置 → DeepSeek Harness」点「重新检测模型」，核对服务商和默认模型。检测只读取配置，实际调用时才验证授权和额度。
2. 勾选「允许中台自动调用本机 DSH」并保存。开启后中台可选择本机列出的模型。公开测试站的访客也能派单并消耗模型额度，使用完可关闭。更换中台地址后需要重新开启。
3. 在中台任务里选「DeepSeek Harness（DSH）」和「DSH 模型」。多个账号只列出每个账号都能使用的模型。保存任务不会派单。下发后模型固定，DSH 只提供判断，浏览器操作和话术核对仍由 Beacon 负责。

### 让本机 Agent 手动接着执行

1. 打开执行电脑上的 DeepSeek Harness，任务中选择「DeepSeek Harness（DSH）→ 手动文件」。其他本机应用选择「本地 Agent（文件）」。子目录可以留空。保存和下发分开操作。
2. 任务开始后，在该电脑的 Beacon 队列点「复制任务指令」，粘贴给已获准读写这个目录的本机 Agent。Beacon 不会自动启动外部程序。请求可能含业务资料，只交给可信的 Agent。
3. Agent 读取当前请求并写回判断，Beacon 校验后继续执行。中途换 Agent 时，先停掉上一个 Agent，再把同一执行单的指令交给下一个。每步最多等 5 分钟，最迟到执行窗口结束。详见[文件约定](docs/api.md#本地-agent-文件接入)。

## 仓库

| 目录 | 职责 |
| --- | --- |
| [apps/web](apps/web) | React 中台、设备时间轴、任务编辑、调度和数据中心 |
| [apps/server](apps/server) | Fastify、单进程 SQLite、设备协议、管理 MCP、业务同步 |
| [apps/client](apps/client) | 桌面启动器、设备授权、本地队列、验签更新、本机 MCP |
| [packages/core](packages/core) | 类型、任务快照、调度规则与结果处理 |
| [packages/runtime](packages/runtime) | Hermes、WorkBuddy 与本地 Agent 判断、七项任务和写操作回执 |
| [components/ego](components/ego) | Ego 浏览器入口、拟人操作、站点定位与读回 |
| [scripts](scripts) · [deploy](deploy) | 构建、签名、打包、测试环境部署及线上检查 |

## 本机开发

Windows 端 Codex 主导开发、调试、发布维护和 GitHub 同步，Mac 端按需协助。参见[项目约定](AGENTS.md)和[开发分工与交接](docs/handoff.md)。

需要 Node.js 24.12 或更高版本与 npm。在仓库根目录执行以下命令。

```sh
npm ci
npm run check
npm test
npm run build
export BEACON_ORIGIN=http://127.0.0.1:9601
export BEACON_PUBLIC_DEBUG_ORIGIN="$BEACON_ORIGIN"
npm start
```

打开 http://127.0.0.1:9601 即可直接使用。本机数据默认保存在 `.local/db`。使用前端热更新时，将这两个变量都设为 `http://127.0.0.1:5173`，重启服务，另开终端执行 `npm run web`。未开启公开测试时，服务端默认要求管理会话，详见[部署说明](docs/发布与更新.md)。

没有签名私钥的构建可用于 Web、服务端和源码测试。首次独立发行请按[构建与部署](docs/发布与更新.md)初始化自己的签名信任。已有中台只接受它所信任的签名。

## 文档

- [产品和系统设计总纲](docs/00-产品与系统设计总纲.md)
- [首版验收与使用边界](docs/09-开发路线与验收标准.md)
- [Web 接口](docs/api.md) · [客户端与管理工具](docs/发布与更新.md)
- [Ego 操作规范](docs/operations/ego-operation-guide.md) · [执行说明](docs/operations/ego-executor-instructions.md)
- [界面规范](DESIGN.md) · [逐页设计样例](STITCH-PROMPTS.md)
