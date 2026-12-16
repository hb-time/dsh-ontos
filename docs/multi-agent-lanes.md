# 多智能体运行泳道（历史：IDLE / RUN / APPROVE）

> **v3 重构提示**：面板已改为「编排 / 执行 / 工具 / 验证 / 人工」五阶段信息管道，唯一主界面见 [五阶段信息管道](./pipeline-lanes.md)。
> 本文件保留 APPROVE 时代的设计记录：`dsh/approval` 对象、决定追踪器与 humanOnly 权限边界在 v3 中仍是 HUMAN 阶段的基础，
> `dsh/agent.status.lane` 也仍用于卡片 dot/RUN 状态与 HUMAN 待决派生。

> 目标：在 ProgramMatter 全局面板里新增一个 **工具（Tools）** Tab，用泳道（swimlane）管理多智能体运行：三条固定泳道 `IDLE / RUN / APPROVE`，并在泳道卡片上直接操作对应会话。本文描述状态机、Host 契约、安全边界与面板交互。

## 1. 三种状态

泳道状态不存储，由「agent 自身运行状态 + 它正在等待的人机决定数」派生（`packages/host/src/providers/agents.js` 的 `laneStateOf`）：

| 泳道 | 判定 | 含义 | 可做的操作 |
|---|---|---|---|
| `IDLE` | `agent.status === 'idle'` 且无待决请求 | 空闲，等输入 | 发送消息（新回合）、打开会话、新建会话 |
| `RUN` | `agent.status === 'running'` 且无待决请求 | 回合运行中 | 转向（steer）、取消回合、打开会话 |
| `APPROVE` | 存在至少一个 `state=pending` 的阻塞决定 | 卡在等人 | 批准 / 拒绝 / 回答 / 取消回合、打开会话 |

关键点：DSH 在等待审批或回答时，agent 的 `status` 仍是 `running`（回合没结束），所以**不能**只看 `status` 区分 RUN 与 APPROVE；决定数来自 ProgramMatter 自己的待决表。

```text
                    send / prompt (queue)
        ┌─────────────────────────────────────┐
        ▼                                     │
   ┌─────────┐   回合开始   ┌─────────┐  决定完成  │
   │  IDLE   │────────────▶│   RUN   │───────────┘
   └─────────┘             └─────────┘
        ▲                        │
        │ 回合结束               │ 出现待决 approval/question
        └────────────────────────┤
                                 ▼
                            ┌─────────┐
                            │ APPROVE │──────────────▶ 取消回合 → IDLE
                            └─────────┘
```

泳道是**派生视图**，不是新状态机：没有额外写入、没有漂移风险；`APPROVE` 一旦决定就自动回到 `RUN`（或回合结束时回到 `IDLE`）。

## 2. Host 契约

### 2.1 `dsh/agent` 增加泳道字段

`status` 新增（均为只读观测，`reconcile: direct`）：

| 字段 | 类型 | 说明 |
|---|---|---|
| `lane` | `IDLE \| RUN \| APPROVE` | 泳道判定 |
| `title` | string? | 会话标题（`sessionProjections.stateOf(session,'title')`），没有标题时前端回落到 id |
| `origin` | `subagent`? | 子智能体（其输入由父智能体投递，面板不提供输入框） |
| `parentSession` / `delegationDepth` | — | 委派关系 |
| `agentPreset` / `cwd` | — | 会话配置 |
| `model` | `provider/model` | 当前模型选择 |
| `queue` | `{nextTurn,nextStep}` | 排队消息 / 转向（context）条数 |
| `pending` | `Approval[]` | 待决决定（最多历史 50 条的读面里取 pending） |

`describe(dsh/agent)` 的 `lane.states` 文档化三种状态及其允许操作，便于 AI 自己读懂泳道。

### 2.2 `dsh/approval`：待决决定对象

新增 kind（`packages/host/src/providers/approvals.js`，URI `pm://dsh/approval/<id>`），把 DSH 的两条阻塞瀑布投影成 Matter：

| 来源 | 事件 | `status.kind` |
|---|---|---|
| 工具调用审批 | `approval/request`（`ctx.approval.request`） | `tool`（`toolName`/`reason`/`callId`） |
| `ask_user_question` | `user-questions/request` | `question`（`questions[]`、`callId`、`timed`） |

生命周期：`busy`（pending）→ `ready`（allowed/rejected/cancelled/answered/unavailable）。`exact: true`：provider 的 `list()` 决定总线上的集合；已结算请求保留在内存历史里（最近 50 条，`lifecycle=ready`，供审计与“刚刚决定”的回显），**不参与泳道判定**（泳道只数 `state=pending`）。进程重启后历史清空。

动作（全部 **user-only**）：

| 动作 | 参数 | 语义 |
|---|---|---|
| `approve` | — | 工具审批放行（`allowed-once`）；对带 `intent` 的提问取 asker 命名的 approve 选项 |
| `reject` | — | 工具审批拒绝；提问取 reject 选项 |
| `answer` | `{answers:[{id,selected,custom?}]}` | 完整回答批次；必须逐一覆盖提问、选项必须是 asker 提供的标签、单选不得多选 |

