# ontos 插件（知识 + DSH 对象总线）

这个插件做两件事：

1. **知识**：把《ontos 工程级设计规范与落地向导（v2.0）》打包成 DSH 技能 `ontos`，Agent 在需要 PM 化某个系统时按需加载完整规范。
2. **运行时**：把 ontos Hub 投影到 DeepSeek Harness 自身的可操控对象上，暴露一个固定工具 `pm`，用恒定动词与策略层统一发现、描述和操作这些对象。

## 运行时能力

### 对象种类

| URI | 说明 | 可写 |
|---|---|---|
| `pm://dsh/hub/self` | Hub：kind 清单、统计、租约、同步错误 | — |
| `pm://dsh/tool/<name>` | Agent 工具；`invoke` 走 DSH 工具策略管线 | 间接 |
| `pm://dsh/skill/<name>` | 技能；`load` 读取正文 | — |
| `pm://dsh/job/<id>` | 后台任务；`output` / `kill` | 控制 |
| `pm://dsh/session/<id>` | 会话（live + 持久化冷会话全量）；status 含 live/标题/模型/队列/上下文压力/goal/归档/workspace；`tail` 读有界事件切片、**`events` 返回该会话的运行时间线**、`select_model` 切换模型、`create` / `prompt` 建会话并发消息 | 是 |
| `pm://dsh/agent/<id>` | Agent；`inject`（不唤醒）/ `cancel`；`status.lane` = `IDLE`/`RUN`/`APPROVE`，带标题、模型、队列与待决决定 | 是 |
| `pm://dsh/approval/<id>` | 待决的人机决定（工具审批或 `ask_user_question`）；`approve` / `reject` / `answer` 仅人类可调用 | 是（仅人类） |
| `pm://dsh/pipeline/<rootSession>` | 五阶段管道：`status.stages.{ORCHESTRATE,EXECUTE,TOOLS,VALIDATE,HUMAN}` 派生快照；`assign` / `release` / `advance` / `provide` / `set_goal` / `set_budget` / `terminate` / `draft_artifact` / `verdict` / `pause` / `resume` | 是 |
| `pm://dsh/stage/<rootSession>:<STAGE>` | 单阶段对象：`status.{state,count,sessions,contract,verdict,assignable}`；`assign` / `release` / `advance` / `set_contract`（委托所属管道，支持 input/output/readTools/writeTools/acceptance） | 是 |
| `pm://dsh/pipe/<rootSession>` | 阶段间信息管道：有界消息环 + `send` / `deliver`（投递到目标阶段会话，`agent.inject` 不唤醒） | 是 |
| `pm://dsh/artifact/<root>:<art>` | 版本化工件：`write`（draft+1）/ `commit`（humanOnly R2）/ `discard` | 是（commit 仅人类） |
| `pm://dsh/fs/<path>` | 工作区文件；`read` / `write` / `edit`（后两者走 write/edit 工具） | 是 |
| `pm://dsh/plugin/<name>` | 插件 bundle；`set_enabled`（走 plugin_manager 工具，审批生效） | 是 |
| `pm://dsh/schedule/<id>` | 计划任务；`run` / `pause` / `resume` / `delete`，支持 create | 是 |
| `pm://dsh/goal/<session>` | 会话目标；`pause` / `resume` / `complete` / `block` | 是 |
| `pm://dsh/cwd/<session>` | 会话工作目录；`set` | 是 |
| `pm://dsh/workspace/<workspaceId>` | Host Workspace 注册表行：path/title/会话归属/顺序/归档/pin；`rename` / `delete`(humanOnly) / `move_session` | 是 |
| `pm://dsh/workspace/registry` | 注册表板：`order` + 全局归档/pin 集合；`create`(humanOnly) / `reorder` / `archive_session`(humanOnly) / `unarchive_session` / `pin_session` / `unpin_session` / `resolve_path` | 是 |
| `pm://dsh/model/<provider>::<model>` | Host 模型目录中的一条可路由路由（含 reasoning efforts、部署默认标记）；切换走会话动作 `select_model` | 否（观测） |
| `pm://dsh/event/<e-id>` | DSH Host 事件桥投影（29 个精选事件的有界环，含 `start/end` + 耗时）；只读 | 否（观测） |
| `pm://dsh/permission/<session>` | 权限预设；`set` | 是 |
| `pm://dsh/web/self` | Web 能力；`search` / `fetch` | 只读 |
| `pm://dsh/subagent/<session>` | 子代理目录 | 只读 |
| `pm://dsh/setting/<ns>` | 插件配置命名空间（密钥已脱敏）；`update` / `replace` 带 revision 乐观锁 | 是 |
| `pm://dsh/command/<name>` | 已注册的斜杠命令目录 | 只读 |
| `pm://dsh/mcp/<name>` | 托管 MCP 服务器；`restart` / `probe` | 是 |
| `pm://dsh/team/<task>` | Agent Team 任务板；`claim` / `complete` / `reopen` / `edit`（revision CAS） | 是 |
| `pm://dsh/pack/<name>` | 已注册 Pack；`validate`（V1–V8 报告）/ `reload` | 是 |
| `pm://dsh/takeover/<session>` | UI 接管状态机；`begin` / `progress` / `request_approval` / `approve` / `reject` / `end` / `interrupt` | 是 |
| `pm://dsh/registry/<pack>` | 本地 Pack 注册表；`verify` / `refresh` / `register`（sha256 + Ed25519） | 是 |
| `pm://dsh/execution/<id>` | 执行记录（Ledger）；每次 `pm` / UI / Console / MCP 调用落一条，含 `traceId`/`requestId`/`callId`；`summarize` / `clear` | 是 |
| `pm://dsh/monitor/self` | 可观测对象；聚合 health（live/ready/reasons）、metrics（含 approvals）、派生 alerts 与最近事件；`refresh` | 否（观测） |
| `pm://dsh/ui/<id>` | 宿主前端控件；`spec` 是期望状态、`status` 是浏览器回报（异步 reconcile）；动作型控件为一次性请求 | 是 |

