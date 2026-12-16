# 五阶段信息管道（Pipeline Lanes）

> 目标：把 ProgramMatter 的泳道从「按 DSH 表面运行态分三列」重塑为「按任务阶段分五列的信息管道」。
> 每个智能体只通过泳道管道通讯，且只能做三件事：**推进自己的工作**、**向其他智能体提供信息**、**回答外部提问**。
> 聊天气泡（共享 dock）保留为唯一输入形态；五泳道管道成为面板唯一主界面。

## 1. 五个阶段

| 阶段 | 泳道 | 职责 | 典型角色 |
| --- | --- | --- | --- |
| `ORCHESTRATE` | 编排 | 意图理解、任务拆解、路由分发、结果汇总、全局预算与终止条件；持有全局目标与摘要进度，不直接执行底层重工具 | Supervisor / Orchestrator / Planner |
| `EXECUTE` | 执行 | 聚焦单一领域的推理与内容/代码生产，可水平扩展为多条子泳道（多个会话） | Coder / Researcher / Writer |
| `TOOLS` | 工具 | 确定性外部交互（Shell、API、数据库、代码执行）、参数校验与异常封装；最小权限、超时与熔断，显式区分超时/部分失败/空结果 | MCP Server / Sandbox / Tool Runtime |
| `VALIDATE` | 验证 | 独立校验产出质量、安全合规与事实准确性，决定放行或打回 | 测试套件 / 规则引擎 / Critic Agent |
| `HUMAN` | 人工 | 高风险操作的人工审批挂起（HITL）、结构化工件归档、版本化状态写入；共享状态的最终提交权与审计日志 | 审批网关 / Artifact Store / State DB |

阶段顺序固定为 `ORCHESTRATE → EXECUTE → TOOLS → VALIDATE → HUMAN`；`ORCHESTRATE` 从任何阶段接收汇总信息，信息流允许任意两个不同阶段之间单向传递。

## 2. PM 对象模型

四个新 kind（`dsh/pipeline`、`dsh/stage`、`dsh/pipe`、`dsh/artifact`），全部由 Host 侧 `src/providers/pipeline.js` 提供（一个文件内导出四个 provider 工厂）。

### 2.1 `pm://dsh/pipeline/<rootSessionId>`

一个根会话（用户直接对话的会话）对应一个管道；`id` = 根 session id。`status`：

```json
{
  "rootSessionId": "session-…",
  "title": "…",
  "goal": "…",
  "budget": { "maxTurns": 0, "maxTokens": 0, "turnsUsed": 3, "tokensUsed": 0 },
  "terminated": false,
  "terminatedReason": null,
  "lastAdvancedAt": 1700000000000,
  "lastMessageAt": 1700000000000,
  "health": { "state": "ok|blocked|attention|terminated", "reasons": [] },
  "paused": false,
  "pausedReason": null,
  "createdAt": 1700000000000,
  "updatedAt": 1700000000000,
  "stages": {
    "ORCHESTRATE": { "state": "running", "sessions": [ { "sessionId": "…", "title": "…", "state": "running", "origin": "root" } ], "note": null },
    "EXECUTE":     { "state": "idle",    "sessions": [] , "note": null },
    "TOOLS":       { "state": "running", "sessions": [], "active": [ { "sessionId": "…", "toolName": "bash", "phase": "start", "at": 1700000000000 } ], "servers": [ { "id": "…", "label": "…", "state": "ready" } ], "note": null },
    "VALIDATE":    { "state": "idle",    "sessions": [] },
    "HUMAN":       { "state": "waiting", "pending": [ { "id": "apr-…", "kind": "tool", "session": "…", "toolName": "bash", "askedAt": "…" } ], "artifacts": [ { "id": "art-…", "title": "…", "version": 2, "state": "draft" } ] }
  }
}
```

状态推导（`list(hub)` 中从 `hub.store` 读取已对账的 DSH 对象，不新增轮询）：

- 会话归属：`ORCHESTRATE` 默认根会话（可 `assign` 替换）；`EXECUTE`/`VALIDATE` 默认空，由 `assign` 加入；未显式分配时，`EXECUTE` 自动收录 `dsh/agent` 中 `status.origin === 'subagent'` 且 `status.parentSessionId === rootSessionId` 的子代理。
- 每个会话的 `state`：`pending` 非空 → `waiting`；否则 `dsh/agent.status.lane === 'RUN'` → `running`；否则 `idle`；`lanes` 缺失（冷会话）→ `cold`。
- 阶段 `state`：任一成员会话为 `waiting` → `waiting`；否则任一 `running` → `running`；否则全员 `idle`/冷 → `idle`；`terminated` → `done`。
- `TOOLS.active`：来自 `dsh/event` 环形里 `status.name === 'tools/execute'` 且 `status.facts.sessionId` 属于本管道的、`phase === 'start'` 的最近 8 条；`servers` 来自 `dsh/mcp`（取 `status.state`/`label`）。
- `HUMAN.pending`：`dsh/approval` 中 `state === 'pending'` 且 `session` 属于本管道的条目；`artifacts` 来自 artifact provider 的注册表。
- 管道存在性：`list(hub)` 为 `hub.store` 中每个 live `dsh/session` 都产出一个 pipeline 对象（冷会话不产出），保证打开面板即见。

动作（`actionSpecs`，全部面板/console 可用）：

| action | risk | 语义 |
| --- | --- | --- |
| `assign` | R1 | `{ stage: 'ORCHESTRATE'\|'EXECUTE'\|'VALIDATE', sessionId }`：把会话加入阶段；`ORCHESTRATE` 为替换；`EXECUTE`/`VALIDATE` 追加去重。校验 stage 必须是这三个可分配阶段（`TOOLS`/`HUMAN` 是派生阶段，拒绝 `INVALID_ARGUMENT`） |
| `release` | R1 | `{ stage, sessionId }`：移出阶段；不允许移除 `ORCHESTRATE` 的根会话（`INVALID_ARGUMENT`） |
| `advance` | R2 | `{ stage, text? }`：推进该阶段的工作——对阶段内每个 live 会话用 Host session controller `prompt`（`mode: 'queue'`）发一条文本；无文本时发默认推进语。返回 `{ advanced: [sessionId…] }`；阶段无会话 → `INVALID_ARGUMENT`；管道已终止 → `CONFLICT` |
| `provide` | R1 | `{ from?, to, text }`：等价的管道消息入口（内部调用 pipe provider 的 `send`），便于「提供信息」单独授权；返回 `{ message }` |
| `set_goal` | R1 | `{ text }`：设置全局目标文本 |
| `set_contract` | R1 | `{ stage, input?, output?, readTools?, writeTools?, acceptance?, clear? }`：设置/清除阶段契约；非空字段会以 `[stage contract]` 追加到该阶段每次 `advance` 的 prompt。`readTools`/`writeTools` 是工具读写权限（去重工具名数组，也接受逗号分隔字符串；每个最多 24 个、单项 ≤64 字符） |
| `verdict` | R1 | `{ verdict: 'pass' \| 'send_back', note?, advance? }`：验证门判定。要求 VALIDATE 阶段有会话；pass 发 `VALIDATE→HUMAN` 管道消息并记录 `status.validation`（round 不变），send_back 发 `VALIDATE→EXECUTE` 并把 round+1；`advance:true` 时 send_back 在同一次调用内尽力推进 EXECUTE（预算闸门拒绝则降级为 warning，判定仍留痕）；终止后 `CONFLICT` |
| `set_budget` | R1 | `{ maxTurns?, maxTokens?, onExceeded? }`：设置预算（≥0 整数）与超限策略：`block`（默认，拒绝 advance）或 `terminate`（第一次超限即终止管道，原因记为 `turn budget exhausted` / `token budget exhausted`） |
| `terminate` | R1 | `{ reason? }`：置 `terminated=true`，之后 `advance`/`provide` 返回 `CONFLICT`；幂等 |
| `recruit` | R2 | `{ stage, instruction?, force?, provider? }`：Spawn-on-Advance——阶段没有 live 成员时，用 `ctx.subagents.startActivation`（provider `spawn`，parent=根 Agent，delivery `caller`）派生新子智能体并钉到该阶段；prompt = 阶段契约 + 未读阶段消息 + instruction；EXECUTE/VALIDATE 可用，ORCHESTRATE 拒绝；预算/暂停/终止闸门同样生效 |
| `pause` | R1 | `{ reason? }`：软暂停——`advance` 返回 `CONFLICT`（`details.paused:true`），不终止也不丢状态；幂等（`alreadyPaused`）；已终止管道拒绝 |
| `resume` | R1 | `{}`：解除暂停（`wasPaused` 表示是否真的暂停过） |

`describe`：`reconcile: 'observe'`，字段为 `status.*`，`lifecycle: { states: ['ready','busy'] }`（`terminated` 或任一会话 waiting → `busy`），`meta.lifecycle` 同步。

### 2.2 `pm://dsh/pipe/<rootSessionId>`

管道消息环（每个根会话一个，最多 100 条，先进先出）。`status`：

```json
{
  "rootSessionId": "session-…",
  "count": 2,
  "undelivered": 1,
  "messages": [
    { "seq": 1, "from": "EXECUTE", "to": "ORCHESTRATE", "kind": "info", "text": "完成模块 A，接口如下…", "at": 1700000000000, "delivered": true, "deliveredAt": 1700000001000 }
  ]
}
```

- `from`/`to` 必须是五个阶段的合法值且二者不同（`INVALID_ARGUMENT`）；`text` 非空、≤ 8000 字符。
- 动作：`deliver` 支持 `{ seq? }` 只投递指定环序号的消息（默认投递全部未投递）；
- 动作：`send` R1 `{ from, to, text, deliver? }` 追加消息（默认 `delivered: false`）；`deliver: true` 时**同一次调用**内把刚追加的消息通过 `agents.get(targetSessionIds)` 的 `inject`（不唤醒）注入目标阶段会话并返回 `{ delivered, undelivered }`（目标阶段无 live 会话时 `delivered:0`、消息保持未投递；agents 服务缺失时消息仍记录并带 warning）。`deliver` R1 `{}` 仍可手动清空整个环。
- 消息里的 `seq` 从 1 单调递增，环溢出后 `count` 仍为环内条数。
- **HUMAN 是终端阶段**：发往 `to: HUMAN` 的消息在追加时即视为已投递（`delivered:true`，接收者是阅读管道的人类操作者），不会长期占用未投递计数。

### 2.3 `pm://dsh/artifact/<rootSessionId>:<artifactId>`

结构化工件 + 版本化状态（人工阶段最终提交权）。`status`：

```json
{ "id": "art-…", "rootSessionId": "session-…", "title": "设计稿", "version": 1,
  "state": "draft", "content": "…", "preview": "…", "createdAt": 0, "updatedAt": 0,
  "history": [ { "version": 1, "state": "draft", "at": 0, "by": "…" } ] }
```

