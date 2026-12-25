/**
 * Matter providers for DSH platform services: plugins, schedule, goals,
 * workspace, permissions, web, and subagents.
 */

import { fail, makeUri, meta, ok } from '@ontos/core/core.js'
import { invokeDshTool } from '../invoke.js'

const json = value => {
  try { return JSON.parse(JSON.stringify(value)) } catch { return String(value) }
}

/** DSH 0.3 can register host services after this plugin applies. Resolve on each call. */
function hostService(ctx, name) {
  try {
    const value = typeof ctx?.get === 'function' ? ctx.get(name) : undefined
    return value === null ? undefined : value
  } catch {
    return undefined
  }
}

function agentOf(ctx, sessionId) {
  const agents = hostService(ctx, 'agents')
  return agents === undefined ? undefined : agents.get(sessionId)
}

/** `dsh/plugin` — installed bundles and their enable state. */
export function pluginsProvider(ctx) {
  const managerOf = () => hostService(ctx, 'pluginManager')
  // `listBundles` is a comparatively expensive manager call (manifest reads
  // plus their YAML parses); the roster changes rarely, so a stale snapshot is
  // served immediately and refreshed in the background (stale-while-revalidate).
  // A plugin-manager mutation invalidates it at once, so a longer TTL never
  // hides an install, upgrade or toggle.
  const BUNDLE_TTL_MS = 60_000
  const bundleCache = { at: 0, bundles: undefined, refreshing: false }
  const refreshBundles = async () => {
    const manager = managerOf()
    if (manager === undefined || typeof manager.listBundles !== 'function') return
    try {
      bundleCache.bundles = await manager.listBundles()
      bundleCache.at = Date.now()
    } catch { /* keep the last good roster */ }
  }
  const invalidateBundles = () => {
    bundleCache.at = 0
    if (bundleCache.bundles !== undefined && bundleCache.refreshing === false) {
      bundleCache.refreshing = true
      refreshBundles().finally(() => { bundleCache.refreshing = false })
    }
  }
  try { ctx.on('plugin-manager/changed', invalidateBundles) } catch { /* host without the event */ }
  const bundlesOf = async () => {
    if (managerOf() === undefined) return []
    if (bundleCache.bundles === undefined) {
      await refreshBundles()
      return bundleCache.bundles ?? []
    }
    if (Date.now() - bundleCache.at >= BUNDLE_TTL_MS && bundleCache.refreshing === false) {
      bundleCache.refreshing = true
      refreshBundles().finally(() => { bundleCache.refreshing = false })
    }
    return bundleCache.bundles
  }
  return {
    kind: 'plugin',
    title: 'DSH plugin bundle',
    description: 'An installed plugin bundle. Enabling or disabling goes through the plugin_manager tool, so its approval policy applies.',
    traits: ['Describable'],
    policyMode: 'delegated',
    actionSpecs: {
      set_enabled: { risk: 'R2', idempotent: true, allowedIn: ['ready'], returns: 'result' },
    },
    async list() {
      const bundles = await bundlesOf()
      return bundles.map(bundle => ({
        uri: makeUri('plugin', bundle.name),
        kind: 'dsh/plugin',
        id: bundle.name,
        label: bundle.name,
        tags: ['dsh', 'plugin', bundle.enabled ? 'enabled' : 'disabled'],
        traits: ['Describable'],
        spec: { enabled: bundle.enabled },
        status: json({
          version: bundle.version,
          enabled: bundle.enabled,
          installed: bundle.installed,
          official: bundle.official,
          optional: bundle.optional,
          removable: bundle.removable,
          availability: bundle.availability,
          source: bundle.source,
          description: bundle.description,
          rows: (bundle.rows ?? []).map(row => ({ rowId: row.rowId, moduleName: row.moduleName })),
          overrides: bundle.overrides ?? [],
          error: bundle.error?.code,
        }),
        meta: meta('plugin-manager', {
          version: 1,
          lifecycle: bundle.enabled ? 'ready' : 'retired',
          ...(bundle.error === undefined ? {} : { quality: 'bad' }),
        }),
        relations: [{ role: 'belongs_to', uri: 'pm://dsh/hub/self' }],
      }))
    },
    async get(hub, id) {
      const bundles = await bundlesOf()
      const bundle = bundles.find(item => item.name === id)
      if (bundle === undefined) return undefined
      return (await this.list()).find(m => m.id === id)
    },
    async describe(hub, id, m) {
      return {
        version: '1.0.0',
        reconcile: 'direct',
        fields: { 'spec.enabled': { type: 'bool', access: 'rw', risk: 'R2', description: 'Whether the bundle layer is selected' } },
        actions: {
          set_enabled: { risk: 'R2', idempotent: true, allowedIn: ['ready'], args: { enabled: { type: 'bool', required: true } }, returns: 'result', compensate: { action: 'set_enabled' } },
        },
        lifecycle: { states: ['ready', 'retired'] },
        examples: [{ verb: 'invoke', uri: m.uri, action: 'set_enabled', args: { enabled: false } }],
      }
    },
    kindDescribe() {
      return { reconcile: 'direct', actions: { set_enabled: { risk: 'R2', returns: 'result' } } }
    },
    actions: {
      async set_enabled(hub, m, args) {
        if (typeof args?.enabled !== 'boolean') return fail('INVALID_ARGUMENT', 'set_enabled requires enabled:boolean')
        const result = await invokeDshTool(ctx, 'plugin_manager', { action: 'set_bundle', target: m.id, enabled: args.enabled })
        invalidateBundles()
        if (!result.ok) return result
        return ok(json(result.data), { uri: m.uri, message: result.message })
      },
    },
  }
}

