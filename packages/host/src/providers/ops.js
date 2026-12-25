/**
 * Matter providers for DSH MCP servers and the Agent Team task board.
 */

import { fail, makeUri, meta, ok } from '@ontos/core/core.js'

const json = value => {
  try { return JSON.parse(JSON.stringify(value)) } catch { return String(value) }
}

/** `dsh/mcp` — managed MCP servers. */
function hostService(ctx, name) {
  try {
    const value = typeof ctx?.get === 'function' ? ctx.get(name) : undefined
    return value === null ? undefined : value
  } catch {
    return undefined
  }
}

/** `dsh/mcp` — managed MCP servers. */
export function mcpProvider(ctx) {
  const managerOf = () => hostService(ctx, 'mcpManager')
  const toMatter = view => ({
    uri: makeUri('mcp', view.name),
    kind: 'dsh/mcp',
    id: String(view.name),
    label: `mcp ${view.name}`,
    tags: ['dsh', 'mcp', String(view.status?.state ?? 'unknown')],
    traits: ['Describable', 'Lifecycle'],
    spec: {},
    status: json({ name: view.name, configured: view.configured, status: view.status }),
    meta: meta('mcp-manager', {
      version: 1,
      lifecycle: view.status?.state === 'ready' ? 'ready' : view.status?.state === 'disabled' ? 'retired' : view.status?.state === 'failed' ? 'fault' : 'busy',
      ...(view.status?.state === 'failed' ? { quality: 'bad' } : {}),
    }),
    relations: [{ role: 'belongs_to', uri: 'pm://dsh/hub/self' }],
  })
  return {
    kind: 'mcp',
    title: 'DSH MCP server',
    description: 'A managed MCP server. restart reconnects it; probe checks reachability.',
    traits: ['Describable', 'Lifecycle'],
    actionSpecs: {
      restart: { risk: 'R1', idempotent: true, allowedIn: ['ready', 'busy', 'fault', 'retired'], returns: 'result' },
      probe: { risk: 'R0', idempotent: true, allowedIn: ['*'], returns: 'result' },
    },
    list() {
      const manager = managerOf()
      if (manager === undefined) return []
      return manager.list().map(toMatter)
    },
    get(hub, id) {
      const manager = managerOf()
      if (manager === undefined) return undefined
      const view = manager.list().find(item => String(item.name) === String(id))
      return view === undefined ? undefined : toMatter(view)
    },
    async describe(hub, id, m) {
      return {
        version: '1.0.0',
        reconcile: 'direct',
        fields: Object.fromEntries(Object.keys(m.status).map(key => [`status.${key}`, { type: 'any', access: 'r' }])),
        actions: {
          restart: { risk: 'R1', idempotent: true, allowedIn: ['*'], returns: 'result', compensate: 'none' },
          probe: { risk: 'R0', idempotent: true, allowedIn: ['*'], returns: 'result', compensate: 'none' },
        },
        lifecycle: { states: ['ready', 'busy', 'fault', 'retired'] },
        examples: [{ verb: 'invoke', uri: m.uri, action: 'probe', args: {} }],
      }
    },
    kindDescribe() {
      return { reconcile: 'direct', actions: { restart: { risk: 'R1' }, probe: { risk: 'R0' } } }
    },
    actions: {
      async restart(hub, m, args, exec) {
        const manager = managerOf()
        if (manager === undefined) return fail('NOT_SUPPORTED', 'mcp-manager service is not mounted')
        try {
          await manager.restart(m.id)
          return ok({ restarted: true }, { uri: m.uri })
        } catch (error) { return fail('UNAVAILABLE', String(error?.message ?? error), { retryable: true }) }
      },
      async probe(hub, m, args, exec) {
        const manager = managerOf()
        if (manager === undefined) return fail('NOT_SUPPORTED', 'mcp-manager service is not mounted')
        try {
          const outcome = await manager.probe(m.id, { signal: exec.signal })
          return ok(json(outcome), { uri: m.uri })
        } catch (error) { return fail('UNAVAILABLE', String(error?.message ?? error), { retryable: true }) }
      },
    },
  }
}

