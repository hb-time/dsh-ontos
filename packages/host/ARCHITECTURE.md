# Ontos 架构（当前实现 · monorepo）

> 仓库结构：运行时内核 `@ontos/core` 已抽离到同级目录 `/opt/dsh/Basic/ontos-core` 并以 workspace link 引入；本仓库保留 `packages/host`（可安装的 DSH 插件包）、`packages/console`、`tests/`（离线套件）、`scripts/`。下文中的路径均相对本仓库根。

> 本文描述 `ontos-pack` 这个 DSH 插件在**当前**代码上的真实结构，不是规范愿景。规范原文在 `packages/host/skills/ontos/`，运行时行为以本文与代码为准。
>
> 版本：package.json 0.2.0 · 35 个对象种类 · 17 个 UI 控件 · 13 个恒定动词 · 21 个离线测试套件。

---

## 0. 仓库布局（monorepo）

```
ontos/
├─ package.json              # 工作区根（private，workspaces: packages/*）
├─ pnpm-workspace.yaml
├─ .gitignore
├─ packages/
│  ├─ core/                  # 已抽离：@ontos/core 在 /opt/dsh/Basic/ontos-core（同级独立仓库）
│  │                         #   通过 workspace link 引入，不再位于 packages/ 下
│  ├─ host/                  # @local/ontos：可安装的 DSH 插件包
│     ├─ index.js            # Cordis 入口（apply/createBus）
│     ├─ client.js           # Web 客户端模块（状态条 + 17 控件 + 五阶段管道/工作区任务板全局面板 + 共享聊天 dock + 次级抽屉 + 控制台 + 后台调和循环）
│     ├─ src/{channel,http,takeover,tool,invoke,console,approvals,pack-yaml,events}.js
│     ├─ src/providers/pipeline.js  # dsh/pipeline | dsh/pipe | dsh/artifact | dsh/stage（五阶段信息管道）+ 管道控制面
│     ├─ src/providers/board.js     # dsh/workspace_board | dsh/task_card | dsh/task_edge（工作区并行任务板）
│     ├─ src/providers/*.js  # 其余 28 个对象种类的 Provider
│     ├─ skills/ontos/   # 规范知识包（SKILL.md + 13 章 + schemas/examples）
│     ├─ locale/  mcp-tools.json  icon.svg  cordis.patch.yml
│     └─ ARCHITECTURE.md / README.md
├─ tests/                    # 21 个离线套件（1598 项检查，含 pm.pipeline.test.mjs 292 项、pm.workspace-board.test.mjs 60 项、pm.journey.test.mjs 端到端 10 项）
├─ packages/console/         # @local/pm-console：pmctl（Console DSL CLI）
└─ scripts/run-tests.mjs     # 一键跑全部套件
```

| 包 | 名称 | 依赖 | 说明 |
|---|---|---|---|
| `/opt/dsh/Basic/ontos-core` | `@ontos/core` | 无（纯 JS） | 独立仓库目录，可单独复用于非 DSH 宿主：Store/Hub/Policy/Lease/Intent/Binding/Control |
| `packages/host` | `@local/ontos` | `@ontos/core`（link） | 真正被 DSH 安装的包：声明 `dsh.bundle` 与 `dsh.client`，运行时把 Provider 挂到 core 的 Hub 上 |

安装方式不变：把 `packages/host` 链接进 profile（`link:@local/ontos`），Loader 解析 `@local/ontos` → `packages/host`，包内 `node_modules/@ontos/core` 指向同级 `ontos-core`。

---

## 1. 定位：一个插件，两种身份

这个包同时是两件东西：

| 身份 | 载体 | 作用 |
|---|---|---|
| **知识包（Skill）** | `packages/host/skills/ontos/SKILL.md` + 13 章 + schemas/types/examples/templates | 让 AI 学会 Ontos 规范：对象模型、动词、Pack、策略、投影、成熟度 |
| **运行时（Matter Bus）** | `packages/host/index.js` + `packages/{core,host}/src/` + `packages/host/client.js` | 把 DSH 自身的可操控对象投影成 Matter，用恒定动词开放给 AI、人与自动化 |

两者共用同一个 `apply(ctx)`：先建总线，再注册 skill 与 `pm` 工具。

---

## 2. 目录与职责

### 2.1 入口与清单

| 文件 | 行数 | 职责 |
|---|---|---|
| `packages/host/index.js` | 431 | Cordis 入口：`apply()`、`createBus()`、`defaultControls()`、注册顺序与拆解 |
| `packages/host/client.js` | ~3700 | 浏览器端模块：状态条 + 17 控件 + **五阶段管道唯一全局面板**（编排/执行/工具/验证/人工；次级界面为工具栏抽屉）+ 共享聊天浮层（dock，Focus 卡片驱动，含推进/提供信息/移出阶段动作）+ mention/命令合成（无构建步骤，手写 `__ModuleLoader__` 工厂） |
| package.json | — | `dsh.bundle`（Host patch）、`dsh.client`（Web 平台、immediately、inject conversation） |
| cordis.patch.yml | — | 把本包作为一行插入 profile 的 Loader |
| locale/{en,zh}.json | — | 插件详情页文案（≤500 字符） |
| mcp-tools.json | — | 12 个 MCP 工具声明（规范 §8.1.5 固定集合） |
| icon.svg | — | 插件图标 |
| `README.md` / `ARCHITECTURE.md` | — | 使用说明 / 本文 |

### 2.2 运行时核心

拆成两个包：**`ontos-core/src/`** 是与宿主无关的内核，**`packages/host/src/`** 是 DSH 投影层。

`/opt/dsh/Basic/ontos-core/src/`（@ontos/core）

| 模块 | 行数 | 职责 |
|---|---|---|
| `core.js` | 184 | 结果封装 `ok/fail`、`RESULT_CODES`、`hlc` 时钟、URI 解析/构造、`meta`、`brief`、`projectView`、`stripUndefined` |
| `store.js` | 241 | Matter 快照存储：version/generation/observedGeneration、字段 diff、事件日志（seq）、watch、freshness、`eventsSince` |
| `runtime.js` | 818 | `PmHub`：13 个动词 + sync/query/relations/lease/batch saga、幂等缓存、binding 门、租约门、`status()` |
| `policy.js` | 250 | actor×risk 矩阵、预算、互锁、审批桥、dryRun 短路、R4 拒绝 |
| `lease.js` | 137 | TTL 租约、优先级抢占、持有者标识（`actor:session`） |
| `intent.js` | 349 | `plan`/`exec`/`verify`、`$param` 插值、步骤编排 |
| `binding.js` | 318 | `real`/`replay`/`shadow` 三种绑定模式与写入门 |
| `control.js` | 293 | 控制注册表：desired `spec`、`revision`、浏览器回报 `appliedRevision`、一次性动作队列 |