/** `dsh/schedule` — durable reminders and recurring tasks. */
export function scheduleProvider(ctx) {
  const scheduleOf = () => hostService(ctx, 'schedule')
  const toMatter = entry => ({
    uri: makeUri('schedule', entry.id),
    kind: 'dsh/schedule',
    id: String(entry.id),
    label: entry.title ?? String(entry.id),
    tags: ['dsh', 'schedule', entry.status],
    traits: ['Describable', 'Lifecycle'],
    spec: { active: entry.status === 'active' },
    status: json({
      title: entry.title,
      prompt: entry.prompt,
      rrule: entry.rrule,
      status: entry.status,
      scheduledAt: entry.scheduledAt,
      target: entry.target,
      lastDelivery: entry.lastDelivery,
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
    }),
    meta: meta('schedule', {
      version: 1,
      lifecycle: entry.status === 'active' ? 'ready' : entry.status === 'paused' ? 'maintenance' : 'retired',
    }),
    relations: [{ role: 'belongs_to', uri: 'pm://dsh/hub/self' }],
  })
  return {
    kind: 'schedule',
    title: 'DSH scheduled task',
    description: 'A durable scheduled task. Create needs title/prompt/timing; pause, resume, run, and delete are actions.',
    traits: ['Describable', 'Lifecycle'],
    actionSpecs: {
      run: { risk: 'R2', idempotent: false, allowedIn: ['ready'], returns: 'result' },
      pause: { risk: 'R1', idempotent: true, allowedIn: ['ready'], returns: 'result' },
      resume: { risk: 'R1', idempotent: true, allowedIn: ['maintenance'], returns: 'result' },
      delete: { risk: 'R2', idempotent: true, allowedIn: ['ready', 'maintenance', 'retired'], returns: 'result' },
    },
    intents: [{
      id: 'schedule.pause',
      patterns: ['pause schedule {title}', '暂停计划 {title}'],
      params: { title: { type: 'string' } },
      plan: [{ verb: 'invoke', uri: 'pm://dsh/schedule/$title', action: 'pause' }],
      explain: 'Pause scheduled task $title',
    }],
    async list() {
      const schedule = scheduleOf()
      if (schedule === undefined) return []
      return (await schedule.catalog()).map(toMatter)
    },
    async get(hub, id) {
      const schedule = scheduleOf()
      if (schedule === undefined) return undefined
      const view = await schedule.view({ id })
      if (view === undefined || view.code === 'schedule_not_found') return undefined
      return toMatter(view)
    },
    async describe(hub, id, m) {
      return {
        version: '1.0.0',
        reconcile: 'direct',
        fields: { 'spec.active': { type: 'bool', access: 'rw', risk: 'R1', description: 'Pause or resume the task' } },
        actions: {
          run: { risk: 'R2', idempotent: false, allowedIn: ['ready'], returns: 'result', compensate: 'none' },
          pause: { risk: 'R1', idempotent: true, allowedIn: ['ready'], returns: 'result', compensate: 'none' },
          resume: { risk: 'R1', idempotent: true, allowedIn: ['maintenance'], returns: 'result', compensate: 'none' },
          delete: { risk: 'R2', idempotent: true, allowedIn: ['*'], returns: 'result', compensate: 'none' },
        },
        lifecycle: { states: ['ready', 'maintenance', 'retired'] },
        examples: [{ verb: 'invoke', uri: m.uri, action: 'pause', args: {} }],
      }
    },
    kindDescribe() {
      return {
        reconcile: 'direct',
        actions: {
          run: { risk: 'R2', returns: 'result' }, pause: { risk: 'R1', returns: 'result' },
          resume: { risk: 'R1', returns: 'result' }, delete: { risk: 'R2', returns: 'result' },
        },
      }
    },
    async create(hub, spec, exec) {
      const schedule = scheduleOf()
      if (schedule === undefined) return fail('NOT_SUPPORTED', 'schedule service is not mounted')
      const { title, prompt, timing, target } = spec ?? {}
      if (typeof title !== 'string' || typeof prompt !== 'string' || timing === undefined) {
        return fail('INVALID_ARGUMENT', 'create requires title, prompt, and timing', { details: { example: { title: 'standup', prompt: 'Summarize today', timing: { kind: 'every', every_seconds: 3600 } } } })
      }
      try {
        const entry = await schedule.create({ title, prompt, timing, ...target === undefined ? {} : { target } }, exec.agent?.session?.id, exec.signal)
        return { uri: makeUri('schedule', entry.id), data: json(entry) }
      } catch (error) {
        return fail('INVALID_ARGUMENT', String(error?.message ?? error))
      }
    },
    actions: {
      async run(hub, m, args, exec) {
        const schedule = scheduleOf()
        if (schedule === undefined) return fail('NOT_SUPPORTED', 'schedule service is not mounted')
        try {
          const outcome = await schedule.run({ id: m.id }, exec.signal)
          return ok(json(outcome), { uri: m.uri })
        } catch (error) { return fail('UNAVAILABLE', String(error?.message ?? error)) }
      },
      async pause(hub, m) { return editSchedule(scheduleOf(), m, { active: false }) },
      async resume(hub, m) { return editSchedule(scheduleOf(), m, { active: true }) },
      async delete(hub, m) {
        const schedule = scheduleOf()
        if (schedule === undefined) return fail('NOT_SUPPORTED', 'schedule service is not mounted')
        try {
          const outcome = await schedule.edit({ id: m.id, action: 'delete' })
          if (outcome?.code === 'schedule_conflict') return fail('CONFLICT', 'schedule changed since it was read', { retryable: true })
          return ok(json(outcome), { uri: m.uri })
        } catch (error) { return fail('UNAVAILABLE', String(error?.message ?? error)) }
      },
    },
  }
}

async function editSchedule(schedule, m, patch) {
  if (schedule === undefined) return fail('NOT_SUPPORTED', 'schedule service is not mounted')
  try {
    const outcome = await schedule.edit({ id: m.id, action: 'update', patch, expectedUpdatedAt: m.status.updatedAt ?? null })
    if (outcome?.code === 'schedule_conflict') return fail('CONFLICT', 'schedule changed since it was read', { retryable: true, details: { current: outcome } })
    return ok(json(outcome), { uri: m.uri })
  } catch (error) {
    return fail('UNAVAILABLE', String(error?.message ?? error))
  }
}

