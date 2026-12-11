// Offline tests for the observability object (`pm://dsh/monitor/self`), the
// scrape/probe HTTP endpoints and the correlation ids recorded on executions.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'

import { PmHub } from '../packages/core/src/runtime.js'
import { createPmTool } from '../packages/host/src/tool.js'
import { mountControlChannel } from '../packages/host/src/channel.js'
import { executeScript } from '../packages/host/src/console.js'
import { createHttpProjection } from '../packages/host/src/http.js'
import { createExecutionLog } from '../packages/host/src/executions.js'
import { monitorProvider } from '../packages/host/src/providers/monitor.js'
import { classifyExecutionFailures, deriveAlerts, monitorSnapshot } from '../packages/host/src/monitor.js'

const results = []
function check(id, condition, detail = '') {
  results.push({ id, ok: Boolean(condition), detail })
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${id}${detail ? `  — ${detail}` : ''}`)
}

function fakeHub(overrides = {}) {
  const executions = {
    stats: () => ({ count: 5, lastSeq: 5, bySource: { tool: 3, console: 2 } }),
    query: ({ limit = 40 } = {}) => [
      { id: 'exe-000004', ok: true, code: 'OK', verb: 'list', source: 'tool' },
    ].slice(0, limit),
  }
  return {
    store: {
      seq: 12,
      stats: () => ({ objects: 3, byKind: { 'dsh/ui': 3 }, byQuality: { good: 3 }, byLifecycle: { ready: 3 }, events: 12, oldestSeq: 0 }),
      eventsSince: () => ({
        resync: false,
        events: [
          { seq: 11, type: 'updated', uri: 'pm://dsh/ui/theme', kind: 'dsh/ui', time: 101, data: {} },
          { seq: 12, type: 'action_finished', uri: 'pm://dsh/ui/turn', kind: 'dsh/ui', time: 102, data: {} },
        ],
        nextSeq: 12,
      }),
    },
    telemetry: { snapshot: () => ({ lines: ['pm_calls_total{verb="list",code="OK"} 3'], data: { calls: [{ verb: 'list', code: 'OK', count: 3 }] } }) },
    leases: { list: () => [{ id: 'lease-1', scope: 'pm://dsh/ui', expiresAt: 1000 }] },
    executions,
    revision: 9,
    bindingMode: 'real',
    providers: new Map([['ui', {}]]),
    syncErrors: {},
    async sync() { return { ok: true } },
    kinds: () => ['dsh/ui'],
    ...overrides,
  }
}

// ── snapshot derivation ─────────────────────────────────────────────────────
const clean = monitorSnapshot(fakeHub())
check('M01', clean.health.ready === true && clean.health.live === true && clean.health.reasons.length === 0,
  JSON.stringify(clean.health.reasons))
check('M02', clean.metrics.telemetry?.calls?.[0]?.count === 3 && clean.metrics.prometheus.length === 1
  && clean.metrics.objects.objects === 3 && clean.metrics.executions.count === 5
  && clean.metrics.leases.active === 1 && clean.metrics.revision === 9 && clean.metrics.providers === 1,
  JSON.stringify({ leases: clean.metrics.leases.active, providers: clean.metrics.providers }))
check('M03', clean.events.length === 2 && clean.events[0].uri === 'pm://dsh/ui/theme' && clean.events[1].type === 'action_finished',
  clean.events.map(event => `${event.seq}:${event.type}`).join(','))

const broken = monitorSnapshot(fakeHub({
  syncErrors: { 'dsh/ui': { message: 'boom' } },
  store: { seq: 3, stats: () => ({ objects: 2, byKind: {}, byQuality: { bad: 1 }, byLifecycle: {}, events: 3, oldestSeq: 0 }), eventsSince: () => ({ events: [] }) },
  bindingMode: 'replay',
  providers: new Map(),
  executions: {
    stats: () => ({ count: 1, lastSeq: 1 }),
    query: () => [{ id: 'exe-000001', ok: false, code: 'INTERNAL', verb: 'invoke', source: 'tool' }],
  },
}))
check('M04', broken.health.ready === false && broken.health.reasons.some(reason => /sync error/i.test(reason))
  && broken.health.reasons.some(reason => /bad-quality/i.test(reason))
  && broken.health.reasons.some(reason => /no providers/i.test(reason)),
  broken.health.reasons.join(' | '))
check('M05', broken.alerts.some(alert => alert.code === 'PM_SYNC_ERROR')
  && broken.alerts.some(alert => alert.code === 'PM_QUALITY_BAD')
  && broken.alerts.some(alert => alert.code === 'PM_EXECUTION_FAILED')
  && broken.alerts.some(alert => alert.code === 'PM_BINDING_MODE' && alert.severity === 'info'),
  broken.alerts.map(alert => alert.code).join(','))
check('M06', deriveAlerts(fakeHub()).length === 0, 'a clean hub raises no alerts')

// Negative-path probes and policy refusals are normal operation, not incidents.
const refused = fakeHub({
  executions: {
    stats: () => ({ count: 4, lastSeq: 4 }),
    query: () => [
      { id: 'exe-000001', ok: false, code: 'NOT_FOUND', verb: 'get', uri: 'pm://dsh/tool/nope', source: 'tool' },
      { id: 'exe-000002', ok: false, code: 'NOT_SUPPORTED', verb: 'invoke', uri: 'pm://dsh/hub/self', action: 'explode', source: 'tool' },
      { id: 'exe-000003', ok: false, code: 'PERMISSION_DENIED', verb: 'invoke', source: 'tool' },
      { id: 'exe-000004', ok: true, code: 'OK', verb: 'list', source: 'tool' },
    ],
  },
})
check('M22', deriveAlerts(refused).some(alert => alert.code === 'PM_EXECUTION_FAILED') === false,
  `alerts=${deriveAlerts(refused).map(alert => alert.code).join(',')}`)
const mixed = fakeHub({
  executions: {
    stats: () => ({ count: 3, lastSeq: 3 }),
    query: () => [
      { id: 'exe-000001', ok: false, code: 'NOT_FOUND', verb: 'get', source: 'tool' },
      { id: 'exe-000002', ok: false, code: 'UNAVAILABLE', verb: 'invoke', source: 'tool' },
      { id: 'exe-000003', ok: false, code: 'INTERNAL', verb: 'invoke', source: 'tool' },
    ],
  },
})
const mixedAlert = deriveAlerts(mixed).find(alert => alert.code === 'PM_EXECUTION_FAILED')
check('M22b', mixedAlert !== undefined && /unexpected failed execution/.test(mixedAlert.message)
  && /UNAVAILABLE×1/.test(mixedAlert.message) && /INTERNAL×1/.test(mixedAlert.message)
  && /expected refusals ignored: NOT_FOUND×1/.test(mixedAlert.message)
  && /NOT_FOUND×1/.test(mixedAlert.message.split('expected refusals ignored')[0]) === false,
  mixedAlert?.message)
const split = classifyExecutionFailures([
  { ok: true, code: 'OK' },
  { ok: false, code: 'not_found' },
  { ok: false, code: 'TIMEOUT' },
])
check('M22c', split.faults.length === 1 && split.refusals.length === 1
  && split.faults[0].code === 'TIMEOUT' && split.refusals[0].code === 'not_found',
  JSON.stringify(split))

const inactiveBad = fakeHub({
  store: {
    seq: 3,
    all: () => [
      { uri: 'pm://dsh/plugin/x', meta: { quality: 'bad', lifecycle: 'ready' }, status: { enabled: false } },
      { uri: 'pm://dsh/ui/theme', meta: { quality: 'good', lifecycle: 'ready' }, status: {} },
    ],
    stats: () => ({ objects: 2, byKind: {}, byQuality: { bad: 1, good: 1 }, byLifecycle: { ready: 2 }, events: 3, oldestSeq: 0 }),
    eventsSince: () => ({ events: [] }),
  },
})
const inactiveSnapshot = monitorSnapshot(inactiveBad)
check('M06b', inactiveSnapshot.health.ready === true
  && !inactiveSnapshot.alerts.some(alert => alert.code === 'PM_QUALITY_BAD'),
  JSON.stringify(inactiveSnapshot.health.reasons))

const waiting = fakeHub({ approvals: { stats: () => ({ pending: 2, byKind: { tool: 1, question: 1 }, history: 1 }) } })
const waitingSnapshot = monitorSnapshot(waiting)
check('M06c', waitingSnapshot.metrics.approvals.pending === 2
  && waitingSnapshot.alerts.some(alert => alert.code === 'PM_APPROVAL_PENDING' && alert.severity === 'info')
  && waitingSnapshot.health.ready === true,
  'pending human decisions are surfaced as an informational alert, not a readiness failure')

// ── provider ────────────────────────────────────────────────────────────────
const provider = monitorProvider({ get: () => undefined })
const hub = fakeHub()
const list = provider.list(hub)
check('M07', list.length === 1 && list[0].uri === 'pm://dsh/monitor/self' && list[0].kind === 'dsh/monitor'
  && list[0].status.health.ready === true && list[0].relations[0].role === 'belongs_to',
  list[0].uri)
check('M08', provider.get(hub, 'self')?.id === 'self' && provider.get(hub, 'other') === undefined, 'single monitor object')
const described = await provider.describe(hub, 'self', list[0])
check('M09', described.fields['status.health'].access === 'r' && described.actions.refresh.risk === 'R1',
  JSON.stringify(Object.keys(described.actions)))
let synced = 0
const refreshHub = fakeHub({ async sync() { synced += 1; return { ok: true } } })
const refresh = await provider.actions.refresh(refreshHub)
check('M10', synced === 1 && refresh.ok === true && refresh.data.health.ready === true, `syncs=${synced}`)

// ── HTTP probe/metrics endpoints ────────────────────────────────────────────
const routes = new Map()
const server = { register(route) { routes.set(route.path, route); return () => routes.delete(route.path) } }
const httpHub = fakeHub({ controls: undefined, channel: undefined, takeover: undefined, registry: undefined, executions: { stats: () => ({ count: 2, lastSeq: 2 }), query: () => [] }, kinds: () => ['dsh/ui'] })
createHttpProjection({ get: () => server }, httpHub)
for (const path of ['/pm/monitor', '/pm/metrics', '/pm/healthz', '/pm/readyz']) {
  check('M11', routes.has(path), path)
}
const monitorResponse = await routes.get('/pm/monitor').resource(new Request('http://127.0.0.1:3080/pm/monitor'))
const monitorBody = await monitorResponse.json()
check('M12', monitorBody.ok === true && monitorBody.health.ready === true && Array.isArray(monitorBody.alerts)
  && Array.isArray(monitorBody.events) && monitorBody.metrics.executions.count === 2,
  JSON.stringify({ ready: monitorBody.health.ready, alerts: monitorBody.alerts.length }))
const metricsResponse = await routes.get('/pm/metrics').resource(new Request('http://127.0.0.1:3080/pm/metrics'))
const metricsText = await metricsResponse.text()
check('M13', metricsResponse.status === 200 && /text\/plain/.test(metricsResponse.headers.get('content-type') ?? '')
  && metricsText.includes('pm_calls_total') && metricsText.includes('pm_objects{kind="dsh/ui"} 3')
  && metricsText.includes('pm_objects_total 3'), metricsText.split('\n').slice(0, 2).join(' | '))
const healthz = await routes.get('/pm/healthz').resource(new Request('http://127.0.0.1:3080/pm/healthz'))
check('M14', healthz.status === 200 && (await healthz.json()).live === true, 'healthz is live')
const readyz = await routes.get('/pm/readyz').resource(new Request('http://127.0.0.1:3080/pm/readyz'))
const readyzBody = await readyz.json()
check('M15', readyz.status === 200 && readyzBody.ready === true && readyzBody.ok === true, JSON.stringify(readyzBody))
const notReadyHub = fakeHub({ syncErrors: { 'dsh/ui': 'boom' } })
const notReadyRoutes = new Map()
const notReadyServer = { register(route) { notReadyRoutes.set(route.path, route); return () => {} } }
createHttpProjection({ get: () => notReadyServer }, notReadyHub)
const notReady = await notReadyRoutes.get('/pm/readyz').resource(new Request('http://127.0.0.1:3080/pm/readyz'))
check('M16', notReady.status === 503 && (await notReady.json()).ready === false, 'readyz fails closed')

// ── correlation ids on executions ───────────────────────────────────────────
const ledger = createExecutionLog({ file: null })
ledger.record({ source: 'tool', verb: 'invoke', ok: true, callId: 'call-1', traceId: 'trace-1', requestId: 'req-1' })
const recorded = ledger.query({ limit: 1 })[0]
check('M17', recorded.callId === 'call-1' && recorded.traceId === 'trace-1' && recorded.requestId === 'req-1',
  JSON.stringify({ traceId: recorded.traceId, requestId: recorded.requestId, callId: recorded.callId }))

const toolHub = {
  executions: ledger,
  recordCall(verb, envelope, durationMs, detail) {
    ledger.record({ source: detail.source, verb, ...detail, ok: envelope?.ok !== false, code: envelope?.code, durationMs })
  },
  async list() { return { ok: true, code: 'OK', data: { items: [], total: 0 } } },
}
const tool = createPmTool({ get: () => undefined }, toolHub)
await tool.execute({ verb: 'list', traceId: 'trace-tool', requestId: 'req-tool' }, { actor: 'ai', callId: 'call-tool' })
const toolEntry = ledger.query({ limit: 1 })[0]
check('M18', toolEntry.traceId === 'trace-tool' && toolEntry.requestId === 'req-tool' && toolEntry.callId === 'call-tool',
  JSON.stringify({ traceId: toolEntry.traceId, requestId: toolEntry.requestId, callId: toolEntry.callId }))

const channelRoutes = new Map()
const channelServer = { register(route) { channelRoutes.set(route.path, route); return () => {} }, exact: new Map(), prefixes: new Map() }
const channelLedger = createExecutionLog({ file: null })
mountControlChannel(
  { get: name => (name === 'webServer' ? channelServer : name === 'connection' ? { admit: () => ({ peer: { principal: { kind: 'owner' } } }) } : undefined) },
  { revision: 1, executions: channelLedger, console: { execute: async () => ({ ok: true, text: '' }) }, controls: undefined, emitUiPending() {}, async get() { return { ok: true, data: {} } } },
)
const channelHandler = channelRoutes.get('/pm-rpc').handler
await new Promise(resolve => {
  const req = new EventEmitter()
  req.method = 'POST'
  req.url = '/pm-rpc/console/execute'
  const res = { writeHead() {}, end() { resolve() } }
  channelHandler(req, res)
  req.emit('data', Buffer.from(JSON.stringify({ script: 'status', traceId: 'trace-ui', requestId: 'req-ui' })))
  req.emit('end')
})
const channelEntry = channelLedger.query({ limit: 1 })[0]
check('M19', channelEntry.traceId === 'trace-ui' && channelEntry.requestId === 'req-ui',
  JSON.stringify({ traceId: channelEntry.traceId, requestId: channelEntry.requestId }))

// console scripts carry correlation ids into their ledger rows
const consoleLedger = createExecutionLog({ file: null })
await executeScript({ executions: consoleLedger }, 'status', { actor: 'human', traceId: 'trace-console' })
check('M20', consoleLedger.query({ limit: 1 })[0].traceId === 'trace-console', 'console records traceId')

const hubForRuntime = new PmHub({ get: () => undefined, effect: () => () => {} })
hubForRuntime.executions = createExecutionLog({ file: null })
hubForRuntime.recordCall('invoke', { ok: true, code: 'OK' }, 3, { source: 'tool', traceId: 'trace-runtime', callId: 'call-runtime' })
const runtimeEntry = hubForRuntime.executions.query({ limit: 1 })[0]
check('M21', runtimeEntry.traceId === 'trace-runtime' && runtimeEntry.callId === 'call-runtime', 'runtime forwards correlation ids')

// ── summary ─────────────────────────────────────────────────────────────────
const passed = results.filter(result => result.ok).length
assert.equal(passed, results.length, `${results.length - passed} monitor checks failed`)
console.log(`\n${passed}/${results.length} monitor checks passed`)
