/** Matter provider for DSH agents: observation, context injection, cancellation. */

import { fail, makeUri, meta, ok } from '@local/pm-core/core.js'

let messageCounter = 0

/** The three run states a lane can be in (multi-agent run management). */
export const LANE_STATES = Object.freeze(['IDLE', 'RUN', 'APPROVE'])

/**
 * Derive the lane state from the agent's own status and the number of
 * blocking human decisions it is waiting on. The state is never stored:
 * an agent inside a turn that waits for an approval or an answer still
 * reports `running`, so a pending decision is what separates RUN from APPROVE.
 * @param {string|undefined} agentStatus `idle` or `running`
 * @param {number} pendingCount blocking decisions waiting on this agent
 */
export function laneStateOf(agentStatus, pendingCount) {
  if (Number(pendingCount) > 0) return 'APPROVE'
  return agentStatus === 'running' ? 'RUN' : 'IDLE'
}

function modelOf(agent) {
  try {
    const selection = agent.model?.current?.()
    if (selection === undefined || selection === null) return undefined
    return `${selection.provider}/${selection.model}`
  } catch { return undefined }
}

function modelInfoOf(agent) {
  try {
    const selection = agent.model?.current?.()
    if (selection === undefined || selection === null) return undefined
    return {
      ...selection.provider === undefined ? {} : { provider: selection.provider },
      ...selection.model === undefined ? {} : { model: selection.model },
      ...selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort },
    }
  } catch { return undefined }
}

function titleOf(projections, session) {
  try {
    const title = projections?.stateOf?.(session, 'title')
    return typeof title === 'string' && title.length > 0 ? title : undefined
  } catch { return undefined }
}

function toMatter(agent, { tracker, projections, archived } = {}) {
  const sessionId = String(agent.session?.id ?? agent.id)
  const isArchived = archived?.has?.(sessionId) === true
  const header = agent.session?.header ?? {}
  const pending = tracker?.pendingFor(sessionId) ?? []
  const lane = laneStateOf(agent.status, pending.length)
  return {
    uri: makeUri('agent', sessionId),
    kind: 'dsh/agent',
    id: sessionId,
    label: `agent ${sessionId}`,
    tags: ['dsh', 'agent', String(agent.status ?? 'idle'), lane],
    traits: ['Describable', 'Lifecycle'],
    spec: { running: agent.status === 'running' },
    status: {
      session: sessionId,
      state: agent.status ?? 'idle',
      lane,
      // Archived sessions are hidden from every grouping surface (and from the
      // run lanes); the snapshot stays readable for direct access.
      archived: isArchived,
      title: titleOf(projections, agent.session),
      origin: header.origin,
      parentSession: header.parentSession,
      delegationDepth: header.delegationDepth,
      agentPreset: header.agentPreset,
      cwd: header.cwd,
      model: modelOf(agent),
      modelInfo: modelInfoOf(agent),
      seq: Number(agent.session?.seq ?? 0),
      queue: {
        nextTurn: agent.inbox?.nextTurn?.length ?? 0,
        nextStep: agent.inbox?.nextStep?.length ?? 0,
      },
      inboxPending: agent.inbox?.nextStep?.length ?? 0,
      pending,
    },
    meta: meta('dsh-agents', {
      version: 1,
      lifecycle: isArchived ? 'retired' : agent.status === 'running' ? 'busy' : 'ready',
    }),
    relations: [
      { role: 'belongs_to', uri: 'pm://dsh/hub/self' },
      { role: 'renders', uri: makeUri('session', sessionId) },
    ],
  }
}

/**
 * @param {object} ctx plugin context
 * @param {{ approvals?: object }} [options] the pending-decision tracker
 */
