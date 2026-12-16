# 02 · 对象模型（Matter Model）

本章是全部规范的核心。对应的机器可读定义见 [handle.schema.json](schemas/handle.schema.json)、[pm.d.ts](types/pm.d.ts)。

## 2.1 URI 规范

### 2.1.1 语法（ABNF）

```abnf
pm-uri     = "pm://" pack "/" kind "/" id [ "#" subpath ] [ "?" view ]
pack       = mount *( "." mount )          ; 例如 eda、lab1.eda（联邦挂载，见 04 章）
mount      = lower *( lower / digit / "-" )
kind       = lower *( lower / digit / "_" )
id         = 1*( unreserved / pct-encoded / "." / "~" )   ; 业务主键，区分大小写
subpath    = segment *( "/" segment )      ; 子资源，例如 pin/3、channel/2
view       = "view=" ( "spec" / "status" / "full" / "brief" )
```

### 2.1.2 规则

| 规则 | 级别 | 说明 |
|---|---|---|
| id 稳定 | 必须 | 重启、重新同步、重新连接之后仍然指向同一个对象 |
| 业务键优先 | 应当 | Ref（U1）、序列号、slug、issue 编号；没有业务键时才使用 uuid 截断 |
| id 不复用 | 必须 | 对象删除后，同一个 id 在保留期内不得指向新对象（防止误操作） |
| 大小写 | 必须 | pack 和 kind 全部小写；id 保留原始大小写 |
| 子资源 | 应当 | 不能单独操作的组成部分用 `#subpath` 表示，不单独建 kind |

### 2.1.3 保留 URI 与别名

| URI | 类型 | 含义 |
|---|---|---|
| `pm://hub/hub/self` | 实体 | 总线自身：版本、已挂载的 Pack、遥测数据 |
| `pm://hub/pack/<name>` | 实体 | 已注册的 Pack |
| `pm://hub/job/<id>` | 实体 | 异步任务 |
| `pm://hub/session/<sid>` | 实体 | 会话（人、AI 或脚本） |
| `pm://hub/lease/<id>` | 实体 | 租约 |
| `pm://hub/safety/estop` | 实体 | 全局急停 |
| `pm://active` | 别名 | **当前会话**的焦点对象 |
| `pm://session/<sid>/active` | 别名 | 指定会话的焦点 |
| `pm://<pack>/<kind>/@active` | 别名 | 该 kind 的当前实例 |
| `pm://<pack>/<kind>/@default` | 别名 | 该 kind 的默认实例 |
| `pm://<kind>/<id>` | 遗留短名 | 只有两段时按 kind 别名表解析（兼容 v1） |

> [!NOTE]
> 别名以 `@` 开头，所以不会和真实 id 冲突。v1 中的 `pm://project/active` 通过遗留短名表映射到 `pm://eda/project/@active`。

## 2.2 Handle 结构

```ts
interface Matter {
  uri: string;            // 规范 URI
  kind: string;           // "<pack>/<kind>"，例如 "eda/component"
  id: string;
  label: string;          // 人能读懂的名字
  tags: string[];
  traits: string[];       // 实现的接口，例如 ["Positionable","Focusable"]
  spec: Record<string, any>;    // 期望状态（可写）
  status: Record<string, any>;  // 实际状态（只读，由 Provider 或设备上报）
  meta: MatterMeta;
}

interface MatterMeta {
  version: number;            // 任何变化都 +1，用于乐观锁和 Diff 游标
  generation: number;         // 只有 spec 变化才 +1
  observedGeneration: number; // status 已经反映到第几代 spec
  lifecycle: string;          // 生命周期状态（2.5）
  quality: Quality;           // 整体数据质量（2.4）
  observedAt?: Hlc;           // 最近一次观测时间
  createdAt: Hlc; updatedAt: Hlc;
  source: string;             // 最近一次变化的来源：provider id / session / device
  binding: "real" | "sim" | "shadow" | "replay";  // 当前绑定模式（05 章）
  owner?: string;             // 权威节点（联邦时）
  lease?: { id: string; holder: string; expiresAt: Hlc };
  taint?: "trusted" | "external" | "user";        // 数据来源可信度
  conditions?: Condition[];   // 详细状况
}

interface Condition {          // 借鉴 K8s Conditions
  type: string;                // "Ready" | "Reconciled" | "Calibrated" | "Interlocked" ...
  state: "true" | "false" | "unknown";
  reason?: string; message?: string; since: Hlc;
}
```

