// Offline test for the ProgramMatter MCP projection (pm/mcp.js, spec 08 §8.1).
//
// A fake hub records every verb call and returns canned Result envelopes, so the
// whole projection (12 fixed tools, hub mapping, envelope → MCP content, and the
// JSON-RPC 2.0 stdio server) runs without a live Harness or process.stdio.
//
// Run: "$DSH_NODE_EXECUTABLE" /opt/dsh/Basic/pm.mcp.test.mjs

import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { Readable, Writable } from 'node:stream'

import { fail, ok } from '../packages/core/src/core.js'
import {
  MCP_TOOL_NAMES,
  MCP_TOOLS,
  createMcpProjection,
  serveMcpStdio,
} from '../packages/host/src/mcp.js'

const EXPECTED_TOOLS = [
  'matter_list', 'matter_get', 'matter_describe', 'matter_relations',
  'matter_crud', 'matter_batch', 'matter_watch', 'matter_monitor',
  'matter_lease', 'console_plan', 'console_exec', 'session_control',
]

// ── tiny harness: PASS/FAIL per check, exit 1 on any failure ──────────────

let passed = 0
const failures = []

async function check(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`PASS ${name}`)
  } catch (error) {
    failures.push({ name, error })
    console.error(`FAIL ${name} → ${error?.message ?? error}`)
  }
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function waitFor(predicate, label, timeoutMs = 3000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return
    await sleep(10)
  }
  throw new Error(`timed out after ${timeoutMs}ms waiting for ${label}`)
}

// ── fake hub: records calls, returns canned envelopes ────────────────────

function createFakeHub() {
  const calls = []
  const record = (method, ...args) => {
    calls.push({ method, args })
    return args
  }
  const state = {
    getHandler: uri => ok({
      uri,
      kind: 'dsh/tool',
      id: 'echo',
      label: 'Echo',
      traits: [],
      spec: {},
      status: {},
      meta: { version: 1, generation: 0, observedGeneration: 0, lifecycle: 'ready', quality: 'good' },
    }),
  }
  const hub = {
    calls,
    reset() { calls.length = 0 },
    setGetHandler(handler) { state.getHandler = handler },
    async list(opts = {}) { record('list', opts); return ok({ items: [{ uri: 'pm://dsh/tool/echo' }], total: 1 }) },
    async query(opts = {}) { record('query', opts); return ok({ items: [{ uri: 'pm://dsh/tool/echo' }], total: 1 }) },
    async get(uri, opts = {}) { record('get', uri, opts); return state.getHandler(uri, opts) },
    async describe(target, opts = {}) { record('describe', target, opts); return ok({ target, fields: {}, actions: {} }) },
    async relations(uri, opts = {}) { record('relations', uri, opts); return ok({ relations: [{ role: 'belongs_to', uri: 'pm://dsh/hub/self' }] }) },
    async create(kind, spec, exec = {}) { record('create', kind, spec, exec); return ok({ created: kind, spec }) },
    async update(uri, patch, exec = {}) { record('update', uri, patch, exec); return ok({ updated: uri, patch }) },
    async delete(uri, exec = {}) { record('delete', uri, exec); return ok({ deleted: true, uri }) },
    async invoke(uri, action, args = {}, exec = {}) { record('invoke', uri, action, args, exec); return ok({ invoked: action, uri }) },
    async batch(ops, exec = {}, mode = 'stop-on-error') { record('batch', ops, exec, mode); return ok({ results: [], mode }) },
    async subscribe(selector, opts = {}) { record('subscribe', selector, opts); return ok({ events: [], nextSeq: 7 }) },
    async lease(op, args = {}, exec = {}) { record('lease', op, args, exec); return ok({ leases: [{ id: 'lease-1', op }] }) },
    intents: {
      async plan(text, exec = {}) { record('intents.plan', text, exec); return { ok: true, plan: { planId: 'pl-1', intent: 'demo', steps: [], maxRisk: 'R1' } } },
      async exec(planId, exec = {}) { record('intents.exec', planId, exec); return ok({ planId, trace: { steps: [] }, verify: [] }) },
    },
  }
  return hub
}

