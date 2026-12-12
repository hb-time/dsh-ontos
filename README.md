# ProgramMatter

把任意系统的可操控对象投影成一条统一的 **Matter 总线**：恒定地址（`pm://<pack>/<kind>/<id>`）、恒定动词（13 个）、可观测状态（spec/status/meta）、受策略约束的写入（R0–R4、租约、互锁、审批）。本仓库是该能力在 **DeepSeek Harness (DSH)** 上的实现与工程化封装。

```text
packages/core    @local/pm-core   与宿主无关的运行时内核（Store / Hub / Policy / Lease / Intent / Binding / Control）
packages/host    @local/programmatter  可安装的 DSH 插件包：技能 + 28 类对象 Provider + 事件桥 + 投影 + Web 客户端
packages/console @local/pm-console     Console DSL 命令行（pmctl）
tests/           17 个离线套件、792 项检查（conformance 78、client 188、控件 70、registry 69、pack 65、console 54、泳道 50、可观测 53、执行记录 37、MCP 27 …）
scripts/         一键测试入口
```

## 能力概览

- **低延迟调和**：hub 的 Provider 调和改为**并发拉取 + 顺序应用**（总耗时=最慢 Provider 而非求和），并为低频 Provider 增加短 TTL 缓存（subagent 2s / plugin 3s / fs 1.5s）；`dsh/hub/self` 新增 R0 诊断动作 `sync_profile` 报告每个 Provider 的调和耗时（实测整次 sync 从 ~1000ms 降到 ~48ms，`select_model` 从 ~2s 降到 ~90ms）
- **对象模型**：28 个 `kind`（hub/tool/skill/job/session/agent/approval/fs/plugin/schedule/goal/cwd/workspace/permission/web/subagent/setting/command/mcp/team/pack/takeover/registry/execution/monitor/ui/event/model）
- **动词面**：`list query get describe relations create update delete invoke watch subscribe lease batch plan exec`（对外恒定 13 个 + 编排扩展）
- **安全层**：actor×risk 矩阵、预算、互锁、审批桥、dryRun、TTL 租约、`real|replay|shadow` 绑定、幂等键、deadline；`humanOnly` 决定只能由人类面（owner 浏览器 / 本地控制台）做出
- **投影面**：`pm` 工具（AI 入口）、MCP 12 工具、Console DSL（`pmctl` + 令牌鉴权的 `/pm-console`）、只读 HTTP/SSE（`/pm/status|objects|events`）、鉴权写回 RPC（`/pm-rpc/*`）
- **UI 控制面**：17 个前端控件作为 `pm://dsh/ui/<id>` 对象（desired `spec` ↔ observed `status`，含 cancel/send/open/kill 等动作）
- **多智能体泳道**：全局面板「工具」Tab 用 `IDLE / RUN / APPROVE` 三条泳道管理所有 live agent；卡片是纯状态面（标题/模型/队列/活动带/待决决定），**点卡片进入 Focus**（呼吸光环），底部浮出**共享聊天浮层（dock）**：无标题行，整个区域就是一个聊天栏（带底容器）：4 行多行输入框在上；同一行（发送行）**左右对称**：左下角是**模型选择（按供应商 optgroup 分组，只显示模型名）+ 思考深度选择**，右下角是 ▲/▼ 三角触发器（正上方弹出 排队/转向/注入 与 Timeline/Open/Cancel）+ 紧凑胶囊发送键（深底浅字，无独立 send 图标，五态样式；模型/effort 切换期间两者禁用并显示 spinner）；整体作为 Tools 列的**绝对定位页脚**（宽度 = `pmv2-body` 的 50% 并居中，随面板宽度/布局变化自动跟随；绝对定位保证上滑/下滑动效不改变页面高度、不产生滚动条），泳道列表在内部独立滚动；出现为「上滑 + 淡入」、退出为「下滑 + 淡出」（Y 位移 + 透明度）；发送成功后 1s 展示成功态再自动下滑隐藏并清除卡片 Focus；输入框不可拖拽缩放。待决决定仍在卡片上批准/拒绝/回答；**APPROVE 泳道已修复**：Web 端 answerer 先注册且结算后不再调用 `next()`，后注册的待决决定追踪器会被饿死（APPROVE 永远为空）——追踪器改为 `prepend` 最先监听并立即透传 `next()`，挂起审批/提问会真实进入 APPROVE；工具页顶部新增**待决事项置顶队列**（跨会话汇总所有待决决定，可直接批准/拒绝/选项回答/查看所属卡片，不受泳道筛选影响）；APPROVE 空泳道显示用途说明与最近 3 条决定，待决块显示已等待时长；队列「查看」在卡片不在屏（归档/筛选）时改为直接打开会话；多题提问显示进度与剩余题数，队列行可键盘（Enter/Space）聚焦、计数用 aria-live 播报；APPROVE 卡片活动带显示「等待你的决定 · 时长」，泳道头部待决数取队列全局口径并显示最长等待
- **工具面板工具栏**：泳道上方只有一行两个**无底色图标按钮**（悬停才出现底色）——左侧三横杠打开不透明弹层（`New Session` / `Refresh`，行高 34px、宽 224px、悬停高亮）；右侧筛选图标（自上而下由长到短、中心对齐的三条横线）打开**无底色筛选行**（无背景/无边框，控件直接落在面板底色上）、图标变为向上箭头；两个图标之间保持留空（不再显示标题与会话计数），筛选生效数与归档提示移入筛选栏。筛选参数含泳道开关、子代理、仅有活动、标题/路径搜索与重置
- **原生 mention 表达**：聊天栏的 mention 与 DSH 原生 composer 同构——输入 `@` 弹出**分组候选**（文件与文件夹 / 子智能体 / 对话；行 = 14px 引用图标 + 名称 + 右对齐的父目录或「位置 · 相对时间」，目录行带 Tab 下钻箭头与面包屑）；输入 `/` 弹出**分组候选**（添加 / 指令 / 技能；内置命令用宿主本地化标题（如「目标」「计划」「压缩」）、英文别名与描述，技能行带描述）。候选层复刻原生菜单（`--dsw-menu-surface-fill` + 背景模糊、`--dsw-elevation-prominent`、`--dsw-radius-lg`、4px 内边距、34px 行高、11px 分组/分节标题、共享键盘高亮、加载骨架、全部就绪且为空时自动关闭）。聊天框内同样原生：命令/技能是业务色**纯文字 chip**（如 `/目标`），文件/文件夹/会话是 **14px 图标 + 名称 chip**（`title` = 显示名），草稿里保留宿主规范文本；claim 命令（目标/计划/反馈/权限）选中后插入本地化 token chip 并显示原生灰色参数提示，回车时把本地化 token 翻译回宿主可解析的规范名（`/目标` → `/goal`）再执行；无参数命令（压缩/导出）选中即执行并消费 token。宿主 `/` 菜单里的 `file`、`model` 是**客户端 contribution**（不是 Host 命令），本面板不提供这两行——模型/effort 切换已经在 dock 发送行。面板/聊天栏的全部文案都按宿主 locale 快照的 `active` 语言**每次调用**选择本地 en/zh 字典（不再依赖 `bind()` 的命名空间翻译——注册被宿主拒绝时那会直接把 i18n key 画到界面上），并订阅 locale 快照，因此跟随 DSH 语言设置、切换后立即重渲染，也不会出现资源索引。
- **卡片上的实时活动**：RUN / APPROVE 卡片自带一条活动带——当前步骤、已运行秒数、最近事件名，以及最近 8 个事件的高低刻线（越慢越高）；点卡片（或「时间轴」）在同一张卡片内展开 `dsh/event` 瀑布，工具调用显示为带实测耗时的横条、未完成的显示为「运行中」脉冲。泳道轮询本身就用读动词续读事件环，控制台 `events <target>` 打印同一份时间线
- **Web 界面内 Console**：PM 状态条上的「控制台」按钮，输入脚本即刻执行（走鉴权 `/pm-rpc/console/execute`，与 CLI 同一套 DSL）
- **执行记录（Execution Ledger）**：`pm` 工具、UI 通道、Console、MCP 的每次调用都落一条记录（JSONL + 内存环，含 `traceId/requestId/callId`），以 `dsh/execution` 对象暴露，Console 里用 `history` 查看
- **可观测对象（Monitor）**：`pm://dsh/monitor/self` 聚合 health（live/ready/reasons）、metrics（含 `approvals`、事件桥计数 `dshEvents`）、派生 alerts 与最近事件；`PM_EXECUTION_FAILED` 只统计**意外**失败（`NOT_FOUND`/`NOT_SUPPORTED`/`PERMISSION_DENIED` 等预期拒绝不计入，仍可在 `executions.byCode` 查看）；配 `/pm/healthz`、`/pm/readyz`、`/pm/metrics`、`/pm/monitor`
- **DSH 状态覆盖**：Workspace 注册表（路径/标题/会话归属/顺序/归档/pin）与会话全量详情（live + 持久化冷会话：标题/模型/队列/上下文压力/goal/归档）都已对象化；29 个 Host 事件接入事件流
- **全局面板**：中央主面板（`main` slot + 侧边栏入口）四个 Tab：概览 / 工具（泳道）/ 执行记录 / 控制台
- **分发层**：`pm.pack.yaml` 目录扫描 + V1–V8 校验 + 本地注册表（sha256 摘要、Ed25519 签名）
- **技能**：`packages/host/skills/programmatter` 包含 SKILL.md、13 章规范、schemas、types、examples、templates