### 2.2.1 spec / status 与调和模式

每个 kind **必须**声明 `reconcile` 模式：

| 模式 | 含义 | 典型对象 | `update` 返回 |
|---|---|---|---|
| `direct` | 写入后同步生效，spec 等于 status | 纯软件状态：UI 面板、工程数据 | 返回新的快照，`observedGeneration == generation` |
| `async` | 写入只改 spec，由 Provider 或设备异步收敛 | 硬件、远端服务、云资源 | `{ok:true, code:"ACCEPTED"}`；之后通过 watch 得知 `observedGeneration` 追上 |
| `observe` | 只能观测，没有 spec | 传感器、日志、外部只读源 | 不支持 `update`（返回 `NOT_SUPPORTED`） |

**收敛判定**：同时满足 `observedGeneration == generation`、`Reconciled=true`，并且所有可写字段满足 `|status.f − spec.f| ≤ tolerance(f)`。

**v1 兼容**：`props` 视图定义为 `{...spec, ...status}`（status 优先），继续服务 v1 调用方。

### 2.2.2 快照视图

| `view` | 内容 | 用途 |
|---|---|---|
| `brief` | uri, kind, label, traits, lifecycle, quality | list 和 AI 粗扫 |
| `spec` / `status` | 对应部分加上 meta | 定向读取 |
| `full`（默认） | 全部 | get |

## 2.3 字段类型系统（Field Schema）

每个 spec 和 status 字段都**必须**有一个 FieldSpec：

```ts
interface FieldSpec {
  type: "bool" | "int" | "float" | "string" | "enum" | "quantity" | "uri" | "blob" | "secret"
      | "time" | "duration" | "object" | "array";
  unit?: string;          // UCUM 代码：mm, mil, V, mA, Cel, Hz, deg, rad, s, %
  range?: [number, number];
  step?: number;          // 可设置的最小步进
  precision?: number;     // 测量精度
  tolerance?: number;     // 判定收敛的容差（async）
  enum?: string[];
  access: "r" | "rw" | "w";  // rw 进 spec；r 进 status；w 表示只写（例如密码）
  volatile?: boolean;     // 高频变化：不进 Diff 事件，只在 get 时读取
  maxAge?: string;        // 新鲜度上限，例如 "2s"；超出后 quality 变为 stale
  slewRate?: number;      // 每秒最大变化量（执行器限速）
  safeValue?: any;        // 安全状态下的取值（06 章）
  sensitive?: boolean;    // 审计时脱敏
  description: string;
}
```

**规则**：
1. 物理量**必须**使用 `quantity` 并写明 `unit`。存储统一用**规范单位**（同一个 kind 内保持一致）。输入可以带单位字符串，例如 `"10mil"`，由 Hub 负责换算。
2. 越界写入**必须**被拒绝，返回 `OUT_OF_RANGE`。不得静默钳位，除非字段声明了 `clamp: true`，并且在结果的 `warnings` 中报告钳位。
3. `volatile` 字段不触发 `updated` 事件，避免高频噪声。这类数据走流通道（04 章）。
4. `blob` 字段只存 `blob://sha256/<hash>` 引用以及 `size` 和 `mime`。
5. `secret` 字段只存 `secret://<store>/<key>` 引用，**绝不**存明文。

## 2.4 数据质量与新鲜度

```ts
type Quality = "good" | "uncertain" | "stale" | "bad" | "unknown";
```

| 质量 | 触发条件 | 对调用方的含义 |
|---|---|---|
| `good` | 刚刚观测到，且通过了校验 | 可以直接用于决策 |
| `uncertain` | 设备报告精度下降、正在校准、来自推算 | 可以显示，关键决策前需要复核 |
| `stale` | 超过 `maxAge` 或者心跳丢失 | **不得**用于控制决策 |
| `bad` | 传感器故障、校验失败、超量程 | 视为无效值 |
| `unknown` | 从未观测过 | — |