- `list(hub)` 返回所有管道下的工件；`get` 按 `<root>:<id>` 取。
- 动作：`write` R1 `{ title?, content, note? }` 覆盖为新的 draft 版本（`version+1`）；`commit` R2 **humanOnly** `{ note? }` 把当前版本置为 `committed`（追加 history、`committedBy: 'human'`）；`discard` R1。
- 创建：pipeline provider 的 `draft_artifact` R1 `{ title, content? }` → `{ artifact: { id, version } }`。
- 只读工件（`committed`）再 `write` 返回 `CONFLICT`；已 `discard` 的再操作返回 `NOT_FOUND`。

### 2.4 `pm://dsh/stage/<rootSessionId>:<STAGE>`

单阶段对象（每个管道 × 5 个阶段各一个），让「泳道」本身也是可寻址、可动作的 Matter。`status`：

```json
{ "rootSessionId": "session-…", "stage": "EXECUTE", "state": "running|idle|waiting|cold|done",
  "count": 1, "sessions": [ { "sessionId": "…", "title": "…", "state": "running", "live": true } ],
  "assignable": true, "contract": { "output": "模块A", "readTools": ["read", "search"], "writeTools": ["edit"], "acceptance": "测试全绿" },
  "verdict": null, "hint": null, "pipelineHealth": "ok", "pipelineTerminated": false }
```

- `list` 返回所有管道的 5×N 个阶段；`get` 按 `<root>:<STAGE>` 取；`TOOLS`/`HUMAN` 的 `assignable:false`，`contract:null`；`VALIDATE` 的 `verdict` 是最近判定。
- 动作：`assign` R1 `{ sessionId }`、`release` R1 `{ sessionId }`、`advance` R2 `{}`、`set_contract` R1 `{ input?, output?, readTools?, writeTools?, acceptance?, clear? }`（委托 pipeline，阶段由对象固定）；`provide` R1 `{ to, text, deliver? }`（委托 pipe.send，**from 固定为本对象阶段**，deliver:true 立即注入目标阶段）；`verdict` R1 `{ verdict, note?, advance? }` 仅 VALIDATE 对象可用，其余阶段返回 `INVALID_ARGUMENT`。只读归档/暂停/预算等规则与 pipeline 动作一致。
- 三件事的 stage 映射：推进工作 = `advance`；向其他阶段提供信息 = `provide`（pipe 消息）；回答外部提问 = `dsh/approval`（humanOnly），因此「智能体只能做三件事」在对象层面闭合。
- URI 中的冒号在 console/HTTP 下按需 URL 编码，与 artifact 的 `<root>:<id>` 约定一致。

## 3. 客户端界面（唯一主界面）

面板不再有 Tab 栏：主界面即五泳道管道视图。顶部四层压成 **1 条紧凑顶栏（约 40px）+ 1 条单行信息管道通知（约 30px）+ 28px 走廊**；其余按职责分流到左侧导航抽屉、右侧四模式抽屉与右上 ⚙ 偏好层，五条泳道拿回首屏绝大部分高度。

- **四空间分流**：① 主舞台只留顶栏/通知条/走廊/五列；② 左侧 `data-pm-nav-panel`（`☰` 触发）升级为 **Command Switcher**：顶部自动聚焦搜索框（标题/短 ID/工作区实时过滤 + `↑/↓` 移动、`Enter` 切换、`Esc` 关闭）、紧凑 `rounded-md` 工作区标签（选中柔和高亮、running/waiting 工作区亮 5px 状态点）、左对齐无框 36px 管道行（`rounded-lg`、hover 浅灰、选中微亮底 + 行最左 3px 圆角指示条；7px 状态灯 running 蓝脉冲 / waiting 琥珀 / paused 灰 / idle 空心点；左标题截断、右侧仅全部工作区视图显示工作区微标 + 弱灰等宽短 ID），列表按「活跃与待处理（running / waiting / 有未投递 / paused）」/「空闲会话」自动分组排序、archived 独立成组，列表区 `max-height:360px` 内部滚动；纯截断 UUID 标题（如 `7c69dcf2`）与短 ID 并排时清洗为 `未命名会话`；原顶部工作区/会话两行整体迁入；③ 右侧统一抽屉 520px 按入口切换 `session / budget / config / pipe`；④ 右上 `⚙`：加权宽/等宽、动效完整/精简、筛选入口、关闭面板与二次确认的「终止归档」，与常驻 `急停` 分离防误触。
- **紧凑顶栏**：左 `☰ 工作区 / 管道 #短ID ▾` 触发按钮（工作区弱灰小字、主标题加粗亮白、短 ID 弱灰等宽、箭头前固定 8px 间距）+ 目标单行编辑；中 `data-pm-budget-capsule` 一枚胶囊（金额/未定价 · 百分比 + 微型进度条，title 含完整分项，点击开预算账本）；右 health、巡航、暂停、急停、配置、⚙。原行内预算串、模型策略表单、管道选择器、任务条均移出主舞台。
- **信息管道通知条**：`data-pm-pipe-notice` 单行显示条数/未投递徽标/最新消息截断摘要 + 一键投递 + `全部 M ▾`；点击打开 `pipe` 抽屉，不再向下挤压泳道。下方始终保留独立 28px `data-pm-bus-channel`。

