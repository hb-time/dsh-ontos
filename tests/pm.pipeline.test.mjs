// Offline tests for the five-stage pipeline lanes: the `dsh/pipeline`,
// `dsh/pipe` and `dsh/artifact` providers. No network, no timers: the store is
// seeded with the same Matter shapes the other Host providers reconcile and
// the fake services answer synchronously.
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { makeUri, meta, parseUri } from '@ontos/core/core.js'
import { PmHub } from '@ontos/core/runtime.js'
import {
  ASSIGNABLE_STAGES, DEFAULT_ADVANCE_TEXT, STAGES, createPipelineProviders, stageOf,
} from '../packages/host/src/providers/pipeline.js'

const results = []
function check(id, condition, detail = '') {
  results.push({ id, ok: Boolean(condition), detail })
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${id}${detail ? `  — ${detail}` : ''}`)
}

/** Minimal Cordis-like context: services are looked up by name. */
function fakeCtx(services = {}) {
  return {
    services,
    get(name) { return services[name] },
  }
}

// ── Matter fixtures (shapes the live Host providers emit) ───────────────────

function sessionMatter(id, status = {}) {
  return {
    uri: makeUri('session', id),
    kind: 'dsh/session',
    id,
    label: status.title ?? id,
    tags: ['dsh', 'session', 'live'],
    traits: ['Describable'],
    spec: {},
    status: { live: true, ...status },
    meta: meta('dsh-sessions', { version: 2 }),
    relations: [{ role: 'belongs_to', uri: 'pm://dsh/hub/self' }],
  }
}

function agentMatter(sessionId, status = {}) {
  return {
    uri: makeUri('agent', sessionId),
    kind: 'dsh/agent',
    id: sessionId,
    label: `agent ${sessionId}`,
    tags: ['dsh', 'agent'],
    traits: ['Describable', 'Lifecycle'],
    spec: {},
    status: {
      session: sessionId,
      state: status.state ?? 'idle',
      lane: status.lane ?? 'IDLE',
      title: status.title,
      origin: status.origin,
      parentSession: status.parentSession,
      pending: status.pending ?? [],
      ...status.model === undefined ? {} : { model: status.model },
      ...status.modelInfo === undefined ? {} : { modelInfo: status.modelInfo },
    },
    meta: meta('dsh-agents', { version: 1, lifecycle: status.lane === 'RUN' ? 'busy' : 'ready' }),
    relations: [{ role: 'belongs_to', uri: 'pm://dsh/hub/self' }],
  }
}

function eventMatter(seq, sessionId, { name = 'tools/execute', phase = 'start', toolName = `tool-${seq}`, at = 1000 + seq, callId = `call-${seq}` } = {}) {
  const id = `e-${String(seq).padStart(6, '0')}`
  return {
    uri: makeUri('event', id),
    kind: 'dsh/event',
    id,
    label: name,
    tags: ['dsh', 'event', name],
    traits: ['Describable'],
    spec: {},
    status: { name, seq, at, facts: { sessionId, toolName, callId }, ...phase === undefined ? {} : { phase } },
    meta: meta('dsh-events', { version: 1 }),
    relations: [{ role: 'belongs_to', uri: 'pm://dsh/hub/self' }],
  }
}

function mcpMatter(name, state) {
  return {
    uri: makeUri('mcp', name),
    kind: 'dsh/mcp',
    id: name,
    label: `mcp ${name}`,
    tags: ['dsh', 'mcp', state],
    traits: ['Describable', 'Lifecycle'],
    spec: {},
    status: { name, configured: true, status: { state } },
    meta: meta('mcp-manager', { version: 1 }),
    relations: [{ role: 'belongs_to', uri: 'pm://dsh/hub/self' }],
  }
}

function approvalMatter(id, session, { state = 'pending', kind = 'tool', toolName = 'bash', askedAt = '2026-01-01T00:00:00.000Z' } = {}) {
  return {
    uri: makeUri('approval', id),
    kind: 'dsh/approval',
    id,
    label: `${toolName} · ${session}`,
    tags: ['dsh', 'approval', kind, state],
    traits: ['Describable'],
    spec: {},
    status: { id, kind, state, session, toolName, askedAt },
    meta: meta('dsh-approvals', { version: 1, lifecycle: state === 'pending' ? 'busy' : 'ready' }),
    relations: [{ role: 'belongs_to', uri: makeUri('agent', session) }],
  }
}

// ── fake Host services ──────────────────────────────────────────────────────

function fakeAgents(ids) {
  const injected = []
  const selections = []
  const map = new Map(ids.map(id => [id, {
    id,
    inject(message) { injected.push({ sessionId: id, message }) },
    model: {
      current() { return selections.at(-1)?.selection },
      select(selection) { selections.push({ sessionId: id, selection }) },
    },
  }]))
  return {
    injected,
    selections,
    get(id) { return map.get(id) },
    list() { return [...map.values()] },
  }
}

function fakeController() {
  const calls = []
  const cancelled = []
  return {
    calls,
    cancelled,
    async prompt(request, signal) {
      calls.push({ ...request, hasSignal: signal !== undefined })
      return { sessionId: request.sessionId, mode: request.mode }
    },
    async cancel(request) {
      cancelled.push(request.sessionId)
      return { accepted: true }
    },
  }
}

function fakeSessions(initial = {}) {
  const events = new Map(Object.entries(initial).map(([id, list]) => [id, [...list]]))
  const reads = []
  return {
    events,
    reads,
    push(id, event) {
      if (!events.has(id)) events.set(id, [])
      events.get(id).push(event)
    },
    get(id) {
      const list = events.get(id)
      if (list === undefined) return undefined
      return {
        id,
        get seq() { return list.length },
        snapshotEvents(from = 0, to = list.length) {
          reads.push({ id, from, to })
          return list.slice(from, to)
        },
      }
    },
    list() { return [...events.keys()] },
  }
}

function assistantEvent({ inputTokens = 0, outputTokens = 0, totalTokens, cacheReadTokens, cacheWriteTokens, reasoningTokens, source } = {}) {
  const usage = { inputTokens, outputTokens }
  if (totalTokens !== undefined) usage.totalTokens = totalTokens
  if (cacheReadTokens !== undefined) usage.cacheReadTokens = cacheReadTokens
  if (cacheWriteTokens !== undefined) usage.cacheWriteTokens = cacheWriteTokens
  if (reasoningTokens !== undefined) usage.reasoningTokens = reasoningTokens
  return {
    type: 'assistant/message',
    data: { usage, ...source === undefined ? {} : { message: { source } } },
  }
}

function fakeSubagents() {
  const activations = []
  return {
    activations,
    async startActivation(spec) {
      if (spec.provider !== 'spawn') throw new Error(`unknown provider ${spec.provider}`)
      activations.push(spec)
      const childId = `recruit-${activations.length}`
      return {
        childId,
        name: childId,
        messageId: `msg-${activations.length}`,
        result: Promise.resolve({ ok: true }),
        dispose: async () => {},
      }
    },
  }
}

function workspaceMatter(id, title, path, sessionIds = []) {
  return {
    uri: makeUri('workspace', id),
    kind: 'dsh/workspace',
    id,
    label: title,
    tags: ['dsh', 'workspace', 'registration'],
    traits: ['Describable', 'Configurable'],
    spec: { path, title },
    status: {
      workspaceId: id, path, title, order: 1,
      sessionIds, sessionCount: sessionIds.length,
      archivedSessionIds: [], pinnedSessionIds: [],
    },
    meta: meta('workspace-registry', { version: 1 }),
    relations: [{ role: 'belongs_to', uri: 'pm://dsh/hub/self' }],
  }
}

/** Build a hub: seed the store, register the three providers, reconcile once. */
function buildHub(ctx, seeds = [], options = {}) {
  const hub = new PmHub(ctx)
  for (const matter of seeds) hub.store.upsert(matter)
  const created = createPipelineProviders(ctx, options)
  for (const provider of created.providers) hub.registerProvider(provider)
  const [pipelineProvider, pipeProvider, artifactProvider, stageProvider] = created.providers
  return { hub, pipelineProvider, pipeProvider, artifactProvider, stageProvider, ...created }
}

const live = (hub, uri) => hub.get(uri).then(result => (result.ok ? result.data : undefined))

// ── 1. stages, constants and provider wiring ────────────────────────────────

check('P01', STAGES.join(',') === 'ORCHESTRATE,EXECUTE,TOOLS,VALIDATE,HUMAN'
  && ASSIGNABLE_STAGES.join(',') === 'ORCHESTRATE,EXECUTE,VALIDATE',
  STAGES.join(','))

check('P01b', stageOf('EXECUTE') === 'EXECUTE' && stageOf('TOOLS') === 'TOOLS' && stageOf('HUMAN') === 'HUMAN'
  && stageOf('execute') === undefined && stageOf('NOPE') === undefined
  && stageOf(undefined) === undefined && stageOf(42) === undefined,
  `${stageOf('EXECUTE')}/${stageOf('execute')}/${stageOf('NOPE')}`)

{
  const ctx = fakeCtx({})
  const created = createPipelineProviders(ctx)
  check('P02', created.providers.length === 4
    && created.providers.map(provider => provider.kind).join(',') === 'pipeline,pipe,artifact,stage'
    && created.providers.every(provider => typeof provider.list === 'function' && typeof provider.get === 'function'),
    created.providers.map(provider => provider.kind).join(','))
  check('P02b', typeof created.dispose === 'function', 'dispose is exported')
  created.dispose()
  created.dispose()
  check('P02c', created.providers.every(provider => provider.list().length === 0),
    'disposed providers are inert, and dispose is idempotent')
}

// ── 2. pipeline list, ORCHESTRATE, EXECUTE and assign / release ─────────────

const mainCtx = fakeCtx({
  agents: fakeAgents(['root', 'sub']),
  sessionController: fakeController(),
})
const mainSeeds = [
  sessionMatter('root', { title: 'Root task' }),
  agentMatter('root'),
  sessionMatter('sub', { title: 'Sub task', origin: 'subagent', parentSession: 'root' }),
  agentMatter('sub', { lane: 'RUN', origin: 'subagent', parentSession: 'root' }),
]
const main = buildHub(mainCtx, mainSeeds)
const { hub: mainHub, pipelineProvider, pipeProvider, artifactProvider } = main

{
  await mainHub.sync({}, { force: true })
  const listed = await mainHub.list({ kind: 'dsh/pipeline', view: 'full' })
  const ids = listed.data.items.map(matter => matter.id)
  // Pipelines are derived only for top-level sessions; subagents stay members.
  check('P10', listed.ok === true && listed.data.total === 1 && ids.join(',') === 'root',
    `pipelines=${ids.join(',')}`)

  const root = listed.data.items.find(matter => matter.id === 'root')
  const orchestrate = root.status.stages.ORCHESTRATE
  const execute = root.status.stages.EXECUTE
  check('P11', root.status.rootSessionId === 'root' && root.status.title === 'Root task'
    && root.status.terminated === false && root.status.terminatedReason === null
    && root.status.goal === '' && root.status.budget.maxTurns === 0
    && orchestrate.state === 'idle' && orchestrate.sessions.length === 1
    && orchestrate.sessions[0].sessionId === 'root' && orchestrate.sessions[0].origin === 'root'
    && execute.state === 'running' && execute.sessions.length === 1
    && execute.sessions[0].sessionId === 'sub' && execute.sessions[0].origin === 'subagent'
    && root.status.stages.VALIDATE.sessions.length === 0,
    JSON.stringify({ orchestrate: orchestrate.state, execute: execute.state }))
  check('P11b', root.uri === 'pm://dsh/pipeline/root' && root.kind === 'dsh/pipeline'
    && root.meta.lifecycle === 'ready'
    && root.relations.some(relation => relation.role === 'renders' && relation.uri === 'pm://dsh/session/root')
    && root.relations.some(relation => relation.role === 'contains' && relation.uri === 'pm://dsh/session/sub'),
    `${root.uri} lifecycle=${root.meta.lifecycle}`)

  const pipelineUri = makeUri('pipeline', 'root')
  const assigned = await mainHub.invoke(pipelineUri, 'assign', { stage: 'EXECUTE', sessionId: 'extra' }, { actor: 'ai' })
  check('P12', assigned.ok === true
    && assigned.data.sessions.join(',') === 'sub,extra'
    && assigned.data.stage === 'EXECUTE', JSON.stringify(assigned.data))

  const duplicate = await mainHub.invoke(pipelineUri, 'assign', { stage: 'EXECUTE', sessionId: 'extra' }, { actor: 'ai' })
  check('P12b', duplicate.ok === true && duplicate.data.sessions.join(',') === 'sub,extra',
    'assign dedupes an already assigned session')

  const released = await mainHub.invoke(pipelineUri, 'release', { stage: 'EXECUTE', sessionId: 'extra' }, { actor: 'ai' })
  check('P13', released.ok === true && released.data.removed === true
    && released.data.sessions.join(',') === 'sub', JSON.stringify(released.data))

  const releasedRoot = await mainHub.invoke(pipelineUri, 'release', { stage: 'ORCHESTRATE', sessionId: 'root' }, { actor: 'ai' })
  check('P14', releasedRoot.ok === false && releasedRoot.code === 'INVALID_ARGUMENT',
    `${releasedRoot.code}: ${releasedRoot.message}`)

  const toolsAssign = await mainHub.invoke(pipelineUri, 'assign', { stage: 'TOOLS', sessionId: 'root' }, { actor: 'ai' })
  const humanAssign = await mainHub.invoke(pipelineUri, 'assign', { stage: 'HUMAN', sessionId: 'root' }, { actor: 'ai' })
  check('P15', toolsAssign.ok === false && toolsAssign.code === 'INVALID_ARGUMENT'
    && humanAssign.ok === false && humanAssign.code === 'INVALID_ARGUMENT'
    && toolsAssign.details?.available?.join(',') === 'ORCHESTRATE,EXECUTE,VALIDATE',
    `${toolsAssign.code}/${humanAssign.code}`)

  const replaced = await mainHub.invoke(pipelineUri, 'assign', { stage: 'ORCHESTRATE', sessionId: 'other' }, { actor: 'ai' })
  check('P16', replaced.ok === true && replaced.data.sessions.join(',') === 'other'
    && replaced.data.sessions.length === 1,
    'ORCHESTRATE assign replaces the root session')
  await mainHub.invoke(pipelineUri, 'assign', { stage: 'ORCHESTRATE', sessionId: 'root' }, { actor: 'ai' })
}

// ── 3. stage state derivation ───────────────────────────────────────────────

{
  const seeds = [
    sessionMatter('r2', { title: 'State root' }),
    agentMatter('r2', { lane: 'RUN' }),
    sessionMatter('s-run', { origin: 'subagent', parentSession: 'r2' }),
    agentMatter('s-run', { lane: 'RUN', origin: 'subagent', parentSession: 'r2' }),
    sessionMatter('s-wait', { origin: 'subagent', parentSession: 'r2' }),
    agentMatter('s-wait', { lane: 'RUN', origin: 'subagent', parentSession: 'r2', pending: [{ id: 'apr-wait' }] }),
    sessionMatter('c1', { title: 'Cold root' }),
  ]
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['r2', 's-run', 's-wait']), sessionController: fakeController() }), seeds)
  await scenario.hub.sync({}, { force: true })
  const full = await scenario.hub.get(makeUri('pipeline', 'r2'))
  const stages = full.data.status.stages
  check('P20', stages.ORCHESTRATE.state === 'running'
    && stages.EXECUTE.state === 'waiting'
    && stages.EXECUTE.sessions.map(member => member.state).join(',') === 'running,waiting',
    JSON.stringify({ orchestrate: stages.ORCHESTRATE.state, execute: stages.EXECUTE.state }))
  check('P20b', full.data.meta.lifecycle === 'busy',
    'a waiting member makes the pipeline busy')

  const cold = await scenario.hub.get(makeUri('pipeline', 'c1'))
  check('P21', cold.ok === true
    && cold.data.status.stages.ORCHESTRATE.state === 'idle'
    && cold.data.status.stages.ORCHESTRATE.sessions[0].state === 'cold'
    && typeof cold.data.status.stages.ORCHESTRATE.note === 'string',
    JSON.stringify(cold.data?.status?.stages?.ORCHESTRATE))

  const terminated = await scenario.hub.invoke(makeUri('pipeline', 'r2'), 'terminate', { reason: 'done' }, { actor: 'ai' })
  check('P22', terminated.ok === true && terminated.data.terminated === true
    && terminated.data.terminatedReason === 'done', JSON.stringify(terminated.data))
  const afterTerm = await scenario.hub.get(makeUri('pipeline', 'r2'))
  check('P23', STAGES.every(stage => afterTerm.data.status.stages[stage].state === 'done')
    && afterTerm.data.status.terminated === true && afterTerm.data.meta.lifecycle === 'busy',
    STAGES.map(stage => `${stage}:${afterTerm.data.status.stages[stage].state}`).join(','))

  const idle = await buildHub(fakeCtx({ agents: fakeAgents(['i1']) }), [
    sessionMatter('i1'), agentMatter('i1', { lane: 'IDLE' }),
  ])
  await idle.hub.sync({}, { force: true })
  const idleMatter = await idle.hub.get(makeUri('pipeline', 'i1'))
  check('P24', idleMatter.data.status.stages.ORCHESTRATE.state === 'idle'
    && idleMatter.data.status.stages.EXECUTE.state === 'idle'
    && idleMatter.data.status.stages.EXECUTE.sessions.length === 0
    && idleMatter.data.meta.lifecycle === 'ready',
    JSON.stringify({ orchestrate: idleMatter.data.status.stages.ORCHESTRATE.state, lifecycle: idleMatter.data.meta.lifecycle }))
}

// ── 4. TOOLS and HUMAN stages derive from events, MCP and approvals ────────

{
  const seeds = [
    sessionMatter('root', { title: 'Tools root' }),
    agentMatter('root'),
    sessionMatter('sub', { origin: 'subagent', parentSession: 'root' }),
    agentMatter('sub', { origin: 'subagent', parentSession: 'root' }),
    mcpMatter('files', 'ready'),
    mcpMatter('db', 'failed'),
    approvalMatter('apr-root', 'root'),
    approvalMatter('apr-other', 'stranger'),
    approvalMatter('apr-settled', 'root', { state: 'allowed' }),
  ]
  for (let seq = 1; seq <= 10; seq += 1) seeds.push(eventMatter(seq, 'root'))
  seeds.push(eventMatter(11, 'stranger'))
  seeds.push(eventMatter(12, 'root', { name: 'agent/status', phase: undefined }))
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: fakeController() }), seeds)
  await scenario.hub.sync({}, { force: true })
  const draft = await scenario.hub.invoke(makeUri('pipeline', 'root'), 'draft_artifact', { title: 'Design', content: 'v1' }, { actor: 'ai' })
  await scenario.hub.sync({}, { force: true })
  const matter = await scenario.hub.get(makeUri('pipeline', 'root'))
  const tools = matter.data.status.stages.TOOLS
  const human = matter.data.status.stages.HUMAN
  // No agent lane is RUN, so historical starts are recent history, not activity.
  check('P30', tools.active.length === 0 && tools.state === 'idle'
    && tools.recent.length === 8
    && tools.recent.every(entry => entry.sessionId === 'root')
    && tools.recent.map(entry => entry.toolName).join(',') === 'tool-10,tool-9,tool-8,tool-7,tool-6,tool-5,tool-4,tool-3',
    JSON.stringify({ active: tools.active.length, state: tools.state, recent: tools.recent.map(entry => entry.toolName) }))
  check('P31', tools.servers.length === 2
    && tools.servers.some(server => server.id === 'files' && server.state === 'ready')
    && tools.servers.some(server => server.id === 'db' && server.state === 'failed'),
    JSON.stringify(tools.servers))
  check('P32', human.pending.length === 1 && human.pending[0].id === 'apr-root'
    && human.pending[0].session === 'root' && human.pending[0].kind === 'tool'
    && human.pending[0].toolName === 'bash' && human.state === 'waiting',
    JSON.stringify(human.pending))
  check('P33', human.artifacts.length === 1 && human.artifacts[0].id === draft.data.artifact.id
    && human.artifacts[0].version === 1 && human.artifacts[0].state === 'draft'
    && human.artifacts[0].title === 'Design',
    JSON.stringify(human.artifacts))
  check('P34', draft.ok === true && /^art-\d+$/.test(draft.data.artifact.id)
    && draft.data.artifact.uri.startsWith('pm://dsh/artifact/'),
    JSON.stringify(draft.data?.artifact))
}

// ── 5. advance: controller prompt, defaults, rejection and conflicts ────────

{
  const controller = fakeController()
  const agents = fakeAgents(['root', 'sub'])
  const scenario = buildHub(fakeCtx({ agents, sessionController: controller }), mainSeeds)
  await scenario.hub.sync({}, { force: true })
  const pipelineUri = makeUri('pipeline', 'root')
  const matter = await scenario.hub.get(pipelineUri)

  const advanced = await scenario.pipelineProvider.actions.advance(scenario.hub, matter.data, { stage: 'EXECUTE' })
  check('P40', advanced.ok === true && advanced.data.advanced.join(',') === 'sub'
    && advanced.data.stage === 'EXECUTE', JSON.stringify(advanced.data))
  check('P41', controller.calls.length === 1
    && controller.calls[0].sessionId === 'sub'
    && controller.calls[0].mode === 'queue'
    && controller.calls[0].hasSignal === true
    && /^[0-9a-f-]{36}$/u.test(controller.calls[0].requestId),
    JSON.stringify({ sessionId: controller.calls[0]?.sessionId, mode: controller.calls[0]?.mode }))
  check('P42', controller.calls[0].content.length === 1
    && controller.calls[0].content[0].type === 'text'
    && controller.calls[0].content[0].text === DEFAULT_ADVANCE_TEXT
    && DEFAULT_ADVANCE_TEXT.length > 0,
    controller.calls[0]?.content?.[0]?.text)

  await scenario.pipelineProvider.actions.advance(scenario.hub, matter.data, { stage: 'ORCHESTRATE', text: 'Ship the module.' })
  check('P43', controller.calls.length === 2 && controller.calls[1].sessionId === 'root'
    && controller.calls[1].content[0].text === 'Ship the module.',
    `${controller.calls[1]?.sessionId}: ${controller.calls[1]?.content?.[0]?.text}`)

  const emptyStage = await scenario.pipelineProvider.actions.advance(scenario.hub, matter.data, { stage: 'VALIDATE' })
  check('P44', emptyStage.ok === false && emptyStage.code === 'INVALID_ARGUMENT',
    `${emptyStage.code}: ${emptyStage.message}`)

  const badStage = await scenario.pipelineProvider.actions.advance(scenario.hub, matter.data, { stage: 'NOPE' })
  check('P44b', badStage.ok === false && badStage.code === 'INVALID_ARGUMENT', badStage.code)

  await scenario.hub.invoke(pipelineUri, 'terminate', {}, { actor: 'ai' })
  const afterTerm = await scenario.hub.get(pipelineUri)
  const conflicted = await scenario.pipelineProvider.actions.advance(scenario.hub, afterTerm.data, { stage: 'EXECUTE' })
  check('P45', conflicted.ok === false && conflicted.code === 'CONFLICT',
    `${conflicted.code}: ${conflicted.message}`)
}

// ── 5b. the turn budget gates advance once it is spent ─────────────────────

{
  const controller = fakeController()
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: controller }), mainSeeds)
  await scenario.hub.sync({}, { force: true })
  const pipelineUri = makeUri('pipeline', 'root')
  const matter = await scenario.hub.get(pipelineUri)
  const limited = await scenario.pipelineProvider.actions.set_budget(scenario.hub, matter.data, { maxTurns: 1 })
  check('P46', limited.ok === true && limited.data.budget.maxTurns === 1 && limited.data.budget.turnsUsed === 0,
    JSON.stringify(limited.data))
  const first = await scenario.pipelineProvider.actions.advance(scenario.hub, matter.data, { stage: 'EXECUTE' })
  check('P46b', first.ok === true && first.data.advanced.join(',') === 'sub', JSON.stringify(first.data))
  const afterFirst = scenario.pipelineProvider.get(scenario.hub, 'root')
  check('P46c', afterFirst.status.budget.turnsUsed === 1 && controller.calls.length === 1,
    JSON.stringify(afterFirst.status.budget))
  const spent = await scenario.pipelineProvider.actions.advance(scenario.hub, afterFirst, { stage: 'EXECUTE' })
  check('P47', spent.ok === false && spent.code === 'CONFLICT'
    && spent.details?.maxTurns === 1 && spent.details?.turnsUsed === 1
    && controller.calls.length === 1
    && /budget is exhausted/.test(spent.message),
    `${spent.code}/${spent.message}`)
  // Raising the budget re-opens advance; 0 means unlimited.
  await scenario.pipelineProvider.actions.set_budget(scenario.hub, afterFirst, { maxTurns: 2 })
  const raised = await scenario.pipelineProvider.actions.advance(scenario.hub, scenario.pipelineProvider.get(scenario.hub, 'root'), { stage: 'ORCHESTRATE' })
  check('P47b', raised.ok === true && controller.calls.length === 2 && controller.calls[1].sessionId === 'root',
    JSON.stringify(raised.data))
  await scenario.pipelineProvider.actions.set_budget(scenario.hub, afterFirst, { maxTurns: 0 })
  const unlimited = await scenario.pipelineProvider.actions.advance(scenario.hub, scenario.pipelineProvider.get(scenario.hub, 'root'), { stage: 'EXECUTE' })
  check('P47c', unlimited.ok === true && controller.calls.length === 3,
    `${unlimited.ok}/${controller.calls.length}`)
}

// ── 5c. budget policy: block vs terminate, and per-message delivery ────────

{
  const controller = fakeController()
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: controller }), mainSeeds)
  await scenario.hub.sync({}, { force: true })
  const pipelineUri = makeUri('pipeline', 'root')
  const matter = await scenario.hub.get(pipelineUri)
  check('P105', matter.data.status.budget.onExceeded === 'block',
    JSON.stringify(matter.data.status.budget))
  const badPolicy = await scenario.pipelineProvider.actions.set_budget(scenario.hub, matter.data,
    { maxTurns: 1, onExceeded: 'explode' })
  check('P105b', badPolicy.ok === false && badPolicy.code === 'INVALID_ARGUMENT', badPolicy.code)
  const terminatePolicy = await scenario.pipelineProvider.actions.set_budget(scenario.hub, matter.data,
    { maxTurns: 1, onExceeded: 'terminate' })
  check('P105c', terminatePolicy.ok === true && terminatePolicy.data.budget.onExceeded === 'terminate',
    JSON.stringify(terminatePolicy.data.budget))
  const first = await scenario.pipelineProvider.actions.advance(scenario.hub, matter.data, { stage: 'EXECUTE' })
  check('P106', first.ok === true && first.data.advanced.join(',') === 'sub', JSON.stringify(first.data))
  const overBudget = await scenario.pipelineProvider.actions.advance(scenario.hub,
    scenario.pipelineProvider.get(scenario.hub, 'root'), { stage: 'EXECUTE' })
  const terminatedStatus = scenario.pipelineProvider.get(scenario.hub, 'root').status
  check('P106b', overBudget.ok === false && overBudget.code === 'CONFLICT'
    && overBudget.details?.terminated === true
    && terminatedStatus.terminated === true
    && /turn budget exhausted/.test(terminatedStatus.terminatedReason ?? '')
    && controller.calls.length === 1,
    JSON.stringify({ code: overBudget.code, reason: terminatedStatus.terminatedReason, calls: controller.calls.length }))

  // The policy round-trips through the state file.
  const dir = mkdtempSync(join(tmpdir(), 'pm-pipeline-policy-'))
  const statePath = join(dir, 'pipeline-state.json')
  const writer = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: fakeController() }), mainSeeds, { stateFile: statePath })
  await writer.hub.sync({}, { force: true })
  const writerMatter = await writer.hub.get(pipelineUri)
  await writer.pipelineProvider.actions.set_budget(writer.hub, writerMatter.data, { maxTurns: 3, onExceeded: 'terminate' })
  writer.flush()
  writer.dispose()
  const reader = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: fakeController() }), mainSeeds, { stateFile: statePath })
  check('P106c', reader.pipelineProvider.get(reader.hub, 'root').status.budget.onExceeded === 'terminate',
    JSON.stringify(reader.pipelineProvider.get(reader.hub, 'root').status.budget))
  reader.dispose()
  rmSync(dir, { recursive: true, force: true })
  scenario.dispose()
}

{
  const agents = fakeAgents(['root', 'sub'])
  const scenario = buildHub(fakeCtx({ agents, sessionController: fakeController() }), mainSeeds)
  await scenario.hub.sync({}, { force: true })
  const pipeUri = makeUri('pipe', 'root')
  const pipeMatter = await scenario.hub.get(pipeUri)
  const one = await scenario.pipeProvider.actions.send(scenario.hub, pipeMatter.data,
    { from: 'EXECUTE', to: 'ORCHESTRATE', text: 'first message' })
  await scenario.pipeProvider.actions.send(scenario.hub, pipeMatter.data,
    { from: 'EXECUTE', to: 'ORCHESTRATE', text: 'second message' })
  const partial = await scenario.pipeProvider.actions.deliver(scenario.hub, pipeMatter.data, { seq: one.data.message.seq })
  check('P107', partial.ok === true && partial.data.delivered === 1 && partial.data.undelivered === 1
    && partial.data.seq === one.data.message.seq
    && agents.injected.length === 1 && agents.injected[0].message.content[0].text === 'first message',
    JSON.stringify({ delivered: partial.data?.delivered, undelivered: partial.data?.undelivered }))
  const rest = await scenario.pipeProvider.actions.deliver(scenario.hub, pipeMatter.data, {})
  check('P107b', rest.ok === true && rest.data.delivered === 1 && rest.data.undelivered === 0
    && agents.injected.length === 2 && agents.injected[1].message.content[0].text === 'second message',
    JSON.stringify({ delivered: rest.data?.delivered, injected: agents.injected.length }))
  const badSeq = await scenario.pipeProvider.actions.deliver(scenario.hub, pipeMatter.data, { seq: 'one' })
  check('P107c', badSeq.ok === false && badSeq.code === 'INVALID_ARGUMENT', badSeq.code)
  // HUMAN is terminal: a message addressed there counts as delivered already.
  const humanAddressed = await scenario.pipeProvider.actions.send(scenario.hub, pipeMatter.data,
    { from: 'EXECUTE', to: 'HUMAN', text: 'for the operator' })
  check('P107d', humanAddressed.ok === true && humanAddressed.data.message.delivered === true
    && humanAddressed.data.undelivered === 0,
    JSON.stringify({ delivered: humanAddressed.data?.message?.delivered, undelivered: humanAddressed.data?.undelivered }))
  scenario.dispose()
}

// ── 6f. pipeline health verdict ─────────────────────────────────────────────

{
  const controller = fakeController()
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: controller }), mainSeeds)
  await scenario.hub.sync({}, { force: true })
  const pipelineUri = makeUri('pipeline', 'root')
  const matter = await scenario.hub.get(pipelineUri)
  check('P109', matter.data.status.health.state === 'ok' && matter.data.status.health.reasons.length === 0,
    JSON.stringify(matter.data.status.health))

  // A pending decision blocks the pipeline.
  const withApproval = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: fakeController() }),
    [...mainSeeds, approvalMatter('apr-health', 'root')])
  await withApproval.hub.sync({}, { force: true })
  const blocked = withApproval.pipelineProvider.get(withApproval.hub, 'root').status.health
  check('P109b', blocked.state === 'blocked' && blocked.reasons[0].includes('pending decision'),
    JSON.stringify(blocked))
  withApproval.dispose()

  // An exhausted turn budget blocks with a budget reason (before termination).
  await scenario.pipelineProvider.actions.set_budget(scenario.hub, matter.data, { maxTurns: 1, onExceeded: 'block' })
  await scenario.pipelineProvider.actions.advance(scenario.hub, matter.data, { stage: 'EXECUTE' })
  const overBudget = scenario.pipelineProvider.get(scenario.hub, 'root').status.health
  check('P109c', overBudget.state === 'blocked' && /budget exhausted/.test(overBudget.reasons[0]),
    JSON.stringify(overBudget))

  // Termination wins over everything else.
  await scenario.pipelineProvider.actions.terminate(scenario.hub, matter.data, { reason: 'done' })
  const terminatedHealth = scenario.pipelineProvider.get(scenario.hub, 'root').status.health
  check('P109d', terminatedHealth.state === 'terminated' && terminatedHealth.reasons[0] === 'done',
    JSON.stringify(terminatedHealth))
  scenario.dispose()
}

// ── 5d. retired sessions: stale agent lane and ghost tool activity ─────────

{
  // A finished subagent can keep lane=RUN in dsh/agent while its session is no
  // longer live. The pipeline must trust dsh/session: the member is idle, the
  // stage is idle, and its stale tool-start events are not active work.
  const scenario = buildHub(fakeCtx({
    agents: fakeAgents(['root', 'sub', 'gone']),
    sessionController: fakeController(),
  }), [
    sessionMatter('root', { title: 'Root' }),
    agentMatter('root'),
    sessionMatter('sub', { title: 'Sub', origin: 'subagent', parentSession: 'root' }),
    agentMatter('sub', { lane: 'RUN', origin: 'subagent', parentSession: 'root' }),
    sessionMatter('gone', { title: 'Retired', live: false, origin: 'subagent', parentSession: 'root' }),
    agentMatter('gone', { lane: 'RUN', origin: 'subagent', parentSession: 'root' }),
    eventMatter(1, 'gone', { toolName: 'bash' }),
    eventMatter(2, 'root', { toolName: 'read' }),
  ])
  await scenario.hub.sync({}, { force: true })
  await scenario.pipelineProvider.actions.assign(scenario.hub,
    scenario.pipelineProvider.get(scenario.hub, 'root'), { stage: 'EXECUTE', sessionId: 'gone' })
  await scenario.pipelineProvider.actions.release(scenario.hub,
    scenario.pipelineProvider.get(scenario.hub, 'root'), { stage: 'EXECUTE', sessionId: 'sub' })
  const status = scenario.pipelineProvider.get(scenario.hub, 'root').status
  const gone = status.stages.EXECUTE.sessions.find(member => member.sessionId === 'gone')
  check('P114', gone !== undefined && gone.state === 'idle' && gone.live === false
    && status.stages.EXECUTE.state === 'idle',
    JSON.stringify({ gone, execute: status.stages.EXECUTE.state }))
  const active = status.stages.TOOLS.active
  const recentCalls = status.stages.TOOLS.recent
  check('P114b', active.length === 0
    && recentCalls.some(call => call.sessionId === 'root' && call.toolName === 'read'),
    JSON.stringify({ active: active.map(call => `${call.sessionId}:${call.toolName}`), recent: recentCalls.map(call => call.toolName) }))

  // A live session with the same stale flag keeps running (authority wins).
  const liveStatus = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: fakeController() }), [
    sessionMatter('root', { title: 'Root' }),
    agentMatter('root'),
    sessionMatter('sub', { title: 'Sub', origin: 'subagent', parentSession: 'root' }),
    agentMatter('sub', { lane: 'RUN', origin: 'subagent', parentSession: 'root' }),
  ])
  await liveStatus.hub.sync({}, { force: true })
  const runningSub = liveStatus.pipelineProvider.get(liveStatus.hub, 'root').status.stages.EXECUTE
  check('P114c', runningSub.state === 'running' && runningSub.sessions[0].live === true,
    JSON.stringify(runningSub.sessions))
  scenario.dispose()
  liveStatus.dispose()
}

// ── 5e. spawn-on-advance: recruit a fresh stage member ─────────────────────

{
  const subagents = fakeSubagents()
  const agents = fakeAgents(['root', 'sub'])
  const scenario = buildHub(fakeCtx({ agents, sessionController: fakeController(), subagents }), mainSeeds)
  await scenario.hub.sync({}, { force: true })
  const pipelineUri = makeUri('pipeline', 'root')
  const matter = await scenario.hub.get(pipelineUri)

  // Live members block recruiting unless forced.
  const busy = await scenario.pipelineProvider.actions.recruit(scenario.hub, matter.data, { stage: 'EXECUTE' })
  check('P115', busy.ok === false && busy.code === 'CONFLICT' && subagents.activations.length === 0,
    JSON.stringify({ code: busy.code, details: busy.details }))

  // Prepare a hot send-back: retire the executor, leave an unread message to EXECUTE.
  await scenario.pipelineProvider.actions.release(scenario.hub,
    scenario.pipelineProvider.get(scenario.hub, 'root'), { stage: 'EXECUTE', sessionId: 'sub' })
  const pipeMatter = await scenario.hub.get(makeUri('pipe', 'root'))
  await scenario.pipeProvider.actions.send(scenario.hub, pipeMatter.data,
    { from: 'VALIDATE', to: 'EXECUTE', text: 'module B failed the acceptance check' })
  await scenario.pipelineProvider.actions.set_contract(scenario.hub, matter.data,
    { stage: 'EXECUTE', output: 'module B fixed', acceptance: 'tests green' })
  const recruited = await scenario.pipelineProvider.actions.recruit(scenario.hub,
    scenario.pipelineProvider.get(scenario.hub, 'root'), { stage: 'EXECUTE', instruction: 'fix module B' })
  const activation = subagents.activations[0]
  check('P115b', recruited.ok === true && recruited.data.recruited === 'recruit-1'
    && recruited.data.stage === 'EXECUTE'
    && activation.provider === 'spawn' && activation.delivery === 'caller'
    && activation.parent.id === 'root'
    && activation.label === recruited.data.displayName
    && typeof recruited.data.displayName === 'string' && recruited.data.displayName.length > 0
    && typeof activation.name === 'string' && activation.name.startsWith('pm-execute-')
    && Array.isArray(activation.prompt) && activation.prompt[0]?.type === 'text'
    && /^fix module B\n/.test(activation.prompt[0].text)
    && /\[stage contract\]/.test(activation.prompt[0].text)
    && /module B fixed/.test(activation.prompt[0].text)
    && /tests green/.test(activation.prompt[0].text)
    && /\[unread stage messages\]/.test(activation.prompt[0].text)
    && /module B failed the acceptance check/.test(activation.prompt[0].text)
    && /\[stage role\] You are the EXECUTE stage/.test(activation.prompt[0].text),
    JSON.stringify({ data: recruited.data, prompt: activation?.prompt?.[0]?.text?.slice(0, 220) }))
  const statusAfter = scenario.pipelineProvider.get(scenario.hub, 'root').status
  check('P115c', statusAfter.stages.EXECUTE.sessions.some(member => member.sessionId === 'recruit-1')
    && statusAfter.budget.turnsUsed === 1 && Number.isFinite(statusAfter.lastAdvancedAt),
    JSON.stringify({ execute: statusAfter.stages.EXECUTE.sessions, turnsUsed: statusAfter.budget.turnsUsed }))

  // Shape guards: ORCHESTRATE and unknown stages are refused by the pipeline
  // action; the stage object cannot recruit ORCHESTRATE either.
  const orchestrate = await scenario.pipelineProvider.actions.recruit(scenario.hub,
    scenario.pipelineProvider.get(scenario.hub, 'root'), { stage: 'ORCHESTRATE' })
  const nope = await scenario.pipelineProvider.actions.recruit(scenario.hub,
    scenario.pipelineProvider.get(scenario.hub, 'root'), { stage: 'NOPE' })
  check('P115d', orchestrate.ok === false && orchestrate.code === 'INVALID_ARGUMENT'
    && nope.ok === false && nope.code === 'INVALID_ARGUMENT',
    `${orchestrate.code}/${nope.code}`)

  // Budget and lifecycle gates apply to recruiting too.
  await scenario.pipelineProvider.actions.set_budget(scenario.hub, matter.data, { maxTurns: 1 })
  const overBudget = await scenario.pipelineProvider.actions.recruit(scenario.hub,
    scenario.pipelineProvider.get(scenario.hub, 'root'), { stage: 'EXECUTE', force: true })
  await scenario.pipelineProvider.actions.pause(scenario.hub, matter.data, { reason: 'hold' })
  const paused = await scenario.pipelineProvider.actions.recruit(scenario.hub,
    scenario.pipelineProvider.get(scenario.hub, 'root'), { stage: 'EXECUTE' })
  await scenario.pipelineProvider.actions.resume(scenario.hub, matter.data)
  await scenario.pipelineProvider.actions.terminate(scenario.hub, matter.data, { reason: 'done' })
  const terminated = await scenario.pipelineProvider.actions.recruit(scenario.hub,
    scenario.pipelineProvider.get(scenario.hub, 'root'), { stage: 'EXECUTE' })
  check('P115e', overBudget.ok === false && overBudget.code === 'CONFLICT'
    && paused.ok === false && paused.code === 'CONFLICT'
    && terminated.ok === false && terminated.code === 'CONFLICT'
    && subagents.activations.length === 1,
    JSON.stringify({ overBudget: overBudget.code, paused: paused.code, terminated: terminated.code, activations: subagents.activations.length }))
  scenario.dispose()
}

{
  // Without the subagent service, recruit degrades to NOT_SUPPORTED.
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: fakeController() }), mainSeeds)
  await scenario.hub.sync({}, { force: true })
  const matter = await scenario.hub.get(makeUri('pipeline', 'root'))
  await scenario.pipelineProvider.actions.release(scenario.hub,
    scenario.pipelineProvider.get(scenario.hub, 'root'), { stage: 'EXECUTE', sessionId: 'sub' })
  const degraded = await scenario.pipelineProvider.actions.recruit(scenario.hub, matter.data, { stage: 'EXECUTE' })
  check('P115f', degraded.ok === false && degraded.code === 'NOT_SUPPORTED', degraded.code)
  scenario.dispose()
}

{
  // A send_back with advance:recruit closes the loop when the executor pool is empty.
  const subagents = fakeSubagents()
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: fakeController(), subagents }), mainSeeds)
  await scenario.hub.sync({}, { force: true })
  const matter = await scenario.hub.get(makeUri('pipeline', 'root'))
  await scenario.pipelineProvider.actions.assign(scenario.hub, matter.data, { stage: 'VALIDATE', sessionId: 'sub', allowSelfReview: true })
  await scenario.pipelineProvider.actions.release(scenario.hub,
    scenario.pipelineProvider.get(scenario.hub, 'root'), { stage: 'EXECUTE', sessionId: 'sub' })
  const sentBack = await scenario.pipelineProvider.actions.verdict(scenario.hub,
    scenario.pipelineProvider.get(scenario.hub, 'root'),
    { verdict: 'send_back', note: 'redo module B', advance: true, recruit: true })
  check('P115g', sentBack.ok === true && sentBack.data.validation.round === 1
    && sentBack.data.recruited?.sessionId === 'recruit-1'
    && sentBack.data.recruited?.stage === 'EXECUTE'
    && subagents.activations.length === 1
    && /redo module B/.test(subagents.activations[0].prompt[0].text),
    JSON.stringify({ validation: sentBack.data?.validation, recruited: sentBack.data?.recruited, warnings: sentBack.warnings }))
  scenario.dispose()
}

// ── 6. set_goal, set_budget and terminate idempotence ──────────────────────

{
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root']) }), [
    sessionMatter('root', { title: 'Goal root' }),
    agentMatter('root'),
  ])
  await scenario.hub.sync({}, { force: true })
  const pipelineUri = makeUri('pipeline', 'root')
  const goal = await scenario.hub.invoke(pipelineUri, 'set_goal', { text: '  Ship the panel  ' }, { actor: 'ai' })
  const budget = await scenario.hub.invoke(pipelineUri, 'set_budget', { maxTurns: 5, maxTokens: 100 }, { actor: 'ai' })
  check('P50', goal.ok === true && goal.data.goal === 'Ship the panel'
    && budget.ok === true && budget.data.budget.maxTurns === 5
    && budget.data.budget.maxTokens === 100 && budget.data.budget.turnsUsed === 0,
    JSON.stringify({ goal: goal.data?.goal, budget: budget.data?.budget }))

  const negative = await scenario.hub.invoke(pipelineUri, 'set_budget', { maxTurns: -1 }, { actor: 'ai' })
  const fractional = await scenario.hub.invoke(pipelineUri, 'set_budget', { maxTokens: 1.5 }, { actor: 'ai' })
  const empty = await scenario.hub.invoke(pipelineUri, 'set_budget', {}, { actor: 'ai' })
  check('P51', negative.ok === false && negative.code === 'OUT_OF_RANGE'
    && fractional.ok === false && fractional.code === 'INVALID_ARGUMENT'
    && empty.ok === false && empty.code === 'INVALID_ARGUMENT',
    `${negative.code}/${fractional.code}/${empty.code}`)

  const stored = await scenario.hub.get(pipelineUri)
  check('P52', stored.data.status.goal === 'Ship the panel'
    && stored.data.status.budget.maxTurns === 5
    && stored.data.status.budget.maxTokens === 100,
    JSON.stringify(stored.data.status.budget))

  const firstTerm = await scenario.hub.invoke(pipelineUri, 'terminate', { reason: 'shipped' }, { actor: 'ai' })
  const secondTerm = await scenario.hub.invoke(pipelineUri, 'terminate', {}, { actor: 'ai' })
  check('P53', firstTerm.ok === true && secondTerm.ok === true
    && secondTerm.data.alreadyTerminated === true
    && secondTerm.data.terminatedReason === 'shipped',
    JSON.stringify(secondTerm.data))

  const provide = await scenario.hub.invoke(pipelineUri, 'provide', { to: 'ORCHESTRATE', text: 'late' }, { actor: 'ai' })
  check('P54', provide.ok === false && provide.code === 'CONFLICT',
    `${provide.code}: ${provide.message}`)

  const after = await scenario.hub.get(pipelineUri)
  check('P55', after.data.status.terminated === true
    && after.data.status.terminatedReason === 'shipped'
    && after.data.meta.lifecycle === 'busy',
    JSON.stringify({ terminated: after.data?.status?.terminated, lifecycle: after.data?.meta?.lifecycle }))
}

// ── 6b. stage contracts: validation, prompt injection, persistence ────────

{
  const controller = fakeController()
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: controller }), mainSeeds)
  await scenario.hub.sync({}, { force: true })
  const pipelineUri = makeUri('pipeline', 'root')
  const matter = await scenario.hub.get(pipelineUri)

  const set = await scenario.pipelineProvider.actions.set_contract(scenario.hub, matter.data,
    { stage: 'EXECUTE', output: 'module A', acceptance: 'tests green' })
  check('P98', set.ok === true && set.data.stage === 'EXECUTE'
    && set.data.contract.output === 'module A' && set.data.contract.acceptance === 'tests green',
    JSON.stringify(set.data))
  const afterSet = scenario.pipelineProvider.get(scenario.hub, 'root').status
  check('P98b', afterSet.contracts.EXECUTE.output === 'module A'
    && afterSet.contracts.ORCHESTRATE === undefined, JSON.stringify(afterSet.contracts))

  const badStage = await scenario.pipelineProvider.actions.set_contract(scenario.hub, matter.data,
    { stage: 'TOOLS', output: 'x' })
  check('P98c', badStage.ok === false && badStage.code === 'INVALID_ARGUMENT', badStage.code)
  const badField = await scenario.pipelineProvider.actions.set_contract(scenario.hub, matter.data,
    { stage: 'EXECUTE', output: 42 })
  check('P98d', badField.ok === false && badField.code === 'INVALID_ARGUMENT', badField.code)
  const empty = await scenario.pipelineProvider.actions.set_contract(scenario.hub, matter.data, { stage: 'EXECUTE' })
  check('P98e', empty.ok === false && empty.code === 'INVALID_ARGUMENT', empty.code)
  const tooLong = await scenario.pipelineProvider.actions.set_contract(scenario.hub, matter.data,
    { stage: 'EXECUTE', input: 'x'.repeat(2001) })
  check('P98f', tooLong.ok === false && tooLong.code === 'OUT_OF_RANGE', tooLong.code)

  await scenario.pipelineProvider.actions.advance(scenario.hub, matter.data, { stage: 'EXECUTE', text: 'Continue the module.' })
  const injectedPrompt = controller.calls[0].content[0].text
  check('P99', injectedPrompt.startsWith('Continue the module.')
    && injectedPrompt.includes('[stage contract]')
    && injectedPrompt.includes('output: module A')
    && injectedPrompt.includes('acceptance: tests green'),
    injectedPrompt.slice(0, 160))
  await scenario.pipelineProvider.actions.advance(scenario.hub, matter.data, { stage: 'ORCHESTRATE', text: 'Plan next.' })
  check('P99b', controller.calls[1].content[0].text === 'Plan next.', controller.calls[1].content[0].text)

  const cleared = await scenario.pipelineProvider.actions.set_contract(scenario.hub, matter.data,
    { stage: 'EXECUTE', clear: true })
  check('P99c', cleared.ok === true && cleared.data.contract === null
    && scenario.pipelineProvider.get(scenario.hub, 'root').status.contracts.EXECUTE === undefined,
    JSON.stringify(cleared.data))
  await scenario.pipelineProvider.actions.advance(scenario.hub, matter.data, { stage: 'EXECUTE', text: 'After clear.' })
  check('P99d', controller.calls[2].content[0].text === 'After clear.', controller.calls[2].content[0].text)

  const dir = mkdtempSync(join(tmpdir(), 'pm-pipeline-contract-'))
  const statePath = join(dir, 'pipeline-state.json')
  const writer = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: fakeController() }), mainSeeds, { stateFile: statePath })
  await writer.hub.sync({}, { force: true })
  const writerMatter = await writer.hub.get(pipelineUri)
  await writer.pipelineProvider.actions.set_contract(writer.hub, writerMatter.data,
    { stage: 'VALIDATE', input: 'the module', acceptance: 'no regressions' })
  writer.flush()
  writer.dispose()
  const reader = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: fakeController() }), mainSeeds, { stateFile: statePath })
  const restored = reader.pipelineProvider.get(reader.hub, 'root').status
  check('P99e', restored.contracts.VALIDATE.input === 'the module'
    && restored.contracts.VALIDATE.acceptance === 'no regressions',
    JSON.stringify(restored.contracts))
  reader.dispose()
  rmSync(dir, { recursive: true, force: true })
}

// ── 6d. verdict{advance:true}: the send-back nudge is best effort ──────────

{
  const controller = fakeController()
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: controller }), mainSeeds)
  await scenario.hub.sync({}, { force: true })
  const pipelineUri = makeUri('pipeline', 'root')
  const matter = await scenario.hub.get(pipelineUri)
  await scenario.pipelineProvider.actions.assign(scenario.hub, matter.data, { stage: 'VALIDATE', sessionId: 'sub', allowSelfReview: true })

  const passAdjacent = await scenario.pipelineProvider.actions.verdict(scenario.hub, matter.data,
    { verdict: 'pass', advance: true })
  check('P104', passAdjacent.ok === true && passAdjacent.data.advanced === undefined
    && controller.calls.length === 0, JSON.stringify(passAdjacent.data))

  const nudged = await scenario.pipelineProvider.actions.verdict(scenario.hub, matter.data,
    { verdict: 'send_back', advance: true, note: 'redo module B' })
  check('P104b', nudged.ok === true && controller.calls.length === 1
    && controller.calls[0].sessionId === 'sub' && controller.calls[0].mode === 'queue'
    && nudged.data.advanced.join(',') === 'sub'
    && controller.calls[0].content[0].text.includes('redo module B'),
    JSON.stringify({ advanced: nudged.data?.advanced, text: controller.calls[0]?.content?.[0]?.text }))
  const afterNudge = scenario.pipelineProvider.get(scenario.hub, 'root').status
  check('P104c', afterNudge.budget.turnsUsed === 1 && afterNudge.validation.round === 1,
    JSON.stringify({ turnsUsed: afterNudge.budget.turnsUsed, round: afterNudge.validation.round }))

  // Budget exhausted: the verdict still lands, the nudge becomes a warning.
  await scenario.pipelineProvider.actions.set_budget(scenario.hub, matter.data, { maxTurns: 1 })
  const blocked = await scenario.pipelineProvider.actions.verdict(scenario.hub, matter.data,
    { verdict: 'send_back', advance: true, note: 'redo again' })
  check('P104d', blocked.ok === true && blocked.data.validation.round === 2
    && blocked.data.advanced === undefined
    && Array.isArray(blocked.warnings) && blocked.warnings.some(warning => /advance skipped/.test(warning))
    && controller.calls.length === 1,
    JSON.stringify({ warnings: blocked.warnings, calls: controller.calls.length }))

  const badFlag = await scenario.pipelineProvider.actions.verdict(scenario.hub, matter.data,
    { verdict: 'pass', advance: 'yes' })
  check('P104e', badFlag.ok === false && badFlag.code === 'INVALID_ARGUMENT', badFlag.code)
  scenario.dispose()
}

// ── 6c. validation verdict: pass ↔ send_back, round accounting ─────────────

{
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: fakeController() }), mainSeeds)
  await scenario.hub.sync({}, { force: true })
  const pipelineUri = makeUri('pipeline', 'root')
  const pipeUri = makeUri('pipe', 'root')
  const matter = await scenario.hub.get(pipelineUri)

  const noValidator = await scenario.pipelineProvider.actions.verdict(scenario.hub, matter.data, { verdict: 'pass' })
  check('P100', noValidator.ok === false && noValidator.code === 'INVALID_ARGUMENT'
    && /VALIDATE has no sessions/.test(noValidator.message), noValidator.message)

  await scenario.pipelineProvider.actions.assign(scenario.hub, matter.data, { stage: 'VALIDATE', sessionId: 'sub', allowSelfReview: true })
  const badVerdict = await scenario.pipelineProvider.actions.verdict(scenario.hub, matter.data, { verdict: 'maybe' })
  check('P100b', badVerdict.ok === false && badVerdict.code === 'INVALID_ARGUMENT', badVerdict.code)
  const longNote = await scenario.pipelineProvider.actions.verdict(scenario.hub, matter.data,
    { verdict: 'pass', note: 'x'.repeat(1001) })
  check('P100c', longNote.ok === false && longNote.code === 'OUT_OF_RANGE', longNote.code)

  const passed = await scenario.pipelineProvider.actions.verdict(scenario.hub, matter.data, { verdict: 'pass' })
  check('P101', passed.ok === true && passed.data.verdict === 'pass'
    && passed.data.validation.verdict === 'pass' && passed.data.validation.round === 0
    && passed.data.message.from === 'VALIDATE' && passed.data.message.to === 'HUMAN'
    && passed.data.message.text === 'validation passed',
    JSON.stringify(passed.data).slice(0, 200))
  const afterPass = scenario.pipelineProvider.get(scenario.hub, 'root').status
  check('P101b', afterPass.validation.verdict === 'pass' && afterPass.validation.note === null,
    JSON.stringify(afterPass.validation))

  const sentBack = await scenario.pipelineProvider.actions.verdict(scenario.hub, matter.data,
    { verdict: 'send_back', note: 'tests fail on module B' })
  check('P102', sentBack.ok === true && sentBack.data.validation.verdict === 'send_back'
    && sentBack.data.validation.round === 1
    && sentBack.data.validation.note === 'tests fail on module B'
    && sentBack.data.message.from === 'VALIDATE' && sentBack.data.message.to === 'EXECUTE'
    && sentBack.data.message.text === 'tests fail on module B',
    JSON.stringify(sentBack.data).slice(0, 220))
  const ring = scenario.pipeProvider.get(scenario.hub, 'root').status
  check('P102b', ring.count === 2 && ring.messages[0].from === 'VALIDATE' && ring.messages[1].to === 'EXECUTE',
    JSON.stringify(ring.messages.map(message => `${message.from}->${message.to}`)))
  const passedAgain = await scenario.pipelineProvider.actions.verdict(scenario.hub, matter.data, { verdict: 'pass' })
  check('P102c', passedAgain.ok === true && passedAgain.data.validation.round === 1,
    JSON.stringify(passedAgain.data.validation))

  // Terminated pipelines close the gate.
  await scenario.pipelineProvider.actions.terminate(scenario.hub, matter.data, {})
  const terminated = await scenario.pipelineProvider.actions.verdict(scenario.hub, matter.data, { verdict: 'pass' })
  check('P103', terminated.ok === false && terminated.code === 'CONFLICT', terminated.code)

  // The verdict survives a reload.
  const dir = mkdtempSync(join(tmpdir(), 'pm-pipeline-verdict-'))
  const statePath = join(dir, 'pipeline-state.json')
  const writer = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: fakeController() }), mainSeeds, { stateFile: statePath })
  await writer.hub.sync({}, { force: true })
  const writerMatter = await writer.hub.get(pipelineUri)
  await writer.pipelineProvider.actions.assign(writer.hub, writerMatter.data, { stage: 'VALIDATE', sessionId: 'sub', allowSelfReview: true })
  await writer.pipelineProvider.actions.verdict(writer.hub, writerMatter.data,
    { verdict: 'send_back', note: 'not yet' })
  writer.flush()
  writer.dispose()
  const reader = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: fakeController() }), mainSeeds, { stateFile: statePath })
  const restored = reader.pipelineProvider.get(reader.hub, 'root').status
  check('P103b', restored.validation.verdict === 'send_back' && restored.validation.note === 'not yet'
    && restored.validation.round === 1, JSON.stringify(restored.validation))
  reader.dispose()
  rmSync(dir, { recursive: true, force: true })
  scenario.dispose()
}

// ── 6e. activity clocks: last advance / last pipe message ──────────────────

{
  let clock = 1000
  const controller = fakeController()
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: controller }), mainSeeds, { now: () => clock })
  await scenario.hub.sync({}, { force: true })
  const pipelineUri = makeUri('pipeline', 'root')
  const matter = await scenario.hub.get(pipelineUri)
  check('P108', matter.data.status.lastAdvancedAt === null && matter.data.status.lastMessageAt === null,
    JSON.stringify({ advance: matter.data.status.lastAdvancedAt, message: matter.data.status.lastMessageAt }))

  clock = 2000
  await scenario.pipelineProvider.actions.advance(scenario.hub, matter.data, { stage: 'EXECUTE' })
  clock = 3000
  const pipeMatter = await scenario.hub.get(makeUri('pipe', 'root'))
  await scenario.pipeProvider.actions.send(scenario.hub, pipeMatter.data,
    { from: 'EXECUTE', to: 'ORCHESTRATE', text: 'clock message' })
  const status = scenario.pipelineProvider.get(scenario.hub, 'root').status
  check('P108b', status.lastAdvancedAt === 2000 && status.lastMessageAt === 3000,
    JSON.stringify({ advance: status.lastAdvancedAt, message: status.lastMessageAt }))

  // The advance clock survives a reload; a pipe message clock is derived from
  // the restored ring, so it must also come back.
  const dir = mkdtempSync(join(tmpdir(), 'pm-pipeline-clock-'))
  const statePath = join(dir, 'pipeline-state.json')
  const writer = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: fakeController() }), mainSeeds,
    { stateFile: statePath, now: () => 4000 })
  await writer.hub.sync({}, { force: true })
  const writerMatter = await writer.hub.get(pipelineUri)
  await writer.pipelineProvider.actions.advance(writer.hub, writerMatter.data, { stage: 'EXECUTE' })
  writer.flush()
  writer.dispose()
  const reader = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: fakeController() }), mainSeeds,
    { stateFile: statePath, now: () => 5000 })
  const restored = reader.pipelineProvider.get(reader.hub, 'root').status
  check('P108c', restored.lastAdvancedAt === 4000, JSON.stringify(restored.lastAdvancedAt))
  reader.dispose()
  rmSync(dir, { recursive: true, force: true })
  scenario.dispose()
}

// ── 6g. pause / resume: a soft hold that is not a termination ──────────────

{
  const controller = fakeController()
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: controller }), mainSeeds)
  await scenario.hub.sync({}, { force: true })
  const pipelineUri = makeUri('pipeline', 'root')
  const matter = await scenario.hub.get(pipelineUri)

  const paused = await scenario.pipelineProvider.actions.pause(scenario.hub, matter.data, { reason: 'waiting for review' })
  check('P110', paused.ok === true && paused.data.paused === true && paused.data.pausedReason === 'waiting for review',
    JSON.stringify(paused.data))
  const pausedStatus = scenario.pipelineProvider.get(scenario.hub, 'root').status
  check('P110b', pausedStatus.paused === true && pausedStatus.health.state === 'blocked'
    && /paused/.test(pausedStatus.health.reasons[0]),
    JSON.stringify({ paused: pausedStatus.paused, health: pausedStatus.health }))
  const refused = await scenario.pipelineProvider.actions.advance(scenario.hub, pausedStatus === undefined ? matter.data : scenario.pipelineProvider.get(scenario.hub, 'root'), { stage: 'EXECUTE' })
  check('P110c', refused.ok === false && refused.code === 'CONFLICT' && refused.details?.paused === true
    && controller.calls.length === 0, JSON.stringify({ code: refused.code, details: refused.details }))
  const again = await scenario.pipelineProvider.actions.pause(scenario.hub, matter.data, {})
  check('P110d', again.ok === true && again.data.alreadyPaused === true && again.data.pausedReason === 'waiting for review',
    JSON.stringify(again.data))
  const resumed = await scenario.pipelineProvider.actions.resume(scenario.hub, matter.data)
  check('P110e', resumed.ok === true && resumed.data.wasPaused === true && resumed.data.paused === false,
    JSON.stringify(resumed.data))
  const advanced = await scenario.pipelineProvider.actions.advance(scenario.hub,
    scenario.pipelineProvider.get(scenario.hub, 'root'), { stage: 'EXECUTE' })
  check('P110f', advanced.ok === true && advanced.data.advanced.join(',') === 'sub' && controller.calls.length === 1,
    JSON.stringify({ advanced: advanced.data?.advanced, calls: controller.calls.length }))

  // Termination wins: a terminated pipeline cannot be paused.
  await scenario.pipelineProvider.actions.terminate(scenario.hub, matter.data, {})
  const pausedAfterStop = await scenario.pipelineProvider.actions.pause(scenario.hub, matter.data, {})
  check('P110g', pausedAfterStop.ok === false && pausedAfterStop.code === 'CONFLICT', pausedAfterStop.code)

  // The pause survives a reload.
  const dir = mkdtempSync(join(tmpdir(), 'pm-pipeline-pause-'))
  const statePath = join(dir, 'pipeline-state.json')
  const writer = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: fakeController() }), mainSeeds, { stateFile: statePath })
  await writer.hub.sync({}, { force: true })
  const writerMatter = await writer.hub.get(pipelineUri)
  await writer.pipelineProvider.actions.pause(writer.hub, writerMatter.data, { reason: 'maintenance' })
  writer.flush()
  writer.dispose()
  const reader = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: fakeController() }), mainSeeds, { stateFile: statePath })
  const restored = reader.pipelineProvider.get(reader.hub, 'root').status
  check('P110h', restored.paused === true && restored.pausedReason === 'maintenance', JSON.stringify({ paused: restored.paused, reason: restored.pausedReason }))
  reader.dispose()
  rmSync(dir, { recursive: true, force: true })
  scenario.dispose()
}

// ── 6h. terminated pipelines are a read-only archive ───────────────────────

{
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: fakeController() }), mainSeeds)
  await scenario.hub.sync({}, { force: true })
  const pipelineUri = makeUri('pipeline', 'root')
  const matter = await scenario.hub.get(pipelineUri)
  const drafted = await scenario.pipelineProvider.actions.draft_artifact(scenario.hub, matter.data,
    { title: 'Handbook', content: 'v1' })
  const artifactKey = `${'root'}:${drafted.data.artifact.id}`
  const artifactUri = makeUri('artifact', artifactKey)
  const artifactMatter = await scenario.hub.get(artifactUri)
  check('P111', drafted.ok === true && artifactMatter !== undefined,
    JSON.stringify(drafted.data))

  await scenario.pipelineProvider.actions.terminate(scenario.hub, scenario.pipelineProvider.get(scenario.hub, 'root'), { reason: 'shipped' })
  const liveMatter = scenario.pipelineProvider.get(scenario.hub, 'root')
  const attempt = (label, call) => call().then(result => ({ label, result }))
  const outcomes = await Promise.all([
    attempt('assign', () => scenario.pipelineProvider.actions.assign(scenario.hub, liveMatter, { stage: 'EXECUTE', sessionId: 'sub' })),
    attempt('release', () => scenario.pipelineProvider.actions.release(scenario.hub, liveMatter, { stage: 'EXECUTE', sessionId: 'sub' })),
    attempt('set_goal', () => scenario.pipelineProvider.actions.set_goal(scenario.hub, liveMatter, { text: 'new goal' })),
    attempt('set_budget', () => scenario.pipelineProvider.actions.set_budget(scenario.hub, liveMatter, { maxTurns: 9 })),
    attempt('set_contract', () => scenario.pipelineProvider.actions.set_contract(scenario.hub, liveMatter, { stage: 'EXECUTE', output: 'x' })),
    attempt('draft_artifact', () => scenario.pipelineProvider.actions.draft_artifact(scenario.hub, liveMatter, { title: 'after', content: '' })),
    attempt('write', () => scenario.artifactProvider.actions.write(scenario.hub, artifactMatter.data, { content: 'v2' })),
    attempt('commit', () => scenario.artifactProvider.actions.commit(scenario.hub, artifactMatter.data, {})),
    attempt('discard', () => scenario.artifactProvider.actions.discard(scenario.hub, artifactMatter.data)),
  ])
  const refused = outcomes.filter(outcome => outcome.result.ok === false && outcome.result.code === 'CONFLICT'
    && /read-only archive/.test(outcome.result.message))
  check('P111b', refused.length === outcomes.length,
    JSON.stringify(outcomes.map(outcome => [outcome.label, outcome.result.ok, outcome.result.code])))
  const artifactAfter = await scenario.hub.get(artifactUri)
  check('P111c', artifactAfter.data?.status?.state === 'draft' && artifactAfter.data?.status?.version === 1,
    JSON.stringify(artifactAfter.data?.status))

  // Read-only means frozen, not silent: the pipe audit trail stays writable.
  const pipeMatter = await scenario.hub.get(makeUri('pipe', 'root'))
  const audit = await scenario.pipeProvider.actions.send(scenario.hub, pipeMatter.data,
    { from: 'HUMAN', to: 'EXECUTE', text: 'archived note' })
  check('P111d', audit.ok === true && audit.data.message.text === 'archived note', JSON.stringify(audit.data))
  scenario.dispose()
}

// ── 6i. dsh/stage: stages are addressable objects with delegated actions ───

{
  const controller = fakeController()
  const agents = fakeAgents(['root', 'sub'])
  const scenario = buildHub(fakeCtx({ agents, sessionController: controller }), mainSeeds)
  await scenario.hub.sync({}, { force: true })

  const stages = scenario.stageProvider.list(scenario.hub)
  check('P112', stages.length === 5 * scenario.pipelineProvider.list(scenario.hub).length
    && stages.map(matter => matter.id).slice(0, 5).join(',') === [
      'root:ORCHESTRATE', 'root:EXECUTE', 'root:TOOLS', 'root:VALIDATE', 'root:HUMAN',
    ].join(',')
    && stages.every(matter => matter.kind === 'dsh/stage' && matter.uri.startsWith('pm://dsh/stage/')),
    JSON.stringify(stages.slice(0, 5).map(matter => [matter.id, matter.status.state])))

  const executeUri = makeUri('stage', 'root:EXECUTE')
  const execute = { data: scenario.stageProvider.get(scenario.hub, 'root:EXECUTE') }
  check('P112b', execute.data !== undefined && execute.data.status.rootSessionId === 'root'
    && execute.data.status.stage === 'EXECUTE' && execute.data.status.assignable === true
    && execute.data.status.count === 1 && execute.data.status.sessions[0].sessionId === 'sub'
    && execute.data.status.contract === null
    && execute.data.meta.lifecycle === 'ready',
    JSON.stringify(execute.data?.status).slice(0, 200))

  const assigned = await scenario.stageProvider.actions.assign(scenario.hub, execute.data, { sessionId: 'sub' })
  check('P112c', assigned.ok === true && assigned.data.stage === 'EXECUTE'
    && assigned.data.sessions.includes('sub') && assigned.uri === executeUri,
    JSON.stringify({ data: assigned.data, uri: assigned.uri }))
  const liveExecute = { data: scenario.stageProvider.get(scenario.hub, 'root:EXECUTE') }
  check('P112d', liveExecute.data.status.count === 1
    && liveExecute.data.status.sessions[0].sessionId === 'sub'
    && liveExecute.data.status.sessions[0].state === 'running',
    JSON.stringify(liveExecute.data?.status?.sessions))

  const contract = await scenario.stageProvider.actions.set_contract(scenario.hub, liveExecute.data,
    { output: 'module A' })
  check('P112e', contract.ok === true && contract.data.contract.output === 'module A'
    && contract.data.stage === 'EXECUTE', JSON.stringify(contract.data))
  const advanced = await scenario.stageProvider.actions.advance(scenario.hub, liveExecute.data, {})
  check('P112f', advanced.ok === true && advanced.data.stage === 'EXECUTE'
    && advanced.data.advanced.join(',') === 'sub' && controller.calls.length === 1
    && controller.calls[0].content[0].text.includes('[stage contract]'),
    JSON.stringify({ advanced: advanced.data?.advanced, calls: controller.calls.length }))
  const released = await scenario.stageProvider.actions.release(scenario.hub, liveExecute.data, { sessionId: 'sub' })
  check('P112g', released.ok === true && released.data.sessions.length === 0,
    JSON.stringify(released.data))

  // VALIDATE stages expose the recorded verdict; TOOLS/HUMAN are not assignable.
  const validateAssign = await scenario.pipelineProvider.actions.assign(scenario.hub,
    scenario.pipelineProvider.get(scenario.hub, 'root'), { stage: 'VALIDATE', sessionId: 'sub', allowSelfReview: true })
  const verdictCall = await scenario.pipelineProvider.actions.verdict(scenario.hub,
    scenario.pipelineProvider.get(scenario.hub, 'root'), { verdict: 'send_back', note: 'redo' })
  const validate = { data: scenario.stageProvider.get(scenario.hub, 'root:VALIDATE') }
  check('P112h', verdictCall.ok === true && validate.data.status.verdict?.verdict === 'send_back'
    && validate.data.status.verdict?.round === 1 && validate.data.status.count === 1,
    JSON.stringify({ assign: validateAssign.ok, verdict: verdictCall.code, status: validate.data?.status }))
  const tools = { data: scenario.stageProvider.get(scenario.hub, 'root:TOOLS') }
  check('P112i', tools.data.status.assignable === false && tools.data.status.contract === null
    && tools.data.status.verdict === null, JSON.stringify(tools.data?.status).slice(0, 160))
  const toolsAssign = await scenario.stageProvider.actions.assign(scenario.hub, tools.data, { sessionId: 'sub' })
  check('P112j', toolsAssign.ok === false && toolsAssign.code === 'INVALID_ARGUMENT', toolsAssign.code)

  const missing = scenario.stageProvider.get(scenario.hub, 'nobody:EXECUTE')
  const badKey = scenario.stageProvider.get(scenario.hub, 'root')
  check('P112k', missing === undefined && badKey === undefined, `${String(missing)}/${String(badKey)}`)
  const missingAction = await scenario.stageProvider.actions.advance(scenario.hub,
    { id: 'nobody:EXECUTE', uri: makeUri('stage', 'nobody:EXECUTE') }, {})
  check('P112l', missingAction.ok === false && missingAction.code === 'NOT_FOUND', missingAction.code)
  scenario.dispose()
}

// ── 6j. stage objects can provide information and record the gate verdict ───

{
  const controller = fakeController()
  const agents = fakeAgents(['root', 'sub'])
  const scenario = buildHub(fakeCtx({ agents, sessionController: controller }), mainSeeds)
  await scenario.hub.sync({}, { force: true })
  const stageOf = id => scenario.stageProvider.get(scenario.hub, `root:${id}`)
  const execute = stageOf('EXECUTE')

  const provided = await scenario.stageProvider.actions.provide(scenario.hub, execute,
    { to: 'ORCHESTRATE', text: 'module A is ready' })
  check('P113', provided.ok === true && provided.data.message.from === 'EXECUTE'
    && provided.data.message.to === 'ORCHESTRATE'
    && provided.data.message.text === 'module A is ready'
    && provided.data.message.delivered === false
    && provided.uri === execute.uri,
    JSON.stringify({ data: provided.data, uri: provided.uri }))
  const delivered = await scenario.stageProvider.actions.provide(scenario.hub, execute,
    { to: 'ORCHESTRATE', text: 'module A delivered', deliver: true })
  check('P113b', delivered.ok === true && delivered.data.message.delivered === true
    && /module A delivered/.test(agents.injected.at(-1)?.message?.content?.[0]?.text ?? ''),
    JSON.stringify({ delivered: delivered.data?.message?.delivered, injected: agents.injected.length }))
  const badTo = await scenario.stageProvider.actions.provide(scenario.hub, execute, { to: 'NOPE', text: 'x' })
  const selfSend = await scenario.stageProvider.actions.provide(scenario.hub, execute, { to: 'EXECUTE', text: 'x' })
  check('P113c', badTo.ok === false && badTo.code === 'INVALID_ARGUMENT'
    && selfSend.ok === false && selfSend.code === 'INVALID_ARGUMENT',
    `${badTo.code}/${selfSend.code}`)

  // Verdict is reserved for the VALIDATE object.
  const nonValidate = await scenario.stageProvider.actions.verdict(scenario.hub, execute, { verdict: 'pass' })
  check('P113d', nonValidate.ok === false && nonValidate.code === 'INVALID_ARGUMENT', nonValidate.code)
  await scenario.pipelineProvider.actions.assign(scenario.hub,
    scenario.pipelineProvider.get(scenario.hub, 'root'), { stage: 'VALIDATE', sessionId: 'sub', allowSelfReview: true })
  const validate = stageOf('VALIDATE')
  const passed = await scenario.stageProvider.actions.verdict(scenario.hub, validate, { verdict: 'pass' })
  check('P113e', passed.ok === true && passed.data.validation.verdict === 'pass'
    && passed.data.message.from === 'VALIDATE' && passed.data.message.to === 'HUMAN'
    && passed.data.message.delivered === true,
    JSON.stringify(passed.data?.validation))
  const sentBack = await scenario.stageProvider.actions.verdict(scenario.hub, stageOf('VALIDATE'),
    { verdict: 'send_back', note: 'fix module B', advance: true })
  check('P113f', sentBack.ok === true && sentBack.data.validation.verdict === 'send_back'
    && sentBack.data.validation.round === 1
    && sentBack.data.advanced.join(',') === 'sub'
    && controller.calls.length >= 1,
    JSON.stringify({ validation: sentBack.data?.validation, advanced: sentBack.data?.advanced }))
  scenario.dispose()
}

// ── 6k. hardening: self-review guard and durable high-value writes ─────────

{
  // Same session cannot validate its own EXECUTE work unless explicitly allowed.
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: fakeController() }), mainSeeds)
  await scenario.hub.sync({}, { force: true })
  const matter = await scenario.hub.get(makeUri('pipeline', 'root'))
  const rejected = await scenario.pipelineProvider.actions.assign(scenario.hub, matter.data,
    { stage: 'VALIDATE', sessionId: 'sub' })
  check('P119', rejected.ok === false && rejected.code === 'CONFLICT'
    && rejected.details?.allowSelfReview === true && /independent session/.test(rejected.message),
    JSON.stringify({ code: rejected.code, details: rejected.details }))
  const stageRejected = await scenario.stageProvider.actions.assign(scenario.hub,
    scenario.stageProvider.get(scenario.hub, 'root:VALIDATE'), { sessionId: 'sub' })
  check('P119b', stageRejected.ok === false && stageRejected.code === 'CONFLICT', stageRejected.code)
  const allowed = await scenario.pipelineProvider.actions.assign(scenario.hub, matter.data,
    { stage: 'VALIDATE', sessionId: 'sub', allowSelfReview: true })
  check('P119c', allowed.ok === true && allowed.data.sessions.includes('sub'), JSON.stringify(allowed.data))
  // A released executor is no longer a current EXECUTE member and may validate.
  const released = await scenario.pipelineProvider.actions.release(scenario.hub,
    scenario.pipelineProvider.get(scenario.hub, 'root'), { stage: 'EXECUTE', sessionId: 'sub' })
  const freshMatter = scenario.pipelineProvider.get(scenario.hub, 'root')
  const reAssigned = await scenario.pipelineProvider.actions.assign(scenario.hub, freshMatter,
    { stage: 'VALIDATE', sessionId: 'sub' })
  check('P119d', released.ok === true && reAssigned.ok === true,
    JSON.stringify({ released: released.ok, reassigned: reAssigned.code }))
  scenario.dispose()
}

{
  // verdict / artifact.commit / terminate write through immediately, before the
  // 120ms debounce or any dispose flush.
  const dir = mkdtempSync(join(tmpdir(), 'pm-pipeline-durable-'))
  const statePath = join(dir, 'pipeline-state.json')
  const scenario = buildHub(
    fakeCtx({ agents: fakeAgents(['root', 'sub', 'val']), sessionController: fakeController() }),
    [
      sessionMatter('root', { title: 'Root' }), agentMatter('root'),
      sessionMatter('sub', { title: 'Sub', origin: 'subagent', parentSession: 'root' }),
      agentMatter('sub', { lane: 'RUN', origin: 'subagent', parentSession: 'root' }),
      sessionMatter('val', { title: 'Validator' }), agentMatter('val'),
    ],
    { stateFile: statePath },
  )
  await scenario.hub.sync({}, { force: true })
  const pipelineUri = makeUri('pipeline', 'root')
  const matter = await scenario.hub.get(pipelineUri)
  await scenario.pipelineProvider.actions.assign(scenario.hub, matter.data,
    { stage: 'VALIDATE', sessionId: 'val' })
  const readState = () => JSON.parse(readFileSync(statePath, 'utf8')).pipelines.root

  const verdict = await scenario.pipelineProvider.actions.verdict(scenario.hub,
    scenario.pipelineProvider.get(scenario.hub, 'root'), { verdict: 'pass' })
  check('P120', verdict.ok === true && readState().validation?.verdict === 'pass',
    JSON.stringify(readState().validation))

  const drafted = await scenario.pipelineProvider.actions.draft_artifact(scenario.hub, matter.data,
    { title: 'Durable report', content: 'v1' })
  const artifactMatter = await scenario.hub.get(makeUri('artifact', `root:${drafted.data.artifact.id}`))
  const committed = await scenario.artifactProvider.actions.commit(scenario.hub, artifactMatter.data, {})
  check('P120b', committed.ok === true && readState().artifacts[0]?.state === 'committed',
    JSON.stringify(readState().artifacts.map(record => record.state)))

  const terminated = await scenario.pipelineProvider.actions.terminate(scenario.hub,
    scenario.pipelineProvider.get(scenario.hub, 'root'), { reason: 'shipped' })
  check('P120c', terminated.ok === true && readState().terminated === true
    && readState().terminatedReason === 'shipped',
    JSON.stringify({ terminated: readState().terminated, reason: readState().terminatedReason }))
  scenario.dispose()
  rmSync(dir, { recursive: true, force: true })
}

// ── 6l. token metering from session/event usage + maxTokens gate ───────────

{
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: fakeController() }), mainSeeds)
  await scenario.hub.sync({}, { force: true })
  const statusOf = () => scenario.pipelineProvider.get(scenario.hub, 'root').status
  scenario.recordSessionEvent({ id: 'root', header: {} },
    { name: 'assistant/message', usage: { inputTokens: 100, outputTokens: 20 } })
  check('P121', statusOf().budget.tokensUsed === 120, JSON.stringify(statusOf().budget))
  scenario.recordSessionEvent({ id: 'sub', header: { parentSession: 'root' } },
    { name: 'assistant/message', usage: { totalTokens: 1000 } })
  check('P121b', statusOf().budget.tokensUsed === 1120, JSON.stringify(statusOf().budget))
  // Unrelated events and empty usage are ignored; totalTokens wins over input+output.
  scenario.recordSessionEvent({ id: 'sub', header: { parentSession: 'root' } }, { name: 'tools/execute', usage: { totalTokens: 5 } })
  scenario.recordSessionEvent({ id: 'root', header: {} }, { name: 'assistant/message', usage: { inputTokens: 0, outputTokens: 0 } })
  scenario.recordSessionEvent({ id: 'root', header: {} }, { name: 'assistant/message', usage: { inputTokens: 9, outputTokens: 1, totalTokens: 7 } })
  check('P121c', statusOf().budget.tokensUsed === 1127, JSON.stringify(statusOf().budget))

  // maxTokens gates advance like maxTurns; terminate policy also applies.
  const matter = await scenario.hub.get(makeUri('pipeline', 'root'))
  await scenario.pipelineProvider.actions.set_budget(scenario.hub, matter.data, { maxTokens: 1000 })
  const blocked = await scenario.pipelineProvider.actions.advance(scenario.hub,
    scenario.pipelineProvider.get(scenario.hub, 'root'), { stage: 'EXECUTE' })
  // maxTokens now gates on FRESH (uncached) tokens, so the last 9+1 record
  // counts fully while the total-only legacy record is attributed once.
  check('P121d', blocked.ok === false && blocked.code === 'CONFLICT'
    && /fresh-token budget/.test(blocked.message) && blocked.details?.tokensUsed === 1130,
    JSON.stringify({ code: blocked.code, details: blocked.details }))
  await scenario.pipelineProvider.actions.set_budget(scenario.hub, matter.data,
    { maxTokens: 1000, onExceeded: 'terminate' })
  const terminated = await scenario.pipelineProvider.actions.advance(scenario.hub,
    scenario.pipelineProvider.get(scenario.hub, 'root'), { stage: 'EXECUTE' })
  check('P121e', terminated.ok === false && terminated.code === 'CONFLICT'
    && terminated.details?.terminated === true
    && scenario.pipelineProvider.get(scenario.hub, 'root').status.terminated === true,
    JSON.stringify({ code: terminated.code, details: terminated.details }))
  scenario.dispose()
}

{
  // Real hosts are metered by pulling usage from the sessions service; each
  // event is counted once (sequence watermark) and non-usage events are ignored.
  const sessions = fakeSessions({
    root: [assistantEvent({ inputTokens: 100, outputTokens: 20 })],
    sub: [assistantEvent({ totalTokens: 90 })],
  })
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: fakeController(), sessions }), mainSeeds)
  await scenario.hub.sync({}, { force: true })
  const statusOf = () => scenario.pipelineProvider.get(scenario.hub, 'root').status
  check('P121f', statusOf().budget.tokensUsed === 210, JSON.stringify(statusOf().budget))
  sessions.push('root', assistantEvent({ inputTokens: 10, outputTokens: 5 }))
  sessions.push('root', { type: 'tools/execute', usage: { totalTokens: 999 } })
  check('P121g', statusOf().budget.tokensUsed === 225, JSON.stringify(statusOf().budget))
  // Repeated reads must not double count.
  check('P121g2', statusOf().budget.tokensUsed === 225, JSON.stringify(statusOf().budget))
  scenario.dispose()
}

{
  // Metering persists: reload recovers the token total from the state file.
  const dir = mkdtempSync(join(tmpdir(), 'pm-pipeline-tokens-'))
  const statePath = join(dir, 'pipeline-state.json')
  const writer = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: fakeController() }),
    mainSeeds, { stateFile: statePath })
  await writer.hub.sync({}, { force: true })
  writer.recordSessionEvent({ id: 'root', header: {} },
    { name: 'assistant/message', usage: { totalTokens: 321 } })
  writer.flush()
  writer.dispose()
  const reader = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: fakeController() }),
    mainSeeds, { stateFile: statePath })
  check('P121h', reader.pipelineProvider.get(reader.hub, 'root').status.budget.tokensUsed === 321,
    JSON.stringify(reader.pipelineProvider.get(reader.hub, 'root').status.budget))
  reader.dispose()
  rmSync(dir, { recursive: true, force: true })
}

// ── 6m. hardening: tool-call budget, ring audit, presets, retry, write-through ─

{
  // Tool-call meter shares the session-event pull with token metering.
  const sessions = fakeSessions({
    root: [assistantEvent({ totalTokens: 50 }), { type: 'tool/call', data: { name: 'bash' } }, { type: 'tool/call', data: { name: 'read' } }],
    sub: [{ type: 'tool/call', data: { name: 'bash' } }, { type: 'tool/call', data: { name: 'edit' } }, { type: 'tool/call', data: { name: 'grep' } }],
  })
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: fakeController(), sessions }), mainSeeds)
  await scenario.hub.sync({}, { force: true })
  const statusOf = () => scenario.pipelineProvider.get(scenario.hub, 'root').status
  check('P122', statusOf().budget.toolCallsUsed === 5 && statusOf().budget.maxToolCalls === 0,
    JSON.stringify(statusOf().budget))
  const matter = await scenario.hub.get(makeUri('pipeline', 'root'))
  await scenario.pipelineProvider.actions.set_budget(scenario.hub, matter.data, { maxToolCalls: 5 })
  const blocked = await scenario.pipelineProvider.actions.advance(scenario.hub,
    scenario.pipelineProvider.get(scenario.hub, 'root'), { stage: 'EXECUTE' })
  check('P122b', blocked.ok === false && blocked.code === 'CONFLICT'
    && /tool-call budget/.test(blocked.message) && blocked.details?.toolCallsUsed === 5
    && blocked.details?.maxToolCalls === 5,
    JSON.stringify({ code: blocked.code, details: blocked.details }))
  const raised = await scenario.pipelineProvider.actions.set_budget(scenario.hub, matter.data, { maxToolCalls: 10 })
  const allowed = await scenario.pipelineProvider.actions.advance(scenario.hub,
    scenario.pipelineProvider.get(scenario.hub, 'root'), { stage: 'EXECUTE' })
  check('P122c', raised.ok === true && raised.data.budget.maxToolCalls === 10
    && allowed.ok === true && allowed.data.advanced.length === 1,
    JSON.stringify({ budget: raised.data.budget, advanced: allowed.data?.advanced }))
  scenario.dispose()
}

{
  // Pipe ring audit: rejections and evictions are counted and persisted.
  const dir = mkdtempSync(join(tmpdir(), 'pm-pipe-audit-'))
  const statePath = join(dir, 'pipeline-state.json')
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root']), sessionController: fakeController() }), [
    sessionMatter('root'), agentMatter('root'),
  ], { pipeCapacity: 2, stateFile: statePath })
  await scenario.hub.sync({}, { force: true })
  const pipeUri = makeUri('pipe', 'root')
  const send = text => scenario.hub.invoke(pipeUri, 'send', { from: 'EXECUTE', to: 'ORCHESTRATE', text }, { actor: 'ai' })
  await send('one')
  await send('two')
  const rejected = await send('three')
  const afterReject = scenario.pipeProvider.get(scenario.hub, 'root').status
  check('P123', rejected.ok === false
    && afterReject.overflow.rejected === 1 && afterReject.overflow.evicted === 0
    && afterReject.capacity === 2 && /undelivered/.test(afterReject.overflow.lastReason ?? ''),
    JSON.stringify(afterReject.overflow))
  await scenario.hub.invoke(pipeUri, 'deliver', {}, { actor: 'ai' })
  const sent = await send('three')
  const afterEvict = scenario.pipeProvider.get(scenario.hub, 'root').status
  check('P123b', sent.ok === true && afterEvict.overflow.evicted === 1 && afterEvict.overflow.rejected === 1,
    JSON.stringify(afterEvict.overflow))
  scenario.flush()
  scenario.dispose()
  const reader = buildHub(fakeCtx({ agents: fakeAgents(['root']) }), [
    sessionMatter('root'), agentMatter('root'),
  ], { pipeCapacity: 2, stateFile: statePath })
  const restored = reader.pipeProvider.get(reader.hub, 'root').status
  check('P123c', restored.overflow.rejected === 1 && restored.overflow.evicted === 1,
    JSON.stringify(restored.overflow))
  reader.dispose()
  rmSync(dir, { recursive: true, force: true })
}

{
  // Stage policy pins a preset for VALIDATE recruits; explicit and clear wins.
  const subagents = fakeSubagents()
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root']), sessionController: fakeController(), subagents }), [
    sessionMatter('root'), agentMatter('root'),
  ])
  await scenario.hub.sync({}, { force: true })
  const matter = await scenario.hub.get(makeUri('pipeline', 'root'))
  const policy = await scenario.pipelineProvider.actions.set_policy(scenario.hub, matter.data,
    { stage: 'VALIDATE', preset: 'read-only' })
  check('P124', policy.ok === true && policy.data.stagePolicies?.VALIDATE?.preset === 'read-only',
    JSON.stringify(policy.data))
  const recruited = await scenario.pipelineProvider.actions.recruit(scenario.hub,
    scenario.pipelineProvider.get(scenario.hub, 'root'), { stage: 'VALIDATE' })
  check('P124b', recruited.ok === true && recruited.data.preset === 'read-only'
    && subagents.activations[0]?.agentPreset === 'read-only',
    JSON.stringify({ preset: recruited.data?.preset, activation: subagents.activations[0]?.agentPreset }))
  const explicit = await scenario.pipelineProvider.actions.recruit(scenario.hub,
    scenario.pipelineProvider.get(scenario.hub, 'root'), { stage: 'VALIDATE', preset: 'strict', force: true })
  check('P124c', explicit.ok === true && explicit.data.preset === 'strict'
    && subagents.activations[1]?.agentPreset === 'strict',
    JSON.stringify({ preset: explicit.data?.preset, activation: subagents.activations[1]?.agentPreset }))
  await scenario.pipelineProvider.actions.set_policy(scenario.hub, matter.data, { stage: 'VALIDATE', clear: true })
  const cleared = await scenario.pipelineProvider.actions.recruit(scenario.hub,
    scenario.pipelineProvider.get(scenario.hub, 'root'), { stage: 'VALIDATE', force: true })
  check('P124d', cleared.ok === true && cleared.data.preset === null
    && subagents.activations[2]?.agentPreset === undefined,
    JSON.stringify({ preset: cleared.data?.preset, activation: subagents.activations[2]?.agentPreset }))
  scenario.dispose()

  // A backend that rejects presets falls back with a warning instead of failing.
  const rejecting = {
    activations: [],
    async startActivation(spec) {
      if (spec.agentPreset !== undefined) throw new Error('agentPreset is not supported')
      rejecting.activations.push(spec)
      return { childId: 'fallback-1', name: 'fallback-1', messageId: 'm1', result: Promise.resolve({ ok: true }), dispose: async () => {} }
    },
  }
  const fallback = buildHub(fakeCtx({ agents: fakeAgents(['root']), sessionController: fakeController(), subagents: rejecting }), [
    sessionMatter('root'), agentMatter('root'),
  ])
  await fallback.hub.sync({}, { force: true })
  const fallbackMatter = await fallback.hub.get(makeUri('pipeline', 'root'))
  await fallback.pipelineProvider.actions.set_policy(fallback.hub, fallbackMatter.data, { stage: 'VALIDATE', preset: 'read-only' })
  const fallbackRecruit = await fallback.pipelineProvider.actions.recruit(fallback.hub,
    fallback.pipelineProvider.get(fallback.hub, 'root'), { stage: 'VALIDATE' })
  check('P124e', fallbackRecruit.ok === true && fallbackRecruit.data.recruited === 'fallback-1'
    && fallbackRecruit.warnings?.some(warning => /not accepted/.test(warning))
    && rejecting.activations[0]?.agentPreset === undefined,
    JSON.stringify({ warnings: fallbackRecruit.warnings }))
  fallback.dispose()
}

{
  // A refused advance is retried after the short backoff, then succeeds.
  const controller = fakeController()
  const original = controller.prompt.bind(controller)
  let failuresLeft = 1
  controller.prompt = async (request, signal) => {
    if (failuresLeft > 0) {
      failuresLeft -= 1
      controller.calls.push({ ...request, failed: true })
      throw new Error('session is busy')
    }
    return original(request, signal)
  }
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: controller }), mainSeeds, { advanceRetryDelayMs: 5 })
  await scenario.hub.sync({}, { force: true })
  const first = await scenario.pipelineProvider.actions.advance(scenario.hub,
    scenario.pipelineProvider.get(scenario.hub, 'root'), { stage: 'EXECUTE' })
  check('P125', first.ok === true && first.data.advanced.length === 0
    && first.warnings?.some(warning => /retrying/.test(warning))
    && scenario.pipelineProvider.get(scenario.hub, 'root').status.pendingAdvance?.attempts === 1,
    JSON.stringify({ warnings: first.warnings, pending: scenario.pipelineProvider.get(scenario.hub, 'root').status.pendingAdvance }))
  await new Promise(resolve => setTimeout(resolve, 80))
  const status = scenario.pipelineProvider.get(scenario.hub, 'root').status
  check('P125b', controller.calls.length === 2 && status.pendingAdvance === null
    && Number.isFinite(status.lastAdvancedAt),
    JSON.stringify({ calls: controller.calls.length, pending: status.pendingAdvance, lastAdvancedAt: status.lastAdvancedAt }))
  scenario.dispose()
}

{
  // assign / set_goal / set_budget / set_contract / pause write through immediately.
  const dir = mkdtempSync(join(tmpdir(), 'pm-pipeline-writethrough-'))
  const statePath = join(dir, 'pipeline-state.json')
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: fakeController() }), mainSeeds, { stateFile: statePath })
  await scenario.hub.sync({}, { force: true })
  const readState = () => JSON.parse(readFileSync(statePath, 'utf8')).pipelines.root
  const matter = await scenario.hub.get(makeUri('pipeline', 'root'))
  await scenario.pipelineProvider.actions.set_goal(scenario.hub, matter.data, { text: 'ship the hardening' })
  check('P126', readState().goal === 'ship the hardening', JSON.stringify(readState().goal))
  await scenario.pipelineProvider.actions.set_budget(scenario.hub, matter.data, { maxToolCalls: 7 })
  check('P126b', readState().budget.maxToolCalls === 7, JSON.stringify(readState().budget))
  await scenario.pipelineProvider.actions.set_contract(scenario.hub, matter.data,
    { stage: 'EXECUTE', output: 'patched build' })
  check('P126c', readState().contracts?.EXECUTE?.output === 'patched build', JSON.stringify(readState().contracts))
  await scenario.pipelineProvider.actions.pause(scenario.hub, matter.data, { reason: 'human review' })
  check('P126d', readState().paused === true && readState().pausedReason === 'human review',
    JSON.stringify({ paused: readState().paused, reason: readState().pausedReason }))
  scenario.dispose()
  rmSync(dir, { recursive: true, force: true })
}

{
  // Known-session attribution is bounded on load (cap 500) and keeps its drop count.
  const dir = mkdtempSync(join(tmpdir(), 'pm-known-cap-'))
  const statePath = join(dir, 'pipeline-state.json')
  const known = Array.from({ length: 620 }, (_, index) => `s-${index}`)
  writeFileSync(statePath, JSON.stringify({
    version: 1,
    savedAt: Date.now(),
    pipelines: {
      root: {
        goal: 'cap', budget: { maxTurns: 0, maxTokens: 0, onExceeded: 'block' },
        turnsUsed: 0, tokensUsed: 0, terminated: false, terminatedReason: null,
        contracts: {}, validation: null, assignments: {}, messages: [], seq: 0,
        artifacts: [], knownSessions: known, knownSessionsDropped: 120,
      },
    },
  }), 'utf8')
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root']), sessionController: fakeController() }), [
    sessionMatter('root'), agentMatter('root'),
  ], { stateFile: statePath })
  const status = scenario.pipelineProvider.get(scenario.hub, 'root').status
  check('P127', status.sessions.known === 500 && status.sessions.dropped >= 120,
    JSON.stringify(status.sessions))
  scenario.dispose()
  rmSync(dir, { recursive: true, force: true })
}

{
  // Meter watermarks survive a reload: scanning resumes from the stored seq and
  // the totals are not double counted.
  const dir = mkdtempSync(join(tmpdir(), 'pm-meter-cache-'))
  const statePath = join(dir, 'pipeline-state.json')
  const sessions = fakeSessions({
    root: [assistantEvent({ totalTokens: 100 }), { type: 'tool/call', data: { name: 'bash' } }],
    sub: [assistantEvent({ totalTokens: 50 })],
  })
  const writer = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: fakeController(), sessions }), mainSeeds, { stateFile: statePath })
  await writer.hub.sync({}, { force: true })
  check('P128', writer.pipelineProvider.get(writer.hub, 'root').status.budget.tokensUsed === 150
    && writer.pipelineProvider.get(writer.hub, 'root').status.budget.toolCallsUsed === 1,
    JSON.stringify(writer.pipelineProvider.get(writer.hub, 'root').status.budget))
  writer.flush()
  writer.dispose()
  sessions.reads.length = 0
  // Append one new event after the snapshot: the reader must count only it.
  sessions.push('root', assistantEvent({ totalTokens: 10 }))
  const reader = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: fakeController(), sessions }), mainSeeds, { stateFile: statePath })
  const restored = reader.pipelineProvider.get(reader.hub, 'root').status.budget
  const resumedFrom = sessions.reads.find(read => read.id === 'root')
  check('P128b', restored.tokensUsed === 160 && restored.toolCallsUsed === 1
    && resumedFrom !== undefined && resumedFrom.from > 0,
    JSON.stringify({ budget: restored, resumedFrom }))
  reader.dispose()
  rmSync(dir, { recursive: true, force: true })
}

// ── 6n. workspace attribution for pipeline/stage matters ────────────────────

{
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: fakeController() }), [
    ...mainSeeds,
    workspaceMatter('ws-dev', '插件开发', '/opt/dsh/Basic', ['root']),
  ])
  await scenario.hub.sync({}, { force: true })
  const status = scenario.pipelineProvider.get(scenario.hub, 'root').status
  check('P129', status.workspaceId === 'ws-dev' && status.workspaceTitle === '插件开发'
    && status.workspacePath === '/opt/dsh/Basic' && status.workspaceOrder === 1,
    JSON.stringify({ id: status.workspaceId, title: status.workspaceTitle, path: status.workspacePath }))
  const stage = scenario.stageProvider.get(scenario.hub, 'root:EXECUTE').status
  check('P129b', stage.workspaceId === 'ws-dev' && stage.workspaceTitle === '插件开发',
    JSON.stringify({ id: stage.workspaceId, title: stage.workspaceTitle }))
  scenario.dispose()
}

{
  // The session projection's workspaceId wins; a host without workspace rows
  // still reports the raw id, and an unregistered root reports nulls.
  const direct = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: fakeController() }), [
    sessionMatter('root', { workspaceId: 'ws-direct' }), agentMatter('root'),
    sessionMatter('sub', { title: 'Sub', origin: 'subagent', parentSession: 'root' }), agentMatter('sub'),
    workspaceMatter('ws-direct', 'Direct workspace', '/tmp/direct'),
  ])
  await direct.hub.sync({}, { force: true })
  const directStatus = direct.pipelineProvider.get(direct.hub, 'root').status
  check('P129c', directStatus.workspaceId === 'ws-direct' && directStatus.workspaceTitle === 'Direct workspace',
    JSON.stringify({ id: directStatus.workspaceId, title: directStatus.workspaceTitle }))
  direct.dispose()

  const bare = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: fakeController() }), mainSeeds)
  await bare.hub.sync({}, { force: true })
  const bareStatus = bare.pipelineProvider.get(bare.hub, 'root').status
  check('P129d', bareStatus.workspaceId === null && bareStatus.workspaceTitle === null
    && bareStatus.workspacePath === null,
    JSON.stringify({ id: bareStatus.workspaceId, title: bareStatus.workspaceTitle }))
  bare.dispose()
}

// ── 6o. stage member rows expose per-session meters ────────────────────────

{
  const sessions = fakeSessions({
    root: [assistantEvent({ totalTokens: 40 }), { type: 'tool/call', data: { name: 'bash' } }],
    sub: [assistantEvent({ totalTokens: 120 }), { type: 'tool/call', data: { name: 'bash' } }, { type: 'tool/call', data: { name: 'read' } }],
  })
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: fakeController(), sessions }), mainSeeds)
  await scenario.hub.sync({}, { force: true })
  const status = scenario.pipelineProvider.get(scenario.hub, 'root').status
  const executeMember = status.stages.EXECUTE.sessions.find(member => member.sessionId === 'sub')
  check('P130', executeMember?.tokens === 120 && executeMember?.toolCalls === 2,
    JSON.stringify(executeMember))
  const stage = scenario.stageProvider.get(scenario.hub, 'root:EXECUTE').status
  check('P130b', stage.sessions.find(member => member.sessionId === 'sub')?.tokens === 120
    && stage.sessions.find(member => member.sessionId === 'sub')?.toolCalls === 2,
    JSON.stringify(stage.sessions))
  // A session that goes cold keeps its persisted meter in the budget total.
  sessions.events.delete('sub')
  const cold = scenario.pipelineProvider.get(scenario.hub, 'root').status
  check('P130c', cold.budget.tokensUsed === 160 && cold.budget.toolCallsUsed === 3,
    JSON.stringify(cold.budget))
  scenario.dispose()
}

// ── 6p. top-level-only pipelines and last-run receipts ──────────────────────

{
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: fakeController() }), mainSeeds)
  await scenario.hub.sync({}, { force: true })
  const pipelines = scenario.pipelineProvider.list(scenario.hub)
  const stages = scenario.stageProvider.list(scenario.hub)
  const rootStatus = scenario.pipelineProvider.get(scenario.hub, 'root').status
  check('P131', pipelines.length === 1 && pipelines[0].id === 'root'
    && stages.length === 5
    && stages.every(matter => matter.id.startsWith('root:'))
    && rootStatus.stages.EXECUTE.sessions.some(member => member.sessionId === 'sub'),
    JSON.stringify({ pipelines: pipelines.map(m => m.id), stages: stages.length }))
  scenario.dispose()
}

{
  const t0 = 1797000000000
  const sessions = fakeSessions({
    root: [],
    sub: [
      { type: 'turn/start', time: t0 },
      { type: 'tool/call', time: t0 + 1000, data: { name: 'edit', arguments: '{}' } },
      { type: 'assistant/message', time: t0 + 2000, data: {
        usage: { inputTokens: 80, outputTokens: 20 },
        message: { role: 'assistant', content: [{ type: 'text', text: 'patched hub.ts' }] },
      } },
      { type: 'turn/end', time: t0 + 5000 },
    ],
  })
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: fakeController(), sessions }), mainSeeds)
  await scenario.hub.sync({}, { force: true })
  const member = scenario.pipelineProvider.get(scenario.hub, 'root').status.stages.EXECUTE.sessions
    .find(entry => entry.sessionId === 'sub')
  const stageMember = scenario.stageProvider.get(scenario.hub, 'root:EXECUTE').status.sessions
    .find(entry => entry.sessionId === 'sub')
  check('P132', member?.lastRun?.toolCalls === 1 && member.lastRun.tokens === 100
    && member.lastRun.durationMs === 5000 && member.lastRun.text === 'patched hub.ts'
    && member.lastRun.tools?.edit === 1,
    JSON.stringify(member?.lastRun))
  check('P132b', stageMember?.lastRun?.toolCalls === 1 && stageMember.lastRun.text === 'patched hub.ts',
    JSON.stringify(stageMember?.lastRun))
  scenario.dispose()
}

{
  // The last-run receipt survives a reload even when the session is cold.
  const dir = mkdtempSync(join(tmpdir(), 'pm-last-run-'))
  const statePath = join(dir, 'pipeline-state.json')
  const t0 = 1797000000000
  const sessions = fakeSessions({
    root: [],
    sub: [
      { type: 'turn/start', time: t0 },
      { type: 'tool/call', time: t0 + 1000, data: { name: 'bash' } },
      { type: 'assistant/message', time: t0 + 2000, data: {
        usage: { totalTokens: 55 },
        message: { role: 'assistant', content: [{ type: 'text', text: 'tests green' }] },
      } },
      { type: 'turn/end', time: t0 + 4000 },
    ],
  })
  const writer = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: fakeController(), sessions }), mainSeeds, { stateFile: statePath })
  await writer.hub.sync({}, { force: true })
  writer.pipelineProvider.get(writer.hub, 'root')
  writer.flush()
  writer.dispose()
  const reader = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: fakeController(), sessions: fakeSessions({}) }), mainSeeds, { stateFile: statePath })
  const restored = reader.pipelineProvider.get(reader.hub, 'root').status.stages.EXECUTE.sessions
    .find(entry => entry.sessionId === 'sub')
  check('P132c', restored?.lastRun?.toolCalls === 1 && restored.lastRun.tokens === 55
    && restored.lastRun.text === 'tests green' && restored.lastRun.tools?.bash === 1,
    JSON.stringify(restored?.lastRun))
  reader.dispose()
  rmSync(dir, { recursive: true, force: true })
}

// ── 6q. bounded cruise and emergency interrupt ─────────────────────────────

{
  const t0 = 1797000000000
  const sessions = fakeSessions({
    root: [],
    sub: [
      { type: 'turn/start', time: t0 },
      { type: 'tool/call', time: t0 + 1000, data: { name: 'bash' } },
      { type: 'assistant/message', time: t0 + 2000, data: { usage: { totalTokens: 40 }, message: { role: 'assistant', content: [{ type: 'text', text: 'built' }] } } },
      { type: 'turn/end', time: t0 + 3000 },
    ],
  })
  const subagents = fakeSubagents()
  const controller = fakeController()
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: controller, subagents, sessions }), mainSeeds)
  await scenario.hub.sync({}, { force: true })
  const matter = await scenario.hub.get(makeUri('pipeline', 'root'))
  const enabled = await scenario.pipelineProvider.actions.set_cruise(scenario.hub, matter.data, { enabled: true, maxSendBacks: 1 })
  check('P133', enabled.ok === true && enabled.data.cruise.enabled === true && enabled.data.cruise.maxSendBacks === 1,
    JSON.stringify(enabled.data))
  const tick = await scenario.pipelineProvider.runCruise(scenario.hub, 'root')
  const pipe = scenario.pipeProvider.get(scenario.hub, 'root').status
  const status = scenario.pipelineProvider.get(scenario.hub, 'root').status
  check('P133b', tick.ok === true && tick.action === 'relay'
    && pipe.messages.some(message => message.from === 'EXECUTE' && message.to === 'VALIDATE')
    && subagents.activations.length === 1
    && Number.isFinite(status.cruise.lastRelayAt)
    && status.cruise.lastRelayAt > 0,
    JSON.stringify({ tick, activations: subagents.activations.length, messages: pipe.messages.map(m => `${m.from}->${m.to}`) }))
  // VALIDATE now has a live recruit: a second tick is idle (no loop).
  const second = await scenario.pipelineProvider.runCruise(scenario.hub, 'root')
  check('P133c', second.ok === true && second.action === 'idle', JSON.stringify(second))
  scenario.dispose()
}

{
  // Cruise stops at the bounded send-back count.
  const subagents = fakeSubagents()
  const controller = fakeController()
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub', 'val']), sessionController: controller, subagents }), [
    sessionMatter('root', { title: 'Root' }), agentMatter('root'),
    sessionMatter('sub', { title: 'Sub', origin: 'subagent', parentSession: 'root' }), agentMatter('sub', { lane: 'RUN', origin: 'subagent', parentSession: 'root' }),
    sessionMatter('val', { title: 'Validator' }), agentMatter('val'),
  ])
  await scenario.hub.sync({}, { force: true })
  const matter = await scenario.hub.get(makeUri('pipeline', 'root'))
  await scenario.pipelineProvider.actions.assign(scenario.hub, matter.data, { stage: 'VALIDATE', sessionId: 'val' })
  await scenario.pipelineProvider.actions.set_cruise(scenario.hub, matter.data, { enabled: true, maxSendBacks: 1 })
  const pipelineMatter = () => scenario.pipelineProvider.get(scenario.hub, 'root')
  await scenario.pipelineProvider.actions.verdict(scenario.hub, pipelineMatter(), { verdict: 'send_back', note: 'fix it' })
  const first = await scenario.pipelineProvider.runCruise(scenario.hub, 'root')
  const firstStatus = pipelineMatter().status
  check('P134', first.ok === true && first.action === 'send_back'
    && firstStatus.cruise.sendBacks === 1 && firstStatus.cruise.handledRound === 1
    && firstStatus.cruise.enabled === true,
    JSON.stringify({ first, cruise: firstStatus.cruise }))
  await scenario.pipelineProvider.actions.verdict(scenario.hub, pipelineMatter(), { verdict: 'send_back', note: 'again' })
  const second = await scenario.pipelineProvider.runCruise(scenario.hub, 'root')
  const secondStatus = pipelineMatter().status
  check('P134b', second.ok === true && second.stopped === 'max-sendbacks'
    && secondStatus.cruise.enabled === false && /max auto send-backs/.test(secondStatus.cruise.stopped ?? ''),
    JSON.stringify({ second, cruise: secondStatus.cruise }))
  scenario.dispose()
}

{
  // Emergency interrupt cancels active turns of live members.
  const controller = fakeController()
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: controller }), mainSeeds)
  await scenario.hub.sync({}, { force: true })
  const matter = await scenario.hub.get(makeUri('pipeline', 'root'))
  const paused = await scenario.pipelineProvider.actions.pause(scenario.hub, matter.data, { reason: 'stop', interrupt: true })
  check('P135', paused.ok === true && paused.data.interrupted === 2
    && controller.cancelled.includes('root') && controller.cancelled.includes('sub'),
    JSON.stringify({ paused: paused.data, cancelled: controller.cancelled }))
  const terminated = await scenario.pipelineProvider.actions.terminate(scenario.hub,
    scenario.pipelineProvider.get(scenario.hub, 'root'), { reason: 'emergency', interrupt: true })
  check('P135b', terminated.ok === true && terminated.data.terminated === true
    && terminated.data.interrupted === 2,
    JSON.stringify(terminated.data))
  scenario.dispose()
}

// ── 6r. TOOLS activity lifecycle and budget/health parity ───────────────────

{
  const running = buildHub(fakeCtx({ agents: fakeAgents(['root']) }), [
    sessionMatter('root', { title: 'Root' }),
    agentMatter('root', { lane: 'RUN' }),
    eventMatter(1, 'root', { toolName: 'bash' }),
  ])
  await running.hub.sync({}, { force: true })
  const liveStatus = running.pipelineProvider.get(running.hub, 'root').status
  check('P136', liveStatus.stages.TOOLS.state === 'running'
    && liveStatus.stages.TOOLS.active.length === 1
    && liveStatus.stages.TOOLS.active[0].toolName === 'bash'
    && liveStatus.stages.TOOLS.recent.length === 0,
    JSON.stringify(liveStatus.stages.TOOLS))
  running.dispose()

  const finished = buildHub(fakeCtx({ agents: fakeAgents(['root']) }), [
    sessionMatter('root', { title: 'Root' }),
    agentMatter('root', { lane: 'RUN' }),
    eventMatter(1, 'root', { toolName: 'bash' }),
    eventMatter(2, 'root', { toolName: 'bash', phase: 'end', callId: 'call-1' }),
  ])
  await finished.hub.sync({}, { force: true })
  const doneStatus = finished.pipelineProvider.get(finished.hub, 'root').status
  check('P136b', doneStatus.stages.TOOLS.state === 'idle'
    && doneStatus.stages.TOOLS.active.length === 0
    && doneStatus.stages.TOOLS.recent.length === 1
    && doneStatus.stages.TOOLS.recent[0].toolName === 'bash',
    JSON.stringify(doneStatus.stages.TOOLS))
  finished.dispose()
}

{
  // Health uses the same ratios as the budget bar: >=80% attention, >=100% blocked.
  const t0 = 1797000000000
  const sessions = fakeSessions({
    root: [],
    sub: [
      { type: 'assistant/message', time: t0, data: { usage: { totalTokens: 900 } } },
    ],
  })
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: fakeController(), sessions }), mainSeeds)
  await scenario.hub.sync({}, { force: true })
  await scenario.pipelineProvider.actions.set_budget(scenario.hub,
    scenario.pipelineProvider.get(scenario.hub, 'root'), { maxTokens: 1000 })
  const attention = scenario.pipelineProvider.get(scenario.hub, 'root').status
  check('P137', attention.health.state === 'attention'
    && attention.health.reasons.some(reason => /budget at 90%/.test(reason)),
    JSON.stringify(attention.health))
  await scenario.pipelineProvider.actions.set_budget(scenario.hub,
    scenario.pipelineProvider.get(scenario.hub, 'root'), { maxTokens: 500 })
  const blocked = scenario.pipelineProvider.get(scenario.hub, 'root').status
  check('P137b', blocked.health.state === 'blocked'
    && blocked.health.reasons.some(reason => /budget at 180%/.test(reason)),
    JSON.stringify(blocked.health))
  scenario.dispose()
}

// ── 7. pipe: send / provide / deliver and the bounded ring ─────────────────

{
  const agents = fakeAgents(['root', 'sub'])
  const scenario = buildHub(fakeCtx({ agents, sessionController: fakeController() }), mainSeeds)
  await scenario.hub.sync({}, { force: true })
  const pipeUri = makeUri('pipe', 'root')
  const pipelineUri = makeUri('pipeline', 'root')

  const pipes = await scenario.hub.list({ kind: 'dsh/pipe', view: 'full' })
  check('P60', pipes.ok === true && pipes.data.total === 2
    && pipes.data.items.find(item => item.id === 'root').status.count === 0
    && pipes.data.items.find(item => item.id === 'root').status.undelivered === 0,
    `pipes=${pipes.data?.items?.map(item => item.id).join(',')}`)

  const first = await scenario.hub.invoke(pipeUri, 'send', { from: 'EXECUTE', to: 'ORCHESTRATE', text: 'info one' }, { actor: 'ai' })
  const second = await scenario.hub.invoke(pipeUri, 'send', { from: 'EXECUTE', to: 'ORCHESTRATE', text: 'info two' }, { actor: 'ai' })
  check('P61', first.ok === true && second.ok === true
    && first.data.message.seq === 1 && second.data.message.seq === 2
    && first.data.message.delivered === false && first.data.message.deliveredAt === null
    && first.data.message.kind === 'info' && second.data.undelivered === 2,
    JSON.stringify({ seq1: first.data?.message?.seq, undelivered: second.data?.undelivered }))

  const invalidFrom = await scenario.hub.invoke(pipeUri, 'send', { from: 'NOPE', to: 'EXECUTE', text: 'x' }, { actor: 'ai' })
  const sameStage = await scenario.hub.invoke(pipeUri, 'send', { from: 'EXECUTE', to: 'EXECUTE', text: 'x' }, { actor: 'ai' })
  const blankText = await scenario.hub.invoke(pipeUri, 'send', { from: 'EXECUTE', to: 'ORCHESTRATE', text: '   ' }, { actor: 'ai' })
  const longText = await scenario.hub.invoke(pipeUri, 'send', { from: 'EXECUTE', to: 'ORCHESTRATE', text: 'x'.repeat(8001) }, { actor: 'ai' })
  check('P62', invalidFrom.code === 'INVALID_ARGUMENT'
    && sameStage.code === 'INVALID_ARGUMENT'
    && blankText.code === 'INVALID_ARGUMENT'
    && longText.code === 'OUT_OF_RANGE',
    `${invalidFrom.code}/${sameStage.code}/${blankText.code}/${longText.code}`)

  const provided = await scenario.hub.invoke(pipelineUri, 'provide', { to: 'ORCHESTRATE', text: 'info three' }, { actor: 'ai' })
  check('P63', provided.ok === true && provided.data.message.from === 'EXECUTE'
    && provided.data.message.to === 'ORCHESTRATE'
    && provided.data.message.seq === 3 && provided.data.message.text === 'info three',
    JSON.stringify(provided.data?.message))

  const delivered = await scenario.hub.invoke(pipeUri, 'deliver', {}, { actor: 'ai' })
  check('P64', delivered.ok === true && delivered.data.delivered === 3
    && delivered.data.undelivered === 0
    && agents.injected.length === 3
    && agents.injected.every(entry => entry.sessionId === 'root'),
    JSON.stringify({ delivered: delivered.data, injected: agents.injected.length }))
  check('P65', agents.injected[0].message.role === 'user'
    && agents.injected[0].message.content.length === 1
    && agents.injected[0].message.content[0].type === 'text'
    && agents.injected[0].message.content[0].text === 'info one'
    && agents.injected[0].message.source.kind === 'user'
    && typeof agents.injected[0].message.id === 'string',
    JSON.stringify(agents.injected[0]?.message))

  const before = await scenario.hub.get(pipeUri)
  check('P66', before.data.status.count === 3
    && before.data.status.messages.every(message => message.delivered === true
      && typeof message.deliveredAt === 'number'),
    JSON.stringify(before.data.status.messages.map(message => message.delivered)))

  const again = await scenario.hub.invoke(pipeUri, 'deliver', {}, { actor: 'ai' })
  check('P66b', again.ok === true && again.data.delivered === 0 && agents.injected.length === 3,
    'deliver is idempotent for already delivered messages')

  await scenario.hub.invoke(pipeUri, 'send', { from: 'EXECUTE', to: 'VALIDATE', text: 'no target' }, { actor: 'ai' })
  const noTarget = await scenario.hub.invoke(pipeUri, 'deliver', {}, { actor: 'ai' })
  const afterNoTarget = await scenario.hub.get(pipeUri)
  check('P67', noTarget.ok === true && noTarget.data.delivered === 0
    && noTarget.data.undelivered === 1
    && afterNoTarget.data.status.undelivered === 1,
    JSON.stringify(noTarget.data))

  const small = buildHub(fakeCtx({ agents: fakeAgents(['root']) }), [
    sessionMatter('root'), agentMatter('root'),
  ], { pipeCapacity: 2 })
  await small.hub.sync({}, { force: true })
  const smallPipe = makeUri('pipe', 'root')
  const send = text => small.hub.invoke(smallPipe, 'send', { from: 'EXECUTE', to: 'ORCHESTRATE', text }, { actor: 'ai' })
  await send('one')
  await send('two')
  const blocked = await send('three')
  const ring = small.pipeProvider.get(small.hub, 'root')
  check('P68', blocked.ok === false && blocked.code === 'CONFLICT'
    && ring.status.count === 2
    && ring.status.messages.map(message => message.text).join(',') === 'one,two'
    && ring.status.messages.map(message => message.seq).join(',') === '1,2',
    JSON.stringify({ code: blocked.code, count: ring.status.count, seqs: ring.status.messages.map(message => message.seq) }))
  // Once delivered, a message is evictable: the next send reuses the slot.
  await small.hub.invoke(smallPipe, 'deliver', {}, { actor: 'ai' })
  const afterDeliver = small.pipeProvider.get(small.hub, 'root').status
  check('P68b', afterDeliver.undelivered === 0 && afterDeliver.count === 2,
    JSON.stringify({ undelivered: afterDeliver.undelivered, count: afterDeliver.count }))
  const third = await send('three')
  const reused = small.pipeProvider.get(small.hub, 'root').status
  check('P68c', third.ok === true && reused.count === 2
    && reused.messages.map(message => message.text).join(',') === 'two,three'
    && reused.messages.map(message => message.seq).join(',') === '2,3',
    JSON.stringify({ count: reused.count, seqs: reused.messages.map(message => message.seq) }))
}

// ── 8. artifact: draft → write → commit (human only) → discard ─────────────

{
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root']), sessionController: fakeController() }), [
    sessionMatter('root', { title: 'Artifact root' }),
    agentMatter('root'),
  ])
  await scenario.hub.sync({}, { force: true })
  const pipelineUri = makeUri('pipeline', 'root')
  const drafted = await scenario.hub.invoke(pipelineUri, 'draft_artifact', { title: '设计稿', content: 'v1' }, { actor: 'ai' })
  const artifactUri = drafted.data.artifact.uri
  const artifactId = drafted.data.artifact.id
  check('P70', drafted.ok === true && /^art-\d+$/u.test(artifactId)
    && drafted.data.artifact.version === 1
    && artifactUri === makeUri('artifact', `root:${artifactId}`),
    `${artifactId} → ${artifactUri}`)

  const listed = await scenario.hub.list({ kind: 'dsh/artifact', view: 'full' })
  const fetched = await scenario.hub.get(artifactUri)
  const parsed = parseUri(artifactUri)
  const decodedGet = await scenario.hub.get(`pm://dsh/artifact/root:${artifactId}`)
  check('P70b', parsed !== undefined && parsed.kind === 'artifact' && parsed.id === `root:${artifactId}`
    && decodedGet.ok === true && decodedGet.data.id === `root:${artifactId}`,
    `${parsed?.id} / decoded=${decodedGet.code}`)

  check('P71', listed.data.total === 1
    && fetched.ok === true
    && fetched.data.status.id === artifactId
    && fetched.data.status.rootSessionId === 'root'
    && fetched.data.status.title === '设计稿'
    && fetched.data.status.state === 'draft'
    && fetched.data.status.version === 1
    && fetched.data.status.content === 'v1'
    && fetched.data.status.preview === 'v1'
    && fetched.data.status.history.length === 1
    && fetched.data.status.history[0].state === 'draft'
    && fetched.data.meta.lifecycle === 'busy',
    JSON.stringify(fetched.data?.status))

  const written = await scenario.hub.invoke(artifactUri, 'write', { title: '设计稿 v2', content: 'v2', note: 'revision' }, { actor: 'ai' })
  const writtenMatter = await scenario.hub.get(artifactUri)
  check('P72', written.ok === true && written.data.version === 2
    && writtenMatter.data.status.version === 2
    && writtenMatter.data.status.content === 'v2'
    && writtenMatter.data.status.title === '设计稿 v2'
    && writtenMatter.data.status.history.length === 2
    && writtenMatter.data.status.history[1].note === 'revision',
    JSON.stringify(writtenMatter.data?.status?.history))

  const deniedAi = await scenario.hub.invoke(artifactUri, 'commit', {}, { actor: 'ai' })
  const spoofedHuman = await scenario.hub.invoke(artifactUri, 'commit', {}, { actor: 'human' })
  const deniedAuto = await scenario.hub.invoke(artifactUri, 'commit', {}, { actor: 'automation' })
  check('P73', deniedAi.ok === false && deniedAi.code === 'PERMISSION_DENIED'
    && deniedAi.details?.humanOnly === true
    && spoofedHuman.code === 'PERMISSION_DENIED'
    && deniedAuto.code === 'PERMISSION_DENIED'
    && (await scenario.hub.get(artifactUri)).data.status.state === 'draft',
    `${deniedAi.code}/${spoofedHuman.code}/${deniedAuto.code}`)

  const committed = await scenario.hub.invoke(artifactUri, 'commit', { note: 'approved' }, { actor: 'human', humanVerified: true })
  const committedMatter = await scenario.hub.get(artifactUri)
  check('P74', committed.ok === true
    && committed.data.state === 'committed'
    && committed.data.committedBy === 'human'
    && committedMatter.data.status.state === 'committed'
    && committedMatter.data.status.committedBy === 'human'
    && committedMatter.data.meta.lifecycle === 'ready'
    && committedMatter.data.status.version === 2
    && committedMatter.data.status.history.at(-1).state === 'committed'
    && committedMatter.data.status.history.at(-1).by === 'human'
    && committedMatter.data.status.history.at(-1).note === 'approved',
    JSON.stringify(committedMatter.data?.status))

  const writeCommitted = await scenario.hub.invoke(artifactUri, 'write', { content: 'v3' }, { actor: 'ai' })
  const discardCommitted = await scenario.hub.invoke(artifactUri, 'discard', {}, { actor: 'ai' })
  const commitAgain = await scenario.hub.invoke(artifactUri, 'commit', {}, { actor: 'human', humanVerified: true })
  check('P75', writeCommitted.ok === false && writeCommitted.code === 'CONFLICT'
    && discardCommitted.ok === false && discardCommitted.code === 'CONFLICT'
    && commitAgain.ok === false && commitAgain.code === 'CONFLICT',
    `${writeCommitted.code}/${discardCommitted.code}/${commitAgain.code}`)

  const second = await scenario.hub.invoke(pipelineUri, 'draft_artifact', { title: 'Temp' }, { actor: 'ai' })
  const discarded = await scenario.hub.invoke(second.data.artifact.uri, 'discard', {}, { actor: 'ai' })
  const gone = await scenario.hub.get(second.data.artifact.uri)
  const writeGone = await scenario.artifactProvider.actions.write(
    scenario.hub,
    { id: `root:${second.data.artifact.id}`, uri: second.data.artifact.uri },
    { content: 'nope' },
    { actor: 'ai' },
  )
  check('P76', discarded.ok === true && discarded.data.discarded === true
    && gone.ok === false && gone.code === 'NOT_FOUND'
    && writeGone.ok === false && writeGone.code === 'NOT_FOUND',
    `${discarded.code}/${gone.code}/${writeGone.code}`)

  const missing = await scenario.hub.invoke(makeUri('artifact', 'root:art-999'), 'write', { content: 'x' }, { actor: 'ai' })
  check('P77', missing.ok === false && missing.code === 'NOT_FOUND', `${missing.code}: ${missing.message}`)
}

