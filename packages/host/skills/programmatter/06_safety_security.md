# 06 · 安全：功能安全、信息安全、AI 安全

> [!CAUTION]
> 本章所述机制属于**软件层的纵深防御**，**不能替代**按照相关标准（如 IEC 61508、ISO 13849、IEC 62368、UL 等）设计的**硬件安全回路**，例如物理急停回路、熔断器、硬件限位。任何可能伤人、起火或损坏设备的系统，都**必须**先具备独立于软件的硬件保护。

## 6.1 风险分级

每个可写字段和每个动作都**必须**声明 `risk`：

| 等级 | 名称 | 定义 | 例子 |
|---|---|---|---|
| **R0** | 无副作用 / 保护性 | 只读，或者执行后让系统更安全 | get、describe、highlight、`estop`、`stop` |
| **R1** | 可逆的软件修改 | 只在本地软件状态内生效，可以撤销 | UI 布局、移动 PCB 元件、改线宽 |
| **R2** | 不可逆或对外可见 | 删除数据、对外发送、产生费用、公开发布 | 删除工程、发邮件、提交 PR、云资源扩容、下单 |
| **R3** | 物理动作（在安全包络内） | 驱动真实设备，但受到限位、限速和互锁约束 | 电机运动、电源输出、加热到设定温度、继电器吸合 |
| **R4** | 危险或破坏性 | 可能伤人、损坏设备或不可恢复 | 超出常规范围的高压或大电流、烧录熔丝位、固件刷写、解除限位 |

**默认策略矩阵**（Pack 可以收紧，**不得**放宽）：

| 参与者 \ 风险 | R0 | R1 | R2 | R3 | R4 |
|---|---|---|---|---|---|
| human | ✅ | ✅ | ✅（UI 二次确认） | ✅（设备在视线范围内或现场确认） | 双人确认 |
| ai | ✅ | ✅ | 审批，或者在会话的预授权范围内 | **先 dryRun，再审批**；需要持有租约 | ❌ 禁止（只能生成计划，交给人执行） |
| automation | ✅ | ✅ | 只允许白名单规则 | 只允许白名单规则，并且有包络约束 | ❌ |

## 6.2 安全状态（Safe State）

- 每个 R3 / R4 kind **必须**在 Manifest 中声明 `safeState`，例如 `{ spec.output: false, spec.enabled: false }`。
- Provider **必须**实现 `toSafeState()`：幂等、尽力而为、不依赖上游、不抛异常。
- 以下情况会**自动进入安全状态**：
  1. 触发急停；
  2. 看门狗超时（6.4）；
  3. 违反关键互锁（6.3，`onViolation: safe`）；
  4. 设备报告严重故障；
  5. 控制者会话断开，且该对象声明了 `safeOnControllerLoss: true`。
- 进入 `safe` 状态后，**必须**由**人类**执行 `reset_safety` 才能退出。AI 和 automation **不得**复位。

## 6.3 互锁（Interlock）

互锁是一种声明式规则，在**策略层**统一执行：

```yaml
interlocks:
  - id: lab.door_closed_for_motion
    description: 防护门打开时禁止任何运动
    scope: { trait: Movable, uriPrefix: "pm://lab1.motion/" }
    deny: { actions: ["move_to", "jog", "home"], specFields: ["spec.velocity"] }
    when: { uri: "pm://lab1.io/door/main", field: "status.closed", ne: true }
    onViolation: reject          # reject | safe（同时把受影响对象转入安全状态）
    staleAs: violated            # 条件数据为 stale 或 bad 时，按违反处理（默认）
  - id: bench.psu_current_vs_load
    scope: { uri: "pm://lab1.bench/psu/ch1" }
    deny: { specFields: ["spec.current_limit"] }
    when: { field: "spec.current_limit", gt: { value: 2, unit: "A" } }
    unless: { uri: "pm://lab1.bench/load/heater", field: "spec.rated_current", gte: { value: 2, unit: "A" } }
```

**规则**：
- 判断互锁条件所依赖的数据，quality 不是 `good` 时**默认视为违反**（失效安全，fail-safe）。
- 互锁**必须**在离设备最近的 Hub 执行（见 04 §4.6）。
- 互锁命中时返回 `INTERLOCKED`，并在 `details` 中给出规则 id 和条件当前的取值，让 AI 能够理解原因并调整计划，例如先请人关门。

## 6.4 包络、限速与看门狗

| 机制 | 声明位置 | 执行位置 |
|---|---|---|
| **数值包络** | FieldSpec 的 `range`，加上 Pack 配置中更紧的 `envelope` | 策略层（拒绝）+ 设备侧（硬限位） |
| **变化率** | `slewRate` | Provider 按斜坡下发；设备侧应当再做一次限制 |
| **占空和频率** | 动作的 `rateLimit: "10/min"`、`dutyCycle` | 策略层 |
| **累计量** | `budget`，例如“本会话最多移动 2 m”、“最多加热 30 min” | 策略层 |
| **看门狗** | kind 声明 `watchdog: { period: "1s", onTimeout: "safe" }` | 控制者（Hub 或 AI 会话）定期喂狗；**设备或边缘侧**负责判定超时 |

> [!IMPORTANT]
> 对于 R3 及以上的持续输出（例如加热、电机持续运转、电源输出），**应当**采用“死人开关”语义：控制方必须持续续租或喂狗，一旦中断，设备自动回到安全状态。

