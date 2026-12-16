// PM conformance suite: Core (C01–C11), Intent (I01–I03), Safety (S01/S02/S04/S07/S09),
// plus store/lease/subscribe/batch/policy checks. Offline: uses a mock Cordis context.
import assert from 'node:assert/strict'

import { createBus, createPmTool } from '../packages/host/index.js'
import { fail, makeUri, meta, ok } from '../packages/core/src/core.js'

const results = []
function check(id, condition, detail = '') {
  results.push({ id, ok: Boolean(condition), detail })
  if (!condition) console.log(`FAIL  ${id}  ${detail}`)
  else console.log(`PASS  ${id}${detail ? `  — ${detail}` : ''}`)
}

// ── mock DSH services ────────────────────────────────────────────────────────
const toolMap = new Map()
const effects = []
const mockTools = {
  register(definition) {
    toolMap.set(definition.name, definition)
    const dispose = () => toolMap.delete(definition.name)
    effects.push(dispose)
    return dispose
  },
  getAll() { return [...toolMap.values()] },
  definitions() { return [...toolMap.values()] },
  get(name) { return toolMap.get(name) },
  executable(name) { return toolMap.get(name) },
  async execute({ calls, signal, agent }) {
    const out = []
    for (const call of calls) {
      const def = toolMap.get(call.name)
      if (def === undefined) {
        out.push({ callId: call.id, result: { isError: true, content: [{ type: 'text', text: `unknown tool ${call.name}` }], error: { message: `unknown tool ${call.name}`, code: 'UNKNOWN_TOOL' } } })
        continue
      }
      const args = JSON.parse(call.arguments)
      const value = await def.execute(args, { callId: call.id, name: call.name, arguments: args, signal, agent, deferContext() {}, concludeTurn() {} })
      out.push({ callId: call.id, result: { isError: false, value, content: [{ type: 'text', text: JSON.stringify(value) }] } })
    }
    return { results: out, additionalContexts: [], concluded: false }
  },
}

const sessions = [{
  id: 'session-c',
  seq: 2,
  header: { cwd: '/opt/dsh/Basic' },
  surface: { nodes: [0, 1] },
  snapshotEvents: (from, to) => [
    { seq: 0, type: 'turn/start', time: 1, data: { turn: 1 } },
    { seq: 1, type: 'turn/end', time: 2, data: { turn: 1, reason: 'completed' } },
  ].filter(e => e.seq >= from && e.seq < to),
}]

const agentList = [
  { id: 'session-c', session: sessions[0], status: 'idle', model: { selection: 'demo' }, inbox: { nextStep: [] }, inject() {}, cancel() {} },
  { id: 'session-budget', session: { id: 'session-budget', seq: 0, header: {}, surface: { nodes: [] }, snapshotEvents: () => [] }, status: 'idle', model: {}, inbox: { nextStep: [] }, inject() {}, cancel() {} },
]

const services = {
  tools: mockTools,
  skills: {
    registerProvider: () => () => {},
    async list() {
      return [{ name: 'ontos', description: 'PM spec', source: 'bundled', provider: 'ontos', invocation: { modelInvocable: true, userInvocable: true }, content: '# body' }]
    },
    async get(name) { return name === 'ontos' ? { name, description: 'PM spec', source: 'bundled', provider: 'ontos', invocation: { modelInvocable: true, userInvocable: true }, content: '# body', resourceBase: { kind: 'directory', path: '/tmp' } } : undefined },
  },
  jobs: { list: () => [], get: () => undefined, readAt: () => ({ chunks: [], next: 0 }), kill: () => 'already-finished' },
  sessions: { list: () => sessions, get: id => sessions.find(s => s.id === id) },
  agents: { list: () => agentList, get: id => agentList.find(a => a.id === id) },
  fs: {
    async resolve(path) { return { targetKey: `k:${path}`, displayPath: path === '.' ? '/opt/dsh/Basic' : path } },
    async stat() { return { type: 'file', size: 1 } },
    async listDir() { return [] },
    async readText() { return 'text' },
  },
  workingDirectory: {
    defaultDirectory: '/opt/dsh/Basic',
    async ensure() { return '/opt/dsh/Basic' },
    get: session => session?.header?.cwd ?? '/opt/dsh/Basic',
  },
}

const webInjections = []
const ctx = {
  get(name) { return services[name] },
  effect(fn) { const d = fn(); if (d) effects.push(d); return d },
  on() { return () => {} },
  emit() {},
  inject(names, callback) { if (Array.isArray(names) && names.includes('webServer')) webInjections.push(callback) },
  logger: { warn() {}, info() {} },
}
Object.assign(ctx, services)

