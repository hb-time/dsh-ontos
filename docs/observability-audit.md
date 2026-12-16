# PM 可观测性审计（当前实现 vs 规范 §10.3）

> 目的：回答「目前设计的 PM 里有没有可观测对象」。结论先行：**有可观测性设计，且每个 Matter 本身就是可观测的；但此前缺少一个专用的、聚合的可观测对象。本轮补上了 `dsh/monitor`，并补齐健康/就绪/指标端点和执行关联 id。**
>
> 审计基线：仓库 `programmatter/`，tag 之前最新提交 + 本轮改动；线上 Web profile（`http://127.0.0.1:3080`）。

---

## 1. 结论摘要

| 问题 | 结论 |
|---|---|
| PM 有可观测对象吗？ | **有。** 22+ 类 Matter 都带 `spec/status/meta`；`dsh/hub/self` 是聚合观测对象，`dsh/execution/*` 是执行记录对象。 |
| 有规范要求的 `matter_monitor` 吗？ | **此前只有 MCP 工具回落读 hub**，没有专用对象；本轮新增 `pm://dsh/monitor/self`（health + metrics + alerts + events）。 |
| 健康/就绪端点？ | 本轮新增 `/pm/healthz`、`/pm/readyz`、`/pm/metrics`、`/pm/monitor`。 |
| Trace/日志？ | **部分**：调用链有 `trace`（invoke 信封）与执行记录的 `traceId/requestId/callId`；但无 W3C `traceparent` 透传、无 span 层级、无结构化 JSON 日志管道。 |
| 告警/指标告警？ | 本轮新增**派生告警**（sync 失败、bad quality、近期失败执行、非 real 绑定）；无持久化告警/通知通道。 |
| 保留可观测 URI 齐全？ | **不全**：`pm://hub/lease/<id>`、`pm://hub/safety/estop` 尚未建成对象；`pm://hub/telemetry` 以 `dsh/monitor` 替代。 |

---

## 2. 规范要求 → 实现对照（§10.3）

| 维度 | 规范要求 | 当前实现 | 判定 |
|---|---|---|---|
| **Trace** | W3C Trace Context；span 层级 plan→step→policy→provider→driver→transport；MCP/HTTP 透传 `traceparent` | `invoke` 信封带 `trace{traceId,spanId,durationMs}`（`runtime.js`）；执行记录可携带 `traceId/requestId/callId`（本轮）；MCP 工具 schema 暴露 `traceId` 参数 | **部分** |
| **Metrics** | `pm_calls_total{verb,kind,code}`、`pm_call_duration_ms`、`pm_reconcile_lag_ms`、`pm_objects{kind,lifecycle,quality}`、`pm_events_total{type}`、`pm_policy_denied_total`、`pm_lease_active`、`pm_stream_drop_total` | 遥测实现 `pm_calls_total`、`pm_call_duration_ms`、`pm_events_total`、`pm_lease_active`（`telemetry.js`）；本轮 `/pm/metrics` 补 `pm_objects{kind}`、`pm_objects_quality{quality}`、`pm_objects_total` | **大部分**（缺 reconcile lag、policy denied、stream drop 的独立指标） |
| **Logs** | 结构化 JSON，含 `traceId/requestId/uri/actor`；Provider 日志按 Pack 打标签 | 执行记录 = 结构化事件（含 uri/actor/verb/ok/code/duration，本轮加 trace/request/call id），但**没有日志管道**（stdout/文件/采集） | **部分**（记录面有了，日志面没有） |
| **健康** | hub status 含各 Pack 健康；`/healthz`、`/readyz` | hub status 有 `syncErrors/quality/stats`；本轮新增 `dsh/monitor` 的 `health{live,ready,reasons}` 与 `/pm/healthz`、`/pm/readyz` | **已补齐**（按 Pack 粒度仍以 `syncErrors` key 表示） |
| **遥测聚合** | `matter_monitor` = 关键指标 + 活跃告警 + 最近事件 | 此前：MCP `matter_monitor` 回落读 `pm://dsh/hub/self`；本轮新增专用 `pm://dsh/monitor/self`（status 即该聚合） | **已补齐** |

---

## 3. 可观测对象清单（当前）

### 3.1 每个 Matter 的观测基座（全量）

所有对象都通过 `get/list/describe/view=status` 暴露事实，并带元数据：