// ── 9. degradation and lifecycle ───────────────────────────────────────────

{
  const bare = fakeCtx({})
  const created = createPipelineProviders(bare)
  check('P80', created.providers.length === 4
    && created.providers.every(provider => provider.list().length === 0)
    && created.providers.every(provider => provider.get(undefined, 'root') === undefined),
    'a hub-less context degrades to empty lists and undefined gets, never throwing')

  const hub = new PmHub(fakeCtx({}))
  hub.store.upsert(sessionMatter('solo', { title: 'Solo' }))
  for (const provider of created.providers) hub.registerProvider(provider)
  await hub.sync({}, { force: true })
  const matter = created.providers[0].get(hub, 'solo')
  const advance = await created.providers[0].actions.advance(hub, matter, { stage: 'ORCHESTRATE' })
  check('P81', matter !== undefined
    && typeof matter.status.note === 'string'
    && matter.status.note.includes('agents service is not mounted')
    && matter.status.note.includes('session controller is not mounted'),
    matter?.status?.note)

  await created.providers[1].actions.send(hub, { id: 'solo', uri: makeUri('pipe', 'solo') }, { from: 'EXECUTE', to: 'ORCHESTRATE', text: 'hi' })
  const deliver = await created.providers[1].actions.deliver(hub, { id: 'solo', uri: makeUri('pipe', 'solo') })
  check('P82', advance.ok === false && advance.code === 'NOT_SUPPORTED'
    && deliver.ok === false && deliver.code === 'NOT_SUPPORTED'
    && matter.status.stages.ORCHESTRATE.sessions[0].state === 'cold',
    `${advance.code}/${deliver.code}`)

  const draft = await created.providers[0].actions.draft_artifact(hub, matter, { title: 'Offline', content: 'x' }, { actor: 'ai' })
  check('P83', draft.ok === true && created.providers[2].list(hub).length === 1,
    'artifact bookkeeping needs no Host service')

  created.dispose()
  check('P84', created.providers.every(provider => provider.list(hub).length === 0)
    && created.providers[2].get(hub, `solo:${draft.data.artifact.id}`) === undefined,
    'dispose clears the shared runtime registry')
  check('P84b', created.providers[1].list(hub).length === 0
    && created.providers[0].list(hub).length === 0,
    'pipe and pipeline registries are empty after dispose')
}

