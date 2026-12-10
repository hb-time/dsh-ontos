// Offline tests for the ProgramMatter telemetry facet (10 §10.3).
// Fake Cordis contexts only: no running Harness and no OTel SDK are required.
import assert from 'node:assert/strict'

import { createEventBridge, createTelemetry } from '../packages/host/src/telemetry.js'

let passed = 0
let failed = 0

async function check(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`PASS ${name}`)
  } catch (error) {
    failed += 1
    console.log(`FAIL ${name}: ${error?.message ?? error}`)
  }
}

function memoryCtx(emit = () => {}) {
  return { get: () => undefined, emit }
}

function fakeHub({ leases = [] } = {}) {
  return {
    metrics: { calls: {}, codes: {}, durations: {}, since: '0.0@test' },
    leases: { list: () => leases },
    store: {},
  }
}

await check('no otel service: reporterStatus() is memory and counting works', async () => {
  const ctx = memoryCtx()
  const hub = fakeHub()
  const telemetry = createTelemetry(ctx, hub)
  assert.equal(telemetry.reporterStatus(), 'memory')
  telemetry.record('list', { ok: true, code: 'OK' }, 10)
  telemetry.record('list', { ok: true, code: 'OK' }, 15)
  telemetry.record('get', { ok: false, code: 'NOT_FOUND' }, 5)
  telemetry.record('get', undefined, 2)
  const { data } = telemetry.snapshot()
  assert.deepEqual(data.calls, [
    { verb: 'get', code: 'INTERNAL', count: 1 },
    { verb: 'get', code: 'NOT_FOUND', count: 1 },
    { verb: 'list', code: 'OK', count: 2 },
  ])
  assert.deepEqual(data.callsByVerb, { get: 2, list: 2 })
  assert.deepEqual(data.codes, { INTERNAL: 1, NOT_FOUND: 1, OK: 2 })
  assert.equal(data.durations.list.count, 2)
  assert.equal(data.durations.list.totalMs, 25)
  assert.equal(data.durations.list.maxMs, 15)
  assert.equal(data.durations.list.avgMs, 12.5)
})

await check('snapshot lines carry the four spec metric families with correct values', async () => {
  const hub = fakeHub({ leases: [{}, {}] })
  const telemetry = createTelemetry(memoryCtx(), hub)
  telemetry.record('list', { ok: true, code: 'OK' }, 10)
  telemetry.record('list', { ok: true, code: 'OK' }, 15)
  telemetry.record('get', { ok: false, code: 'NOT_FOUND' }, 5)
  telemetry.event({ seq: 1, type: 'updated', uri: 'pm://dsh/thing/a', kind: 'thing' })
  telemetry.event({ seq: 2, type: 'updated', uri: 'pm://dsh/thing/a', kind: 'thing' })
  telemetry.event({ seq: 3, type: 'created', uri: 'pm://dsh/thing/b', kind: 'thing' })

  const snapshot = telemetry.snapshot()
  assert.ok(Array.isArray(snapshot.lines))
  assert.ok(snapshot.lines.includes('pm_calls_total{verb="list",code="OK"} 2'))
  assert.ok(snapshot.lines.includes('pm_calls_total{verb="get",code="NOT_FOUND"} 1'))
  assert.ok(snapshot.lines.includes('pm_call_duration_ms{verb="list"} 12.5'))
  assert.ok(snapshot.lines.includes('pm_call_duration_ms{verb="get"} 5'))
  assert.ok(snapshot.lines.includes('pm_events_total{type="updated"} 2'))
  assert.ok(snapshot.lines.includes('pm_events_total{type="created"} 1'))
  assert.ok(snapshot.lines.includes('pm_lease_active 2'))
  assert.equal(snapshot.lines.filter(line => line.startsWith('pm_lease_active ')).length, 1)
  assert.deepEqual(snapshot.data.events, { created: 1, updated: 2 })
  assert.equal(snapshot.data.eventsTotal, 3)
  assert.deepEqual(snapshot.data.leases, { active: 2 })
  assert.equal(snapshot.data.reporter, 'memory')
})

await check('snapshot tolerates a hub without leases and the local set does not touch hub.metrics', async () => {
  const hub = fakeHub()
  delete hub.leases
  const telemetry = createTelemetry(memoryCtx(), hub)
  telemetry.record('list', { ok: true, code: 'OK' }, 1)
  const snapshot = telemetry.snapshot()
  assert.ok(snapshot.lines.includes('pm_lease_active 0'))
  assert.deepEqual(hub.metrics.calls, {})
  assert.deepEqual(hub.metrics.codes, {})
  assert.deepEqual(hub.metrics.durations, {})
})

