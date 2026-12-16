# 05 · 适配层：从“字节”到“Matter”

## 5.1 三层分离

```mermaid
flowchart LR
  T["Transport<br/>搬运字节或消息"] --> D["Driver / Codec<br/>协议语义：寄存器、指令、HTTP 资源、DOM 节点"] --> P["Provider<br/>Matter 语义：kind、spec/status、action、trait"]
```

| 层 | 职责 | 不允许做的事 | 例子 |
|---|---|---|---|
| **Transport** | 连接管理、收发、重连、超时、帧边界 | 理解业务含义 | Serial、USB-HID、CAN、TCP、UDP、BLE GATT、WebSocket、HTTP 客户端、IPC、共享内存 |
| **Driver / Codec** | 把协议操作封装成类型化的函数，例如 `readHolding(addr, n)`、`scpi("MEAS:VOLT?")`、`gh.issues.update()`、`dom.query()` | 维护 Matter 状态；做策略判断 | Modbus RTU/TCP、SCPI、MQTT、OPC UA 客户端、REST SDK、CDP、DOM 适配器、CLI 包装 |
| **Provider** | 把 Driver 的能力映射为 kind、spec/status、action 和 trait；负责状态同步和调和 | 直接操作 Transport；绕过 Hub 改其他 Pack 的对象 | `bench/psu`、`gh/issue`、`ui/panel` |

**为什么必须分三层**：
- 同一个 Driver（例如 Modbus）可以被几十种设备的 Provider 复用；
- 同一个 Provider 可以换 Transport（例如从 RS485 换成 TCP），上层不受影响；
- 仿真只需要替换 Driver，或者替换整个 Provider（5.4），语义层和测试都可以保留。

## 5.2 Provider 接口（v2）

```ts
interface KindProviderV2 {
  kind: string;                                  // "bench/psu"
  // —— 生命周期 ——
  start?(ctx: ProviderCtx): Promise<void>;       // Pack 加载时调用
  stop?(): Promise<void>;
  resync?(): Promise<void>;                      // 与真实世界全量对账（启动或恢复时）
  // —— 写入（全部可选；缺失的动词由 Hub 返回 NOT_SUPPORTED）——
  create?(spec, ctx): Promise<Result>;
  update?(h, specPatch, ctx): Promise<Result>;   // direct：生效后返回；async：返回 ACCEPTED
  remove?(h, ctx): Promise<Result>;
  invoke?(h, action, args, ctx): Promise<Result | undefined>;
  // —— 调和（async 模式）——
  reconcile?(h, ctx): Promise<ReconcileOutcome>; // Hub 发现 spec ≠ status 时调用
  // —— 关系 ——
  relations?(h, rt): Relation[];
  // —— 安全 ——
  toSafeState?(h, reason, ctx): Promise<Result>; // 06 章：必须幂等、尽力而为、不得抛异常
  // —— 数据面 ——
  openStream?(h, req, ctx): Promise<StreamHandle>;
}

interface ProviderCtx {
  hub: HubApi;                        // get/list/upsert/remove/emit/jobs.create ...
  driver: any;                        // 注入的 Driver（支持 real / sim 切换）
  log: Logger; metrics: Metrics; tracer: Tracer;
  config: Record<string, any>;        // Pack 配置（按环境区分）
  secrets: { get(ref: string): Promise<string> };
  signal: AbortSignal;                // 取消 / deadline
}
```

**Provider 编写的硬约束**：
1. 写操作完成后，**必须**通过 `hub.upsert` 回写真实观测到的状态，不得根据请求参数“猜测”状态。direct 模式下，**可以**在调用底层成功后立即读回状态。
2. **必须**遵守 `ctx.signal`：取消或超时时尽快退出，并返回 `CANCELLED` 或 `DEADLINE_EXCEEDED`。
3. `toSafeState` **必须**在任何生命周期状态下都可以调用，**不得**依赖网络上游。
4. **不得**在 Provider 中做权限判断或风险判断，这些都由策略层负责。Provider 只负责做**领域合法性**校验，例如“这个网络不存在”。
5. 耗时超过 2 s，或者可能被取消的操作，**必须**返回 job。

## 5.3 发现与纳管（Discovery & Claim）

```mermaid
sequenceDiagram
  participant Disc as Discoverer（mDNS / USB 枚举 / 扫描总线 / API list）
  participant Hub
  participant Op as 人或策略
  participant Prov as Provider
  Disc->>Hub: candidate {transport, address, fingerprint, guessKind}
  Hub->>Hub: 创建 pm://hub/candidate/<fp>（lifecycle=discovered）
  Op->>Hub: invoke(candidate, "claim", {kind, id, label})
  Hub->>Prov: create(spec 中带 address)
  Prov-->>Hub: upsert → lifecycle: provisioning → initializing → ready
```