```json
{ "uri": "...", "kind": "...", "spec": {}, "status": {},
  "meta": { "version": 3, "generation": 1, "observedGeneration": 1,
            "quality": "good", "lifecycle": "ready", "binding": "real",
            "observedAt": "...", "conditions": [] } }
```

`meta.quality/lifecycle/observedAt/generation` 是判断"新鲜度/可用性"的观测字段；`store` 的 `stats()` 按 kind/quality/lifecycle 汇总；事件流（`/pm/events` SSE、`subscribe`、`programmatter/event`）提供变化观测。

### 3.2 专用可观测对象

| URI | 状态内容 | 性质 |
|---|---|---|
| `pm://dsh/hub/self` | revision、对象统计、kind 目录、租约、syncErrors、metrics（调用/耗时/码）、telemetry 快照（Prometheus lines + data）、binding、channel、controls、console | 既有聚合观测对象 |
| **`pm://dsh/monitor/self`（本轮新增）** | `health{live,ready,reasons}`、`metrics{telemetry,prometheus,objects,executions,leases,revision,binding,providers}`、`alerts[]`、`events[]`（最近 25 条） | 规范 `matter_monitor` 对等物 |
| `pm://dsh/execution/<seq>`（上一轮新增，本轮加关联 id） | 每次调用的 source/verb/uri/action/actor/ok/code/durationMs + `traceId/requestId/callId` | 执行审计对象 |
| `pm://dsh/takeover/<id>` | 接管阶段/进度/步骤 | UI 反馈观测 |
| `pm://dsh/registry/self` | Pack 摘要/签名/刷新状态 | 分发观测 |
| `pm://dsh/job/<id>`、`pm://dsh/schedule/<id>`、`pm://dsh/goal/<id>` | 运行状态/时间/结果 | 生命周期观测 |

### 3.3 抓取/探测端点

| 端点 | 用途 |
|---|---|
| `GET /pm/healthz` | 存活（200 + `{live:true}`） |
| `GET /pm/readyz` | 就绪（ready 时 200，否则 503 + `reasons[]`） |
| `GET /pm/metrics` | Prometheus 文本（hub 遥测 lines + `pm_objects*`） |
| `GET /pm/monitor` | 只读聚合 JSON（health/metrics 摘要/alerts/events） |
| `GET /pm/status` | 既有聚合（含 executions、monitor 摘要） |
| `GET /pm/executions` | 执行记录（脱敏，含 trace/request/call id） |
| `GET /pm/events` | SSE 事件流 |

---

## 4. 差距与后续建议

### 已在本轮补齐 ✅

1. 专用观测对象 `pm://dsh/monitor/self`（health/metrics/alerts/events）。
2. 存活/就绪/指标端点 `/pm/healthz`、`/pm/readyz`、`/pm/metrics`、`/pm/monitor`。
3. 派生告警：sync 失败、bad-quality 对象、近期失败执行、非 real 绑定。
4. 执行记录关联 id：`traceId` / `requestId` / `callId`，并在 HTTP/通道读面脱敏暴露。

### 仍缺（建议按优先级） ⏳

| 优先级 | 缺口 | 建议 |
|---|---|---|
| P1 | W3C `traceparent` 透传与 span 层级 | 在 `exec` 上下文解析 traceparent；plan/step/policy/provider 各记 span；MCP/HTTP 读写该 header |
| P1 | 结构化 JSON 日志管道 | 将执行记录同时投递到 Host 日志（`traceId/requestId/uri/actor`），或增加 `logs` 对象 |
| P2 | 指标缺口 | 补 `pm_reconcile_lag_ms`（sync 延迟）、`pm_policy_denied_total`（从 codes 派生也可）、`pm_stream_drop_total`（SSE 客户端丢弃） |
| P2 | 告警治理 | 告警持久化 + 通知（Webhook）+ 静默/确认；目前告警是派生快照，刷新即消失 |
| P3 | 保留对象 | `pm://hub/lease/<id>`（租约对象化）、`pm://hub/safety/estop`（急停对象）、把 `/healthz|/readyz|/metrics` 提升到根路径（规范原文要求根级；当前是 `/pm/*` 前缀避免与宿主路由冲突） |
| P3 | Pack 级健康 | monitor 里按 pack 汇总 ready/quality/错误率，而不仅是 kind 级 syncErrors |

---

## 5. 怎么查看（线上/离线）

