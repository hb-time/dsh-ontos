// Offline tests for the workspace-level parallel task board:
// `dsh/workspace_board`, `dsh/task_card` and `dsh/task_edge`.
//
// No network. Git tests run against throwaway repositories under the OS temp
// directory; session/pipeline services are synchronous fakes that seed the same
// Matter shapes the Host providers reconcile.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { makeUri, meta } from '@ontos/core/core.js'
import { PmHub } from '@ontos/core/runtime.js'
import { createPipelineProviders } from '../packages/host/src/providers/pipeline.js'
import { createBoardProviders, criticalPath, dagMetrics, orchestratorRoute } from '../packages/host/src/providers/board.js'

const results = []
function check(id, condition, detail = '') {
  results.push({ id, ok: Boolean(condition), detail })
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${id}${detail ? `  — ${detail}` : ''}`)
}

const HUMAN = { actor: 'human', humanVerified: true }
const AI = { actor: 'ai' }
const SYSTEM = { actor: 'system' }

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
    },
    meta: meta('dsh-agents', { version: 1, lifecycle: status.lane === 'RUN' ? 'busy' : 'ready' }),
    relations: [{ role: 'belongs_to', uri: 'pm://dsh/hub/self' }],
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

function promptTextOf(request) {
  if (request === undefined || request === null) return ''
  if (typeof request.text === 'string') return request.text
  if (Array.isArray(request.content)) {
    return request.content.map(part => (typeof part === 'string' ? part : String(part?.text ?? ''))).join('\n')
  }
  return ''
}

function assistantEvent({ inputTokens = 0, outputTokens = 0, totalTokens, source } = {}) {
  const usage = { inputTokens, outputTokens }
  if (totalTokens !== undefined) usage.totalTokens = totalTokens
  return {
    type: 'assistant/message',
    data: {
      usage,
      ...(source === undefined ? {} : { message: { source } }),
    },
  }
}

// ── git helpers (throwaway repos only) ──────────────────────────────────────

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'PM Board Test',
  GIT_AUTHOR_EMAIL: 'pm-board@test.local',
  GIT_COMMITTER_NAME: 'PM Board Test',
  GIT_COMMITTER_EMAIL: 'pm-board@test.local',
  GIT_CONFIG_NOSYSTEM: '1',
}

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: GIT_ENV, stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

function gitTry(cwd, args) {
  try { return { ok: true, stdout: git(cwd, args), stderr: '' } }
  catch (error) { return { ok: false, stdout: String(error.stdout ?? '').trim(), stderr: String(error.stderr ?? error.message ?? error).trim() } }
}

function makeRepo(dir) {
  mkdirSync(dir, { recursive: true })
  git(dir, ['init', '-b', 'main'])
  git(dir, ['config', 'user.email', 'pm-board@test.local'])
  git(dir, ['config', 'user.name', 'PM Board Test'])
  writeFileSync(join(dir, 'README.md'), '# demo\n')
  git(dir, ['add', '.'])
  git(dir, ['commit', '-m', 'init'])
  return dir
}

function commitFile(repoDir, name, content, message = `change ${name}`) {
  writeFileSync(join(repoDir, name), content)
  git(repoDir, ['add', name])
  git(repoDir, ['commit', '-m', message])
}

// ── harness ─────────────────────────────────────────────────────────────────

const tempRoots = []
function tempRoot(prefix = 'pm-board-') {
  const root = mkdtempSync(join(tmpdir(), prefix))
  tempRoots.push(root)
  return root
}

/**
 * Build a hub with the pipeline + board providers and synchronous fakes for
 * the Host services the board drives (workspace registry, session controller,
 * agents, sessions event feed).
 */
function createHarness({ repoPath, workspaceId = 'ws-1', workspaceTitle = 'Demo Workspace', boardOptions = {} } = {}) {
  const root = tempRoot()
  const worktreeRoot = boardOptions.worktreeRoot ?? join(root, 'worktrees')
  const created = []
  const prompts = []
  const cancels = []
  const attached = []
  const modelSelections = []
  const agentStubs = new Map()
  const sessions = new Map()
  const eventLists = new Map()
  const hubRef = {}

  const addSession = (id, { title, cwd, workspaceId: wsId, lane = 'IDLE', events = [], origin, parentSession } = {}) => {
    sessions.set(id, { title: title ?? id, cwd, workspaceId: wsId })
    eventLists.set(id, [...events])
    agentStubs.set(id, { id, inject() {}, model: { current() { return undefined }, select(route) { modelSelections.push({ sessionId: id, route }) } } })
    const tree = {
      ...(origin === undefined ? {} : { origin }),
      ...(parentSession === undefined ? {} : { parentSession }),
    }
    hubRef.hub.store.upsert(sessionMatter(id, {
      title: title ?? id,
      ...(wsId === undefined ? {} : { workspaceId: wsId }),
      ...(cwd === undefined ? {} : { cwd }),
      ...tree,
      live: true,
    }))
    hubRef.hub.store.upsert(agentMatter(id, { lane, ...tree }))
  }

  const workspaceObject = {
    id: workspaceId,
    title: workspaceTitle,
    path: repoPath,
    async attachSession(sessionId) {
      attached.push(sessionId)
      const session = sessions.get(sessionId)
      if (session !== undefined) {
        session.workspaceId = workspaceId
        hubRef.hub.store.upsert(sessionMatter(sessionId, {
          title: session.title, cwd: session.cwd, workspaceId, live: true,
        }))
      }
    },
  }
  const registry = {
    list: () => [workspaceObject],
    get: id => (String(id) === workspaceId ? workspaceObject : undefined),
  }
  const controller = {
    created, prompts, cancels,
    async create(request) {
      const sessionId = request.sessionId ?? `session-${String(created.length + 1).padStart(2, '0')}`
      created.push({ ...request, sessionId })
      addSession(sessionId, { title: `Task ${sessionId}`, cwd: request.cwd, workspaceId: request.workspaceId })
      return { sessionId }
    },
    async prompt(request) {
      prompts.push(request)
      return { sessionId: request.sessionId, mode: request.mode }
    },
    async cancel(request) {
      cancels.push(request.sessionId)
      return { accepted: true }
    },
  }
  const sessionsService = {
    get(id) {
      const list = eventLists.get(id)
      if (list === undefined) return undefined
      return {
        id,
        get seq() { return list.length },
        snapshotEvents(from = 0, to = list.length) { return list.slice(from, to) },
      }
    },
    list: () => [...eventLists.keys()],
  }
  const agentsService = {
    get: id => agentStubs.get(id),
    list: () => [...agentStubs.values()],
  }
  const ctx = {
    get(name) {
      return {
        workspaceRegistry: registry,
        sessionController: controller,
        agents: agentsService,
        sessions: sessionsService,
        agentDefaultModel: { currentSelection: () => ({ provider: 'acme', model: 'planner-2' }) },
      }[name]
    },
  }
  const hub = new PmHub(ctx)
  hubRef.hub = hub
  hub.store.upsert(workspaceMatter(workspaceId, workspaceTitle, repoPath, []))

  const pipelines = createPipelineProviders(ctx, { stateFile: undefined, modelRouting: boardOptions.modelRouting })
  const board = createBoardProviders(ctx, {
    stateFile: boardOptions.stateFile === undefined ? null : boardOptions.stateFile,
    worktreeRoot,
    control: pipelines.control,
    hub,
    autoReconcile: boardOptions.autoReconcile === true,
    watchdog: boardOptions.watchdog,
    watchdogIntervalMs: boardOptions.watchdogIntervalMs,
    modelRouting: boardOptions.modelRouting,
    orchestratorStallMs: boardOptions.orchestratorStallMs,
  })
  for (const provider of [...pipelines.providers, ...board.providers]) hub.registerProvider(provider)

  const boardUri = makeUri('workspace_board', workspaceId)

  return {
    root, worktreeRoot, hub, pipelines, board, workspaceId, workspaceTitle, repoPath,
    created, prompts, cancels, attached, modelSelections, sessions, eventLists,
    addSession,
    pushEvents(sessionId, events) {
      if (!eventLists.has(sessionId)) eventLists.set(sessionId, [])
      eventLists.get(sessionId).push(...events)
    },
    async sync() { await hub.sync({}, { force: true }) },
    async boardStatus() {
      await hub.sync({}, { force: true })
      const res = await hub.get(boardUri, { view: 'full' })
      return res.ok ? res.data.status : undefined
    },
    async card(taskId) {
      await hub.sync({}, { force: true })
      const res = await hub.get(makeUri('task_card', taskId), { view: 'full' })
      return res.ok ? res.data : undefined
    },
    async cardStatus(taskId) {
      return (await this.card(taskId))?.status
    },
    async cards() {
      await hub.sync({}, { force: true })
      const res = await hub.list({ kind: 'dsh/task_card', view: 'full' })
      return res.ok ? res.data.items : []
    },
    async edges() {
      await hub.sync({}, { force: true })
      const res = await hub.list({ kind: 'dsh/task_edge', view: 'full' })
      return res.ok ? res.data.items : []
    },
    async createTask(fields, exec = HUMAN) {
      const res = await hub.create('dsh/task_card', { workspaceId, ...fields }, exec)
      return res
    },
    async createEdge(fromTaskId, toTaskId, handoffContract, exec = HUMAN) {
      return hub.create('dsh/task_edge', { fromTaskId, toTaskId, ...(handoffContract === undefined ? {} : { handoffContract }) }, exec)
    },
    taskUri(taskId) { return makeUri('task_card', taskId) },
    edgeUri(edgeId) { return makeUri('task_edge', edgeId) },
    invoke(uri, action, args = {}, exec = HUMAN) { return hub.invoke(uri, action, args, exec) },
    startTask(taskId, exec = HUMAN) { return hub.invoke(makeUri('task_card', taskId), 'start', {}, exec) },
    acceptMerge(taskId, exec = HUMAN) { return hub.invoke(makeUri('task_card', taskId), 'accept_and_merge', {}, exec) },
    archiveTask(taskId, args = {}, exec = HUMAN) { return hub.invoke(makeUri('task_card', taskId), 'archive', args, exec) },
    pipelineAction(rootId, action, args = {}, exec = HUMAN) {
      return hub.invoke(makeUri('pipeline', rootId), action, args, exec)
    },
    compose() { return `pm://dsh/${workspaceId}` },
    configure(patch, exec = HUMAN) { return hub.invoke(boardUri, 'configure', patch, exec) },
    boardAction(action, args = {}, exec = HUMAN) { return hub.invoke(boardUri, action, args, exec) },
    dispose() {
      try { board.dispose() } catch { /* teardown only */ }
      try { pipelines.dispose() } catch { /* teardown only */ }
    },
  }
}

/** Validate a task: assign an independent VALIDATE session and record `pass`. */
async function passValidation(h, taskId, note = 'looks good') {
  const sessionId = (await h.cardStatus(taskId))?.sessionId
  // A top-level independent session with no workspace membership: it is not an
  // EXECUTE child of the task root and does not create a legacy card on the board.
  await h.addSession(`validator-${taskId}`, { title: 'Validator' })
  const assigned = await h.pipelineAction(sessionId, 'assign', { stage: 'VALIDATE', sessionId: `validator-${taskId}` })
  const verdict = await h.pipelineAction(sessionId, 'verdict', { verdict: 'pass', note })
  return { assigned, verdict, validatorId: `validator-${taskId}` }
}

// ═════════════════════════════════════════════════════════════════════════════
// 1. Providers, defaults, configuration and task/edge records
// ═════════════════════════════════════════════════════════════════════════════