// ── demo writable provider ───────────────────────────────────────────────────
function demoProvider() {
  const objects = new Map()
  let counter = 0
  const toMatter = o => ({
    uri: makeUri('demo', o.id),
    kind: 'dsh/demo',
    id: o.id,
    label: `demo ${o.id}`,
    tags: ['dsh', 'demo'],
    traits: ['Describable', 'Lifecycle'],
    spec: { ...o.spec },
    status: { ...o.status },
    meta: meta('demo'),
    relations: [{ role: 'belongs_to', uri: 'pm://dsh/hub/self' }],
  })
  const actions = {
    ping: { risk: 'R0' },
    bump: { risk: 'R1' },
    inc: { risk: 'R1', idempotent: false, allowedIn: ['ready'], returns: 'result', compensate: { action: 'dec' } },
    dec: { risk: 'R1', idempotent: false, allowedIn: ['ready'], returns: 'result', compensate: { action: 'inc' } },
    risky: { risk: 'R2' },
    danger: { risk: 'R3' },
    explode: { risk: 'R4' },
    slow: { risk: 'R1' },
  }
  return {
    kind: 'demo',
    title: 'Demo object',
    description: 'Test-only writable kind.',
    traits: ['Describable', 'Lifecycle'],
    actionSpecs: actions,
    interlocks: [{
      id: 'demo.locked', description: 'value 5 blocks bump', deny: { actions: ['bump'] },
      when: matter => matter.status.value >= 5, onViolation: 'reject', staleAs: 'violated',
    }],
    intents: [{
      id: 'demo.bump', patterns: ['bump {name}', '增加 {name}'],
      params: { name: { type: 'string' } },
      plan: [{ verb: 'invoke', uri: 'pm://dsh/demo/$name', action: 'bump' }],
      explain: 'Increment $name once',
    }],
    list() { return [...objects.values()].map(toMatter) },
    get(hub, id) { const o = objects.get(id); return o === undefined ? undefined : toMatter(o) },
    async describe() {
      return {
        version: '1.0.0', reconcile: 'direct',
        fields: { 'spec.value': { type: 'int', access: 'rw', risk: 'R1' } },
        actions: Object.fromEntries(Object.entries(actions).map(([name, spec]) => [name, { ...spec, idempotent: true, allowedIn: ['ready'], returns: 'result', compensate: 'none' }])),
        lifecycle: { states: ['ready', 'busy'] },
      }
    },
    kindDescribe() { return { reconcile: 'direct', actions } },
    async create(hub, spec) {
      counter += 1
      const id = `d${counter}`
      objects.set(id, { id, spec: { value: Number(spec?.value ?? 0) }, status: { value: Number(spec?.value ?? 0) } })
      return { uri: makeUri('demo', id), data: { id } }
    },
    async update(hub, matter, patch) {
      const o = objects.get(matter.id)
      if (o === undefined) return fail('NOT_FOUND', 'gone')
      o.spec = { ...o.spec, ...patch }
      o.status = { ...o.status, ...patch }
      return ok({ id: o.id, spec: o.spec })
    },
    async delete(hub, matter) { objects.delete(matter.id); return ok({ deleted: true }) },
    actions: {
      async ping() { return ok({ pong: true }) },
      async bump(hub, m) {
        const o = objects.get(m.id)
        o.status.value = (o.status.value ?? 0) + 1
        return ok({ value: o.status.value })
      },
      async inc(hub, m) { const o = objects.get(m.id); o.status.value = (o.status.value ?? 0) + 1; return ok({ value: o.status.value }) },
      async dec(hub, m) { const o = objects.get(m.id); o.status.value = (o.status.value ?? 0) - 1; return ok({ value: o.status.value }) },
      async risky() { return ok({ risky: true }) },
      async danger() { return ok({ danger: true }) },
      async explode() { return ok({ exploded: true }) },
      async slow(hub, m, args, exec) {
        await new Promise(resolve => setTimeout(resolve, 120))
        if (exec.signal?.aborted === true) throw new Error('aborted by deadline')
        return ok({ slow: true })
      },
    },
  }
}

// Offline buses must not touch the user's durable ledger.
const hub = createBus(ctx, { registryFile: null, executionsFile: null, console: { token: null } })
hub.registerProvider(demoProvider())
const pm = createPmTool(ctx, hub)
const baseExec = { agent: agentList[0], signal: new AbortController().signal, callId: 'call-1', toolSet: undefined }
const call = (args, exec = {}) => pm.execute(args, { ...baseExec, ...exec })

// ── Core group ───────────────────────────────────────────────────────────────
const created = await call({ verb: 'create', kind: 'dsh/demo', spec: { value: 1 } })
check('C00', created.ok && typeof created.data.uri === 'string', `create → ${created.code} ${created.data?.uri ?? ''}`)
const demoUri = created.data.uri

const got = await call({ verb: 'get', uri: demoUri })
check('C02', got.ok && got.data.uri === demoUri && got.data.kind === 'dsh/demo', 'get(uri).uri == uri')