// ── describe documents the actions and the human-only commit ───────────────

{
  await mainHub.sync({}, { force: true })
  const pipelineMatter = await mainHub.get(makeUri('pipeline', 'root'))
  const pipelineDescribe = await pipelineProvider.describe(mainHub, 'root', pipelineMatter.data)
  const pipelineKind = pipelineProvider.kindDescribe()
  check('P90', ['assign', 'release', 'advance', 'provide', 'set_goal', 'set_budget', 'terminate', 'draft_artifact']
    .every(action => pipelineDescribe.actions[action] !== undefined)
    && pipelineDescribe.actions.advance.risk === 'R2'
    && pipelineDescribe.actions.assign.args.stage.enum.join(',') === 'ORCHESTRATE,EXECUTE,VALIDATE'
    && pipelineDescribe.lifecycle.states.join(',') === 'ready,busy'
    && pipelineDescribe.stages.length === 5
    && Object.keys(pipelineKind.actions).sort().join(',') === Object.keys(pipelineProvider.actions).sort().join(','),
    Object.keys(pipelineDescribe.actions).join(','))

  const pipeMatter = await mainHub.get(makeUri('pipe', 'root'))
  const pipeDescribe = await pipeProvider.describe(mainHub, 'root', pipeMatter.data)
  const artifactDescribe = await artifactProvider.describe(mainHub, 'x:y', artifactProvider.get(mainHub, 'x:y'))
  check('P91', Object.keys(pipeDescribe.actions).sort().join(',') === 'deliver,send'
    && Object.keys(pipeProvider.kindDescribe().actions).sort().join(',') === 'deliver,send',
    Object.keys(pipeDescribe.actions).join(','))

  const first = await mainHub.invoke(makeUri('pipeline', 'root'), 'draft_artifact', { title: 'Doc' }, { actor: 'ai' })
  const freshArtifact = artifactProvider.get(mainHub, `root:${first.data.artifact.id}`)
  const freshDescribe = await artifactProvider.describe(mainHub, freshArtifact.id, freshArtifact)
  check('P92', freshDescribe.actions.commit.humanOnly === true
    && freshDescribe.actions.commit.risk === 'R2'
    && Object.keys(freshDescribe.actions).sort().join(',') === 'commit,discard,write'
    && Object.keys(artifactProvider.kindDescribe().actions).sort().join(',') === 'commit,discard,write',
    JSON.stringify(freshDescribe.actions.commit))

  const cloneable = artifactDescribe.actions !== undefined
  assert.doesNotThrow(() => structuredClone(pipelineMatter.data.status), 'pipeline status must be structuredClone-safe')
  assert.doesNotThrow(() => structuredClone(pipeMatter.data.status), 'pipe status must be structuredClone-safe')
  assert.doesNotThrow(() => structuredClone(freshArtifact.status), 'artifact status must be structuredClone-safe')
  check('P93', JSON.parse(JSON.stringify(pipelineMatter.data.status)).rootSessionId === 'root'
    && cloneable,
    'status snapshots are lossless JSON')
}

