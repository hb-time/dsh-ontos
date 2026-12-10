# 04 · 运行时架构

## 4.1 分层总览（v2）

```mermaid
flowchart TD
  subgraph L5["L5 投影层（Projection）"]
    MCP["MCP Server（固定工具集）"]
    CONUI["Console DSL / 前端 PM API"]
    HTTP["HTTP / WS 网关"]
  end
  subgraph L4["L4 意图层（Intent）"]
    PARSE["解析"] --> PLAN["规划：意图模板 + trait 匹配"] --> EXEC["执行器：batch / saga"]
  end
  subgraph L3["L3 策略层（Policy）"]
    AUTH["认证 / 授权"]
    RISK["风险分级 / 审批"]
    ILK["互锁 / 包络 / 限速"]
    LEASE["租约 / 抢占"]
  end
  subgraph L2["L2 核心（Hub Core）"]
    ROUTER["路由：URI → Provider / 远端 Hub"]
    STORE["对象存储 + 索引"]
    REC["调和器（Reconciler）"]
    JOBS["任务管理器"]
    RULES["规则引擎 / 告警"]
    FOCUS["会话 / 焦点"]
    LOG["事件日志（持久化）"]
    STREAM["流总线（数据面）"]
  end
  subgraph L1["L1 Provider 层（Pack）"]
    PROV["Kind Provider（语义）"]
    SIM["Sim Provider（孪生）"]
  end
  subgraph L0["L0 适配层（Adapter）"]
    DRV["Driver / Codec：Modbus、SCPI、REST、DOM、CDP ..."]
    TRN["Transport：Serial、USB、CAN、TCP、BLE、IPC ..."]
  end
  L5 --> L4 --> L3 --> L2 --> L1 --> L0
  L5 -.直接 CRUD.-> L3
```

**调用路径的硬约束**：所有写操作，无论来自 MCP、Console、UI 还是规则引擎，都**必须**依次经过 `L3 策略 → L2 路由 → L1 Provider`。**不存在旁路**。v1 中 Console 直接调底层 API 的做法属于违规。

### 4.1.1 一次写调用的生命周期

```mermaid
sequenceDiagram
  participant C as 调用方（AI / UI）
  participant P as 投影层
  participant Pol as 策略层
  participant H as Hub Core
  participant Pr as Provider
  participant D as 设备 / 服务
  C->>P: invoke(uri, action, args, ctx)
  P->>P: 补全 ctx（requestId / traceId / session / deadline）
  P->>Pol: authorize + risk + interlock + lease + 生命周期守卫
  alt 拒绝
    Pol-->>C: Result(code=PERMISSION_DENIED / INTERLOCKED / APPROVAL_REQUIRED ...)
  end
  Pol->>H: 幂等去重（idempotencyKey）
  H->>H: 事件 action_started + 审计
  H->>Pr: provider.invoke(handle, action, args, ctx)
  Pr->>D: driver 调用
  D-->>Pr: 响应 / 上报
  Pr->>H: upsert(status) / 返回 Result
  H->>H: Diff + version++ + 事件 + 规则评估
  H-->>C: Result(ok, code, version, job?)
```

## 4.2 Hub Core 组件规范

| 组件 | 职责 | 关键要求 |
|---|---|---|
| **Registry** | 注册 Pack、kind、trait 和 Provider | 启动时校验 Manifest；kind 名称冲突时拒绝加载 |
| **Router** | 把 URI 解析到本地 Provider、远端 Hub 或别名 | 别名解析**必须**在策略检查之前完成，策略作用在真实 URI 上 |
| **Store** | 保存对象快照，维护 `id / kind / trait / tag / rel` 索引 | Diff 应当按字段做浅比较，加上对大字段的哈希，避免对整个对象做 `JSON.stringify` |
| **Reconciler** | 对 async 对象比较 spec 与 status，驱动 Provider 收敛 | 带退避重试；收敛超时后设置 `Reconciled=false` 并告警 |
| **Job Manager** | 管理长任务的状态、进度、取消和重试 | 任务本身也是 Matter（`pm://hub/job/*`） |
| **Rule Engine** | 根据声明式规则产生告警或执行自动动作 | 自动动作的 actor 是 `automation`，同样要经过策略层 |
| **Focus / Session** | 维护会话和每个会话的焦点 | 会话超时后清理焦点并释放租约 |
| **Event Log** | 追加写入的持久化事件日志 | 见 4.4 |
| **Stream Bus** | 承载高频数据 | 见 4.3 |
| **Freshness Watchdog** | 按 `maxAge` 把过期数据降级为 stale；监控心跳 | 心跳丢失时转入 offline，或按 06 章转入 safe |

## 4.3 控制面与数据面分离

| | 控制面（Matter / Event） | 数据面（Stream / Blob） |
|---|---|---|
| 内容 | 状态快照、Diff、动作、事件 | 波形、遥测、日志行、视频、固件、Gerber、大型报告 |
| 频率 | 低到中（≤ 每个对象每秒几十次） | 高（kHz 到 MHz）或大体积 |
| 一致性 | 强调顺序、版本和审计 | 允许丢帧和降采样；blob 用哈希校验 |
| 承载 | Hub 事件日志加订阅 | 流通道（WS / UDP / 共享内存）和对象存储 |
| 寻址 | `pm://...` | `stream://<hub>/<id>`、`blob://sha256/<hash>` |

