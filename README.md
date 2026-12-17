<p align="center">
  <img src="brand/ontos-mark.svg" width="76" height="76" alt="ontos">
</p>

<h1 align="center">ontos</h1>

<p align="center"><strong>Precision control for every system.</strong><br>把任意系统的可操控对象投影成一条统一的 Matter 总线。</p>

<p align="center">
  <a href="#能力概览">能力概览</a> · <a href="#品牌">品牌</a> · <a href="./BRAND.md">品牌规范</a> · <a href="./DESIGN.md">设计系统</a> · <a href="./site/index.html">产品站点</a> · <a href="https://github.com/hb-time/dsh-ontos">GitHub</a>
</p>

把任意系统的可操控对象投影成一条统一的 **Matter 总线**：恒定地址（`pm://<pack>/<kind>/<id>`）、恒定动词（13 个）、可观测状态（spec/status/meta）、受策略约束的写入（R0–R4、租约、互锁、审批）。本仓库是该能力在 **DeepSeek Harness (DSH)** 上的实现与工程化封装。

```text
packages/core    @local/pm-core   与宿主无关的运行时内核（Store / Hub / Policy / Lease / Intent / Binding / Control）
packages/host    @local/ontos  可安装的 DSH 插件包：技能 + 35 类对象 Provider（含五阶段管道与工作区任务板）+ 事件桥 + 投影 + Web 客户端
packages/console @local/pm-console     Console DSL 命令行（pmctl）
brand/           ontos 品牌资产：徽标、单色标识、1280×420 横幅（规范见 BRAND.md）
site/            ontos 产品落地页（S03 / Dark Precision Engineering，静态、离线、无构建）
DESIGN.md        S03 设计系统：token 契约、字体/间距/圆角/动效/焦点规则、组件清单与浏览器验证记录
tests/           21 个离线套件、1598 项检查（conformance 79、client 591、控件 75、registry 69、管道 292、pack 65、console 57、泳道 50、可观测 55、执行记录 37、MCP 27、任务板 60、site 30 …）
scripts/         一键测试入口
```

## 品牌

- **名称**：产品名与字标始终写作小写 **`ontos`**（包名 `@local/ontos`；协议 URI 与内部代码符号保留 `pm` 前缀）。
- **标识**：开放圆弧 + 节点连线；标准徽标为深色圆角底（`brand/ontos-mark.svg`），随主题变色的单色版为 `brand/ontos-mark-mono.svg`。
- **Tagline**：**Precision control for every system.** / 把任意系统的可操控对象投影成一条统一的 Matter 总线。
- **配色**：S03 深色精密工程——画布 `#08090A`、表面 `#0F1012`、主文字 `#F4F5F6`、强调 `#7C88F5`、主 CTA `#4F5BD5`。
- **入口一致性**：README 顶部、产品站点页眉/页脚/favicon、DSH 插件图标（`packages/host/icon.svg`）与面板内文案均使用同一标识与小写名称。

完整规范、资产清单、字体/语气规则与 GitHub About 建议见 [BRAND.md](./BRAND.md)。

## 能力概览