| `pm://dsh/workspace_board/<workspaceId>` | 工作区任务板；`configure`（含 `timePolicy`）/ `promote_ready`（EDF）/ `enforce_time` / `pause_all` / `resume_all`（超期或板级截止已过时拒绝）/ `emergency_stop_all`（R3 humanOnly），`update` 同 `configure` | 是 |
| `pm://dsh/task_card/<taskId>` | 工作区任务卡；`start` / `accept_and_merge`（R2 humanOnly）/ `archive` / `terminate` / `delete`；既有管道派生为只读 legacy 卡 | 是 |
| `pm://dsh/task_edge/<edgeId>` | 任务依赖边（DAG）；`handoffContract` 自动同步到下游 `VALIDATE` 契约；`lock` / `unlock`（人类锁只能由人类解） | 是 |

共 35 类（在 `dsh/pipeline`、`dsh/pipe`、`dsh/artifact`、`dsh/stage` 基础上新增工作区并行任务板 `dsh/workspace_board`、`dsh/task_card`、`dsh/task_edge`；设计、动作语义与验证见 [docs/workspace-board.md](../../docs/workspace-board.md)）。`pm://dsh/hub/self` 提供 R0 诊断动作 `sync_profile`（强制一次调和并返回每个 Provider 的耗时与 totalMs）。`/pm/status` 的 `client` 字段会报告客户端面板是否已被 Host 组装进浏览器图（`composed`、`rev`、实际服务 URL），可用于确认 UI 已接线。

### 动词

`list get describe relations query create update delete invoke watch subscribe batch lease`，外加意图层 `plan` / `exec`。

- 结果统一为 Result Envelope：`ok`、`code`（25 个标准码）、`data`、`hint`、`retryable`、`warnings`、`details`、`trace`。
- `update` 支持 `ifVersion` 乐观锁 → `CONFLICT`；写动词支持 `idempotencyKey` → 同键同参数只执行一次；支持 `deadline` → `DEADLINE_EXCEEDED`。
- `subscribe` 基于事件游标（`since` / `waitMs` 长轮询）；游标早于保留窗口返回 `RESYNC_REQUIRED`。
- `lease` 有 TTL、可续租、可抢占；AI 不能抢占人类租约。`release` / `renew` 用 `id`（或 `scope`）传租约 id。
- `plan` 把自然语言匹配到 provider 声明的 intents，展开为原子步骤并逐步预检风险；`exec` 逐步执行并产出 trace + verify 结果。

### 策略层

- 角色 × 风险矩阵：`human` / `ai` / `automation` / `system` / `device` / `local-operator` × `R0`–`R4`。
- AI：R0–R1 直接执行；R2+ 先 `dryRun` 再带 `approval`；R4 拒绝（`PERMISSION_DENIED`）。
- 会话预算 `budget:{maxOps,maxRisk}` → `BUDGET_EXCEEDED`；provider 互锁 → `INTERLOCKED`；租约 → `LEASE_HELD`。
- 审批桥接到 DSH 自己的 approval seam（需要开放式 turn；不可用时返回 `APPROVAL_REQUIRED`）。
- 写操作产生 `action_started` / `action_finished` 审计事件。

### 对象模型

- 每个对象有 `spec` / `status` / `meta`；`meta` 含 `version`、`generation`、`observedGeneration`、`lifecycle`、`quality`、`observedAt`、`createdAt`、`updatedAt`、`source`、`binding`。
- `version` 任何变化 +1；`generation` 只有 spec 变化才 +1；重复观测不产生事件。
- 事件类型：`created`、`updated`、`deleted`、`lifecycle_changed`、`quality_changed`、`reconciled`、`action_started`、`action_finished`、`lease_changed`、`safety`。
- Hub 自身 `status` 暴露统计、租约、同步错误、调用指标、绑定模式与遥测快照；Hub 对象还提供控制动作：`set_binding`（real/replay/shadow）、`capture`、`replay`、`shadow_apply`、`telemetry`、`mcp_tools`。

### Pack 运行时（V1–V8）

`pm://dsh/pack/<name>` 扫描 Pack 目录（默认打包示例目录），解析 `pm.pack.yaml`（YAML → JSON 回退，都不可用返回 `NOT_SUPPORTED`），并执行规范 V1–V8 语义校验，输出 `{ok, errors:[{rule,path,message}], warnings, summary}`。五份规范示例 Pack 全部 0 错误通过；反例能分别触发 V1–V8。

### 绑定模式（real / replay / shadow）

`real` 直连；`replay` 只读录制快照、拒绝一切写入；`shadow` 真实读取但写入只落在影子副本。写入门由运行时统一执行（`set_binding` 等控制动作豁免，避免自锁）。

### MCP 投影（12 工具）

`mcp-tools.json` 与 `@ontos/core/mcp.js` 提供规范 §8.1.1 的 12 个固定 MCP 工具（`matter_list/get/describe/relations/crud/batch/watch/monitor/lease` + `console_plan/exec` + `session_control`），可映射到 hub 动词；`serveMcpStdio` 实现最小 JSON-RPC 2.0 stdio 服务器（initialize / tools/list / tools/call / ping）。

### Console DSL（`pmctl`）

`packages/console` 把同一套 Hub 动词暴露成一套面向人的脚本语言，CLI 为 `pmctl`，浏览器内也能用（面板「控制台」Tab 或状态条按钮）。**同一份 DSL 同时服务两个入口**——`pmctl` 走本机回环 HTTP 端点，Web 控制台走 `/pm-rpc/console/execute`。