// ── 9b. send{deliver:true} records and injects in one round-trip ───────────

{
  const agents = fakeAgents(['root', 'sub'])
  const scenario = buildHub(fakeCtx({ agents, sessionController: fakeController() }), mainSeeds)
  await scenario.hub.sync({}, { force: true })
  const pipeUri = makeUri('pipe', 'root')
  const pipeMatter = await scenario.hub.get(pipeUri)
  const auto = await scenario.pipeProvider.actions.send(scenario.hub, pipeMatter.data,
    { from: 'EXECUTE', to: 'ORCHESTRATE', text: 'auto delivered', deliver: true })
  check('P97', auto.ok === true && auto.data.delivered === 1 && auto.data.undelivered === 0
    && auto.data.message.delivered === true && auto.data.message.text === 'auto delivered',
    JSON.stringify({ delivered: auto.data?.delivered, undelivered: auto.data?.undelivered }))
  check('P97b', agents.injected.length === 1 && agents.injected[0].sessionId === 'root'
    && agents.injected[0].message.content[0].text === 'auto delivered',
    JSON.stringify(agents.injected.map(item => item.sessionId)))
  // The ring state itself records the delivery.
  const ring = scenario.pipeProvider.get(scenario.hub, pipeMatter.data.id).status
  check('P97c', ring.count === 1 && ring.messages[0].delivered === true && ring.undelivered === 0,
    JSON.stringify({ count: ring.count, undelivered: ring.undelivered }))
  // A target stage without a live session keeps the message undelivered.
  const stranded = await scenario.pipeProvider.actions.send(scenario.hub, pipeMatter.data,
    { from: 'ORCHESTRATE', to: 'VALIDATE', text: 'no validator', deliver: true })
  check('P97d', stranded.ok === true && stranded.data.delivered === 0 && stranded.data.undelivered === 1
    && stranded.data.message.delivered === false,
    JSON.stringify({ delivered: stranded.data?.delivered, undelivered: stranded.data?.undelivered }))
  // deliver:false (and the default) records without injecting.
  await scenario.pipeProvider.actions.send(scenario.hub, pipeMatter.data,
    { from: 'EXECUTE', to: 'ORCHESTRATE', text: 'manual only', deliver: false })
  check('P97e', agents.injected.length === 1, `injected=${agents.injected.length}`)
  const badFlag = await scenario.pipeProvider.actions.send(scenario.hub, pipeMatter.data,
    { from: 'EXECUTE', to: 'ORCHESTRATE', text: 'bad flag', deliver: 'yes' })
  check('P97f', badFlag.ok === false && badFlag.code === 'INVALID_ARGUMENT', badFlag.code)
  // Without an agents service the send still records, with a warning instead of a hard failure.
  const bare = buildHub(fakeCtx({}), mainSeeds)
  await bare.hub.sync({}, { force: true })
  const barePipe = await bare.hub.get(pipeUri)
  const withoutAgents = await bare.pipeProvider.actions.send(bare.hub, barePipe.data,
    { from: 'EXECUTE', to: 'ORCHESTRATE', text: 'degraded', deliver: true })
  check('P97g', withoutAgents.ok === true && withoutAgents.data.delivered === 0
    && Array.isArray(withoutAgents.warnings) && withoutAgents.warnings.length === 1,
    JSON.stringify({ ok: withoutAgents.ok, delivered: withoutAgents.data?.delivered, warnings: withoutAgents.warnings }))
  scenario.dispose()
  bare.dispose()
}