/** `dsh/goal` — the persisted same-session goal, per agent. */
export function goalsProvider(ctx) {
  const goalsOf = () => hostService(ctx, 'goals')
  const agentsOf = () => hostService(ctx, 'agents')
  const toMatter = (agent, view) => ({
    uri: makeUri('goal', agent.session.id),
    kind: 'dsh/goal',
    id: String(agent.session.id),
    label: `goal of ${agent.session.id}`,
    tags: ['dsh', 'goal', view.phase],
    traits: ['Describable', 'Lifecycle'],
    spec: { objective: view.objective, maxGoalRounds: view.maxGoalRounds },
    status: json({
      id: view.id, revision: view.revision, phase: view.phase,
      roundsStarted: view.roundsStarted, maxGoalRounds: view.maxGoalRounds,
      objective: view.objective, blockedReason: view.blockedReason,
      activation: view.activation, updatedAt: view.updatedAt,
    }),
    meta: meta('goals', {
      version: 1,
      lifecycle: view.phase === 'active' ? 'busy' : view.phase === 'complete' ? 'ready' : view.phase === 'paused' ? 'maintenance' : 'fault',
    }),
    relations: [{ role: 'belongs_to', uri: makeUri('agent', agent.session.id) }],
  })
  return {
    kind: 'goal',
    title: 'DSH session goal',
    description: 'The persisted goal of one agent session. Pause, resume, complete, or block it with the matching action.',
    traits: ['Describable', 'Lifecycle'],
    actionSpecs: {
      pause: { risk: 'R1', idempotent: true, allowedIn: ['busy'], returns: 'result' },
      resume: { risk: 'R1', idempotent: true, allowedIn: ['maintenance'], returns: 'result' },
      complete: { risk: 'R1', idempotent: true, allowedIn: ['busy'], returns: 'result' },
      block: { risk: 'R1', idempotent: true, allowedIn: ['busy'], returns: 'result' },
    },
    async list() {
      const goals = goalsOf()
      const agents = agentsOf()
      if (goals === undefined || agents === undefined) return []
      const out = []
      for (const agent of agents.list()) {
        try {
          const view = goals.get(agent)
          if (view !== undefined) out.push(toMatter(agent, view))
        } catch { /* no goal for this agent */ }
      }
      return out
    },
    async get(hub, id) {
      const goals = goalsOf()
      const agent = agentOf(ctx, id)
      if (agent === undefined || goals === undefined) return undefined
      const view = goals.get(agent)
      return view === undefined ? undefined : toMatter(agent, view)
    },
    async describe(hub, id, m) {
      return {
        version: '1.0.0',
        reconcile: 'direct',
        fields: Object.fromEntries(Object.keys(m.status).map(key => [`status.${key}`, { type: 'any', access: 'r' }])),
        actions: {
          pause: { risk: 'R1', idempotent: true, allowedIn: ['busy'], returns: 'result', compensate: 'none' },
          resume: { risk: 'R1', idempotent: true, allowedIn: ['maintenance'], returns: 'result', compensate: 'none' },
          complete: { risk: 'R1', idempotent: true, allowedIn: ['busy'], returns: 'result', compensate: 'none' },
          block: { risk: 'R1', idempotent: true, allowedIn: ['busy'], args: { code: { type: 'string' }, message: { type: 'string' } }, returns: 'result', compensate: 'none' },
        },
        lifecycle: { states: ['busy', 'maintenance', 'ready', 'fault'] },
        examples: [{ verb: 'invoke', uri: m.uri, action: 'pause', args: {} }],
      }
    },
    kindDescribe() {
      return {
        reconcile: 'direct',
        actions: {
          pause: { risk: 'R1', returns: 'result', compensate: 'none' },
          resume: { risk: 'R1', returns: 'result', compensate: 'none' },
          complete: { risk: 'R1', returns: 'result', compensate: 'none' },
          block: { risk: 'R1', returns: 'result', compensate: 'none' },
        },
      }
    },
    actions: {
      async pause(hub, m) { return goalOp(ctx, 'pause', m) },
      async resume(hub, m) { return goalOp(ctx, 'resume', m) },
      async complete(hub, m) { return goalOp(ctx, 'complete', m) },
      async block(hub, m, args) {
        const code = typeof args?.code === 'string' ? args.code : 'blocked'
        const message = typeof args?.message === 'string' ? args.message : 'blocked by policy'
        return goalOp(ctx, 'block', m, { code, message })
      },
    },
  }
}

function goalOp(ctx, action, m, extra) {
  const goals = hostService(ctx, 'goals')
  if (goals === undefined) return fail('NOT_SUPPORTED', 'goal service is not mounted')
  const agent = agentOf(ctx, m.id)
  if (agent === undefined) return fail('NOT_FOUND', `goal owner for ${m.id} is not live`)
  const ref = { id: m.status.id, revision: m.status.revision }
  try {
    const view = extra === undefined ? goals[action](agent, ref) : goals[action](agent, ref, extra)
    return ok(json(view), { uri: m.uri })
  } catch (error) {
    return fail('PRECONDITION_FAILED', String(error?.message ?? error), {
      retryable: true,
      hint: 'Re-read the goal; its revision may have changed.',
    })
  }
}

/** `dsh/cwd` — the agent's working directory, independently of the registry. */
export function cwdProvider(ctx) {
  const cwdOf = () => hostService(ctx, 'workingDirectory')
  const agentsOf = () => hostService(ctx, 'agents')
  const toMatter = (agent, cwd) => ({
    uri: makeUri('cwd', agent.session.id),
    kind: 'dsh/cwd',
    id: String(agent.session.id),
    label: `cwd ${cwd ?? agent.session.id}`,
    tags: ['dsh', 'cwd'],
    traits: ['Describable'],
    spec: { cwd },
    status: json({ cwd, session: String(agent.session.id), default: cwdOf()?.defaultDirectory }),
    meta: meta('working-directory', { version: 1 }),
    relations: [{ role: 'belongs_to', uri: makeUri('agent', agent.session.id) }],
  })
  return {
    kind: 'cwd',
    title: 'DSH agent working directory',
    description: 'The working directory of one agent session. Invoke set to change it.',
    traits: ['Describable'],
    actionSpecs: { set: { risk: 'R1', idempotent: true, allowedIn: ['ready'], returns: 'result' } },
    list() {
      const workingDirectory = cwdOf()
      const agents = agentsOf()
      if (workingDirectory === undefined || agents === undefined) return []
      return agents.list().map(agent => toMatter(agent, workingDirectory.get?.(agent.session)))
    },
    get(hub, id) {
      const workingDirectory = cwdOf()
      const agent = agentOf(ctx, id)
      if (agent === undefined || workingDirectory === undefined) return undefined
      return toMatter(agent, workingDirectory.get?.(agent.session))
    },
    async describe(hub, id, m) {
      return {
        version: '1.0.0',
        reconcile: 'direct',
        fields: { 'spec.cwd': { type: 'string', access: 'rw', risk: 'R1', description: 'Absolute working directory' } },
        actions: { set: { risk: 'R1', idempotent: true, allowedIn: ['ready'], args: { cwd: { type: 'string', required: true } }, returns: 'result', compensate: 'none' } },
        lifecycle: { states: ['ready'] },
        examples: [{ verb: 'invoke', uri: m.uri, action: 'set', args: { cwd: '/opt/dsh/Basic' } }],
      }
    },
    kindDescribe() { return { reconcile: 'direct', actions: { set: { risk: 'R1' } } } },
    actions: {
      async set(hub, m, args, exec) {
        const workingDirectory = cwdOf()
        if (workingDirectory === undefined) return fail('NOT_SUPPORTED', 'working-directory service is not mounted')
        const agent = agentOf(ctx, m.id)
        if (agent === undefined) return fail('NOT_FOUND', `agent ${m.id} is not live`)
        const cwd = typeof args?.cwd === 'string' ? args.cwd : args?.path
        if (typeof cwd !== 'string') return fail('INVALID_ARGUMENT', 'set requires cwd')
        try {
          const next = await workingDirectory.set(agent, cwd, exec.signal)
          return ok({ cwd: next }, { uri: m.uri })
        } catch (error) { return fail('INVALID_ARGUMENT', String(error?.message ?? error)) }
      },
    },
  }
}

