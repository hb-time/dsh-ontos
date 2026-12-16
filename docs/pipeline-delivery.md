# 五阶段信息管道 · 交付对照表（v3）

> 本文将用户最初的设计目标逐条映射到实现位置、动作与验证证据，便于验收与后续维护。
> 最后核验：21 个离线套件、1598 项检查全绿；面板 bundle rev `0d542b50a49c`（仓库 932334 字节、线上 932336 字节；loader 追加一个 `;` 行，去掉该行与 sourceMappingURL 后与仓库逐字节一致）。

## 1. 设计目标 → 实现

| 用户设计 | 实现 | 证据 |
| --- | --- | --- |
| 泳道改为五种类型：编排 / 执行 / 工具 / 验证 / 人工 | `STAGES = ORCHESTRATE,EXECUTE,TOOLS,VALIDATE,HUMAN`；面板五列固定顺序（无 Tab），`data-pm-stage` | [pipeline-lanes.md](pipeline-lanes.md) §2；`pm.pipeline` P10–P13；`pm.client` K60/K62 |
| 智能体只能通过泳道信息管道通讯 | `dsh/pipe` 消息环 `send/deliver`（投递走 `agent.inject`，不唤醒）；`stage.provide` 固定 from；HUMAN 终端消息追加即投递 | P97–P97g、P107/P107d、P112/P113c；K102–K105、K68 |
| 每个智能体只能做三件事 | ① 推进自身：`advance`（queue prompt + 契约注入）；② 提供信息：`provide`/pipe；③ 回答外部提问：`dsh/approval`（humanOnly，R2 判定） | P46–P47、P112f；journey J03/J04；审批套件 `pm.controls`/`pm.concurrency` 等 |
| 基于 PM 对象总线：pipeline/stage/pipe/artifact 对象与动作 | 四个 Provider：`dsh/pipeline`（生命周期/预算/契约/verdict/pause）、`dsh/stage`（assign/release/advance/set_contract/provide/verdict，委托 pipeline/pipe）、`dsh/pipe`（send/deliver）、`dsh/artifact`（write/commit/discard，commit humanOnly R2） | P02 四 Provider；P112–P113f；journey J01–J10；线上 `pm/status` kinds 35 类、`ls kind:dsh/stage` 50 个对象 |
| 保留聊天栏（共享 dock）形式 | 无标题行半宽页脚 dock：Focus 卡片浮出、4 行输入、模式/模型/思考深度、▲/▼ 触发器、紧凑发送键五态、mention/命令/IME 原生行为；三件事映射为推进/提供信息/移出 | K20–K59（dock/mention/命令/IME/locale）、K73–K76（抽屉/dock 动作）、K132（dock 阶段 chip） |
| 泳道管道作为唯一界面 | 主界面即五列管道；执行记录/控制台/概览收进工具栏菜单抽屉覆盖层；无 tab 栏 | K19（tabs→pipeline/drawers）、K73 |
| 视觉：28px 走廊几何 + 排版二轮 | 专用总线走廊+分轨、相邻列只连列缝、端口按目标方向取边、管道消息不出线（悬停/投递走走廊光束）、空闲客户端双门控=0 线；卡片统计时间独立槽、fallback 卡标题/状态拆分、无 token 上限文案、shell UUID 截断守卫 | K236/K246 更新；K253–K260 |
| 视觉：连线防乱 + 状态口径 | 端口化锚点/ResizeObserver、非相邻泳道总线路由、只画运行中活线（host start/end 配对 + agent lane）、历史调用进 recent；TOOLS running 判定与预算健康度阈值对齐；管道计数分隔+未投递置顶、卡片单口径统计、门禁去重/预设合并、标题省略、选择器短 ID | P30/P114b/P136–P137b；K63/K71/K97–K103/K145–K146/K152–K153/K245–K252 |
| 视觉：神经连线层 + 微动效 Step 2/3 | SVG 连线层（五渐变+ glow 滤镜）、2s 快照差分事件（派发/工具/管道/投递/回弹/判定）、Hover X-Ray 透视压暗、管道立交桥、消息/工具/卡入场微动效、预算数字插值与发光头、急停断电、窄屏迷你雷达条 | K233–K244 |
| 视觉：Tactical Obsidian Telemetry Step 1 | 深空点阵基板/L1 泳道凹槽/活跃-退役卡材质反差/五泳道光谱色/会话色彩指纹/两行泳道头/门禁两段式/等宽数字/动效开关/窄屏 scroll-snap/连线锚点 data-* | K223–K232 |
| **Phase 1：阶段/角色模型路由 + 分项 Token/成本 + 视觉守卫** | profile `model-routing.json`（能力+价格）+ 管道 `modelPolicies`；`recruit` 优先级 recruit 显式 > 管道策略 > profile 矩阵 > 父模型，经 `agentOptions` 绑定且不传 maxTokens；frontend/art/`requires:['vision']` 严格校验 `supportsVision`，显式/管道策略失败不回退；`select_stage_model` 仅 idle；成员真实路由回写并持久化到 cold；`input/output/cacheRead/cacheWrite/reasoning` 互斥分项 + fresh/cacheHit + 每 route 成本、`costIncomplete`、`maxCost` 预算与统一 80/100% 健康；面板模型 chip、分项/成本、可展开分阶段/分模型明细、策略编辑器 | P138–P148、K259–K265；线上：frontend→`opencode-go/qwen3.8-max`、art→`minimax-cn/MiniMax-M4`、coding→`opencode-go/deepseek-v4-pro`；`session-4802` fresh 1.407B + 缓存读 4.61M、byModel `opencode-go::deepseek-v4.1-flash`、`costIncomplete:true`；RUN 切换返回 CONFLICT、明文视觉路由返回 PRECONDITION_FAILED；后续校准：legacy 总账单独标记不计 fresh/金额、全未定价显示「未定价」、meters 冷会话优先淘汰；全新 3 轮工具管道 `session-fd3512f2` total 69,506 / fresh 21,250 / cache 48,256（命中 70%）、cost 0.003168 @ 占位价、`costIncomplete:false`；`session-4802` 原始 4,320 条 usage 实测缓存命中 96.5%，旧账 1.389B 已标记 legacy 不计 fresh |
| **工作区级并行任务板 + Phase 2 元编排/Gantt** | `dsh/workspace_board` / `dsh/task_card` / `dsh/task_edge` 三个对象；WIP/autopilot/默认配置继承/工作区总额预算（`maxCost`/`maxFreshTokens`，80% attention、100% 自动暂停与启动拒绝、`resetBudgetUsed` 基线）；DAG 依赖边携带 `handoffContract` 并同步到下游 `VALIDATE` 契约（锁定与人类专属解锁、环/重复/自依赖拒绝）；`start` 在 git 工作区用 `git worktree add -b pm/task-<id>` 隔离、非 git 降级 `shared_fallback`，启动/元编排提示显式要求只在隔离 worktree 内用相对路径工作；`accept_and_merge` humanOnly R2 要求 VALIDATE `pass`、主工作树干净且在基线分支，冲突自动 abort 并留 `human_review`，成功后终止管道、清理工作树并自动续派下游；`archive`/`terminate`/`delete`、`pause_all`/`resume_all`/`emergency_stop_all`（R3 humanOnly）；已有管道派生只读 legacy 卡并按 `metaOrchestratorSessionId` + `orchestratorSessions` 历史排除旧元编排会话，core provider 以 `exact:true` 注册避免陈旧卡残留；Phase 2 元编排：`request_plan`/`submit_plan`/`approve_plan`(R2 humanOnly)/`dismiss_plan`(R2 humanOnly) 计划生命周期、`metaOrchestratorModel` 覆盖与默认路由回退、计划摘要（任务/边/最大并行/加权关键路径/风险/锁边/契约计数）、`orchestratorEvents`（launch_failed/validation_failed/rework_needed/merge_conflict 去重 ×50）与事件通知回流、orchestrator 用量计入工作区预算、计划任务 `planApproved` 与人工批准/自动启动；面板默认任务板、单行顶栏（工作区切换、Lanes/Gantt 分段、搜索、可点击预算/并发/消耗胶囊、新建、编排器、单一状态暂停/恢复、两段急停、设置）、点击预算胶囊打开预算抽屉、五条通高泳道（待办内置 `就绪排队 · N` 组头与 `推进就绪`，已归档可折叠）、三段式紧凑卡片（v3 视觉 Token 细化见下一行；状态灯、清洗标题、去 `legacy:`/`task-`/`session-` 前缀 6 位短 ID 与 `存量` 纯文本、20px 统一微标/四段进度、圆形 DAG 端口与 X-Ray；`···` 菜单收纳两段确认 archive/terminate/delete；待办可启动或显示阻塞锁定行、人工审核 `verdict=pass` 显示 `验收并合并` 或冲突抽屉；运行/验证/归档卡零动作栏；草稿卡打开右侧草稿编辑抽屉可保存/启动；已启动卡下钻五阶段并由顶栏面包屑 `← 工作区看板 / 任务名 [分支]` 返回并恢复偏好/滚动）；pending/approved/auto_started 横幅与 Approve/Dismiss、Gantt 行/五段时间条/虚线槽/可拖尾柄建删边/SVG 正交关键边/缩放 compact·fine/关键路径高亮/locate now/now 线、Handoff 契约抽屉（`spec.handoffContract` 预填、锁定时禁用、保存/锁解锁/删除）、元编排抽屉（状态/路由/会话/目标/计划/事件/目标提交）与设置内模型覆盖；**Phase 2.1 时间约束自托管**：板级 `timePolicy{defaultTimeoutMs,defaultDeadlineAt,deadlineAt,pauseOnTimeout}` 与任务 `timeoutMs`/`deadlineAt`（创建继承默认、非法值拒绝、已启动任务仍可延长/清除并清标记），EDF 先于优先级调度，板级/任务级截止闸门（超期不启动、排队 `deadline`、人工 `start` 返回 `PRECONDITION_FAILED`），`enforce_time` 与默认 1000ms 看门狗对运行中任务置 `timedOut*` 并以 `interrupt:true` 暂停管道、`pauseOnTimeout` 暂停整板、板级截止中断活动管道并置 `timePaused`，`deadline_missed`/`task_timed_out`/`board_deadline_missed` 去重回流编排器（`submit_plan` 附时间风险），`resume_all` 在预算/板级截止/超期任务存在时拒绝，延长/清除时间或归档后可恢复；面板卡片截止/超期/超时 chip 与详情时间行、新建与设置时间输入、时间暂停横幅、Gantt 截止虚线/超期徽章且时间轴纳入 `dueAt` | B01–B59（60/60）、K290–K331c（client 591/591）；线上真实元编排 4 卡 5 边 E2E 实测；详见 [workspace-board.md](workspace-board.md) |
| **Web 写通道晚挂载与路由级鉴权修复** | `apply` 不再静态 `inject` `webServer`（避免 headless 组合令整个插件永久 pending），改为 `ctx.inject(['webServer'], scope => scope.effect(...))` 晚挂载 Console/只读 HTTP/SSE/`/pm-rpc` 并替换旧实例；`channel.js` 优先使用 DSH 路由已鉴权传入的 owner Peer（旧宿主无 Peer 才回退 `connection.admit`，规避当前 DSH `connection` 未注入 `connection.authentication` 的抛错）。线上实测未登录 `POST /pm-rpc/pm/verb` 401、已登录 owner RPC 200，Chromium E2E 实际创建并两段删除任务，预算抽屉/搜索/palette/下钻面包屑返回通过 | U06b、controls 新增 5 项；conformance 79/79、controls 75/75、21/21 套件 1598 项 |
| **下一版本：整体交互体验优化** | 面板偏好持久化（`localStorage` key `programmatter.uiPrefs.v1`：`mainView` 默认 `board`/`workspaceId`/`boardView`/`ganttZoom`/`highlightCritical`/`query`/`archivedOpen`/`scrollLeft`/`laneScroll`；损坏 JSON 或存储不可用时静默回退默认值，刷新/重挂后恢复）；任务板搜索（`[data-pm-board-search]` 按标题/目标/taskId/分支/列/优先级分词 AND 过滤，`[data-pm-board-search-count]` 实时计数、列计数同步、无匹配 `[data-pm-board-no-match]` 与清除按钮、Gantt 使用过滤子集）；`/` 聚焦搜索、`Esc` 分层关闭（契约抽屉→编排抽屉→设置→新建表单→删除确认→急停确认→搜索）与 Ctrl/⌘ K 快速跳转面板（`[data-pm-palette]` 分组「视图/工作区/任务」，输入过滤、↑/↓/Enter/Esc，工作区跳转直达对应任务板、已绑定会话任务下钻五阶段、失败内联报错）；删除任务/依赖边/契约两段确认（先 arm 再执行，arm 其它目标会切换，Esc 取消，按钮显示 `Confirm delete?`）；提示 `role=status|alert` + `aria-live`，搜索与 palette 带焦点管理 | K314–K328；client 591/591、21/21 套件 1598 项；线上 Chromium 实测：默认任务板五泳道/紧凑卡/预算胶囊、`···` 归档两段确认、面包屑下钻返回与偏好恢复（工作区/Gantt/fine/critical/搜索/折叠/滚动）、搜索 `mario` 命中 1 卡与计数、无匹配提示与清除、`/` 聚焦、Esc 逐层关闭、palette 21 行分组/过滤/↑↓/Enter 下钻/工作区跳转/Ctrl+K、0 控制台错误 |
| **工作区看板卡片视觉精修（v3）** | 卡片取消固定 `min-height` 与空动作栏占位，三段式自适应布局（`padding: 12px 14px`、gap 10、约 98–112px/140–156px），常态 `#12151C`/8% 边/10px 圆角，hover `#171B24`/18% 边/`0 6px 18px rgba(0,0,0,.35)`/`translateY(-1px)`/150ms，X-Ray 紫边+2px 光环+无关卡 35% 压暗，冲突红边红底 5%，归档 65%（hover 恢复 1）且静态灰 `✓`；头部 7px 状态灯（蓝紫呼吸/翠绿/琥珀/待办空心环/归档✓）+ 13.5px 两行标题 + 400ms 目标 tooltip + 24×24 幽灵按钮内 14px SVG 三点菜单；调度行全部微标统一 20px 高/5px 圆角/11px/500/6px 内边距（worktree 青底 `⎇ task-xxxx` vs 琥珀 `⚠ 无隔离`、`执行 · 1 活跃`/`验证 · R1`/`人工 · R1`/暗灰 `已退役`、仅存在边时显示 `←N`/`N→`）+ 2px 四段进度条（已完浅灰/当前主色/未来 6%）；遥测底栏 6% 分隔线 + 8px 顶距，`#xxxxxx` 11px 等宽弱灰 + 纯文本 `· 存量`（去胶囊），`$x.xx · 86.2K` tabular-nums 账本省略“新增”且 tooltip 给出 fresh/cacheRead/legacy 分项；按需动作栏仅在待办（`启动任务` 或锁定行 `等待「…」合并`）、人工审核通过（`验收并合并`/非 Git `确认归档`/冲突 `查看冲突 (N 文件)`）渲染，运行/验证/归档列零动作栏 DOM；`data-port` 改 8px 正圆（hover 10px、`-4px` 压边、`2px #0B0D12` 镂空）四态：无连线隐身、已连线 6px 微点、hover 10px 空心亮环 crosshair、拖拽合法目标 12px 呼吸环/成环置灰；Gantt 行复用状态灯/分支徽标/四段进度/等宽账本 Token，compact 行高保持 46px、流水 54px | K329–K331c；client 591/591、21/21 套件 1598 项；线上 Chromium 实测卡内三段结构/无动作栏运行与审核 legacy 卡/2 个圆形端口（`none`/`edge`）/SVG 三点菜单/Gantt 46px 行与四段进度，线上 rev `0d542b50a49c` 逐字节一致 |
| **Phase 2：模型能力分类/等级 + 启动期冻结映射** | profile 模型可声明 `multimodal` 与 `modalities{image,voice,audio,video}`（旧 `supportsVision:true` 兼容为 image+多模态，任一细化模态自动多模态），并按 `coding/reasoning/aesthetic/writing/planning/toolUse` 打 0–5 等级；`launch.requirements{multimodal,modalities,grades}` 在 preflight 计算并冻结 EXECUTE/VALIDATE 各角色最低要求与路由到 `state.modelRequirements`（显式要求 ∪ `requires` ∪ 模板默认（profile 含等级数据或显式携带 requirements 时）∪ 角色默认；基础/阶段/映射随状态持久化与恢复），写入启动提示、返回 `modelRequirements`；`recruit`、`send_back`/自动 VALIDATE 等自动续派自动并入冻结要求，`set_model_policy` 主候选、`select_stage_model` 目标会话、显式招募候选都必须证明满足 `multimodal`/每个模态/每个等级下限（角色默认与 `requires` 只收紧），策略有候选但无人达标或显式候选不达标一律 `PRECONDITION_FAILED` 且零写入，绝不静默降级；`memberAssignment` 记录「要求 → 路由来源」，`select_stage_model` 成功后更新 `source:'manual'`；启动条要求面板（通用多模态 + 细分模态 + 六等级下限 + 模板默认提示）始终提交 `requirements`，策略表单显示冻结要求与能力目录逐模型资格（✓/Missing），成员卡显示 `Req 要求 → 来源 (role)` | P161–P163、K285–K285c；pipeline 292/292、client 591/591、21/21 套件 1598 项 |
| **配置弹窗重构：阶段 Tab / 摘要与冻结徽章 / 模型策略交互 / 预设预览** | 「管道配置」抽屉顶部新增「当前生效配置摘要」（目标、模板、模型冻结要求、契约数、VALIDATE 预设）与冻结徽章（未冻结/启动冻结/已锁定，优先读 `pipelineStatus.freeze.state`）；原先三个阶段胶囊与三条宽幅「+ 添加阶段契约」合并为 `ORCHESTRATE/EXECUTE/VALIDATE` 单面板 Tab（`data-pm-config-stage`），当前页 `data-pm-config-contract-panel` 内切换摘要/编辑，移除重复按钮；契约支持 `input/output/readTools/writeTools/acceptance`，工具读写权限以逗号输入保存为字符串数组并注入 prompt；模型策略表单显示「当前编辑：阶段 (STAGE)」、能力目录 `route/caps/eligibility` 三列 grid 对齐、行点击回填 provider/model 并高亮「已填入待保存」、一键应用到全部阶段；目标为空或 model_id 缺失时禁用保存/应用全部；清除按钮弱化并需二次确认，确认后可经撤销条恢复（契约/预设/策略），模板预设悬停/点选先显示将写入字段预览再应用；保持紧凑暗色风格与 VALIDATE 只读校验 | P164–P165、K286–K286q；pipeline 292/292、client 591/591、21/21 套件 1598 项 |
| **Command Switcher 顶栏切换器** | 管道行去掉圆药丸外框/居中，改左对齐 36px 无框 `rounded-lg` 行（hover 浅灰、选中微亮底 + 行最左 3px 圆角指示条）；左 7px 状态灯（running 蓝脉冲/waiting 琥珀/paused 灰/idle 空心）+ 截断标题，右工作区微标（仅全部视图）+ 弱灰等宽短 ID；纯 UUID 标题清洗为 `未命名会话`；顶部自动聚焦搜索（标题/短 ID/工作区）+ `↑/↓/Enter/Esc`；工作区改 `rounded-md` 紧凑标签 + 5px 活跃点 + 柔和高亮选中；列表按「活跃与待处理（running/waiting/有未投递/paused）」/「空闲」自动分组排序，`max-height:360px` 内滚；触发按钮拉开工作区/主标题/短 ID 字阶并给箭头前 8px 间距 | K284–K284d、K193–K195、K206、K270；client 591/591、21/21 套件 1598 项 |
| **信息架构：四空间分流 + 1.5 层顶栏** | 主舞台只留 40px 紧凑顶栏、30px 单行信息管道通知、28px 走廊、五列；工作区/顶层管道切换收进 `☰` 导航；右侧统一抽屉切 `session/budget/config/pipe`（全账本、目标/阶段 Tab 契约/模型策略/只读预设、消息环/筛选/投递/阶段统计；配置顶部为摘要与冻结徽章）；⚙ 收纳加权宽/动效/筛选/关闭面板与二次确认终止归档；泳道头去掉收发计数、成员动作收成 `+`/`···`、契约单行点开 config、人类列 0 待决折叠、工具列无服务零调用单行、卡片首行标题+6位ID、第二行模型/成本/调用/时间 | K274–K277；pipeline 292/292、client 591/591、21/21 套件 1598 项 |
| **父子语义命名 + 血缘 + 结果回流** | Host 核查：`startActivation.name/label` 可用、无启动 title 参数、`SessionTitleService.rename` 可用、subagent-origin 不参与首提示词 LLM 标题、fallback/冷读可用；delivery caller 返回 `activation.result` 而不注入父模型。PM 传 name/label 并 rename 锁定标题；memberMeta 增 lineage( child/assigned )/modelRoute/round/spawnSeq/deliverySummary 并持久化；显式 title≤16、拒绝角色模板、同管道重名追号、send_back 自动 `按R1返修 (R2)`；卡片/抽屉/pipe/TOOLS 全链路统一 displayName；caller result→deliverySummary + [交付摘要] pipe + 根会话 [子会话交付] 通知；send_back 门禁一键续派、EXECUTE 转冷仍保留送去验证入口 | P158–P160、P159b、P153、K282–K282d；pipeline 292/292、client 591/591、21/21 套件 1598 项 |
| **反向相邻连线防穿模（VALIDATE→TOOLS）** | 工具行改为动态相对边：左调用方→`card.right↔tool.left`，右调用方→`card.left↔tool.right`；相邻 S 曲线 `dx=abs(x2-x1)*0.5` 且控制点 clamp 在列缝内；新增 VALIDATE→TOOLS 几何/端口 DOM 单测；同时修正老 VALIDATE 模板头清洗、退役态、活跃卡 `0 USD *` 不截断、`成员 · 3` 右侧 `···` 留 4px 右侧沟槽 | K283–K283d、K271；client 591/591、21/21 套件 1598 项 |
| **pipeline.launch 一键启动 + 续派** | 原子 R2 复合动作：preflight 四档预算/根 live/审批等待/模型要求冻结（含旧视觉守卫）；orchestrate 默认写目标、补齐空模板契约、`goalDispatchedAt` 后结构化唤醒编排（不偷跑 EXECUTE、无额外 advance）；direct 仅一次 EXECUTE recruit（instruction=goal，零 advance）；失败零写入、短锁防连点、成功立即落盘。空链路只留单行启动条，全退役列内 `+ 续派执行体（带入 N 条未投递）`，spawn 成功才标记投递 | P154–P157、K281–K281d；pipeline 292/292、client 591/591、21/21 套件 1598 项 |
| **问题暴露（已被一键启动条取代）** | 早期空链路/退役列诊断已收敛：空链路改为下一行单行启动条；全退役保留列内 blocker + 续派主按钮；advance `advanced:[]` warnings 仍会显式回报 | 历史 K281；当前由 K281b–K281d 覆盖 |
| **Agent 语义命名 + 界面微调收口** | recruit prompt 指令前置/角色模板后置；`displayName` 自动（角色+指令+序号+轮次，≤14 字）与显式覆盖；`memberMeta/spawnSeq` 持久化并经冷会话投影；前端清洗 `You are the … stage`/中文角色模板/rooted 后缀，空标题回退 memberMeta→阶段#序号，重名追加序号；卡片首行 `#N + 语义名 + 短模型 + 退役/空闲/运行中/等待`，路径行与底层事件直译词移除；成员区两个 `+` 合并为单一菜单（分配/派新），人工列 `···` 移至列头，编排 `···` 防裁切；顶栏仅保留一个 `☰`、目标空态弱灰 placeholder；管道通知优先最新未投递并改为「投递全部 (N)」；五列通高撑满 | K274–K280b、P152–P153；pipeline 292/292、client 591/591、21/21 套件 1598 项 |
| **路线 A：会话透视抽屉 + 28px 走廊零穿模 + 顶栏/紧凑收口** | 成员卡点击 520px 抽屉（真实 text/reasoning/工具入参/结果、分页、running 增量、退役只读回放、独立于 2s 主轮询）；28px 走廊路由纯函数（跨列竖线走缝、水平线 Y clamp、idle=0、X-Ray≤2、相邻直连控制点在缝内）；顶部语义短名+6位ID 胶囊横向滚动+渐隐、只显示顶层；卡片标题/状态胶囊分离 | K269–K273；O56/O56b（transcript 分页/冷读）；线上 transcript 实测：活跃 40 行窗口、冷子会话 `live:false/readOnly:true` 可读 6 行历史；21/21 套件 1598 项 |
| 易用性：对话升级/任务条/通知/宽度 | dock `转入泳道` 一键把会话初始化为管道并打开面板；≥2 条活跃管道的任务状态条（焦点阶段+介入红点）；桌面通知授权；契约编辑进右侧抽屉；泳道等宽/加权切换 | K217–K221 |
| 易用性：受控巡航/急停/提醒 | 有界巡航（自动接力+自动打回，上限与人工/R2/通过/80% 预算停）；急停 `terminate{interrupt:true}` 经 controller.cancel 中断 live 成员回合；面板 `data-pm-attention` 分级提醒 + 标题闪烁 | P133–P135；K214–K216 |
| 易用性：剧本/接力/摘要/降噪 | 管道剧本菜单（3 套，自动契约+预算+只读 preset）；一键 `送去验证`（send+recruit+advance）；成员卡末轮摘要（工具数/token/耗时/文本）并持久化；pipeline/stage 只为顶层会话派生 | P131–P132c；K210–K213 |
| 客户端：P3 检视与模板 | 右侧滑出检视抽屉（会话事件瀑布+排队指令、工件内容/编辑/提交、工具调用元数据）、空管道一键模板初始化 | K207–K210 |
| 客户端：P0/P1/P2 面板修订 | 主按钮固定高对比；预算按回合/token/调用拆分并按最高占比染色进度条；工作区 tab 收进工具栏+活动呼吸点；成员管理移入成员区头部；VALIDATE 门禁固定列底；TOOLS/HUMAN 统一子容器；成员卡两行计量 + hover 查看/移出；管道条常驻发送 | P130–P130c；K198–K206 |
| 客户端：按工作区切分 | 管道状态派生 `workspaceId/workspaceTitle/workspacePath/workspaceOrder`（根会话归属，session 无 workspaceId 时回退 workspace 行 `sessionIds`）；面板工作区标签页过滤管道选择器/泳道、新建会话按工作区落地、管道头 workspace chip | P129–P129d；K193–K197 |
| 编排：预算与终止 | `budget{maxTurns,maxTokens,maxToolCalls,onExceeded}`；`advance`/`recruit` 的 turn+token+tool-call 三档预算闸门；`tokensUsed/toolCallsUsed` 从会话事件增量计量并持久化；推进拒绝有界重试（`pendingAdvance`）；`pause/resume` 软暂停；`terminate` 只读归档 | P46/P105–P110h、P111–P111d、P119–P126；K119–K126、K188–K191 |
| 硬化：持久化与交接完整性 | 高价值动作同步原子落盘；管道环只淘汰已投递消息并记 `overflow` 审计；VALIDATE 自审拦截；`set_policy` + `agentPreset` 只读验证者（含面板内联 preset 编辑器与可安装示例 `examples/readonly-preset/`，实机验证只读工具表/NO-WRITE-TOOL）；Console DSL 引号参数与 `k:=<urlencoded-json>` 结构化 payload；knownSessions 上限 500 的 FIFO 淘汰与 `meters` 增量水位线持久化 | P119–P128、C52–C54、K192 |
| 验证：独立校验、放行/打回 | VALIDATE 阶段 `verdict{pass|send_back,note?,advance?}`；打回路由 EXECUTE 且可同调用 nudge；判定持久化并显示轮次 | P100–P104e；K79/K80/K97–K101、K128/K152 |
| 人工：HITL 审批、工件归档、版本化写入 | `dsh/approval` 决定队列；`dsh/artifact` 版本链 + humanOnly commit；HUMAN 汇总/历史/内容预览 | 审批套件；P77/P111；K86/K106–K109/K127–K131/K154–K156 |
| 阶段契约与活动可观测 | `contracts{input,output,readTools,writeTools,acceptance}` 随 advance 以 `[stage contract]` 注入；工具读/写权限为去重工具名列表（≤24 个、单项 ≤64 字符，接受逗号字符串）；`pipelineStatus.freeze{state,at,lockedAt}` 输出 `unfrozen|launch-frozen|locked`；`health`、`lastAdvancedAt`、`lastMessageAt`、in/out 计数 | P49–P99e、P108–P108c、P109–P109d、P164–P165；K90/K91/K112/K113/K119–K122 |