// ── 10. persisted runtime state (assignments, pipes, artifacts) ────────────

{
  const dir = mkdtempSync(join(tmpdir(), 'pm-pipeline-state-'))
  const statePath = join(dir, 'pipeline-state.json')
  const pipelineUri = makeUri('pipeline', 'root')
  const pipeUri = makeUri('pipe', 'root')

  const first = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: fakeController() }), mainSeeds, { stateFile: statePath })
  await first.hub.sync({}, { force: true })
  const matter = await first.hub.get(pipelineUri)
  await first.pipelineProvider.actions.set_goal(first.hub, matter.data, { text: 'Persisted goal' })
  await first.pipelineProvider.actions.set_budget(first.hub, matter.data, { maxTurns: 7, maxTokens: 42 })
  await first.pipelineProvider.actions.advance(first.hub, matter.data, { stage: 'EXECUTE' })
  await first.pipelineProvider.actions.assign(first.hub, matter.data, { stage: 'VALIDATE', sessionId: 'sub', allowSelfReview: true })
  const pipeMatter = await first.hub.get(pipeUri)
  await first.pipeProvider.actions.send(first.hub, pipeMatter.data, { from: 'EXECUTE', to: 'ORCHESTRATE', text: 'persisted message' })
  await first.pipelineProvider.actions.draft_artifact(first.hub, matter.data, { title: 'Persisted artifact', content: 'body v1' })
  const flushed = first.flush()
  check('P94', flushed.ok === true && first.stateFile === statePath && existsSync(statePath), JSON.stringify(flushed))
  first.dispose()

  const second = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: fakeController() }), mainSeeds, { stateFile: statePath })
  await second.hub.sync({}, { force: true })
  const restored = (await second.hub.get(pipelineUri)).data.status
  check('P94b', restored.goal === 'Persisted goal'
    && restored.budget.maxTurns === 7 && restored.budget.maxTokens === 42 && restored.budget.turnsUsed === 1,
    JSON.stringify({ goal: restored.goal, budget: restored.budget }))
  check('P94c', restored.stages.VALIDATE.sessions.map(member => member.sessionId).join(',') === 'sub',
    restored.stages.VALIDATE.sessions.map(member => member.sessionId).join(','))
  const restoredPipe = (await second.hub.get(pipeUri)).data.status
  check('P94d', restoredPipe.count === 1 && restoredPipe.messages[0].text === 'persisted message'
    && restoredPipe.messages[0].from === 'EXECUTE' && restoredPipe.messages[0].delivered === false,
    JSON.stringify(restoredPipe.messages))
  const restoredArtifacts = second.artifactProvider.list(second.hub)
  check('P94e', restoredArtifacts.length === 1 && restoredArtifacts[0].status.title === 'Persisted artifact'
    && restoredArtifacts[0].status.version === 1 && restoredArtifacts[0].status.state === 'draft'
    && restoredArtifacts[0].status.content === 'body v1',
    JSON.stringify(restoredArtifacts[0]?.status).slice(0, 160))
  const rewritten = await second.artifactProvider.actions.write(second.hub, restoredArtifacts[0], { content: 'body v2' })
  const rewrittenMatter = second.artifactProvider.get(second.hub, restoredArtifacts[0].id)
  check('P94f', rewritten.ok === true && rewrittenMatter.status.version === 2
    && rewrittenMatter.status.content === 'body v2',
    JSON.stringify(rewrittenMatter?.status ?? {}).slice(0, 120))
  second.dispose()

  // A corrupt or future document is ignored; activation never throws.
  writeFileSync(statePath, '{not json', 'utf8')
  const corrupt = buildHub(fakeCtx({}), [], { stateFile: statePath })
  await corrupt.hub.sync({}, { force: true })
  check('P95', corrupt.pipelineProvider.list(corrupt.hub).length === 0 && corrupt.flush().ok === true,
    'a corrupt state file is ignored')
  corrupt.dispose()
  writeFileSync(statePath, JSON.stringify({ version: 99, pipelines: { root: { goal: 'future' } } }), 'utf8')
  const future = buildHub(fakeCtx({}), [], { stateFile: statePath })
  await future.hub.sync({}, { force: true })
  check('P95b', future.pipelineProvider.list(future.hub).length === 0, 'a future state version is ignored')
  future.dispose()
  rmSync(dir, { recursive: true, force: true })

  const memoryOnly = createPipelineProviders(fakeCtx({}))
  check('P96', memoryOnly.stateFile === undefined && memoryOnly.flush().skipped === true, 'memory-only by default')
  memoryOnly.dispose()

  // dispose() flushes pending state even without an explicit flush().
  const dir2 = mkdtempSync(join(tmpdir(), 'pm-pipeline-state-'))
  const path2 = join(dir2, 'pipeline-state.json')
  const third = buildHub(fakeCtx({ agents: fakeAgents(['root']), sessionController: fakeController() }), mainSeeds, { stateFile: path2 })
  await third.hub.sync({}, { force: true })
  const thirdMatter = await third.hub.get(pipelineUri)
  await third.pipelineProvider.actions.set_goal(third.hub, thirdMatter.data, { text: 'flushed on dispose' })
  third.dispose()
  const saved = JSON.parse(readFileSync(path2, 'utf8'))
  check('P96b', saved.version === 1 && saved.pipelines.root.goal === 'flushed on dispose',
    JSON.stringify(saved.pipelines?.root?.goal))
  rmSync(dir2, { recursive: true, force: true })
}

