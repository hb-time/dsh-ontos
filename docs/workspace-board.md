# 工作区并行任务板（Workspace Board）

> 在五阶段单任务管道之上增加**工作区级并行编排**：一个工作区是一块任务板，任务是 DAG 节点（依赖边携带交付契约），每个任务成功后按依赖自动续派；任务卡可下钻回原来的五阶段管道面板查看细节。单任务五阶段面板保持原样，面板默认仍打开五阶段视图，顶部 `Workspace board` / `Task lanes` 视图条用于在任务板与五阶段视图之间切换。

## 1. 对象模型

三个新 kind（均在 `packages/host/src/providers/board.js`，注册进同一 `PmHub`，对外仍是同一套 `pm://` 地址与动词）：

| 对象 | URI | 说明 |
|---|---|---|
| 任务板 | `pm://dsh/workspace_board/<workspaceId>` | 每个已注册工作区一块板；`spec` 保存 WIP 上限、autopilot、任务默认配置、工作区预算；`status` 由任务卡实时派生（列计数、WIP、预算、暂停/急停状态） |
| 任务卡 | `pm://dsh/task_card/<taskId>` | 一个任务：标题、目标、模板/模式/角色/依赖要求、优先级、预算、模型路由、启动后的会话/管道/工作树、校验结果 |
| 依赖边 | `pm://dsh/task_edge/<edgeId>` | 有向边 `fromTaskId → toTaskId`：`toTaskId` 必须等 `fromTaskId` 合并后才能启动；边上的 `handoffContract` 描述上游交付物与验收标准，并被复制进下游管道的 `VALIDATE` 阶段契约 |

既有 `dsh/pipeline` 等对象不受影响：没有绑定任务卡的历史顶层管道（`workspaceId` 缺失或为 `null` 的不产生板）派生为只读 **legacy 任务卡**（`legacy: true`、`task-` 外的 `legacy:<root>` id），进入 `validating` / `archived` 等列，可点击下钻但不能改配置/删除，只能 `accept_and_merge` 或 `archive`。

### 任务板动作

| 动作 | 风险 | 语义 |
|---|---|---|
| `configure` | R1 | 修改 `wipLimit`（1–32）、`autopilot`、`defaults{template,mode,role,requires,budget,modelRoutes}`、`workspaceBudget{maxCost,maxFreshTokens}`、`resetBudgetUsed`（把当前已用设为基线）；`update` 动词同语义 |
| `promote_ready` | R1 | 按优先级（高→低）、创建时间排序，启动依赖已全部满足且（autopilot 或已排队或有上游的）未开始任务；受 WIP、暂停、预算闸门约束 |
| `pause_all` | R2 | 暂停板并暂停所有已启动管道（可带 `interrupt:true`），新建任务进入排队 |
| `resume_all` | R2 | 预算仍超限时拒绝（`PRECONDITION_FAILED`）；否则恢复板与已暂停管道并续派 |
| `emergency_stop_all` | R3 **humanOnly** | 暂停所有已启动管道并标记 `emergencyStopped`，只能由人类面触发 |

### 任务卡动作

| 动作 | 风险 | 语义 |
|---|---|---|
| `start` | R2 | 依赖未合并 → `PRECONDITION_FAILED`；WIP 满/暂停/预算耗尽 → 自动排队（`ready_queued` + `queued`）；否则建工作树/会话/管道并启动，原子返回 `{taskId, sessionId, worktree}` |
| `accept_and_merge` | R2 **humanOnly** | 要求 `VALIDATE` verdict 为 `pass`、板上无未提交改动、主工作树在基线分支；执行 `git merge --no-ff --no-edit`，冲突时自动 `merge --abort` 并保留任务于 `human_review`；成功后终止管道并清理工作树（保留分支），自动续派下游依赖 |
| `archive` | R1 | 未合并则先终止管道；归档并清理工作树（保留分支）；幂等，可对已合并任务重复调用，自动续派 |
| `terminate` | R1 | 终止管道但保留任务卡（不归档） |
| `delete` | R2 | 只能删除未启动、未合并、未归档的任务；已启动任务需终止/归档而非删除 |

`update` 可改字段：标题、目标、模板、模式、角色、requirements、优先级、预算、模型路由；`startedAt` 已设置（配置冻结）后只能改 `title/priority`，其余字段返回 `PRECONDITION_FAILED` 式字段错误。`legacy` 卡不可更新或删除。

### 依赖边动作与恒等约束

- `lock` / `unlock`（R1）：锁定后 `handoffContract` 不能再改，`update` 返回 `CONFLICT`；人类锁定的边只能由人类解锁（AI/系统解锁返回 `PERMISSION_DENIED`）。
- 建立/修改/删除边时自动把 `deliverables`→`output`、`verifyCriteria`→`acceptance`、`interfaceSpec`→`input` 写入下游任务的 `validateContract`；若下游已启动且管道未终止，同时调用 `control.action(root,'set_contract',{stage:'VALIDATE',...})` 把契约实时写进运行中管道。
- 校验：两端任务必须存在且同工作区；禁止自依赖；重复边 `CONFLICT`；任何成环边 `PRECONDITION_FAILED: dependency cycle: adding this edge would make the graph cyclic`（在写入前检查）。