内核还承载不依赖宿主的协议与观测层（`/opt/dsh/Basic/ontos-core/src/`）：

| 模块 | 职责 |
|---|---|
| `pack.js` | `pm.pack.yaml` 解析（YAML→JSON 回退）+ V1–V8 校验器；Parser 由宿主注入（零依赖） |
| `registry.js` | Pack 注册表：sha256 摘要 + Ed25519 签名/校验 + refresh 状态 |
| `executions.js` | 执行记录：JSONL 追加 + 内存环（1000 条 / 8MB 轮转）、查询/统计/清理 |
| `monitor.js` | 可观测快照：health（readiness + reasons）、metrics、派生 alerts、最近事件 |
| `mcp.js` | MCP 投影：12 工具映射到动词 + 最小 stdio JSON-RPC 服务器 |
| `telemetry.js` | §10.3 指标（calls/duration/events/lease）、OTel 可选导出、宿主事件桥数据面 |
| `console.js` | Console DSL（§8.2）：分词、解析、plan/exec、结果渲染与帮助（传输面由宿主实现） |
| `providers/{pack,registry,executions,monitor,ui}.js` | 这些 Provider 只读写内核状态，与宿主无关，随内核发布 |

`packages/host/src/`（@local/ontos）

| 模块 | 行数 | 职责 |
|---|---|---|
| `tool.js` | 289 | 唯一 `pm` 工具定义：参数校验、乐观锁、指标记录、错误映射 |
| `invoke.js` | 83 | 通过 DSH 工具服务转发调用（Provider 复用内置工具） |
| `takeover.js` | 761 | UI 接管状态机（begin/progress/awaiting/celebrate/end/interrupt）+ TTL 自动结束 |
| `channel.js` | 371 | 鉴权写回通道 `POST /pm-rpc/<endpoint>`：DSH 路由传入 owner Peer（旧宿主无 Peer 时回退 `connection.admit`）→ 策略路径 |
| `http.js` | 344 | 只读投影：`/pm/status`、`/pm/objects`、`/pm/events`(SSE)，字段脱敏；探针快照来自 `@ontos/core/monitor.js` |
| `console.js` | 864 | Console 传输面：回环 HTTP 端点（bearer token）+ Web 发现路由；DSL 引擎在 `@ontos/core/console.js` |
> 以下模块在该插件的 DSH 层保留；通用部分已迁入 `@ontos/core`：`telemetry.js`、`mcp.js`、`pack.js`、`registry.js`、`executions.js`、`monitor.js` 以及 Provider `pack/registry/executions/monitor/ui`。Host 的 `pack-yaml.js` 只负责把 Harness 安装里的 `yaml` 解析器锚点交给内核。

| `approvals.js` | ~300 | 待决决定追踪器：以 **`prepend`** 透传监听器加入 `approval/request` 与 `user-questions/request`，与 PM 决定竞速（Web 远端 answerer 先注册且结算后不调用 `next()`，后注册的监听器会被饿死） |

### 2.3 Provider（`packages/host/src/providers/`，共 35 个对象种类）

| 文件 | 种类 | 行数 |
|---|---|---|
| `hub.js` | `dsh/hub`（根对象，控制 binding/capture/replay/telemetry/mcp） | 141 |
| `tools.js` | `dsh/tool`（invoke，delegated 策略） | 108 |
| `skills.js` | `dsh/skill`（load） | 96 |
| `jobs.js` | `dsh/job`（output/kill） | 102 |
| `sessions.js` | `dsh/session`（tail / **events** 时间线 / **create** / **prompt** / **mentions**；status 覆盖 live+persisted 全量会话：标题、模型、队列、上下文压力、goal、归档/pin、workspace 归属） | 458 |
| `agents.js` | `dsh/agent`（inject/cancel；status 带 `lane` IDLE/RUN/APPROVE、标题、模型、队列、待决决定） | 170 |
| `approvals.js` | `dsh/approval`（approve/reject/answer，humanOnly） | 101 |
| `pipeline.js` | `dsh/pipeline`（五阶段派生 + assign/release/advance/provide/set_goal/set_budget/terminate/draft_artifact）、`dsh/pipe`（send/deliver 信息管道环）、`dsh/artifact`（write/commit/discard 版本化工件）、`dsh/stage`（每管道×阶段一个可寻址对象，assign/release/advance/set_contract/provide/verdict 委托 pipeline/pipe） | ~2016 |
| `fs.js` | `dsh/fs`（read/write/edit） | 148 |
| `platform.js` | `dsh/plugin`、`dsh/schedule`、`dsh/goal`、`dsh/cwd`、**`dsh/model`（Host 模型目录，35 条路由实测）**、**`dsh/workspace`（Host Workspace 注册表：行对象 + `registry` 板；rename/delete/reorder/move_session/archive/pin 等，归档/删除/create 为 humanOnly）**、`dsh/permission`、`dsh/web`、`dsh/subagent` | 822 |
| `settings.js` | `dsh/setting`、`dsh/command` | 165 |
| `ops.js` | `dsh/mcp`、`dsh/team` | 203 |
| `@ontos/core/providers/pack.js` | `dsh/pack`（validate/reload） | 289 |
| `@ontos/core/providers/registry.js` | `dsh/registry`（verify/refresh/register） | 344 |
| `@ontos/core/providers/ui.js` | `dsh/ui`（17 个控件，spec/status 收敛 + 动作） | 120 |
| `@ontos/core/providers/executions.js` | `dsh/execution`（clear/summarize） | 105 |
| `@ontos/core/providers/monitor.js` | `dsh/monitor`（refresh；metrics 增加 `dshEvents` 桥计数，环形丢事件时给出 `PM_HOST_EVENTS_DROPPED`） | 66 |
| `../events.js` | **`dsh/event`（DSH Host 事件桥：29 个精选事件 → 有界环形缓冲；waterfall 事件透传 `next()` 并记录 start/end + 实测耗时；只投影脱敏身份事实）** | 373 |
| `../takeover.js` | `dsh/takeover`（状态机动作） | — |

### 2.4 DSH 事件桥与对话时间线

Provider 快照回答「现在是什么状态」，事件桥回答「刚才发生了什么」——两者互补：