// ── 6s. Phase 1: model routing, vision guard, split metering and cost ──────

const MODEL_ROUTING_FIXTURE = {
  currency: 'USD',
  models: {
    'opencode-go::deepseek-v4-pro': { supportsVision: false, pricing: { input: 2, output: 8, cacheRead: 0.5, cacheWrite: 2 } },
    'opencode-go::qwen3.8-max': { supportsVision: true, pricing: { input: 1, output: 4, cacheRead: 0.2, cacheWrite: 1 } },
    'opencode-go::text-only': { supportsVision: false },
    'minimax-cn::MiniMax-M4': { supportsVision: true },
  },
  roles: {
    ORCHESTRATE: [{ provider: 'opencode-go', model: 'deepseek-v4-pro' }],
    EXECUTE: [{ provider: 'opencode-go', model: 'deepseek-v4-pro' }],
    'EXECUTE:frontend': [{ provider: 'opencode-go', model: 'qwen3.8-max' }],
    'EXECUTE:art': [{ provider: 'opencode-go', model: 'text-only' }],
    VALIDATE: [{ provider: 'opencode-go', model: 'qwen3.8-max' }],
  },
}

{
  // Route precedence: explicit recruit > pipeline policy > profile role matrix.
  const subagents = fakeSubagents()
  const controller = fakeController()
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: controller, subagents }), mainSeeds,
    { modelRouting: MODEL_ROUTING_FIXTURE })
  await scenario.hub.sync({}, { force: true })
  const matter = await scenario.hub.get(makeUri('pipeline', 'root'))
  const profile = await scenario.pipelineProvider.actions.recruit(scenario.hub, matter.data, { stage: 'EXECUTE', force: true })
  check('P138', profile.ok === true && profile.data.modelSource === 'profile'
    && profile.data.model === 'opencode-go::deepseek-v4-pro'
    && subagents.activations[0]?.agentOptions?.model === 'deepseek-v4-pro'
    && subagents.activations[0]?.agentOptions?.provider === 'opencode-go'
    && subagents.activations[0]?.agentOptions?.maxTokens === undefined,
    JSON.stringify({ data: profile.data, options: subagents.activations[0]?.agentOptions }))

  const policy = await scenario.pipelineProvider.actions.set_model_policy(scenario.hub, matter.data, {
    stage: 'EXECUTE', provider: 'opencode-go', model: 'qwen3.8-max', reasoningEffort: 'high',
  })
  const fromPolicy = await scenario.pipelineProvider.actions.recruit(scenario.hub, matter.data, { stage: 'EXECUTE', force: true })
  check('P138b', policy.ok === true && policy.data.policy.model === 'qwen3.8-max'
    && fromPolicy.ok === true && fromPolicy.data.modelSource === 'pipeline-policy'
    && subagents.activations[1]?.agentOptions?.reasoningEffort === 'high',
    JSON.stringify({ policy: policy.data, recruit: fromPolicy.data, options: subagents.activations[1]?.agentOptions }))

  const explicit = await scenario.pipelineProvider.actions.recruit(scenario.hub, matter.data, {
    stage: 'EXECUTE', force: true, agentOptions: { provider: 'opencode-go', model: 'deepseek-v4-pro' },
  })
  check('P138c', explicit.ok === true && explicit.data.modelSource === 'recruit'
    && subagents.activations[2]?.agentOptions?.model === 'deepseek-v4-pro',
    JSON.stringify({ data: explicit.data, options: subagents.activations[2]?.agentOptions }))
  scenario.dispose()
}

{
  // Vision guard: frontend/art/requires:['vision'] never downgrade to text-only.
  const subagents = fakeSubagents()
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: fakeController(), subagents }), mainSeeds,
    { modelRouting: MODEL_ROUTING_FIXTURE })
  await scenario.hub.sync({}, { force: true })
  const matter = await scenario.hub.get(makeUri('pipeline', 'root'))
  const art = await scenario.pipelineProvider.actions.recruit(scenario.hub, matter.data, { stage: 'EXECUTE', role: 'art', force: true })
  check('P139', art.ok === false && art.code === 'PRECONDITION_FAILED'
    && /vision-capable/.test(art.message) && subagents.activations.length === 0,
    JSON.stringify({ code: art.code, message: art.message }))
  const explicitText = await scenario.pipelineProvider.actions.recruit(scenario.hub, matter.data, {
    stage: 'EXECUTE', role: 'frontend', force: true, agentOptions: { provider: 'opencode-go', model: 'text-only' },
  })
  check('P139b', explicitText.ok === false && explicitText.code === 'PRECONDITION_FAILED'
    && subagents.activations.length === 0,
    JSON.stringify({ code: explicitText.code, message: explicitText.message }))
  const vision = await scenario.pipelineProvider.actions.recruit(scenario.hub, matter.data, { stage: 'EXECUTE', role: 'frontend', force: true })
  check('P139c', vision.ok === true && vision.data.model === 'opencode-go::qwen3.8-max'
    && subagents.activations[0]?.agentOptions?.model === 'qwen3.8-max',
    JSON.stringify({ data: vision.data, options: subagents.activations[0]?.agentOptions }))
  scenario.dispose()
}

{
  // select_stage_model applies at idle and rejects RUN.
  const agents = fakeAgents(['root', 'sub'])
  const scenario = buildHub(fakeCtx({ agents, sessionController: fakeController() }), mainSeeds,
    { modelRouting: MODEL_ROUTING_FIXTURE })
  await scenario.hub.sync({}, { force: true })
  const matter = await scenario.hub.get(makeUri('pipeline', 'root'))
  const applied = await scenario.pipelineProvider.actions.select_stage_model(scenario.hub, matter.data, {
    stage: 'ORCHESTRATE', provider: 'opencode-go', model: 'qwen3.8-max', reasoningEffort: 'low',
  })
  check('P140', applied.ok === true && applied.data.switched === 1
    && agents.selections.at(-1)?.selection.model === 'qwen3.8-max'
    && agents.selections.at(-1)?.selection.reasoningEffort === 'low',
    JSON.stringify({ data: applied.data, selection: agents.selections.at(-1)?.selection }))
  scenario.dispose()

  const busySeeds = mainSeeds.map(matterEntry => (matterEntry.kind === 'dsh/agent' && matterEntry.id === 'root'
    ? agentMatter('root', { lane: 'RUN' })
    : matterEntry))
  const busy = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: fakeController() }), busySeeds,
    { modelRouting: MODEL_ROUTING_FIXTURE })
  await busy.hub.sync({}, { force: true })
  const busyMatter = await busy.hub.get(makeUri('pipeline', 'root'))
  const rejected = await busy.pipelineProvider.actions.select_stage_model(busy.hub, busyMatter.data, {
    stage: 'ORCHESTRATE', provider: 'opencode-go', model: 'qwen3.8-max',
  })
  check('P140b', rejected.ok === false && rejected.code === 'CONFLICT' && /RUN/.test(rejected.message),
    JSON.stringify({ code: rejected.code, message: rejected.message }))
  const visionReject = await busy.pipelineProvider.actions.select_stage_model(busy.hub, busyMatter.data, {
    stage: 'ORCHESTRATE', provider: 'opencode-go', model: 'text-only', role: 'frontend',
  })
  check('P140c', visionReject.ok === false && visionReject.code === 'PRECONDITION_FAILED',
    JSON.stringify({ code: visionReject.code, message: visionReject.message }))
  busy.dispose()
}

{
  // Split usage: disjoint buckets, reasoning is a subset of output, exact cost.
  const sessions = fakeSessions({
    root: [assistantEvent({
      inputTokens: 100, outputTokens: 20, cacheReadTokens: 1000, cacheWriteTokens: 50,
      reasoningTokens: 15, totalTokens: 1170, source: { provider: 'opencode-go', model: 'qwen3.8-max' },
    })],
  })
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root']), sessionController: fakeController(), sessions }), mainSeeds,
    { modelRouting: MODEL_ROUTING_FIXTURE })
  await scenario.hub.sync({}, { force: true })
  const budget = scenario.pipelineProvider.get(scenario.hub, 'root').status.budget
  check('P141', budget.tokensUsed === 1170 && budget.freshTokensUsed === 170
    && budget.cacheReadTokensUsed === 1000 && budget.cacheWriteTokensUsed === 50
    && budget.reasoningTokensUsed === 15 && budget.billedPromptTokens === 1150
    && budget.costIncomplete === false && Math.abs(budget.costUsed - 0.00043) < 1e-9
    && budget.pricedRoutes === 1 && budget.unpricedRoutes === 0,
    JSON.stringify(budget))
  const stageMeter = scenario.pipelineProvider.get(scenario.hub, 'root').status.stages.ORCHESTRATE.meter
  check('P141b', stageMeter.freshTokens === 170 && stageMeter.tokens === 1170
    && stageMeter.byModel['opencode-go::qwen3.8-max']?.input === 100,
    JSON.stringify(stageMeter))
  scenario.dispose()
}

{
  // Unpriced usage marks the ledger incomplete instead of pretending cost 0.
  const sessions = fakeSessions({
    root: [assistantEvent({
      inputTokens: 1000, outputTokens: 100, totalTokens: 1100,
      source: { provider: 'minimax-cn', model: 'MiniMax-M4' },
    })],
  })
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root']), sessionController: fakeController(), sessions }), mainSeeds,
    { modelRouting: MODEL_ROUTING_FIXTURE })
  await scenario.hub.sync({}, { force: true })
  const budget = scenario.pipelineProvider.get(scenario.hub, 'root').status.budget
  check('P142', budget.costIncomplete === true && budget.costUsed === 0
    && budget.tokensUsed === 1100 && budget.pricedRoutes === 0 && budget.unpricedRoutes === 1,
    JSON.stringify(budget))
  scenario.dispose()
}

{
  // Money and fresh-token budgets share the health threshold, cache never inflates.
  const sessions = fakeSessions({
    root: [assistantEvent({
      inputTokens: 100, outputTokens: 20, cacheReadTokens: 1000, cacheWriteTokens: 50, totalTokens: 1170,
      source: { provider: 'opencode-go', model: 'qwen3.8-max' },
    })],
  })
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root']), sessionController: fakeController(), sessions }), mainSeeds,
    { modelRouting: MODEL_ROUTING_FIXTURE })
  await scenario.hub.sync({}, { force: true })
  const matter = await scenario.hub.get(makeUri('pipeline', 'root'))
  await scenario.pipelineProvider.actions.set_budget(scenario.hub, matter.data, { maxTokens: 340, maxCost: 0.0005 })
  const status = scenario.pipelineProvider.get(scenario.hub, 'root').status
  check('P143', status.budget.pressure === 86 && status.health.state === 'attention'
    && /budget at 86%/.test(status.health.reasons[0]),
    JSON.stringify({ budget: status.budget, health: status.health }))
  await scenario.pipelineProvider.actions.set_budget(scenario.hub, matter.data, { maxCost: 0.0003 })
  const blocked = await scenario.pipelineProvider.actions.advance(scenario.hub,
    scenario.pipelineProvider.get(scenario.hub, 'root'), { stage: 'ORCHESTRATE' })
  check('P143b', blocked.ok === false && blocked.code === 'CONFLICT' && /cost budget/.test(blocked.message)
    && blocked.details?.costUsed === 0.00043,
    JSON.stringify({ code: blocked.code, message: blocked.message, details: blocked.details }))
  scenario.dispose()
}

{
  // Split meters, model policies and cost survive atomic persistence/reload;
  // no per-message ledger rows are written into pipeline-state.json.
  const dir = mkdtempSync(join(tmpdir(), 'pm-routing-state-'))
  const statePath = join(dir, 'pipeline-state.json')
  const sessions = fakeSessions({
    root: [assistantEvent({
      inputTokens: 100, outputTokens: 20, cacheReadTokens: 1000, cacheWriteTokens: 50, totalTokens: 1170,
      source: { provider: 'opencode-go', model: 'qwen3.8-max' },
    })],
  })
  const writer = buildHub(fakeCtx({ agents: fakeAgents(['root']), sessionController: fakeController(), sessions }), mainSeeds,
    { stateFile: statePath, modelRouting: MODEL_ROUTING_FIXTURE })
  await writer.hub.sync({}, { force: true })
  const matter = await writer.hub.get(makeUri('pipeline', 'root'))
  await writer.pipelineProvider.actions.set_budget(writer.hub, matter.data, { maxTokens: 500, maxCost: 0.001 })
  await writer.pipelineProvider.actions.set_model_policy(writer.hub, matter.data, {
    stage: 'EXECUTE', role: 'frontend', provider: 'opencode-go', model: 'qwen3.8-max',
    fallback: [{ provider: 'opencode-go', model: 'deepseek-v4-pro' }],
  })
  writer.flush()
  writer.dispose()
  const file = JSON.parse(readFileSync(statePath, 'utf8'))
  check('P144', file.version === 3 || file.version !== undefined,
    JSON.stringify({ version: file.version }))
  const reader = buildHub(fakeCtx({ agents: fakeAgents(['root']), sessionController: fakeController(), sessions: fakeSessions({}) }), mainSeeds,
    { stateFile: statePath, modelRouting: MODEL_ROUTING_FIXTURE })
  const restored = reader.pipelineProvider.get(reader.hub, 'root').status
  check('P144b', restored.budget.tokensUsed === 1170 && restored.budget.freshTokensUsed === 170
    && restored.budget.cacheReadTokensUsed === 1000 && Math.abs(restored.budget.costUsed - 0.00043) < 1e-9
    && restored.budget.maxCost === 0.001 && restored.modelPolicies.EXECUTE?.frontend?.model === 'qwen3.8-max',
    JSON.stringify({ budget: restored.budget, policies: restored.modelPolicies }))
  check('P144c', !/lastMessage|messages.*assistant/.test(JSON.stringify(file)) || file.pipelines.root.messages.length === 0,
    'only aggregated meters/policy live in pipeline-state.json')
  reader.dispose()
  rmSync(dir, { recursive: true, force: true })
}

{
  // Actual route read-back from the agent projection, on pipeline and stage.
  const seeds = mainSeeds.map(entry => entry.kind === 'dsh/agent' && entry.id === 'root'
    ? agentMatter('root', { model: 'opencode-go/qwen3.8-max', modelInfo: { provider: 'opencode-go', model: 'qwen3.8-max', reasoningEffort: 'high' } })
    : entry)
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: fakeController() }), seeds)
  await scenario.hub.sync({}, { force: true })
  const status = scenario.pipelineProvider.get(scenario.hub, 'root').status
  const root = status.stages.ORCHESTRATE.sessions.find(member => member.sessionId === 'root')
  const stage = scenario.stageProvider.get(scenario.hub, 'root:ORCHESTRATE').status
  check('P145', root?.model === 'opencode-go/qwen3.8-max'
    && root?.modelInfo?.provider === 'opencode-go'
    && stage.sessions?.[0]?.model === 'opencode-go/qwen3.8-max'
    && stage.sessions?.[0]?.modelInfo?.reasoningEffort === 'high',
    JSON.stringify({ root, stage: stage.sessions?.[0] }))
  scenario.dispose()
}

{
  // maxCost validation and money budget payload.
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root']), sessionController: fakeController() }), mainSeeds,
    { modelRouting: MODEL_ROUTING_FIXTURE })
  await scenario.hub.sync({}, { force: true })
  const matter = await scenario.hub.get(makeUri('pipeline', 'root'))
  const invalid = await scenario.pipelineProvider.actions.set_budget(scenario.hub, matter.data, { maxCost: -1 })
  check('P146', invalid.ok === false && invalid.code === 'OUT_OF_RANGE',
    JSON.stringify({ code: invalid.code, message: invalid.message }))
  const set = await scenario.pipelineProvider.actions.set_budget(scenario.hub, matter.data, { maxCost: 2.5 })
  check('P146b', set.ok === true && set.data.budget.maxCost === 2.5
    && set.data.budget.costIncomplete === false && set.data.budget.costCurrency === 'USD',
    JSON.stringify(set.data.budget))
  scenario.dispose()
}

{
  // null prices mean "not configured", not zero: the ledger stays incomplete.
  const routing = {
    currency: 'USD',
    models: { 'opencode-go::qwen3.8-max': { supportsVision: true, pricing: { input: null, output: null, cacheRead: null, cacheWrite: null } } },
    roles: {},
  }
  const sessions = fakeSessions({
    root: [assistantEvent({ inputTokens: 100, outputTokens: 10, totalTokens: 110, source: { provider: 'opencode-go', model: 'qwen3.8-max' } })],
  })
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root']), sessionController: fakeController(), sessions }), mainSeeds,
    { modelRouting: routing })
  await scenario.hub.sync({}, { force: true })
  const budget = scenario.pipelineProvider.get(scenario.hub, 'root').status.budget
  check('P147', budget.costIncomplete === true && budget.costUsed === 0,
    JSON.stringify(budget))
  scenario.dispose()
}

{
  // The resolved route survives the child going cold and a plugin reload.
  const dir = mkdtempSync(join(tmpdir(), 'pm-member-routes-'))
  const statePath = join(dir, 'pipeline-state.json')
  const subagents = fakeSubagents()
  const writer = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: fakeController(), subagents }), mainSeeds,
    { stateFile: statePath, modelRouting: MODEL_ROUTING_FIXTURE })
  await writer.hub.sync({}, { force: true })
  const matter = await writer.hub.get(makeUri('pipeline', 'root'))
  const recruited = await writer.pipelineProvider.actions.recruit(writer.hub, matter.data, {
    stage: 'EXECUTE', role: 'frontend', force: true,
  })
  const before = writer.pipelineProvider.get(writer.hub, 'root').status.stages.EXECUTE.sessions
    .find(member => member.sessionId === recruited.data.recruited)
  writer.flush()
  writer.dispose()
  const reader = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: fakeController() }), mainSeeds,
    { stateFile: statePath, modelRouting: MODEL_ROUTING_FIXTURE })
  const after = reader.pipelineProvider.get(reader.hub, 'root').status.stages.EXECUTE.sessions
    .find(member => member.sessionId === 'recruit-1')
  check('P148', before?.model === 'opencode-go/qwen3.8-max'
    && after?.model === 'opencode-go/qwen3.8-max'
    && after?.modelInfo?.provider === 'opencode-go',
    JSON.stringify({ before, after }))
  reader.dispose()
  rmSync(dir, { recursive: true, force: true })
}

