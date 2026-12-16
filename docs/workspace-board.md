# 工作区并行任务板（Workspace Board）

> 在五阶段单任务管道之上增加**工作区级并行编排**：一个工作区是一块任务板，任务是 DAG 节点（依赖边携带交付契约），每个任务成功后按依赖自动续派；任务卡可下钻回原来的五阶段管道面板查看细节。单任务五阶段面板保持原样；全局面板默认打开工作区任务板，点击已启动任务卡下钻到该任务的五阶段视图，顶栏面包屑 `← <工作区>看板 / <任务短标题>` 可无损返回任务板。看板支持**时间约束自托管**：任务级 `timeoutMs` / `deadlineAt` 与板级 `timePolicy`（默认超时/默认截止/整体截止/超时暂停），EDF 调度，看门狗按秒扫描并在超时/错过截止时暂停管道与看板，事件回流到元编排器。

## 1. 对象模型

三个新 kind（均在 `packages/host/src/providers/board.js`，注册进同一 `PmHub`，对外仍是同一套 `pm://` 地址与动词）：

| 对象 | URI | 说明 |
|---|---|---|
| 任务板 | `pm://dsh/workspace_board/<workspaceId>` | 每个已注册工作区一块板；`spec` 保存 WIP 上限、autopilot、任务默认配置、工作区预算、`timePolicy{defaultTimeoutMs,defaultDeadlineAt,deadlineAt,pauseOnTimeout}`；`status` 由任务卡实时派生（列计数、WIP、预算、暂停/急停/时间暂停状态、时间摘要） |
| 任务卡 | `pm://dsh/task_card/<taskId>` | 一个任务：标题、目标、模板/模式/角色/依赖要求、优先级、预算、模型路由、`timeoutMs`/`deadlineAt`（时间约束）、启动后的会话/管道/工作树、校验结果、派生截止/超时/超期字段 |
| 依赖边 | `pm://dsh/task_edge/<edgeId>` | 有向边 `fromTaskId → toTaskId`：`toTaskId` 必须等 `fromTaskId` 合并后才能启动；边上的 `handoffContract` 描述上游交付物与验收标准，并被复制进下游管道的 `VALIDATE` 阶段契约 |

既有 `dsh/pipeline` 等对象不受影响：没有绑定任务卡的历史顶层管道（`workspaceId` 缺失或为 `null` 的不产生板）派生为只读 **legacy 任务卡**（`legacy: true`、`task-` 外的 `legacy:<root>` id），进入 `validating` / `archived` 等列，可点击下钻但不能改配置/删除，只能 `accept_and_merge` 或 `archive`。

### 任务板动作

| 动作 | 风险 | 语义 |
|---|---|---|
| `configure` | R1 | 修改 `wipLimit`（1–32）、`autopilot`、`defaults{template,mode,role,requires,budget,modelRoutes}`、`workspaceBudget{maxCost,maxFreshTokens}`、`timePolicy{defaultTimeoutMs,defaultDeadlineAt,deadlineAt,pauseOnTimeout}`（部分合并，超时上限 30 天，时间戳要求可解析 ISO）、`metaOrchestratorSessionId`（绑定/清空元编排会话）、`metaOrchestratorModel{provider,model,reasoningEffort?}|null`（显式覆盖元编排模型）、`resetBudgetUsed`（把当前已用设为基线）；`update` 动词同语义 |
| `promote_ready` | R1 | 按 **EDF**（有效截止时间早→晚，无截止视为无限）、再优先级（高→低）、创建时间排序，启动依赖已全部满足且（autopilot 或已排队或有上游的）未开始任务；受 WIP、暂停、预算、截止时间闸门约束；超期任务不会启动，只排队为 `deadline` |
| `pause_all` | R2 | 暂停板并暂停所有已启动管道（可带 `interrupt:true`），新建任务进入排队 |
| `resume_all` | R2 | 预算仍超限、板级截止已过或存在超期活跃任务时拒绝（`PRECONDITION_FAILED`，`details.overdue` 列出超期任务）；否则恢复板与已暂停管道并续派，清除 `timePaused` |
| `emergency_stop_all` | R3 **humanOnly** | 暂停所有已启动管道并标记 `emergencyStopped`，只能由人类面触发 |
| `enforce_time` | R1 | 立即执行一次时间约束检查（看门狗同款）：对未启动超期任务记录 `deadline_missed` 并排队；对已启动超期任务记录 `task_timed_out` 并以 `interrupt:true` 暂停其管道；板级截止到点则暂停活动管道并置 `timePaused=true`；`pauseOnTimeout` 为真时超时同时暂停板；幂等，重复调用不重复记事件 |
| `request_plan` | R1 | 把目标交给元编排器（按板级模型路由覆盖/默认模型）：绑定或复用元编排会话、必要时绑定工作区、写目标提示，状态 `planning`；已有 `planning` 或 `pending` 计划时拒绝 |
| `submit_plan` | R1 | 元编排器提交计划：校验至少有一张任务卡、所有元编排边已锁定且交接契约非空；汇总任务/依赖/最大并行度/关键路径/风险；若计划/任务未配置任何截止或超时且板级截止为空，追加「时间约束未启用」风险；若任务晚于板级截止或已超期则追加时间风险；`autopilot=true` 直接 `auto_started` 并启动首波，否则进入 `pending` 等人工批准 |
| `approve_plan` | R2 **humanOnly** | 人工批准 `pending` 计划 → `approved`，标记计划内任务 `planApproved` 并按 WIP/预算/依赖启动首波；非 pending 拒绝，已批准幂等返回 `alreadyApproved` |
| `dismiss_plan` | R2 **humanOnly** | 人工驳回 `pending` 计划并保留板状态；已驳回幂等返回 `alreadyDismissed`；驳回后可发起新计划（旧计划任务保留为普通卡） |

### 元编排计划与事件

- **计划生命周期**：`request_plan` → 元编排会话用 `pm` 工具创建 `dsh/task_card`（`createdBy:'meta_orchestrator'`、`goal` 只写仓库相对路径）与 `dsh/task_edge`（`handoffContract{deliverables,interfaceSpec,verifyCriteria}`），逐条 `lock` 边 → `submit_plan` → `pending`（人工 `approve_plan`/`dismiss_plan`）或 `autopilot` 直接 `auto_started`。`submit_plan` 拒绝未锁定边和空契约；计划摘要包含 `taskCount/edgeCount/maxParallelism/criticalPath/criticalPathLabels/risks/lockedContracts/totalContracts/wipLimit/autopilot`。
- **元编排模型路由**：`configure.metaOrchestratorModel` 或默认模型经 `orchestratorRoute(routing, override)` 解析；覆盖必须存在于 profile 模型路由表，否则报错；`request_plan` 通过 `agent.model.select` 绑定到元编排会话，状态里同时暴露 `metaOrchestrator{model,routeSource,overrideModel}` 与 `orchestratorRoute`。
- **事件回流**：板在 `launch_failed`、`validation_failed`、`rework_needed`（send_back 后第 2 轮起额外记录）、`merge_conflict` 时写 `orchestratorEvents`（按 `key` 去重、最多保留 50 条）；`shouldNotifyOrchestrator` 为真（autopilot 或已批准计划）时通过 `controller.prompt` 把事件发给元编排会话，让 Meta-Orchestrator 给出建议或创建修复卡/边；它不得调用 humanOnly 动作。
- **预算**：元编排会话的 `sessionUsageOf` 计入 `budgetStatus`（`orchestrator` 明细 + `budget.orchestrator`），与任务管道一起受 `maxCost`/`maxFreshTokens` 上限约束；`resetBudgetUsed` 把当前已用设为基线。
- **历史元编排会话**：`orchestratorSessions` 记录当前与历史元编排会话，`orchestratorSessionIds()` 联合排除这些会话，旧/被替换的元编排顶层管道永不派生为 legacy 任务卡。

