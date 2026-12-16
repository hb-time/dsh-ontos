# 07 · Pack 体系：聚合的单位

Pack 是 PM 化的**交付单位和聚合单位**。一个程序、一个设备家族或一个功能集，就对应一个 Pack。
机器可读定义见 [manifest.schema.json](schemas/manifest.schema.json)；完整示例见 [examples/](examples/)。

## 7.1 Pack 目录结构

```
packs/<name>/
├── pm.pack.yaml          # Manifest（必须）
├── providers/            # 各 kind 的 Provider 实现
├── drivers/              # Driver / Codec（可以引用共享的 driver 包）
├── sim/                  # 仿真 Provider 或 Driver（硬件 Pack 必须有）
├── intents/              # 意图模板（也可以内联在 Manifest 中）
├── tests/
│   ├── conformance.*     # 运行 Hub 提供的一致性测试套件（10 章）
│   └── recordings/       # 录制数据，用于 replay
├── SAFETY.md             # 安全分析（R2 及以上的 Pack 必须有）
├── CHANGELOG.md
└── README.md             # 由 Manifest 自动生成，再加上人工补充
```

## 7.2 Manifest 规范

```yaml
pm: "2.0"                         # 所遵循的规范版本
pack: bench                       # 命名空间：小写，全局唯一（在注册表中登记）
version: 1.3.0                    # 语义化版本（semver）
title: 实验台仪器
owner: hw-team@example.com
license: MIT
maturity: L4                      # 声明的成熟度（10 章），由一致性测试核验
requires:
  hub: ">=2.0 <3"
  packs: { hub: ">=2.0" }         # 依赖的其他 Pack
  traits: { Switchable: 1, Measurable: 1, Stoppable: 1 }
permissions:                      # 安装时由人确认
  - transport: serial
  - transport: tcp
    hosts: ["192.168.10.0/24"]
config:                           # 配置 schema，按环境区分（dev / sim / prod）
  scanInterval: { type: duration, default: "5s" }
kinds:
  - kind: psu                      # 完整名为 bench/psu
    title: 可编程电源通道
    uri: "pm://bench/psu/{serial}.{channel}"
    reconcile: async
    traits: [Switchable, Levelable, Measurable, Stoppable, Lifecycle]
    lifecycle: { extra: ["busy.ramping"] }
    fields:
      spec.on:            { type: bool, access: rw, risk: R3, safeValue: false, description: 输出开关 }
      spec.voltage:       { type: quantity, unit: V, range: [0, 30], step: 0.01, tolerance: 0.02, slewRate: 5, risk: R3, safeValue: 0, access: rw, description: 电压设定 }
      spec.current_limit: { type: quantity, unit: A, range: [0, 3], step: 0.001, risk: R3, access: rw, description: 限流 }
      status.voltage:     { type: quantity, unit: V, access: r, maxAge: "1s", volatile: true, description: 实测电压 }
      status.current:     { type: quantity, unit: A, access: r, maxAge: "1s", volatile: true, description: 实测电流 }
      status.mode:        { type: enum, enum: ["CV", "CC", "OFF"], access: r, description: 工作模式 }
    actions:
      ramp_to:  { risk: R3, idempotent: true, allowedIn: [ready], args: { voltage: { type: quantity, unit: V }, rate: { type: quantity, unit: V/s } }, returns: job, compensate: none }
      estop:    { risk: R0, idempotent: true, allowedIn: ["*"], priority: safety }
    safeState: { spec.on: false, spec.voltage: 0 }
    watchdog: { period: "2s", onTimeout: safe }
    relations: [{ role: belongs_to, to: bench/instrument }, { role: connected_to, to: "*" }]
    discovery: { via: [usbtmc, lxi], fingerprint: "{vendor}:{serial}", autoClaim: false }
    sim: { provider: sim/psu }
interlocks: [ ... ]               # 见 06 §6.3
monitors:
  - { id: bench.psu_cc_mode, severity: warn, when: { kind: bench/psu, field: status.mode, eq: CC }, message: "{label} 进入恒流模式（限流触发）" }
intents:
  - id: bench.power_up
    patterns: ["上电 {target} 到 {voltage}", "power {target} {voltage}"]
    params: { target: { type: uri, trait: Levelable }, voltage: { type: quantity, unit: V } }
    plan:
      - { verb: lease.acquire, scope: "$target", ttl: 60s }
      - { verb: update, uri: "$target", spec: { current_limit: "$config.defaultCurrentLimit" } }
      - { verb: invoke, uri: "$target", action: ramp_to, args: { voltage: "$voltage", rate: "1V/s" } }
      - { verb: update, uri: "$target", spec: { on: true } }
    verify: [{ uri: "$target", field: status.voltage, approx: "$voltage", within: "2%", timeout: 10s }]
    explain: "为 {target} 设定限流后，按 1 V/s 斜坡升到 {voltage} 并打开输出"
legacy:                           # v1 兼容：短 URI 的别名
  aliases: { "pm://psu/{id}": "pm://bench/psu/{id}" }
```

### 7.2.1 Manifest 校验规则（由 Hub 在加载时执行）