export function agentsProvider(ctx, options = {}) {
  const agents = ctx.get('agents')
  if (agents === undefined) return undefined
  const tracker = options.approvals
  const projections = ctx.get?.('sessionProjections')
  const workspace = ctx.get?.('workspaceRegistry')
  const archivedSet = () => {
    try { return new Set(workspace?.archivedSessionIds ?? []) } catch { return new Set() }
  }
  const project = agent => toMatter(agent, { tracker, projections, archived: archivedSet() })
  return {
    kind: 'agent',
    title: 'DSH agent',
    description: 'A live agent driving a session. inject queues context without waking it; cancel aborts the current turn. status.lane is IDLE, RUN or APPROVE.',
    traits: ['Describable', 'Lifecycle'],
    actionSpecs: {
      inject: { risk: 'R1', idempotent: false, allowedIn: ['ready', 'busy'], returns: 'result' },
      cancel: { risk: 'R1', idempotent: true, allowedIn: ['busy'], returns: 'result' },
    },
    list() {
      return agents.list().map(project)
    },
    /** Archived sessions are excluded from the lane surface unless asked for. */
    archivedSessionIds() {
      return [...archivedSet()]
    },
    get(hub, id) {
      const agent = agents.get(id)
      return agent === undefined ? undefined : project(agent)
    },
    async describe(hub, id, m) {
      return {
        version: '1.0.0',
        reconcile: 'direct',
        fields: Object.fromEntries(Object.keys(m.status).map(key => [`status.${key}`, { type: 'any', access: 'r' }])),
        actions: {
          inject: { risk: 'R1', idempotent: false, allowedIn: ['*'], args: { message: { type: 'string', required: true } }, returns: 'result', compensate: 'none' },
          cancel: { risk: 'R1', idempotent: true, allowedIn: ['busy'], args: { reason: { type: 'string' } }, returns: 'result', compensate: 'none' },
        },
        lifecycle: { states: ['ready', 'busy'] },
        lane: {
          states: [
            { state: 'IDLE', when: 'the agent is idle and waits for no decision', operations: ['invoke pm://dsh/session/<id> prompt (starts a run)'] },
            { state: 'RUN', when: 'the agent is running and waits for no decision', operations: ['invoke pm://dsh/session/<id> prompt mode=steer', 'invoke pm://dsh/agent/<id> cancel'] },
            { state: 'APPROVE', when: 'at least one blocking approval or question is pending', operations: ['invoke pm://dsh/approval/<id> approve | reject | answer', 'invoke pm://dsh/agent/<id> cancel'] },
          ],
        },
        examples: [
          { verb: 'invoke', uri: m.uri, action: 'inject', args: { message: 'Consider X.' } },
          { verb: 'invoke', uri: m.uri, action: 'cancel', args: { reason: 'user request' } },
        ],
      }
    },
    kindDescribe() {
      return {
        reconcile: 'direct',
        actions: {
          inject: { risk: 'R1', returns: 'result' },
          cancel: { risk: 'R1', returns: 'result' },
        },
      }
    },
    actions: {
      async inject(hub, m, args) {
        const agent = agents.get(m.id)
        if (agent === undefined) return fail('NOT_FOUND', `agent "${m.id}" is gone`)
        const text = args?.message
        if (typeof text !== 'string' || text.length === 0) return fail('INVALID_ARGUMENT', 'message must be a non-empty string')
        messageCounter += 1
        agent.inject({
          id: `pm-inject-${Date.now()}-${messageCounter}`,
          role: 'user',
          content: [{ type: 'text', text }],
          source: { kind: 'user' },
        })
        return ok({ injected: true }, { uri: m.uri })
      },
      async cancel(hub, m, args) {
        const agent = agents.get(m.id)
        if (agent === undefined) return fail('NOT_FOUND', `agent "${m.id}" is gone`)
        if (typeof agent.cancel !== 'function') return fail('NOT_SUPPORTED', 'agent cancellation is not available')
        try {
          // AgentCancelCause is a closed union: a reason string only rides `kind: 'hook'`.
          agent.cancel(typeof args?.reason === 'string' && args.reason.length > 0
            ? { kind: 'hook', reason: args.reason }
            : { kind: 'user' })
          return ok({ cancelled: true }, { uri: m.uri })
        } catch (error) {
          return fail('PRECONDITION_FAILED', String(error?.message ?? error))
        }
      },
    },
  }
}
