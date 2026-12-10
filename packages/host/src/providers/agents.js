/** Matter provider for DSH agents: observation, context injection, cancellation. */

import { fail, makeUri, meta, ok } from '@local/pm-core/core.js'

let messageCounter = 0

function toMatter(agent) {
  const sessionId = String(agent.session?.id ?? agent.id)
  return {
    uri: makeUri('agent', sessionId),
    kind: 'dsh/agent',
    id: sessionId,
    label: `agent ${sessionId}`,
    tags: ['dsh', 'agent', String(agent.status ?? 'idle')],
    traits: ['Describable', 'Lifecycle'],
    spec: { running: agent.status === 'running' },
    status: {
      session: sessionId,
      state: agent.status ?? 'idle',
      model: agent.model?.selection === undefined ? undefined : String(agent.model.selection),
      inboxPending: agent.inbox?.nextStep?.length ?? 0,
    },
    meta: meta('dsh-agents', {
      version: 1,
      lifecycle: agent.status === 'running' ? 'busy' : 'ready',
    }),
    relations: [
      { role: 'belongs_to', uri: 'pm://dsh/hub/self' },
      { role: 'renders', uri: makeUri('session', sessionId) },
    ],
  }
}

export function agentsProvider(ctx) {
  const agents = ctx.get('agents')
  if (agents === undefined) return undefined
  return {
    kind: 'agent',
    title: 'DSH agent',
    description: 'A live agent driving a session. inject queues context without waking it; cancel aborts the current turn.',
    traits: ['Describable', 'Lifecycle'],
    actionSpecs: {
      inject: { risk: 'R1', idempotent: false, allowedIn: ['ready', 'busy'], returns: 'result' },
      cancel: { risk: 'R1', idempotent: true, allowedIn: ['busy'], returns: 'result' },
    },
    list() {
      return agents.list().map(toMatter)
    },
    get(hub, id) {
      const agent = agents.get(id)
      return agent === undefined ? undefined : toMatter(agent)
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
