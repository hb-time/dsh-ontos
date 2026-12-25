# 通过 ontos 调度 DSH

ontos 可以把一次 DSH 运行当成可启动、可跟踪、可收取结果的任务。调度入口是 Hub 动作和任务卡 `start`，不再只把 `pm` 工具暴露在 DSH 插件内部。

这里的「调度」指：用一段 prompt 和工作区启动 DSH 会话/任务，观察状态，并取回最终结果。五阶段 recruit、子代理和面板内 live agent 仍依赖进程内 Harness 服务。

## 入口

| 入口 | 调用 | 作用 |
| --- | --- | --- |
| Hub `schedule` | `invoke pm://dsh/hub/self schedule {prompt, workspace?, wait?}` | 用 prompt 和工作区启动一次 DSH 运行 |
| Hub `collect` | `invoke pm://dsh/hub/self collect {jobId\|sessionId, wait?}` | 读取状态；`wait:true` 时等到结束并返回结果 |
| 任务卡 `start` | `invoke pm://dsh/task_card/<id> start` | 独立模式下若没有进程内 session controller，用任务目标和工作区路径启动 DSH |
| 会话 / 任务对象 | `get pm://dsh/session/<id>`、`get pm://dsh/job/<id>`、`invoke … output` | 跟踪会话与作业输出 |

独立应用示例：

```bash
# 终端 1：安装缺失的 DSH，配置自带 profile，并同时启动面板和 Console
pnpm start

# 终端 2：调度走启动进程准备好的自带 DSH home。不要改用户原来的 ~/.dsh
ONTOS_HOME="${ONTOS_HOME:-$HOME/.ontos}" node packages/console/bin/pmctl.js 'invoke pm://dsh/hub/self schedule {"prompt":"summarize this workspace","workspace":"/path/to/repo","wait":true}'
```

未走 Console 时，同一动作也可 `POST /pm-rpc/pm/verb`：

```json
{ "verb": "invoke", "args": { "uri": "pm://dsh/hub/self", "action": "schedule", "args": { "prompt": "summarize this workspace", "workspace": "/path/to/repo" } } }
```

随后用返回的 `jobId` 或 `sessionId` 调用 `collect`。

## 两条运行路径

**DSH 插件路径（进程内）**  
Harness 已挂载 `sessionController`。任务卡 `start` 仍创建会话并启动五阶段管道。Hub `schedule` 走同一套 `create` + `prompt`，不额外拉起 CLI。

**独立模式**  
`pnpm start` 先确保 `$ONTOS_HOME/dsh-runtime` 里有 `@deepseek-ai/dsh@0.3.0-rc.4`，再把 profile `ontos` 和 `@local/ontos` 写进 `$ONTOS_HOME/dsh`。调度器使用这份自带二进制，并设置 `DSH_HOME=$ONTOS_HOME/dsh`。`createStandaloneContext()` 挂上 CLI 调度器。调度器执行：

```text
dsh --profile headless --json --permission-mode workspace-write --approval-policy never -
```

工作目录是给定 workspace。`--json` 的首条 `session` 事件给出 `sessionId`，结束时的 `final` 事件给出结果。headless 不监听端口。

任务卡在这条路径上跳过五阶段管道：卡片记录 `scheduler: dsh-headless`、`jobId`、`runStatus` 和 `result`。运行中列在 `running`，结束后进入 `human_review`。调度结果直接显示在任务卡上；点开卡片会展开同一段结果，而不是进入空的五阶段视图。

## DSH 缺失

独立模式找不到可执行的 DSH 时，`schedule` 和任务 `start` 返回 `NOT_SUPPORTED`，消息为：

```text
DSH binary is not available; set DSH_BIN to the dsh executable or install dsh on PATH
```

`pnpm start` 会先安装自带 DSH，并把 `DSH_BIN` 指到 `$ONTOS_HOME/dsh-runtime/node_modules/.bin/dsh`。其他入口的查找顺序仍是：`DSH_BIN` → `PATH` 中的 `dsh` → `$DSH_INSTALL_DIR/bin/dsh` → `~/.local/bin/dsh` → `~/.npm/_npx/*/node_modules/.bin/dsh`。

## 模型配置缺失

DSH 二进制在，但 headless 模型或对应 API key 未配置时，`schedule` 和任务 `start` 返回 `NOT_SUPPORTED`，消息包含：

```text
DSH model config is missing
```

检查读取 `$DSH_HOME/profiles/headless/cordis.patch.yml`（或 `$DSH_HOME/settings.yaml`）里的模型名，以及该配置声明的 `apiKeyEnv` 是否出现在启动环境或 `$DSH_HOME/.env`。检查过程不打印密钥。

独立应用的模型由 Ontos 自己写入 `$ONTOS_HOME/dsh`：浏览器打开 `/setup`，或运行 `node packages/host/standalone.js setup-model`。启动过程不会从用户原来的 DSH home 复制配置。

## 仍依赖进程内 DSH 的部分

- 五阶段管道的 `launch` / `recruit` / `advance`
- live agent、审批、工具、文件系统等 Harness 服务投影
- 插件路径上的子会话与模型切换

自带 Web profile 会启动并加载 `@local/ontos`。独立面板会把该 profile 已经提供的 Harness 对象接到自己的总线上。五阶段管道的进程内招募仍取决于这份 profile 当时挂上的 Harness 服务；任务卡启动继续走 headless 调度，结果留在任务卡上。