/**
 * `dsh/workspace` — the Host Workspace registry: one object per registration
 * plus the singleton board (`pm://dsh/workspace/registry`) carrying the global
 * display order, archive set and pin set. Session membership lives on the rows;
 * session-level archived/pinned flags are also mirrored in `dsh/session.status`.
 */
export function workspaceRegistryProvider(ctx) {
  const registryOf = () => hostService(ctx, 'workspaceRegistry')
  const BOARD_ID = 'registry'
  const archivedIds = () => { try { return [...(registryOf()?.archivedSessionIds ?? [])].map(String) } catch { return [] } }
  const pinnedIds = () => { try { return [...(registryOf()?.pinnedSessionIds ?? [])].map(String) } catch { return [] } }
  const workspaces = () => { try { return registryOf()?.list?.() ?? [] } catch { return [] } }
  const workspaceOf = id => workspaces().find(candidate => String(candidate.id) === String(id))

  const boardMatter = () => {
    const order = workspaces().map(workspace => String(workspace.id))
    return {
      uri: makeUri('workspace', BOARD_ID),
      kind: 'dsh/workspace',
      id: BOARD_ID,
      label: 'DSH workspace registry',
      tags: ['dsh', 'workspace', 'registry'],
      traits: ['Describable', 'Container'],
      spec: {},
      status: json({
        order,
        count: order.length,
        archivedSessionIds: archivedIds(),
        pinnedSessionIds: pinnedIds(),
      }),
      meta: meta('workspace-registry', { version: 1 }),
      relations: [{ role: 'belongs_to', uri: 'pm://dsh/hub/self' }],
    }
  }

  const rowMatter = (workspace, index) => {
    const sessionIds = [...(workspace.sessionIds ?? [])].map(String)
    const archived = archivedIds()
    const pinned = pinnedIds()
    return {
      uri: makeUri('workspace', workspace.id),
      kind: 'dsh/workspace',
      id: String(workspace.id),
      label: workspace.title ?? String(workspace.id),
      tags: ['dsh', 'workspace', 'registration'],
      traits: ['Describable', 'Configurable'],
      spec: { path: workspace.path, title: workspace.title },
      status: json({
        workspaceId: String(workspace.id),
        path: workspace.path,
        title: workspace.title,
        order: index,
        createdAt: workspace.createdAt,
        updatedAt: workspace.updatedAt,
        sessionIds,
        sessionCount: sessionIds.length,
        archivedSessionIds: sessionIds.filter(id => archived.includes(id)),
        pinnedSessionIds: sessionIds.filter(id => pinned.includes(id)),
      }),
      meta: meta('workspace-registry', { version: 1 }),
      relations: [{ role: 'belongs_to', uri: 'pm://dsh/hub/self' }],
    }
  }

  const conflict = (message, details) => fail('CONFLICT', message, { retryable: true, ...details === undefined ? {} : { details } })

  return {
    kind: 'workspace',
    title: 'DSH workspace registration',
    description: 'One Host Workspace registration (a directory with a title and an ordered session account), or the singleton `registry` board carrying the global order, archive set and pin set. archive/delete/create are human-only: archiving hides a session everywhere and stops its work.',
    traits: ['Describable', 'Configurable', 'Container'],
    actionSpecs: {
      create: { risk: 'R2', humanOnly: true, idempotent: false, allowedIn: ['ready'], returns: 'result' },
      rename: { risk: 'R1', idempotent: true, allowedIn: ['ready'], returns: 'result' },
      delete: { risk: 'R2', humanOnly: true, idempotent: true, allowedIn: ['ready'], returns: 'result' },
      reorder: { risk: 'R1', idempotent: true, allowedIn: ['ready'], returns: 'result' },
      move_session: { risk: 'R1', idempotent: true, allowedIn: ['ready'], returns: 'result' },
      archive_session: { risk: 'R2', humanOnly: true, idempotent: true, allowedIn: ['ready', 'busy'], returns: 'result' },
      unarchive_session: { risk: 'R1', idempotent: true, allowedIn: ['ready', 'busy'], returns: 'result' },
      pin_session: { risk: 'R1', idempotent: true, allowedIn: ['ready', 'busy'], returns: 'result' },
      unpin_session: { risk: 'R1', idempotent: true, allowedIn: ['ready', 'busy'], returns: 'result' },
      resolve_path: { risk: 'R0', idempotent: true, allowedIn: ['*'], returns: 'result' },
    },
    list() {
      if (registryOf() === undefined) return []
      return [boardMatter(), ...workspaces().map((workspace, index) => rowMatter(workspace, index))]
    },
    get(hub, id) {
      if (registryOf() === undefined) return undefined
      if (String(id) === BOARD_ID) return boardMatter()
      const workspace = workspaceOf(id)
      return workspace === undefined ? undefined : rowMatter(workspace, workspaces().indexOf(workspace))
    },
    async describe(hub, id, m) {
      const fields = Object.fromEntries(Object.keys(m.status).map(key => [`status.${key}`, { type: 'any', access: 'r' }]))
      if (m.id === BOARD_ID) {
        return {
          version: '1.0.0',
          reconcile: 'direct',
          fields,
          actions: {
            create: { risk: 'R2', humanOnly: true, idempotent: false, allowedIn: ['ready'], args: { path: { type: 'string', required: true }, title: { type: 'string' } }, returns: 'result', compensate: { action: 'delete' } },
            reorder: { risk: 'R1', idempotent: true, allowedIn: ['ready'], args: { workspaceId: { type: 'string', required: true }, beforeId: { type: 'string' } }, returns: 'result', compensate: 'none' },
            archive_session: { risk: 'R2', humanOnly: true, idempotent: true, allowedIn: ['ready', 'busy'], args: { sessionId: { type: 'string', required: true }, stopActivity: { type: 'bool' } }, returns: 'result', compensate: { action: 'unarchive_session' } },
            unarchive_session: { risk: 'R1', idempotent: true, allowedIn: ['ready', 'busy'], args: { sessionId: { type: 'string', required: true } }, returns: 'result', compensate: 'none' },
            pin_session: { risk: 'R1', idempotent: true, allowedIn: ['ready', 'busy'], args: { sessionId: { type: 'string', required: true } }, returns: 'result', compensate: { action: 'unpin_session' } },
            unpin_session: { risk: 'R1', idempotent: true, allowedIn: ['ready', 'busy'], args: { sessionId: { type: 'string', required: true } }, returns: 'result', compensate: 'none' },
            resolve_path: { risk: 'R0', idempotent: true, allowedIn: ['*'], args: { path: { type: 'string', required: true } }, returns: 'result', compensate: 'none' },
          },
          lifecycle: { states: ['ready'] },
          examples: [{ verb: 'invoke', uri: m.uri, action: 'pin_session', args: { sessionId: 'session-…' } }],
        }
      }
      return {
        version: '1.0.0',
        reconcile: 'direct',
        fields,
        actions: {
          rename: { risk: 'R1', idempotent: true, allowedIn: ['ready'], args: { title: { type: 'string', required: true } }, returns: 'result', compensate: 'none' },
          delete: { risk: 'R2', humanOnly: true, idempotent: true, allowedIn: ['ready'], args: {}, returns: 'result', compensate: 'none' },
          move_session: { risk: 'R1', idempotent: true, allowedIn: ['ready'], args: { sessionId: { type: 'string', required: true }, beforeSessionId: { type: 'string' } }, returns: 'result', compensate: 'none' },
        },
        lifecycle: { states: ['ready'] },
        examples: [{ verb: 'invoke', uri: m.uri, action: 'rename', args: { title: 'New title' } }],
      }
    },
    kindDescribe() {
      return {
        reconcile: 'direct',
        actions: {
          create: { risk: 'R2', humanOnly: true, returns: 'result' },
          rename: { risk: 'R1', returns: 'result' },
          delete: { risk: 'R2', humanOnly: true, returns: 'result' },
          reorder: { risk: 'R1', returns: 'result' },
          move_session: { risk: 'R1', returns: 'result' },
          archive_session: { risk: 'R2', humanOnly: true, returns: 'result' },
          unarchive_session: { risk: 'R1', returns: 'result' },
          pin_session: { risk: 'R1', returns: 'result' },
          unpin_session: { risk: 'R1', returns: 'result' },
          resolve_path: { risk: 'R0', returns: 'result' },
        },
      }
    },
    actions: {
      async create(hub, m, args) {
        if (registryOf() === undefined) return fail('NOT_SUPPORTED', 'workspace registry is not mounted')
        const path = typeof args?.path === 'string' ? args.path : undefined
        if (path === undefined || path.trim() === '') return fail('INVALID_ARGUMENT', 'create requires path')
        try {
          const workspace = await registryOf().create(path, typeof args?.title === 'string' ? args.title : undefined)
          return ok({ workspaceId: String(workspace.id), path: workspace.path, title: workspace.title }, { uri: makeUri('workspace', workspace.id) })
        } catch (error) {
          return fail(error?.code === 'ENOENT' ? 'NOT_FOUND' : 'INVALID_ARGUMENT', String(error?.message ?? error))
        }
      },
      async rename(hub, m, args) {
        if (registryOf() === undefined) return fail('NOT_SUPPORTED', 'workspace registry is not mounted')
        const workspace = workspaceOf(m.id)
        if (workspace === undefined) return fail('NOT_FOUND', `workspace ${m.id} is not registered`)
        const title = typeof args?.title === 'string' ? args.title.trim() : ''
        if (title === '') return fail('INVALID_ARGUMENT', 'rename requires a non-blank title')
        if (workspaces().some(candidate => candidate.id !== workspace.id && candidate.title === title)) {
          return conflict(`workspace title "${title}" is already in use`, { name: title })
        }
        try {
          await workspace.setTitle(title)
          return ok({ workspaceId: String(workspace.id), title }, { uri: m.uri })
        } catch (error) { return fail('UNAVAILABLE', String(error?.message ?? error)) }
      },
      async delete(hub, m) {
        if (registryOf() === undefined) return fail('NOT_SUPPORTED', 'workspace registry is not mounted')
        const workspace = workspaceOf(m.id)
        if (workspace === undefined) return fail('NOT_FOUND', `workspace ${m.id} is not registered`)
        try {
          const deleted = await registryOf().delete(workspace.id)
          return ok({ deleted: deleted === true, workspaceId: String(workspace.id) }, { uri: m.uri })
        } catch (error) { return fail('UNAVAILABLE', String(error?.message ?? error)) }
      },
      async reorder(hub, m, args) {
        if (registryOf() === undefined) return fail('NOT_SUPPORTED', 'workspace registry is not mounted')
        const workspaceId = typeof args?.workspaceId === 'string' ? args.workspaceId : undefined
        if (workspaceId === undefined) return fail('INVALID_ARGUMENT', 'reorder requires workspaceId')
        if (workspaceOf(workspaceId) === undefined) return fail('NOT_FOUND', `workspace ${workspaceId} is not registered`)
        const beforeId = typeof args?.beforeId === 'string' ? args.beforeId : undefined
        if (beforeId !== undefined && workspaceOf(beforeId) === undefined) return fail('NOT_FOUND', `workspace ${beforeId} is not registered`)
        try {
          const order = await registryOf().insertBefore(workspaceId, beforeId)
          return ok({ order: [...order].map(String) }, { uri: m.uri })
        } catch (error) { return fail('INVALID_ARGUMENT', String(error?.message ?? error)) }
      },
      async move_session(hub, m, args) {
        if (registryOf() === undefined) return fail('NOT_SUPPORTED', 'workspace registry is not mounted')
        const workspace = workspaceOf(m.id)
        if (workspace === undefined) return fail('NOT_FOUND', `workspace ${m.id} is not registered`)
        const sessionId = typeof args?.sessionId === 'string' ? args.sessionId : undefined
        if (sessionId === undefined) return fail('INVALID_ARGUMENT', 'move_session requires sessionId')
        try {
          await workspace.insertSessionBefore(sessionId, typeof args?.beforeSessionId === 'string' ? args.beforeSessionId : undefined)
          return ok({ workspaceId: String(workspace.id), sessionId }, { uri: m.uri })
        } catch (error) { return fail('CONFLICT', String(error?.message ?? error), { retryable: false }) }
      },
      async archive_session(hub, m, args) {
        if (registryOf() === undefined) return fail('NOT_SUPPORTED', 'workspace registry is not mounted')
        const sessionId = typeof args?.sessionId === 'string' ? args.sessionId : undefined
        if (sessionId === undefined) return fail('INVALID_ARGUMENT', 'archive_session requires sessionId')
        try {
          await registryOf().archiveSession(sessionId, args?.stopActivity === true ? { stopActivity: true } : {})
          return ok({ sessionId, archived: true, stopped: args?.stopActivity === true }, { uri: m.uri })
        } catch (error) {
          if (error?.name === 'WorkspaceActiveSessionError') {
            return fail('CONFLICT', 'session still has running work; retry with stopActivity:true to stop it first', {
              retryable: true,
              details: { sessionId, activity: error.activity ?? [] },
              hint: 'Archiving with stopActivity stops the running turn, subagents, jobs and schedules of that session.',
            })
          }
          if (error?.name === 'WorkspaceUnknownSessionError') return fail('NOT_FOUND', `session ${sessionId} is unknown`, { details: { sessionId } })
          return fail('UNAVAILABLE', String(error?.message ?? error))
        }
      },
      async unarchive_session(hub, m, args) {
        if (registryOf() === undefined) return fail('NOT_SUPPORTED', 'workspace registry is not mounted')
        const sessionId = typeof args?.sessionId === 'string' ? args.sessionId : undefined
        if (sessionId === undefined) return fail('INVALID_ARGUMENT', 'unarchive_session requires sessionId')
        try {
          await registryOf().unarchiveSession(sessionId)
          return ok({ sessionId, archived: false }, { uri: m.uri })
        } catch (error) { return fail('UNAVAILABLE', String(error?.message ?? error)) }
      },
      async pin_session(hub, m, args) {
        if (registryOf() === undefined) return fail('NOT_SUPPORTED', 'workspace registry is not mounted')
        const sessionId = typeof args?.sessionId === 'string' ? args.sessionId : undefined
        if (sessionId === undefined) return fail('INVALID_ARGUMENT', 'pin_session requires sessionId')
        try {
          await registryOf().pinSession(sessionId)
          return ok({ sessionId, pinned: true }, { uri: m.uri })
        } catch (error) {
          if (error?.name === 'WorkspaceArchivedSessionPinError') return conflict('an archived session cannot be pinned; unarchive it first', { sessionId })
          if (error?.name === 'WorkspaceUnknownSessionError') return fail('NOT_FOUND', `session ${sessionId} is unknown`, { details: { sessionId } })
          return fail('UNAVAILABLE', String(error?.message ?? error))
        }
      },
      async unpin_session(hub, m, args) {
        if (registryOf() === undefined) return fail('NOT_SUPPORTED', 'workspace registry is not mounted')
        const sessionId = typeof args?.sessionId === 'string' ? args.sessionId : undefined
        if (sessionId === undefined) return fail('INVALID_ARGUMENT', 'unpin_session requires sessionId')
        try {
          await registryOf().unpinSession(sessionId)
          return ok({ sessionId, pinned: false }, { uri: m.uri })
        } catch (error) { return fail('UNAVAILABLE', String(error?.message ?? error)) }
      },
      async resolve_path(hub, m, args) {
        if (registryOf() === undefined) return fail('NOT_SUPPORTED', 'workspace registry is not mounted')
        const path = typeof args?.path === 'string' ? args.path : undefined
        if (path === undefined || path.trim() === '') return fail('INVALID_ARGUMENT', 'resolve_path requires path')
        try {
          const workspace = await registryOf().resolveByPath(path)
          return ok(workspace === undefined ? { workspaceId: null } : { workspaceId: String(workspace.id), title: workspace.title }, { uri: m.uri })
        } catch (error) {
          return fail(error?.code === 'ENOENT' ? 'NOT_FOUND' : 'INVALID_ARGUMENT', String(error?.message ?? error))
        }
      },
    },
  }
}

