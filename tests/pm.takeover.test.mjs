#!/usr/bin/env node
/**
 * Offline acceptance test for pm/takeover.js (UI takeover / hand-back, 08 §8.4.2).
 *
 * Run with: "$DSH_NODE_EXECUTABLE" /opt/dsh/Basic/pm.takeover.test.mjs
 * Prints PASS/FAIL per check and exits 1 if any check fails.
 */

import assert from 'node:assert/strict'

import { makeUri } from '../packages/core/src/core.js'
import {
  TAKEOVER_EVENT,
  TAKEOVER_PHASES,
  TAKEOVER_TRANSITIONS,
  createTakeoverRegistry,
  parseTakeoverTtl,
  takeoverProvider,
} from '../packages/host/src/takeover.js'

const HUB = {}
const SETTLE_AHEAD_MS = 5_000 // > default celebrate window (1.5 s), << every deliberately long TTL

const ctx = {
  emitted: [],
  throwOnEmit: false,
  emit(event, payload) {
    this.emitted.push({ event, payload })
    if (this.throwOnEmit) throw new Error('emit boom')
  },
}

const registry = createTakeoverRegistry(ctx)

let passed = 0
const failures = []

async function check(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`PASS  ${name}`)
  } catch (error) {
    failures.push({ name, error })
    console.log(`FAIL  ${name}: ${error?.message ?? error}`)
  }
}

const eventsFor = session => ctx.emitted.filter(item => item.event === TAKEOVER_EVENT && item.payload?.session === session)
const lastEventFor = session => eventsFor(session).at(-1)?.payload
const settle = () => registry.sweep(Date.now() + SETTLE_AHEAD_MS)

// ── pure helpers ──────────────────────────────────────────────────────────

await check('TTL parser accepts 30s/5m/1h and numbers, rejects junk', () => {
  assert.equal(parseTakeoverTtl('30s'), 30_000)
  assert.equal(parseTakeoverTtl('5m'), 300_000)
  assert.equal(parseTakeoverTtl('1h'), 3_600_000)
  assert.equal(parseTakeoverTtl(250), 250)
  assert.equal(parseTakeoverTtl('1500ms'), 1500)
  assert.equal(parseTakeoverTtl('1.5s'), 1500)
  for (const bad of [undefined, null, '', 'soon', '10', 0, -5, NaN]) {
    assert.equal(parseTakeoverTtl(bad), undefined, `expected ${String(bad)} to be rejected`)
  }
})

await check('phase + transition tables cover 08 §8.4.2', () => {
  assert.deepEqual([...TAKEOVER_PHASES], ['idle', 'takeover', 'working', 'awaiting', 'celebrate', 'standby', 'interrupted'])
  assert.deepEqual(TAKEOVER_TRANSITIONS.begin.from, ['idle', 'interrupted'])
  assert.equal(TAKEOVER_TRANSITIONS.begin.to, 'takeover')
  assert.deepEqual(TAKEOVER_TRANSITIONS.progress.from, ['takeover', 'working', 'standby', 'celebrate'])
  assert.deepEqual(TAKEOVER_TRANSITIONS.approve.from, ['awaiting'])
  assert.deepEqual(TAKEOVER_TRANSITIONS.reject.from, ['awaiting'])
  assert.equal(TAKEOVER_TRANSITIONS.reject.to, 'standby')
  assert.deepEqual(TAKEOVER_TRANSITIONS.interrupt.from, ['takeover', 'working', 'awaiting', 'standby', 'celebrate'])
})

// ── begin validation ──────────────────────────────────────────────────────

await check('begin without ttl → INVALID_ARGUMENT', () => {
  const res = registry.begin('missing-ttl', { scope: 'pm://eda/' })
  assert.equal(res.ok, false)
  assert.equal(res.code, 'INVALID_ARGUMENT')
  assert.match(res.message, /ttl/i)
  assert.equal(registry.get('missing-ttl').phase, 'idle')
})

await check('begin without scope → INVALID_ARGUMENT', () => {
  const res = registry.begin('missing-scope', { ttl: '5m' })
  assert.equal(res.ok, false)
  assert.equal(res.code, 'INVALID_ARGUMENT')
  assert.match(res.message, /scope/i)
})

// ── happy path: begin → progress → requestApproval → approve → end ────────

const SESSION = 'session-happy'
let leaseId
let expiresAtMs