| 规则 | 说明 |
|---|---|
| 指纹稳定 | 优先使用序列号或 MAC；USB 设备要组合 VID/PID 和序列号，**不得**使用 `/dev/ttyUSB0` 这种会变化的路径 |
| 自动纳管 | 可以在 Manifest 中配置 `autoClaim` 规则（例如“已知序列号白名单”）；**R3 及以上的执行器不得自动纳管**，除非是白名单内的设备 |
| 热拔出 | 对象转入 `offline`，quality 变为 stale，**不删除**；超过 `retireAfter` 之后转入 `retired` |
| 重新插入 | 指纹匹配时恢复为原对象（同一个 URI），并在 `resync` 后回到 `ready` |
| 拓扑 | 发现时一并建立 `belongs_to` 关系，例如“总线 → 设备 → 通道”；多通道设备的每个通道是一个独立对象或一个 `#subpath` |

## 5.4 仿真、孪生与绑定模式

每个**硬件 kind**都**必须**提供仿真实现。软件 kind **应当**提供 mock 实现。

| `meta.binding` | 含义 | 用途 |
|---|---|---|
| `real` | 连接真实设备或服务 | 生产使用 |
| `sim` | 由仿真 Provider 或 Driver 驱动，不接触真实世界 | 开发、CI、AI 预演 |
| `shadow` | 读取真实状态，写入只进仿真，用来预测结果 | 上线前验证 AI 计划 |
| `replay` | 回放录制的数据 | 复现问题、回归测试 |

**仿真要求**：
- 仿真实现与真实实现共用**同一份 Manifest**（字段、动作、状态机、风险等级完全一致）。
- 仿真**应当**模拟时间特性（slewRate、响应延迟）和故障注入（`sim.inject_fault`），而不只是“写什么就立即变成什么”。
- `dryRun` 调用 R3 及以上的动作时，Hub **应当**自动路由到对应的 `twin_of` 仿真对象执行，并返回预测的状态和告警。

```text
invoke pm://lab1.motion/axis/x move_to {position:"280mm"} ctx.dryRun=true
→ { ok:true, code:"OK", data:{ predicted:{ status.position:"280mm", eta:"5.4s" }, warnings:["接近软限位 300mm"] } }
```

## 5.5 前端适配器（DOM / 组件框架）

前端在这里被看作一种“设备”：

| 层 | 前端对应物 |
|---|---|
| Transport | 进程内调用；跨页面或 iframe 时使用 `postMessage` / BroadcastChannel；需要远程控制时使用 WS 或 CDP |
| Driver | 状态容器适配器（Redux / Pinia / Signals / 自有 state），加上少量 DOM 适配 |
| Provider | `ui/space`、`ui/panel`、`ui/viewport`、`ui/dialog`、`ui/form`、`ui/table`、`ui/widget` |

**规则**：
1. Provider 修改的是**应用状态**，由框架负责渲染。只有当状态管理覆盖不到时，才直接修改 DOM（例如面板宽度的覆盖值），并且修改要集中在一个 `apply()` 中（v1 的 `_applyWorkspaceState` 就是这种写法）。
2. 订阅应用状态的变化，把变化回写为 Matter（回流），保证用户拖拽、点击之后总线立即一致。
3. URI 的 id 使用**语义 id**（`left-sidebar`、`export-dialog`），**不得**使用 CSS 选择器或自动生成的 key。
4. 路由和页面本身也是对象：`ui/route` 的 spec.path 可以写，切换页面就是一次 `update`。

## 5.6 适配模板速查

| 来源 | Transport | Driver | Provider 的映射要点 |
|---|---|---|---|
| REST API | HTTP | 由 OpenAPI 生成的 SDK | 资源 → kind；PATCH → update；`:action` → invoke；Webhook → push |
| GraphQL | HTTP / WS | gql 客户端 | type → kind；mutation → update 或 invoke；subscription → push |
| gRPC | HTTP/2 | stub | service 的资源方法 → CRUD；其他 RPC → invoke；stream → Streamable |
| CLI 工具 | 子进程 | 参数构造 + 输出解析 | `tool <noun> <verb>` → `invoke(noun, verb)`；耗时命令 → job |
| 原生库或引擎 | FFI / IPC | 绑定层 | 数据模型 → full-sync；计算 → invoke 或 job |
| 数据库 | TCP | ORM / 驱动 | 表或实体 → kind（只暴露业务实体，不暴露表结构） |
| Modbus 设备 | RS485 / TCP | 寄存器映射表 | 保持寄存器 → spec；输入寄存器 → status；线圈 → Switchable |
| SCPI 仪器 | USB-TMC / LAN | SCPI 指令表 | 设置指令 → spec；查询指令 → status；测量 → Measurable 或 Streamable |
| MQTT 设备 | TCP | topic 映射 | `.../set` → spec；`.../state` → status；LWT → offline |
| BLE 设备 | GATT | 特征值映射 | 可写特征 → spec；notify → status 或 stream |
| I²C / SPI 外设 | 通过 MCU 或边缘 Hub 代理 | 寄存器驱动 | 一般通过 PM-Lite 暴露，由边缘 Hub 翻译 |
| PLC | OPC UA / S7 | 地址表 | 只映射**设定值和状态**；PLC 内部逻辑不 PM 化 |
| 浏览器网页（第三方） | CDP | 页面对象模型 | 只用于自动化测试场景；需要遵守站点条款和用户授权 |