const serialized = JSON.stringify(got)
check('C03', typeof serialized === 'string' && !serialized.includes('undefined'), 'snapshot is lossless JSON')

const described = await call({ verb: 'describe', uri: demoUri })
check('C01', described.ok && described.data.actions !== undefined && described.data.fields !== undefined && typeof described.data.generation === 'number', 'describe exposes actions/fields/generation')

// C04: repeated observation produces no new event
const before = hub.store.seq
await hub.sync({}, { force: true })
await hub.sync({}, { force: true })
const demoEvents = hub.store.events.filter(e => e.seq > before && e.uri === demoUri)
check('C04', demoEvents.length === 0, `unchanged refresh emitted ${demoEvents.length} events`)

// C05: version increases; generation only on spec change
const v0 = hub.store.get(demoUri).meta
await call({ verb: 'invoke', uri: demoUri, action: 'bump' })
const v1 = hub.store.get(demoUri).meta
check('C05', v1.version > v0.version && v1.generation === v0.generation, `bump: v${v0.version}→v${v1.version}, gen ${v0.generation}→${v1.generation} (status-only)`)
await call({ verb: 'update', uri: demoUri, spec: { value: 7 } })
const v2 = hub.store.get(demoUri).meta
check('C05b', v2.generation === v1.generation + 1, `update: gen ${v1.generation}→${v2.generation} (spec change)`)

// C06: invalid argument is rejected and state is unchanged
const badPatch = await call({ verb: 'update', uri: demoUri, spec: 'not-an-object' })
check('C06', badPatch.ok === false && badPatch.code === 'INVALID_ARGUMENT', `invalid patch → ${badPatch.code}`)

// C07: unknown action
const unknown = await call({ verb: 'invoke', uri: demoUri, action: 'nope' })
check('C07', unknown.ok === false && unknown.code === 'NOT_SUPPORTED' && Array.isArray(unknown.details?.available), `unknown action → ${unknown.code}`)

// C08: idempotency
const idemUri = (await call({ verb: 'create', kind: 'dsh/demo', spec: { value: 0 } })).data.uri
const bumpA = await call({ verb: 'invoke', uri: idemUri, action: 'bump', idempotencyKey: 'same-key' })
const bumpB = await call({ verb: 'invoke', uri: idemUri, action: 'bump', idempotencyKey: 'same-key' })
const idemValue = hub.store.get(idemUri).status.value
check('C08', bumpA.ok && bumpB.ok && idemValue === 1 && (bumpB.warnings ?? []).some(w => w.includes('idempotency')), `value=${idemValue}, replay=${(bumpB.warnings ?? []).join(',')}`)

// C09: optimistic lock
const versionNow = hub.store.get(demoUri).meta.version
const stale = await call({ verb: 'update', uri: demoUri, spec: { value: 8 }, ifVersion: versionNow - 1 })
const fresh = await call({ verb: 'update', uri: demoUri, spec: { value: 8 }, ifVersion: versionNow })
check('C09', stale.ok === false && stale.code === 'CONFLICT' && fresh.ok, `stale → ${stale.code}, fresh → ${fresh.code}`)

// C10: every object reaches the root through belongs_to
const all = hub.store.all()
const roots = all.filter(m => m.uri === 'pm://dsh/hub/self' || (m.relations ?? []).some(r => r.role === 'belongs_to' || r.role === 'contains'))
check('C10', all.every(m => roots.includes(m)), `${roots.length}/${all.length} objects carry a container edge`)

// C11: deadline
const slow = await call({ verb: 'invoke', uri: demoUri, action: 'slow', deadline: '5ms' })
check('C11', slow.ok === false && slow.code === 'DEADLINE_EXCEEDED', `slow action → ${slow.code}`)

// ── Intent group ─────────────────────────────────────────────────────────────
const planned = await call({ verb: 'plan', text: `bump ${hub.store.get(idemUri).id}` })
check('I01', planned.ok && planned.data.intent === 'demo.bump' && planned.data.steps.length === 1, `plan → ${planned.code} ${planned.data?.intent ?? ''}`)
check('I02', planned.ok && planned.data.maxRisk === 'R1', `maxRisk=${planned.data?.maxRisk}`)
const executed = await call({ verb: 'exec', planId: planned.data.planId })
check('I03', executed.ok && Array.isArray(executed.data.trace.steps) && executed.data.trace.steps.length === 1, `exec → ${executed.code}, steps=${executed.data?.trace?.steps?.length}`)

const ambiguous = await call({ verb: 'plan', text: 'no such intent phrase' })
check('I01b', ambiguous.ok === false && ambiguous.code === 'NOT_SUPPORTED' && Array.isArray(ambiguous.details?.available), `unknown intent → ${ambiguous.code}`)