{
  const root = tempRoot()
  const repoPath = makeRepo(join(root, 'repo'))
  const h = createHarness({ repoPath })

  // B01: wiring
  const kinds = h.board.providers.map(provider => provider.kind).join(',')
  check('B01', kinds === 'workspace_board,task_card,task_edge'
    && typeof h.pipelines.control?.action === 'function'
    && typeof h.pipelines.control?.status === 'function'
    && h.pipelines.control.status(h.hub, 'missing-session') === undefined,
  `kinds=${kinds}, control=${typeof h.pipelines.control?.action}`)

  const before = await h.boardStatus()
  check('B02', before?.workspaceId === 'ws-1' && before?.wipLimit === 3 && before?.wipCount === 0
    && before?.autopilot === false && before?.paused === false && before?.emergencyStopped === false
    && before?.defaults?.template === 'coding' && before?.defaults?.mode === 'orchestrate'
    && before?.budget?.maxFreshTokens === 0 && before?.budget?.exceeded === false
    && before?.columns?.backlog === 0 && before?.taskCount === 0,
  JSON.stringify({ wipLimit: before?.wipLimit, defaults: before?.defaults, autopilot: before?.autopilot }))

  // B03: configure board
  const conf = await h.configure({
    wipLimit: 2,
    autopilot: true,
    defaults: {
      template: 'research',
      mode: 'direct',
      role: 'analyst',
      requires: ['vision'],
      budget: { maxTurns: 5, maxCost: 1.5, onExceeded: 'terminate' },
    },
    workspaceBudget: { maxCost: 2, maxFreshTokens: 100000 },
  })
  const after = await h.boardStatus()
  check('B03', conf.ok === true
    && conf.data.spec.wipLimit === 2 && conf.data.spec.autopilot === true
    && after?.wipLimit === 2 && after?.autopilot === true
    && after?.defaults?.template === 'research' && after?.defaults?.mode === 'direct'
    && after?.defaults?.role === 'analyst' && after?.defaults?.requires?.join(',') === 'vision'
    && after?.defaults?.budget?.maxTurns === 5 && after?.defaults?.budget?.maxCost === 1.5
    && after?.defaults?.budget?.onExceeded === 'terminate'
    && after?.workspaceBudget?.maxCost === 2 && after?.workspaceBudget?.maxFreshTokens === 100000
    && after?.budget?.remainingFreshTokens === 100000,
  JSON.stringify({ changed: conf.data?.changed, defaults: after?.defaults, wsBudget: after?.workspaceBudget }))

  const badWip = await h.configure({ wipLimit: 0 })
  const badAuto = await h.configure({ autopilot: 'yes' })
  const badDefault = await h.configure({ defaults: { template: 'shipping' } })
  check('B04', badWip.ok === false && badWip.code === 'INVALID_ARGUMENT'
    && badAuto.ok === false && badAuto.code === 'INVALID_ARGUMENT'
    && badDefault.ok === false && badDefault.code === 'INVALID_ARGUMENT'
    && (await h.boardStatus()).wipLimit === 2,
  JSON.stringify({ badWip: badWip.code, badAuto: badAuto.code, badDefault: badDefault.code }))

  // B05: task creation inherits workspace defaults, records createdBy, validates input
  const defaultTask = await h.createTask({ title: 'Draft protocol', goal: 'Write the protocol draft' })
  const taskId = defaultTask.data.id
  const spec = defaultTask.data.spec
  const status = defaultTask.data.status
  check('B05', defaultTask.ok === true
    && spec.workspaceId === 'ws-1' && spec.template === 'research' && spec.mode === 'direct'
    && spec.role === 'analyst' && spec.requires?.join(',') === 'vision'
    && spec.budget?.maxTurns === 5 && spec.budget?.onExceeded === 'terminate'
    && spec.createdBy === 'human'
    && status.column === 'backlog' && status.queued === false
    && status.priority === 0 && status.createdBy === 'human'
    && status.sessionId === null && status.pipelineUri === null,
  JSON.stringify({ spec, column: status.column, createdBy: status.createdBy }))

  const metaTask = await h.createTask({ title: 'Meta task', goal: 'Created by orchestrator' }, { actor: 'ai' })
  const explicitTask = await h.createTask({ title: 'Explicit task', goal: 'Own config', template: 'coding', mode: 'orchestrate', role: 'coder', requires: [], priority: 7, createdBy: 'human', budget: { maxTurns: 2 }, modelRoutes: { EXECUTE: { provider: 'p', model: 'm' } } })
  const missingTitle = await h.createTask({ title: '   ', goal: 'x' })
  const missingGoal = await h.createTask({ title: 'x', goal: '' })
  check('B06', metaTask.ok === true && metaTask.data.spec.createdBy === 'meta_orchestrator'
    && explicitTask.ok === true
    && explicitTask.data.spec.template === 'coding' && explicitTask.data.spec.mode === 'orchestrate'
    && explicitTask.data.spec.role === 'coder' && explicitTask.data.spec.requires?.length === 0
    && explicitTask.data.spec.priority === 7 && explicitTask.data.spec.budget?.maxTurns === 2
    && explicitTask.data.spec.modelRoutes?.EXECUTE?.provider === 'p'
    && missingTitle.ok === false && missingTitle.code === 'INVALID_ARGUMENT'
    && missingGoal.ok === false && missingGoal.code === 'INVALID_ARGUMENT',
  JSON.stringify({ meta: metaTask.data?.spec?.createdBy, missingTitle: missingTitle.code, missingGoal: missingGoal.code }))

  // B07: task edits before start; rejects unknown/immutable fields
  const updated = await h.hub.update(h.taskUri(taskId), { goal: 'Write and review the protocol draft', priority: 3, template: 'coding', requires: [] }, HUMAN)
  const updatedStatus = await h.cardStatus(taskId)
  const immutable = await h.hub.update(h.taskUri(taskId), { sessionId: 'x' }, HUMAN)
  const unknown = await h.hub.update(h.taskUri(taskId), { nope: 1 }, HUMAN)
  check('B07', updated.ok === true
    && updated.data.after.goal === 'Write and review the protocol draft'
    && updated.data.after.template === 'coding' && updated.data.after.requires?.length === 0
    && updated.data.changed?.includes('goal') && updated.data.changed?.includes('priority')
    && updatedStatus?.priority === 3
    && immutable.ok === false && immutable.code === 'INVALID_ARGUMENT'
    && unknown.ok === false && unknown.code === 'INVALID_ARGUMENT',
  JSON.stringify({ changed: updated.data?.changed, immutable: immutable.code, unknown: unknown.code }))

  // B08: edge validation — self, cycle, duplicates, cross-workspace
  const tA = (await h.createTask({ title: 'A', goal: 'Task A' })).data.id
  const tB = (await h.createTask({ title: 'B', goal: 'Task B' })).data.id
  const tC = (await h.createTask({ title: 'C', goal: 'Task C' })).data.id
  const selfEdge = await h.createEdge(tA, tA)
  const ab = await h.createEdge(tA, tB, { deliverables: ['API surface'], verifyCriteria: ['shape matches'], interfaceSpec: 'POST /items' })
  const dup = await h.createEdge(tA, tB)
  const bc = await h.createEdge(tB, tC)
  const cycle = await h.createEdge(tC, tA)
  check('B08', selfEdge.ok === false && selfEdge.code === 'INVALID_ARGUMENT'
    && ab.ok === true && ab.data.spec.fromTaskId === tA && ab.data.spec.toTaskId === tB
    && ab.data.spec.handoffContract?.deliverables?.join(',') === 'API surface'
    && ab.data.spec.handoffContract?.interfaceSpec === 'POST /items'
    && ab.data.status?.locked === false && ab.data.status?.lockedBy === null
    && ab.data.relations?.some(r => r.role === 'upstream' && r.uri === makeUri('task_card', tA))
    && ab.data.relations?.some(r => r.role === 'downstream' && r.uri === makeUri('task_card', tB))
    && dup.ok === false && dup.code === 'CONFLICT'
    && bc.ok === true && cycle.ok === false && cycle.code === 'PRECONDITION_FAILED'
    && /cycle/i.test(cycle.message ?? ''),
  JSON.stringify({ ab: ab.code, dup: dup.code, cycle: cycle.code, msg: cycle.message }))

  // B09: edge create/update syncs the aggregate contract into upstream VALIDATE (draft before start)
  const aStatus = await h.cardStatus(tA)
  const ac = aStatus?.validateContract ?? {}
  check('B09', ac.output === 'API surface' && ac.acceptance === 'shape matches' && ac.input === 'POST /items',
    JSON.stringify(ac))

  // B10: edge update merges partial contract; lock / unlock rules
  const edgeId = ab.data.id
  const edge2 = await h.hub.update(h.edgeUri(edgeId), { handoffContract: { verifyCriteria: ['shape matches', 'tests pass'] } }, HUMAN)
  const locked = await h.invoke(h.edgeUri(edgeId), 'lock', {}, AI)
  const editLocked = await h.hub.update(h.edgeUri(edgeId), { handoffContract: { deliverables: ['changed'] } }, HUMAN)
  const unlockAi = await h.invoke(h.edgeUri(edgeId), 'unlock', {}, AI)
  const unlockHuman = await h.invoke(h.edgeUri(edgeId), 'unlock', {}, HUMAN)
  const editUnlocked = await h.hub.update(h.edgeUri(edgeId), { handoffContract: { deliverables: ['API surface', 'docs'] } }, HUMAN)
  const edgeAfter = (await h.edges()).find(edge => edge.id === edgeId)
  check('B10', edge2.ok === true
    && edgeAfter !== undefined
    && edgeAfter.spec.handoffContract.deliverables?.join(',') === 'API surface,docs'
    && edgeAfter.spec.handoffContract.verifyCriteria?.join(',') === 'shape matches,tests pass'
    && edgeAfter.spec.handoffContract.interfaceSpec === 'POST /items'
    && locked.ok === true && locked.data.locked === true && locked.data.lockedBy === 'meta_orchestrator'
    && editLocked.ok === false && editLocked.code === 'CONFLICT'
    && unlockAi.ok === true && unlockAi.data.locked === false
    && unlockHuman.ok === true && unlockHuman.data.locked === false
    && editUnlocked.ok === true,
  JSON.stringify({
    after: edgeAfter?.spec?.handoffContract, editLocked: editLocked.code, unlockAi: unlockAi.code, unlockHuman: unlockHuman.data,
  }))
  const d2 = (await h.cardStatus(tA))?.validateContract ?? {}
  check('B10b', d2.output === 'API surface\ndocs' && d2.acceptance === 'shape matches\ntests pass' && d2.input === 'POST /items',
    JSON.stringify(d2))

  // B11: human-locked edge cannot be unlocked by AI or system
  const humanLock = await h.invoke(h.edgeUri(edgeId), 'lock', {}, HUMAN)
  const sysUnlock = await h.invoke(h.edgeUri(edgeId), 'unlock', {}, SYSTEM)
  const humanUnlock = await h.invoke(h.edgeUri(edgeId), 'unlock', {}, HUMAN)
  check('B11', humanLock.ok === true && humanLock.data.lockedBy === 'human'
    && sysUnlock.ok === false && sysUnlock.code === 'PERMISSION_DENIED'
    && humanUnlock.ok === true && humanUnlock.data.locked === false,
  JSON.stringify({ lockedBy: humanLock.data?.lockedBy, sysUnlock: sysUnlock.code, humanUnlock: humanUnlock.data?.locked }))

  h.dispose()
}

// ═════════════════════════════════════════════════════════════════════════════
// 2. Start, worktree isolation, DAG gating, validation, merge and auto-launch
// ═════════════════════════════════════════════════════════════════════════════

{
  const root = tempRoot()
  const repoPath = makeRepo(join(root, 'repo'))
  const h = createHarness({ repoPath })
  await h.configure({ wipLimit: 3, autopilot: true })

  const taskA = (await h.createTask({ title: 'Build login API', goal: 'Implement POST /login', priority: 5 })).data.id
  const taskB = (await h.createTask({ title: 'Build login UI', goal: 'Consume POST /login', priority: 4 })).data.id
  await h.createEdge(taskA, taskB, {
    deliverables: ['auth handler'],
    verifyCriteria: ['POST /login returns 200 with a token'],
    interfaceSpec: 'POST /login {user,pass} -> {token}',
  })

  // B12: dependency gate — B cannot start before A is merged
  const blocked = await h.startTask(taskB)
  const bBlockedStatus = await h.cardStatus(taskB)
  check('B12', blocked.ok === true && blocked.data.kind === 'failed'
    ? false
    : (blocked.ok === false && blocked.code === 'PRECONDITION_FAILED'
      && blocked.details?.pending?.includes(taskA)
      && bBlockedStatus?.column === 'backlog' && bBlockedStatus?.sessionId === null),
  JSON.stringify({ code: blocked.code, details: blocked.details, column: bBlockedStatus?.column }))

  // B13: start creates an isolated worktree, session with that cwd, and launches the pipeline
  const startedA = await h.startTask(taskA)
  const statusA = await h.cardStatus(taskA)
  const branchA = `pm/task-${taskA}`
  const wtPath = statusA?.worktree?.path
  const wtListed = gitTry(repoPath, ['worktree', 'list', '--porcelain'])
  const promptA = h.prompts.find(request => request.sessionId === statusA?.sessionId)
  const pipelineMatterA = await h.hub.get(makeUri('pipeline', statusA.sessionId), { view: 'full' })
  const createA = h.created.find(entry => entry.sessionId === statusA.sessionId)
  check('B13', startedA.ok === true && startedA.data.kind === 'started'
    && startedA.data.launched === true && startedA.data.sessionId === statusA.sessionId
    && statusA.column === 'running' && statusA.activeStage !== 'HUMAN'
    && statusA.worktree?.mode === 'worktree' && statusA.worktree?.status === 'active'
    && statusA.worktree?.branch === branchA && statusA.worktree?.baseBranch === 'main'
    && wtPath === join(h.worktreeRoot, 'ws-1', taskA)
    && existsSync(wtPath) && existsSync(join(wtPath, 'README.md'))
    && wtListed.ok === true && wtListed.stdout.includes(wtPath) && wtListed.stdout.includes('branch refs/heads/' + branchA)
    && createA !== undefined && createA.cwd === wtPath
    && promptA !== undefined && promptA.mode === 'queue'
    && pipelineMatterA.ok === true && pipelineMatterA.data.status.goal === 'Implement POST /login'
    && pipelineMatterA.data.status.terminated === false,
  JSON.stringify({
    kind: startedA.data?.kind, launched: startedA.data?.launched, column: statusA?.column,
    worktree: statusA?.worktree, cwd: createA?.cwd, goal: pipelineMatterA.data?.status?.goal,
  }))

  // B14: instruction in the first prompt carries the task handoff frame
  const promptText = promptTextOf(promptA)
  check('B14', promptText.includes('[Workspace board handoff]') && promptText.includes('Build login API')
    && promptText.includes('No upstream task dependencies')
    && promptText.includes(`Worktree: ${wtPath} (branch ${branchA})`)
    && promptText.includes('repository-relative paths') && promptText.includes('never write to the workspace base checkout'),
  promptText.slice(0, 160).replace(/\n/g, ' | '))

  // B15: frozen configuration after start; edits only on title/priority
  const frozenGoal = await h.hub.update(h.taskUri(taskA), { goal: 'hijack' }, HUMAN)
  const frozenTemplate = await h.hub.update(h.taskUri(taskA), { template: 'frontend' }, HUMAN)
  const retitle = await h.hub.update(h.taskUri(taskA), { title: 'Build login API (v2)', priority: 9 }, HUMAN)
  const afterRetitle = await h.cardStatus(taskA)
  check('B15', frozenGoal.ok === false && frozenGoal.code === 'INVALID_ARGUMENT'
    && /frozen after start/i.test(frozenGoal.message ?? '')
    && frozenTemplate.ok === false
    && retitle.ok === true && retitle.data.after.title === 'Build login API (v2)'
    && retitle.data.after.priority === 9
    && afterRetitle?.title === 'Build login API (v2)' && afterRetitle?.goal === 'Implement POST /login',
  JSON.stringify({ frozenGoal: frozenGoal.code, msg: frozenGoal.message, retitle: retitle.code }))

  // B16: accept requires a passed validation
  const earlyMerge = await h.acceptMerge(taskA)
  check('B16', earlyMerge.ok === false && earlyMerge.code === 'PRECONDITION_FAILED'
    && earlyMerge.details?.verdict === null && /validation has not passed/i.test(earlyMerge.message ?? ''),
  JSON.stringify({ code: earlyMerge.code, details: earlyMerge.details }))

  // B17: validation pass moves the card to human_review and frees the WIP slot
  const { verdict, validatorId } = await passValidation(h, taskA, 'handler reviewed')
  const statusPassed = await h.cardStatus(taskA)
  const boardPassed = await h.boardStatus()
  check('B17', verdict.ok === true
    && statusPassed?.validation?.verdict === 'pass'
    && statusPassed?.column === 'human_review'
    && statusPassed?.activeStage === 'HUMAN'
    && statusPassed?.depsDone === true
    && boardPassed?.wipCount === 0
    && boardPassed?.columns?.human_review === 1
    && validatorId.startsWith('validator-'),
  JSON.stringify({ column: statusPassed?.column, activeStage: statusPassed?.activeStage, wip: boardPassed?.wipCount, verdict: verdict.ok }))

  // B18: accept_and_merge needs a human (AI is denied even on dryRun)
  const aiMerge = await h.acceptMerge(taskA, AI)
  const aiMergeDry = await h.acceptMerge(taskA, { actor: 'ai', dryRun: true })
  check('B18', aiMerge.ok === false && aiMerge.code === 'PERMISSION_DENIED'
    && aiMergeDry.ok === false && aiMergeDry.code === 'PERMISSION_DENIED'
    && /user-only/i.test(aiMerge.message ?? ''),
  JSON.stringify({ ai: aiMerge.code, dry: aiMergeDry.code }))

  // B19: clean merge -> commit on main, archive, terminate, worktree cleanup, downstream auto-start
  commitFile(wtPath, 'login.js', 'export const login = () => true\n', 'add login handler')
  const merge = await h.acceptMerge(taskA)
  const mergeCommit = git(repoPath, ['rev-parse', 'HEAD'])
  const log = git(repoPath, ['log', '--oneline', '-3'])
  const branchLeft = gitTry(repoPath, ['branch', '--list', branchA])
  const statusA2 = await h.cardStatus(taskA)
  const pipeA2 = await h.hub.get(makeUri('pipeline', statusA.sessionId), { view: 'full' })
  const statusB = await h.cardStatus(taskB)
  const startedB = merge.data?.downstream?.started ?? []
  const promptB = h.prompts.find(request => request.sessionId === statusB?.sessionId)
  const promptBText = promptTextOf(promptB)
  const pipelineB = await h.hub.get(makeUri('pipeline', statusB.sessionId), { view: 'full' })
  const boardAfterMerge = await h.boardStatus()
  check('B19', merge.ok === true && merge.data.merged === true
    && merge.data.mergeCommit === mergeCommit && log.includes(mergeCommit.slice(0, 7))
    && merge.data.worktree?.status === 'merged' && merge.data.worktree?.cleaned === true
    && merge.data.terminated === true
    && statusA2?.column === 'archived' && statusA2?.merged === true
    && statusA2?.mergeCommit === mergeCommit
    && statusA2?.archived === true
    && !existsSync(wtPath)
    && branchLeft.ok === true && branchLeft.stdout === ''
    && pipeA2.ok === true && pipeA2.data.status.terminated === true
    && startedB.length === 1 && startedB[0].taskId === taskB
    && statusB?.column === 'running' && statusB?.sessionId !== null
    && statusB?.worktree?.mode === 'worktree' && statusB?.worktree?.branch === `pm/task-${taskB}`
    && existsSync(statusB?.worktree?.path ?? '')
    && h.created.filter(entry => entry.sessionId === statusB.sessionId)[0]?.cwd === statusB.worktree.path
    && pipelineB.ok === true && pipelineB.data.status.goal === 'Consume POST /login'
    && promptBText.includes('[Workspace board handoff]')
    && promptBText.includes('Build login API (v2)')
    && promptBText.includes('auth handler')
    && promptBText.includes('POST /login {user,pass} -> {token}')
    && promptBText.includes('POST /login returns 200 with a token')
    && promptBText.includes('Validation note: handler reviewed')
    && promptBText.includes('login.js')
    && boardAfterMerge?.columns?.archived === 1 && boardAfterMerge?.columns?.running === 1
    && boardAfterMerge?.wipCount === 1,
  JSON.stringify({
    merge: merge.data?.merged, commit: merge.data?.mergeCommit, started: startedB.map(item => item.taskId),
    columnB: statusB?.column, promptB: promptBText.slice(0, 300).replace(/\n/g, ' | '),
    columns: boardAfterMerge?.columns,
  }))

  // B20: the task's VALIDATE contract (its downstream handoff contract) was
  // applied to its pipeline's VALIDATE stage before launch.
  const contractA = pipeA2.ok === true ? pipeA2.data.status.contracts?.VALIDATE : undefined
  check('B20', contractA?.output === 'auth handler'
    && contractA?.acceptance === 'POST /login returns 200 with a token'
    && contractA?.input === 'POST /login {user,pass} -> {token}',
  JSON.stringify(contractA))

  // B21: re-accept is idempotent
  const again = await h.acceptMerge(taskA)
  check('B21', again.ok === true && again.data.alreadyMerged === true
    && again.data.mergeCommit === mergeCommit,
  JSON.stringify({ ok: again.ok, already: again.data?.alreadyMerged, commit: again.data?.mergeCommit }))

  // B22: start is idempotent-ish (already started) and dryRun predicts without side effects
  const dryB = await h.startTask(taskB, { actor: 'ai', dryRun: true })
  const beforeCreated = h.created.length
  const againB = await h.startTask(taskB)
  check('B22', dryB.ok === true && dryB.data?.dryRun === true
    && dryB.data?.wouldInvoke?.action === 'start'
    && h.created.length === beforeCreated
    && againB.ok === false && againB.code === 'CONFLICT'
    && /already started/i.test(againB.message ?? ''),
  JSON.stringify({ dry: dryB.code, again: againB.code, msg: againB.message }))

  h.dispose()
}

// ═════════════════════════════════════════════════════════════════════════════
// 3. WIP limit, queueing and promotion
// ═════════════════════════════════════════════════════════════════════════════

