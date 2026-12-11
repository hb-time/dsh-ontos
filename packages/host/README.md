# ProgramMatter 插件（知识 + DSH 对象总线）

这个插件做两件事：

1. **知识**：把《ProgramMatter 工程级设计规范与落地向导（v2.0）》打包成 DSH 技能 `programmatter`，Agent 在需要 PM 化某个系统时按需加载完整规范。
2. **运行时**：把 ProgramMatter Hub 投影到 DeepSeek Harness 自身的可操控对象上，暴露一个固定工具 `pm`，用恒定动词与策略层统一发现、描述和操作这些对象。

## 运行时能力

### 对象种类

| URI | 说明 | 可写 |
|---|---|---|
| `pm://dsh/hub/self` | Hub：kind 清单、统计、租约、同步错误 | — |
| `pm://dsh/tool/<name>` | Agent 工具；`invoke` 走 DSH 工具策略管线 | 间接 |
| `pm://dsh/skill/<name>` | 技能；`load` 读取正文 | — |
| `pm://dsh/job/<id>` | 后台任务；`output` / `kill` | 控制 |
| `pm://dsh/session/<id>` | 会话；`tail` 读取有界事件切片 | — |
| `pm://dsh/agent/<id>` | Agent；`inject`（不唤醒）/ `cancel`；`status.lane` = `IDLE`/`RUN`/`APPROVE`，带标题、模型、队列与待决决定 | 是 |
| `pm://dsh/approval/<id>` | 待决的人机决定（工具审批或 `ask_user_question`）；`approve` / `reject` / `answer` 仅人类可调用 | 是（仅人类） |
| `pm://dsh/fs/<path>` | 工作区文件；`read` / `write` / `edit`（后两者走 write/edit 工具） | 是 |
| `pm://dsh/plugin/<name>` | 插件 bundle；`set_enabled`（走 plugin_manager 工具，审批生效） | 是 |
| `pm://dsh/schedule/<id>` | 计划任务；`run` / `pause` / `resume` / `delete`，支持 create | 是 |
| `pm://dsh/goal/<session>` | 会话目标；`pause` / `resume` / `complete` / `block` | 是 |
| `pm://dsh/workspace/<session>` | 工作目录；`set` | 是 |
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

共 21 类。`/pm/status` 的 `client` 字段会报告客户端面板是否已被 Host 组装进浏览器图（`composed`、`rev`、实际服务 URL），可用于确认 UI 已接线。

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

`mcp-tools.json` 与 `pm/mcp.js` 提供规范 §8.1.1 的 12 个固定 MCP 工具（`matter_list/get/describe/relations/crud/batch/watch/monitor/lease` + `console_plan/exec` + `session_control`），可映射到 hub 动词；`serveMcpStdio` 实现最小 JSON-RPC 2.0 stdio 服务器（initialize / tools/list / tools/call / ping）。

### UI 接管状态机

`pm://dsh/takeover/<session>` 实现规范 §8.4.2 的状态机（takeover → working ⇄ awaiting → celebrate → standby / interrupted），带 TTL 自动结束与非法迁移拒绝，并通过 `programmatter/takeover` 事件对外广播。

`begin` 必须带 `scope`（非空，建议收窄到 `pm://dsh/ui/` 这类前缀，过宽会被宿主自动审查拒绝）与 `ttl`（如 `"5m"`）；`progress` 带 `step`/`of`/`message`，`end` 带 `summary`。接管对象只在活跃期可解析，`end` 后 `list kind:"dsh/takeover"` 应为空——这是终态，不是丢失。

### HTTP / SSE 端点

Web profile 下在**同源**注册三个只读路由（无 webServer 时自动跳过）：

