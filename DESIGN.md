---
version: alpha
name: Beacon
description: 个人自动化工作台。用同一套时间线、状态和业务数字，连接 Web 中台与 Windows、macOS 执行客户端。
colors:
  primary: "#4940DA"
  on-primary: "#FFFFFF"
  primary-hover: "#3730AC"
  selected: "#EEEDFF"
  surface: "#FFFFFF"
  surface-muted: "#F6F7FA"
  on-surface: "#161A24"
  secondary: "#525C70"
  divider: "#DFE2E8"
  running: "#244BC0"
  running-bg: "#E9EFFF"
  attention: "#905009"
  attention-bg: "#FFF2DD"
  success: "#087451"
  success-bg: "#E4F7ED"
  error: "#AA2C3B"
  error-bg: "#FFEDEF"
typography:
  headline-lg:
    fontFamily: Noto Sans SC
    fontSize: 26px
    fontWeight: 600
    lineHeight: 36px
  headline-md:
    fontFamily: Noto Sans SC
    fontSize: 18px
    fontWeight: 600
    lineHeight: 28px
  body-md:
    fontFamily: Noto Sans SC
    fontSize: 14px
    fontWeight: 400
    lineHeight: 22px
  label-md:
    fontFamily: Noto Sans SC
    fontSize: 14px
    fontWeight: 500
    lineHeight: 20px
  body-sm:
    fontFamily: Noto Sans SC
    fontSize: 13px
    fontWeight: 400
    lineHeight: 20px
  data:
    fontFamily: IBM Plex Mono
    fontSize: 13px
    fontWeight: 500
    lineHeight: 20px
rounded:
  sm: 4px
  md: 6px
  lg: 10px
spacing:
  xs: 4px
  sm: 8px
  md: 12px
  lg: 16px
  xl: 24px
  xxl: 32px
motion:
  state-change:
    duration: 120ms
    timingFunction: ease-out
  panel-enter:
    duration: 180ms
    timingFunction: ease-out
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    typography: "{typography.label-md}"
    rounded: "{rounded.md}"
    height: 36px
  button-primary-hover:
    backgroundColor: "{colors.primary-hover}"
    textColor: "{colors.on-primary}"
  navigation-selected:
    backgroundColor: "{colors.selected}"
    textColor: "{colors.primary}"
    rounded: "{rounded.md}"
  table-row:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.on-surface}"
    typography: "{typography.body-md}"
    height: 44px
  table-header:
    backgroundColor: "{colors.surface-muted}"
    textColor: "{colors.secondary}"
    typography: "{typography.body-sm}"
  separator:
    backgroundColor: "{colors.divider}"
    height: 1px
  status-running:
    backgroundColor: "{colors.running-bg}"
    textColor: "{colors.running}"
  status-attention:
    backgroundColor: "{colors.attention-bg}"
    textColor: "{colors.attention}"
  status-success:
    backgroundColor: "{colors.success-bg}"
    textColor: "{colors.success}"
  status-error:
    backgroundColor: "{colors.error-bg}"
    textColor: "{colors.error}"
---

# Beacon 2.0 设计规范

## Overview

Beacon 让一个人管理多个业务项目和多台执行电脑。用户在 Web 中台安排工作，或通过 Hermes 提出请求。Beacon 把执行单交给 Windows 或 macOS 客户端。Hermes 通过 Beacon 调用 Ego Browser，客户端把进度、业务结果和异常传回中台。

打开「今日」，用户要能一眼回答三个问题。**哪台电脑正在做什么？哪里需要我接手？今天拿到了什么结果？** 先给出项目、任务和业务数量，再按需展开工具、版本与日志。

首个场景是「鹭米音乐」的小红书评论线索采集。用户选定项目和设备，下发执行单，看见已读笔记与有效线索，点开一条评论核对出处，再查看飞书或腾讯文档的同步结果。保留从线索返回执行单、从执行单定位设备的路径。

界面安静、精确，适合全天打开。最有辨识度的画面是白色工作区上的**设备时间轴**。一条细靛蓝竖线穿过各台电脑的日程，标出此刻。点选时间块，下方立即显示对应执行单的步骤和成果。让时间、对象和结果自然对齐。

## Colors

默认浅色。主工作区用白色，侧栏和表头用冷灰。正文用墨黑，次要信息用石墨灰。品牌标识沿用靛蓝圆角方底、白色向上折线和顶端圆点，旁边只写 Beacon。

