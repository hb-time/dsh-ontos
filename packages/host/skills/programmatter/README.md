# ProgramMatter 工程级设计规范与落地向导（v2.0）

> **把任意软件（API、前端、CLI、原生引擎）与硬件（传感器、执行器、总线设备、实验台、产线）统一投影为可寻址、可观测、可操作、受策略约束的对象总线（Matter Bus），并以恒定动词面向人、AI 与自动化开放。**

本套指南从 HB PCB Designer 的 v1 实践提炼并升级至**软硬件通用的工程级 v2.0 规范**。

---

## 一句话核心模型

```
任意程序 / 硬件能力
   ──[Transport → Driver → Provider]──▶  Matter(uri, kind, traits, spec/status, meta)
   ──[L3 策略：授权 · 风险 · 互锁 · 租约]──▶  恒定动词(get/list/query/describe/relations/create/update/delete/invoke/watch/subscribe/batch/lease)
   ──[L4 意图：parse → plan → exec]──▶  L5 投影(MCP 固定工具集 · Console DSL · HTTP/WS · UI 反馈)
```

---

## 全书目录

### 核心规范
| 章节 | 文件 | 核心内容 |
|---|---|---|
| **01** | [01_principles.md](01_principles.md) | 定义、12 条设计原则、PM 化边界（含硬实时红线）、与 REST / K8s / OPC UA / MCP 的关系 |
| **02** | [02_object_model.md](02_object_model.md) | URI ABNF 规范、`spec / status` 调和、UCUM 物理量类型、数据质量与新鲜度、生命周期 FSM、18 个标准 Trait、关系与会话焦点 |
| **03** | [03_verbs_semantics.md](03_verbs_semantics.md) | 恒定动词表、CallContext、Result Envelope、乐观锁与租约抢占、batch/saga 补偿、25 个标准结果码、查询语言、`describe` |
| **04** | [04_runtime_architecture.md](04_runtime_architecture.md) | L0–L5 六层架构、控制面与数据面分离（Stream/Blob）、事件溯源与 `resync`、HLC 时钟、联邦挂载、PM-Lite（MCU）与性能预算 |
| **05** | [05_adapters.md](05_adapters.md) | Transport / Driver / Provider 三层分离、`KindProviderV2` 接口、设备发现与热插拔、仿真与数字孪生绑定、前端适配器与 13 类来源速查 |
| **06** | [06_safety_security.md](06_safety_security.md) | 风险分级 R0–R4、安全状态、声明式互锁、包络/限速/看门狗、急停（E-Stop）、审批单、信息安全与 AI 防提示词注入、PM-HAZOP-lite |
| **07** | [07_pack_system.md](07_pack_system.md) | Pack 目录结构、Manifest 规范与校验规则 V1–V8、`registerPack`、版本与兼容、进程隔离与热重载、跨 Pack 组合包 |
| **08** | [08_projection.md](08_projection.md) | MCP 固定工具集（≤12）、Console DSL EBNF 与规划器、HTTP/WS 映射、UI 反馈与接管状态机（含租约与抢占） |

### 落地向导与工程实践
| 章节 | 文件 | 核心内容 |
|---|---|---|
| **09** | [09_wizard.md](09_wizard.md) | **12 步 PM 化向导**（每步含输入/动作/产出/关卡）、纯软件 5 步快速路径、常见卡点应对 |
| **10** | [10_engineering.md](10_engineering.md) | 测试金字塔、一致性测试套件（Core / Trait / Reconcile / 回流 / 意图 / 安全）、OTel 可观测性、性能工程、L0–L5 成熟度准入与治理 |
| **11** | [11_decisions_antipatterns.md](11_decisions_antipatterns.md) | 13 条建模决策表、按参数风险分档、20 条反模式清单 |
| **12** | [12_recipes.md](12_recipes.md) | 11 个场景配方：REST API、前端弹窗、CLI、原生引擎、Job、传感器、执行器、Modbus 总线、固件 OTA、数据库、LLM 服务 |
| **13** | [13_migration_v1_to_v2.md](13_migration_v1_to_v2.md) | 基于 HB PCB Designer 现仓的 4 阶段平滑迁移路线 |

### 机器可读契约、示例与模板
| 类别 | 文件 | 用途 |
|---|---|---|
| **JSON Schema** | [schemas/handle.schema.json](schemas/handle.schema.json) | `MatterHandle` 快照结构校验（Draft 2020-12） |
| **JSON Schema** | [schemas/envelope.schema.json](schemas/envelope.schema.json) | `CallContext` 与 `ResultEnvelope` 校验 |
| **JSON Schema** | [schemas/manifest.schema.json](schemas/manifest.schema.json) | `pm.pack.yaml` Pack Manifest 校验 |
| **TypeScript** | [types/pm.d.ts](types/pm.d.ts) | 运行时、Provider、Hub API 核心类型定义 |
| **Pack 示例** | [examples/eda.pack.yaml](examples/eda.pack.yaml) | 原生引擎类：HB PCB Designer EDA Pack |
| **Pack 示例** | [examples/ui.pack.yaml](examples/ui.pack.yaml) | 前端空间类：工作区/面板/视口/HUD Pack |
| **Pack 示例** | [examples/bench.pack.yaml](examples/bench.pack.yaml) | 硬件仪器类：可编程电源（含 R3/R4、互锁、看门狗、仿真） |
| **Pack 示例** | [examples/gh.pack.yaml](examples/gh.pack.yaml) | REST API 类：GitHub Issues（含 taint 标记与补偿） |
| **Pack 示例** | [examples/bringup.pack.yaml](examples/bringup.pack.yaml) | 跨 Pack 组合包：`eda` 网络 + `bench` 电源联调上电 |
| **工作表模板** | [templates/worksheet.md](templates/worksheet.md) | 可直接复制填写的 12 步设计表 + HAZOP + 准入清单 |

---

## 按角色推荐阅读路径

- **系统架构师 / Hub 实现者**：`01 → 02 → 03 → 04 → 06 → 07 → 13` + `schemas/` + `types/pm.d.ts`
- **软件 / 前端 Pack 作者**：`01 → 02 → 09（含 9.1 快速路径）→ 11 → 12（R1–R5）` + `examples/ui.pack.yaml` + `templates/worksheet.md`
- **硬件 / 嵌入式 Pack 作者**：`01 → 02 → 05 → 06 → 09 → 10（安全组）→ 12（R6–R9）` + `examples/bench.pack.yaml`
- **AI / MCP 集成者**：`01 → 03（动词/结果码/describe）→ 06（6.8 AI 安全）→ 08（MCP & Console）`
