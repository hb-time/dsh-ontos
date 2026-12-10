# 09 · PM 化向导：十二步法

> 适用于任何对象：一个 REST API、一个前端功能、一个 CLI 工具、一台仪器、一整条产线。
> 每一步都有**输入、动作、产出物、关卡（Gate）**。只有通过关卡，才能进入下一步。
> 工作表模板见 [templates/worksheet.md](templates/worksheet.md)。

```mermaid
flowchart LR
  S0["0 定范围"] --> S1["1 盘点"] --> S2["2 抽名词"] --> S3["3 定址"] --> S4["4 建状态"] --> S5["5 生命周期"]
  S5 --> S6["6 Trait"] --> S7["7 动作与风险"] --> S8["8 关系与焦点"] --> S9["9 安全分析"] --> S10["10 意图"] --> S11["11 实现 + 仿真"] --> S12["12 验收与准入"]
```

---

### 步骤 0 · 定范围（Scope）
- **动作**：明确目标系统的边界、使用方（人 / AI / 自动化）、目标成熟度（L1–L5），以及是否涉及硬件。
- **产出**：一段话的目标说明，加上 Pack 名称（先在注册表中检查是否重名）。
- **关卡**：范围内没有“需要硬实时闭环”的部分；如果有，必须在这里切出去，留在设备侧（01 §1.3）。

### 步骤 1 · 盘点能力（Inventory）
- **输入**：API 文档或 OpenAPI、CLI 的 `--help`、UI 截图、设备手册或寄存器表、现有代码。
- **动作**：列出全部入口。

| 入口 | 类型（API / CLI / UI / 寄存器 / 事件） | 输入 | 输出 / 副作用 | 读 / 写 | 耗时 | 可逆？ | 频率 |
|---|---|---|---|---|---|---|---|

- **产出**：能力清单。
- **关卡**：写入口全部列全。可以按照以下方法交叉核对：代码中所有改状态的函数、UI 中所有按钮和表单、设备手册中所有可写参数。

### 步骤 2 · 抽名词（Nounify）
- **动作**：对每个入口问“它在操作什么”。归并出 kind，判断哪些应该是 kind、哪些应该是 prop、哪些应该是 `#subpath`（参见 11 章的决策表）。
- **技巧**：
  - URL 资源段、设备手册的章节标题、UI 中可以被选中的区域，都是 kind 的候选；
  - 没有主语的操作，挂到容器上；
  - 耗时的过程，建成 `job`；
  - 高频数据，建成 `Streamable` 流对象。
- **产出**：kind 表 `| kind | 一句话定义 | 实例数量级 | 是否有物理实体 |`。
- **关卡**：步骤 1 中的每个入口都能归到某个 kind 上。

### 步骤 3 · 定址（Address）
- **动作**：为每个 kind 写 URI 模板，选择稳定 id，定义别名（`@active`、`@default`），以及 v1 遗留别名。
- **产出**：URI 表。
- **关卡**：三问全部通过——人能读懂吗？重启、重新插拔之后还是同一个吗？会和其他 Pack 撞名吗？

### 步骤 4 · 建状态（Spec / Status / 类型）
- **动作**：
  1. 选定每个 kind 的 `reconcile` 模式（direct / async / observe）；
  2. 把字段分成 spec（可写的期望）和 status（观测到的事实）；
  3. 给每个字段写 FieldSpec：类型、单位、量程、步进、容差、maxAge、volatile、safeValue；
  4. 选定同步策略（push / poll / on-demand / full-sync）和周期。
- **产出**：字段表，即 Manifest 中的 `fields`。
- **关卡**：所有物理量都有单位；所有 async 可写字段都有容差；高频字段已经标记为 volatile，或者已经移到流对象中。

### 步骤 5 · 生命周期（Lifecycle）
- **动作**：画出 kind 的状态机，把子状态映射到标准状态，并给每个动作写 `allowedIn`。
- **产出**：状态图，以及 Manifest 中的 `lifecycle`。
- **关卡**：`offline`、`fault`、`safe`（如果有硬件）这三个状态的进入条件和退出条件都写清楚了。

### 步骤 6 · 选 Trait（Interfaces）
- **动作**：对照标准 Trait 库（02 §2.6.2）勾选。不足的部分，先考虑能否组合现有 trait，最后才定义私有 trait。
- **产出**：`traits` 列表。
- **关卡**：R3 及以上的执行器都已经包含 `Stoppable`；能被 UI 选中的对象都已经包含 `Focusable`。

