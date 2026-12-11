/**
 * DSH host event bridge (observability layer).
 *
 * The PM bus normally learns DSH state by re-listing provider snapshots on a
 * throttled sync. That observes *state* but misses *transient events* — a turn
 * that starts and stops between two syncs, a tool dispatch, a schedule change,
 * an archive request. This bridge subscribes to a curated set of Host events
 * and projects each one as a short-lived `dsh/event` Matter object, so the
 * event is pushed on the PM event stream (SSE), counted by telemetry and
 * listable through the constant verbs.
 *
 * Deliberately bounded and redacted:
 *   - a fixed ring buffer (default 200) keeps memory flat; evicted events are
 *     pruned from the store by the provider's `exact` reconciliation;
 *   - only identity/status facts are projected (ids, names, phases, reason
 *     kinds). Never prompt text, tool arguments, message bodies or secrets;
 *   - waterfall events are transparent: the listener records a `start`, calls
 *     `next()` exactly once and returns its outcome, then records an `end` with
 *     the measured duration. The bridge observes, it never decides. That pair
 *     is what the console panel's waterfall view draws.
 */

import { makeUri, meta } from '@local/pm-core/core.js'

/** Default ring capacity. */
export const DEFAULT_EVENT_CAPACITY = 200

/**
 * The curated bridge set: state transitions and lifecycle facts whose absence
 * cannot be recovered from snapshots. Streaming frames (`agent/assistant-stream`,
 * `llm/stream`) and raw `session/event` are excluded on purpose — they are high
 * rate and their durable content stays readable through `dsh/session tail`.
 */
export const BRIDGED_EVENT_NAMES = Object.freeze([
  'agent/created',
  'agent/disposed',
  'agent/status',
  'agent/error',
  'agent/turn-stopping',
  'session/created',
  'session/disposed',
  'session/flush',
  'tools/execute',
  'tools/change',
  'skills/change',
  'commands/change',
  'approval/request',
  'user-questions/request',
  'schedule/changed',
  'goal/changed',
  'workspace/session-archived',
  'workspace/session-unarchiving',
  'workspace/session-stop',
  'plugin-manager/changed',
  'settings/document-updated',
  'permission-presets/catalog-changed',
  'mcp-manager/status',
  'subagent/start',
  'subagent/end',
  'llm/models-updated',
  'web/providers-changed',
  'compaction/summary-error',
  'authorization/settled',
])

const MAX_TEXT = 160
const MAX_FACTS = 10

/** Truncate a projected string; identity facts stay useful but bounded. */
function clip(value) {
  const text = String(value)
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text
}

/** Copy a primitive fact, dropping objects, functions and arrays. */
function primitive(value) {
  if (typeof value === 'string') return clip(value)
  if (typeof value === 'number' || typeof value === 'boolean') return value
  return undefined
}

/**
 * Collect identity facts from one payload. Only whitelisted keys are read and
 * only primitives are copied, so a payload carrying agents, sessions or error
 * objects cannot leak their contents.
 */
function collectFacts(value, facts) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return
  for (const key of ['id', 'sessionId', 'agentId', 'callId', 'name', 'toolName', 'status', 'state', 'phase', 'action', 'kind', 'provider', 'ns', 'revision', 'turn', 'step', 'source', 'event', 'plugin', 'workspaceId', 'parentSessionId', 'subagentId', 'runId', 'label', 'role', 'ok', 'code']) {
    if (facts.size >= MAX_FACTS) return
    const copied = primitive(value[key])
    if (copied !== undefined && !facts.has(key)) facts.set(key, copied)
  }
}

/** Deep identity pointers every event may carry: the agent and its session. */
function collectPointers(value, facts) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return
  const agent = value.agent
  if (agent !== undefined && agent !== null && typeof agent === 'object') {
    if (typeof agent.id === 'string' && !facts.has('agentId')) facts.set('agentId', clip(agent.id))
    const session = agent.session
    if (session !== undefined && session !== null && typeof session === 'object' && typeof session.id === 'string' && !facts.has('sessionId')) {
      facts.set('sessionId', clip(session.id))
    }
  }
  const session = value.session
  if (session !== undefined && session !== null && typeof session === 'object' && typeof session.id === 'string' && !facts.has('sessionId')) {
    facts.set('sessionId', clip(session.id))
  }
  const call = value.call
  if (call !== undefined && call !== null && typeof call === 'object') {
    if (typeof call.name === 'string' && !facts.has('toolName')) facts.set('toolName', clip(call.name))
    if (typeof call.id === 'string' && !facts.has('callId')) facts.set('callId', clip(call.id))
    if (typeof call.sessionId === 'string' && !facts.has('sessionId')) facts.set('sessionId', clip(call.sessionId))
  }
}

