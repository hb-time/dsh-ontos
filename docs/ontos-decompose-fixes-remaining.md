# Ontos 分解修复：已落地与仍待完成

记录时间：2026-12-25 16:01 Asia/Shanghai。  
分支：`cursor/ontos-decompose-fixes-8149`。  
本文件随当前代码一起提交。下面把已经写进代码的修复，和实跑里还没有走完的项分开。没有实跑通过的项不记为通过。

## 已经写进代码的修复

独立面板现在挂上会话、agent 和 subagent。任务卡启动后走五阶段管道，不再只开一次 headless 进程。

| 修复 | 位置 | 已有证据 |
| --- | --- | --- |
| 独立宿主挂载 pipeline harness | `packages/host/src/standalone-harness.js`，`standalone-context.js`，`standalone.js` | `tests/pm.standalone.test.mjs` 的 S19–S22：direct 启动后 EXECUTE 成员为 1，recruit VALIDATE、`deliver`、`select_model`、`draft_artifact`、`verdict=pass`、`accept_and_merge` 均 OK，合并后根会话 `live=false` |
| 有 agent 运行时，任务卡不再走一次性 headless 启动 | `packages/host/src/providers/board.js` | 同上。没有 harness 的调度测试仍走 `dsh-headless`，`tests/pm.schedule.test.mjs` 15/15 |
| 面板重启后，已保存的编排会话不存在时重新创建 | `board.js` `request_plan` | 2026-12-25 15:48 Asia/Shanghai，`request_plan` 曾因 `session-92eede3c-… is not mounted` 失败。修复并重启面板后，`plan-b26995cd81` 进入 `planning`，随后 `pending`，拆出 `task-2299885013` 与 `task-62afbd088f` |
| 本地管道对象的失败不再被自带 DSH 桥接改写成 `NOT_FOUND` | `packages/host/src/dsh-bundle.js` | 代码已改。实跑里 Child A 的 `pm://dsh/pipe/session-70884bfc-ba86-40a7-abde-1257afa129e8` `deliver` 返回 OK，`delivered: 2` |
| 会话 `live` 跟随会话自己的 live 标记 | `sessions.js`，`dsh-scheduler.js` | 离线检查：一次性 schedule 结束后 `live=false`；合并后的管道根会话 `live=false` |
| headless 子进程提前退出时忽略 stdin `EPIPE` | `dsh-scheduler.js` | 调度测试通过。这是避免宿主被提前退出的子进程带崩 |

离线复测：`node tests/pm.standalone.test.mjs` 为 20/20。`node tests/pm.schedule.test.mjs` 为 15/15。`node tests/pm.site.test.mjs` 为 30/30。

## 实跑里已经看到、但还没走完的进度

数据目录 `/tmp/ontos-decompose-fixes-8149`，面板 `http://127.0.0.1:3361/`，自带 DSH `http://127.0.0.1:3114/`。模型仍是经 `/setup` 配置的 `llm-relay` / `M31F`。未打印密钥。

2026-12-25 15:49–16:01 Asia/Shanghai 的这次重跑：

1. `request_plan` 拆出两张 `orchestrate` 子卡，`approve_plan` 后两张卡进入执行。
2. 约 15:52，看板因时间预算暂停。当时管道健康信息写的是 `paused: task time budget exceeded (due 2026-12-25T07:52:24.755Z)`。Child A 已有 EXECUTE 成员，Child B 只有 ORCHESTRATE。
3. 未改超时，直接 `resume_all` 返回 OK，两根会话都在 `resumed` 里。
4. 16:01 再查：Child A `task-2299885013` 列是 `validating`，结果 `e2e-child-a`，阶段成员 ORCHESTRATE 1、EXECUTE 1、VALIDATE 1、HUMAN 0，`validation.verdict` 仍是 `null`。Child B `task-62afbd088f` 列是 `running`，EXECUTE 1、VALIDATE 0，结果还停在 recruit 说明。
5. 此时对 Child A 调用 `accept_and_merge` 仍返回 `validation has not passed yet`。这是正确拒绝，因为 verdict 还不是 `pass`。
6. 同一时刻 `select_model` 对 Child A 根会话返回 OK，选中 `llm-relay/M31F`。
7. 7 个仍列出的会话 `live` 都是 true。这些会话的管道还没合并或归档，所以这次实跑还不能证明“已结束会话不再报 live”。离线检查已经覆盖合并后的 `live=false`。
8. `dsh/artifact` 列表仍是 0。离线检查里 `draft_artifact` 能让列表变成 1，实跑子卡还没有起草工件。
9. `dsh/agent` 为 7，`dsh/subagent` 为 3。`dsh/plugin`、`dsh/schedule`、`dsh/goal`、`dsh/cwd`、`dsh/permission`、`dsh/team` 在独立面板上仍是 0。

上一轮已经记录、这次没有重拍的截图仍在 store 的 `media/decompose-fixes/`。其中 `06-child-b-pipeline.png` 是修复前的画面，EXECUTE、TOOLS、VALIDATE、HUMAN 成员为 0。

## 仍待完成

这些项在提交时仍然打开。后续只有拿到新的实跑结果，才能改成通过。

1. **验收和 `accept_and_merge`。** 两张子卡都还没有 `validation.verdict=pass`。要等 VALIDATE 把 verdict 落库，再在面板上对子卡做 `accept_and_merge`，并确认合并成功、父计划完成。离线假 DSH 路径已经合并成功，不能代替这次真模型实跑。
2. **超时恢复后继续验收。** `resume_all` 已经让被暂停的子卡继续，Child A 在恢复后出现了 VALIDATE 成员。还没有看到恢复后的 verdict，也没有看到恢复后不必手工 Deliver all 就完成验收。不要再用 8 秒超时对 45 秒 sleep 当通过证据。
3. **五阶段成员。** 实跑已经出现 ORCHESTRATE、EXECUTE，以及 Child A 的 VALIDATE。TOOLS 和 HUMAN 仍是 0。HUMAN 要等 verdict 为 pass 之后再确认。还要单独确认 `launch`、`recruit`、`advance` 在独立面板上都能对仍 live 的根会话执行。
4. **`select_model`。** 实跑调用已经返回 OK。还要确认后续回合确实按所选模型执行，而不只是把选择记下来。headless CLI 没有单独的模型参数，这一点还没核对。
5. **共享聊天 dock。** 这次提交前没有重新打开独立面板并聚焦会话。需要在浏览器里确认 `[data-pm-dock]` 在管道里聚焦成员后出现，并能发送。
6. **`dsh/artifact`。** 实跑列表仍为空。需要在仍 live 的管道上 `draft_artifact`，再 `write`，确认列表不再是 0。
7. **已结束会话的 `live`。** 离线合并后根会话已是 `live=false`。实跑要在 `accept_and_merge` 或归档之后再查根会话和阶段子会话，确认它们不再报 live。
8. **插件路径复测。** schedule、goal、plugin、cwd、permission、subagent、team 还没有在自带 DSH ontos profile `3114` 上重新登录并逐项调用。独立面板上这些 kind 多数仍是 0，不能当成插件路径已经通过。复测时不要打印登录 cookie 或 token。若仍失败，再改插件宿主或桥接。

## 不在这次提交里的东西

- 没有改 `ontos-core`。
- 没有把 `ONTOS_HOME` 数据、密钥或带 token 的截图放进仓库。
- 没有合并到 `main`。