命令集：

```text
get <target> [view=brief|spec|status|full]
ls [kind] [kind:x] [trait:x] [k=v|k~v|k<v|k>v ...]
describe <target>              rel <target> [depth=N]
new <kind> k=v ...              set <target> k=v ...        del <target>
call <target> <action> k=v ...
watch <target>                  unwatch <target>            focus <target>
lease acquire|release|renew|list <target> [ttl=5m] [mode=exclusive] [purpose=text]
plan { ... }                    dry { ... }                 batch(saga|stop-on-error|best-effort) { ... }
history [limit=N] [source=tool|ui|console|mcp] [verb=...] [ok=true|false]
status                          help                        <intent text>
```

`plan` / `dry` / `batch` 是脚本内的块命令；`<intent text>` 走 Pack 声明的 `intents`，未命中返回 `NOT_SUPPORTED` 与候选建议（规范要求）。`history` 读执行记录（见下文「执行记录」）。

执行入口与鉴权：

- **CLI**：`node packages/console/bin/pmctl.js 'status; ls kind:dsh/ui'`。Host 激活后，回环端点地址与令牌写在 `$DSH_HOME/ontos/console.json`（端点，默认 `http://127.0.0.1:3081/pm-console`）与 `console.token`（0600）。
- **回环端点**：`POST http://127.0.0.1:3081/pm-console`，`Authorization: Bearer <token>`，body `{"script":"..."}`；无令牌返回 `401 {"code":"UNAUTHENTICATED"}`。回环端点是**本机操作者自己的控制台**，因此以 `local-operator` 语义执行，可授予本机权限；脚本内仍走同一套 `PmHub` 动词，风险矩阵、预算、互锁、审批全程在路径上。
- **Web 控制台**：`POST /pm-rpc/console/execute`，DSH 会话 cookie + owner Peer 鉴权（见下文「鉴权写回通道」）。

### UI 接管状态机

`pm://dsh/takeover/<session>` 实现规范 §8.4.2 的状态机（takeover → working ⇄ awaiting → celebrate → standby / interrupted），带 TTL 自动结束与非法迁移拒绝，并通过 `ontos/takeover` 事件对外广播。

`begin` 必须带 `scope`（非空，建议收窄到 `pm://dsh/ui/` 这类前缀，过宽会被宿主自动审查拒绝）与 `ttl`（如 `"5m"`）；`progress` 带 `step`/`of`/`message`，`end` 带 `summary`。接管对象只在活跃期可解析，`end` 后 `list kind:"dsh/takeover"` 应为空——这是终态，不是丢失。

### HTTP / SSE 端点

Web profile 下在**同源**注册一组端点。`apply` 不静态 `inject` `webServer`（否则 headless 组合会让整个插件永久 pending），而是在 `ctx.inject(['webServer'], …)` 回调中挂载只读 HTTP/SSE、鉴权写回通道与 Console 发现路由；Web 服务晚于插件就绪或重载时会重新挂载并替换旧实例，无 Web 服务时自动跳过。读端点挂在 `/api` 栅栏之外；写端点 `POST /pm-rpc/*` 使用 DSH 的路由级鉴权（`auth: 'required'`），见下文。

| 路由 | 鉴权 | 内容 |
|---|---|---|
| `GET /pm/status` | 免登录·脱敏 | 修订号、绑定模式、对象/事件计数、kind 列表、租约、进行中的接管、遥测摘要、客户端组装状态（`Cache-Control: no-store`） |
| `GET /pm/objects?kind=&trait=&view=&limit=` | 免登录·脱敏 | 有界对象列表（limit 上限 500） |
| `GET /pm/events` | 免登录·脱敏 | Server-Sent Events 事件流（心跳 15 s，最多 32 个客户端，其余方法 405） |
| `GET /pm/healthz` | 免登录 | 存活探针 `{ok, live, at}` |
| `GET /pm/readyz` | 免登录 | 就绪探针 `{ok, live, ready, reasons[], checkedAt}` |
| `GET /pm/metrics` | 免登录 | Prometheus 文本格式的 §10.3 指标 |
| `GET /pm/monitor` | 免登录 | monitor 对象快照（health + metrics + alerts + 最近事件） |
| `GET /pm-console` | 免登录 | Console DSL 的命令清单与回环执行端点地址（只读帮助，不执行） |
| `POST /pm-rpc/<endpoint>` | DSH 路由鉴权（cookie + Host/Origin）+ owner Peer | 浏览器面板的鉴权写回通道（见下文「鉴权写回通道」） |

免登录路由的负载是只读且**经过脱敏**：它们不经过 GUI 的登录校验，因此只暴露聚合字段——接管只给 `phase/step/of`（不含会话 id 与自由文本），租约只给 `id/expiresAt`（不含持有者）。响应带 `x-pm-access: read-only-unauthenticated-redacted`。

**写通道有两条，都不在免登录面上**：

1. `POST /pm-rpc/*`——浏览器面板用，由 DSH Web 路由先完成鉴权并传入 owner Peer（旧宿主无 Peer 时回退 `ctx.connection.admit(req)`）；
2. Console 执行端点——**独立回环服务器** `127.0.0.1:<port>`（默认 3081），bearer token 鉴权，令牌文件 `$DSH_HOME/ontos/console.token`（0600），端点地址记在 `$DSH_HOME/ontos/console.json`。之所以另起一个服务器：DSH 的 Web server 不接受 POST，无法承载脚本执行。

Console 端点无令牌一律 `401 {"code":"UNAUTHORIZED"}`；带令牌时以 `local-operator` 语义执行（因此可授予本机操作者权限），脚本仍走同一套 `PmHub` 动词，风险矩阵、预算、互锁、审批全程在路径上。