**流对象**：`Streamable.open_stream({channel, rate, format, window})` 返回

```json
{ "ok": true, "data": { "stream": "stream://hub/st-91ac", "format": "f32le", "rate": "10kHz", "schema": {...} } }
```

- 流**必须**支持背压：消费者跟不上时，按声明的策略降采样或丢弃，**绝不**能阻塞控制面。
- 流的摘要（速率、最近值、最大最小值）以 `volatile` 字段写回所属对象的 status，供 AI 粗读。

## 4.4 持久化、事件溯源与恢复

| 能力 | 要求 |
|---|---|
| 事件日志 | 追加写入（SQLite / JSONL / 日志型存储），保留时间可以配置；内存中只放热窗口（v1 的 300 条环形缓冲即为热窗口） |
| 快照 | 每 N 个事件或每 T 秒保存一次全量对象快照 |
| 恢复 | 启动时加载最近的快照，再重放后续事件，最后**与真实世界重新对账**：对每个 Provider 调用 `resync()`，以真实世界为准，并把差异记为 `drift` 事件 |
| 时间回溯 | `get(uri, {at: hlc})` 查询历史状态（**可以**只对 `watch` 过的对象提供） |
| 审计 | 写操作的审计记录不可篡改（可以对日志做哈希链），见 06 章 |
| 幂等表 | `idempotencyKey → Result`，在去重窗口内持久保存 |

> [!IMPORTANT]
> **权威在真实世界**。日志和快照用于审计、回放和快速启动，但对于硬件和外部服务，重启后**必须**以 `resync` 的结果为准，不得把旧快照当作事实。

## 4.5 时间

- Hub 内部使用**混合逻辑时钟（HLC）**：`<物理毫秒>.<逻辑计数>@<node>`，用于跨节点的事件排序。
- 设备上报的时间戳存放在 `status.$deviceTime`，Hub 接收时间存放在 `meta.observedAt`。两者偏差超过阈值时设置 `ClockSkew` 状况。
- 计算超时和新鲜度**必须**使用单调时钟，不受系统时间调整影响。

## 4.6 联邦与分布式拓扑

```mermaid
flowchart LR
  subgraph Cloud["云端 Hub（cloud）"]
    C1["gh pack"]
    C2["ci pack"]
  end
  subgraph Desk["桌面 Hub（desk）"]
    D1["eda pack"]
    D2["ui pack"]
    M1["mount: lab1.* ← lab1"]
    M2["mount: cloud.* ← cloud"]
  end
  subgraph Edge["边缘 Hub（lab1，树莓派 / 工控机）"]
    E1["bench pack：电源 / 示波器"]
    E2["motion pack：电机"]
  end
  Desk <-->|mTLS + 事件同步| Edge
  Desk <-->|HTTPS| Cloud
```

**联邦规则**：
1. **单一权威**：每个对象只有一个权威 Hub（`meta.owner`）。其他 Hub 只保存只读副本，写入会被路由到权威 Hub。
2. **挂载即命名**：远端 Hub 的 Pack 以 `<mount>.<pack>` 的形式挂载，例如 `pm://lab1.bench/psu/ch1`。URI 语法本身不变。
3. **安全逻辑留在边缘**：互锁、看门狗和安全状态**必须**在离设备最近的 Hub（或设备本身）执行，不能依赖上游链路。
4. **断线行为**：上游断开时，副本的 quality 降为 stale；下游继续独立运行，并按策略执行安全动作；发往 async 对象的写入可以排队（需要声明 `queueWhileOffline`）。物理动作**不得**在离线期间排队，恢复后再补发。
5. **事件同步**：用 `subscribe(since)` 增量拉取；游标失效时返回 `RESYNC_REQUIRED`。

## 4.7 部署形态

| 形态 | Hub 位置 | 典型场景 |
|---|---|---|
| **嵌入式** | 浏览器或应用进程内（v1 现状：`window.PM`） | 单机工具，纯软件 |
| **本地服务** | 独立守护进程（C++ / Node / Rust） | 桌面应用 + 硬件 + MCP |
| **边缘节点** | 工控机、树莓派、网关 | 实验室或产线的设备集群 |
| **固件内** | MCU 上实现的 PM-Lite（只包含 get/update/invoke/describe，以及二进制编码） | 智能设备直接成为一个 Hub |
| **云端** | 托管服务 | SaaS API 聚合、多租户 |

**PM-Lite（MCU 子集）**：在 MCU 上**可以**只实现 `describe`、`get`、`update`、`invoke` 和事件上报，采用 CBOR 编码，用短整数 id 代替字符串 URI，由边缘 Hub 负责翻译。安全状态和看门狗**必须**在固件内实现。

## 4.8 性能预算（参考值）

| 指标 | 嵌入式 / 本地 | 边缘 | 说明 |
|---|---|---|---|
| `get`（本地）p99 | < 1 ms | < 5 ms | 不含 Provider I/O |
| 一次 direct `update` 端到端 p99 | < 20 ms | < 50 ms | 包含策略检查和事件 |
| 单个 Hub 的对象数 | 10⁵ | 10⁴ | 超出时按 Pack 拆分，或按需加载 |
| 事件吞吐 | 5k/s | 2k/s | volatile 字段不计入 |
| 订阅推送延迟 p99 | < 50 ms | < 100 ms | |
| 心跳检测失联 | 3 × 心跳周期 | 同左 | 默认心跳 1 s |
