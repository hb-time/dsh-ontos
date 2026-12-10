# 01 · 定义与设计原则

> 规范等级用语：**必须（MUST）**、**应当（SHOULD）**、**可以（MAY）**，含义同 RFC 2119。

## 1.1 定义

> **ProgramMatter 化（PM 化）**：把一个系统——可以是软件 API、前端界面、本地程序、原生引擎、硬件设备或整条产线——的能力，投影成一组**可寻址、可描述、可观测、可操作、相互关联、受策略约束**的对象（Matter）。之后所有参与者（人、AI、脚本、其他系统）都只用一套**恒定的动词**来操作这些对象。

形式化地写：

$$
\text{System} \xrightarrow{\text{PM 化}} \big(\mathcal{M},\ \mathcal{V},\ \mathcal{R},\ \mathcal{P},\ \mathcal{I}\big)
$$

| 符号 | 名称 | 内容 |
|---|---|---|
| $\mathcal{M}$ | Matter 集合 | 每个对象的形态是 `uri, kind, traits, spec, status, meta` |
| $\mathcal{V}$ | 恒定动词 | `get / list / query / describe / relations / create / update / delete / invoke / watch / subscribe / batch / lease` |
| $\mathcal{R}$ | 关系图 | 对象之间带角色的有向边 |
| $\mathcal{P}$ | 策略 | 权限、风险分级、互锁、租约、限幅、审批 |
| $\mathcal{I}$ | 意图层 | 高层语义 → `plan` → 原子动词序列 → `exec` → 轨迹（Trace） |

**判断一个系统是否已经 PM 化**：调用方只需要知道三件事——**它叫什么（URI）**、**它现在怎样（快照）**、**能对它做什么（describe）**，就能安全地完成任务，不需要阅读源码或私有接口文档。

## 1.2 十二条设计原则

### 建模类

**P1 名词优先（Noun-first）**
所有能力都**必须**挂在某个对象上。找不到主语的操作挂到最近的容器上（catalog / workspace / project / hub）。耗时过程本身也是名词（`job`）。

**P2 万物有址（Addressable）**
每个对象**必须**有全局唯一、稳定、人能读懂的 URI。别名（`active`、`default`）只是指针，不是新对象。

**P3 意图与事实分离（Spec / Status）**
可写的部分是**期望**（spec），可观测的部分是**事实**（status）。两者可以不一致，由调和机制（reconcile）收敛。纯软件对象可以声明为 `direct` 模式，此时期望和事实同时生效。这一条是软件和硬件能共用同一套模型的关键。

**P4 有类型、有单位、有质量（Typed / Unit-ful / Qualified）**
每个字段都**必须**有类型。物理量**必须**带单位（UCUM）。每个观测值都**应当**带上质量标记（quality）和观测时间（observedAt）。没有单位的物理数值视为缺陷。

**P5 面向接口编排（Trait-oriented）**
kind 说明“它是什么”，trait 说明“它能怎么用”。意图层和 AI **应当**面向 trait 编排，例如“把所有 `Switchable` 关掉”，而不是面向具体 kind 编排。

### 操作类

**P6 动词恒定（Uniform Verbs）**
增加功能只会增加 kind、trait 或 action，**绝不**增加协议级工具或端点。协议面的大小不随功能数量变化（O(1)）。

**P7 声明优先、命令其次（Declarative before Imperative）**
能用目标状态表达的修改，用 `update(spec)`；只有过程性的操作才用 `invoke(action)`。

**P8 每次调用都可追溯、可重入、有时限（Traceable / Idempotent / Bounded）**
每个写操作都携带 `requestId`、`traceId` 和 `deadline`，并且**应当**带幂等键。结果统一使用标准结构（envelope）。

### 安全类

**P9 默认安全（Safe by Default）**
每个可写对象都**必须**声明自己的安全状态（safe state）和风险等级。失联、超时或故障时，自动回到安全状态。急停（E-Stop）优先于一切。

**P10 先仿真、再实机（Simulate before Actuate）**
风险等级 ≥ R3 的动作由 AI 发起时，**必须**先在仿真或数字孪生上通过 `dryRun`。

**P11 外部数据不可信（Untrusted Data）**
来自外部的字段值**必须**标记来源（taint）。意图层**绝不**把对象属性中的文本当作指令执行。

### 体验类

**P12 隐形总线、显式反馈（Invisible Bus, Visible Effect）**
用户不需要看到“对象层”本身。每次写操作都**应当**在真实界面或真实设备上产生可感知的反馈：高亮、聚焦、动画、指示灯或蜂鸣。人工操作**必须**回流到总线（回流一致性），保证总线和真实世界始终一致。

## 1.3 PM 化的边界：哪些不该 PM 化

| 不该 PM 化 | 原因 | 替代做法 |
|---|---|---|
| 单条高频事件或采样点 | 对象数量会爆炸，Diff 也没有意义 | 用流对象（`Streamable`）加数据面 |
| 纯内部实现细节，例如缓存或线程 | 不是用户或 AI 会去“指着说话”的东西 | 不暴露；必要时作为 hub 的诊断属性 |
| 一次性提示（toast） | 没有可持续的状态 | 作为容器上的 `notify` 动作 |
| 秘密值 | 安全原因 | 用 `secret://` 引用 |
| 需要硬实时（< 1 ms）的闭环控制 | 总线不保证硬实时 | 闭环留在固件或 PLC 中，总线只设置目标和参数 |

> [!IMPORTANT]
> **ProgramMatter 是控制面和语义面，不是实时控制环。** 硬实时闭环（例如电机 PID、电源保护）**必须**留在设备侧。总线负责下发目标值（setpoint），观察结果，执行策略。

## 1.4 与相近范式的关系

| 范式 | 借鉴了什么 | 与 PM 的区别 |
|---|---|---|
| REST / 面向资源 | URI 和统一接口 | PM 加入了 trait、spec/status、关系、焦点、意图层和安全策略 |
| Kubernetes | spec/status、调和、控制器 | PM 面向人和 AI 的交互，并同时覆盖 UI 和硬件 |
| OPC UA / IoT 设备影子（Shadow） | 质量标记、期望/报告状态、信息模型 | PM 以 URI 和动词为中心，更轻量，可以跨软件域 |
| Plan 9 / “一切皆文件” | 统一命名空间 | PM 带有类型、关系和策略 |
| MCP | 面向 AI 的工具协议 | MCP 是 PM 的**一种投影**：PM 只投影出固定数量的通用工具 |
| 数字孪生 | 仿真和镜像 | 在 PM 里，孪生是同一个 kind 的另一种绑定模式（`sim / shadow`） |