## 1.1 `pipeline.launch` 入参与返回

子代理命名：`recruit` 新增 `title`（`displayName` 兼容别名）；标题首选显式语义名，其次从 instruction 提取任务短语，最后按角色/序号/轮次兜底；角色模板会被 `INVALID_ARGUMENT` 拒绝，同管道重复名自动追加序号。

```json
// invoke pm://dsh/pipeline/<root> launch
{ "goal": "优化游戏 HUD 的帧率瓶颈", "mode": "orchestrate", "template": "frontend",
  "requirements": { "modalities": { "image": true }, "grades": { "aesthetic": 4 } } }

// 成功（orchestrate）
{ "ok": true, "data": {
  "mode": "orchestrate", "goal": "优化游戏 HUD 的帧率瓶颈", "template": "frontend",
  "contractsFilled": ["EXECUTE", "VALIDATE"], "dispatchedAt": 1797246311798,
  "target": "ORCHESTRATE", "sessionId": "session-…", "promptChars": 596,
  "modelRequirements": { "template": "frontend", "agents": { "EXECUTE": { "role": "frontend", "route": { "provider": "opencode-go", "model": "qwen3.8-max" }, "source": "profile" }, "VALIDATE": { "…": "…" } }, "assignments": {} }
} }

// 成功（direct，仅一次 recruit；无额外 advance）
{ "ok": true, "data": {
  "mode": "direct", "recruited": "recruit-1", "stage": "EXECUTE",
  "displayName": "前端 · …", "drained": [], "advanced": [],
  "contractsFilled": ["EXECUTE", "VALIDATE"], "dispatchedAt": 1797246311798
} }
```