### 任务卡动作

| 动作 | 风险 | 语义 |
|---|---|---|
| `start` | R2 | 依赖未合并、板级截止已过或任务已超期 → `PRECONDITION_FAILED`（自动续派则排队为 `deadline`）；WIP 满/暂停/预算耗尽 → 自动排队（`ready_queued` + `queued`）；否则建工作树/会话/管道并启动，原子返回 `{taskId, sessionId, worktree}` |
| `accept_and_merge` | R2 **humanOnly** | 要求 `VALIDATE` verdict 为 `pass`、板上无未提交改动、主工作树在基线分支；执行 `git merge --no-ff --no-edit`，冲突时自动 `merge --abort` 并保留任务于 `human_review`；成功后终止管道并清理工作树（保留分支），自动续派下游依赖 |
| `archive` | R1 | 未合并则先终止管道；归档并清理工作树（保留分支）；幂等，可对已合并任务重复调用，自动续派 |
| `terminate` | R1 | 终止管道但保留任务卡（不归档） |
| `delete` | R2 | 只能删除未启动、未合并、未归档的任务；已启动任务需终止/归档而非删除 |

`update` 可改字段：标题、目标、模板、模式、角色、requirements、优先级、预算、模型路由、`timeoutMs`/`deadlineAt`；`startedAt` 已设置（配置冻结）后只能改 `title/priority/timeoutMs/deadlineAt`（允许延长/清除时间约束，改后清除旧的 `timedOut*`/`deadlineMissed*` 标记并推回 `timeoutMs`/`deadlineAt` 校验），其余字段返回 `PRECONDITION_FAILED` 式字段错误。`legacy` 卡不可更新或删除。

### 依赖边动作与恒等约束

- `lock` / `unlock`（R1）：锁定后 `handoffContract` 不能再改，`update` 返回 `CONFLICT`；人类锁定的边只能由人类解锁（AI/系统解锁返回 `PERMISSION_DENIED`）。
- 建立/修改/删除边时自动把 `deliverables`→`output`、`verifyCriteria`→`acceptance`、`interfaceSpec`→`input` 写入下游任务的 `validateContract`；若下游已启动且管道未终止，同时调用 `control.action(root,'set_contract',{stage:'VALIDATE',...})` 把契约实时写进运行中管道。
- 校验：两端任务必须存在且同工作区；禁止自依赖；重复边 `CONFLICT`；任何成环边 `PRECONDITION_FAILED: dependency cycle: adding this edge would make the graph cyclic`（在写入前检查）。

## 2. 列与生命周期

派生列（`COLUMNS`）：`backlog` → `ready_queued` → `running` → `validating` → `human_review` → `archived`。UI 将 `ready_queued` 合并进 `待办 (backlog)` 列顶部作为 `就绪排队 · N` 分组（含行内 `推进就绪` 按钮），形成五条通高泳道；`archived` 为空时可折叠成窄条。

```text
backlog        新建且依赖未满足，或未启动的普通任务
ready_queued   依赖已全部合并，且未启动（排队原因：WIP 上限 / 暂停 / 预算 / 已错过截止 deadline）
running        已启动管道尚未产出 VALIDATE verdict（或失败）
validating     校验中（VERDICT 未出且管道未归档）
human_review   等人工确认：VALIDATE verdict=pass、HUMAN 有待决、管道 paused（含任务超时被暂停）、health=blocked（R2 审批/决策等待）或合并冲突；可 accept_and_merge/archive 或处理审批
archived       已合并（merged）或已归档（archived）；accept_and_merge 成功后管道终止也在此列
```

任务卡在 `accept_and_merge` 成功后同时处于 `merged=true, archived=true`（`archived` 列），下游从此满足前置条件。`wipCount` 只统计 `running + validating`。

## 3. 启动与 Git 工作树隔离

`start` 在拿到工作区路径后解析 git 信息（`git rev-parse`）：

- 若工作区是 git 仓库：以当前分支为 `baseBranch`，用 `git worktree add -b pm/task-<taskId> <worktreeRoot>/<workspace>/<taskId> <baseBranch>` 创建隔离工作树（`worktreeRoot` 默认 `$DSH_HOME/programmatter/worktrees`，可选项覆盖）；新会话与管道在该工作树 cwd 下创建。
- 否则降级为 `shared_fallback`（直接在会话 cwd/工作区路径启动），并在任务卡上标记 `worktree.mode='shared_fallback'` 与原因。
- `accept_and_merge` 在 `worktree` 模式下要求工作区主工作树干净且位于基线分支，合并成功后 `git worktree remove --force` + 保留分支；`archive` 只清理工作树、保留分支以便追溯。
- 合并产生冲突时 abort，记录 `wt.status='conflict'`、`conflictFiles`、`mergeAttempts`，任务进入 `human_review`，不归档、不续派。

每个任务启动时把继承的配置（`template/mode/role/requires/budget/modelRoutes`）解析成管道配置：`set_budget`、按阶段 `set_model_policy`、`set_contract(VALIDATE)`，再 `launch`（`template` 默认来自板级 `defaults`，任务自身字段覆盖；`mode` 默认 `defaults.mode ?? 'orchestrate'`）。下游启动时把上游合并提交的 `git show --stat` 摘要、VALIDATE note 与交付契约写入启动 handoff 指令。
- handoff 指令包含显式隔离提示：`Worktree: <path> (branch <branch>). Work and commit only inside this isolated worktree; use repository-relative paths and never write to the workspace base checkout or another task's worktree.`；元编排提示也要求任务 `goal` 只写仓库相对路径、禁止写工作区绝对路径。
- 管道启动提示要求根编排者收到 EXECUTE 交付后另起独立只读 VALIDATE，并**通过 PM 调用 `pm://dsh/pipeline/<rootSessionId>` 的 `verdict` 动作落库**（`{verdict:"pass"|"send_back", note}`）；只在回复中写 `verdict=pass` 不会推进阶段。

## 4. 配置继承、WIP 与工作区预算

- 任务 `create` 时标题/目标为空拒绝；`template`/`mode` 省略时继承板级 `defaults`；`createdBy` 由执行者自动判定（人类面 → `human`，其余 → `meta_orchestrator`），也可显式传入；面板用于展示来源并区分元编排器创建的计划任务。
- 任务与板均可设置 `budget{maxCost,maxFreshTokens,...}`；板级 `workspaceBudget` 是**整个工作区**的总额：`budgetStatus` 汇总所有任务管道的 `costUsed`/`freshTokensUsed`（扣除 `resetBudgetUsed` 建立的基线），`>=` 上限即 `exceeded`，到达 80% 置 `attention`。超限时 `beginStart` 自动暂停已启动管道并拒绝人工启动（任务排入 `ready_queued`，原因 `budget`），`resume_all` 被拒绝，直到提高预算或 `resetBudgetUsed`。
- WIP：`wipCount >= wipLimit` 时新任务排入 `ready_queued`（`queueReason:'wip_limit'`），任一任务合并/归档后 `promoteWorkspace` 自动按优先级续派。
- 自动续派（`scheduleReconcile`，30ms 去抖，可按选项关闭 `autoReconcile:false`）：`accept_and_merge` / `archive` / `terminate` / 满额恢复后触发，只启动 `autopilot===true`、已排队或存在上游依赖的就绪任务。`promote_ready` 动作可供人类显式触发。

