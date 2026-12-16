/**
 * ProgramMatter for DeepSeek Harness.
 *
 * Registers two capabilities:
 *  - the `programmatter` skill (the v2.0 specification, loaded on demand);
 *  - the `pm` tool plus the live PM bus that projects DSH's own controllable
 *    objects as Matter objects with constant verbs.
 */

import { readFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { PmHub } from '@local/pm-core/runtime.js'
import { createPmTool } from './src/tool.js'
import { agentsProvider } from './src/providers/agents.js'
import { fsProvider } from './src/providers/fs.js'
import { hubProvider } from './src/providers/hub.js'
import { jobsProvider } from './src/providers/jobs.js'
import { sessionsProvider } from './src/providers/sessions.js'
import { skillsProvider } from './src/providers/skills.js'
import { toolsProvider } from './src/providers/tools.js'
import {
  cwdProvider, goalsProvider, modelProvider, permissionsProvider, pluginsProvider, scheduleProvider,
  subagentsProvider, webProvider, workspaceRegistryProvider,
} from './src/providers/platform.js'
import { commandsProvider, settingsProvider } from './src/providers/settings.js'
import { mcpProvider, teamProvider } from './src/providers/ops.js'
import { packsProvider } from './src/providers/pack.js'
import { Bindings } from '@local/pm-core/binding.js'
import { createTelemetry, createEventBridge } from './src/telemetry.js'
import { createTakeoverRegistry, takeoverProvider } from './src/takeover.js'
import { createMcpProjection } from './src/mcp.js'
import { ControlRegistry } from '@local/pm-core/control.js'
import { uiProvider } from './src/providers/ui.js'
import { createHttpProjection } from './src/http.js'
import { mountControlChannel } from './src/channel.js'
import { createConsole } from './src/console.js'
import { createExecutionLog, defaultExecutionsFile } from './src/executions.js'
import { createRegistry } from './src/registry.js'
import { registryProvider } from './src/providers/registry.js'
import { executionsProvider } from './src/providers/executions.js'
import { monitorProvider } from './src/providers/monitor.js'
import { createPipelineProviders } from './src/providers/pipeline.js'
import { createBoardProviders } from './src/providers/board.js'
import { approvalsProvider } from './src/providers/approvals.js'
import { createApprovalTracker } from './src/approvals.js'
import { createDshEventBridge, eventsProvider } from './src/events.js'

const PROVIDER_NAME = 'programmatter'
const SKILL_NAME = 'programmatter'
/** Standard precedence rank for packaged skill providers and local bundled roots. */
const BUNDLED_SKILL_RANK = 600

const SKILL_DIRECTORY_URL = new URL('./skills/programmatter/', import.meta.url)
const SKILL_BODY_URL = new URL('./skills/programmatter/SKILL.md', import.meta.url)
const RESOURCE_BASE = {
  kind: 'directory',
  // `resolve` drops the trailing separator a directory URL carries.
  path: resolve(fileURLToPath(SKILL_DIRECTORY_URL)),
}
const INVOCATION = { modelInvocable: true, userInvocable: true }

const DESCRIPTION = 'ProgramMatter（PM）v2.0 工程级规范：把任意软件（API、前端、CLI、原生引擎）与硬件（传感器、执行器、总线设备、产线）统一投影为可寻址、可观测、可操作、受策略约束的对象总线（Matter Bus），用恒定动词面向人、AI 与自动化开放。当任务涉及 PM 化某个系统、设计 Matter 对象模型（URI、kind、spec/status、trait、关系、生命周期）、编写或校验 pm.pack.yaml（Pack Manifest）、实现 Provider / Driver / Transport 与仿真、制定风险分级 R0–R4 与互锁 / 急停 / 审批 / 租约等安全策略、设计 MCP 固定工具集或 Console DSL 投影、评估成熟度 L0–L5，或把 v1 实现迁移到 v2 时使用。'

/** Build the bundled skill provider. */
function createProvider() {
  const candidate = {
    name: SKILL_NAME,
    description: DESCRIPTION,
    invocation: INVOCATION,
    provider: PROVIDER_NAME,
    source: 'bundled',
    resourceBase: RESOURCE_BASE,
    rank: BUNDLED_SKILL_RANK,
    locator: SKILL_BODY_URL,
  }
  return {
    name: PROVIDER_NAME,
    list: () => Promise.resolve([candidate]),
    async get() {
      return {
        name: SKILL_NAME,
        description: DESCRIPTION,
        invocation: INVOCATION,
        provider: PROVIDER_NAME,
        source: 'bundled',
        resourceBase: RESOURCE_BASE,
        content: await readFile(SKILL_BODY_URL, 'utf8'),
      }
    },
  }
}

/**
 * Built-in Web controls this projection knows how to drive.
 *
 * Field-only controls converge through `spec`; the last four also declare
 * one-shot `actions` that operate on the fields already in `spec`. Risks are
 * the write risk the policy layer enforces.
 */
function defaultControls() {
  return [
    {
      id: 'theme',
      title: 'Theme preference',
      widget: 'theme',
      description: 'Light/dark/system preference of the Web UI.',
      risk: 'R0',
      fields: { preference: { type: 'string', enum: ['light', 'dark', 'system'] } },
      initial: { preference: 'system' },
    },
    {
      id: 'typography',
      title: 'Typography',
      widget: 'typography',
      description: 'Text, code and terminal font sizes in px.',
      risk: 'R0',
      fields: {
        textSize: { type: 'integer', min: 11, max: 16 },
        codeSize: { type: 'integer', min: 10, max: 16 },
        terminalSize: { type: 'integer', min: 10, max: 20 },
      },
      initial: {},
    },
    {
      id: 'font-family',
      title: 'Font families',
      widget: 'font-family',
      description: 'Text, code and terminal font family stacks.',
      risk: 'R0',
      fields: {
        textFamily: { type: 'string' },
        codeFamily: { type: 'string' },
        terminalFamily: { type: 'string' },
      },
      initial: {},
    },
    {
      id: 'locale',
      title: 'Interface language',
      widget: 'locale',
      description: 'Language of the Web UI copy.',
      risk: 'R0',
      fields: { language: { type: 'string' } },
      initial: {},
    },
    {
      id: 'model',
      title: 'Session model',
      widget: 'session-model',
      description: 'Provider and model of the current session.',
      risk: 'R1',
      fields: {
        provider: { type: 'string' },
        model: { type: 'string' },
        reasoningEffort: { type: 'string' },
      },
      initial: {},
    },
    {
      id: 'permission',
      title: 'Session permission preset',
      widget: 'session-permission',
      description: 'Permission preset (sandbox plus approval) of the current session.',
      risk: 'R2',
      fields: { preset: { type: 'string' } },
      initial: {},
    },
    {
      id: 'sidebar',
      title: 'Left sidebar',
      widget: 'sidebar',
      description: 'Toggle the left sidebar. The host exposes no observable for it, so status reports the request only.',
      risk: 'R0',
      fields: { collapsed: { type: 'bool' } },
      initial: { collapsed: false },
    },
    {
      id: 'rightbar',
      title: 'Right sidebar',
      widget: 'rightbar',
      description: 'Collapse or expand the right sidebar column.',
      risk: 'R0',
      fields: { expanded: { type: 'bool' } },
      initial: { expanded: false },
    },
    {
      id: 'main-panel',
      title: 'Main panel',
      widget: 'main-panel',
      description: 'Active main-column panel id, or null for the conversation.',
      risk: 'R0',
      fields: { panel: { type: 'string' } },
      initial: {},
    },
    {
      id: 'draft',
      title: 'Composer draft',
      widget: 'draft',
      description: 'Draft text of the current session composer (browser-local).',
      risk: 'R1',
      fields: { text: { type: 'string' } },
      initial: {},
    },
    {
      id: 'session-title',
      title: 'Session title',
      widget: 'session-title',
      description: 'Rename the current session.',
      risk: 'R1',
      fields: { title: { type: 'string' } },
      initial: {},
    },
    {
      id: 'agent-preset',
      title: 'Agent preset',
      widget: 'agent-preset',
      description: 'Agent preset of the current session.',
      risk: 'R1',
      fields: { preset: { type: 'string' } },
      initial: {},
    },
    {
      id: 'turn',
      title: 'Running turn',
      widget: 'turn',
      description: 'Cancel the running turn of the current session.',
      risk: 'R1',
      fields: { running: { type: 'bool' } },
      initial: { running: false },
      actions: { cancel: { risk: 'R1', description: 'Cancel the running turn.' } },
    },
    {
      id: 'prompt',
      title: 'Composer message',
      widget: 'prompt',
      description: 'Queue or steer a text prompt into the current session.',
      risk: 'R2',
      fields: { text: { type: 'string' }, mode: { type: 'string', enum: ['queue', 'steer'] }, sessionId: { type: 'string' } },
      initial: { text: '', mode: 'queue' },
      actions: { send: { risk: 'R2', description: 'Send the text as a prompt; targets spec.sessionId when set, otherwise the on-screen session.' } },
    },
    {
      id: 'session-nav',
      title: 'Session navigation',
      widget: 'session-nav',
      description: 'Open another session in the main column.',
      risk: 'R0',
      fields: { sessionId: { type: 'string' } },
      initial: {},
      actions: { open: { risk: 'R0', description: 'Open the session named in spec.sessionId.' } },
    },
    {
      id: 'workspace',
      title: 'Workspace session actions',
      widget: 'workspace',
      description: 'Create, fork, archive, pin or unpin a session through the workspace navigation service.',
      risk: 'R1',
      fields: { workspaceId: { type: 'string' } },
      initial: {},
      actions: {
        new: { risk: 'R1', description: 'Start a session in spec.workspaceId (or the default workspace).' },
        fork: { risk: 'R1', description: 'Fork the current session.' },
        archive: { risk: 'R1', description: 'Archive the current session.' },
        pin: { risk: 'R0', description: 'Pin the current session.' },
        unpin: { risk: 'R0', description: 'Unpin the current session.' },
      },
    },
    {
      id: 'job',
      title: 'Session job',
      widget: 'job',
      description: 'Kill one background job of the current session.',
      risk: 'R1',
      fields: { jobId: { type: 'string' } },
      initial: {},
      actions: { kill: { risk: 'R1', description: 'Kill the job named in spec.jobId.' } },
    },
  ]
}

/**
 * Default registry document beside the Harness home; written only by `register`.
 * The Host process may not export DSH_HOME, so fall back to the `~/.dsh` default.
 */
function defaultRegistryFile() {
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  return home.length > 0 ? join(home, 'programmatter', 'registry.json') : undefined
}

/** Pipeline runtime state (assignments/pipes/artifacts) beside the registry. */
function defaultPipelineStateFile() {
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  return home.length > 0 ? join(home, 'programmatter', 'pipeline-state.json') : undefined
}

/** Workspace-level task board state beside the pipeline runtime state. */
function defaultBoardStateFile() {
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  return home.length > 0 ? join(home, 'programmatter', 'workspace-board-state.json') : undefined
}

/**
 * Profile-level model routing matrix: role → route defaults, vision
 * capabilities and the per-1M price table. Kept outside business code so an
 * operator can change models/prices without a plugin build.
 */
function defaultModelRoutingFile() {
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  return home.length > 0 ? join(home, 'programmatter', 'model-routing.json') : undefined
}

function loadModelRouting(file) {
  if (file === undefined) return undefined
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    return parsed !== null && typeof parsed === 'object' ? parsed : undefined
  } catch {
    // Missing/invalid config simply leaves routing unconfigured: recruits keep
    // inheriting the parent Agent model instead of failing activation.
    return undefined
  }
}