### UI 控件控制面（B 方向）

宿主前端控件被投影为 `pm://dsh/ui/<id>`：`spec` 是期望状态，`status` 是浏览器回报的观测状态。两套计数各司其职——`meta.generation` 由 store 统计 **spec 变化次数**，`status.revision` / `status.appliedRevision` 统计 **期望写入序号** 与浏览器已应用到的序号；`applied=false` 时 `meta.quality` 为 `uncertain`，浏览器应用并回报后收敛为 `good`（异步 reconcile）。

覆盖的 17 个控件：

| 控件 | 字段 | 动作 | 实际驱动 |
|---|---|---|---|
| `theme` | preference | — | `theme.setTheme` |
| `typography` | textSize/codeSize/terminalSize | — | `theme.setFontSize(role,px)` |
| `font-family` | textFamily/codeFamily/terminalFamily | — | `theme.setFontFamily(role,value)` |
| `locale` | language | — | `locale.setLocale` |
| `model` | provider/model/reasoningEffort | — | 会话模型选择（与 `/model` 同一路径） |
| `permission` | preset | — | `/permission <preset>` 命令 |
| `sidebar` | collapsed | — | `layout.toggleSidebar`（宿主无可观测） |
| `rightbar` | expanded | — | `sidebarRight.toggleExpanded` |
| `main-panel` | panel | — | `layout.selectPanel` |
| `draft` | text | — | `inputActions.setDraft` |
| `session-title` | title | — | `remote.session.rename` |
| `agent-preset` | preset | — | `remote.agentPresets.select` |
| `turn` | running | `cancel` | `remote.session.cancel` |
| `prompt` | text/mode | `send` | `remote.session.prompt`（queue/steer） |
| `session-nav` | sessionId | `open` | `uiWorkspace.openSession` |
| `job` | jobId | `kill` | `remote.job.kill` |
| `workspace` | workspaceId | `new`/`fork`/`archive`/`pin`/`unpin` | `uiWorkspace.startSession/forkSession/archiveSession/pinSession/unpinSession` |

字段型控件靠 `spec` 收敛；动作型控件（`cancel`/`send`/`open`/`kill`）是**一次性请求**：参数取自该控件 `spec` 的对应字段，入队后由浏览器执行并回报结果，不改变 desired 状态。每个控件的 `describe.actions` 只列出自身声明的动作加通用 `refresh`；`status.actions` 是权威子集。`dryRun` 会返回 `prediction`（动作将要入队的副作用与风险），但不会真的入队。

写回通道是自有的 `POST /pm-rpc/<endpoint>` 前缀路由，挂在 DSH Web server 的鉴权路由（`auth: 'required'`）上：宿主路由先完成 Host/Origin 栅栏与签名的 HttpOnly 会话 cookie 校验，把 `owner` Peer 传给处理器；处理器优先使用传入的 Peer，仅在没有 Peer 的旧宿主上回退 `ctx.connection.admit(req)`（当前 DSH 的 `connection` 服务内部读取 `connection.authentication`，未注入该服务的插件直接调用 `admit` 会抛 `cannot get property "connection.authentication" without inject`，因此不能先调 `admit`）。未认证 401、非 owner 返回 `pm/forbidden`。请求再映射到同一套 `PmHub` 动词，因此风险矩阵、预算、互锁、审批全程在路径上。客户端用同源 `fetch('/pm-rpc/<endpoint>', {method:'POST', credentials:'same-origin'})`，`/pm/status` 与 `/pm/events` 仍只读脱敏。

### 客户端面板

`client.js` 以 DSH 的 `__ModuleLoader__` 懒工厂格式加载，在 `conversation.composer.dock` 槽位注册一行状态条：`ontos · N objects · N kinds · real`，当前会话有接管时追加 `· takeover: working 1/2`；5 秒轮询 `/pm/status` 与鉴权通道 `/pm-rpc/controls`，用 `EventSource('/pm/events')` 计数事件，展开后是 17 个控件的操作条。状态条还有「全局面板」与「管道」两个入口：全局面板默认打开**工作区任务板**（单行顶栏/可点击预算胶囊与抽屉/五条通高泳道/三段式紧凑卡（v3）/草稿编辑抽屉），点击已启动任务卡下钻到 **五阶段信息管道**（`ORCHESTRATE → EXECUTE → TOOLS → VALIDATE → HUMAN`，顶栏面包屑返回任务板）：管道头显示目标/预算/终止，管道条显示阶段间消息与未投递数，五列泳道显示各阶段会话/工具活动/人工待决与工件；执行记录 / 控制台 / 概览收进工具栏菜单的抽屉覆盖层。共享聊天 dock 仍是唯一输入形态，除消息/命令外还提供推进（`advance`）、提供信息（`pipe.send`）、移出阶段三件事。「管道配置」抽屉顶部为「当前生效配置摘要」与冻结徽章（未冻结/启动冻结/已锁定），`ORCHESTRATE/EXECUTE/VALIDATE` 三个阶段 Tab 合并原阶段胶囊与宽幅契约按钮，单面板编辑 input/output/readTools/writeTools/acceptance；模型策略表单显示当前编辑阶段、能力目录三列对齐、点选回填待保存与一键应用到全部阶段，目标为空或 model_id 缺失时禁用保存/应用全部；清除二次确认并可撤销；目标预设悬停/点选先出字段预览。面板只做读动作与显式动作，决定仍走 `dsh/approval`（详见 `docs/pipeline-lanes.md`）。**可选服务必须通过 `ctx.get(name)` 读取**：Cordis 的上下文代理对未在 `inject` 声明的服务属性读取会抛错，`ctx.locale` 这类裸读会让 `apply` 在第一行就失败（`pm.client.test.mjs` 的 K11b/K11c 用一个抛错代理守卫这条规则）。样式只用主题 token。