- **暂停/恢复**：工具栏菜单里有「暂停/恢复」项（`pause {reason:"panel"}` / `resume`）；暂停时管道头显示 `paused` 徽标（title=原因），health 变为 `blocked`，`advance` 被拒绝但状态全部保留。
- **管道头**：目标与预算均为行内可点编辑（点击目标文字/预算 chip 即编辑，不再有独立铅笔按钮）；**预算按单位拆分**：`回合 used/max`、`tok used/max`、`calls used/max` 分别标注，进度条取三者中最高占比并分档染色（<70% 品牌色、70–90% 琥珀、≥90% 红）；**健康徽标**（`health.state`：ok / blocked[待决或预算耗尽] / attention[阶段 waiting] / terminated，reasons 作为 title）、`暂停/恢复` 与红字 `终止归档`（二次确认）直接放在健康徽标旁，不必进菜单。
- **阶段流动计数**：每列头部显示该阶段的 `in N` / `out N`（按管道消息 from/to 统计），无消息的阶段不显示；阶段计数 chip 的 tooltip 列出该阶段成员会话标题；
- **待决警示**：HUMAN 列有待决审批时整列带琥珀呼吸边框（`data-pm-lane-alert` + `pmv2-lane-alert`），空闲即恢复；卡片 dot 另有 APPROVE 状态琥珀脉冲（`pmv2-dot-waiting`）。
- **编排卡**：ORCHESTRATE 根卡内嵌「最近推进 {age}」（`data-pm-stage-last-advance`），列头不再单独占行。
- **工件 Markdown 预览**：展开工件时，含标题/列表/代码块的正文轻量渲染为块（`data-pm-preview-heading|li|code`，容器 `data-pm-artifact-preview-md="1"`）；纯文本保持原样与 240 字截断。
- **表头信息重排**：角色说明收进阶段名 tooltip（`data-pm-stage-hint`），右侧让位给成员状态细分（`1 run · 1 idle`，`data-pm-stage-members`）与本列未投递角标（`data-pm-stage-undelivered`，点击一键投递）；
- **单一入口**：契约编辑器只从常驻契约条进入（不再有独立「阶段契约」按钮）；暂停/终止只保留管道头按钮（工具栏菜单不再重复）。
- **主次动作**：`推进` 是主按钮（固定高对比配色 `rgb(37,99,235)` + 白字，避免主题 brand 为浅色时白底白字）（`data-pm-stage-advance`，显示可推进人数 `Advance (N)`，禁用时 title 说明原因），；操作栏只保留 `推进` 与 `提供信息`，成员增删收进成员区头部（`成员 · N` + `+ 分配` / `+ 派新`，`data-pm-member-head`），空态只保留说明文案，不再重复分配按钮；TOOLS 列不再提供「提供信息」；
- **空态可操作**：空阶段是虚线槽 + `+ 分配` 按钮；无契约的可分配阶段显示虚线 `+ 添加阶段契约`（点击直接开编辑器），有契约则常驻 1–2 行摘要；
- **验证门禁条**：VALIDATE 列的 `data-pm-stage-gate` 固定在**列底部**（契约条→成员区→输出裁决的阅读流，和编排/执行的契约/成员区水平对齐）；Round、最近判定、暗色 toggle「打回后自动推进」、绿描边放行 / 琥珀描边打回；打回按 toggle 决定 `advance/recruit`；
- **右侧统一抽屉（四模式）**：`session` 点成员卡；`budget` 点顶栏预算胶囊（完整回合/fresh/cacheRead/cacheWrite/calls/cost/legacy/pressure 分项 + 分阶段/分模型 + 上限编辑）；`config` 点顶栏配置或阶段契约条（顶部当前生效配置摘要与冻结徽章「未冻结/启动冻结/已锁定」；目标；ORCHESTRATE/EXECUTE/VALIDATE 三个阶段 Tab 的单面板契约编辑与摘要；模型路由策略；VALIDATE 只读预设；剧本预设悬停/点选预览）；`pipe` 点通知条/全部（完整消息环、仅未投递筛选、单条/批量投递、手工发送、分阶段收发统计）。各模式共用 520px 骨架，切换目标只替换 body，Esc/✕ 关闭。会话模式：内容为**真实 transcript**：`user/assistant` 文本、`reasoning`（折叠）、工具调用原始入参、工具结果原文，以及顶部状态/模型/目录/分项用量。首次加载最近 40 行，顶部「加载更早」用 `before=<firstSeq>` 分页；transcript 通过独立 `session.transcript` 只读调用按需拉取，**不进入 2s 主轮询**；仅 running 会话在抽屉打开时每 4s 轻量增量合并（按 `seq:type` 去重）。活跃会话保留排队输入框与「打开完整会话」入口（`data-pm-inspector-full` → workspace.openSession）；`live:false` 退役子会话显示「只读回放」横幅、禁用输入，并从持久化 session log 读取完整历史。`Esc`/关闭按钮收起。工件与工具检视仍复用同一抽屉（`artifact`/`tool`），工具入参仍按事件桥脱敏说明。
- **管道剧本（Playbooks）**：目标与契约都为空时，管道头出现 `模板初始化`（`data-pm-pipeline-template`）→ 菜单三选一（功能开发 / 缺陷排查与修复 / 调研与文档，`data-pm-template`），一次写入目标、EXECUTE/VALIDATE 契约、回合预算和 VALIDATE 只读 preset。
- **一键接力 `送去验证`**：EXECUTE 有 live 成员且 VALIDATE 无 live 成员时，EXECUTE 操作栏出现 `data-pm-stage-relay=VALIDATE`，一次完成：记录并投递 EXECUTE→VALIDATE 交接消息、必要时 recruit 只读验证体、推进 VALIDATE。
- **末轮摘要回执**：每次 turn 结束，成员卡多一行 `data-pm-card-digest`（`N 次调用 · X tok · 时间` + 末条 assistant 文本摘要）；回执随 `meters` 持久化，重启后冷会话也能显示。
- **只显示顶层管道**：pipeline/stage 对象只为顶层会话派生，子智能体只作为 EXECUTE/VALIDATE 成员出现，不再污染管道选择器（`isTopLevelSession`）。
- **成员卡可观测化**：卡头状态灯 + 标题 + hover 操作（`data-pm-card-inspect` 在 dock 打开、`data-pm-card-remove` 移出阶段），第二行显示 `状态 · tokens · calls`（`data-pm-card-stats=live|retired`），退役成员整卡压暗并标 `已结束`；卡片状态：live 成员为实线卡，退役成员（`live:false`）为虚线暗卡（`data-pm-card-retired`），明确不可推进；
- **编排活动**：ORCHESTRATE 列显示 `last advance {age}`（来自 `status.lastAdvancedAt`，null 不显示）；
- **Spawn-on-Advance（闭环续推）**：`stage.recruit` 或 `verdict{send_back, advance:true, recruit:true}` 在 EXECUTE 没有 live 成员时派生接替执行体（契约+未读打回消息自动进 prompt）；派新成功计入 `turnsUsed`，新成员自动 assign 到该阶段；空阶段列会显示「派新成员」按钮。
- **面板动作寻址**：阶段作用域的动作全部发往 `pm://dsh/stage/<root>:<STAGE>`——assign/release `{sessionId}`、advance `{}`、set_contract `{input?,output?,readTools?,writeTools?,acceptance?,clear?}`、provide `{to,text,deliver?}`（from 固定为该 stage）、VALIDATE 的 verdict `{verdict,note?,advance?}`；pipeline URI 只保留 goal/budget/terminate/pause/resume/draft_artifact 等管道级动作。
- **线上一致性**：根会话 5 个 stage 对象与 pipeline 快照的 state/count 完全一致，pipe undelivered 与消息标记一致（2026-12 实测）；
- **端到端离线旅程**：`tests/pm.journey.test.mjs` 只用 PM verbs 走完 goal/契约 → stage.assign → stage.advance（契约注入）→ stage.provide（投递）→ send_back+nudge → artifact draft/write/commit(humanVerified) → pass → terminate/只读归档。
- **工具列按需展开**：无服务且无运行中调用时收敛为单行 `data-pm-tool-empty`/`data-pm-tool-collapsed`；一旦有接入服务或活跃调用，展开「MCP/Sandbox 服务」`data-pm-tool-zone=servers` + 「活跃调用」`active` + 「最近」`history`。TOOLS 列头标 `共享`（`data-pm-lane-flow=shared`），其余四列带 `›` 流转标记，避免误读为交接阶段；server 行带「探测」「重启」按钮，分别调用 `pm://dsh/mcp/<id>` 的 `probe` / `restart`；没有 id 的 server 只读。
- **只读归档**：terminated 管道进入只读模式——assign/release/set_goal/set_budget/set_contract/draft_artifact/artifact write+commit+discard/pause 全部返回 `CONFLICT`（`read-only archive`），面板里契约 chip 与工件提交按钮也相应禁用；读取与 pipe 审计消息仍可用。
- **左侧导航切换器（Command Switcher）**：`data-pm-nav-toggle` 打开 `data-pm-nav-panel`；顶部 `data-pm-nav-search` 自动聚焦搜索框 + `data-pm-nav-workspaces` 紧凑工作区标签 + `data-pm-nav-list`（`max-height:360px` 内部滚动，`data-pm-nav-group=active|idle|archived` 分组，行 `data-pm-nav-row` 带 `data-pm-nav-state` / `data-pm-nav-title` / `data-pm-nav-short-id` / `data-pm-nav-workspace-badge` / `data-pm-nav-undelivered`）；行仍带 `data-pm-nav-pipeline`、`data-pm-session-capsule` / `-tail`（#6位尾号）；active 行有绝对定位 3px 指示条（不改行内左边距，选中/未选中文字对齐），无 `pmv2-session-capsule` 圆药丸外框；纯 UUID 标题清洗为 `未命名会话`；管道仅从顶层会话派生，子智能体会话不进入；空管道时提供剧本 `data-pm-template`；无匹配显示 `data-pm-nav-empty`。DSH shell 顶栏 UUID 在多标签时也套用同一语义短名/短 ID 与滚动遮罩。
- **总线走廊严格几何**：信息管道与五列之间保留 28px `data-pm-bus-channel`。所有跨非相邻列的路由只经该走廊：端口→列缝竖线→走廊内水平线（track 间距 5px，Y 严格 clamp 在 corridor top/bottom 内）→目标列缝竖线→端口；空闲且无 hover/瞬态事件时 SVG 连线数为 0；X-Ray 最多点亮 lineage + 当前 running 工具 2 条。**反向相邻连线（VALIDATE→TOOLS）**：工具行不再写死左锚点，按调用方与工具列的横向相对位置动态取边——调用方在左（ORCHESTRATE/EXECUTE→TOOLS）用 `card.right ↔ tool.left`，调用方在右（VALIDATE→TOOLS）用 `card.left ↔ tool.right`（`data-pm-tool-port-left`/`data-pm-tool-port-right` 同时暴露，`data-port-key=tool-left|right:<sid>:<tool>`）；相邻 S 曲线控制点水平偏移 `dx=abs(x2-x1)*0.5`，两端控制点再 clamp 到列缝 `[minEdge+0.5, maxEdge-0.5]`，曲线 X 严格落在两列缝内，绝不进入卡片。
- **卡片标题/状态胶囊**：标题 `flex:1 1 auto + min-width:0 + ellipsis`，右侧状态为 `flex:0 0 auto` 的独立胶囊（最大 96px），避免“标题 + · idle”硬切汉字；1280–1920px 下不裁切正文。
- **按工作区切分**：工作区标签页收进左侧导航（`data-pm-workspace-tabs`），主舞台不占行；标签为紧凑 `rounded-md` 小标签，选中态用柔和高亮底（非表面硬白框），有 running/waiting 管道的工作区标签亮 5px 状态点（`data-pm-workspace-activity`，running 蓝脉冲 / waiting 琥珀）。管道选择器不再重复工作区前缀（由管道头 workspace chip 承担）。管道状态带 `workspaceId/workspaceTitle/workspacePath/workspaceOrder`（根会话的 workspace 归属；session 无归属时回退到 workspace 行的 `sessionIds`）。面板顶部有工作区标签页（`data-pm-workspace-tabs`，含「全部工作区」）：选中某工作区后，管道选择器只列该工作区的管道、泳道只显示该工作区管道、新建会话会落到该工作区；管道头显示工作区 chip（`data-pm-workspace-chip`，title 为路径）。只有全部管道属于同一工作区时不显示标签页。
- **管道选择器分组与键盘**：多个管道时自动分为「活跃与待处理」（running / waiting / paused / 有未投递，按 running→waiting→paused→undelivered 排序）、「空闲会话」与「archived」（terminated）三组；默认优先当前屏上或第一个进行中的管道，避免落到已终止管道；「全部工作区」模式下每行右侧显示工作区微标，工作区筛选后隐藏微标；搜索按标题/短 ID/工作区实时过滤；`↑/↓` 移动 `data-pm-nav-cursor` 行、`Enter` 切换、`Esc` 关闭并清空搜索。
- **五列泳道**（固定顺序；每列是通高轨道容器 `data-pm-lane-surface`：底色/边框/圆角/min-height；宽屏用非对称宽度 `0.9 / 1.3 / 1 / 1 / 1.2 fr`，窄面板下容器横向滚动而不是把五列压成细条）：
  - 编排：根会话卡片（或分配的编排会话），可直接在 dock 里聊天；
  - 执行：多个执行会话卡片，支持分配/移出；
  - 工具：活动工具调用（session/toolName/phase/age）与 MCP server 列表；
  - 验证：验证会话卡片，显示放行/打回状态；
  - 人工：待决审批队列（复用现有决策队列）与工件列表（版本/状态）。
- **管道条**：主舞台只有单行通知；完整 `发送`（`data-pm-pipe-send`）、逐条/批量投递、未投递筛选与各阶段 in/out 统计都在右侧 `pipe` 抽屉（`data-pm-pipe-stats`，原泳道头的 `data-pm-stage-in/out` 已迁走）。每列卡片只允许三种动作：推进工作（`advance`）、提供信息（`send`）、回答外部提问（审批/提问）。
- **共享 dock 保留**：聚焦任意会话卡片后浮出聊天栏，输入仍然是消息/命令 + mention；dock 的更多菜单新增「推进」「提供信息」「移出阶段」；`提供信息` 打开目标阶段选择 + 文本 +「立即投递」勾选（默认勾选：单次 `send{deliver:true}` 完成记录+注入；取消勾选只记录）。
- **阶段契约编辑器**：每个可分配阶段头下有常驻契约摘要（`data-pm-stage-contract-summary`），点击进入配置抽屉的对应阶段 Tab；`renderContractForm` 支持 input/output/readTools/writeTools/acceptance（`data-pm-contract-input|output|readTools|writeTools|acceptance`），保存走 `set_contract`，工具权限仅非空或原值非空时提交为数组；清除为两步确认（`data-pm-contract-clear` → `-clear-confirm`），确认后可在撤销条恢复。
- **配置弹窗层级与交互**：抽屉顶部 `data-pm-config-summary` 汇总目标/模板/模型冻结要求/契约数/VALIDATE 预设，并显示 `data-pm-freeze-badge=unfrozen|launch-frozen|locked`（未冻结/启动冻结/已锁定）；阶段 Tab `data-pm-config-stage=ORCHESTRATE|EXECUTE|VALIDATE`（`data-pm-config-stage-state=active|inactive`）合并原阶段胶囊与三条宽幅「+ 添加阶段契约」行，当前 Tab 的 `data-pm-config-contract-panel` 内显示摘要或编辑；模型策略表单显示 `data-pm-model-policy-editing`「当前编辑：阶段 (STAGE)」、目录三列 `route/caps/eligibility` 对齐、行点击回填 provider/model 并显示「已填入待保存」、`data-pm-model-policy-apply-all` 应用到全部阶段；目标为空或 model_id 缺失时禁用保存/应用全部；清除按钮弱化并二次确认（`data-pm-contract-clear-confirm`/`data-pm-config-preset-clear-confirm`/`data-pm-model-policy-clear-confirm`），确认后可经 `data-pm-undo` 恢复；模板预设按钮 `data-pm-template-preset` 悬停/点选先出 `data-pm-template-preview` 字段预览再应用。
- **验证闸门**：VALIDATE 阶段有会话时显示「放行」（`pipeline.verdict{verdict:pass}`）与「打回」（单次 `pipeline.verdict{verdict:send_back, advance:true}`）；已记录的判定显示为「验证结果: 放行 / 已打回 · 第 N 轮」。
- **契约 chip**：阶段契约摘要（output/acceptance）本身可点击/键盘打开契约编辑器，不用先找「契约」按钮。
- **dock 阶段感知**：聚焦某阶段卡片时，dock 动作行显示该阶段的彩色 chip，title 为该阶段契约摘要。
- **人工列收敛**：删除顶部重复 summary；`待决 === 0` 时只保留单行弱灰 `data-pm-human-collapsed` 条，`>0` 时展开 `data-pm-human-zone=pending` 并触发琥珀呼吸警示；工件区 `data-pm-human-zone=artifacts` 不变。
- **工件版本历史**：点击工件行展开 `data-pm-artifact-history`（先显示内容预览 `data-pm-artifact-preview`，超长截断；再列 v1…vN 的 state/by/note/时间），再点收起；没有 history 的工件不可展开，行内按钮（编辑/提交）不会触发展开。
- **管道条空态**：无消息时压成单行（`data-pm-pipe-empty`，36px 内），有消息时每条为带投递状态色边的胶囊；
- **管道条展开**：默认只显示最近 5 条；消息超过 5 条时头部出现「全部 N / 最近」切换（`data-pm-pipe-expand`，展开后整环在 180px 高的滚动列表里），便于审计。
- **管道条交互**：点击消息会把目标阶段的首个会话聚焦到 dock（无会话则 inert）；每条未投递消息带「投递」按钮（`deliver{seq}`），已投递显示 ✓。
- **工件表单**：HUMAN 阶段「新建工件」打开标题/内容表单 → `pipeline.draft_artifact`；draft 行的「编辑」回填当前 `title/content` → `artifact.write`；`commit` 仍为 humanOnly。
- **次级界面**：执行记录 / 控制台 / 概览收进工具栏菜单，以覆盖层抽屉打开，不再是主界面的 Tab。
- 数据来源：`list kind=dsh/pipeline`、`list kind=dsh/stage`、`list kind=dsh/pipe`、`list kind=dsh/artifact`、`list kind=dsh/approval`、`list kind=dsh/agent`、`list kind=dsh/event`，全部为读动词；写动作走 `/pm-rpc` 的 `pm/verb invoke`。
- **stage 对象优先**：面板有五列状态/计数/契约/判定的权威来源是 `dsh/stage` 对象（`lanes.stages`）；对象缺失时回退到 pipeline 快照。
- **存活权威**：成员状态以 `dsh/session.status.live` 为准——子智能体回合结束后 Host 的 `dsh/agent.lane` 可能仍停在 `RUN`（滞后），此时成员按 `idle` 处理（`sessions[i].live:false`，卡片 dot 显示灰点），阶段聚合不再卡在 running；TOOLS 列只把 **live 会话**的进行中工具调用算作活动，退役会话的「只有 start」事件不再显示为 ghost 工具。