- 字段级质量写在 `status.$quality.<field>` 中，对象级质量 `meta.quality` 取最差的字段质量。
- Hub 的新鲜度巡检**必须**定期把超龄字段降级为 `stale`，并发出 `quality_changed` 事件。

## 2.5 生命周期状态机

### 2.5.1 标准状态

```mermaid
stateDiagram-v2
  [*] --> discovered: 发现
  discovered --> provisioning: claim
  provisioning --> initializing
  initializing --> ready
  ready --> busy: 执行动作或 job
  busy --> ready: 完成
  ready --> maintenance: 进入维护
  maintenance --> ready: 退出维护
  ready --> offline: 失联
  busy --> offline: 失联
  offline --> initializing: 恢复连接
  ready --> fault: 故障
  busy --> fault: 故障
  fault --> initializing: reset
  ready --> safe: 安全跳闸 / 急停
  busy --> safe: 安全跳闸 / 急停
  safe --> initializing: 人工复位
  ready --> retired: 退役
  offline --> retired: 超期
  retired --> [*]
```

| 状态 | 允许的写动作 | 说明 |
|---|---|---|
| `discovered` | `claim` | 已经发现，但还没有纳管 |
| `provisioning` / `initializing` | 无 | 正在配置或初始化 |
| `ready` | 全部（受策略约束） | 正常 |
| `busy` | 只有声明了 `allowWhileBusy` 的动作，以及 `cancel`、`stop` | 正在执行 |
| `offline` | 无；`async` 模式的 spec 写入**可以**排队 | 失联：对象**不删除**，quality 变为 stale |
| `fault` | `reset`、`diagnose` | 故障 |
| `safe` | 只有 `reset_safety`（需要人工，06 章） | 已经处于安全状态 |
| `maintenance` | 只有维护类动作 | 人工维护，AI 不得写入 |
| `retired` | 无 | 退役：保留历史记录 |

### 2.5.2 简化与扩展

- 纯软件对象**可以**只使用 `ready`，以及可选的 `busy` 和 `fault`。
- kind **可以**定义子状态，写成 `busy.homing`、`busy.printing` 这种带点号的形式。子状态**必须**能归并到标准状态，保证跨 Pack 的通用逻辑仍然可用。
- 每个 action **必须**声明 `allowedIn`（默认 `["ready"]`），由 Hub 统一检查。不满足时返回 `PRECONDITION_FAILED`，并附带当前状态。

## 2.6 Trait 接口体系

### 2.6.1 定义

trait 由三部分构成：一组字段约定、一组动作签名、行为契约。一个 kind 可以实现多个 trait。

```yaml
trait: Switchable
version: 1
spec:   { on: { type: bool, access: rw, safeValue: false } }
status: { on: { type: bool, access: r } }
actions:
  toggle: { risk: inherit, idempotent: false }
contract:
  - "update {on:true} 收敛后 status.on == true"
  - "进入 safe 状态时 on == safeValue"
```

### 2.6.2 标准 Trait 库（v1）

| Trait | 字段 / 动作 | 典型 kind |
|---|---|---|
| `Describable` | `describe()` | 全部（隐式实现） |
| `Container` | `relations(contains)`、`create(child)` | project、workspace、catalog、rack |
| `Lifecycle` | `reset`、`enter_maintenance`、`exit_maintenance` | 全部有状态的设备 |
| `Switchable` | spec.on；`toggle` | 继电器、电源、UI 开关、功能开关 |
| `Levelable` | spec.level（quantity）；`ramp_to` | 调光、PWM、音量、温度设定 |
| `Measurable` | status.value 和 `channels[]`；`read`、`sample` | 传感器、万用表、ADC |
| `Positionable` | spec.x、y、z、rotation（带单位） | PCB 元件、UI 浮窗、机械臂末端 |
| `Movable` | `move_to`、`home`、`jog`、`stop` | 电机、云台、视口相机 |
| `Runnable` | `start`、`pause`、`resume`、`cancel` → `job` | 布线、编译、打印、测试 |
| `Configurable` | spec.config；`apply_config`、`export_config` | 设备、服务 |
| `Verifiable` | `verify(level)` → report | 工程（ERC/DRC）、代码（lint/test）、设备自检 |
| `Exportable` / `Importable` | `export(format)` → blob；`import(blob)` | 工程、库、配置 |
| `Focusable` | `focus`、`highlight`；参与 activated | 元件、面板、走线 |
| `Visible` | spec.visible、opacity | 面板、图层、HUD |
| `Streamable` | `open_stream(channel, rate)` → stream uri | 示波器、日志、遥测 |
| `Calibratable` | `calibrate`、status.calibratedAt | 传感器、仪器 |
| `Updatable` | status.firmware；`stage_update`、`apply_update`、`rollback_update` | 设备固件、插件 |
| `Stoppable` | `stop`（受控停止）、`estop`（急停） | **所有 R3 及以上的执行器必须实现** |