/** A takeover object only exists after `begin`, so invoke must be allowed to create it. */
function takeoverMarked(provider) {
  provider.createOnInvoke = true
  // The registry knows its complete live set, so finished takeovers must go away.
  provider.exact = true
  return provider
}

/**
 * Services the Host plugin declares. `webServer` is intentionally not a
 * static dependency: the Web server may load after this profile row applies,
 * and headless compositions have no Web server at all. `createBus` waits for
 * `webServer` through `ctx.inject` inside the live composition and mounts the
 * `/pm-rpc` channel and `/pm` projections then.
 */
export const name = 'programmatter-skill'
/** Services required by the skill provider and the PM bus. */
export const inject = ['skills', 'tools']

/**
 * Build the PM bus over one Cordis context and register every built-in provider.
 * Exported so a host or a test can mount extra providers on the same hub.
 */
export function createBus(ctx, options = {}) {
  const hub = new PmHub(ctx)

  // Execution ledger first: every later verb/tool/channel/console call records
  // here (the file is appended asynchronously and never blocks a call).
  const executions = createExecutionLog({
    file: options.executionsFile === undefined ? defaultExecutionsFile() : options.executionsFile,
    limit: options.executionLimit,
  })
  try { executions.hydrate() } catch { /* an unreadable ledger still records forward */ }
  hub.executions = executions

  // Telemetry first so every later call and event is counted.
  const telemetry = createTelemetry(ctx, hub)
  hub.setTelemetry(telemetry)
  const bridge = createEventBridge(ctx, hub)

  // Binding modes (real / replay / shadow) gate every write in the runtime.
  const bindings = new Bindings(hub)
  hub.setBindings(bindings)

  // Takeover registry backs the UI feedback state machine and MCP session_control.
  const takeover = createTakeoverRegistry(ctx)
  hub.takeover = takeover
  hub.mcp = createMcpProjection(hub)

  // Pending human decisions (tool approvals, ask_user_question): the tracker
  // joins both waterfalls as a pass-through listener and projects them as Matter.
  const approvals = createApprovalTracker(ctx)
  hub.approvals = approvals
  ctx.effect(() => () => {
    try { approvals.dispose() } catch { /* teardown only */ }
  }, 'programmatter.pm.approvals')

  // DSH host events: the curated bridge set becomes short-lived `dsh/event`
  // matters. Recording straight into the store pushes each event on the PM
  // stream (SSE, telemetry) before the next throttled provider sync could see
  // it; the provider's `exact` reconciliation prunes events that left the ring.
  const dshEvents = createDshEventBridge(ctx, {
    capacity: options.dshEventCapacity,
    onRecord: matter => { try { hub.store.upsert(matter) } catch { /* projection is best effort */ } },
  })
  hub.dshEvents = dshEvents
  ctx.effect(() => () => {
    try { dshEvents.dispose() } catch { /* teardown only */ }
  }, 'programmatter.pm.dsh-events')

  // Web UI controls: desired state (spec) here, applied by the client module.
  const controls = new ControlRegistry()
  for (const descriptor of defaultControls()) controls.register(descriptor)
  hub.controls = controls

  const consoleOptions = options.console === undefined ? {} : options.console
  const httpOptions = { base: options.httpBase ?? '/pm' }
  const channelOptions = options.channel === undefined ? {} : { channel: options.channel }
  // A Web server service may not exist yet while the profile composes this
  // plugin (or may never exist headless). Only defer when the service can
  // appear later; an explicitly ported headless console still starts now.
  const webServerAtApply = ctx.get?.('webServer')
  const deferWeb = (webServerAtApply === undefined || webServerAtApply === null)
    && typeof ctx.inject === 'function'
    && consoleOptions.port === undefined

  // Console DSL: text projection over the constant verbs plus a bearer-token
  // HTTP endpoint (spec §8.2). Headless hosts still get `hub.console.execute`.
  const consoleProjection = createConsole(ctx, hub, deferWeb
    ? { ...consoleOptions, serve: false, discovery: false }
    : consoleOptions)
  hub.console = consoleProjection
  ctx.effect(() => () => {
    try { consoleProjection.dispose() } catch { /* teardown only */ }
  }, 'programmatter.pm.console')

  // Local distribution registry: pack digests plus Ed25519 signatures.
  const registry = createRegistry({
    // `registryFile: null` selects a memory-only registry (tests, ephemeral hosts).
    file: options.registryFile === null ? undefined : options.registryFile ?? defaultRegistryFile(),
    now: options.now,
  })

  // Read-only HTTP/SSE projection on the Web origin (absent outside a web profile).
  const http = createHttpProjection(ctx, hub, httpOptions)
  hub.http = http
  // Teardown is registered immediately so a failure later in activation still
  // releases the routes (a thrown apply never reaches later statements).
  ctx.effect(() => () => {
    try { http.dispose() } catch { /* teardown only */ }
  }, 'programmatter.pm.http')

  // Authenticated write channel for the Web client panel (owner Peer only).
  const channel = mountControlChannel(ctx, hub, channelOptions)
  hub.channel = channel
  ctx.effect(() => () => {
    try { channel.dispose() } catch { /* teardown only */ }
  }, 'programmatter.pm.channel')

  // The Web server usually loads after this plugin row. Wait for it instead
  // of declaring it as a static `inject`, which would leave the whole plugin
  // pending forever in headless compositions. The callback also re-runs after
  // a Web-server reload, replacing the previous web surfaces cleanly.
  if (deferWeb) {
    ctx.inject(['webServer'], (scope) => {
      scope.effect(() => {
        const webConsole = createConsole(scope, hub, consoleOptions)
        const webHttp = createHttpProjection(scope, hub, httpOptions)
        const webChannel = mountControlChannel(scope, hub, channelOptions)
        hub.console = webConsole
        hub.http = webHttp
        hub.channel = webChannel
        return () => {
          try { webChannel.dispose() } catch { /* teardown only */ }
          try { webConsole.dispose() } catch { /* teardown only */ }
          try { webHttp.dispose() } catch { /* teardown only */ }
        }
      }, 'programmatter.pm.web')
    })
  }

  ctx.effect(() => {
    // Pipeline lanes: `dsh/pipeline`, `dsh/pipe`, `dsh/artifact` and `dsh/stage`
    // share one runtime (stage assignments, message rings, artifacts) persisted beside
    // the registry; `pipelineStateFile: null` keeps it memory-only (tests).
    const modelRouting = options.modelRouting
      ?? loadModelRouting(options.modelRoutingFile ?? defaultModelRoutingFile())
    const pipelines = createPipelineProviders(ctx, {
      stateFile: options.pipelineStateFile === null
        ? undefined
        : options.pipelineStateFile ?? (options.registryFile === null ? undefined : defaultPipelineStateFile()),
      modelRouting,
    })
    // Workspace-level parallel task board: `dsh/workspace_board`, `dsh/task_card`
    // and `dsh/task_edge`; drives pipelines through the internal control surface.
    // Shares the routing matrix so the meta-orchestrator route and its usage cost
    // resolve exactly like pipeline stages.
    const board = createBoardProviders(ctx, {
      stateFile: options.workspaceBoardStateFile === null
        ? undefined
        : options.workspaceBoardStateFile ?? (options.registryFile === null ? undefined : defaultBoardStateFile()),
      control: pipelines.control,
      hub,
      modelRouting,
    })
    const providers = [
      hubProvider(ctx, hub),
      toolsProvider(ctx),
      skillsProvider(ctx),
      jobsProvider(ctx),
      sessionsProvider(ctx),
      modelProvider(ctx),
      eventsProvider(ctx, dshEvents),
      agentsProvider(ctx, { approvals }),
      approvalsProvider(ctx, approvals),
      fsProvider(ctx),
      pluginsProvider(ctx),
      scheduleProvider(ctx),
      goalsProvider(ctx),
      cwdProvider(ctx),
      workspaceRegistryProvider(ctx),
      permissionsProvider(ctx),
      webProvider(ctx),
      subagentsProvider(ctx),
      settingsProvider(ctx),
      commandsProvider(ctx),
      mcpProvider(ctx),
      teamProvider(ctx),
      packsProvider(ctx, { packDirs: options.packDirs ?? [fileURLToPath(new URL('./skills/programmatter/examples/', import.meta.url))] }),
      takeoverMarked(takeoverProvider(ctx, takeover)),
      registryProvider(ctx, { registry }),
      executionsProvider(ctx, executions),
      monitorProvider(ctx),
      uiProvider(ctx, controls),
      ...pipelines.providers,
      ...board.providers,
    ].filter(provider => provider !== undefined)
    const disposers = providers.map(provider => hub.registerProvider(provider))
    return () => {
      try { board.dispose() } catch { /* teardown only */ }
      try { pipelines.dispose() } catch { /* teardown only */ }
      for (const dispose of disposers.reverse()) dispose()
    }
  }, 'programmatter.pm.providers')

  // Expose the extra facades for hosts and tests without widening the verb surface.
  hub.telemetry = telemetry
  hub.bindings = bindings
  hub.detachBridge = () => bridge.detach()
  hub.registry = registry
  return hub
}

/** Register the bundled skill and the live PM projection of DSH capabilities. */
export function apply(ctx) {
  // The real host composition opts into the loopback console endpoint; test and
  // preview hosts that call `createBus` directly stay port-free.
  const hub = createBus(ctx, { console: { serve: true } })
  // Register through effects so a failed or repeated activation cannot leave a
  // stale provider/tool bound to a dead bus.
  ctx.effect(() => ctx.skills.registerProvider(() => createProvider()), 'programmatter.skill-provider')
  ctx.effect(() => ctx.tools.register(createPmTool(ctx, hub)), 'programmatter.pm-tool')
}

export { createPmTool }
