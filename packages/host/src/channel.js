/**
 * Authenticated Host channel for the Web client panel.
 *
 * DSH's Web server owns the Host/Origin fence and browser authentication: a
 * route registered with `auth: 'required'` is admitted by the server's
 * `webserver/authorize` policy (the client-connection plugin verifies the
 * signed session cookie) and receives the admitted Peer as its third handler
 * argument. We register one prefix route on the Web server, then route
 * mutations through the same `PmHub` verbs the `pm` tool uses, so the policy
 * layer (risk matrix, budgets, interlocks, approvals) stays in the path.
 *
 * No Harness package is imported: `webServer` is a Cordis service resolved
 * from the plugin context.
 */

import { consoleHelp } from './console.js'

const CHANNEL = '/pm-rpc'
const ALLOWED_VERBS = new Set(['get', 'list', 'describe', 'create', 'update', 'delete', 'invoke'])
// High-frequency panel polling is not an execution; recording it would flood the
// ledger. Mutations (update/action/report-free verbs) and scripts are recorded.
const LEDGER_SKIP = new Set(['controls', 'executions', 'web/status', 'control/report'])
// A panel that polls the bus through `pm/verb` is reading, not executing: only
// its write verbs reach the ledger.
const READ_VERBS = new Set(['get', 'list', 'describe'])

function envelopeFailure(code, message, details) {
  return {
    ok: false,
    error: {
      code,
      message,
      ...details === undefined ? {} : { details },
    },
  }
}

function asRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {}
}

function clampLimit(value) {
  const number = Number(value)
  if (!Number.isFinite(number)) return 50
  return Math.max(1, Math.min(Math.trunc(number), 500))
}

/**
 * Mount the control channel on the Host.
 * @returns {{mounted: boolean, channel: string, handle: Function, dispatch: Function, dispose: Function}}
 */