## 2. 列与生命周期

派生列（`COLUMNS`）：`backlog` → `ready_queued` → `running` → `validating` → `human_review` → `archived`。

```text
backlog        新建且依赖未满足，或未启动的普通任务
ready_queued   依赖已全部合并，且未启动（排队原因：WIP 上限 / 暂停 / 预算）
running        已启动管道尚未产出 VALIDATE verdict（或失败）
validating     校验中（VERDICT 未出且管道未归档）
human_review   VALIDATE verdict=fail 或合并冲突（可直接 accept_and_merge 重试/归档）
archived       已合并（merged）或已归档（archived）
```

任务卡在 `accept_and_merge` 成功后同时处于 `merged=true, archived=true`（`archived` 列），下游从此满足前置条件。`wipCount` 只统计 `running + validating`。

## 3. 启动与 Git 工作树隔离

`start` 在拿到工作区路径后解析 git 信息（`git rev-parse`）：

- 若工作区是 git 仓库：以当前分支为 `baseBranch`，用 `git worktree add -b pm/task-<taskId> <worktreeRoot>/<workspace>/<taskId> <baseBranch>` 创建隔离工作树（`worktreeRoot` 默认 `$DSH_HOME/programmatter/worktrees`，可选项覆盖）；新会话与管道在该工作树 cwd 下创建。
- 否则降级为 `shared_fallback`（直接在会话 cwd/工作区路径启动），并在任务卡上标记 `worktree.mode='shared_fallback'` 与原因。
- `accept_and_merge` 在 `worktree` 模式下要求工作区主工作树干净且位于基线分支，合并成功后 `git worktree remove --force` + 保留分支；`archive` 只清理工作树、保留分支以便追溯。
- 合并产生冲突时 abort，记录 `wt.status='conflict'`、`conflictFiles`、`mergeAttempts`，任务进入 `human_review`，不归档、不续派。

每个任务启动时把继承的配置（`template/mode/role/requires/budget/modelRoutes`）解析成管道配置：`set_budget`、按阶段 `set_model_policy`、`set_contract(VALIDATE)`，再 `launch`（`template` 默认来自板级 `defaults`，任务自身字段覆盖；`mode` 默认 `defaults.mode ?? 'orchestrate'`）。下游启动时把上游合并提交的 `git show --stat` 摘要、VALIDATE note 与交付契约写入启动 handoff 指令。

## 4. 配置继承、WIP 与工作区预算

- 任务 `create` 时标题/目标为空拒绝；`template`/`mode` 省略时继承板级 `defaults`；`createdBy` 由执行者自动判定（人类面 → `human`，其余 → `meta_orchestrator`），也可显式传入（Phase 2 预留接口，目前用于展示）。
- 任务与板均可设置 `budget{maxCost,maxFreshTokens,...}`；板级 `workspaceBudget` 是**整个工作区**的总额：`budgetStatus` 汇总所有任务管道的 `costUsed`/`freshTokensUsed`（扣除 `resetBudgetUsed` 建立的基线），`>=` 上限即 `exceeded`，到达 80% 置 `attention`。超限时 `beginStart` 自动暂停已启动管道并拒绝人工启动（任务排入 `ready_queued`，原因 `budget`），`resume_all` 被拒绝，直到提高预算或 `resetBudgetUsed`。
- WIP：`wipCount >= wipLimit` 时新任务排入 `ready_queued`（`queueReason:'wip_limit'`），任一任务合并/归档后 `promoteWorkspace` 自动按优先级续派。
- 自动续派（`scheduleReconcile`，30ms 去抖，可按选项关闭 `autoReconcile:false`）：`accept_and_merge` / `archive` / `terminate` / 满额恢复后触发，只启动 `autopilot===true`、已排队或存在上游依赖的就绪任务。`promote_ready` 动作可供人类显式触发。

## 5. 并发与持久化

- 所有板级写动作在 `control` 的互斥锁内执行（`lock: 'workspace:<id>'` 语义），并发启动不会超卖 WIP 或重复启动同一任务。
- 状态文件：`$DSH_HOME/programmatter/workspace-board-state.json`（`options.workspaceBoardStateFile` 可覆盖；`stateFile: null` 为纯内存）。测试中可完全在内存运行。
- 板上暂停/急停状态、WIP、预算基线、任务/边均持久化；进程重启后 `promote_ready` / `resume_all` 可继续。
- 幂等：`accept_and_merge`、`archive`、`terminate` 对已完成任务返回 `alreadyMerged` / `alreadyArchived` 而不报错；`idempotencyKey` 仍由核心运行时统一处理。

## 6. 面板二级下钻（Web UI）

`packages/host/client.js` 的新面板（S03 暗色体系）：