| 颜色 | 表达什么 | 同时出现的形状或文字 |
| --- | --- | --- |
| 靛蓝 | 可以操作或当前选中 | 主按钮、选中行边线、焦点框、当前时刻 |
| 蓝 | 有执行进度 | 播放图标、执行中、已完成的进度段 |
| 琥珀 | 等人处理或等待确认 | 警示图标、具体原因、处理入口 |
| 绿 | 已有确定回执 | 对勾、已完成、已同步 |
| 红 | 失败或有中断风险的操作 | 错误图标、失败原因、紧急停止 |
| 灰 | 计划中、暂停、离线或数据未知 | 时钟、暂停或断连图标，加准确状态名 |

颜色只落在必要的位置。一个时间块用浅底和左侧短色条表达状态，选中时增加靛蓝轮廓。不能只靠颜色区分状态。

## Typography

简体中文优先。中文使用思源黑体，macOS 可用苹方，Windows 可用微软雅黑。页面标题 26 px，区块标题 18 px，正文和按钮 14 px，表头及时间 13 px。标题克制，任务名比设备编号醒目。

时间、版本、执行单号使用等宽字体。表格数字按位对齐，单位跟随数字。显示「已读 6 / 10 篇」「新增 18 条线索」，让人知道进度按什么计算。评论原文用常规正文字体，允许换行。

## Layout

### Web 中台

以 1440 × 900 为基准。左侧 208 px 固定导航，顶部放品牌，底部放「设置」。主区顶栏 56 px，左侧为面包屑与项目范围，右侧为中台连接状态和最近更新时间。页边距 24 px，区块间距 24–32 px，行内间距 8–12 px。

| 导航组 | 入口 |
| --- | --- |
| 运行 | 今日、日程、执行中心 |
| 业务 | 项目、任务与模板、数据中心 |
| 资源 | 设备、组件库、知识库 |

「今日」首行放日期、简短汇总和「新建执行单」。其下是横跨主区的设备时间轴。再下方左侧约占三分之二，展示选中执行单，右侧放「待人工」及「最新线索」。执行异常与线索都能直接打开。首屏应同时看见运行中的步骤、阻塞原因和至少一条评论原文。

在 1280 × 720 下可收起导航，优先保留执行进度和异常。窄屏把时间轴改成按设备分组的时间列表，详情单独打开，返回时保留原筛选和位置。密集的节点编排留给桌面宽屏。

### 本地客户端

以 880 × 600 的轻量窗口为基准。顶部只写本机名称、中台连接与同步时间。主区显示本机队列和当前步骤，侧区显示运行环境，底部保留「查看日志」「紧急停止」。Windows 使用系统托盘，macOS 使用菜单栏，遵循各自的窗口控件和快捷键习惯。关闭窗口后在后台继续工作。

## Elevation & Depth

列表和时间轴直接铺在工作区，用留白、表头底色和 1 px 分隔线建立层次。查看详情时优先用相邻面板，保留所选行。仅下拉菜单、浮层和确认框使用柔和阴影。需要确认影响范围时才遮挡背景。

## Shapes

状态标签圆角 4 px，按钮和输入框 6 px，独立面板和弹窗 10 px。图标采用 16–20 px 单色线性图形，笔画粗细一致。执行步骤使用小圆点与细线连接，当前步骤用空心环，完成步骤用勾，异常步骤用警示图标。

## Motion & Micro-interaction

悬停和选中反馈 120 ms，侧面板进入 180 ms。新回执只更新对应数字和步骤。用户正在读历史或编辑参数时，保持滚动位置、焦点和草稿。新记录积累后提示「有 3 条新记录」。支持减少动态效果，避免持续闪烁和自动滚屏。

## Voice & Content Strategy

文案具体、简短。先说发生了什么，再告诉用户能做什么。界面保留 Beacon、Hermes、Ego Browser、MCP 等专名。首次出现 Profile 时写「浏览器环境（Profile）」。

| 名称 | 在界面中的含义 | 显示样例 |
| --- | --- | --- |
| 任务模板 | 可以复用的工作方法 | 小红书评论线索采集 |
| 任务 | 某个项目长期要做的工作 | 鹭米音乐 · 吉他课评论采集 |
| 执行计划 | 何时重复、使用哪些资源 | 工作日 09:00，优先 Windows 01 |
| 执行单 | 这一次工作的范围与结果 | B-1215-01 · 读取 10 篇笔记 |
| 执行记录 | 一张单的某次实际运行 | 第 2 次运行 · 09:18 恢复 |
| 台账 | 多次运行累积的业务事实 | 已确认开聊的候选人 |

按钮写清结果，如「保存计划」「下发执行单」「只改这一次」「查看原文」。日期使用「12 月 15 日 周二」，日程标明时区，时间使用 24 小时制。真实的零写 0，未收到数据写「尚未回报」。