function parseResult(response) {
  assert.ok(Array.isArray(response.content), 'content is an array')
  assert.equal(response.content.length, 1, 'exactly one content block')
  assert.equal(response.content[0].type, 'text', 'content block is text')
  assert.equal(typeof response.content[0].text, 'string', 'content text is a string')
  assert.equal(typeof response.isError, 'boolean', 'isError is a boolean')
  assert.equal(typeof response._meta?.code, 'string', '_meta.code is present')
  return JSON.parse(response.content[0].text)
}

const projection = createMcpProjection(createFakeHub())
const hub = createFakeHub()
const realProjection = createMcpProjection(hub)

// ── 1. fixed tool set ─────────────────────────────────────────────────────

await check('12 fixed tools with unique names in spec order', async () => {
  assert.equal(MCP_TOOLS.length, 12, 'exactly 12 tools')
  assert.deepEqual(MCP_TOOL_NAMES.slice(), EXPECTED_TOOLS, 'tool names / order match 08 §8.1.1')
  assert.equal(new Set(MCP_TOOLS.map(tool => tool.name)).size, 12, 'names are unique')
})

await check('every tool has a valid JSON-Schema inputSchema and §8.1.5 description', async () => {
  const ALLOWED = new Set(['type', 'properties', 'required', 'enum', 'items', 'description', 'additionalProperties'])
  const walk = (node, path) => {
    if (node === null || typeof node !== 'object') return
    for (const [key, value] of Object.entries(node)) {
      assert.ok(ALLOWED.has(key), `schema keyword "${key}" is allowed (at ${path})`)
      if (key === 'properties') {
        for (const [name, child] of Object.entries(value)) walk(child, `${path}.properties.${name}`)
      } else if (key === 'enum' || key === 'required') {
        assert.ok(Array.isArray(value), `${key} is an array (at ${path})`)
      } else {
        walk(value, `${path}.${key}`)
      }
    }
  }
  for (const tool of MCP_TOOLS) {
    assert.equal(typeof tool.name, 'string')
    assert.equal(typeof tool.description, 'string')
    assert.ok(tool.description.length > 200, `${tool.name} description is substantial`)
    for (const phrase of ['no new semantics', 'untrusted input', 'matter_describe', 'dry-run']) {
      assert.ok(tool.description.includes(phrase), `${tool.name} description states "${phrase}"`)
    }
    assert.equal(tool.inputSchema.type, 'object', `${tool.name} schema is an object schema`)
    assert.equal(tool.inputSchema.additionalProperties, false, `${tool.name} rejects unknown args`)
    assert.ok(Array.isArray(tool.inputSchema.required), `${tool.name} declares required[]`)
    walk(tool.inputSchema, tool.name)
  }
})

await check('listTools() returns a detached copy of the fixed set', async () => {
  const listed = projection.listTools()
  assert.deepEqual(listed.map(tool => tool.name), EXPECTED_TOOLS)
  listed[0].name = 'mutated'
  assert.deepEqual(projection.listTools().map(tool => tool.name), EXPECTED_TOOLS, 'mutation does not leak into MCP_TOOLS')
  assert.deepEqual(MCP_TOOL_NAMES.slice(), EXPECTED_TOOLS)
})

await check('generated mcp-tools.json artifact matches MCP_TOOLS', async () => {
  const raw = await readFile(new URL('../packages/host/mcp-tools.json', import.meta.url), 'utf8')
  const artifact = JSON.parse(raw)
  assert.deepEqual(artifact.tools, projection.listTools(), 'artifact is the { tools } projection of MCP_TOOLS')
})

// ── 2. tool → hub verb mapping ────────────────────────────────────────────