await check('idle before begin, then begin → takeover with lease + TTL', () => {
  assert.deepEqual(registry.get(SESSION), { session: SESSION, phase: 'idle' })

  const res = registry.begin(SESSION, {
    scope: 'pm://eda/',
    ttl: '10m',
    title: 'Rebuild 3V3',
    message: 'Taking over the PCB editor',
    agent: 'Antigravity',
  })
  assert.equal(res.ok, true)
  assert.equal(res.code, 'OK')
  assert.equal(res.data.phase, 'takeover')
  assert.match(res.data.leaseId, /^takeover-\d+$/)
  leaseId = res.data.leaseId
  expiresAtMs = res.data.expiresAtMs
  assert.equal(res.data.expiresAt, new Date(expiresAtMs).toISOString())

  const snap = registry.get(SESSION)
  assert.equal(snap.phase, 'takeover')
  assert.equal(snap.scope, 'pm://eda/')
  assert.equal(snap.title, 'Rebuild 3V3')
  assert.equal(snap.message, 'Taking over the PCB editor')
  assert.equal(snap.agent, 'Antigravity')
  assert.equal(snap.leaseId, leaseId)
  assert.equal(snap.expiresAt, new Date(expiresAtMs).toISOString())
  assert.ok(snap.expiresAtMs > Date.now() + 9 * 60_000)

  const beginEvents = eventsFor(SESSION)
  assert.equal(beginEvents.length, 1)
  assert.equal(beginEvents[0].event, TAKEOVER_EVENT)
  const event = beginEvents[0].payload
  assert.equal(event.phase, 'takeover')
  assert.equal(event.previous, 'idle')
  assert.equal(event.uri, makeUri('takeover', SESSION))
  assert.equal(event.leaseId, leaseId)
})

await check('progress → working, records step/of/message', () => {
  const res = registry.progress(SESSION, { message: 'Rerouting 3V3', step: 3, of: 7 })
  assert.equal(res.ok, true)
  assert.equal(res.data.phase, 'working')
  const snap = registry.get(SESSION)
  assert.equal(snap.phase, 'working')
  assert.equal(snap.message, 'Rerouting 3V3')
  assert.equal(snap.step, 3)
  assert.equal(snap.of, 7)
  assert.equal(snap.leaseId, leaseId)
  assert.equal(snap.expiresAt, new Date(expiresAtMs).toISOString())
  assert.equal(lastEventFor(SESSION).previous, 'takeover')
  assert.equal(lastEventFor(SESSION).phase, 'working')
})

await check('requestApproval → awaiting, records plan', () => {
  const res = registry.requestApproval(SESSION, { plan: 'pm://hub/plan/pl-3f2' })
  assert.equal(res.ok, true)
  assert.equal(res.data.phase, 'awaiting')
  const snap = registry.get(SESSION)
  assert.equal(snap.phase, 'awaiting')
  assert.equal(snap.plan, 'pm://hub/plan/pl-3f2')
  assert.equal(snap.step, 3)
  assert.equal(snap.of, 7)
})

await check('approve → transient celebrate with completion timestamp, settles to working', () => {
  const res = registry.approve(SESSION)
  assert.equal(res.ok, true)
  assert.equal(res.data.phase, 'celebrate')
  assert.equal(res.data.completion.kind, 'approved')
  assert.equal(res.data.completion.ok, true)
  assert.equal(res.data.completion.plan, 'pm://hub/plan/pl-3f2')
  const stamped = Date.parse(res.data.completion.at)
  assert.ok(Number.isFinite(stamped) && Math.abs(stamped - Date.now()) < 60_000)

  const changes = settle()
  assert.ok(changes.length >= 1)
  const settled = changes.find(change => change.session === SESSION)
  assert.ok(settled !== undefined)
  assert.equal(settled.phase, 'working')
  assert.equal(settled.previous, 'celebrate')
  assert.equal(settled.reason, 'celebrate-elapsed')
  assert.equal(registry.get(SESSION).phase, 'working')
  assert.equal(registry.get(SESSION).completion, undefined)
})

await check('end → celebrate with completion summary, settles to idle', () => {
  const res = registry.end(SESSION, { summary: 'Rebuilt 3V3', ok: true })
  assert.equal(res.ok, true)
  assert.equal(res.data.phase, 'celebrate')
  assert.equal(res.data.completion.kind, 'ended')
  assert.equal(res.data.completion.ok, true)
  assert.equal(res.data.completion.summary, 'Rebuilt 3V3')
  assert.ok(Number.isFinite(Date.parse(res.data.completion.at)))

  const changes = settle()
  assert.ok(changes.some(change => change.session === SESSION && change.phase === 'idle'))
  assert.deepEqual(registry.get(SESSION), { session: SESSION, phase: 'idle' })
  assert.ok(eventsFor(SESSION).some(item => item.payload.phase === 'idle' && item.payload.previous === 'celebrate'))
})