### 2.3b mention 也是总线操作

`dsh/session` 增加两个动作，让「引用」不再是纯 UI 行为：

| 动作 | 参数 | 语义 |
|---|---|---|
| `prompt`（扩展） | `{text?, mentions?}` | `mentions: [{kind:'file',path} \| {kind:'session',id,label?}]` 会被渲染成与 UI 相同的 mention 文本，拼在 `text` 后面再投递 |
| `mentions` | `{mentions}` | 只渲染不发送，返回 `{text}`；R0，可用于预览/校验 |

`describe(dsh/session)` 的 `prompt.args` 与示例已列出这两条，AI 也能像 UI 一样引用文件或会话。

`describe` 标 `risk: R2`、`humanOnly: true`、`allowedIn: ['busy']`。

### 2.3 决定追踪器（`packages/host/src/approvals.js`）

```
approval/request,user-questions/request
  → tracker：先 next() 把请求交给原答案者（会话卡片 / 自动复核）
  → 同时登记 pending 表
  → Promise.race([PM 决定, 原答案者结果])
        ├─ PM 先到：把决定作为瀑布结果返回，记录 decidedBy=pm
        └─ 原答案者先到：记录 decidedBy=answerer，之后 PM 的决定被拒（CONFLICT）
```

性质：

- **纯透传**：不调用 `next()` 之外的东西；不改变没有 PM 参与时的行为。
- **先到先得**：一个请求只会被决定一次，后到的决定返回 `CONFLICT`。
- **撤销/失败即结算**：`signal.abort` → `cancelled`；答案者抛错 → `unavailable`；不会留下“永远 pending”的泳道。
- **agentless 请求不登记**：没有会话的请求只透传（没有泳道可展示）。
- **拆除即失效**：`dispose()` 摘掉两个监听器并清空待决表，旧激活无法再决定新请求。

### 2.4 权限：人才能授权

`humanOnly` 在策略层（`packages/core/src/policy.js`）双重校验：

1. `actor ∈ {human, local-operator}`；
2. `exec.humanVerified === true`。

`humanVerified` 只由**人类所在的面**设置：`/pm-rpc` 的 owner Peer（`channel.js`）与 loopback 控制台（Bearer 令牌，`console.js`）。因此：

- `pm` 工具（AI 通道）即使传 `actor:"human"` 也拿不到 `humanVerified` → `PERMISSION_DENIED`（有回归用例 L17）；
- 浏览器面板 / 本地控制台可以决定；
- AI 只能**列出**待决请求并把它们暴露给人类，不能代替人类批准。

## 3. 面板交互（`packages/host/client.js`）

全局面板从“一张仪表盘”改为四个 Tab：**概览 / 工具 / 执行记录 / 控制台**。状态条上新增「工具」按钮（有待决决定时显示计数，如 `工具 (2)`），直接打开工具 Tab（`panelStore` 共享当前 Tab，跨按钮与面板；Tab 标题在有待决时也带计数）。

### 3.1 工具 Tab

```
┌ 多智能体运行泳道   12 · IDLE 8 · RUN 1 · APPROVE 0        [刷新] [新建会话] ┐
├──────────────┬──────────────┬──────────────┤
│ IDLE   8     │ RUN    1     │ APPROVE  0   │   ← 三列泳道，列头带颜色与提示
│ ┌──────────┐ │ ┌──────────┐ │ （空泳道提示）│
│ │● 标题    │ │ │● 标题    │ │              │
│ │model · 1排队│ │ 批准/拒绝/回答 │ │              │
│ │[消息____][发送]│ │[消息____][转向]│ │              │
│ │[取消][打开]│ │ │[取消][打开]│ │ │              │
│ └──────────┘ │ └──────────┘ │              │
└──────────────┴──────────────┴──────────────┘
```

- **归档会话不进入泳道**：`dsh/agent.status.archived`（来自 Host 的 `workspaceRegistry.archivedSessionIds`）为真的卡片一律不渲染，标题栏右侧显示「已隐藏 N 个归档会话」。归档对象快照仍可通过 URI 直接读取（`meta.lifecycle = retired`）。
- **卡片 = 纯状态面**：标题（缺失回落 id）、泳道色点、模型/cwd/排队/转向数、`subagent` 标记、活动带、待决决定块。输入框、发送/转向/Timeline/Open/Cancel 全部迁到下方共享 dock（见 §3.6）。
- **Focus**：点卡片本体进入 Focus（`data-pm-card-focused=true` + `.pmv2-card-focused` 呼吸光环），底部浮出共享 dock；再点同一张卡片、点 dock 的 ×、或点面板其他空白处失焦，dock 自动向**下**隐藏。卡片内按钮/审批块/输入类控件的点击仍走自己的语义，不触发 Focus 切换。
- **APPROVE**：渲染每个待决决定——
  - 工具审批：`工具：<toolName>` + 原因 + `批准` / `拒绝`；
  - 提问：问题/标题/详情 + 选项按钮。**单题单选 + 有选项**时点选项即提交（`answer`，单条批次）；
  - 其余（多选、多题、无选项）收集为草稿，`提交` 时按题逐一发送（未作答的题以 `selected: []` 显式跳过）。
  - 决定成功后，如果会话卡片上仍有同一请求，面板会**撤回本地卡片**（`pendingInteraction.abort/delegate`），避免“已经批了但卡片还写着等待”的错位。