export function mountControlChannel(ctx, hub, options = {}) {
  // `ctx.get` bypasses the Cordis inject requirement, so a plugin can discover
  // optional services without hard-failing on a composition that lacks them.
  const server = ctx.get?.('webServer')
  // Optional legacy admission service. Current DSH servers authenticate the
  // route themselves; an explicit service is still honoured by the handler so
  // fake servers and older hosts keep exercising `admit` semantics.
  const connection = ctx.get?.('connection')
  const legacyAdmission = connection !== undefined && connection !== null && typeof connection.admit === 'function'
  const channel = (options.channel ?? CHANNEL).replace(/\/$/, '')
  const disabled = { mounted: false, channel, handle: undefined, dispatch: undefined, dispose() {} }
  if (server === undefined || server === null || typeof server.register !== 'function') return disabled

  const emitPending = (id) => { try { hub.emitUiPending?.(id) } catch { /* notifications are best effort */ } }

  const dispatchInner = async (endpoint, payload, signal, peer) => {
    // Authenticated is not the same as owner: DSH creates owner Peers for the
    // browser and non-owner Peers for API cookies. Mutations are owner-only.
    if (peer?.principal?.kind !== 'owner') return envelopeFailure('pm/forbidden', 'owner access required')
    if (signal?.aborted === true) return envelopeFailure('pm/cancelled', 'request cancelled')
    const input = asRecord(payload)
    const exec = {
      actor: input.actor === 'local-operator' ? 'local-operator' : 'human',
      // The owner Peer is a person at the authenticated browser: this is the one
      // surface allowed to grant authority (approve a tool call, answer as the user).
      humanVerified: true,
      source: 'ui',
      ...signal === undefined ? {} : { signal },
      ...input.session === undefined ? {} : { session: String(input.session) },
    }

    try {
      switch (endpoint) {
        case 'web/status':
          return { ok: true, value: await hub.http?.status?.() ?? { ok: true, revision: hub.revision } }
        case 'controls': {
          if (hub.controls === undefined) return envelopeFailure('pm/not-supported', 'no control registry')
          hub.controls.touchClient()
          const since = Number(input.since ?? 0)
          return {
            ok: true,
            value: {
              controls: hub.controls.list().map(record => ({
                id: record.id,
                widget: record.widget,
                traits: record.traits,
                spec: record.spec,
                status: record.status,
                generation: record.generation,
                observedGeneration: record.observedGeneration,
                risk: record.risk,
              })),
              pending: hub.controls.pendingForClient(since),
              actions: hub.controls.actionsForClient(),
            },
          }
        }
        case 'control/update': {
          if (hub.controls === undefined) return envelopeFailure('pm/not-supported', 'no control registry')
          if (typeof input.id !== 'string') return envelopeFailure('pm/invalid-argument', 'id is required')
          const outcome = hub.controls.update(input.id, asRecord(input.spec), exec)
          if (outcome.ok === true) {
            emitPending(input.id)
            await hub.sync?.({}, { force: true })
          }
          return { ok: true, value: outcome }
        }
        case 'control/action': {
          if (hub.controls === undefined) return envelopeFailure('pm/not-supported', 'no control registry')
          if (typeof input.id !== 'string') return envelopeFailure('pm/invalid-argument', 'id is required')
          if (typeof input.action !== 'string') return envelopeFailure('pm/invalid-argument', 'action is required')
          const outcome = hub.controls.queueAction(input.id, input.action, asRecord(input.args), exec)
          if (outcome.ok === true) {
            emitPending(input.id)
            await hub.sync?.({}, { force: true })
          }
          return { ok: true, value: outcome }
        }
        case 'control/report': {
          if (hub.controls === undefined) return envelopeFailure('pm/not-supported', 'no control registry')
          if (typeof input.id !== 'string') return envelopeFailure('pm/invalid-argument', 'id is required')
          if (typeof input.actionKey === 'string' && input.actionKey.length > 0) {
            hub.controls.settleAction(input.actionKey)
          }
          const outcome = hub.controls.report(input.id, asRecord(input.status), input.appliedRevision)
          if (outcome.ok === true) await hub.sync?.({}, { force: true })
          return { ok: true, value: outcome }
        }
        case 'executions': {
          if (hub.executions === undefined) return envelopeFailure('pm/not-supported', 'no execution ledger')
          const limit = Number.isFinite(Number(input.limit)) ? Math.max(1, Math.min(Number(input.limit), 500)) : 50
          const items = hub.executions.query({
            limit,
            ...typeof input.source === 'string' ? { source: input.source } : {},
            ...typeof input.verb === 'string' ? { verb: input.verb } : {},
            ...input.ok === undefined ? {} : { ok: input.ok === true },
            ...(Number.isFinite(Number(input.since)) ? { since: Number(input.since) } : {}),
          }).map(entry => ({
            id: entry.id,
            seq: entry.seq,
            at: entry.at,
            source: entry.source,
            verb: entry.verb,
            uri: entry.uri,
            action: entry.action,
            ok: entry.ok,
            code: entry.code,
            durationMs: entry.durationMs,
            traceId: entry.traceId,
            requestId: entry.requestId,
            callId: entry.callId,
          }))
          return { ok: true, value: { items, stats: hub.executions.stats() } }
        }
        case 'console/commands': {
          return { ok: true, value: { commands: consoleHelp(), actor: exec.actor } }
        }
        case 'console/execute': {
          if (hub.console === undefined || typeof hub.console.execute !== 'function') {
            return envelopeFailure('pm/not-supported', 'console projection is not mounted')
          }
          if (typeof input.script !== 'string' || input.script.trim().length === 0) {
            return envelopeFailure('pm/invalid-argument', 'script is required')
          }
          const outcome = await hub.console.execute(input.script, {
            actor: exec.actor,
            // The owner Peer is authenticated: scripts run by the operator may
            // grant authority, exactly like the loopback console.
            humanVerified: exec.humanVerified === true,
            ...exec.session === undefined ? {} : { sessionId: exec.session },
            ...input.dryRun === true ? { dryRun: true } : {},
          })
          return { ok: true, value: outcome }
        }
        case 'pm/verb': {
          const verb = input.verb
          if (typeof verb !== 'string' || !ALLOWED_VERBS.has(verb)) {
            return envelopeFailure('pm/invalid-argument', `verb must be one of ${[...ALLOWED_VERBS].join(', ')}`)
          }
          const args = asRecord(input.args)
          let outcome
          switch (verb) {
            case 'get':
              outcome = await hub.get(input.uri, { view: args.view ?? input.view ?? 'full' })
              break
            case 'list':
              outcome = await hub.list({
                kind: args.kind ?? input.kind,
                trait: args.trait ?? input.trait,
                view: args.view ?? input.view ?? 'brief',
                limit: clampLimit(args.limit ?? input.limit),
              })
              break
            case 'describe':
              outcome = await hub.describe(args.uri ?? input.uri)
              break
            case 'create':
              outcome = await hub.create(args.kind ?? input.kind, asRecord(args.spec ?? input.spec), exec)
              break
            case 'update':
              outcome = await hub.update(args.uri ?? input.uri, asRecord(args.spec ?? input.spec), exec)
              break
            case 'delete':
              outcome = await hub.delete(args.uri ?? input.uri, exec)
              break
            case 'invoke':
              outcome = await hub.invoke(args.uri ?? input.uri, args.action ?? input.action, asRecord(args.args ?? input.args), exec)
              break
            default:
              outcome = envelopeFailure('pm/invalid-argument', `unsupported verb ${verb}`)
          }
          // A PM envelope is a value: the transport itself succeeded.
          return { ok: true, value: outcome }
        }
        default:
          return envelopeFailure('pm/unknown-endpoint', `unknown endpoint ${endpoint}`)
      }
    } catch (error) {
      return envelopeFailure('pm/internal', String(error?.message ?? error))
    }
  }

  const handler = async (req, res, peer) => {
    if (req.method !== 'POST') {
      res.writeHead(405, { allow: 'POST', 'cache-control': 'no-store' })
      res.end()
      return
    }
    let admittedPeer = peer
    // Current DSH servers admit the route themselves (`auth: 'required'`) and
    // pass the Peer in. Only fall back to a legacy admission service when no
    // Peer was supplied by the Web server; older hosts use that path.
    if ((admittedPeer === undefined || admittedPeer === null) && legacyAdmission) {
      let admission
      try {
        admission = connection.admit(req)
      } catch (error) {
        res.writeHead(500, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(envelopeFailure('pm/internal', String(error?.message ?? error))))
        return
      }
      if (admission === undefined || admission === null || admission.rejection !== undefined) {
        const status = admission?.rejection ?? 401
        res.writeHead(status, { 'cache-control': 'no-store' })
        res.end(status === 401 ? 'unauthorized' : 'forbidden')
        return
      }
      admittedPeer = admission.peer
    } else if (admittedPeer === undefined || admittedPeer === null) {
      // A handler route with `auth: 'required'` normally receives a Peer. Reply
      // 401 for direct/unit calls that bypassed the Web server's admission.
      res.writeHead(401, { 'cache-control': 'no-store' })
      res.end('unauthorized')
      return
    }
    let text = ''
    try {
      text = await readBody(req)
    } catch {
      res.writeHead(413, { 'cache-control': 'no-store' })
      res.end()
      return
    }
    let body = {}
    if (text.length > 0) {
      try { body = JSON.parse(text) } catch {
        res.writeHead(400, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(envelopeFailure('pm/invalid-argument', 'body must be JSON')))
        return
      }
    }
    let endpoint = ''
    try {
      const url = new URL(req.url ?? '/', 'http://x')
      endpoint = decodeURIComponent(url.pathname.slice(channel.length).replace(/^\//, ''))
    } catch { endpoint = '' }
    if (endpoint === '' && typeof body.endpoint === 'string') endpoint = body.endpoint
    const payload = body.payload === undefined ? body : body.payload
    const result = await dispatch(endpoint, payload, undefined, admittedPeer)
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(JSON.stringify(result))
  }

  let dispose
  try {
    dispose = server.register({ kind: 'prefix', path: channel, auth: 'required', handler })
  } catch (error) {
    // A stale registration from an aborted activation can own the path.
    try {
      for (const table of [server.exact, server.prefixes]) {
        if (table !== null && typeof table === 'object' && typeof table.delete === 'function') table.delete(channel)
      }
      dispose = server.register({ kind: 'prefix', path: channel, auth: 'required', handler })
    } catch {
      return disabled
    }
  }

  /** Time and record one channel call, then hand back the operator envelope. */
  const dispatch = async (endpoint, payload, signal, peer) => {
    const startedAt = Date.now()
    const input = asRecord(payload)
    const record = LEDGER_SKIP.has(String(endpoint)) === false
      && !(String(endpoint) === 'pm/verb' && READ_VERBS.has(String(input.verb)))
    let outcome
    try {
      outcome = await dispatchInner(endpoint, payload, signal, peer)
    } catch (error) {
      if (record) {
        try {
          hub.executions?.record?.({
            source: 'ui', verb: String(endpoint), actor: asRecord(payload).actor ?? 'human',
            ok: false, code: 'INTERNAL', durationMs: Date.now() - startedAt,
          })
        } catch { /* ledger must never break the channel */ }
      }
      throw error
    }
    if (record) try {
      // A `pm/verb` write is recorded under its real verb and target.
      const nested = String(endpoint) === 'pm/verb' ? asRecord(input.args) : {}
      const uri = input.uri ?? nested.uri
      const action = input.action ?? nested.action
      hub.executions?.record?.({
        source: 'ui',
        verb: String(endpoint) === 'pm/verb' ? String(input.verb) : String(endpoint),
        ...uri === undefined ? {} : { uri: String(uri) },
        ...action === undefined ? {} : { action: String(action) },
        ...typeof input.script === 'string' ? { detail: input.script } : {},
        actor: input.actor ?? 'human',
        ...typeof input.session === 'string' ? { session: input.session } : {},
        ...typeof input.traceId === 'string' ? { traceId: input.traceId } : {},
        ...typeof input.requestId === 'string' ? { requestId: input.requestId } : {},
        ok: outcome?.ok !== false,
        code: outcome?.ok === false ? outcome?.error?.code : 'OK',
        durationMs: Date.now() - startedAt,
      })
    } catch { /* ledger must never break the channel */ }
    return outcome
  }

  return {
    mounted: true,
    channel,
    handler,
    dispatch,
    dispose() { try { dispose?.() } catch { /* teardown only */ } },
  }
}

export { CHANNEL }

/** Read a request body with a hard cap, for real and mock requests alike. */
function readBody(req, limit = 256 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    const push = chunk => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
      size += buffer.length
      if (size > limit) { cleanup(); reject(new Error('body too large')); return }
      chunks.push(buffer)
    }
    const cleanup = () => {
      try { req.off?.('data', push) } catch { /* ignore */ }
      try { req.off?.('end', finish) } catch { /* ignore */ }
    }
    const finish = () => { cleanup(); resolve(Buffer.concat(chunks).toString('utf8')) }
    try {
      req.on('data', push)
      req.on('end', finish)
      req.on('error', error => { cleanup(); reject(error) })
    } catch (error) {
      reject(error)
    }
  })
}
