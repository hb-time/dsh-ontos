# 12 · 场景配方（Recipes）

每个配方都包含：**映射表**、**关键 Manifest 片段**和**注意事项**。完整的 Manifest 示例见 [examples/](examples/)。

---

## R1 · REST API（以 GitHub Issues 为例）

| API 元素 | Matter 映射 |
|---|---|
| `/repos/{o}/{r}` | `gh/repo`，URI 为 `pm://gh/repo/{o}.{r}` |
| `/repos/{o}/{r}/issues/{n}` | `gh/issue`，URI 为 `pm://gh/issue/{o}.{r}.{n}`，`reconcile: direct`（PATCH 返回后即可读回新状态） |
| `GET` 列表 | `list` 采用 on-demand 加分页，只 upsert 访问过的对象 |
| `PATCH` | `update`：spec 包含 `title`、`state`、`labels`、`assignees` |
| `POST /comments` | `invoke comment`：R2（对外可见），`compensate: { action: delete_comment }` |
| Webhook | push 同步；收到 `issues.edited` 后 upsert |
| 速率限制 | 映射为 `RATE_LIMITED`，并带上 `retryAfter` |

**注意**：
- issue 正文和评论属于外部数据，要标记 `taint: external`（06 §6.8）。
- 把 OpenAPI 当作步骤 1 的输入，资源段可以半自动地生成 kind 草稿。

---

## R2 · 前端功能（以“导出对话框”为例）

| 前端元素 | Matter |
|---|---|
| 导出对话框 | `ui/dialog`，URI 为 `pm://ui/dialog/export`，`direct` |
| 对话框的显示与隐藏、当前步骤 | `spec.open`、`spec.step` |
| 表单字段 | `spec.values = {format, layers, scale}`，每个字段都带 FieldSpec（例如 `format` 为 enum 类型） |
| 校验错误 | `status.errors` |
| “导出”按钮 | `invoke submit` → 返回 job（`produced_by` 指向这个对话框）→ 产物为 `blob://` |
| “取消” | `update {open:false}` |

```yaml
- kind: dialog
  uri: "pm://ui/dialog/{name}"
  reconcile: direct
  traits: [Visible, Focusable]
  fields:
    spec.open:   { type: bool, access: rw, risk: R0 }
    spec.values: { type: object, access: rw, risk: R1 }
    status.errors: { type: array, access: r }
  actions:
    submit: { risk: R1, returns: job, allowedIn: [ready] }
```

**注意**：
- 用户手动填写表单时，也要回流到 `spec.values`（F01）；AI 填写的内容在 UI 上实时可见。
- AI 也可以直接调用底层的 `invoke(pm://eda/project/@active, "export", {...})`，不必经过对话框。对话框 Matter 的价值在于**人机协作**：AI 预填，人确认。

---

## R3 · CLI 工具（以 `git` 为例）

| CLI | Matter |
|---|---|
| 仓库 | `vcs/repo`，URI 为 `pm://vcs/repo/{slug}` |
| 分支 | `vcs/branch`，URI 为 `pm://vcs/branch/{slug}.{name}` |
| `git status` | 作为 repo 的 status（on-demand，`maxAge: 5s`） |
| `git commit -m` | `invoke commit {message}`：R1（本地，可以 reset），`compensate: reset_soft` |
| `git push` | `invoke push`：**R2**，`compensate: none` |
| `git checkout b` | `update repo {spec.head: "b"}` |

**注意**：
- 子进程的 stdout/stderr 应当作为 job 的日志流（数据面）输出，结果解析成结构化数据。
- 退出码要映射到标准结果码：非零退出码根据 stderr 的内容归类为 `PRECONDITION_FAILED`（例如工作区不干净）或 `INTERNAL`。

---

## R4 · 原生引擎（以 v1 的 C++ EDA 引擎为例）

| 引擎能力 | Matter |
|---|---|
| 工程状态树 | `full-sync`（v1 的 `syncFromProjectState`）→ project / board / component / net / trace / via ... |
| ERC / DRC | `invoke project verify {level}` → 报告（对象或 blob），违规项作为告警对象（`Focusable`，点击后可以定位） |
| 自动布线 | `invoke board autoroute` → job（带进度）→ 完成后 full-sync |
| 单个对象的增删改 | Provider 调用引擎 API 修改后，读回该对象的状态 |

**注意**：引擎是权威数据源。修改**必须**先在引擎中生效，再由 full-sync 或局部 sync 回写到总线，不得反过来。

---

## R5 · 长任务（job）

```yaml
- kind: job        # 位于 hub pack 中
  uri: "pm://hub/job/{id}"
  reconcile: observe
  fields:
    status.state:    { type: enum, enum: [queued, running, succeeded, failed, cancelled], access: r }
    status.progress: { type: float, range: [0, 1], access: r }
    status.result:   { type: object, access: r }
    status.error:    { type: object, access: r }
    status.log:      { type: uri, access: r, description: stream:// 日志流 }
  actions:
    cancel: { risk: R0, idempotent: true, allowedIn: [ready, busy] }
    retry:  { risk: inherit, allowedIn: [ready] }
  relations: [{ role: target }, { role: produced_by }]
```