{
  const root = tempRoot()
  const repoPath = makeRepo(join(root, 'repo'))
  const h = createHarness({ repoPath })
  await h.configure({ wipLimit: 1, autopilot: false })

  const t1 = (await h.createTask({ title: 'First', goal: 'First task' })).data.id
  const t2 = (await h.createTask({ title: 'Second', goal: 'Second task' })).data.id
  const start1 = await h.startTask(t1)
  const start2 = await h.startTask(t2)
  const status2 = await h.cardStatus(t2)
  const board1 = await h.boardStatus()
  check('B23', start1.ok === true && start1.data.kind === 'started'
    && start2.ok === true && start2.data.kind === 'queued' && start2.data.reason === 'wip_limit'
    && status2?.column === 'ready_queued' && status2?.queued === true
    && status2?.queueReason === 'wip_limit' && status2?.sessionId === null
    && board1?.wipCount === 1 && board1?.columns?.ready_queued === 1,
  JSON.stringify({ start2: start2.data, column: status2?.column, reason: status2?.queueReason, wip: board1?.wipCount }))

  // archive frees the WIP slot and auto-promotes the queued task
  const archived = await h.archiveTask(t1, { reason: 'not needed' })
  const status1 = await h.cardStatus(t1)
  const status2b = await h.cardStatus(t2)
  const pipe1 = await h.hub.get(makeUri('pipeline', status1?.sessionId), { view: 'full' })
  const wts1 = gitTry(repoPath, ['worktree', 'list', '--porcelain'])
  const branch1 = gitTry(repoPath, ['branch', '--list', `pm/task-${t1}`])
  check('B24', archived.ok === true && archived.data.archived === true && archived.data.terminated === true
    && status1?.column === 'archived' && status1?.archived === true && status1?.merged === false
    && pipe1.ok === true && pipe1.data.status.terminated === true
    && status1?.worktree?.status === 'archived' && status1?.worktree?.cleaned === true
    && status1?.worktree?.branchRetained === `pm/task-${t1}`
    && !wts1.stdout.includes(join(h.worktreeRoot, 'ws-1', t1))
    && branch1.ok === true && branch1.stdout !== ''
    && archived.data?.downstream?.started?.[0]?.taskId === t2
    && status2b?.column === 'running' && status2b?.sessionId !== null
    && status2b?.queued === false && status2b?.queueReason === null,
  JSON.stringify({
    archived: archived.data?.archived, downstream: archived.data?.downstream?.started?.map(item => item.taskId),
    column2: status2b?.column, wt1: status1?.worktree?.status,
  }))

  h.dispose()
}

// ═════════════════════════════════════════════════════════════════════════════
// 4. Conflict detection and conflict archival
// ═════════════════════════════════════════════════════════════════════════════

{
  const root = tempRoot()
  const repoPath = makeRepo(join(root, 'repo'))
  const h = createHarness({ repoPath })
  await h.configure({ wipLimit: 3, autopilot: true })

  const t = (await h.createTask({ title: 'Conflicting change', goal: 'Edit shared.txt' })).data.id
  const start = await h.startTask(t)
  const wt = (await h.cardStatus(t))?.worktree?.path
  commitFile(wt, 'shared.txt', 'from task branch\n')
  commitFile(repoPath, 'shared.txt', 'from main\n')
  const headBefore = git(repoPath, ['rev-parse', 'HEAD'])
  await passValidation(h, t, 'conflict test')
  const merged = await h.acceptMerge(t)
  const status = await h.cardStatus(t)
  const headAfter = git(repoPath, ['rev-parse', 'HEAD'])
  const mergeHead = gitTry(repoPath, ['rev-parse', '-q', '--verify', 'MERGE_HEAD'])
  const dirty = gitTry(repoPath, ['status', '--porcelain'])
  check('B25', start.ok === true && start.data.kind === 'started'
    && merged.ok === false && merged.code === 'CONFLICT'
    && JSON.stringify(merged.details?.conflictFiles ?? merged.details?.files ?? []).includes('shared.txt')
    && headBefore === headAfter && mergeHead.ok === false && dirty.stdout === ''
    && status?.column === 'human_review' && status?.merged === false
    && status?.worktree?.status === 'conflict'
    && status?.worktree?.conflictFiles?.includes('shared.txt')
    && status?.worktree?.mergeAttempts === 1
    && status?.mergedAt === null && status?.archivedAt === null,
  JSON.stringify({
    code: merged.code, details: merged.details, wt: status?.worktree?.status,
    mergeHead: mergeHead.ok, headSame: headBefore === headAfter,
  }))

  // B26: archiving after a conflict removes the checkout, retains the branch and terminates the pipeline
  const archived = await h.archiveTask(t, { reason: 'abandoned conflict' })
  const status2 = await h.cardStatus(t)
  const branch = gitTry(repoPath, ['branch', '--list', `pm/task-${t}`])
  const pipe = await h.hub.get(makeUri('pipeline', status2?.sessionId), { view: 'full' })
  check('B26', archived.ok === true && archived.data.archived === true
    && status2?.column === 'archived' && status2?.worktree?.status === 'archived'
    && status2?.worktree?.branchRetained === `pm/task-${t}`
    && !existsSync(wt) && branch.ok === true && branch.stdout !== ''
    && pipe.ok === true && pipe.data.status.terminated === true,
  JSON.stringify({ archived: archived.data?.archived, wt: status2?.worktree?.status, branch: branch.stdout }))

  h.dispose()
}

// ═════════════════════════════════════════════════════════════════════════════
// 5. Pause / resume / emergency stop / workspace budget
// ═════════════════════════════════════════════════════════════════════════════

{
  const root = tempRoot()
  const repoPath = makeRepo(join(root, 'repo'))
  const h = createHarness({ repoPath })
  await h.configure({ wipLimit: 3, autopilot: false })

  const t1 = (await h.createTask({ title: 'Running task', goal: 'Run something' })).data.id
  const t2 = (await h.createTask({ title: 'Waiting task', goal: 'Queue while paused' })).data.id
  await h.startTask(t1)
  const session1 = (await h.cardStatus(t1))?.sessionId

  // B27: pause_all policy — AI needs a dryRun first; human pauses with interrupt
  const aiPause = await h.boardAction('pause_all', { reason: 'review' }, AI)
  const aiPauseDry = await h.boardAction('pause_all', { reason: 'review' }, { actor: 'ai', dryRun: true })
  const humanPause = await h.boardAction('pause_all', { reason: 'review window', interrupt: true })
  const boardPaused = await h.boardStatus()
  const pipe1 = await h.hub.get(makeUri('pipeline', session1), { view: 'full' })
  const status1 = await h.cardStatus(t1)
  const blockedStart = await h.startTask(t2)
  const status2 = await h.cardStatus(t2)
  check('B27', aiPause.ok === false && aiPause.code === 'APPROVAL_REQUIRED'
    && aiPauseDry.ok === true && aiPauseDry.data.dryRun === true
    && humanPause.ok === true && humanPause.data.paused?.includes(session1)
    && boardPaused?.paused === true && boardPaused?.pausedBy === 'human'
    && boardPaused?.pauseReason === 'review window' && boardPaused?.emergencyStopped === false
    && pipe1.ok === true && pipe1.data.status.paused === true
    && h.cancels.includes(session1)
    && status1?.column === 'human_review' && status1?.paused === true
    && blockedStart.ok === false && blockedStart.code === 'PRECONDITION_FAILED'
    && /paused/i.test(blockedStart.message ?? '')
    && status2?.column === 'backlog' && status2?.sessionId === null,
  JSON.stringify({
    aiPause: aiPause.code, pause: humanPause.data, boardPaused: boardPaused?.paused,
    pipePaused: pipe1.data?.status?.paused, cancels: h.cancels, start2: blockedStart.code,
  }))

  // B28: resume_all requires a human; it clears the pause and unblocks tasks
  const aiResume = await h.boardAction('resume_all', {}, AI)
  const humanResume = await h.boardAction('resume_all', {})
  const boardResumed = await h.boardStatus()
  const pipe1b = await h.hub.get(makeUri('pipeline', session1), { view: 'full' })
  const start2 = await h.startTask(t2)
  check('B28', aiResume.ok === false && aiResume.code === 'APPROVAL_REQUIRED'
    && humanResume.ok === true && humanResume.data.resumed?.includes(session1)
    && boardResumed?.paused === false && boardResumed?.emergencyStopped === false
    && pipe1b.ok === true && pipe1b.data.status.paused === false
    && start2.ok === true && start2.data.kind === 'started',
  JSON.stringify({ ai: aiResume.code, resumed: humanResume.data?.resumed, start2: start2.data?.kind }))

  // B29: emergency_stop_all is human-only (AI/system denied) and pauses + interrupts every pipeline
  const aiEmergency = await h.boardAction('emergency_stop_all', { reason: 'stop' }, AI)
  const sysEmergency = await h.boardAction('emergency_stop_all', { reason: 'stop' }, SYSTEM)
  const humanEmergency = await h.boardAction('emergency_stop_all', { reason: 'incident 42' })
  const boardEmergency = await h.boardStatus()
  const sessionT2 = (await h.cardStatus(t2))?.sessionId
  const pipe2 = await h.hub.get(makeUri('pipeline', sessionT2), { view: 'full' })
  const t4 = (await h.createTask({ title: 'Blocked by emergency', goal: 'Wait' })).data.id
  const blockedAfterEmergency = await h.startTask(t4)
  const status4 = await h.cardStatus(t4)
  check('B29', aiEmergency.ok === false && aiEmergency.code === 'PERMISSION_DENIED'
    && sysEmergency.ok === false && sysEmergency.code === 'PERMISSION_DENIED'
    && humanEmergency.ok === true && humanEmergency.data.emergencyStopped === true
    && boardEmergency?.emergencyStopped === true && boardEmergency?.paused === true
    && boardEmergency?.pausedBy === 'human' && boardEmergency?.pauseReason === 'incident 42'
    && pipe2.ok === true && pipe2.data.status.paused === true
    && h.cancels.filter(id => id === sessionT2).length >= 1
    && blockedAfterEmergency.ok === false && blockedAfterEmergency.code === 'PRECONDITION_FAILED'
    && /paused|emergency/i.test(blockedAfterEmergency.message ?? '')
    && status4?.column === 'backlog' && status4?.sessionId === null,
  JSON.stringify({
    ai: aiEmergency.code, sys: sysEmergency.code, emergency: boardEmergency?.emergencyStopped,
    pauseReason: boardEmergency?.pauseReason, cancels: h.cancels,
    blocked: blockedAfterEmergency.code, msg: blockedAfterEmergency.message,
  }))

  // B30: resume_all clears the emergency state and auto-promotes dependency-ready queued tasks
  const t3 = (await h.createTask({ title: 'Third', goal: 'Third task', priority: 9 })).data.id
  const promotedWhilePaused = await h.boardAction('promote_ready', {})
  const queued3 = await h.cardStatus(t3)
  await h.boardAction('resume_all', {})
  const board3 = await h.boardStatus()
  const status3 = await h.cardStatus(t3)
  check('B30', queued3?.column === 'ready_queued' && queued3?.queueReason === 'paused'
    && board3?.emergencyStopped === false && board3?.paused === false
    && status3?.column === 'running' && status3?.sessionId !== null,
  JSON.stringify({
    promoted: promotedWhilePaused.data?.queued, queued3: [queued3?.column, queued3?.queueReason],
    emergency: board3?.emergencyStopped, paused: board3?.paused, column3: status3?.column,
  }))

  h.dispose()
}

// ═════════════════════════════════════════════════════════════════════════════
// 6. Workspace budget exceeded -> auto pause, reset and resume
// ═════════════════════════════════════════════════════════════════════════════

{
  const root = tempRoot()
  const repoPath = makeRepo(join(root, 'repo'))
  const h = createHarness({ repoPath })
  await h.configure({ wipLimit: 3, autopilot: false, workspaceBudget: { maxFreshTokens: 100, maxCost: 0 } })

  const t1 = (await h.createTask({ title: 'Costly task', goal: 'Spend tokens' })).data.id
  const t2 = (await h.createTask({ title: 'Next task', goal: 'Blocked by budget' })).data.id
  await h.startTask(t1)
  const session1 = (await h.cardStatus(t1))?.sessionId
  h.pushEvents(session1, [assistantEvent({ inputTokens: 80, outputTokens: 30, totalTokens: 110 })])
  await h.hub.sync({}, { force: true })
  const boardOver = await h.boardStatus()
  const start2 = await h.startTask(t2)
  const boardPaused = await h.boardStatus()
  const status2 = await h.cardStatus(t2)
  const pipe1 = await h.hub.get(makeUri('pipeline', session1), { view: 'full' })
  check('B31', boardOver?.budget?.freshTokensUsed === 110
    && boardOver?.budget?.tokensExceeded === true && boardOver?.budget?.exceeded === true
    && boardOver?.budget?.remainingFreshTokens === 0
    && start2.ok === false && start2.code === 'PRECONDITION_FAILED'
    && /budget/i.test(start2.message ?? '')
    && boardPaused?.paused === true && boardPaused?.budgetPaused === true
    && boardPaused?.pausedBy === 'auto'
    && status2?.column === 'ready_queued' && status2?.queued === true
    && status2?.queueReason === 'budget'
    && pipe1.ok === true && pipe1.data.status.paused === true,
  JSON.stringify({
    budget: boardOver?.budget, start2: start2.code, paused: boardPaused?.paused,
    budgetPaused: boardPaused?.budgetPaused, pipePaused: pipe1.data?.status?.paused,
  }))

  // B32: resume_all refuses while the budget is still exceeded; resetBudgetUsed clears the baseline
  const refused = await h.boardAction('resume_all', {})
  const reset = await h.configure({ resetBudgetUsed: true })
  const boardReset = await h.boardStatus()
  const resumed = await h.boardAction('resume_all', {})
  const boardResumed = await h.boardStatus()
  check('B32', refused.ok === false && refused.code === 'PRECONDITION_FAILED'
    && /budget/i.test(refused.message ?? '')
    && reset.ok === true
    && boardReset?.budget?.freshTokensUsed === 0 && boardReset?.budget?.exceeded === false
    && boardReset?.budget?.baseline?.freshTokensUsed === 110
    && resumed.ok === true
    && boardResumed?.paused === false && boardResumed?.budgetPaused === false,
  JSON.stringify({
    refused: refused.code, reset: reset.ok, baseline: boardReset?.budget?.baseline,
    usedAfterReset: boardReset?.budget?.freshTokensUsed, resumed: resumed.data?.resumed,
  }))

  h.dispose()
}

// ═════════════════════════════════════════════════════════════════════════════
// 7. Non-git workspace fallback, legacy cards, persistence
// ═════════════════════════════════════════════════════════════════════════════

{
  // Non-git workspace: shared_fallback, cwd is the workspace path
  const root = tempRoot()
  const plainDir = join(root, 'plain')
  mkdirSync(plainDir, { recursive: true })
  const h = createHarness({ repoPath: plainDir, workspaceId: 'ws-plain', workspaceTitle: 'Plain' })
  const t = (await h.createTask({ title: 'Plain task', goal: 'No git here' })).data.id
  const started = await h.startTask(t)
  const status = await h.cardStatus(t)
  const create = h.created.find(entry => entry.sessionId === status?.sessionId)
  check('B33', started.ok === true && started.data.kind === 'started'
    && status?.worktree?.mode === 'shared_fallback'
    && status?.worktree?.status === 'active'
    && /not a git work tree/i.test(status?.worktree?.reason ?? '')
    && create !== undefined && create.cwd === plainDir
    && status?.column === 'running',
  JSON.stringify({ mode: status?.worktree?.mode, reason: status?.worktree?.reason, cwd: create?.cwd }))

  // shared_fallback merge just marks the worktree merged
  writeFileSync(join(plainDir, 'note.txt'), 'hello\n')
  await passValidation(h, t, 'ok')
  const merged = await h.acceptMerge(t)
  const status2 = await h.cardStatus(t)
  check('B34', merged.ok === true && merged.data.merged === true && merged.data.mergeCommit == null
    && status2?.column === 'archived' && status2?.merged === true
    && status2?.worktree?.status === 'merged' && status2?.worktree?.cleaned === true,
  JSON.stringify({
    merged: merged.data?.merged, mergeCommit: merged.data?.mergeCommit, wt: status2?.worktree?.status,
    cleaned: status2?.worktree?.cleaned, column: status2?.column, mergedFlag: status2?.merged,
  }))
  h.dispose()
}