### 时间约束与时间看门狗

- **板级 `timePolicy`**（`configure` 部分合并，`status.timePolicy` / `spec.timePolicy` 暴露）：`defaultTimeoutMs`（新建任务未指定 `timeoutMs` 时继承，0 关闭）、`defaultDeadlineAt`（新建任务未指定 `deadlineAt` 时继承）、`deadlineAt`（自动托管整体截止：到点后不再启动任何任务，看门狗暂停活动管道并置 `timePaused=true`）、`pauseOnTimeout`（任务超时时是否暂停整块板，默认 `true`）。`status.time` 汇总 `{deadlineAt,deadlinePassed,remainingMs,overdue:[...],timedOut:[...]}`。
- **任务级时间**：`create` 接受 `timeoutMs`（0–30 天，从实际 `startedAt` 起算）与 `deadlineAt`（ISO 时间戳或 `null`）；`status` 暴露 `timeoutMs/deadlineAt/timeoutDueAt/dueAt/remainingMs/overdue/overdueMs/timedOut/timedOutAt/timedOutDueAt/timedOutKind/deadlineMissedAt`。有效截止 `dueAt` 取 `deadlineAt` 与 `startedAt + timeoutMs` 中较早者（未启动任务只用 `deadlineAt`）；`overdue = now > dueAt` 且任务未合并/归档；`timedOutKind` 区分 `timeout` 与 `deadline`。
- **EDF 调度**：`promoteWorkspace` 先按 `dueAt` 早→晚（无截止最后），再按优先级高→低、创建时间早→晚排序；WIP 有空位时优先启动最早到期任务。暂停/超期状态下未启动任务排队原因记为 `deadline`（区别于 `wip_limit`/`paused`/`budget`）。
- **启动闸门**：`beginStart` 在会话已存在、依赖检查之后检查板级截止与任务截止；已过截止时人工 `start` 返回 `PRECONDITION_FAILED`（错误消息含 `autopilot deadline … has passed` 或 `task deadline … has passed`），自动续派仅排队为 `deadline`，超期任务写 `deadlineMissedAt` 并记一次 `deadline_missed` 事件，绝不启动；实际启动时清除旧的 `timedOut*/deadlineMissed*` 标记。
- **看门狗**：`createBoardProviders` 在 `autoReconcile` 未关闭且 `watchdog !== false` 时启动 `setInterval`（`options.watchdogIntervalMs`，默认 1000ms，最小 20ms，unref），仅扫描存在时间配置/超期标记的板并调用 `enforceTimeConstraintsUnlocked`；也可显式调用板动作 `enforce_time`。对未启动超期任务置 `deadlineMissedAt`、排队 `deadline`、记 `deadline_missed`；对已启动超期任务置 `timedOutAt/timedOutDueAt/timedOutKind`、以 `control.action(session,'pause',{reason:'task time budget exceeded (due <iso>)',interrupt:true})` 中断其管道并记 `task_timed_out`；板级截止到点时暂停所有活动管道、置 `paused/pausedBy:'auto'/timePaused:true` 并记 `board_deadline_missed`；`pauseOnTimeout` 为真时任务超时同时暂停板。三类事件按 `key` 去重（`deadline_missed:<taskId>:<dueAt>`、`task_timed_out:<taskId>:<dueAt>`、`board_deadline_missed:<deadlineAt>`），并回流元编排器。`dispose()` 清除看门狗定时器。
- **恢复闸门**：`resume_all` 在预算越界之外，若板级截止已过或仍存在超期活跃任务（`time.overdue` 非空）则拒绝并返回 `details.overdue`；人工需先延长/清除 `timeoutMs`/`deadlineAt`/`timePolicy.deadlineAt`（已启动任务允许 `update` 时间字段）或归档超期任务，再 `resume_all`；恢复成功清除 `timePaused`。`autoPauseUnlocked`（预算）、`pause_all`、`emergency_stop_all` 清除 `timePaused`，避免与预算/人工暂停混淆。
- **元编排器提示**：`orchestratorPrompt` 注入当前 `Time policy: <json>`，说明任务按 EDF 调度、可直接在任务卡设置 `timeoutMs`/`deadlineAt`；提示词要求创建计划时考虑板级截止。此约束是**可停止/可标记/可恢复**的工程保证：超时后立即暂停管道并阻断续派；已发出的单个模型轮次仍由运行时中断/暂停语义处理，不承诺在途推理在墙钟毫秒级被强杀。

## 5. 并发与持久化

- 所有板级写动作在 `control` 的互斥锁内执行（`lock: 'workspace:<id>'` 语义），并发启动不会超卖 WIP 或重复启动同一任务。
- 状态文件：`$DSH_HOME/programmatter/workspace-board-state.json`（`options.workspaceBoardStateFile` 可覆盖；`stateFile: null` 为纯内存）。测试中可完全在内存运行。
- 板上暂停/急停状态、WIP、预算基线、任务/边、元编排会话/模型覆盖/历史会话/计划/事件均持久化；进程重启后 `promote_ready` / `resume_all` 可继续。
- `dsh/workspace_board`、`dsh/task_card`、`dsh/task_edge` 使用 `exact: true` 注册，避免 provider 状态残留旧卡/旧边；旧元编排会话由 `orchestratorSessions` 历史排除，不进入 legacy 卡。
- 幂等：`accept_and_merge`、`archive`、`terminate` 对已完成任务返回 `alreadyMerged` / `alreadyArchived` 而不报错；`idempotencyKey` 仍由核心运行时统一处理。

## 6. 面板（Web UI）

`packages/host/client.js` 的 `BoardTab`（S03 暗色体系；样式在 `BOARD_CSS`，与 `MOTION_CSS` 共用同一 `<style>` 节点，全部使用主题 token，无十六进制色值、无 `repeating-linear-gradient`）：

```text
[▦ ws-1 ▾] [Lanes|Gantt] [Search tasks… (/)] [Concurrency 1/3 · $0.50 / $2.00 · 1.2K new ▓▓░]      [+ New task] [Orchestrator] [Pause all|Resume all] [Emergency stop] [⌘] [⚙]
paused / time-paused / budget-exceeded banner
plan banner: [pending] Orchestrator plan awaiting approval: 4 task cards · 5 dependencies
             [Tasks 4 · Dependencies 5 · Max parallelism 2 · Critical path A → B → C] [Dismiss] [Approve & start]
             [Risks …] [gate note]        (approved / auto_started / planning / dismissed 同理)
lanes: 待办 [就绪排队 · N | 推进就绪] + backlog │ 执行中 │ 验证中 │ 人工审核 │ 已归档 (空列可折叠为窄轨)
card:  [status light] semantic title ≤2 lines (400ms full-goal tooltip) [24×24 SVG ···] / [⎇ task-a1b2 | ⚠ no isolation] [Execute · 1 active] [←1 2→] / 4-segment micro progress / #a3f9c1 · Legacy                                                  $3.12* · 3.2M / [Start task] or [Accept & merge] / [View conflict (N files)] / [Locked: waiting for "…" to merge]   (running / validating / archived rows omit the action row entirely)
       [Start] 或 [Accept & merge / Open conflict]；archive/terminate/delete 收进 ··· 两段确认
gantt: task rows + 5-stage timeline bars + dependency SVG arrows + deadline markers + now line + critical path
drawers: Draft edit · Budget · Conflict files · Orchestrator · Handoff contract
```