### 客户端 data 属性（供离线测试断言）

`data-pm-pipeline`、`data-pm-pipeline-goal`、`data-pm-pipeline-budget`、`data-pm-pipeline-terminated`、`data-pm-stage`（值 = 五个阶段之一）、`data-pm-stage-state`、`data-pm-stage-count`、`data-pm-stage-card`、`data-pm-stage-assign`、`data-pm-stage-release`、`data-pm-stage-advance`、`data-pm-stage-provide`（移出阶段在共享 dock 的更多菜单里，属性 `data-pm-dock-stage-action=release`）、`data-pm-pipe`、`data-pm-pipe-message`、`data-pm-pipe-from`、`data-pm-pipe-to`、`data-pm-pipe-count`、`data-pm-pipe-undelivered`、`data-pm-human-pending`、`data-pm-human-artifact`、`data-pm-artifact-state`、`data-pm-artifact-version`、`data-pm-tool-active`、`data-pm-tool-server`、`data-pm-drawer`（次级界面覆盖层）、`data-pm-session-capsules`/`data-pm-session-capsule`/`data-pm-session-capsule-tail`、`data-pm-inspector-transcript`/`data-pm-transcript-row`/`data-pm-transcript-kind`、`data-pm-inspector-readonly`/`data-pm-inspector-readonly-banner`、`data-pm-inspector-older`、`data-pm-inspector-refresh`。
- **Host 契约核查（0.2.2-rc.5）**：`ctx.subagents.startActivation` 支持 `name`（parent 下唯一的模型可见 slug，≤32）与 `label`（会话持久短标签），但没有任意 `title/sessionTitle` 启动参数；会话标题由 `SessionTitleService` 从 `user/message` 自动生成/回退，subagent-origin 不参与 LLM 首提示词生成，但 fallback 与显式 `rename(session,title)` 可用。因此 PM recruit 同时传 `name=pm-<stage>-<root6>-<seq>`、`label=displayName`，并在 spawn 成功后调用 `SessionTitleService.rename(childSession, displayName)` 锁定标题；`memberMeta` 始终是权威兜底。`delivery:'caller'` 不把完整子会话结果注入父模型，但返回 `activation.result: Promise<{output,stopReason}>`，子会话仍由 sessionPersistence 落盘可冷读；PM 在 result resolve 后持久化 `memberMeta.deliverySummary`、写一条 `[交付摘要]` pipe 回执，并向根会话发 1 行 `[子会话交付]` 交接通知（不当作 advance）。
- **一键启动与续派（不是静默禁用）**：`pipeline.launch` 是 R2 原子复合动作，默认 `mode:'orchestrate'`：preflight（terminated/paused/四档预算/根会话 live/非审批等待）通过后，先写 goal、仅填补空白的 EXECUTE/VALIDATE 模板契约、记录 `goalDispatchedAt`，再向 ORCHESTRATE 根会话下发含目标/契约/角色的结构化启动指令；绝不直接 recruit，也不额外 advance。`mode:'direct'` 才直接 recruit 一次 EXECUTE（`instruction=goal`），且 recruit 后**不再 advance**。模板固定为 `coding / frontend(requires vision) / research`，不覆写自定义契约；状态成功后 `persistNow` 立即落盘。空 EXECUTE 主舞台只显示单行启动条 `[模板] [目标] [启动流水线（编排拆解）] [▾ 直派执行]`，不再在列内叠第二块黄警告；全退役 EXECUTE 不显示启动条，列内主按钮为 `+ 续派执行体`，自动把当前契约 + 未投递消息带入，并在 spawn 成功后才标记投递、绝不追加 advance。
- **Agent 语义命名（后端治本 + 前端兜底）**：`recruit` 的初始 prompt 改为「实际任务指令首行 → 阶段契约/未读消息 → `[stage role] You are the …`」；Host 自动命名器不再把固定角色模板当标题。每个成员在 `pipeline-state.json` 固化轻量 `memberMeta{displayName, role, lineage, modelRoute, spawnSeq, round, deliverySummary, at}` 与 `spawnSeq` 计数，服务重启/子会话转冷后仍可读。自动名规则：显式 `title`/`displayName`（≤16 字）优先；有指令时 `前端/编码/美术/执行体 · <任务摘要>`；无指令时 `执行体 #N · role` 或 `只读验收 · R<round>`；send_back 续派自动生成 `编码 · 按R1返修 (R2)`（轮次递增、≤16 字）。前端渲染前用 `sanitizeAgentTitle` 清掉旧模板头（中英文、`of the pipeline rooted at`、尾部状态词），清洗为空回退 `memberMeta.displayName` → 阶段基名 `#序号`；同列重名自动追加 ` · #N`。成员卡首行四锚点：`data-pm-card-seq=#N` + 语义名（memberMeta 权威，flex 截断）+ 短模型 chip（`data-pm-card-model`，如 `v4-pro` / `v4.1-flash` / `qwen3.8` / `M4`，title 保留完整 route+effort）+ `data-pm-card-state=retired|idle|running|waiting`（`data-pm-card-live`），退役明确显示「已退役」，不再与空闲混用；`lineage=child|assigned` 落 `data-pm-card-lineage`，外挂成员标「外挂」；右侧抽屉头、pipe 摘要、TOOLS 调用行统一用同一 `displayName`（短 ID 仅次要辅助）。卡片绝对路径行删除，低层事件（agent/status、session/turn 等）不进活动条；展开态/抽屉顶部显示 1～2 行 `deliverySummary`。
- **紧凑 IA 数据属性**：`data-pm-topbar`、`data-pm-nav-toggle`/`data-pm-nav-panel`/`data-pm-nav-workspaces`/`data-pm-nav-pipeline`、`data-pm-budget-capsule`（`data-pm-budget-cost/-cost-incomplete/-cost-unpriced/-cache/-legacy`）、`data-pm-config-open`、`data-pm-settings-toggle`/`data-pm-settings-menu`、`data-pm-pipe-notice`/`data-pm-pipe-all`/`data-pm-pipe-filter`/`data-pm-pipe-stats`/`data-pm-pipe-stat`、抽屉 `data-pm-inspector=budget|config|pipe`、`data-pm-budget-detail`/`data-pm-budget-edit`/`data-pm-budget-save`/`data-pm-budget-stage-row`/`data-pm-budget-model-row`、`data-pm-config-summary`/`data-pm-freeze-badge`/`data-pm-config-stage`/`data-pm-config-contract-panel`/`data-pm-config-contract-edit`/`data-pm-config-goal`/`data-pm-config-goal-save`/`data-pm-config-preset`/`data-pm-template-preset`/`data-pm-template-preview`/`data-pm-undo-strip`/`data-pm-undo`/`data-pm-model-policy-editing`/`data-pm-model-policy-clear-confirm`/`data-pm-model-policy-apply-all`/`data-pm-model-policy-picked`、`data-pm-human-collapsed`、`data-pm-tool-collapsed`、`data-pm-card-model`（首行短名，完整 route+effort 在 title）、`data-pm-card-seq=#N`、`data-pm-card-state=retired|idle|running|waiting`/`data-pm-card-live`、`data-pm-stage-member-menu`/`data-pm-member-menu`、`data-pm-pipe-deliver-all`、`data-pm-tool-port-left`/`data-pm-tool-port-right`、`data-pm-card-cost`、`data-pm-member-actions`、`data-pm-card-lineage`、`data-pm-nav-search`/`data-pm-nav-list`/`data-pm-nav-row`/`data-pm-nav-state`/`data-pm-nav-group`/`data-pm-nav-cursor`/`data-pm-nav-indicator`/`data-pm-nav-title`/`data-pm-nav-short-id`/`data-pm-nav-workspace-badge`/`data-pm-nav-undelivered`/`data-pm-nav-empty`、`data-pm-nav-trigger-workspace`/`-title`/`-id`/`-arrow`/`data-pm-card-lineage-badge`/`data-pm-card-delivery-summary`、`data-pm-inspector-member-name`/`-lineage`/`data-pm-inspector-delivery`、`data-pm-tool-member`、`data-pm-stage-sendback-resume`、`data-pm-stage-resume-execute`。
- **7 路轮询合并评估（未落地）**：现有 `loadLanes` 每 2s `Promise.all` 7 个 `list` 调用（agent/event/approval/pipeline/pipe/artifact/stage）。合并需要 Host 新增 revisioned `pm/snapshot?sinceRev` 路由（鉴权/脱敏/失败降级/SSE 语义一起改）并重写客户端降级路径，改动面跨 channel/http 与全部泳道数据源，超出本轮 A 的可控边界；保留现状，留待路线 B。

## 4. 验收（Host 侧）

