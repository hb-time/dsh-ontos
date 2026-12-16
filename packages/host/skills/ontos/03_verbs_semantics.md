# 03 · 动词与调用语义

对应的机器可读定义见 [envelope.schema.json](schemas/envelope.schema.json)。

## 3.1 恒定动词表

| 动词 | 签名 | 副作用 | 幂等 | 说明 |
|---|---|---|---|---|
| `get` | `get(uri, {view})` | 无 | ✅ | 读快照；会解析别名 |
| `list` | `list({kind?, trait?, uriPrefix?, view, page})` | 无 | ✅ | 分页列举 |
| `query` | `query({where, search, sort, page})` | 无 | ✅ | 条件检索（3.7） |
| `describe` | `describe(uri \| kind)` | 无 | ✅ | 自描述：字段、动作、trait、状态机、风险（3.8） |
| `relations` | `relations(uri, {roles?, depth?})` | 无 | ✅ | 关系遍历 |
| `create` | `create(kind, spec, {parent?})` | 写 | 带幂等键时 ✅ | 新建对象 |
| `update` | `update(uri, specPatch)` | 写 | ✅ | 声明式修改：JSON Merge Patch（RFC 7396） |
| `delete` | `delete(uri)` | 写 | ✅ | 删除；对象已经不存在时返回 `ok` 和 `code: NOT_FOUND_OK` |
| `invoke` | `invoke(uri, action, args)` | 视动作声明 | 视动作声明 | 命令式动作 |
| `watch` | `watch(uri)` / `unwatch(uri)` | 无 | ✅ | 标记重点观测：会得到更细的 Diff，并提升优先级 |
| `subscribe` | `subscribe(selector, {since})` | 无 | ✅ | 事件流（02 §2.9） |
| `batch` | `batch(ops[], {mode})` | 视成员而定 | — | 批量执行或事务（3.5） |
| `lease` | `lease.acquire / renew / release(scope)` | 写 | — | 租约（3.4） |

> [!IMPORTANT]
> **协议面只有这些动词**。新增功能时，只能增加 kind、trait 或 action，不能增加动词，也不能增加协议级工具（P6）。

## 3.2 调用上下文（Call Context）

每次调用都携带一个 `ctx`。缺失的字段由投影层（MCP / Console / UI）补默认值。

```ts
interface CallContext {
  requestId: string;          // 每次调用唯一
  traceId: string;            // 同一个意图或 plan 共享
  parentSpanId?: string;
  actor: { type: "human" | "ai" | "automation" | "device" | "system"; id: string };
  session: string;            // 会话 id，决定 pm://active 的解析结果
  idempotencyKey?: string;    // 写操作应当携带；Hub 在去重窗口（默认 24h）内保证只执行一次
  ifVersion?: number;         // 乐观锁：对象当前版本 ≠ ifVersion 时返回 CONFLICT
  deadline?: string;          // ISO 时间或相对时长 "5s"；超时后返回 DEADLINE_EXCEEDED，并发出取消信号
  dryRun?: boolean;           // 只做校验、策略检查和仿真，不产生真实副作用
  lease?: string;             // 携带已经持有的租约 id
  approval?: string;          // 审批票据（06 章）
  reason?: string;            // 人能读懂的操作理由，进入审计
  budget?: { maxOps?: number; maxRisk?: RiskLevel }; // AI 调用的预算
}
```

## 3.3 结果结构（Result Envelope）

```ts
interface Result<T = any> {
  ok: boolean;
  code: ResultCode;           // 见 3.6
  message?: string;           // 给人看的说明
  data?: T;                   // 动词返回的数据
  uri?: string;               // 受影响的主对象
  version?: number;           // 操作之后的对象版本
  job?: string;               // 异步任务时返回 pm://hub/job/<id>
  retryable?: boolean;
  retryAfter?: string;        // 建议多久后重试
  hint?: string;              // 给 AI 的修复建议，例如“先 lease.acquire”“用 view=brief”
  details?: any;              // 结构化细节：违反的规则、当前状态等
  warnings?: string[];        // 例如数值被钳位、使用了遗留 URI
  trace?: { traceId: string; spanId: string; durationMs: number };
}
```

