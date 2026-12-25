# Ontos 分解修复：已落地、当前进度与下一步

记录时间：2026-12-25 16:38 Asia/Shanghai。  
分支：`cursor/ontos-decompose-fixes-8149`。  
上一提交：`8469d88f3a4af3148df0131a13e7f16bdc4497d1`。  
本文件随当前代码一起提交。已经写进代码、已经实跑看到的结果，和还没走完的项分开写。没有实跑通过的项不记为通过。

## 这次提交写进代码的修复

| 修复 | 位置 | 当前证据 |
| --- | --- | --- |
| headless 回合结束后，从持久化会话日志导入 `tool/call` 和 `tool/result` | `packages/host/src/standalone-harness.js` | 代码已改。独立面板实跑的 TOOLS 成员还要等当前子卡真正调用工具后再核对 |
| 管道 TOOLS 同时计入宿主 `tools/execute` 和成员会话里的工具调用 | `packages/host/src/providers/pipeline.js` | 代码已改。面板 TOOLS 计数改为 `active + servers + recent`，迷你轨道为 `active + recent`。只有 recent、没有 servers/active 时仍保持收起，这条客户端规则没有改 |
| `select_model` 之后的下一回合带 `--patch`，覆盖 `agent-default-model` | `packages/host/src/dsh-scheduler.js`，`standalone-harness.js` | 代码已改。后续回合是否真的按所选模型执行，还要看持久化日志里的 `request/header` |
| 插件路径上的 DSH 服务改为每次调用时再取，不再在插件 apply 时抓一次空引用 | `packages/host/src/providers/platform.js`，`ops.js` | 自带 DSH `3114` 重启后，插件、schedule、goal、cwd、permission、subagent、team 已能列出或调用。见下一节 |
| 会话提供方读取可选服务时吞掉 `get` 异常 | `packages/host/src/providers/sessions.js` | 这组可选服务仍在提供方构造时读取。`sessions` 本身仍要求构造时已经存在 |

`node --check` 已通过上述改动文件。这次提交前没有重跑离线套件。

## 2026-12-25 16:26–16:38 已经实跑看到的结果

数据目录 `/tmp/ontos-decompose-fixes-8149`，面板 `http://127.0.0.1:3361/`，自带 DSH `http://127.0.0.1:3114/`。模型仍是经 `/setup` 配置的 `llm-relay` / `M31F`。未打印密钥、cookie 或 launch token。没有停止 3080、3241 等原有进程。

### 上一轮已经 pass 的两张子卡

面板在 16:26 重启后，旧子卡 `task-2299885013` 和 `task-62afbd088f` 仍停在 `human_review`，verdict 都是 `pass`。16:3x 对这两张卡调用 `accept_and_merge`，两次都返回 OK，`merged: true`。Child B 的 merge commit 是 `15e69fe3406c0cde9dd0a1f378c6a1ba6651c88e`。随后计划 `plan-b26995cd81` 为 `completed`。

这只能说明：verdict 已经是 pass 时，重启后的面板可以验收并合并。它不能代替一次新的父子实跑。重启后这两张卡的根会话已经不在内存里，`dsh/session` 列表为 0，所以这次合并后也看不到 `live=false`。

### 插件路径，自带 DSH ontos profile `3114`

懒加载修复并重启后：

| 项 | 结果 |
| --- | --- |
| `dsh/plugin` 列表 | 30。其中包含 `@local/ontos` |
| `get pm://dsh/plugin/@local/ontos` | 未编码的 `@` 仍返回 `NOT_FOUND`。编码后的 `pm://dsh/plugin/%40local%2Fontos` 返回 OK |
| schedule | create、pause、delete 成功。复测对象 `schedule-5bd28092-62f4-402b-9104-76445f3b2be3` 已删除 |
| workspace registry | get 成功 |
| 会话 | hub `schedule` 能创建 live 会话。`dsh/session`、`dsh/agent` 列表不再是 0 |
| goal | 对 live 会话执行 `/goal` 后，get 为 active，pause 返回 OK |
| cwd | get 成功，set 回原目录返回 OK |
| permission | 当前 preset 为 `workspace-write`，set 同一 preset 返回 OK |
| subagent | live 会话拉起子代理 `04b72332-9e73-4be6-aa70-74a0a9f93295`。list 和 get 成功，mode 为 `continuable` |
| team | 标准会话默认不开启 Team mode，模型看不到 `team_task_create`。对会话 `session-dd2f643d-b117-4b3d-a6e9-be70528eda48` 打开 Team mode 后，模型创建了 `task-1`。PM list/get 成功。没有 calling agent 时，PM `claim` 返回 `team task updates need a calling agent`。随后该会话自己 claim 并 complete，任务状态为 `completed`，revision 3 |
| 工具目录 | live agent 出现后，`dsh/tool` 列表包含 bash、read、subagent、team_task_create 等，不再只有 4 个 team 工具 |

### 新的父子实跑，提交时仍在进行

16:37 发起 `request_plan`，计划 `plan-e7749d0b96`。目标是拆成两张子任务：Child A 先只读确认 README 存在，最后只回复 `e2e-child-a`；Child B 同样处理，最后只回复 `e2e-child-b`。不要改文件。