| 路由 | 内容 |
|---|---|
| `GET /pm/status` | 修订号、绑定模式、对象/事件计数、kind 列表、租约、进行中的接管、遥测摘要（`Cache-Control: no-store`） |
| `GET /pm/objects?kind=&trait=&view=&limit=` | 有界对象列表（limit 上限 500） |
| `GET /pm/events` | Server-Sent Events 事件流（心跳 15 s，最多 32 个客户端，GET/HEAD，其余方法 405） |

负载是只读的，而且**经过脱敏**：这些路由不经过 GUI 的登录校验，因此只暴露聚合字段——接管只给 `phase/step/of`（不含会话 id 与自由文本），租约只给 `id/expiresAt`（不含持有者）。响应带 `x-pm-access: read-only-unauthenticated-redacted`。写操作仍然只能通过 `pm` 工具走策略层，浏览器页面无法直接改写总线。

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

写回通道是自有的 `POST /pm-rpc/<endpoint>` 前缀路由：处理器先调用 `ctx.connection.admit(req)`，由 DSH 完成 Host/Origin 栅栏与签名的 HttpOnly 会话 cookie 校验，未通过直接 401/403；通过后拿到 `owner` Peer，非 owner 返回 `pm/forbidden`。请求再映射到同一套 `PmHub` 动词，因此风险矩阵、预算、互锁、审批全程在路径上。客户端用同源 `fetch('/pm-rpc/<endpoint>', {method:'POST', credentials:'same-origin'})`，`/pm/status` 与 `/pm/events` 仍只读脱敏。

### 客户端面板

`client.js` 以 DSH 的 `__ModuleLoader__` 懒工厂格式加载，在 `conversation.composer.dock` 槽位注册一行状态条：`PM · N objects · N kinds · real`，当前会话有接管时追加 `· takeover: working 1/2`；5 秒轮询 `/pm/status` 与鉴权通道 `/pm-rpc/controls`，用 `EventSource('/pm/events')` 计数事件，展开后是 17 个控件的操作条。状态条还有「全局面板」与「泳道」两个入口：前者在 `main` slot 打开四 Tab 仪表盘（概览 / 工具 / 执行记录 / 控制台），后者直接切到工具 Tab——三条泳道 `IDLE / RUN / APPROVE`，卡片上可发消息、转向、取消，并对待决决定直接批准/拒绝/回答（详见 `docs/multi-agent-lanes.md`）。**可选服务必须通过 `ctx.get(name)` 读取**：Cordis 的上下文代理对未在 `inject` 声明的服务属性读取会抛错，`ctx.locale` 这类裸读会让 `apply` 在第一行就失败（`pm.client.test.mjs` 的 K11b/K11c 用一个抛错代理守卫这条规则）。样式只用主题 token。

### Pack 注册表与签名

默认注册表文件在 `$DSH_HOME/programmatter/registry.json`（Host 未导出 `DSH_HOME` 时回退 `~/.dsh`）；`registryFile: null` 表示仅内存。`pm/registry.js` 维护 `{version, updatedAt, packs[]}` 注册表：每条含 `manifestSha256`、可选 `publicKey` / `signature` / `algorithm:'ed25519'`。`verifyManifest` 返回 `OK`、`DIGEST_MISMATCH`、`SIGNATURE_INVALID`、`UNSIGNED`、`NO_KEY`；`refresh()` 把条目标记为 `verified` / `stale` / `missing`。provider `dsh/registry` 暴露 `verify` / `refresh` / `register`。

### 遥测

`pm/telemetry.js` 维护规范 §10.3 命名的指标（`pm_calls_total`、`pm_call_duration_ms`、`pm_events_total`、`pm_lease_active` 等），在 `ctx.get('otel')` 可用时导出 OTel record，否则退化为内存计数；`createEventBridge` 把 store 事件广播为 Cordis 事件 `programmatter/event`。

## 怎么用

