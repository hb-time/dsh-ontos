// End-to-end journey: drive one pipeline only through PM verbs (no UI), the
// way an operator/agent would: goals and contracts, assignments, advancing,
// providing information through the pipe, validation verdicts, artifacts and
// termination + read-only archive. Every step goes through hub.invoke so the
// provider bus, policy gates and envelope shapes are exercised together.
import assert from 'node:assert/strict'

import { makeUri, meta } from '../packages/core/src/core.js'
import { PmHub } from '../packages/core/src/runtime.js'
import { createPipelineProviders } from '../packages/host/src/providers/pipeline.js'

const results = []
function check(id, condition, detail = '') {
  results.push({ id, ok: Boolean(condition), detail })
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${id}${detail ? `  — ${detail}` : ''}`)
}

function asRecordLike(value) {
  return value !== null && typeof value === 'object' && Array.isArray(value) === false ? value : undefined
}

function fakeCtx(services = {}) {
  return { services, get(name) { return services[name] } }
}

function sessionMatter(id, status = {}) {
  return {
    uri: makeUri('session', id), kind: 'dsh/session', id, label: status.title ?? id,
    tags: ['dsh', 'session', 'live'], traits: ['Describable'], spec: {},
    status: { live: true, ...status }, meta: meta('dsh-sessions', { version: 2 }),
    relations: [{ role: 'belongs_to', uri: 'pm://dsh/hub/self' }],
  }
}

function agentMatter(sessionId, status = {}) {
  return {
    uri: makeUri('agent', sessionId), kind: 'dsh/agent', id: sessionId, label: `agent ${sessionId}`,
    tags: ['dsh', 'agent'], traits: ['Describable', 'Lifecycle'], spec: {},
    status: {
      session: sessionId, state: status.state ?? 'idle', lane: status.lane ?? 'IDLE',
      title: status.title, origin: status.origin, parentSession: status.parentSession, pending: [],
    },
    meta: meta('dsh-agents', { version: 1, lifecycle: 'ready' }),
    relations: [{ role: 'belongs_to', uri: 'pm://dsh/hub/self' }],
  }
}

const injected = []
const agents = {
  get(id) {
    if (id !== 'root' && id !== 'sub') return undefined
    return { id, inject(message) { injected.push({ sessionId: id, message }) } }
  },
  list() { return ['root', 'sub'].map(id => this.get(id)) },
}

const prompts = []
const controller = {
  async prompt(request, signal) {
    prompts.push({ ...request, hasSignal: signal !== undefined })
    return { sessionId: request.sessionId, mode: request.mode }
  },
}

const ctx = fakeCtx({ agents, sessionController: controller })
const hub = new PmHub(ctx)
for (const matter of [
  sessionMatter('root', { title: 'Root task' }),
  agentMatter('root'),
  sessionMatter('sub', { title: 'Sub task', origin: 'subagent', parentSession: 'root' }),
  agentMatter('sub', { lane: 'RUN', origin: 'subagent', parentSession: 'root' }),
]) hub.store.upsert(matter)
const created = createPipelineProviders(ctx)
for (const provider of created.providers) hub.registerProvider(provider)

await hub.sync({}, { force: true })
const pipelineUri = makeUri('pipeline', 'root')
const pipeUri = makeUri('pipe', 'root')
const stageUri = stage => makeUri('stage', `root:${stage}`)
const invoke = (uri, action, args = {}, exec = { actor: 'ai' }) => hub.invoke(uri, action, args, exec)
const statusOf = async () => (await hub.get(pipelineUri)).data.status

// J01: the pipeline and its five stage objects are addressable.
{
  const pipelines = await hub.list({ kind: 'dsh/pipeline', view: 'full' })
  const stages = await hub.list({ kind: 'dsh/stage', view: 'full' })
  const rootStages = stages.data.items.filter(matter => matter.status.rootSessionId === 'root')
  check('J01', pipelines.ok === true && stages.ok === true
    && rootStages.map(matter => matter.status.stage).sort().join(',') === 'EXECUTE,HUMAN,ORCHESTRATE,TOOLS,VALIDATE'
    && rootStages.every(matter => matter.uri.startsWith('pm://dsh/stage/')),
    JSON.stringify({ total: pipelines.data?.total, stages: rootStages.map(matter => matter.status.stage) }))
}

// J02: the orchestrator writes the goal; the executor contract is addressable
// through the stage object.
{
  const goal = await invoke(pipelineUri, 'set_goal', { text: 'ship module A' })
  const assigned = await invoke(stageUri('EXECUTE'), 'assign', { sessionId: 'sub' })
  const contract = await invoke(stageUri('EXECUTE'), 'set_contract', {
    output: 'module A', acceptance: 'tests green',
  })
  const validateAssigned = await invoke(stageUri('VALIDATE'), 'assign', { sessionId: 'sub', allowSelfReview: true })
  check('J02', goal.ok === true && assigned.ok === true
    && assigned.data.stage === 'EXECUTE' && assigned.data.sessions.includes('sub')
    && contract.ok === true && contract.data.contract.acceptance === 'tests green'
    && validateAssigned.ok === true,
    JSON.stringify({ goal: goal.data?.goal, assigned: assigned.data?.sessions, contract: contract.data?.contract }))
}

// J03: advancing the stage prompts its member and injects the contract.
{
  const advanced = await invoke(stageUri('EXECUTE'), 'advance', {}, { actor: 'human' })
  const prompt = prompts.at(-1)
  check('J03', advanced.ok === true && advanced.data.stage === 'EXECUTE'
    && prompts.length === 1 && prompt.sessionId === 'sub' && prompt.mode === 'queue'
    && /\[stage contract\]/.test(prompt.content[0].text)
    && /module A/.test(prompt.content[0].text)
    && /tests green/.test(prompt.content[0].text),
    JSON.stringify({ advanced: advanced.data?.advanced, prompt: prompt?.content?.[0]?.text?.slice(0, 120) }))
}

// J04: "provide information" is a pipe message whose sender is the stage
// object; deliver:true injects it into the target stage without waking it.
{
  const provided = await invoke(stageUri('EXECUTE'), 'provide', {
    to: 'ORCHESTRATE', text: 'module A is ready', deliver: true,
  })
  const pipe = (await hub.get(pipeUri)).data.status
  check('J04', provided.ok === true
    && provided.data.message.from === 'EXECUTE' && provided.data.message.to === 'ORCHESTRATE'
    && provided.data.message.delivered === true
    && pipe.messages.at(-1).text === 'module A is ready'
    && injected.length === 1 && /module A is ready/.test(injected[0].message.content[0].text),
    JSON.stringify({ message: provided.data?.message, pipe: pipe.messages.length, injected: injected.length }))
}

// J05: a validator send-back routes the pipe to EXECUTE and nudges it in the
// same call; the round is recorded.
{
  const sentBack = await invoke(stageUri('VALIDATE'), 'verdict', {
    verdict: 'send_back', note: 'fix module B', advance: true,
  })
  const status = await statusOf()
  const pipe = (await hub.get(pipeUri)).data.status
  check('J05', sentBack.ok === true
    && status.validation.verdict === 'send_back' && status.validation.round === 1
    && pipe.messages.at(-1).from === 'VALIDATE' && pipe.messages.at(-1).to === 'EXECUTE'
    && /fix module B/.test(prompts.at(-1).content[0].text),
    JSON.stringify({ validation: status.validation, nudge: prompts.at(-1)?.content?.[0]?.text?.slice(0, 60) }))
}

// J06: the human stage drafts, revises and commits an artifact (commit is
// humanOnly; the pipeline records the version chain).
{
  const drafted = await invoke(pipelineUri, 'draft_artifact', { title: 'Design', content: 'v1' })
  const artifactUri = makeUri('artifact', `root:${drafted.data.artifact.id}`)
  const written = await invoke(artifactUri, 'write', { content: 'v2 ready' })
  const committed = await invoke(artifactUri, 'commit', {}, { actor: 'local-operator', humanVerified: true })
  const artifact = (await hub.get(artifactUri)).data.status
  check('J06', drafted.ok === true && written.ok === true
    && committed.ok === true && committed.data.state === 'committed'
    && artifact.state === 'committed' && artifact.committedBy === 'human'
    && artifact.version === 2 && artifact.history.length === 3
    && artifact.history[0].version === 1 && artifact.history[0].state === 'draft'
    && artifact.history[1].version === 2 && artifact.history[1].state === 'draft'
    && artifact.history.at(-1).state === 'committed' && artifact.history.at(-1).version === 2,
    JSON.stringify({ state: artifact?.state, version: artifact?.version, history: artifact?.history?.length }))
}

// J07: a pass verdict closes the loop with a delivered HUMAN message and the
// pipeline health/last-activity fields agree.
{
  const passed = await invoke(stageUri('VALIDATE'), 'verdict', { verdict: 'pass' })
  const status = await statusOf()
  check('J07', passed.ok === true && status.validation.verdict === 'pass'
    && passed.data.message.to === 'HUMAN' && passed.data.message.delivered === true
    && status.health.state === 'ok'
    && Number.isFinite(status.lastAdvancedAt) && Number.isFinite(status.lastMessageAt),
    JSON.stringify({ health: status.health, lastAdvancedAt: status.lastAdvancedAt, lastMessageAt: status.lastMessageAt }))
}

// J08: terminating closes writes while reads and the pipe audit stay available.
{
  const terminated = await invoke(pipelineUri, 'terminate', { reason: 'shipped' })
  const status = await statusOf()
  const readOnlyGoal = await invoke(pipelineUri, 'set_goal', { text: 'new goal' })
  const readOnlyAssign = await invoke(stageUri('EXECUTE'), 'assign', { sessionId: 'root' })
  const audit = await invoke(pipeUri, 'send', { from: 'HUMAN', to: 'EXECUTE', text: 'archived note' })
  const artifact = await hub.list({ kind: 'dsh/artifact', view: 'full' })
  check('J08', terminated.ok === true && status.terminated === true
    && status.health.state === 'terminated'
    && readOnlyGoal.ok === false && readOnlyGoal.code === 'CONFLICT'
    && readOnlyAssign.ok === false && readOnlyAssign.code === 'CONFLICT'
    && audit.ok === true && artifact.data.total === 1,
    JSON.stringify({ terminated: status.terminated, goal: readOnlyGoal.code, assign: readOnlyAssign.code, artifacts: artifact.data?.total }))
}

// J09: stage objects reflect the archive state and stay enumerable.
{
  const execute = (await hub.get(stageUri('EXECUTE'))).data.status
  const stages = await hub.list({ kind: 'dsh/stage', view: 'full' })
  check('J09', execute.pipelineTerminated === true && execute.assignable === true
    && stages.data.items.filter(matter => matter.status.rootSessionId === 'root').length === 5,
    JSON.stringify({ terminated: execute.pipelineTerminated, stages: stages.data?.total }))
}

// J10: the addressable stage objects and the pipeline snapshot never drift:
// same state for all five stages, same member count for assignable stages.
{
  const pipelineStatus = (await hub.get(pipelineUri)).data.status
  const stageItems = (await hub.list({ kind: 'dsh/stage', view: 'full' })).data.items
    .filter(matter => matter.status.rootSessionId === 'root')
  const drift = stageItems.map(matter => {
    const meta = asRecordLike(pipelineStatus.stages[matter.status.stage])
    const accept = matter.status.assignable
    return {
      stage: matter.status.stage,
      state: matter.status.state,
      metaState: meta?.state,
      count: matter.status.count,
      metaCount: Array.isArray(meta?.sessions) ? meta.sessions.length : 0,
      ok: matter.status.state === meta?.state
        && (accept === false || matter.status.count === (Array.isArray(meta?.sessions) ? meta.sessions.length : 0)),
    }
  })
  check('J10', stageItems.length === 5 && drift.every(entry => entry.ok),
    JSON.stringify(drift))
}

created.dispose()
const failed = results.filter(result => result.ok !== true)
console.log(failed.length === 0 ? 'ALL JOURNEY CHECKS PASSED' : `${failed.length} FAILED: ${failed.map(result => result.id).join(', ')}`)
assert.equal(failed.length, 0)