- **反馈**：每条操作在卡片上显示 `已发送/已转向/已批准/已拒绝/已回答/已取消` 或 `CODE: message`（`PERMISSION_DENIED` / `CONFLICT` / `NOT_FOUND` 等原样透传）；提示带 `role="status"`/`aria-live` 并自动消退。决定类操作在请求块消失后仍会在会话卡片上留下「已在此决定」。
- **防误操作**：输入框的 Enter 会先排除 IME 组词（`isComposing` / keyCode 229），不会把拼写中的拼音当消息发出；请求进行中重复点击只发一次；`取消` 需要二次确认（第一次变成「确认取消」）；单题单选的选项点击即提交，但其下方始终标注「点击选项即回答」，多选/多题则收集后用 `提交`（未选时禁用并提示「请先选择或输入答案」）；禁用按钮有 `opacity` 视觉降级。
- **上下文足够决策**：提问的 `detail`（如 plan-review 的计划正文）完整可滚动阅读，选项描述显示在按钮下方；工具审批优先显示 `displayReason` 的本地化文案，回落到审计 `reason`。
- **状态可信**：首次加载只显示「正在读取泳道…」，离线且无旧数据时只显示带原因的离线提示（不会同时显示空的泳道让人误判为「没有智能体」）；已有旧数据时离线提示为「数据可能过期」横幅。轮询带 in-flight 保护，避免慢响应回退视图。
- **子智能体**：不提供输入框（输入由父智能体投递），保留打开/决定操作。
- **卡片自带实时活动带**：RUN / APPROVE 卡片在状态行下方显示当前步骤（如「运行中 工具调用 · 12.3s」）、最近事件名，以及最近 8 个事件的高低刻线（耗时越慢刻线越高，红色=失败，脉冲=进行中）。数据来自泳道轮询顺带读取的 `dsh/event` 环，没有额外请求。
- **点卡片看时间线**：点泳道卡片本体会在**同一张卡片内**展开该会话的紧凑**运行时间轴（瀑布）**，再点一次（或卡片内「关闭」/卡片上「时间轴」按钮）收起；卡片内按钮/输入框/审批块的点击仍走各自的语义。展开的卡片有品牌色描边，按钮为 pressed 态。
- **APPROVE 泳道与待决事项置顶队列**：DSH 的 `dsh-api-remotes` 在 Host 侧先注册 `approval/request` / `user-questions/request` 的转发监听器，把请求转给浏览器后直接以客户端答案结算、**不再调用 `next()`**；PM 的 tracker 晚注册时会被饿死，导致 `status.pending` 恒空、APPROVE 泳道永远为空。修复：tracker 以 `{ prepend: true }` 注册在最外层，先 `next()` 交给远端 answerer，再用 `Promise.race` 观察结果（L02c/L02d 回归测试）。工具 Tab 顶部另有一条 **sticky 的待决事项队列**（`data-pm-decision-queue`）：跨会话汇总所有 pending 审批/提问（会话标题、工具+原因或问题正文、等待时长），可直接 批准/拒绝（工具审批与 intent 提问）、点选项回答（单题单选）、或「查看」聚焦所属卡片；点击整行也聚焦卡片；不受泳道筛选影响，决定成功后乐观隐藏、下一轮轮询移除，没有待决项时整条队列消失；「查看」在所属卡片不在屏（归档/被筛选）时回退为直接打开会话；多题提问显示「第 n/总数」进度与「还剩 N 题」，队列整行可键盘聚焦（Enter/Space 打开所属卡片），待决计数以 aria-live 播报；APPROVE 卡片活动带在挂起时显示「等待你的决定 · 时长」，泳道头部的待决数取队列全局口径并附最长等待时长。APPROVE 空泳道另显示「当前没有待决事项」+ 最近 3 条已结算决定（结果/工具或问题/距决定时长），卡片上的挂起决定块也会显示「已等待 {age}」，让安静的泳道看起来是活的。
- **聊天框内的 mention 表达（与 DSH 原生一致）**：DSH 原生 composer 是 Lexical 富文本：普通文本正常排版，引用是**原子 chip 节点**（占自身宽度参与换行），发送的仍是规范文本。chip 样式来自 `ui-conversation`：`CommandChip` 用 `ReferenceChip` 的同一套 `.reference`（`padding: 0 4px`、`border-radius: var(--dsw-radius-sm)`、业务色、透明背景）+ `display:inline-flex; align-items:baseline; gap:3px; max-width:240px`，**命令 chip 只有文字**（`/目标`，无图标、无加粗、非等宽），`ReferenceChip`（文件/文件夹/会话）才带 `ReferenceIconRegular` 14px 图标，`title` = **显示名**（不是原始拼写）。面板的 dock 是纯 textarea，因此用**透明文本 + 对齐层**复刻：textarea 仍保存/发送宿主规范文本（`@path`、带引号路径、`@[标题](dsh-session:…)`、`/命令`），文字透明、只保留主题色 caret；上方绝对定位的 `data-pm-dock-layer` 用相同字体/行高渲染同一段草稿，引用 token 用 `data-pm-ref-chip=file|folder|session|skill|command` 覆盖（命令/技能带 `data-pm-ref-token` 且无图标），隐藏的原始 token 为 chip 预留**精确宽度**，因此换行与 caret 对齐不漂移；textarea `onScroll` 同步层滚动。词法规则与宿主 `user-text-rules` + `input-trigger` 的 `detect` 一致：`@` 行首/空白后的普通或带引号路径（裁剪尾随标点、目录尾斜杠、开引号下钻中）、`@[标签](dsh-session:…)` 会话、`/词` 仅当是已知命令或技能才成 chip；`/usr/bin`、`a@b.c`、`and/or` 保持普通文本。
- **原生候选层**：`@` 与 `/` 的弹出层都按宿主 `MenuView` 复刻——**单一菜单表面**：`position:absolute; left:0; right:0; bottom:calc(100% + 4px)`（与聊天栏同宽、贴在其上方 4px）、`--dsw-menu-surface-fill` + `--dsw-menu-backdrop-filter`（背景模糊）、`--dsw-elevation-prominent`（描边重绑 `--dsw-alias-border-l1`）、`--dsw-radius-lg`、`padding: 4px`、`max-height: min(400px, 100dvh - 220px)`、`z-index:100`。行：34px 最小高度、`padding: 6px 8px`、`gap:6px`、`--dsw-radius-md`，14px 图标用 `--dsw-alias-menu-icon`，名称左对齐、英文别名（本地化标题与命令名不同才显示）与右对齐描述用 `--dsw-alias-label-tertiary`，共享**唯一高亮**（`--dsw-alias-interactive-bg-hover`，鼠标移动与 ↑/↓ 同一份）；分节标题 11px/23px 高（`--dsw-alias-label-tertiary`），分组标题同字号；加载中显示两行骨架（`--dsw-alias-bg-skeleton` + 2s 呼吸）；所有分组就绪且为空时**自动关闭**（不显示空态）；滚动视口在内部，菜单本身 `overflow:hidden`。键盘：`↑/↓` 移动、`Enter` 选中、`Tab` 在目录行上下钻（否则选中）、`Esc` 关闭；下钻后顶部出现面包屑（工作区 → … → 当前目录）。
- **`/` 菜单的数据来源**：命令描述符来自 PM 会话动作 `pm://dsh/session/<id> commands`（宿主 `commands.list(agent)`，根级面板无法使用 agent-scoped 的 `remote.commands`），因此带 `definitionId`（scoped 的 goal/plan/compact 等）与 `input.hint`。**内置命令的客户端面**按宿主 `ui-commands` 字典本地化：标题/描述/claim token 与英文别名（如 zh：目标/计划/反馈/压缩/权限/下载日志；token：目标/计划/反馈/压缩/权限/导出；空查询分节「添加」= goal、plan、feedback，「指令」= compact、permission、export + 其余目录项）。技能行来自 `remote.skills.list({sessionId})`，描述前置「仅用户」标记（`modelInvocable:false`）。`/` 只有在 token 位于行首时才提供 claim 命令（宿主 `position: 'leading'` 过滤）。顶部查询用宿主同一个 `rankByName`（name 与 label 的大小写不敏感有序子序列、前缀优先）。
- **`@` 菜单的数据来源**：文件/文件夹来自 `remote.fileReferences.list`（最多 20 条），名称 = basename（目录带 `/`）、右侧详情 = 父目录（下钻后由面包屑承担）、目录行可 Tab 下钻；会话来自 `remote.sessionReferenceResolver.candidates`（最多 50 条），子会话（`ctx.get('sessions').list` 快照里 `origin:'subagent'` 且 `parentSessionId === 当前会话`）排在「子智能体」分节，其余排在「对话」，详情 = `位置 · 相对时间`（同工作区只显示相对时间，时间取快照的 `updatedAt`）。归档会话仍不作为候选（优先客户端 Workspace 投影的归档集合，缺失时回落到泳道 `status.archived`），但不再插入额外的计数行——与原生一致，过滤是静默的。
- **选中语义**：文件 → 宿主 mention 文本（`@src/a.js`；含空格 `@"my notes.md"`；目录 `@docs/`）；会话 → `@[标题](dsh-session:<base64url(id)>)`（DSH 的 `agent/pre-step` 把它翻译成只读、不可信的「被引用会话」上下文）；技能 → `/技能名 `；**claim 命令**（goal/plan/feedback/permission，宿主声明了 `input.hint`）→ 插入**本地化 token chip**（如 `/目标 `）并显示原生灰色参数提示（`hint.goal`/`hint.plan` 用会话字典，其余用 `input.hint`），回车时把本地化 token 回译成宿主可解析的规范名（`/目标` → `/goal`）再走 `execute_command`；**无参数命令**（compact/export）选中即执行并消费 token（不发进草稿）。未知 token 回落为普通文本发送。发送键五态承担 success/error 反馈。宿主菜单里的 `file`、`model` 是客户端 contribution（非 Host 命令），面板不提供这两行（模型/effort 已在发送行）。所有文案按宿主 locale 快照的 `active` 每次调用选择本地 en/zh 字典（不依赖 `bind()` 的命名空间翻译，避免注册被拒时显示 i18n key），并订阅快照：语言切换无需刷新即重渲染；locale 服务在插件激活之后才提供时，可选注入与挂载时会重新绑定（不会冻结英文）。
- **mention 服务解析**：文件/会话/技能命名空间是**独立的 `remote.<namespace>` Cordis 服务**，面板通过可选 `ctx.inject(["remote.fileReferences"…])` 在服务挂载时拿到引用，再回退到 `ctx.get('remote.<ns>')` / `ctx["remote.<ns>"]` / `remote.<ns>` 三种读法；缺失时该分组不出现（全部缺失则菜单自动关闭），与原生「静默移除失败分组」一致。
- 轮询 2s；只读轮询走 `pm/verb list`，**不写执行记录**（`channel.js` 的 `READ_VERBS` 过滤），写操作照常入库。
- 窄宽度下泳道用 `auto-fit` 自动从三列折为两列/一列。