{
  // Legacy derived cards: an existing top-level pipeline in the workspace is visible and read-only.
  const root = tempRoot()
  const repoPath = makeRepo(join(root, 'repo'))
  const h = createHarness({ repoPath })
  h.addSession('legacy-root', { title: 'Existing pipeline', workspaceId: 'ws-1', lane: 'IDLE' })
  // A top-level pipeline outside every workspace (no workspaceId) must never
  // create a phantom "null" board or a derived legacy card.
  h.addSession('orphan-root', { title: 'Orphan pipeline', lane: 'IDLE' })
  await h.hub.sync({}, { force: true })
  const launched = await h.pipelineAction('legacy-root', 'launch', { goal: 'Legacy goal', mode: 'orchestrate', template: 'coding' })
  const orphanLaunched = await h.pipelineAction('orphan-root', 'launch', { goal: 'Orphan goal', mode: 'orchestrate', template: 'coding' })
  const listed = (await h.cards()).filter(matter => matter.status?.legacy === true)
  const allBoardsRes = await h.hub.list({ kind: 'dsh/workspace_board', view: 'full' })
  const boardIds = allBoardsRes.ok ? allBoardsRes.data.items.map(matter => matter.id) : []
  const legacyCard = listed.find(matter => matter.id === 'legacy:legacy-root')
  const legacyId = legacyCard?.id
  const editLegacy = legacyId === undefined ? undefined : await h.hub.update(h.taskUri(legacyId), { title: 'nope' }, HUMAN)
  const deleteLegacy = legacyId === undefined ? undefined : await h.hub.delete(h.taskUri(legacyId), HUMAN)
  const startLegacy = legacyId === undefined ? undefined : await h.startTask(legacyId)
  const accepted = legacyId === undefined ? undefined : await h.acceptMerge(legacyId)
  const pipeAfter = await h.hub.get(makeUri('pipeline', 'legacy-root'), { view: 'full' })
  const board = await h.boardStatus()
  check('B35', launched.ok === true
    && orphanLaunched.ok === true
    && boardIds.join(',') === 'ws-1' && listed.length === 1
    && legacyCard !== undefined && legacyCard.status?.column === 'running'
    && legacyCard.status?.rootSessionId === 'legacy-root'
    && legacyCard.meta?.lifecycle === 'ready'
    && legacyCard.status?.legacy === true
    && editLegacy?.ok === false && editLegacy?.code === 'PRECONDITION_FAILED'
    && deleteLegacy?.ok === false && deleteLegacy?.code === 'PRECONDITION_FAILED'
    && startLegacy?.ok === true && startLegacy?.data?.alreadyStarted === true
    && accepted?.ok === true && accepted?.data?.archived === true
    && pipeAfter.ok === true && pipeAfter.data.status.terminated === true
    && board?.legacyTaskCount === 1 && board?.columns?.archived === 1,
  JSON.stringify({
    listed: listed.map(matter => [matter.id, matter.status?.column]),
    edit: editLegacy?.code, del: deleteLegacy?.code, start: startLegacy?.data,
    accept: accepted?.data?.archived, terminated: pipeAfter.data?.status?.terminated,
    legacyCount: board?.legacyTaskCount, columns: board?.columns,
    sessionId: legacyCard?.status?.sessionId, rootId: legacyCard?.status?.rootSessionId,
  }))
  h.dispose()
}

{
  // Persistence: board config, tasks, edges and edges' handoff contracts survive a restart.
  const root = tempRoot()
  const repoPath = makeRepo(join(root, 'repo'))
  const stateFile = join(root, 'board-state.json')
  const worktreeRoot = join(root, 'worktrees')
  const h1 = createHarness({ repoPath, boardOptions: { stateFile, worktreeRoot } })
  await h1.configure({ wipLimit: 4, autopilot: true, defaults: { template: 'frontend', mode: 'direct', role: 'designer', requires: ['vision'] } })
  const t1 = (await h1.createTask({ title: 'Persist A', goal: 'A goal' })).data.id
  const t2 = (await h1.createTask({ title: 'Persist B', goal: 'B goal' })).data.id
  const edge = await h1.createEdge(t1, t2, { deliverables: ['contract'], verifyCriteria: ['checked'] })
  h1.dispose()
  const raw = JSON.parse(readFileSync(stateFile, 'utf8'))
  // Poison the state file with stale entries bound to invalid workspace ids;
  // the reopened board must drop them instead of resurrecting a "null" board.
  const poisoned = {
    ...raw,
    boards: { ...raw.boards, null: { workspaceId: 'null', wipLimit: 3 }, undefined: { workspaceId: undefined } },
    tasks: { ...raw.tasks, 'task-0000000000': { taskId: 'task-0000000000', workspaceId: 'null', title: 'Poison', goal: 'Poison' } },
    edges: { ...raw.edges, 'edge-0000000000': { edgeId: 'edge-0000000000', workspaceId: 'null', fromTaskId: 'task-0000000000', toTaskId: 'task-0000000000' } },
  }
  writeFileSync(stateFile, JSON.stringify(poisoned, null, 2))
  const h2 = createHarness({ repoPath, boardOptions: { stateFile, worktreeRoot } })
  const board = await h2.boardStatus()
  const boardList = await h2.hub.list({ kind: 'dsh/workspace_board', view: 'full' })
  const boardIds = boardList.ok ? boardList.data.items.map(matter => matter.id) : []
  const poisonCard = await h2.cardStatus('task-0000000000')
  const cardA = await h2.cardStatus(t1)
  const cardB = await h2.cardStatus(t2)
  const edges = await h2.edges()
  check('B36', raw !== null && typeof raw === 'object'
    && boardIds.join(',') === 'ws-1' && poisonCard === undefined
    && board?.wipLimit === 4 && board?.autopilot === true
    && board?.defaults?.template === 'frontend' && board?.defaults?.role === 'designer'
    && cardA?.title === 'Persist A' && cardA?.column === 'backlog'
    && cardB?.title === 'Persist B'
    && edges.length === 1 && edges[0].id === edge.data.id
    && edges[0].spec.handoffContract.deliverables?.join(',') === 'contract'
    && JSON.stringify(cardA?.validateContract).includes('contract'),
  JSON.stringify({ wip: board?.wipLimit, cards: [cardA?.title, cardB?.title], edges: edges.length, rawKeys: Object.keys(raw ?? {}), boardIds, poisonCard }))
  h2.dispose()
}

// ═════════════════════════════════════════════════════════════════════════════
// 8. Phase 2: meta-orchestrator planning, autopilot, workspace ledger + events
// ═════════════════════════════════════════════════════════════════════════════

const ROUTING = {
  version: 1,
  currency: 'USD',
  models: {
    'acme::planner-1': {
      grades: { planning: 5, coding: 5, reasoning: 5 },
      pricing: { input: 10, output: 20, cacheRead: 1, cacheWrite: 12.5 },
    },
    'acme::planner-2': { grades: { planning: 4, coding: 5, reasoning: 5 } },
    'other::worker-1': { grades: { coding: 5, reasoning: 5, planning: 1 } },
    'meta::orchestrator-x': { grades: { planning: 5, coding: 5, reasoning: 5 }, pricing: { input: 2, output: 4 } },
  },
  roles: {
    ORCHESTRATE: [{ provider: 'acme', model: 'planner-1' }],
    EXECUTE: [{ provider: 'other', model: 'worker-1' }],
    VALIDATE: [{ provider: 'acme', model: 'planner-2' }],
  },
}

const FULL_HANDOFF = {
  deliverables: ['auth handler', 'POST /login route'],
  interfaceSpec: 'POST /login {user,pass} -> {token}',
  verifyCriteria: ['returns 401 on a wrong password'],
}

const approx = (value, expected, tolerance = 1e-9) => Math.abs(Number(value) - expected) <= tolerance

async function validateTask(h, taskId, verdict, note, tag = verdict) {
  const sessionId = (await h.cardStatus(taskId))?.sessionId
  const validatorId = `validator-${taskId}-${tag}`
  await h.addSession(validatorId, { title: `Validator ${tag}` })
  const assigned = await h.pipelineAction(sessionId, 'assign', { stage: 'VALIDATE', sessionId: validatorId })
  const recorded = await h.pipelineAction(sessionId, 'verdict', { verdict, note })
  return { assigned, recorded, validatorId }
}

function boardList(h, limit = 50) {
  return h.hub.list({ kind: 'dsh/workspace_board', view: 'full', limit })
}

{
  // B37: DAG metrics + critical path pure helper (Longest Path over estimate weights)
  const tasks = [
    { taskId: 'a', estimate: 3 },
    { taskId: 'b', estimate: 2 },
    { taskId: 'c' },
    { taskId: 'd', estimate: 4 },
  ]
  const edges = [
    { fromTaskId: 'a', toTaskId: 'c' },
    { fromTaskId: 'b', toTaskId: 'c' },
    { fromTaskId: 'c', toTaskId: 'd' },
  ]
  const metrics = dagMetrics(tasks, edges)
  const path = criticalPath(tasks, edges)
  const empty = dagMetrics([], [])
  const twoRoots = dagMetrics([{ taskId: 'p' }, { taskId: 'q' }], [])
  const selfLoop = dagMetrics([{ taskId: 's', estimate: 2 }], [{ fromTaskId: 's', toTaskId: 's' }])
  const cyclic = dagMetrics([{ taskId: 'x' }, { taskId: 'y' }], [{ fromTaskId: 'x', toTaskId: 'y' }, { fromTaskId: 'y', toTaskId: 'x' }])
  const unknownEdges = dagMetrics([{ taskId: 'm' }], [{ fromTaskId: 'm', toTaskId: 'ghost' }, { fromTaskId: 'm', toTaskId: 'm' }])
  check('B37', metrics.order.join(',') === 'a,b,c,d'
    && metrics.levels.a === 0 && metrics.levels.b === 0 && metrics.levels.c === 1 && metrics.levels.d === 2
    && metrics.maxParallelism === 2
    && metrics.criticalPath.taskIds.join(',') === 'a,c,d'
    && metrics.criticalPath.totalWeight === 8 && metrics.criticalPath.length === 3
    && path.taskIds.join(',') === 'a,c,d'
    && empty.maxParallelism === 0 && empty.order.length === 0 && empty.criticalPath.length === 0
    && twoRoots.maxParallelism === 2 && twoRoots.criticalPath.taskIds.join(',') === 'p' && twoRoots.criticalPath.totalWeight === 1
    && selfLoop.criticalPath.taskIds.join(',') === 's'
    && cyclic.order.length === 2
    && unknownEdges.order.join(',') === 'm' && unknownEdges.criticalPath.length === 1,
  JSON.stringify({ order: metrics.order, levels: metrics.levels, maxParallelism: metrics.maxParallelism, criticalPath: metrics.criticalPath, cyclic: cyclic.order }))
  h37Dispose: {
    // no harness in this block
  }

  // B38: meta-orchestrator route resolution (override → roles.ORCHESTRATE[0] → best planning grade → null)
  const norm = {
    currency: 'USD',
    models: {
      'acme::planner-1': { provider: 'acme', model: 'planner-1', grades: { planning: 4 } },
      'acme::planner-2': { provider: 'acme', model: 'planner-2', grades: { planning: 5 } },
      'other::worker': { provider: 'other', model: 'worker', grades: { coding: 5 } },
    },
    roles: { ORCHESTRATE: [{ provider: 'acme', model: 'planner-1', reasoningEffort: 'high' }] },
  }
  const override = orchestratorRoute(norm, { provider: 'meta', model: 'orchestrator-x', reasoningEffort: 'medium' })
  const fallback = orchestratorRoute(norm, null)
  const grades = orchestratorRoute({ models: norm.models, roles: {} }, null)
  const none = orchestratorRoute({ models: { 'x::y': { provider: 'x', model: 'y', grades: { coding: 5 } } }, roles: {} }, null)
  const nothing = orchestratorRoute(undefined, undefined)
  const invalidOverride = orchestratorRoute(norm, { provider: 'meta', model: '' })
  check('B38', override?.source === 'override' && override?.provider === 'meta' && override?.model === 'orchestrator-x' && override?.reasoningEffort === 'medium'
    && fallback?.source === 'default' && fallback?.provider === 'acme' && fallback?.model === 'planner-1' && fallback?.reasoningEffort === 'high'
    && grades?.provider === 'acme' && grades?.model === 'planner-2' && grades?.source === 'default'
    && none === null && nothing === null
    && invalidOverride?.provider === 'acme' && invalidOverride?.model === 'planner-1',
  JSON.stringify({ override, fallback, grades, none, invalidOverride }))
}

