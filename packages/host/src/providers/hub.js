/** Matter provider for the PM hub itself (`pm://dsh/hub/self`). */

import { fail, makeUri, meta, ok } from '@ontos/core/core.js'

/** Run one hub-level control action, normalising thrown errors into envelopes. */
function hubAction(run) {
  try {
    const outcome = run()
    if (outcome !== undefined && outcome !== null && typeof outcome === 'object' && outcome.ok === false) return outcome
    return ok({ ok: true, ...outcome !== null && typeof outcome === 'object' ? outcome : {} })
  } catch (error) {
    return fail('INVALID_ARGUMENT', String(error?.message ?? error))
  }
}

const ACTIONS = {
  set_binding: { risk: 'R1', returns: 'result', compensate: 'none' },
  capture: { risk: 'R1', returns: 'result', compensate: 'none' },
  replay: { risk: 'R2', returns: 'result', compensate: 'none' },
  shadow_apply: { risk: 'R1', returns: 'result', compensate: 'none' },
  telemetry: { risk: 'R0', returns: 'result', compensate: 'none' },
  mcp_tools: { risk: 'R0', returns: 'result', compensate: 'none' },
  sync_profile: { risk: 'R0', returns: 'result', compensate: 'none' },
  schedule: { risk: 'R2', returns: 'result', compensate: 'none' },
  collect: { risk: 'R0', returns: 'result', compensate: 'none' },
}

function serviceOf(ctx, name) {
  try { return typeof ctx?.get === 'function' ? ctx.get(name) : ctx?.[name] } catch { return undefined }
}

function promptOf(args) {
  return typeof args?.prompt === 'string' ? args.prompt.trim() : (typeof args?.text === 'string' ? args.text.trim() : '')
}

function workspaceOf(args) {
  if (typeof args?.workspace === 'string' && args.workspace.trim().length > 0) return args.workspace.trim()
  if (typeof args?.cwd === 'string' && args.cwd.trim().length > 0) return args.cwd.trim()
  return undefined
}