/**
 * `dsh/model` — the Host model catalog: one object per routable provider/model
 * route, flagged with the deployment default and its reasoning efforts. Model
 * selection is a session action (`pm://dsh/session/<id>` `select_model`), so
 * this kind stays read-only and cache-friendly.
 */
export function modelProvider(ctx) {
  // Resolved per call: the session controller registers after plugin bundles in
  // DSH 0.3, so an eager capture leaves the catalog permanently empty.
  const controllerOf = () => {
    try { return typeof ctx?.get === 'function' ? ctx.get('sessionController') : undefined } catch { return undefined }
  }
  const CATALOG_TTL_MS = 30_000
  let cache = { at: 0, catalog: undefined }
  /** DSH 0.3 moved the catalog to the LLM registry: providers + per-provider models. */
  const catalogFromLlm = async () => {
    let llm
    try { llm = typeof ctx?.get === 'function' ? ctx.get('llm') : undefined } catch { llm = undefined }
    if (llm === undefined || typeof llm.listProviders !== 'function' || typeof llm.listModels !== 'function') return undefined
    let providers = []
    try { providers = llm.listProviders() } catch { providers = [] }
    const groups = []
    for (const provider of Array.isArray(providers) ? providers : []) {
      const id = typeof provider?.id === 'string' ? provider.id : ''
      if (id === '') continue
      let models = []
      try { models = await llm.listModels(id) } catch { models = [] }
      const resolved = await Promise.all((Array.isArray(models) ? models : []).map(async model => {
        let detail
        try { detail = typeof llm.resolveModelInfo === 'function' ? await llm.resolveModelInfo(id, model.id) : undefined } catch { detail = undefined }
        return {
          id: model.id,
          name: model.name,
          description: model.description,
          badge: detail?.badge ?? model.badge,
          inputModalities: detail?.inputModalities ?? model.inputModalities,
          ...(detail?.reasoning === undefined ? {} : { reasoning: detail.reasoning }),
          ...(detail?.context === undefined ? {} : { context: detail.context }),
        }
      }))
      groups.push({
        id,
        name: typeof provider.name === 'string' && provider.name !== '' ? provider.name : id,
        models: resolved,
      })
    }
    let fallback
    try {
      const defaults = typeof ctx?.get === 'function' ? ctx.get('agentDefaultModel') : undefined
      const selection = defaults?.currentSelection?.()
      if (selection !== undefined && typeof selection.provider === 'string' && typeof selection.model === 'string') {
        fallback = { provider: selection.provider, model: selection.model }
      }
    } catch { fallback = undefined }
    return { groups, ...(fallback === undefined ? {} : { default: fallback }) }
  }
  const catalog = async () => {
    if (Date.now() - cache.at < CATALOG_TTL_MS) return cache.catalog
    try {
      const controller = controllerOf()
      const value = typeof controller?.modelCatalog === 'function'
        ? await controller.modelCatalog()
        : await catalogFromLlm()
      cache = { at: Date.now(), catalog: value }
      return value
    } catch {
      return cache.catalog
    }
  }
  const idOf = (providerId, modelId) => `${providerId}::${modelId}`
  const toMatter = (catalogValue, group, model) => {
    const fallback = asRecordish(catalogValue.default)
    const isDefault = fallback.provider === group.id && fallback.model === model.id
    return {
      uri: makeUri('model', idOf(group.id, model.id)),
      kind: 'dsh/model',
      id: idOf(group.id, model.id),
      label: `${model.name ?? model.id} · ${group.name ?? group.id}`,
      tags: ['dsh', 'model', group.id, ...isDefault ? ['default'] : []],
      traits: ['Describable'],
      spec: {},
      status: json({
        provider: group.id,
        providerName: group.name,
        model: model.id,
        name: model.name,
        description: model.description,
        badge: model.badge,
        reasoning: model.reasoning,
        default: isDefault,
      }),
      meta: meta('model-catalog', { version: 1 }),
      relations: [{ role: 'belongs_to', uri: 'pm://dsh/hub/self' }],
    }
  }
  return {
    kind: 'model',
    title: 'DSH model route',
    description: 'One routable provider/model route from the Host model catalog. Read-only: switch a session with `invoke pm://dsh/session/<id> select_model {provider, model, reasoningEffort?}`.',
    traits: ['Describable'],
    actionSpecs: {},
    async list() {
      const value = await catalog()
      if (value === undefined) return []
      const groups = Array.isArray(value.groups) ? value.groups : []
      return groups.flatMap(group => (Array.isArray(group.models) ? group.models : []).map(model => toMatter(value, group, model)))
    },
    async get(hub, id) {
      return (await this.list()).find(matter => matter.id === String(id))
    },
    async describe(hub, id, matter) {
      return {
        version: '1.0.0',
        reconcile: 'observe',
        fields: Object.fromEntries(Object.keys(matter.status).map(key => [`status.${key}`, { type: 'any', access: 'r' }])),
        actions: {},
        lifecycle: { states: ['ready'] },
        examples: [{ verb: 'list', kind: 'dsh/model', view: 'status' }],
      }
    },
    kindDescribe() { return { reconcile: 'observe', actions: {} } },
  }
}