```bash
# 对象面
pm({ verb: 'get', uri: 'pm://dsh/monitor/self', view: 'status' })
pm({ verb: 'list', kind: 'dsh/execution', limit: 20 })
pm({ verb: 'describe', kind: 'dsh/monitor' })

# 端面
curl -s http://127.0.0.1:3080/pm/monitor | jq .health
curl -s http://127.0.0.1:3080/pm/readyz
curl -s http://127.0.0.1:3080/pm/metrics | head

# Console
pmctl 'get pm://dsh/monitor/self view=status'
pmctl 'history limit=10'
```

---

## 6. 后续补强（本轮：状态覆盖 + 事件桥 + 对话时间线）

审计暴露的两个真实盲区（「状态层缺 workspace/会话详情」「事件层 94 个事件只接了 2 个」）已在本轮补上：

| 补强项 | 实现 | 验证 |
|---|---|---|
| **Workspace 注册表** | `dsh/workspace` 行对象（path/title/会话归属/顺序/归档/pin）+ `pm://dsh/workspace/registry` 板；动作 `create`/`rename`/`delete`/`reorder`/`move_session`/`archive_session`/`unarchive_session`/`pin_session`/`unpin_session`/`resolve_path`，其中归档/删除/创建为 `humanOnly`；原「会话 cwd」独立为 `dsh/cwd` | 线上 2 个对象：1 行「插件开发」（5 会话、行内 3 归档）+ 板（1 顺序、6 全局归档）；`pm.observe` O01–O18 |
| **会话全量详情** | `dsh/session` 从 9 个 live 会话扩到 **全部持久化会话（线上 48 个，含冷会话）**；status 增 `live/archived/pinned/workspaceId/title/model/queue/context{pressureTokens,contextWindow,percent}/goal/createdAt/parent/delegationDepth/formatStatus`；`get`/`tail` 支持冷会话，新增 R0 `events` 时间线 | 线上 live 会话读到 `model=opencode-go/deepseek-v4.1-flash`、`context 351623/1000000 (35%)`、`goal phase=complete`；`pm.observe` O19–O27 |
| **Host 事件桥** | 29 个精选 DSH 事件 → `dsh/event` 有界环（200），即时 `store.upsert` 推上 SSE/遥测；waterfall 事件**透传 `next()`** 并记 `start/end + durationMs/ok/error`；只投影脱敏身份事实 | 线上 `dshEvents{bridged:29, byName:{tools/execute,session/flush,…}}`；一次 bash 调用 `durationMs=28`、一次 `pm` 调用 `795ms`；`pm.observe` O28–O47 |
| **对话时间线（瀑布）** | 面板点泳道卡片 → `data-pm-waterfall` 展示该会话事件流（start/end 配对、耗时横条、running 脉冲、偏移时间）；Console `events <target> [limit=N]` 打印同源文本 | `pm.client` K40–K42（86/86）、`pm.console` C55–C59（57/57）；线上 Console 实测输出偏移时间线 |

> 事故发生与修复记录：事件桥首版把 `tools/execute` 当普通监听器（未 `return next()`），导致工具结果变 `undefined`、全工具管线不可用；修复为透传 + start/end 计时，并新增 O42–O45 回归测试锁住「waterfall 监听器必须原样返回下游结果」。

---

## 7. 验证证据

- 新增测试 `tests/pm.monitor.test.mjs`：**26 项**（快照派生、告警、Provider、HTTP 探针/指标、关联 id、runtime/tool/channel/console 记录、非活跃 bad 对象不影响就绪）。
- 当前 **17/17 全绿**：conformance 76、client 86、controls 70、registry 69、pack 65、console 57、lanes 48、observe 47、executions 37、MCP 27、monitor 26、takeover 26、http 20、binding 18、telemetry 8，另加 2 个 smoke。
- 线上重载后（HTTP 实测）：`/pm/healthz` 200、`/pm/readyz` 200（`ready:true`、`reasons:[]`）、`/pm/monitor` 200（health/metrics/alerts/events）、`/pm/metrics` 200；`pm get pm://dsh/monitor/self view=status` 返回同一快照；`/pm/objects` 中出现 `dsh/monitor` 与 78 条 `dsh/execution`。
- 实测抓到的真实告警：`PM_EXECUTION_FAILED`（最近 40 条中 6 条失败：NOT_SUPPORTED×3、NOT_FOUND×3），以及 1 个 disabled 可选插件 bundle 的 `quality=bad`（按设计不阻断就绪，仅出现在指标里）。
- 执行记录关联 id 实测：`/pm/executions` 条目带 `callId`（如 `callId:"test-1"`）；`traceId/requestId` 仅在调用方提供时出现。