### Pack 注册表与签名

默认注册表文件在 `$DSH_HOME/ontos/registry.json`（Host 未导出 `DSH_HOME` 时回退 `~/.dsh`）；`registryFile: null` 表示仅内存。`@ontos/core/registry.js` 维护 `{version, updatedAt, packs[]}` 注册表：每条含 `manifestSha256`、可选 `publicKey` / `signature` / `algorithm:'ed25519'`。`verifyManifest` 返回 `OK`、`DIGEST_MISMATCH`、`SIGNATURE_INVALID`、`UNSIGNED`、`NO_KEY`；`refresh()` 把条目标记为 `verified` / `stale` / `missing`。provider `dsh/registry` 暴露 `verify` / `refresh` / `register`。

### 遥测

`@ontos/core/telemetry.js` 维护规范 §10.3 命名的指标（`pm_calls_total`、`pm_call_duration_ms`、`pm_events_total`、`pm_lease_active` 等），在 `ctx.get('otel')` 可用时导出 OTel record，否则退化为内存计数；`createEventBridge` 把 store 事件广播为 Cordis 事件 `ontos/event`。

### 执行记录（Execution Ledger）

`pm` 工具、鉴权 UI 通道、Console DSL、MCP **四类入口的每次调用**都落一条记录：跑了什么、打在哪个目标上、由谁执行、耗时多久、成没成。记录追加写入 `$DSH_HOME/ontos/executions.jsonl`（按 8 MB 轮转），同时保留在有界的内存环里供 Provider、面板与 `/pm/executions` 快速读。

- 对象面：`pm://dsh/execution/<id>`，动作 `summarize` / `clear`。
- 字段含 `traceId` / `requestId` / `callId` / `source`（`tool` `ui` `console` `mcp`）/ `verb` / `code` / 耗时。
- **不落原始提示词或脚本文本**：`detail` 可选且截断到 200 字符；经只读 HTTP 投影读取时再脱敏一层。
- 统计面：monitor 的 `metrics.executions` 给出 `count` / `seq` / `lastAt` / `bySource` / `byCode`；Console 的 `history` 命令可按 `source` / `verb` / `ok` 过滤。

### 可观测对象（Monitor）

`pm://dsh/monitor/self`（`reconcile: observe`，动作 `refresh`）把规范 §10.3 的可观测性收成一个对象：

| 字段 | 内容 |
|---|---|
| `status.health` | `live` / `ready` / `reasons[]` / `checkedAt`——`reasons` 非空即不就绪 |
| `status.metrics` | `telemetry`（逐动词 code 分布与耗时）、`prometheus[]`（文本指标行）、`objects`（按 kind / quality / lifecycle）、`executions`、`approvals`、`leases`、`revision`、`binding`、`providers` |
| `status.alerts[]` | 派生告警，含 `id` / `severity` / `code` / `message` / `at`（例如 `PM_EXECUTION_FAILED`） |
| `status.events[]` | 最近的事件（seq / type / uri / kind） |

同一份快照喂给四个只读端点：`/pm/healthz`（存活）、`/pm/readyz`（就绪 + reasons）、`/pm/metrics`（Prometheus 文本）、`/pm/monitor`（完整 JSON）。

就绪判定**忽略未激活的不健康对象**——只有已激活（`ready` / `busy`）的对象才计入 `reasons`，避免退休中的插件或停用中的会话把整条总线判死。

## 独立运行

不启动 DeepSeek Harness 时，在仓库根目录执行：

```bash
pnpm install
pnpm start
```

默认面板 `http://127.0.0.1:3091/`，Console `http://127.0.0.1:3092/pm-console`。同一进程提供面板、`/pm` 只读 HTTP/SSE、`/pm-rpc` 写通道和回环 Console。`--host` / `--port` / `--console-port` / `--workspace`（或 `ONTOS_HOST` / `ONTOS_PORT` / `ONTOS_CONSOLE_PORT` / `ONTOS_WORKSPACE`）可改监听地址和工作区。非回环绑定不会把浏览器当成 owner，面板写操作会得到 401。

独立应用仍走同一套 `createBus()`：YAML 从本包的 `yaml` 依赖解析。状态目录是 `$ONTOS_HOME`（默认 `~/.ontos`），不写进源码树。需要进程内 DSH 服务的 Provider 不会让进程崩溃：列表为空，动作返回 `NOT_SUPPORTED`。若 DSH CLI 和 headless 模型配置都可用，任务卡 `start` 与 Hub `schedule` 通过 headless 配置启动 DSH；结果出现在任务卡上，也可用 `collect` 收取。CLI 缺失时失败信息写明需要 `DSH_BIN` 或 PATH 上的 `dsh`；模型配置缺失时写明 `DSH model config is missing`。DSH 插件入口 `apply()` 仍把状态写在 `$DSH_HOME/ontos`。详见 [docs/dsh-schedule.md](../../docs/dsh-schedule.md)。

## 怎么用

- 发现：`pm(verb:"list")`；了解一类对象：`pm(verb:"describe", kind:"dsh/tool")`；了解一个对象：`pm(verb:"describe", uri:"pm://dsh/tool/bash")`。
- 调用工具：`pm(verb:"invoke", uri:"pm://dsh/tool/<name>", action:"invoke", args:{args:{...}})`。
- 危险操作：先 `dryRun:true` 看预测，再带 `approval` 重试。
- 编排：`pm(verb:"plan", text:"load skill ontos")` → 审阅 `maxRisk` → `pm(verb:"exec", planId:"pl-1")`。
- 技能：任务匹配 PM 化场景时 Agent 会自动加载 `ontos`，也可输入 `/ontos`。

