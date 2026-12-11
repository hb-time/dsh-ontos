/** Matter provider for DSH sessions: observation plus Host-side create/prompt. */

import { randomUUID } from 'node:crypto'

import { fail, makeUri, meta, ok } from '@local/pm-core/core.js'

const MAX_EVENTS = 50

/**
 * Render one mention as the text DSH's own mention pipeline understands:
 * files stay plain `@path` / `@"path with spaces"`, sessions use the canonical
 * `@[label](dsh-session:<base64url(id)>)` form that `agent/pre-step` turns into
 * untrusted referenced-session context.
 * @param {object} mention `{kind:'file',path}` or `{kind:'session',id,label?}`
 * @returns {string|undefined} mention text, or undefined when malformed
 */
export function formatMention(mention) {
  if (mention === null || typeof mention !== 'object') return undefined
  if (mention.kind === 'file') {
    const path = typeof mention.path === 'string' ? mention.path : undefined
    if (path === undefined || path.length === 0) return undefined
    if (/[\u0000-\u001f\u007f-\u009f"]/u.test(path)) return undefined
    return /\s/u.test(path) ? `@"${path}"` : `@${path}`
  }
  if (mention.kind === 'session') {
    const id = typeof mention.id === 'string' && mention.id.length > 0
      ? mention.id
      : typeof mention.sessionId === 'string' && mention.sessionId.length > 0 ? mention.sessionId : undefined
    if (id === undefined) return undefined
    const raw = typeof mention.label === 'string' && mention.label.trim().length > 0 ? mention.label.trim() : id
    const label = raw.replace(/[\\\]]/gu, match => `\\${match}`)
    const payload = Buffer.from(JSON.stringify(id), 'utf8').toString('base64url')
    return `@[${label}](dsh-session:${payload})`
  }
  return undefined
}

/** Append rendered mentions to the prompt text, one space separated. */
export function composePromptText(text, mentions) {
  const rendered = (Array.isArray(mentions) ? mentions : []).map(formatMention).filter(value => value !== undefined)
  return [text, ...rendered].filter(part => typeof part === 'string' && part.trim().length > 0).join(' ').trim()
}

function toMatter(session) {
  const seq = Number(session.seq ?? 0)
  return {
    uri: makeUri('session', session.id),
    kind: 'dsh/session',
    id: String(session.id),
    label: String(session.id),
    tags: ['dsh', 'session'],
    traits: ['Describable'],
    spec: {},
    status: {
      seq,
      cwd: session.header?.cwd,
      agentPreset: session.header?.agentPreset,
      origin: session.header?.origin,
      parentSession: session.header?.parentSession,
      visibleNodes: session.surface?.nodes?.length ?? 0,
    },
    meta: meta('dsh-sessions', { version: 1, quality: 'good' }),
    relations: [
      { role: 'belongs_to', uri: 'pm://dsh/hub/self' },
      ...session.header?.parentSession === undefined ? [] : [{ role: 'depends_on', uri: makeUri('session', session.header.parentSession) }],
    ],
  }
}

export function sessionsProvider(ctx) {
  const sessions = ctx.get('sessions')
  if (sessions === undefined) return undefined
  return {
    kind: 'session',
    title: 'DSH session',
    description: 'An event-sourced conversation session. Tail reads a bounded slice of its committed log.',
    traits: ['Describable'],
    actionSpecs: {
      tail: { risk: 'R0', idempotent: true, allowedIn: ['ready'], returns: 'result' },
      create: { risk: 'R1', idempotent: false, allowedIn: ['ready'], returns: 'result', compensate: 'none' },
      prompt: { risk: 'R2', idempotent: false, allowedIn: ['ready'], returns: 'result', compensate: 'none' },
      mentions: { risk: 'R0', idempotent: true, allowedIn: ['*'], returns: 'result', compensate: 'none' },
    },
    list() {
      return sessions.list().map(toMatter)
    },
    get(hub, id) {
      const session = sessions.get(id)
      return session === undefined ? undefined : toMatter(session)
    },
    async describe(hub, id, m) {
      return {
        version: '1.0.0',
        reconcile: 'observe',
        fields: Object.fromEntries(Object.keys(m.status).map(k => [`status.${k}`, { type: 'any', access: 'r' }])),
    actions: {
          tail: {
            risk: 'R0', idempotent: true, allowedIn: ['ready'], returns: 'result', compensate: 'none',
            args: { limit: { type: 'int', default: 20 }, since: { type: 'int' } },
          },
          prompt: {
            risk: 'R2', idempotent: false, allowedIn: ['ready'], returns: 'result', compensate: 'none',
            args: {
              text: { type: 'string' },
              mentions: { type: 'array', description: "[{kind:'file',path}|{kind:'session',id,label?}] rendered as DSH mention text" },
              mode: { type: 'string', enum: ['queue', 'steer'] },
            },
          },
          mentions: {
            risk: 'R0', idempotent: true, allowedIn: ['*'], returns: 'result', compensate: 'none',
            description: 'Render mention text without sending: {mentions:[…]} → {text}',
          },
        },
        lifecycle: { states: ['ready'] },
        examples: [
          { verb: 'invoke', uri: m.uri, action: 'tail', args: { limit: 5 } },
          { verb: 'invoke', uri: m.uri, action: 'prompt', args: { text: 'Compare with', mentions: [{ kind: 'session', id: 'session-…', label: 'Earlier run' }] } },
        ],
      }
    },
    kindDescribe() {
        return {
        reconcile: 'observe',
        actions: {
          tail: { risk: 'R0', idempotent: true, returns: 'result', compensate: 'none' },
          create: { risk: 'R1', idempotent: false, returns: 'result', compensate: 'none' },
          prompt: { risk: 'R2', idempotent: false, returns: 'result', compensate: 'none' },
          mentions: { risk: 'R0', idempotent: true, returns: 'result', compensate: 'none' },
        },
        }
    },
        actions: {
      /** Create (or reuse a blank) session through the Host session controller. */
      async create(hub, m, args = {}) {
        const controller = controllerOf(ctx)
        if (controller === undefined) return fail('NOT_SUPPORTED', 'session controller is not mounted')
        const request = {}
        if (typeof args.cwd === 'string' && args.cwd.length > 0) request.cwd = args.cwd
        if (typeof args.workspaceId === 'string' && args.workspaceId.length > 0) request.workspaceId = args.workspaceId
        if (typeof args.sessionId === 'string' && args.sessionId.length > 0) request.sessionId = args.sessionId
        if (typeof args.agentPreset === 'string' && args.agentPreset.length > 0) request.agentPreset = args.agentPreset
        try {
          const value = await controller.create(request)
          return ok({ ...value, created: true }, { uri: value?.sessionId === undefined ? undefined : makeUri('session', value.sessionId) })
        } catch (error) {
          return fail('PRECONDITION_FAILED', String(error?.message ?? error), { retryable: true })
        }
      },
      /** Send one text prompt into a session and let its agent run a turn. */
      async prompt(hub, m, args = {}) {
        const controller = controllerOf(ctx)
        if (controller === undefined) return fail('NOT_SUPPORTED', 'session controller is not mounted')
        const text = composePromptText(typeof args.text === 'string' ? args.text : '', args.mentions)
        if (text.length === 0) return fail('INVALID_ARGUMENT', 'prompt requires non-empty text or mentions')
        const sessionId = typeof args.sessionId === 'string' && args.sessionId.length > 0 ? args.sessionId : m.id
        const mode = args.mode === 'steer' ? 'steer' : 'queue'
        try {
          // The Host controller signature takes a cancellation signal; a fresh
          // controller keeps this call independent of the caller's turn.
          const signal = new AbortController().signal
          const value = await controller.prompt({
            requestId: typeof args.requestId === 'string' && args.requestId.length > 0 ? args.requestId : randomUUID(),
            sessionId,
            mode,
            content: [{ type: 'text', text }],
          }, signal)
          return ok({ ...value, sessionId, mode }, { uri: makeUri('session', sessionId) })
        } catch (error) {
          return fail('PRECONDITION_FAILED', String(error?.message ?? error), { retryable: true })
        }
      },
      /** Render mention text only (no prompt), so callers can preview it. */
      async mentions(hub, m, args = {}) {
        const text = composePromptText('', args?.mentions)
        return ok({ text, mentions: (Array.isArray(args?.mentions) ? args.mentions : []).length }, { uri: m.uri })
      },
      async tail(hub, m, args, exec) {
        const session = sessions.get(m.id)
        if (session === undefined) return fail('NOT_FOUND', `session "${m.id}" is gone`)
        const limit = Math.max(1, Math.min(Number(args?.limit ?? 20), MAX_EVENTS))
        const since = Number(args?.since ?? Math.max(0, Number(session.seq ?? 0) - limit))
        let events
        try {
          events = session.snapshotEvents(since, Math.min(Number(session.seq ?? 0), since + limit))
        } catch {
          return fail('NOT_SUPPORTED', 'this session does not expose event snapshots')
        }
        const projected = events.map(e => ({
          seq: Number(e.seq),
          type: e.type,
          time: e.time,
          data: safeData(e.data),
        }))
        return ok({ events: projected, seq: Number(session.seq ?? 0) }, { uri: m.uri })
      },
    },
  }
}

function safeData(data) {
  if (data === null || typeof data !== 'object') return data
  const out = {}
  for (const [key, value] of Object.entries(data)) {
    if (key === 'message' && value && typeof value === 'object') {
      out[key] = { role: value.role, blocks: Array.isArray(value.content) ? value.content.length : 0 }
    } else if (key === 'content' && Array.isArray(value)) {
      out[key] = value.map(block => block?.type ?? typeof block)
    } else if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      out[key] = value
    }
  }
  return out
}

/** The Host session controller (remote-shared API service), when composed. */
function controllerOf(ctx) {
  const controller = ctx.get?.('sessionController')
  if (controller !== undefined && controller !== null && typeof controller.prompt === 'function') return controller
  const sessions = ctx.get?.('sessions')
  if (sessions !== undefined && sessions !== null && typeof sessions.prompt === 'function') return sessions
  return undefined
}
