// Offline tests for the durable execution ledger: recorder, runtime/tool/channel
// instrumentation, Matter provider, console `history` command, panel channel and
// the read-only /pm/executions HTTP projection.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { PmHub } from '../packages/core/src/runtime.js'
import { createPmTool } from '../packages/host/src/tool.js'
import { mountControlChannel } from '../packages/host/src/channel.js'
import { executeScript } from '../packages/host/src/console.js'
import { createHttpProjection } from '../packages/host/src/http.js'
import { createMcpProjection } from '../packages/host/src/mcp.js'
import { createExecutionLog } from '../packages/host/src/executions.js'
import { executionsProvider } from '../packages/host/src/providers/executions.js'

const results = []
function check(id, condition, detail = '') {
  results.push({ id, ok: Boolean(condition), detail })
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${id}${detail ? `  — ${detail}` : ''}`)
}

const dir = mkdtempSync(join(tmpdir(), 'pm-executions-'))
const file = join(dir, 'executions.jsonl')
const ledger = createExecutionLog({ file, limit: 50, rotateBytes: 4096 })
ledger.hydrate()

// ── recorder ────────────────────────────────────────────────────────────────
const first = ledger.record({ source: 'tool', verb: 'list', actor: 'ai', ok: true, code: 'OK', durationMs: 7 })
const second = ledger.record({ source: 'console', verb: 'status', actor: 'human', ok: true, durationMs: 3 })
const third = ledger.record({ source: 'ui', verb: 'control/update', uri: 'pm://dsh/ui/theme', actor: 'human', ok: false, code: 'APPROVAL_REQUIRED', durationMs: 12 })

check('E01', first.seq === 1 && first.id === 'exe-000001' && first.ok === true && first.code === 'OK',
  `${first.id} ${first.source}/${first.verb}`)
check('E02', /^\d{4}-\d{2}-\d{2}T/.test(first.at) && typeof first.ms === 'number', first.at)
check('E03', ledger.get(first.id)?.verb === 'list' && ledger.get('missing') === undefined, 'lookup by id')

const newest = ledger.query({ limit: 2 })
check('E04', newest.length === 2 && newest[0].id === third.id && newest[1].id === second.id, newest.map(entry => entry.id).join(','))
check('E05', ledger.query({ source: 'console' }).length === 1 && ledger.query({ source: 'console' })[0].verb === 'status', 'source filter')
check('E06', ledger.query({ ok: false }).length === 1 && ledger.query({ ok: false })[0].code === 'APPROVAL_REQUIRED', 'ok filter')
check('E07', ledger.query({ uriPrefix: 'pm://dsh/ui/' }).length === 1, 'uri prefix filter')
check('E08', ledger.query({ verb: 'status', source: 'console' }).length === 1 && ledger.query({ verb: 'nope' }).length === 0, 'verb filter')

const stats = ledger.stats()
check('E09', stats.count === 3 && stats.lastSeq === 3 && stats.bySource.console === 1 && stats.byCode.OK === 2,
  JSON.stringify(stats.bySource))

await ledger.settled()
const persisted = readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line))
check('E10', persisted.length === 3 && persisted[2].id === third.id && persisted[2].code === 'APPROVAL_REQUIRED', `${persisted.length} lines`)

const reloaded = createExecutionLog({ file, limit: 50 })
const hydrated = reloaded.hydrate()
check('E11', hydrated === 3 && reloaded.stats().lastSeq === 3 && reloaded.query({ limit: 1 })[0].id === third.id,
  `hydrated=${hydrated}`)

const bounded = createExecutionLog({ file: null, limit: 16 })
for (let index = 0; index < 20; index += 1) bounded.record({ source: 'tool', verb: 'get' })
check('E12', bounded.stats().count === 16 && bounded.stats().lastSeq === 20, `count=${bounded.stats().count} seq=${bounded.stats().lastSeq}`)

const clearTarget = createExecutionLog({ file: null })
clearTarget.record({ source: 'tool', verb: 'list' })
check('E13', clearTarget.clear().cleared === 1 && clearTarget.stats().count === 0, 'clear empties the ring')

// a clear after hydration must not resurrect entries (regression for the async race)
const clearRace = createExecutionLog({ file: join(dir, 'race.jsonl'), limit: 20 })
clearRace.record({ source: 'tool', verb: 'list' })
await clearRace.settled()
const raceReload = createExecutionLog({ file: join(dir, 'race.jsonl'), limit: 20 })
const raceCount = raceReload.hydrate()
raceReload.clear()
await raceReload.settled()
check('E14b', raceCount === 1 && raceReload.stats().count === 0 && readFileSync(join(dir, 'race.jsonl'), 'utf8') === '',
  'clear after hydrate leaves no resurrected entries')

// rotation keeps the previous file as .1
const rotated = createExecutionLog({ file: join(dir, 'rotate.jsonl'), limit: 20, rotateBytes: 200 })
for (let index = 0; index < 12; index += 1) rotated.record({ source: 'tool', verb: 'list', detail: 'x'.repeat(40) })
await rotated.settled()
check('E14', (() => { try { return readFileSync(join(dir, 'rotate.jsonl.1'), 'utf8').length > 0 } catch { return false } })(), 'rotated file exists')

// ── runtime integration ─────────────────────────────────────────────────────
const hub = new PmHub({ get: () => undefined, effect: () => () => {} })
hub.executions = createExecutionLog({ file: null })
hub.recordCall('list', { ok: true, code: 'OK' }, 5, { source: 'tool', uri: 'pm://dsh/ui/theme', actor: 'ai' })
hub.recordCall('update', { ok: false, code: 'PRECONDITION_FAILED' }, 9, { source: 'ui', actor: 'human' })
const runtimeEntries = hub.executions.query({ limit: 5 })
check('E15', runtimeEntries.length === 2 && runtimeEntries[0].source === 'ui' && runtimeEntries[0].ok === false
  && runtimeEntries[1].uri === 'pm://dsh/ui/theme', runtimeEntries.map(entry => `${entry.source}/${entry.verb}`).join(','))
check('E16', hub.metrics.calls.list === 1 && hub.metrics.codes.OK === 1, 'metrics still recorded')

// ── tool instrumentation ────────────────────────────────────────────────────
const toolHub = {
  executions: createExecutionLog({ file: null }),
  recordCall(verb, envelope, durationMs, detail) {
    this.executions.record({ source: detail.source, verb, uri: detail.uri, actor: detail.actor, ok: envelope?.ok !== false, code: envelope?.code, durationMs })
  },
  async list() { return { ok: true, code: 'OK', data: { items: [], total: 0 } } },
  async get(uri) { return { ok: true, code: 'OK', data: { uri } } },
}
const tool = createPmTool({ get: () => undefined }, toolHub)
await tool.execute({ verb: 'list' }, { actor: 'ai' })
await tool.execute({ verb: 'get', uri: 'pm://dsh/ui/theme' }, { actor: 'human' })
const toolEntries = toolHub.executions.query({ limit: 5 })
check('E17', toolEntries.length === 2 && toolEntries.every(entry => entry.source === 'tool')
  && toolEntries[0].uri === 'pm://dsh/ui/theme', toolEntries.map(entry => `${entry.verb}@${entry.source}`).join(','))

// ── channel instrumentation ─────────────────────────────────────────────────
function fakeServer() {
  const routes = new Map()
  return { routes, register(route) { routes.set(route.path, route); return () => routes.delete(route.path) } }
}
const server = fakeServer()
const connection = { admit: () => ({ peer: { principal: { kind: 'owner' } } }) }
const channelLedger = createExecutionLog({ file: null })
const controls = { list: () => [], pendingForClient: () => [], actionsForClient: () => [], touchClient() {}, isApplied: () => true, report: () => ({ ok: true }), update: () => ({ ok: true, data: {} }), queueAction: () => ({ ok: true, data: {} }), settleAction: () => true }
const channelHub = {
  revision: 1,
  executions: channelLedger,
  controls,
  console: { execute: async script => ({ ok: true, text: `ran ${script}` }) },
  async get() { return { ok: true, data: {} } },
  async list() { return { ok: true, data: { items: [] } } },
  async describe() { return { ok: true, data: {} } },
  async create() { return { ok: true, data: {} } },
  async update() { return { ok: true, data: {} } },
  async delete() { return { ok: true, data: {} } },
  async invoke() { return { ok: true, data: {} } },
  emitUiPending() {},
}
mountControlChannel({ get: name => (name === 'webServer' ? server : name === 'connection' ? connection : undefined) }, channelHub)
const handler = server.routes.get('/pm-rpc').handler
function postTo(path, body) {
  return new Promise(resolve => {
    const req = new EventEmitter()
    req.method = 'POST'
    req.url = path
    const res = {
      statusCode: undefined,
      headers: undefined,
      body: '',
      writeHead(status, headers) { res.statusCode = status; res.headers = headers },
      end(text) { res.body = text ?? ''; resolve({ status: res.statusCode, body: res.body }) },
    }
    handler(req, res)
    req.emit('data', Buffer.from(JSON.stringify(body)))
    req.emit('end')
  })
}
await postTo('/pm-rpc/console/execute', { script: 'status', session: 'session-x' })
await postTo('/pm-rpc/pm/verb', { verb: 'get', uri: 'pm://dsh/ui/theme' })
await postTo('/pm-rpc/pm/verb', { verb: 'invoke', args: { uri: 'pm://dsh/ui/turn', action: 'cancel', args: {} } })
const channelEntries = channelLedger.query({ limit: 5 })
check('E18', channelEntries.length === 2 && channelEntries.every(entry => entry.source === 'ui'),
  channelEntries.map(entry => `${entry.verb}@${entry.source}`).join(','))
check('E19', channelEntries.some(entry => entry.verb === 'console/execute' && entry.session === 'session-x'),
  'console channel call recorded with its session')
check('E19b', channelEntries.some(entry => entry.verb === 'invoke' && entry.uri === 'pm://dsh/ui/turn' && entry.action === 'cancel'),
  'a pm/verb write is recorded under its real verb; a pm/verb read is not')

// ── MCP instrumentation ─────────────────────────────────────────────────────
const mcpHub = { executions: createExecutionLog({ file: null }) }
const mcp = createMcpProjection(mcpHub)
const mcpResult = await mcp.callTool('not_a_tool', {})
check('E20', mcpResult?.code === 'NOT_SUPPORTED' || mcpResult?.isError === true, JSON.stringify(mcpResult).slice(0, 80))
check('E21', mcpHub.executions.query({ limit: 5 }).some(entry => entry.source === 'mcp' && entry.verb === 'not_a_tool'),
  mcpHub.executions.query({ limit: 5 }).map(entry => entry.verb).join(','))

// ── Matter provider ─────────────────────────────────────────────────────────
const providerLedger = createExecutionLog({ file: null })
providerLedger.record({ source: 'tool', verb: 'list', actor: 'ai', ok: true, code: 'OK', durationMs: 4 })
providerLedger.record({ source: 'console', verb: 'history', actor: 'human', ok: true, durationMs: 1 })
const provider = executionsProvider({ get: () => undefined }, providerLedger)
const otherLedger = createExecutionLog({ file: null })
otherLedger.record({ source: 'mcp', verb: 'pm_status', ok: true })
const fromOtherHub = provider.list({ executions: otherLedger })
check('E22b', fromOtherHub.length === 1 && fromOtherHub[0].status.source === 'mcp', 'provider follows the querying hub ledger')
const list = provider.list()
check('E22', list.length === 2 && list[0].kind === 'dsh/execution' && list[0].uri === 'pm://dsh/execution/exe-000002',
  list.map(matter => matter.uri).join(','))
const detail = provider.get({}, 'exe-000001')
check('E23', detail?.status?.source === 'tool' && detail.status.verb === 'list' && detail.status.ok === true, JSON.stringify(detail?.status))
const describe = await provider.describe({}, 'exe-000001', detail)
check('E24', describe.fields.seq.type === 'integer' && describe.actions.clear.risk === 'R2', JSON.stringify(Object.keys(describe.actions)))
const summarize = await provider.actions.summarize({})
check('E25', summarize.ok === true && summarize.data.count === 2, JSON.stringify(summarize.data))
const cleared = await provider.actions.clear({})
check('E26', cleared.ok === true && providerLedger.stats().count === 0, 'provider clear action')

// ── console history ─────────────────────────────────────────────────────────
const consoleLedger = createExecutionLog({ file: null })
consoleLedger.record({ source: 'tool', verb: 'list', ok: true, code: 'OK', durationMs: 6 })
consoleLedger.record({ source: 'ui', verb: 'control/update', uri: 'pm://dsh/ui/theme', ok: false, code: 'APPROVAL_REQUIRED', durationMs: 10 })
const historyHub = { executions: consoleLedger }
const historyOutcome = await executeScript(historyHub, 'history limit=10', { actor: 'human' })
check('E27', historyOutcome.ok === true
  && /2 execution\(s\)/.test(historyOutcome.text)
  && /control\/update/.test(historyOutcome.text)
  && /ERR APPROVAL_REQUIRED/.test(historyOutcome.text),
  historyOutcome.text.split('\n')[0])
const filteredOutcome = await executeScript(historyHub, 'history source=tool', { actor: 'human' })
check('E28', filteredOutcome.ok === true && /1 execution\(s\)/.test(filteredOutcome.text), filteredOutcome.text.split('\n')[0])
check('E29', consoleLedger.query({ limit: 5 }).some(entry => entry.source === 'console' && entry.verb === 'history'),
  'the history command itself is recorded')

// ── HTTP projection ─────────────────────────────────────────────────────────
const httpRoutes = new Map()
const httpServer = { register(route) { httpRoutes.set(route.path, route); return () => httpRoutes.delete(route.path) } }
const httpLedger = createExecutionLog({ file: null })
httpLedger.record({ source: 'tool', verb: 'list', actor: 'ai', ok: true, durationMs: 2 })
const httpHub = {
  executions: httpLedger,
  revision: 1,
  kinds: () => [],
  leases: { list: () => [] },
  syncErrors: {},
  metrics: { calls: {}, codes: {} },
  bindingMode: 'real',
  async sync() {},
  store: { stats: () => ({ objects: 0 }) },
  async list() { return { ok: true, data: { items: [], total: 0 } } },
  emitHook: undefined,
  takeover: undefined,
  telemetry: undefined,
  registry: undefined,
  controls: undefined,
  channel: undefined,
}
createHttpProjection({ get: () => httpServer }, httpHub)
const execRoute = httpRoutes.get('/pm/executions')
check('E30', execRoute !== undefined && execRoute.kind === 'exact', [...httpRoutes.keys()].join(','))
const execResponse = await execRoute.resource(new Request('http://127.0.0.1:3080/pm/executions?limit=5'))
const execBody = await execResponse.json()
check('E31', execBody.ok === true && execBody.items.length === 1 && execBody.items[0].source === 'tool'
  && execBody.items[0].session === undefined && execBody.items[0].detail === undefined,
  JSON.stringify(execBody.items[0]))
const statusResponse = await httpRoutes.get('/pm/status').resource(new Request('http://127.0.0.1:3080/pm/status'))
const statusBody = await statusResponse.json()
check('E32', statusBody.executions?.count === 1 && statusBody.executions?.lastSeq === 1, JSON.stringify({ executions: statusBody.executions, keys: Object.keys(statusBody) }))

// ── panel channel endpoint ──────────────────────────────────────────────────
const panelLedger = createExecutionLog({ file: null })
panelLedger.record({ source: 'tool', verb: 'list', ok: true, code: 'OK', durationMs: 5 })
const panelServer = fakeServer()
mountControlChannel(
  { get: name => (name === 'webServer' ? panelServer : name === 'connection' ? connection : undefined) },
  { revision: 1, executions: panelLedger, controls },
)
function postToHandler(routeHandler, path, body) {
  return new Promise(resolve => {
    const req = new EventEmitter()
    req.method = 'POST'
    req.url = path
    const res = {
      statusCode: undefined,
      headers: undefined,
      body: '',
      writeHead(status, headers) { res.statusCode = status; res.headers = headers },
      end(text) { res.body = text ?? ''; resolve({ status: res.statusCode, body: res.body }) },
    }
    routeHandler(req, res)
    req.emit('data', Buffer.from(JSON.stringify(body)))
    req.emit('end')
  })
}
const panelReply = await postToHandler(panelServer.routes.get('/pm-rpc').handler, '/pm-rpc/executions', { limit: 5 })
const panelBody = JSON.parse(panelReply.body)
check('E33', panelBody.ok === true && panelBody.value.items.length === 1
  && panelBody.value.items.every(entry => entry.detail === undefined)
  && panelBody.value.items[0].verb === 'list' && panelBody.value.items[0].source === 'tool'
  && panelBody.value.stats.lastSeq === 1,
  JSON.stringify({ stats: panelBody.value.stats, items: panelBody.value.items.map(entry => entry.verb) }))
await new Promise(resolve => setTimeout(resolve, 10))
check('E34', panelLedger.stats().lastSeq === 1
  && !panelLedger.query({ limit: 5 }).some(entry => entry.verb === 'executions'),
  'high-frequency panel polling is excluded from the ledger')

// ── summary ─────────────────────────────────────────────────────────────────
const passed = results.filter(result => result.ok).length
assert.equal(passed, results.length, `${results.length - passed} execution checks failed`)
console.log(`\n${passed}/${results.length} execution checks passed`)