- **桥接面（`src/events.js`）**：订阅 29 个精选 Host 事件（agent/session/tools/approval/schedule/goal/workspace/plugin/settings/mcp/subagent/llm/web/compaction/authorization），每条事件投影成一个 `pm://dsh/event/<e-NNNNNN>` 对象（`status{name,seq,at,facts}`），写入有界环形缓冲（默认 200）。事件到达即 `hub.store.upsert`，因此会**立刻**出现在 SSE `/pm/events` 与遥测里，不必等下一次 250ms 快照同步；离开环的对象由 `exact: true` 对账删除。
- **waterfall 语义**：`tools/execute`、`approval/request`、`user-questions/request`、`compaction/summary-error` 是 waterfall 事件。**监听顺序即语义**：外层监听器不调用 `next()` 就会饿死内层——Web 的远端 answerer 把审批瀑布转发给浏览器后直接以客户端答案结算，所以任何后注册的观察者都必须 `prepend` 到它前面并立即 `next()`（tracker 就是这样的观察者）。桥的监听器**必须** `return next()`，否则会把工具结果吞成 `undefined`（会打断整个工具管线）。因此桥对这类事件记录两次：调用前 `phase=start`，`next()` 结算后 `phase=end` 并带 `durationMs`/`ok`/`error`——这不是装饰，而是时间轴瀑布的数据源。
- **脱敏边界**：只投影身份事实（sessionId/agentId/callId/toolName/kind/status/phase/ns/… 白名单），绝不带 prompt 正文、工具参数、消息内容或凭据；单字段截断 160 字符，单对象最多 10 个事实。
- **会话命令执行**：`dsh/session` 新增 `commands`（R0，按 live Agent 列出命令描述符，含 scoped 的 goal/plan/compact）与 `execute_command`（R1，走宿主 `commands.execute`，未知命令返回 NOT_FOUND 由客户端回落为普通文本）；根面板无法使用 session-scoped 的 `remote.commands`，因此命令菜单改走 PM 会话动作。

- **调和诊断**：`dsh/hub/self` 的 R0 `sync_profile` 动作强制一次调和并返回每个 Provider 的耗时（降序）与 totalMs，用于把动作延迟归因到具体 Provider；实测优化前后 sync 1000ms→48ms、`select_model` 2000ms→~90ms。

- **消费面**：`dsh/session/<id>` 的 R0 `events` 动作按会话过滤返回时间线（`{sessionId,count,ring,events[]}`），Console 用 `events <target> [limit=N]` 打印同一份数据；Web 面板的 2s 泳道轮询同时读 `list kind=dsh/event view=status`（读动词、不写执行账本），每张 RUN/APPROVE 卡片据此显示活动带（当前步骤/秒数/最近事件/最近 8 条高低刻线），点卡片在同一张卡片内展开紧凑瀑布。
- **可观测性**：`dsh/monitor` 的 `metrics.dshEvents` 给出 `{bridged,total,dropped,capacity,size,byName}`；`dropped > 0` 时派生 `PM_HOST_EVENTS_DROPPED` 提示（环形被高频事件冲掉）。

---

## 3. 启动与生命周期

```
Cordis Loader
  └─ apply(ctx)                     (index.js)
       ├─ createBus(ctx)            (index.js)
       │    ├─ new PmHub(ctx)                        运行时内核
       │    ├─ createExecutionLog + hydrate            ① 执行记录（最早，覆盖后续所有调用）
│    ├─ createTelemetry + createEventBridge      ① 遥测/事件桥
       │    ├─ new Bindings                           ② 绑定模式
       │    ├─ createTakeoverRegistry + createMcpProjection  ③ 接管与 MCP
       │    ├─ ControlRegistry + defaultControls()    ④ 17 个 UI 控件
       │    ├─ createRegistry(file)                   ⑤ Pack 注册表
       │    ├─ createHttpProjection                   ⑥ 只读 HTTP/SSE（无 webServer 自动跳过）
       │    ├─ mountControlChannel                    ⑦ 鉴权写回通道（Web 路由传入 owner Peer）
       │    ├─ createApprovalTracker                    ③b 待决决定追踪器（透传 + 竞速）
│    └─ ctx.effect → registerProvider × 23     ⑧ Provider 注册（可随 fiber 拆解）
       ├─ ctx.effect → skills.registerProvider(...)   skill 供应商
       └─ ctx.effect → tools.register(createPmTool)   pm 工具
```

**拆解约定**：每个 effect 自带 dispose；路由（http/channel）在创建后**立即**注册 teardown，这样即使后续 activation 抛错也不会残留路由。注册顺序不可随意调换（遥测必须最先，binding 必须在写路径之前）。

**Web 服务晚挂载**：`apply` 不静态声明 `inject: ['webServer']`（否则 headless 组合会让整个插件永久停在等待服务的 pending 状态）。`createBus` 在 apply 时若 `webServer` 不存在且未显式指定 Console 端口，则先禁用 Web 投影，并通过 `ctx.inject(['webServer'], scope => scope.effect(...))` 等 Web 服务出现后在同一 `scope` 上创建 Console（含回环执行端点与 `/pm-console` 发现路由）、只读 HTTP/SSE 与 `/pm-rpc` 写通道，再写回 `hub.console/http/channel`；服务重载时 effect 自动清理旧实例并重挂。headless 组合永远不会触发该回调。

---

## 4. 分层视图