**规则**：
- 投影层**必须**原样透传 `code`、`retryable`、`hint`，不得把它们拼成一段自由文本。
- Provider 抛出的未捕获异常**必须**被 Hub 包装成 `INTERNAL`，栈信息只进日志，不进结果。
- Provider 对不认识的动作返回 `undefined`（v1 约定），Hub 再依次尝试 trait 默认实现；都没有处理时返回 `NOT_SUPPORTED`，并在 `details.available` 中列出可用的动作。

## 3.4 并发控制

### 3.4.1 三层机制

| 机制 | 粒度 | 用法 | 冲突时 |
|---|---|---|---|
| **乐观锁** `ifVersion` | 单个对象 | 先读后写的场景，写时带上读到的 version | `CONFLICT`，`details.current` 中带最新版本 |
| **租约** `lease` | 一个对象或一个 URI 前缀范围 | 持续多步的独占操作，例如 AI 接管、标定、批量布线 | 别人写入时返回 `LEASE_HELD`，`details.holder` 中带持有者 |
| **串行队列** | 单个对象 | Provider 内部对同一对象的写操作串行执行（v1 中的 `_runMutation`） | 排队等待 |

### 3.4.2 租约

```ts
lease.acquire({ scope: "pm://eda/" | "pm://eda/board/main" | ["uri", ...],
                mode: "exclusive" | "shared-read", ttl: "30s", purpose: "autoroute" })
→ { ok, data: { id, expiresAt } }
```

- 租约**必须**设置 TTL，持有方定期 `renew`。持有方失联后租约自动过期，**绝不**出现永久锁。
- v1 的 `notify_dev_start` / `notify_dev_end` 在 v2 中重新定义为：**以人类会话可见的方式获取和释放一个大范围租约**，再加上 UI 防误触蒙版（11 章）。

### 3.4.3 抢占优先级

当多个参与者争用同一个对象时，按以下优先级处理：

```
safety（安全系统 / 急停） > local-operator（设备现场的物理操作）> human（UI 用户）> ai（AI 代理）> automation（定时 / 规则）
```

- 高优先级参与者**可以**抢占低优先级租约。被抢占方会收到 `lease_changed` 事件，其后续写入返回 `PREEMPTED`。
- AI **绝不**能抢占人类的租约。需要时只能发起审批请求。

## 3.5 批处理与事务

```ts
batch(ops: Op[], { mode: "stop-on-error" | "best-effort" | "saga" | "atomic", dryRun? })
```

| 模式 | 语义 | 适用范围 |
|---|---|---|
| `stop-on-error`（默认） | 顺序执行，遇到第一个失败就停止；已经完成的操作保留 | 一般流水线 |
| `best-effort` | 全部执行，最后汇总每一项的结果 | 批量查询、批量非关键修改 |
| `saga` | 顺序执行；失败时按**逆序**调用已完成步骤的 `compensate` | 跨 Pack 或包含硬件的多步流程 |
| `atomic` | 全部成功或全部不生效 | **只有**当所有参与 Provider 都声明 `transactional: true` 时才可用（通常是同一个软件存储内的操作），否则返回 `NOT_SUPPORTED` |

**补偿声明**：每个有副作用的 action **应当**声明 `compensate`：

```yaml
actions:
  place_component: { risk: R1, compensate: { action: remove_component, args: { ref: "$result.ref" } } }
  move_to:         { risk: R3, compensate: { action: move_to, args: { pos: "$before.status.pos" } } }
  send_email:      { risk: R2, compensate: none }   # 不可补偿，需要明确写出 none
```

> [!WARNING]
> 物理动作的补偿**不等于**撤销：电机移回原位并不意味着“什么都没发生过”，期间可能已经发生碰撞或加工。所以风险等级 R3 及以上的动作在 saga 中**必须**先做 `dryRun`，并且补偿动作本身也要经过策略检查。

## 3.6 标准结果码