- **低延迟调和**：hub 的 Provider 调和改为**并发拉取 + 顺序应用**（总耗时=最慢 Provider 而非求和），并为低频 Provider 增加短 TTL 缓存（subagent 2s / plugin 3s / fs 1.5s）；`dsh/hub/self` 新增 R0 诊断动作 `sync_profile` 报告每个 Provider 的调和耗时（实测整次 sync 从 ~1000ms 降到 ~48ms，`select_model` 从 ~2s 降到 ~90ms）
- **对象模型**：35 个 `kind`（hub/tool/skill/job/session/model/event/agent/approval/fs/plugin/schedule/goal/cwd/workspace/permission/web/subagent/setting/command/mcp/team/pack/takeover/registry/execution/monitor/ui/pipeline/pipe/artifact/stage/workspace_board/task_card/task_edge）
- **动词面**：`list query get describe relations create update delete invoke watch subscribe lease batch plan exec`（对外恒定 13 个 + 编排扩展）
- **安全层**：actor×risk 矩阵、预算、互锁、审批桥、dryRun、TTL 租约、`real|replay|shadow` 绑定、幂等键、deadline；`humanOnly` 决定只能由人类面（owner 浏览器 / 本地控制台）做出
- **投影面**：`pm` 工具（AI 入口）、MCP 12 工具、Console DSL（`pmctl` + 令牌鉴权的 `/pm-console`）、只读 HTTP/SSE（`/pm/status|objects|events`）、鉴权写回 RPC（`/pm-rpc/*`）
- **UI 控制面**：17 个前端控件作为 `pm://dsh/ui/<id>` 对象（desired `spec` ↔ observed `status`，含 cancel/send/open/kill 等动作）
- **五阶段信息管道**：`dsh/pipeline/<root>` 把任务切成 `ORCHESTRATE → EXECUTE → TOOLS → VALIDATE → HUMAN` 五条泳道；智能体只能通过 `dsh/pipe` 互相提供信息（`send`/`deliver`，投递走 agent `inject` 不唤醒），推进自身工作（`advance` → queue prompt），回答外部提问（`dsh/approval`）；`dsh/stage` 把每条泳道暴露为可寻址对象（advance/provide/verdict 委托管道）；`dsh/artifact` 提供版本化工件，最终 `commit` 是 humanOnly 的 R2 动作。面板以五泳道管道为唯一主界面，共享聊天栏保留为唯一输入形态
- **工作区级并行任务板（Workspace Board）**：新增 `dsh/workspace_board/<workspaceId>`、`dsh/task_card/<taskId>`、`dsh/task_edge/<edgeId>` 三类对象。每个工作区是一块带 WIP 上限、autopilot、默认配置继承与工作区总额预算（`maxCost`/`maxFreshTokens`，支持基线重置、80% attention/100% 自动暂停）的任务板；任务是 DAG 节点，依赖边携带交付契约（`deliverables`/`verifyCriteria`/`interfaceSpec` → 下游 `VALIDATE` 契约，启动后实时 `set_contract`，可锁定且人类锁只能由人类解锁，建边拒绝自环/重复/成环）。`start` 在 git 工作区用 `git worktree add -b pm/task-<id>` 隔离执行，非 git 路径降级为 `shared_fallback`；`accept_and_merge` 是 humanOnly R2 闸门（要求 VALIDATE `pass`、主工作树干净且在基线分支），合并冲突自动 `git merge --abort` 并留在 `human_review`，成功后终止管道、清理工作树并**自动续派下游**；`archive`/`terminate`/`delete` 与 `pause_all`/`resume_all`/`emergency_stop_all`（R3 humanOnly）覆盖人工控制。已有管道自动派生为只读 legacy 卡。全局面板默认打开工作区任务板，五条通高泳道（待办含就绪排队组、执行中、验证中、人工审核、已归档可折叠）；单行顶栏聚合工作区切换、Lanes/Gantt 分段、搜索、可点击预算/并发/消耗胶囊（金额两位与 K/M 格式化、无上限/未定价标识）、`+ 新建任务`、编排器、单一状态暂停/恢复、两段急停与设置。三段式紧凑卡片（7px 状态灯、清洗标题、去前缀短 ID/`存量` 纯文本、20px 统一微标与 2px 四段进度、圆形 DAG 端口与上下游 X-Ray、`···` 菜单收纳两段确认 archive/terminate/delete）；待办可启动、人工审核 `verdict=pass` 显示 `验收并合并`（冲突时打开冲突文件抽屉）；点击已启动卡片下钻五阶段管道，顶栏面包屑 `← 工作区看板 / 任务名 [分支]` 返回；点击未启动草稿打开右侧草稿编辑抽屉（标题/目标/优先级/模板/模式/依赖/契约，可保存或直接启动）。预算抽屉可编辑工作区成本/新增 token 上限（0 为无上限）并展示继承默认；搜索、Quick jump、离线/空态与错误提示保留。支持**时间约束自托管**：板级 `timePolicy`（默认超时/默认截止/整体截止/超时暂停）与任务 `timeoutMs`/`deadlineAt`，EDF 调度，超期未启动任务不再启动（`deadline` 排队），运行中超时由秒级看门狗中断并暂停管道/整板，`resume_all` 在仍超期或板级截止已过时拒绝，`deadline_missed`/`task_timed_out`/`board_deadline_missed` 事件去重回流元编排器，Gantt 显示截止标记与超期徽章。详见 [docs/workspace-board.md](./docs/workspace-board.md)
- **交互体验优化（下一版本：持久化 + 搜索 + 快速跳转 + 防误触）**：面板偏好写入 `localStorage`（`ontos.uiPrefs.v1`：顶层视图默认 `board`、任务板工作区、Lanes/Gantt、Gantt compact/fine、关键路径高亮、搜索词、归档折叠与滚动位置），刷新或组件重挂后恢复，损坏 JSON/存储不可用时静默回退默认值；顶栏提供 `Quick jump`（Ctrl/⌘ K），分组列出「视图 / 工作区 / 任务」，支持输入过滤、↑/↓ 选择、Enter 打开、Esc 关闭，工作区跳转直达对应任务板、已绑定根会话的任务可下钻五阶段，加载失败内联报错；任务板新增任务搜索（`/` 聚焦，按标题/目标/taskId/分支/列/优先级分词 AND 过滤，实时计数与无匹配提示/清除，Gantt 使用过滤后的任务子集）；`Esc` 按「契约抽屉 → 编排抽屉 → 设置 → 新建表单 → 删除确认 → 急停确认 → 搜索」逐层关闭；删除任务/依赖边/契约改为两段确认（首次点击进入 `Confirm delete?`，再次点击才执行，Esc 或切换目标取消）；内联提示按错误/状态区分 `role=alert|status` 与 `aria-live`，搜索与 palette 带键盘焦点管理。
- **阶段/角色模型路由 + 分项计量（Phase 1）**：profile `model-routing.json` 定义各阶段/角色（default/coding/frontend/art）默认模型、`supportsVision` 与每 1M input/output/cacheRead/cacheWrite 价格；recruit 按「显式 > 管道 `set_model_policy` > profile 矩阵 > 父模型」解析，经 `agentOptions` 只传 provider/model/reasoningEffort（绝不把累计预算塞进单次补全上限），frontend/art/vision 任务拒绝非视觉模型且不回退；`select_stage_model` 仅允许 idle。计量按 Host 的互斥桶拆分（input 为未缓存输入，cacheRead/cacheWrite 独立，reasoning 是 output 子集不重复计价），给出 fresh/cacheHit、每 session/stage/model 成本与 `costIncomplete`，预算新增 `maxCost` 并统一 80% attention/100% block；面板有模型 chip、分项金额与可展开分阶段/分模型明细。
- **模型能力分类/等级与启动期冻结映射（Phase 2）**：`model-routing.json` 的模型可声明 `multimodal` 与 `modalities{image,voice,audio,video}`（旧 `supportsVision:true` 兼容为 image+multimodal，任一细化模态自动视为多模态），并按 `coding/reasoning/aesthetic/writing/planning/toolUse` 打 0–5 等级；`launch` 接受 `requirements{multimodal,modalities,grades}`，在启动时冻结 EXECUTE/VALIDATE 各角色最低要求与路由到 `state.modelRequirements`（模板等级默认在 profile 含等级数据时自动生效，显式 `requirements` 亦可启用），写入启动提示与成员 `modelAssignment` 并随状态持久化。`recruit`、自动续派、`select_stage_model`、`set_model_policy` 都必须证明满足当前冻结要求（角色默认/显式 `requires` 只做并集收紧）；显式或策略候选不达标直接 `PRECONDITION_FAILED`，绝不静默降级到 base/profile 路由。面板启动条提供要求面板（通用多模态 + 细分模态 + 等级下限 + 模板默认提示），策略表单展示冻结要求与能力目录的逐模型资格（✓/Missing），成员卡展示「要求 → 路由来源」。
- **pipeline.launch 一键启动/续派**：默认交由 ORCHESTRATE 拆解（写目标、只补空模板契约、标记 `goalDispatchedAt`、结构化唤醒根会话，不偷跑 EXECUTE、无额外 advance）；可切 `direct` 仅招募一次 EXECUTE；启动时可携带模型最低要求并在 preflight 冻结各阶段映射，preflight 失败零写入、短锁防连点、成功后立即落盘。空链路收敛为单行启动条，全退役列内一键 `+ 续派执行体（带入 N 条未投递）`，spawn 成功后才标记消息已投递。
- **Agent 语义命名/血缘/结果回流**：Host `startActivation` 的 `name/label` + `SessionTitleService.rename` 双写会话标题；`recruit` 新增 `title` 契约，显式名≤16、拒绝角色模板、同管道重名追号，自动名按角色+任务摘要/序号/轮次兜底；`memberMeta{displayName,lineage,modelRoute,round,deliverySummary}` 持久化并经冷会话投影。卡片/抽屉/pipe/TOOLS 全链路统一 `displayName`，child/assigned 血缘区分，外挂标签；caller 结果回传为末轮交付摘要、pipe 回执与根会话交接通知；send_back 自动生成 `按R1返修 (R2)` 并一键续派，绝不叠加 advance。
- **四空间分流信息架构**：主舞台压缩为「40px 紧凑顶栏 + 30px 单行信息管道通知 + 28px 走廊 + 五列」；工作区与顶层管道切换进入 `☰` 导航——Command Switcher 面板含自动聚焦搜索（标题/短 ID/工作区 + `↑/↓/Enter/Esc`）、紧凑工作区标签（5px 活跃点/柔和高亮）、按「活跃与待处理 / 空闲 / 已归档」分组的 36px 无框行（7px 状态灯、行最左 3px 选中指示条、工作区微标 + 弱灰等宽短 ID、UUID 标题清洗为未命名会话）、`max-height:360px` 内滚列表；触发按钮以弱灰工作区/加粗标题/弱灰等宽短 ID 拉开字阶并在 `▾` 前留 8px；右侧统一抽屉按入口切 `session / budget / config / pipe`（会话流、完整成本账本与预算编辑、目标/契约/模型策略/只读预设、完整消息环+未投递筛选+单条/批量投递+阶段收发统计）；配置抽屉顶部为当前生效配置摘要与冻结徽章（未冻结/启动冻结/已锁定），三个阶段 Tab 合并原阶段胶囊与宽幅契约按钮并单面板编辑输入/输出产物、工具读写权限与验收，模型策略展示当前编辑阶段、能力目录三列对齐与一键填入/应用到全部阶段，清除需二次确认并可在撤销条恢复，目标预设悬停/点选先预览将写入的字段；右上 ⚙ 收纳加权宽、完整/精简动效、筛选、关闭面板与二次确认终止归档。泳道头去掉收发计数，成员动作收进 `+`/`···`，契约单行直开配置抽屉，人类列 0 待决折叠为一行，工具列无服务零调用收敛为一行；卡片首行只放标题+6位ID，第二行放简洁模型名/调用/新增消耗或成本/时间。
- **会话透视抽屉 + 零穿模走廊 + 顶栏胶囊（路线 A）**：点任意泳道成员卡从右侧滑出 520px 抽屉，按需读取真实 transcript（文本/思考/工具原始入参/结果，40 行起始 + 向上分页，running 会话抽屉内 4s 轻量增量，退役子会话从持久化日志只读回放）；transcript 独立于 2s 主轮询。顶部会话切换条用「语义短名 + #6位ID」胶囊（横向滚动/边缘渐隐、只列顶层），卡片标题与状态胶囊分离避免叠字。连线严格走 28px 总线走廊：跨列竖线在列缝、水平段 Y 限制在走廊内、空闲 0 线、X-Ray 最多 2 条、相邻直连按调用方相对工具列动态取边（VALIDATE→TOOLS 用 caller.left↔tool.right），S 曲线 `dx=abs(x2-x1)/2` 并 clamp 在列缝内。
- **五阶段信息管道（v3 唯一主界面）**：`dsh/pipeline/<root>` 把任务分成 `编排 → 执行 → 工具 → 验证 → 人工` 五条泳道（阶段状态从 `dsh/session|agent|event|mcp|approval` 快照派生，不新增状态机；可 assign/release 会话、advance 推进、terminate 终止）；智能体只能做三件事：**推进工作**（`advance` → queue prompt）、**向其他阶段提供信息**（`dsh/pipe` 的 `send`/`deliver`，投递走 `agent.inject` 不唤醒）、**回答外部提问**（`dsh/approval`，humanOnly）。每个可分配阶段有**阶段契约**（input / output / readTools / writeTools / acceptance，随 `advance` 以 `[stage contract]` 注入 prompt；读写工具权限为逗号分隔的工具名列表，每个最多 24 个、单项 ≤64 字符）；预算可配 `onExceeded: block|terminate`（超限拒绝或自动终止）；工具列 MCP server 行可直接 probe/restart；管道头显示健康判定（ok/blocked/attention/terminated + 原因）；支持软暂停/恢复（暂停只拒绝 advance，状态保留）；终止后为只读归档（变更类动作全部 CONFLICT，读取与管道审计保留）；工件走 `dsh/artifact` 版本化（行内展开 v1…vN 版本历史），`commit` 是 humanOnly R2；管道消息可点开目标阶段会话、未投递消息可逐条投递、消息超过 5 条可展开整环审计。面板以五列管道为唯一主界面：管道头（目标/预算/终止）+ 信息管道条（最近消息/未投递/投递）+ 五列（会话卡片/工具活动与 MCP servers/人工待决/工件），执行记录、控制台、概览收进工具栏菜单的抽屉覆盖层。**共享聊天 dock 保留**：Focus 卡片后底部浮出无标题行聊天栏（4 行输入；左下模型+思考深度、右下 ▲/▼ 三角触发器与紧凑胶囊发送键，五态样式；绝对定位半宽页脚，上滑淡入/下滑淡出不变高度），dock 更多菜单对应三件事：推进/提供信息/移出阶段；mention、命令、IME、重复提交防护等原生行为保持不变。
- **工具面板工具栏**：泳道上方只有一行两个**无底色图标按钮**（悬停才出现底色）——左侧三横杠打开不透明弹层（`New Session` / `Refresh`，行高 34px、宽 224px、悬停高亮）；右侧筛选图标（自上而下由长到短、中心对齐的三条横线）打开**无底色筛选行**（无背景/无边框，控件直接落在面板底色上）、图标变为向上箭头；两个图标之间保持留空（不再显示标题与会话计数），筛选生效数与归档提示移入筛选栏。筛选参数含泳道开关、子代理、仅有活动、标题/路径搜索与重置
- **原生 mention 表达**：聊天栏的 mention 与 DSH 原生 composer 同构——输入 `@` 弹出**分组候选**（文件与文件夹 / 子智能体 / 对话；行 = 14px 引用图标 + 名称 + 右对齐的父目录或「位置 · 相对时间」，目录行带 Tab 下钻箭头与面包屑）；输入 `/` 弹出**分组候选**（添加 / 指令 / 技能；内置命令用宿主本地化标题（如「目标」「计划」「压缩」）、英文别名与描述，技能行带描述）。候选层复刻原生菜单（`--dsw-menu-surface-fill` + 背景模糊、`--dsw-elevation-prominent`、`--dsw-radius-lg`、4px 内边距、34px 行高、11px 分组/分节标题、共享键盘高亮、加载骨架、全部就绪且为空时自动关闭）。聊天框内同样原生：命令/技能是业务色**纯文字 chip**（如 `/目标`），文件/文件夹/会话是 **14px 图标 + 名称 chip**（`title` = 显示名），草稿里保留宿主规范文本；claim 命令（目标/计划/反馈/权限）选中后插入本地化 token chip 并显示原生灰色参数提示，回车时把本地化 token 翻译回宿主可解析的规范名（`/目标` → `/goal`）再执行；无参数命令（压缩/导出）选中即执行并消费 token。宿主 `/` 菜单里的 `file`、`model` 是**客户端 contribution**（不是 Host 命令），本面板不提供这两行——模型/effort 切换已经在 dock 发送行。面板/聊天栏的全部文案都按宿主 locale 快照的 `active` 语言**每次调用**选择本地 en/zh 字典（不再依赖 `bind()` 的命名空间翻译——注册被宿主拒绝时那会直接把 i18n key 画到界面上），并订阅 locale 快照，因此跟随 DSH 语言设置、切换后立即重渲染，也不会出现资源索引。
- **卡片上的实时活动**：RUN / APPROVE 卡片自带一条活动带——当前步骤、已运行秒数、最近事件名，以及最近 8 个事件的高低刻线（越慢越高）；点卡片（或「时间轴」）在同一张卡片内展开 `dsh/event` 瀑布，工具调用显示为带实测耗时的横条、未完成的显示为「运行中」脉冲。泳道轮询本身就用读动词续读事件环，控制台 `events <target>` 打印同一份时间线
- **Web 界面内 Console**：ontos 状态条上的「控制台」按钮，输入脚本即刻执行（走鉴权 `/pm-rpc/console/execute`，与 CLI 同一套 DSL）
- **执行记录（Execution Ledger）**：`pm` 工具、UI 通道、Console、MCP 的每次调用都落一条记录（JSONL + 内存环，含 `traceId/requestId/callId`），以 `dsh/execution` 对象暴露，Console 里用 `history` 查看
- **可观测对象（Monitor）**：`pm://dsh/monitor/self` 聚合 health（live/ready/reasons）、metrics（含 `approvals`、事件桥计数 `dshEvents`）、派生 alerts 与最近事件；`PM_EXECUTION_FAILED` 只统计**意外**失败（`NOT_FOUND`/`NOT_SUPPORTED`/`PERMISSION_DENIED` 等预期拒绝不计入，仍可在 `executions.byCode` 查看）；配 `/pm/healthz`、`/pm/readyz`、`/pm/metrics`、`/pm/monitor`
- **DSH 状态覆盖**：Workspace 注册表（路径/标题/会话归属/顺序/归档/pin）与会话全量详情（live + 持久化冷会话：标题/模型/队列/上下文压力/goal/归档）都已对象化；29 个 Host 事件接入事件流
- **全局面板**：中央主面板（`main` slot + 侧边栏入口）四个 Tab：概览 / 工具（泳道）/ 执行记录 / 控制台
- **分发层**：`pm.pack.yaml` 目录扫描 + V1–V8 校验 + 本地注册表（sha256 摘要、Ed25519 签名）
- **技能**：`packages/host/skills/ontos` 包含 SKILL.md、13 章规范、schemas、types、examples、templates