```
┌──────────────────────────────────────────────────────────────────────┐
│ 调用方                                                                │
│  ① AI：pm 工具（Host 工具表）      ② 浏览器面板（client.js）           │
│  ③ MCP 客户端（12 工具）            ④ 自动化/脚本（HTTP 只读 + RPC）    │
│  ⑤ 泳道决策：owner 浏览器 → pm://dsh/approval/<id> approve/reject/answer │
└───────────────┬──────────────────────────────┬───────────────────────┘
                │ 统一动词（13）                │ 控制面（17 控件 + 动作）
┌───────────────▼──────────────────────────────▼───────────────────────┐
│ PmHub（runtime.js）                                                   │
│  读：list / query / get / describe / relations / watch / subscribe    │
│  写：create / update / delete / invoke                                │
│  编排：batch(saga) / plan+exec(intent) / lease / status               │
│  横切：sync（Provider→Store）、幂等缓存、binding 门、租约门、deadline     │
└───────┬─────────────────────┬───────────────────┬────────────────────┘
        │ 授权                 │ 观测               │ 记录
┌───────▼──────┐   ┌──────────▼───────┐   ┌───────▼────────┐
│ PolicyLayer  │   │ Provider 契约     │   │ PmStore         │
│ 矩阵/预算/    │   │ list/get/describe │   │ 快照+版本+事件   │
│ 互锁/审批/    │   │ create/update/    │   │ seq/diff/watch  │
│ dryRun/R4    │   │ delete/actions    │   └───────┬────────┘
└───────┬──────┘   └──────────┬───────┘           │
        │                     │ 22 个 Provider     │ 事件
┌───────▼─────────────────────▼───────────────────▼────────────────────┐
│ DSH 服务（skills/tools/sessions/agents/jobs/fs/settings/plugins/...） │
└──────────────────────────────────────────────────────────────────────┘
        │                       │                       │
┌───────▼──────┐   ┌───────────▼──────┐   ┌────────────▼─────────────┐
│ 投影层        │   │ 分发层            │   │ 反馈层                   │
│ MCP 12 工具   │   │ Pack 校验+注册表   │   │ 接管状态机 + UI 控件      │
│ HTTP/SSE 只读 │   │ sha256+Ed25519   │   │ desired/observed/actions │
└──────────────┘   └──────────────────┘   └──────────────────────────┘
```

---

## 5. 数据流

### 5.1 读路径

```
list/get/describe
  → hub.sync(exec, {force?})        节流 250ms；并发拉取 Provider.list()，按 Provider 顺序 store.upsert(raw)；低频 Provider 带 stale-while-revalidate 缓存（subagent 10s / plugin 10s）与 TTL 缓存（session persisted 5s / fs 3s），单次 sync 实测 ~48ms（原 ~1000ms）
  → store 计算 version/generation/observedGeneration 与 diff
  → 只有变化才发事件；未变化不产生噪声
  → projectView(matter, brief|spec|status|full) → ok(envelope)
```

### 5.2 写路径（create/update/delete/invoke）

```
verb(uri, payload, exec)
  1. 解析 URI → 找到 Provider 与该对象快照
  2. sync 一次，确保操作基于最新快照
  3. 风险 = provider.opRisk/actionRisk/默认 → authorizeWrite
       ├─ 租约检查（holder = actor:session）
       └─ PolicyLayer.authorize：矩阵 → 预算 → 互锁 → 审批 → dryRun 短路
  4. binding 门：replay 拒写 / shadow 写只入影子
  5. withIdempotency（exec.idempotencyKey）→ provider.update/action
  6. 成功后 sync(force) 刷新快照；失败/超时保留事件与可重试 hint
  7. 返回值附带 uri/version/trace；指标与动作事件落库
```

### 5.3 UI 控制面（desired / observed / actions）

```
pm update pm://dsh/ui/<id> { … }
  → ControlRegistry.update：spec 合并、revision+1、pending 入队（值相同则不推进）
  → 浏览器（每 4–5s）
       ├─ 后台调和循环：拉 /pm-rpc/controls → 应用「会话无关」控件 → report
       └─ React 面板：应用其余字段控件 + 渲染状态条
  → report(appliedRevision) → appliedRevision 收敛 → quality good
  → 动作（cancel/send/open/kill/workspace）走一次性队列：执行 → report(actionKey) → 结算
```

关键语义：`meta.generation` 由 store 统计 **spec 变化次数**；`status.revision/appliedRevision` 统计 **期望写入序号** 与浏览器已应用序号；两者独立，`applied=false` 时 quality 为 `uncertain`。

### 5.5 五阶段信息管道（Pipeline Lanes）

v3 重构把面板从「按 agent 表面运行态分三列」改成「按任务阶段分五列的信息管道」，并以 PM 对象总线承载状态（`packages/host/src/providers/pipeline.js`，契约见 `docs/pipeline-lanes.md`）：

```
dsh/pipeline/<rootSession>   ← 每个 live 会话一条管道；五个阶段状态从 hub.store 派生
  stages.ORCHESTRATE  ← 根会话（可 assign 替换）：意图/拆解/路由/汇总/预算与终止
  stages.EXECUTE      ← 显式 assign；未分配时自动收录 parentSession=root 的子代理
  stages.TOOLS        ← dsh/event 里 tools/execute start（限本管道会话）+ dsh/mcp servers
  stages.VALIDATE     ← 显式 assign 的验证会话
  stages.HUMAN        ← dsh/approval pending（限本管道） + dsh/artifact 版本化摘要
dsh/pipe/<rootSession>       ← 阶段间信息管道：单向消息环（seq/from/to/text/at/delivered），
                               deliver 通过 agent.inject 投递（不唤醒目标）
dsh/artifact/<root>:<art-N>  ← 版本化工件：draft write → humanOnly commit（R2）
dsh/stage/<root>:<STAGE>     ← 阶段对象：state/count/sessions/contract/verdict，动作委托 pipeline（assign/release/advance/set_contract）
```

**只能做三件事**：每个阶段会话①推进自身工作（`advance` → Host session controller `prompt{ mode:'queue' }`）；②向其他阶段提供信息（`pipe.send` / `pipeline.provide`，或 `pipe.deliver` 注入）；③回答外部提问（`dsh/approval` 的 approve/reject/answer，humanOnly）。阶段之间没有别的通道。

**派生而非存储**：pipeline 的 stage 状态只从 `hub.store` 的 `dsh/session|agent|event|mcp|approval` 快照推导（pending → `waiting`，RUN → `running`，冷会话 → `cold`，终止 → `done`），不新增 agent 状态机；`TOOLS.active` 取事件环最近 8 条 `tools/execute start`；`HUMAN.pending` 与 `dsh/approval` 同源，追踪器修复见下。

**面板唯一主界面**：`client.js` 的 GlobalPanel 只渲染管道视图（目标/预算/终止头 + 信息管道条 + 五列泳道 + 人工待决/工件），执行记录/控制台/概览收进工具栏菜单的抽屉覆盖层；共享聊天 dock 保留为唯一输入形态，dock 更多菜单新增推进/提供信息/移出阶段。卡片保留 `data-pm-lane-card` 供旧断言使用，但值改为阶段名；卡片的 dot 颜色与 RUN 动效仍按 agent 的 `lane`。

**HUMAN 阶段的决定追踪**：审批/提问仍由 `approvals.js` 追踪器投影为 `dsh/approval`，HUMAN 列按管道成员过滤展示。**APPROVE 曾永远为空**的根因与修复保留：DSH 的 `dsh-api-remotes` 在 Host 侧先注册转发监听器，把请求转给浏览器并在客户端回答后直接结算、**不再调用 `next()`**；PM tracker 晚注册会被饿死。修复为 tracker 以 `{ prepend: true }` 注册在最外层，先 `next()` 交给远端 answerer，再用 `Promise.race` 观察结果（`pm.lanes.test.mjs` L02c/L02d 回归）。