{
  // B39–B43: request_plan, orchestrator task/edge creation, contract lock gate,
  // and the default human-approval flow.
  const root = tempRoot()
  const repoPath = makeRepo(join(root, 'repo'))
  const h = createHarness({ repoPath, boardOptions: { modelRouting: ROUTING } })
  await h.addSession('orch-explicit', { title: 'Explicit orchestrator' })

  const conf1 = await h.configure({ metaOrchestratorModel: { provider: 'acme', model: 'planner-2', reasoningEffort: 'high' } })
  const st1 = await h.boardStatus()
  const badModel = await h.configure({ metaOrchestratorModel: { provider: '', model: 'm' } })
  const badField = await h.configure({ metaOrchestratorModel: { provider: 'acme', model: 'planner-1', extra: true } })
  const badSession = await h.configure({ metaOrchestratorSessionId: 42 })
  const conf2 = await h.configure({ metaOrchestratorModel: null, metaOrchestratorSessionId: 'orch-explicit' })
  const st2 = await h.boardStatus()
  const spec2 = (await h.hub.get(makeUri('workspace_board', 'ws-1'), { view: 'full' }))?.data?.spec
  check('B39', conf1.ok === true && conf1.data.changed.includes('metaOrchestratorModel')
    && st1?.metaOrchestrator?.bound === false && st1?.metaOrchestrator?.status === 'unbound'
    && st1?.metaOrchestrator?.model?.source === 'override' && st1?.metaOrchestrator?.model?.provider === 'acme'
    && st1?.metaOrchestrator?.model?.model === 'planner-2' && st1?.metaOrchestrator?.model?.reasoningEffort === 'high'
    && st1?.metaOrchestrator?.routeSource === 'override'
    && st1?.metaOrchestrator?.overrideModel?.model === 'planner-2'
    && badModel.ok === false && badModel.code === 'INVALID_ARGUMENT'
    && badField.ok === false && badField.code === 'INVALID_ARGUMENT'
    && badSession.ok === false && badSession.code === 'INVALID_ARGUMENT'
    && conf2.ok === true && conf2.data.changed.includes('metaOrchestratorSessionId') && conf2.data.changed.includes('metaOrchestratorModel')
    && st2?.metaOrchestrator?.bound === true && st2?.metaOrchestrator?.sessionId === 'orch-explicit'
    && st2?.metaOrchestrator?.status === 'ready'
    && st2?.metaOrchestrator?.model?.source === 'default' && st2?.metaOrchestrator?.model?.provider === 'acme'
    && st2?.metaOrchestrator?.model?.model === 'planner-1' && st2?.metaOrchestrator?.overrideModel === null
    && spec2?.metaOrchestratorSessionId === 'orch-explicit' && spec2?.metaOrchestratorModel === null,
  JSON.stringify({ c1: conf1.data?.changed, m1: st1?.metaOrchestrator, bad: [badModel.code, badField.code, badSession.code], m2: st2?.metaOrchestrator, spec2 }))

  // clear the explicit binding before B40 to exercise automatic session creation
  await h.configure({ metaOrchestratorSessionId: null })

  // B40: request_plan creates/binds the orchestrator session, selects the route and prompts
  const badGoal = await h.boardAction('request_plan', { goal: '   ' })
  const req = await h.boardAction('request_plan', { goal: 'Ship the login feature' })
  const s40 = await h.boardStatus()
  const prompt40 = h.prompts[0]
  const promptText40 = promptTextOf(prompt40)
  const again = await h.boardAction('request_plan', { goal: 'Another goal' })
  check('B40', badGoal.ok === false && badGoal.code === 'INVALID_ARGUMENT'
    && req.ok === true && /^plan-[0-9a-f]{10}$/.test(req.data.planId)
    && req.data.status === 'planning' && req.data.goal === 'Ship the login feature'
    && req.data.modelRoute?.provider === 'acme' && req.data.modelRoute?.model === 'planner-1' && req.data.modelRoute?.source === 'default'
    && h.created.length === 1 && h.created[0].sessionId === req.data.sessionId && h.created[0].cwd === repoPath
    && h.attached.includes(req.data.sessionId)
    && h.modelSelections.length === 1 && h.modelSelections[0].sessionId === req.data.sessionId
    && h.modelSelections[0].route?.provider === 'acme' && h.modelSelections[0].route?.model === 'planner-1'
    && h.prompts.length === 1 && prompt40.sessionId === req.data.sessionId
    && promptText40.includes('[Workspace Meta-Orchestrator]')
    && promptText40.includes('Workspace: ws-1') && promptText40.includes('Goal: Ship the login feature')
    && promptText40.includes('Task isolation') && promptText40.includes('repository-relative paths')
    && promptText40.includes('never include the workspace base checkout absolute path')
    && promptText40.includes('pending human approval') && promptText40.includes('submit_plan')
    && promptText40.includes('Forbidden') && promptText40.includes('accept_and_merge')
    && s40?.plan?.planId === req.data.planId && s40?.plan?.status === 'planning' && s40?.plan?.pending === false
    && s40?.metaOrchestrator?.bound === true && s40?.metaOrchestrator?.sessionId === req.data.sessionId
    && s40?.metaOrchestrator?.status === 'planning' && s40?.metaOrchestrator?.lastGoal === 'Ship the login feature'
    && s40?.metaOrchestrator?.model?.provider === 'acme' && s40?.metaOrchestrator?.model?.source === 'default'
    && again.ok === false && again.code === 'CONFLICT' && /already preparing a plan/i.test(again.message ?? ''),
  JSON.stringify({ req: req.data, created: h.created.length, attached: h.attached, promptHead: promptText40.slice(0, 90), again: again.code, meta: s40?.metaOrchestrator?.status }))

  // B41: orchestrator builds the DAG (cards + edges); plan tracking, aggregates and cycle guards
  const aRes = await h.createTask({ title: 'Build auth API', goal: 'POST /login returns a token', priority: 5, estimate: 3 }, AI)
  const bRes = await h.createTask({ title: 'Build session store', goal: 'persist tokens per user', priority: 1, estimate: 2 }, AI)
  const cRes = await h.createTask({ title: 'Integrate auth flow', goal: 'login page calls auth API', priority: 0, estimate: 1 }, AI)
  const aId = aRes.data.id
  const bId = bRes.data.id
  const cId = cRes.data.id
  const e1Res = await h.createEdge(aId, cId, FULL_HANDOFF, AI)
  const e1Id = e1Res.data?.id
  const aCard = await h.cardStatus(aId)
  const bCard = await h.cardStatus(bId)
  const cCard = await h.cardStatus(cId)
  const aContract = (await h.cardStatus(aId))?.validateContract
  const planTask = await h.boardStatus()
  const cycle = await h.createEdge(cId, aId, FULL_HANDOFF, AI)
  const duplicate = await h.createEdge(aId, cId, FULL_HANDOFF, AI)
  const selfEdge = await h.createEdge(aId, aId, {}, AI)
  const aiAccept = await h.acceptMerge(aId, AI)
  const aiApprove = await h.boardAction('approve_plan', {}, AI)
  const aiEmergency = await h.boardAction('emergency_stop_all', {}, AI)
  check('B41', aRes.ok === true && bRes.ok === true && cRes.ok === true
    && aCard?.createdBy === 'meta_orchestrator' && bCard?.createdBy === 'meta_orchestrator' && cCard?.createdBy === 'meta_orchestrator'
    && aCard?.planId === req.data.planId && aCard?.planApproved === false && aCard?.column === 'backlog'
    && aCard?.estimate === 3 && bCard?.estimate === 2 && cCard?.estimate === 1
    && e1Res.ok === true && /^edge-[0-9a-f]{10}$/.test(e1Id ?? '')
    && aContract?.output?.includes('auth handler') && aContract?.output?.includes('POST /login route')
    && aContract?.acceptance?.includes('returns 401 on a wrong password')
    && aContract?.input?.includes('POST /login {user,pass} -> {token}')
    && Object.keys(cCard?.validateContract ?? {}).length === 0
    && planTask?.plan?.taskIds?.length === 3 && planTask?.plan?.edgeIds?.includes(e1Id)
    && planTask?.dagOrder?.length === 3
    && planTask?.criticalPath?.taskIds?.join(',') === [aId, cId].join(',')
    && planTask?.criticalPath?.totalWeight === 4 && planTask?.maxParallelism === 2
    && cycle.ok === false && cycle.code === 'PRECONDITION_FAILED' && /dependency cycle/i.test(cycle.message ?? '')
    && duplicate.ok === false && duplicate.code === 'CONFLICT'
    && selfEdge.ok === false && selfEdge.code === 'INVALID_ARGUMENT'
    && aiAccept.ok === false && aiAccept.code === 'PERMISSION_DENIED'
    && aiApprove.ok === false && aiApprove.code === 'PERMISSION_DENIED'
    && aiEmergency.ok === false && aiEmergency.code === 'PERMISSION_DENIED',
  JSON.stringify({ aCard: [aCard?.createdBy, aCard?.planId, aCard?.estimate, aCard?.column], e1: e1Id, contract: aContract, cContract: cCard?.validateContract, plan: planTask?.plan?.taskIds, cycle: [cycle.code, cycle.message], dup: duplicate.code, self: selfEdge.code, ai: [aiAccept.code, aiApprove.code, aiEmergency.code] }))

  // B42: submit_plan enforces locked, non-empty contracts; locking + contract edits sync upstream
  const e2Res = await h.createEdge(bId, cId, {}, AI)
  const e2Id = e2Res.data?.id
  const unlockedSubmit = await h.boardAction('submit_plan', {}, AI)
  const lock1 = await h.invoke(h.edgeUri(e1Id), 'lock', {}, AI)
  const lock2 = await h.invoke(h.edgeUri(e2Id), 'lock', {}, AI)
  const emptySubmit = await h.boardAction('submit_plan', {}, AI)
  const unlock2 = await h.invoke(h.edgeUri(e2Id), 'unlock', {}, AI)
  const contractPatch = await h.hub.update(h.edgeUri(e2Id), {
    handoffContract: {
      deliverables: ['session store module'],
      interfaceSpec: 'issue tokens via session store',
      verifyCriteria: ['token validated on each request'],
    },
  }, AI)
  const relock2 = await h.invoke(h.edgeUri(e2Id), 'lock', {}, AI)
  const aCard2 = await h.cardStatus(aId)
  const bCard2 = await h.cardStatus(bId)
  const cCard2 = await h.cardStatus(cId)
  const submit = await h.boardAction('submit_plan', {}, AI)
  const afterSubmit = await h.boardStatus()
  check('B42', unlockedSubmit.ok === false && unlockedSubmit.code === 'PRECONDITION_FAILED'
    && /is not locked/i.test(unlockedSubmit.message ?? '')
    && Array.isArray(unlockedSubmit.details?.unlocked) && unlockedSubmit.details.unlocked.includes(e1Id) && unlockedSubmit.details.unlocked.includes(e2Id)
    && lock1.ok === true && lock1.data?.lockedBy === 'meta_orchestrator'
    && lock2.ok === true && lock2.data?.lockedBy === 'meta_orchestrator'
    && emptySubmit.ok === false && emptySubmit.code === 'PRECONDITION_FAILED'
    && /is empty/i.test(emptySubmit.message ?? '')
    && Array.isArray(emptySubmit.details?.empty) && emptySubmit.details.empty.join(',') === e2Id
    && unlock2.ok === true && unlock2.data?.locked === false
    && contractPatch.ok === true && contractPatch.data?.changed?.includes('handoffContract')
    && relock2.ok === true && relock2.data?.lockedBy === 'meta_orchestrator'
    && aCard2?.validateContract?.output?.includes('auth handler') && aCard2?.validateContract?.output?.includes('POST /login route')
    && aCard2?.validateContract?.output?.includes('session store module') === false
    && bCard2?.validateContract?.acceptance?.includes('token validated on each request')
    && bCard2?.validateContract?.output?.includes('session store module')
    && bCard2?.validateContract?.input?.includes('issue tokens via session store')
    && Object.keys(cCard2?.validateContract ?? {}).length === 0
    && submit.ok === true && submit.data?.pending === true && submit.data?.autoStarted === false
    && submit.data?.plan?.status === 'pending'
    && h.created.length === 1
    && afterSubmit?.metaOrchestrator?.status === 'awaiting_approval'
    && afterSubmit?.orchestratorEvents?.length === 0,
  JSON.stringify({ unlocked: unlockedSubmit.details, lock: [lock1.data?.lockedBy, lock2.data?.lockedBy, lock1.code, lock2.code], empty: emptySubmit.details, unlock: unlock2.data, patch: contractPatch.data?.changed ?? contractPatch.data, contractA: aCard2?.validateContract, contractB: bCard2?.validateContract, submit: submit.data?.plan?.status, events: afterSubmit?.orchestratorEvents?.length }))

  // B43: default mode parks the plan; a human approves; approved plan starts dependency-ready roots by priority
  const plan43 = afterSubmit?.plan
  const aiApprove43 = await h.boardAction('approve_plan', {}, AI)
  const aiDismiss43 = await h.boardAction('dismiss_plan', {}, AI)
  const approve = await h.boardAction('approve_plan', {}, HUMAN)
  const afterApprove = await h.boardStatus()
  const aAfter = await h.cardStatus(aId)
  const bAfter = await h.cardStatus(bId)
  const cAfter = await h.cardStatus(cId)
  const approveAgain = await h.boardAction('approve_plan', {}, HUMAN)
  const lateDismiss = await h.boardAction('dismiss_plan', {}, HUMAN)
  check('B43', plan43?.pending === true && plan43?.summary?.taskCount === 3 && plan43?.summary?.edgeCount === 2
    && plan43?.summary?.maxParallelism === 2
    && plan43?.summary?.criticalPath?.taskIds?.join(',') === [aId, cId].join(',')
    && plan43?.summary?.criticalPath?.totalWeight === 4
    && plan43?.summary?.risks?.length === 1
    && plan43?.summary?.risks?.[0]?.includes('time constraints are not active')
    && plan43?.summary?.lockedContracts === 2 && plan43?.summary?.totalContracts === 2
    && plan43?.summary?.wipLimit === 3 && plan43?.summary?.autopilot === false
    && plan43?.criticalPath?.taskIds?.join(',') === [aId, cId].join(',')
    && plan43?.taskCount === 3 && plan43?.edgeCount === 2
    && aiApprove43.ok === false && aiApprove43.code === 'PERMISSION_DENIED'
    && aiDismiss43.ok === false && aiDismiss43.code === 'PERMISSION_DENIED'
    && approve.ok === true && approve.data?.approved === true
    && approve.data?.plan?.status === 'approved' && approve.data?.plan?.pending === false
    && approve.data?.plan?.decidedBy === 'human'
    && approve.data?.downstream?.started?.length === 2 && approve.data?.downstream?.queued?.length === 0
    && approve.data?.downstream?.failed?.length === 0
    && approve.data?.downstream?.started?.map(item => item.taskId).join(',') === [aId, bId].join(',')
    && h.created.length === 3
    && aAfter?.column === 'running' && aAfter?.sessionId !== null && aAfter?.planApproved === true
    && bAfter?.column === 'running' && bAfter?.sessionId !== null
    && cAfter?.column === 'backlog' && cAfter?.sessionId === null && cAfter?.planApproved === true
    && afterApprove?.plan?.status === 'approved' && afterApprove?.metaOrchestrator?.status === 'running'
    && afterApprove?.columns?.running === 2 && afterApprove?.columns?.backlog === 1
    && approveAgain.ok === true && approveAgain.data?.alreadyApproved === true && approveAgain.data?.downstream?.started?.length === 0
    && lateDismiss.ok === false && lateDismiss.code === 'PRECONDITION_FAILED'
    && h.prompts.filter(prompt => promptTextOf(prompt).includes('[Workspace Meta-Orchestrator]')).length === 1,
  JSON.stringify({ summary: plan43?.summary, approve: [approve.data?.plan?.status, approve.data?.downstream?.started?.map(i => i.taskId)], after: { a: aAfter?.column, b: bAfter?.column, c: cAfter?.column }, created: h.created.length, again: approveAgain.data?.alreadyApproved, lateDismiss: lateDismiss.code }))
  h.dispose()
}

{
  // B44: autopilot starts dependency-ready roots as soon as the plan is submitted
  const root = tempRoot()
  const repoPath = makeRepo(join(root, 'repo'))
  const h = createHarness({ repoPath, boardOptions: { modelRouting: ROUTING } })
  await h.configure({ autopilot: true })
  const req = await h.boardAction('request_plan', { goal: 'Ship autopilot release' })
  const r1 = (await h.createTask({ title: 'Parallel branch A', goal: 'A result', priority: 1, estimate: 4 }, AI)).data.id
  const r2 = (await h.createTask({ title: 'Parallel branch B', goal: 'B result', priority: 9, estimate: 2 }, AI)).data.id
  const d = (await h.createTask({ title: 'Merge branches', goal: 'combined result', priority: 0, estimate: 1 }, AI)).data.id
  const e1 = (await h.createEdge(r1, d, FULL_HANDOFF, AI)).data.id
  const e2 = (await h.createEdge(r2, d, FULL_HANDOFF, AI)).data.id
  await h.invoke(h.edgeUri(e1), 'lock', {}, AI)
  await h.invoke(h.edgeUri(e2), 'lock', {}, AI)
  const submit = await h.boardAction('submit_plan', {}, AI)
  const st = await h.boardStatus()
  const c1 = await h.cardStatus(r1)
  const c2 = await h.cardStatus(r2)
  const cd = await h.cardStatus(d)
  check('B44', req.ok === true && submit.ok === true && submit.data?.autoStarted === true
    && submit.data?.plan?.status === 'auto_started' && submit.data?.plan?.pending === false
    && submit.data?.plan?.decidedBy === 'auto'
    && submit.data?.downstream?.started?.length === 2
    && submit.data?.downstream?.started?.map(item => item.taskId).join(',') === [r2, r1].join(',')
    && submit.data?.plan?.summary?.criticalPath?.taskIds?.join(',') === [r1, d].join(',')
    && submit.data?.plan?.summary?.criticalPath?.totalWeight === 5
    && h.created.length === 3
    && c1?.column === 'running' && c1?.sessionId !== null
    && c2?.column === 'running' && c2?.sessionId !== null
    && cd?.column === 'backlog' && cd?.sessionId === null && cd?.planApproved === true
    && st?.columns?.running === 2 && st?.columns?.backlog === 1
    && st?.metaOrchestrator?.status === 'running' && st?.plan?.status === 'auto_started'
    && h.prompts.filter(prompt => promptTextOf(prompt).includes('[Workspace Meta-Orchestrator]')).length === 1,
  JSON.stringify({ started: submit.data?.downstream?.started?.map(i => i.taskId), cp: submit.data?.plan?.summary?.criticalPath, created: h.created.length, cols: st?.columns, meta: st?.metaOrchestrator?.status }))
  h.dispose()
}

{
  // B45: human approval respects wipLimit + priority; accept_and_merge auto-starts the queued successor
  const root = tempRoot()
  const repoPath = makeRepo(join(root, 'repo'))
  const h = createHarness({ repoPath, boardOptions: { modelRouting: ROUTING } })
  await h.configure({ wipLimit: 1 })
  await h.boardAction('request_plan', { goal: 'Ship wip-limited release' })
  const p1 = (await h.createTask({ title: 'Auth API', goal: 'POST /login works', priority: 9, estimate: 2 }, AI)).data.id
  const p2 = (await h.createTask({ title: 'Session store', goal: 'persist tokens', priority: 5, estimate: 2 }, AI)).data.id
  const p3 = (await h.createTask({ title: 'Integrate UI', goal: 'login page uses API', priority: 0, estimate: 1 }, AI)).data.id
  const edge = (await h.createEdge(p1, p3, FULL_HANDOFF, AI)).data.id
  await h.invoke(h.edgeUri(edge), 'lock', {}, AI)
  const submit = await h.boardAction('submit_plan', {}, AI)
  const approve = await h.boardAction('approve_plan', {}, HUMAN)
  const s45 = await h.boardStatus()
  const dbg45 = { cols: s45?.columns, wip: [s45?.wipCount, s45?.wipLimit], ids: s45?.taskIdsByColumn, cards: (await h.cards()).map(c => [c.id, c.status?.taskId, c.status?.column, c.status?.legacy, c.status?.queued, c.status?.queueReason, c.status?.title]), downstream: approve.data?.downstream }
  const c1 = await h.cardStatus(p1)
  const c2 = await h.cardStatus(p2)
  const c3 = await h.cardStatus(p3)
  const merges = await validateTask(h, p1, 'pass', 'API reviewed', 'pass')
  const accepted = await h.acceptMerge(p1)
  const s45b = await h.boardStatus()
  const c2After = await h.cardStatus(p2)
  const c3After = await h.cardStatus(p3)
  const c1After = await h.cardStatus(p1)
  check('B45', submit.ok === true && submit.data?.pending === true
    && approve.ok === true && approve.data?.approved === true
    && approve.data?.downstream?.started?.length === 1 && approve.data?.downstream?.started?.[0]?.taskId === p1
    && approve.data?.downstream?.queued?.length === 1 && approve.data?.downstream?.queued?.[0]?.taskId === p2
    && approve.data?.downstream?.failed?.length === 0
    && s45?.wipCount === 1 && s45?.columns?.running === 1 && s45?.columns?.ready_queued === 1 && s45?.columns?.backlog === 1
    && c1?.column === 'running' && c2?.column === 'ready_queued' && c2?.queued === true && c2?.queueReason === 'wip_limit' && c2?.sessionId === null
    && c3?.column === 'backlog' && c3?.queued === false && c3?.sessionId === null
    && merges.recorded.ok === true && accepted.ok === true && accepted.data?.merged === true
    && accepted.data?.downstream?.started?.length === 1 && accepted.data?.downstream?.started?.[0]?.taskId === p2
    && accepted.data?.downstream?.queued?.length === 1 && accepted.data?.downstream?.queued?.[0]?.taskId === p3
    && c1After?.column === 'archived' && c1After?.merged === true
    && c2After?.column === 'running' && c2After?.sessionId !== null && c2After?.queued === false
    && c3After?.column === 'ready_queued' && c3After?.queued === true && c3After?.queueReason === 'wip_limit' && c3After?.sessionId === null
    && s45b?.wipCount === 1 && s45b?.columns?.running === 1 && s45b?.columns?.ready_queued === 1 && s45b?.columns?.backlog === 0
    && h.created.length === 3,
  JSON.stringify({ approve: { started: approve.data?.downstream?.started?.map(i => i.taskId), queued: approve.data?.downstream?.queued }, cols: s45?.columns, accept: { started: accepted.data?.downstream?.started?.map(i => i.taskId), queued: accepted.data?.downstream?.queued }, after: { p2: c2After?.column, p3: [c3After?.column, c3After?.queueReason] }, created: h.created.length }))
  h.dispose()
}