## 快速开始

```bash
# 依赖与工作区链接（无外部运行时依赖）
pnpm install --offline        # 或 npm install

# 全部离线测试（21 套）
node scripts/run-tests.mjs

# 单个套件（含工作区任务板）
node tests/pm.workspace-board.test.mjs
node tests/pm.conformance.mjs

# Console（CLI：先确认 Host 已激活，令牌文件在 $DSH_HOME/ontos/console.token）
node packages/console/bin/pmctl.js 'status; ls kind:dsh/ui'

# 也可以直接在 Web 界面：ontos 状态条 →「控制台」→ 输入 status 回车
# 全局面板：状态条「全局面板」按钮，或侧边栏的 ontos 入口；面板里同样有 Console
# 五阶段管道：状态条「管道」按钮 → 全局面板（编排 / 执行 / 工具 / 验证 / 人工）；次级界面（执行记录/控制台/概览）在面板工具栏菜单里以抽屉打开
# 工作区任务板：全局面板默认打开任务板；点已启动的任务卡可下钻回该任务的五阶段管道，顶栏面包屑返回任务板；点未启动草稿卡打开右侧编辑抽屉
```

安装到 DSH：把 `packages/host` 以 `link:` 方式加入 profile 的依赖（包名 `@local/ontos`），Loader 会读取 `dsh.bundle.patch` 与 `dsh.client` 并激活。运行时需要一个 Web profile 才有 `/pm-rpc` 与面板；headless 宿主只有工具与 MCP 面。