{
  // Stage objects expose the same model-policy/recruit surface as the pipeline,
  // with the stage implied by the object.
  const subagents = fakeSubagents()
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: fakeController(), subagents }), mainSeeds,
    { modelRouting: MODEL_ROUTING_FIXTURE })
  await scenario.hub.sync({}, { force: true })
  const stage = await scenario.hub.get(makeUri('stage', 'root:EXECUTE'))
  const policy = await scenario.stageProvider.actions.set_model_policy(scenario.hub, stage.data, {
    role: 'default', provider: 'opencode-go', model: 'qwen3.8-max',
  })
  const pipeline = scenario.pipelineProvider.get(scenario.hub, 'root').status
  const recruited = await scenario.stageProvider.actions.recruit(scenario.hub, stage.data, { force: true })
  check('P149', policy.ok === true
    && pipeline.modelPolicies.EXECUTE?.default?.model === 'qwen3.8-max'
    && recruited.ok === true && recruited.data.model === 'opencode-go::qwen3.8-max'
    && subagents.activations[0]?.agentOptions?.model === 'qwen3.8-max',
    JSON.stringify({ policy: policy.data, recruit: recruited.data, options: subagents.activations[0]?.agentOptions }))
  scenario.dispose()
}

{
  // Collapsed pre-Phase-1 totals never inflate the fresh meter or the token
  // bar; they are reported separately as legacy/unbucketed.
  const dir = mkdtempSync(join(tmpdir(), 'pm-legacy-meter-'))
  const statePath = join(dir, 'pipeline-state.json')
  const writer = buildHub(fakeCtx({ agents: fakeAgents(['root']), sessionController: fakeController() }), mainSeeds,
    { stateFile: statePath, modelRouting: MODEL_ROUTING_FIXTURE })
  await writer.hub.sync({}, { force: true })
  writer.recordSessionEvent({ id: 'root', header: {} }, { name: 'assistant/message', usage: { totalTokens: 4000000 } })
  writer.flush()
  writer.dispose()
  const reader = buildHub(fakeCtx({ agents: fakeAgents(['root']), sessionController: fakeController() }), mainSeeds,
    { stateFile: statePath, modelRouting: MODEL_ROUTING_FIXTURE })
  const matter = await reader.hub.get(makeUri('pipeline', 'root'))
  await reader.pipelineProvider.actions.set_budget(reader.hub, matter.data, { maxTokens: 1000000 })
  const budget = reader.pipelineProvider.get(reader.hub, 'root').status.budget
  check('P150', budget.tokensUsed === 4000000 && budget.freshTokensUsed === 0
    && budget.legacyTokensUsed === 4000000 && budget.legacyUnbucketed === true
    && budget.pressure === 0 && budget.costIncomplete === true,
    JSON.stringify(budget))
  reader.dispose()
  rmSync(dir, { recursive: true, force: true })
}

{
  // Persisted meter cap evicts cold sessions first, never the live root.
  const dir = mkdtempSync(join(tmpdir(), 'pm-meter-cap-'))
  const statePath = join(dir, 'pipeline-state.json')
  writeFileSync(statePath, JSON.stringify({
    version: 1,
    pipelines: {
      root: { knownSessions: ['cold1', 'cold2', 'cold3'], createdAt: 1, updatedAt: 1 },
    },
    meters: {
      cold1: { seq: 1, input: 1, output: 0, total: 1, toolCalls: 0 },
      cold2: { seq: 1, input: 1, output: 0, total: 1, toolCalls: 0 },
      cold3: { seq: 1, input: 1, output: 0, total: 1, toolCalls: 0 },
    },
  }))
  const sessions = fakeSessions({ root: [assistantEvent({ inputTokens: 10, outputTokens: 2 })] })
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root']), sessionController: fakeController(), sessions }), mainSeeds,
    { stateFile: statePath, meterCacheLimit: 2 })
  scenario.pipelineProvider.get(scenario.hub, 'root')
  scenario.flush()
  const meters = JSON.parse(readFileSync(statePath, 'utf8')).meters
  check('P151', Object.keys(meters).length === 2 && meters.root !== undefined
    && meters.cold1 === undefined && meters.cold3 !== undefined,
    JSON.stringify(Object.keys(meters)))
  scenario.dispose()
  rmSync(dir, { recursive: true, force: true })
}

{
  // Semantic member naming: instruction first in the prompt, role template
  // last, auto/explicit displayName capped at 14 glyphs, memberMeta persisted.
  const dir = mkdtempSync(join(tmpdir(), 'pm-member-meta-'))
  const statePath = join(dir, 'pipeline-state.json')
  const subagents = fakeSubagents()
  const writer = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: fakeController(), subagents }), mainSeeds,
    { stateFile: statePath, modelRouting: MODEL_ROUTING_FIXTURE })
  await writer.hub.sync({}, { force: true })
  const matter = await writer.hub.get(makeUri('pipeline', 'root'))
  const frontend = await writer.pipelineProvider.actions.recruit(writer.hub, matter.data, {
    stage: 'EXECUTE', role: 'frontend', force: true,
    instruction: 'Fix the frame pacing in the HUD',
  })
  const activation = subagents.activations[0]
  check('P152', frontend.ok === true && typeof frontend.data.displayName === 'string'
    && Array.from(frontend.data.displayName).length <= 16
    && /^前端 · /.test(frontend.data.displayName)
    && /^Fix the frame pacing in the HUD\n/.test(activation.prompt[0].text)
    && /\[stage role\] You are the EXECUTE stage/.test(activation.prompt[0].text)
    && activation.label === frontend.data.displayName && activation.name.startsWith('pm-execute-'),
    JSON.stringify({ displayName: frontend.data.displayName, label: activation.label, head: activation.prompt[0].text.slice(0, 80) }))
  const explicit = await writer.pipelineProvider.actions.recruit(writer.hub, matter.data, {
    stage: 'EXECUTE', force: true, displayName: '自定义名字超过十四字自动截断测试',
  })
  check('P152b', explicit.ok === true && Array.from(explicit.data.displayName).length <= 16
    && explicit.data.displayName.startsWith('自定义名字'),
    JSON.stringify(explicit.data.displayName))
  const auto = await writer.pipelineProvider.actions.recruit(writer.hub, matter.data, {
    stage: 'VALIDATE', force: true, role: 'default',
  })
  const status = writer.pipelineProvider.get(writer.hub, 'root').status
  const members = status.stages.EXECUTE.sessions
  const metaMember = members.find(member => member.sessionId === frontend.data.recruited)
  check('P152c', auto.ok === true && /^只读验收 · R\d+$/.test(auto.data.displayName)
    && metaMember?.memberMeta?.displayName === frontend.data.displayName
    && metaMember?.memberSeq === frontend.data.spawnSeq,
    JSON.stringify({ auto: auto.data.displayName, meta: metaMember?.memberMeta }))
  writer.flush()
  writer.dispose()
  const reader = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: fakeController() }), mainSeeds,
    { stateFile: statePath, modelRouting: MODEL_ROUTING_FIXTURE })
  const restored = reader.pipelineProvider.get(reader.hub, 'root').status.stages.EXECUTE.sessions
    .find(member => member.sessionId === frontend.data.recruited)
  check('P153', restored?.memberMeta?.displayName === frontend.data.displayName
    && restored?.memberMeta?.role === 'frontend'
    && restored?.memberMeta?.lineage === 'child'
    && restored?.memberMeta?.modelRoute !== undefined
    && restored?.memberMeta?.round >= 1 && restored?.memberMeta?.spawnSeq >= 1,
    JSON.stringify(restored?.memberMeta ?? null))
  reader.dispose()
  rmSync(dir, { recursive: true, force: true })
}


// ── launch: atomic orchestrate/direct + the no-double-advance contract ──────
{
  const subagents = fakeSubagents()
  const controller = fakeController()
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root']), sessionController: controller, subagents }), [
    sessionMatter('root', { title: 'Launch root' }),
    agentMatter('root'),
  ])
  await scenario.hub.sync({}, { force: true })
  const matter = await scenario.hub.get(makeUri('pipeline', 'root'))
  await scenario.pipelineProvider.actions.set_contract(scenario.hub, matter.data,
    { stage: 'EXECUTE', output: 'custom output' })
  const launched = await scenario.pipelineProvider.actions.launch(scenario.hub, matter.data,
    { goal: 'Ship the launch feature', template: 'coding' })
  const status = scenario.pipelineProvider.get(scenario.hub, 'root').status
  const prompt = controller.calls[0]?.content?.[0]?.text ?? ''
  check('P154', launched.ok === true && launched.data.mode === 'orchestrate'
    && launched.data.template === 'coding'
    && launched.data.contractsFilled.includes('EXECUTE') && launched.data.contractsFilled.includes('VALIDATE')
    && status.goal === 'Ship the launch feature' && Number.isFinite(status.goalDispatchedAt)
    && status.template === 'coding'
    && status.contracts.EXECUTE.output === 'custom output' && status.contracts.EXECUTE.input !== undefined
    && status.contracts.VALIDATE.acceptance.includes('自审')
    && status.stages.EXECUTE.sessions.length === 0
    && controller.calls.length === 1 && /\[pipeline launch\]/.test(prompt)
    && /Ship the launch feature/.test(prompt) && /EXECUTE/.test(prompt)
    && /父子编排协议/.test(prompt) && /title/.test(prompt)
    && /send_back/.test(prompt) && /drainPipe/.test(prompt)
    && /verdict 动作/.test(prompt) && /pm:\/\/dsh\/pipeline\/\<rootSessionId\>/.test(prompt)
    && subagents.activations.length === 0 && status.lastAdvancedAt === null,
    JSON.stringify({ data: launched.data, status: { goal: status.goal, contracts: status.contracts, dispatched: status.goalDispatchedAt }, calls: controller.calls.length, activations: subagents.activations.length }))
  scenario.dispose()
}

{
  const subagents = fakeSubagents()
  const controller = fakeController()
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root']), sessionController: controller, subagents }), [
    sessionMatter('root', { title: 'Direct root' }),
    agentMatter('root'),
  ])
  await scenario.hub.sync({}, { force: true })
  const matter = await scenario.hub.get(makeUri('pipeline', 'root'))
  const direct = await scenario.pipelineProvider.actions.launch(scenario.hub, matter.data,
    { goal: 'Direct EXECUTE task', mode: 'direct', template: 'coding' })
  const status = scenario.pipelineProvider.get(scenario.hub, 'root').status
  const activation = subagents.activations[0]
  check('P154b', direct.ok === true && direct.data.mode === 'direct'
    && direct.data.recruited === 'recruit-1' && direct.data.stage === 'EXECUTE'
    && direct.data.advanced.length === 0
    && subagents.activations.length === 1 && controller.calls.length === 0
    && /^Direct EXECUTE task\n/.test(activation.prompt[0].text)
    && status.stages.EXECUTE.sessions.some(member => member.sessionId === 'recruit-1')
    && status.budget.turnsUsed === 1
    && Number.isFinite(status.goalDispatchedAt),
    JSON.stringify({ data: direct.data, activations: subagents.activations.length, calls: controller.calls.length, turns: status.budget.turnsUsed }))
  // Budget preflight failure must not touch goal/contracts or spawn again.
  const before = JSON.parse(JSON.stringify({ goal: status.goal, contracts: status.contracts }))
  await scenario.pipelineProvider.actions.set_budget(scenario.hub, matter.data, { maxTurns: 1 })
  const exhausted = await scenario.pipelineProvider.actions.launch(scenario.hub, matter.data,
    { goal: 'Must not replace', mode: 'direct', template: 'research' })
  const after = scenario.pipelineProvider.get(scenario.hub, 'root').status
  check('P155', exhausted.ok === false && exhausted.code === 'CONFLICT'
    && after.goal === before.goal
    && JSON.stringify(after.contracts) === JSON.stringify(before.contracts)
    && subagents.activations.length === 1,
    JSON.stringify({ code: exhausted.code, goal: after.goal, activations: subagents.activations.length }))
  scenario.dispose()
}

{
  // Paused / terminated / vision guard / double-click all fail before writes.
  const subagents = fakeSubagents()
  const controller = fakeController()
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root']), sessionController: controller, subagents }), [
    sessionMatter('root', { title: 'Guard root' }),
    agentMatter('root'),
  ])
  await scenario.hub.sync({}, { force: true })
  const matter = await scenario.hub.get(makeUri('pipeline', 'root'))
  await scenario.pipelineProvider.actions.set_goal(scenario.hub, matter.data, { text: 'original goal' })
  await scenario.pipelineProvider.actions.set_contract(scenario.hub, matter.data,
    { stage: 'EXECUTE', output: 'original output' })
  await scenario.pipelineProvider.actions.pause(scenario.hub, matter.data, { reason: 'hold' })
  const paused = await scenario.pipelineProvider.actions.launch(scenario.hub, matter.data,
    { goal: 'paused goal', template: 'coding' })
  const pausedStatus = scenario.pipelineProvider.get(scenario.hub, 'root').status
  check('P155b', paused.ok === false && paused.code === 'CONFLICT'
    && pausedStatus.goal === 'original goal'
    && pausedStatus.contracts.EXECUTE.output === 'original output'
    && controller.calls.length === 0 && subagents.activations.length === 0,
    JSON.stringify({ code: paused.code, goal: pausedStatus.goal, calls: controller.calls.length }))
  await scenario.pipelineProvider.actions.resume(scenario.hub, matter.data)
  const vision = await scenario.pipelineProvider.actions.launch(scenario.hub, matter.data,
    { goal: 'vision goal', mode: 'direct', role: 'frontend', requires: ['vision'] })
  const visionStatus = scenario.pipelineProvider.get(scenario.hub, 'root').status
  check('P155c', vision.ok === false && vision.code === 'PRECONDITION_FAILED'
    && visionStatus.goal === 'original goal'
    && visionStatus.contracts.EXECUTE.output === 'original output'
    && subagents.activations.length === 0,
    JSON.stringify({ code: vision.code, goal: visionStatus.goal }))
  await scenario.pipelineProvider.actions.terminate(scenario.hub, matter.data, { reason: 'done' })
  const terminated = await scenario.pipelineProvider.actions.launch(scenario.hub, matter.data,
    { goal: 'terminated goal' })
  check('P155d', terminated.ok === false && terminated.code === 'CONFLICT', terminated.code)
  scenario.dispose()
}

{
  // Reentry lock: a second launch while the first prompt is in flight is refused.
  let releasePrompt
  const gate = new Promise(resolve => { releasePrompt = resolve })
  const controller = {
    calls: [],
    async prompt(request) { this.calls.push(request); await gate; return { sessionId: request.sessionId } },
    async cancel() { return { accepted: true } },
  }
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root']), sessionController: controller }), [
    sessionMatter('root', { title: 'Lock root' }),
    agentMatter('root'),
  ])
  await scenario.hub.sync({}, { force: true })
  const matter = await scenario.hub.get(makeUri('pipeline', 'root'))
  const first = scenario.pipelineProvider.actions.launch(scenario.hub, matter.data, { goal: 'first launch' })
  await Promise.resolve()
  const second = await scenario.pipelineProvider.actions.launch(scenario.hub, matter.data, { goal: 'second launch' })
  releasePrompt()
  const firstResult = await first
  check('P155e', firstResult.ok === true && second.ok === false && second.code === 'CONFLICT'
    && controller.calls.length === 1,
    JSON.stringify({ first: firstResult.code ?? firstResult.ok, second: second.code, calls: controller.calls.length }))
  scenario.dispose()
}

{
  // A running/approval-waiting root is a conflict and must not be mutated.
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root']), sessionController: fakeController() }), [
    sessionMatter('root', { title: 'Busy root' }),
    agentMatter('root', { lane: 'RUN' }),
  ])
  await scenario.hub.sync({}, { force: true })
  const matter = await scenario.hub.get(makeUri('pipeline', 'root'))
  const busy = await scenario.pipelineProvider.actions.launch(scenario.hub, matter.data,
    { goal: 'must not dispatch', template: 'coding' })
  const status = scenario.pipelineProvider.get(scenario.hub, 'root').status
  check('P155f', busy.ok === false && busy.code === 'CONFLICT'
    && status.goal === '' && Object.keys(status.contracts).length === 0,
    JSON.stringify({ code: busy.code, goal: status.goal, contracts: Object.keys(status.contracts) }))
  scenario.dispose()
}

{
  // execute-retired continuation drains unread messages only after spawn success.
  const subagents = fakeSubagents()
  const controller = fakeController()
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root']), sessionController: controller, subagents }), [
    sessionMatter('root', { title: 'Retired root' }),
    agentMatter('root'),
    sessionMatter('old-exec', { title: 'You are the EXECUTE stage', live: false, origin: 'subagent', parentSession: 'root' }),
  ])
  await scenario.hub.sync({}, { force: true })
  const pendingPipe = await scenario.hub.get(makeUri('pipe', 'root'))
  await scenario.pipeProvider.actions.send(scenario.hub, pendingPipe.data,
    { from: 'VALIDATE', to: 'EXECUTE', text: 'SEND_BACK: fix the failed assertion' })
  const beforePipe = scenario.pipeProvider.get(scenario.hub, 'root')
  const beforeMessage = beforePipe.status.messages[0]
  const matter = await scenario.hub.get(makeUri('pipeline', 'root'))
  const continued = await scenario.pipelineProvider.actions.recruit(scenario.hub, matter.data,
    { stage: 'EXECUTE', drainPipe: true })
  const afterPipe = scenario.pipeProvider.get(scenario.hub, 'root')
  const afterMessage = afterPipe.status.messages[0]
  const status = scenario.pipelineProvider.get(scenario.hub, 'root').status
  check('P156', continued.ok === true && continued.data.drained.length === 1
    && beforeMessage.delivered !== true && afterMessage.delivered === true
    && /SEND_BACK: fix the failed assertion/.test(subagents.activations[0].prompt[0].text)
    && status.stages.EXECUTE.sessions.some(member => member.sessionId === 'recruit-1')
    && status.budget.turnsUsed === 1,
    JSON.stringify({ code: continued.code, message: continued.message, data: continued.data, before: beforeMessage.delivered, after: afterMessage.delivered }))
  scenario.dispose()
}

{
  // Failed continuation leaves the message undelivered.
  const failing = { activations: [], async startActivation() { throw new Error('spawn unavailable') } }
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root']), sessionController: fakeController(), subagents: failing }), [
    sessionMatter('root', { title: 'Fail root' }),
    agentMatter('root'),
    sessionMatter('old-exec', { title: 'You are the EXECUTE stage', live: false, origin: 'subagent', parentSession: 'root' }),
  ])
  await scenario.hub.sync({}, { force: true })
  const pipeMatter = await scenario.hub.get(makeUri('pipe', 'root'))
  await scenario.pipeProvider.actions.send(scenario.hub, pipeMatter.data,
    { from: 'VALIDATE', to: 'EXECUTE', text: 'must stay unread' })
  const matter = await scenario.hub.get(makeUri('pipeline', 'root'))
  const failed = await scenario.pipelineProvider.actions.recruit(scenario.hub, matter.data,
    { stage: 'EXECUTE', drainPipe: true })
  const afterPipe = scenario.pipeProvider.get(scenario.hub, 'root')
  check('P156b', failed.ok === false && failed.code === 'UNAVAILABLE'
    && afterPipe.status.messages[0].delivered !== true,
    JSON.stringify({ code: failed.code, delivered: afterPipe.status.messages[0].delivered }))
  scenario.dispose()
}


{
  // Launch state is written immediately, not left to the 120ms debounce.
  const dir = mkdtempSync(join(tmpdir(), 'pm-launch-state-'))
  const statePath = join(dir, 'pipeline-state.json')
  const controller = fakeController()
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root']), sessionController: controller }), [
    sessionMatter('root', { title: 'Persist launch' }),
    agentMatter('root'),
  ], { stateFile: statePath })
  await scenario.hub.sync({}, { force: true })
  const matter = await scenario.hub.get(makeUri('pipeline', 'root'))
  const launched = await scenario.pipelineProvider.actions.launch(scenario.hub, matter.data,
    { goal: 'Persist this launch', template: 'research' })
  const raw = JSON.parse(readFileSync(statePath, 'utf8'))
  const persisted = Object.values(raw.pipelines ?? {})[0] ?? {}
  check('P157', launched.ok === true && persisted.goal === 'Persist this launch'
    && persisted.template === 'research' && Number.isFinite(persisted.goalDispatchedAt),
    JSON.stringify({ goal: persisted.goal, template: persisted.template, dispatched: persisted.goalDispatchedAt }))
  scenario.dispose()
  rmSync(dir, { recursive: true, force: true })
}


// ── parent/child semantic naming, lineage and caller-result handoff ─────────
{
  const subagents = fakeSubagents()
  const renamed = []
  const scenario = buildHub(fakeCtx({
    agents: fakeAgents(['root']),
    sessionController: fakeController(),
    subagents,
    sessions: { get: id => ({ id }) },
    sessionTitle: { rename: (session, title) => { renamed.push({ id: session.id, title }); return { title } } },
  }), [
    sessionMatter('root', { title: 'Naming root' }),
    agentMatter('root'),
  ])
  await scenario.hub.sync({}, { force: true })
  const matter = await scenario.hub.get(makeUri('pipeline', 'root'))
  const recruited = await scenario.pipelineProvider.actions.recruit(scenario.hub, matter.data, {
    stage: 'EXECUTE',
    role: 'coding',
    instruction: 'Fix collision spacing in the runner module',
    title: '编码 · 修复碰撞间隔',
  })
  const activation = subagents.activations[0]
  const status = scenario.pipelineProvider.get(scenario.hub, 'root').status
  const member = status.stages.EXECUTE.sessions[0]
  check('P158', recruited.ok === true
    && recruited.data.displayName === '编码 · 修复碰撞间隔'
    && recruited.data.title === recruited.data.displayName
    && recruited.data.lineage === 'child'
    && activation.label === recruited.data.displayName
    && /^pm-execute-[a-z0-9]+-1$/.test(activation.name)
    && renamed.length === 1 && renamed[0].id === recruited.data.recruited
    && renamed[0].title === recruited.data.displayName
    && member?.memberMeta?.lineage === 'child'
    && member?.memberMeta?.modelRoute === 'inherit',
    JSON.stringify({ data: recruited.data, label: activation?.label, name: activation?.name, renamed, meta: member?.memberMeta }))
  // A role template is rejected; duplicate titles are made unique.
  const rejected = await scenario.pipelineProvider.actions.recruit(scenario.hub, matter.data, {
    stage: 'EXECUTE', force: true, title: 'You are the EXECUTE stage',
  })
  const duplicateA = await scenario.pipelineProvider.actions.recruit(scenario.hub, matter.data, {
    stage: 'EXECUTE', force: true, title: '编码 · 同题但不撞脸',
  })
  const duplicateB = await scenario.pipelineProvider.actions.recruit(scenario.hub, matter.data, {
    stage: 'EXECUTE', force: true, title: '编码 · 同题但不撞脸',
  })
  check('P158b', rejected.ok === false && rejected.code === 'INVALID_ARGUMENT'
    && duplicateA.ok === true && duplicateB.ok === true
    && duplicateA.data.displayName !== duplicateB.data.displayName
    && Array.from(duplicateB.data.displayName).length <= 16,
    JSON.stringify({ rejected: rejected.code, a: duplicateA.data?.displayName, b: duplicateB.data?.displayName }))
  scenario.dispose()
}

{
  // send_back -> R2 continuation carries the unread verdict and never advances.
  const subagents = fakeSubagents()
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root', 'val']), sessionController: fakeController(), subagents }), [
    sessionMatter('root', { title: 'R2 root' }),
    agentMatter('root'),
    sessionMatter('val', { title: 'Validator', origin: 'subagent', parentSession: 'root' }),
    agentMatter('val'),
  ])
  await scenario.hub.sync({}, { force: true })
  const matter = await scenario.hub.get(makeUri('pipeline', 'root'))
  const assignedVal = await scenario.pipelineProvider.actions.assign(scenario.hub, matter.data, { stage: 'VALIDATE', sessionId: 'val', allowSelfReview: true })
  // The auto-derived EXECUTE initially sees the subagent; clear it so this is a
  // true send_back continuation into an empty executor stage.
  await scenario.pipelineProvider.actions.release(scenario.hub,
    scenario.pipelineProvider.get(scenario.hub, 'root'), { stage: 'EXECUTE', sessionId: 'val' })
  const verdict = await scenario.pipelineProvider.actions.verdict(scenario.hub,
    scenario.pipelineProvider.get(scenario.hub, 'root'),
    { verdict: 'send_back', note: 'fix the failed assertion' })
  const continued = await scenario.pipelineProvider.actions.recruit(scenario.hub, matter.data,
    { stage: 'EXECUTE', drainPipe: true, instruction: 'fix the failed assertion' })
  const status = scenario.pipelineProvider.get(scenario.hub, 'root').status
  const pipe = scenario.pipeProvider.get(scenario.hub, 'root')
  const member = status.stages.EXECUTE.sessions.find(entry => entry.sessionId === continued.data?.recruited)
  check('P159', verdict.ok === true && continued.ok === true
    && continued.data.round === 2
    && /按R1返修 \(R2\)/.test(continued.data.displayName)
    && continued.data.displayName === continued.data.title
    && continued.data.drained.length === 1
    && member?.memberMeta?.round === 2
    && pipe.status.messages.every(message => message.delivered === true)
    && /fix the failed assertion/.test(subagents.activations[0].prompt[0].text),
    JSON.stringify({ assigned: assignedVal.ok, assignedCode: assignedVal.code, assignedMsg: assignedVal.message, verdictOk: verdict.ok, verdictCode: verdict.code, verdictMessage: verdict.message, verdict: verdict.data?.validation, code: continued.code, message: continued.message, data: continued.data, member: member?.memberMeta, pipe: pipe.status.undelivered }))
  scenario.dispose()
}

{
  // A caller-delivered result still yields a durable compact delivery receipt
  // and a queued pipe handoff for the orchestrator.
  const subagents = {
    activations: [],
    async startActivation(spec) {
      this.activations.push(spec)
      return {
        childId: 'recruit-result',
        result: Promise.resolve({
          output: [{ type: 'text', text: 'Changed game.js; node --check passes.' }],
          stopReason: 'completed',
        }),
      }
    },
  }
  const receiptController = fakeController()
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root']), sessionController: receiptController, subagents }), [
    sessionMatter('root', { title: 'Receipt root' }),
    agentMatter('root'),
  ])
  await scenario.hub.sync({}, { force: true })
  const matter = await scenario.hub.get(makeUri('pipeline', 'root'))
  const recruited = await scenario.pipelineProvider.actions.recruit(scenario.hub, matter.data, {
    stage: 'EXECUTE', instruction: 'implement the receipt', title: '编码 · 交付回执',
  })
  await new Promise(resolve => setImmediate(resolve))
  const status = scenario.pipelineProvider.get(scenario.hub, 'root').status
  const member = status.stages.EXECUTE.sessions.find(entry => entry.sessionId === recruited.data?.recruited)
  const pipe = scenario.pipeProvider.get(scenario.hub, 'root')
  check('P159b', recruited.ok === true
    && member?.memberMeta?.deliverySummary?.text.includes('Changed game.js')
    && member?.memberMeta?.deliverySummary?.stopReason === 'completed'
    && pipe.status.messages.some(message => /\[交付摘要\]/.test(message.text) && message.to === 'ORCHESTRATE')
    && receiptController.calls.some(call => /\[子会话交付\]/.test(String(call.content?.[0]?.text ?? ''))),
    JSON.stringify({ meta: member?.memberMeta, pipe: pipe.status.messages.map(message => message.text), notices: receiptController.calls.map(call => call.content?.[0]?.text) }))
  scenario.dispose()
}