{
  // B46: dismiss_plan parks the plan; a new plan can be requested and only its cards are approved
  const root = tempRoot()
  const repoPath = makeRepo(join(root, 'repo'))
  const h = createHarness({ repoPath, boardOptions: { modelRouting: ROUTING } })
  await h.boardAction('request_plan', { goal: 'First draft' })
  const t1 = (await h.createTask({ title: 'Draft card', goal: 'first attempt', priority: 5 }, AI)).data.id
  const submit1 = await h.boardAction('submit_plan', {}, AI)
  const dismissed = await h.boardAction('dismiss_plan', {}, HUMAN)
  const dismissedAgain = await h.boardAction('dismiss_plan', {}, HUMAN)
  const approveAfterDismiss = await h.boardAction('approve_plan', {}, HUMAN)
  const submitAfterDismiss = await h.boardAction('submit_plan', {}, AI)
  const stDismissed = await h.boardStatus()
  const req2 = await h.boardAction('request_plan', { goal: 'Second plan' })
  const t2 = (await h.createTask({ title: 'Second card', goal: 'second attempt', priority: 7 }, AI)).data.id
  const submit2 = await h.boardAction('submit_plan', {}, AI)
  const approve2 = await h.boardAction('approve_plan', {}, HUMAN)
  const c1 = await h.cardStatus(t1)
  const c2 = await h.cardStatus(t2)
  check('B46', submit1.ok === true && submit1.data?.pending === true && t1 !== t2
    && dismissed.ok === true && dismissed.data?.dismissed === true && dismissed.data?.plan?.status === 'dismissed'
    && dismissed.data?.plan?.decidedBy === 'human'
    && dismissedAgain.ok === true && dismissedAgain.data?.alreadyDismissed === true
    && stDismissed?.plan?.status === 'dismissed' && stDismissed?.plan?.pending === false
    && approveAfterDismiss.ok === false && approveAfterDismiss.code === 'PRECONDITION_FAILED'
    && /not pending approval/i.test(approveAfterDismiss.message ?? '')
    && submitAfterDismiss.ok === false && submitAfterDismiss.code === 'PRECONDITION_FAILED' && /dismissed/i.test(submitAfterDismiss.message ?? '')
    && req2.ok === true && req2.data?.planId !== submit1.data?.plan?.planId && req2.data?.status === 'planning'
    && submit2.ok === true && submit2.data?.pending === true
    && submit2.data?.plan?.taskIds?.join(',') === t2
    && approve2.ok === true && approve2.data?.downstream?.started?.length === 1 && approve2.data?.downstream?.started?.[0]?.taskId === t2
    && c1?.column === 'backlog' && c1?.planApproved === false && c1?.sessionId === null
    && c2?.column === 'running' && c2?.planApproved === true && c2?.planId === req2.data.planId
    && h.created.length === 2,
  JSON.stringify({ submit1: submit1.data?.plan?.status, dismissed: dismissed.data?.plan?.status, again: dismissedAgain.data?.alreadyDismissed, approveAfter: approveAfterDismiss.code, submitAfter: submitAfterDismiss.message, req2: req2.data?.status, approve2: approve2.data?.downstream?.started?.map(i => i.taskId), c1: [c1?.column, c1?.planApproved], c2: [c2?.column, c2?.planId === req2.data?.planId], created: h.created.length }))
  h.dispose()
}

{
  // B47–B48: orchestrator usage counts toward the workspace ledger (and can exhaust it),
  // budget reset/recovery starts queued tasks, and validation/rework events reach the orchestrator.
  const root = tempRoot()
  const repoPath = makeRepo(join(root, 'repo'))
  const h = createHarness({ repoPath, boardOptions: { modelRouting: ROUTING } })
  await h.configure({ autopilot: true, workspaceBudget: { maxCost: 0.001, maxFreshTokens: 100 } })
  const req = await h.boardAction('request_plan', { goal: 'Compound demand with orchestrator cost' })
  const orchId = req.data.sessionId

  // B47 part 1: orchestrator event usage alone exceeds the tiny workspace budget
  h.pushEvents(orchId, [assistantEvent({ inputTokens: 100, outputTokens: 50, source: { provider: 'acme', model: 'planner-1' } })])
  const u1 = await h.boardStatus()
  const pRes = await h.createTask({ title: 'Prep payload', goal: 'prepare payload', priority: 2, estimate: 1 }, AI)
  const qRes = await h.createTask({ title: 'Prep schema', goal: 'prepare schema', priority: 1, estimate: 1 }, AI)
  const pId = pRes.data.id
  const qId = qRes.data.id
  const submit = await h.boardAction('submit_plan', {}, AI)
  const createdAfterSubmit = h.created.length
  const pausedStatus = await h.boardStatus()
  const cp = await h.cardStatus(pId)
  const cq = await h.cardStatus(qId)
  const raised = await h.configure({ workspaceBudget: { maxCost: 2, maxFreshTokens: 100000 }, resetBudgetUsed: true })
  const resumed = await h.boardAction('resume_all', {}, HUMAN)
  const running = await h.boardStatus()
  h.pushEvents(orchId, [assistantEvent({ inputTokens: 200, outputTokens: 0, source: { provider: 'acme', model: 'planner-1' } })])
  const u2 = await h.boardStatus()
  check('B47', u1?.budget?.costUsed === 0.002 && u1?.budget?.freshTokensUsed === 150
    && u1?.budget?.orchestrator?.costUsed === 0.002 && u1?.budget?.orchestrator?.freshTokensUsed === 150
    && u1?.budget?.costExceeded === true && u1?.budget?.tokensExceeded === true && u1?.budget?.exceeded === true
    && u1?.metaOrchestrator?.usage?.costUsed === 0.002 && u1?.metaOrchestrator?.usage?.freshTokensUsed === 150
    && submit.ok === true && submit.data?.autoStarted === true
    && submit.data?.downstream?.started?.length === 0 && submit.data?.downstream?.queued?.length === 2
    && submit.data?.downstream?.queued?.map(item => item.taskId).sort().join(',') === [pId, qId].sort().join(',')
    && submit.data?.downstream?.queued?.every(item => item.reason === 'budget')
    && pausedStatus?.paused === true && pausedStatus?.pausedBy === 'auto' && pausedStatus?.budgetPaused === true
    && pausedStatus?.pauseReason === 'workspace budget exhausted'
    && pausedStatus?.plan?.status === 'auto_started' && pausedStatus?.plan?.pending === false
    && cp?.column === 'ready_queued' && cp?.queued === true && cp?.queueReason === 'budget' && cp?.sessionId === null
    && cq?.column === 'ready_queued' && cq?.queued === true && cq?.queueReason === 'budget' && cq?.sessionId === null
    && createdAfterSubmit === 1
    && raised.ok === true && raised.data?.changed?.includes('budgetBaseline')
    && resumed.ok === true && resumed.data?.downstream?.started?.length === 2
    && running?.paused === false && running?.budgetPaused === false && running?.budget?.costUsed === 0
    && running?.budget?.freshTokensUsed === 0
    && running?.budget?.baseline?.costUsed === 0.002 && running?.budget?.baseline?.freshTokensUsed === 150
    && running?.budget?.orchestrator?.costUsed === 0.002 && running?.budget?.orchestrator?.freshTokensUsed === 150
    && running?.columns?.running === 2
    && u2?.budget?.costUsed === 0.002 && u2?.budget?.freshTokensUsed === 200
    && u2?.budget?.orchestrator?.costUsed === 0.004 && u2?.budget?.orchestrator?.freshTokensUsed === 350
    && u2?.metaOrchestrator?.usage?.freshTokensUsed === 350,
  JSON.stringify({ u1: { cost: u1?.budget?.costUsed, fresh: u1?.budget?.freshTokensUsed, orch: u1?.budget?.orchestrator, exceeded: u1?.budget?.exceeded }, submit: submit.data?.downstream, paused: [pausedStatus?.paused, pausedStatus?.pausedBy, pausedStatus?.budgetPaused], created: h.created.length, resumed: resumed.data?.downstream?.started?.map(i => i.taskId), running: { paused: running?.paused, cost: running?.budget?.costUsed, fresh: running?.budget?.freshTokensUsed, base: running?.budget?.baseline, cols: running?.columns }, u2: { cost: u2?.budget?.costUsed, fresh: u2?.budget?.freshTokensUsed, orch: u2?.budget?.orchestrator } }))

  // B48: send_back events are notified and deduplicated; round 2 adds rework_needed; pass then merges
  const promptsBefore = h.prompts.length
  await validateTask(h, pId, 'send_back', 'missing error cases', 'sb1')
  const earlyAccept = await h.acceptMerge(pId)
  const ev1 = await h.boardStatus()
  const promptsAfterAccept = h.prompts.length
  const eventPrompt1 = h.prompts.at(-1)
  const earlyAgain = await h.acceptMerge(pId)
  const ev2 = await h.boardStatus()
  const promptsAfterFirst = h.prompts.length
  await validateTask(h, pId, 'send_back', 'still missing error cases', 'sb2')
  const secondAccept = await h.acceptMerge(pId)
  const ev3 = await h.boardStatus()
  const events3 = ev3?.orchestratorEvents ?? []
  const eventPrompt2 = h.prompts.at(-1)
  const passRes = await validateTask(h, pId, 'pass', 'error cases covered', 'pass')
  const merged = await h.acceptMerge(pId)
  const afterMerge = await h.boardStatus()
  const pAfter = await h.cardStatus(pId)
  check('B48', earlyAccept.ok === false && earlyAccept.code === 'PRECONDITION_FAILED'
    && earlyAccept.details?.verdict === 'send_back'
    && ev1?.orchestratorEvents?.length === 1
    && ev1.orchestratorEvents[0].kind === 'validation_failed' && ev1.orchestratorEvents[0].taskId === pId
    && ev1.orchestratorEvents[0].round === 1
    && ev1.orchestratorEvents[0].message.includes('missing error cases')
    && ev1.orchestratorEvents[0].message.includes('round 1')
    && ev1.orchestratorEvents[0].notifiedAt !== null && ev1.orchestratorEvents[0].notifyError === undefined
    && ev1.orchestratorEvents[0].key === `validation_failed:${pId}:1`
    && promptsAfterAccept === promptsBefore + 1
    && promptTextOf(eventPrompt1).includes('[Workspace orchestrator event]')
    && promptTextOf(eventPrompt1).includes('validation_failed') && promptTextOf(eventPrompt1).includes('Prep payload')
    && promptTextOf(eventPrompt1).includes('missing error cases')
    && earlyAgain.ok === false && earlyAgain.code === 'PRECONDITION_FAILED'
    && ev2?.orchestratorEvents?.length === 1 && promptsAfterFirst === promptsAfterAccept
    && secondAccept.ok === false && secondAccept.code === 'PRECONDITION_FAILED'
    && events3.length === 3
    && events3.map(record => record.kind).sort().join(',') === ['rework_needed', 'validation_failed', 'validation_failed'].sort().join(',')
    && events3.find(record => record.kind === 'validation_failed' && record.round === 2)?.key === `validation_failed:${pId}:2`
    && events3.find(record => record.kind === 'rework_needed')?.round === 2
    && events3.find(record => record.kind === 'rework_needed')?.message.includes('rework round 2')
    && events3.every(record => record.notifiedAt !== null)
    && h.prompts.length === promptsBefore + 3
    && promptTextOf(eventPrompt2).includes('rework_needed')
    && passRes.recorded.ok === true && merged.ok === true && merged.data?.merged === true
    && pAfter?.column === 'archived' && pAfter?.merged === true
    && afterMerge?.orchestratorEvents?.length === 3
    && afterMerge?.metaOrchestrator?.sessionId === orchId,
  JSON.stringify({ early: [earlyAccept.code, earlyAccept.details, earlyAccept.message], events1: ev1?.orchestratorEvents?.map(r => [r.kind, r.round, r.key, r.notifiedAt !== null]), again: ev2?.orchestratorEvents?.length, prompts: h.prompts.length - promptsBefore, events3: events3.map(r => [r.kind, r.round, r.key]), merged: [merged.ok, merged.data?.merged], pAfter: pAfter?.column }))
  h.dispose()
}

{
  // B49: a merge conflict notifies the orchestrator with the conflicting files
  const root = tempRoot()
  const repoPath = makeRepo(join(root, 'repo'))
  commitFile(repoPath, 'shared.txt', 'base\n', 'add shared file')
  const h = createHarness({ repoPath, boardOptions: { modelRouting: ROUTING } })
  await h.configure({ autopilot: true })
  await h.boardAction('request_plan', { goal: 'Ship conflicting branches' })
  const aId = (await h.createTask({ title: 'Branch A', goal: 'edit shared', priority: 2, estimate: 2 }, AI)).data.id
  const bId = (await h.createTask({ title: 'Branch B', goal: 'independent work', priority: 1, estimate: 1 }, AI)).data.id
  const submit = await h.boardAction('submit_plan', {}, AI)
  const wtA = join(h.worktreeRoot, 'ws-1', aId)
  commitFile(wtA, 'shared.txt', 'branch change\n', 'branch edits shared')
  commitFile(repoPath, 'shared.txt', 'main change\n', 'main edits shared')
  await validateTask(h, aId, 'pass', 'branch reviewed', 'pass')
  const promptsBefore = h.prompts.length
  const conflict = await h.acceptMerge(aId)
  const st = await h.boardStatus()
  const events = st?.orchestratorEvents ?? []
  const card = await h.cardStatus(aId)
  const prompt = h.prompts.at(-1)
  check('B49', submit.ok === true && submit.data?.autoStarted === true && submit.data?.downstream?.started?.length === 2
    && events.length === 1 && events[0].kind === 'merge_conflict' && events[0].taskId === aId
    && events[0].message.includes('conflicted') && events[0].message.includes('shared.txt')
    && events[0].message.includes('pm/task-')
    && events[0].notifiedAt !== null
    && /^merge_conflict:/.test(events[0].key)
    && h.prompts.length === promptsBefore + 1
    && promptTextOf(prompt).includes('[Workspace orchestrator event]')
    && promptTextOf(prompt).includes('merge_conflict') && promptTextOf(prompt).includes('Branch A')
    && conflict.ok === false && conflict.code === 'CONFLICT' && conflict.retryable === false
    && conflict.details?.conflictFiles?.includes('shared.txt')
    && /conflicted/i.test(conflict.message ?? '') && /Resolve the conflict manually/i.test(conflict.hint ?? '')
    && card?.column === 'human_review' && card?.worktree?.status === 'conflict'
    && card?.worktree?.conflictFiles?.includes('shared.txt')
    && git(repoPath, ['status', '--porcelain']) === ''
    && git(repoPath, ['branch', '--list', `pm/task-${aId}`]).trim().length > 0,
  JSON.stringify({ started: submit.data?.downstream?.started?.length, events: events.map(r => [r.kind, r.message, r.key]), prompts: h.prompts.length - promptsBefore, conflict: [conflict.code, conflict.retryable, conflict.details], wt: card?.worktree?.status, column: card?.column }))
  h.dispose()
}

{
  // B50: orchestrator session history — binding/replacing the orchestrator never
  // turns an older or newly replaced orchestrator session into a legacy card.
  const root = tempRoot()
  const repoPath = makeRepo(join(root, 'repo'))
  const h = createHarness({ repoPath, boardOptions: { modelRouting: ROUTING } })
  h.addSession('orch-old', { title: 'Old orchestrator', workspaceId: 'ws-1', lane: 'IDLE' })
  const launched = await h.pipelineAction('orch-old', 'launch', { goal: 'Old orchestrator goal', mode: 'orchestrate', template: 'coding' })
  const before = (await h.cards()).filter(matter => matter.status?.legacy === true)
  await h.configure({ metaOrchestratorSessionId: 'orch-old' })
  const bound = (await h.cards()).filter(matter => matter.status?.legacy === true)
  const stBound = await h.boardStatus()
  await h.configure({ metaOrchestratorSessionId: 'orch-new' })
  const replaced = (await h.cards()).filter(matter => matter.status?.legacy === true)
  const stReplaced = await h.boardStatus()
  await h.configure({ metaOrchestratorSessionId: null })
  const unbound = (await h.cards()).filter(matter => matter.status?.legacy === true)
  const stUnbound = await h.boardStatus()
  const again = await h.configure({ metaOrchestratorSessionId: 'orch-new' })
  const stAgain = await h.boardStatus()
  check('B50', launched.ok === true
    && before.length === 1 && before[0].id === 'legacy:orch-old'
    && bound.length === 0
    && stBound?.metaOrchestrator?.bound === true && stBound?.metaOrchestrator?.sessionId === 'orch-old'
    && replaced.length === 0 && stReplaced?.metaOrchestrator?.sessionId === 'orch-new'
    && unbound.length === 0 && stUnbound?.metaOrchestrator?.bound === false
    && again.ok === true && stAgain?.metaOrchestrator?.sessionId === 'orch-new'
    && stAgain?.legacyTaskCount === 0,
  JSON.stringify({
    launched: launched.ok, before: before.map(m => m.id),
    bound: bound.map(m => m.id), replaced: replaced.map(m => m.id), unbound: unbound.map(m => m.id),
    ms: [stBound?.metaOrchestrator?.sessionId, stReplaced?.metaOrchestrator?.sessionId, stUnbound?.metaOrchestrator?.bound, stAgain?.metaOrchestrator?.sessionId],
    legacyCount: stAgain?.legacyTaskCount,
  }))
  h.dispose()
}

