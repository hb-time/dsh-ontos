// Offline tests for the PM HTTP/SSE projection.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'

import { createHttpProjection } from '../packages/host/src/http.js'

const results = []
function check(id, condition, detail = '') {
  results.push({ id, ok: Boolean(condition), detail })
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${id}${detail ? `  — ${detail}` : ''}`)
}

/** Fake Cordis web server capturing route registrations. */
function fakeServer() {
  const routes = new Map()
  return {
    routes,
    register(route) {
      if (routes.has(route.path)) throw new Error(`duplicate route ${route.path}`)
      routes.set(route.path, route)
      return () => routes.delete(route.path)
    },
  }
}

/** Fake hub with just what the projection reads. */
function fakeHub() {
  const events = []
  const hub = {
    revision: 7,
    bindingMode: 'real',
    store: { stats: () => ({ objects: 3, byKind: { 'dsh/tool': 2 }, byQuality: { good: 3 }, byLifecycle: { ready: 3 }, events: 9, oldestSeq: 0 }) },
    kinds: () => [{ kind: 'dsh/tool', title: 'DSH tool', writable: false, actions: ['invoke'] }],
    leases: { list: () => [{ id: 'lease-1', holder: 'ai:s1', expiresAt: '2026-01-01T00:00:00.000Z' }] },
    takeover: { list: () => [{ session: 's1', phase: 'working', message: 'busy', step: 1, of: 2 }] },
    telemetry: { snapshot: () => ({ lines: ['pm_calls_total{verb="list"} 2'], data: { calls: { list: 2 } } }) },
    emitHook: (event) => { events.push(event) },
    list: async function list(opts) {
      this.lastListOpts = opts
      return { ok: true, data: { items: [{ uri: 'pm://dsh/tool/bash', kind: 'dsh/tool', id: 'bash', label: 'bash', traits: [], lifecycle: 'ready', quality: 'good' }], total: 1 } }
    },
    _events: events,
  }
  return hub
}

function fakeResponse() {
  const chunks = []
  const emitter = new EventEmitter()
  const res = {
    statusCode: undefined,
    headers: undefined,
    ended: false,
    chunks,
    writeHead(status, headers) { res.statusCode = status; res.headers = headers; },
    write(text) { if (res.ended) throw new Error('write after end'); chunks.push(text); return true },
    end() { res.ended = true },
    on: emitter.on.bind(emitter),
    emit: emitter.emit.bind(emitter),
  }
  return res
}

function textOf(res) {
  return res.chunks.join('')
}

// ── mounting ────────────────────────────────────────────────────────────────
{
  const server = fakeServer()
  const hub = fakeHub()
  const ctx = { get: name => (name === 'webServer' ? server : undefined) }
  const projection = createHttpProjection(ctx, hub)
  check('H01', projection.mounted === true, `mounted=${projection.mounted}`)
  check('H02', server.routes.has('/pm/status') && server.routes.has('/pm/events') && server.routes.has('/pm/objects'),
    [...server.routes.keys()].join(','))
  check('H03', server.routes.get('/pm/status').kind === 'exact' && server.routes.get('/pm/events').handler !== undefined,
    'status is a resource route and events a handler route')

  // status payload
  const statusRes = await server.routes.get('/pm/status').resource(new Request('http://localhost/pm/status'))
  const status = await statusRes.json()
  check('H04', statusRes.status === 200 && status.ok === true && status.objects === 3 && status.binding === 'real',
    `objects=${status.objects} binding=${status.binding}`)
  check('H05', Array.isArray(status.kinds) && Array.isArray(status.leases) && status.takeovers[0].phase === 'working'
    && Array.isArray(status.telemetry.lines),
    `kinds=${status.kinds.length} takeovers=${status.takeovers.length}`)
  check('H06', statusRes.headers.get('cache-control') === 'no-store', 'status is not cached')

  // objects payload passes query params through
  const objectsRes = await server.routes.get('/pm/objects').resource(new Request('http://localhost/pm/objects?kind=dsh/tool&limit=2&view=full'))
  const objects = await objectsRes.json()
  check('H07', objects.ok === true && objects.items.length === 1 && hub.lastListOpts.kind === 'dsh/tool'
    && hub.lastListOpts.limit === 2 && hub.lastListOpts.view === 'full',
    `kind=${hub.lastListOpts.kind} limit=${hub.lastListOpts.limit} view=${hub.lastListOpts.view}`)
  const badObjects = await server.routes.get('/pm/objects').resource(new Request('http://localhost/pm/objects?limit=99999'))
  const clamped = await badObjects.json()
  check('H08', clamped.ok === true && hub.lastListOpts.limit === 500, `clamped limit=${hub.lastListOpts.limit}`)

  // SSE stream: connect, receive events, disconnect
  const req = Object.assign(new EventEmitter(), { method: 'GET' })
  const res = fakeResponse()
  server.routes.get('/pm/events').handler(req, res)
  check('H09', res.statusCode === 200 && String(res.headers['content-type']).includes('text/event-stream'),
    `status=${res.statusCode} type=${res.headers['content-type']}`)
  check('H10', textOf(res).includes(': connected'), 'initial comment frame')
  const before = hub._events.length
  hub.emitHook({ type: 'updated', uri: 'pm://dsh/tool/bash', seq: 10 })
  check('H11', textOf(res).includes('data: {"type":"updated"') && textOf(res).includes('"seq":10'),
    `events forwarded=${hub._events.length - before}`)
  check('H12', projection.clientCount() === 1, `clients=${projection.clientCount()}`)
  req.emit('close')
  check('H13', projection.clientCount() === 0 && res.ended === true, 'disconnect cleans up the stream')
  const chunksAfterClose = res.chunks.length
  hub.emitHook({ type: 'updated', uri: 'pm://dsh/tool/bash', seq: 11 })
  check('H14', res.chunks.length === chunksAfterClose, 'no frames after disconnect')

  // method rejection
  const postRes = fakeResponse()
  server.routes.get('/pm/events').handler(Object.assign(new EventEmitter(), { method: 'POST' }), postRes)
  check('H15', postRes.statusCode === 405 && postRes.headers.allow === 'GET, HEAD', `status=${postRes.statusCode}`)

  // HEAD ends without a body
  const headRes = fakeResponse()
  server.routes.get('/pm/events').handler(Object.assign(new EventEmitter(), { method: 'HEAD' }), headRes)
  check('H16', headRes.statusCode === 200 && headRes.ended === true && headRes.chunks.length === 0, 'HEAD ends with no body')

  // hook chaining: a previous bridge still runs
  const order = []
  const hub2 = fakeHub()
  hub2.emitHook = event => order.push(`prev:${event.type}`)
  const server2 = fakeServer()
  const projection2 = createHttpProjection({ get: name => (name === 'webServer' ? server2 : undefined) }, hub2)
  const res2 = fakeResponse()
  server2.routes.get('/pm/events').handler(Object.assign(new EventEmitter(), { method: 'GET' }), res2)
  hub2.emitHook({ type: 'created', uri: 'pm://dsh/tool/x', seq: 1 })
  check('H17', order.includes('prev:created') && textOf(res2).includes('"type":"created"'), 'previous hook is preserved')

  // dispose restores the hook and unregisters routes
  projection2.dispose()
  check('H18', server2.routes.size === 0 && projection2.clientCount() === 0, 'routes removed and streams closed')
  check('H19', hub2.emitHook !== undefined && (() => { const n = order.length; hub2.emitHook({ type: 'updated', seq: 2 }); return order.length === n + 1 })(),
    'previous hook restored after dispose')
  projection.dispose()
}

// ── no webserver ────────────────────────────────────────────────────────────
{
  const ctx = { get: () => undefined }
  const projection = createHttpProjection(ctx, fakeHub())
  check('H20', projection.mounted === false && projection.dispose instanceof Function, 'degrades without a web server')
}

const failed = results.filter(r => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} HTTP projection checks passed`)
if (failed.length > 0) {
  console.log('FAILED:', failed.map(r => r.id).join(', '))
  process.exitCode = 1
}