/** Local shallow record guard (platform.js keeps its providers dependency-free). */
function asRecordish(value) {
  return value !== null && typeof value === 'object' && Array.isArray(value) === false ? value : {}
}

/** `dsh/permission` — the session's permission preset. */
export function permissionsProvider(ctx) {
  const presetsOf = () => hostService(ctx, 'permissionPresets')
  const agentsOf = () => hostService(ctx, 'agents')
  const toMatter = (agent, current, catalog) => ({
    uri: makeUri('permission', agent.session.id),
    kind: 'dsh/permission',
    id: String(agent.session.id),
    label: `permissions ${current}`,
    tags: ['dsh', 'permission', current],
    traits: ['Describable'],
    spec: { preset: current },
    status: json({
      current,
      session: String(agent.session.id),
      options: (catalog?.options ?? []).map(option => ({ value: option.value, name: option.name })),
      defaultPreset: catalog?.defaultPreset,
    }),
    meta: meta('permission-presets', { version: 1 }),
    relations: [{ role: 'belongs_to', uri: makeUri('agent', agent.session.id) }],
  })
  return {
    kind: 'permission',
    title: 'DSH permission preset',
    description: 'The permission preset of one session (sandbox mode plus approval policy). Invoke set to switch it.',
    traits: ['Describable'],
    actionSpecs: { set: { risk: 'R2', idempotent: true, allowedIn: ['ready'], returns: 'result' } },
    list() {
      const presets = presetsOf()
      const agents = agentsOf()
      if (presets === undefined || agents === undefined) return []
      const catalog = presets.catalog()
      return agents.list().map(agent => toMatter(agent, presets.current(agent.session), catalog))
    },
    get(hub, id) {
      const presets = presetsOf()
      const agent = agentOf(ctx, id)
      if (agent === undefined || presets === undefined) return undefined
      return toMatter(agent, presets.current(agent.session), presets.catalog())
    },
    async describe(hub, id, m) {
      return {
        version: '1.0.0',
        reconcile: 'direct',
        fields: { 'spec.preset': { type: 'string', access: 'rw', risk: 'R2', description: 'Preset key from status.options' } },
        actions: { set: { risk: 'R2', idempotent: true, allowedIn: ['ready'], args: { preset: { type: 'string', required: true } }, returns: 'result', compensate: { action: 'set' } } },
        lifecycle: { states: ['ready'] },
        examples: [{ verb: 'invoke', uri: m.uri, action: 'set', args: { preset: 'auto' } }],
      }
    },
    kindDescribe() { return { reconcile: 'direct', actions: { set: { risk: 'R2' } } } },
    actions: {
      async set(hub, m, args) {
        const presets = presetsOf()
        if (presets === undefined) return fail('NOT_SUPPORTED', 'permission-presets service is not mounted')
        const agent = agentOf(ctx, m.id)
        if (agent === undefined) return fail('NOT_FOUND', `agent ${m.id} is not live`)
        const preset = args?.preset ?? args?.name
        if (typeof preset !== 'string') return fail('INVALID_ARGUMENT', 'set requires preset')
        try {
          presets.set(agent.session, preset)
          return ok({ preset: presets.current(agent.session) }, { uri: m.uri })
        } catch (error) { return fail('INVALID_ARGUMENT', String(error?.message ?? error)) }
      },
    },
  }
}