// ── Safety group ─────────────────────────────────────────────────────────────
const r2 = await call({ verb: 'invoke', uri: demoUri, action: 'risky' })
check('S01', r2.ok === false && r2.code === 'APPROVAL_REQUIRED' && (r2.details?.requires ?? []).includes('dryRun'), `ai R2 without dryRun → ${r2.code}`)

const r2dry = await call({ verb: 'invoke', uri: demoUri, action: 'risky', dryRun: true })
check('S01b', r2dry.ok && r2dry.data?.dryRun === true && r2dry.data?.prediction !== undefined, `ai R2 dryRun → ${r2dry.code}`)

const r2approved = await call({ verb: 'invoke', uri: demoUri, action: 'risky', approval: 'ap-test-1' })
check('S01c', r2approved.ok && r2approved.data?.risky === true, `ai R2 with approval → ${r2approved.code}`)

const r4 = await call({ verb: 'invoke', uri: demoUri, action: 'explode', approval: 'ap-test-2' })
check('S04', r4.ok === false && r4.code === 'PERMISSION_DENIED', `ai R4 → ${r4.code}`)

// interlock: drive value to 5, then bump is blocked
for (let i = 0; i < 4; i += 1) await call({ verb: 'invoke', uri: demoUri, action: 'bump' })
const interlocked = await call({ verb: 'invoke', uri: demoUri, action: 'bump' })
check('S02', interlocked.ok === false && interlocked.code === 'INTERLOCKED' && interlocked.details?.rule === 'demo.locked', `interlock → ${interlocked.code} ${interlocked.details?.rule ?? ''}`)

// leases: human holds, ai cannot preempt
const leaseAcquired = await call({ verb: 'lease', op: 'acquire', scope: idemUri, ttl: '5s', purpose: 'test', actor: 'human' })
check('S07a', leaseAcquired.ok && typeof leaseAcquired.data.id === 'string', `human lease → ${leaseAcquired.code}`)
const aiPreempt = await call({ verb: 'lease', op: 'acquire', scope: idemUri, ttl: '5s', actor: 'ai' })
check('S07b', aiPreempt.ok === false && aiPreempt.code === 'LEASE_HELD', `ai preempt → ${aiPreempt.code}`)
const leaseBlocked = await call({ verb: 'invoke', uri: idemUri, action: 'bump' })
check('S07c', leaseBlocked.ok === false && leaseBlocked.code === 'LEASE_HELD', `write under foreign lease → ${leaseBlocked.code}`)
await call({ verb: 'lease', op: 'release', scope: leaseAcquired.data.id, actor: 'human' })
const afterRelease = await call({ verb: 'invoke', uri: idemUri, action: 'bump' })
check('S07d', afterRelease.ok, `after release → ${afterRelease.code}`)

const byId = await call({ verb: 'lease', op: 'acquire', scope: 'pm://dsh/skill/', ttl: '5s', purpose: 'by-id' })
const releasedById = await call({ verb: 'lease', op: 'release', id: byId.data.id })
check('S07f', byId.ok && releasedById.ok, `release by id → ${releasedById.code}`)

const shortLease = await call({ verb: 'lease', op: 'acquire', scope: 'pm://dsh/demo/', ttl: '40ms', actor: 'automation' })
await new Promise(resolve => setTimeout(resolve, 60))
const expired = hub.leases.holderOf('pm://dsh/demo/anything')
check('S07e', shortLease.ok && expired === undefined, 'lease expired and was released')

// budget
const budgetExec = { agent: agentList[1] }
const overBudget = await call({ verb: 'invoke', uri: idemUri, action: 'bump', budget: { maxRisk: 'R0' } }, budgetExec)
check('S06', overBudget.ok === false && overBudget.code === 'BUDGET_EXCEEDED', `budget maxRisk R0 on R1 → ${overBudget.code}`)

// audit trail
const audit = hub.store.events.filter(e => e.type === 'action_started' && e.uri === demoUri)
const finished = hub.store.events.filter(e => e.type === 'action_finished' && e.uri === demoUri)
check('S09', audit.length > 0 && finished.length > 0, `audit events started=${audit.length} finished=${finished.length}`)

// ── event stream and verbs ───────────────────────────────────────────────────
const watched = await call({ verb: 'watch', uri: idemUri })
check('W01', watched.ok && watched.data.watched === true && typeof watched.data.fromSeq === 'number', `watch → ${watched.code}`)
await call({ verb: 'invoke', uri: idemUri, action: 'bump' })
const streamed = await call({ verb: 'subscribe', since: watched.data.fromSeq, types: ['action_finished'] })
check('W02', streamed.ok && streamed.data.events.length > 0, `subscribe → ${streamed.code}, events=${streamed.data?.events?.length}`)
const resync = await call({ verb: 'subscribe', since: -1 })
check('W03', resync.ok === false && resync.code === 'RESYNC_REQUIRED', `stale cursor → ${resync.code}`)