新增 `tests/pm.pipeline.test.mjs`，至少覆盖：

1. 五阶段常量与顺序、`stageOf` 校验（非法 stage / 同 from-to 拒绝）。
2. pipeline `list` 为每个 live session 产出一个对象；根会话进入 `ORCHESTRATE`、子代理默认进入 `EXECUTE`、显式 `assign/release` 生效且去重、`release` 根会话被拒、`TOOLS`/`HUMAN` 不可分配。
3. 阶段状态推导：pending → waiting（其优先于 running）、RUN → running、其余 idle、终止 → done。
4. `TOOLS.active` 来自 `dsh/event` 的 `tools/execute` start 且只含本管道会话；`servers` 来自 `dsh/mcp`；`HUMAN.pending` 来自 `dsh/approval` 且过滤到本管道会话。
5. `advance`：无会话拒绝、终止后 CONFLICT、正常时对每个会话调用 controller prompt（用假 controller 断言 `sessionId + mode:'queue'`）、默认推进语非空。
6. `set_goal`/`set_budget`：写入 status、负值拒绝；`terminate` 幂等且状态生效。
7. pipe：`send` 追加/seq 递增/非法阶段与空文本拒绝、环上限、`deliver` 用假 agents.inject 投递并标记、无 live 会话时 `delivered: 0`、重复 deliver 幂等。
8. artifact：`draft_artifact` 创建 → `write` version 自增 → `commit`（humanOnly，AI actor 拒绝、human 通过）→ committed 后 `write` CONFLICT → `discard` 后操作 NOT_FOUND；`history` 记录。
9. provider 生命周期：`ctx` 缺失 `agents`/`sessionController` 时 provider 返回 undefined 或动作 `NOT_SUPPORTED` 且不抛错；`dispose` 后注册表清空。

测试风格参照 `tests/pm.lanes.test.mjs`（`check(id, cond, detail)`、`PmHub` + `hub.registerProvider`、`node <file>` 直接运行），文件末尾打印 `N/N pipeline checks passed`，失败以非 0 退出。

## 5. 实现对照（Host provider 已落地）

`packages/host/src/providers/pipeline.js` 实现 `createPipelineProviders(ctx, options)`，返回 `{ providers: [pipeline, pipe, artifact], dispose }`，已在 `packages/host/index.js` 的 `'programmatter.pm.providers'` effect 中注册/随 effect 释放。相对上文契约的实测差异：

- **子会话字段**：真实 `dsh/agent.status` 用 `parentSession`（不是 `parentSessionId`）；推导两者都接受，`parentSessionId` 优先。
- **advance 依赖**：需要 `agents` 与 Host session controller 同时挂载，否则动作返回 `NOT_SUPPORTED`；provider 本身仍注册（便于面板降级）。
- **预算闸门**：`advance` 在 `maxTurns > 0 && turnsUsed >= maxTurns` 或 `maxTokens > 0 && tokensUsed >= maxTokens` 时返回 `CONFLICT`（`details.maxTurns/maxTokens/turnsUsed/tokensUsed`，提示先 `set_budget` 或 `terminate`），不产生任何 prompt；`maxTurns = 0`/`maxTokens = 0` 为无上限。策略为 `terminate` 时第一次超限就把管道置为 terminated（`details.terminated:true`，原因 `turn budget exhausted (used/max)` 或 `token budget exhausted (used/max)`），后续一切动作按已终止处理；`recruit` 同样受两类预算闸门约束。
- **验证判定**：`status.validation = { verdict, note, at, round }`；`verdict` 动作同时把判定作为管道路由（pass→HUMAN / send_back→EXECUTE），面板 VALIDATE 列显示「验证结果: 放行/已打回 · 第 N 轮」。
- **阶段契约**：`status.contracts[stage] = { input, output, acceptance, updatedAt }`；`advance` 会把非空字段渲染成 `[stage contract]\ninput: …\noutput: …\nacceptance: …` 追加在请求文本后，因此每个拿到推进的智能体都收到明确契约。
- **预算**：`turnsUsed` 每次 `advance` 递增；`tokensUsed`/`toolCallsUsed` 由会话事件计量（同一遍增量扫描 `assistant/message.data.usage` 与 `tool/call`）——通过 `ctx.get('sessions')` 对管道已知会话（含已退役成员，`state.knownSessions` 上限 500，溢出按 FIFO 淘汰并记 `knownSessionsDropped`）做增量扫描，累加 `assistant/message.data.usage`（优先 `totalTokens`，否则 input+output），按 `parentSession` 归因到管道根并在读取时增量刷新、防抖落盘；每会话的 `{seq,tokens,toolCalls}` 水位线随状态文件持久化（`meters` 字段，上限 500 条），重载后从上次计数的事件继续扫描而不是重放整段日志。它是**累计计费 token**（每一步都包含重复 prompt），不是上下文占用；`knownSessions` 让执行体退役后其历史 token 仍计入预算。
- **高价值动作立即落盘**：`verdict`、`artifact.commit`、`terminate`、`assign/release`、`set_goal/set_budget/set_contract/set_policy`、`pause/resume`、artifact `write/discard` 都在返回前同步原子写状态文件（临时文件 + rename），不等 120ms 防抖；写失败时动作仍生效，并在 `warnings` 里说明未持久化。
- **三档硬预算**：`maxTurns`/`maxTokens`/`maxToolCalls` 任一耗尽都会拦住 `advance` 与 `recruit`（`CONFLICT`，`details` 带三类当前用量）；`onExceeded:'terminate'` 时第一次超限即终止并记录 `turn/token/tool-call budget exhausted (used/max)`。
- **有界巡航（Cruise，默认关闭）**：`set_cruise {enabled, maxSendBacks(1–5), reset}`。开启后由派生读取路径驱动（无独立守护进程）：EXECUTE 完成一轮且 VALIDATE 无 live 成员时自动「记录并投递 EXECUTE→VALIDATE + recruit 只读验证体 + 推进 VALIDATE」；VALIDATE `send_back` 未处理时自动打回 EXECUTE，**受 `maxSendBacks` 上限约束**（默认 2）。遇到验证通过进入 HUMAN、待人工审批、预算达 80%、暂停/终止立即停并在 `status.cruise.stopped` 写明原因；`enabled:false` 或 `reset:true` 恢复手动模式。
- **急停（Emergency Stop）**：`terminate {interrupt:true}`（或 `pause {interrupt:true}`）在终止/暂停的同时调用 Host `controller.cancel({sessionId})` 中断所有 live 成员当前回合（保留 inbox），返回 `interrupted/cancelled/failures`；面板的红色 `急停` 按钮两次确认后发送该动作。
- **分级提醒**：面板根元素 `data-pm-attention=human|none` 聚合所有管道——存在待决审批或 health=blocked 时为 `human`，并在页面失焦时闪烁浏览器标题；已授权桌面通知时额外弹一条系统通知，未授权时工具栏出现 `开启通知` 按钮。
- **视觉系统（Tactical Obsidian Telemetry）**：面板根 `.pmv2-panel` 使用 L0 深空点阵基板（24px 点阵 + 顶部冷色径向晕光）；每列 `.pmv2-lane` 是 L1 毛玻璃凹槽，顶部 2px 泳道主光条 + 16px 向下渐变光晕；活跃卡 `pmv2-card-active`（亮面深蓝灰 + 顶部内高光）与退役卡 `pmv2-card-retired`（哑光凹陷 + 虚线 + 55% 饱和）形成材质反差；五泳道光谱：编排 `rgb(59,130,246)`、执行 `rgb(6,182,212)`、工具 `rgb(168,85,247)`、验证 `rgb(16,185,129)`、人工 `rgb(245,158,11)`（`data-pm-lane-accent`）。运行中卡片有 1px conic 流光描边（`pmv2-card-running`）。
- **会话色彩指纹**：同一 `sessionId` 的成员卡与 TOOLS 行使用同一枚短标（`data-pm-session-badge`，如 `#e50f` / `#s-run`），色相由 id 哈希稳定映射；执行卡标题自动剥离系统提示词前缀，卡片元数据（模型/目录）降为 11px 弱灰。
- **紧凑布局**：泳道头改两行（第一行名称+状态+未投递角标，第二行 `1 运行 · 2 空闲 | 收1 发1`）；VALIDATE 门禁拆为 chips 行 + verdict/auto 行 + 等宽双按钮，杜绝裁切；所有计数使用 `pmv2-tabular` 等宽数字。
- **动效开关与响应式**：工具栏 `data-pm-motion-toggle` 在完整/精简间切换（根 `data-pm-motion` + `pmv2-motion-reduced`，系统 `prefers-reduced-motion` 仍优先）；`<1024px` 时五列改为 240px 定宽 + 横向 scroll-snap 滚动。
- **神经连线层（Step 2）**：面板根内叠加 `svg[data-pm-neural-overlay]`（绝对定位、`pointer-events:none`、z-index 30），预置 `pmv2-grad-orch-exec / exec-tool / exec-validate / validate-human / verdict-back` 五条渐变与 `pmv2-glow` 高斯滤镜。连线来源：TOOLS 列当前活跃调用 → 对应卡片右侧插槽（常亮流动虚线 `pmv2-link-live`）；2s 快照差分器把轮询转成瞬态事件——新成员/`turnsUsed` 增长 → 编排→执行派发光束，新工具调用 → 执行→工具脉冲，新管道消息 → 执行卡→管道行→目标卡的两段“立交桥”，消息投递 → 管道→目标卡，工具结束 → 工具行→执行卡回弹，判定变化 → 门禁→执行（打回琥珀）/门禁→人工（放行翡翠）；瞬态光束 2.5s 后自动消失，常态只保留“正在发生”的活跃线。锚点由 `data-pm-card-port-left/right`、`data-pm-tool-port-left`、`data-pm-pipe-port-up/down` 在每次快照/resize/scroll 后重新测量（`neuralGeometry`）。
- **Hover X-Ray**：悬停成员卡或工具行时设置 `xraySession`，叠加该会话的编排血缘线 + 全部工具线 + 相关管道线，并把无关卡/工具行压暗到 30%（`data-pm-xray="dim"`）；移出 140ms 后恢复。
- **微动效**：新管道消息 `pmv2-pipe-new` 左滑入场；未投递行 `pmv2-pipe-wait` 2.4s 呼吸 + 投递按钮 `pmv2-deliver-ready` 琥珀描边；新工具行 `pmv2-tool-new` 紫色闪光 + 运行脉冲点 `pmv2-tool-pulse`；新执行卡 `pmv2-card-arrive`（弹性入场+扫描线）与投递到达 `pmv2-card-bounce`（1→1.015→1）；预算数字 400ms 缓动插值（`data-pm-counter`），进度条末端 `data-pm-budget-head` 发光、≥70% 转琥珀；急停触发根 `pmv2-blackout`，连线 180ms 变红熄灭；窄屏（<1024px）`data-pm-mini-rail` 五节点缩略雷达条替代跨列连线。
- **连线几何 v2（28px 走廊，不再碰正文）**：管道条与五列之间插入专用 `data-pm-bus-channel` 光纤走廊（28px，5px 分轨）。跨列关系（非相邻泳道）只允许：端口→同列间缝→列侧沟槽垂直→走廊水平（带分轨）→目标列沟槽垂直→端口；**相邻列只允许在 12–16px 列缝内画 S 曲线**，源端口按目标列方向取 `card-left/right`（验证→工具从左侧出，避免倒穿验证列）。管道消息是纵向文本列表，**禁止从消息行出线**；悬停消息或投递时改为走廊里的一道水平光束（`data-pm-bus-link`），消息行本身只做高亮。
- **连线生命周期 v2（空闲=0 线）**：host 保证 `TOOLS.active` 只有运行中调用，客户端再加一道运行 lane 门控（`status.lane === 'RUN'`），因此全员空闲时 SVG 里没有任何 `data-pm-link`；只在「运行中活线 / 2 秒内瞬态光束 / Hover X-Ray」三种时刻出现。
- **几何安全线**：端口坐标在面板局部坐标测量并由 ResizeObserver 刷新；跨列线带 `data-pm-link-route=bus|gutter`，测试对路由类型与端口方向做不变量断言。
- **状态口径继续对齐**：未设 `maxTokens` 时预算文案显示 `1.3B tok · 未设上限`，进度条只按已配置上限（如 4/6 回合=67%）渲染，健康度用同一组比率。
- **连线层防乱规则（本轮修复）**：连线端点只取专用端口元素 `data-port-key`（卡片左右、工具行左、管道行底、门禁右、人工待决区左），几何坐标统一换算到面板局部坐标并用 `ResizeObserver` 重算；非相邻泳道（如编排→工具、验证→执行）**禁止直线穿模**，统一走泳道下方公共总线（圆角正交折线）或目标列左侧沟槽；管道消息线从上方进入目标列沟槽；常态只画 TOOLS `active`（host 仅把「start 无 end 且 agent lane=RUN」算运行中）对应的活线，历史调用进入 `recent` 且不画线，4 分钟前的旧关系只在 Hover X-Ray 亮起。
- **状态口径对齐**：TOOLS 列只有在运行中调用时才是 `running`，结束后变 `idle` 并把调用移入历史区；管道健康度与预算条共用 `maxTurns/maxTokens/maxToolCalls` 比率——≥80% 为 `attention`，≥100% 为 `blocked`（`budget at N%`）。
- **排版修复**：管道标题计数与「N 条未投递」用 `·` 分隔，未投递消息置顶；执行卡只保留一套统计（有 `lastRun` 显示「本轮 · 调用 · tok · 时间」，否则显示累计），标题与状态拆分并加省略号；移除门禁外重复的「验证结果」行，预设与编辑合并为一个显示当前值的按钮，最近判定加前缀；管道选择器选项压缩为 `标题… · #后6位`。
- **连线锚点预留**：成员卡 `data-pm-card-port-left/right`、工具行 `data-pm-tool-port-left`、管道消息 `data-pm-pipe-port-up/down` 已就位，供下一步 SVG 神经连线层直接取坐标；当前未开启任何连线绘制。
- **任务状态条**：`data-pm-task-bar` 仅在 ≥2 条活跃管道时出现，每条只显示任务名、焦点阶段与红点（待人工/阻塞），点击即切换管道。
- **对话区一键升级**：共享 dock 的 `转入泳道`（`data-pm-dock-upgrade`）把当前会话初始化为管道（目标取会话标题、套默认契约/预算/VALIDATE 只读策略）并打开面板，不需要手抄目标。
- **泳道宽度可切换**：工具栏 `data-pm-lane-width` 在意图加权（0.9/1.3/1/1/1.2）与全等宽（1/1/1/1/1）之间切换。
- **契约编辑入抽屉**：点击阶段契约条不再弹居中覆盖层，而是在右侧检视抽屉（`data-pm-inspector=contract`）内编辑 input/output/acceptance，关闭抽屉即清空草稿。
- **推进重试**：全部 live 成员都拒绝 prompt 时不再直接失败：记 `status.pendingAdvance{stage,text,attempts,at,lastError}`，按 `advanceRetryDelayMs`（默认 1500ms）最多重试 `advanceRetryAttempts`（默认 2）次；成功后清除，暂停/终止/dispose 时取消。
- **阶段执行策略**：`set_policy {stage, preset}`（R1，持久化）给阶段钉一个 agent preset；面板 VALIDATE 门禁条内自带 preset 编辑入口（`data-pm-stage-policy-edit/input/save/clear`，Enter 保存），无需进 Console；`recruit` 时以 `agentPreset` 传给 `subagents.startActivation`（显式 `preset` 参数优先），VALIDATE 可用只读 preset 实现真正的只读验证者；后端不支持 preset 时自动回退为父级组装并回 `warnings`。
- **验证只读**：`set_policy {stage:'VALIDATE', preset:'readonly'}` 后，`recruit` 的 VALIDATE 子智能体会挂该 preset，从而在 Host 层去掉 `write/edit/apply_patch` 与 shell 工具。仓库自带可安装示例 [`examples/readonly-preset/`](examples/readonly-preset/README.md)：`plugin_manager { action: install_bundle, target: '<repo>/examples/readonly-preset' }` 安装后即可使用。实机已验证：子智能体 `agentPreset=readonly`、`request/header` 工具表无写工具、被要求创建探针文件时回 `NO-WRITE-TOOL` 且文件不存在。手工 assign 的验证者仍受自身 preset 约束，PM 只能保证分配独立性。
- **只读边界**：DSH 当前没有 spawn 时按子智能体过滤工具的能力（`toolFilter` 仅用于冷恢复描述符，`dsh-tool-subagent` 已移除该配置），Host 级工具（如 `create_worktree`、`pm`、`team_task_*`、`working_directory`）仍会出现在只读子智能体的工具表里；该 preset 能可靠阻止用文件系统/shell 工具改交付物，但不是通用沙箱。强隔离需要 Host 级 per-agent 工具策略。
- **验证独立性**：把当前 EXECUTE 成员分配给 VALIDATE 会被拒绝（`CONFLICT`，`details.allowSelfReview:true`），需要独立验证者；显式传 `allowSelfReview:true` 可绕过。已 release 的会话不再算 EXECUTE 成员，可以验证。
- **管道环保护与审计**：环满时只淘汰**已投递**消息；环里全是未投递消息时 `send` 返回可重试 `CONFLICT`（`details.capacity/undelivered`），不会静默丢掉阶段交接；投递后才允许复用槽位。`pipe.status.overflow{evicted,rejected,lastAt,lastReason}` 记录淘汰/拒绝计数并随状态文件持久化，面板管道条显示 `ring X evict / Y reject`。
- **工件**：`discard` 直接移除工件，后续操作返回 `NOT_FOUND`；`commit` 返回 `committedBy: 'human'` 且为 R2 humanOnly；`draft_artifact` 返回 `{ artifact: { id, rootSessionId, uri, version } }`，工件 URI 的 id 段是 `<root>:<art-N>`（编码后 `%3A`），`status.id` 是裸 `art-N`。
- **降级字段**：pipeline `status.note` 为 `null` 或降级原因；各阶段统一带 `sessions` 数组；TOOLS 活动条目另带 `callId`。
- **pipe**：环容量 100；`send` 返回 `{ message, count, undelivered }`；`deliver` 返回 `{ delivered, undelivered }`。