/**
 * Project one Host event's arguments into the small fact bag kept on the Matter
 * object. Name-specific shapes come first; the generic collector fills the rest.
 * @param {string} name event name
 * @param {unknown[]} args arguments as the Host dispatched them
 */
export function summarizeEvent(name, args) {
  const facts = new Map()
  const first = args.length > 0 ? args[0] : undefined
  const second = args.length > 1 ? args[1] : undefined
  if (typeof first === 'string') facts.set('subject', clip(first))
  else if (typeof first === 'number') facts.set('value', first)
  collectPointers(first, facts)
  collectFacts(first, facts)

  switch (name) {
    case 'agent/status': {
      const payload = first
      const status = primitive(payload?.status)
      if (status !== undefined) facts.set('status', status)
      break
    }
    case 'settings/document-updated': {
      const ns = primitive(first)
      if (ns !== undefined) facts.set('ns', ns)
      const revision = primitive(second)
      if (revision !== undefined) facts.set('revision', revision)
      break
    }
    case 'mcp-manager/status': {
      const server = primitive(first)
      if (server !== undefined) facts.set('name', server)
      const state = primitive(second?.state)
      if (state !== undefined) facts.set('state', state)
      break
    }
    case 'llm/models-updated': {
      const provider = primitive(first)
      if (provider !== undefined) facts.set('provider', provider)
      break
    }
    case 'subagent/start':
    case 'subagent/end': {
      const info = first
      collectFacts(info, facts)
      const subagentId = primitive(info?.id ?? info?.runId)
      if (subagentId !== undefined) facts.set('subagentId', subagentId)
      break
    }
    case 'workspace/session-archived':
    case 'workspace/session-unarchiving':
    case 'workspace/session-stop': {
      const sessionId = primitive(first?.sessionId)
      if (sessionId !== undefined) facts.set('sessionId', sessionId)
      break
    }
    case 'approval/request':
    case 'user-questions/request': {
      const request = first
      const kind = primitive(request?.kind)
      if (kind !== undefined) facts.set('kind', kind)
      const tool = primitive(request?.toolName ?? request?.tool)
      if (tool !== undefined) facts.set('toolName', tool)
      break
    }
    case 'tools/execute': {
      const execution = first
      const tool = primitive(execution?.toolName ?? execution?.name ?? execution?.tool?.name)
      if (tool !== undefined) facts.set('toolName', tool)
      break
    }
    case 'plugin-manager/changed': {
      const change = first
      const plugin = primitive(change?.name ?? change?.bundle ?? change?.id)
      if (plugin !== undefined) facts.set('plugin', plugin)
      const action = primitive(change?.action ?? change?.kind)
      if (action !== undefined) facts.set('action', action)
      break
    }
    case 'authorization/settled': {
      // Credential identity only: the settlement itself stays off the bus.
      const key = first
      if (typeof key === 'string') facts.set('credential', clip(key))
      else if (key !== undefined && key !== null && typeof key === 'object') {
        const ref = primitive(key.id ?? key.name ?? key.key)
        if (ref !== undefined) facts.set('credential', ref)
      }
      break
    }
    default:
      break
  }

  return Object.fromEntries(facts)
}

/**
 * Create the bridge. `onRecord` runs for every projected event; the host wires
 * it to `hub.store.upsert` so the event is pushed immediately, before the next
 * provider sync could observe it.
 *
 * @param {object} ctx Cordis-like context; `ctx.on` is required for bridging
 * @param {{capacity?: number, onRecord?: (matter: object) => void}} [options]
 */
