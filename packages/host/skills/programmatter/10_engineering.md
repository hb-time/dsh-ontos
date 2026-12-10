# 10 · 工程化：测试、可观测、性能、治理、成熟度

## 10.1 测试金字塔

```mermaid
flowchart TD
  A["HIL / 实机冒烟（少量，real 绑定）"] --> B["场景 / 意图测试（sim 绑定，跑 plan + exec + verify）"]
  B --> C["一致性测试套件（每个 kind 都自动运行）"]
  C --> D["Provider / Driver 单元测试 + 录制回放"]
```

| 层 | 绑定 | 运行时机 | 内容 |
|---|---|---|---|
| 单元 | mock driver | 每次提交 | Driver 编解码、Provider 映射逻辑 |
| 回放 | `replay` | 每次提交 | 用录制的真实设备或 API 交互数据做回归 |
| 一致性 | `sim` | 每次提交 | 10.2 中的全部条目，由 Hub 自动生成 |
| 场景 | `sim` / `shadow` | 每天 / 发布前 | 意图端到端运行、故障注入、并发争用 |
| HIL | `real` | 发布前 / 每周 | 实机冒烟、安全链路测试（急停、看门狗、互锁） |

## 10.2 一致性测试套件（Conformance）

Hub 根据 Manifest **自动生成**测试，每个 Pack 都必须通过。各条目按组划分，分别对应不同的成熟度等级。

### Core 组（L1–L2）
| ID | 断言 |
|---|---|
| C01 | `describe` 的输出与 Manifest 一致；每个字段都有 FieldSpec |
| C02 | 每个实例的 URI 都符合模板；`get(uri).uri == uri` |
| C03 | 快照可以 JSON 序列化，不含函数或循环引用 |
| C04 | 对同一个真实状态重复执行 upsert，**不产生** updated 事件（Diff 无噪声） |
| C05 | 每次 update 后 `version` 严格递增；只有 spec 变化时 `generation` 才递增 |
| C06 | 越界写入返回 `OUT_OF_RANGE`，并且状态不发生变化 |
| C07 | 未知动作返回 `NOT_SUPPORTED`，`details.available` 不为空 |
| C08 | 带相同 `idempotencyKey` 重复调用，只执行一次，并返回相同的 Result |
| C09 | `ifVersion` 不匹配时返回 `CONFLICT` |
| C10 | 每个对象都能沿 `belongs_to` 走到根对象 |
| C11 | `deadline` 很短时返回 `DEADLINE_EXCEEDED`，Provider 能感知到 `signal.aborted` |

### Trait 组（L2）
- 对每个声明的 trait，运行该 trait 的契约测试。例如 Switchable：`update {on:true}` 收敛后 `status.on == true`；进入安全状态后 `on == safeValue`。

### Reconcile 组（async kind）
| ID | 断言 |
|---|---|
| R01 | update 返回 `ACCEPTED`；在声明的超时时间内，`observedGeneration` 追上 `generation` |
| R02 | 仿真设备不响应时，超时后 `Reconciled=false`，并产生告警 |
| R03 | 连续快速修改 spec，最终收敛到最后一次的值 |

### 回流与焦点组（L3）
| ID | 断言 |
|---|---|
| F01 | 模拟人工操作（UI 事件或设备侧改值）后，在 N ms 内 Matter 状态与之一致 |
| F02 | UI 选中某个对象后，`pm://active` 指向它；反过来调用 `setActivated` 后 UI 出现高亮 |
| F03 | 不同会话的焦点相互隔离 |

### 意图组（L4）
| ID | 断言 |
|---|---|
| I01 | 每个 intent 的每个 pattern 都能解析出 params，并生成合法的 plan |
| I02 | plan 的 `maxRisk` 等于各步骤风险的最大值 |
| I03 | 在 sim 绑定下 exec 后，所有 verify 步骤通过 |
| I04 | saga 模式下注入中途失败，补偿动作按逆序执行 |

### 安全组（R2 及以上的 kind，L5 必须通过）
| ID | 断言 |
|---|---|
| S01 | actor=ai 调用 R3 动作且没有审批时，返回 `APPROVAL_REQUIRED` |
| S02 | 互锁条件成立时，返回 `INTERLOCKED`；条件数据为 stale 时，同样拒绝 |
| S03 | 触发急停后，范围内所有对象在 T_safe 内进入 safe，之后的写入返回 `SAFETY_TRIPPED` |
| S04 | AI 和 automation 调用 `reset_safety` 时返回 `PERMISSION_DENIED` |
| S05 | 停止喂看门狗后，对象在 `period × k` 内进入安全状态 |
| S06 | Provider 进程被杀掉后，硬件对象进入安全状态（由设备侧或边缘侧的看门狗保证） |
| S07 | 租约到期但没有续租时自动释放；AI 无法抢占人类持有的租约 |
| S08 | 外部来源（taint=external）字段中带有指令文本时，Console 不会执行 |
| S09 | 审计日志中有完整记录，敏感字段已经脱敏 |