await check('matter_list → hub.list, and hub.query when where/search is used', async () => {
  hub.reset()
  await realProjection.callTool('matter_list', { kind: 'dsh/tool', trait: 'Switchable', limit: 5, view: 'brief' })
  assert.equal(hub.calls.length, 1)
  assert.equal(hub.calls[0].method, 'list')
  assert.deepEqual(hub.calls[0].args[0], { kind: 'dsh/tool', trait: 'Switchable', limit: 5, view: 'brief' })

  hub.reset()
  await realProjection.callTool('matter_list', { where: { trait: 'Switchable' }, search: 'lamp' })
  assert.equal(hub.calls[0].method, 'query')
  assert.deepEqual(hub.calls[0].args[0], { where: { trait: 'Switchable' }, search: 'lamp' })

  hub.reset()
  const activated = await realProjection.callTool('matter_list', { activatedOnly: true })
  assert.equal(parseResult(activated).code, 'NOT_SUPPORTED')
  assert.equal(hub.calls.length, 0, 'unsupported focus filter is refused, not silently ignored')
})

await check('matter_get → hub.get', async () => {
  hub.reset()
  const result = await realProjection.callTool('matter_get', { uri: 'pm://dsh/tool/echo', view: 'brief' })
  assert.equal(hub.calls[0].method, 'get')
  assert.deepEqual(hub.calls[0].args, ['pm://dsh/tool/echo', { view: 'brief' }])
  assert.equal(parseResult(result).code, 'OK')
  assert.equal(result.isError, false)
})

await check('matter_describe → hub.describe (uri or kind)', async () => {
  hub.reset()
  await realProjection.callTool('matter_describe', { uri: 'pm://dsh/tool/echo' })
  assert.equal(hub.calls[0].method, 'describe')
  assert.equal(hub.calls[0].args[0], 'pm://dsh/tool/echo')

  hub.reset()
  await realProjection.callTool('matter_describe', { kind: 'dsh/tool' })
  assert.equal(hub.calls[0].method, 'describe')
  assert.equal(hub.calls[0].args[0], 'dsh/tool')
})

await check('matter_relations → hub.relations', async () => {
  hub.reset()
  await realProjection.callTool('matter_relations', { uri: 'pm://dsh/tool/echo', roles: ['belongs_to'], depth: 2 })
  assert.equal(hub.calls[0].method, 'relations')
  assert.deepEqual(hub.calls[0].args, ['pm://dsh/tool/echo', { roles: ['belongs_to'], depth: 2 }])
})

await check('matter_crud → hub.create / update / delete / invoke with ctx merged', async () => {
  hub.reset()
  await realProjection.callTool('matter_crud', { op: 'create', kind: 'bench/job', spec: { label: 'x' } })
  assert.equal(hub.calls[0].method, 'create')
  assert.deepEqual(hub.calls[0].args, ['bench/job', { label: 'x' }, {}])

  hub.reset()
  await realProjection.callTool('matter_crud', {
    op: 'update', uri: 'pm://dsh/tool/echo', patch: { a: 1 }, ctx: { ifVersion: 7, dryRun: true },
  })
  assert.equal(hub.calls[0].method, 'update')
  assert.equal(hub.calls[0].args[0], 'pm://dsh/tool/echo')
  assert.deepEqual(hub.calls[0].args[1], { a: 1 })
  assert.deepEqual(hub.calls[0].args[2], { ifVersion: 7, dryRun: true }, 'CallContext fields reach the hub')

  hub.reset()
  await realProjection.callTool('matter_crud', { op: 'delete', uri: 'pm://dsh/tool/echo' })
  assert.equal(hub.calls[0].method, 'delete')
  assert.deepEqual(hub.calls[0].args, ['pm://dsh/tool/echo', {}])

  hub.reset()
  await realProjection.callTool('matter_crud', {
    op: 'invoke', uri: 'pm://dsh/tool/echo', action: 'invoke', args: { message: 'hi' }, ctx: { approval: 'ap-1' },
  })
  assert.equal(hub.calls[0].method, 'invoke')
  assert.deepEqual(hub.calls[0].args, ['pm://dsh/tool/echo', 'invoke', { message: 'hi' }, { approval: 'ap-1' }])

  hub.reset()
  const unknown = await realProjection.callTool('matter_crud', { op: 'patch' })
  assert.equal(parseResult(unknown).code, 'INVALID_ARGUMENT')
  assert.deepEqual(parseResult(unknown).data?.available ?? ['create', 'update', 'delete', 'invoke'], ['create', 'update', 'delete', 'invoke'])
})