## 阶段模型路由、能力等级与分项成本（Phase 1/2）

profile 级配置文件 `$DSH_HOME/ontos/model-routing.json`（示例见 `examples/model-routing.json`）：
`models` 声明每个路由的能力与每 1M token 的 `input/output/cacheRead/cacheWrite`
价格（`null` 或省略 = 未定价，账本会标 `costIncomplete`；仓库示例中的数字是**占位估算值**，
只用于把 `maxCost` 闸门跑真，上线前必须换成实际账单单价），`roles` 声明阶段/角色默认模型。
能力字段：`multimodal`（通用多模态）、`modalities{image,voice,audio,video}` 细分模态、0–5 等级
`grades{coding,reasoning,aesthetic,writing,planning,toolUse}`；旧 `supportsVision:true` 兼容为
`image` + 多模态，任一细化模态为 true 也自动视为多模态；等级省略即未分级，被要求等级时按不满足处理。
维度含义：`coding` 代码实现/调试，`reasoning` 分析推理，`aesthetic` 视觉/界面/文案审美，`writing` 文档与表达，
`planning` 任务分解/编排，`toolUse` 工具调用/执行。这些能力与等级都是运营方声明的最低门槛（不是供应商认证基准）；
`pricingDisclaimer`/`capabilityDisclaimer` 只是说明字段，不参与解析。文件缺失或损坏时 recruit 继续继承父 Agent 模型，不阻塞插件激活。

```json
{
  "currency": "USD",
  "models": {
    "opencode-go::qwen3.8-max": {
      "multimodal": true,
      "modalities": { "image": true, "voice": false },
      "grades": { "coding": 4, "reasoning": 4, "aesthetic": 5, "writing": 4, "planning": 4, "toolUse": 4 },
      "pricing": { "input": 1, "output": 4, "cacheRead": 0.2, "cacheWrite": 1 }
    }
  },
  "roles": { "EXECUTE:frontend": [{ "provider": "opencode-go", "model": "qwen3.8-max" }] }
}
```

- 启动期冻结：`launch {goal, mode?, template?, role?, requires?, requirements?{multimodal, modalities, grades}}`
  在 preflight 计算并冻结 EXECUTE/VALIDATE 各角色最低要求与候选路由到 `state.modelRequirements`
  （基础要求 ∪ 模板默认（profile 声明了等级，或显式携带 `requirements` 时；面板总是携带）∪ 角色默认；`requires:['vision']` 等价 image）。
  失败在写入 goal/契约/策略之前返回；成功响应带 `modelRequirements`，启动提示与成员 `modelAssignment` 映射同一份计划。
  策略已有候选但无人达标时硬失败，不回落 profile；仅要求为空才允许继承。
- 单管道覆写：`invoke pm://dsh/pipeline/<root> set_model_policy {stage, role?, provider, model, reasoningEffort?, fallback?}`；
  主候选必须满足该阶段冻结要求 + 角色默认，`fallback` 只保存、解析时按能力过滤；
  优先级 `recruit 显式 > 管道策略 > profile 矩阵 > 父模型`（要求是叠加的过滤条件，不改变层级）。
- 招募：`recruit {stage, role?, requires?, agentOptions?, requirements?}`；自动并入冻结计划中该阶段要求、
  角色默认（vision 角色要求 image）与显式要求；`agentOptions` 只透传 `provider/model/reasoningEffort`
  （`maxTokens` 是单次补全上限，不是管道预算）。显式/策略候选不达标返回 `PRECONDITION_FAILED` 并给出 missing 原因，
  绝不静默降级；`send_back`、自动 VALIDATE 等续派无需重复传参也受冻结要求约束。
- 手动切换：已有会话用 `select_stage_model` 切模型，切换前按目标会话/角色要求校验，不达标不改变任何会话；
  仅 idle（RUN 返回 CONFLICT），成功后记录 `source:'manual'` 的会议要求映射。
- 计量：input 为未缓存输入，cacheRead/cacheWrite 独立，reasoning 是 output 子集故不重复计价；
  `fresh = input + cacheWrite + output`，预算 `maxTokens` 用 fresh，缓存读单独展示。
- 面板：成员卡模型 chip/分项金额/要求→来源行，预算行 fresh/缓存读/金额与可展开的分阶段、分模型明细；
  启动条要求面板（通用多模态 + 细分模态 + 六等级下限）与模板默认提示；`data-pm-model-policy` 打开策略编辑器，
  展示冻结要求、能力目录与逐模型资格（✓/Missing），启动条提交始终携带 `requirements`；`data-pm-model-policy-editing` 显示当前编辑阶段，`data-pm-model-policy-apply-all` 一次写入全部阶段，`data-pm-model-policy-clear-confirm` 二次确认，`data-pm-undo-strip` 恢复被清除的契约/预设/策略。
- 契约工具权限：`set_contract`/`stage.set_contract` 新增 `readTools`/`writeTools`（去重工具名数组或逗号字符串，≤24 个、单项 ≤64 字符），随 `[stage contract]` 注入 `advance`/`recruit`/`launch` prompt 并持久化；`pipelineStatus.freeze{state,at,lockedAt}` 返回 `unfrozen|launch-frozen|locked` 供面板徽章使用。

## 一致性测试

全部离线套件都跑在模拟 Cordis 上下文上，共 **24 套、1634 项检查**。一键运行：

```bash
node scripts/run-tests.mjs            # 24 套全跑，逐套打印一行摘要
node tests/pm.conformance.mjs         # 单套
```

