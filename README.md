# ProgramMatter

把任意系统的可操控对象投影成一条统一的 **Matter 总线**：恒定地址（`pm://<pack>/<kind>/<id>`）、恒定动词（13 个）、可观测状态（spec/status/meta）、受策略约束的写入（R0–R4、租约、互锁、审批）。本仓库是该能力在 **DeepSeek Harness (DSH)** 上的实现与工程化封装。

```text
packages/core    @local/pm-core   与宿主无关的运行时内核（Store / Hub / Policy / Lease / Intent / Binding / Control）
packages/host    @local/programmatter  可安装的 DSH 插件包：技能 + 22 类对象 Provider + 投影 + Web 客户端
packages/console @local/pm-console     Console DSL 命令行（pmctl）
tests/           12 个离线套件（conformance 76 项、控件 66、pack 65、registry 69、MCP 27 …）
scripts/         一键测试入口
```

## 能力概览

- **对象模型**：22 个 `kind`（hub/tool/skill/job/session/agent/fs/plugin/schedule/goal/workspace/permission/web/subagent/setting/command/mcp/team/pack/takeover/registry/ui）
- **动词面**：`list query get describe relations create update delete invoke watch subscribe lease batch plan exec`（对外恒定 13 个 + 编排扩展）
- **安全层**：actor×risk 矩阵、预算、互锁、审批桥、dryRun、TTL 租约、`real|replay|shadow` 绑定、幂等键、deadline
- **投影面**：`pm` 工具（AI 入口）、MCP 12 工具、Console DSL（`pmctl` + 令牌鉴权的 `/pm-console`）、只读 HTTP/SSE（`/pm/status|objects|events`）、鉴权写回 RPC（`/pm-rpc/*`）
- **UI 控制面**：17 个前端控件作为 `pm://dsh/ui/<id>` 对象（desired `spec` ↔ observed `status`，含 cancel/send/open/kill 等动作）
- **Web 界面内 Console**：PM 状态条上的「控制台」按钮，输入脚本即刻执行（走鉴权 `/pm-rpc/console/execute`，与 CLI 同一套 DSL）
- **执行记录（Execution Ledger）**：`pm` 工具、UI 通道、Console、MCP 的每次调用都落一条记录（JSONL + 内存环，含 `traceId/requestId/callId`），以 `dsh/execution` 对象暴露，Console 里用 `history` 查看
- **可观测对象（Monitor）**：`pm://dsh/monitor/self` 聚合 health（live/ready/reasons）、metrics、派生 alerts 与最近事件；配 `/pm/healthz`、`/pm/readyz`、`/pm/metrics`、`/pm/monitor`
- **全局面板**：中央主面板（`main` slot + 侧边栏入口）展示执行记录流、统计和全局 Console，不随会话切换
- **分发层**：`pm.pack.yaml` 目录扫描 + V1–V8 校验 + 本地注册表（sha256 摘要、Ed25519 签名）
- **技能**：`packages/host/skills/programmatter` 包含 SKILL.md、13 章规范、schemas、types、examples、templates

## 快速开始

```bash
# 依赖与工作区链接（无外部运行时依赖）
pnpm install --offline        # 或 npm install

# 全部离线测试（12 套）
node scripts/run-tests.mjs

# 单个套件
node tests/pm.conformance.mjs

# Console（CLI：先确认 Host 已激活，令牌文件在 $DSH_HOME/programmatter/console.token）
node packages/console/bin/pmctl.js 'status; ls kind:dsh/ui'

# 也可以直接在 Web 界面：PM 状态条 →「控制台」→ 输入 status 回车
# 全局面板：状态条「全局面板」按钮，或侧边栏的 PM 入口；面板里同样有 Console
```

安装到 DSH：把 `packages/host` 以 `link:` 方式加入 profile 的依赖（包名 `@local/programmatter`），Loader 会读取 `dsh.bundle.patch` 与 `dsh.client` 并激活。运行时需要一个 Web profile 才有 `/pm-rpc` 与面板；headless 宿主只有工具与 MCP 面。

## 关键文档

- [可观测性审计](./docs/observability-audit.md)：规范 §10.3 对照、可观测对象清单、差距
- [架构说明](./packages/host/ARCHITECTURE.md)：分层、数据流、安全模型、测试矩阵、扩展点、已知限制
- [插件使用说明](./packages/host/README.md)：对象种类、动词、投影与验证方式
- [规范原文](./packages/host/skills/programmatter/SKILL.md)：ProgramMatter v2.0

## 状态

- 12/12 离线套件全绿（conformance 76/76）。
- 线上验证：DSH Web profile 下 22 类对象、17 个控件、`/pm-rpc` 通道 owner-only、MCP 12 工具、Pack 注册表 5 条。
- 已知限制见架构文档 §12（面板挂载偶发、`list` 的动作子集、SSE 单向、注册表无远程信任根等）。