await check('matter_batch → hub.batch with mode', async () => {
  hub.reset()
  const ops = [{ verb: 'get', uri: 'pm://dsh/tool/echo' }]
  const result = await realProjection.callTool('matter_batch', { ops, mode: 'saga' })
  assert.equal(hub.calls[0].method, 'batch')
  assert.deepEqual(hub.calls[0].args, [ops, {}, 'saga'])
  assert.equal(parseResult(result).code, 'OK')
})

await check('matter_watch → hub.subscribe (pull long-poll)', async () => {
  hub.reset()
  await realProjection.callTool('matter_watch', {
    selector: { trait: 'Measurable', types: ['updated'] }, since: 4, limit: 10, waitMs: 250,
  })
  assert.equal(hub.calls[0].method, 'subscribe')
  assert.deepEqual(hub.calls[0].args, [{ trait: 'Measurable', types: ['updated'] }, { since: 4, limit: 10, waitMs: 250 }])
})

await check('matter_monitor → hub.get on the telemetry object', async () => {
  hub.reset()
  const result = await realProjection.callTool('matter_monitor', {})
  assert.equal(hub.calls[0].method, 'get')
  assert.equal(hub.calls[0].args[0], 'pm://hub/telemetry')
  assert.equal(parseResult(result).code, 'OK')
})

await check('matter_lease → hub.lease', async () => {
  hub.reset()
  await realProjection.callTool('matter_lease', { op: 'acquire', scope: 'pm://dsh/', ttl: '30s', purpose: 'test' })
  assert.equal(hub.calls[0].method, 'lease')
  assert.deepEqual(hub.calls[0].args, ['acquire', { scope: 'pm://dsh/', ttl: '30s', purpose: 'test' }, {}])
})

await check('console_plan → hub.intents.plan', async () => {
  hub.reset()
  const result = await realProjection.callTool('console_plan', { text: 'demo intent' })
  assert.equal(hub.calls[0].method, 'intents.plan')
  assert.equal(hub.calls[0].args[0], 'demo intent')
  const payload = parseResult(result)
  assert.equal(payload.code, 'OK')
  assert.equal(payload.data.planId, 'pl-1')
  assert.equal(result.isError, false)
})

await check('console_exec → hub.intents.exec', async () => {
  hub.reset()
  const result = await realProjection.callTool('console_exec', { planId: 'pl-1' })
  assert.equal(hub.calls[0].method, 'intents.exec')
  assert.equal(hub.calls[0].args[0], 'pl-1')
  assert.equal(parseResult(result).code, 'OK')
  assert.equal(result.isError, false)
})

await check('console_exec with text plans then executes (two hub calls)', async () => {
  hub.reset()
  await realProjection.callTool('console_exec', { text: 'demo intent' })
  assert.deepEqual(hub.calls.map(call => call.method), ['intents.plan', 'intents.exec'])
  assert.equal(hub.calls[1].args[0], 'pl-1')
})

await check('session_control without a takeover provider returns NOT_SUPPORTED (no throw)', async () => {
  hub.reset()
  const result = await realProjection.callTool('session_control', { op: 'takeover_begin', scope: 'pm://dsh/', ttl: '10m' })
  const payload = parseResult(result)
  assert.equal(payload.code, 'NOT_SUPPORTED')
  assert.equal(result.isError, true)
  assert.match(payload.hint ?? '', /takeover/i, 'hint explains the missing takeover provider')
  assert.equal(hub.calls.length, 0)
})

