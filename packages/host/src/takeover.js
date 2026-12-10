/**
 * ProgramMatter UI takeover / hand-back protocol (08 §8.4.2) for the DSH
 * projection.
 *
 * One registry instance keeps the takeover state machine of every session:
 *
 *     idle → takeover → working ⇄ awaiting → celebrate → standby → interrupted
 *
 * The registry is pure JavaScript and never touches the hub: it only emits
 * `programmatter/takeover` events through `ctx.emit` (silenced on failure) and
 * notifies `onChange` listeners. `takeoverProvider()` projects every live
 * takeover as a `dsh/takeover` Matter so the same state is reachable through
 * the constant PM verbs (`list` / `get` / `describe` / `invoke`).
 *
 * Legal transitions are exactly the ones declared in TAKEOVER_TRANSITIONS;
 * anything else returns PRECONDITION_FAILED with the current phase in
 * `details.phase`. TTL expiry is lazy: `sweep()` (also called by reads)
 * interrupts expired takeovers with reason `ttl-expired`.
 */

import { fail, makeUri, meta, ok, stripUndefined } from '@local/pm-core/core.js'

/** Event name emitted through `ctx.emit` for every takeover state change. */
export const TAKEOVER_EVENT = 'programmatter/takeover'

/** ProgramMatter kind of a live takeover (URI: `pm://dsh/takeover/<session>`). */
export const TAKEOVER_KIND = 'takeover'

/** Default lifetime of the transient `celebrate` phase ("✦ 叮!"), in ms. */
export const TAKEOVER_CELEBRATE_MS = 1500

/** Every phase of the takeover state machine (08 §8.4.2). */
export const TAKEOVER_PHASES = Object.freeze([
  'idle',
  'takeover',
  'working',
  'awaiting',
  'celebrate',
  'standby',
  'interrupted',
])

/** Phases in which a takeover record is live (everything except idle). */
export const TAKEOVER_ACTIVE_PHASES = Object.freeze(TAKEOVER_PHASES.filter(phase => phase !== 'idle'))

const TRANSITION_SOURCES = Object.freeze({
  begin: Object.freeze(['idle', 'interrupted']),
  progress: Object.freeze(['takeover', 'working', 'standby', 'celebrate']),
  requestApproval: Object.freeze(['working']),
  approve: Object.freeze(['awaiting']),
  reject: Object.freeze(['awaiting']),
  end: Object.freeze(['takeover', 'working', 'awaiting', 'celebrate', 'standby', 'interrupted']),
  interrupt: Object.freeze(['takeover', 'working', 'awaiting', 'standby', 'celebrate']),
})

const TRANSITION_TARGETS = Object.freeze({
  begin: 'takeover',
  progress: 'working',
  requestApproval: 'awaiting',
  approve: 'celebrate',
  reject: 'standby',
  end: 'celebrate',
  interrupt: 'interrupted',
})

/**
 * The phase transition table, e.g. `TAKEOVER_TRANSITIONS.end.from`. `to` is the
 * phase entered synchronously; `approve` and `end` enter `celebrate` first and
 * settle into `working` / `idle` when the transient celebration elapses.
 */
export const TAKEOVER_TRANSITIONS = Object.freeze(Object.fromEntries(
  Object.entries(TRANSITION_SOURCES).map(([action, from]) => [action, Object.freeze({
    from: Object.freeze([...from]),
    to: TRANSITION_TARGETS[action],
  })]),
))

const TTL_UNITS = Object.freeze({ ms: 1, s: 1000, m: 60_000, h: 3_600_000 })

/**
 * Parse a takeover TTL: `"30s"`, `"5m"`, `"1h"`, or a number of milliseconds.
 * Returns `undefined` for anything else (the caller turns that into
 * INVALID_ARGUMENT); unlike lease TTLs there is no silent default.
 */
export function parseTakeoverTtl(ttl) {
  if (typeof ttl === 'number') return Number.isFinite(ttl) && ttl > 0 ? Math.round(ttl) : undefined
  if (typeof ttl !== 'string') return undefined
  const match = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h)$/.exec(ttl.trim())
  if (match === null) return undefined
  const ms = Math.round(Number(match[1]) * TTL_UNITS[match[2]])
  return Number.isFinite(ms) && ms > 0 ? ms : undefined
}