| 套件 | 检查数 | 覆盖 |
|---|---|---|
| `pm.conformance.mjs` | 79/79 | Core（C01–C11）、Intent（I01–I03）、Safety（S01/S02/S04/S06/S07/S09）、事件流、批处理与 saga、删除、视图、Hub 状态、指标，以及 Pack（P01–P03）、接管（T01–T03）、绑定（G01–G04）、MCP（X01–X02）、遥测（N01）、kind 一致性（K01–K02）、UI 控制面（U01–U17）、Web 服务晚挂载（U06b） |
| `pm.client.test.mjs` | 591/591 | loader 格式、包清单、slot 注册、主题 token、退化、Cordis 代理守卫、五阶段管道主界面与动作、共享聊天 dock、mention、时间轴、locale、抽屉、检视抽屉、剧本菜单、一键送去验证、成员卡末轮摘要、有界巡航开关、急停、分级提醒、任务状态条、泳道等宽切换、契约编辑入抽屉、配置弹窗摘要/冻结徽章/阶段 Tab/工具权限/清除确认与撤销/模板预览、模型策略编辑徽章与目录对齐/一键填入/应用到全部、dock 转入泳道、视觉材质/会话色标/两行泳道头/动效开关/窄屏滚动、神经连线层/快照差分/Hover X-Ray/管道立交桥/微动效/预算插值/迷你雷达条、端口化锚点与总线路由/只画运行中活线/TOOLS 生命周期与健康度阈值对齐/管道未投递置顶/卡片单口径/门禁去重/短 ID、28px 走廊几何/相邻列缝 S 线/端口朝向/管道消息走廊光束/空闲双门控/统计时间独立槽/无上限文案/shell UUID 截断、交互体验（偏好持久化与损坏回退/重挂恢复、任务搜索与无匹配/键盘快捷、两段删除、Quick jump palette 分组/过滤/键盘/下钻/工作区跳转/失败态；2026-12 任务板精修：单行顶栏/可点击预算胶囊与预算抽屉、五条通高泳道+归档折叠、四层紧凑卡/清洗标题/去前缀短 ID/存量弱标签/分支成员消耗依赖行、DAG 端口 X-Ray、`···` 两段确认、草稿编辑抽屉、验收与冲突分支、面包屑返回，K321–K328；2026-12 卡片视觉精修 v3：三段式自适应卡片/按需动作栏/统一 20px 徽标与四段进度/SVG 三点菜单/圆形四态端口与 X-Ray/账本省略“新增”/Gantt 行 Token 复用与 46px 行高，K329–K331c） |
| `pm.controls.test.mjs` | 75/75 | 注册表、desired/observed、动作队列、通道 401/403/owner、路由级鉴权（无 Peer 401、owner 200、非 owner 403、写动作未触达 Hub）、17 控件 apply/action |
| `pm.registry.test.mjs` | 69/69 | 摘要、Ed25519 签名/篡改、refresh、Provider 动作 |
| `pm.pack.test.mjs` | 65/65 | YAML/JSON 解析、V1–V8 正反例 |
| `pm.console.test.mjs` | 57/57 | DSL 分词/解析（含引号参数与 `k:=<urlencoded-json>` 结构化 payload）、块命令、计划预检、回环端点与令牌鉴权 |
| `pm.lanes.test.mjs` | 50/50 | 泳道派生、决定追踪器（含 prepend 回归）、humanOnly 策略、provider 生命周期 |
| `pm.journey.test.mjs` | 10/10 | 端到端（纯 PM verbs）：目标/契约、stage 分配/推进/提供信息、send_back nudge、工件 draft/write/commit(humanVerified)、pass、terminate 与只读归档 |
| `pm.pipeline.test.mjs` | 292/292 | 五阶段派生、assign/release/advance（含 turn budget 闸门/onExceeded 策略与阶段契约注入）、只读归档、pause/resume、set_contract、verdict 验证门、活动时钟、pipe send/deliver（含 seq 单条投递、HUMAN 终端即投递）、MCP server probe/restart（UI）、健康判定、dsh/stage 对象（provide/verdict）、artifact write/commit/discard、状态持久化与恢复、token+tool-call 计量（usage/tool.cal 拉取 + 三档预算闸门 + 持久化）、VALIDATE 自审拦截与 set_policy 只读 preset 招募、管道环未投递保护与 overflow 审计、高价值动作立即落盘、推进拒绝有界重试、knownSessions 上限 500 的 FIFO 淘汰、`meters` 增量水位线持久化、pipeline/stage 的 workspace 归属（session workspaceId + workspace 行 sessionIds 回退）、stage 成员的 per-session tokens/toolCalls 计量与末轮 lastRun 摘要（含持久化恢复）、契约工具权限（P164–P165 的 `readTools`/`writeTools` 规范化/prompt/持久化/越界拒绝与 `freeze` 三态）、pipeline 只为顶层会话派生、TOOLS start/end 配对与 agent-lane 运行判定（active/recent 分离，P136）、健康度与预算同阈值（P137）、有界巡航（set_cruise/runCruise 自动接力与自动打回，P133–P134b）、急停 interrupt 经 controller.cancel（P135–P135b）、降级与 dispose |
| `pm.executions.test.mjs` | 37/37 | 执行记录写入/查询/轮转、四类入口埋点 |
| `pm.mcp.test.mjs` | 27/27 | 12 工具映射、参数与信封、stdio 服务器 |
| `pm.monitor.test.mjs` | 29/29 | monitor 快照、alerts、探针/指标端点、approvals 指标 |
| `pm.takeover.test.mjs` | 26/26 | 状态机、非法迁移、TTL 结算、Provider 精确同步 |
| `pm.http.test.mjs` | 20/20 | 状态/对象/SSE、方法限制、脱敏、dispose、无 webServer 退化 |
| `pm.binding.test.mjs` | 18/18 | replay/shadow/real 门与影子写入 |
| `pm.telemetry.test.mjs` | 8/8 | 指标与事件桥 |
| `pm.workspace-board.test.mjs` | 60/60 | 任务板/任务卡/依赖边对象与动作、DAG 依赖与环拒绝、交付契约同步/锁定、Git 工作树隔离与合并冲突 abort、shared_fallback、WIP 排队与自动续派、工作区预算耗尽与基线重置、暂停/恢复/急停、legacy 只读卡与元编排历史会话排除（B59 长 prompt 清洗标题/存量、activeMemberCount）、持久化，以及 Phase 2 元编排计划/模型覆盖/预算/事件回流、Gantt 指标与契约同步、Phase 2.1 时间约束（timePolicy 继承/校验、EDF、截止闸门、看门狗超时暂停与事件去重、resume_all 拒绝/恢复、时间风险） |
| `pm.site.test.mjs` | 30/30 | S03 落地页（`site/`）：token 契约与对比度、Hero/容器/区段节奏、单一 CTA、圆角/成立材质、动效、焦点环、禁用装饰、语义与锚点、5 泳道与代码 Tab、风险矩阵、证据数字、DESIGN.md 一致性 |
| `pm.standalone.test.mjs` | 15/15 | 独立进程：面板页、React 静态资源、`/pm` 与 `/pm-rpc`、Pack YAML 校验、打包技能、DSH 工具面降级、Console 回环；无 DSH CLI 时任务 start 明确失败 |
| `pm.bundle.test.mjs` | 6/6 | 自带 DSH：缺失时安装、已安装则跳过、独立 profile 装入 `@local/ontos`、复制模型名与凭据名、不改用户 Web profile |
| `pm.schedule.test.mjs` | 12/12 | Hub `schedule`/`collect`、任务卡 CLI start、缺二进制失败、插件 session controller 路径、完成后仍可 get 会话 |
| `pm.smoke.mjs` / `ontos-pack.smoke.mjs` | 冒烟 | 端到端调用、文件清单与 Markdown 链接 |