/** `dsh/web` — the web search/fetch capability seam. */
export function webProvider(ctx) {
  const web = ctx.get('web')
  const self = () => ({
    uri: 'pm://dsh/web/self',
    kind: 'dsh/web',
    id: 'self',
    label: 'DSH web capability',
    tags: ['dsh', 'web'],
    traits: ['Describable'],
    spec: {},
    status: json({ providers: web === undefined ? undefined : web.listProviders() }),
    meta: meta('web', { version: 1 }),
    relations: [{ role: 'belongs_to', uri: 'pm://dsh/hub/self' }],
  })
  return {
    kind: 'web',
    title: 'DSH web capability',
    description: 'Registered web search and fetch providers, with search/fetch actions.',
    traits: ['Describable'],
    actionSpecs: {
      search: { risk: 'R0', idempotent: true, allowedIn: ['ready'], returns: 'result' },
      fetch: { risk: 'R0', idempotent: true, allowedIn: ['ready'], returns: 'result' },
    },
    list() { return web === undefined ? [] : [self()] },
    get() { return web === undefined ? undefined : self() },
    async describe(hub, id, m) {
      return {
        version: '1.0.0',
        reconcile: 'observe',
        fields: Object.fromEntries(Object.keys(m.status).map(key => [`status.${key}`, { type: 'any', access: 'r' }])),
        actions: {
          search: { risk: 'R0', idempotent: true, allowedIn: ['ready'], args: { query: { type: 'string', required: true }, maxResults: { type: 'int' } }, returns: 'result', compensate: 'none' },
          fetch: { risk: 'R0', idempotent: true, allowedIn: ['ready'], args: { url: { type: 'string', required: true } }, returns: 'result', compensate: 'none' },
        },
        lifecycle: { states: ['ready'] },
        examples: [{ verb: 'invoke', uri: m.uri, action: 'search', args: { query: 'Ontos' } }],
      }
    },
    kindDescribe() { return { reconcile: 'observe', actions: { search: { risk: 'R0' }, fetch: { risk: 'R0' } } } },
    actions: {
      async search(hub, m, args, exec) {
        if (web === undefined) return fail('NOT_SUPPORTED', 'web service is not mounted')
        if (typeof args?.query !== 'string') return fail('INVALID_ARGUMENT', 'search requires query')
        try {
          const outcome = await web.search({ query: args.query, ...args.maxResults === undefined ? {} : { maxResults: args.maxResults } }, exec.signal)
          return ok(json(outcome), { uri: m.uri })
        } catch (error) { return fail('UNAVAILABLE', String(error?.message ?? error), { retryable: true }) }
      },
      async fetch(hub, m, args, exec) {
        if (web === undefined) return fail('NOT_SUPPORTED', 'web service is not mounted')
        if (typeof args?.url !== 'string') return fail('INVALID_ARGUMENT', 'fetch requires url')
        try {
          const outcome = await web.fetch({ url: args.url }, exec.signal)
          return ok(json(outcome), { uri: m.uri })
        } catch (error) { return fail('UNAVAILABLE', String(error?.message ?? error), { retryable: true }) }
      },
    },
  }
}