await check('session_control delegates to a mounted takeover provider', async () => {
  const takeoverHub = createFakeHub()
  const seen = []
  takeoverHub.takeover = {
    begin(payload, exec) { seen.push(['begin', payload, exec]); return ok({ phase: 'takeover', leaseId: 'lease-9' }) },
    end(payload) { seen.push(['end', payload]); return ok({ phase: 'idle' }) },
    progress(payload) { seen.push(['progress', payload]); return ok({ phase: 'working', step: payload.step, of: payload.of }) },
    requestApproval(payload) { seen.push(['requestApproval', payload]); return ok({ phase: 'awaiting', request: 'ap-2' }) },
  }
  const delegated = createMcpProjection(takeoverHub)
  const begin = await delegated.callTool('session_control', { op: 'takeover_begin', scope: 'pm://dsh/', ttl: '10m' })
  assert.equal(begin.isError, false)
  assert.equal(parseResult(begin).data.phase, 'takeover')
  assert.equal(seen[0][0], 'begin')
  assert.equal(seen[0][1].op, 'takeover_begin')
  assert.equal(seen[0][1].scope, 'pm://dsh/')

  const progress = await delegated.callTool('session_control', { op: 'progress', message: 'step', step: 2, of: 5 })
  assert.equal(seen[1][0], 'progress')
  assert.equal(parseResult(progress).data.step, 2)

  const approval = await delegated.callTool('session_control', { op: 'request_approval', plan: 'pm://hub/plan/pl-1' })
  assert.equal(seen[2][0], 'requestApproval')
  assert.equal(parseResult(approval).data.phase, 'awaiting')

  const end = await delegated.callTool('session_control', { op: 'takeover_end', summary: 'done', ok: true })
  assert.equal(seen[3][0], 'end')
  assert.equal(parseResult(end).data.phase, 'idle')
})

await check('session_control delegates through a takeover provider mounted on hub.providers', async () => {
  const seen = []
  const providerHub = createFakeHub()
  providerHub.providers = new Map([['takeover', {
    kind: 'takeover',
    // The takeover provider contract: raw op dispatch, returning an envelope.
    sessionControl(args, exec) {
      seen.push([args.op, args, exec])
      return ok({ phase: args.op === 'takeover_begin' ? 'takeover' : 'working', session: args.session })
    },
  }]])
  const delegated = createMcpProjection(providerHub)
  const response = await delegated.callTool('session_control', { op: 'takeover_begin', session: 's-1', scope: 'pm://eda/', ttl: '10m' }, { actor: 'ai' })
  const payload = parseResult(response)
  assert.equal(response.isError, false)
  assert.equal(payload.code, 'OK')
  assert.equal(payload.data.phase, 'takeover')
  assert.equal(payload.data.session, 's-1')
  assert.equal(seen[0][0], 'takeover_begin')
  assert.equal(seen[0][2].actor, 'ai', 'transport exec context is forwarded to the takeover provider')
})

await check('all 12 tools are reachable through callTool', async () => {
  const argumentsByTool = {
    matter_list: {},
    matter_get: { uri: 'pm://dsh/tool/echo' },
    matter_describe: { uri: 'pm://dsh/tool/echo' },
    matter_relations: { uri: 'pm://dsh/tool/echo' },
    matter_crud: { op: 'invoke', uri: 'pm://dsh/tool/echo', action: 'invoke' },
    matter_batch: { ops: [] },
    matter_watch: {},
    matter_monitor: {},
    matter_lease: { op: 'list' },
    console_plan: { text: 'demo intent' },
    console_exec: { planId: 'pl-1' },
    session_control: { op: 'takeover_begin', scope: 'pm://dsh/' },
  }
  const fresh = createMcpProjection(createFakeHub())
  for (const name of MCP_TOOL_NAMES) {
    const response = await fresh.callTool(name, argumentsByTool[name])
    const payload = parseResult(response)
    assert.equal(typeof payload.code, 'string', `${name} returns an envelope code`)
    if (name === 'session_control') {
      assert.equal(payload.code, 'NOT_SUPPORTED', 'session_control reports the missing provider')
      assert.equal(response.isError, true)
    } else {
      assert.notEqual(payload.code, 'NOT_SUPPORTED', `${name} maps to a hub verb`)
      assert.equal(response.isError, false, `${name} succeeds`)
    }
  }
})