## 限制

- 这是 DSH 自身的投影，不是完整通用 Hub。`dsh/tool` 的执行委托给 DSH 工具管线（PM 层不重复审批）；`dsh/fs` 的写入走 `write` / `edit` 工具，沙箱与审批仍由 DSH 决定。
- 剩余未实现：真正的 WebSocket 双向通道（当前事件推送是只读 SSE，`subscribe` 仍是游标 + 长轮询）、Pack 的远程下载与公钥信任根（本地注册表、摘要与 Ed25519 签名校验已实现）、客户端面板的可视化回归（无浏览器控制，只能做模块级测试）。
- 工具的风险等级是按名称启发式推断的（`describe` 中标 `riskSource:"heuristic"`），不是 DSH 官方标注。
- `plan` 只覆盖 provider 声明的 intents；没有匹配时返回 `NOT_SUPPORTED` 与候选列表。
- 修改插件 JS 后，若进程未启用源码模块热重载，需要一次 profile 重组合或重启才能加载新代码。
- 关闭插件后，`ontos` 技能和 `pm` 工具都会从目录中移除。

---

## English

This plugin packages the ontos v2.0 specification as the `ontos` skill and projects an ontos Hub onto DeepSeek Harness's own controllable objects through one fixed tool, `pm`.

`pm` exposes all constant verbs (`list/get/describe/relations/query/create/update/delete/invoke/watch/subscribe/batch/lease`) plus an intent layer (`plan`/`exec`) over **25 Matter kinds** — hub, tool, skill, job, session, agent, approval, fs, plugin, schedule, goal, workspace, permission, web, subagent, setting, command, mcp, team, pack, takeover, registry, execution, monitor and ui — covering tools, skills, jobs, sessions, agents, approvals, files, plugins, schedules, goals, workspaces, permissions, web access, subagents, settings, slash commands, MCP servers, agent-team tasks, Pack manifests, the local Pack registry, the execution ledger, observability and the host's own UI controls.

Writes pass a role × risk policy: AI may perform R0–R1 directly, must `dryRun` then supply `approval` for R2+, and is denied R4. Sessions carry `budget:{maxOps,maxRisk}`; providers may declare interlocks; leases are TTL-bounded and non-preemptable by AI against a human holder; every write is idempotency-keyed and audited through `action_started`/`action_finished` events. The store owns version/generation arithmetic and emits a cursor-based event stream.

**Projections.** One fixed `pm` tool for agents; the 12 constant MCP tools plus a minimal JSON-RPC stdio server; a Console DSL shared by the `pmctl` CLI and the in-browser console; a read-only same-origin HTTP/SSE surface (`/pm/status`, `/pm/objects`, `/pm/events`, `/pm/healthz`, `/pm/readyz`, `/pm/metrics`, `/pm/monitor`); an authenticated owner-only write channel (`POST /pm-rpc/*`, mounted on the DSH Web server's auth-required route and admitted with the owner Peer); and a bearer-token loopback console endpoint on `127.0.0.1` (kept separate for `pmctl` and local-operator tokens, with its discovery route on the DSH Web server).

**Also implemented.** Saga compensation with reverse-order rollback, shadow/replay bindings, UI takeover feedback, a runtime Pack registry with V1–V8 manifest validation and sha256/Ed25519 verification, an execution ledger covering all four entry points, and OTel metric export (degrading to in-memory counters when no OTel service is present). Tool risk levels remain heuristic and labelled as such.

The repository is a monorepo: the host-independent runtime kernel `@ontos/core` (Store / Hub / Policy / Lease / Intent / Binding / Control) lives in the sibling repository [`hb-time/ontos-core`](https://github.com/hb-time/ontos-core), linked as a workspace dependency; `packages/host` is the installable DSH plugin, and `packages/console` is the `pmctl` CLI. See `ARCHITECTURE.md` for the layering, the security model and the known limitations.