### 3.2 动效（motion）

动效只做“让状态变化可感知”，不做装饰。全部写在一段作用域样式里（`MOTION_CSS`，作为 `<style>` 渲染在组件子树内，卸载即移除；无全局 DOM 写入），颜色只用主题 token，时长/缓动沿用宿主约定（100–160ms，`cubic-bezier(0.2, 0.8, 0.2, 1)`）：

| 元素 | 动效 | 目的 |
|---|---|---|
| Tab 内容区 `.pmv2-body` | 140ms 淡入 + 2px 上移 | 切换 Tab 有方向感，不闪断 |
| 泳道卡片入场 `.pmv2-card` | 160ms 淡入，同泳道内每张 +24ms 错峰（最多 6 张） | 新出现的智能体不突兀 |
| **换泳道（FLIP）** | 收紧到 240ms 的 WAAPI 飞行动画：每帧记录卡片位置，换列后按前后坐标差 `translate(dx,dy) → none`，透明度 0.75→1 | IDLE/RUN/APPROVE 之间移动像“滑过去”，而不是跳过去；纯 transform，不影响布局 |
| 待决决定块 `.pmv2-approval` | 1.2s 一次性警示光环（box-shadow 扩散） | 新审批出现时抓住注意，不循环、不打扰 |
| RUN 泳道圆点 `.pmv2-dot-run` | 2s 呼吸（透明度 1↔0.45，循环） | 唯一持续动效，表示“正在跑” |
| 计数变化 `.pmv2-count` | 200ms pop（scale 0.72→1，key 变化触发） | 泳道人数/待决数变化可感知 |
| 操作成功卡片 | 620ms 绿色光环一次（`.pmv2-card-flash`） | 已发送/已转向这类“没有请求块消失”的动作也有反馈 |
| 已决定的请求 | 乐观移除：决定成功即刻从泳道消失，不等 2s 轮询；总线不再列出该 id 时清掉记录 | 点了就消失，避免“批了还挂着” |
| **卡片 Focus** `.pmv2-card-focused` | 2.4s 呼吸光环（box-shadow 1px↔4px，品牌色），聚焦即开始；离开 Focus 立即停止 | 明确“dock 正在驱动哪张卡片”，且不打扰其他卡片 |
| **共享 dock 浮出/下滑** | 作为 Tools 列页脚（相对 `pmv2-body` 的 50% 宽、居中、距底 12px），宽度自动跟随面板宽度；三行统一在一个带底容器内；打开 220ms 从底部上浮（`pmv2-dock-in`：translateY 18px + 淡入）；关闭 `transform: translateY(calc(100% + 16px))` + 透明度 180ms 过渡后卸载 | “从底部浮出、向下隐藏”的手感，关闭也不闪断 |
| 按钮 / 输入框 | 背景/边框/颜色/透明度 100–120ms 过渡；hover 亮度 +6%；active 下移 1px；`focus-visible` 主题焦点环 | 操作有即时反馈，键盘可见 |
| 禁用态 | 透明度过渡 + `opacity 0.55` | 禁用不再“看起来能点” |