// ── time-constrained autopilot (B51+) ───────────────────────────────────────
{
  // B51: time policy configuration/defaults, validation, inherited and explicit
  // task timing fields, and post-create edits.
  const root = tempRoot()
  const repoPath = makeRepo(join(root, 'repo'))
  const h = createHarness({ repoPath })
  const initial = await h.boardStatus()
  const future = new Date(Date.now() + 3_600_000).toISOString()
  const defaultDeadline = new Date(Date.now() + 7_200_000).toISOString()
  const conf = await h.configure({
    timePolicy: { defaultTimeoutMs: 5000, defaultDeadlineAt: defaultDeadline, deadlineAt: future, pauseOnTimeout: true },
  })
  const configured = await h.boardStatus()
  const bads = []
  for (const bad of [
    { timePolicy: { defaultTimeoutMs: -1 } },
    { timePolicy: { defaultTimeoutMs: 31 * 24 * 3600 * 1000 } },
    { timePolicy: { deadlineAt: 'not-a-date' } },
    { timePolicy: { defaultDeadlineAt: 123 } },
    { timePolicy: { pauseOnTimeout: 'yes' } },
  ]) {
    bads.push((await h.configure(bad)).code)
  }
  const inherited = (await h.createTask({ title: 'Inherited bounds', goal: 'bounded', priority: 1 }, AI)).data.id
  const explicit = (await h.createTask({
    title: 'Explicit bounds', goal: 'bounded', priority: 1, timeoutMs: 9000, deadlineAt: null,
  }, AI)).data.id
  const cInherited = await h.cardStatus(inherited)
  const cExplicit = await h.cardStatus(explicit)
  const edited = await h.hub.update(h.taskUri(inherited), { timeoutMs: 12000, deadlineAt: null }, HUMAN)
  const cEdited = await h.cardStatus(inherited)
  const badTimeout = await h.hub.update(h.taskUri(inherited), { timeoutMs: -5 }, HUMAN)
  const boardMatter = await h.hub.get(makeUri('workspace_board', 'ws-1'), { view: 'full' })
  check('B51', initial?.timePolicy?.defaultTimeoutMs === 0 && initial?.timePolicy?.deadlineAt === null
    && initial?.time?.deadlinePassed === false && Array.isArray(initial?.time?.overdue)
    && conf.ok === true && conf.data?.spec?.timePolicy?.deadlineAt === future
    && configured?.timePolicy?.defaultTimeoutMs === 5000
    && configured?.timePolicy?.defaultDeadlineAt === defaultDeadline
    && configured?.timePolicy?.deadlineAt === future && configured?.timePolicy?.pauseOnTimeout === true
    && configured?.time?.deadlineAt === future && configured?.time?.deadlinePassed === false
    && bads.every(code => code === 'INVALID_ARGUMENT')
    && cInherited?.timeoutMs === 5000 && cInherited?.deadlineAt === defaultDeadline
    && cExplicit?.timeoutMs === 9000 && cExplicit?.deadlineAt === null
    && edited.ok === true && edited.data?.changed?.includes('timeoutMs')
    && cEdited?.timeoutMs === 12000 && cEdited?.deadlineAt === null
    && badTimeout.ok === false && badTimeout.code === 'INVALID_ARGUMENT'
    && boardMatter.ok === true && boardMatter.data?.spec?.timePolicy?.deadlineAt === future,
  JSON.stringify({
    initial: initial?.timePolicy, configured: configured?.timePolicy, bads,
    inherited: [cInherited?.timeoutMs, cInherited?.deadlineAt], explicit: [cExplicit?.timeoutMs, cExplicit?.deadlineAt],
    edited: [cEdited?.timeoutMs, cEdited?.deadlineAt, edited.data?.changed], badTimeout: badTimeout.code,
  }))
  h.dispose()
}

{
  // B52: EDF ordering (due time first, then priority) under a one-slot WIP limit.
  const root = tempRoot()
  const repoPath = makeRepo(join(root, 'repo'))
  const h = createHarness({ repoPath, boardOptions: { modelRouting: ROUTING } })
  await h.configure({ autopilot: true, wipLimit: 1, timePolicy: { pauseOnTimeout: false } })
  await h.boardAction('request_plan', { goal: 'Ship earliest-deadline release' })
  const now = Date.now()
  const mk = async (title, fields) => (await h.createTask({ title, goal: `${title} result`, priority: 1, estimate: 1, ...fields }, AI)).data.id
  const late = await mk('Late but high priority', { priority: 100, deadlineAt: new Date(now + 1_800_000).toISOString() })
  const earlyLow = await mk('Early low priority', { priority: 1, deadlineAt: new Date(now + 600_000).toISOString() })
  const earlyHigh = await mk('Early high priority', { priority: 8, deadlineAt: new Date(now + 600_000).toISOString() })
  const none = await mk('No deadline but top priority', { priority: 1000, deadlineAt: null })
  const submit = await h.boardAction('submit_plan', {}, AI)
  const cEarlyHigh = await h.cardStatus(earlyHigh)
  check('B52', submit.ok === true && submit.data?.autoStarted === true
    && submit.data?.downstream?.started?.length === 1
    && submit.data?.downstream?.started?.[0]?.taskId === earlyHigh
    && submit.data?.downstream?.queued?.map(item => item.taskId).join(',') === [earlyLow, late, none].join(',')
    && submit.data?.downstream?.queued?.every(item => item.reason === 'wip_limit')
    && cEarlyHigh?.column === 'running' && cEarlyHigh?.sessionId !== null,
  JSON.stringify({
    started: submit.data?.downstream?.started?.map(i => i.taskId),
    queued: submit.data?.downstream?.queued?.map(i => [i.taskId, i.reason]),
    ids: { late, earlyLow, earlyHigh, none },
  }))
  h.dispose()
}

{
  // B53: manual start of an overdue task is rejected (queued as deadline, with
  // a deadline_missed event); extending the time clears the block. A passed
  // board deadline blocks manual starts until extended/cleared.
  const root = tempRoot()
  const repoPath = makeRepo(join(root, 'repo'))
  const h = createHarness({ repoPath, boardOptions: { modelRouting: ROUTING } })
  const past = new Date(Date.now() - 60_000).toISOString()
  const future = new Date(Date.now() + 3_600_000).toISOString()
  const overdue = (await h.createTask({ title: 'Overdue task', goal: 'late', deadlineAt: past }, HUMAN)).data.id
  const blocked = await h.startTask(overdue)
  const cBlocked = await h.cardStatus(overdue)
  const eventsAfterBlock = (await h.boardStatus())?.orchestratorEvents ?? []
  const extended = await h.hub.update(h.taskUri(overdue), { deadlineAt: future }, HUMAN)
  const cExtended = await h.cardStatus(overdue)
  const started = await h.startTask(overdue)
  const cStarted = await h.cardStatus(overdue)
  const boardDeadlineTask = (await h.createTask({ title: 'After board deadline', goal: 'blocked' }, HUMAN)).data.id
  await h.configure({ timePolicy: { deadlineAt: past } })
  const blockedByBoard = await h.startTask(boardDeadlineTask)
  await h.configure({ timePolicy: { deadlineAt: null } })
  const startedAfterClear = await h.startTask(boardDeadlineTask)
  check('B53', blocked.ok === false && blocked.code === 'PRECONDITION_FAILED'
    && /task deadline .* has passed/.test(blocked.message ?? '')
    && cBlocked?.queued === true && cBlocked?.queueReason === 'deadline' && cBlocked?.deadlineMissedAt !== undefined
    && eventsAfterBlock.some(event => event.kind === 'deadline_missed' && event.taskId === overdue)
    && extended.ok === true && cExtended?.queued === false && cExtended?.deadlineMissedAt === null
    && started.ok === true && started.data?.kind === 'started' && cStarted?.column === 'running'
    && cStarted?.startedAt !== undefined
    && blockedByBoard.ok === false && blockedByBoard.code === 'PRECONDITION_FAILED'
    && /autopilot deadline .* has passed/.test(blockedByBoard.message ?? '')
    && startedAfterClear.ok === true && startedAfterClear.data?.kind === 'started',
  JSON.stringify({
    blocked: [blocked.code, blocked.message, cBlocked?.queued, cBlocked?.queueReason],
    eventKinds: eventsAfterBlock.map(event => event.kind),
    extended: [extended.ok, cExtended?.queued, cExtended?.deadlineMissedAt],
    started: started.ok && started.data?.kind, startedAfterClear: startedAfterClear.ok && startedAfterClear.data?.kind,
  }))
  h.dispose()
}

{
  // B54: pauseOnTimeout=false reports the timeout and pauses only the pipeline;
  // repeated enforcement is idempotent; extending the timeout lets resume_all
  // revive the pipeline.
  const root = tempRoot()
  const repoPath = makeRepo(join(root, 'repo'))
  const h = createHarness({ repoPath, boardOptions: { modelRouting: ROUTING } })
  await h.configure({ timePolicy: { defaultTimeoutMs: 60, pauseOnTimeout: false } })
  const taskId = (await h.createTask({ title: 'Short budget', goal: 'quick' }, HUMAN)).data.id
  const started = await h.startTask(taskId)
  await new Promise(resolve => setTimeout(resolve, 90))
  const enforced = await h.boardAction('enforce_time', {}, HUMAN)
  const cTimedOut = await h.cardStatus(taskId)
  const stTimedOut = await h.boardStatus()
  const again = await h.boardAction('enforce_time', {}, HUMAN)
  const events = (await h.boardStatus())?.orchestratorEvents ?? []
  const extended = await h.hub.update(h.taskUri(taskId), { timeoutMs: 60_000 }, HUMAN)
  const cExtended = await h.cardStatus(taskId)
  const resumed = await h.boardAction('resume_all', {}, HUMAN)
  const cResumed = await h.cardStatus(taskId)
  check('B54', started.ok === true
    && enforced.ok === true && enforced.data?.timedOut?.length === 1 && enforced.data?.paused === false
    && cTimedOut?.timedOut === true && cTimedOut?.timedOutKind === 'timeout'
    && cTimedOut?.overdue === true
    && stTimedOut?.paused === false && stTimedOut?.timePaused === false
    && again.ok === true && again.data?.timedOut?.length === 0
    && events.filter(event => event.kind === 'task_timed_out').length === 1
    && extended.ok === true && cExtended?.timedOut === false && cExtended?.overdue === false
    && resumed.ok === true && resumed.data?.resumed?.includes(cTimedOut?.sessionId)
    && cResumed?.paused === false && cResumed?.timedOut === false,
  JSON.stringify({
    started: started.ok, enforced: enforced.data, timedOut: [cTimedOut?.timedOut, cTimedOut?.timedOutKind, cTimedOut?.overdue],
    board: [stTimedOut?.paused, stTimedOut?.timePaused], again: again.data?.timedOut?.length,
    events: events.map(event => event.kind), extended: extended.ok && cExtended?.timedOut,
    resumed: [resumed.ok, resumed.data?.resumed, cResumed?.paused],
  }))
  h.dispose()
}

{
  // B55: pauseOnTimeout=true pauses the board. A human resume restarts the
  // timeout window so the interrupted work can continue without a manual extend.
  const root = tempRoot()
  const repoPath = makeRepo(join(root, 'repo'))
  const h = createHarness({ repoPath, boardOptions: { modelRouting: ROUTING } })
  await h.configure({ timePolicy: { defaultTimeoutMs: 60, pauseOnTimeout: true } })
  const taskId = (await h.createTask({ title: 'Timeout with pause', goal: 'quick' }, HUMAN)).data.id
  await h.startTask(taskId)
  await new Promise(resolve => setTimeout(resolve, 90))
  const enforced = await h.boardAction('enforce_time', {}, HUMAN)
  const cTimedOut = await h.cardStatus(taskId)
  const stPaused = await h.boardStatus()
  const resumed = await h.boardAction('resume_all', {}, HUMAN)
  const stResumed = await h.boardStatus()
  const cResumed = await h.cardStatus(taskId)
  check('B55', enforced.ok === true && enforced.data?.timedOut?.length === 1 && enforced.data?.paused === true
    && enforced.data?.timePaused === true && enforced.data?.pausedBy === 'auto'
    && cTimedOut?.timedOut === true
    && stPaused?.paused === true && stPaused?.timePaused === true && stPaused?.pausedBy === 'auto'
    && /task time budget exceeded/.test(stPaused?.pauseReason ?? '')
    && resumed.ok === true
    && stResumed?.paused === false && stResumed?.timePaused === false
    && cResumed?.timedOut === false && cResumed?.paused === false,
  JSON.stringify({
    enforced: enforced.data, timedOut: [cTimedOut?.timedOut, cTimedOut?.overdue],
    board: [stPaused?.paused, stPaused?.timePaused, stPaused?.pausedBy, stPaused?.pauseReason],
    resumed: [resumed.ok, resumed.code, stResumed?.paused, stResumed?.timePaused, cResumed?.timedOut, cResumed?.overdue],
  }))
  h.dispose()
}

{
  // B56: watchdog detects the workspace deadline, pauses the running pipeline,
  // records the event once, and resume_all stays blocked until it is cleared.
  const root = tempRoot()
  const repoPath = makeRepo(join(root, 'repo'))
  const h = createHarness({
    repoPath,
    boardOptions: { modelRouting: ROUTING, autoReconcile: true, watchdogIntervalMs: 20 },
  })
  const deadlineAt = new Date(Date.now() + 300).toISOString()
  await h.configure({ autopilot: true, timePolicy: { deadlineAt, pauseOnTimeout: true } })
  await h.boardAction('request_plan', { goal: 'Ship with a hard deadline' })
  const taskId = (await h.createTask({ title: 'Deadline run', goal: 'finish fast' }, AI)).data.id
  await h.boardAction('submit_plan', {}, AI)
  const deadlineMs = Date.parse(deadlineAt)
  let st = await h.boardStatus()
  for (let i = 0; i < 80 && st?.paused !== true; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 25))
    st = await h.boardStatus()
  }
  const c = await h.cardStatus(taskId)
  await h.configure({ timePolicy: { deadlineAt: null } })
  const resumed = await h.boardAction('resume_all', {}, HUMAN)
  const stResumed = await h.boardStatus()
  check('B56', st?.paused === true && st?.pausedBy === 'auto' && st?.timePaused === true
    && /autopilot deadline reached/.test(st?.pauseReason ?? '')
    && st?.time?.deadlinePassed === true && st?.time?.deadlineAt === deadlineAt
    && st?.orchestratorEvents?.filter(event => event.kind === 'board_deadline_missed').length === 1
    && c?.paused === true && c?.sessionId !== null
    && h.cancels.includes(c?.sessionId)
    && Date.parse(st?.pausedAt ?? '') >= deadlineMs
    && resumed.ok === true && stResumed?.paused === false && stResumed?.timePaused === false,
  JSON.stringify({
    board: [st?.paused, st?.pausedBy, st?.timePaused, st?.pauseReason],
    events: st?.orchestratorEvents?.map(event => event.kind),
    card: [c?.paused, c?.sessionId], cancels: h.cancels.length,
    resumed: [resumed.ok, stResumed?.paused, stResumed?.timePaused],
  }))
  h.dispose()
}

{
  // B57: submit_plan surfaces time risks (after workspace deadline, already
  // overdue, and missing time bounds).
  const root = tempRoot()
  const repoPath = makeRepo(join(root, 'repo'))
  const h = createHarness({ repoPath })
  const now = Date.now()
  await h.configure({ timePolicy: { deadlineAt: new Date(now + 3_600_000).toISOString() } })
  await h.boardAction('request_plan', { goal: 'Plan with time risks' })
  const late = (await h.createTask({ title: 'Too late', goal: 'late', deadlineAt: new Date(now + 7_200_000).toISOString() }, AI)).data.id
  const over = (await h.createTask({ title: 'Already overdue', goal: 'overdue', deadlineAt: new Date(now - 60_000).toISOString() }, AI)).data.id
  const ok = (await h.createTask({ title: 'Within bounds', goal: 'ok', deadlineAt: new Date(now + 600_000).toISOString() }, AI)).data.id
  const submit = await h.boardAction('submit_plan', {}, AI)
  const risks = submit.data?.plan?.summary?.risks ?? []
  check('B57', submit.ok === true && submit.data?.pending === true
    && risks.some(risk => risk.includes(`task ${late} deadline`) && risk.includes('after the workspace autopilot deadline'))
    && risks.some(risk => risk.includes(`task ${over} is already overdue`))
    && !risks.some(risk => risk.includes(`task ${ok}`))
    && !risks.some(risk => risk.includes('time constraints are not active')),
  JSON.stringify({ risks, ids: { late, over, ok } }))
  h.dispose()
}