### 线上验证（2026-12-13）

重载插件后 `pm/status` 的 kinds 中出现 `dsh/pipeline`、`dsh/stage`、`dsh/pipe`、`dsh/artifact`；live 环境产出 11 个 pipeline 对象（每个 live 会话一个）。对当前根会话：

- ORCHESTRATE = `running`（根会话自身），EXECUTE = `running`（1 个 live 子会话），TOOLS = `running`（4 条活动工具调用），VALIDATE/HUMAN = `idle`；
- `call pm://dsh/pipe/<root> send from=EXECUTE to=ORCHESTRATE text=hello` 成功，pipe 状态 `count:1, undelivered:1`，消息带 `seq/from/to/at/delivered`；
- `call pm://dsh/pipeline/<root> draft_artifact title=设计稿 content=hello` 成功创建 `art-1`（version 1，URI id 编码为 `<root>%3Aart-1`），`ls kind:dsh/artifact` 可见；`discard` 后工件列表清空；
- 面板 bundle 与仓库逐字节一致（loader 仅追加 `;` 行；rev/字节数随构建更新），包含 `data-pm-pipeline/stage/pipe/human/artifact/tool-*` 与 `data-pm-stage-contract*` 属性；
- `call pm://dsh/stage/<root>:EXECUTE recruit instruction=派新演示执行体…` 在 EXECUTE 无 live 成员时成功派生新子会话 `f91e1d22…`（provider spawn、delivery caller），`turnsUsed` +1、`lastAdvancedAt` 更新，EXECUTE 列出现 running 新成员、旧成员显示 retired；
- `ls kind:dsh/stage` 线上返回 50 个阶段对象（10 管道 × 5），`get pm://dsh/stage/<root>:EXECUTE` 返回 state/count/contract；`call pm://dsh/stage/<root>:EXECUTE set_contract output=模块A acceptance=测试全绿` 经 stage 对象委托成功（envelope URI 编码为 `%3A`），pipeline 的 `contracts.EXECUTE.updatedAt` 同步更新；
- `call pm://dsh/pipeline/<root> set_contract stage=EXECUTE output=模块A acceptance=测试全绿` 成功，`status.contracts.EXECUTE` 与状态文件同步写入（重载后仍在）；
- `call pm://dsh/pipeline/<root> verdict verdict=pass` 在 VALIDATE 无会话时返回 `INVALID_ARGUMENT`（守卫生效），`status.validation` 保持 null。

离线测试：`tests/pm.pipeline.test.mjs` 292/292（含 turn budget 闸门 P46–P47c、send{deliver:true} P97–P97g、状态持久化 P94–P96b）。

### 线上验证（2026-12-15，Phase 2 模型能力/等级冻结）

- Phase 2 当轮插件经 `plugin_manager set_bundle target=@local/programmatter enabled=false→true` 重载后，
  `/pm/status` 的 client bundle 与仓库逐字节一致（去掉 loader 追加的 `;` 与 `sourceMappingURL` 行），包含
  `data-pm-launch-requirements-panel`、`data-pm-launch-multimodal`、`data-pm-model-catalog-row`、
  `data-pm-model-policy-frozen`、`data-pm-card-requirement` 等新属性。
- 当轮新增 P161–P163（能力目录/模板默认、示例 profile 三模板默认路由、无效要求拒绝、启动前冻结与失败零写入、策略/显式招募/手动切换的严格守卫、状态持久化、voice 角色）与 K285–K285c（启动要求面板与提交参数、策略资格与目录点击、成员卡要求行）；当前累计见下方 2026-12-16 验证。
- 当轮未做浏览器像素级点击验证；面板交互由 vm/React stub 客户端单测与线上 bundle 字节校验覆盖。

### 线上验证（2026-12-16，配置弹窗重构 + 契约工具权限 + 冻结状态）