await check('flush() is idempotent without a reporter and never throws', async () => {
  const telemetry = createTelemetry(memoryCtx(), fakeHub())
  telemetry.record('list', { ok: true, code: 'OK' }, 1)
  const first = telemetry.flush()
  const second = telemetry.flush()
  assert.equal(first, second)
  await first
  await telemetry.flush()
  await telemetry.flush()
})

await check('createEventBridge forwards store events to ctx.emit and detaches', async () => {
  const seen = []
  const ctx = memoryCtx((name, payload) => seen.push([name, payload]))
  const hub = fakeHub()
  const bridge = createEventBridge(ctx, hub)
  assert.equal(typeof hub.emitHook, 'function')
  const event = { seq: 7, type: 'updated', uri: 'pm://dsh/thing/a', kind: 'thing', version: 2, at: '0.1@dsh', source: 'test' }
  hub.emitHook(event)
  assert.deepEqual(seen, [['programmatter/event', event]])
  bridge.detach()
  assert.equal(hub.emitHook, undefined)
})

await check('createEventBridge swallows a throwing ctx.emit', async () => {
  const hub = fakeHub()
  const ctx = { get: () => undefined, emit: () => { throw new Error('listener exploded') } }
  const bridge = createEventBridge(ctx, hub)
  assert.doesNotThrow(() => hub.emitHook({ seq: 1, type: 'created', uri: 'pm://dsh/thing/a', kind: 'thing' }))
  bridge.detach()
})

await check('otel reporter: emits pm.call and pm.<type> records, shutdown exactly once', async () => {
  const records = []
  const reporterOptions = []
  let shutdownCalls = 0
  const otel = {
    createEventReporter(options) {
      reporterOptions.push(options)
      return {
        emit(record) { records.push(record) },
        shutdown() { shutdownCalls += 1; return Promise.resolve() },
      }
    },
  }
  const ctx = { get: name => (name === 'otel' ? otel : undefined), emit: () => {} }
  const telemetry = createTelemetry(ctx, fakeHub())
  assert.equal(telemetry.reporterStatus(), 'otel')
  assert.equal(reporterOptions.length, 1)
  assert.equal(reporterOptions[0].scope.name, 'programmatter')

  telemetry.record('get', { ok: true, code: 'OK' }, 3)
  telemetry.event({ seq: 9, type: 'updated', uri: 'pm://dsh/thing/a', kind: 'thing' })
  assert.equal(records.length, 2)

  assert.equal(records[0].eventName, 'pm.call')
  assert.deepEqual(records[0].attributes, { verb: 'get', code: 'OK', ok: true, durationMs: 3 })
  assert.equal(typeof records[0].timestamp, 'number')
  assert.deepEqual(records[0].body, { verb: 'get', code: 'OK', ok: true, durationMs: 3 })

  assert.equal(records[1].eventName, 'pm.updated')
  assert.deepEqual(records[1].attributes, { uri: 'pm://dsh/thing/a', kind: 'thing', seq: 9 })

  assert.equal(shutdownCalls, 0)
  await telemetry.flush()
  await telemetry.flush()
  assert.equal(shutdownCalls, 1)

  // Disabled telemetry keeps counting locally but stops exporting.
  telemetry.enabled = false
  telemetry.record('list', { ok: true, code: 'OK' }, 1)
  assert.equal(records.length, 2)
  assert.equal(telemetry.snapshot().data.callsByVerb.list, 1)
  telemetry.enabled = true
})

await check('otel reporter failures degrade to memory and never throw', async () => {
  const brokenOtel = { createEventReporter() { throw new Error('no transport') } }
  const telemetry = createTelemetry({ get: () => brokenOtel, emit: () => {} }, fakeHub())
  assert.equal(telemetry.reporterStatus(), 'memory')
  assert.doesNotThrow(() => telemetry.record('list', { ok: true, code: 'OK' }, 1))
  assert.doesNotThrow(() => telemetry.event({ seq: 1, type: 'created' }))
  await telemetry.flush()

  const throwingGet = { get() { throw new Error('context disposed') }, emit: () => {} }
  const degraded = createTelemetry(throwingGet, fakeHub())
  assert.equal(degraded.reporterStatus(), 'memory')
  await degraded.flush()

  const noMatch = { get: () => ({}) }
  const noFactory = createTelemetry(noMatch, fakeHub())
  assert.equal(noFactory.reporterStatus(), 'memory')
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