// ── illegal transitions / interruption / TTL ──────────────────────────────

await check('end from idle → PRECONDITION_FAILED with details.phase', () => {
  const res = registry.end('never-started')
  assert.equal(res.ok, false)
  assert.equal(res.code, 'PRECONDITION_FAILED')
  assert.equal(res.details.phase, 'idle')
  assert.ok(Array.isArray(res.details.allowed))
  assert.ok(res.details.allowed.includes('standby'))
  assert.match(res.message, /idle/)
})

await check('illegal requestApproval from idle and progress from idle → PRECONDITION_FAILED', () => {
  for (const [action, res] of [
    ['requestApproval', registry.requestApproval('never-started', {})],
    ['progress', registry.progress('never-started', { message: 'x' })],
    ['approve', registry.approve('never-started')],
  ]) {
    assert.equal(res.ok, false, action)
    assert.equal(res.code, 'PRECONDITION_FAILED', action)
    assert.equal(res.details.phase, 'idle', action)
  }
})

await check('requestApproval from takeover (before working) is illegal', () => {
  const started = registry.begin('early-approval', { scope: 'pm://x/', ttl: '5m' })
  assert.equal(started.ok, true)
  const res = registry.requestApproval('early-approval', { plan: 'pm://hub/plan/pl-early' })
  assert.equal(res.ok, false)
  assert.equal(res.code, 'PRECONDITION_FAILED')
  assert.equal(res.details.phase, 'takeover')
  assert.ok(res.details.allowed.includes('working'))
  registry.end('early-approval', { summary: 'cleanup', ok: true })
  settle()
})

await check('TTL expiry → interrupted + reason ttl-expired, emitted as an event', () => {
  const before = ctx.emitted.length
  const started = registry.begin('ttl-session', { scope: 'pm://lab/', ttl: '50ms', title: 'Short lease' })
  assert.equal(started.ok, true)
  assert.ok(started.data.expiresAtMs <= Date.now() + 1000)

  const changes = registry.sweep(Date.now() + 1000)
  assert.equal(changes.length, 1)
  assert.equal(changes[0].session, 'ttl-session')
  assert.equal(changes[0].phase, 'interrupted')
  assert.equal(changes[0].reason, 'ttl-expired')

  const snap = registry.get('ttl-session')
  assert.equal(snap.phase, 'interrupted')
  assert.equal(snap.interruption.reason, 'ttl-expired')
  assert.ok(Number.isFinite(Date.parse(snap.interruption.at)))
  assert.equal(snap.leaseId, started.data.leaseId)

  const emitted = ctx.emitted.slice(before).filter(item => item.event === TAKEOVER_EVENT && item.payload.session === 'ttl-session')
  assert.ok(emitted.some(item => item.payload.phase === 'interrupted' && item.payload.reason === 'ttl-expired'))
  assert.equal(registry.sweep(Date.now() + 1000).length, 0, 'already-interrupted sessions must not emit again')
})

await check('interrupt sets phase interrupted with the human reason', () => {
  assert.equal(registry.begin('interrupt-session', { scope: 'pm://eda/', ttl: '10m' }).ok, true)
  assert.equal(registry.progress('interrupt-session', { message: 'placing parts', step: 1, of: 9 }).ok, true)
  const res = registry.interrupt('interrupt-session', { reason: 'user pressed take back' })
  assert.equal(res.ok, true)
  assert.equal(res.data.phase, 'interrupted')
  assert.equal(res.data.interruption.reason, 'user pressed take back')
  const snap = registry.get('interrupt-session')
  assert.equal(snap.phase, 'interrupted')
  assert.equal(snap.interruption.reason, 'user pressed take back')
  assert.equal(lastEventFor('interrupt-session').reason, 'user pressed take back')
})

await check('reject → standby (no celebration), then end from standby', () => {
  assert.equal(registry.begin('reject-session', { scope: 'pm://eda/', ttl: '10m' }).ok, true)
  assert.equal(registry.progress('reject-session', { message: 'draft', step: 1, of: 2 }).ok, true)
  assert.equal(registry.requestApproval('reject-session', { plan: 'pm://hub/plan/pl-r' }).ok, true)
  const rejected = registry.reject('reject-session', { reason: 'not now' })
  assert.equal(rejected.ok, true)
  assert.equal(rejected.data.phase, 'standby')
  assert.equal(registry.get('reject-session').plan, undefined)
  assert.equal(registry.end('reject-session', { summary: 'backed out', ok: false }).ok, true)
  settle()
  assert.equal(registry.get('reject-session').phase, 'idle')
})