编排会话拆出：

- Child A `task-e73c006049`，根会话 `session-d97935a8-8145-490f-a56d-d7dd58783a3b`
- Child B `task-4d710967e9`，根会话 `session-e45029a0-0bea-46a3-a4a5-9ecd47c673f6`

`approve_plan` 后两张卡进入 `running`。看板 `defaultTimeoutMs` 已设为 240000，但编排器在建卡时写了 `timeoutMs: 3600000`。两张卡启动后，超时被改成 300000，到期时间是 2026-12-25 16:42:49 Asia/Shanghai。16:38 再查时，两张卡仍是 `running`，管道成员只有 ORCHESTRATE 1，EXECUTE、TOOLS、VALIDATE、HUMAN 都是 0，verdict 为空。这次提交时还没有发生超时暂停，也还没有 `resume_all`、verdict 或 `accept_and_merge`。

## 下一步

下面按顺序做。每一步都要留下实跑结果。离线套件只能作辅助，不能代替这次真模型运行。

1. **盯住当前这轮父子运行，不要另开一轮，除非这两张卡已经失败且无法恢复。** 面板 `3361`、自带 DSH `3114` 保持运行。到期前先记录两张卡的列、阶段成员、结果和 verdict。
2. **超时暂停后只做 `resume_all`，不再改 timeout。** 到期时间是 16:42:49。若看板因时间预算暂停，直接 `resume_all`。恢复后如果窗口再次走完、验收还没结束，再 `resume_all`，仍然不改 timeout。不要用 8 秒超时去对一段固定 sleep。恢复之后要看到子卡继续跑，并且最终出现 VALIDATE 成员和落库的 verdict，不能只停在 resume 返回 OK。
3. **在仍 live 的根会话上确认五阶段动作。** 子卡还在跑、根会话还 live 时，分别调用 `launch`、`recruit`、`advance`。`recruit` 用一个不会把验收跳走的阶段，例如给已经进入对应阶段的管道补一个成员。`advance` 只在当前阶段已经可以前进时调用，避免把还没验证的子卡直接推过 VALIDATE。同时核对 TOOLS：子卡按目标做了只读工具调用后，recent 不应再是 0。HUMAN 要等 verdict 为 pass，并且起草工件之后再看。
4. **核对 `select_model` 是否影响后续回合。** 目录里目前只有 `llm-relay` / `M31F`。在一根仍 live 的会话上调用 `select_model`，再让它跑下一回合。通过证据是：下一轮 headless 启动参数里有 `--patch`，并且该回合持久化日志的 `request/header.config` 是 `llm-relay` / `M31F`。只看到 select 返回 OK 不算通过。
5. **在仍 live 的管道上起草并写入工件。** `draft_artifact` 之后列表不应再是 0，再对这件工件调用 `write`。然后看 HUMAN 计数是否包含这件工件。
6. **浏览器核对共享聊天 dock。** 打开 `http://127.0.0.1:3361/`，在管道里聚焦一个成员，确认 `[data-pm-dock]` 出现，并发送一条消息。截图放到 store 的 `media/decompose-fixes/`，画面里不能有 cookie 或 token。
7. **两张子卡都要 `validation.verdict=pass`，然后各自 `accept_and_merge`。** 通过标准是：两张卡都合并成功，父计划 `plan-e7749d0b96` 完成。若 verdict 仍为空，先查 VALIDATE 成员是否写回了 verdict，再修，不要手工把 verdict 写成 pass。
8. **合并或归档之后再查会话 live。** 根会话和阶段子会话都应是 `live=false`。这次必须在面板进程还活着时查，不能用重启后会话列表为空来代替。
9. **把实跑结果写回本文件和 store 报告，补截图。** 若某项仍失败，写明失败原文和还要改的文件。通过后再提交并推到同一分支。不 force-push，不合并 main。`ontos-core` 目前在 `main` 上且没有改动；只有后续真的改了它，才用同样方式推那个仓库。

## 这次提交仍然打开的项

- 新计划 `plan-e7749d0b96` 的两张子卡还没有 verdict，也还没有在这轮运行里 `accept_and_merge`。
- 这轮运行还没有走到超时暂停，因此超时恢复后的验收闭环还没有证据。
- TOOLS、HUMAN、`launch` / `recruit` / `advance` 还没有在这轮 live 根会话上核对完。
- `select_model` 的后续回合、聊天 dock、实跑工件、合并后的 `live=false` 都还没有这轮证据。
- 插件路径复测已经在 `3114` 上做完。未编码的插件 URI `pm://dsh/plugin/@local/ontos` 仍然 `NOT_FOUND`，编码后的 URI 可以 get。若面板或调用方继续用未编码 URI，需要再改解析。

## 不在这次提交里的东西

- 没有改 `ontos-core`。
- 没有把 `ONTOS_HOME` 数据、密钥或带 token 的截图放进仓库。
- 没有合并到 `main`。
- 当前父子实跑在提交时还没有结束。