- job 的 `risk: inherit` 表示继承发起该 job 的动作的风险等级；`retry` 同样需要经过策略检查。

---

## R6 · 传感器（只读，以温湿度为例）

```yaml
- kind: thsensor
  uri: "pm://env/thsensor/{serial}"
  reconcile: observe
  traits: [Measurable, Calibratable, Lifecycle]
  fields:
    status.temperature: { type: quantity, unit: Cel, precision: 0.2, maxAge: "10s", access: r }
    status.humidity:    { type: quantity, unit: "%", precision: 2, maxAge: "10s", access: r }
    status.calibratedAt: { type: time, access: r }
  actions:
    calibrate: { risk: R1, returns: job }
```

**注意**：超过 `maxAge` 后数据变为 `stale`；依赖这个传感器的互锁，会按照“违反”来处理。

---

## R7 · 执行器（以步进电机轴为例）

```yaml
- kind: axis
  uri: "pm://motion/axis/{controller}.{name}"
  reconcile: async
  traits: [Movable, Stoppable, Lifecycle]
  fields:
    spec.enabled:  { type: bool, access: rw, risk: R3, safeValue: false }
    status.position: { type: quantity, unit: mm, precision: 0.01, maxAge: "200ms", volatile: true, access: r }
    status.homed:  { type: bool, access: r }
  actions:
    home:    { risk: R3, idempotent: true, returns: job, allowedIn: [ready] }
    move_to: { risk: R3, idempotent: true, returns: job, allowedIn: [ready],
               args: { position: { type: quantity, unit: mm, range: [0, 300] },
                       velocity: { type: quantity, unit: mm/s, range: [0, 50] } },
               preconditions: [{ field: status.homed, eq: true }] }
    stop:    { risk: R0, priority: safety, allowedIn: ["*"] }
    estop:   { risk: R0, priority: safety, allowedIn: ["*"] }
  safeState: { spec.enabled: false }
  watchdog: { period: "500ms", onTimeout: safe }
  sim: { provider: sim/axis }
```

**注意**：
- 位置闭环在驱动器或固件中完成，总线只下发目标位置并观察结果（01 §1.3）。
- `move_to` 用 job 承载，进度来自 `status.position`；`stop` 会取消 job。
- AI 调用时：先 `dryRun`（自动路由到孪生对象），再审批，然后获取租约，执行过程中持续喂看门狗（06 §6.4）。

---

## R8 · 总线设备（Modbus RTU 继电器板）

| 寄存器 | Matter |
|---|---|
| 线圈 0–7 | 8 个 `io/relay` 对象（`pm://io/relay/{board}.{n}`），`Switchable`，spec.on 对应写线圈，status.on 对应读线圈 |
| 输入寄存器（温度） | 继电器板的 `status.board_temp` |
| 从站地址或波特率 | 继电器板的 `spec.config`（`Configurable`，R2：改错之后会失联） |

```text
Transport: RS485 /dev/serial/by-id/usb-FTDI_xxx  →  Driver: modbus-rtu(addr=3)  →  Provider: io/relay
```

**注意**：多个设备共享同一条总线时，由 Driver 层串行化访问，并且全局限速；单个设备超时只影响该设备（转为 offline），不能拖垮整条总线。

---

## R9 · 固件 OTA（Updatable）

```yaml
actions:
  stage_update:    { risk: R2, args: { image: { type: blob } }, returns: job }   # 上传并校验签名，但不生效
  apply_update:    { risk: R4, returns: job, allowedIn: [ready, maintenance],
                     preconditions: [{ field: status.staged.verified, eq: true }, { field: status.power.source, ne: battery_low }] }
  rollback_update: { risk: R3, returns: job }
```

**注意**：
- `apply_update` 属于 R4，AI 只能生成计划。设备侧必须支持 A/B 分区和启动失败后自动回滚。
- OTA 过程中对象进入 `busy.updating`，所有其他写入都会被拒绝。

---

## R10 · 数据库 / 业务系统

- 只暴露**业务实体**（订单、工单），不暴露表结构。
- 状态迁移类的操作用 invoke，例如订单的 `approve`、`ship`，并通过生命周期子状态约束（`allowedIn`）。
- 批量操作用 `batch(atomic)`：仅当这些实体位于同一个事务存储中，并且 Provider 声明了 `transactional: true` 时可用。

---

## R11 · AI / LLM 服务本身

- 把模型调用也做成对象：`ai/model`（spec 中包含温度、模型名等参数）、`ai/run`（job，带 token 用量和成本）。
- 调用产生费用，属于 **R2**；预算通过会话的 `budget` 控制。
- 模型输出属于外部数据，同样要标记 `taint: external`。