/** `dsh/team` — shared Agent Team task board entries. */
export function teamProvider(ctx) {
  const teamsOf = () => hostService(ctx, 'agentTeams')
  const agentsOf = () => hostService(ctx, 'agents')
  const toMatter = task => ({
    uri: makeUri('team', task.id),
    kind: 'dsh/team',
    id: String(task.id),
    label: task.subject ?? String(task.id),
    tags: ['dsh', 'team', String(task.status)],
    traits: ['Describable', 'Lifecycle'],
    spec: { subject: task.subject, description: task.description },
    status: json(task),
    meta: meta('agent-team', {
      version: 1,
      lifecycle: task.status === 'completed' ? 'ready' : task.status === 'deleted' ? 'retired' : task.status === 'in_progress' ? 'busy' : 'ready',
      ...(task.ready === true ? {} : { conditions: [{ type: 'Ready', state: 'false', since: '0.0@dsh' }] }),
    }),
    relations: [
      { role: 'belongs_to', uri: 'pm://dsh/hub/self' },
      ...(task.ownerId === undefined ? [] : [{ role: 'bound_to', uri: makeUri('agent', task.ownerId) }]),
      ...(task.blockedBy ?? []).map(id => ({ role: 'depends_on', uri: makeUri('team', id) })),
    ],
  })
  const tasksFor = (agent) => {
    const teams = teamsOf()
    if (teams === undefined || agent === undefined) return []
    try { return teams.listTasks(agent) ?? [] } catch { return [] }
  }
  return {
    kind: 'team',
    title: 'DSH team task',
    description: 'A shared task on the Agent Team board. claim, complete, reopen and edit are actions with revision compare-and-set.',
    traits: ['Describable', 'Lifecycle'],
    actionSpecs: {
      claim: { risk: 'R1', idempotent: true, allowedIn: ['ready', 'busy'], returns: 'result' },
      complete: { risk: 'R1', idempotent: true, allowedIn: ['ready', 'busy'], returns: 'result' },
      reopen: { risk: 'R1', idempotent: true, allowedIn: ['ready', 'busy'], returns: 'result' },
    },
    intents: [{
      id: 'team.complete',
      patterns: ['complete task {task}', '完成团队任务 {task}'],
      params: { task: { type: 'string' } },
      plan: [{ verb: 'invoke', uri: 'pm://dsh/team/$task', action: 'complete' }],
      explain: 'Mark team task $task complete',
    }],
    list(hub, opts = {}) {
      const seen = new Map()
      for (const agent of opts.agent === undefined ? (agentsOf()?.list() ?? []) : [opts.agent]) {
        for (const task of tasksFor(agent)) seen.set(String(task.id), toMatter(task))
      }
      return [...seen.values()]
    },
    get(hub, id, opts = {}) {
      const teams = teamsOf()
      const caller = opts.agent ?? agentsOf()?.list?.()[0]
      if (teams === undefined || caller === undefined) return undefined
      try {
        const task = teams.getTask(caller, id)
        return task === undefined || task.status === 'deleted' ? undefined : toMatter(task)
      } catch { return undefined }
    },
    async describe(hub, id, m) {
      return {
        version: '1.0.0',
        reconcile: 'direct',
        fields: { 'spec.subject': { type: 'string', access: 'rw', risk: 'R1' }, 'spec.description': { type: 'string', access: 'rw', risk: 'R1' } },
        actions: {
          claim: { risk: 'R1', idempotent: true, allowedIn: ['*'], returns: 'result', compensate: 'none' },
          complete: { risk: 'R1', idempotent: true, allowedIn: ['*'], returns: 'result', compensate: 'none' },
          reopen: { risk: 'R1', idempotent: true, allowedIn: ['*'], returns: 'result', compensate: 'none' },
          edit: { risk: 'R1', idempotent: true, allowedIn: ['*'], args: { subject: { type: 'string' }, description: { type: 'string' } }, returns: 'result', compensate: 'none' },
        },
        lifecycle: { states: ['ready', 'busy', 'retired'] },
        examples: [{ verb: 'invoke', uri: m.uri, action: 'complete', args: {} }],
      }
    },
    kindDescribe() {
      return {
        reconcile: 'direct',
        actions: {
          claim: { risk: 'R1', returns: 'result', compensate: 'none' },
          complete: { risk: 'R1', returns: 'result', compensate: 'none' },
          reopen: { risk: 'R1', returns: 'result', compensate: 'none' },
          edit: { risk: 'R1', returns: 'result', compensate: 'none' },
        },
      }
    },
    actions: {
      async claim(hub, m, args, exec) { return teamUpdate(teamsOf(), m, exec, { action: 'claim' }) },
      async complete(hub, m, args, exec) { return teamUpdate(teamsOf(), m, exec, { action: 'complete' }) },
      async reopen(hub, m, args, exec) { return teamUpdate(teamsOf(), m, exec, { action: 'reopen' }) },
      async edit(hub, m, args, exec) {
        return teamUpdate(teamsOf(), m, exec, {
          action: 'edit',
          ...typeof args?.subject === 'string' ? { subject: args.subject } : {},
          ...typeof args?.description === 'string' ? { description: args.description } : {},
        })
      },
    },
  }
}

async function teamUpdate(teams, matter, exec, request) {
  if (teams === undefined) return fail('NOT_SUPPORTED', 'agent-team service is not mounted')
  const caller = exec.agent
  if (caller === undefined) return fail('PRECONDITION_FAILED', 'team task updates need a calling agent')
  try {
    const task = await teams.updateTask(caller, {
      taskId: matter.id,
      expectedRevision: matter.status.revision,
      ...request,
    }, exec.signal)
    return ok(json(task), { uri: matter.uri })
  } catch (error) {
    const message = String(error?.message ?? error)
    const code = String(error?.code ?? '')
    if (/revision|conflict/i.test(message) || /REVISION/.test(code)) {
      return fail('CONFLICT', 'team task changed since it was read', { retryable: true, hint: 'Re-read the task and retry with its current revision.' })
    }
    return fail('PRECONDITION_FAILED', message, { retryable: false })
  }
}
