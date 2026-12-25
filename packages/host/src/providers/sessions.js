/** Matter provider for DSH sessions: observation plus Host-side create/prompt. */

import { randomUUID } from 'node:crypto'

import { fail, makeUri, meta, ok } from '@ontos/core/core.js'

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

/** Persisted session listing is a storage read: cache it across sync polls. */
const PERSISTED_SESSION_TTL_MS = 30_000

/** The agent's live model selection, when the agent and its model service are present. */
function modelOf(agent) {
  try {
    const selection = agent?.model?.current?.()
    if (selection === undefined || selection === null) return undefined
    return {
      ...(selection.provider === undefined ? {} : { provider: selection.provider }),
      ...(selection.model === undefined ? {} : { model: selection.model }),
      ...(selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort }),
    }
  } catch { return undefined }
}

/** Committed context pressure from the token meter, when that service is mounted. */
function contextOf(tokenMeter, session) {
  try {
    const pressure = tokenMeter?.contextPressure?.(session)
    if (pressure === undefined || pressure === null) return undefined
    const tokens = Number(pressure.pressureTokens)
    const window = Number(pressure.contextWindow)
    return {
      ...Number.isFinite(tokens) ? { pressureTokens: tokens } : {},
      ...Number.isFinite(window) ? { contextWindow: window } : {},
      ...Number.isFinite(tokens) && Number.isFinite(window) && window > 0 ? { percent: Math.round((tokens / window) * 100) } : {},
    }
  } catch { return undefined }
}

/** The live agent's persisted goal phase, when goals and the agent are both present. */
function goalOf(goals, agent) {
  try {
    const view = goals?.get?.(agent)
    if (view === undefined || view === null) return undefined
    return {
      id: view.id,
      revision: view.revision,
      phase: view.phase,
      roundsStarted: view.roundsStarted,
      maxGoalRounds: view.maxGoalRounds,
    }
  } catch { return undefined }
}

/**
 * One session matter. The same shape serves a live session (full live detail:
 * seq, surface size, model, queue, context pressure, goal) and a persisted
 * session that is currently cold (header facts plus its archived/pinned state).
 * @param {string} id session id
 * @param {{header?: object, live?: boolean, formatStatus?: string, agent?: object,
 *   session?: object, archived?: boolean, pinned?: boolean, workspaceId?: string,
 *   title?: string, tokenMeter?: object, goals?: object}} input observed facts
 */
function toMatter(id, input = {}) {
  const session = input.session
  const live = session !== undefined && session.live !== false
  const header = input.header ?? session?.header ?? {}
  const seq = live ? Number(session.seq ?? 0) : undefined
  const visibleNodes = live ? session.surface?.nodes?.length ?? 0 : undefined
  const model = live ? modelOf(input.agent) : undefined
  const queue = live && input.agent !== undefined
    ? { nextTurn: input.agent.inbox?.nextTurn?.length ?? 0, nextStep: input.agent.inbox?.nextStep?.length ?? 0 }
    : undefined
  const context = live && input.tokenMeter !== undefined ? contextOf(input.tokenMeter, session) : undefined
  const goal = live && input.goals !== undefined ? goalOf(input.goals, input.agent) : undefined
  const archived = input.archived === true
  const pinned = input.pinned === true
  return {
    uri: makeUri('session', id),
    kind: 'dsh/session',
    id: String(id),
    label: typeof input.title === 'string' && input.title.length > 0 ? input.title : String(id),
    tags: ['dsh', 'session', live ? 'live' : 'persisted', ...archived ? ['archived'] : [], ...pinned ? ['pinned'] : []],
    traits: ['Describable'],
    spec: {},
    status: {
      live,
      archived,
      pinned,
      ...input.workspaceId === undefined ? {} : { workspaceId: input.workspaceId },
      ...input.title === undefined ? {} : { title: input.title },
      seq: seq ?? null,
      cwd: header.cwd,
      agentPreset: header.agentPreset,
      origin: header.origin,
      parentSession: header.parentSession,
      delegationDepth: header.delegationDepth,
      isSeeded: header.isSeeded,
      createdAt: header.createdAt,
      visibleNodes: visibleNodes ?? null,
      ...input.formatStatus === undefined ? {} : { formatStatus: input.formatStatus },
      ...model === undefined ? {} : { model },
      ...queue === undefined ? {} : { queue },
      ...context === undefined ? {} : { context },
      ...goal === undefined ? {} : { goal },
    },
    meta: meta('dsh-sessions', { version: 2, ...archived ? { lifecycle: 'retired' } : {} }),
    relations: [
      { role: 'belongs_to', uri: 'pm://dsh/hub/self' },
      ...header.parentSession === undefined ? [] : [{ role: 'depends_on', uri: makeUri('session', header.parentSession) }],
      ...input.workspaceId === undefined ? [] : [{ role: 'belongs_to', uri: makeUri('workspace', input.workspaceId) }],
    ],
  }
}