### 观察到的限制（与本审计相关）

- **插件重复激活会留下旧总线实例**：`pm` 工具可能仍绑定旧实例，导致 `pm_calls_total` 等遥测计数与执行记录/HTTP 视图不完全一致（本轮数次重载后观察到工具调用 76 条而 `/pm/metrics` 的 `pm_calls_total` 为空）。彻底修复需要 Host 重启或插件激活的强制 teardown；在那之前，跨重载对比指标时建议以 `/pm/executions` 与 `dsh/monitor` 快照为准。

## 7. 动作延迟归因（模型切换卡顿）

现象：在泳道 dock 切换模型/思考深度时，响应约 2s，期间选择框只能一直 pending。

定位：PM `invoke` 每次成功写都会在动作前后各做一次 `hub.sync`（强制调和所有 Provider），而调和是**串行遍历 28 个 Provider**：

| Provider | 单次耗时 | 原因 |
|---|---:|---|
| `dsh/subagent` | 500–1253ms | 对 9 个 agent 逐个 `subagents.listDescendants()` 遍历会话树 |
| `dsh/plugin` | ~160ms | `pluginManager.listBundles()` |
| `dsh/session` | 100–220ms | 持久化会话目录扫描（2s TTL 过期后）|
| `dsh/fs` | 40–55ms | 目录 listing + 每项 stat |

一次 `invoke` = 动作前 sync + 强制 sync，所以换模型的 2s 基本全是**调和开销**，动作本身（`sessionController.selectModel`）只占很小一部分——这也解释了为什么 `events` 这类 R0 动作同样要 ~1.5–2s。

修复：

1. `hub.sync` 改为**并发拉取 + 顺序应用**（总耗时 = 最慢 Provider，而不是求和）。
2. 低频 Provider 增加 **stale-while-revalidate** 缓存：`subagent`（10s）、`plugin`（10s）；TTL 缓存：`session` 持久化列表 5s、`fs` 3s；plugin 在 `set_enabled` 后主动失效。
3. 新增 R0 诊断动作 `pm://dsh/hub/self` `sync_profile`：强制一次调和并返回每个 Provider 的耗时（降序）+ `totalMs`，便于以后直接归因。

实测（同一 live idle 会话，console 往返）：

| 指标 | 修复前 | 修复后 |
|---|---:|---:|
| 单次 sync | ~1000ms | ~48ms |
| `select_model` 端到端 | ~2000ms（ledger 2107–2227ms） | ~90ms（0.089–0.113s） |

## 8. mention 菜单搜索不到任何候选

现象：dock 里输入 `@` / `/` 任何内容都是「没有匹配项」。

根因：DSH 的引用命名空间并不是 `remote` 服务上的普通属性，而是**逐个命名空间注册的 Cordis 服务** `remote.fileReferences` / `remote.sessionReferenceResolver` / `remote.skills`（`dsh-api-gateway` 的 `createNamespace` → `Service(ctx, remote.<ns>)`）。之前面板只读 `ctx.get('remote').fileReferences`，拿不到服务就静默返回空数组。

修复：客户端改为三级解析——① 可选 `ctx.inject(['remote.<ns>'], scope => …)` 在服务可用时缓存引用；② `ctx.get('remote.<ns>')`；③ `ctx['remote.<ns>']` / `ctx.remote.<ns>` 兜底。单元测试桩同时覆盖「dotted service」与「remote 属性」两种形态。（后续按原生行为收口：缺失的服务分组不出现，全部缺失时候选层自动关闭，不再显示「服务未挂载」提示——原生 `MenuView` 对失败的 source 就是静默移除分组。）

## 9. 斜杠菜单看不到 goal / plan / compact

现象：dock 的 `/` 菜单只有技能，没有官方的 goal、plan、compact 等命令。

根因：这些命令是**按 Agent 作用域注册**的（scoped layer），全局 `commands` 目录里只有 permission / export / feedback 三条；而 `remote.commands` 是 **agent-scoped** 命名空间，根级面板没有 session 身份，调用被拒绝/为空。

修复：新增 PM 会话动作 `commands`（R0）与 `execute_command`（R1），在宿主侧用 live Agent 调用 `commands.list(agent)` / `commands.execute(agent, line, [], signal)`；客户端 `/` 菜单与命令执行改为走 PM 通道，并缓存 60s。实测 live 会话返回 6 条描述符（compact/export/feedback/goal/permission/plan），每条都带 `definitionId`（内置身份）与 `input.hint`（goal/plan/feedback/permission 是 claim 命令），`/goal` 执行成功、未知命令返回 NOT_FOUND 并回落为普通文本。