实现约束：动效只用 **Web Animations API + 一段作用域 CSS**，不引第三方库；FLIP 只改 `transform`/`opacity`，不读也不写布局；`motionAllowed()` 与 `@media (prefers-reduced-motion: reduce)` 双重把关（JS 侧 `flipCards()` 在 reduce 时直接跳过）。没有做：弹簧/惯性、视差、滚动联动、卡片跨列时的焦点迁移——前三个在 2s 轮询的列表里容易抖，最后一个需要跨父节点保留 DOM（当前三列各自独立堆叠，换列即重挂载，**焦点会丢**；只在你刚发完消息时发生，影响很小）。

### 3.3 概览 Tab

健康（`/pm/monitor` 的 ready/reasons）、统计卡（对象/种类/执行/保留/待决/绑定）、告警列表、最近事件。待决数来自 `metrics.approvals.pending`。

### 3.4 对话运行时间线（瀑布）

在 dock 里点 **Timeline** 后，在**当前 Focus 卡片内部**展开的 `data-pm-waterfall` 区块（`data-pm-card-activity` 是收起时的活动带），数据来自 DSH Host 事件桥（`dsh/event`，29 个精选事件，200 条有界环）：

| 行内元素 | 含义 |
|---|---|
| `+0ms / +1.4s` | 相对该会话第一条事件的偏移 |
| 事件名 | 本地化标签（代理状态 / 工具调用 / 会话落盘 / 审批请求 / 子代理开始 …） |
| 横条 | 有耗时的 waterfall 事件按比例绘制；未结束的 `start` 显示为「运行中」脉冲条（全宽、半透明） |
| 详情 | 脱敏身份事实（工具名、callId、状态、错误码……） |
| 右侧 `28ms` | 该次 waterfall 的实测耗时（`next()` 前后计时） |