- `/pm/status` 的 `client.rev = 0d542b50a49c`；服务端 bundle 932336 字节，仓库 `packages/host/client.js` 932334 字节；去掉 loader 追加的 `;` 与 `sourceMappingURL` 行后逐字节一致。新 bundle 包含 `data-pm-config-summary`、`data-pm-freeze-badge`、`data-pm-config-stage`、`data-pm-config-contract-panel`、`data-pm-contract-readTools`/`-writeTools`、`data-pm-model-policy-editing`、`data-pm-model-policy-apply-all`、`data-pm-undo`、`data-pm-template-preset`/`data-pm-template-preview`。
- 离线全量 `node scripts/run-tests.mjs`：21/21 套件；client 591/591、pipeline 292/292，19 套合计 1598 项检查（另 2 个冒烟套件通过）。本轮新增 P164–P165（契约工具权限规范化/注入/持久化/越界拒绝、freeze 三态流转）与 K286–K286q（摘要/冻结徽章、阶段 Tab 与旧宽按钮移除、契约工具字段、清除确认与撤销、预设预览/选择、策略编辑徽章/目录对齐/一键填入/应用到全部/禁用保存、空目标与缺 model_id 校验）。
- S03 产品站点（2026-12-16，与管道面板分离的新增交付）：新增 `site/` 静态落地页与 `DESIGN.md`（S03 / Dark Precision Engineering）。`site/tokens.css` 为唯一 token 源，`site/styles.css` 零颜色字面量；首屏唯一白色主 CTA、1200px 内容容器、112→96px 区段节奏、12/8/6 圆角、0/120/240/150ms 动效、2px `#7C88F5` 焦点环、五个静音阶段色；无 glow/渐变/玻璃/外链/webfont/图片。Chromium 156 headless 实测 1440/1024/768/390/360 宽无横向溢出，聚焦环 `rgb(124,136,245) solid 2px` + 3px offset，移动菜单焦点管理（打开聚焦首链接、Escape 归还切换按钮）与 aria 状态、减少动效下轮播暂停均通过；headless 无中文字体，中文用例呈 tofu（环境限制）。`tests/pm.site.test.mjs` 30/30，全量 21/21 套件 1598 项。同时 DSH 主界面与 PM 面板经内置 `dark` 偏好 + `s03-dark-precision` token 覆盖层采用同一 S03 体系（实测 `body` 背景 `rgb(8, 9, 10)`、主面板 `rgb(8, 9, 10)`、配置抽屉 `rgb(15, 16, 18)`、`Unfrozen` 徽章正常、无横向溢出；`data-ds-theme-source` 仍为 `dark`，因自定义主题 id 不是 DSH 可持久偏好）。
- 工作区任务板（Workspace Board，2026-12-16 新增）：新增 `dsh/workspace_board`、`dsh/task_card`、`dsh/task_edge` 三类对象与 `docs/workspace-board.md`；`tests/pm.workspace-board.test.mjs` 60/60（DAG 依赖/契约同步与锁定、worktree 隔离与合并冲突、shared_fallback、WIP 队列、工作区预算、暂停/恢复/急停、legacy 只读卡、持久化）；`pm.client.test.mjs` 的 K290–K331c（Phase 1 单行顶栏、五泳道与就绪组/归档折叠、三段式紧凑卡（v3）、草稿编辑抽屉、预算抽屉、开始/验收/冲突分发、设置、新建任务+依赖边、单一状态暂停/恢复、两段急停、依赖边锁、离线/空态、下钻与面包屑返回；Phase 2 Gantt/关键路径、契约抽屉、元编排抽屉与计划横幅、设置模型覆盖、拖尾建删边；Phase 2.1 时间策略设置/新建时间字段/卡片截止与超期/时间暂停横幅/Gantt 截止标记；Phase 3 偏好持久化/任务搜索/键盘快捷/两段删除/Quick jump palette；Phase 3.1 格式化与预算文案、标题清洗/短 ID/存量、五列与就绪组/归档折叠、DAG 端口 X-Ray、`···` 两段确认、草稿保存与启动、预算保存）共 591/591；全量 21/21 套件、1598 项检查；2026-12 卡片视觉精修 v3 新增 K329–K331c（三段式自适应卡片与按需动作栏、统一徽标/四段进度/SVG 三点菜单、圆形四态端口与 X-Ray、Gantt 行 Token 复用与 46px 紧凑行高）。
- 真实浏览器实测（Chromium 156 headless / ego-lite，1440×900、1280×900、1024×900、780×900）：经本机启动 cookie 登录 `http://127.0.0.1:3080`，打开 PM 面板与当前会话的「管道配置」抽屉。实测通过：摘要与冻结徽章（未冻结）、阶段 Tab/契约面板与阶段卡空槽直达编辑、契约保存（`input`/`output`/`readTools`/`writeTools`/`acceptance`）、清除二次确认/取消/确认/撤销、模板悬停与点选预览及套用（research）、目标保存、策略编辑徽章/目录点选回填/保存/清除确认与撤销/应用到全部、目标为空与缺 `model_id` 时禁用保存。1024/780 下抽屉自适应（460/448 宽）不溢出，策略头行改为两行（角色输入落到第二行），目录列对齐；`Current overrides` 保持单行（内容 821px）横向滚动，为避免截断无提示，浏览器验证后补 `scrollbarWidth: 'thin'` 与完整文本 `title`，并在 K262/K286n 加断言。headless 环境无中文字体，中文用例文本呈 tofu（环境限制）；live 仅有未冻结管道，启动冻结/已锁定两态由离线测试与线上其他已冻结管道的状态字段覆盖，未在浏览器内切换已冻结/终止管道。

## 6. 运行时状态持久化

内存态（阶段分配、预算/目标/终止、pipe 消息环、工件）落盘到 `$DSH_HOME/programmatter/pipeline-state.json`（`DSH_HOME` 缺省为 `~/.dsh`）：

- **写入**：任何变更（assign/release/advance/set_goal/set_budget/terminate/pipe send+deliver/artifact create/write/commit/discard）标记 dirty，120ms 防抖后原子写（临时文件 + rename）；`dispose()` 时强制 flush。
- **读取**：激活时 best-effort 恢复；文件损坏、版本不符（`version !== 1`）、超限（>4MB）或字段非法都直接忽略并回到全新运行时，绝不阻断插件激活；阶段分配与消息会再次校验（未知阶段/非字符串 id/自环消息被丢弃）。
- **关闭**：`createBus({ registryFile: null })` 或 `pipelineStateFile: null` 时保持内存态（离线测试/临时宿主）；测试可 `flush()` 同步落盘。
- **线上验证**：`set_goal text=live-persistence-probe` 后完整重载插件，`dsh/pipeline/<root>` 的 `status.goal` 恢复为 `live-persistence-probe`（随后重置为空），文件内可见 11 条管道快照。

### 5.9 暂停状态持久化

`paused` 与 `pausedReason` 与 goal/预算/契约/判定一起写入状态文件；恢复时只接受布尔 paused 与字符串原因。暂停不影响 verdict/provide（人工门仍可操作），只拦截 `advance`（含 send_back 的 nudge，降级为 warning）。

### 6.0 活动时钟

`status.lastAdvancedAt` 记录最近一次成功 advance（仅当至少一个会话接受 prompt 时更新），与预算/契约一起持久化；`status.lastMessageAt` 由恢复后的 pipe 环最后一条消息推导，不单独存储。

### 6.1 阶段契约持久化

`contracts` 与 goal/预算/终止一起写入状态文件（`version 1`），恢复时只接受可分配阶段、只保留字符串字段并截断到 2000 字符；`clear:true` 删除该阶段契约。`advance` 的 prompt 组装发生在运行时，契约变更即刻生效（无需重启会话）。

### 6.2 验证判定的持久化

`validation` 与 goal/预算/契约/管道/工件一并写入状态文件；恢复时只接受 `pass`/`send_back`，note 截断到 1000 字符，round 取非负整数。面板的「打回」用 `verdict{send_back, advance:true}` 一次调用完成判定+推进；推进失败（预算/终止）只产生 warning，判定已经记录。

### 6.3 成功路径：一次完整管道调用序列（console DSL）

下面以 `ROOT` 表示根会话 id，`S`/`V` 表示已存在的会话。所有调用都是 PM verb，与面板发送的 URI/参数一致。

```text
# 0. 观察：管道 + 五阶段对象 + 管道消息
ls kind:dsh/pipeline
get pm://dsh/pipeline/ROOT view=status
ls kind:dsh/stage
get pm://dsh/pipe/ROOT view=status

# 1. 编排：写目标，分配执行/验证，写执行契约
call pm://dsh/pipeline/ROOT set_goal text=交付模块A
call pm://dsh/stage/ROOT:EXECUTE assign sessionId=S
call pm://dsh/stage/ROOT:EXECUTE set_contract output=模块A acceptance=测试全绿
call pm://dsh/stage/ROOT:VALIDATE assign sessionId=V

# 2. 执行：推进（queue prompt，契约自动追加）
call pm://dsh/stage/ROOT:EXECUTE advance

# 3. 提供信息：从执行阶段把消息发给验证阶段并立即注入
call pm://dsh/stage/ROOT:EXECUTE provide to=VALIDATE text=模块A已完成 deliver=true

# 4. 验证：打回（附带推进）与放行
call pm://dsh/stage/ROOT:VALIDATE verdict verdict=send_back note=修复模块B advance=true
call pm://dsh/stage/ROOT:VALIDATE verdict verdict=pass

# 5. 人工：工件草稿/修订/提交（commit 是 humanOnly，需 owner 浏览器或本地 operator console）
call pm://dsh/pipeline/ROOT draft_artifact title=验收报告 content=模块A通过
# 上一步返回 art-N；artifact URI 为 pm://dsh/artifact/ROOT:art-N
call pm://dsh/artifact/ROOT:art-N write content=修订版
```

HTTP 投影等价写法（owner-only `/pm-rpc`）：

```bash
curl -s http://127.0.0.1:3080/pm-rpc \
  -H 'content-type: application/json' \
  -d '{"verb":"invoke","args":{"uri":"pm://dsh/stage/ROOT:EXECUTE","action":"advance","args":{}}}'
```

```text
# 6. 收尾：终止后进入只读归档（变更类动作 CONFLICT，读取/审计保留）
call pm://dsh/pipeline/ROOT terminate reason=已交付
get pm://dsh/stage/ROOT:EXECUTE view=status   # pipelineTerminated: true
```

## 7. Phase 1/2：阶段/角色模型路由、能力等级与分项 Token/成本

### 7.1 计量事实（来自 Host 源码，非推测）

- `TokenUsage`（`dsh-llm/lib/types/types.d.ts`）各字段**互斥**：`inputTokens` 是未缓存输入；
  `cacheReadTokens` / `cacheWriteTokens` 是独立 prompt 桶；`reasoningTokens` 是
  `outputTokens` 的**子集**（`dsh-token-meter` 校验 `reasoning ≤ output`）。