const batchTarget = (await call({ verb: 'create', kind: 'dsh/demo', spec: { value: 0 } })).data.uri
const batchResult = await call({ verb: 'batch', ops: [{ verb: 'get', uri: batchTarget }, { verb: 'invoke', uri: batchTarget, action: 'bump' }] })
check('B01', batchResult.ok && batchResult.data.results.length === 2, `batch → ${batchResult.code}`)
const batchFail = await call({ verb: 'batch', ops: [{ verb: 'get', uri: batchTarget }, { verb: 'get', uri: 'pm://dsh/demo/nope' }] })
check('B02', batchFail.ok === false && batchFail.code === 'PARTIAL', `partial batch → ${batchFail.code}`)

const deleteTarget = (await call({ verb: 'create', kind: 'dsh/demo', spec: { value: 0 } })).data.uri
const deleted = await call({ verb: 'delete', uri: deleteTarget, approval: 'ap-del-1' })
const deletedAgain = await call({ verb: 'delete', uri: deleteTarget, approval: 'ap-del-2' })
check('D01', deleted.ok && deleted.data.deleted === true && deletedAgain.code === 'NOT_FOUND_OK', `delete → ${deleted.code}, again → ${deletedAgain.code}`)

// saga compensation
const sagaTarget = (await call({ verb: 'create', kind: 'dsh/demo', spec: { value: 0 } })).data.uri
const saga = await call({ verb: 'batch', mode: 'saga', ops: [
  { verb: 'invoke', uri: sagaTarget, action: 'inc' },
  { verb: 'get', uri: 'pm://dsh/demo/nope' },
] })
const sagaValue = hub.store.get(sagaTarget).status.value
check('B03', saga.ok === false && saga.code === 'PARTIAL' && saga.details.compensations.some(c => c.action === 'dec') && sagaValue === 0,
  `saga → ${saga.code}, compensations=${saga.details?.compensations?.length}, value=${sagaValue}`)

// new kinds are declared even without their backing service
let declaredOk = true
for (const kind of ['dsh/mcp', 'dsh/team', 'dsh/setting', 'dsh/command']) {
  const described = await call({ verb: 'describe', kind })
  if (!described.ok) declaredOk = false
}
check('K01', declaredOk, 'mcp/team/setting/command kinds describe cleanly')

// every provider's kind describe must agree with its implemented actions
const mismatches = []
for (const provider of hub.providers.values()) {
  const declared = provider.kindDescribe?.()?.actions
  if (declared === undefined) continue
  const implemented = Object.keys(provider.actions ?? {}).sort()
  const described = Object.keys(declared).sort()
  if (implemented.join(',') !== described.join(',')) mismatches.push(`${provider.kind}: [${described}] vs [${implemented}]`)
}
check('K02', mismatches.length === 0, mismatches.join('; ') || 'kind describe matches implemented actions')

// ── parallel workstream integration ─────────────────────────────────────────
// Pack runtime: bundled examples validate cleanly, bad manifests report errors.
const packs = await call({ verb: 'list', kind: 'dsh/pack', limit: 20 })
check('P01', packs.ok && packs.data.total === 5, `packs listed=${packs.data?.total}`)
const packUri = packs.data.items.find(item => item.id === 'bench')?.uri
const packValidate = await call({ verb: 'invoke', uri: packUri, action: 'validate' })
check('P02', packValidate.ok && packValidate.data.ok === true && packValidate.data.errors.length === 0,
  `validate bench → errors=${packValidate.data?.errors?.length}`)
const packBad = await call({ verb: 'invoke', uri: packUri, action: 'validate', args: { text: 'pack: broken\nversion: nope' } })
check('P03', packBad.ok && packBad.data.ok === false && packBad.data.errors.length > 0, `bad manifest → errors=${packBad.data?.errors?.length}`)

// Takeover state machine through the constant verbs.
const takeoverUri = 'pm://dsh/takeover/session-c'
const begin = await call({ verb: 'invoke', uri: takeoverUri, action: 'begin', args: { scope: 'pm://dsh/', ttl: '10s', title: 'test' } })
check('T01', begin.ok && typeof begin.data.leaseId === 'string', `takeover begin → ${begin.code}`)
const progress = await call({ verb: 'invoke', uri: takeoverUri, action: 'progress', args: { message: 'working', step: 1, of: 2 } })
const liveTakeover = await call({ verb: 'list', kind: 'dsh/takeover' })
check('T02', progress.ok && liveTakeover.data.total === 1, `progress → ${progress.code}, live=${liveTakeover.data?.total}`)
const endTakeover = await call({ verb: 'invoke', uri: takeoverUri, action: 'end', args: { summary: 'done' } })
// `end` is legal again from `celebrate`, so probe a transition that is not.
const illegalTakeover = await call({ verb: 'invoke', uri: takeoverUri, action: 'request_approval' })
check('T03', endTakeover.ok && ['PRECONDITION_FAILED', 'NOT_FOUND'].includes(illegalTakeover.code),
  `end → ${endTakeover.code}, illegal end → ${illegalTakeover.code}`)