**状态持久化**：阶段分配、目标/预算/终止、pipe 消息环与工件在变更后 120ms 防抖原子写入 `$DSH_HOME/ontos/pipeline-state.json`（临时文件+rename），`dispose()` 强制 flush；激活时 best-effort 恢复，损坏/未来版本/非法字段一律忽略（`registryFile: null` 或 `pipelineStateFile: null` 时纯内存，测试用 `flush()` 同步落盘）。线上已验证 set_goal → 重载 → 恢复。工作区任务板状态独立存放在 `$DSH_HOME/ontos/workspace-board-state.json`（`workspaceBoardStateFile: null` 纯内存），见 [workspace-board.md](../../docs/workspace-board.md)。

**降级**：Host 没有 pipeline provider 时，客户端按 live agents 合成阶段（根会话 → ORCHESTRATE，其余 → EXECUTE），面板不空白；provider 侧若缺 `agents`/session controller，`advance` 返回 `NOT_SUPPORTED`，其余投影照常。

**管道自动化（round 1–5 polish）**：`advance` 受全局 turn 预算闸门约束（`maxTurns>0 && turnsUsed>=maxTurns` → `CONFLICT`，`0` 为无上限，`set_budget` 可重开；`onExceeded:"terminate"` 时首次超限即终止管道）；pipe `deliver` 支持 `{seq}` 单条重投；HUMAN 终端的消息追加即已投递；TOOLS 列的 MCP server 行带 probe/restart 动作；工件行展开版本历史；pipe `send` 支持 `deliver:true` 一次调用完成记录+注入；每个可分配阶段可设 `contract{input,output,readTools,writeTools,acceptance}`（`set_contract`；工具权限去重数组/逗号字符串，≤24 个、单项 ≤64 字符），`advance` 把契约以 `[stage contract]` 追加进 prompt；终止后的管道是只读归档（assign/release/goal/budget/契约/工件变更全部 `CONFLICT`，读取与 pipe 审计保留）；生命周期另有软暂停 `pause{reason}`/`resume`（暂停只拒绝 advance，不终止；与状态一起持久化）；状态还带健康判定 `health{state, reasons}`（terminated > 待决决定 blocked > 预算耗尽 blocked > 阶段 waiting attention > ok）与活动时钟 `lastAdvancedAt`（最近成功 advance）与 `lastMessageAt`（由 pipe 环推导）；每列头部显示 in/out 消息计数。「管道配置」抽屉以 `status.freeze{state,at,lockedAt}` 显示冻结徽章，顶部摘要汇总目标/模板/模型要求/契约数/预设，三阶段 Tab 单面板编辑契约（含 `readTools`/`writeTools`）并移除重复宽幅按钮；模型策略表单有编辑阶段徽章、三列能力目录、点选回填提示与一键应用全部阶段，清除/预设/策略清除均二次确认并可撤销，目标预设悬停/点选预览待写字段。面板的阶段动作直接寻址 `dsh/stage` 对象（assign/release/advance/set_contract/provide/verdict/recruit）；`recruit` 通过 `ctx.subagents`（provider spawn、delivery caller）实现 Spawn-on-Advance，send_back+advance 在无 live 执行体时自动接续，五列的状态/计数/契约/判定以 stage 对象为权威（缺失时回退 pipeline 快照）；成员状态以 `dsh/session.live` 钳制滞后的 `dsh/agent.lane`，TOOLS 只统计 live 会话的进行中调用；验证门用 `verdict{pass|send_back, advance?}` 记录判定并路由管道（pass→HUMAN / send_back→EXECUTE，round 递增；`advance:true` 时 send_back 在同一次调用内尽力推进 EXECUTE，失败降级为 warning）；VALIDATE 阶段有「放行」（`verdict{pass}`）与「打回」（`verdict{send_back, advance:true}`），判定显示「验证结果 · 第 N 轮」；HUMAN 阶段可新建/编辑工件（`draft_artifact` / `artifact.write`），provide 浮层带「立即投递」（`deliver`），失败错误显示在浮层内。

**线上验证**（2026-12-13，rev 见 README）：live Host 产出 11 条管道；当前根会话 ORCHESTRATE/EXECUTE/TOOLS 均为 running、VALIDATE/HUMAN idle；`pipe.send` 成功返回 `count:1,undelivered:1`；`set_budget{maxTurns:1}` 写回 status.budget；`draft_artifact`→`discard` 生命周期闭环。


### 5.6 鉴权写回通道（`/pm-rpc`）

```
POST /pm-rpc/<endpoint>
  → DSH Web 路由 auth:'required'   Host/Origin 栅栏 + 签名 HttpOnly 会话 cookie → peer
      ├─ 无 peer / 未认证 → 401（旧宿主无 peer 时回退 ctx.connection.admit(req)）
      └─ peer.principal.kind === 'owner' 才继续（非 owner → pm/forbidden）
  → endpoint: controls | control/update | control/action | control/report | executions | console/commands | console/execute | pm/verb | web/status
  → pm/verb 复用 Hub 动词，exec = { actor:'human', humanVerified:true, source:'ui', session? }
  → pm/verb 的 get/list/describe（面板轮询）不写执行记录；写动词按真实 verb/uri/action 记账
```

只读投影 `/pm/status|objects|events` 在 `/api` 栅栏之外，因此**只暴露聚合字段**（无会话 id、无自由文本），并带 `x-pm-access: read-only-unauthenticated-redacted`。

---

## 6. 安全模型