- **配对规则**：同名 + 同 `callId/id/sessionId` 的 `start`/`end` 合并为一行；只有 start 的行保持 running；孤立的 end（start 已被环淘汰）单独成行但仍显示耗时。
- **数据通道**：泳道每 2s 的轮询同时读 `dsh/agent` 与 `dsh/event`（都是**读动词**，`READ_VERBS` 不写执行账本）；客户端按 `facts.sessionId/agentId/parentSessionId` 过滤后再配对——所以卡片活动带与时间线都只含本会话，且不会因为轮询污染 ledger。
- **其他入口**：Console `events <target> [limit=N]` 打印同样内容；总线 `pm invoke pm://dsh/session/<id> events {limit}` 返回 `{sessionId,count,ring,events[]}`，AI/MCP 也能读。

### 3.5 工具栏与筛选（泳道上方一行）

泳道上方保留**一行**，只有左右两个**无底色图标按钮**（`pmv2-icon-button`：默认透明、无边框，悬停或展开时才出现主题色底色；`aria-expanded` 同步），中间放其余内容。

| 控件 | 行为 |
|---|---|
| 左：三横杠（`data-pm-actions-toggle`） | 打开**不透明**主操作弹层（`data-pm-actions-menu`）：`New Session`、`Refresh`。弹层宽 ≥224px、行高 ≥34px、内边距 6px，使用 DSH 真实主题 token `--dsw-alias-bg-layer-2 / bg-base`（末级 `#ffffff` 兜底，不再透出泳道），文字显式 `--dsw-alias-label-primary`，行悬停有主题色背景（`.pmv2-menu-item:hover`）。点击外部或选中任一项后关闭；120ms 入场动效 |
| 右：筛选图标（`data-pm-filter-toggle`） | 收起态是**自上而下由长到短、同一竖直轴中心对称的三条横线**（宽 12 / 8.5 / 5，`x = 8 - w/2`，`data-pm-filter-icon=closed`）；点击在下方渲染**无底色筛选行**（无背景、无边框，控件直接落在面板底色上，与上方两个 ghost 图标一致）并变为**向上箭头**（`=open`），再点关闭恢复三横线 |

两个图标之间保持**留空**（`data-pm-toolbar-middle` 仅是 flex 占位）：标题、会话计数、泳道色点等都不再出现在这一行。生效筛选数徽标（`data-pm-toolbar-filtered`）与归档会话提示（`data-pm-archived-hidden`）放进了筛选栏尾部。

筛选栏（`data-pm-filters`）参数：

| 参数 | 锚点 | 语义 |
|---|---|---|
| 泳道开关（IDLE/RUN/APPROVE） | `data-pm-filter-lane` | 多选；关掉的泳道整列隐藏（含卡片），全部关掉时显示「筛选把所有泳道都隐藏了」 |
| 子代理 | `data-pm-filter-subagents` | 关掉后隐藏 `origin=subagent` 卡片 |
| 仅有活动 | `data-pm-filter-active` | 只保留事件环里有事件的会话（配合卡片活动带使用） |
| 搜索 | `data-pm-filter-query` | 按标题/cwd/模型/session id 子串过滤，大小写不敏感 |
| 重置 | `data-pm-filter-reset` | 恢复默认 |

筛选只作用于已渲染视图，不改动数据；中间概览的 `显示/总数` 与筛选徽标会随筛选变化。筛选后无卡片时每列显示「没有卡片符合筛选条件」。

### 3.6 共享聊天浮层（dock）

