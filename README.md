<p align="center">
  <img src="assets/logo.svg" width="72" height="72" alt="ontos logo">
</p>

<h1 align="center">ontos</h1>

<p align="center"><strong>Precision control for every system.</strong></p>

<p align="center">
  <a href="./tests"><img src="https://img.shields.io/badge/tests-24%20suites-brightgreen" alt="tests"></a>
  <a href="./tests"><img src="https://img.shields.io/badge/checks-1634-brightgreen" alt="checks"></a>
  <a href="./package.json"><img src="https://img.shields.io/badge/node-%3E%3D22-339933" alt="node"></a>
  <a href="./package.json"><img src="https://img.shields.io/badge/runtime%20deps-0-blue" alt="runtime dependencies"></a>
</p>

ontos 可以独立运行，也可以作为 **DeepSeek Harness (DSH)** 插件加载。它把任意系统的可操控对象投影为一条统一的 **Matter 总线**——恒定地址（`pm://<pack>/<kind>/<id>`）、恒定动词、可观测状态、受策略约束的写入。独立应用直接提供面板和 Console；装进 DSH 后，同一套对象也覆盖 Harness 自身、多智能体五阶段管道与工作区并行任务板。

## 特性

- **统一对象模型**：35 个对象 kind，13 个恒定动词，统一 URI、spec/status/meta 与事件流。
- **策略与安全**：actor × risk 矩阵（R0–R4）、humanOnly 闸门、审批、TTL 租约、预算与急停。
- **五阶段信息管道**：编排 → 执行 → 工具 → 验证 → 人工，阶段契约、消息投递与版本化工件。
- **工作区并行任务板**：DAG 依赖与交付契约、git worktree 隔离、合并闸门、预算/时间约束、Gantt、五泳道控制面。
- **可观测性**：health/metrics/alerts、事件流、执行账本、只读 HTTP/SSE 与监控对象。
- **多入口**：`pm` 工具、MCP 12 工具、Console DSL、Web 面板、17 个 UI 控件。
- **零运行时依赖**：离线测试套件覆盖协议、管道、任务板、客户端与站点。

完整能力清单见 [docs/features.md](./docs/features.md)。

## 架构

```text
packages/host      @local/ontos        DSH 插件：35 类 Provider、投影、Web 客户端、技能
packages/console   @local/pm-console   Console DSL CLI（pmctl）
site/              产品站点（S03，静态）
# 运行时内核 @ontos/core  位于同级仓库 ../ontos-core（github.com/hb-time/ontos-core，独立仓库 + workspace link）
#   → Matter store/runtime、策略/租约/意图/绑定/控件 + Pack/注册表/执行台账/监控/MCP/遥测
```

```text
Matter 对象（pm://...） → Hub / Providers → 策略层 → pm 工具 / MCP / HTTP+SSE / Console / Web 面板
```

分层、数据流、安全模型与扩展点见 [packages/host/ARCHITECTURE.md](./packages/host/ARCHITECTURE.md)。

## 快速开始

要求 Node.js >= 22。`@ontos/core` 无运行时依赖；独立应用使用 `yaml`、`react` 与 `react-dom` 提供 Pack 解析和面板渲染。DSH 插件路径仍由 Harness 提供 YAML 与浏览器运行时。

一条命令启动独立应用：

```bash
pnpm install
pnpm start
```

`pnpm start` 会在 `$ONTOS_HOME`（默认 `~/.ontos`）里准备一套自带的 DeepSeek Harness，再同时拉起面板和 Console。缺少 DSH 时，它把固定版本 `@deepseek-ai/dsh@0.3.0-rc.4` 安装到 `$ONTOS_HOME/dsh-runtime`。随后创建独立的 DSH home `$ONTOS_HOME/dsh`、profile `ontos`，并把本仓库的 `@local/ontos` 插件装进这个 profile。用户原来的 `~/.dsh`、Web profile 和 `3080` 端口不会被改写。

启动日志会打印 `panel`、`bundled DSH`、`dsh home` 和 `plugin`。默认面板是 `http://127.0.0.1:3091/`，Console 是 `http://127.0.0.1:3092/pm-console`。自带 DSH 使用附近的空闲端口，并避开 `3080`/`3081`/`3091`/`3092`。若默认面板端口已被占用，进程会改用附近的空闲端口。浏览器打开 `panel` 地址即可看到任务板。停止：在该终端按 Ctrl-C，自带 DSH 会一起退出。

全新安装不会从原来的 DSH home 自动复制模型。启动后打开日志里的 `setup` 地址，或运行 `node packages/host/standalone.js setup-model --base-url http://llm-relay.service --model M31F --import-local-key`，由 Ontos 把 relay、模型和密钥写入 `$ONTOS_HOME/dsh`。`--import-local-key` 只读取本机 DSH env 中的 `LLM_RELAY_API_KEY`，不改 `~/.dsh`，也不打印密钥。配置后重启 Ontos。如果还没有模型或密钥，应用仍会启动，并在日志里写明 `DSH model config is missing`。