/** `dsh/subagent` — delegated child agents of the live tree. */
export function subagentsProvider(ctx) {
  const subagentsOf = () => hostService(ctx, 'subagents')
  const agentsOf = () => hostService(ctx, 'agents')
  // `listDescendants` walks a session tree for every agent, so it must never sit
  // on a hub sync's critical path: the cached snapshot is returned immediately
  // and refreshed in the background once stale (stale-while-revalidate).
  const DESCENDANTS_TTL_MS = 10_000
  const cache = { at: 0, matters: undefined, refreshing: false }
  const refreshDescendants = async () => {
    const out = []
    const subagents = subagentsOf()
    for (const agent of agentsOf()?.list() ?? []) {
      try {
        const descendants = await subagents?.listDescendants(agent.session.id)
        for (const entry of descendants ?? []) out.push(toMatter(entry))
      } catch { /* not a tree root or unsupported provider */ }
    }
    const unique = new Map(out.map(m => [m.uri, m]))
    cache.matters = [...unique.values()]
    cache.at = Date.now()
  }
  const toMatter = entry => {
    const sessionId = entry.sessionId ?? entry.id ?? entry.session
    return {
    uri: makeUri('subagent', sessionId),
    kind: 'dsh/subagent',
    id: String(sessionId),
    label: entry.name ?? entry.label ?? String(sessionId),
    tags: ['dsh', 'subagent'],
    traits: ['Describable'],
    spec: {},
    status: json(entry),
    meta: meta('subagents', { version: 1 }),
    relations: [{ role: 'belongs_to', uri: 'pm://dsh/hub/self' }],
    }
  }
  return {
    kind: 'subagent',
    title: 'DSH subagent',
    description: 'A delegated descendant agent. Read-only in this projection; continue it with the subagent tools.',
    traits: ['Describable'],
    async list() {
      if (subagentsOf() === undefined || agentsOf() === undefined) return []
      if (cache.matters === undefined) {
        await refreshDescendants()
        return cache.matters
      }
      if (Date.now() - cache.at >= DESCENDANTS_TTL_MS && cache.refreshing === false) {
        cache.refreshing = true
        refreshDescendants()
          .catch(() => { /* keep the last good snapshot */ })
          .finally(() => { cache.refreshing = false })
      }
      return cache.matters
    },
    async get(hub, id) {
      const all = await this.list()
      return all.find(m => m.id === id)
    },
    async describe(hub, id, m) {
      return { version: '1.0.0', reconcile: 'observe', fields: {}, actions: {}, lifecycle: { states: ['ready'] } }
    },
    actions: {},
  }
}