| 场景 | 界面文案 | 操作 |
| --- | --- | --- |
| 首次进入 | 还没有项目。先添加业务资料，再选择要运行的任务。 | 新建项目 |
| 加载中 | 正在读取设备状态… | 保留表头，显示占位行 |
| 筛选为空 | 当前条件下没有执行单。 | 清除筛选 |
| 账号失效 | 诚猎通登录已过期。请在 Mac mini 01 重新登录。 | 重新检查 |
| 刷新失败 | 暂时无法更新。当前显示 09:24 的数据。 | 重试 |
| 设备离线时请求停止 | 停止请求待送达。设备最后于 09:24 回报，可能仍在执行。 | 查看设备 |
| 对外操作结果不明 | 尚未确认发送结果。请先核对原记录，避免重复发送。 | 查看记录 |

## Components

### 执行单与设备时间轴

- 每台设备一行，左侧固定名称、连接状态和已用并发数。上方统一时间刻度，实色段表示实际运行，浅色段表示预计剩余时间，虚线框表示尚未开始。并行任务分行。过短的时间块只放简称，点选可读全称。
- 在「日程」中拖动时间块时同步显示预计结束时间、资源冲突及可用时段。键盘用户可直接编辑时间。区分「只改这一次」和「修改周期计划」。保存时间与下发执行单分开。
- 执行详情固定项目、任务、设备、当前步骤和成果入口。按次切换执行记录，展开某一步查看输入、结果和证据。重试沿用原单，已确认成果只计一次。

### 项目、任务与编排

一个项目可接入多个平台。每个项目在同一平台绑定一个独占账号，任务自动继承。项目先填业务简介、目标用户与关键词，其他选项按需展开。全局知识库与项目资料分开，支持文件、Markdown 和版本记录。

| 平台 | 首版任务模板 |
| --- | --- |
| 诚猎通 | 岗位上架、每日开聊、聊天跟进 |
| 小红书 | 评论线索采集、私信互关 |
| 抖音 | 评论线索采集、私信互关 |

任务支持固定脚本、脚本与 Hermes 协作、Hermes 自主执行。节点编辑器左侧放组件库，中间为可缩放的连线画布，右侧展示选中节点的参数、输入输出和失败处理。组合节点可展开。顶部保留版本、预估耗时、预演和保存草稿。预演使用样例，不触发真实对外操作。

### 数据中心

线索表优先显示评论原文、昵称、来源、发现时间和同步状态。点开侧栏查看关键词、必要上下文、初筛依据、原文链接和关联执行单。可按项目、平台、时间与同步结果筛选。飞书多维表格和腾讯文档作为可选输出，失败时只重试未成功同步的记录。

有初步意向就保留。**一条有效评论算一条线索**，同一人发三条有效评论算三条。仅重复读取同一条原评论时去重。无意向内容只记数量。采集与私信互关独立配置，采集完成不会自动联系用户。

### 设备与组件

设备在线、Hermes 可用、模型连接、Ego Browser、本地 MCP、账号登录与同步状态分行展示。一个 Profile 可承载多个平台，按配置和可用资源决定并发。选择设备时标明可用原因或缺失条件。Windows 与 macOS 共用任务模板。

组件列表展示版本、适用系统、验证结果、更新策略和影响设备。发布前预览影响范围，运行中的执行单保留原版本。设置中分别展示本地备份、远程 Git 备份和业务数据同步的最近结果。

### 操作与可访问性

每个操作区只放一个实心主按钮。次要动作使用描边或文字。提交中保留按钮宽度，避免重复下发。输入框始终有标签，错误紧贴字段。键盘焦点使用 2 px 靛蓝描边，弹窗关闭后焦点回到触发处。正文与背景对比度至少 4.5:1，触摸区域至少 44 × 44 px。

## Do's and Don'ts

- 首屏留给正在做的事、异常和已拿到的结果。避免欢迎横幅、整排统计卡、装饰图表、发光渐变和机器人形象。
- 显示最后一次确认的事实。设备在线不代表账号就绪，已下发不代表已接收，发出停止请求也不代表已经停止。
- 离线时显示本地授权期限、余量和待同步数量。到期暂停，在设备确认前避免重复改派。本机紧急停止始终可达。
- 保持个人工作台的范围。首版省去组织架构、计费、员工管理、聊天首页、线索评分、存疑复核队列和完整 CRM。
- 样稿使用虚构数据。页面、日志和证据预览均隐藏密码、令牌与浏览器登录凭据。