{
  // B58: watchdog auto-pauses a timed-out task (pauseOnTimeout), then extending
  // the task timeout and resuming clears timePaused.
  const root = tempRoot()
  const repoPath = makeRepo(join(root, 'repo'))
  const h = createHarness({
    repoPath,
    boardOptions: { modelRouting: ROUTING, autoReconcile: true, watchdogIntervalMs: 20 },
  })
  await h.configure({ autopilot: true, timePolicy: { defaultTimeoutMs: 120, pauseOnTimeout: true } })
  await h.boardAction('request_plan', { goal: 'Ship with task timeout' })
  const taskId = (await h.createTask({ title: 'Timeout watchdog', goal: 'finish fast' }, AI)).data.id
  await h.boardAction('submit_plan', {}, AI)
  let st = await h.boardStatus()
  let c = await h.cardStatus(taskId)
  for (let i = 0; i < 80 && !(st?.paused === true && c?.timedOut === true); i += 1) {
    await new Promise(resolve => setTimeout(resolve, 25))
    st = await h.boardStatus()
    c = await h.cardStatus(taskId)
  }
  const beforeExtend = { st, c }
  const extended = await h.hub.update(h.taskUri(taskId), { timeoutMs: 60_000 }, HUMAN)
  const resumed = await h.boardAction('resume_all', {}, HUMAN)
  const cResumed = await h.cardStatus(taskId)
  const stResumed = await h.boardStatus()
  check('B58', beforeExtend.st?.paused === true && beforeExtend.st?.timePaused === true
    && beforeExtend.st?.pausedBy === 'auto' && /task time budget exceeded/.test(beforeExtend.st?.pauseReason ?? '')
    && beforeExtend.c?.timedOut === true && beforeExtend.c?.timedOutKind === 'timeout'
    && beforeExtend.st?.orchestratorEvents?.filter(event => event.kind === 'task_timed_out').length === 1
    && h.cancels.includes(beforeExtend.c?.sessionId)
    && extended.ok === true && resumed.ok === true
    && stResumed?.paused === false && stResumed?.timePaused === false
    && cResumed?.timedOut === false && cResumed?.paused === false,
  JSON.stringify({
    before: [beforeExtend.st?.paused, beforeExtend.st?.timePaused, beforeExtend.st?.pausedBy, beforeExtend.c?.timedOut, beforeExtend.c?.timedOutKind],
    events: beforeExtend.st?.orchestratorEvents?.map(event => event.kind),
    after: [extended.ok, resumed.ok, stResumed?.paused, stResumed?.timePaused, cResumed?.paused],
  }))
  h.dispose()
}

{
  // B59: legacy cards clean long prompt goals into a short title while keeping
  // the full goal, and task summaries expose an active member count.
  const root = tempRoot()
  const repoPath = makeRepo(join(root, 'repo'))
  const h = createHarness({ repoPath })
  const longGoal = '请实现《蘑菇冒险 · Mushroom Quest》的关卡编辑器，并补齐地图导入、图层管理和触发器的全部细节'
  h.addSession('legacy-title', { title: longGoal, workspaceId: 'ws-1', lane: 'IDLE' })
  await h.hub.sync({}, { force: true })
  const launched = await h.pipelineAction('legacy-title', 'launch', { goal: longGoal, mode: 'orchestrate', template: 'coding' })
  const listed = (await h.cards()).filter(matter => matter.id === 'legacy:legacy-title')
  const legacyStatus = listed[0]?.status
  const created = await h.createTask({ title: 'Member count task', goal: 'Count active members' })
  const taskId = created.ok ? created.data?.id : undefined
  const started = taskId === undefined ? undefined : await h.startTask(taskId)
  const startedStatus = taskId === undefined ? undefined : await h.cardStatus(taskId)
  const summary = JSON.stringify({
    launched: launched.ok, title: legacyStatus?.title, goalLength: legacyStatus?.goal?.length,
    memberCount: startedStatus?.activeMemberCount, started: started?.ok, column: startedStatus?.column,
  })
  check('B59', launched.ok === true && listed.length === 1
    && legacyStatus?.title === '蘑菇冒险 · Mushroom Quest'
    && legacyStatus?.goal === longGoal
    && legacyStatus?.activeMemberCount === 1
    && started?.ok === true && startedStatus?.column === 'running'
    && startedStatus?.activeMemberCount === 1,
  summary)
  h.dispose()
}

{
  // B60: a meta-orchestrator turn that failed (e.g. provider usage limit) must
  // converge the stuck `planning` plan to `failed` with the provider message, so
  // the banner stops pretending the plan is still being decomposed.
  const root = tempRoot()
  const repoPath = makeRepo(join(root, 'repo'))
  const h = createHarness({
    repoPath,
    boardOptions: { modelRouting: ROUTING, autoReconcile: true, watchdogIntervalMs: 20 },
  })
  const req = await h.boardAction('request_plan', { goal: 'Ship a plan that hits the provider quota' })
  const sessionId = req?.data?.sessionId
  h.pushEvents(sessionId, [
    { type: 'turn/start', seq: 0, data: { turn: 1 } },
    { type: 'turn/end', seq: 1, data: { turn: 1, reason: { kind: 'error', error: { code: 'AUTH', message: '401 invalid api key' } } } },
  ])
  let st = await h.boardStatus()
  for (let i = 0; i < 60 && st?.plan?.status !== 'failed'; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 25))
    st = await h.boardStatus()
  }
  const promptsBeforeRetry = h.prompts.length
  const retry = await h.boardAction('request_plan', { goal: 'Retry after the failure' })
  check('B60', req?.ok === true && req?.data?.status === 'planning'
    && st?.plan?.status === 'failed' && st?.plan?.decidedBy === 'system'
    && /401 invalid api key/.test(st?.metaOrchestrator?.lastError ?? '')
    && st?.metaOrchestrator?.status === 'error'
    && promptsBeforeRetry === 1
    && retry?.ok === true && retry?.data?.status === 'planning' && retry?.data?.goal === 'Retry after the failure',
  JSON.stringify({
    plan: [st?.plan?.status, st?.plan?.decidedBy], error: st?.metaOrchestrator?.lastError,
    status: st?.metaOrchestrator?.status, prompts: promptsBeforeRetry, retry: [retry?.ok, retry?.data?.status],
  }))
  h.dispose()
}

{
  // B61: a recoverable failure (usage limit) retries once on the live default
  // route, records the fallback event, and keeps the same plan instead of
  // failing it.
  const root = tempRoot()
  const repoPath = makeRepo(join(root, 'repo'))
  const h = createHarness({
    repoPath,
    boardOptions: { modelRouting: ROUTING, autoReconcile: true, watchdogIntervalMs: 20 },
  })
  const req = await h.boardAction('request_plan', { goal: 'Ship a plan that hits a usage limit' })
  const sessionId = req?.data?.sessionId
  h.pushEvents(sessionId, [
    { type: 'turn/start', seq: 0, data: { turn: 1 } },
    { type: 'turn/end', seq: 1, data: { turn: 1, reason: { kind: 'error', error: { message: '429: usage limit reached (monthly, resets in 2h)' } } } },
  ])
  let st = await h.boardStatus()
  for (let i = 0; i < 60 && !h.modelSelections.some(pick => pick.route?.model === 'planner-2'); i += 1) {
    await new Promise(resolve => setTimeout(resolve, 25))
    st = await h.boardStatus()
  }
  await new Promise(resolve => setTimeout(resolve, 40))
  st = await h.boardStatus()
  const selection = h.modelSelections.find(pick => pick.sessionId === sessionId && pick.route?.model === 'planner-2')
  const fallbackEvent = (st?.orchestratorEvents ?? []).find(event => event.kind === 'plan_fallback')
  const pausedAfter = []
  for (let i = 0; i < 20; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 25))
    pausedAfter.push((await h.boardStatus())?.plan?.status)
  }
  check('B61', req?.ok === true
    && st?.plan?.status === 'planning' && st?.plan?.status !== 'failed'
    && st?.metaOrchestrator?.model?.provider === 'acme' && st?.metaOrchestrator?.model?.model === 'planner-2'
    && st?.metaOrchestrator?.model?.source === 'override'
    && st?.metaOrchestrator?.overrideModel?.model === 'planner-2'
    && selection !== undefined
    && fallbackEvent !== undefined && /429/.test(fallbackEvent?.message ?? '')
    && h.prompts.length === 2
    && pausedAfter.every(status => status === 'planning'),
  JSON.stringify({
    route: st?.metaOrchestrator?.model, override: st?.metaOrchestrator?.overrideModel, status: st?.plan?.status, prompts: h.prompts.length,
    fallback: fallbackEvent?.kind, selections: h.modelSelections.map(pick => pick.route),
    after: pausedAfter.slice(0, 3),
  }))
  h.dispose()
}

{
  // B62: the plan banner carries the failure text and lets the panel retry (the
  // client contract asserts lastError is the single source for both surfaces).
  const root = tempRoot()
  const repoPath = makeRepo(join(root, 'repo'))
  const h = createHarness({ repoPath, boardOptions: { modelRouting: ROUTING } })
  const req = await h.boardAction('request_plan', { goal: 'Plan with a failed orchestrator turn' })
  const sessionId = req?.data?.sessionId
  h.pushEvents(sessionId, [
    { type: 'turn/end', seq: 0, data: { turn: 1, reason: { kind: 'error', error: { message: '500 upstream exploded' } } } },
  ])
  const before = await h.boardStatus()
  const retried = await h.boardAction('request_plan', { goal: 'Plan retried after the failure' })
  const st = await h.boardStatus()
  check('B62', req?.ok === true && retried?.ok === true
    && st?.plan?.status === 'planning' && st?.metaOrchestrator?.lastGoal === 'Plan retried after the failure',
  JSON.stringify({ before: before?.plan?.status, retried: [retried?.ok, retried?.data?.status], status: st?.plan?.status }))
  h.dispose()
}

{
  // B64: a planning turn that stops making progress (provider quota stalls with
  // no `turn/end` error) must not keep the plan spinning: the watchdog abandons
  // it with the goal preserved so the panel can retry.
  const root = tempRoot()
  const repoPath = makeRepo(join(root, 'repo'))
  const h = createHarness({
    repoPath,
    boardOptions: { modelRouting: ROUTING, autoReconcile: true, watchdogIntervalMs: 20, orchestratorStallMs: 1000 },
  })
  const req = await h.boardAction('request_plan', { goal: 'Plan that the provider silently stalls' })
  let st = await h.boardStatus()
  for (let i = 0; i < 80 && st?.plan?.status === 'planning'; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 25))
    st = await h.boardStatus()
  }
  const stalledEvent = (st?.orchestratorEvents ?? []).find(event => event.kind === 'plan_stalled')
  check('B64', req?.ok === true
    && st?.plan?.status === 'failed' && st?.plan?.decidedBy === 'system'
    && /no progress/.test(st?.metaOrchestrator?.lastError ?? '')
    && st?.metaOrchestrator?.lastGoal === 'Plan that the provider silently stalls'
    && stalledEvent !== undefined && /no progress/.test(stalledEvent.message ?? '')
    && st?.metaOrchestrator?.planningSince === null,
  JSON.stringify({
    plan: [st?.plan?.status, st?.plan?.decidedBy], error: (st?.metaOrchestrator?.lastError ?? '').slice(0, 60),
    goal: st?.metaOrchestrator?.lastGoal, event: stalledEvent?.kind, planningSince: st?.metaOrchestrator?.planningSince,
  }))
  h.dispose()
}

{
  // B65: a turn that keeps advancing its session sequence counts as progress:
  // the heartbeat keeps refreshing so the plan stays `planning` past the stall
  // window instead of being abandoned.
  const root = tempRoot()
  const repoPath = makeRepo(join(root, 'repo'))
  const h = createHarness({
    repoPath,
    boardOptions: { modelRouting: ROUTING, autoReconcile: true, watchdogIntervalMs: 20, orchestratorStallMs: 1000 },
  })
  const req = await h.boardAction('request_plan', { goal: 'Plan whose orchestrator keeps streaming progress' })
  const sessionId = req?.data?.sessionId
  const started = Date.now()
  const seen = []
  let seq = 0
  while (Date.now() - started < 1400) {
    seq += 1
    h.pushEvents(sessionId, [{ type: 'message', seq: seq - 1, data: { text: `progress ${seq}` } }])
    await new Promise(resolve => setTimeout(resolve, 200))
    const st = await h.boardStatus()
    seen.push(st?.plan?.status)
  }
  const final = await h.boardStatus()
  check('B65', req?.ok === true
    && seen.every(status => status === 'planning')
    && final?.plan?.status === 'planning'
    && final?.metaOrchestrator?.planStatus !== 'failed'
    && h.prompts.length === 1,
  JSON.stringify({ seen: seen.slice(0, 4), final: final?.plan?.status, prompts: h.prompts.length }))
  h.dispose()
}

{
  // B66: re-dispatching a goal supersedes a plan that is still being prepared
  // or waiting for approval, instead of failing behind the old plan.
  const root = tempRoot()
  const repoPath = makeRepo(join(root, 'repo'))
  const h = createHarness({ repoPath, boardOptions: { modelRouting: ROUTING } })
  const first = await h.boardAction('request_plan', { goal: 'First goal' })
  const blocked = await h.boardAction('request_plan', { goal: 'Second goal' })
  const replaced = await h.boardAction('request_plan', { goal: 'Second goal', supersede: true })
  const afterReplace = await h.boardStatus()
  const task = await h.createTask({ title: 'Second goal task', goal: 'do the second goal', estimate: 1 }, AI)
  const submit = await h.boardAction('submit_plan', {}, AI)
  const pending = await h.boardStatus()
  const pendingBlocked = await h.boardAction('request_plan', { goal: 'Third goal' })
  const pendingReplaced = await h.boardAction('request_plan', { goal: 'Third goal', supersede: true })
  const final = await h.boardStatus()
  const supersedeEvents = (afterReplace?.orchestratorEvents ?? []).filter(event => event.kind === 'plan_superseded')
  check('B66', first?.ok === true
    && blocked?.ok === false && blocked?.code === 'CONFLICT'
    && replaced?.ok === true && replaced?.data?.planId !== first?.data?.planId
    && afterReplace?.plan?.status === 'planning' && afterReplace?.metaOrchestrator?.lastGoal === 'Second goal'
    && supersedeEvents.length >= 1
    && task?.ok === true && submit?.ok === true && pending?.plan?.status === 'pending'
    && pendingBlocked?.ok === false && pendingBlocked?.code === 'PRECONDITION_FAILED'
    && pendingReplaced?.ok === true && final?.plan?.status === 'planning'
    && final?.plan?.goal === 'Third goal' && final?.plan?.planId !== pending?.plan?.planId
    && (final?.orchestratorEvents ?? []).some(event => event.kind === 'plan_superseded'),
  JSON.stringify({
    blocked: blocked?.code,
    replaced: replaced?.data?.status,
    pending: pending?.plan?.status,
    pendingBlocked: pendingBlocked?.code,
    final: final?.plan?.status,
    events: (final?.orchestratorEvents ?? []).map(event => event.kind),
  }))
  h.dispose()
}

{
  // B67: a headless planning turn can end at max-tokens before submit_plan.
  // The board must continue that plan instead of leaving it in planning.
  const root = tempRoot()
  const repoPath = makeRepo(join(root, 'repo'))
  const h = createHarness({
    repoPath,
    boardOptions: { modelRouting: ROUTING, autoReconcile: true, watchdogIntervalMs: 20 },
  })
  const req = await h.boardAction('request_plan', { goal: 'Split the goal into two child cards' })
  const sessionId = req?.data?.sessionId
  h.pushEvents(sessionId, [
    { type: 'status', seq: 0, data: { type: 'status', phase: 'turn_end', turn: 1, reason: { kind: 'max-tokens' } } },
    { type: 'final', seq: 1, data: { type: 'final', reason: { kind: 'max-tokens' }, text: '' } },
  ])
  let st = await h.boardStatus()
  for (let i = 0; i < 60 && h.prompts.length < 2; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 25))
    st = await h.boardStatus()
  }
  const continued = h.prompts.at(-1)
  const continuedText = continued === undefined ? '' : promptTextOf(continued)
  check('B67', req?.ok === true && h.prompts.length >= 2
    && st?.plan?.status === 'planning'
    && continuedText.includes('continuation') && continuedText.includes('submit_plan'),
  JSON.stringify({ prompts: h.prompts.length, plan: st?.plan?.status, text: continuedText.slice(0, 120) }))
  h.dispose()
}

// ── cleanup + summary ───────────────────────────────────────────────────────
for (const dir of tempRoots) {
  try { rmSync(dir, { recursive: true, force: true }) } catch { /* best effort */ }
}

const passed = results.filter(result => result.ok).length
assert.equal(passed, results.length, `${results.length - passed} workspace-board checks failed`)

console.log(`\n${passed}/${results.length} workspace-board checks passed`)