// Binding modes gate writes.
const captured = await call({ verb: 'invoke', uri: 'pm://dsh/hub/self', action: 'capture' })
check('G01', captured.ok && captured.data.objects > 0, `capture → objects=${captured.data?.objects}`)
const shadowMode = await call({ verb: 'invoke', uri: 'pm://dsh/hub/self', action: 'set_binding', args: { mode: 'shadow' } })
const shadowWrite = await call({ verb: 'invoke', uri: demoUri, action: 'inc' })
check('G02', shadowMode.ok && shadowWrite.ok && shadowWrite.data?.shadow === true, `shadow write → ${shadowWrite.code}, shadow=${shadowWrite.data?.shadow}`)
const replayMode = await call({ verb: 'invoke', uri: 'pm://dsh/hub/self', action: 'set_binding', args: { mode: 'replay' } })
const replayWrite = await call({ verb: 'invoke', uri: demoUri, action: 'inc' })
check('G03', replayMode.ok && replayWrite.ok === false && replayWrite.code === 'PRECONDITION_FAILED', `replay write → ${replayWrite.code}`)
const backToReal = await call({ verb: 'invoke', uri: 'pm://dsh/hub/self', action: 'set_binding', args: { mode: 'real' } })
check('G04', backToReal.ok && hub.bindingMode === 'real', `restore → ${backToReal.code}/${hub.bindingMode}`)

// MCP projection exposes exactly the 12 spec tools and maps to hub verbs.
const mcpTools = hub.mcp.listTools()
check('X01', Array.isArray(mcpTools) && mcpTools.length === 12, `mcp tools=${mcpTools?.length}`)
const mcpGet = await hub.mcp.callTool('matter_get', { uri: demoUri }, baseExec)
check('X02', Array.isArray(mcpGet.content) && mcpGet.isError === false, `mcp matter_get → isError=${mcpGet.isError}`)

// HTTP/SSE projection mounts only with a web server, and the bus exposes it.
check('R01', hub.http !== undefined && hub.http.mounted === false && hub.http.base === '/pm',
  `http mounted=${hub.http?.mounted} base=${hub.http?.base}`)

// Registry provider is mounted even with no registry file.
const registryList = await call({ verb: 'list', kind: 'dsh/registry', limit: 10 })
const registryDescribe = await call({ verb: 'describe', kind: 'dsh/registry' })
check('R02', registryList.ok && registryList.data.total === 0 && registryDescribe.ok
  && ['verify', 'refresh', 'register'].every(name => registryDescribe.data.actions?.[name] !== undefined),
  `entries=${registryList.data?.total} actions=${Object.keys(registryDescribe.data?.actions ?? {}).join(',')}`)

// Web controls are projected as Matters with writable spec and async reconcile.
const controlsList = await call({ verb: 'list', kind: 'dsh/ui', limit: 50 })
const controlIds = (controlsList.data?.items ?? []).map(item => item.id).sort()
const EXPECTED_CONTROLS = 'agent-preset,draft,font-family,job,locale,main-panel,model,permission,prompt,rightbar,session-nav,session-title,sidebar,theme,turn,typography,workspace'
check('U01', controlsList.ok && controlsList.data?.total === 17 && controlIds.join(',') === EXPECTED_CONTROLS,
  `total=${controlsList.data?.total} controls=${controlIds.join(',')}`)
const controlGet = await call({ verb: 'get', uri: 'pm://dsh/ui/theme', view: 'full' })
check('U02', controlGet.ok && controlGet.data?.spec !== undefined
  && controlGet.data?.status?.revision !== undefined
  && controlGet.data?.meta?.observedGeneration !== undefined,
  `revision=${controlGet.data?.status?.revision} observed=${controlGet.data?.meta?.observedGeneration}`)
const controlDescribe = await call({ verb: 'describe', uri: 'pm://dsh/ui/theme' })
check('U03', controlDescribe.ok && controlDescribe.data?.fields?.['spec.preference'] !== undefined,
  `fields=${Object.keys(controlDescribe.data?.fields ?? {}).join(',')}`)
const controlUpdate = await call({ verb: 'update', uri: 'pm://dsh/ui/theme', spec: { preference: 'dark' }, actor: 'human' })
const afterUpdate = await call({ verb: 'get', uri: 'pm://dsh/ui/theme', view: 'full' })
check('U04', controlUpdate.ok && afterUpdate.data?.spec?.preference === 'dark'
  && afterUpdate.data?.status?.revision === 1 && afterUpdate.data?.status?.applied === false
  && afterUpdate.data?.meta?.quality === 'uncertain',
  `spec=${afterUpdate.data?.spec?.preference} revision=${afterUpdate.data?.status?.revision} quality=${afterUpdate.data?.meta?.quality}`)