失败（预算/暂停/终止/根会话非 live/审批等待/模型能力或等级不满足/防重入）返回 `CONFLICT` 或 `PRECONDITION_FAILED`，且在 preflight 完成前不写 goal/contracts/template/`goalDispatchedAt`/`modelRequirements`；`launch` 携带 `requirements` 时返回冻结的 `modelRequirements`（结构见 [pipeline-lanes.md](pipeline-lanes.md) §7.3），direct 还带 `modelAssignment`。

## 2. 验证方式

```bash
node scripts/run-tests.mjs                  # 21/21 套件，1598 项检查
node tests/pm.journey.test.mjs              # 纯 PM verb 的端到端旅程（10 项）
node tests/pm.pipeline.test.mjs             # 管道/阶段/消息/工件/持久化（292 项）
node tests/pm.client.test.mjs               # 面板与共享 dock（591 项）
node tests/pm.site.test.mjs                 # S03 产品站点（30 项）
```

- 线上 bundle：`/pm/status` → `client.rev = 0d542b50a49c`；服务端 932336 字节、仓库 932334 字节（loader 追加一个 `;` 行，去掉该行与 sourceMappingURL 后与仓库逐字节一致）。
- 线上对象：`pm/status` kinds 35 类（含 `dsh/pipeline|stage|pipe|artifact`）；根会话 5 个 stage 对象与 pipeline 快照 state/count 一致；`pipe.undelivered` 与消息标记一致。
- 本次配置弹窗/契约工具权限/冻结状态验证：`node scripts/run-tests.mjs` 21/21 套件（client 591/591、pipeline 292/292、合计 1598 项）；线上 `/pm/status` rev `0d542b50a49c`，bundle 与仓库逐字节一致（loader 仅追加 `;` 行）；`pipelineStatus.freeze` 经 P165 验证三态流转。Chromium 156 headless 实测（1440/1280/1024/780 宽）：登录后打开配置抽屉，验证摘要/未冻结徽章、阶段 Tab 与契约编辑（含读写工具字段）、保存/清除确认与撤销、模板悬停与点选预览/套用、目标保存、策略编辑状态/目录回填/应用到全部/清除撤销、空目标与缺 `model_id` 禁用；响应式不溢出、目录列对齐，1024/780 策略头行自然换行。浏览器实测后为 `Current overrides` 横向滚动条补 `scrollbarWidth: "thin"` 与完整文本 `title`（K262/K286n 断言），并重跑全量。限制：headless 无中文字体，中文用例呈 tofu；live 仅未冻结管道，启动冻结/已锁定两态由离线测试与线上已冻结管道状态字段覆盖。
- S03 站点（2026-12-16）：新增 `site/`（S03 / Dark Precision Engineering）与 `DESIGN.md`：`site/tokens.css` 为唯一 token 源（L0 `#08090A`、L1 `#0F1012`、L2 `#16181C`、L3 `#1E2128`、白 CTA、`#4F5BD5`/`#7C88F5` 强调、hairline `#23262B`、12/8/6 圆角、0/120/180/240/150ms 动效、2px 焦点环），`site/styles.css` 零颜色字面量；落地页含 5 泳道总线预览、R0–R4 风险矩阵、Object/Invoke/Watch 可复制示例与 20/1598 证据账本。浏览器实测 1440/1024/768/390/360 宽无横向溢出、单一首屏 CTA、无 glow/渐变/玻璃、焦点环 2px `rgb(124,136,245)`、移动菜单与 `prefers-reduced-motion` 正常；headless 无中文字体，中文呈 tofu（环境限制）。`tests/pm.site.test.mjs` 30/30；全量 21/21 套件 1598 项。
- 硬化（P119–P126）：VALIDATE 自审拦截（`allowSelfReview` 显式绕过）、verdict/commit/terminate/assign/budget/goal/contract/policy/pause/artifact 立即原子落盘、管道环只淘汰已投递消息并持久化 overflow 审计、token+tool-call 累计计量与三档预算闸门、推进拒绝的有界自动重试、`set_policy` 只读 VALIDATE preset、Console DSL 引号参数与 JSON payload。
- 已知限制：VALIDATE 只读依赖部署方提供一个受限工具集的 agent preset（`set_policy` 只负责把它挂到招募的子智能体上；手工 assign 的会话沿用自身 preset，PM 无法在调用层拦截工具）；`advance` 只对 live 会话有效（运行中的会话会被 Host controller 拒绝，已用 `PRECONDITION_FAILED` 显式暴露）；assign 选择器只列 live agent；HUMAN 终端消息不进入未投递计数；live 环境暂无 terminated 管道，只读归档由 P111–P111d 离线覆盖；live 无 MCP server，probe/restart 仅离线覆盖。
- 已修复（round 26）：子智能体退役后 `send_back` 闭环断裂——新增 `stage.recruit` 与 `verdict{..., recruit:true}`（Spawn-on-Advance，经 `ctx.subagents` 派生接替执行体，契约+未读消息进 prompt；面板「打回」默认带 recruit，空阶段出现「派新成员」按钮）。
- 已修复（round 25）：Host 的 `dsh/agent.lane` 在会话退役后可能滞后为 RUN——成员状态改为以 `dsh/session.live` 为准，TOOLS 只统计 live 会话的活动，卡片 dot 同步钳制（P114–P114c、K159/K160）。

## 3. 关键文件

| 路径 | 内容 |
| --- | --- |
| `packages/host/src/providers/pipeline.js` | 四 Provider + 共享运行时 + 状态持久化（~2016 行） |
| `packages/host/client.js` | 唯一主界面：五列管道、管道条、HUMAN 工件/待决、共享 dock、抽屉、i18n |
| `packages/host/index.js` | Provider 注册、状态文件路径、dispose flush |
| `tests/pm.pipeline.test.mjs` / `tests/pm.client.test.mjs` / `tests/pm.journey.test.mjs` | 管道、面板、端到端验证 |
| `site/` / `DESIGN.md` / `tests/pm.site.test.mjs` | S03 产品落地页、设计系统与离线契约检查 |
| `docs/pipeline-lanes.md` / `packages/host/ARCHITECTURE.md` §5.5 | 对象契约、界面行为、线上验证 |