| 机制 | 实现 | 语义 |
|---|---|---|
| 风险分级 | R0–R4 | R0 只读 / R1 本地可逆 / R2 有副作用 / R3 高风险 / R4 禁止自动化 |
| actor 矩阵 | `policy.js` MATRIX | `human` 允许 R0–R3，R4 ask；`ai` R2+ ask、R4 deny；`automation` R2+ deny；`local-operator` 全允许 |
| 预算 | `{maxOps,maxRisk}` | 超出返回 `BUDGET_EXCEEDED` |
| 互锁 | `provider.interlocks` | 状态前置条件，失败 `PRECONDITION_FAILED` |
| 审批 | dryRun → approval 票据 | 未获批返回 `APPROVAL_REQUIRED`（retryable） |
| dryRun | 短路写副作用 | 返回 `wouldX` 与 `prediction` |
| 租约 | TTL + 优先级抢占 | 冲突 `LEASE_CONFLICT`；holder 为 `actor:session` |
| 绑定 | real/replay/shadow | replay 下写被拒；shadow 写只落影子副本 |
| 幂等 | `idempotencyKey` 缓存 | 同键重放返回原结果 |
| 截止时间 | `deadline` + AbortSignal | 超时 `DEADLINE_EXCEEDED`，提示可能已产生副作用 |
| 浏览器写 | `/pm-rpc` 路由鉴权 + owner Peer | 越权/未登录直接 401/403，未到业务层 |
| 人机决定 | `humanOnly` + `humanVerified` | 批准/拒绝/回答只能来自 owner 浏览器或本地控制台；AI 传入 `actor:"human"` 无效 |

---

## 7. 投影与分发

| 通道 | 形态 | 说明 |
|---|---|---|
| `pm` 工具 | 13 动词 + plan/exec | AI 的唯一入口；返回标准 envelope（code/hint/retryable/details） |
| MCP | 12 个固定工具 | `pm_status`/`pm_list`/`pm_get`/`pm_describe`/`pm_create`/`pm_update`/`pm_delete`/`pm_invoke`/`pm_plan`/`pm_exec`/`pm_lease`/`pm_subscribe`；附最小 stdio 服务器 |
| 监控 | 聚合对象 + 探针端点 | `@ontos/core/monitor.js`：`monitorSnapshot(hub)` 派生 health（ready + reasons）、metrics（hub 遥测 + 对象统计 + 执行统计 + 租约）、alerts（sync 错误/bad quality/近期失败执行/非 real 绑定/待决决定）与最近 25 条事件；同一快照服务 `dsh/monitor` Provider、`/pm/monitor`、`/pm/healthz`、`/pm/readyz`、`/pm/metrics` |
| 待决决定 | `dsh/approval` + 面板 | `approvals.js` 透传加入 DSH 两条阻塞瀑布并投影为 `pm://dsh/approval/<id>`（approve/reject/answer，humanOnly）；`dsh/agent.status.pending` 与 `metrics.approvals` 同源 |
| 执行记录 | JSONL + 内存环 | `@ontos/core/executions.js`：`pm` 工具、`/pm-rpc` 通道、Console DSL、MCP 四类入口在 `PmHub.recordCall` 与各入口处各记一条 `{seq,id,at,source,verb,uri,action,actor,ok,code,durationMs}`；落盘 `$DSH_HOME/ontos/executions.jsonl`（8MB 轮转），读面为 `dsh/execution` Provider、`/pm/executions`（脱敏）、面板通道 `executions` 与 Console `history` |
| Console | EBNF 脚本 + `pmctl` + 面板 | 语法与执行引擎在 `@ontos/core/console.js`：`get/ls/describe/rel/new/set/del/call/watch/unwatch/lease/focus/plan/dry/batch/status/help` 与 intent 回落；`packages/host/src/console.js` 只提供传输面（loopback `POST /pm-console` 需 Bearer 令牌，`$DSH_HOME/ontos/console.token`，0600）与 Web 发现路由；Web 面板通过鉴权 `/pm-rpc/console/execute` 复用同一执行器，所有语句落到 Hub 动词并经过策略层 |
| HTTP | `/pm/status`、`/pm/objects`、`/pm/events` | 只读、有界（limit≤500）、SSE 心跳 15s / ≤32 客户端 |
| RPC | `/pm-rpc/*` | 鉴权写回（面板专用） |
| Pack | `pm.pack.yaml` V1–V8 | 目录扫描 + 校验 + 注册表（sha256/Ed25519） |
| 事件 | `ontos/event` + SSE | 创建/更新/生命周期/质量/动作事件 |

---

## 8. 浏览器端（`packages/host/client.js`）

```
factory(require)
  ├─ callHost(ctx, endpoint, payload)      → POST /pm-rpc/<endpoint>（同源 cookie）
  ├─ applyControl(ctx, control, sessionId) → 17 控件字段收敛（theme/model/draft/…）
  ├─ applyAction(ctx, request, sessionId)  → cancel/send/open/kill/workspace.*
  ├─ createDock(ctx) → React 组件
  │     ├─ 状态条：对象数 / kind 数 / binding / 接管阶段 / 事件计数
  │     ├─ 展开面板：17 控件的下拉、勾选、数字、按钮
  │     ├─ 控制台面板：脚本输入 + 执行/清空 + 输出区（Enter 执行、↑/↓ 历史）
  │     └─ 全局面板（`main` slot，key=`ontos` + 侧边栏入口）：五阶段管道为唯一主界面（执行记录/控制台/概览为抽屉）
  │           五阶段管道（唯一主界面）：管道头（目标/预算/终止）+ 信息管道条（消息/未投递/投递）
  │           │     + 五列泳道：编排/执行/验证（会话卡片）、工具（活动调用+MCP）、人工（待决+工件）
  │           │     + 卡片 dot 仍按 agent lane（RUN 呼吸/等待活动带）；Focus 驱动共享 dock
  │           ├─ 共享 dock：聊天栏（消息/模式/模型/Timeline/Open/Cancel/推进/提供信息/移出阶段），
  │           │        归档会话不渲染、输入框 @ 引用文件/会话、mention/命令原生化
  │           ├─ 抽屉：概览、执行记录、控制台（工具栏菜单打开，覆盖主界面）
  │           动效：作用域 <style> + WAAPI（管道/卡片错峰入场、待决光环、计数 pop、成功光环、RUN 呼吸点；reduced-motion 双闸关闭）
  │           状态条另有「管道」按钮，经 panelStore 直接打开管道主界面
  └─ apply(ctx)
        ├─ installLocale（en+zh，经 ctx.locale）
        ├─ slots.inject('conversation.composer.dock') → register
        └─ 后台调和循环（setInterval 4s）
              ├─ 拉 controls → 应用会话无关控件（theme/typography/font-family/locale/sidebar/rightbar/main-panel）
              └─ 排空动作队列（唯一动作消费者）
```

**硬约束**：可选服务一律 `ctx.get(name)`；直接读未注入的 `ctx.<name>` 会被 Cordis 代理抛错（曾导致客户端 `apply` 第一行即失败）。`pm.client.test.mjs` 用抛错代理守卫该规则。

**已知限制**：React 面板偶发不挂载（宿主重启后页面未刷新时），此时字段控件仅覆盖会话无关项、`draft` 等需要 composer 的控件不会应用；动作仍由后台循环完成。