const sessionDescribe = await call({ verb: 'describe', kind: 'dsh/session' })
check('U17', sessionDescribe.ok && sessionDescribe.data?.actions?.create !== undefined
  && sessionDescribe.data?.actions?.prompt !== undefined
  && sessionDescribe.data?.actions?.tail !== undefined,
  `session actions=${Object.keys(sessionDescribe.data?.actions ?? {}).join(',')}`)

const controlPending = hub.controls.pendingForClient(0)
check('U05', controlPending.some(entry => entry.id === 'theme' && entry.revision === 1), `pending=${controlPending.length}`)
check('U06', hub.channel !== undefined && hub.channel.mounted === false, 'channel degrades without webServer/connection')
{
  // The Web server may load after the plugin applies: the deferred mount
  // must register `/pm-rpc` and the `/pm` projections on the live server.
  const webRoutes = new Map()
  const webServer = {
    register(route) {
      webRoutes.set(route.path, route)
      return () => { webRoutes.delete(route.path) }
    },
  }
  const webScope = {
    get(name) { return name === 'webServer' ? webServer : ctx.get(name) },
    effect(fn) { const d = fn(); if (d) effects.push(d); return d },
    on() { return () => {} },
    emit() {},
    logger: ctx.logger,
  }
  for (const mount of webInjections) mount(webScope)
  check('U06b', hub.channel?.mounted === true && webRoutes.has('/pm-rpc')
    && webRoutes.has('/pm/status') && webRoutes.has('/pm/events')
    && webInjections.length === 1,
    `routes=${[...webRoutes.keys()].sort().join(',')}`)
}
// Every control must describe its writable fields; action controls expose actions.
const describedAll = []
for (const id of EXPECTED_CONTROLS.split(',')) {
  const one = await call({ verb: 'describe', uri: `pm://dsh/ui/${id}` })
  describedAll.push({ id, ok: one.ok, fields: one.data?.fields ?? {}, actions: one.data?.actions ?? {} })
}
check('U11', describedAll.every(entry => entry.ok && Object.keys(entry.fields).length > 0),
  `described=${describedAll.filter(entry => entry.ok).length}/17`)
const actionsOf = id => Object.keys(describedAll.find(entry => entry.id === id)?.actions ?? {}).sort().join(',')
check('U12', actionsOf('turn') === 'cancel,refresh' && actionsOf('prompt') === 'refresh,send'
  && actionsOf('session-nav') === 'open,refresh' && actionsOf('job') === 'kill,refresh'
  && actionsOf('theme') === 'refresh'
  && actionsOf('workspace') === 'archive,fork,new,pin,refresh,unpin',
  `turn=${actionsOf('turn')} prompt=${actionsOf('prompt')} workspace=${actionsOf('workspace')} theme=${actionsOf('theme')}`)
const queuedAction = await call({ verb: 'invoke', uri: 'pm://dsh/ui/turn', action: 'cancel', actor: 'human' })
const queuedEntries = hub.controls.actionsForClient()
check('U13', queuedAction.ok && queuedEntries.some(entry => entry.action === 'cancel' && entry.risk === 'R1'),
  `queued=${queuedEntries.length}`)
const predicted = await call({ verb: 'invoke', uri: 'pm://dsh/ui/turn', action: 'cancel', actor: 'human', dryRun: true })
check('U16', predicted.ok && predicted.data?.prediction?.effects?.length > 0
  && predicted.data?.prediction?.risk === 'R1',
  `prediction=${JSON.stringify(predicted.data?.prediction)}`)
const unknownAction = await call({ verb: 'invoke', uri: 'pm://dsh/ui/theme', action: 'cancel', actor: 'human' })
check('U14', unknownAction.ok === false && unknownAction.code === 'NOT_SUPPORTED', `unknown action → ${unknownAction.code}`)
hub.controls.settleAction(queuedEntries[queuedEntries.length - 1].key)
check('U15', hub.controls.actionsForClient().length === 0, 'action settled')
const noopWrite = await call({ verb: 'update', uri: 'pm://dsh/ui/theme', spec: { preference: 'dark' }, actor: 'human' })
check('U07', noopWrite.ok && noopWrite.data?.changed === false && hub.controls.get('theme').revision === 1,
  `no-op keeps revision=${hub.controls.get('theme').revision} envelope=${JSON.stringify(noopWrite.data)}`)