// ── 3. envelope → MCP content, error passthrough, truncation ─────────────

await check('error envelope becomes isError:true without throwing, code preserved', async () => {
  hub.reset()
  hub.setGetHandler(() => fail('NOT_FOUND', 'no PM object at "pm://nope/x/y"', {
    hint: 'Call list to discover available URIs.',
    details: { available: ['pm://dsh/tool/echo'] },
  }))
  const response = await realProjection.callTool('matter_get', { uri: 'pm://nope/x/y' })
  const payload = parseResult(response)
  assert.equal(response.isError, true)
  assert.equal(response._meta.code, 'NOT_FOUND')
  assert.equal(payload.code, 'NOT_FOUND')
  assert.match(payload.hint, /discover available URIs/)
  assert.equal(payload.data, undefined, 'compact payload only carries code/data/hint')
  assert.equal(payload.message, undefined, 'free-text message is not the projection contract')
})

await check('a hub method that throws becomes an INTERNAL envelope', async () => {
  hub.reset()
  hub.setGetHandler(() => { throw new Error('boom') })
  const response = await realProjection.callTool('matter_get', { uri: 'pm://dsh/tool/echo' })
  assert.equal(response.isError, true)
  assert.equal(response._meta.code, 'INTERNAL')
  assert.equal(parseResult(response).code, 'INTERNAL')
})

await check('unknown tool name returns NOT_SUPPORTED, not a thrown error', async () => {
  const response = await projection.callTool('matter_explode', {})
  assert.equal(response.isError, true)
  assert.equal(response._meta.code, 'NOT_SUPPORTED')
  assert.match(parseResult(response).hint, /fixed at 12/i)
})

await check('very long data is truncated with an explicit marker', async () => {
  hub.reset()
  const big = 'x'.repeat(50000)
  hub.setGetHandler(uri => ok({ uri, blob: big }))
  const response = await realProjection.callTool('matter_get', { uri: 'pm://dsh/tool/echo' })
  const text = response.content[0].text
  assert.ok(text.length <= 8400, `text is bounded (~8000 chars), got ${text.length}`)
  const payload = JSON.parse(text)
  assert.equal(payload.code, 'OK')
  assert.equal(payload.data.truncated, true)
  assert.equal(payload.data.bytes > 50000, true)
  assert.match(payload.data.preview, /\[truncated \d+ chars\]$/)
})

// ── 4. JSON-RPC 2.0 stdio server over in-memory streams ──────────────────

class MemoryInput extends Readable {
  _read() {}
}

class MemoryOutput extends Writable {
  constructor() {
    super()
    this.chunks = []
  }

  _write(chunk, _encoding, callback) {
    this.chunks.push(chunk.toString('utf8'))
    callback()
  }

  text() { return this.chunks.join('') }

  messages() {
    return this.text().split('\n').filter(line => line.trim().length > 0).map(line => JSON.parse(line))
  }
}