- **单行顶栏与两级导航**：全局面板默认打开工作区任务板（`UI_PREF_DEFAULTS.mainView='board'`），不再渲染全局 `Workspace board | Task lanes` 平铺视图条；点击已启动任务卡下钻到五阶段视图，`ToolsTab` 顶栏左侧显示面包屑 `[data-pm-back-board="1"]`（`[data-pm-back-workspace]` `← <工作区>看板` / `[data-pm-back-task]` 清洗后的任务短标题，存在分支时附 `[data-pm-back-branch]` `⎇ pm/task-xxxx`），点击后清除钉住根会话/工作区/下钻状态并返回任务板，恢复工作区、Lanes/Gantt、搜索、归档折叠与滚动位置。任务板左上为工作区切换 `[data-pm-board-workspace]` 与分段视图按钮 `[data-pm-board-view="lanes"|"gantt"]`（容器 `[data-pm-board-viewbar]`，保留 `aria-pressed`），根节点带 `data-pm-board-mode="lanes|gantt"`。中部胶囊 `[data-pm-board-budget-capsule]` 聚合 `[data-pm-board-wip]`（`并发 1/3` / `Concurrency 1/3`）、`[data-pm-board-budget="cost"]`（已用/上限，如 `$0.50 / $2.00`；无上限 `$5.55 · 无上限`；部分路由未定价加 `*`；全部未定价显示 `未定价`）与 `[data-pm-board-budget="tokens"]`（`10.5M 新增` / `10.5M new`），并带微进度条（≥80% warn、超限 error）；点击打开预算抽屉。右侧为 `+ 新建任务`、`[data-pm-orchestrator-open]`、单一状态 `全部暂停`/`全部恢复`（仅存在可运行任务且未暂停时显示暂停；已暂停/急停时显示恢复，二者不同时出现）、两段确认 `[data-pm-board-stop]`（`idle`/`confirm`）、`⌘` 快速跳转 `[data-pm-palette-open]` 与 `⚙` 设置 `[data-pm-board-settings]`；`推进就绪任务` 内嵌在待办列 `就绪排队` 组头（`[data-pm-board-promote]`）。
- **计划横幅**（`[data-pm-board-plan=<status>]`，`status ∈ planning|pending|approved|auto_started|dismissed`）：`planning` 显示「Orchestrator is decomposing the goal…」；`pending` 显示 `Orchestrator plan awaiting approval: {tasks} task cards · {edges} dependencies`、摘要 chip（`Tasks N · Dependencies M · Max parallelism K · Critical path …`）、风险列表、人工闸门说明，以及 `[data-pm-board-dismiss]` 与 `[data-pm-board-approve]`；`approved` / `auto_started` 显示对应文案与摘要；`dismissed` 只显示已驳回。批准/驳回分别调用 `approve_plan` / `dismiss_plan`，成功后 `board.planApprovedMsg` / `board.planDismissedMsg` 并整板刷新。等待审批时卡片尚未启动，批准后首波按 WIP/预算/依赖启动。
- **五条通高泳道**：UI 只渲染五列 `待办 (backlog)`（顶部 `[data-pm-board-ready-group]` 显示 `就绪排队 · N` 与 `推进就绪`，其下为普通待办并显示 `待办` 分隔标签）、`执行中 (running)`、`验证中 (validating)`、`人工审核 (human_review)`、`已归档 (archived)`；每列 `flex:1` 撑满剩余高度并独立滚动，列头 2px 语义色顶轨与数量 `[data-pm-board-colcount]`，空列显示弱灰引导（待办为空时直接显示 `+ 新建任务` 快捷槽 `[data-pm-board-addslot]`）；`已归档` 为空时可点 `[data-pm-board-fold]` 折叠为窄轨（`data-pm-board-folded="true"`、显示计数与 `[data-pm-board-unfold]`），展开/折叠状态持久化。
- **三段式紧凑自适应卡片（v3 视觉精修）**：`article[data-pm-task-card][data-pm-column]` 采用 `padding: 12px 14px`、`display: flex; flex-direction: column; gap: 10px`，取消固定 `min-height` 与空操作栏占位（无操作栏卡片约 98–112px，有主操作约 140–156px）；常态底色 `#12151C`、`1px solid rgba(255,255,255,.08)` 边、圆角 10px，取消常态蓝紫描边；hover/拖拽 `#171B24`、边框 `.18`、`0 6px 18px rgba(0,0,0,.35)`、`translateY(-1px)`、150ms ease；X-Ray 边框 `rgba(129,140,248,.75)` + `0 0 0 2px rgba(129,140,248,.16)`、无关卡 `opacity:.35`；冲突/阻塞红边 `rgba(248,113,113,.45)` + 红底 `.05`；已归档 `opacity:.65`（hover 1）且状态灯改为静态暗灰 `✓`。① 头部：7px 状态灯 `[data-pm-statuslight]` 以 `margin-top:6px` 对齐首行（执行中蓝紫微呼吸、验证中翠绿、人工审核琥珀、待办空心暗灰环、归档/退役静态 `✓`），语义标题 `[data-pm-card-title]` 13.5px/600/#F3F4F6/1.4/两行截断（`cleanTaskTitle`：显式 title 优先，否则提取 `《…》` 或首句核心短语截断 22 字符），hover 400ms 显示完整目标 `[data-pm-card-tooltip]`；菜单按钮 `[data-pm-card-menu-toggle]` 为 24×24 圆角 6px 幽灵按钮，内含 14px 水平三点 SVG，常态透明度 .45、卡片 hover/菜单展开升为 .9 并带浅底。② 调度元数据行 `[data-pm-task-meta]` 与 2px 四段进度条 `[data-pm-task-progress]`：所有微标统一 20px 高、圆角 5px、11px/500、内边距 6px；分支徽标（worktree 青底 `rgba(56,189,248,.10)` + `#7DD3FC` 的 `⎇ task-<shortId>`；非 Git 琥珀底 `rgba(245,158,11,.10)` + `#FBBF24` 的 `⚠ 无隔离`，`[data-pm-task-branch]`/`[data-pm-task-no-isolation]`）、阶段进度徽标 `[data-pm-task-members]`/`[data-pm-task-stage]`（`执行 · 1 活跃` / `验证 · R1` / `人工 · R1`；全员退役显示暗灰 `已退役`）、仅在存在 DAG 边时右对齐显示的 `←N`/`N→` 依赖角标 `[data-pm-task-deps]`/`[data-pm-task-blocking]`；四段细条依次对应 `ORCHESTRATE/EXECUTE/VALIDATE/HUMAN`（已完成浅灰、当前阶段主色、未来 `rgba(255,255,255,.06)`）。③ 遥测底栏 `[data-pm-card-foot]`：顶部分隔线 `1px rgba(255,255,255,.06)` + `padding-top:8px`；左侧身份为 11px 等宽弱灰 `#xxxxxx` 短 ID（`[data-pm-task-id]`，去 `legacy:`/`task-`/`session-` 前缀）后以纯文本 `· 存量/Legacy` 追加（`[data-pm-legacy-tag]`，不再套方框胶囊）；右侧等宽账本 `[data-pm-task-spend]` 展示 `$3.12* · 3.2M`（`font-variant-numeric: tabular-nums`，金额 `#D1D5DB`、token `#8B949E`，省略“新增/new”），`title` 提示完整 fresh/cacheRead/legacy 分项。④ 场景动作栏 `[data-pm-card-actions]` 仅在需要人工操作时渲染：`待办` 无阻塞显示轻量主按钮 `启动任务`（`[data-pm-card-action="start"]`），被前置依赖阻塞时显示暗灰锁定行 `等待「前置任务名」合并`（`[data-pm-task-blocked]`）；`人工审核` 且 `verdict=pass` 显示醒目 `验收并合并`（`[data-pm-task-accept]`；非 Git 降级为 `确认归档`），合并冲突时改为红色警告 `查看冲突 (N 文件)`（`[data-pm-task-conflict-open]`，打开冲突抽屉）；`执行中`/`验证中`/`已归档` 不输出动作栏 DOM（零占位）。点击卡片：已启动且有根会话 → 下钻五阶段；未启动且非 legacy 草稿 → 打开右侧草稿编辑抽屉（palette `focusTask` 仍可展开内联详情 `[data-pm-task-detail]`）。
- **DAG 圆形端口与 X-Ray**：`[data-pm-port="in"|"out"]` 为 8×8 正圆（hover 10px），圆心压在卡片左右外边框垂直中点（`left/right:-4px`、`top:50%`），外圈 `2px solid #0B0D12` 镂空；四态：无连线 `data-pm-port-state="none"` 完全隐身，已有连线 `edge` 为 6px 淡紫实心点（`rgba(129,140,248,.55)`），卡片 hover/focus-within/X-Ray 为 10px 空心亮环（`#818CF8`）并 `cursor: crosshair`，拖拽连线时源端口 `source`、合法目标 `target` 放大到 12px 呼吸环，成环非法目标 `invalid` 置灰禁止。hover 卡片时 BFS 高亮上下游链 `data-pm-xray="linked"`，无关卡 `data-pm-xray="dim"`，否则 `idle`；边条对应 `[data-pm-edge-xray]`。
- **卡片菜单与防误触**：`[data-pm-card-menu-toggle]` 打开 `···` 菜单 `[data-pm-card-menu]`，收纳 `archive` / `terminate` / `delete`，均为两段确认：首次点击置 `data-pm-card-action-armed="true"` 并切换文案（`Confirm archive` / `Confirm terminate` / `Confirm delete task`）与提示 `Click the same action again to confirm; Esc cancels.`，再次点击才调用动作；切菜单、点卡片或按 Esc 取消。legacy 只读卡仍可通过菜单终止/归档，无主动作。
- **草稿编辑 / 预算 / 冲突抽屉**：`[data-pm-draft-drawer=<taskId>]` 编辑未启动任务标题/目标/优先级/模板/模式、勾选依赖 `[data-pm-draft-dep]`、编辑上游 handoff 契约（`[data-pm-draft-contract-edit]` 打开契约抽屉），保存 `[data-pm-draft-save]` 调用 `update` 并增量增删依赖边，`[data-pm-draft-start]` 保存并 `start`；错误在 `[data-pm-draft-error]` 显示。`[data-pm-budget-drawer]` 展示 Spent/Cap/Fresh token cap、已用/上限输入 `[data-pm-budget-input="maxCost|maxFreshTokens"]`（0=无上限）、部分/全部未定价提示与继承默认 `[data-pm-budget-defaults]`（模板/模式/默认超时/默认截止），保存 `[data-pm-budget-save]` 调用 `configure {workspaceBudget}`，`[data-pm-budget-settings]` 跳转完整 Settings。`[data-pm-conflict-drawer=<taskId>]` 列出 `[data-pm-conflict-file]` 冲突文件并提供关闭按钮。
- **偏好持久化**：`programmatter.uiPrefs.v1`（`localStorage`）保存 `mainView`（默认 `board`，可切 `pipeline`）、`workspaceId`、`boardView`（`lanes`/`gantt`）、`ganttZoom`（`compact`/`fine`）、`highlightCritical`、`query`、`archivedOpen`、`scrollLeft` 与 `laneScroll`；所有读写包在 try/catch 中，JSON 损坏/缺失/存储不可用时回退默认值。刷新后恢复上次顶层视图、工作区、搜索、归档折叠、Gantt 选项与滚动位置；模块导出 `readUiPrefs/writeUiPrefs/resetUiPrefs/UI_PREFS_KEY` 供测试校验。
- **任务搜索**：任务板头部搜索框 `[data-pm-board-search]`（placeholder 提示 `/`）；输入按空白分词，对清洗标题/目标/taskId/分支/列/优先级做 AND 子串过滤，列计数与 Gantt 行/边同步使用过滤后的子集；有查询时显示计数 `[data-pm-board-search-count]`（`{shown} of {total} tasks`）、清除按钮 `[data-pm-board-search-clear]`，零匹配时在列上方显示 `[data-pm-board-no-match]` 提示与 `[data-pm-board-no-match-clear]`。`Escape` 清空查询，`/` 在非输入控件且无打开层时聚焦搜索框（并 `preventDefault`）；查询写入偏好并可跨挂载恢复。
- **快速跳转（Quick jump）**：顶栏 `[data-pm-palette-open]` 或 Ctrl/⌘ K 打开 `[data-pm-palette]`（`role=dialog`，背景 `[data-pm-palette-backdrop]` 点击关闭）；按需读取 `dsh/workspace_board` 与 `dsh/task_card` 全量列表，按「Views / Workspaces / Tasks」分组列出顶层视图（默认第一项为 Workspace board）、工作区与任务卡（`[data-pm-palette-item]`、`[data-pm-palette-index]`、`aria-selected`）。输入框 `[data-pm-palette-input]` 分词过滤，↑/↓ 循环、Enter 执行、Esc 关闭；`Views` 写入偏好并切换视图，工作区行写入 `workspaceId` 并切到对应任务板，任务行若已有根会话则钉住根会话下钻五阶段、否则聚焦其工作区任务板并展开该卡；加载中/空结果/请求失败分别显示 `[data-pm-palette-loading]`、`[data-pm-palette-empty]` 与内联 `[data-pm-palette-error]`。
- **键盘、确认与无障碍**：任务板根节点可接收键盘（`tabIndex=-1`），`Esc` 依次关闭契约抽屉/清理草稿 → 草稿抽屉 → 预算抽屉 → 冲突抽屉 → 元编排抽屉 → 设置 → 新建任务表单 → 卡片菜单（并清确认态）→ 删除确认 → 急停确认 → 搜索；`/` 仅在非输入控件且无打开层时聚焦搜索。依赖边与契约删除保持两段确认（`data-pm-edge-delete="confirm"` / `data-pm-contract-delete="confirm"`）；卡片菜单中的 archive/terminate/delete 同样两段确认。内联提示 `[data-pm-board-note]` 按错误/状态分别使用 `role="alert"`/`role="status"` 与 `aria-live`。
- **时间暂停横幅**：板因时间约束暂停时暂停横幅带 `data-pm-board-time-paused="1"` 并显示任务/板级截止原因；预算超限或人工暂停时该属性为 `"0"`，恢复后清除。
- **依赖边条**：边列表 `from → to` + `Lock/Unlock` + `×`；锁标记 `human` / `meta_orchestrator`；`×` 首次点击 arm（显示 `Confirm delete?`），再次点击才删除边并刷新，Esc 或其它动作取消；与契约抽屉共用 `hub.update`/`delete`。
- **构造与设置**：`New task` 表单（标题/目标必填，优先级、模板、模式、时间约束 `[data-pm-board-input="timeoutMs"]`（毫秒，留空继承）与 `[data-pm-board-input="deadlineAt"]`（ISO 时间戳，留空继承）、依赖多选）；`Settings` 表单含 WIP 上限、`maxCost`、`maxFreshTokens`、`autopilot`、时间策略行 `[data-pm-board-settings-time]`（`defaultTimeoutMs`、`defaultDeadlineAt`、`deadlineAt`、`pauseOnTimeout`）与元编排模型覆盖（`Provider` / `Model` / `Reasoning` 输入，占位提示「继承默认」；从 `metaOrchestrator.overrideModel` 预填）。保存调用 `configure {wipLimit, workspaceBudget, autopilot, timePolicy, metaOrchestratorModel}`；`provider` 与 `model` 均非空才发送 `{provider, model, reasoningEffort?}`，否则发送 `null` 清除覆盖、回退 profile 默认路由。`Pause all` / `Resume all` 单击；`Emergency stop` 两段确认（先 `Emergency stop`，变 `Confirm stop` 再点才发 `emergency_stop_all`）。
- **Gantt 视图**（`[data-pm-gantt="true"]`，空态 `[data-pm-gantt="empty"]`）：
  - 布局由纯函数 `boardDagLayout(cards, edges)` + `ganttLayout(...)` 计算：Kahn 拓扑分层、优先级高→低/创建时间早→晚/ID 升序稳定排序；权重 `estimate > 0 ? estimate : 1`；关键路径 = 最长加权路径（`criticalPath{taskIds,totalWeight,length}`），最大并行度来自同层任务数。时间轴覆盖最早 `startedAt`、所有 `dueAt`（任务截止/超时）至 `max(now, validation.at, mergedAt, archivedAt)`。
  - 已启动任务绘制 `[data-pm-gantt-bar=<taskId>]`，恒分 5 段 `[data-pm-gantt-seg=orchestrate|execute|validate|human|archived]`（阶段边界由 `startedAt`/`validation.at`/`mergedAt`/`archivedAt`/now 推导，宽度按比例）；未启动任务绘制虚线槽 `[data-pm-gantt-slot=<taskId>][data-pm-gantt-slot-level]`（对齐前驱末端 + 16px 或 0，按拓扑层排布）。有 `dueAt` 的任务绘制绝对定位的虚线截止标记 `[data-pm-gantt-deadline=<taskId>][data-pm-gantt-overdue="true|false"]`（超期为错误色，`<title>` 显示 `Deadline …` / `Overdue …`），行标签在超期时显示 `[data-pm-gantt-overdue-badge]`。行 `[data-pm-gantt-row=<taskId>][data-pm-gantt-column][data-pm-gantt-started][data-pm-gantt-critical]` 复用卡片视觉 Token：7px 状态灯 `[data-pm-gantt-statuslight]`（列/阶段同色，归档静态 `✓`）、分支/无隔离徽标 `[data-pm-gantt-branch]`（`⎇ task-xxxx` 青色或 `⚠ 无隔离` 琥珀）、四阶段 2px 分段进度 `[data-pm-gantt-progress]`（`ORCHESTRATE/EXECUTE/VALIDATE/HUMAN`，已完成浅灰、当前主色、未来 dim）、等宽账本 `[data-pm-gantt-spend]`（`$x.xx* · N`，tabular-nums，省略“新增”，tooltip 给出分项），并显示标题、关键路径徽章与超期徽章；点击未启动的非 legacy 草稿行打开草稿编辑抽屉，已启动行沿用 `onOpenTask` 钉住根会话下钻到五阶段面板；palette `focusTask` 仍可展开内联详情。
  - 依赖边绘制为带圆角的 SVG 正交箭头（`[data-pm-gantt-edge=<edgeId>]` 带 `data-pm-gantt-edge-from/to/critical/locked/selected`、子元素 `.pmv2-gantt-edge-hit` / `.pmv2-gantt-edge-path` / `.pmv2-gantt-arrowhead`）；`<title>` 为 `from → to · 契约摘要或 ganttNoDeps · 锁定状态 · 提示`。点击命中路径打开契约抽屉。关键边仅在关键路径开关打开且两端均在关键路径集合时加粗高亮。
  - 对已启动行拖拽尾柄 `[data-pm-gantt-tail=<taskId>]` 到另一任务行 `[data-pm-gantt-row]`：若已存在同向边则删除该边（`board.ganttUnlinked`），否则创建 `dsh/task_edge`（空 `handoffContract`，`board.ganttLinked`）；drop 后刷新板。
  - 工具栏：`[data-pm-gantt-zoombar]` 中 `[data-pm-gantt-zoom="compact"|"fine"]` 切换 46px/560px 与 54px/900px 布局；`[data-pm-gantt-critical-toggle]` 默认关闭，打开后高亮关键路径行与边；`[data-pm-gantt-locate]` 把滚动容器定位到当前时刻（`nowX - 160`）；`[data-pm-gantt-critical-path]` 显示 `Critical path: A → B → …`（为空时 `No critical path`）；`[data-pm-gantt-now]` 与 `[data-pm-gantt-nowlabel]` 标出当前时刻，`[data-pm-gantt-timeline]` 是时间线标题。Gantt 画布在 `.pmv2-gantt-scroll` 容器内横向滚动，页面本身不横向溢出；1440×900 下 `overflowX=0`。