### 步骤 7 · 动作与风险（Verbs & Risk）
- **动作**：
  1. 把每个写入口映射到 `create / update / delete / invoke` 之一。判定方法：结果能写成目标状态的，用 update；其余用 invoke；
  2. 给每个动作写：`risk`、`idempotent`、`allowedIn`、`args`（带类型和单位）、`returns`（是否为 job）、`compensate`、`rateLimit`；
  3. 耗时超过 2 s 的动作改为返回 job。
- **产出**：动作表，即 Manifest 中的 `actions`。
- **关卡**：没有遗漏的写入口；没有用 update 伪装的过程；每个动作都写明了 compensate（可以写 none）。

### 步骤 8 · 关系与焦点（Relations & Focus）
- **动作**：给每个 kind 写 `belongs_to`，补充 `connected_to`、`depends_on`、`controls` 等关系；对可见对象，设计 UI 选中和 `setActivated` 的双向同步。
- **产出**：关系图和焦点同步说明。
- **关卡**：从任意一个对象出发，都能沿着 `belongs_to` 走到根对象。

### 步骤 9 · 安全分析（Safety）——风险等级 ≥ R2 时必做
- **动作**：按 06 §6.9 填写 PM-HAZOP-lite 表；为每个 R3 / R4 kind 定义 safeState、watchdog、interlocks、envelope；确定审批策略。
- **产出**：`SAFETY.md`，以及 Manifest 中的 `safeState`、`watchdog`、`interlocks`。
- **关卡**：每一行“偏离”都至少有一项保护措施；硬件危险项必须有**独立于软件**的保护。

### 步骤 10 · 意图（Intents）
- **动作**：收集用户最常说的 5–10 句话，为每句写成意图模板，包含 `patterns`、`params`（带类型）、`plan`、`verify`、`explain`。如果是跨 Pack 的意图，放进组合 Pack。
- **产出**：Manifest 中的 `intents`。
- **关卡**：每个意图都能通过 `console_plan` 生成合法的 plan，并且 plan 的最高风险等级符合预期。

### 步骤 11 · 实现与仿真（Build）
- **动作**：
  1. 按 Transport / Driver / Provider 三层实现（05 章）；
  2. 实现仿真 Driver 或仿真 Provider（硬件必须有），包括时间特性和故障注入；
  3. 实现回流：人工操作和设备侧变化都要回写到总线；
  4. 实现 `resync` 和 `toSafeState`。
- **产出**：代码和 `pm.pack.yaml`。
- **关卡**：Manifest 通过 V1–V8 校验（07 §7.2.1）。

### 步骤 12 · 验收与准入（Admission）
- **动作**：运行一致性测试套件（10 §10.2），先在 `sim` 模式下全量运行，再在 `real` 模式下运行冒烟测试；补齐监控规则；确认目标成熟度等级下的全部清单项。
- **产出**：测试报告、成熟度认定、CHANGELOG。
- **关卡**：达到 10 §10.5 中目标等级的准入条件。**L5（允许 AI 接管）需要人工评审签字。**

---

## 9.1 快速路径：纯软件、低风险对象

对于 R0 / R1 的纯软件对象（例如一个 UI 面板、一个只读 API），可以压缩成五步：

1. 抽名词并定址（步骤 2–3）；
2. 写 direct 模式的 spec 字段（步骤 4）；
3. 映射动作（步骤 7），所有动作都是 R0 或 R1；
4. 写 `belongs_to` 和焦点同步（步骤 8）；
5. 运行一致性测试中的 Core 和回流部分。

目标成熟度为 L3。完成时间参考：一个中等规模的 UI 功能约需半天。

## 9.2 常见卡点与处理

| 卡点 | 处理 |
|---|---|
| “这个 API 没有资源概念，全是 RPC” | 以返回值或修改对象为线索反推名词；实在找不到，就挂到 `service` 容器上，作为 invoke |
| “设备没有读回能力（开环）” | `reconcile: async`，status 由下发命令推断，quality 恒为 `uncertain`，并且在 Manifest 中显式声明 `openLoop: true` |
| “UI 状态分散在各个组件里” | 先引入一个集中的状态切片（slice），由 Provider 只对接这个切片 |
| “id 不稳定（自增或临时）” | 用业务键加上内容哈希来派生 id，并维护映射表；实在没有办法时，在 `meta` 中注明 `ephemeral: true` |
| “动作太多（上百个）” | 按 trait 归类；参数化合并，例如把 `set_x` / `set_y` 合并为 `update`；低频动作放进 `invoke('advanced', {op})` 并在 describe 中列出 |
| “外部系统有自己的权限体系” | PM 策略和外部权限**同时**生效（取交集）；外部返回 403 时映射为 `PERMISSION_DENIED`，并在 `details` 中注明 `source=external` |