export function createDshEventBridge(ctx, options = {}) {
  const capacity = Math.max(4, Math.min(Number.isFinite(options.capacity) ? Number(options.capacity) : DEFAULT_EVENT_CAPACITY, 2000))
  const onRecord = typeof options.onRecord === 'function' ? options.onRecord : undefined
  const buffer = []
  const counts = new Map()
  const disposers = []
  let seq = 0
  let total = 0
  let dropped = 0

  const project = (name, args, extra = {}, at = Date.now()) => {
    seq += 1
    return {
      uri: makeUri('event', `e-${String(seq).padStart(6, '0')}`),
      kind: 'dsh/event',
      id: `e-${String(seq).padStart(6, '0')}`,
      label: name,
      tags: ['dsh', 'event', name],
      traits: ['Describable'],
      spec: {},
      status: { name, seq, at, facts: summarizeEvent(name, args), ...extra },
      meta: meta('dsh-events', { version: 1 }),
      relations: [{ role: 'belongs_to', uri: 'pm://dsh/hub/self' }],
    }
  }

  const record = (name, args, extra = {}) => {
    total += 1
    counts.set(name, (counts.get(name) ?? 0) + 1)
    const matter = project(name, args, extra)
    buffer.push(matter)
    while (buffer.length > capacity) {
      buffer.shift()
      dropped += 1
    }
    try { onRecord?.(matter) } catch { /* a listener never breaks the bridge */ }
    return matter
  }

  /**
   * Observe one dispatched event. A trailing function is the waterfall `next`:
   * it must be invoked exactly once and its outcome returned, otherwise the
   * bridge would swallow a Host decision (tools/execute returning undefined
   * breaks the whole tool pipeline). Those events are recorded twice — a
   * `start` before and an `end` with the measured duration after — so the
   * console panel can draw in-flight calls and their latency.
   */
  const observe = (name, args) => {
    const next = typeof args.at(-1) === 'function' ? args.at(-1) : undefined
    const payload = next === undefined ? args : args.slice(0, -1)
    if (next === undefined) {
      record(name, payload)
      return undefined
    }
    const startedAt = Date.now()
    record(name, payload, { phase: 'start', startedAt })
    const settle = (ok, error) => {
      record(name, payload, {
        phase: 'end',
        startedAt,
        durationMs: Date.now() - startedAt,
        ok,
        ...error === undefined ? {} : { error: clip(String(error?.message ?? error)) },
      })
    }
    let outcome
    try {
      outcome = next()
    } catch (error) {
      settle(false, error)
      throw error
    }
    if (outcome !== null && typeof outcome === 'object' && typeof outcome.then === 'function') {
      return outcome.then(
        value => { settle(true); return value },
        error => { settle(false, error); throw error },
      )
    }
    settle(true)
    return outcome
  }

  for (const name of BRIDGED_EVENT_NAMES) {
    try {
      const dispose = ctx?.on?.(name, (...args) => observe(name, args))
      if (typeof dispose === 'function') disposers.push(dispose)
    } catch { /* an unmounted event name is simply not bridged */ }
  }

  return {
    buffer,
    record,
    /** Names the bridge subscribes to (fixed at construction). */
    names: BRIDGED_EVENT_NAMES,
    /** Project one event without recording it (tests and diagnostics). */
    project,
    counts: () => Object.fromEntries([...counts.entries()].sort(([a], [b]) => (a < b ? -1 : 1))),
    stats() {
      return {
        bridged: disposers.length,
        total,
        dropped,
        capacity,
        size: buffer.length,
        byName: Object.fromEntries([...counts.entries()].sort(([a], [b]) => (a < b ? -1 : 1))),
      }
    },
    dispose() {
      for (const dispose of disposers.splice(0).reverse()) {
        try { dispose() } catch { /* teardown is best effort */ }
      }
      buffer.length = 0
    },
  }
}

/** `dsh/event` — the bounded, redacted ring of bridged Host events. */
export function eventsProvider(ctx, bridge) {
  return {
    kind: 'event',
    title: 'DSH host event',
    description: 'One bridged DeepSeek Harness host event (agent/session/tool/schedule/workspace/plugin lifecycle and state changes). Read-only ring buffer ordered oldest to newest; the same events are pushed onto the PM event stream as they occur.',
    traits: ['Describable'],
    exact: true,
    actionSpecs: {},
    list() {
      return [...bridge.buffer]
    },
    get(hub, id) {
      return bridge.buffer.find(matter => matter.id === String(id))
    },
    async describe(hub, id, matter) {
      return {
        version: '1.0.0',
        reconcile: 'observe',
        fields: {
          'status.name': { type: 'string', access: 'r', description: 'Host event name (e.g. agent/status)' },
          'status.seq': { type: 'int', access: 'r', description: 'Bridge sequence, monotonic for the process lifetime' },
          'status.at': { type: 'int', access: 'r', description: 'Unix epoch milliseconds when the bridge observed the event' },
          'status.facts': { type: 'object', access: 'r', description: 'Redacted identity facts; never prompt text, tool arguments or secrets' },
        },
        actions: {},
        lifecycle: { states: ['ready'] },
        examples: [{ verb: 'list', kind: 'dsh/event', view: 'status' }],
      }
    },
    kindDescribe() {
      return { reconcile: 'observe', actions: {} }
    },
  }
}