可选参数：`--host 127.0.0.1 --port 3091 --console-port 3092 --workspace /path/to/project`。应用数据写在 `$ONTOS_HOME`，不写进源码树。从本仓库目录启动时，任务板工作区默认是 `$ONTOS_HOME/workspace`；在其他目录启动时使用当前目录。

任务卡「创建」后点「启动任务」，或 Hub `schedule`，会用这套自带 DSH 的 headless profile 运行。结果写在任务卡上，也会出现在 `collect` 里。自带 profile 能提供的 Harness 对象（工具、Agent、审批等）会接到独立面板的总线上；任务板本身仍由独立应用提供。模型或密钥未配置时，启动任务的失败信息包含 `DSH model config is missing`。调度细节见 [docs/dsh-schedule.md](./docs/dsh-schedule.md)。

也可以继续把 ontos 装进用户自己的 DSH。那条插件路径保持不变。

安装到 DSH：将 `packages/host` 以 `link:` 方式加入 Web profile 的依赖：

```json
"@local/ontos": "link:/absolute/path/to/ontos/packages/host"
```

启动 DSH Web profile 后，DSH Loader 会读取 `dsh.bundle.patch` 与 `dsh.client` 并激活插件。`/pm-rpc` 与 Web 面板需要 Web profile；headless 宿主只提供 `pm` 工具与 MCP 面。完整步骤与运行时位置见 [packages/host/README.md](./packages/host/README.md)。

## 使用

- **AI / MCP**：`pm` 工具与 12 个 MCP 工具，覆盖 `list/get/describe/relations/create/update/invoke/...` 等恒定动词。
- **Web 面板**：侧边栏 `ontos` 入口打开工作区任务板；点击已启动任务卡下钻到五阶段管道，面包屑返回；未启动草稿卡打开右侧编辑抽屉。
- **Console**：独立应用把令牌写在 `$ONTOS_HOME/console.token`（默认 `~/.ontos`）。插件路径仍用 `$DSH_HOME/ontos/console.token`。CLI：`node packages/console/bin/pmctl.js 'status; ls kind:dsh/ui'`。
- **HTTP**：只读 `/pm/status`、`/pm/objects`、`/pm/events`；写操作走鉴权 `POST /pm-rpc/<endpoint>`。
- **产品站点**：`python3 -m http.server 8130 --bind 127.0.0.1`，打开 `http://127.0.0.1:8130/site/`。

## 文档

| 文档 | 内容 |
| --- | --- |
| [docs/features.md](./docs/features.md) | 完整能力清单与实现要点 |
| [docs/pipeline-lanes.md](./docs/pipeline-lanes.md) | 五阶段信息管道、对象契约与面板主界面 |
| [docs/workspace-board.md](./docs/workspace-board.md) | 工作区并行任务板：DAG、工作树隔离、合并闸门、预算与时间约束 |
| [docs/dsh-schedule.md](./docs/dsh-schedule.md) | 通过 ontos 启动、跟踪并收取 DSH 会话/任务 |
| [docs/pipeline-delivery.md](./docs/pipeline-delivery.md) | 交付对照表、验证证据与已知限制 |
| [docs/observability-audit.md](./docs/observability-audit.md) | 可观测性审计与差距 |
| [packages/host/ARCHITECTURE.md](./packages/host/ARCHITECTURE.md) | 分层、数据流、安全模型、测试矩阵与扩展点 |
| [packages/host/README.md](./packages/host/README.md) | 插件使用说明：对象种类、动词、投影与验证 |
| [packages/host/skills/ontos/SKILL.md](./packages/host/skills/ontos/SKILL.md) | ontos v2.0 规范原文 |
| [DESIGN.md](./DESIGN.md) | S03 设计系统与浏览器验证记录 |
| [site/index.html](./site/index.html) | 产品站点源码（静态、离线） |

## 测试

```bash
node scripts/run-tests.mjs                 # 全部 24 个套件
node tests/pm.workspace-board.test.mjs     # 单个套件
node tests/pm.conformance.mjs
```

当前基线：**24 套件，1634 项检查**（conformance 79、client 621、controls 75、registry 69、pipeline 292、pack 65、console 57、lanes 50、observe 55、executions 37、mcp 27、monitor 29、workspace-board 66、standalone 15、schedule 14、bundle 6、site 30 等）。冒烟套件仍指向本机 DSH 安装路径。测试矩阵与已知限制见 [docs/pipeline-delivery.md](./docs/pipeline-delivery.md) 与 [ARCHITECTURE.md](./packages/host/ARCHITECTURE.md)。

## 贡献

欢迎提交 issue 与 PR。提交前请：

1. 运行 `node scripts/run-tests.mjs`，确保全部通过；
2. 为行为变更补充对应测试与文档；
3. UI 改动遵循 [DESIGN.md](./DESIGN.md)，保持离线测试与站点契约通过。

## 状态

- 离线套件覆盖协议、面板、管道、任务板与独立运行；已在 DSH Web profile 下完成真实浏览器与鉴权通道验证。
- 已知限制见 [packages/host/ARCHITECTURE.md](./packages/host/ARCHITECTURE.md) §12。

## License

当前仓库尚未声明开源许可证；添加 `LICENSE` 前保留所有权利。