卡片不再各自带输入框；聊天能力集中在 Tools 面板底部的**共享 dock**，只在有 Focus 卡片时出现。标题在框外，**三行内容由同一个带底容器（`data-pm-dock-surface`：`bg-layer-2` 底 + `border-l1` 边 + 圆角 + 上浮阴影）统一包裹**，不再给每个控件单独的胶囊；不再用 viewport fixed：ToolsTab 变成 `height:100%` 的 flex 列——内部 `data-pm-tools-scroll`（`flex:1; min-height:0; overflow:auto`）滚动泳道内容，dock 作为**同列的页脚**（`position:relative`、`width:50%`、`alignSelf:center`、`marginBottom:12`）。宽度百分比相对 `pmv2-body` 计算，因此面板变宽/变窄、侧栏展开收起时会**自动跟随**，与页面宽度无关；`.pmv2-body` 设 `flex:1; min-height:0` 且入场只用 opacity（无 transform）；220ms 从底部浮出、失焦 180ms 下滑隐藏（`data-pm-dock` / `data-pm-dock-state=open|closed`）。Tools 列表底部留 200px padding，保证最后一行可滚动到浮层之上。

内含式三行 + 框外标题（无关闭按钮，点卡片/点外部关闭）：

| 区域 | 元素 | 行为 |
|---|---|---|
| 输入行 | `data-pm-dock-input` | **4 行 textarea**（rows=4，无边框、无拖拽缩放空间，落在统一容器里）；`@`/`/` 原生候选层（分组 + 图标 + 描述 + Tab 下钻 + 面包屑 + 骨架）、原生 mention chip 覆盖层（`data-pm-dock-layer` / `data-pm-ref-chip`）、claim 命令的灰色参数提示（`data-pm-dock-hint`）、IME 保护、**Enter 发送 / Shift+Enter 换行** |
| 发送行 | `data-pm-dock-actions-row` | **左右对称**：左下角依次 **模型选择** `data-pm-dock-model`（按供应商 `<optgroup>` 分组、只渲染模型名）+ **思考深度** `data-pm-dock-effort`（取自该路由 `reasoning.efforts`，无元数据时不渲染），中间 `data-pm-dock-row-spacer` 撑开，右下角依次 ▲/▼ 三角触发器 `data-pm-dock-more`（`more-state=closed|open`，正上方弹出 排队/转向/注入 与 Timeline/Open/Cancel）+ 紧凑胶囊发送键 `data-pm-dock-send`（深底浅字、五态；发送中保持深底浅字 + spinner）。切换模型/effort 时两框 `disabled`+`aria-busy`、行上 `data-pm-dock-switching=model|effort` 并显示 spinner |
| 反馈 | 无独立状态行 | dock 不再渲染任何 `role="status"` 通知（不再有底部 working/model-switched 提示）——结果反馈只通过按钮五态与卡片 flash 动效隐含表达；子代理与 APPROVE 卡片只显示提示（输入解锁在请求结算后） |

焦点规则：点卡片 → Focus + dock 打开；点同一卡片 / 面板其他空白处 → 失焦，dock 下滑（无关闭按钮）。Focus 卡片带品牌色描边与 2.4s 呼吸光环（`data-pm-card-focused`）。

## 4. 数据流## 4. 数据流## 4. 数据流

```
浏览器面板
  └─ POST /pm-rpc/pm/verb  {verb:'list', args:{kind:'dsh/agent'}}
       → DSH 路由 auth:required（owner Peer；旧宿主回退 connection.admit） → PmHub.list → dsh/agent.status.lane/pending
  └─ POST /pm-rpc/pm/verb  {verb:'invoke', args:{uri:'pm://dsh/approval/apr-…', action:'approve'}}
       → exec {actor:'human', humanVerified:true} → L3 策略（humanOnly 通过）
       → approvals.tracker.decide → 结算 DSH 瀑布（会话卡片侧收到 abort/delegate）
       → 工具调用/提问解除阻塞 → 泳道回到 RUN/IDLE
```

## 5. 验证

离线：`tests/pm.lanes.test.mjs`（50 项）覆盖泳道派生、追踪器竞态/撤销/失败/拆除、批次校验、`intent` 批准/拒绝、`describe`、策略（AI/自动/伪造 actor 全部拒绝）、provider 生命周期；`pm.client.test.mjs`（188 项，K18–K59）用可执行 React 桩渲染工具 Tab，断言三泳道分组与卡片状态面、Focus/dock 开合与失焦下滑、发送/转向/注入三模式、模型切换、批准/拒绝/回答/批次/二次确认取消/打开/新建的实际 `pm/verb` 请求与错误提示、本地卡片撤回（无 callId 时不撤回）、IME 组词 Enter 不发送、重复提交只发一次、归档会话过滤、**原生 mention 候选层与表达**（`@` 文件/子智能体/对话分组与行结构、目录 Tab 下钻与面包屑、`/` 添加/指令/技能分组与内置命令本地化面、加载骨架、共享高亮、claim 命令插 chip+参数提示并回译规范名、无参数命令选中即执行、纯函数覆盖 `mentionToken` 边界/`rankByName`/相对时间/字符面映射）、加载/离线状态与待决计数徽标、动效层（样式表在子树内、只用主题 token、卡片错峰、待决光环、RUN 呼吸点、reduced-motion 覆盖），FLIP 的纯函数测试（首次记录/未移动不动画/位移换算/无 WAAPI 退化/reduce 抑制/卸载清理），以及卡片活动带（running/最近事件/刻线/IDLE 不显示）与卡内联时间线瀑布（含 running/耗时行、切换/关闭、只读轮询）与行配对/过滤纯函数。