- 发现：`pm(verb:"list")`；了解一类对象：`pm(verb:"describe", kind:"dsh/tool")`；了解一个对象：`pm(verb:"describe", uri:"pm://dsh/tool/bash")`。
- 调用工具：`pm(verb:"invoke", uri:"pm://dsh/tool/<name>", action:"invoke", args:{args:{...}})`。
- 危险操作：先 `dryRun:true` 看预测，再带 `approval` 重试。
- 编排：`pm(verb:"plan", text:"load skill programmatter")` → 审阅 `maxRisk` → `pm(verb:"exec", planId:"pl-1")`。
- 技能：任务匹配 PM 化场景时 Agent 会自动加载 `programmatter`，也可输入 `/programmatter`。

## 一致性测试

`/opt/dsh/Basic/pm.conformance.mjs` 在模拟 Cordis 上下文上跑 76 项检查：Core（C01–C11）、Intent（I01–I03）、Safety（S01/S02/S04/S06/S07/S09）、事件流、批处理与 saga、删除、视图、Hub 状态、指标，以及 Pack（P01–P03）、接管（T01–T03）、绑定（G01–G04）、MCP（X01–X02）、遥测（N01）、kind 一致性（K01–K02）、UI 控制面（U01–U16）。

另有九套子系统测试：`pm.pack.test.mjs`（65 项）、`pm.mcp.test.mjs`（27 项）、`pm.binding.test.mjs`（18 项）、`pm.telemetry.test.mjs`（8 项）、`pm.takeover.test.mjs`（26 项）、`pm.registry.test.mjs`（69 项）、`pm.http.test.mjs`（20 项）、`pm.controls.test.mjs`（64 项）、`pm.client.test.mjs`（17 项）。运行：

```bash
"$DSH_NODE_EXECUTABLE" /opt/dsh/Basic/pm.conformance.mjs
```

## 限制

- 这是 DSH 自身的投影，不是完整通用 Hub。`dsh/tool` 的执行委托给 DSH 工具管线（PM 层不重复审批）；`dsh/fs` 的写入走 `write` / `edit` 工具，沙箱与审批仍由 DSH 决定。
- 剩余未实现：真正的 WebSocket 双向通道（当前事件推送是只读 SSE，`subscribe` 仍是游标 + 长轮询）、Pack 的远程下载与公钥信任根（本地注册表、摘要与 Ed25519 签名校验已实现）、客户端面板的可视化回归（无浏览器控制，只能做模块级测试）。
- 工具的风险等级是按名称启发式推断的（`describe` 中标 `riskSource:"heuristic"`），不是 DSH 官方标注。
- `plan` 只覆盖 provider 声明的 intents；没有匹配时返回 `NOT_SUPPORTED` 与候选列表。
- 修改插件 JS 后，若进程未启用源码模块热重载，需要一次 profile 重组合或重启才能加载新代码。
- 关闭插件后，`programmatter` 技能和 `pm` 工具都会从目录中移除。

---

## English

This plugin packages the ProgramMatter v2.0 specification as the `programmatter` skill and projects a ProgramMatter Hub onto DeepSeek Harness's own controllable objects through one fixed tool, `pm`.

`pm` exposes all constant verbs (`list/get/describe/relations/query/create/update/delete/invoke/watch/subscribe/batch/lease`) plus an intent layer (`plan`/`exec`) over 14 Matter kinds covering tools, skills, jobs, sessions, agents, files, plugins, schedules, goals, workspaces, permissions, web, subagents, and the hub itself.

Writes pass a role × risk policy: AI may perform R0–R1 directly, must `dryRun` then supply `approval` for R2+, and is denied R4. Sessions carry `budget:{maxOps,maxRisk}`; providers may declare interlocks; leases are TTL-bounded and non-preemptable by AI against a human holder; every write is idempotency-keyed and audited through `action_started`/`action_finished` events. The store owns version/generation arithmetic and emits a cursor-based event stream.

Not implemented: saga compensation, push subscriptions, shadow/replay bindings, UI takeover feedback, a runtime pack registry with V1–V8 validation, and OTel metrics. Tool risk levels are heuristic and labelled as such.