```text
Workspace board  [ws-1 ▾]  WIP 1/3 · Cost budget 0.5/2 · Fresh token budget 1200/10000
[New task] [Settings] [Gantt (planned)] [Promote ready] [Pause all] [Resume all] [Emergency stop]
 paused banner / budget-exceeded banner
 backlog(1) │ ready_queued(0) │ running(1) │ validating(0) │ human_review(0) │ archived(2)
 task cards:  #id  title  P7  chips (legacy/merged/queued/verdict/worktree/conflict)
              actions: Start · Accept & merge · Archive · Terminate · Delete · Details
 dependency strip: from → to  [Lock/Unlock] [×]
```

- 面板顶部视图条：`Workspace board` | `Task lanes`；全局面板默认仍打开既有五阶段 `pipeline` 视图（既有客户端测试保持不变），点 `Workspace board` 切到任务板。点卡片（已启动/有根会话）进入二级视图：原五阶段管道面板被钉住到该任务的根会话（`initialRoot`/`initialWorkspace` 透传给既有 `ToolsTab`），视图条显示 `→ Task detail · <sessionId>` 面包屑；点 `Task lanes` 清除钉住回到未钉住的五阶段面板；点 `Workspace board` 回到任务板。
- 卡片行内 `Details` 展开内联详情（目标、创建者、上游/下游、工作树分支与状态、冲突文件、VALIDATE 契约）。
- `New task` 内联表单：标题/目标必填，优先级默认 5，模板与模式留空即继承板级默认；依赖勾选器只列未归档、未合并、非 legacy 的任务；提交后若选择了依赖，自动创建 `task_card` 再逐一创建 `task_edge`（空 handoffContract）。
- `Settings` 内联表单：WIP 上限（1–32）、`maxCost`、`maxFreshTokens`、`autopilot` 开关，读取自板 `status`，保存走 `configure`。
- `Emergency stop` 两段点击（先 `Emergency stop` → 变 `Confirm stop`，再点才发 `emergency_stop_all`）；`Pause all` / `Resume all` 单次点击。
- 离线/加载/空态：`Workspace board is unavailable: <message>` / `Loading workspace board…` / `No workspaces are registered yet.`；所有错误以 `role=status` 的内联提示呈现（`Action failed: <message>`）。
- 请求全部走既有 `/pm-rpc` 通道（`pm/verb` list 与 create/invoke/delete），不新增 HTTP 路由、不改变 `/pm/status` 脱敏契约。
- 板样式 `BOARD_CSS` 与 `MOTION_CSS` 共用同一 `<style>` 节点，全部用 S03 token；`@media (max-width: 720px)` 下每列保持 `min-width: 140px`，六列在列容器内横向滚动（`overflow-x: auto`），页面本身无横向溢出。

## 7. Phase 2 预留接口

- `createdBy: 'human' | 'meta_orchestrator'` 已落在任务 spec/status 与卡片 `data-pm-task-created-by` 上，供后续元编排器来源区分。
- `Gantt` 按钮已在工具栏渲染为 `disabled` 占位（`data-pm-board-gantt="planned"`，title `Gantt view is planned for Phase 2`），不发起任何请求。
- `lock`/`unlock` 的锁定者值已区分 `human` 与 `meta_orchestrator`，人类锁只能由人类解锁的逻辑先于元编排器落地。

## 8. 验证

- `tests/pm.workspace-board.test.mjs`（37/37 项，B01–B36…）：对象/动作 schema、DAG 环与重复拒绝、契约传播与锁定、worktree 隔离与合并冲突、共享回退、WIP/自动续派、工作区预算耗尽与基线重置、暂停/恢复/急停、legacy 只读卡、持久化、并发幂等。
- `tests/pm.client.test.mjs` K290–K306（35 项）：默认任务板视图条、六列计数、卡片状态与动作集合、内联详情、开始/接收合并、设置预填与保存、新建任务 + 依赖边原子两请求、空表单校验、暂停/恢复/两段急停、暂停/急停/预算横幅、依赖边锁定/解锁/删除、离线/加载/空态、仅 token CSS、点击卡片钉住五阶段下钻、未启动卡片点击仅展开详情、抽屉隐藏视图条、Gantt 占位。
- 全量：`node scripts/run-tests.mjs` → **21/21 套件、1,491 项检查**（client 513、pipeline 292、workspace-board 37、site 30 等）。
- 线上 DSH Web（`/pm/status` 35 类对象，含 `dsh/workspace_board|task_card|task_edge`）Chromium 实测：`Workspace board`/`Task lanes` 视图条切换、六列计数与 legacy 只读卡渲染、`Details` 内联展开/收起、`Settings` 与 `New task` 表单开合、`Gantt` 禁用占位；点击 running legacy 卡下钻到该根会话五阶段面板（`→ Task detail · session-…` 面包屑）、`Task lanes` 清除钉住。1440×900 无横向溢出；390×844 页面无溢出、列容器内横滚（实测 `data-pm-board-workspace` 仅 4 个真实工作区，不产生 `null` 板）。

## 9. 范围说明

工作区任务板做的是**任务级并行编排**：WIP、DAG 依赖、工作树隔离、人工闸门合并、自动续派与工作区预算；它不替代五阶段管道的阶段契约、阶段路由与模型冻结要求，也不引入多人协作或跨工作区共享队列。单任务仍以根会话为单位，子代理只作为该任务的成员参与。