补充发现（决定 token 回译）：宿主 `parseCommand` 只接受 `/^[a-z][a-z0-9_-]*/`，而原生 composer 的菜单行展示的是**本地化 token**（`/目标`、`/计划`…，来自 `dsh-commands` 的 `builtinCommandTokens`），提交时再换成规范名。实测 `execute_command /目标` 返回 NOT_FOUND、`/goal` 成功，因此面板必须先把本地化 token 映射回目录名再执行。

## 10. 聊天框内 mention 表达与 DSH 原生对齐

现象（用户反馈）：`/goal` 在 DSH 里显示为「目标」两字的胶囊，面板聊天框里却显示成 `< >` 图标加被截断的 `/g`；且 `@`/`/` 候选层与 DSH 不一致（原生是分组候选，内置项带名称与描述）。

**调研（读 `@deepseek-ai/dsh-client-ui-conversation` / `ui-commands` / `ui-input-trigger` / `ui-reference` / `ui-skill` 的随包源码与 web bundle）**：

1. composer 是 Lexical 富文本；引用是**原子 decorator 节点**（占自身宽度参与换行），发送的仍是规范文本。
2. 命令与引用是**两种 chip**：`CommandChip` = `.reference`（`padding:0 4px`、`--dsw-radius-sm`、业务色、透明底）+ `display:inline-flex; align-items:baseline; gap:3px; max-width:240px`，**只有文字、无图标、无加粗、非等宽**；`ReferenceChip`（文件/文件夹/会话）= 上述 `.reference` + `ReferenceIconRegular`（14px，kind=file/folder/session）+ 会 ellipsis 的 label，`title` = **显示名**。早期笔记写的「margin 0 2px / font-weight 500 / 图标 1em / 等宽字体 / title 原始拼写」是错的。
3. 内置命令的客户端面在 `ui-commands/presentation.ts`：按 `definitionId` 映射本地化标题/描述/token（zh：目标/计划/反馈/压缩/权限/下载日志，token 目标/计划/反馈/压缩/权限/导出），空查询分节「添加」（goal/plan/feedback）与「指令」（compact/permission/model/export + 其余），查询非空时用 `rankByName`（name+label 的大小写不敏感有序子序列，前缀优先）。
4. `@` 候选来自一个 source（`showGroupTitle:false`），行自带 `section`：文件与文件夹 → 子智能体 → 对话；文件行 = basename（目录带 `/`）+ 父目录描述 + 目录可下钻（Tab/箭头、面包屑），会话行 = 标题 + 「位置 · 相对时间」。
5. 候选层 `MenuView`：单一表面（`--dsw-menu-surface-fill` + `--dsw-menu-backdrop-filter`、`--dsw-elevation-prominent`、`--dsw-radius-lg`、`padding:4px`、`bottom: calc(100% + 4px)`、`max-height:400px`），行 34px/`6px 8px`/`gap:6px`、14px 图标（`--dsw-alias-menu-icon`）、别名与右对齐描述（`--dsw-alias-label-tertiary`）、共享唯一高亮、11px 分组/分节标题、2 行骨架、空即自动关闭；`Tab` 只在可下钻行下钻。

**实现**：

- 数据面：`/` 的命令面由 `definitionId` 映射内置本地化标题/别名/描述/token 与图标（图标 path 数据直接从宿主 bundle 抄录，含 goal/plan/paperPlane/compact/permission/download），claim 能力由 `input.hint` 决定；`@` 的行按宿主顺序分节，`ctx.get('sessions')` 快照用于子会话判定与 `updatedAt` 相对时间。
- 展示面：候选层用 `.pmv2-mention-menu` 复刻原生表面与行度量（全部主题 token），分组/分节标题、共享高亮、骨架、面包屑、Tab 下钻与空即关闭；行带 `data-pm-mention-row/group/section/count/loading/drill/crumb(s)` 便于断言。
- 表达面：聊天框仍是 textarea（透明文本 + 对齐层），命令/技能 token 渲染为**纯文字 chip**（`data-pm-ref-token`，无图标），文件/文件夹/会话渲染为 **14px 图标 + 名称 chip**，`title` = 显示名；claim 命令选中后插入**本地化 token chip** 并显示原生灰色参数提示（`data-pm-dock-hint`），发送前把 token 回译成规范名（`/目标` → `/goal`）；无参数命令选中即执行并消费 token。
- 已知偏差：textarea 方案下 chip 的可见宽度被原始 token 的字符宽度约束（原生 chip 宽度参与排版），因此长路径/会话 mention 的 chip 与后续文字之间会出现原生没有的空白；命令/技能 token 的宽度与显示完全一致，无此问题。若要做到像素级一致，下一步需要把 composer 换成 contenteditable（原生就是 Lexical）。