| code | ok | retryable | 含义 / 典型 hint |
|---|---|---|---|
| `OK` | ✅ | — | 成功（direct 模式已经生效） |
| `ACCEPTED` | ✅ | — | 已接受，异步收敛中（async 模式，或返回了 job） |
| `NOT_FOUND_OK` | ✅ | — | 删除的对象本来就不存在 |
| `INVALID_ARGUMENT` | ❌ | ❌ | 参数类型或格式错误 |
| `OUT_OF_RANGE` | ❌ | ❌ | 超出字段的 range 或 envelope |
| `NOT_FOUND` | ❌ | ❌ | URI 不存在；hint 会给出相近的 URI |
| `NOT_SUPPORTED` | ❌ | ❌ | 该 kind 不支持这个动词或动作；`details.available` 列出可用项 |
| `CONFLICT` | ❌ | ✅ | 版本冲突，重新读取后重试 |
| `PRECONDITION_FAILED` | ❌ | 视情况 | 生命周期状态或前置条件不满足；`details.lifecycle` 给出当前状态 |
| `LEASE_HELD` | ❌ | ✅ | 别人持有租约 |
| `PREEMPTED` | ❌ | ❌ | 自己持有的租约被更高优先级抢占 |
| `INTERLOCKED` | ❌ | 视情况 | 触发了安全互锁；`details.rule` 给出规则 |
| `SAFETY_TRIPPED` | ❌ | ❌ | 系统处于急停或安全状态 |
| `APPROVAL_REQUIRED` | ❌ | ✅ | 需要审批；`details.request` 给出审批单 URI |
| `PERMISSION_DENIED` / `UNAUTHENTICATED` | ❌ | ❌ | 权限不足 / 身份未认证 |
| `BUDGET_EXCEEDED` | ❌ | ❌ | 超出 AI 的操作预算 |
| `RATE_LIMITED` | ❌ | ✅ | 调用过于频繁；带 `retryAfter` |
| `UNAVAILABLE` | ❌ | ✅ | 对象离线，或 Provider 不可用 |
| `DEADLINE_EXCEEDED` | ❌ | ✅ | 超时（副作用可能已经发生，需要用幂等键重试） |
| `CANCELLED` | ❌ | ❌ | 被取消 |
| `DEVICE_FAULT` | ❌ | ❌ | 设备报告故障 |
| `PARTIAL` | ❌ | 视情况 | 批处理部分失败；`details.results` 给出每一项结果 |
| `RESYNC_REQUIRED` | ❌ | ✅ | 订阅游标过期，需要重新拉取快照 |
| `INTERNAL` | ❌ | ✅ | 内部错误 |

## 3.7 查询语言

`where` 使用一个 JSON 谓词子集，保证 AI 容易生成，Hub 也容易索引：

```json
{ "all": [
    { "field": "kind", "eq": "eda/trace" },
    { "field": "spec.width", "lt": { "value": 0.2, "unit": "mm" } },
    { "field": "meta.quality", "in": ["good", "uncertain"] },
    { "trait": "Focusable" },
    { "rel": { "role": "belongs_to", "uri": "pm://eda/net/3V3" } }
]}
```

可用运算符：`eq ne lt lte gt gte in nin exists match(正则) contains`，组合方式 `all any not`，此外还支持 `trait` 和 `rel`。比较 quantity 时会自动换算单位。

## 3.8 自描述（describe）

`describe(uri | kind)` 返回调用方需要的全部信息：

```json
{
  "kind": "lab/motor", "version": "1.2.0", "reconcile": "async",
  "traits": ["Movable", "Stoppable", "Lifecycle"],
  "fields": { "spec.position": { "type": "quantity", "unit": "mm", "range": [0, 300], "tolerance": 0.05, "slewRate": 50, "safeValue": null, "access": "rw" } },
  "actions": {
    "home":    { "risk": "R3", "idempotent": true,  "allowedIn": ["ready"], "args": {}, "returns": "job", "compensate": "none" },
    "move_to": { "risk": "R3", "idempotent": true,  "allowedIn": ["ready"], "args": { "position": { "type": "quantity", "unit": "mm" } }, "returns": "job" },
    "estop":   { "risk": "R0", "idempotent": true,  "allowedIn": ["*"], "priority": "safety" }
  },
  "lifecycle": { "states": ["ready", "busy.homing", "busy.moving", "fault", "safe", "offline"] },
  "safeState": { "spec.enabled": false },
  "interlocks": ["lab.door_closed_for_motion"],
  "examples": [{ "verb": "invoke", "action": "move_to", "args": { "position": "120mm" } }]
}
```

> [!TIP]
> `describe` 是 AI 免文档使用 PM 的关键。v1 中写死在 `if (action === …)` 分支里的动作，在 v2 中**必须**改为在 Manifest 中声明，`describe` 再从 Manifest 自动生成。