- **Handoff 契约抽屉**（`[data-pm-contract-drawer]`，`role=dialog`）：点击 Gantt 依赖边或边条区域打开；头部 `[data-pm-contract-edge]` 显示 `from → to`，`[data-pm-contract-close]` × 关闭；锁定状态 chip `[data-pm-contract-locked="true|false"]`（`Locked by meta_orchestrator` / `Unlocked`）。字段 `[data-pm-contract-input="deliverables"|"interfaceSpec"|"verifyCriteria"]` 从边 `spec.handoffContract` 预填（缺省回退旧 `status.handoffContract`，即 `edgeContractOf`），`deliverables`/`verifyCriteria` 一行一条、`interfaceSpec` 单行；`locked` 时全部 `disabled`。`[data-pm-contract-save]` 调用 hub `update` 写回 `spec.handoffContract`（trim/分行）并刷新；`[data-pm-contract-lock="unlock"|"lock"]` 调边 `unlock`/`lock` 动作；`[data-pm-contract-delete]` 两段确认（首次 arm 显示 `Confirm delete?`，再次点击）后删除该边并关闭抽屉；打开契约抽屉会关闭元编排抽屉，反之亦然。
- **Meta-Orchestrator 抽屉**（`[data-pm-orchestrator-drawer]`，`role=dialog`）：头部状态 chip `[data-pm-orchestrator-status=<unbound|planning|awaiting_approval|running|error …>]`、关闭 `[data-pm-orchestrator-close]`；路由 chip `[data-pm-orchestrator-route]`（`Route: provider/model (override|default)`，来自 `metaOrchestrator.model`）；已绑定显示 `[data-pm-orchestrator-session=<sessionId>]`，否则 `[data-pm-orchestrator-unbound]`；显示上次目标 `[data-pm-orchestrator-last-goal]`、错误 `[data-pm-orchestrator-error]`、空闲提示 `[data-pm-orchestrator-idle]`；目标文本域 `[data-pm-orchestrator-goal]` + 提交 `[data-pm-orchestrator-submit]`（空目标在客户端即报错；提交调用 `request_plan {goal}`，成功后清空输入并刷新）；计划块 `[data-pm-orchestrator-plan=<status>]` 含 `[data-pm-orchestrator-plan-text]`、摘要 `[data-pm-orchestrator-plan-summary]`、风险 `[data-pm-orchestrator-plan-risks]`；事件区 `[data-pm-orchestrator-events]` 每条 `[data-pm-orchestrator-event=<eventId>][data-pm-orchestrator-event-kind=<kind>]` 带消息与可选 `[data-pm-orchestrator-suggestion=<eventId>]`，无事件时显示 `[data-pm-orchestrator-no-events]`。
- **错误与空态**：请求全部走既有 `/pm-rpc` 通道（`pm/verb` list/invoke/update/delete），不新增 HTTP 路由、不改变 `/pm/status` 脱敏契约；错误以 `role=alert`/`aria-live` 的内联提示呈现（`Action failed: <message>`），普通状态为 `role=status`；离线/加载/空态与 Phase 1 相同（`Workspace board is unavailable` / `Loading workspace board…` / `No workspaces are registered yet.`）。仅 token CSS、单 style 节点、`@media (max-width: 720px)` 五列在列容器内横滚。