验证：`pm.client.test.mjs` K47–K55（菜单分组/行结构/骨架/高亮/下钻/面包屑、chips 结构与样式、`mentionToken` 边界、`rankByName`、相对时间、本地化面与回译、en/zh 字典键一致），全套 21 个离线套件 1598 项检查全绿；线上 bundle rev `0d542b50a49c`；仓库 932334 字节、线上 932336 字节（loader 追加一个 `;` 行，去掉该行与 sourceMappingURL 后与仓库逐字节一致）。

## 11. 面板文案固定英文，不跟随 DSH 语言

现象（用户反馈）：mention 菜单/chip 的显示已经对齐，但整个面板显示英文，而 DSH 界面是中文。

根因：`dsh-client-locale` 的 `locale.getLocale()` 返回的是 **LocaleSnapshot 对象**（`{ active: 'zh', locales, revision }`），不是字符串。旧代码只接受 `typeof value === 'string'`，否则 `dictionary = en`，于是永远英文。测试桩把 `getLocale` 简化成 `() => 'zh'` / `() => 'en'` 字符串，掩盖了这个真实形状（K10/K13 等一直绿）。

修复第一版曾改走宿主绑定翻译器 `locale.bind(LOCALE_NS)`；第二次反馈暴露了新问题：界面上出现**一堆 i18n 资源索引**（如 `mention.section.add`）。原因是我们把命名空间注册到宿主后，`bind()` 的翻译在命名空间未注册（注册被拒/时序竞争）时会返回 key 本身——画面上就是裸 key。

修复（最终版）：
1. `translate()` **不再依赖 `bind()`**：每次调用读取宿主 locale 快照的 `active` 语言，直接选择本插件的本地 `en`/`zh` 字典；命名空间注册只作为「让框架座位看到我们的文案」的 best-effort，注册被拒也不影响渲染，绝不把 key 画到界面（K55j 覆盖）。
2. `activeLocaleOf()` 同时接受快照对象 `{ active }` 与旧式字符串 getter，这是「固定英文」的原始根因（`getLocale()` 返回对象，旧代码用 `typeof === 'string'` 判断）。
3. 新增 `useLocaleRefresh(ctx)`：在**状态栏 StatusDock** 与**全局面板 GlobalPanel** 里订阅 locale 快照，切换语言时 bump 一次渲染；单词表按调用读 active 语言，重渲染即可全量更新（mention 菜单下次打开也立即是新语言）。hooks 追加在既有 hook 之后，不改变原有槽位。
4. 激活时序仍兜底：`ctx.inject(['locale'])` 等迟到服务 + 组件挂载时重读（K55h/K55i）。

验证：K55d 用真实形状的 locale face（快照对象 + `bind`）断言 `mention.section.add === '添加'`、`mention.cmd.goal.label === '目标'`；K55e 在同一个模块里把 active 切到 `en` 后再次 `translate` 立即得到 `Add`/`Goal`（无需重新注册）；K55f 覆盖没有 `bind()` 的精简组合；K55g 断言两个组件都调用 `useLocaleRefresh` 且不依赖 `boundTranslate`；K55h/K55i 覆盖激活时序——apply 时 locale 服务尚未 provide，可选 `ctx.inject(['locale'])` 在服务出现后完成绑定，翻译从英文回退切到中文；K55j 覆盖注册被宿主拒绝的情形，断言仍渲染本地字典而不是 i18n key。client 591/591、21 套件 1598 项全绿（含 pm.pipeline 292/292、pm.journey 10/10）。

## 12. APPROVE 泳道永远是空的

现象（用户反馈）：三条泳道里 APPROVE 从来没有出现过卡片，看起来「没被用上」；但会话里偶尔确实会出现等待用户决定的审批/提问。