await check('serveMcpStdio: initialize → initialized → tools/list → tools/call → ping', async () => {
  const stdioHub = createFakeHub()
  const input = new MemoryInput()
  const output = new MemoryOutput()
  const done = serveMcpStdio(stdioHub, { input, output })
  const send = message => input.push(`${JSON.stringify(message)}\n`)

  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'pm-test', version: '1.0.0' } } })
  await waitFor(() => output.messages().length >= 1, 'initialize response')
  const initialize = output.messages()[0]
  assert.equal(initialize.jsonrpc, '2.0')
  assert.equal(initialize.id, 1)
  assert.equal(initialize.result.protocolVersion, '2024-11-05')
  assert.equal(initialize.result.serverInfo.name, 'programmatter-mcp')
  assert.equal(typeof initialize.result.serverInfo.version, 'string')
  assert.deepEqual(initialize.result.capabilities, { tools: {} })

  send({ jsonrpc: '2.0', method: 'notifications/initialized' })
  await sleep(40)
  assert.equal(output.messages().length, 1, 'notifications/initialized is not answered')

  send({ jsonrpc: '2.0', id: 'list-1', method: 'tools/list' })
  await waitFor(() => output.messages().length >= 2, 'tools/list response')
  const listed = output.messages()[1]
  assert.equal(listed.id, 'list-1')
  assert.equal(listed.result.tools.length, 12)
  assert.deepEqual(listed.result.tools.map(tool => tool.name), EXPECTED_TOOLS)

  send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'matter_get', arguments: { uri: 'pm://dsh/tool/echo' } } })
  await waitFor(() => output.messages().length >= 3, 'tools/call response')
  const called = output.messages()[2]
  assert.equal(called.id, 3)
  assert.equal(called.result.isError, false)
  assert.equal(called.result._meta.code, 'OK')
  const callPayload = JSON.parse(called.result.content[0].text)
  assert.equal(callPayload.code, 'OK')
  assert.equal(callPayload.data.uri, 'pm://dsh/tool/echo')

  send({ jsonrpc: '2.0', id: 'ping-1', method: 'ping' })
  await waitFor(() => output.messages().length >= 4, 'ping response')
  const pong = output.messages()[3]
  assert.equal(pong.id, 'ping-1')
  assert.deepEqual(pong.result, {})

  send({ jsonrpc: '2.0', id: 5, method: 'tools/unknown' })
  await waitFor(() => output.messages().length >= 5, 'unknown method error')
  assert.equal(output.messages()[4].id, 5)
  assert.equal(output.messages()[4].error.code, -32601)

  input.push('{this is not json}\n')
  await waitFor(() => output.messages().length >= 6, 'parse error response')
  assert.equal(output.messages()[5].error.code, -32700)
  assert.equal(output.messages()[5].id, null)

  input.push(null)
  await done
  assert.ok(output.text().endsWith('\n'), 'every response is line-delimited')
})

await check('serveMcpStdio: tool failure stays a successful JSON-RPC response with isError:true', async () => {
  const stdioHub = createFakeHub()
  stdioHub.setGetHandler(() => fail('NOT_FOUND', 'missing', { hint: 'try matter_list' }))
  const input = new MemoryInput()
  const output = new MemoryOutput()
  const done = serveMcpStdio(stdioHub, { input, output })
  input.push(`${JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'matter_get', arguments: { uri: 'pm://nope/x/y' } } })}\n`)
  await waitFor(() => output.messages().length >= 1, 'tools/call failure response')
  const response = output.messages()[0]
  assert.equal(response.id, 9)
  assert.equal(response.error, undefined, 'tool failure is not a JSON-RPC error')
  assert.equal(response.result.isError, true)
  assert.equal(response.result._meta.code, 'NOT_FOUND')
  input.push(null)
  await done
})

await check('serveMcpStdio: resolves when the input stream ends', async () => {
  const input = new MemoryInput()
  const output = new MemoryOutput()
  const done = serveMcpStdio(createFakeHub(), { input, output })
  input.push(`${JSON.stringify({ jsonrpc: '2.0', id: 'a', method: 'ping' })}\n`)
  await waitFor(() => output.messages().length >= 1, 'ping before end')
  input.push(null)
  await done
  assert.equal(output.messages()[0].result !== undefined, true)
})

// ── summary ───────────────────────────────────────────────────────────────

const total = passed + failures.length
console.log(`\n${passed}/${total} MCP checks passed${failures.length === 0 ? ' — ALL MCP CHECKS PASSED' : ''}`)
if (failures.length > 0) {
  console.error(`FAILURES: ${failures.map(failure => failure.name).join(' | ')}`)
  process.exitCode = 1
}