| # | 规则 |
|---|---|
| V1 | 声明的每个 trait 所要求的字段和动作，都**必须**存在且类型兼容 |
| V2 | 有 `risk ≥ R3` 的字段或动作时，kind **必须**有 `safeState`、`Stoppable` trait 和 `sim`；并且**应当**有 `watchdog` |
| V3 | 每个 `quantity` 字段**必须**带 `unit` |
| V4 | `reconcile: async` 的可写字段**应当**带 `tolerance`（数值型）或者给出相等判定规则 |
| V5 | 每个有副作用的动作**必须**写明 `compensate`（可以是 `none`） |
| V6 | intents 中的每个 plan 步骤只能使用标准动词，引用的 action 和字段**必须**存在 |
| V7 | URI 模板中的变量**必须**都能从 spec 或发现信息中得到 |
| V8 | 除 `Describable` 之外，每个 kind 至少要声明一条 `belongs_to` 关系，或者把自己声明为根对象 |

## 7.3 注册 API

```ts
await PM.registerPack(manifest, {
  providers: { psu: PsuProvider, instrument: InstrumentProvider },
  drivers:   { real: ScpiDriver, sim: PsuSimDriver },
  binding:   process.env.PM_BINDING ?? "real",     // real | sim | shadow | replay
  config:    loadConfig("bench", env),
});
```

`registerPack` 会依次完成：Manifest 校验（V1–V8）→ kind 注册 → 挂载 intents、monitors 和 interlocks → 启动 Provider → `resync` → 把 `pm://hub/pack/bench` 置为 ready。
v1 的 `registerKindProvider(kind, provider)` 继续保留，作为底层 API；内部会构造一个只含单个 kind 的匿名 Pack。

## 7.4 版本与兼容

| 层 | 版本形式 | 兼容策略 |
|---|---|---|
| 规范 | `pm: "2.0"` | 小版本只做增量；大版本提供迁移指南和兼容层 |
| Pack | semver | **主版本**：删除或重命名 kind、字段或动作，改变语义；**次版本**：新增；**补丁**：修复 |
| kind schema | 跟随 Pack 版本；每个 kind 可以有 `schemaVersion` | 字段重命名时提供 `migrations`，Hub 在加载快照或日志时自动迁移 |
| 动作 | 名称不变时，参数只能增加可选项 | 需要破坏性修改时新建动作（`move_to_v2`），旧动作标记 `deprecated: {since, removeIn, use}` |
| 固件 / 外部 API | 记录在 `status.firmware` 或 `status.apiVersion` | Manifest 中的 `compat` 矩阵声明支持哪些版本；版本不在矩阵内时，对象进入 `fault`，原因为 `UnsupportedFirmware` |

**弃用流程**：标记 deprecated → 调用时在 `warnings` 中提示 → 在 `describe` 中标出 → 经过一个次版本周期后，在下一个主版本中删除。

## 7.5 隔离与资源

| 信任等级 | 运行方式 | 适用 |
|---|---|---|
| `core` | Hub 进程内 | 官方 Pack，经过审计 |
| `trusted` | 进程内 worker 线程 | 团队内部 Pack |
| `isolated` | 独立进程（通过 IPC 实现 Provider 协议） | 第三方 Pack、带原生依赖的 Pack |
| `remote` | 远端 Hub（通过联邦挂载） | 跨主机设备 |

- 每个 Pack 都有资源配额：CPU 时间、内存、对象数量、事件速率。超出配额时节流，严重超出时熔断，Pack 状态转为 `fault`，不影响其他 Pack。
- **热重载**：`invoke(pm://hub/pack/<name>, "reload")`。重载前先获取该 Pack 范围的租约，重载后执行 `resync`。对象的 URI 和历史记录保持不变。
- Provider 崩溃时，所属对象的 quality 转为 `unknown`，lifecycle 转为 `offline`，硬件对象按 watchdog 规则进入安全状态，然后由 Hub 自动重启该 Pack（带退避）。

## 7.6 Pack 之间的协作

- Pack 之间**只能**通过 Hub 的 URI 和动词交互，**不得**直接 import 对方的 Provider 内部实现。
- 跨 Pack 关系使用完整 URI，例如 `pm://eda/net/3V3 --connected_to--> pm://bench/psu/SN1.1`（把板上的电源网络连到实验台电源）。
- 跨 Pack 意图放在**组合 Pack** 中（例如 `bringup` Pack），它只包含 intents 和 monitors，不包含 Provider：

```yaml
pack: bringup
requires: { packs: { eda: ">=2", bench: ">=1.3" } }
intents:
  - id: bringup.power_rail
    patterns: ["给板子上电 {net}"]
    params: { net: { type: uri, kind: eda/net } }
    plan:
      - { verb: relations, uri: "$net", roles: [connected_to], as: supply, filter: { kind: bench/psu } }
      - { verb: get, uri: "$net", as: netInfo }
      - { intent: bench.power_up, args: { target: "$supply[0].uri", voltage: "$netInfo.spec.nominalVoltage" } }
```

## 7.7 注册表与分发

- 维护一个 **Pack 注册表**：记录 Pack 名称、所有者、版本、成熟度、签名公钥、权限清单。
- 安装流程：下载 → 校验签名 → 展示权限和风险摘要（例如“包含 R3 动作 4 个”）→ 人工确认 → `registerPack`。
- 命名：Pack 名称先到先得，并经过评审；保留名称 `hub`、`ui`、`sys`、`sim`、`session`。