线上（DSH Web profile，2026-12-11）：
- `/pm/monitor` → `metrics.approvals = {pending:0,...}`，`providers=25`，`ready=true`；`/pm/healthz` 200、`/pm/readyz` 200。
- `/pm/objects?kind=dsh/agent` → 9 个 live agent，`lane` 实时派生（8×IDLE、1×RUN），带 `title`（如 `ProgramatterConsole`）、`model`、`queue`、`pending=[]`、`cwd`、`seq`。
- `/pm/objects?kind=dsh/approval` → 0 条（当前没有阻塞决定）；`/pm/status` 的 `kinds` 为 25，含 `dsh/approval`；`pm describe dsh/approval` 返回三个动作且均带 `humanOnly: true`。
- 面板客户端 bundle（rev `0d542b50a49c`；仓库 932334 字节、线上 932336 字节（loader 追加一个 `;` 行，去掉该行与 sourceMappingURL 后与仓库逐字节一致）；v3 起面板为五阶段管道，本段列出的 `data-pm-*` 属性是 dock/mention/卡片的公共部分）已含 `data-pm-lane-card`、`data-pm-card-focused`、`data-pm-dock`、`data-pm-dock-mode`、`data-pm-dock-model`、`data-pm-dock-effort`、`data-pm-dock-switching`、`data-pm-dock-actions-row`、`data-pm-dock-row-spacer`、`data-pm-dock-input`、`data-pm-dock-layer`、`data-pm-dock-hint`、`data-pm-dock-send`、`data-pm-dock-send-state`、`data-pm-dock-surface`、`data-pm-dock-more`、`data-pm-dock-more-state`、`data-pm-dock-action`、`data-pm-dock-mode-option`、`data-pm-ref-chip`、`data-pm-ref-token`、`data-pm-mention-menu`、`data-pm-mention-kind`、`data-pm-mention-group`、`data-pm-mention-section`、`data-pm-mention-row`、`data-pm-mention-active`、`data-pm-mention-count`、`data-pm-mention-loading`、`data-pm-mention-drill`、`data-pm-mention-crumb`、`data-pm-mention-crumbs`、`data-pm-decision-queue`、`data-pm-decision-queue-count`、`data-pm-decision`、`data-pm-decision-kind`、`data-pm-decision-action`、`data-pm-waterfall`、`data-pm-actions-toggle`、`data-pm-filter-toggle`、`data-pm-filters`，即 Focus、共享 dock、模式/模型切换、卡内瀑布、原生 mention 候选层/chip 与筛选都已在页面加载（浏览器需刷新一次以取新 bundle）。
- **归档过滤实测**：总线上的 9 个 live agent 里有 6 个 `status.archived=true`（`meta.lifecycle=retired`），面板只渲染剩下 3 个并在标题栏提示「已隐藏 6 个归档会话」；归档对象仍可按 URI 直接读取。
- **mention/命令实测**：`pm invoke pm://dsh/session/<id> mentions {mentions:[…]}` 返回 `@"src/my notes.md" @[归档 run](dsh-session:InNlc3Npb24tMGEyMDdhZGMtODFmMS00MjBhLWIxNjYtYWE2MGI3ZTJkYTRmIg)`，即与 UI 完全相同的 mention 文本；对 live 会话调用 `commands` 动作拿到 6 个描述符（compact/export/feedback/goal/permission/plan），每个都带 `definitionId` 与 `input.hint`（goal/plan/feedback/permission 因此成为 claim 命令），与宿主 `ui-commands` 的本地化面一一对应；`execute_command` 传 `/goal` 返回 success，传本地化 `/目标` 返回 `NOT_FOUND`——这正是客户端必须在发送前把 token 回译成规范名的原因（原生 composer 也只发送规范行）。

- **时间线实测**：`pm invoke pm://dsh/session/<id> events` 返回 `{count,ring,events[]}`；一次真实 bash 调用记录为 `tools/execute start → end durationMs=28 ok=true`，一次 `pm` 工具调用为 `795ms`，即面板瀑布里的横条就是这对 start/end 的实测耗时。Console `events <target> limit=6` 打印同一份偏移时间线。
## 6. 已知限制

- **决定必须发生在 owner 浏览器或本地控制台**：AI 不能被授予 `humanOnly`；这是设计，不是缺陷。
- **待决历史只在内存**：进程重启后不保留已结算记录（会话日志里的 `approval/asked|decided` 仍在，可作为后续读面）。
- **卡片撤回是尽力而为**：只处理当前会话 pendingInteraction 的同一 callId；不同 UI 组合下可能保留旧卡片，重新渲染即消失。
- **跨会话聚合**：泳道列出总线上的全部 live agent；已归档会话不在其中。
- **子智能体输入**：面板不给子智能体发消息（DSH 要求走 subagent 通道），只做观察与决定。