---

## 9. 测试矩阵（21 套，离线；在模拟 Cordis 上下文上运行）

| 套件 | 检查数 | 覆盖 |
|---|---|---|
| `pm.conformance.mjs` | **79/79** | Core、Intent、Safety、事件/批处理 saga、视图、Hub、指标、Pack、接管、绑定、MCP、遥测、kind 一致性、UI 控制面（U01–U17）、Web 服务晚挂载（U06b） |
| `pm.http.test.mjs` | 20/20 | 状态/对象/SSE、方法限制、脱敏、dispose、无 webServer 退化 |
| `pm.controls.test.mjs` | 75/75 | 注册表、desired/observed、动作队列、通道 401/403/owner、路由级鉴权（无 Peer 401、owner 200、非 owner 403、写动作未触达 Hub）、17 控件 apply/action |
| `pm.console.test.mjs` | 57/57 | DSL 分词/解析、块命令、`events` 时间线命令、计划预检、回环端点与令牌鉴权 |
| `pm.client.test.mjs` | 591/591 | loader 格式、包清单、slot 注册、主题 token、退化、Cordis 代理守卫、**工作区任务板与二级面板（K290–K331c：默认任务板/单行顶栏/预算胶囊与抽屉/五泳道与就绪组/归档折叠/三段式紧凑卡（v3）/清洗标题与短 ID/草稿编辑抽屉/开始与验收/冲突抽屉/两段确认菜单/新建任务+依赖边/板设置/单一状态暂停恢复与两段急停/预算与暂停横幅/依赖边锁/离线空态/下钻面包屑与返回恢复；Phase 2 Gantt/关键路径、契约抽屉、元编排抽屉与计划横幅、设置模型覆盖、拖尾建删边；Phase 2.1 时间策略设置/新建时间字段/卡片截止与超期/时间暂停横幅/Gantt 截止标记；Phase 3 交互体验：偏好持久化/搜索与计数/无匹配/键盘快捷/两段删除/Quick jump palette 与失败态；Phase 3.2 卡片视觉精修 K329–K331c：三段式自适应卡片与零占位条件动作栏、统一 20px 微标/四段微进度/SVG 三点菜单、圆形四态 `data-port` 与 X-Ray/冲突/归档变体、账本省略“新增”且 tabular-nums、Gantt 行 Token 复用与 46px 紧凑行）**、**五阶段管道唯一主界面**（编排/执行/工具/验证/人工五列顺序与计数、目标/预算/健康/暂停/终止头、管道选择器 active/archived 分组、管道条消息与投递/展开整环、阶段状态 chip 与空态、assign/advance/provide 动作与 Invoke 载荷、TOOLS 活动/服务器（含 probe/restart）、HUMAN 汇总与待决块/工件 commit/版本历史、工具栏抽屉覆盖层、Filters 阶段筛选、合成阶段降级、卡片 dot/RUN 等待活动带回归）、共享聊天 dock（Focus、半宽页脚、模式/模型、Timeline/Open/Cancel/推进/提供信息/移出、发送键五态、claim/bare 命令 pick、chip 原生处理）、文案跟随宿主语言（按 locale 快照的 `active` 选本地 en/zh 字典 + 订阅重渲染 + 迟到服务；快照对象解析、注册被拒不出 key）、契约 chip 与 dock 阶段 chip（Escape 关闭契约编辑器）、配置弹窗摘要/冻结徽章/阶段 Tab/工具权限/清除确认与撤销/预设预览、模型策略编辑徽章与目录对齐/填入待保存/应用到全部、原生 mention 表达与候选层（`@` 文件/子智能体/对话分组 + 14px 引用图标 + 描述/别名 + 目录 Tab 下钻 + 骨架；`/` 分组 + 本地化命令标题 + `rankByName`/边界/回译纯函数）、卡片活动带与卡内联时间轴瀑布、IME/重复提交/加载离线/徽标/归档会话过滤 |
| `pm.pack.test.mjs` | 65/65 | YAML/JSON 解析、V1–V8 正反例 |
| `pm.mcp.test.mjs` | 27/27 | 12 工具映射、参数与信封、stdio 服务器 |
| `pm.registry.test.mjs` | 69/69 | 摘要、Ed25519 签名/篡改、refresh、Provider 动作 |
| `pm.lanes.test.mjs` | 50/50 | 泳道派生、决定追踪器（竞态/撤销/失败/拆除/`next()` 被远端 answerer 吞掉时的 prepend 回归）、批次校验、intent 批准/拒绝、humanOnly 策略、provider 生命周期 |
| `pm.journey.test.mjs` | 10/10 | 纯 PM verb 的端到端旅程：goal/contract → stage.assign → stage.advance（契约注入）→ stage.provide（pipe 投递）→ send_back+advance → artifact draft/write/commit(humanVerified) → pass → terminate → 只读归档与 stage 枚举 |
| `pm.pipeline.test.mjs` | 292/292 | 五阶段常量与 `stageOf`、pipeline 派生（根/子代理/assign/release/状态推导/TOOLS 活动/MCP/HUMAN pending）、`advance`（含 turn budget 闸门与阶段契约注入）/`set_goal`/`set_budget`（含 onExceeded 策略）/`set_contract`（含 `readTools`/`writeTools` 与越界拒绝）/`verdict`/`terminate`、活动时钟、`freeze` 三态、工具权限 prompt 注入与恢复、pipe `send/deliver`（环上限/幂等/注入/auto-deliver/seq 单条）、`dsh/stage` 对象（list/get/委托动作、provide/verdict 阶段限制）、artifact `draft/write/commit(humanOnly)/discard`、状态持久化、token+tool-call 计量（`assistant/message` usage 与 `tool/call` 增量拉取、`knownSessions` 归因、三档预算闸门、持久化）、VALIDATE 自审拦截（`allowSelfReview`）与 `set_policy` 只读 preset 招募、管道环未投递保护与 `overflow` 审计、高价值动作立即原子落盘、推进拒绝有界重试（`pendingAdvance`）、knownSessions 上限 500 的 FIFO 淘汰与 `knownSessionsDropped`、`meters` 增量水位线持久化、pipeline/stage 的 workspace 归属（P129–P129d）、stage 成员 per-session meters 与末轮 lastRun 摘要（P130–P132c）、pipeline 只为顶层会话派生（P131）、有界巡航（P133–P134b）、急停 interrupt（P135–P135b）、降级与 dispose |
| `pm.monitor.test.mjs` | 29/29 | monitor 快照、alerts、**预期拒绝与意外失败的分类**、探针/指标端点、关联 id、approvals 指标 |
| `pm.observe.test.mjs` | 55/55 | Workspace 注册表投影与动作/权限、会话全量详情（live+cold）、事件桥（waterfall 透传与计时、脱敏、环形、推送）、会话时间线过滤、monitor 桥计数 |
| `pm.executions.test.mjs` | 37/37 | 执行记录写入/查询/轮转、四类入口埋点、pm/verb 记账 |
| `pm.binding.test.mjs` | 18/18 | replay/shadow/real 门与影子写入 |
| `pm.takeover.test.mjs` | 26/26 | 状态机、非法迁移、TTL 结算、Provider 精确同步 |
| `pm.telemetry.test.mjs` | 8/8 | 指标与事件桥 |
| `pm.workspace-board.test.mjs` | 60/60 | 任务板/任务卡/依赖边对象与动作、DAG 环与重复拒绝、交付契约传播/锁定、Git 工作树隔离与合并/冲突 abort、shared_fallback、WIP 排队与自动续派、工作区预算耗尽/基线重置、暂停/恢复/急停、legacy 只读卡与元编排历史会话排除、持久化、Phase 2 元编排计划/模型覆盖/预算/事件回流、Gantt 指标与契约同步、Phase 2.1 时间约束（timePolicy、EDF、截止闸门、看门狗/超时暂停、事件去重、恢复拒绝） |
| `pm.site.test.mjs` | 30/30 | S03 站点：token/对比度契约、单一 CTA、容器与区段节奏、12/8/6 圆角、0/120/240/150ms 动效、2px 焦点环、禁止的 glow/渐变/玻璃、语义与锚点、5 泳道/代码 Tab 语义、风险矩阵、验证账本数字、DESIGN.md 一致性、JS 选择器 |
| `pm.smoke.mjs` / `ontos-pack.smoke.mjs` | 冒烟 | 端到端调用、文件清单与 Markdown 链接 |