### 2.6.3 Trait 规则

- 意图层 `plan` **应当**按 trait 匹配。例如 `turn off all lights` 会被分解为：先查询带有 `Switchable` 且带 tag `light` 的对象，再逐个执行 `update {on:false}`。
- 实现一个 trait 就**必须**满足它的全部契约，并且**必须**通过 trait 一致性测试（10 章）。
- Pack **可以**定义私有 trait，命名为 `<pack>.<Trait>`。

## 2.7 关系（Relations）

```ts
interface Relation { role: string; uri: string; kind?: string; label?: string; attrs?: object }
```

| 标准 role | 方向 | 含义 |
|---|---|---|
| `contains` / `belongs_to` | 容器到成员 / 成员到容器 | 组成关系：**每个对象必须有一条 `belongs_to`**（根对象除外） |
| `connected_to` | 对称 | 物理或逻辑连接（网络、总线、导线） |
| `depends_on` | 有向 | 依赖关系（服务依赖、电源轨） |
| `renders` / `rendered_by` | 有向 | 视图到数据 |
| `bound_to` | 有向 | 绑定，例如 widget 绑定到实体 |
| `produced_by` | 有向 | 产物到 job 或来源 |
| `controls` / `controlled_by` | 有向 | 控制关系，例如控制器到执行器 |
| `twin_of` | 对称 | 仿真对象与实体对象 |
| `interlocks` | 有向 | 安全互锁关系（06 章） |

关系**可以**是计算出来的（由 Provider 的 `relations()` 动态返回），也**可以**是存储下来的（作为 spec 的一部分，通过 `update` 修改）。用于影响面分析（“改动它会影响谁”）时，Hub **应当**支持 `relations(uri, {depth, roles})` 做多跳遍历。

## 2.8 焦点（Activation）与会话

- 焦点**按会话隔离**：`pm://active` 解析为调用方所在会话的焦点。
- 一个会话**可以**同时激活多个对象（多选），`pm://active` 指向主焦点，`pm://session/<sid>/selection` 返回完整集合。
- UI 选中和总线焦点**必须**双向同步：用户点选会调用 `setActivated`，反过来设置焦点也会让界面高亮。
- AI 会话**可以**“跟随”人类会话的焦点（`follow: <sid>`），这正是 v1 中“优化当前选中对象”的用法。

## 2.9 事件模型

```ts
interface MatterEvent {
  seq: number;            // Hub 内单调递增，用作订阅游标
  type: "created" | "updated" | "deleted" | "lifecycle_changed" | "quality_changed"
      | "reconciled" | "action_started" | "action_finished" | "alert" | "lease_changed" | "safety";
  uri: string; kind: string;
  diff?: Record<string, { from: any; to: any }>;   // 只包含非 volatile 字段
  version: number; at: Hlc;
  actor?: string; requestId?: string; traceId?: string; source: string;
}
```

订阅选择器：`{ uri?, uriPrefix?, kind?, trait?, types?, since?: seq }`。断线重连时用 `since` 补齐缺失事件；事件已经被裁剪时返回 `RESYNC_REQUIRED`，调用方应当先重新拉取快照，再继续订阅。