## 产品站点（S03）

`site/` 是 ontos 的公开产品落地页，按 **S03 / Dark Precision Engineering** 设计系统实现：一套 token 契约（`site/tokens.css`，`site/styles.css` 不直接写颜色字面量）、单一白色主 CTA、`#4F5BD5` 强调色、平坦分层表面与 hairline 结构、5 个静音阶段色、统一的 1200px 内容容器、96–120px 区段节奏、12/8/6 圆角、2px `#7C88F5` 焦点环、以及只在状态变化处使用的短动效。页面包含 5 泳道管道预览（可点击/方向键切换、暂停、自动轮播受 `prefers-reduced-motion` 约束）、风险矩阵 R0–R4、Object/Invoke/Watch 三组可复制示例、离线验证账本；无 webfont、外链、图片或构建步骤。

```bash
# 在仓库根目录起静态预览（可解析 README / docs / DESIGN 链接）
python3 -m http.server 8130 --bind 127.0.0.1
# 打开 http://127.0.0.1:8130/site/
```

设计规则与浏览器实测记录见 [DESIGN.md](./DESIGN.md)；离线契约检查在 `tests/pm.site.test.mjs`（30 项，覆盖 token、对比度、CTA 数量、布局、圆角、动效、焦点、风险矩阵、证据数字与 DESIGN.md 一致性）。