## 6.5 急停（E-Stop）

- 全局急停对象是 `pm://hub/safety/estop`，每个边缘 Hub 还有本地急停 `pm://<mount>.hub/safety/estop`。
- `invoke(estop, "trip", {reason})`：
  - 优先级最高，**绕过**队列、租约和审批，任何已认证的参与者都可以触发（包括 AI）；
  - 依次对范围内所有 R3 / R4 对象调用 `toSafeState`；
  - 状态锁定（latched），之后所有写入都返回 `SAFETY_TRIPPED`；
- `invoke(estop, "reset")`：只允许人类执行，并且**必须**附带确认信息；复位后对象回到 `initializing`，不会自动恢复之前的输出。
- 软件急停**必须**与硬件急停回路联动：硬件急停触发时上报事件，软件跟随转入安全状态。软件急停**不能**被当作硬件急停的替代品。

## 6.6 审批（Approval）

```text
AI: invoke(axis/x, move_to, {...})  → APPROVAL_REQUIRED, details.request = pm://hub/approval/ap-12
人: 在 UI 中查看审批单（包含 plan、dryRun 预测结果、影响面、风险等级）→ approve / reject
AI: 用 ctx.approval=ap-12 重新调用 → 执行
```

- 审批单本身是 Matter（`pm://hub/approval/*`），可以订阅。
- 审批**必须**绑定具体内容（URI、动作、参数的哈希和有效期），**不得**做成通用通行证。
- 会话预授权：人类**可以**给 AI 会话预先授权，例如“在 `pm://eda/` 范围内的 R2 操作，30 分钟内免审批”，授权记录在会话对象上并且可以撤销。

## 6.7 信息安全

| 主题 | 要求 |
|---|---|
| **认证** | 人类：OIDC / 本地账户；AI 代理：委托令牌，必须关联一个委托人；设备和节点：mTLS 或设备证书；本地嵌入式模式也**应当**区分会话身份 |
| **授权** | RBAC 加 ABAC：策略对 `actor × verb × uriPattern × risk × trait` 求值；默认拒绝 |
| **能力令牌** | 给外部系统或 AI 下发范围受限的令牌，例如只允许 `invoke` `pm://gh/issue/*` 的 `comment` 动作，有效期 2 h |
| **传输** | 跨进程或跨主机**必须**加密（TLS / mTLS）；MCP over HTTP 需要鉴权（v1 中 `POST /mcp` 加反向代理隧道的组合**必须**补上鉴权） |
| **命令签名** | 跨 Hub 下发 R3 及以上的指令时，应当签名，并带上时间戳和 nonce 防止重放 |
| **审计** | 每次写操作记录：时间、actor、委托人、会话、URI、动词或动作、参数（敏感字段脱敏）、结果码、traceId、审批 id；日志用哈希链防篡改 |
| **密钥** | `secret://` 引用 + 密钥存储；**禁止**在 spec、status、事件或日志中出现明文 |
| **多租户** | 用 URI 前缀或独立 Hub 隔离；跨租户关系默认不可见 |
| **供应链** | Pack 需要签名，Manifest 中声明所需权限（例如“访问串口”、“访问网络域名 X”），安装时由人确认 |

## 6.8 AI 专项安全

| 威胁 | 防护 |
|---|---|
| **提示词注入**：外部数据（issue 正文、网页、设备名称）中混入指令 | 外部来源字段标记 `meta.taint=external`，投影给 LLM 时用数据边界包裹；Console **绝不**执行来自对象属性的文本；`plan` 只能由意图模板和 trait 生成 |
| **越权编排** | 每次调用都按 actor=ai 重新求值策略；预算（`budget.maxOps`、`maxRisk`）在会话级别强制执行 |
| **幻觉 URI 或动作** | 返回 `NOT_FOUND` / `NOT_SUPPORTED`，并在 hint 中给出相近的候选，引导 AI 先 `describe` |
| **失控循环** | 会话级速率限制；相同的失败调用重复 N 次后熔断，并通知人类 |
| **不可解释** | 每个 plan 都要有 `explain` 字段，例如“为什么选择这些对象”；trace 可以回放 |
| **静默破坏** | R2 及以上操作的结果必须带影响面（受影响的对象列表和 Diff 摘要），并显式反馈到 UI 上（P12） |

## 6.9 安全分析流程（PM-HAZOP-lite）

在把每个 R2 及以上的 kind 纳入总线之前，填写下表（放进 Pack 仓库的 `SAFETY.md`）：

| 对象 / 动作 | 偏离 | 可能后果 | 现有保护（硬件 / 设备 / Hub） | 风险等级 | 需要新增的措施 |
|---|---|---|---|---|---|
| axis/x.move_to | 目标越界 | 撞击限位 | 硬限位开关 + range | R3 | envelope 收紧到 0–290 mm |
| axis/x.move_to | 防护门打开 | 夹伤 | 门磁连锁继电器 | R3 | interlock `door_closed_for_motion`，staleAs=violated |
| axis/x | 上位机失联 | 持续运动 | — | R3 | watchdog 1 s → safe |
| psu/ch1.spec.voltage | 设定过高 | 烧毁负载 | OVP | R3 | 按负载额定值做 interlock |

偏离引导词：**过多 / 过少 / 反向 / 过早 / 过晚 / 不该执行时执行 / 该执行时没执行 / 数据过期 / 重复执行 / 并发冲突**。
