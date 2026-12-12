// Offline tests for multi-agent run management: the IDLE/RUN/APPROVE lane
// state, the pending-decision tracker, and the `dsh/approval` Matter provider.
import assert from 'node:assert/strict'

import { PmHub } from '../packages/core/src/runtime.js'
import { createApprovalTracker, intentAnswer, validateAnswers } from '../packages/host/src/approvals.js'
import { approvalsProvider } from '../packages/host/src/providers/approvals.js'
import { agentsProvider, laneStateOf } from '../packages/host/src/providers/agents.js'
import { composePromptText, formatMention } from '../packages/host/src/providers/sessions.js'

const results = []
function check(id, condition, detail = '') {
  results.push({ id, ok: Boolean(condition), detail })
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${id}${detail ? `  — ${detail}` : ''}`)
}

function fakeCtx() {
  const listeners = new Map()
  return {
    listeners,
    on(name, listener, options) {
      const prepend = options === true || (options !== null && typeof options === 'object' && options.prepend === true)
      const list = listeners.get(name) ?? []
      if (prepend) list.unshift(listener)
      else list.push(listener)
      listeners.set(name, list)
      return () => {
        const index = list.indexOf(listener)
        if (index >= 0) list.splice(index, 1)
        if (list.length === 0) listeners.delete(name)
      }
    },
    // Waterfall dispatch: listeners run outermost-first, each receiving the
    // inner `next`; the caller-supplied `next` is the innermost fallback.
    dispatch(name, ...args) {
      const fallback = args.pop()
      const list = [...(listeners.get(name) ?? [])]
      const run = index => index >= list.length ? fallback() : list[index](...args, () => run(index + 1))
      return run(0)
    },
  }
}

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function fakeAgent(id, status, overrides = {}) {
  return {
    id,
    status,
    session: { id, seq: 7, header: { cwd: '/work', origin: overrides.origin, parentSession: overrides.parentSession, delegationDepth: overrides.delegationDepth } },
    model: { current: () => ({ provider: 'p', model: 'm' }) },
    inbox: { nextTurn: overrides.nextTurn ?? [], nextStep: overrides.nextStep ?? [] },
    inject() {},
    cancel() { this.cancelled = true },
  }
}

const toolRequest = (id = 's1', extra = {}) => ({
  agent: { id, session: { id } },
  toolName: 'bash',
  callId: 'call-1',
  reason: 'needs danger-full-access',
  ...extra,
})

const questionRequest = (id = 's1', extra = {}) => ({
  agent: { id, session: { id } },
  questions: [{
    id: 'q1',
    question: 'Which approach?',
    header: 'Approach',
    options: [{ label: 'A', description: 'first' }, { label: 'B' }],
  }],
  ...extra,
})

// ── lane state ──────────────────────────────────────────────────────────────
check('L01', laneStateOf('idle', 0) === 'IDLE' && laneStateOf('running', 0) === 'RUN'
  && laneStateOf('running', 1) === 'APPROVE' && laneStateOf('idle', 2) === 'APPROVE',
  'IDLE / RUN / APPROVE derive from agent status and pending decisions')

// ── tracker: tool approvals ─────────────────────────────────────────────────
{
  const ctx = fakeCtx()
  const tracker = createApprovalTracker(ctx)
  const downstream = deferred()
  let nextCalls = 0
  const race = ctx.dispatch('approval/request', toolRequest(), () => { nextCalls += 1; return downstream.promise })
  const pending = tracker.list()
  check('L02', pending.length === 1 && pending[0].state === 'pending' && pending[0].kind === 'tool'
    && pending[0].session === 's1' && pending[0].toolName === 'bash' && pending[0].callId === 'call-1'
    && pending[0].reason === 'needs danger-full-access' && nextCalls === 1,
    JSON.stringify({ nextCalls, id: pending[0]?.id }))
  check('L02b', tracker.pendingFor('s1').length === 1 && tracker.pendingFor('other').length === 0
    && tracker.stats().pending === 1 && tracker.stats().byKind.tool === 1, JSON.stringify(tracker.stats()))

{
  // The Web application's forwarded waterfall bridge answers from the browser
  // and stops the chain without calling next() once it settles. It registers
  // before this plugin, so without `prepend` the tracker listener would never
  // run and the APPROVE lane would stay empty while a decision is pending.
  const ctx = fakeCtx()
  let bridgeResolve
  const bridged = new Promise(resolve => { bridgeResolve = resolve })
  let bridgeCalls = 0
  ctx.on('approval/request', () => { bridgeCalls += 1; return bridged })
  const tracker = createApprovalTracker(ctx)
  const race = ctx.dispatch('approval/request', toolRequest('s-bridge'), () => { throw new Error('fallback must not run') })
  const pending = tracker.pendingFor('s-bridge')
  check('L02c', bridgeCalls === 1 && pending.length === 1 && pending[0].state === 'pending',
    `bridgeCalls=${bridgeCalls} pending=${pending.length}`)
  const decided = tracker.reject(pending[0].id)
  const outcome = await race
  check('L02d', decided.ok === true && outcome === 'rejected'
    && tracker.get(pending[0].id).state === 'rejected' && tracker.get(pending[0].id).decidedBy === 'pm',
    `outcome=${outcome} state=${tracker.get(pending[0].id)?.state}`)
  bridgeResolve('unavailable')
}

  const invalid = tracker.decide(pending[0].id, 'maybe')
  check('L03', invalid.ok === false && invalid.reason === 'invalid' && tracker.get(pending[0].id).state === 'pending',
    'an unknown outcome is refused and leaves the request pending')

  const decided = tracker.approve(pending[0].id)
  const outcome = await race
  const settled = tracker.get(pending[0].id)
  check('L04', decided.ok === true && outcome === 'allowed-once' && settled.state === 'allowed'
    && settled.decidedBy === 'pm' && tracker.list().length === 1 && tracker.stats().pending === 0,
    JSON.stringify({ outcome, state: settled.state, decidedBy: settled.decidedBy }))
  check('L04b', tracker.approve(pending[0].id).ok === false && tracker.decide(pending[0].id, 'rejected').reason === 'not-pending',
    'a decided request cannot be decided again')
  downstream.resolve('rejected')
  await new Promise(resolve => setTimeout(resolve, 0))
  check('L04c', tracker.get(pending[0].id).state === 'allowed' && tracker.get(pending[0].id).decidedBy === 'pm',
    'the other surface keeps its request; its late answer does not change the record')
}

{
  const ctx = fakeCtx()
  const tracker = createApprovalTracker(ctx)
  const downstream = deferred()
  const race = ctx.dispatch('approval/request', toolRequest('s2'), () => downstream.promise)
  const id = tracker.list()[0].id
  downstream.resolve('rejected')
  const outcome = await race
  const settled = tracker.get(id)
  check('L05', outcome === 'rejected' && settled.state === 'rejected' && settled.decidedBy === 'answerer',
    'the conversation card wins the race when it answers first')
  check('L05b', tracker.reject(id).ok === false, 'a late panel decision is refused')
}

{
  const ctx = fakeCtx()
  const tracker = createApprovalTracker(ctx)
  const controller = new AbortController()
  const downstream = deferred()
  const race = ctx.dispatch('approval/request', toolRequest('s3', { signal: controller.signal }), () => downstream.promise)
  const id = tracker.list()[0].id
  controller.abort()
  const settled = tracker.get(id)
  check('L06', settled.state === 'cancelled' && settled.decidedBy === 'cancelled' && tracker.pendingFor('s3').length === 0,
    'withdrawal cancels the lane request at once')
  downstream.resolve('unavailable')
  await race
  check('L06b', tracker.get(id).state === 'cancelled', 'the withdrawn state is final')
}

{
  const ctx = fakeCtx()
  const tracker = createApprovalTracker(ctx)
  const downstream = deferred()
  const race = ctx.dispatch('approval/request', toolRequest('s4'), () => downstream.promise)
  const rejected = tracker.reject(tracker.list()[0].id)
  const outcome = await race
  check('L07', rejected.ok === true && outcome === 'rejected' && tracker.get(tracker.list()[0].id).state === 'rejected',
    'reject refuses the tool call')
}

// ── tracker: questions ──────────────────────────────────────────────────────
{
  const ctx = fakeCtx()
  const tracker = createApprovalTracker(ctx)
  const downstream = deferred()
  const race = ctx.dispatch('user-questions/request', questionRequest('s5', { wait: { callId: 'call-q', timed: true } }), () => downstream.promise)
  const entry = tracker.list()[0]
  check('L08', entry.kind === 'question' && entry.callId === 'call-q' && entry.timed === true
    && entry.questions.length === 1 && entry.questions[0].options.length === 2, JSON.stringify(entry.questions[0]))
  check('L08b', tracker.approve(entry.id).ok === false && tracker.reject(entry.id).ok === false,
    'a plain question has no approve/reject shortcut')
  const unknown = tracker.answer(entry.id, { answers: [{ id: 'q1', selected: ['Z'] }] })
  const missing = tracker.answer(entry.id, { answers: [{ id: 'q2', selected: ['A'] }] })
  const multi = tracker.answer(entry.id, { answers: [{ id: 'q1', selected: ['A', 'B'] }] })
  check('L09', unknown.reason === 'invalid' && /not an offered option/.test(unknown.message)
    && missing.reason === 'invalid' && multi.reason === 'invalid' && tracker.get(entry.id).state === 'pending',
    [unknown.message, missing.message, multi.message].join(' | '))
  const answered = tracker.answer(entry.id, { answers: [{ id: 'q1', selected: ['B'], custom: 'because' }] })
  const outcome = await race
  check('L10', answered.ok === true && outcome.answers[0].selected[0] === 'B' && outcome.answers[0].custom === 'because'
    && tracker.get(entry.id).state === 'answered' && tracker.get(entry.id).decidedBy === 'pm',
    JSON.stringify(outcome))
}

{
  const ctx = fakeCtx()
  const tracker = createApprovalTracker(ctx)
  const downstream = deferred()
  const race = ctx.dispatch('user-questions/request', {
    agent: { id: 's6', session: { id: 's6' } },
    questions: [{
      id: 'plan',
      question: 'Approve this plan?',
      detail: '# Plan\n- step',
      options: [{ label: 'Approve' }, { label: 'Keep planning' }],
      intent: { kind: 'plan-review', approve: 'Approve' },
    }],
  }, () => downstream.promise)
  const entry = tracker.list()[0]
  const approved = tracker.approve(entry.id)
  const outcome = await race
  check('L11', approved.ok === true && outcome.answers[0].selected[0] === 'Approve'
    && entry.questions[0].intent.kind === 'plan-review' && entry.questions[0].detail.includes('# Plan'),
    JSON.stringify(outcome))

  const second = ctx.dispatch('user-questions/request', {
    agent: { id: 's6', session: { id: 's6' } },
    questions: [{
      id: 'perm',
      question: 'Allow?',
      detail: 'scope',
      options: [{ label: 'Allow' }, { label: 'Deny' }, { label: 'Always' }],
      intent: { kind: 'approval', approve: 'Allow', reject: 'Deny', always: 'Always' },
    }],
  }, () => deferred().promise)
  const denied = tracker.reject(tracker.list().find(item => item.state === 'pending').id)
  const deniedOutcome = await second
  check('L11b', denied.ok === true && deniedOutcome.answers[0].selected[0] === 'Deny', JSON.stringify(deniedOutcome))
}

{
  const ctx = fakeCtx()
  const tracker = createApprovalTracker(ctx)
  let nextCalls = 0
  const passthrough = await ctx.dispatch('user-questions/request', { questions: [{ id: 'q', question: '?' }] }, () => { nextCalls += 1; return 'downstream' })
  check('L12', passthrough === 'downstream' && nextCalls === 1 && tracker.list().length === 0,
    'an agentless request is only delegated')
  const failing = ctx.dispatch('approval/request', toolRequest('s7'), () => { throw new Error('no answerer') })
  await failing.then(() => { check('L12b', false, 'a throwing answerer rejects') }, () => {})
  check('L12b', tracker.list()[0]?.state === 'unavailable' && tracker.list()[0]?.decidedBy === 'answerer',
    'a failing answerer leaves an unavailable record, never a pending lane')
}

{
  const ctx = fakeCtx()
  const tracker = createApprovalTracker(ctx)
  ctx.dispatch('approval/request', toolRequest('s8'), () => deferred().promise)
  tracker.dispose()
  check('L13', ctx.listeners.size === 0 && tracker.list().length === 0 && tracker.stats().pending === 0,
    'dispose removes both listeners and every pending request')
}

check('L14', validateAnswers([{ id: 'q', options: [], multiSelect: true }], { answers: [{ id: 'q', selected: [] }] }) === undefined
  && validateAnswers([{ id: 'q', options: [{ label: 'A' }] }], { answers: [{ id: 'q', selected: ['A'] }, { id: 'q', selected: [] }] }) !== undefined
  && validateAnswers([], null) !== undefined,
  'batch validation: shape, duplicates, offered labels')
check('L14b', intentAnswer([{ id: 'q', options: [{ label: 'A' }], intent: { kind: 'plan-review', approve: 'A' } }], 'reject').error !== undefined
  && intentAnswer([{ id: 'q', options: [{ label: 'A' }], intent: { kind: 'plan-review', approve: 'Z' } }], 'approve').error !== undefined
  && intentAnswer([{ id: 'q', options: [{ label: 'A' }, { label: 'B' }], intent: { kind: 'plan-review', approve: 'A' } }], 'reject').answers[0].selected[0] === 'B',
  'intent answers only use labels the asker offered')

// ── provider + policy ───────────────────────────────────────────────────────
{
  const ctx = fakeCtx()
  const tracker = createApprovalTracker(ctx)
  const provider = approvalsProvider({}, tracker)
  const downstream = deferred()
  const race = ctx.dispatch('approval/request', toolRequest('s9'), () => downstream.promise)
  const listed = provider.list()
  const matter = listed[0]
  check('L15', matter.uri.startsWith('pm://dsh/approval/') && matter.kind === 'dsh/approval' && matter.meta.lifecycle === 'busy'
    && matter.relations[0].uri === 'pm://dsh/agent/s9' && matter.status.state === 'pending' && matter.status.toolName === 'bash',
    matter.uri)
  const described = await provider.describe({}, matter.id, matter)
  check('L16', described.actions.approve.humanOnly === true && described.actions.approve.risk === 'R2'
    && described.actions.answer.humanOnly === true && described.lifecycle.states.includes('busy'),
    JSON.stringify(Object.keys(described.actions)))
  check('L16b', provider.get({}, matter.id)?.id === matter.id && provider.get({}, 'nope') === undefined, 'get by id')

  const hub = new PmHub({ get: () => undefined, effect: () => () => {} })
  hub.registerProvider(provider)
  const deniedAi = await hub.invoke(matter.uri, 'approve', {}, { actor: 'ai' })
  const deniedTicket = await hub.invoke(matter.uri, 'approve', {}, { actor: 'ai', approval: 'ticket-1', dryRun: true })
  const deniedAuto = await hub.invoke(matter.uri, 'reject', {}, { actor: 'automation' })
  // A caller-supplied actor string is not authority: the agent tool can name
  // `human` but it carries no human surface attestation.
  const spoofed = await hub.invoke(matter.uri, 'approve', {}, { actor: 'human' })
  const spoofedLocal = await hub.invoke(matter.uri, 'approve', {}, { actor: 'local-operator' })
  check('L17', deniedAi.ok === false && deniedAi.code === 'PERMISSION_DENIED' && deniedAi.details?.humanOnly === true
    && deniedTicket.code === 'PERMISSION_DENIED' && deniedAuto.code === 'PERMISSION_DENIED'
    && spoofed.code === 'PERMISSION_DENIED' && spoofedLocal.code === 'PERMISSION_DENIED'
    && tracker.get(matter.id).state === 'pending',
    `${deniedAi.code}/${deniedTicket.code}/${deniedAuto.code}/${spoofed.code}/${spoofedLocal.code}`)
  const allowed = await hub.invoke(matter.uri, 'approve', {}, { actor: 'human', humanVerified: true })
  const outcome = await race
  check('L18', allowed.ok === true && outcome === 'allowed-once', JSON.stringify({ code: allowed.code, outcome }))
  await hub.sync({}, { force: true })
  const after = await hub.get(matter.uri)
  check('L19', after.ok === true && after.data.status.state === 'allowed' && after.data.meta.lifecycle === 'ready',
    JSON.stringify(after.data?.status))
  const settledList = provider.list()
  check('L19b', settledList.length === 1 && settledList[0].id === matter.id
    && settledList[0].meta.lifecycle === 'ready' && settledList[0].status.decidedBy === 'pm',
    'a settled request stays readable in the bounded history as a ready object')
  const again = await hub.invoke(matter.uri, 'reject', {}, { actor: 'human' })
  check('L20', again.ok === false && again.code === 'PRECONDITION_FAILED', `${again.code}: ${again.message}`)
  const unknown = await hub.invoke('pm://dsh/approval/apr-missing', 'approve', {}, { actor: 'human' })
  check('L20b', unknown.ok === false && unknown.code === 'NOT_FOUND', unknown.code)
}

// ── agent lanes ─────────────────────────────────────────────────────────────
{
  const ctx = fakeCtx()
  const tracker = createApprovalTracker(ctx)
  const idle = fakeAgent('a-idle', 'idle')
  const running = fakeAgent('a-run', 'running', { nextTurn: [{ id: 1 }], nextStep: [{ id: 2 }, { id: 3 }], origin: 'subagent', parentSession: 'root', delegationDepth: 1 })
  const waiting = fakeAgent('a-wait', 'running')
  const agents = { list: () => [idle, running, waiting], get: id => [idle, running, waiting].find(agent => agent.id === id) }
  const projections = { stateOf: (session, key) => (key === 'title' ? `title ${session.id}` : undefined) }
  const provider = agentsProvider({ get: name => (name === 'agents' ? agents : name === 'sessionProjections' ? projections : undefined) }, { approvals: tracker })
  ctx.dispatch('approval/request', toolRequest('a-wait'), () => deferred().promise)

  const lanes = provider.list()
  const byId = Object.fromEntries(lanes.map(matter => [matter.id, matter]))
  check('L21', byId['a-idle'].status.lane === 'IDLE' && byId['a-run'].status.lane === 'RUN' && byId['a-wait'].status.lane === 'APPROVE',
    lanes.map(matter => `${matter.id}:${matter.status.lane}`).join(','))
  check('L22', byId['a-wait'].status.pending.length === 1 && byId['a-wait'].status.pending[0].toolName === 'bash'
    && byId['a-run'].status.pending.length === 0 && byId['a-wait'].meta.lifecycle === 'busy',
    JSON.stringify(byId['a-wait'].status.pending.map(entry => entry.id)))
  check('L23', byId['a-run'].status.title === 'title a-run' && byId['a-run'].status.model === 'p/m'
    && byId['a-run'].status.queue.nextTurn === 1 && byId['a-run'].status.queue.nextStep === 2
    && byId['a-run'].status.origin === 'subagent' && byId['a-run'].status.parentSession === 'root'
    && byId['a-run'].status.delegationDepth === 1 && byId['a-run'].tags.includes('RUN'),
    JSON.stringify(byId['a-run'].status.queue))
  const described = await provider.describe({}, 'a-run', byId['a-run'])
  check('L24', described.lane.states.map(state => state.state).join(',') === 'IDLE,RUN,APPROVE', 'describe documents the lane states')

  const pendingId = byId['a-wait'].status.pending[0].id
  tracker.approve(pendingId)
  await new Promise(resolve => setTimeout(resolve, 0))
  check('L25', provider.get({}, 'a-wait').status.lane === 'RUN' && provider.get({}, 'a-wait').status.pending.length === 0,
    'APPROVE returns to RUN once the decision is made')

  const cancelled = await provider.actions.cancel({}, provider.get({}, 'a-run'), { reason: 'lane stop' })
  check('L26', cancelled.ok === true && running.cancelled === true, 'a RUN lane can be cancelled')
  const bare = agentsProvider({ get: () => undefined })
  check('L26b', bare === undefined, 'no agents service, no provider')
}

// ── mentions (DSH's own @file / @session grammar) ───────────────────────────
{
  check('M01', formatMention({ kind: 'file', path: 'src/a.js' }) === '@src/a.js'
    && formatMention({ kind: 'file', path: 'src/my notes.md' }) === '@"src/my notes.md"'
    && formatMention({ kind: 'file', path: 'docs/design/' }) === '@docs/design/'
    && formatMention({ kind: 'file', path: 'a"b' }) === undefined
    && formatMention({ kind: 'file', path: 'ok\u0001' }) === undefined
    && formatMention({ kind: 'file' }) === undefined,
    'file mentions follow @path / @"path with spaces" and reject unsafe text')
  const uri = formatMention({ kind: 'session', id: 'session-abc', label: 'Earlier [run]' })
  const match = /^@\[(.*)\]\(dsh-session:([A-Za-z0-9_-]+)\)$/u.exec(uri ?? '')
  const decoded = match === null ? undefined : JSON.parse(Buffer.from(match[2], 'base64url').toString('utf8'))
  // Markdown link labels only need `]` and `\` escaped, matching the host's own encoder.
  check('M02', match !== null && decoded === 'session-abc' && match[1] === 'Earlier [run\\]',
    String(uri))
  check('M02b', formatMention({ kind: 'session', sessionId: 'session-x' })?.endsWith(')') === true
    && formatMention({ kind: 'session' }) === undefined && formatMention({ kind: 'other' }) === undefined
    && formatMention(null) === undefined && formatMention('nope') === undefined,
    'session mentions need an id and fall back to the id as label')
  check('M03', composePromptText('Compare with', [
    { kind: 'session', id: 's-1', label: 'run' },
    { kind: 'file', path: 'src/a.js' },
    { kind: 'bogus' },
  ]) === `Compare with ${formatMention({ kind: 'session', id: 's-1', label: 'run' })} @src/a.js`
    && composePromptText('', [{ kind: 'file', path: 'a' }]) === '@a'
    && composePromptText('  ', []) === '',
    'prompt text composes mentions and drops malformed ones')
  check('M03b', composePromptText('x', undefined) === 'x' && composePromptText(undefined, [{ kind: 'file', path: 'a' }]) === '@a',
    'mentions work with or without surrounding text')
}

// ── archived sessions never form a lane ─────────────────────────────────────
{
  const ctx = fakeCtx()
  ctx.get = name => (name === 'agents' ? agents : name === 'workspaceRegistry' ? workspace : undefined)
  const idle = fakeAgent('a-idle', 'idle')
  const archivedAgent = fakeAgent('a-arch', 'idle')
  const agents = { list: () => [idle, archivedAgent], get: id => (id === 'a-arch' ? archivedAgent : idle) }
  const workspace = { archivedSessionIds: ['a-arch'] }
  const provider = agentsProvider(ctx)
  const lanes = provider.list()
  const byId = Object.fromEntries(lanes.map(matter => [matter.id, matter]))
  check('A01', byId['a-arch'].status.archived === true && byId['a-idle'].status.archived === false,
    JSON.stringify({ arch: byId['a-arch'].status.archived, idle: byId['a-idle'].status.archived }))
  check('A01b', byId['a-arch'].meta.lifecycle === 'retired' && byId['a-idle'].meta.lifecycle === 'ready',
    `${byId['a-arch'].meta.lifecycle}/${byId['a-idle'].meta.lifecycle}`)
  check('A02', provider.archivedSessionIds().join(',') === 'a-arch', provider.archivedSessionIds().join(','))
  const bareCtx = fakeCtx()
  bareCtx.get = name => (name === 'agents' ? agents : undefined)
  const noWorkspace = agentsProvider(bareCtx)
  check('A02b', noWorkspace.list()[0].status.archived === false && noWorkspace.archivedSessionIds().length === 0,
    'a host without the workspace registry reports nothing archived')
}

// ── summary ─────────────────────────────────────────────────────────────────
const passed = results.filter(result => result.ok).length
assert.equal(passed, results.length, `${results.length - passed} lane checks failed`)
console.log(`\n${passed}/${results.length} lane checks passed`)
