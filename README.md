# Beacon

Beacon 让一个人从 Web 中台安排 Windows 和 macOS 电脑上的自动化任务。Beacon 管理项目、账号绑定、流程、执行单和成果。客户端调用 Ego Browser 执行操作，按任务选择固定脚本、Hermes 或 WorkBuddy 桌面版。

**测试中台** [今日](https://test.fpigeon.fun/) · [下载中心](https://test.fpigeon.fun/#downloads) · [设备](https://test.fpigeon.fun/#devices)

## 先使用

1. 从下载中心安装对应的客户端。Windows x64 的 Beacon 自带桌面运行时、业务执行器和首版脚本。Ego 与 Hermes 的 Windows 安装文件也在同一个页面。Mac 测试版使用独立本机目录，不访问系统钥匙串，首次使用需要连接一次。
2. 客户端填写测试中台地址，点击「申请连接」。测试站自动接入，几秒后可在「设备」查看在线状态。关闭客户端窗口后仍在托盘或菜单栏工作，退出应用会停止运行。
3. 在 Ego 完成首次引导并登录业务账号。在「项目」填写平台账号和检测到的 Profile ID。
4. 固定脚本可独立运行。用 Hermes 时，开启本地 API，把地址、Bot 名称和 API 密钥填入客户端。用 WorkBuddy 桌面版时，在客户端「运行设置」点「接入 WorkBuddy」，刷新连接器后把「复制接单指令」的内容发给 WorkBuddy 新会话。详见[接入和状态说明](docs/发布与更新.md#workbuddy-桌面版)。
5. 从「任务与模板」建立项目任务，先核对只读执行结果。选择「日程」设置周期或在「今日」单次下发。涉及提交的执行单需要另行勾选授权。

**测试站对公网开放。** 任何访客都能看到真实数据、接入设备、更改设置和向真机派单。Hermes 可直接连接中台的 `/mcp`。请勿在项目、任务或知识库中填写密码、密钥或私密资料。

## 仓库

| 目录 | 职责 |
| --- | --- |
| [apps/web](apps/web) | React 中台、设备时间轴、任务编辑、调度和数据中心 |
| [apps/server](apps/server) | Fastify、单进程 SQLite、设备协议、管理 MCP、业务同步 |
| [apps/client](apps/client) | 桌面启动器、设备授权、本地队列、验签更新、本机 MCP |
| [packages/core](packages/core) | 类型、任务快照、调度规则与结果处理 |
| [packages/runtime](packages/runtime) | Hermes 与 WorkBuddy 判断、七项任务和写操作回执 |
| [components/ego](components/ego) | Ego 浏览器入口、拟人操作、站点定位与读回 |
| [scripts](scripts) · [deploy](deploy) | 构建、签名、打包、测试环境部署及线上检查 |

## 本机开发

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
