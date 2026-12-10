# 13 · 从 v1 到 v2 的迁移路线（基于 HB PCB Designer 实仓）

本章基于当前仓库的 v1 实现给出可落地的分阶段迁移方案，保证**向后兼容、零停机演进**。

涉及的现有源码：
- [program_matter.js](file:///home/lipo/projects/pcb-builder/librepcb-studio/web/js/program_matter.js)（L1 运行时、EDA 状态同步、库 Provider、监控规则）
- [pm_space.js](file:///home/lipo/projects/pcb-builder/librepcb-studio/web/js/pm_space.js)（L2 前端空间、面板、视口、悬浮 HUD）
- [pm_console.js](file:///home/lipo/projects/pcb-builder/librepcb-studio/web/js/pm_console.js)（L3 Console DSL、意图分解、接管与小怪兽状态机）
- [mcp_server.cpp](file:///home/lipo/projects/pcb-builder/librepcb-studio/engine/src/mcp_server.cpp)（L4 C++17 MCP Server）

---

## 13.1 现状与 v2 差距总览

| 维度 | v1 现状 | v2 目标 | 迁移难度 |
|---|---|---|---|
| URI 格式 | `pm://<kind>/<id>`，全局平铺 | `pm://<pack>/<kind>/<id>` + 遗留短名解析表 | 低 |
| 对象结构 | 单一 `props`，无 `spec/status` 区分 | `spec / status / meta`，保留 `props` 只读合并视图 | 中 |
| Diff 算法 | `computeDiff` 逐键 `JSON.stringify` | 字段浅比较 + 大字段哈希 + 忽略 `volatile` | 低 |
| 扩展机制 | `registerKindProvider(kind, prov)` | `registerPack(manifest, {providers, drivers, binding})` | 中 |
| 自描述 | 动作写死在 `if (action === ...)` 分支 | Manifest 声明 + `describe()` + `matter_describe` | 低 |
| 并发与锁 | 全局接管蒙版（无 TTL、无租约） | 范围租约（带 TTL 和抢占）+ `ifVersion` 乐观锁 | 中 |
| 焦点 | 全局单点 `pm://active` | 按会话隔离 `pm://session/<sid>/active`，支持跟随 | 低 |
| 结果结构 | 自由格式 `{ok, error, ...}` | 标准 Result Envelope（`code / retryable / hint`） | 低 |
| MCP 工具 | 9 个（含领域专用的 `eda_verify`） | ≤ 12 个通用工具；`eda_verify` 退化为别名 | 低 |
| 持久化 | 内存 300 条环形缓冲 | 热窗口保留 + 追加事件日志 + 重启 `resync` | 中 |

---

## 13.2 现有对象拆分与归属（Pack 切分）

将现有 14 个 kind 按边界拆分为 **4 个 Pack**：

| Pack | 包含的 kind（v1 → v2） | 遗留短名映射 | 备注 |
|---|---|---|---|
| `eda` | `project`、`board`、`component`、`net`、`trace`、`via`、`wire`、`annotation` | `pm://component/{id}` → `pm://eda/component/{id}`；`pm://project/active` → `pm://eda/project/@active` | 权威源为 C++17 引擎，`full-sync` + 局部更新 |
| `lib` | `library_catalog`、`library` | `pm://library/catalog` → `pm://lib/catalog/@default` | 从 `program_matter.js` 中抽离为独立 Pack |
| `ui` | `ui_space`、`ui_panel`、`ui_viewport`、`ui_widget`（对应 `pm_space.js`） | `pm://space/workspace` → `pm://ui/space/workspace` | direct 模式，含回流与焦点同步 |
| `hub` | `console`、`monitor`、`workspace`（合并进 `hub/self` 或 `ui/space`）+ 新增 `job`、`lease`、`session`、`approval`、`safety` | `pm://console/main` → `pm://hub/console/main` | 运行时内置核心 Pack |

---

## 13.3 现有动作与 Console 指令映射

### 13.3.1 现有 22 个动作的归属与改造

| v1 动作 | v2 归属 | 改造要点 |
|---|---|---|
| `erc` / `drc` | `eda/project` 的 `verify(level)`（`Verifiable` trait） | 保留 `erc` / `drc` 作为快捷别名；返回结构化违规列表 |
| `autoroute` / `reroute` / `reroute_net` | `eda/project` / `board` / `net` / `trace` | 耗时 > 2 s 时改为返回 `pm://hub/job/<id>`（`Runnable` trait） |
| `clear_traces` | `eda/board` / `eda/net` | 标注 `risk: R1`、`compensate`（快照恢复） |
| `add_plane` / `set_mask` / `autolabel` / `save` | `eda/board` / `eda/project` | 明确 `risk`、`args` schema；`set_mask` 改为 `update spec.solderResist` |
| `rotate` / `flip` / `connect` / `focus` | `eda/component` | `rotate` / `flip` 既可 `update spec`，也可保留为相对动作 `invoke`；`focus` 归入 `Focusable` trait |
| `toggle_layer` / `widen` | `eda/trace` | 改为 `update spec.layer / spec.width`（带 `mm`/`mil` 单位），保留快捷 `invoke` |
| `refresh` / `search` / `batch_import` / `import_common` / `import_pack` / `export_pack` / `export` | `lib/catalog` / `lib/library` | `export_pack` 返回 `blob://`；`batch_import` 返回 `job` |

### 13.3.2 现有 Console 指令切分

`pm_console.js` 中注册的 35 条指令在 v2 中清晰分为两层：
- **核心原语（内置于 L4 Console）**：`get`、`list`、`query`、`create`、`set`、`call`、`delete`、`watch`、`unwatch`、`monitor`、`active`、`help`（新增 `describe`、`rel`、`lease`、`plan`、`dry`、`batch`）。
- **Pack 贡献的意图模板（从 `pm_console.js` 移入各自 `pm.pack.yaml`）**：
  - `eda` Pack：`new`、`place`、`connect`、`check`、`autoroute`、`reroute`、`save`、`title`、`annotate`、`plane`、`sch_box`、`sch_title`、`autolabel`
  - `lib` Pack：`lib`
  - `ui` Pack：`open`、`inspect`、`focus`、`mask`、`theme`、`zen`、`hud`、`notify`
  - `hub` Pack：`tunnel`

> [!IMPORTANT]
> 迁移后，`pm_console.js` 不再包含任何 PCB 领域硬编码，变成完全通用的意图解析与执行引擎。

---

## 13.4 四阶段迁移路线

### Phase 1：不破坏兼容的基础升级（1–2 周）
1. **结果信封标准化**：在 `ProgramMatterRuntime` 中引入 `ok/code/message/retryable/hint/trace` 包装，保留原有字段兼容旧前端。
2. **URI 解析升级**：支持 `pm://<pack>/<kind>/<id>`，内置 `legacy.aliases` 映射表；遇到旧 URI 时正常解析并在 `warnings` 中提示。
3. **新增 `describe()` 与 `matter_describe`**：先从静态元数据表生成，MCP Server 新增第 10 个工具 `matter_describe`。
4. **Diff 优化**：将 `computeDiff` 改为按字段浅比较 + 跳过 `volatile` 字段。

### Phase 2：Pack 化与 Manifest 驱动（2–3 周）
1. 实现 `PM.registerPack(manifest, opts)` 与 Manifest 校验器（V1–V8）。
2. 将 `lib`、`ui`、`eda` 依次拆出为独立 Pack 目录，编写 `pm.pack.yaml`（参考 [examples/eda.pack.yaml](examples/eda.pack.yaml)、[examples/ui.pack.yaml](examples/ui.pack.yaml)）。
3. 将 `pm_console.js` 中的领域指令迁移为各 Pack Manifest 的 `intents`。
4. 改造 `mcp_server.cpp`：将 `eda_verify` 标记为 deprecated 别名，转发到 `matter_crud(invoke, verify)`；补齐 HTTP 鉴权头校验。

### Phase 3：状态分离、租约与任务（2–3 周）
1. Handle 拆分为 `spec / status / meta`，为 `props` 提供只读 getter 兼容层。
2. 引入 `pm://hub/job/*`，将 `autoroute`、`batch_import` 等耗时操作接入 Job Manager。
3. 引入 `lease` 和 `ifVersion` 乐观锁；把 `notify_dev_start / end` 重构为 `session_control` + 范围租约（带 TTL 与“立即接回”抢占）。
4. 焦点按 `session` 隔离，支持 AI 会话跟随人类会话焦点。

### Phase 4：策略、安全与硬件扩展就绪（按需推进）
1. 接入 L3 策略层（风险分级 R0–R4、互锁引擎、审批单 `pm://hub/approval/*`、`taint` 标记）。
2. 事件日志持久化（本地 SQLite / IndexedDB）与启动 `resync`。
3. 接入首个硬件 Pack（例如实验室可编程电源 `bench`，参考 [examples/bench.pack.yaml](examples/bench.pack.yaml)），验证 `async` 调和、仿真绑定（`sim`）、看门狗与急停链路。
4. 落地一致性测试套件，纳入 CI 门禁。