## 快速开始

```bash
# 依赖与工作区链接（无外部运行时依赖）
pnpm install --offline        # 或 npm install

# 全部离线测试（17 套）
node scripts/run-tests.mjs

# 单个套件
node tests/pm.conformance.mjs

# Console（CLI：先确认 Host 已激活，令牌文件在 $DSH_HOME/programmatter/console.token）
node packages/console/bin/pmctl.js 'status; ls kind:dsh/ui'

# 也可以直接在 Web 界面：PM 状态条 →「控制台」→ 输入 status 回车
# 全局面板：状态条「全局面板」按钮，或侧边栏的 PM 入口；面板里同样有 Console
# 多智能体泳道：状态条「泳道」按钮 → 工具 Tab（IDLE / RUN / APPROVE）
```

安装到 DSH：把 `packages/host` 以 `link:` 方式加入 profile 的依赖（包名 `@local/programmatter`），Loader 会读取 `dsh.bundle.patch` 与 `dsh.client` 并激活。运行时需要一个 Web profile 才有 `/pm-rpc` 与面板；headless 宿主只有工具与 MCP 面。

## 关键文档

- [多智能体泳道](./docs/multi-agent-lanes.md)：IDLE/RUN/APPROVE 状态机、`dsh/approval` 对象、决定追踪器与人机权限边界
- [可观测性审计](./docs/observability-audit.md)：规范 §10.3 对照、可观测对象清单、差距
- [架构说明](./packages/host/ARCHITECTURE.md)：分层、数据流、安全模型、测试矩阵、扩展点、已知限制
- [插件使用说明](./packages/host/README.md)：对象种类、动词、投影与验证方式
- [规范原文](./packages/host/skills/programmatter/SKILL.md)：ProgramMatter v2.0

## 状态

- 17/17 离线套件全绿（15 套共 792 项检查：conformance 78/78、client 188/188、controls 70/70、registry 69/69、pack 65/65、console 54/54、lanes 50/50、observe 53/53、executions 37/37、mcp 27/27、monitor 29/29、takeover 26/26、http 20/20、binding 18/18、telemetry 8/8，另加 2 个冒烟套件）。
- 线上验证：DSH Web profile 下 25 类对象（含 `dsh/approval`）、17 个控件、agent 泳道实时可用、`/pm-rpc` 通道 owner-only、MCP 12 工具、Pack 注册表 5 条。
- 已知限制见架构文档 §12（面板挂载偶发、`list` 的动作子集、SSE 单向、注册表无远程信任根等）。