const refreshed = await call({ verb: 'invoke', uri: 'pm://dsh/ui/theme', action: 'refresh' })
check('U08', refreshed.ok && hub.controls.get('theme').revision === 2, `refresh revision=${hub.controls.get('theme').revision}`)
const reported = await call({ verb: 'get', uri: 'pm://dsh/ui/theme', view: 'full' })
const applied = hub.controls.report('theme', { preference: 'dark' }, hub.controls.get('theme').revision)
await hub.sync({}, { force: true })
const converged = await call({ verb: 'get', uri: 'pm://dsh/ui/theme', view: 'full' })
check('U09', applied.ok && converged.data?.status?.applied === true
  && converged.data?.meta?.observedGeneration === converged.data.meta.generation
  && converged.data?.meta?.quality === 'good'
  && hub.controls.pendingForClient(0).length === 0,
  `observed=${converged.data?.meta?.observedGeneration} generation=${converged.data?.meta?.generation} quality=${converged.data?.meta?.quality}`)
check('U10', reported.ok && reported.data?.status?.applied === false, 'observation is reported before the client applies')

// Telemetry snapshot is surfaced on the hub object.
const telemetryHub = await call({ verb: 'get', uri: 'pm://dsh/hub/self', view: 'full' })
check('N01', Array.isArray(telemetryHub.data.status.telemetry?.lines) && telemetryHub.data.status.telemetry.lines.length > 0,
  `telemetry lines=${telemetryHub.data?.status?.telemetry?.lines?.length}`)

// Hub sync profiling: one forced reconcile reports per-provider durations, so
// action latency can be attributed to a provider instead of guessed at.
const syncProfile = await call({ verb: 'invoke', uri: 'pm://dsh/hub/self', action: 'sync_profile', args: {} })
const profileRows = Array.isArray(syncProfile.data?.providers) ? syncProfile.data.providers : []
const sortedDesc = profileRows.every((row, index) => index === 0 || profileRows[index - 1].ms >= row.ms)
check('N02', syncProfile.ok && Number.isFinite(syncProfile.data?.totalMs)
  && profileRows.length > 0 && profileRows.every(row => typeof row.kind === 'string' && Number.isFinite(row.ms))
  && sortedDesc,
  `totalMs=${syncProfile.data?.totalMs} providers=${profileRows.length} sorted=${sortedDesc}`)
const slowest = profileRows[0]?.ms ?? 0
check('N02b', syncProfile.data?.totalMs <= 5_000 && slowest <= syncProfile.data?.totalMs,
  `slowest=${slowest}ms total=${syncProfile.data?.totalMs}ms`)

// get honours the requested view
const briefGet = await call({ verb: 'get', uri: demoUri, view: 'brief' })
const fullGet = await call({ verb: 'get', uri: demoUri, view: 'full' })
check('V02', briefGet.ok && briefGet.data.meta === undefined && fullGet.data.meta !== undefined,
  `brief has meta=${briefGet.data?.meta !== undefined}, full has meta=${fullGet.data?.meta !== undefined}`)

// exact-sync providers drop objects they stop reporting
const endedTakeover = await call({ verb: 'invoke', uri: 'pm://dsh/takeover/session-c', action: 'end', args: { summary: 'done' } })
await new Promise(resolve => setTimeout(resolve, 1700))
await hub.sync({}, { force: true })
const takeoverAfterEnd = await call({ verb: 'list', kind: 'dsh/takeover' })
check('T04', endedTakeover.ok && takeoverAfterEnd.data.total === 0,
  `after end+settle → ${endedTakeover.code}, live takeovers=${takeoverAfterEnd.data?.total}`)

// views are lossless
let viewOk = true
for (const view of ['brief', 'spec', 'status', 'full']) {
  const listed = await call({ verb: 'list', view })
  if (!listed.ok || JSON.stringify(listed).includes('undefined')) viewOk = false
}
check('V01', viewOk, 'all list views return lossless JSON')

// hub status
const hubSelf = await call({ verb: 'get', uri: 'pm://dsh/hub/self', view: 'full' })
check('H01', hubSelf.ok && hubSelf.data.status.kinds.length >= 18 && typeof hubSelf.data.status.stats.objects === 'number', `hub kinds=${hubSelf.data?.status?.kinds?.length} objects=${hubSelf.data?.status?.stats?.objects}`)
check('M01', hubSelf.ok && Object.keys(hubSelf.data.status.metrics?.calls ?? {}).length > 0 && (hubSelf.data.status.metrics.codes.OK ?? 0) > 0,
  `metrics calls=${Object.keys(hubSelf.data?.status?.metrics?.calls ?? {}).join(',')}`)

// ── summary ──────────────────────────────────────────────────────────────────
const failed = results.filter(item => !item.ok)
console.log(`\n${results.length - failed.length}/${results.length} conformance checks passed`)
if (failed.length > 0) {
  console.log('FAILED:', failed.map(item => item.id).join(', '))
  process.exitCode = 1
}