根因：DSH 的 `dsh-api-remotes` 在 Host 侧为 `approval/request` 与 `user-questions/request` 注册了一个**转发 waterfall 监听器**，把请求转发给浏览器，并在客户端回答后直接结算——**不再调用 `next()`**。Cordis 的 waterfall 语义是「外层先跑、不调 `next()` 内层就永远不跑」，而 PM 的 tracker 是在 profile 插件里更晚注册的，于是：
- tracker 永远收不到请求 → `tracker.list()` 历史为 0 → `dsh/agent.status.pending` 恒为空 → `lane` 永远不是 APPROVE；
- 同时 `dsh/approval` 对象列表也恒为空，面板上「待决决定」只能靠客户端自己的会话卡片展示。

证据：修复前 `/pm/monitor` 的 `metrics.approvals` 一直是 `{pending:0,history:0}`，而同一进程的 session 日志里有 91 条 `approval/asked`（说明请求确实发生过）。

修复：
1. tracker 的两个 waterfall 监听器改为 `{ prepend: true }`：先以 `next()` 把请求原样交给远端 answerer / 自动复核等既有答案者（保持它们的行为不变），再用 `Promise.race` 观察谁先结算；
2. `pm.lanes.test.mjs` 新增 L02c/L02d：先注册一个「转发后不再调 next」的假 answerer，断言 tracker 仍能拿到 pending 并结算（旧实现会直接失败）；
3. 工具 Tab 顶部新增 sticky 的**待决事项队列**（见 §5.5）：即使操作者没在看对应卡片，挂起的审批/提问也会置顶显示，可直接批准/拒绝/回答/聚焦卡片。
4. 多题提问显示「第 n/总数」进度与「还剩 N 题」，队列行支持键盘 Enter/Space 聚焦，待决计数 aria-live 播报（K58–K58e）。泳道头部的待决数改为「队列全局口径」（即使卡片被筛选/归档，计数仍对得上）并附最长等待时长；APPROVE 卡片活动带在挂起时显示「等待你的决定 · 时长」而不是上一条事件（K59/K59b/K57c）。
5. APPROVE 泳道补上空态语义：没有挂起决定时显示「当前没有待决事项」+ 最近 3 条已结算决定（结果、工具/问题、距决定时长），挂起块显示「已等待 {age}」；泳道不再是一列无法判断是否工作的空白（K57/K57b 覆盖）。

线上验证：重新加载插件后，用 `ask_user_question` 提了一个真实问题；`/pm/monitor` 的 `metrics.approvals` 变为 `{pending:1}`（挂起期），用户从面板决定后变为 `{pending:0, history:1}`，`dsh/approval` 对象记录 `kind=question,state=answered,decidedBy=pm,askedAt/decidedAt` 完整——即 APPROVE 链路（tracker → agent.status.pending → APPROVE 泳道 → 面板决策）已真实跑通。

## 13. v3 五阶段信息管道重构

2026-12-13 起，面板从「IDLE / RUN / APPROVE 三泳道」重构为「编排 / 执行 / 工具 / 验证 / 人工」五阶段信息管道，作为唯一主界面；共享聊天 dock 保留为唯一输入形态。

**对象模型**（`packages/host/src/providers/pipeline.js`，契约与实测差异见 `docs/pipeline-lanes.md`）：
- `dsh/pipeline/<root>`：每个 live 会话一条管道，`status.stages` 从 `hub.store` 的 session/agent/event/mcp/approval 快照派生（不新增状态机）；动作 assign/release/advance/provide/set_goal/set_budget/terminate/draft_artifact。
- `dsh/pipe/<root>`：阶段间单向消息环（上限 100），`send` + `deliver`（通过 agent.inject 投递，不唤醒）。
- `dsh/artifact/<root>:<art>`：版本化工件，`write` 生成 draft，`commit` 是 humanOnly R2，`discard` 后不可再操作。

**信息三级动作**：推进自身工作（advance → queue prompt）、向其他阶段提供信息（pipe.send / pipeline.provide / deliver）、回答外部提问（dsh/approval）。除此之外阶段之间没有通道。

**HUMAN 阶段与旧 APPROVE 修复的关系**：待决审批/提问仍由 `approvals.js` 追踪器投影为 `dsh/approval`；§12 的 waterfall `prepend` 修复继续生效，HUMAN 阶段按管道成员过滤展示 pending，历史决定保留在 tracker 历史中。

