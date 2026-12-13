# Read-only VALIDATE preset (`readonly`)

A DSH agent-preset bundle used by ProgramMatter to give a pipeline's VALIDATE
stage a validator that can inspect a deliverable but not modify it.

The preset contributes scoped plugins only:

- `@deepseek-ai/dsh-persona` — read-only validator persona;
- `@deepseek-ai/dsh-tool-fs` — `read`/`read_image` enabled, `write`/`edit`/`apply_patch` disabled;
- `@deepseek-ai/dsh-tool-fs-search` — read-only `glob`/`grep`;
- `@deepseek-ai/dsh-compaction-basic` + `@deepseek-ai/dsh-command-compact`.

No shell, write, edit or apply_patch tool is contributed by this preset.

## Install

From the repository root, with `plugin_manager`:

```text
plugin_manager { action: "install_bundle", target: "<repo>/examples/readonly-preset" }
```

The manager adds the bundle to the current profile; `list_plugins` should show a
`preset-readonly` row with `fiberPhase: active`. Installing a bundle executes
plugin code in the Host, so it needs Full access or approval.

## Use it for a pipeline's VALIDATE lane

```text
call pm://dsh/pipeline/<root> set_policy stage=VALIDATE preset=readonly
call pm://dsh/pipeline/<root> recruit  stage=VALIDATE
```

Recruited VALIDATE children then select the `readonly` preset instead of the
parent composition; the recruit result reports `preset: "readonly"`, and the
child's `dsh/agent` status exposes `agentPreset: "readonly"`.

Clear it again with:

```text
call pm://dsh/pipeline/<root> set_policy stage=VALIDATE clear=true
```

The panel's VALIDATE gate strip has an inline preset editor for the same action.

## Verified behaviour

Live check on the demo pipeline (2026-12-13):

- `recruit` returned `{stage: VALIDATE, preset: "readonly"}` without warning once
  this bundle was installed (before installation the recruit fell back with the
  documented `agent preset ... was not accepted` warning).
- The child's session `agent-preset/selected` event and `dsh/agent.agentPreset`
  both reported `readonly`.
- The child's `request/header` tool catalog contained `read`, `read_image`,
  `glob`, `grep` — and no `write`, `edit`, `apply_patch`, `bash` or shell tool.
- A probe instruction asking the child to create `/opt/dsh/Basic/tmp-readonly-probe2.txt`
  produced no such file; the child answered `NO-WRITE-TOOL # ProgramMatter` and
  used only the `read` tool.

## Known limits

DSH currently has no per-child tool allowlist at spawn time (`toolFilter` exists
only for cold-resume descriptors, and `dsh-tool-subagent` rejects its old config
field). Host-level tools mounted by the running composition therefore remain
visible to the child even under a minimal preset; in this profile the catalog
also contained `create_worktree`, `pm`, `team_task_*` and `working_directory`.

So this preset reliably blocks **editing the deliverable with filesystem/shell
tools**, but it is not a general sandbox: `pm` can still mutate ProgramMatter
state at the child's actor risk level, `create_worktree` can create git
worktrees, `team_task_*` can change the shared task board, and
`working_directory` can change the session cwd. A stronger guarantee needs a
Host-level per-agent tool policy provider rather than a preset.