export function sessionsProvider(ctx) {
  const read = name => {
    try { return ctx.get?.(name) } catch { return undefined }
  }
  const sessions = read('sessions')
  if (sessions === undefined) return undefined
  const agents = read('agents')
  const projections = read('sessionProjections')
  const projectionCache = read('sessionProjectionCache')
  const query = read('sessionQuery')
  const tokenMeter = read('tokenMeter')
  const goals = read('goals')
  const commands = read('commands')
  const registry = read('workspaceRegistry')

  // A persisted listing is a storage read; the live session list is cheap.
  let persistedCache = { at: 0, records: [] }
  async function persisted() {
    if (query === undefined || typeof query.listSessions !== 'function') return []
    if (Date.now() - persistedCache.at < PERSISTED_SESSION_TTL_MS) return persistedCache.records
    try {
      const records = await query.listSessions()
      persistedCache = { at: Date.now(), records: Array.isArray(records) ? records : [] }
    } catch {
      // A storage fault must not erase the last readable listing.
      persistedCache = { at: Date.now(), records: persistedCache.records }
    }
    return persistedCache.records
  }

  /** Facts shared by every matter in one observation pass. */
  function environment() {
    let archived = new Set()
    let pinned = new Set()
    try { archived = new Set((registry?.archivedSessionIds ?? []).map(String)) } catch { /* registry optional */ }
    try { pinned = new Set((registry?.pinnedSessionIds ?? []).map(String)) } catch { /* registry optional */ }
    const workspaceByPath = new Map()
    try {
      for (const workspace of registry?.list?.() ?? []) workspaceByPath.set(String(workspace.path), String(workspace.id))
    } catch { /* registry optional */ }
    return { archived, pinned, workspaceByPath }
  }

  /** Latest log-backed title, from the live projection or the cold checkpoint. */
  function titleOf(header, session) {
    try {
      if (session !== undefined && projections !== undefined) {
        const title = projections.stateOf?.(session, 'title')
        if (typeof title === 'string' && title.length > 0) return title
      }
      if (projectionCache !== undefined) {
        const title = projectionCache.cachedSnapshot?.(header, ['title'])?.values?.title
        if (typeof title === 'string' && title.length > 0) return title
      }
    } catch { /* a title is a hint, never a failure */ }
    return undefined
  }

  /** One observed session, live when the registry still holds it. */
  function matterFor(id, observed, env) {
    const session = observed.session
    const header = observed.header ?? session?.header ?? {}
    const cwd = header.cwd === undefined ? undefined : String(header.cwd)
    return toMatter(String(id), {
      header,
      session,
      agent: session === undefined ? undefined : agents?.get?.(id),
      formatStatus: observed.record?.formatStatus,
      archived: env.archived.has(String(id)),
      pinned: env.pinned.has(String(id)),
      workspaceId: cwd === undefined ? undefined : env.workspaceByPath.get(cwd),
      title: titleOf(header, session),
      tokenMeter,
      goals,
    })
  }

  return {
    kind: 'session',
    title: 'DSH session',
    description: 'An event-sourced conversation session, live or persisted. Tail reads a bounded slice of its committed log; live sessions also expose model, queue, context pressure and goal.',
    traits: ['Describable'],
    actionSpecs: {
      tail: { risk: 'R0', idempotent: true, allowedIn: ['ready'], returns: 'result' },
      transcript: { risk: 'R0', idempotent: true, allowedIn: ['ready'], returns: 'result' },
      create: { risk: 'R1', idempotent: false, allowedIn: ['ready'], returns: 'result', compensate: 'none' },
      prompt: { risk: 'R2', idempotent: false, allowedIn: ['ready'], returns: 'result', compensate: 'none' },
      mentions: { risk: 'R0', idempotent: true, allowedIn: ['*'], returns: 'result', compensate: 'none' },
      events: { risk: 'R0', idempotent: true, allowedIn: ['*'], returns: 'result', compensate: 'none' },
      select_model: { risk: 'R1', idempotent: true, allowedIn: ['ready'], returns: 'result', compensate: 'none' },
      commands: { risk: 'R0', idempotent: true, allowedIn: ['*'], returns: 'result', compensate: 'none' },
      execute_command: { risk: 'R1', idempotent: false, allowedIn: ['*'], returns: 'result', compensate: 'none' },
    },
    /** Every session the Host knows: live first, then persisted-only ones. */
    async list() {
      const env = environment()
      const liveSessions = sessions.list()
      const liveById = new Map(liveSessions.map(item => [String(item.id), item]))
      const items = []
      const seen = new Set()
      for (const record of await persisted()) {
        const id = String(record?.header?.id ?? '')
        if (id === '' || seen.has(id)) continue
        seen.add(id)
        items.push(matterFor(id, { header: record.header, session: liveById.get(id), record }, env))
      }
      for (const session of liveSessions) {
        const id = String(session?.id ?? '')
        if (id === '' || seen.has(id)) continue
        seen.add(id)
        items.push(matterFor(id, { header: session.header, session }, env))
      }
      return items
    },
    async get(hub, id) {
      const env = environment()
      const session = sessions.get(String(id))
      if (session !== undefined) return matterFor(String(id), { header: session.header, session }, env)
      const record = (await persisted()).find(item => String(item?.header?.id ?? '') === String(id))
      return record === undefined ? undefined : matterFor(String(id), { header: record.header, record }, env)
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
          transcript: {
            risk: 'R0', idempotent: true, allowedIn: ['ready'], returns: 'result', compensate: 'none',
            args: {
              limit: { type: 'int', default: 40, description: 'Max renderable rows (1–120).' },
              before: { type: 'int', description: 'Return rows older than this event seq (pagination).' },
            },
            description: 'Read-only full transcript window (message text/reasoning, tool-call arguments and tool results) for the panel inspector; retired children are read from the persisted log.',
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
          events: {
            risk: 'R0', idempotent: true, allowedIn: ['*'], returns: 'result', compensate: 'none',
            args: { limit: { type: 'int', default: 100 } },
            description: 'Bridged Host events for this session, oldest first: what an in-flight conversation is doing (agent status, tool calls with duration, approvals, flushes)',
          },
          select_model: {
            risk: 'R1', idempotent: true, allowedIn: ['ready'], returns: 'result', compensate: { action: 'select_model' },
            args: { provider: { type: 'string', required: true }, model: { type: 'string', required: true }, reasoningEffort: { type: 'string' } },
            description: 'Switch this session to another routed model (see kind dsh/model for the catalog)',
          },
          commands: {
            risk: 'R0', idempotent: true, allowedIn: ['*'], returns: 'result', compensate: 'none',
            args: {},
            description: 'Effective slash-command descriptors for this session (live agent only), including scoped built-ins such as goal/plan/compact',
          },
          execute_command: {
            risk: 'R1', idempotent: false, allowedIn: ['*'], returns: 'result', compensate: 'none',
            args: { line: { type: 'string', required: true } },
            description: 'Execute one known slash command on this session without sending a prompt',
          },
        },
        lifecycle: { states: ['ready', 'retired'] },
        examples: [
          { verb: 'invoke', uri: m.uri, action: 'tail', args: { limit: 5 } },
          { verb: 'invoke', uri: m.uri, action: 'events', args: { limit: 50 } },
          { verb: 'invoke', uri: m.uri, action: 'select_model', args: { provider: 'deepseek-official', model: 'deepseek-chat' } },
          { verb: 'invoke', uri: m.uri, action: 'prompt', args: { text: 'Compare with', mentions: [{ kind: 'session', id: 'session-…', label: 'Earlier run' }] } },
        ],
      }
    },
    kindDescribe() {
        return {
        reconcile: 'observe',
        actions: {
          tail: { risk: 'R0', idempotent: true, returns: 'result', compensate: 'none' },
          transcript: { risk: 'R0', idempotent: true, returns: 'result', compensate: 'none' },
          create: { risk: 'R1', idempotent: false, returns: 'result', compensate: 'none' },
          prompt: { risk: 'R2', idempotent: false, returns: 'result', compensate: 'none' },
          mentions: { risk: 'R0', idempotent: true, returns: 'result', compensate: 'none' },
          events: { risk: 'R0', idempotent: true, returns: 'result', compensate: 'none' },
          select_model: { risk: 'R1', idempotent: true, returns: 'result', compensate: 'none' },
          commands: { risk: 'R0', idempotent: true, returns: 'result', compensate: 'none' },
          execute_command: { risk: 'R1', idempotent: false, returns: 'result', compensate: 'none' },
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
      /** Effective slash-command descriptors of this session's live agent. */
      async commands(hub, m, args = {}) {
        if (commands === undefined || typeof commands.list !== 'function') {
          return fail('NOT_SUPPORTED', 'the Host command registry is not mounted')
        }
        const id = String(m.id)
        const agent = agents?.get?.(id)
        if (agent === undefined) {
          // Scoped command layers need a live agent; report instead of guessing.
          return ok({ sessionId: id, live: false, descriptors: [] }, { uri: m.uri })
        }
        try {
          return ok({ sessionId: id, live: true, descriptors: commands.list(agent) }, { uri: m.uri })
        } catch (error) {
          return fail('INTERNAL', String(error?.message ?? error), { retryable: true })
        }
      },
      /** Execute one known slash command on this session (never sent to the model). */
      async execute_command(hub, m, args = {}) {
        if (commands === undefined || typeof commands.execute !== 'function') {
          return fail('NOT_SUPPORTED', 'the Host command registry is not mounted')
        }
        const line = typeof args?.line === 'string' ? args.line.trim() : ''
        if (line === '') return fail('INVALID_ARGUMENT', 'execute_command requires a non-empty line')
        const id = String(m.id)
        const agent = agents?.get?.(id)
        if (agent === undefined) return fail('PRECONDITION_FAILED', `session "${id}" has no live agent`)
        try {
          const controller = typeof AbortController === 'function' ? new AbortController() : undefined
          const settled = await commands.execute(agent, line, [], controller?.signal)
          if (settled === undefined) return fail('NOT_FOUND', `no known command in "${line}"`)
          return ok({ sessionId: id, ...settled }, { uri: m.uri })
        } catch (error) {
          return fail('INTERNAL', String(error?.message ?? error), { retryable: true, hint: 'The command handler rejected; nothing was sent to the model.' })
        }
      },
      /** Switch this session's routed model through the Host session controller. */
      async select_model(hub, m, args = {}) {
        const direct = ctx.get?.('sessionController')
        const sessionsService = ctx.get?.('sessions')
        const service = direct !== undefined && typeof direct.selectModel === 'function'
          ? direct
          : sessionsService !== undefined && typeof sessionsService.selectModel === 'function' ? sessionsService : undefined
        if (service === undefined) return fail('NOT_SUPPORTED', 'session model selection is not mounted')
        const provider = typeof args.provider === 'string' && args.provider.length > 0 ? args.provider : undefined
        const model = typeof args.model === 'string' && args.model.length > 0 ? args.model : undefined
        if (provider === undefined || model === undefined) {
          return fail('INVALID_ARGUMENT', 'select_model requires provider and model')
        }
        try {
          const value = await service.selectModel({
            sessionId: String(m.id),
            provider,
            model,
            ...typeof args.reasoningEffort === 'string' && args.reasoningEffort.length > 0 ? { reasoningEffort: args.reasoningEffort } : {},
          })
          return ok({ sessionId: String(m.id), selected: value?.selected ?? { provider, model } }, { uri: m.uri })
        } catch (error) {
          return fail('PRECONDITION_FAILED', String(error?.message ?? error), { retryable: true })
        }
      },
      /**
       * The live timeline of this session: bridged Host events whose facts name
       * the session (or its agent), oldest first. This is what the console
       * panel's waterfall draws; it answers "what is this conversation doing
       * right now" without reading the log.
       */
      async events(hub, m, args = {}) {
        const bridge = hub?.dshEvents
        if (bridge === undefined || !Array.isArray(bridge.buffer)) {
          return fail('NOT_SUPPORTED', 'the Host event bridge is not mounted')
        }
        const id = String(m.id)
        const limit = Math.max(1, Math.min(Number(args?.limit ?? 100), 200))
        const events = bridge.buffer
          .filter(matter => {
            const facts = matter?.status?.facts ?? {}
            return facts.sessionId === id || facts.agentId === id || facts.parentSessionId === id
          })
          .slice(-limit)
          .map(matter => {
            const status = matter.status
            return {
              seq: status.seq,
              name: status.name,
              at: status.at,
              facts: status.facts,
              ...status.phase === undefined ? {} : { phase: status.phase, startedAt: status.startedAt },
              ...status.durationMs === undefined ? {} : { durationMs: status.durationMs },
              ...status.ok === undefined ? {} : { ok: status.ok },
              ...status.error === undefined ? {} : { error: status.error },
            }
          })
        return ok({ sessionId: id, count: events.length, ring: bridge.buffer.length, events }, { uri: m.uri })
      },
      async tail(hub, m, args, exec) {
        const limit = Math.max(1, Math.min(Number(args?.limit ?? 20), MAX_EVENTS))
        const session = sessions.get(m.id)
        if (session !== undefined) {
          const since = Number(args?.since ?? Math.max(0, Number(session.seq ?? 0) - limit))
          let events
          try {
            events = session.snapshotEvents(since, Math.min(Number(session.seq ?? 0), since + limit))
          } catch {
            return fail('NOT_SUPPORTED', 'this session does not expose event snapshots')
          }
          return ok({ live: session.live !== false, events: projectEvents(events), seq: Number(session.seq ?? 0) }, { uri: m.uri })
        }
        // A cold session's log is read on demand; the tail window is still bounded.
        if (query === undefined || typeof query.readSession !== 'function') {
          return fail('NOT_FOUND', `session "${m.id}" is not live and no session query engine is mounted`)
        }
        try {
          const snapshot = await query.readSession(m.id)
          const events = Array.isArray(snapshot?.events) ? snapshot.events : []
          const seq = events.length === 0 ? 0 : Number(events.at(-1)?.seq ?? events.length - 1) + 1
          const since = Number(args?.since ?? Math.max(0, seq - limit))
          return ok({
            live: false,
            events: projectEvents(events.filter(event => Number(event?.seq ?? 0) >= since).slice(-limit)),
            seq,
          }, { uri: m.uri })
        } catch (error) {
          return fail('NOT_FOUND', `session "${m.id}" is not readable: ${String(error?.message ?? error)}`)
        }
      },

      /**
       * Read a bounded, read-only transcript window for the inspector drawer:
       * real message text/reasoning, tool-call arguments and tool results from
       * the live event log or (for retired children) the persisted log through
       * the session query engine. This is an owner/console read (R0) and is
       * deliberately separate from the redacted 2s lane snapshot.
       */
      async transcript(hub, m, args = {}) {
        const limit = Math.max(1, Math.min(Number(args?.limit ?? 40), MAX_TRANSCRIPT_ROWS))
        const before = Number.isFinite(Number(args?.before)) ? Math.max(0, Math.floor(Number(args.before))) : undefined
        const session = sessions.get(m.id)
        if (session !== undefined) {
          let end = Number(session.seq ?? 0)
          if (!Number.isFinite(end)) end = 0
          if (before !== undefined) end = Math.min(end, before)
          // Bounded backwards window: enough events to yield `limit` renderable
          // rows without replaying a whole long session on each poll.
          const since = Math.max(0, end - Math.max(80, limit * 8))
          let events
          try {
            events = session.snapshotEvents(since, end)
          } catch {
            return fail('NOT_SUPPORTED', 'this session does not expose event snapshots')
          }
          const window = transcriptRows(events, limit)
          return ok({
            live: session.live !== false,
            readOnly: session.live === false,
            seq: Number(session.seq ?? 0),
            ...window,
          }, { uri: m.uri })
        }
        if (query === undefined || typeof query.readSession !== 'function') {
          return fail('NOT_FOUND', `session "${m.id}" is not live and no session query engine is mounted`)
        }
        try {
          const snapshot = await query.readSession(m.id)
          const events = Array.isArray(snapshot?.events) ? snapshot.events : []
          const seq = events.length === 0 ? 0 : Number(events.at(-1)?.seq ?? events.length - 1) + 1
          const scoped = before === undefined
            ? events
            : events.filter(event => Number(event?.seq ?? 0) < before)
          const window = transcriptRows(scoped, limit)
          return ok({
            live: false,
            readOnly: true,
            seq,
            ...window,
          }, { uri: m.uri })
        } catch (error) {
          return fail('NOT_FOUND', `session "${m.id}" is not readable: ${String(error?.message ?? error)}`)
        }
      },
    },
  }
}

/** Bounded full-transcript rows for the inspector (read-only replay). */
const MAX_TRANSCRIPT_ROWS = 120
const MAX_TRANSCRIPT_TEXT = 12000

function transcriptTextOf(content) {
  if (!Array.isArray(content)) return { text: '', blocks: [] }
  const parts = []
  let truncated = false
  for (const block of content) {
    if (block === null || typeof block !== 'object') continue
    if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
    else if (block.type === 'image') parts.push('[image]')
  }
  let text = parts.join('\n').trim()
  if (text.length > MAX_TRANSCRIPT_TEXT) {
    text = `${text.slice(0, MAX_TRANSCRIPT_TEXT)}…`
    truncated = true
  }
  return { text, truncated }
}

/**
 * Normalize raw session events into renderable transcript rows. User and
 * assistant messages carry text/reasoning/tool calls; tool results carry their
 * bound output. `tool/call` is skipped when the assistant message already
 * exposed the same call, so the drawer never prints duplicates.
 */
function transcriptRows(events, limit) {
  const rows = []
  const seenCalls = new Set()
  for (const raw of Array.isArray(events) ? events : []) {
    const event = raw !== null && typeof raw === 'object' ? raw : {}
    const data = event.data !== null && typeof event.data === 'object' ? event.data : {}
    const time = Number.isFinite(Number(event.time)) ? Number(event.time) : null
    const turn = Number.isInteger(Number(data.turn)) ? Number(data.turn) : undefined
    const step = Number.isInteger(Number(data.step)) ? Number(data.step) : undefined
    const base = { seq: Number(event.seq), time, ...turn === undefined ? {} : { turn }, ...step === undefined ? {} : { step } }
    if (event.type === 'user/message') {
      const content = Array.isArray(data.content) ? data.content : data.message?.content
      const { text, truncated } = transcriptTextOf(content)
      if (text === '') continue
      rows.push({ ...base, type: 'user', text, ...truncated ? { truncated: true } : {} })
    } else if (event.type === 'assistant/message') {
      const message = data.message !== null && typeof data.message === 'object' ? data.message : {}
      const content = Array.isArray(message.content) ? message.content : []
      const textParts = []
      const reasoningParts = []
      const toolCalls = []
      for (const block of content) {
        if (block === null || typeof block !== 'object') continue
        if (block.type === 'text' && typeof block.text === 'string') textParts.push(block.text)
        else if (block.type === 'reasoning' && typeof block.text === 'string') reasoningParts.push(block.text)
        else if (block.type === 'tool-call') {
          const callId = typeof block.id === 'string' ? block.id : undefined
          if (callId !== undefined) seenCalls.add(callId)
          toolCalls.push({
            callId: callId ?? null,
            name: typeof block.name === 'string' ? block.name : 'tool',
            input: typeof block.arguments === 'string' ? block.arguments.slice(0, MAX_TRANSCRIPT_TEXT) : JSON.stringify(block.arguments ?? {}).slice(0, MAX_TRANSCRIPT_TEXT),
          })
        }
      }
      let text = textParts.join('\n').trim()
      let truncated = false
      if (text.length > MAX_TRANSCRIPT_TEXT) { text = `${text.slice(0, MAX_TRANSCRIPT_TEXT)}…`; truncated = true }
      let reasoning = reasoningParts.join('\n').trim()
      if (reasoning.length > MAX_TRANSCRIPT_TEXT) { reasoning = `${reasoning.slice(0, MAX_TRANSCRIPT_TEXT)}…`; truncated = true }
      const source = message.source !== null && typeof message.source === 'object' ? message.source : {}
      const usage = data.usage !== null && typeof data.usage === 'object' ? data.usage : undefined
      if (text === '' && reasoning === '' && toolCalls.length === 0) continue
      rows.push({
        ...base, type: 'assistant',
        ...text === '' ? {} : { text }, ...reasoning === '' ? {} : { reasoning },
        ...toolCalls.length === 0 ? {} : { toolCalls },
        ...typeof source.provider === 'string' ? { provider: source.provider } : {},
        ...typeof source.model === 'string' ? { model: source.model } : {},
        ...usage === undefined ? {} : {
          usage: {
            inputTokens: Number(usage.inputTokens) || 0,
            outputTokens: Number(usage.outputTokens) || 0,
            cacheReadTokens: Number(usage.cacheReadTokens) || 0,
            totalTokens: Number(usage.totalTokens) || 0,
          },
        },
        ...truncated ? { truncated: true } : {},
      })
    } else if (event.type === 'tool/call') {
      const callId = typeof data.callId === 'string' ? data.callId : undefined
      if (callId !== undefined && seenCalls.has(callId)) continue
      const name = typeof data.name === 'string' ? data.name : 'tool'
      const input = typeof data.arguments === 'string' ? data.arguments.slice(0, MAX_TRANSCRIPT_TEXT) : JSON.stringify(data.arguments ?? {}).slice(0, MAX_TRANSCRIPT_TEXT)
      rows.push({ ...base, type: 'tool-call', callId: callId ?? null, name, input })
    } else if (event.type === 'tool/result') {
      const message = data.message !== null && typeof data.message === 'object' ? data.message : {}
      const { text, truncated } = transcriptTextOf(message.content)
      if (text === '') continue
      rows.push({
        ...base, type: 'tool-result',
        callId: typeof message.toolCallId === 'string' ? message.toolCallId : null,
        isError: message.isError === true,
        text, ...truncated ? { truncated: true } : {},
      })
    }
  }
  rows.sort((left, right) => Number(left.seq ?? 0) - Number(right.seq ?? 0))
  const hasMore = rows.length > limit
  const visible = hasMore ? rows.slice(-limit) : rows
  return {
    rows: visible,
    hasMore,
    nextBefore: visible.length === 0 ? null : Number(visible[0].seq) || 0,
  }
}

/** Project stored events into the bounded, redacted window `tail` returns. */
function projectEvents(events) {
  return (Array.isArray(events) ? events : []).map(event => ({
    seq: Number(event?.seq),
    type: event?.type,
    time: event?.time,
    data: safeData(event?.data),
  }))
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