// ── ctx.emit must never break the state machine ───────────────────────────

await check('ctx.emit throwing does not break transitions (listeners still fire)', () => {
  ctx.throwOnEmit = true
  try {
    assert.equal(registry.begin('emit-session', { scope: 'pm://x/', ttl: '1m' }).ok, true)
    const progressed = registry.progress('emit-session', { message: 'still working', step: 2, of: 4 })
    assert.equal(progressed.ok, true)
    assert.equal(progressed.data.phase, 'working')
    const illegal = registry.end('does-not-exist')
    assert.equal(illegal.code, 'PRECONDITION_FAILED')
    assert.equal(registry.get('emit-session').phase, 'working')
  } finally {
    ctx.throwOnEmit = false
  }
})

await check('onChange notifies, a throwing listener is isolated, detach stops notifications', () => {
  const seen = []
  let throwOnListener = false
  const detach = registry.onChange(payload => {
    seen.push(payload.phase)
    if (throwOnListener) throw new Error('listener boom')
  })
  assert.equal(typeof detach, 'function')

  assert.equal(registry.begin('listener-session', { scope: 'pm://x/', ttl: '1m' }).ok, true)
  assert.equal(seen.at(-1), 'takeover')

  throwOnListener = true
  assert.equal(registry.progress('listener-session', { message: 'go', step: 1, of: 2 }).ok, true)
  throwOnListener = false
  assert.equal(registry.get('listener-session').phase, 'working')
  assert.equal(seen.at(-1), 'working')

  const count = seen.length
  detach()
  assert.equal(registry.end('listener-session', { summary: 'done', ok: true }).ok, true)
  assert.equal(seen.length, count, 'detached listener must not be called again')
  settle()
})

await check('session_control adapter maps ops and derives the session from exec', () => {
  const begun = registry.sessionControl({ op: 'takeover_begin', scope: 'pm://eda/', ttl: '2m' }, { session: 'ctrl-session' })
  assert.equal(begun.ok, true)
  assert.equal(begun.data.phase, 'takeover')
  assert.equal(registry.sessionControl({ op: 'progress', message: 'step', step: 1, of: 3 }, { session: 'ctrl-session' }).data.phase, 'working')
  assert.equal(registry.sessionControl({ op: 'request_approval', plan: 'pm://hub/plan/pl-c' }, { session: 'ctrl-session' }).data.phase, 'awaiting')
  assert.equal(registry.sessionControl({ op: 'approve' }, { session: 'ctrl-session' }).data.phase, 'celebrate')
  settle()
  assert.equal(registry.sessionControl({ op: 'takeover_end', summary: 'ok', ok: true }, { session: 'ctrl-session' }).ok, true)
  settle()
  assert.equal(registry.get('ctrl-session').phase, 'idle')

  // MCP-style call shape: payload first, exec second.
  const mcpStyle = registry.begin({ op: 'takeover_begin', scope: 'pm://x/', ttl: '1m' }, { session: 'mcp-style-session' })
  assert.equal(mcpStyle.ok, true)
  assert.equal(registry.get('mcp-style-session').phase, 'takeover')
  registry.interrupt('mcp-style-session', { reason: 'cleanup' })

  const unknown = registry.sessionControl({ op: 'nope' }, { session: 'ctrl-session' })
  assert.equal(unknown.ok, false)
  assert.equal(unknown.code, 'NOT_SUPPORTED')
})

// ── provider ──────────────────────────────────────────────────────────────

const provider = takeoverProvider(HUB, registry)
const ACTION_NAMES = ['approve', 'begin', 'end', 'interrupt', 'progress', 'reject', 'request_approval'].sort()