**线上验证**：
- kinds 列表新增 `dsh/pipeline`、`dsh/pipe`、`dsh/artifact`、`dsh/stage`（四类对象注册成功（当时共 32 类）；后续再增工作区任务板 `dsh/workspace_board`、`dsh/task_card`、`dsh/task_edge`，当前 `pm/status` kinds 共 35 类）；
- live Host 产出 11 条管道；当前根会话 ORCHESTRATE/EXECUTE/TOOLS = running、VALIDATE/HUMAN = idle（EXECUTE 自动收录 1 个子会话，TOOLS 4 条活动工具调用）；
- `call pm://dsh/pipe/<root> send from=EXECUTE to=ORCHESTRATE text=hello` 成功，`count:1, undelivered:1`；
- `pipe.send{deliver:true}` 一次调用完成记录+投递：目标阶段无 live 会话时返回 `delivered:0,undelivered:1`（消息保持未投递），目标阶段有 live 会话时注入并标记 delivered；
- `dsh/stage` 线上生效：`pm/status` kinds 35 类含 dsh/stage，`ls kind:dsh/stage` 返回 50 个对象（10 管道 × 5），`call pm://dsh/stage/<root>:EXECUTE set_contract ...` 委托成功并写回 pipeline 契约；
- Spawn-on-Advance 线上验证：`stage.recruit`（provider spawn、delivery caller）在空 EXECUTE 上派生 `f91e1d22…`，成员进入 EXECUTE running，`turnsUsed` 1、`lastAdvancedAt` 更新；
- 退役会话状态修复线上验证：子智能体结束后 `dsh/session.live=false` 而 `dsh/agent.lane=RUN`（Host 滞后），重载后 EXECUTE/VALIDATE 成员显示 `idle(retired)`、阶段聚合 idle，TOOLS 只剩 live 根会话的 bash 调用（ghost 工具消失）；
- 五阶段对象与 pipeline 快照线上一致：根会话 5 个 stage 对象的 state/count 与 `pipeline.status.stages` 一致，pipe `undelivered` 与消息 delivered 标记推导值一致（4 条消息/3 未投递）；
- `dsh/stage` 的 provide/verdict 线上生效：`call pm://dsh/stage/<root>:EXECUTE provide to=ORCHESTRATE text=stage-probe` 追加 EXECUTE→ORCHESTRATE 消息；对 EXECUTE 调用 `verdict verdict=pass` 返回 `INVALID_ARGUMENT`（仅 VALIDATE 可判定）；
- 只读归档线上未验证（live 无 terminated 管道；P111–P111d 离线覆盖）；
- 软暂停线上生效：`pause reason=live-probe` → `status.paused:true`、health `blocked`（reason "paused: live-probe"），`resume` 恢复；
- 管道健康判定线上生效：`status.health = {state:"ok", reasons:[]}`（预算耗尽/待决/终止时分别为 blocked/terminated，离线 P109–P109d 覆盖）；
- HUMAN 终端语义线上生效：`pipe.send to=HUMAN` 返回 `message.delivered:true` 且不增加 undelivered（实测）；`pipe.deliver{seq}` 与 MCP probe/restart 只有离线覆盖（live 无 MCP server）；
- 活动时钟 `lastAdvancedAt`/`lastMessageAt` 线上生效：无 advance 时 null，`pipe.send` 后 `lastMessageAt` 更新为消息时间；
- 预算策略 `set_budget onExceeded=terminate|block` 线上生效并写回 `status.budget.onExceeded`（实测 terminate→block 往返）；
- 验证门 `verdict` 守卫线上生效：VALIDATE 无会话时 `INVALID_ARGUMENT`（`send_back advance:true` 同样被守卫），`status.validation` 保持 null；
- 阶段契约 `set_contract` 线上生效并落盘：`status.contracts.EXECUTE = {output:"模块A", acceptance:"测试全绿"}`，状态文件同值；
- 运行时状态持久化：`set_goal live-persistence-probe` 后完整重载插件，`status.goal` 恢复；状态文件 `$DSH_HOME/programmatter/pipeline-state.json`（version 1、原子写、损坏/未来版本忽略、dispose flush）；
- 面板 bundle rev `0d542b50a49c`（仓库 932334 字节、线上 932336 字节；loader 追加一个 `;` 行，去掉该行与 sourceMappingURL 后与仓库逐字节一致），刷新后五泳道主界面可用。

**离线验证**：`pm.pipeline.test.mjs` 292/292、`pm.client.test.mjs` 591/591；全套 21/21 套件 1598 项绿。