## 7. 验证

- `tests/pm.workspace-board.test.mjs`（**60/60**，B01–B59）：对象/动作 schema、DAG 环与重复拒绝、契约传播与锁定、worktree 隔离与合并冲突、共享回退、WIP/自动续派、工作区预算耗尽与基线重置、暂停/恢复/急停、legacy 只读卡与历史元编排会话排除、持久化/并发幂等、Phase 2 元编排（`dagMetrics`/`criticalPath`/`orchestratorRoute`、配置覆盖与绑定、`request_plan`、计划 DAG/环守卫、`submit_plan` 锁边与空契约拒绝及 `validateContract` 同步、`pending→approve`/autopilot 自动启动、WIP/优先级与 `accept_and_merge` 自动续派、`dismiss`/新计划作用域、orchestrator 用量/预算/重置、`launch_failed`/`validation_failed`/`rework_needed`/`merge_conflict` 事件与去重）。Phase 2.1 时间约束（B51–B58）：任务/板级时间字段继承与校验（非法超时/时间戳拒绝、创建继承 `defaultTimeoutMs`/`defaultDeadlineAt`、`configure` 合并 `timePolicy`）、EDF 先于优先级调度、超期未启动任务不启动且排队 `deadline`、人工 `start` 返回 `PRECONDITION_FAILED`、`enforce_time`/看门狗对运行中任务置 `timedOut*` 并 `pause(interrupt:true)`、`pauseOnTimeout` 暂停整板、板级 `deadlineAt` 中断活动管道并阻断恢复、事件 `deadline_missed`/`task_timed_out`/`board_deadline_missed` 及去重、`resume_all` 超期拒绝与延长/清除时间后恢复并清除 `timePaused`、`submit_plan` 时间风险；B59 校验 legacy 长 prompt 的清洗标题（`《…》` 抽取）保留完整 goal 与 `activeMemberCount`。
- `tests/pm.client.test.mjs`（**591/591**）：Phase 1 K290–K305 覆盖默认任务板/单行顶栏/五泳道+就绪组+归档折叠/三段式紧凑卡片/草稿编辑抽屉/开始与验收合并/设置/新建任务+依赖边/校验/单一状态暂停恢复/急停确认/横幅/边锁/离线空态/仅 token CSS/下钻面包屑返回；Phase 2–3 K306–K320 覆盖双视图切换、Gantt 行/五段时间条/虚线槽/尾柄/时间线/now 线/路由与分支（K307）、fine 缩放 54px 与 locate（K307b）、关键路径行与边高亮及计数（K307c）、展开/收起与视图状态保留（K307d/e）、契约抽屉打开/预填含 `spec.handoffContract`（K308/K308g）/保存/锁定禁用/解锁/删除/关闭（K308b–f）、未绑定编排抽屉与空目标拒绝（K309）、`request_plan` 调用与目标清空（K309c）、pending 横幅文本/摘要/风险/事件/状态/路由（K310）、驳回与批准调用（K310b）、抽屉关闭（K310c）、设置覆盖预填与保存（K311/K311b/K311c 含清空为 `null`）、Gantt 拖尾建边（K312）与删边（K312b）。Phase 2.1 时间界面（K313–K313f）：卡片截止/超期/超时 chip、`deadline` 排队标签与详情时间行（K313）、设置预填与 `timePolicy` 保存（K313b）、`configure` 回读（K313c）、空白时间输入不发送（K313d）、新建任务 `timeoutMs`/`deadlineAt` 进入 spec（K313e）、Gantt 截止标记/超期徽章/`timePaused` 横幅（K313f）。Phase 3 交互体验（K314–K320）：偏好默认值/往返/损坏 JSON 回退/重挂恢复（K314–K314d）、搜索命中/多词/分支/无匹配与清除/`Esc`/`/`/Gantt 过滤（K315–K315d）、卡片两段删除/切换 arm/Esc 取消（K316）、palette 打开与分组与列表调用（K317）、键盘导航与过滤后下钻（K318–K318b）、工作区跳转与任务聚焦（K319–K319b）、palette 失败内联错误（K320）；K300e/K308f 覆盖依赖边与契约的两段删除。Phase 3.1 工作区看板精修（K321–K328）：金额/紧凑计数与预算文案（K321：两位小数、K/M、无上限、未定价）、清洗标题与短 ID（K322）、五列+就绪组+归档折叠+空待办新建槽（K323–K323e）、DAG 端口与 hover X-Ray（K324–K324c）、`···` 菜单两段确认/验收主动作/冲突抽屉（K325–K326b）、草稿抽屉保存依赖同步/直接启动/空标题校验（K327–K327c）、预算抽屉预填/继承默认/保存调用（K328–K328b）。 Phase 3.2 卡片视觉精修（K329–K331c）：卡片三段式自适应结构与条件动作栏（运行/验证/归档零动作栏 DOM、待办启动/阻塞锁定行、人工审核验收/冲突按钮、非 Git 确认归档）、统一 20px 徽标（worktree 青标/`⚠ 无隔离` 琥珀标、无依赖不输出角标、`· 存量` 纯文本、账本省略“新增”且 tabular-nums、完整分项 tooltip）、四段进度阶段映射与 SVG 三点菜单替换、圆形 `data-port` 四态（无连线隐身/已连线微点/hover 亮环/拖拽合法与成环非法）、X-Ray/冲突/归档变体类名与静态样式断言，以及 Gantt 行 Token 复用与 46px 紧凑行高（K330）。
- 全量：`node scripts/run-tests.mjs` → **21/21 套件、1,598 项检查**（conformance 79、controls 75、client 591、pipeline 292、workspace-board 60、site 30 等）；`site/index.html` 与 `tests/pm.site.test.mjs` S22 的统计口径同步更新（1,598 / Protocol conformance 79 / Client & controls 666 / Other suites 326）。
- 线上 DSH Web（`/pm/status` 35 类对象，含 `dsh/workspace_board|task_card|task_edge`）Chromium 实测：1440×900 下选中 `PM E2E`（临时验证工作区 `/tmp/pm-phase2-e2e`，路由覆盖 `opencode-go-2/deepseek-v4.1-flash`，验证后已清理），由真实元编排器根据复合适配目标（两个独立并行模块 + 组合模块 + E2E，4 卡 5 边）生成计划：待批准横幅显示 4 卡/5 依赖、摘要 `Tasks 4 · Dependencies 5 · Max parallelism 2 · Critical path …`；点击 `Approve & start` 后状态转 `approved`、首波两卡启动并依次经 EXECUTE/VALIDATE/HUMAN 验收合并、下游续派，最终进入归档；Gantt 显示行/时间条/槽/5 条边，关键路径开关命中 3 行与 3 边，契约抽屉对锁定边正确预填交付物/接口/验收并显示 `Locked by meta_orchestrator`，元编排抽屉显示真实状态/路由/会话/目标/计划/事件；旧元编排会话不再显示为 legacy 卡（legacyCount 0）；五泳道（旧实测为六列，现合并就绪组）、设置、新建/暂停/恢复/急停、离线空态与移动宽度布局沿用 Phase 1 实测。
- Phase 2.1 时间约束线上实测（临时工作区 `PM Time E2E` / `/tmp/pm-time-e2e`，验证后已删除）：创建任务 A（`timeoutMs:6000`，direct）与任务 B（`deadlineAt` 已过，priority 9）；人工 `start` B 返回 `PRECONDITION_FAILED`（`task deadline … has passed`），A 启动后看门狗在 06:53:42.605Z 到期时将 `timedOutKind` 置 `timeout`、以 `interrupt:true` 暂停管道并把整板置 `paused/timePaused=true`，B 被记 `deadline_missed` 并排队为 `deadline`；事件 `task_timed_out` 与 `deadline_missed` 各一条。Lanes 卡片显示 `⏱ … · Overdue` / `Timed out` 与时间暂停横幅（`[data-pm-board-time-paused="1"]`），Gantt 两条 `[data-pm-gantt-deadline]` 截止标记均为 `Overdue` 且命中 2 个 `[data-pm-gantt-overdue-badge]`，设置表单四个时间字段与占位符正确。`resume_all` 先以 `tasks are overdue (…)` 拒绝并列出 `details.overdue`；通过 `update` 清除 A 的 `timeoutMs` 并置空 B 的 `deadlineAt` 后，超期/超时标记清除且 `resume_all` 恢复成功、`timePaused=false`；再次把 B 的截止改为过去时间后看门狗/`enforce_time` 识别到超期，事件按 key 去重不重复。实测后删除临时工作区、工作树与仓库，并清除持久化 board 状态，`/pm/status` 保持 4 个工作区/4 块板、无残留。
- Phase 3 交互体验线上实测（DSH Web `http://127.0.0.1:3080`，Chromium 390×889 移动视口，验证后清理浏览器偏好）：全局面板默认打开任务板（旧版平铺视图条已移除）；搜索 `mario` 命中 1 张 legacy 卡并显示 `1 of 2 tasks`，无匹配查询显示内联无匹配提示、清除后恢复 2 卡，`Esc` 清空查询、`/` 聚焦搜索框；`Quick jump` 列出 21 行且分组 `VIEWS/WORKSPACES/TASKS`，输入 `zk` 过滤为工作区行 + 2 个 zk-plugin 任务，↑/↓ 切换选中，回车打开已绑定会话任务下钻五阶段并关闭 palette，工作区过滤 `插件开发` 回车切到对应任务板并写入偏好，`Ctrl+K` 再次打开、`Esc` 关闭；切到 Gantt + fine + 关键路径高亮后刷新并重开面板恢复对应状态；0 条页面异常/未处理 rejection。
- 工作区看板精修线上实测（DSH Web，Chromium 390×889 移动视口；验证后清除测试偏好并恢复原会话选择）：默认进入任务板，五条通高泳道（待办含 `就绪排队` 组头与 `推进就绪`、执行中、验证中、人工审核、已归档）与 2px 语义顶轨/计数；legacy 长 prompt 标题被清洗为 `游戏规格与工作流交付` / `优化游戏性能瓶颈`，短 ID `#24259e`/`#b0b29f` 与 `存量 (Legacy)`、`无隔离`、活跃成员/阶段、卡内消耗与依赖计数可见；单行顶栏胶囊显示 `并发 1/3 · $5.55* · 无上限 · 10.5M 新增`；`全部暂停` 与 `全部恢复` 互斥显示；`···` 菜单首次点击进入 `确认归档` 并提示再次点击确认/Esc 取消；点击已启动卡下钻五阶段，顶栏面包屑 `← 游戏开发看板 / 游戏规格与工作流交付` 返回后恢复工作区、五泳道与搜索/折叠/滚动；0 条页面异常，无旧 `Workspace board | Task lanes` 平铺视图条。
- Web 写通道晚挂载与端到端修复（2026-12-16，DSH Web 线上实测）：`apply` 改为 `ctx.inject(['webServer'], …)` 晚挂载后 `/pm-rpc` 不再返回 405；`channel.js` 优先使用 DSH 路由传入的 owner Peer（旧宿主无 Peer 才回退 `connection.admit`），未登录 `POST /pm-rpc/pm/verb` 返回 401、登录后返回 200。Chromium 实际在 `插件开发` 工作区创建任务 `E2E 405 channel check`（`Task created.`、`#3c0d68`、`No isolation`、`0 active · Idle`、`Start`）并经 `···` 两段确认删除（`Task deleted.`）；预算抽屉、`Gantt`/泳道切换、搜索、palette、下钻面包屑 `← 插件开发看板 / 流水线编排冒烟测试` 与返回恢复均通过，0 页面异常。
- 卡片视觉精修 v3 线上实测（DSH Web，Chromium；验证后恢复原会话选择）：线上 `/pm/status` 的 `client.rev = 0d542b50a49c`，仓库 `client.js` 932334 字节、线上 932336 字节（loader 追加 `;` 行，去掉该行与 sourceMappingURL 后逐字节一致）；任务板仍为单行顶栏、五条通高泳道与归档窄轨。实测确认运行中/人工审核 legacy 卡不输出动作栏 DOM，卡内为头部（SVG 三点菜单 + 状态灯 + 清洗标题）、调度元数据行（分支/无隔离徽标、运行进度徽标、四段进度条、`←N`/`N→` 角标）、遥测底栏（`#xxxxxx · 存量` 与 `$x · N` 等宽账本，省略“新增”）三段结构，卡片左右各 1 个圆形端口（无连线为 `none` 隐身，已有连线为 `edge` 微点）；Gantt 行高 46px、四段进度与状态灯/分支/账本 Token 与卡片一致，切回泳道保持偏好；`···` 菜单两段确认、预算抽屉与面包屑返回沿用前轮实测。冲突/归档/X-Ray/拖拽端口变体、hover 400ms tooltip 等由 K329–K331c 单测与静态 CSS 断言覆盖，线上未逐一构造对应数据。
- 线上限制说明：真实 R2 `recruit` 审批在 E2E 中由人工通过 `dsh/approval` 的 `question`（选推荐项）与 `tool`（批准）动作放行；`accept_and_merge` 由人工在面板/`pm` 面触发；`accept_and_merge` 要求主工作树无未提交改动，任务代理在隔离 worktree 提交（验证中曾出现代理跟随绝对路径写主仓库的隔离失败，已通过 `instructionFor`/`orchestratorPrompt` 强化隔离与相对路径约束并重载验证）。

## 9. 范围说明

工作区任务板做的是**任务级并行编排**：WIP、DAG 依赖、工作树隔离、人工闸门合并、自动续派与工作区预算；它不替代五阶段管道的阶段契约、阶段路由与模型冻结要求，也不引入多人协作或跨工作区共享队列。单任务仍以根会话为单位，子代理只作为该任务的成员参与。