await check('provider contract: kind, traits, actionSpecs, actions and kindDescribe agree', () => {
  assert.equal(provider.kind, 'takeover')
  assert.equal(provider.title, 'AI takeover session')
  assert.deepEqual([...provider.traits], ['Describable', 'Lifecycle'])
  assert.deepEqual(Object.keys(provider.actions).sort(), ACTION_NAMES)
  assert.deepEqual(Object.keys(provider.actionSpecs).sort(), ACTION_NAMES)
  const kind = provider.kindDescribe()
  assert.equal(kind.reconcile, 'direct')
  assert.deepEqual(Object.keys(kind.actions).sort(), Object.keys(provider.actions).sort(), 'kindDescribe keys must equal actions keys exactly')

  for (const name of ACTION_NAMES) {
    assert.equal(provider.actionSpecs[name].returns, 'result', name)
    assert.deepEqual([...provider.actionSpecs[name].allowedIn], ['*'], name)
    assert.equal(provider.actionSpecs[name].compensate, 'none', name)
  }
  assert.equal(provider.actionSpecs.begin.risk, 'R1')
  assert.equal(provider.actionSpecs.begin.idempotent, false)
  assert.equal(provider.actionSpecs.progress.risk, 'R0')
  for (const name of ['request_approval', 'approve', 'reject', 'end', 'interrupt']) {
    assert.equal(provider.actionSpecs[name].risk, 'R1', name)
  }
  assert.equal(typeof provider.sessionControl, 'function')
  assert.equal(provider.registry, registry)
})

await check('provider list(): one Matter per live takeover, none for idle sessions', () => {
  const matters = provider.list(HUB, {})
  assert.ok(Array.isArray(matters) && matters.length > 0)
  assert.ok(matters.every(m => m.kind === 'dsh/takeover'))
  assert.ok(matters.every(m => m.status.phase !== 'idle'))
  assert.ok(matters.every(m => m.uri === makeUri('takeover', m.id)))
  assert.ok(!matters.some(m => m.id === 'never-started'), 'idle sessions are not listed')
  assert.ok(!matters.some(m => m.id === SESSION), 'ended session is not listed')

  const matter = matters.find(m => m.id === 'interrupt-session')
  assert.ok(matter !== undefined)
  assert.equal(matter.uri, makeUri('takeover', 'interrupt-session'))
  assert.equal(matter.label, 'takeover interrupt-session')
  assert.deepEqual([...matter.traits], ['Describable', 'Lifecycle'])
  assert.equal(matter.spec.scope, 'pm://eda/')
  assert.equal(matter.status.phase, 'interrupted')
  assert.match(matter.status.leaseId, /^takeover-\d+$/)
  assert.ok(Number.isFinite(Date.parse(matter.status.expiresAt)))
  assert.equal(matter.status.interruption.reason, 'user pressed take back')
  assert.deepEqual(matter.relations, [{ role: 'belongs_to', uri: 'pm://dsh/hub/self' }])
  assert.equal(matter.meta.source, 'takeover')
})

await check('provider get(): live matter, undefined for idle/unknown', () => {
  const live = provider.get(HUB, 'interrupt-session')
  assert.equal(live.kind, 'dsh/takeover')
  assert.equal(live.id, 'interrupt-session')
  assert.equal(live.status.phase, 'interrupted')
  assert.equal(provider.get(HUB, 'never-started'), undefined)
  assert.equal(provider.get(HUB, 'unknown-session'), undefined)
})

await check('provider describe(): fields, state machine, actions and examples', async () => {
  const matter = provider.get(HUB, 'interrupt-session')
  const detail = await provider.describe(HUB, 'interrupt-session', matter)
  assert.equal(detail.reconcile, 'direct')
  assert.deepEqual(Object.keys(detail.actions).sort(), ACTION_NAMES)
  assert.ok(detail.fields['status.phase'] !== undefined)
  assert.ok(detail.fields['status.leaseId'] !== undefined)
  assert.ok(detail.stateMachine.states.includes('celebrate'))
  assert.deepEqual(detail.stateMachine.transitions.begin.from, ['idle', 'interrupted'])
  assert.equal(detail.stateMachine.transitions.end.settlesTo, 'idle')
  assert.equal(detail.stateMachine.transitions.approve.settlesTo, 'working')
  assert.ok(Array.isArray(detail.examples) && detail.examples.length > 0)
  assert.equal(detail.actions.progress.args.step.type, 'number')
})