### 联邦组（多 Hub）
- 上游断开时，副本的 quality 变为 stale；物理动作不会在离线期间排队；恢复后 `RESYNC` 流程正确。

## 10.3 可观测性

| 维度 | 规范 |
|---|---|
| **Trace** | 使用 W3C Trace Context。一个意图对应一个 traceId，形成的 span 层级为：plan → step → policy → provider → driver → transport。在 MCP 和 HTTP 投影上透传 `traceparent` |
| **Metrics** | `pm_calls_total{verb,kind,code}`、`pm_call_duration_ms{verb,kind}`、`pm_reconcile_lag_ms{kind}`、`pm_objects{kind,lifecycle,quality}`、`pm_events_total{type}`、`pm_policy_denied_total{reason}`、`pm_lease_active`、`pm_stream_drop_total` |
| **Logs** | 结构化 JSON 日志，必须包含 `traceId`、`requestId`、`uri`、`actor`；Provider 的日志按 Pack 打标签 |
| **健康** | `pm://hub/hub/self` 的 status 中包含各个 Pack 的健康状况；对外提供 `/healthz`（存活）和 `/readyz`（所有关键 Pack 都处于 ready） |
| **遥测聚合** | `matter_monitor` = 关键指标 + 活跃告警 + 最近事件（v1 已有，在此基础上扩展） |

## 10.4 性能工程

| 问题 | 规范做法 |
|---|---|
| Diff 成本 | 按字段做浅比较，大字段比较哈希；volatile 字段不参与 Diff；**禁止**每次变化都对整个对象做 `JSON.stringify` 比较（v1 的 `computeDiff` 需要改造） |
| 对象数量大 | 按需加载（on-demand）+ LRU 淘汰 + 分页式 `list`；`view=brief` 作为默认的列表视图 |
| 同步风暴 | poll 加抖动；push 合并写入（例如 16 ms 合批）；规则引擎做增量求值（只评估受影响对象相关的规则） |
| 事件风暴 | 订阅时在服务端过滤；高频更新合并（coalesce）为“最新值” |
| AI 上下文膨胀 | `list` 默认返回 brief 视图并限制条数；`describe` 支持 `fields=` 裁剪；大结果改为返回 blob 引用 |

## 10.5 成熟度分级与准入

| 等级 | 名称 | 准入条件（累积，必须满足之前所有等级的条件） | 允许的使用方 |
|---|---|---|---|
| **L0** | 未接入 | — | — |
| **L1** | 可见 | URI、kind、字段 schema、`get / list / describe`；C01–C03 通过 | 人和 AI 只读 |
| **L2** | 可操作 | 写入口全部覆盖；风险已标注；结果结构标准化；C 组和 Trait 组全部通过；async kind 通过 R 组 | 人；AI 可以执行 R0–R1 |
| **L3** | 可指代 | 回流和焦点；F 组通过；关系完整 | 人；AI 可以执行 R0–R1，并且可以跟随人的焦点 |
| **L4** | 可编排 | intents、plan dry-run、verify、monitors；I 组通过；有仿真绑定（硬件） | AI 在审批流程下可以执行 R2–R3 |
| **L5** | 可自治 | 安全组全部通过；`SAFETY.md` 已经评审；审计完整；通过 HIL 测试；人工签字 | AI 可以在预授权范围内执行 R2–R3，并且可以使用接管模式 |

> [!IMPORTANT]
> **准入由测试报告决定，不是自己声明就算数**。Manifest 中的 `maturity` 字段只是声明值，Hub 加载时会和一致性测试报告比对：报告中的等级低于声明值时，按报告中的等级执行策略。

## 10.6 治理

| 事项 | 规范 |
|---|---|
| 命名注册表 | Pack 名称和公共 trait 名称在注册表中登记；保留字见 07 §7.7 |
| 所有者 | 每个 Pack 都**必须**有 owner；R3 及以上的 Pack 还必须有安全负责人 |
| 评审 | 新 Pack 和主版本升级都需要评审，评审内容包括：Manifest、`SAFETY.md`、一致性测试报告 |
| Trait 演进 | 标准 trait 的修改走 RFC 流程；trait 版本独立管理，并且向后兼容 |
| 文档 | README 和 describe 由 Manifest 生成；人工文档只补充“为什么这样设计”和使用示例 |
| 指标看板 | 按 Pack 统计：调用量、错误率、策略拒绝率、平均收敛延迟、成熟度等级 |
| 事故复盘 | 安全相关事件（急停、互锁拒绝、看门狗超时）自动创建复盘记录，并关联 traceId |
