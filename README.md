# Beacon

Beacon 让一个人从 Web 中台安排 Windows 和 macOS 电脑上的自动化任务。员工在授权范围内自主工作。Beacon 保管项目、账号绑定、流程、执行单和成果，客户端在本机调用 Hermes 与 Ego Browser。

**测试中台** [今日](https://test.fpigeon.fun/) · [下载中心](https://test.fpigeon.fun/#downloads) · [设备](https://test.fpigeon.fun/#devices)

## 先使用

1. 从下载中心安装对应的客户端。Windows x64 的 Beacon 自带桌面运行时、业务执行器和首版脚本。Ego 与 Hermes 的 Windows 安装文件也在同一个页面。
2. 客户端填写中台地址。登录网页，在「设备」中比对六位短码并授权。关闭客户端窗口后仍在托盘或菜单栏工作，退出应用会停止运行。
3. 在 Ego 完成首次引导并登录业务账号。在「项目」填写平台账号和检测到的 Profile ID。在 Hermes 选择模型并启用本地 API，将地址、Bot 名称和 API 密钥填入客户端。固定脚本可独立运行。
4. 从「任务与模板」建立项目任务，先核对只读执行结果。选择「日程」设置周期或在「今日」单次下发。涉及提交的执行单需要另行勾选授权。

未登录时为本地演示。真实中台从空白业务数据开始。测试凭据单独交付，生成管理 MCP 密钥的入口在「设置」。

## 仓库

| 目录 | 职责 |
| --- | --- |
| [apps/web](apps/web) | React 中台、设备时间轴、任务编辑、调度和数据中心 |
| [apps/server](apps/server) | Fastify、单进程 SQLite、设备协议、管理 MCP、业务同步 |
| [apps/client](apps/client) | 桌面启动器、设备授权、本地队列、验签更新、本机 MCP |
| [packages/core](packages/core) | 类型、任务快照、调度规则与结果处理 |
| [packages/runtime](packages/runtime) | Hermes Bot 路由、七项任务和写操作回执 |
| [components/ego](components/ego) | Ego 浏览器入口、拟人操作、站点定位与读回 |
| [scripts](scripts) · [deploy](deploy) | 构建、签名、打包、测试环境部署及线上检查 |

## 本机开发

需要 Node.js 24.12 或更高版本与 npm。在仓库根目录执行以下命令。

```sh
npm ci
npm run check
npm test
npm run build
export BEACON_PASSWORD="$(openssl rand -hex 24)"
npm start
```

打开 http://127.0.0.1:9601 。登录使用当前终端配置的 BEACON_PASSWORD。前端热更新另开终端执行 `npm run web`。本机数据默认放在 `.local/db`。生产数据放在中台的服务目录。

没有签名私钥的构建可用于 Web、服务端和源码测试。首次独立发行请按[构建与部署](docs/发布与更新.md)初始化自己的签名信任。已有中台只接受它所信任的签名。

## 文档

- [产品和系统设计总纲](docs/00-产品与系统设计总纲.md)
- [首版验收与使用边界](docs/09-开发路线与验收标准.md)
- [Web 接口](docs/api.md) · [客户端与管理工具](docs/发布与更新.md)
- [Ego 操作规范](docs/operations/ego-operation-guide.md) · [执行说明](docs/operations/ego-executor-instructions.md)
- [界面规范](DESIGN.md) · [逐页设计样例](STITCH-PROMPTS.md)