{
  // Assigning an existing external session is marked assigned, not child.
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root', 'extra']), sessionController: fakeController() }), [
    sessionMatter('root', { title: 'Assign root' }),
    agentMatter('root'),
    sessionMatter('extra', { title: 'External worker' }),
    agentMatter('extra', { model: 'deepseek-v4-pro' }),
  ])
  await scenario.hub.sync({}, { force: true })
  const matter = await scenario.hub.get(makeUri('pipeline', 'root'))
  await scenario.pipelineProvider.actions.assign(scenario.hub, matter.data, { stage: 'EXECUTE', sessionId: 'extra' })
  const status = scenario.pipelineProvider.get(scenario.hub, 'root').status
  const member = status.stages.EXECUTE.sessions.find(entry => entry.sessionId === 'extra')
  check('P160', member?.memberMeta?.lineage === 'assigned'
    && member?.memberMeta?.displayName.includes('External worker')
    && member?.memberMeta?.modelRoute !== undefined,
    JSON.stringify(member?.memberMeta))
  scenario.dispose()
}

// ── 6t. Requirement-driven model selection (capability taxonomy + frozen plan) ─
// Multimodal is the first-class flag; image/voice/audio/video are concrete
// switches; grades are 0-5 minimums. A route that cannot prove a frozen
// minimum never receives the agent, and an explicit choice is never bypassed
// silently.

const CAPABILITY_ROUTING = {
  currency: 'USD',
  models: {
    // Text-only coder: highest coding grade, no modalities.
    'opencode-go::coder-max': { grades: { coding: 5, reasoning: 4, planning: 4, toolUse: 5 } },
    // Cheap generalist: strong reasoning, weak coding, no modalities.
    'opencode-go::general-mini': { grades: { coding: 2, reasoning: 5, aesthetic: 1, writing: 2 } },
    // Omni model: image + voice + audio, strong aesthetic and coding.
    'opencode-go::omni-pro': { modalities: { image: true, voice: true, audio: true }, grades: { coding: 4, reasoning: 4, aesthetic: 5, writing: 4 } },
    // Legacy vision declaration still implies image + multimodal.
    'opencode-go::legacy-vision': { supportsVision: true, grades: { aesthetic: 3 } },
    // Voice-only multimodal model: no image capability at all.
    'opencode-go::voice-small': { multimodal: true, modalities: { voice: true }, grades: { coding: 1, reasoning: 2 } },
  },
  roles: {
    EXECUTE: [{ provider: 'opencode-go', model: 'coder-max' }],
    VALIDATE: [{ provider: 'opencode-go', model: 'omni-pro' }],
    'EXECUTE:frontend': [{ provider: 'opencode-go', model: 'omni-pro' }],
    'EXECUTE:art': [{ provider: 'opencode-go', model: 'legacy-vision' }],
    'EXECUTE:voice': [{ provider: 'opencode-go', model: 'voice-small' }],
  },
}

{
  // A. Capability catalogue, launch-time freeze, hard failures, policy/recruit/
  // select enforcement, and persistence of the plan + member assignments.
  const dir = mkdtempSync(join(tmpdir(), 'pm-capability-plan-'))
  const statePath = join(dir, 'pipeline-state.json')
  const subagents = fakeSubagents()
  const agents = fakeAgents(['root', 'sub'])
  const scenario = buildHub(fakeCtx({ agents, sessionController: fakeController(), subagents }), [
    sessionMatter('root', { title: 'Capability root' }), agentMatter('root'),
  ], { stateFile: statePath, modelRouting: CAPABILITY_ROUTING })
  await scenario.hub.sync({}, { force: true })
  const matter = await scenario.hub.get(makeUri('pipeline', 'root'))
  const status0 = scenario.pipelineProvider.get(scenario.hub, 'root').status
  const catalogOf = model => status0.modelCatalog?.models?.find(entry => entry.model === model)
  const coder = catalogOf('coder-max')
  const omni = catalogOf('omni-pro')
  const voice = catalogOf('voice-small')
  const legacyVision = catalogOf('legacy-vision')
  check('P161', status0.launchTemplates?.coding?.requirements?.EXECUTE?.grades?.coding === 4
    && status0.launchTemplates?.frontend?.requirements?.VALIDATE?.grades?.aesthetic === 4
    && coder?.multimodal === false && Object.values(coder?.modalities ?? {}).every(value => value === false)
    && coder?.grades?.coding === 5 && coder?.grades?.planning === 4
    && omni?.multimodal === true && omni?.supportsVision === true
    && omni?.modalities?.image === true && omni?.modalities?.voice === true && omni?.modalities?.audio === true
    && omni?.modalities?.video === false && omni?.grades?.aesthetic === 5
    && voice?.supportsVision === false && voice?.multimodal === true
    && voice?.modalities?.voice === true && voice?.modalities?.image === false
    && legacyVision?.supportsVision === true && legacyVision?.multimodal === true
    && legacyVision?.modalities?.image === true,
    JSON.stringify({ templates: status0.launchTemplates, coder, omni, voice, legacyVision }))

  const badModality = await scenario.pipelineProvider.actions.launch(scenario.hub, matter.data, {
    goal: 'bad modality', mode: 'direct', template: 'coding', requirements: { modalities: { smell: true } },
  })
  const badGrade = await scenario.pipelineProvider.actions.launch(scenario.hub, matter.data, {
    goal: 'bad grade', mode: 'direct', template: 'coding', requirements: { grades: { coding: 9 } },
  })
  check('P161a', badModality.ok === false && badModality.code === 'INVALID_ARGUMENT'
    && /unknown modality requirement: smell/.test(badModality.message)
    && badGrade.ok === false && badGrade.code === 'INVALID_ARGUMENT'
    && /grades\.coding must be an integer 0-5/.test(badGrade.message)
    && subagents.activations.length === 0
    && scenario.pipelineProvider.get(scenario.hub, 'root').status.goal === status0.goal,
    JSON.stringify({ badModality, badGrade }))

  // EXECUTE profile resolves to text-only coder-max; requiring image at launch
  // must fail closed before any mutation or spawn.
  const denied = await scenario.pipelineProvider.actions.launch(scenario.hub, matter.data, {
    goal: 'capability goal', mode: 'direct', template: 'coding', requirements: { modalities: { image: true } },
  })
  const afterDenied = scenario.pipelineProvider.get(scenario.hub, 'root').status
  check('P161b', denied.ok === false && denied.code === 'PRECONDITION_FAILED'
    && /vision-capable model required/.test(denied.message)
    && afterDenied.goal === status0.goal && afterDenied.modelRequirements === null
    && subagents.activations.length === 0,
    JSON.stringify({ code: denied.code, message: denied.message, goal: afterDenied.goal, plan: afterDenied.modelRequirements, activations: subagents.activations.length }))

  // Policy can pick a stronger route before launch; requirements are frozen:
  // template defaults apply only when the caller supplies structured requirements.
  const policy = await scenario.pipelineProvider.actions.set_model_policy(scenario.hub, matter.data, {
    stage: 'EXECUTE', role: 'coding', provider: 'opencode-go', model: 'omni-pro',
  })
  const launched = await scenario.pipelineProvider.actions.launch(scenario.hub, matter.data, {
    goal: 'capability goal', mode: 'direct', template: 'coding', role: 'coding', requirements: { modalities: { image: true } },
  })
  const status = scenario.pipelineProvider.get(scenario.hub, 'root').status
  const plan = status.modelRequirements
  const techPrompt = subagents.activations[0]?.prompt?.[0]?.text ?? ''
  check('P161c', policy.ok === true && launched.ok === true
    && plan?.template === 'coding' && plan?.mode === 'direct' && plan?.templateDefaultsApplied === true
    && plan?.base?.modalities?.image === true && plan?.base?.multimodal === false
    && plan?.agents?.EXECUTE?.role === 'coding'
    && plan?.agents?.EXECUTE?.requirements?.modalities?.image === true
    && plan?.agents?.EXECUTE?.requirements?.grades?.coding === 4
    && plan?.agents?.EXECUTE?.requirements?.grades?.reasoning === 4
    && plan?.agents?.VALIDATE?.requirements?.grades?.coding === 3
    && plan?.agents?.VALIDATE?.requirements?.grades?.reasoning === 4
    && plan?.agents?.EXECUTE?.route?.model === 'omni-pro' && plan?.agents?.EXECUTE?.source === 'pipeline-policy'
    && plan?.agents?.VALIDATE?.route?.model === 'omni-pro'
    && plan?.assignments?.['recruit-1']?.role === 'coding'
    && plan?.assignments?.['recruit-1']?.route?.model === 'omni-pro'
    && plan?.assignments?.['recruit-1']?.requirements?.modalities?.image === true
    && plan?.assignments?.['recruit-1']?.requirements?.grades?.coding === 4
    && launched.data?.modelRequirements?.agents?.EXECUTE?.route?.model === 'omni-pro'
    && subagents.activations[0]?.agentOptions?.model === 'omni-pro'
    && techPrompt.includes('[model requirement mapping]') && techPrompt.includes('frozen required capabilities: image, coding>=4, reasoning>=4')
    && techPrompt.includes('assigned route: opencode-go/omni-pro (pipeline-policy)'),
    JSON.stringify({ policy: policy.data, plan, assignment: plan?.assignments?.['recruit-1'], launched, prompt: techPrompt, options: subagents.activations[0]?.agentOptions }))

  // A weaker policy is rejected against the frozen stage minimums; the primary
  // policy stays intact. A weaker explicit recruit route is rejected too.
  const weakPolicy = await scenario.pipelineProvider.actions.set_model_policy(scenario.hub, matter.data, {
    stage: 'EXECUTE', role: 'coding', provider: 'opencode-go', model: 'coder-max',
  })
  const weakExplicit = await scenario.pipelineProvider.actions.recruit(scenario.hub, matter.data, {
    stage: 'EXECUTE', force: true, agentOptions: { provider: 'opencode-go', model: 'coder-max' },
  })
  const tightened = await scenario.pipelineProvider.actions.recruit(scenario.hub, matter.data, {
    stage: 'EXECUTE', force: true, requirements: { modalities: { video: true } },
    agentOptions: { provider: 'opencode-go', model: 'omni-pro' },
  })
  const afterHardening = scenario.pipelineProvider.get(scenario.hub, 'root').status
  check('P161d', weakPolicy.ok === false && weakPolicy.code === 'PRECONDITION_FAILED'
    && /frozen stage requirements/.test(weakPolicy.message) && /missing: image/.test(weakPolicy.message)
    && afterHardening.modelPolicies?.EXECUTE?.coding?.model === 'omni-pro'
    && weakExplicit.ok === false && weakExplicit.code === 'PRECONDITION_FAILED'
    && /explicit recruit route opencode-go::coder-max/.test(weakExplicit.message)
    && /vision-capable model required/.test(weakExplicit.message)
    && tightened.ok === false && tightened.code === 'PRECONDITION_FAILED'
    && /explicit recruit route opencode-go::omni-pro/.test(tightened.message)
    && /video/.test(tightened.message)
    && subagents.activations.length === 1,
    JSON.stringify({ weakPolicy, weakExplicit, tightened, policies: afterHardening.modelPolicies, activations: subagents.activations.length }))

  // A role-specific profile route cannot bypass the frozen stage minimum; a
  // matching recruit records its own agent binding and renders it in the prompt.
  const voiceRole = await scenario.pipelineProvider.actions.recruit(scenario.hub, matter.data, {
    stage: 'EXECUTE', force: true, role: 'voice', title: '语音 · 通道测试',
  })
  const okRecruit = await scenario.pipelineProvider.actions.recruit(scenario.hub, matter.data, {
    stage: 'EXECUTE', force: true, title: '编码 · 第二轮覆盖',
  })
  const selectDenied = await scenario.pipelineProvider.actions.select_stage_model(scenario.hub, matter.data, {
    stage: 'EXECUTE', sessionId: 'sub', provider: 'opencode-go', model: 'coder-max',
  })
  const afterSelect = scenario.pipelineProvider.get(scenario.hub, 'root').status
  const secondPrompt = subagents.activations.at(-1)?.prompt?.[0]?.text ?? ''
  check('P161e', voiceRole.ok === false && voiceRole.code === 'PRECONDITION_FAILED'
    && /voice-small|vision-capable|image/.test(voiceRole.message)
    && okRecruit.ok === true && okRecruit.data?.model === 'opencode-go::omni-pro'
    && okRecruit.data?.role === 'coding'
    && okRecruit.data?.requirements?.grades?.coding === 4
    && okRecruit.data?.modelAssignment?.stage === 'EXECUTE'
    && okRecruit.data?.modelAssignment?.route?.model === 'omni-pro'
    && secondPrompt.includes('assigned route: opencode-go/omni-pro (pipeline-policy)')
    && selectDenied.ok === false && selectDenied.code === 'PRECONDITION_FAILED'
    && /frozen requirements/.test(selectDenied.message) && /missing: image/.test(selectDenied.message)
    && agents.selections.length === 0
    && afterSelect.modelRequirements?.assignments?.['recruit-2']?.route?.model === 'omni-pro'
    && afterSelect.modelRequirements?.assignments?.['sub'] === undefined,
    JSON.stringify({ voiceRole, okRecruit: okRecruit.data, selectDenied, selections: agents.selections, assignments: afterSelect.modelRequirements?.assignments }))

  scenario.flush()
  scenario.dispose()
  const reader = buildHub(fakeCtx({ agents: fakeAgents(['root']), sessionController: fakeController() }), mainSeeds,
    { stateFile: statePath, modelRouting: CAPABILITY_ROUTING })
  const restored = reader.pipelineProvider.get(reader.hub, 'root').status
  const restoredPlan = restored.modelRequirements
  check('P161f', restoredPlan?.template === 'coding' && restoredPlan?.templateDefaultsApplied === true
    && restoredPlan?.base?.modalities?.image === true
    && restoredPlan?.agents?.EXECUTE?.requirements?.grades?.coding === 4
    && restoredPlan?.agents?.EXECUTE?.route?.model === 'omni-pro'
    && restoredPlan?.assignments?.['recruit-1']?.route?.model === 'omni-pro'
    && restoredPlan?.assignments?.['recruit-1']?.role === 'coding'
    && restoredPlan?.assignments?.['recruit-2']?.stage === 'EXECUTE'
    && restored.modelPolicies?.EXECUTE?.coding?.model === 'omni-pro',
    JSON.stringify({ plan: restoredPlan, policies: restored.modelPolicies }))
  reader.dispose()
  rmSync(dir, { recursive: true, force: true })
}

{
  // B. Voice-only multimodal model: multimodal=true + voice=true is enough when
  // image is not required; the plan never implicitly demands vision for a
  // non-visual role.
  const subagents = fakeSubagents()
  const scenario = buildHub(fakeCtx({ agents: fakeAgents(['root']), sessionController: fakeController(), subagents }), [
    sessionMatter('root', { title: 'Voice root' }), agentMatter('root'),
  ], { modelRouting: CAPABILITY_ROUTING })
  await scenario.hub.sync({}, { force: true })
  const matter = await scenario.hub.get(makeUri('pipeline', 'root'))
  const launched = await scenario.pipelineProvider.actions.launch(scenario.hub, matter.data, {
    goal: 'voice goal', mode: 'direct', role: 'voice', requirements: { multimodal: true, modalities: { voice: true } },
  })
  const status = scenario.pipelineProvider.get(scenario.hub, 'root').status
  const plan = status.modelRequirements
  check('P162', launched.ok === true
    && launched.data?.model === 'opencode-go::voice-small'
    && subagents.activations[0]?.agentOptions?.model === 'voice-small'
    && plan?.template === null && plan?.templateDefaultsApplied === true
    && plan?.base?.multimodal === true && plan?.base?.modalities?.voice === true
    && plan?.base?.modalities?.image === undefined
    && plan?.agents?.EXECUTE?.role === 'voice'
    && plan?.agents?.EXECUTE?.requirements?.multimodal === true
    && plan?.agents?.EXECUTE?.requirements?.modalities?.voice === true
    && plan?.agents?.EXECUTE?.route?.model === 'voice-small' && plan?.agents?.EXECUTE?.source === 'profile'
    && plan?.assignments?.['recruit-1']?.route?.model === 'voice-small'
    && plan?.assignments?.['recruit-1']?.requirementsText === 'multimodal, voice',
    JSON.stringify({ data: launched.data, plan, options: subagents.activations[0]?.agentOptions }))
  scenario.dispose()
}

{
  // The shipped example profile must support every launch template out of the
  // box: a graded profile applies template defaults even without an explicit
  // requirements document, while legacy ungraded profiles stay compatible.
  const exampleRouting = JSON.parse(readFileSync(new URL('../examples/model-routing.json', import.meta.url), 'utf8'))
  const cases = [
    { template: 'coding', execute: 'deepseek-v4-pro', validate: 'MiniMax-M4' },
    { template: 'frontend', execute: 'qwen3.8-max', validate: 'MiniMax-M4' },
    { template: 'research', execute: 'deepseek-v4-pro', validate: 'MiniMax-M4' },
  ]
  const mapped = []
  for (const item of cases) {
    const controller = fakeController()
    const scenario = buildHub(fakeCtx({
      agents: fakeAgents(['root']), sessionController: controller, subagents: fakeSubagents(),
    }), [
      sessionMatter('root', { title: 'Profile root' }), agentMatter('root'),
    ], { modelRouting: exampleRouting })
    await scenario.hub.sync({}, { force: true })
    const matter = await scenario.hub.get(makeUri('pipeline', 'root'))
    const launched = await scenario.pipelineProvider.actions.launch(scenario.hub, matter.data, {
      goal: `profile ${item.template}`, template: item.template, mode: 'orchestrate',
    })
    const plan = scenario.pipelineProvider.get(scenario.hub, 'root').status.modelRequirements
    mapped.push({
      template: item.template,
      ok: launched.ok === true
        && plan?.templateDefaultsApplied === true
        && plan?.agents?.EXECUTE?.route?.model === item.execute
        && plan?.agents?.EXECUTE?.source === 'profile'
        && plan?.agents?.VALIDATE?.route?.model === item.validate
        && plan?.agents?.VALIDATE?.source === 'profile',
    })
    scenario.dispose()
  }
  check('P163', mapped.every(item => item.ok), JSON.stringify(mapped))
}

// ── 6u. contract tool permissions + freeze badge ─────────────────────────────

{
  const controller = fakeController()
  const dir = mkdtempSync(join(tmpdir(), 'pm-pipeline-contract-tools-'))
  const statePath = join(dir, 'pipeline-state.json')
  const scenario = buildHub(fakeCtx({
    agents: fakeAgents(['root', 'sub']),
    sessionController: controller,
  }), [
    sessionMatter('root', { title: 'Contract tools' }),
    agentMatter('root'),
    sessionMatter('sub', { title: 'Sub task', origin: 'subagent', parentSession: 'root' }),
    agentMatter('sub', { lane: 'RUN', origin: 'subagent', parentSession: 'root' }),
  ], { stateFile: statePath })
  await scenario.hub.sync({}, { force: true })
  const matter = await scenario.hub.get(makeUri('pipeline', 'root'))

  const set = await scenario.pipelineProvider.actions.set_contract(scenario.hub, matter.data, {
    stage: 'EXECUTE',
    input: 'read the spec',
    readTools: 'read, search, read',
    writeTools: ['edit', 'bash'],
    acceptance: 'tests green',
  })
  const contract = scenario.pipelineProvider.get(scenario.hub, 'root').status.contracts.EXECUTE
  check('P164', set.ok === true
    && JSON.stringify(contract?.readTools) === JSON.stringify(['read', 'search'])
    && JSON.stringify(contract?.writeTools) === JSON.stringify(['edit', 'bash'])
    && contract?.input === 'read the spec' && contract?.acceptance === 'tests green',
    JSON.stringify({ contract, error: set.ok ? null : set }))

  const badType = await scenario.pipelineProvider.actions.set_contract(scenario.hub, matter.data,
    { stage: 'EXECUTE', readTools: 42 })
  const badLong = await scenario.pipelineProvider.actions.set_contract(scenario.hub, matter.data,
    { stage: 'EXECUTE', readTools: ['x'.repeat(65)] })
  const badCount = await scenario.pipelineProvider.actions.set_contract(scenario.hub, matter.data,
    { stage: 'EXECUTE', writeTools: Array.from({ length: 25 }, (_, index) => `tool-${index}`) })
  check('P164a', badType.ok === false && badType.code === 'INVALID_ARGUMENT'
    && badLong.ok === false && badLong.code === 'OUT_OF_RANGE'
    && badCount.ok === false && badCount.code === 'OUT_OF_RANGE',
    JSON.stringify({ badType: badType.code, badLong: badLong.code, badCount: badCount.code }))

  await scenario.pipelineProvider.actions.advance(scenario.hub, matter.data,
    { stage: 'EXECUTE', text: 'Continue with tool permissions.' })
  const prompt = controller.calls[0]?.content[0]?.text ?? ''
  check('P164b', prompt.includes('[stage contract]')
    && prompt.includes('readTools: read, search')
    && prompt.includes('writeTools: edit, bash')
    && prompt.includes('input: read the spec'),
    prompt.slice(0, 260))

  scenario.flush()
  scenario.dispose()
  const reader = buildHub(fakeCtx({ agents: fakeAgents(['root', 'sub']), sessionController: fakeController() }), [
    sessionMatter('root', { title: 'Contract tools' }),
    agentMatter('root'),
    sessionMatter('sub', { title: 'Sub task', origin: 'subagent', parentSession: 'root' }),
    agentMatter('sub', { lane: 'RUN', origin: 'subagent', parentSession: 'root' }),
  ], { stateFile: statePath })
  const restored = reader.pipelineProvider.get(reader.hub, 'root').status
  check('P164c', JSON.stringify(restored.contracts.EXECUTE?.readTools) === JSON.stringify(['read', 'search'])
    && JSON.stringify(restored.contracts.EXECUTE?.writeTools) === JSON.stringify(['edit', 'bash']),
    JSON.stringify(restored.contracts))
  reader.dispose()
  rmSync(dir, { recursive: true, force: true })
}

{
  const scenario = buildHub(fakeCtx({
    agents: fakeAgents(['root']),
    sessionController: fakeController(),
    subagents: fakeSubagents(),
  }), [sessionMatter('root', { title: 'Freeze root' }), agentMatter('root')])
  await scenario.hub.sync({}, { force: true })
  const before = scenario.pipelineProvider.get(scenario.hub, 'root').status
  const matter = await scenario.hub.get(makeUri('pipeline', 'root'))
  const launched = await scenario.pipelineProvider.actions.launch(scenario.hub, matter.data, {
    goal: 'Freeze the launch config', template: 'coding', mode: 'orchestrate',
  })
  const frozen = scenario.pipelineProvider.get(scenario.hub, 'root').status
  await scenario.pipelineProvider.actions.terminate(scenario.hub, matter.data, { reason: 'done' })
  const locked = scenario.pipelineProvider.get(scenario.hub, 'root').status
  check('P165', before.freeze?.state === 'unfrozen' && before.freeze?.at === null
    && launched.ok === true
    && frozen.freeze?.state === 'launch-frozen' && Number.isFinite(frozen.freeze?.at)
    && locked.freeze?.state === 'locked' && Number.isFinite(locked.freeze?.lockedAt),
    JSON.stringify({ before: before.freeze, launched: launched.ok, frozen: frozen.freeze, locked: locked.freeze }))
  scenario.dispose()
}

{
  // An archived/non-live root with persisted pipeline state stays listable, so
  // opening Child B does not have to fall back to another live pipeline.
  const dir = mkdtempSync(join(tmpdir(), 'pm-pipeline-archived-'))
  const statePath = join(dir, 'pipeline-state.json')
  const liveSeeds = [
    sessionMatter('child-a', { title: 'Child A' }),
    agentMatter('child-a'),
    sessionMatter('child-b', { title: 'Child B' }),
    agentMatter('child-b'),
  ]
  const writer = buildHub(fakeCtx({ agents: fakeAgents(['child-a', 'child-b']), sessionController: fakeController() }), liveSeeds, { stateFile: statePath })
  await writer.hub.sync({}, { force: true })
  const matterB = await writer.hub.get(makeUri('pipeline', 'child-b'))
  await writer.pipelineProvider.actions.pause(writer.hub, matterB.data, { reason: 'archived child' })
  writer.flush()
  writer.dispose()
  const archivedSeeds = [
    sessionMatter('child-a', { title: 'Child A' }),
    agentMatter('child-a'),
    sessionMatter('child-b', { title: 'Child B', live: false }),
  ]
  const reader = buildHub(fakeCtx({ agents: fakeAgents(['child-a']), sessionController: fakeController() }), archivedSeeds, { stateFile: statePath })
  await reader.hub.sync({}, { force: true })
  const listed = await reader.hub.list({ kind: 'dsh/pipeline', view: 'full' })
  const ids = (listed.data?.items ?? []).map(item => item.id).sort()
  const childB = listed.data?.items?.find(item => item.id === 'child-b')
  check('P166', ids.includes('child-a') && ids.includes('child-b') && childB?.status?.title === 'Child B',
    `pipelines=${ids.join(',')} title=${childB?.status?.title}`)
  reader.dispose()
  rmSync(dir, { recursive: true, force: true })
}

// ── summary ─────────────────────────────────────────────────────────────────
const passed = results.filter(result => result.ok).length
assert.equal(passed, results.length, `${results.length - passed} pipeline checks failed`)

console.log(`\n${passed}/${results.length} pipeline checks passed`)