---

## 10. 关键不变量

1. **写必过策略**：任何 `create/update/delete/invoke` 都经过 `authorizeWrite`（租约 + 策略 + binding）。
2. **快照由 store 定版本**：Provider 只提供观测；version/generation 由 store 计算，Provider 给的 generation 会被忽略。
3. **改动才有事件**：相同观测 `upsert` 不产生事件、不递增 version（防 diff 噪声）。
4. **一个动作一个消费者**：UI 动作仅由后台调和循环排空；组件不再重复消费。
5. **可选服务不裸读**：客户端只用 `ctx.get`；Host 侧 Channel/HTTP 同样用 `ctx.get` 发现可选服务。
6. **路由失败不留残骸**：路由 teardown 在创建后立即注册 effect；重复路径会被回收（我们自己的命名空间）。
7. **规范化信封**：成功 `{ok,code:'OK',data,uri,hint?,trace}`；失败 `{ok:false,code,message,hint?,retryable?,details?}`。

---

## 11. 扩展点（怎么加东西）

| 想加什么 | 改哪里 |
|---|---|
| 新对象种类 | `packages/host/src/providers/<name>.js` 实现 `list/get/describe/actions`，在 `packages/host/index.js` providers 数组注册 |
| 新 UI 控件 | `defaultControls()` 加描述（fields/actions/risk）+ `packages/host/client.js` 的 `fieldEntries` 与 `applyControl`/`applyAction` 各加一条分支 |
| 新风险/策略 | `ontos-core/src/policy.js` 的 MATRIX 与预算；Provider 用 `opRisk`/`actionRisk` 声明 |
| 新投影 | 仿 `@ontos/core/mcp.js`（工具映射）或 `packages/host/src/http.js`（DSH 只读路由） |
| 新 Pack 校验 | `@ontos/core/pack.js` 的 V1–V8 规则表 + 反例测试 |

---

## 12. 已知限制与待办

1. **React 面板挂载不稳**：宿主重启后页面不刷新时面板不渲染；字段控件退化为会话无关子集，`draft` 等不可用（动作不受影响）。
2. **`list` 不返回逐对象动作子集**：brief 视图只有 kind 级动作；精确子集需要 `describe` 或 `status.actions`（可考虑给 `list` 加 `includeActions`）。
3. **`subscribe` 无 WebSocket 推送**：当前游标 + 长轮询；SSE 只覆盖事件流。
4. **Pack 注册表无远程下载/信任根**：仅本地文件 + 摘要/签名校验。
5. **审批依赖交互式 seam**：非交互会话里 R2+ 会被自动拒绝，符合 fail-closed，但限制了自动化。
6. **takeover 与 UI 的联动**依赖客户端刷新，状态机本身可独立运行（Host 侧事件）。
7. **Console 的 intent 回落**依赖 Pack 提供的 `intents`；内置 Pack 只有 UI/基础意图，未命中时返回 `NOT_SUPPORTED` 与候选建议（规范要求）。
8. **Console 的 `plan`/`dry`** 在脚本内做静态预检（风险 + 策略判定），不产生持久化 plan 对象（规范允许持久化为 `pm://hub/plan/<id>`，尚未实现）。
9. **`dsh/tool` 的 invoke 在启用宿主自动审查插件时不可用**：宿主启用 `@deepseek-ai/dsh-experimental-auto-review` 后，`pm invoke pm://dsh/tool/<name>` 一律返回 `INTERNAL`——`Auto review of tool "<name>" failed; its body was not executed: auto-review: the pending root call is missing or ambiguous in the session log`——**工具体根本不会执行**。根因：PM 用 `ctx.tools.execute` 发起内层调用，而该批量 API 的入参 `ToolBatchInput` 不接受 `rootCallId`，内层执行的 `rootCallId` 只能回落到 PM 自造的 `pm-<ts>-<n>` call id，会话日志里查不到；自动审查插件正是按 `exec.rootCallId` 去会话日志定位「待审根调用」。可行的修法是让 `invokeDshTool` 复用外层 `pm` 调用的真实 `exec.rootCallId`，使内层调用继承外层那次已审查的根调用——**但这等于让内层调用继承外层的审查结论**，采用前必须确认 `pm` 调用的参数里完整包含了内层调用的参数与目标，否则等于绕过审查。
10. **Pack 注册表无签名样本**：本地 5 份示例 Pack 全部 `UNSIGNED`（只有 sha256 摘要被校验），Ed25519 校验路径没有真实样本走过。