## 关键文档

- [品牌规范](./BRAND.md)：名称、标识、品牌资产、配色/字体/语气、GitHub About 与维护约定
- [S03 设计系统](./DESIGN.md)：Dark Precision Engineering 的 token、字体、间距、圆角、动效、可访问性与验证记录
- [产品站点](./site/index.html)：落地页源码（Hero / 五泳道总线预览 / 架构 / 协议 / 证据）
- [五阶段信息管道](./docs/pipeline-lanes.md)：五泳道职责、`pipeline/stage/pipe/artifact` 对象契约、面板唯一主界面与验收
- [工作区并行任务板](./docs/workspace-board.md)：DAG 依赖、工作树隔离与合并闸门、配置继承/工作区预算/自动续派、元编排计划/Gantt/契约抽屉、时间约束与看门狗（EDF、超时暂停、事件回流）、面板二级下钻
- [交付对照表](./docs/pipeline-delivery.md)：设计目标 → 实现 → 验证证据，含已知限制与快速验证命令
- [多智能体泳道（历史）](./docs/multi-agent-lanes.md)：IDLE/RUN/APPROVE 状态机、`dsh/approval` 对象、决定追踪器与人机权限边界（v3 管道重构后仍作为决定追踪器/审批边界的设计记录）
- [可观测性审计](./docs/observability-audit.md)：规范 §10.3 对照、可观测对象清单、差距
- [架构说明](./packages/host/ARCHITECTURE.md)：分层、数据流、安全模型、测试矩阵、扩展点、已知限制
- [插件使用说明](./packages/host/README.md)：对象种类、动词、投影与验证方式
- [规范原文](./packages/host/skills/ontos/SKILL.md)：ontos v2.0