export function hubProvider(ctx, hub) {
  const self = () => ({
    uri: 'pm://dsh/hub/self',
    kind: 'dsh/hub',
    id: 'self',
    label: 'Ontos Hub (DSH)',
    tags: ['dsh', 'hub', 'root'],
    traits: ['Describable', 'Container'],
    spec: {},
    status: {
      pack: 'dsh',
      specification: 'pm:2.0',
      host: 'DeepSeek Harness',
      revision: hub.revision,
      stats: hub.store.stats(),
      kinds: hub.kinds(),
      leases: hub.leases.list(),
      syncErrors: { ...hub.syncErrors },
      metrics: hub.metrics,
      binding: hub.bindingMode,
      telemetry: (() => { try { return hub.telemetry?.snapshot?.() ?? null } catch { return null } })(),
      channel: hub.channel === undefined ? undefined : { mounted: hub.channel.mounted, channel: hub.channel.channel },
      console: hub.console === undefined ? undefined : {
        mounted: hub.console.mounted,
        base: hub.console.base,
        routes: hub.console.routes,
        tokenFile: hub.console.tokenFile,
      },
      controls: hub.controls === undefined ? undefined : {
        count: hub.controls.list().length,
        clientConnected: hub.controls.clientConnected(),
        lastClientAt: hub.controls.lastClientAt,
      },
    },
    meta: meta('ontos', { version: 1, root: true }),
    relations: [],
  })

  return {
    kind: 'hub',
    title: 'Ontos hub',
    description: 'The root object of the DSH Matter space. Lists every mounted kind and controls binding modes, capture/replay, telemetry and the MCP tool projection.',
    traits: ['Describable', 'Container'],
    actionSpecs: {
      set_binding: { bindingExempt: true, risk: 'R1', idempotent: true, allowedIn: ['ready'], returns: 'result' },
      capture: { bindingExempt: true, risk: 'R1', idempotent: true, allowedIn: ['ready'], returns: 'result' },
      replay: { bindingExempt: true, risk: 'R2', idempotent: true, allowedIn: ['ready'], returns: 'result' },
      shadow_apply: { risk: 'R1', idempotent: false, allowedIn: ['ready'], returns: 'result' },
      telemetry: { bindingExempt: true, risk: 'R0', idempotent: true, allowedIn: ['ready'], returns: 'result' },
      mcp_tools: { bindingExempt: true, risk: 'R0', idempotent: true, allowedIn: ['ready'], returns: 'result' },
      sync_profile: { risk: 'R0', idempotent: true, allowedIn: ['ready'], returns: 'result' },
      schedule: { risk: 'R2', idempotent: false, allowedIn: ['ready'], returns: 'result', compensate: 'none' },
      collect: { risk: 'R0', idempotent: true, allowedIn: ['ready'], returns: 'result', compensate: 'none' },
    },
    list() { return [self()] },
    get() { return self() },
    async describe(hub, id, m) {
      return {
        version: '2.0.0',
        reconcile: 'direct',
        fields: Object.fromEntries(Object.keys(m.status).map(key => [`status.${key}`, { type: 'any', access: 'r' }])),
        actions: {
          set_binding: { bindingExempt: true, risk: 'R1', idempotent: true, allowedIn: ['ready'], args: { mode: { type: 'string', enum: ['real', 'replay', 'shadow'] } }, returns: 'result', compensate: 'none' },
          capture: { bindingExempt: true, risk: 'R1', idempotent: true, allowedIn: ['ready'], args: { path: { type: 'string' } }, returns: 'result', compensate: 'none' },
          replay: { bindingExempt: true, risk: 'R2', idempotent: true, allowedIn: ['ready'], args: { path: { type: 'string' }, uri: { type: 'string' } }, returns: 'result', compensate: 'none' },
          shadow_apply: { risk: 'R1', idempotent: false, allowedIn: ['ready'], args: { uri: { type: 'string', required: true }, patch: { type: 'object', required: true } }, returns: 'result', compensate: 'none' },
          telemetry: { bindingExempt: true, risk: 'R0', idempotent: true, allowedIn: ['ready'], args: { flush: { type: 'bool' } }, returns: 'result', compensate: 'none' },
          mcp_tools: { bindingExempt: true, risk: 'R0', idempotent: true, allowedIn: ['ready'], args: {}, returns: 'result', compensate: 'none' },
          sync_profile: { risk: 'R0', idempotent: true, allowedIn: ['ready'], args: {}, returns: 'result', compensate: 'none', description: 'Force one provider reconcile and report per-provider durations, to diagnose action latency' },
          schedule: {
            risk: 'R2', idempotent: false, allowedIn: ['ready'], returns: 'result', compensate: 'none',
            args: {
              prompt: { type: 'string', required: true, description: 'Task text sent to DSH.' },
              workspace: { type: 'string', description: 'Workspace directory; defaults to the process cwd.' },
              cwd: { type: 'string', description: 'Alias of workspace.' },
              wait: { type: 'bool', description: 'Wait until the DSH run finishes before returning.' },
              sessionId: { type: 'string', description: 'Resume a persisted headless session.' },
            },
            description: 'Start a DSH session/job with a prompt and workspace. Standalone uses `dsh --profile headless`; the plugin path uses the in-process session controller.',
          },
          collect: {
            risk: 'R0', idempotent: true, allowedIn: ['ready'], returns: 'result', compensate: 'none',
            args: {
              jobId: { type: 'string' },
              sessionId: { type: 'string' },
              wait: { type: 'bool', description: 'Wait until the scheduled run settles.' },
            },
            description: 'Read status and the collected result of a scheduled DSH run.',
          },
        },
        lifecycle: { states: ['ready'] },
        examples: [
          { verb: 'invoke', uri: m.uri, action: 'capture', args: {} },
          { verb: 'invoke', uri: m.uri, action: 'set_binding', args: { mode: 'shadow' } },
          { verb: 'invoke', uri: m.uri, action: 'sync_profile', args: {} },
          { verb: 'invoke', uri: m.uri, action: 'schedule', args: { prompt: 'summarize this workspace', workspace: '.' } },
        ],
      }
    },
    kindDescribe() {
      return { reconcile: 'direct', actions: { ...ACTIONS } }
    },
    actions: {
      async sync_profile(hub) {
        const profile = await hub.profileSync({})
        return ok(profile, { uri: 'pm://dsh/hub/self' })
      },
      async set_binding(hub, m, args) {
        if (hub.bindings === undefined) return fail('NOT_SUPPORTED', 'binding controller is not mounted')
        return hubAction(() => {
          hub.bindings.setMode(args?.mode)
          return { mode: hub.bindings.mode }
        })
      },
      async capture(hub, m, args) {
        if (hub.bindings === undefined) return fail('NOT_SUPPORTED', 'binding controller is not mounted')
        const snapshot = hub.bindings.capture()
        if (typeof args?.path === 'string') hub.bindings.save(args.path)
        return ok({ at: snapshot.at, objects: snapshot.objects.length, path: args?.path ?? null })
      },
      async replay(hub, m, args) {
        if (hub.bindings === undefined) return fail('NOT_SUPPORTED', 'binding controller is not mounted')
        if (typeof args?.path === 'string') hub.bindings.load(args.path)
        hub.bindings.setMode('replay')
        const applied = hub.bindings.applyTo(hub.store)
        return ok({ mode: 'replay', ...applied })
      },
      async shadow_apply(hub, m, args) {
        if (hub.bindings === undefined) return fail('NOT_SUPPORTED', 'binding controller is not mounted')
        if (typeof args?.uri !== 'string' || args.patch === null || typeof args.patch !== 'object') {
          return fail('INVALID_ARGUMENT', 'shadow_apply requires uri and patch')
        }
        const patched = hub.bindings.shadowApply(args.uri, args.patch)
        return ok({ shadow: true, patched })
      },
      async telemetry(hub, m, args) {
        if (hub.telemetry === undefined) return fail('NOT_SUPPORTED', 'telemetry is not mounted')
        if (args?.flush === true) await hub.telemetry.flush()
        return ok(hub.telemetry.snapshot())
      },
      async mcp_tools(hub) {
        if (hub.mcp === undefined) return fail('NOT_SUPPORTED', 'MCP projection is not mounted')
        return ok({ tools: hub.mcp.listTools() })
      },
      async schedule(hub, m, args = {}) {
        const prompt = promptOf(args)
        if (prompt.length === 0) return fail('INVALID_ARGUMENT', 'schedule requires a non-empty prompt')
        const workspace = workspaceOf(args)
        const scheduler = serviceOf(ctx, 'dshScheduler')
        if (scheduler !== undefined) {
          if (scheduler.available !== true) {
            return fail('NOT_SUPPORTED', scheduler.availability?.().message ?? 'DSH binary is not available')
          }
          try {
            const started = await scheduler.start({
              prompt,
              cwd: workspace,
              wait: args?.wait === true,
              sessionId: typeof args?.sessionId === 'string' ? args.sessionId : undefined,
            })
            return ok({ ...started, scheduler: 'dsh-headless' }, { uri: m.uri })
          } catch (error) {
            const code = error?.code === 'INVALID_ARGUMENT'
              ? 'INVALID_ARGUMENT'
              : (error?.code === 'DSH_MISSING' || error?.code === 'DSH_MODEL_MISSING' ? 'NOT_SUPPORTED' : 'PRECONDITION_FAILED')
            return fail(code, String(error?.message ?? error), { retryable: code !== 'INVALID_ARGUMENT' })
          }
        }
        const controller = serviceOf(ctx, 'sessionController') ?? serviceOf(ctx, 'sessions')
        if (controller === undefined || typeof controller.create !== 'function' || typeof controller.prompt !== 'function') {
          return fail('NOT_SUPPORTED', 'DSH session controller is not mounted and the DSH CLI scheduler is unavailable')
        }
        try {
          const created = await controller.create(workspace === undefined ? {} : { cwd: workspace })
          const sessionId = created?.sessionId ?? created?.id
          if (typeof sessionId !== 'string' || sessionId.length === 0) {
            return fail('PRECONDITION_FAILED', 'session creation returned no session id')
          }
          await controller.prompt({
            requestId: `schedule-${Date.now()}`,
            sessionId,
            mode: 'queue',
            content: [{ type: 'text', text: prompt }],
          }, new AbortController().signal)
          return ok({ sessionId, cwd: workspace ?? null, status: 'running', scheduler: 'dsh-plugin' }, { uri: m.uri })
        } catch (error) {
          return fail('PRECONDITION_FAILED', String(error?.message ?? error), { retryable: true })
        }
      },
      async collect(hub, m, args = {}) {
        const scheduler = serviceOf(ctx, 'dshScheduler')
        if (scheduler !== undefined) {
          const collected = args?.wait === true
            ? await scheduler.collectWait({ jobId: args?.jobId, sessionId: args?.sessionId, wait: true })
            : scheduler.collect({ jobId: args?.jobId, sessionId: args?.sessionId })
          if (collected === undefined) return fail('NOT_FOUND', 'no scheduled DSH run matches that jobId or sessionId')
          return ok(collected, { uri: m.uri })
        }
        const sessionId = typeof args?.sessionId === 'string' ? args.sessionId.trim() : ''
        if (sessionId.length === 0) return fail('INVALID_ARGUMENT', 'collect requires sessionId when the CLI scheduler is not mounted')
        try { await hub.sync({}, { force: true }) } catch { /* observation is best effort */ }
        const session = hub.store.get(`pm://dsh/session/${sessionId}`)
        if (session === undefined) return fail('NOT_FOUND', `session "${sessionId}" is not present`)
        return ok({
          sessionId,
          status: session.status?.live === true ? 'running' : 'completed',
          result: null,
          scheduler: 'dsh-plugin',
          session: session.status,
        }, { uri: m.uri })
      },
    },
  }
}