- 因此：`billedPrompt = input + cacheRead + cacheWrite`，
  `totalTokens = billedPrompt + output`；`fresh = input + cacheWrite + output`，
  `cacheHit = cacheRead`。`reasoning` 只展示，绝不再次加进 total/成本。
- `agentOptions.maxTokens`（`dsh-agent/lib/types/runtime-types.d.ts`）语义是
  “Maximum output tokens **for each** conversation-model request”，即**单次补全上限**，
  不是累计预算。`recruit` 只透传 `provider/model/reasoningEffort`，绝不把管道预算塞进 `agentOptions`。
- 缺失 cache 桶时无法精确推导拆分：增量扫描按事件计一次；旧 `tokens` 聚合差额保留在
  `legacyTokensUsed`（不计 fresh/金额），重启不会重复计数。

### 7.2 两层配置

1. **profile 文件**：`$DSH_HOME/programmatter/model-routing.json`（示例 `examples/model-routing.json`），含
   `models`（能力 `multimodal`、`modalities{image,voice,audio,video}`、0–5 等级
   `grades{coding,reasoning,aesthetic,writing,planning,toolUse}`、旧字段 `supportsVision`、
   每 1M 的 `input/output/cacheRead/cacheWrite` 价格）与 `roles`
   （`ORCHESTRATE`、`EXECUTE`、`EXECUTE:coding`、`EXECUTE:frontend`、`EXECUTE:art`、`VALIDATE`）。
   `supportsVision:true` 仍兼容，等价于 `modalities.image:true` 且多模态；任一细化模态为 true
   自动视为多模态。等级省略即“未分级”，被要求等级时视为不满足（不假设默认等级）。
   缺失/损坏时路由为空，recruit 继续继承父 Agent 模型，不阻塞激活。
示例文件里的价格是**占位估算值**（仅用于把 `maxCost`/健康闸门跑真），上线前必须替换为账单实际单价；`null` 或省略仍表示未定价。
示例里的 `pricingDisclaimer` / `capabilityDisclaimer` 只是说明字段，不参与路由解析；能力与等级同样是**运营方声明的最低门槛**
（不是供应商认证基准），provider/模型变更后要重新核对。等级维度含义：`coding` 代码实现/调试，`reasoning` 分析推理，
`aesthetic` 视觉/界面/文案审美，`writing` 文档与表达，`planning` 任务分解/编排，`toolUse` 工具调用/执行；
要求 `grades.<dim> >= min` 是最低值，省略即未分级、按不满足处理。示例 profile 只声明了 image 模态（voice/audio/video 为 false），
需要语音等能力时由运营方按真实 provider 能力补充，未声明就要求会严格失败。

2. **管道覆写**：`set_model_policy` 写入 `pipeline-state.json` 的 `modelPolicies`
   （`{ stage: { role|default: { provider, model, reasoningEffort?, fallback? } } }`），原子落盘。
   主候选必须满足该阶段已冻结要求 + 角色默认要求（例如 vision 角色要求 image），否则返回
   `PRECONDITION_FAILED` 且不写入策略；`fallback` 原样保存，由解析器按能力过滤，不要求每个候选都达标。

优先级：**recruit 显式参数 > 管道阶段/角色策略 > profile 默认矩阵 > agent-default-model 继承**。
要求（`launch.requirements` / `recruit.requirements` / 旧 `requires` 别名）是叠加的**过滤条件**而非路由层级：
`requires:['vision']` 等价 image 模态；`multimodal/image/voice/audio/video` 与 `grades.<dim>=0-5`
均可写入。

### 7.3 路由、能力等级守卫与启动期冻结

- **启动期冻结**：`launch` 接受 `requirements{multimodal?, modalities?{image,voice,audio,video}, grades?{coding,reasoning,aesthetic,writing,planning,toolUse}}`
  （另保留 `requires` 别名），在 preflight 中计算并冻结 EXECUTE / VALIDATE 两个阶段（按角色）的最低要求与候选路由。
  基础要求 = 显式 `requirements` ∪ `requires` ∪ 模板 `requires`；当 profile 声明了任一模型等级（或 `requirements` 被显式携带，
  哪怕 `{}`，面板总是携带）时并入模板 `requirements` 的等级默认值，兼顾新 profile 默认严格与旧无等级 profile 的兼容。阶段要求 = 基础要求 ∪ 模板默认（如生效）
  ∪ 角色默认（vision 角色要求 image）；EXECUTE 角色取 `args.role ?? template.role ?? default`，VALIDATE 取 `template.role ?? default`。
  路由按「管道策略 > profile 矩阵 > 继承」解析，继承仅在要求为空时允许；策略已有候选但无人达标时硬失败，
  **不回落 profile**。冻结结果写入 `state.modelRequirements`：
  `{at, template, mode, templateDefaultsApplied, base, agents:{EXECUTE:{role,requirements,requirementsText,route,source},
  VALIDATE:{...}}, assignments:{<sessionId>:{sessionId,stage,role,requirements,requirementsText,route,source,at}}}`，
  随 `pipeline-state.json` 持久化/恢复，`status.modelRequirements` 回读；`status.modelCatalog` 暴露模型能力目录、
  `status.launchTemplates` 暴露模板 `role/requires/requirements/description`。
- **执行期只紧不松**：`recruit { stage, role?, requires?, agentOptions?, provider?, preset?, force?, requirements? }`
  自动并入冻结计划中该阶段 agent 的 `requirements`、显式 `requires`、`recruit.requirements` 与角色默认；
  候选必须逐项满足 `multimodal`、每个 `modalities.*` 与每个 `grades.<dim> >= min`。显式路由或管道策略候选不达标时
  直接 `PRECONDITION_FAILED` 并在 `details` 给出 `missing/requirements/role/route`，**绝不静默降级**到 base/profile 路由；
  无冻结计划且要求为空时维持继承。`recruit` 成功后记录 `state.modelRequirements.assignments[childId]`，
  返回值与成员状态带 `modelAssignment`、`requirements/requirementsText`；`memberMeta.role` 记录解析后的角色。
  `send_back`、自动 VALIDATE 等自动招募同样受冻结要求约束（无需重新传参）。
- **视觉守卫兼容**：旧 `supportsVision:true` 归一化为 image 模态 + 多模态；`frontend` / `art` / `vision` / `design`
  角色或 `requires:['vision']` 仍要求 image；仅支持文本的模型在要求 image 时失败（错误文本保留 `vision-capable` 说明）。
  未在 profile 中声明的模型同样按 fail-closed 处理：有要求即拒绝，不会当作满足。
- **策略与手动切换**：`set_model_policy` 校验主候选满足该阶段冻结要求 ∪ 角色默认（`fallback` 只保存、解析时按能力过滤），
  不达标不写入；`select_stage_model { stage, provider, model, role?, sessionId? }` 在切换前按目标会话的
  `assignment.role`/冻结 agent 角色/显式 `role`/`requires` 计算要求并校验，不达标返回 `PRECONDITION_FAILED`
  且不改任何会话，成功后把 `assignments[sessionId]` 记为 `source:'manual'`；仅 idle（非 RUN）允许，RUN/busy 返回
  `CONFLICT`；无热切换、无排队。
- **成员真实路由**从 agent 投影 `status.model/modelInfo` 回写，而不是回显请求值；冻结要求映射走 `modelAssignment`。

### 7.4 分项计量/成本/预算

- 每个 session 持久化聚合：`input/output/cacheRead/cacheWrite/reasoning/total/toolCalls/byModel/lastRun`；
  stage 与管道按 model 汇总。**不写逐消息 ledger**（ledger.jsonl 留给 Phase 3）。
- 升级前只有聚合总账的旧管道：差额记为 `legacyTokensUsed` 并置 `legacyUnbucketed:true`，
  **只计入 tokensUsed 展示，不计入 fresh/金额/预算压力**（否则 97% 缓存命中的管道会被误报成
  1.4B 新增 token）；该差额只能由升级后的新用量逐步补齐分项。
- meters 持久化上限 500：**优先淘汰 `live:false` 冷会话**，再淘汰最早的非活跃记录，live 会话与根会话优先保留。
- 价格 × 用量得到每 session/stage/model 成本；任一有量路由未定价 → `costIncomplete: true`，
  返回 `pricedRoutes/unpricedRoutes`。**全部参与路由都未定价时直接显示「未定价」**，
  不做 `0 *` 的误导展示；只有部分已定价、部分未定价时才显示 `$x.xx*`。
  未拆分的历史差额永不参与金额。`reasoning` 不计价（已在 output 里）。
- 预算新增 `maxCost`；`maxTokens` 的分子改为 **fresh** tokens，缓存读单独展示，
  不再把 1.3B 缓存上下文当成新增消耗。健康/进度共用一个比例：
  `turns/maxTurns`、`fresh/maxTokens`、`toolCalls/maxToolCalls`、`cost/maxCost`，
  ≥80% attention、≥100% block（`budget.pressure` 直接给出整数百分比）。

### 7.5 面板

- 启动条：`data-pm-launch-requirements-toggle`（open/closed）展开 `data-pm-launch-requirements-panel`；
  含通用多模态 `data-pm-launch-multimodal`、细分 `data-pm-launch-modality`、六个等级下限
  `data-pm-launch-grade`（0=不限、1–5=`≥N`）；摘要 `data-pm-launch-requirements-summary` 与
  `data-pm-launch-template-defaults`（从 `status.launchTemplates[template].requirements` 推导默认等级）。
  面板提交始终带 `requirements:{multimodal,modalities,grades}`（空对象也带），让后端在启动时冻结模板默认。
- 成员卡：模型 chip（`data-pm-card-model`，title 带 provider/effort）、累计分项
  （fresh / cached / 金额，未定价显示「未定价」或部分定价 `*`）、本轮 digest（fresh/cache/成本）；
  模型 chip 后新增要求行 `data-pm-card-requirement` / `data-pm-card-model-source` / `data-pm-card-model-role`，
  文案「要求 <detail|无额外下限> → <阶段策略|Profile 矩阵|招募|继承|手动>[ (role)]」。
- 预算行：`fresh/max`、缓存读、金额（`data-pm-budget-cost`，未定价 `*`）、压力条；
  `data-pm-budget-breakdown-toggle` 展开 `data-pm-budget-stage-row` / `data-pm-budget-model-row`。
- `data-pm-model-policy` 打开策略表单（stage/role/provider/model），保存/清除走同一
  `set_model_policy` action（面板与 Console/RPC 等价）；新增冻结要求行
  `data-pm-model-policy-frozen=<stage>` / `data-pm-model-policy-frozen-text`（要求 · 角色 · 路由/来源，ORCHESTRATE 与旧状态有说明文案）、
  资格 `data-pm-model-policy-eligibility=eligible|missing|unclassified` 与能力目录 `data-pm-model-catalog`
  行按钮 `data-pm-model-catalog-row=<routeKey>`（`eligible` / `selected` / `missing` 属性，点击填 provider/model）。
- 策略表单/启动要求使用同一规则：通用多模态与细分模态互不推导，可同时要求；等级可任意组合。