## 状态

- 21/21 离线套件全绿：19 套共 1598 项检查（conformance 79/79、client 591/591、controls 75/75、registry 69/69、pipeline 292/292、journey 10/10、pack 65/65、console 57/57、lanes 50/50、observe 55/55、executions 37/37、mcp 27/27、monitor 29/29、takeover 26/26、http 20/20、binding 18/18、telemetry 8/8、workspace-board 60/60、site 30/30）+ 2 个冒烟套件。
- S03 站点已在 Chromium 156 headless 实测 1440/1024/768/390/360 宽无横向溢出、焦点环 2px `rgb(124,136,245)`、移动菜单与减少动效行为正常；headless 环境无中文字体，中文用例呈 tofu（环境限制，非页面缺陷）；设计契约与截图记录见 DESIGN.md。
- 卡片视觉精修 v3：三段式自适应卡片（取消固定 min-height 与空动作栏占位，运行/验证/归档卡零动作栏 DOM）、20px 统一微标与 2px 四段进度、SVG 三点菜单、圆形四态 `data-port` 与 X-Ray/冲突/归档变体、`· 存量` 纯文本与省略“新增”的等宽账本、Gantt 行 Token 复用与 46px 紧凑行高；`client 591/591`、全量 21/21 套件 1,598 项检查。
- 线上验证：DSH Web profile 下 35 类对象（含 `dsh/pipeline|pipe|artifact|stage` 与 `dsh/workspace_board|task_card|task_edge`）、17 个控件、11 条 live 会话管道实时可见（编排/执行/工具活动/人工待决同屏）、工作区任务板单行顶栏/可点击预算胶囊与抽屉/五条通高泳道/三段式紧凑卡（v3 视觉精修；含 legacy 只读卡、DAG X-Ray 与面包屑下钻返回）在 Chromium 实测、`/pm-rpc` 经 DSH 路由级鉴权（未登录 401、owner 200；线上真实创建/两段删除任务与预算/搜索/palette/下钻面包屑实测）、MCP 12 工具、Pack 注册表 5 条。
- 已知限制见架构文档 §12（面板挂载偶发、`list` 的动作子集、SSE 单向、注册表无远程信任根等）。