await check('provider actions: begin/progress/request_approval/approve/end return envelopes', async () => {
  const uri = makeUri('takeover', 'provider-session')
  const matter = { id: 'provider-session', uri }

  const begun = await provider.actions.begin(HUB, matter, { scope: 'pm://eda/', ttl: '5m', title: 'Provider takeover', agent: 'Claude' })
  assert.equal(begun.ok, true)
  assert.equal(begun.code, 'OK')
  assert.equal(begun.uri, uri)
  assert.equal(begun.data.phase, 'takeover')
  assert.match(begun.data.leaseId, /^takeover-\d+$/)
  assert.ok(Number.isFinite(Date.parse(begun.data.expiresAt)))

  const progressed = await provider.actions.progress(HUB, matter, { message: 'placing', step: 2, of: 5 })
  assert.equal(progressed.ok, true)
  assert.equal(progressed.data.phase, 'working')
  assert.equal(progressed.data.step, 2)
  assert.equal(progressed.data.of, 5)

  const asked = await provider.actions.request_approval(HUB, matter, { plan: 'pm://hub/plan/pl-p' })
  assert.equal(asked.ok, true)
  assert.equal(asked.data.phase, 'awaiting')
  assert.equal(asked.data.plan, 'pm://hub/plan/pl-p')

  const approved = await provider.actions.approve(HUB, matter, {})
  assert.equal(approved.ok, true)
  assert.equal(approved.data.phase, 'celebrate')
  assert.equal(approved.data.completion.kind, 'approved')
  settle()
  assert.equal(provider.get(HUB, 'provider-session').status.phase, 'working')

  const ended = await provider.actions.end(HUB, matter, { summary: 'all done', ok: true })
  assert.equal(ended.ok, true)
  assert.equal(ended.code, 'OK')
  assert.equal(ended.data.phase, 'celebrate')
  assert.equal(ended.data.completion.kind, 'ended')
  assert.equal(ended.data.completion.summary, 'all done')
})

await check('provider actions: interrupt from celebrate returns an envelope', async () => {
  const uri = makeUri('takeover', 'provider-session')
  const matter = { id: 'provider-session', uri }
  const interrupted = await provider.actions.interrupt(HUB, matter, { reason: 'human took over' })
  assert.equal(interrupted.ok, true)
  assert.equal(interrupted.uri, uri)
  assert.equal(interrupted.data.phase, 'interrupted')
  assert.equal(interrupted.data.interruption.reason, 'human took over')
  const listed = provider.list(HUB, {}).find(m => m.id === 'provider-session')
  assert.equal(listed.status.phase, 'interrupted')
})

await check('provider actions: reject path returns standby, end then settles to idle', async () => {
  const uri = makeUri('takeover', 'provider-reject')
  const matter = { id: 'provider-reject', uri }
  assert.equal((await provider.actions.begin(HUB, matter, { scope: 'pm://x/', ttl: '5m' })).data.phase, 'takeover')
  assert.equal((await provider.actions.progress(HUB, matter, { message: 'draft', step: 1, of: 2 })).data.phase, 'working')
  assert.equal((await provider.actions.request_approval(HUB, matter, { plan: 'pm://hub/plan/pl-pr' })).data.phase, 'awaiting')
  const rejected = await provider.actions.reject(HUB, matter, { reason: 'later' })
  assert.equal(rejected.ok, true)
  assert.equal(rejected.data.phase, 'standby')

  const ended = await provider.actions.end(HUB, matter, { summary: 'abandoned', ok: false })
  assert.equal(ended.ok, true)
  assert.equal(ended.data.phase, 'celebrate')
  assert.equal(ended.data.completion.ok, false)
  settle()
  assert.equal(provider.get(HUB, 'provider-reject'), undefined)
})

await check('provider actions: failures are envelopes, not throws', async () => {
  const missing = await provider.actions.begin(HUB, { id: 'no-ttl-action', uri: makeUri('takeover', 'no-ttl-action') }, { scope: 'pm://x/' })
  assert.equal(missing.ok, false)
  assert.equal(missing.code, 'INVALID_ARGUMENT')

  const illegal = await provider.actions.end(HUB, { id: 'never-started', uri: makeUri('takeover', 'never-started') }, {})
  assert.equal(illegal.ok, false)
  assert.equal(illegal.code, 'PRECONDITION_FAILED')
  assert.equal(illegal.details.phase, 'idle')

  const illegalInterrupt = await provider.actions.interrupt(HUB, { id: 'interrupt-session', uri: makeUri('takeover', 'interrupt-session') }, {})
  assert.equal(illegalInterrupt.ok, false)
  assert.equal(illegalInterrupt.code, 'PRECONDITION_FAILED')
  assert.equal(illegalInterrupt.details.phase, 'interrupted')
})

// ──────────────────────────────────────────────────────────────── report ──

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length > 0) {
  for (const { name, error } of failures) console.error(`FAILED: ${name}\n  ${error?.stack ?? error}`)
  process.exitCode = 1
} else {
  console.log('ALL TAKEOVER CHECKS PASSED')
}