function isObject(value) {
  return value !== null && typeof value === 'object'
}

function sessionOfExec(exec) {
  if (!isObject(exec)) return undefined
  return exec.session ?? exec.sessionId ?? exec.session_id ?? exec.agent?.session?.id
}

/**
 * Accept both `method(sessionId, args)` and the projection-friendly
 * `method(payload, exec)` shape used by MCP-style adapters.
 */
function callArguments(sessionIdOrArgs, argsOrExec) {
  if (isObject(sessionIdOrArgs)) {
    const payload = sessionIdOrArgs
    return {
      session: payload.session ?? payload.sessionId ?? payload.session_id ?? sessionOfExec(argsOrExec),
      args: payload,
      exec: argsOrExec,
    }
  }
  const args = isObject(argsOrExec) ? argsOrExec : {}
  return {
    session: sessionIdOrArgs ?? args.session ?? args.sessionId ?? sessionOfExec(argsOrExec),
    args,
    exec: isObject(argsOrExec) ? argsOrExec : undefined,
  }
}

/**
 * Create a takeover registry.
 *
 * @param {object} ctx        Hub context; only `ctx.emit(event, payload)` is used.
 * @param {object} [options]  `{ celebrateMs?: number, now?: () => number }`.
 */
export function createTakeoverRegistry(ctx = {}, options = {}) {
  const now = typeof options.now === 'function' ? options.now : () => Date.now()
  const celebrateMs = Number.isFinite(options.celebrateMs) && options.celebrateMs >= 0
    ? Math.round(options.celebrateMs)
    : TAKEOVER_CELEBRATE_MS

  /** @type {Map<string, object>} live records, keyed by session id (non-idle only). */
  const records = new Map()
  /** @type {Set<(payload: object) => void>} */
  const listeners = new Set()
  let counter = 0

  const iso = ms => new Date(ms).toISOString()

  function normalizeSession(sessionId) {
    if (sessionId === undefined || sessionId === null) return undefined
    const session = String(sessionId).trim()
    return session.length === 0 ? undefined : session
  }

  function allowedFor(action) {
    return TRANSITION_SOURCES[action] ?? []
  }

  function idleSnapshot(session) {
    return stripUndefined({ session, phase: 'idle' })
  }

  function snapshot(record) {
    return stripUndefined({
      session: record.session,
      id: record.id,
      phase: record.phase,
      scope: record.scope,
      ttl: record.ttl,
      title: record.title,
      message: record.message,
      agent: record.agent,
      mascot: record.mascot,
      step: record.step,
      of: record.of,
      plan: record.plan,
      leaseId: record.leaseId,
      createdAt: iso(record.createdAt),
      updatedAt: iso(record.updatedAt),
      expiresAt: iso(record.expiresAtMs),
      expiresAtMs: record.expiresAtMs,
      completion: record.completion,
      interruption: record.interruption,
    })
  }

  function payloadFor(record, previous, extras = {}) {
    return stripUndefined({
      kind: 'dsh/takeover',
      uri: makeUri(TAKEOVER_KIND, record.session),
      session: record.session,
      id: record.id,
      phase: record.phase,
      previous,
      at: iso(record.updatedAt),
      reason: extras.reason,
      scope: record.scope,
      title: record.title,
      message: record.message,
      agent: record.agent,
      step: record.step,
      of: record.of,
      plan: record.plan,
      leaseId: record.leaseId,
      expiresAt: iso(record.expiresAtMs),
      completion: record.completion,
      interruption: record.interruption,
    })
  }

  /** Fan out one state change. `ctx.emit` must never be able to break the machine. */
  function emitChange(payload) {
    try {
      if (typeof ctx?.emit === 'function') ctx.emit(TAKEOVER_EVENT, payload)
    } catch {
      // UI projection failure must not corrupt the takeover state.
    }
    for (const listener of [...listeners]) {
      try {
        listener(payload)
      } catch {
        // A broken subscriber must not break the state machine or other listeners.
      }
    }
  }

  function illegal(action, phase) {
    return fail('PRECONDITION_FAILED', `cannot ${action} while the takeover is "${phase}"`, {
      details: { phase, allowed: [...allowedFor(action)] },
    })
  }

  /** Resolve the record for an action, or an INVALID_ARGUMENT / PRECONDITION_FAILED result. */
  function requireRecord(action, sessionId) {
    const session = normalizeSession(sessionId)
    if (session === undefined) return { error: fail('INVALID_ARGUMENT', `${action} requires a session id`) }
    const record = records.get(session)
    const phase = record === undefined ? 'idle' : record.phase
    if (!allowedFor(action).includes(phase)) return { error: illegal(action, phase) }
    return { session, record }
  }

  function clearTransient(record) {
    if (record.transientTimer !== undefined) {
      try {
        clearTimeout(record.transientTimer)
      } catch {
        // Ignore: a timer we cannot clear is still guarded by the token check.
      }
      record.transientTimer = undefined
    }
    record.transientUntil = undefined
    record.transientTo = undefined
    record.transientToken = (record.transientToken ?? 0) + 1
  }

  function transition(record, phase, extras = {}) {
    const previous = record.phase
    record.phase = phase
    record.updatedAt = now()
    const payload = payloadFor(record, previous, extras)
    emitChange(payload)
    return payload
  }

  /**
   * Enter the transient `celebrate` phase; `next` is the phase it settles into
   * (`working` after an approval, `idle` after a takeover end).
   */
  function enterCelebrate(record, completion, next) {
    const previous = record.phase
    const at = now()
    clearTransient(record)
    record.phase = 'celebrate'
    record.updatedAt = at
    record.completion = { at: iso(at), ...completion }
    record.transientTo = next
    record.transientUntil = at + celebrateMs
    const payload = payloadFor(record, previous, { reason: 'celebrating' })
    emitChange(payload)
    scheduleTransient(record)
    return payload
  }

  function scheduleTransient(record) {
    if (!Number.isFinite(record.transientUntil)) return
    const token = record.transientToken
    const wait = Math.max(0, record.transientUntil - now())
    const timer = setTimeout(() => {
      record.transientTimer = undefined
      if (record.transientToken !== token || record.phase !== 'celebrate') return
      settleCelebration(record)
    }, wait)
    if (typeof timer.unref === 'function') timer.unref()
    record.transientTimer = timer
  }

  /** Settle a finished celebration: back to work, or away entirely (idle). */
  function settleCelebration(record) {
    const next = record.transientTo
    const previous = record.phase
    clearTransient(record)
    if (next === 'idle') {
      record.phase = 'idle'
      record.updatedAt = now()
      const payload = payloadFor(record, previous, { reason: 'celebrate-elapsed' })
      records.delete(record.session)
      emitChange(payload)
      return payload
    }
    record.completion = undefined
    return transition(record, next ?? 'standby', { reason: 'celebrate-elapsed' })
  }

  /**
   * Lazily expire TTLs and settle elapsed celebrations. Returns the emitted
   * change payloads (one per transitioned session).
   */
  function sweep(nowMs) {
    let at = nowMs === undefined ? now() : Number(nowMs)
    if (!Number.isFinite(at)) at = now()
    const changes = []
    for (const record of [...records.values()]) {
      if (record.phase === 'celebrate' && record.transientUntil !== undefined && record.transientUntil <= at) {
        changes.push(settleCelebration(record))
        continue
      }
      if (record.phase !== 'interrupted' && record.expiresAtMs <= at) {
        const previous = record.phase
        clearTransient(record)
        record.completion = undefined
        record.interruption = { reason: 'ttl-expired', at: iso(at) }
        record.phase = 'interrupted'
        record.updatedAt = at
        const payload = payloadFor(record, previous, { reason: 'ttl-expired' })
        changes.push(payload)
        emitChange(payload)
      }
    }
    return changes
  }

  // ── mutations ───────────────────────────────────────────────────────────

  /** Begin a takeover: idle|interrupted → takeover. Requires `scope` and `ttl`. */
  function begin(sessionIdOrArgs, argsOrExec) {
    const call = callArguments(sessionIdOrArgs, argsOrExec)
    const session = normalizeSession(call.session)
    if (session === undefined) return fail('INVALID_ARGUMENT', 'begin requires a session id')
    const scope = typeof call.args.scope === 'string' ? call.args.scope.trim() : ''
    if (scope.length === 0) return fail('INVALID_ARGUMENT', 'begin requires a non-empty scope')
    const ttlMs = parseTakeoverTtl(call.args.ttl)
    if (ttlMs === undefined) {
      return fail('INVALID_ARGUMENT', 'begin requires a ttl such as "30s", "5m", "1h" or a number of milliseconds')
    }

    sweep()
    const existing = records.get(session)
    if (existing !== undefined && !allowedFor('begin').includes(existing.phase)) {
      return illegal('begin', existing.phase)
    }
    const at = now()
    counter += 1
    const id = `takeover-${counter}`
    const record = {
      session,
      id,
      phase: 'takeover',
      scope,
      ttl: typeof call.args.ttl === 'number' ? call.args.ttl : String(call.args.ttl),
      ttlMs,
      title: typeof call.args.title === 'string' && call.args.title.trim().length > 0
        ? call.args.title.trim()
        : `takeover ${session}`,
      message: typeof call.args.message === 'string' ? call.args.message : undefined,
      agent: typeof call.args.agent === 'string' ? call.args.agent : undefined,
      mascot: call.args.mascot,
      step: undefined,
      of: undefined,
      plan: undefined,
      leaseId: id,
      createdAt: at,
      updatedAt: at,
      expiresAtMs: at + ttlMs,
      completion: undefined,
      interruption: undefined,
      transientUntil: undefined,
      transientTo: undefined,
      transientTimer: undefined,
      transientToken: 0,
    }
    records.set(session, record)
    emitChange(payloadFor(record, existing?.phase ?? 'idle', { reason: 'begin' }))
    return ok(snapshot(record))
  }

  /** Report progress: takeover|working|standby|celebrate → working. */
  function progress(sessionIdOrArgs, argsOrExec) {
    const call = callArguments(sessionIdOrArgs, argsOrExec)
    const required = requireRecord('progress', call.session)
    if (required.error !== undefined) return required.error
    const { record } = required
    const step = call.args.step
    const of = call.args.of
    if (step !== undefined && !Number.isFinite(Number(step))) return fail('INVALID_ARGUMENT', 'progress step must be a number')
    if (of !== undefined && !Number.isFinite(Number(of))) return fail('INVALID_ARGUMENT', 'progress of must be a number')
    if (typeof call.args.message === 'string' && call.args.message.length > 0) record.message = call.args.message
    if (step !== undefined) record.step = Number(step)
    if (of !== undefined) record.of = Number(of)
    record.updatedAt = now()
    if (record.phase === 'celebrate') {
      clearTransient(record)
      record.completion = undefined
    }
    transition(record, 'working', { reason: 'progress' })
    return ok(snapshot(record))
  }

  /** Ask the human to approve a plan: working → awaiting. */
  function requestApproval(sessionIdOrArgs, argsOrExec) {
    const call = callArguments(sessionIdOrArgs, argsOrExec)
    const required = requireRecord('requestApproval', call.session)
    if (required.error !== undefined) return required.error
    const { record } = required
    if (call.args.plan !== undefined) record.plan = call.args.plan
    transition(record, 'awaiting', { reason: 'request-approval' })
    return ok(snapshot(record))
  }

  /** Approve the pending plan: awaiting → celebrate → working. */
  function approve(sessionIdOrArgs, argsOrExec) {
    const call = callArguments(sessionIdOrArgs, argsOrExec)
    const required = requireRecord('approve', call.session)
    if (required.error !== undefined) return required.error
    const { record } = required
    const plan = record.plan
    record.plan = undefined
    enterCelebrate(record, { kind: 'approved', ok: true, plan }, 'working')
    return ok(snapshot(record))
  }

  /** Reject the pending plan: awaiting → standby. */
  function reject(sessionIdOrArgs, argsOrExec) {
    const call = callArguments(sessionIdOrArgs, argsOrExec)
    const required = requireRecord('reject', call.session)
    if (required.error !== undefined) return required.error
    const { record } = required
    record.plan = undefined
    transition(record, 'standby', { reason: 'rejected' })
    return ok(snapshot(record))
  }

  /** End the takeover: any live phase → celebrate → idle. */
  function end(sessionIdOrArgs, argsOrExec) {
    const call = callArguments(sessionIdOrArgs, argsOrExec)
    const required = requireRecord('end', call.session)
    if (required.error !== undefined) return required.error
    const { record } = required
    const plan = record.plan
    record.plan = undefined
    enterCelebrate(record, {
      kind: 'ended',
      ok: call.args.ok !== false,
      summary: typeof call.args.summary === 'string' ? call.args.summary : undefined,
      plan,
    }, 'idle')
    return ok(snapshot(record))
  }

  /** Take control back immediately (user "take back now" / E-stop): → interrupted. */
  function interrupt(sessionIdOrArgs, argsOrExec) {
    const call = callArguments(sessionIdOrArgs, argsOrExec)
    const required = requireRecord('interrupt', call.session)
    if (required.error !== undefined) return required.error
    const { record } = required
    const reason = typeof call.args.reason === 'string' && call.args.reason.trim().length > 0
      ? call.args.reason.trim()
      : 'interrupted'
    clearTransient(record)
    record.completion = undefined
    const at = now()
    record.interruption = { reason, at: iso(at) }
    transition(record, 'interrupted', { reason })
    return ok(snapshot(record))
  }

  // ── reads ───────────────────────────────────────────────────────────────

  /** Current snapshot for one session, or `{ session, phase: 'idle' }` when absent. */
  function get(sessionId) {
    const session = normalizeSession(isObject(sessionId) ? sessionId.session ?? sessionId.sessionId : sessionId)
    if (session === undefined) return idleSnapshot(undefined)
    sweep()
    const record = records.get(session)
    return record === undefined ? idleSnapshot(session) : snapshot(record)
  }

  /** Snapshots of every live (non-idle) takeover. */
  function list() {
    sweep()
    return [...records.values()].map(snapshot)
  }

  /** Subscribe to every state change; returns the detach function. */
  function onChange(listener) {
    if (typeof listener !== 'function') throw new TypeError('onChange requires a function')
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  /**
   * Spec `session_control` adapter (08 §8.4.2): dispatch `{ op, ... }` to the
   * matching registry method. The session is taken from the payload or `exec`.
   */
  function sessionControl(args = {}, exec = {}) {
    const payload = isObject(args) ? args : {}
    const op = String(payload.op ?? payload.action ?? '').trim()
    const session = payload.session ?? payload.sessionId ?? payload.session_id ?? sessionOfExec(exec)
    switch (op) {
      case 'takeover_begin':
      case 'begin':
        return begin(session, payload)
      case 'progress':
        return progress(session, payload)
      case 'request_approval':
      case 'requestApproval':
        return requestApproval(session, payload)
      case 'approve':
      case 'approval_approve':
        return approve(session, payload)
      case 'reject':
      case 'approval_reject':
        return reject(session, payload)
      case 'takeover_end':
      case 'end':
        return end(session, payload)
      case 'interrupt':
      case 'takeover_interrupt':
        return interrupt(session, payload)
      default:
        return fail('NOT_SUPPORTED', `unknown session_control op "${op}"`, {
          details: { available: ['takeover_begin', 'progress', 'request_approval', 'approve', 'reject', 'takeover_end', 'interrupt'] },
        })
    }
  }

  return {
    begin,
    progress,
    requestApproval,
    approve,
    reject,
    end,
    interrupt,
    get,
    list,
    sweep,
    onChange,
    sessionControl,
    /** Convenience: the phase of one session (`idle` when absent). */
    phaseOf(sessionId) {
      return get(sessionId).phase
    },
    /** Convenience: the Matter URI of one session. */
    uriFor(sessionId) {
      const session = normalizeSession(sessionId)
      return session === undefined ? undefined : makeUri(TAKEOVER_KIND, session)
    },
  }
}

// ── provider ──────────────────────────────────────────────────────────────

const ACTION_SPECS = Object.freeze({
  begin: Object.freeze({ risk: 'R1', idempotent: false, allowedIn: Object.freeze(['*']), returns: 'result', compensate: 'none' }),
  progress: Object.freeze({ risk: 'R0', idempotent: true, allowedIn: Object.freeze(['*']), returns: 'result', compensate: 'none' }),
  request_approval: Object.freeze({ risk: 'R1', idempotent: false, allowedIn: Object.freeze(['*']), returns: 'result', compensate: 'none' }),
  approve: Object.freeze({ risk: 'R1', idempotent: true, allowedIn: Object.freeze(['*']), returns: 'result', compensate: 'none' }),
  reject: Object.freeze({ risk: 'R1', idempotent: true, allowedIn: Object.freeze(['*']), returns: 'result', compensate: 'none' }),
  end: Object.freeze({ risk: 'R1', idempotent: true, allowedIn: Object.freeze(['*']), returns: 'result', compensate: 'none' }),
  interrupt: Object.freeze({ risk: 'R1', idempotent: false, allowedIn: Object.freeze(['*']), returns: 'result', compensate: 'none' }),
})

const ACTION_ARGS = Object.freeze({
  begin: Object.freeze({
    scope: Object.freeze({ type: 'string', required: true }),
    ttl: Object.freeze({ type: 'string', required: true }),
    title: Object.freeze({ type: 'string' }),
    message: Object.freeze({ type: 'string' }),
    agent: Object.freeze({ type: 'string' }),
    mascot: Object.freeze({ type: 'object' }),
  }),
  progress: Object.freeze({
    message: Object.freeze({ type: 'string' }),
    step: Object.freeze({ type: 'number' }),
    of: Object.freeze({ type: 'number' }),
  }),
  request_approval: Object.freeze({ plan: Object.freeze({ type: 'string' }) }),
  approve: Object.freeze({}),
  reject: Object.freeze({ reason: Object.freeze({ type: 'string' }) }),
  end: Object.freeze({ summary: Object.freeze({ type: 'string' }), ok: Object.freeze({ type: 'boolean' }) }),
  interrupt: Object.freeze({ reason: Object.freeze({ type: 'string' }) }),
})

function lifecycleOf(phase) {
  if (phase === 'interrupted') return 'error'
  if (phase === 'celebrate' || phase === 'standby') return 'ready'
  return 'busy'
}

/** Convert a registry result into a ProgramMatter envelope. */
function envelopeFrom(value, uri) {
  if (value === undefined || value === null) return fail('INTERNAL', 'the takeover registry returned nothing')
  if (value.ok !== true) {
    return fail(value.code ?? 'INTERNAL', value.message ?? 'the takeover action failed', {
      ...value.details === undefined ? {} : { details: value.details },
      ...value.hint === undefined ? {} : { hint: value.hint },
    })
  }
  return ok(value.data, { uri })
}

/**
 * Project a takeover registry as the `dsh/takeover` provider.
 *
 * @param {object} ctx      Hub context (unused directly; kept for the provider contract).
 * @param {object} registry Result of `createTakeoverRegistry`.
 */
export function takeoverProvider(ctx, registry) {
  if (registry === undefined || typeof registry.list !== 'function') {
    throw new TypeError('takeoverProvider requires a takeover registry')
  }

  function toMatter(snap) {
    const uri = makeUri(TAKEOVER_KIND, snap.session)
    return {
      uri,
      kind: 'dsh/takeover',
      id: snap.session,
      label: snap.title ?? `takeover ${snap.session}`,
      tags: ['dsh', 'takeover', String(snap.phase)],
      traits: ['Describable', 'Lifecycle'],
      spec: { scope: snap.scope },
      status: stripUndefined({
        phase: snap.phase,
        session: snap.session,
        scope: snap.scope,
        title: snap.title,
        message: snap.message,
        agent: snap.agent,
        step: snap.step,
        of: snap.of,
        plan: snap.plan,
        leaseId: snap.leaseId,
        expiresAt: snap.expiresAt,
        expiresAtMs: snap.expiresAtMs,
        createdAt: snap.createdAt,
        updatedAt: snap.updatedAt,
        completion: snap.completion,
        interruption: snap.interruption,
      }),
      meta: meta('takeover', { version: 1, lifecycle: lifecycleOf(snap.phase) }),
      relations: [{ role: 'belongs_to', uri: 'pm://dsh/hub/self' }],
    }
  }

  function matterFor(id) {
    const snap = registry.get(id)
    return snap.phase === 'idle' ? undefined : toMatter(snap)
  }

  const actions = {
    async begin(hub, matter, args) {
      return envelopeFrom(registry.begin(matter?.id ?? matter?.session, args ?? {}), matter?.uri)
    },
    async progress(hub, matter, args) {
      return envelopeFrom(registry.progress(matter?.id ?? matter?.session, args ?? {}), matter?.uri)
    },
    async request_approval(hub, matter, args) {
      return envelopeFrom(registry.requestApproval(matter?.id ?? matter?.session, args ?? {}), matter?.uri)
    },
    async approve(hub, matter, args) {
      return envelopeFrom(registry.approve(matter?.id ?? matter?.session, args ?? {}), matter?.uri)
    },
    async reject(hub, matter, args) {
      return envelopeFrom(registry.reject(matter?.id ?? matter?.session, args ?? {}), matter?.uri)
    },
    async end(hub, matter, args) {
      return envelopeFrom(registry.end(matter?.id ?? matter?.session, args ?? {}), matter?.uri)
    },
    async interrupt(hub, matter, args) {
      return envelopeFrom(registry.interrupt(matter?.id ?? matter?.session, args ?? {}), matter?.uri)
    },
  }

  const describeActions = Object.fromEntries(Object.keys(actions).map(name => [name, {
    ...ACTION_SPECS[name],
    args: ACTION_ARGS[name],
  }]))

  function kindDescribe() {
    return {
      reconcile: 'direct',
      actions: Object.fromEntries(Object.keys(actions).map(name => [name, { risk: ACTION_SPECS[name].risk }])),
    }
  }

  return {
    kind: TAKEOVER_KIND,
    title: 'AI takeover session',
    description: 'One live UI takeover per session: the mask, progress, approval gate and the human "take back now" affordance. begin acquires the scope lease, progress reports step N of M, request_approval waits for a human, end releases and celebrates, interrupt hands control back immediately.',
    traits: ['Describable', 'Lifecycle'],
    actionSpecs: ACTION_SPECS,
    /** Raw registry, so projections can drive the protocol without a Matter. */
    registry,
    sessionControl(args = {}, exec = {}) {
      return registry.sessionControl(args, exec)
    },
    list() {
      return registry.list().map(toMatter)
    },
    get(hub, id) {
      return matterFor(id)
    },
    async describe(hub, id) {
      const snap = registry.get(id)
      return {
        version: '1.0.0',
        reconcile: 'direct',
        fields: {
          'spec.scope': { type: 'string', access: 'r', description: 'URI prefix covered by the takeover lease' },
          'status.phase': { type: 'string', access: 'r', description: TAKEOVER_PHASES.join(' | ') },
          'status.leaseId': { type: 'string', access: 'r' },
          'status.expiresAt': { type: 'string', access: 'r', description: 'ISO time when the lease TTL expires' },
          'status.message': { type: 'string', access: 'r', description: 'Current human-facing status line' },
          'status.step': { type: 'number', access: 'r' },
          'status.of': { type: 'number', access: 'r' },
          'status.plan': { type: 'string', access: 'r', description: 'Plan URI awaiting human approval' },
          'status.completion': { type: 'object', access: 'r', description: 'Transient celebrate payload: { at, kind, ok, summary? }' },
          'status.interruption': { type: 'object', access: 'r', description: 'Why control was taken back: { at, reason }' },
        },
        actions: describeActions,
        lifecycle: { states: [...TAKEOVER_ACTIVE_PHASES] },
        stateMachine: {
          initial: 'idle',
          states: [...TAKEOVER_PHASES],
          transitions: Object.fromEntries(Object.entries(TAKEOVER_TRANSITIONS).map(([name, rule]) => [name, {
            from: [...rule.from],
            to: rule.to,
            ...name === 'approve' || name === 'end' ? { settlesTo: name === 'approve' ? 'working' : 'idle' } : {},
          }])),
        },
        examples: [
          { verb: 'invoke', uri: snap.phase === 'idle' ? 'pm://dsh/takeover/<session>' : makeUri(TAKEOVER_KIND, snap.session), action: 'begin', args: { scope: 'pm://eda/', ttl: '10m', title: 'Rebuild 3V3', agent: 'Antigravity' } },
          { verb: 'invoke', uri: 'pm://dsh/takeover/<session>', action: 'progress', args: { message: 'Rerouting 3V3', step: 3, of: 7 } },
          { verb: 'invoke', uri: 'pm://dsh/takeover/<session>', action: 'request_approval', args: { plan: 'pm://hub/plan/pl-3f2' } },
          { verb: 'invoke', uri: 'pm://dsh/takeover/<session>', action: 'end', args: { summary: 'Rebuilt 3V3', ok: true } },
        ],
      }
    },
    kindDescribe,
    actions,
  }
}
